/**
 * ingest-breakthroughs.mjs — map the Lyrian Chronicles v0.13.3 breakthrough
 * export into catalog records conforming to LyrianBreakthroughSchema
 * (src/content/lyrian-catalog.schema.ts).
 *
 * Input (from "RPG v0.13.3"):
 *   breakthroughs.json   90 records (identity, EXP cost, requirements,
 *                        description, optional ability link)
 *
 * - cost is a raw EXP string ("100", "0", ...): parsed to a non-negative
 *   integer, with a warning kept visible when it does not parse.
 * - requirements/description run through decodeLyrianText: Base64 encoding
 *   is per-value upstream (all 90 descriptions are encoded, requirements are
 *   plain), so the detector decides per string, never per field name.
 * - repeatable is derived, not carried upstream: the record's own text must
 *   say the breakthrough itself may be taken more than once ("... this
 *   breakthrough ... multiple times" / "... more than once"). The
 *   same-sentence window keeps lookalikes out ("teleport multiple times"
 *   for Fae Flash Acrobat, "roll 20 again" for Fortuna, "does not stack").
 * - ability is a true-abilities indexId UUID or '' upstream (5 of 90 set,
 *   all resolving); preserved as abilityId, '' becomes null.
 *
 * slug = the entity-specific site id field (breakthroughId), per the other
 * ingest-* modules — never slugifyLyrian(name).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText } from './lyrian-decode.mjs';

/**
 * Repeatable phrasing: "breakthrough" and "multiple times"/"more than once"
 * must co-occur in the same sentence, in either order. Validated against
 * all 90 v0.13.3 records: 11 hits, 0 false positives.
 */
const REPEATABLE_RE =
  /breakthroughs?\b[^.]*?\b(?:multiple times|more than once)\b|(?:multiple times|more than once)\b[^.]*?\bbreakthroughs?\b/i;

function readJson(sourceDir, file) {
  return JSON.parse(readFileSync(join(sourceDir, file), 'utf8'));
}

/**
 * Ingest breakthroughs from an "RPG v0.13.3" source directory.
 *
 * @param {string} sourceDir directory holding breakthroughs.json (the
 *   LYRIAN_SOURCE_DIR export)
 * @returns {{ breakthroughs: object[], warnings: string[] }}
 *   records shaped for LyrianBreakthroughSchema
 */
export function ingestBreakthroughs(sourceDir) {
  const records = readJson(sourceDir, 'breakthroughs.json');
  const warnings = [];

  const breakthroughs = records.map((record) => {
    const cost = Number(record.cost);
    if (!Number.isInteger(cost) || cost < 0) {
      warnings.push(
        `breakthroughs ${record.breakthroughId}: unparseable cost ${JSON.stringify(record.cost)}`
      );
    }

    const requirements = decodeLyrianText(record.requirements);
    const description = decodeLyrianText(record.description);

    // The ability link is a true-abilities indexId UUID, or '' when unset.
    const abilityId = record.ability || null;

    return {
      id: record.id,
      indexId: record.indexId,
      // slug = the entity-specific site id field, never named "slug" upstream
      slug: record.breakthroughId,
      name: record.name,
      cost,
      requirements,
      description,
      repeatable: REPEATABLE_RE.test(`${requirements}\n${description}`),
      abilityId,
    };
  });

  return { breakthroughs, warnings };
}