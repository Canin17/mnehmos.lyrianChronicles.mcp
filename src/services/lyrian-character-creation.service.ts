/**
 * Progressive Lyrian Chronicles v0.13.3 Character Creation Service.
 *
 * Ground truth: https://clio.angelssword.com/characterbuilder/index.html
 * and rulebook-0.13.3.md ("Character Creation").
 *
 * Designed specifically to solve two LLM failure modes:
 *   1. Rushing ahead / dumping a completed character in one turn — every step
 *      is gated by a persisted SQLite draft (`character_creation_drafts`),
 *      requires `step === draft.currentStep`, rejects cross-step fields,
 *      requires a `playerChoice` summary for every mutation, keeps multi-pick
 *      steps open until `confirmStep: true`, and requires explicit
 *      `playerConfirmedSheet: true` on `creation_commit` at Step 7 (Review).
 *   2. Misunderstanding Lyrian Chronicles rules — every step returns a
 *      focused `stepGuide` (what this step is, exact formulas/budgets, what to
 *      explain to the player) + ONLY the current step's options + a `pacing`
 *      directive telling the LLM to pause and wait for the player's reply.
 *
 * Canonical 7-step flow (10 granular sub-phases matching the official builder):
 *   1a. race           — Primary Race (Human, Demon, Chimera, Fae, Youkai)
 *   1b. race_detail    — Human Bonus (+1 Main & +1 Sub) | Demon House/Clan | Ancestry (+ Ryujin element)
 *   2a. main_stats     — Assign [5, 4, 4, 3] to Power, Focus, Agility, Toughness
 *   2b. sub_stats      — Assign [5, 4, 3, 2, 1] to Fitness, Cunning, Reason, Awareness, Presence
 *   2c. derived_review — Review Effective Stats + Derived Stats & Confirm Stats
 *   3.  breakthroughs  — Spend 300 creation-only breakthrough EXP (+ Human +100 shared pool)
 *   4.  classes        — Spend 1000 EXP (+ Human remainder, - Slow Starter) & 3 IP on classes/levels/interludes
 *   5.  skills         — Spend 10 starting skill points (+ class Step 2 grants); 1 pt = +1 skill or +2 expertise
 *   6.  equipment      — Spend 3000 Clim (+ Rich Parents +3000, + Job +300 each) watching Burden Limit
 *   7.  review         — Identity (Name, Background, Alignment, Gender) + Full Sheet Review -> creation_commit
 */

import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import {
    getLyrianCatalog,
    findLyrianPrimaryRace,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianAbility,
    findLyrianKeyAbility,
    findLyrianItem,
    normalizedLookup,
    searchLyrianCatalog,
} from '../content/lyrian-catalog.js';
import type {
    LyrianAncestry,
    LyrianBreakthrough,
    LyrianClass,
    LyrianPrimaryRace,
} from '../content/lyrian-catalog.schema.js';
import { computeLyrianDerivedStats, type LyrianDerivedStats } from '../engine/lyrian/derived-stats.js';
import { extractEquippedArmorLoadout } from '../engine/lyrian/armor.js';
import { halve } from '../engine/lyrian/rules-math.js';
import { validateSkillAllocation } from '../engine/lyrian/skill-caps.js';
import {
    computeLyrianBurdenSummary,
    isLyrianKit,
    isLyrianMaterial,
    normalizeLyrianStorageZone,
    resolveLyrianBurden,
    LYRIAN_MATERIAL_STACK_CAP,
    LYRIAN_PACK_RETRIEVE_AP_COST,
    type LyrianBurdenItem,
    type LyrianBurdenSummary,
    type LyrianStorageZone,
} from '../engine/lyrian/burden.js';
import {
    LYRIAN_MAIN_STAT_ARRAY,
    LYRIAN_SUB_STAT_ARRAY,
    validateCreationMainStats,
    validateCreationSubStats,
    validateRaceAncestryPairing,
    findLyrianClan,
    type Character,
    type LyrianMainStats,
    type LyrianSubStats,
} from '../schema/character.js';
import {
    LYRIAN_MAIN_SKILLS,
    LYRIAN_MAIN_SKILL_SUBSTAT,
    LYRIAN_SUB_STATS,
    type LyrianExpertise,
    type LyrianSubStat,
} from '../schema/skills.js';
import { CharacterCreationDraftRepository, type CreationDraftRecord } from '../storage/repos/character-creation-draft.repo.js';
import { CharacterRepository } from '../storage/repos/character.repo.js';
import { ItemRepository } from '../storage/repos/item.repo.js';
import { InventoryRepository } from '../storage/repos/inventory.repo.js';
import { EXP_PER_CLASS_TIER } from '../storage/repos/class-progression.repo.js';
import {
    LyrianProgressionService,
    evaluateClassRequirements,
    lyrianClassLadderLength,
    lyrianClassStepStatOptions,
    LYRIAN_CLASS_STEP_EXP_COST,
    type LyrianRequirementContext,
} from './lyrian-progression.service.js';
import { materializeLyrianItem, searchLyrianItems, toEngineLyrianItem } from './lyrian-item.service.js';
import { prettifyLyrianToken } from '../server/utils/formatter.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS (Ground truth: clio.angelssword.com/characterbuilder/index.html)
// ═══════════════════════════════════════════════════════════════════════════

export const LYRIAN_CREATION_STEPS = [
    'race',
    'race_detail',
    'main_stats',
    'sub_stats',
    'derived_review',
    'breakthroughs',
    'classes',
    'skills',
    'equipment',
    'review',
] as const;

export type LyrianCreationStep = typeof LYRIAN_CREATION_STEPS[number];

export const MAIN_STAT_KEYS = ['power', 'focus', 'agility', 'toughness'] as const;
export const SUB_STAT_KEYS = ['fitness', 'cunning', 'reason', 'awareness', 'presence'] as const;
export type MainStatKey = typeof MAIN_STAT_KEYS[number];
export type SubStatKey = typeof SUB_STAT_KEYS[number];

const CREATION_BT_BUDGET = 300;
const CREATION_CLASS_EXP_BASE = 1000;
const CREATION_HUMAN_BONUS_EXP = 100;
const CREATION_IP_MAX = 3;
const CREATION_STARTING_SKILL_POINTS = 10;
const CREATION_STARTING_CLIM = 3000;
const RICH_PARENTS_CLIM = 3000;
const SLOW_STARTER_PENALTY = 200;
const BASE_BURDEN_LIMIT = 10;
const PRIMARY_STAT_TRAINING_SLUG = 'primary-stat-training';
const PRIMARY_STAT_TRAINING_STEP = 100;
const PRIMARY_STAT_TRAINING_MAX = 700;

export const DEMON_HOUSES = [
    { id: 'wi', name: 'Wi', abilitySlug: 'presence-concealment' },
    { id: 'lir', name: 'Lir', abilitySlug: 'predict' },
    { id: 'd', name: "D'", abilitySlug: 'mana-burst' },
    { id: 'ar', name: 'Ar', abilitySlug: 'mind-s-eye' },
    { id: 'lu', name: 'Lu', abilitySlug: 'dense-mana' },
    { id: 'ni', name: 'Ni', abilitySlug: 'emergency-maneuvers' },
    { id: 'un', name: 'Un', abilitySlug: 'graceful-service' },
    { id: 'vi', name: 'Vi', abilitySlug: 'first-response' },
    { id: 'none', name: 'None', abilitySlug: 'instinct' },
] as const;

export const CREATION_INTERLUDE_ACTIONS = {
    job: {
        id: 'job' as const,
        label: 'Job',
        clim: 300,
        exp: 0,
        description: 'Spend 1 unused Interlude Point working a job before the adventure (+300 Clim for starting equipment).',
    },
    train: {
        id: 'train' as const,
        label: 'Train',
        clim: 0,
        exp: 25,
        description: 'Spend 1 unused Interlude Point training (+25 EXP for classes/abilities or carry-over).',
    },
    other: {
        id: 'other' as const,
        label: 'Other',
        clim: 0,
        exp: 0,
        description: 'Spend 1 unused Interlude Point on a custom downtime goal (GM adjudicates the outcome).',
    },
};

/** Fixed elemental masteries granted by ancestry traits (ground truth: builder.js). */
const ANCESTRY_ELEMENTAL_MAP: Record<string, string> = {
    salamander: 'fire',
    selkie: 'water',
    sylph: 'wind',
    raijin: 'lightning',
    'yuki-onna': 'frost',
    suryan: 'holy',
    unseelie: 'dark',
    phoenix: 'fire',
};

const RYUJIN_ELEMENT_OPTIONS = ['fire', 'water', 'frost', 'wind', 'lightning', 'earth'] as const;

/** Fixed ancestry stat adjustments from official builder (Pixie: Tiny Pixie). */
const ANCESTRY_STAT_MODS: Record<string, Partial<Record<MainStatKey, number>>> = {
    pixie: { toughness: -2, agility: 2 },
};

/** Fixed ancestry movement speed overrides (Catfolk & Rabbitfolk: Fast Runner). */
const ANCESTRY_BASE_SPEED: Record<string, number> = {
    catfolk: 25,
    rabbitfolk: 25,
};

const STEP_META: Record<LyrianCreationStep, { stepNumber: number; phaseLabel: string }> = {
    race: { stepNumber: 1, phaseLabel: 'Step 1a of 7 — Primary Race' },
    race_detail: { stepNumber: 1, phaseLabel: 'Step 1b of 7 — Race Follow-up (Ancestry / Human Bonus / Demon House)' },
    main_stats: { stepNumber: 2, phaseLabel: 'Step 2a of 7 — Assign Main Stats [5, 4, 4, 3]' },
    sub_stats: { stepNumber: 2, phaseLabel: 'Step 2b of 7 — Assign Sub Stats [5, 4, 3, 2, 1]' },
    derived_review: { stepNumber: 2, phaseLabel: 'Step 2c of 7 — Stat Summary & Derived Stats Confirmation' },
    breakthroughs: { stepNumber: 3, phaseLabel: 'Step 3 of 7 — Breakthroughs (300 Creation EXP)' },
    classes: { stepNumber: 4, phaseLabel: 'Step 4 of 7 — Classes & Interlude Points (1000 EXP, 3 IP)' },
    skills: { stepNumber: 5, phaseLabel: 'Step 5 of 7 — Skills & Expertises (10 Starting Points + Class Grants)' },
    equipment: { stepNumber: 6, phaseLabel: 'Step 6 of 7 — Starting Equipment (3000 Clim)' },
    review: { stepNumber: 7, phaseLabel: 'Step 7 of 7 — Identity, Review & Finalize' },
};

/** Step-specific fields used to enforce strict single-step submission. */
const FIELD_OWNER_STEP: Record<string, LyrianCreationStep[]> = {
    primaryRace: ['race'],
    ancestry: ['race_detail'],
    subrace: ['race_detail'],
    demonHouse: ['race_detail'],
    humanMainStat: ['race_detail'],
    humanSubStat: ['race_detail'],
    humanStatBonuses: ['race_detail'],
    elementalMastery: ['race_detail'],
    mainStats: ['main_stats'],
    subStats: ['sub_stats'],
    confirmStats: ['derived_review'],
    addBreakthrough: ['breakthroughs', 'classes'],
    removeBreakthrough: ['breakthroughs', 'classes'],
    unlockClass: ['classes'],
    advanceClass: ['classes'],
    removeClass: ['classes'],
    targetLevel: ['classes'],
    heartChoice: ['classes'],
    soulChoice: ['classes'],
    skillChoice: ['classes'],
    interludeAction: ['classes'],
    removeInterludeAction: ['classes'],
    overrideRequirements: ['classes'],
    skills: ['skills'],
    expertises: ['skills'],
    clearSkills: ['skills'],
    addItem: ['equipment'],
    removeItem: ['equipment'],
    moveItem: ['equipment'],
    storageZone: ['equipment'],
    clearEquipment: ['equipment'],
    quantity: ['equipment'],
    equipped: ['equipment'],
    name: ['review'],
    background: ['review'],
    alignment: ['review'],
    gender: ['review'],
    ownerDiscordId: ['review'],
    ownerDiscordName: ['review'],
    tokenImageUrl: ['review'],
    tokenColor: ['review'],
    tokenLabel: ['review'],
};

const SYSTEM_OVERVIEW = {
    ruleset: 'Lyrian Chronicles v0.13.3',
    groundTruthReference: 'https://clio.angelssword.com/characterbuilder/index.html',
    coreDifferencesFromDnd: [
        'NO character levels: power is measured by EXP and Spirit Core (total EXP spent, starting at 0; 9,999 cap until the Skybound Trial).',
        'Levels belong to individual CLASSES: each class has a Tier (1-3, unlock cost Tier x 100 EXP + 1 IP) and 7 internal ladder steps (100 EXP each; Step 7 = Ultimate/Secret Art = Mastered).',
        'Combat uses 4 Main Stats (Power, Focus, Agility, Toughness) and 5 Sub Stats (Fitness, Cunning, Reason, Awareness, Presence) — never STR/DEX/CON/INT/WIS/CHA or AC.',
        'Defense is Evasion (7 + Agility) and Guard (Toughness + Armor), with Action Points (4 AP) and Reaction Points (2 + Agility RP).',
        'Magic uses Mana (6 + Power) and True Abilities — never spell slots.',
    ],
    sequence: [
        'Step 1: Race (Primary Race -> Ancestry, Human Bonus Stats, or Demon House/Clan)',
        'Step 2: Stats (Main Stats [5,4,4,3] -> Sub Stats [5,4,3,2,1] -> Derived Stats Review & Confirm)',
        'Step 3: Breakthroughs (300 creation-only EXP; NEVER adds to Spirit Core; unspent pool EXP is lost after Step 3)',
        'Step 4: Classes & Real-EXP Builds (1000 EXP [+100 Human bonus] + 3 IP: Master a Tier 1 class for 800 EXP + unlock a Tier 2 class for 200 EXP = 1000 EXP, OR mix 2-3 Tier 1 classes, OR spend part of the 1000 EXP on extra Breakthroughs for 0 IP! Real EXP spent here adds 1:1 to Spirit Core)',
        'Step 5: Skills (10 starting points + any Class Step 2 grants; 1 skill point = +1 main skill OR +2 expertise points)',
        'Step 6: Equipment (3000 Clim [+3000 Rich Parents, +300 per Job IP]; track Burden vs Burden Limit)',
        'Step 7: Review & Finalize (Name, background, full sheet preview -> player confirms -> creation_commit)',
    ],
    buildPlanningTip: 'Use creation_status with targetClass (e.g. "chronomancer", "guardian"), buildGoal (e.g. "tank", "healer", "stealth"), inspectClass, or inspectBreakthrough anytime (read-only) to help the player plan valid 1000-EXP builds without rushing ahead.',
    goldenPacingRules: [
        'ONE STEP AT A TIME: Never invent, assume, or auto-fill choices the player has not explicitly made.',
        'STOP AND ASK: After every creation_start or creation_step response, explain the current step clearly, present its options, and END YOUR TURN to wait for the player.',
        'DO NOT CHAIN STEPS: Never call multiple creation_step actions in a single turn unless the player explicitly gave answers for each of those steps in their last message.',
    ],
};

// ═══════════════════════════════════════════════════════════════════════════
// DRAFT STATE TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface DraftBreakthroughEntry {
    slug: string;
    name: string;
    cost: number;
    /** 'creation' = Step 3 free 300-EXP pool (+ Human spillover); 'exp' = Step 4 real Class EXP (+SC, 0 IP). */
    pool?: 'creation' | 'exp';
}

export interface DraftClassEntry {
    slug: string;
    name: string;
    tier: 1 | 2 | 3;
    targetLevel: number; // 0 = unlocked (key abilities only), 1..7 = ladder steps (7 = Mastered)
    heartChoice?: string;
    soulChoice?: string;
    skillChoice?: unknown;
    overrideRequirements?: boolean;
}

export interface DraftInterludeEntry {
    id: 'job' | 'train' | 'other';
    note?: string;
}

export interface DraftEquipmentEntry {
    sourceKey: string;
    slug: string;
    name: string;
    unitCost: number;
    quantity: number;
    burden: number;
    equipped: boolean;
    /** Lyrian storage zone: 'combat' counts toward Combat Burden; 'pack'|'mount'|'airship' = 0 Combat Burden (4 AP to retrieve). */
    storageZone: LyrianStorageZone;
    isKit?: boolean;
    isMaterial?: boolean;
    type?: string;
    subType?: string;
}

export interface DraftStepLogEntry {
    step: LyrianCreationStep;
    playerChoice: string;
    timestamp: string;
}

export interface LyrianCreationDraftState {
    workingName?: string;
    primaryRace?: string;
    ancestry?: string;
    demonHouse?: string;
    humanMainStat?: MainStatKey;
    humanSubStat?: SubStatKey;
    elementalMastery?: string;
    baseMainStats?: LyrianMainStats;
    baseSubStats?: LyrianSubStats;
    statsConfirmed?: boolean;
    breakthroughs: DraftBreakthroughEntry[];
    classes: DraftClassEntry[];
    interludeActions: DraftInterludeEntry[];
    skills: Record<string, number>;
    expertises: LyrianExpertise[];
    equipment: DraftEquipmentEntry[];
    name?: string;
    background?: string;
    alignment?: string;
    gender?: string;
    ownerDiscordId?: string | null;
    ownerDiscordName?: string | null;
    tokenImageUrl?: string | null;
    tokenColor?: string | null;
    tokenLabel?: string | null;
    stepLog: DraftStepLogEntry[];
}

export interface CreationStartInput {
    workingName?: string;
    ownerDiscordId?: string | null;
    ownerDiscordName?: string | null;
}

export interface CreationStatusInput {
    draftId?: string;
    query?: string;
    category?: string;
    limit?: number;
    /** Read-only build planner: analyze how to reach a Tier 1/2/3 class at creation. */
    targetClass?: string;
    /** Read-only build planner: recommend T1/T2 paths, breakthroughs, and stats for a concept/role. */
    buildGoal?: string;
    /** Read-only inspector: full resolved Key Abilities + 7-step ladder for a class. */
    inspectClass?: string;
    /** Read-only inspector: full catalog details for a breakthrough. */
    inspectBreakthrough?: string;
}

export interface CreationStepInput {
    draftId: string;
    step: LyrianCreationStep;
    playerChoice: string;
    confirmStep?: boolean;
    confirmStats?: boolean;
    // Step 1a
    primaryRace?: string;
    // Step 1b
    ancestry?: string;
    subrace?: string;
    demonHouse?: string;
    humanMainStat?: string;
    humanSubStat?: string;
    humanStatBonuses?: string[];
    elementalMastery?: string;
    // Step 2a / 2b
    mainStats?: LyrianMainStats;
    subStats?: LyrianSubStats;
    // Step 3
    addBreakthrough?: string;
    removeBreakthrough?: string;
    // Step 4
    unlockClass?: string;
    advanceClass?: string;
    removeClass?: string;
    targetLevel?: number;
    heartChoice?: string;
    soulChoice?: string;
    skillChoice?: unknown;
    interludeAction?: 'job' | 'train' | 'other';
    removeInterludeAction?: 'job' | 'train' | 'other';
    overrideRequirements?: boolean;
    // Step 5
    skills?: Record<string, number>;
    expertises?: LyrianExpertise[];
    clearSkills?: boolean;
    // Step 6
    addItem?: string;
    removeItem?: string;
    moveItem?: string;
    storageZone?: LyrianStorageZone;
    clearEquipment?: boolean;
    quantity?: number;
    equipped?: boolean;
    // Step 7
    name?: string;
    background?: string;
    alignment?: string;
    gender?: string;
    ownerDiscordId?: string | null;
    ownerDiscordName?: string | null;
    tokenImageUrl?: string | null;
    tokenColor?: string | null;
    tokenLabel?: string | null;
    // Browse helpers (read-only filtering on the response)
    query?: string;
    category?: string;
    limit?: number;
}

export interface CreationBackInput {
    draftId: string;
    targetStep?: LyrianCreationStep;
    reason?: string;
}

export interface CreationCommitInput {
    draftId: string;
    playerConfirmedSheet: true;
    name?: string;
    background?: string;
    alignment?: string;
    gender?: string;
    ownerDiscordId?: string | null;
    ownerDiscordName?: string | null;
}

// ═══════════════════════════════════════════════════════════════════════════
// PURE HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function emptyDraftState(input?: CreationStartInput): LyrianCreationDraftState {
    return {
        workingName: input?.workingName?.trim() || undefined,
        breakthroughs: [],
        classes: [],
        interludeActions: [],
        skills: {},
        expertises: [],
        equipment: [],
        ownerDiscordId: input?.ownerDiscordId ?? null,
        ownerDiscordName: input?.ownerDiscordName ?? null,
        stepLog: [],
    };
}

function parseDraftState(record: CreationDraftRecord): LyrianCreationDraftState {
    const parsed = JSON.parse(record.stateJson) as Partial<LyrianCreationDraftState>;
    return {
        ...emptyDraftState(),
        ...parsed,
        breakthroughs: Array.isArray(parsed.breakthroughs) ? parsed.breakthroughs : [],
        classes: Array.isArray(parsed.classes) ? parsed.classes : [],
        interludeActions: Array.isArray(parsed.interludeActions) ? parsed.interludeActions : [],
        skills: parsed.skills && typeof parsed.skills === 'object' ? parsed.skills : {},
        expertises: Array.isArray(parsed.expertises) ? parsed.expertises : [],
        equipment: Array.isArray(parsed.equipment)
            ? parsed.equipment.map((e) => ({
                ...e,
                storageZone: normalizeLyrianStorageZone((e as Partial<DraftEquipmentEntry>).storageZone),
            }))
            : [],
        stepLog: Array.isArray(parsed.stepLog) ? parsed.stepLog : [],
    };
}

function stepIndex(step: LyrianCreationStep): number {
    return LYRIAN_CREATION_STEPS.indexOf(step);
}

function isMainStat(value: string): value is MainStatKey {
    return (MAIN_STAT_KEYS as readonly string[]).includes(value);
}

function isSubStat(value: string): value is SubStatKey {
    return (SUB_STAT_KEYS as readonly string[]).includes(value);
}

function normalizeElement(raw: string): string {
    const clean = raw.trim().toLowerCase();
    return clean === 'ice' ? 'frost' : clean;
}

function isHumanDraft(state: LyrianCreationDraftState): boolean {
    return state.primaryRace === 'human';
}

function hasBreakthrough(state: LyrianCreationDraftState, slugPrefix: string): boolean {
    return state.breakthroughs.some((b) => b.slug === slugPrefix || b.slug.startsWith(slugPrefix));
}

