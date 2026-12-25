/**
 * Lyrian Chronicles v0.13.3 progression service (P4.2/P4.3/P4.4/P4.5) — class
 * unlocking, the ordered 7-step class ladder, breakthrough purchases
 * (creation pool vs normal EXP), character-creation finalization, EXP gain
 * with the 9999 Spirit Core cap, and the Skybound Trial.
 *
 * Canon: rulebook-0.13.3.md § Classes ("Unlocking new classes",
 * "Unlocking more abilities"), § Interlude Actions ("Mentor Class",
 * "Learning from a Mentor"), § Breakthroughs, § Character Creation
 * (step 3: the 300 EXP breakthrough pool), § Progression ("When you get EXP,
 * it is added to your EXP count. Any EXP you spend is added to your Spirit
 * Core."), § Skybound Trial, and config/lyrian-v0.13.3-runtime.json (catalog).
 *
 * - Unlock a class during an interlude: 1 Interlude Point + tier × 100 EXP
 *   (T1 100 / T2 200 / T3 300); key abilities are learned immediately.
 * - Mentor Class: the student spends 1 Errand Point (EP) instead of an IP
 *   (the mentor spends the IP); the student still pays the EXP, immediately.
 * - Key ability refunds (rulebook "Unlocking more abilities"): a duplicate
 *   ability refunds its EXP even when learning a new class (the Interlude
 *   Point is still spent as normal); "the abilities don't exactly match, but
 *   you still have everything else the ability has to give" refunds half; an
 *   ability the character "literally cannot use" is refunded too (the
 *   rulebook's listed case: Arachne/Centaur getting Living Lightning).
 * - Spirit Core = total EXP spent; "Until the trial is completed, EXP cannot
 *   be spent past 9999 exp" (Skybound Trial).
 *
 * Terminology (audit docs/audit-class-tiers-levels-requirements.md §1.3):
 *  - Characters have NO overall character level — power is EXP (current)
 *    and Spirit Core (total EXP spent); the legacy 5e `level` field is for
 *    unmigrated 5e rows only.
 *  - Each CLASS carries a tier (1–3) — the unlock gate costing tier x 100
 *    EXP + 1 IP — and internal class levels: the ordered 0–7 ladder steps
 *    ("7 levels of normal abilities", RB L132). Level 7 is the class's
 *    Ultimate Ability (the rulebook's Secret Art) and marks it Mastered.
 *    Tier and internal levels are per-class, never character-wide.
 *
 * Persistence: the character row (exp / spiritCore / IP / EP) via
 * CharacterRepository, the class track via ClassProgressionRepo (recorded at
 * unlockedStep 0 — the 7-step ladder starts empty; steps cost 100 EXP each).
 * One writer per table; all writes land in the tool call's Unit-of-Work.
 */
import type Database from 'better-sqlite3';
import {
    findLyrianAbility,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianKeyAbility,
    getLyrianCatalog,
    normalizedLookup,
    searchLyrianCatalog,
} from '../content/lyrian-catalog.js';
import type { LyrianClass } from '../content/lyrian-catalog.schema.js';
import { CharacterRepository } from '../storage/repos/character.repo.js';
import {
    CLASS_STEPS,
    ClassProgressionRepo,
    EXP_PER_CLASS_TIER,
    type LyrianBreakthroughProgress,
    type LyrianClassProgress,
} from '../storage/repos/class-progression.repo.js';
import { halve } from '../engine/lyrian/rules-math.js';
import { computeLyrianDerivedStats } from '../engine/lyrian/derived-stats.js';
import {
    getSkillCap,
    normalizeExpertiseTopic,
    validateSkillAllocation,
    type SkillCaps,
} from '../engine/lyrian/skill-caps.js';
import {
    LYRIAN_WEAPON_GROUPS,
    type LyrianWeaponGroupId,
    type LyrianWeaponGroupProfile,
} from '../engine/lyrian/weapons.js';
import { LYRIAN_ARMOR_BURDEN } from '../engine/lyrian/armor.js';
import type { Character, NPC, LyrianMainStats, LyrianSubStats } from '../schema/character.js';
import {
    validateArtisanExpertise,
    getSkillCategory,
    type LyrianExpertise,
    type LyrianSkillId,
} from '../schema/skills.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS & TYPES
// ═══════════════════════════════════════════════════════════════════════════

/** Rulebook: "Until the trial is completed, EXP cannot be spent past 9999 exp." */
export const LYRIAN_SPIRIT_CORE_EXP_CAP = 9999;

/** Rulebook § Skybound Trial: "Any excess EXP obtained before completing the
 *  trial is stored, up to a maximum of 1000 stored exp." */
export const LYRIAN_STORED_EXP_CAP = 1000;

/** Rulebook § Skybound Trial: "Due to the nature of the test, help from
 *  characters above 10000 SC is prohibited." */
export const LYRIAN_SKYBOUND_TRIAL_HELPER_SC_CAP = 10000;

/** Rulebook: "You may spend 100 EXP in a class that is not yet maxed to learn
 *  the next ability in that class." Every ladder step costs the same 100 EXP. */
export const LYRIAN_CLASS_STEP_EXP_COST = 100;

/**
 * The ladder length (number of INTERNAL CLASS LEVELS) a catalog class
 * carries, derived from its progression record. Audit §2.1
 * (docs/audit-class-tiers-levels-requirements.md): all 188 v0.13.3 classes
 * are uniform 7-step, so this returns CLASS_STEPS today — deriving it keeps
 * the engine honest if a future class has a different step count instead of
 * silently truncating at the hardcoded constant.
 */
export function lyrianClassLadderLength(klass: LyrianClass): number {
    const steps = [
        klass.progression.step1AbilityId, klass.progression.step2SkillsText,
        klass.progression.step3AbilityId, klass.progression.step4HeartText,
        klass.progression.step5AbilityId, klass.progression.step6SoulText,
        klass.progression.step7UltimateAbilityId,
    ];
    let length = 0;
    for (const step of steps) {
        if (step === null || step === undefined) break;
        length += 1;
    }
    // Degenerate record (no steps at all): fall back to the canonical 7.
    return length > 0 ? length : CLASS_STEPS;
}

/** Catalog (Primary Stat Training): "Each time you take this breakthrough the
 *  cost increases by 100, up to a maximum of 700." The only escalating cost in
 *  the v0.13.3 corpus (the other 89 breakthroughs charge their listed cost). */
const PRIMARY_STAT_TRAINING_SLUG = 'primary-stat-training';
const PRIMARY_STAT_TRAINING_COST_STEP = 100;
const PRIMARY_STAT_TRAINING_MAX_COST = 700;

/** Catalog (Rich Parents): "You start the game with an additional 3000 Clim
 *  of funds." — V2-05: the credit lands on the character at purchase time. */
const RICH_PARENTS_SLUG = 'rich-parents';
const RICH_PARENTS_NAME = 'Rich Parents';
const RICH_PARENTS_CLIM = 3000;

/** The stat names the step 4/6 passive texts pick from (rulebook: "passive
 *  increases to your stats or skills" — Heart steps raise SUB stats, Soul
 *  steps raise MAIN stats; the v0.13.3 corpus never mixes the two). */
const LYRIAN_SUB_STAT_NAMES = ['fitness', 'cunning', 'reason', 'awareness', 'presence'] as const;
const LYRIAN_MAIN_STAT_NAMES = ['power', 'focus', 'agility', 'toughness'] as const;

// ----------------------------------------------------------------------------
// CLASS REQUIREMENTS (rulebook: "a class of which you meet the requirements")
// ----------------------------------------------------------------------------
// Catalog `requirements` are free text. The engine verifies the facts it can
// persist (mastered classes, breakthroughs, race/ancestry, elemental
// masteries, skill points) and surfaces the rest for GM review;
// overrideRequirements lets the GM waive the check entirely.

export interface LyrianRequirementContext {
    primaryRace?: string;
    ancestry?: string;
    elementalMasteries?: string[];
    skills?: Record<string, number | undefined>;
    /** M8: expertises — a topic-named skill requirement ("Athletics
     *  (Jumping)") checks the expertise pool for that skill+topic. Absent
     *  = legacy callers: raw-skill check (pre-M8 behavior). */
    expertises?: readonly LyrianExpertise[];
    /** S3: catalog indexIds of the abilities the character already knows
     *  (key abilities + purchased ladder steps + breakthrough-linked). */
    learnedAbilityIds?: Set<string>;
    /** S2: known abilities carrying the catalog Spell flag (spell counts). */
    spellCount?: number;
    /** S1: persisted weapon/armor proficiency entries (free-form GM
     *  strings, AF-07 normalization; empty list = default-proficient). */
    weaponProficiencies?: readonly string[];
    armorProficiencies?: readonly string[];
    /** S4: mystic-eye slot sources owned (eye-named breakthroughs). */
    mysticEyeSlots?: number;
    /** S5: catalog slug → purchased internal class level (ladder track). */
    ownedClassSteps?: Record<string, number>;
    /** Catalog slugs of the character's Mastered classes. */
    masteredClassSlugs: Set<string>;
    /** Catalog slugs of breakthroughs the character has taken. */
    ownedBreakthroughSlugs: Set<string>;
}

export interface LyrianRequirementFact {
    kind: string;
    text: string;
    satisfied: boolean;
    detail: string;
}

export interface LyrianRequirementClause {
    text: string;
    /** true = met, false = unmet, null = the engine cannot verify (GM call). */
    satisfied: boolean | null;
    facts: LyrianRequirementFact[];
}

export interface LyrianRequirementsCheck {
    text: string;
    met: boolean;
    overridden: boolean;
    /** Clause texts the engine cannot verify from persisted state. */
    unverifiable: string[];
    clauses: LyrianRequirementClause[];
}

const ELEMENTAL_MASTERY_WORDS = new Set([
    'frost', 'fire', 'wind', 'earth', 'water', 'lightning', 'arcane', 'holy', 'dark', 'astra', 'light',
]);

/** Clauses are joined by sentence ends, ";", "+", "plus"; within a sentence
 *  commas/"and" only split when BOTH sides carry a fact verb ("Thief mastered
 *  and mage mastered."), so shared-verb lists ("Mage, Artificer or Aeromancer
 *  mastered.") stay one disjunction. The verb set covers the requirement
 *  grammar of the corpus (audit M6/S1): mastery gates, breakthroughs,
 *  proficiencies, learned abilities, possessed abilities. */
const FACT_VERB = /\b(?:mastered|mastery|breakthrough|proficient|proficiency|learned|possess)\b/i;

function splitSentences(text: string): string[] {
    return text
        .split(/\.\s+|\n+|\s;\s|\s\+\s|\splus\s/i)
        .map((sentence) => sentence.trim())
        .filter(Boolean);
}

function splitVerbAnchored(sentence: string): string[] {
    const parts = sentence.split(/(\s*,\s*|\s+and\s+|\s+plus\s+|\s\+\s+)/i);
    const clauses: string[] = [];
    let current = parts[0] ?? '';
    for (let i = 1; i < parts.length; i += 2) {
        const separator = parts[i] ?? ', ';
        const next = parts[i + 1] ?? '';
        if (FACT_VERB.test(current) && FACT_VERB.test(next)) {
            clauses.push(current.trim());
            current = next;
        } else {
            // Shared-verb list or a verb-less remainder: same clause. The
            // ORIGINAL separator is preserved (", " vs " and ") so the S1
            // proficiency segment folding still sees the and/or joiners.
            current = `${current}${separator}${next}`;
        }
    }
    if (current.trim()) clauses.push(current.trim());
    return clauses;
}

/** Three-valued verdict combination (audit M6): a `false` conjunct blocks
 *  even when a sibling is GM-only; an unverifiable (`null`) conjunct is
 *  surfaced for GM review instead of silently passing. */
function andVerdict(values: Array<boolean | null>): boolean | null {
    if (values.length === 0) return null;
    if (values.some((value) => value === false)) return false;
    if (values.some((value) => value === null)) return null;
    return true;
}

/** "Alternatively" rescue: any satisfied sentence rescues the group. */
function orVerdict(values: Array<boolean | null>): boolean | null {
    if (values.length === 0) return null;
    if (values.some((value) => value === true)) return true;
    if (values.some((value) => value === null)) return null;
    return false;
}

/** S8: upstream data quirks — requirement text may name a class differently
 *  from the catalog (Sword Saint's "Iaido style mastered." vs the class
 *  "Iai Style"). Keyed by normalizedLookup. */
const CLASS_NAME_ALIASES: Record<string, string> = {
    iaidostyle: 'Iai Style',
};

/** M5: named-list items may carry leading verbs/articles ("Be a rabbitfolk
 *  or have Rogue mastered") — strip them before the lookup so the real name
 *  resolves instead of the whole span failing and masking the facts below. */
const LIST_ITEM_LEADING_NOISE_RE =
    /^(?:must|shall|be|have|has|had|possess|get|gain|require|with)(?:\s+(?:a|an|the|to))?\s+/i;

/** A fact with its clause span + producing regex match, so evaluateClause
 *  can fold "A or B, C" as (A || B) && C in clause order (audit M6). */
interface LocatedFact {
    fact: LyrianRequirementFact;
    /** The regex match that produced this fact — facts of ONE match are
     *  or-list alternatives ("Mage, Artificer or Aeromancer mastered"). */
    matchId: string;
    start: number;
    end: number;
    /** Joiner to the previous fact (assigned by extractFacts). */
    join: 'or' | 'and';
}

/** M7: bare-ancestry scan — match ANY catalog ancestry name, not just the
 *  "be a X" phrasing ("Evil Eye mastered or Lamiafolk plus any tier 2
 *  mastered."). Longest names first; rebuilt per call (the catalog is a
 *  cached singleton and 44 alternatives compile in microseconds). */
function bareAncestryRe(): RegExp | undefined {
    const names = getLyrianCatalog().ancestries
        .map((record) => record.name)
        .sort((left, right) => right.length - left.length)
        .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (names.length === 0) return undefined;
    return new RegExp(`\\b(${names.join('|')})\\b`, 'gi');
}

function anyClassFact(text: string, tier: number | undefined, ctx: LyrianRequirementContext): LyrianRequirementFact {
    const pool = tier !== undefined
        ? [...ctx.masteredClassSlugs].filter((slug) => findLyrianClass(slug)?.tier === tier)
        : [...ctx.masteredClassSlugs];
    return {
        kind: 'any_class',
        text,
        satisfied: pool.length > 0,
        detail: pool.length > 0
            ? `${pool.length} mastered class${tier !== undefined ? ` of tier ${tier}` : ''}`
            : (tier !== undefined ? `no tier ${tier} class mastered` : 'no class mastered'),
    };
}

