/**
 * LYRIAN CHRONICLES v0.13.3 — TACTICAL MOVEMENT, COVER, JUMPING, FALLING &
 * DRAGGING (P6.6)
 *
 * Pure rules encoding for the Lyrian tactical-movement layer: AP-based Move,
 * difficult terrain, the Prone move block, Lyrian cover tiers + Peeking,
 * jumping (Athletics + run-up), falling (reusing the P6.10 fall-damage
 * calculator), wall-slam knockback collision damage, and dragging a downed
 * ally. "LLM describes, engine validates" — nothing here touches the database
 * or engine state; CombatEngine (P6.6) wires these into the turn economy.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * §Movement (L526-538):
 *   - "Every character may on their turn spend 1 AP to move up to their
 *     movement speed. This movement has to be done in 1 go and a character
 *     cannot save movement to use later in their turn." (L528)
 *   - "A character may move multiple times during their turn, each time
 *     spending 1 AP again. They can choose to take other actions in between
 *     these movement actions if they wish. They may also choose to spend more
 *     AP at the same time." (L530)
 *   - "Difficult terrain costs double movement to cross through. For example,
 *     moving through 5ft of difficult terrain would count as having moved
 *     10ft." (L532)
 *   - "A character that is prone cannot move using the move action, they can
 *     only move by using the crawl ability." (L534) — Crawl: 2 AP, 5ft
 *     (L824); Stand: 1 AP removes Prone (L860).
 *   - "Characters may freely move through friendly or neutral characters, but
 *     not enemies or otherwise hostile characters (GM's discretion). They may
 *     not end their movement in the same space as another character." (L536)
 *     Tiny creatures "doesn't occupy any space and can share the same space as
 *     an ally or enemy" (P2.3, §Creature Sizes L558) — so tiny occupants block
 *     no one and tiny movers share destination spaces (max 4 per square).
 *   - "A character leaving the threatened range of an enemy by moving may
 *     provoke an Attack of Opportunity. Knockbacks and other forced movements
 *     do not provoke." (L538)
 *
 * §Jumping & Falling (L540-546):
 *   - "As part of a movement, a character may jump by using their athletics
 *     skill. The jump distance is equal to the value of the skill check. If
 *     you moved 5 or more feet before jumping, it increases by 10. However,
 *     your jump distance cannot exceed your movement speed. If your movement
 *     speed is 20ft and you wish to jump 40ft, you would need to spend 2 AP
 *     on that jump." (L542) — a jump is part of a movement, so it rides the
 *     same AP-per-Speed-increment economy.
 *   - "If a characters falls from a high place ... they take fall damage. For
 *     every 10 feet fallen, a character takes 1d6 true damage. If they took
 *     30ft or more of fall damage, they also fall prone. When a character is
 *     knocked back through an ability, but is unable to move back the full
 *     distance, they also take fall damage. The fall distance in this case is
 *     equal to the distance they were unable to move." (L544)
 *   - "A character may choose to jump off a high place, rather than being
 *     knocked off or falling off. In this case, they treat the fall as being
 *     30ft lower than it actually is." (L546)
 *
 * §Dragging (L548-552):
 *   - "You may pick up and carry or drag an unconscious ally. Doing so
 *     requires you to spend 1 AP to pick them up before you can move. While
 *     dragging or carrying an ally, your movement speed is halved." (L550)
 *   - "You cannot drag allies that are conscious." (L552)
 *   - Grab Ally action: "1 AP: You grab hold of a downed ally, allowing you to
 *     move them with you. Your movement speed is halved while holding on to an
 *     ally. Requires at least 1 hand free and does not work on allies that are
 *     not Downed. Letting go can be done for 0 AP." (L834)
 *
 * §Cover (L678-694):
 *   - "Cover is divided into 3 categories: Low, High and Full" (L680).
 *   - Low: "+4 bonus to their Evasion" (L682).
 *   - High: "+6 bonus to their Evasion and their Guard increases by 1" (L684).
 *   - Full: "no direct line of sight ... cannot be targeted" (L686); the P6.5
 *     attack resolver auto-misses sure-hit attacks against full cover.
 *   - "If an attack destroys the cover a character is hiding behind as part of
 *     the attack, then the cover bonus is nullified." (L688)
 *   - Peeking: "you may treat the attack as coming from 5ft away from where
 *     you actually are ... if you peek from full cover or high cover using
 *     this rule, it is regarded as low cover instead." (L690-694)
 *
 * General rounding: "Unless stated otherwise, always round down." (L23) —
 * the dragged-ally speed halving and the fall-damage dice floor both round
 * down via rules-math (P2.4).
 *
 * Design notes:
 *   - Move AP cost is `max(1, ceil(effectiveDistance / effectiveSpeed))`: one
 *     1-AP move covers up to Speed, and each further Speed increment (or
 *     partial, since movement "has to be done in 1 go" per action) costs
 *     another AP. Difficult terrain doubles the crossed distance (L532);
 *     dragging halves the speed (L550, round down).
 *   - Legacy 5e cover values (`half`/`three_quarter`) still appear in old map
 *     fixtures, so they are normalized as transitional aliases: `half` →
 *     `low` (waist-high), `three_quarter` → `high` (arrow slit — the Lyrian
 *     high-cover canon example, L684). Kept at P12.4: normalizeLyrianCoverTier
 *     consumes the aliases and combat-lyrian-actions.ts routes cover checks
 *     through it.
 */

