/**
 * interlude_manage — Lyrian Chronicles v0.13.3 Interlude Phase tool (P10.1b).
 *
 * Wires the already-merged pure engine src/engine/lyrian/interlude.ts (P10.1)
 * into persisted SQLite state, following the skill-manage/compendium-manage
 * pattern: createActionRouter + per-action Zod schemas + RichFormatter output
 * (withSession/atomicHandler are applied by the server registration).
 *
 * Canon (rulebook-0.13.3.md § "Interlude" L964-1018, the Recover/injury
 * cross-reference L942, the Infirmary facility L1436/L1440-1444):
 * - Interlude System (L966-978): "Interlude is the time between adventures.
 *   Players are given interlude points by the GM." + the 0/1/2/3 grant guide
 *   (LYRIAN_INTERLUDE_IP_GUIDE, verbatim) + "The GM can choose to give more
 *   or less interlude points at their discretion." — no cap.
 * - IP/EP lockstep (L1014): "Essentially, you gain 1 Errand Point (EP)
 *   whenever you gain an Interlude Point." → start grants EP 1:1 with IP.
 * - No carry-over (L982): "Interlude points do not carry over between
 *   interludes and are lost at the start of the next arc." → end discards
 *   unspent IP (and the EP it mirrors — engine design call).
 * - The 14 Basic Interlude Actions (L984-1010) cost 1 IP each (Class action
 *   follows the ability's own cost); Learn Class adds "100 EXP Per Class
 *   Tier"; Mentor Class: "The student must still spend an EP and the required
 *   EXP, and must do so immediately when taking this action."
 * - Errands (L1012-1018): 1 EP each; "Errands are actions that cost 0 IP,
 *   however errands beyond the first on each Interlude Phase costs 1 IP."
 *   The only basic errand is Learning from a Mentor; the Infirmary adds
 *   "treat their own injury as an errand action" (L1444).
 * - Recover/injury (L942): "A single injury is removed by taking a Recover
 *   Action during the Interlude Phase."
 *
 * State & persistence design:
 * - The engine is pure; each call reconstructs LyrianInterludeState from the
 *   character row (interlude_points / errand_points, the P3.6 columns). The
 *   characters table carries no interlude-phase flag (migrations.ts is owned
 *   by the wiring task), so the phase is reconstructed as ACTIVE — start/end
 *   bracket it, and the engine's own IP/EP sufficiency gates do the real
 *   validating (party-manage set_arc_phase precedent, P9.4).
 * - errandsTakenThisInterlude is likewise not persisted: the errand action
 *   takes it as a caller-declared input (default 0) so the beyond-first errand
 *   can charge its 1 IP — the engine's caller-attestation pattern.
 * - One writer per table: the characters row via CharacterRepository
 *   (IP/EP, temp HP/Mana, injuries, Clim via updateCurrency), the class track
 *   via ClassProgressionRepo inside LyrianProgressionService. No in-memory
 *   engine state crosses calls, so no onRollback registration is needed; the
 *   server's atomicHandler wraps every call in one unit of work.
 * - Class unlocks delegate to the P4.2 authority (LyrianProgressionService):
 *   learn_class → unlockClass (1 IP + tier × 100 EXP, requirements, class
 *   track, key abilities); mentor_class → the student's unlockClass with
 *   mentored: true (1 EP + EXP immediately); errand learning_from_mentor →
 *   the same mentored unlock. The service re-spends the SAME canon cost from
 *   the same row values the engine validated against (1 IP, or 1 EP mentored),
 *   so persisting the engine state afterwards is consistent — except the
 *   errand's EP, which the mentored unlock owns (errand EP and class-learn
 *   EP are one spend); there the engine persist writes IP only.
 * - Persisted characters hydrate the engine's caller-attested inputs from the
 *   sheet (skill-manage precedent), each caller-overridable: max HP/Mana
 *   (rest), Medicine skill points (heal_injury medical path), crafting-class
 *   mastery count (job, via mastered Artisan-role classes), and gathering
 *   mastery (gather, via mastered Gatherer-role tiers + the Trapper slug).
 * - Rest's temporary HP/Mana "does not stack" — same-name effects keep only
 *   the higher value (rules-math rule 3), applied on persist.
 * - Injury removal (heal_injury / recover / treat_own_injury) matches the
 *   engine's injury echo by id, then name, then type, against the target's
 *   injuries (injuryTargetId, default the actor) — "a single injury is
 *   removed" (L942).
 */

import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../storage/repos/class-progression.repo.js';
import {
    LyrianProgressionService,
    type UnlockClassResult,
} from '../../services/lyrian-progression.service.js';
import { findLyrianClass } from '../../content/lyrian-catalog.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { RichFormatter } from '../utils/formatter.js';
import {
    EP_PER_IP,
    INTERLUDE_ACTION_IP_COST,
    LYRIAN_BASIC_ERRANDS,
    LYRIAN_INTERLUDE_ACTIONS,
    LYRIAN_INTERLUDE_IP_GUIDE,
    LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION,
    endInterlude,
    executeErrand,
    executeInterludeAction,
    startInterlude,
    type LyrianInterludeActionId,
    type LyrianInterludeActionInput,
    type LyrianInterludeInjuryEcho,
    type LyrianInterludeState,
} from '../../engine/lyrian/interlude.js';
import type { Character, NPC, LyrianInjury } from '../../schema/character.js';

// ═══════════════════════════════════════════════════════════════════════════
// ACTIONS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['start', 'end', 'action', 'errand', 'list_actions'] as const;
type InterludeAction = typeof ACTIONS[number];

/** The 14 Basic Interlude Actions (L984-1010) — the engine registry is the source of truth. */
const INTERLUDE_ACTION_IDS = LYRIAN_INTERLUDE_ACTIONS.map(
    (action) => action.id,
) as [LyrianInterludeActionId, ...LyrianInterludeActionId[]];

