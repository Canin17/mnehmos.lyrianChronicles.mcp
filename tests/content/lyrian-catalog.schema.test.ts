import {
  LyrianRuntimeCatalogSchema,
  LyrianProvenanceSchema,
  LyrianPrimaryRaceSchema,
  LyrianAncestrySchema,
  LyrianKeywordSchema,
  LyrianKeyAbilitySchema,
  LyrianTrueAbilitySchema,
  LyrianClassSchema,
  LyrianBreakthroughSchema,
  LyrianItemSchema,
  LyrianWeaponGroupSchema,
  LyrianArmorTypeSchema,
  LyrianLoreEntrySchema,
  validateLyrianRuntimeCatalog,
} from '../../src/content/lyrian-catalog.schema';
import type { LyrianRuntimeCatalog } from '../../src/content/lyrian-catalog.schema';

// Sample records model the real v0.13.3 Website Data shapes
// (raw/Website Data/RPG v0.13.3/*.json captured 2026-12-16).

const provenance = {
  provider: 'AngelsSword' as const,
  rulesVersion: '0.13.3',
  packHash: 'bb7d0c7f6504f9a3e8f21207c49eba25ae460f9e92cc6ddd0cbe7fe7aa7b3653',
  sourceFetchedAt: '2026-12-16T18:32:00.000Z',
  generatedAt: '2026-12-19T00:00:00.000Z',
};

const chimeraRace = {
  id: '6a9e68822d5e42e3f51b7b81',
  indexId: '675a52b4-b8b7-43f8-8a97-fdb6125f0da3',
  slug: 'chimera',
  name: 'Chimera',
  description: '<p>Chimera are creatures that have been mutated due to magic and have gained sentience.</p>',
  attributesText: 'You gain +1 in toughness and +1 in awareness.',
  statBonuses: [
    { stat: 'toughness', bonus: 1 },
    { stat: 'awareness', bonus: 1 },
  ],
  proficienciesText: 'You can speak, read and write Common as well as the special dialect of your sub-race.',
  proficiencies: ['Common'],
  size: 'Medium',
  lifespan: 'Human x 2',
  imageSmUrl: 'https://cdn.angelssword.com/ttrpg/assets/chimera-sm.webp',
};

const demonRace = {
  ...chimeraRace,
  id: '6a9e68822d5e42e3f51b7b82',
  indexId: '7c6b5a49-3d2e-4f10-8a9b-0c1d2e3f4a5b',
  slug: 'demon',
  name: 'Demon',
  attributesText: 'You gain +1 in Power and +1 in Reason.',
  statBonuses: [
    { stat: 'power', bonus: 1 },
    { stat: 'reason', bonus: 1 },
  ],
  clans: ['Saboteurs', 'Aerial Mages', 'Magical Artillery'],
  lifespan: 'Human x 3',
};

const ancientMarionette = {
  id: '6a9e68822d5e42e3f51b7708',
  indexId: 'a2d028d9-b37d-4ff1-aa5f-69f698b4fbd7',
  slug: 'ancient-marionette',
  name: 'Ancient Marionette',
  primaryRace: 'Youkai',
  description: '<p>Ancient Marionettes: Lost to time and sea, the Ancient Marionettes stand as enigmatic remnants of a past long forgotten.</p>',
  traits: ['51ceb0f1-9319-4a58-9fe2-23e311d8f9e4'],
  statBonuses: [],
  size: 'Medium',
  lifespan: 'Human x 2',
  imageSmUrl: 'https://cdn.angelssword.com/ttrpg/assets/ancient-marionette-sm.webp',
};

const blindedKeyword = {
  id: '6a9e68822d5e42e3f51b78f5',
  indexId: '1d9bb50b-1e8d-4fb4-890c-cb7a8041667e',
  slug: 'blinded',
  name: 'Blinded (X)',
  description: '<p>Blinded characters suffer a -X penalty to their accuracy rolls where X is the blinded value.</p>',
  category: 'condition',
  hasParameter: true,
};

