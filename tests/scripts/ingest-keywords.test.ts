/**
 * Tests for scripts/lib/ingest-keywords.mjs (P1.4).
 *
 * The real corpus is the canonical v0.13.3 website export:
 * "Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/keywords.json"
 * (92 keywords, every description stored as Base64 HTML). Synthetic cases
 * cover decoding, category lookup and parameter detection; the corpus block
 * self-skips in CI where the wiki checkout is absent.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KEYWORD_CATEGORIES,
  ingestKeywords,
  keywordHasParameter
} from '../../scripts/lib/ingest-keywords.mjs';
import { decodeLyrianText } from '../../scripts/lib/lyrian-decode.mjs';
import {
  LyrianKeywordCategorySchema,
  LyrianKeywordSchema
} from '../../src/content/lyrian-catalog.schema';

// --- Real records from keywords.json (fixtures, copied from the source) ----

// keywords.json[0] (Active): Base64 HTML description.
const ACTIVE = {
  id: '6a9e68822d5e42e3f51b7941',
  indexId: 'eac777b0-b114-4559-8ac2-0225e7bd2416',
  keywordId: 'active',
  name: 'Active',
  description: 'PHA+WW91IGNhbm5vdCB1c2UgdGhlIFByZXBhcmUgYWN0aW9uIG9uIHRoaXMgYWJpbGl0eS48L3A+'
};

// keywords.json (Blinded): parameterized condition ("-X penalty ... X is the
// blinded value").
const BLINDED = {
  id: '6a9e68822d5e42e3f51b78f5',
  indexId: '1d9bb50b-1e8d-4fb4-890c-cb7a8041667e',
  keywordId: 'blinded',
  name: 'Blinded',
  description: 'PHA+QmxpbmRlZCBjaGFyYWN0ZXJzIHN1ZmZlciBhIC1YIHBlbmFsdHkgdG8gdGhlaXIgYWNjdXJhY3kgcm9sbHMgd2hlcmUgWCBpcyB0aGUgYmxpbmRlZCB2YWx1ZS4gSWYgdGhleSBhcmUgQmxpbmRlZCBmb3IgMyBvciBoaWdoZXIsIHRoZXkgY2Fubm90IG1ha2UgYW55IHJhbmdlZCBhdHRhY2tzIHdpdGhvdXQgZmlyc3QgbG9jYXRpbmcgYSB0YXJnZXQgdGhyb3VnaCBhbm90aGVyIG1lYW5zIHRoYW4gc2lnaHQuIElmIHRoZXkgYXJlIGJsaW5kZWQgZm9yIDUgb3IgaGlnaGVyLCB0aGV5IGFsc28gY2Fubm90IGdhaW4gU3VyZSBIaXQgb24gdGhlaXIgYXR0YWNrcy48L3A+'
};

// keywords.json (Aid): meta keyword.
const AID = {
  id: '6a9e68822d5e42e3f51b7910',
  indexId: '4d9857ec-4df6-4ba4-9268-31c45092aa21',
  keywordId: 'aid',
  name: 'Aid',
  description: 'PHA+QWJpbGl0aWVzIHdpdGggdGhlIEFpZCBrZXl3b3JkIGNhbiBvbmx5IGJlIHVzZWQgb24gYWxsaWVzLCB1bmxlc3MgdGhlIGFiaWxpdHkgc3BlY2lmaWNhbGx5IHN0YXRlcyB5b3UgY2FuIHVzZSBpdCBvbiB5b3Vyc2VsZi48L3A+'
};

/** Ingest records written to a throwaway source dir; cleans up after. */
function ingestRecords(records: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'ingest-keywords-'));
  try {
    writeFileSync(join(dir, 'keywords.json'), JSON.stringify(records));
    return ingestKeywords(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- keywordHasParameter ---------------------------------------------------

describe('keywordHasParameter', () => {
  it('detects standalone X operands', () => {
    expect(keywordHasParameter('Blinded characters suffer a -X penalty to their accuracy rolls.')).toBe(true);
    expect(keywordHasParameter('A Burning character takes X damage at the end of their turn.')).toBe(true);
    expect(keywordHasParameter('This effect costs +X mana to dispel.')).toBe(true);
  });

  it('detects named operands (value/distance)', () => {
    expect(keywordHasParameter("The target's crit threshold is reduced by the expose value.")).toBe(true);
    expect(keywordHasParameter('You must have moved at least the Strafe distance towards the target.')).toBe(true);
  });

  it('rejects plain descriptions', () => {
    expect(keywordHasParameter('This ability can be used more than once per turn.')).toBe(false);
    expect(keywordHasParameter('You can move through enemy units for this movement.')).toBe(false);
    expect(keywordHasParameter('')).toBe(false);
  });
});

// --- ingestKeywords (synthetic records) -------------------------------------

describe('ingestKeywords (synthetic records)', () => {
  it('decodes Base64 HTML descriptions into clean plain text', () => {
    const { keywords, warnings } = ingestRecords([ACTIVE]);
    expect(warnings).toEqual([]);
    expect(keywords).toHaveLength(1);
    expect(keywords[0].description).toBe('You cannot use the Prepare action on this ability.');
  });

  it('maps real records to schema-shaped keywords', () => {
    const { keywords } = ingestRecords([ACTIVE]);
    expect(keywords[0]).toEqual({
      id: '6a9e68822d5e42e3f51b7941',
      indexId: 'eac777b0-b114-4559-8ac2-0225e7bd2416',
      slug: 'active',
      name: 'Active',
      description: 'You cannot use the Prepare action on this ability.',
      category: 'action_timing',
      hasParameter: false
    });
  });

  it('assigns curated categories and flags parameterized keywords', () => {
    const { keywords } = ingestRecords([BLINDED, AID]);
    expect(keywords[0]).toMatchObject({
      slug: 'blinded',
      name: 'Blinded',
      category: 'condition',
      hasParameter: true
    });
    expect(keywords[1]).toMatchObject({ slug: 'aid', category: 'meta', hasParameter: false });
  });

  it('passes plain (non-Base64) descriptions through', () => {
    const { keywords } = ingestRecords([
      { ...ACTIVE, keywordId: 'pass', name: 'Pass', description: 'You can move through enemy units for this movement.' }
    ]);
    expect(keywords[0].description).toBe('You can move through enemy units for this movement.');
    expect(keywords[0].hasParameter).toBe(false);
  });

  it('warns on empty descriptions and normalizes null to ""', () => {
    const { keywords, warnings } = ingestRecords([
      { ...ACTIVE, keywordId: 'safe', name: 'Safe', description: null }
    ]);
    expect(keywords[0].description).toBe('');
    expect(warnings.some((warning: string) => warning.includes('empty description'))).toBe(true);
  });

  it('falls back to meta with a warning for uncategorized keyword ids', () => {
    const { keywords, warnings } = ingestRecords([
      { ...ACTIVE, keywordId: 'brand-new', name: 'Brand New' }
    ]);
    expect(keywords[0].category).toBe('meta');
    expect(warnings.some((warning: string) => warning.includes('brand-new'))).toBe(true);
  });

  it('warns when the slugified name differs from the source keywordId', () => {
    const { warnings } = ingestRecords([
      { ...ACTIVE, keywordId: 'strafe', name: 'Strafe X' }
    ]);
    expect(warnings.some((warning: string) => warning.includes('differs from source keywordId'))).toBe(true);
  });

  it('warns on duplicate keyword ids and preserves source order', () => {
    const { keywords, warnings } = ingestRecords([ACTIVE, BLINDED, ACTIVE]);
    expect(keywords.map((keyword: { id: string }) => keyword.id))
      .toEqual([ACTIVE.id, BLINDED.id, ACTIVE.id]);
    expect(warnings.some((warning: string) => warning.includes('duplicate keywordId'))).toBe(true);
  });

  it('throws when keywords.json is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ingest-keywords-'));
    try {
      expect(() => ingestKeywords(dir)).toThrow(/keywords\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws on malformed source data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ingest-keywords-'));
    try {
      writeFileSync(join(dir, 'keywords.json'), '[oops');
      expect(() => ingestKeywords(dir)).toThrow();
      writeFileSync(join(dir, 'keywords.json'), JSON.stringify([{ id: 'x', indexId: 'i', keywordId: 'k' }]));
      expect(() => ingestKeywords(dir)).toThrow(/name/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('every synthetic record validates against LyrianKeywordSchema', () => {
    const { keywords } = ingestRecords([ACTIVE, BLINDED, AID]);
    for (const keyword of keywords) {
      const result = LyrianKeywordSchema.safeParse(keyword);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(LyrianKeywordCategorySchema.safeParse(result.data.category).success).toBe(true);
      }
    }
  });
});

// --- The real v0.13.3 corpus (local wiki checkout; skipped in CI) -----------

const WIKI_RAW_DIR = '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';
const corpusAvailable = existsSync(join(WIKI_RAW_DIR, 'keywords.json'));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

/**
 * The complete curated assignment for all 92 v0.13.3 keywords:
 * [keywordId, category, hasParameter]. Independent pin of the mapping in
 * ingest-keywords.mjs — a drift on either side fails here.
 */
const EXPECTED_KEYWORDS: Array<[string, string, boolean]> = [
  ['active', 'action_timing', false],
  ['aid', 'meta', false],
  ['artillery', 'attack_modifier', false],
  ['augment', 'exclusivity', false],
  ['blanketing', 'attack_modifier', false],
  ['bleeding', 'condition', false],
  ['blinded', 'condition', true],
  ['block-crush', 'defense_bypass', false],
  ['broken', 'condition', false],
  ['burning', 'condition', true],
  ['calcification', 'condition', false],
  ['challenge', 'condition', false],
  ['charm', 'condition', false],
  ['circuit', 'resource', false],
  ['combo', 'action_timing', false],
  ['concentration', 'exclusivity', false],
  ['crushing', 'attack_modifier', false],
  ['daze', 'condition', false],
  ['disarm', 'condition', false],
  ['divine', 'meta', false],
  ['domain', 'exclusivity', false],
  ['dual-wield', 'action_timing', false],
  ['enchantment', 'exclusivity', false],
  ['esoteric-art', 'exclusivity', false],
  ['expose', 'attack_modifier', true],
  ['fire', 'meta', false],
  ['flashback', 'meta', false],
  ['full-pierce', 'defense_bypass', false],
  ['half-pierce', 'defense_bypass', false],
  ['half-rapid', 'action_timing', false],
  ['hellfire', 'condition', true],
  ['hiding', 'meta', false],
  ['illumination', 'attack_modifier', true],
  ['immovable', 'condition', false],
  ['instant', 'action_timing', false],
  ['isolated', 'condition', false],
  ['killing-blow', 'action_timing', false],
  ['lock-on', 'defense_bypass', false],
  ['lockstep', 'defense_bypass', false],
  ['mandate', 'action_timing', false],
  ['miracle', 'exclusivity', false],
  ['mystic-eye', 'meta', false],
  ['ninjutsu', 'meta', false],
  ['offstep', 'defense_bypass', false],
  ['opener', 'action_timing', false],
  ['opportunistic', 'action_timing', false],
  ['overcharge', 'resource', false],
  ['pass', 'meta', false],
  ['persist', 'resource', true],
  ['petrify', 'condition', false],
  ['pinpoint', 'defense_bypass', false],
  ['presence-concealment', 'meta', false],
  ['prone', 'condition', false],
  ['quick', 'resource', false],
  ['rage', 'meta', false],
  ['rapid', 'action_timing', false],
  ['regrowth', 'resource', false],
  ['root', 'condition', false],
  ['safe', 'meta', false],
  ['salvo', 'attack_modifier', false],
  ['sanctify', 'resource', false],
  ['scatter', 'attack_modifier', false],
  ['secret-art', 'exclusivity', false],
  ['setup', 'action_timing', false],
  ['shaken', 'condition', false],
  ['shieldbreaker', 'attack_modifier', false],
  ['sickened', 'condition', false],
  ['sidestep', 'meta', false],
  ['slow', 'condition', false],
  ['soaked', 'condition', true],
  ['song', 'exclusivity', false],
  ['sound', 'meta', false],
  ['spell', 'meta', false],
  ['stacking', 'exclusivity', false],
  ['stagger', 'condition', true],
  ['stance', 'exclusivity', false],
  ['static', 'condition', true],
  ['stealth', 'meta', false],
  ['strafe', 'action_timing', true],
  ['stun', 'condition', false],
  ['summon', 'exclusivity', false],
  ['sunder', 'condition', true],
  ['sure-hit', 'attack_modifier', false],
  ['teleport', 'meta', false],
  ['toxic', 'condition', false],
  ['transformation', 'exclusivity', false],
  ['trick-attack', 'attack_modifier', false],
  ['type', 'exclusivity', false],
  ['unarmed-strike', 'meta', false],
  ['unbalanced', 'resource', false],
  ['upkeep', 'resource', false],
  ['weakened', 'condition', false]
];

corpusDescribe('v0.13.3 keywords.json corpus (local wiki checkout)', () => {
  it('ingests all 92 keywords from the real keywords.json', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    expect(keywords).toHaveLength(92);
  });

  it('every ingested keyword validates against LyrianKeywordSchema', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    const failures: string[] = [];
    keywords.forEach((keyword: Record<string, unknown>, index: number) => {
      const result = LyrianKeywordSchema.safeParse(keyword);
      if (!result.success) {
        failures.push(`#${index} ${String(keyword.id)}: ${result.error.issues.map((issue) => issue.message).join('; ')}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it('descriptions decode cleanly: non-empty, tag- and entity-free, already-normalized', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    for (const keyword of keywords) {
      expect(keyword.description.length).toBeGreaterThan(0);
      expect(keyword.description).not.toMatch(/<\/?[a-zA-Z!]/);
      expect(keyword.description).not.toMatch(/&[a-zA-Z#0-9]+;/);
      expect(decodeLyrianText(keyword.description)).toBe(keyword.description);
    }
  });

  it('ids, indexIds, names and order match the source records', () => {
    const raw = JSON.parse(readFileSync(join(WIKI_RAW_DIR, 'keywords.json'), 'utf-8'));
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    expect(keywords.map((keyword: Record<string, unknown>) => [keyword.id, keyword.indexId, keyword.name]))
      .toEqual(raw.map((record: Record<string, string>) => [record.id, record.indexId, record.name]));
  });

  it('slugs equal the source keyword ids and ingestion produces no warnings', () => {
    const raw = JSON.parse(readFileSync(join(WIKI_RAW_DIR, 'keywords.json'), 'utf-8'));
    const { keywords, warnings } = ingestKeywords(WIKI_RAW_DIR);
    expect(warnings).toEqual([]);
    keywords.forEach((keyword: Record<string, unknown>, index: number) => {
      expect(keyword.slug).toBe(raw[index].keywordId);
    });
  });

  it('matches the curated assignment for all 92 keywords (category + hasParameter)', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    expect(keywords).toHaveLength(EXPECTED_KEYWORDS.length);
    const byId = new Map(keywords.map((keyword: { slug: string }) => [keyword.slug, keyword]));
    expect([...byId.keys()].sort()).toEqual(EXPECTED_KEYWORDS.map(([id]) => id).sort());
    for (const [id, category, hasParameter] of EXPECTED_KEYWORDS) {
      expect(byId.get(id)).toMatchObject({ category, hasParameter });
    }
  });

  it('KEYWORD_CATEGORIES covers exactly the 92 source keyword ids', () => {
    const raw = JSON.parse(readFileSync(join(WIKI_RAW_DIR, 'keywords.json'), 'utf-8'));
    const sourceIds = raw.map((record: { keywordId: string }) => record.keywordId).sort();
    expect(Object.keys(KEYWORD_CATEGORIES).sort()).toEqual(sourceIds);
    for (const category of Object.values(KEYWORD_CATEGORIES)) {
      expect(LyrianKeywordCategorySchema.safeParse(category).success).toBe(true);
    }
  });

  it('category breakdown matches the curated mapping', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    const breakdown: Record<string, number> = {};
    for (const keyword of keywords) {
      breakdown[keyword.category] = (breakdown[keyword.category] ?? 0) + 1;
    }
    expect(breakdown).toEqual({
      condition: 25,
      attack_modifier: 10,
      action_timing: 12,
      exclusivity: 13,
      defense_bypass: 7,
      resource: 8,
      meta: 17
    });
  });

  it('parameterized keywords are exactly the 11 X-valued ones', () => {
    const { keywords } = ingestKeywords(WIKI_RAW_DIR);
    const parameterized = keywords
      .filter((keyword: { hasParameter: boolean }) => keyword.hasParameter)
      .map((keyword: { slug: string }) => keyword.slug)
      .sort();
    expect(parameterized).toEqual([
      'blinded', 'burning', 'expose', 'hellfire', 'illumination', 'persist',
      'soaked', 'stagger', 'static', 'strafe', 'sunder'
    ]);
  });
});
