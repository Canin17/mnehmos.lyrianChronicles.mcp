/**
 * LYRIAN CHRONICLES v0.13.3 — SPIRIT CORE SKILL CAP VALIDATOR (P3.4)
 *
 * Pure investment-cap validation for skill and expertise points, consumed by
 * character sheet validation and the MCP tool layer. "LLM describes, engine
 * validates" — nothing here touches the database or engine state.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * - "Skill cap:" (main skills): "The maximum amount of skill points you can
 *   put into a skill is 15 points. The maximum expertise points you can put
 *   into an expertise is 15 points (for a +15 bonus). When you reach 5k
 *   spirit core, this limit is increased by another 5 points. At Skybound
 *   tier (10k spirit core), this limit is removed. Any bonuses to skills,
 *   such as through presence concealment, items etc are not affected by
 *   this cap."
 * - "Artisan Skills: Cap": "This limit is 10 normal skill points and 10
 *   expertise points (for a +10 expertise bonus) in an expertise points. You
 *   may have 10 expertise points in multiple different expertise's if you
 *   wish..." — self-contained: NO Spirit Core scaling (the 5k/10k scaling
 *   lives in the main-skill "Skill cap:" section only; verified against
 *   rulebook-0.13.3.md).
 * - "Gathering Cap and Expertise": "Gathering skills have a max limit of 15
 *   skill points, but they have no possible expertises." — also
 *   self-contained: stays 15 at any Spirit Core, zero expertise allowed.
 * - "Skybound Trial": "to break past 9999 exp requires completing a
 *   'Skybound Trial'" — so the skyboundCompleted flag and the 10k Spirit
 *   Core threshold are the same canon gate; either signal removes the
 *   main-skill limit.
 */

import {
  getSkillCategory,
  type LyrianExpertise,
  type LyrianSkillCategory,
  type LyrianSkillId,
} from '../../schema/skills.js';

// ---------------------------------------------------------------------------
// Canon constants (rulebook-0.13.3.md)
// ---------------------------------------------------------------------------

/** Main-skill base cap: skill points AND expertise points ("Skill cap:"). */
export const MAIN_SKILL_CAP = 15;
/** "When you reach 5k spirit core, this limit is increased by another 5 points." */
export const MAIN_SKILL_CAP_SPIRIT_CORE_THRESHOLD = 5000;
export const MAIN_SKILL_CAP_SPIRIT_CORE_BONUS = 5;
/** "At Skybound tier (10k spirit core), this limit is removed." */
export const SKYBOUND_SPIRIT_CORE = 10000;
/** "Artisan Skills: Cap" — 10 normal + 10 expertise points, no SC scaling. */
export const ARTISAN_SKILL_CAP = 10;
export const ARTISAN_EXPERTISE_CAP = 10;
/** "Gathering Cap and Expertise" — 15 skill points, no expertises possible. */
export const GATHERING_SKILL_CAP = 15;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Investment caps for one skill category at a given Spirit Core.
 * `null` = uncapped (Skybound tier removes the main-skill limit). Gathering
 * `expertisePoints: 0` encodes "no possible expertises" — any expertise
 * investment on a gathering skill is rejected.
 */
export interface SkillCaps {
  skillPoints: number | null;
  expertisePoints: number | null;
}

/** One cap violation, with everything needed to act on it. */
export interface SkillAllocationError {
  skill: string;
  /** Set when the violation is about an expertise rather than the skill itself. */
  topic?: string;
  kind: 'skill-points' | 'expertise-points' | 'unknown-skill';
  /** Attempted investment (points). */
  points: number;
  /** Cap that applied (null for unknown-skill errors, which have no cap). */
  cap: number | null;
  /** Actionable message: identifies the skill (and topic), points and cap. */
  message: string;
}

export interface SkillAllocationInput {
  /** Invested skill points per skill id (partial record; missing skills = 0). */
  skills: Record<string, number>;
  /** Expertise investments ({ skill, topic, points }); same skill+topic entries merge. */
  expertises: readonly LyrianExpertise[];
  /** Total EXP spent — Spirit Core (starts at 0). */
  spiritCore: number;
  /** Skybound Trial completed (canonically implies Spirit Core >= 10000). */
  skyboundCompleted?: boolean;
  /**
   * External bonuses per skill id (items, abilities, classes, presence
   * concealment): "Any bonuses to skills ... are not affected by this cap."
   * Tracked separately from investment and never counted against the caps.
   */
  externalBonuses?: Record<string, number>;
}