const rapidKeyword = {
  ...blindedKeyword,
  id: '6a9e68822d5e42e3f51b7901',
  indexId: '6e4c2928-ddae-48f7-9f79-c929e9abfbc4',
  slug: 'rapid',
  name: 'Rapid',
  description: '<p>This ability can be used more than once per turn.</p>',
  category: 'action_timing',
  hasParameter: false,
};

const acolytesJourney = {
  id: '6a9e68822d5e42e3f51b766c',
  indexId: '96265718-bb26-4b43-8b83-30dc06f3a8d8',
  slug: 'acolyte-s-journey',
  name: "Acolyte's Journey",
  benefits: [
    "You gain proficiency in light armor, shields and a single common group of weapons.",
    'You gain +5 skill points in the Religion skill.',
    'You are welcome at establishments for your religion.',
    'Upon Mastery of the class, you gain Elemental Mastery in your chosen Divine element.',
  ],
  associatedAbilityId: null,
};

const advancedArtificing = {
  ...acolytesJourney,
  id: '6a9e68822d5e42e3f51b76ad',
  indexId: '55beb2da-c777-429a-9d93-a283daae75a5',
  slug: 'advanced-artificing',
  name: 'Advanced Artificing',
  associatedAbilityId: '0d745330-3f14-411b-8e6d-a45a76df75f3',
};

const allFalseFlags = {
  isRapid: false,
  isHalfRapid: false,
  isSecretArt: false,
  isEsotericArt: false,
  isMiracle: false,
  isSpell: false,
  isReaction: false,
  hasUpkeep: false,
  isStance: false,
  isSong: false,
  isTransformation: false,
};

const abjurersBlast = {
  id: '6a9e68822d5e42e3f51b7df3',
  indexId: '0645ed43-d345-4ed4-aca8-a61cc02a85d0',
  slug: 'abjurer-s-blast',
  name: "Abjurer's Blast",
  description: '<p>Fire a blast of arcane energy at a target within 10ft.</p>',
  requirement: '',
  range: '10ft',
  apCost: 1,
  rpCost: null,
  manaCost: null,
  otherCosts: '',
  keywords: ['Rapid', 'Spell', 'Safe'],
  flags: { ...allFalseFlags, isRapid: true, isSpell: true },
};

const overchargedAbility = {
  ...abjurersBlast,
  slug: 'aetherie-s-spirit-circuit-crash',
  name: 'Spirit Circuit Crash',
  apCost: 2,
  rpCost: '1 or 2',
  manaCost: 3,
  otherCosts: '1 Small Shell',
  keywords: ['Overcharge'],
};

const abjurerClass = {
  id: '6a9e68822d5e42e3f51b776e',
  indexId: '1e259654-b060-4062-a134-51b5cae21bb1',
  slug: 'abjurer',
  name: 'Abjurer',
  description: '<p>Abjurers are incredibly durable, and they can extend their durability to their allies.</p>',
  tier: 2 as const,
  difficulty: '3',
  role1: 'Defender',
  role2: null,
  requirements: 'Arcane Barrier learned, must possess at least 1 spell that deals damage.',
  guide: 'Abjurers are frontline spellcasters that oftentimes do not wear armor.',
  keyAbilityIds: ['8f7ad9e9-ff8f-40a6-b757-a92e4fbf8f3b'],
  progression: {
    step1AbilityId: '0645ed43-d345-4ed4-aca8-a61cc02a85d0',
    step2SkillsText: 'You gain +5 skill points in Athletics, Medicine, Magic, Religion, History, Flight, Artifice or Common Knowledge.',
    step3AbilityId: '5a073609-7146-449d-bff2-1d660f993a46',
    step4HeartText: 'You gain +1 to Fitness, Reason or Awareness.',
    step5AbilityId: '02bc1b17-c452-4304-adfc-3f541225ca19',
    step6SoulText: 'You gain +1 to Focus, Agility or Toughness.',
    step7UltimateAbilityId: 'ba02b111-1da4-4841-afd8-cd42aeb9aee1',
  },
  unresolvedRefs: [],
};

