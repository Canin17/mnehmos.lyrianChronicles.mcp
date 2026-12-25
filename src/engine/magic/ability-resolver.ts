/**
 * Ability Resolver — Lyrian Chronicles v0.13.3 (P7.3).
 *
 * "LLM describes, engine validates" — resolveLyrianAbility(input) turns a
 * validated ability use into engine state, integrating ability-database
 * (P7.1), ability-validator (P7.2), lyrian-attack-resolver (P6.5),
 * damage.ts (P2.1) and rules-math (P2.4). resolveLyrianSave is the pure
 * Potency/2d10 save primitive.
 *
 * Pipeline:
 *  1. Validation & resource deduction — validateAbilityUse runs first; an
 *     invalid use returns failure WITHOUT deducting or recording state.
 *     A valid use deducts AP/RP/Mana at the effective costs (Prone bump,
 *     Circuit first-use mana reduction, choice/variable costs — all the
 *     validator's work), plus the Overcharge extra spend ("You may spend
 *     additional AP and/or Mana to increase the power of the ability"; the
 *     per-ability exchange rate lives in the ability text, so the caller
 *     declares it: overchargeAp/overchargeMana, keyword-gated and
 *     pool-checked). Cooldown tracking is recorded after a successful
 *     use: the upgrade-family key (Rapid bypasses once-per-round entirely,
 *     Half Rapid tracks used targets instead — "may be used once on each
 *     creature every round" — as a Record keyed by ability id so two
 *     distinct Half Rapid abilities each keep their own per-creature
 *     pool), the shared Secret Art/Esoteric Art encounter pool, the
 *     Miracle encounter cap, and circuitReductionUsed ("The
 *     first time each combat you use an ability with this keyword, the
 *     mana cost is reduced by 1. Afterwards, this mana cost reduction is
 *     removed from all abilities with this keyword.").
 *  2. Potency & 2d10 saves — resolveLyrianSave: "The potency of an ability
 *     reflects how hard it is to avoid its effect. It's equal to
 *     11+The caster's Focus" (+ potencyBonus, e.g. Dense Mana's "increasing
 *     the Potency of your next ability by 2"). "When resisting an effect,
 *     the target rolls a save. A save is 2d10+Toughness" (+ saveBonus).
 *     Meets-or-beats potency = save succeeded; the result reports the
 *     margin and the effect scaling (full on failure; on success the
 *     ability's declared 'none' (default) / 'half').
 *  3. Attack-based abilities & AoE targeting — attack-based abilities
 *     route through resolveLyrianAttack (P6.5) per target. Blanketing:
 *     "roll one accuracy and damage check that applies against all
 *     targets" — the FIRST target's accuracy roll and damage dice are
 *     captured and replayed against every other target. Scatter: "roll a
 *     separate accuracy and damage check against each target" (also the
 *     default when neither keyword is present). Artillery: "any cover is
 *     calculated from above the target rather than from your position to
 *     the target" — reported on targeting.notes (cover facts are the
 *     caller's; the attack resolver takes evasion/guard as given).
 *     Salvo: "All attacks in a Salvo attack are rolled at the same time.
 *     An enemy reacting to 1 of the attacks with a basic Dodge or Block
 *     may use that same reaction against the other attacks in the salvo
 *     at no additional cost" — one reaction input applies to every
 *     resolution; the simultaneity + shared-reaction rules are reported
 *     on targeting.notes. Multi-attack abilities ("You make 3 light
 *     attacks") resolve attackCount times per target, detected from the
 *     text or declared via attack.attackCount.
 *  4. Channeling — "Any Enchantment effect placed on a channeling weapon
 *     applies to any spells you cast while holding the weapon. You can
 *     only gain this benefit once, even if holding two enchanted
 *     channeling weapons." At most ONE enchantment from
 *     channelingEnchantments applies (the first); its rules-math
 *     modifiers join the attack damage modifiers; the rest are reported
 *     as ignored.
 *  5. Persistent effect state — Upkeep ("You may choose to pay the cost
 *     at the beginning of your turn. If you don't, the effect is
 *     terminated.") registers the ability's upkeep cost text;
 *     Concentration is a max-1 slot that freely replaces the previous
 *     effect ("They may drop a Concentration effect during their turn
 *     for 0 AP"); Stance/Song/Transformation/Domain register their
 *     exclusivity slots with the active abilities they replace (the same
 *     categories the validator reports on replacesExclusive).
 *
 * Design calls (rulebook silent or task-level):
 *   - Attack/save detection is best-effort from the ability text (an
 *     attack instruction phrase "you make a Heavy attack", attack keywords
 *     like Sure Hit + a size word, "must save against your Potency") and
 *     always overridable via the explicit attack/save inputs. shortcut:
 *     text heuristics, not a full parse; callers that know better pass
 *     the explicit spec.
 *   - Blanketing replays the captured roll/dice through injected rollers
 *     (the attack resolver stays untouched); a sure-hit Blanketing shares
 *     the damage check only (no accuracy roll exists to share).
 *   - Key abilities (benefits-only entries) resolve as a zero-cost
 *     validation shell — no costs, keywords or flags to resolve.
 *   - caster.power/focus come from the character sheet /
 *     computeLyrianDerivedStats (its potency IS 11 + effective Focus).
 *
 * spell-resolver.ts (5e SRD) stays untouched until Phase 7.4/12.4.
 */

