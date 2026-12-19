/**
 * Lyrian Chronicles v0.13.3 — Airships & Aerial Staff combat engine tests (P8.8).
 *
 * Canon: rulebook-0.13.3.md § "Airships" + § "Aerial Staff":
 * - "Airships are an unique type of artifice that are large floating ships.
 *    Each Airship has its own weapons and shields."
 * - "Instead of targeting a unit a player may instead opt to target an
 *    airship. All damage is transfered to the shields of the airship first
 *    before damaging the HP."
 * - "If the airship's HP is reduced to 0 then the airship can no longer fly
 *    and crashes onto the ground."
 * - "All Aerial Staves have line movement and a turn rating. Your movement
 *    speed reduces to this turn rating for the next movement action when
 *    making a movement more than 180 degrees behind your last one."
 * - "When riding an Aerial Staff you start in 'Aerial Mode'. While in Aerial
 *    Mode you cannot use any attacks or actions that are not airship weapons
 *    or have the Aerial Mage keyword. Because an Aerial Staff is considered
 *    an airship, it also does not benefit from things such as movement speed
 *    buffs on yourself."
 * - "Your movement generates 'Strafe X' where X is the distance moved towards
 *    the target. Strafe is required for firing Aerial Staff weapons. After
 *    attacking or changing directions, Strafe resets to 0."
 * - "Aerial Mage has 3 types of weapons: Fixed weapons can only be fired at
 *    the Strafe Target. Gimbaled weapons can be fired at targets within 180
 *    degrees in the direction you moved in last. Turret weapons have no
 *    restrictions."
 *
 * Strafe keyword (keywords.json): "You must have moved at least the Strafe
 * distance towards the target before making an attack with this keyword."
 *
 * Item canon (config/lyrian-v0.13.3-runtime.json, aerial-staff--custom-model-):
 * - Sorthern Arc Buster Cannon: Fixed Weapon, Strafe 50. Napalm Bomb: Fixed,
 *   Strafe 25. Blaze Rifle: Gimballed, Strafe 10. Magic Rocket Pods and
 *   Sorthen Smoke Pod: Turret. Sorthen Shield Projector: 25 HP shield.
 * - Stock Model Engine: 65ft air speed, 10ft turn. Wing Model Engine: 50ft
 *   air speed, 30ft turn.
 */
import {
  AERIAL_STAFF_TURN_PENALTY_THRESHOLD_DEG,
  GIMBALED_FIRING_ARC_DEG,
  TURRET_FIRING_ARC_DEG,
  applyLyrianAirshipDamage,
  computeTurnAngleDeg,
  createAerialStaffFlight,
  createLyrianAirship,
  isActionAllowedInAerialMode,
  isTargetInFiringArc,
  resolveAerialStaffMovement,
  resolveAerialStaffWeaponAttack,
  type LyrianAerialStaffFlightState,
  type LyrianAerialStaffWeaponDef,
} from '../../../src/engine/lyrian/airships';

// ---------------------------------------------------------------------------
// Fixtures — canon item text (custom-model aerial staff parts)
// ---------------------------------------------------------------------------

/** "Sorthern Arc Buster Cannon — Fixed Weapon, 0 RP, 60ft range, Strafe 50" */
const BUSTER_CANNON: LyrianAerialStaffWeaponDef = {
  id: 'sorthern-arc-buster-cannon',
  name: 'Sorthern Arc Buster Cannon',
  arc: 'fixed',
  strafeRequiredFt: 50,
};

/** "Blaze Rifle — Gimballed Weapon, 120ft range, Strafe 10" */
const BLAZE_RIFLE: LyrianAerialStaffWeaponDef = {
  id: 'blaze-rifle',
  name: 'Blaze Rifle',
  arc: 'gimbaled',
  strafeRequiredFt: 10,
};

/** "Magic Rocket Pods — Turret Weapon, 0 RP, 30ft range" (no Strafe value) */
const MAGIC_ROCKET_PODS: LyrianAerialStaffWeaponDef = {
  id: 'magic-rocket-pods',
  name: 'Magic Rocket Pods',
  arc: 'turret',
};