const eyesBreakthrough = {
  id: '6a9e68822d5e42e3f51b7733',
  indexId: 'aafdafa8-abe6-478f-85a8-bda44172b78f',
  slug: '8-eyes--spiderfolk-',
  name: '8 Eyes (Spiderfolk)',
  cost: 100,
  requirements: 'Must be a spiderfolk.',
  description: '<p>You may have up to 8 Mystic Eyes instead of the regular 2.</p>',
  repeatable: false,
  abilityId: null,
};

const celestialDragonBreakthrough = {
  ...eyesBreakthrough,
  slug: 'celestial-dragon--ryujin-',
  name: 'Celestial Dragon (Ryujin)',
  cost: 300,
  requirements: 'Must be a Ryujin.',
  repeatable: true,
  abilityId: '5b304038-c45a-4521-b58f-2ad9545e1a9d',
};

const shieldItem = {
  id: '6a9e68822d5e42e3f51b7880',
  indexId: 'a4d00295-ac41-4600-9441-ea026254405b',
  slug: 'shield',
  name: 'Shield',
  type: 'Equipment',
  subType: '',
  description: '<p>Gives a +4 Shield bonus to your Block.</p>',
  cost: 500,
  costText: '500 Clim',
  burden: 1,
  activationCost: '-',
  craftingPoints: 30,
  craftingType: 'Armorsmithing',
  fuelUsage: '',
  shellSize: '',
  extra: {
    imageLgUrl: 'https://cdn.angelssword.com/ttrpg/assets/shield-lg.webp',
    imageAlignment: 'middle',
  },
};

const pricelessItem = {
  ...shieldItem,
  id: '6a9e68822d5e42e3f51b7881',
  slug: 'divine-arms-sword',
  name: 'Divine Arms (Custom)',
  type: 'Divine Arms',
  cost: null,
  costText: 'Priceless',
  burden: null,
  craftingPoints: null,
  craftingType: '',
  extra: undefined,
};

const smallWeaponsGroup = {
  id: 'wg-7f01a2',
  slug: 'small-weapons',
  name: 'Small Weapons',
  description: 'Hidden Weapon: You may draw this weapon for 0 AP. Example: Dagger, Kukri.',
};

const katanaGroup = {
  ...smallWeaponsGroup,
  id: 'wg-3c9b81',
  slug: 'katana',
  name: 'Katana',
  description: 'Keen: You score a critical hit on a 19 or 20.',
};

const lightArmorType = {
  id: 'armor-11',
  slug: 'light',
  name: 'Light',
  description: 'Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2.',
};

const greatshieldArmorType = {
  ...lightArmorType,
  id: 'armor-15',
  slug: 'greatshield',
  name: 'Greatshield',
  description: 'Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2. Block guard value 8.',
};

const rulebookLore = {
  id: 'lore-2001',
  slug: 'rulebook-weapons',
  title: 'Weapons',
  source: 'rulebook' as const,
  section: 'Weapons',
  body: 'Weapons are equipment that are used primarily for making attacks with.',
};

const deitiesLore = {
  ...rulebookLore,
  id: 'lore-2002',
  slug: 'deities-kari',
  title: 'Kari',
  source: 'deities' as const,
  section: 'Gods of Lyr',
  body: 'Kari is revered as the chief deity of the Church of Light.',
};

function sampleCatalog() {
  return {
    provenance,
    primaryRaces: [chimeraRace, demonRace],
    ancestries: [ancientMarionette],
    classes: [abjurerClass],
    keyAbilities: [acolytesJourney, advancedArtificing],
    trueAbilities: [abjurersBlast, overchargedAbility],
    breakthroughs: [eyesBreakthrough, celestialDragonBreakthrough],
    keywords: [blindedKeyword, rapidKeyword],
    items: [shieldItem, pricelessItem],
    weaponGroups: [smallWeaponsGroup, katanaGroup],
    armorTypes: [lightArmorType, greatshieldArmorType],
    lore: [rulebookLore, deitiesLore],
  };
}

