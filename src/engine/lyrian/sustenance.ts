/**
 * LYRIAN CHRONICLES v0.13.3 — FOOD & STARVATION (P9.2)
 *
 * Pure rules encoding for sustenance: eating food to recover mana, the daily
 * food requirement, and the starvation ladder. "LLM describes, engine
 * validates" — nothing here touches the database or engine state; every
 * transition returns a new state object and never mutates its input.
 *
 * Canon (rulebook-0.13.3.md § "Food and Rest", L1496-1514):
 *
 * - "To regain mana, a character needs to consume food. ... You can eat one
 *   food item to recover mana at any time, and you regain the ability to eat
 *   for mana after you've rested." (L1506)
 * - "1 Mana: A small snack, Meager Meals 2 Mana: A basic meal or rations
 *   3 Mana: A well cooked gourmet meal 4 Mana: Legendary food prepared by a
 *   master with the finest ingredients." (L1508)
 * - "A rest usually takes 8 hours..." (L1500); the Rest phase regains "their
 *   ability to regain Mana from food" (L1594).
 *
 * Canon (§ injury table, L941):
 * - "Spirit Circuit Injury: You do not regenerate mana from food." — the
 *   permanent block on eat-for-mana, checked against LYRIAN_INJURY_TYPES
 *   (src/schema/character.ts).
 *
 * Canon (§ "Starvation:", L1516-1522):
 *
 * - "If a character doesn't eat a sufficient amount (At least 40 food units
 *   or a ration per day) for a day, they begin to suffer the effects of
 *   starvation. For each day that you don't eat, you suffer a level of
 *   starvation on the next day." (L1520)
 * - "When you have a level of starvation, your Burden Limit is reduced by 5
 *   and travel speed is decreased by 25%. Furthermore, each level of
 *   starvation reduces all your primary and secondary stats by 1. If this
 *   reduces, your toughness to 0, the effects of starvation become lethal on
 *   the next day. After another day of not eating, you suffer a mortal wound."
 *   (L1522)
 *
 * Design notes:
 * - "Meager Meals" shares the 1-mana tier with "A small snack" (same L1508
 *   sentence), so `meager` is encoded alongside `snack`.
 * - Eating RESETS starvation to 0: the rulebook only gives the accumulation
 *   rule ("for each day that you don't eat, you suffer a level"), and the
 *   character schema describes `starvationLevel` as "Days without food" —
 *   a fed day ends the count.
 * - Food units are deducted before rations ("40 food units OR a ration");
 *   rations are the compact preserved fallback and stay untouched when bulk
 *   food suffices.
 * - `effectiveToughness` floors at 0, matching P3.2 derived-stats and the
 *   character schema ("Base stats floor at 0, never negative").
 * - `mortallyWounded` is derived from the INCOMING state ("After ANOTHER day
 *   of not eating"): toughness already at 0 entering the day + the day still
 *   goes unfed. The 4-field signature carries everything needed; no extra
 *   flags are stored on the character.
 * - The `penalties` block is a per-day summary for handlers. P3.2
 *   computeLyrianDerivedStats remains the source of truth for stat/burden
 *   application; travel speed -25% is reported here because P3.2 deliberately
 *   keeps starvation out of the speed formula.
 * - Handler wiring (rest-manage / character-manage / travel) is Phase 9;
 *   this module is pure engine.
 */

import { LYRIAN_INJURY_TYPES, type LyrianInjuryType } from '../../schema/character.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/**
 * Mana recovered per food quality — rulebook-0.13.3.md L1508:
 * "1 Mana: A small snack, Meager Meals 2 Mana: A basic meal or rations
 *  3 Mana: A well cooked gourmet meal 4 Mana: Legendary food prepared by a
 *  master with the finest ingredients."
 */
export const LYRIAN_FOOD_MANA_RECOVERY = {
  snack: 1,
  meager: 1,
  basic: 2,
  ration: 2,
  gourmet: 3,
  legendary: 4,
} as const;

export type LyrianFoodTier = keyof typeof LYRIAN_FOOD_MANA_RECOVERY;

/** "At least 40 food units or a ration per day" (L1520). */
export const LYRIAN_DAILY_FOOD_UNITS = 40;

/** "your Burden Limit is reduced by 5" at ANY starvation level > 0 (L1522). */
export const LYRIAN_STARVATION_BURDEN_PENALTY = 5;

