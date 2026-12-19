/**
 * LYRIAN CHRONICLES v0.13.3 — WEAPON GROUPS, HANDEDNESS, DUAL-WIELD &
 * PROFICIENCY (P8.4)
 *
 * Pure rules encoding for the Lyrian weapon system. "LLM describes, engine
 * validates" — nothing here touches the database or engine state.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * - "Actions in combat": "Light Attack: 1 AP - Weapon Range: Deals 2d4 +
 *   Power Damage." / "Heavy Attack: 2 AP - Weapon Range: Deals 4d6 + (2 x
 *   Power) damage. Deals 5d6 + (2 x Power) if using a Two-Handed melee
 *   weapon and making a melee attack." / "Precise Attack: 2 AP - Weapon
 *   Range: Deals 2d4 + Power Damage. Your focus is doubled for the accuracy
 *   check. This attack has Pinpoint (You ignore points of the target's guard
 *   equal to your Focus. Cannot reduce guard below 0.)"
 * - "One-Handed Weapons": "If you wield two One-Handed weapons, you may
 *   choose with which weapon you attack and thus which weapon group ability
 *   you will benefit from." / "If you use a One-Handed weapon in each hand,
 *   you can make dual wield attacks. Once on your turn when making a basic
 *   light attack with a One-Handed weapon, you may immediately make another
 *   light attack with the second weapon for 0 AP."
 * - "Two-Handed Weapons": "Whenever you make a melee heavy attack with a
 *   Two-Handed melee weapon, you deal 5d6 damage instead of 4d6."
 * - "Unarmed attacks": "They are considered One-Handed weapons, but cannot
 *   be used to make dual wield attacks." / "Unarmed attacks only deal 1
 *   point of damage. If you are proficient in unarmed attacks, they deal
 *   damage as a normal One-Handed weapon instead." / "you may choose to deal
 *   non-lethal damage instead."
 * - "Improvised Weapons": "Improvised attacks deal 2d6+Power damage instead
 *   of 4d6+Power x 2 on a Heavy attack or deal 2d4 (no power bonus) damage
 *   instead of 2d4+Power on a Light attack." (Precise is not mentioned —
 *   the base precise attack stands.)
 * - "Proficiency": "When choosing a proficiency for a weapon, you become
 *   proficient with both the One-Handed and Two-Handed version at no
 *   additional cost." / "Using a weapon in which you aren't proficient
 *   negates any weapon group bonuses and you treat the weapon as an
 *   improvised weapon."
 * - "Ranged Weapons": "Ranged weapons have an effective range of 60ft for
 *   One-Handed weapons or 120ft for Two-Handed weapons." + per-group
 *   overrides (Set of Missiles 30ft, Bow 240ft, Shotgun 15/30ft, Sniper
 *   Rifle 720ft).
 * - "Weapon Groups": 31 groups across the 5 rulebook categories (Melee,
 *   Ranged, Specialized, Channeling, Artisan), each passive verified
 *   group-by-group against the rulebook text. Artisan tools are "Treated
 *   as" another group (actsAsGroup); the Twinblade's Twin Strike grants
 *   dual wield while two-handed.
 *
 * Out of scope (later phases): the Thrown Attack action ("up to 15ft range.
 * Any weapon group abilities do not trigger" — a separate action from the
 * thrown weapon group), damage types per weapon, and ability-modified
 * attacks.
 */

// ---------------------------------------------------------------------------
// Categories, handedness & attack types
// ---------------------------------------------------------------------------

/** The 5 rulebook "Weapon Groups" section headings. */
export const LYRIAN_WEAPON_GROUP_CATEGORIES = [
  'melee', 'ranged', 'specialized', 'channeling', 'artisan',
] as const;
export type LyrianWeaponGroupCategory = (typeof LYRIAN_WEAPON_GROUP_CATEGORIES)[number];

