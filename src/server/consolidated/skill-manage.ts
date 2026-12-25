/**
 * skill_manage — Lyrian skill checks, Pressured Task Challenges & Skill
 * Encounters (v0.13.3, P5.4).
 *
 * Wires the three pure P5 engines into persisted SQLite state:
 * - P5.1 src/engine/lyrian/skill-check.ts (resolveSkillCheck)
 * - P5.2 src/engine/lyrian/pressured-task.ts (Pressured Task challenges)
 * - P5.3 src/engine/lyrian/skill-encounter.ts (Skill Encounters)
 *
 * State lives in `pressured_tasks` / `skill_encounters` via
 * SkillEncounterRepository; the server registration runs every call inside
 * one unit of work (atomicHandler), so a failed action rolls its writes back.
 * Persisted characters hydrate the whole roll (Sub Stat, Skill points,
 * Expertises, Starvation, Astra Corruption) from CharacterRepository;
 * inline stats work everywhere a characterId is accepted.
 *
 * Actions:
 *   check             — d20 + sub stat + skill + expertise vs DC (rank
 *                       presets: initiate 10 … master 30)
 *   pressured_create  — start a Pressured Task challenge (GM sets Challenge HP)
 *   pressured_roll    — subtract a skill check total from Challenge HP, or
 *                       instant-clear (threats cleared + unlimited time)
 *   encounter_create  — start a Skill Encounter (initiative, Events, surprise)
 *   encounter_check   — Skill Check against an Event (1 damage on success,
 *                       the base skill exhausted against that Event)
 *   encounter_engage  — Skill Engage with an ability (AP/mana costs,
 *                       once-per-encounter keywords, hybrid 2 AP surcharge)
 *   encounter_advance — Event turn: Hazard Counter reduction + On Turn text
 *   encounter_get     — current state + formatted summary (encounter or task)
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import type { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import { SkillEncounterRepository, type PressuredTaskRecord, type SkillEncounterRecord } from '../../storage/repos/skill-encounter.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import {
    resolveSkillCheck,
    type LyrianSkillCheckResult,
} from '../../engine/lyrian/skill-check.js';
import {
    createPressuredTask,
    applyPressuredTaskCheck,
    checkInstantClear,
    type LyrianPressuredTaskState,
} from '../../engine/lyrian/pressured-task.js';
import {
    createSkillEncounter,
    executeSkillEncounterCheck,
    executeSkillEncounterEngage,
    advanceSkillEncounterTurn,
    type LyrianSkillEncounterSkillRollInput,
} from '../../engine/lyrian/skill-encounter.js';
import {
    LyrianSkillIdSchema,
    type LyrianExpertise,
    type LyrianSkillId,
} from '../../schema/skills.js';
import { LyrianUnitTierSchema } from '../../schema/character.js';

// ═══════════════════════════════════════════════════════════════════════════
// ACTIONS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'check', 'pressured_create', 'pressured_roll',
    'encounter_create', 'encounter_check', 'encounter_engage',
    'encounter_advance', 'encounter_get',
] as const;
type SkillAction = typeof ACTIONS[number];

// ═══════════════════════════════════════════════════════════════════════════
// SHARED SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const SubStatsSchema = z.record(z.string(), z.number())
    .describe('Sub stat values (fitness/cunning/reason/awareness/presence); omitted stats read as 0');

const ExpertisesSchema = z.array(z.object({
    skill: LyrianSkillIdSchema,
    topic: z.string().min(1),
    points: z.number().int().min(1),
}))
    .describe('Expertises (skill + topic + invested points; +2 bonus per point, only the highest matching one applies)');

/** Fields every roll-accepting action shares (characterId path OR inline stats). */
const RollFields = {
    characterId: z.string().optional()
        .describe('Persisted character — hydrates Sub Stat, Skill points, Expertises, Starvation and Astra Corruption from character_manage'),
    skillPoints: z.number().int().min(0).optional()
        .describe('Invested skill points (inline path; ignored when characterId is given)'),
    subStats: SubStatsSchema.optional(),
    expertises: ExpertisesSchema.optional(),
    starvationLevel: z.number().int().min(0).optional()
        .describe('Starvation level: -1/level to the affiliated sub stat, floored at 0'),
    astraCorruptionLevel: z.number().int().min(0).max(7).optional()
        .describe('Astra corruption stage (stage 3+ auto-fails perception, stage 4+ reason skills)'),
    situationalModifiers: z.number().optional()
        .describe('Flat GM-granted situational modifiers'),
    seed: z.string().optional().describe('Deterministic roll seed'),
};

