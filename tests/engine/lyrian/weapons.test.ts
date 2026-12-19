/**
 * Lyrian Chronicles v0.13.3 — weapon groups, handedness, dual-wield &
 * proficiency tests (P8.4).
 *
 * Canon: rulebook-0.13.3.md —
 * - "Actions in combat": "Light Attack: 1 AP ... Deals 2d4 + Power Damage." /
 *   "Heavy Attack: 2 AP ... Deals 4d6 + (2 x Power) damage. Deals 5d6 +
 *   (2 x Power) if using a Two-Handed melee weapon and making a melee
 *   attack." / "Precise Attack: 2 AP ... Deals 2d4 + Power Damage. Your
 *   focus is doubled for the accuracy check. This attack has Pinpoint ...".
 * - "One-Handed Weapons": "Once on your turn when making a basic light
 *   attack with a One-Handed weapon, you may immediately make another light
 *   attack with the second weapon for 0 AP."
 * - "Two-Handed Weapons": "Whenever you make a melee heavy attack with a
 *   Two-Handed melee weapon, you deal 5d6 damage instead of 4d6."
 * - "Unarmed attacks": "considered One-Handed weapons, but cannot be used to
 *   make dual wield attacks"; "only deal 1 point of damage. If you are
 *   proficient in unarmed attacks, they deal damage as a normal One-Handed
 *   weapon instead"; "you may choose to deal non-lethal damage instead".
 * - "Improvised Weapons": "deal 2d6+Power damage instead of 4d6+Power x 2 on
 *   a Heavy attack or deal 2d4 (no power bonus) damage instead of 2d4+Power
 *   on a Light attack."
 * - "Proficiency": "Using a weapon in which you aren't proficient negates
 *   any weapon group bonuses and you treat the weapon as an improvised
 *   weapon."
 * - "Ranged Weapons": "effective range of 60ft for One-Handed weapons or
 *   120ft for Two-Handed weapons" + per-group overrides (Set of Missiles
 *   30ft, Bow 240ft, Shotgun 15/30ft, Sniper Rifle 720ft).
 * - "Weapon Groups": all 31 groups across the 5 rulebook categories, each
 *   passive verified group-by-group against the rulebook text.
 */
import {
  DUAL_WIELD_OFFHAND_AP_COST,
  LYRIAN_RANGED_DEFAULT_RANGE_FT,
  LYRIAN_WEAPON_GROUP_CATEGORIES,
  LYRIAN_WEAPON_GROUP_IDS,
  LYRIAN_WEAPON_GROUPS,
  getWeaponGroupProfile,
  resolveWeaponAttackProfile,
  type LyrianAttackType,
  type LyrianWeaponGroupId,
  type LyrianWeaponGroupCategory,
} from '../../../src/engine/lyrian/weapons';

// ---------------------------------------------------------------------------
// Canon expectations — one entry per rulebook weapon group
// ---------------------------------------------------------------------------

interface GroupExpectation {
  name: string;
  category: LyrianWeaponGroupCategory;
  handedness: 'one_handed' | 'two_handed' | 'one_or_two_handed' | 'special';
  isRanged: boolean;
  /** Rulebook passive name; null where the rulebook gives no named passive. */
  passiveName: string | null;
  /** Distinctive rulebook phrase the passive description must carry. */
  phrase: string;
  /** Rulebook "Example:" list, when given. */
  examples?: string[];
}