/** Stock Model Engine: "65ft air speed, 10ft turn". */
const staff = (): LyrianAerialStaffFlightState =>
  createAerialStaffFlight({ speedFt: 65, turnRatingFt: 10 });

// ---------------------------------------------------------------------------
// Airship integrity: shields -> HP -> crash
// ---------------------------------------------------------------------------

describe('createLyrianAirship / applyLyrianAirshipDamage', () => {
  it('creates with shields and HP recorded, shields defaulting to 0', () => {
    const bare = createLyrianAirship({ id: 'sparrow', name: 'Aerial Staff (Sparrow Model)', hp: 20 });
    expect(bare).toEqual({
      id: 'sparrow',
      name: 'Aerial Staff (Sparrow Model)',
      hp: 20,
      maxHp: 20,
      shields: 0,
      maxShields: 0,
      crashed: false,
    });

    const shielded = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 30, shields: 25 });
    expect(shielded.shields).toBe(25);
    expect(shielded.maxShields).toBe(25);
    expect(shielded.crashed).toBe(false);
  });

  it('transfers damage to the shields first, before damaging the HP', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 40, shields: 15 });
    const result = applyLyrianAirshipDamage(ship, 10);
    expect(result.shieldDamage).toBe(10);
    expect(result.hpDamage).toBe(0);
    expect(result.state.shields).toBe(5);
    expect(result.state.hp).toBe(40);
    expect(result.crashed).toBe(false);
  });

  it('carries shield overflow over to the HP', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 30, shields: 10 });
    const result = applyLyrianAirshipDamage(ship, 25);
    expect(result.shieldDamage).toBe(10);
    expect(result.hpDamage).toBe(15);
    expect(result.state.shields).toBe(0);
    expect(result.state.hp).toBe(15);
    expect(result.crashed).toBe(false);
  });

  it('crashes the airship when its HP is reduced to 0', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 15, shields: 5 });
    const result = applyLyrianAirshipDamage(ship, 20);
    expect(result.state.shields).toBe(0);
    expect(result.state.hp).toBe(0);
    expect(result.state.crashed).toBe(true);
    expect(result.crashed).toBe(true);
  });

  it('wastes overkill past 0 HP', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 10 });
    const result = applyLyrianAirshipDamage(ship, 30);
    expect(result.hpDamage).toBe(10); // only 10 HP existed to lose
    expect(result.state.hp).toBe(0);
    expect(result.state.crashed).toBe(true);
  });

  it('ignores damage of 0 or less', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 10, shields: 5 });
    const result = applyLyrianAirshipDamage(ship, 0);
    expect(result.shieldDamage).toBe(0);
    expect(result.hpDamage).toBe(0);
    expect(result.state).toEqual(ship);
    expect(result.crashed).toBe(false);
  });

  it('is pure: the input state is never mutated', () => {
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 10, shields: 5 });
    const before = JSON.parse(JSON.stringify(ship)) as typeof ship;
    applyLyrianAirshipDamage(ship, 8);
    expect(ship).toEqual(before);
  });

  it('validates the airship definition', () => {
    expect(() => createLyrianAirship({ id: 'x', name: 'X', hp: 0 })).toThrow(/at least 1 HP/);
    expect(() => createLyrianAirship({ id: 'x', name: 'X', hp: 2.5 })).toThrow(/at least 1 HP/);
    expect(() => createLyrianAirship({ id: 'x', name: 'X', hp: 10, shields: -1 })).toThrow(/shields/);
    expect(() => createLyrianAirship({ id: 'x', name: '', hp: 10 })).toThrow(/name/);
    expect(() => applyLyrianAirshipDamage(
      createLyrianAirship({ id: 'x', name: 'X', hp: 10 }), -5,
    )).toThrow(/at least 0/);
  });
});

// ---------------------------------------------------------------------------
// Aerial Mode: action restrictions + self speed buffs ignored
// ---------------------------------------------------------------------------

