/**
 * Consolidated Character Management Tool
 *
 * Replaces 8 individual tools with a single action-based tool:
 * - create_character -> action: 'create'
 * - get_character -> action: 'get'
 * - update_character -> action: 'update'
 * - list_characters -> action: 'list'
 * - delete_character -> action: 'delete'
 * - add_xp -> action: 'add_xp' (Lyrian characters: LyrianProgressionService.addExp, P4.5)
 * - get_level_progression -> action: 'get_progression'
 * - level_up -> action: 'level_up'
 * - complete_skybound_trial -> action: 'complete_skybound_trial' (P4.5)
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import type { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { EncounterRepository } from '../../storage/repos/encounter.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { ClassProgressionRepo, EXP_PER_CLASS_TIER } from '../../storage/repos/class-progression.repo.js';
import { resolveCombatEngine } from '../handlers/combat-handlers.js';
import type Database from 'better-sqlite3';
import {
    SkillProficiencySchema,
    SaveProficiencySchema,
    CharacterSchema,
    NPCSchema,
    LyrianMainStatsSchema,
    LyrianSubStatsSchema,
    LyrianUnitTierSchema,
    LyrianInjurySchema,
    LYRIAN_MAIN_STAT_ARRAY,
    LYRIAN_SUB_STAT_ARRAY,
    lyrianClanSlug,
    validateCreationMainStats,
    validateCreationSubStats,
    validateRaceAncestryPairing,
    type LyrianMainStats,
    type LyrianSubStats,
    type LyrianUnitTier,
    type Character,
    type NPC,
} from '../../schema/character.js';
import {
    ItemSchema,
    LyrianStorageZoneSchema,
    type Item,
} from '../../schema/inventory.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import {
    LyrianSkillsRecordSchema,
    LyrianExpertiseSchema,
    LYRIAN_MAIN_SKILLS,
    LYRIAN_MAIN_SKILL_SUBSTAT,
    LYRIAN_SUB_STATS,
    type LyrianSubStat,
} from '../../schema/skills.js';
import {
    getLyrianCatalog,
    getLyrianCharacterOptions,
    findLyrianPrimaryRace,
    findLyrianAncestry,
    findLyrianAbility,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianKeyAbility,
    normalizedLookup,
} from '../../content/lyrian-catalog.js';
import type {
    LyrianPrimaryRace as LyrianPrimaryRaceRecord,
    LyrianAncestry as LyrianAncestryRecord,
    LyrianStatBonuses,
    LyrianTrueAbility,
} from '../../content/lyrian-catalog.schema.js';
import { computeLyrianDerivedStats } from '../../engine/lyrian/derived-stats.js';
import { extractEquippedArmorLoadout } from '../../engine/lyrian/armor.js';
import { evaluateAstraExposure, getAstraCorruptionEffects } from '../../engine/lyrian/astra-corruption.js';
import { validateSkillAllocation } from '../../engine/lyrian/skill-caps.js';
import { isLyrianKit, resolveLyrianBurden } from '../../engine/lyrian/burden.js';
import {
    LyrianProgressionService,
    LyrianBreakthroughNotFoundError,
    LyrianClassNotFoundError,
    LYRIAN_SPIRIT_CORE_EXP_CAP,
    LYRIAN_CLASS_STEP_EXP_COST,
    lyrianClassLadderLength,
    lyrianClassStepStatOptions,
} from '../../services/lyrian-progression.service.js';
import {
    LyrianCharacterCreationService,
    LYRIAN_CREATION_STEPS,
} from '../../services/lyrian-character-creation.service.js';
import {
    buildDiscordSheetPayload,
    DISCORD_SHEET_DEFAULT_VIEW,
    DISCORD_SHEET_VIEWS,
    type DiscordSheetAbility,
    type DiscordSheetGearItem,
    type DiscordSheetPayload,
    type DiscordSheetView,
} from '../utils/discord-sheet.js';
import {
    buildDiscordSheetV2Payload,
    DISCORD_SHEET_V2_DEFAULT_TAB,
    DISCORD_SHEET_V2_TABS,
    mapLegacyViewToV2Tab,
    type DiscordSheetV2GearItem,
    type DiscordSheetV2Payload,
    type DiscordSheetV2Tab,
} from '../utils/discord-sheet-v2.js';
import {
    ASCHAR_FORMAT,
    ASCHAR_VERSION,
    buildAscharEnvelope,
    convertAscharToEngineData,
} from '../utils/aschar-adapter.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { RichFormatter, prettifyLyrianToken } from '../utils/formatter.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['create', 'get', 'update', 'list', 'delete', 'add_xp', 'get_progression', 'level_up', 'options', 'unlock_class', 'unlock_class_ability', 'buy_breakthrough', 'finalize_creation', 'complete_skybound_trial', 'allocate_skills', 'grant_elemental_mastery', 'evaluate_astra_exposure', 'discord_sheet', 'wizard_options', 'discord_wizard', 'wizard_submit', 'export_character', 'import_character', 'export_aschar', 'import_aschar', 'set_token', 'clear_token', 'creation_start', 'creation_status', 'creation_step', 'creation_back', 'creation_commit', 'creation_cancel'] as const;
type CharacterAction = typeof ACTIONS[number];

const CharacterTypeSchema = z.enum(['pc', 'npc', 'enemy', 'neutral']);

const XP_TABLE: Record<number, number> = {
    1: 0, 2: 300, 3: 900, 4: 2700, 5: 6500, 6: 14000, 7: 23000, 8: 34000,
    9: 48000, 10: 64000, 11: 85000, 12: 100000, 13: 120000, 14: 140000,
    15: 165000, 16: 195000, 17: 225000, 18: 265000, 19: 305000, 20: 355000
};

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        db,
        characterRepo: new CharacterRepository(db)
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const StatsSchema = z.object({
    str: z.number().int().min(0).default(10),
    dex: z.number().int().min(0).default(10),
    con: z.number().int().min(0).default(10),
    int: z.number().int().min(0).default(10),
    wis: z.number().int().min(0).default(10),
    cha: z.number().int().min(0).default(10),
});

const CreateSchema = z.object({
    action: z.literal('create'),
    name: z.string().min(1).describe('Character name (required)'),
    class: z.string().optional().default('Adventurer'),
    race: z.string().optional().default('Human'),
    background: z.string().optional(),
    alignment: z.string().optional(),
    stats: StatsSchema.optional().default({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }),
    hp: z.number().int().min(1).optional(),
    maxHp: z.number().int().min(1).optional(),
    ac: z.number().int().min(0).optional(),
    level: z.number().int().min(1).max(20).optional().default(1)
        .describe('Starting character level 1–20 (LEGACY 5e XP-table path only — Lyrian characters have NO character level: EXP/Spirit Core power plus per-class tier 1–3 and internal class levels 0–7)'),
    characterType: CharacterTypeSchema.optional().default('pc'),
    factionId: z.string().optional(),
    behavior: z.string().optional(),
    cantripsKnown: z.array(z.string()).optional().default([]),
    knownSpells: z.array(z.string()).optional().default([]),
    preparedSpells: z.array(z.string()).optional().default([]),
    resistances: z.array(z.string()).optional().default([]),
    vulnerabilities: z.array(z.string()).optional().default([]),
    immunities: z.array(z.string()).optional().default([]),
    skillProficiencies: z.array(SkillProficiencySchema).optional(),
    saveProficiencies: z.array(SaveProficiencySchema).optional(),
    expertise: z.array(z.string()).optional(),
    armorProficiencies: z.array(z.string()).optional(),
    weaponProficiencies: z.array(z.string()).optional(),
    toolProficiencies: z.array(z.string()).optional(),
    languages: z.array(z.string()).optional(),

    // ── Lyrian Chronicles v0.13.3 creation (P3.7) ─────────────────────────
    // Present => the 6-step Lyrian flow (see handleLyrianCreate). All absent
    // => the legacy path (self-contained since P12.4 — no SRD class data).
    primaryRace: z.string().optional()
        .describe('Lyrian primary race (human, demon, chimera, fae, youkai); catalog-validated, case-insensitive. Defaults to human'),
    ancestry: z.string().optional()
        .describe('Lyrian ancestry (subrace); must belong to primaryRace (Demon: a canon clan — Aerial Mages / Magical Artillery / Saboteurs; Human: none). Alias: subrace'),
    subrace: z.string().optional()
        .describe('Alias of ancestry (Discord creation wizard); same validation + canonical slug persistence'),
    mainStats: LyrianMainStatsSchema.optional()
        .describe('Lyrian main stats — base assignment from the canon array [5,4,4,3], any order'),
    subStats: LyrianSubStatsSchema.optional()
        .describe('Lyrian sub stats — base assignment from the canon array [5,4,3,2,1], any order'),
    unitTier: LyrianUnitTierSchema.optional()
        .describe('Lyrian combat unit tier; non-pc tiers skip stat-array enforcement (NPCs/bosses)'),
    allowCustomStats: z.boolean().optional()
        .describe('Skip creation stat-array enforcement for arbitrary stat spreads'),
    humanStatBonuses: z.array(z.string()).optional()
        .describe('Stat picks for choice-form racial bonuses (Human: "+1 in the main stat of your choice and +1 in the substat of your choice")'),
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Lyrian starting skill points by skill id (10-point creation pool)'),
    expertises: z.array(LyrianExpertiseSchema).optional()
        .describe('Lyrian starting expertises ({skill, topic, points}); expertise points cost double the pool'),
    creationBreakthroughExp: z.number().int().min(0).optional()
        .describe('Override the creation breakthrough EXP pool (canon: 300 for new PCs)'),
    exp: z.number().int().min(0).optional()
        .describe('Override starting class EXP (canon: 1000 for new PCs)'),
    interludePoints: z.number().int().min(0).optional()
        .describe('Override starting Interlude Points (canon: 3 for new PCs)'),
    clim: z.number().int().min(0).optional()
        .describe('Override starting Clim (canon: 3000 for new PCs)'),

    // Discord player/owner tracking — multi-player Discord games.
    ownerDiscordId: z.string().nullable().optional()
        .describe('Discord user ID (snowflake) of the player owning this character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Discord display name / handle of the owning player (e.g. "Canin" or "@canin")'),

    // BM-A1: token visual identity — carried onto the encounter token.
    tokenImageUrl: z.string().nullable().optional()
        .describe('Custom portrait/token image URL for this character'),
    tokenColor: z.string().nullable().optional()
        .describe('Token color override (hex #RRGGBB, e.g. #3b82f6)'),
    tokenLabel: z.string().nullable().optional()
        .describe('Short token label override (1-4 chars, e.g. "KI", "HF")'),
});

const GetSchema = z.object({
    action: z.literal('get'),
    characterId: z.string().describe('Character ID to retrieve')
});

const conditionSchema = () => z.object({
    name: z.string(),
    duration: z.number().int().optional(),
    source: z.string().optional()
});

const UpdateSchema = z.object({
    action: z.literal('update'),
    characterId: z.string().describe('Character ID to update'),
    name: z.string().min(1).optional(),
    race: z.string().optional(),
    class: z.string().optional(),
    hp: z.number().int().min(0).optional(),
    maxHp: z.number().int().min(1).optional(),
    ac: z.number().int().min(0).optional(),
    level: z.number().int().min(1).max(20).optional()
        .describe('Character level 1–20 (legacy 5e only — Lyrian characters have no character level; class tier 1–3 and internal class levels 0–7 are per-class)'),
    characterType: CharacterTypeSchema.optional(),
    stats: StatsSchema.partial().optional(),
    cantripsKnown: z.array(z.string()).optional(),
    knownSpells: z.array(z.string()).optional(),
    preparedSpells: z.array(z.string()).optional(),
    skillProficiencies: z.array(SkillProficiencySchema).optional(),
    saveProficiencies: z.array(SaveProficiencySchema).optional(),
    expertise: z.array(z.string()).optional(),
    armorProficiencies: z.array(z.string()).optional(),
    weaponProficiencies: z.array(z.string()).optional(),
    toolProficiencies: z.array(z.string()).optional(),
    languages: z.array(z.string()).optional(),
    conditions: z.array(conditionSchema()).optional(),
    addConditions: z.array(conditionSchema()).optional(),
    removeConditions: z.array(z.string()).optional(),
    background: z.string().optional(),
    alignment: z.string().optional(),

    // ── Lyrian Chronicles v0.13.3 fields (P3.8) ─────────────────────────
    // Full-object replacement for stats/skills/injuries (post-creation values
    // may leave the canon creation arrays); scalars map straight through.
    // Derived stats are recomputed on the response, never stored.
    mainStats: LyrianMainStatsSchema.optional()
        .describe('Replace Lyrian main stats (full object; post-creation values may leave the canon arrays)'),
    subStats: LyrianSubStatsSchema.optional()
        .describe('Replace Lyrian sub stats (full object)'),
    primaryRace: z.string().optional()
        .describe('Lyrian primary race (human, demon, chimera, fae, youkai); ancestry pairing is validated'),
    ancestry: z.string().optional()
        .describe('Lyrian ancestry; must belong to the effective primary race (Demon: a canon clan). Alias: subrace'),
    subrace: z.string().optional()
        .describe('Alias of ancestry (Discord creation wizard); same validation + canonical slug persistence'),
    unitTier: LyrianUnitTierSchema.optional(),
    spiritCore: z.number().int().min(0).optional(),
    exp: z.number().int().min(0).optional(),
    storedExp: z.number().int().min(0).max(1000).optional(),
    skyboundCompleted: z.boolean().optional(),
    mana: z.number().int().min(0).optional(),
    maxMana: z.number().int().min(0).optional(),
    tempHp: z.number().int().min(0).optional(),
    tempMana: z.number().int().min(0).optional(),
    interludePoints: z.number().int().min(0).optional(),
    errandPoints: z.number().int().min(0).optional(),
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Replace Lyrian skill points by skill id (P3.4 caps enforced at the effective Spirit Core)'),
    expertises: z.array(LyrianExpertiseSchema).optional(),
    elementalMasteries: z.array(z.string()).optional(),
    injuries: z.array(LyrianInjurySchema).optional()
        .describe('Replace the injury list (injury effects feed derived stats: Head -1 AP, Muscle -2 RP, Leg/Foot speed, Wound, Eye, broken hands)'),
    starvationLevel: z.number().int().min(0).optional(),
    astraCorruptionLevel: z.number().int().min(0).max(7).optional(),
    burdenLimit: z.number().int().min(0).optional(),
    clim: z.number().int().min(0).optional()
        .describe('Clim carried (mirrored into currency.clim)'),

    // Discord player/owner tracking — multi-player Discord games.
    ownerDiscordId: z.string().nullable().optional()
        .describe('Discord user ID (snowflake) of the player owning this character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Discord display name / handle of the owning player (e.g. "Canin" or "@canin")'),

    // BM-A1: token visual identity — carried onto the encounter token.
    tokenImageUrl: z.string().nullable().optional()
        .describe('Custom portrait/token image URL for this character'),
    tokenColor: z.string().nullable().optional()
        .describe('Token color override (hex #RRGGBB, e.g. #3b82f6)'),
    tokenLabel: z.string().nullable().optional()
        .describe('Short token label override (1-4 chars, e.g. "KI", "HF")'),
});

const ListSchema = z.object({
    action: z.literal('list'),
    characterType: CharacterTypeSchema.optional()
});

const DeleteSchema = z.object({
    action: z.literal('delete'),
    characterId: z.string().describe('Character ID to delete')
});

const AddXpSchema = z.object({
    action: z.literal('add_xp'),
    characterId: z.string().describe('Character ID'),
    amount: z.number().int().min(1).describe('Amount of XP to add')
});

const GetProgressionSchema = z.object({
    action: z.literal('get_progression'),
    level: z.number().int().min(1).max(20).describe('Level to check progression for')
});

const LevelUpSchema = z.object({
    action: z.literal('level_up'),
    characterId: z.string().describe('Character ID'),
    hpIncrease: z.number().int().min(0).optional(),
    targetLevel: z.number().int().min(2).max(20).optional()
});

const OptionCategorySchema = z.enum([
    'all',
    'primaryRaces',
    'ancestries',
    'classes',
    'breakthroughs',
    'keywords',
    'weaponGroups',
    'armorTypes',
]);

const OptionsSchema = z.object({
    action: z.literal('options'),
    category: OptionCategorySchema.optional().default('all'),
    query: z.string().optional().describe('Optional case-insensitive name filter')
});

const UnlockClassSchema = z.object({
    action: z.literal('unlock_class'),
    characterId: z.string().describe('Character ID unlocking the class'),
    class: z.string().describe('Lyrian class to unlock (name, slug, or id; catalog-resolved — close matches are suggested on a miss)'),
    mentored: z.boolean().optional()
        .describe('Mentor Class errand: spend 1 Errand Point (EP) instead of 1 Interlude Point (the mentor spends the IP); the student still pays the EXP'),
    overrideRequirements: z.boolean().optional()
        .describe('GM override: skip the class requirements check'),
    unusableKeyAbilities: z.array(z.string()).optional()
        .describe('Key ability ids/slugs/names the character literally cannot use — full EXP refund (canon: Living Lightning for Arachne/Centaur)'),
    partialKeyAbilities: z.array(z.string()).optional()
        .describe('Key ability ids/slugs/names the character has everything of but not exactly — half EXP refund'),
});

const UnlockClassAbilitySchema = z.object({
    action: z.literal('unlock_class_ability'),
    characterId: z.string().describe('Character ID advancing the class ladder'),
    class: z.string().describe('Lyrian class whose ladder is being advanced (name, slug, or id; catalog-resolved — close matches are suggested on a miss)'),
    skillChoice: z.any().optional()
        .describe('Step 2 (skills) passive pick: where the "+5 skill points" go (string, skill list, or {skill: points}; expertise points cost 2x) — recorded in stepChoices'),
    heartChoice: z.string().optional()
        .describe('Step 4 (Heart) passive pick: which sub stat gains +1 (validated against the class step text; forced single-option steps need no pick)'),
    soulChoice: z.string().optional()
        .describe('Step 6 (Soul) passive pick: which main stat gains +1 (validated against the class step text; forced single-option steps need no pick)'),
    unusableAbilities: z.array(z.string()).optional()
        .describe('Ladder ability ids/slugs/names the character literally cannot use — full EXP refund'),
    partialAbilities: z.array(z.string()).optional()
        .describe('Ladder ability ids/slugs/names the character has everything of but not exactly — half EXP refund'),
});

const BuyBreakthroughSchema = z.object({
    action: z.literal('buy_breakthrough'),
    characterId: z.string().describe('Character ID buying the breakthrough'),
    breakthrough: z.string().describe('Lyrian breakthrough to buy (name, slug, or id; catalog-resolved — close matches are suggested on a miss)'),
    useCreationPool: z.boolean().optional()
        .describe('Spend from the 300 EXP character-creation breakthrough pool instead of normal EXP (pool EXP does NOT add to Spirit Core; leftover pool EXP is removed by finalize_creation)'),
});

const FinalizeCreationSchema = z.object({
    action: z.literal('finalize_creation'),
    characterId: z.string().describe('Character ID finalizing character creation'),
});

const CompleteSkyboundTrialSchema = z.object({
    action: z.literal('complete_skybound_trial'),
    characterId: z.string().describe('Character ID undertaking the Skybound Trial'),
    helperSpiritCores: z.array(z.number().int().min(0)).optional()
        .describe('Spirit Core of each trial helper — "Due to the nature of the test, help from characters above 10000 SC is prohibited" (a helper above 10000 rejects the trial)'),
});

const AllocateSkillsSchema = z.object({
    action: z.literal('allocate_skills'),
    characterId: z.string().describe('Character ID allocating skill points'),
    points: z.number().int().min(1).optional()
        .describe('Skill-point budget the allocation must fit ("Players start with 10 skill points that can be distributed at their choice"). Expertise costs half — "Any skill point added as expertise grants 2 points instead of 1" — charged as 2×skillPts + expertisePts ≤ 2×points. Omit for an unbounded grant (caps still apply).'),
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Skill points added directly to each Lyrian skill (1 pt = +1 skill pt), merged onto existing totals'),
    expertises: z.array(LyrianExpertiseSchema).optional()
        .describe('Expertise points added per {skill, topic} (1 skill pt = 2 expertise pts), merged onto existing expertises; P3.3 domains + P3.4 caps validated on the resulting totals'),
});

const GrantElementalMasterySchema = z.object({
    action: z.literal('grant_elemental_mastery'),
    characterId: z.string().describe('Character ID gaining the elemental mastery'),
    element: z.string().describe('Element mastered: fire | water | earth | wind | lightning | frost | arcane | holy | dark (case-insensitive; "ice" aliases frost per Ryujin\'s Mastery). Idempotent — re-granting a held element is a no-op.'),
});

const EvaluateAstraExposureSchema = z.object({
    action: z.literal('evaluate_astra_exposure'),
    characterId: z.string().describe('Character ID to evaluate Astra exposure for'),
    areaAstraLevel: z.number().int().min(0)
        .describe('Astra level of the area the character is in (or the astra level an effect directly imposes)'),
    apply: z.boolean().optional().default(true)
        .describe('Persist astraCorruptionLevel = the resolved stage on the character (default true); false = dry-run evaluation only'),
    clear: z.boolean().optional()
        .describe('Reset astraCorruptionLevel to 0 and clear the stage-7 Fiend marker (leaving the area / cured / GM override)'),
});

const DiscordSheetSchema = z.object({
    action: z.literal('discord_sheet'),
    characterId: z.string().optional()
        .describe('Character ID (preferred lookup key; wins over name when both are passed)'),
    name: z.string().optional()
        .describe('Character name — case-insensitive exact match, then unique substring; used when characterId is omitted'),
    view: z.enum(DISCORD_SHEET_VIEWS).optional()
        .describe('Legacy 9-tab sheet view (default: overview — or combat when the character is in an active encounter)'),
    v2Tab: z.enum(DISCORD_SHEET_V2_TABS).optional()
        .describe('Discord Components V2 ground-truth 5-tab view (stats | abilities | battle | inventory | proficiencies; defaults from view or battle in combat)'),
    showAllSkills: z.boolean().optional()
        .describe('Include untrained (0-point) skills in the skills tab (default false)'),
});

// ═══════════════════════════════════════════════════════════════════════════
// PORTABLE CHARACTER SNAPSHOT (export_character / import_character)
// ═══════════════════════════════════════════════════════════════════════════
// The wire format for carrying a character between campaign databases: the
// persisted row + class tracks + breakthrough records + inventory links with
// their item definitions. JSON-serializable — no SQLite internals (the
// autoincrement row ids and datetime('now') column defaults stay behind).
// Versioned: bump `version` when the shape changes. AP/RP are derived, not
// persisted (P3.8 recomputes them on read), so the snapshot carries the
// persisted inputs and parity is verified by recomputation.

/** One class track row (character_classes): LyrianClassProgress minus the
 *  characterId/internalLevel aliases (the characterId is remapped on import,
 *  internalLevel is an alias of unlockedStep). */
const PortableClassProgressSchema = z.object({
    classId: z.string(),
    tier: z.number().int().min(1).max(3),
    unlockedStep: z.number().int().min(0).max(7),
    isMastered: z.boolean(),
    expSpent: z.number().int().min(0),
    /** Recorded ladder picks ({step, kind, text, choice} records); the repo
     *  contract is unknown[] — JSON round-trips them verbatim. */
    stepChoices: z.array(z.unknown()),
});

/** One breakthrough record (character_breakthroughs): the row minus the
 *  autoincrement id (ranks replay through recordBreakthrough's max+1). */
const PortableBreakthroughSchema = z.object({
    breakthroughId: z.string(),
    rank: z.number().int().min(1),
    expSpent: z.number().int().min(0),
    fromCreationPool: z.boolean(),
});

/** One inventory link + the item definition needed to recreate the template
 *  when the target database does not have it (ItemSchema minus the row
 *  timestamps — recreated templates are stamped with the import time). */
const PortableInventoryEntrySchema = z.object({
    item: ItemSchema.omit({ createdAt: true, updatedAt: true }),
    quantity: z.number().int().min(1),
    equipped: z.boolean(),
    slot: z.string().optional(),
    storageZone: LyrianStorageZoneSchema,
});

export const PortableCharacterSnapshotSchema = z.object({
    version: z.literal(1),
    /** NPCSchema first: it is a superset of CharacterSchema, so NPC rows keep
     *  their factionId/behavior keys and CharacterRepository.create re-routes
     *  them to the NPC path. */
    character: z.union([NPCSchema, CharacterSchema]),
    classProgress: z.array(PortableClassProgressSchema),
    breakthroughs: z.array(PortableBreakthroughSchema),
    inventory: z.array(PortableInventoryEntrySchema),
});
export type PortableCharacterSnapshot = z.infer<typeof PortableCharacterSnapshotSchema>;

const ExportCharacterSchema = z.object({
    action: z.literal('export_character'),
    characterId: z.string().optional()
        .describe('Character ID (preferred lookup key; wins over name when both are passed)'),
    name: z.string().optional()
        .describe('Character name — case-insensitive exact match, then unique substring; used when characterId is omitted'),
});

const ImportCharacterSchema = z.object({
    action: z.literal('import_character'),
    snapshot: PortableCharacterSnapshotSchema
        .describe('Portable snapshot produced by export_character (version 1)'),
    conflictPolicy: z.enum(['new_id', 'error']).optional()
        .describe("ID collision policy (default 'new_id'): mint a fresh UUID when the snapshot's character id already exists, or 'error' to fail"),
    newName: z.string().min(1).optional()
        .describe('Override the imported character\'s name'),
});

const ExportAscharSchema = z.object({
    action: z.literal('export_aschar'),
    characterId: z.string().optional()
        .describe('Character ID (preferred lookup key; wins over name when both are passed)'),
    name: z.string().optional()
        .describe('Character name — case-insensitive exact match, then unique substring; used when characterId is omitted'),
});

const ImportAscharSchema = z.object({
    action: z.literal('import_aschar'),
    aschar: z.union([z.string().min(2), z.record(z.string(), z.unknown())])
        .describe('Official clio.angelssword.com .aschar.json payload (raw JSON string, envelope object, or bare vault character object)'),
    newName: z.string().min(1).optional()
        .describe('Optional override for the imported character name'),
    ownerDiscordId: z.string().nullable().optional()
        .describe('Discord user ID (snowflake) of the player owning this imported character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Discord display name / handle of the owning player'),
    tokenImageUrl: z.string().nullable().optional()
        .describe('Optional HTTPS portrait/token image URL override (useful when uploading an extracted base64 portrait)'),
});