const GROUP_EXPECTATIONS: Record<LyrianWeaponGroupId, GroupExpectation> = {
  // Melee Weapons
  small: {
    name: 'Small Weapons', category: 'melee', handedness: 'one_handed', isRanged: false,
    passiveName: 'Hidden Weapon', phrase: 'Trick Attack keyword',
    examples: ['Dagger', 'Kukri'],
  },
  polearm: {
    name: 'Polearms', category: 'melee', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: 'Polearm', phrase: 'threatened range becomes 5-10ft',
    examples: ['Spear', 'Trident'],
  },
  light_sword: {
    name: 'Light Swords', category: 'melee', handedness: 'one_handed', isRanged: false,
    passiveName: 'Nimble', phrase: 'you may move 5ft',
    examples: ['Shortsword', 'Wakizashi', 'Scimitar'],
  },
  longsword: {
    name: 'Longsword', category: 'melee', handedness: 'special', isRanged: false,
    passiveName: 'Versatile', phrase: '+4 Block',
    examples: ['Longsword', 'Bastard sword'],
  },
  dueling: {
    name: 'Dueling Weapons', category: 'melee', handedness: 'one_handed', isRanged: false,
    passiveName: 'Dueling', phrase: 'costs 0 RP',
    examples: ['Rapier'],
  },
  axe: {
    name: 'Axes', category: 'melee', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: 'Wild Swing', phrase: 'minimum of 1',
    examples: ['Battleaxe', 'Handaxe', 'Greataxe'],
  },
  bludgeoning: {
    name: 'Bludgeoning Weapons', category: 'melee', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: 'Hollow Blow', phrase: '4 on a Heavy attack',
    examples: ['Morningstar', 'Kanabo', 'Maul'],
  },
  katana: {
    name: 'Katana', category: 'melee', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: 'Keen', phrase: 'critical hit on 19 or 20',
    examples: ['Katana'],
  },
  heavy_blade: {
    name: 'Heavy Blades', category: 'melee', handedness: 'two_handed', isRanged: false,
    passiveName: 'Overpower', phrase: 'additional 1d12 damage',
  },
  twinblade: {
    name: 'Twinblade', category: 'melee', handedness: 'two_handed', isRanged: false,
    passiveName: 'Twin Strike', phrase: 'dual wield attacks as if you were wielding two weapons',
  },
  // Ranged Weapons
  thrown: {
    name: 'Thrown', category: 'ranged', handedness: 'one_or_two_handed', isRanged: true,
    passiveName: null, phrase: 'returns to your hand',
    examples: ['Javelin'],
  },
  set_of_missiles: {
    name: 'Set of Missiles', category: 'ranged', handedness: 'one_handed', isRanged: true,
    passiveName: null, phrase: 'Has only 30ft range',
  },
  bow: {
    name: 'Bow', category: 'ranged', handedness: 'two_handed', isRanged: true,
    passiveName: 'High Ground', phrase: '240ft effective range',
  },
  crossbow: {
    name: 'Crossbow', category: 'ranged', handedness: 'one_or_two_handed', isRanged: true,
    passiveName: 'Armor Pierce', phrase: 'or 2 (Two-Handed) lower if within 30ft',
  },
  musket: {
    name: 'Musket', category: 'ranged', handedness: 'two_handed', isRanged: true,
    passiveName: 'Armor Pierce', phrase: 'Guard as if it was 1 lower',
  },
  sling: {
    name: 'Sling', category: 'ranged', handedness: 'one_handed', isRanged: true,
    passiveName: 'Giant Killer', phrase: '9 extra damage',
  },
  // Specialized Weapons
  pistol: {
    name: 'Pistol', category: 'specialized', handedness: 'one_handed', isRanged: true,
    passiveName: 'Two-Handed Grip', phrase: '+2 (Precise attack)',
  },
  shotgun: {
    name: 'Shotgun', category: 'specialized', handedness: 'one_or_two_handed', isRanged: true,
    passiveName: 'Point Blank', phrase: '15ft (One-Handed) or 30ft (Two-Handed) effective range',
  },
  sniper_rifle: {
    name: 'Sniper Rifle', category: 'specialized', handedness: 'two_handed', isRanged: true,
    passiveName: 'Snipe', phrase: '720ft effective range',
  },
  saboteur_thread_daggers: {
    name: 'Saboteur Thread Daggers', category: 'specialized', handedness: 'one_handed', isRanged: false,
    passiveName: 'Wired Weapon', phrase: 'recall the weapon after throwing it for 0 AP',
  },
  lance: {
    name: 'Lance', category: 'specialized', handedness: 'one_handed', isRanged: false,
    passiveName: 'Charger Weapon', phrase: 'Counts as a polearm weapon',
  },
  whip: {
    name: 'Whip', category: 'specialized', handedness: 'one_handed', isRanged: false,
    passiveName: 'Whip Crack', phrase: 'exactly 10ft range gain +1 damage',
  },
  gauntlets: {
    name: 'Gauntlets', category: 'specialized', handedness: 'one_handed', isRanged: false,
    passiveName: 'Unarmed Combat', phrase: 'never proficient in this weapon',
  },
  // Channeling Weapons
  wand: {
    name: 'Wand', category: 'channeling', handedness: 'one_or_two_handed', isRanged: true,
    passiveName: 'Magic Blast', phrase: 'alter the damage type',
  },
  magic_staff: {
    name: 'Magic Staff', category: 'channeling', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: null, phrase: 'push the target back 5ft',
  },
  // Artisan Weapons
  scythe: {
    name: 'Scythe', category: 'artisan', handedness: 'two_handed', isRanged: false,
    passiveName: 'Sweeping Arc', phrase: 'Light attack against a different enemy',
  },
  giant_scissors: {
    name: 'Giant Scissors', category: 'artisan', handedness: 'two_handed', isRanged: false,
    passiveName: 'Shearing', phrase: '+1 damage to unarmored targets',
  },
  pickaxe: {
    name: 'Pickaxe', category: 'artisan', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: null, phrase: 'Treated as an axe',
  },
  hori: {
    name: 'Hori', category: 'artisan', handedness: 'one_handed', isRanged: false,
    passiveName: null, phrase: 'Treated as a small weapon',
  },
  sickle: {
    name: 'Sickle', category: 'artisan', handedness: 'one_handed', isRanged: false,
    passiveName: null, phrase: 'Treated as an axe',
  },
  smiths_hammer: {
    name: "Smith's Hammer", category: 'artisan', handedness: 'one_or_two_handed', isRanged: false,
    passiveName: null, phrase: 'Treated as a bludgeoning weapon',
  },
};