describe('isActionAllowedInAerialMode', () => {
  it('allows airship weapons', () => {
    const check = isActionAllowedInAerialMode({
      id: 'blaze-rifle', name: 'Blaze Rifle', isAirshipWeapon: true,
    });
    expect(check.allowed).toBe(true);
    expect(check.reason).toBeNull();
  });

  it('allows Aerial Mage keyword actions', () => {
    const check = isActionAllowedInAerialMode({
      id: 'barrel-roll', name: 'Barrel Roll', hasAerialMageKeyword: true,
    });
    expect(check.allowed).toBe(true);
  });

  it('rejects attacks and actions that are neither', () => {
    const check = isActionAllowedInAerialMode({ id: 'slash', name: 'Longsword Slash' });
    expect(check.allowed).toBe(false);
    expect(check.reason).toMatch(/airship weapon/);
    expect(check.reason).toMatch(/Aerial Mage/);
  });

  it('validates the action identity', () => {
    expect(() => isActionAllowedInAerialMode({ id: '', name: 'X' })).toThrow(/id/);
    expect(() => isActionAllowedInAerialMode({ id: 'a', name: '' })).toThrow(/name/);
  });
});

// ---------------------------------------------------------------------------
// Movement: speed caps, ignored self buffs, turn rating penalty
// ---------------------------------------------------------------------------

describe('resolveAerialStaffMovement — speed and Aerial Mode buffs', () => {
  it('caps a movement action at the staff air speed', () => {
    const result = resolveAerialStaffMovement({
      state: staff(), newHeadingDeg: 0, intendedDistanceFt: 100,
    });
    expect(result.speedUsedFt).toBe(65); // "65ft air speed" (Stock Model Engine)
  });

  it('lets an intended distance below the speed stand', () => {
    const result = resolveAerialStaffMovement({
      state: staff(), newHeadingDeg: 0, intendedDistanceFt: 40,
    });
    expect(result.speedUsedFt).toBe(40);
  });

  it('ignores movement speed buffs on the rider (the staff is an airship)', () => {
    const result = resolveAerialStaffMovement({
      state: staff(), newHeadingDeg: 0, intendedDistanceFt: 100, selfSpeedBuffFt: 20,
    });
    expect(result.speedUsedFt).toBe(65); // buff NOT applied
    expect(result.selfSpeedBuffIgnoredFt).toBe(20);
  });

  it('validates the movement input', () => {
    const state = staff();
    expect(() => resolveAerialStaffMovement({ state, newHeadingDeg: NaN, intendedDistanceFt: 10 }))
      .toThrow(/heading/);
    expect(() => resolveAerialStaffMovement({ state, newHeadingDeg: 0, intendedDistanceFt: -5 }))
      .toThrow(/distance/);
    expect(() => resolveAerialStaffMovement({
      state, newHeadingDeg: 0, intendedDistanceFt: 10, distanceTowardsTargetFt: 10,
    })).toThrow(/target/); // Strafe X is the distance moved towards the target
    expect(() => createAerialStaffFlight({ speedFt: -1, turnRatingFt: 10 })).toThrow(/speed/);
    expect(() => createAerialStaffFlight({ speedFt: 65, turnRatingFt: 2.5 })).toThrow(/turn rating/);
  });
});

describe('computeTurnAngleDeg', () => {
  it('measures the clockwise rotation from the last heading, in [0, 360)', () => {
    expect(computeTurnAngleDeg(0, 190)).toBe(190);
    expect(computeTurnAngleDeg(350, 10)).toBe(20); // wrap-around, not 340
    expect(computeTurnAngleDeg(0, 180)).toBe(180);
    expect(computeTurnAngleDeg(90, 0)).toBe(270);
    expect(computeTurnAngleDeg(45, 45)).toBe(0);
    expect(computeTurnAngleDeg(0, 359)).toBe(359);
  });
});

