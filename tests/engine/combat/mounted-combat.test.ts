/**
 * Lyrian Chronicles v0.13.3 — Mounted Combat engine tests (P6.10).
 *
 * Canon: rulebook-0.13.3.md § "Mounted Combat" (L762-814), § "Jumping &
 * Falling" (L540-546), § "Skills" (Riding, L270):
 * - "When standing within 5ft of an unused mount, a character may spend 1 AP
 *   to mount it. You may also attempt to mount it faster by making a Riding
 *   check against DC20. On success, you get on top of your mount for 0 AP. On
 *   failure, you spend the 1 AP to get on it." (L790)
 * - "Similarly, you may dismount while mounted for 1 AP stepping off your
 *   mount at an empty spot within 5ft of your mount. ... Riding check against
 *   DC20. On success, you dismount for 0 AP. On failure, you lose 1 AP and
 *   dismount in the chosen spot." (L792)
 * - "When a character is mounted, both the character themselves as well as
 *   their mount are valid targets for attacks. ... If an ability that hits an
 *   area would hit both rider and mount, then both of them are affected by the
 *   ability as normal." (L796-798)
 * - "While a mount is being used and up to a day after that, it counts as a
 *   heroic unit for the purposes of determining what type of abilities can
 *   affect it if the rider is also a heroic unit." (L800)
 * - "When a mount's hp is reduced to 0 or lower, it is slain. The rider is
 *   forcefully dismounted and knocked prone in their square. If the rider was
 *   on top of a flying mount, then he begins to fall to the ground and takes
 *   falling damage as normal though they may also use any items or abilities
 *   that use RP to stop their fall as normal." (L804)
 * - "The current list of mounts is as follows: Dragonfly (Tiny creatures only)
 *   Boar (Small creatures) Horse (Medium creatures) Wolf (Medium creatures)
 *   Pegasus (Medium creatures) Wyvern (Medium creatures)" (L810)
 * - "Some types of mounts may require a character to have a certain amount of
 *   skill points invested into the Riding skill before they can be properly
 *   ridden. If a character does not meet this requirement, they must make a
 *   Riding check at the end of each turn against DC25 or be thrown off,
 *   falling prone in a random spot adjacent to the mount (or falling to the
 *   ground in case of a flying mount)." (L812)
 * - "Most types of mounts force you to move in a straight line. This means
 *   that you cannot change directions once you begin moving. Check each mount
 *   in the Items section to confirm which mounts have this drawback." (L778)
 * - "While mounted, your movement speed increases based on the type of mount
 *   you're using." (L776)
 * - Fall damage: "For every 10 feet fallen, a character takes 1d6 true damage.
 *   If they took 30ft or more of fall damage, they also fall prone." (L544)
 * - General rounding: "Unless stated otherwise, always round down." (L23)
 *
 * Catalog cross-check: config/lyrian-v0.13.3-runtime.json items (type
 * "Mount") — the rulebook says "Check each mount in the Items section" for the
 * straight-line drawback, so lineMovement/flying/ground speed/size/stat pins
 * are asserted against the committed catalog as well as the rulebook.
 */
import {
  LYRIAN_HEROIC_MOUNT_GRACE_DAYS,
  LYRIAN_MOUNT_AP_COST,
  LYRIAN_MOUNT_DC,
  LYRIAN_MOUNT_RANGE_FT,
  LYRIAN_MOUNTS,
  LYRIAN_FALL_DAMAGE_FT_PER_DIE,
  LYRIAN_FALL_DAMAGE_PRONE_FT,
  attemptDismount,
  attemptMount,
  computeLyrianFallDamage,
  evaluateHeroicMountStatus,
  getLyrianMountProfile,
  onMountDefeated,
  resolveAoEAgainstMounted,
  resolveMountedTargeting,
  resolveMountedTurnEnd,
  validateMountedMove,
  type LyrianAttemptDismountInput,
  type LyrianAttemptMountInput,
  type LyrianMountId,
  type LyrianRidingCheckInput,
} from '../../../src/engine/combat/mounted-combat';
import { findLyrianItem } from '../../../src/content/lyrian-catalog';

/** Rider Riding check state (P5.1 pass-through; the module fills skill+dc). */
const riding = (skillPoints = 0, fitness = 0, roll = 10): LyrianRidingCheckInput => ({
  skillPoints,
  subStats: { fitness },
  rollD20: () => roll,
});

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Canon pins — every value verified against rulebook-0.13.3.md § "Types of
 * mounts" (L808-812) AND the committed runtime catalog (items, type "Mount").
 */
