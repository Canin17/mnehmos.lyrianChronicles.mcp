/**
 * ingest-keywords.mjs — Parse the 92 Lyrian Chronicles v0.13.3 keywords from
 * "raw/Website Data/RPG v0.13.3/keywords.json" into records that conform
 * strictly to LyrianKeywordSchema (src/content/lyrian-catalog.schema.ts).
 *
 * Text is normalized through scripts/lib/lyrian-decode.mjs (Base64 HTML ->
 * clean plain text); slugs come from slugifyLyrian() and equal the source
 * keywordId for all 92 v0.13.3 keywords. Categories and parameters are
 * machine-assigned and deterministic:
 *
 *   - KEYWORD_CATEGORIES below is the curated mapping for every keywordId
 *     in v0.13.3 (a fallback + warning covers future keywords).
 *   - keywordHasParameter() detects parameterized keywords from their
 *     decoded descriptions (standalone "X" operand, or a named operand
 *     such as "expose value" / "Strafe distance").
 *
 * ingestKeywords(sourceDir) returns { keywords, warnings }; warnings collect
 * slug/keywordId drift, duplicates, empty descriptions and uncategorized ids.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLyrianText, slugifyLyrian } from './lyrian-decode.mjs';

/**
 * Curated category for every keywordId in v0.13.3 (92 entries), assigned by
 * inspecting each keyword's decoded description:
 *
 *   condition        persistent state applied to a character (with or without
 *                    a value), usually with removal/immunity/stacking rules
 *   attack_modifier  changes how an attack or its defense is rolled
 *                    (accuracy, damage, crit threshold, reactions)
 *   action_timing    when an ability may be used or when its effect fires
 *                    (turn order, interrupts, use windows, triggers)
 *   exclusivity      at-most-one / mutual-exclusion limits
 *   defense_bypass   pierces or ignores guard, dodge or evasion
 *   resource         AP / mana / RP / HP economy (costs, costs of removal,
 *                    heals, pay-or-terminate)
 *   meta             rules about the keyword/ability itself (targeting,
 *                    typing, prerequisites, movement, stealth, misc)
 */