import seedrandom from 'seedrandom';
import { findLyrianKeyword, normalizedLookup } from '../../content/lyrian-catalog.js';
import type { LyrianTrueAbility } from '../../content/lyrian-catalog.schema.js';
import {
    getAbility,
    type LyrianAbilityEntry,
} from './ability-database.js';
import {
    validateAbilityUse,
    type AbilityUseInput,
    type AbilityValidationError,
} from './ability-validator.js';
import {
    resolveLyrianAttack,
    type LyrianAttackDefenderInput,
    type LyrianAttackKeywords,
    type LyrianAttackResolution,
    type LyrianDefenseReaction,
} from '../combat/lyrian-attack-resolver.js';
import { isLyrianDamageType } from '../../schema/damage.js';
import type { LyrianModifier } from '../lyrian/rules-math.js';
import type { LyrianAttackType } from '../lyrian/weapons.js';
import type { LyrianConditionModifiers } from '../combat/lyrian-conditions.js';
import { LYRIAN_CONDITION_IDS } from '../combat/lyrian-conditions.js';
import { describeAbilityKeywords, type LyrianResolvedKeyword } from '../lyrian/keywords.js';
import { DIVINE_CHOICES } from '../../services/lyrian-creation-rules.js';

// ---------------------------------------------------------------------------
// Potency & 2d10 saves (P7.3 item 2)
// ---------------------------------------------------------------------------

/** Effect applied when a save succeeds: negated (default) or halved. */
export type LyrianSaveEffectScaling = 'none' | 'half';

export interface LyrianSaveInput {
    /** The caster's Focus — potency is 11 + Focus (+ potencyBonus). */
    casterFocus: number;
    /** Flat potency bonus (e.g. Dense Mana: "increasing the Potency ... by 2"). */
    potencyBonus?: number;
    /** The saving target's Toughness ("A save is 2d10+Toughness"). */
    targetToughness: number;
    /** Extra save bonus (e.g. Atropos' Defiance: "a bonus to their next save"). */
    saveBonus?: number;
    /** Effect applied on a succeeded save. Default 'none'. */
    effectOnSuccess?: LyrianSaveEffectScaling;
    /** Injectable d10 roller (1-10). */
    rollD10?: () => number;
    /** Injectable raw [0,1) roller (CombatRNG shape) — wrapped to d10 faces.
     *  Takes precedence over `seed`; lets combat callers pass
     *  engine.random() directly so the save rides the seeded stream. */
    random?: () => number;
    /** Deterministic seed (seedrandom) when the roller is not injected. */
    seed?: string;
}

export interface LyrianSaveResult {
    /** 11 + caster Focus + potencyBonus — the save DC. */
    potency: number;
    /** The two d10 faces rolled by the target. */
    dice: [number, number];
    diceTotal: number;
    /** targetToughness + saveBonus. */
    targetBonus: number;
    /** diceTotal + targetBonus. */
    saveTotal: number;
    /** saveTotal − potency (≥ 0 succeeds). */
    margin: number;
    /** "Meets or beats" the potency. */
    succeeded: boolean;
    /** Effect applied: full on failure; on success the declared scaling. */
    effect: 'full' | 'half' | 'none';
}

function createD10Roller(random?: () => number, seed?: string): () => number {
    if (random) {
        return () => Math.floor(random() * 10) + 1;
    }
    if (seed) {
        const rng = seedrandom(seed);
        return () => Math.floor(rng() * 10) + 1;
    }
    return () => Math.floor(Math.random() * 10) + 1;
}

export function resolveLyrianSave(input: LyrianSaveInput): LyrianSaveResult {
    const potency = 11 + input.casterFocus + (input.potencyBonus ?? 0);
    const rollD10 = input.rollD10 ?? createD10Roller(input.random, input.seed);
    const dice: [number, number] = [rollD10(), rollD10()];
    const diceTotal = dice[0] + dice[1];
    const targetBonus = input.targetToughness + (input.saveBonus ?? 0);
    const saveTotal = diceTotal + targetBonus;
    const margin = saveTotal - potency;
    const succeeded = margin >= 0;
    return {
        potency,
        dice,
        diceTotal,
        targetBonus,
        saveTotal,
        margin,
        succeeded,
        effect: succeeded ? (input.effectOnSuccess ?? 'none') : 'full',
    };
}

// ---------------------------------------------------------------------------
// Public input/result types
// ---------------------------------------------------------------------------

/** An Enchantment effect on a channeling weapon, transferred to the spell. */
export interface LyrianChannelingEnchantment {
    /** The channeling weapon's name ("Wand", "Magic Staff"). */
    weapon: string;
    /** The enchantment effect's name. */
    enchantment: string;
    /** Enchantment modifiers transferred to the spell (rules-math). */
    modifiers?: readonly LyrianModifier[];
}

/**
 * Explicit attack spec. Everything is optional — detection from the
 * ability text fills the gaps; declared values win.
 */
export interface LyrianAbilityAttackSpec {
    attackType?: LyrianAttackType;
    damageType?: string;
    isTwoHandedMelee?: boolean;
    accuracyBonus?: number;
    /** Extra damage modifiers (merged with any channeling enchantment). */
    damageModifiers?: readonly LyrianModifier[];
    /** Extra/overriding attack keywords (e.g. an Expose value). */
    keywords?: Partial<LyrianAttackKeywords>;
    /** Attacks in the ability ("You make 3 light attacks"). Default 1. */
    attackCount?: number;
}

/** One affected unit. Defender facts are required when attack-based. */
export interface LyrianAbilityTarget {
    id?: string;
    name?: string;
    /** Attack-resolution facts (evasion/guard/hp/...). P6.9 condition
     *  modifiers ride inside `defender.conditionModifiers` (H3-09). */
    defender?: LyrianAttackDefenderInput;
    /** Save facts (Toughness defaults to 0 when omitted). */
    toughness?: number;
    saveBonus?: number;
}