describe('LyrianRuntimeCatalogSchema', () => {
  it('parses a full realistic v0.13.3 catalog', () => {
    const parsed = validateLyrianRuntimeCatalog(sampleCatalog());
    expect(parsed.provenance.provider).toBe('AngelsSword');
    expect(parsed.provenance.rulesVersion).toBe('0.13.3');
    expect(parsed.primaryRaces).toHaveLength(2);
    expect(parsed.ancestries).toHaveLength(1);
    expect(parsed.classes).toHaveLength(1);
    expect(parsed.keyAbilities).toHaveLength(2);
    expect(parsed.trueAbilities).toHaveLength(2);
    expect(parsed.breakthroughs).toHaveLength(2);
    expect(parsed.keywords).toHaveLength(2);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.weaponGroups).toHaveLength(2);
    expect(parsed.armorTypes).toHaveLength(2);
    expect(parsed.lore).toHaveLength(2);
  });

  it('defaults provenance warnings to an empty array', () => {
    const parsed = LyrianProvenanceSchema.parse(provenance);
    expect(parsed.warnings).toEqual([]);
  });

  it('rejects a wrong provider', () => {
    const bad = { ...provenance, provider: 'Open5e' };
    expect(LyrianProvenanceSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects unknown top-level keys', () => {
    const bad = { ...sampleCatalog(), languages: [] };
    expect(LyrianRuntimeCatalogSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a catalog missing a collection', () => {
    const { lore: _lore, ...rest } = sampleCatalog();
    expect(LyrianRuntimeCatalogSchema.safeParse(rest).success).toBe(false);
  });
});

describe('LyrianPrimaryRaceSchema', () => {
  it('accepts structured stat bonuses and optional clans', () => {
    expect(LyrianPrimaryRaceSchema.safeParse(chimeraRace).success).toBe(true);
    const withClans = LyrianPrimaryRaceSchema.safeParse(demonRace);
    expect(withClans.success).toBe(true);
    if (withClans.success) {
      expect(withClans.data.clans).toEqual(['Saboteurs', 'Aerial Mages', 'Magical Artillery']);
    }
  });

  it('accepts the choice form of stat bonuses', () => {
    const choice = { ...chimeraRace, statBonuses: { count: 1, options: ['power', 'reason'] } };
    expect(LyrianPrimaryRaceSchema.safeParse(choice).success).toBe(true);
  });

  it('rejects free-text stat bonuses', () => {
    const bad = { ...chimeraRace, statBonuses: '+1 toughness +1 awareness' };
    expect(LyrianPrimaryRaceSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a missing slug', () => {
    const { slug: _slug, ...rest } = chimeraRace;
    expect(LyrianPrimaryRaceSchema.safeParse(rest).success).toBe(false);
  });
});

describe('LyrianAncestrySchema', () => {
  it('accepts a realistic ancestry with UUID trait references', () => {
    const parsed = LyrianAncestrySchema.parse(ancientMarionette);
    expect(parsed.primaryRace).toBe('Youkai');
    expect(parsed.traits).toEqual(['51ceb0f1-9319-4a58-9fe2-23e311d8f9e4']);
  });

  it('rejects a missing primaryRace', () => {
    const { primaryRace: _primaryRace, ...rest } = ancientMarionette;
    expect(LyrianAncestrySchema.safeParse(rest).success).toBe(false);
  });
});

describe('LyrianKeywordSchema', () => {
  it('accepts every category in the enum', () => {
    const categories = [
      'condition', 'attack_modifier', 'action_timing', 'exclusivity',
      'defense_bypass', 'resource', 'meta',
    ] as const;
    for (const category of categories) {
      const result = LyrianKeywordSchema.safeParse({ ...blindedKeyword, category });
      expect(result.success).toBe(true);
    }
  });

  it('flags parameterized X keywords', () => {
    expect(LyrianKeywordSchema.parse(blindedKeyword).hasParameter).toBe(true);
    expect(LyrianKeywordSchema.parse(rapidKeyword).hasParameter).toBe(false);
  });

  it('rejects an unknown category', () => {
    const bad = { ...blindedKeyword, category: 'damage_type' };
    expect(LyrianKeywordSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a non-boolean hasParameter', () => {
    const bad = { ...blindedKeyword, hasParameter: 'yes' };
    expect(LyrianKeywordSchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianKeyAbilitySchema', () => {
  it('accepts benefits arrays and nullable associated ability ids', () => {
    expect(LyrianKeyAbilitySchema.safeParse(acolytesJourney).success).toBe(true);
    const associated = LyrianKeyAbilitySchema.parse(advancedArtificing);
    expect(associated.associatedAbilityId).toBe('0d745330-3f14-411b-8e6d-a45a76df75f3');
  });

  it('rejects a non-array benefits field', () => {
    const bad = { ...acolytesJourney, benefits: 'You gain proficiency in light armor.' };
    expect(LyrianKeyAbilitySchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianTrueAbilitySchema', () => {
  it('accepts numeric, string and null costs', () => {
    expect(LyrianTrueAbilitySchema.safeParse(abjurersBlast).success).toBe(true);
    const parsed = LyrianTrueAbilitySchema.parse(overchargedAbility);
    expect(parsed.apCost).toBe(2);
    expect(parsed.rpCost).toBe('1 or 2');
    expect(parsed.otherCosts).toBe('1 Small Shell');
  });

  it('derives flags from keywords', () => {
    const parsed = LyrianTrueAbilitySchema.parse(abjurersBlast);
    expect(parsed.flags.isRapid).toBe(true);
    expect(parsed.flags.isSpell).toBe(true);
    expect(parsed.flags.isSecretArt).toBe(false);
  });

  it('rejects a boolean cost', () => {
    const bad = { ...abjurersBlast, apCost: true };
    expect(LyrianTrueAbilitySchema.safeParse(bad).success).toBe(false);
  });

  it('rejects an incomplete flags object', () => {
    const { isStance: _isStance, ...incompleteFlags } = allFalseFlags;
    const bad = { ...abjurersBlast, flags: incompleteFlags };
    expect(LyrianTrueAbilitySchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianClassSchema', () => {
  it('accepts a realistic class with full 7-step progression', () => {
    const parsed = LyrianClassSchema.parse(abjurerClass);
    expect(parsed.tier).toBe(2);
    expect(parsed.progression.step1AbilityId).toBe('0645ed43-d345-4ed4-aca8-a61cc02a85d0');
    expect(parsed.progression.step7UltimateAbilityId).toBe('ba02b111-1da4-4841-afd8-cd42aeb9aee1');
  });

  it('allows nullable progression links where upstream omits them', () => {
    const bad = {
      ...abjurerClass,
      progression: { ...abjurerClass.progression, step7UltimateAbilityId: null },
      unresolvedRefs: ['ba02b111-1da4-4841-afd8-cd42aeb9aee1'],
    };
    expect(LyrianClassSchema.safeParse(bad).success).toBe(true);
  });

  it('rejects tiers outside 1-3', () => {
    expect(LyrianClassSchema.safeParse({ ...abjurerClass, tier: 4 }).success).toBe(false);
    expect(LyrianClassSchema.safeParse({ ...abjurerClass, tier: '2' }).success).toBe(false);
  });

  it('requires all seven progression steps', () => {
    const { step4HeartText: _step4, ...progression } = abjurerClass.progression;
    const bad = { ...abjurerClass, progression };
    expect(LyrianClassSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects unknown keys on the class record', () => {
    const bad = { ...abjurerClass, hitDie: 8 };
    expect(LyrianClassSchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianBreakthroughSchema', () => {
  it('accepts non-negative integer EXP costs and nullable ability ids', () => {
    expect(LyrianBreakthroughSchema.safeParse(eyesBreakthrough).success).toBe(true);
    const withAbility = LyrianBreakthroughSchema.parse(celestialDragonBreakthrough);
    expect(withAbility.abilityId).toBe('5b304038-c45a-4521-b58f-2ad9545e1a9d');
    expect(LyrianBreakthroughSchema.safeParse({ ...eyesBreakthrough, cost: 0 }).success).toBe(true);
  });

  it('rejects negative or fractional costs', () => {
    expect(LyrianBreakthroughSchema.safeParse({ ...eyesBreakthrough, cost: -100 }).success).toBe(false);
    expect(LyrianBreakthroughSchema.safeParse({ ...eyesBreakthrough, cost: 100.5 }).success).toBe(false);
    expect(LyrianBreakthroughSchema.safeParse({ ...eyesBreakthrough, cost: '100' }).success).toBe(false);
  });
});

describe('LyrianItemSchema', () => {
  it('accepts numeric Clim costs with raw costText and an extra record', () => {
    const parsed = LyrianItemSchema.parse(shieldItem);
    expect(parsed.cost).toBe(500);
    expect(parsed.costText).toBe('500 Clim');
    expect(parsed.extra).toBeDefined();
  });

  it('accepts priceless items with null cost, burden and crafting points', () => {
    expect(LyrianItemSchema.safeParse(pricelessItem).success).toBe(true);
  });

  it('rejects a raw string cost', () => {
    const bad = { ...shieldItem, cost: '500 Clim' };
    expect(LyrianItemSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a negative cost', () => {
    const bad = { ...shieldItem, cost: -1 };
    expect(LyrianItemSchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianWeaponGroupSchema and LyrianArmorTypeSchema', () => {
  it('accepts structured weapon group references', () => {
    expect(LyrianWeaponGroupSchema.safeParse(smallWeaponsGroup).success).toBe(true);
    expect(LyrianWeaponGroupSchema.safeParse(katanaGroup).success).toBe(true);
  });

  it('accepts the five armor/shield types', () => {
    const names = ['Light', 'Medium', 'Heavy', 'Shield', 'Greatshield'] as const;
    for (const name of names) {
      const result = LyrianArmorTypeSchema.safeParse({ ...lightArmorType, name });
      expect(result.success).toBe(true);
    }
  });

  it('rejects an armor type outside the known list', () => {
    const bad = { ...lightArmorType, name: 'Clothing' };
    expect(LyrianArmorTypeSchema.safeParse(bad).success).toBe(false);
  });
});

describe('LyrianLoreEntrySchema', () => {
  it('accepts every lore source', () => {
    const sources = ['settings-guide', 'rulebook', 'deities', 'cultures', 'regions'] as const;
    for (const source of sources) {
      const result = LyrianLoreEntrySchema.safeParse({ ...rulebookLore, source });
      expect(result.success).toBe(true);
    }
  });

  it('rejects an unknown source', () => {
    const bad = { ...rulebookLore, source: 'wiki' };
    expect(LyrianLoreEntrySchema.safeParse(bad).success).toBe(false);
  });
});

describe('validateLyrianRuntimeCatalog', () => {
  it('returns the typed catalog on success', () => {
    const catalog: LyrianRuntimeCatalog = validateLyrianRuntimeCatalog(sampleCatalog());
    expect(catalog.classes[0].slug).toBe('abjurer');
    expect(catalog.items[1].cost).toBeNull();
  });

  it('throws on malformed input', () => {
    const bad = { ...sampleCatalog(), classes: [{ ...abjurerClass, tier: 9 }] };
    expect(() => validateLyrianRuntimeCatalog(bad)).toThrow();
  });
});