function elementalFact(element: string, ctx: LyrianRequirementContext): LyrianRequirementFact {
    const normalized = normalizedLookup(element);
    const mastered = (ctx.elementalMasteries ?? []).some((mastery) => normalizedLookup(mastery) === normalized);
    return {
        kind: 'elemental_mastery',
        text: `${element} mastery`,
        satisfied: mastered,
        detail: mastered ? `${element} mastered` : `${element} not mastered`,
    };
}

/** M8: expertise points invested in one skill+topic — the pool a topic-named
 *  requirement gates on ("10 Points in the Athletics (Jumping) expertise
 *  skill"). Expertise points are invested separately ("Any skill point added
 *  as expertise grants 2 points instead of 1"); the requirement counts the
 *  invested points, not the raw skill total. */
function expertisePoints(
    expertises: readonly LyrianExpertise[],
    skill: string,
    topic: string,
): number {
    const skillKey = normalizedLookup(skill);
    const topicKey = normalizedLookup(topic);
    return expertises
        .filter((entry) => normalizedLookup(entry.skill) === skillKey
            && normalizedLookup(entry.topic) === topicKey)
        .reduce((sum, entry) => sum + entry.points, 0);
}

// S1 — weapon/armor proficiency matching (12 classes). The persisted lists
// are free-form GM strings; matching reuses the AF-07 precedent
// (combat-lyrian-actions characterWeaponProficiency: normalize, then
// equals-or-prefix) and the lyrian-item.service group-derivation scoring
// (exact beats prefix, longest token wins).

