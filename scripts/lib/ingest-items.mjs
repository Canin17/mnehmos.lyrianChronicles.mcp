/**
 * ingest-items.mjs — join the Lyrian Chronicles v0.13.3 item exports into
 * catalog records conforming to LyrianItemSchema / LyrianWeaponGroupSchema /
 * LyrianArmorTypeSchema (src/content/lyrian-catalog.schema.ts), and extract
 * the canonical weapon groups and armor types from the rulebook.
 *
 * Inputs (all from "RPG v0.13.3"):
 *   items.json         208 base records (identity, type, subType, cost)
 *   item-details.json  208 detail records keyed by the itemId slug (Base64
 *                      HTML description + burden/activation/crafting/fuel/
 *                      shell values)
 *   rulebook.json      the rulebook document — the Weapon Groups sections,
 *                      the Armor paragraphs and the Burden values list
 *
 * Join: item-details.json is keyed by the itemId slug; ids/indexIds and the
 * shared name/type/subType/cost fields agree 1:1 across both files (verified
 * on the real corpus). Catalog slug = the itemId (the entity-specific site
 * id field), matching the ingest-classes convention.
 *
 * Numeric parsing: cost ('500 Clim', '500c', '700 clim', '2000/4000/...')
 * takes the leading integer and keeps the raw text as costText; burden and
 * craftingPoints parse the same way. Upstream sentinels ('' / '-' / '--',
 * plus 'Varies' for cost) become null/''; genuine quirks ('Original Weapon
 * + 3000', 'lol', 'No') become null and land in warnings instead of being
 * silently dropped.
 *
 * Text fields run through decodeLyrianText: Base64 encoding is per-value
 * (description is always encoded; the stat fields are plain), so the
 * detector decides per string, never per field name.
 *
 * Weapon groups (Melee/Ranged/Specialized/Channeling/Artisan) and armor
 * types (Light/Medium/Heavy/Shield/Greatshield) are derived from the
 * rulebook: each weapon group's description is its rulebook section text,
 * each armor type's description is its rulebook paragraph plus the exact
 * Burden value from the "Burden values" list. Derived records have no
 * upstream Mongo id, so id mirrors the slug.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText, slugifyLyrian } from './lyrian-decode.mjs';

/** Upstream "not set" markers for numeric fields. */
const ABSENT = new Set(['', '-', '--']);
/** 'Varies' is a deliberate price marker, not a data-entry quirk. */
const COST_ABSENT = new Set(['', '-', '--', 'Varies']);

/** Leading integer of a raw value, or null ('500 Clim' -> 500, 'lol' -> null). */
function leadingInt(text) {
  const match = text.match(/^(\d+)/);
  return match ? Number(match[1]) : null;
}

/** Decoded text with absent markers collapsed to ''. */
function normalizeTextField(value) {
  const text = decodeLyrianText(value);
  return ABSENT.has(text) ? '' : text;
}

/** Shell sizes normalize to the S/M/L codes the site itself uses. */
function normalizeShellSize(value) {
  const text = normalizeTextField(value);
  if (text === '') return '';
  const upper = text.toUpperCase();
  return { SMALL: 'S', MEDIUM: 'M', LARGE: 'L' }[upper] ?? upper;
}

function readJson(sourceDir, file) {
  return JSON.parse(readFileSync(join(sourceDir, file), 'utf8'));
}

/**
 * Map one items.json record (+ its item-details entry) to a catalog item.
 * Pushes a warning per unparseable upstream value and for missing details.
 */
function mapItem(record, detail, warnings) {
  const d = detail ?? {};
  const slug = record.itemId;
  if (!detail) {
    warnings.push(`items ${slug}: missing entry in item-details.json`);
  }

  // Details win over the base record; the base record carries cost as fallback.
  const costText = String(d.cost ?? record.cost ?? '').trim();
  let cost = null;
  if (!COST_ABSENT.has(costText)) {
    cost = leadingInt(costText);
    if (cost === null) warnings.push(`items ${slug}: unparseable cost ${JSON.stringify(costText)}`);
  }

  const burdenText = String(d.burden ?? '').trim();
  let burden = null;
  if (!ABSENT.has(burdenText)) {
    burden = leadingInt(burdenText);
    if (burden === null) warnings.push(`items ${slug}: unparseable burden ${JSON.stringify(burdenText)}`);
  }

  // craftingPoints is absent on 29/208 records (plain omission, not a quirk).
  let craftingPoints = null;
  if (d.craftingPoints !== undefined && d.craftingPoints !== null) {
    const pointsText = String(d.craftingPoints).trim();
    if (!ABSENT.has(pointsText)) {
      craftingPoints = leadingInt(pointsText);
      if (craftingPoints === null) {
        warnings.push(`items ${slug}: unparseable craftingPoints ${JSON.stringify(pointsText)}`);
      }
    }
  }

  // Images have no first-class schema fields; extra is the overflow slot.
  const extra = {};
  for (const key of ['imageSmUrl', 'imageLgUrl', 'imageAlignment']) {
    const value = d[key] ?? record[key];
    if (typeof value === 'string' && value !== '') extra[key] = value;
  }

  return {
    id: record.id,
    indexId: record.indexId,
    slug,
    name: record.name,
    type: record.type,
    subType: record.subType,
    description: decodeLyrianText(d.description ?? record.description ?? ''),
    cost,
    costText,
    burden,
    activationCost: normalizeTextField(d.activationCost),
    craftingPoints,
    craftingType: normalizeTextField(d.craftingType),
    fuelUsage: normalizeTextField(d.fuelUsage),
    shellSize: normalizeShellSize(d.shellSize),
    extra,
  };
}