const MOUNT_PINS = {
  'giant-dragonfly': {
    name: 'Giant Dragonfly',
    rulebookName: 'Dragonfly',
    size: 'small',
    riderSize: 'tiny',
    speedFt: 30,
    groundSpeedFt: 5,
    flying: true,
    lineMovement: 'none',
    stats: { hp: 18, focus: 3, power: 2, agility: 6, toughness: 1 },
    costClim: 1500,
    specialQualities: ['Tiny Flying Mount', 'Spectral Trample'],
  },
  boar: {
    name: 'Boar',
    rulebookName: 'Boar',
    size: 'medium',
    riderSize: 'small',
    speedFt: 30,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'always',
    stats: { hp: 45, focus: 2, power: 4, agility: 2, toughness: 4 },
    costClim: 1500,
    specialQualities: ['Boar Charge', 'Line Movement'],
  },
  horse: {
    name: 'Horse',
    rulebookName: 'Horse',
    size: 'large',
    riderSize: 'medium',
    speedFt: 50,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'always',
    stats: { hp: 30, focus: 3, power: 3, agility: 3, toughness: 3 },
    costClim: 2000,
    specialQualities: ['Line Movement'],
  },
  wolf: {
    name: 'Wolf',
    rulebookName: 'Wolf',
    size: 'large',
    riderSize: 'medium',
    speedFt: 25,
    groundSpeedFt: null,
    flying: false,
    lineMovement: 'none',
    stats: { hp: 25, focus: 4, power: 4, agility: 3, toughness: 3 },
    costClim: 3000,
    specialQualities: ['Topple Prey'],
  },
  pegasus: {
    name: 'Pegasus',
    rulebookName: 'Pegasus',
    size: 'large',
    riderSize: 'medium',
    speedFt: 60,
    groundSpeedFt: 20,
    flying: true,
    lineMovement: 'while-flying',
    stats: { hp: 45, focus: 4, power: 4, agility: 5, toughness: 4 },
    costClim: 5000,
    specialQualities: ['Flying Mount', 'In flight vulnerability'],
  },
  wyvern: {
    name: 'Wyvern',
    rulebookName: 'Wyvern',
    size: 'large',
    riderSize: 'medium',
    speedFt: 40,
    groundSpeedFt: 20,
    flying: true,
    lineMovement: 'while-flying',
    stats: { hp: 75, focus: 4, power: 6, agility: 3, toughness: 6 },
    costClim: 10000,
    specialQualities: ['Flying Mount', 'In flight vulnerability', 'Breath Weapon'],
  },
} as const;

const MOUNT_IDS = Object.keys(MOUNT_PINS) as LyrianMountId[];

