/**
 * LYRIAN CHRONICLES v0.13.3 — SKILL CHECK RESOLVER (P5.1)
 *
 * Pure skill check resolver for the Lyrian ruleset. "LLM describes, engine
 * validates" — nothing here touches the database or engine state.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * - "Choose Skills" / "How To Use Skills": "d20 + (Affiliated Sub Stat) +
 *   (Main Skill) + (Expertise)" — "Only 1 (the highest) expertise applies
 *   per roll." — "If the roll meets or exceeds the challenge rating then
 *   the challenge is cleared."
 * - Rank list: "10 = Initiate Task ... 15 = Professional Task ... 20 =
 *   Expert Task ... 25 = Specialist Task ... 30 = Master Task".
 * - "Expertise": "Any skill point added as expertise grants 2 points
 *   instead of 1." (getExpertiseBonus, schema/skills).
 * - "Astra corruption" table (level difference = area astra level - Astra
 *   Resistance): stage 3 "Character automatically fails all perception
 *   checks"; stage 4 "Character automatically fails all reason checks".
 *   Stage 2 "All primary stats -1" does not touch sub stats, so it never
 *   affects a skill check. Stages escalate cumulatively, so the auto-fails
 *   apply at >= 3 / >= 4.
 * - Starvation: -1 per level to the sub stat, floored at 0 (same rule as
 *   the P3.2 derived stats calculator).
 */

import {
  getAffiliatedSubStat,
  getExpertiseBonus,
  type LyrianExpertise,
  type LyrianSkillId,
  type LyrianSubStat,
} from '../../schema/skills.js';
import seedrandom from 'seedrandom';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/**
 * Canonical rank challenge-rating presets ("How To Use Skills": "Provided
 * is a list of ranks").
 */
export const LYRIAN_RANK_DC = {
  initiate: 10,
  professional: 15,
  expert: 20,
  specialist: 25,
  master: 30,
} as const;

/** Astra corruption auto-fail causes ("Astra corruption" table). */
export type LyrianSkillCheckAutoFail =
  /** Stage 3+: "Character automatically fails all perception checks". */
  | 'astra-stage-3-perception'
  /** Stage 4+: "Character automatically fails all reason checks". */
  | 'astra-stage-4-reason';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LyrianSkillCheckInput {
  /** Skill being checked (main, artisan or gathering). */
  skill: LyrianSkillId;
  /** Character's invested points in the skill (cap validation is P3.4). */
  skillPoints: number;
  /**
   * Character sub stat values (base, before starvation). The resolver picks
   * the skill's affiliated sub stat via getAffiliatedSubStat; artisan and
   * gathering skills have no affiliation and contribute 0.
   */
  subStats?: Partial<Record<LyrianSubStat, number>>;
  /**
   * Every expertise the character knows. Those whose skill matches are
   * candidates; only the single highest bonus applies per roll ("Only 1
   * (the highest) expertise applies per roll"), the rest are reported as
   * ignored. Ties go to the first-listed expertise (stable, like the
   * rules-math non-stacking dedup).
   */
  expertises?: LyrianExpertise[];
  /** Challenge rating the roll must meet or exceed (see LYRIAN_RANK_DC). */
  dc: number;
  /** Starvation level: -1 per level to the sub stat, floored at 0. */
  starvationLevel?: number;
  /**
   * Astra corruption stage (level difference = area astra level - Astra
   * Resistance). Stage 3+ auto-fails Perception; stage 4+ auto-fails
   * Reason-affiliated skills.
   */
  astraCorruptionLevel?: number;
  /** Flat situational modifiers (GM-granted bonuses/penalties). */
  situationalModifiers?: number;
  /** Optional active Lyrian condition IDs for canon-accurate advisory notes (e.g. blinded, stunned, petrified, sickened). */
  conditionIds?: readonly string[];
  /** Deterministic RNG seed (seedrandom); ignored when rollD20 is given. */
  seed?: string;
  /** Injectable d20 roller (1-20) for reproducible tests; overrides seed. */
  rollD20?: () => number;
  /** Injectable raw [0,1) roller (CombatRNG shape; engine.random()); used when
   *  rollD20 is absent. Beats seed so rolls ride the encounter stream. */
  random?: () => number;
}

/** One expertise as it applies to (or loses against) a roll. */
export interface LyrianSkillCheckExpertise {
  topic: string;
  /** Bonus applied: 2 per expertise point (rulebook: "Expertise"). */
  bonus: number;
}

