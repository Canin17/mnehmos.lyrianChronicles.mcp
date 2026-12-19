/**
 * LYRIAN CHRONICLES v0.13.3 — AIRSHIPS & AERIAL STAFF COMBAT (P8.8)
 *
 * Pure rules encoding for airship integrity and Aerial Staff combat.
 * "LLM describes, engine validates" — nothing here touches the database or
 * engine state; every transition returns a new state object and never
 * mutates its input.
 *
 * Canon (rulebook-0.13.3.md § "Airships" / § "Aerial Staff"):
 *
 * - "Airships are an unique type of artifice that are large floating ships.
 *   Each Airship has its own weapons and shields."
 * - "Instead of targeting a unit a player may instead opt to target an
 *   airship. All damage is transfered to the shields of the airship first
 *   before damaging the HP."
 * - "If the airship's HP is reduced to 0 then the airship can no longer fly
 *   and crashes onto the ground."
 * - "All Aerial Staves have line movement and a turn rating. Your movement
 *   speed reduces to this turn rating for the next movement action when
 *   making a movement more than 180 degrees behind your last one."
 * - "When riding an Aerial Staff you start in 'Aerial Mode'. While in Aerial
 *   Mode you cannot use any attacks or actions that are not airship weapons
 *   or have the Aerial Mage keyword. Because an Aerial Staff is considered
 *   an airship, it also does not benefit from things such as movement speed
 *   buffs on yourself."
 * - "Your movement generates 'Strafe X' where X is the distance moved towards
 *   the target. Strafe is required for firing Aerial Staff weapons. After
 *   attacking or changing directions, Strafe resets to 0."
 * - "Aerial Mage has 3 types of weapons: Fixed weapons can only be fired at
 *   the Strafe Target. Gimbaled weapons can be fired at targets within 180
 *   degrees in the direction you moved in last. Turret weapons have no
 *   restrictions."
 * - Strafe keyword (keywords.json): "You must have moved at least the Strafe
 *   distance towards the target before making an attack with this keyword."
 *
 * Item canon (config/lyrian-v0.13.3-runtime.json, aerial-staff--custom-model-):
 * Sorthern Arc Buster Cannon (Fixed, Strafe 50), Napalm Bomb (Fixed, Strafe
 * 25), Blaze Rifle (Gimballed, Strafe 10), Magic Rocket Pods / Sorthen Smoke
 * Pod (Turret), Sorthen Shield Projector (25 HP shield); Stock Model Engine
 * (65ft air speed, 10ft turn), Wing Model Engine (50ft air speed, 30ft turn).
 *
 * Design notes:
 * - Turn reading: "your movement speed reduces to this turn rating FOR THE
 *   NEXT movement action" — the engine arms `turnPenaltyPending` when a
 *   movement is detected more than 180 degrees behind the last one, and caps
 *   the FOLLOWING movement at the turn rating (one movement action only).
 *   The alternative reading (capping the turning movement itself) would need
 *   a caller-side pre-check of the same detection.
 * - "Behind" direction: `computeTurnAngleDeg` measures the clockwise
 *   rotation from the last heading ((new - last) mod 360, in [0, 360));
 *   more than 180 degrees of that rotation is "behind your last one".
 *   Exactly 180 (straight behind) does not trigger — the rulebook says
 *   "more than 180 degrees".
 * - Firing arcs are centered on the heading: gimbaled 180 = the forward
 *   half-plane (±90 degrees); turret 360 = unrestricted. Fixed weapons are
 *   the canon Strafe-Target identity check ("can only be fired at the Strafe
 *   Target"), not an angular cone — `isTargetInFiringArc` still accepts any
 *   cone width for callers that model fixed mounts geometrically.
 * - Strafe resets on attack ONLY when the attack is allowed (a rejected shot
 *   is not an attack) and on direction change (canon). The target-change
 *   reset is a design call: Strafe is per-target ("distance moved towards
 *   THE target", and the keyword reads "the Strafe distance towards the
 *   target"). Canon lists NO end-of-turn reset — the task brief's "or end of
 *   turn" diverges from the rulebook and is not implemented.
 * - Line movement is structural: one heading per movement action IS a
 *   straight-line movement. The "no line movement" engine variants (Budget /
 *   Arlan Custom) are a caller-side allowance, not modeled here.
 * - Hover mode (Aerial Mode Switch: "Hover mode allows you to attack with
 *   normal attacks with one hand. Your airships movement speed is reduced to
 *   10ft") is not modeled — the restriction check applies while in Aerial
 *   Mode; the caller toggles modes.
 * - Overkill past 0 HP is wasted (same convention as the Pressured Task
 *   engine): `hpDamage` reports the HP actually lost, not the overflow.
 */

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "when making a movement MORE THAN 180 degrees behind your last one" — strictly greater. */
export const AERIAL_STAFF_TURN_PENALTY_THRESHOLD_DEG = 180;