describe('turn rating penalty (more than 180 degrees behind)', () => {
  it('detects no sharp turn on the first movement (nothing to be behind)', () => {
    const result = resolveAerialStaffMovement({
      state: staff(), newHeadingDeg: 0, intendedDistanceFt: 65,
    });
    expect(result.sharpTurnDetected).toBe(false);
    expect(result.turnPenaltyApplied).toBe(false);
    expect(result.speedUsedFt).toBe(65);
  });

  it('reduces the NEXT movement action to the turn rating after a >180 degree turn', () => {
    let flight = staff();
    // First movement establishes the heading.
    let result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 0, intendedDistanceFt: 65 });
    flight = result.state;
    // U-turn: 190 degrees behind the last movement.
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    flight = result.state;
    expect(result.sharpTurnDetected).toBe(true);
    expect(result.speedUsedFt).toBe(65); // the turning movement itself is not capped
    expect(flight.turnPenaltyPending).toBe(true);

    // "Your movement speed reduces to this turn rating for the next movement action"
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    expect(result.turnPenaltyApplied).toBe(true);
    expect(result.speedUsedFt).toBe(10); // Stock Model Engine: "10ft turn"
    expect(result.state.turnPenaltyPending).toBe(false);
  });

  it('reduces the speed for exactly ONE movement action', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 0, intendedDistanceFt: 65 });
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    expect(result.speedUsedFt).toBe(10); // penalized movement
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    expect(result.turnPenaltyApplied).toBe(false);
    expect(result.speedUsedFt).toBe(65); // back to full speed
  });

  it('does not trigger on exactly 180 degrees (straight behind)', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 0, intendedDistanceFt: 65 });
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 180, intendedDistanceFt: 65 });
    expect(result.sharpTurnDetected).toBe(false);
    expect(AERIAL_STAFF_TURN_PENALTY_THRESHOLD_DEG).toBe(180);
  });

  it('re-arms the penalty on consecutive sharp turns', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 0, intendedDistanceFt: 65 });
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 190, intendedDistanceFt: 65 });
    flight = result.state; // pending armed
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 20, intendedDistanceFt: 65 });
    // 190 -> 20 is itself 190 degrees behind: penalized AND re-arms.
    expect(result.turnPenaltyApplied).toBe(true);
    expect(result.sharpTurnDetected).toBe(true);
    flight = result.state;
    result = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 20, intendedDistanceFt: 65 });
    expect(result.speedUsedFt).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// Strafe X: accumulation and resets
// ---------------------------------------------------------------------------

describe('Strafe X counter', () => {
  it('movement towards the target generates Strafe X', () => {
    const result = resolveAerialStaffMovement({
      state: staff(),
      newHeadingDeg: 0,
      intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 40,
    });
    expect(result.strafeGainedFt).toBe(40);
    expect(result.strafeResetReason).toBeNull();
    expect(result.state.strafe).toBe(40);
    expect(result.state.strafeTargetId).toBe('goblin-1');
  });

  it('accumulates across movements towards the same target', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 0, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1', distanceTowardsTargetFt: 40,
    });
    flight = result.state;
    result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 0, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1', distanceTowardsTargetFt: 30,
    });
    expect(result.strafeResetReason).toBeNull();
    expect(result.state.strafe).toBe(70);
  });

  it('resets to 0 when changing directions', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 0, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1', distanceTowardsTargetFt: 40,
    });
    flight = result.state;
    // New movement in a different direction: "After attacking or changing
    // directions, Strafe resets to 0" — then this movement's strafe accrues.
    result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 90, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1', distanceTowardsTargetFt: 30,
    });
    expect(result.strafeResetReason).toBe('direction-change');
    expect(result.state.strafe).toBe(30);
  });

  it('resets when the Strafe Target changes (Strafe is per-target)', () => {
    let flight = staff();
    let result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 0, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-1', distanceTowardsTargetFt: 40,
    });
    flight = result.state;
    result = resolveAerialStaffMovement({
      state: flight, newHeadingDeg: 0, intendedDistanceFt: 65,
      strafeTargetId: 'goblin-2', distanceTowardsTargetFt: 20,
    });
    expect(result.strafeResetReason).toBe('target-change');
    expect(result.state.strafe).toBe(20);
    expect(result.state.strafeTargetId).toBe('goblin-2');
  });
});

// ---------------------------------------------------------------------------
// Firing arcs: Fixed / Gimbaled / Turret
// ---------------------------------------------------------------------------