// ═══════════════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function uniqueStrings(...groups: Array<readonly string[] | undefined>): string[] {
    const values = new Map<string, string>();
    for (const group of groups) {
        for (const value of group ?? []) {
            const trimmed = value.trim();
            if (trimmed) values.set(trimmed.toLowerCase(), trimmed);
        }
    }
    return [...values.values()];
}

function validateWizardPreparedSpells(
    characterClass: string | null | undefined,
    knownSpells: readonly string[] | undefined,
    preparedSpells: readonly string[] | undefined,
): void {
    if ((characterClass ?? '').trim().toLowerCase() !== 'wizard') return;

    const spellbook = new Set((knownSpells ?? []).map((spell) => spell.trim().toLowerCase()));
    const missing = [...new Set((preparedSpells ?? [])
        .filter((spell) => !spellbook.has(spell.trim().toLowerCase())))];
    if (missing.length > 0) {
        throw new Error(`Wizard prepared spells must be present in knownSpells (spellbook): ${missing.join(', ')}`);
    }
}

function initialHitPoints(hitDie: number, constitutionModifier: number, level: number): number {
    const firstLevel = Math.max(1, hitDie + constitutionModifier);
    const laterLevel = Math.max(1, Math.floor(hitDie / 2) + 1 + constitutionModifier);
    return firstLevel + Math.max(0, level - 1) * laterLevel;
}