import { halve } from '../lyrian/rules-math.js';
import {
  computeLyrianFallDamage,
  LYRIAN_FALL_DAMAGE_FT_PER_DIE,
  LYRIAN_FALL_DAMAGE_PRONE_FT,
  type LyrianFallDamageResult,
} from './mounted-combat.js';
import {
  getSizeFootprint,
  MAX_TINY_PER_SQUARE,
  type LyrianCoverTier,
  type SizeCategory,
} from '../../schema/encounter.js';

// Canonical tier union lives in the schema (PropSchema consumers); re-exported
// here so movement consumers need one import.
export type { LyrianCoverTier };

// Re-export the shared fall-damage canon so movement consumers need one import.
export {
  computeLyrianFallDamage,
  LYRIAN_FALL_DAMAGE_FT_PER_DIE,
  LYRIAN_FALL_DAMAGE_PRONE_FT,
  type LyrianFallDamageResult,
};

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "spend 1 AP to move up to their movement speed" (L528); repeatable (L530). */
export const LYRIAN_MOVE_AP_COST = 1;

/** Canon base movement speed in ft (Derived Statistics; P3.2 default 20). */
export const LYRIAN_DEFAULT_SPEED_FT = 20;

/** "Stand: 1 AP: Removes the Prone condition." (L860) */
export const LYRIAN_STAND_AP_COST = 1;

/** "Crawl: 2 AP : You move up to 5ft while Prone." (L824) */
export const LYRIAN_CRAWL_AP_COST = 2;
export const LYRIAN_CRAWL_MOVE_FT = 5;

/** "If you moved 5 or more feet before jumping, it increases by 10." (L542) */
export const LYRIAN_JUMP_RUNUP_FT = 5;
export const LYRIAN_JUMP_RUNUP_BONUS_FT = 10;

/** "they treat the fall as being 30ft lower than it actually is" (L546) */
export const LYRIAN_INTENTIONAL_JUMP_FALL_REDUCTION_FT = 30;

/** "Grab Ally: 1 AP" (L834); "Letting go can be done for 0 AP." (L834) */
export const LYRIAN_GRAB_ALLY_AP_COST = 1;
export const LYRIAN_RELEASE_ALLY_AP_COST = 0;

/** "your movement speed is halved" while dragging (L550); round down (L23). */
export const LYRIAN_DRAG_SPEED_DIVISOR = 2;

// ---------------------------------------------------------------------------
// Cover (L678-694). Tier union: schema/encounter.ts LyrianCoverTierSchema.
// ---------------------------------------------------------------------------

export interface LyrianCoverBonus {
  /** "a +4 bonus to their Evasion" (low) / "+6 bonus to their Evasion" (high). */
  evasionBonus: number;
  /** "their Guard increases by 1" (high only). */
  guardBonus: number;
  /** Full cover: "no direct line of sight ... cannot be targeted" (L686). */
  blocksLineOfSight: boolean;
}

/**
 * The three Lyrian cover categories (L680-686) plus `none`. Full cover grants
 * no evasion bonus — it blocks targeting outright (the P6.5 resolver auto-misses
 * sure-hit attacks against it) — so its bonuses are zero.
 */