/** "travel speed is decreased by 25%" at any starvation level (L1522). */
export const LYRIAN_STARVATION_TRAVEL_SPEED_PENALTY = 0.25;

/** "each level of starvation reduces all your primary and secondary stats by 1" (L1522). */
export const LYRIAN_STARVATION_STAT_PENALTY_PER_LEVEL = 1;

/** "A rest usually takes 8 hours" (L1500). */
export const LYRIAN_REST_HOURS = 8;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Carried injury, structural subset of LyrianInjury (P3.1) so full records
 * pass through without the engine re-declaring id/name/effect.
 */
export interface LyrianSustenanceInjury {
  readonly type: LyrianInjuryType;
}

export interface LyrianEatFoodForManaInput {
  currentMana: number;
  maxMana: number;
  foodTier: LyrianFoodTier;
  /** True once the eat-for-mana use is spent this rest (L1506). */
  hasEatenForMana: boolean;
  /**
   * Carried injuries; "Spirit Circuit Injury: You do not regenerate mana from
   * food." (L941) blocks the recovery entirely.
   */
  injuries?: readonly LyrianSustenanceInjury[];
}

export interface LyrianEatFoodForManaResult {
  success: boolean;
  reason: 'already_eaten_for_mana' | 'spirit_circuit_injury' | null;
  /** Mana actually recovered (clamped at maxMana); 0 when rejected. */
  manaRecovered: number;
  /** currentMana after recovery; unchanged when rejected. */
  currentMana: number;
  /** True once the use is spent — set on success, echoed when rejected. */
  hasEatenForMana: boolean;
}

export interface LyrianAdvanceDaySustenanceInput {
  foodUnitsAvailable: number;
  rationsAvailable: number;
  /** Starvation level carried INTO the day (days already without food). */
  starvationLevel: number;
  /** Base Toughness before the per-level starvation reduction. */
  baseToughness: number;
}

export interface LyrianStarvationPenalties {
  /** Burden Limit reduction: 5 at any level > 0, else 0. */
  burdenLimitReduction: number;
  /** Travel speed multiplier: 0.75 at any level > 0, else 1. */
  travelSpeedMultiplier: number;
  /** Flat reduction applied to EVERY main & sub stat (-1 per level). */
  statPenaltyPerStat: number;
}

export interface LyrianAdvanceDaySustenanceResult {
  /** True when the day's food requirement (40 units or a ration) was met. */
  ate: boolean;
  foodUnitsRemaining: number;
  rationsRemaining: number;
  /** 0 after a fed day; incoming + 1 after a starved day (L1520). */
  starvationLevel: number;
  /** max(0, baseToughness - starvationLevel) — P3.2 floors stats at 0. */
  effectiveToughness: number;
  /** Toughness at 0: "the effects of starvation become lethal on the next day" (L1522). */
  lethalWarning: boolean;
  /** "After another day of not eating, you suffer a mortal wound." (L1522). */
  mortallyWounded: boolean;
  /** Per-day penalty summary for handlers (see design notes). */
  penalties: LyrianStarvationPenalties;
}

