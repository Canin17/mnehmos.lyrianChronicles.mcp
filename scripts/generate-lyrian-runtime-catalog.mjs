/**
 * generate-lyrian-runtime-catalog.mjs — P1.10: assemble
 * config/lyrian-v0.13.3-runtime.json from the Lyrian Chronicles v0.13.3
 * website export ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3").
 *
 * Combines the seven P1.3–P1.9 ingest libs (races, keywords, classes, true
 * abilities, breakthroughs, items, lore), sorts every collection by slug,
 * validates the assembled catalog against LyrianRuntimeCatalogSchema and
 * writes it. provenance.packHash is a SHA-256 over the canonical payload —
 * every collection plus provenance minus the volatile generatedAt — so two
 * consecutive runs over the same source data emit byte-identical catalogs
 * (generatedAt is the only difference). sourceFetchedAt is derived from the
 * source README's "Captured <date>" line, not from wall-clock time.
 *
 * Sources (env-overridable):
 *   LYRIAN_SOURCE_DIR          default <repo>/../Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3
 *   LYRIAN_WIKI_EXTRACTED_DIR  default <repo>/../Lyrian chronicals wiki/raw/extracted
 *
 * Node >= 22.18 loads the TypeScript schema natively (type stripping is on
 * by default); on Node 20.x / 22.6–22.17 run with --experimental-strip-types.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ingestAbilities } from './lib/ingest-abilities.mjs';
import { ingestBreakthroughs } from './lib/ingest-breakthroughs.mjs';
import { ingestClasses } from './lib/ingest-classes.mjs';
import { ingestItems } from './lib/ingest-items.mjs';
import { ingestKeywords } from './lib/ingest-keywords.mjs';
import { ingestLore } from './lib/ingest-lore.mjs';
import { ingestRaces } from './lib/ingest-races.mjs';
import { LyrianRuntimeCatalogSchema } from '../src/content/lyrian-catalog.schema.ts';

const PROVIDER = 'AngelsSword';
const RULES_VERSION = '0.13.3';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const wikiRoot = resolve(repoRoot, '..', 'Lyrian chronicals wiki');
const sourceDir = resolve(
  process.env.LYRIAN_SOURCE_DIR ?? resolve(wikiRoot, 'raw/Website Data/RPG v0.13.3'),
);
const wikiExtractedDir = resolve(
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ?? resolve(wikiRoot, 'raw/extracted'),
);
const outputPath = resolve(repoRoot, 'config', 'lyrian-v0.13.3-runtime.json');

const COLLECTIONS = [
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
];

/**
 * SHA-256 over the canonical payload: every collection plus provenance minus
 * the volatile generatedAt and the packHash itself. JSON key order is the
 * construction order in assembleCatalog(), so the digest is stable across
 * runs and environments.
 */
export function catalogPackHash(catalog) {
  const { generatedAt: _generatedAt, packHash: _packHash, ...provenance } = catalog.provenance;
  const { provenance: _provenance, ...collections } = catalog;
  return createHash('sha256')
    .update(JSON.stringify({ provenance, ...collections }))
    .digest('hex');
}

/** The source README's "Captured YYYY-MM-DD" line pins sourceFetchedAt. */
function readSourceFetchedAt(dir) {
  const readmePath = resolve(dir, 'README.md');
  const match = readFileSync(readmePath, 'utf-8').match(/Captured (\d{4}-\d{2}-\d{2})/u);
  if (!match) {
    throw new Error(`${readmePath}: no "Captured <date>" line; cannot derive sourceFetchedAt`);
  }
  return match[1];
}

const bySlug = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
const sort = (rows) => [...rows].sort(bySlug);

/**
 * Assemble the full runtime catalog from the v0.13.3 source dirs.
 * Deterministic: same source data -> same sorted collections, same warnings
 * and same provenance.packHash (only generatedAt moves).
 *
 * @param {{ sourceDir: string, wikiExtractedDir: string }} dirs
 * @returns {object} catalog ready for LyrianRuntimeCatalogSchema.parse
 */
export function assembleCatalog({ sourceDir, wikiExtractedDir }) {
  const races = ingestRaces(sourceDir, wikiExtractedDir);
  const keywords = ingestKeywords(sourceDir);
  const classes = ingestClasses(sourceDir);
  const abilities = ingestAbilities(sourceDir);
  const breakthroughs = ingestBreakthroughs(sourceDir);
  const items = ingestItems(sourceDir);
  const lore = ingestLore(sourceDir, wikiExtractedDir);

  const warnings = [
    ...races.warnings,
    ...keywords.warnings,
    ...classes.warnings,
    ...abilities.warnings,
    ...breakthroughs.warnings,
    ...items.warnings,
    ...lore.warnings,
  ];

  const catalog = {
    provenance: {
      provider: PROVIDER,
      rulesVersion: RULES_VERSION,
      packHash: '', // replaced below with the canonical-payload digest
      sourceFetchedAt: readSourceFetchedAt(sourceDir),
      generatedAt: '', // replaced by main() with the wall-clock stamp
      warnings,
    },
    primaryRaces: sort(races.primaryRaces),
    ancestries: sort(races.ancestries),
    classes: sort(classes.classes),
    keyAbilities: sort(classes.keyAbilities),
    trueAbilities: sort(abilities.trueAbilities),
    breakthroughs: sort(breakthroughs.breakthroughs),
    keywords: sort(keywords.keywords),
    items: sort(items.items),
    weaponGroups: sort(items.weaponGroups),
    armorTypes: sort(items.armorTypes),
    lore: sort(lore.lore),
  };
  catalog.provenance.packHash = catalogPackHash(catalog);
  return catalog;
}

function main() {
  for (const [label, dir] of [
    ['LYRIAN_SOURCE_DIR', sourceDir],
    ['LYRIAN_WIKI_EXTRACTED_DIR', wikiExtractedDir],
  ]) {
    if (!existsSync(dir)) {
      throw new Error(`${label} dir not found: ${dir}`);
    }
  }

  const catalog = assembleCatalog({ sourceDir, wikiExtractedDir });
  catalog.provenance.generatedAt = new Date().toISOString();
  LyrianRuntimeCatalogSchema.parse(catalog); // fail loudly before writing

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');

  const counts = Object.fromEntries(COLLECTIONS.map((name) => [name, catalog[name].length]));
  console.log(JSON.stringify({
    outputPath,
    sourceDir,
    wikiExtractedDir,
    packHash: catalog.provenance.packHash,
    counts,
    warnings: catalog.provenance.warnings.length,
  }, null, 2));
}

// assembleCatalog/catalogPackHash are exported for tests; the write happens
// only on direct invocation.
const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main();
}