export const LYRIAN_COVER_BONUS: Record<LyrianCoverTier, LyrianCoverBonus> = {
  none: { evasionBonus: 0, guardBonus: 0, blocksLineOfSight: false },
  low: { evasionBonus: 4, guardBonus: 0, blocksLineOfSight: false },
  high: { evasionBonus: 6, guardBonus: 1, blocksLineOfSight: false },
  full: { evasionBonus: 0, guardBonus: 0, blocksLineOfSight: true },
};

/**
 * Transitional legacy 5e cover aliases (kept at P12.4: normalizeLyrianCoverTier
 * consumes them and combat-lyrian-actions.ts cover resolution routes through
 * it; PropCoverTierSchema still declares the aliases). Old map fixtures
 * still carry `half`/`three_quarter`; `half` (waist-high) normalizes to Lyrian
 * `low`, and `three_quarter` (arrow slit — the Lyrian high-cover canon example,
 * L684) normalizes to `high`.
 */
export const LYRIAN_LEGACY_COVER_ALIASES: Record<string, LyrianCoverTier> = {
  half: 'low',
  three_quarter: 'high',
};

/** Normalize a (possibly legacy) cover value to a Lyrian tier. */
export function normalizeLyrianCoverTier(tier: string): LyrianCoverTier {
  const lower = tier.trim().toLowerCase();
  if (lower in LYRIAN_COVER_BONUS) return lower as LyrianCoverTier;
  const alias = LYRIAN_LEGACY_COVER_ALIASES[lower];
  if (alias) return alias;
  throw new Error(
    `Unknown Lyrian cover tier "${tier}" (expected none/low/high/full or legacy half/three_quarter).`,
  );
}

export interface LyrianPeekInput {
  /** Cover the attacker is currently in (possibly a legacy alias). */
  coverTier: string;
  /** Peeking is a ranged-attack rule (L692 "making a ranged attack"). */
  isRangedAttack?: boolean;
}

export interface LyrianPeekResult {
  /** Peeking requires being in cover (L692 "While in cover"). */
  canPeek: boolean;
  /**
   * The cover tier the attack is regarded as coming from: peeking from high or
   * full cover "is regarded as low cover instead" (L694); low stays low.
   */
  effectiveTier: LyrianCoverTier;
  /** "treat the attack as coming from 5ft away from where you actually are" (L692). */
  shiftFt: number;
  /**
   * "If this new space you are shooting from is within the melee attack range
   * of an enemy, that enemy may make an Attack of Opportunity" (L692) — the
   * enemy-proximity check is caller-side (grid state), so this is always true
   * when a peek is possible and the GM must confirm.
   */
  mayProvokeOpportunityAttack: boolean;
}

/**
 * Peeking from cover (L690-694): shift the attack origin 5ft (still touching
 * the cover, diagonals allowed) and treat high/full cover as low for that
 * attack/LoS check.
 */
export function resolveLyrianPeek(input: LyrianPeekInput): LyrianPeekResult {
  const tier = normalizeLyrianCoverTier(input.coverTier);
  const canPeek = tier !== 'none';
  // "if you peek from full cover or high cover ... it is regarded as low cover
  // instead" (L694). Low cover is already low; none is not peeking.
  const effectiveTier: LyrianCoverTier =
    tier === 'high' || tier === 'full' ? 'low' : tier;
  return {
    canPeek,
    effectiveTier,
    shiftFt: 5,
    mayProvokeOpportunityAttack: canPeek,
  };
}

export interface LyrianCoverDefenseInput {
  /** Cover the defender is in (possibly a legacy alias). */
  coverTier: string;
  /** Apply the Peeking downgrade (high/full → low) for this attack. */
  peeking?: boolean;
  /** "If an attack destroys the cover ... the cover bonus is nullified" (L688). */
  coverDestroyed?: boolean;
  /** Defender's pre-cover Evasion (7 + Agility − penalties), for the total. */
  baseEvasion?: number;
  /** Defender's pre-cover Guard, for the total. */
  baseGuard?: number;
}

export interface LyrianCoverDefenseResult {
  /** The tier actually applied after alias normalization + peek downgrade. */
  effectiveTier: LyrianCoverTier;
  evasionBonus: number;
  guardBonus: number;
  blocksLineOfSight: boolean;
  /** `baseEvasion + evasionBonus` (null when no base was supplied). */
  effectiveEvasion: number | null;
  /** `baseGuard + guardBonus` (null when no base was supplied). */
  effectiveGuard: number | null;
  /** Canon citation for the applied bonuses. */
  canon: string;
}