/** State carrying the eat-for-mana use flag (Character has both fields). */
export interface LyrianRestEatingState {
  hasEatenForMana: boolean;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Eat one food item to recover mana: "You can eat one food item to recover
 * mana at any time, and you regain the ability to eat for mana after you've
 * rested." (L1506). Recovery is the tier's mana value clamped at maxMana;
 * the use is spent (hasEatenForMana = true) even when recovery is 0 at full
 * mana. Spirit Circuit Injury ("You do not regenerate mana from food.",
 * L941) blocks the recovery outright and outranks the per-rest usage check —
 * an injured character can never spend the use, so reporting "already eaten"
 * would be misleading.
 */
export function eatFoodForMana(input: LyrianEatFoodForManaInput): LyrianEatFoodForManaResult {
  const { currentMana, maxMana, foodTier, hasEatenForMana } = input;
  const injuries = input.injuries ?? [];

  if (!(foodTier in LYRIAN_FOOD_MANA_RECOVERY)) {
    throw new Error(
      `Unknown food tier '${foodTier}' (expected one of ` +
        `${Object.keys(LYRIAN_FOOD_MANA_RECOVERY).join(', ')}).`,
    );
  }
  for (const injury of injuries) {
    if (!LYRIAN_INJURY_TYPES.includes(injury.type)) {
      throw new Error(
        `Unknown injury type '${injury.type}' (expected one of ` +
          `${LYRIAN_INJURY_TYPES.join(', ')}).`,
      );
    }
  }

  if (injuries.some((injury) => injury.type === 'spirit_circuit')) {
    return {
      success: false,
      reason: 'spirit_circuit_injury',
      manaRecovered: 0,
      currentMana,
      hasEatenForMana,
    };
  }
  if (hasEatenForMana) {
    return {
      success: false,
      reason: 'already_eaten_for_mana',
      manaRecovered: 0,
      currentMana,
      hasEatenForMana,
    };
  }

  const tierMana = LYRIAN_FOOD_MANA_RECOVERY[foodTier];
  const manaRecovered = Math.max(0, Math.min(tierMana, maxMana - currentMana));
  return {
    success: true,
    reason: null,
    manaRecovered,
    currentMana: currentMana + manaRecovered,
    hasEatenForMana: true,
  };
}

/**
 * Advance one day of sustenance. "If a character doesn't eat a sufficient
 * amount (At least 40 food units or a ration per day) for a day, they begin
 * to suffer the effects of starvation. For each day that you don't eat, you
 * suffer a level of starvation on the next day." (L1520)
 *
 * Bulk food units are consumed before rations; a fed day resets the level to
 * 0 (levels count days WITHOUT food). The lethal ladder follows L1522:
 * toughness at 0 arms `lethalWarning` ("become lethal on the next day"), and
 * a day that ENTERS with toughness already at 0 and still goes unfed inflicts
 * the mortal wound ("After another day of not eating, you suffer a mortal
 * wound"). Eating that day breaks the sequence.
 */
export function advanceDaySustenance(
  input: LyrianAdvanceDaySustenanceInput,
): LyrianAdvanceDaySustenanceResult {
  const incomingLevel = Math.max(0, input.starvationLevel);
  const foodUnits = Math.max(0, input.foodUnitsAvailable);
  const rations = Math.max(0, input.rationsAvailable);

  const hasBulkFood = foodUnits >= LYRIAN_DAILY_FOOD_UNITS;
  const ate = hasBulkFood || rations >= 1;
  const foodUnitsRemaining = hasBulkFood ? foodUnits - LYRIAN_DAILY_FOOD_UNITS : foodUnits;
  const rationsRemaining = ate && !hasBulkFood ? rations - 1 : rations;

  // "For each day that you don't eat, you suffer a level of starvation on the
  // next day." — a fed day ends the count.
  const starvationLevel = ate ? 0 : incomingLevel + 1;

  // P3.2 / character schema floor effective stats at 0 ("if this reduces
  // your toughness to 0", L1522).
  const effectiveToughness = Math.max(0, input.baseToughness - starvationLevel);
  const lethalWarning = effectiveToughness <= 0;
  const wasLethalEnteringDay = Math.max(0, input.baseToughness - incomingLevel) <= 0;
  const mortallyWounded = !ate && wasLethalEnteringDay;

  const starving = starvationLevel > 0;
  const penalties: LyrianStarvationPenalties = {
    burdenLimitReduction: starving ? LYRIAN_STARVATION_BURDEN_PENALTY : 0,
    travelSpeedMultiplier: starving ? 1 - LYRIAN_STARVATION_TRAVEL_SPEED_PENALTY : 1,
    statPenaltyPerStat: starvationLevel * LYRIAN_STARVATION_STAT_PENALTY_PER_LEVEL,
  };

  return {
    ate,
    foodUnitsRemaining,
    rationsRemaining,
    starvationLevel,
    effectiveToughness,
    lethalWarning,
    mortallyWounded,
    penalties,
  };
}

/**
 * Completing a rest restores the eat-for-mana use: "you regain the ability to
 * eat for mana after you've rested" (L1506); the Rest phase regains "their
 * ability to regain Mana from food" (L1594). A rest "usually takes 8 hours"
 * (L1500). Generic so callers can pass full character-shaped state.
 */
export function resetRestEatingFlag<T extends LyrianRestEatingState>(state: T): T {
  return { ...state, hasEatenForMana: false };
}