function countBreakthroughsMatching(state: LyrianCreationDraftState, predicate: (slug: string) => boolean): number {
    return state.breakthroughs.filter((b) => predicate(b.slug)).length;
}

function resolveTraitNames(ancestry: LyrianAncestry): Array<{ name: string; description: string }> {
    const out: Array<{ name: string; description: string }> = [];
    for (const traitId of ancestry.traits) {
        const trueAb = findLyrianAbility(traitId);
        if (trueAb) {
            out.push({ name: trueAb.name, description: trueAb.description });
            continue;
        }
        const keyAb = findLyrianKeyAbility(traitId);
        if (keyAb) {
            out.push({ name: keyAb.name, description: keyAb.benefits.join(' ') });
        }
    }
    return out;
}

function summarizeText(text: string, maxLen = 200): string {
    const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
    if (cleaned.length <= maxLen) return cleaned;
    return cleaned.slice(0, maxLen - 1).trimEnd() + '…';
}

function computeRaceAndAncestryBonuses(state: LyrianCreationDraftState): {
    mainBonuses: Partial<Record<MainStatKey, number>>;
    subBonuses: Partial<Record<SubStatKey, number>>;
    sources: Array<{ source: string; stat: string; delta: number }>;
} {
    const mainBonuses: Partial<Record<MainStatKey, number>> = {};
    const subBonuses: Partial<Record<SubStatKey, number>> = {};
    const sources: Array<{ source: string; stat: string; delta: number }> = [];

    const addBonus = (source: string, statRaw: string, delta: number) => {
        const key = statRaw.trim().toLowerCase();
        if (isMainStat(key)) {
            mainBonuses[key] = (mainBonuses[key] ?? 0) + delta;
            sources.push({ source, stat: key, delta });
        } else if (isSubStat(key)) {
            subBonuses[key] = (subBonuses[key] ?? 0) + delta;
            sources.push({ source, stat: key, delta });
        }
    };

    const race = state.primaryRace ? findLyrianPrimaryRace(state.primaryRace) : undefined;
    if (race) {
        if (Array.isArray(race.statBonuses)) {
            for (const b of race.statBonuses) {
                addBonus(race.name, b.stat, b.bonus);
            }
        } else {
            if (state.humanMainStat) addBonus('Human Versatility', state.humanMainStat, 1);
            if (state.humanSubStat) addBonus('Human Versatility', state.humanSubStat, 1);
        }
    }

    if (state.ancestry) {
        const ancestry = findLyrianAncestry(state.ancestry);
        if (ancestry && Array.isArray(ancestry.statBonuses)) {
            for (const b of ancestry.statBonuses) {
                addBonus(ancestry.name, b.stat, b.bonus);
            }
        }
        const flatMod = ANCESTRY_STAT_MODS[state.ancestry.toLowerCase()];
        if (flatMod) {
            for (const [k, delta] of Object.entries(flatMod)) {
                if (delta) addBonus(ancestry?.name ?? state.ancestry, k, delta);
            }
        }
    }

    // Class Heart (step 4 -> sub stat) & Soul (step 6 -> main stat) bonuses
    for (const cls of state.classes) {
        const klass = findLyrianClass(cls.slug);
        if (!klass) continue;
        const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
        if (cls.targetLevel >= 4) {
            const heartPick = cls.heartChoice?.toLowerCase() ?? (heartOptions.length === 1 ? heartOptions[0] : undefined);
            if (heartPick) addBonus(`${klass.name} (Step 4 Heart)`, heartPick, 1);
        }
        if (cls.targetLevel >= 6) {
            const soulPick = cls.soulChoice?.toLowerCase() ?? (soulOptions.length === 1 ? soulOptions[0] : undefined);
            if (soulPick) addBonus(`${klass.name} (Step 6 Soul)`, soulPick, 1);
        }
    }

    return { mainBonuses, subBonuses, sources };
}

function computeEffectiveStats(state: LyrianCreationDraftState): {
    effectiveMainStats: LyrianMainStats | null;
    effectiveSubStats: LyrianSubStats | null;
    statBonusSources: Array<{ source: string; stat: string; delta: number }>;
    derivedStats: LyrianDerivedStats | null;
} {
    const { mainBonuses, subBonuses, sources } = computeRaceAndAncestryBonuses(state);
    const effectiveMainStats: LyrianMainStats | null = state.baseMainStats
        ? {
            power: Math.max(0, state.baseMainStats.power + (mainBonuses.power ?? 0)),
            focus: Math.max(0, state.baseMainStats.focus + (mainBonuses.focus ?? 0)),
            agility: Math.max(0, state.baseMainStats.agility + (mainBonuses.agility ?? 0)),
            toughness: Math.max(0, state.baseMainStats.toughness + (mainBonuses.toughness ?? 0)),
        }
        : null;

    const effectiveSubStats: LyrianSubStats | null = state.baseSubStats
        ? {
            fitness: Math.max(0, state.baseSubStats.fitness + (subBonuses.fitness ?? 0)),
            cunning: Math.max(0, state.baseSubStats.cunning + (subBonuses.cunning ?? 0)),
            reason: Math.max(0, state.baseSubStats.reason + (subBonuses.reason ?? 0)),
            awareness: Math.max(0, state.baseSubStats.awareness + (subBonuses.awareness ?? 0)),
            presence: Math.max(0, state.baseSubStats.presence + (subBonuses.presence ?? 0)),
        }
        : null;

    let derivedStats: LyrianDerivedStats | null = null;
    if (effectiveMainStats && effectiveSubStats) {
        const budgets = computeDraftBudgets(state);
        const baseSpeed = state.ancestry ? (ANCESTRY_BASE_SPEED[state.ancestry.toLowerCase()] ?? 20) : 20;
        // Include equipped combat-zone armor/shields in derived stats preview (Guard, Evasion/Init penalties, Block)!
        const equippedLoadoutInput = state.equipment
            .filter((e) => e.equipped && normalizeLyrianStorageZone(e.storageZone) === 'combat')
            .map((e) => {
                const catalogItem = findLyrianItem(e.sourceKey);
                const engineItem = catalogItem ? toEngineLyrianItem(catalogItem) : null;
                return {
                    equipped: true,
                    quantity: e.quantity,
                    item: engineItem
                        ? { name: engineItem.name, type: engineItem.type, properties: engineItem.properties }
                        : { name: e.name, type: e.type },
                };
            });
        const armorLoadout = extractEquippedArmorLoadout(equippedLoadoutInput);
        const computed = computeLyrianDerivedStats({
            ...effectiveMainStats,
            ...effectiveSubStats,
            unitTier: 'pc',
            spiritCore: budgets.projectedSpiritCore,
            baseSpeed,
            baseBurdenLimit: budgets.burdenLimit,
            equipmentGuard: armorLoadout.equipmentGuard,
            armorEvasionPenalty: armorLoadout.armorEvasionPenalty,
            armorInitPenalty: armorLoadout.armorInitPenalty,
            armorBlockValue: armorLoadout.armorBlockValue,
            shieldBlockBonus: armorLoadout.shieldBlockBonus,
            armorProficient: armorLoadout.armorProficient,
        });
        // Ground-truth builder: Wide Circuits breakthroughs add +1 Max Mana each.
        const wideCircuitsBonus = countBreakthroughsMatching(state, (slug) => slug.startsWith('wide-circuits'));
        derivedStats = wideCircuitsBonus > 0
            ? { ...computed, maxMana: computed.maxMana + wideCircuitsBonus }
            : computed;
    }

    return { effectiveMainStats, effectiveSubStats, statBonusSources: sources, derivedStats };
}

function parseStep2SkillPoints(klass: LyrianClass): number {
    const match = /\+?(\d+)\s+skill\s+points?\b/i.exec(klass.progression.step2SkillsText ?? '');
    return match ? Number(match[1]) : 5;
}

export interface SpiritCoreBreakdown {
    total: number;
    fromCreationBreakthroughPool: 0;
    creationBreakthroughPoolSpent: number;
    fromHumanBreakthroughSpillover: number;
    fromStep4RealExpBreakthroughs: number;
    fromClassesNetExp: number;
    duplicateAbilityRefunds: number;
    astraResistance: number;
    skyboundCap: number;
    rule: string;
}

export interface DraftContainersOwned {
    hasBackpack: boolean;
    hasAdventurersKit: boolean;
    hasMount: boolean;
    hasFuelCartridgePack: boolean;
    materialBags: string[];
    containers: string[];
}

export interface DraftBudgetSummary {
    breakthroughPoolTotal: number;
    humanBonusExpTotal: number;
    breakthroughExpSpent: number;
    breakthroughPoolRemaining: number;
    humanBonusSpentOnBreakthroughs: number;
    step4BreakthroughExpSpent: number;
    classExpBudget: number;
    classExpGross: number;
    duplicateAbilityRefunds: number;
    classExpSpent: number;
    totalRealExpSpentInStep4: number;
    classExpRemaining: number;
    projectedSpiritCore: number;
    spiritCoreBreakdown: SpiritCoreBreakdown;
    ipTotal: number;
    ipSpentOnClasses: number;
    ipSpentOnInterludes: number;
    ipRemaining: number;
    skillPointsPersonal: number;
    skillPointsFromClasses: number;
    skillPointsTotal: number;
    skillPointsSpent: number;
    skillPointsRemaining: number;
    climTotal: number;
    climSpent: number;
    climRemaining: number;
    burdenLimit: number;
    combatBurden: number;
    totalBurden: number;
    overBurdenLimit: boolean;
    burdenSummary: LyrianBurdenSummary;
    containersOwned: DraftContainersOwned;
    containerWarnings: string[];
}

const BACKPACK_SLUGS = new Set(['backpack', 'adventurer-s-kit', 'winged-backpack']);
const MATERIAL_BAG_SLUGS = new Set(['food-bag', 'botany-bag', 'mining-bag']);
const STARTER_CONTAINER_SLUGS = [
    'backpack',
    'adventurer-s-kit',
    'camping-kit',
    'winged-backpack',
    'fuel-cartridge-pack',
    'food-bag',
    'botany-bag',
    'mining-bag',
    'mule',
    'cart',
    'horse',
] as const;

function analyzeDraftContainersAndBurden(
    equipment: readonly DraftEquipmentEntry[],
    burdenLimit: number,
): {
    burdenSummary: LyrianBurdenSummary;
    totalBurden: number;
    containersOwned: DraftContainersOwned;
    containerWarnings: string[];
} {
    const burdenItems: LyrianBurdenItem[] = equipment.map((e) => {
        const catalogItem = findLyrianItem(e.sourceKey);
        const engineItem = catalogItem ? toEngineLyrianItem(catalogItem) : null;
        return {
            itemId: e.slug,
            name: e.name,
            type: engineItem?.type ?? e.type,
            subType: catalogItem?.subType ?? e.subType,
            quantity: e.quantity,
            burden: e.burden,
            storageZone: normalizeLyrianStorageZone(e.storageZone),
            isKit: e.isKit ?? (engineItem ? isLyrianKit(engineItem) : undefined),
            isMaterial: e.isMaterial ?? (engineItem ? isLyrianMaterial(engineItem) : undefined),
            properties: engineItem?.properties,
        };
    });

    const burdenSummary = computeLyrianBurdenSummary(burdenItems, burdenLimit);
    const totalBurden = equipment.reduce((sum, e) => sum + e.burden * e.quantity, 0);

    const hasBackpack = equipment.some((e) => BACKPACK_SLUGS.has(e.slug));
    const hasAdventurersKit = equipment.some((e) => e.slug === 'adventurer-s-kit');
    const hasMount = equipment.some((e) => {
        const cat = findLyrianItem(e.sourceKey);
        return (cat?.type ?? e.type) === 'Mount';
    });
    const hasFuelCartridgePack = equipment.some((e) => e.slug === 'fuel-cartridge-pack');
    const materialBags = equipment.filter((e) => MATERIAL_BAG_SLUGS.has(e.slug)).map((e) => e.name);
    const containers = equipment
        .filter((e) => {
            const cat = findLyrianItem(e.sourceKey);
            return BACKPACK_SLUGS.has(e.slug)
                || MATERIAL_BAG_SLUGS.has(e.slug)
                || e.slug === 'fuel-cartridge-pack'
                || (cat?.type ?? e.type) === 'Mount'
                || (cat?.subType ?? e.subType) === 'Storage';
        })
        .map((e) => e.name);

    const containerWarnings: string[] = [];
    if (burdenSummary.isOverBurdened) {
        containerWarnings.push(
            `OVER BURDEN LIMIT (${burdenSummary.combatBurden}/${burdenSummary.burdenLimit}): you will be ROOTED in combat! `
            + `Move non-essential items or kits into 'pack', 'mount', or 'airship' via moveItem + storageZone (0 Combat Burden, ${LYRIAN_PACK_RETRIEVE_AP_COST} AP to retrieve), or remove items via removeItem.`,
        );
    }
    if (burdenSummary.zones.pack.itemCount > 0 && !hasBackpack) {
        containerWarnings.push(
            'You have item(s) stored in "pack" without owning a Backpack (50 Clim, 0 Burden), Adventurer\'s Kit (100 Clim, 1 Burden — includes Backpack + rope/torches/bedroll), or Winged Backpack. Consider buying one!',
        );
    }
    if (burdenSummary.zones.mount.itemCount > 0 && !hasMount) {
        containerWarnings.push(
            'You have item(s) stored in "mount" without owning a Mount/Cart (e.g. Mule 1,000 Clim, Cart 500 Clim, Horse 2,000 Clim) — confirm with your GM if using a party mount.',
        );
    }

    return {
        burdenSummary,
        totalBurden,
        containersOwned: {
            hasBackpack,
            hasAdventurersKit,
            hasMount,
            hasFuelCartridgePack,
            materialBags,
            containers,
        },
        containerWarnings,
    };
}

/** Simulate exact LyrianProgressionService duplicate-ability refunds across the draft's breakthroughs & classes. */
function computeClassExpAndRefunds(state: LyrianCreationDraftState): {
    classExpGross: number;
    classExpNet: number;
    duplicateAbilityRefunds: number;
    skillPointsFromClasses: number;
} {
    const known = new Set<string>();
    // Breakthrough-linked True Abilities learned before classes
    for (const bt of state.breakthroughs) {
        if ((bt.pool ?? 'creation') === 'exp') continue;
        const rec = findLyrianBreakthrough(bt.slug);
        if (rec?.abilityId) known.add(rec.abilityId);
    }

    let classExpGross = 0;
    let duplicateAbilityRefunds = 0;
    let skillPointsFromClasses = 0;

    for (const cls of state.classes) {
        const klass = findLyrianClass(cls.slug);
        const unlockGross = cls.tier * EXP_PER_CLASS_TIER;
        classExpGross += unlockGross;

        if (klass) {
            // Key-ability duplicate check (mirrors LyrianProgressionService.unlockClass)
            const keyIds = klass.keyAbilityIds;
            const dupCount = keyIds.filter((kaId) => {
                if (known.has(kaId)) return true;
                const ka = findLyrianKeyAbility(kaId);
                return Boolean(ka?.associatedAbilityId && known.has(ka.associatedAbilityId));
            }).length;
            if (keyIds.length > 0 && dupCount === keyIds.length) {
                duplicateAbilityRefunds += unlockGross;
            } else if (dupCount > 0) {
                duplicateAbilityRefunds += halve(unlockGross);
            }
            for (const kaId of keyIds) {
                known.add(kaId);
                const ka = findLyrianKeyAbility(kaId);
                if (ka?.associatedAbilityId) known.add(ka.associatedAbilityId);
            }

            // Ladder steps 1..targetLevel (mirrors LyrianProgressionService.unlockClassAbility)
            for (let step = 1; step <= cls.targetLevel; step += 1) {
                classExpGross += LYRIAN_CLASS_STEP_EXP_COST;
                if (step === 2) {
                    skillPointsFromClasses += parseStep2SkillPoints(klass);
                    continue;
                }
                const abId = step === 1 ? klass.progression.step1AbilityId
                    : step === 3 ? klass.progression.step3AbilityId
                        : step === 5 ? klass.progression.step5AbilityId
                            : step === 7 ? klass.progression.step7UltimateAbilityId
                                : null;
                if (abId) {
                    if (known.has(abId)) {
                        duplicateAbilityRefunds += LYRIAN_CLASS_STEP_EXP_COST;
                    } else {
                        known.add(abId);
                    }
                }
            }
        } else {
            classExpGross += cls.targetLevel * LYRIAN_CLASS_STEP_EXP_COST;
            if (cls.targetLevel >= 2) skillPointsFromClasses += 5;
        }
    }

    return {
        classExpGross,
        classExpNet: Math.max(0, classExpGross - duplicateAbilityRefunds),
        duplicateAbilityRefunds,
        skillPointsFromClasses,
    };
}

export function computeDraftBudgets(state: LyrianCreationDraftState): DraftBudgetSummary {
    const humanBonusExpTotal = isHumanDraft(state) ? CREATION_HUMAN_BONUS_EXP : 0;

    // Separate Step 3 creation-pool breakthroughs from Step 4 real-EXP breakthroughs.
    const creationStepBreakthroughs = state.breakthroughs.filter((b) => (b.pool ?? 'creation') !== 'exp');
    const step4ExpBreakthroughs = state.breakthroughs.filter((b) => b.pool === 'exp');

    const breakthroughExpSpent = creationStepBreakthroughs.reduce((sum, b) => sum + b.cost, 0);
    const creationBreakthroughPoolSpent = Math.min(CREATION_BT_BUDGET, breakthroughExpSpent);
    const breakthroughPoolRemaining = Math.max(0, CREATION_BT_BUDGET - breakthroughExpSpent);
    const humanBonusSpentOnBreakthroughs = Math.min(
        humanBonusExpTotal,
        Math.max(0, breakthroughExpSpent - CREATION_BT_BUDGET),
    );
    const humanBonusForClasses = Math.max(0, humanBonusExpTotal - humanBonusSpentOnBreakthroughs);

    const slowStarterPenalty = hasBreakthrough(state, 'slow-starter') ? SLOW_STARTER_PENALTY : 0;
    const trainBonusExp = state.interludeActions.reduce(
        (sum, a) => sum + (CREATION_INTERLUDE_ACTIONS[a.id]?.exp ?? 0),
        0,
    );
    const classExpBudget = (CREATION_CLASS_EXP_BASE - slowStarterPenalty) + humanBonusForClasses + trainBonusExp;

    const { classExpGross, classExpNet, duplicateAbilityRefunds, skillPointsFromClasses } = computeClassExpAndRefunds(state);
    const step4BreakthroughExpSpent = step4ExpBreakthroughs.reduce((sum, b) => sum + b.cost, 0);
    const totalRealExpSpentInStep4 = classExpNet + step4BreakthroughExpSpent;
    const classExpRemaining = Math.max(0, classExpBudget - totalRealExpSpentInStep4);

    // Spirit Core = total REAL EXP spent.
    // Free 300 creation breakthrough pool NEVER adds to Spirit Core.
    // Human spillover over 300, Step 4 extra breakthroughs, and net Class EXP DO add 1:1.
    const projectedSpiritCore = humanBonusSpentOnBreakthroughs + classExpNet + step4BreakthroughExpSpent;
    const spiritCoreBreakdown: SpiritCoreBreakdown = {
        total: projectedSpiritCore,
        fromCreationBreakthroughPool: 0,
        creationBreakthroughPoolSpent,
        fromHumanBreakthroughSpillover: humanBonusSpentOnBreakthroughs,
        fromStep4RealExpBreakthroughs: step4BreakthroughExpSpent,
        fromClassesNetExp: classExpNet,
        duplicateAbilityRefunds,
        astraResistance: Math.floor(projectedSpiritCore / 500),
        skyboundCap: 9999,
        rule: 'Spirit Core = total REAL EXP spent. The free 300 creation breakthrough pool NEVER adds to Spirit Core; Human spillover, Step 4 extra breakthroughs, and net Class EXP (after duplicate refunds) DO add 1:1 to Spirit Core.',
    };

    const ipSpentOnClasses = state.classes.length;
    const ipSpentOnInterludes = state.interludeActions.length;
    const ipRemaining = Math.max(0, CREATION_IP_MAX - ipSpentOnClasses - ipSpentOnInterludes);

    const skillPointsPersonal = CREATION_STARTING_SKILL_POINTS;
    const skillPointsTotal = skillPointsPersonal + skillPointsFromClasses;
    const rawSkillPts = Object.values(state.skills).reduce((sum, n) => sum + n, 0);
    const rawExpPts = state.expertises.reduce((sum, e) => sum + e.points, 0);
    const skillPointsSpent = rawSkillPts + rawExpPts / 2;
    const skillPointsRemaining = Math.max(0, skillPointsTotal - skillPointsSpent);

    const richParentsBonus = hasBreakthrough(state, 'rich-parents') ? RICH_PARENTS_CLIM : 0;
    const jobBonusClim = state.interludeActions.reduce(
        (sum, a) => sum + (CREATION_INTERLUDE_ACTIONS[a.id]?.clim ?? 0),
        0,
    );
    const climTotal = CREATION_STARTING_CLIM + richParentsBonus + jobBonusClim;
    const climSpent = state.equipment.reduce((sum, e) => sum + e.unitCost * e.quantity, 0);
    const climRemaining = Math.max(0, climTotal - climSpent);

    const arachneBonus = hasBreakthrough(state, 'arachne--spiderfolk-') ? 2 : 0;
    const orgInvBonus = countBreakthroughsMatching(
        state,
        (slug) => slug === 'organized-inventory' || slug === 'organized-inventory-ii' || slug === 'organized-inventory-iii',
    );
    const burdenLimit = BASE_BURDEN_LIMIT + arachneBonus + orgInvBonus;
    const { burdenSummary, totalBurden, containersOwned, containerWarnings } = analyzeDraftContainersAndBurden(
        state.equipment,
        burdenLimit,
    );
    const combatBurden = burdenSummary.combatBurden;

    return {
        breakthroughPoolTotal: CREATION_BT_BUDGET,
        humanBonusExpTotal,
        breakthroughExpSpent,
        breakthroughPoolRemaining,
        humanBonusSpentOnBreakthroughs,
        step4BreakthroughExpSpent,
        classExpBudget,
        classExpGross,
        duplicateAbilityRefunds,
        classExpSpent: classExpNet,
        totalRealExpSpentInStep4,
        classExpRemaining,
        projectedSpiritCore,
        spiritCoreBreakdown,
        ipTotal: CREATION_IP_MAX,
        ipSpentOnClasses,
        ipSpentOnInterludes,
        ipRemaining,
        skillPointsPersonal,
        skillPointsFromClasses,
        skillPointsTotal,
        skillPointsSpent,
        skillPointsRemaining,
        climTotal,
        climSpent,
        climRemaining,
        burdenLimit,
        combatBurden,
        totalBurden,
        overBurdenLimit: burdenSummary.isOverBurdened,
        burdenSummary,
        containersOwned,
        containerWarnings,
    };
}

