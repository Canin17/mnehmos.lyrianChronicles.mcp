/**
 * Consolidated Improvisation Management Tool
 * Replaces 8 separate tools for stunts, custom effects, and arcane synthesis:
 * resolve_improvised_stunt, apply_custom_effect, get_custom_effects, remove_custom_effect,
 * process_effect_triggers, advance_effect_durations, attempt_arcane_synthesis, get_synthesized_spells
 */

import { z } from 'zod';
import seedrandom from 'seedrandom';
import { randomUUID } from 'crypto';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { assertDiceWithinLimits } from '../../math/dice-limits.js';
import { getDb } from '../../storage/index.js';
import { CustomEffectsRepository } from '../../storage/repos/custom-effects.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { EncounterRepository } from '../../storage/repos/encounter.repo.js';
import {
    WILD_SURGE_TABLE,
    SKILL_TO_ABILITY,
    MechanicTypeSchema,
    type SkillName,
    type TriggerEvent,
    type ActorType,
    LyrianStuntCostSchema,
    LyrianStuntSkillSchema
} from '../../schema/improvisation.js';
import { LyrianSkillIdSchema } from '../../schema/skills.js';
import { LyrianDamageTypeSchema, matchesDamageType } from '../../schema/damage.js';
import { resolveSkillCheck } from '../../engine/lyrian/skill-check.js';
import { resolveLyrianSave } from '../../engine/magic/ability-resolver.js';
import {
    LYRIAN_CONDITION_CATALOG,
    LYRIAN_CONDITION_IDS,
    applyLyrianCondition,
    type LyrianConditionId
} from '../../engine/combat/lyrian-conditions.js';
import { rollLyrianInjury } from '../../engine/combat/encounter-conclusion.js';
import { computeLyrianDerivedStats } from '../../engine/lyrian/derived-stats.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'stunt', 'apply_effect', 'get_effects', 'remove_effect',
    'process_triggers', 'advance_durations', 'synthesize', 'get_spellbook'
] as const;
type ImprovisationAction = typeof ACTIONS[number];

const SkillEnum = z.enum([
    'acrobatics', 'animal_handling', 'arcana', 'athletics', 'deception',
    'history', 'insight', 'intimidation', 'investigation', 'medicine',
    'nature', 'perception', 'performance', 'persuasion', 'religion',
    'sleight_of_hand', 'stealth', 'survival'
]);

// P7.6 — 5e stunt skills (kept at P12.4: legacy 5e stunt actors). A skill outside
// this list that the Lyrian taxonomy accepts routes to the Lyrian path.
const FIVEE_STUNT_SKILLS = new Set<string>(SkillEnum.options);

const DamageTypeEnum = z.union([
    z.enum([
        'bludgeoning', 'piercing', 'slashing', 'fire', 'cold', 'lightning',
        'thunder', 'poison', 'acid', 'necrotic', 'radiant', 'force', 'psychic'
    ]),
    // P7.6 — Lyrian hierarchical damage types (P2.1). The 5e enum stays as
    // the fallback (kept at P12.4: legacy 5e damage-type strings).
    LyrianDamageTypeSchema
]);

const optionalText = () => z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().optional()
);

const optionalDamageType = () => z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    DamageTypeEnum.optional()
);

const defaultText = (fallback: string) => z.preprocess(
    (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().default(fallback)
);

const SchoolEnum = z.enum([
    'abjuration', 'conjuration', 'divination', 'enchantment',
    'evocation', 'illusion', 'necromancy', 'transmutation'
]);

const TriggerEventEnum = z.enum([
    'always_active', 'start_of_turn', 'end_of_turn',
    'on_attack', 'on_hit', 'on_miss',
    'on_damage_taken', 'on_heal', 'on_rest',
    'on_spell_cast', 'on_death'
]);

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    const effectsRepo = new CustomEffectsRepository(db);
    const charRepo = new CharacterRepository(db);
    return { db, effectsRepo, charRepo };
}

// ═══════════════════════════════════════════════════════════════════════════
// DICE HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function rollDice(notation: string, rng?: seedrandom.PRNG): { total: number; rolls: number[]; notation: string } {
    const match = notation.match(/^(\d+)d(\d+)([+-]\d+)?$/i);
    if (!match) throw new Error(`Invalid dice notation: ${notation}`);

    const count = parseInt(match[1], 10);
    const sides = parseInt(match[2], 10);
    const modifier = match[3] ? parseInt(match[3], 10) : 0;
    assertDiceWithinLimits(count, sides);
    const rolls: number[] = [];
    const random = rng || Math.random;

    for (let i = 0; i < count; i++) {
        rolls.push(Math.floor(random() * sides) + 1);
    }

    return {
        total: Math.max(0, rolls.reduce((a, b) => a + b, 0) + modifier),
        rolls,
        notation
    };
}

function rollD20(advantage?: boolean, disadvantage?: boolean, rng?: seedrandom.PRNG): { roll: number; rolls: number[] } {
    const random = rng || Math.random;
    const roll1 = Math.floor(random() * 20) + 1;

    if (!advantage && !disadvantage) return { roll: roll1, rolls: [roll1] };

    const roll2 = Math.floor(random() * 20) + 1;

    if (advantage && !disadvantage) return { roll: Math.max(roll1, roll2), rolls: [roll1, roll2] };
    if (disadvantage && !advantage) return { roll: Math.min(roll1, roll2), rolls: [roll1, roll2] };
    return { roll: roll1, rolls: [roll1] };
}

function getSkillModifier(stats: Record<string, number>, skill: SkillName): number {
    const ability = SKILL_TO_ABILITY[skill];
    const abilityScore = stats[ability.substring(0, 3)] ?? stats[ability] ?? 10;
    return Math.floor((abilityScore - 10) / 2);
}

function getAbilityModifier(score: number): number {
    return Math.floor((score - 10) / 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const StuntSchema = z.object({
    action: z.literal('stunt'),
    encounterId: z.string().optional(),
    actorId: z.string(),
    actorType: z.enum(['character', 'npc']).default('character'),
    targetIds: z.array(z.string()).optional(),
    targetTypes: z.array(z.enum(['character', 'npc'])).optional(),
    narrativeIntent: defaultText('Improvised action')
        .describe('What the character is attempting; defaults to a generic improvised action'),
    // P7.6 — 5e skills (kept at P12.4: legacy actors) unioned with the Lyrian v0.13.3 skill
    // taxonomy (P3.3). Lyrian skills route the stunt through resolveSkillCheck.
    skill: LyrianStuntSkillSchema,
    dc: z.number().int().min(5).max(35),
    advantage: z.boolean().optional(),
    disadvantage: z.boolean().optional(),
    actionCost: z.enum(['action', 'bonus_action', 'reaction', 'free']).default('action'),
    effectType: z.enum(['none', 'damage']).optional()
        .describe('Stunt effect: none for a normal check, damage when damage dice are supplied'),
    successDamage: optionalText()
        .describe('Optional damage dice for a successful stunt; omit for non-damaging checks'),
    failureDamage: optionalText()
        .describe('Optional self-damage dice on a critical failure'),
    damageType: optionalDamageType(),
    applyCondition: optionalText()
        .describe('Condition applied to unsaved targets. Lyrian path: a Lyrian condition id (P6.8 catalog, e.g. "bleeding", "burning")'),
    applyConditionValue: z.number().int().min(1).optional()
        .describe('X for parameterized Lyrian conditions (Burning, Toxic, Regrowth, Unbalanced, Expose)'),
    applyConditionRounds: z.number().int().min(1).optional()
        .describe('Rounds the applied Lyrian condition lasts (omit for until-removed)'),
    savingThrowAbility: z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha']).optional(),
    savingThrowDc: z.number().optional()
        .describe('Legacy: 5e save DC. Lyrian path: the GM-declared Potency (default 11 + caster Focus)'),
    halfDamageOnSave: z.boolean().optional(),
    // P7.6 — Lyrian stunt knobs.
    situationalModifiers: z.number().optional()
        .describe('GM-granted flat modifiers on the Lyrian skill check (Lyrian path; replaces advantage/disadvantage)'),
    seed: z.string().optional().describe('Deterministic RNG seed for reproducible stunts'),
    ...LyrianStuntCostSchema.shape
}).superRefine((args, ctx) => {
    const hasDamageFields = Boolean(args.successDamage || args.failureDamage);
    if (args.effectType === 'damage' && !hasDamageFields) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['successDamage'],
            message: 'A damage stunt requires successDamage or failureDamage dice'
        });
    }
    if (args.effectType === 'none' && hasDamageFields) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['effectType'],
            message: 'A non-damaging stunt must omit damage fields'
        });
    }
    if (args.successDamage && (!args.targetIds || args.targetIds.length === 0)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['targetIds'],
            message: 'targetIds is required when successDamage is supplied so damage can be committed to state'
        });
    }
});

