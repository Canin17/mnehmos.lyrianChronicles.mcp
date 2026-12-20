/**
 * LYRIAN CHRONICLES v0.13.3 — MOUNTED COMBAT (P6.10)
 *
 * Pure rules encoding for mounted combat: the mount roster, mounting &
 * dismounting, the end-of-turn Riding control check, mounted movement &
 * targeting, mount death & falls, and the heroic-mount flag. "LLM describes,
 * engine validates" — nothing here touches the database or engine state.
 *
 * Canon (rulebook-0.13.3.md § "Mounted Combat", L762-814):
 *
 * - Mounting: "When standing within 5ft of an unused mount, a character may
 *   spend 1 AP to mount it. You may also attempt to mount it faster by making
 *   a Riding check against DC20. On success, you get on top of your mount for
 *   0 AP. On failure, you spend the 1 AP to get on it." (L790)
 * - Dismounting: "Similarly, you may dismount while mounted for 1 AP stepping
 *   off your mount at an empty spot within 5ft of your mount. ... Riding check
 *   against DC20. On success, you dismount for 0 AP. On failure, you lose 1 AP
 *   and dismount in the chosen spot." (L792)
 * - End-of-turn control: "Some types of mounts may require a character to have
 *   a certain amount of skill points invested into the Riding skill before
 *   they can be properly ridden. If a character does not meet this
 *   requirement, they must make a Riding check at the end of each turn against
 *   DC25 or be thrown off, falling prone in a random spot adjacent to the
 *   mount (or falling to the ground in case of a flying mount)." (L812)
 * - Movement: "While mounted, your movement speed increases based on the type
 *   of mount you're using. ... Most types of mounts force you to move in a
 *   straight line. This means that you cannot change directions once you begin
 *   moving. Check each mount in the Items section to confirm which mounts have
 *   this drawback." (L776-778)
 * - Targeting: "When a character is mounted, both the character themselves as
 *   well as their mount are valid targets for attacks. ... If an ability that
 *   hits an area would hit both rider and mount, then both of them are
 *   affected by the ability as normal." (L796-798)
 * - Heroic mount: "While a mount is being used and up to a day after that, it
 *   counts as a heroic unit for the purposes of determining what type of
 *   abilities can affect it if the rider is also a heroic unit." (L800)
 * - Dead mounts: "When a mount's hp is reduced to 0 or lower, it is slain. The
 *   rider is forcefully dismounted and knocked prone in their square. If the
 *   rider was on top of a flying mount, then he begins to fall to the ground
 *   and takes falling damage as normal though they may also use any items or
 *   abilities that use RP to stop their fall as normal." (L804)
 * - Roster: "The current list of mounts is as follows: Dragonfly (Tiny
 *   creatures only) Boar (Small creatures) Horse (Medium creatures) Wolf
 *   (Medium creatures) Pegasus (Medium creatures) Wyvern (Medium creatures)"
 *   (L810). Unlisted creatures are GM discretion (L814).
 * - Fall damage (§ "Jumping & Falling", L544): "For every 10 feet fallen, a
 *   character takes 1d6 true damage. If they took 30ft or more of fall damage,
 *   they also fall prone."
 *
 * Canon (catalog, config/lyrian-v0.13.3-runtime.json items, type "Mount"):
 * per-mount stats, speeds, sizes, flying flags and special qualities are pinned
 * in LYRIAN_MOUNTS and re-asserted against the committed catalog by the test
 * suite — the rulebook defers to the Items section for the straight-line
 * drawback (L778: "Check each mount in the Items section").
 *
 * Design notes:
 * - Rider size is an EXACT match against the rulebook's per-mount rider size
 *   (L810): the dragonfly's "Tiny creatures only" excludes larger riders and
 *   "a pixie is much too small to ride a horse" (L812) excludes smaller ones.
 *   Unlisted rider/mount pairings are GM discretion (L814).
 * - requiredRidingSkillPoints is 0 for all six v0.13.3 mounts: the rulebook
 *   says mounts "may require" Riding points (L812) and no v0.13.3 item data
 *   defines a value; the turn-end input overrides it for GM-discretion mounts.
 * - Fall-damage dice use the general round-down rule (L23: "Unless stated
 *   otherwise, always round down"): "For every 10 feet fallen" =
 *   roundDown(fallFt / 10) dice; prone at fall distance >= 30ft (the v0.13.3
 *   wording changed from v0.13.2's "If they fell 30ft or more").
 * - The heroic window is canon (L800): in use + up to a day after, gated on
 *   the rider being heroic. `unitTier: 'heroic'` is reported only while the
 *   count is active (the mount's own tier is caller state).
 * - Straight-line enforcement is ANY heading change (computeTurnAngleDeg !== 0)
 *   — stricter than the airship "more than 180 degrees" rule (P8.8), per
 *   "cannot change directions once you begin moving" (L778). Pegasus/Wyvern
 *   restrictions are flying-only per their item text ("While moving only on
 *   the ground ... this restriction does not apply").
 * - Line Movement flags come from the item text: Boar/Horse carry "Line
 *   Movement" (always); Pegasus/Wyvern are straight-line while flying only;
 *   Wolf and Giant Dragonfly carry no Line Movement text. The Mule ("Can't be
 *   used as mount in combat") and the Cart (pulled storage vehicle) are
 *   catalog Mount items but not rulebook combat mounts — excluded from the
 *   roster (L808-810).
 * - The thrown-off landing spot ("a random spot adjacent to the mount", L812)
 *   is grid placement — caller-side; the engine reports the landing mode and
 *   the fall damage for flying throws.
 * - "Rider & Mount As One" (cavalier true ability rider---mount-as-one:
 *   "your mount cannot be targeted by anything (including allied effects)
 *   unless the effect specifically says it does") is an optional targeting
 *   flag; the base rule (L796) keeps both valid targets without it.
 * - Mount flight altitude (in-flight vulnerability: "-20ft height per damage"
 *   on Pegasus/Wyvern item text) is caller-tracked; this module consumes it.
 * - Handler wiring (combat action router, encounter state) is Phase 6; this
 *   module is pure engine.
 */