function buildRequirementContextFromDraft(state: LyrianCreationDraftState): LyrianRequirementContext {
    const masteredClassSlugs = new Set<string>();
    const ownedClassSteps: Record<string, number> = {};
    const learnedAbilityIds = new Set<string>();

    for (const cls of state.classes) {
        ownedClassSteps[cls.slug] = cls.targetLevel;
        const klass = findLyrianClass(cls.slug);
        if (!klass) continue;
        if (cls.targetLevel >= lyrianClassLadderLength(klass)) {
            masteredClassSlugs.add(klass.slug);
        }
        for (const kaId of klass.keyAbilityIds) {
            learnedAbilityIds.add(kaId);
            const ka = findLyrianKeyAbility(kaId);
            if (ka?.associatedAbilityId) learnedAbilityIds.add(ka.associatedAbilityId);
        }
        if (cls.targetLevel >= 1 && klass.progression.step1AbilityId) learnedAbilityIds.add(klass.progression.step1AbilityId);
        if (cls.targetLevel >= 3 && klass.progression.step3AbilityId) learnedAbilityIds.add(klass.progression.step3AbilityId);
        if (cls.targetLevel >= 5 && klass.progression.step5AbilityId) learnedAbilityIds.add(klass.progression.step5AbilityId);
        if (cls.targetLevel >= 7 && klass.progression.step7UltimateAbilityId) learnedAbilityIds.add(klass.progression.step7UltimateAbilityId);
    }

    const ownedBreakthroughSlugs = new Set<string>();
    for (const bt of state.breakthroughs) {
        ownedBreakthroughSlugs.add(bt.slug);
        const rec = findLyrianBreakthrough(bt.slug);
        if (rec?.abilityId) learnedAbilityIds.add(rec.abilityId);
    }

    let spellCount = 0;
    for (const id of learnedAbilityIds) {
        const ab = findLyrianAbility(id);
        if (ab?.flags.isSpell) spellCount += 1;
    }

    return {
        primaryRace: state.primaryRace,
        ancestry: state.ancestry,
        elementalMasteries: state.elementalMastery ? [state.elementalMastery] : [],
        skills: state.skills,
        expertises: state.expertises,
        learnedAbilityIds,
        spellCount,
        ownedClassSteps,
        masteredClassSlugs,
        ownedBreakthroughSlugs,
    };
}

function nextBreakthroughCost(state: LyrianCreationDraftState, bt: LyrianBreakthrough): number {
    if (bt.slug !== PRIMARY_STAT_TRAINING_SLUG) return bt.cost;
    const count = state.breakthroughs.filter((b) => b.slug === PRIMARY_STAT_TRAINING_SLUG).length;
    return Math.min(bt.cost + PRIMARY_STAT_TRAINING_STEP * count, PRIMARY_STAT_TRAINING_MAX);
}

function checkBreakthroughEligibility(
    bt: LyrianBreakthrough,
    state: LyrianCreationDraftState,
): { eligible: boolean; reason?: string } {
    const req = (bt.requirements ?? '').trim();
    if (!req || /^(none|n\/a|-|—)$/i.test(req)) return { eligible: true };
    const lower = req.toLowerCase();

    // Check explicit race / ancestry mentions in requirement text.
    const race = state.primaryRace?.toLowerCase() ?? '';
    const ancestry = state.ancestry?.toLowerCase() ?? '';

    const raceChecks: Array<[RegExp, string, string]> = [
        [/\bmust be a human\b|\bmust choose human\b/, 'human', 'Requires primary race: Human'],
        [/\bmust be a demon\b|\bmust choose demon\b/, 'demon', 'Requires primary race: Demon'],
        [/\bmust be a chimera\b/, 'chimera', 'Requires primary race: Chimera'],
        [/\bmust be a fae\b|\bmust be a faerie\b/, 'fae', 'Requires primary race: Fae'],
        [/\bmust be a youkai\b/, 'youkai', 'Requires primary race: Youkai'],
    ];
    for (const [pattern, requiredRace, reason] of raceChecks) {
        if (pattern.test(lower) && race !== requiredRace) {
            return { eligible: false, reason };
        }
    }
    if (/must choose faerie or chimera/.test(lower) && race !== 'fae' && race !== 'chimera') {
        return { eligible: false, reason: 'Requires primary race: Fae or Chimera' };
    }
    if (/must be a spiderfolk/.test(lower) && ancestry !== 'spiderfolk') {
        return { eligible: false, reason: 'Requires ancestry: Spiderfolk' };
    }
    if (/must be a ryujin/.test(lower) && ancestry !== 'ryujin') {
        return { eligible: false, reason: 'Requires ancestry: Ryujin' };
    }
    if (/must be a nio, bullfolk, bearfolk or male oni/.test(lower)) {
        if (!['nio', 'bullfolk', 'bearfolk', 'oni'].includes(ancestry)) {
            return { eligible: false, reason: 'Requires ancestry: Nio, Bullfolk, Bearfolk, or Male Oni' };
        }
    }

    // Check against general requirement evaluator for class/breakthrough/race facts
    const ctx = buildRequirementContextFromDraft(state);
    const check = evaluateClassRequirements(req, ctx);
    if (!check.met) {
        const failed = check.clauses.filter((c) => c.satisfied === false).map((c) => c.text);
        if (failed.length > 0) {
            return { eligible: false, reason: `Unmet requirement: ${failed.join('; ')}` };
        }
    }

    return { eligible: true };
}

// ═══════════════════════════════════════════════════════════════════════════
// STEP GUIDES & STEP-SCOPED OPTIONS
// ═══════════════════════════════════════════════════════════════════════════

interface StepGuide {
    step: LyrianCreationStep;
    stepNumber: number;
    totalSteps: number;
    phaseLabel: string;
    whatThisStepIs: string;
    rules: string[];
    whatToExplainToPlayer: string[];
    howToSubmit: string;
}

function buildStepGuide(step: LyrianCreationStep, state: LyrianCreationDraftState, budgets: DraftBudgetSummary): StepGuide {
    const meta = STEP_META[step];
    const base = {
        step,
        stepNumber: meta.stepNumber,
        totalSteps: 7,
        phaseLabel: meta.phaseLabel,
    };

    switch (step) {
        case 'race':
            return {
                ...base,
                whatThisStepIs: 'Choose the character\'s Primary Race — this determines natural stat bonuses, languages/proficiencies, lore identity, and what Step 1b will ask next.',
                rules: [
                    'Five canon Primary Races: Human, Demon, Chimera, Fae, Youkai.',
                    'Human: +1 to ONE Main Stat & +1 to ONE Sub Stat of your choice (Step 1b), PLUS +100 Bonus EXP (usable on breakthroughs or classes).',
                    'Demon: +1 Power, +1 Reason; chooses a Demon House (granting a unique house ability) or Demon Clan in Step 1b.',
                    'Chimera: +1 Toughness, +1 Awareness; chooses from 21 Chimera Ancestries in Step 1b.',
                    'Fae: +1 Agility, +1 Cunning; chooses from 13 Fae Ancestries in Step 1b.',
                    'Youkai: +1 Focus, +1 Presence; chooses from 11 Youkai Ancestries in Step 1b.',
                ],
                whatToExplainToPlayer: [
                    'Briefly introduce the 5 Lyrian races (Human, Demon, Chimera, Fae, Youkai) with their flavor and mechanical bonuses.',
                    'Ask the player ONLY which Primary Race they want — do NOT ask for stats, classes, or equipment yet.',
                ],
                howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "race", primaryRace: "<human|demon|chimera|fae|youkai>", playerChoice: "<what the player said>" }.',
            };

        case 'race_detail': {
            if (state.primaryRace === 'human') {
                return {
                    ...base,
                    phaseLabel: 'Step 1b of 7 — Human Versatility Bonus (+1 Main Stat, +1 Sub Stat)',
                    whatThisStepIs: 'Humans choose +1 to ONE Main Stat and +1 to ONE Sub Stat (plus they automatically receive +100 Bonus EXP for Breakthroughs/Classes).',
                    rules: [
                        'Pick EXACTLY ONE Main Stat: power, focus, agility, or toughness (+1).',
                        'Pick EXACTLY ONE Sub Stat: fitness, cunning, reason, awareness, or presence (+1).',
                        'You cannot pick two Main Stats or two Sub Stats — it must be one of each.',
                    ],
                    whatToExplainToPlayer: [
                        'Tell the player that Humans get +1 to one Main Stat (combat: Power/Focus/Agility/Toughness) and +1 to one Sub Stat (skills: Fitness/Cunning/Reason/Awareness/Presence), plus +100 Bonus EXP later.',
                        'Ask which 1 Main Stat and 1 Sub Stat they want to boost.',
                    ],
                    howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "race_detail", humanMainStat: "<power|focus|agility|toughness>", humanSubStat: "<fitness|cunning|reason|awareness|presence>", playerChoice: "<what the player said>" }.',
                };
            }
            if (state.primaryRace === 'demon') {
                return {
                    ...base,
                    phaseLabel: 'Step 1b of 7 — Demon House / Clan',
                    whatThisStepIs: 'In Sorthen, every Demon belongs to a House (which becomes their middle name and grants a unique ability) or walks alone (House None -> Instinct). Demons may also choose a canon Demon Clan (Saboteurs, Aerial Mages, Magical Artillery).',
                    rules: [
                        '9 Demon Houses (official Character Builder): Wi (Presence Concealment), Lir (Predict), D\' (Mana Burst), Ar (Mind\'s Eye), Lu (Dense Mana), Ni (Emergency Maneuvers), Un (Graceful Service), Vi (First Response), or None (Instinct).',
                        'Optional canon Demon Clan: Saboteurs, Aerial Mages, or Magical Artillery (stored on ancestry).',
                    ],
                    whatToExplainToPlayer: [
                        'Explain that Demon Houses grant a unique ability (and middle name in Sorthen), and list the 9 Houses with their abilities (and optional Demon Clans).',
                        'Ask which Demon House (and/or Clan) the player wants.',
                    ],
                    howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "race_detail", demonHouse: "<wi|lir|d|ar|lu|ni|un|vi|none>", ancestry?: "<saboteurs|aerial-mages|magical-artillery>", playerChoice: "<what the player said>" }.',
                };
            }
            const raceName = findLyrianPrimaryRace(state.primaryRace ?? '')?.name ?? state.primaryRace ?? 'Race';
            return {
                ...base,
                phaseLabel: `Step 1b of 7 — ${raceName} Ancestry (Subrace)`,
                whatThisStepIs: `Choose a ${raceName} Ancestry (subrace). Each ancestry grants unique racial traits, lore, and sometimes speed, stat, or elemental mastery effects.`,
                rules: [
                    `Must pick an ancestry belonging to ${raceName}.`,
                    'Special notes: Pixie has Tiny Pixie (-2 Toughness, +2 Agility); Catfolk & Rabbitfolk have Fast Runner (25ft base speed); Ryujin must also choose 1 starting Elemental Mastery (fire, water, frost, wind, lightning, or earth).',
                ],
                whatToExplainToPlayer: [
                    `Present the ${raceName} ancestries (grouped or summarized cleanly — don't overwhelm with walls of text; highlight interesting traits or filter if the player has a vibe in mind).`,
                    'If the player chooses Ryujin, also ask which starting Elemental Mastery they want (Fire, Water, Frost/Ice, Wind, Lightning, or Earth).',
                ],
                howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "race_detail", ancestry: "<ancestry-slug>", elementalMastery?: "<for ryujin>", playerChoice: "<what the player said>" }.',
            };
        }

        case 'main_stats':
            return {
                ...base,
                whatThisStepIs: 'Assign the fixed Main Stat array [5, 4, 4, 3] across the 4 combat stats in any order. Racial bonuses apply on top afterward.',
                rules: [
                    'You MUST use the exact numbers [5, 4, 4, 3] — each assigned to one of Power, Focus, Agility, Toughness.',
                    'Power -> attack damage + Max Mana (6 + Power).',
                    'Focus -> attack accuracy + Potency / save DCs (11 + Focus).',
                    'Agility -> Evasion (7 + Agility), Reaction Points (2 + Agility), Initiative (Agility).',
                    'Toughness -> Max HP (20 + Toughness x 10), Guard (Toughness + Armor), Save Bonus (Toughness).',
                ],
                whatToExplainToPlayer: [
                    'Show the player the array [5, 4, 4, 3] and clearly explain what Power, Focus, Agility, and Toughness do (plus remind them which stat already gets their racial +1!).',
                    'Ask the player how they want to assign 5, 4, 4, and 3 across those four stats.',
                ],
                howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "main_stats", mainStats: { power, focus, agility, toughness }, playerChoice: "<what the player said>" }.',
            };

        case 'sub_stats':
            return {
                ...base,
                whatThisStepIs: 'Assign the fixed Sub Stat array [5, 4, 3, 2, 1] across the 5 out-of-combat skill stats in any order. Racial bonuses apply on top afterward.',
                rules: [
                    'You MUST use the exact numbers [5, 4, 3, 2, 1] — each assigned to one of Fitness, Cunning, Reason, Awareness, Presence.',
                    'Fitness -> Athletics, Riding.',
                    'Cunning -> Deception, Roguecraft, Stealth.',
                    'Reason -> Appraise, Artifice, Common Knowledge, Flight, History, Linguistics, Magic, Medicine, Religion.',
                    'Awareness -> Animal Husbandry, Insight, Perception, Survival.',
                    'Presence -> Art, Intimidation, Negotiation.',
                ],
                whatToExplainToPlayer: [
                    'Show the player the array [5, 4, 3, 2, 1] and which skills each Sub Stat governs (plus remind them which Sub Stat gets their racial +1!).',
                    'Ask how they want to assign 5, 4, 3, 2, and 1 across Fitness, Cunning, Reason, Awareness, and Presence.',
                ],
                howToSubmit: 'Call character_manage { action: "creation_step", draftId, step: "sub_stats", subStats: { fitness, cunning, reason, awareness, presence }, playerChoice: "<what the player said>" }.',
            };

        case 'derived_review':
            return {
                ...base,
                whatThisStepIs: 'Pause and review the character\'s Effective Main Stats, Effective Sub Stats (base + racial/ancestry bonuses), and computed Derived Stats before locking them in and moving to Breakthroughs.',
                rules: [
                    'HP = 20 + (Toughness x 10) | Mana = 6 + Power | AP = 4 | RP = 2 + Agility.',
                    'Evasion = 7 + Agility | Potency = 11 + Focus | Guard = Toughness (+ armor later) | Initiative = Agility | Save Bonus = Toughness.',
                    'If the player wants to adjust any stats or race bonuses, use creation_back instead of confirming!',
                ],
                whatToExplainToPlayer: [
                    'Show the player their complete Stat Summary (Base + Bonus = Final) and Derived Stats (HP, Mana, AP, RP, Evasion, Potency, Guard, Initiative, Save Bonus, Speed).',
                    'Ask them to confirm these stats look right (or tell you if they want to swap anything before moving to Step 3: Breakthroughs).',
                ],
                howToSubmit: 'Once the player confirms, call character_manage { action: "creation_step", draftId, step: "derived_review", confirmStats: true, playerChoice: "<player confirmed stats>" }. Or call creation_back to change stats.',
            };

        case 'breakthroughs':
            return {
                ...base,
                whatThisStepIs: 'Spend your starting 300 Creation Breakthrough EXP on pivotal traits, special training, or hidden powers.',
                rules: [
                    `Creation Breakthrough Pool: ${budgets.breakthroughPoolRemaining}/${budgets.breakthroughPoolTotal} EXP remaining.`,
                    ...(budgets.humanBonusExpTotal > 0
                        ? [`Human Bonus EXP: +${budgets.humanBonusExpTotal} shared EXP (spending over 300 draws from this bonus; remaining bonus carries into Classes).`]
                        : []),
                    'Creation pool EXP does NOT increase your Spirit Core.',
                    'IMPORTANT: Any unspent creation breakthrough EXP (from the 300 pool) is LOST when you leave Step 3!',
                    'Breakthroughs come BEFORE Classes because some affect later steps (e.g., Rich Parents +3000 Clim, Slow Starter -200 Class EXP, Arachne +2 Burden Limit, Organized Inventory +1 Burden, Wide Circuits +1 Max Mana).',
                    'This is an interactive shopping step: adding/removing a breakthrough STAYS on Step 3 until you pass confirmStep: true.',
                ],
                whatToExplainToPlayer: [
                    'Explain what Breakthroughs are, that the player has 300 creation-only EXP (unspent is lost after this step!), and highlight eligible options (use creation_status with query to browse more).',
                    'Ask which breakthrough(s) they want to add — or if they are ready to lock in Breakthroughs and move to Step 4: Classes.',
                ],
                howToSubmit: 'Browse with creation_status { draftId, query }. Add/remove with creation_step { draftId, step: "breakthroughs", addBreakthrough/removeBreakthrough, playerChoice }. Pass confirmStep: true when the player is ready to advance to Classes.',
            };

        case 'classes':
            return {
                ...base,
                whatThisStepIs: 'Spend your starting real EXP (1,000 base [+100 Human bonus, -200 Slow Starter]) and 3 Interlude Points (IP) to build your class kit — unlock classes, master Tier 1 classes to immediately enter Tier 2, mix multiple classes, buy extra Breakthroughs with real EXP (0 IP), or spend spare IP on Interlude Actions.',
                rules: [
                    `Real EXP: ${budgets.classExpRemaining}/${budgets.classExpBudget} EXP remaining | Interlude Points: ${budgets.ipRemaining}/${budgets.ipTotal} IP remaining | Projected Spirit Core: ${budgets.projectedSpiritCore} (Astra Resistance ${budgets.spiritCoreBreakdown.astraResistance}).`,
                    'LEVEL NUMBERING NOTE: Unlocking a class gives its Key Abilities (targetLevel: 0 in MCP, shown as "Level 1" on the web builder). Each ladder step 1-7 costs 100 EXP (targetLevel: 7 = Mastered, shown as "Level 8" on the web builder).',
                    'MASTERING A TIER 1 CLASS COSTS 800 EXP + 1 IP (100 unlock + 700 ladder). That leaves 200 EXP + 2 IP — EXACTLY enough to UNLOCK A TIER 2 CLASS (200 EXP + 1 IP, getting its Key Abilities) AND still have 1 spare IP for Job (+300 Clim) or Train (+25 EXP)!',
                    'YOU CAN ALSO SPEND REAL CLASS EXP ON EXTRA BREAKTHROUGHS right here in Step 4 using addBreakthrough (costs 0 IP, adds 1:1 to Spirit Core — e.g. Master a Tier 1 class for 800 EXP + buy a 200-EXP Breakthrough = 1,000 EXP, 1,000 Spirit Core)!',
                    'Step costs: Tier 1 unlock = 100 EXP + 1 IP | Tier 2 unlock = 200 EXP + 1 IP | Tier 3 unlock = 300 EXP + 1 IP | Ladder step = 100 EXP, 0 IP (Steps 1/3/5 = True Abilities; Step 2 = +5 Skill Points pooled into Step 5; Step 4 = Heart +1 Sub Stat; Step 6 = Soul +1 Main Stat; Step 7 = Ultimate/Secret Art -> Mastered).',
                    'Spirit Core rule: Every point of net real EXP spent in Step 4 (on classes OR extra breakthroughs; duplicate abilities are refunded!) adds 1:1 to Spirit Core. The free 300 creation breakthrough pool from Step 3 NEVER adds to Spirit Core.',
                    'Interactive step: unlocking/advancing/removing classes or adding Step-4 breakthroughs STAYS on Step 4 until you pass confirmStep: true.',
                ],
                whatToExplainToPlayer: [
                    `Explain clearly what their ${budgets.classExpBudget} EXP + ${budgets.ipTotal} IP can build: (1) Master 1 Tier 1 class (800 EXP, 1 IP) + unlock a Tier 2 class it qualifies for (200 EXP, 1 IP) + 1 spare IP; (2) Master 1 Tier 1 class (800 EXP) + spend 200 EXP on extra Breakthrough(s) (0 IP); or (3) Mix 2-3 Tier 1 classes for broader kits and extra Step 2 skill points.`,
                    'Use creation_status with targetClass (e.g. "chronomancer", "guardian"), buildGoal (e.g. "tank", "healer", "lightning"), or inspectClass to show the player real Tier 2 paths and exact abilities before they choose.',
                    'Ask which build direction / class(es) they want — do NOT auto-pick classes for them.',
                ],
                howToSubmit: 'Plan/inspect (read-only): creation_status { draftId, targetClass | buildGoal | inspectClass | query }. Modify: creation_step { draftId, step: "classes", unlockClass | advanceClass (+ targetLevel/heartChoice/soulChoice) | removeClass | addBreakthrough | removeBreakthrough | interludeAction, playerChoice }. Pass confirmStep: true when done.',
            };

        case 'skills':
            return {
                ...base,
                whatThisStepIs: 'Distribute all starting Skill Points (10 personal points + any bonus skill points earned from Class Step 2) across Lyrian\'s 21 Main Skills and/or narrower Expertises.',
                rules: [
                    `Skill Points available: ${budgets.skillPointsRemaining}/${budgets.skillPointsTotal} remaining (${budgets.skillPointsPersonal} personal + ${budgets.skillPointsFromClasses} from Class Step 2).`,
                    '1 skill point = +1 to a Main Skill, OR +2 points in a specific Expertise ({ skill, topic }, e.g. Athletics: Climbing or Survival: Forests).',
                    'Skill check formula: d20 + Affiliated Sub Stat + Main Skill + highest matching Expertise.',
                    'Caps at starting Spirit Core: Main Skills max 15, Expertises max 15, Artisan max 10, Gathering max 15 (no expertise).',
                    'Interactive step: submitting skills/expertises updates the draft and STAYS on Step 5 until you pass confirmStep: true.',
                ],
                whatToExplainToPlayer: [
                    `Tell the player they have ${budgets.skillPointsTotal} total skill points (${budgets.skillPointsPersonal} base + ${budgets.skillPointsFromClasses} from classes) and explain the 1-for-1 Main Skill vs 1-for-2 Expertise rule.`,
                    'Show the 5 Sub Stat skill groups alongside their effective Sub Stat values and ask where they want to invest their points.',
                ],
                howToSubmit: 'Call creation_step { draftId, step: "skills", skills: { athletics: 4, ... }, expertises: [{ skill: "stealth", topic: "urban shadows", points: 4 }], confirmStep?: true, playerChoice: "<what the player chose>" }.',
            };

        case 'equipment':
            return {
                ...base,
                whatThisStepIs: 'Buy starting weapons, armor, containers, kits, and adventuring gear using your starting Clim, and organize items between Combat Ready gear and non-combat storage (Backpack, Mount/Saddlebags, Airship).',
                rules: [
                    `Clim Budget: ${budgets.climRemaining}/${budgets.climTotal} Clim remaining | Combat Burden: ${budgets.combatBurden}/${budgets.burdenLimit}${budgets.overBurdenLimit ? ' (OVER LIMIT — ROOTED!)' : ''} | Pack: ${budgets.burdenSummary.zones.pack.itemCount} item(s) | Mount: ${budgets.burdenSummary.zones.mount.itemCount} | Airship: ${budgets.burdenSummary.zones.airship.itemCount}.`,
                    'STORAGE ZONES (RB §Burden): Only items in "combat" count toward Combat Burden (going over Burden Limit inflicts Rooted!). Items stored in "pack" (Backpack), "mount" (Saddlebags/Cart), or "airship" contribute 0 Combat Burden, but retrieving them in combat takes 4 AP.',
                    'CONTAINERS: Buy a Backpack (50 Clim, 0 Burden) or Adventurer\'s Kit (100 Clim, 1 Burden — includes a Backpack + rope/torches/bedroll + holds up to 5 burden of Adventuring Essentials combat-ready for 0 burden!) to unlock non-combat pack storage. Mounts/Carts unlock saddlebag storage; Material Bags add +2,000 material capacity.',
                    'KITS RULE: A kit carried in "combat" counts toward Combat Burden and is usable; a kit stored in "pack"/"mount"/"airship" has 0 Burden and cannot be used while stored (4 AP to retrieve).',
                    'MATERIALS RULE: Materials carry 0 Burden in any zone and cap at 1,000 units per distinct material.',
                    'ARMOR & SHIELDS: Equipping armor/shields in "combat" immediately updates your Guard, Evasion, Initiative, and Block Value in Derived Stats! (Story artifacts — Divine Arms, Astra Relics — cannot be bought at creation.)',
                    'FULL CART EDITING: Use addItem (with quantity, storageZone, equipped), removeItem (partial or full quantity — refunds Clim), moveItem (move between combat/pack/mount/airship or toggle equipped), or clearEquipment: true. Step stays open until confirmStep: true.',
                ],
                whatToExplainToPlayer: [
                    `Tell the player their Clim budget (${budgets.climRemaining} Clim remaining), Burden Limit (${budgets.burdenLimit}), and how Combat Burden vs Backpack/Mount/Airship storage works (4 AP to retrieve from pack).`,
                    'Suggest starting essentials (weapon, armor/shield if relevant, Backpack or Adventurer\'s Kit, potions/kits) matching their classes — browse with creation_status { draftId, query, filterCategory }.',
                    'Ask what gear they want to buy, remove, or stow in their backpack — or if they are ready for Step 7: Review.',
                ],
                howToSubmit: 'Browse: creation_status { draftId, query, filterCategory }. Edit cart: creation_step { draftId, step: "equipment", addItem | removeItem | moveItem (+ storageZone: "combat"|"pack"|"mount"|"airship", equipped?) | clearEquipment, quantity?, playerChoice }. Pass confirmStep: true when ready for Step 7 Review.',
            };

        case 'review':
            return {
                ...base,
                whatThisStepIs: 'Final review! Set the character\'s Name (and optional background, alignment, gender) and show the COMPLETE character sheet to the player for final approval.',
                rules: [
                    'A character name is required before committing.',
                    'You MUST show the complete assembled sheet (Race, Stats, Derived Stats, Spirit Core, Breakthroughs, Classes, Skills, Equipment, Clim, Burden) to the player first.',
                    'ONLY call creation_commit { draftId, playerConfirmedSheet: true } AFTER the player explicitly approves the sheet!',
                    'If the player wants to change anything from an earlier step, use creation_back { draftId, targetStep }.',
                ],
                whatToExplainToPlayer: [
                    'Present the complete character sheet summary cleanly.',
                    'Ask for their character\'s Name (and optional background/bio) if not yet set, and ask for explicit confirmation to finalize and save the character into the campaign.',
                ],
                howToSubmit: 'Update identity with creation_step { draftId, step: "review", name, background?, alignment?, gender?, playerChoice }. Once the player confirms the complete sheet, call creation_commit { draftId, playerConfirmedSheet: true }.',
            };
    }
}