/** Rulebook section membership (task spec + "Weapon Groups" headings). */
const CATEGORY_MEMBERS: Record<LyrianWeaponGroupCategory, LyrianWeaponGroupId[]> = {
  melee: [
    'small', 'polearm', 'light_sword', 'longsword', 'dueling',
    'axe', 'bludgeoning', 'katana', 'heavy_blade', 'twinblade',
  ],
  ranged: ['thrown', 'set_of_missiles', 'bow', 'crossbow', 'musket', 'sling'],
  specialized: [
    'pistol', 'shotgun', 'sniper_rifle', 'saboteur_thread_daggers',
    'lance', 'whip', 'gauntlets',
  ],
  channeling: ['wand', 'magic_staff'],
  artisan: ['scythe', 'giant_scissors', 'pickaxe', 'hori', 'sickle', 'smiths_hammer'],
};

function resolve(
  group: LyrianWeaponGroupId | 'unarmed' | 'improvised',
  attackType: LyrianAttackType,
  options: {
    isProficient?: boolean;
    isTwoHanded?: boolean;
    dualWieldUsedThisTurn?: boolean;
  } = {},
) {
  return resolveWeaponAttackProfile({
    weapon: { group, isTwoHanded: options.isTwoHanded },
    isProficient: options.isProficient ?? true,
    attackType,
    dualWieldUsedThisTurn: options.dualWieldUsedThisTurn ?? false,
  });
}

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