/**
 * Resolve a defender's cover into evasion/guard bonuses (and the full-cover
 * LoS block), honoring the Peeking downgrade and the destroyed-cover
 * nullification. Feed `effectiveEvasion`/`effectiveGuard`/`blocksLineOfSight`
 * into the P6.5 attack resolver (`inFullCover`).
 */
export function getLyrianCoverDefense(
  input: LyrianCoverDefenseInput,
): LyrianCoverDefenseResult {
  let tier = normalizeLyrianCoverTier(input.coverTier);
  if (input.peeking === true) {
    tier = resolveLyrianPeek({ coverTier: input.coverTier }).effectiveTier;
  }
  const destroyed = input.coverDestroyed === true;
  const bonus = LYRIAN_COVER_BONUS[tier];
  const evasionBonus = destroyed ? 0 : bonus.evasionBonus;
  const guardBonus = destroyed ? 0 : bonus.guardBonus;
  const blocksLineOfSight = destroyed ? false : bonus.blocksLineOfSight;
  const canon =
    tier === 'low'
      ? 'Low Cover: +4 Evasion (L682).'
      : tier === 'high'
        ? 'High Cover: +6 Evasion, +1 Guard (L684).'
        : tier === 'full'
          ? 'Full Cover: blocks Line of Sight, cannot be targeted (L686).'
          : 'No cover (L680).';
  return {
    effectiveTier: tier,
    evasionBonus,
    guardBonus,
    blocksLineOfSight,
    effectiveEvasion:
      input.baseEvasion === undefined ? null : input.baseEvasion + evasionBonus,
    effectiveGuard:
      input.baseGuard === undefined ? null : input.baseGuard + guardBonus,
    canon: destroyed ? `${canon} Nullified — the attack destroyed the cover (L688).` : canon,
  };
}

// ---------------------------------------------------------------------------
// Movement (L526-538)
// ---------------------------------------------------------------------------

/** An occupant of a square along a movement path. */
export interface LyrianMoveOccupant {
  /** Enemy/hostile occupants block movement (L536); friendly/neutral pass. */
  isEnemy: boolean;
  /**
   * Occupant size. Tiny "doesn't occupy any space and can share the same space
   * as an ally or enemy" (P2.3, L558) — tiny occupants block no one.
   */
  size?: SizeCategory;
}

export interface LyrianMoveCostInput {
  /** Movement speed in ft (default LYRIAN_DEFAULT_SPEED_FT, 20). */
  speedFt?: number;
  /** Declared movement distance in ft. */
  distanceFt: number;
  /**
   * Portion of the distance crossed through difficult terrain — counts double
   * (L532 "moving through 5ft of difficult terrain would count as having moved
   * 10ft").
   */
  difficultTerrainFt?: number;
  /** Dragging/carrying an ally halves movement speed (L550, round down). */
  isDraggingAlly?: boolean;
}

export interface LyrianMoveCostResult {
  /** Distance after difficult-terrain doubling. */
  effectiveDistanceFt: number;
  /** Speed after the dragging halving (round down). */
  effectiveSpeedFt: number;
  /** 1 AP per full Speed increment (L528/L530), minimum 1. */
  apCost: number;
}

/**
 * Movement AP cost. One 1-AP move covers up to Speed (L528); moving farther
 * costs another AP per Speed increment (L530 "each time spending 1 AP again";
 * L542 "If your movement speed is 20ft and you wish to jump 40ft, you would
 * need to spend 2 AP"). Difficult terrain doubles the crossed distance (L532);
 * dragging halves the speed (L550).
 */
export function computeLyrianMoveApCost(
  input: LyrianMoveCostInput,
): LyrianMoveCostResult {
  const baseSpeed = input.speedFt ?? LYRIAN_DEFAULT_SPEED_FT;
  const difficult = Math.max(0, input.difficultTerrainFt ?? 0);
  const distance = Math.max(0, input.distanceFt);
  // Difficult terrain counts double (L532): the difficult portion adds an
  // extra copy of itself to the distance moved.
  const effectiveDistanceFt = distance + difficult;
  // Dragging halves speed, rounded down (L550 + L23).
  const effectiveSpeedFt =
    input.isDraggingAlly === true ? halve(baseSpeed) : baseSpeed;
  const apCost =
    effectiveSpeedFt <= 0
      ? 1
      : Math.max(LYRIAN_MOVE_AP_COST, Math.ceil(effectiveDistanceFt / effectiveSpeedFt));
  return { effectiveDistanceFt, effectiveSpeedFt, apCost };
}

