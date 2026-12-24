import { z } from 'zod';
import { CharacterTypeSchema } from './party.js';
import {
    SubclassSchema,
    SpellSlotsSchema,
    PactMagicSlotsSchema,
    SpellcastingAbilitySchema
} from './spell.js';
import { ClimCurrencySchema } from './base-schemas.js';
import { LyrianExpertiseSchema, LyrianSkillsRecordSchema } from './skills.js';
import { findLyrianAncestry, findLyrianPrimaryRace, normalizedLookup } from '../content/lyrian-catalog.js';
import type { LyrianPrimaryRace } from '../content/lyrian-catalog.schema.js';

export const SkillProficiencySchema = z.enum([
    'acrobatics', 'animal_handling', 'arcana', 'athletics', 'deception',
    'history', 'insight', 'intimidation', 'investigation', 'medicine',
    'nature', 'perception', 'performance', 'persuasion', 'religion',
    'sleight_of_hand', 'stealth', 'survival'
]);

export const SaveProficiencySchema = z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha']);

/**
 * Lyrian Clim currency. ADR-006 Decision #2 replaces the D&D
 * `{ gold, silver, copper }` shape with `{ clim }`.
 * @deprecated 5e-era export name — use {@link ClimCurrencySchema}. Kept at P12.4: CharacterSchema.currency uses it (this file) + clim-currency.test.ts pins the alias.
 */
export const CurrencySchema = ClimCurrencySchema;

// ============================================================================
// LYRIAN CHRONICLES v0.13.3 — CHARACTER DATA (ADR-006 clean break)
// ============================================================================
// Canon: rulebook-0.13.3.md "Character Creation" (steps 1-3), "Resolve
// Character Injuries" (1d10 table), "Starvation", "Astra corruption",
// "Skybound Trial" + config/lyrian-v0.13.3-runtime.json (catalog).

// ----------------------------------------------------------------------------
// MAIN STATS & SUB STATS
// ----------------------------------------------------------------------------

/**
 * Lyrian main stats (rulebook: "Main Stats (5, 4, 4, 3)"):
 * - Power: damage dealt + max mana
 * - Focus: accuracy + save DCs against your effects
 * - Agility: Evasion, RP, initiative
 * - Toughness: HP, save bonus, guard
 *
 * Base stats floor at 0, never negative: starvation reduces every main and
 * sub stat by 1 per level and the rulebook floors it ("If this reduces, your
 * toughness to 0, the effects of starvation become lethal"); P3.2's
 * computeLyrianDerivedStats applies the same floor to effective stats.
 */
export const LyrianMainStatsSchema = z.object({
    power: z.number().int().min(0),
    focus: z.number().int().min(0),
    agility: z.number().int().min(0),
    toughness: z.number().int().min(0),
});
export type LyrianMainStats = z.infer<typeof LyrianMainStatsSchema>;

/**
 * Lyrian sub stats (rulebook: "Sub Stats (5, 4, 3, 2, 1)") — each affects
 * its set of main skills (see schema/skills.ts). Same 0 floor as main stats.
 */
export const LyrianSubStatsSchema = z.object({
    fitness: z.number().int().min(0),
    cunning: z.number().int().min(0),
    reason: z.number().int().min(0),
    awareness: z.number().int().min(0),
    presence: z.number().int().min(0),
});
export type LyrianSubStats = z.infer<typeof LyrianSubStatsSchema>;

/**
 * Character-creation stat arrays (rulebook: "Choose Main Stats and Sub
 * Stats"). Values may be assigned to stats in any order, but every value
 * must be used exactly as many times as it appears in the array.
 */
export const LYRIAN_MAIN_STAT_ARRAY = [5, 4, 4, 3] as const;
export const LYRIAN_SUB_STAT_ARRAY = [5, 4, 3, 2, 1] as const;

export interface LyrianCreationValidation {
    valid: boolean;
    reason?: string;
}

/** Sorted-descending multiset equality against the canon array. */
function validateStatArray(values: readonly number[], canon: readonly number[], label: string): LyrianCreationValidation {
    if (values.length !== canon.length) {
        return { valid: false, reason: `${label} must assign exactly ${canon.length} stats [${canon.join(', ')}]` };
    }
    const sorted = [...values].sort((a, b) => b - a);
    for (let i = 0; i < canon.length; i++) {
        if (sorted[i] !== canon[i]) {
            return {
                valid: false,
                reason: `${label} [${sorted.join(', ')}] does not match the canon array [${canon.join(', ')}] — `
                    + 'values may be assigned in any order, but each must be used exactly as many times '
                    + 'as it appears in the array',
            };
        }
    }
    return { valid: true };
}