interface RollArgs {
    skill: LyrianSkillId;
    characterId?: string;
    skillPoints?: number;
    subStats?: Record<string, number>;
    expertises?: LyrianExpertise[];
    starvationLevel?: number;
    astraCorruptionLevel?: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Persisted characters hydrate the whole roll (Sub Stat, Skill points,
 * Expertises, Starvation, Astra Corruption); without a characterId the
 * caller declares the stats inline.
 */
function resolveSkillRoll(args: RollArgs, db: Database.Database): LyrianSkillEncounterSkillRollInput & { conditionIds?: string[] } {
    if (args.characterId) {
        const character = new CharacterRepository(db).findById(args.characterId);
        if (!character) {
            throw new Error(
                `Character not found: ${args.characterId} — create it with character_manage or pass inline stats`,
            );
        }
        const conditionIds = Array.isArray((character as { conditions?: unknown[] }).conditions)
            ? (character as { conditions: Array<string | { name?: string; id?: string }> }).conditions
                .map((c) => typeof c === 'string' ? c : (c.id ?? c.name ?? ''))
                .filter(Boolean)
            : [];
        return {
            skill: args.skill,
            skillPoints: character.skills?.[args.skill] ?? 0,
            subStats: character.subStats ?? {},
            expertises: character.expertises ?? [],
            starvationLevel: character.starvationLevel ?? 0,
            astraCorruptionLevel: character.astraCorruptionLevel ?? 0,
            conditionIds,
        };
    }
    return {
        skill: args.skill,
        skillPoints: args.skillPoints ?? 0,
        subStats: args.subStats,
        expertises: args.expertises,
        starvationLevel: args.starvationLevel,
        astraCorruptionLevel: args.astraCorruptionLevel,
    };
}

function requireTask(repo: SkillEncounterRepository, taskId: string): PressuredTaskRecord {
    const record = repo.getPressuredTask(taskId);
    if (!record) {
        throw new Error(
            `Pressured task not found: ${taskId} — create it with skill_manage action: 'pressured_create'`,
        );
    }
    return record;
}

function requireEncounter(repo: SkillEncounterRepository, encounterId: string): SkillEncounterRecord {
    const record = repo.getSkillEncounter(encounterId);
    if (!record) {
        throw new Error(
            `Skill encounter not found: ${encounterId} — create it with skill_manage action: 'encounter_create'`,
        );
    }
    return record;
}

/** GM-facing summary of a persisted Skill Encounter (initiative, Events, ledgers). */
function summarizeSkillEncounter(record: SkillEncounterRecord): string {
    const state = record.state;
    const lines: string[] = [`Skill Encounter "${state.name}" (${record.id}) — ${record.status}`];
    if (state.description) lines.push(`  ${state.description}`);
    if (state.isHybridCombat) {
        lines.push('  Hybrid combat: Skill Engage abilities pay the hybrid 2 AP surcharge');
    }
    lines.push(`  Initiative order: ${state.initiativeOrder.length ? state.initiativeOrder.join(' > ') : '(none)'}`);
    for (const p of state.participants) {
        const flags = [
            p.surprised ? 'surprised' : null,
            p.encounterStartAbilities.length ? `Encounter Start: ${p.encounterStartAbilities.join(', ')}` : null,
        ].filter(Boolean).join('; ');
        lines.push(
            `  ${p.name} (${p.id}, ${p.unitTier}): initiative ${p.initiativeTotal}${flags ? ` — ${flags}` : ''}`,
        );
    }
    for (const e of state.events) {
        lines.push(
            `  Event "${e.name}" (${e.id}): HP ${e.hp}/${e.maxHp}, Hazard Counter ${e.hazardCounter}, DC ${e.dc} — ${e.status}`,
        );
        if (e.onTurn) lines.push(`    On Turn: ${e.onTurn}`);
        if (e.onFail) lines.push(`    Fail: ${e.onFail}`);
        if (e.onCritFail) lines.push(`    On Player Crit Fail: ${e.onCritFail}`);
    }
    const exhausted = Object.entries(state.exhaustedSkillsByActorAndEvent)
        .flatMap(([actorId, byEvent]) =>
            Object.entries(byEvent).map(([eventId, skills]) => `${actorId} → ${eventId}: ${skills.join(', ')}`));
    if (exhausted.length) lines.push(`  Exhausted skills: ${exhausted.join('; ')}`);
    if (state.encounterStartOrder.length) {
        lines.push(`  Encounter Start order: ${state.encounterStartOrder.join(' > ')}`);
    }
    return lines.join('\n');
}

/** GM-facing summary of a persisted Pressured Task challenge. */
function summarizePressuredTask(record: PressuredTaskRecord): string {
    const s = record.state;
    const lines: string[] = [
        `Pressured Task "${s.name}" (${record.id}) — ${s.status}`,
        `  Challenge HP ${s.challengeHp}, remaining ${s.remainingHp}`,
        `  Threats present: ${s.threatsPresent ? 'yes' : 'no'}; unlimited time: ${s.unlimitedTime ? 'yes' : 'no'}`,
    ];
    if (s.failureReason) lines.push(`  Failure reason: ${s.failureReason}`);
    for (const c of s.contributions) {
        lines.push(
            `  Contribution: ${c.actorId} ${c.skill} total ${c.rollTotal} (subtracted ${c.damageDealt})${c.note ? ` — ${c.note}` : ''}`,
        );
    }
    return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const CheckSchema = z.object({
    action: z.literal('check'),
    skill: LyrianSkillIdSchema.describe('Skill being checked'),
    dc: z.number().int().describe('Challenge rating (rank presets: initiate 10, professional 15, expert 20, specialist 25, master 30)'),
    ...RollFields,
});

const PressuredCreateSchema = z.object({
    action: z.literal('pressured_create'),
    name: z.string().min(1).describe('Task name (e.g., "Repair the Bridge")'),
    challengeHp: z.number().int().min(1).describe('GM-set Challenge HP — skill check totals are subtracted from it; cleared at 0'),
    worldId: z.string().optional().describe('World/campaign ID (default: the request tenant)'),
    taskId: z.string().optional().describe('Optional explicit task ID (default: auto-generated UUID)'),
    threatsPresent: z.boolean().optional().describe('Are threats still engaged? (default true; false + unlimitedTime instant-clears)'),
    unlimitedTime: z.boolean().optional().describe('Can the party take unlimited time? (default false)'),
});

const PressuredRollSchema = z.object({
    action: z.literal('pressured_roll'),
    taskId: z.string().describe('Pressured task ID'),
    actorId: z.string().optional().describe('Player making the check (recorded on the contribution; required unless instantClear)'),
    skill: LyrianSkillIdSchema.optional().describe('Skill used (required unless instantClear)'),
    rollTotal: z.number().optional()
        .describe('Direct Challenge HP subtraction; omit to roll the skill check (characterId or inline stats)'),
    characterId: z.string().optional(),
    dc: z.number().int().optional().describe('DC for the computed check (default 0 — a pressured task subtracts the full total; the DC only feeds the reported success flag)'),
    note: z.string().optional().describe('GM note recorded on the contribution'),
    seed: z.string().optional(),
    situationalModifiers: z.number().optional(),
    skillPoints: z.number().int().min(0).optional(),
    subStats: SubStatsSchema.optional(),
    expertises: ExpertisesSchema.optional(),
    starvationLevel: z.number().int().min(0).optional(),
    astraCorruptionLevel: z.number().int().min(0).max(7).optional(),
    instantClear: z.object({
        threatsPresent: z.boolean().describe('Threats cleared?'),
        unlimitedTime: z.boolean().describe('Party has unlimited time?'),
    }).optional().describe('Instant clear: "the task is also cleared if any threats are cleared and the party has unlimited time"'),
});

const EncounterCreateSchema = z.object({
    action: z.literal('encounter_create'),
    name: z.string().min(1).describe('Encounter name (e.g., "Skill Encounter: Goblin Chase")'),
    worldId: z.string().optional().describe('World/campaign ID (default: the request tenant)'),
    encounterId: z.string().optional().describe('Optional explicit encounter ID (default: auto-generated UUID)'),
    description: z.string().optional(),
    isHybridCombat: z.boolean().optional().describe('"Skill Encounters In Combat": combat + skill encounters in one scene (Skill Engage pays the 2 AP surcharge)'),
    participants: z.array(z.object({
        id: z.string(),
        name: z.string(),
        unitTier: LyrianUnitTierSchema.describe('pc / heroic / boss / grunt (initiative tie-break rank)'),
        initiativeBonus: z.number().int(),
        encounterStartAbilities: z.array(z.string()).optional().describe('At most ONE Encounter Start ability per character'),
    })).min(1).describe('Characters in the encounter (every participant rolls 1d4 + initiativeBonus)'),
    events: z.array(z.object({
        id: z.string(),
        name: z.string(),
        hp: z.number().int().min(1).describe('Event HP — cleared at 0'),
        hazardCounter: z.number().int().min(1).describe('Starting Hazard Counter — failed state at 0'),
        dc: z.number().int().describe('GM-set Event DC for Skill Checks'),
        description: z.string().optional(),
        initiativeBonus: z.number().int().optional().describe('When set, the Event rolls 1d4 + bonus and joins the initiative order'),
        onTurn: z.string().optional().describe('Verbatim "On Turn" text (echoed for the GM)'),
        onFail: z.string().optional().describe('Verbatim Fail text (reported when the Hazard Counter reaches 0)'),
        onCritFail: z.string().optional().describe('Verbatim "On Player Crit Fail" text'),
        onTurnHazardReduction: z.number().int().optional().describe('Mechanical end-of-turn hazard reduction (default 1)'),
        onCritFailHazardReduction: z.number().int().optional().describe('Mechanical hazard reduction on a player crit fail (default 0)'),
    })).min(1).describe('Events (the encounter\'s HP/hazard objectives)'),
    surpriseRound: z.object({
        surprisedActorIds: z.array(z.string()).optional().describe('GM ruling: everyone else gains +1 initiative'),
        triggeredByActorId: z.string().optional().describe('The trigger character goes to the top of the initiative order'),
    }).optional(),
    firstShotActorId: z.string().optional().describe('First Shot: "that character does automatically get placed at the top" (mutually exclusive with a surprise round)'),
    seed: z.string().optional().describe('Deterministic initiative roll seed'),
});

const EncounterCheckSchema = z.object({
    action: z.literal('encounter_check'),
    encounterId: z.string().describe('Skill encounter ID'),
    actorId: z.string().describe('Participant id within the encounter'),
    eventId: z.string().describe('Event id to check against'),
    skill: LyrianSkillIdSchema.describe('Base skill used against the Event'),
    // V2-11: per-check DC override — the Event's base DC stays the default.
    dc: z.number().int().optional()
        .describe('DC override for this check only (default: the Event base DC)'),
    ...RollFields,
});

const SkillRollShape = z.object({
    skill: LyrianSkillIdSchema,
    skillPoints: z.number().int().min(0),
    subStats: SubStatsSchema.optional(),
    expertises: ExpertisesSchema.optional(),
    starvationLevel: z.number().int().min(0).optional(),
    astraCorruptionLevel: z.number().int().min(0).max(7).optional(),
    situationalModifiers: z.number().optional(),
    seed: z.string().optional(),
});

const EncounterEngageSchema = z.object({
    action: z.literal('encounter_engage'),
    encounterId: z.string().describe('Skill encounter ID'),
    actorId: z.string().describe('Participant id within the encounter'),
    eventId: z.string().describe('Event id to engage'),
    ability: z.object({
        name: z.string().min(1),
        manaCost: z.number().int().min(0).optional().describe('Normal mana cost (default 0)'),
        apCost: z.number().int().min(0).optional().describe('Normal AP cost (default 0)'),
        oncePerEncounter: z.boolean().optional().describe('Secret Art / Esoteric Art / Miracle: 1 use per encounter per character'),
        baseSkill: SkillRollShape.optional().describe('Hybrid "Skill Engage" basic ability: rolls + exhausts the skill against the Event'),
    }),
    skillRoll: SkillRollShape.optional().describe('GM-required roll for a true ability; omitted = GM validated without a roll'),
    actorResources: z.object({
        mana: z.number().int().min(0).optional(),
        ap: z.number().int().min(0).optional(),
    }).optional().describe('Current actor resources; affordability validated when provided'),
});

const EncounterAdvanceSchema = z.object({
    action: z.literal('encounter_advance'),
    encounterId: z.string().describe('Skill encounter ID'),
    eventId: z.string().describe('Event whose turn is advancing (Hazard Counter reduction + On Turn text)'),
});

const EncounterGetSchema = z.object({
    action: z.literal('encounter_get'),
    encounterId: z.string().optional().describe('Skill encounter to fetch'),
    taskId: z.string().optional().describe('Pressured task to fetch instead'),
});

// ═══════════════════════════════════════════════════════════════════════════
// HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

async function handleCheck(args: z.infer<typeof CheckSchema>): Promise<object> {
    const db = getDb();
    const roll = resolveSkillRoll(args, db);
    const check = resolveSkillCheck({
        ...roll,
        dc: args.dc,
        situationalModifiers: args.situationalModifiers,
        seed: args.seed,
    });
    const expertise = check.appliedExpertise
        ? ` + ${check.appliedExpertise.topic} ${check.appliedExpertise.bonus}`
        : '';
    return {
        success: true,
        actionType: 'check',
        check,
        message:
            `${roll.skill} check: d20 ${check.roll} + sub stat ${check.subStatBonus}` +
            ` + skill ${check.skillPoints}${expertise} = ${check.total} vs DC ${check.dc}` +
            ` — ${check.success ? 'success' : 'failure'}` +
            `${check.autoFailedReason ? ` (${check.autoFailedReason})` : ''}`,
    };
}

async function handlePressuredCreate(
    args: z.infer<typeof PressuredCreateSchema>,
    ctx?: SessionContext,
): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const id = args.taskId ?? randomUUID();
    if (repo.getPressuredTask(id)) {
        throw new Error(`Pressured task ${id} already exists`);
    }
    const state = createPressuredTask({
        id,
        name: args.name,
        challengeHp: args.challengeHp,
        threatsPresent: args.threatsPresent,
        unlimitedTime: args.unlimitedTime,
    });
    const record = repo.createPressuredTask({
        id,
        worldId: args.worldId ?? ctx?.worldId ?? '',
        name: args.name,
        state,
    });
    return {
        success: true,
        actionType: 'pressured_create',
        taskId: record.id,
        task: record,
        message:
            `Pressured Task "${record.name}" started: Challenge HP ${state.challengeHp}` +
            ` — skill check totals subtract from Challenge HP; it clears at 0.` +
            (state.status !== 'active'
                ? ` Instant clear applied at creation (threats cleared + unlimited time): ${state.status}.`
                : ''),
    };
}

async function handlePressuredRoll(args: z.infer<typeof PressuredRollSchema>): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const record = requireTask(repo, args.taskId);