import { computeTurnAngleDeg } from '../lyrian/airships.js';
import { roundDown } from '../lyrian/rules-math.js';
import {
  resolveSkillCheck,
  type LyrianSkillCheckInput,
  type LyrianSkillCheckResult,
} from '../lyrian/skill-check.js';
import seedrandom from 'seedrandom';
import type { SizeCategory } from '../../schema/encounter.js';
import type { LyrianUnitTier } from '../../schema/character.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/**
 * Mounted-combat Riding DCs — rulebook-0.13.3.md: "Riding check against DC20"
 * for the fast mount/dismount (L790/L792) and "against DC25" for the
 * end-of-turn control check (L812).
 */
export const LYRIAN_MOUNT_DC = {
  fastMountDismount: 20,
  endOfTurnControl: 25,
} as const;

/** "a character may spend 1 AP to mount it" (L790); same for dismounting (L792). */
export const LYRIAN_MOUNT_AP_COST = 1;

/** "standing within 5ft of an unused mount" (L790) / "within 5ft" spot (L792). */
export const LYRIAN_MOUNT_RANGE_FT = 5;

/** "For every 10 feet fallen, a character takes 1d6 true damage" (L544). */
export const LYRIAN_FALL_DAMAGE_FT_PER_DIE = 10;
export const LYRIAN_FALL_DAMAGE_DIE_SIDES = 6;

/** "If they took 30ft or more of fall damage, they also fall prone" (L544). */
export const LYRIAN_FALL_DAMAGE_PRONE_FT = 30;

/**
 * Charge gate for mounted movement — "moving at least 20ft" (Trample,
 * true-abilities.json; Lance "Charger Weapon", L1233; Brace, key abilities).
 */
export const LYRIAN_CHARGE_MIN_FT = 20;

/** "While a mount is being used and up to a day after that" (L800). */
export const LYRIAN_HEROIC_MOUNT_GRACE_DAYS = 1;

// ---------------------------------------------------------------------------
// Mount roster
// ---------------------------------------------------------------------------

/** Straight-line movement drawback mode (rulebook L778 + item text). */
export type LyrianMountLineMovement =
  /** "Line Movement: You may only move in a straight line when taking a movement action." (Boar, Horse). */
  | 'always'
  /** "While flying you may only move in a straight line ... While moving only on the ground ... this restriction does not apply." (Pegasus, Wyvern). */
  | 'while-flying'
  /** No Line Movement text in the v0.13.3 item data (Wolf, Giant Dragonfly). */
  | 'none';

export interface LyrianMountStats {
  readonly hp: number;
  readonly focus: number;
  readonly power: number;
  readonly agility: number;
  readonly toughness: number;
}

/** One canonical Lyrian combat mount (rulebook L808-810 + catalog item). */
export interface LyrianMountProfile {
  /** Catalog item slug (config/lyrian-v0.13.3-runtime.json items). */
  readonly slug: string;
  /** Catalog display name. */
  readonly name: string;
  /** Name in the rulebook "Types of mounts" list (L810). */
  readonly rulebookName: string;
  /** The mount's own size (item sheet "Size:"). */
  readonly size: SizeCategory;
  /** Rider size restriction — the rulebook's per-mount parenthetical (L810). */
  readonly riderSize: SizeCategory;
  /** Combat speed in ft (item sheet "Speed:"). */
  readonly speedFt: number;
  /** Ground speed of a flying mount (item text); null for ground mounts. */
  readonly groundSpeedFt: number | null;
  readonly flying: boolean;
  readonly lineMovement: LyrianMountLineMovement;
  /**
   * Riding skill points required to ride "properly" (L812 "may require").
   * v0.13.3 item data defines none — every roster mount is 0; GM-discretion
   * mounts override via the turn-end input.
   */
  readonly requiredRidingSkillPoints: number;
  /** Item-sheet stat block ("Stats:" in the description). */
  readonly stats: LyrianMountStats;
  /** Catalog cost in Clim. */
  readonly costClim: number;
  /** Special-quality names from the item sheet ("Special Qualities:"). */
  readonly specialQualities: readonly string[];
}