/**
 * Rulebook handedness tags per group ("One-Handed", "Two-Handed", "One-Handed
 * or Two-Handed"). "Special" = the Longsword's Versatile passive: "At the
 * start of your turn ... you may choose to treat this as either a One-Handed
 * weapon or a Two-Handed weapon."
 */
export type LyrianWeaponHandedness =
  | 'one_handed'
  | 'two_handed'
  | 'one_or_two_handed'
  | 'special';

/** The three basic attack actions ("Actions in combat"). */
export type LyrianAttackType = 'light' | 'heavy' | 'precise';

// ---------------------------------------------------------------------------
// Weapon group table (31 groups — every entry verified against
// rulebook-0.13.3.md "Weapon Groups" / the decoded rulebook.json bullets)
// ---------------------------------------------------------------------------

export interface LyrianWeaponGroupPassive {
  /** Rulebook passive name ("Hidden Weapon"); null where the rulebook gives the weapon text without a named passive. */
  name: string | null;
  /** Rulebook passive text (name prefix stripped; alias groups carry their "Treated as ..." text). */
  description: string;
  /** Rulebook "Example:" list, when the rulebook gives one. */
  examples?: readonly string[];
}

export interface LyrianWeaponGroupProfile {
  /** Rulebook display name. */
  name: string;
  category: LyrianWeaponGroupCategory;
  handedness: LyrianWeaponHandedness;
  /** True for the ranged groups (ranged category + Pistol/Shotgun/Sniper Rifle/Wand; Magic Staff is melee). */
  isRanged: boolean;
  passive: LyrianWeaponGroupPassive;
  /** Artisan tools: "Treated as an axe." — the alias group whose rules (passive included) apply. */
  actsAsGroup?: LyrianWeaponGroupId;
  /** Rulebook effective-range override (ft); absent = the 60ft/120ft defaults. */
  rangeOverrideFt?: { oneHanded?: number; twoHanded?: number };
  /** Twin Strike: "You can make dual wield attacks as if you were wielding two weapons." */
  grantsDualWield?: boolean;
}