    let next: LyrianPressuredTaskState;
    let check: LyrianSkillCheckResult | null = null;
    if (args.instantClear) {
        // "The task is also cleared if any threats are cleared and the party
        // has unlimited time" — a time advance, not HP loss.
        next = checkInstantClear(record.state, args.instantClear);
    } else {
        const actorId = args.actorId;
        const skill = args.skill;
        if (!actorId || !skill) {
            throw new Error('pressured_roll needs actorId + skill (or rollTotal/instantClear inputs)');
        }
        let rollTotal = args.rollTotal;
        if (rollTotal === undefined) {
            const roll = resolveSkillRoll({ ...args, skill }, db);
            check = resolveSkillCheck({
                ...roll,
                // A pressured task subtracts the FULL total; the DC only feeds
                // the reported success flag (default 0 = always "meets").
                dc: args.dc ?? 0,
                situationalModifiers: args.situationalModifiers,
                seed: args.seed,
            });
            rollTotal = check.total;
        }
        next = applyPressuredTaskCheck(record.state, {
            actorId,
            skill,
            rollTotal,
            note: args.note,
        });
    }

    const updated = repo.updatePressuredTaskState(args.taskId, next);
    return {
        success: true,
        actionType: 'pressured_roll',
        task: updated,
        check,
        remainingHp: updated.state.remainingHp,
        status: updated.state.status,
        message:
            updated.state.status === 'cleared'
                ? `Pressured Task "${updated.name}" cleared — Challenge HP reached 0.`
                : updated.state.status === 'failed'
                    ? `Pressured Task "${updated.name}" failed${updated.state.failureReason ? `: ${updated.state.failureReason}` : '.'}`
                    : `Pressured Task "${updated.name}": Challenge HP ${updated.state.remainingHp}/${updated.state.challengeHp} remaining.`,
    };
}