export interface LyrianAbilityResolverInput extends AbilityUseInput {
    /**
     * Caster stats: power (attack damage) and focus (potency).
     * `conditionModifiers` — P6.9 (H3-09): aggregateConditionModifiers output
     * for the caster, forwarded into the attack resolution.
     */
    caster: { power: number; focus: number; potencyBonus?: number; conditionModifiers?: LyrianConditionModifiers; divineChosen?: string };
    /** Overcharge: declared additional AP spend. */
    overchargeAp?: number;
    /** Overcharge: declared additional Mana spend. */
    overchargeMana?: number;
    /** Explicit attack spec (auto-detected from the ability text otherwise). */
    attack?: LyrianAbilityAttackSpec;
    /** Save resolution parameters (auto-detected from the ability text otherwise). */
    save?: { effectOnSuccess?: LyrianSaveEffectScaling };
    /** Affected targets (one per unit; AoE abilities list every unit). */
    targets?: LyrianAbilityTarget[];
    /** Defender reaction applied to every attack resolution (Salvo shares one). */
    reaction?: LyrianDefenseReaction;
    /** Enchanted channeling weapons held while casting (max 1 benefit applies). */
    channelingEnchantments?: LyrianChannelingEnchantment[];
    /** The currently active Concentration effect, if any (freely replaced). */
    activeConcentration?: string;
    /** Injectable d10 roller for saves. */
    rollD10?: () => number;
    /** Injectable raw [0,1) roller (CombatRNG shape) for saves — used when
     *  rollD10 is not injected; takes precedence over `seed`. */
    random?: () => number;
    /** Injectable d20 roller for accuracy. */
    rollD20?: () => number;
    /** Injectable single-die roller for damage dice. */
    rollDie?: (sides: number) => number;
    /** Deterministic seed (seedrandom) when rollers are not injected. */
    seed?: string;
}

export interface LyrianAbilityResourceDeduction {
    /** Effective costs + Overcharge extra spend. */
    apSpent: number;
    rpSpent: number;
    manaSpent: number;
    apRemaining: number;
    rpRemaining: number;
    manaRemaining: number;
    overcharge: { ap: number; mana: number };
    /** true when the Circuit first-use mana reduction applied to this use. */
    circuitReductionApplied: boolean;
}

/** Updated cooldown/cap state — feed the next use's validator inputs. */
export interface LyrianAbilityCooldownState {
    /** Family keys used this round (upgrade families share ONE cooldown). */
    usedAbilityFamilyKeys: string[];
    /**
     * Half Rapid usage this round: abilityId -> creature ids it was used
     * on. Keyed by ability so two distinct Half Rapid abilities each keep
     * their own per-creature pool ("once on each creature every round").
     */
    usedHalfRapidTargets: Record<string, string[]>;
    /** True once a Secret Art OR Esoteric Art was used this encounter (shared pool). */
    usedSecretArtThisEncounter: boolean;
    /** True once a Miracle was used this encounter. */
    usedMiracleThisEncounter: boolean;
    /** Set once ANY Circuit-keyword ability has taken its first-use reduction. */
    circuitReductionUsed: boolean;
}

export interface LyrianAbilitySaveResolution {
    targetId: string;
    targetName?: string;
    save: LyrianSaveResult;
}

export interface LyrianAbilityAttackResolution {
    targetId: string;
    targetName?: string;
    /** 0-based attack index for multi-attack abilities. */
    attackIndex: number;
    attack: LyrianAttackResolution;
}

export interface LyrianAbilityTargeting {
    attackBased: boolean;
    /** 'blanketing' = ONE accuracy/damage check for all targets; 'scatter' = separate per target. */
    mode: 'blanketing' | 'scatter';
    artillery: boolean;
    salvo: boolean;
    /** Canon keyword rules the caller must honour (cover, salvo reactions). */
    notes: string[];
}

export interface LyrianAbilityExclusivitySlot {
    category: 'stance' | 'song' | 'transformation' | 'domain';
    ability: string;
    /** Active abilities this use replaces in the slot. */
    replaces: string[];
}

export interface LyrianPersistentEffectState {
    /** Upkeep: "You may choose to pay the cost at the beginning of your turn." */
    upkeep?: { ability: string; cost: string };
    /** Concentration: max 1, freely replaces the previous effect (0 AP drop). */
    concentration?: { ability: string; replaces: string | null };
    /** Stance/Song/Transformation/Domain exclusivity slots. */
    exclusivity: LyrianAbilityExclusivitySlot[];
}

export interface LyrianAbilityEffectHints {
    detectedDamageType: string | null;
    divineOverrideApplied: boolean;
    healingFormula: string | null;
    tempHpFormula: string | null;
    mentionedConditions: string[];
    breaksHiding: boolean;
}

export interface LyrianAbilityResolution {
    valid: boolean;
    errors: AbilityValidationError[];
    warnings: string[];
    ability?: LyrianAbilityEntry;
    familyKey?: string;
    /** Present when the use is valid (an invalid use deducts nothing). */
    resources?: LyrianAbilityResourceDeduction;
    cooldown?: LyrianAbilityCooldownState;
    /** 11 + caster Focus + potencyBonus. */
    potency?: number;
    saves?: LyrianAbilitySaveResolution[];
    attacks?: LyrianAbilityAttackResolution[];
    targeting?: LyrianAbilityTargeting;
    /** Present when channeling enchantments were declared. */
    channeling?: { applied: LyrianChannelingEnchantment | null; ignored: LyrianChannelingEnchantment[] };
    persistentEffects?: LyrianPersistentEffectState;
    /** Canonical definitions for every keyword tag on the ability (catalog + supplement). */
    keywordRules?: LyrianResolvedKeyword[];
    /** Structured effect hints parsed from ability text/keywords so LLMs don't miss follow-ups. */
    effectHints?: LyrianAbilityEffectHints;
    /** Step-by-step human-readable resolution. */
    breakdown: string[];
}

// ---------------------------------------------------------------------------
// Detection helpers (best-effort text heuristics — see module header)
// ---------------------------------------------------------------------------

function hasKeyword(ability: LyrianTrueAbility, keyword: string): boolean {
    const norm = normalizedLookup(keyword);
    return ability.keywords.some((k) => normalizedLookup(k) === norm);
}

