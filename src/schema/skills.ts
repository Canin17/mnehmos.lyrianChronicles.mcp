/**
 * LYRIAN CHRONICLES v0.13.3 — SKILL TAXONOMY
 *
 * Canonical skill categories for the Lyrian ruleset (ADR-006 clean break from 5e):
 * - 21 main skills, each affiliated with one of the 5 sub stats
 *   (Fitness, Cunning, Reason, Awareness, Presence)
 * - 6 artisan skills with restricted expertise domains
 * - 4 gathering skills (capped, no expertises)
 *
 * Canon: rulebook-0.13.3.md — "Skills" (Main Skills List, Artisan Skills,
 * Gathering Cap and Expertise) and character creation step 5 "Choose Skills".
 * Skill check: `d20 + (Affiliated Sub Stat) + (Main Skill) + (Expertise)`.
 * "Any skill point added as expertise grants 2 points instead of 1."
 * Caps: 15 skill points (+5 at Spirit Core 5k, removed at Skybound 10k);
 * artisan skills cap at 10 normal + 10 expertise points; gathering caps at 15.
 *
 * @module schema/skills
 */

import { z } from 'zod';
import { LYRIAN_WEAPON_GROUP_IDS } from '../engine/lyrian/weapons.js';

// ============================================================================
// SUB STATS
// ============================================================================

/**
 * The 5 sub stats (rulebook: "Sub Stats" — each affects a set of main skills).
 */
export const LYRIAN_SUB_STATS = ['fitness', 'cunning', 'reason', 'awareness', 'presence'] as const;
export const LyrianSubStatSchema = z.enum(LYRIAN_SUB_STATS);
export type LyrianSubStat = z.infer<typeof LyrianSubStatSchema>;

// ============================================================================
// MAIN SKILLS (21)
// ============================================================================

/**
 * The 21 main skills (rulebook: "Main Skills List"). Note: Lyrian has no
 * Persuasion, Diplomacy, Haggling, Investigation, Nature, Acrobatics or Arcana;
 * Common Knowledge expertise is called Expert Knowledge.
 */
export const LYRIAN_MAIN_SKILLS = [
  // Fitness
  'athletics', 'riding',
  // Cunning
  'deception', 'roguecraft', 'stealth',
  // Reason
  'artifice', 'appraise', 'common_knowledge', 'flight', 'history',
  'linguistics', 'magic', 'medicine', 'religion',
  // Awareness
  'animal_husbandry', 'insight', 'perception', 'survival',
  // Presence
  'art', 'intimidation', 'negotiation',
] as const;
export const LyrianMainSkillSchema = z.enum(LYRIAN_MAIN_SKILLS);
export type LyrianMainSkill = z.infer<typeof LyrianMainSkillSchema>;

/**
 * Main skill -> parent sub stat (rulebook: each sub stat header lists the
 * main skills it affects; counts 2/3/9/4/3 = 21).
 */
export const LYRIAN_MAIN_SKILL_SUBSTAT: Record<LyrianMainSkill, LyrianSubStat> = {
  athletics: 'fitness',
  riding: 'fitness',
  deception: 'cunning',
  roguecraft: 'cunning',
  stealth: 'cunning',
  artifice: 'reason',
  appraise: 'reason',
  common_knowledge: 'reason',
  flight: 'reason',
  history: 'reason',
  linguistics: 'reason',
  magic: 'reason',
  medicine: 'reason',
  religion: 'reason',
  animal_husbandry: 'awareness',
  insight: 'awareness',
  perception: 'awareness',
  survival: 'awareness',
  art: 'presence',
  intimidation: 'presence',
  negotiation: 'presence',
};

// ============================================================================
// ARTISAN SKILLS (6)
// ============================================================================

/**
 * Artisan skills — used by gathering and crafting classes; not selectable by
 * normal skill picks unless explicitly mentioned (rulebook: "Artisan Skills").
 * Names follow the rulebook expertise headings (class ids: blacksmith,
 * alchemist, farmer, carpenter, armorsmith, artificer).
 */