function levelUpHitPointRule(character: {
    stats?: { con: number };
}, levelsGained: number) {
    // P12.4: the Open5e SRD class/species data is gone — the engine's
    // deterministic level-up rule is the average d8 progression.
    const hitDie = 8;
    const constitutionModifier = Math.floor(((character.stats?.con ?? 0) - 10) / 2);
    const hitDieIncrease = Math.max(1, Math.floor(hitDie / 2) + 1 + constitutionModifier);

    return {
        mode: 'average' as const,
        levelsGained,
        hitDie,
        constitutionModifier,
        speciesMaxHpPerLevel: 0,
        hpPerLevel: hitDieIncrease,
        hpIncrease: hitDieIncrease * levelsGained,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 — 6-STEP CHARACTER CREATION (P3.7)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md "Character Creation" steps 1-6. Triggered when
// the caller passes `mainStats`; mainStats-omitted calls keep the legacy 5e
// path in handleCreate (transitional fallback, kept at P12.4: non-mainStats calls still route through it).

/** Step 3: "Each character starts with 300 exp that can only be used on breakthroughs." */
const LYRIAN_CREATION_BREAKTHROUGH_EXP = 300;
/** Step 4: "Players start with 1000 EXP that must be spent on classes as well as 3 Interlude Points." */
const LYRIAN_CREATION_CLASS_EXP = 1000;
const LYRIAN_CREATION_INTERLUDE_POINTS = 3;
/** Step 6: "Each character starts with 3000 Clim they can spend on basic equipment and items." */
const LYRIAN_CREATION_CLIM = 3000;
/** Step 5: "Players start with 10 skill points that can be distributed at their choice." */
const LYRIAN_STARTING_SKILL_POINTS = 10;

const EMPTY_LYRIAN_SUB_STATS: LyrianSubStats = {
    fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0,
};

type StatBonusApplication = { source: string; stat: string; bonus: number };

/** Catalog stat names are title case; stat record keys are lowercase. */
function applyStatBonus(mainStats: LyrianMainStats, subStats: LyrianSubStats, stat: string, bonus: number): void {
    const key = stat.trim().toLowerCase();
    if (key in mainStats) {
        mainStats[key as keyof LyrianMainStats] += bonus;
        return;
    }
    if (key in subStats) {
        subStats[key as keyof LyrianSubStats] += bonus;
        return;
    }
    throw new Error(`Unknown stat '${stat}' in catalog stat bonuses`);
}

/**
 * Apply race + ancestry stat bonuses onto the creation stat assignments.
 * Fixed bonuses are { stat, bonus } lists; Human carries a choice descriptor
 * ({ count, options }) — "You gain +1 in the main stat of your choice and
 * +1 in the substat of your choice" — supplied via `humanStatBonuses`.
 * Returns the applied bonuses for the response provenance block.
 */
function applyCreationStatBonuses(
    race: LyrianPrimaryRaceRecord,
    ancestry: LyrianAncestryRecord | undefined,
    humanStatBonuses: string[] | undefined,
    mainStats: LyrianMainStats,
    subStats: LyrianSubStats,
): StatBonusApplication[] {
    const applied: StatBonusApplication[] = [];
    const sources: Array<{ source: string; bonuses: LyrianStatBonuses }> = [
        { source: race.name, bonuses: race.statBonuses },
    ];
    if (ancestry) sources.push({ source: ancestry.name, bonuses: ancestry.statBonuses });

    for (const { source, bonuses } of sources) {
        if (Array.isArray(bonuses)) {
            for (const { stat, bonus } of bonuses) {
                applyStatBonus(mainStats, subStats, stat, bonus);
                applied.push({ source, stat, bonus });
            }
            continue;
        }
        // Choice descriptor (Human in v0.13.3): one pick per point.
        const options = bonuses.options ?? [];
        const picks = humanStatBonuses ?? [];
        if (picks.length !== bonuses.count) {
            throw new Error(
                `${source} grants ${bonuses.count} stat picks — pass humanStatBonuses with exactly ` +
                `${bonuses.count} stat names (${options.join(', ')})`
            );
        }
        for (const pick of picks) {
            const normalized = pick.trim().toLowerCase();
            const match = options.find((option) => option.trim().toLowerCase() === normalized);
            if (!match) {
                throw new Error(`${source} stat pick '${pick}' is not one of: ${options.join(', ')}`);
            }
            applyStatBonus(mainStats, subStats, match, 1);
            applied.push({ source, stat: match, bonus: 1 });
        }
    }
    return applied;
}

/**
 * The Lyrian creation flow. Engine phases run in the order below; each phase
 * carries the rulebook "Character Creation" step it implements (the creation
 * constants above use the same numbering — derived stats are the rulebook's
 * step-2 subsection, the starting-resources phase grants the step 3/4/6
 * pools, and persisting is an engine close-out):
 *  1. [RB step 1] primaryRace + ancestry (catalog-validated; racial bonuses/proficiencies)
 *  2. [RB step 2] stat arrays [5,4,4,3] / [5,4,3,2,1] for PCs (allowCustomStats /
 *     non-pc unitTier bypass for NPCs & enemies)
 *  3. [RB step 2, Derived Stats subsection] derived stats via computeLyrianDerivedStats (P3.2)
 *  4. [RB step 5] skills/expertises against the 10-point pool (P3.4 validateSkillAllocation)
 *  5. [RB steps 3/4/6] starting resources: 300 breakthrough EXP / 1000 class
 *     EXP + 3 Interlude Points / 3000 Clim
 *  6. persist via CharacterRepository (P3.6) + return with derivedStats
 *     (engine close-out)
 */
async function handleLyrianCreate(args: z.infer<typeof CreateSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const now = new Date().toISOString();

    // ── RB Step 1: Primary race + ancestry ─────────────────────────────────
    const primaryRaceQuery = args.primaryRace ?? 'human';
    // subrace is the Discord creation wizard's alias for ancestry (CW-A1).
    const ancestryQuery = args.subrace ?? args.ancestry;
    const pairing = validateRaceAncestryPairing(primaryRaceQuery, ancestryQuery);
    if (!pairing.valid) {
        throw new Error(pairing.reason ?? 'Invalid primary race / ancestry pairing');
    }
    const race = findLyrianPrimaryRace(primaryRaceQuery)!;
    const ancestry = ancestryQuery ? findLyrianAncestry(ancestryQuery) : undefined;
    // Demon clans resolve through the race record (pairing.clan) — no
    // ancestry row exists, and the catalog carries no clan-level bonuses.
    const clan = pairing.clan;

    // ── RB Step 2: Stat arrays ─────────────────────────────────────────────
    const unitTier: LyrianUnitTier = args.unitTier ?? 'pc';
    const mainStats: LyrianMainStats = { ...args.mainStats! };
    const subStats: LyrianSubStats = { ...(args.subStats ?? EMPTY_LYRIAN_SUB_STATS) };
    // PCs assign the canon arrays; allowCustomStats / non-PC tiers (enemies
    // and bosses like the Hobgoblin Fighter/Tactician presets) may not.
    const enforceStatArrays = !args.allowCustomStats && unitTier === 'pc';
    if (enforceStatArrays) {
        const mainCheck = validateCreationMainStats(mainStats);
        if (!mainCheck.valid) throw new Error(mainCheck.reason!);
        const subCheck = validateCreationSubStats(subStats);
        if (!subCheck.valid) throw new Error(subCheck.reason!);
    }
    // Racial bonuses apply on top of the array-assigned base stats.
    const statBonusesApplied = applyCreationStatBonuses(
        race, ancestry, args.humanStatBonuses, mainStats, subStats,
    );

    // ── RB Step 2 (Derived Stats subsection): derived stats ────────────────
    const derived = computeLyrianDerivedStats({
        ...mainStats,
        ...subStats,
        unitTier,
        spiritCore: 0, // "Your spirit core value ... starts at 0"
    });

    // ── RB Step 5: Starting skills & expertises (10-point pool) ────────────
    const skills = args.skills ?? {};
    const expertises = args.expertises ?? [];
    const skillPointsInvested = Object.values(skills).reduce((sum, points) => sum + points, 0);
    const expertisePointsInvested = expertises.reduce((sum, expertise) => sum + expertise.points, 0);
    // "Any skill point added as expertise grants 2 points instead of 1" —
    // expertise points cost double against the creation pool.
    if (2 * skillPointsInvested + expertisePointsInvested > 2 * LYRIAN_STARTING_SKILL_POINTS) {
        throw new Error(
            `Skill allocation exceeds the ${LYRIAN_STARTING_SKILL_POINTS} starting points: ` +
            `${skillPointsInvested} skill points + ${expertisePointsInvested} expertise points ` +
            '(expertise costs 2x — 1 skill point = 2 expertise points)'
        );
    }
    const allocation = validateSkillAllocation({ skills, expertises, spiritCore: 0 });
    if (!allocation.valid) {
        throw new Error(`Skill allocation invalid: ${allocation.errors.map((e) => e.message).join('; ')}`);
    }

    // ── RB Steps 3/4/6: Starting resources (300 breakthrough EXP / 1000
    //    class EXP + 3 Interlude Points / 3000 Clim) ────────────────────────
    const isNewPc = unitTier === 'pc';
    const creationBreakthroughExp = args.creationBreakthroughExp ?? (isNewPc ? LYRIAN_CREATION_BREAKTHROUGH_EXP : 0);
    const exp = args.exp ?? (isNewPc ? LYRIAN_CREATION_CLASS_EXP : 0);
    const interludePoints = args.interludePoints ?? (isNewPc ? LYRIAN_CREATION_INTERLUDE_POINTS : 0);
    const clim = args.clim ?? (isNewPc ? LYRIAN_CREATION_CLIM : 0);
    // "you gain 1 Errand Point (EP) whenever you gain an Interlude Point"
    const errandPoints = interludePoints;

    // ── Engine close-out: persist & return ─────────────────────────────────
    const characterId = randomUUID();
    const character: Record<string, unknown> = {
        id: characterId,
        name: args.name,
        race: race.name,
        background: args.background,
        alignment: args.alignment,
        characterClass: args.class ?? 'Adventurer',
        characterType: args.characterType ?? 'pc',
        factionId: args.factionId,
        behavior: args.behavior,
        // Legacy 5e stats/ac/level stay unset: CharacterRepository stores
        // '{}' / -1 / 0 sentinels and rowToCharacter maps them back to
        // undefined, so a pure Lyrian character round-trips with zero 5e data.
        hp: derived.maxHp,
        maxHp: derived.maxHp,
        mana: derived.maxMana,
        maxMana: derived.maxMana,
        mainStats,
        subStats,
        primaryRace: race.slug,
        ancestry: ancestry?.slug ?? clan?.slug,
        unitTier,
        spiritCore: 0,
        exp,
        storedExp: 0,
        skyboundCompleted: false,
        interludePoints,
        errandPoints,
        clim,
        currency: { clim },
        creationBreakthroughExp,
        // Discord player/owner tracking (multi-player games).
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
        // BM-A1: token visual identity.
        tokenImageUrl: args.tokenImageUrl,
        tokenColor: args.tokenColor,
        tokenLabel: args.tokenLabel,
        skills,
        expertises,
        languages: uniqueStrings(race.proficiencies, args.languages),
        resistances: args.resistances ?? [],
        vulnerabilities: args.vulnerabilities ?? [],
        immunities: args.immunities ?? [],
        knownSpells: args.knownSpells ?? [],
        preparedSpells: args.preparedSpells ?? [],
        cantripsKnown: args.cantripsKnown ?? [],
        createdAt: now,
        updatedAt: now,
    };

    // One writer per table: the repository insert runs inside the call's
    // Unit-of-Work, so a later throw rolls the row back with everything else.
    characterRepo.create(character as any);

    const provenance = getLyrianCatalog().provenance;
    return {
        ...character,
        success: true,
        derivedStats: derived,
        _lyrianCreation: {
            rulesVersion: provenance.rulesVersion,
            sourcePackHash: provenance.packHash,
            primaryRace: {
                slug: race.slug,
                name: race.name,
                statBonusesApplied,
                proficienciesGranted: race.proficiencies,
                // Demons pick a clan on the race record (step 1); informational.
                clans: race.clans ?? [],
            },
            ancestry: ancestry
                ? { slug: ancestry.slug, name: ancestry.name, primaryRace: ancestry.primaryRace, traits: ancestry.traits }
                : clan
                    ? { slug: clan.slug, name: clan.name, primaryRace: race.name, traits: [] }
                    : null,
            statArrays: {
                main: [...LYRIAN_MAIN_STAT_ARRAY],
                sub: [...LYRIAN_SUB_STAT_ARRAY],
                enforced: enforceStatArrays,
            },
            skillAllocation: {
                startingPoints: LYRIAN_STARTING_SKILL_POINTS,
                skillPointsInvested,
                expertisePointsInvested,
            },
            startingResources: {
                creationBreakthroughExp,
                exp,
                interludePoints,
                errandPoints,
                clim,
                gmOverrides: {
                    creationBreakthroughExp: args.creationBreakthroughExp !== undefined,
                    exp: args.exp !== undefined,
                    interludePoints: args.interludePoints !== undefined,
                    clim: args.clim !== undefined,
                },
            },
        },
        message: `Created Lyrian character: ${args.name} (${race.name}${ancestry ? ` / ${ancestry.name}` : clan ? ` / ${clan.name}` : ''})`,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

export { CreateSchema as CharacterCreateSchema };

export async function handleCreate(args: z.infer<typeof CreateSchema>): Promise<object> {
    // P3.7 Lyrian creation trigger: mainStats present => the 6-step Lyrian
    // flow. mainStats omitted (legacy 5e `stats` payloads, incl. schema
    // defaults) keeps the pre-Lyrian path below — legacy fallback for
    // unmigrated Phase 5-11 callers. P12.4: the Open5e SRD catalog and the
    // class-starting data are gone, so this path is self-contained: d8 hit
    // die, args-only proficiencies, no equipment provisioning.
    if (args.mainStats !== undefined) {
        return handleLyrianCreate(args);
    }

    const { characterRepo } = ensureDb();
    const now = new Date().toISOString();
    const className = args.class ?? 'Adventurer';
    const raceName = args.race ?? 'Human';

    const stats = { ...(args.stats ?? { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }) };

    // P12.4: class/species source data removed with the SRD catalog — every
    // legacy character uses the d8 hit-die HP fallback.
    const conModifier = Math.floor((stats.con - 10) / 2);
    const hitDie = 8;
    const level = args.level ?? 1;
    const derivedMaxHp = initialHitPoints(hitDie, conModifier, level);
    const hp = args.hp ?? derivedMaxHp;
    const maxHp = args.maxHp ?? Math.max(hp, derivedMaxHp);
    const characterId = randomUUID();

    const character: Record<string, unknown> = {
        id: characterId,
        name: args.name,
        race: raceName,
        background: args.background,
        alignment: args.alignment,
        characterClass: className,
        stats,
        hp,
        maxHp,
        ac: args.ac ?? 10 + Math.floor((stats.dex - 10) / 2),
        level,
        characterType: args.characterType ?? 'pc',
        factionId: args.factionId,
        behavior: args.behavior,
        knownSpells: args.knownSpells || [],
        cantripsKnown: args.cantripsKnown || [],
        // Known spells are immediately usable after creation unless the caller
        // explicitly supplies a prepared list.
        preparedSpells: args.preparedSpells?.length
            ? [...args.preparedSpells]
            : [...(args.knownSpells || [])],
        skillProficiencies: uniqueStrings(args.skillProficiencies),
        saveProficiencies: args.saveProficiencies ?? [],
        expertise: args.expertise || [],
        armorProficiencies: args.armorProficiencies ?? [],
        weaponProficiencies: args.weaponProficiencies ?? [],
        toolProficiencies: uniqueStrings(args.toolProficiencies),
        languages: uniqueStrings(args.languages),
        resistances: args.resistances || [],
        vulnerabilities: args.vulnerabilities || [],
        immunities: args.immunities || [],
        spellSlots: undefined,
        pactMagicSlots: undefined,
        xp: 0,
        // Discord player/owner tracking (multi-player games).
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
        // BM-A1: token visual identity.
        tokenImageUrl: args.tokenImageUrl,
        tokenColor: args.tokenColor,
        tokenLabel: args.tokenLabel,
        createdAt: now,
        updatedAt: now
    };

    characterRepo.create(character as any);

    return {
        ...character,
        success: true,
        message: `Created character: ${args.name}`
    };
}

async function handleGet(args: z.infer<typeof GetSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);

    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    const result: Record<string, unknown> = { ...character };
    // P3.8: Lyrian sheets recompute derived stats on read — the stored row
    // carries base state only; derived numbers are engine truth (P3.2).
    if (character.mainStats) {
        result.derivedStats = computeLyrianSheetDerivedStats(character);
    }
    return result;
}

async function handleUpdate(args: z.infer<typeof UpdateSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    validateWizardPreparedSpells(
        args.class ?? character.characterClass,
        args.knownSpells ?? character.knownSpells,
        args.preparedSpells ?? character.preparedSpells,
    );

    const updateData: Record<string, unknown> = {};

    // Map fields
    if (args.name !== undefined) updateData.name = args.name;
    if (args.race !== undefined) updateData.race = args.race;
    if (args.class !== undefined) updateData.characterClass = args.class;
    if (args.hp !== undefined) updateData.hp = args.hp;
    if (args.maxHp !== undefined) updateData.maxHp = args.maxHp;
    if (args.ac !== undefined) updateData.ac = args.ac;
    if (args.level !== undefined) updateData.level = args.level;
    if (args.characterType !== undefined) updateData.characterType = args.characterType;
    if (args.background !== undefined) updateData.background = args.background;
    if (args.alignment !== undefined) updateData.alignment = args.alignment;
    // Discord player/owner tracking (multi-player games).
    if (args.ownerDiscordId !== undefined) updateData.ownerDiscordId = args.ownerDiscordId;
    if (args.ownerDiscordName !== undefined) updateData.ownerDiscordName = args.ownerDiscordName;
    // BM-A1: token visual identity.
    if (args.tokenImageUrl !== undefined) updateData.tokenImageUrl = args.tokenImageUrl;
    if (args.tokenColor !== undefined) updateData.tokenColor = args.tokenColor;
    if (args.tokenLabel !== undefined) updateData.tokenLabel = args.tokenLabel;
    if (args.stats !== undefined) updateData.stats = args.stats;
    if (args.cantripsKnown !== undefined) updateData.cantripsKnown = args.cantripsKnown;
    if (args.knownSpells !== undefined) updateData.knownSpells = args.knownSpells;
    if (args.preparedSpells !== undefined) updateData.preparedSpells = args.preparedSpells;
    if (args.skillProficiencies !== undefined) updateData.skillProficiencies = args.skillProficiencies;
    if (args.saveProficiencies !== undefined) updateData.saveProficiencies = args.saveProficiencies;
    if (args.expertise !== undefined) updateData.expertise = args.expertise;
    if (args.armorProficiencies !== undefined) updateData.armorProficiencies = args.armorProficiencies;
    if (args.weaponProficiencies !== undefined) updateData.weaponProficiencies = args.weaponProficiencies;
    if (args.toolProficiencies !== undefined) updateData.toolProficiencies = args.toolProficiencies;
    if (args.languages !== undefined) updateData.languages = args.languages;

    // ── Lyrian Chronicles v0.13.3 fields (P3.8) ─────────────────────────
    if (args.mainStats !== undefined) updateData.mainStats = args.mainStats;
    if (args.subStats !== undefined) updateData.subStats = args.subStats;
    if (args.unitTier !== undefined) updateData.unitTier = args.unitTier;
    if (args.spiritCore !== undefined) updateData.spiritCore = args.spiritCore;
    if (args.exp !== undefined) updateData.exp = args.exp;
    if (args.storedExp !== undefined) updateData.storedExp = args.storedExp;
    if (args.skyboundCompleted !== undefined) updateData.skyboundCompleted = args.skyboundCompleted;
    if (args.mana !== undefined) updateData.mana = args.mana;
    if (args.maxMana !== undefined) updateData.maxMana = args.maxMana;
    if (args.tempHp !== undefined) updateData.tempHp = args.tempHp;
    if (args.tempMana !== undefined) updateData.tempMana = args.tempMana;
    if (args.interludePoints !== undefined) updateData.interludePoints = args.interludePoints;
    if (args.errandPoints !== undefined) updateData.errandPoints = args.errandPoints;
    if (args.skills !== undefined) updateData.skills = args.skills;
    if (args.expertises !== undefined) updateData.expertises = args.expertises;
    if (args.elementalMasteries !== undefined) updateData.elementalMasteries = args.elementalMasteries;
    if (args.injuries !== undefined) updateData.injuries = args.injuries;
    if (args.starvationLevel !== undefined) updateData.starvationLevel = args.starvationLevel;
    if (args.astraCorruptionLevel !== undefined) updateData.astraCorruptionLevel = args.astraCorruptionLevel;
    if (args.burdenLimit !== undefined) updateData.burdenLimit = args.burdenLimit;
    if (args.clim !== undefined) {
        // Keep the scalar clim column and the currency.clim mirror in sync (P3.6).
        updateData.clim = args.clim;
        updateData.currency = { clim: args.clim };
    }

    // Race/ancestry: validate the effective pairing, then store catalog slugs
    // (same normalization character_manage:create applies). `subrace` is the
    // Discord creation wizard's alias for `ancestry` (CW-A1).
    const ancestryArg = args.subrace ?? args.ancestry;
    if (args.primaryRace !== undefined || ancestryArg !== undefined) {
        const raceQuery = args.primaryRace ?? character.primaryRace ?? '';
        const ancestryQuery = ancestryArg ?? character.ancestry;
        const pairing = validateRaceAncestryPairing(raceQuery, ancestryQuery);
        if (!pairing.valid) {
            throw new Error(pairing.reason ?? 'Invalid primary race / ancestry pairing');
        }
        if (args.primaryRace !== undefined) {
            const race = findLyrianPrimaryRace(args.primaryRace);
            if (!race) {
                throw new Error(`'${args.primaryRace}' is not a canon primary race`);
            }
            updateData.primaryRace = race.slug;
            updateData.race = race.name;
        }
        if (ancestryArg !== undefined && ancestryQuery?.trim()) {
            const ancestry = findLyrianAncestry(ancestryQuery);
            if (ancestry) {
                updateData.ancestry = ancestry.slug;
            } else if (pairing.clan) {
                // Demon clans persist under their canonical slug (CW-A1).
                updateData.ancestry = pairing.clan.slug;
            } else {
                throw new Error(`'${ancestryQuery}' is not a canon ancestry`);
            }
        } else if (ancestryArg !== undefined) {
            updateData.ancestry = undefined; // empty ancestry clears the column
        }
    }

    // Skill investment: enforce the P3.4 caps at the effective Spirit Core.
    if (args.skills !== undefined || args.expertises !== undefined) {
        const allocation = validateSkillAllocation({
            skills: args.skills ?? character.skills ?? {},
            expertises: args.expertises ?? character.expertises ?? [],
            spiritCore: args.spiritCore ?? character.spiritCore ?? 0,
            skyboundCompleted: args.skyboundCompleted ?? character.skyboundCompleted ?? false,
        });
        if (!allocation.valid) {
            throw new Error(`Skill allocation invalid: ${allocation.errors.map((e) => e.message).join('; ')}`);
        }
    }

    // Handle conditions
    if (args.conditions !== undefined) {
        updateData.conditions = args.conditions;
    } else if (args.addConditions !== undefined || args.removeConditions !== undefined) {
        let currentConditions: Array<{ name: string; duration?: number; source?: string }> =
            (character as any).conditions || [];

        if (args.removeConditions?.length) {
            const toRemove = new Set(args.removeConditions.map(n => n.toLowerCase()));
            currentConditions = currentConditions.filter(c => !toRemove.has(c.name.toLowerCase()));
        }

        if (args.addConditions?.length) {
            for (const newCond of args.addConditions) {
                const existingIdx = currentConditions.findIndex(
                    c => c.name.toLowerCase() === newCond.name.toLowerCase()
                );
                if (existingIdx >= 0) {
                    currentConditions[existingIdx] = { ...currentConditions[existingIdx], ...newCond };
                } else {
                    currentConditions.push(newCond);
                }
            }
        }

        updateData.conditions = currentConditions;
    }

    const updated = characterRepo.update(args.characterId, updateData);
    if (!updated) {
        throw new Error(`Failed to update character: ${args.characterId}`);
    }

    const result: Record<string, unknown> = {
        ...updated,
        success: true,
        message: 'Character updated successfully'
    };
    // P3.8: recompute Lyrian derived stats so the response carries the
    // post-update sheet numbers (same mapping character_manage:get uses).
    if (updated.mainStats) {
        result.derivedStats = computeLyrianSheetDerivedStats(updated);
    }
    return result;
}

async function handleList(args: z.infer<typeof ListSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const characters = characterRepo.findAll({
        characterType: args.characterType
    });

    return {
        characters,
        count: characters.length,
        filter: args.characterType || 'all'
    };
}

async function handleDelete(args: z.infer<typeof DeleteSchema>): Promise<object> {
    const { db } = ensureDb();
    new CharacterRepository(db).delete(args.characterId);

    return {
        success: true,
        characterId: args.characterId,
        message: 'Character deleted'
    };
}

async function handleAddXp(args: z.infer<typeof AddXpSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const char = characterRepo.findById(args.characterId);

    if (!char) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // P4.5 Lyrian trigger (same mainStats gate as P3.7/P3.8): Lyrian
    // characters gain EXP through the progression service — 9999 Spirit Core
    // cap, stored-EXP overflow (max 1000), Skybound Trial uncapping.
    if (char.mainStats) {
        const service = new LyrianProgressionService(db);
        const result = service.addExp(char.id, args.amount);
        return {
            success: true,
            characterId: result.characterId,
            character: result.character,
            amount: result.amount,
            expGained: result.expGained,
            storedExpGained: result.storedExpGained,
            storedExpLost: result.storedExpLost,
            skybound: result.skybound,
            message: result.message,
        };
    }

    // Legacy 5e XP-table path (@deprecated, kept at P12.4: non-Lyrian characters still gain XP/level through it).
    const currentXp = char.xp ?? 0;
    const newXp = currentXp + args.amount;
    const currentLevel = char.level ?? 1;
    const nextLevelXp = XP_TABLE[currentLevel + 1];
    const canLevelUp = nextLevelXp !== undefined && newXp >= nextLevelXp;

    characterRepo.update(char.id, { xp: newXp });

    return {
        characterId: char.id,
        name: char.name,
        oldXp: currentXp,
        newXp,
        level: currentLevel,
        canLevelUp,
        nextLevelXp: nextLevelXp || null,
        message: canLevelUp
            ? `Added ${args.amount} XP. Total: ${newXp}. LEVEL UP AVAILABLE for Level ${currentLevel + 1}!`
            : `Added ${args.amount} XP. Total: ${newXp}.`
    };
}

async function handleGetProgression(args: z.infer<typeof GetProgressionSchema>): Promise<object> {
    const level = args.level;

    if (level >= 20) {
        return {
            level: 20,
            maxLevel: true,
            xpForCurrentLevel: XP_TABLE[20]
        };
    }

    const currentXpBase = XP_TABLE[level];
    const nextLevelXp = XP_TABLE[level + 1];

    return {
        level,
        xpRequiredForLevel: currentXpBase,
        xpForNextLevel: nextLevelXp,
        xpToNext: nextLevelXp - currentXpBase
    };
}

async function handleLevelUp(args: z.infer<typeof LevelUpSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const char = characterRepo.findById(args.characterId);

    if (!char) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // P4.5: Lyrian characters have no levels ("Current EXP — the Lyrian
    // 'power level' (no level system)") — progression is EXP + Spirit Core
    // spending plus the Skybound Trial, so leveling is replaced for them.
    // Class progression is per-class: the tier (1–3) gates the unlock, and
    // internal class levels (0–7 ladder steps) ladder within one class.
    if (char.mainStats) {
        throw new Error(
            `Lyrian characters do not level up — they have no overall character level. `
            + `Progression is EXP and Spirit Core spending `
            + `(unlock_class, unlock_class_ability, buy_breakthrough) plus the Skybound Trial `
            + `(complete_skybound_trial) to break past ${LYRIAN_SPIRIT_CORE_EXP_CAP} Spirit Core; `
            + `each class carries its own tier (1–3) and internal class levels (0–7 to Mastered)`,
        );
    }

    const currentLevel = char.level ?? 1;
    const targetLevel = args.targetLevel || (currentLevel + 1);

    if (targetLevel <= currentLevel) {
        throw new Error(`Target level ${targetLevel} must be greater than current level ${currentLevel}`);
    }

    const levelsGained = targetLevel - currentLevel;
    const hpRule = levelUpHitPointRule(char, levelsGained);
    // Omitted HP uses the engine's deterministic average progression. Treat an
    // explicit zero the same way: zero is not a legal ordinary D&D level-up
    // increment, and silently persisting it was the defect this action exposed.
    const hpIncrease = args.hpIncrease && args.hpIncrease > 0
        ? args.hpIncrease
        : hpRule.hpIncrease;
    const hpProvenance = args.hpIncrease && args.hpIncrease > 0
        ? { mode: 'explicit' as const, levelsGained, hpIncrease }
        : hpRule;
    const updates: Record<string, unknown> = {
        level: targetLevel,
        maxHp: (char.maxHp || 0) + hpIncrease,
        hp: (char.hp || 0) + hpIncrease,
    };

    characterRepo.update(char.id, updates);

    return {
        characterId: char.id,
        name: char.name,
        oldLevel: currentLevel,
        newLevel: targetLevel,
        hpIncrease,
        hpProvenance,
        newMaxHp: updates.maxHp ?? char.maxHp,
        message: `Leveled up to ${targetLevel}!`
    };
}

async function handleOptions(args: z.infer<typeof OptionsSchema>): Promise<object> {
    // P3.8: the Lyrian v0.13.3 runtime catalog is the creation-options source
    // of truth — zero Open5e data in this response (ADR-006 clean break).
    const options = getLyrianCharacterOptions();
    const category = args.category;
    const query = args.query?.trim().toLowerCase();
    const byName = <T extends { name: string }>(items: T[]): T[] =>
        query ? items.filter((item) => item.name.toLowerCase().includes(query)) : items;
    const selected = (collection: string): boolean => category === 'all' || category === collection;

    const result: Record<string, unknown> = {
        success: true,
        actionType: 'options',
        category,
        query: args.query ?? null,
        customOptionsSupported: true,
        provenance: options.provenance,
    };
    if (selected('primaryRaces')) {
        result.primaryRaces = byName(options.primaryRaces);
    }
    if (selected('ancestries')) {
        const grouped: typeof options.ancestriesByPrimaryRace = {};
        for (const [raceName, list] of Object.entries(options.ancestriesByPrimaryRace)) {
            const filtered = byName(list);
            if (filtered.length > 0) grouped[raceName] = filtered;
        }
        result.ancestriesByPrimaryRace = grouped;
    }
    if (selected('classes')) {
        result.tier1Classes = byName(options.tier1Classes);
    }
    if (selected('breakthroughs')) {
        result.breakthroughs = byName(options.breakthroughs);
    }
    if (selected('keywords')) {
        result.keywords = byName(options.keywords);
    }
    if (selected('weaponGroups')) {
        result.weaponGroups = byName(options.weaponGroups);
    }
    if (selected('armorTypes')) {
        result.armorTypes = byName(options.armorTypes);
    }
    return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CLASS UNLOCK (P4.2)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § Classes "Unlocking new classes" + § Interlude
// Actions "Mentor Class". The service owns the rules (costs, key-ability
// refunds, requirements, Spirit Core cap); this handler wires the action and
// renders the sheet. All persistence runs inside the call's Unit-of-Work.

async function handleUnlockClass(args: z.infer<typeof UnlockClassSchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    try {
        const result = service.unlockClass(args.characterId, args.class, {
            mentored: args.mentored,
            overrideRequirements: args.overrideRequirements,
            unusableKeyAbilities: args.unusableKeyAbilities,
            partialKeyAbilities: args.partialKeyAbilities,
        });

        const response: Record<string, unknown> = {
            success: true,
            character: result.character,
            // The class's own progression axes: tier (unlock gate) + the
            // internal class level at unlock (0) + the ladder length —
            // never a character level (Lyrian characters have none).
            classUnlocked: {
                id: result.classId,
                name: result.className,
                tier: result.tier,
                internalLevel: result.internalLevel,
                ladderLength: result.ladderLength,
            },
            mentored: result.mentored,
            requirements: result.requirements,
            keyAbilities: result.keyAbilities,
            costs: result.costs,
            classProgress: result.classProgress,
            message: result.message,
        };
        // P3.8 pattern: Lyrian sheets recompute derived stats on read.
        if (result.character.mainStats) {
            response.derivedStats = computeLyrianSheetDerivedStats(result.character);
        }
        return response;
    } catch (error) {
        if (error instanceof LyrianClassNotFoundError) {
            // Structured close matches — the rich-text error branch below
            // renders data.suggestions.
            return { error: true, message: error.message, suggestions: error.suggestions };
        }
        throw error;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CLASS LADDER STEP (P4.3)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § Classes "Unlocking more abilities". The service
// owns the rules (costs, passive picks, duplicate refunds, Spirit Core cap);
// this handler wires the action and renders the sheet. All persistence runs
// inside the call's Unit-of-Work.

async function handleUnlockClassAbility(args: z.infer<typeof UnlockClassAbilitySchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    try {
        const result = service.unlockClassAbility(args.characterId, args.class, {
            skillChoice: args.skillChoice,
            heartChoice: args.heartChoice,
            soulChoice: args.soulChoice,
            unusableAbilities: args.unusableAbilities,
            partialAbilities: args.partialAbilities,
        });

        const response: Record<string, unknown> = {
            success: true,
            character: result.character,
            classId: result.classId,
            className: result.className,
            tier: result.tier,
            step: result.step,
            // The internal class level just learned (= step) and the class's
            // ladder length — per-class levels, not a character level.
            internalLevel: result.internalLevel,
            ladderLength: result.ladderLength,
            stepKind: result.stepKind,
            ability: result.ability,
            stepChoice: result.stepChoice,
            // V2-05(c): step 2 records the pick but does not auto-apply the
            // skill points — the GM allocates them via allocate_skills.
            ...(result.unallocatedSkillPoints !== undefined
                ? { unallocatedSkillPoints: result.unallocatedSkillPoints }
                : {}),
            costs: result.costs,
            classProgress: result.classProgress,
            mastered: result.mastered,
            message: result.message,
        };
        // P3.8 pattern: Lyrian sheets recompute derived stats on read.
        if (result.character.mainStats) {
            response.derivedStats = computeLyrianSheetDerivedStats(result.character);
        }
        return response;
    } catch (error) {
        if (error instanceof LyrianClassNotFoundError) {
            return { error: true, message: error.message, suggestions: error.suggestions };
        }
        throw error;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN BREAKTHROUGHS + CREATION FINALIZATION (P4.4)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § Breakthroughs + § Character Creation step 3.
// The service owns the rules (creation pool vs normal EXP, once-only/
// repeatable ranks, escalating Primary Stat Training cost, linked ability
// grants, Spirit Core cap); this handler wires the actions and renders the
// sheet. All persistence runs inside the call's Unit-of-Work.

async function handleBuyBreakthrough(args: z.infer<typeof BuyBreakthroughSchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    try {
        const result = service.buyBreakthrough(args.characterId, args.breakthrough, {
            useCreationPool: args.useCreationPool,
        });

        const response: Record<string, unknown> = {
            success: true,
            characterId: result.characterId,
            character: result.character,
            breakthrough: {
                id: result.breakthroughId,
                name: result.name,
                repeatable: result.repeatable,
                rank: result.rank,
            },
            ability: result.ability,
            costs: result.costs,
            breakthroughProgress: result.breakthroughProgress,
            message: result.message,
        };
        // P3.8 pattern: Lyrian sheets recompute derived stats on read.
        if (result.character.mainStats) {
            response.derivedStats = computeLyrianSheetDerivedStats(result.character);
        }
        return response;
    } catch (error) {
        if (error instanceof LyrianBreakthroughNotFoundError) {
            // Structured close matches — the rich-text error branch below
            // renders data.suggestions.
            return { error: true, message: error.message, suggestions: error.suggestions };
        }
        throw error;
    }
}

async function handleFinalizeCreation(args: z.infer<typeof FinalizeCreationSchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    const result = service.finalizeCreation(args.characterId);
    const response: Record<string, unknown> = {
        success: true,
        characterId: result.characterId,
        character: result.character,
        discardedExp: result.discardedExp,
        message: result.message,
    };
    // P3.8 pattern: Lyrian sheets recompute derived stats on read.
    if (result.character.mainStats) {
        response.derivedStats = computeLyrianSheetDerivedStats(result.character);
    }
    return response;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN EXP GAIN + SKYBOUND TRIAL (P4.5)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § Progression + § Skybound Trial. The service
// owns the rules (9999 spend ceiling, 1000 stored-EXP overflow cap, helper
// 10000 SC prohibition, stored-EXP release, skill-cap unlock); this handler
// wires the actions and renders the sheet. All persistence runs inside the
// call's Unit-of-Work.

async function handleCompleteSkyboundTrial(args: z.infer<typeof CompleteSkyboundTrialSchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    const result = service.completeSkyboundTrial(args.characterId, {
        helperSpiritCores: args.helperSpiritCores,
    });
    const response: Record<string, unknown> = {
        success: true,
        characterId: result.characterId,
        character: result.character,
        releasedExp: result.releasedExp,
        helperSpiritCores: result.helperSpiritCores,
        skillCap: result.skillCap,
        message: result.message,
    };
    // P3.8 pattern: Lyrian sheets recompute derived stats on read.
    if (result.character.mainStats) {
        response.derivedStats = computeLyrianSheetDerivedStats(result.character);
    }
    return response;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN SKILL ALLOCATION + ELEMENTAL MASTERY (P4.6)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § Choose Skills ("Players start with 10 skill
// points that can be distributed at their choice"), § Expertise ("Any skill
// point added as expertise grants 2 points instead of 1" — 1 skill pt =
// 2 expertise pts), § Skill cap, § Elemental Mastery, § Damage Types.
// The service owns the rules (budget conversion, P3.4 caps at Spirit Core /
// Skybound state, P3.3 artisan domains, idempotent mastery grants); this
// handler wires the actions and renders the sheet.

async function handleAllocateSkills(args: z.infer<typeof AllocateSkillsSchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    const result = service.allocateSkills(args.characterId, {
        points: args.points,
        skills: args.skills,
        expertises: args.expertises,
    });
    const response: Record<string, unknown> = {
        success: true,
        characterId: result.characterId,
        character: result.character,
        skills: result.skills,
        expertises: result.expertises,
        caps: result.caps,
        message: result.message,
    };
    if (result.spent) {
        response.spent = result.spent;
    }
    // P3.8 pattern: Lyrian sheets recompute derived stats on read.
    if (result.character.mainStats) {
        response.derivedStats = computeLyrianSheetDerivedStats(result.character);
    }
    return response;
}

async function handleGrantElementalMastery(args: z.infer<typeof GrantElementalMasterySchema>): Promise<object> {
    const { db } = ensureDb();
    const service = new LyrianProgressionService(db);

    const result = service.grantElementalMastery(args.characterId, args.element);
    const response: Record<string, unknown> = {
        success: true,
        characterId: result.characterId,
        character: result.character,
        element: result.element,
        alreadyKnown: result.alreadyKnown,
        elementalMasteries: result.elementalMasteries,
        message: result.message,
    };
    // P3.8 pattern: Lyrian sheets recompute derived stats on read.
    if (result.character.mainStats) {
        response.derivedStats = computeLyrianSheetDerivedStats(result.character);
    }
    return response;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN ASTRA CORRUPTION EXPOSURE (P9.3)
// ═══════════════════════════════════════════════════════════════════════════
// Canon: rulebook-0.13.3.md § "Astra corruption:" (L1660-1665). The pure
// engine (astra-corruption.ts) owns the rules — astra resistance = Spirit
// Core / 500 rounded down, level difference = area astra level − resistance
// mapped 1:1 onto the 8-row "Level difference" table, cumulative mechanical
// effects per stage. This handler wires the action: evaluate the exposure,
// persist the resolved stage (apply, default true), record the stage-7
// 'Fiend' marker ("The character is lost and is replaced by a Fiend") and
// clear it on reset/cure. The 'Fiend' condition mirrors the stage; all
// persistence runs inside the call's Unit-of-Work (characters table, one
// writer: CharacterRepository).

async function handleEvaluateAstraExposure(args: z.infer<typeof EvaluateAstraExposureSchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    const apply = args.apply !== false;
    const clear = args.clear === true;
    const previousStage = character.astraCorruptionLevel ?? 0;
    const spiritCore = character.spiritCore ?? 0;

    // "A player's astra resistance is equal to their Spirit Core / 500
    // rounded down." clear: true — leaving the area / cured / GM override —
    // resolves the stage back to 0.
    const exposure = evaluateAstraExposure({
        areaAstraLevel: args.areaAstraLevel,
        spiritCore,
        currentStage: previousStage,
    });
    const stage = clear ? 0 : exposure.stage;
    const effects = getAstraCorruptionEffects(stage);
    const stageChange = stage - previousStage;

    if (apply) {
        const updateData: Record<string, unknown> = { astraCorruptionLevel: stage };
        const conditions = character.conditions ?? [];
        const hasFiend = conditions.some((condition) => condition.name.trim().toLowerCase() === 'fiend');
        if (stage === 7 && !hasFiend) {
            updateData.conditions = [...conditions, { name: 'Fiend', source: 'Astra Corruption stage 7' }];
        } else if (stage !== 7 && hasFiend) {
            updateData.conditions = conditions.filter((condition) => condition.name.trim().toLowerCase() !== 'fiend');
        }
        const updated = characterRepo.update(args.characterId, updateData);
        if (!updated) {
            throw new Error(`Failed to update character: ${args.characterId}`);
        }
    }

    const response: Record<string, unknown> = {
        success: true,
        characterId: character.id,
        character: { id: character.id, name: character.name },
        spiritCore,
        astraResistance: exposure.astraResistance,
        areaAstraLevel: args.areaAstraLevel,
        levelDifference: args.areaAstraLevel - exposure.astraResistance,
        previousStage,
        stage,
        stageChange,
        worsened: stageChange > 0,
        applied: apply,
        cleared: clear,
        // Verbatim rulebook strings for the resolved stage's table row.
        symptoms: {
            physical: effects.physicalSymptoms,
            mental: effects.mentalSymptoms,
            gameplay: effects.gameplayEffects,
        },
        mechanicalEffects: {
            mainStatPenalty: effects.primaryStatPenalty,
            autoFailPerception: effects.autoFailPerception,
            fullMoveTrueDamage: effects.fullMoveTrueDamage,
            cannotDisengage: !effects.canDisengage,
            inflictsWeakened: effects.weakened,
            forcedClosestEnemy: effects.forcedClosestEnemy,
            autoFailReason: effects.autoFailReason,
            dropsHeldItemsEndOfTurn: effects.dropHeldItemsEndOfTurn,
            speedHalved: effects.movementSpeedHalved,
            attacksClosestCreature: effects.forcedClosestCreatureAttack,
            transformedIntoFiend: effects.transformedIntoFiend,
        },
        // Derived stats at the resolved stage — the persisted sheet on apply,
        // the projection on dry-run (P3.8 recompute-on-read mapping).
        updatedDerivedStats: computeLyrianSheetDerivedStats({
            ...character,
            astraCorruptionLevel: stage,
        }),
        message: clear
            ? `Astra Corruption cleared — stage reset from ${previousStage} to 0.`
            : apply
                ? (stage === 7
                    ? `Astra Corruption stage 7 applied — ${character.name} is lost and replaced by a Fiend.`
                    : `Astra Corruption applied: stage ${stage} (level difference ${args.areaAstraLevel - exposure.astraResistance}).`)
                : `Astra exposure evaluated: stage ${stage} (level difference ${args.areaAstraLevel - exposure.astraResistance}). apply: true persists it.`,
    };
    if (stage === 7) {
        response.fiendTransformationWarning = apply
            ? 'Stage 7 — "The character is lost and is replaced by a Fiend." The \'Fiend\' marker has been recorded on the character.'
            : 'Stage 7 — "The character is lost and is replaced by a Fiend." Dry-run: apply: true records the \'Fiend\' marker.';
    }
    return response;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN DERIVED STATS FROM PERSISTED STATE (P3.8)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Recompute P3.8 derived stats from a persisted character's stored state.
 * The characters table keeps base state only (stats, unit tier, Spirit Core,
 * starvation, Astra Corruption stage, injuries, conditions); every derived
 * number is engine truth (P3.2). Astra stage effects follow the P9.3 wiring:
 * stage 2+ applies the -1 main-stat penalty through `statModifiers`, stage 4+
 * sets the Weakened keyword. Injuries map onto the derived-stats injury flags
 * (Head -1 AP, Muscle -2 RP, Leg -10 / Foot -5 speed, Wound -2 Evasion +1
 * incoming damage, Eye -3 hit / -10 sight checks, Main/Off Hand broken-hand
 * flags); condition names map onto Shaken/Weakened/Rooted/Slow.
 */
function computeLyrianSheetDerivedStats(character: Character | NPC) {
    const astra = getAstraCorruptionEffects(character.astraCorruptionLevel ?? 0);
    const injuryTypes = new Set((character.injuries ?? []).map((injury) => injury.type));
    const conditionNames = new Set(
        (character.conditions ?? []).map((condition) => condition.name.trim().toLowerCase()),
    );
    const primaryPenalty = astra.primaryStatPenalty;
    const equippedItems = new InventoryRepository(getDb()).getInventoryWithDetails(character.id).items;
    const loadout = extractEquippedArmorLoadout(equippedItems, character.armorProficiencies);

    return computeLyrianDerivedStats({
        ...(character.mainStats ?? { power: 0, focus: 0, agility: 0, toughness: 0 }),
        ...(character.subStats ?? { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 }),
        unitTier: character.unitTier,
        spiritCore: character.spiritCore ?? 0,
        starvationLevel: character.starvationLevel ?? 0,
        astraCorruptionLevel: character.astraCorruptionLevel ?? 0,
        equipmentGuard: loadout.equipmentGuard,
        armorEvasionPenalty: loadout.armorEvasionPenalty,
        armorInitPenalty: loadout.armorInitPenalty,
        armorBlockValue: loadout.armorBlockValue,
        shieldBlockBonus: loadout.shieldBlockBonus,
        armorProficient: loadout.armorProficient,
        // AF-08: the persisted burden_limit override is the sheet's base limit.
        baseBurdenLimit: character.burdenLimit,
        headInjury: injuryTypes.has('head'),
        muscleInjury: injuryTypes.has('muscle'),
        legInjury: injuryTypes.has('leg'),
        footInjury: injuryTypes.has('foot'),
        woundInjury: injuryTypes.has('wound'),
        eyeInjury: injuryTypes.has('eye'),
        mainHandInjury: injuryTypes.has('main_hand'),
        offHandInjury: injuryTypes.has('off_hand'),
        shaken: conditionNames.has('shaken'),
        weakened: conditionNames.has('weakened') || astra.weakened,
        isRooted: conditionNames.has('rooted') || conditionNames.has('root'),
        isSlowed: conditionNames.has('slow') || conditionNames.has('slowed'),
        statModifiers: primaryPenalty !== 0 ? {
            power: [{ kind: 'flat', value: primaryPenalty }],
            focus: [{ kind: 'flat', value: primaryPenalty }],
            agility: [{ kind: 'flat', value: primaryPenalty }],
            toughness: [{ kind: 'flat', value: primaryPenalty }],
        } : undefined,
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// BM-A4: CHARACTER TOKEN CRUD (set_token / clear_token)
// ═══════════════════════════════════════════════════════════════════════════

const TokenVisualFieldSchema = z.enum(['tokenImageUrl', 'tokenColor', 'tokenLabel']);

const SetTokenSchema = z.object({
    action: z.literal('set_token'),
    characterId: z.string().describe('Character whose token visuals to set'),
    tokenImageUrl: z.string().nullable().optional()
        .describe('Token image URL to set (pass null to clear just this field)'),
    tokenColor: z.string().nullable().optional()
        .describe('Token color to set (hex #RRGGBB; pass null to clear just this field)'),
    tokenLabel: z.string().nullable().optional()
        .describe('Short token label to set (1-4 chars; pass null to clear just this field)')
});

const ClearTokenSchema = z.object({
    action: z.literal('clear_token'),
    characterId: z.string().describe('Character whose token visuals to clear'),
    fields: z.array(TokenVisualFieldSchema).optional()
        .describe('Which token visual fields to clear (default: all three)')
});

type TokenVisualUpdate = Partial<Record<'tokenImageUrl' | 'tokenColor' | 'tokenLabel', string | null>>;

/**
 * BM-A4: write the token visual fields onto EVERY matching active encounter
 * token (the established token->character match is the id): the live
 * CombatManager engine state + the encounter row via saveState. The engine
 * undo on rollback is registered for free by resolveCombatEngine's
 * manager.get() inside the unit of work (the BM-A3 pattern). Returns the
 * synced encounter ids.
 */
function syncTokenVisualsToActiveEncounters(
    db: Database.Database,
    characterId: string,
    visuals: TokenVisualUpdate,
    sessionId?: string,
): string[] {
    const synced: string[] = [];
    for (const encounterId of findActiveEncounterIdsForCharacter(db, characterId)) {
        const engine = resolveCombatEngine(encounterId, sessionId ?? 'unscoped');
        const state = engine?.getState();
        const participant = state?.participants.find(p => p.id === characterId);
        if (!state || !participant) continue;
        // CombatParticipant does not declare the BM-A1 visual fields —
        // hydrated tokens carry them at runtime (the battle-map builder
        // widens the same way). null clears; undefined drops the key.
        const target = participant as unknown as Record<string, unknown>;
        for (const [field, value] of Object.entries(visuals)) {
            target[field] = value ?? undefined;
        }
        new EncounterRepository(db).saveState(encounterId, state);
        synced.push(encounterId);
    }
    return synced;
}

async function handleSetToken(args: z.infer<typeof SetTokenSchema>, ctx?: SessionContext): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // Only the provided fields are touched (null clears a single field).
    const visuals: TokenVisualUpdate = {};
    if (args.tokenImageUrl !== undefined) visuals.tokenImageUrl = args.tokenImageUrl;
    if (args.tokenColor !== undefined) visuals.tokenColor = args.tokenColor;
    if (args.tokenLabel !== undefined) visuals.tokenLabel = args.tokenLabel;
    if (Object.keys(visuals).length === 0) {
        throw new Error('set_token requires at least one of tokenImageUrl / tokenColor / tokenLabel');
    }

    const updated = characterRepo.update(args.characterId, visuals);
    if (!updated) {
        throw new Error(`Failed to update token visuals for character ${args.characterId}`);
    }

    const syncedEncounters = syncTokenVisualsToActiveEncounters(db, args.characterId, visuals, ctx?.sessionId);
    return {
        actionType: 'set_token',
        success: true,
        characterId: args.characterId,
        name: updated.name,
        tokenVisuals: {
            tokenImageUrl: updated.tokenImageUrl ?? null,
            tokenColor: updated.tokenColor ?? null,
            tokenLabel: updated.tokenLabel ?? null
        },
        syncedEncounters,
        message: `Token visuals updated for ${updated.name}` +
            (syncedEncounters.length > 0
                ? ` and synced onto ${syncedEncounters.length} active encounter token(s) (${syncedEncounters.join(', ')}).`
                : ' (no active encounter token to sync).')
    };
}

async function handleClearToken(args: z.infer<typeof ClearTokenSchema>, ctx?: SessionContext): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // All three fields by default; `fields` narrows the clear.
    const clearedFields = args.fields ?? ['tokenImageUrl', 'tokenColor', 'tokenLabel'];
    const visuals: TokenVisualUpdate = {};
    for (const field of clearedFields) visuals[field] = null;

    const updated = characterRepo.update(args.characterId, visuals);
    if (!updated) {
        throw new Error(`Failed to clear token visuals for character ${args.characterId}`);
    }

    const syncedEncounters = syncTokenVisualsToActiveEncounters(db, args.characterId, visuals, ctx?.sessionId);
    return {
        actionType: 'clear_token',
        success: true,
        characterId: args.characterId,
        name: updated.name,
        clearedFields,
        tokenVisuals: {
            tokenImageUrl: updated.tokenImageUrl ?? null,
            tokenColor: updated.tokenColor ?? null,
            tokenLabel: updated.tokenLabel ?? null
        },
        syncedEncounters,
        message: `Token visuals cleared for ${updated.name} (${clearedFields.join(', ')})` +
            (syncedEncounters.length > 0
                ? ` and cleared on ${syncedEncounters.length} active encounter token(s).`
                : ' (no active encounter token to clear).')
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// DISCORD SHEET (read-only — Chunk A2 wires the A1 pure builder)
// ═══════════════════════════════════════════════════════════════════════════

/** Read-only active-encounter scan (same query as rest-manage's combat gate):
 *  encounters whose token JSON carries the character id while status='active'. */
function findActiveEncounterIdsForCharacter(db: Database.Database, characterId: string): string[] {
    const rows = db.prepare(`
        SELECT e.id FROM encounters e
        JOIN json_each(e.tokens) t
        WHERE e.status = 'active' AND json_extract(t.value, '$.id') = ?
    `).all(characterId) as Array<{ id: string }>;
    return rows.map(row => row.id);
}

/** characterId first, then case-insensitive name (exact, then unique substring). */
function resolveDiscordSheetCharacter(
    characterRepo: CharacterRepository,
    args: { characterId?: string; name?: string },
    actionLabel = 'discord_sheet',
): Character | NPC {
    if (args.characterId) {
        const byId = characterRepo.findById(args.characterId);
        if (!byId) throw new Error(`Character ${args.characterId} not found`);
        return byId;
    }
    if (!args.name?.trim()) {
        throw new Error(`${actionLabel} requires characterId or name`);
    }
    const query = args.name.trim().toLowerCase();
    const all = characterRepo.findAll();
    const exact = all.filter((c) => c.name.toLowerCase() === query);
    const candidates = exact.length > 0
        ? exact
        : all.filter((c) => c.name.toLowerCase().includes(query));
    if (candidates.length === 0) {
        throw new Error(`Character "${args.name}" not found`);
    }
    if (candidates.length > 1) {
        throw new Error(
            `Ambiguous character name "${args.name}" — matches: ${candidates.map((c) => c.name).join(', ')}`,
        );
    }
    return candidates[0];
}

/** Format a true ability's catalog costs the way the player sheet reads
 *  them ("2 MP 2 AP"); undefined when the ability is costless. */
function formatLyrianAbilityCost(ability: LyrianTrueAbility): string | undefined {
    const parts: string[] = [];
    const mana = ability.manaCost;
    const ap = ability.apCost;
    const rp = ability.rpCost;
    if (mana !== null && mana !== undefined && `${mana}`.trim() !== '') parts.push(`${mana} MP`);
    if (ap !== null && ap !== undefined && `${ap}`.trim() !== '') parts.push(`${ap} AP`);
    if (rp !== null && rp !== undefined && `${rp}`.trim() !== '') parts.push(`${rp} RP`);
    if (ability.otherCosts?.trim()) parts.push(ability.otherCosts.trim());
    return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Unlocked abilities for the Discord sheet (Chunk A3) — the same set
 * LyrianProgressionService.knownAbilityIds computes for duplicate refunds:
 * the key abilities of every owned class (plus the True Abilities their
 * benefits grant), the ladder steps already purchased on each one, the
 * breakthrough-linked True Abilities, and the persisted spellbook
 * (knownSpells). Deduped by catalog id — the first class taught wins, the
 * rulebook's refund order.
 */
function resolveDiscordSheetAbilities(
    classRepo: ClassProgressionRepo,
    character: Character | NPC,
): DiscordSheetAbility[] {
    const abilities: DiscordSheetAbility[] = [];
    const seen = new Set<string>();
    const pushTrueAbility = (
        id: string | null | undefined,
        source: string,
        kind: DiscordSheetAbility['kind'],
        ultimate = false,
    ): void => {
        if (!id || seen.has(id)) return;
        const ability = findLyrianAbility(id);
        if (!ability) return;
        seen.add(id);
        const requirement = ability.requirement?.trim() ?? '';
        abilities.push({
            name: ability.name,
            source,
            cost: formatLyrianAbilityCost(ability),
            requirement: requirement && requirement !== '-' ? requirement : undefined,
            description: ability.description?.trim() || undefined,
            kind,
            ultimate: ultimate || ability.flags.isSecretArt || undefined,
        });
    };
    for (const entry of classRepo.getClasses(character.id)) {
        const klass = findLyrianClass(entry.classId);
        const source = klass?.name ?? prettifyLyrianToken(entry.classId);
        for (const keyAbilityId of klass?.keyAbilityIds ?? []) {
            const keyAbility = findLyrianKeyAbility(keyAbilityId);
            if (!keyAbility || seen.has(keyAbility.indexId)) continue;
            seen.add(keyAbility.indexId);
            abilities.push({
                name: keyAbility.name,
                source,
                description: keyAbility.benefits.join(' ') || undefined,
                kind: 'key',
            });
            // The key ability's benefit text grants the associated True
            // Ability ("You gain Alchemist Core Crafting Abilities").
            pushTrueAbility(keyAbility.associatedAbilityId, source, 'key');
        }
        const progression = klass?.progression;
        if (!progression) continue;
        if (entry.unlockedStep >= 1) pushTrueAbility(progression.step1AbilityId, source, 'step');
        if (entry.unlockedStep >= 3) pushTrueAbility(progression.step3AbilityId, source, 'step');
        if (entry.unlockedStep >= 5) pushTrueAbility(progression.step5AbilityId, source, 'step');
        if (entry.unlockedStep >= 7) {
            pushTrueAbility(progression.step7UltimateAbilityId, source, 'ultimate', true);
        }
    }
    for (const entry of classRepo.getBreakthroughs(character.id)) {
        const breakthrough = findLyrianBreakthrough(entry.breakthroughId);
        pushTrueAbility(breakthrough?.abilityId, 'Breakthrough', 'breakthrough');
    }
    // Persisted spellbook (legacy 5e field; Lyrian casters learn by class).
    const knownNames = new Set(abilities.map((ability) => ability.name.toLowerCase()));
    for (const spell of character.knownSpells ?? []) {
        const name = spell?.trim();
        if (!name || knownNames.has(name.toLowerCase())) continue;
        knownNames.add(name.toLowerCase());
        abilities.push({ name, source: 'Spellbook', kind: 'spellbook' });
    }
    return abilities;
}

/** Compact LLM-safe digest of the built payload — mirrors the Discord render. */
function summarizeDiscordSheet(payload: DiscordSheetPayload): string {
    const d = payload.data;
    const lines: string[] = [
        `Discord sheet — ${d.identity.name} · ${d.view} tab${d.showAll ? ' · all skills' : ''}`,
    ];
    const header = payload.embeds[0]?.description;
    if (header) lines.push(header);
    for (const c of d.classes) {
        lines.push(
            `Class: ${c.className} T${c.tier} — Class Level ${c.displayLevel}/${c.displayMaxLevel}` +
            (c.mastered ? ' (Mastered)' : ''),
        );
    }
    if (d.abilities.length > 0) {
        const crafting = d.abilities.filter((a) => a.tab === 'crafting').length;
        const gathering = d.abilities.filter((a) => a.tab === 'gathering').length;
        lines.push(
            `Abilities: ${d.abilities.length} unlocked` +
            (crafting + gathering > 0
                ? ` (${crafting} crafting, ${gathering} gathering)`
                : ''),
        );
    }
    const trained = d.skills.filter((s) => s.points > 0);
    if (trained.length > 0) {
        lines.push(`Skills: ${trained.map((s) => `${s.name} +${s.points}`).join(', ')}`);
    }
    if (d.injuries.count > 0) {
        lines.push(`Injuries: ${d.injuries.items.map((i) => i.name).join(', ')}`);
    }
    // Chunk A4: the gear digest carries the tab's headline numbers —
    // Combat Burden vs limit, Total Burden and the Inventory Clim value.
    const gt = d.gearTotals;
    lines.push(
        `Gear: ${d.gearCount} item(s)` +
        (d.gearCount > 0 && gt
            ? ` — Combat Burden ${gt.combatBurden}${gt.burdenLimit !== undefined ? `/${gt.burdenLimit}` : ''}, Total Burden ${gt.totalBurden}, Clim ${gt.climValue}`
            : ''),
    );
    return lines.join('\n');
}

/**
 * Build the LIVE Discord sheet for a persisted character — the shared build
 * path both the discord_sheet action and wizard_submit (CW-A1) use: derived
 * stats recomputed on read (P3.2/P3.8 pattern; legacy 5e rows fall back to
 * the builder's em-dash placeholders), class tracks + unlocked abilities +
 * gear resolved from the DB.
 */
function buildCharacterDiscordSheet(
    db: Database.Database,
    character: Character | NPC,
    options: { view: DiscordSheetView; v2Tab?: DiscordSheetV2Tab; showAllSkills?: boolean },
): {
    discordSheet: DiscordSheetPayload;
    discordSheetV2: DiscordSheetV2Payload;
    derivedStats: ReturnType<typeof computeLyrianSheetDerivedStats> | Record<string, never>;
} {
    const derivedStats = character.mainStats ? computeLyrianSheetDerivedStats(character) : {};
    const classRepo = new ClassProgressionRepo(db);
    const classProgress = classRepo.getClasses(character.id);
    const breakthroughRecords = classRepo.getBreakthroughs(character.id);
    const inventoryRows = new InventoryRepository(db).getInventoryWithDetails(character.id).items;
    const gear: DiscordSheetGearItem[] = inventoryRows.map((row) => {
        // Chunk A4: resolve per-item Burden with the engine's own math
        // (explicit → canonical → weight; a stored kit counts 0 until
        // retrieved, RB L1386-88) and carry the Clim cost (items.value)
        // for the tab's Inventory Clim Value total.
        const storedKit =
            isLyrianKit(row.item) && row.storageZone !== 'combat';
        return {
            name: row.item.name,
            quantity: row.quantity,
            equipped: row.equipped,
            slot: row.slot,
            storageZone: row.storageZone,
            burden: storedKit ? 0 : resolveLyrianBurden(row.item),
            value: row.item.value,
        };
    });

    const v2Gear: DiscordSheetV2GearItem[] = inventoryRows.map((row, idx) => {
        const props = (row.item.properties ?? {}) as Record<string, unknown>;
        const mb = props.materialBonus as { material?: string; effects?: { dr?: Record<string, number> } } | undefined;
        const elementalDr = mb?.effects?.dr && typeof mb.effects.dr === 'object' ? mb.effects.dr : undefined;
        const mods = Array.isArray(props.mods) ? props.mods.filter((m): m is string => typeof m === 'string') : undefined;
        const itemType = String(row.item.type);
        const isConsumable = itemType === 'consumable' || itemType === 'talisman';
        return {
            ...gear[idx],
            mods,
            materialBadge: mb?.material,
            elementalDr,
            isConsumable,
        };
    });

    const abilities = resolveDiscordSheetAbilities(classRepo, character);
    const displayRace = character.race ?? character.primaryRace;

    const discordSheet = buildDiscordSheetPayload(
        {
            ...character,
            gear,
            // The engine stores primaryRace as the catalog SLUG and the
            // display name in the legacy `race` column (handleLyrianCreate);
            // the builder's header contract (primaryRace ?? race) expects
            // display names — feed it the race column so the embed header
            // matches the engine's own sheet (P3.8 renders char.race).
            primaryRace: displayRace,
        },
        derivedStats,
        classProgress,
        { view: options.view, showAll: options.showAllSkills ?? false },
        abilities,
    );

    const v2Tab = options.v2Tab ?? mapLegacyViewToV2Tab(options.view);
    const discordSheetV2 = buildDiscordSheetV2Payload(
        {
            ...character,
            primaryRace: displayRace,
            gear: v2Gear,
            breakthroughs: breakthroughRecords.map((bt) => ({
                breakthroughId: bt.breakthroughId,
                rank: bt.rank,
                expSpent: bt.expSpent,
                fromCreationPool: bt.fromCreationPool,
            })),
        },
        derivedStats,
        classProgress,
        { tab: v2Tab, showAll: options.showAllSkills ?? false },
        abilities,
    );

    return { discordSheet, discordSheetV2, derivedStats };
}

async function handleDiscordSheet(args: z.infer<typeof DiscordSheetSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = resolveDiscordSheetCharacter(characterRepo, args);

    // Omitted view: combat when the character rides an active encounter
    // (read-only token scan), otherwise the builder default (overview).
    const inActiveEncounter = findActiveEncounterIdsForCharacter(db, character.id).length > 0;
    const view: DiscordSheetView =
        args.view ?? (inActiveEncounter ? 'combat' : DISCORD_SHEET_DEFAULT_VIEW);
    const v2Tab: DiscordSheetV2Tab =
        args.v2Tab ?? (args.view ? mapLegacyViewToV2Tab(args.view) : (inActiveEncounter ? 'battle' : DISCORD_SHEET_V2_DEFAULT_TAB));
    const showAllSkills = args.showAllSkills ?? false;

    const { discordSheet, discordSheetV2 } = buildCharacterDiscordSheet(db, character, {
        view,
        v2Tab,
        showAllSkills,
    });

    return {
        success: true,
        characterId: character.id,
        name: character.name,
        view,
        v2Tab,
        showAllSkills,
        inActiveEncounter,
        summary: summarizeDiscordSheet(discordSheet),
        discordSheet,
        discordSheetV2,
        message: `Discord sheet built for ${character.name} (${view} / V2 ${v2Tab} tab)`,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// DISCORD CREATION WIZARD (CW-A1) — wizard_options / discord_wizard / wizard_submit
// ═══════════════════════════════════════════════════════════════════════════
// The Discord creation wizard (TomoriBot) drives character creation through
// three actions on this tool:
//  - wizard_options (READ-ONLY): the compact ZERO-description options catalog
//    — races, sub-races (Demon carries its 3 canon clans), the canon stat
//    arrays + the wizard stat codes, the 21 main skills grouped by sub stat,
//    the 28 Tier-1 classes with their unlock costs + parsed Heart/Soul step
//    picks, and the starting budget. No flavor text anywhere, so it never
//    bloats Discord or LLM context.
//  - discord_wizard (READ-ONLY): opens the wizard — the options payload +
//    owner/initial-name passthrough as the CHARACTER_WIZARD_JSON block.
//  - wizard_submit: runs the finished wizard in ONE all-or-nothing unit of
//    work (Lyrian creation + class unlocks + ladder steps) and returns the
//    live 9-tab sheet as the CHARACTER_SHEET_JSON block, so the bot can flip
//    the wizard message straight into the live Discord Character Sheet.

/** The wizard's stat display codes (the sheet's sub-stat labels, lowercased;
 *  the main-stat codes are the wizard vocabulary pinned by the CW-A1 task). */
const WIZARD_MAIN_STAT_CODES = ['pow', 'foc', 'agi', 'tou'] as const;
const WIZARD_SUB_STAT_CODES = ['fit', 'cun', 'rsn', 'awr', 'prs'] as const;

export interface LyrianWizardOptions {
    version: 1;
    races: Array<{ slug: string; name: string; hasSubraces: boolean; needsHumanBonuses: boolean }>;
    subracesByRace: Record<string, Array<{ slug: string; name: string }>>;
    mainStats: string[];
    mainStatArray: number[];
    subStats: string[];
    subStatArray: number[];
    skills: Array<{ id: string; name: string; subStat: LyrianSubStat }>;
    startingSkillPoints: number;
    tier1Classes: Array<{
        slug: string;
        name: string;
        tier: 1;
        unlockExp: number;
        unlockIp: number;
        stepExp: number;
        ladderLength: number;
        heartOptions: string[];
        soulOptions: string[];
    }>;
    startingBudget: { exp: number; ip: number; clim: number; breakthroughExp: number };
}

/**
 * The creation-wizard options catalog — every number the wizard needs and
 * NOTHING else (zero description/flavor text): the creation-flow numbers
 * (starting budget, 10-point skill pool, canon stat arrays), the unlock
 * costs LyrianProgressionService charges (tier x 100 EXP + 1 IP; 100 EXP per
 * ladder step), and the Heart/Soul step picks parsed by the SAME parser
 * unlockClassAbility validates against (lyrianClassStepStatOptions).
 */
export function buildWizardOptions(): LyrianWizardOptions {
    const catalog = getLyrianCatalog();
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

    const races = catalog.primaryRaces
        .map((race) => ({
            slug: race.slug,
            name: race.name,
            hasSubraces:
                (race.clans?.length ?? 0) > 0
                || catalog.ancestries.some(
                    (ancestry) => normalizedLookup(ancestry.primaryRace) === normalizedLookup(race.name),
                ),
            // Choice-form stat bonuses (Human: 2 picks) need humanStatBonuses.
            needsHumanBonuses: !Array.isArray(race.statBonuses),
        }))
        .sort(byName);

    const subracesByRace: Record<string, Array<{ slug: string; name: string }>> = {};
    for (const race of catalog.primaryRaces) {
        const subraces: Array<{ slug: string; name: string }> = [];
        for (const ancestry of catalog.ancestries) {
            if (normalizedLookup(ancestry.primaryRace) === normalizedLookup(race.name)) {
                subraces.push({ slug: ancestry.slug, name: ancestry.name });
            }
        }
        // Demon clans are sub-races (CW-A1): they ride the race record.
        for (const clan of race.clans ?? []) {
            subraces.push({ slug: lyrianClanSlug(clan), name: clan });
        }
        subracesByRace[race.slug] = subraces.sort(byName);
    }

    // The 21 main skills, grouped by governing sub stat in rulebook order
    // (FIT->CUN->RSN->AWR->PRS), A-Z within each group.
    const skills: Array<{ id: string; name: string; subStat: LyrianSubStat }> = [];
    for (const subStat of LYRIAN_SUB_STATS) {
        const group = LYRIAN_MAIN_SKILLS
            .filter((skillId) => LYRIAN_MAIN_SKILL_SUBSTAT[skillId] === subStat)
            .map((id) => ({ id, name: prettifyLyrianToken(id), subStat }));
        group.sort(byName);
        skills.push(...group);
    }

    const tier1Classes = catalog.classes
        .filter((klass) => klass.tier === 1)
        .map((klass) => {
            const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
            return {
                slug: klass.slug,
                name: klass.name,
                tier: 1 as const,
                unlockExp: klass.tier * EXP_PER_CLASS_TIER,
                unlockIp: 1,
                stepExp: LYRIAN_CLASS_STEP_EXP_COST,
                ladderLength: lyrianClassLadderLength(klass),
                heartOptions,
                soulOptions,
            };
        })
        .sort(byName);

    return {
        version: 1,
        races,
        subracesByRace,
        mainStats: [...WIZARD_MAIN_STAT_CODES],
        mainStatArray: [...LYRIAN_MAIN_STAT_ARRAY],
        subStats: [...WIZARD_SUB_STAT_CODES],
        subStatArray: [...LYRIAN_SUB_STAT_ARRAY],
        skills,
        startingSkillPoints: LYRIAN_STARTING_SKILL_POINTS,
        tier1Classes,
        startingBudget: {
            exp: LYRIAN_CREATION_CLASS_EXP,
            ip: LYRIAN_CREATION_INTERLUDE_POINTS,
            clim: LYRIAN_CREATION_CLIM,
            breakthroughExp: LYRIAN_CREATION_BREAKTHROUGH_EXP,
        },
    };
}

const WizardOptionsSchema = z.object({
    action: z.literal('wizard_options'),
});

const DiscordWizardSchema = z.object({
    action: z.literal('discord_wizard'),
    initialName: z.string().optional()
        .describe('Preset character name for the wizard UI'),
    ownerDiscordId: z.string().optional()
        .describe('Discord user ID (snowflake) of the player opening the wizard'),
    ownerDiscordName: z.string().optional()
        .describe('Discord display name / handle of the player opening the wizard'),
});

/** One wizard class pick: unlock the class + advance its ladder to
 *  targetLevel (internal level 0 = unlock only, 7 = Mastered). */
const WizardSubmitClassSchema = z.object({
    class: z.string().describe('Lyrian class to unlock (name, slug, or id; catalog-resolved)'),
    targetLevel: z.number().int().min(0).max(7)
        .describe('Internal class level to reach (0 = unlock only, 7 = Mastered)'),
    heartChoice: z.string().optional()
        .describe('Step 4 (Heart) sub-stat pick (validated against the class step text)'),
    soulChoice: z.string().optional()
        .describe('Step 6 (Soul) main-stat pick (validated against the class step text)'),
    skillChoice: z.any().optional()
        .describe('Step 2 (skills) "+5 skill points" allocation (required to pass step 2)'),
});

const WizardSubmitSchema = z.object({
    action: z.literal('wizard_submit'),
    name: z.string().min(1).describe('Character name'),
    primaryRace: z.string().describe('Lyrian primary race (human, demon, chimera, fae, youkai)'),
    subrace: z.string().optional()
        .describe('Sub-race (alias of ancestry; Demon clans accepted)'),
    ancestry: z.string().optional()
        .describe('Ancestry/sub-race (subrace wins when both are passed)'),
    humanStatBonuses: z.array(z.string()).optional()
        .describe('Stat picks for choice-form racial bonuses (Human: exactly 2)'),
    mainStats: LyrianMainStatsSchema
        .describe('Lyrian main stats — canon array [5,4,4,3], any order'),
    subStats: LyrianSubStatsSchema
        .describe('Lyrian sub stats — canon array [5,4,3,2,1], any order'),
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Starting skill points by skill id (10-point creation pool)'),
    classes: z.array(WizardSubmitClassSchema).optional()
        .describe('Classes to unlock + ladder to internal level 0-7 (0 = unlock only, 7 = Mastered)'),
    background: z.string().optional(),
    ownerDiscordId: z.string().nullable().optional()
        .describe('Discord user ID (snowflake) of the player owning this character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Discord display name / handle of the owning player'),
});

async function handleWizardOptions(): Promise<object> {
    return {
        success: true,
        actionType: 'wizard_options',
        options: buildWizardOptions(),
    };
}

async function handleDiscordWizard(args: z.infer<typeof DiscordWizardSchema>): Promise<object> {
    return {
        success: true,
        actionType: 'discord_wizard',
        discordWizard: {
            version: 1,
            ...(args.ownerDiscordId !== undefined ? { ownerDiscordId: args.ownerDiscordId } : {}),
            ...(args.ownerDiscordName !== undefined ? { ownerDiscordName: args.ownerDiscordName } : {}),
            ...(args.initialName !== undefined ? { initialName: args.initialName } : {}),
            options: buildWizardOptions(),
        },
        message: 'Opened the interactive Lyrian character creation wizard.',
    };
}

async function handleWizardSubmit(args: z.infer<typeof WizardSubmitSchema>): Promise<object> {
    const { db } = ensureDb();

    // 1. The 6-step Lyrian creation flow (subrace is the wizard's alias for
    //    ancestry; Demon clans resolve through the pairing validation).
    const createArgs = CreateSchema.parse({
        action: 'create',
        name: args.name,
        primaryRace: args.primaryRace,
        ancestry: args.subrace ?? args.ancestry,
        humanStatBonuses: args.humanStatBonuses,
        mainStats: args.mainStats,
        subStats: args.subStats,
        skills: args.skills,
        background: args.background,
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
    });
    const created = await handleLyrianCreate(createArgs) as { id: string; name: string };
    const characterId = created.id;

    // 2. Class unlocks + ladder steps. Every failure (requirements, EXP,
    //    a missing Heart/Soul pick) THROWS, so the enclosing withSession
    //    Unit-of-Work rolls the whole call back — zero partial rows.
    const service = new LyrianProgressionService(db);
    const classesApplied: Array<{ class: string; targetLevel: number }> = [];
    for (const item of args.classes ?? []) {
        service.unlockClass(characterId, item.class);
        for (let step = 1; step <= item.targetLevel; step += 1) {
            service.unlockClassAbility(characterId, item.class, {
                skillChoice: item.skillChoice,
                heartChoice: item.heartChoice,
                soulChoice: item.soulChoice,
            });
        }
        classesApplied.push({ class: item.class, targetLevel: item.targetLevel });
    }

    // 3. The live 9-tab sheet — the same build path discord_sheet uses.
    const character = new CharacterRepository(db).findById(characterId);
    if (!character) {
        throw new Error(`Wizard character ${characterId} vanished mid-transaction`);
    }
    const { discordSheet, derivedStats } = buildCharacterDiscordSheet(db, character, {
        view: DISCORD_SHEET_DEFAULT_VIEW,
    });

    const appliedNote = classesApplied.length > 0
        ? ' with ' + classesApplied.map(
            (entry) => `${entry.class} -> internal level ${entry.targetLevel}`,
        ).join(', ')
        : '';
    return {
        success: true,
        actionType: 'wizard_submit',
        characterId,
        character,
        derivedStats,
        classesApplied,
        discordSheet,
        message: `Created ${created.name} via the creation wizard${appliedNote} — `
            + `${character.exp ?? 0} EXP / Spirit Core ${character.spiritCore ?? 0} remain. `
            + 'Post or edit the discordSheet payload in the CHARACTER_SHEET_JSON block as the live sheet.',
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// PORTABLE EXPORT / IMPORT (export_character / import_character)
// ═══════════════════════════════════════════════════════════════════════════

async function handleExportCharacter(args: z.infer<typeof ExportCharacterSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = resolveDiscordSheetCharacter(characterRepo, args, 'export_character');
    const classRepo = new ClassProgressionRepo(db);

    // The hydrated row + tracked rows are already JSON-serializable; the
    // snapshot parse below is the self-check that the export contract holds.
    const snapshot = PortableCharacterSnapshotSchema.parse({
        version: 1,
        character,
        classProgress: classRepo.getClasses(character.id).map(
            ({ classId, tier, unlockedStep, isMastered, expSpent, stepChoices }) =>
                ({ classId, tier, unlockedStep, isMastered, expSpent, stepChoices }),
        ),
        breakthroughs: classRepo.getBreakthroughs(character.id).map(
            ({ breakthroughId, rank, expSpent, fromCreationPool }) =>
                ({ breakthroughId, rank, expSpent, fromCreationPool }),
        ),
        inventory: new InventoryRepository(db).getInventoryWithDetails(character.id).items.map(
            ({ item, quantity, equipped, slot, storageZone }) =>
                ({ item, quantity, equipped, slot, storageZone }),
        ),
    });

    return {
        success: true,
        version: 1,
        characterId: character.id,
        name: character.name,
        snapshot,
        message: `Exported ${character.name} (snapshot v1): ${snapshot.classProgress.length} class track(s), ` +
            `${snapshot.breakthroughs.length} breakthrough(s), ${snapshot.inventory.length} inventory item(s)`,
    };
}

async function handleImportCharacter(args: z.infer<typeof ImportCharacterSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const snapshot = args.snapshot;
    const itemRepo = new ItemRepository(db);
    const inventoryRepo = new InventoryRepository(db);
    const classRepo = new ClassProgressionRepo(db);

    // ID collision policy: 'new_id' (default) mints a fresh UUID so nothing
    // in the target database is silently overwritten; 'error' fails loudly.
    let characterId = snapshot.character.id;
    const existing = characterRepo.findById(characterId);
    if (existing) {
        if ((args.conflictPolicy ?? 'new_id') === 'error') {
            throw new Error(
                `Character ${characterId} ("${existing.name}") already exists in this database — ` +
                `re-import with conflictPolicy 'new_id' to mint a fresh id, or delete the existing character first`,
            );
        }
        characterId = randomUUID();
    }
    const name = args.newName ?? snapshot.character.name;

    // Rooms are campaign-local: a snapshot carried from another database
    // references rooms that may not exist here. Keep the id when the room
    // resolves; drop it when it does not (the FK would otherwise fail the
    // whole import).
    let currentRoomId = snapshot.character.currentRoomId;
    if (currentRoomId) {
        const room = db.prepare('SELECT 1 AS ok FROM room_nodes WHERE id = ?').get(currentRoomId);
        if (!room) currentRoomId = undefined;
    }

    // 1. Character row (one writer: CharacterRepository). Timestamps ride the
    // snapshot — a backup import reproduces the source row byte-identically.
    characterRepo.create({ ...snapshot.character, id: characterId, name, currentRoomId });

    // 2. Item templates before inventory links — gear never silently vanishes.
    //    Reuse an existing template by id, then by exact name (two campaigns'
    //    catalogs mint different ids for the same item); recreate the rest.
    const now = new Date().toISOString();
    for (const entry of snapshot.inventory) {
        let itemId = entry.item.id;
        if (!itemRepo.findById(itemId)) {
            const twin = itemRepo.findByName(entry.item.name)
                .find(candidate => candidate.name.toLowerCase() === entry.item.name.toLowerCase());
            if (twin) {
                itemId = twin.id;
            } else {
                itemRepo.create({ ...entry.item, createdAt: now, updatedAt: now } as Item);
            }
        }
        inventoryRepo.setEntry(characterId, itemId, {
            quantity: entry.quantity,
            equipped: entry.equipped,
            slot: entry.slot,
            storageZone: entry.storageZone,
        });
    }

    // 3. Class tracks — verbatim rows (ClassProgressionRepo.restoreClassProgress).
    for (const track of snapshot.classProgress) {
        classRepo.restoreClassProgress({ characterId, ...track });
    }

    // 4. Breakthroughs — replayed in (breakthrough, rank) order so
    // recordBreakthrough's max+1 rank reproduces each recorded rank exactly.
    for (const record of [...snapshot.breakthroughs].sort(
        (a, b) => a.breakthroughId.localeCompare(b.breakthroughId) || a.rank - b.rank,
    )) {
        classRepo.recordBreakthrough({
            characterId,
            breakthroughId: record.breakthroughId,
            expSpent: record.expSpent,
            fromCreationPool: record.fromCreationPool,
        });
    }

    return {
        success: true,
        characterId,
        name,
        importedCounts: {
            classes: snapshot.classProgress.length,
            breakthroughs: snapshot.breakthroughs.length,
            items: snapshot.inventory.length,
        },
        message: `Imported ${name} as ${characterId}: ${snapshot.classProgress.length} class track(s), ` +
            `${snapshot.breakthroughs.length} breakthrough(s), ${snapshot.inventory.length} inventory item(s)`,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// CLIO WEBSITE `.aschar.json` BRIDGE (export_aschar / import_aschar)
// ═══════════════════════════════════════════════════════════════════════════

async function handleExportAschar(args: z.infer<typeof ExportAscharSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = resolveDiscordSheetCharacter(characterRepo, args, 'export_aschar');
    const classRepo = new ClassProgressionRepo(db);
    const derivedStats = character.mainStats ? computeLyrianSheetDerivedStats(character) : undefined;
    const classProgress = classRepo.getClasses(character.id);
    const breakthroughs = classRepo.getBreakthroughs(character.id);
    const inventory = new InventoryRepository(db).getInventoryWithDetails(character.id).items;

    const aschar = buildAscharEnvelope({
        character,
        derivedStats: derivedStats as Record<string, unknown> | undefined,
        classProgress,
        breakthroughs,
        inventory,
    });
    const filename = typeof aschar.character.exportFilename === 'string'
        ? aschar.character.exportFilename
        : 'character.aschar.json';

    return {
        success: true,
        actionType: 'export_aschar',
        format: ASCHAR_FORMAT,
        version: ASCHAR_VERSION,
        characterId: character.id,
        name: character.name,
        filename,
        aschar,
        message: `Exported ${character.name} as ${filename} (compatible with clio.angelssword.com/characterbuilder/vault.html)`,
    };
}

async function handleImportAschar(args: z.infer<typeof ImportAscharSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const converted = convertAscharToEngineData(args.aschar, { newName: args.newName });
    const ci = converted.characterInput;

    const derived = computeLyrianDerivedStats({
        power: ci.mainStats.power,
        focus: ci.mainStats.focus,
        agility: ci.mainStats.agility,
        toughness: ci.mainStats.toughness,
        fitness: ci.subStats.fitness,
        cunning: ci.subStats.cunning,
        reason: ci.subStats.reason,
        awareness: ci.subStats.awareness,
        presence: ci.subStats.presence,
        spiritCore: ci.spiritCore,
        baseBurdenLimit: ci.burdenLimit,
    });

    const maxHp = derived.maxHp;
    const maxMana = derived.maxMana;
    const hp = ci.hp !== undefined ? Math.min(maxHp, ci.hp) : maxHp;
    const mana = ci.mana !== undefined ? Math.min(maxMana, ci.mana) : maxMana;
    const now = new Date().toISOString();
    const characterId = randomUUID();

    const characterRow = CharacterSchema.parse({
        id: characterId,
        name: ci.name,
        race: ci.race,
        primaryRace: ci.primaryRace,
        ancestry: ci.ancestry,
        characterClass: ci.characterClass,
        characterType: 'pc',
        mainStats: ci.mainStats,
        subStats: ci.subStats,
        hp,
        maxHp,
        mana,
        maxMana,
        tempHp: ci.tempHp,
        spiritCore: ci.spiritCore,
        exp: ci.exp,
        clim: ci.clim,
        currency: { clim: ci.clim },
        interludePoints: ci.interludePoints,
        errandPoints: ci.interludePoints,
        burdenLimit: ci.burdenLimit,
        skills: ci.skills,
        expertises: ci.expertises,
        elementalMasteries: ci.elementalMasteries,
        weaponProficiencies: ci.weaponProficiencies,
        armorProficiencies: ci.armorProficiencies,
        toolProficiencies: ci.toolProficiencies,
        languages: ci.languages,
        knownSpells: ci.knownSpells,
        background: ci.background,
        alignment: ci.alignment,
        ownerDiscordId: args.ownerDiscordId ?? null,
        ownerDiscordName: args.ownerDiscordName ?? null,
        tokenImageUrl: args.tokenImageUrl ?? ci.tokenImageUrl ?? null,
        createdAt: now,
        updatedAt: now,
    });

    // 1. Character row
    characterRepo.create(characterRow);

    // 2. Items + inventory links
    const itemRepo = new ItemRepository(db);
    const inventoryRepo = new InventoryRepository(db);
    for (const entry of converted.inventory) {
        let itemId = entry.item.id;
        if (!itemRepo.findById(itemId)) {
            itemRepo.create({ ...entry.item, createdAt: now, updatedAt: now } as Item);
        }
        inventoryRepo.setEntry(characterId, itemId, {
            quantity: entry.quantity,
            equipped: entry.equipped,
            slot: entry.slot,
            storageZone: entry.storageZone,
        });
    }

    // 3. Class tracks
    const classRepo = new ClassProgressionRepo(db);
    for (const track of converted.classTracks) {
        classRepo.restoreClassProgress({
            characterId,
            classId: track.classId,
            tier: track.tier,
            unlockedStep: track.unlockedStep,
            isMastered: track.isMastered,
            expSpent: track.expSpent,
            stepChoices: track.stepChoices,
        });
    }

    // 4. Breakthroughs
    for (const bt of converted.breakthroughs) {
        classRepo.recordBreakthrough({
            characterId,
            breakthroughId: bt.breakthroughId,
            expSpent: bt.expSpent,
            fromCreationPool: bt.fromCreationPool,
        });
    }

    const hydrated = characterRepo.findById(characterId) ?? characterRow;
    const { discordSheet, discordSheetV2, derivedStats } = buildCharacterDiscordSheet(db, hydrated, {
        view: DISCORD_SHEET_DEFAULT_VIEW,
        v2Tab: DISCORD_SHEET_V2_DEFAULT_TAB,
    });

    return {
        success: true,
        actionType: 'import_aschar',
        characterId,
        name: hydrated.name,
        character: hydrated,
        derivedStats,
        importedCounts: {
            classes: converted.classTracks.length,
            breakthroughs: converted.breakthroughs.length,
            items: converted.inventory.length,
        },
        audit: converted.audit,
        discordSheet,
        discordSheetV2,
        message: `Imported ${hydrated.name} from .aschar.json as ${characterId}: ` +
            `${converted.classTracks.length} class track(s), ${converted.breakthroughs.length} breakthrough(s), ` +
            `${converted.inventory.length} inventory item(s)` +
            (converted.audit.warnings.length > 0 ? ` (${converted.audit.warnings.length} audit note(s))` : ''),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// PROGRESSIVE CHARACTER CREATION (Ground truth: clio.angelssword.com/characterbuilder)
// ═══════════════════════════════════════════════════════════════════════════

const LyrianCreationStepSchema = z.enum(LYRIAN_CREATION_STEPS);
const CreationInterludeActionSchema = z.enum(['job', 'train', 'other']);

const CreationStartSchema = z.object({
    action: z.literal('creation_start'),
    workingName: z.string().optional()
        .describe('Optional working name/label for the draft (final character name is set/confirmed at Step 7 Review)'),
    ownerDiscordId: z.string().nullable().optional()
        .describe('Optional Discord user ID of the player creating this character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Optional Discord display name of the player creating this character'),
});

const CreationClassPlanEntrySchema = z.object({
    class: z.string().min(1).describe('Class slug or name (e.g. "fighter", "rogue", "ranger")'),
    level: z.number().int().min(0).max(7).describe('Target internal level 0-7 (0 = Key Abilities only, 2 = +5 skills, 4 = +1 Heart Sub Stat, 6 = +1 Soul Main Stat, 7 = Mastered)'),
});

const PlannerRaceSpecSchema = z.object({
    primaryRace: z.string().optional(),
    ancestry: z.string().optional(),
    subrace: z.string().optional(),
    hybridType: z.enum(['faerie-chimera', 'human-chimera']).optional(),
    demonHouse: z.string().optional(),
    demonHouse2: z.string().optional(),
    label: z.string().optional(),
});

const PlannerConstraintsSchema = z.object({
    preferDepth: z.enum(['specialist', 'balanced', 'splash', 'any']).optional(),
    mustIncludeClasses: z.array(z.string()).optional(),
    excludeClasses: z.array(z.string()).optional(),
    mustIncludeKeywords: z.array(z.string()).optional(),
    excludeRaces: z.array(z.string()).optional(),
    requireReaction: z.boolean().optional(),
    spareIpFor: z.enum(['job', 'train', 'any']).optional(),
    includeBreakthroughPlan: z.boolean().optional(),
    includeDerivedStatsPreview: z.boolean().optional(),
    includeEquipmentPreview: z.boolean().optional(),
    includeSkillsPlan: z.boolean().optional(),
    includeChoicesPlan: z.boolean().optional(),
    maxCandidates: z.number().int().min(1).max(6).optional(),
});

const PlannerBuildComparisonEntrySchema = z.object({
    label: z.string().optional(),
    classes: z.array(CreationClassPlanEntrySchema).min(1).max(6),
});

const CreationStatusSchema = z.object({
    action: z.literal('creation_status'),
    draftId: z.string().optional()
        .describe('Draft ID to inspect (omit to list all active character creation drafts)'),
    query: z.string().optional()
        .describe('Optional search filter for the CURRENT step options (e.g. search breakthroughs, classes, or items)'),
    filterCategory: z.string().optional()
        .describe('Optional category filter for the CURRENT step (classes: "1"/"2"/"3"; equipment: "Equipment", "Adventuring Essentials", "Alchemy", "Artifice", "Crafting", "Mount", "Talisman")'),
    limit: z.number().int().min(1).max(60).optional()
        .describe('Max options to return when browsing the current step (default 25, max 60)'),
    targetClass: z.string().optional()
        .describe('READ-ONLY build planner: analyze ANY Tier 1/2/3 class (e.g. "chronomancer", "guardian") — shows reachability, exact prerequisites, Spirit Core, resolved abilities, and a BFS multi-stage campaign roadmap'),
    planClasses: z.array(CreationClassPlanEntrySchema).max(6).optional()
        .describe('READ-ONLY build planner: simulate a custom multi-class / Tier-1 splash split (e.g. [{class:"fighter",level:2},{class:"rogue",level:2},{class:"ranger",level:3}]) — computes exact net EXP after duplicate refunds & free grants, IP used/left, Spirit Core, bonus skill points, Heart/Soul picks, unlocked abilities, action economy, proficiency overlaps, and Step 4 apply calls (pass detail:"full" for full stats/BT/choices/skills/gear preview)'),
    buildGoal: z.string().optional()
        .describe('READ-ONLY build planner: ability-first theme/concept discovery (reverse-bubbles abilities, keywords, flags, classes, breakthroughs, races, T1 split ideas, T2/T3 paths, and whyMatched evidence) for ANY concept (e.g. "intimidating grappling cook", "reaction lightning duelist", "tank")'),
    generateBuilds: z.boolean().optional()
        .describe('READ-ONLY planner v2: when used with buildGoal, generates diverse legal candidate builds across 6 templates (+ Free-Grant Boosted) with action economy, proficiencies, stats/derived preview, BT bundle, choices, skills/expertises, and Burden-aware gear loadout'),
    compareBuilds: z.array(PlannerBuildComparisonEntrySchema).max(4).optional()
        .describe('READ-ONLY planner v2: compare 2-4 custom builds side-by-side (EXP, IP, Spirit Core, skills, abilities, action economy, warnings, overlaps)'),
    compareRaces: z.array(PlannerRaceSpecSchema).max(4).optional()
        .describe('READ-ONLY planner v2: compare 2-4 races/subraces/hybrids/Demon houses side-by-side on the same planClasses build'),
    recommendRaces: z.boolean().optional()
        .describe('READ-ONLY planner v2: score and rank races, ancestries, Demon houses, and hybrids for the buildGoal and/or planClasses'),
    style: z.enum(['thematic', 'balanced', 'optimized']).optional()
        .describe('READ-ONLY planner v2: candidate ranking bias (default "balanced")'),
    detail: z.enum(['summary', 'full']).optional()
        .describe('READ-ONLY planner v2: "summary" (default compact) or "full" (attaches stats/BT/choices/skills/gear plans to every candidate and planClasses)'),
    constraints: PlannerConstraintsSchema.optional()
        .describe('READ-ONLY planner v2: optional build constraints and sub-plan toggles'),
    inspectClass: z.string().optional()
        .describe('READ-ONLY inspector: full resolved Key Abilities, 7-step ladder (ability names, costs, descriptions, Heart/Soul picks), cost to master, and Tier 2 unlocks for a class'),
    inspectBreakthrough: z.string().optional()
        .describe('READ-ONLY inspector: full description, cost, eligibility, and linked ability for a breakthrough'),
    primaryRace: z.string().optional()
        .describe('READ-ONLY planner override: simulate a primary race (human | demon | chimera | fae | youkai) without mutating the draft (auto-inferred if ancestry/subrace is provided)'),
    ancestry: z.string().optional()
        .describe('READ-ONLY planner override: simulate a subrace/ancestry (e.g. "selkie", "pigfolk", "sheepfolk", "raijin") or Demon Clan without mutating the draft — applies free class grants & unlock discounts'),
    subrace: z.string().optional()
        .describe('Alias of ancestry for read-only planner simulation'),
    hybridType: z.enum(['faerie-chimera', 'human-chimera']).optional()
        .describe('READ-ONLY planner override: simulate a hybrid race (auto-locks 200-EXP BT; human-chimera forfeits +100 Human bonus EXP)'),
    demonHouse: z.string().optional()
        .describe('READ-ONLY planner override: simulate a Demon House (wi | lir | d | ar | lu | ni | un | vi) — applies free house class grants'),
    demonHouse2: z.string().optional()
        .describe('READ-ONLY planner override: simulate a 2nd Demon House (auto-locks 100-EXP Mixed House BT)'),
});

const CreationStepSchema = z.object({
    action: z.literal('creation_step'),
    draftId: z.string().describe('Active creation draft ID returned by creation_start'),
    step: LyrianCreationStepSchema
        .describe('MUST match the draft\'s currentStep — prevents skipping ahead. Order: race -> race_detail -> main_stats -> sub_stats -> derived_review -> breakthroughs -> classes -> skills -> equipment -> review'),
    playerChoice: z.string().min(2)
        .describe('REQUIRED: Brief quote or summary of what the player explicitly chose in their message for THIS step. NEVER fabricate or guess this — if the player has not answered this step yet, STOP calling tools and ask them first.'),
    confirmStep: z.boolean().optional()
        .describe('Set true on multi-choice steps (breakthroughs, classes, skills, equipment) or derived_review ONLY after the player confirms they are ready to advance to the next step'),
    confirmStats: z.boolean().optional()
        .describe('Step 2c (derived_review): set true after showing the player their Effective & Derived Stats and receiving their confirmation'),
    // Step 1a: race
    primaryRace: z.string().optional()
        .describe('Step 1a (race): human | demon | chimera | fae | youkai'),
    hybridType: z.enum(['faerie-chimera', 'human-chimera']).optional()
        .describe('Step 1a (race): Optional hybrid race — faerie-chimera (auto-locks 200-EXP BT) or human-chimera (auto-locks 200-EXP BT; keeps Human +1 Main/+1 Sub & weapon prof, forfeits +100 Bonus EXP)'),
    // Step 1b: race_detail
    ancestry: z.string().optional()
        .describe('Step 1b (race_detail): Ancestry slug/name for Chimera/Fae/Youkai (or opposite pool for hybrids), or optional Demon Clan (Saboteurs / Aerial Mages / Magical Artillery)'),
    subrace: z.string().optional()
        .describe('Step 1b (race_detail): Alias of ancestry'),
    demonHouse: z.string().optional()
        .describe('Step 1b (race_detail, Demon): Demon House (wi, lir, d, ar, lu, ni, un, vi, or none)'),
    demonHouse2: z.string().optional()
        .describe('Step 1b (race_detail, Demon): Optional 2nd distinct Demon House — auto-locks Mixed House (100 EXP in Step 3) and grants BOTH house abilities (and free class grants)'),
    demonClanPerk: z.enum(['weapon', 'skills']).optional()
        .describe('Step 1b (race_detail, Demon): Mutually exclusive Demon Clan perk — "weapon" (1 common weapon group via raceWeaponProf) OR "skills" (+5 skill points in Step 5)'),
    raceWeaponProf: z.string().optional()
        .describe('Step 1b (race_detail, Human / Human-Chimera / Demon with demonClanPerk="weapon"): Common weapon group proficiency'),
    raceLanguageChoice: z.string().optional()
        .describe('Step 1b (race_detail, Human / Human-Chimera): Bonus language of choice in addition to Common'),
    humanMainStat: z.string().optional()
        .describe('Step 1b (race_detail, Human): ONE Main Stat to gain +1 (power | focus | agility | toughness)'),
    humanSubStat: z.string().optional()
        .describe('Step 1b (race_detail, Human): ONE Sub Stat to gain +1 (fitness | cunning | reason | awareness | presence)'),
    humanStatBonuses: z.array(z.string()).optional()
        .describe('Step 1b (race_detail, Human): Alternative pair [mainStat, subStat] — strictly 1 main + 1 sub'),
    elementalMastery: z.string().optional()
        .describe('Step 1b (race_detail, Ryujin): Starting Elemental Mastery (fire, water, frost/ice, wind, lightning, or earth; dark/holy if Celestial Dragon owned)'),
    // Step 2a & 2b: stats
    mainStats: LyrianMainStatsSchema.optional()
        .describe('Step 2a (main_stats): Base Main Stat assignment from [5, 4, 4, 3]'),
    subStats: LyrianSubStatsSchema.optional()
        .describe('Step 2b (sub_stats): Base Sub Stat assignment from [5, 4, 3, 2, 1]'),
    // Step 3 (free 300 pool) & Step 4 (real Class EXP, 0 IP, +Spirit Core): breakthroughs
    addBreakthrough: z.string().optional()
        .describe('Step 3 (breakthroughs — 300 free pool, +0 SC) OR Step 4 (classes — real starting EXP, 0 IP, +1 SC per EXP): Breakthrough slug or name to add'),
    removeBreakthrough: z.string().optional()
        .describe('Step 3 (breakthroughs) OR Step 4 (classes): Breakthrough slug or name to remove from that step'),
    btChoice: z.string().optional()
        .describe('Step 3/4 (breakthroughs): Required choice for Skill Training, Weapon Training, Speciality Weapon Training, Language Training, Elemental Affinity, Divine\'s Chosen, or optional element for Celestial Dragon (Ryujin)'),
    btMainStat: z.string().optional()
        .describe('Step 3/4 (breakthroughs): Main stat (+1) for Primary Stat Training or Universal Training (power | focus | agility | toughness)'),
    btSubStat: z.string().optional()
        .describe('Step 3/4 (breakthroughs): Sub stat (+1) for Secondary Stat Training or Universal Training (fitness | cunning | reason | awareness | presence)'),
    // Step 4: classes
    unlockClass: z.string().optional()
        .describe('Step 4 (classes): Class slug or name to unlock (1 IP + tier x 100 EXP)'),
    advanceClass: z.string().optional()
        .describe('Step 4 (classes): Owned class slug or name to advance along internal levels 1-7 (100 EXP per step)'),
    removeClass: z.string().optional()
        .describe('Step 4 (classes): Class slug or name to remove from the draft'),
    targetLevel: z.number().int().min(0).max(7).optional()
        .describe('Step 4 (classes): Target internal class level 0-7 (0 = unlock only, 7 = Mastered)'),
    heartChoice: z.string().optional()
        .describe('Step 4 (classes): Step 4 Heart sub-stat pick (+1) when advancing a class to level >= 4'),
    soulChoice: z.string().optional()
        .describe('Step 4 (classes): Step 6 Soul main-stat pick (+1) when advancing a class to level >= 6'),
    skillChoice: z.any().optional()
        .describe('Step 4 (classes): Optional Step 2 note (Step 2 +5 skill points are pooled into Step 5 Skills)'),
    proficiencyPicks: z.array(z.string()).optional()
        .describe('Step 4 (classes): Weapon/armor proficiency picks granted by a class Key Ability (e.g. Fighter 5 common weapons, Rogue 1 weapon, Ranger 1 ranged + 1 melee)'),
    heartProfPick: z.string().optional()
        .describe('Step 4 (classes): Armorsmith Step 4 Heart proficiency pick (Heavy Armor or Greatshields)'),
    elementalPicks: z.array(z.string()).optional()
        .describe('Step 4 (classes): Sorcerer Mastered (level 7) additional Elemental Mastery pick'),
    interludeAction: CreationInterludeActionSchema.optional()
        .describe('Step 4 (classes): Spend 1 unused IP on a creation Interlude Action (job = +300 Clim, train = +25 EXP, other = GM decides)'),
    removeInterludeAction: CreationInterludeActionSchema.optional()
        .describe('Step 4 (classes): Remove a previously added creation Interlude Action'),
    overrideRequirements: z.boolean().optional()
        .describe('Step 4 (classes): GM override to waive class prerequisites'),
    // Step 5: skills
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Step 5 (skills): Main skill points by skill id (merged onto draft; 0 removes)'),
    expertises: z.array(LyrianExpertiseSchema).optional()
        .describe('Step 5 (skills): Expertise list ({ skill, topic, points }; 1 skill point = 2 expertise points)'),
    clearSkills: z.boolean().optional()
        .describe('Step 5 (skills): Reset all draft skill & expertise allocations to 0'),
    // Step 6: equipment (add / remove / move between storage zones / equip / clear)
    addItem: z.string().optional()
        .describe('Step 6 (equipment): Lyrian catalog item slug or name to purchase with starting Clim'),
    removeItem: z.string().optional()
        .describe('Step 6 (equipment): Item slug or name to remove from the starting equipment cart (partial via quantity, or full if omitted; refunds Clim)'),
    moveItem: z.string().optional()
        .describe('Step 6 (equipment): Item slug or name already in the cart to move between storage zones (combat | pack | mount | airship) and/or toggle equipped'),
    storageZone: LyrianStorageZoneSchema.optional()
        .describe('Step 6 (equipment): Storage zone for addItem or moveItem — "combat" (counts toward Combat Burden), "pack" (Backpack, 0 Combat Burden, 4 AP to retrieve), "mount" (Saddlebags/Cart, 0 Combat Burden), or "airship" (0 Combat Burden)'),
    modId: z.string().optional()
        .describe('Step 6 (equipment): Optional material/mod ID to customize a weapon, armor, shield, or artifice item on addItem or moveItem (e.g. "silver", "mycelite", "tamahagane", "direhide", "mithril-artifice-parts"; pass "none" on moveItem to remove a mod)'),
    clearEquipment: z.boolean().optional()
        .describe('Step 6 (equipment): Clear all items from the equipment cart and refund 100% of spent Clim'),
    quantity: z.number().int().min(1).optional()
        .describe('Step 6 (equipment): Quantity to add or remove (default 1 for addItem; full stack for removeItem)'),
    equipped: z.boolean().optional()
        .describe('Step 6 (equipment): Whether a combat-zone item is equipped/worn (armor/shields immediately update Guard/Evasion/Init in Derived Stats; items stored in pack/mount/airship cannot be equipped)'),
    // Step 7: review
    name: z.string().min(1).optional()
        .describe('Step 7 (review): Character\'s final name'),
    background: z.string().optional()
        .describe('Step 7 (review): Optional character background / bio'),
    alignment: z.string().optional()
        .describe('Step 7 (review): Optional alignment'),
    gender: z.string().optional()
        .describe('Step 7 (review): Optional gender / pronouns'),
    ownerDiscordId: z.string().nullable().optional()
        .describe('Step 7 (review): Discord user ID of the owning player'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Step 7 (review): Discord display name of the owning player'),
    tokenImageUrl: z.string().nullable().optional()
        .describe('Step 7 (review): Optional portrait/token image URL'),
    tokenColor: z.string().nullable().optional()
        .describe('Step 7 (review): Optional token color (#RRGGBB)'),
    tokenLabel: z.string().nullable().optional()
        .describe('Step 7 (review): Optional short token label (1-4 chars)'),
    // Read-only browse helpers for the returned next-step options
    query: z.string().optional(),
    filterCategory: z.string().optional(),
    limit: z.number().int().min(1).max(60).optional(),
});

const CreationBackSchema = z.object({
    action: z.literal('creation_back'),
    draftId: z.string().describe('Active creation draft ID'),
    targetStep: LyrianCreationStepSchema.optional()
        .describe('Optional earlier step to jump back to (defaults to the immediately previous step)'),
    reason: z.string().optional()
        .describe('Brief note on why the player is going back'),
});

const CreationCommitSchema = z.object({
    action: z.literal('creation_commit'),
    draftId: z.string().describe('Active creation draft ID (must be on Step 7 "review")'),
    playerConfirmedSheet: z.literal(true)
        .describe('MUST be true — set ONLY after showing the complete Step 7 review sheet to the player and receiving their explicit confirmation to finalize'),
    name: z.string().min(1).optional()
        .describe('Optional final character name if not already set on Step 7 review'),
    background: z.string().optional(),
    alignment: z.string().optional(),
    gender: z.string().optional(),
    ownerDiscordId: z.string().nullable().optional(),
    ownerDiscordName: z.string().nullable().optional(),
});

const CreationCancelSchema = z.object({
    action: z.literal('creation_cancel'),
    draftId: z.string().describe('Active creation draft ID to cancel'),
});

async function handleCreationStart(args: z.infer<typeof CreationStartSchema>): Promise<object> {
    const { db } = ensureDb();
    return new LyrianCharacterCreationService(db).start({
        workingName: args.workingName,
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
    });
}

async function handleCreationStatus(args: z.infer<typeof CreationStatusSchema>): Promise<object> {
    const { db } = ensureDb();
    return new LyrianCharacterCreationService(db).status({
        draftId: args.draftId,
        query: args.query,
        category: args.filterCategory,
        limit: args.limit,
        targetClass: args.targetClass,
        planClasses: args.planClasses,
        buildGoal: args.buildGoal,
        generateBuilds: args.generateBuilds,
        compareBuilds: args.compareBuilds,
        compareRaces: args.compareRaces,
        recommendRaces: args.recommendRaces,
        style: args.style,
        detail: args.detail,
        constraints: args.constraints,
        inspectClass: args.inspectClass,
        inspectBreakthrough: args.inspectBreakthrough,
        primaryRace: args.primaryRace,
        ancestry: args.ancestry,
        subrace: args.subrace,
        hybridType: args.hybridType,
        demonHouse: args.demonHouse,
        demonHouse2: args.demonHouse2,
    });
}

async function handleCreationStep(args: z.infer<typeof CreationStepSchema>): Promise<object> {
    const { db } = ensureDb();
    return new LyrianCharacterCreationService(db).submitStep({
        draftId: args.draftId,
        step: args.step,
        playerChoice: args.playerChoice,
        confirmStep: args.confirmStep,
        confirmStats: args.confirmStats,
        primaryRace: args.primaryRace,
        hybridType: args.hybridType,
        ancestry: args.ancestry,
        subrace: args.subrace,
        demonHouse: args.demonHouse,
        demonHouse2: args.demonHouse2,
        demonClanPerk: args.demonClanPerk,
        raceWeaponProf: args.raceWeaponProf,
        raceLanguageChoice: args.raceLanguageChoice,
        humanMainStat: args.humanMainStat,
        humanSubStat: args.humanSubStat,
        humanStatBonuses: args.humanStatBonuses,
        elementalMastery: args.elementalMastery,
        mainStats: args.mainStats,
        subStats: args.subStats,
        addBreakthrough: args.addBreakthrough,
        removeBreakthrough: args.removeBreakthrough,
        btChoice: args.btChoice,
        btMainStat: args.btMainStat,
        btSubStat: args.btSubStat,
        unlockClass: args.unlockClass,
        advanceClass: args.advanceClass,
        removeClass: args.removeClass,
        targetLevel: args.targetLevel,
        heartChoice: args.heartChoice,
        soulChoice: args.soulChoice,
        skillChoice: args.skillChoice,
        proficiencyPicks: args.proficiencyPicks,
        heartProfPick: args.heartProfPick,
        elementalPicks: args.elementalPicks,
        interludeAction: args.interludeAction,
        removeInterludeAction: args.removeInterludeAction,
        overrideRequirements: args.overrideRequirements,
        skills: args.skills,
        expertises: args.expertises,
        clearSkills: args.clearSkills,
        addItem: args.addItem,
        removeItem: args.removeItem,
        moveItem: args.moveItem,
        storageZone: args.storageZone,
        modId: args.modId,
        clearEquipment: args.clearEquipment,
        quantity: args.quantity,
        equipped: args.equipped,
        name: args.name,
        background: args.background,
        alignment: args.alignment,
        gender: args.gender,
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
        tokenImageUrl: args.tokenImageUrl,
        tokenColor: args.tokenColor,
        tokenLabel: args.tokenLabel,
        query: args.query,
        category: args.filterCategory,
        limit: args.limit,
    });
}

async function handleCreationBack(args: z.infer<typeof CreationBackSchema>): Promise<object> {
    const { db } = ensureDb();
    return new LyrianCharacterCreationService(db).goBack({
        draftId: args.draftId,
        targetStep: args.targetStep,
        reason: args.reason,
    });
}

async function handleCreationCommit(args: z.infer<typeof CreationCommitSchema>): Promise<object> {
    const { db } = ensureDb();
    const committed = new LyrianCharacterCreationService(db).commit({
        draftId: args.draftId,
        playerConfirmedSheet: args.playerConfirmedSheet,
        name: args.name,
        background: args.background,
        alignment: args.alignment,
        gender: args.gender,
        ownerDiscordId: args.ownerDiscordId,
        ownerDiscordName: args.ownerDiscordName,
    });
    const { discordSheet, derivedStats } = buildCharacterDiscordSheet(db, committed.character, {
        view: DISCORD_SHEET_DEFAULT_VIEW,
    });
    return {
        ...committed,
        derivedStats,
        discordSheet,
    };
}

async function handleCreationCancel(args: z.infer<typeof CreationCancelSchema>): Promise<object> {
    const { db } = ensureDb();
    return new LyrianCharacterCreationService(db).cancel(args.draftId);
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION ROUTER
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CharacterAction, ActionDefinition> = {
    create: {
        schema: CreateSchema,
        handler: handleCreate,
        aliases: ['new', 'add', 'spawn'],
        description: 'Create a new character'
    },
    get: {
        schema: GetSchema,
        handler: handleGet,
        aliases: ['fetch', 'find', 'retrieve'],
        description: 'Get character by ID (compact silent/internal lookup — for showing a sheet in Discord use discord_sheet)'
    },
    update: {
        schema: UpdateSchema,
        handler: handleUpdate,
        aliases: ['modify', 'edit', 'set'],
        description: 'Update character properties'
    },
    set_token: {
        schema: SetTokenSchema,
        handler: handleSetToken,
        aliases: ['update_token', 'token_set'],
        description: 'Set/edit the BM-A4 token visual fields (tokenImageUrl/tokenColor/tokenLabel) on a character AND sync them onto any matching active encounter token (CombatManager engine state + encounter row via saveState). Pass null to clear a single field. Aliases: update_token, token_set.'
    },
    clear_token: {
        schema: ClearTokenSchema,
        handler: handleClearToken,
        aliases: ['delete_token', 'remove_token'],
        description: 'Clear the token visual fields on a character (all three by default, or specific fields via `fields`) AND the matching active encounter tokens. Aliases: delete_token, remove_token.'
    },
    list: {
        schema: ListSchema,
        handler: handleList,
        aliases: ['all', 'query', 'search'],
        description: 'List all characters'
    },
    delete: {
        schema: DeleteSchema,
        handler: handleDelete,
        aliases: ['remove', 'destroy'],
        description: 'Delete a character'
    },
    add_xp: {
        schema: AddXpSchema,
        handler: handleAddXp,
        aliases: ['xp', 'award_xp', 'grant_xp'],
        description: 'Add XP to a character'
    },
    get_progression: {
        schema: GetProgressionSchema,
        handler: handleGetProgression,
        aliases: ['progression', 'xp_table', 'level_info'],
        description: 'Get XP requirements for a legacy 5e level (Lyrian characters have no character level — they use EXP/Spirit Core + per-class tier/internal levels)'
    },
    level_up: {
        schema: LevelUpSchema,
        handler: handleLevelUp,
        aliases: ['levelup', 'advance'],
        description: 'Level up a character (legacy 5e XP table; Lyrian characters have no level — EXP/Spirit Core + class tracks instead)'
    },
    options: {
        schema: OptionsSchema,
        handler: handleOptions,
        aliases: ['creation_options', 'catalog'],
        description: 'Read Lyrian v0.13.3 character-creation options: primary races, ancestries, tier-1 classes, breakthroughs, keywords, weapon groups, armor types'
    },
    unlock_class: {
        schema: UnlockClassSchema,
        handler: handleUnlockClass,
        aliases: ['unlock'],
        description: 'Unlock a Lyrian class at an interlude (1 IP + tier x 100 EXP; mentored: 1 EP). The class track starts at internal level 0; the class ladder has internal levels 1–7 to Mastered'
    },
    unlock_class_ability: {
        schema: UnlockClassAbilitySchema,
        handler: handleUnlockClassAbility,
        aliases: ['unlock_ability', 'class_ability'],
        description: 'Learn the next internal class level (ordered ladder step 1–7) of an owned class: 100 EXP, 0 IP, rest/interlude only. Level 7 is the Ultimate Ability (rulebook: Secret Art) and masters the class'
    },
    buy_breakthrough: {
        schema: BuyBreakthroughSchema,
        handler: handleBuyBreakthrough,
        aliases: ['breakthrough'],
        description: 'Buy a breakthrough (EXP purchase, 0 IP; useCreationPool: true spends the 300 EXP creation pool; repeatables stack ranks)'
    },
    finalize_creation: {
        schema: FinalizeCreationSchema,
        handler: handleFinalizeCreation,
        aliases: ['finalize'],
        description: 'Finalize character creation: leftover creation breakthrough EXP is removed'
    },
    complete_skybound_trial: {
        schema: CompleteSkyboundTrialSchema,
        handler: handleCompleteSkyboundTrial,
        aliases: ['skybound_trial', 'skybound'],
        description: 'Complete the Skybound Trial: helpers above 10000 SC are prohibited; stored EXP is released into EXP and the 9999 spend cap + skill caps are removed'
    },
    allocate_skills: {
        schema: AllocateSkillsSchema,
        handler: handleAllocateSkills,
        aliases: ['allocate', 'skill_points', 'allocate_skill_points'],
        description: 'Allocate skill points and/or expertise points (1 skill pt = 2 expertise pts; P3.4 caps at Spirit Core/Skybound + P3.3 artisan domains validated on the resulting totals)'
    },
    grant_elemental_mastery: {
        schema: GrantElementalMasterySchema,
        handler: handleGrantElementalMastery,
        aliases: ['elemental_mastery', 'grant_mastery', 'mastery'],
        description: 'Grant Elemental Mastery (fire|water|earth|wind|lightning|frost|arcane|holy|dark): channeling weapons + minor elemental effects; idempotent'
    },
    evaluate_astra_exposure: {
        schema: EvaluateAstraExposureSchema,
        handler: handleEvaluateAstraExposure,
        aliases: ['astra_exposure', 'apply_astra_corruption'],
        description: 'Evaluate Astra Corruption exposure for an area astra level (resistance = Spirit Core / 500); apply (default) persists the resolved stage, clear resets to 0'
    },
    discord_sheet: {
        schema: DiscordSheetSchema,
        handler: handleDiscordSheet,
        aliases: ['discord', 'sheet'],
        description: 'Build the Discord character-sheet payload (embeds + components + structured data) for any tab, read-only — the display path for "show my sheet in Discord" requests, not get'
    },
    wizard_options: {
        schema: WizardOptionsSchema,
        handler: handleWizardOptions,
        aliases: ['creation_wizard_options', 'char_wizard_options'],
        description: 'Read the compact ZERO-description Discord creation-wizard options catalog: races, sub-races (Demon carries the 3 canon clans), canon stat arrays + wizard stat codes, the 21 main skills grouped by sub stat, the 28 Tier-1 classes with unlock costs + parsed Heart/Soul step picks, starting budget. READ-ONLY'
    },
    discord_wizard: {
        schema: DiscordWizardSchema,
        handler: handleDiscordWizard,
        aliases: ['create_wizard', 'char_wizard', 'new_character_wizard'],
        description: 'Open the interactive Discord character creation wizard: the CHARACTER_WIZARD_JSON payload (version 1 + the options catalog + ownerDiscordId/ownerDiscordName/initialName passthrough) for the bot wizard UI. READ-ONLY'
    },
    wizard_submit: {
        schema: WizardSubmitSchema,
        handler: handleWizardSubmit,
        aliases: ['submit_wizard', 'create_from_wizard'],
        description: 'Run the finished creation wizard in ONE all-or-nothing unit of work: Lyrian creation (primaryRace + subrace/ancestry + stat arrays + skills) then every classes entry (unlock + ladder steps to internal level 0-7) — returns the live 9-tab CHARACTER_SHEET_JSON sheet payload (discordSheet, characterId, character, derivedStats, classesApplied, message); any failure rolls back to zero rows'
    },
    export_character: {
        schema: ExportCharacterSchema,
        handler: handleExportCharacter,
        aliases: ['export', 'backup'],
        description: 'Export the character as a versioned, JSON-serializable portable snapshot (persisted row + class tracks + breakthroughs + inventory with item definitions) — carry it across campaign databases'
    },
    import_character: {
        schema: ImportCharacterSchema,
        handler: handleImportCharacter,
        aliases: ['import', 'restore'],
        description: 'Import a portable character snapshot (export_character output) into the current database: recreates missing item templates (by id, then exact name), restores class tracks verbatim, replays breakthrough ranks; conflictPolicy new_id (default) or error, newName override'
    },
    export_aschar: {
        schema: ExportAscharSchema,
        handler: handleExportAschar,
        aliases: ['export_clio', 'export_website_character', 'aschar_export'],
        description: 'Export a character as an official clio.angelssword.com .aschar.json envelope (importable straight into vault.html / sheet.html Battle Mode)'
    },
    import_aschar: {
        schema: ImportAscharSchema,
        handler: handleImportAschar,
        aliases: ['import_clio', 'import_website_character', 'aschar_import'],
        description: 'Import an official clio.angelssword.com .aschar.json file (raw JSON string, envelope, or bare vault character) into the active campaign DB with audit warnings and live Discord V1 + Components V2 sheets'
    },
    creation_start: {
        schema: CreationStartSchema,
        handler: handleCreationStart,
        aliases: ['start_creation', 'begin_creation', 'new_character_draft'],
        description: 'Start a progressive step-by-step Lyrian Chronicles v0.13.3 character creation draft at Step 1a (Primary Race). PREFERRED path for player character creation — enforces one step at a time and explains every rule clearly so you never rush ahead or auto-fill a character.'
    },
    creation_status: {
        schema: CreationStatusSchema,
        handler: handleCreationStatus,
        aliases: ['get_creation_draft', 'creation_draft', 'list_creation_drafts'],
        description: 'Inspect an active character creation draft (with step guide, live budgets & Spirit Core breakdown, current-step browsing via query/filterCategory/limit, AND read-only build planner/inspector via targetClass, planClasses, buildGoal, inspectClass, inspectBreakthrough), or list all active drafts when draftId is omitted. READ-ONLY.'
    },
    creation_step: {
        schema: CreationStepSchema,
        handler: handleCreationStep,
        aliases: ['submit_creation_step', 'advance_creation'],
        description: 'Submit the player\'s explicit decision for ONLY the draft\'s currentStep (requires step === currentStep and playerChoice; rejects cross-step payloads). Multi-choice steps (breakthroughs, classes, skills, equipment) stay open until confirmStep: true.'
    },
    creation_back: {
        schema: CreationBackSchema,
        handler: handleCreationBack,
        aliases: ['back_creation', 'previous_creation_step'],
        description: 'Go back one step (or jump to an earlier targetStep) in an active character creation draft while preserving valid selections.'
    },
    creation_commit: {
        schema: CreationCommitSchema,
        handler: handleCreationCommit,
        aliases: ['commit_creation', 'finish_creation', 'complete_creation'],
        description: 'Finalize a Step 7 ("review") creation draft into a persisted Lyrian Character in ONE atomic transaction (replays breakthroughs, classes, skills, equipment, Clim, and returns the live sheet). Requires playerConfirmedSheet: true.'
    },
    creation_cancel: {
        schema: CreationCancelSchema,
        handler: handleCreationCancel,
        aliases: ['cancel_creation', 'abandon_creation'],
        description: 'Cancel/abandon an active character creation draft.'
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

export const CharacterManageTool = {
    name: 'character_manage',
    description: `Manage characters and progression.

📋 SHOWING A SHEET IN DISCORD: When a player asks to show, display, or pull up a character sheet in Discord, ALWAYS call action: 'discord_sheet' (aliases: sheet, discord) — do NOT call action: 'get' and hand-format stats as prose. discord_sheet returns both the legacy 9-tab embeds payload (\`discordSheet\`) AND the native Discord Components V2 5-tab sheet (\`discordSheetV2\`, matching https://clio.angelssword.com/characterbuilder/sheet.html with portrait thumbnail, breakthroughs, proficiencies, expertises, elemental DR, and an Export \`.aschar.json\` button); 'get' stays the compact silent/internal-DM lookup.

🌐 CLIO WEBSITE \`.aschar.json\` IMPORT / EXPORT (ALTERNATE CREATION PATH):
- Always let new players know they have the option to build their character on the official website at https://clio.angelssword.com/characterbuilder/index.html (which also lets them keep the sheet open in their browser to use **⚔ Battle** mode for abilities!).
- **How players find the export button:** If anyone has trouble finding where to export, tell them to open **My Characters** (\`vault.html\`), **hover over their character card**, and click the **save icon** to download the \`.aschar.json\` file, then upload/drop that file right into chat.
- Once they share the \`.aschar.json\` file, call \`import_aschar\` (aliases: \`import_clio\`, \`import_website_character\`) with \`aschar\` + optional \`ownerDiscordId\`/\`ownerDiscordName\`. It imports the character atomically, reports any override/homebrew audit notes, and returns live \`discordSheet\` + \`discordSheetV2\`.
- Any character created in Discord can be exported back to the website via \`export_aschar\` (aliases: \`export_clio\`, \`export_website_character\`) — or via the **📥 Export .aschar.json** button on their Discord sheet — so they can import it into \`vault.html\` and open **⚔ Battle** mode in their browser too.

🧭 GM ONBOARDING & PROGRESSIVE PLAYER CHARACTER CREATION (PREFERRED FOR ALL NEW PCs):
When a player wants to create a character (or session_manage flags needsCharacterCreation), DO NOT rush ahead or call action: 'create' directly to dump a finished character!
Use the **Progressive Lyrian Chronicles v0.13.3 Character Builder** (ground truth: https://clio.angelssword.com/characterbuilder/index.html):
1. Call \`creation_start\` — opens a persisted draft at Step 1a (Primary Race) and explains the full Lyrian Chronicles creation rules + Step 1a options.
2. Present ONLY the current step to the player, explain what it means in plain English, and **STOP YOUR TURN** to wait for the player's reply.
3. Call \`creation_step\` with \`draftId\`, \`step\` (must match \`currentStep\`), \`playerChoice\` (what the player explicitly chose), and ONLY the fields for that step. The engine enforces the exact 7-step order and rejects skipping ahead or cross-step fields:
   - Step 1a (\`race\`): Primary Race (Human, Demon, Chimera, Fae, Youkai)
   - Step 1b (\`race_detail\`): Human Bonus (+1 Main & +1 Sub) | Demon House/Clan | Ancestry (+ Ryujin element)
   - Step 2a (\`main_stats\`): Assign [5, 4, 4, 3] across Power, Focus, Agility, Toughness
   - Step 2b (\`sub_stats\`): Assign [5, 4, 3, 2, 1] across Fitness, Cunning, Reason, Awareness, Presence
   - Step 2c (\`derived_review\`): Review effective + derived stats & confirm (\`confirmStats: true\`)
   - Step 3 (\`breakthroughs\`): Spend 300 creation-only breakthrough EXP (+ Human +100 shared; free 300 pool NEVER adds to Spirit Core; unspent creation pool EXP is lost after Step 3). Browse with \`creation_status\`, add/remove freely, advance with \`confirmStep: true\`.
   - Step 4 (\`classes\`): Spend 1,000 real EXP (+ Human remainder, - Slow Starter) & 3 IP. **KEY BUILD MATH:** Mastering a Tier 1 class costs 800 EXP + 1 IP (100 unlock + 7×100 steps), leaving 200 EXP + 2 IP — enough to immediately **unlock a Tier 2 class** (200 EXP + 1 IP, getting its Key Abilities) with 1 spare IP for Job/Train! You can ALSO spend Step 4 real EXP on **extra Breakthroughs** (\`addBreakthrough\`, 0 IP, adds 1:1 to Spirit Core), OR mix 2–3 Tier 1 classes! Use \`creation_status\` with \`targetClass\`, \`buildGoal\`, \`inspectClass\`, or \`inspectBreakthrough\` (read-only) to help the player plan builds. Advance with \`confirmStep: true\`.
   - Step 5 (\`skills\`): Spend 10 starting skill points (+ any Class Step 2 grants); 1 skill pt = +1 main skill OR +2 expertise points. Advance with \`confirmStep: true\`.
   - Step 6 (\`equipment\`): Spend 3,000 Clim (+ Rich Parents +3,000, + Job +300) and organize gear across Lyrian storage zones (\`combat\` counts toward Burden Limit 10 [+2 Arachne, +1 Organized Inventory]; \`pack\` / \`mount\` / \`airship\` = 0 Combat Burden, 4 AP to retrieve). Supports \`addItem\`, \`removeItem\` (partial or full), \`moveItem\` + \`storageZone\`/\`equipped\`, and \`clearEquipment\`. Starter containers like \`Backpack\` (50 Clim, 0 Burden) or \`Adventurer's Kit\` (100 Clim, 1 Burden) unlock pack storage. Advance with \`confirmStep: true\`.
   - Step 7 (\`review\`): Set Name/background/details, show the COMPLETE sheet to the player, and wait for explicit approval.
4. Call \`creation_commit\` with \`playerConfirmedSheet: true\` ONLY after the player confirms the Step 7 Review sheet. (Use \`creation_back\` anytime the player wants to revisit an earlier step; \`creation_cancel\` to abandon.)
- Note: Direct \`create\` is for NPCs, GM quick-spawns, or pre-built imports — NOT for rushing a player's character creation.

🧙 DISCORD CREATION WIZARD (CW-A1): When a player wants to create a new character interactively in Discord, call action: 'discord_wizard' (aliases: create_wizard, char_wizard, new_character_wizard) — READ-ONLY; returns the CHARACTER_WIZARD_JSON payload (version 1 + the options catalog + ownerDiscordId/ownerDiscordName/initialName passthrough) for the bot's wizard UI.
- wizard_options (aliases: creation_wizard_options, char_wizard_options) — the same compact ZERO-description options catalog standalone: races, sub-races (Demon carries the 3 canon clans — Aerial Mages / Magical Artillery / Saboteurs), canon stat arrays + wizard stat codes, the 21 main skills grouped by sub stat, the 28 Tier-1 classes with unlock costs + their Heart/Soul step picks, starting budget.
- wizard_submit (aliases: submit_wizard, create_from_wizard) — run the finished wizard in ONE all-or-nothing unit of work: Lyrian creation (primaryRace + subrace/ancestry + stat arrays + humanStatBonuses + skills) then every classes entry (unlock_class + unlock_class_ability ladder steps to targetLevel 0-7; heartChoice/soulChoice/skillChoice per the wizard's step picks) — returns the live 9-tab sheet (CHARACTER_SHEET_JSON: discordSheet, characterId, character, derivedStats, classesApplied, message). Any failure rolls the whole thing back (zero partial rows).

👤 CHARACTER LIFECYCLE:
1. create - Define character with class/race/stats (legacy path; pass mainStats for Lyrian creation)
2. options - Read Lyrian v0.13.3 creation options: primary races, ancestries, tier-1 classes, breakthroughs, keywords, weapon groups, armor types
3. get/update - View or modify properties
4. add_xp/level_up - Advance character progression (Lyrian: EXP + Spirit Core cap at 9999; no character level — class tiers and internal levels are per-class)

⚔️ FOR COMBAT:
- Characters need HP, AP/RP, Evasion/Guard, and stats for combat participation
- Use combat_manage to add characters to encounters

🎨 TOKEN VISUALS (BM-A4):
- set_token - Set/edit the Discord token visual fields (tokenImageUrl/tokenColor/tokenLabel) on a character AND sync them onto any matching active encounter token (engine state + encounter row). Pass null to clear a single field. Aliases: update_token, token_set.
- clear_token - Clear the token visual fields (all three by default, or specific fields via \`fields\`) on the character AND the matching active encounter tokens. Aliases: delete_token, remove_token.

📦 EQUIPMENT NOTE:
- For items, create with item_manage first, then use inventory_manage

✨ ABILITIES / MANA:
- Lyrian casters have no spell slots or class lists — Mana powers True Abilities (combat_action use_ability / cast_spell); Talismans replace spell scrolls.

🧬 LYRIAN CREATION (v0.13.3 — 6 steps):
- Pass mainStats/subStats to run the Lyrian creation flow
  (phases tagged with the rulebook "Character Creation" step each implements):
  1. [RB step 1] primaryRace (human|demon|chimera|fae|youkai) + optional ancestry/subrace — catalog-validated;
     Demon clans (Aerial Mages / Magical Artillery / Saboteurs) are sub-races — the canonical slug persists
     and the sheet renders "Demon (Saboteurs)"; Human has no sub-race;
     racial stat bonuses & proficiencies apply automatically (Human: 2 picks via humanStatBonuses)
  2. [RB step 2] mainStats must match the canon array [5,4,4,3], subStats [5,4,3,2,1] (values in any order);
     allowCustomStats: true or unitTier != pc skips array enforcement (NPCs/bosses)
  3. [RB step 2, Derived Stats subsection] Derived stats (HP/Mana/AP/RP/Evasion/Guard/Potency/Initiative/Speed/...) are computed
     and returned as derivedStats
  4. [RB step 5] Optional skills/expertises: 10-point creation pool; expertise points cost 2x
     (1 skill point = 2 expertise points), validated against the P3.4 caps
  5. [RB steps 3/4/6] New PCs start with 300 breakthrough EXP, 1000 class EXP, 3 Interlude Points, 3000 Clim
     (override: creationBreakthroughExp/exp/interludePoints/clim)
  6. [engine close-out] The character is persisted (Unit-of-Work) and returned with its computed derived stats

📜 LYRIAN SHEET READ/WRITE (v0.13.3):
|- get/update return the Lyrian fields (mainStats, subStats, spiritCore, exp, mana, skills, expertises, injuries, clim, ...) plus derivedStats recomputed on read (Evasion/Guard/Potency, AP/RP, Speed, Astra Resistance)
|- update accepts every Lyrian field; race/ancestry pairings and skill caps are engine-validated; clim mirrors into currency.clim
|- Lyrian sheets render with pure Lyrian terminology (zero AC / STR-DEX-CON / spell slots / gold)

📬 DISCORD SHEET (read-only):
|- discord_sheet — build the Discord character-sheet payload for any tab.
|  This is the DISPLAY path for "show my sheet in Discord" requests —
|  'get' is the compact silent lookup, never the display path.
|- Lookup: characterId, or name (case-insensitive exact, then unique substring).
|  view: overview|combat|classes|skills|abilities|crafting|gear|injuries|bio
|  (default overview — combat auto-defaults when the character is in an
|  active encounter). The abilities/crafting tabs list the unlocked ability
|  set (key abilities + associated True Abilities, purchased ladder steps,
|  breakthrough-linked abilities, persisted knownSpells); crafting/gathering
|  session abilities route to the crafting tab.
|  showAllSkills: true reveals untrained (0-point) skills on the skills tab.
|  Returns a compact LLM-safe summary plus the structured discordSheet payload
|  (embeds, components, data mirror) the Discord service renders verbatim.
|  Never mutates the character.

|📦 PORTABLE EXPORT / IMPORT (v0.13.3):
|- export_character — snapshot the character (persisted row + class tracks +
|  breakthrough records + inventory links with their item definitions) as a
|  versioned, JSON-serializable PortableCharacterSnapshot v1 — carry the exact
|  same character (or back it up) across campaign databases / Discord servers.
|  Lookup: characterId, or name (case-insensitive exact, then unique substring).
|  Returns { success, version: 1, characterId, name, snapshot }.
|- import_character — restore a snapshot into the current database (one
|  all-or-nothing unit of work): recreates missing item templates (by id, then
|  by exact name) before linking inventory, restores class tracks verbatim,
|  replays breakthrough ranks. conflictPolicy: 'new_id' (default — mint a fresh
|  UUID on id collision so nothing is silently overwritten) | 'error' (fail).
|  newName overrides the name. AP/RP are derived (recomputed on read), not
|  carried. Returns { success, characterId, name, importedCounts }.

🎮 DISCORD PLAYER TRACKING (multi-player games):
|- create/update accept optional ownerDiscordId (Discord user ID snowflake) and
|  ownerDiscordName (display name/handle, e.g. "Canin" or "@canin") — the player
|  who owns/plays the character. Persisted on the character, shown as a Player
|  tag in the discord_sheet embed footer, and carried by export/import.

📜 LYRIAN CLASS UNLOCK (v0.13.3):
- TERMINOLOGY — Lyrian characters have NO overall character level (character
  power is EXP + Spirit Core = total EXP spent). Levels are PER CLASS: each
  class carries a tier (1–3; gates the unlock cost tier x 100 EXP + 1 IP) and
  internal class levels — the ordered 0–7 ladder, the rulebook's "7 levels of
  normal abilities" (RB L132). Never mix tier/internal levels with a
  character level; unlock_class/unlock_class_ability responses carry
  internalLevel + ladderLength for exactly this reason.
- unlock_class — Unlock a Lyrian class during an interlude: 1 Interlude Point + tier x 100 EXP
  (T1 100 / T2 200 / T3 300). Key abilities are learned immediately; duplicate/unusable/partial
  key abilities refund EXP (full/half per the rulebook). mentored: true pays 1 Errand Point instead.
  The class track starts at internal level 0 of the class's ladder (Mastered at 7).
- unlock_class_ability — Learn the next internal class level (ordered ladder step) of an owned
  class: 100 EXP, 0 Interlude Points, during an interlude or a rest (never mid-combat). Levels
  1/3/5 are True Abilities; level 7 is the Ultimate Ability — the engine/catalog term for the
  rulebook's Secret Art (audit N1: 76/188 step-7 abilities are literally named "Secret Art: …")
  — and the class becomes Mastered; levels 2/4/6 are passive picks (skill points / Heart sub
  stat / Soul main stat) declared via skillChoice/heartChoice/soulChoice and recorded in the
  class track. Duplicate abilities refund their EXP (half on partial match), so Spirit Core
  only grows by the net spend.
- Requirements are engine-checked against persisted state (mastered classes, breakthroughs, race/ancestry,
  elemental masteries, skill points); clauses the engine cannot verify are surfaced for GM review;
  overrideRequirements: true waives the check (GM).
- Spirit Core = total EXP spent; spending past 9999 EXP requires completing the Skybound Trial.

🧬 LYRIAN BREAKTHROUGHS (v0.13.3):
- buy_breakthrough — Buy a breakthrough: an EXP purchase with NO Interlude Point. Cost = the
  catalog cost (Primary Stat Training escalates +100 per acquisition, capped at 700). Taken
  once unless the catalog marks it repeatable — repeatables stack a rank. Pass
  useCreationPool: true to spend the 300 EXP character-creation breakthrough pool (pool EXP
  does NOT add to Spirit Core); the default spends normal EXP, growing Spirit Core by the cost
  under the 9999 Skybound cap. A catalog-linked True Ability (abilityId) is granted.
- finalize_creation — End character creation: leftover creation breakthrough EXP is removed
  (canon creation step 3), after which normal EXP is the default breakthrough spending mode.

🌌 LYRIAN EXP & SKYBOUND TRIAL (v0.13.3):
- add_xp — Lyrian characters gain EXP: "When you get EXP, it is added to your EXP count."
  Pre-trial, the gain fills EXP to the 9999 spend ceiling (9999 - Spirit Core) and the
  overflow is stored up to a maximum of 1000 stored EXP — overflow past the stored cap is
  lost and reported. Post-trial, EXP gains are uncapped.
- complete_skybound_trial — Complete the Skybound Trial: "Until the trial is completed, EXP
  cannot be spent past 9999 exp." Helpers above 10000 Spirit Core are prohibited
  (helperSpiritCores). Completion releases all stored EXP into EXP, unlocks spending past
  9999, and removes the main-skill cap (Skybound tier).
- Lyrian characters have NO character level — they progress through EXP + Spirit Core spending,
  and class progression is per-class (tier 1–3 unlock gate + internal class levels 0–7).

🧬 LYRIAN SKILLS & ELEMENTAL MASTERY (v0.13.3):
- allocate_skills — Allocate skill points and/or expertise points: "Players start with 10
  skill points that can be distributed at their choice"; "Any skill point added as expertise
  grants 2 points instead of 1" (1 skill pt = 2 expertise pts — a \`points\` budget is charged
  2×skillPts + expertisePts ≤ 2×points). Deltas merge onto existing totals; the RESULTING
  totals are validated against the P3.4 caps at the character's Spirit Core (main 15/15,
  +5 at 5k, uncapped Skybound; artisan 10; gathering 15 with zero expertise) and the P3.3
  artisan expertise domains.
- grant_elemental_mastery — Grant Elemental Mastery of an element (arcane, fire, water,
  earth, wind, lightning, frost, holy, dark — the § Damage Types elemental damage types;
  "ice" aliases frost per Ryujin's Mastery). "Mastery of an element allows a character to
  use it with channeling weapons" + minor out-of-combat elemental effects (§ Elemental
  Mastery). Idempotent; feeds class requirements ("Wind mastered") and wand damage types.

🌌 LYRIAN ASTRA CORRUPTION (v0.13.3):
- evaluate_astra_exposure — Astra resistance = Spirit Core / 500 rounded down;
  level difference = area astra level − resistance maps 1:1 onto the 8-row
  "Level difference" table (stages 0-7, cumulative: stage 2+ all main stats -1,
  stage 3+ auto-fail Perception + 1d6 true damage on full movement + no
  disengage, stage 4+ Weakened + closest-enemy targeting + auto-fail Reason,
  stage 5+ dropped held items at end of turn + halved speed, stage 6+ forced
  closest-creature attacks, stage 7 the character is lost and replaced by a
  Fiend). apply: true (default) persists astraCorruptionLevel = stage and
  records the 'Fiend' marker at stage 7; apply: false dry-runs (full report,
  nothing persisted). clear: true resets corruption to 0 (leaving the area /
  cured / GM override) and clears the marker.

Actions: ${ACTIONS.join(', ')}
Aliases: new/add/spawn->create, fetch/find->get, modify/edit->update, unlock->unlock_class, unlock_ability/class_ability->unlock_class_ability, breakthrough->buy_breakthrough, finalize->finalize_creation, skybound_trial/skybound->complete_skybound_trial, allocate/skill_points->allocate_skills, elemental_mastery/mastery->grant_elemental_mastery, astra_exposure/apply_astra_corruption->evaluate_astra_exposure, discord/sheet->discord_sheet, creation_wizard_options/char_wizard_options->wizard_options, create_wizard/char_wizard/new_character_wizard->discord_wizard, submit_wizard/create_from_wizard->wizard_submit, export/backup->export_character, import/restore->import_character, update_token/token_set->set_token, delete_token/remove_token->clear_token, start_creation/begin_creation/new_character_draft->creation_start, get_creation_draft/creation_draft/list_creation_drafts->creation_status, submit_creation_step/advance_creation->creation_step, back_creation/previous_creation_step->creation_back, commit_creation/finish_creation/complete_creation->creation_commit, cancel_creation/abandon_creation->creation_cancel`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        // Create fields
        name: z.string().optional(),
        class: z.string().optional(),
        race: z.string().optional(),
        background: z.string().optional(),
        alignment: z.string().optional(),
        stats: StatsSchema.optional(),
        hp: z.number().int().optional(),
        maxHp: z.number().int().optional(),
        ac: z.number().int().optional(),
        level: z.number().int().min(1).max(20).optional().describe('Optional numeric level 1–20 (Lyrian uses EXP/Spirit Core and per-class tier 1–3 / internal level 0–7)'),
        characterType: CharacterTypeSchema.optional(),
        factionId: z.string().optional(),
        behavior: z.string().optional(),
        cantripsKnown: z.array(z.string()).optional().describe('Persisted cantrips list'),
        knownSpells: z.array(z.string()).optional().describe('Persisted known spells list'),
        preparedSpells: z.array(z.string()).optional().describe('Persisted prepared spells list'),
        skillProficiencies: z.array(SkillProficiencySchema).optional(),
        saveProficiencies: z.array(SaveProficiencySchema).optional(),
        expertise: z.array(z.string()).optional(),
        armorProficiencies: z.array(z.string()).optional(),
        weaponProficiencies: z.array(z.string()).optional(),
        toolProficiencies: z.array(z.string()).optional(),
        languages: z.array(z.string()).optional(),
        resistances: z.array(z.string()).optional(),
        vulnerabilities: z.array(z.string()).optional(),
        immunities: z.array(z.string()).optional(),
        // Lyrian Chronicles v0.13.3 creation fields (P3.7) — declared here
        // too because withSession parses through inputSchema and z.object
        // strips undeclared fields before the action router sees them.
        primaryRace: z.string().optional(),
        ancestry: z.string().optional(),
        mainStats: LyrianMainStatsSchema.optional(),
        subStats: LyrianSubStatsSchema.optional(),
        unitTier: LyrianUnitTierSchema.optional(),
        allowCustomStats: z.boolean().optional(),
        humanStatBonuses: z.array(z.string()).optional(),
        skills: LyrianSkillsRecordSchema.optional(),
        expertises: z.array(LyrianExpertiseSchema).optional(),
        creationBreakthroughExp: z.number().int().optional(),
        exp: z.number().int().optional(),
        interludePoints: z.number().int().optional(),
        clim: z.number().int().optional(),
        // Lyrian update fields (P3.8) — declared here too for the same
        // withSession stripping reason as the create fields above.
        spiritCore: z.number().int().optional(),
        storedExp: z.number().int().optional(),
        skyboundCompleted: z.boolean().optional(),
        mana: z.number().int().optional(),
        maxMana: z.number().int().optional(),
        tempHp: z.number().int().optional(),
        tempMana: z.number().int().optional(),
        errandPoints: z.number().int().optional(),
        elementalMasteries: z.array(z.string()).optional(),
        injuries: z.array(LyrianInjurySchema).optional(),
        starvationLevel: z.number().int().optional(),
        astraCorruptionLevel: z.number().int().optional(),
        burdenLimit: z.number().int().optional(),
        // Lyrian class unlock fields (P4.2) — declared here too for the same
        // withSession stripping reason as the fields above.
        mentored: z.boolean().optional(),
        overrideRequirements: z.boolean().optional(),
        unusableKeyAbilities: z.array(z.string()).optional(),
        partialKeyAbilities: z.array(z.string()).optional(),
        // Lyrian class ladder fields (P4.3) — declared here too for the same
        // withSession stripping reason as the fields above.
        skillChoice: z.any().optional(),
        heartChoice: z.string().optional(),
        soulChoice: z.string().optional(),
        unusableAbilities: z.array(z.string()).optional(),
        partialAbilities: z.array(z.string()).optional(),
        // Lyrian breakthrough fields (P4.4) — declared here too for the same
        // withSession stripping reason as the fields above.
        breakthrough: z.string().optional(),
        useCreationPool: z.boolean().optional(),
        // Lyrian Skybound Trial fields (P4.5) — declared here too for the same
        // withSession stripping reason as the fields above.
        helperSpiritCores: z.array(z.number().int()).optional(),
        // Lyrian skill allocation + elemental mastery fields (P4.6) — declared
        // here too for the same withSession stripping reason as the fields above.
        points: z.number().int().optional(),
        element: z.string().optional(),
        // Lyrian Astra Corruption exposure fields (P9.3) — declared here too
        // for the same withSession stripping reason as the fields above.
        areaAstraLevel: z.number().int().optional(),
        apply: z.boolean().optional(),
        clear: z.boolean().optional(),
        view: z.enum(DISCORD_SHEET_VIEWS).optional(),
        v2Tab: z.enum(DISCORD_SHEET_V2_TABS).optional(),
        showAllSkills: z.boolean().optional(),
        aschar: z.any().optional(),
        // Discord creation wizard fields (CW-A1) — declared here too for the
        // same withSession stripping reason as the fields above.
        subrace: z.string().optional()
            .describe('Sub-race (alias of ancestry; Discord creation wizard; Demon clans accepted)'),
        classes: z.array(z.object({
            class: z.string(),
            targetLevel: z.number().int().min(0).max(7),
            heartChoice: z.string().optional(),
            soulChoice: z.string().optional(),
            skillChoice: z.any().optional(),
        })).optional()
            .describe('Classes to unlock + ladder to internal level 0-7 (wizard_submit; 0 = unlock only, 7 = Mastered)'),
        initialName: z.string().optional()
            .describe('Preset character name for the Discord creation wizard (discord_wizard action)'),
        // Portable export/import action fields — declared here too for the
        // same withSession stripping reason as the fields above.
        // Keep the top-level MCP wire schema shallow; handleImportCharacter
        // validates the full PortableCharacterSnapshotSchema via the router.
        snapshot: z.record(z.string(), z.unknown()).optional()
            .describe('Portable character snapshot (import_character action; export_character output, version 1)'),
        conflictPolicy: z.enum(['new_id', 'error']).optional()
            .describe("ID collision policy for import_character (default 'new_id': mint a fresh UUID on collision)"),
        newName: z.string().optional()
            .describe('Override the imported character name (import_character action)'),
        // Discord player/owner tracking (multi-player games) — declared here
        // too for the same withSession stripping reason as the fields above.
        ownerDiscordId: z.string().nullable().optional(),
        ownerDiscordName: z.string().nullable().optional(),
        // BM-A1: token visual identity — declared here too for the same
        // withSession stripping reason as the fields above.
        tokenImageUrl: z.string().nullable().optional(),
        tokenColor: z.string().nullable().optional(),
        tokenLabel: z.string().nullable().optional(),
        // BM-A4: clear_token field selector — declared here for the same
        // withSession stripping reason.
        fields: z.array(TokenVisualFieldSchema).optional(),
        // Get/Update/Delete fields
        characterId: z.string().optional(),
        // Update condition fields
        conditions: z.array(conditionSchema()).optional(),
        addConditions: z.array(conditionSchema()).optional(),
        removeConditions: z.array(z.string()).optional(),
        // Add XP field
        amount: z.number().int().optional(),
        // Level up fields
        hpIncrease: z.number().int().optional(),
        targetLevel: z.number().int().optional(),
        // Progressive character creation draft fields — declared here too for
        // the same withSession / SDK wire-parity reason as the fields above.
        draftId: z.string().optional(),
        workingName: z.string().optional(),
        step: LyrianCreationStepSchema.optional(),
        targetStep: LyrianCreationStepSchema.optional(),
        playerChoice: z.string().optional(),
        confirmStep: z.boolean().optional(),
        confirmStats: z.boolean().optional(),
        demonHouse: z.string().optional(),
        demonHouse2: z.string().optional(),
        demonClanPerk: z.enum(['weapon', 'skills']).optional(),
        hybridType: z.enum(['faerie-chimera', 'human-chimera']).optional(),
        raceWeaponProf: z.string().optional(),
        raceLanguageChoice: z.string().optional(),
        humanMainStat: z.string().optional(),
        humanSubStat: z.string().optional(),
        elementalMastery: z.string().optional(),
        addBreakthrough: z.string().optional(),
        removeBreakthrough: z.string().optional(),
        btChoice: z.string().optional(),
        btMainStat: z.string().optional(),
        btSubStat: z.string().optional(),
        unlockClass: z.string().optional(),
        advanceClass: z.string().optional(),
        removeClass: z.string().optional(),
        proficiencyPicks: z.array(z.string()).optional(),
        heartProfPick: z.string().optional(),
        elementalPicks: z.array(z.string()).optional(),
        interludeAction: CreationInterludeActionSchema.optional(),
        removeInterludeAction: CreationInterludeActionSchema.optional(),
        clearSkills: z.boolean().optional(),
        addItem: z.string().optional(),
        removeItem: z.string().optional(),
        moveItem: z.string().optional(),
        storageZone: LyrianStorageZoneSchema.optional(),
        modId: z.string().optional(),
        clearEquipment: z.boolean().optional(),
        quantity: z.number().int().min(1).optional(),
        equipped: z.boolean().optional(),
        gender: z.string().optional(),
        reason: z.string().optional(),
        playerConfirmedSheet: z.boolean().optional(),
        filterCategory: z.string().optional(),
        limit: z.number().int().min(1).max(60).optional(),
        targetClass: z.string().optional(),
        planClasses: z.array(CreationClassPlanEntrySchema).max(6).optional(),
        buildGoal: z.string().optional(),
        generateBuilds: z.boolean().optional(),
        compareBuilds: z.array(PlannerBuildComparisonEntrySchema).max(4).optional(),
        compareRaces: z.array(PlannerRaceSpecSchema).max(4).optional(),
        recommendRaces: z.boolean().optional(),
        style: z.enum(['thematic', 'balanced', 'optimized']).optional(),
        detail: z.enum(['summary', 'full']).optional(),
        constraints: PlannerConstraintsSchema.optional(),
        inspectClass: z.string().optional(),
        inspectBreakthrough: z.string().optional(),
        category: OptionCategorySchema.optional(),
        query: z.string().optional()
    })
};

export async function handleCharacterManage(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    // BM-A4: set_token/clear_token sync onto live encounter engines and need
    // the session id (resolveCombatEngine) — every other handler ignores ctx.
    const response = await router(args as Record<string, unknown>, ctx);

    // Parse the JSON response to add ASCII formatting
    try {
        const jsonText = response.content[0]?.text;
        if (!jsonText) return response;

        const data = JSON.parse(jsonText);
        const action = (args as Record<string, unknown>).action as string;

        let output = '';

        // Check for any error type (boolean true or string error codes)
        const hasError = data.error === true || typeof data.error === 'string';

        if (hasError) {
            output = RichFormatter.header('Character Error', '❌');
            output += RichFormatter.alert(data.message || 'Unknown error', 'error');
            if (data.issues) {
                output += RichFormatter.section('Validation Issues');
                output += RichFormatter.list(data.issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`));
            }
            if (data.suggestions) {
                output += RichFormatter.section('Suggestions');
                output += RichFormatter.list(data.suggestions.map((s: string | { value: string; similarity: number }) =>
                    typeof s === 'string' ? s : `${s.value} (${Math.round(s.similarity * 100)}%)`
                ));
            }
        } else if (action === 'options' || action === 'creation_options' || action === 'catalog') {
            output = RichFormatter.header('Character Creation Options', '📚');
            const ancestryCount = Object.values((data.ancestriesByPrimaryRace ?? {}) as Record<string, unknown[]>)
                .reduce((sum, list) => sum + list.length, 0);
            output += RichFormatter.keyValue({
                'Rules': data.provenance?.rulesVersion,
                'Primary Races': data.primaryRaces?.length ?? 0,
                'Ancestries': ancestryCount,
                'Tier-1 Classes': data.tier1Classes?.length ?? 0,
                'Breakthroughs': data.breakthroughs?.length ?? 0,
                'Keywords': data.keywords?.length ?? 0,
                'Weapon Groups': data.weaponGroups?.length ?? 0,
                'Armor Types': data.armorTypes?.length ?? 0
            });
            output += RichFormatter.alert('Custom options remain supported; listed options carry pinned Lyrian v0.13.3 mechanics.', 'info');
        } else if (action === 'create' || action === 'new' || action === 'add' || action === 'spawn') {
            if (data.mainStats) {
                // Lyrian Chronicles v0.13.3 creation (P3.7) — render the shared
                // Lyrian sheet (P3.8); the embedded JSON carries the provenance.
                output = RichFormatter.characterSheet(data, data.derivedStats);
                output += RichFormatter.alert(data.message || 'Lyrian character created', 'success');
            } else {
                output = RichFormatter.header(`Character Created: ${data.name}`, '👤');
                output += RichFormatter.keyValue({
                    'ID': data.id,
                    'Name': data.name,
                    'Race': data.race || 'Unknown',
                    'Class': data.characterClass || 'Adventurer',
                    'Level': data.level || 1,
                    'Type': data.characterType || 'pc'
                });
                output += RichFormatter.section('Stats');
                if (data.stats) {
                    const stats = data.stats;
                    output += `STR: ${stats.str} | DEX: ${stats.dex} | CON: ${stats.con}\n`;
                    output += `INT: ${stats.int} | WIS: ${stats.wis} | CHA: ${stats.cha}\n`;
                }
                output += RichFormatter.section('Combat');
                output += RichFormatter.keyValue({
                    'HP': `${data.hp}/${data.maxHp}`,
                    'AC': data.ac || 10
                });
            }
        } else if (action === 'get' || action === 'fetch' || action === 'find') {
            if (data.mainStats) {
                // Lyrian Chronicles v0.13.3 sheet (P3.8): pure Lyrian rendering
                // with recomputed derived stats — zero 5e terminology.
                output = RichFormatter.characterSheet(data, data.derivedStats);
            } else {
                output = RichFormatter.header(`${data.name}`, '👤');
                output += RichFormatter.keyValue({
                    'ID': data.id,
                    'Race': data.race || 'Unknown',
                    'Class': data.characterClass || 'Adventurer',
                    'Level': data.level || 1,
                    'XP': data.xp || 0,
                    'Type': data.characterType || 'pc'
                });
                output += RichFormatter.section('Stats');
                if (data.stats) {
                    const stats = data.stats;
                    output += `STR: ${stats.str} | DEX: ${stats.dex} | CON: ${stats.con}\n`;
                    output += `INT: ${stats.int} | WIS: ${stats.wis} | CHA: ${stats.cha}\n`;
                }
                output += RichFormatter.section('Combat');
                output += RichFormatter.keyValue({
                    'HP': `${data.hp}/${data.maxHp}`,
                    'AC': data.ac || 10
                });
                if (data.conditions?.length) {
                    output += RichFormatter.section('Conditions');
                    output += RichFormatter.list(data.conditions.map((c: string | { name: string }) => typeof c === 'string' ? c : c.name));
                }
            }
        } else if (action === 'list' || action === 'all' || action === 'query') {
            output = RichFormatter.header(`Characters (${data.count})`, '👥');
            if (data.filter && data.filter !== 'all') {
                output += `*Filtered by: ${data.filter}*\n\n`;
            }
            if (data.characters?.length) {
                const rows = data.characters.map((c: { name: string; characterClass?: string; level?: number; hp: number; maxHp: number; characterType?: string }) => [
                    c.name,
                    c.characterClass || 'Adventurer',
                    `Lv${c.level || 1}`,
                    `${c.hp}/${c.maxHp}`,
                    c.characterType || 'pc'
                ]);
                output += RichFormatter.table(['Name', 'Class', 'Level', 'HP', 'Type'], rows);
            } else {
                output += '*No characters found*\n';
            }
        } else if (action === 'update' || action === 'modify' || action === 'edit') {
            if (data.mainStats) {
                // Lyrian sheet after update (P3.8): show the post-update state.
                output = RichFormatter.characterSheet(data, data.derivedStats);
                output += RichFormatter.alert(data.message || 'Character updated', 'success');
            } else {
                output = RichFormatter.header(`Character Updated: ${data.name}`, '✏️');
                output += data.message + '\n';
            }
        } else if (action === 'delete' || action === 'remove') {
            output = RichFormatter.header('Character Deleted', '🗑️');
            output += `ID: ${data.characterId}\n`;
        } else if (action === 'set_token' || action === 'update_token' || action === 'token_set') {
            output = RichFormatter.header(`Token Visuals Set: ${data.name ?? data.characterId}`, '🎨');
            output += RichFormatter.keyValue({
                'Token image': data.tokenVisuals?.tokenImageUrl ?? '—',
                'Token color': data.tokenVisuals?.tokenColor ?? '—',
                'Token label': data.tokenVisuals?.tokenLabel ?? '—',
                'Synced encounters': data.syncedEncounters?.length ? data.syncedEncounters.join(', ') : 'none'
            });
            output += RichFormatter.alert(data.message || 'Token visuals updated', 'success');
        } else if (action === 'clear_token' || action === 'delete_token' || action === 'remove_token') {
            output = RichFormatter.header(`Token Visuals Cleared: ${data.name ?? data.characterId}`, '🧹');
            output += RichFormatter.keyValue({
                'Cleared fields': data.clearedFields?.join(', ') ?? 'all',
                'Synced encounters': data.syncedEncounters?.length ? data.syncedEncounters.join(', ') : 'none'
            });
            output += RichFormatter.alert(data.message || 'Token visuals cleared', 'success');
        } else if (action === 'add_xp' || action === 'xp') {
            if (data.expGained !== undefined) {
                // Lyrian EXP gain (P4.5): EXP / Spirit Core / stored-EXP
                // overflow with the 9999 Skybound cap.
                output = RichFormatter.header(`EXP Gained: ${data.character?.name ?? 'Character'}`, '⭐');
                output += RichFormatter.keyValue({
                    'Character': data.character?.name,
                    'EXP gained': data.expGained,
                    ...(data.storedExpGained > 0 ? { 'Overflow stored (stored EXP)': data.storedExpGained } : {}),
                    ...(data.storedExpLost > 0 ? { 'Overflow lost (past 1000 stored)': data.storedExpLost } : {}),
                    'EXP': data.character?.exp,
                    'Stored EXP': data.character?.storedExp,
                    'Spirit Core': data.character?.spiritCore,
                    'Skybound Trial': data.skybound ? 'complete — EXP uncapped' : 'pending — 9999 EXP cap',
                });
                output += RichFormatter.alert(data.message || 'EXP added', 'success');
            } else {
                // Legacy 5e XP-table path (@deprecated, kept at P12.4: non-Lyrian characters still gain XP/level through it).
                output = RichFormatter.header(`XP Added: ${data.name}`, '⭐');
                output += RichFormatter.keyValue({
                    'Previous XP': data.oldXp,
                    'Added': data.newXp - data.oldXp,
                    'Total XP': data.newXp,
                    'Current Level': data.level
                });
                if (data.canLevelUp) {
                    output += RichFormatter.alert('LEVEL UP AVAILABLE!', 'success');
                } else if (data.nextLevelXp) {
                    output += `*${data.nextLevelXp - data.newXp} XP until Level ${data.level + 1}*\n`;
                }
            }
        } else if (action === 'get_progression' || action === 'progression') {
            output = RichFormatter.header(`Level ${data.level} Progression`, '📊');
            if (data.maxLevel) {
                output += '*Maximum level reached!*\n';
            } else {
                output += RichFormatter.keyValue({
                    'XP for this level': data.xpRequiredForLevel,
                    'XP for next level': data.xpForNextLevel,
                    'XP needed': data.xpToNext
                });
            }
        } else if (action === 'level_up' || action === 'levelup') {
            output = RichFormatter.header(`${data.name} Leveled Up!`, '🎉');
            output += RichFormatter.keyValue({
                'Previous Level': data.oldLevel,
                'New Level': data.newLevel,
                'HP Increase': data.hpIncrease || 0,
                'New Max HP': data.newMaxHp
            });
        } else if (action === 'unlock_class' || action === 'unlock') {
            output = RichFormatter.header(`Class Unlocked: ${data.classUnlocked?.name ?? 'Unknown'}`, '📜');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Class': `${data.classUnlocked?.name ?? 'Unknown'} (Tier ${data.classUnlocked?.tier ?? '?'})`,
                'Class track': `internal level ${data.classUnlocked?.internalLevel ?? 0}/${data.classUnlocked?.ladderLength ?? 7} (Mastered at ${data.classUnlocked?.ladderLength ?? 7})`,
                'Unlock': data.mentored ? 'Mentor Class (1 Errand Point)' : 'Interlude (1 Interlude Point)',
                'EXP spent': data.costs?.expNet ?? 0,
                ...((data.costs?.expRefunded ?? 0) > 0 ? { 'EXP refunded': data.costs.expRefunded } : {}),
                'Spirit Core': data.character?.spiritCore,
                'EXP remaining': data.character?.exp,
                'IP / EP remaining': `${data.character?.interludePoints} / ${data.character?.errandPoints}`,
            });
            if (data.keyAbilities?.length) {
                output += RichFormatter.section('Key Abilities');
                output += RichFormatter.list(data.keyAbilities.map(
                    (ka: { name: string; status: string }) => `${ka.name} — ${ka.status}`,
                ));
            }
            if (data.requirements) {
                const reqState = data.requirements.overridden
                    ? 'GM override'
                    : data.requirements.met ? 'met' : 'not met';
                output += `Requirements: ${data.requirements.text} (${reqState})\n`;
                if (data.requirements.unverifiable?.length) {
                    output += RichFormatter.alert(
                        `GM review (engine cannot verify): ${data.requirements.unverifiable.join(' | ')}`,
                        'info',
                    );
                }
            }
            output += RichFormatter.alert(data.message || 'Class unlocked', 'success');
        } else if (action === 'unlock_class_ability' || action === 'unlock_ability' || action === 'class_ability') {
            output = RichFormatter.header(`Class Internal Level ${data.internalLevel ?? data.step ?? '?'} — ${data.className ?? 'Unknown'}`, '📜');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Class': `${data.className ?? 'Unknown'} (Tier ${data.tier ?? '?'})`,
                'Internal level': `${data.internalLevel ?? data.step ?? '?'}/${data.ladderLength ?? 7} (${data.stepKind ?? ''})`,
                ...(data.ability ? {
                    'Ability': `${data.ability.name}${data.ability.status === 'learned' ? '' : ` — ${data.ability.status} (EXP refunded)`}`,
                } : {}),
                ...(data.stepChoice ? {
                    'Choice recorded': typeof data.stepChoice.choice === 'string'
                        ? data.stepChoice.choice
                        : JSON.stringify(data.stepChoice.choice),
                } : {}),
                'EXP spent': data.costs?.expNet ?? 0,
                ...((data.costs?.expRefunded ?? 0) > 0 ? { 'EXP refunded': data.costs.expRefunded } : {}),
                'Spirit Core': data.character?.spiritCore,
                'EXP remaining': data.character?.exp,
            });
            if (data.mastered) {
                output += RichFormatter.alert(`${data.className} MASTERED — all ${data.ladderLength ?? 7} internal levels learned`, 'success');
            }
            output += RichFormatter.alert(data.message || 'Ability learned', 'success');
        } else if (action === 'buy_breakthrough' || action === 'breakthrough') {
            output = RichFormatter.header(`Breakthrough: ${data.breakthrough?.name ?? 'Unknown'}`, '📜');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Breakthrough': `${data.breakthrough?.name ?? 'Unknown'}${data.breakthrough?.repeatable ? ' (repeatable)' : ''}`,
                'Rank': data.breakthrough?.rank ?? 1,
                'Pool': data.costs?.pool === 'creation' ? 'Creation breakthrough pool' : 'Normal EXP',
                'EXP spent': data.costs?.expSpent ?? 0,
                ...(data.ability ? {
                    'Ability': `${data.ability.name}${data.ability.alreadyKnown ? ' (already known)' : ''}`,
                } : {}),
                'Spirit Core': data.character?.spiritCore,
                'EXP remaining': data.character?.exp,
            });
            output += RichFormatter.alert(data.message || 'Breakthrough acquired', 'success');
        } else if (action === 'finalize_creation' || action === 'finalize') {
            output = RichFormatter.header(`Creation Finalized: ${data.character?.name ?? 'Character'}`, '📜');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Creation pool discarded': data.discardedExp ?? 0,
                'Spirit Core': data.character?.spiritCore,
                'EXP remaining': data.character?.exp,
            });
            output += RichFormatter.alert(data.message || 'Character creation finalized', 'success');
        } else if (action === 'complete_skybound_trial' || action === 'skybound_trial' || action === 'skybound') {
            output = RichFormatter.header(`Skybound Trial Complete: ${data.character?.name ?? 'Character'}`, '🌌');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Stored EXP released': data.releasedExp ?? 0,
                'EXP': data.character?.exp,
                'Spirit Core': data.character?.spiritCore,
                'Skill cap': data.skillCap?.skillPoints === null ? 'uncapped (Skybound tier)' : `${data.skillCap?.skillPoints ?? '?'}`,
                'Trial helpers (SC)': (data.helperSpiritCores ?? []).join(', ') || 'none',
            });
            output += RichFormatter.alert(data.message || 'Skybound Trial complete', 'success');
        } else if (action === 'allocate_skills' || action === 'allocate' || action === 'skill_points' || action === 'allocate_skill_points') {
            output = RichFormatter.header(`Skill Allocation: ${data.character?.name ?? 'Character'}`, '🧬');
            const skillLines = Object.entries(data.skills ?? {})
                .map(([skill, points]) => `${skill}: ${points}`).join('\n') || 'none';
            const expertiseLines = (data.expertises ?? [])
                .map((e: { skill: string; topic: string; points: number }) => `${e.skill} (${e.topic}): +${e.points * 2} bonus`)
                .join('\n') || 'none';
            output += RichFormatter.section('Skills (resulting totals)');
            output += skillLines + '\n';
            output += RichFormatter.section('Expertises (resulting)');
            output += expertiseLines + '\n';
            if (data.spent) {
                output += RichFormatter.keyValue({
                    'Budget': `${data.spent.budget} pts`,
                    'Skill points spent': data.spent.skillPoints,
                    'Expertise points granted': data.spent.expertisePoints,
                });
            }
            output += RichFormatter.alert(data.message || 'Skill points allocated', 'success');
        } else if (action === 'grant_elemental_mastery' || action === 'elemental_mastery' || action === 'grant_mastery' || action === 'mastery') {
            output = RichFormatter.header(`Elemental Mastery: ${String(data.element ?? '?').toUpperCase()}`, '🔥');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Element': data.element,
                'Already known': data.alreadyKnown ? 'yes (idempotent)' : 'no — newly granted',
                'Masteries': (data.elementalMasteries ?? []).join(', ') || 'none',
            });
            output += RichFormatter.alert(data.message || 'Elemental mastery granted', 'success');
        } else if (action === 'evaluate_astra_exposure' || action === 'astra_exposure' || action === 'apply_astra_corruption') {
            output = RichFormatter.header(`Astra Exposure: ${data.character?.name ?? 'Character'}`, '🌌');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'Spirit Core': data.spiritCore,
                'Astra Resistance': data.astraResistance,
                'Area Astra Level': data.areaAstraLevel,
                'Level Difference': data.levelDifference,
                'Previous Stage': data.previousStage,
                'Stage': `${data.stage ?? 0}/7`,
                'Mode': data.cleared ? 'cleared (reset to 0)' : data.applied ? 'applied' : 'dry-run',
            });
            if (data.symptoms) {
                output += RichFormatter.section('Symptoms');
                output += RichFormatter.list([
                    `Physical: ${data.symptoms.physical}`,
                    `Mental: ${data.symptoms.mental}`,
                    `Gameplay: ${data.symptoms.gameplay}`,
                ]);
            }
            const astraEffects = data.mechanicalEffects ?? {};
            const effectLines = [
                astraEffects.mainStatPenalty !== 0 ? `Main stats ${astraEffects.mainStatPenalty}` : null,
                astraEffects.autoFailPerception ? 'Auto-fail Perception checks' : null,
                astraEffects.fullMoveTrueDamage ? '1d6 true damage on full movement' : null,
                astraEffects.cannotDisengage ? 'Cannot disengage' : null,
                astraEffects.inflictsWeakened ? 'Weakened (max AP 2 / max RP 1)' : null,
                astraEffects.forcedClosestEnemy ? 'Forced closest-enemy targeting' : null,
                astraEffects.autoFailReason ? 'Auto-fail Reason checks' : null,
                astraEffects.dropsHeldItemsEndOfTurn ? 'Drops held items at end of turn' : null,
                astraEffects.speedHalved ? 'Movement speed halved' : null,
                astraEffects.attacksClosestCreature ? 'Attacks closest creature' : null,
                astraEffects.transformedIntoFiend ? 'Transformed into a Fiend' : null,
            ].filter((line): line is string => line !== null);
            output += RichFormatter.section('Mechanical Effects');
            output += effectLines.length ? RichFormatter.list(effectLines) : '*None*\n';
            if (data.fiendTransformationWarning) {
                output += RichFormatter.alert(data.fiendTransformationWarning, 'warning');
            }
            output += RichFormatter.alert(data.message || 'Astra exposure evaluated', 'success');
        } else if (action === 'discord_sheet' || action === 'discord' || action === 'sheet') {
            // Read-only Discord sheet (Chunk A2): the full payload rides the
            // embedded CHARACTER_MANAGE JSON below; render the digest here.
            const sheet = data.discordSheet;
            const sheetData = sheet?.data;
            output = RichFormatter.header(`Discord Sheet: ${data.name}`, '📬');
            output += RichFormatter.keyValue({
                'Character': data.name,
                'View': data.view,
                'Show all skills': data.showAllSkills ? 'yes' : 'no (trained only)',
                'Active encounter': data.inActiveEncounter ? 'yes' : 'no',
                'HP': sheetData ? `${sheetData.hp.current}/${sheetData.hp.max}` : '—',
                'Class tracks': sheetData?.classes?.length ?? 0,
                'Injuries': sheetData?.injuries?.count ?? 0,
                'Gear': sheetData?.gearCount ?? 0,
            });
            if (data.summary) {
                output += RichFormatter.section('Summary (LLM-safe)');
                output += data.summary + '\n';
            }
            output += RichFormatter.alert(data.message || 'Discord sheet built', 'success');
        } else if (action === 'wizard_options' || action === 'creation_wizard_options' || action === 'char_wizard_options') {
            // CW-A1: the compact ZERO-description creation-wizard catalog —
            // the full payload rides the embedded JSON below.
            const options = data.options ?? {};
            const subraceCount = Object.values((options.subracesByRace ?? {}) as Record<string, unknown[]>)
                .reduce((sum, list) => sum + list.length, 0);
            output = RichFormatter.header('Character Creation Wizard Options', '🧙');
            output += RichFormatter.keyValue({
                'Options version': options.version,
                'Primary races': options.races?.length ?? 0,
                'Sub-races (incl. Demon clans)': subraceCount,
                'Tier-1 classes': options.tier1Classes?.length ?? 0,
                'Main skills': options.skills?.length ?? 0,
                'Starting skill points': options.startingSkillPoints,
            });
            output += RichFormatter.alert('Compact creation catalog — zero flavor text. The full payload rides the embedded JSON.', 'info');
        } else if (action === 'discord_wizard' || action === 'create_wizard' || action === 'char_wizard' || action === 'new_character_wizard') {
            // CW-A1: the wizard-open payload — the bot's wizard UI consumes
            // the CHARACTER_WIZARD_JSON block.
            const wizard = data.discordWizard ?? {};
            const options = wizard.options ?? {};
            output = RichFormatter.header('Character Creation Wizard', '🧙');
            output += RichFormatter.keyValue({
                'Wizard version': wizard.version,
                'Initial name': wizard.initialName ?? '—',
                'Owner': wizard.ownerDiscordName ?? wizard.ownerDiscordId ?? '—',
                'Primary races': options.races?.length ?? 0,
                'Tier-1 classes': options.tier1Classes?.length ?? 0,
            });
            output += RichFormatter.alert(data.message || 'Creation wizard opened', 'success');
        } else if (action === 'wizard_submit' || action === 'submit_wizard' || action === 'create_from_wizard') {
            // CW-A1: the finished wizard — the live sheet rides the
            // CHARACTER_SHEET_JSON block for the bot to post/edit.
            output = RichFormatter.header(`Creation Wizard: ${data.character?.name ?? 'Character'}`, '🧙');
            output += RichFormatter.keyValue({
                'Character': data.character?.name,
                'ID': data.characterId,
                'Race': data.character?.race,
                'Classes applied': (data.classesApplied ?? [])
                    .map((c: { class: string; targetLevel: number }) => `${c.class} -> L${c.targetLevel}`)
                    .join(', ') || 'none',
                'EXP': data.character?.exp,
                'Spirit Core': data.character?.spiritCore,
                'Owner': data.character?.ownerDiscordName ?? data.character?.ownerDiscordId ?? '—',
            });
            output += RichFormatter.alert(data.message || 'Character created', 'success');
        } else if (action === 'export_character' || action === 'export' || action === 'backup') {
            // Portable export: the full snapshot rides the embedded
            // CHARACTER_MANAGE JSON below; render the digest here.
            output = RichFormatter.header(`Character Export: ${data.name}`, '📦');
            output += RichFormatter.keyValue({
                'Character': data.name,
                'Snapshot version': data.version,
                'Class tracks': data.snapshot?.classProgress?.length ?? 0,
                'Breakthroughs': data.snapshot?.breakthroughs?.length ?? 0,
                'Inventory items': data.snapshot?.inventory?.length ?? 0,
            });
            output += RichFormatter.alert('Carry the embedded snapshot to another campaign and restore it with import_character.', 'info');
        } else if (action === 'import_character' || action === 'import' || action === 'restore') {
            output = RichFormatter.header(`Character Imported: ${data.name}`, '📥');
            output += RichFormatter.keyValue({
                'Character': data.name,
                'Character ID': data.characterId,
                'Class tracks imported': data.importedCounts?.classes ?? 0,
                'Breakthroughs imported': data.importedCounts?.breakthroughs ?? 0,
                'Inventory items imported': data.importedCounts?.items ?? 0,
            });
            output += RichFormatter.alert(data.message || 'Character imported', 'success');
        } else if (data.actionType === 'export_aschar') {
            output = RichFormatter.header(`Clio .aschar.json Exported: ${data.name}`, '📤');
            output += RichFormatter.keyValue({
                'Character': data.name,
                'Character ID': data.characterId,
                'Filename': data.filename,
                'Format': `${data.format} v${data.version}`,
            });
            output += RichFormatter.alert(data.message || 'Exported .aschar.json', 'success');
        } else if (data.actionType === 'import_aschar') {
            output = RichFormatter.header(`Clio .aschar.json Imported: ${data.name}`, '📥');
            output += RichFormatter.keyValue({
                'Character': data.name,
                'Character ID': data.characterId,
                'Source Vault ID': data.audit?.sourceVaultId ?? '—',
                'Class tracks': data.importedCounts?.classes ?? 0,
                'Breakthroughs': data.importedCounts?.breakthroughs ?? 0,
                'Inventory items': data.importedCounts?.items ?? 0,
            });
            if (Array.isArray(data.audit?.warnings) && data.audit.warnings.length > 0) {
                output += RichFormatter.section('Import Audit Notes');
                output += RichFormatter.list(data.audit.warnings);
            }
            output += RichFormatter.alert(data.message || 'Imported .aschar.json', 'success');
        } else if (
            data.actionType === 'creation_start'
            || data.actionType === 'creation_status'
            || data.actionType === 'creation_step'
            || data.actionType === 'creation_back'
        ) {
            if (data.activeDrafts) {
                output = RichFormatter.header(`Active Creation Drafts (${data.count ?? 0})`, '🧭');
                if (data.activeDrafts.length > 0) {
                    output += RichFormatter.table(
                        ['Draft ID', 'Step', 'Name', 'Race', 'Owner'],
                        data.activeDrafts.map((d: any) => [
                            d.draftId,
                            d.phaseLabel,
                            d.workingName ?? '—',
                            d.primaryRace ? `${d.primaryRace}${d.ancestry ? ` (${d.ancestry})` : ''}` : '—',
                            d.ownerDiscordName ?? '—',
                        ]),
                    );
                } else {
                    output += '*No active drafts. Call `creation_start` to begin.*\n';
                }
            } else {
                const guide = data.stepGuide ?? {};
                const pacing = data.pacing ?? {};
                const budgets = data.draftSummary?.budgets;
                output = `> ⏸️ **STOP — WAIT FOR THE PLAYER'S REPLY**\n`
                    + `> Do NOT auto-fill, assume, or chain into future steps. Explain **${guide.phaseLabel ?? data.step}** below and wait for the player.\n`
                    + (pacing.promptForPlayer ? `> **Next for player:** ${pacing.promptForPlayer}\n\n` : '\n');
                output += RichFormatter.header(`Character Builder — ${guide.phaseLabel ?? data.step}`, '🧭');
                output += RichFormatter.keyValue({
                    'Draft ID': data.draftId,
                    'Current Step': `${data.step} (Step ${data.stepNumber ?? '?'}/${data.totalSteps ?? 7})`,
                    'Next Step': pacing.nextStep ?? '—',
                    ...(data.draftSummary?.primaryRace ? {
                        'Race': `${data.draftSummary.hybridType ? `[${data.draftSummary.hybridType}] ` : ''}${data.draftSummary.primaryRace}${data.draftSummary.ancestry ? ` (${data.draftSummary.ancestry})` : ''}${data.draftSummary.demonHouse ? ` · House ${data.draftSummary.demonHouse}${data.draftSummary.demonHouse2 ? ` + ${data.draftSummary.demonHouse2}` : ''}` : ''}`,
                    } : {}),
                    ...(data.draftSummary?.weaponProficiencies?.length || data.draftSummary?.armorProficiencies?.length ? {
                        'Proficiencies': [...(data.draftSummary.weaponProficiencies ?? []), ...(data.draftSummary.armorProficiencies ?? [])].join(', '),
                    } : {}),
                    ...(data.draftSummary?.elementalMasteries?.length ? {
                        'Elemental Masteries': data.draftSummary.elementalMasteries.join(', '),
                    } : {}),
                    ...(budgets ? {
                        'Budgets': `BT ${budgets.breakthroughPoolRemaining}/${budgets.breakthroughPoolTotal} EXP · Class/Real ${budgets.classExpRemaining}/${budgets.classExpBudget} EXP · ${budgets.ipRemaining}/${budgets.ipTotal} IP · Skills ${budgets.skillPointsRemaining}/${budgets.skillPointsTotal} · Clim ${budgets.climRemaining}/${budgets.climTotal}`,
                        'Burden & Zones': `Combat ${budgets.combatBurden}/${budgets.burdenLimit}${budgets.overBurdenLimit ? ' (OVER LIMIT — ROOTED!)' : ''} · Pack ${budgets.burdenSummary?.zones?.pack?.itemCount ?? 0} · Mount ${budgets.burdenSummary?.zones?.mount?.itemCount ?? 0} · Airship ${budgets.burdenSummary?.zones?.airship?.itemCount ?? 0}`,
                        'Projected Spirit Core': `${budgets.projectedSpiritCore} SC (Astra Resistance ${budgets.spiritCoreBreakdown?.astraResistance ?? Math.floor((budgets.projectedSpiritCore ?? 0) / 500)}; free 300 BT pool adds 0 SC)`,
                    } : {}),
                });
                if (guide.whatThisStepIs) {
                    output += RichFormatter.section('What Is Happening Now');
                    output += `${guide.whatThisStepIs}\n`;
                }
                if (Array.isArray(guide.rules) && guide.rules.length > 0) {
                    output += RichFormatter.section('Rules For This Step');
                    output += RichFormatter.list(guide.rules);
                }
                if (Array.isArray(guide.whatToExplainToPlayer) && guide.whatToExplainToPlayer.length > 0) {
                    output += RichFormatter.section('What To Ask / Explain To The Player');
                    output += RichFormatter.list(guide.whatToExplainToPlayer);
                }
                if (guide.howToSubmit) {
                    output += RichFormatter.section('When The Player Replies');
                    output += `${guide.howToSubmit}\n`;
                }
                if (Array.isArray(data.options?.reviewChecklist?.warnings) && data.options.reviewChecklist.warnings.length > 0) {
                    output += RichFormatter.section('Pre-Commit Checklist (Warnings)');
                    output += RichFormatter.list(data.options.reviewChecklist.warnings);
                }
                output += RichFormatter.alert(data.message || 'Draft updated', 'info');
            }
        } else if (data.actionType === 'creation_commit') {
            output = RichFormatter.characterSheet(data.character, data.derivedStats);
            output += RichFormatter.keyValue({
                'Draft ID': data.draftId,
                'Breakthroughs': (data.breakthroughsApplied ?? []).map((b: any) => b.name).join(', ') || 'none',
                'Classes': (data.classesApplied ?? []).map((c: any) => `${c.name} (L${c.targetLevel}${c.mastered ? ' Mastered' : ''})`).join(', ') || 'none',
                'Items Purchased': (data.itemsGranted ?? []).map((i: any) => `${i.quantity}x ${i.name}`).join(', ') || 'none',
            });
            output += RichFormatter.alert(data.message || 'Character created', 'success');
        } else if (data.actionType === 'creation_cancel') {
            output = RichFormatter.header('Character Creation Cancelled', '🗑️');
            output += RichFormatter.keyValue({ 'Draft ID': data.draftId, 'Status': data.status });
            output += RichFormatter.alert(data.message || 'Draft cancelled', 'info');
        } else {
            // Fallback for unknown actions
            output = RichFormatter.header('Character Operation', '👤');
            output += JSON.stringify(data, null, 2) + '\n';
        }

        // Embed JSON for programmatic access. CW-A1: the creation-wizard
        // actions carry their OWN block tags so the Discord consumer extracts
        // them (the combat-manage COMBAT_TRACKER / combat_map COMBAT_MAP
        // pattern); every other action keeps CHARACTER_MANAGE.
        const embedTag = data.actionType === 'discord_wizard' ? 'CHARACTER_WIZARD'
            : data.actionType === 'wizard_submit' ? 'CHARACTER_SHEET'
                : 'CHARACTER_MANAGE';
        output += RichFormatter.embedJson(data, embedTag);

        return { content: [{ type: 'text', text: output }] };
    } catch {
        // If JSON parsing fails, return original response
        return response;
    }
}