/** "You make/making/hurl/launch/throw ... a Light/Heavy/Precise attack". */
// NOTE: no /g flag — exec() on a shared /g regex carries stale lastIndex.
const ATTACK_PHRASE_RE =
    /\b(?:make|makes|making|made|fire|fires|firing|hurl|hurls|hurling|launch|launches|launching|throw|throws|throwing)\b[^.]{0,60}?\b(light|heavy|precise)\b[^.]{0,20}?\battacks?\b/i;
/** "You make 3 light attacks" — the leading count of a multi-attack ability. */
const MULTI_ATTACK_RE = /\b(\d+)\s+(?:light|heavy|precise)\b[^.]{0,20}?\battacks?\b/i;
/** A bare attack-size word (keyword-gated detection fallback). */
const ATTACK_SIZE_RE = /\b(precise|heavy|light)\b/i;
const DAMAGE_PHRASE_RE =
    /\b(physical|slashing|piercing|bludgeoning|poison|arcane|fire|water|earth|acid|wind|lightning|frost|ice|holy|dark|necrotic|astra|true)\s+(?:damage|dmg)\b/gi;
const DAMAGE_TYPE_RE =
    /\b(physical|slashing|piercing|bludgeoning|poison|arcane|fire|water|earth|acid|wind|lightning|frost|ice|holy|dark|necrotic|astra|true)\b/gi;
const HEALING_HINT_RE = /\b(?:heals?|restores?|recovers?|regains?)\s+(?:for\s+)?((?:\d+d\d+(?:\s*\+\s*(?:\d+|your\s+power|power|focus))?)|\d+)\s*(?:hp|hit\s*points?)?/i;
const TEMP_HP_HINT_RE = /\b(?:gains?|grants?|receives?)\s+((?:\d+d\d+(?:\s*\+\s*\d+)?)|\d+)\s*(?:temp(?:orary)?\s*(?:hp|hit\s*points?))/i;
const STEALTH_KEEP_KEYWORDS = new Set(['stealth', 'hiding', 'presence-concealment']);

function normalizeDetectedDamageType(raw: string): string {
    const clean = raw.trim().toLowerCase();
    return clean === 'ice' ? 'frost' : clean;
}

/** Resolve a Divine's Chosen deity name to its canonical Lyrian damage type. */
export function resolveDivineDamageType(divineName: string | undefined): string | undefined {
    if (!divineName?.trim()) return undefined;
    const match = DIVINE_CHOICES.find((d) => d.name.toLowerCase() === divineName.trim().toLowerCase());
    return match ? match.damageType.toLowerCase() : undefined;
}

/**
 * Extract the canonical damage type from an ability description (preferring
 * explicit `"X damage"` phrases before falling back to the first bare damage
 * keyword word). Optionally applies `Divine's Chosen` override when the
 * ability carries the `divine` keyword.
 */
export function extractAbilityDamageType(
    abilityOrDescription: LyrianTrueAbility | string,
    opts?: { divineChosen?: string },
): { damageType: string | undefined; divineOverrideApplied: boolean } {
    const isObj = typeof abilityOrDescription !== 'string';
    const description = isObj ? (abilityOrDescription.description ?? '') : abilityOrDescription;
    if (isObj && opts?.divineChosen && hasKeyword(abilityOrDescription, 'divine')) {
        const divineType = resolveDivineDamageType(opts.divineChosen);
        if (divineType && isLyrianDamageType(divineType)) {
            return { damageType: divineType, divineOverrideApplied: true };
        }
    }
    return { damageType: detectDamageType(description), divineOverrideApplied: false };
}

/** Extract lightweight structured healing / temp-HP / condition hints from a True Ability. */
export function extractAbilityEffectHints(
    ability: LyrianTrueAbility | undefined,
    opts?: { divineChosen?: string },
): LyrianAbilityEffectHints {
    if (!ability) {
        return {
            detectedDamageType: null,
            divineOverrideApplied: false,
            healingFormula: null,
            tempHpFormula: null,
            mentionedConditions: [],
            breaksHiding: true,
        };
    }
    const desc = ability.description ?? '';
    const { damageType, divineOverrideApplied } = extractAbilityDamageType(ability, opts);
    const healMatch = HEALING_HINT_RE.exec(desc);
    const tempMatch = TEMP_HP_HINT_RE.exec(desc);
    const kwSet = new Set((ability.keywords ?? []).map((k) => normalizedLookup(k)));
    const mentionedConditions: string[] = [];
    for (const condId of LYRIAN_CONDITION_IDS) {
        const normCond = normalizedLookup(condId);
        const re = new RegExp(`\\b${condId.replace(/-/g, '[\\s-]')}\\b`, 'i');
        if (kwSet.has(normCond) || re.test(desc)) {
            mentionedConditions.push(condId);
        }
    }
    const breaksHiding = !(ability.keywords ?? []).some((k) => STEALTH_KEEP_KEYWORDS.has(normalizedLookup(k)));
    return {
        detectedDamageType: damageType ?? null,
        divineOverrideApplied,
        healingFormula: healMatch ? healMatch[1]!.trim() : null,
        tempHpFormula: tempMatch ? tempMatch[1]!.trim() : null,
        mentionedConditions,
        breaksHiding,
    };
}

/** Explicit "X damage" phrase first; fallback to earliest bare damage-type word. */
function detectDamageType(description: string): string | undefined {
    let bestPhrase: { index: number; type: string } | undefined;
    for (const match of description.matchAll(DAMAGE_PHRASE_RE)) {
        const index = match.index ?? 0;
        if (bestPhrase === undefined || index < bestPhrase.index) {
            bestPhrase = { index, type: normalizeDetectedDamageType(match[1]!) };
        }
    }
    if (bestPhrase !== undefined && isLyrianDamageType(bestPhrase.type)) {
        return bestPhrase.type;
    }

    let best: { index: number; type: string } | undefined;
    for (const match of description.matchAll(DAMAGE_TYPE_RE)) {
        const index = match.index ?? 0;
        if (best === undefined || index < best.index) {
            best = { index, type: normalizeDetectedDamageType(match[1]!) };
        }
    }
    return best !== undefined && isLyrianDamageType(best.type) ? best.type : undefined;
}