export const LYRIAN_WEAPON_GROUPS = {
  // --- Melee Weapons -------------------------------------------------------
  small: {
    name: 'Small Weapons',
    category: 'melee',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Hidden Weapon',
      description:
        'You may draw this weapon for 0 AP. Each combat, after you draw the weapon if the next attack you make that round is using this weapon and is a basic Light, Precise or Heavy attack, it gains the Trick Attack keyword. After benefiting from this bonus, you cannot do so again the same combat even if drawing a different weapon with this ability.',
      examples: ['Dagger', 'Kukri'],
    },
  },
  polearm: {
    name: 'Polearms',
    category: 'melee',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: 'Polearm',
      description: 'You gain +5ft range on your weapon attacks and your threatened range becomes 5-10ft.',
      examples: ['Spear', 'Trident'],
    },
  },
  light_sword: {
    name: 'Light Swords',
    category: 'melee',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Nimble',
      description:
        'After attacking an enemy with a light attack during your turn, you may move 5ft. This movement only provokes attacks of opportunity if that movement would put you out of melee range of the target.',
      examples: ['Shortsword', 'Wakizashi', 'Scimitar'],
    },
  },
  longsword: {
    name: 'Longsword',
    category: 'melee',
    handedness: 'special',
    isRanged: false,
    passive: {
      name: 'Versatile',
      description:
        'At the start of your turn, before you make any attacks you may choose to treat this as either a One-Handed weapon or a Two-Handed weapon. When using a longsword as a One-Handed weapon and no other weapon or shield, you gain +4 Block. When using it as a Two-Handed Weapon, you deal an additional 1d4 damage on a critical hit. This extra damage is not automatically maximized from rolling a critical hit, but you keep the extra damage even if the target blocked the critical hit.',
      examples: ['Longsword', 'Bastard sword'],
    },
  },
  dueling: {
    name: 'Dueling Weapons',
    category: 'melee',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Dueling',
      description:
        'When attacking a single enemy during a turn at least 3 times with this weapon, your next Dodge or Block against that enemy costs 0 RP until the start of your next turn. This property cannot be used if you target any other enemy during your turn or if you spend AP making a Heavy attack against the target.',
      examples: ['Rapier'],
    },
  },
  axe: {
    name: 'Axes',
    category: 'melee',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: 'Wild Swing',
      description:
        'When attacking a target, you still deal 4 (Light Attack) or 8 (Heavy/Precise Attack) damage if the attack misses. This is reduced by guard (to a minimum of 1). On damage effects do not trigger from this damage.',
      examples: ['Battleaxe', 'Handaxe', 'Greataxe'],
    },
  },
  bludgeoning: {
    name: 'Bludgeoning Weapons',
    category: 'melee',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: 'Hollow Blow',
      description:
        'When attacking and hitting a target, you deal additional damage if they Block. This damage is 2 on a Light/Precise attack or 4 on a Heavy attack.',
      examples: ['Morningstar', 'Kanabo', 'Maul'],
    },
  },
  katana: {
    name: 'Katana',
    category: 'melee',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: 'Keen',
      description: 'You score a critical hit on 19 or 20.',
      examples: ['Katana'],
    },
  },
  heavy_blade: {
    name: 'Heavy Blades',
    category: 'melee',
    handedness: 'two_handed',
    isRanged: false,
    passive: {
      name: 'Overpower',
      description:
        'When you land a critical hit with a Heavy Blade, you deal an additional 1d4 damage if it was a light or precise attack or an additional 1d12 damage if it was a heavy attack. This extra damage is not automatically maximized from rolling a critical hit but you keep the extra damage even if the target blocked the critical hit.',
    },
  },
  twinblade: {
    name: 'Twinblade',
    category: 'melee',
    handedness: 'two_handed',
    isRanged: false,
    passive: {
      name: 'Twin Strike',
      description: 'You can make dual wield attacks as if you were wielding two weapons.',
    },
    grantsDualWield: true,
  },

  // --- Ranged Weapons ------------------------------------------------------
  thrown: {
    name: 'Thrown',
    category: 'ranged',
    handedness: 'one_or_two_handed',
    isRanged: true,
    passive: {
      name: null,
      description:
        'This weapon can be used as a melee weapon without penalty. After making a ranged attack with this weapon, it returns to your hand.',
      examples: ['Javelin'],
    },
  },
  set_of_missiles: {
    name: 'Set of Missiles',
    category: 'ranged',
    handedness: 'one_handed',
    isRanged: true,
    passive: {
      name: null,
      description:
        'Has only 30ft range. You draw one instance of this weapon at the start of making an attack (the rest remain on your equipment). Making an attack while stealthed with this weapon does not break your stealth.',
    },
    rangeOverrideFt: { oneHanded: 30 },
  },
  bow: {
    name: 'Bow',
    category: 'ranged',
    handedness: 'two_handed',
    isRanged: true,
    passive: {
      name: 'High Ground',
      description:
        'Has 240ft effective range. If fired against a target who is at least 10ft lower than you are, you may treat the attack as coming from the sky and calculate any low cover as if the attack originated from above the target.',
    },
    rangeOverrideFt: { twoHanded: 240 },
  },
  crossbow: {
    name: 'Crossbow',
    category: 'ranged',
    handedness: 'one_or_two_handed',
    isRanged: true,
    passive: {
      name: 'Armor Pierce',
      description:
        "Treats the enemy's Guard as if it was 1 (One-Handed) or 2 (Two-Handed) lower if within 30ft of the target.",
    },
  },
  musket: {
    name: 'Musket',
    category: 'ranged',
    handedness: 'two_handed',
    isRanged: true,
    passive: {
      name: 'Armor Pierce',
      description: "Treats the enemy\u2019s Guard as if it was 1 lower.",
    },
  },
  sling: {
    name: 'Sling',
    category: 'ranged',
    handedness: 'one_handed',
    isRanged: true,
    passive: {
      name: 'Giant Killer',
      description:
        'Cannot be dual wielded with another sling. You can overcharge your basic heavy attack for 1 AP to deal 9 extra damage.',
    },
  },

  // --- Specialized Weapons ---------------------------------------------------
  pistol: {
    name: 'Pistol',
    category: 'specialized',
    handedness: 'one_handed',
    isRanged: true,
    passive: {
      name: 'Two-Handed Grip',
      description:
        'You may sheath or draw this weapon for 0 AP once per turn. When you use two hands to make attacks with this weapon, you get a +1 (Light or Heavy attack) or +2 (Precise attack) bonus to your accuracy roll.',
    },
  },
  shotgun: {
    name: 'Shotgun',
    category: 'specialized',
    handedness: 'one_or_two_handed',
    isRanged: true,
    passive: {
      name: 'Point Blank',
      description:
        'Only has 15ft (One-Handed) or 30ft (Two-Handed) effective range, but can be fired in melee range without provoking attacks of opportunity.',
    },
    rangeOverrideFt: { oneHanded: 15, twoHanded: 30 },
  },
  sniper_rifle: {
    name: 'Sniper Rifle',
    category: 'specialized',
    handedness: 'two_handed',
    isRanged: true,
    passive: {
      name: 'Snipe',
      description:
        'Sniper rifles have 720ft effective range. Looking through a sniper scope gives you a +10 bonus to Perception when looking at things further than 60ft away.',
    },
    rangeOverrideFt: { twoHanded: 720 },
  },
  saboteur_thread_daggers: {
    name: 'Saboteur Thread Daggers',
    category: 'specialized',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Wired Weapon',
      description:
        'You may draw or sheath this weapon for 0 AP once per turn. You may throw this weapon up to 30ft as if it was a throwing weapon. You may recall the weapon after throwing it for 0 AP.',
    },
  },
  lance: {
    name: 'Lance',
    category: 'specialized',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Charger Weapon',
      description:
        'Can only be used while mounted. Counts as a polearm weapon and has all the same properties of one. Your first attack made with this weapon after moving at least 20ft deal maximum damage instead of rolling.',
    },
  },
  whip: {
    name: 'Whip',
    category: 'specialized',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Whip Crack',
      description:
        'You gain +5ft range on your weapon attacks. Weapon attacks made at exactly 10ft range gain +1 damage. Your threatened range is still 5ft.',
    },
  },
  gauntlets: {
    name: 'Gauntlets',
    category: 'specialized',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: 'Unarmed Combat',
      description:
        'Attacks with this weapon count as unarmed attacks for the purposes of Unarmed Strike. If you are proficient in unarmed attacks, you are automatically proficient in this weapon. Otherwise, you are never proficient in this weapon.',
    },
  },

  // --- Channeling Weapons ----------------------------------------------------
  wand: {
    name: 'Wand',
    category: 'channeling',
    handedness: 'one_or_two_handed',
    isRanged: true,
    passive: {
      name: 'Magic Blast',
      description:
        "You may alter the damage type fired by an attack made with this weapon for 0 AP. The damage type must be an element type you have mastered (usually unlocked through classes) or one that's built into the weapon. Each weapon has at least one element built in.",
    },
  },
  magic_staff: {
    name: 'Magic Staff',
    category: 'channeling',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: null,
      description:
        'On damage with an attack made with this weapon, you may spend 1 Mana to push the target back 5ft.',
    },
  },

  // --- Artisan Weapons -------------------------------------------------------
  scythe: {
    name: 'Scythe',
    category: 'artisan',
    handedness: 'two_handed',
    isRanged: false,
    passive: {
      name: 'Sweeping Arc',
      description:
        'Once per turn, when you make a Heavy attack against a target, you may make a Light attack against a different enemy within your range.',
    },
  },
  giant_scissors: {
    name: 'Giant Scissors',
    category: 'artisan',
    handedness: 'two_handed',
    isRanged: false,
    passive: {
      name: 'Shearing',
      description: 'You deal +1 damage to unarmored targets.',
    },
  },
  pickaxe: {
    name: 'Pickaxe',
    category: 'artisan',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: null,
      description: 'Treated as an axe.',
    },
    actsAsGroup: 'axe',
  },
  hori: {
    name: 'Hori',
    category: 'artisan',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: null,
      description: 'Treated as a small weapon.',
    },
    actsAsGroup: 'small',
  },
  sickle: {
    name: 'Sickle',
    category: 'artisan',
    handedness: 'one_handed',
    isRanged: false,
    passive: {
      name: null,
      description: 'Treated as an axe.',
    },
    actsAsGroup: 'axe',
  },
  smiths_hammer: {
    name: "Smith's Hammer",
    category: 'artisan',
    handedness: 'one_or_two_handed',
    isRanged: false,
    passive: {
      name: null,
      description: 'Treated as a bludgeoning weapon.',
    },
    actsAsGroup: 'bludgeoning',
  },
} as const;

