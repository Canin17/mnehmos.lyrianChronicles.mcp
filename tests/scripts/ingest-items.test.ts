/**
 * Tests for scripts/lib/ingest-items.mjs (P1.8).
 *
 * The corpus block runs against the real v0.13.3 website export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/*.json") and
 * self-skips when the wiki checkout is absent (CI only checks out the repo).
 * The synthetic block builds a minimal source dir — items, details and a
 * small rulebook — so joining, parsing, sentinel handling and rulebook
 * extraction are exercised even without the corpus.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestItems } from '../../scripts/lib/ingest-items.mjs';
import { decodeLyrianText, isLikelyBase64Html } from '../../scripts/lib/lyrian-decode.mjs';
import {
  LyrianArmorTypeSchema,
  LyrianItemSchema,
  LyrianWeaponGroupSchema,
} from '../../src/content/lyrian-catalog.schema';

const SOURCE_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';

const CORPUS_FILES = ['items.json', 'item-details.json', 'rulebook.json'];
const corpusAvailable =
  existsSync(SOURCE_DIR) && CORPUS_FILES.every((file) => existsSync(join(SOURCE_DIR, file)));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

type RawRecord = Record<string, string | undefined>;

function readCorpusJson(name: string): unknown {
  return JSON.parse(readFileSync(join(SOURCE_DIR, name), 'utf-8'));
}

// --- Real v0.13.3 corpus ----------------------------------------------------

corpusDescribe('ingestItems — real v0.13.3 corpus', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!corpusAvailable) return;
  const { items, weaponGroups, armorTypes, warnings } = ingestItems(SOURCE_DIR);
  const rawItems = readCorpusJson('items.json') as Array<RawRecord>;
  const rawDetails = readCorpusJson('item-details.json') as Record<string, RawRecord>;
  const rawItemById = new Map(rawItems.map((it) => [it.itemId as string, it]));
  const ingestedBySlug = new Map(items.map((it) => [it.slug, it]));

  it('ingests all 208 items across the 9 Lyrian types', () => {
    expect(items).toHaveLength(208);
    const byType: Record<string, number> = {};
    for (const item of items) byType[item.type] = (byType[item.type] ?? 0) + 1;
    expect(byType).toEqual({
      'Adventuring Essentials': 17,
      Alchemy: 58,
      Artifice: 49,
      'Astra Relic': 2,
      Crafting: 14,
      'Divine Arms': 1,
      Equipment: 58,
      Mount: 8,
      Talisman: 1,
    });
  });

  it('preserves every item name, type and subType exactly', () => {
    const subTypes = new Set<string>();
    for (const item of items) {
      const raw = rawItemById.get(item.slug)!;
      expect(item.name).toBe(raw.name);
      expect(item.type).toBe(raw.type);
      expect(item.subType).toBe(raw.subType);
      subTypes.add(item.subType);
    }
    // Mount/Talisman/Crafting/Equipment carry the empty subType upstream.
    expect(subTypes.size).toBe(22);
  });

  it('validates every item against LyrianItemSchema', () => {
    for (const item of items) {
      const result = LyrianItemSchema.safeParse(item);
      expect(result.success, `${item.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it('parses Clim costs and keeps the raw costText', () => {
    let numeric = 0;
    for (const item of items) {
      const rawCost = ((rawItemById.get(item.slug)!.cost ?? '') as string).trim();
      expect(item.costText).toBe(rawCost);
      const match = rawCost.match(/^(\d+)/);
      if (match) {
        expect(item.cost).toBe(Number(match[1]));
        numeric += 1;
      } else {
        expect(item.cost).toBeNull();
      }
    }
    // 208 - ('' 14, '-' 2, 'Varies' 1, 'Original Weapon + N' 2)
    expect(numeric).toBe(189);

    // Unit variants: 'Clim', lowercase 'clim', 'c' suffix, tiered '2000/4000/...'.
    expect(ingestedBySlug.get('armor--light-')!.cost).toBe(500);
    expect(ingestedBySlug.get('isona-poison')!.cost).toBe(700);
    expect(ingestedBySlug.get('shell-converter')!.cost).toBe(500);
    expect(ingestedBySlug.get('stone-serpent-s-kiss')!.cost).toBe(1000);
    expect(ingestedBySlug.get('memory-bubble')!.cost).toBe(2000);
    expect(ingestedBySlug.get('memory-bubble')!.costText).toBe('2000/4000/10000 Clim');
    // Non-numeric upstream values stay visible via costText.
    expect(ingestedBySlug.get('blacksmithing-materials')!.cost).toBeNull();
    expect(ingestedBySlug.get('blacksmithing-materials')!.costText).toBe('Varies');
    expect(ingestedBySlug.get('refractor-gun')!.cost).toBeNull();
    expect(ingestedBySlug.get('refractor-gun')!.costText).toBe('Original Weapon + 1000');
  });

  it('parses burden and craftingPoints numbers, nulling sentinels and quirks', () => {
    let burdenNumeric = 0;
    let craftingNumeric = 0;
    for (const item of items) {
      const raw = rawDetails[item.slug];
      const rawBurden = (raw.burden ?? '').trim();
      if (/^\d+/.test(rawBurden)) burdenNumeric += 1;
      expect(item.burden).toBe(/^\d+/.test(rawBurden) ? Number(rawBurden) : null);

      const rawPoints = raw.craftingPoints;
      const text = (rawPoints ?? '').trim();
      if (rawPoints !== undefined && /^\d+/.test(text)) craftingNumeric += 1;
      expect(item.craftingPoints).toBe(rawPoints !== undefined && /^\d+/.test(text) ? Number(text) : null);
    }
    expect(burdenNumeric).toBe(189);
    expect(craftingNumeric).toBe(162);

    expect(ingestedBySlug.get('armor--light-')!.burden).toBe(1);
    expect(ingestedBySlug.get('armor--light-')!.craftingPoints).toBe(30);
    // Quirks surface as warnings instead of numbers.
    expect(ingestedBySlug.get('aetherie-sensory-station')!.craftingPoints).toBeNull(); // 'lol'
    expect(ingestedBySlug.get('long-distance-communications-array')!.craftingPoints).toBeNull(); // 'No'
    expect(ingestedBySlug.get('blacksmithing-materials')!.craftingPoints).toBeNull(); // '-'
    expect(ingestedBySlug.get('aetherie-sensory-station')!.burden).toBeNull(); // '--'
  });

  it('normalizes string fields: sentinels to empty, shell sizes to S/M/L', () => {
    const counts = (field: 'activationCost' | 'craftingType' | 'fuelUsage' | 'shellSize') => {
      const tally: Record<string, number> = {};
      for (const item of items) tally[item[field]] = (tally[item[field]] ?? 0) + 1;
      return tally;
    };
    // '' / '-' / '--' collapse to ''; real values stay verbatim.
    expect(counts('activationCost')['']).toBe(115);
    expect(counts('activationCost')['1 AP']).toBe(52);
    expect(counts('craftingType')['']).toBe(44);
    expect(counts('craftingType').Alchemy).toBe(58);
    expect(counts('fuelUsage')['']).toBe(167);
    expect(counts('fuelUsage')['1 shell per use']).toBe(9);
    // Shell sizes: word forms normalize, sentinels collapse.
    expect(counts('shellSize')['']).toBe(165);
    expect(counts('shellSize').S).toBe(35);
    expect(counts('shellSize').M).toBe(7); // 'M' x6 + 'Medium' x1
    expect(counts('shellSize').L).toBe(1);
    expect(ingestedBySlug.get('aetherie-sensory-station')!.shellSize).toBe('M');
    expect(ingestedBySlug.get('long-distance-communications-array')!.shellSize).toBe('L');
  });

  it('decodes every Base64 HTML description', () => {
    // Sanity: the raw exports really are encoded, so decoding is not a no-op.
    for (const raw of Object.values(rawDetails)) {
      expect(isLikelyBase64Html(raw.description)).toBe(true);
    }
    for (const item of items) {
      expect(item.description.length).toBeGreaterThan(0);
      expect(isLikelyBase64Html(item.description)).toBe(false);
      // decodeLyrianText is idempotent.
      expect(decodeLyrianText(item.description)).toBe(item.description);
    }
    expect(ingestedBySlug.get('shield')!.description).toContain('Gives a +4 Shield bonus to your Block');
    expect(ingestedBySlug.get('adjustable-lens-refractor-gun')!.description).toContain(
      'artifice gun with cartridges'
    );
  });

  it('keeps item image URLs in the schema extra record', () => {
    let kept = 0;
    for (const item of items) {
      const raw = rawDetails[item.slug];
      if (raw.imageSmUrl) {
        expect(item.extra?.imageSmUrl).toBe(raw.imageSmUrl);
        kept += 1;
      }
    }
    expect(kept).toBeGreaterThan(0);
  });

  it('emits the 5 canonical weapon groups from the rulebook', () => {
    expect(weaponGroups.map((g) => g.slug)).toEqual([
      'melee-weapons',
      'ranged-weapons',
      'specialized-weapons',
      'channeling-weapons',
      'artisan-weapons',
    ]);
    expect(weaponGroups.map((g) => g.name)).toEqual([
      'Melee Weapons',
      'Ranged Weapons',
      'Specialized Weapons',
      'Channeling Weapons',
      'Artisan Weapons',
    ]);
    for (const group of weaponGroups) {
      // Derived records have no upstream Mongo id: id mirrors the slug.
      expect(group.id).toBe(group.slug);
      const result = LyrianWeaponGroupSchema.safeParse(group);
      expect(result.success, `${group.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
    const bySlug = new Map(weaponGroups.map((g) => [g.slug, g]));
    expect(bySlug.get('melee-weapons')!.description).toContain('Hidden Weapon');
    expect(bySlug.get('melee-weapons')!.description).toContain('Twin Strike');
    expect(bySlug.get('ranged-weapons')!.description).toContain('High Ground');
    expect(bySlug.get('ranged-weapons')!.description).toContain('Giant Killer');
    expect(bySlug.get('specialized-weapons')!.description).toContain('not commonly used by people');
    expect(bySlug.get('specialized-weapons')!.description).toContain('Snipe');
    expect(bySlug.get('channeling-weapons')!.description).toContain('Magic Blast');
    expect(bySlug.get('artisan-weapons')!.description).toContain('Sweeping Arc');
    expect(bySlug.get('artisan-weapons')!.description).toContain("Smith's Hammer");
  });

  it('emits the 5 armor types with exact Guard/Block/Init/Evasion/Burden values', () => {
    expect(armorTypes.map((t) => t.slug)).toEqual(['light', 'medium', 'heavy', 'shield', 'greatshield']);
    expect(armorTypes.map((t) => t.name)).toEqual(['Light', 'Medium', 'Heavy', 'Shield', 'Greatshield']);
    for (const armor of armorTypes) {
      expect(armor.id).toBe(armor.slug);
      const result = LyrianArmorTypeSchema.safeParse(armor);
      expect(result.success, `${armor.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
    const bySlug = new Map(armorTypes.map((t) => [t.slug, t]));
    expect(bySlug.get('light')!.description).toContain('Increases your Guard by 1');
    expect(bySlug.get('light')!.description).toContain('reduces your Initiative by 1');
    expect(bySlug.get('light')!.description).toContain('Evasion and Dodge by 2');
    expect(bySlug.get('light')!.description).toContain('increased to 4');
    expect(bySlug.get('light')!.description).toContain('Example: Leather armor');
    expect(bySlug.get('light')!.description).toContain('Burden: 1');
    expect(bySlug.get('medium')!.description).toContain('Increases your Guard by 2');
    expect(bySlug.get('medium')!.description).toContain('Initiative by 2');
    expect(bySlug.get('medium')!.description).toContain('Evasion and Dodge by 4');
    expect(bySlug.get('medium')!.description).toContain('increased to 8');
    expect(bySlug.get('medium')!.description).toContain('Burden: 2');
    expect(bySlug.get('heavy')!.description).toContain('Increases your Guard by 3');
    expect(bySlug.get('heavy')!.description).toContain('Initiative by 3');
    expect(bySlug.get('heavy')!.description).toContain('Evasion and Dodge by 6');
    expect(bySlug.get('heavy')!.description).toContain('increased to 12');
    expect(bySlug.get('heavy')!.description).toContain('Burden: 3');
    expect(bySlug.get('shield')!.description).toContain('Increase your Guard by 4 when using the Block action');
    expect(bySlug.get('shield')!.description).toContain('Burden: 1');
    expect(bySlug.get('greatshield')!.description).toContain('Increases your Guard by 1');
    expect(bySlug.get('greatshield')!.description).toContain('Initiative by 1');
    expect(bySlug.get('greatshield')!.description).toContain('Evasion and Dodge by 2');
    expect(bySlug.get('greatshield')!.description).toContain('increased to 8');
    expect(bySlug.get('greatshield')!.description).toContain('Burden: 2');
  });

  it('surfaces the 6 unparseable upstream values as warnings', () => {
    expect(warnings).toEqual([
      'items adjustable-lens-refractor-gun: unparseable cost "Original Weapon + 3000"',
      'items adjustable-lens-refractor-gun: unparseable burden "Original Weapon"',
      'items aetherie-sensory-station: unparseable craftingPoints "lol"',
      'items long-distance-communications-array: unparseable craftingPoints "No"',
      'items refractor-gun: unparseable cost "Original Weapon + 1000"',
      'items refractor-gun: unparseable burden "Original Weapon"',
    ]);
  });

  it('is deterministic across runs', () => {
    expect(ingestItems(SOURCE_DIR)).toEqual({ items, weaponGroups, armorTypes, warnings });
  });
});

// --- Synthetic source: join, sentinels, quirks, rulebook --------------------

describe('ingestItems — synthetic source', () => {
  const dir = join(tmpdir(), 'lyrian-ingest-items-test');
  const b64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

  const ITEMS = [
    {
      id: '6a9e68822d5e42e3f51b7801',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      itemId: 'test-sword',
      name: 'Test Sword',
      type: 'Equipment',
      subType: 'Weapon',
      cost: '100 Clim',
      imageSmUrl: 'https://cdn.example/sword.webp',
    },
    {
      id: '6a9e68822d5e42e3f51b7802',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaab',
      itemId: 'test-kit',
      name: 'Test Kit',
      type: 'Adventuring Essentials',
      subType: 'Kit',
      cost: '-',
      imageSmUrl: '',
    },
    {
      id: '6a9e68822d5e42e3f51b7803',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaac',
      itemId: 'test-quirk',
      name: 'Test Quirk',
      type: 'Equipment',
      subType: 'Weapon',
      cost: 'Original Weapon + 500',
      imageSmUrl: '',
    },
    {
      id: '6a9e68822d5e42e3f51b7804',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaad',
      itemId: 'test-orphan',
      name: 'Test Orphan',
      type: 'Alchemy',
      subType: 'Potion',
      cost: '5 Clim',
      imageSmUrl: 'https://cdn.example/orphan.webp',
    },
  ];

  const DETAILS: Record<string, RawRecord> = {
    'test-sword': {
      id: '6a9e68822d5e42e3f51b7801',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Test Sword',
      type: 'Equipment',
      subType: 'Weapon',
      description: b64('<p>A test sword.</p>'),
      activationCost: '1 AP',
      cost: '100 Clim',
      burden: '1',
      shellSize: 'S',
      fuelUsage: '-',
      craftingPoints: '30',
      craftingType: 'Blacksmithing',
      imageSmUrl: 'https://cdn.example/sword.webp',
      imageLgUrl: '',
      imageAlignment: 'middle',
    },
    'test-kit': {
      id: '6a9e68822d5e42e3f51b7802',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaab',
      name: 'Test Kit',
      type: 'Adventuring Essentials',
      subType: 'Kit',
      description: b64('<p>A test kit.</p>'),
      activationCost: '-',
      cost: '-',
      burden: '',
      shellSize: '-',
      fuelUsage: '-',
      craftingType: '',
      imageSmUrl: '',
      imageLgUrl: '',
      imageAlignment: '',
    },
    'test-quirk': {
      id: '6a9e68822d5e42e3f51b7803',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaac',
      name: 'Test Quirk',
      type: 'Equipment',
      subType: 'Weapon',
      description: b64('<p>A quirky test item.</p>'),
      activationCost: '0 AP',
      cost: 'Original Weapon + 500',
      burden: 'Original Weapon',
      shellSize: 'Medium',
      fuelUsage: '1 shell per use',
      craftingPoints: 'lol',
      craftingType: '-',
      imageSmUrl: '',
      imageLgUrl: '',
      imageAlignment: '',
    },
    // test-orphan: deliberately absent from item-details.json.
  };

  const RULEBOOK_HTML = [
    '<h2>Equipment</h2>',
    '<h5>Weapon Groups</h5>',
    '<h6>Melee Weapons</h6>',
    '<ul><li>Small weapons (One-Handed): Hidden Weapon: You may draw this weapon for 0 AP. Example: Dagger</li></ul>',
    '<h6>Ranged Weapons</h6>',
    '<ul><li>Bow (Two-Handed): High Ground: Has 240ft effective range.</li></ul>',
    '<h3>Armor</h3>',
    '<p>Light Armor: Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2. When taking the Block action, the guard value of this is increased to 4. Example: Leather armor.</p>',
    '<p>Shields: Increase your Guard by 4 when using the Block action.</p>',
    '<p>Greatshields (Specialty Shield): Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2. When taking the Block action, the guard value of this is increased to 8.</p>',
    '<h4>Armor Modifications</h4>',
    '<p>Armor modifications are different.</p>',
    '<h2>Encumbrance</h2>',
    '<h4>Burden values</h4>',
    '<ul><li>One-Handed weapon: 1</li><li>Light armor: 1</li><li>Medium armor: 2</li><li>Heavy armor: 3</li><li>Shield: 1</li><li>Greatshield: 2</li></ul>',
  ].join('\n');

  beforeAll(() => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'items.json'), JSON.stringify(ITEMS));
    writeFileSync(join(dir, 'item-details.json'), JSON.stringify(DETAILS));
    writeFileSync(join(dir, 'rulebook.json'), JSON.stringify({ id: '6a9e68822d5e42e3f51b7899', content: b64(RULEBOOK_HTML) }));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('joins items with details, decodes descriptions and parses numbers', () => {
    const { items } = ingestItems(dir);
    const sword = items.find((it) => it.slug === 'test-sword');
    expect(sword).toMatchObject({
      id: '6a9e68822d5e42e3f51b7801',
      indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Test Sword',
      type: 'Equipment',
      subType: 'Weapon',
      description: 'A test sword.',
      cost: 100,
      costText: '100 Clim',
      burden: 1,
      activationCost: '1 AP',
      craftingPoints: 30,
      craftingType: 'Blacksmithing',
      fuelUsage: '',
      shellSize: 'S',
      extra: { imageSmUrl: 'https://cdn.example/sword.webp', imageAlignment: 'middle' },
    });
    // Sentinels collapse; an absent craftingPoints key stays null.
    expect(items.find((it) => it.slug === 'test-kit')).toMatchObject({
      description: 'A test kit.',
      cost: null,
      costText: '-',
      burden: null,
      activationCost: '',
      craftingPoints: null,
      craftingType: '',
      fuelUsage: '',
      shellSize: '',
      extra: {},
    });
    // Quirks: unparseable numbers null out, 'Medium' normalizes to 'M'.
    expect(items.find((it) => it.slug === 'test-quirk')).toMatchObject({
      description: 'A quirky test item.',
      cost: null,
      costText: 'Original Weapon + 500',
      burden: null,
      craftingPoints: null,
      craftingType: '',
      fuelUsage: '1 shell per use',
      shellSize: 'M',
    });
    // Orphan without a detail entry degrades gracefully off the base record.
    expect(items.find((it) => it.slug === 'test-orphan')).toMatchObject({
      description: '',
      cost: 5,
      costText: '5 Clim',
      burden: null,
      craftingPoints: null,
      extra: { imageSmUrl: 'https://cdn.example/orphan.webp' },
    });
    for (const item of items) {
      expect(LyrianItemSchema.safeParse(item).success).toBe(true);
    }
  });

  it('warns on unparseable values, the missing detail entry and absent rulebook sections', () => {
    const { warnings } = ingestItems(dir);
    expect(warnings).toEqual([
      'items test-quirk: unparseable cost "Original Weapon + 500"',
      'items test-quirk: unparseable burden "Original Weapon"',
      'items test-quirk: unparseable craftingPoints "lol"',
      'items test-orphan: missing entry in item-details.json',
      // The minimal synthetic rulebook only carries 2 weapon groups and
      // 3 armor paragraphs; the rest surface as warnings.
      'rulebook: weapon group section not found: "Specialized Weapons"',
      'rulebook: weapon group section not found: "Channeling Weapons"',
      'rulebook: weapon group section not found: "Artisan Weapons"',
      'rulebook: armor paragraph not found: Medium',
      'rulebook: armor paragraph not found: Heavy',
    ]);
  });

  it('extracts weapon groups and armor types (with Burden) from the rulebook', () => {
    const { weaponGroups, armorTypes } = ingestItems(dir);
    expect(weaponGroups).toEqual([
      {
        id: 'melee-weapons',
        slug: 'melee-weapons',
        name: 'Melee Weapons',
        description:
          '- Small weapons (One-Handed): Hidden Weapon: You may draw this weapon for 0 AP. Example: Dagger',
      },
      {
        id: 'ranged-weapons',
        slug: 'ranged-weapons',
        name: 'Ranged Weapons',
        description: '- Bow (Two-Handed): High Ground: Has 240ft effective range.',
      },
    ]);
    expect(armorTypes).toEqual([
      {
        id: 'light',
        slug: 'light',
        name: 'Light',
        description:
          'Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2. When taking the Block action, the guard value of this is increased to 4. Example: Leather armor. Burden: 1.',
      },
      {
        id: 'shield',
        slug: 'shield',
        name: 'Shield',
        description: 'Increase your Guard by 4 when using the Block action. Burden: 1.',
      },
      {
        id: 'greatshield',
        slug: 'greatshield',
        name: 'Greatshield',
        description:
          'Increases your Guard by 1, but reduces your Initiative by 1 and your Evasion and Dodge by 2. When taking the Block action, the guard value of this is increased to 8. Burden: 2.',
      },
    ]);
    for (const group of weaponGroups) {
      expect(LyrianWeaponGroupSchema.safeParse(group).success).toBe(true);
    }
    for (const armor of armorTypes) {
      expect(LyrianArmorTypeSchema.safeParse(armor).success).toBe(true);
    }
  });

  it('degrades gracefully without rulebook.json', () => {
    const noRulebook = join(dir, 'no-rulebook');
    mkdirSync(noRulebook, { recursive: true });
    writeFileSync(join(noRulebook, 'items.json'), readFileSync(join(dir, 'items.json')));
    writeFileSync(join(noRulebook, 'item-details.json'), readFileSync(join(dir, 'item-details.json')));

    const { items, weaponGroups, armorTypes, warnings } = ingestItems(noRulebook);
    expect(items).toHaveLength(4);
    expect(weaponGroups).toEqual([]);
    expect(armorTypes).toEqual([]);
    expect(warnings.some((w: string) => w.includes('rulebook.json missing'))).toBe(true);
    rmSync(noRulebook, { recursive: true, force: true });
  });

  it('is deterministic across runs', () => {
    expect(ingestItems(dir)).toEqual(ingestItems(dir));
  });
});