/**
 * The canonical v0.13.3 combat mount roster — rulebook L810 list, stats and
 * qualities from the catalog items (verified 1:1 by the test suite).
 */
export const LYRIAN_MOUNTS = {
  'giant-dragonfly': {
    slug: 'giant-dragonfly',
    name: 'Giant Dragonfly',
    rulebookName: 'Dragonfly',
    size: 'small',
    riderSize: 'tiny',
    speedFt: 30,
    groundSpeedFt: 5,
    flying: true,
    lineMovement: 'none',
    requiredRidingSkillPoints: 0,
    stats: { hp: 18, focus: 3, power: 2, agility: 6, toughness: 1 },
    costClim: 1500,
    specialQualities: ['Tiny Flying Mount', 'Spectral Trample'],
  },
  boar: {
    slug: 'boar',
    name: 'Boar',
    rulebookName: 'Boar',
    size: 'medium',
    riderSize: 'small',
    speedFt: 30,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'always',
    requiredRidingSkillPoints: 0,
    stats: { hp: 45, focus: 2, power: 4, agility: 2, toughness: 4 },
    costClim: 1500,
    specialQualities: ['Boar Charge', 'Line Movement'],
  },
  horse: {
    slug: 'horse',
    name: 'Horse',
    rulebookName: 'Horse',
    size: 'large',
    riderSize: 'medium',
    speedFt: 50,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'always',
    requiredRidingSkillPoints: 0,
    stats: { hp: 30, focus: 3, power: 3, agility: 3, toughness: 3 },
    costClim: 2000,
    specialQualities: ['Line Movement'],
  },
  wolf: {
    slug: 'wolf',
    name: 'Wolf',
    rulebookName: 'Wolf',
    size: 'large',
    riderSize: 'medium',
    speedFt: 25,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'none',
    requiredRidingSkillPoints: 0,
    stats: { hp: 25, focus: 4, power: 4, agility: 3, toughness: 3 },
    costClim: 3000,
    specialQualities: ['Topple Prey'],
  },
  pegasus: {
    slug: 'pegasus',
    name: 'Pegasus',
    rulebookName: 'Pegasus',
    size: 'large',
    riderSize: 'medium',
    speedFt: 60,
    groundSpeedFt: 20,
    flying: true,
    lineMovement: 'while-flying',
    requiredRidingSkillPoints: 0,
    stats: { hp: 45, focus: 4, power: 4, agility: 5, toughness: 4 },
    costClim: 5000,
    specialQualities: ['Flying Mount', 'In flight vulnerability'],
  },
  wyvern: {
    slug: 'wyvern',
    name: 'Wyvern',
    rulebookName: 'Wyvern',
    size: 'large',
    riderSize: 'medium',
    speedFt: 40,
    groundSpeedFt: 20,
    flying: true,
    lineMovement: 'while-flying',
    requiredRidingSkillPoints: 0,
    stats: { hp: 75, focus: 4, power: 6, agility: 3, toughness: 6 },
    costClim: 10000,
    specialQualities: ['Flying Mount', 'In flight vulnerability', 'Breath Weapon'],
  },
} as const satisfies Record<string, LyrianMountProfile>;

/** Canonical mount ids (catalog slugs of the rulebook L810 roster). */
export type LyrianMountId = keyof typeof LYRIAN_MOUNTS;

/**
 * Resolve a mount profile; throws on an unknown id (the roster is exactly the
 * rulebook L810 list — unlisted creatures are GM discretion, L814).
 */
