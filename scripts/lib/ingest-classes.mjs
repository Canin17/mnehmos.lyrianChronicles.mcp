/**
 * ingest-classes.mjs — join the Lyrian Chronicles v0.13.3 class exports into
 * catalog records conforming to LyrianClassSchema / LyrianKeyAbilitySchema
 * (src/content/lyrian-catalog.schema.ts).
 *
 * Inputs (all from "RPG v0.13.3"):
 *   classes.json         188 base records (identity, tier, difficulty, roles)
 *   class-details.json   188 detail records keyed by classId (text fields and
 *                        the ordered 7-step progression)
 *   key-abilities.json   182 key abilities (benefit1..4, associatedAbility)
 *   true-abilities.json  973 true abilities — only their indexIds are used,
 *                        to validate the progression cross-links
 *
 * Cross-links are indexId UUIDs: progression ability1/ability2/ability3/
 * ultimateAbility -> true-abilities, keyAbility -> key-abilities, and a key
 * ability's associatedAbility -> true-abilities. Dangling references are kept
 * visible — they land in the class's unresolvedRefs and in warnings instead
 * of being silently dropped. Empty upstream values ('' / null) become null.
 *
 * Text fields run through decodeLyrianText: Base64 encoding is per-value
 * (the same field is encoded or plain depending on the record), so the
 * detector decides per string, never per field name.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText } from './lyrian-decode.mjs';

/** Ordered 7-step class progression: catalog field -> detail field -> kind. */
const PROGRESSION_STEPS = [
  ['step1AbilityId', 'ability1', 'ability'],
  ['step2SkillsText', 'skills', 'text'],
  ['step3AbilityId', 'ability2', 'ability'],
  ['step4HeartText', 'heart', 'text'],
  ['step5AbilityId', 'ability3', 'ability'],
  ['step6SoulText', 'soul', 'text'],
  ['step7UltimateAbilityId', 'ultimateAbility', 'ability'],
];

function readJson(sourceDir, file) {
  return JSON.parse(readFileSync(join(sourceDir, file), 'utf8'));
}

/** Decoded text, or null when the value decodes to empty ('' upstream). */
function textOrNull(value) {
  const text = decodeLyrianText(value);
  return text === '' ? null : text;
}

/**
 * Ingest classes and key abilities from an "RPG v0.13.3" source directory.
 *
 * @param {string} sourceDir directory holding classes.json, class-details.json,
 *   key-abilities.json and true-abilities.json (the LYRIAN_SOURCE_DIR export)
 * @returns {{ classes: object[], keyAbilities: object[], warnings: string[] }}
 *   records shaped for LyrianClassSchema / LyrianKeyAbilitySchema
 */
export function ingestClasses(sourceDir) {
  const classRecords = readJson(sourceDir, 'classes.json');
  const classDetails = readJson(sourceDir, 'class-details.json');
  const keyAbilityRecords = readJson(sourceDir, 'key-abilities.json');
  const trueAbilityRecords = readJson(sourceDir, 'true-abilities.json');

  const warnings = [];
  const trueAbilityIds = new Set(trueAbilityRecords.map((a) => a.indexId));
  const keyAbilityIds = new Set(keyAbilityRecords.map((k) => k.indexId));

  const keyAbilities = keyAbilityRecords.map((record) => {
    // Upstream uses null AND '' for "not set".
    const associated = record.associatedAbility || null;
    if (associated !== null && !trueAbilityIds.has(associated)) {
      warnings.push(
        `key-abilities ${record.abilityId}: associatedAbility ${associated} not found in true-abilities`
      );
    }
    return {
      id: record.id,
      indexId: record.indexId,
      // slug = the entity-specific site id field, never named "slug" upstream
      slug: record.abilityId,
      name: record.name,
      benefits: ['benefit1', 'benefit2', 'benefit3', 'benefit4']
        .map((field) => decodeLyrianText(record[field]))
        .filter((benefit) => benefit !== ''),
      associatedAbilityId: associated,
    };
  });

  const classes = classRecords.map((record) => {
    const detail = classDetails[record.classId];
    const unresolvedRefs = [];

    if (!detail) {
      warnings.push(`classes ${record.classId}: missing entry in class-details.json`);
    }

    // Ability reference -> resolved indexId, or null when absent upstream
    // (plain omission) or dangling (recorded in unresolvedRefs + warnings).
    const abilityRef = (field) => {
      const ref = detail ? detail[field] : '';
      if (!ref) return null;
      if (trueAbilityIds.has(ref)) return ref;
      unresolvedRefs.push(ref);
      warnings.push(
        `classes ${record.classId}: ${field} reference ${ref} not found in true-abilities`
      );
      return null;
    };

    const progression = {};
    for (const [catalogField, detailField, kind] of PROGRESSION_STEPS) {
      progression[catalogField] =
        kind === 'ability' ? abilityRef(detailField) : textOrNull(detail ? detail[detailField] : '');
    }

    let resolvedKeyAbilityIds = [];
    const keyAbilityRef = detail ? detail.keyAbility : '';
    if (keyAbilityRef) {
      if (keyAbilityIds.has(keyAbilityRef)) {
        resolvedKeyAbilityIds = [keyAbilityRef];
      } else {
        unresolvedRefs.push(keyAbilityRef);
        warnings.push(
          `classes ${record.classId}: keyAbility reference ${keyAbilityRef} not found in key-abilities`
        );
      }
    }

    const tier = Number.parseInt(record.tier, 10);
    if (![1, 2, 3].includes(tier)) {
      warnings.push(`classes ${record.classId}: unparseable tier ${JSON.stringify(record.tier)}`);
    }

    return {
      id: record.id,
      indexId: record.indexId,
      slug: record.classId,
      name: record.name,
      description: decodeLyrianText(detail ? detail.description : record.description),
      tier,
      difficulty: decodeLyrianText(record.difficulty),
      role1: decodeLyrianText(record.role1),
      role2: textOrNull(record.role2),
      requirements: decodeLyrianText(detail ? detail.requirements : ''),
      guide: decodeLyrianText(detail ? detail.guide : ''),
      keyAbilityIds: resolvedKeyAbilityIds,
      progression,
      unresolvedRefs,
    };
  });

  return { classes, keyAbilities, warnings };
}