/** "Gimbaled weapons can be fired at targets within 180 degrees in the direction you moved in last." */
export const GIMBALED_FIRING_ARC_DEG = 180;

/** "Turret weapons have no restrictions." */
export const TURRET_FIRING_ARC_DEG = 360;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** "Aerial Mage has 3 types of weapons: Fixed ... Gimbaled ... Turret". */
export type AirshipFiringArc = 'fixed' | 'gimbaled' | 'turret';

/** Why the Strafe X counter was zeroed by a movement. */
export type StrafeResetReason = 'direction-change' | 'target-change';

export interface LyrianAirshipDef {
  /** Catalog slug or ad-hoc id (e.g. 'aerial-staff--sparrow-model-'). */
  id: string;
  /** Display name (e.g. 'Aerial Staff (Sparrow Model)'). */
  name: string;
  /** Hull hit points; "reduced to 0" crashes the airship. */
  hp: number;
  /** Shield HP absorbing damage before HP (e.g. Sorthen Shield Projector: 25). Defaults to 0. */
  shields?: number;
}

export interface LyrianAirshipState {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  shields: number;
  maxShields: number;
  /** "the airship can no longer fly and crashes onto the ground" */
  crashed: boolean;
}

export interface LyrianAirshipDamageResolution {
  /** Updated state (new object; the input is never mutated). */
  state: LyrianAirshipState;
  /** Damage absorbed by the shields. */
  shieldDamage: number;
  /** Damage carried over to the HP (HP actually lost; overkill is wasted). */
  hpDamage: number;
  /** True when the HP reached 0 (crash). */
  crashed: boolean;
}

export interface LyrianAerialStaffFlightSpec {
  /** "65ft air speed" — the staff's own speed (Stock Model Engine). */
  speedFt: number;
  /** "10ft turn" — the speed a movement is reduced to after a sharp turn. */
  turnRatingFt: number;
}

export interface LyrianAerialStaffFlightState {
  /** The staff's air speed (ft). */
  speedFt: number;
  /** The staff's turn rating (ft). */
  turnRatingFt: number;
  /** Heading of the last movement action (degrees); null before the first movement. */
  lastMovementHeadingDeg: number | null;
  /** "Strafe X" — distance moved towards the Strafe Target (ft). */
  strafe: number;
  /** The target Strafe was accumulated towards; null when none. */
  strafeTargetId: string | null;
  /** Armed by a >180 degree turn: the NEXT movement is reduced to the turn rating. */
  turnPenaltyPending: boolean;
}

export interface LyrianAerialStaffMovementInput {
  state: LyrianAerialStaffFlightState;
  /** Heading of this movement action (degrees, any convention; wrapped internally). */
  newHeadingDeg: number;
  /** Distance the movement action wants to cover (ft); capped by the staff speed rules. */
  intendedDistanceFt: number;
  /** Target being moved towards (the Strafe Target). */
  strafeTargetId?: string;
  /** "X is the distance moved towards the target" — requires strafeTargetId. */
  distanceTowardsTargetFt?: number;
  /**
   * Movement speed buff on the RIDER (ft) — reported as ignored: "Because an
   * Aerial Staff is considered an airship, it also does not benefit from
   * things such as movement speed buffs on yourself."
   */
  selfSpeedBuffFt?: number;
}

export interface LyrianAerialStaffMovementResolution {
  /** Updated flight state (new object). */
  state: LyrianAerialStaffFlightState;
  /** Speed the movement action actually covers (ft). */
  speedUsedFt: number;
  /** The rider's self speed buff, ignored (ft). */
  selfSpeedBuffIgnoredFt: number;
  /** True when this movement was capped by a pending sharp-turn penalty. */
  turnPenaltyApplied: boolean;
  /** True when this movement's heading is more than 180 degrees behind the last one. */
  sharpTurnDetected: boolean;
  /** Why Strafe was zeroed (null when it kept accruing). */
  strafeResetReason: StrafeResetReason | null;
  /** Strafe distance gained this movement (ft). */
  strafeGainedFt: number;
}

export interface LyrianAerialModeActionDef {
  id: string;
  name: string;
  /** True for weapons mounted on the airship. */
  isAirshipWeapon?: boolean;
  /** True for actions/abilities with the Aerial Mage keyword. */
  hasAerialMageKeyword?: boolean;
}