export const LYRIAN_ARTISAN_SKILLS = [
  'blacksmith', 'alchemist', 'farmer', 'carpenter', 'armorsmithing', 'artificer',
] as const;
export const LyrianArtisanSkillSchema = z.enum(LYRIAN_ARTISAN_SKILLS);
export type LyrianArtisanSkill = z.infer<typeof LyrianArtisanSkillSchema>;

/**
 * Valid expertise domains per artisan skill (rulebook: "Artisan Skills:
 * Expertise" — artisan skills have stricter expertise restrictions than
 * main skills). Topics are slugified rulebook domain names.
 *
 * - Blacksmith: "Each weapon group can be an expertise. If you choose a
 *   weapon group for your expertise, it applies to both one-handed and
 *   two-handed variants" (RB L328) — all 31 weapon groups from
 *   LYRIAN_WEAPON_GROUPS (the 1H/2H-variant semantics attach to the group)
 *   plus "tool expertise, letting you expertise in every type of tool you
 *   can make" (the umbrella topics). Artisan Weapon expertise works on all
 *   artisan weapons (the artisan_weapons umbrella).
 * - Alchemist: "Flasks, Elixirs, Potions, Poisons and Salves".
 * - Farmer: "Food, Alchemy units and Herbs".
 * - Carpenter: "Bows, crossbows, staves, wands, slings whips and buildings".
 * - Armorsmithing: "Clothing, Light Armor, Medium Armor, Heavy armor, Shields".
 * - Artificer: "Pistol, Shotgun, Musket, Sniper Rifle, Airships, Weapon
 *   Artifice, Assist Artifice, Basic Artifice".
 */
export const ARTISAN_EXPERTISE_DOMAINS: Record<LyrianArtisanSkill, readonly string[]> = {
  blacksmith: [
    // RB L328: "Each weapon group can be an expertise. If you choose a
    // weapon group for your expertise, it applies to both one-handed and
    // two-handed variants." — all 31 groups from LYRIAN_WEAPON_GROUPS,
    // plus the five category umbrellas and tool expertise.
    ...LYRIAN_WEAPON_GROUP_IDS,
    'melee_weapons', 'ranged_weapons', 'specialized_weapons',
    'channeling_weapons', 'artisan_weapons', 'tools',
  ],
  alchemist: ['flasks', 'elixirs', 'potions', 'poisons', 'salves'],
  farmer: ['food', 'alchemy_units', 'herbs'],
  carpenter: ['bows', 'crossbows', 'staves', 'wands', 'slings', 'whips', 'buildings'],
  armorsmithing: ['clothing', 'light_armor', 'medium_armor', 'heavy_armor', 'shields'],
  artificer: [
    'pistol', 'shotgun', 'musket', 'sniper_rifle', 'airships',
    'weapon_artifice', 'assist_artifice', 'basic_artifice',
  ],
};

// ============================================================================
// GATHERING SKILLS (4)
// ============================================================================

/**
 * Gathering skills — cap 15 skill points, "no possible expertises" (rulebook:
 * "Gathering Cap and Expertise"). Canon activities: mining, woodcutting and
 * plant gathering (rulebook: Node Listings T1) plus trapping (Trapper class,
 * interlude "Gather" action). Note: class data also names "Foraging"
 * (Forager/Botanist) — not listed here per the P3.3 task scope.
 */
export const LYRIAN_GATHERING_SKILLS = ['mining', 'woodcutting', 'plant_gathering', 'trapping'] as const;
export const LyrianGatheringSkillSchema = z.enum(LYRIAN_GATHERING_SKILLS);
export type LyrianGatheringSkill = z.infer<typeof LyrianGatheringSkillSchema>;

// ============================================================================
// SKILL IDS & CATEGORIES
// ============================================================================

/** Any Lyrian skill id: main, artisan or gathering. */
export const LyrianSkillIdSchema = z.union([
  LyrianMainSkillSchema,
  LyrianArtisanSkillSchema,
  LyrianGatheringSkillSchema,
]);
export type LyrianSkillId = z.infer<typeof LyrianSkillIdSchema>;

export const LyrianSkillCategorySchema = z.enum(['main', 'artisan', 'gathering']);
export type LyrianSkillCategory = z.infer<typeof LyrianSkillCategorySchema>;