export type LyrianMoveRejection =
  /** Prone cannot use the move action — Stand (1 AP) or Crawl (2 AP) (L534). */
  | 'prone'
  /** A non-tiny enemy occupies a path square (L536). */
  | 'enemy-in-path'
  /** May not end movement in the same space as another (non-tiny) character. */
  | 'destination-occupied'
  /** A tiny mover may not exceed 4 tiny occupants in the destination (P2.3). */
  | 'destination-tiny-cap'
  /** The actor cannot pay the move's AP cost. */
  | 'insufficient-ap';

export interface LyrianMoveInput {
  /** Actor's current AP. */
  actorAp: number;
  /** Movement speed in ft (default 20). */
  speedFt?: number;
  /** Declared movement distance in ft. */
  distanceFt: number;
  /** Difficult-terrain portion of the distance (counts double, L532). */
  difficultTerrainFt?: number;
  /** "A character that is prone cannot move using the move action" (L534). */
  isProne?: boolean;
  /** Dragging an ally halves speed (L550). */
  isDraggingAlly?: boolean;
  /** Mover size — tiny movers share destination spaces (P2.3). Default medium. */
  moverSize?: SizeCategory;
  /**
   * Occupants of each square along the path, start square excluded; the LAST
   * entry is the destination square. Enemy (non-tiny) occupants block the path
   * and non-tiny movers may not end on a non-tiny occupant (L536).
   */
  pathSquareOccupants?: LyrianMoveOccupant[][];
}

export interface LyrianMoveResult {
  resolved: boolean;
  reason: LyrianMoveRejection | null;
  details: string | null;
  /** The move's AP cost (the declared cost even when rejected). */
  apCost: number;
  effectiveDistanceFt: number;
  effectiveSpeedFt: number;
  /** AP remaining after the move (null when not resolved). */
  apRemaining: number | null;
  /** True when a prone mover may still reposition via Crawl (2 AP, 5ft). */
  crawlAvailable: boolean;
}

/**
 * Validate + cost a Lyrian Move action. Prone blocks the move action (L534 —
 * Crawl/Stand instead); non-tiny enemies block the path and a mover may not end
 * in a space holding another non-tiny character (L536), with tiny sharing
 * respected per P2.3 (tiny occupants block no one; tiny movers share up to
 * MAX_TINY_PER_SQUARE). Difficult terrain doubles cost (L532); dragging halves
 * speed (L550).
 */
