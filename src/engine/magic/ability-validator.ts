/**
 * Ability Validator — Lyrian Chronicles v0.13.3 (P7.2).
 *
 * "LLM describes, engine validates": given an ability query plus the
 * caller's character/combat state, validateAbilityUse answers every
 * question the rulebook asks before an ability may be used, and reports
 * what the use actually costs. Errors ACCUMULATE (the LLM gets all
 * violations of one proposal at once), and warnings carry the soft canon
 * (Circuit reduction applied, prone penalty, choice costs, exclusivity
 * replacements, GM override).
 *
 * Pipeline:
 *  1. Ownership & lookup — getAbility (customs > true > key; name/slug/id/
 *     indexId, case- and dash-insensitive). The character must own the
 *     ability (knownAbilityIds — indexIds, slugs or names all resolve);
 *     omitting the field skips the check, gmOverride skips it loudly.
 *  2. Resource costs — AP/RP/Mana sufficiency. Corpus cost shapes:
 *     numeric, null (free), choice strings like '1 or 2' (Counterspell —
 *     validated at the cheapest affordable option; the caller picks the
 *     option matching the trigger), and the '-1' 'X' variable marker
 *     (Glacial Wall mana, Cavalry Charge AP — the caller declares
 *     apToSpend/rpToSpend/manaToSpend). Circuit: "The first time each
 *     combat you use an ability with this keyword, the mana cost is
 *     reduced by 1" (circuitReductionUsed tracks the combat-first use).
 *     Prone: "All attacks without the Prone keyword cost +1 AP and RP
 *     while prone" — applied to numeric costs BEFORE the affordability
 *     check. otherCosts text is surfaced, not gated.
 *  3. Once per round — "Every ability ... can only be used once per
 *     round ... Upgraded abilities count as the same ability" (rulebook,
 *     Once per round limitation; "casting Fireball 2 expends the usage
 *     of Fireball"). getAbilityFamilyKey makes Fireball and Fireball II
 *     share one cooldown. Rapid bypasses the limitation entirely
 *     ("can be used more than once per turn"); Half Rapid replaces it
 *     with once-per-distinct-target-per-round ("may be used once on
 *     each creature every round" — the caller tracks the
 *     halfRapidUsedTargetsThisRound record keyed by ability id, so two
 *     distinct Half Rapid abilities each keep their own per-creature
 *     pool).
 *  4. Per-encounter caps — Secret Art and Esoteric Art share ONE use per
 *     encounter ("1 ability with this keyword or with the Secret Art
 *     keyword per encounter"); Miracle gets one per encounter.
 *  5. Action timing & state — Opener (first action of the turn; upkeep
 *     doesn't count), Active (cannot be Prepared), Isolated (catalog
 *     proximity rule: no allies within 10ft AND >=2 enemies or 1
 *     boss-type within 10ft — a hard gate when the ability's own
 *     requirement says 'must be Isolated' (2nd Sorrow), a warning when
 *     the keyword only conditions an effect (3rd Sorrow)), Ninjutsu
 *     (two free hands), Unarmed Strike (unarmed attack), Summon (2
 *     active summons max), Line of Sight ("every ability that targets an
 *     ally or enemy requires ... line of sight unless it says
 *     otherwise" — negated LoS text in the ability exempts).
 *  6. Exclusivity — Stance/Song/Transformation/Domain: "Only 1 ... can
 *     be active at the same time" — the new ability does NOT get
 *     rejected; the replaced active abilities are reported on
 *     replacesExclusive (with the canon keyword text as the warning).
 *
 * Keyword texts are the committed catalog's (config/lyrian-v0.13.3-runtime.
 * json via findLyrianKeyword); rulebook sources: Once per round
 * limitation, Prepare, Line of Sight, Secret Arts, and the keyword sheet.
 *
 * spell-validator.ts (5e SRD) stays untouched until Phase 7.4/12.4.
 */

import { findLyrianKeyword, normalizedLookup } from '../../content/lyrian-catalog.js';
import type {
    LyrianAbilityCost,
    LyrianTrueAbility,
} from '../../content/lyrian-catalog.schema.js';
import {
    getAbility,
    getAbilityFamilyKey,
    type LyrianAbilityEntry,
} from './ability-database.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AbilityValidationError {
    code: string;
    message: string;
}

export interface AbilityEffectiveCosts {
    /** Effective AP cost (Prone penalty applied); null = no AP cost. */
    ap: number | null;
    /** Effective RP cost (Prone penalty applied); null = no RP cost. */
    rp: number | null;
    /** Effective mana cost (Circuit first-use reduction applied); null = none. */
    mana: number | null;
    /** The ability's raw otherCosts text, surfaced for the caller. */
    otherCosts: string;
}