/** Canonical weapon group id (key of LYRIAN_WEAPON_GROUPS). */
export type LyrianWeaponGroupId = keyof typeof LYRIAN_WEAPON_GROUPS;

/** Every weapon group id, in rulebook section order. */
export const LYRIAN_WEAPON_GROUP_IDS = Object.keys(LYRIAN_WEAPON_GROUPS) as LyrianWeaponGroupId[];

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "Light Attack: 1 AP" / "Heavy Attack: 2 AP" / "Precise Attack: 2 AP". */
export const LYRIAN_ATTACK_ACTION_AP: Record<LyrianAttackType, number> = {
  light: 1,
  heavy: 2,
  precise: 2,
};

/** "you may immediately make another light attack with the second weapon for 0 AP". */
export const DUAL_WIELD_OFFHAND_AP_COST = 0;

/** "Ranged weapons have an effective range of 60ft for One-Handed weapons or 120ft for Two-Handed weapons." */
export const LYRIAN_RANGED_DEFAULT_RANGE_FT = { oneHanded: 60, twoHanded: 120 } as const;

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/**
 * Look up a weapon group profile. "LLM describes, engine validates": an
 * unknown group id (e.g. an LLM-invented 'greatsword') throws instead of
 * passing silently.
 */
export function getWeaponGroupProfile(group: LyrianWeaponGroupId): LyrianWeaponGroupProfile {
  const profile = (LYRIAN_WEAPON_GROUPS as Record<string, LyrianWeaponGroupProfile | undefined>)[group];
  if (!profile) {
    throw new Error(`Unknown Lyrian weapon group '${group}'`);
  }
  return profile;
}