export function resolveLyrianMove(input: LyrianMoveInput): LyrianMoveResult {
  const speedFt = input.speedFt ?? LYRIAN_DEFAULT_SPEED_FT;
  const moverSize = input.moverSize ?? 'medium';
  const cost = computeLyrianMoveApCost({
    speedFt,
    distanceFt: input.distanceFt,
    difficultTerrainFt: input.difficultTerrainFt,
    isDraggingAlly: input.isDraggingAlly,
  });
  const base = {
    apCost: cost.apCost,
    effectiveDistanceFt: cost.effectiveDistanceFt,
    effectiveSpeedFt: cost.effectiveSpeedFt,
  };

  const reject = (
    reason: LyrianMoveRejection,
    details: string,
    crawlAvailable = false,
  ): LyrianMoveResult => ({
    resolved: false,
    reason,
    details,
    apRemaining: null,
    crawlAvailable,
    ...base,
  });

  if (input.isProne === true) {
    return reject(
      'prone',
      `A prone character cannot move using the move action (L534) — Stand ` +
        `(${LYRIAN_STAND_AP_COST} AP, L860) or Crawl (${LYRIAN_CRAWL_AP_COST} ` +
        `AP, ${LYRIAN_CRAWL_MOVE_FT}ft, L824).`,
      true,
    );
  }

  const squares = input.pathSquareOccupants ?? [];
  if (squares.length > 0) {
    // Path squares (all but the last): a non-tiny enemy blocks (L536). Tiny
    // occupants share the space and block no one (P2.3).
    for (let i = 0; i < squares.length - 1; i++) {
      const blocker = squares[i]!.some(
        (o) => o.isEnemy && getSizeFootprint(o.size ?? 'medium') > 0,
      );
      if (blocker) {
        return reject(
          'enemy-in-path',
          `An enemy occupies a square on the path (L536 — movement passes ` +
            `through friendly/neutral characters, not enemies).`,
        );
      }
    }
    // Destination square (the last entry).
    const destination = squares[squares.length - 1]!;
    if (moverSize === 'tiny') {
      // Tiny movers share spaces (P2.3) — capped at MAX_TINY_PER_SQUARE tinies.
      const tinyCount = destination.filter(
        (o) => (o.size ?? 'medium') === 'tiny',
      ).length;
      if (tinyCount >= MAX_TINY_PER_SQUARE) {
        return reject(
          'destination-tiny-cap',
          `The destination already holds ${MAX_TINY_PER_SQUARE} tiny ` +
            `creatures (P2.3 — "No more than 4 tiny character can share the ` +
            `same space").`,
        );
      }
    } else {
      // "They may not end their movement in the same space as another
      // character" (L536). Tiny occupants occupy no space, so only a non-tiny
      // occupant blocks.
      const occupied = destination.some(
        (o) => getSizeFootprint(o.size ?? 'medium') > 0,
      );
      if (occupied) {
        return reject(
          'destination-occupied',
          `Another character occupies the destination space (L536 — "may not ` +
            `end their movement in the same space as another character").`,
        );
      }
    }
  }

  if (input.actorAp < cost.apCost) {
    return reject(
      'insufficient-ap',
      `The move costs ${cost.apCost} AP (effective ${cost.effectiveDistanceFt}ft ` +
        `at ${cost.effectiveSpeedFt}ft speed) but the actor has ${input.actorAp} AP.`,
    );
  }

  return {
    resolved: true,
    reason: null,
    details: null,
    apRemaining: input.actorAp - cost.apCost,
    crawlAvailable: false,
    ...base,
  };
}

// ---------------------------------------------------------------------------
// Jumping (L540-542)
// ---------------------------------------------------------------------------

export interface LyrianJumpInput {
  /** Actor's current AP. */
  actorAp: number;
  /**
   * Athletics skill-check value — "The jump distance is equal to the value of
   * the skill check" (L542), in ft.
   */
  athleticsFt: number;
  /**
   * Distance moved before the jump. "If you moved 5 or more feet before
   * jumping, it increases by 10" (L542).
   */
  movedBeforeJumpFt?: number;
  /** Movement speed in ft (default 20) — the jump rides the move AP economy. */
  speedFt?: number;
  /** Difficult-terrain portion of the jump distance (counts double, L532). */
  difficultTerrainFt?: number;
  /** Dragging an ally halves speed (L550). */
  isDraggingAlly?: boolean;
}

export interface LyrianJumpResult {
  /** Athletics value + run-up bonus. */
  jumpDistanceFt: number;
  /** 10 when a ≥5ft run-up was made, else 0 (L542). */
  runUpBonusFt: number;
  /** True when the run-up bonus applied. */
  hasRunUp: boolean;
  /**
   * "your jump distance cannot exceed your movement speed ... 20ft speed and
   * ... 40ft ... spend 2 AP" (L542) — the jump rides the move AP economy.
   */
  apCost: number;
  resolved: boolean;
  reason: 'insufficient-ap' | null;
  details: string | null;
  apRemaining: number | null;
  effectiveDistanceFt: number;
  effectiveSpeedFt: number;
}

/**
 * Resolve a jump made "as part of a movement" (L542). Jump distance = the
 * Athletics skill-check value, +10ft after a ≥5ft run-up. Because a jump is
 * part of a movement, it costs AP on the same per-Speed-increment economy as a
 * move (the rulebook's own example: a 40ft jump at 20ft speed costs 2 AP).
 */