export interface AbilityUseInput {
    /** Ability to use — name, slug, id, or indexId UUID (getAbility resolution). */
    ability: string;
    /**
     * Ability queries (indexId preferred; slug/name/id also resolve) the
     * character owns. Omitted = ownership is not tracked (check skipped).
     */
    knownAbilityIds?: string[];
    /** GM override: skip the ownership check (reported as a warning). */
    gmOverride?: boolean;

    // -- Resources (current pools) ------------------------------------------
    ap?: number;
    rp?: number;
    mana?: number;
    /** Declared spend for an 'X' variable cost marker (-1) on AP/RP/Mana. */
    apToSpend?: number;
    rpToSpend?: number;
    manaToSpend?: number;
    /** True once ANY Circuit-keyword ability has taken its first-use mana reduction this combat. */
    circuitReductionUsed?: boolean;

    // -- Once per round -------------------------------------------------------
    /**
     * Family keys already used this round (result.familyKey values; plain
     * ability names also work — both normalize to the family key).
     */
    usedAbilityFamilyKeysThisRound?: string[];
    /** Current target id (Half Rapid: once per distinct creature per round). */
    targetId?: string;
    /**
     * The Half Rapid record for this round: abilityId -> creature ids it
     * was already used on. Gated per ability (record[abilityId]) — two
     * distinct Half Rapid abilities each keep their own per-creature pool.
     */
    halfRapidUsedTargetsThisRound?: Record<string, string[]>;

    // -- Per encounter --------------------------------------------------------
    /** True once a Secret Art OR Esoteric Art was used this encounter (shared pool). */
    usedSecretArtThisEncounter?: boolean;
    /** True once a Miracle was used this encounter. */
    usedMiracleThisEncounter?: boolean;

    // -- Action timing & state -------------------------------------------------
    actionsTakenThisTurn?: number;
    /** The use is via the Prepare action. */
    isPreparing?: boolean;
    isProne?: boolean;
    /** Hands currently free (Ninjutsu: two free hands; small/thrown/dagger weapons still count as free — caller-side). */
    freeHands?: number;
    isUnarmedAttack?: boolean;
    /** Isolated proximity facts (catalog rule: no allies within 10ft AND >=2 enemies or >=1 boss-type within 10ft). */
    alliesWithin10ft?: number;
    enemiesWithin10ft?: number;
    bossEnemiesWithin10ft?: number;
    hasLineOfSight?: boolean;
    activeSummonCount?: number;
    /** Names/slugs/ids of exclusive-category abilities currently active (Stance/Song/Transformation/Domain). */
    activeExclusiveAbilities?: string[];
}

