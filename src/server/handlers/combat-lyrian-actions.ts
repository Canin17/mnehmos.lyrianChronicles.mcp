/**
 * P6.7 — LYRIAN CHRONICLES v0.13.3 COMBAT ACTIONS (combat_action wiring)
 *
 * Wires every Lyrian basic/stealth/escape/mounted/grunt combat action into
 * `combat_action` on top of the already-merged pure engines:
 *   - P6.5 `lyrian-attack-resolver` — the attack pipeline (accuracy, damage,
 *     guard, resistance, pools, crit, crushing, on-hit/on-damage).
 *   - P6.4 `reaction-stack` — the defender's reaction is validated against
 *     their RP budget; a Trick Attack (Hiding attacker) doubles it.
 *   - P8.4 `weapons` — attack AP costs (`LYRIAN_ATTACK_ACTION_AP`) and the
 *     weapon attack profile (group validation, Pinpoint, two-handed melee
 *     Heavy, ranged range, dual-wield off-hand eligibility).
 *   - P6.10 `mounted-combat` — `attemptMount`/`attemptDismount` (1 AP, or 0
 *     on a successful DC20 Riding check; the check only changes the cost).
 *   - P5.1 `skill-check` — the Riding check rides inside mounted-combat; the
 *     Hide/Sneak/Search bonuses read the character's skill + sub stat.
 *   - P6.6 `lyrian-movement` — Move/Stand/Crawl/Grab Ally engine actions,
 *     cover normalization, the crawl AP cost.
 *   - P6.3/P6.9 engine turn boundaries — per-turn resets (Overwatch cone,
 *     Defend's free window, the P6.7 ledger) and the Upkeep tick that ends a
 *     grapple whose 4 AP upkeep was dropped.
 *
 * Canon: rulebook-0.13.3.md §Actions in combat (L816-886), §Stealth (L564),
 * §Escaping the battle (L572), §Mounted Combat (L762), keywords.json Trick
 * Attack ("the target of the attack must spend double RP to react to a Trick
 * Attack") + Hiding.
 *
 * Design calls (rulebook silent or task-level):
 *   - The action LEDGER (`lyrianActionsThisTurn`) is appended by every Lyrian
 *     action EXCEPT the defensive family (Dodge/Block/Defend — "except from
 *     actions in which you defend yourself from things damaging you"). It
 *     gates Escape Map's first-action rule and the non-heroic once-per-turn
 *     limit.
 *   - Dodge/Block declared as standalone actions pay their RP immediately and
 *     commit `declaredDefense`; the next attack against the declarer resolves
 *     against it WITHOUT charging again. A reaction declared at attack time
 *     (`defenderReaction`) pays through the reaction stack instead (Trick
 *     Attack doubling applies there; a pre-declared defense predates the
 *     attack, so it is never doubled).
 *   - Hunker Down upgrades a DECLARED low cover tier to high in the attack
 *     pipeline (the adjacent tier is caller-declared — the engine has no
 *     sense of which cover a defender is next to).
 *   - Skill bonuses (Stealth for Hide's -1 AP, Perception for Search's range)
 *     come from the caller or the character record (skill points + affiliated
 *     sub stat; expertise is excluded — the P3.8 sheet recompute is the
 *     authority).
 *   - Opportunity Attack's "minimum damage equal to your Power regardless of
 *     the target's guard unless the target blocks" IS the resolver's Crushing
 *     keyword, so the action rides it.
 */

import { z } from 'zod';
import type {
    CombatEngine,
    CombatActionResult,
    CombatParticipant,
    CombatState,
    PendingLyrianAttack
} from '../../engine/combat/engine.js';
import { ConditionType, DurationType } from '../../engine/combat/conditions.js';
import {
    resolveLyrianAttack,
    getLyrianAttackDamageProfile,
    type LyrianAttackKeywords,
    type LyrianDefenseReaction
} from '../../engine/combat/lyrian-attack-resolver.js';
import { createReactionStack, pushAction, pushReaction } from '../../engine/combat/reaction-stack.js';
import {
    LYRIAN_ATTACK_ACTION_AP,
    DUAL_WIELD_OFFHAND_AP_COST,
    resolveWeaponAttackProfile,
    type LyrianAttackType,
    type LyrianWeaponDamage,
    type LyrianWeaponGroupId
} from '../../engine/lyrian/weapons.js';
import {
    attemptMount,
    attemptDismount,
    getLyrianMountProfile
} from '../../engine/combat/mounted-combat.js';
import { executeLyrianAbilityUse } from './combat-lyrian-abilities.js';
import {
    getLyrianCoverDefense,
    normalizeLyrianCoverTier,
    LYRIAN_CRAWL_AP_COST,
    LYRIAN_CRAWL_MOVE_FT,
    LYRIAN_DEFAULT_SPEED_FT,
    type LyrianCoverDefenseResult
} from '../../engine/combat/lyrian-movement.js';
import {
    DOWNED_ATTACK_PROFILE,
    LYRIAN_DOWNED_ACTIONS,
    type LyrianDownedAction
} from '../../engine/combat/encounter-conclusion.js';
import type { SizeCategory } from '../../schema/encounter.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { ConcentrationRepository } from '../../storage/repos/concentration.repo.js';
import { getDb } from '../../storage/index.js';
import { breakConcentration } from '../../engine/magic/concentration.js';
import { aggregateConditionModifiers, removeLyrianCondition } from '../../engine/combat/lyrian-conditions.js';
import { mergeAssessedInfo } from '../../engine/combat/lyrian-assessment.js';
import { computeSkillCheckBonus } from '../../engine/lyrian/skill-check.js';

// ═══════════════════════════════════════════════════════════════════════════
// ACTION REGISTRY
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Lyrian-only actions (P6.7). These always route to the Lyrian executor; a
 * legacy encounter rejects them (the 5e economy has no AP/RP semantics).
 */
export const LYRIAN_ONLY_ACTIONS: readonly string[] = [
    // P7.4: ability use — the Lyrian ability pipeline (P7.1-P7.3 engines).
    // cast_spell is the tool-level alias (routes by encounter ruleset).
    'use_ability',
    // Attacks
    'light_attack', 'heavy_attack', 'precise_attack', 'thrown_attack', 'opportunity_attack',
    // Reactions & defense beyond the shared Dodge name
    'block', 'defend',
    // Tactical
    'stand', 'crawl', 'push', 'grapple', 'interact_object', 'drop_object',
    'grab_ally', 'aurasense', 'mount', 'dismount',
    // Stealth
    'hide', 'sneak', 'hunker_down', 'overwatch', 'search',
    // Escape + grunt-only
    'escape_map', 'stride',
    // P6.8: Downed Actions (rulebook L866-876) — 'crawl' above doubles as the
    // downed-state crawl; the engine gates the downed family on the state.
    'grit', 'play_dead', 'throw_rock'
];

/**
 * Action names shared with the legacy 5e tool surface. They route to the
 * Lyrian executor ONLY on a Lyrian encounter; Kept at P12.4: legacy encounters
 * keep the 5e behaviour (move/disengage stay inside handleExecuteCombatAction,
 * dodge/prepare/retreat keep their synthetic/alias behaviour in the tool).
 * AF-01: plain 'attack' joins the family — a Lyrian encounter resolves it
 * through the P6.5 attack pipeline (light by default) instead of the 5e
 * d20+bonus-vs-AC branch; legacy encounters are unaffected.
 */
export const SHARED_LYRIAN_ACTIONS: readonly string[] = [
    'move', 'disengage', 'dodge', 'prepare', 'retreat',
    // AF-01: plain attack — Lyrian resolves via the P6.5 resolver,
    // legacy keeps the 5e attack action.
    'attack'
];

export function isLyrianRoutedAction(
    action: string,
    ruleset: 'lyrian' | 'legacy' | undefined
): boolean {
    return LYRIAN_ONLY_ACTIONS.includes(action)
        || (SHARED_LYRIAN_ACTIONS.includes(action) && ruleset === 'lyrian');
}

// ═══════════════════════════════════════════════════════════════════════════
// INPUT SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The optional fields every Lyrian action may carry. Declared ONCE here and
 * spread into the execute_combat_action schema, the combat_action tool schema
 * (withSession strips undeclared fields) and the per-action schemas.
 */
export const lyrianActionExtraFields = {
    // P7.4 — ability use fields (combat_action:use_ability / cast_spell alias).
    abilityName: z.string().optional()
        .describe('Lyrian ability to use (P7.4) — name, slug, id, or indexId (catalog lookup). Required for use_ability unless spellName is given (cast_spell alias)'),
    targetId: z.string().optional()
        .describe('Target ID (single-target Lyrian actions: attacks, push, grapple, aurasense, grab_ally; use_ability single-target default)'),
    targetIds: z.array(z.string()).optional()
        .describe('Target IDs (AoE spells / multi-target abilities; use_ability: the ability resolves against every listed target)'),
    attackCount: z.number().int().min(1).optional()
        .describe('use_ability: attacks in the ability ("You make 3 light attacks"); auto-detected from the ability text otherwise'),
    potencyBonus: z.number().int().optional()
        .describe('use_ability: flat Potency bonus (e.g. Dense Mana "increasing the Potency of your next ability by 2"); potency is 11 + Focus + bonus'),
    overchargeAp: z.number().int().min(0).optional()
        .describe('use_ability: Overcharge extra AP spend ("You may spend additional AP and/or Mana to increase the power of the ability")'),
    overchargeMana: z.number().int().min(0).optional()
        .describe('use_ability: Overcharge extra Mana spend'),
    apToSpend: z.number().int().min(0).optional()
        .describe('use_ability: declared spend for an \'X\' variable AP cost marker'),
    rpToSpend: z.number().int().min(0).optional()
        .describe('use_ability: declared spend for an \'X\' variable RP cost marker'),
    manaToSpend: z.number().int().min(0).optional()
        .describe('use_ability: declared spend for an \'X\' variable Mana cost marker (e.g. Fireball II Overcharge)'),
    targetPosition: z.object({ x: z.number(), y: z.number() }).optional()
        .describe('Target position for move/sneak/crawl/stride (CRIT-003 spatial movement)'),
    damageType: z.string().optional()
        .describe('Damage type (Lyrian hierarchy; default slashing) for resistance calculation (HIGH-002)'),
    // V2-02: declared here (not only on the tool schemas) so the Lyrian
    // action definitions — which parse through lyrianActionExtraFields —
    // forward the item's printed range/fixed damage to the executor.
    range: z.number().int().min(5).max(600).optional()
        .describe('Reach or range of the attack in feet. Omit for melee (5ft). Thrown Attack: the item printed range (e.g. 40ft for Grapeshot/Flame Oil) overrides the 15ft generic default (V2-02)'),
    damage: z.union([z.number(), z.string()]).optional()
        .describe('Damage amount (number) or dice expression (e.g., "1d6+2"). Lyrian attacks: a numeric value is the item printed FIXED damage (V2-02)'),
    attackType: z.enum(['light', 'heavy', 'precise']).optional()
        .describe('Lyrian attack type (Light 1 AP / Heavy 2 AP / Precise 2 AP)'),
    weaponGroup: z.string().optional()
        .describe('Weapon group id (P8.4) — validates the group, applies its AP cost/Pinpoint/two-handed-melee rules'),
    isTwoHanded: z.boolean().optional().describe('Weapon grip override (Two-Handed melee Heavy deals 5d6)'),
    isProficient: z.boolean().optional().describe('Weapon proficiency (omitted = derived from the actor character\'s persisted weaponProficiencies, default proficient; unproficient downgrades to improvised)'),
    dualWield: z.boolean().optional()
        .describe('Dual Wield off-hand: "another light attack with the second weapon for 0 AP" (once per turn)'),
    defenderReaction: z.enum(['dodge', 'block', 'none']).optional()
        .describe('Defender reaction (paid through the reaction stack; Trick Attack doubles RP). Pass "none" to explicitly decline reacting without spending RP.'),
    awaitReaction: z.boolean().optional()
        .describe('Progressive combat: force rolling accuracy + damage first and pausing BEFORE applying HP so the defender can choose Dodge (RP), Block (RP), or Do Nothing (defaults ON for PC defenders with affordable RP).'),
    skipReactionWindow: z.boolean().optional()
        .describe('Explicitly bypass the progressive RP/Guard reaction pause and resolve immediately (GM override / automated fixtures).'),
    pendingAttackId: z.string().optional()
        .describe('ID of an open pending attack/push awaiting a defender reaction (returned when an action pauses). Resolved via dodge, block, push+resist, cancelPendingAttack, or re-calling the attack with defenderReaction.'),
    cancelPendingAttack: z.boolean().optional()
        .describe('FILO reaction cancellation (RB L522): cancel pendingAttackId (e.g. defender moved out of range via a reaction ability) and refund the attacker AP/RP/Mana.'),
    incomingDamage: z.number().int().min(0).optional()
        .describe('Block (RB L632): spend 1 RP (0 with Defend) to Block non-attack damage (AoE save, trap, Burning, falling) using Block Guard.'),
    nonLethal: z.boolean().optional()
        .describe('Unarmed attack (RB L1208): non-lethal strike — dropping a target to 0 HP renders them Downed instead of killing Grunts.'),
    drawWeapon: z.boolean().optional()
        .describe('Small Weapons (Hidden Weapon, RB L1227): mark drawing the weapon this attack to trigger the 1/combat Trick Attack.'),
    coverTier: z.string().optional()
        .describe('Defender cover tier (none/low/high/full; legacy aliases normalize) — P6.6 cover defense'),
    mountId: z.string().optional().describe('Mount roster slug (P6.10: horse, boar, wolf, pegasus, wyvern, giant-dragonfly)'),
    distanceFt: z.number().int().min(0).optional().describe('Declared distance in ft (movement, mount reach)'),
    difficultTerrainFt: z.number().int().min(0).optional().describe('Difficult-terrain portion of a move (counts double)'),
    directionDeg: z.number().int().min(0).max(359).optional().describe('Overwatch cone direction in degrees (0 = +x, atan2 convention)'),
    stealthBonus: z.number().int().optional()
        .describe('Effective Stealth skill bonus (Hide costs 2 AP instead of 3 at +10)'),
    perceptionBonus: z.number().int().optional()
        .describe('Effective Perception bonus (Search range +10ft per +5)'),
    endedInCover: z.boolean().optional()
        .describe('Sneak: caller-declared cover at the end position (overrides the prop scan)'),
    apCost: z.number().int().min(0).optional().describe('Declared AP cost (Interact With Object X AP; Prepare 1-2 AP; ability-driven attacks — gates the Trick Attack AP <= 2 rule)'),
    resist: z.boolean().optional().describe('Push: the target spends 1 RP to not get pushed'),
    release: z.boolean().optional().describe('Grapple/Grab Ally: let go (0 AP)'),
    escapeWith: z.enum(['ap', 'rp']).optional().describe('Grapple escape: spend 1 AP (default) or 1 RP'),
    destinationOccupied: z.boolean().optional().describe('Dismount: the chosen step-off spot is occupied'),
    attemptFast: z.boolean().optional().describe('Mount/Dismount: attempt the faster DC20 Riding check (0 AP on success)'),
    ridingSkillPoints: z.number().int().min(0).optional().describe('Riding skill points for the fast mount/dismount check'),
    seed: z.string().optional().describe('Deterministic seed for the check dice'),
    description: z.string().optional().describe('Free-text action description (Interact/Prepare/Drop Object)'),
    trigger: z.string().optional().describe('Prepare: the stated trigger'),
    // AUDIT-FIX-2 — lore/rules audit findings 6, 9 & 16.
    searchAreaCenter: z.object({ x: z.number(), y: z.number() }).optional()
        .describe('Search: center of the 20x20ft search area (defaults to the actor position; RB L856)'),
    coverDestroyed: z.boolean().optional()
        .describe('Attack: the attack destroys the cover behind the defender — its bonus is nullified (RB L688)'),
    peeking: z.boolean().optional()
        .describe('Attack: ranged attacker Peeks — cover is regarded as one tier lower (RB L690-694)')
};