async function handleEncounterCreate(
    args: z.infer<typeof EncounterCreateSchema>,
    ctx?: SessionContext,
): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const id = args.encounterId ?? randomUUID();
    if (repo.getSkillEncounter(id)) {
        throw new Error(`Skill encounter ${id} already exists`);
    }
    const state = createSkillEncounter({
        id,
        name: args.name,
        description: args.description,
        isHybridCombat: args.isHybridCombat,
        participants: args.participants,
        events: args.events,
        surpriseRound: args.surpriseRound,
        firstShotActorId: args.firstShotActorId,
        seed: args.seed,
    });
    const record = repo.createSkillEncounter({
        id,
        worldId: args.worldId ?? ctx?.worldId ?? '',
        name: args.name,
        state,
    });
    return {
        success: true,
        actionType: 'encounter_create',
        encounterId: record.id,
        encounter: record,
        summary: summarizeSkillEncounter(record),
    };
}

async function handleEncounterCheck(args: z.infer<typeof EncounterCheckSchema>): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const record = requireEncounter(repo, args.encounterId);
    const roll = resolveSkillRoll(args, db);
    const result = executeSkillEncounterCheck(record.state, {
        actorId: args.actorId,
        eventId: args.eventId,
        ...roll,
        // V2-11: undefined falls back to the Event's base DC in the engine.
        dc: args.dc,
        situationalModifiers: args.situationalModifiers,
        seed: args.seed,
    });
    const updated = repo.updateSkillEncounterState(args.encounterId, result.state);
    return {
        success: true,
        actionType: 'encounter_check',
        encounter: updated,
        check: result.check,
        damageDealt: result.damageDealt,
        skillExhausted: result.skillExhausted,
        eventCleared: result.eventCleared,
        hazardReducedBy: result.hazardReducedBy,
        eventFailed: result.eventFailed,
        onFailText: result.onFailText,
        breakdown: result.breakdown,
    };
}