/** The engine's injury echo (LyrianInterludeInjuryEcho) — what a healed/removed injury is matched by. */
const InjuryEchoSchema = z.object({
    injuryId: z.string().describe('Injury id (characters.injuries_json id), then matched by name/type'),
    injuryType: z.string().optional().describe('Injury type slug (head, muscle, spirit_circuit, ...)'),
    injuryName: z.string().optional().describe('Injury display name ("Head Injury")'),
});

// ═══════════════════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        db,
        charRepo: new CharacterRepository(db),
        progression: new LyrianProgressionService(db),
    };
}

/**
 * Load a persisted character and require the Lyrian sheet (mainStats presence —
 * the P7.6 ruleset probe): the Interlude Phase is Lyrian v0.13.3 canon, and
 * legacy 5e characters have no Interlude economy.
 */
function requireLyrianCharacter(
    charRepo: CharacterRepository,
    characterId: string,
): Character | NPC {
    const character = charRepo.findById(characterId);
    if (!character) {
        throw new Error(
            `Character not found: ${characterId} — create it with character_manage`,
        );
    }
    if (!character.mainStats) {
        throw new Error(
            `interlude_manage is a Lyrian Chronicles action (Interlude Phase, ` +
            `rulebook L964-1018) — ${character.name} has no Lyrian sheet ` +
            `(mainStats); legacy 5e characters have no Interlude Points`,
        );
    }
    return character;
}

/**
 * Reconstruct the engine state from the persisted character row. The phase is
 * reconstructed ACTIVE (the characters table carries no phase flag — party
 * arc phase tracks that, P9.4); start/end bracket the phase and the engine's
 * IP/EP sufficiency gates do the real validating. errandsTakenThisInterlude
 * is caller-declared (not persisted) so the errand action can charge the
 * beyond-first 1 IP.
 */
function interludeStateFor(
    character: Character | NPC,
    errandsTakenThisInterlude = 0,
): LyrianInterludeState {
    return {
        actorId: character.id,
        active: true,
        interludePoints: character.interludePoints ?? 0,
        errandPoints: character.errandPoints ?? 0,
        ipGranted: 0,
        epGranted: 0,
        errandsTakenThisInterlude,
        log: [],
    };
}

/**
 * Mastered-class facts for hydrating the engine's caller-attested inputs:
 * - artisanMastered → Job's "+300 Clim with at least 1 crafting class mastered"
 *   (crafting classes = catalog Artisan-role classes),
 * - gatheringT1/T2 + trapper → Gather's tier 1/2 mastery bonuses (Trapper is
 *   the rulebook-named Tier 2 gathering class, slug 'trapper'),
 * - hasAnyMastery → Mentor Class's "Must have class mastery".
 */
function masteredClassFacts(db: Database.Database, characterId: string) {
    const mastered = new ClassProgressionRepo(db).getMasteredClasses(characterId);
    const slugs = new Set<string>();
    let artisanMastered = 0;
    let gatheringT1 = false;
    let gatheringT2 = false;
    for (const entry of mastered) {
        slugs.add(entry.classId);
        const klass = findLyrianClass(entry.classId);
        if (!klass) continue;
        if (klass.role1 === 'Artisan') artisanMastered += 1;
        if (klass.role1 === 'Gatherer') {
            if (klass.tier === 1) gatheringT1 = true;
            if (klass.tier === 2) gatheringT2 = true;
        }
    }
    return {
        slugs,
        artisanMastered,
        gatheringT1,
        gatheringT2,
        trapper: slugs.has('trapper'),
        hasAnyMastery: mastered.length > 0,
    };
}

/**
 * Remove the echoed injury ("A single injury is removed", L942) from the
 * character's injuries — matched by id, then display name, then type. Returns
 * null when the sheet carries no matching injury (the engine still validated
 * the action; the echo is reported).
 */
function removeInjury(
    character: Character | NPC,
    echo: LyrianInterludeInjuryEcho,
): { injuries: LyrianInjury[]; removed: LyrianInjury } | null {
    const injuries = [...(character.injuries ?? [])];
    const index = injuries.findIndex((injury) =>
        injury.id === echo.injuryId ||
        (echo.injuryName !== undefined && injury.name === echo.injuryName) ||
        (echo.injuryType !== undefined && injury.type === echo.injuryType),
    );
    if (index === -1) return null;
    const [removed] = injuries.splice(index, 1);
    return { injuries, removed };
}