export const KEYWORD_CATEGORIES = {
  // --- condition: persistent states ---------------------------------------
  bleeding: 'condition', // 1d6 true damage at the start of each turn
  blinded: 'condition', // -X accuracy; thresholds at Blinded 3 and 5
  burning: 'condition', // X damage at end of turn; 1 AP to remove
  calcification: 'condition', // agility lowered by 1
  broken: 'condition', // equipment state: no benefits; weapons improvised
  challenge: 'condition', // challenged state; ignoring the challenger provokes
  charm: 'condition', // forced targeting of the charmer
  daze: 'condition', // lose 1 AP (or regen 1 less); immune to Daze meanwhile
  disarm: 'condition', // wielded weapon unusable until re-drawn
  hellfire: 'condition', // Burning-variant state with special removal rules
  immovable: 'condition', // immune to knockback/forced movement while not flying
  isolated: 'condition', // proximity-computed state (no allies near, enemies near)
  petrify: 'condition', // +10 guard, no actions; only explicit removal works
  prone: 'condition', // prone state; +1 AP/RP for attacks without Prone
  root: 'condition', // cannot move; Dodge evasion becomes 13 + Agility
  shaken: 'condition', // maximum AP reduced by 1
  sickened: 'condition', // stat rolls treated as 1 lower
  slow: 'condition', // movement speed halved
  soaked: 'condition', // +X damage taken from Lightning damage
  stagger: 'condition', // evasion reduced by X (the Stagger value)
  static: 'condition', // delayed aura: X lightning damage at end of next turn
  stun: 'condition', // AP, AP recovery and RP set to 0
  sunder: 'condition', // guard reduced by X (the Sunder value)
  toxic: 'condition', // 1d6 Full Pierce poison damage at turn start
  weakened: 'condition', // maximum AP 2, maximum RP 1

  // --- attack_modifier: accuracy/damage/reaction modification -------------
  artillery: 'attack_modifier', // cover calculated from above the target
  blanketing: 'attack_modifier', // one accuracy+damage roll for all targets
  crushing: 'attack_modifier', // unblocked hit deals minimum damage = Power
  expose: 'attack_modifier', // crit threshold reduced by the expose value
  illumination: 'attack_modifier', // +X accuracy on the next attack against you
  salvo: 'attack_modifier', // all attacks roll simultaneously; shared reactions
  scatter: 'attack_modifier', // separate accuracy/damage rolls per target
  shieldbreaker: 'attack_modifier', // double damage to Shields and Temporary HP
  'sure-hit': 'attack_modifier', // always hits; no accuracy roll required
  'trick-attack': 'attack_modifier', // reactions cost double RP

  // --- action_timing: use windows and effect triggers ----------------------
  active: 'action_timing', // the Prepare action cannot be used on it
  combo: 'action_timing', // bonus only directly after another ability
  'dual-wield': 'action_timing', // one dual-wield attack per turn; timing gate
  'half-rapid': 'action_timing', // once per creature per round
  instant: 'action_timing', // interrupts; resolves before the interrupted action
  'killing-blow': 'action_timing', // effects trigger on reducing HP to 0
  mandate: 'action_timing', // next single-target attack must hit the inflicter
  opener: 'action_timing', // usable only as the first action in a turn
  opportunistic: 'action_timing', // replaces the regular attack of opportunity
  rapid: 'action_timing', // usable more than once per turn
  setup: 'action_timing', // multi-turn charge; no other AP actions while charging
  strafe: 'action_timing', // requires Strafe distance of movement first

  // --- exclusivity: at-most-one / mutual exclusion -------------------------
  augment: 'exclusivity', // Augment effects cannot be stacked
  concentration: 'exclusivity', // 1 Concentration effect per character
  domain: 'exclusivity', // 1 domain area per location
  enchantment: 'exclusivity', // 1 enchantment per weapon
  'esoteric-art': 'exclusivity', // 1 per encounter
  miracle: 'exclusivity', // 1 Miracle per encounter
  'secret-art': 'exclusivity', // 1 per encounter
  song: 'exclusivity', // 1 Song per character
  stance: 'exclusivity', // 1 Stance at a time
  stacking: 'exclusivity', // stacks of only 1 kind at a time
  summon: 'exclusivity', // max 2 summons active at a time
  transformation: 'exclusivity', // 1 transformation at a time
  type: 'exclusivity', // only 1 'type' at a time

  // --- defense_bypass: pierce guard / dodge / evasion ----------------------
  'block-crush': 'defense_bypass', // ignores extra Guard from the Block action
  'full-pierce': 'defense_bypass', // cannot be reduced by guard
  'half-pierce': 'defense_bypass', // ignores Guard unless Block/Dodge is taken
  'lock-on': 'defense_bypass', // ignores the bonus from dodge
  lockstep: 'defense_bypass', // always matches the target's base evasion
  offstep: 'defense_bypass', // attacks against you always meet base evasion
  pinpoint: 'defense_bypass', // ignores guard points equal to your Focus

  // --- resource: AP / mana / RP / HP economy --------------------------------
  circuit: 'resource', // first use per combat: mana cost reduced by 1
  overcharge: 'resource', // spend extra AP/Mana to increase the ability's power
  persist: 'resource', // +X mana (or AP/RP) to dispel
  quick: 'resource', // repeated Quick uses in a turn cost +1 AP each
  regrowth: 'resource', // heal 3+Focus at the start of the turn
  sanctify: 'resource', // attackers heal 3+focus on hit; stacks decay
  unbalanced: 'resource', // next AP-costing attack costs +1 AP
  upkeep: 'resource', // pay at turn start or the effect terminates

  // --- meta: rules about the keyword/ability itself -------------------------
  aid: 'meta', // ally-only targeting restriction
  divine: 'meta', // breakthrough swaps the damage type
  fire: 'meta', // Fire-damage property (ignites flammable objects)
  flashback: 'meta', // references an earlier time in the campaign
  hiding: 'meta', // stealth state tied to the Stealth keyword
  'mystic-eye': 'meta', // ability must be made with a Mystic Eye
  ninjutsu: 'meta', // free-hands / weapon-family rules
  pass: 'meta', // move through enemy units
  'presence-concealment': 'meta', // hides mana output/aura; +5 stealth
  rage: 'meta', // requires Rage Stance to use
  safe: 'meta', // does not provoke as a spell/ranged attack
  sidestep: 'meta', // movement does not provoke attacks of opportunity
  sound: 'meta', // aural property; hearing-immune targets unaffected
  spell: 'meta', // "considered a spell" classification
  stealth: 'meta', // Hiding-interaction rules
  teleport: 'meta', // teleport movement rules
  'unarmed-strike': 'meta' // must be made with an unarmed attack
};