describe('LYRIAN_MOUNTS canon table', () => {
  it('encodes exactly the six rulebook combat mounts (L810)', () => {
    expect(Object.keys(LYRIAN_MOUNTS).sort()).toEqual([...MOUNT_IDS].sort());
  });

  it('pins the rulebook "Types of mounts" list lines (L810)', () => {
    const phrase: Record<string, string> = {
      tiny: 'Tiny creatures only',
      small: 'Small creatures',
      medium: 'Medium creatures',
    };
    const lines = MOUNT_IDS.map((id) => {
      const profile = getLyrianMountProfile(id);
      return `${profile.rulebookName} (${phrase[profile.riderSize]})`;
    });
    expect(lines).toEqual([
      'Dragonfly (Tiny creatures only)',
      'Boar (Small creatures)',
      'Horse (Medium creatures)',
      'Wolf (Medium creatures)',
      'Pegasus (Medium creatures)',
      'Wyvern (Medium creatures)',
    ]);
  });

  it.each(MOUNT_IDS)('pins %s against the runtime catalog + rulebook', (id) => {
    const pin = MOUNT_PINS[id];
    const profile = getLyrianMountProfile(id);
    expect(profile.slug).toBe(id);
    expect(profile.name).toBe(pin.name);
    expect(profile.rulebookName).toBe(pin.rulebookName);
    expect(profile.size).toBe(pin.size);
    expect(profile.riderSize).toBe(pin.riderSize);
    expect(profile.speedFt).toBe(pin.speedFt);
    expect(profile.groundSpeedFt).toBe(pin.groundSpeedFt);
    expect(profile.flying).toBe(pin.flying);
    expect(profile.lineMovement).toBe(pin.lineMovement);
    expect(profile.stats).toEqual(pin.stats);
    expect(profile.costClim).toBe(pin.costClim);
    expect([...profile.specialQualities]).toEqual([...pin.specialQualities]);

    const item = findLyrianItem(id);
    expect(item).toBeDefined();
    expect(item!.type).toBe('Mount');
    expect(item!.name).toBe(pin.name);
    expect(item!.cost).toBe(pin.costClim);
    expect(item!.description).toContain(`HP: ${pin.stats.hp}`);
    expect(item!.description).toContain(`Focus: ${pin.stats.focus}`);
    expect(item!.description).toContain(`Power: ${pin.stats.power}`);
    expect(item!.description).toContain(`Agility: ${pin.stats.agility}`);
    expect(item!.description).toContain(`Toughness: ${pin.stats.toughness}`);
    expect(item!.description).toContain(`Speed: ${pin.speedFt}ft`);
    expect(item!.description).toContain(`Size: ${cap(pin.size)}`);
  });

  it('derives lineMovement from the item text (L778: "Check each mount in the Items section")', () => {
    expect(findLyrianItem('boar')!.description).toContain('Line Movement');
    expect(findLyrianItem('horse')!.description).toContain('Line Movement');
    expect(findLyrianItem('pegasus')!.description).toContain(
      'While flying you may only move in a straight line',
    );
    expect(findLyrianItem('wyvern')!.description).toContain(
      'While flying you may only move in a straight line',
    );
    // Pegasus/Wyvern: "While moving only on the ground ... this restriction
    // does not apply." Wolf and Giant Dragonfly carry no Line Movement text.
    expect(findLyrianItem('wolf')!.description).not.toContain('Line Movement');
    expect(findLyrianItem('giant-dragonfly')!.description).not.toContain('Line Movement');
  });

  it('derives flying + ground speeds from the item text', () => {
    for (const id of ['giant-dragonfly', 'pegasus', 'wyvern']) {
      expect(findLyrianItem(id)!.description).toContain('Your mount can fly');
    }
    for (const id of ['boar', 'horse', 'wolf']) {
      expect(findLyrianItem(id)!.description).not.toContain('can fly');
    }
    expect(findLyrianItem('pegasus')!.description).toContain('your speed is reduced to 20ft');
    expect(findLyrianItem('wyvern')!.description).toContain('your speed is reduced to 20ft');
    expect(findLyrianItem('giant-dragonfly')!.description).toContain('your speed is reduced to 5ft');
  });

  it('excludes the non-combat catalog Mount items (mule, cart)', () => {
    expect(() => getLyrianMountProfile('mule')).toThrow(/Unknown mount 'mule'/);
    expect(() => getLyrianMountProfile('cart')).toThrow(/Unknown mount 'cart'/);
    // Mule: "Can't be used as mount in combat"; Cart: pulled storage, not ridden.
    expect(findLyrianItem('mule')!.description).toContain("Can't be used as mount in combat");
    expect(findLyrianItem('cart')!.description).toContain('Must be pulled by a large creature');
  });

  it('throws on an unknown mount id', () => {
    expect(() => getLyrianMountProfile('centaur')).toThrow(/Unknown mount 'centaur'/);
    // Rulebook L814: unlisted creatures are GM discretion, not engine data.
  });
});

describe('canon constants', () => {
  it('pins the mounted-combat DCs and costs', () => {
    // "Riding check against DC20" (L790/L792); "DC25" end-of-turn (L812).
    expect(LYRIAN_MOUNT_DC).toEqual({ fastMountDismount: 20, endOfTurnControl: 25 });
    expect(LYRIAN_MOUNT_AP_COST).toBe(1); // "spend 1 AP to mount it" (L790)
    expect(LYRIAN_MOUNT_RANGE_FT).toBe(5); // "within 5ft" (L790/L792)
    expect(LYRIAN_FALL_DAMAGE_FT_PER_DIE).toBe(10); // "For every 10 feet fallen" (L544)
    expect(LYRIAN_FALL_DAMAGE_PRONE_FT).toBe(30); // "30ft or more" (L544)
    expect(LYRIAN_HEROIC_MOUNT_GRACE_DAYS).toBe(1); // "up to a day after that" (L800)
  });
});