async function handleEncounterEngage(args: z.infer<typeof EncounterEngageSchema>): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const record = requireEncounter(repo, args.encounterId);
    const result = executeSkillEncounterEngage(record.state, {
        actorId: args.actorId,
        eventId: args.eventId,
        ability: args.ability,
        skillRoll: args.skillRoll,
        actorResources: args.actorResources,
    });
    const updated = repo.updateSkillEncounterState(args.encounterId, result.state);
    return {
        success: true,
        actionType: 'encounter_engage',
        encounter: updated,
        costs: result.costs,
        // The engine's own success (GM validation / roll result) — named
        // distinctly so it cannot collide with the tool-level success flag.
        checkSuccess: result.success,
        check: result.check,
        damageDealt: result.damageDealt,
        eventCleared: result.eventCleared,
        hazardReducedBy: result.hazardReducedBy,
        eventFailed: result.eventFailed,
        onFailText: result.onFailText,
        skillExhausted: result.skillExhausted,
        breakdown: result.breakdown,
    };
}

async function handleEncounterAdvance(args: z.infer<typeof EncounterAdvanceSchema>): Promise<object> {
    const db = getDb();
    const repo = new SkillEncounterRepository(db);
    const record = requireEncounter(repo, args.encounterId);
    const result = advanceSkillEncounterTurn(record.state, { eventId: args.eventId });
    const updated = repo.updateSkillEncounterState(args.encounterId, result.state);
    return {
        success: true,
        actionType: 'encounter_advance',
        encounter: updated,
        hazardReducedBy: result.hazardReducedBy,
        hazardCounter: result.hazardCounter,
        onTurnText: result.onTurnText,
        eventCleared: result.eventCleared,
        eventFailed: result.eventFailed,
        onFailText: result.onFailText,
        breakdown: result.breakdown,
    };
}