export interface LyrianAerialModeActionCheck {
  allowed: boolean;
  /** Canon-grounded rejection reason; null when allowed. */
  reason: string | null;
}

export interface LyrianAerialStaffWeaponDef {
  id: string;
  name: string;
  /** "Fixed weapons ... Gimbaled weapons ... Turret weapons". */
  arc: AirshipFiringArc;
  /** "Strafe 50" — minimum distance (ft) moved towards the target before firing. */
  strafeRequiredFt?: number;
}

export interface LyrianAerialStaffWeaponAttackInput {
  state: LyrianAerialStaffFlightState;
  weapon: LyrianAerialStaffWeaponDef;
  /** Target being fired at. */
  targetId: string;
  /** Bearing from the staff to the target (degrees). */
  targetBearingDeg: number;
}

export interface LyrianAerialStaffWeaponAttackResolution {
  allowed: boolean;
  /** Rejection reason; null when allowed. */
  rejection: string | null;
  /** Updated flight state — Strafe resets to 0 when the attack is allowed. */
  state: LyrianAerialStaffFlightState;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/**
 * Clockwise rotation from the last movement heading to the new one, in
 * [0, 360). The rulebook's "more than 180 degrees behind your last one"
 * triggers above 180; a movement straight behind (180) does not.
 */
export function computeTurnAngleDeg(lastHeadingDeg: number, newHeadingDeg: number): number {
  return (((newHeadingDeg - lastHeadingDeg) % 360) + 360) % 360;
}

/**
 * Angular geometry check: is the target bearing inside an arc of `arcDeg`
 * degrees centered on `headingDeg`? Turret (360) covers every direction;
 * gimbaled (180) covers the forward half-plane (±90 degrees).
 */
export function isTargetInFiringArc(headingDeg: number, targetBearingDeg: number, arcDeg: number): boolean {
  if (arcDeg >= TURRET_FIRING_ARC_DEG) {
    return true; // "Turret weapons have no restrictions."
  }
  const delta = computeTurnAngleDeg(headingDeg, targetBearingDeg);
  const halfArc = arcDeg / 2;
  return delta <= halfArc || 360 - delta <= halfArc;
}

// ---------------------------------------------------------------------------
// Airship integrity: shields -> HP -> crash
// ---------------------------------------------------------------------------

/** Create an airship's integrity state from its item/part definition. */
export function createLyrianAirship(def: LyrianAirshipDef): LyrianAirshipState {
  if (!def.id) {
    throw new Error('Airship is missing an id');
  }
  if (!def.name) {
    throw new Error(`Airship '${def.id}' is missing a name`);
  }
  if (!Number.isInteger(def.hp) || def.hp < 1) {
    throw new Error(`Airship '${def.id}' needs at least 1 HP (got ${def.hp})`);
  }
  const shields = def.shields ?? 0;
  if (!Number.isInteger(shields) || shields < 0) {
    throw new Error(`Airship '${def.id}' needs shields of at least 0 (got ${shields})`);
  }
  return {
    id: def.id,
    name: def.name,
    hp: def.hp,
    maxHp: def.hp,
    shields,
    maxShields: shields,
    crashed: false,
  };
}

/**
 * Apply damage to an airship: "All damage is transfered to the shields of
 * the airship first before damaging the HP." Overflow carries to the HP;
 * "If the airship's HP is reduced to 0 then the airship can no longer fly
 * and crashes onto the ground."
 */
export function applyLyrianAirshipDamage(
  state: LyrianAirshipState,
  damage: number,
): LyrianAirshipDamageResolution {
  if (!Number.isFinite(damage) || damage < 0) {
    throw new Error(`Airship damage must be at least 0 (got ${damage})`);
  }
  if (damage === 0) {
    return { state, shieldDamage: 0, hpDamage: 0, crashed: state.crashed };
  }

  // Shields absorb first; the remainder hits the HP (overkill past 0 is wasted).
  const shieldDamage = Math.min(state.shields, damage);
  const overflow = damage - shieldDamage;
  const hpDamage = Math.min(overflow, state.hp);
  const hp = state.hp - hpDamage;
  const crashed = hp <= 0 || state.crashed;

  return {
    state: { ...state, shields: state.shields - shieldDamage, hp, crashed },
    shieldDamage,
    hpDamage,
    crashed,
  };
}

// ---------------------------------------------------------------------------
// Aerial Mode: action restrictions
// ---------------------------------------------------------------------------

/**
 * "While in Aerial Mode you cannot use any attacks or actions that are not
 * airship weapons or have the Aerial Mage keyword." Riding an Aerial Staff
 * starts in Aerial Mode.
 */
export function isActionAllowedInAerialMode(action: LyrianAerialModeActionDef): LyrianAerialModeActionCheck {
  if (!action.id) {
    throw new Error('Aerial Mode action is missing an id');
  }
  if (!action.name) {
    throw new Error(`Aerial Mode action '${action.id}' is missing a name`);
  }
  if (action.isAirshipWeapon || action.hasAerialMageKeyword) {
    return { allowed: true, reason: null };
  }
  return {
    allowed: false,
    reason:
      `Aerial Mode allows only airship weapons and Aerial Mage keyword actions; ` +
      `"${action.name}" is neither.`,
  };
}

// ---------------------------------------------------------------------------
// Aerial Staff flight: movement, turn rating, Strafe X
// ---------------------------------------------------------------------------

/** Create the flight state of an Aerial Staff from its engine spec. */
export function createAerialStaffFlight(spec: LyrianAerialStaffFlightSpec): LyrianAerialStaffFlightState {
  if (!Number.isInteger(spec.speedFt) || spec.speedFt < 0) {
    throw new Error(`Aerial Staff needs an air speed of at least 0 ft (got ${spec.speedFt})`);
  }
  if (!Number.isInteger(spec.turnRatingFt) || spec.turnRatingFt < 0) {
    throw new Error(`Aerial Staff needs a turn rating of at least 0 ft (got ${spec.turnRatingFt})`);
  }
  return {
    speedFt: spec.speedFt,
    turnRatingFt: spec.turnRatingFt,
    lastMovementHeadingDeg: null,
    strafe: 0,
    strafeTargetId: null,
    turnPenaltyPending: false,
  };
}

/**
 * Resolve one Aerial Staff movement action:
 *
 * - Speed: a movement action covers at most the staff's air speed; a pending
 *   sharp-turn penalty reduces it to the turn rating ("Your movement speed
 *   reduces to this turn rating for the next movement action"). The rider's
 *   self speed buffs are ignored (the staff is an airship) and reported back.
 * - Turn rating: a heading more than 180 degrees behind the last movement
 *   arms the penalty for the NEXT movement action.
 * - Strafe X: "Your movement generates 'Strafe X' where X is the distance
 *   moved towards the target." It resets on direction change (and on a new
 *   Strafe Target — Strafe is per-target); the gained distance accrues after
 *   any reset.
 */
export function resolveAerialStaffMovement(
  input: LyrianAerialStaffMovementInput,
): LyrianAerialStaffMovementResolution {
  const {
    state,
    newHeadingDeg,
    intendedDistanceFt,
    strafeTargetId,
    distanceTowardsTargetFt,
    selfSpeedBuffFt,
  } = input;

  if (!Number.isFinite(newHeadingDeg)) {
    throw new Error(`Movement heading must be a number (got ${newHeadingDeg})`);
  }
  if (!Number.isFinite(intendedDistanceFt) || intendedDistanceFt < 0) {
    throw new Error(`Intended movement distance must be at least 0 ft (got ${intendedDistanceFt})`);
  }
  if (distanceTowardsTargetFt !== undefined) {
    if (!Number.isFinite(distanceTowardsTargetFt) || distanceTowardsTargetFt < 0) {
      throw new Error(
        `Strafe distance towards the target must be at least 0 ft (got ${distanceTowardsTargetFt})`,
      );
    }
    if (strafeTargetId === undefined) {
      throw new Error(
        `distanceTowardsTargetFt requires a strafeTargetId — ` +
          `"Strafe X" is the distance moved towards the target`,
      );
    }
  }

  // Speed: the staff flies at its own speed; rider self buffs do not apply.
  let speedUsedFt = Math.min(intendedDistanceFt, state.speedFt);
  let turnPenaltyApplied = false;
  if (state.turnPenaltyPending) {
    speedUsedFt = Math.min(speedUsedFt, state.turnRatingFt);
    turnPenaltyApplied = true;
  }

  // Sharp-turn detection against the LAST movement heading.
  const sharpTurnDetected =
    state.lastMovementHeadingDeg !== null &&
    computeTurnAngleDeg(state.lastMovementHeadingDeg, newHeadingDeg) >
      AERIAL_STAFF_TURN_PENALTY_THRESHOLD_DEG;

  // Strafe: reset on direction change, then accrue this movement's distance.
  let strafe = state.strafe;
  let strafeResetReason: StrafeResetReason | null = null;
  if (state.lastMovementHeadingDeg !== null && newHeadingDeg !== state.lastMovementHeadingDeg) {
    strafe = 0;
    strafeResetReason = 'direction-change';
  }
  const nextStrafeTargetId = strafeTargetId ?? state.strafeTargetId;
  if (
    strafeTargetId !== undefined &&
    state.strafeTargetId !== null &&
    strafeTargetId !== state.strafeTargetId &&
    strafeResetReason === null
  ) {
    strafe = 0;
    strafeResetReason = 'target-change';
  }
  const strafeGainedFt = distanceTowardsTargetFt ?? 0;

  return {
    state: {
      ...state,
      lastMovementHeadingDeg: newHeadingDeg,
      // The penalty detected HERE applies to the NEXT movement action.
      turnPenaltyPending: sharpTurnDetected,
      strafe: strafe + strafeGainedFt,
      strafeTargetId: nextStrafeTargetId,
    },
    speedUsedFt,
    selfSpeedBuffIgnoredFt: selfSpeedBuffFt ?? 0,
    turnPenaltyApplied,
    sharpTurnDetected,
    strafeResetReason,
    strafeGainedFt,
  };
}

// ---------------------------------------------------------------------------
// Aerial Staff weapons: firing arcs + Strafe requirement
// ---------------------------------------------------------------------------

/**
 * Resolve an Aerial Staff weapon attack:
 *
 * - "Strafe is required for firing Aerial Staff weapons"; a weapon's
 *   "Strafe X" value is the minimum distance moved towards the target
 *   ("You must have moved at least the Strafe distance towards the target
 *   before making an attack with this keyword").
 * - Fixed: "can only be fired at the Strafe Target" (identity check).
 * - Gimbaled: "within 180 degrees in the direction you moved in last".
 * - Turret: "no restrictions".
 * - "After attacking or changing directions, Strafe resets to 0" — a
 *   rejected shot is not an attack, so only an allowed attack resets it.
 */
export function resolveAerialStaffWeaponAttack(
  input: LyrianAerialStaffWeaponAttackInput,
): LyrianAerialStaffWeaponAttackResolution {
  const { state, weapon, targetId, targetBearingDeg } = input;

  if (weapon.arc !== 'fixed' && weapon.arc !== 'gimbaled' && weapon.arc !== 'turret') {
    throw new Error(
      `Unknown airship firing arc "${String(weapon.arc)}" (expected fixed, gimbaled, or turret)`,
    );
  }
  if (
    weapon.strafeRequiredFt !== undefined &&
    (!Number.isInteger(weapon.strafeRequiredFt) || weapon.strafeRequiredFt < 0)
  ) {
    throw new Error(
      `Weapon '${weapon.id}' needs a Strafe distance of at least 0 (got ${weapon.strafeRequiredFt})`,
    );
  }
  if (!Number.isFinite(targetBearingDeg)) {
    throw new Error(`Target bearing must be a number (got ${targetBearingDeg})`);
  }

  let rejection: string | null = null;

  // Strafe gates: the general requirement, then the weapon's Strafe X value.
  if (state.strafe <= 0) {
    rejection = 'Strafe is required for firing Aerial Staff weapons — move towards the target first.';
  } else if (state.strafe < (weapon.strafeRequiredFt ?? 0)) {
    rejection =
      `"${weapon.name}" requires Strafe ${weapon.strafeRequiredFt}; ` +
      `the staff has Strafe ${state.strafe}.`;
  }

  if (rejection === null) {
    if (weapon.arc === 'fixed') {
      if (state.strafeTargetId !== targetId) {
        rejection =
          `Fixed weapons can only be fired at the Strafe Target ` +
          `('${state.strafeTargetId ?? 'none'}'), not '${targetId}'.`;
      }
    } else if (weapon.arc === 'gimbaled') {
      if (state.lastMovementHeadingDeg === null) {
        rejection =
          `Gimbaled weapons fire within 180 degrees in the direction you moved in last; ` +
          `this staff has not moved yet.`;
      } else if (
        !isTargetInFiringArc(state.lastMovementHeadingDeg, targetBearingDeg, GIMBALED_FIRING_ARC_DEG)
      ) {
        rejection =
          `'${targetId}' is outside the 180° gimbaled arc in the direction the staff last moved.`;
      }
    }
    // Turret: "Turret weapons have no restrictions."
  }

  const allowed = rejection === null;
  return {
    allowed,
    rejection,
    state: allowed ? { ...state, strafe: 0 } : state,
  };
}