describe('attemptMount', () => {
  const BASE: LyrianAttemptMountInput = {
    mountId: 'horse',
    riderSize: 'medium',
    distanceFt: 5,
    mountInUse: false,
  };

  it('mounts for 1 AP with no check (L790)', () => {
    expect(attemptMount(BASE)).toEqual({
      mounted: true,
      apCost: 1,
      reason: null,
      details: null,
      fastCheck: null,
    });
  });

  it('fast mount: DC20 Riding check success costs 0 AP (L790)', () => {
    // 10 (roll) + 5 (Fitness) + 5 (Riding points) = 20 >= DC20.
    const result = attemptMount({ ...BASE, attemptFast: true, ridingCheck: riding(5, 5, 10) });
    expect(result.mounted).toBe(true);
    expect(result.apCost).toBe(0);
    expect(result.reason).toBe(null);
    expect(result.fastCheck).not.toBeNull();
    expect(result.fastCheck!.dc).toBe(20);
    expect(result.fastCheck!.success).toBe(true);
    expect(result.fastCheck!.total).toBe(20);
  });

  it('fast mount: check failure still mounts but costs 1 AP (L790)', () => {
    const result = attemptMount({ ...BASE, attemptFast: true, ridingCheck: riding(0, 0, 1) });
    expect(result.mounted).toBe(true);
    expect(result.apCost).toBe(1);
    expect(result.fastCheck!.success).toBe(false);
    expect(result.fastCheck!.dc).toBe(20);
  });

  it('fast mount without rider Riding state throws', () => {
    expect(() => attemptMount({ ...BASE, attemptFast: true })).toThrow(/ridingCheck/);
  });

  it('rejects a rider farther than 5ft (L790)', () => {
    const result = attemptMount({ ...BASE, distanceFt: 10 });
    expect(result).toMatchObject({ mounted: false, apCost: 0, reason: 'too-far' });
  });

  it('rejects a mount that is already in use (L790 "unused mount")', () => {
    expect(attemptMount({ ...BASE, mountInUse: true })).toMatchObject({
      mounted: false,
      apCost: 0,
      reason: 'mount-in-use',
    });
  });

  it('validates rider size vs the mount rider cap BEFORE anything else (L810)', () => {
    // "Dragonfly (Tiny creatures only) ... a pixie is much too small to ride
    // a horse." (L810-812) — exact size per mount.
    expect(attemptMount({ ...BASE, riderSize: 'small' })).toMatchObject({
      mounted: false,
      reason: 'rider-size-mismatch',
    });
    expect(attemptMount({ ...BASE, riderSize: 'large' })).toMatchObject({
      mounted: false,
      reason: 'rider-size-mismatch',
    });
    // Size check outranks the distance check.
    expect(
      attemptMount({ ...BASE, riderSize: 'tiny', distanceFt: 50 }).reason,
    ).toBe('rider-size-mismatch');
    // Legal pairings.
    expect(attemptMount({ ...BASE, riderSize: 'medium' }).mounted).toBe(true);
    expect(attemptMount({ ...BASE, mountId: 'boar', riderSize: 'small' }).mounted).toBe(true);
    expect(
      attemptMount({ ...BASE, mountId: 'giant-dragonfly', riderSize: 'tiny' }).mounted,
    ).toBe(true);
    // Pixie on a horse: too small.
    expect(attemptMount({ ...BASE, riderSize: 'tiny' }).mounted).toBe(false);
  });

  it('throws on an unknown mount id', () => {
    expect(() => attemptMount({ ...BASE, mountId: 'griffin' })).toThrow(/Unknown mount/);
  });
});

describe('attemptDismount', () => {
  const BASE: LyrianAttemptDismountInput = { mounted: true, destinationFt: 5 };

  it('dismounts for 1 AP with no check (L792)', () => {
    expect(attemptDismount(BASE)).toEqual({
      dismounted: true,
      apCost: 1,
      reason: null,
      details: null,
      fastCheck: null,
    });
  });

  it('fast dismount: DC20 success costs 0 AP (L792)', () => {
    const result = attemptDismount({ ...BASE, attemptFast: true, ridingCheck: riding(5, 5, 10) });
    expect(result.dismounted).toBe(true);
    expect(result.apCost).toBe(0);
    expect(result.fastCheck!.success).toBe(true);
    expect(result.fastCheck!.dc).toBe(20);
  });

  it('fast dismount: check failure loses 1 AP but still dismounts (L792)', () => {
    const result = attemptDismount({ ...BASE, attemptFast: true, ridingCheck: riding(0, 0, 1) });
    expect(result.dismounted).toBe(true);
    expect(result.apCost).toBe(1);
    expect(result.fastCheck!.success).toBe(false);
  });

  it('rejects a dismounted rider / far or occupied destination (L792)', () => {
    expect(attemptDismount({ ...BASE, mounted: false })).toMatchObject({
      dismounted: false,
      apCost: 0,
      reason: 'not-mounted',
    });
    expect(attemptDismount({ ...BASE, destinationFt: 10 })).toMatchObject({
      dismounted: false,
      reason: 'destination-too-far',
    });
    expect(attemptDismount({ ...BASE, destinationOccupied: true })).toMatchObject({
      dismounted: false,
      reason: 'destination-occupied',
    });
  });

  it('fast dismount without rider Riding state throws', () => {
    expect(() => attemptDismount({ ...BASE, attemptFast: true })).toThrow(/ridingCheck/);
  });
});