/** Fallback for keyword ids missing from KEYWORD_CATEGORIES (future versions). */
const FALLBACK_CATEGORY = 'meta';

/**
 * @typedef {Object} LyrianKeywordRecord
 * @property {string} id source record id
 * @property {string} indexId source record indexId
 * @property {string} slug slugifyLyrian(name) — equals the source keywordId
 * @property {string} name
 * @property {string} description decoded Base64 HTML -> clean plain text
 * @property {string} category LyrianKeywordCategorySchema value
 * @property {boolean} hasParameter
 */

// Parameter markers in decoded descriptions: a standalone "X" operand
// ("-X penalty", "+X mana", "takes X damage") or a named operand
// ("the expose value", "the Strafe distance").
const PARAMETER_OPERAND_RE = /\bX\b/;
const PARAMETER_PHRASE_RE = /\b(?:distance|value)\b/i;

/**
 * True when a keyword's decoded description carries a parameter value:
 * a standalone "X" operand or a named operand ("<keyword> value/distance").
 *
 * @param {string} description decoded (plain-text) description
 * @returns {boolean}
 */
export function keywordHasParameter(description) {
  return PARAMETER_OPERAND_RE.test(description) || PARAMETER_PHRASE_RE.test(description);
}

const REQUIRED_FIELDS = ['id', 'indexId', 'keywordId', 'name'];

/**
 * Ingest keywords.json from a v0.13.3 source dir into LyrianKeywordSchema-
 * shaped records.
 *
 * @param {string} sourceDir directory containing keywords.json
 *   (e.g. LYRIAN_SOURCE_DIR / "raw/Website Data/RPG v0.13.3")
 * @returns {{ keywords: LyrianKeywordRecord[], warnings: string[] }}
 */
export function ingestKeywords(sourceDir) {
  const filePath = join(sourceDir, 'keywords.json');
  let records;
  try {
    records = JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch (err) {
    throw new Error(`Cannot read keywords from ${filePath}: ${err.message}`);
  }
  if (!Array.isArray(records)) {
    throw new Error(`${filePath}: expected a JSON array of keyword records`);
  }

  const keywords = [];
  const warnings = [];
  const seenKeywordIds = new Set();

  for (const record of records) {
    for (const field of REQUIRED_FIELDS) {
      if (typeof record?.[field] !== 'string' || record[field] === '') {
        throw new Error(
          `${filePath}: keyword record missing string field "${field}": ${JSON.stringify(record)}`
        );
      }
    }
    const { id, indexId, keywordId, name } = record;

    if (seenKeywordIds.has(keywordId)) {
      warnings.push(`keyword "${keywordId}" (${name}): duplicate keywordId in keywords.json`);
    }
    seenKeywordIds.add(keywordId);

    const slug = slugifyLyrian(name);
    if (slug !== keywordId) {
      warnings.push(
        `keyword "${keywordId}" (${name}): slug "${slug}" differs from source keywordId`
      );
    }

    const description = decodeLyrianText(record.description);
    if (description === '') {
      warnings.push(`keyword "${keywordId}" (${name}): empty description`);
    }

    let category = KEYWORD_CATEGORIES[keywordId];
    if (category === undefined) {
      category = FALLBACK_CATEGORY;
      warnings.push(
        `keyword "${keywordId}" (${name}): no curated category; using "${FALLBACK_CATEGORY}"`
      );
    }

    keywords.push({
      id,
      indexId,
      slug,
      name,
      description,
      category,
      hasParameter: keywordHasParameter(description)
    });
  }

  return { keywords, warnings };
}