describe('canon constants (rulebook-0.13.3.md)', () => {
  it('dual-wield offhand light attack costs 0 AP', () => {
    expect(DUAL_WIELD_OFFHAND_AP_COST).toBe(0);
  });

  it('ranged default ranges are 60ft (1H) / 120ft (2H)', () => {
    expect(LYRIAN_RANGED_DEFAULT_RANGE_FT).toEqual({ oneHanded: 60, twoHanded: 120 });
  });

  it('attack action AP costs are Light 1 / Heavy 2 / Precise 2', () => {
    expect(resolve('light_sword', 'light').apCost).toBe(1);
    expect(resolve('light_sword', 'heavy').apCost).toBe(2);
    expect(resolve('light_sword', 'precise').apCost).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Weapon group table
// ---------------------------------------------------------------------------

describe('LYRIAN_WEAPON_GROUPS (rulebook "Weapon Groups")', () => {
  it('contains exactly the 31 rulebook groups', () => {
    expect(LYRIAN_WEAPON_GROUP_IDS).toHaveLength(31);
    expect(Object.keys(LYRIAN_WEAPON_GROUPS)).toEqual(LYRIAN_WEAPON_GROUP_IDS);
  });

  for (const category of LYRIAN_WEAPON_GROUP_CATEGORIES) {
    it(`${category}: membership matches the rulebook section`, () => {
      const actual = LYRIAN_WEAPON_GROUP_IDS
        .filter((id) => LYRIAN_WEAPON_GROUPS[id].category === category)
        .sort();
      expect([...CATEGORY_MEMBERS[category]].sort()).toEqual(actual);
    });
  }

  for (const [id, expectation] of Object.entries(GROUP_EXPECTATIONS)) {
    it(`${id}: name, category, handedness and ranged flag match the rulebook`, () => {
      const profile = getWeaponGroupProfile(id as LyrianWeaponGroupId);
      expect(profile.name).toBe(expectation.name);
      expect(profile.category).toBe(expectation.category);
      expect(profile.handedness).toBe(expectation.handedness);
      expect(profile.isRanged).toBe(expectation.isRanged);
    });

    it(`${id}: passive metadata matches the rulebook`, () => {
      const profile = getWeaponGroupProfile(id as LyrianWeaponGroupId);
      expect(profile.passive.name).toBe(expectation.passiveName);
      expect(profile.passive.description).toContain(expectation.phrase);
      if (expectation.examples) {
        expect(profile.passive.examples).toEqual(expectation.examples);
      } else {
        expect(profile.passive.examples).toBeUndefined();
      }
    });
  }

  it('getWeaponGroupProfile rejects an unknown group', () => {
    expect(() => getWeaponGroupProfile('greatsword' as LyrianWeaponGroupId)).toThrow(
      /Unknown Lyrian weapon group 'greatsword'/,
    );
  });
});

// ---------------------------------------------------------------------------
// Attack profiles ("Actions in combat")
// ---------------------------------------------------------------------------

describe('resolveWeaponAttackProfile — attack profiles', () => {
  it('Light: 1 AP, 2d4 + Power, no Pinpoint', () => {
    const profile = resolve('light_sword', 'light');
    expect(profile.attackType).toBe('light');
    expect(profile.apCost).toBe(1);
    expect(profile.damage).toEqual({
      dice: '2d4', diceCount: 2, diceSides: 4,
      powerMultiplier: 1, flatDamage: 0, formula: '2d4 + Power',
    });
    expect(profile.hasPinpoint).toBe(false);
    expect(profile.focusDoubledForAccuracy).toBe(false);
  });

  it('Heavy: 2 AP, 4d6 + 2x Power', () => {
    const profile = resolve('light_sword', 'heavy');
    expect(profile.apCost).toBe(2);
    expect(profile.damage).toEqual({
      dice: '4d6', diceCount: 4, diceSides: 6,
      powerMultiplier: 2, flatDamage: 0, formula: '4d6 + (2 x Power)',
    });
  });

  it('Precise: 2 AP, 2d4 + Power, Pinpoint + doubled focus for accuracy', () => {
    const profile = resolve('light_sword', 'precise');
    expect(profile.apCost).toBe(2);
    expect(profile.damage).toEqual({
      dice: '2d4', diceCount: 2, diceSides: 4,
      powerMultiplier: 1, flatDamage: 0, formula: '2d4 + Power',
    });
    expect(profile.hasPinpoint).toBe(true);
    expect(profile.focusDoubledForAccuracy).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Two-Handed melee Heavy = 5d6 ("Two-Handed Weapons")
// ---------------------------------------------------------------------------

describe('two-handed melee heavy attack (5d6 instead of 4d6)', () => {
  it('katana wielded two-handed deals 5d6 + 2x Power', () => {
    const profile = resolve('katana', 'heavy', { isTwoHanded: true });
    expect(profile.isTwoHanded).toBe(true);
    expect(profile.damage.dice).toBe('5d6');
    expect(profile.damage.formula).toBe('5d6 + (2 x Power)');
    expect(profile.damage.powerMultiplier).toBe(2);
  });

  it('katana wielded one-handed stays 4d6', () => {
    expect(resolve('katana', 'heavy', { isTwoHanded: false }).damage.dice).toBe('4d6');
  });

  it('two-handed-only groups default to the 5d6 profile', () => {
    expect(resolve('heavy_blade', 'heavy').damage.dice).toBe('5d6');
    expect(resolve('twinblade', 'heavy').damage.dice).toBe('5d6');
    expect(resolve('scythe', 'heavy').damage.dice).toBe('5d6');
    expect(resolve('giant_scissors', 'heavy').damage.dice).toBe('5d6');
  });

  it('versatile grips count: polearm and longsword 2H heavy deal 5d6', () => {
    expect(resolve('polearm', 'heavy', { isTwoHanded: true }).damage.dice).toBe('5d6');
    expect(resolve('longsword', 'heavy', { isTwoHanded: true }).damage.dice).toBe('5d6');
    expect(resolve('longsword', 'heavy').damage.dice).toBe('4d6');
  });

  it('two-handed RANGED weapons keep 4d6 (the 5d6 rule is melee-only)', () => {
    expect(resolve('musket', 'heavy').damage.dice).toBe('4d6');
    expect(resolve('bow', 'heavy').damage.dice).toBe('4d6');
    expect(resolve('sniper_rifle', 'heavy').damage.dice).toBe('4d6');
  });

  it('the 5d6 rule applies to Heavy only — two-handed light stays 2d4', () => {
    expect(resolve('katana', 'light', { isTwoHanded: true }).damage.dice).toBe('2d4');
  });
});

// ---------------------------------------------------------------------------
// Dual wield ("One-Handed Weapons")
// ---------------------------------------------------------------------------

describe('dual-wield offhand attack (once per turn, 0 AP, basic light)', () => {
  it('one-handed light attack with the offhand unused is eligible', () => {
    expect(resolve('light_sword', 'light').canUseDualWieldOffhand).toBe(true);
    expect(resolve('small', 'light').canUseDualWieldOffhand).toBe(true);
    expect(resolve('polearm', 'light', { isTwoHanded: false }).canUseDualWieldOffhand).toBe(true);
  });

  it('used this turn -> not eligible again', () => {
    expect(
      resolve('light_sword', 'light', { dualWieldUsedThisTurn: true }).canUseDualWieldOffhand,
    ).toBe(false);
  });

  it('heavy and precise attacks are not "basic light attacks"', () => {
    expect(resolve('light_sword', 'heavy').canUseDualWieldOffhand).toBe(false);
    expect(resolve('light_sword', 'precise').canUseDualWieldOffhand).toBe(false);
  });

  it('two-handed grip is not eligible', () => {
    expect(resolve('heavy_blade', 'light').canUseDualWieldOffhand).toBe(false);
    expect(resolve('polearm', 'light', { isTwoHanded: true }).canUseDualWieldOffhand).toBe(false);
  });

  it('unarmed "cannot be used to make dual wield attacks"', () => {
    expect(resolve('unarmed', 'light').canUseDualWieldOffhand).toBe(false);
    expect(resolve('unarmed', 'light', { isProficient: false }).canUseDualWieldOffhand).toBe(false);
  });

  it('Twinblade Twin Strike grants dual wield while two-handed', () => {
    expect(resolve('twinblade', 'light').canUseDualWieldOffhand).toBe(true);
    expect(resolve('twinblade', 'light', { dualWieldUsedThisTurn: true }).canUseDualWieldOffhand).toBe(false);
  });

  it('the unproficient downgrade does not remove the hands rule', () => {
    expect(
      resolve('light_sword', 'light', { isProficient: false }).canUseDualWieldOffhand,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Unarmed attacks
// ---------------------------------------------------------------------------

describe('unarmed attacks', () => {
  it('unproficient: flat 1 damage, no dice, no Power', () => {
    const profile = resolve('unarmed', 'light', { isProficient: false });
    expect(profile.isUnarmed).toBe(true);
    expect(profile.damage).toEqual({
      dice: null, diceCount: 0, diceSides: 0,
      powerMultiplier: 0, flatDamage: 1, formula: '1',
    });
    expect(profile.apCost).toBe(1);
  });

  it('unproficient heavy/precise still deal 1 damage at the action AP cost', () => {
    expect(resolve('unarmed', 'heavy', { isProficient: false }).damage.flatDamage).toBe(1);
    expect(resolve('unarmed', 'heavy', { isProficient: false }).apCost).toBe(2);
    expect(resolve('unarmed', 'precise', { isProficient: false }).damage.flatDamage).toBe(1);
    expect(resolve('unarmed', 'precise', { isProficient: false }).hasPinpoint).toBe(true);
  });

  it('proficient: "deal damage as a normal One-Handed weapon instead"', () => {
    expect(resolve('unarmed', 'light').damage).toEqual({
      dice: '2d4', diceCount: 2, diceSides: 4,
      powerMultiplier: 1, flatDamage: 0, formula: '2d4 + Power',
    });
    // Unarmed is one-handed, so the 2H 5d6 rule never applies.
    expect(resolve('unarmed', 'heavy').damage.dice).toBe('4d6');
    expect(resolve('unarmed', 'precise').damage.dice).toBe('2d4');
  });

  it('non-lethal toggle is available', () => {
    expect(resolve('unarmed', 'light').nonLethalAvailable).toBe(true);
    expect(resolve('unarmed', 'light', { isProficient: false }).nonLethalAvailable).toBe(true);
    expect(resolve('light_sword', 'light').nonLethalAvailable).toBe(false);
  });

  it('no weapon group passive applies', () => {
    expect(resolve('unarmed', 'light').groupPassive).toBeNull();
    expect(resolve('unarmed', 'light', { isProficient: false }).groupPassive).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Improvised weapons
// ---------------------------------------------------------------------------

describe('improvised weapons', () => {
  it('Light: 2d4 with no power bonus', () => {
    const profile = resolve('improvised', 'light');
    expect(profile.isImprovised).toBe(true);
    expect(profile.damage).toEqual({
      dice: '2d4', diceCount: 2, diceSides: 4,
      powerMultiplier: 0, flatDamage: 0, formula: '2d4',
    });
    expect(profile.apCost).toBe(1);
  });

  it('Heavy: 2d6 + Power (instead of 4d6 + 2x Power)', () => {
    const profile = resolve('improvised', 'heavy');
    expect(profile.damage).toEqual({
      dice: '2d6', diceCount: 2, diceSides: 6,
      powerMultiplier: 1, flatDamage: 0, formula: '2d6 + Power',
    });
    expect(profile.apCost).toBe(2);
  });

  it('Precise is not substituted by the rulebook -> base precise stands', () => {
    const profile = resolve('improvised', 'precise');
    expect(profile.damage.formula).toBe('2d4 + Power');
    expect(profile.hasPinpoint).toBe(true);
  });

  it('no weapon group passive applies', () => {
    expect(resolve('improvised', 'light').groupPassive).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Proficiency downgrade ("Proficiency")
// ---------------------------------------------------------------------------

describe('unproficient weapons ("treat the weapon as an improvised weapon")', () => {
  it('proficient katana keeps its group passive and normal damage', () => {
    const profile = resolve('katana', 'light');
    expect(profile.groupPassive).toEqual({
      group: 'katana',
      name: 'Keen',
      description: LYRIAN_WEAPON_GROUPS.katana.passive.description,
    });
    expect(profile.damage.formula).toBe('2d4 + Power');
  });

  it('unproficient katana: improvised damage, passive negated', () => {
    const profile = resolve('katana', 'light', { isProficient: false });
    expect(profile.isImprovised).toBe(true);
    expect(profile.groupPassive).toBeNull();
    expect(profile.damage).toEqual({
      dice: '2d4', diceCount: 2, diceSides: 4,
      powerMultiplier: 0, flatDamage: 0, formula: '2d4',
    });
  });

  it('unproficient two-handed heavy deals 2d6 + Power, not 5d6', () => {
    const profile = resolve('katana', 'heavy', { isTwoHanded: true, isProficient: false });
    expect(profile.damage.formula).toBe('2d6 + Power');
  });

  it('weapon properties (ranged range) survive the downgrade', () => {
    const profile = resolve('sniper_rifle', 'heavy', { isProficient: false });
    expect(profile.effectiveRangeFt).toBe(720);
    expect(profile.groupPassive).toBeNull();
    expect(profile.damage.formula).toBe('2d6 + Power');
  });
});

// ---------------------------------------------------------------------------
// Ranged ranges ("Ranged Weapons")
// ---------------------------------------------------------------------------

describe('ranged effective ranges', () => {
  it('defaults: 60ft one-handed / 120ft two-handed', () => {
    expect(resolve('pistol', 'light').effectiveRangeFt).toBe(60);
    expect(resolve('thrown', 'light', { isTwoHanded: false }).effectiveRangeFt).toBe(60);
    expect(resolve('crossbow', 'light', { isTwoHanded: false }).effectiveRangeFt).toBe(60);
    expect(resolve('crossbow', 'light', { isTwoHanded: true }).effectiveRangeFt).toBe(120);
    expect(resolve('musket', 'heavy').effectiveRangeFt).toBe(120);
    expect(resolve('wand', 'light').effectiveRangeFt).toBe(60);
    expect(resolve('wand', 'light', { isTwoHanded: true }).effectiveRangeFt).toBe(120);
  });

  it('per-group rulebook overrides', () => {
    expect(resolve('set_of_missiles', 'light').effectiveRangeFt).toBe(30);
    expect(resolve('bow', 'heavy').effectiveRangeFt).toBe(240);
    expect(resolve('shotgun', 'light', { isTwoHanded: false }).effectiveRangeFt).toBe(15);
    expect(resolve('shotgun', 'light', { isTwoHanded: true }).effectiveRangeFt).toBe(30);
    expect(resolve('sniper_rifle', 'heavy').effectiveRangeFt).toBe(720);
  });

  it('melee weapons have no effective range', () => {
    expect(resolve('katana', 'light').effectiveRangeFt).toBeNull();
    expect(resolve('magic_staff', 'light').effectiveRangeFt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Artisan tool aliases ("Treated as an axe" etc.)
// ---------------------------------------------------------------------------

describe('artisan tool aliases', () => {
  it('pickaxe is treated as an axe (Wild Swing applies)', () => {
    const profile = resolve('pickaxe', 'light');
    expect(profile.groupPassive).toEqual({
      group: 'axe',
      name: 'Wild Swing',
      description: LYRIAN_WEAPON_GROUPS.axe.passive.description,
    });
  });

  it('hori is treated as a small weapon (Hidden Weapon applies)', () => {
    expect(resolve('hori', 'light').groupPassive?.group).toBe('small');
    expect(resolve('hori', 'light').groupPassive?.name).toBe('Hidden Weapon');
  });

  it('sickle is treated as an axe', () => {
    expect(resolve('sickle', 'light').groupPassive?.group).toBe('axe');
  });

  it("smith's hammer is treated as a bludgeoning weapon", () => {
    expect(resolve('smiths_hammer', 'light').groupPassive?.group).toBe('bludgeoning');
    expect(resolve('smiths_hammer', 'light').groupPassive?.name).toBe('Hollow Blow');
  });

  it('scythe and giant scissors keep their own passives', () => {
    expect(resolve('scythe', 'heavy').groupPassive?.name).toBe('Sweeping Arc');
    expect(resolve('giant_scissors', 'heavy').groupPassive?.name).toBe('Shearing');
  });

  it('lance keeps its own passive (Charger Weapon), polearm treatment is in the text', () => {
    expect(resolve('lance', 'light').groupPassive?.name).toBe('Charger Weapon');
  });

  it('unproficient alias weapon has no passive either', () => {
    expect(resolve('pickaxe', 'light', { isProficient: false }).groupPassive).toBeNull();
  });
});