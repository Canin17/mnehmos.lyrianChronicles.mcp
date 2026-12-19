/**
 * ingest-races.mjs — P1.3: ingest the 5 Lyrian Chronicles v0.13.3 primary
 * races and 44 sub-races (ancestries) into the catalog shapes defined by
 * src/content/lyrian-catalog.schema.ts (LyrianPrimaryRaceSchema /
 * LyrianAncestrySchema, both strict).
 *
 * Sources:
 *   <sourceDir>/primary-races.json      — 5 records (required)
 *   <sourceDir>/ancestries.json         — 44 records (required)
 *   <wikiExtractedDir>/sheet-sizes.md     — canonical size categories (optional)
 *   <wikiExtractedDir>/sheet-lifespans.md — per-primary-race lifespans (optional)
 *   <wikiExtractedDir>/sheet-cultures.md  — Demon (Sorthen) military clans (optional)
 *
 * Text fields are Base64-encoded HTML or plain PER VALUE (never per field),
 * so everything goes through decodeLyrianText from ./lyrian-decode.mjs.
 * The optional wiki sheets enrich size/lifespan/clan metadata; the ingest
 * degrades gracefully (warnings, empty values) when they are absent.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText, slugifyLyrian } from './lyrian-decode.mjs';

// Rulebook "Choose Main Stats and Sub Stats": 4 main stats, 5 sub stats.
// Option pools for choice-style bonuses (e.g. Human: "the main stat of your
// choice and +1 in the substat of your choice").
const MAIN_STATS = ['Power', 'Focus', 'Agility', 'Toughness'];
const SUB_STATS = ['Fitness', 'Cunning', 'Reason', 'Awareness', 'Presence'];
const ALL_STATS = [...MAIN_STATS, ...SUB_STATS];

// Single-letter size abbreviations seen in v0.13.x descriptions ("Size: M").
const SIZE_ABBREVIATIONS = { S: 'Small', M: 'Medium', L: 'Large' };

function readJsonArray(filePath) {
  const data = JSON.parse(readFileSync(filePath, 'utf-8'));
  if (!Array.isArray(data)) throw new Error(`${filePath}: expected a JSON array`);
  return data;
}

/** sheet-sizes.md "Size || Feet" rows -> canonical size category names. */
function parseSizesSheet(text) {
  const sizes = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z]+)\s*\|\|\s*(.+?)\s*$/);
    if (m && m[1] !== 'Size') sizes.push(m[1]);
  }
  return sizes;
}

/** sheet-lifespans.md "Race || Lifespan" rows -> race name -> lifespan. */
function parseLifespansSheet(text) {
  const lifespans = new Map();
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z]+)\s*\|\|\s*(.+?)\s*$/);
    if (m && m[1] !== 'Race') lifespans.set(m[1], m[2]);
  }
  return lifespans;
}

/**
 * Demon clans are wiki lore, not JSON. sheet-cultures.md (Sorthen) names the
 * Sorthen military clans in one sentence: "Among the notable military units
 * are the Saboteurs, ...; the Aerial Mages, ...; and the Magical Artillery, ...".
 * shortcut: one fixed sentence pattern — re-check if the sheet rewords it.
 */
function parseDemonClans(text) {
  const m = text.match(/notable military units are the\s+([^.]+)\./);
  if (!m) return [];
  const clans = [];
  for (const part of m[1].split(/\s*;\s*/)) {
    // The capture above already consumed the first "the"; later clauses keep
    // "the" / "and the".
    const clan = part.match(/^(?:and\s+)?(?:the\s+)?([A-Z][^,]*?),/);
    if (clan) clans.push(clan[1].trim());
  }
  return clans;
}

/**
 * Structured stat bonuses from decoded attribute text. Deterministic forms:
 *   "You gain +1 in toughness and +1 in awareness."
 *     -> [{ stat: 'Toughness', bonus: 1 }, { stat: 'Awareness', bonus: 1 }]
 *   "... +1 in the main stat of your choice ... of your choice."
 *     -> { count: <number of "+N in" clauses>, options: <all 9 rulebook stats> }
 * The source text is always kept intact alongside this (attributesText).
 */
function parseStatBonuses(text, warnings, label) {
  if (!text) return [];
  if (/\bof your choice\b/i.test(text)) {
    const count = (text.match(/\+\d+\s+in\s+/g) || []).length;
    return { count, options: [...ALL_STATS] };
  }
  const bonuses = [];
  for (const m of text.matchAll(/\+(\d+)\s+in\s+([A-Za-z]+)/g)) {
    const stat = m[2].charAt(0).toUpperCase() + m[2].slice(1);
    if (!ALL_STATS.includes(stat)) {
      warnings.push(`${label}: stat bonus names unknown stat "${stat}"`);
    }
    bonuses.push({ stat, bonus: Number.parseInt(m[1], 10) });
  }
  return bonuses;
}

/**
 * Language list from "You can speak, read and write X, as well as Y." text.
 * Fragments that are not proper names ("the special dialect of your sub-race",
 * "another Language of your choice") fail the name shape and drop out.
 * shortcut: generic clauses ("one common weapon group", clan skills) stay in
 * proficienciesText only — revisit if named weapons must be listed.
 */
function parseProficiencies(text) {
  const m = text.match(/\bwrite\s+([^.]+)\./);
  if (!m) return [];
  return m[1]
    .split(/,|\s+as well as\s+|\s+and\s+/i)
    .map((s) => s.trim())
    .filter((s) => /^[A-Z][A-Za-z-]+$/.test(s));
}