function buildStepOptions(
    step: LyrianCreationStep,
    state: LyrianCreationDraftState,
    browse?: { query?: string; category?: string; limit?: number },
): Record<string, unknown> {
    const catalog = getLyrianCatalog();
    const query = browse?.query?.trim().toLowerCase() ?? '';
    const limit = Math.min(Math.max(browse?.limit ?? 25, 1), 60);

    switch (step) {
        case 'race': {
            const races = [...catalog.primaryRaces]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((r: LyrianPrimaryRace) => ({
                    slug: r.slug,
                    name: r.name,
                    statBonusesText: r.attributesText,
                    proficienciesText: r.proficienciesText,
                    size: r.size,
                    lifespan: r.lifespan,
                    extraCreationBonus: r.slug === 'human' ? '+100 Bonus EXP (shared between Breakthroughs & Classes)' : null,
                    step1bFollowUp:
                        r.slug === 'human'
                            ? 'Choose 1 Main Stat (+1) and 1 Sub Stat (+1)'
                            : r.slug === 'demon'
                                ? 'Choose a Demon House (grants unique ability) and optional Demon Clan'
                                : `Choose a ${r.name} Ancestry (subrace)`,
                    summary: summarizeText(r.description, 220),
                }));
            return { primaryRaces: races };
        }

        case 'race_detail': {
            if (state.primaryRace === 'human') {
                return {
                    mode: 'human_bonus',
                    mainStatChoices: [
                        { stat: 'power', effect: 'Damage dealt + Max Mana (6 + Power)' },
                        { stat: 'focus', effect: 'Accuracy + Potency / Save DCs (11 + Focus)' },
                        { stat: 'agility', effect: 'Evasion (7 + Agility), RP (2 + Agility), Initiative' },
                        { stat: 'toughness', effect: 'Max HP (20 + Toughness x 10), Guard, Save Bonus' },
                    ],
                    subStatChoices: [
                        { stat: 'fitness', skills: ['Athletics', 'Riding'] },
                        { stat: 'cunning', skills: ['Deception', 'Roguecraft', 'Stealth'] },
                        { stat: 'reason', skills: ['Appraise', 'Artifice', 'Common Knowledge', 'Flight', 'History', 'Linguistics', 'Magic', 'Medicine', 'Religion'] },
                        { stat: 'awareness', skills: ['Animal Husbandry', 'Insight', 'Perception', 'Survival'] },
                        { stat: 'presence', skills: ['Art', 'Intimidation', 'Negotiation'] },
                    ],
                };
            }
            if (state.primaryRace === 'demon') {
                const demonRace = findLyrianPrimaryRace('demon');
                const houses = DEMON_HOUSES.map((h) => {
                    const ab = findLyrianAbility(h.abilitySlug);
                    return {
                        id: h.id,
                        name: h.name,
                        abilitySlug: h.abilitySlug,
                        abilityName: ab?.name ?? prettifyLyrianToken(h.abilitySlug),
                        abilitySummary: ab ? summarizeText(ab.description, 160) : '',
                    };
                });
                const clans = (demonRace?.clans ?? []).map((c) => ({
                    slug: c.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
                    name: c,
                }));
                return { mode: 'demon_house_and_clan', demonHouses: houses, demonClans: clans };
            }
            const race = findLyrianPrimaryRace(state.primaryRace ?? '');
            const ancestries = catalog.ancestries
                .filter((a) => race && normalizedLookup(a.primaryRace) === normalizedLookup(race.name))
                .filter((a) => !query || a.name.toLowerCase().includes(query) || a.description.toLowerCase().includes(query))
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((a) => ({
                    slug: a.slug,
                    name: a.name,
                    size: a.size,
                    lifespan: a.lifespan,
                    traits: resolveTraitNames(a).map((t) => ({ name: t.name, summary: summarizeText(t.description, 140) })),
                    specialEffects: [
                        ...(ANCESTRY_STAT_MODS[a.slug] ? ['Tiny Pixie: -2 Toughness, +2 Agility'] : []),
                        ...(ANCESTRY_BASE_SPEED[a.slug] ? [`Fast Runner: ${ANCESTRY_BASE_SPEED[a.slug]}ft base speed`] : []),
                        ...(ANCESTRY_ELEMENTAL_MAP[a.slug] ? [`Innate Elemental Mastery: ${ANCESTRY_ELEMENTAL_MAP[a.slug]}`] : []),
                        ...(a.slug === 'ryujin' ? [`Requires choosing 1 Elemental Mastery from: ${RYUJIN_ELEMENT_OPTIONS.join(', ')}`] : []),
                    ],
                    summary: summarizeText(a.description, 160),
                }));
            return {
                mode: 'ancestry',
                primaryRace: race?.name ?? state.primaryRace,
                count: ancestries.length,
                ancestries,
                ...(state.primaryRace === 'youkai' ? { ryujinElementalOptions: [...RYUJIN_ELEMENT_OPTIONS] } : {}),
            };
        }

        case 'main_stats': {
            const { mainBonuses } = computeRaceAndAncestryBonuses(state);
            return {
                arrayToAssign: [...LYRIAN_MAIN_STAT_ARRAY],
                stats: [
                    { key: 'power', name: 'Power', racialBonus: mainBonuses.power ?? 0, controls: 'Attack damage + Max Mana (6 + Power)' },
                    { key: 'focus', name: 'Focus', racialBonus: mainBonuses.focus ?? 0, controls: 'Attack accuracy + Potency / Save DCs (11 + Focus)' },
                    { key: 'agility', name: 'Agility', racialBonus: mainBonuses.agility ?? 0, controls: 'Evasion (7 + Agility), RP (2 + Agility), Initiative' },
                    { key: 'toughness', name: 'Toughness', racialBonus: mainBonuses.toughness ?? 0, controls: 'Max HP (20 + Toughness x 10), Guard, Save Bonus' },
                ],
            };
        }

        case 'sub_stats': {
            const { subBonuses } = computeRaceAndAncestryBonuses(state);
            return {
                arrayToAssign: [...LYRIAN_SUB_STAT_ARRAY],
                stats: LYRIAN_SUB_STATS.map((subStat) => ({
                    key: subStat,
                    name: prettifyLyrianToken(subStat),
                    racialBonus: subBonuses[subStat] ?? 0,
                    governsSkills: LYRIAN_MAIN_SKILLS
                        .filter((sk) => LYRIAN_MAIN_SKILL_SUBSTAT[sk] === subStat)
                        .map((sk) => prettifyLyrianToken(sk)),
                })),
            };
        }

        case 'derived_review': {
            const { effectiveMainStats, effectiveSubStats, statBonusSources, derivedStats } = computeEffectiveStats(state);
            return {
                baseMainStats: state.baseMainStats,
                baseSubStats: state.baseSubStats,
                statBonusSources,
                effectiveMainStats,
                effectiveSubStats,
                derivedStats,
            };
        }

        case 'breakthroughs': {
            const budgets = computeDraftBudgets(state);
            const maxSpendable = budgets.breakthroughPoolRemaining + Math.max(0, budgets.humanBonusExpTotal - budgets.humanBonusSpentOnBreakthroughs);
            const ownedSlugs = new Set(state.breakthroughs.map((b) => b.slug));
            const matching = catalog.breakthroughs
                .filter((bt) => {
                    if (query && !bt.name.toLowerCase().includes(query) && !bt.description.toLowerCase().includes(query)) {
                        return false;
                    }
                    const elig = checkBreakthroughEligibility(bt, state);
                    return elig.eligible;
                })
                .map((bt) => {
                    const cost = nextBreakthroughCost(state, bt);
                    return {
                        slug: bt.slug,
                        name: bt.name,
                        cost,
                        affordable: cost <= maxSpendable && (bt.repeatable || !ownedSlugs.has(bt.slug)),
                        repeatable: bt.repeatable,
                        alreadyTaken: ownedSlugs.has(bt.slug),
                        requirements: bt.requirements || 'None',
                        summary: summarizeText(bt.description, 160),
                    };
                })
                .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));

            return {
                totalEligible: matching.length,
                showing: Math.min(matching.length, limit),
                query: query || null,
                maxSpendableExp: maxSpendable,
                breakthroughs: matching.slice(0, limit),
                selectedBreakthroughs: state.breakthroughs,
            };
        }

        case 'classes': {
            const budgets = computeDraftBudgets(state);
            const reqCtx = buildRequirementContextFromDraft(state);
            const ownedSlugs = new Set(state.classes.map((c) => c.slug));
            const tierFilter = browse?.category ? Number(browse.category.replace(/^t/i, '')) : undefined;

            const matching = catalog.classes
                .filter((klass) => {
                    if (tierFilter && [1, 2, 3].includes(tierFilter) && klass.tier !== tierFilter) return false;
                    if (!tierFilter && !query && klass.tier !== 1 && !ownedSlugs.has(klass.slug)) {
                        // Default view shows Tier 1 + any Tier 2/3 whose prerequisites are already met!
                        const reqCheck = evaluateClassRequirements(klass.requirements, reqCtx);
                        if (!reqCheck.met) return false;
                    }
                    if (query) {
                        const haystack = `${klass.name} ${klass.role1} ${klass.role2 ?? ''} ${klass.description}`.toLowerCase();
                        if (!haystack.includes(query)) return false;
                    }
                    return true;
                })
                .map((klass) => {
                    const reqCheck = evaluateClassRequirements(klass.requirements, reqCtx);
                    const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
                    const ladderLength = lyrianClassLadderLength(klass);
                    const unlockCostExp = klass.tier * EXP_PER_CLASS_TIER;
                    return {
                        slug: klass.slug,
                        name: klass.name,
                        tier: klass.tier,
                        role: klass.role2 ? `${klass.role1} / ${klass.role2}` : klass.role1,
                        difficulty: klass.difficulty,
                        unlockCostExp,
                        unlockCostIp: 1,
                        stepCostExp: LYRIAN_CLASS_STEP_EXP_COST,
                        ladderLength,
                        costToMaster: unlockCostExp + ladderLength * LYRIAN_CLASS_STEP_EXP_COST,
                        requirements: klass.requirements || 'None',
                        requirementsMet: reqCheck.met,
                        heartOptions,
                        soulOptions,
                        alreadyOwned: ownedSlugs.has(klass.slug),
                        ...(klass.tier === 1 ? { masteringUnlocksTier2: getTier2UpgradesForTier1(klass) } : {}),
                        summary: summarizeText(klass.description, 150),
                    };
                })
                .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));

            const buildPatterns = buildStartingBuildPatterns(budgets.classExpBudget, budgets.ipTotal);
            const remainingBudgetSuggestions = buildRemainingBudgetSuggestions(state, budgets);

            return {
                totalMatching: matching.length,
                showing: Math.min(matching.length, limit),
                query: query || null,
                budgets: {
                    expRemaining: budgets.classExpRemaining,
                    expBudget: budgets.classExpBudget,
                    ipRemaining: budgets.ipRemaining,
                    ipTotal: budgets.ipTotal,
                    projectedSpiritCore: budgets.projectedSpiritCore,
                    duplicateAbilityRefunds: budgets.duplicateAbilityRefunds,
                },
                buildPatterns,
                remainingBudgetSuggestions,
                classes: matching.slice(0, limit),
                selectedClasses: state.classes,
                step4ExpBreakthroughs: state.breakthroughs.filter((b) => b.pool === 'exp'),
                interludeActions: Object.values(CREATION_INTERLUDE_ACTIONS),
                selectedInterludeActions: state.interludeActions,
            };
        }

        case 'skills': {
            const { effectiveSubStats } = computeEffectiveStats(state);
            const budgets = computeDraftBudgets(state);
            const groups = LYRIAN_SUB_STATS.map((subStat: LyrianSubStat) => ({
                subStat,
                subStatName: prettifyLyrianToken(subStat),
                subStatValue: effectiveSubStats?.[subStat] ?? 0,
                skills: LYRIAN_MAIN_SKILLS
                    .filter((sk) => LYRIAN_MAIN_SKILL_SUBSTAT[sk] === subStat)
                    .map((sk) => ({
                        id: sk,
                        name: prettifyLyrianToken(sk),
                        invested: state.skills[sk] ?? 0,
                        currentTotalBonus: (effectiveSubStats?.[subStat] ?? 0) + (state.skills[sk] ?? 0),
                    })),
            }));
            return {
                skillPointsPersonal: budgets.skillPointsPersonal,
                skillPointsFromClasses: budgets.skillPointsFromClasses,
                skillPointsTotal: budgets.skillPointsTotal,
                skillPointsSpent: budgets.skillPointsSpent,
                skillPointsRemaining: budgets.skillPointsRemaining,
                expertiseRule: '1 skill point = +1 Main Skill OR +2 Expertise points in a narrow topic ({ skill, topic, points }).',
                skillGroups: groups,
                currentExpertises: state.expertises,
            };
        }

        case 'equipment': {
            const budgets = computeDraftBudgets(state);
            const hits = searchLyrianItems({
                query: query || undefined,
                itemType: browse?.category || undefined,
                limit: limit + 10,
            })
                .filter((h) => h.type !== 'Divine Arms' && h.type !== 'Astra Relic' && h.subType !== 'Mods')
                .slice(0, limit)
                .map((h) => {
                    const cost = h.clim ?? 0;
                    const full = findLyrianItem(h.slug);
                    return {
                        slug: h.slug,
                        name: h.name,
                        type: h.type,
                        subType: h.subType,
                        cost,
                        costText: h.costText,
                        burden: h.burden ?? 0,
                        affordable: cost <= budgets.climRemaining,
                        summary: full ? summarizeText(full.description, 120) : '',
                    };
                });
            const starterContainers = STARTER_CONTAINER_SLUGS
                .map((slug) => findLyrianItem(slug))
                .filter((item): item is NonNullable<typeof item> => Boolean(item))
                .map((item) => {
                    const engineItem = toEngineLyrianItem(item);
                    const cost = item.cost ?? 0;
                    return {
                        slug: item.slug,
                        name: item.name,
                        type: item.type,
                        subType: item.subType,
                        cost,
                        burden: resolveLyrianBurden(engineItem),
                        affordable: cost <= budgets.climRemaining,
                        summary: summarizeText(item.description, 150),
                    };
                });

            return {
                climRemaining: budgets.climRemaining,
                climTotal: budgets.climTotal,
                combatBurden: budgets.combatBurden,
                burdenLimit: budgets.burdenLimit,
                overBurdenLimit: budgets.overBurdenLimit,
                burdenSummary: budgets.burdenSummary,
                containersOwned: budgets.containersOwned,
                containerWarnings: budgets.containerWarnings,
                storageZones: [
                    { zone: 'combat', combatBurden: 'Counts toward Burden Limit', retrieveApCost: 0, note: 'Worn armor, wielded weapons, belt potions, carried kits.' },
                    { zone: 'pack', combatBurden: '0 Combat Burden', retrieveApCost: LYRIAN_PACK_RETRIEVE_AP_COST, note: 'Stored in Backpack / Adventurer\'s Kit / Winged Backpack. Kits stored here cannot be used until retrieved (4 AP).' },
                    { zone: 'mount', combatBurden: '0 Combat Burden', retrieveApCost: LYRIAN_PACK_RETRIEVE_AP_COST, note: 'Stored in saddlebags or cart on a Mount.' },
                    { zone: 'airship', combatBurden: '0 Combat Burden', retrieveApCost: LYRIAN_PACK_RETRIEVE_AP_COST, note: 'Left aboard an Airship (usually inaccessible during field combat).' },
                ],
                starterContainers,
                categories: ['Equipment', 'Adventuring Essentials', 'Alchemy', 'Artifice', 'Crafting', 'Mount', 'Talisman'],
                query: query || null,
                category: browse?.category ?? null,
                items: hits,
                cart: state.equipment,
            };
        }

        case 'review': {
            const { effectiveMainStats, effectiveSubStats, statBonusSources, derivedStats } = computeEffectiveStats(state);
            const budgets = computeDraftBudgets(state);
            const race = state.primaryRace ? findLyrianPrimaryRace(state.primaryRace) : undefined;
            const ancestry = state.ancestry ? findLyrianAncestry(state.ancestry) : undefined;
            const clan = race && state.ancestry ? findLyrianClan(race, state.ancestry) : undefined;
            const demonHouse = state.demonHouse ? DEMON_HOUSES.find((h) => h.id === state.demonHouse) : undefined;

            return {
                readyToCommit: Boolean(state.name?.trim()),
                missingBeforeCommit: state.name?.trim() ? [] : ['name'],
                characterPreview: {
                    name: state.name ?? state.workingName ?? '(Unnamed — ask player for a name!)',
                    background: state.background ?? null,
                    alignment: state.alignment ?? null,
                    gender: state.gender ?? null,
                    race: race?.name ?? state.primaryRace,
                    ancestry: ancestry?.name ?? clan?.name ?? null,
                    demonHouse: demonHouse ? { id: demonHouse.id, name: demonHouse.name, ability: findLyrianAbility(demonHouse.abilitySlug)?.name ?? demonHouse.abilitySlug } : null,
                    elementalMastery: state.elementalMastery ?? null,
                    effectiveMainStats,
                    effectiveSubStats,
                    statBonusSources,
                    derivedStats,
                    spiritCore: budgets.projectedSpiritCore,
                    expRemaining: budgets.classExpRemaining,
                    interludePointsRemaining: budgets.ipRemaining,
                    climRemaining: budgets.climRemaining,
                    combatBurden: budgets.combatBurden,
                    burdenLimit: budgets.burdenLimit,
                    breakthroughs: state.breakthroughs,
                    classes: state.classes,
                    interludeActions: state.interludeActions,
                    skills: state.skills,
                    expertises: state.expertises,
                    equipment: state.equipment,
                },
            };
        }
    }
}