describe('resolveMountedTurnEnd', () => {
  it('skips the check when the rider meets the mount requirement (L812)', () => {
    // v0.13.3 mount data defines no requirement ("may require" — GM discretion).
    const result = resolveMountedTurnEnd({ mountId: 'horse', ridingCheck: riding(0) });
    expect(result).toEqual({
      checkRequired: false,
      requiredRidingSkillPoints: 0,
      investedRidingSkillPoints: 0,
      check: null,
      thrownOff: false,
      prone: false,
      landing: null,
      fall: null,
    });
  });

  it('requires the DC25 check when Riding points fall short (L812)', () => {
    const base = { mountId: 'wyvern', requiredRidingSkillPoints: 5, ridingCheck: riding(3, 5, 16) };
    const failed = resolveMountedTurnEnd({ ...base, flying: false });
    expect(failed.checkRequired).toBe(true);
    expect(failed.requiredRidingSkillPoints).toBe(5);
    expect(failed.investedRidingSkillPoints).toBe(3);
    // 16 + 5 + 3 = 24 < 25 → thrown off, prone, adjacent random spot.
    expect(failed.check!.dc).toBe(25);
    expect(failed.check!.total).toBe(24);
    expect(failed.thrownOff).toBe(true);
    expect(failed.prone).toBe(true);
    expect(failed.landing).toBe('random-adjacent-spot');
    expect(failed.fall).toBeNull();
  });

  it('stays mounted when the DC25 check succeeds', () => {
    // 17 + 5 + 3 = 25 >= 25 ("meets or exceeds" — skill-check).
    const result = resolveMountedTurnEnd({
      mountId: 'wyvern',
      requiredRidingSkillPoints: 5,
      ridingCheck: riding(3, 5, 17),
    });
    expect(result.checkRequired).toBe(true);
    expect(result.check!.success).toBe(true);
    expect(result.thrownOff).toBe(false);
    expect(result.landing).toBeNull();
  });

  it('thrown off a flying mount falls to the ground and takes fall damage (L812)', () => {
    const result = resolveMountedTurnEnd({
      mountId: 'pegasus',
      requiredRidingSkillPoints: 5,
      ridingCheck: riding(3, 5, 10), // 18 < 25 → thrown
      flying: true,
      altitudeFt: 40,
      rollDie: () => 4,
    });
    expect(result.thrownOff).toBe(true);
    expect(result.landing).toBe('falls-to-ground');
    expect(result.fall).not.toBeNull();
    expect(result.fall!.fallFt).toBe(40);
    expect(result.fall!.diceCount).toBe(4);
    expect(result.fall!.rolls).toEqual([4, 4, 4, 4]);
    expect(result.fall!.total).toBe(16);
    expect(result.fall!.prone).toBe(true);
  });

  it('flying throw without altitude throws', () => {
    expect(() =>
      resolveMountedTurnEnd({
        mountId: 'pegasus',
        requiredRidingSkillPoints: 5,
        ridingCheck: riding(0),
        flying: true,
      }),
    ).toThrow(/altitudeFt/);
  });

  it('rides the check through resolveSkillCheck on the Riding skill (L270)', () => {
    const result = resolveMountedTurnEnd({
      mountId: 'horse',
      requiredRidingSkillPoints: 3,
      ridingCheck: riding(2, 4, 19), // 2 < 3 → check; 19 + 4 + 2 = 25 >= 25
    });
    expect(result.check!.dc).toBe(25);
    expect(result.check!.roll).toBe(19);
    expect(result.check!.subStatBonus).toBe(4); // Riding is Fitness-affiliated
    expect(result.check!.skillPoints).toBe(2);
    expect(result.check!.total).toBe(25);
    expect(result.thrownOff).toBe(false);
  });
});