// ---------------------------------------------------------------------------
// Attack profile resolution
// ---------------------------------------------------------------------------

export interface LyrianWeaponSpec {
  /**
   * Weapon group. 'unarmed' and 'improvised' are the rulebook's two
   * non-group weapon cases ("Unarmed attacks", "Improvised Weapons").
   */
  group: LyrianWeaponGroupId | 'unarmed' | 'improvised';
  /**
   * The grip the weapon is being used with. "A specific weapon's group and
   * whether it's One-Handed or Two-Handed is determined when acquired" —
   * defaults to the group's rulebook handedness (two-handed groups are
   * always two-handed; everything else defaults one-handed; the Longsword's
   * Versatile choice is the caller's).
   */
  isTwoHanded?: boolean;
}

export interface LyrianWeaponResolverInput {
  weapon: LyrianWeaponSpec;
  /** "To use a weapon or armor, you are required to be proficient in it." */
  isProficient: boolean;
  attackType: LyrianAttackType;
  /** True once the free 0 AP offhand light attack has been used this turn. */
  dualWieldUsedThisTurn: boolean;
}

export interface LyrianWeaponDamage {
  /** Dice notation ('2d4', '4d6', '5d6', '2d6'); null when flat damage applies. */
  dice: string | null;
  diceCount: number;
  diceSides: number;
  /** Power added per point: 0 (improvised light / unarmed), 1 (light, precise, improvised heavy), 2 (heavy). */
  powerMultiplier: number;
  /** Flat damage (unproficient unarmed: 1). */
  flatDamage: number;
  /** Rulebook formula for display. */
  formula: string;
}

