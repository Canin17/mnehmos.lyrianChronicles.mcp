/**
 * LYRIAN CHRONICLES v0.13.3 — PRESSURED TASK CHALLENGE ENGINE (P5.2)
 *
 * Pure state machine for Pressured Task Challenges. "LLM describes, engine
 * validates" — no database, no engine state; every transition returns a new
 * state object and never mutates its input.
 *
 * Canon (rulebook-0.13.3.md § "How to use Skills (Pressured Task
 * Challenge)"):
 *
 * - "The GM gives the task 'Challenge HP'."
 * - Players use relevant skills per "d20 + (Affiliated Sub Stat) + (Main
 *   Skill) + (Expertise)"; "The total is subtracted from the Challenge HP.
 *   When the Challenge HP reaches zero then the task is cleared." The roll
 *   itself is resolved by the P5.1 skill check resolver; this engine only
 *   tracks the subtraction, so contributions arrive with their total.
 * - "The task is also cleared if any threats are cleared and the party has
 *   unlimited time to perform the task. In this case the GM chooses an
 *   amount of time to advance in game for the task to clear." — instant
 *   clear: no HP is subtracted, the GM advances the clock instead.
 *
 * Design notes:
 * - A contribution's damageDealt is the portion of the roll total actually
 *   subtracted (min(rollTotal, remainingHp)): overkill past zero is wasted,
 *   so the two fields diverge exactly on overkill rolls.
 * - failureReason is an engine addition beyond the minimum state shape:
 *   failPressuredTask takes a reason, so the state records it.
 */

import type { LyrianSkillId } from '../../schema/skills.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LyrianPressuredTaskStatus = 'active' | 'cleared' | 'failed';

/** One player's skill check against the task, as recorded on the state. */
export interface LyrianPressuredTaskContribution {
  actorId: string;
  skill: LyrianSkillId;
  /** Full skill check total (d20 + sub stat + skill + expertise). */
  rollTotal: number;
  /** Portion actually subtracted from Challenge HP (overkill is wasted). */
  damageDealt: number;
  note?: string;
}

export interface LyrianPressuredTaskState {
  id: string;
  name: string;
  /** The GM-set Challenge HP (rulebook: "The GM gives the task 'Challenge HP'"). */
  challengeHp: number;
  remainingHp: number;
  status: LyrianPressuredTaskStatus;
  contributions: LyrianPressuredTaskContribution[];
  /** Are threats still engaged? Cleared threats + unlimited time = instant clear. */
  threatsPresent: boolean;
  /** Can the party take unlimited time on the task? */
  unlimitedTime: boolean;
  /** Why failPressuredTask was called; null while not failed. */
  failureReason: string | null;
}

export interface LyrianPressuredTaskInput {
  id: string;
  name: string;
  challengeHp: number;
  /** Defaults to true — a pressured task starts under threat. */
  threatsPresent?: boolean;
  /** Defaults to false — time pressure is the point of a pressured task. */
  unlimitedTime?: boolean;
}

/** A player's check as passed to applyPressuredTaskCheck; damageDealt is derived. */
export interface LyrianPressuredTaskCheckInput {
  actorId: string;
  skill: LyrianSkillId;
  rollTotal: number;
  note?: string;
}

/** Current threat/time situation, as declared by the GM. */
export interface LyrianPressuredTaskInstantClearInput {
  threatsPresent: boolean;
  unlimitedTime: boolean;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Instant clear (rulebook): "The task is also cleared if any threats are
 * cleared and the party has unlimited time to perform the task." Records the
 * given situation on the state; terminal states stay terminal.
 */
export function checkInstantClear(
  state: LyrianPressuredTaskState,
  conditions: LyrianPressuredTaskInstantClearInput,
): LyrianPressuredTaskState {
  const next: LyrianPressuredTaskState = {
    ...state,
    threatsPresent: conditions.threatsPresent,
    unlimitedTime: conditions.unlimitedTime,
  };
  if (state.status === 'active' && !conditions.threatsPresent && conditions.unlimitedTime) {
    next.status = 'cleared';
  }
  return next;
}

/** Initialize a task: remainingHp = challengeHp, or instant clear if safe. */
export function createPressuredTask(input: LyrianPressuredTaskInput): LyrianPressuredTaskState {
  const state: LyrianPressuredTaskState = {
    id: input.id,
    name: input.name,
    challengeHp: input.challengeHp,
    remainingHp: input.challengeHp,
    status: 'active',
    contributions: [],
    threatsPresent: input.threatsPresent ?? true,
    unlimitedTime: input.unlimitedTime ?? false,
    failureReason: null,
  };
  return checkInstantClear(state, {
    threatsPresent: state.threatsPresent,
    unlimitedTime: state.unlimitedTime,
  });
}

/**
 * Apply one player's skill check: "The total is subtracted from the Challenge
 * HP. When the Challenge HP reaches zero then the task is cleared." Overkill
 * past zero is wasted (remainingHp clamps at 0). Rejects terminal tasks.
 */
export function applyPressuredTaskCheck(
  state: LyrianPressuredTaskState,
  contribution: LyrianPressuredTaskCheckInput,
): LyrianPressuredTaskState {
  if (state.status !== 'active') {
    throw new Error(`Pressured task ${state.id} is already ${state.status}`);
  }
  // Ponytail #20: a negative roll must never ADD Challenge HP — canon
  // subtracts ("The total is subtracted from the Challenge HP").
  const damageDealt = Math.min(Math.max(0, contribution.rollTotal), state.remainingHp);
  const remainingHp = state.remainingHp - damageDealt;
  return {
    ...state,
    remainingHp: Math.max(0, remainingHp),
    status: remainingHp <= 0 ? 'cleared' : state.status,
    contributions: [...state.contributions, { ...contribution, damageDealt }],
  };
}

/** Mark the task failed (timer ran out, threats forced abandonment). */
export function failPressuredTask(
  state: LyrianPressuredTaskState,
  reason?: string,
): LyrianPressuredTaskState {
  if (state.status !== 'active') {
    throw new Error(`Pressured task ${state.id} is already ${state.status}`);
  }
  return { ...state, status: 'failed', failureReason: reason ?? null };
}