describe('validateMountedMove', () => {
  it('enforces the straight line on Line Movement mounts (L778)', () => {
    const straight = validateMountedMove({
      mountId: 'horse',
      distanceFt: 50,
      lastHeadingDeg: 90,
      nextHeadingDeg: 90,
    });
    expect(straight).toMatchObject({
      valid: true,
      reason: null,
      effectiveSpeedFt: 50,
      straightLineForced: true,
      movedAtLeast20ft: true,
    });
    // "you cannot change directions once you begin moving" — ANY heading change.
    const turned = validateMountedMove({
      mountId: 'horse',
      distanceFt: 50,
      lastHeadingDeg: 90,
      nextHeadingDeg: 135,
    });
    expect(turned.valid).toBe(false);
    expect(turned.reason).toBe('line-movement-direction-change');
    // 180 degrees is still a direction change for mounts (not the airship rule).
    expect(
      validateMountedMove({
        mountId: 'horse',
        distanceFt: 50,
        lastHeadingDeg: 90,
        nextHeadingDeg: 270,
      }).reason,
    ).toBe('line-movement-direction-change');
  });

  it('lifts the straight line on the ground for fly-only Line Movement mounts', () => {
    // Pegasus: "While moving only on the ground ... this restriction does not
    // apply." (item text) — ground movement is unrestricted, speed 20ft.
    const ground = validateMountedMove({
      mountId: 'pegasus',
      distanceFt: 20,
      flying: false,
      lastHeadingDeg: 0,
      nextHeadingDeg: 180,
    });
    expect(ground).toMatchObject({
      valid: true,
      reason: null,
      effectiveSpeedFt: 20,
      straightLineForced: false,
    });
    // In the air the restriction applies.
    const air = validateMountedMove({
      mountId: 'pegasus',
      distanceFt: 60,
      flying: true,
      lastHeadingDeg: 0,
      nextHeadingDeg: 180,
    });
    expect(air.valid).toBe(false);
    expect(air.reason).toBe('line-movement-direction-change');
    expect(air.straightLineForced).toBe(true);
  });

  it('leaves non-Line-Movement mounts free to turn (wolf, giant dragonfly)', () => {
    const result = validateMountedMove({
      mountId: 'wolf',
      distanceFt: 25,
      lastHeadingDeg: 0,
      nextHeadingDeg: 180,
    });
    expect(result).toMatchObject({ valid: true, reason: null, effectiveSpeedFt: 25, straightLineForced: false });
  });

  it('caps movement at the mount speed for the current mode (L776)', () => {
    expect(
      validateMountedMove({ mountId: 'horse', distanceFt: 55 }).reason,
    ).toBe('exceeds-mount-speed');
    // Pegasus on the ground moves 20ft, not 60ft.
    expect(
      validateMountedMove({ mountId: 'pegasus', distanceFt: 25, flying: false }).reason,
    ).toBe('exceeds-mount-speed');
    expect(
      validateMountedMove({ mountId: 'pegasus', distanceFt: 60, flying: true }).valid,
    ).toBe(true);
    // Giant dragonfly on the ground: 5ft.
    expect(
      validateMountedMove({ mountId: 'giant-dragonfly', distanceFt: 5, flying: false }).valid,
    ).toBe(true);
    expect(
      validateMountedMove({ mountId: 'giant-dragonfly', distanceFt: 6, flying: false }).reason,
    ).toBe('exceeds-mount-speed');
  });

  it('rejects flying on a non-flying mount', () => {
    expect(
      validateMountedMove({ mountId: 'boar', distanceFt: 10, flying: true }).reason,
    ).toBe('mount-cannot-fly');
  });

  it('reports the 20ft charge gate (Trample / Charger Weapon / Brace)', () => {
    const short = validateMountedMove({ mountId: 'horse', distanceFt: 19 });
    expect(short.valid).toBe(true);
    expect(short.movedAtLeast20ft).toBe(false);
    const long = validateMountedMove({ mountId: 'horse', distanceFt: 20 });
    expect(long.movedAtLeast20ft).toBe(true);
  });

  it('skips the direction check when no headings are declared', () => {
    expect(
      validateMountedMove({ mountId: 'horse', distanceFt: 30 }).valid,
    ).toBe(true);
  });
});