const CATEGORY_BY_SKILL: Record<LyrianSkillId, LyrianSkillCategory> = {
  athletics: 'main', riding: 'main',
  deception: 'main', roguecraft: 'main', stealth: 'main',
  artifice: 'main', appraise: 'main', common_knowledge: 'main', flight: 'main',
  history: 'main', linguistics: 'main', magic: 'main', medicine: 'main', religion: 'main',
  animal_husbandry: 'main', insight: 'main', perception: 'main', survival: 'main',
  art: 'main', intimidation: 'main', negotiation: 'main',
  blacksmith: 'artisan', alchemist: 'artisan', farmer: 'artisan',
  carpenter: 'artisan', armorsmithing: 'artisan', artificer: 'artisan',
  mining: 'gathering', woodcutting: 'gathering', plant_gathering: 'gathering', trapping: 'gathering',
};

/** Category of a skill id ('main' | 'artisan' | 'gathering'). */
export function getSkillCategory(skillId: LyrianSkillId): LyrianSkillCategory {
  return CATEGORY_BY_SKILL[skillId];
}

/**
 * Parent sub stat of a main skill. Artisan and gathering skills have no sub
 * stat affiliation (rulebook: sub stats "affect the main skills"; gathering
 * checks are `d10 + Gathering Skill + Modifiers`).
 */
export function getAffiliatedSubStat(skillId: LyrianSkillId): LyrianSubStat | undefined {
  return (LYRIAN_MAIN_SKILL_SUBSTAT as Partial<Record<LyrianSkillId, LyrianSubStat>>)[skillId];
}

// ============================================================================
// SKILL POINTS RECORD
// ============================================================================

/**
 * Character skill points: skill id -> points (int >= 0).
 *
 * shortcut: zod v4 `z.record()` with enum/union keys requires EVERY key, so
 * this uses `z.partialRecord` — a partial map where missing skills read as 0
 * (players only spend points on skills they choose). Upgrade to a full record
 * if a phase ever needs every skill materialized.
 */
export const LyrianSkillsRecordSchema = z.partialRecord(LyrianSkillIdSchema, z.number().int().min(0));
export type LyrianSkillsRecord = z.infer<typeof LyrianSkillsRecordSchema>;

// ============================================================================
// EXPERTISE
// ============================================================================

/**
 * An expertise: a specific topic within a skill (rulebook: "The player chooses
 * a more specific skill within the main skills (ex: Survival, Forests)").
 * `points` are skill points invested as expertise; each grants +2 bonus.
 */
export const LyrianExpertiseSchema = z.object({
  skill: LyrianSkillIdSchema,
  topic: z.string().min(1, 'Expertise topic cannot be empty'),
  points: z.number().int().min(1),
});
export type LyrianExpertise = z.infer<typeof LyrianExpertiseSchema>;

/** Expertise bonus: "Any skill point added as expertise grants 2 points instead of 1." */
export function getExpertiseBonus(points: number): number {
  return points * 2;
}

export interface ExpertiseValidation {
  valid: boolean;
  reason?: string;
}

/**
 * Validate an expertise against its skill's canon rules:
 * - main skills: open-ended topic list (rulebook gives examples only) -> valid
 * - artisan skills: topic must be in ARTISAN_EXPERTISE_DOMAINS (topics are
 *   matched slug-normalized, e.g. "Light Armor" -> light_armor)
 * - gathering skills: "no possible expertises" -> invalid
 */
export function validateArtisanExpertise(expertise: LyrianExpertise): ExpertiseValidation {
  const category = getSkillCategory(expertise.skill);
  if (category === 'gathering') {
    return { valid: false, reason: 'Gathering skills have no possible expertises (rulebook: Gathering Cap and Expertise)' };
  }
  if (category === 'main') {
    return { valid: true };
  }
  const domains = ARTISAN_EXPERTISE_DOMAINS[expertise.skill as LyrianArtisanSkill] ?? [];
  const topic = expertise.topic
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!domains.includes(topic)) {
    return { valid: false, reason: `'${expertise.topic}' is not a valid expertise domain for ${expertise.skill}` };
  }
  return { valid: true };
}