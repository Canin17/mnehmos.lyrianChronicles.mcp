/**
 * Tests for scripts/lib/ingest-lore.mjs (P1.9).
 *
 * The corpus block runs against the real v0.13.3 website export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3") plus the wiki
 * extracted sheets ("Lyrian chronicals wiki/raw/extracted") and self-skips
 * when the local wiki checkout is absent (CI only checks out the repo).
 * The synthetic block builds a minimal source dir + wiki dir so heading
 * splitting, section hierarchy, slug collisions, empty container headings
 * and the optional-wiki behavior are exercised even without the corpus.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestLore } from '../../scripts/lib/ingest-lore.mjs';
import { decodeLyrianText, isLikelyBase64Html } from '../../scripts/lib/lyrian-decode.mjs';
import {
  LyrianLoreEntrySchema,
  LyrianLoreSourceSchema,
} from '../../src/content/lyrian-catalog.schema';

const SOURCE_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';

const WIKI_DIR =
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';

const CORPUS_FILES = [
  join(SOURCE_DIR, 'settings-guide.json'),
  join(SOURCE_DIR, 'rulebook.json'),
  join(WIKI_DIR, 'sheet-deities.md'),
  join(WIKI_DIR, 'sheet-cultures.md'),
  join(WIKI_DIR, 'sheet-regions.md'),
];
const corpusAvailable = CORPUS_FILES.every((file) => existsSync(file));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

// --- Synthetic fixtures -----------------------------------------------------

const SETTINGS_FIXTURE = [
  '<h2>Main Locations</h2>',
  '<p>The continent intro.</p>',
  '<h3>Testoria</h3>',
  '<p>Testoria is a <strong>test</strong> nation &amp; proud. HP &lt; 100.</p>',
  '<h3>Testoria</h3>',
  '<p>Second Testoria section.</p>',
  '<h2>Empty Container</h2>',
  '<h3>Child Of Empty</h3>',
  '<p>Child body.</p>',
].join('\n');

const RULEBOOK_FIXTURE = [
  '<h2>Rules</h2>',
  '<p>Core rules.</p>',
  '<h3>Combat</h3>',
  '<p>Combat rules &gt; basics.</p>',
].join('\n');

const DEITIES_FIXTURE = [
  '---',
  'source: fixture/Diety Lookup.html',
  'ingested: 2026-01-01',
  'sha256: abc123',
  '---',
  '',
  '# sheet-deities.md',
  '<!-- source: fixture/Diety Lookup.html -->',
  '',
  'Deity || Description',
  'Testgod || (Type Holy) tester deity.',
  '',
].join('\n');

const CULTURES_FIXTURE = [
  '---',
  'source: fixture/Regional Cultural Setting.html',
  'ingested: 2026-01-01',
  'sha256: def456',
  '---',
  '',
  '# sheet-cultures.md',
  '<!-- source: fixture/Regional Cultural Setting.html -->',
  '',
  'Note this is just a data dump from somewhere.',
  'Main Locations The Lyrian Penninsula is magic-rich.',
  'Location || Cultural Background || Description',
  'Testland || Nordic || Proud testers.',
  '',
].join('\n');

const REGIONS_FIXTURE = [
  '---',
  'source: fixture/Regions Lookup.html',
  'ingested: 2026-01-01',
  'sha256: 789bcd',
  '---',
  '',
  '# sheet-regions.md',
  '',
  'Region/Location || Earth Cultural Reference',
  'Testregion || Norse',
  '',
].join('\n');

function b64Doc(id: string, html: string) {
  return JSON.stringify({ id, content: Buffer.from(html, 'utf-8').toString('base64') });
}

// --- Synthetic corpus (always runs) -----------------------------------------

describe('ingestLore — synthetic fixtures', () => {
  let workDir: string;
  let srcDir: string;
  let wikiDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'ingest-lore-test-'));
    srcDir = join(workDir, 'src');
    wikiDir = join(workDir, 'wiki');
    mkdirSync(srcDir);
    mkdirSync(wikiDir);
    writeFileSync(join(srcDir, 'settings-guide.json'), b64Doc('fixture-sg', SETTINGS_FIXTURE));
    writeFileSync(join(srcDir, 'rulebook.json'), b64Doc('fixture-rb', RULEBOOK_FIXTURE));
    writeFileSync(join(wikiDir, 'sheet-deities.md'), DEITIES_FIXTURE);
    writeFileSync(join(wikiDir, 'sheet-cultures.md'), CULTURES_FIXTURE);
    writeFileSync(join(wikiDir, 'sheet-regions.md'), REGIONS_FIXTURE);
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('splits JSON docs into heading sections with hierarchy paths', () => {
    const { lore } = ingestLore(srcDir, wikiDir);
    expect(lore).toHaveLength(10);

    const sg = lore.filter((e) => e.source === 'settings-guide');
    expect(sg.map((e) => e.title)).toEqual([
      'Main Locations',
      'Testoria',
      'Testoria',
      'Empty Container',
      'Child Of Empty',
    ]);
    expect(sg[0].section).toBe('Main Locations');
    expect(sg[1].section).toBe('Main Locations > Testoria');
    expect(sg[4].section).toBe('Empty Container > Child Of Empty');

    const rb = lore.filter((e) => e.source === 'rulebook');
    expect(rb.map((e) => e.title)).toEqual(['Rules', 'Combat']);
    expect(rb[0].section).toBe('Rules');
    expect(rb[1].section).toBe('Rules > Combat');
  });

  it('decodes Base64 HTML into clean plain text (entities, tags)', () => {
    const { lore } = ingestLore(srcDir, wikiDir);
    const testoria = lore.find(
      (e) => e.source === 'settings-guide' && e.title === 'Testoria'
    );
    expect(testoria.body).toBe('Testoria is a test nation & proud. HP < 100.');
    const combat = lore.find((e) => e.source === 'rulebook' && e.title === 'Combat');
    expect(combat.body).toBe('Combat rules > basics.');
  });

  it('keeps empty-body container headings and warns about them', () => {
    const { lore, warnings } = ingestLore(srcDir, wikiDir);
    const empty = lore.find((e) => e.title === 'Empty Container');
    expect(empty).toBeDefined();
    expect(empty.body).toBe('');
    expect(warnings).toHaveLength(2);
    expect(
      warnings.some(
        (w) => w.includes('settings-guide-empty-container') && w.includes('empty body')
      )
    ).toBe(true);
  });

  it('disambiguates duplicate titles with slug suffixes', () => {
    const { lore, warnings } = ingestLore(srcDir, wikiDir);
    const slugs = lore
      .filter((e) => e.source === 'settings-guide' && e.title === 'Testoria')
      .map((e) => e.slug);
    expect(slugs).toEqual(['settings-guide-testoria', 'settings-guide-testoria-2']);
    expect(warnings.some((w) => w.includes('disambiguated'))).toBe(true);
  });

  it('parses wiki sheets: front matter skipped, cells labeled by header', () => {
    const { lore } = ingestLore(srcDir, wikiDir);

    const deity = lore.find((e) => e.source === 'deities');
    expect(deity.slug).toBe('deities-testgod');
    expect(deity.title).toBe('Testgod');
    expect(deity.section).toBe('Deities');
    expect(deity.body).toBe('Description: (Type Holy) tester deity.');

    const culture = lore.find((e) => e.source === 'cultures');
    expect(culture.slug).toBe('cultures-testland');
    expect(culture.section).toBe('Cultures');
    expect(culture.body).toBe('Cultural Background: Nordic\n\nDescription: Proud testers.');

    const region = lore.find((e) => e.source === 'regions');
    expect(region.slug).toBe('regions-testregion');
    expect(region.section).toBe('Regions');
    expect(region.body).toBe('Earth Cultural Reference: Norse');
  });

  it('treats the wiki dir as optional (omitted or missing)', () => {
    const without = ingestLore(srcDir);
    expect(without.lore).toHaveLength(7);
    expect(
      without.lore.every((e) => e.source === 'settings-guide' || e.source === 'rulebook')
    ).toBe(true);

    const missing = ingestLore(srcDir, join(workDir, 'no-such-dir'));
    expect(missing.lore).toHaveLength(7);
    expect(missing.warnings.some((w) => w.includes('wiki extracted dir not found'))).toBe(true);
  });

  it('warns per missing wiki sheet when the dir exists', () => {
    const partialDir = join(workDir, 'wiki-partial');
    mkdirSync(partialDir);
    writeFileSync(join(partialDir, 'sheet-deities.md'), DEITIES_FIXTURE);

    const { lore, warnings } = ingestLore(srcDir, partialDir);
    expect(lore.filter((e) => e.source === 'deities')).toHaveLength(1);
    expect(warnings.filter((w) => w.includes('wiki sheet not found'))).toHaveLength(2);
  });

  it('throws when a source JSON doc is missing', () => {
    const emptySrc = join(workDir, 'empty-src');
    mkdirSync(emptySrc);
    expect(() => ingestLore(emptySrc)).toThrow(/Cannot read settings-guide\.json/);
  });

  it('validates every synthetic entry against LyrianLoreEntrySchema', () => {
    const { lore } = ingestLore(srcDir, wikiDir);
    for (const entry of lore) {
      const result = LyrianLoreEntrySchema.safeParse(entry);
      expect(result.success, `${entry.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
      expect(entry.id).toBe(entry.slug);
      expect(LyrianLoreSourceSchema.safeParse(entry.source).success).toBe(true);
    }
  });
});

// --- Real v0.13.3 corpus -----------------------------------------------------

corpusDescribe('ingestLore — real v0.13.3 corpus', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!corpusAvailable) return;
  const { lore, warnings } = ingestLore(SOURCE_DIR, WIKI_DIR);

  const counts: Record<string, number> = {};
  for (const entry of lore) {
    counts[entry.source] = (counts[entry.source] ?? 0) + 1;
  }

  it('produces non-empty entries across all 5 sources', () => {
    expect(counts).toEqual({
      'settings-guide': 15,
      rulebook: 204,
      deities: 9,
      cultures: 6,
      regions: 12,
    });
    expect(lore).toHaveLength(246);
  });

  it('keeps every slug unique (id equals slug)', () => {
    const slugs = new Set(lore.map((e) => e.slug));
    expect(slugs.size).toBe(lore.length);
    for (const entry of lore) expect(entry.id).toBe(entry.slug);
  });

  it('validates every entry against LyrianLoreEntrySchema', () => {
    for (const entry of lore) {
      const result = LyrianLoreEntrySchema.safeParse(entry);
      expect(result.success, `${entry.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it('asserts clean plain text: no Base64, no HTML tags, decode-idempotent', () => {
    const tagRe = /<\/?[a-zA-Z][a-zA-Z0-9]*(\s[^>]*)?\/?>/;
    for (const entry of lore) {
      expect(isLikelyBase64Html(entry.body), entry.slug).toBe(false);
      expect(decodeLyrianText(entry.body), entry.slug).toBe(entry.body);
      expect(entry.body, entry.slug).not.toMatch(tagRe);
      expect(entry.title, entry.slug).not.toMatch(/<\/?[a-zA-Z]/);
    }
  });

  it('ingests the settings-guide nations, eras and conflict topics', () => {
    const sg = lore.filter((e) => e.source === 'settings-guide');
    for (const topic of [
      'Main Locations',
      'Westria',
      'Sorthen',
      'Northi',
      'Easter',
      'Axias',
      'Kirara',
      'History of Lyr',
      'The First Era: Dawn of Divinity',
      'The Second Era: The War of Four Swords',
      'Conflicts in Lyr',
      'The Euphoric Front',
      'The Cult of Heira',
      'Red Halo',
      'Fiends',
    ]) {
      expect(sg.some((e) => e.title === topic), topic).toBe(true);
    }

    const westria = sg.find((e) => e.title === 'Westria');
    expect(westria.slug).toBe('settings-guide-westria');
    expect(westria.section).toBe('Main Locations > Westria');
    expect(westria.body).toContain('Church of Kari');

    const historyOfLyr = sg.find((e) => e.title === 'History of Lyr');
    expect(historyOfLyr.section).toBe('History of Lyr');
    // Container heading: body lives in its child sections; kept + warned.
    expect(historyOfLyr.body).toBe('');
    expect(
      warnings.some((w) => w.includes('settings-guide-history-of-lyr') && w.includes('empty body'))
    ).toBe(true);
  });

  it('ingests rulebook sections with hierarchy and disambiguated duplicates', () => {
    const rb = lore.filter((e) => e.source === 'rulebook');

    const characterCreation = rb.find((e) => e.title === 'Character Creation');
    expect(characterCreation.section).toBe('Character Creation');

    const mainStats = rb.find((e) => e.title === 'Main Stats (5, 4, 4, 3)');
    expect(mainStats.section).toBe(
      'Character Creation > 2. Choose Main Stats and Sub Stats > Main Stats (5, 4, 4, 3)'
    );

    // &nbsp; in headings decodes cleanly.
    expect(rb.some((e) => e.slug === 'rulebook-1-choose-a-race' && e.title === '1. Choose a race')).toBe(true);

    const initiatives = rb.filter((e) => e.title === 'Initiative');
    expect(initiatives.map((e) => e.slug).sort()).toEqual([
      'rulebook-initiative',
      'rulebook-initiative-2',
    ]);
  });

  it('ingests the deities, cultures and regions wiki sheets', () => {
    const kari = lore.find((e) => e.source === 'deities' && e.title === 'Kari');
    expect(kari.slug).toBe('deities-kari');
    expect(kari.section).toBe('Deities');
    expect(kari.body).toContain('goddess of Light');

    const yggdrasil = lore.find((e) => e.source === 'deities' && e.title === 'Yggdrasil');
    expect(yggdrasil.body).toContain('the world itself');

    const culturesWestria = lore.find((e) => e.source === 'cultures' && e.title === 'Westria');
    expect(culturesWestria.slug).toBe('cultures-westria');
    expect(culturesWestria.body).toContain('Cultural Background: French');
    expect(culturesWestria.body).toContain('birthplace of humanity');

    const regionsNorthi = lore.find((e) => e.source === 'regions' && e.title === 'Northi');
    expect(regionsNorthi.slug).toBe('regions-northi');
    expect(regionsNorthi.body).toContain('Earth Cultural Reference: Welsh, German (Eisenstadt)');

    const dacquoise = lore.find((e) => e.source === 'regions' && e.title === 'Dacquoise (Nuren)');
    expect(dacquoise.slug).toBe('regions-dacquoise-nuren');
  });

  it('warns exactly for empty containers and duplicate rulebook titles', () => {
    const emptyBody = warnings.filter((w) => w.includes('empty body'));
    expect(emptyBody).toHaveLength(13); // 2 settings-guide + 11 rulebook containers
    expect(emptyBody.filter((w) => w.includes('settings-guide-'))).toHaveLength(2);
    expect(emptyBody.filter((w) => w.includes('rulebook-'))).toHaveLength(11);

    // 10 rulebook headings collide after slugification (exact repeats like
    // "Initiative" plus case/punctuation variants like "Gathering:").
    const duplicates = warnings.filter((w) => w.includes('disambiguated'));
    expect(duplicates).toHaveLength(10);
    expect(duplicates.every((w) => w.includes('rulebook-'))).toBe(true);
  });
});