describe('resolveMountedTargeting', () => {
  const BASE = { riderId: 'rider-1', mountId: 'mount-1' };

  it('resolves rider and mount selections as normal targets (L796)', () => {
    expect(resolveMountedTargeting({ ...BASE, selection: 'rider' })).toEqual({
      targetId: 'rider-1',
      targetType: 'rider',
      targetable: true,
      reason: null,
    });
    expect(resolveMountedTargeting({ ...BASE, selection: 'mount' })).toEqual({
      targetId: 'mount-1',
      targetType: 'mount',
      targetable: true,
      reason: null,
    });
  });

  it('applies Rider & Mount As One to the mount selection', () => {
    // "While you are mounted and not flying you and your mount are considered
    // the same entity ... your mount cannot be targeted by anything (including
    // allied effects) unless the effect specifically says it does."
    const blocked = resolveMountedTargeting({
      ...BASE,
      selection: 'mount',
      riderMountAsOne: true,
    });
    expect(blocked.targetable).toBe(false);
    expect(blocked.reason).toBe('rider-mount-as-one');
    expect(blocked.targetId).toBe('mount-1');
    // The exception: an effect that specifically says it targets mounts.
    expect(
      resolveMountedTargeting({
        ...BASE,
        selection: 'mount',
        riderMountAsOne: true,
        effectTargetsMounts: true,
      }).targetable,
    ).toBe(true);
    // The ability applies "while you are mounted and not flying".
    expect(
      resolveMountedTargeting({
        ...BASE,
        selection: 'mount',
        riderMountAsOne: true,
        flying: true,
      }).targetable,
    ).toBe(true);
    // The rider stays targetable.
    expect(
      resolveMountedTargeting({ ...BASE, selection: 'rider', riderMountAsOne: true }).targetable,
    ).toBe(true);
  });
});

describe('resolveAoEAgainstMounted', () => {
  it('hits BOTH rider and mount when the area covers the unit (L798)', () => {
    expect(
      resolveAoEAgainstMounted({
        riderId: 'rider-1',
        mountId: 'mount-1',
        areaHitsUnitSpace: true,
      }),
    ).toEqual({ affectedIds: ['rider-1', 'mount-1'], bothAffected: true });
  });

  it('affects nobody when the area misses the unit', () => {
    expect(
      resolveAoEAgainstMounted({
        riderId: 'rider-1',
        mountId: 'mount-1',
        areaHitsUnitSpace: false,
      }),
    ).toEqual({ affectedIds: [], bothAffected: false });
  });
});

describe('onMountDefeated', () => {
  it('leaves an alive mount alone', () => {
    expect(
      onMountDefeated({ mountId: 'horse', mountHp: 30, riderMounted: true }),
    ).toEqual({
      slain: false,
      dismounted: false,
      knockedProne: false,
      fall: null,
      rpFallStopAvailable: false,
      details: null,
    });
  });

  it('slains at 0 or lower, force-dismounts and knocks the rider prone (L804)', () => {
    const zero = onMountDefeated({ mountId: 'horse', mountHp: 0, riderMounted: true });
    expect(zero).toMatchObject({
      slain: true,
      dismounted: true,
      knockedProne: true,
      fall: null,
      rpFallStopAvailable: false,
    });
    const negative = onMountDefeated({ mountId: 'horse', mountHp: -5, riderMounted: true });
    expect(negative.slain).toBe(true);
    // An unmounted rider is not dismounted.
    expect(
      onMountDefeated({ mountId: 'horse', mountHp: 0, riderMounted: false }).dismounted,
    ).toBe(false);
  });

  it('a dead flying mount drops the rider: fall damage + RP fall stop (L804)', () => {
    const result = onMountDefeated({
      mountId: 'pegasus',
      mountHp: 0,
      riderMounted: true,
      altitudeFt: 40,
      rollDie: () => 4,
    });
    expect(result.slain).toBe(true);
    expect(result.dismounted).toBe(true);
    expect(result.knockedProne).toBe(true);
    expect(result.rpFallStopAvailable).toBe(true);
    expect(result.fall).toEqual({
      fallFt: 40,
      diceCount: 4,
      diceSides: 6,
      damageType: 'true',
      formula: '4d6',
      prone: true,
      rolls: [4, 4, 4, 4],
      total: 16,
    });
  });

  it('falls without the prone bonus below 30ft', () => {
    const result = onMountDefeated({
      mountId: 'wyvern',
      mountHp: -1,
      riderMounted: true,
      altitudeFt: 20,
      rollDie: () => 1,
    });
    expect(result.fall!.diceCount).toBe(2);
    expect(result.fall!.rolls).toEqual([1, 1]);
    expect(result.fall!.prone).toBe(false);
  });

  it('a flying mount defeat without altitude throws', () => {
    expect(() =>
      onMountDefeated({ mountId: 'pegasus', mountHp: 0, riderMounted: true }),
    ).toThrow(/altitudeFt/);
  });
});