export interface SkillAllocationResult {
  valid: boolean;
  errors: SkillAllocationError[];
  /** Caps that applied to each skill in the allocation (null = uncapped). */
  caps: Record<string, SkillCaps>;
  /** External bonuses echoed for separate tracking (they bypass the caps). */
  externalBonuses: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Caps
// ---------------------------------------------------------------------------

/**
 * Investment caps for a skill category at a given Spirit Core.
 *
 * - main: 15/15, +5/5 at Spirit Core >= 5000, uncapped (null) at Spirit Core
 *   >= 10000 or when the Skybound Trial is completed.
 * - artisan: 10/10 at any Spirit Core (self-contained rulebook cap).
 * - gathering: 15 skill points, 0 expertise at any Spirit Core.
 */
export function getSkillCap(
  category: LyrianSkillCategory,
  spiritCore: number,
  skyboundCompleted = false,
): SkillCaps {
  if (category === 'artisan') {
    return { skillPoints: ARTISAN_SKILL_CAP, expertisePoints: ARTISAN_EXPERTISE_CAP };
  }
  if (category === 'gathering') {
    return { skillPoints: GATHERING_SKILL_CAP, expertisePoints: 0 };
  }
  // Main skills — "Skill cap:" section. The Skybound Trial (breaking past
  // 9999 EXP) and the 10k Spirit Core threshold are the same canon gate;
  // either signal removes the limit.
  if (spiritCore >= SKYBOUND_SPIRIT_CORE || skyboundCompleted) {
    return { skillPoints: null, expertisePoints: null };
  }
  const bonus =
    spiritCore >= MAIN_SKILL_CAP_SPIRIT_CORE_THRESHOLD ? MAIN_SKILL_CAP_SPIRIT_CORE_BONUS : 0;
  return { skillPoints: MAIN_SKILL_CAP + bonus, expertisePoints: MAIN_SKILL_CAP + bonus };
}

// ---------------------------------------------------------------------------
// Allocation validation
// ---------------------------------------------------------------------------

/**
 * Topic normalization for expertise identity — same convention as
 * schema/skills.ts validateArtisanExpertise (case/punctuation-insensitive),
 * so "Swimming" and "swimming " are one expertise.
 */
export function normalizeExpertiseTopic(topic: string): string {
  return topic
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

interface ResolvedSkill {
  category: LyrianSkillCategory;
  caps: SkillCaps;
}

/**
 * Validate invested skill/expertise points against the Lyrian caps.
 *
 * - Main-skill caps scale with Spirit Core (15 -> 20 at 5k -> uncapped at
 *   Skybound 10k / skyboundCompleted); artisan (10/10) and gathering (15,
 *   zero expertise) caps are fixed.
 * - Duplicate entries for the same expertise (skill + normalized topic) are
 *   merged before capping: "The maximum expertise points you can put into an
 *   expertise is 15 points" is a per-expertise limit.
 * - External bonuses are tracked separately and bypass the investment caps;
 *   they are echoed back on the result and never affect validity.
 */
export function validateSkillAllocation(input: SkillAllocationInput): SkillAllocationResult {
  const {
    skills,
    expertises,
    spiritCore,
    skyboundCompleted = false,
    externalBonuses = {},
  } = input;

  const errors: SkillAllocationError[] = [];
  const caps: Record<string, SkillCaps> = {};

  // Resolve a skill id to its category + caps (memoized). Unknown ids are
  // reported by the callers as unknown-skill errors.
  const resolved: Record<string, ResolvedSkill | undefined> = {};
  const resolveSkill = (skillId: string): ResolvedSkill | undefined => {
    if (!(skillId in resolved)) {
      const category = getSkillCategory(skillId as LyrianSkillId);
      if (category) {
        const skillCaps = getSkillCap(category, spiritCore, skyboundCompleted);
        resolved[skillId] = { category, caps: skillCaps };
        caps[skillId] = skillCaps;
      } else {
        resolved[skillId] = undefined;
      }
    }
    return resolved[skillId];
  };

  const unknownSkillMessage = (skillId: string): string =>
    `${skillId}: not a known Lyrian skill id (21 main / 6 artisan / 4 gathering skills)`;

  // 1. Invested skill points vs per-skill caps.
  for (const [skillId, points] of Object.entries(skills)) {
    const skill = resolveSkill(skillId);
    if (!skill) {
      errors.push({ skill: skillId, kind: 'unknown-skill', points, cap: null, message: unknownSkillMessage(skillId) });
      continue;
    }
    if (skill.caps.skillPoints !== null && points > skill.caps.skillPoints) {
      const context =
        skill.category === 'main' ? `Spirit Core ${spiritCore}` : 'no Spirit Core scaling';
      errors.push({
        skill: skillId,
        kind: 'skill-points',
        points,
        cap: skill.caps.skillPoints,
        message: `${skillId}: ${points} invested skill points exceed the cap of ${skill.caps.skillPoints} (${skill.category} skill, ${context})`,
      });
    }
  }

  // 2. Expertise points: merge same skill+topic entries, then cap.
  const mergedExpertises = new Map<string, { skill: string; topic: string; points: number }>();
  for (const expertise of expertises) {
    const key = `${expertise.skill}\u0000${normalizeExpertiseTopic(expertise.topic)}`;
    const existing = mergedExpertises.get(key);
    if (existing) {
      existing.points += expertise.points;
    } else {
      mergedExpertises.set(key, { skill: expertise.skill, topic: expertise.topic, points: expertise.points });
    }
  }

  for (const { skill: skillId, topic, points } of mergedExpertises.values()) {
    const skill = resolveSkill(skillId);
    if (!skill) {
      errors.push({
        skill: skillId,
        topic,
        kind: 'unknown-skill',
        points,
        cap: null,
        message: unknownSkillMessage(skillId),
      });
      continue;
    }
    if (skill.category === 'gathering') {
      // "Gathering skills have a max limit of 15 skill points, but they have
      // no possible expertises."
      errors.push({
        skill: skillId,
        topic,
        kind: 'expertise-points',
        points,
        cap: 0,
        message: `${skillId} (${topic}): ${points} expertise points invested, but gathering skills have no possible expertises (cap 0)`,
      });
      continue;
    }
    const cap = skill.caps.expertisePoints;
    if (cap !== null && points > cap) {
      const context = skill.category === 'main' ? `, Spirit Core ${spiritCore}` : '';
      errors.push({
        skill: skillId,
        topic,
        kind: 'expertise-points',
        points,
        cap,
        message: `${skillId} (${topic}): ${points} expertise points exceed the cap of ${cap} (${skill.category} expertise${context})`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    caps,
    externalBonuses: { ...externalBonuses },
  };
}
