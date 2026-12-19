/**
 * ingest-abilities.mjs — P1.6: ingest true-abilities.json (973 entries) from
 * the Lyrian Chronicles v0.13.3 website exports
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3"), cross-validated
 * against keywords.json. Output conforms to LyrianTrueAbilitySchema in
 * src/content/lyrian-catalog.schema.ts.
 *
 * Field mapping:
 *   id / indexId                        <- source id / indexId
 *   slug                                <- trueAbilityId (the site's own
 *                                          identifier; key-abilities.json
 *                                          abilityId references use it)
 *   description / requirement / range /
 *   otherCosts                          <- decodeLyrianText (Base64 HTML ->
 *                                          plain text, idempotent)
 *   apCost / rpCost / manaCost          <- normalizeCost: pure integers to
 *                                          number, mixed text stays string,
 *                                          empty becomes null
 *   keywords                            <- slugifyLyrian of each CSV token,
 *                                          validated against keywords.json
 *                                          names (parameterized forms like
 *                                          "Burning 2" match on the base)
 *   flags                               <- keyword presence plus the
 *                                          rulebook reaction rule: "Any
 *                                          ability that only uses RP is a
 *                                          reaction" (rulebook-0.13.3,
 *                                          Actions > Reactions)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText, slugifyLyrian } from './lyrian-decode.mjs';

const INTEGER_COST_RE = /^-?\d+$/;
/** rpCost alternatives like "1 or 2". */
const RP_ALTERNATIVES_RE = /^\d+(?:\s+or\s+\d+)*$/;
/** Parameterized keyword token: "Burning 2", "Strafe X". */
const PARAMETER_RE = /^(.*?)\s+([0-9]+|[Xx])$/;

/**
 * Normalize a raw cost string: '' / null / undefined -> null, pure integers
 * (including 0 and the -1 variable-cost marker) -> number, anything else
 * ("1 or 2") -> trimmed string.
 *
 * @param {unknown} value
 * @returns {number | string | null}
 */
export function normalizeCost(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (INTEGER_COST_RE.test(text)) return Number(text);
  return text;
}

/**
 * Split a keywords CSV field into trimmed tokens.
 *
 * @param {unknown} csv
 * @returns {string[]}
 */
export function splitKeywords(csv) {
  return String(csv ?? '').split(',').map((token) => token.trim()).filter(Boolean);
}

/**
 * Match one keyword token against the known keyword slugs (slugifyLyrian of
 * keywords.json names). Parameterized forms ("Burning 2", "Strafe X") are
 * recognized via their base keyword; the returned slug keeps the full token.
 *
 * @param {string} token
 * @param {Set<string>} knownSlugs
 * @returns {{ slug: string, matched: boolean, parameter: string | null }}
 */
export function matchKeywordToken(token, knownSlugs) {
  const slug = slugifyLyrian(token);
  if (knownSlugs.has(slug)) return { slug, matched: true, parameter: null };
  const parameterized = PARAMETER_RE.exec(token);
  if (parameterized && knownSlugs.has(slugifyLyrian(parameterized[1]))) {
    return { slug, matched: true, parameter: parameterized[2] };
  }
  return { slug, matched: false, parameter: null };
}

/**
 * Derive the eleven schema flags. Keyword flags test slug presence;
 * isReaction implements the rulebook cost rule — an ability whose only cost
 * is RP (rp > 0, no AP, no mana, no other costs; 0 counts as free, -1 marks
 * a variable cost and therefore disqualifies) is a reaction.
 *
 * @param {{ keywords: string[], apCost: number | string | null,
 *           rpCost: number | string | null, manaCost: number | string | null,
 *           otherCosts: string }} input
 * @returns {Record<string, boolean>}
 */
export function deriveFlags({ keywords, apCost, rpCost, manaCost, otherCosts }) {
  const has = (slug) => keywords.includes(slug);

  let isReaction = false;
  if (
    otherCosts === '' &&
    (apCost === null || apCost === 0) &&
    (manaCost === null || manaCost === 0)
  ) {
    if (typeof rpCost === 'number') {
      isReaction = rpCost > 0;
    } else if (typeof rpCost === 'string' && RP_ALTERNATIVES_RE.test(rpCost)) {
      isReaction = rpCost.split(/\s+or\s+/).every((part) => Number(part) > 0);
    }
  }

  return {
    isRapid: has('rapid'),
    isHalfRapid: has('half-rapid'),
    isSecretArt: has('secret-art'),
    isEsotericArt: has('esoteric-art'),
    isMiracle: has('miracle'),
    isSpell: has('spell'),
    isReaction,
    hasUpkeep: has('upkeep'),
    isStance: has('stance'),
    isSong: has('song'),
    isTransformation: has('transformation')
  };
}

/**
 * Ingest true-abilities.json (+ keywords.json cross-validation) from a
 * "raw/Website Data/RPG v0.13.3" directory.
 *
 * @param {string} sourceDir
 * @returns {{ trueAbilities: Array<Record<string, unknown>>, warnings: string[] }}
 */
export function ingestAbilities(sourceDir) {
  const raw = JSON.parse(readFileSync(join(sourceDir, 'true-abilities.json'), 'utf8'));
  const keywordsJson = JSON.parse(readFileSync(join(sourceDir, 'keywords.json'), 'utf8'));
  const knownSlugs = new Set(keywordsJson.map((keyword) => slugifyLyrian(keyword.name)));

  const trueAbilities = [];
  // slug -> { token (first-seen spelling), count } for the warnings report
  const unrecognized = new Map();

  for (const ability of raw) {
    const keywords = [];
    for (const token of splitKeywords(ability.keywords)) {
      const match = matchKeywordToken(token, knownSlugs);
      // "-" / punctuation-only tokens slugify to '': no-keyword placeholders,
      // dropped silently (38 v0.13.3 abilities use "-" as "no keywords").
      if (match.slug === '') continue;
      keywords.push(match.slug);
      if (!match.matched) {
        const entry = unrecognized.get(match.slug);
        if (entry) entry.count += 1;
        else unrecognized.set(match.slug, { token, count: 1 });
      }
    }

    const apCost = normalizeCost(ability.apCost);
    const rpCost = normalizeCost(ability.rpCost);
    const manaCost = normalizeCost(ability.manaCost);
    const otherCosts = decodeLyrianText(ability.otherCosts);

    trueAbilities.push({
      id: ability.id,
      indexId: ability.indexId,
      slug: ability.trueAbilityId,
      name: ability.name,
      description: decodeLyrianText(ability.description),
      requirement: decodeLyrianText(ability.requirement),
      range: decodeLyrianText(ability.range),
      apCost,
      rpCost,
      manaCost,
      otherCosts,
      keywords,
      flags: deriveFlags({ keywords, apCost, rpCost, manaCost, otherCosts })
    });
  }

  const warnings = [...unrecognized.values()]
    .sort((a, b) => a.token.localeCompare(b.token))
    .map(
      ({ token, count }) =>
        `Unrecognized keyword "${token}" (${count} ${count === 1 ? 'ability' : 'abilities'})`
    );

  return { trueAbilities, warnings };
}