export function resolveLyrianJump(input: LyrianJumpInput): LyrianJumpResult {
  const athletics = Math.max(0, input.athleticsFt);
  const movedBefore = Math.max(0, input.movedBeforeJumpFt ?? 0);
  const hasRunUp = movedBefore >= LYRIAN_JUMP_RUNUP_FT;
  const runUpBonusFt = hasRunUp ? LYRIAN_JUMP_RUNUP_BONUS_FT : 0;
  const jumpDistanceFt = athletics + runUpBonusFt;
  const cost = computeLyrianMoveApCost({
    speedFt: input.speedFt,
    distanceFt: jumpDistanceFt,
    difficultTerrainFt: input.difficultTerrainFt,
    isDraggingAlly: input.isDraggingAlly,
  });
  const resolved = input.actorAp >= cost.apCost;
  return {
    jumpDistanceFt,
    runUpBonusFt,
    hasRunUp,
    apCost: cost.apCost,
    resolved,
    reason: resolved ? null : 'insufficient-ap',
    details: resolved
      ? null
      : `The ${jumpDistanceFt}ft jump costs ${cost.apCost} AP but the actor has ` +
          `${input.actorAp} AP.`,
    apRemaining: resolved ? input.actorAp - cost.apCost : null,
    effectiveDistanceFt: cost.effectiveDistanceFt,
    effectiveSpeedFt: cost.effectiveSpeedFt,
  };
}

// ---------------------------------------------------------------------------
// Falling (L544-546)
// ---------------------------------------------------------------------------

export interface LyrianFallInput {
  /** Fall distance in ft. */
  fallFt: number;
  /**
   * "A character may choose to jump off a high place ... they treat the fall
   * as being 30ft lower than it actually is" (L546).
   */
  intentionalJump?: boolean;
  /** d6 roller + seed (delegated to the P6.10 fall-damage calculator). */
  rollDie?: () => number;
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
  random?: () => number;
}

export interface LyrianFallResult {
  /** Raw fall distance. */
  fallFt: number;
  /** Intentional-jump reduction applied (30 or 0). */
  reductionFt: number;
  /** Fall distance after the reduction (what damage is computed from). */
  effectiveFallFt: number;
  /** The P6.10 fall-damage roll (1d6 true per 10ft, prone at ≥30ft). */
  damage: LyrianFallDamageResult;
  /** "If they took 30ft or more of fall damage, they also fall prone" (L544). */
  prone: boolean;
}

/**
 * Resolve falling damage, reusing the P6.10 `computeLyrianFallDamage`
 * calculator (1d6 true damage per 10ft, prone at ≥30ft, L544). An intentional
 * jump off a high place treats the fall as 30ft lower before damage (L546).
 */
export function resolveLyrianFall(input: LyrianFallInput): LyrianFallResult {
  const raw = Math.max(0, input.fallFt);
  const reductionFt =
    input.intentionalJump === true
      ? Math.min(raw, LYRIAN_INTENTIONAL_JUMP_FALL_REDUCTION_FT)
      : 0;
  const effectiveFallFt = raw - reductionFt;
  const damage = computeLyrianFallDamage({
    fallFt: effectiveFallFt,
    rollDie: input.rollDie,
    random: input.random,
    seed: input.seed,
  });
  return {
    fallFt: raw,
    reductionFt,
    effectiveFallFt,
    damage,
    prone: damage.prone,
  };
}

// ---------------------------------------------------------------------------
// Wall-slam knockback (L544 + Wind Blast)
// ---------------------------------------------------------------------------

export interface LyrianWallSlamInput {
  /** Distance the ability pushes/knocks the target back, in ft. */
  knockbackFt: number;
  /**
   * Space available before the wall/obstacle/creature, in ft. The target moves
   * `min(knockback, space)` and is "unable to move back the full distance" by
   * the remainder (L544).
   */
  spaceAvailableFt: number;
  /** d6 roller + seed for the collision fall damage. */
  rollDie?: () => number;
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
  random?: () => number;
}

export interface LyrianWallSlamResult {
  /** Distance actually moved before the collision. */
  movedFt: number;
  /** "the distance they were unable to move" (L544) — the collision distance. */
  blockedFt: number;
  /** True when the target slammed into the obstacle (blockedFt > 0). */
  slammed: boolean;
  /**
   * Collision damage "as if they fell a distance equal to distance they failed
   * to move" (L544; Wind Blast: "Targets knocked into other characters or an
   * object take damage as if they fell a distance equal to distance they
   * failed to move"). Null when nothing was blocked.
   */
  fall: LyrianFallDamageResult | null;
  /** Prone from the collision fall (≥30ft blocked). */
  prone: boolean;
}

/**
 * Wall-slam knockback: a pushed/knocked-back unit that runs into a wall or
 * obstacle takes collision damage equal to fall damage for the distance it was
 * unable to move (L544 "When a character is knocked back through an ability,
 * but is unable to move back the full distance, they also take fall damage.
 * The fall distance in this case is equal to the distance they were unable to
 * move.").
 */