/** S1: AF-07 normalization — trim, lowercase, strip non-alphanumerics. */
function proficiencyNormalize(value: string): string {
    return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** S1: does a recorded weapon proficiency entry cover a weapon group? */
function weaponProficiencyCovers(entry: string, group: LyrianWeaponGroupId): boolean {
    const profile: LyrianWeaponGroupProfile = LYRIAN_WEAPON_GROUPS[group];
    const tokens = [group, group.replace(/_/g, ' '), profile.name, ...(profile.passive.examples ?? [])];
    const normalizedEntry = proficiencyNormalize(entry);
    if (!normalizedEntry) return false;
    return tokens.some((token) => {
        const normalizedToken = proficiencyNormalize(token);
        return normalizedToken.length >= 3
            && (normalizedEntry === normalizedToken
                || normalizedEntry.startsWith(normalizedToken)
                || normalizedToken.startsWith(normalizedEntry));
    });
}

/** S1: best weapon-group match for a phrase ("throwing weapons" is the
 *  requirement's name for the Thrown group; exact beats prefix, longest
 *  token wins). */
function bestWeaponGroupMatch(phrase: string): LyrianWeaponGroupId | undefined {
    const base = proficiencyNormalize(phrase.replace(/\bthrowing\b/gi, 'thrown'));
    if (!base) return undefined;
    let best: { group: LyrianWeaponGroupId; score: number } | undefined;
    for (const [groupId, profile] of Object.entries(LYRIAN_WEAPON_GROUPS) as Array<[LyrianWeaponGroupId, LyrianWeaponGroupProfile]>) {
        for (const token of [groupId.replace(/_/g, ' '), profile.name, ...(profile.passive.examples ?? [])]) {
            const normalizedToken = proficiencyNormalize(token);
            if (normalizedToken.length < 3) continue;
            const exact = base === normalizedToken;
            // No bare-substring direction: "Bludgeoning Weapons" would
            // otherwise swallow the generic "weapon" target ("1 weapon").
            const partial = base.startsWith(normalizedToken) || normalizedToken.startsWith(base);
            if (!exact && !partial) continue;
            const score = exact ? 1000 + normalizedToken.length : normalizedToken.length;
            if (!best || score > best.score) best = { group: groupId as LyrianWeaponGroupId, score };
        }
    }
    return best?.group;
}

type ProficiencyTarget =
    | { kind: 'groups'; groups: LyrianWeaponGroupId[] }
    | { kind: 'anyWeapon' }
    | { kind: 'armor'; categories: string[] };

/** S1: leading quantifiers of a target phrase ("at least one of …"). */
const PROF_QUANTIFIER_RE = /^(?:at\s+least\s+)?(?:any|all|one|two|three|four|five|six|\d+)(?:\s+of)?\s+/i;

/** S1: resolve a proficiency target phrase to the groups/categories it
 *  names. Named groups resolve FIRST so "heavy blades" maps to the Heavy
 *  Blades group and not to armor. */
function resolveProficiencyTarget(phrase: string): ProficiencyTarget | undefined {
    const base = proficiencyNormalize(phrase);
    if (!base) return undefined;
    const named = bestWeaponGroupMatch(phrase);
    if (named) return { kind: 'groups', groups: [named] };
    if (/melee/.test(base)) {
        // "any melee weapon" / "any two-handed melee weapon" — category
        // filter. Two-handed reading: melee groups usable with two hands
        // (two_handed or one_or_two_handed handedness; RB "Two-Handed
        // Weapons" — Versatile/special melee weapons qualify too).
        const twoHanded = /twohanded/.test(base);
        const groups = (Object.entries(LYRIAN_WEAPON_GROUPS) as Array<[LyrianWeaponGroupId, LyrianWeaponGroupProfile]>)
            .filter(([, profile]) => profile.category === 'melee'
                && (!twoHanded || profile.handedness !== 'one_handed'))
            .map(([groupId]) => groupId);
        return { kind: 'groups', groups };
    }
    const categories = Object.keys(LYRIAN_ARMOR_BURDEN).filter((category) => base.includes(category));
    if (categories.length > 0) return { kind: 'armor', categories };
    if (/weapons?/.test(base)) return { kind: 'anyWeapon' };
    return undefined;
}

/** Extract the engine-verifiable facts from one clause, each located by its
 *  span in the clause and joined to its neighbors by the text between them
 *  (audit M5/M6/M7); mask resolved spans so later fact regexes (race,
 *  ancestry) don't re-read class names. */
function extractFacts(clause: string, ctx: LyrianRequirementContext): LocatedFact[] {
    const located: LocatedFact[] = [];
    const seen = new Set<string>();
    const addFact = (fact: LyrianRequirementFact, matchId: string, start: number, end: number): void => {
        // Any-class facts dedupe on tier (not text): "Any class mastered" and
        // "Any tier 2 class mastered" are the same kind of gate.
        const key = fact.kind === 'any_class'
            ? `any_class:${/\btier\s+(\d+)\b/.exec(fact.text)?.[1] ?? 'any'}`
            : `${fact.kind}:${normalizedLookup(fact.text)}`;
        if (!seen.has(key)) {
            seen.add(key);
            located.push({ fact, matchId, start, end, join: 'and' });
        }
    };

    let masked = clause;
    const mask = (text: string): void => {
        if (!text) return;
        masked = masked.replace(text, '·'.repeat(text.length));
    };
    const span = (match: RegExpMatchArray): [number, number] => {
        const start = match.index ?? 0;
        return [start, start + match[0].length];
    };

    // M1: "N classes mastered" (incl. "At least 1 class mastered",
    // "one tier 2 class mastered", "Two classes mastered, of which 1 must
    // be a tier 2 class"). Runs BEFORE the named-class masking pass so
    // digit-anchored facts are never masked. The old `classe?s` token was
    // "classe" + optional "s" — the singular "class" NEVER matched.
    const countRe = /\b(?<!tier\s)(?:at\s+least\s+)?(\d+|one|two|three|four|five|six)\s+(?:other\s+)?(?:tier\s+(\d+)\s+)?class(?:es)?\s+mastered\b/gi;
    for (const match of clause.matchAll(countRe)) {
        const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
        const needed = words[match[1].toLowerCase()] ?? Number(match[1]);
        const inlineTier = match[2] ? Number(match[2]) : undefined;
        const ofWhich = /of\s+which\s+(\d+)\s+must\s+be\s+a\s+tier\s+(\d+)\s+class/i.exec(clause);
        const tierCount = (tier: number): number => [...ctx.masteredClassSlugs]
            .filter((slug) => findLyrianClass(slug)?.tier === tier).length;
        let satisfied = ctx.masteredClassSlugs.size >= needed;
        if (satisfied && inlineTier !== undefined) satisfied = tierCount(inlineTier) >= needed;
        if (satisfied && ofWhich) satisfied = tierCount(Number(ofWhich[2])) >= Number(ofWhich[1]);
        const [start, end] = span(match);
        addFact({
            kind: 'mastered_count',
            text: match[0],
            satisfied,
            detail: `${ctx.masteredClassSlugs.size} class(es) mastered, ${needed} required`
                + (inlineTier !== undefined ? ` (tier ${inlineTier})` : '')
                + (ofWhich ? `, of which ${ofWhich[1]} must be tier ${ofWhich[2]}` : ''),
        }, `count:${match.index ?? 0}`, start, end);
    }

    // "Any class mastered" / "any tier 2 mastered" / "Any mastered class".
    const anyRe = /\bany\s+(?:tier\s+(\d+)\s+)?(?:class(?:es)?\s+)?mastered\b|\bany\s+mastered\s+class(?:es)?\b/gi;
    for (const match of clause.matchAll(anyRe)) {
        const tierMatch = /\btier\s+(\d+)\b/.exec(match[0]);
        const [start, end] = span(match);
        addFact(
            anyClassFact(match[0], tierMatch ? Number(tierMatch[1]) : undefined, ctx),
            `any:${match.index ?? 0}`,
            start,
            end,
        );
    }

    // Named-class mastery lists ("Mage, Artificer or Aeromancer mastered.").
    // Name words exclude fact verbs/connectors: under the `i` flag [A-Za-z]
    // matches every word, so a bare word class would swallow "mastered or
    // Wind" and capture whole clauses as one "name". The intra-name
    // separator allows ":" so colon-named classes resolve (audit N3:
    // "Fae Knight: Willow Style").
    const nameWord = "(?<![\\w])(?!(?:mastered|mastery|or|and|plus)\\b)[A-Za-z][A-Za-z0-9'’-]*";
    const namedRe = new RegExp(
        `(${nameWord}(?:[\\s:]+${nameWord})*(?:\\s*(?:,| or | and |\\+)\\s*${nameWord}(?:\\s+${nameWord})?)*)\\s+(?:mastered|mastery)\\b`,
        'gi',
    );
    for (const match of clause.matchAll(namedRe)) {
        const matchId = `named:${match.index ?? 0}`;
        const listText = match[1].trim();
        const anyTier = /^any\s+(?:tier\s+(\d+)\s+)?class(?:es)?$/i.exec(listText);
        if (anyTier) {
            const [start, end] = span(match);
            addFact(
                anyClassFact(listText, anyTier[1] ? Number(anyTier[1]) : undefined, ctx),
                matchId,
                start,
                end,
            );
            mask(match[0]);
            continue;
        }
        // M5: strip leading verbs per item ("Be a rabbitfolk or have Rogue
        // mastered") and resolve each; mask ONLY resolved items so an
        // unresolved span keeps hiding nothing — elemRe/ancestry still see
        // "have Lightning element mastered" through the failed list.
        let searchFrom = match.index ?? 0;
        for (const name of listText.split(/\s*(?:,| or | and |\+)\s*/i)) {
            const item = name.trim().replace(LIST_ITEM_LEADING_NOISE_RE, '').trim();
            if (!item) continue;
            const alias: string | undefined = CLASS_NAME_ALIASES[normalizedLookup(item)];
            const klass = findLyrianClass(alias ?? item);
            const at = clause.indexOf(item, searchFrom);
            const itemStart = at >= 0 ? at : searchFrom;
            const itemEnd = itemStart + item.length;
            searchFrom = itemEnd;
            if (klass) {
                const satisfied = ctx.masteredClassSlugs.has(klass.slug);
                addFact({
                    kind: 'named_class',
                    text: `${item} mastered`,
                    satisfied,
                    detail: satisfied
                        ? `${klass.name} mastered`
                        : `${klass.name} not mastered`,
                }, matchId, itemStart, itemEnd);
                mask(item);
            } else if (ELEMENTAL_MASTERY_WORDS.has(normalizedLookup(item))) {
                // "Wind mastered" / "Frost mastery" — element, not class.
                addFact(elementalFact(item, ctx), matchId, itemStart, itemEnd);
                mask(item);
            }
            // Unresolvable names are GM jurisdiction: no fact, clause
            // stays unverifiable unless another fact decides it.
        }
    }

    // Elemental mastery ("Wind mastered", "Frost mastery", "Lightning element mastered").
    const elemRe = /\b(frost|fire|wind|earth|water|lightning|arcane|holy|dark|astra|light)\s+(?:element\s+)?(?:mastered|mastery)\b/gi;
    for (const match of masked.matchAll(elemRe)) {
        const [start, end] = span(match);
        addFact(elementalFact(match[1], ctx), `elem:${match.index ?? 0}`, start, end);
    }

    // Breakthroughs ("Must have the Touched by Death breakthrough.").
    // M2: the prefix eats "Must have " but not the following "the ", so the
    // capture leaks the article — strip it before the lookup. M3: the quote
    // wrappers and capture class were ASCII-only — the curly quotes of the
    // Faerie Light Eyes requirement (U+201C/U+201D) defeated both.
    const btRe = /(?:must\s+have\s+|have\s+|the\s+|must\s+possess\s+|possess\s+)?["“”‘’']?([A-Za-z][A-Za-z0-9''“”\s()-]*?)["“”‘’']?\s+breakthrough\b/gi;
    for (const match of masked.matchAll(btRe)) {
        const name = match[1].trim().replace(/^(?:the|a|an)\s+/i, '');
        const record = findLyrianBreakthrough(name);
        if (!record) continue; // unresolved name: GM jurisdiction
        const owned = ctx.ownedBreakthroughSlugs.has(record.slug);
        const [start, end] = span(match);
        addFact({
            kind: 'breakthrough',
            text: match[0].trim(),
            satisfied: owned,
            detail: owned ? `${record.name} taken` : `${record.name} not taken`,
        }, `bt:${match.index ?? 0}`, start, end);
    }

    // Races ("Human.", "Fae only.", "or be human", "or Demon").
    const raceRe = /\b(human|demon|chimera|fae|youkai)\b/gi;
    for (const match of masked.matchAll(raceRe)) {
        const race = match[1].toLowerCase();
        const satisfied = normalizedLookup(ctx.primaryRace ?? '') === race;
        const [start, end] = span(match);
        addFact({
            kind: 'race',
            text: match[0],
            satisfied,
            detail: satisfied ? `${race} confirmed` : `character is ${ctx.primaryRace ?? 'unknown'}, not ${race}`,
        }, `race:${match.index ?? 0}`, start, end);
    }

    // Ancestries — "Be a rabbitfolk", "or be a Jiangshi", or a BARE catalog
    // name ("Evil Eye mastered or Lamiafolk plus any tier 2 mastered.").
    // M7: the old `be\s+a\s+([a-z]+)`-only regex dropped every bare name.
    const ancestryRe = bareAncestryRe();
    for (const match of ancestryRe ? masked.matchAll(ancestryRe) : []) {
        const record = findLyrianAncestry(match[1]);
        if (!record) continue;
        const satisfied = normalizedLookup(ctx.ancestry ?? '') === normalizedLookup(record.slug)
            || normalizedLookup(ctx.ancestry ?? '') === normalizedLookup(record.name);
        const [start, end] = span(match);
        addFact({
            kind: 'ancestry',
            text: match[0],
            satisfied,
            detail: satisfied ? `${record.name} confirmed` : `ancestry is ${ctx.ancestry ?? 'none'}, not ${record.name}`,
        }, `anc:${match.index ?? 0}`, start, end);
        mask(match[1]);
    }

    // Skill points ("5 skill points in the history skill",
    // "10 Points in the Athletics (Jumping) expertise skill"). M8: a
    // TOPIC-NAMED requirement checks the expertise pool for that
    // skill+topic when the caller wired expertises; unwired callers keep the
    // raw-skill check. Digit-anchored matches also record their threshold +
    // matchId so the digit-less list items below can inherit them.
    const skillAnchors: Array<{ matchId: string; threshold: number; start: number; end: number }> = [];
    const skillRe = /(\d+)\s+(?:skill\s+)?points?\s+(?:in\s+)?(?:the\s+|an\s+)?([a-z_]+)(?:\s*\(([^)]+)\))?/gi;
    for (const match of masked.matchAll(skillRe)) {
        const needed = Number(match[1]);
        const skill = match[2].toLowerCase();
        const topic = match[3];
        const [start, end] = span(match);
        const matchId = `skill:${match.index ?? 0}`;
        skillAnchors.push({ matchId, threshold: needed, start, end });
        const pool = topic !== undefined ? ctx.expertises : undefined;
        const expertiseGated = pool !== undefined;
        const have = expertiseGated
            ? expertisePoints(pool, skill, topic)
            : (ctx.skills?.[skill] ?? 0);
        addFact({
            kind: expertiseGated ? 'expertise_points' : 'skill_points',
            text: match[0],
            satisfied: have >= needed,
            detail: expertiseGated
                ? `${skill} (${topic}) expertise: ${have}/${needed}`
                : `${skill}: ${have}/${needed}`,
        }, matchId, start, end);
    }

    // M8 digit-less list items ("…Art (Singing) expertise, Art (Idol)
    // expertise or …") share the preceding digit-anchored threshold of the
    // same or-list; inheriting its matchId folds them as alternatives.
    const bareTopicRe = /\b([a-z_]+)\s*\(([^)]+)\)\s*(?:expertise|skill)\b/gi;
    for (const match of masked.matchAll(bareTopicRe)) {
        const [start, end] = span(match);
        // Items already digit-anchored are covered by the pass above.
        if (skillAnchors.some((anchor) => start < anchor.end && anchor.start < end)) continue;
        const anchor = [...skillAnchors].reverse().find((item) => item.end <= start);
        if (!anchor) continue; // no preceding anchor: GM jurisdiction
        const skill = match[1].toLowerCase();
        const topic = match[2];
        const pool = ctx.expertises;
        const expertiseGated = pool !== undefined;
        const have = expertiseGated
            ? expertisePoints(pool, skill, topic)
            : (ctx.skills?.[skill] ?? 0);
        addFact({
            kind: expertiseGated ? 'expertise_points' : 'skill_points',
            text: match[0],
            satisfied: have >= anchor.threshold,
            detail: expertiseGated
                ? `${skill} (${topic}) expertise: ${have}/${anchor.threshold} (inherited threshold)`
                : `${skill}: ${have}/${anchor.threshold} (inherited threshold)`,
        }, anchor.matchId, start, end);
    }

    // S3 — learned/possessed abilities ("Arcane Barrier learned", "possess
    // the Decipher Magic ability"). Backing = the service's knownAbilityIds
    // (key abilities + purchased ladder steps + breakthrough-linked
    // abilities, all catalog indexIds). Unwired callers: GM jurisdiction.
    if (ctx.learnedAbilityIds !== undefined) {
        const learnedNameWord = "(?!(?:learned|ability|possess|possesses|have|has|had|must|shall|the|a|an|mastered|mastery|and|or|plus|any|all|at|least|of|in|with|that|this|be|get|gain|require|know|known|learn)\\b)[A-Za-z][A-Za-z0-9''()-]*";
        const learnedRe = new RegExp(
            `\\b(${learnedNameWord}(?:\\s+${learnedNameWord})*?)\\s+(?:learned|ability)\\b`,
            'gi',
        );
        for (const match of masked.matchAll(learnedRe)) {
            const name = match[1].trim();
            const record = findLyrianAbility(name) ?? findLyrianKeyAbility(name);
            if (!record) continue; // unresolved name: GM jurisdiction
            const known = ctx.learnedAbilityIds.has(record.indexId);
            const [start, end] = span(match);
            addFact({
                kind: 'learned_ability',
                text: match[0],
                satisfied: known,
                detail: known ? `${record.name} known` : `${record.name} not learned`,
            }, `learned:${match.index ?? 0}`, start, end);
        }
    }

    // S2 — spell counts ("at least 1 spell that deals damage" (Abjurer),
    // "Have at least 1 spell" (Battle Mage/Spellblade)). A spell = a known
    // ability carrying the catalog Spell flag (flags.isSpell — the audit's
    // "mana cost" suggestion is empirically wrong: Fireball has no mana
    // cost but is a Spell). The "deals damage" qualifier stays GM judgment.
    if (ctx.spellCount !== undefined) {
        const spellRe = /\b(?:at\s+least\s+)?(\d+|one|two|three)\s+spells?\b/gi;
        for (const match of masked.matchAll(spellRe)) {
            const words: Record<string, number> = { one: 1, two: 2, three: 3 };
            const needed = words[match[1].toLowerCase()] ?? Number(match[1]);
            const [start, end] = span(match);
            addFact({
                kind: 'spell_count',
                text: match[0],
                satisfied: ctx.spellCount >= needed,
                detail: `${ctx.spellCount} spell(s) known, ${needed} required `
                    + '(Spell-flagged abilities; "deals damage" is GM-judged)',
            }, `spell:${match.index ?? 0}`, start, end);
        }
    }

    // Spellblade "Have one element mastered" — ANY elemental mastery counts
    // (elementalMasteries is persisted; a GM may still waive via
    // overrideRequirements).
    const anyElementRe = /\b(?:one|1|any)\s+elements?\s+mastered\b/gi;
    for (const match of masked.matchAll(anyElementRe)) {
        const have = (ctx.elementalMasteries ?? []).length;
        const [start, end] = span(match);
        addFact({
            kind: 'any_element',
            text: match[0],
            satisfied: have >= 1,
            detail: have >= 1 ? `${have} element(s) mastered` : 'no element mastered',
        }, `anyelem:${match.index ?? 0}`, start, end);
    }

    // S4 — mystic eye slots ("at least 1 mystic eye slot open"). No character
    // field persists slots and the rulebook never defines the term; the
    // engine counts the persisted eye-source breakthroughs (Third Eye,
    // 8 Eyes, Mystic Eyes of Faerie Light). "Open" (unused) stays GM
    // judgment. Unwired callers: GM jurisdiction.
    if (ctx.mysticEyeSlots !== undefined) {
        const eyeRe = /\b(?:at\s+least\s+)?(\d+|one|any)\s+mystic\s+eye\s+slots?\b/gi;
        for (const match of masked.matchAll(eyeRe)) {
            const needed = match[1] === 'any' || match[1] === 'one' ? 1 : Number(match[1]);
            const [start, end] = span(match);
            addFact({
                kind: 'mystic_eye_slot',
                text: match[0],
                satisfied: ctx.mysticEyeSlots >= needed,
                detail: `${ctx.mysticEyeSlots} mystic-eye slot source(s) owned `
                    + '(Third Eye / 8 Eyes / Mystic Eyes of Faerie Light); "open" is GM-judged',
            }, `eye:${match.index ?? 0}`, start, end);
        }
    }

    // S5 — "Any points in \\<class\\>" (Executor). Skill points land in the
    // flat pool and are not attributable per class, so the only persisted
    // reading of "points in" a class is its ladder track: any internal
    // level purchased (unlockedStep >= 1). Unwired callers: GM jurisdiction.
    if (ctx.ownedClassSteps !== undefined) {
        const anyPointsRe = /\bany\s+points?\s+in\s+([A-Za-z][A-Za-z0-9''\s()-]*?)\s*(?=[.,;]|$)/gi;
        for (const match of masked.matchAll(anyPointsRe)) {
            const klass = findLyrianClass(match[1]);
            if (!klass) continue; // unresolved: GM jurisdiction
            const step = ctx.ownedClassSteps[klass.slug] ?? 0;
            const [start, end] = span(match);
            addFact({
                kind: 'class_points',
                text: match[0],
                satisfied: step >= 1,
                detail: step >= 1
                    ? `${klass.name} at internal level ${step}`
                    : `no points purchased in ${klass.name}`,
            }, `classpts:${match.index ?? 0}`, start, end);
        }
    }

    // S1 — weapon/armor proficiencies ("Proficient with Katana.",
    // "Proficiency in any two-handed melee weapon.", "proficient with
    // shields and medium or heavy armor."). Backing = the persisted
    // weaponProficiencies/armorProficiencies lists (free-form GM strings,
    // AF-07 normalization). "and"-joined segments conjunct; or/comma lists
    // within a segment disjunct ("at least one of …"). An empty recorded
    // list stays default-proficient (AF-07 precedent); unwired callers keep
    // GM jurisdiction.
    if (ctx.weaponProficiencies !== undefined || ctx.armorProficiencies !== undefined) {
        const profRe = /\bproficien(?:t|cy|ts?)\s+(?:in|with|of)?\s*([\s\S]+)$/gi;
        for (const match of masked.matchAll(profRe)) {
            const [start, end] = span(match);
            const weaponProf = (ctx.weaponProficiencies ?? []).map(proficiencyNormalize);
            const armorProf = (ctx.armorProficiencies ?? []).map(proficiencyNormalize);
            const covered = (target: ProficiencyTarget): boolean => {
                if (target.kind === 'anyWeapon') {
                    return weaponProf.length === 0
                        || weaponProf.some((entry) => bestWeaponGroupMatch(entry) !== undefined);
                }
                if (target.kind === 'armor') {
                    return armorProf.length === 0
                        || target.categories.some((category) => armorProf.some(
                            (entry) => entry.startsWith(category) || category.startsWith(entry),
                        ));
                }
                return target.groups.some((group) => weaponProf.length === 0
                    || weaponProf.some((entry) => weaponProficiencyCovers(entry, group)));
            };
            const segments = match[1].split(/\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
            const summaries: string[] = [];
            let anyResolved = false;
            let allSegmentsMet = true;
            for (const segment of segments) {
                const targets = segment
                    .split(/\s+or\s+|\s*,\s*|\s*\+\s*/i)
                    .map((target) => target.replace(PROF_QUANTIFIER_RE, '').trim())
                    .filter(Boolean);
                let segmentMet = false;
                for (const targetText of targets) {
                    const target = resolveProficiencyTarget(targetText);
                    if (!target) continue; // unresolvable: GM jurisdiction
                    anyResolved = true;
                    const hit = covered(target);
                    segmentMet = segmentMet || hit;
                    summaries.push(`${targetText}: ${hit ? 'covered' : 'not covered'}`);
                }
                if (!segmentMet) allSegmentsMet = false;
            }
            if (!anyResolved) continue; // nothing resolvable: GM-only
            addFact({
                kind: 'proficiency',
                text: match[0],
                satisfied: allSegmentsMet,
                detail: `proficiency — ${summaries.join('; ')}`,
            }, `prof:${match.index ?? 0}`, start, end);
        }
    }

    // M6 join detection: sort by span; facts from the SAME regex match are
    // or-list alternatives ("Mage, Artificer or Aeromancer mastered");
    // facts from different matches join by the text between them — " or "
    // disjoins, everything else (", ", " and ", bare juxtaposition) joins.
    located.sort((left, right) => left.start - right.start || left.end - right.end);
    for (let i = 1; i < located.length; i += 1) {
        const previous = located[i - 1];
        const current = located[i];
        if (current.matchId === previous.matchId) {
            current.join = 'or';
            continue;
        }
        // shortcut: overlapping spans fall back to no gap (= conjunction);
        // every corpus joiner sits between non-overlapping fact spans.
        const gap = previous.end <= current.start ? clause.slice(previous.end, current.start) : '';
        current.join = /\bor\b/i.test(gap) ? 'or' : 'and';
    }

    return located;
}

function evaluateClause(text: string, ctx: LyrianRequirementContext): LyrianRequirementClause {
    const located = extractFacts(text, ctx);
    if (located.length === 0) return { text, satisfied: null, facts: [] };
    // M6: fold in clause order with each fact's joiner — "A or B, C" is
    // (A || B) && C, not some()/every() over unordered facts.
    let satisfied = located[0].fact.satisfied;
    for (let i = 1; i < located.length; i += 1) {
        const next = located[i].fact.satisfied;
        satisfied = located[i].join === 'or' ? satisfied || next : satisfied && next;
    }
    return { text, satisfied, facts: located.map((entry) => entry.fact) };
}

/** "X mastered. Alternatively, Y." — the alternative rescues the group. */
function groupSentences(sentences: string[]): string[][] {
    const groups: string[][] = [];
    for (const sentence of sentences) {
        if (/^alternatively\b/i.test(sentence) && groups.length > 0) {
            groups[groups.length - 1].push(sentence);
        } else {
            groups.push([sentence]);
        }
    }
    return groups;
}

/**
 * Evaluate a catalog `requirements` string against the character's persisted
 * state. `met` is false only when an engine-verifiable conjunct is unmet
 * (audit M6: "and"/comma/";"/"+" joins are conjunctive; "or" and
 * "Alternatively" disjoin); clauses the engine cannot verify (learned
 * abilities, mystic eye slots, proficiencies, ...) are surfaced for GM
 * review instead of blocking.
 */
export function evaluateClassRequirements(
    text: string,
    ctx: LyrianRequirementContext,
): LyrianRequirementsCheck {
    const trimmed = (text ?? '').trim();
    if (!trimmed || /^(none|n\/a|—|-)?\s*\.?$/i.test(trimmed)) {
        return { text: trimmed, met: true, overridden: false, unverifiable: [], clauses: [] };
    }

    const clauses: LyrianRequirementClause[] = [];
    const unmetGroups: string[] = [];
    const unverifiableGroups: string[] = [];
    for (const group of groupSentences(splitSentences(trimmed))) {
        // M6: "Alternatively" sentences RESCUE their group (disjunction);
        // every other join is conjunctive — splitVerbAnchored only splits
        // on conjunctive joiners, and sentence boundaries AND (RB L144).
        const rescues = group.some(
            (sentence, index) => index > 0 && /^alternatively\b/i.test(sentence),
        );
        const sentenceVerdicts = group.map((sentence) => {
            const evaluated = splitVerbAnchored(sentence)
                .map((clause) => evaluateClause(clause, ctx));
            clauses.push(...evaluated);
            return andVerdict(evaluated.map((clause) => clause.satisfied));
        });
        const verdict = rescues ? orVerdict(sentenceVerdicts) : andVerdict(sentenceVerdicts);
        if (verdict === false) {
            unmetGroups.push(group.join(' '));
        } else if (verdict === null) {
            unverifiableGroups.push(group.join(' '));
        }
    }

    return {
        text: trimmed,
        met: unmetGroups.length === 0,
        overridden: false,
        unverifiable: unverifiableGroups,
        clauses,
    };
}

// ----------------------------------------------------------------------------
// CLASS LADDER PASSIVE PICKS (P4.3 — steps 2, 4, 6)
// ----------------------------------------------------------------------------

function defaultMainStats(): LyrianMainStats {
    return { power: 0, focus: 0, agility: 0, toughness: 0 };
}

function defaultSubStats(): LyrianSubStats {
    return { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 };
}

/** The stat names a step 4/6 text offers ("You gain +1 to Fitness, Awareness or Presence."). */
function parseStatChoices(text: string, stats: readonly string[]): string[] {
    return stats.filter((stat) => new RegExp(`\\b${stat}\\b`, 'i').test(text));
}

/**
 * Resolve the stat a Heart/Soul step grants. A single-option text forces the
 * gain (no pick offered); a multi-option text requires the caller's declared
 * pick (rulebook: the player chooses the passive increase).
 */
function resolveStatPick(
    candidates: string[],
    declared: string | undefined,
    step: number,
    optionName: string,
    className: string,
): string {
    if (candidates.length === 0) {
        throw new Error(
            `Step ${step} of '${className}' has no parseable stat pick — the step text must name main/sub stats`,
        );
    }
    if (candidates.length === 1) return candidates[0];
    if (!declared || !declared.trim()) {
        throw new Error(
            `Step ${step} of '${className}' offers a pick (${candidates.join(', ')}) — pass ${optionName}`,
        );
    }
    const normalized = normalizedLookup(declared);
    const match = candidates.find((candidate) => normalizedLookup(candidate) === normalized);
    if (!match) {
        throw new Error(`'${declared}' is not one of the step ${step} options (${candidates.join(', ')})`);
    }
    return match;
}

/** Human-readable label for a recorded step choice (result messages). */
function formatChoiceLabel(choice: unknown): string {
    if (typeof choice === 'string') return choice;
    try {
        return JSON.stringify(choice) ?? String(choice);
    } catch {
        return String(choice);
    }
}

/**
 * CW-A1: the Heart/Soul passive picks a class's ladder steps 4/6 offer — the
 * SAME parse unlockClassAbility validates against (step 4 raises SUB stats,
 * step 6 raises MAIN stats; the v0.13.3 corpus never mixes the two). A forced
 * single-option step yields an EMPTY list: resolveStatPick applies it without
 * asking, so the Discord creation wizard skips the pick for that step.
 */
export function lyrianClassStepStatOptions(klass: LyrianClass): {
    heartOptions: string[];
    soulOptions: string[];
} {
    const heart = parseStatChoices(klass.progression.step4HeartText ?? '', LYRIAN_SUB_STAT_NAMES);
    const soul = parseStatChoices(klass.progression.step6SoulText ?? '', LYRIAN_MAIN_STAT_NAMES);
    return {
        heartOptions: heart.length > 1 ? heart : [],
        soulOptions: soul.length > 1 ? soul : [],
    };
}

// ----------------------------------------------------------------------------
// KEY-ABILITY SKILL GRANTS (V2-05 — the Cavalier "Mounted Basics" pattern)
// ----------------------------------------------------------------------------

/** A single-skill grant: "You gain 5 skill points in Riding." / "You gain
 *  +5 skill points in the Religion skill." / "You gain +5 skill points to
 *  spend in Medicine." — terminated by a period, an "and" clause (the next
 *  grant), or the "skill" qualifier ("the Religion skill."). A comma means a
 *  multi-skill choice list ("...to spend in Athletics, Stealth, ...") and
 *  does NOT match. */
const KEY_ABILITY_SKILL_GRANT_RE =
    /\bgain\s+\+?(\d+)\s+skill\s+points?\s+(?:to\s+spend\s+)?in\s+(?:the\s+)?([a-z]+)(?:\s+skill)?\s*(?=\.|\s+and\b|$)/gi;
/** Any "gain N skill points" offer — totals the points a benefit text offers
 *  so a multi-skill choice leaves a visible remainder for the GM. */
const KEY_ABILITY_SKILL_POINTS_RE = /\bgain\s+\+?(\d+)\s+skill\s+points?\b/gi;

/**
 * V2-05(c): skill-point grants hidden in the LEARNED key abilities' benefit
 * texts (Cavalier "Mounted Basics": "You gain 5 skill points in Riding.").
 * A duplicate/unusable/partial key ability refunds its EXP — the grant was
 * already given when the ability was first learned — so only `learned`
 * abilities contribute. `auto` aggregates the unambiguous single-skill
 * grants (skill id -> points); `offeredPoints` totals every "gain N skill
 * points" the texts offer — a remainder means a multi-skill choice the GM
 * must still allocate via character_manage:allocate_skills.
 */
function parseKeyAbilitySkillGrants(keyAbilities: UnlockClassKeyAbility[]): {
    auto: Record<string, number>;
    offeredPoints: number;
} {
    const auto: Record<string, number> = {};
    let offeredPoints = 0;
    for (const ka of keyAbilities) {
        if (ka.status !== 'learned') continue;
        const record = findLyrianKeyAbility(ka.id);
        for (const benefit of record?.benefits ?? []) {
            for (const match of benefit.matchAll(KEY_ABILITY_SKILL_POINTS_RE)) {
                offeredPoints += Number(match[1]);
            }
            for (const match of benefit.matchAll(KEY_ABILITY_SKILL_GRANT_RE)) {
                const skill = match[2].toLowerCase().replace(/\s+/g, '_');
                // "Riding" -> riding; names that are not skill ids
                // ("Expert Knowledge", ...) stay GM-side.
                if (!getSkillCategory(skill as LyrianSkillId)) continue;
                auto[skill] = (auto[skill] ?? 0) + Number(match[1]);
            }
        }
    }
    return { auto, offeredPoints };
}

// ----------------------------------------------------------------------------
// UNLOCK CLASS
// ----------------------------------------------------------------------------

export interface UnlockClassOptions {
    /** Mentor Class errand (rulebook § Interlude Actions): the student spends
     *  1 Errand Point instead of 1 Interlude Point (the mentor spends the IP);
     *  the student still pays the EXP, immediately. */
    mentored?: boolean;
    /** GM override: skip the class requirements check. */
    overrideRequirements?: boolean;
    /** Key ability ids/slugs/names the character literally cannot use →
     *  full EXP refund (canon case: Living Lightning for Arachne/Centaur). */
    unusableKeyAbilities?: string[];
    /** Key ability ids/slugs/names the character has everything of but not
     *  exactly → half EXP refund (rulebook: "the abilities don't exactly
     *  match, but you still have everything else the ability has to give"). */
    partialKeyAbilities?: string[];
    /** v0.13.3 racial free class grant (e.g. Gnome -> Miner, House Wi -> Saboteur):
     *  0 EXP, 0 IP/EP, 0 Spirit Core. */
    freeGrant?: boolean;
    /** Flat unlock EXP discount (e.g. Sheepfolk -> Aetherie: 100 EXP off). */
    expDiscount?: number;
}

export type LyrianKeyAbilityStatus = 'learned' | 'duplicate' | 'unusable' | 'partial';

export interface UnlockClassKeyAbility {
    /** Catalog indexId as listed in the class's keyAbilityIds. */
    id: string;
    slug: string;
    name: string;
    status: LyrianKeyAbilityStatus;
}

export interface UnlockClassCosts {
    interludePointsSpent: number;
    errandPointsSpent: number;
    /** tier × 100 — the rulebook's listed cost. */
    expGross: number;
    /** 0, half, or the full gross (duplicate/unusable key ability refunds). */
    expRefunded: number;
    /** What the character actually pays: EXP deducted, Spirit Core gained. */
    expNet: number;
    refundKind: 'none' | 'half' | 'full';
}

export interface UnlockClassResult {
    success: true;
    characterId: string;
    /** Full character record after the spend (CharacterRepository.update). */
    character: Character | NPC;
    classId: string;
    className: string;
    /** The class TIER (1–3) — the unlock gate (tier x 100 EXP + 1 IP). */
    tier: number;
    /** The class's INTERNAL CLASS LEVEL at unlock: 0 — the ladder starts
     *  empty; each later purchase is one of the class's internal levels. */
    internalLevel: number;
    /** The class's ladder length (internal levels to Mastered; catalog-derived
     *  via lyrianClassLadderLength — 7 for every v0.13.3 class, audit §2.1). */
    ladderLength: number;
    mentored: boolean;
    requirements: LyrianRequirementsCheck;
    keyAbilities: UnlockClassKeyAbility[];
    costs: UnlockClassCosts;
    /** The class track row recorded at unlockedStep 0. */
    classProgress: LyrianClassProgress;
    message: string;
}

// ----------------------------------------------------------------------------
// UNLOCK CLASS ABILITY (P4.3 — the ordered 7-step class ladder)
// ----------------------------------------------------------------------------

export interface UnlockClassAbilityOptions {
    /** Step 2 (skills) passive pick: where the "+5 skill points" (expertise
     *  at 2x cost) go. Free declaration — string, skill list, or
     *  {skill: points} — recorded verbatim in stepChoices. */
    skillChoice?: unknown;
    /** Step 4 (Heart) passive pick: which sub stat gains +1 (id/slug/name;
     *  validated against the class's step4HeartText options). */
    heartChoice?: string;
    /** Step 6 (Soul) passive pick: which main stat gains +1 (id/slug/name;
     *  validated against the class's step6SoulText options). */
    soulChoice?: string;
    /** Ladder abilities the character literally cannot use → full EXP refund. */
    unusableAbilities?: string[];
    /** Ladder abilities the character has everything of but not exactly →
     *  half EXP refund ("the abilities don't exactly match, but you still
     *  have everything else the ability has to give"). */
    partialAbilities?: string[];
    /** v0.13.3 racial free class grant step (e.g. Selkie -> Hydromancer step 1):
     *  0 EXP, 0 Spirit Core. */
    freeStep?: boolean;
}

/** Step 1/3/5/7 grant abilities (step 7 the Ultimate); 2/4/6 are passive. */
export type LyrianClassStepKind = 'ability' | 'skills' | 'heart' | 'soul' | 'ultimate';

export interface UnlockClassAbilityStepAbility {
    /** Catalog indexId as listed in the class's progression. */
    id: string;
    slug: string;
    name: string;
    status: 'learned' | 'duplicate' | 'unusable' | 'partial';
}

/** The passive pick recorded in character_classes.step_choices_json. */
export interface LyrianClassStepChoiceRecord {
    step: number;
    kind: 'skills' | 'heart' | 'soul';
    /** Catalog step text — the pick's source of truth. */
    text: string;
    /** The taken pick: a stat name for heart/soul, the caller's declaration
     *  for skills. */
    choice: unknown;
}

export interface UnlockClassAbilityCosts {
    /** 100 EXP — the rulebook's flat per-step cost. */
    expGross: number;
    /** 0, half, or the full 100 (duplicate/unusable/partial refunds). */
    expRefunded: number;
    /** What the character actually pays: EXP deducted, Spirit Core gained. */
    expNet: number;
    refundKind: 'none' | 'half' | 'full';
}

export interface UnlockClassAbilityResult {
    success: true;
    characterId: string;
    /** Full character record after the spend (CharacterRepository.update). */
    character: Character | NPC;
    classId: string;
    className: string;
    /** The class TIER (1–3) — the unlock gate, never a level. */
    tier: number;
    /** The step just learned, 1..7. */
    step: number;
    /** The INTERNAL CLASS LEVEL after this step (= step): how many of the
     *  class's ladder levels are learned. Per-class — Lyrian characters have
     *  no character level (EXP + Spirit Core is character power). */
    internalLevel: number;
    /** The class's ladder length (internal levels to Mastered; catalog-derived
     *  via lyrianClassLadderLength — 7 for every v0.13.3 class, audit §2.1). */
    ladderLength: number;
    stepKind: LyrianClassStepKind;
    /** Present on ability steps (1/3/5/7). */
    ability?: UnlockClassAbilityStepAbility;
    /** The passive pick recorded for this step (2/4/6). */
    stepChoice?: LyrianClassStepChoiceRecord;
    /** V2-05(c): step 2 records the skill pick but does NOT auto-apply the
     *  "+5 skill points" — the GM allocates them via
     *  character_manage:allocate_skills. */
    unallocatedSkillPoints?: number;
    costs: UnlockClassAbilityCosts;
    /** The class track row after advancing (isMastered at step 7). */
    classProgress: LyrianClassProgress;
    /** True when step 7 marked the class Mastered. */
    mastered: boolean;
    message: string;
}

/** Unknown class lookup; carries close-match suggestions for the caller. */
export class LyrianClassNotFoundError extends Error {
    readonly suggestions: string[];

    constructor(query: string, suggestions: string[]) {
        super(
            `'${query}' is not a canon Lyrian class`
            + (suggestions.length > 0 ? `. Did you mean: ${suggestions.join(', ')}?` : ''),
        );
        this.name = 'LyrianClassNotFoundError';
        this.suggestions = suggestions;
    }
}

// ----------------------------------------------------------------------------
// BUY BREAKTHROUGH (P4.4) + FINALIZE CREATION
// ----------------------------------------------------------------------------

export interface BuyBreakthroughOptions {
    /** Spend from the 300 EXP character-creation breakthrough pool instead of
     *  normal EXP. Pool EXP "is not added to your spirit core" (rulebook
     *  § Character Creation step 3); leftover pool EXP is removed by
     *  finalizeCreation. */
    useCreationPool?: boolean;
    /** When useCreationPool is true and the breakthrough straddles the
     *  remaining creation pool (e.g. Human spending 200 + 200 = 400 across
     *  the 300 free pool + 100 Human bonus EXP), draw the remaining creation
     *  pool first (+0 Spirit Core) and pay only the remainder from normal EXP
     *  (+remainder Spirit Core). Default false to preserve strict pool checks. */
    allowSplitCreationPool?: boolean;
}

export interface BuyBreakthroughCosts {
    /** What the purchase costs: the catalog cost, escalated for Primary Stat
     *  Training (+100 per acquisition, capped at 700). */
    expGross: number;
    /** Which pool paid: 'creation' = the creation breakthrough pool,
     *  'exp' = normal EXP (the default once creation is finalized),
     *  'split' = remaining creation pool + normal EXP spillover. */
    pool: 'creation' | 'exp' | 'split';
    /** EXP deducted in total across the paying pool(s). */
    expSpent: number;
    /** Portion paid from the free 300 creation breakthrough pool (+0 SC). */
    creationPoolSpent?: number;
    /** Portion paid from real EXP (+1 SC per EXP). */
    realExpSpent?: number;
    /** Spirit Core gained: the real EXP spent ("Any EXP you spend is
     *  added to your Spirit Core"), 0 for creation pool EXP. */
    spiritCoreGained: number;
}

export interface BuyBreakthroughAbility {
    /** Catalog indexId of the linked True Ability (breakthrough.abilityId). */
    id: string;
    slug: string;
    name: string;
    /** True when the character already knew the ability before this purchase. */
    alreadyKnown: boolean;
}

export interface BuyBreakthroughResult {
    success: true;
    characterId: string;
    /** Full character record after the spend (CharacterRepository.update). */
    character: Character | NPC;
    breakthroughId: string;
    name: string;
    repeatable: boolean;
    /** Acquisition number after this purchase (repeatables stack ranks). */
    rank: number;
    /** Linked True Ability granted by this breakthrough, when the catalog
     *  links one (5 of 90: Flight ×2, the summon contracts ×3). */
    ability?: BuyBreakthroughAbility;
    costs: BuyBreakthroughCosts;
    /** The character_breakthroughs row recorded for this purchase. */
    breakthroughProgress: LyrianBreakthroughProgress;
    message: string;
}

export interface FinalizeCreationResult {
    success: true;
    characterId: string;
    /** Full character record after finalization (creation pool zeroed). */
    character: Character | NPC;
    /** Leftover creation breakthrough EXP removed by finalization. */
    discardedExp: number;
    message: string;
}

// ----------------------------------------------------------------------------
// LYRIAN EXP GAIN + SKYBOUND TRIAL (P4.5)
// ----------------------------------------------------------------------------

export interface AddExpResult {
    success: true;
    characterId: string;
    /** Full character record after the gain (CharacterRepository.update). */
    character: Character | NPC;
    /** EXP requested. */
    amount: number;
    /** EXP that landed in the normal `exp` pool. */
    expGained: number;
    /** Overflow EXP routed into `storedExp` (pre-trial only). */
    storedExpGained: number;
    /** Overflow EXP lost past the 1000 stored-EXP cap. */
    storedExpLost: number;
    /** True when the Skybound Trial made the gain uncapped. */
    skybound: boolean;
    message: string;
}

export interface CompleteSkyboundTrialOptions {
    /** Spirit Core values of the trial's helpers — "Due to the nature of the
     *  test, help from characters above 10000 SC is prohibited." */
    helperSpiritCores?: number[];
}

export interface CompleteSkyboundTrialResult {
    success: true;
    characterId: string;
    /** Full character record after the trial (flag set, stored EXP released). */
    character: Character | NPC;
    /** Stored EXP released into `exp` by the trial. */
    releasedExp: number;
    /** The validated helper Spirit Core values. */
    helperSpiritCores: number[];
    /** Main-skill investment caps after the trial (P3.4 getSkillCap) —
     *  `null` = uncapped ("At Skybound tier (10k spirit core), this limit
     *  is removed"). */
    skillCap: { skillPoints: number | null; expertisePoints: number | null };
    message: string;
}

// ----------------------------------------------------------------------------
// SKILL ALLOCATION + ELEMENTAL MASTERY (P4.6)
// ----------------------------------------------------------------------------

/**
 * The canon elemental masteries — the elemental damage types of § Damage
 * Types: Magic (Arcane, Fire, Water, Earth, Wind, Lightning, Frost) +
 * Divine (Holy, Dark). Astra is its own damage category ("Only commonly
 * done by Fiends"); Physical/Poison are not elemental. § Elemental Mastery:
 * "Some classes or abilities give a character mastery of an element, like
 * for example a mage's Arcane Mastery. Mastery of an element allows a
 * character to use it with channeling weapons. In addition, this mastery
 * lets them create minor magical effects relating to the element... These
 * tricks do not do damage and the effects should never be big enough to
 * affect something in combat." Catalog sources: the Elemental Affinity
 * breakthrough ("You gain Elemental Mastery in an element of your choice...
 * more than once, choosing a different element each time"), Ryujin's
 * Mastery (Fire, Water, Ice, Wind, Lightning, Earth), and the six
 * "Elemental Mastery: X" true abilities.
 */
export const LYRIAN_ELEMENTAL_MASTERIES = [
    'fire', 'water', 'earth', 'wind', 'lightning', 'frost', 'arcane', 'holy', 'dark',
] as const;
export type LyrianElementalMastery = (typeof LYRIAN_ELEMENTAL_MASTERIES)[number];

/** "Ice" — the name Ryujin's Mastery offers — is the Frost damage type. */
const ELEMENT_ALIASES: Record<string, LyrianElementalMastery> = { ice: 'frost' };

function resolveElementalMastery(element: string): LyrianElementalMastery | undefined {
    const normalized = normalizedLookup(element);
    if ((LYRIAN_ELEMENTAL_MASTERIES as readonly string[]).includes(normalized)) {
        return normalized as LyrianElementalMastery;
    }
    return ELEMENT_ALIASES[normalized];
}

export interface AllocateSkillsOptions {
    /** Skill points added directly to each Lyrian skill (1 pt = +1 skill pt). */
    skills?: Record<string, number>;
    /** Expertise points added per {skill, topic} — each granted expertise pt
     *  costs half a skill pt ("Any skill point added as expertise grants 2
     *  points instead of 1"). */
    expertises?: readonly LyrianExpertise[];
    /** Optional skill-point budget the allocation must fit ("Players start
     *  with 10 skill points that can be distributed at their choice").
     *  Charged with the creation-pool formula (P3.7) generalized:
     *  2×skillPts + expertisePts ≤ 2×points. */
    points?: number;
}

export interface AllocateSkillsResult {
    success: true;
    characterId: string;
    /** Full character record after the allocation (CharacterRepository.update). */
    character: Character | NPC;
    /** Resulting skill totals (existing + allocated). */
    skills: Record<string, number>;
    /** Resulting expertise list (existing + granted, merged by skill+topic). */
    expertises: LyrianExpertise[];
    /** Budget accounting — present only when a `points` budget was declared. */
    spent?: { skillPoints: number; expertisePoints: number; budget: number };
    /** P3.4 caps that applied per allocated skill (null = uncapped). */
    caps: Record<string, SkillCaps>;
    message: string;
}

export interface GrantElementalMasteryResult {
    success: true;
    characterId: string;
    /** Full character record after the grant. */
    character: Character | NPC;
    /** Canonical (lowercase) element form granted/confirmed. */
    element: string;
    /** True when the character already held this mastery (idempotent add). */
    alreadyKnown: boolean;
    elementalMasteries: string[];
    message: string;
}

/** Unknown breakthrough lookup; carries close-match suggestions for the caller. */
export class LyrianBreakthroughNotFoundError extends Error {
    readonly suggestions: string[];

    constructor(query: string, suggestions: string[]) {
        super(
            `'${query}' is not a canon Lyrian breakthrough`
            + (suggestions.length > 0 ? `. Did you mean: ${suggestions.join(', ')}?` : ''),
        );
        this.name = 'LyrianBreakthroughNotFoundError';
        this.suggestions = suggestions;
    }
}

export class LyrianProgressionService {
    private readonly db: Database.Database;
    private readonly characterRepo: CharacterRepository;
    private readonly classRepo: ClassProgressionRepo;

    constructor(db: Database.Database) {
        this.db = db;
        this.characterRepo = new CharacterRepository(db);
        this.classRepo = new ClassProgressionRepo(db);
    }

    /**
     * Unlock a Lyrian class (rulebook § Classes "Unlocking new classes"):
     *  - 1 Interlude Point + tier × 100 EXP (mentored: 1 Errand Point);
     *  - key abilities learned immediately, with the rulebook's
     *    duplicate/unusable/partial EXP refunds;
     *  - requirements checked against persisted state (GM overridable);
     *  - Spirit Core gains the net EXP, capped at 9999 pre-Skybound;
     *  - the class track is recorded at unlockedStep 0 (ClassProgressionRepo).
     */
    unlockClass(
        characterId: string,
        classQuery: string,
        options: UnlockClassOptions = {},
    ): UnlockClassResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        // ── Class lookup (close-match suggestions on a miss) ───────────────
        const klass = findLyrianClass(classQuery);
        if (!klass) {
            const suggestions = searchLyrianCatalog(classQuery, { types: ['classes'], limit: 5 })
                .map((result) => `${result.name} (Tier ${result.tier})`);
            throw new LyrianClassNotFoundError(classQuery, suggestions);
        }

        if (this.classRepo.getClass(characterId, klass.slug)) {
            throw new Error(`Character already owns the class '${klass.name}' (${klass.slug})`);
        }

        // Tier gate: the catalog schema pins 1|2|3; the repo re-validates.
        if (![1, 2, 3].includes(klass.tier)) {
            throw new Error(`Class tier must be 1, 2 or 3 (got ${String(klass.tier)})`);
        }

        // The ladder length (internal class levels to Mastered) is
        // catalog-derived — 7 for every v0.13.3 class (audit §2.1), never
        // assumed; the repo caps advancement at it.
        const ladderLength = lyrianClassLadderLength(klass);

        // Rulebook: classes unlock "outside of an Interlude phase ... when
        // taking a rest" — never while the character fights. Same gate as
        // unlockClassAbility (Ponytail #11).
        if (this.isInActiveEncounter(characterId)) {
            throw new Error(
                `Cannot unlock '${klass.name}' while in active combat — classes are `
                + 'unlocked during an Interlude or a rest',
            );
        }

        // ── Requirements (surfaced; GM may override) ───────────────────────
        const requirements: LyrianRequirementsCheck = options.overrideRequirements
            ? { text: klass.requirements, met: true, overridden: true, unverifiable: [], clauses: [] }
            : evaluateClassRequirements(klass.requirements, this.requirementContext(characterId, character));
        if (!requirements.met) {
            const unmet = requirements.clauses
                .filter((clause) => clause.satisfied === false)
                .map((clause) => clause.text);
            throw new Error(
                `'${klass.name}' (Tier ${klass.tier}) requirements not met: ${unmet.join(' | ') || requirements.text}`
                + ' — pass overrideRequirements: true for a GM override',
            );
        }

        // ── Key abilities: classify, then aggregate the refund ─────────────
        const keyAbilities = this.classifyKeyAbilities(klass, characterId, options);
        const refundable = keyAbilities.filter((ka) => ka.status !== 'learned');
        const allDuplicateOrUnusable = keyAbilities.length > 0
            && keyAbilities.every((ka) => ka.status === 'duplicate' || ka.status === 'unusable');
        const refundKind: UnlockClassCosts['refundKind'] = allDuplicateOrUnusable
            ? 'full'
            : refundable.length > 0 ? 'half' : 'none';
        const freeGrant = options.freeGrant === true;
        const expDiscount = Math.max(0, options.expDiscount ?? 0);
        const expGross = freeGrant ? 0 : Math.max(0, klass.tier * EXP_PER_CLASS_TIER - expDiscount);
        const expRefunded = freeGrant
            ? 0
            : refundKind === 'full' ? expGross : refundKind === 'half' ? halve(expGross) : 0;
        const expNet = expGross - expRefunded;

        // ── Resource sufficiency (the listed cost is paid, then refunded) ──
        const mentored = options.mentored ?? false;
        const exp = character.exp ?? 0;
        if (!freeGrant && exp < expGross) {
            throw new Error(
                `Not enough EXP to unlock '${klass.name}' (Tier ${klass.tier}): `
                + `costs ${expGross} EXP, the character has ${exp}`,
            );
        }
        const interludePoints = character.interludePoints ?? 0;
        const errandPoints = character.errandPoints ?? 0;
        if (!freeGrant) {
            if (mentored) {
                if (errandPoints < 1) {
                    throw new Error(
                        `Mentored unlock of '${klass.name}' costs 1 Errand Point (EP) — the character has ${errandPoints} EP`,
                    );
                }
            } else if (interludePoints < 1) {
                throw new Error(
                    `Unlocking '${klass.name}' costs 1 Interlude Point (IP) — the character has ${interludePoints} IP`,
                );
            }
        }

        // ── Spirit Core 9999 spend gate (Skybound Trial) ───────────────────
        const spiritCore = character.spiritCore ?? 0;
        if (!freeGrant && !character.skyboundCompleted && spiritCore + expNet > LYRIAN_SPIRIT_CORE_EXP_CAP) {
            throw new Error(
                `Spirit Core spend cap: ${spiritCore} + ${expNet} EXP = ${spiritCore + expNet} exceeds `
                + `the ${LYRIAN_SPIRIT_CORE_EXP_CAP} EXP cap — "Until the trial is completed, EXP cannot be `
                + `spent past 9999 exp" (complete the Skybound Trial)`,
            );
        }

        // ── Persist: class track + character row (one writer per table) ────
        const classProgress = this.classRepo.unlockClass({
            characterId,
            classId: klass.slug,
            tier: klass.tier,
            expSpent: expNet,
        });
        const updated = this.characterRepo.update(characterId, {
            exp: exp - expNet,
            spiritCore: spiritCore + expNet,
            interludePoints: freeGrant ? interludePoints : interludePoints - (mentored ? 0 : 1),
            errandPoints: freeGrant ? errandPoints : errandPoints - (mentored ? 1 : 0),
        });
        if (!updated) {
            throw new Error(`Failed to persist class unlock for character ${characterId}`);
        }

        // ── V2-05(c): key-ability skill grants ─────────────────────────────
        // Unambiguous single-skill grants ("Mounted Basics" +5 Riding) are
        // auto-applied through allocateSkills — caps validate at the
        // post-unlock Spirit Core, and a cap failure rolls the whole unlock
        // back with the Unit-of-Work. Multi-skill choices stay GM-side and
        // are surfaced in the message so they are never silently missed.
        const skillGrants = parseKeyAbilitySkillGrants(keyAbilities);
        let characterAfterUnlock = updated;
        if (Object.keys(skillGrants.auto).length > 0) {
            characterAfterUnlock = this.allocateSkills(
                characterId, { skills: skillGrants.auto },
            ).character;
        }
        const autoPoints = Object.values(skillGrants.auto)
            .reduce((sum, points) => sum + points, 0);
        const remainingPoints = skillGrants.offeredPoints - autoPoints;
        const skillGrantNote = autoPoints > 0
            ? '; key-ability skill grants auto-applied: '
                + Object.entries(skillGrants.auto)
                    .map(([skill, points]) => `+${points} ${skill}`)
                    .join(', ')
            : '';
        const skillAllocNote = remainingPoints > 0
            ? `; ${remainingPoints} key-ability skill point${remainingPoints === 1 ? '' : 's'} `
                + 'remain to allocate via character_manage:allocate_skills'
            : '';

        const refundNote = expRefunded > 0
            ? ` (${refundKind} refund of ${expRefunded} EXP for duplicate/unusable key abilities)`
            : '';
        return {
            success: true,
            characterId,
            character: characterAfterUnlock,
            classId: klass.slug,
            className: klass.name,
            tier: klass.tier,
            // The class track starts at internal level 0 of ladderLength.
            internalLevel: classProgress.internalLevel,
            ladderLength,
            mentored,
            requirements,
            keyAbilities,
            costs: {
                interludePointsSpent: mentored ? 0 : 1,
                errandPointsSpent: mentored ? 1 : 0,
                expGross,
                expRefunded,
                expNet,
                refundKind,
            },
            classProgress,
            message: `Unlocked ${klass.name} (Tier ${klass.tier})`
                + `${mentored ? ' via Mentor Class (1 EP)' : ' (1 IP)'}: `
                + `spent ${expNet} EXP${refundNote}; Spirit Core ${spiritCore + expNet}`
                + `; class track starts at internal level 0 of ${ladderLength} (Mastered at ${ladderLength})`
                + skillGrantNote + skillAllocNote,
        };
    }

    /**
     * Learn the next ordered INTERNAL CLASS LEVEL (ladder step) of an owned
     * class (rulebook § Classes "Unlocking more abilities"):
     *  - a class ladder is the class's internal levels 1..7 — the rulebook's
     *    "7 levels of normal abilities" (RB L132) — never the character's
     *    level (Lyrian characters have none: EXP + Spirit Core instead);
     *  - costs 100 EXP and 0 Interlude Points; bought during an Interlude or
     *    a rest, never while the character is in active combat;
     *  - levels are learned strictly in order (nextLevel = internalLevel + 1;
     *    ClassProgressionRepo re-validates the ordering);
     *  - levels 1/3/5 are True Abilities and level 7 the Ultimate Ability —
     *    the engine/catalog term for the rulebook's Secret Art (audit N1:
     *    76/188 step-7 abilities are literally named "Secret Art: …") —
     *    which also marks the class Mastered;
     *  - levels 2/4/6 are passive increases (skill/expertise points, a Heart
     *    sub stat, a Soul main stat): the pick is recorded in stepChoices
     *    and, for Heart/Soul, applied to the character's stats;
     *  - a duplicate ability refunds its EXP (full; half on a partial match,
     *    full when literally unusable) — Spirit Core grows by the NET spend;
     *  - the 9999 EXP Skybound cap is judged on the net spend.
     */
    unlockClassAbility(
        characterId: string,
        classQuery: string,
        options: UnlockClassAbilityOptions = {},
    ): UnlockClassAbilityResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        // ── Class lookup (close-match suggestions on a miss) ───────────────
        const klass = findLyrianClass(classQuery);
        if (!klass) {
            const suggestions = searchLyrianCatalog(classQuery, { types: ['classes'], limit: 5 })
                .map((result) => `${result.name} (Tier ${result.tier})`);
            throw new LyrianClassNotFoundError(classQuery, suggestions);
        }

        const progress = this.classRepo.getClass(characterId, klass.slug);
        if (!progress) {
            throw new Error(
                `Character does not own the class '${klass.name}' (${klass.slug})`
                + ' — unlock it first (character_manage:unlock_class)',
            );
        }
        // The ladder length (internal class levels to Mastered) is
        // catalog-derived — 7 for every v0.13.3 class (audit §2.1).
        const ladderLength = lyrianClassLadderLength(klass);
        if (progress.unlockedStep >= ladderLength) {
            throw new Error(
                `Class '${klass.name}' is already Mastered (all ${ladderLength} internal levels / ladder steps learned)`,
            );
        }
        // Rulebook: steps may be bought "outside of an Interlude phase ...
        // when taking a rest" — never while the character fights.
        if (this.isInActiveEncounter(characterId)) {
            throw new Error(
                `Cannot learn a class ability while in active combat — '${klass.name}' ladder steps `
                + 'are bought during an Interlude or a rest',
            );
        }

        // Strictly sequential (the repo re-validates nextStep === current + 1).
        const nextStep = progress.unlockedStep + 1;

        // ── Resolve the step: ability (1/3/5/7) or passive pick (2/4/6) ────
        let stepKind: LyrianClassStepKind;
        let ability: UnlockClassAbilityStepAbility | undefined;
        let stepChoice: LyrianClassStepChoiceRecord | undefined;
        let statUpdates: Partial<Character | NPC> = {};
        // V2-05(c): step 2 records the skill pick but does NOT auto-apply the
        // points — surfaced so the GM allocates them via allocate_skills.
        let unallocatedSkillPoints: number | undefined;
        // V2-05(b): set when a Heart/Soul pick moves the stored HP/Mana pools.
        let poolNote = '';

        if (nextStep === 2) {
            if (options.skillChoice === undefined) {
                throw new Error(
                    `Step 2 of '${klass.name}' is a skill/expertise pick — pass skillChoice `
                    + '(the "+5 skill points" allocation; expertise points cost 2x)',
                );
            }
            stepKind = 'skills';
            stepChoice = {
                step: nextStep,
                kind: 'skills',
                text: klass.progression.step2SkillsText ?? '',
                choice: options.skillChoice,
            };
            const step2Points = /\+?(\d+)\s+skill\s+points?\b/i
                .exec(klass.progression.step2SkillsText ?? '');
            unallocatedSkillPoints = step2Points ? Number(step2Points[1]) : undefined;
        } else if (nextStep === 4) {
            const text = klass.progression.step4HeartText ?? '';
            const pick = resolveStatPick(
                parseStatChoices(text, LYRIAN_SUB_STAT_NAMES),
                options.heartChoice, nextStep, 'heartChoice', klass.name,
            );
            // Heart passives raise a SUB stat — apply +1.
            const subStats: LyrianSubStats = { ...(character.subStats ?? defaultSubStats()) };
            subStats[pick as keyof LyrianSubStats] += 1;
            statUpdates = { subStats };
            stepKind = 'heart';
            stepChoice = { step: nextStep, kind: 'heart', text, choice: pick };
        } else if (nextStep === 6) {
            const text = klass.progression.step6SoulText ?? '';
            const pick = resolveStatPick(
                parseStatChoices(text, LYRIAN_MAIN_STAT_NAMES),
                options.soulChoice, nextStep, 'soulChoice', klass.name,
            );
            // Soul passives raise a MAIN stat — apply +1.
            const mainStats: LyrianMainStats = { ...(character.mainStats ?? defaultMainStats()) };
            mainStats[pick as keyof LyrianMainStats] += 1;
            statUpdates = { mainStats };
            stepKind = 'soul';
            stepChoice = { step: nextStep, kind: 'soul', text, choice: pick };
        } else {
            // Steps 1/3/5 (True Abilities) and 7 (the Ultimate Ability).
            const abilityId = {
                1: klass.progression.step1AbilityId,
                3: klass.progression.step3AbilityId,
                5: klass.progression.step5AbilityId,
                7: klass.progression.step7UltimateAbilityId,
            }[nextStep];
            const record = abilityId ? findLyrianAbility(abilityId) : undefined;
            if (!record) {
                throw new Error(
                    `Class '${klass.name}' step ${nextStep} references an unknown ability (${String(abilityId)})`,
                );
            }
            stepKind = nextStep === 7 ? 'ultimate' : 'ability';

            // Refund classification (rulebook "Unlocking more abilities"):
            // duplicates are derived from the abilities the character already
            // knows; unusable/partial are caller-declared.
            const known = this.knownAbilityIds(characterId);
            const unusable = this.resolveDeclaredAbilities(options.unusableAbilities ?? []);
            const partial = this.resolveDeclaredAbilities(options.partialAbilities ?? []);
            let status: UnlockClassAbilityStepAbility['status'] = 'learned';
            if (unusable.has(record.indexId)) status = 'unusable';
            else if (partial.has(record.indexId)) status = 'partial';
            else if (known.has(record.indexId)) status = 'duplicate';
            ability = { id: record.indexId, slug: record.slug, name: record.name, status };
        }

        // ── V2-05(b): Heart/Soul stat picks keep the stored pools in sync ──
        // A passive that raises Toughness/Power moves maxHp (20 + Tou×10) /
        // maxMana (6 + Pow) through the derived-stats formula; the positive
        // delta is credited to the current hp/mana so the stored HP never
        // stays stale at the creation value. Starvation is the only non-stat
        // input that moves these two pools (injuries/tier/astra move the
        // other derived stats, which are computed on read, never stored).
        if (stepKind === 'heart' || stepKind === 'soul') {
            const pools = (mainStats: LyrianMainStats, subStats: LyrianSubStats) =>
                computeLyrianDerivedStats({
                    ...mainStats,
                    ...subStats,
                    starvationLevel: character.starvationLevel ?? 0,
                });
            const before = pools(
                character.mainStats ?? defaultMainStats(),
                character.subStats ?? defaultSubStats(),
            );
            const afterMain = statUpdates.mainStats
                ?? character.mainStats ?? defaultMainStats();
            const afterSub = statUpdates.subStats
                ?? character.subStats ?? defaultSubStats();
            const after = pools(afterMain, afterSub);
            const hpGain = Math.max(0, after.maxHp - before.maxHp);
            const manaGain = Math.max(0, after.maxMana - before.maxMana);
            statUpdates = {
                ...statUpdates,
                maxHp: after.maxHp,
                maxMana: after.maxMana,
                hp: hpGain > 0 ? Math.min(character.hp + hpGain, after.maxHp) : character.hp,
                mana: manaGain > 0
                    ? Math.min((character.mana ?? 0) + manaGain, after.maxMana)
                    : character.mana,
            };
            const poolChanges: string[] = [];
            if (hpGain > 0) poolChanges.push(`maxHp/hp +${hpGain}`);
            if (manaGain > 0) poolChanges.push(`maxMana/mana +${manaGain}`);
            if (poolChanges.length > 0) {
                poolNote = `; derived pools resynced (${poolChanges.join(', ')})`;
            }
        }

        // ── Costs: 100 EXP, refunds netted off; 0 Interlude Points ─────────
        const freeStep = options.freeStep === true;
        const expGross = freeStep ? 0 : LYRIAN_CLASS_STEP_EXP_COST;
        const expRefunded = freeStep
            ? 0
            : ability
                ? (ability.status === 'duplicate' || ability.status === 'unusable'
                    ? expGross
                    : ability.status === 'partial' ? halve(expGross) : 0)
                : 0;
        const expNet = expGross - expRefunded;
        const refundKind: UnlockClassAbilityCosts['refundKind'] =
            expRefunded === expGross ? 'full' : expRefunded > 0 ? 'half' : 'none';

        // Sufficiency is judged on the GROSS cost (the step is paid, then
        // refunded), mirroring unlockClass.
        const exp = character.exp ?? 0;
        if (!freeStep && exp < expGross) {
            throw new Error(
                `Not enough EXP to learn step ${nextStep} of '${klass.name}': `
                + `costs ${expGross} EXP, the character has ${exp}`,
            );
        }

        // ── Spirit Core 9999 spend gate (Skybound Trial), on the NET spend ─
        const spiritCore = character.spiritCore ?? 0;
        if (!freeStep && !character.skyboundCompleted && spiritCore + expNet > LYRIAN_SPIRIT_CORE_EXP_CAP) {
            throw new Error(
                `Spirit Core spend cap: ${spiritCore} + ${expNet} EXP = ${spiritCore + expNet} exceeds `
                + `the ${LYRIAN_SPIRIT_CORE_EXP_CAP} EXP cap — "Until the trial is completed, EXP cannot be `
                + `spent past 9999 exp" (complete the Skybound Trial)`,
            );
        }

        // ── Persist: ladder step + character row (one writer per table) ────
        const classProgress = this.classRepo.advanceClassStep(
            characterId, klass.slug, nextStep, expNet, stepChoice, ladderLength,
        );
        const updated = this.characterRepo.update(characterId, {
            exp: exp - expNet,
            spiritCore: spiritCore + expNet,
            ...statUpdates,
        });
        if (!updated) {
            throw new Error(`Failed to persist class ability step for character ${characterId}`);
        }

        const mastered = classProgress.isMastered;
        const refundNote = expRefunded > 0
            ? ` (${refundKind} refund of ${expRefunded} EXP for the ${ability?.status} ability)`
            : '';
        const stepLabel = ability
            ? `${ability.name}${nextStep === 7 ? ' (Ultimate Ability)' : ''}`
            : `${stepChoice?.kind} pick: ${formatChoiceLabel(stepChoice?.choice)}`;
        return {
            success: true,
            characterId,
            character: updated,
            classId: klass.slug,
            className: klass.name,
            tier: klass.tier,
            step: nextStep,
            // The internal class level IS the learned-step count.
            internalLevel: nextStep,
            ladderLength,
            stepKind,
            ability,
            stepChoice,
            ...(unallocatedSkillPoints !== undefined ? { unallocatedSkillPoints } : {}),
            costs: { expGross, expRefunded, expNet, refundKind },
            classProgress,
            mastered,
            message: `Learned internal level ${nextStep}/${ladderLength} of ${klass.name}: ${stepLabel}`
                + ` — spent ${expNet} EXP${refundNote}; Spirit Core ${spiritCore + expNet}`
                + (mastered ? ` — ${klass.name} MASTERED` : '')
                + (unallocatedSkillPoints !== undefined
                    ? ` — ${unallocatedSkillPoints} skill points recorded, not auto-applied: `
                        + 'allocate them via character_manage:allocate_skills'
                    : '')
                + poolNote,
        };
    }

    /**
     * Buy a breakthrough (rulebook § Breakthroughs):
     *  - cost = the catalog cost (Primary Stat Training escalates +100 per
     *    acquisition, capped at 700 — its description, verbatim);
     *    "Breakthroughs do not cost an interlude point" (0 IP);
     *  - taken ONCE unless the catalog marks it repeatable — repeatables
     *    stack a rank (ClassProgressionRepo.recordBreakthrough);
     *  - spending modes: `useCreationPool: true` spends the 300 EXP
     *    character-creation breakthrough pool, which "is not added to your
     *    spirit core"; the default spends normal EXP, which adds the cost to
     *    Spirit Core under the 9999 pre-Skybound cap;
     *  - a catalog-linked `abilityId` True Ability joins known abilities.
     */
    buyBreakthrough(
        characterId: string,
        breakthroughQuery: string,
        options: BuyBreakthroughOptions = {},
    ): BuyBreakthroughResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        // ── Breakthrough lookup (close-match suggestions on a miss) ───────
        const record = findLyrianBreakthrough(breakthroughQuery);
        if (!record) {
            const suggestions = searchLyrianCatalog(breakthroughQuery, { types: ['breakthroughs'], limit: 5 })
                .map((result) => `${result.name} (${findLyrianBreakthrough(result.slug)?.cost ?? 0} EXP)`);
            throw new LyrianBreakthroughNotFoundError(breakthroughQuery, suggestions);
        }

        // ── Once-only rule (rulebook: "You can only take each Breakthrough
        //    once unless it is specified in the description"); repeatables
        //    stack a rank instead.
        const existing = this.classRepo.getBreakthrough(characterId, record.slug);
        const acquisitions = existing?.rank ?? 0;
        if (existing && !record.repeatable) {
            throw new Error(
                `'${record.name}' can only be taken once — it is not marked repeatable `
                + `(rank ${existing.rank} already recorded)`,
            );
        }

        // ── Cost: catalog cost; Primary Stat Training escalates per its
        //    description ("increases by 100, up to a maximum of 700").
        const expGross = record.slug === PRIMARY_STAT_TRAINING_SLUG
            ? Math.min(
                record.cost + PRIMARY_STAT_TRAINING_COST_STEP * acquisitions,
                PRIMARY_STAT_TRAINING_MAX_COST,
            )
            : record.cost;

        // ── Linked ability: the catalog links 5 breakthroughs to a True
        //    Ability (abilityId); it joins the character's known abilities.
        //    Judged BEFORE recording this purchase, so a repeat grant (e.g.
        //    Racial Flight then Celestial Dragon, both granting Flight) is a
        //    duplicate.
        let ability: BuyBreakthroughAbility | undefined;
        if (record.abilityId) {
            const linked = findLyrianAbility(record.abilityId);
            if (!linked) {
                throw new Error(
                    `Breakthrough '${record.name}' references an unknown ability (${record.abilityId})`,
                );
            }
            ability = {
                id: linked.indexId,
                slug: linked.slug,
                name: linked.name,
                alreadyKnown: this.knownAbilityIds(characterId).has(linked.indexId),
            };
        }

        // ── Spending modes ─────────────────────────────────────────────────
        const useCreationPool = options.useCreationPool ?? false;
        const allowSplit = useCreationPool && (options.allowSplitCreationPool ?? false);
        const creationPoolBalance = character.creationBreakthroughExp ?? 0;
        const normalExpBalance = character.exp ?? 0;

        let creationPoolSpent = 0;
        let realExpSpent = 0;

        if (allowSplit) {
            creationPoolSpent = Math.min(creationPoolBalance, expGross);
            realExpSpent = expGross - creationPoolSpent;
            if (normalExpBalance < realExpSpent) {
                throw new Error(
                    `Not enough EXP to buy '${record.name}': costs ${expGross} EXP `
                    + `(${creationPoolBalance} creation pool + ${normalExpBalance} normal EXP available)`,
                );
            }
        } else if (useCreationPool) {
            if (creationPoolBalance < expGross) {
                throw new Error(
                    `Not enough creation breakthrough EXP to buy '${record.name}': `
                    + `costs ${expGross}, the creation pool has ${creationPoolBalance}`,
                );
            }
            creationPoolSpent = expGross;
        } else {
            if (normalExpBalance < expGross) {
                throw new Error(
                    `Not enough EXP to buy '${record.name}': `
                    + `costs ${expGross} EXP, the character has ${normalExpBalance}`,
                );
            }
            realExpSpent = expGross;
        }

        // ── Spirit Core 9999 spend gate (Skybound Trial), real EXP only:
        //    creation pool EXP "is not added to your spirit core".
        const spiritCore = character.spiritCore ?? 0;
        if (realExpSpent > 0 && !character.skyboundCompleted
            && spiritCore + realExpSpent > LYRIAN_SPIRIT_CORE_EXP_CAP) {
            throw new Error(
                `Spirit Core spend cap: ${spiritCore} + ${realExpSpent} EXP = ${spiritCore + realExpSpent} exceeds `
                + `the ${LYRIAN_SPIRIT_CORE_EXP_CAP} EXP cap — "Until the trial is completed, EXP cannot be `
                + `spent past 9999 exp" (complete the Skybound Trial)`,
            );
        }
        const spiritCoreGained = realExpSpent;
        const poolKind: 'creation' | 'exp' | 'split' =
            creationPoolSpent > 0 && realExpSpent > 0
                ? 'split'
                : creationPoolSpent > 0
                    ? 'creation'
                    : 'exp';

        // ── Persist: breakthrough row + character row (one writer per table) ──
        const breakthroughProgress = this.classRepo.recordBreakthrough({
            characterId,
            breakthroughId: record.slug,
            expSpent: expGross,
            fromCreationPool: poolKind === 'creation',
        });
        const updates: Partial<Character | NPC> = {};
        if (creationPoolSpent > 0) {
            updates.creationBreakthroughExp = creationPoolBalance - creationPoolSpent;
        }
        if (realExpSpent > 0) {
            updates.exp = normalExpBalance - realExpSpent;
            updates.spiritCore = spiritCore + spiritCoreGained;
        }
        // V2-05(a): Rich Parents credits its funds at purchase time —
        // "You start the game with an additional 3000 Clim of funds."
        // (catalog description). Keep currency.clim and the scalar clim
        // mirror in sync (P3.6); the credit lands in the same write as the
        // EXP spend, inside the call's Unit-of-Work.
        const richParents = record.slug === RICH_PARENTS_SLUG
            || normalizedLookup(record.name) === normalizedLookup(RICH_PARENTS_NAME);
        if (richParents) {
            const clim = (character.clim ?? 0) + RICH_PARENTS_CLIM;
            updates.clim = clim;
            updates.currency = { clim };
        }
        const updated = this.characterRepo.update(characterId, updates);
        if (!updated) {
            throw new Error(`Failed to persist breakthrough purchase for character ${characterId}`);
        }

        const abilityNote = ability
            ? `; ${ability.alreadyKnown ? `${ability.name} already known` : `granted ${ability.name}`}`
            : '';
        return {
            success: true,
            characterId,
            character: updated,
            breakthroughId: record.slug,
            name: record.name,
            repeatable: record.repeatable,
            rank: breakthroughProgress.rank,
            ability,
            costs: {
                expGross,
                pool: poolKind,
                expSpent: expGross,
                creationPoolSpent,
                realExpSpent,
                spiritCoreGained,
            },
            breakthroughProgress,
            message: `Bought ${record.name} (rank ${breakthroughProgress.rank})`
                + (poolKind === 'creation'
                    ? ` from the creation breakthrough pool: spent ${expGross} pool EXP (Spirit Core unchanged)`
                    : poolKind === 'split'
                        ? ` (split: ${creationPoolSpent} creation pool EXP [+0 SC] + ${realExpSpent} real EXP [+${realExpSpent} SC]; Spirit Core ${spiritCore + spiritCoreGained})`
                        : ` — spent ${expGross} EXP; Spirit Core ${spiritCore + spiritCoreGained}`)
                + abilityNote
                + (richParents ? `; credited +${RICH_PARENTS_CLIM} Clim (Rich Parents funds)` : ''),
        };
    }

    /**
     * Finalize character creation (rulebook § Character Creation step 3):
     * "any exp not spent during this time is removed after the character
     * creation process" — leftover creation breakthrough EXP is discarded so
     * the pool cannot be abused post-creation. Idempotent.
     */
    finalizeCreation(characterId: string): FinalizeCreationResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }
        const leftover = character.creationBreakthroughExp ?? 0;
        const updated = this.characterRepo.update(characterId, { creationBreakthroughExp: 0 });
        if (!updated) {
            throw new Error(`Failed to finalize creation for character ${characterId}`);
        }
        return {
            success: true,
            characterId,
            character: updated,
            discardedExp: leftover,
            message: leftover > 0
                ? `Character creation finalized — ${leftover} leftover creation breakthrough EXP removed`
                : 'Character creation finalized — creation breakthrough pool already empty',
        };
    }

    /**
     * Gain EXP (rulebook § Progression: "When you get EXP, it is added to
     * your EXP count"; § Skybound Trial: "Until the trial is completed, EXP
     * cannot be spent past 9999 exp. Any excess EXP obtained before
     * completing the trial is stored, up to a maximum of 1000 stored exp.").
     *
     * Pre-trial, the gain is split: the normal `exp` pool fills up to
     * `9999 - spiritCore` (the pre-trial spend ceiling), and the overflow is
     * routed into `storedExp`, capped at 1000 — overflow past the stored cap
     * is lost and reported. Post-trial, the whole gain lands in `exp`
     * uncapped. Spirit Core only grows by SPENDING, never by gaining.
     */
    addExp(characterId: string, amount: number): AddExpResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }
        if (!Number.isInteger(amount) || amount < 1) {
            throw new Error(`EXP amount must be a positive integer (got ${String(amount)})`);
        }

        const exp = character.exp ?? 0;
        const spiritCore = character.spiritCore ?? 0;
        const storedExp = character.storedExp ?? 0;
        const skybound = character.skyboundCompleted ?? false;

        let expGained = amount;
        let storedExpGained = 0;
        let storedExpLost = 0;
        let newExp = exp + amount;
        let newStoredExp = storedExp;

        if (!skybound) {
            // Pre-trial: normal EXP fills to the 9999 spend ceiling, the
            // excess is stored up to 1000, and anything past that is lost.
            const expRoom = Math.max(0, LYRIAN_SPIRIT_CORE_EXP_CAP - spiritCore);
            const total = exp + amount;
            if (total > expRoom) {
                expGained = Math.max(0, expRoom - exp);
                newExp = exp + expGained;
                const overflow = total - expRoom;
                const storedRoom = Math.max(0, LYRIAN_STORED_EXP_CAP - storedExp);
                storedExpGained = Math.min(overflow, storedRoom);
                storedExpLost = overflow - storedExpGained;
                newStoredExp = storedExp + storedExpGained;
            }
        }

        const updated = this.characterRepo.update(characterId, {
            exp: newExp,
            storedExp: newStoredExp,
        });
        if (!updated) {
            throw new Error(`Failed to persist EXP gain for character ${characterId}`);
        }

        const message = skybound
            ? `Gained ${amount} EXP (Skybound Trial complete — uncapped): EXP ${exp} → ${newExp}`
            : `Gained ${amount} EXP: ${expGained} to EXP (${exp} → ${newExp})`
                + (storedExpGained > 0 ? `, ${storedExpGained} overflow stored (stored EXP ${storedExp} → ${newStoredExp})` : '')
                + (storedExpLost > 0
                    ? ` — ${storedExpLost} overflow EXP LOST past the ${LYRIAN_STORED_EXP_CAP} stored-EXP cap`
                    : '');
        return {
            success: true,
            characterId,
            character: updated,
            amount,
            expGained,
            storedExpGained,
            storedExpLost,
            skybound,
            message,
        };
    }

    /**
     * Complete the Skybound Trial (rulebook § Skybound Trial): the deadly
     * challenge that breaks the 9999 EXP limit.
     *
     *  - "Due to the nature of the test, help from characters above 10000 SC
     *    is prohibited" — every helper Spirit Core must be ≤ 10000.
     *  - Sets `skyboundCompleted = true` and releases all `storedExp` into
     *    `exp` ("exp += storedExp; storedExp = 0").
     *  - Unlocks uncapped normal skill investment — P3.4 getSkillCap reports
     *    the main-skill caps as `null` once the trial is complete.
     */
    completeSkyboundTrial(
        characterId: string,
        options: CompleteSkyboundTrialOptions = {},
    ): CompleteSkyboundTrialResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        const helperSpiritCores = options.helperSpiritCores ?? [];
        for (const helperSc of helperSpiritCores) {
            if (helperSc > LYRIAN_SKYBOUND_TRIAL_HELPER_SC_CAP) {
                throw new Error(
                    `Skybound Trial helper Spirit Core ${helperSc} exceeds the `
                    + `${LYRIAN_SKYBOUND_TRIAL_HELPER_SC_CAP} limit — "Due to the nature of the `
                    + `test, help from characters above 10000 SC is prohibited"`,
                );
            }
        }

        const storedExp = character.storedExp ?? 0;
        const updated = this.characterRepo.update(characterId, {
            skyboundCompleted: true,
            exp: (character.exp ?? 0) + storedExp,
            storedExp: 0,
        });
        if (!updated) {
            throw new Error(`Failed to complete the Skybound Trial for character ${characterId}`);
        }

        // P3.4: the trial removes the main-skill cap — verify the unlock.
        const skillCap = getSkillCap('main', updated.spiritCore ?? 0, true);

        return {
            success: true,
            characterId,
            character: updated,
            releasedExp: storedExp,
            helperSpiritCores,
            skillCap,
            message: `Skybound Trial complete — ${storedExp} stored EXP released into EXP `
                + `(EXP ${(character.exp ?? 0)} → ${(character.exp ?? 0) + storedExp}); Spirit Core `
                + `${updated.spiritCore ?? 0}; EXP may now be spent past `
                + `${LYRIAN_SPIRIT_CORE_EXP_CAP} and skill caps are uncapped`,
        };
    }

    /**
     * Allocate skill points and/or expertise points (P4.6).
     *
     * Canon:
     *  - § Choose Skills: "Players start with 10 skill points that can be
     *    distributed at their choice."
     *  - § Expertise: "Any skill point added as expertise grants 2 points
     *    instead of 1." — expertise costs half a skill point, so a declared
     *    `points` budget is charged with the creation-pool formula
     *    (2×skillPts + expertisePts ≤ 2×points, P3.7).
     *  - § Skill cap: the RESULTING totals are validated against the P3.4
     *    caps at the character's Spirit Core / Skybound state (main 15/15,
     *    +5 at 5k, uncapped Skybound; artisan 10/10; gathering 15 with zero
     *    expertise).
     *  - § Artisan Expertise: granted topics are validated against the canon
     *    domains (P3.3), including "no possible expertises" on gathering.
     *
     * Deltas merge onto existing totals (additive — the character keeps what
     * it has); persistence goes through CharacterRepository.update (one
     * writer per table, inside the call's Unit-of-Work).
     */
    allocateSkills(characterId: string, options: AllocateSkillsOptions): AllocateSkillsResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        const skillAdds = options.skills ?? {};
        const expertiseAdds = options.expertises ?? [];
        // Ponytail #20: negative/fractional points are a caller bug — a
        // negative entry silently "adds" points back and a fraction breaks
        // the 1-skill-point = 2-expertise-points conversion.
        for (const [skillId, points] of Object.entries(skillAdds)) {
            if (!Number.isInteger(points) || points <= 0) {
                throw new Error(
                    `Skill '${skillId}' allocation must be a positive integer number ` +
                    `of points (got ${points})`,
                );
            }
        }
        for (const entry of expertiseAdds) {
            if (!Number.isInteger(entry.points) || entry.points <= 0) {
                throw new Error(
                    `Expertise '${entry.skill}/${entry.topic}' allocation must be a ` +
                    `positive integer number of points (got ${entry.points})`,
                );
            }
        }
        const skillPointsAdded = Object.values(skillAdds).reduce((sum, points) => sum + points, 0);
        const expertisePointsAdded = expertiseAdds.reduce((sum, entry) => sum + entry.points, 0);
        if (skillPointsAdded === 0 && expertisePointsAdded === 0) {
            throw new Error(
                `Nothing to allocate for character ${characterId} — pass skills and/or expertises`,
            );
        }

        // Budget: expertise costs half a skill point ("grants 2 points instead
        // of 1") — the creation-pool formula (P3.7), generalized.
        if (options.points !== undefined) {
            const budget = 2 * options.points;
            const cost = 2 * skillPointsAdded + expertisePointsAdded;
            if (cost > budget) {
                throw new Error(
                    `Skill allocation exceeds the ${options.points}-point budget: `
                    + `${skillPointsAdded} skill points + ${expertisePointsAdded} expertise points `
                    + '(expertise costs 2x — 1 skill point = 2 expertise points)',
                );
            }
        }

        // P3.3: artisan domains + gathering zero-expertise on the granted entries.
        for (const entry of expertiseAdds) {
            const domain = validateArtisanExpertise(entry);
            if (!domain.valid) {
                throw new Error(`Expertise invalid: ${domain.reason}`);
            }
        }

        // Merge onto existing totals (expertise identity = skill + normalized
        // topic, the P3.4 convention — "Forests" and "forests" are one entry).
        const priorSkills = (character.skills ?? {}) as Record<string, number>;
        const skills: Record<string, number> = { ...priorSkills };
        for (const [skillId, points] of Object.entries(skillAdds)) {
            skills[skillId] = (skills[skillId] ?? 0) + points;
        }
        const priorExpertises = (character.expertises ?? []) as LyrianExpertise[];
        const expertises: LyrianExpertise[] = priorExpertises.map((entry) => ({ ...entry }));
        for (const entry of expertiseAdds) {
            const key = `${entry.skill}\u0000${normalizeExpertiseTopic(entry.topic)}`;
            const existing = expertises.find(
                (prior) => `${prior.skill}\u0000${normalizeExpertiseTopic(prior.topic)}` === key,
            );
            if (existing) {
                existing.points += entry.points;
            } else {
                expertises.push({ ...entry });
            }
        }

        // P3.4: the RESULTING totals must respect the caps at the character's
        // Spirit Core / Skybound state.
        const allocation = validateSkillAllocation({
            skills,
            expertises,
            spiritCore: character.spiritCore ?? 0,
            skyboundCompleted: character.skyboundCompleted ?? false,
        });
        if (!allocation.valid) {
            throw new Error(
                `Skill allocation exceeds caps: ${allocation.errors.map((error) => error.message).join('; ')}`,
            );
        }

        const updated = this.characterRepo.update(characterId, { skills, expertises });
        if (!updated) {
            throw new Error(`Failed to allocate skills for character ${characterId}`);
        }

        return {
            success: true,
            characterId,
            character: updated,
            skills,
            expertises,
            spent: options.points !== undefined
                ? {
                    skillPoints: skillPointsAdded,
                    expertisePoints: expertisePointsAdded,
                    budget: options.points,
                }
                : undefined,
            caps: allocation.caps,
            message: `Allocated ${skillPointsAdded} skill points + ${expertisePointsAdded} expertise points `
                + `(1 skill pt = 2 expertise pts) to ${updated.name}; resulting totals validated against `
                + `the P3.4 caps at Spirit Core ${updated.spiritCore ?? 0}`
                + `${updated.skyboundCompleted ? ' (Skybound — uncapped)' : ''}`
                + `${options.points !== undefined ? ` within the ${options.points}-point budget` : ''}`,
        };
    }

    /**
     * Grant Elemental Mastery (P4.6), idempotently.
     *
     * Canon — § Elemental Mastery: "Some classes or abilities give a character
     * mastery of an element, like for example a mage's Arcane Mastery. Mastery
     * of an element allows a character to use it with channeling weapons. In
     * addition, this mastery lets them create minor magical effects relating to
     * the element... These tricks do not do damage and the effects should never
     * be big enough to affect something in combat." The canon elements are the
     * elemental damage types (§ Damage Types): Magic (Arcane, Fire, Water,
     * Earth, Wind, Lightning, Frost) + Divine (Holy, Dark). Catalog sources:
     * the Elemental Affinity breakthrough (repeatable, "choosing a different
     * element each time"), Ryujin's Mastery ("Ice" = the Frost damage type),
     * and the six "Elemental Mastery: X" true abilities. Mastered elements
     * feed class requirements ("Any class mastered or Wind mastered." —
     * aeromancer) through the P4.2 requirement context, and wand damage-type
     * selection ("The damage type must be an element type you have mastered").
     */
    grantElementalMastery(characterId: string, element: string): GrantElementalMasteryResult {
        const character = this.characterRepo.findById(characterId);
        if (!character) {
            throw new Error(`Character ${characterId} not found`);
        }

        const canonical = resolveElementalMastery(element);
        if (!canonical) {
            throw new Error(
                `'${element}' is not a canon Lyrian element — elemental masteries: `
                + `${LYRIAN_ELEMENTAL_MASTERIES.join(', ')}`,
            );
        }

        const prior = (character.elementalMasteries ?? []) as string[];
        const alreadyKnown = prior.some((mastery) => normalizedLookup(mastery) === canonical);
        const elementalMasteries = alreadyKnown ? prior : [...prior, canonical];
        const updated = this.characterRepo.update(characterId, { elementalMasteries });
        if (!updated) {
            throw new Error(`Failed to grant elemental mastery for character ${characterId}`);
        }

        return {
            success: true,
            characterId,
            character: updated,
            element: canonical,
            alreadyKnown,
            elementalMasteries,
            message: alreadyKnown
                ? `${canonical} elemental mastery already known to ${updated.name} — idempotent, no change`
                : `Granted ${canonical} elemental mastery to ${updated.name} — channeling weapons may use `
                  + `${canonical}; minor elemental effects unlocked (never combat-affecting)`,
        };
    }

    /**
     * Abilities the character already knows: the key abilities of every owned
     * class (learned on unlock) plus the ladder steps already purchased on
     * each one — the rulebook refunds a duplicate obtained "by spending EXP
     * in a class", whichever class taught it first.
     */
    private knownAbilityIds(characterId: string): Set<string> {
        const known = new Set<string>();
        for (const entry of this.classRepo.getClasses(characterId)) {
            const klass = findLyrianClass(entry.classId);
            if (!klass) continue;
            for (const id of klass.keyAbilityIds) known.add(id);
            const progression = klass.progression;
            if (entry.unlockedStep >= 1 && progression.step1AbilityId) known.add(progression.step1AbilityId);
            if (entry.unlockedStep >= 3 && progression.step3AbilityId) known.add(progression.step3AbilityId);
            if (entry.unlockedStep >= 5 && progression.step5AbilityId) known.add(progression.step5AbilityId);
            if (entry.unlockedStep >= 7 && progression.step7UltimateAbilityId) known.add(progression.step7UltimateAbilityId);
        }
        // P4.4: breakthrough-linked True Abilities (catalog abilityId) are
        // known too — a repeat grant or a ladder step duplicating them is a
        // duplicate, exactly like class-taught abilities.
        for (const entry of this.classRepo.getBreakthroughs(characterId)) {
            const breakthrough = findLyrianBreakthrough(entry.breakthroughId);
            if (breakthrough?.abilityId) known.add(breakthrough.abilityId);
        }
        return known;
    }

    /** Normalize caller-declared ability ids/slugs/names to catalog indexIds. */
    private resolveDeclaredAbilities(queries: string[]): Set<string> {
        const ids = new Set<string>();
        for (const query of queries) {
            const record = findLyrianAbility(query);
            ids.add(record?.indexId ?? normalizedLookup(query));
        }
        return ids;
    }

    /** True when the character's token sits in an active encounter. */
    private isInActiveEncounter(characterId: string): boolean {
        const row = this.db
            .prepare(`
                SELECT e.id FROM encounters e
                JOIN json_each(e.tokens) t
                WHERE e.status = 'active' AND json_extract(t.value, '$.id') = ?
                LIMIT 1
            `)
            .get(characterId) as { id: string } | undefined;
        return row !== undefined;
    }

    /**
     * Key abilities the character learns on unlock, classified for the
     * rulebook's refund rules. Duplicates are derived from the key abilities
     * of the character's OTHER unlocked classes (rulebook: "This applies even
     * when learning a new class"); unusable/partial are caller-declared —
     * the rulebook lists the unusable cases explicitly ("Ararchne/Centaur
     * getting Living Lightning").
     */
    private classifyKeyAbilities(
        klass: LyrianClass,
        characterId: string,
        options: UnlockClassOptions,
    ): UnlockClassKeyAbility[] {
        const unusable = this.resolveKeyAbilityIds(options.unusableKeyAbilities ?? []);
        const partial = this.resolveKeyAbilityIds(options.partialKeyAbilities ?? []);

        // Ponytail #4: a duplicate is anything the character ALREADY knows —
        // not only key abilities of other owned classes. Ladder steps and
        // breakthroughs already purchased also count, so unlockClass and
        // unlockClassAbility agree on what "duplicate" means (both refund
        // through knownAbilityIds).
        const owned = new Set<string>(this.knownAbilityIds(characterId));

        return klass.keyAbilityIds.map((id) => {
            const record = findLyrianKeyAbility(id);
            let status: LyrianKeyAbilityStatus = 'learned';
            if (unusable.has(id)) status = 'unusable';
            else if (partial.has(id)) status = 'partial';
            else if (owned.has(id)) status = 'duplicate';
            return { id, slug: record?.slug ?? '', name: record?.name ?? id, status };
        });
    }

    /** Normalize caller-supplied key ability ids/slugs/names to catalog indexIds. */
    private resolveKeyAbilityIds(queries: string[]): Set<string> {
        const ids = new Set<string>();
        for (const query of queries) {
            const record = findLyrianKeyAbility(query);
            ids.add(record?.indexId ?? normalizedLookup(query));
        }
        return ids;
    }

    private requirementContext(
        characterId: string,
        character: Character | NPC,
    ): LyrianRequirementContext {
        const knownAbilityIds = this.knownAbilityIds(characterId);
        const ownedBreakthroughSlugs = new Set(
            this.classRepo.getBreakthroughs(characterId).map((entry) => entry.breakthroughId),
        );
        return {
            primaryRace: character.primaryRace,
            ancestry: character.ancestry,
            elementalMasteries: character.elementalMasteries ?? [],
            skills: (character.skills ?? {}) as Record<string, number | undefined>,
            // Audit task 4 (§3 M8/S1-S5): the persisted fields the
            // requirement parser verifies — expertises (topic-named skill
            // gates), known abilities (learned-ability + spell-count facts),
            // proficiencies, mystic-eye slot sources (eye-named
            // breakthroughs) and per-class ladder tracks ("any points in
            // \\<class\\>").
            expertises: (character.expertises ?? []) as readonly LyrianExpertise[],
            learnedAbilityIds: knownAbilityIds,
            spellCount: [...knownAbilityIds]
                .filter((id) => findLyrianAbility(id)?.flags.isSpell)
                .length,
            weaponProficiencies: character.weaponProficiencies ?? [],
            armorProficiencies: character.armorProficiencies ?? [],
            mysticEyeSlots: getLyrianCatalog().breakthroughs
                .filter((record) => ownedBreakthroughSlugs.has(record.slug) && /\beye/i.test(record.name))
                .length,
            ownedClassSteps: Object.fromEntries(
                this.classRepo.getClasses(characterId).map((entry) => [entry.classId, entry.unlockedStep]),
            ),
            masteredClassSlugs: new Set(
                this.classRepo.getMasteredClasses(characterId).map((entry) => entry.classId),
            ),
            ownedBreakthroughSlugs,
        };
    }
}