const ApplyEffectSchema = z.object({
    action: z.literal('apply_effect'),
    targetId: z.string().describe('ID of the character/npc the effect is applied to'),
    targetType: z.enum(['character', 'npc']),
    name: z.string().describe('Effect name shown on the sheet, e.g. "Blessing of the Forge"'),
    description: z.string().optional().describe('Human-readable flavor text. NOTE: per-mechanic detail goes in mechanics[], not here'),
    category: z.enum(['boon', 'curse', 'neutral', 'transformative']),
    powerLevel: z.number().int().min(1).max(5).default(1).describe('1=minor (+1, hours) .. 5=reality-warping (permanent)'),
    sourceType: z.enum(['divine', 'arcane', 'natural', 'cursed', 'psionic', 'unknown']).default('unknown'),
    sourceEntityName: z.string().optional(),
    mechanics: z.array(z.object({
        type: MechanicTypeSchema.describe('What the mechanic does (closed set). Use custom_trigger for narrative-only effects'),
        value: z.union([z.string(), z.number()]).describe('Number for bonuses (e.g. 2, -10); string for typed effects (e.g. "fire" for damage_resistance)'),
        condition: z.string().optional().describe('When it applies, e.g. "against undead", "attack_rolls"')
    })).describe('One or more mechanical riders. REQUIRED — each needs {type, value}. type is a closed enum; freeform strings are rejected'),
    durationType: z.enum(['rounds', 'minutes', 'hours', 'days', 'permanent', 'until_removed']),
    durationValue: z.number().int().optional().describe('Magnitude for timed durations; ignored for permanent/until_removed'),
    triggers: z.array(z.object({
        event: TriggerEventEnum,
        condition: z.string().optional()
    })).optional().describe('When mechanics fire. Defaults to always_active if omitted')
});

const GetEffectsSchema = z.object({
    action: z.literal('get_effects'),
    targetId: z.string(),
    targetType: z.enum(['character', 'npc']),
    category: z.enum(['boon', 'curse', 'neutral', 'transformative']).optional(),
    sourceType: z.enum(['divine', 'arcane', 'natural', 'cursed', 'psionic', 'unknown']).optional(),
    includeInactive: z.boolean().optional().default(false)
});

const RemoveEffectSchema = z.object({
    action: z.literal('remove_effect'),
    effectId: z.number().int().optional(),
    targetId: z.string().optional(),
    targetType: z.enum(['character', 'npc']).optional(),
    effectName: z.string().optional()
});

const ProcessTriggersSchema = z.object({
    action: z.literal('process_triggers'),
    targetId: z.string(),
    targetType: z.enum(['character', 'npc']),
    event: TriggerEventEnum,
    context: z.record(z.string(), z.any()).optional()
});

const AdvanceDurationsSchema = z.object({
    action: z.literal('advance_durations'),
    targetId: z.string(),
    targetType: z.enum(['character', 'npc']),
    rounds: z.number().int().min(1).default(1)
});

const SynthesizeSchema = z.object({
    action: z.literal('synthesize'),
    casterId: z.string(),
    casterType: z.enum(['character', 'npc']).default('character'),
    narrativeIntent: z.string(),
    proposedName: z.string().optional(),
    estimatedLevel: z.number().int().min(1).max(9),
    school: SchoolEnum,
    effectType: z.enum(['damage', 'healing', 'status', 'utility', 'control', 'summoning']),
    effectDice: z.string().optional(),
    damageType: DamageTypeEnum.optional(),
    condition: z.string().optional(),
    targetingType: z.enum(['self', 'single', 'multiple', 'area', 'line', 'cone']),
    targetingRange: z.number().int().min(0),
    areaSize: z.number().int().optional(),
    maxTargets: z.number().int().optional(),
    savingThrowAbility: z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha']).optional(),
    savingThrowEffect: z.enum(['negates', 'half_damage', 'partial']).optional(),
    verbal: z.boolean().default(true),
    somatic: z.boolean().default(true),
    materialValue: z.number().int().optional(),
    concentration: z.boolean().default(false),
    duration: z.string().default('instantaneous'),
    encounterId: z.string().optional(),
    circumstanceModifiers: z.array(z.string()).optional()
});

const GetSpellbookSchema = z.object({
    action: z.literal('get_spellbook'),
    characterId: z.string(),
    school: SchoolEnum.optional()
});

// ═══════════════════════════════════════════════════════════════════════════
// ACTION HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

type StuntArgs = z.infer<typeof StuntSchema>;
type ActorRow = ReturnType<CharacterRepository['findById']>;

/** P7.6 — Lyrian sheet detection: main/sub stats, invested skills, or expertises. */
function isLyrianStuntActor(actor: ActorRow): boolean {
    if (!actor) return false;
    const record = actor as unknown as Record<string, unknown>;
    return record.mainStats !== undefined
        || record.subStats !== undefined
        || Object.keys((record.skills as Record<string, number>) ?? {}).length > 0
        || ((record.expertises as unknown[]) ?? []).length > 0;
}

/** P7.6 — a skill outside the 5e list that the Lyrian taxonomy accepts (P3.3). */
function isLyrianOnlyStuntSkill(skill: string): boolean {
    return !FIVEE_STUNT_SKILLS.has(skill) && LyrianStuntSkillSchema.safeParse(skill).success;
}