export interface LyrianSkillCheckResult {
  /** d20 result (1-20). */
  roll: number;
  /** Effective affiliated sub stat (after starvation, floored at 0). */
  subStatBonus: number;
  /** Invested skill points. */
  skillPoints: number;
  /** The single highest matching expertise that applies (null if none). */
  appliedExpertise: LyrianSkillCheckExpertise | null;
  /** Matching expertises suppressed by the highest-only rule. */
  ignoredExpertises: LyrianSkillCheckExpertise[];
  /** Flat situational modifiers applied. */
  modifiers: number;
  /** roll + subStatBonus + skillPoints + applied expertise + modifiers. */
  total: number;
  /** Challenge rating. */
  dc: number;
  /** "meets or exceeds the challenge rating" — false when auto-failed. */
  success: boolean;
  /** total - dc. */
  margin: number;
  /** Astra corruption auto-fail cause, if any. */
  autoFailedReason: LyrianSkillCheckAutoFail | null;
  /** Canon-accurate advisory notes for active conditions on this check (present when non-empty). */
  conditionNotes?: string[];
  /** Natural 20. */
  critSuccess: boolean;
  /** Natural 1. */
  critFail: boolean;
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

function rollD20(input: LyrianSkillCheckInput): number {
  if (input.rollD20) return input.rollD20();
  if (input.random) return Math.floor(input.random() * 20) + 1;
  if (input.seed) return Math.floor(seedrandom(input.seed)() * 20) + 1;
  return Math.floor(Math.random() * 20) + 1;
}

/** Compute the passive bonus (sub stat - starvation + skill points + highest matching expertise) without rolling. */
export function computeSkillCheckBonus(input: {
  skill: LyrianSkillId;
  skillPoints: number;
  subStats?: Partial<Record<LyrianSubStat, number>>;
  expertises?: LyrianExpertise[];
  starvationLevel?: number;
}): {
  subStatBonus: number;
  skillPoints: number;
  appliedExpertise: LyrianSkillCheckExpertise | null;
  ignoredExpertises: LyrianSkillCheckExpertise[];
  totalBonus: number;
} {
  const subStat = getAffiliatedSubStat(input.skill);
  const baseSubStat = subStat ? input.subStats?.[subStat] ?? 0 : 0;
  const starvationLevel = Math.max(0, input.starvationLevel ?? 0);
  const subStatBonus = Math.max(0, baseSubStat - starvationLevel);
  const matching = (input.expertises ?? []).filter((expertise) => expertise.skill === input.skill);
  const entries: LyrianSkillCheckExpertise[] = matching.map((expertise) => ({
    topic: expertise.topic,
    bonus: getExpertiseBonus(expertise.points),
  }));
  let appliedIndex = -1;
  for (let i = 0; i < entries.length; i += 1) {
    if (appliedIndex === -1 || entries[i].bonus > entries[appliedIndex].bonus) {
      appliedIndex = i;
    }
  }
  const appliedExpertise = appliedIndex === -1 ? null : entries[appliedIndex];
  const ignoredExpertises = entries.filter((_, index) => index !== appliedIndex);
  return {
    subStatBonus,
    skillPoints: input.skillPoints,
    appliedExpertise,
    ignoredExpertises,
    totalBonus: subStatBonus + input.skillPoints + (appliedExpertise?.bonus ?? 0),
  };
}

export function resolveSkillCheck(input: LyrianSkillCheckInput): LyrianSkillCheckResult {
  const subStat = getAffiliatedSubStat(input.skill);
  const { subStatBonus, appliedExpertise, ignoredExpertises, totalBonus } = computeSkillCheckBonus({
    skill: input.skill,
    skillPoints: input.skillPoints,
    subStats: input.subStats,
    expertises: input.expertises,
    starvationLevel: input.starvationLevel,
  });

  // Astra corruption auto-fails (cumulative stages: >= 3 perception,
  // >= 4 reason-affiliated). Perception is awareness-affiliated, so the
  // two causes can never fire on the same skill.
  const astraLevel = Math.max(0, input.astraCorruptionLevel ?? 0);
  let autoFailedReason: LyrianSkillCheckAutoFail | null = null;
  if (astraLevel >= 3 && input.skill === 'perception') {
    autoFailedReason = 'astra-stage-3-perception';
  } else if (astraLevel >= 4 && subStat === 'reason') {
    autoFailedReason = 'astra-stage-4-reason';
  }

  // Canon-accurate condition advisory notes (without inventing non-canon sub-stat penalties).
  const conditionNotes: string[] = [];
  const conds = new Set((input.conditionIds ?? []).map((c) => c.trim().toLowerCase()));
  if (conds.has('petrified')) conditionNotes.push('Petrified: character cannot act.');
  if (conds.has('stun')) conditionNotes.push('Stunned: AP/RP set to 0 — check whether this action is permitted.');
  if (conds.has('blinded') && input.skill === 'perception') {
    conditionNotes.push('Blinded: sight-based Perception checks cannot locate hidden targets without non-visual senses.');
  }
  if (conds.has('sickened')) {
    conditionNotes.push('Sickened: lowers main stats (Power/Focus/Agility/Toughness) by 1 — Sub-Stat skill checks are unaffected.');
  }

  const roll = rollD20(input);
  const modifiers = input.situationalModifiers ?? 0;
  const total = roll + totalBonus + modifiers;

  const result: LyrianSkillCheckResult = {
    roll,
    subStatBonus,
    skillPoints: input.skillPoints,
    appliedExpertise,
    ignoredExpertises,
    modifiers,
    total,
    dc: input.dc,
    success: autoFailedReason === null && total >= input.dc,
    margin: total - input.dc,
    autoFailedReason,
    critSuccess: roll === 20,
    critFail: roll === 1,
  };
  if (conditionNotes.length > 0) {
    result.conditionNotes = conditionNotes;
  }
  return result;
}