/** Validate a creation main-stat assignment against LYRIAN_MAIN_STAT_ARRAY. */
export function validateCreationMainStats(stats: LyrianMainStats): LyrianCreationValidation {
    return validateStatArray(
        [stats.power, stats.focus, stats.agility, stats.toughness],
        LYRIAN_MAIN_STAT_ARRAY,
        'Main stats',
    );
}

/** Validate a creation sub-stat assignment against LYRIAN_SUB_STAT_ARRAY. */
export function validateCreationSubStats(stats: LyrianSubStats): LyrianCreationValidation {
    return validateStatArray(
        [stats.fitness, stats.cunning, stats.reason, stats.awareness, stats.presence],
        LYRIAN_SUB_STAT_ARRAY,
        'Sub stats',
    );
}

// ----------------------------------------------------------------------------
// RACE / ANCESTRY / UNIT TIER
// ----------------------------------------------------------------------------

/**
 * The 5 canon primary races (catalog: Human, Demon, Chimera, Fae, Youkai).
 * Lowercase ids match the catalog's ancestry.primaryRace values.
 */
export const LyrianPrimaryRaceSchema = z.enum(['human', 'demon', 'chimera', 'fae', 'youkai']);
export type LyrianPrimaryRaceName = z.infer<typeof LyrianPrimaryRaceSchema>;

/**
 * Combat unit tier (rulebook: "characters are divided into three types:
 * Bosses, Heroics and Grunts"; PCs are the fourth tier the engine tracks).
 * Matches P3.2's LyrianUnitTier (grunts: 2 AP / 1 RP).
 */
export const LyrianUnitTierSchema = z.enum(['pc', 'heroic', 'boss', 'grunt']);
export type LyrianUnitTier = z.infer<typeof LyrianUnitTierSchema>;

/**
 * The 10 canonical injuries in 1d10 roll order (rulebook: "Resolve
 * Character Injuries" — "Roll a 1d10 to determine which injury is
 * received"). Slugs drop the " Injury" suffix; the record's `name`
 * carries the display name ("Head Injury"). `type` maps 1:1 onto the
 * P3.2 derived-stats injury flags (headInjury, muscleInjury, ...).
 */
export const LYRIAN_INJURY_TYPES = [
    'main_hand',    // 1: main hand broken; drop what you hold after acting with it
    'muscle',       // 2: "You have 2 less RP."
    'spirit_circuit', // 3: no mana regeneration from food
    'off_hand',     // 4: off hand broken; drop what you hold after acting with it
    'leg',          // 5: movement speed -10
    'head',         // 6: "You receive 1 less AP on your turn."
    'wound',        // 7: +1 damage when you take damage; Evasion -2
    'eye',          // 8: sight-related checks -10; hit rate -3
    'laceration',   // 9: spending all AP in a turn -> 1d6 true damage
    'foot',         // 10: movement speed -5
] as const;
export const LyrianInjuryTypeSchema = z.enum(LYRIAN_INJURY_TYPES);
export type LyrianInjuryType = z.infer<typeof LyrianInjuryTypeSchema>;

/**
 * Structured injury record. `severity` tracks the rulebook's "injury of
 * varying levels" for repeated downed results; v0.13.3 does not enumerate
 * levels, so it stays optional.
 */
export const LyrianInjurySchema = z.object({
    id: z.guid(),
    type: LyrianInjuryTypeSchema,
    name: z.string().min(1),
    effect: z.string(),
    severity: z.number().int().min(1).optional(),
});
export type LyrianInjury = z.infer<typeof LyrianInjurySchema>;

export interface LyrianRaceAncestryValidation {
    valid: boolean;
    reason?: string;
    /** Set when the ancestry resolved to a canon Demon CLAN (race.clans)
     *  instead of an ancestry record — carries the canonical clan slug to
     *  persist (CW-A1: clans are sub-races for their primary race). */
    clan?: { slug: string; name: string };
}

/** Canonical slug for a Demon clan display name ('Aerial Mages' ->
 *  'aerial-mages'): the catalog slug convention — lowercase, non-alphanumeric
 *  runs collapsed to single hyphens, edges trimmed. */