describe('evaluateHeroicMountStatus', () => {
  it('counts a used mount as heroic while the rider is heroic (L800)', () => {
    expect(evaluateHeroicMountStatus({ riderIsHeroic: true, mountInUse: true })).toEqual({
      countsAsHeroic: true,
      unitTier: 'heroic',
      reason: 'in-use',
    });
  });

  it('keeps the heroic count for up to a day after use (L800)', () => {
    const within = evaluateHeroicMountStatus({
      riderIsHeroic: true,
      mountInUse: false,
      daysSinceLastRide: 1,
    });
    expect(within).toMatchObject({ countsAsHeroic: true, unitTier: 'heroic', reason: 'within-grace-day' });
    const expired = evaluateHeroicMountStatus({
      riderIsHeroic: true,
      mountInUse: false,
      daysSinceLastRide: 2,
    });
    expect(expired).toEqual({ countsAsHeroic: false, unitTier: null, reason: 'grace-expired' });
  });

  it('requires the rider to be heroic too (L800)', () => {
    expect(
      evaluateHeroicMountStatus({ riderIsHeroic: false, mountInUse: true }),
    ).toEqual({ countsAsHeroic: false, unitTier: null, reason: 'rider-not-heroic' });
  });
});

describe('computeLyrianFallDamage', () => {
  it('rolls 1d6 true damage per 10ft, prone at 30ft+ (L544)', () => {
    const cases: Array<{ fallFt: number; diceCount: number; prone: boolean }> = [
      { fallFt: 5, diceCount: 0, prone: false },
      { fallFt: 10, diceCount: 1, prone: false },
      { fallFt: 25, diceCount: 2, prone: false },
      { fallFt: 29, diceCount: 2, prone: false },
      { fallFt: 30, diceCount: 3, prone: true },
      { fallFt: 45, diceCount: 4, prone: true },
      { fallFt: 0, diceCount: 0, prone: false },
      { fallFt: -10, diceCount: 0, prone: false },
    ];
    for (const c of cases) {
      const result = computeLyrianFallDamage({ fallFt: c.fallFt, rollDie: () => 3 });
      expect(result, `fallFt ${c.fallFt}`).toMatchObject({
        fallFt: Math.max(0, c.fallFt),
        diceCount: c.diceCount,
        diceSides: 6,
        damageType: 'true',
        formula: `${c.diceCount}d6`,
        prone: c.prone,
        total: c.diceCount * 3,
      });
      expect(result.rolls).toHaveLength(c.diceCount);
    }
  });

  it('is deterministic per seed and rolls within 1-6', () => {
    const a = computeLyrianFallDamage({ fallFt: 30, seed: 'mounted-combat' });
    const b = computeLyrianFallDamage({ fallFt: 30, seed: 'mounted-combat' });
    expect(a.rolls).toEqual(b.rolls);
    for (const roll of a.rolls) {
      expect(roll).toBeGreaterThanOrEqual(1);
      expect(roll).toBeLessThanOrEqual(6);
    }
  });

  it('lets rollDie override the seed (P6.5 injection pattern)', () => {
    const result = computeLyrianFallDamage({ fallFt: 10, seed: 'ignored', rollDie: () => 6 });
    expect(result.rolls).toEqual([6]);
    expect(result.total).toBe(6);
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — fall damage rides the injected [0,1)
// roller through the pure resolver, turn-end throw-off, and mount-defeat paths.
// Precedence: rollDie > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('fall damage replays deterministically from the same raw roller seed', () => {
    const run = () => computeLyrianFallDamage({ fallFt: 30, random: seedrandom('fall-rng') });
    expect(run().rolls).toEqual(run().rolls);
    expect(run().total).toBe(run().total);
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 6) + 1 = 4 -> 3d6 = 12.
    expect(computeLyrianFallDamage({ fallFt: 30, random: () => 0.5 }).rolls).toEqual([4, 4, 4]);
    expect(computeLyrianFallDamage({ fallFt: 10, random: () => 0.5, seed: 'ignored' }).rolls).toEqual([4]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rollDie outranks the injected roller', () => {
    expect(computeLyrianFallDamage({ fallFt: 10, rollDie: () => 6, random: () => 0.5 }).rolls).toEqual([6]);
  });

  it('a thrown flying rider and a slain mount both fall on the injected roller', () => {
    const spy = vi.spyOn(Math, 'random');
    const turnEnd = resolveMountedTurnEnd({
      mountId: 'wyvern',
      requiredRidingSkillPoints: 5,
      ridingCheck: riding(3, 5, 16),
      flying: true,
      altitudeFt: 30,
      random: () => 0.5,
    });
    expect(turnEnd.thrownOff).toBe(true);
    expect(turnEnd.fall!.rolls).toEqual([4, 4, 4]);
    const defeat = onMountDefeated({ mountId: 'wyvern', mountHp: 0, riderMounted: true, altitudeFt: 30, random: () => 0.5 });
    expect(defeat.fall!.rolls).toEqual([4, 4, 4]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