/** The five Weapon Groups sections, in rulebook order. */
const WEAPON_GROUP_TITLES = [
  'Melee Weapons',
  'Ranged Weapons',
  'Specialized Weapons',
  'Channeling Weapons',
  'Artisan Weapons',
];

/** Armor paragraph label -> catalog name + Burden values list key. */
const ARMOR_PARAGRAPHS = [
  { name: 'Light', label: /^Light Armor:\s*/, burdenKey: 'Light armor' },
  { name: 'Medium', label: /^Medium Armor:\s*/, burdenKey: 'Medium armor' },
  { name: 'Heavy', label: /^Heavy Armor:\s*/, burdenKey: 'Heavy armor' },
  { name: 'Shield', label: /^Shields:\s*/, burdenKey: 'Shield' },
  { name: 'Greatshield', label: /^Greatshields \(Specialty Shield\):\s*/, burdenKey: 'Greatshield' },
];

/** Derived-record id/slug for a rulebook section (no upstream Mongo id). */
function derivedRecord(name) {
  const slug = slugifyLyrian(name);
  return { id: slug, slug, name };
}

/**
 * Parse "- Label: N" burden entries from the rulebook "Burden values" list.
 * The heading is followed by a blank line before the bullets upstream.
 */
function readBurdenValues(lines, headingIndex) {
  const burdens = {};
  let started = false;
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') {
      if (started) break;
      continue;
    }
    started = true;
    const match = line.match(/^- (.+?):\s*(\d+)$/);
    if (match) burdens[match[1]] = Number(match[2]);
  }
  return burdens;
}

/**
 * Extract weapon groups and armor types from the decoded rulebook text.
 * Headings are standalone lines (htmlToPlainText drops h1-h6 markers); the
 * real corpus has each of them unique inside its section window.
 */
function extractRulebookCatalog(sourceDir, warnings) {
  if (!existsSync(join(sourceDir, 'rulebook.json'))) {
    warnings.push('rulebook.json missing from source directory; weaponGroups and armorTypes are empty');
    return { weaponGroups: [], armorTypes: [] };
  }
  const rulebook = readJson(sourceDir, 'rulebook.json');
  const lines = decodeLyrianText(rulebook.content).split('\n');
  const findHeading = (title, from) =>
    lines.findIndex((line, i) => i >= from && line.trim() === title);

  // --- Weapon groups: section text between category headings ---------------
  const weaponGroups = [];
  const wgStart = findHeading('Weapon Groups', 0);
  if (wgStart < 0) {
    warnings.push('rulebook: "Weapon Groups" section not found');
  } else {
    const armorIdx = findHeading('Armor', wgStart + 1);
    const sectionEnd = armorIdx >= 0 ? armorIdx : lines.length;
    for (const title of WEAPON_GROUP_TITLES) {
      const start = findHeading(title, wgStart + 1);
      if (start < 0 || start >= sectionEnd) {
        warnings.push(`rulebook: weapon group section not found: ${JSON.stringify(title)}`);
        continue;
      }
      let bodyEnd = sectionEnd;
      for (const other of WEAPON_GROUP_TITLES) {
        const idx = findHeading(other, start + 1);
        if (idx > start && idx < bodyEnd) bodyEnd = idx;
      }
      weaponGroups.push({
        ...derivedRecord(title),
        description: lines.slice(start + 1, bodyEnd).join('\n').trim(),
      });
    }
  }

  // --- Armor types: paragraphs + exact Burden values ------------------------
  const armorTypes = [];
  const armorStart = findHeading('Armor', 0);
  if (armorStart < 0) {
    warnings.push('rulebook: "Armor" section not found');
  } else {
    const armorModIdx = findHeading('Armor Modifications', armorStart + 1);
    const armorEnd = armorModIdx >= 0 ? armorModIdx : lines.length;
    const section = lines.slice(armorStart + 1, armorEnd);

    const burdenStart = findHeading('Burden values', 0);
    const burdens =
      burdenStart >= 0
        ? readBurdenValues(lines, burdenStart)
        : (warnings.push('rulebook: "Burden values" section not found'), {});

    for (const { name, label, burdenKey } of ARMOR_PARAGRAPHS) {
      const line = section.map((l) => l.trim()).find((l) => label.test(l));
      if (line === undefined) {
        warnings.push(`rulebook: armor paragraph not found: ${name}`);
        continue;
      }
      let description = line.replace(label, '');
      const burden = burdens[burdenKey];
      if (burden === undefined) {
        warnings.push(`rulebook: no Burden values entry for armor type ${name}`);
      } else {
        description += ` Burden: ${burden}.`;
      }
      armorTypes.push({ ...derivedRecord(name), description });
    }
  }

  return { weaponGroups, armorTypes };
}

/**
 * Ingest items, weapon groups and armor types from an "RPG v0.13.3" source
 * directory.
 *
 * @param {string} sourceDir directory holding items.json, item-details.json
 *   and rulebook.json (the LYRIAN_SOURCE_DIR export)
 * @returns {{ items: object[], weaponGroups: object[], armorTypes: object[],
 *   warnings: string[] }} records shaped for LyrianItemSchema /
 *   LyrianWeaponGroupSchema / LyrianArmorTypeSchema
 */
export function ingestItems(sourceDir) {
  const itemRecords = readJson(sourceDir, 'items.json');
  const itemDetails = readJson(sourceDir, 'item-details.json');
  const warnings = [];

  const items = itemRecords.map((record) => mapItem(record, itemDetails[record.itemId], warnings));
  const { weaponGroups, armorTypes } = extractRulebookCatalog(sourceDir, warnings);

  return { items, weaponGroups, armorTypes, warnings };
}