export interface AbilityUseResult {
    valid: boolean;
    errors: AbilityValidationError[];
    warnings: string[];
    effectiveCosts: AbilityEffectiveCosts;
    /** Active exclusive-category abilities (Stance/Song/Transformation/Domain) this use would replace. */
    replacesExclusive?: string[];
    /** The resolved entry (undefined when the lookup failed). */
    ability?: LyrianAbilityEntry;
    /** Upgrade-family key — record it after a successful use to enforce the shared once-per-round cooldown. */
    familyKey?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Keyword tokens are slug forms ('secret-art'); display names normalize identically. */
function hasKeyword(ability: LyrianTrueAbility, keyword: string): boolean {
    const norm = normalizedLookup(keyword);
    return ability.keywords.some((k) => normalizedLookup(k) === norm);
}

/** Key abilities carry no flags/keywords/costs — they only need ownership. */
function trueAbilityOf(entry: LyrianAbilityEntry): LyrianTrueAbility | undefined {
    return entry.kind === 'true' ? entry.ability : undefined;
}

function sameAbility(a: LyrianAbilityEntry, b: LyrianAbilityEntry): boolean {
    if (a.kind !== b.kind) return false;
    const indexA = a.ability.indexId;
    const indexB = b.ability.indexId;
    if (indexA && indexB && normalizedLookup(indexA) === normalizedLookup(indexB)) return true;
    return normalizedLookup(a.ability.slug) === normalizedLookup(b.ability.slug);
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

// "unless it says otherwise" — an ability whose own text negates the LoS requirement.
const NO_LINE_OF_SIGHT_REQUIRED_RE =
    /(?:\bno\b|\bwithout\b|\bnot\s+requir\w*|\bignores?\b|\bbypass\w*)[^.]{0,60}line of sight|line of sight[^.]{0,60}\bnot\s+requir\w*/i;

// ---------------------------------------------------------------------------
// Cost parsing & resolution
// ---------------------------------------------------------------------------

type ParsedCost =
    | { kind: 'none' }
    | { kind: 'variable' }
    | { kind: 'fixed'; amount: number }
    | { kind: 'choices'; amounts: number[]; raw: string };

/**
 * Corpus cost shapes: numeric ('2'), null (free), choice strings ('1 or 2'
 * — occurs on rpCost), and the '-1' 'X' variable marker the site renders
 * as spend-as-declared (apCost x9, rpCost x1, manaCost x15 in v0.13.3).
 */
function parseCost(cost: LyrianAbilityCost): ParsedCost {
    if (cost === null) return { kind: 'none' };
    if (typeof cost === 'number') {
        return cost === -1 ? { kind: 'variable' } : { kind: 'fixed', amount: cost };
    }
    const amounts = (cost.match(/\d+/g) ?? []).map((n) => Number.parseInt(n, 10));
    if (amounts.length === 0) return { kind: 'none' };
    if (amounts.length === 1) return { kind: 'fixed', amount: amounts[0] };
    return { kind: 'choices', amounts: [...amounts].sort((a, b) => a - b), raw: cost };
}

interface ResolvedResourceCost {
    effective: number | null;
    error?: AbilityValidationError;
    warning?: string;
}

function resolveResourceCost(
    parsed: ParsedCost,
    resource: 'AP' | 'RP' | 'Mana',
    spendField: string,
    available: number,
    declaredSpend: number | undefined,
    abilityName: string,
): ResolvedResourceCost {
    const insufficient = (cost: number, detail?: string): ResolvedResourceCost => ({
        effective: cost,
        error: {
            code: `INSUFFICIENT_${resource.toUpperCase()}`,
            message: `${abilityName} costs ${cost} ${resource}${detail ? ` (${detail})` : ''}; the character has ${available} ${resource}.`,
        },
    });

    if (parsed.kind === 'none') return { effective: null };

    if (parsed.kind === 'variable') {
        if (declaredSpend === undefined) {
            return {
                effective: null,
                error: {
                    code: 'VARIABLE_COST_UNDECLARED',
                    message: `${abilityName} has a variable ${resource} cost ('X'); declare ${spendField}.`,
                },
            };
        }
        if (available < declaredSpend) return insufficient(declaredSpend);
        return { effective: declaredSpend };
    }

    if (parsed.kind === 'fixed') {
        if (available < parsed.amount) return insufficient(parsed.amount);
        return { effective: parsed.amount };
    }

    // Choice costs ('1 or 2'): the caller picks the option matching the
    // trigger (Counterspell: half the triggering AP or the triggering RP);
    // the engine validates the cheapest affordable option.
    const affordable = parsed.amounts.find((amount) => available >= amount);
    if (affordable === undefined) {
        return insufficient(parsed.amounts[0], `options: ${parsed.raw}`);
    }
    return {
        effective: affordable,
        warning: parsed.amounts.length > 1
            ? `${abilityName} ${resource} cost '${parsed.raw}' offers ${parsed.amounts.join(' or ')}; validated at the cheapest affordable option (${affordable} ${resource}). The caller picks the option that matches the trigger.`
            : undefined,
    };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export function validateAbilityUse(input: AbilityUseInput): AbilityUseResult {
    const errors: AbilityValidationError[] = [];
    const warnings: string[] = [];
    const effectiveCosts: AbilityEffectiveCosts = { ap: null, rp: null, mana: null, otherCosts: '' };

    const query = (input.ability ?? '').trim();
    const entry = query ? getAbility(query) : undefined;
    if (!entry) {
        errors.push({ code: 'ABILITY_NOT_FOUND', message: `Unknown ability: "${query}"` });
        return { valid: false, errors, warnings, effectiveCosts };
    }

    const abilityName = entry.ability.name;
    const familyKey = getAbilityFamilyKey(abilityName);
    const ability = trueAbilityOf(entry);
    let replacesExclusive: string[] | undefined;

    // 1. Ownership -----------------------------------------------------------
    if (input.gmOverride) {
        warnings.push('GM override: the ability ownership check was skipped.');
    } else if (input.knownAbilityIds !== undefined) {
        const owned = input.knownAbilityIds.some((knownQuery) => {
            const known = getAbility(knownQuery);
            return known !== undefined && sameAbility(known, entry);
        });
        if (!owned) {
            errors.push({
                code: 'ABILITY_NOT_OWNED',
                message: `${abilityName} is not among the character's known abilities.`,
            });
        }
    }

    if (ability) {
        // 2. Resource costs ----------------------------------------------------
        const ap = input.ap ?? 0;
        const rp = input.rp ?? 0;
        const mana = input.mana ?? 0;

        let apCost = parseCost(ability.apCost);
        let rpCost = parseCost(ability.rpCost);
        let manaCost = parseCost(ability.manaCost);

        // Prone: "All attacks without the Prone keyword cost +1 AP and RP
        // while prone." Applied to numeric costs before the affordability
        // check. shortcut: choice/variable costs are not bumped (no v0.13.3
        // ability combines them with the prone rule); revisit if canon adds one.
        if (input.isProne && !hasKeyword(ability, 'prone')) {
            if (apCost.kind === 'fixed') apCost = { kind: 'fixed', amount: apCost.amount + 1 };
            if (rpCost.kind === 'fixed') rpCost = { kind: 'fixed', amount: rpCost.amount + 1 };
            warnings.push(`${abilityName}: Prone — attacks without the Prone keyword cost +1 AP and RP while prone (numeric costs raised by 1).`);
        }

        // Circuit: "The first time each combat you use an ability with this
        // keyword, the mana cost is reduced by 1."
        if (hasKeyword(ability, 'circuit') && !input.circuitReductionUsed
            && manaCost.kind === 'fixed' && manaCost.amount > 0) {
            const before = manaCost.amount;
            manaCost = { kind: 'fixed', amount: before - 1 };
            warnings.push(`Circuit: first Circuit-keyword ability used this combat — ${abilityName}'s mana cost is reduced by 1 (${before} → ${before - 1}).`);
        }

        const resolvedCosts = [
            resolveResourceCost(apCost, 'AP', 'apToSpend', ap, input.apToSpend, abilityName),
            resolveResourceCost(rpCost, 'RP', 'rpToSpend', rp, input.rpToSpend, abilityName),
            resolveResourceCost(manaCost, 'Mana', 'manaToSpend', mana, input.manaToSpend, abilityName),
        ];
        effectiveCosts.ap = resolvedCosts[0].effective;
        effectiveCosts.rp = resolvedCosts[1].effective;
        effectiveCosts.mana = resolvedCosts[2].effective;
        for (const resolved of resolvedCosts) {
            if (resolved.error) errors.push(resolved.error);
            if (resolved.warning) warnings.push(resolved.warning);
        }

        if (ability.otherCosts) {
            effectiveCosts.otherCosts = ability.otherCosts;
            warnings.push(`${abilityName} other costs: ${ability.otherCosts}`);
        }

        // 3. Once per round & upgrade families ----------------------------------
        // "Every ability ... can only be used once per round ... Upgraded
        // abilities count as the same ability" (rulebook).
        if (ability.flags.isRapid) {
            // Rapid: "This ability can be used more than once per turn." — bypasses.
        } else if (ability.flags.isHalfRapid) {
            // Half Rapid: "may be used once on each creature every round."
            // Per ability: the record is keyed by ability id, so another
            // Half Rapid ability's hit on the same creature does not block.
            const targetId = input.targetId;
            const usedOnTarget = input.halfRapidUsedTargetsThisRound?.[entry.ability.slug] ?? [];
            if (targetId !== undefined && usedOnTarget.includes(targetId)) {
                errors.push({
                    code: 'HALF_RAPID_TARGET_USED',
                    message: `${abilityName} (Half Rapid) was already used on "${targetId}" this round — it may be used once on each creature every round.`,
                });
            }
        } else if ((input.usedAbilityFamilyKeysThisRound ?? []).some((used) => getAbilityFamilyKey(used) === familyKey)) {
            errors.push({
                code: 'ONCE_PER_ROUND',
                message: `${abilityName} was already used this round — every ability can only be used once per round, and upgraded abilities count as the same ability (upgrade family '${familyKey}').`,
            });
        }

        // 4. Per-encounter caps ---------------------------------------------------
        const isArt = ability.flags.isSecretArt || ability.flags.isEsotericArt
            || hasKeyword(ability, 'secret-art') || hasKeyword(ability, 'esoteric-art');
        if (isArt && input.usedSecretArtThisEncounter === true) {
            errors.push({
                code: 'SECRET_ART_ENCOUNTER_LIMIT',
                message: `${abilityName}: only 1 Secret Art or Esoteric Art ability may be used per encounter — one was already used this encounter.`,
            });
        }
        if ((ability.flags.isMiracle || hasKeyword(ability, 'miracle'))
            && input.usedMiracleThisEncounter === true) {
            errors.push({
                code: 'MIRACLE_ENCOUNTER_LIMIT',
                message: `${abilityName}: a character may only cast 1 Miracle per encounter — one was already used this encounter.`,
            });
        }

        // 5. Action timing & state -------------------------------------------------
        if (hasKeyword(ability, 'opener') && (input.actionsTakenThisTurn ?? 0) > 0) {
            errors.push({
                code: 'OPENER_NOT_FIRST_ACTION',
                message: `${abilityName} (Opener) can only be used as the first action in a turn — ${input.actionsTakenThisTurn} action(s) already taken this turn. (Paying upkeep does not count as an action.)`,
            });
        }
        if (hasKeyword(ability, 'active') && input.isPreparing) {
            errors.push({
                code: 'ACTIVE_WITH_PREPARE',
                message: `${abilityName} (Active): the Prepare action cannot be used on this ability.`,
            });
        }
        if (hasKeyword(ability, 'isolated')) {
            const isolated = (input.alliesWithin10ft ?? 0) === 0
                && ((input.enemiesWithin10ft ?? 0) >= 2 || (input.bossEnemiesWithin10ft ?? 0) >= 1);
            if (!isolated) {
                const rule = 'Isolated: no allies within 10ft of you and at least 2 enemies (or 1 boss-type enemy) within 10ft of you.';
                if (/must be\s+isolated/i.test(ability.requirement)) {
                    errors.push({
                        code: 'ISOLATED_REQUIRED',
                        message: `${abilityName} must be used while Isolated — ${rule}`,
                    });
                } else {
                    warnings.push(`${abilityName} has the Isolated keyword but the character is not Isolated — ${rule} Isolated-conditional effects do not apply.`);
                }
            }
        }
        if (hasKeyword(ability, 'ninjutsu')) {
            const freeHands = input.freeHands ?? 2;
            if (freeHands < 2) {
                errors.push({
                    code: 'NINJUTSU_FREE_HANDS',
                    message: `${abilityName} (Ninjutsu) requires two free hands — the character has ${freeHands}. (Small weapons, Saboteur threaded daggers, One-handed thrown weapons and Sets of Missiles still count as free hands.)`,
                });
            }
        }
        if (hasKeyword(ability, 'unarmed-strike') && !input.isUnarmedAttack) {
            errors.push({
                code: 'UNARMED_STRIKE_REQUIRED',
                message: `${abilityName} (Unarmed Strike) must be made with an unarmed attack.`,
            });
        }
        if (hasKeyword(ability, 'summon') && (input.activeSummonCount ?? 0) >= 2) {
            errors.push({
                code: 'SUMMON_LIMIT',
                message: `${abilityName} (Summon): only 2 summons may be active at the same time — ${input.activeSummonCount ?? 0} already active.`,
            });
        }
        if (input.hasLineOfSight === false) {
            const exempts = NO_LINE_OF_SIGHT_REQUIRED_RE.test(`${ability.description} ${ability.requirement}`);
            if (!exempts) {
                errors.push({
                    code: 'NO_LINE_OF_SIGHT',
                    message: 'No line of sight to the target — abilities that target an ally or enemy require line of sight unless they say otherwise.',
                });
            }
        }

        // 6. Exclusivity categories -------------------------------------------------
        const usedCategories = exclusiveCategoriesOf(ability);
        if (usedCategories.length > 0) {
            const replaced = new Map<string, ExclusiveCategory[]>();
            for (const activeQuery of input.activeExclusiveAbilities ?? []) {
                const active = getAbility(activeQuery);
                if (!active || active.kind !== 'true' || sameAbility(active, entry)) continue;
                const shared = usedCategories.filter((c) => exclusiveCategoriesOf(active.ability).includes(c));
                if (shared.length > 0 && !replaced.has(active.ability.name)) {
                    replaced.set(active.ability.name, shared);
                }
            }
            if (replaced.size > 0) {
                replacesExclusive = [...replaced.keys()];
                for (const [activeName, shared] of replaced) {
                    const rule = shared
                        .map((c) => findLyrianKeyword(c)?.description ?? `Only 1 ${c} ability may be active at the same time.`)
                        .join(' ');
                    warnings.push(`${rule} ${abilityName} replaces the active ${activeName}.`);
                }
            }
        }
    }

    const result: AbilityUseResult = {
        valid: errors.length === 0,
        errors,
        warnings,
        effectiveCosts,
        ability: entry,
        familyKey,
    };
    if (replacesExclusive) result.replacesExclusive = replacesExclusive;
    return result;
}
