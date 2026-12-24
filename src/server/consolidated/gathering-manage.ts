/**
 * Consolidated Gathering Management Tool (P10.3b)
 *
 * Persists and exposes the pure Lyrian gathering engine
 * (src/engine/lyrian/gathering.ts, P10.3): outcrop generation (T1/T2 Node
 * Listings + the 1d20 Variations table), gathering sessions (5 Strike Dice,
 * once-per-day bookkeeping) and their settlement. "LLM describes, engine
 * validates" — every transition runs through the engine; this tool only
 * moves state in/out of SQLite (src/storage/repos/outcrop.repo.ts).
 *
 * Canon (rulebook-0.13.3.md § "Crafting & Gathering > Gathering",
 * L1096-1168):
 * - Outcrop values: "A gathering attempt reduces this by 1 after it
 *   finishes." (HP); NP "must be cleared to claim any reward"; Lucky Yield
 *   "must be cleared in order to claim the node's rare reward. Note that
 *   node points must still be cleared to gain any reward."
 * - Session: "When you start gathering you receive 5 strike dice"
 *   (L1102); the check is "d10 + Gathering Skill + Modifiers" (L1144);
 *   "You can only attempt to gather from an outcrop once per day. However,
 *   multiple gatherers may gather from the same node while its HP lasts."
 *   (L1108).
 * - The five Basic Gathering Actions (L1158-1168) are the `strike` action
 *   set; non-Rapid actions are once per session (the crafting limit
 *   analogue, P10.3 design note).
 * - Worked example (L1154-1157): John Mining's silver outcrop — replayed
 *   end-to-end in tests/server/gathering-manage.test.ts.
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { OutcropRepository } from '../../storage/repos/outcrop.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { CraftingRepository } from '../../storage/repos/crafting.repo.js';
import { getDb } from '../../storage/index.js';
import { atomic } from '../../storage/unit-of-work.js';
import { withErrorFlag } from '../../utils/tool-response.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { LYRIAN_GATHERING_SKILLS, type LyrianGatheringSkill } from '../../schema/skills.js';
import type { LyrianInjury } from '../../schema/character.js';
import type { LyrianMaterialCategory } from '../../engine/lyrian/crafting.js';
import {
    LYRIAN_GATHERING_ACTIONS,
    LYRIAN_OUTCROP_NODE_LISTINGS,
    LYRIAN_OUTCROP_TIER_META,
    createGatheringSession,
    endGatheringSession,
    executeGatheringStrike,
    generateOutcrop,
    getOutcropVariation,
    type OutcropDifficulty,
    type StrikeActionId,
} from '../../engine/lyrian/gathering.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'generate_outcrop', 'get_outcrop', 'list_outcrops', 'reset_day',
    'start_session', 'strike', 'settle',
] as const;
type GatheringAction = typeof ACTIONS[number];

const OutcropDifficultyEnum = z.enum(
    Object.keys(LYRIAN_OUTCROP_NODE_LISTINGS[1]) as [OutcropDifficulty, ...OutcropDifficulty[]]
);
const StrikeActionEnum = z.enum(
    Object.keys(LYRIAN_GATHERING_ACTIONS) as [StrikeActionId, ...StrikeActionId[]]
);

// H2-2: the material category a settlement pays follows the gathering skill
// that cleared the node (tier meta notes: mining -> Iron/Tamahagane,
// woodcutting -> Pine/Maple, plant gathering -> herbs/alchemy units, trapping
// -> leather). The session stores the skill VALUE, not its id — see settle.
const GATHERING_SKILL_MATERIAL: Record<LyrianGatheringSkill, LyrianMaterialCategory> = {
    mining: 'ore',
    woodcutting: 'wood',
    plant_gathering: 'botany',
    trapping: 'hunter',
};

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const GenerateOutcropSchema = z.object({
    action: z.literal('generate_outcrop'),
    tier: z.union([z.literal(1), z.literal(2)]).describe('Outcrop tier (T1/T2 Node Listings)'),
    difficulty: OutcropDifficultyEnum.describe('Node Listing difficulty row (safe | easy | standard | tough | greedy)'),
    locationId: z.string().optional().describe('Location the outcrop sits at (narrative link)'),
    variationRoll: z.number().int().min(1).max(20).optional().describe('GM 1d20 variation roll (1-20); omitted = no variation (L1114)'),
    seed: z.string().optional().describe('Deterministic RNG seed (seedrandom) for the HP/NP/LP range rolls'),
    rollOverride: z.array(z.number()).optional().describe('Deterministic range rolls replayed in engine order (HP, Node Points, Lucky Points); beats seed'),
});

const GetOutcropSchema = z.object({
    action: z.literal('get_outcrop'),
    outcropId: z.string().min(1),
});

const ListOutcropsSchema = z.object({
    action: z.literal('list_outcrops'),
    locationId: z.string().optional().describe('Filter to one location'),
});

const ResetDaySchema = z.object({
    action: z.literal('reset_day'),
    outcropId: z.string().min(1).describe('Outcrop whose once-per-day gatherer lock to clear (a new day)'),
});

const StartSessionSchema = z.object({
    action: z.literal('start_session'),
    outcropId: z.string().min(1),
    characterId: z.string().min(1).describe('Gatherer (once per day per outcrop, L1108)'),
    gatheringSkillId: z.enum(LYRIAN_GATHERING_SKILLS).optional().describe('Gathering skill hydrated from the character sheet (default mining)'),
    toolBonus: z.number().int().min(0).optional().describe('Flat tool bonus (pickaxe etc.); Hardened Nodes double it'),
});

const StrikeSchema = z.object({
    action: z.literal('strike'),
    sessionId: z.string().min(1),
    strikeAction: StrikeActionEnum.describe('basic_strike | lucky_strike | novices_perseverance | back_to_basics | iron_focus'),
    target: z.enum(['np', 'lp']).optional().describe('novices_perseverance only: the check goes to NP or LP'),
    seed: z.string().optional().describe('Deterministic RNG seed (seedrandom)'),
    rollOverride: z.union([
        z.number(),
        z.array(z.number()),
    ]).optional().describe('Deterministic die face(s) replayed in order (beats seed)'),
});

const SettleSchema = z.object({
    action: z.literal('settle'),
    sessionId: z.string().min(1),
    gatheringSkillId: z.enum(LYRIAN_GATHERING_SKILLS).optional().describe('Gathering skill that cleared the node (selects the paid material category); derived from the gatherer sheet when omitted'),
    seed: z.string().optional().describe('Deterministic RNG seed for the Explosive injury roll'),
    rollOverride: z.number().optional().describe('Deterministic 1d10 face for the Explosive Node injury roll'),
});

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE & SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        outcropRepo: new OutcropRepository(db),
        charRepo: new CharacterRepository(db),
        craftingRepo: new CraftingRepository(db),
    };
}

function requireCharacter(characterId: string) {
    const character = new CharacterRepository(getDb()).findById(characterId);
    if (!character) {
        throw new Error(`Character not found: ${characterId}`);
    }
    return character;
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<GatheringAction, ActionDefinition> = {
    generate_outcrop: {
        schema: GenerateOutcropSchema,
        aliases: ['create_outcrop'],
        handler: async (params: z.infer<typeof GenerateOutcropSchema>) => {
            const { outcropRepo } = ensureDb();

            // Deterministic replay: generation rolls three ranges in engine
            // order (HP, Node Points, Lucky Points) — an override queue
            // replaces them (the engine's rollInt-over-seed precedence).
            let rollInt: ((min: number, max: number) => number) | undefined;
            if (params.rollOverride !== undefined) {
                const rolls = [...params.rollOverride];
                let index = 0;
                rollInt = () => {
                    if (index >= rolls.length) {
                        throw new Error(
                            `rollOverride exhausted: ${rolls.length} roll(s) supplied — ` +
                            'generation needs 3 (HP, Node Points, Lucky Points).'
                        );
                    }
                    return rolls[index++];
                };
            }

            const state = generateOutcrop({
                tier: params.tier,
                difficulty: params.difficulty,
                ...(params.variationRoll !== undefined ? { variationRoll: params.variationRoll } : {}),
                ...(params.seed !== undefined ? { seed: params.seed } : {}),
                ...(rollInt !== undefined ? { rollInt } : {}),
            });
            const record = outcropRepo.createOutcrop({ locationId: params.locationId, state });
            const variation = state.variationId
                ? getOutcropVariation(state.variationId)
                : null;

            return {
                success: true,
                actionType: 'generate_outcrop',
                outcrop: record,
                variation: variation
                    ? {
                        id: variation.id,
                        name: variation.name,
                        description: variation.description,
                        rules: variation.rules,
                    }
                    : null,
                tierMeta: LYRIAN_OUTCROP_TIER_META[params.tier],
                message: `Generated T${params.tier} ${params.difficulty} outcrop: ` +
                    `HP ${state.hp}, NP ${state.nodePoints}, LP ${state.luckyPoints}, ` +
                    `yield ${state.yieldUnits}/${state.luckyYieldUnits} units` +
                    (variation ? ` (${variation.name}).` : '.'),
            };
        },
    },

    get_outcrop: {
        schema: GetOutcropSchema,
        aliases: ['outcrop'],
        handler: async (params: z.infer<typeof GetOutcropSchema>) => {
            const { outcropRepo } = ensureDb();
            const outcrop = outcropRepo.getOutcrop(params.outcropId);
            if (!outcrop) {
                throw new Error(`Outcrop not found: ${params.outcropId}`);
            }
            return { success: true, actionType: 'get_outcrop', outcrop };
        },
    },

    list_outcrops: {
        schema: ListOutcropsSchema,
        aliases: ['outcrops'],
        handler: async (params: z.infer<typeof ListOutcropsSchema>) => {
            const { outcropRepo } = ensureDb();
            const outcrops = outcropRepo.listOutcrops(params.locationId);
            return {
                success: true,
                actionType: 'list_outcrops',
                outcrops,
                count: outcrops.length,
                filter: params.locationId ?? null,
            };
        },
    },

    reset_day: {
        schema: ResetDaySchema,
        aliases: ['new_day'],
        handler: async (params: z.infer<typeof ResetDaySchema>) => {
            const { outcropRepo } = ensureDb();
            const outcrop = outcropRepo.resetDailyGatherers(params.outcropId);
            return {
                success: true,
                actionType: 'reset_day',
                outcrop,
                message: `New day: the once-per-day gatherer lock is cleared for outcrop ` +
                    `${outcrop.id} — every gatherer may attempt again (L1108).`,
            };
        },
    },

    start_session: {
        schema: StartSessionSchema,
        aliases: ['begin_gathering'],
        handler: async (params: z.infer<typeof StartSessionSchema>) => {
            const { outcropRepo } = ensureDb();
            const character = requireCharacter(params.characterId);
            const outcrop = outcropRepo.getOutcrop(params.outcropId);
            if (!outcrop) {
                throw new Error(`Outcrop not found: ${params.outcropId}`);
            }

            // "d10 + Gathering Skill + Modifiers" (L1144) — the gathering
            // skill hydrates from the character sheet (P3.3 taxonomy;
            // missing skills read as 0).
            const gatheringSkillId = params.gatheringSkillId ?? 'mining';
            const gatheringSkill = character.skills?.[gatheringSkillId] ?? 0;

            // Engine gates first (pure, throws): HP left + once-per-day per
            // gatherer ("You can only attempt to gather from an outcrop once
            // per day.", L1108).
            const state = createGatheringSession({
                outcrop: outcrop.state,
                actorId: params.characterId,
                gatheringSkill,
                toolBonus: params.toolBonus ?? 0,
            });
            const session = outcropRepo.createSession({
                outcropId: params.outcropId,
                characterId: params.characterId,
                state,
            });
            return {
                success: true,
                actionType: 'start_session',
                session,
                gatheringSkillId,
                gatheringSkill,
                message: `Gathering session started: ${state.strikeDiceRemaining} Strike Dice, ` +
                    `gathering skill ${gatheringSkill} (${gatheringSkillId}) hydrated from ` +
                    `the character sheet.`,
            };
        },
    },

    strike: {
        schema: StrikeSchema,
        aliases: ['gather_action'],
        handler: async (params: z.infer<typeof StrikeSchema>) => {
            const { outcropRepo } = ensureDb();
            const record = outcropRepo.getSession(params.sessionId);
            if (!record) {
                throw new Error(`Gathering session not found: ${params.sessionId}`);
            }

            // rollOverride: a number or a queue of die faces replayed in
            // order (Novice's Perseverance draws two); beats the seed,
            // mirroring the engine's rollDie-over-seed precedence.
            let rollDie: ((sides: number) => number) | undefined;
            if (params.rollOverride !== undefined) {
                const rolls = Array.isArray(params.rollOverride)
                    ? [...params.rollOverride]
                    : [params.rollOverride];
                let index = 0;
                rollDie = () => {
                    if (index >= rolls.length) {
                        throw new Error(
                            `rollOverride exhausted: ${rolls.length} roll(s) supplied, the strike draws more.`
                        );
                    }
                    return rolls[index++];
                };
            }

            const state = executeGatheringStrike(record.state, {
                action: params.strikeAction,
                ...(params.target !== undefined ? { target: params.target } : {}),
                ...(params.seed !== undefined ? { seed: params.seed } : {}),
                ...(rollDie !== undefined ? { rollDie } : {}),
            });
            const session = outcropRepo.saveSession(params.sessionId, state);

            return {
                success: true,
                actionType: 'strike',
                session,
                breakdown: state.breakdown,
                message: `${params.strikeAction}: NP ${state.nodePoints}, LP ${state.luckyPoints}, ` +
                    `${state.strikeDiceRemaining} Strike Dice left.`,
            };
        },
    },

    settle: {
        schema: SettleSchema,
        aliases: ['finalize', 'end_session'],
        handler: async (params: z.infer<typeof SettleSchema>) => {
            const { outcropRepo, charRepo, craftingRepo } = ensureDb();
            const record = outcropRepo.getSession(params.sessionId);
            if (!record) {
                throw new Error(`Gathering session not found: ${params.sessionId}`);
            }

            // The settlement's only roll is the Explosive Node injury (1d10).
            const injuryRoll = params.rollOverride;
            const rollDie = injuryRoll !== undefined ? (() => injuryRoll) : undefined;
            const result = endGatheringSession(record.state, {
                ...(params.seed !== undefined ? { seed: params.seed } : {}),
                ...(rollDie !== undefined ? { rollDie } : {}),
            });
            const session = outcropRepo.saveSession(params.sessionId, result.sessionAfter);
            // "A gathering attempt reduces this by 1 after it finishes." —
            // persist the depleted outcrop (HP + the once-per-day list) in
            // the same unit of work as the settled session.
            const outcrop = outcropRepo.saveOutcrop(record.outcropId, result.outcropAfter);

            // H2-2: the settlement's declared rewards are paid for real. The
            // yield units go to the gatherer's material pool — the same
            // CraftingRepository stacks the crafting tools use — tiered by
            // the outcrop tier.
            const gatherer = charRepo.findById(record.characterId);
            // The session stores the gathering skill VALUE, not its id, so
            // the id is declared at settle (as at start) or derived from the
            // gatherer's sheet when exactly one gathering skill is trained;
            // 'mining' is the start_session default.
            const trainedSkills = LYRIAN_GATHERING_SKILLS.filter(
                skill => (gatherer?.skills?.[skill] ?? 0) > 0
            );
            const gatheringSkillId: LyrianGatheringSkill = params.gatheringSkillId
                ?? (trainedSkills.length === 1 ? trainedSkills[0] : 'mining');
            const materialType = GATHERING_SKILL_MATERIAL[gatheringSkillId];
            const materialTier = outcrop.state.tier === 2 ? 't2' : 't1';

            const materialsCredited: Array<{
                materialType: string; tier: string; units: number; kind: 'normal' | 'lucky';
            }> = [];
            for (const [units, kind] of [
                [result.yields.normalYieldUnits, 'normal'],
                [result.yields.luckyYieldUnits, 'lucky'],
            ] as const) {
                if (units > 0) {
                    craftingRepo.adjustMaterial(record.characterId, materialType, units, materialTier);
                    materialsCredited.push({ materialType, tier: materialTier, units, kind });
                }
            }

            // Explosive Node: "the rock explodes and you are inflicted by an
            // injury" — onto the gatherer's sheet (the combat-manage conclude
            // pattern: fresh guid, canonical type/name/effect).
            let injuryPersisted: { type: LyrianInjury['type']; name: string } | null = null;
            if (result.explosionInjury && gatherer) {
                const newInjury: LyrianInjury = {
                    id: randomUUID(),
                    type: result.explosionInjury.type,
                    name: result.explosionInjury.name,
                    effect: result.explosionInjury.effect,
                };
                charRepo.update(record.characterId, {
                    injuries: [...(gatherer.injuries ?? []), newInjury],
                });
                injuryPersisted = { type: newInjury.type, name: newInjury.name };
            }

            return {
                success: true,
                actionType: 'settle',
                session,
                outcrop,
                npCleared: result.npCleared,
                lpCleared: result.lpCleared,
                yields: result.yields,
                materialsCredited,
                explosionInjury: result.explosionInjury,
                injuryPersisted,
                hazardDamageTaken: result.hazardDamageTaken,
                breakdown: result.breakdown,
                message: `Settled: normal yield ${result.yields.normalYieldUnits} units, ` +
                    `lucky yield ${result.yields.luckyYieldUnits} units ` +
                    `(${result.yields.rareYieldMaterialCount} rare material(s)); ` +
                    (materialsCredited.length > 0
                        ? `credited ${materialsCredited.map(m => `${m.units} ${m.materialType} units (${m.tier})`).join(' + ')} to the material pool; `
                        : '') +
                    (injuryPersisted
                        ? `${injuryPersisted.name} persisted to the character sheet; `
                        : '') +
                    `outcrop HP now ${outcrop.state.remainingHp}/${outcrop.state.hp}.`,
            };
        },
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const GatheringManageDescription = `Manage Lyrian Chronicles v0.13.3 gathering: outcrops, gathering sessions and their settlement.

⛏️ GATHERING WORKFLOW (rulebook-0.13.3.md § "Crafting & Gathering > Gathering", L1096-1168):
1. generate_outcrop - generate a T1/T2 outcrop from the Node Listing tables and
   roll the 1d20 Variations table (Explosive/Hazard/Barren/Obscured/Muddy/
   Volatile/Normal 7-14/Deep/Alloy/Hardened/Exposed/Rich/Exposed Rich, L1114);
   the outcrop is persisted (HP 2-4, NP/LP, yields)
2. start_session - begin the attempt: 5 Strike Dice (L1102); the gatherer's
   Gathering skill (mining/woodcutting/plant_gathering/trapping) hydrates from
   the character sheet; once per day per gatherer per outcrop (L1108)
3. strike - spend Strike Dice on the Basic Gathering Actions (L1158-1168):
   - basic_strike (Rapid, 1 die): d10 + Gathering Skill + Modifiers to NP
   - lucky_strike (Rapid, 1 die + 10 NP): the check +10 to LP
   - novices_perseverance (once, 1 die): roll 2d10 keep highest, NO gathering
     skill, target NP or LP
   - back_to_basics (once, 2 dice): convert all LP (max 60) to NP
   - iron_focus (once, 1 die + 5 LP): check to NP, then +5 to all checks for
     the rest of the session
4. settle - NP cleared pays the Yield; LP cleared adds the Lucky Yield (variation
   modifiers apply: Barren/Alloy/Rich/Deep); the paid units are credited to the
   gatherer's material pool (category follows the gathering skill, tier follows
   the outcrop) and an Explosive Node injury persists to the character sheet;
   the outcrop loses 1 HP per attempt and can no longer be gathered from at 0
   HP (L1098)
5. get_outcrop / list_outcrops - read persisted outcrops (HP, NP/LP, variation,
   who gathered today)
6. reset_day - a new day clears the once-per-day gatherer lock

🎲 Deterministic rolls: pass rollOverride (face or queue) or seed.

Actions: ${ACTIONS.join(', ')}
Aliases: create_outcrop→generate_outcrop, gather_action→strike, finalize→settle, new_day→reset_day`;

export const GatheringManageSchema = z.object({
    action: z.string().describe(`Action to perform: ${ACTIONS.join(', ')}`),
    tier: z.number().optional().describe('Outcrop tier 1 or 2 (generate_outcrop)'),
    difficulty: z.string().optional().describe('Node Listing difficulty: safe | easy | standard | tough | greedy (generate_outcrop)'),
    locationId: z.string().optional().describe('Location link (generate_outcrop) or filter (list_outcrops)'),
    variationRoll: z.number().optional().describe('GM 1d20 variation roll 1-20 (generate_outcrop)'),
    seed: z.string().optional().describe('Deterministic RNG seed (generate_outcrop, strike, settle)'),
    rollOverride: z.union([z.number(), z.array(z.number())]).optional().describe('Deterministic roll(s) replayed in order (generate_outcrop, strike, settle)'),
    outcropId: z.string().optional().describe('Outcrop id (get_outcrop, reset_day, start_session)'),
    characterId: z.string().optional().describe('Gatherer character id (start_session)'),
    gatheringSkillId: z.string().optional().describe('Gathering skill to hydrate: mining | woodcutting | plant_gathering | trapping (start_session; default mining)'),
    toolBonus: z.number().optional().describe('Flat tool bonus (start_session)'),
    sessionId: z.string().optional().describe('Gathering session id (strike, settle)'),
    strikeAction: z.string().optional().describe('Strike action: basic_strike | lucky_strike | novices_perseverance | back_to_basics | iron_focus (strike)'),
    target: z.string().optional().describe('np | lp for novices_perseverance (strike)'),
});

export const GatheringManageTool = {
    name: 'gathering_manage',
    description: GatheringManageDescription,
    actionSchemas: router.actionSchemas,
    inputSchema: GatheringManageSchema,
};

export const GatheringManageActionSchemas = router.actionSchemas;

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleGatheringManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    // One unit of work per call: joins the tool call's transaction when
    // registered through the server, opens its own when driven directly
    // (tests) — the crafting-manage precedent. withErrorFlag re-derives the
    // MCP error flag from the payload so atomic() rolls a failed call back.
    return atomic(async () => withErrorFlag(await routeGathering(args)));
}

async function routeGathering(args: unknown): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);
    const parsed = JSON.parse(result.content[0].text);

    let output = '';

    if (parsed.error) {
        output = RichFormatter.header('Error', '⛏️');
        output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
        if (parsed.suggestions) {
            output += '\n**Did you mean:**\n';
            for (const suggestion of parsed.suggestions) {
                output += `  • ${suggestion.value} (${suggestion.similarity}% match)\n`;
            }
        }
    } else if (parsed.yields) {
        output = RichFormatter.header('Gathering Settlement', '⚖️');
        output += RichFormatter.keyValue({
            'Session': `\`${parsed.session.id}\``,
            'Gatherer': parsed.session.characterId,
            'Node Points': `${parsed.session.state.nodePoints} / ${parsed.session.state.outcrop.nodePoints}${parsed.npCleared ? ' — CLEARED' : ''}`,
            'Lucky Points': `${parsed.session.state.luckyPoints} / ${parsed.session.state.outcrop.luckyPoints}${parsed.lpCleared ? ' — CLEARED' : ''}`,
            'Strike Dice spent': parsed.session.state.strikeDiceSpent,
            'Hazard damage': parsed.hazardDamageTaken,
            'Normal yield': `${parsed.yields.normalYieldUnits} units`,
            'Lucky yield': `${parsed.yields.luckyYieldUnits} units (${parsed.yields.rareYieldMaterialCount} rare material(s))`,
            'Materials credited': parsed.materialsCredited?.length
                ? parsed.materialsCredited.map((m: { materialType: string; tier: string; units: number; kind: string }) =>
                    `${m.units} ${m.materialType} (${m.tier}, ${m.kind} yield)`).join(', ')
                : '—',
            'Outcrop HP': `${parsed.outcrop.state.remainingHp} / ${parsed.outcrop.state.hp} (${parsed.outcrop.status})`,
        });
        if (parsed.explosionInjury) {
            output += RichFormatter.alert(
                `Explosive Node: the rock explodes — ${parsed.explosionInjury.name}.` +
                (parsed.injuryPersisted ? ' Injury persisted to the character sheet.' : ''), 'warning');
        }
        if (parsed.breakdown?.length) {
            output += '\n**Breakdown:**\n';
            for (const line of parsed.breakdown) {
                output += `  • ${line}\n`;
            }
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.outcrops) {
        output = RichFormatter.header('Outcrops', '⛰️');
        if (parsed.outcrops.length === 0) {
            output += RichFormatter.alert('No outcrops found.', 'info');
        } else {
            const rows = parsed.outcrops.map((outcrop: { id: string; locationId: string | null; status: string; state: { tier: number; difficulty: string; remainingHp: number; hp: number; nodePoints: number; luckyPoints: number } }) =>
                [outcrop.id, outcrop.locationId ?? '—', outcrop.status, `T${outcrop.state.tier}`,
                 outcrop.state.difficulty, `${outcrop.state.remainingHp}/${outcrop.state.hp}`,
                 outcrop.state.nodePoints, outcrop.state.luckyPoints]
            );
            output += RichFormatter.table(
                ['Outcrop', 'Location', 'Status', 'Tier', 'Difficulty', 'HP', 'NP', 'LP'], rows);
        }
    } else if (parsed.outcrop) {
        const outcrop = parsed.outcrop;
        output = RichFormatter.header('Outcrop', '⛰️');
        output += RichFormatter.keyValue({
            'Outcrop': `\`${outcrop.id}\``,
            'Location': outcrop.locationId ?? '—',
            'Status': outcrop.status,
            'Tier': `T${outcrop.state.tier}`,
            'Difficulty': outcrop.state.difficulty,
            'HP': `${outcrop.state.remainingHp} / ${outcrop.state.hp}`,
            'Node Points': outcrop.state.nodePoints,
            'Lucky Points': outcrop.state.luckyPoints,
            'Yield': `${outcrop.state.yieldUnits} units`,
            'Lucky Yield': `${outcrop.state.luckyYieldUnits} units`,
            'Variation': parsed.variation
                ? `${parsed.variation.name} — ${parsed.variation.description}`
                : '—',
            'Gathered today': outcrop.state.gatheredTodayByActorIds.join(', ') || '—',
        });
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.session) {
        const session = parsed.session;
        output = RichFormatter.header(
            `Gathering Session — T${session.state.outcrop.tier} ${session.state.outcrop.difficulty} outcrop`, '⛏️');
        output += RichFormatter.keyValue({
            'Session': `\`${session.id}\``,
            'Outcrop': `\`${session.outcropId}\``,
            'Gatherer': session.characterId,
            'Status': session.status,
            'Gathering skill': session.state.gatheringSkill,
            'Strike Dice': `${session.state.strikeDiceRemaining} remaining / ${session.state.strikeDiceSpent} spent`,
            'Node Points': session.state.nodePoints,
            'Lucky Points': session.state.luckyPoints,
            'Iron Focus bonus': session.state.ironFocusBonus,
            'Hazard damage': session.state.hazardDamageTaken,
        });
        if (parsed.breakdown?.length) {
            output += '\n**Breakdown:**\n';
            for (const line of parsed.breakdown) {
                output += `  • ${line}\n`;
            }
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    }

    output += RichFormatter.embedJson(parsed, 'GATHERING_MANAGE');

    return {
        content: [{ type: 'text' as const, text: output }],
        ...(result.isError ? { isError: true } : {}),
    };
}