/** The weapon group passive that applies to a resolved attack. */
export interface LyrianWeaponResolvedPassive {
  /** Group whose passive applies — the weapon's group, or its "Treated as" alias. */
  group: LyrianWeaponGroupId;
  name: string | null;
  description: string;
}

export interface LyrianWeaponAttackProfile {
  attackType: LyrianAttackType;
  /** AP cost of the attack action (Actions in combat: Light 1, Heavy 2, Precise 2). */
  apCost: number;
  damage: LyrianWeaponDamage;
  /** Precise Attack: "This attack has Pinpoint (You ignore points of the target's guard equal to your Focus...)". */
  hasPinpoint: boolean;
  /** Precise Attack: "Your focus is doubled for the accuracy check." */
  focusDoubledForAccuracy: boolean;
  /** Null when disabled: improvised, unarmed, or unproficient ("negates any weapon group bonuses"). */
  groupPassive: LyrianWeaponResolvedPassive | null;
  /** Ranged effective range (ft); null for melee weapons. */
  effectiveRangeFt: number | null;
  /** "Once on your turn when making a basic light attack with a One-Handed weapon, you may immediately make another light attack with the second weapon for 0 AP." */
  canUseDualWieldOffhand: boolean;
  /** "When making an unarmed attack, you may choose to deal non-lethal damage instead." */
  nonLethalAvailable: boolean;
  isUnarmed: boolean;
  /** True for improvised weapons AND unproficient real weapons ("treat the weapon as an improvised weapon"). */
  isImprovised: boolean;
  isProficient: boolean;
  /** The grip this profile was resolved for (input default applied). */
  isTwoHanded: boolean;
}

/**
 * Base attack damage ("Actions in combat"). twoHandedMelee = "using a
 * Two-Handed melee weapon and making a melee attack" on a Heavy attack:
 * "you deal 5d6 damage instead of 4d6".
 */
function baseAttackDamage(attackType: LyrianAttackType, twoHandedMelee: boolean): LyrianWeaponDamage {
  if (attackType === 'light') {
    return { dice: '2d4', diceCount: 2, diceSides: 4, powerMultiplier: 1, flatDamage: 0, formula: '2d4 + Power' };
  }
  if (attackType === 'precise') {
    // "Deals 2d4 + Power Damage." Pinpoint/focus-doubling are flags on the result.
    return { dice: '2d4', diceCount: 2, diceSides: 4, powerMultiplier: 1, flatDamage: 0, formula: '2d4 + Power' };
  }
  return twoHandedMelee
    ? { dice: '5d6', diceCount: 5, diceSides: 6, powerMultiplier: 2, flatDamage: 0, formula: '5d6 + (2 x Power)' }
    : { dice: '4d6', diceCount: 4, diceSides: 6, powerMultiplier: 2, flatDamage: 0, formula: '4d6 + (2 x Power)' };
}