export function lyrianClanSlug(clanName: string): string {
    return clanName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Resolve a race.clans entry by case/slug-insensitive name — 'saboteurs',
 *  'Saboteurs' and 'aerial-mages' all match their canon clan (CW-A1). */
export function findLyrianClan(
    race: LyrianPrimaryRace,
    query: string,
): { slug: string; name: string } | undefined {
    const normalized = normalizedLookup(query);
    if (!normalized) return undefined;
    for (const clan of race.clans ?? []) {
        if (normalizedLookup(clan) === normalized) {
            return { slug: lyrianClanSlug(clan), name: clan };
        }
    }
    return undefined;
}

/**
 * Validate an ancestry against the selected primary race using the runtime
 * catalog (rulebook: "Each subrace belongs to a primary race and you can
 * only pick a subrace that matches your primary race"). Human has no
 * ancestries at all; Demons have no ancestry RECORDS — their sub-races are
 * the canon clans on the race record (race.clans: Aerial Mages, Magical
 * Artillery, Saboteurs), matched case/slug-insensitively (CW-A1).
 */
export function validateRaceAncestryPairing(primaryRace: string, ancestry?: string): LyrianRaceAncestryValidation {
    const raceQuery = (primaryRace ?? '').trim();
    if (!raceQuery) {
        return { valid: false, reason: 'Primary race cannot be empty' };
    }
    const race = findLyrianPrimaryRace(raceQuery);
    if (!race) {
        return {
            valid: false,
            reason: `'${primaryRace}' is not a canon primary race (human, demon, chimera, fae, youkai)`,
        };
    }
    const ancestryQuery = (ancestry ?? '').trim();
    if (!ancestryQuery) {
        // No ancestry selected — always legal (Human/Demon never have one).
        return { valid: true };
    }
    const record = findLyrianAncestry(ancestryQuery);
    if (!record) {
        // Demon clans ride the race record (race.clans), not the ancestry
        // collection: 'saboteurs' / 'Aerial Mages' resolve on the Demon row.
        const clan = findLyrianClan(race, ancestryQuery);
        if (clan) {
            return { valid: true, clan };
        }
        return { valid: false, reason: `'${ancestry}' is not a canon ancestry` };
    }
    if (normalizedLookup(record.primaryRace) !== normalizedLookup(race.name)) {
        return {
            valid: false,
            reason: `Ancestry '${record.name}' belongs to ${record.primaryRace}, not ${race.name}`,
        };
    }
    return { valid: true };
}

// ----------------------------------------------------------------------------

export const CharacterSchema = z.object({
    id: z.string(),
    name: z.string()
        .min(1, 'Character name cannot be empty')
        .max(100, 'Character name cannot exceed 100 characters'),

    // =========================================================================
    // LEGACY 5e FIELDS — transitional compatibility for unmigrated Phase 5-11
    // callers. Optional + @deprecated; kept at P12.4: each field below still has live 5e-path readers or test pins.
    // =========================================================================

    /**
     * @deprecated 5e ability scores — Lyrian characters use mainStats/subStats. Kept at P12.4: 5e fallback paths read stats (inventory.repo getCapacity, stealth-perception/hearing mod fallbacks).
     */
    stats: z.object({
        str: z.number().int().min(0),
        dex: z.number().int().min(0),
        con: z.number().int().min(0),
        int: z.number().int().min(0),
        wis: z.number().int().min(0),
        cha: z.number().int().min(0),
    }).optional(),
    // H2-3: no floor — canon HP goes negative (Downed at 0 HP, Mortally
    // Wounded at -maxHp; RB L710, evaluateDownedState: hp <= -maxHp). The
    // characters table must persist that band, or every downing overshoot is
    // dropped by bare catches / crashes combat_manage:conclude. maxHp keeps
    // its floor.
    hp: z.number().int(),
    maxHp: z.number().int().min(0),
    /**
     * @deprecated 5e Armor Class — Lyrian uses derived Evasion/Guard. Kept at P12.4: combat-handlers.ts 5e attack resolution + character.repo persistence read it.
     */
    ac: z.number().int().min(0).optional(),
    /**
     * @deprecated 5e character level — Lyrian characters have NO character
     * level: power is EXP (current) + Spirit Core (total EXP spent), and
     * class progression is per-class (tier 1–3 unlock gate + internal class
     * levels 0–7 on the character_classes tracks). Legacy 5e XP-table rows
     * only. Kept at P12.4: character-manage.ts legacy XP-table path reads level.
     */
    level: z.number().int().min(1).optional(),
    xp: z.number().int().min(0).default(0).describe('Current experience points'),
    characterType: CharacterTypeSchema.optional().default('pc'),

    // PHASE-2: Social Hearing Mechanics - skill bonuses for opposed rolls
    perceptionBonus: z.number().int().optional().default(0)
        .describe('Proficiency bonus for Perception checks (WIS-based)'),
    stealthBonus: z.number().int().optional().default(0)
        .describe('Proficiency bonus for Stealth checks (DEX-based)'),

    // Spellcasting fields (CRIT-002/006)
    // Flexible character class - allows any string (standard D&D classes or custom like "Chronomancer")
    characterClass: z.string().optional().default('fighter'),
    race: z.string().optional().default('Human')
        .describe('Character race - any string allowed (Human, Elf, Dragonborn, Mousefolk...)'),
    subclass: SubclassSchema.optional(),
    /**
     * @deprecated 5e spell slots — Lyrian uses mana. Kept at P12.4: spell-validator slot validation + rest-manage long-rest restoration read it.
     */
    spellSlots: SpellSlotsSchema.optional(),
    /**
     * @deprecated 5e pact magic — Lyrian has no warlock patrons. Kept at P12.4: spell-validator.ts warlock pact-slot consumption reads it.
     */
    pactMagicSlots: PactMagicSlotsSchema.optional(), // Warlock only
    knownSpells: z.array(z.string()).optional().default([]),
    preparedSpells: z.array(z.string()).optional().default([]),
    cantripsKnown: z.array(z.string()).optional().default([]),
    maxSpellLevel: z.number().int().min(0).max(9).optional().default(0),
    spellcastingAbility: SpellcastingAbilitySchema.optional(),
    spellSaveDC: z.number().int().optional(),
    spellAttackBonus: z.number().int().optional(),
    concentratingOn: z.string().nullable().optional().default(null),
    activeSpells: z.array(z.string()).optional().default([]),
    conditions: z.array(z.object({
        name: z.string().describe('Condition name (e.g., Poisoned, Frightened)'),
        duration: z.number().int().optional().describe('Duration in rounds'),
        source: z.string().optional().describe('Source of the condition')
    })).optional().default([]),
    position: z.object({
        x: z.number(),
        y: z.number()
    }).optional(),

    // PHASE-1: Spatial Graph System - current room for spatial awareness
    currentRoomId: z.guid().optional()
        .describe('ID of the room the character is currently in'),

    // HIGH-007: Legendary creature fields
    /**
     * @deprecated 5e legendary actions — Lyrian bosses use extra AP/RP instead. Kept at P12.4: character.repo.ts persists all four legendary fields; npc-manage/engine legendary API read them.
     */
    legendaryActions: z.number().int().min(0).optional()
        .describe('Total legendary actions per round (usually 3)'),
    legendaryActionsRemaining: z.number().int().min(0).optional()
        .describe('Remaining legendary actions this round'),
    legendaryResistances: z.number().int().min(0).optional()
        .describe('Total legendary resistances per day (usually 3)'),
    legendaryResistancesRemaining: z.number().int().min(0).optional()
        .describe('Remaining legendary resistances'),
    hasLairActions: z.boolean().optional().default(false)
        .describe('Whether this creature can use lair actions on initiative 20'),

    // HIGH-002: Damage modifiers
    resistances: z.array(z.string()).optional().default([])
        .describe('Damage types that deal half damage (e.g., ["fire", "cold"])'),
    vulnerabilities: z.array(z.string()).optional().default([])
        .describe('Damage types that deal double damage'),
    immunities: z.array(z.string()).optional().default([])
        .describe('Damage types that deal no damage'),

    // §10.3 forward-compat: generalized resource pools.
    // Operator's attentional_capacity lives here (resourcePools.attentional_capacity).
    // Backwards-compatible — existing 5e characters keep spellSlots untouched.
    resourcePools: z.record(z.string(), z.object({
        current: z.number(),
        max: z.number(),
        lastRefilledAt: z.string().optional(),
    })).optional().default({}),

    // Skill and Save Proficiencies
    /**
     * @deprecated 5e skill proficiencies — Lyrian uses skills/expertises (schema/skills.ts). Kept at P12.4: character-manage.ts create/update input schemas wire it.
     */
    skillProficiencies: z.array(SkillProficiencySchema).optional().default([])
        .describe('Skills the character is proficient in'),
    /**
     * @deprecated 5e saving throw proficiencies — Lyrian uses the Toughness save bonus (RB L92/L172: save = 2d10+Toughness). Kept at P12.4: character-manage.ts create/update input schemas wire it.
     */
    saveProficiencies: z.array(SaveProficiencySchema).optional().default([])
        .describe('Saving throws the character is proficient in'),
    expertise: z.array(z.string()).optional().default([])
        .describe('Skills with double proficiency bonus (rogues, bards)'),
    armorProficiencies: z.array(z.string()).optional().default([])
        .describe('Armor categories the character is proficient with'),
    weaponProficiencies: z.array(z.string()).optional().default([])
        .describe('Weapons or weapon categories the character is proficient with'),
    toolProficiencies: z.array(z.string()).optional().default([])
        .describe('Tools the character is proficient with'),
    languages: z.array(z.string()).optional().default([])
        .describe('Languages the character can speak or understand'),
    currency: CurrencySchema.optional().prefault({})
        .describe('Character currency in Clim (Lyrian Chronicles)'),

    // Background and alignment — accepted by the schema but historically
    // dropped on persistence (no migration column) until the background/
    // alignment columns landed (storage/migrations.ts). The Bastion
    // world-brief-vs-tool-surface doc that recorded this was deleted in P1.13.
    background: z.string().optional()
        .describe('Character background (e.g. "Soldier", "Charlatan", "Folk Hero")'),
    alignment: z.string().optional()
        .describe('Character alignment (free-form string, e.g. "lawful_good", "chaotic_neutral")'),

    // ==========================================================================
    // LYRIAN CHRONICLES v0.13.3 — first-class character data (ADR-006)
    // =========================================================================
    // Creation-chosen fields (mainStats/subStats/primaryRace/ancestry/mana/
    // maxMana/skills/expertises) stay optional until a Lyrian creation flow
    // sets them; everything else carries a canon default so existing fixtures
    // and legacy rows keep parsing. Persistence columns land with P5.

    // Creation stats — validate assignments with validateCreationMainStats /
    // validateCreationSubStats (canon arrays [5,4,4,3] / [5,4,3,2,1]).
    mainStats: LyrianMainStatsSchema.optional(),
    subStats: LyrianSubStatsSchema.optional(),

    // Race & ancestry — validate pairings with validateRaceAncestryPairing.
    primaryRace: LyrianPrimaryRaceSchema.optional(),
    ancestry: z.string().optional()
        .describe('Ancestry (subrace) name/slug; must belong to primaryRace per the catalog'),

    // Unit tier & progression — THREE DISTINCT AXES, none of them a
    // character level:
    //  - unitTier: the combat unit type (Bosses/Heroics/Grunts/PCs);
    //  - exp + spiritCore: character POWER — Lyrian characters have no
    //    level system; EXP spent accumulates into the Spirit Core (9999
    //    spend cap until the Skybound Trial);
    //  - class progression (character_classes tracks, P4.1–P4.3): each
    //    class carries a TIER (1–3 — the unlock gate costing tier x 100 EXP
    //    + 1 IP) and internal class LEVELS (the ordered 0–7 ladder — "7
    //    levels of normal abilities", RB L132; level 7 = Mastered).
    //    Per-class, never character-wide (audit §1.3).
    unitTier: LyrianUnitTierSchema.optional().default('pc')
        .describe('Combat unit tier (rulebook: Bosses/Heroics/Grunts + PCs)'),
    spiritCore: z.number().int().min(0).optional().default(0)
        .describe('Total EXP spent (rulebook: "Your spirit core value is equal to your total EXP spent. It starts at 0.") — the Lyrian character power axis (no character level)'),
    exp: z.number().int().min(0).optional().default(0)
        .describe('Current EXP — the Lyrian "power level" (no level system; spent EXP accumulates into spiritCore)'),
    storedExp: z.number().int().min(0).max(1000).optional().default(0)
        .describe('EXP stored past the 9999 cap before Skybound ("up to a maximum of 1000 stored exp")'),
    skyboundCompleted: z.boolean().optional().default(false)
        .describe('Skybound Trial completed — unlocks spending EXP past 9999'),

    // Resources.
    mana: z.number().int().min(0).optional()
        .describe('Current mana (starting mana = 6 + Power; recovered by eating)'),
    maxMana: z.number().int().min(0).optional()
        .describe('Maximum mana (6 + Power, plus breakthroughs/class effects)'),
    tempHp: z.number().int().min(0).optional().default(0)
        .describe('Temporary HP (Rest interlude action grants +20% HP/Mana)'),
    tempMana: z.number().int().min(0).optional().default(0)
        .describe('Temporary mana (Rest interlude action grants +20% HP/Mana)'),
    interludePoints: z.number().int().min(0).optional().default(0)
        .describe('Interlude Points for interlude actions (do not carry over between interludes)'),
    errandPoints: z.number().int().min(0).optional().default(0)
        .describe('Errand Points — 1 gained per Interlude Point gained'),

    // Skills & expertises (P3.3 taxonomy; distinct from the legacy 5e
    // `expertise` string array above).
    skills: LyrianSkillsRecordSchema.optional()
        .describe('Lyrian skill points by skill id (missing skills read as 0)'),
    expertises: z.array(LyrianExpertiseSchema).optional()
        .describe('Lyrian expertises (skill + topic + invested points; +2 bonus per point)'),
    // RL-02: Elemental Mastery is flavor-only in v0.13.3 (RB L184-186) —
    // no hard gating; a GM ruling may gate elements, the engine does not.
    elementalMasteries: z.array(z.string()).optional().default([])
        .describe('Elemental damage types mastered (usually unlocked through classes; used by wands). Flavor-only in v0.13.3 (RB L184-186): mastery allows using the element with channeling weapons and minor non-combat tricks; gating is a GM ruling'),

    // Condition & burden tracking.
    injuries: z.array(LyrianInjurySchema).optional().default([])
        .describe('Injuries carried (1d10 table on downed; removed by a Recover interlude action)'),
    starvationLevel: z.number().int().min(0).optional().default(0)
        .describe('Days without food: -1/level to all main & sub stats, Burden Limit -5, lethal at toughness 0'),
    hasEatenForMana: z.boolean().optional().default(false)
        .describe('True once the eat-for-mana food use is spent (regains after a rest)'),
    astraCorruptionLevel: z.number().int().min(0).max(7).optional().default(0)
        .describe('Astra corruption stage 0-7 (stage 5 halves speed; 7 = replaced by a Fiend)'),
    burdenLimit: z.number().int().min(0).optional().default(10)
        .describe('Carrying limit (canon 10; -5 at any starvation level; over limit = Rooted)'),

    // Economy & creation pools.
    clim: z.number().int().min(0).optional().default(0)
        .describe('Clim carried (scalar mirror of currency.clim; ADR-006 Decision #2)'),
    creationBreakthroughExp: z.number().int().min(0).optional().default(0)
        .describe('Creation breakthrough EXP pool (canon: 300 at creation; unspent amount is removed after creation)'),

    // Discord player/owner tracking — multi-player Discord games need to know
    // who owns/plays each character. Optional + nullable; the export_character
    // / import_character snapshot carries them.
    ownerDiscordId: z.string().nullable().optional()
        .describe('Discord user ID (snowflake) of the player owning this character'),
    ownerDiscordName: z.string().nullable().optional()
        .describe('Discord display name / handle of the owning player (e.g. "Canin" or "@canin")'),

    // BM-A1: token visual identity — the encounter token's custom portrait,
    // color, and short label override. Optional + nullable; NULL means
    // "derive from the sheet defaults". The export_character /
    // import_character snapshot carries them.
    tokenImageUrl: z.string().nullable().optional()
        .describe('Custom portrait/token image URL for this character'),
    tokenColor: z.string().nullable().optional()
        .describe('Token color override (hex #RRGGBB, e.g. #3b82f6)'),
    tokenLabel: z.string().nullable().optional()
        .describe('Short token label override (1-4 chars, e.g. "KI", "HF")'),

    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
});

export type Character = z.infer<typeof CharacterSchema>;

export const NPCSchema = CharacterSchema.extend({
    factionId: z.string().optional(),
    behavior: z.string().optional(),
});

export type NPC = z.infer<typeof NPCSchema>;