describe('isTargetInFiringArc', () => {
  it('gimbaled 180 degree arc covers the forward half-plane', () => {
    expect(GIMBALED_FIRING_ARC_DEG).toBe(180);
    expect(isTargetInFiringArc(0, 90, 180)).toBe(true); // boundary: inside
    expect(isTargetInFiringArc(0, 270, 180)).toBe(true); // boundary: inside
    expect(isTargetInFiringArc(0, 45, 180)).toBe(true);
    expect(isTargetInFiringArc(0, 100, 180)).toBe(false);
    expect(isTargetInFiringArc(0, 180, 180)).toBe(false); // straight behind
  });

  it('turret 360 arc has no restrictions', () => {
    expect(TURRET_FIRING_ARC_DEG).toBe(360);
    for (const bearing of [0, 90, 180, 270, 359]) {
      expect(isTargetInFiringArc(0, bearing, 360)).toBe(true);
    }
  });

  it('fixed forward cones are narrow arcs around the heading', () => {
    expect(isTargetInFiringArc(0, 0, 0)).toBe(true); // dead ahead
    expect(isTargetInFiringArc(0, 1, 0)).toBe(false);
    expect(isTargetInFiringArc(0, 15, 30)).toBe(true); // ±15 boundary
    expect(isTargetInFiringArc(0, 16, 30)).toBe(false);
  });
});

describe('resolveAerialStaffWeaponAttack', () => {
  it('fixed weapons can only be fired at the Strafe Target', () => {
    // Fly 50ft at goblin-1 (Strafe 50 needed for the Buster Cannon).
    const flight = resolveAerialStaffMovement({
      state: staff(),
      newHeadingDeg: 0,
      intendedDistanceFt: 50,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 50,
    }).state;

    // Wrong target: rejected, and the rejection is not an attack — Strafe stays.
    const wrong = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BUSTER_CANNON, targetId: 'goblin-2', targetBearingDeg: 0,
    });
    expect(wrong.allowed).toBe(false);
    expect(wrong.rejection).toMatch(/Strafe Target/);
    expect(wrong.state.strafe).toBe(50);

    // The Strafe Target: allowed, and the attack resets Strafe to 0.
    const hit = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BUSTER_CANNON, targetId: 'goblin-1', targetBearingDeg: 0,
    });
    expect(hit.allowed).toBe(true);
    expect(hit.rejection).toBeNull();
    expect(hit.state.strafe).toBe(0);
  });

  it('gimbaled weapons fire within 180 degrees of the direction moved in last', () => {
    // Fly 10ft at goblin-1 (Blaze Rifle needs Strafe 10), heading 0.
    const flight = resolveAerialStaffMovement({
      state: staff(),
      newHeadingDeg: 0,
      intendedDistanceFt: 10,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 10,
    }).state;

    const inside = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BLAZE_RIFLE, targetId: 'goblin-1', targetBearingDeg: 45,
    });
    expect(inside.allowed).toBe(true);

    const outside = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BLAZE_RIFLE, targetId: 'goblin-1', targetBearingDeg: 135,
    });
    expect(outside.allowed).toBe(false);
    expect(outside.rejection).toMatch(/180°/);
  });

  it('gimbaled weapons need a direction moved in last', () => {
    const flight: LyrianAerialStaffFlightState = {
      ...staff(), strafe: 10, lastMovementHeadingDeg: null,
    };
    const result = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BLAZE_RIFLE, targetId: 'goblin-1', targetBearingDeg: 0,
    });
    expect(result.allowed).toBe(false);
    expect(result.rejection).toMatch(/moved in last|not moved yet/);
  });

  it('turret weapons have no arc restrictions', () => {
    const flight = resolveAerialStaffMovement({
      state: staff(),
      newHeadingDeg: 0,
      intendedDistanceFt: 10,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 5,
    }).state;
    const result = resolveAerialStaffWeaponAttack({
      state: flight, weapon: MAGIC_ROCKET_PODS, targetId: 'goblin-2', targetBearingDeg: 200,
    });
    expect(result.allowed).toBe(true);
  });

  it('requires Strafe to fire Aerial Staff weapons at all', () => {
    const result = resolveAerialStaffWeaponAttack({
      state: staff(), weapon: BUSTER_CANNON, targetId: 'goblin-1', targetBearingDeg: 0,
    });
    expect(result.allowed).toBe(false);
    expect(result.rejection).toMatch(/Strafe is required/);
  });

  it('requires the weapon Strafe X distance towards the target', () => {
    // Only 30ft moved towards goblin-1: under the Buster Cannon's Strafe 50.
    const flight = resolveAerialStaffMovement({
      state: staff(),
      newHeadingDeg: 0,
      intendedDistanceFt: 30,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 30,
    }).state;
    const result = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BUSTER_CANNON, targetId: 'goblin-1', targetBearingDeg: 0,
    });
    expect(result.allowed).toBe(false);
    expect(result.rejection).toMatch(/requires Strafe 50/);
  });

  it('validates the weapon and bearing', () => {
    const flight = staff();
    expect(() => resolveAerialStaffWeaponAttack({
      state: flight,
      weapon: { ...BUSTER_CANNON, arc: 'sidecar' as LyrianAerialStaffWeaponDef['arc'] },
      targetId: 'goblin-1',
      targetBearingDeg: 0,
    })).toThrow(/arc/);
    expect(() => resolveAerialStaffWeaponAttack({
      state: flight,
      weapon: { ...BLAZE_RIFLE, strafeRequiredFt: -1 },
      targetId: 'goblin-1',
      targetBearingDeg: 0,
    })).toThrow(/Strafe/);
    expect(() => resolveAerialStaffWeaponAttack({
      state: flight, weapon: BLAZE_RIFLE, targetId: 'goblin-1', targetBearingDeg: NaN,
    })).toThrow(/bearing/);
  });
});