/** "Size: X" marker from decoded description text, normalized to a category. */
function extractSize(text, knownSizes, warnings, label) {
  const m = text.match(/Size:\s*([A-Za-z]+)/);
  if (!m) {
    warnings.push(`${label}: no "Size:" marker in description; size left empty`);
    return '';
  }
  const size = SIZE_ABBREVIATIONS[m[1]] ?? m[1];
  if (knownSizes.length > 0 && !knownSizes.includes(size)) {
    warnings.push(`${label}: size "${size}" is not a sheet-sizes.md category`);
  }
  return size;
}

/**
 * Ingest primary races + ancestries from the v0.13.3 website export.
 *
 * @param {string} sourceDir  directory holding primary-races.json + ancestries.json
 * @param {string} [wikiExtractedDir]  directory holding the wiki extracted
 *   sheets (sheet-sizes.md, sheet-lifespans.md, sheet-cultures.md); optional
 * @returns {{ primaryRaces: object[], ancestries: object[], warnings: string[] }}
 */
export function ingestRaces(sourceDir, wikiExtractedDir) {
  const warnings = [];
  const primaryRaceRaw = readJsonArray(join(sourceDir, 'primary-races.json'));
  const ancestryRaw = readJsonArray(join(sourceDir, 'ancestries.json'));

  // --- Optional wiki sheet enrichment -------------------------------------
  let knownSizes = [];
  const lifespans = new Map(); // race slug -> lifespan text
  let demonClans = [];
  if (wikiExtractedDir) {
    const sizesPath = join(wikiExtractedDir, 'sheet-sizes.md');
    const lifespansPath = join(wikiExtractedDir, 'sheet-lifespans.md');
    const culturesPath = join(wikiExtractedDir, 'sheet-cultures.md');
    if (existsSync(sizesPath)) {
      knownSizes = parseSizesSheet(readFileSync(sizesPath, 'utf-8'));
    } else {
      warnings.push('sheet-sizes.md not found; size categories are not validated');
    }
    if (existsSync(lifespansPath)) {
      for (const [raceName, lifespan] of parseLifespansSheet(readFileSync(lifespansPath, 'utf-8'))) {
        lifespans.set(slugifyLyrian(raceName), lifespan);
      }
    } else {
      warnings.push('sheet-lifespans.md not found; lifespans stay empty');
    }
    if (existsSync(culturesPath)) {
      demonClans = parseDemonClans(readFileSync(culturesPath, 'utf-8'));
      if (demonClans.length === 0) {
        warnings.push('sheet-cultures.md found but no Demon clans parsed from it');
      }
    } else {
      warnings.push('sheet-cultures.md not found; Demon clans stay empty');
    }
  } else {
    warnings.push('wiki extracted dir not provided; lifespans and Demon clans stay empty');
  }

  // --- Primary races -------------------------------------------------------
  const primaryRaces = [];
  const raceSlugByName = new Map();
  for (const raw of primaryRaceRaw) {
    const label = `primary race "${raw.name ?? raw.primaryRaceId}"`;
    const slug = raw.primaryRaceId || slugifyLyrian(raw.name);
    const description = decodeLyrianText(raw.description);
    const attributesText = decodeLyrianText(raw.attributes);
    const proficienciesText = decodeLyrianText(raw.proficiencies);
    const race = {
      id: raw.id,
      indexId: raw.indexId,
      slug,
      name: raw.name,
      description,
      attributesText,
      statBonuses: parseStatBonuses(attributesText, warnings, label),
      proficienciesText,
      proficiencies: parseProficiencies(proficienciesText),
      size: extractSize(description, knownSizes, warnings, label),
      lifespan: lifespans.get(slug) ?? '',
      imageSmUrl: raw.imageSmUrl ?? ''
    };
    if (slug === 'demon' && demonClans.length > 0) race.clans = [...demonClans];
    raceSlugByName.set(String(raw.name ?? '').toLowerCase(), slug);
    primaryRaces.push(race);
  }

  // --- Ancestries (sub-races) ----------------------------------------------
  const raceSlugs = new Set(primaryRaces.map((r) => r.slug));
  const lifespanBySlug = new Map(primaryRaces.map((r) => [r.slug, r.lifespan]));

  const ancestries = [];
  for (const raw of ancestryRaw) {
    const label = `ancestry "${raw.ancestryId ?? raw.name}"`;
    const slug = raw.ancestryId || slugifyLyrian(raw.name);
    const description = decodeLyrianText(raw.description);

    // Raw primaryRace holds the race NAME ("Youkai"); normalize to the slug.
    const rawPrimary = String(raw.primaryRace ?? '').trim();
    let primaryRace = raceSlugByName.get(rawPrimary.toLowerCase());
    if (!primaryRace && raceSlugs.has(rawPrimary.toLowerCase())) {
      primaryRace = rawPrimary.toLowerCase();
    }
    if (!primaryRace) primaryRace = slugifyLyrian(rawPrimary);
    if (!raceSlugs.has(primaryRace)) {
      warnings.push(`${label}: primaryRace "${rawPrimary}" did not match any primary race`);
    }

    ancestries.push({
      id: raw.id,
      indexId: raw.indexId,
      slug,
      name: raw.name,
      primaryRace,
      description,
      // trait1 is an ability indexId UUID or trait text per record; the
      // catalog keeps the decoded value as-is.
      traits: [decodeLyrianText(raw.trait1)].filter((t) => t !== ''),
      // v0.13.3 ancestries carry traits (abilities), not stat bonuses; the
      // parser still runs so future "+N in <stat>" text is captured.
      statBonuses: parseStatBonuses(description, warnings, label),
      size: extractSize(description, knownSizes, warnings, label),
      // The wiki sheets only define lifespans per primary race; sub-races
      // inherit their primary race's lifespan.
      lifespan: lifespanBySlug.get(primaryRace) ?? '',
      imageSmUrl: raw.imageSmUrl ?? ''
    });
  }

  return { primaryRaces, ancestries, warnings };
}