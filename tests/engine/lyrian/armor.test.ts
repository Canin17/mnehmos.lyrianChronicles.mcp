/**
 * Lyrian Chronicles v0.13.3 — armor, shields, mods & modded pricing tests (P8.5).
 *
 * Canon: rulebook-0.13.3.md —
 * - § "Armor": the Light/Medium/Heavy/Shields/Greatshields stat lines, plus
 *   "Using a shield or greatshield as an improvised weapon disables their
 *   benefit (but not their negatives, if any) until the start of your next
 *   turn." and "A person can only wear 1 armor at the same time. Shields...
 *   are not considered armor and can be used at the same time as armor."
 * - § "Proficiency": unproficient armor/shield "lowers the guard gained from
 *   it by 1 and increases the Evasion penalty by 1".
 * - § "Armor Modifications": "Unless otherwise stated each armor can only
 *   benefit from 1 modification." + the Armor Plates item text ("+1 Guard
 *   (and +2 block), but increases the Burden of it by 3... Can be used
 *   together with other armor modifications... the effect does not stack").
 * - § "Value of Modded Items": the Medium Armor (6300c) and Set of Missiles
 *   (2925c) worked examples, "250c per 10cp, or 25c per 1cp", and "For
 *   modded alchemy items, the value of a mod is divided by 3" (a 10 point
 *   alchemy modification = 83c).
 * - § "Burden values": "Light armor: 1 Medium armor: 2 Heavy armor: 3
 *   Shield: 1 Greatshield: 2".
 */
import {
  ALCHEMY_MOD_DIVISOR,
  ARMOR_PLATES_BLOCK_BONUS,
  ARMOR_PLATES_BURDEN,
  ARMOR_PLATES_GUARD_BONUS,
  LYRIAN_ARMOR_BURDEN,
  MAX_ARMOR_MODS,
  MOD_COST_PER_POINT,
  calculateModdedItemPrice,
  classifyLyrianArmorItem,
  computeArmorLoadout,
  extractEquippedArmorLoadout,
  getLyrianArmorProfile,
  validateArmorModStacking,
} from '../../../src/engine/lyrian/armor.js';
import {
  LYRIAN_ARMOR_PROFILES,
  computeLyrianDerivedStats,
  type LyrianDerivedStatsInput,
} from '../../../src/engine/lyrian/derived-stats.js';

/** Baseline PC: valid 5/4/4/3 main + 5/4/3/2/1 sub stat distribution. */
const BASE_PC: LyrianDerivedStatsInput = {
  power: 4,
  focus: 3,
  agility: 5,
  toughness: 4,
  fitness: 3,
  cunning: 2,
  reason: 3,
  awareness: 2,
  presence: 1,
};

