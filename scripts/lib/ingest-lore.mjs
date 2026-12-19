/**
 * ingest-lore.mjs — Parse the Lyrian Chronicles v0.13.3 lore sources into
 * records conforming strictly to LyrianLoreEntrySchema
 * (src/content/lyrian-catalog.schema.ts):
 *
 *   - settings-guide.json / rulebook.json: a single { id, content } doc whose
 *     content is one Base64 HTML blob. It is split at <h1>..<h6> headings
 *     into section-level entries: `title` is the decoded heading, `section`
 *     the heading hierarchy path ("Main Locations > Westria"), and `body`
 *     the decoded text between this heading and the next. Content before
 *     the first heading becomes a doc-level entry titled after the doc.
 *   - wiki extracted sheets (sheet-deities.md, sheet-cultures.md,
 *     sheet-regions.md): "||"-delimited rows; the first cell is the title
 *     and the remaining cells become "Header: value" body lines. The
 *     extraction front matter and intro lines before the header row are
 *     skipped.
 *
 * ingestLore(sourceDir, wikiExtractedDir?) returns { lore, warnings }; the
 * wiki dir is optional (gracefully skipped when omitted or missing).
 * Slugs are "<source>-<slugifyLyrian(title)>" with -2-style suffixes on
 * collision (the rulebook repeats several headings); entry `id` equals the
 * slug because lore sections carry no source-side id.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodeBase64IfEncoded,
  decodeLyrianText,
  slugifyLyrian,
} from './lyrian-decode.mjs';

/** Matches well-formed <h1>..<h6> headings (closing tag, case-insensitive). */
const HEADING_RE = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;

/** Wiki extracted sheets ingested as lore, in source-tag order. */
const WIKI_SHEETS = [
  { file: 'sheet-deities.md', source: 'deities', section: 'Deities' },
  { file: 'sheet-cultures.md', source: 'cultures', section: 'Cultures' },
  { file: 'sheet-regions.md', source: 'regions', section: 'Regions' },
];

/**
 * @typedef {Object} LyrianLoreRecord
 * @property {string} id equals slug (lore sections have no source-side id)
 * @property {string} slug "<source>-<slugifyLyrian(title)>"
 * @property {string} title decoded heading text / wiki sheet row name
 * @property {string} source LyrianLoreSourceSchema value
 * @property {string} section heading hierarchy path ("Main Locations > Westria")
 * @property {string} body decoded plain text / light Markdown, no Base64 or HTML
 */

/**
 * Append one lore entry, assigning a globally unique slug and collecting
 * warnings for slug collisions and empty bodies.
 */