const SAVE_MENTION_RE = /\bsaves?\b/i;
const UPKEEP_COST_RE = /upkeep:?\s*([^.|\n]{0,100})/i;

function detectAttackPhrase(description: string): LyrianAttackType | undefined {
    const match = ATTACK_PHRASE_RE.exec(description);
    return match ? (match[1]!.toLowerCase() as LyrianAttackType) : undefined;
}

function detectAttackCount(description: string): number | undefined {
    const match = MULTI_ATTACK_RE.exec(description);
    if (!match) return undefined;
    const count = Number.parseInt(match[1]!, 10);
    return count >= 1 ? count : undefined;
}

function detectStandaloneAttackType(description: string): LyrianAttackType | undefined {
    const match = ATTACK_SIZE_RE.exec(description);
    return match ? (match[0].toLowerCase() as LyrianAttackType) : undefined;
}

const ATTACK_KEYWORD_FLAGS: ReadonlyArray<readonly [string, keyof LyrianAttackKeywords]> = [
    ['sure-hit', 'sureHit'],
    ['lock-on', 'lockOn'],
    ['lockstep', 'lockstep'],
    ['full-pierce', 'fullPierce'],
    ['half-pierce', 'halfPierce'],
    ['pinpoint', 'pinpoint'],
    ['block-crush', 'blockCrush'],
    ['crushing', 'crushing'],
    ['shieldbreaker', 'shieldbreaker'],
];

function detectAttackKeywords(ability: LyrianTrueAbility | undefined): LyrianAttackKeywords | undefined {
    if (ability === undefined) return undefined;
    const keywords: LyrianAttackKeywords = {};
    let any = false;
    for (const [keyword, flag] of ATTACK_KEYWORD_FLAGS) {
        if (hasKeyword(ability, keyword)) {
            (keywords as unknown as Record<string, boolean>)[flag] = true;
            any = true;
        }
    }
    if (hasKeyword(ability, 'expose')) {
        // "The target's crit threshold is reduced by the expose value (base 1 ...)"
        keywords.expose = 1;
        any = true;
    }
    return any ? keywords : undefined;
}

/**
 * Attack-intent detection from the ability's own text/keywords — the
 * resolver's text-side `attackBased` rule, minus the explicit-input override.
 * The combat executor gates the attack spec and picks the default target
 * faction (attacks hit enemies; buffs hit allies) on this, without resolving
 * twice. Key abilities (benefits-only) and unknown entries read as
 * non-attacks.
 */
export function detectAttackIntent(entry: LyrianAbilityEntry | undefined): boolean {
    if (entry === undefined || entry.kind !== 'true') return false;
    const description = entry.ability.description ?? '';
    return detectAttackPhrase(description) !== undefined
        || (detectAttackKeywords(entry.ability) !== undefined
            && detectStandaloneAttackType(description) !== undefined);
}

type ExclusiveCategory = 'stance' | 'song' | 'transformation' | 'domain';

function exclusiveCategoriesOf(ability: LyrianTrueAbility): ExclusiveCategory[] {
    const categories: ExclusiveCategory[] = [];
    if (ability.flags.isStance || hasKeyword(ability, 'stance')) categories.push('stance');
    if (ability.flags.isSong || hasKeyword(ability, 'song')) categories.push('song');
    if (ability.flags.isTransformation || hasKeyword(ability, 'transformation')) categories.push('transformation');
    if (hasKeyword(ability, 'domain')) categories.push('domain');
    return categories;
}

function sameAbility(a: LyrianAbilityEntry, b: LyrianAbilityEntry): boolean {
    if (a.kind !== b.kind) return false;
    const indexA = a.ability.indexId;
    const indexB = b.ability.indexId;
    if (indexA && indexB && normalizedLookup(indexA) === normalizedLookup(indexB)) return true;
    return normalizedLookup(a.ability.slug) === normalizedLookup(b.ability.slug);
}