/** The loadout output spread straight into the derived stats calculator. */
function statsWith(loadout: ReturnType<typeof computeArmorLoadout>) {
  return computeLyrianDerivedStats({ ...BASE_PC, ...loadout });
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

const PROFILE_TABLE = [
  { type: 'light' as const, guard: 1, initiative: 1, evasion: 2, block: 4, burden: 1 },
  { type: 'medium' as const, guard: 2, initiative: 2, evasion: 4, block: 8, burden: 2 },
  { type: 'heavy' as const, guard: 3, initiative: 3, evasion: 6, block: 12, burden: 3 },
  { type: 'shield' as const, guard: 0, initiative: 0, evasion: 0, block: 4, burden: 1 },
  { type: 'greatshield' as const, guard: 1, initiative: 1, evasion: 2, block: 8, burden: 2 },
];

describe('armor & shield profiles (rulebook "Armor" + "Burden values")', () => {
  it.each(PROFILE_TABLE)(
    '$type: Guard/Initiative/Evasion/Block stat line + burden',
    ({ type, guard, initiative, evasion, block, burden }) => {
      // Stat lines live in the P3.2 profile table — armor.ts must integrate, not duplicate.
      // Field-based on purpose: the base table may grow fields without breaking canon checks.
      expect(LYRIAN_ARMOR_PROFILES[type].guard).toBe(guard);
      expect(LYRIAN_ARMOR_PROFILES[type].initiativePenalty).toBe(initiative);
      expect(LYRIAN_ARMOR_PROFILES[type].evasionPenalty).toBe(evasion);
      expect(LYRIAN_ARMOR_PROFILES[type].blockValue).toBe(block);
      expect(LYRIAN_ARMOR_BURDEN[type]).toBe(burden);
      // The merged canon profile carries the stat line + burden.
      expect(getLyrianArmorProfile(type)).toEqual({
        guard,
        initiativePenalty: initiative,
        evasionPenalty: evasion,
        blockValue: block,
        burden,
      });
    },
  );

  it('shield carries no Guard/Initiative/Evasion line ("Increase your Guard by 4 when using the Block action")', () => {
    expect(getLyrianArmorProfile('shield')).toEqual({
      guard: 0,
      initiativePenalty: 0,
      evasionPenalty: 0,
      blockValue: 4,
      burden: 1,
    });
  });
});

// ---------------------------------------------------------------------------
// computeArmorLoadout — end to end into computeLyrianDerivedStats
// ---------------------------------------------------------------------------

describe('computeArmorLoadout end-to-end (armor types)', () => {
  it.each([
    { armor: 'light' as const, guard: 5, initiative: 4, evasion: 10, dodge: 23, block: 12 },
    { armor: 'medium' as const, guard: 6, initiative: 3, evasion: 8, dodge: 21, block: 16 },
    { armor: 'heavy' as const, guard: 7, initiative: 2, evasion: 6, dodge: 19, block: 20 },
  ])('wearing $armor armor: the rulebook stat lines reach the derived stats', (t) => {
    const stats = statsWith(computeArmorLoadout({ armor: t.armor }));
    expect(stats.guard).toBe(t.guard); // profile guard + Toughness 4
    expect(stats.initiativeBonus).toBe(t.initiative); // Agility 5 - penalty
    expect(stats.evasion).toBe(t.evasion); // 7 + Agility 5 - penalty
    expect(stats.dodgeEvasion).toBe(t.dodge); // 20 + Agility 5 - penalty
    expect(stats.blockGuard).toBe(t.block); // 2 x Toughness + Block value
  });

  it('wearing a shield: +4 Block only, no other line changes', () => {
    const loadout = computeArmorLoadout({ shield: 'shield' });
    expect(loadout.shieldBlockBonus).toBe(4);
    expect(loadout.equipmentGuard).toBe(0);
    expect(loadout.armorInitPenalty).toBe(0);
    expect(loadout.armorEvasionPenalty).toBe(0);
    expect(loadout.burden).toBe(1);
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(4);
    expect(stats.initiativeBonus).toBe(5);
    expect(stats.evasion).toBe(12);
    expect(stats.blockGuard).toBe(8 + 4);
  });

  it('wearing a greatshield: Guard +1, Initiative -1, Evasion/Dodge -2, Block 8', () => {
    const loadout = computeArmorLoadout({ shield: 'greatshield' });
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(1 + 4);
    expect(stats.initiativeBonus).toBe(4);
    expect(stats.evasion).toBe(10);
    expect(stats.dodgeEvasion).toBe(23);
    expect(stats.blockGuard).toBe(8 + 8);
    expect(loadout.burden).toBe(2);
  });

  it('shields stack with armor ("can be used at the same time as armor")', () => {
    const loadout = computeArmorLoadout({ armor: 'medium', shield: 'shield' });
    expect(loadout.equipmentGuard).toBe(2);
    expect(loadout.armorBlockValue).toBe(8);
    expect(loadout.shieldBlockBonus).toBe(4);
    expect(loadout.burden).toBe(3); // Medium 2 + Shield 1
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(2 + 4);
    expect(stats.blockGuard).toBe(8 + 8 + 4);
  });

  it('empty loadout = bare character', () => {
    const loadout = computeArmorLoadout({});
    expect(loadout).toEqual({
      equipmentGuard: 0,
      armorEvasionPenalty: 0,
      armorInitPenalty: 0,
      armorBlockValue: 0,
      shieldBlockBonus: 0,
      armorProficient: true,
      burden: 0,
    });
    expect(statsWith(loadout)).toEqual(computeLyrianDerivedStats(BASE_PC));
  });

  it('full loadout (heavy armor + greatshield + 1 armor plate) end-to-end', () => {
    const loadout = computeArmorLoadout({ armor: 'heavy', shield: 'greatshield', armorPlates: 1 });
    expect(loadout.burden).toBe(3 + 2 + ARMOR_PLATES_BURDEN);
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(3 + 1 + ARMOR_PLATES_GUARD_BONUS + 4);
    expect(stats.blockGuard).toBe(8 + 12 + 8 + ARMOR_PLATES_BLOCK_BONUS);
    expect(stats.initiativeBonus).toBe(5 - 3 - 1);
    expect(stats.evasion).toBe(12 - 6 - 2);
    expect(stats.dodgeEvasion).toBe(25 - 6 - 2);
  });
});

// ---------------------------------------------------------------------------
// Unproficient
// ---------------------------------------------------------------------------

describe('unproficient armor/shield (rulebook "Proficiency")', () => {
  it('passes armorProficient through; derived stats apply guard -1 and evasion penalty +1', () => {
    const loadout = computeArmorLoadout({ armor: 'heavy', proficient: false });
    expect(loadout.armorProficient).toBe(false);
    expect(loadout.equipmentGuard).toBe(3); // raw profile values, penalty applied downstream
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(3 + 4 - 1);
    expect(stats.evasion).toBe(12 - (6 + 1));
    expect(stats.dodgeEvasion).toBe(25 - (6 + 1));
    expect(stats.initiativeBonus).toBe(2); // proficiency does not touch Initiative
  });

  it('defaults to proficient', () => {
    expect(computeArmorLoadout({ armor: 'light' }).armorProficient).toBe(true);
    expect(computeArmorLoadout({}).armorProficient).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Shield used as improvised weapon
// ---------------------------------------------------------------------------

describe('shield used as an improvised weapon', () => {
  it('plain shield: the +4 Block benefit is disabled; burden is still carried', () => {
    const loadout = computeArmorLoadout({ shield: 'shield', shieldUsedAsWeapon: true });
    expect(loadout.shieldBlockBonus).toBe(0);
    expect(loadout.burden).toBe(1);
    const stats = statsWith(loadout);
    expect(stats.blockGuard).toBe(8); // 2 x Toughness only
  });

  it('greatshield: Guard +1 and Block 8 disabled, negatives (-1 Initiative, -2 Evasion/Dodge) remain', () => {
    const loadout = computeArmorLoadout({ shield: 'greatshield', shieldUsedAsWeapon: true });
    expect(loadout.equipmentGuard).toBe(0);
    expect(loadout.armorBlockValue).toBe(0);
    expect(loadout.armorInitPenalty).toBe(1);
    expect(loadout.armorEvasionPenalty).toBe(2);
    expect(loadout.burden).toBe(2);
    const stats = statsWith(loadout);
    expect(stats.guard).toBe(4);
    expect(stats.initiativeBonus).toBe(4);
    expect(stats.evasion).toBe(10);
    expect(stats.dodgeEvasion).toBe(23);
    expect(stats.blockGuard).toBe(8);
  });

  it('benefit is active by default (shield +4 Block, greatshield +1 Guard/+8 Block)', () => {
    expect(computeArmorLoadout({ shield: 'shield' }).shieldBlockBonus).toBe(4);
    expect(computeArmorLoadout({ shield: 'greatshield' }).equipmentGuard).toBe(1);
    expect(computeArmorLoadout({ shield: 'greatshield' }).armorBlockValue).toBe(8);
  });
});

// ---------------------------------------------------------------------------
// Armor mods
// ---------------------------------------------------------------------------

describe('armor mod stacking ("each armor can only benefit from 1 modification")', () => {
  it('MAX_ARMOR_MODS is 1', () => {
    expect(MAX_ARMOR_MODS).toBe(1);
  });

  it('0 or 1 mods are valid', () => {
    expect(validateArmorModStacking([]).valid).toBe(true);
    expect(validateArmorModStacking([{ name: 'Sleek', points: 25 }]).valid).toBe(true);
  });

  it('a second mod is rejected with an error naming it', () => {
    const result = validateArmorModStacking([
      { name: 'Sleek', points: 25 },
      { name: 'Padded', points: 25 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].mod).toBe('Padded');
    expect(result.errors[0].index).toBe(1);
    expect(result.errors[0].message).toContain('1 modification');
  });

  it('Armor Plates are the exception: 1 mod + plates is valid, multiple plates are valid', () => {
    expect(
      validateArmorModStacking([
        { name: 'Armor Plates', points: 50, armorPlates: true },
        { name: 'Sleek', points: 25 },
      ]).valid,
    ).toBe(true);
    expect(
      validateArmorModStacking([
        { name: 'Armor Plates', points: 50, armorPlates: true },
        { name: 'Armor Plates', points: 50, armorPlates: true },
      ]).valid,
    ).toBe(true);
  });

  it('two mods + plates still rejects the second mod', () => {
    const result = validateArmorModStacking([
      { name: 'Armor Plates', points: 50, armorPlates: true },
      { name: 'Sleek', points: 25 },
      { name: 'Padded', points: 25 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors[0].mod).toBe('Padded');
  });
});

describe('Armor Plates in the loadout', () => {
  it('+1 Guard, +2 Block, +3 Burden each', () => {
    const loadout = computeArmorLoadout({ armor: 'medium', armorPlates: 1 });
    expect(loadout.equipmentGuard).toBe(2 + ARMOR_PLATES_GUARD_BONUS);
    expect(loadout.armorBlockValue).toBe(8 + ARMOR_PLATES_BLOCK_BONUS);
    expect(loadout.burden).toBe(2 + ARMOR_PLATES_BURDEN);
  });

  it('"the effect does not stack" with multiple plates; the burden does', () => {
    const one = computeArmorLoadout({ armor: 'medium', armorPlates: 1 });
    const two = computeArmorLoadout({ armor: 'medium', armorPlates: 2 });
    expect(two.equipmentGuard).toBe(one.equipmentGuard);
    expect(two.armorBlockValue).toBe(one.armorBlockValue);
    expect(two.burden).toBe(2 + 2 * ARMOR_PLATES_BURDEN);
  });

  it('"always requires an armor proficiency to have an effect" (burden still counts)', () => {
    const loadout = computeArmorLoadout({ armor: 'medium', armorPlates: 1, proficient: false });
    expect(loadout.equipmentGuard).toBe(2);
    expect(loadout.armorBlockValue).toBe(8);
    expect(loadout.burden).toBe(2 + ARMOR_PLATES_BURDEN);
  });

  it('works on regular clothing (no armor worn)', () => {
    const loadout = computeArmorLoadout({ armorPlates: 1 });
    expect(loadout.equipmentGuard).toBe(1);
    expect(loadout.armorBlockValue).toBe(2);
    expect(loadout.burden).toBe(ARMOR_PLATES_BURDEN);
  });
});

// ---------------------------------------------------------------------------
// Catalog item classification (H2-13/H2-14)
// ---------------------------------------------------------------------------

describe('classifyLyrianArmorItem — catalog naming (H2-13/H2-14)', () => {
  it('classifies the Photon Shield as a shield once engine-typed armor', () => {
    expect(classifyLyrianArmorItem({ name: 'Photon Shield', type: 'armor' }))
      .toEqual({ kind: 'shield', armorType: 'shield' });
    // The type guard keeps consumables out.
    expect(classifyLyrianArmorItem({ name: 'Shielding Potion', type: 'consumable' })).toBeNull();
  });

  it('classifies Armor Plates via the stamped seam or the catalog name', () => {
    expect(classifyLyrianArmorItem({ name: 'Armor Plates', type: 'armor' })).toEqual({ kind: 'plates' });
    // The misc-typed materialized row (H2-14) — the explicit armorType seam
    // resolves before the type guard.
    expect(classifyLyrianArmorItem({
      name: 'Armor Plates', type: 'misc', properties: { armorType: 'armor_plates' },
    })).toEqual({ kind: 'plates' });
  });

  it('counts equipped Armor Plates in the loadout (guard +1 / block +2 once, +3 burden each)', () => {
    const loadout = extractEquippedArmorLoadout([
      { equipped: true, item: { name: 'Armor (Medium)', type: 'armor' } },
      {
        equipped: true, quantity: 2,
        item: { name: 'Armor Plates', type: 'misc', properties: { armorType: 'armor_plates' } },
      },
    ]);
    expect(loadout.equipmentGuard).toBe(3);    // Medium 2 + plates 1 (once)
    expect(loadout.armorBlockValue).toBe(10);  // Medium 8 + plates 2 (once)
    expect(loadout.burden).toBe(8);            // Medium 2 + 2 plates x 3
  });
});

// ---------------------------------------------------------------------------
// AF-07 — extractEquippedArmorLoadout consults persisted armor proficiencies
// ---------------------------------------------------------------------------

describe('AF-07: extractEquippedArmorLoadout armor proficiencies', () => {
  const mediumArmor = [
    { equipped: true, item: { name: 'Armor (Medium)', type: 'armor' } },
  ];
  const shield = [
    { equipped: true, item: { name: 'Shield', type: 'armor' } },
  ];

  it('omitted (or empty) armorProficiencies stays proficient — backwards compatibility', () => {
    expect(extractEquippedArmorLoadout(mediumArmor).armorProficient).toBe(true);
    expect(extractEquippedArmorLoadout(mediumArmor, []).armorProficient).toBe(true);
  });

  it('a worn category named in the list stays proficient (case-insensitive / plural / qualified)', () => {
    expect(extractEquippedArmorLoadout(mediumArmor, ['MEDIUM']).armorProficient).toBe(true);
    expect(extractEquippedArmorLoadout(mediumArmor, ['Medium Armor']).armorProficient).toBe(true);
    expect(extractEquippedArmorLoadout(shield, ['shields']).armorProficient).toBe(true);
  });

  it('a non-proficient armor lowers guard by 1 and raises the evasion penalty by 1', () => {
    const loadout = extractEquippedArmorLoadout(mediumArmor, ['Light']);
    expect(loadout.armorProficient).toBe(false);

    const proficient = statsWith(extractEquippedArmorLoadout(mediumArmor, ['Medium']));
    const unproficient = statsWith(loadout);
    // Medium: equipment guard 2, evasion penalty 4; BASE_PC Toughness 4 / Agility 5.
    expect(proficient.guard).toBe(2 + 4);
    expect(unproficient.guard).toBe(2 + 4 - 1);
    expect(proficient.evasion).toBe(7 + 5 - 4);
    expect(unproficient.evasion).toBe(7 + 5 - (4 + 1));
    expect(unproficient.dodgeEvasion).toBe(20 + 5 - (4 + 1));
  });
});

// ---------------------------------------------------------------------------
// Modded item pricing
// ---------------------------------------------------------------------------

describe('modded item pricing (rulebook "Value of Modded Items")', () => {
  it('mod cost is 25 Clim per crafting point ("250c per 10cp, or 25c per 1cp")', () => {
    expect(MOD_COST_PER_POINT).toBe(25);
    expect(10 * MOD_COST_PER_POINT).toBe(250);
  });

  it('Medium Armor example = 6300 Clim', () => {
    // Medium Armor (1000c) + Iron Ingot (ignored) + Tamahagane Ingot (1050c)
    // + Sunfire Infusion 80cp (2000c) + 4000 Salachar units for Sunfire
    // polarity (2000c) + Berserker 10cp (250c).
    expect(
      calculateModdedItemPrice({
        baseCost: 1000,
        craftingPoints: 80 + 10,
        materialCost: 1050 + 2000,
      }),
    ).toBe(6300);
  });

  it('Set of Missiles example = 2925 Clim', () => {
    // Set of Missiles (500c) + Iron Ingot (ignored) + Dark Iron Ingot (550c)
    // + Alloying Dark Iron 15cp (375c) + Featherflight 35cp (875c)
    // + Momentum 25cp (625c).
    expect(
      calculateModdedItemPrice({
        baseCost: 500,
        craftingPoints: 15 + 35 + 25,
        materialCost: 550,
      }),
    ).toBe(2925);
  });

  it('alchemy mods: "the value of a mod is divided by 3", rounded down (10 point mod = 83c)', () => {
    expect(ALCHEMY_MOD_DIVISOR).toBe(3);
    expect(calculateModdedItemPrice({ baseCost: 0, craftingPoints: 10, alchemy: true })).toBe(83);
    expect(Math.floor((10 * MOD_COST_PER_POINT) / ALCHEMY_MOD_DIVISOR)).toBe(83);
  });

  it('materialCost defaults to 0 and base cost alone prices through', () => {
    expect(calculateModdedItemPrice({ baseCost: 500, craftingPoints: 0 })).toBe(500);
    expect(calculateModdedItemPrice({ baseCost: 500, craftingPoints: 30 })).toBe(500 + 750);
  });
});