async function handleStunt(args: StuntArgs): Promise<object> {
    const { db, charRepo } = ensureDb();
    const seed = args.seed ?? `stunt-${args.encounterId || 'free'}-${args.actorId}-${Date.now()}`;
    const rng = seedrandom(seed);

    // Validate every damage target before rolling or mutating any target. This
    // keeps a multi-target stunt atomic and prevents a successful response from
    // claiming damage that was never committed.
    const damageTargets = args.successDamage && args.targetIds
        ? args.targetIds.map((targetId) => charRepo.findById(targetId))
        : [];
    if (args.successDamage) {
        const missingTargetIds = (args.targetIds ?? []).filter((_, index) => !damageTargets[index]);
        if (missingTargetIds.length > 0) {
            throw new Error(`Damage target(s) not found: ${missingTargetIds.join(', ')}`);
        }
    }

    // P7.6 — resolve the actor once; the Lyrian path needs the full sheet
    // (skills, expertises, sub stats, mana, injuries).
    let actor: ActorRow = null;
    try {
        actor = charRepo.findById(args.actorId) ?? null;
    } catch { /* use defaults */ }

    // P7.6 routing: Lyrian stunting when the actor carries a Lyrian sheet or
    // the declared skill is a Lyrian skill. Legacy 5e actors with 5e skills
    // keep this path (kept at P12.4: actors without Lyrian sheets).
    if (isLyrianStuntActor(actor) || isLyrianOnlyStuntSkill(args.skill)) {
        return resolveLyrianStunt(args, rng, actor, damageTargets);
    }

    let skillModifier = 0;
    let actorName = 'Actor';
    if (actor?.stats) {
        actorName = actor.name;
        skillModifier = getSkillModifier(actor.stats as Record<string, number>, args.skill as SkillName);
    }

    const d20Result = rollD20(args.advantage, args.disadvantage, rng);
    const total = d20Result.roll + skillModifier;
    const isNat20 = d20Result.roll === 20;
    const isNat1 = d20Result.roll === 1;
    const beatDC = total >= args.dc;
    const criticalSuccess = isNat20 || (beatDC && total >= args.dc + 10);
    const criticalFailure = isNat1 || (!beatDC && total <= args.dc - 10);
    const success = isNat20 || (beatDC && !isNat1);

    const result: Record<string, unknown> = {
        success,
        resolution: success ? 'success' : 'failure',
        actionType: 'stunt',
        narrativeIntent: args.narrativeIntent,
        roll: d20Result.roll,
        rolls: d20Result.rolls,
        modifier: skillModifier,
        total,
        dc: args.dc,
        criticalSuccess,
        criticalFailure,
        skill: args.skill,
        actor: actorName,
        effectType: args.effectType ?? (args.successDamage || args.failureDamage ? 'damage' : 'none')
    };

    if (success && args.successDamage) {
        const damageRoll = rollDice(args.successDamage, rng);
        result.damage = criticalSuccess ? damageRoll.total * 2 : damageRoll.total;
        result.damageType = args.damageType || 'bludgeoning';

        if (args.targetIds) {
            const targets: Array<{
                id: string;
                damage: number;
                saved: boolean;
                condition?: string;
                applied: boolean;
                hpBefore?: number;
                hpAfter?: number;
            }> = [];
            for (let i = 0; i < args.targetIds.length; i++) {
                let targetDamage = result.damage as number;
                let saved = false;

                if (args.savingThrowAbility && args.savingThrowDc) {
                    const saveRoll = Math.floor(rng() * 20) + 1;
                    saved = saveRoll >= args.savingThrowDc;
                    if (saved && args.halfDamageOnSave) targetDamage = Math.floor(targetDamage / 2);
                    else if (saved) targetDamage = 0;
                }

                const target = damageTargets[i];
                const hpBefore = target?.hp;
                const hpAfter = target ? Math.max(0, target.hp - targetDamage) : undefined;

                targets.push({
                    id: args.targetIds[i],
                    damage: targetDamage,
                    saved,
                    condition: !saved && args.applyCondition ? args.applyCondition : undefined,
                    applied: Boolean(target),
                    hpBefore,
                    hpAfter
                });
            }
            const commitDamage = db.transaction(() => {
                for (const target of targets) {
                    if (target.hpBefore !== undefined && target.hpAfter !== undefined && target.hpAfter !== target.hpBefore) {
                        charRepo.update(target.id, { hp: target.hpAfter } as any);
                    }
                }
            });
            commitDamage();
            result.targets = targets;
        }
    } else if (!success && criticalFailure && args.failureDamage) {
        const selfDamage = rollDice(args.failureDamage, rng);
        result.selfDamage = selfDamage.total;
    }

    return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// P7.6 — LYRIAN STUNTS (Stunting & Custom Effects, rulebook L944-962)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Lyrian stunt resolution. Routes here when the actor carries a Lyrian sheet
 * or the declared skill is a Lyrian skill:
 *
 * - Skill check: resolveSkillCheck (P5.1) — d20 + affiliated SubStat + skill
 *   points + highest expertise vs the DC ("meets or exceeds"). Astra
 *   auto-fails and starvation penalties hydrate from the sheet.
 * - Saves: resolveLyrianSave (P7.3) — 2d10 + Toughness vs Potency; the
 *   declared savingThrowDc is the GM-declared potency, default 11 + Focus.
 * - Damage: Lyrian hierarchical types (P2.1) with immunity > resistance >
 *   vulnerability matching (matchesDamageType; true damage only stops at
 *   'true').
 * - Conditions: Lyrian catalog ids (P6.8) applied via applyLyrianCondition
 *   and mirrored onto each unsaved target's sheet.
 * - GM-demanded costs (L958-960): rpCost / manaCost / consumesSecretArt /
 *   consumesEncounterStartOrConclusion / inflictsInjury — validated BEFORE
 *   any roll and deducted inside the same unit of work (all-or-nothing).
 */
async function resolveLyrianStunt(
    args: StuntArgs,
    rng: seedrandom.PRNG,
    actor: ActorRow,
    damageTargets: Array<ActorRow>
): Promise<object> {
    const { db, charRepo } = ensureDb();

    // 1. Lyrian skill taxonomy (P3.3).
    const skillParse = LyrianSkillIdSchema.safeParse(args.skill);
    if (!skillParse.success) {
        throw new Error(
            `Lyrian stunt: skill "${args.skill}" is not a Lyrian skill — use the v0.13.3 ` +
            `taxonomy (main, artisan, or gathering skills); 5e-only skills stay on the legacy path`
        );
    }
    const skill = skillParse.data;

    const actorRecord = (actor ?? {}) as Record<string, any>;
    const actorName = actor?.name ?? 'Actor';
    const mainStats = actorRecord.mainStats ?? { power: 0, focus: 0, agility: 0, toughness: 0 };
    const actorFocus: number = mainStats.focus ?? 0;

    // 2. Encounter participant for encounter-scoped costs (P6.3: AP/RP live
    //    in combat state, not on the sheet).
    const needsEncounter = args.rpCost !== undefined
        || args.consumesSecretArt
        || args.consumesEncounterStartOrConclusion !== undefined;
    let encounterState: any = null;
    let participant: any = null;
    if (args.encounterId && needsEncounter) {
        const encounterRepo = new EncounterRepository(db);
        encounterState = encounterRepo.loadState(args.encounterId);
        if (!encounterState) throw new Error(`Encounter not found: ${args.encounterId}`);
        participant = encounterState.participants.find((p: any) => p.id === args.actorId) ?? null;
        if (!participant) {
            throw new Error(`Actor ${args.actorId} is not a participant in encounter ${args.encounterId}`);
        }
    }

    // 3. Validate every cost BEFORE rolling — a rejected stunt mutates
    //    nothing (unit-of-work all-or-nothing).
    let rpPool: number | undefined;
    let rpSource = '';
    if (args.rpCost !== undefined) {
        if (participant) {
            rpPool = (participant.rp ?? 0) as number;
            rpSource = 'encounter-participant';
        } else {
            // shortcut: no encounter means no RP pool exists (RP is only
            // gained at combat start, P6.3) — charge against the derived max
            // RP, reported but not persisted (sheets own no RP column, P7.5).
            rpPool = computeLyrianDerivedStats({
                power: mainStats.power ?? 0,
                focus: actorFocus,
                agility: mainStats.agility ?? 0,
                toughness: mainStats.toughness ?? 0,
                unitTier: actorRecord.unitTier ?? 'pc'
            }).maxRp;
            rpSource = 'derived-maxRp';
        }
        if (args.rpCost > rpPool) {
            throw new Error(`Stunt RP cost ${args.rpCost} exceeds the actor's RP pool (${rpPool}, ${rpSource})`);
        }
    }

    const actorMana: number = actorRecord.mana ?? 0;
    if (args.manaCost !== undefined && args.manaCost > actorMana) {
        throw new Error(`Stunt mana cost ${args.manaCost} exceeds the actor's mana (${actorMana})`);
    }

    if (args.consumesSecretArt && participant?.usedSecretArtThisEncounter) {
        throw new Error(`${actorName} already used their one Secret Art this encounter`);
    }

    if (args.consumesEncounterStartOrConclusion && participant) {
        const phase = args.consumesEncounterStartOrConclusion;
        const phaseFlag = phase === 'encounter_start' ? 'usedEncounterStartAction' : 'usedEncounterConclusionAction';
        if (participant[phaseFlag]) {
            throw new Error(
                `${actorName} already consumed their ${phase === 'encounter_start' ? 'Encounter Start' : 'Encounter Conclusion'} action this encounter`
            );
        }
    }

    if (args.inflictsInjury && !actor) {
        throw new Error('inflictsInjury requires a persisted actor character (injuries live on the sheet)');
    }

    // Condition (P6.8 catalog): engine-validated up front — unknown ids and
    // parameterized conditions without X throw here, before any roll.
    let conditionValidation: ReturnType<typeof applyLyrianCondition> | null = null;
    if (args.applyCondition) {
        const conditionId = args.applyCondition.trim().toLowerCase();
        if (!(LYRIAN_CONDITION_IDS as readonly string[]).includes(conditionId)) {
            throw new Error(
                `Lyrian stunt condition "${args.applyCondition}" is not a Lyrian condition id ` +
                `(P6.8 catalog: ${LYRIAN_CONDITION_IDS.join(', ')})`
            );
        }
        conditionValidation = applyLyrianCondition([], {
            id: conditionId as LyrianConditionId,
            value: args.applyConditionValue,
            sourceId: args.actorId,
            applierFocus: actorFocus,
            roundsRemaining: args.applyConditionRounds
        });
    }

    // 4. Lyrian skill check (P5.1).
    const check = resolveSkillCheck({
        skill,
        skillPoints: (actorRecord.skills as Record<string, number> | undefined)?.[skill] ?? 0,
        subStats: actorRecord.subStats ?? {},
        expertises: actorRecord.expertises ?? [],
        dc: args.dc,
        situationalModifiers: args.situationalModifiers ?? 0,
        starvationLevel: actorRecord.starvationLevel ?? 0,
        astraCorruptionLevel: actorRecord.astraCorruptionLevel ?? 0,
        rollD20: () => Math.floor(rng() * 20) + 1
    });

    const success = check.success;
    const criticalSuccess = check.critSuccess;
    const criticalFailure = check.critFail;

    const result: Record<string, unknown> = {
        success,
        resolution: success ? 'success' : 'failure',
        actionType: 'stunt',
        ruleset: 'lyrian',
        narrativeIntent: args.narrativeIntent,
        roll: check.roll,
        rolls: [check.roll],
        modifier: check.subStatBonus + check.skillPoints
            + (check.appliedExpertise?.bonus ?? 0) + check.modifiers,
        total: check.total,
        dc: args.dc,
        criticalSuccess,
        criticalFailure,
        skill,
        actor: actorName,
        effectType: args.effectType ?? (args.successDamage || args.failureDamage ? 'damage' : 'none'),
        skillCheck: check
    };
    if (args.advantage || args.disadvantage) {
        result.ignoredAdvantageDisadvantage = {
            advantage: args.advantage ?? false,
            disadvantage: args.disadvantage ?? false,
            note: 'Lyrian skill checks have no advantage/disadvantage — use situationalModifiers'
        };
    }

    // 5. GM-demanded injury (L960: injuries are a stunt resource).
    let injury: { roll: number; id: string; type: string; name: string; effect: string } | undefined;
    if (args.inflictsInjury) {
        const face = Math.floor(rng() * 10) + 1;
        const entry = rollLyrianInjury(face);
        injury = { roll: face, id: randomUUID(), type: entry.type, name: entry.name, effect: entry.effect };
    }

    // 6. Damage, saves, and per-target resolution.
    const targets: Array<Record<string, unknown>> = [];
    const targetPatches = new Map<string, Record<string, unknown>>();
    const appliedCondition = conditionValidation?.conditions[0];
    const conditionReport = appliedCondition
        ? {
            id: appliedCondition.id,
            name: LYRIAN_CONDITION_CATALOG[appliedCondition.id]?.name,
            value: appliedCondition.value,
            duration: args.applyConditionRounds,
            source: args.actorId
        }
        : null;

    if (success && (args.successDamage || conditionReport)) {
        let baseDamage = 0;
        if (args.successDamage) {
            const damageRoll = rollDice(args.successDamage, rng);
            baseDamage = criticalSuccess ? damageRoll.total * 2 : damageRoll.total;
            result.damage = baseDamage;
            result.damageType = args.damageType ?? 'physical';
        }
        const damageType: string = args.damageType ?? 'physical';

        for (let i = 0; i < (args.targetIds?.length ?? 0); i++) {
            const targetId = args.targetIds![i];
            const target = damageTargets[i] ?? charRepo.findById(targetId);
            const targetRecord = (target ?? {}) as Record<string, any>;

            // Save (P7.3): 2d10 + Toughness vs Potency. The declared
            // savingThrowDc is the GM potency; the default is 11 + Focus.
            let save: ReturnType<typeof resolveLyrianSave> | undefined;
            let saved = false;
            if (args.savingThrowDc !== undefined
                || args.savingThrowAbility !== undefined
                || args.halfDamageOnSave !== undefined) {
                save = resolveLyrianSave({
                    casterFocus: actorFocus,
                    potencyBonus: args.savingThrowDc !== undefined
                        ? args.savingThrowDc - 11 - actorFocus
                        : undefined,
                    targetToughness: targetRecord.mainStats?.toughness ?? 0,
                    effectOnSuccess: args.halfDamageOnSave ? 'half' : 'none',
                    rollD10: () => Math.floor(rng() * 10) + 1
                });
                saved = save.succeeded;
            }

            // Damage scaling: save effect first, then the Lyrian resistance
            // hierarchy (immunity > resistance > vulnerability; true damage
            // only stops at 'true').
            let targetDamage = args.successDamage ? baseDamage : 0;
            const damageModifiers: Array<{ kind: string; detail: string }> = [];
            if (saved && save) {
                if (save.effect === 'half') targetDamage = Math.floor(targetDamage / 2);
                else if (save.effect === 'none') targetDamage = 0;
            }
            if (args.successDamage && target && targetDamage > 0) {
                const immunities = (targetRecord.immunities as string[] | undefined) ?? [];
                const resistances = (targetRecord.resistances as string[] | undefined) ?? [];
                const vulnerabilities = (targetRecord.vulnerabilities as string[] | undefined) ?? [];
                if (immunities.some((modifier) => matchesDamageType(damageType, modifier))) {
                    damageModifiers.push({ kind: 'immunity', detail: damageType });
                    targetDamage = 0;
                } else if (resistances.some((modifier) => matchesDamageType(damageType, modifier))) {
                    damageModifiers.push({ kind: 'resistance', detail: damageType });
                    targetDamage = Math.floor(targetDamage / 2);
                } else if (vulnerabilities.some((modifier) => matchesDamageType(damageType, modifier))) {
                    damageModifiers.push({ kind: 'vulnerability', detail: damageType });
                    targetDamage *= 2;
                }
            }

            // The condition lands on unsaved targets (legacy rule).
            const condition = !saved && conditionReport ? conditionReport : undefined;

            const hpBefore = target?.hp;
            const hpAfter = target && targetDamage > 0
                ? Math.max(0, (hpBefore ?? 0) - targetDamage)
                : hpBefore;

            const entry: Record<string, unknown> = {
                id: targetId,
                name: target?.name,
                damage: targetDamage,
                saved,
                applied: Boolean(target),
                hpBefore,
                hpAfter
            };
            if (args.successDamage) {
                entry.baseDamage = baseDamage;
                entry.damageType = damageType;
                if (damageModifiers.length > 0) entry.damageModifiers = damageModifiers;
            }
            if (save) entry.save = save;
            if (condition) entry.condition = condition;
            targets.push(entry);

            // Sheet patches — one update per target inside the commit.
            if (target) {
                const patch: Record<string, unknown> = {};
                if (hpAfter !== hpBefore) patch.hp = hpAfter;
                if (condition) {
                    const mirror: Record<string, unknown> = { name: condition.id, source: args.actorId };
                    if (args.applyConditionRounds !== undefined) mirror.duration = args.applyConditionRounds;
                    patch.conditions = [...((targetRecord.conditions as unknown[]) ?? []), mirror];
                }
                if (Object.keys(patch).length > 0) targetPatches.set(targetId, patch);
            }
        }
    } else if (!success && criticalFailure && args.failureDamage) {
        const selfDamage = rollDice(args.failureDamage, rng);
        result.selfDamage = selfDamage.total;
    }

    if (targets.length > 0) result.targets = targets;

    // 7. Commit EVERYTHING in one transaction (unit of work): target HP +
    //    condition mirrors, actor mana + injury, encounter participant RP +
    //    Secret Art / encounter-phase allowances.
    const commit = db.transaction(() => {
        for (const [targetId, patch] of targetPatches) {
            charRepo.update(targetId, patch as any);
        }
        const actorPatch: Record<string, unknown> = {};
        if (args.manaCost !== undefined) actorPatch.mana = actorMana - args.manaCost;
        if (injury) {
            actorPatch.injuries = [
                ...((actorRecord.injuries as unknown[]) ?? []),
                { id: injury.id, type: injury.type, name: injury.name, effect: injury.effect }
            ];
        }
        if (Object.keys(actorPatch).length > 0) charRepo.update(args.actorId, actorPatch as any);
        if (participant && encounterState) {
            if (args.rpCost !== undefined) participant.rp = (participant.rp ?? 0) - args.rpCost;
            if (args.consumesSecretArt) participant.usedSecretArtThisEncounter = true;
            if (args.consumesEncounterStartOrConclusion === 'encounter_start') participant.usedEncounterStartAction = true;
            if (args.consumesEncounterStartOrConclusion === 'encounter_conclusion') participant.usedEncounterConclusionAction = true;
            new EncounterRepository(db).saveState(args.encounterId!, encounterState);
        }
    });
    commit();

    // 8. Cost report.
    const costs: Record<string, unknown> = {};
    if (args.rpCost !== undefined) {
        costs.rp = {
            spent: args.rpCost,
            remaining: (rpPool ?? 0) - args.rpCost,
            source: rpSource,
            persisted: Boolean(participant)
        };
    }
    if (args.manaCost !== undefined) {
        costs.mana = { spent: args.manaCost, remaining: actorMana - args.manaCost };
    }
    if (args.consumesSecretArt) {
        costs.secretArt = { consumed: true, encounterTracked: Boolean(participant) };
    }
    if (args.consumesEncounterStartOrConclusion) {
        costs.encounterPhaseAction = {
            consumed: args.consumesEncounterStartOrConclusion,
            encounterTracked: Boolean(participant)
        };
    }
    if (injury) costs.injury = injury;
    if (Object.keys(costs).length > 0) result.costs = costs;

    return result;
}

async function handleApplyEffect(args: z.infer<typeof ApplyEffectSchema>): Promise<object> {
    const { effectsRepo } = ensureDb();

    const effect = effectsRepo.apply({
        target_id: args.targetId,
        target_type: args.targetType,
        name: args.name,
        description: args.description || `${args.category} effect: ${args.name}`,
        category: args.category,
        power_level: args.powerLevel,
        source: { type: args.sourceType, entity_name: args.sourceEntityName },
        mechanics: args.mechanics as any,
        duration: { type: args.durationType as any, value: args.durationValue },
        triggers: args.triggers?.map(t => ({ event: t.event as any, condition: t.condition })) || [],
        removal_conditions: [{ type: 'duration_expires' as const }],
        stackable: false,
        max_stacks: 1
    });

    return {
        success: true,
        actionType: 'apply_effect',
        effect,
        message: `Effect "${args.name}" applied to ${args.targetId}`
    };
}

async function handleGetEffects(args: z.infer<typeof GetEffectsSchema>): Promise<object> {
    const { effectsRepo } = ensureDb();

    const effects = effectsRepo.getEffectsOnTarget(
        args.targetId,
        args.targetType as ActorType,
        {
            category: args.category,
            source_type: args.sourceType,
            is_active: args.includeInactive ? undefined : true
        }
    );

    return {
        success: true,
        actionType: 'get_effects',
        targetId: args.targetId,
        count: effects.length,
        boons: effects.filter(e => e.category === 'boon'),
        curses: effects.filter(e => e.category === 'curse'),
        other: effects.filter(e => e.category !== 'boon' && e.category !== 'curse'),
        effects
    };
}

async function handleRemoveEffect(args: z.infer<typeof RemoveEffectSchema>): Promise<object> {
    if (args.effectId === undefined && !(args.targetId && args.targetType && args.effectName)) {
        return { error: true, message: 'Must provide either effectId or (targetId, targetType, effectName)' };
    }

    const { effectsRepo } = ensureDb();
    let removed = false;
    let effectName = '';

    if (args.effectId !== undefined) {
        const effect = effectsRepo.findById(args.effectId);
        effectName = effect?.name || `ID ${args.effectId}`;
        removed = effectsRepo.remove(args.effectId);
    } else if (args.targetId && args.targetType && args.effectName) {
        effectName = args.effectName;
        removed = effectsRepo.removeByName(args.targetId, args.targetType as ActorType, args.effectName);
    }

    return {
        success: removed,
        actionType: 'remove_effect',
        effectName,
        message: removed ? `Effect "${effectName}" removed` : `Effect "${effectName}" not found`
    };
}

async function handleProcessTriggers(args: z.infer<typeof ProcessTriggersSchema>): Promise<object> {
    const { effectsRepo } = ensureDb();

    const triggeredEffects = effectsRepo.getEffectsByTrigger(
        args.targetId,
        args.targetType as ActorType,
        args.event as TriggerEvent
    );

    return {
        success: true,
        actionType: 'process_triggers',
        event: args.event,
        targetId: args.targetId,
        triggeredCount: triggeredEffects.length,
        effects: triggeredEffects.map(e => ({
            name: e.name,
            mechanics: e.mechanics
        }))
    };
}

async function handleAdvanceDurations(args: z.infer<typeof AdvanceDurationsSchema>): Promise<object> {
    const { effectsRepo } = ensureDb();

    const { advanced, expired } = effectsRepo.advanceRounds(
        args.targetId,
        args.targetType as ActorType,
        args.rounds
    );

    const cleanedUp = effectsRepo.cleanupExpired();

    return {
        success: true,
        actionType: 'advance_durations',
        rounds: args.rounds,
        expiredCount: expired.length,
        expiredEffects: expired.map(e => e.name),
        remainingCount: advanced.length,
        remainingEffects: advanced.map(e => ({
            name: e.name,
            roundsRemaining: e.rounds_remaining
        })),
        cleanedUp
    };
}

async function handleSynthesize(args: z.infer<typeof SynthesizeSchema>): Promise<object> {
    const { db, charRepo } = ensureDb();
    const seed = `synthesis-${args.casterId}-${Date.now()}`;
    const rng = seedrandom(seed);

    let spellcastingModifier = 0;
    let casterName = 'Caster';
    let knownSpells: string[] = [];

    try {
        const caster = charRepo.findById(args.casterId);
        if (caster) {
            casterName = caster.name;
            knownSpells = caster.knownSpells || [];
            const stats = caster.stats as Record<string, number>;
            const intScore = stats.int ?? stats.intelligence ?? 10;
            spellcastingModifier = getAbilityModifier(intScore);
            const profBonus = Math.floor((caster.level || 1) / 4) + 2;
            spellcastingModifier += profBonus;
        }
    } catch { /* use defaults */ }

    // Calculate DC
    let dc = 10 + (args.estimatedLevel * 2);
    const dcBreakdown: Record<string, number> = {
        base: 10,
        spellLevel: args.estimatedLevel * 2
    };

    if (args.encounterId) {
        dc += 2;
        dcBreakdown.inCombat = 2;
    }

    const hasRelatedSpell = knownSpells.some(spell =>
        spell.toLowerCase().includes(args.school) ||
        spell.toLowerCase().includes(args.effectType)
    );

    if (!hasRelatedSpell) {
        dc += 3;
        dcBreakdown.novelEffect = 3;
    } else {
        dc -= 2;
        dcBreakdown.relatedSpell = -2;
    }

    if (args.materialValue) {
        const reduction = Math.min(5, Math.floor(args.materialValue / 100));
        dc -= reduction;
        dcBreakdown.materialReduction = -reduction;
    }

    if (args.circumstanceModifiers) {
        for (const modifier of args.circumstanceModifiers) {
            const lowerMod = modifier.toLowerCase();
            if (lowerMod.includes('ley line') || lowerMod.includes('magical nexus')) {
                dc -= 3;
                dcBreakdown.leyLine = -3;
            }
            if (lowerMod.includes('blood moon') || lowerMod.includes('eclipse')) {
                dc -= 2;
                dcBreakdown.celestialEvent = -2;
            }
            if (lowerMod.includes('desperation') || lowerMod.includes('urgency')) {
                dc += 2;
                dcBreakdown.desperation = 2;
            }
        }
    }

    const d20Roll = Math.floor(rng() * 20) + 1;
    const total = d20Roll + spellcastingModifier;
    const isNat20 = d20Roll === 20;
    const isNat1 = d20Roll === 1;
    const margin = total - dc;

    let outcome: string;
    if (isNat20 || margin >= 10) outcome = 'mastery';
    else if (total >= dc) outcome = 'success';
    else if (margin >= -5) outcome = 'fizzle';
    else if (isNat1 || margin <= -10) outcome = 'catastrophic';
    else outcome = 'backfire';

    const spellName = args.proposedName || `${casterName}'s ${args.school} ${args.effectType}`;
    const result: Record<string, unknown> = {
        success: outcome === 'mastery' || outcome === 'success',
        actionType: 'synthesize',
        outcome,
        roll: d20Roll,
        modifier: spellcastingModifier,
        total,
        dc,
        dcBreakdown,
        spellName,
        spellMastered: outcome === 'mastery',
        spellSlotConsumed: outcome !== 'mastery'
    };

    if (outcome === 'mastery' || outcome === 'success') {
        if (args.effectDice) {
            const effectRoll = rollDice(args.effectDice, rng);
            if (args.effectType === 'damage') result.damage = effectRoll.total;
            else if (args.effectType === 'healing') result.healing = effectRoll.total;
        }

        if (outcome === 'mastery') {
            // Save to spellbook
            try {
                const stmt = db.prepare(`
                    INSERT INTO synthesized_spells (
                        character_id, name, level, school, effect_type, effect_dice, damage_type,
                        targeting_type, targeting_range, targeting_area_size, targeting_max_targets,
                        saving_throw_ability, saving_throw_effect,
                        components_verbal, components_somatic, components_material,
                        concentration, duration, synthesis_dc, created_at, mastered_at, times_cast
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `);
                stmt.run(
                    args.casterId, spellName, args.estimatedLevel, args.school, args.effectType,
                    args.effectDice || null, args.damageType || null,
                    args.targetingType, args.targetingRange, args.areaSize || null, args.maxTargets || null,
                    args.savingThrowAbility || null, args.savingThrowEffect || null,
                    args.verbal ? 1 : 0, args.somatic ? 1 : 0, args.materialValue ? `{"value": ${args.materialValue}}` : null,
                    args.concentration ? 1 : 0, args.duration, dc,
                    new Date().toISOString(), new Date().toISOString(), 1
                );
                result.addedToSpellbook = true;
            } catch { result.addedToSpellbook = false; }
        }
    } else if (outcome === 'backfire') {
        const backfireDamage = rollDice(`${args.estimatedLevel}d6`, rng);
        result.backfireDamage = backfireDamage.total;
    } else if (outcome === 'catastrophic') {
        const surgeRoll = Math.floor(rng() * 20) + 1;
        const wildSurge = WILD_SURGE_TABLE.find(ws => ws.roll === surgeRoll) || WILD_SURGE_TABLE[0];
        result.wildSurge = wildSurge;
    }

    return result;
}

async function handleGetSpellbook(args: z.infer<typeof GetSpellbookSchema>): Promise<object> {
    const { db } = ensureDb();

    let query = 'SELECT * FROM synthesized_spells WHERE character_id = ?';
    const params: (string | number)[] = [args.characterId];

    if (args.school) {
        query += ' AND school = ?';
        params.push(args.school);
    }
    query += ' ORDER BY level, name';

    const stmt = db.prepare(query);
    const rows = stmt.all(...params) as any[];

    const byLevel: Record<number, any[]> = {};
    for (const row of rows) {
        if (!byLevel[row.level]) byLevel[row.level] = [];
        byLevel[row.level].push(row);
    }

    return {
        success: true,
        actionType: 'get_spellbook',
        characterId: args.characterId,
        count: rows.length,
        spellsByLevel: byLevel,
        spells: rows
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION ROUTER
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<ImprovisationAction, ActionDefinition> = {
    stunt: {
        schema: StuntSchema,
        handler: handleStunt,
        aliases: ['resolve_stunt', 'rule_of_cool', 'improvise'],
        description: 'Resolve an improvised action using Rule of Cool'
    },
    apply_effect: {
        schema: ApplyEffectSchema,
        handler: handleApplyEffect,
        aliases: ['add_effect', 'boon', 'curse'],
        description: 'Apply a custom effect (boon/curse). Required: targetId, targetType, name, category, durationType, and mechanics[] where each is {type (closed enum), value (number|string), condition?}'
    },
    get_effects: {
        schema: GetEffectsSchema,
        handler: handleGetEffects,
        aliases: ['list_effects', 'effects'],
        description: 'Get all effects on a target'
    },
    remove_effect: {
        schema: RemoveEffectSchema,
        handler: handleRemoveEffect,
        aliases: ['delete_effect', 'dispel'],
        description: 'Remove a custom effect'
    },
    process_triggers: {
        schema: ProcessTriggersSchema,
        handler: handleProcessTriggers,
        aliases: ['fire_triggers', 'triggers'],
        description: 'Process effect triggers for an event'
    },
    advance_durations: {
        schema: AdvanceDurationsSchema,
        handler: handleAdvanceDurations,
        aliases: ['tick_effects', 'advance'],
        description: 'Advance effect durations by rounds'
    },
    synthesize: {
        schema: SynthesizeSchema,
        handler: handleSynthesize,
        aliases: ['arcane_synthesis', 'create_spell'],
        description: 'Attempt to create a spell on the fly'
    },
    get_spellbook: {
        schema: GetSpellbookSchema,
        handler: handleGetSpellbook,
        aliases: ['synthesized_spells', 'spellbook'],
        description: 'Get synthesized spells for a character'
    }
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

// ═══════════════════════════════════════════════════════════════════════════
// TOOL DEFINITION & HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export const ImprovisationManageTool = {
    name: 'improvisation_manage',
    description: `Manage improvised actions, custom effects, and arcane synthesis.
Actions: stunt, apply_effect, get_effects, remove_effect, process_triggers, advance_durations, synthesize, get_spellbook
Aliases: rule_of_cool->stunt, boon/curse->apply_effect, dispel->remove_effect, arcane_synthesis->synthesize

STUNT (Rule of Cool):
- DC 5-30 based on difficulty
- Supports advantage/disadvantage
- Critical success doubles damage
- Critical failure can cause self-damage
- Use effectType: "none" (or omit it) for a non-damaging check; omit successDamage, failureDamage, and damageType, e.g. { action: "stunt", actorId: "char_1", skill: "perception", dc: 12, effectType: "none" }
- Use effectType: "damage" with successDamage/failureDamage when the stunt should cause harm
- If successDamage is supplied, targetIds is required and every target must exist; the committed HP changes are returned in targets[]

LYRIAN STUNTS (P7.6 — auto-routed when the actor carries a Lyrian sheet or the skill is a Lyrian skill):
- Skill check: resolveSkillCheck — d20 + affiliated SubStat + Skill points + highest Expertise vs DC ("meets or exceeds"); Astra stage 3+ auto-fails Perception, stage 4+ Reason-affiliated skills; starvation -1/SubStat
- Lyrian-only skills (riding, roguecraft, artifice, magic, ...) route here even for legacy actors; 5e-only skills (acrobatics, ...) error on the Lyrian path
- Saves: 2d10 + Toughness vs Potency (P7.3) — savingThrowDc is the GM-declared Potency, default 11 + caster Focus; halfDamageOnSave halves on a succeeded save
- Damage types: Lyrian hierarchical types (physical/slashing/.../true) with immunity > resistance > vulnerability matching; true damage only stops at 'true'
- Conditions: Lyrian catalog ids (bleeding, burning, toxic, ...) via applyCondition; applyConditionValue = X for parameterized conditions; applyConditionRounds = duration; mirrored onto the target sheet
- GM-demanded stunt costs (rulebook L958-960): rpCost, manaCost, consumesSecretArt, consumesEncounterStartOrConclusion ("encounter_start"|"encounter_conclusion"), inflictsInjury (1d10 injury table on the actor) — validated before rolling, deducted in the same unit of work
- seed for reproducible stunts; situationalModifiers for GM-granted flat modifiers (Lyrian checks have no advantage/disadvantage)

CUSTOM EFFECTS (apply_effect):
- Required: targetId, targetType, name, category, mechanics[], durationType
- mechanics[] = { type, value, condition? } — type is a CLOSED ENUM, value is a number (bonuses) or string (typed effects like "fire")
- type ∈ ${MechanicTypeSchema.options.join(', ')}
- Categories: boon, curse, neutral, transformative | Power levels 1-5 | Duration types: rounds, minutes, hours, days, permanent, until_removed
- Use custom_trigger (value 1) for narrative-only effects with no numeric rider
- Example: { action: "apply_effect", targetId: "char_1", targetType: "character", name: "Forge Blessing", category: "boon", powerLevel: 2, durationType: "until_removed", mechanics: [{ type: "attack_bonus", value: 2, condition: "melee" }, { type: "damage_resistance", value: "fire" }] }

ARCANE SYNTHESIS:
- DC = 10 + (spell level x 2) + modifiers
- Outcomes: mastery (learned!), success, fizzle, backfire, catastrophic
- Mastery permanently adds spell to spellbook`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        // Stunt params
        encounterId: z.string().optional(),
        actorId: z.string().optional(),
        actorType: z.enum(['character', 'npc']).optional(),
        targetIds: z.array(z.string()).optional(),
        targetTypes: z.array(z.enum(['character', 'npc'])).optional(),
        narrativeIntent: z.string().optional(),
        skill: z.string().optional(),
        dc: z.number().optional(),
        advantage: z.boolean().optional(),
        disadvantage: z.boolean().optional(),
        actionCost: z.string().optional(),
        effectType: z.string().optional().describe('stunt: none or damage; synthesize: damage, healing, status, utility, control, or summoning'),
        successDamage: z.string().optional(),
        failureDamage: z.string().optional(),
        damageType: z.string().optional(),
        applyCondition: z.string().optional(),
        applyConditionValue: z.number().optional(),
        applyConditionRounds: z.number().optional(),
        savingThrowAbility: z.string().optional(),
        savingThrowDc: z.number().optional(),
        halfDamageOnSave: z.boolean().optional(),
        // P7.6 — Lyrian stunt knobs + GM-demanded resource costs
        situationalModifiers: z.number().optional(),
        seed: z.string().optional(),
        rpCost: z.number().optional(),
        manaCost: z.number().optional(),
        consumesSecretArt: z.boolean().optional(),
        consumesEncounterStartOrConclusion: z.string().optional(),
        inflictsInjury: z.boolean().optional(),
        // Effect params
        targetId: z.string().optional(),
        targetType: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        category: z.string().optional(),
        powerLevel: z.number().optional(),
        sourceType: z.string().optional(),
        sourceEntityName: z.string().optional(),
        mechanics: z.array(z.any()).optional().describe('apply_effect: array of {type, value, condition?}. type is a closed enum (attack_bonus, damage_bonus, ac_bonus, saving_throw_bonus, skill_bonus, advantage_on, disadvantage_on, damage_resistance, damage_vulnerability, damage_immunity, damage_over_time, healing_over_time, extra_action, prevent_action, movement_modifier, sense_granted, sense_removed, speak_language, cannot_speak, custom_trigger). value is number for bonuses or string for typed effects'),
        durationType: z.string().optional(),
        durationValue: z.number().optional(),
        triggers: z.array(z.any()).optional().describe('apply_effect: array of {event, condition?}. event is a closed enum (always_active, start_of_turn, end_of_turn, on_attack, on_hit, on_miss, on_damage_taken, on_heal, on_rest, on_spell_cast, on_death)'),
        effectId: z.number().optional(),
        effectName: z.string().optional(),
        includeInactive: z.boolean().optional(),
        event: z.string().optional(),
        context: z.record(z.string(), z.any()).optional(),
        rounds: z.number().optional(),
        // Synthesis params
        casterId: z.string().optional(),
        casterType: z.string().optional(),
        proposedName: z.string().optional(),
        estimatedLevel: z.number().optional(),
        school: z.string().optional(),
        effectDice: z.string().optional(),
        condition: z.string().optional(),
        targetingType: z.string().optional(),
        targetingRange: z.number().optional(),
        areaSize: z.number().optional(),
        maxTargets: z.number().optional(),
        savingThrowEffect: z.string().optional(),
        verbal: z.boolean().optional(),
        somatic: z.boolean().optional(),
        materialValue: z.number().optional(),
        concentration: z.boolean().optional(),
        duration: z.string().optional(),
        circumstanceModifiers: z.array(z.string()).optional(),
        characterId: z.string().optional()
    })
};

export async function handleImprovisationManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);
    const parsed = JSON.parse(result.content[0].text);

    let output = '';

    if (parsed.error) {
        output = RichFormatter.header('Error', '');
        output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
        if (parsed.suggestions) {
            output += '\n**Did you mean:**\n';
            parsed.suggestions.forEach((s: { value: string; similarity: number }) => {
                output += `  - ${s.value} (${s.similarity}% match)\n`;
            });
        }
    } else {
        switch (parsed.actionType) {
            case 'stunt':
                output = RichFormatter.header('Improvised Stunt', '');
                output += RichFormatter.keyValue({
                    'Skill': parsed.skill?.toUpperCase(),
                    'Roll': `${parsed.roll}${parsed.rolls?.length > 1 ? ` (${parsed.rolls.join(', ')})` : ''} + ${parsed.modifier} = ${parsed.total}`,
                    'DC': parsed.dc,
                    'Result': parsed.criticalSuccess ? 'CRITICAL SUCCESS!' : parsed.criticalFailure ? 'CRITICAL FAILURE!' : parsed.success ? 'Success' : 'Failure'
                });
                // P7.6 — Lyrian stunt detail lines.
                if (parsed.ruleset === 'lyrian' && parsed.skillCheck) {
                    const sc = parsed.skillCheck;
                    output += `\nLyrian skill check: d20(${sc.roll}) + SubStat ${sc.subStatBonus} + Skill ${sc.skillPoints}`;
                    if (sc.appliedExpertise) output += ` + Expertise ${sc.appliedExpertise.bonus} (${sc.appliedExpertise.topic})`;
                    if (sc.modifiers) output += ` + ${sc.modifiers} situational`;
                    output += ` = ${sc.total} vs DC ${sc.dc} (margin ${sc.margin})`;
                    if (sc.autoFailedReason) output += ` — AUTO-FAIL: ${sc.autoFailedReason}`;
                    output += '\n';
                }
                if (parsed.damage) output += `\nDamage: ${parsed.damage} ${parsed.damageType}\n`;
                if (parsed.selfDamage) output += `\nBackfire damage: ${parsed.selfDamage}\n`;
                for (const t of (parsed.targets ?? []) as Array<Record<string, any>>) {
                    if (t.save) {
                        output += `  Save (${t.name ?? t.id}): 2d10[${t.save.dice.join(', ')}] + ${t.save.targetBonus} = ${t.save.saveTotal} vs Potency ${t.save.potency} — ${t.save.succeeded ? 'saved' : 'failed'}\n`;
                    }
                    if (t.damageModifiers?.length) {
                        output += `  ${t.name ?? t.id}: ${t.damageModifiers.map((m: { kind: string; detail: string }) => `${m.kind} (${m.detail})`).join(', ')} → ${t.damage} damage\n`;
                    }
                    if (t.condition) {
                        output += `  ${t.name ?? t.id}: ${t.condition.name}${t.condition.value > 1 ? `(${t.condition.value})` : ''}\n`;
                    }
                }
                if (parsed.costs) {
                    output += '\nStunt costs:\n';
                    if (parsed.costs.rp) output += `  RP: ${parsed.costs.rp.spent} spent, ${parsed.costs.rp.remaining} remaining (${parsed.costs.rp.source})\n`;
                    if (parsed.costs.mana) output += `  Mana: ${parsed.costs.mana.spent} spent, ${parsed.costs.mana.remaining} remaining\n`;
                    if (parsed.costs.secretArt) output += `  Secret Art consumed${parsed.costs.secretArt.encounterTracked ? '' : ' (not encounter-tracked)'}\n`;
                    if (parsed.costs.encounterPhaseAction) {
                        output += `  ${parsed.costs.encounterPhaseAction.consumed === 'encounter_start' ? 'Encounter Start' : 'Encounter Conclusion'} action consumed${parsed.costs.encounterPhaseAction.encounterTracked ? '' : ' (not encounter-tracked)'}\n`;
                    }
                    if (parsed.costs.injury) output += `  Injury: ${parsed.costs.injury.name} (1d10: ${parsed.costs.injury.roll}) — ${parsed.costs.injury.effect}\n`;
                }
                break;

            case 'apply_effect':
                output = RichFormatter.header('Effect Applied', '');
                output += RichFormatter.keyValue({
                    'Name': parsed.effect?.name,
                    'Category': parsed.effect?.category,
                    'Power Level': parsed.effect?.power_level
                });
                break;

            case 'get_effects':
                output = RichFormatter.header(`Effects on ${parsed.targetId}`, '');
                output += `Total: ${parsed.count}\n`;
                if (parsed.boons?.length) {
                    output += '\nBoons:\n';
                    parsed.boons.forEach((e: { name: string }) => output += `  - ${e.name}\n`);
                }
                if (parsed.curses?.length) {
                    output += '\nCurses:\n';
                    parsed.curses.forEach((e: { name: string }) => output += `  - ${e.name}\n`);
                }
                break;

            case 'remove_effect':
                output = RichFormatter.header('Effect Removal', '');
                output += parsed.success ? `Removed: ${parsed.effectName}\n` : `Not found: ${parsed.effectName}\n`;
                break;

            case 'process_triggers':
                output = RichFormatter.header(`Triggers: ${parsed.event}`, '');
                output += `${parsed.triggeredCount} effect(s) triggered\n`;
                if (parsed.effects?.length) {
                    parsed.effects.forEach((e: { name: string }) => output += `  - ${e.name}\n`);
                }
                break;

            case 'advance_durations':
                output = RichFormatter.header('Durations Advanced', '');
                output += `Advanced ${parsed.rounds} round(s)\n`;
                if (parsed.expiredEffects?.length) {
                    output += `\nExpired: ${parsed.expiredEffects.join(', ')}\n`;
                }
                break;

            case 'synthesize':
                output = RichFormatter.header('Arcane Synthesis', '');
                output += RichFormatter.keyValue({
                    'Spell': parsed.spellName,
                    'Roll': `${parsed.roll} + ${parsed.modifier} = ${parsed.total}`,
                    'DC': parsed.dc,
                    'Outcome': parsed.outcome.toUpperCase()
                });
                if (parsed.spellMastered) output += '\nSpell mastered and added to spellbook!\n';
                if (parsed.damage) output += `\nDamage: ${parsed.damage}\n`;
                if (parsed.healing) output += `\nHealing: ${parsed.healing}\n`;
                if (parsed.backfireDamage) output += `\nBackfire damage: ${parsed.backfireDamage}\n`;
                if (parsed.wildSurge) output += `\nWILD SURGE: ${parsed.wildSurge.name} - ${parsed.wildSurge.effect}\n`;
                break;

            case 'get_spellbook':
                output = RichFormatter.header('Synthesized Spellbook', '');
                output += `Total spells: ${parsed.count}\n`;
                if (parsed.spellsByLevel) {
                    for (const [level, spells] of Object.entries(parsed.spellsByLevel as Record<string, Array<{ name: string; school: string }>>)) {
                        output += `\nLevel ${level}:\n`;
                        spells.forEach((s: { name: string; school: string }) => output += `  - ${s.name} (${s.school})\n`);
                    }
                }
                break;

            default:
                output = RichFormatter.header('Improvisation', '');
                if (parsed.message) output += parsed.message + '\n';
        }
    }

    output += RichFormatter.embedJson(parsed, 'IMPROVISATION_MANAGE');

    return {
        content: [{
            type: 'text' as const,
            text: output
        }]
    };
}