export function getLyrianMountProfile(mountId: string): LyrianMountProfile {
  if (!Object.prototype.hasOwnProperty.call(LYRIAN_MOUNTS, mountId)) {
    throw new Error(
      `Unknown mount '${mountId}' (expected one of ${Object.keys(LYRIAN_MOUNTS).join(', ')}).`,
    );
  }
  return LYRIAN_MOUNTS[mountId as LyrianMountId];
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Rider Riding check state passed through to resolveSkillCheck (P5.1). This
 * module fills `skill: 'riding'` and the DC; everything else (skillPoints,
 * subStats, expertises, rollers) is the caller's rider state.
 */
export type LyrianRidingCheckInput = Omit<LyrianSkillCheckInput, 'skill' | 'dc'>;

export interface LyrianFallDamageInput {
  /** Fall distance in ft (clamped at 0). */
  fallFt: number;
  /** Injectable d6 roller (1-6); overrides seed. */
  rollDie?: () => number;
  /** Deterministic RNG seed (seedrandom); ignored when rollDie is given. */
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
  random?: () => number;
}

export interface LyrianFallDamageResult {
  fallFt: number;
  /** roundDown(fallFt / 10) — "For every 10 feet fallen, ... 1d6" (L544). */
  diceCount: number;
  diceSides: number;
  /** True damage: "not reduced by Guard or any other effect" (L666). */
  damageType: 'true';
  /** e.g. '3d6'. */
  formula: string;
  /** "If they took 30ft or more of fall damage, they also fall prone" (L544). */
  prone: boolean;
  rolls: number[];
  total: number;
}

// ---------------------------------------------------------------------------
// Fall damage
// ---------------------------------------------------------------------------

function fallDiceRoller(input: { rollDie?: () => number; random?: () => number; seed?: string }): () => number {
  if (input.rollDie) return input.rollDie;
  if (input.random) {
    const random = input.random;
    return () => Math.floor(random() * LYRIAN_FALL_DAMAGE_DIE_SIDES) + 1;
  }
  if (input.seed) {
    const rng = seedrandom(input.seed);
    return () => Math.floor(rng() * LYRIAN_FALL_DAMAGE_DIE_SIDES) + 1;
  }
  return () => Math.floor(Math.random() * LYRIAN_FALL_DAMAGE_DIE_SIDES) + 1;
}

/**
 * Fall damage: "For every 10 feet fallen, a character takes 1d6 true damage.
 * If they took 30ft or more of fall damage, they also fall prone." (L544).
 * Dice count floors per the general round-down rule (L23).
 */
export function computeLyrianFallDamage(input: LyrianFallDamageInput): LyrianFallDamageResult {
  const fallFt = Math.max(0, input.fallFt);
  const diceCount = roundDown(fallFt / LYRIAN_FALL_DAMAGE_FT_PER_DIE);
  const roller = fallDiceRoller(input);
  const rolls: number[] = [];
  for (let i = 0; i < diceCount; i += 1) {
    rolls.push(roller());
  }
  return {
    fallFt,
    diceCount,
    diceSides: LYRIAN_FALL_DAMAGE_DIE_SIDES,
    damageType: 'true',
    formula: `${diceCount}d${LYRIAN_FALL_DAMAGE_DIE_SIDES}`,
    prone: fallFt >= LYRIAN_FALL_DAMAGE_PRONE_FT,
    rolls,
    total: rolls.reduce((sum, roll) => sum + roll, 0),
  };
}

// ---------------------------------------------------------------------------
// Mounting & dismounting
// ---------------------------------------------------------------------------

export type LyrianMountRejection =
  /** Beyond 5ft of the mount (L790). */
  | 'too-far'
  /** The mount already has a rider — "an unused mount" (L790). */
  | 'mount-in-use'
  /** Rider size vs the mount's rider cap (L810). */
  | 'rider-size-mismatch';

export interface LyrianAttemptMountInput {
  mountId: string;
  riderSize: SizeCategory;
  /** Distance from the rider to the mount in ft. */
  distanceFt: number;
  /** True when the mount already has a rider (L790 "unused mount"). */
  mountInUse: boolean;
  /** Attempt the faster DC20 mount (L790 "You may also attempt"). */
  attemptFast?: boolean;
  /** Rider Riding state for the fast check; required when attemptFast. */
  ridingCheck?: LyrianRidingCheckInput;
}

export interface LyrianAttemptMountResult {
  mounted: boolean;
  /** 0 on a fast-check success, else 1 (a failed check still mounts, L790). */
  apCost: number;
  reason: LyrianMountRejection | null;
  details: string | null;
  /** The DC20 roll when a fast mount was attempted (null otherwise). */
  fastCheck: LyrianSkillCheckResult | null;
}

export interface LyrianAttemptDismountInput {
  /** True while the rider is on the mount (L792). */
  mounted: boolean;
  /** Distance from the mount to the chosen step-off spot in ft (max 5). */
  destinationFt: number;
  /** True when the chosen spot is occupied ("an empty spot", L792). */
  destinationOccupied?: boolean;
  /** Attempt the faster DC20 dismount (L792). */
  attemptFast?: boolean;
  ridingCheck?: LyrianRidingCheckInput;
}

export interface LyrianAttemptDismountResult {
  dismounted: boolean;
  /** 0 on a fast-check success, else 1 (a failed check still dismounts, L792). */
  apCost: number;
  reason: 'not-mounted' | 'destination-too-far' | 'destination-occupied' | null;
  details: string | null;
  fastCheck: LyrianSkillCheckResult | null;
}

/**
 * Mount a creature: "When standing within 5ft of an unused mount, a character
 * may spend 1 AP to mount it. You may also attempt to mount it faster by
 * making a Riding check against DC20. On success, you get on top of your mount
 * for 0 AP. On failure, you spend the 1 AP to get on it." (L790)
 *
 * The rider size must match the mount's rulebook rider cap exactly (L810);
 * the check is optional and only ever changes the AP cost, never the outcome.
 */
export function attemptMount(input: LyrianAttemptMountInput): LyrianAttemptMountResult {
  const profile = getLyrianMountProfile(input.mountId);
  const { riderSize, distanceFt, mountInUse, attemptFast = false, ridingCheck } = input;

  if (riderSize !== profile.riderSize) {
    return {
      mounted: false,
      apCost: 0,
      reason: 'rider-size-mismatch',
      details:
        `A ${riderSize} rider cannot ride a ${profile.name} ` +
        `(requires a ${profile.riderSize} rider, rulebook L810).`,
      fastCheck: null,
    };
  }
  if (distanceFt > LYRIAN_MOUNT_RANGE_FT) {
    return {
      mounted: false,
      apCost: 0,
      reason: 'too-far',
      details: `${distanceFt}ft from the mount (max ${LYRIAN_MOUNT_RANGE_FT}ft, L790).`,
      fastCheck: null,
    };
  }
  if (mountInUse) {
    return {
      mounted: false,
      apCost: 0,
      reason: 'mount-in-use',
      details: `The ${profile.name} is already in use (L790 "unused mount").`,
      fastCheck: null,
    };
  }

  let fastCheck: LyrianSkillCheckResult | null = null;
  if (attemptFast) {
    if (!ridingCheck) {
      throw new Error(
        `attemptFast requires the rider's Riding check state (ridingCheck) ` +
          `for the DC${LYRIAN_MOUNT_DC.fastMountDismount} check (L790).`,
      );
    }
    fastCheck = resolveSkillCheck({
      ...ridingCheck,
      skill: 'riding',
      dc: LYRIAN_MOUNT_DC.fastMountDismount,
    });
  }
  // "On failure, you spend the 1 AP to get on it." (L790) — the check only
  // changes the cost, never the outcome.
  const apCost = fastCheck?.success === true ? 0 : LYRIAN_MOUNT_AP_COST;
  return { mounted: true, apCost, reason: null, details: null, fastCheck };
}

/**
 * Dismount: "you may dismount while mounted for 1 AP stepping off your mount
 * at an empty spot within 5ft of your mount. ... Riding check against DC20. On
 * success, you dismount for 0 AP. On failure, you lose 1 AP and dismount in
 * the chosen spot." (L792) — like mounting, the check only changes the cost.
 */
export function attemptDismount(input: LyrianAttemptDismountInput): LyrianAttemptDismountResult {
  const {
    mounted,
    destinationFt,
    destinationOccupied = false,
    attemptFast = false,
    ridingCheck,
  } = input;

  if (!mounted) {
    return {
      dismounted: false,
      apCost: 0,
      reason: 'not-mounted',
      details: 'The rider is not mounted (L792).',
      fastCheck: null,
    };
  }
  if (destinationFt > LYRIAN_MOUNT_RANGE_FT) {
    return {
      dismounted: false,
      apCost: 0,
      reason: 'destination-too-far',
      details: `${destinationFt}ft to the step-off spot (max ${LYRIAN_MOUNT_RANGE_FT}ft, L792).`,
      fastCheck: null,
    };
  }
  if (destinationOccupied) {
    return {
      dismounted: false,
      apCost: 0,
      reason: 'destination-occupied',
      details: 'The step-off spot is not empty (L792 "an empty spot").',
      fastCheck: null,
    };
  }

  let fastCheck: LyrianSkillCheckResult | null = null;
  if (attemptFast) {
    if (!ridingCheck) {
      throw new Error(
        `attemptFast requires the rider's Riding check state (ridingCheck) ` +
          `for the DC${LYRIAN_MOUNT_DC.fastMountDismount} check (L792).`,
      );
    }
    fastCheck = resolveSkillCheck({
      ...ridingCheck,
      skill: 'riding',
      dc: LYRIAN_MOUNT_DC.fastMountDismount,
    });
  }
  // "On failure, you lose 1 AP and dismount in the chosen spot." (L792).
  const apCost = fastCheck?.success === true ? 0 : LYRIAN_MOUNT_AP_COST;
  return { dismounted: true, apCost, reason: null, details: null, fastCheck };
}

// ---------------------------------------------------------------------------
// End-of-turn Riding control check
// ---------------------------------------------------------------------------

export interface LyrianMountedTurnEndInput {
  mountId: string;
  /** Rider Riding state; skillPoints is compared against the requirement. */
  ridingCheck: LyrianRidingCheckInput;
  /** GM override of the mount's Riding-point requirement (L812 "may require"). */
  requiredRidingSkillPoints?: number;
  /** True when the mount is flying at turn end (the landing differs, L812). */
  flying?: boolean;
  /** Current altitude in ft; required when flying (the rider falls to it). */
  altitudeFt?: number;
  /** d6 roller + seed for the fall damage of a flying throw. */
  rollDie?: () => number;
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed for the fall. */
  random?: () => number;
}

export interface LyrianMountedTurnEndResult {
  checkRequired: boolean;
  requiredRidingSkillPoints: number;
  investedRidingSkillPoints: number;
  /** The DC25 roll when the check was required (null otherwise). */
  check: LyrianSkillCheckResult | null;
  thrownOff: boolean;
  /** "falling prone" (L812) — true whenever thrownOff. */
  prone: boolean;
  /** "a random spot adjacent to the mount" or "the ground" when flying (L812). */
  landing: 'random-adjacent-spot' | 'falls-to-ground' | null;
  /** Fall damage when thrown off a flying mount (L812 + L804 "as normal"). */
  fall: LyrianFallDamageResult | null;
}

/**
 * End-of-turn Riding check: "If a character does not meet this requirement,
 * they must make a Riding check at the end of each turn against DC25 or be
 * thrown off, falling prone in a random spot adjacent to the mount (or falling
 * to the ground in case of a flying mount)." (L812)
 *
 * Meets-the-requirement riders never roll. The thrown-off landing spot is
 * grid placement (caller-side); the engine reports the landing mode and the
 * fall damage for flying throws.
 */
export function resolveMountedTurnEnd(
  input: LyrianMountedTurnEndInput,
): LyrianMountedTurnEndResult {
  const profile = getLyrianMountProfile(input.mountId);
  const required = input.requiredRidingSkillPoints ?? profile.requiredRidingSkillPoints;
  const invested = input.ridingCheck.skillPoints;
  const summary = {
    checkRequired: invested < required,
    requiredRidingSkillPoints: required,
    investedRidingSkillPoints: invested,
  };

  if (invested >= required) {
    return { ...summary, check: null, thrownOff: false, prone: false, landing: null, fall: null };
  }

  const check = resolveSkillCheck({
    ...input.ridingCheck,
    skill: 'riding',
    dc: LYRIAN_MOUNT_DC.endOfTurnControl,
  });
  if (check.success) {
    return { ...summary, check, thrownOff: false, prone: false, landing: null, fall: null };
  }

  const flying = input.flying === true;
  let fall: LyrianFallDamageResult | null = null;
  if (flying) {
    if (input.altitudeFt === undefined) {
      throw new Error(
        `Thrown from a flying ${profile.name}: altitudeFt is required to ` +
          `resolve the fall (L812).`,
      );
    }
    fall = computeLyrianFallDamage({
      fallFt: input.altitudeFt,
      rollDie: input.rollDie,
      random: input.random,
      seed: input.seed,
    });
  }
  return {
    ...summary,
    check,
    thrownOff: true,
    prone: true,
    landing: flying ? 'falls-to-ground' : 'random-adjacent-spot',
    fall,
  };
}

// ---------------------------------------------------------------------------
// Mounted movement
// ---------------------------------------------------------------------------

export type LyrianMountedMoveRejection =
  /** A Line Movement mount changed direction mid-move (L778). */
  | 'line-movement-direction-change'
  /** The declared distance exceeds the mount's speed for the mode (L776). */
  | 'exceeds-mount-speed'
  /** The mount has no flight (item text). */
  | 'mount-cannot-fly';

export interface LyrianMountedMoveInput {
  mountId: string;
  /** Declared movement distance in ft. */
  distanceFt: number;
  /** True when moving through the air on a flying mount. */
  flying?: boolean;
  /** Headings (deg, clockwise — P8.8 convention) at move start/end. When
   *  both are given, the straight-line constraint is validated. */
  lastHeadingDeg?: number;
  nextHeadingDeg?: number;
}

export interface LyrianMountedMoveResult {
  valid: boolean;
  reason: LyrianMountedMoveRejection | null;
  details: string | null;
  /** The mount's speed for the current mode (L776 "increases based on the
   *  type of mount you're using"). */
  effectiveSpeedFt: number;
  straightLineForced: boolean;
  /** True when the move covers >= 20ft (Trample / Charger Weapon / Brace). */
  movedAtLeast20ft: boolean;
}

/**
 * Validate a mounted movement action. "Most types of mounts force you to move
 * in a straight line. This means that you cannot change directions once you
 * begin moving. Check each mount in the Items section to confirm which mounts
 * have this drawback." (L778) — ANY heading change violates it (stricter than
 * the airship ">180 degrees" rule). Pegasus/Wyvern restrictions are
 * flying-only per their item text. Movement speed is the mount's speed for the
 * current mode (air speed while flying, the reduced ground speed otherwise).
 */
export function validateMountedMove(input: LyrianMountedMoveInput): LyrianMountedMoveResult {
  const profile = getLyrianMountProfile(input.mountId);
  const flying = input.flying === true;
  const effectiveSpeedFt = flying
    ? profile.speedFt
    : profile.flying
      ? profile.groundSpeedFt ?? profile.speedFt
      : profile.speedFt;
  const movedAtLeast20ft = input.distanceFt >= LYRIAN_CHARGE_MIN_FT;
  const straightLineForced =
    profile.lineMovement === 'always' ||
    (profile.lineMovement === 'while-flying' && flying);

  if (flying && !profile.flying) {
    return {
      valid: false,
      reason: 'mount-cannot-fly',
      details: `The ${profile.name} cannot fly (item text).`,
      effectiveSpeedFt: profile.speedFt,
      straightLineForced: false,
      movedAtLeast20ft,
    };
  }
  if (
    straightLineForced &&
    input.lastHeadingDeg !== undefined &&
    input.nextHeadingDeg !== undefined &&
    computeTurnAngleDeg(input.lastHeadingDeg, input.nextHeadingDeg) !== 0
  ) {
    return {
      valid: false,
      reason: 'line-movement-direction-change',
      details:
        `The ${profile.name} forces a straight line — "you cannot change ` +
        `directions once you begin moving" (L778).`,
      effectiveSpeedFt,
      straightLineForced,
      movedAtLeast20ft,
    };
  }
  if (input.distanceFt > effectiveSpeedFt) {
    return {
      valid: false,
      reason: 'exceeds-mount-speed',
      details:
        `${input.distanceFt}ft exceeds the ${profile.name}'s ` +
        `${effectiveSpeedFt}ft ${flying ? 'flight' : 'ground'} speed (L776).`,
      effectiveSpeedFt,
      straightLineForced,
      movedAtLeast20ft,
    };
  }
  return {
    valid: true,
    reason: null,
    details: null,
    effectiveSpeedFt,
    straightLineForced,
    movedAtLeast20ft,
  };
}

// ---------------------------------------------------------------------------
// Mounted targeting
// ---------------------------------------------------------------------------

export interface LyrianMountedTargetingInput {
  riderId: string;
  mountId: string;
  /** Which part of the mounted unit the attack selects (L796). */
  selection: 'rider' | 'mount';
  /** The cavalier's "Rider & Mount As One" is active (rider---mount-as-one). */
  riderMountAsOne?: boolean;
  /** The effect specifically says it targets mounts (the As One exception). */
  effectTargetsMounts?: boolean;
  /** True when the pair is flying (As One applies "while ... not flying"). */
  flying?: boolean;
}

export interface LyrianMountedTargetingResult {
  targetId: string;
  targetType: 'rider' | 'mount';
  targetable: boolean;
  reason: 'rider-mount-as-one' | null;
}

/**
 * Resolve a single-target selection against a mounted unit. "When a character
 * is mounted, both the character themselves as well as their mount are valid
 * targets for attacks. When choosing a target, you can choose to target the
 * mount of an enemy as if it was a normal target." (L796)
 *
 * "Rider & Mount As One" (cavalier) overrides the mount side: "While you are
 * mounted and not flying you and your mount are considered the same entity ...
 * your mount cannot be targeted by anything (including allied effects) unless
 * the effect specifically says it does."
 */
export function resolveMountedTargeting(
  input: LyrianMountedTargetingInput,
): LyrianMountedTargetingResult {
  const {
    riderId,
    mountId,
    selection,
    riderMountAsOne = false,
    effectTargetsMounts = false,
    flying = false,
  } = input;
  const targetId = selection === 'rider' ? riderId : mountId;
  const asOneActive = riderMountAsOne && !flying;
  const mountBlocked = selection === 'mount' && asOneActive && !effectTargetsMounts;
  return {
    targetId,
    targetType: selection,
    targetable: !mountBlocked,
    reason: mountBlocked ? 'rider-mount-as-one' : null,
  };
}

export interface LyrianAoEAgainstMountedInput {
  riderId: string;
  mountId: string;
  /** True when the ability's area covers the mounted unit's square. Rider and
   *  mount share their space ("You and your mount move together as one",
   *  L776), so coverage is judged once for the pair. */
  areaHitsUnitSpace: boolean;
}

export interface LyrianAoEAgainstMountedResult {
  affectedIds: string[];
  bothAffected: boolean;
}

/**
 * AoE resolution against a mounted unit: "If an ability that hits an area
 * would hit both rider and mount, then both of them are affected by the
 * ability as normal." (L798) — no single-target selection for areas.
 */
export function resolveAoEAgainstMounted(
  input: LyrianAoEAgainstMountedInput,
): LyrianAoEAgainstMountedResult {
  const affectedIds = input.areaHitsUnitSpace ? [input.riderId, input.mountId] : [];
  return { affectedIds, bothAffected: affectedIds.length === 2 };
}

// ---------------------------------------------------------------------------
// Mount death & the heroic flag
// ---------------------------------------------------------------------------

export interface LyrianMountDefeatInput {
  mountId: string;
  /** Mount HP after the killing blow ("reduced to 0 or lower", L804). */
  mountHp: number;
  /** True when the rider was on the mount. */
  riderMounted: boolean;
  /** Current altitude in ft; required when the mount is flying. */
  altitudeFt?: number;
  /** d6 roller + seed for the fall damage. */
  rollDie?: () => number;
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed for the fall. */
  random?: () => number;
}

export interface LyrianMountDefeatResult {
  slain: boolean;
  /** "The rider is forcefully dismounted" (L804). */
  dismounted: boolean;
  /** "and knocked prone in their square" (L804). */
  knockedProne: boolean;
  /** Fall damage when the mount was flying (L804 "takes falling damage as
   *  normal"); null on the ground or when the rider was not mounted. */
  fall: LyrianFallDamageResult | null;
  /** "they may also use any items or abilities that use RP to stop their
   *  fall as normal" (L804) — caller decides; the engine reports availability. */
  rpFallStopAvailable: boolean;
  details: string | null;
}

/**
 * Mount death: "When a mount's hp is reduced to 0 or lower, it is slain. The
 * rider is forcefully dismounted and knocked prone in their square. If the
 * rider was on top of a flying mount, then he begins to fall to the ground and
 * takes falling damage as normal though they may also use any items or
 * abilities that use RP to stop their fall as normal." (L804)
 */
export function onMountDefeated(input: LyrianMountDefeatInput): LyrianMountDefeatResult {
  const profile = getLyrianMountProfile(input.mountId);
  const { mountHp, riderMounted } = input;

  if (mountHp > 0) {
    return {
      slain: false,
      dismounted: false,
      knockedProne: false,
      fall: null,
      rpFallStopAvailable: false,
      details: null,
    };
  }

  let fall: LyrianFallDamageResult | null = null;
  let rpFallStopAvailable = false;
  if (profile.flying && riderMounted) {
    if (input.altitudeFt === undefined) {
      throw new Error(
        `The ${profile.name} is flying; altitudeFt is required to resolve the ` +
          `rider's fall (L804).`,
      );
    }
    fall = computeLyrianFallDamage({
      fallFt: input.altitudeFt,
      rollDie: input.rollDie,
      random: input.random,
      seed: input.seed,
    });
    rpFallStopAvailable = true;
  }

  return {
    slain: true,
    dismounted: riderMounted,
    knockedProne: riderMounted,
    fall,
    rpFallStopAvailable,
    details: null,
  };
}

export interface LyrianHeroicMountInput {
  /** True when the rider's unit tier is heroic ("if the rider is also a
   *  heroic unit", L800). */
  riderIsHeroic: boolean;
  /** True while the mount "is being used" (L800). */
  mountInUse: boolean;
  /** Days since the mount was last used; 0 while in use. */
  daysSinceLastRide?: number;
}

export interface LyrianHeroicMountResult {
  countsAsHeroic: boolean;
  /** 'heroic' while the count is active; null otherwise (the mount's own
   *  tier is caller state — mounts carry no canon tier of their own). */
  unitTier: LyrianUnitTier | null;
  reason: 'rider-not-heroic' | 'in-use' | 'within-grace-day' | 'grace-expired' | null;
}

/**
 * Heroic mount flag: "While a mount is being used and up to a day after that,
 * it counts as a heroic unit for the purposes of determining what type of
 * abilities can affect it if the rider is also a heroic unit." (L800)
 *
 * The window is [in use, one day after use ends]; the rider must be heroic
 * too. This is an ability-eligibility count, not a stat change.
 */
export function evaluateHeroicMountStatus(
  input: LyrianHeroicMountInput,
): LyrianHeroicMountResult {
  if (!input.riderIsHeroic) {
    return { countsAsHeroic: false, unitTier: null, reason: 'rider-not-heroic' };
  }
  if (input.mountInUse) {
    return { countsAsHeroic: true, unitTier: 'heroic', reason: 'in-use' };
  }
  const days = input.daysSinceLastRide ?? 0;
  if (days <= LYRIAN_HEROIC_MOUNT_GRACE_DAYS) {
    return { countsAsHeroic: true, unitTier: 'heroic', reason: 'within-grace-day' };
  }
  return { countsAsHeroic: false, unitTier: null, reason: 'grace-expired' };
}