/** GM-facing summary of a delegated P4.2 class unlock (no full character dump). */
function summarizeUnlock(unlock: UnlockClassResult) {
    return {
        characterId: unlock.characterId,
        classId: unlock.classId,
        className: unlock.className,
        tier: unlock.tier,
        mentored: unlock.mentored,
        costs: unlock.costs,
        keyAbilities: unlock.keyAbilities.map((ka) => ({ slug: ka.slug, status: ka.status })),
        message: unlock.message,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const StartSchema = z.object({
    action: z.literal('start'),
    characterIds: z.array(z.string()).min(1)
        .describe('Party characters the Interlude opens for (each is granted the IP, with EP mirroring 1:1)'),
    ipGranted: z.number().int().min(0).default(1)
        .describe('Interlude Points granted per character (0-3 guide; "The GM can choose to give more or less interlude points at their discretion.")'),
});

const EndSchema = z.object({
    action: z.literal('end'),
    characterIds: z.array(z.string()).min(1)
        .describe('Characters whose unspent Interlude Points (and Errand Points) are discarded at the start of the next arc'),
});

const ActionSchema = z.object({
    action: z.literal('action'),
    characterId: z.string().describe('Character taking the Interlude Action'),
    // String, not z.enum: the engine registry owns the valid ids and its
    // "Unknown interlude action '<id>' (expected one of: ...)" error is the
    // guiding error (mirrors the engine's own unknown-action gate).
    interludeAction: z.string().min(1)
        .describe('One of the 14 Basic Interlude Actions (rulebook L984-1010)'),
    // Appraise Item
    items: z.array(z.string()).optional()
        .describe('Appraise Item: up to two items to appraise ("You cannot appraise the same item twice in a single IP use")'),
    // Class action
    ipCost: z.number().int().min(1).optional()
        .describe("Class action: the ability's own IP cost (\"an ability that costs an interlude point\"; default 1)"),
    abilityName: z.string().optional().describe('Class action: the ability being performed'),
    // Crafting
    itemName: z.string().optional()
        .describe('Crafting: the item being crafted (the crafting session itself is the P10.2 engine)'),
    // Gather
    activity: z.string().optional()
        .describe('Gather: the activity ("Food"/"Junk" engage the Trapper bonus)'),
    tier1GatheringMastered: z.boolean().optional()
        .describe('Gather: related tier 1 gathering class mastered (hydrated from mastered Gatherer-role tier 1 classes when omitted) — doubles the yield'),
    tier2GatheringMastered: z.boolean().optional()
        .describe('Gather: related tier 2 gathering class mastered (hydrated when omitted) — half may be tier 1.5 material (tamahagane or maple)'),
    trapperMastered: z.boolean().optional()
        .describe('Gather: Trapper mastered (hydrated from the mastered class track when omitted) — extends the full bonus to Food/Junk units'),
    // Heal Injury
    canHealOthersInCombatOrConclusion: z.boolean().optional()
        .describe('Heal Injury: heal-others ability (combat or encounter conclusion, incl. human racial)'),
    medicalSkillPoints: z.number().int().min(0).optional()
        .describe('Heal Injury: medical skill points (hydrated from the Medicine skill when omitted; +5 needed for the medical path)'),
    hasMedicalOrSurgeryKit: z.boolean().optional()
        .describe('Heal Injury: medical/surgery kit held (medical path alternative)'),
    injury: InjuryEchoSchema.optional()
        .describe('Heal Injury / Recover / Infirmary errand: the injury being healed or removed'),
    // Investigate / Research
    topic: z.string().optional()
        .describe('Investigate / Research: the topic being investigated or researched'),
    // Job
    craftingClassesMastered: z.number().int().min(0).optional()
        .describe('Job: crafting classes mastered (hydrated from mastered Artisan-role classes when omitted) — ≥1 adds +300 Clim, does not stack'),
    // Learn Class / Mentor Class
    classId: z.string().optional()
        .describe('Learn Class / Mentor Class: the class being learned or taught (Learn Class delegates to the P4.2 unlock: 1 IP + tier × 100 EXP, class track, key abilities)'),
    classTier: z.number().int().min(1).max(3).optional()
        .describe('Learn Class / Mentor Class: class tier 1-3 (hydrated from the catalog when omitted; 100 EXP per tier)'),
    studentActorId: z.string().optional()
        .describe('Mentor Class: the student being taught ("The student must still spend an EP and the required EXP, and must do so immediately")'),
    hasClassMastery: z.boolean().optional()
        .describe('Mentor Class: mentor must have class mastery (hydrated from the mastered class track when omitted)'),
    // Open Shop
    location: z.string().optional().describe('Open Shop: where the wares are sold'),
    salesSkill: z.enum(['negotiation', 'intimidation', 'deception']).optional()
        .describe('Open Shop: the sales skill rolled ("Difficulty depends on location and your Negotiation, Intimidation or Deception")'),
    // Rest
    maxHp: z.number().int().min(0).optional()
        .describe('Rest: max HP (hydrated from the character when omitted) — +20% as temporary HP'),
    maxMana: z.number().int().min(0).optional()
        .describe('Rest: max Mana (hydrated from the character when omitted) — +20% as temporary Mana'),
    // Injury removal target
    injuryTargetId: z.string().optional()
        .describe('Heal Injury: the character whose injury is healed (default: the actor — "healing one of another character\'s injuries")'),
    // GM overrides
    overrideRequirements: z.boolean().optional()
        .describe('GM override: skip class requirements on the learn_class / mentor_class P4.2 unlock'),
});

const ErrandSchema = z.object({
    action: z.literal('errand'),
    characterId: z.string().describe('Character taking the Errand'),
    errand: z.string().min(1)
        .describe('Errand id or rulebook display name ("Learning from a Mentor"); class/ability errands pass through at 1 EP'),
    classId: z.string().optional()
        .describe('Learning from a Mentor: the class being learned (delegates to the P4.2 mentored unlock: the student\'s 1 EP + required EXP, class track recorded)'),
    classTier: z.number().int().min(1).max(3).optional()
        .describe('Learning from a Mentor: class tier (hydrated from the catalog when omitted; 100 EXP per tier)'),
    injury: InjuryEchoSchema.optional()
        .describe('Infirmary errand (treat_own_injury): the user\'s own injury being treated'),
    errandsTakenThisInterlude: z.number().int().min(0).optional()
        .describe('Errands already taken this Interlude Phase — not persisted on the character row; declare it so the beyond-first errand charges its 1 IP ("errands beyond the first on each Interlude Phase costs 1 IP", L1014)'),
    overrideRequirements: z.boolean().optional()
        .describe('GM override: skip class requirements on the learning_from_mentor P4.2 unlock'),
});

const ListActionsSchema = z.object({
    action: z.literal('list_actions'),
});

// ═══════════════════════════════════════════════════════════════════════════
// HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Open the Interlude Phase for one or more characters: grant ipGranted
 * Interlude Points with Errand Points mirroring 1:1 ("you gain 1 Errand Point
 * (EP) whenever you gain an Interlude Point", L1014) and return the canonical
 * 0-3 grant guide. Re-starting replaces the pool — points do not carry over
 * between interludes (L982).
 */
async function handleInterludeStart(args: z.infer<typeof StartSchema>): Promise<object> {
    const { charRepo } = ensureDb();
    const ipGranted = args.ipGranted;
    const grants: Array<{
        characterId: string;
        name: string;
        interludePoints: number;
        errandPoints: number;
    }> = [];

    for (const characterId of args.characterIds) {
        const character = requireLyrianCharacter(charRepo, characterId);
        const state = startInterlude(character.id, { ipGranted });
        charRepo.update(character.id, {
            interludePoints: state.interludePoints,
            errandPoints: state.errandPoints,
        });
        grants.push({
            characterId: character.id,
            name: character.name,
            interludePoints: state.interludePoints,
            errandPoints: state.errandPoints,
        });
    }

    return {
        success: true,
        actionType: 'start',
        ipGranted,
        epGranted: ipGranted * EP_PER_IP,
        grants,
        ipGuide: LYRIAN_INTERLUDE_IP_GUIDE,
        gmDiscretion: LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION,
        guideRow: LYRIAN_INTERLUDE_IP_GUIDE.find(
            (row) => row.interludePoints === ipGranted,
        ) ?? null,
        message:
            `Interlude opened for ${grants.length} character(s): ` +
            `${ipGranted} Interlude Point(s) + ${ipGranted * EP_PER_IP} Errand Point(s) each ` +
            `("you gain 1 Errand Point (EP) whenever you gain an Interlude Point").`,
    };
}

/**
 * Close the Interlude Phase at the start of the next arc: unspent IP (and the
 * EP it mirrors) are discarded — "Interlude points do not carry over between
 * interludes and are lost at the start of the next arc." (L982).
 */
async function handleInterludeEnd(args: z.infer<typeof EndSchema>): Promise<object> {
    const { charRepo } = ensureDb();
    const cleared: Array<{
        characterId: string;
        name: string;
        discardedInterludePoints: number;
        discardedErrandPoints: number;
    }> = [];

    for (const characterId of args.characterIds) {
        const character = requireLyrianCharacter(charRepo, characterId);
        const result = endInterlude(interludeStateFor(character));
        charRepo.update(character.id, {
            interludePoints: result.state.interludePoints,
            errandPoints: result.state.errandPoints,
        });
        cleared.push({
            characterId: character.id,
            name: character.name,
            discardedInterludePoints: result.discarded.interludePoints,
            discardedErrandPoints: result.discarded.errandPoints,
        });
    }

    const discarded = {
        interludePoints: cleared.reduce((sum, entry) => sum + entry.discardedInterludePoints, 0),
        errandPoints: cleared.reduce((sum, entry) => sum + entry.discardedErrandPoints, 0),
    };
    return {
        success: true,
        actionType: 'end',
        cleared,
        discarded,
        message:
            `Interlude ended for ${cleared.length} character(s): ${discarded.interludePoints} IP + ` +
            `${discarded.errandPoints} EP discarded ("lost at the start of the next arc", L982).`,
    };
}

/**
 * Execute one of the 14 Basic Interlude Actions: the engine validates the
 * shared gates (active phase, IP sufficiency, per-action canon requirements)
 * and deducts the IP; this handler persists the spend plus the action's
 * rewards/effects onto the character row (one writer: characters) —
 * - job → Clim (currency.clim + scalar mirror, ADR-006 Decision #2),
 * - train → EXP via LyrianProgressionService.addExp (9999 Spirit Core cap,
 *   stored-EXP overflow),
 * - rest → temporary HP/Mana at the next adventure start (+20% max pools,
 *   "Does not stack" — rules-math rule 3 keeps the higher value),
 * - heal_injury / recover → injury removal ("A single injury is removed", L942),
 * - learn_class → the P4.2 unlock (LyrianProgressionService.unlockClass:
 *   1 IP + tier × 100 EXP, requirements, class track, key abilities),
 * - mentor_class → the student's mentored unlock (1 EP + required EXP
 *   immediately, L1000).
 * Persisted characters hydrate the engine's caller-attested inputs from the
 * sheet (max pools, Medicine, crafting/gathering mastery) — caller wins.
 */
async function handleInterludeAction(args: z.infer<typeof ActionSchema>): Promise<object> {
    const { db, charRepo, progression } = ensureDb();
    const character = requireLyrianCharacter(charRepo, args.characterId);
    const masteries = masteredClassFacts(db, character.id);

    const classId = args.classId;
    const classTier = args.classTier ?? (classId ? findLyrianClass(classId)?.tier : undefined);

    const engineInput: LyrianInterludeActionInput = {
        action: args.interludeAction as LyrianInterludeActionId,
        items: args.items,
        ipCost: args.ipCost,
        abilityName: args.abilityName,
        itemName: args.itemName,
        activity: args.activity,
        tier1GatheringMastered: args.tier1GatheringMastered ?? masteries.gatheringT1,
        tier2GatheringMastered: args.tier2GatheringMastered ?? masteries.gatheringT2,
        trapperMastered: args.trapperMastered ?? masteries.trapper,
        canHealOthersInCombatOrConclusion: args.canHealOthersInCombatOrConclusion,
        medicalSkillPoints: args.medicalSkillPoints ?? character.skills?.medicine ?? 0,
        hasMedicalOrSurgeryKit: args.hasMedicalOrSurgeryKit,
        injury: args.injury,
        topic: args.topic,
        craftingClassesMastered: args.craftingClassesMastered ?? masteries.artisanMastered,
        classId,
        classTier,
        studentActorId: args.studentActorId,
        hasClassMastery: args.hasClassMastery ?? masteries.hasAnyMastery,
        location: args.location,
        salesSkill: args.salesSkill,
        maxHp: args.maxHp ?? character.maxHp,
        maxMana: args.maxMana ?? character.maxMana ?? 0,
    };

    const result = executeInterludeAction(interludeStateFor(character), engineInput);
    const effects: string[] = [];

    // learn_class: the P4.2 progression service is the EXP/requirements
    // authority for the actual class unlock (engine design note). It re-spends
    // the same canon 1 IP from the same row values the engine validated
    // against, so the engine persist below is consistent, not doubled.
    let classUnlock: UnlockClassResult | null = null;
    if (args.interludeAction === 'learn_class' && classId) {
        classUnlock = progression.unlockClass(character.id, classId, {
            overrideRequirements: args.overrideRequirements,
        });
        effects.push(classUnlock.message);
    }

    // mentor_class: the student must spend 1 EP + the required EXP immediately
    // (L1000) — the P4.2 mentored unlock, recorded on the student's row.
    let studentUnlock: UnlockClassResult | null = null;
    if (args.interludeAction === 'mentor_class' && args.studentActorId && classId) {
        studentUnlock = progression.unlockClass(args.studentActorId, classId, {
            mentored: true,
            overrideRequirements: args.overrideRequirements,
        });
        effects.push(`Student unlock: ${studentUnlock.message}`);
    }

    const updates: Partial<Character | NPC> = {
        interludePoints: result.state.interludePoints,
        errandPoints: result.state.errandPoints,
    };

    // Job → Clim ("Base: 300 Clim", +300 with ≥1 crafting class mastered,
    // does not stack — L996-997). updateCurrency keeps currency.clim and the
    // scalar clim mirror in sync (ADR-006 Decision #2).
    if (result.deltas.climDelta > 0) {
        const currentClim = character.currency?.clim ?? character.clim ?? 0;
        charRepo.updateCurrency(character.id, { clim: currentClim + result.deltas.climDelta });
        effects.push(
            `+${result.deltas.climDelta} Clim (total ${currentClim + result.deltas.climDelta})`,
        );
    }

    // Train → EXP ("You gain 25 exp.", L1010) via the P4.2 service (the
    // 9999 Spirit Core cap + stored-EXP overflow authority).
    if (result.deltas.expDelta > 0) {
        const expResult = progression.addExp(character.id, result.deltas.expDelta);
        effects.push(expResult.message);
    }

    // Rest → temporary HP/Mana ("an additional 20% HP and Mana as temporary
    // HP and Mana. Does not stack.", L1008) — same-name effects keep only the
    // higher value (rules-math rule 3).
    if (result.deltas.tempHpBonus > 0 || result.deltas.tempManaBonus > 0) {
        updates.tempHp = Math.max(character.tempHp ?? 0, result.deltas.tempHpBonus);
        updates.tempMana = Math.max(character.tempMana ?? 0, result.deltas.tempManaBonus);
        effects.push(
            `Temporary HP/Mana for the next adventure start: +${result.deltas.tempHpBonus} HP, ` +
            `+${result.deltas.tempManaBonus} Mana (does not stack)`,
        );
    }

    // Heal Injury / Recover → injury removal ("A single injury is removed by
    // taking a Recover Action during the Interlude Phase.", L942).
    if (result.deltas.healedInjury) {
        const targetId = args.injuryTargetId ?? character.id;
        const target = charRepo.findById(targetId);
        if (!target) {
            throw new Error(`Injury target not found: ${targetId}`);
        }
        const removal = removeInjury(target, result.deltas.healedInjury);
        if (removal) {
            if (targetId === character.id) {
                updates.injuries = removal.injuries;
            } else {
                charRepo.update(targetId, { injuries: removal.injuries });
            }
            effects.push(
                `${removal.removed.name || result.deltas.healedInjury.injuryId} removed from ${target.name}`,
            );
        } else {
            effects.push(
                `Healed injury ${result.deltas.healedInjury.injuryId} is not on ` +
                `${target.name}'s sheet (engine echo reported only)`,
            );
        }
    }

    charRepo.update(character.id, updates);

    const definition = LYRIAN_INTERLUDE_ACTIONS.find((action) => action.id === result.action);
    const actionName = definition?.name ?? result.action ?? 'unknown';

    return {
        success: true,
        actionType: 'action',
        characterId: character.id,
        characterName: character.name,
        interludeAction: result.action,
        actionName,
        ipSpent: result.ipSpent,
        epSpent: result.epSpent,
        interludePoints: result.state.interludePoints,
        errandPoints: result.state.errandPoints,
        deltas: result.deltas,
        studentObligation: result.studentObligation,
        logEntry: result.logEntry,
        effects,
        classUnlock: classUnlock ? summarizeUnlock(classUnlock) : null,
        studentUnlock: studentUnlock ? summarizeUnlock(studentUnlock) : null,
        message:
            `${character.name}: ${actionName} (${result.ipSpent} IP) — ${result.logEntry}` +
            (effects.length ? ` Persisted: ${effects.join('; ')}.` : ''),
    };
}

/**
 * Execute an Errand: 1 EP each; the first errand of the phase costs 0 IP,
 * "errands beyond the first on each Interlude Phase costs 1 IP" (L1014 — the
 * counter is caller-declared, not persisted). learning_from_mentor with a
 * classId delegates the class learn to the P4.2 mentored unlock (the student
 * pays the required EXP immediately, L1018); the Infirmary errand
 * treat_own_injury removes the user's own injury (L1444). Class/ability
 * errands pass through at the same 1 EP cost.
 */
async function handleInterludeErrand(args: z.infer<typeof ErrandSchema>): Promise<object> {
    const { charRepo, progression } = ensureDb();
    const character = requireLyrianCharacter(charRepo, args.characterId);
    const classTier =
        args.classTier ?? (args.classId ? findLyrianClass(args.classId)?.tier : undefined);

    const result = executeErrand(interludeStateFor(character, args.errandsTakenThisInterlude ?? 0), {
        errand: args.errand,
        classTier,
        injury: args.injury,
    });
    const effects: string[] = [];

    // Learning from a Mentor with a named class → the P4.2 mentored unlock:
    // the student's 1 EP + required EXP immediately, class track recorded.
    // It runs BEFORE the engine state is persisted so the single canon EP
    // spend (errand EP == class-learn EP) is not doubled; the engine persist
    // then owns only the IP (the beyond-first errand's 1 IP, L1014).
    let classUnlock: UnlockClassResult | null = null;
    const mentoredUnlockDelegated =
        result.errand === 'learning_from_mentor' && args.classId !== undefined;
    if (mentoredUnlockDelegated) {
        classUnlock = progression.unlockClass(character.id, args.classId!, {
            mentored: true,
            overrideRequirements: args.overrideRequirements,
        });
        effects.push(classUnlock.message);
    }

    const updates: Partial<Character | NPC> = mentoredUnlockDelegated
        ? { interludePoints: result.state.interludePoints }
        : {
            interludePoints: result.state.interludePoints,
            errandPoints: result.state.errandPoints,
        };

    // Infirmary: "Allows the user to treat their own injury as an errand
    // action." (L1444) — the user's own injury leaves the sheet.
    if (result.deltas.healedInjury) {
        const removal = removeInjury(character, result.deltas.healedInjury);
        if (removal) {
            updates.injuries = removal.injuries;
            effects.push(`${removal.removed.name} treated (Infirmary errand)`);
        } else {
            effects.push(
                `Injury ${result.deltas.healedInjury.injuryId} is not on ` +
                `${character.name}'s sheet (engine echo reported only)`,
            );
        }
    }

    charRepo.update(character.id, updates);

    return {
        success: true,
        actionType: 'errand',
        characterId: character.id,
        characterName: character.name,
        errand: result.errand,
        ipSpent: result.ipSpent,
        epSpent: result.epSpent,
        errandsTakenThisInterlude: result.state.errandsTakenThisInterlude,
        interludePoints: result.state.interludePoints,
        errandPoints: result.state.errandPoints,
        deltas: result.deltas,
        logEntry: result.logEntry,
        effects,
        classUnlock: classUnlock ? summarizeUnlock(classUnlock) : null,
        message:
            `${character.name}: errand '${result.errand}' ` +
            `(${result.epSpent} EP${result.ipSpent > 0 ? ` + ${result.ipSpent} IP (beyond the first)` : ''}) — ` +
            `${result.logEntry}` +
            (effects.length ? ` Persisted: ${effects.join('; ')}.` : ''),
    };
}

/**
 * The canonical Interlude registry: the 14 Basic Interlude Actions with
 * verbatim canon text, the rulebook errands + errand rules (EP 1:1 with IP,
 * beyond-first 1 IP), and the 0-3 IP grant guide. Pure — no database.
 */
async function handleInterludeListActions(): Promise<object> {
    return {
        success: true,
        actionType: 'list_actions',
        actions: LYRIAN_INTERLUDE_ACTIONS.map((action) => ({
            id: action.id,
            name: action.name,
            ipCost: action.ipCost,
            canon: action.canon,
        })),
        errands: LYRIAN_BASIC_ERRANDS.map((errand) => ({
            id: errand.id,
            name: errand.name,
            canon: errand.canon,
        })),
        errandRules: {
            epPerIp: EP_PER_IP,
            actionIpCost: INTERLUDE_ACTION_IP_COST,
            firstErrandIpCost: 0,
            beyondFirstErrandIpCost: INTERLUDE_ACTION_IP_COST,
            canon:
                'Errands are actions that cost 0 IP, however errands beyond the ' +
                'first on each Interlude Phase costs 1 IP.',
            epCanon: 'you gain 1 Errand Point (EP) whenever you gain an Interlude Point',
        },
        ipGuide: {
            rows: LYRIAN_INTERLUDE_IP_GUIDE,
            gmDiscretion: LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION,
        },
        message:
            `${LYRIAN_INTERLUDE_ACTIONS.length} Basic Interlude Actions ` +
            `(rulebook L984-1010) + ${LYRIAN_BASIC_ERRANDS.length} rulebook errands ` +
            `(L1012-1018, L1436-1444).`,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER + TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<InterludeAction, ActionDefinition> = {
    start: {
        schema: StartSchema,
        handler: handleInterludeStart,
        aliases: ['start_interlude', 'begin_interlude', 'open_interlude', 'grant_interlude_points'],
        description: 'Open the Interlude Phase: grant IP to one or more characters (EP mirrors 1:1) + the canonical 0-3 grant guide.',
    },
    end: {
        schema: EndSchema,
        handler: handleInterludeEnd,
        aliases: ['end_interlude', 'close_interlude', 'finish_interlude'],
        description: 'Close the Interlude Phase at the start of the next arc: unspent IP (and EP) are discarded ("lost at the start of the next arc").',
    },
    action: {
        schema: ActionSchema,
        handler: handleInterludeAction,
        aliases: ['perform_action', 'interlude_action', 'use_interlude_action'],
        description: 'Execute one of the 14 Basic Interlude Actions (1 IP each), persisting rewards/effects: Clim (job), EXP (train), temp HP/Mana (rest), injury removal (heal_injury/recover), P4.2 class unlocks (learn_class/mentor_class).',
    },
    errand: {
        schema: ErrandSchema,
        handler: handleInterludeErrand,
        aliases: ['perform_errand', 'interlude_errand'],
        description: 'Execute an Errand (1 EP; beyond the first costs 1 IP): learning_from_mentor (the only basic errand — P4.2 mentored unlock), treat_own_injury (Infirmary), or class/ability errands.',
    },
    list_actions: {
        schema: ListActionsSchema,
        handler: handleInterludeListActions,
        aliases: ['interlude_actions', 'list_interlude_actions', 'actions'],
        description: 'List all 14 Basic Interlude Actions + errand rules + the IP grant guide, with verbatim canon text from the engine registry.',
    },
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const InterludeManageDescription = `Manage the Lyrian Chronicles v0.13.3 Interlude Phase — the
between-adventures window (rulebook § "Interlude", L964-1018) where Interlude
Points (IP) fund the 14 Basic Interlude Actions and Errand Points (EP, granted
1:1 with IP) fund Errands.

🎬 INTERLUDE LIFECYCLE:
1. start — open the phase for one or more party characters: grant IP (0-3 guide,
   "The GM can choose to give more or less interlude points at their
   discretion") with EP mirroring 1:1 ("you gain 1 Errand Point (EP) whenever
   you gain an Interlude Point"). Returns the canonical grant guide.
2. end — at the start of the next arc, discard unspent IP (and EP): "Interlude
   points do not carry over between interludes and are lost at the start of
   the next arc."

⚔️ THE 14 BASIC INTERLUDE ACTIONS (action — 1 IP each):
- job → Clim (base 300; +300 with ≥1 crafting class mastered, does not stack)
- train → +25 EXP via the P4.2 progression service (9999 Spirit Core cap)
- rest → +20% max HP/Mana as temporary HP/Mana at the next adventure start
  ("Does not stack" — the higher value is kept)
- heal_injury / recover → injury removal ("A single injury is removed by
  taking a Recover Action during the Interlude Phase.", L942)
- learn_class → P4.2 unlock: 1 IP + tier × 100 EXP, requirements, class track,
  key abilities ("1 IP + 100 EXP Per Class Tier")
- mentor_class → the student spends 1 EP + the required EXP immediately
  ("The student must still spend an EP and the required EXP", L1000)
- gather → 600 units of basic material (×2 with tier 1 mastery; tier 2/Trapper
  → half eligible as tier 1.5 material, tamahagane or maple)
- research → treat the relevant skill roll as a 20; investigate,
  appraise_item (up to two items), open_shop, crafting, class_action (the
  ability's own IP cost) → GM-side effects, canon logged

🏃 ERRANDS (errand — 1 EP each):
- "Errands are actions that cost 0 IP, however errands beyond the first on
  each Interlude Phase costs 1 IP." (L1014)
- learning_from_mentor — the only basic errand: learn a class from a willing
  teacher; "You must still pay EXP as normal" (P4.2 mentored unlock)
- treat_own_injury — the Infirmary: "treat their own injury as an errand
  action" (L1444)
- class/ability errands pass through at the same 1 EP cost

📋 list_actions — the full canonical registry with verbatim canon text.

💾 PERSISTENCE: IP/EP + every reward/effect lands on the character row inside
one unit of work; the P4.2 progression service owns class unlocks (class
tracks, key abilities, EXP/Spirit Core). Persisted characters hydrate the
engine's attested inputs (max pools, Medicine, crafting/gathering mastery).

Actions: ${ACTIONS.join(', ')}
Aliases: start_interlude/begin_interlude/open_interlude/grant_interlude_points→start, end_interlude/close_interlude/finish_interlude→end, perform_action/interlude_action/use_interlude_action→action, perform_errand/interlude_errand→errand, interlude_actions/list_interlude_actions/actions→list_actions`;

export const InterludeManageSchema = z.object({
    action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
    characterId: z.string().optional().describe('Character taking the action/errand'),
    characterIds: z.array(z.string()).optional().describe('Characters (start/end)'),
    ipGranted: z.number().optional().describe('start: Interlude Points granted (EP mirrors 1:1)'),
    interludeAction: z.string().optional()
        .describe(`action: one of the 14 Basic Interlude Actions (${INTERLUDE_ACTION_IDS.join(', ')})`),
    items: z.array(z.string()).optional(),
    ipCost: z.number().optional(),
    abilityName: z.string().optional(),
    itemName: z.string().optional(),
    activity: z.string().optional(),
    tier1GatheringMastered: z.boolean().optional(),
    tier2GatheringMastered: z.boolean().optional(),
    trapperMastered: z.boolean().optional(),
    canHealOthersInCombatOrConclusion: z.boolean().optional(),
    medicalSkillPoints: z.number().optional(),
    hasMedicalOrSurgeryKit: z.boolean().optional(),
    injury: z.record(z.string(), z.any()).optional(),
    topic: z.string().optional(),
    craftingClassesMastered: z.number().optional(),
    classId: z.string().optional(),
    classTier: z.number().optional(),
    studentActorId: z.string().optional(),
    hasClassMastery: z.boolean().optional(),
    location: z.string().optional(),
    salesSkill: z.string().optional(),
    maxHp: z.number().optional(),
    maxMana: z.number().optional(),
    injuryTargetId: z.string().optional(),
    errandsTakenThisInterlude: z.number().optional(),
    // Audit A1: errand id/display name (errand action). Declared here so the
    // SDK wire parse does not strip it (BM-A4 stripping pitfall); ErrandSchema
    // enforces min(1) at the action boundary.
    errand: z.string().optional(),
    overrideRequirements: z.boolean().optional(),
    worldId: z.string().optional(),
});

export const InterludeManageActionSchemas = router.actionSchemas;

export const InterludeManageTool = {
    name: 'interlude_manage',
    description: InterludeManageDescription,
    actionSchemas: InterludeManageActionSchemas,
    inputSchema: InterludeManageSchema,
};

export async function handleInterludeManage(
    args: unknown,
    _ctx: SessionContext,
): Promise<McpResponse> {
    const response = await router(args as Record<string, unknown>);

    // Rich-text presentation (party-manage/corpse-manage pattern): the JSON
    // payload stays embedded for frontends; isError survives for the
    // unit-of-work rollback detector.
    try {
        const data = JSON.parse(response.content[0].text);
        let output = '';

        if (data.error) {
            output = RichFormatter.header('Interlude Error', '❌');
            output += RichFormatter.alert(data.message || 'Unknown error', 'error');
            if (Array.isArray(data.suggestions)) {
                output += '\n**Did you mean:**\n';
                for (const suggestion of data.suggestions as Array<{ value: string; similarity: number }>) {
                    output += `  • ${suggestion.value} (${suggestion.similarity}% match)\n`;
                }
            }
        } else if (data.actionType === 'start') {
            output = RichFormatter.header('Interlude Begins', '🎬');
            output += RichFormatter.keyValue({
                'IP Granted (per character)': data.ipGranted,
                'EP Granted (per character)': data.epGranted,
                'EP per IP': EP_PER_IP,
            });
            if (Array.isArray(data.grants)) {
                const rows = (data.grants as Array<{ name: string; characterId: string; interludePoints: number; errandPoints: number }>)
                    .map((grant) => [grant.name, grant.characterId, grant.interludePoints, grant.errandPoints]);
                output += RichFormatter.table(['Name', 'ID', 'IP', 'EP'], rows);
            }
            if (data.guideRow?.guide) {
                output += `\n*Grant guide: ${data.guideRow.guide}*\n`;
            }
            output += RichFormatter.success(data.message);
        } else if (data.actionType === 'end') {
            output = RichFormatter.header('Interlude Ends', '🎬');
            if (Array.isArray(data.cleared)) {
                const rows = (data.cleared as Array<{ name: string; characterId: string; discardedInterludePoints: number; discardedErrandPoints: number }>)
                    .map((entry) => [entry.name, entry.characterId, entry.discardedInterludePoints, entry.discardedErrandPoints]);
                output += RichFormatter.table(['Name', 'ID', 'IP Discarded', 'EP Discarded'], rows);
            }
            output += RichFormatter.alert(
                `${data.discarded?.interludePoints ?? 0} IP + ${data.discarded?.errandPoints ?? 0} EP discarded — lost at the start of the next arc (L982).`,
                'info',
            );
            output += RichFormatter.success(data.message);
        } else if (data.actionType === 'action') {
            output = RichFormatter.header(`Interlude Action: ${data.actionName ?? data.interludeAction}`, '⚔️');
            output += RichFormatter.keyValue({
                'Character': data.characterName,
                Action: data.interludeAction,
                'IP Spent': data.ipSpent,
                'IP Remaining': data.interludePoints,
                'EP Remaining': data.errandPoints,
            });
            if (Array.isArray(data.effects) && data.effects.length > 0) {
                output += RichFormatter.section('Persisted Effects');
                output += RichFormatter.list(data.effects);
            }
            if (data.studentObligation) {
                output += RichFormatter.alert(
                    `Student obligation: ${data.studentObligation.errandPoints} EP + ` +
                    `${data.studentObligation.expCost ?? 'required'} EXP, immediately (L1000).`,
                    'info',
                );
            }
            if (data.logEntry) {
                output += `\n*${data.logEntry}*\n`;
            }
            output += RichFormatter.success(data.message);
        } else if (data.actionType === 'errand') {
            output = RichFormatter.header(`Interlude Errand: ${data.errand}`, '🏃');
            output += RichFormatter.keyValue({
                'Character': data.characterName,
                Errand: data.errand,
                'EP Spent': data.epSpent,
                'IP Spent': data.ipSpent,
                'Errands This Phase': data.errandsTakenThisInterlude,
                'IP Remaining': data.interludePoints,
                'EP Remaining': data.errandPoints,
            });
            if (Array.isArray(data.effects) && data.effects.length > 0) {
                output += RichFormatter.section('Persisted Effects');
                output += RichFormatter.list(data.effects);
            }
            if (data.logEntry) {
                output += `\n*${data.logEntry}*\n`;
            }
            output += RichFormatter.success(data.message);
        } else if (data.actionType === 'list_actions') {
            output = RichFormatter.header('Basic Interlude Actions', '📋');
            if (Array.isArray(data.actions)) {
                const rows = (data.actions as Array<{ name: string; id: string; ipCost: number }>)
                    .map((entry) => [entry.name, entry.id, entry.ipCost]);
                output += RichFormatter.table(['Action', 'ID', 'IP Cost'], rows);
            }
            if (Array.isArray(data.errands)) {
                output += RichFormatter.section('Errands');
                output += RichFormatter.list(
                    (data.errands as Array<{ name: string; canon: string }>).map((errand) => errand.canon),
                );
            }
            if (data.errandRules?.canon) {
                output += `\n*Errand rules: ${data.errandRules.canon}*\n`;
            }
            output += RichFormatter.success(data.message);
        } else {
            output = RichFormatter.header('Interlude', '🎬');
            output += RichFormatter.keyValue({ 'Success': data.success ? 'Yes' : 'No' });
            if (data.message) output += RichFormatter.success(data.message);
        }

        output += RichFormatter.embedJson(data, 'INTERLUDE_MANAGE');

        return { ...response, content: [{ type: 'text' as const, text: output }] };
    } catch {
        // If JSON parsing fails, return the original response.
        return response;
    }
}