/** Raw (pre-Circuit) mana cost for reduction detection; null = no fixed cost. */
function rawManaCost(ability: LyrianTrueAbility): number | null {
    const cost = ability.manaCost;
    if (cost === null) return null;
    if (typeof cost === 'number') return cost === -1 ? null : cost;
    const amounts = (cost.match(/\d+/g) ?? []).map((token) => Number.parseInt(token, 10));
    return amounts.length > 0 ? Math.min(...amounts) : null;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export function resolveLyrianAbility(input: LyrianAbilityResolverInput): LyrianAbilityResolution {
    const breakdown: string[] = [];

    // --- 1. Validation (P7.2) -------------------------------------------------
    const validation = validateAbilityUse(input);
    const errors: AbilityValidationError[] = [...validation.errors];
    const warnings: string[] = [...validation.warnings];
    const entry = validation.ability;

    if (entry === undefined) {
        breakdown.push('Ability lookup failed — nothing resolved.');
        return { valid: false, errors, warnings, breakdown };
    }

    const abilityName = entry.ability.name;
    const trueAbility = entry.kind === 'true' ? entry.ability : undefined;
    const description = trueAbility?.description ?? '';
    breakdown.push(
        `Ability: ${abilityName}` +
            (validation.familyKey !== undefined ? ` (upgrade family '${validation.familyKey}')` : '') +
            (entry.kind === 'key' ? ' [key ability — benefits only]' : ''),
    );

    // --- Detection -------------------------------------------------------------
    const overchargeAp = Math.max(0, input.overchargeAp ?? 0);
    const overchargeMana = Math.max(0, input.overchargeMana ?? 0);
    const phraseAttackType = detectAttackPhrase(description);
    const standaloneAttackType = detectStandaloneAttackType(description);
    const mappedAttackKeywords = detectAttackKeywords(trueAbility);
    const attackBased = input.attack !== undefined || detectAttackIntent(entry);
    const saveBased = input.save !== undefined || SAVE_MENTION_RE.test(description);
    const blanketing = trueAbility !== undefined && hasKeyword(trueAbility, 'blanketing');
    const mode: 'blanketing' | 'scatter' = blanketing ? 'blanketing' : 'scatter';

    // --- Overcharge validation (keyword-gated, pool-checked) --------------------
    const baseAp = validation.effectiveCosts.ap ?? 0;
    const baseMana = validation.effectiveCosts.mana ?? 0;
    if (overchargeAp > 0 || overchargeMana > 0) {
        if (trueAbility === undefined || !hasKeyword(trueAbility, 'overcharge')) {
            errors.push({
                code: 'OVERCHARGE_WITHOUT_KEYWORD',
                message: `${abilityName}: Overcharge declared (${overchargeAp} AP, ${overchargeMana} Mana) but the ability has no Overcharge keyword — "You may spend additional AP and/or Mana to increase the power of the ability."`,
            });
        }
        const apNeeded = baseAp + overchargeAp;
        const manaNeeded = baseMana + overchargeMana;
        if ((input.ap ?? 0) < apNeeded) {
            errors.push({
                code: 'OVERCHARGE_UNAFFORDABLE',
                message: `${abilityName}: base + Overcharge AP spend is ${apNeeded} (pool ${input.ap ?? 0}).`,
            });
        }
        if ((input.mana ?? 0) < manaNeeded) {
            errors.push({
                code: 'OVERCHARGE_UNAFFORDABLE',
                message: `${abilityName}: base + Overcharge mana spend is ${manaNeeded} (pool ${input.mana ?? 0}).`,
            });
        }
    }

    // --- Attack spec validation ---------------------------------------------------
    const spec = input.attack ?? {};
    let attackType: LyrianAttackType;
    if (spec.attackType !== undefined) {
        attackType = spec.attackType;
    } else if (phraseAttackType !== undefined) {
        attackType = phraseAttackType;
    } else if (standaloneAttackType !== undefined) {
        attackType = standaloneAttackType;
    } else {
        attackType = 'light';
        if (attackBased) {
            warnings.push(`${abilityName}: no attack type detected in the ability text — defaulting to Light. Declare attack.attackType if wrong.`);
        }
    }
    let damageType: string;
    const { damageType: detectedDamageType, divineOverrideApplied } = trueAbility
        ? extractAbilityDamageType(trueAbility, { divineChosen: input.caster.divineChosen })
        : { damageType: detectDamageType(description), divineOverrideApplied: false };
    if (spec.damageType !== undefined) {
        damageType = spec.damageType;
        if (!isLyrianDamageType(damageType)) {
            errors.push({
                code: 'INVALID_DAMAGE_TYPE',
                message: `${abilityName}: "${damageType}" is not a Lyrian damage type (P2.1 damage schema).`,
            });
        }
    } else {
        damageType = detectedDamageType ?? 'physical';
        if (divineOverrideApplied) {
            breakdown.push(`Divine's Chosen (${input.caster.divineChosen}): Divine keyword damage type set to ${damageType}.`);
        } else if (attackBased && detectedDamageType === undefined) {
            warnings.push(`${abilityName}: no damage type detected in the ability text — defaulting to physical. Declare attack.damageType if wrong.`);
        }
    }
    const attackCount = Math.max(1, spec.attackCount ?? detectAttackCount(description) ?? 1);

    if (attackBased) {
        for (const [index, target] of (input.targets ?? []).entries()) {
            if (target.defender === undefined) {
                errors.push({
                    code: 'ATTACK_TARGET_MISSING_DEFENDER',
                    message: `${abilityName}: attack-based target "${target.id ?? target.name ?? `target-${index}`}" has no defender facts (evasion/guard/hp).`,
                });
            }
        }
    }

    breakdown.push(
        `Validation: ${errors.length === 0 ? 'passed' : 'failed'} — ${errors.length} error(s), ${warnings.length} warning(s)` +
            (attackBased ? `; attack-based (${attackType}, ${damageType}${attackCount > 1 ? `, ${attackCount} attacks` : ''})` : '') +
            (saveBased ? '; save-based' : ''),
    );

    if (errors.length > 0) {
        breakdown.push('Use rejected — no resources deducted, no state recorded.');
        return { valid: false, errors, warnings, ability: entry, familyKey: validation.familyKey, breakdown };
    }

    // --- 2. Resource deduction ----------------------------------------------------
    const rpSpent = validation.effectiveCosts.rp ?? 0;
    const apSpent = baseAp + overchargeAp;
    const manaSpent = baseMana + overchargeMana;

    // Circuit: the validator applied the first-use reduction (effective < raw) —
    // record it so the NEXT Circuit use pays full price.
    const rawMana = trueAbility !== undefined ? rawManaCost(trueAbility) : null;
    const circuitReductionApplied =
        trueAbility !== undefined
        && hasKeyword(trueAbility, 'circuit')
        && !input.circuitReductionUsed
        && rawMana !== null && rawMana > 0
        && baseMana < rawMana;
    if (circuitReductionApplied) {
        breakdown.push(`Circuit: first-use mana reduction applied (${rawMana} → ${baseMana}).`);
    }
    if (overchargeAp > 0 || overchargeMana > 0) {
        breakdown.push(`Overcharge: extra spend declared — ${overchargeAp} AP, ${overchargeMana} Mana.`);
    }

    const resources: LyrianAbilityResourceDeduction = {
        apSpent,
        rpSpent,
        manaSpent,
        apRemaining: (input.ap ?? 0) - apSpent,
        rpRemaining: (input.rp ?? 0) - rpSpent,
        manaRemaining: (input.mana ?? 0) - manaSpent,
        overcharge: { ap: overchargeAp, mana: overchargeMana },
        circuitReductionApplied,
    };
    breakdown.push(
        `Deduction: AP ${apSpent}, RP ${rpSpent}, Mana ${manaSpent} — ` +
            `remaining AP ${resources.apRemaining}, RP ${resources.rpRemaining}, Mana ${resources.manaRemaining}`,
    );

    // --- Cooldown & cap tracking ---------------------------------------------------
    const usedAbilityFamilyKeys = [...(input.usedAbilityFamilyKeysThisRound ?? [])];
    // The Half Rapid record is keyed by ability id and carries every
    // ability's pool — copy it whole, update this ability's entry only.
    const usedHalfRapidTargets: Record<string, string[]> = {
        ...(input.halfRapidUsedTargetsThisRound ?? {})
    };
    if (validation.familyKey !== undefined) {
        if (trueAbility?.flags.isRapid === true) {
            // "This ability can be used more than once per turn." — bypasses.
        } else if (trueAbility?.flags.isHalfRapid === true) {
            // "may be used once on each creature every round" — per ability:
            // two distinct Half Rapid abilities each keep their own pool.
            const targetId = input.targetId;
            if (targetId !== undefined) {
                const key = entry.ability.slug;
                const used = usedHalfRapidTargets[key] ?? [];
                if (!used.includes(targetId)) {
                    usedHalfRapidTargets[key] = [...used, targetId];
                }
            }
        } else if (!usedAbilityFamilyKeys.includes(validation.familyKey)) {
            usedAbilityFamilyKeys.push(validation.familyKey);
        }
    }
    const isArt = trueAbility !== undefined
        && (trueAbility.flags.isSecretArt || trueAbility.flags.isEsotericArt
            || hasKeyword(trueAbility, 'secret-art') || hasKeyword(trueAbility, 'esoteric-art'));
    const isMiracle = trueAbility !== undefined
        && (trueAbility.flags.isMiracle || hasKeyword(trueAbility, 'miracle'));
    const cooldown: LyrianAbilityCooldownState = {
        usedAbilityFamilyKeys,
        usedHalfRapidTargets,
        usedSecretArtThisEncounter: (input.usedSecretArtThisEncounter ?? false) || isArt,
        usedMiracleThisEncounter: (input.usedMiracleThisEncounter ?? false) || isMiracle,
        circuitReductionUsed: circuitReductionApplied || (input.circuitReductionUsed ?? false),
    };

    // --- Potency -------------------------------------------------------------------
    const potency = 11 + input.caster.focus + (input.caster.potencyBonus ?? 0);
    breakdown.push(`Potency: 11 + Focus ${input.caster.focus}${input.caster.potencyBonus ? ` + bonus ${input.caster.potencyBonus}` : ''} = ${potency}`);

    // --- 3a. Saves -------------------------------------------------------------------
    const saves: LyrianAbilitySaveResolution[] = [];
    if (saveBased) {
        let capturedDice: [number, number] | null = null;
        for (const [index, target] of (input.targets ?? []).entries()) {
            const targetId = target.id ?? target.name ?? `target-${index}`;
            const captured = capturedDice;
            let replayIndex = 0;
            // Blanketing: ONE save roll applies against all targets.
            const roller = mode === 'blanketing' && captured !== null
                ? () => (replayIndex++ === 0 ? captured![0] : captured![1])
                : input.rollD10;
            const save = resolveLyrianSave({
                casterFocus: input.caster.focus,
                potencyBonus: input.caster.potencyBonus,
                targetToughness: target.toughness ?? 0,
                saveBonus: target.saveBonus,
                effectOnSuccess: input.save?.effectOnSuccess,
                rollD10: roller,
                random: input.random,
                seed: input.seed,
            });
            if (mode === 'blanketing' && capturedDice === null) capturedDice = save.dice;
            saves.push({ targetId, targetName: target.name, save });
            breakdown.push(
                `Save (${targetId}): potency ${potency} vs 2d10(${save.dice.join('+')})=${save.diceTotal} ` +
                    `+ Toughness/save ${save.targetBonus} = ${save.saveTotal} — margin ${save.margin} — ` +
                    `${save.succeeded ? 'SUCCESS' : 'FAILURE'} (effect: ${save.effect})`,
            );
        }
        if ((input.targets ?? []).length === 0) {
            breakdown.push('Save-based ability but no targets provided.');
        }
    }

    // --- 3b. Attack resolution (P6.5) -------------------------------------------------
    const attacks: LyrianAbilityAttackResolution[] = [];
    if (attackBased) {
        const attackKeywords: LyrianAttackKeywords = { ...mappedAttackKeywords };
        if (spec.keywords !== undefined) Object.assign(attackKeywords, spec.keywords);
        const damageModifiers: LyrianModifier[] = [
            ...(spec.damageModifiers ?? []),
            ...(input.channelingEnchantments?.[0]?.modifiers ?? []),
        ];
        for (let attackIndex = 0; attackIndex < attackCount; attackIndex += 1) {
            // Blanketing: the first target's accuracy roll + damage dice are
            // captured and replayed against every other target.
            let captured: { roll: number | null; dice: number[] } | null = null;
            for (const [index, target] of (input.targets ?? []).entries()) {
                const targetId = target.id ?? target.name ?? `target-${index}`;
                const replayed = captured;
                const replay = mode === 'blanketing' && replayed !== null;
                let dieCursor = 0;
                const resolution = resolveLyrianAttack({
                    attacker: {
                        power: input.caster.power,
                        focus: input.caster.focus,
                        attackType,
                        isTwoHandedMelee: spec.isTwoHandedMelee,
                        accuracyBonus: spec.accuracyBonus,
                        damageType,
                        damageModifiers,
                        keywords: attackKeywords,
                        // P6.9 (H3-09): the executor aggregates the caster's
                        // active conditions; defender-side conditions ride
                        // inside target.defender.conditionModifiers.
                        conditionModifiers: input.caster.conditionModifiers,
                    },
                    defender: target.defender!,
                    reaction: input.reaction,
                    rollD20: replay ? () => replayed!.roll ?? 1 : input.rollD20,
                    rollDie: replay
                        ? (sides) => {
                            const dice = replayed!.dice;
                            return dice.length > 0 ? dice[dieCursor++ % dice.length]! : sides;
                        }
                        : input.rollDie,
                    seed: replay ? undefined : input.seed,
                    random: replay ? undefined : input.random,
                });
                if (mode === 'blanketing') {
                    captured = { roll: resolution.accuracy.roll, dice: resolution.diceRolls };
                }
                attacks.push({ targetId, targetName: target.name, attackIndex, attack: resolution });
                breakdown.push(
                    `Attack ${attackIndex} (${targetId}): ${resolution.accuracy.rolled ? `d20(${resolution.accuracy.roll}) + Focus ${resolution.accuracy.focusBonus} = ${resolution.accuracy.total} vs Evasion ${resolution.accuracy.targetEvasion} — ${resolution.accuracy.hit ? 'HIT' : 'MISS'}` : 'sure hit — no accuracy roll'}; ` +
                        `${resolution.damageFormula} → rolled ${resolution.rolledDamage}, after guard ${resolution.guard.after}, HP lost ${resolution.hpLost}${resolution.critical ? ' (CRITICAL)' : ''}`,
                );
            }
        }
        if ((input.targets ?? []).length === 0) {
            breakdown.push('Attack-based ability but no targets provided.');
        }
    }

    // --- Targeting report ---------------------------------------------------------------
    const targetingNotes: string[] = [];
    const keywordText = (slug: string, fallback: string): string =>
        `${slug}: ${findLyrianKeyword(slug)?.description ?? fallback}`;
    if (mode === 'blanketing') {
        targetingNotes.push(keywordText('blanketing', 'Roll one accuracy and damage check that applies against all targets.'));
    } else if (trueAbility !== undefined && hasKeyword(trueAbility, 'scatter')) {
        targetingNotes.push(keywordText('scatter', 'Roll a separate accuracy and damage check against each target.'));
    }
    const artillery = trueAbility !== undefined && hasKeyword(trueAbility, 'artillery');
    if (artillery) {
        targetingNotes.push(keywordText('artillery', 'Cover is calculated from above the target rather than from your position to the target.'));
    }
    const salvo = trueAbility !== undefined && hasKeyword(trueAbility, 'salvo');
    if (salvo) {
        targetingNotes.push(keywordText('salvo', 'All attacks in a Salvo attack are rolled at the same time; one Dodge/Block reaction applies against the others at no additional cost.'));
    }
    const targeting: LyrianAbilityTargeting = { attackBased, mode, artillery, salvo, notes: targetingNotes };

    // --- 4. Channeling (max ONE enchanted channeling weapon benefit) ----------------------
    const enchantments = input.channelingEnchantments ?? [];
    let channeling: LyrianAbilityResolution['channeling'];
    if (enchantments.length > 0) {
        channeling = { applied: enchantments[0] ?? null, ignored: enchantments.slice(1) };
        breakdown.push(
            `Channeling: "${channeling.applied?.enchantment}" on ${channeling.applied?.weapon} applies to the spell ` +
                `(max 1 — "You can only gain this benefit once, even if holding two enchanted channeling weapons")` +
                (channeling.ignored.length > 0 ? `; ${channeling.ignored.length} further weapon benefit(s) ignored.` : '.'),
        );
    }

    // --- 5. Persistent effect state ----------------------------------------------------------
    const persistentEffects: LyrianPersistentEffectState = { exclusivity: [] };
    if (trueAbility !== undefined) {
        if (trueAbility.flags.hasUpkeep || hasKeyword(trueAbility, 'upkeep')) {
            const costMatch = UPKEEP_COST_RE.exec(trueAbility.description);
            const cost = costMatch ? costMatch[1]!.trim() : '';
            persistentEffects.upkeep = { ability: abilityName, cost };
            if (cost === '') {
                warnings.push(`${abilityName}: Upkeep keyword present but no upkeep cost text found in the description.`);
            }
            breakdown.push(`Upkeep: ${abilityName} — ${cost === '' ? '(no cost text found)' : cost}`);
        }
        if (hasKeyword(trueAbility, 'concentration')) {
            persistentEffects.concentration = {
                ability: abilityName,
                replaces: input.activeConcentration ?? null,
            };
            breakdown.push(
                `Concentration: ${abilityName} takes the single Concentration slot` +
                    (persistentEffects.concentration.replaces !== null
                        ? ` (replacing ${persistentEffects.concentration.replaces} — dropped for 0 AP).`
                        : '.'),
            );
        }
        for (const category of exclusiveCategoriesOf(trueAbility)) {
            const replaces: string[] = [];
            for (const activeQuery of input.activeExclusiveAbilities ?? []) {
                const active = getAbility(activeQuery);
                if (active === undefined || active.kind !== 'true' || sameAbility(active, entry)) continue;
                const shares = exclusiveCategoriesOf(active.ability).includes(category);
                if (shares && !replaces.includes(active.ability.name)) replaces.push(active.ability.name);
            }
            persistentEffects.exclusivity.push({ category, ability: abilityName, replaces });
            breakdown.push(
                `Exclusivity: ${abilityName} takes the ${category} slot` +
                    (replaces.length > 0 ? ` (replacing ${replaces.join(', ')}).` : '.'),
            );
        }
    }

    const keywordRules = trueAbility ? describeAbilityKeywords(trueAbility.keywords) : [];
    const effectHints = extractAbilityEffectHints(trueAbility, { divineChosen: input.caster.divineChosen });

    const result: LyrianAbilityResolution = {
        valid: true,
        errors,
        warnings,
        ability: entry,
        familyKey: validation.familyKey,
        resources,
        cooldown,
        potency,
        targeting,
        persistentEffects,
        keywordRules,
        effectHints,
        breakdown,
    };
    if (saveBased) result.saves = saves;
    if (attackBased) result.attacks = attacks;
    if (channeling !== undefined) result.channeling = channeling;
    return result;
}