function pushLore(state, source, title, section, body, lore, warnings) {
  const base = `${source}-${slugifyLyrian(title) || 'untitled'}`;
  let slug = base;
  let n = 2;
  while (state.seenSlugs.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  state.seenSlugs.add(slug);

  if (slug !== base) {
    warnings.push(
      `lore "${title}" (${source}): slug "${base}" already used; disambiguated to "${slug}"`
    );
  }
  if (body === '') {
    warnings.push(`lore "${title}" (${source}): empty body for section "${slug}"`);
  }

  lore.push({ id: slug, slug, title, source, section, body });
}

/**
 * Ingest one { id, content } Base64-HTML doc (settings-guide / rulebook)
 * into heading-section lore entries.
 */
function ingestJsonDoc(state, sourceDir, fileName, source, docLabel, lore, warnings) {
  const filePath = join(sourceDir, fileName);
  let doc;
  try {
    doc = JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch (err) {
    throw new Error(`Cannot read ${fileName} from ${sourceDir}: ${err.message}`);
  }
  if (typeof doc?.content !== 'string') {
    throw new Error(`${filePath}: expected a doc with a string "content" field`);
  }

  const html = decodeBase64IfEncoded(doc.content);
  const headings = [...html.matchAll(HEADING_RE)].map((m) => ({
    level: Number(m[1]),
    title: decodeLyrianText(m[2]),
    start: m.index,
    end: m.index + m[0].length,
  }));

  if (headings.length === 0) {
    warnings.push(`${filePath}: no headings found; doc skipped`);
    return;
  }

  // Content before the first heading becomes a doc-level entry.
  const preamble = decodeLyrianText(html.slice(0, headings[0].start));
  if (preamble !== '') {
    pushLore(state, source, docLabel, docLabel, preamble, lore, warnings);
  }

  // Walk headings in order; `section` is the ancestor-heading path including
  // the heading itself, rebuilt from a level stack.
  const stack = [];
  for (let i = 0; i < headings.length; i += 1) {
    const heading = headings[i];
    while (stack.length && stack[stack.length - 1].level >= heading.level) {
      stack.pop();
    }
    stack.push({ level: heading.level, title: heading.title });

    const bodyEnd = i + 1 < headings.length ? headings[i + 1].start : html.length;
    const body = decodeLyrianText(html.slice(heading.end, bodyEnd));
    pushLore(state, source, heading.title, stack.map((s) => s.title).join(' > '), body, lore, warnings);
  }
}

/**
 * Ingest one wiki extracted sheet ("||"-delimited rows) into lore entries.
 */
function ingestWikiSheet(state, wikiDir, sheet, lore, warnings) {
  const filePath = join(wikiDir, sheet.file);
  if (!existsSync(filePath)) {
    warnings.push(`wiki sheet not found: ${filePath}`);
    return;
  }

  const lines = readFileSync(filePath, 'utf-8').split('\n');
  // The header row is the first line containing "||"; everything before it
  // (front matter, sheet title, source comment, intro notes) is skipped.
  const headerIndex = lines.findIndex((line) => line.includes('||'));
  if (headerIndex === -1) {
    warnings.push(`${filePath}: no "||" header row found; sheet skipped`);
    return;
  }

  const headers = lines[headerIndex].split('||').map((cell) => cell.trim());
  for (const line of lines.slice(headerIndex + 1)) {
    if (!line.includes('||')) continue;
    const cells = line.split('||').map((cell) => cell.trim());
    const [title, ...rest] = cells;
    if (title === '') continue;

    const body = rest
      .map((cell, i) => `${headers[i + 1] ?? `Column ${i + 2}`}: ${cell}`)
      .join('\n\n');
    pushLore(state, sheet.source, title, sheet.section, body, lore, warnings);
  }
}

/**
 * Ingest the Lyrian lore sources from a v0.13.3 source dir (and optionally
 * the wiki extracted-sheets dir) into LyrianLoreEntrySchema-shaped records.
 *
 * @param {string} sourceDir directory containing settings-guide.json and
 *   rulebook.json (e.g. LYRIAN_SOURCE_DIR / "raw/Website Data/RPG v0.13.3")
 * @param {string} [wikiExtractedDir] directory containing sheet-deities.md,
 *   sheet-cultures.md and sheet-regions.md; omitted or missing dirs are
 *   skipped gracefully (with a warning when the dir was passed but absent)
 * @returns {{ lore: LyrianLoreRecord[], warnings: string[] }}
 */
export function ingestLore(sourceDir, wikiExtractedDir) {
  const lore = [];
  const warnings = [];
  const state = { seenSlugs: new Set() };

  ingestJsonDoc(
    state,
    sourceDir,
    'settings-guide.json',
    'settings-guide',
    'Settings Guide',
    lore,
    warnings
  );
  ingestJsonDoc(state, sourceDir, 'rulebook.json', 'rulebook', 'Rulebook', lore, warnings);

  if (wikiExtractedDir === undefined || wikiExtractedDir === null || wikiExtractedDir === '') {
    return { lore, warnings };
  }
  if (!existsSync(wikiExtractedDir)) {
    warnings.push(`wiki extracted dir not found: ${wikiExtractedDir}`);
    return { lore, warnings };
  }
  for (const sheet of WIKI_SHEETS) {
    ingestWikiSheet(state, wikiExtractedDir, sheet, lore, warnings);
  }

  return { lore, warnings };
}