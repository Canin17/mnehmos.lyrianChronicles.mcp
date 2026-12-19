/**
 * Tests for scripts/generate-lyrian-runtime-catalog.mjs (P1.10) and the
 * committed config/lyrian-v0.13.3-runtime.json.
 *
 * The committed-catalog block always runs (the JSON ships with the repo).
 * The regeneration block assembles the catalog twice from the real v0.13.3
 * corpus and self-skips when the local wiki checkout is absent (CI only
 * checks out the repo).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LyrianRuntimeCatalogSchema } from '../../src/content/lyrian-catalog.schema';

const CATALOG_PATH = fileURLToPath(
  new URL('../../config/lyrian-v0.13.3-runtime.json', import.meta.url),
);

const SOURCE_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';

const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';

const CORPUS_FILES = [
  'primary-races.json',
  'ancestries.json',
  'keywords.json',
  'classes.json',
  'class-details.json',
  'key-abilities.json',
  'true-abilities.json',
  'breakthroughs.json',
  'items.json',
  'item-details.json',
  'rulebook.json',
  'settings-guide.json',
].map((file) => join(SOURCE_DIR, file));
const corpusAvailable =
  existsSync(SOURCE_DIR) && CORPUS_FILES.every((file) => existsSync(file));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

const COLLECTION_KEYS = [
  'primaryRaces',
  'ancestries',
  'classes',
  'keyAbilities',
  'trueAbilities',
  'breakthroughs',
  'keywords',
  'items',
  'weaponGroups',
  'armorTypes',
  'lore',
] as const;

function readCommittedCatalog(): Record<string, any> {
  return JSON.parse(readFileSync(CATALOG_PATH, 'utf-8'));
}

/**
 * The generator's canonicalization, re-implemented independently: SHA-256
 * over every collection plus provenance minus the volatile generatedAt and
 * the packHash itself.
 */
function canonicalPackHash(catalog: Record<string, any>): string {
  const { generatedAt: _generatedAt, packHash: _packHash, ...provenance } = catalog.provenance;
  const { provenance: _provenance, ...collections } = catalog;
  return createHash('sha256')
    .update(JSON.stringify({ provenance, ...collections }))
    .digest('hex');
}

// --- Committed catalog ------------------------------------------------------

describe('config/lyrian-v0.13.3-runtime.json', () => {
  it('exists and parses against LyrianRuntimeCatalogSchema', () => {
    expect(existsSync(CATALOG_PATH)).toBe(true);
    const result = LyrianRuntimeCatalogSchema.safeParse(readCommittedCatalog());
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it('carries v0.13.3 provenance derived from the source data', () => {
    const catalog = readCommittedCatalog();
    expect(catalog.provenance.provider).toBe('AngelsSword');
    expect(catalog.provenance.rulesVersion).toBe('0.13.3');
    // The source dir README says "Captured 2026-12-16".
    expect(catalog.provenance.sourceFetchedAt).toBe('2026-12-16');
    expect(catalog.provenance.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(catalog.provenance.packHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(Array.isArray(catalog.provenance.warnings)).toBe(true);
  });

  it('has the expected v0.13.3 entity counts', () => {
    const catalog = readCommittedCatalog();
    expect(catalog.primaryRaces).toHaveLength(5);
    expect(catalog.ancestries).toHaveLength(44);
    expect(catalog.classes).toHaveLength(188);
    expect(catalog.keyAbilities).toHaveLength(182);
    expect(catalog.trueAbilities).toHaveLength(973);
    expect(catalog.breakthroughs).toHaveLength(90);
    expect(catalog.keywords).toHaveLength(92);
    expect(catalog.items).toHaveLength(208);
    expect(catalog.weaponGroups).toHaveLength(5);
    expect(catalog.armorTypes).toHaveLength(5);
    expect(catalog.lore.length).toBeGreaterThan(0);
  });

  it('sorts every collection by slug', () => {
    const catalog = readCommittedCatalog();
    for (const key of COLLECTION_KEYS) {
      const slugs = catalog[key].map((record: { slug: string }) => record.slug);
      expect(slugs, key).toEqual([...slugs].sort());
    }
  });

  it('matches its packHash over the canonical payload', () => {
    const catalog = readCommittedCatalog();
    expect(canonicalPackHash(catalog)).toBe(catalog.provenance.packHash);
  });
});

// --- Regeneration determinism (real corpus) ---------------------------------

corpusDescribe('generate-lyrian-runtime-catalog — regeneration', () => {
  it('two consecutive assemblies agree and reproduce the committed packHash', async () => {
    const { assembleCatalog } = await import(
      '../../scripts/generate-lyrian-runtime-catalog.mjs'
    );
    const dirs = { sourceDir: SOURCE_DIR, wikiExtractedDir: WIKI_EXTRACTED_DIR };
    const first = assembleCatalog(dirs);
    const second = assembleCatalog(dirs);
    expect(first.provenance.packHash).toBe(second.provenance.packHash);
    // The committed catalog was generated from this same corpus.
    expect(first.provenance.packHash).toBe(readCommittedCatalog().provenance.packHash);
  });
});