function buildPacingBlock(step: LyrianCreationStep, state: LyrianCreationDraftState, budgets: DraftBudgetSummary) {
    const meta = STEP_META[step];
    const idx = stepIndex(step);
    const nextStep = idx < LYRIAN_CREATION_STEPS.length - 1 ? LYRIAN_CREATION_STEPS[idx + 1] : 'commit';

    const promptMap: Record<LyrianCreationStep, string> = {
        race: 'Ask the player which of the 5 Primary Races they want to play (Human, Demon, Chimera, Fae, or Youkai). Wait for their reply.',
        race_detail:
            state.primaryRace === 'human'
                ? 'Ask the player to choose 1 Main Stat (+1) and 1 Sub Stat (+1) for Human Versatility. Wait for their reply.'
                : state.primaryRace === 'demon'
                    ? 'Ask the player which Demon House (and optional Demon Clan) they choose. Wait for their reply.'
                    : `Ask the player which ${findLyrianPrimaryRace(state.primaryRace ?? '')?.name ?? 'race'} Ancestry they want. Wait for their reply.`,
        main_stats: 'Ask the player how they want to assign [5, 4, 4, 3] across Power, Focus, Agility, and Toughness. Wait for their reply.',
        sub_stats: 'Ask the player how they want to assign [5, 4, 3, 2, 1] across Fitness, Cunning, Reason, Awareness, and Presence. Wait for their reply.',
        derived_review: 'Show the player their effective stats and computed Derived Stats (HP, Mana, AP, RP, Evasion, Potency, Guard, Initiative, Save Bonus, Speed) and ask them to confirm before moving to Breakthroughs. Wait for their reply.',
        breakthroughs: `Show the player their Breakthrough budget (${budgets.breakthroughPoolRemaining}/${budgets.breakthroughPoolTotal} creation EXP remaining — unspent pool EXP is lost after this step!) and ask what Breakthrough(s) they want or if they are ready for Step 4: Classes. Wait for their reply.`,
        classes: `Show the player their Class budget (${budgets.classExpRemaining} EXP, ${budgets.ipRemaining} IP remaining) and selected classes, and ask what class(es), ladder levels, or interlude actions they want — or if they are ready for Step 5: Skills. Wait for their reply.`,
        skills: `Show the player their Skill Points (${budgets.skillPointsRemaining}/${budgets.skillPointsTotal} remaining; 1 pt = +1 skill or +2 expertise) and ask how they want to allocate them — or if they are ready for Step 6: Equipment. Wait for their reply.`,
        equipment: `Show the player their Equipment budget (${budgets.climRemaining}/${budgets.climTotal} Clim, Burden ${budgets.combatBurden}/${budgets.burdenLimit}) and ask what starting gear they want to buy — or if they are ready for Step 7: Review. Wait for their reply.`,
        review: state.name?.trim()
            ? `Show the player the COMPLETE character sheet for "${state.name}" and ask for their final confirmation before calling creation_commit. Wait for their reply.`
            : 'Show the player the complete character sheet preview, ask for their character\'s Name (and optional background) and final confirmation before calling creation_commit. Wait for their reply.',
    };

    return {
        stopAndAskPlayer: true,
        doNotAutoFill: true,
        doNotChainSteps: true,
        currentStep: step,
        stepNumber: meta.stepNumber,
        totalSteps: 7,
        phaseLabel: meta.phaseLabel,
        nextStep,
        promptForPlayer: promptMap[step],
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// BUILD PLANNING & CATALOG INSPECTION HELPERS (Read-only LLM aids)
// ═══════════════════════════════════════════════════════════════════════════

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Return Tier 2 classes whose requirements text mentions mastering this Tier 1 class. */
function getTier2UpgradesForTier1(t1Class: LyrianClass): Array<{ slug: string; name: string; role: string; unlockCostExp: number }> {
    const catalog = getLyrianCatalog();
    const pattern = new RegExp(`\\b${escapeRegex(t1Class.name)}\\b`, 'i');
    return catalog.classes
        .filter((c) => c.tier === 2 && pattern.test(c.requirements))
        .map((c) => ({
            slug: c.slug,
            name: c.name,
            role: c.role2 ? `${c.role1} / ${c.role2}` : c.role1,
            unlockCostExp: c.tier * EXP_PER_CLASS_TIER,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function buildStartingBuildPatterns(classExpBudget: number, ipTotal: number) {
    const patterns: Array<{
        pattern: string;
        costSummary: string;
        howItWorks: string;
        feasibleWithCurrentBudget: boolean;
    }> = [
        {
            pattern: 'Tier 2 Specialist (Master T1 + Unlock T2)',
            costSummary: '800 EXP (Master T1, 1 IP) + 200 EXP (Unlock T2, 1 IP) = 1,000 EXP, 2 IP (+ 1 spare IP)',
            howItWorks: 'Mastering a Tier 1 class costs 100 unlock + 7x100 ladder = 800 EXP (targetLevel: 7). That leaves 200 EXP to immediately unlock any Tier 2 class it qualifies for (targetLevel: 0, granting its Key Abilities — "Level 1" on the web builder), with 1 IP left for Job (+300 Clim) or Train (+25 EXP).'
                + (classExpBudget >= 1100 ? ' With your 1,100 EXP (Human bonus), you can even buy Step 1 of that Tier 2 class!' : ''),
            feasibleWithCurrentBudget: classExpBudget >= 1000 && ipTotal >= 2,
        },
        {
            pattern: 'Mastered T1 + Extra Breakthrough (Real EXP)',
            costSummary: '800 EXP (Master T1, 1 IP) + 200 EXP (Breakthrough, 0 IP) = 1,000 EXP, 1 IP (+ 2 spare IP)',
            howItWorks: 'You can spend part of your Step 4 starting EXP on extra Breakthroughs using addBreakthrough (0 IP, adds 1:1 to Spirit Core) — e.g. Master a Tier 1 class for 800 EXP and buy a 200-EXP Breakthrough (or two 100-EXP Breakthroughs), leaving 2 IP for Job/Train!',
            feasibleWithCurrentBudget: classExpBudget >= 800 && ipTotal >= 1,
        },
        {
            pattern: 'Dual-Class Hybrid (Two Tier 1 Classes)',
            costSummary: 'e.g. T1 Class A to L4 (500 EXP, 1 IP) + T1 Class B to L4 (500 EXP, 1 IP) = 1,000 EXP, 2 IP (+ 1 spare IP)',
            howItWorks: 'Two Tier 1 classes at internal level 4 each give two Key Ability kits, BOTH Step 2 skill grants (+10 bonus skill points for Step 5!), and BOTH Step 4 Heart (+1 Sub Stat) bonuses.',
            feasibleWithCurrentBudget: classExpBudget >= 800 && ipTotal >= 2,
        },
        {
            pattern: 'Tri-Class / Broad Foundation (Three Tier 1 Classes)',
            costSummary: '300 EXP (3 unlocks, 3 IP) + 7 ladder steps (700 EXP) = 1,000 EXP, 3 IP',
            howItWorks: 'Three Tier 1 classes (e.g. L3 + L2 + L2) grant three Key Ability kits and up to +15 bonus skill points from three Step 2 grants.',
            feasibleWithCurrentBudget: classExpBudget >= 800 && ipTotal >= 3,
        },
    ];
    return patterns;
}

function buildRemainingBudgetSuggestions(state: LyrianCreationDraftState, budgets: DraftBudgetSummary) {
    const catalog = getLyrianCatalog();
    const reqCtx = buildRequirementContextFromDraft(state);
    const ownedClassSlugs = new Set(state.classes.map((c) => c.slug));
    const ownedBtSlugs = new Set(state.breakthroughs.map((b) => b.slug));

    const masteredNames = state.classes
        .map((c) => {
            const klass = findLyrianClass(c.slug);
            return klass && c.targetLevel >= lyrianClassLadderLength(klass) ? klass.name : null;
        })
        .filter((n): n is string => n !== null);
    const matchesMastered = (reqText: string) =>
        masteredNames.some((name) => new RegExp(`\\b${escapeRegex(name)}\\b`, 'i').test(reqText));

    const unlockedTier2Affordable = budgets.ipRemaining >= 1 && budgets.classExpRemaining >= 200
        ? catalog.classes
            .filter((c) => c.tier === 2 && !ownedClassSlugs.has(c.slug))
            .filter((c) => evaluateClassRequirements(c.requirements, reqCtx).met)
            .map((c) => ({
                slug: c.slug,
                name: c.name,
                role: c.role2 ? `${c.role1} / ${c.role2}` : c.role1,
                unlockCostExp: 200,
                unlockCostIp: 1,
                unlockedByMastery: matchesMastered(c.requirements),
            }))
            .sort((a, b) => Number(b.unlockedByMastery) - Number(a.unlockedByMastery) || a.name.localeCompare(b.name))
            .slice(0, 12)
        : [];

    const affordableExtraBreakthroughs = budgets.classExpRemaining >= 100
        ? catalog.breakthroughs
            .filter((bt) => (bt.repeatable || !ownedBtSlugs.has(bt.slug)) && checkBreakthroughEligibility(bt, state).eligible)
            .map((bt) => ({ slug: bt.slug, name: bt.name, cost: nextBreakthroughCost(state, bt), summary: summarizeText(bt.description, 100) }))
            .filter((bt) => bt.cost > 0 && bt.cost <= budgets.classExpRemaining)
            .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name))
            .slice(0, 8)
        : [];

    const options: string[] = [];
    if (unlockedTier2Affordable.length > 0) {
        options.push(
            `Unlock a Tier 2 class you NOW qualify for (200 EXP + 1 IP, internal level 0 / Key Abilities): ${unlockedTier2Affordable.slice(0, 6).map((c) => c.name).join(', ')}${unlockedTier2Affordable.length > 6 ? `, +${unlockedTier2Affordable.length - 6} more` : ''}.`,
        );
    }
    if (budgets.classExpRemaining >= 100) {
        options.push(
            `Spend up to ${budgets.classExpRemaining} remaining real EXP on extra Breakthrough(s) right here in Step 4 using addBreakthrough (0 IP, adds 1:1 to Spirit Core).`,
        );
    }
    if (budgets.classExpRemaining >= 100 && state.classes.some((c) => c.targetLevel < 7)) {
        options.push(`Advance an owned class further along its 1-7 ladder (100 EXP per step, 0 IP).`);
    }
    if (budgets.ipRemaining >= 1 && budgets.classExpRemaining >= 100) {
        options.push(`Unlock another Tier 1 class (100 EXP + 1 IP) and invest remaining EXP into its ladder.`);
    }
    if (budgets.ipRemaining >= 1) {
        options.push(`Spend ${budgets.ipRemaining} spare Interlude Point(s) on Job (+300 Clim each) or Train (+25 EXP each).`);
    }

    return {
        expRemaining: budgets.classExpRemaining,
        ipRemaining: budgets.ipRemaining,
        summaryHints: options,
        unlockedTier2Affordable,
        affordableExtraBreakthroughs,
    };
}

function formatAbilityCostShort(ab: { apCost: number | string | null; rpCost: number | string | null; manaCost: number | string | null; otherCosts: string }): string {
    const parts: string[] = [];
    if (ab.manaCost !== null && `${ab.manaCost}`.trim() !== '') parts.push(`${ab.manaCost} MP`);
    if (ab.apCost !== null && `${ab.apCost}`.trim() !== '') parts.push(`${ab.apCost} AP`);
    if (ab.rpCost !== null && `${ab.rpCost}`.trim() !== '') parts.push(`${ab.rpCost} RP`);
    if (ab.otherCosts?.trim()) parts.push(ab.otherCosts.trim());
    return parts.join(' · ') || 'Passive / Free';
}

function resolveClassDetails(klass: LyrianClass) {
    const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
    const ladderLength = lyrianClassLadderLength(klass);
    const unlockCostExp = klass.tier * EXP_PER_CLASS_TIER;
    const keyAbilities = klass.keyAbilityIds.map((id) => {
        const ka = findLyrianKeyAbility(id);
        if (!ka) return { id, name: id, benefits: [] as string[], associatedAbility: null };
        const assoc = ka.associatedAbilityId ? findLyrianAbility(ka.associatedAbilityId) : undefined;
        return {
            slug: ka.slug,
            name: ka.name,
            benefits: ka.benefits,
            associatedAbility: assoc ? { name: assoc.name, cost: formatAbilityCostShort(assoc), description: assoc.description } : null,
        };
    });

    const resolveStepAb = (id: string | null) => {
        if (!id) return null;
        const ab = findLyrianAbility(id);
        return ab ? { slug: ab.slug, name: ab.name, cost: formatAbilityCostShort(ab), description: ab.description } : { id };
    };

    const ladder = [
        { internalLevel: 1, webLevel: 2, kind: 'ability', expCost: 100, ability: resolveStepAb(klass.progression.step1AbilityId) },
        { internalLevel: 2, webLevel: 3, kind: 'skills', expCost: 100, text: klass.progression.step2SkillsText, skillPointsGranted: parseStep2SkillPoints(klass) },
        { internalLevel: 3, webLevel: 4, kind: 'ability', expCost: 100, ability: resolveStepAb(klass.progression.step3AbilityId) },
        { internalLevel: 4, webLevel: 5, kind: 'heart', expCost: 100, text: klass.progression.step4HeartText, heartOptions },
        { internalLevel: 5, webLevel: 6, kind: 'ability', expCost: 100, ability: resolveStepAb(klass.progression.step5AbilityId) },
        { internalLevel: 6, webLevel: 7, kind: 'soul', expCost: 100, text: klass.progression.step6SoulText, soulOptions },
        { internalLevel: 7, webLevel: 8, kind: 'ultimate', expCost: 100, ability: resolveStepAb(klass.progression.step7UltimateAbilityId) },
    ];

    return {
        slug: klass.slug,
        name: klass.name,
        tier: klass.tier,
        role: klass.role2 ? `${klass.role1} / ${klass.role2}` : klass.role1,
        difficulty: klass.difficulty,
        requirements: klass.requirements || 'None',
        unlockCostExp,
        unlockCostIp: 1,
        costToMaster: unlockCostExp + ladderLength * LYRIAN_CLASS_STEP_EXP_COST,
        ladderLength,
        description: klass.description,
        guide: klass.guide || null,
        keyAbilities,
        ladder,
        ...(klass.tier === 1 ? { masteringUnlocksTier2: getTier2UpgradesForTier1(klass) } : {}),
    };
}

function resolveBreakthroughDetails(bt: LyrianBreakthrough, state: LyrianCreationDraftState) {
    const linked = bt.abilityId ? findLyrianAbility(bt.abilityId) : undefined;
    const elig = checkBreakthroughEligibility(bt, state);
    return {
        slug: bt.slug,
        name: bt.name,
        cost: nextBreakthroughCost(state, bt),
        repeatable: bt.repeatable,
        requirements: bt.requirements || 'None',
        eligibleForDraft: elig.eligible,
        ineligibleReason: elig.reason ?? null,
        description: bt.description,
        linkedAbility: linked ? { name: linked.name, cost: formatAbilityCostShort(linked), description: linked.description } : null,
        buyingNote: 'Can be bought in Step 3 with the free 300 creation breakthrough pool (+0 Spirit Core), OR in Step 4 with real Class EXP (0 IP, adds 1:1 to Spirit Core).',
    };
}

function planBuildForTargetClass(targetQuery: string, state: LyrianCreationDraftState) {
    const klass = findLyrianClass(targetQuery);
    if (!klass) {
        const suggestions = searchLyrianCatalog(targetQuery, { types: ['classes'], limit: 6 })
            .map((s) => `${s.name} (Tier ${s.tier})`);
        return {
            found: false,
            query: targetQuery,
            suggestions,
            message: `Class '${targetQuery}' not found.${suggestions.length ? ` Closest matches: ${suggestions.join(', ')}.` : ''}`,
        };
    }

    const budgets = computeDraftBudgets(state);
    const totalAvailableExp = budgets.classExpBudget;
    const details = resolveClassDetails(klass);
    const catalog = getLyrianCatalog();

    if (klass.tier === 1) {
        const costToMaster = details.costToMaster; // 800
        const expLeftAfterMaster = totalAvailableExp - costToMaster;
        const t2Upgrades = getTier2UpgradesForTier1(klass);
        return {
            found: true,
            targetClass: details,
            reachableAtCreation: totalAvailableExp >= details.unlockCostExp,
            creationPaths: [
                {
                    label: `Unlock ${klass.name} (Key Abilities only)`,
                    totalExp: details.unlockCostExp,
                    totalIp: 1,
                    expRemaining: totalAvailableExp - details.unlockCostExp,
                    ipRemaining: budgets.ipTotal - 1,
                    spiritCore: details.unlockCostExp,
                },
                ...(totalAvailableExp >= costToMaster ? [{
                    label: `Master ${klass.name} (all 7 steps) + ${expLeftAfterMaster >= 200 ? 'Unlock a Tier 2 class OR buy a 200-EXP Breakthrough' : 'Extra steps/breakthrough'}`,
                    totalExp: costToMaster,
                    totalIp: 1,
                    expRemaining: expLeftAfterMaster,
                    ipRemaining: budgets.ipTotal - 1,
                    spiritCore: costToMaster,
                    unlockedTier2Options: expLeftAfterMaster >= 200 ? t2Upgrades.slice(0, 10) : [],
                }] : []),
            ],
        };
    }

    // Tier 2 or Tier 3: find Tier 1 prerequisites whose mastery unlocks this class!
    const t1Prereqs = catalog.classes
        .filter((c) => c.tier === 1 && new RegExp(`\\b${escapeRegex(c.name)}\\b`, 'i').test(klass.requirements));

    // Check if the class can be unlocked directly (no mastered T1 needed, e.g. via elemental mastery / race / breakthrough)
    const baseCtx = buildRequirementContextFromDraft(state);
    const directlyMet = evaluateClassRequirements(klass.requirements, baseCtx).met;

    const creationPaths: Array<Record<string, unknown>> = [];

    if (directlyMet && totalAvailableExp >= details.unlockCostExp) {
        const extraStepsPossible = Math.min(7, Math.floor((totalAvailableExp - details.unlockCostExp) / LYRIAN_CLASS_STEP_EXP_COST));
        creationPaths.push({
            label: `Direct unlock ${klass.name} (Tier ${klass.tier}) — requirements already met!`,
            steps: [
                `Unlock ${klass.name} (${details.unlockCostExp} EXP, 1 IP)`,
                `Up to ${extraStepsPossible} internal ladder step(s) affordable with remaining ${totalAvailableExp - details.unlockCostExp} EXP`,
            ],
            totalExp: details.unlockCostExp,
            totalIp: 1,
            expRemaining: totalAvailableExp - details.unlockCostExp,
            ipRemaining: budgets.ipTotal - 1,
            spiritCore: details.unlockCostExp,
        });
    }

    for (const prereq of t1Prereqs) {
        const prereqMasterCost = prereq.tier * EXP_PER_CLASS_TIER + lyrianClassLadderLength(prereq) * LYRIAN_CLASS_STEP_EXP_COST; // 800
        const totalExp = prereqMasterCost + details.unlockCostExp; // 800 + 200 = 1000 for Tier 2
        const totalIp = 2;
        if (totalExp <= totalAvailableExp && totalIp <= budgets.ipTotal) {
            // Simulate mastering this T1 prereq to see if any secondary requirement remains (e.g. weapon proficiency, element, race)
            const simCtx: LyrianRequirementContext = {
                ...baseCtx,
                masteredClassSlugs: new Set([...baseCtx.masteredClassSlugs, prereq.slug]),
                ownedClassSteps: { ...baseCtx.ownedClassSteps, [prereq.slug]: 7 },
            };
            const simCheck = evaluateClassRequirements(klass.requirements, simCtx);
            const remainingExp = totalAvailableExp - totalExp;
            const remainingIp = budgets.ipTotal - totalIp;
            creationPaths.push({
                label: `Master ${prereq.name} (800 EXP, 1 IP) -> Unlock ${klass.name} (${details.unlockCostExp} EXP, 1 IP)`,
                prereqClass: { slug: prereq.slug, name: prereq.name, targetLevel: 7 },
                targetClassUnlock: { slug: klass.slug, name: klass.name, targetLevel: 0 },
                totalExp,
                totalIp,
                expRemaining: remainingExp,
                ipRemaining: remainingIp,
                spiritCoreAfterBuild: totalExp,
                requirementsSatisfiedAfterMasteringPrereq: simCheck.met,
                additionalNotes: [
                    ...(remainingExp >= 100 ? [`With ${remainingExp} EXP left (e.g. Human +100 bonus), you can even advance ${klass.name} to internal level ${Math.floor(remainingExp / 100)}!`] : []),
                    ...(remainingIp >= 1 ? [`${remainingIp} spare Interlude Point left for Job (+300 Clim) or Train (+25 EXP).`] : []),
                    ...(!simCheck.met ? [`Additional requirement to satisfy: ${klass.requirements}`] : []),
                    ...(simCheck.unverifiable.length > 0 ? [`GM/gear check: ${simCheck.unverifiable.join(' | ')}`] : []),
                ],
            });
        }
    }

    return {
        found: true,
        targetClass: details,
        reachableAtCreation: creationPaths.length > 0,
        creationBudget: { classExpBudget: totalAvailableExp, ipTotal: budgets.ipTotal },
        creationPaths: creationPaths.slice(0, 8),
        ...(creationPaths.length === 0 ? {
            whyNotReachableAtCreation: klass.tier === 3
                ? 'Tier 3 classes typically require mastering a Tier 2 class first (800 T1 + 900 T2 + 300 T3 = 2,000+ EXP), so aim for its Tier 1 -> Tier 2 stepping stone at character creation!'
                : `Requires ${klass.requirements} within your ${totalAvailableExp} EXP / ${budgets.ipTotal} IP budget.`,
        } : {}),
    };
}

function planBuildForGoal(goalQuery: string, state: LyrianCreationDraftState) {
    const q = goalQuery.trim().toLowerCase();
    const catalog = getLyrianCatalog();
    const budgets = computeDraftBudgets(state);

    // Map common player archetype keywords to catalog search terms + stat priorities
    const roleHints: Array<{ match: RegExp; roleTags: string[]; statFocus: string; subStatFocus: string }> = [
        { match: /\b(tank|defender|guard|shield|protect|frontline)\b/, roleTags: ['defender', 'guard', 'shield', 'armor'], statFocus: 'Toughness (5) for HP/Guard/Saves, then Power or Agility (4)', subStatFocus: 'Fitness (5), Awareness (4)' },
        { match: /\b(heal|healer|support|cleric|medic|buff|priest)\b/, roleTags: ['healer', 'support', 'medic', 'acolyte'], statFocus: 'Focus (5) for Potency/accuracy & Power (4) for Mana, Toughness (4) for survivability', subStatFocus: 'Reason (5) for Medicine/Magic, Presence (4) or Awareness (4)' },
        { match: /\b(mage|wizard|caster|magic|spell|sorcer|element|fire|water|wind|lightning|ice|frost|earth|chrono)\b/, roleTags: ['mage', 'sorcerer', 'spell', 'magic', 'element'], statFocus: 'Power (5) for Max Mana & damage, Focus (4) for Potency/accuracy, Agility (4) for Evasion/RP', subStatFocus: 'Reason (5) for Magic/Linguistics, Awareness (4)' },
        { match: /\b(rogue|stealth|assassin|thief|ninja|shadow|scout)\b/, roleTags: ['rogue', 'stealth', 'assassin', 'shadow', 'ranger'], statFocus: 'Agility (5) for Evasion/RP/Initiative, Focus (4) for accuracy, Power (4) for burst damage', subStatFocus: 'Cunning (5) for Stealth/Roguecraft, Awareness (4) for Perception' },
        { match: /\b(fighter|warrior|sword|striker|dps|melee|berserk|knight|samurai|lancer|martial)\b/, roleTags: ['striker', 'fighter', 'sword', 'martial', 'knight'], statFocus: 'Power (5) for attack damage, Agility (4) or Toughness (4) for defense, Focus (4) for hit rate', subStatFocus: 'Fitness (5) for Athletics, Awareness (4)' },
        { match: /\b(archer|bow|ranger|sniper|gun|ranged)\b/, roleTags: ['ranger', 'bow', 'ranged', 'striker'], statFocus: 'Focus (5) for accuracy/Potency, Agility (4) for Evasion/Initiative, Power (4) for damage', subStatFocus: 'Awareness (5) for Perception/Survival, Cunning (4) for Stealth' },
        { match: /\b(craft|artisan|smith|alchem|cook|gather|merchant)\b/, roleTags: ['artisan', 'gatherer', 'craft', 'alchemist', 'blacksmith', 'artificer'], statFocus: 'Balanced combat stats (Focus/Toughness/Agility) so you survive adventures', subStatFocus: 'Reason (5) for Artifice/Appraise/Magic, Fitness (4) or Presence (4)' },
    ];

    const matchedHint = roleHints.find((h) => h.match.test(q));
    const terms = Array.from(new Set([
        ...q.split(/\s+/).filter((t) => t.length >= 2),
        ...(matchedHint?.roleTags ?? []),
    ]));

    const scoreText = (text: string) => {
        const lower = text.toLowerCase();
        let score = 0;
        if (lower.includes(q)) score += 6;
        for (const t of terms) {
            if (lower.includes(t)) score += 2;
        }
        return score;
    };

    const matchedT1 = catalog.classes
        .filter((c) => c.tier === 1)
        .map((c) => ({ klass: c, score: scoreText(`${c.name} ${c.role1} ${c.role2 ?? ''} ${c.description}`) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.klass.name.localeCompare(b.klass.name))
        .slice(0, 6)
        .map(({ klass }) => ({
            slug: klass.slug,
            name: klass.name,
            role: klass.role2 ? `${klass.role1} / ${klass.role2}` : klass.role1,
            costToMaster: 800,
            masteringUnlocksTier2: getTier2UpgradesForTier1(klass).slice(0, 5),
            summary: summarizeText(klass.description, 130),
        }));

    // Find creation-reachable Tier 2 classes matching the goal (where a T1 prereq exists and 800+200 <= budget)
    const matchedT2Paths = catalog.classes
        .filter((c) => c.tier === 2)
        .map((c) => ({ klass: c, score: scoreText(`${c.name} ${c.role1} ${c.role2 ?? ''} ${c.description} ${c.requirements}`) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.klass.name.localeCompare(b.klass.name))
        .slice(0, 8)
        .map(({ klass }) => {
            const t1Prereqs = catalog.classes
                .filter((c1) => c1.tier === 1 && new RegExp(`\\b${escapeRegex(c1.name)}\\b`, 'i').test(klass.requirements))
                .map((c1) => c1.name);
            return {
                tier2Class: { slug: klass.slug, name: klass.name, role: klass.role2 ? `${klass.role1} / ${klass.role2}` : klass.role1 },
                requirements: klass.requirements,
                creationRecipe: t1Prereqs.length > 0 && budgets.classExpBudget >= 1000
                    ? `Master ${t1Prereqs.slice(0, 3).join(' or ')} (800 EXP, 1 IP) + Unlock ${klass.name} (200 EXP, 1 IP) = 1,000 EXP, 2 IP (1 IP spare!)`
                    : `Unlock ${klass.name} (200 EXP, 1 IP) once requirements are met`,
                summary: summarizeText(klass.description, 120),
            };
        });

    const matchedBreakthroughs = catalog.breakthroughs
        .filter((bt) => checkBreakthroughEligibility(bt, state).eligible)
        .map((bt) => ({ bt, score: scoreText(`${bt.name} ${bt.description}`) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.bt.cost - b.bt.cost)
        .slice(0, 6)
        .map(({ bt }) => ({
            slug: bt.slug,
            name: bt.name,
            cost: nextBreakthroughCost(state, bt),
            affordableInStep3Pool: nextBreakthroughCost(state, bt) <= CREATION_BT_BUDGET,
            summary: summarizeText(bt.description, 120),
        }));

    return {
        goal: goalQuery,
        readOnlyAdviceNote: 'Present these build ideas to the player for discussion — NEVER auto-fill steps without their choice!',
        suggestedStatPriority: matchedHint
            ? { mainStats: matchedHint.statFocus, subStats: matchedHint.subStatFocus }
            : { mainStats: 'Assign [5,4,4,3] based on offense (Power/Focus) vs defense (Agility/Toughness)', subStats: 'Assign [5,4,3,2,1] based on desired out-of-combat skills' },
        tier1Candidates: matchedT1,
        tier2CreationPaths: matchedT2Paths,
        synergisticBreakthroughs: matchedBreakthroughs,
        buildPatterns: buildStartingBuildPatterns(budgets.classExpBudget, budgets.ipTotal),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════════════════

export class LyrianCharacterCreationService {
    private readonly draftRepo: CharacterCreationDraftRepository;
    private readonly characterRepo: CharacterRepository;
    private readonly itemRepo: ItemRepository;
    private readonly inventoryRepo: InventoryRepository;
    private readonly progression: LyrianProgressionService;

    constructor(db: Database.Database) {
        this.draftRepo = new CharacterCreationDraftRepository(db);
        this.characterRepo = new CharacterRepository(db);
        this.itemRepo = new ItemRepository(db);
        this.inventoryRepo = new InventoryRepository(db);
        this.progression = new LyrianProgressionService(db);
    }

    /** Start a brand-new progressive creation draft at Step 1a (`race`). */
    start(input: CreationStartInput = {}) {
        const now = new Date().toISOString();
        const draftId = randomUUID();
        const state = emptyDraftState(input);

        const record = this.draftRepo.create({
            id: draftId,
            currentStep: 'race',
            status: 'active',
            ownerDiscordId: state.ownerDiscordId ?? null,
            ownerDiscordName: state.ownerDiscordName ?? null,
            characterId: null,
            stateJson: JSON.stringify(state),
            createdAt: now,
            updatedAt: now,
        });

        return this.formatDraftResponse(record, state, {
            actionType: 'creation_start',
            includeOverview: true,
            message: 'Started a progressive Lyrian Chronicles v0.13.3 character creation draft at Step 1a (Primary Race). STOP here, explain Step 1a to the player, and wait for their choice.',
        });
    }

    /** Inspect one draft (with optional current-step option browsing, build planning, or catalog inspection) or list active drafts. */
    status(input: CreationStatusInput = {}) {
        const hasPlannerQuery = Boolean(input.targetClass || input.buildGoal || input.inspectClass || input.inspectBreakthrough);

        if (!input.draftId) {
            const active = this.draftRepo.list({ status: 'active' }).map((r) => {
                const st = parseDraftState(r);
                const meta = STEP_META[r.currentStep as LyrianCreationStep] ?? STEP_META.race;
                return {
                    draftId: r.id,
                    status: r.status,
                    currentStep: r.currentStep,
                    phaseLabel: meta.phaseLabel,
                    workingName: st.name ?? st.workingName ?? null,
                    primaryRace: st.primaryRace ?? null,
                    ancestry: st.ancestry ?? null,
                    ownerDiscordName: r.ownerDiscordName,
                    updatedAt: r.updatedAt,
                };
            });
            const emptyState = emptyDraftState();
            const buildPlanner = hasPlannerQuery ? this.runBuildPlanner(input, emptyState) : undefined;
            return {
                success: true,
                actionType: 'creation_status',
                activeDrafts: active,
                count: active.length,
                ...(buildPlanner ? { buildPlanner } : {}),
                message: buildPlanner
                    ? 'Build planner / catalog inspection results (read-only). Discuss with the player before advancing any creation step.'
                    : active.length > 0
                        ? `Found ${active.length} active character creation draft(s). Pass draftId to inspect or resume one.`
                        : 'No active character creation drafts. Call creation_start to begin a progressive Lyrian character build.',
            };
        }

        const record = this.requireDraft(input.draftId);
        const state = parseDraftState(record);
        const buildPlanner = hasPlannerQuery ? this.runBuildPlanner(input, state) : undefined;
        const base = this.formatDraftResponse(record, state, {
            actionType: 'creation_status',
            includeOverview: false,
            browse: { query: input.query, category: input.category, limit: input.limit },
            message: buildPlanner
                ? `Build planner / inspection for draft ${record.id} (currently on ${STEP_META[record.currentStep as LyrianCreationStep]?.phaseLabel ?? record.currentStep}). Read-only — share these findings with the player before submitting any step.`
                : `Creation draft ${record.id} is on ${STEP_META[record.currentStep as LyrianCreationStep]?.phaseLabel ?? record.currentStep}.`,
        });
        return buildPlanner ? { ...base, buildPlanner } : base;
    }

    private runBuildPlanner(input: CreationStatusInput, state: LyrianCreationDraftState): Record<string, unknown> {
        const result: Record<string, unknown> = {};
        if (input.targetClass) {
            result.targetClassPlan = planBuildForTargetClass(input.targetClass, state);
        }
        if (input.buildGoal) {
            result.goalRecommendations = planBuildForGoal(input.buildGoal, state);
        }
        if (input.inspectClass) {
            const klass = findLyrianClass(input.inspectClass);
            result.classInspection = klass
                ? resolveClassDetails(klass)
                : { found: false, query: input.inspectClass, suggestions: searchLyrianCatalog(input.inspectClass, { types: ['classes'], limit: 5 }).map((s) => `${s.name} (T${s.tier})`) };
        }
        if (input.inspectBreakthrough) {
            const bt = findLyrianBreakthrough(input.inspectBreakthrough);
            result.breakthroughInspection = bt
                ? resolveBreakthroughDetails(bt, state)
                : { found: false, query: input.inspectBreakthrough, suggestions: searchLyrianCatalog(input.inspectBreakthrough, { types: ['breakthroughs'], limit: 5 }).map((s) => s.name) };
        }
        return result;
    }

    /** Apply one step decision strictly for `draft.currentStep`. */
    submitStep(input: CreationStepInput) {
        const record = this.requireActiveDraft(input.draftId);
        const currentStep = record.currentStep as LyrianCreationStep;
        const state = parseDraftState(record);

        // 1. Strict step match — never allow skipping ahead or stale step calls.
        if (input.step !== currentStep) {
            const currentMeta = STEP_META[currentStep];
            throw new Error(
                `STEP_MISMATCH: Draft ${record.id} is currently on "${currentStep}" (${currentMeta.phaseLabel}), `
                + `not "${input.step}". You cannot skip ahead or submit choices for another step. `
                + 'Present the current step to the player and wait for their reply (or call creation_back to revisit an earlier step).',
            );
        }

        // 2. Require a non-empty playerChoice note so the LLM pauses if the player hasn't answered.
        const playerChoice = (input.playerChoice ?? '').trim();
        if (playerChoice.length < 2) {
            throw new Error(
                'playerChoice is required: summarize what the player explicitly chose in their latest message for this step. '
                + 'If the player has not answered this step yet, STOP calling tools and ask them first.',
            );
        }

        // 3. Cross-step payload guard — reject any field that belongs to a different step!
        const disallowed: string[] = [];
        for (const [field, allowedSteps] of Object.entries(FIELD_OWNER_STEP)) {
            if ((input as unknown as Record<string, unknown>)[field] !== undefined && !allowedSteps.includes(currentStep)) {
                disallowed.push(`${field} (belongs to ${allowedSteps.join('/')})`);
            }
        }
        if (disallowed.length > 0) {
            throw new Error(
                `CROSS_STEP_PAYLOAD: While on "${currentStep}" (${STEP_META[currentStep].phaseLabel}), you cannot submit fields for other steps: `
                + `${disallowed.join(', ')}. Complete ONE step at a time and wait for the player between steps.`,
            );
        }

        // 4. Execute the current step's mutation & determine nextStep.
        let nextStep: LyrianCreationStep = currentStep;
        let stepNote = '';

        switch (currentStep) {
            case 'race': {
                if (!input.primaryRace?.trim()) {
                    throw new Error('Step 1a (race) requires primaryRace (human, demon, chimera, fae, or youkai).');
                }
                const race = findLyrianPrimaryRace(input.primaryRace);
                if (!race) {
                    throw new Error(
                        `'${input.primaryRace}' is not a canon Lyrian primary race. Choose one of: human, demon, chimera, fae, youkai.`,
                    );
                }
                const changed = state.primaryRace && state.primaryRace !== race.slug;
                state.primaryRace = race.slug;
                if (changed) {
                    // Clear race-dependent downstream choices cleanly
                    state.ancestry = undefined;
                    state.demonHouse = undefined;
                    state.humanMainStat = undefined;
                    state.humanSubStat = undefined;
                    state.elementalMastery = undefined;
                    this.revalidateDownstream(state);
                }
                nextStep = 'race_detail';
                stepNote = `Selected Primary Race: ${race.name}. Moving to Step 1b (${race.slug === 'human' ? 'Human Versatility Bonus' : race.slug === 'demon' ? 'Demon House / Clan' : `${race.name} Ancestry`}).`;
                break;
            }

            case 'race_detail': {
                if (state.primaryRace === 'human') {
                    const mainPickRaw = input.humanMainStat ?? input.humanStatBonuses?.[0];
                    const subPickRaw = input.humanSubStat ?? input.humanStatBonuses?.[1];
                    let mainPick = mainPickRaw?.trim().toLowerCase();
                    let subPick = subPickRaw?.trim().toLowerCase();
                    // Allow humanStatBonuses in either order (1 main + 1 sub)
                    if (mainPick && subPick && isSubStat(mainPick) && isMainStat(subPick)) {
                        [mainPick, subPick] = [subPick, mainPick];
                    }
                    if (!mainPick || !isMainStat(mainPick) || !subPick || !isSubStat(subPick)) {
                        throw new Error(
                            'Human Versatility requires EXACTLY ONE Main Stat (power, focus, agility, toughness) '
                            + 'AND ONE Sub Stat (fitness, cunning, reason, awareness, presence). Pass humanMainStat and humanSubStat.',
                        );
                    }
                    state.humanMainStat = mainPick;
                    state.humanSubStat = subPick;
                    state.ancestry = undefined;
                    state.demonHouse = undefined;
                    nextStep = 'main_stats';
                    stepNote = `Human Versatility locked in: +1 ${prettifyLyrianToken(mainPick)} (Main) and +1 ${prettifyLyrianToken(subPick)} (Sub), plus +100 Bonus EXP. Moving to Step 2a (Main Stats).`;
                } else if (state.primaryRace === 'demon') {
                    const houseQuery = input.demonHouse?.trim().toLowerCase();
                    const clanQuery = (input.subrace ?? input.ancestry)?.trim();
                    if (!houseQuery && !clanQuery) {
                        throw new Error(
                            'Step 1b for Demon requires demonHouse (wi, lir, d, ar, lu, ni, un, vi, or none) and/or ancestry/subrace (Saboteurs, Aerial Mages, or Magical Artillery).',
                        );
                    }
                    if (houseQuery) {
                        const normalizedHouse = houseQuery.replace(/^house\s+/i, '').replace(/['’]/g, '');
                        const match = DEMON_HOUSES.find(
                            (h) => h.id === normalizedHouse || h.name.toLowerCase().replace(/['’]/g, '') === normalizedHouse,
                        );
                        if (!match) {
                            throw new Error(
                                `'${input.demonHouse}' is not a valid Demon House. Valid houses: ${DEMON_HOUSES.map((h) => `${h.name} (${h.id})`).join(', ')}.`,
                            );
                        }
                        state.demonHouse = match.id;
                    }
                    if (clanQuery) {
                        const pairing = validateRaceAncestryPairing('demon', clanQuery);
                        if (!pairing.valid) {
                            throw new Error(pairing.reason ?? `'${clanQuery}' is not a canon Demon clan.`);
                        }
                        state.ancestry = pairing.clan?.slug;
                    }
                    nextStep = 'main_stats';
                    const houseObj = DEMON_HOUSES.find((h) => h.id === state.demonHouse);
                    const houseAb = houseObj ? findLyrianAbility(houseObj.abilitySlug)?.name ?? houseObj.abilitySlug : null;
                    stepNote = `Demon heritage locked in${houseObj ? ` — House ${houseObj.name} (${houseAb})` : ''}${state.ancestry ? ` / Clan: ${prettifyLyrianToken(state.ancestry)}` : ''}. Moving to Step 2a (Main Stats).`;
                } else {
                    const ancestryQuery = (input.subrace ?? input.ancestry)?.trim();
                    if (!ancestryQuery) {
                        throw new Error(`Step 1b requires an ancestry belonging to ${state.primaryRace}.`);
                    }
                    const pairing = validateRaceAncestryPairing(state.primaryRace ?? '', ancestryQuery);
                    if (!pairing.valid) {
                        throw new Error(pairing.reason ?? `Invalid ancestry '${ancestryQuery}' for ${state.primaryRace}.`);
                    }
                    const ancestry = findLyrianAncestry(ancestryQuery);
                    if (!ancestry) {
                        throw new Error(`Ancestry '${ancestryQuery}' not found in catalog.`);
                    }
                    if (ancestry.slug === 'ryujin') {
                        const elemRaw = input.elementalMastery?.trim();
                        if (!elemRaw) {
                            throw new Error(
                                `Ryujin must choose a starting Elemental Mastery from: ${RYUJIN_ELEMENT_OPTIONS.join(', ')} (ice aliases frost). Pass elementalMastery.`,
                            );
                        }
                        const elem = normalizeElement(elemRaw);
                        if (!(RYUJIN_ELEMENT_OPTIONS as readonly string[]).includes(elem)) {
                            throw new Error(
                                `'${elemRaw}' is not a valid Ryujin starting element. Choose one of: ${RYUJIN_ELEMENT_OPTIONS.join(', ')}.`,
                            );
                        }
                        state.elementalMastery = elem;
                    } else {
                        state.elementalMastery = ANCESTRY_ELEMENTAL_MAP[ancestry.slug] ?? undefined;
                    }
                    const changed = state.ancestry && state.ancestry !== ancestry.slug;
                    state.ancestry = ancestry.slug;
                    if (changed) this.revalidateDownstream(state);
                    nextStep = 'main_stats';
                    stepNote = `Selected Ancestry: ${ancestry.name}${state.elementalMastery ? ` (Elemental Mastery: ${prettifyLyrianToken(state.elementalMastery)})` : ''}. Moving to Step 2a (Main Stats).`;
                }
                break;
            }

            case 'main_stats': {
                if (!input.mainStats) {
                    throw new Error('Step 2a (main_stats) requires mainStats: { power, focus, agility, toughness } using [5, 4, 4, 3].');
                }
                const check = validateCreationMainStats(input.mainStats);
                if (!check.valid) throw new Error(check.reason!);
                state.baseMainStats = { ...input.mainStats };
                state.statsConfirmed = false;
                nextStep = 'sub_stats';
                stepNote = `Assigned base Main Stats (Power ${input.mainStats.power}, Focus ${input.mainStats.focus}, Agility ${input.mainStats.agility}, Toughness ${input.mainStats.toughness}). Moving to Step 2b (Sub Stats).`;
                break;
            }

            case 'sub_stats': {
                if (!input.subStats) {
                    throw new Error('Step 2b (sub_stats) requires subStats: { fitness, cunning, reason, awareness, presence } using [5, 4, 3, 2, 1].');
                }
                const check = validateCreationSubStats(input.subStats);
                if (!check.valid) throw new Error(check.reason!);
                state.baseSubStats = { ...input.subStats };
                state.statsConfirmed = false;
                nextStep = 'derived_review';
                stepNote = `Assigned base Sub Stats (Fitness ${input.subStats.fitness}, Cunning ${input.subStats.cunning}, Reason ${input.subStats.reason}, Awareness ${input.subStats.awareness}, Presence ${input.subStats.presence}). Moving to Step 2c (Derived Stats Review).`;
                break;
            }

            case 'derived_review': {
                if (input.confirmStats !== true && input.confirmStep !== true) {
                    throw new Error(
                        'Step 2c (derived_review) requires confirmStats: true (or confirmStep: true) after the player reviews their effective & derived stats. '
                        + 'If the player wants to change stats, call creation_back instead.',
                    );
                }
                state.statsConfirmed = true;
                nextStep = 'breakthroughs';
                stepNote = 'Stats confirmed! Moving to Step 3 (Breakthroughs — 300 creation-only EXP).';
                break;
            }

            case 'breakthroughs': {
                const notes: string[] = [];
                if (input.removeBreakthrough) {
                    const target = findLyrianBreakthrough(input.removeBreakthrough);
                    const targetSlug = target?.slug ?? normalizedLookup(input.removeBreakthrough);
                    const idx = [...state.breakthroughs].reverse().findIndex(
                        (b) => b.slug === targetSlug || normalizedLookup(b.name) === normalizedLookup(input.removeBreakthrough!),
                    );
                    if (idx === -1) {
                        throw new Error(`Breakthrough '${input.removeBreakthrough}' is not currently in this draft.`);
                    }
                    const realIdx = state.breakthroughs.length - 1 - idx;
                    const [removed] = state.breakthroughs.splice(realIdx, 1);
                    this.revalidateDownstream(state);
                    notes.push(`Removed breakthrough: ${removed.name} (+${removed.cost} EXP refunded to draft pool).`);
                }
                if (input.addBreakthrough) {
                    const bt = findLyrianBreakthrough(input.addBreakthrough);
                    if (!bt) {
                        const suggestions = searchLyrianCatalog(input.addBreakthrough, { types: ['breakthroughs'], limit: 5 })
                            .map((s) => s.name);
                        throw new Error(
                            `Breakthrough '${input.addBreakthrough}' not found.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
                        );
                    }
                    const alreadyOwned = state.breakthroughs.some((b) => b.slug === bt.slug);
                    if (alreadyOwned && !bt.repeatable) {
                        throw new Error(`Breakthrough '${bt.name}' can only be taken once.`);
                    }
                    const elig = checkBreakthroughEligibility(bt, state);
                    if (!elig.eligible) {
                        throw new Error(`Cannot take '${bt.name}': ${elig.reason}`);
                    }
                    const cost = nextBreakthroughCost(state, bt);
                    const budgets = computeDraftBudgets(state);
                    const maxSpendable = budgets.breakthroughPoolRemaining + Math.max(0, budgets.humanBonusExpTotal - budgets.humanBonusSpentOnBreakthroughs);
                    if (cost > maxSpendable) {
                        throw new Error(
                            `Not enough creation breakthrough EXP for '${bt.name}' (costs ${cost} EXP; only ${maxSpendable} EXP available in Step 3).`,
                        );
                    }
                    state.breakthroughs.push({ slug: bt.slug, name: bt.name, cost, pool: 'creation' });
                    notes.push(`Added breakthrough: ${bt.name} (${cost} EXP).`);
                }
                if (input.confirmStep === true) {
                    const postBudgets = computeDraftBudgets(state);
                    nextStep = 'classes';
                    notes.push(
                        `Breakthroughs locked in${postBudgets.breakthroughPoolRemaining > 0 ? ` (${postBudgets.breakthroughPoolRemaining} unspent creation breakthrough EXP will be discarded at finalization)` : ''}. Moving to Step 4 (Classes).`,
                    );
                } else if (notes.length === 0) {
                    throw new Error(
                        'Step 3 (breakthroughs) expects addBreakthrough, removeBreakthrough, or confirmStep: true to advance to Classes.',
                    );
                }
                stepNote = notes.join(' ');
                break;
            }

            case 'classes': {
                const notes: string[] = [];

                if (input.removeClass) {
                    const klass = findLyrianClass(input.removeClass);
                    const slug = klass?.slug ?? normalizedLookup(input.removeClass);
                    const idx = state.classes.findIndex(
                        (c) => c.slug === slug || normalizedLookup(c.name) === normalizedLookup(input.removeClass!),
                    );
                    if (idx === -1) throw new Error(`Class '${input.removeClass}' is not currently in this draft.`);
                    const [removed] = state.classes.splice(idx, 1);
                    notes.push(`Removed class: ${removed.name}.`);
                }

                if (input.removeInterludeAction) {
                    const idx = state.interludeActions.findIndex((a) => a.id === input.removeInterludeAction);
                    if (idx === -1) throw new Error(`Interlude action '${input.removeInterludeAction}' is not in this draft.`);
                    const [removed] = state.interludeActions.splice(idx, 1);
                    notes.push(`Removed interlude action: ${CREATION_INTERLUDE_ACTIONS[removed.id].label}.`);
                }

                if (input.unlockClass) {
                    const klass = findLyrianClass(input.unlockClass);
                    if (!klass) {
                        const suggestions = searchLyrianCatalog(input.unlockClass, { types: ['classes'], limit: 5 })
                            .map((s) => `${s.name} (T${s.tier})`);
                        throw new Error(
                            `Class '${input.unlockClass}' not found.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
                        );
                    }
                    if (state.classes.some((c) => c.slug === klass.slug)) {
                        throw new Error(`Class '${klass.name}' is already unlocked in this draft. Use advanceClass to learn internal levels 1-7.`);
                    }
                    const reqCheck = evaluateClassRequirements(klass.requirements, buildRequirementContextFromDraft(state));
                    if (!reqCheck.met && !input.overrideRequirements) {
                        const unmet = reqCheck.clauses.filter((c) => c.satisfied === false).map((c) => c.text).join('; ');
                        throw new Error(`Requirements not met for '${klass.name}': ${unmet || klass.requirements}`);
                    }
                    const targetLevel = input.targetLevel ?? 0;
                    const ladderLen = lyrianClassLadderLength(klass);
                    if (targetLevel < 0 || targetLevel > ladderLen) {
                        throw new Error(`targetLevel must be between 0 and ${ladderLen} for '${klass.name}'.`);
                    }
                    const { heartChoice, soulChoice } = this.validateClassLadderPicks(klass, targetLevel, input.heartChoice, input.soulChoice);
                    const totalCost = klass.tier * EXP_PER_CLASS_TIER + targetLevel * LYRIAN_CLASS_STEP_EXP_COST;
                    const budgets = computeDraftBudgets(state);
                    if (budgets.ipRemaining < 1) {
                        throw new Error(`No Interlude Points remaining (${budgets.ipTotal}/${budgets.ipTotal} spent). Remove a class or interlude action first.`);
                    }
                    if (totalCost > budgets.classExpRemaining) {
                        throw new Error(
                            `Not enough Class EXP to unlock '${klass.name}' at internal level ${targetLevel} (costs ${totalCost} EXP; ${budgets.classExpRemaining} EXP remaining).`,
                        );
                    }
                    state.classes.push({
                        slug: klass.slug,
                        name: klass.name,
                        tier: klass.tier,
                        targetLevel,
                        heartChoice,
                        soulChoice,
                        skillChoice: input.skillChoice ?? (targetLevel >= 2 ? 'allocated_in_skills_step' : undefined),
                        overrideRequirements: input.overrideRequirements || undefined,
                    });
                    notes.push(`Unlocked ${klass.name} (Tier ${klass.tier}, internal level ${targetLevel}/${ladderLen}; ${totalCost} EXP, 1 IP).`);
                }

                if (input.advanceClass) {
                    const klass = findLyrianClass(input.advanceClass);
                    if (!klass) throw new Error(`Class '${input.advanceClass}' not found.`);
                    const entry = state.classes.find((c) => c.slug === klass.slug);
                    if (!entry) {
                        throw new Error(`Class '${klass.name}' is not unlocked yet — pass unlockClass: '${klass.slug}' first.`);
                    }
                    const ladderLen = lyrianClassLadderLength(klass);
                    const desiredLevel = input.targetLevel ?? (entry.targetLevel + 1);
                    if (desiredLevel < 0 || desiredLevel > ladderLen) {
                        throw new Error(`targetLevel must be between 0 and ${ladderLen} for '${klass.name}'.`);
                    }
                    const deltaLevels = desiredLevel - entry.targetLevel;
                    const deltaExp = deltaLevels * LYRIAN_CLASS_STEP_EXP_COST;
                    const budgets = computeDraftBudgets(state);
                    if (deltaExp > budgets.classExpRemaining) {
                        throw new Error(
                            `Not enough Class EXP to raise '${klass.name}' to internal level ${desiredLevel} (needs ${deltaExp} more EXP; ${budgets.classExpRemaining} EXP remaining).`,
                        );
                    }
                    const { heartChoice, soulChoice } = this.validateClassLadderPicks(
                        klass,
                        desiredLevel,
                        input.heartChoice ?? entry.heartChoice,
                        input.soulChoice ?? entry.soulChoice,
                    );
                    entry.targetLevel = desiredLevel;
                    entry.heartChoice = heartChoice;
                    entry.soulChoice = soulChoice;
                    if (input.skillChoice !== undefined) {
                        entry.skillChoice = input.skillChoice;
                    } else if (desiredLevel >= 2 && entry.skillChoice === undefined) {
                        entry.skillChoice = 'allocated_in_skills_step';
                    }
                    notes.push(
                        `Set ${klass.name} to internal level ${desiredLevel}/${ladderLen}${desiredLevel === ladderLen ? ' (MASTERED!)' : ''}.`,
                    );
                }

                if (input.interludeAction) {
                    const budgets = computeDraftBudgets(state);
                    if (budgets.ipRemaining < 1) {
                        throw new Error(`No Interlude Points remaining to take '${input.interludeAction}'.`);
                    }
                    state.interludeActions.push({ id: input.interludeAction });
                    const def = CREATION_INTERLUDE_ACTIONS[input.interludeAction];
                    notes.push(`Added creation Interlude Action: ${def.label} (${def.description})`);
                }

                // Allow spending real Step 4 EXP (0 IP, +Spirit Core) on extra Breakthroughs!
                if (input.removeBreakthrough) {
                    const target = findLyrianBreakthrough(input.removeBreakthrough);
                    const targetSlug = target?.slug ?? normalizedLookup(input.removeBreakthrough);
                    const idx = [...state.breakthroughs].reverse().findIndex(
                        (b) => b.pool === 'exp' && (b.slug === targetSlug || normalizedLookup(b.name) === normalizedLookup(input.removeBreakthrough!)),
                    );
                    if (idx === -1) {
                        throw new Error(
                            `No Step-4 real-EXP breakthrough matching '${input.removeBreakthrough}' is in this draft. `
                            + '(To remove a Step 3 creation-pool breakthrough, use creation_back to Step 3.)',
                        );
                    }
                    const realIdx = state.breakthroughs.length - 1 - idx;
                    const [removed] = state.breakthroughs.splice(realIdx, 1);
                    this.revalidateDownstream(state);
                    notes.push(`Removed Step-4 real-EXP breakthrough: ${removed.name} (+${removed.cost} EXP refunded).`);
                }

                if (input.addBreakthrough) {
                    const bt = findLyrianBreakthrough(input.addBreakthrough);
                    if (!bt) {
                        const suggestions = searchLyrianCatalog(input.addBreakthrough, { types: ['breakthroughs'], limit: 5 })
                            .map((s) => s.name);
                        throw new Error(
                            `Breakthrough '${input.addBreakthrough}' not found.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
                        );
                    }
                    const alreadyOwned = state.breakthroughs.some((b) => b.slug === bt.slug);
                    if (alreadyOwned && !bt.repeatable) {
                        throw new Error(`Breakthrough '${bt.name}' can only be taken once (already owned in this draft).`);
                    }
                    const elig = checkBreakthroughEligibility(bt, state);
                    if (!elig.eligible) {
                        throw new Error(`Cannot take '${bt.name}': ${elig.reason}`);
                    }
                    const cost = nextBreakthroughCost(state, bt);
                    const budgets = computeDraftBudgets(state);
                    if (cost > budgets.classExpRemaining) {
                        throw new Error(
                            `Not enough Step-4 real EXP to buy '${bt.name}' (costs ${cost} EXP; ${budgets.classExpRemaining} EXP remaining).`,
                        );
                    }
                    state.breakthroughs.push({ slug: bt.slug, name: bt.name, cost, pool: 'exp' });
                    notes.push(`Bought extra breakthrough with real EXP: ${bt.name} (${cost} EXP, 0 IP, +${cost} Spirit Core).`);
                }

                if (input.confirmStep === true) {
                    nextStep = 'skills';
                    notes.push('Classes & real-EXP purchases locked in! Moving to Step 5 (Skills & Expertises).');
                } else if (notes.length === 0) {
                    throw new Error(
                        'Step 4 (classes) expects unlockClass, advanceClass, removeClass, addBreakthrough, removeBreakthrough, interludeAction, removeInterludeAction, or confirmStep: true to advance to Skills.',
                    );
                }
                stepNote = notes.join(' ');
                break;
            }

            case 'skills': {
                const notes: string[] = [];
                if (input.clearSkills) {
                    state.skills = {};
                    state.expertises = [];
                    notes.push('Cleared all draft skill/expertise allocations.');
                }
                if (input.skills !== undefined || input.expertises !== undefined) {
                    const nextSkills: Record<string, number> = { ...state.skills };
                    if (input.skills) {
                        for (const [k, v] of Object.entries(input.skills)) {
                            if (v === 0) delete nextSkills[k];
                            else nextSkills[k] = v;
                        }
                    }
                    const nextExpertises: LyrianExpertise[] = input.expertises !== undefined
                        ? [...input.expertises]
                        : [...state.expertises];

                    const budgets = computeDraftBudgets(state);
                    const rawSkillPts = Object.values(nextSkills).reduce((s, n) => s + n, 0);
                    const rawExpPts = nextExpertises.reduce((s, e) => s + e.points, 0);
                    if (2 * rawSkillPts + rawExpPts > 2 * budgets.skillPointsTotal) {
                        throw new Error(
                            `Skill allocation exceeds your ${budgets.skillPointsTotal}-point pool: `
                            + `${rawSkillPts} skill pts + ${rawExpPts} expertise pts = ${(rawSkillPts + rawExpPts / 2)} spent `
                            + '(1 skill point = +1 skill or +2 expertise points).',
                        );
                    }
                    const capCheck = validateSkillAllocation({
                        skills: nextSkills,
                        expertises: nextExpertises,
                        spiritCore: budgets.projectedSpiritCore,
                    });
                    if (!capCheck.valid) {
                        throw new Error(`Skill allocation invalid: ${capCheck.errors.map((e) => e.message).join('; ')}`);
                    }
                    state.skills = nextSkills;
                    state.expertises = nextExpertises;
                    notes.push(`Updated skills (${rawSkillPts} skill pts, ${rawExpPts} expertise pts).`);
                }

                if (input.confirmStep === true) {
                    const postBudgets = computeDraftBudgets(state);
                    nextStep = 'equipment';
                    notes.push(
                        `Skills locked in${postBudgets.skillPointsRemaining > 0 ? ` (${postBudgets.skillPointsRemaining} unspent skill point(s) remain)` : ''}. Moving to Step 6 (Equipment).`,
                    );
                } else if (notes.length === 0) {
                    throw new Error(
                        'Step 5 (skills) expects skills/expertises, clearSkills: true, or confirmStep: true to advance to Equipment.',
                    );
                }
                stepNote = notes.join(' ');
                break;
            }

            case 'equipment': {
                const notes: string[] = [];
                if (input.clearEquipment) {
                    const count = state.equipment.length;
                    state.equipment = [];
                    notes.push(`Cleared equipment cart (${count} entry/entries removed; Clim refunded).`);
                }
                if (input.removeItem) {
                    const queryNorm = normalizedLookup(input.removeItem);
                    const idx = state.equipment.findIndex(
                        (e) => e.slug === queryNorm || normalizedLookup(e.name) === queryNorm || normalizedLookup(e.sourceKey) === queryNorm,
                    );
                    if (idx === -1) throw new Error(`Item '${input.removeItem}' is not in the equipment cart.`);
                    const qtyToRemove = input.quantity ?? state.equipment[idx].quantity;
                    if (qtyToRemove < 1) throw new Error('quantity must be at least 1.');
                    if (qtyToRemove >= state.equipment[idx].quantity) {
                        const [removed] = state.equipment.splice(idx, 1);
                        notes.push(`Removed ${removed.quantity}x ${removed.name} (+${removed.unitCost * removed.quantity} Clim refunded).`);
                    } else {
                        state.equipment[idx].quantity -= qtyToRemove;
                        notes.push(`Removed ${qtyToRemove}x ${state.equipment[idx].name} (+${state.equipment[idx].unitCost * qtyToRemove} Clim refunded; ${state.equipment[idx].quantity} remaining).`);
                    }
                }
                if (input.addItem) {
                    const item = findLyrianItem(input.addItem);
                    if (!item) {
                        const suggestions = searchLyrianItems({ query: input.addItem, limit: 5 }).map((h) => h.name);
                        throw new Error(
                            `Item '${input.addItem}' not found in Lyrian catalog.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
                        );
                    }
                    if (item.type === 'Divine Arms' || item.type === 'Astra Relic' || item.subType === 'Mods') {
                        throw new Error(`'${item.name}' (${item.type}/${item.subType}) cannot be purchased at character creation.`);
                    }
                    const quantity = input.quantity ?? 1;
                    if (quantity < 1) throw new Error('quantity must be at least 1.');
                    const unitCost = item.cost ?? 0;
                    const totalCost = unitCost * quantity;
                    const budgets = computeDraftBudgets(state);
                    if (totalCost > budgets.climRemaining) {
                        throw new Error(
                            `Not enough Clim for ${quantity}x '${item.name}' (costs ${totalCost} Clim; ${budgets.climRemaining} Clim remaining).`,
                        );
                    }
                    const engineItem = toEngineLyrianItem(item);
                    const burden = resolveLyrianBurden(engineItem);
                    const kit = isLyrianKit(engineItem);
                    const material = isLyrianMaterial(engineItem);
                    const targetZone: LyrianStorageZone = input.storageZone
                        ? normalizeLyrianStorageZone(input.storageZone)
                        : 'combat';

                    if (targetZone !== 'combat' && input.equipped === true) {
                        throw new Error(
                            `Cannot equip '${item.name}' while stored in '${targetZone}'. Equip items in 'combat' zone, or omit equipped: true when stowing in '${targetZone}'.`,
                        );
                    }

                    const equipped = targetZone === 'combat'
                        ? (input.equipped ?? (engineItem.type === 'weapon' || engineItem.type === 'armor'))
                        : false;

                    // One row per item slug to match SQLite inventory_items (character_id, item_id) PK.
                    const existing = state.equipment.find((e) => e.slug === item.slug);
                    const nextQty = (existing?.quantity ?? 0) + quantity;
                    if (material && nextQty > LYRIAN_MATERIAL_STACK_CAP) {
                        throw new Error(
                            `Material stack cap: '${item.name}' would reach ${nextQty} units (cap ${LYRIAN_MATERIAL_STACK_CAP} per distinct material).`,
                        );
                    }

                    if (existing) {
                        existing.quantity = nextQty;
                        if (input.storageZone) {
                            existing.storageZone = targetZone;
                            if (targetZone !== 'combat') existing.equipped = false;
                        }
                        if (input.equipped !== undefined && existing.storageZone === 'combat') {
                            existing.equipped = input.equipped;
                        }
                    } else {
                        state.equipment.push({
                            sourceKey: item.slug,
                            slug: item.slug,
                            name: item.name,
                            unitCost,
                            quantity,
                            burden,
                            equipped,
                            storageZone: targetZone,
                            isKit: kit || undefined,
                            isMaterial: material || undefined,
                            type: item.type,
                            subType: item.subType,
                        });
                    }
                    notes.push(
                        `Added ${quantity}x ${item.name} to '${targetZone}' (${totalCost} Clim; unit burden ${burden}${targetZone === 'combat' ? `, +${burden * quantity} Combat Burden` : ', 0 Combat Burden while stored'}).`,
                    );
                }
                if (input.moveItem) {
                    const queryNorm = normalizedLookup(input.moveItem);
                    const entry = state.equipment.find(
                        (e) => e.slug === queryNorm || normalizedLookup(e.name) === queryNorm || normalizedLookup(e.sourceKey) === queryNorm,
                    );
                    if (!entry) throw new Error(`Item '${input.moveItem}' is not in the equipment cart.`);
                    if (input.storageZone === undefined && input.equipped === undefined) {
                        throw new Error('moveItem requires storageZone ("combat"|"pack"|"mount"|"airship") and/or equipped (true|false).');
                    }
                    const nextZone = input.storageZone ? normalizeLyrianStorageZone(input.storageZone) : entry.storageZone;
                    if (nextZone !== 'combat' && input.equipped === true) {
                        throw new Error(`Cannot equip '${entry.name}' while stored in '${nextZone}'. Move it to 'combat' first.`);
                    }
                    const prevZone = entry.storageZone;
                    entry.storageZone = nextZone;
                    if (nextZone !== 'combat') {
                        entry.equipped = false;
                    } else if (input.equipped !== undefined) {
                        entry.equipped = input.equipped;
                    }
                    notes.push(
                        `Updated ${entry.name}: zone '${prevZone}' -> '${entry.storageZone}'${entry.equipped ? ' (equipped)' : ''}`
                        + (entry.storageZone !== 'combat' ? ` (0 Combat Burden; ${LYRIAN_PACK_RETRIEVE_AP_COST} AP to retrieve in combat)` : '') + '.',
                    );
                }
                if (input.confirmStep === true) {
                    const postBudgets = computeDraftBudgets(state);
                    nextStep = 'review';
                    notes.push(
                        `Equipment locked in (Combat Burden ${postBudgets.combatBurden}/${postBudgets.burdenLimit}, ${postBudgets.climRemaining} Clim remaining)! Moving to Step 7 (Identity, Review & Finalize).`,
                    );
                } else if (notes.length === 0) {
                    throw new Error(
                        'Step 6 (equipment) expects addItem, removeItem, moveItem (+ storageZone/equipped), clearEquipment: true, or confirmStep: true to advance to Review.',
                    );
                }
                stepNote = notes.join(' ');
                break;
            }

            case 'review': {
                const updatedFields: string[] = [];
                if (input.name !== undefined) {
                    const trimmed = input.name.trim();
                    if (!trimmed) throw new Error('Character name cannot be empty.');
                    state.name = trimmed;
                    updatedFields.push(`name="${trimmed}"`);
                }
                if (input.background !== undefined) { state.background = input.background; updatedFields.push('background'); }
                if (input.alignment !== undefined) { state.alignment = input.alignment; updatedFields.push('alignment'); }
                if (input.gender !== undefined) { state.gender = input.gender; updatedFields.push('gender'); }
                if (input.ownerDiscordId !== undefined) { state.ownerDiscordId = input.ownerDiscordId; updatedFields.push('ownerDiscordId'); }
                if (input.ownerDiscordName !== undefined) { state.ownerDiscordName = input.ownerDiscordName; updatedFields.push('ownerDiscordName'); }
                if (input.tokenImageUrl !== undefined) { state.tokenImageUrl = input.tokenImageUrl; updatedFields.push('tokenImageUrl'); }
                if (input.tokenColor !== undefined) { state.tokenColor = input.tokenColor; updatedFields.push('tokenColor'); }
                if (input.tokenLabel !== undefined) { state.tokenLabel = input.tokenLabel; updatedFields.push('tokenLabel'); }

                if (updatedFields.length === 0) {
                    throw new Error(
                        'Step 7 (review) updates identity fields (name, background, alignment, gender, ownerDiscordId/Name). '
                        + 'To finalize and create the character after the player approves the full sheet, call creation_commit { draftId, playerConfirmedSheet: true }.',
                    );
                }
                stepNote = `Updated final character details (${updatedFields.join(', ')}). Show the complete review sheet to the player and wait for their explicit confirmation before calling creation_commit.`;
                break;
            }
        }

        const now = new Date().toISOString();
        state.stepLog.push({ step: currentStep, playerChoice, timestamp: now });

        const updated = this.draftRepo.update(record.id, {
            currentStep: nextStep,
            ownerDiscordId: state.ownerDiscordId ?? null,
            ownerDiscordName: state.ownerDiscordName ?? null,
            stateJson: JSON.stringify(state),
            updatedAt: now,
        });
        if (!updated) throw new Error(`Failed to save draft ${record.id}`);

        return this.formatDraftResponse(updated, state, {
            actionType: 'creation_step',
            includeOverview: false,
            browse: { query: input.query, category: input.category, limit: input.limit },
            message: `${stepNote} STOP here and wait for the player's reply before advancing.`,
        });
    }

    /** Step back one phase (or to an earlier targetStep), revalidating downstream selections. */
    goBack(input: CreationBackInput) {
        const record = this.requireActiveDraft(input.draftId);
        const currentStep = record.currentStep as LyrianCreationStep;
        const currentIdx = stepIndex(currentStep);

        if (currentIdx <= 0) {
            throw new Error('Already at Step 1a (race) — cannot go back further.');
        }

        let targetStep: LyrianCreationStep;
        if (input.targetStep) {
            const targetIdx = stepIndex(input.targetStep);
            if (targetIdx < 0 || targetIdx >= currentIdx) {
                throw new Error(
                    `Cannot jump back to "${input.targetStep}" from "${currentStep}" — targetStep must be an earlier step.`,
                );
            }
            targetStep = input.targetStep;
        } else {
            targetStep = LYRIAN_CREATION_STEPS[currentIdx - 1];
        }

        const state = parseDraftState(record);
        if (stepIndex(targetStep) <= stepIndex('derived_review')) {
            state.statsConfirmed = false;
        }

        const now = new Date().toISOString();
        const updated = this.draftRepo.update(record.id, {
            currentStep: targetStep,
            stateJson: JSON.stringify(state),
            updatedAt: now,
        });
        if (!updated) throw new Error(`Failed to update draft ${record.id}`);

        return this.formatDraftResponse(updated, state, {
            actionType: 'creation_back',
            includeOverview: false,
            message: `Moved back from ${STEP_META[currentStep].phaseLabel} to ${STEP_META[targetStep].phaseLabel}${input.reason ? ` (${input.reason})` : ''}. Existing valid selections were preserved.`,
        });
    }

    /** Commit a completed draft at Step 7 (`review`) into a real persisted Character in ONE Unit-of-Work. */
    commit(input: CreationCommitInput) {
        const record = this.requireActiveDraft(input.draftId);
        const currentStep = record.currentStep as LyrianCreationStep;
        if (currentStep !== 'review') {
            throw new Error(
                `Cannot commit draft ${record.id} yet: currently on "${currentStep}" (${STEP_META[currentStep].phaseLabel}). `
                + 'Characters can ONLY be finalized at Step 7 ("review") after walking the player through every step.',
            );
        }
        if (input.playerConfirmedSheet !== true) {
            throw new Error(
                'playerConfirmedSheet must be true — show the complete Step 7 review sheet to the player and get their explicit confirmation before committing.',
            );
        }

        const state = parseDraftState(record);
        if (input.name !== undefined) state.name = input.name.trim();
        if (input.background !== undefined) state.background = input.background;
        if (input.alignment !== undefined) state.alignment = input.alignment;
        if (input.gender !== undefined) state.gender = input.gender;
        if (input.ownerDiscordId !== undefined) state.ownerDiscordId = input.ownerDiscordId;
        if (input.ownerDiscordName !== undefined) state.ownerDiscordName = input.ownerDiscordName;

        const finalName = (state.name ?? state.workingName ?? '').trim();
        if (!finalName) {
            throw new Error('A character name is required before committing. Ask the player what they want to name their character first.');
        }
        if (!state.primaryRace || !state.baseMainStats || !state.baseSubStats) {
            throw new Error('Draft is missing required race or stat choices — cannot commit.');
        }

        const race = findLyrianPrimaryRace(state.primaryRace);
        if (!race) throw new Error(`Unknown primary race '${state.primaryRace}'.`);
        const ancestry = state.ancestry ? findLyrianAncestry(state.ancestry) : undefined;
        const clan = state.ancestry ? findLyrianClan(race, state.ancestry) : undefined;

        // Compute creation-time base + racial/ancestry stats BEFORE class Heart/Soul steps
        // (class Heart/Soul steps are applied live by LyrianProgressionService.unlockClassAbility below).
        const preClassState: LyrianCreationDraftState = { ...state, classes: [] };
        const { mainBonuses, subBonuses } = computeRaceAndAncestryBonuses(preClassState);
        const creationMainStats: LyrianMainStats = {
            power: Math.max(0, state.baseMainStats.power + (mainBonuses.power ?? 0)),
            focus: Math.max(0, state.baseMainStats.focus + (mainBonuses.focus ?? 0)),
            agility: Math.max(0, state.baseMainStats.agility + (mainBonuses.agility ?? 0)),
            toughness: Math.max(0, state.baseMainStats.toughness + (mainBonuses.toughness ?? 0)),
        };
        const creationSubStats: LyrianSubStats = {
            fitness: Math.max(0, state.baseSubStats.fitness + (subBonuses.fitness ?? 0)),
            cunning: Math.max(0, state.baseSubStats.cunning + (subBonuses.cunning ?? 0)),
            reason: Math.max(0, state.baseSubStats.reason + (subBonuses.reason ?? 0)),
            awareness: Math.max(0, state.baseSubStats.awareness + (subBonuses.awareness ?? 0)),
            presence: Math.max(0, state.baseSubStats.presence + (subBonuses.presence ?? 0)),
        };

        const budgets = computeDraftBudgets(state);
        const baseSpeed = state.ancestry ? (ANCESTRY_BASE_SPEED[state.ancestry.toLowerCase()] ?? 20) : 20;
        const initialDerived = computeLyrianDerivedStats({
            ...creationMainStats,
            ...creationSubStats,
            unitTier: 'pc',
            spiritCore: 0,
            baseSpeed,
            baseBurdenLimit: budgets.burdenLimit,
        });

        const slowStarterPenalty = hasBreakthrough(state, 'slow-starter') ? SLOW_STARTER_PENALTY : 0;
        const trainBonusExp = state.interludeActions.reduce(
            (sum, a) => sum + (CREATION_INTERLUDE_ACTIONS[a.id]?.exp ?? 0),
            0,
        );
        const jobBonusClim = state.interludeActions.reduce(
            (sum, a) => sum + (CREATION_INTERLUDE_ACTIONS[a.id]?.clim ?? 0),
            0,
        );
        const startingExp = (CREATION_CLASS_EXP_BASE - slowStarterPenalty) + budgets.humanBonusExpTotal + trainBonusExp;
        const startingIp = CREATION_IP_MAX - state.interludeActions.length;
        const startingClim = CREATION_STARTING_CLIM + jobBonusClim;

        const now = new Date().toISOString();
        const characterId = randomUUID();
        const demonHouseObj = state.demonHouse ? DEMON_HOUSES.find((h) => h.id === state.demonHouse) : undefined;
        const demonHouseAb = demonHouseObj ? findLyrianAbility(demonHouseObj.abilitySlug) : undefined;

        const backgroundParts: string[] = [];
        if (state.background?.trim()) backgroundParts.push(state.background.trim());
        if (demonHouseObj) backgroundParts.push(`Demon House ${demonHouseObj.name}${demonHouseAb ? ` (${demonHouseAb.name})` : ''}`);
        if (state.gender?.trim()) backgroundParts.push(`Gender: ${state.gender.trim()}`);

        const primaryClassName = state.classes[0]?.name ?? 'Adventurer';

        // 1. Insert the Character row (one writer: CharacterRepository)
        const characterRecord: Record<string, unknown> = {
            id: characterId,
            name: finalName,
            race: race.name,
            background: backgroundParts.length > 0 ? backgroundParts.join(' · ') : undefined,
            alignment: state.alignment,
            characterClass: primaryClassName,
            characterType: 'pc',
            hp: initialDerived.maxHp,
            maxHp: initialDerived.maxHp,
            mana: initialDerived.maxMana,
            maxMana: initialDerived.maxMana,
            mainStats: creationMainStats,
            subStats: creationSubStats,
            primaryRace: race.slug,
            ancestry: ancestry?.slug ?? clan?.slug,
            unitTier: 'pc',
            spiritCore: 0,
            exp: startingExp,
            storedExp: 0,
            skyboundCompleted: false,
            interludePoints: startingIp,
            errandPoints: startingIp,
            clim: startingClim,
            currency: { clim: startingClim },
            creationBreakthroughExp: CREATION_BT_BUDGET,
            burdenLimit: budgets.burdenLimit,
            skills: {},
            expertises: [],
            elementalMasteries: state.elementalMastery ? [state.elementalMastery] : [],
            languages: [...race.proficiencies],
            resistances: [],
            vulnerabilities: [],
            immunities: [],
            knownSpells: demonHouseAb ? [demonHouseAb.name] : [],
            preparedSpells: [],
            cantripsKnown: [],
            ownerDiscordId: state.ownerDiscordId ?? null,
            ownerDiscordName: state.ownerDiscordName ?? null,
            tokenImageUrl: state.tokenImageUrl ?? null,
            tokenColor: state.tokenColor ?? null,
            tokenLabel: state.tokenLabel ?? null,
            createdAt: now,
            updatedAt: now,
        };
        this.characterRepo.create(characterRecord as unknown as Character);

        // 2. Replay Step 3 Creation-Pool Breakthroughs (300 free pool [+0 SC] + Human +100 spillover [+SC]).
        //    allowSplitCreationPool: true guarantees a breakthrough straddling the 300 boundary
        //    consumes the remaining free pool first (+0 SC) and only charges the spillover to real EXP (+SC)!
        const breakthroughsApplied: Array<{
            slug: string;
            name: string;
            cost: number;
            pool: 'creation' | 'exp' | 'split';
            creationPoolSpent: number;
            realExpSpent: number;
            spiritCoreGained: number;
        }> = [];
        const step3Breakthroughs = state.breakthroughs.filter((b) => (b.pool ?? 'creation') !== 'exp');
        const step4Breakthroughs = state.breakthroughs.filter((b) => b.pool === 'exp');

        for (const bt of step3Breakthroughs) {
            const res = this.progression.buyBreakthrough(characterId, bt.slug, {
                useCreationPool: true,
                allowSplitCreationPool: true,
            });
            breakthroughsApplied.push({
                slug: res.breakthroughId,
                name: res.name,
                cost: res.costs.expSpent,
                pool: res.costs.pool,
                creationPoolSpent: res.costs.creationPoolSpent ?? (res.costs.pool === 'creation' ? res.costs.expSpent : 0),
                realExpSpent: res.costs.realExpSpent ?? res.costs.spiritCoreGained,
                spiritCoreGained: res.costs.spiritCoreGained,
            });
        }

        // 3. Finalize creation breakthrough pool IMMEDIATELY after Step 3 so unused
        //    free creation pool EXP is discarded before Step 4 real-EXP purchases!
        const finalized = this.progression.finalizeCreation(characterId);

        // 4a. Replay Step 4 Classes & Internal Ladder Steps 1..7
        const classesApplied: Array<{ slug: string; name: string; tier: number; targetLevel: number; mastered: boolean; netExpSpent: number }> = [];
        for (const cls of state.classes) {
            const unlockRes = this.progression.unlockClass(characterId, cls.slug, {
                overrideRequirements: cls.overrideRequirements,
            });
            let netExpSpent = unlockRes.costs.expNet;
            let mastered = false;
            for (let step = 1; step <= cls.targetLevel; step += 1) {
                const stepRes = this.progression.unlockClassAbility(characterId, cls.slug, {
                    skillChoice: cls.skillChoice ?? 'allocated_in_skills_step',
                    heartChoice: cls.heartChoice,
                    soulChoice: cls.soulChoice,
                });
                netExpSpent += stepRes.costs.expNet;
                mastered = stepRes.mastered;
            }
            classesApplied.push({
                slug: cls.slug,
                name: cls.name,
                tier: cls.tier,
                targetLevel: cls.targetLevel,
                mastered,
                netExpSpent,
            });
        }

        // 4b. Replay Step 4 Real-EXP Breakthroughs (0 IP, 100% real EXP -> +Spirit Core)
        for (const bt of step4Breakthroughs) {
            const res = this.progression.buyBreakthrough(characterId, bt.slug, {
                useCreationPool: false,
            });
            breakthroughsApplied.push({
                slug: res.breakthroughId,
                name: res.name,
                cost: res.costs.expSpent,
                pool: res.costs.pool,
                creationPoolSpent: 0,
                realExpSpent: res.costs.expSpent,
                spiritCoreGained: res.costs.spiritCoreGained,
            });
        }

        // 5. Apply Skills & Expertises (against total 10 + class step-2 pool)
        const hasSkillEntries = Object.keys(state.skills).length > 0 || state.expertises.length > 0;
        if (hasSkillEntries) {
            this.progression.allocateSkills(characterId, {
                points: budgets.skillPointsTotal,
                skills: state.skills,
                expertises: state.expertises,
            });
        }

        // 6. Materialize & persist Equipment with exact storageZone, equipped, slot, and quantity + deduct Clim
        const itemsGranted: Array<{
            itemId: string;
            name: string;
            quantity: number;
            equipped: boolean;
            storageZone: LyrianStorageZone;
            totalCost: number;
        }> = [];
        let totalItemCost = 0;
        for (const eq of state.equipment) {
            const mat = materializeLyrianItem(this.itemRepo, eq.sourceKey);
            const zone = normalizeLyrianStorageZone(eq.storageZone);
            const isEquipped = zone === 'combat' && eq.equipped;
            const slot = isEquipped
                ? (/shield/i.test(mat.item.name)
                    ? 'off_hand'
                    : mat.item.type === 'armor'
                        ? 'armor'
                        : mat.item.type === 'weapon'
                            ? 'main_hand'
                            : 'equipped')
                : undefined;
            this.inventoryRepo.setEntry(characterId, mat.item.id, {
                quantity: eq.quantity,
                equipped: isEquipped,
                slot,
                storageZone: zone,
            });
            const cost = eq.unitCost * eq.quantity;
            totalItemCost += cost;
            itemsGranted.push({
                itemId: mat.item.id,
                name: mat.item.name,
                quantity: eq.quantity,
                equipped: isEquipped,
                storageZone: zone,
                totalCost: cost,
            });
        }

        // Apply Wide Circuits mana bonus & deduct Clim spent on equipment
        const preFinalChar = this.characterRepo.findById(characterId)!;
        const wideCircuitsBonus = countBreakthroughsMatching(state, (slug) => slug.startsWith('wide-circuits'));
        const finalClim = Math.max(0, (preFinalChar.clim ?? 0) - totalItemCost);
        const postPatch: Partial<Character> = {
            clim: finalClim,
            currency: { clim: finalClim },
        };
        if (wideCircuitsBonus > 0) {
            const nextMaxMana = (preFinalChar.maxMana ?? 0) + wideCircuitsBonus;
            postPatch.maxMana = nextMaxMana;
            postPatch.mana = nextMaxMana;
        }
        const finalCharacter = this.characterRepo.update(characterId, postPatch);
        if (!finalCharacter) throw new Error(`Failed to finalize character ${characterId}`);

        // 7. Mark draft committed
        this.draftRepo.update(record.id, {
            status: 'committed',
            characterId,
            stateJson: JSON.stringify(state),
            updatedAt: new Date().toISOString(),
        });

        const finalSpiritCore = finalCharacter.spiritCore ?? 0;
        const spiritCoreBreakdown: SpiritCoreBreakdown = {
            ...budgets.spiritCoreBreakdown,
            total: finalSpiritCore,
            astraResistance: Math.floor(finalSpiritCore / 500),
        };

        return {
            success: true,
            actionType: 'creation_commit' as const,
            draftId: record.id,
            characterId,
            character: finalCharacter,
            spiritCoreBreakdown,
            breakthroughsApplied,
            discardedCreationBreakthroughExp: finalized.discardedExp,
            classesApplied,
            itemsGranted,
            burdenSummary: budgets.burdenSummary,
            interludeActions: state.interludeActions,
            message: `Finalized and created Lyrian character "${finalCharacter.name}" (${race.name}${ancestry ? ` / ${ancestry.name}` : clan ? ` / ${clan.name}` : ''}) — Spirit Core ${finalSpiritCore} (Astra Resistance ${spiritCoreBreakdown.astraResistance}), ${finalCharacter.exp ?? 0} EXP remaining, ${finalCharacter.clim ?? 0} Clim remaining.`,
        };
    }

    /** Cancel/abandon an active creation draft. */
    cancel(draftId: string) {
        const record = this.requireDraft(draftId);
        if (record.status === 'committed') {
            throw new Error(`Draft ${draftId} was already committed as character ${record.characterId} and cannot be cancelled.`);
        }
        this.draftRepo.update(draftId, { status: 'cancelled' });
        return {
            success: true,
            actionType: 'creation_cancel' as const,
            draftId,
            status: 'cancelled' as const,
            message: `Cancelled character creation draft ${draftId}. Call creation_start anytime to start fresh.`,
        };
    }

    // ── Internal helpers ────────────────────────────────────────────────────

    private requireDraft(draftId: string): CreationDraftRecord {
        const record = this.draftRepo.findById(draftId);
        if (!record) {
            throw new Error(`Character creation draft '${draftId}' not found. Call creation_start to begin a new draft or creation_status to list active drafts.`);
        }
        return record;
    }

    private requireActiveDraft(draftId: string): CreationDraftRecord {
        const record = this.requireDraft(draftId);
        if (record.status !== 'active') {
            throw new Error(
                `Character creation draft '${draftId}' is '${record.status}'`
                + (record.characterId ? ` (committed as character ${record.characterId})` : '')
                + ' and can no longer be edited.',
            );
        }
        return record;
    }

    private validateClassLadderPicks(
        klass: LyrianClass,
        targetLevel: number,
        heartChoice?: string,
        soulChoice?: string,
    ): { heartChoice?: string; soulChoice?: string } {
        const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
        let resolvedHeart = heartChoice?.trim().toLowerCase();
        let resolvedSoul = soulChoice?.trim().toLowerCase();

        if (targetLevel >= 4 && heartOptions.length > 0) {
            if (!resolvedHeart) {
                if (heartOptions.length === 1) {
                    resolvedHeart = heartOptions[0];
                } else {
                    throw new Error(
                        `Step 4 (Heart) of '${klass.name}' requires heartChoice — choose one of: ${heartOptions.join(', ')}.`,
                    );
                }
            } else if (!heartOptions.includes(resolvedHeart)) {
                throw new Error(
                    `Invalid heartChoice '${heartChoice}' for '${klass.name}' — valid options: ${heartOptions.join(', ')}.`,
                );
            }
        }

        if (targetLevel >= 6 && soulOptions.length > 0) {
            if (!resolvedSoul) {
                if (soulOptions.length === 1) {
                    resolvedSoul = soulOptions[0];
                } else {
                    throw new Error(
                        `Step 6 (Soul) of '${klass.name}' requires soulChoice — choose one of: ${soulOptions.join(', ')}.`,
                    );
                }
            } else if (!soulOptions.includes(resolvedSoul)) {
                throw new Error(
                    `Invalid soulChoice '${soulChoice}' for '${klass.name}' — valid options: ${soulOptions.join(', ')}.`,
                );
            }
        }

        return { heartChoice: resolvedHeart, soulChoice: resolvedSoul };
    }

    /** Remove downstream breakthroughs/classes that became ineligible after an earlier edit. */
    private revalidateDownstream(state: LyrianCreationDraftState): void {
        state.breakthroughs = state.breakthroughs.filter((b) => {
            const rec = findLyrianBreakthrough(b.slug);
            return rec ? checkBreakthroughEligibility(rec, state).eligible : true;
        });
        // Re-check class requirements in order
        const keptClasses: DraftClassEntry[] = [];
        for (const cls of state.classes) {
            const klass = findLyrianClass(cls.slug);
            if (!klass) continue;
            if (cls.overrideRequirements) {
                keptClasses.push(cls);
                continue;
            }
            const tempState: LyrianCreationDraftState = { ...state, classes: keptClasses };
            const check = evaluateClassRequirements(klass.requirements, buildRequirementContextFromDraft(tempState));
            if (check.met) keptClasses.push(cls);
        }
        state.classes = keptClasses;
    }

    private formatDraftResponse(
        record: CreationDraftRecord,
        state: LyrianCreationDraftState,
        opts: {
            actionType: 'creation_start' | 'creation_status' | 'creation_step' | 'creation_back';
            includeOverview: boolean;
            browse?: { query?: string; category?: string; limit?: number };
            message: string;
        },
    ) {
        const currentStep = record.currentStep as LyrianCreationStep;
        const budgets = computeDraftBudgets(state);
        const { effectiveMainStats, effectiveSubStats, statBonusSources, derivedStats } = computeEffectiveStats(state);
        const stepGuide = buildStepGuide(currentStep, state, budgets);
        const options = buildStepOptions(currentStep, state, opts.browse);
        const pacing = buildPacingBlock(currentStep, state, budgets);

        const completedIdx = stepIndex(currentStep);
        const progress = LYRIAN_CREATION_STEPS.map((s, idx) => ({
            step: s,
            stepNumber: STEP_META[s].stepNumber,
            status: idx < completedIdx ? 'completed' : idx === completedIdx ? 'current' : 'locked',
        }));

        return {
            success: true,
            actionType: opts.actionType,
            draftId: record.id,
            status: record.status,
            step: currentStep,
            stepNumber: stepGuide.stepNumber,
            totalSteps: 7,
            phaseLabel: stepGuide.phaseLabel,
            pacing,
            ...(opts.includeOverview ? { systemOverview: SYSTEM_OVERVIEW } : {}),
            stepGuide,
            options,
            draftSummary: {
                name: state.name ?? state.workingName ?? null,
                primaryRace: state.primaryRace ?? null,
                ancestry: state.ancestry ?? null,
                demonHouse: state.demonHouse ?? null,
                humanMainStat: state.humanMainStat ?? null,
                humanSubStat: state.humanSubStat ?? null,
                elementalMastery: state.elementalMastery ?? null,
                baseMainStats: state.baseMainStats ?? null,
                baseSubStats: state.baseSubStats ?? null,
                effectiveMainStats,
                effectiveSubStats,
                statBonusSources,
                derivedStats,
                breakthroughs: state.breakthroughs,
                classes: state.classes,
                interludeActions: state.interludeActions,
                skills: state.skills,
                expertises: state.expertises,
                equipment: state.equipment,
                budgets,
                completedSteps: state.stepLog.length,
            },
            progress,
            message: opts.message,
        };
    }
}