export function resolveWeaponAttackProfile(input: LyrianWeaponResolverInput): LyrianWeaponAttackProfile {
  const { weapon, isProficient, attackType, dualWieldUsedThisTurn } = input;
  const isUnarmed = weapon.group === 'unarmed';
  // Direct comparisons so the false branch narrows weapon.group to a real id.
  const groupProfile =
    weapon.group === 'unarmed' || weapon.group === 'improvised'
      ? null
      : getWeaponGroupProfile(weapon.group);
  // Two-handed groups "require two hands to use"; everything else defaults
  // one-handed unless the caller says otherwise.
  const isTwoHanded = weapon.isTwoHanded ?? groupProfile?.handedness === 'two_handed';
  const isRangedWeapon = groupProfile?.isRanged ?? false;
  const isImprovised = !isUnarmed && (weapon.group === 'improvised' || !isProficient);

  // --- Damage ---------------------------------------------------------------
  let damage: LyrianWeaponDamage;
  if (isUnarmed && !isProficient) {
    // "Unarmed attacks only deal 1 point of damage."
    damage = { dice: null, diceCount: 0, diceSides: 0, powerMultiplier: 0, flatDamage: 1, formula: '1' };
  } else if (isUnarmed) {
    // "If you are proficient in unarmed attacks, they deal damage as a normal
    // One-Handed weapon instead." Unarmed is one-handed -> never the 5d6 rule.
    damage = baseAttackDamage(attackType, false);
  } else if (isImprovised) {
    // "Improvised attacks deal 2d6+Power damage instead of 4d6+Power x 2 on a
    // Heavy attack or deal 2d4 (no power bonus) damage instead of 2d4+Power on
    // a Light attack." Precise is not mentioned -> base precise stands.
    damage =
      attackType === 'light'
        ? { dice: '2d4', diceCount: 2, diceSides: 4, powerMultiplier: 0, flatDamage: 0, formula: '2d4' }
        : attackType === 'heavy'
          ? { dice: '2d6', diceCount: 2, diceSides: 6, powerMultiplier: 1, flatDamage: 0, formula: '2d6 + Power' }
          : baseAttackDamage('precise', false);
  } else {
    damage = baseAttackDamage(attackType, isTwoHanded && !isRangedWeapon);
  }

  // --- Group passive ------------------------------------------------------------
  // "Using a weapon in which you aren't proficient negates any weapon group
  // bonuses"; artisan tools are "Treated as" their alias group, whose passive
  // applies in place of their own.
  let groupPassive: LyrianWeaponResolvedPassive | null = null;
  if (groupProfile && isProficient) {
    // weapon.group is a real group id whenever groupProfile resolved.
    const passiveGroup = (groupProfile.actsAsGroup ?? weapon.group) as LyrianWeaponGroupId;
    const passiveProfile = getWeaponGroupProfile(passiveGroup);
    groupPassive = {
      group: passiveGroup,
      name: passiveProfile.passive.name,
      description: passiveProfile.passive.description,
    };
  }

  // --- Ranged range -------------------------------------------------------------
  let effectiveRangeFt: number | null = null;
  if (isRangedWeapon) {
    const override = groupProfile?.rangeOverrideFt;
    effectiveRangeFt = isTwoHanded
      ? override?.twoHanded ?? LYRIAN_RANGED_DEFAULT_RANGE_FT.twoHanded
      : override?.oneHanded ?? LYRIAN_RANGED_DEFAULT_RANGE_FT.oneHanded;
  }

  // --- Dual wield ------------------------------------------------------------------
  // "If you use a One-Handed weapon in each hand, you can make dual wield
  // attacks. Once on your turn when making a basic light attack with a
  // One-Handed weapon, you may immediately make another light attack with the
  // second weapon for 0 AP." Unarmed "cannot be used to make dual wield
  // attacks"; the Twinblade's Twin Strike grants it while two-handed; the
  // unproficient downgrade does not remove the hands rule.
  const canUseDualWieldOffhand =
    !isUnarmed &&
    attackType === 'light' &&
    !dualWieldUsedThisTurn &&
    (groupProfile?.grantsDualWield === true || !isTwoHanded);

  return {
    attackType,
    apCost: LYRIAN_ATTACK_ACTION_AP[attackType],
    damage,
    hasPinpoint: attackType === 'precise',
    focusDoubledForAccuracy: attackType === 'precise',
    groupPassive,
    effectiveRangeFt,
    canUseDualWieldOffhand,
    nonLethalAvailable: isUnarmed,
    isUnarmed,
    isImprovised,
    isProficient,
    isTwoHanded,
  };
}