async function handleEncounterGet(args: z.infer<typeof EncounterGetSchema>): Promise<object> {
    const repo = new SkillEncounterRepository(getDb());
    if (args.encounterId) {
        const record = requireEncounter(repo, args.encounterId);
        return {
            success: true,
            actionType: 'encounter_get',
            encounter: record,
            status: record.status,
            summary: summarizeSkillEncounter(record),
        };
    }
    if (args.taskId) {
        const record = requireTask(repo, args.taskId);
        return {
            success: true,
            actionType: 'encounter_get',
            task: record,
            status: record.status,
            summary: summarizePressuredTask(record),
        };
    }
    throw new Error('Provide encounterId (skill encounter) or taskId (Pressured Task challenge)');
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER + TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<SkillAction, ActionDefinition> = {
    check: {
        schema: CheckSchema,
        handler: handleCheck,
        aliases: ['skill_check', 'resolve_check'],
        description: 'd20 + sub stat + skill + expertise vs DC; characterId hydrates the roll.',
    },
    pressured_create: {
        schema: PressuredCreateSchema,
        handler: handlePressuredCreate,
        aliases: ['pressured_task_create', 'new_task', 'task_create'],
        description: 'Start a Pressured Task challenge (GM sets Challenge HP).',
    },
    pressured_roll: {
        schema: PressuredRollSchema,
        handler: handlePressuredRoll,
        aliases: ['pressured_task_roll', 'task_roll'],
        description: 'Subtract a skill check total from Challenge HP, or instant-clear.',
    },
    encounter_create: {
        schema: EncounterCreateSchema,
        handler: handleEncounterCreate,
        aliases: ['skill_encounter_create', 'new_encounter'],
        description: 'Start a Skill Encounter: initiative, Events, surprise round / First Shot.',
    },
    encounter_check: {
        schema: EncounterCheckSchema,
        handler: handleEncounterCheck,
        aliases: ['encounter_skill_check'],
        description: 'Skill Check against an Event: 1 damage on success, skill exhausted.',
    },
    encounter_engage: {
        schema: EncounterEngageSchema,
        handler: handleEncounterEngage,
        aliases: ['skill_engage', 'engage'],
        description: 'Skill Engage with an ability: AP/mana costs, once-per-encounter, hybrid 2 AP.',
    },
    encounter_advance: {
        schema: EncounterAdvanceSchema,
        handler: handleEncounterAdvance,
        aliases: ['advance_turn', 'event_turn'],
        description: 'Event turn: Hazard Counter reduction + On Turn text; failed at 0.',
    },
    encounter_get: {
        schema: EncounterGetSchema,
        handler: handleEncounterGet,
        aliases: ['get_encounter', 'get_task'],
        description: 'Current Skill Encounter (or Pressured Task) state + formatted summary.',
    },
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const SkillManageTool = {
    name: 'skill_manage',
    description: `Lyrian Chronicles v0.13.3 skill system — skill checks, Pressured Task
Challenges, and Skill Encounters, with persisted state.

🎲 SKILL CHECKS (rulebook § "How To Use Skills"):
  1. check             — d20 + (Affiliated Sub Stat) + (Main Skill) + (Expertise)
                         vs a DC (rank presets: initiate 10, professional 15,
                         expert 20, specialist 25, master 30). A characterId
                         hydrates Sub Stat, Skill points, Expertises, Starvation
                         and Astra Corruption (stage 3+ auto-fails perception,
                         stage 4+ reason skills); inline stats work too. Only
                         the single highest matching expertise applies.

⏳ PRESSURED TASK CHALLENGES (§ "Pressured Task Challenge"):
  2. pressured_create  — the GM gives the task "Challenge HP"; skill check
                         totals are subtracted from it.
  3. pressured_roll    — apply a check (rollTotal directly, or roll it from a
                         characterId) and persist; or instant-clear when
                         threats are cleared and the party has unlimited time.

🧗 SKILL ENCOUNTERS (§ "Skill Encounters"):
  4. encounter_create  — initiative (1d4 + bonus, PC > Heroic > Grunt
                         tie-break), Events with HP + Hazard Counter + DC,
                         surprise round / First Shot, Encounter Start ordering.
  5. encounter_check   — Skill Check against an Event: success deals 1 damage;
                         the base skill is exhausted against that Event.
  6. encounter_engage  — use an ability against an Event (AP/mana costs,
                         once-per-encounter Secret Art/Esoteric Art/Miracle,
                         hybrid "Skill Engage" basic ability +2 AP).
  7. encounter_advance — Event turn: the Hazard Counter lowers (default 1) and
                         the On Turn text is reported; hazard 0 = failed,
                         HP 0 = cleared.
  8. encounter_get     — current encounter/task state + formatted summary.

💾 PERSISTENCE: encounters and tasks live in SQLite (skill_encounters /
pressured_tasks); every call runs in one unit of work, so a failed action
leaves no partial state behind.

Actions: check, pressured_create, pressured_roll, encounter_create, encounter_check, encounter_engage, encounter_advance, encounter_get
Aliases: skill_check/resolve_check→check, pressured_task_create/new_task/task_create→pressured_create, pressured_task_roll/task_roll→pressured_roll, skill_encounter_create/new_encounter→encounter_create, encounter_skill_check→encounter_check, skill_engage/engage→encounter_engage, advance_turn/event_turn→encounter_advance, get_encounter/get_task→encounter_get`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        worldId: z.string().optional(),
        encounterId: z.string().optional(),
        taskId: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        characterId: z.string().optional(),
        actorId: z.string().optional(),
        eventId: z.string().optional(),
        skill: z.string().optional(),
        skillPoints: z.number().optional(),
        dc: z.number().optional(),
        rollTotal: z.number().optional(),
        challengeHp: z.number().optional(),
        threatsPresent: z.boolean().optional(),
        unlimitedTime: z.boolean().optional(),
        instantClear: z.record(z.string(), z.any()).optional(),
        note: z.string().optional(),
        seed: z.string().optional(),
        situationalModifiers: z.number().optional(),
        subStats: z.record(z.string(), z.any()).optional(),
        expertises: z.array(z.any()).optional(),
        starvationLevel: z.number().optional(),
        astraCorruptionLevel: z.number().optional(),
        isHybridCombat: z.boolean().optional(),
        participants: z.array(z.any()).optional(),
        events: z.array(z.any()).optional(),
        surpriseRound: z.record(z.string(), z.any()).optional(),
        firstShotActorId: z.string().optional(),
        ability: z.record(z.string(), z.any()).optional(),
        skillRoll: z.record(z.string(), z.any()).optional(),
        actorResources: z.record(z.string(), z.any()).optional(),
    }),
};

export async function handleSkillManage(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>, ctx);
}