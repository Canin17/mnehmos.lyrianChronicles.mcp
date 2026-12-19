/**
 * Tests for scripts/lib/ingest-races.mjs (P1.3).
 *
 * Runs against the real canonical v0.13.3 export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3") plus the wiki
 * extracted sheets; self-skips in CI where the local wiki checkout is absent.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ingestRaces } from '../../scripts/lib/ingest-races.mjs';
import { isLikelyBase64Html } from '../../scripts/lib/lyrian-decode.mjs';
import {
  LyrianPrimaryRaceSchema,
  LyrianAncestrySchema
} from '../../src/content/lyrian-catalog.schema';

const WIKI_ROOT = '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki';
const SOURCE_DIR = join(WIKI_ROOT, 'raw', 'Website Data', 'RPG v0.13.3');
const WIKI_EXTRACTED_DIR = join(WIKI_ROOT, 'raw', 'extracted');

const dataAvailable =
  existsSync(join(SOURCE_DIR, 'primary-races.json')) &&
  existsSync(join(SOURCE_DIR, 'ancestries.json'));

const PRIMARY_SLUGS = ['chimera', 'demon', 'fae', 'human', 'youkai'];
const ALL_STATS = [
  'Power', 'Focus', 'Agility', 'Toughness',
  'Fitness', 'Cunning', 'Reason', 'Awareness', 'Presence'
];

const result = dataAvailable ? ingestRaces(SOURCE_DIR, WIKI_EXTRACTED_DIR) : null;
const noWikiResult = dataAvailable ? ingestRaces(SOURCE_DIR) : null;

function* walkStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value;
  } else if (Array.isArray(value)) {
    for (const item of value) yield* walkStrings(item);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) yield* walkStrings(item);
  }
}

const byRaceSlug = new Map((result?.primaryRaces ?? []).map((r) => [r.slug, r]));
const byAncestrySlug = new Map((result?.ancestries ?? []).map((a) => [a.slug, a]));

const ingestDescribe = dataAvailable ? describe : describe.skip;

ingestDescribe('ingestRaces: real v0.13.3 data', () => {
  it('ingests 5 primary races and 44 ancestries', () => {
    expect(result!.primaryRaces).toHaveLength(5);
    expect(result!.ancestries).toHaveLength(44);
    expect(result!.primaryRaces.map((r) => r.slug).sort()).toEqual([...PRIMARY_SLUGS].sort());
    expect(result!.primaryRaces.map((r) => r.name)).toEqual(
      expect.arrayContaining(['Chimera', 'Demon', 'Fae', 'Human', 'Youkai'])
    );
  });

  it('passes strict LyrianPrimaryRaceSchema validation for every primary race', () => {
    for (const race of result!.primaryRaces) {
      expect(() => LyrianPrimaryRaceSchema.parse(race)).not.toThrow();
    }
  });

  it('passes strict LyrianAncestrySchema validation for every ancestry', () => {
    for (const ancestry of result!.ancestries) {
      expect(() => LyrianAncestrySchema.parse(ancestry)).not.toThrow();
    }
  });

  it('normalizes every ancestry primaryRace to one of the 5 primary race slugs', () => {
    const counts: Record<string, number> = {};
    for (const ancestry of result!.ancestries) {
      expect(PRIMARY_SLUGS).toContain(ancestry.primaryRace);
      counts[ancestry.primaryRace] = (counts[ancestry.primaryRace] || 0) + 1;
    }
    // v0.13.3 ships sub-races for exactly 3 of the 5 primary races.
    expect(counts).toEqual({ chimera: 20, fae: 13, youkai: 11 });
    expect(result!.warnings.filter((w) => w.includes('did not match any primary race'))).toEqual([]);
  });

  it('leaves zero undecoded Base64 blobs in any output string', () => {
    for (const record of [...result!.primaryRaces, ...result!.ancestries]) {
      for (const value of walkStrings(record)) {
        expect(isLikelyBase64Html(value)).toBe(false);
      }
    }
  });

  it('extracts deterministic stat bonuses for the 4 fixed races', () => {
    expect(byRaceSlug.get('chimera').statBonuses).toEqual([
      { stat: 'Toughness', bonus: 1 },
      { stat: 'Awareness', bonus: 1 }
    ]);
    expect(byRaceSlug.get('demon').statBonuses).toEqual([
      { stat: 'Power', bonus: 1 },
      { stat: 'Reason', bonus: 1 }
    ]);
    expect(byRaceSlug.get('fae').statBonuses).toEqual([
      { stat: 'Agility', bonus: 1 },
      { stat: 'Cunning', bonus: 1 }
    ]);
    expect(byRaceSlug.get('youkai').statBonuses).toEqual([
      { stat: 'Focus', bonus: 1 },
      { stat: 'Presence', bonus: 1 }
    ]);
  });

  it('models the Human choice-style stat bonus as a choice descriptor', () => {
    expect(byRaceSlug.get('human').statBonuses).toEqual({
      count: 2,
      options: ALL_STATS
    });
  });

  it('keeps attributesText and proficienciesText intact (decoded, not replaced)', () => {
    expect(byRaceSlug.get('chimera').attributesText)
      .toBe('You gain +1 in toughness and +1 in awareness.');
    expect(byRaceSlug.get('demon').attributesText)
      .toBe('You gain +1 in Power and +1 in Reason.');
    expect(byRaceSlug.get('chimera').proficienciesText)
      .toBe('You can speak, read and write Common as well as the special dialect of your sub-race.');
    expect(byRaceSlug.get('demon').proficienciesText)
      .toContain('proficiency in one common weapon');
  });

  it('decodes descriptions into tag-free plain text', () => {
    expect(byRaceSlug.get('chimera').description)
      .toMatch(/^Chimera are creatures that have been mutated due to magic/);
    expect(byRaceSlug.get('demon').description).toContain('Divine Release');
    expect(byRaceSlug.get('fae').description).toContain('first people that populated Lyra');
    for (const race of result!.primaryRaces) {
      expect(race.description).not.toMatch(/<\/?[a-zA-Z!]/);
    }
  });

  it('extracts spoken languages into the proficiencies array', () => {
    expect(byRaceSlug.get('chimera').proficiencies).toEqual(['Common']);
    expect(byRaceSlug.get('demon').proficiencies).toEqual(['Common', 'Sorthen']);
    expect(byRaceSlug.get('fae').proficiencies).toEqual(['Sylvan', 'Common']);
    expect(byRaceSlug.get('human').proficiencies).toEqual(['Common']);
    expect(byRaceSlug.get('youkai').proficiencies).toEqual(['Kiraran', 'Common']);
  });

  it('attaches lifespans from sheet-lifespans.md to races and inherited to ancestries', () => {
    expect(byRaceSlug.get('human').lifespan).toBe('Human');
    expect(byRaceSlug.get('chimera').lifespan).toBe('Human x 2');
    expect(byRaceSlug.get('demon').lifespan).toBe('Human x 3');
    expect(byRaceSlug.get('youkai').lifespan).toBe('Human x 4');
    expect(byRaceSlug.get('fae').lifespan).toBe('Eternal');
    expect(byAncestrySlug.get('centaur').lifespan).toBe('Human x 2'); // Chimera
    expect(byAncestrySlug.get('anubis').lifespan).toBe('Eternal'); // Fae
    expect(byAncestrySlug.get('ancient-marionette').lifespan).toBe('Human x 4'); // Youkai
  });

  it('extracts sizes from description markers, normalized to sheet-sizes.md categories', () => {
    expect(byAncestrySlug.get('centaur').size).toBe('Large');
    expect(byAncestrySlug.get('pixie').size).toBe('Tiny');
    expect(byAncestrySlug.get('ratfolk').size).toBe('Small');
    expect(byAncestrySlug.get('cait-sith').size).toBe('Medium'); // "(when not in cat form)" dropped
    expect(byAncestrySlug.get('bearfolk').size).toBe('Medium'); // "Size: M" abbreviations normalize
    expect(byRaceSlug.get('demon').size).toBe('Medium');
    expect(byRaceSlug.get('human').size).toBe('Medium');
  });

  it('warns for records without a Size marker and leaves size empty', () => {
    expect(byAncestrySlug.get('horse-folk').size).toBe(''); // placeholder description
    expect(byRaceSlug.get('chimera').size).toBe('');
    expect(byRaceSlug.get('fae').size).toBe('');
    expect(byRaceSlug.get('youkai').size).toBe('');
    expect(result!.warnings.some((w) => w.includes('horse-folk'))).toBe(true);
    expect(result!.warnings.some((w) => w.includes('Chimera') && w.includes('Size'))).toBe(true);
  });

  it('attaches Demon clans from the wiki cultures sheet', () => {
    expect(byRaceSlug.get('demon').clans)
      .toEqual(['Saboteurs', 'Aerial Mages', 'Magical Artillery']);
    expect(byRaceSlug.get('chimera').clans).toBeUndefined();
    expect(byRaceSlug.get('human').clans).toBeUndefined();
  });

  it('collects ancestry traits (trait1 values) as string arrays', () => {
    for (const ancestry of result!.ancestries) {
      expect(ancestry.traits).toHaveLength(1);
      expect(ancestry.traits[0].length).toBeGreaterThan(0);
    }
    expect(byAncestrySlug.get('ancient-marionette').traits)
      .toEqual(['51ceb0f1-9319-4a58-9fe2-23e311d8f9e4']);
  });

  it('uses kebab-case ancestry slugs from ancestryId and keeps names', () => {
    expect(byAncestrySlug.get('ancient-marionette').name).toBe('Ancient Marionette');
    expect(byAncestrySlug.get('yuki-onna').slug).toBe('yuki-onna');
    expect(byAncestrySlug.get('willo-wisp').slug).toBe('willo-wisp');
    expect(byAncestrySlug.get('cait-sith').name).toBe('Cait Sith');
  });

  it('is deterministic across runs', () => {
    expect(ingestRaces(SOURCE_DIR, WIKI_EXTRACTED_DIR)).toEqual(result);
  });
});

ingestDescribe('ingestRaces: graceful without the wiki extracted dir', () => {
  it('still ingests 5 + 44 schema-valid records', () => {
    expect(noWikiResult!.primaryRaces).toHaveLength(5);
    expect(noWikiResult!.ancestries).toHaveLength(44);
    for (const race of noWikiResult!.primaryRaces) {
      expect(() => LyrianPrimaryRaceSchema.parse(race)).not.toThrow();
    }
    for (const ancestry of noWikiResult!.ancestries) {
      expect(() => LyrianAncestrySchema.parse(ancestry)).not.toThrow();
    }
  });

  it('warns about the missing wiki dir and leaves lifespan/clans empty', () => {
    expect(noWikiResult!.warnings.some((w) => /wiki extracted dir/i.test(w))).toBe(true);
    for (const race of noWikiResult!.primaryRaces) {
      expect(race.lifespan).toBe('');
    }
    expect(noWikiResult!.primaryRaces.find((r) => r.slug === 'demon').clans).toBeUndefined();
  });

  it('still parses sizes from description markers without the wiki dir', () => {
    const centaur = noWikiResult!.ancestries.find((a) => a.slug === 'centaur');
    expect(centaur.size).toBe('Large');
  });
});