export function resolveLyrianWallSlam(
  input: LyrianWallSlamInput,
): LyrianWallSlamResult {
  const knockback = Math.max(0, input.knockbackFt);
  const space = Math.max(0, input.spaceAvailableFt);
  const movedFt = Math.min(knockback, space);
  const blockedFt = knockback - movedFt;
  const slammed = blockedFt > 0;
  const fall = slammed
    ? computeLyrianFallDamage({
        fallFt: blockedFt,
        rollDie: input.rollDie,
        random: input.random,
        seed: input.seed,
      })
    : null;
  return {
    movedFt,
    blockedFt,
    slammed,
    fall,
    prone: fall?.prone ?? false,
  };
}

// ---------------------------------------------------------------------------
// Dragging a downed ally (L548-552, L834)
// ---------------------------------------------------------------------------

/** "While dragging or carrying an ally, your movement speed is halved" (L550). */
export function computeLyrianDraggedSpeed(speedFt: number): number {
  return halve(speedFt);
}

export type LyrianGrabAllyRejection =
  /** An enemy is not an ally — "grab hold of a downed ally" (L834). */
  | 'not-an-ally'
  /** "You cannot drag allies that are conscious" (L552) / "not Downed" (L834). */
  | 'ally-not-downed'
  /** "Requires at least 1 hand free" (L834). */
  | 'no-free-hand'
  /** Already dragging an ally. */
  | 'already-dragging'
  /** Cannot pay the 1 AP grab cost. */
  | 'insufficient-ap';

export interface LyrianGrabAllyInput {
  /** Actor's current AP. */
  actorAp: number;
  /** The ally is Downed (hp ≤ 0). Conscious allies cannot be dragged (L552). */
  allyIsDowned: boolean;
  /** The ally is an enemy — Grab Ally works on allies (L834). */
  allyIsEnemy?: boolean;
  /** "Requires at least 1 hand free" (L834). Default true. */
  hasFreeHand?: boolean;
  /** The actor is already dragging an ally. */
  alreadyDragging?: boolean;
}

export interface LyrianGrabAllyResult {
  grabbed: boolean;
  /** 1 AP to grab (L834); 0 when rejected. */
  apCost: number;
  reason: LyrianGrabAllyRejection | null;
  details: string | null;
  /** Movement speed halving that applies while dragging (L550). */
  draggedSpeedMultiplier: number;
}

/**
 * Grab Ally (L834): 1 AP to grab a DOWNED ally and move them with you; speed
 * halved while holding (L550). Conscious allies cannot be dragged (L552), and
 * at least one hand must be free (L834). Letting go is 0 AP (L834).
 */
export function resolveLyrianGrabAlly(
  input: LyrianGrabAllyInput,
): LyrianGrabAllyResult {
  const base = { draggedSpeedMultiplier: 1 / LYRIAN_DRAG_SPEED_DIVISOR };
  const reject = (
    reason: LyrianGrabAllyRejection,
    details: string,
  ): LyrianGrabAllyResult => ({
    grabbed: false,
    apCost: 0,
    reason,
    details,
    ...base,
  });

  if (input.alreadyDragging === true) {
    return reject('already-dragging', 'The actor is already dragging an ally.');
  }
  if (input.allyIsEnemy === true) {
    return reject(
      'not-an-ally',
      `Grab Ally works on allies (L834 "grab hold of a downed ally") — an ` +
        `enemy is not an ally.`,
    );
  }
  if (!input.allyIsDowned) {
    return reject(
      'ally-not-downed',
      `You cannot drag an ally that is not Downed (L552 "You cannot drag ` +
        `allies that are conscious"; L834 "does not work on allies that are not ` +
        `Downed").`,
    );
  }
  if (input.hasFreeHand === false) {
    return reject(
      'no-free-hand',
      `Grab Ally requires at least 1 hand free (L834).`,
    );
  }
  if (input.actorAp < LYRIAN_GRAB_ALLY_AP_COST) {
    return reject(
      'insufficient-ap',
      `Grab Ally costs ${LYRIAN_GRAB_ALLY_AP_COST} AP (L834) but the actor has ` +
        `${input.actorAp} AP.`,
    );
  }
  return {
    grabbed: true,
    apCost: LYRIAN_GRAB_ALLY_AP_COST,
    reason: null,
    details: null,
    ...base,
  };
}