// ---------------------------------------------------------------------------
// Integration: one full Aerial Staff combat sequence
// ---------------------------------------------------------------------------

describe('aerial staff combat sequence', () => {
  it('flies, strafes, fires, turns, absorbs shield damage and crashes', () => {
    // Falcon-model staff: Stock Model Engine (65ft/10ft turn) +
    // Sorthen Shield Projector (25 HP shield), 30 HP hull.
    const ship = createLyrianAirship({ id: 'falcon', name: 'Falcon Model', hp: 30, shields: 25 });
    let flight = staff();

    // Riding starts in Aerial Mode: only airship weapons / Aerial Mage actions.
    expect(isActionAllowedInAerialMode({
      id: 'buster', name: 'Sorthern Arc Buster Cannon', isAirshipWeapon: true,
    }).allowed).toBe(true);
    expect(isActionAllowedInAerialMode({ id: 'dash', name: 'Dash' }).allowed).toBe(false);

    // Fly 50ft at goblin-1: Strafe 50 for the Buster Cannon.
    let move = resolveAerialStaffMovement({
      state: flight,
      newHeadingDeg: 0,
      intendedDistanceFt: 50,
      strafeTargetId: 'goblin-1',
      distanceTowardsTargetFt: 50,
    });
    flight = move.state;
    expect(flight.strafe).toBe(50);

    // Fire the Fixed cannon at the Strafe Target.
    const attack = resolveAerialStaffWeaponAttack({
      state: flight, weapon: BUSTER_CANNON, targetId: 'goblin-1', targetBearingDeg: 0,
    });
    expect(attack.allowed).toBe(true);
    flight = attack.state;
    expect(flight.strafe).toBe(0);

    // Return fire: 25 shields absorb, 5 overflow to the 30 HP hull.
    let damage = applyLyrianAirshipDamage(ship, 30);
    expect(damage.state.shields).toBe(0);
    expect(damage.state.hp).toBe(25);
    expect(damage.crashed).toBe(false);

    // U-turn 200 degrees behind: the next movement is reduced to the 10ft turn.
    move = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 200, intendedDistanceFt: 65 });
    flight = move.state;
    expect(move.sharpTurnDetected).toBe(true);
    move = resolveAerialStaffMovement({ state: flight, newHeadingDeg: 200, intendedDistanceFt: 65 });
    expect(move.turnPenaltyApplied).toBe(true);
    expect(move.speedUsedFt).toBe(10);

    // Final blow: HP to 0 — "the airship can no longer fly and crashes".
    damage = applyLyrianAirshipDamage(damage.state, 25);
    expect(damage.state.hp).toBe(0);
    expect(damage.state.crashed).toBe(true);
  });
});