/** The Lyrian executor's input shape (a superset-compatible subset of the tool args). */
export const LyrianActionInputSchema = z.object({
    encounterId: z.string(),
    action: z.string(),
    actorId: z.string(),
    ...lyrianActionExtraFields
});

export type LyrianActionInput = z.infer<typeof LyrianActionInputSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// RESULT SHAPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The machine-readable action report. Embedded by the handler as a
 * LYRIAN_ACTION_JSON block and merged into the tool's COMBAT_ACTION_JSON.
 */
export interface LyrianActionReport {
    lyrianAction: true;
    action: string;
    success: boolean;
    apSpent: number;
    rpSpent: number;
    message: string;
    effect?: string;
    [key: string]: unknown;
}

export interface LyrianExecutionResult {
    report: LyrianActionReport;
    /** CombatActionResult shape for the shared save/log tail. */
    result: CombatActionResult;
    output: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/** "Thrown Attack: ... up to 15ft range" (L856). */
const LYRIAN_THROWN_MAX_FT = 15;
/** "Aurasense: 0 AP: ... within 120ft" (L817). */
const LYRIAN_AURASENSE_MAX_FT = 120;
/** "Defend: 3 AP" (L832). */
const LYRIAN_DEFEND_AP_COST = 3;
/** "Disengage: 2 AP" (L836). */
const LYRIAN_DISENGAGE_AP_COST = 2;
/** "Push: 2 AP" (L858). */
const LYRIAN_PUSH_AP_COST = 2;
/** "Grapple: 4 AP ... Upkeep 4 AP" (L864). */
const LYRIAN_GRAPPLE_AP_COST = 4;
/** "When their escape power is equal to 8, the target successfully escapes." */
const LYRIAN_GRAPPLE_ESCAPE_POWER = 8;
/** "Sneak/Hunker Down/Overwatch/Search: 2 AP". */
const LYRIAN_STEALTH_ACTION_AP_COST = 2;
/** "Retreat/Stride: 1 AP" (non-heroic actions, L878-884). */
const LYRIAN_NON_HEROIC_AP_COST = 1;

/** Size ordering for "same size or smaller" / "not larger than you" checks. */
const LYRIAN_SIZE_RANK: Record<SizeCategory, number> = {
    tiny: 0, small: 1, medium: 2, large: 3, huge: 4, gargantuan: 5
};

export function requireState(engine: CombatEngine): CombatState {
    const state = engine.getState();
    if (!state) throw new Error('No active combat');
    return state;
}

export function requireLyrianRuleset(state: CombatState, actionName: string): void {
    if (state.ruleset !== 'lyrian') {
        throw new Error(
            `${actionName} is a Lyrian action — this encounter runs the legacy 5e ruleset ` +
            '(create the encounter with Lyrian participant state to use it)'
        );
    }
}

export function findParticipant(state: CombatState, id: string): CombatParticipant {
    const participant = state.participants.find(p => p.id === id);
    if (!participant) throw new Error(`Participant ${id} not found`);
    return participant;
}

/** D&D-simplified Chebyshev distance (diagonal = 5ft), same as measure_distance. */
function lyrianDistanceFt(
    a: { x: number; y: number },
    b: { x: number; y: number }
): number {
    return Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 5;
}

function sizeRank(participant: CombatParticipant): number {
    return LYRIAN_SIZE_RANK[participant.size ?? 'medium'] ?? 2;
}

function spendAp(actor: CombatParticipant, cost: number, actionName: string): void {
    const ap = actor.ap ?? 0;
    if (ap < cost) {
        throw new Error(
            `${actor.name} cannot pay ${cost} AP for ${actionName} (${ap} AP available)`
        );
    }
    actor.ap = ap - cost;
    // Laceration Injury (RB L941): "If you use all of your available AP in a
    // turn you immediately receive 1d6 true damage" — the start-of-turn tick
    // reads this flag (engine.ts lyrianConditionTickActor).
    if ((actor.ap ?? 0) === 0) actor.spentAllApThisTurn = true;
}

function spendRp(actor: CombatParticipant, cost: number, actionName: string): void {
    const rp = actor.rp ?? 0;
    if (rp < cost) {
        throw new Error(
            `${actor.name} cannot pay ${cost} RP for ${actionName} (${rp} RP available)`
        );
    }
    actor.rp = rp - cost;
}

/**
 * The action ledger: Escape Map's "spend all your AP to escape as your first
 * action of the turn" rule and the non-heroic "once per turn only" limit read
 * it. The defensive family (Dodge/Block/Defend) does NOT append — "except from
 * actions in which you defend yourself from things damaging you".
 */
export function trackLyrianAction(actor: CombatParticipant, actionName: string): void {
    actor.lyrianActionsThisTurn = [...(actor.lyrianActionsThisTurn ?? []), actionName];
    // P6.8: "This state ends when you take any action other than Play Dead."
    if (actionName !== 'play_dead' && actor.playingDead === true) {
        actor.playingDead = false;
    }
}

/**
 * Is `targetPos` inside a watcher's active Overwatch cone? The cone is
 * 90 degrees wide (±45° around `directionDeg`) and 90ft long; the direction
 * uses the atan2(dy, dx) degree convention (0 = +x).
 */
function isInsideOverwatchCone(
    watcher: CombatParticipant,
    targetPos: { x: number; y: number } | undefined
): boolean {
    const cone = watcher.overwatchCone as
        { directionDeg?: unknown; rangeFt?: unknown } | null | undefined;
    if (!cone || typeof cone.directionDeg !== 'number') return false;
    if (!watcher.position || !targetPos) return false;
    const rangeFt = typeof cone.rangeFt === 'number' ? cone.rangeFt : 90;
    if (lyrianDistanceFt(watcher.position, targetPos) > rangeFt) return false;
    const angleTo =
        (Math.atan2(targetPos.y - watcher.position.y, targetPos.x - watcher.position.x) * 180) / Math.PI;
    const delta = (((angleTo - cone.directionDeg) % 360) + 540) % 360 - 180;
    return Math.abs(delta) <= 45;
}

/**
 * Effective skill bonus from the character record: invested skill points +
 * the affiliated sub stat (Stealth → Cunning, Perception → Awareness).
 * Expertise is excluded — the P3.8 sheet recompute is the authority.
 */
function characterSkillBonus(actorId: string, skill: 'stealth' | 'perception'): number {
    try {
        const charRepo = new CharacterRepository(getDb());
        const character = charRepo.findById(actorId);
        if (!character) return 0;
        // Reuses canonical Lyrian skill bonus math: affiliated sub stat - starvation + skill pts + highest matching expertise.
        const { totalBonus } = computeSkillCheckBonus({
            skill,
            skillPoints: character.skills?.[skill] ?? 0,
            subStats: character.subStats,
            expertises: character.expertises ?? [],
            starvationLevel: character.starvationLevel ?? 0,
        });
        return totalBonus;
    } catch {
        return 0;
    }
}

/** Parse Step 6 material bonus strings: "+1", "+1/+1", "+2/+1", "+2/+2" -> { focus, power }. */
function parseMaterialStatBonus(bonus: unknown): { focus: number; power: number } {
    if (typeof bonus !== 'string') return { focus: 0, power: 0 };
    const pair = /^\+(\d+)\/\+(\d+)$/.exec(bonus.trim());
    if (pair) return { focus: Number(pair[1]), power: Number(pair[2]) };
    const single = /^\+(\d+)$/.exec(bonus.trim());
    if (single) return { focus: Number(single[1]), power: Number(single[1]) };
    return { focus: 0, power: 0 };
}

/** Read Step 6 equipped weapon `properties.mod` (bonus, damageType conversion, shieldbreaker). */
function getEquippedWeaponMod(actorId: string): {
    name?: string;
    focusBonus: number;
    powerBonus: number;
    damageType?: string;
    shieldbreaker: boolean;
} {
    try {
        const inv = new InventoryRepository(getDb()).getInventoryWithDetails(actorId);
        const mainWeapon = inv.items.find(
            (e) => e.equipped && e.item.type === 'weapon' && (e.slot === 'main_hand' || !e.slot),
        );
        const mod = (mainWeapon?.item.properties as Record<string, unknown> | undefined)?.mod as Record<string, unknown> | undefined;
        if (!mod) return { focusBonus: 0, powerBonus: 0, shieldbreaker: false };
        const { focus, power } = parseMaterialStatBonus(mod.bonus);
        const modName = typeof mod.name === 'string' ? mod.name : undefined;
        const damageType = typeof mod.damageType === 'string' ? mod.damageType.toLowerCase() : undefined;
        const shieldbreaker = mod.id === 'nullite' || (typeof mod.effect === 'string' && /shieldbreaker/i.test(mod.effect));
        return { name: modName, focusBonus: focus, powerBonus: power, damageType, shieldbreaker };
    } catch {
        return { focusBonus: 0, powerBonus: 0, shieldbreaker: false };
    }
}

/** Read Step 6 equipped armor `properties.mod` elemental DR entries (e.g. Corvuskite DR 5 vs Dark). */
function getEquippedArmorModDrs(targetId: string): Array<{ type: string; amount: number; name?: string }> {
    try {
        const inv = new InventoryRepository(getDb()).getInventoryWithDetails(targetId);
        const out: Array<{ type: string; amount: number; name?: string }> = [];
        for (const e of inv.items) {
            if (!e.equipped || e.item.type !== 'armor') continue;
            const mod = (e.item.properties as Record<string, unknown> | undefined)?.mod as Record<string, unknown> | undefined;
            if (!mod) continue;
            if (typeof mod.element === 'string' && typeof mod.dr === 'number' && mod.dr > 0) {
                out.push({
                    type: mod.element.toLowerCase(),
                    amount: mod.dr,
                    name: typeof mod.name === 'string' ? mod.name : undefined,
                });
            }
        }
        return out;
    } catch {
        return [];
    }
}

function characterSubStats(actorId: string): Record<string, number> | undefined {
    try {
        const charRepo = new CharacterRepository(getDb());
        return charRepo.findById(actorId)?.subStats as Record<string, number> | undefined;
    } catch {
        return undefined;
    }
}

/**
 * AF-07: weapon proficiency for an attack whose caller did NOT declare
 * `isProficient`. Derived from the actor's persisted `weaponProficiencies`
 * against the declared weapon group (matched case-insensitively; a proficiency
 * entry covers the group when it equals it or names it as a prefix, so
 * "Polearms"/"polearm" both match). No character record, or no recorded
 * proficiencies (the legacy/NPC default `[]`), stays proficient so legacy and
 * NPC fixtures never silently downgrade to improvised.
 */
function characterWeaponProficiency(actorId: string, weaponGroup: string): boolean {
    try {
        const charRepo = new CharacterRepository(getDb());
        const proficiencies = charRepo.findById(actorId)?.weaponProficiencies;
        if (!proficiencies || proficiencies.length === 0) return true;
        const group = weaponGroup.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        return proficiencies
            .map(entry => entry.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
            .some(entry => entry === group || entry.startsWith(group));
    } catch {
        return true;
    }
}

/** Shared no-target-change result scaffolding for the non-attack actions. */
function simpleResult(
    _actionName: string,
    actor: CombatParticipant,
    report: LyrianActionReport,
    output: string
): LyrianExecutionResult {
    return {
        report,
        result: {
            type: 'attack', // placeholder type — the log tail only reads HP fields
            success: true,
            actor: { id: actor.id, name: actor.name },
            target: {
                id: actor.id, name: actor.name,
                hpBefore: actor.hp, hpAfter: actor.hp, maxHp: actor.maxHp
            },
            defeated: false,
            message: report.message,
            detailedBreakdown: output
        },
        output
    };
}

function auraTierName(unitTier: string | undefined): string {
    if (unitTier === 'boss') return 'Boss';
    if (unitTier === 'grunt') return 'Grunt';
    return 'Heroic';
}

/**
 * Is there a cover prop adjacent (Chebyshev <= 1 square) to `pos`? Shared by
 * Hide's cover precondition (RB L566/L838) and Sneak's "end in cover" check.
 */
function coverAdjacentTo(state: CombatState, pos: { x: number; y: number }): boolean {
    return (state.props ?? []).some(prop => {
        if (!prop.cover || prop.cover === 'none') return false;
        if (normalizeLyrianCoverTier(prop.cover) === 'none') return false;
        const [px, py] = prop.position.split(',').map(Number);
        return Math.max(Math.abs(px - pos.x), Math.abs(py - pos.y)) <= 1;
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// ATTACKS (P6.5 resolver + P6.4 reaction stack + P8.4 weapon profiles)
// ═══════════════════════════════════════════════════════════════════════════

function finalizePendingLyrianAttack(
    engine: CombatEngine,
    state: CombatState,
    pending: PendingLyrianAttack,
    reactionChoice: LyrianDefenseReaction,
    reactionSource: 'none' | 'at-attack' | 'declared' | 'pending_reaction',
    reactionRpPaid: number,
    weaponModNote?: string,
    coverDefense?: LyrianCoverDefenseResult | null,
): LyrianExecutionResult {
    const actor = findParticipant(state, pending.attackerId);
    const target = findParticipant(state, pending.targetId);

    const armorModDrs = getEquippedArmorModDrs(target.id);
    const damageReductions = armorModDrs.map((d) => ({ type: d.type, amount: d.amount }));

    // Replay the EXACT frozen accuracy d20 & damage dice so the defender sees identical numbers.
    let dieIdx = 0;
    const resolution = resolveLyrianAttack({
        attacker: {
            power: pending.attackerPower,
            focus: pending.attackerFocus,
            attackType: pending.attackType,
            isTwoHandedMelee: pending.isTwoHandedMelee,
            accuracyBonus: pending.accuracyBonus,
            damageType: pending.damageType,
            keywords: pending.keywords as LyrianAttackKeywords,
            damageProfile: pending.damageProfile as LyrianWeaponDamage | undefined,
            damageModifiers: pending.damageBonus !== 0
                ? [{ kind: 'flat', value: pending.damageBonus }]
                : undefined,
            conditionModifiers: aggregateConditionModifiers(actor.lyrianConditions ?? []),
        },
        defender: {
            evasion: pending.effectiveEvasion,
            dodgeEvasion: pending.dodgeEvasion,
            guard: pending.effectiveGuard,
            blockGuard: pending.blockGuard,
            hp: target.hp,
            tempHp: target.tempHp ?? 0,
            resistances: target.resistances,
            vulnerabilities: target.vulnerabilities,
            immunities: target.immunities,
            damageReductions: damageReductions.length > 0 ? damageReductions : undefined,
            incomingDamageBonus: new Set(target.injuries ?? []).has('wound') ? 1 : 0,
            inFullCover: pending.inFullCover,
            conditionModifiers: aggregateConditionModifiers(target.lyrianConditions ?? []),
        },
        reaction: reactionChoice,
        rollD20: () => pending.accuracyRoll,
        rollDie: (sides) => {
            if (dieIdx < pending.damageDice.length) {
                return pending.damageDice[dieIdx++]!;
            }
            return engine.lyrianDice().rollDie(sides);
        },
    });

    // Remove pending frame once resolved
    if (Array.isArray(state.pendingAttacks)) {
        state.pendingAttacks = state.pendingAttacks.filter((p) => p.id !== pending.id);
    }

    // Apply weapon group passive adjustments that modify HP post-resolver:
    //   - Axes (Wild Swing, RB L1227): on a miss, deal 4 (Light) or 8 (Heavy/Precise) reduced by Guard (min 1; no on-damage).
    //   - Bludgeoning (Hollow Blow, RB L1227): +2 (Light/Precise) or +4 (Heavy) bonus damage when target Blocks.
    //   - Heavy Blades / 2H Longsword (Overpower / Versatile, RB L1227): extra unmaximized crit die (kept even if Blocked).
    let passiveHpDelta = 0;
    const passiveNotes: string[] = [];
    if (!resolution.accuracy.hit && pending.wildSwingDamage && pending.wildSwingDamage > 0) {
        const wildDmg = Math.max(1, pending.wildSwingDamage - pending.effectiveGuard);
        passiveHpDelta += wildDmg;
        passiveNotes.push(`Wild Swing (Axe miss): ${wildDmg} damage (${pending.wildSwingDamage} - Guard ${pending.effectiveGuard}, min 1; no on-damage)`);
    }
    if (resolution.accuracy.hit && reactionChoice === 'block' && pending.hollowBlowBonus && pending.hollowBlowBonus > 0) {
        passiveHpDelta += pending.hollowBlowBonus;
        passiveNotes.push(`Hollow Blow (Bludgeoning vs Block): +${pending.hollowBlowBonus} damage`);
    }
    if (resolution.accuracy.hit && resolution.critical && pending.overpowerCritDice) {
        const sides = pending.overpowerCritDice === '1d12' ? 12 : 4;
        const critExtra = engine.lyrianDice().rollDie(sides);
        passiveHpDelta += critExtra;
        passiveNotes.push(`Crit Bonus (${pending.overpowerCritDice}): +${critExtra} extra damage (kept even if Blocked)`);
    }

    // --- Apply ---------------------------------------------------------------
    const hpBefore = target.hp;
    if (resolution.pools.temp) {
        target.tempHp = Math.max(0, (target.tempHp ?? 0) - resolution.pools.temp.absorbed);
    }
    let nextHp = resolution.hpAfter;
    if (passiveHpDelta > 0) {
        const tempLeft = target.tempHp ?? 0;
        const tempAbsorb = Math.min(tempLeft, passiveHpDelta);
        if (tempAbsorb > 0) target.tempHp = tempLeft - tempAbsorb;
        nextHp -= (passiveHpDelta - tempAbsorb);
    }
    target.hp = nextHp;
    const totalHpLost = hpBefore - target.hp;
    const isNowDowned = target.hp <= 0;

    // Canon: "Expose is removed once the target is critically hit (regardless of if they defend or not)."
    let exposeRemoved = false;
    if (resolution.critical && (target.lyrianConditions ?? []).some((c) => c.id === 'expose')) {
        const res = removeLyrianCondition(target.lyrianConditions ?? [], 'expose');
        if (res.removed) {
            target.lyrianConditions = res.conditions;
            exposeRemoved = true;
        }
    }

    if (isNowDowned) {
        // RB L1208: non-lethal unarmed attacks knock targets Downed instead of killing Grunts.
        if (pending.nonLethal && target.unitTier === 'grunt') {
            target.isDowned = true;
            passiveNotes.push('Non-lethal Unarmed: Grunt knocked unconscious (Downed) instead of slain (RB L1208)');
        } else {
            engine.applyLyrianDownedTransitions(target.id);
        }
        try {
            const concDb = getDb();
            breakConcentration(
                { characterId: target.id, reason: 'downed' },
                new ConcentrationRepository(concDb),
                new CharacterRepository(concDb),
            );
        } catch {
            // Non-DB participants (mounts, tokens) have no character row.
        }
    }
    // RB L1228: Set of Missiles does NOT break Hiding when attacking from stealth.
    if (!pending.isSetOfMissiles) {
        actor.isHiding = false;
    } else if (actor.isHiding === true) {
        passiveNotes.push('Set of Missiles: stealth preserved (RB L1228)');
    }
    target.attackedSinceLastTurn = true;
    trackLyrianAction(actor, pending.actionName);

    try {
        const charRepo = new CharacterRepository(getDb());
        if (charRepo.findById(target.id)) {
            charRepo.update(target.id, { hp: target.hp });
        }
    } catch {
        // Non-DB participants (mounts, tokens) have no character row.
    }

    // --- Report --------------------------------------------------------------
    const outcome = resolution.accuracy.hit
        ? (totalHpLost > 0 ? `hits ${target.name} for ${totalHpLost} damage` : `hits ${target.name} (0 damage after pools)`)
        : (totalHpLost > 0 ? `misses ${target.name} (Wild Swing deals ${totalHpLost} damage)` : `misses ${target.name}`);
    const report: LyrianActionReport = {
        lyrianAction: true,
        action: pending.actionName,
        success: true,
        apSpent: pending.apSpent,
        rpSpent: pending.rpSpent + reactionRpPaid,
        defenderRpPaid: reactionRpPaid,
        attackType: pending.attackType,
        damageType: pending.damageType,
        hit: resolution.accuracy.hit,
        critical: resolution.critical,
        damage: totalHpLost,
        reaction: reactionChoice,
        reactionSource,
        trickAttack: pending.trickAttack,
        crushingMinimum: resolution.crushingMinimum,
        meleeOpportunityAttackers: pending.meleeOpportunityAttackers,
        downedTarget: pending.targetWasDowned,
        coverDefense: coverDefense ?? null,
        coverCanon: pending.coverCanon,
        exposeRemoved,
        pendingAttackId: pending.id,
        weaponMod: weaponModNote ?? null,
        weaponPassiveNotes: passiveNotes,
        message: `${actor.name} ${outcome}`,
        effect: `${pending.attackType} attack (${pending.damageType}) on ${target.name}: ${outcome}`
            + (pending.trickAttack ? ' (Trick Attack — double RP to react)' : '')
            + (exposeRemoved ? ' [Expose consumed on crit]' : '')
            + (passiveNotes.length > 0 ? ` [${passiveNotes.join('; ')}]` : ''),
    };

    let output = `⚔️ LYRIAN ${pending.attackType.toUpperCase()} ATTACK — ${actor.name} → ${target.name}\n`;
    if (pending.actionName === 'opportunity_attack') {
        output += `Opportunity Attack — ${pending.attackType === 'light' ? '0 RP' : '1 RP'} light/heavy-precise melee reaction\n`;
    }
    if (pending.actionName === 'thrown_attack') {
        output += `Thrown Attack — up to ${LYRIAN_THROWN_MAX_FT}ft; weapon group abilities do not trigger\n`;
        if (pending.meleeOpportunityAttackers.length > 0) {
            output += `  A ranged attack provokes opportunity attacks from `
                + `${pending.meleeOpportunityAttackers.join(', ')} (enemies in melee range, RB L676)\n`;
        }
    }
    if (weaponModNote) output += `  Weapon Mod: ${weaponModNote}\n`;
    if (armorModDrs.length > 0) {
        output += `  Armor DR: ${armorModDrs.map((d) => `${d.name ?? 'mod'} (${d.amount} vs ${d.type})`).join(', ')}\n`;
    }
    if (target.isDowned === true) {
        output += `  Downed target — Sure Hit + Full Pierce (RB L706)\n`;
    }
    if (pending.trickAttack) {
        output += `🎭 Trick Attack — the target must spend double RP to react\n`;
    }
    output += resolution.breakdown.map((line) => `  • ${line}`).join('\n') + '\n';
    if (exposeRemoved) output += `  ↳ Expose consumed on critical hit!\n`;
    if (pending.coverCanon) output += `  Cover: ${pending.coverCanon}\n`;
    if (reactionSource === 'declared') {
        output += `  ${target.name}'s declared ${reactionChoice} resolves (RP paid at declaration)\n`;
    } else if (reactionSource === 'pending_reaction') {
        output += `  ${target.name} reacted to pending attack ${pending.id} with ${reactionChoice}\n`;
    }
    if (passiveNotes.length > 0) {
        output += `  Weapon Passives: ${passiveNotes.join(' · ')}\n`;
    }
    output += `Costs: ${pending.apSpent} AP spent (${actor.ap ?? 0} remaining)`;
    if (reactionRpPaid > 0) {
        output += ` | ${target.name} paid ${reactionRpPaid} RP to ${reactionChoice}`;
    }
    output += '\n' + report.effect;

    return {
        report,
        result: {
            type: 'attack',
            success: resolution.accuracy.hit,
            actor: { id: actor.id, name: actor.name },
            target: {
                id: target.id, name: target.name,
                hpBefore, hpAfter: target.hp, maxHp: target.maxHp,
            },
            defeated: target.hp <= 0,
            damage: totalHpLost,
            message: report.message,
            detailedBreakdown: output,
        },
        output,
    };
}

function resolveReactionPayment(
    actor: CombatParticipant,
    target: CombatParticipant,
    actionName: string,
    trickAttack: boolean,
    reactionChoice: LyrianDefenseReaction,
    apRefundOnFail: number,
): number {
    if (reactionChoice === 'none') return 0;
    const baseRp = target.freeDefenseActive === true ? 0 : 1;
    const stack = createReactionStack({ [target.id]: target.rp ?? 0 });
    pushAction(stack, {
        id: `${actionName}:${actor.id}`,
        actorId: actor.id,
        actionName,
        kind: 'action',
        targetIds: [target.id],
        costs: { ap: 0, rp: 0, mana: 0 },
        isTrickAttack: trickAttack,
        execute: (world) => world,
    });
    let reactionRpPaid = 0;
    try {
        const frame = pushReaction(stack, {
            id: `reaction:${target.id}`,
            actorId: target.id,
            actionName: reactionChoice,
            kind: 'reaction',
            targetIds: [],
            costs: { ap: 0, rp: baseRp, mana: 0 },
            execute: (world) => world,
        });
        reactionRpPaid = frame.costs.rp;
    } catch (error) {
        if (apRefundOnFail > 0) actor.ap = (actor.ap ?? 0) + apRefundOnFail;
        throw new Error(
            `${target.name} cannot pay for ${reactionChoice} against ${actor.name}: `
            + `${(error as Error).message}`,
        );
    }
    target.rp = (target.rp ?? 0) - reactionRpPaid;
    if (target.freeDefenseActive === true) target.freeDefenseActive = false;
    return reactionRpPaid;
}

function executeLyrianAttack(
    engine: CombatEngine,
    input: LyrianActionInput,
    actionName: string
): LyrianExecutionResult {
    const state = requireState(engine);
    requireLyrianRuleset(state, actionName);

    // ─── Phase 2: Resolve or Cancel an already-open pending attack reaction ─
    if (input.pendingAttackId) {
        const pending = (state.pendingAttacks ?? []).find((p) => p.id === input.pendingAttackId);
        if (!pending) {
            throw new Error(
                `Pending attack '${input.pendingAttackId}' not found (already resolved or expired).`,
            );
        }
        const actor = findParticipant(state, pending.attackerId);
        const target = findParticipant(state, pending.targetId);

        // RB L522-524 (FILO Reaction Cancellation): refund exact AP/RP/Mana if target invalidated the attack!
        if (input.cancelPendingAttack === true) {
            state.pendingAttacks = (state.pendingAttacks ?? []).filter((p) => p.id !== pending.id);
            actor.ap = Math.min(actor.maxAp ?? 99, (actor.ap ?? 0) + pending.apSpent);
            actor.rp = Math.min(actor.maxRp ?? 99, (actor.rp ?? 0) + pending.rpSpent);
            const manaRefund = pending.abilityMeta?.manaSpent ?? 0;
            if (manaRefund > 0) {
                actor.mana = Math.min(actor.maxMana ?? 99, (actor.mana ?? 0) + manaRefund);
            }
            const report: LyrianActionReport = {
                lyrianAction: true,
                action: pending.actionName,
                success: true,
                apSpent: 0,
                rpSpent: 0,
                cancelled: true,
                pendingAttackId: pending.id,
                refunded: { ap: pending.apSpent, rp: pending.rpSpent, mana: manaRefund },
                message: `Pending attack ${pending.id} cancelled — refunded ${pending.apSpent} AP`
                    + (pending.rpSpent ? `, ${pending.rpSpent} RP` : '')
                    + (manaRefund ? `, ${manaRefund} Mana` : '')
                    + ` to ${actor.name} (RB L522).`,
                effect: `Attack cancelled by reaction; full cost refunded to ${actor.name}.`,
            };
            return simpleResult(actionName, actor, report,
                `↩️ FILO REACTION CANCEL — ${pending.id}\n${report.message}`);
        }

        const reactionChoice: LyrianDefenseReaction = input.defenderReaction ?? 'none';
        const reactionRpPaid = resolveReactionPayment(actor, target, pending.actionName, pending.trickAttack, reactionChoice, 0);
        return finalizePendingLyrianAttack(engine, state, pending, reactionChoice, 'pending_reaction', reactionRpPaid);
    }

    const actor = findParticipant(state, input.actorId);
    if (!input.targetId) throw new Error(`${actionName} requires targetId`);
    let target = findParticipant(state, input.targetId);

    // RB L864 (Grapple): "rendering the target incapable of any attacks."
    if (actor.grappledBy != null) {
        throw new Error(
            `${actor.name} is grappled by ${actor.grappledBy} and cannot make attacks (RB L864). `
            + 'Use grapple with escapeWith ("ap" or "rp") to build escape power to 8.',
        );
    }

    // RB L864 (Grapple): "Any attacks directed at the target instead deals damage to you,
    // and you cannot defend against these attacks."
    let redirectedFromGrappleTarget: string | null = null;
    if (target.grappledBy != null) {
        const grappler = state.participants.find((p) => p.id === target.grappledBy);
        if (grappler && grappler.hp > 0) {
            redirectedFromGrappleTarget = target.name;
            target = grappler;
        }
    }

    const attackType: LyrianAttackType =
        input.attackType
        ?? (actionName === 'heavy_attack' ? 'heavy'
            : actionName === 'precise_attack' ? 'precise'
            : 'light');

    // --- Costs (rulebook §Actions in combat) -------------------------------
    let apCost: number;
    let rpCost = 0;
    const keywords: LyrianAttackKeywords = {};
    let isTwoHandedMelee = false;
    let damageProfile: LyrianWeaponDamage | undefined;

    if (actionName === 'opportunity_attack') {
        apCost = 0;
        rpCost = attackType === 'light' ? 0 : 1;
        keywords.crushing = true;
    } else if (actionName === 'thrown_attack') {
        if (attackType === 'precise') {
            throw new Error('Thrown Attack is a light (1 AP) or heavy (2 AP) attack only');
        }
        apCost = LYRIAN_ATTACK_ACTION_AP[attackType];
        const thrownMaxFt = input.range ?? LYRIAN_THROWN_MAX_FT;
        if (actor.position && target.position) {
            const distance = lyrianDistanceFt(actor.position, target.position);
            if (distance > thrownMaxFt) {
                throw new Error(
                    `Thrown Attack reaches ${thrownMaxFt}ft — the target is ${distance}ft away`
                );
            }
        }
    } else {
        apCost = LYRIAN_ATTACK_ACTION_AP[attackType];
    }

    // --- Weapon profile (P8.4) + Weapon Group Passives (RB L1226-1243) -------
    const WEAPON_GROUP_ALIASES: Record<string, string> = {
        pickaxe: 'axe',
        sickle: 'axe',
        hori: 'small',
        smiths_hammer: 'bludgeoning',
        'smiths-hammer': 'bludgeoning',
    };
    const canonicalWeaponGroup = input.weaponGroup
        ? (WEAPON_GROUP_ALIASES[input.weaponGroup.toLowerCase()] ?? input.weaponGroup.toLowerCase())
        : undefined;
    let wildSwingDamage = 0;
    let hollowBlowBonus = 0;
    let overpowerCritDice: '1d4' | '1d12' | undefined;
    let isSetOfMissiles = false;
    let isShotgun = false;
    let weaponFlatDamageBonus = 0;
    let armorPierceGuardDelta = 0;
    let smallWeaponTrickBonus = false;
    const distanceFtForPassives = (actor.position && target.position)
        ? lyrianDistanceFt(actor.position, target.position)
        : undefined;

    if (canonicalWeaponGroup) {
        const profile = resolveWeaponAttackProfile({
            weapon: {
                group: canonicalWeaponGroup as LyrianWeaponGroupId | 'unarmed' | 'improvised',
                isTwoHanded: input.isTwoHanded
            },
            isProficient: input.isProficient ?? characterWeaponProficiency(actor.id, canonicalWeaponGroup),
            attackType,
            dualWieldUsedThisTurn: actor.dualWieldUsedThisTurn ?? false
        });
        apCost = profile.apCost;
        if (profile.hasPinpoint) keywords.pinpoint = true;
        isTwoHandedMelee = profile.isTwoHanded && profile.effectiveRangeFt === null;
        damageProfile = profile.damage;

        // Twinblade (Twin Strike, RB L1227) allows dual-wield even though it is Two-Handed!
        if (input.dualWield) {
            const canDualWield = profile.canUseDualWieldOffhand
                || (canonicalWeaponGroup === 'twinblade' && attackType === 'light' && !(actor.dualWieldUsedThisTurn ?? false));
            if (!canDualWield) {
                throw new Error(
                    'Dual Wield requires a basic light attack with a One-Handed weapon (or Twinblade), unused this turn ' +
                    '("another light attack with the second weapon for 0 AP")'
                );
            }
            apCost = DUAL_WIELD_OFFHAND_AP_COST;
        }

        // Signature weapon group passives (only when proficient!)
        if (profile.isProficient) {
            if (canonicalWeaponGroup === 'katana') keywords.keen = true;
            if (canonicalWeaponGroup === 'axe') wildSwingDamage = attackType === 'light' ? 4 : 8;
            if (canonicalWeaponGroup === 'bludgeoning') hollowBlowBonus = attackType === 'heavy' ? 4 : 2;
            if (canonicalWeaponGroup === 'heavy_blade') overpowerCritDice = attackType === 'heavy' ? '1d12' : '1d4';
            if (canonicalWeaponGroup === 'longsword' && profile.isTwoHanded) overpowerCritDice = '1d4';
            if (canonicalWeaponGroup === 'crossbow' && (distanceFtForPassives === undefined || distanceFtForPassives <= 30)) {
                armorPierceGuardDelta = profile.isTwoHanded ? 2 : 1;
            }
            if (canonicalWeaponGroup === 'musket') armorPierceGuardDelta = 1;
            if (canonicalWeaponGroup === 'shotgun') isShotgun = true;
            if (canonicalWeaponGroup === 'set_of_missiles') isSetOfMissiles = true;
            if (canonicalWeaponGroup === 'whip' && distanceFtForPassives === 10) weaponFlatDamageBonus += 1;
            if (canonicalWeaponGroup === 'giant_scissors' && (target.guard ?? 0) === 0) weaponFlatDamageBonus += 1;
            if (canonicalWeaponGroup === 'small' && input.drawWeapon === true && !actor.smallWeaponTrickUsedThisCombat) {
                smallWeaponTrickBonus = true;
                actor.smallWeaponTrickUsedThisCombat = true;
            }
            // Dueling Weapons (RB L1227): 3 non-Heavy attacks on 1 target in a turn -> next Dodge/Block costs 0 RP!
            if (canonicalWeaponGroup === 'dueling') {
                if (attackType === 'heavy') {
                    actor.duelingTargetId = null;
                    actor.duelingCount = 0;
                } else if (actor.duelingTargetId === target.id) {
                    actor.duelingCount = (actor.duelingCount ?? 0) + 1;
                    if (actor.duelingCount >= 3) actor.freeDefenseActive = true;
                } else {
                    actor.duelingTargetId = target.id;
                    actor.duelingCount = 1;
                }
            }
        }
    } else if (input.dualWield) {
        throw new Error('Dual Wield requires a weaponGroup (One-Handed light attack or Twinblade)');
    }

    if (damageProfile === undefined && typeof input.damage === 'number') {
        damageProfile = {
            dice: null,
            diceCount: 0,
            diceSides: 4,
            powerMultiplier: 0,
            flatDamage: input.damage,
            formula: `${input.damage} (fixed item damage)`
        };
        keywords.fullPierce = true;
    }

    // Step 6 equipped weapon material mod hydration (bonus, damageType conversion, shieldbreaker)
    const weaponMod = getEquippedWeaponMod(actor.id);
    if (weaponMod.shieldbreaker) keywords.shieldbreaker = true;
    const resolvedDamageType = input.damageType ?? weaponMod.damageType ?? 'slashing';
    const weaponModNote = weaponMod.name
        ? `${weaponMod.name}${weaponMod.focusBonus || weaponMod.powerBonus ? ` (+${weaponMod.focusBonus}/+${weaponMod.powerBonus})` : ''}${weaponMod.damageType ? ` [→ ${weaponMod.damageType}]` : ''}`
        : undefined;

    if (input.apCost !== undefined) {
        apCost = input.apCost;
    }

    if ((actor.lyrianConditions ?? []).some(c => c.id === 'prone')) {
        apCost += 1;
        rpCost += 1;
    }

    spendAp(actor, apCost, actionName);
    spendRp(actor, rpCost, actionName);
    if (input.dualWield) actor.dualWieldUsedThisTurn = true;

    // --- Trick Attack (P6.4) + Stealth Melee Window (RB L570) + Hidden Weapon (RB L1227) ---
    const isRangedForStealth = actionName === 'thrown_attack' || (input.range !== undefined && input.range > 5);
    const usedStealthWindow = actor.stealthMeleeWindow === true && !isRangedForStealth;
    if (actor.stealthMeleeWindow) actor.stealthMeleeWindow = false;
    let trickAttack = actor.isHiding === true || usedStealthWindow || smallWeaponTrickBonus;
    if (trickAttack) {
        const watched = state.participants.some(
            watcher => watcher.id !== actor.id && isInsideOverwatchCone(watcher, actor.position)
        );
        if (watched && !smallWeaponTrickBonus) trickAttack = false;
    }
    if (trickAttack && apCost > 2 && !smallWeaponTrickBonus) trickAttack = false;

    // --- Cover (P6.6) ------------------------------------------------------
    // RB L941 (Wound Injury): "Everytime you take damage, you take an additional 1 damage
    // and your Evasion rating is reduced by 2."
    const targetInjuries = new Set(target.injuries ?? []);
    const woundEvasionPenalty = targetInjuries.has('wound') ? 2 : 0;
    let effectiveEvasion = Math.max(0, (target.evasion ?? 0) - woundEvasionPenalty);
    let effectiveGuard = Math.max(0, (target.guard ?? 0) - armorPierceGuardDelta);
    let dodgeEvasion = Math.max(0, (target.dodgeEvasion ?? 0) - woundEvasionPenalty);
    let inFullCover = false;
    let coverCanon: string | null = null;
    let coverDefense: LyrianCoverDefenseResult | null = null;
    if (input.coverTier) {
        let tier = input.coverTier;
        if (target.hunkeredDown === true && normalizeLyrianCoverTier(tier) === 'low') {
            tier = 'high';
        }
        const cover = getLyrianCoverDefense({
            coverTier: tier,
            baseEvasion: effectiveEvasion,
            baseGuard: effectiveGuard,
            coverDestroyed: input.coverDestroyed,
            peeking: input.peeking
        });
        effectiveEvasion = cover.effectiveEvasion ?? effectiveEvasion;
        effectiveGuard = cover.effectiveGuard ?? effectiveGuard;
        dodgeEvasion += cover.evasionBonus;
        inFullCover = cover.blocksLineOfSight;
        coverCanon = cover.canon;
        coverDefense = cover;
    }

    const targetWasDowned = target.isDowned === true;
    if (targetWasDowned) {
        Object.assign(keywords, DOWNED_ATTACK_PROFILE);
    }

    const meleeOpportunityAttackers: string[] = [];
    // RB L676: ranged attacks provoke AoO from melee-range enemies — EXCEPT Shotgun (Point Blank, RB L1233)!
    const isRangedAttack = actionName === 'thrown_attack' || (input.range !== undefined && input.range > 5);
    if (isRangedAttack && !isShotgun && actor.position) {
        const actorPos = actor.position;
        for (const p of state.participants) {
            if (p.id === actor.id || p.hp <= 0 || !p.position) continue;
            if (p.isEnemy !== !(actor.isEnemy ?? false)) continue;
            if (lyrianDistanceFt(actorPos, p.position) <= 5) meleeOpportunityAttackers.push(p.id);
        }
    }

    const actorInjuries = new Set(actor.injuries ?? []);
    const accuracyBonus = (actorInjuries.has('eye') ? -3 : 0) + weaponMod.focusBonus;
    const damageBonus = weaponMod.powerBonus + weaponFlatDamageBonus;
    const attackerPower = actor.mainStats?.power ?? 0;
    const attackerFocus = actor.mainStats?.focus ?? 0;

    // Roll accuracy + raw damage dice ONCE now (frozen whether pausing or resolving immediately)
    const dice = engine.lyrianDice();
    const rolledAccuracy = dice.rollD20();
    const baseProfile = damageProfile
        ? { diceCount: damageProfile.diceCount, diceSides: damageProfile.diceSides, formula: damageProfile.formula }
        : getLyrianAttackDamageProfile(attackType, isTwoHandedMelee);
    const frozenDice: number[] = [];
    for (let i = 0; i < baseProfile.diceCount; i += 1) {
        frozenDice.push(dice.rollDie(baseProfile.diceSides));
    }

    // Hydrate target equipped armor DR BEFORE previews so reaction prompt matches final HP loss!
    const armorModDrs = getEquippedArmorModDrs(target.id);
    const damageReductions = armorModDrs.map((d) => ({ type: d.type, amount: d.amount }));
    const woundIncoming = targetInjuries.has('wound') ? 1 : 0;

    // Preview outcome without mutating HP so defender sees EXACT rolled damage BEFORE deciding RP!
    const previewNoReaction = resolveLyrianAttack({
        attacker: {
            power: attackerPower,
            focus: attackerFocus,
            attackType,
            isTwoHandedMelee,
            accuracyBonus,
            damageType: resolvedDamageType,
            keywords,
            damageProfile,
            damageModifiers: damageBonus !== 0 ? [{ kind: 'flat', value: damageBonus }] : undefined,
            conditionModifiers: aggregateConditionModifiers(actor.lyrianConditions ?? []),
        },
        defender: {
            evasion: effectiveEvasion,
            dodgeEvasion,
            guard: effectiveGuard,
            blockGuard: target.blockGuard ?? 0,
            hp: target.hp,
            tempHp: target.tempHp ?? 0,
            resistances: target.resistances,
            vulnerabilities: target.vulnerabilities,
            immunities: target.immunities,
            damageReductions: damageReductions.length > 0 ? damageReductions : undefined,
            incomingDamageBonus: woundIncoming,
            inFullCover,
            conditionModifiers: aggregateConditionModifiers(target.lyrianConditions ?? []),
        },
        reaction: 'none',
        rollD20: () => rolledAccuracy,
        rollDie: (() => {
            let idx = 0;
            return (sides: number) => frozenDice[idx++] ?? dice.rollDie(sides);
        })(),
    });
    const previewDodge = resolveLyrianAttack({
        attacker: {
            power: attackerPower,
            focus: attackerFocus,
            attackType,
            isTwoHandedMelee,
            accuracyBonus,
            damageType: resolvedDamageType,
            keywords,
            damageProfile,
            damageModifiers: damageBonus !== 0 ? [{ kind: 'flat', value: damageBonus }] : undefined,
            conditionModifiers: aggregateConditionModifiers(actor.lyrianConditions ?? []),
        },
        defender: {
            evasion: effectiveEvasion,
            dodgeEvasion,
            guard: effectiveGuard,
            blockGuard: target.blockGuard ?? 0,
            hp: target.hp,
            tempHp: target.tempHp ?? 0,
            resistances: target.resistances,
            vulnerabilities: target.vulnerabilities,
            immunities: target.immunities,
            damageReductions: damageReductions.length > 0 ? damageReductions : undefined,
            incomingDamageBonus: woundIncoming,
            inFullCover,
            conditionModifiers: aggregateConditionModifiers(target.lyrianConditions ?? []),
        },
        reaction: 'dodge',
        rollD20: () => rolledAccuracy,
        rollDie: (() => {
            let idx = 0;
            return (sides: number) => frozenDice[idx++] ?? dice.rollDie(sides);
        })(),
    });
    const previewBlock = resolveLyrianAttack({
        attacker: {
            power: attackerPower,
            focus: attackerFocus,
            attackType,
            isTwoHandedMelee,
            accuracyBonus,
            damageType: resolvedDamageType,
            keywords,
            damageProfile,
            damageModifiers: damageBonus !== 0 ? [{ kind: 'flat', value: damageBonus }] : undefined,
            conditionModifiers: aggregateConditionModifiers(actor.lyrianConditions ?? []),
        },
        defender: {
            evasion: effectiveEvasion,
            dodgeEvasion,
            guard: effectiveGuard,
            blockGuard: target.blockGuard ?? 0,
            hp: target.hp,
            tempHp: target.tempHp ?? 0,
            resistances: target.resistances,
            vulnerabilities: target.vulnerabilities,
            immunities: target.immunities,
            damageReductions: damageReductions.length > 0 ? damageReductions : undefined,
            incomingDamageBonus: woundIncoming,
            inFullCover,
            conditionModifiers: aggregateConditionModifiers(target.lyrianConditions ?? []),
        },
        reaction: 'block',
        rollD20: () => rolledAccuracy,
        rollDie: (() => {
            let idx = 0;
            return (sides: number) => frozenDice[idx++] ?? dice.rollDie(sides);
        })(),
    });

    const reactionRpCost = target.freeDefenseActive === true ? 0 : (trickAttack ? 2 : 1);
    const declared = target.declaredDefense;
    const matchingDr = armorModDrs.find((d) => d.type === resolvedDamageType.toLowerCase());

    const pendingId = `atk-${state.round}-${(state.pendingAttacks?.length ?? 0) + 1}`;
    const pendingFrame: PendingLyrianAttack = {
        id: pendingId,
        actionName,
        attackerId: actor.id,
        attackerName: actor.name,
        targetId: target.id,
        targetName: target.name,
        attackType,
        isTwoHandedMelee,
        damageType: resolvedDamageType,
        keywords: { ...keywords },
        damageProfile,
        apSpent: apCost,
        rpSpent: rpCost,
        trickAttack,
        reactionRpCost,
        accuracyRoll: rolledAccuracy,
        accuracyBonus,
        damageBonus,
        attackerPower,
        attackerFocus,
        damageDice: frozenDice,
        rawDamageTotal: previewNoReaction.rolledDamage,
        damageFormula: previewNoReaction.damageFormula,
        effectiveEvasion,
        dodgeEvasion,
        effectiveGuard,
        blockGuard: target.blockGuard ?? 0,
        inFullCover,
        coverCanon,
        defenderDr: matchingDr?.amount ?? 0,
        defenderDrNote: matchingDr?.name ?? null,
        targetWasDowned,
        meleeOpportunityAttackers,
        hitIfNoReaction: previewNoReaction.accuracy.hit,
        hitIfDodge: previewDodge.accuracy.hit,
        criticalIfNoReaction: previewNoReaction.critical,
        createdAtRound: state.round,
        weaponGroup: canonicalWeaponGroup,
        nonLethal: input.nonLethal === true && canonicalWeaponGroup === 'unarmed',
        isSetOfMissiles,
        wildSwingDamage: wildSwingDamage || undefined,
        hollowBlowBonus: hollowBlowBonus || undefined,
        overpowerCritDice,
    };

    // --- Progressive RP / Guard Reaction Gate ------------------------------
    // Canon: "After seeing the damage, the defender may choose how they wish to react."
    // Defaults ON for PCs, allied NPCs, AND Heroic/Boss enemies with affordable RP (Grunts stay immediate per RB L500).
    const isStrategicDefender = target.isEnemy === false || target.unitTier === 'heroic' || target.unitTier === 'boss';
    const canAffordReaction = !redirectedFromGrappleTarget && (target.freeDefenseActive === true || (target.rp ?? 0) >= reactionRpCost);
    const shouldPauseForReaction =
        !redirectedFromGrappleTarget
        && (
            input.awaitReaction === true
            || (
                state.progressiveReactions !== false
                && input.skipReactionWindow !== true
                && input.defenderReaction === undefined
                && declared !== 'dodge'
                && declared !== 'block'
                && isStrategicDefender
                && !targetWasDowned
                && canAffordReaction
                && previewNoReaction.accuracy.hit
            )
        );

    if (shouldPauseForReaction) {
        actor.isHiding = false;
        state.pendingAttacks = [...(state.pendingAttacks ?? []), pendingFrame];

        const reactionOptions = [
            {
                reaction: 'dodge',
                rpCost: reactionRpCost,
                dodgeEvasion,
                wouldHit: previewDodge.accuracy.hit,
                projectedHpLoss: previewDodge.hpLost,
                command: `combat_action { action: "dodge", encounterId, actorId: "${target.id}", pendingAttackId: "${pendingId}" }`,
            },
            {
                reaction: 'block',
                rpCost: reactionRpCost,
                blockGuard: target.blockGuard ?? 0,
                wouldHit: true,
                projectedHpLoss: previewBlock.hpLost,
                command: `combat_action { action: "block", encounterId, actorId: "${target.id}", pendingAttackId: "${pendingId}" }`,
            },
            {
                reaction: 'none',
                rpCost: 0,
                wouldHit: previewNoReaction.accuracy.hit,
                projectedHpLoss: previewNoReaction.hpLost,
                command: `combat_action { action: "${actionName}", encounterId, actorId: "${actor.id}", pendingAttackId: "${pendingId}", defenderReaction: "none" }`,
            },
        ];

        const report: LyrianActionReport = {
            lyrianAction: true,
            action: actionName,
            success: true,
            pendingReaction: true,
            pendingAttackId: pendingId,
            apSpent: apCost,
            rpSpent: rpCost,
            attackType,
            damageType: resolvedDamageType,
            trickAttack,
            reactionRpCost,
            accuracyRoll: rolledAccuracy,
            accuracyTotal: previewNoReaction.accuracy.total,
            rawDamageTotal: previewNoReaction.rolledDamage,
            damageFormula: previewNoReaction.damageFormula,
            criticalIfUnblocked: previewNoReaction.critical,
            defenderRpAvailable: target.rp ?? 0,
            reactionOptions,
            message: `⏸️ Awaiting ${target.name}'s reaction to ${actor.name}'s ${attackType} attack (${previewNoReaction.rolledDamage} raw ${resolvedDamageType} damage; accuracy ${previewNoReaction.accuracy.total ?? 'Sure Hit'})`,
            effect: `STOP — ask ${target.name} before applying damage! Dodge (${reactionRpCost} RP → ${previewDodge.accuracy.hit ? `${previewDodge.hpLost} dmg` : 'MISS'}), Block (${reactionRpCost} RP → ${previewBlock.hpLost} dmg, prevents crit), or Do Nothing (0 RP → ${previewNoReaction.hpLost} dmg).`,
        };

        const output =
            `> ⏸️ **STOP — WAIT FOR ${target.name.toUpperCase()}'S REACTION (DO NOT APPLY DAMAGE YET)**\n`
            + `> ${actor.name} used **${attackType} attack** (${resolvedDamageType}${trickAttack ? ', Trick Attack — DOUBLE RP' : ''}) against **${target.name}**.\n`
            + `> Accuracy: **${previewNoReaction.accuracy.total ?? 'Sure Hit'}** vs Evasion ${effectiveEvasion}${previewNoReaction.critical ? ' (**CRITICAL HIT** unless Blocked!)' : ''}\n`
            + `> Incoming Raw Damage: **${previewNoReaction.rolledDamage}** (${previewNoReaction.damageFormula})\n`
            + `> ${target.name} has **${target.rp ?? 0} RP** available${target.freeDefenseActive ? ' (Defend active — 0 RP!)' : ''}.\n\n`
            + `Options for ${target.name}:\n`
            + `  • **Dodge (${reactionRpCost} RP):** Evasion → ${dodgeEvasion} → ${previewDodge.accuracy.hit ? `HIT (${previewDodge.hpLost} HP loss)` : 'MISS (0 damage)'}\n`
            + `  • **Block (${reactionRpCost} RP):** Auto-hit, no crit, Guard → ${target.blockGuard ?? 0} → ${previewBlock.hpLost} HP loss\n`
            + `  • **Do Nothing (0 RP):** Takes ${previewNoReaction.hpLost} HP loss\n`
            + `\nPending Attack ID: \`${pendingId}\` — end your turn and wait for ${target.name}'s choice!`;

        return {
            report,
            result: {
                type: 'attack',
                success: true,
                actor: { id: actor.id, name: actor.name },
                target: { id: target.id, name: target.name, hpBefore: target.hp, hpAfter: target.hp, maxHp: target.maxHp },
                defeated: false,
                damage: 0,
                message: report.message,
                detailedBreakdown: output,
            },
            output,
        };
    }

    // --- Immediate resolution (existing behavior) --------------------------
    const reactionChoice: LyrianDefenseReaction | undefined = redirectedFromGrappleTarget
        ? 'none'
        : (input.defenderReaction
            ?? (declared === 'dodge' || declared === 'block' ? declared : undefined));
    let reactionRpPaid = 0;
    let reactionSource: 'none' | 'at-attack' | 'declared' = 'none';

    if (reactionChoice !== undefined && !redirectedFromGrappleTarget) {
        if (input.defenderReaction !== undefined) {
            reactionRpPaid = resolveReactionPayment(actor, target, actionName, trickAttack, reactionChoice, apCost);
            reactionSource = reactionChoice === 'none' ? 'none' : 'at-attack';
        } else {
            reactionSource = 'declared';
        }
        target.declaredDefense = null;
    }

    const combinedNote = [
        weaponModNote,
        redirectedFromGrappleTarget ? `Redirected from grappled target ${redirectedFromGrappleTarget} — grappler cannot defend (RB L864)` : undefined,
    ].filter(Boolean).join(' · ') || undefined;

    return finalizePendingLyrianAttack(
        engine,
        state,
        pendingFrame,
        reactionChoice ?? 'none',
        reactionSource,
        reactionRpPaid,
        combinedNote,
        coverDefense,
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// DISPATCH
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Execute one Lyrian combat action against the live engine. Throws on a
 * rejected cost/precondition (the router turns the throw into an isError
 * response and the unit of work rolls the call back).
 */
export function executeLyrianCombatAction(
    engine: CombatEngine,
    input: LyrianActionInput
): LyrianExecutionResult {
    const action = input.action;
    const state = requireState(engine);
    const actor = findParticipant(state, input.actorId);

    // ── P6.8 state gating (lore audit #12 / #28) ───────────────────────────
    // RB L710: "If a character is reduced to negative their max hit points
    // they are mortally wounded and can no longer take any actions."
    if (actor.isMortallyWounded === true) {
        throw new Error(
            `${actor.name} is Mortally Wounded and can no longer take any actions ` +
            '(RB L710) — the mortal wound must be removed before acting'
        );
    }
    // RB L868: "While in the downed state, you cannot use any other abilities
    // unless they specifically say you can." — only the four Downed actions.
    if (actor.isDowned === true
        && (LYRIAN_DOWNED_ACTIONS as Readonly<Record<string, unknown>>)[action] === undefined) {
        throw new Error(
            `${actor.name} is Downed — only the Downed actions are available ` +
            `(crawl, grit, play_dead, throw_rock; RB L868), got '${action}'`
        );
    }

    switch (action) {
        // ─── P7.4: Lyrian ability uses (resolveLyrianAbility pipeline) ───────
        case 'use_ability':
            if (input.pendingAttackId) {
                return executeLyrianAttack(engine, input, 'use_ability');
            }
            return executeLyrianAbilityUse(engine, input);

        // ─── Attacks ────────────────────────────────────────────────────────
        // AF-01: plain 'attack' routes here on a Lyrian encounter. It is not
        // a Downed action (RB L868), and executeLyrianAttack defaults it to
        // a light attack (1 AP, 2d4 + Power).
        case 'attack':
        case 'light_attack':
        case 'heavy_attack':
        case 'precise_attack':
        case 'thrown_attack':
        case 'opportunity_attack':
            return executeLyrianAttack(engine, input, action);

        // ─── Reactions & defense ────────────────────────────────────────────
        case 'dodge':
        case 'block': {
            requireLyrianRuleset(state, action);
            // If an open pending attack targets this actor (matching pendingAttackId or oldest open),
            // spend reaction RP and immediately resolve that pending attack with the frozen rolls!
            const pendingList = state.pendingAttacks ?? [];
            const pending = input.pendingAttackId
                ? pendingList.find((p) => p.id === input.pendingAttackId && p.targetId === actor.id)
                : pendingList.find((p) => p.targetId === actor.id);
            if (pending) {
                const attacker = findParticipant(state, pending.attackerId);
                const reactionRpPaid = resolveReactionPayment(attacker, actor, pending.actionName, pending.trickAttack, action, 0);
                return finalizePendingLyrianAttack(engine, state, pending, action, 'pending_reaction', reactionRpPaid);
            }
            // RB L632: "you may use the Block reaction in general when taking damage even if
            // the damage didn't come from an attack."
            if (action === 'block' && input.incomingDamage !== undefined) {
                const cost = actor.freeDefenseActive === true ? 0 : 1;
                spendRp(actor, cost, action);
                const consumedFree = actor.freeDefenseActive === true;
                if (consumedFree) actor.freeDefenseActive = false;
                const blockGuard = actor.blockGuard ?? ((actor.mainStats?.toughness ?? 0) * 2);
                const afterGuard = Math.max(0, input.incomingDamage - blockGuard);
                const hpBefore = actor.hp;
                const tempLeft = actor.tempHp ?? 0;
                const tempAbsorb = Math.min(tempLeft, afterGuard);
                if (tempAbsorb > 0) actor.tempHp = tempLeft - tempAbsorb;
                const hpLoss = afterGuard - tempAbsorb;
                actor.hp = hpBefore - hpLoss;
                if (actor.hp <= 0) {
                    engine.applyLyrianDownedTransitions(actor.id);
                }
                const report: LyrianActionReport = {
                    lyrianAction: true,
                    action,
                    success: true,
                    apSpent: 0,
                    rpSpent: cost,
                    freeDefenseConsumed: consumedFree,
                    incomingDamage: input.incomingDamage,
                    blockGuard,
                    damage: hpLoss,
                    message: `${actor.name} Blocks ${input.incomingDamage} non-attack damage (Guard ${blockGuard}) → takes ${hpLoss} HP loss`,
                    effect: `Non-attack Block (RB L632): ${input.incomingDamage} - Guard ${blockGuard} = ${afterGuard} (${hpLoss} HP loss)`,
                };
                return simpleResult(action, actor, report,
                    `🛡️ LYRIAN BLOCK (non-attack) — ${actor.name}\n${report.effect}\n` +
                    `Costs: ${cost} RP spent (${actor.rp ?? 0} remaining)`);
            }
            // Otherwise pre-declare Dodge / Block for the next incoming attack
            const cost = actor.freeDefenseActive === true ? 0 : 1;
            spendRp(actor, cost, action);
            actor.declaredDefense = action;
            const consumedFree = actor.freeDefenseActive === true;
            if (consumedFree) actor.freeDefenseActive = false;
            const report: LyrianActionReport = {
                lyrianAction: true,
                action,
                success: true,
                apSpent: 0,
                rpSpent: cost,
                freeDefenseConsumed: consumedFree,
                message: `${actor.name} commits to ${action}` +
                    (consumedFree ? ' (Defend — 0 RP)' : ` (${cost} RP)`),
                effect: action === 'dodge'
                    ? `Dodge declared: the next attack against ${actor.name} resolves against Dodge Evasion (20 + Agility)`
                    : `Block declared: the next attack against ${actor.name} auto-hits and resolves against Block Guard (2 x Toughness + Armor Block)`
            };
            return simpleResult(action, actor, report,
                `🛡️ LYRIAN ${action.toUpperCase()} — ${actor.name}\n${report.effect}\n` +
                `Costs: ${cost} RP spent (${actor.rp ?? 0} remaining)` +
                (consumedFree ? ' (Defend window consumed)' : ''));
        }

        case 'defend': {
            requireLyrianRuleset(state, action);
            // "Defend: 3 AP: Your next basic Dodge or Block before the start
            // of your next turn costs 0 RP."
            spendAp(actor, LYRIAN_DEFEND_AP_COST, action);
            actor.freeDefenseActive = true;
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_DEFEND_AP_COST, rpSpent: 0,
                message: `${actor.name} takes the Defend action`,
                effect: `The next basic Dodge or Block before the start of ${actor.name}'s next turn costs 0 RP`
            };
            return simpleResult(action, actor, report,
                `🛡️ LYRIAN DEFEND — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_DEFEND_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        // ─── Tactical actions ───────────────────────────────────────────────
        case 'move': {
            requireLyrianRuleset(state, action);
            // "Move: X AP: You move up to X times your Speed" — the P6.6
            // engine action charges 1 AP per Speed increment.
            if (!input.targetPosition && input.distanceFt === undefined) {
                throw new Error('Move requires targetPosition (or distanceFt)');
            }
            const distanceFt = input.distanceFt
                ?? (actor.position && input.targetPosition
                    ? lyrianDistanceFt(actor.position, input.targetPosition)
                    : undefined);
            if (distanceFt === undefined) {
                throw new Error('Move requires distanceFt when the actor has no position');
            }
            // Lore audit #8 (RB L848): the mover's origin is tested against
            // every active Overwatch cone below (the engine moves the actor).
            const moveFrom = actor.position;
            const moveResult = engine.lyrianMoveAction(actor.id, {
                distanceFt,
                difficultTerrainFt: input.difficultTerrainFt,
                targetPosition: input.targetPosition
            });
            if (!moveResult.ok) {
                throw new Error(moveResult.error ?? `Move rejected: ${moveResult.reason ?? 'unknown'}`);
            }
            trackLyrianAction(actor, action);
            // Lore audit #8 (RB L848): "You automatically spot any creature
            // moving through your entire sight line and reveal these to your
            // allies." — origin AND destination are tested.
            const revealedByOverwatch = state.participants.some(watcher =>
                watcher.id !== actor.id
                && (isInsideOverwatchCone(watcher, moveFrom)
                    || isInsideOverwatchCone(watcher, actor.position))
            );
            // Lore audit #5 (RB L568): "You lose Hiding if you move, attack or
            // use any other ability that does not have the Stealth keyword
            // unless that movement or attack says otherwise." (Sneak is the
            // movement that says otherwise — it keeps its own cover logic.)
            const lostHiding = actor.isHiding === true;
            actor.isHiding = false;
            // RB L570: "After you move, if you moved next to a target in melee range,
            // you may make a single melee attack against them and still be considered in stealth
            // for that attack ... being revealed through the Overwatch action removes this."
            if (lostHiding && !revealedByOverwatch) {
                actor.stealthMeleeWindow = true;
            }
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: moveResult.apSpent, rpSpent: 0,
                moved: moveResult.moved,
                effectiveDistanceFt: moveResult.effectiveDistanceFt,
                opportunityAttackers: moveResult.opportunityAttackers,
                revealedByOverwatch,
                lostHiding,
                message: `${actor.name} moves ${moveResult.effectiveDistanceFt}ft for ${moveResult.apSpent} AP` +
                    (lostHiding ? ' (loses Hiding)' : '') +
                    (revealedByOverwatch ? ' (revealed by Overwatch)' : ''),
                effect: `Moved ${moveResult.effectiveDistanceFt}ft (${moveResult.apSpent} AP)` +
                    (moveResult.opportunityAttackers.length
                        ? ` — may provoke opportunity attacks from ${moveResult.opportunityAttackers.join(', ')}`
                        : '') +
                    (revealedByOverwatch ? ' — spotted by Overwatch' : '')
            };
            return simpleResult(action, actor, report,
                `🏃 LYRIAN MOVE — ${actor.name}\n${report.effect}\n` +
                `Costs: ${moveResult.apSpent} AP spent (${actor.ap ?? 0} remaining)` +
                (lostHiding ? '\nHiding lost — "You lose Hiding if you move" (RB L568)' : '') +
                (revealedByOverwatch ? '\nRevealed by Overwatch (RB L848)' : '') +
                (moveResult.crawlAvailable ? '\nCrawl is available (2 AP, 5ft) while Prone' : ''));
        }

        case 'disengage': {
            requireLyrianRuleset(state, action);
            // "Disengage: 2 AP, Your movement does not trigger attacks of
            // opportunity until the start of your next turn." The engine's
            // hasDisengaged flag is reset at the start of the turn (P6.3).
            spendAp(actor, LYRIAN_DISENGAGE_AP_COST, action);
            actor.hasDisengaged = true;
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_DISENGAGE_AP_COST, rpSpent: 0,
                message: `${actor.name} disengages`,
                effect: 'Movement does not trigger attacks of opportunity until the start of the next turn'
            };
            return simpleResult(action, actor, report,
                `🔙 LYRIAN DISENGAGE — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_DISENGAGE_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'stand': {
            requireLyrianRuleset(state, action);
            // "Stand: 1 AP: Removes the Prone condition." (P6.6 engine action.)
            const standResult = engine.useLyrianStand(actor.id);
            if (!standResult.ok) throw new Error(standResult.error ?? 'Stand rejected');
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: standResult.apSpent, rpSpent: 0,
                proneRemoved: standResult.proneRemoved,
                message: `${actor.name} stands${standResult.proneRemoved ? ' (Prone removed)' : ''}`,
                effect: `Prone removed: ${standResult.proneRemoved}`
            };
            return simpleResult(action, actor, report,
                `🧍 LYRIAN STAND — ${actor.name}\nProne removed: ${standResult.proneRemoved}\n` +
                `Costs: ${standResult.apSpent} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'crawl': {
            requireLyrianRuleset(state, action);
            // "Crawl: 2 AP: You move up to 5ft while Prone. Can be used while Downed."
            // Lore audit #13 (RB L824/L870): Crawl is the prone/downed movement
            // mode — a standing character simply Moves.
            const isProneOrDowned = actor.isDowned === true
                || engine.hasCondition(actor.id, ConditionType.PRONE)
                || (actor.lyrianConditions ?? []).some(c => c.id === 'prone');
            if (!isProneOrDowned) {
                throw new Error(
                    `${actor.name} is not Prone or Downed — Crawl is the prone/downed ` +
                    'movement mode ("You move up to 5ft while Prone", RB L824/L870)'
                );
            }
            if (!input.targetPosition) throw new Error('Crawl requires targetPosition');
            if (actor.position) {
                const distance = lyrianDistanceFt(actor.position, input.targetPosition);
                if (distance > LYRIAN_CRAWL_MOVE_FT) {
                    throw new Error(
                        `Crawl moves up to ${LYRIAN_CRAWL_MOVE_FT}ft — declared ${distance}ft`
                    );
                }
            }
            spendAp(actor, LYRIAN_CRAWL_AP_COST, action);
            actor.position = {
                ...input.targetPosition,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_CRAWL_AP_COST, rpSpent: 0,
                message: `${actor.name} crawls ${LYRIAN_CRAWL_MOVE_FT}ft (remains Prone)`,
                effect: `Crawled up to ${LYRIAN_CRAWL_MOVE_FT}ft while Prone`
            };
            return simpleResult(action, actor, report,
                `🐛 LYRIAN CRAWL — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_CRAWL_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'push': {
            requireLyrianRuleset(state, action);
            // "Push: 2 AP - 5ft: You push a target that's the same size as you
            // or smaller than you 5ft. The target may spend 1 RP to not get pushed."
            // Resolve an already-open pending push resist decision (RB L854)
            if (input.pendingAttackId) {
                const pendingPush = (state.pendingAttacks ?? []).find(
                    (p) => p.id === input.pendingAttackId && p.kind === 'push',
                );
                if (!pendingPush) {
                    throw new Error(`Pending push '${input.pendingAttackId}' not found.`);
                }
                const pushTarget = findParticipant(state, pendingPush.targetId);
                state.pendingAttacks = (state.pendingAttacks ?? []).filter((p) => p.id !== pendingPush.id);
                let pushResisted = false;
                if (input.resist === true) {
                    if ((pushTarget.rp ?? 0) < 1) {
                        throw new Error(`${pushTarget.name} needs 1 RP to resist Push.`);
                    }
                    pushTarget.rp = (pushTarget.rp ?? 0) - 1;
                    pushResisted = true;
                } else if (pendingPush.pushDestination) {
                    pushTarget.position = pendingPush.pushDestination;
                }
                const report: LyrianActionReport = {
                    lyrianAction: true, action, success: true,
                    apSpent: pendingPush.apSpent, rpSpent: pushResisted ? 1 : 0,
                    resisted: pushResisted,
                    pendingAttackId: pendingPush.id,
                    message: pushResisted
                        ? `${pushTarget.name} spends 1 RP to resist ${pendingPush.attackerName}'s Push`
                        : `${pendingPush.attackerName} pushes ${pushTarget.name} 5ft`,
                    effect: pushResisted ? 'Push resisted (1 RP)' : `Pushed ${pushTarget.name} 5ft away`,
                };
                return simpleResult(action, actor, report,
                    `🫳 LYRIAN PUSH — ${pendingPush.attackerName} → ${pushTarget.name}\n${report.effect}`);
            }

            if (!input.targetId) throw new Error('Push requires targetId');
            const target = findParticipant(state, input.targetId);
            if (sizeRank(target) > sizeRank(actor)) {
                throw new Error(
                    `Push targets a creature the same size or smaller — ${target.name} is larger than ${actor.name}`
                );
            }
            if (!actor.position || !target.position) {
                throw new Error('Push requires positions on both creatures (the push direction is away from the pusher)');
            }
            spendAp(actor, LYRIAN_PUSH_AP_COST, action);
            const dx = Math.sign(target.position.x - actor.position.x);
            const dy = Math.sign(target.position.y - actor.position.y);
            const pushDest = {
                x: target.position.x + (dx === 0 && dy === 0 ? 1 : dx),
                y: target.position.y + dy,
                ...(target.position.z !== undefined ? { z: target.position.z } : {}),
            };
            const isStrategicPushTarget = target.isEnemy === false || target.unitTier === 'heroic' || target.unitTier === 'boss';
            if (
                input.resist === undefined
                && input.skipReactionWindow !== true
                && state.progressiveReactions !== false
                && isStrategicPushTarget
                && (target.rp ?? 0) >= 1
            ) {
                const pushId = `push-${state.round}-${(state.pendingAttacks?.length ?? 0) + 1}`;
                state.pendingAttacks = [
                    ...(state.pendingAttacks ?? []),
                    {
                        id: pushId,
                        kind: 'push',
                        actionName: 'push',
                        attackerId: actor.id,
                        attackerName: actor.name,
                        targetId: target.id,
                        targetName: target.name,
                        attackType: 'light',
                        isTwoHandedMelee: false,
                        damageType: 'physical',
                        keywords: {},
                        apSpent: LYRIAN_PUSH_AP_COST,
                        rpSpent: 0,
                        trickAttack: false,
                        reactionRpCost: 1,
                        accuracyRoll: 0,
                        accuracyBonus: 0,
                        damageBonus: 0,
                        attackerPower: 0,
                        attackerFocus: 0,
                        damageDice: [],
                        rawDamageTotal: 0,
                        damageFormula: 'push',
                        effectiveEvasion: 0,
                        dodgeEvasion: 0,
                        effectiveGuard: 0,
                        blockGuard: 0,
                        inFullCover: false,
                        coverCanon: null,
                        defenderDr: 0,
                        defenderDrNote: null,
                        targetWasDowned: false,
                        meleeOpportunityAttackers: [],
                        hitIfNoReaction: true,
                        hitIfDodge: false,
                        criticalIfNoReaction: false,
                        createdAtRound: state.round,
                        pushDestination: pushDest,
                    },
                ];
                const report: LyrianActionReport = {
                    lyrianAction: true, action, success: true,
                    pendingReaction: true, pendingAttackId: pushId,
                    apSpent: LYRIAN_PUSH_AP_COST, rpSpent: 0,
                    reactionRpCost: 1,
                    message: `⏸️ Awaiting ${target.name}'s decision to spend 1 RP to resist ${actor.name}'s Push`,
                    effect: `STOP — ask ${target.name}: spend 1 RP to resist Push (resist: true) or be pushed 5ft (resist: false).`,
                };
                return simpleResult(action, actor, report,
                    `> ⏸️ **STOP — WAIT FOR ${target.name.toUpperCase()}'S PUSH RESIST CHOICE**\n`
                    + `${actor.name} used Push (2 AP). ${target.name} (${target.rp ?? 0} RP) may spend **1 RP** to resist.\n`
                    + `Pending ID: \`${pushId}\``);
            }
            let resisted = false;
            if (input.resist === true) {
                if ((target.rp ?? 0) >= 1) {
                    target.rp = (target.rp ?? 0) - 1;
                    resisted = true;
                }
            }
            if (!resisted) {
                const dx = Math.sign(target.position.x - actor.position.x);
                const dy = Math.sign(target.position.y - actor.position.y);
                if (dx === 0 && dy === 0) {
                    throw new Error('Push requires the target to stand in a different square');
                }
                target.position = {
                    x: target.position.x + dx,
                    y: target.position.y + dy,
                    ...(target.position.z !== undefined ? { z: target.position.z } : {})
                };
            }
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_PUSH_AP_COST, rpSpent: resisted ? 1 : 0,
                resisted,
                message: resisted
                    ? `${target.name} spends 1 RP to resist the push`
                    : `${actor.name} pushes ${target.name} 5ft`,
                effect: resisted ? 'Push resisted (1 RP)' : `Pushed ${target.name} 5ft away`
            };
            return simpleResult(action, actor, report,
                `🫳 LYRIAN PUSH — ${actor.name} → ${target.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_PUSH_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'grapple': {
            requireLyrianRuleset(state, action);
            // "Grapple: 4 AP. You grapple a target that is not larger than you,
            // rooting both of you ... The target may spend 1 AP or 1 RP to
            // attempt to escape, granting them escape power equal to their
            // power ... When their escape power is equal to 8, the target
            // successfully escapes. This effect ends at the start of your next
            // turn unless you pay Upkeep 4 AP. You may end this effect at any
            // time for 0 RP. Does not work against Boss enemies."
            if (input.release === true) {
                const released = engine.releaseLyrianGrapple(actor.id);
                if (!released.ok) throw new Error(released.error ?? 'Release rejected');
                trackLyrianAction(actor, action);
                const report: LyrianActionReport = {
                    lyrianAction: true, action, success: true,
                    apSpent: 0, rpSpent: 0,
                    message: `${actor.name} releases the grapple (0 AP)`,
                    effect: 'Grapple ended'
                };
                return simpleResult(action, actor, report,
                    `🤼 LYRIAN GRAPPLE — ${actor.name}\n${report.effect}\nCosts: 0 AP`);
            }

            if (actor.grappledBy != null) {
                // Escape attempt: "spend 1 AP or 1 RP ... escape power equal
                // to their power ... equal to 8 → successfully escapes."
                const grapplerId = actor.grappledBy;
                const useRp = input.escapeWith === 'rp';
                if (useRp) spendRp(actor, 1, 'grapple escape');
                else spendAp(actor, 1, 'grapple escape');
                actor.grappleEscapePower =
                    (actor.grappleEscapePower ?? 0) + (actor.mainStats?.power ?? 0);
                let escaped = false;
                if (actor.grappleEscapePower >= LYRIAN_GRAPPLE_ESCAPE_POWER) {
                    engine.releaseLyrianGrapple(grapplerId);
                    escaped = true;
                }
                trackLyrianAction(actor, action);
                const report: LyrianActionReport = {
                    lyrianAction: true, action, success: true,
                    apSpent: useRp ? 0 : 1, rpSpent: useRp ? 1 : 0,
                    escapePower: actor.grappleEscapePower,
                    escaped,
                    message: escaped
                        ? `${actor.name} escapes the grapple (escape power ${actor.grappleEscapePower} >= 8)`
                        : `${actor.name} struggles free of the grapple's grip (escape power ${actor.grappleEscapePower}/8)`,
                    effect: `Escape power ${actor.grappleEscapePower}/8${escaped ? ' — ESCAPED' : ''}`
                };
                return simpleResult(action, actor, report,
                    `🤼 LYRIAN GRAPPLE ESCAPE — ${actor.name}\n${report.effect}\n` +
                    `Costs: 1 ${useRp ? 'RP' : 'AP'} spent`);
            }

            if (!input.targetId) throw new Error('Grapple requires targetId');
            const target = findParticipant(state, input.targetId);
            if (actor.grapplingTargetId != null) {
                throw new Error(`${actor.name} is already grappling ${actor.grapplingTargetId}`);
            }
            if (target.unitTier === 'boss') {
                throw new Error('Grapple "does not work against Boss enemies"');
            }
            if (sizeRank(target) > sizeRank(actor)) {
                throw new Error(
                    `Grapple targets a creature not larger than you — ${target.name} is larger than ${actor.name}`
                );
            }
            spendAp(actor, LYRIAN_GRAPPLE_AP_COST, action);
            actor.grapplingTargetId = target.id;
            target.grappledBy = actor.id;
            target.grappleEscapePower = 0;
            engine.applyCondition(target.id, {
                type: ConditionType.GRAPPLED,
                durationType: DurationType.PERMANENT,
                sourceId: actor.id
            });
            actor.activeUpkeeps = [
                ...(actor.activeUpkeeps ?? []),
                { id: `grapple:${actor.id}:${target.id}`, name: 'Grapple', apCost: LYRIAN_GRAPPLE_AP_COST }
            ];
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_GRAPPLE_AP_COST, rpSpent: 0,
                targetId: target.id,
                message: `${actor.name} grapples ${target.name} (rooted; escape power accumulates to 8)`,
                effect: `Grappled ${target.name} — 4 AP Upkeep at the start of each turn or it ends`
            };
            return simpleResult(action, actor, report,
                `🤼 LYRIAN GRAPPLE — ${actor.name} → ${target.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_GRAPPLE_AP_COST} AP spent (${actor.ap ?? 0} remaining) + Upkeep ${LYRIAN_GRAPPLE_AP_COST} AP/turn`);
        }

        case 'prepare': {
            requireLyrianRuleset(state, action);
            // "Prepare: X AP: You state a trigger and an action along with any
            // targets involved. The AP is immediately consumed and your turn
            // is ended. ... You cannot prepare actions with a base AP cost of 0
            // or with a base cost of higher than 2 AP."
            const apCost = input.apCost;
            if (apCost === undefined) {
                throw new Error('Prepare requires apCost (base cost 1-2 AP)');
            }
            if (apCost < 1 || apCost > 2) {
                throw new Error(
                    'You cannot prepare actions with a base AP cost of 0 or with a base cost of higher than 2 AP'
                );
            }
            if (!input.trigger) throw new Error('Prepare requires a trigger');
            spendAp(actor, apCost, action);
            actor.preparedAction = {
                trigger: input.trigger,
                action: input.description ?? '',
                apCost
            };
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: apCost, rpSpent: 0,
                message: `${actor.name} prepares "${input.description ?? 'an action'}" for trigger "${input.trigger}"`,
                effect: `Prepared action recorded (${apCost} AP) — the turn ends`
            };
            return simpleResult(action, actor, report,
                `⏳ LYRIAN PREPARE — ${actor.name}\nTrigger: ${input.trigger}\nAction: ${input.description ?? '(unspecified)'}\n` +
                `${report.effect}\nCosts: ${apCost} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'interact_object': {
            requireLyrianRuleset(state, action);
            // "Interact With Object: X AP ... The cost is determined by the GM.
            // Most actions require 1 AP."
            const apCost = input.apCost ?? 1;
            spendAp(actor, apCost, action);
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: apCost, rpSpent: 0,
                message: `${actor.name} interacts with an object${input.description ? `: ${input.description}` : ''}`,
                effect: input.description ?? 'Object interacted with'
            };
            return simpleResult(action, actor, report,
                `🖐️ LYRIAN INTERACT — ${actor.name}\n${report.message}\n` +
                `Costs: ${apCost} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'drop_object': {
            requireLyrianRuleset(state, action);
            // "Drop Object: 0 AP, You immediately drop an object you are holding."
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: 0, rpSpent: 0,
                message: `${actor.name} drops ${input.description ?? 'a held object'} (0 AP)`,
                effect: input.description ?? 'Object dropped'
            };
            return simpleResult(action, actor, report,
                `⬇️ LYRIAN DROP OBJECT — ${actor.name}\n${report.message}\nCosts: 0 AP`);
        }

        case 'grab_ally': {
            requireLyrianRuleset(state, action);
            // "Grab Ally: 1 AP: You grab hold of a downed ally, allowing you to
            // move them with you. Your movement speed is halved while holding
            // on to an ally. ... Letting go can be done for 0 AP." (P6.6 engine.)
            const allyId = input.release === true ? null : (input.targetId ?? null);
            if (input.release !== true && !input.targetId) {
                throw new Error('Grab Ally requires targetId (or release: true to let go)');
            }
            const grabResult = engine.grabLyrianAlly(actor.id, allyId);
            if (!grabResult.ok) {
                throw new Error(grabResult.error ?? 'Grab Ally rejected');
            }
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: grabResult.apSpent, rpSpent: 0,
                draggingAllyId: grabResult.draggingAllyId,
                draggedSpeedFt: grabResult.draggedSpeedFt,
                message: input.release === true
                    ? `${actor.name} lets go (0 AP)`
                    : `${actor.name} grabs ${allyId} (movement halved while holding)`,
                effect: input.release === true
                    ? 'Ally released'
                    : `Dragging ${allyId} — speed ${grabResult.draggedSpeedFt}ft while held`
            };
            return simpleResult(action, actor, report,
                `🤝 LYRIAN GRAB ALLY — ${actor.name}\n${report.effect}\n` +
                `Costs: ${grabResult.apSpent} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'aurasense': {
            requireLyrianRuleset(state, action);
            // "Aurasense: 0 AP: You check the aura of an enemy within 120ft,
            // letting you know if they are a Boss, Heroic unit or Grunt. An
            // enemy in presence concealment always shows as non-heroic."
            if (!input.targetId) throw new Error('Aurasense requires targetId');
            const target = findParticipant(state, input.targetId);
            if (actor.position && target.position) {
                const distance = lyrianDistanceFt(actor.position, target.position);
                if (distance > LYRIAN_AURASENSE_MAX_FT) {
                    throw new Error(
                        `Aurasense reaches ${LYRIAN_AURASENSE_MAX_FT}ft — the target is ${distance}ft away`
                    );
                }
            }
            trackLyrianAction(actor, action);
            // Lore audit #4 (RB L818): "An enemy in presence concealment always
            // shows as non-heroic." Presence Concealment is its own keyword
            // state (spirit core 0 for detection) — NOT the Stealth Hiding flag.
            const concealed = target.presenceConcealed === true;
            const auraTier = concealed ? 'Non-heroic (presence concealed)' : auraTierName(target.unitTier);
            if (!concealed) {
                target.assessedInfo = mergeAssessedInfo(target.assessedInfo, { unitTier: true }, 'Aurasense');
            }
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: 0, rpSpent: 0,
                auraTier,
                message: `${target.name} reads as ${auraTier}`,
                effect: `Aura read: ${auraTier}`
            };
            return simpleResult(action, actor, report,
                `👁️ LYRIAN AURASENSE — ${actor.name} → ${target.name}\n` +
                `${target.name} reads as: ${auraTier}\nCosts: 0 AP`);
        }

        case 'mount': {
            requireLyrianRuleset(state, action);
            // "When standing within 5ft of an unused mount, a character may
            // spend 1 AP to mount it. You may also attempt to mount it faster
            // by making a Riding check against DC20. On success, you get on
            // top of your mount for 0 AP. On failure, you spend the 1 AP."
            if (!input.mountId) throw new Error('Mount requires mountId (the mount roster slug)');
            let mountName: string;
            try {
                mountName = getLyrianMountProfile(input.mountId).name;
            } catch (error) {
                throw new Error((error as Error).message);
            }
            const mountParticipant = input.targetId
                ? state.participants.find(p => p.id === input.targetId)
                : undefined;
            const distanceFt = actor.position && mountParticipant?.position
                ? lyrianDistanceFt(actor.position, mountParticipant.position)
                : (input.distanceFt ?? 0);
            const result = attemptMount({
                mountId: input.mountId,
                riderSize: actor.size ?? 'medium',
                distanceFt,
                mountInUse: mountParticipant?.hasRider ?? false,
                attemptFast: input.attemptFast,
                ridingCheck: input.attemptFast === true ? {
                    skillPoints: input.ridingSkillPoints ?? 0,
                    subStats: characterSubStats(actor.id),
                    seed: input.seed
                } : undefined
            });
            if (!result.mounted) {
                throw new Error(`${result.reason}: ${result.details}`);
            }
            // Ponytail #7: the mount must be a participant — without a mount
            // participant, mountedOnId could only ever be set to null and
            // dismount (which requires mountedOnId) could never succeed. The
            // size/in-use gates above report first, so a roster-slug mistake
            // still names the rider-size/in-use problem.
            if (!mountParticipant) {
                throw new Error(
                    'Mount requires the mount to be a participant — pass targetId ' +
                    '(the mount participant you stand within 5ft of, "an unused mount", RB L790)'
                );
            }
            spendAp(actor, result.apCost, 'mount');
            actor.mountedOnId = mountParticipant.id;
            mountParticipant.hasRider = true;
            trackLyrianAction(actor, action);
            const fastNote = result.fastCheck
                ? ` | Riding DC20: d20(${result.fastCheck.roll}) + ${result.fastCheck.total - result.fastCheck.roll} = ${result.fastCheck.total} → ${result.fastCheck.success ? 'SUCCESS (0 AP)' : 'failure (1 AP)'}`
                : '';
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: result.apCost, rpSpent: 0,
                mountId: input.mountId,
                fastCheck: result.fastCheck
                    ? { roll: result.fastCheck.roll, total: result.fastCheck.total, success: result.fastCheck.success }
                    : null,
                message: `${actor.name} mounts the ${mountName} for ${result.apCost} AP`,
                effect: `Mounted ${mountName}`
            };
            return simpleResult(action, actor, report,
                `🐎 LYRIAN MOUNT — ${actor.name}\nMounted ${mountName}${fastNote}\n` +
                `Costs: ${result.apCost} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'dismount': {
            requireLyrianRuleset(state, action);
            // "you may dismount while mounted for 1 AP stepping off your mount
            // at an empty spot within 5ft of your mount. ... Riding check
            // against DC20. On success, you dismount for 0 AP."
            if (actor.mountedOnId == null) {
                throw new Error(`${actor.name} is not mounted`);
            }
            const destinationFt = 0; // stepping off at the mount's own spot
            const result = attemptDismount({
                mounted: true,
                destinationFt,
                destinationOccupied: input.destinationOccupied ?? false,
                attemptFast: input.attemptFast,
                ridingCheck: input.attemptFast === true ? {
                    skillPoints: input.ridingSkillPoints ?? 0,
                    subStats: characterSubStats(actor.id),
                    seed: input.seed
                } : undefined
            });
            if (!result.dismounted) {
                throw new Error(`${result.reason}: ${result.details}`);
            }
            spendAp(actor, result.apCost, 'dismount');
            const mount = state.participants.find(p => p.id === actor.mountedOnId);
            if (mount) mount.hasRider = false;
            actor.mountedOnId = null;
            trackLyrianAction(actor, action);
            const fastNote = result.fastCheck
                ? ` | Riding DC20: ${result.fastCheck.total} → ${result.fastCheck.success ? 'SUCCESS (0 AP)' : 'failure (1 AP)'}`
                : '';
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: result.apCost, rpSpent: 0,
                message: `${actor.name} dismounts for ${result.apCost} AP`,
                effect: 'Dismounted'
            };
            return simpleResult(action, actor, report,
                `🐎 LYRIAN DISMOUNT — ${actor.name}${fastNote}\n` +
                `Costs: ${result.apCost} AP spent (${actor.ap ?? 0} remaining)`);
        }

        // ─── Stealth actions ────────────────────────────────────────────────
        case 'hide': {
            requireLyrianRuleset(state, action);
            // "Hide: 3 AP: You go into Hiding ... against anyone you have cover
            // from. You cannot use this if you've been the target of an attack
            // since the end of your last turn. If you have at least a +10
            // bonus in the Stealth skill, the AP cost of this action is reduced
            // by 1."
            const stealthBonus = input.stealthBonus !== undefined
                ? input.stealthBonus
                : characterSkillBonus(actor.id, 'stealth');
            const cost = stealthBonus >= 10 ? 2 : 3;
            if (actor.attackedSinceLastTurn === true) {
                throw new Error(
                    'Hide: "You cannot use this if you have been the target of an attack since the end of your last turn"'
                );
            }
            // Lore audit #6 (RB L566/L838): "You must be behind some sort of
            // cover or otherwise concealed to be able to hide" — against
            // anyone you have cover from. Caller-declared coverTier or an
            // adjacent cover prop satisfies it.
            const hasCover = input.coverTier !== undefined
                ? normalizeLyrianCoverTier(input.coverTier) !== 'none'
                : actor.position !== undefined && coverAdjacentTo(state, actor.position);
            if (!hasCover) {
                throw new Error(
                    'Hide requires cover — "You must be behind some sort of cover or ' +
                    'otherwise concealed to be able to hide" (RB L566/L838): declare ' +
                    'coverTier or stand adjacent to a cover prop'
                );
            }
            spendAp(actor, cost, action);
            actor.isHiding = true;
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: cost, rpSpent: 0,
                stealthBonus,
                message: `${actor.name} goes into Hiding (${cost} AP)`,
                effect: `Hiding against anyone they have cover from (Stealth bonus ${stealthBonus})`
            };
            return simpleResult(action, actor, report,
                `🫥 LYRIAN HIDE — ${actor.name}\n${report.effect}\n` +
                `Costs: ${cost} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'sneak': {
            requireLyrianRuleset(state, action);
            // "Sneak: 2 AP - You move up to your movement speed without going
            // out of Hiding. ... you must end each individual Sneak action in
            // low cover to maintain Hiding."
            if (actor.isHiding !== true) {
                throw new Error('Sneak requires the Hiding state (use Hide first)');
            }
            if (!input.targetPosition) throw new Error('Sneak requires targetPosition');
            const speed = actor.speed ?? LYRIAN_DEFAULT_SPEED_FT;
            if (actor.position) {
                const distance = lyrianDistanceFt(actor.position, input.targetPosition);
                if (distance > speed) {
                    throw new Error(
                        `Sneak moves up to your movement speed (${speed}ft) — declared ${distance}ft`
                    );
                }
            }
            spendAp(actor, LYRIAN_STEALTH_ACTION_AP_COST, action);
            actor.position = {
                ...input.targetPosition,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            // Ending in cover maintains Hiding; ending in the open loses it.
            const coverAdjacent = coverAdjacentTo(state, input.targetPosition!);
            let lostHiding = false;
            if (!coverAdjacent && input.endedInCover !== true) {
                actor.isHiding = false;
                lostHiding = true;
            }
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_STEALTH_ACTION_AP_COST, rpSpent: 0,
                lostHiding,
                message: `${actor.name} sneaks up to ${speed}ft${lostHiding ? ' and loses Hiding (ended in the open)' : ' still in Hiding'}`,
                effect: lostHiding ? 'Hiding lost — ended without cover' : 'Hiding maintained'
            };
            return simpleResult(action, actor, report,
                `🥷 LYRIAN SNEAK — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_STEALTH_ACTION_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'hunker_down': {
            requireLyrianRuleset(state, action);
            // "Hunker Down: 2 AP: You hunker down, treating a low cover you're
            // next to as high cover until the start of your next turn."
            spendAp(actor, LYRIAN_STEALTH_ACTION_AP_COST, action);
            actor.hunkeredDown = true;
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_STEALTH_ACTION_AP_COST, rpSpent: 0,
                message: `${actor.name} hunkers down`,
                effect: 'A nearby low cover is treated as high cover (+6 Evasion, +1 Guard) until the start of the next turn'
            };
            return simpleResult(action, actor, report,
                `🛡️ LYRIAN HUNKER DOWN — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_STEALTH_ACTION_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'overwatch': {
            requireLyrianRuleset(state, action);
            // "Overwatch: 2 AP - You look in a direction and focus on detecting
            // stealth in a 90 degree 90ft long cone until the start of your
            // next turn. ... An enemy attacking from stealth in the area you
            // are watching does not gain the Trick Attack bonus against you or
            // your allies."
            if (input.directionDeg === undefined) {
                throw new Error('Overwatch requires directionDeg (0-359, atan2 convention: 0 = +x)');
            }
            spendAp(actor, LYRIAN_STEALTH_ACTION_AP_COST, action);
            actor.overwatchCone = {
                directionDeg: input.directionDeg,
                rangeFt: 90,
                angleDeg: 90,
                actorId: actor.id
            };
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_STEALTH_ACTION_AP_COST, rpSpent: 0,
                message: `${actor.name} watches a 90° 90ft cone (direction ${input.directionDeg}°)`,
                effect: 'Overwatch cone open until the start of the next turn — stealth attackers gain no Trick Attack bonus inside it'
            };
            return simpleResult(action, actor, report,
                `👀 LYRIAN OVERWATCH — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_STEALTH_ACTION_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        case 'search': {
            requireLyrianRuleset(state, action);
            // "Search: 2 AP - You search an area for hidden foes, revealing all
            // hidden enemies in a 20x20ft area within 30ft range. For every +5
            // bonus you have in Perception, the range increases by 10ft."
            spendAp(actor, LYRIAN_STEALTH_ACTION_AP_COST, action);
            const basePerceptionBonus = input.perceptionBonus !== undefined
                ? input.perceptionBonus
                : characterSkillBonus(actor.id, 'perception');
            // RB L941 (Eye Injury): "Reduces any sight-related checks by 10 and reduces your hit rate by 3."
            const perceptionBonus = new Set(actor.injuries ?? []).has('eye')
                ? basePerceptionBonus - 10
                : basePerceptionBonus;
            const rangeFt = 30 + 10 * Math.floor(Math.max(0, perceptionBonus) / 5);
            // Lore audit #9 (RB L856): the search covers a 20x20ft area within
            // range — not a radius around the actor. The area defaults to the
            // actor's position; a foe is inside the area when their square is
            // within half a square of the 10ft half-width (RB L598: "the line
            // or radius covers at least half of at least one square").
            const searchAreaCenter = input.searchAreaCenter ?? actor.position;
            const areaWithinRange = !actor.position || !searchAreaCenter
                || lyrianDistanceFt(actor.position, searchAreaCenter) <= rangeFt;
            const revealed = !areaWithinRange ? [] : state.participants
                .filter(p => p.id !== actor.id && p.isHiding === true)
                .filter(p => {
                    // Unpositioned foes are reported for GM adjudication.
                    if (!p.position || !searchAreaCenter) return true;
                    return lyrianDistanceFt(searchAreaCenter, p.position) <= 10;
                })
                .map(p => p.id);
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_STEALTH_ACTION_AP_COST, rpSpent: 0,
                perceptionBonus, rangeFt,
                searchAreaCenter: searchAreaCenter ?? null,
                areaWithinRange,
                revealed,
                message: !areaWithinRange
                    ? `${actor.name} searches ${rangeFt}ft — the declared 20x20ft search area is out of range`
                    : revealed.length
                        ? `${actor.name} reveals hidden foes: ${revealed.join(', ')}`
                        : `${actor.name} finds nothing hidden in the 20x20ft search area within ${rangeFt}ft`,
                effect: `Search range ${rangeFt}ft (Perception +${perceptionBonus}); 20x20ft area ` +
                    `${searchAreaCenter ? `at (${searchAreaCenter.x},${searchAreaCenter.y})` : 'unpositioned'}; ` +
                    `revealed: ${revealed.length ? revealed.join(', ') : 'none'}`
            };
            return simpleResult(action, actor, report,
                `🔍 LYRIAN SEARCH — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_STEALTH_ACTION_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        // ─── Escape Map ─────────────────────────────────────────────────────
        case 'escape_map': {
            requireLyrianRuleset(state, action);
            // "To escape the map, you must start your turn on an edge of the
            // map. Then you must spend all your AP to escape as your first
            // action of the turn. If you take any other actions (except from
            // actions in which you defend yourself from things damaging you),
            // you can no longer escape that turn. ... You must also be standing
            // and not rooted or otherwise prevented from moving. ... If your
            // movement speed is higher than an enemy, that enemy does not get
            // to make an attack of opportunity."
            const bounds = state.gridBounds;
            if (!bounds) throw new Error('Escape Map requires grid bounds on the encounter');
            if (!actor.position) throw new Error('Escape Map requires the actor to have a position');
            const onEdge =
                actor.position.x === bounds.minX || actor.position.x === bounds.maxX ||
                actor.position.y === bounds.minY || actor.position.y === bounds.maxY;
            if (!onEdge) {
                throw new Error(
                    'To escape the map you must start your turn on an edge of the map ' +
                    `(actor at ${actor.position.x},${actor.position.y}; bounds ${bounds.minX}-${bounds.maxX} x ${bounds.minY}-${bounds.maxY})`
                );
            }
            if (actor.isDowned === true || engine.hasCondition(actor.id, ConditionType.PRONE)) {
                throw new Error('Escape Map requires standing (not Prone/Downed)');
            }
            // Lore audit #10 (RB L576): "You must also be standing and not
            // rooted or otherwise prevented from moving."
            if ((actor.lyrianConditions ?? []).some(c => c.id === 'root')) {
                throw new Error(
                    'Escape Map requires the actor to be rooted-free — "not rooted or ' +
                    'otherwise prevented from moving" (RB L576)'
                );
            }
            const priorActions = actor.lyrianActionsThisTurn ?? [];
            if (priorActions.length > 0) {
                throw new Error(
                    `You can no longer escape that turn — escaping must be your first action ` +
                    `(${priorActions.join(', ')} already taken)`
                );
            }
            // "spend all your AP to escape as your first action of the turn"
            const apSpent = actor.ap ?? 0;
            actor.ap = 0;
            actor.hasEscapedMap = true;
            trackLyrianAction(actor, action);

            // Attacks of opportunity off adjacent opponents — unless the
            // escaper out-speeds them.
            const actorSpeed = actor.speed ?? LYRIAN_DEFAULT_SPEED_FT;
            const opportunityAttackers = state.participants
                .filter(p => p.id !== actor.id && p.isEnemy === !(actor.isEnemy ?? false) && p.hp > 0)
                .filter(p => p.position && actor.position &&
                    lyrianDistanceFt(actor.position, p.position) <= 5)
                .filter(p => (p.speed ?? LYRIAN_DEFAULT_SPEED_FT) >= actorSpeed)
                .map(p => p.id);

            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent, rpSpent: 0,
                opportunityAttackers,
                message: `${actor.name} escapes the map (all ${apSpent} AP spent)`,
                effect: `Escaped the map — ${apSpent} AP spent` +
                    (opportunityAttackers.length
                        ? `; attacks of opportunity from ${opportunityAttackers.join(', ')}`
                        : '; no attacks of opportunity (faster than every adjacent enemy)')
            };
            return simpleResult(action, actor, report,
                `🏃 LYRIAN ESCAPE MAP — ${actor.name}\n${report.effect}\n` +
                `Costs: all ${apSpent} AP spent (0 remaining)`);
        }

        // ─── P6.8: Downed Actions (rulebook L866-876) ──────────────────────
        // "Special actions you can take while in a downed state." The engine
        // owns the resolution (resolveDownedAction) + the effect application
        // (crawl movement, Grit heal, Play Dead flag, Throw Rock damage).
        case 'grit':
        case 'play_dead':
        case 'throw_rock': {
            requireLyrianRuleset(state, action);
            const downedAction = action as LyrianDownedAction;
            const downed = engine.useLyrianDownedAction(actor.id, downedAction, {
                targetId: input.targetId,
                targetPosition: input.targetPosition
            });
            if (!downed.ok) {
                throw new Error(downed.error ?? `Downed action ${action} rejected`);
            }
            trackLyrianAction(actor, action);
            const canon = LYRIAN_DOWNED_ACTIONS[downedAction];
            const effectParts: string[] = [canon.name];
            if (downed.effects.healAmount !== undefined) {
                effectParts.push(`healed ${downed.effects.healAmount} HP` +
                    (downed.effects.hpAfter !== undefined ? ` (HP ${downed.effects.hpAfter})` : ''));
            }
            if (downed.effects.damage !== undefined) {
                effectParts.push(`${downed.effects.damage} damage to ${input.targetId ?? 'target'} (Sure Hit/Full Pierce, up to ${downed.effects.rangeFt ?? 40}ft)`);
            }
            if (downed.effects.moveFt !== undefined) {
                effectParts.push(`moved up to ${downed.effects.moveFt}ft (remains Prone)`);
            }
            if (downed.effects.playingDead) {
                effectParts.push('feigning death' + (downed.effects.gmCheck ? ` — ${downed.effects.gmCheck}` : ''));
            }
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: downed.apSpent, rpSpent: 0,
                downedAction,
                effects: downed.effects,
                message: downed.message,
                effect: effectParts.join(' — ')
            };
            return simpleResult(action, actor, report,
                `🩸 LYRIAN ${canon.name.toUpperCase()} — ${actor.name}\n${report.effect}\n` +
                `Costs: ${downed.apSpent} AP spent (${downed.apRemaining ?? 0} remaining)`);
        }

        // ─── Grunt-only (non-heroic) actions ────────────────────────────────
        case 'retreat':
        case 'stride': {
            requireLyrianRuleset(state, action);
            // "Non-heroic actions are special actions that can only be used by
            // non-heroic characters. These can be used once per turn only."
            if (actor.unitTier !== 'grunt') {
                throw new Error(
                    `${action} is a non-heroic action — only grunts can use it ` +
                    `(${actor.name} is ${actor.unitTier ?? 'pc'})`
                );
            }
            // Stride declares its movement up front — the distance is validated
            // BEFORE the once-per-turn ledger gate.
            let doubledSpeed = 0;
            if (action === 'stride') {
                if (!input.targetPosition) throw new Error('Stride requires targetPosition');
                doubledSpeed = (actor.speed ?? LYRIAN_DEFAULT_SPEED_FT) * 2;
                if (actor.position) {
                    const distance = lyrianDistanceFt(actor.position, input.targetPosition);
                    if (distance > doubledSpeed) {
                        throw new Error(
                            `Stride moves double your movement speed (${doubledSpeed}ft) — declared ${distance}ft`
                        );
                    }
                }
            }
            if ((actor.lyrianActionsThisTurn ?? []).includes(action)) {
                throw new Error(`${action} can be used once per turn (non-heroic actions)`);
            }
            spendAp(actor, LYRIAN_NON_HEROIC_AP_COST, action);

            if (action === 'retreat') {
                // "Retreat: 1 AP: You cannot be targeted by attack of opportunity."
                actor.hasDisengaged = true;
                trackLyrianAction(actor, action);
                const report: LyrianActionReport = {
                    lyrianAction: true, action, success: true,
                    apSpent: LYRIAN_NON_HEROIC_AP_COST, rpSpent: 0,
                    message: `${actor.name} retreats (cannot be targeted by attacks of opportunity)`,
                    effect: 'Retreated — no attacks of opportunity this turn'
                };
                return simpleResult(action, actor, report,
                    `🏃 LYRIAN RETREAT — ${actor.name}\n${report.effect}\n` +
                    `Costs: ${LYRIAN_NON_HEROIC_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
            }

            // "Stride: 1 AP: You move double your movement speed."
            const from = actor.position;
            actor.position = {
                ...input.targetPosition!,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            const opportunityAttackers = from
                ? engine.getOpportunityAttackers(actor.id, from, input.targetPosition!).map(p => p.id)
                : [];
            trackLyrianAction(actor, action);
            const report: LyrianActionReport = {
                lyrianAction: true, action, success: true,
                apSpent: LYRIAN_NON_HEROIC_AP_COST, rpSpent: 0,
                distanceFt: doubledSpeed,
                opportunityAttackers,
                message: `${actor.name} strides up to ${doubledSpeed}ft (double speed)`,
                effect: `Strided up to ${doubledSpeed}ft` +
                    (opportunityAttackers.length ? ` — opportunity attackers: ${opportunityAttackers.join(', ')}` : '')
            };
            return simpleResult(action, actor, report,
                `🏃 LYRIAN STRIDE — ${actor.name}\n${report.effect}\n` +
                `Costs: ${LYRIAN_NON_HEROIC_AP_COST} AP spent (${actor.ap ?? 0} remaining)`);
        }

        default:
            throw new Error(`Unknown Lyrian action: ${action}`);
    }
}