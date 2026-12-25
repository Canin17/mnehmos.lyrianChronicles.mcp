/**
 * Lyrian Chronicles v0.13.3 — Pure Build Planner v2 Engine.
 *
 * Zero DB imports. Builds a lazy reverse graph over the pinned runtime catalog,
 * unified keyword registry, and canonical creation rule tables to power:
 *   - Theme-aware, ability-first discovery with structured `whyMatched` evidence
 *   - Race / subrace / hybrid / Demon House recommendation & side-by-side compare
 *   - Bounded candidate build generator (6 templates + Free-Grant Boosted)
 *   - Multi-build side-by-side comparator
 *   - Action-economy & exclusivity health checks (AP/RP/MP, Stances, Upkeep...)
 *   - Proficiency overlap / gap analysis & choice-slot recommendations
 *   - Joint stat array + bonus picks + `computeLyrianDerivedStats` preview
 *   - Step 3 breakthrough bundle optimizer (`300` free pool + Human spillover)
 *   - Skill & Expertise split plan respecting creation caps
 *   - Burden-aware starter equipment kit + storage zones + `modId` preview
 *   - BFS multi-stage campaign roadmap solver for Tier 3 / gated Tier 2 targets
 *
 * All outputs are strictly read-only planning advice — mutations still flow
 * exclusively through the gated `creation_step` workflow.
 */

import {
    findLyrianAbility,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianKeyAbility,
    findLyrianPrimaryRace,
    getLyrianCatalog,
    normalizedLookup,
    searchLyrianCatalog,
} from '../content/lyrian-catalog.js';
import type {
    LyrianAncestry,
    LyrianBreakthrough,
    LyrianClass,
    LyrianItem,
    LyrianKeyAbility,
    LyrianPrimaryRace,
    LyrianRuntimeCatalog,
    LyrianTrueAbility,
    LyrianTrueAbilityFlags,
} from '../content/lyrian-catalog.schema.js';
import {
    computeLyrianBurdenSummary,
    resolveLyrianBurden,
    type LyrianBurdenItem,
    type LyrianStorageZone,
} from '../engine/lyrian/burden.js';
import {
    computeLyrianDerivedStats,
    LYRIAN_ARMOR_PROFILES,
    type LyrianDerivedStats,
    type LyrianMainStat,
    type LyrianSubStat,
} from '../engine/lyrian/derived-stats.js';
import { resolveLyrianKeyword } from '../engine/lyrian/keywords.js';
import { getSkillCap } from '../engine/lyrian/skill-caps.js';
import {
    LYRIAN_MAIN_STAT_ARRAY,
    LYRIAN_SUB_STAT_ARRAY,
} from '../schema/character.js';
import {
    LYRIAN_MAIN_SKILLS,
    LYRIAN_MAIN_SKILL_SUBSTAT,
} from '../schema/skills.js';
import { EXP_PER_CLASS_TIER } from '../storage/repos/class-progression.repo.js';
import { toEngineLyrianItem } from './lyrian-item.service.js';
import {
    BREAKTHROUGH_CHOICE_SPECS,
    CLASS_KA_FIXED_ELEMENT,
    CLASS_KA_PASSIVES,
    CLASS_KA_PROFICIENCIES,
    CLASS_KA_SKILL_GRANTS,
    CLASS_UNLOCK_DISCOUNTS,
    COMMON_MELEE_GROUPS,
    COMMON_RANGED_GROUPS,
    COMMON_WEAPON_GROUPS,
    DIVINE_CHOICES,
    FREE_CLASS_GRANTS,
    HYBRID_RACES,
    MIXED_HOUSE_BT_COST,
    RYUJIN_ELEMENTS,
    SELECTABLE_ELEMENTS,
    TRAINING_BT_FIXED_PROF,
    canonProficiencyLabel,
    getCanonGenderLock,
    getMaterialModsForItem,
} from './lyrian-creation-rules.js';
import {
    LYRIAN_CLASS_STEP_EXP_COST,
    evaluateClassRequirements,
    lyrianClassLadderLength,
    lyrianClassStepStatOptions,
    type LyrianRequirementContext,
} from './lyrian-progression.service.js';

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC TYPES
// ═══════════════════════════════════════════════════════════════════════════

export type PlannerStyle = 'thematic' | 'balanced' | 'optimized';
export type PlannerDetail = 'summary' | 'full';
export type PlannerDepthPreference = 'specialist' | 'balanced' | 'splash' | 'any';

export interface PlannerClassEntry {
    class: string;
    level: number;
}

export interface PlannerRaceSpec {
    primaryRace?: string;
    ancestry?: string;
    subrace?: string;
    hybridType?: 'faerie-chimera' | 'human-chimera';
    demonHouse?: string;
    demonHouse2?: string;
    label?: string;
}

export interface PlannerConstraints {
    preferDepth?: PlannerDepthPreference;
    mustIncludeClasses?: string[];
    excludeClasses?: string[];
    mustIncludeKeywords?: string[];
    excludeRaces?: string[];
    requireReaction?: boolean;
    spareIpFor?: 'job' | 'train' | 'any';
    includeBreakthroughPlan?: boolean;
    includeDerivedStatsPreview?: boolean;
    includeEquipmentPreview?: boolean;
    includeSkillsPlan?: boolean;
    includeChoicesPlan?: boolean;
    maxCandidates?: number;
}

export interface PlannerDraftSnapshot {
    primaryRace?: string;
    ancestry?: string;
    hybridType?: 'faerie-chimera' | 'human-chimera';
    demonHouse?: string;
    demonHouse2?: string;
    classExpBudget: number;
    breakthroughPoolRemaining: number;
    ipTotal: number;
    climTotal: number;
    freeGrants: Array<{
        sourceLabel: string;
        classSlug: string;
        targetLevel: number;
    }>;
    ownedBreakthroughSlugs: string[];
    isHumanBonusActive: boolean;
    hasSlowStarter: boolean;
    hasRichParents: boolean;
    hasDemonClanSkills: boolean;
    requirementContext: LyrianRequirementContext;
}

export interface PlannerClassEvalCallbacks {
    evaluateSplit: (
        entries: PlannerClassEntry[],
        raceSpec?: PlannerRaceSpec,
    ) => {
        feasible: boolean;
        summary: {
            totalExpGross: number;
            duplicateAbilityRefunds: number;
            totalExpNet: number;
            step4BreakthroughExpSpent: number;
            expBudget: number;
            expRemaining: number;
            overExpBy: number;
            ipUsed: number;
            ipTotal: number;
            ipRemaining: number;
            overIpBy: number;
            projectedSpiritCore: number;
            astraResistance: number;
            bonusSkillPointsFromClasses: number;
            heartBonusesCount: number;
            soulBonusesCount: number;
        };
        classes: Array<{
            slug: string;
            name: string;
            tier: number;
            targetLevel: number;
            isFreeGrant: boolean;
            unlockCostExp: number;
            stepsCostExp: number;
            totalCostExp: number;
            ipCost: number;
            requirementsMet: boolean;
            missingRequirements: string[];
            gmChecks?: string[];
            keyAbilities: string[];
            abilitiesUnlocked: Array<{ step: number; slug: string; name: string; cost: string }>;
            step2SkillPoints: number;
        }>;
        howToApply: Array<Record<string, unknown>>;
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// LAZY REVERSE BUILD GRAPH
// ═══════════════════════════════════════════════════════════════════════════

interface AbilitySourceRef {
    kind: 'class' | 'breakthrough' | 'ancestry';
    slug: string;
    name: string;
    tier?: number;
    /** Internal class level (0 = KA, 1/3/5/7 = ladder steps). */
    minLevel?: number;
}

interface BuildGraphClassNode {
    klass: LyrianClass;
    ladderLength: number;
    unlockCostExp: number;
    costToMaster: number;
    prereqClassSlugs: string[];
    unlocksTier2: string[];
    unlocksTier3: string[];
    keyAbilities: LyrianKeyAbility[];
    /** Map of internal step (0=KA assoc, 1/3/5/7) -> TrueAbility records. */
    stepAbilities: Array<{ step: number; ability: LyrianTrueAbility }>;
    keywordCounts: Map<string, number>;
    flagCounts: Partial<Record<keyof LyrianTrueAbilityFlags, number>>;
    profText: string;
    skillGrantText: string;
    passive: { hp?: number; mana?: number; burden?: number };
    fixedElement?: string;
    searchText: string;
}

interface BuildGraph {
    packHash: string;
    catalogRef: LyrianRuntimeCatalog;
    classNodes: Map<string, BuildGraphClassNode>;
    abilityToSources: Map<string, AbilitySourceRef[]>;
    keywordToAbilities: Map<string, string[]>;
    keywordToClasses: Map<string, Array<{ slug: string; minLevel: number; count: number }>>;
    btBySlug: Map<string, LyrianBreakthrough>;
    ancestryTraits: Map<string, Array<{ slug: string; name: string; keywords: string[] }>>;
}

let cachedGraph: BuildGraph | null = null;

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function summarizeText(value: string, maxLen = 140): string {
    const flat = value.replace(/\s+/gu, ' ').trim();
    if (!flat) return '';
    if (flat.length <= maxLen) return flat;
    const cut = flat.lastIndexOf(' ', maxLen);
    return `${flat.slice(0, cut > 50 ? cut : maxLen).trim()}…`;
}

function pushMapArray<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

function getBaseKeywordSlug(raw: string): string {
    return raw.trim().toLowerCase().replace(/-(?:\d+|x)$/iu, '');
}

function getBuildGraph(): BuildGraph {
    const catalog = getLyrianCatalog();
    if (cachedGraph && cachedGraph.catalogRef === catalog && cachedGraph.packHash === catalog.provenance.packHash) {
        return cachedGraph;
    }

    const classNodes = new Map<string, BuildGraphClassNode>();
    const abilityToSources = new Map<string, AbilitySourceRef[]>();
    const keywordToAbilities = new Map<string, string[]>();
    const keywordToClasses = new Map<string, Array<{ slug: string; minLevel: number; count: number }>>();
    const btBySlug = new Map<string, LyrianBreakthrough>();
    const ancestryTraits = new Map<string, Array<{ slug: string; name: string; keywords: string[] }>>();

    // Index true abilities by keyword (base slug, parameter-stripped)
    for (const ab of catalog.trueAbilities) {
        for (const rawKw of ab.keywords) {
            const base = getBaseKeywordSlug(rawKw);
            if (!base) continue;
            pushMapArray(keywordToAbilities, base, ab.slug);
        }
    }

    // Build class dependency name matchers (longest first to reduce false overlaps)
    const classMatchers = catalog.classes.map((c) => ({
        slug: c.slug,
        tier: c.tier,
        regex: new RegExp(`\\b${escapeRegex(c.name)}\\b`, 'i'),
    }));

    const unlocksTier2Map = new Map<string, string[]>();
    const unlocksTier3Map = new Map<string, string[]>();

    for (const klass of catalog.classes) {
        const prereqClassSlugs: string[] = [];
        if (klass.tier > 1 && klass.requirements) {
            for (const matcher of classMatchers) {
                if (matcher.slug === klass.slug) continue;
                if (matcher.tier < klass.tier && matcher.regex.test(klass.requirements)) {
                    prereqClassSlugs.push(matcher.slug);
                    if (klass.tier === 2) pushMapArray(unlocksTier2Map, matcher.slug, klass.slug);
                    if (klass.tier === 3) pushMapArray(unlocksTier3Map, matcher.slug, klass.slug);
                }
            }
        }

        const keyAbilities: LyrianKeyAbility[] = [];
        const stepAbilities: Array<{ step: number; ability: LyrianTrueAbility }> = [];
        const keywordCounts = new Map<string, number>();
        const flagCounts: Partial<Record<keyof LyrianTrueAbilityFlags, number>> = {};
        const kwMinLevel = new Map<string, { minLevel: number; count: number }>();

        const recordAbility = (ab: LyrianTrueAbility, step: number) => {
            stepAbilities.push({ step, ability: ab });
            pushMapArray(abilityToSources, ab.slug, {
                kind: 'class',
                slug: klass.slug,
                name: klass.name,
                tier: klass.tier,
                minLevel: step,
            });
            for (const rawKw of ab.keywords) {
                const base = getBaseKeywordSlug(rawKw);
                if (!base) continue;
                keywordCounts.set(base, (keywordCounts.get(base) ?? 0) + 1);
                const prev = kwMinLevel.get(base);
                if (prev) {
                    prev.minLevel = Math.min(prev.minLevel, step);
                    prev.count += 1;
                } else {
                    kwMinLevel.set(base, { minLevel: step, count: 1 });
                }
            }
            for (const [flag, val] of Object.entries(ab.flags)) {
                if (val) {
                    const key = flag as keyof LyrianTrueAbilityFlags;
                    flagCounts[key] = (flagCounts[key] ?? 0) + 1;
                }
            }
        };

        for (const kaId of klass.keyAbilityIds) {
            const ka = findLyrianKeyAbility(kaId);
            if (!ka) continue;
            keyAbilities.push(ka);
            if (ka.associatedAbilityId) {
                const assoc = findLyrianAbility(ka.associatedAbilityId);
                if (assoc) recordAbility(assoc, 0);
            }
        }

        const prog = klass.progression;
        const stepPairs: Array<[number, string | null]> = [
            [1, prog.step1AbilityId],
            [3, prog.step3AbilityId],
            [5, prog.step5AbilityId],
            [7, prog.step7UltimateAbilityId],
        ];
        for (const [step, abId] of stepPairs) {
            if (!abId) continue;
            const ab = findLyrianAbility(abId);
            if (ab) recordAbility(ab, step);
        }

        for (const [kw, info] of kwMinLevel.entries()) {
            pushMapArray(keywordToClasses, kw, { slug: klass.slug, minLevel: info.minLevel, count: info.count });
        }

        const profSpec = CLASS_KA_PROFICIENCIES[klass.slug];
        const profText = profSpec
            ? [
                ...(profSpec.fixed ?? []),
                ...(profSpec.picks?.flatMap((p) => p.label) ?? []),
                profSpec.blanket ?? '',
                profSpec.note ?? '',
            ].join(' ')
            : '';
        const skillGrants = CLASS_KA_SKILL_GRANTS[klass.slug] ?? [];
        const skillGrantText = skillGrants
            .map((g) => [...(g.fixedSkills ?? []), ...(g.allowedSkills ?? [])].join(' '))
            .join(' ');
        const passive = CLASS_KA_PASSIVES[klass.slug] ?? {};
        const fixedElement = CLASS_KA_FIXED_ELEMENT[klass.slug];
        const ladderLength = lyrianClassLadderLength(klass);
        const unlockCostExp = klass.tier * EXP_PER_CLASS_TIER;

        const searchText = [
            klass.name,
            klass.role1,
            klass.role2 ?? '',
            klass.description,
            klass.guide,
            klass.requirements,
            profText,
            skillGrantText,
            fixedElement ?? '',
            ...keyAbilities.flatMap((ka) => [ka.name, ...ka.benefits]),
            ...stepAbilities.map(({ ability }) => `${ability.name} ${ability.keywords.join(' ')}`),
        ].join(' ').toLowerCase();

        classNodes.set(klass.slug, {
            klass,
            ladderLength,
            unlockCostExp,
            costToMaster: unlockCostExp + ladderLength * LYRIAN_CLASS_STEP_EXP_COST,
            prereqClassSlugs,
            unlocksTier2: [],
            unlocksTier3: [],
            keyAbilities,
            stepAbilities,
            keywordCounts,
            flagCounts,
            profText,
            skillGrantText,
            passive,
            fixedElement,
            searchText,
        });
    }

    for (const [slug, node] of classNodes.entries()) {
        node.unlocksTier2 = (unlocksTier2Map.get(slug) ?? []).sort();
        node.unlocksTier3 = (unlocksTier3Map.get(slug) ?? []).sort();
    }

    for (const bt of catalog.breakthroughs) {
        btBySlug.set(bt.slug, bt);
        if (bt.abilityId) {
            const ab = findLyrianAbility(bt.abilityId);
            if (ab) {
                pushMapArray(abilityToSources, ab.slug, {
                    kind: 'breakthrough',
                    slug: bt.slug,
                    name: bt.name,
                });
            }
        }
    }

    for (const anc of catalog.ancestries) {
        const traits: Array<{ slug: string; name: string; keywords: string[] }> = [];
        for (const tid of anc.traits) {
            const ab = findLyrianAbility(tid);
            if (!ab) continue;
            traits.push({ slug: ab.slug, name: ab.name, keywords: ab.keywords.map(getBaseKeywordSlug) });
            pushMapArray(abilityToSources, ab.slug, {
                kind: 'ancestry',
                slug: anc.slug,
                name: anc.name,
            });
        }
        ancestryTraits.set(anc.slug, traits);
    }

    cachedGraph = {
        packHash: catalog.provenance.packHash,
        catalogRef: catalog,
        classNodes,
        abilityToSources,
        keywordToAbilities,
        keywordToClasses,
        btBySlug,
        ancestryTraits,
    };
    return cachedGraph;
}

export function resetBuildGraphCache(): void {
    cachedGraph = null;
}

// ═══════════════════════════════════════════════════════════════════════════
// INTENT PARSING & THEME-AWARE DISCOVERY (PHASE 1)
// ═══════════════════════════════════════════════════════════════════════════

const INTENT_STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'about', 'as', 'at', 'be', 'build', 'by', 'can',
    'character', 'class', 'create', 'do', 'does', 'for', 'from', 'good', 'help',
    'how', 'i', 'in', 'into', 'is', 'it', 'like', 'make', 'me', 'my', 'of',
    'on', 'or', 'play', 'player', 'some', 'that', 'the', 'theme', 'this', 'to',
    'using', 'want', 'who', 'with', 'would',
]);

const FLAG_INTENT_PATTERNS: Array<{ pattern: RegExp; flag: keyof LyrianTrueAbilityFlags; label: string }> = [
    { pattern: /\breact(?:ion|ive|ions)?\b|\bcounter\b|\bparry\b|\bblock\b|\bdodge\b/i, flag: 'isReaction', label: 'reaction' },
    { pattern: /\bspell(?:s|caster|casting)?\b|\bcaster\b|\bmage\b|\bwizard\b|\bsorcer/i, flag: 'isSpell', label: 'spell' },
    { pattern: /\brapid\b|\bquick\b|\bfast\b/i, flag: 'isRapid', label: 'rapid' },
    { pattern: /\bstance(?:s)?\b/i, flag: 'isStance', label: 'stance' },
    { pattern: /\bsong(?:s)?\b|\bbard\b|\bidol\b|\bmusic\b|\bsing/i, flag: 'isSong', label: 'song' },
    { pattern: /\bsecret art\b/i, flag: 'isSecretArt', label: 'secret art' },
    { pattern: /\bmiracle(?:s)?\b|\bdivine\b|\bholy\b|\bpriest\b/i, flag: 'isMiracle', label: 'miracle' },
    { pattern: /\btransform(?:ation)?\b|\bshapeshift/i, flag: 'isTransformation', label: 'transformation' },
    { pattern: /\bupkeep\b|\bchannel/i, flag: 'hasUpkeep', label: 'upkeep' },
];

const SYNONYM_EXPANSIONS: Readonly<Record<string, string[]>> = {
    tank: ['shield', 'armor', 'defender', 'guard', 'heavy armor', 'toughness'],
    frontline: ['shield', 'armor', 'defender', 'melee'],
    healer: ['healing', 'medicine', 'restore', 'support'],
    heal: ['healing', 'medicine', 'restore'],
    support: ['healing', 'buff', 'aura', 'ally'],
    mage: ['spell', 'arcane', 'mana', 'magic'],
    wizard: ['spell', 'arcane', 'mana', 'magic'],
    caster: ['spell', 'arcane', 'mana', 'channeling'],
    stealth: ['stealth', 'hidden', 'conceal', 'assassin', 'rogue', 'shadow'],
    sneaky: ['stealth', 'hidden', 'rogue', 'shadow'],
    assassin: ['stealth', 'rogue', 'critical', 'poison', 'burst'],
    archer: ['bow', 'ranged', 'arrow', 'sniper'],
    gunner: ['pistol', 'musket', 'shotgun', 'sniper', 'ranged'],
    sniper: ['sniper', 'ranged', 'rifle', 'conceal'],
    duelist: ['dueling', 'fencer', 'katana', 'parry', 'reaction'],
    grappler: ['grapple', 'unarmed', 'gauntlets', 'root'],
    grappling: ['grapple', 'unarmed', 'gauntlets', 'root'],
    brawler: ['unarmed', 'gauntlets', 'martial', 'melee'],
    mounted: ['mount', 'riding', 'cavalier', 'lance'],
    rider: ['mount', 'riding', 'cavalier', 'lance'],
    crafter: ['crafting', 'blacksmith', 'armorsmith', 'artificer', 'alchemist'],
    cook: ['culinary', 'culinarian', 'food', 'cooking'],
    chef: ['culinary', 'culinarian', 'food', 'cooking'],
    ice: ['frost', 'water', 'freeze'],
    electric: ['lightning', 'shock'],
    thunder: ['lightning', 'wind'],
    flame: ['fire', 'burning'],
    fire: ['fire', 'burning'],
    water: ['water', 'soaked', 'hydro'],
    shadow: ['shadow', 'dark', 'stealth'],
    holy: ['holy', 'light', 'miracle', 'healing'],
    speed: ['rapid', 'agility', 'movement', 'dash', 'jump'],
    fast: ['rapid', 'agility', 'movement', 'dash'],
    intimidating: ['intimidation', 'fear', 'presence'],
    face: ['negotiation', 'deception', 'presence', 'insight'],
    summoner: ['summon', 'companion', 'pet'],
};

interface ParsedGoalIntent {
    raw: string;
    tokens: string[];
    expandedTerms: string[];
    matchedKeywords: string[];
    matchedFlags: Array<{ flag: keyof LyrianTrueAbilityFlags; label: string }>;
    wantsHeavyArmor: boolean;
    wantsShield: boolean;
    wantsMana: boolean;
    wantsStealth: boolean;
    wantsRanged: boolean;
    wantsMelee: boolean;
    wantsCrafting: boolean;
    wantsMounted: boolean;
}

function parseGoalIntent(goalQuery: string, extraKeywords: string[] = []): ParsedGoalIntent {
    const raw = goalQuery.trim();
    const lower = raw.toLowerCase();
    const rawTokens = lower.replace(/[^a-z0-9]+/gu, ' ').trim().split(/\s+/u).filter(Boolean);
    const filtered = rawTokens.filter((t) => t.length >= 2 && !INTENT_STOP_WORDS.has(t));
    const tokens = filtered.length > 0 ? filtered : rawTokens;

    const expanded = new Set<string>(tokens);
    for (const token of tokens) {
        for (const syn of SYNONYM_EXPANSIONS[token] ?? []) {
            expanded.add(syn);
        }
    }
    for (const kw of extraKeywords) {
        const clean = kw.trim().toLowerCase();
        if (clean) expanded.add(clean);
    }

    const graph = getBuildGraph();
    const matchedKeywords = new Set<string>();
    for (const kw of extraKeywords) {
        const slug = getBaseKeywordSlug(kw.replace(/\s+/gu, '-'));
        if (graph.keywordToAbilities.has(slug) || resolveLyrianKeyword(kw)) {
            matchedKeywords.add(slug);
        }
    }
    for (const term of expanded) {
        const slug = term.replace(/\s+/gu, '-');
        if (graph.keywordToAbilities.has(slug) && term.length >= 3) {
            matchedKeywords.add(slug);
        }
        // Check singularized token (e.g. "shields" -> "shield", "poisons" -> "poison")
        if (slug.endsWith('s') && slug.length > 4) {
            const sing = slug.slice(0, -1);
            if (graph.keywordToAbilities.has(sing)) matchedKeywords.add(sing);
        }
    }

    const matchedFlags = FLAG_INTENT_PATTERNS
        .filter((f) => f.pattern.test(lower))
        .map(({ flag, label }) => ({ flag, label }));

    const allText = `${lower} ${[...expanded].join(' ')}`;
    return {
        raw,
        tokens,
        expandedTerms: [...expanded],
        matchedKeywords: [...matchedKeywords],
        matchedFlags,
        wantsHeavyArmor: /\b(heavy armor|tank|defender|guard|frontline|plate)\b/i.test(allText),
        wantsShield: /\b(shield|greatshield|tank|defender|guard|block)\b/i.test(allText),
        wantsMana: /\b(spell|mana|mage|wizard|caster|arcane|sorcer|element|fire|frost|water|lightning|wind|earth|holy|dark|chrono|hydro)\b/i.test(allText),
        wantsStealth: /\b(stealth|hidden|assassin|rogue|ninja|sneak|shadow|scout)\b/i.test(allText),
        wantsRanged: /\b(ranged|bow|crossbow|archer|sniper|pistol|musket|shotgun|gun|missile)\b/i.test(allText),
        wantsMelee: /\b(melee|sword|katana|axe|polearm|spear|lance|blade|unarmed|gauntlet|grapple|fighter|martial|knight|duel|brawl)\b/i.test(allText),
        wantsCrafting: /\b(craft|blacksmith|armorsmith|artificer|alchemist|carpenter|culinar|cook|smith|gather|miner|botanist|merchant)\b/i.test(allText),
        wantsMounted: /\b(mount|mounted|cavalier|riding|cavalry|horse)\b/i.test(allText),
    };
}

export interface DiscoveredClassHit {
    slug: string;
    name: string;
    tier: 1 | 2 | 3;
    role: string;
    score: number;
    unlockCostExp: number;
    costToMaster: number;
    requirements: string;
    unlocksTier2Count: number;
    masteringUnlocksTier2: Array<{ slug: string; name: string; role: string; unlockCostExp: number }>;
    whyMatched: string[];
    summary: string;
}

export interface DiscoveredAbilityHit {
    slug: string;
    name: string;
    cost: string;
    keywords: string[];
    score: number;
    snippet?: string;
    grantedBy: AbilitySourceRef[];
}

export interface DiscoveryResult {
    intent: {
        tokens: string[];
        matchedKeywords: string[];
        matchedFlags: string[];
    };
    tier1Classes: DiscoveredClassHit[];
    tier2Classes: DiscoveredClassHit[];
    tier3Classes: DiscoveredClassHit[];
    topAbilities: DiscoveredAbilityHit[];
    breakthroughs: Array<{
        slug: string;
        name: string;
        cost: number;
        score: number;
        whyMatched: string[];
        summary: string;
    }>;
}

function formatAbilityCost(ab: LyrianTrueAbility): string {
    const parts: string[] = [];
    if (ab.manaCost !== null && `${ab.manaCost}`.trim() !== '') parts.push(`${ab.manaCost} MP`);
    if (ab.apCost !== null && `${ab.apCost}`.trim() !== '') parts.push(`${ab.apCost} AP`);
    if (ab.rpCost !== null && `${ab.rpCost}`.trim() !== '') parts.push(`${ab.rpCost} RP`);
    if (ab.otherCosts.trim()) parts.push(ab.otherCosts.trim());
    return parts.join(' · ') || 'Passive / Free';
}

export function discoverForGoal(
    goalQuery: string,
    draft: PlannerDraftSnapshot,
    options: { extraKeywords?: string[]; excludeClasses?: string[]; style?: PlannerStyle } = {},
): DiscoveryResult {
    const graph = getBuildGraph();
    const intent = parseGoalIntent(goalQuery, options.extraKeywords);
    const excludeSet = new Set((options.excludeClasses ?? []).map((s) => normalizedLookup(s)));
    const classScores = new Map<string, { score: number; evidence: Set<string> }>();

    const addClassScore = (slug: string, points: number, reason?: string) => {
        if (excludeSet.has(normalizedLookup(slug))) return;
        const entry = classScores.get(slug) ?? { score: 0, evidence: new Set<string>() };
        entry.score += points;
        if (reason) entry.evidence.add(reason);
        classScores.set(slug, entry);
    };

    // 1. Direct tokenized search across classes (reuses upgraded lyrian-catalog.ts engine!)
    const directClassHits = searchLyrianCatalog(goalQuery, { types: ['classes'], limit: 40 });
    for (const hit of directClassHits) {
        addClassScore(hit.slug, Math.round(hit.score * 0.45), `Class matches "${goalQuery}" (score ${hit.score})`);
    }
    for (const term of intent.expandedTerms) {
        if (term === goalQuery.toLowerCase()) continue;
        const hits = searchLyrianCatalog(term, { types: ['classes'], limit: 15 });
        for (const hit of hits) {
            if (hit.score >= 50) {
                addClassScore(hit.slug, Math.round(hit.score * 0.16), `Role/text matches "${term}"`);
            }
        }
    }

    // 2. Ability-first reverse bubbling (trueAbilities & keyAbilities -> granting classes + exact step!)
    const abilityHits = searchLyrianCatalog(goalQuery, { types: ['trueAbilities'], limit: 30 });
    const topAbilities: DiscoveredAbilityHit[] = [];
    for (const hit of abilityHits) {
        const ab = findLyrianAbility(hit.slug);
        if (!ab) continue;
        const sources = graph.abilityToSources.get(ab.slug) ?? [];
        if (topAbilities.length < 10) {
            topAbilities.push({
                slug: ab.slug,
                name: ab.name,
                cost: formatAbilityCost(ab),
                keywords: ab.keywords,
                score: hit.score,
                ...(hit.snippet ? { snippet: hit.snippet } : {}),
                grantedBy: sources.slice(0, 4),
            });
        }
        for (const src of sources) {
            if (src.kind === 'class') {
                const stepWeight = src.minLevel === 0 ? 1.0 : src.minLevel !== undefined && src.minLevel <= 3 ? 0.9 : 0.7;
                addClassScore(
                    src.slug,
                    Math.round((hit.score * 0.25) * stepWeight),
                    `Grants "${ab.name}" (${formatAbilityCost(ab)}) at L${src.minLevel ?? 0}`,
                );
            }
        }
    }

    // Key ability reverse match (e.g. proficiencies, passives, skill grants)
    const kaHits = searchLyrianCatalog(goalQuery, { types: ['keyAbilities'], limit: 20 });
    for (const hit of kaHits) {
        for (const node of graph.classNodes.values()) {
            if (node.keyAbilities.some((ka) => ka.slug === hit.slug)) {
                addClassScore(node.klass.slug, Math.round(hit.score * 0.22), `Key Ability "${hit.name}" matches`);
            }
        }
    }

    // 3. Keyword-to-class reverse lookup (bridges 92 official + 40 supplement tags!)
    for (const kw of intent.matchedKeywords) {
        const kwInfo = resolveLyrianKeyword(kw);
        const label = kwInfo?.name ?? kw;
        const entries = graph.keywordToClasses.get(kw) ?? [];
        for (const entry of entries) {
            const bonus = Math.min(20, 6 + entry.count * 4) + (entry.minLevel <= 3 ? 3 : 0);
            addClassScore(
                entry.slug,
                bonus,
                `Keyword "${label}": ${entry.count} ${entry.count === 1 ? 'ability' : 'abilities'} (earliest L${entry.minLevel})`,
            );
        }
    }

    // 4. Ability flag intent boost (e.g. "reaction", "spell", "stance", "song", "rapid")
    for (const { flag, label } of intent.matchedFlags) {
        for (const node of graph.classNodes.values()) {
            const count = node.flagCounts[flag] ?? 0;
            if (count > 0) {
                addClassScore(
                    node.klass.slug,
                    Math.min(18, count * 5),
                    `Has ${count} ${label} ${count === 1 ? 'ability' : 'abilities'}`,
                );
            }
        }
    }

    // 5. Mechanic/proficiency/passive/element cross-links
    for (const node of graph.classNodes.values()) {
        if (intent.wantsHeavyArmor && /heavy armor/i.test(node.profText)) {
            addClassScore(node.klass.slug, 10, 'Grants Heavy Armor proficiency at L0');
        }
        if (intent.wantsShield && /\b(shields?|greatshields?)\b/i.test(node.profText)) {
            addClassScore(node.klass.slug, 7, 'Grants Shield/Greatshield proficiency at L0');
        }
        if (intent.wantsMana && node.passive.mana) {
            addClassScore(node.klass.slug, 8, `Key Ability passive: +${node.passive.mana} Max Mana`);
        }
        if (node.passive.hp && (intent.wantsMelee || intent.wantsHeavyArmor)) {
            addClassScore(node.klass.slug, 6, `Key Ability passive: +${node.passive.hp} HP`);
        }
        if (intent.wantsCrafting && node.passive.burden) {
            addClassScore(node.klass.slug, 6, `Key Ability passive: +${node.passive.burden} Burden Limit`);
        }
        if (node.fixedElement && intent.matchedKeywords.includes(node.fixedElement)) {
            addClassScore(node.klass.slug, 14, `Fixed Elemental Mastery: ${node.fixedElement}`);
        }
        if (intent.wantsStealth && /stealth/i.test(node.skillGrantText)) {
            addClassScore(node.klass.slug, 6, 'Key Ability grants Stealth skill points');
        }
        if (intent.wantsMounted && /riding/i.test(node.skillGrantText)) {
            addClassScore(node.klass.slug, 10, 'Key Ability grants Riding skill points');
        }
    }

    // 6. Subtle boost for free racial class grants already on the draft
    for (const fg of draft.freeGrants) {
        if (classScores.has(fg.classSlug)) {
            addClassScore(fg.classSlug, 10, `FREE from ${fg.sourceLabel} (0 EXP, 0 IP, up to L${fg.targetLevel})`);
        }
    }

    const toHit = (slug: string, score: number, evidence: Set<string>): DiscoveredClassHit | null => {
        const node = graph.classNodes.get(slug);
        if (!node) return null;
        const { klass } = node;
        return {
            slug: klass.slug,
            name: klass.name,
            tier: klass.tier,
            role: klass.role2 ? `${klass.role1} / ${klass.role2}` : klass.role1,
            score,
            unlockCostExp: node.unlockCostExp,
            costToMaster: node.costToMaster,
            requirements: klass.requirements || 'None',
            unlocksTier2Count: node.unlocksTier2.length,
            masteringUnlocksTier2: node.unlocksTier2.slice(0, 6).map((t2Slug) => {
                const t2 = graph.classNodes.get(t2Slug)?.klass;
                return {
                    slug: t2Slug,
                    name: t2?.name ?? t2Slug,
                    role: t2 ? (t2.role2 ? `${t2.role1} / ${t2.role2}` : t2.role1) : '',
                    unlockCostExp: (t2?.tier ?? 2) * EXP_PER_CLASS_TIER,
                };
            }),
            whyMatched: [...evidence].slice(0, 4),
            summary: summarizeText(klass.description, 130),
        };
    };

    const allRanked = [...classScores.entries()]
        .map(([slug, info]) => toHit(slug, info.score, info.evidence))
        .filter((x): x is DiscoveredClassHit => x !== null && x.score > 0)
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    // Discover matching breakthroughs via upgraded search + expanded keywords
    const btScores = new Map<string, { score: number; evidence: Set<string> }>();
    const pushBt = (slug: string, score: number, reason: string) => {
        const prev = btScores.get(slug) ?? { score: 0, evidence: new Set<string>() };
        prev.score += score;
        prev.evidence.add(reason);
        btScores.set(slug, prev);
    };
    for (const hit of searchLyrianCatalog(goalQuery, { types: ['breakthroughs'], limit: 20 })) {
        pushBt(hit.slug, hit.score, `Matches "${goalQuery}"`);
    }
    for (const kw of intent.matchedKeywords) {
        for (const hit of searchLyrianCatalog(kw, { types: ['breakthroughs'], limit: 6 })) {
            if (hit.score >= 30) pushBt(hit.slug, Math.round(hit.score * 0.45), `Related to keyword "${kw}"`);
        }
    }
    // Check reverse ability -> breakthrough link
    for (const abHit of topAbilities) {
        for (const src of abHit.grantedBy) {
            if (src.kind === 'breakthrough') {
                pushBt(src.slug, 35, `Grants matching ability "${abHit.name}"`);
            }
        }
    }
    if (intent.wantsHeavyArmor) pushBt('heavy-armor-training', 30, 'Grants Heavy Armor proficiency');
    if (intent.wantsShield) pushBt('greatshield-training', 20, 'Grants Greatshield proficiency');
    if (intent.matchedKeywords.length > 0) pushBt('elemental-affinity', 18, 'Grants Elemental Mastery pick');

    const breakthroughs = [...btScores.entries()]
        .map(([slug, info]) => {
            const bt = graph.btBySlug.get(slug);
            if (!bt) return null;
            return {
                slug: bt.slug,
                name: bt.name,
                cost: bt.cost,
                score: info.score,
                whyMatched: [...info.evidence].slice(0, 3),
                summary: summarizeText(bt.description, 120),
            };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.score - a.score || a.cost - b.cost || a.name.localeCompare(b.name))
        .slice(0, 8);

    return {
        intent: {
            tokens: intent.tokens,
            matchedKeywords: intent.matchedKeywords,
            matchedFlags: intent.matchedFlags.map((f) => f.label),
        },
        tier1Classes: allRanked.filter((c) => c.tier === 1).slice(0, 8),
        tier2Classes: allRanked.filter((c) => c.tier === 2).slice(0, 10),
        tier3Classes: allRanked.filter((c) => c.tier === 3).slice(0, 6),
        topAbilities,
        breakthroughs,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// RACE / SUBRACE RECOMMENDER & COMPARATOR (PHASE 2)
// ═══════════════════════════════════════════════════════════════════════════

function inferStatPriorities(intent: ParsedGoalIntent, classEntries: PlannerClassEntry[]): {
    mainOrder: LyrianMainStat[];
    subOrder: LyrianSubStat[];
    reasons: string[];
} {
    const graph = getBuildGraph();
    const mainW: Record<LyrianMainStat, number> = { power: 1, focus: 1, agility: 1, toughness: 1 };
    const subW: Record<LyrianSubStat, number> = { fitness: 1, cunning: 1, reason: 1, awareness: 1, presence: 1 };
    const reasons: string[] = [];

    if (intent.wantsHeavyArmor || intent.wantsShield) {
        mainW.toughness += 5; subW.fitness += 4; subW.awareness += 2;
        reasons.push('Toughness boosts HP, Guard, Block, and Saves for frontline play.');
    }
    if (intent.wantsMana) {
        mainW.power += 5; mainW.focus += 3; subW.reason += 4;
        reasons.push('Power raises Max Mana (+1/pt) and damage; Focus boosts Potency & accuracy.');
    }
    if (intent.wantsStealth) {
        mainW.agility += 5; mainW.focus += 3; subW.cunning += 5; subW.awareness += 3;
        reasons.push('Agility boosts Evasion, RP, and Initiative; Cunning powers Stealth & Roguecraft.');
    }
    if (intent.wantsRanged) {
        mainW.focus += 5; mainW.agility += 3; subW.awareness += 4; subW.cunning += 2;
        reasons.push('Focus maximizes ranged accuracy & Potency; Awareness sharpens Perception.');
    }
    if (intent.wantsMelee) {
        mainW.power += 4; mainW.toughness += 2; mainW.agility += 2; subW.fitness += 4;
        reasons.push('Power scales melee damage; Fitness fuels Athletics & grappling.');
    }
    if (intent.wantsCrafting) {
        subW.reason += 5; subW.fitness += 2; subW.presence += 2;
        reasons.push('Reason drives Artifice, Appraise, and Magic checks.');
    }
    if (intent.wantsMounted) {
        subW.fitness += 3; subW.presence += 3; mainW.power += 2;
    }
    if (intent.matchedFlags.some((f) => f.flag === 'isReaction')) {
        mainW.agility += 4;
        reasons.push('Agility gives +1 RP per point for reaction-heavy builds.');
    }
    if (intent.matchedKeywords.includes('healing')) {
        mainW.focus += 3; mainW.power += 3; subW.reason += 3; subW.presence += 2;
    }
    if (intent.matchedKeywords.includes('fear') || /\b(intimidat|face|negotiat|decept|idol|bard)\b/i.test(intent.raw)) {
        subW.presence += 5;
    }

    // Fold actual planned class ability profiles into stat weights
    for (const entry of classEntries) {
        const node = graph.classNodes.get(entry.class) ?? findClassNode(entry.class);
        if (!node) continue;
        for (const { step, ability } of node.stepAbilities) {
            if (step > entry.level) continue;
            if (ability.manaCost !== null && ability.manaCost !== 0) mainW.power += 1;
            if (ability.flags.isReaction) mainW.agility += 1;
            if (ability.flags.isSpell) { mainW.focus += 1; subW.reason += 0.5; }
        }
        const { heartOptions, soulOptions } = lyrianClassStepStatOptions(node.klass);
        if (entry.level >= 4) {
            for (const opt of heartOptions) {
                if (opt in subW) subW[opt as LyrianSubStat] += 0.5;
            }
        }
        if (entry.level >= 6) {
            for (const opt of soulOptions) {
                if (opt in mainW) mainW[opt as LyrianMainStat] += 0.5;
            }
        }
    }

    const mainOrder = (Object.keys(mainW) as LyrianMainStat[])
        .sort((a, b) => mainW[b] - mainW[a] || a.localeCompare(b));
    const subOrder = (Object.keys(subW) as LyrianSubStat[])
        .sort((a, b) => subW[b] - subW[a] || a.localeCompare(b));
    return { mainOrder, subOrder, reasons };
}

function findClassNode(query: string): BuildGraphClassNode | undefined {
    const klass = findLyrianClass(query);
    if (!klass) return undefined;
    return getBuildGraph().classNodes.get(klass.slug);
}

function scoreStatBonuses(
    bonuses: LyrianPrimaryRace['statBonuses'] | LyrianAncestry['statBonuses'],
    mainOrder: LyrianMainStat[],
    subOrder: LyrianSubStat[],
): { delta: number; summary: string; penalties: string[] } {
    if (!Array.isArray(bonuses)) {
        return { delta: bonuses.count * 3, summary: `Choose +1 to ${bonuses.count} stat(s)`, penalties: [] };
    }
    let delta = 0;
    const parts: string[] = [];
    const penalties: string[] = [];
    for (const b of bonuses) {
        const key = b.stat.trim().toLowerCase();
        parts.push(`${b.bonus >= 0 ? '+' : ''}${b.bonus} ${b.stat}`);
        const mainIdx = mainOrder.indexOf(key as LyrianMainStat);
        const subIdx = subOrder.indexOf(key as LyrianSubStat);
        if (b.bonus > 0) {
            if (mainIdx === 0) delta += 5 * b.bonus;
            else if (mainIdx === 1) delta += 3.5 * b.bonus;
            else if (mainIdx >= 0) delta += 2 * b.bonus;
            else if (subIdx === 0) delta += 3 * b.bonus;
            else if (subIdx >= 0) delta += 1.5 * b.bonus;
        } else if (b.bonus < 0) {
            if (mainIdx === 0 || mainIdx === 1) delta += 5 * b.bonus;
            else delta += 2 * b.bonus;
            penalties.push(`${b.bonus} ${b.stat}`);
        }
    }
    return { delta, summary: parts.join(', '), penalties };
}

export interface RaceRecommendation {
    label: string;
    raceSpec: PlannerRaceSpec;
    score: number;
    expBudget: number;
    breakthroughPoolRemaining: number;
    freeGrants: string[];
    discounts: string[];
    statBonusSummary: string;
    traits: string[];
    tradeOffs: string[];
    whyMatched: string[];
}

export function recommendRacesForGoal(
    goalQuery: string,
    options: {
        discovery?: DiscoveryResult;
        planClasses?: PlannerClassEntry[];
        excludeRaces?: string[];
        limit?: number;
    } = {},
): RaceRecommendation[] {
    const catalog = getLyrianCatalog();
    const graph = getBuildGraph();
    const intent = parseGoalIntent(goalQuery);
    const priorities = inferStatPriorities(intent, options.planClasses ?? []);
    const targetClassSlugs = new Set<string>([
        ...(options.planClasses ?? []).map((e) => findLyrianClass(e.class)?.slug ?? normalizedLookup(e.class)),
        ...(options.discovery?.tier1Classes.slice(0, 5).map((c) => c.slug) ?? []),
        ...(options.discovery?.tier2Classes.slice(0, 5).map((c) => c.slug) ?? []),
    ]);
    const excludeSet = new Set((options.excludeRaces ?? []).map((r) => normalizedLookup(r)));
    const recs: RaceRecommendation[] = [];

    const checkFreeGrantMatch = (slug: string, source: string, targetLevel: number, scoreRef: { s: number }, why: string[], grants: string[]) => {
        const klass = findLyrianClass(slug);
        if (!klass) return;
        const saved = klass.tier * EXP_PER_CLASS_TIER + targetLevel * LYRIAN_CLASS_STEP_EXP_COST;
        grants.push(`${klass.name} L${targetLevel} (FREE — saves ${saved} EXP, 1 IP)`);
        if (targetClassSlugs.has(slug)) {
            scoreRef.s += 28;
            why.push(`FREE ${klass.name} L${targetLevel} directly matches build (+${saved} EXP, +1 IP saved!)`);
        } else {
            scoreRef.s += 10;
            why.push(`Bonus FREE ${klass.name} L${targetLevel} from ${source} (0 IP)`);
        }
    };

    // 1. Human (always strong baseline: +100 Bonus EXP, flexible +1/+1)
    if (!excludeSet.has('human')) {
        recs.push({
            label: 'Human',
            raceSpec: { primaryRace: 'human', label: 'Human' },
            score: 18,
            expBudget: 1100,
            breakthroughPoolRemaining: 300,
            freeGrants: [],
            discounts: [],
            statBonusSummary: '+1 any Main & +1 any Sub',
            traits: ['Bonus Weapon Proficiency', 'Bonus Language'],
            tradeOffs: ['No racial ancestry traits'],
            whyMatched: ['+100 Bonus EXP (1,100 Class EXP budget fits an extra ladder step or T2 L1)', 'Flexible +1 Main / +1 Sub hits exact stat breakpoints'],
        });
    }

    // 2. Demon Houses (single house spotlight for grant houses + generic Demon)
    if (!excludeSet.has('demon')) {
        for (const fg of FREE_CLASS_GRANTS.filter((g) => g.match.primaryRace === 'demon' && g.match.demonHouse)) {
            const scoreRef = { s: 10 };
            const why: string[] = [];
            const grants: string[] = [];
            checkFreeGrantMatch(fg.classSlug, fg.sourceLabel, fg.targetLevel, scoreRef, why, grants);
            const clanNote = intent.wantsStealth ? 'Saboteurs clan (+5 skills or weapon)' : intent.wantsMana ? 'Aerial Mages / Magical Artillery clan' : 'Clan perk (+5 skills OR 1 weapon)';
            recs.push({
                label: `Demon (${fg.sourceLabel})`,
                raceSpec: { primaryRace: 'demon', demonHouse: fg.match.demonHouse, label: `Demon (${fg.sourceLabel})` },
                score: scoreRef.s + 4,
                expBudget: 1000,
                breakthroughPoolRemaining: 300,
                freeGrants: grants,
                discounts: [],
                statBonusSummary: 'Choose Demon Clan (+5 skills or weapon)',
                traits: [clanNote],
                tradeOffs: ['Can add 2nd House via Mixed House (100-EXP BT in Step 3)'],
                whyMatched: why.length > 0 ? why : [`${fg.sourceLabel} grants a free class and flexible clan perk.`],
            });
        }
    }

    // 3. All 44 Ancestries across Chimera / Fae / Youkai
    for (const anc of catalog.ancestries) {
        if (excludeSet.has(normalizedLookup(anc.slug)) || excludeSet.has(normalizedLookup(anc.primaryRace))) continue;
        const primary = findLyrianPrimaryRace(anc.primaryRace);
        const primaryStat = primary ? scoreStatBonuses(primary.statBonuses, priorities.mainOrder, priorities.subOrder) : { delta: 0, summary: '', penalties: [] };
        const ancStat = scoreStatBonuses(anc.statBonuses, priorities.mainOrder, priorities.subOrder);
        const scoreRef = { s: primaryStat.delta + ancStat.delta };
        const why: string[] = [];
        const grants: string[] = [];
        const discounts: string[] = [];
        const tradeOffs: string[] = [];

        if (primaryStat.penalties.length > 0) tradeOffs.push(`Primary penalty: ${primaryStat.penalties.join(', ')}`);
        if (ancStat.penalties.length > 0) tradeOffs.push(`Ancestry penalty: ${ancStat.penalties.join(', ')}`);

        for (const fg of FREE_CLASS_GRANTS) {
            if (fg.match.ancestry === anc.slug) {
                checkFreeGrantMatch(fg.classSlug, fg.sourceLabel, fg.targetLevel, scoreRef, why, grants);
            }
        }
        for (const disc of CLASS_UNLOCK_DISCOUNTS) {
            if (disc.ancestry === anc.slug) {
                const k = findLyrianClass(disc.classSlug);
                discounts.push(`${k?.name ?? disc.classSlug}: -${disc.expDiscount} EXP${disc.waivesRequirements ? ', reqs waived' : ''}`);
                if (targetClassSlugs.has(disc.classSlug)) {
                    scoreRef.s += 24;
                    why.push(`${disc.sourceLabel}: -${disc.expDiscount} EXP & waived prereqs for ${k?.name ?? disc.classSlug}`);
                } else {
                    scoreRef.s += 8;
                }
            }
        }

        // Trait keyword & text synergy
        const traits = graph.ancestryTraits.get(anc.slug) ?? [];
        for (const tr of traits) {
            const matchedKws = tr.keywords.filter((k) => intent.matchedKeywords.includes(k));
            if (matchedKws.length > 0) {
                scoreRef.s += 8 * matchedKws.length;
                why.push(`Trait "${tr.name}" matches keyword(s): ${matchedKws.join(', ')}`);
            }
            const nameLower = tr.name.toLowerCase();
            if (intent.tokens.some((t) => t.length >= 3 && nameLower.includes(t))) {
                scoreRef.s += 6;
                why.push(`Trait "${tr.name}" fits theme`);
            }
        }
        if (anc.slug === 'ryujin' && intent.wantsMana) {
            scoreRef.s += 10;
            why.push('Ryujin grants starting Elemental Mastery pick');
        }
        const genderLock = getCanonGenderLock({ ancestry: anc.slug, breakthroughSlugs: [] });
        if (genderLock) {
            tradeOffs.push(`Canon gender lock: ${genderLock.lockedGender}`);
        }
        if (why.length === 0 && scoreRef.s > 0) {
            why.push(`Stat bonuses align: ${[primaryStat.summary, ancStat.summary].filter(Boolean).join(' / ')}`);
        }

        recs.push({
            label: `${anc.name} (${primary?.name ?? anc.primaryRace})`,
            raceSpec: { primaryRace: anc.primaryRace.toLowerCase(), ancestry: anc.slug, label: anc.name },
            score: Math.round(scoreRef.s * 10) / 10,
            expBudget: 1000,
            breakthroughPoolRemaining: 300,
            freeGrants: grants,
            discounts,
            statBonusSummary: [primaryStat.summary, ancStat.summary].filter(Boolean).join(' | '),
            traits: traits.map((t) => t.name),
            tradeOffs,
            whyMatched: why.slice(0, 4),
        });
    }

    // 4. Hybrid callout note when relevant
    if (!excludeSet.has('humanchimera') && !excludeSet.has('human-chimera')) {
        recs.push({
            label: 'Human-Chimera Hybrid',
            raceSpec: { hybridType: 'human-chimera', primaryRace: 'human', label: 'Human-Chimera Hybrid' },
            score: 8,
            expBudget: 1000,
            breakthroughPoolRemaining: 100,
            freeGrants: [],
            discounts: [],
            statBonusSummary: 'Human +1/+1 & weapon prof + Chimera ancestry traits',
            traits: ['Combines Human picks with any Chimera ancestry'],
            tradeOffs: ['Auto-locks 200-EXP BT in Step 3', 'Forfeits Human +100 Bonus EXP'],
            whyMatched: ['Best when a Chimera ancestry trait matters more than +100 EXP'],
        });
    }

    return recs
        .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
        .slice(0, options.limit ?? 6);
}

export function compareRacesForBuild(
    raceSpecs: PlannerRaceSpec[],
    planClasses: PlannerClassEntry[],
    callbacks: PlannerClassEvalCallbacks,
) {
    return raceSpecs.slice(0, 4).map((spec) => {
        const evalRes = callbacks.evaluateSplit(planClasses, spec);
        const primary = spec.primaryRace ? findLyrianPrimaryRace(spec.primaryRace) : undefined;
        const anc = (spec.ancestry ?? spec.subrace) ? findLyrianAncestry((spec.ancestry ?? spec.subrace) as string) : undefined;
        const resolvedPrimary = primary ?? (anc ? findLyrianPrimaryRace(anc.primaryRace) : undefined);
        const btLocked = spec.hybridType
            ? (HYBRID_RACES.find((h) => h.id === spec.hybridType)?.btCost ?? 200)
            : (spec.demonHouse && spec.demonHouse2 && spec.demonHouse !== spec.demonHouse2 ? MIXED_HOUSE_BT_COST : 0);
        const resolvedRaceSlug = (resolvedPrimary?.slug ?? spec.primaryRace ?? '').toLowerCase();
        const resolvedAncSlug = (anc?.slug ?? spec.ancestry ?? spec.subrace ?? '').toLowerCase();
        const resolvedHouses = [spec.demonHouse, spec.demonHouse2]
            .filter((h): h is string => Boolean(h))
            .map((h) => h.toLowerCase());
        const matchedFreeGrants = FREE_CLASS_GRANTS
            .filter((g) => {
                if (g.match.primaryRace && g.match.primaryRace !== resolvedRaceSlug) return false;
                if (g.match.ancestry && g.match.ancestry !== resolvedAncSlug) return false;
                if (g.match.demonHouse && !resolvedHouses.includes(g.match.demonHouse)) return false;
                return true;
            })
            .map((g) => `${findLyrianClass(g.classSlug)?.name ?? g.classSlug} L${g.targetLevel}`);

        return {
            label: spec.label ?? [resolvedPrimary?.name ?? spec.primaryRace, anc?.name ?? spec.ancestry].filter(Boolean).join(' — '),
            raceSpec: spec,
            feasible: evalRes.feasible,
            expBudget: evalRes.summary.expBudget,
            totalExpNet: evalRes.summary.totalExpNet,
            expRemaining: evalRes.summary.expRemaining,
            overExpBy: evalRes.summary.overExpBy,
            ipUsed: evalRes.summary.ipUsed,
            ipRemaining: evalRes.summary.ipRemaining,
            projectedSpiritCore: evalRes.summary.projectedSpiritCore,
            breakthroughPoolRemaining: Math.max(0, 300 - btLocked),
            freeGrants: matchedFreeGrants,
            bonusSkillPoints: evalRes.summary.bonusSkillPointsFromClasses,
            statBonuses: {
                primary: resolvedPrimary?.statBonuses ?? null,
                ancestry: anc?.statBonuses ?? null,
            },
            traits: anc ? (getBuildGraph().ancestryTraits.get(anc.slug)?.map((t) => t.name) ?? []) : [],
        };
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION-ECONOMY, EXCLUSIVITY & PROFICIENCY HEALTH CHECKS (PHASE 2)
// ═══════════════════════════════════════════════════════════════════════════

export interface ActionEconomyReport {
    counts: {
        totalAbilities: number;
        apActives: number;
        rpReactions: number;
        manaSpells: number;
        passives: number;
        rapid: number;
        encounterStart: number;
        downed: number;
        stances: number;
        songs: number;
        transformations: number;
        upkeep: number;
        concentration: number;
        secretArts: number;
        esotericArts: number;
        miracles: number;
    };
    warnings: string[];
    strengths: string[];
}

export function analyzeActionEconomy(
    classEntries: PlannerClassEntry[],
    extraBreakthroughSlugs: string[] = [],
): ActionEconomyReport {
    const graph = getBuildGraph();
    const seen = new Set<string>();
    const abilities: LyrianTrueAbility[] = [];

    for (const entry of classEntries) {
        const node = findClassNode(entry.class);
        if (!node) continue;
        for (const { step, ability } of node.stepAbilities) {
            if (step <= entry.level && !seen.has(ability.slug)) {
                seen.add(ability.slug);
                abilities.push(ability);
            }
        }
    }
    for (const btSlug of extraBreakthroughSlugs) {
        const bt = graph.btBySlug.get(btSlug) ?? findLyrianBreakthrough(btSlug);
        if (!bt?.abilityId) continue;
        const ab = findLyrianAbility(bt.abilityId);
        if (ab && !seen.has(ab.slug)) {
            seen.add(ab.slug);
            abilities.push(ab);
        }
    }

    const counts = {
        totalAbilities: abilities.length,
        apActives: 0,
        rpReactions: 0,
        manaSpells: 0,
        passives: 0,
        rapid: 0,
        encounterStart: 0,
        downed: 0,
        stances: 0,
        songs: 0,
        transformations: 0,
        upkeep: 0,
        concentration: 0,
        secretArts: 0,
        esotericArts: 0,
        miracles: 0,
    };

    for (const ab of abilities) {
        const hasAp = ab.apCost !== null && ab.apCost !== 0 && `${ab.apCost}`.trim() !== '';
        const hasRp = ab.rpCost !== null && ab.rpCost !== 0 && `${ab.rpCost}`.trim() !== '';
        const hasMana = ab.manaCost !== null && ab.manaCost !== 0 && `${ab.manaCost}`.trim() !== '';

        if (ab.flags.isReaction) counts.rpReactions += 1;
        else if (hasAp) counts.apActives += 1;
        else if (!hasRp && !hasMana) counts.passives += 1;

        if (hasMana || ab.flags.isSpell) counts.manaSpells += 1;
        if (ab.flags.isRapid || ab.flags.isHalfRapid) counts.rapid += 1;
        if (ab.flags.isStance) counts.stances += 1;
        if (ab.flags.isSong) counts.songs += 1;
        if (ab.flags.isTransformation) counts.transformations += 1;
        if (ab.flags.hasUpkeep) counts.upkeep += 1;
        if (ab.flags.isSecretArt) counts.secretArts += 1;
        if (ab.flags.isEsotericArt) counts.esotericArts += 1;
        if (ab.flags.isMiracle) counts.miracles += 1;

        const kws = new Set(ab.keywords.map(getBaseKeywordSlug));
        if (kws.has('encounter-start')) counts.encounterStart += 1;
        if (kws.has('downed')) counts.downed += 1;
        if (kws.has('concentration')) counts.concentration += 1;
    }

    const warnings: string[] = [];
    const strengths: string[] = [];
    if (counts.totalAbilities > 0 && counts.rpReactions === 0) {
        warnings.push('No class RP reactions yet — you will rely on generic Block/Dodge unless you dip or pick a reaction ability.');
    }
    if (counts.stances >= 2) {
        warnings.push(`${counts.stances} Stances unlocked — you can typically maintain only one Stance at a time.`);
    }
    if (counts.songs >= 2) {
        warnings.push(`${counts.songs} Songs unlocked — watch action/exclusivity overlap.`);
    }
    if (counts.transformations >= 2) {
        warnings.push(`${counts.transformations} Transformations unlocked — check whether they can stack.`);
    }
    if (counts.concentration >= 2) {
        warnings.push(`${counts.concentration} Concentration abilities — only one Concentration effect stays active at once.`);
    }
    if (counts.upkeep >= 2) {
        warnings.push(`${counts.upkeep} Upkeep abilities — plan Mana/AP economy to sustain them.`);
    }
    if (counts.rpReactions >= 2) strengths.push(`Strong reaction suite (${counts.rpReactions} RP reactions).`);
    if (counts.encounterStart >= 1) strengths.push(`${counts.encounterStart} Encounter Start ability(s) for Round-0 tempo.`);
    if (counts.rapid >= 1) strengths.push(`${counts.rapid} Rapid/Half-Rapid option(s) for tight AP turns.`);
    if (counts.downed >= 1) strengths.push(`Includes ${counts.downed} Downed-usable action(s).`);

    return { counts, warnings, strengths };
}

export interface ProficiencyReport {
    fixed: string[];
    overlaps: Array<{ proficiency: string; sources: string[] }>;
    pendingPicks: Array<{ source: string; label: string; options: readonly string[] }>;
    armorCoverage: string[];
    weaponCoverage: string[];
    gaps: string[];
}

export function analyzeProficiencies(
    classEntries: PlannerClassEntry[],
    draft: PlannerDraftSnapshot,
    intent?: ParsedGoalIntent,
    extraBreakthroughSlugs: string[] = [],
): ProficiencyReport {
    const owners = new Map<string, string[]>();
    const pendingPicks: Array<{ source: string; label: string; options: readonly string[] }> = [];

    const addFixed = (label: string, source: string) => {
        const canon = canonProficiencyLabel(label);
        const list = owners.get(canon) ?? [];
        list.push(source);
        owners.set(canon, list);
    };

    const primary = draft.primaryRace ? findLyrianPrimaryRace(draft.primaryRace) : undefined;
    for (const p of primary?.proficiencies ?? []) {
        if (!/choose|any|common/i.test(p)) addFixed(p, primary?.name ?? 'Race');
    }
    if (draft.primaryRace === 'human' || draft.hybridType === 'human-chimera') {
        pendingPicks.push({ source: 'Human', label: '1 common weapon group', options: COMMON_WEAPON_GROUPS });
    }
    if (draft.primaryRace === 'demon' && !draft.hasDemonClanSkills) {
        pendingPicks.push({ source: 'Demon Clan', label: 'weapon perk (or take +5 skills instead)', options: COMMON_WEAPON_GROUPS });
    }

    for (const entry of classEntries) {
        const klass = findLyrianClass(entry.class);
        if (!klass) continue;
        const spec = CLASS_KA_PROFICIENCIES[klass.slug];
        if (!spec) continue;
        for (const f of spec.fixed ?? []) addFixed(f, klass.name);
        if (spec.blanket) addFixed(spec.blanket, klass.name);
        for (const pick of spec.picks ?? []) {
            pendingPicks.push({ source: klass.name, label: pick.label, options: pick.options });
        }
        if (entry.level >= 4 && spec.heartPick) {
            pendingPicks.push({ source: `${klass.name} (Step 4 Heart)`, label: spec.heartPick.label, options: spec.heartPick.options });
        }
    }

    for (const btSlug of [...draft.ownedBreakthroughSlugs, ...extraBreakthroughSlugs]) {
        const fixed = TRAINING_BT_FIXED_PROF[btSlug];
        if (fixed) {
            for (const f of fixed) addFixed(f, btSlug);
        }
    }

    const fixedList = [...owners.keys()].sort();
    const overlaps = [...owners.entries()]
        .filter(([, srcs]) => srcs.length > 1)
        .map(([proficiency, sources]) => ({ proficiency, sources }));
    const armorCoverage = fixedList.filter((p) => /armor|shield/i.test(p));
    const weaponCoverage = fixedList.filter((p) => !/armor|shield/i.test(p));
    const gaps: string[] = [];
    if (armorCoverage.length === 0 && (intent?.wantsMelee || intent?.wantsHeavyArmor)) {
        gaps.push('No armor or shield proficiency granted — consider Light/Medium/Heavy Armor Training BT or a class dip.');
    }
    if (weaponCoverage.length === 0 && (intent?.wantsMelee || intent?.wantsRanged) && pendingPicks.length === 0) {
        gaps.push('No weapon group proficiency granted — consider Weapon Training BT.');
    }

    return { fixed: fixedList, overlaps, pendingPicks, armorCoverage, weaponCoverage, gaps };
}

// ═══════════════════════════════════════════════════════════════════════════
// JOINT STAT ARRAY, BONUS PICKS & DERIVED STATS PREVIEW (PHASE 3)
// ═══════════════════════════════════════════════════════════════════════════

export interface RecommendedStatsPlan {
    baseMainStats: Record<LyrianMainStat, number>;
    baseSubStats: Record<LyrianSubStat, number>;
    bonusPicks: Array<{ source: string; stat: string; bonus: number }>;
    projectedFinalStats: Record<LyrianMainStat | LyrianSubStat, number>;
    derivedPreview: LyrianDerivedStats;
    reasons: string[];
}

export function recommendStatsAndDerived(
    goalQuery: string,
    classEntries: PlannerClassEntry[],
    draft: PlannerDraftSnapshot,
    spiritCore: number,
    breakthroughSlugs: string[] = [],
): RecommendedStatsPlan {
    const intent = parseGoalIntent(goalQuery);
    const { mainOrder, subOrder, reasons } = inferStatPriorities(intent, classEntries);

    const baseMainStats: Record<LyrianMainStat, number> = { power: 3, focus: 3, agility: 3, toughness: 3 };
    mainOrder.forEach((stat, idx) => { baseMainStats[stat] = LYRIAN_MAIN_STAT_ARRAY[idx] ?? 3; });

    const baseSubStats: Record<LyrianSubStat, number> = { fitness: 1, cunning: 1, reason: 1, awareness: 1, presence: 1 };
    subOrder.forEach((stat, idx) => { baseSubStats[stat] = LYRIAN_SUB_STAT_ARRAY[idx] ?? 1; });

    const bonusPicks: Array<{ source: string; stat: string; bonus: number }> = [];
    const totals: Record<LyrianMainStat | LyrianSubStat, number> = { ...baseMainStats, ...baseSubStats };

    const applyBonus = (source: string, stat: string, bonus: number) => {
        const key = stat.trim().toLowerCase() as LyrianMainStat | LyrianSubStat;
        if (!(key in totals)) return;
        totals[key] += bonus;
        bonusPicks.push({ source, stat: key, bonus });
    };

    // Race / ancestry fixed bonuses
    const primary = draft.primaryRace ? findLyrianPrimaryRace(draft.primaryRace) : undefined;
    if (primary && Array.isArray(primary.statBonuses)) {
        for (const b of primary.statBonuses) applyBonus(primary.name, b.stat, b.bonus);
    }
    const anc = draft.ancestry ? findLyrianAncestry(draft.ancestry) : undefined;
    if (anc && Array.isArray(anc.statBonuses)) {
        for (const b of anc.statBonuses) applyBonus(anc.name, b.stat, b.bonus);
    }

    // Joint Human / Human-Chimera +1 Main / +1 Sub pick
    if (draft.primaryRace === 'human' || draft.hybridType === 'human-chimera') {
        applyBonus('Human (+1 Main)', mainOrder[0], 1);
        applyBonus('Human (+1 Sub)', subOrder[0], 1);
    }

    // Class Step 4 Heart (+1 Sub) & Step 6 Soul (+1 Main) picks
    for (const entry of classEntries) {
        const klass = findLyrianClass(entry.class);
        if (!klass) continue;
        const { heartOptions, soulOptions } = lyrianClassStepStatOptions(klass);
        if (entry.level >= 4 && heartOptions.length > 0) {
            const bestSub = subOrder.find((s) => heartOptions.map((o) => o.toLowerCase()).includes(s)) ?? (heartOptions[0].toLowerCase() as LyrianSubStat);
            applyBonus(`${klass.name} Step 4 Heart`, bestSub, 1);
        }
        if (entry.level >= 6 && soulOptions.length > 0) {
            const bestMain = mainOrder.find((m) => soulOptions.map((o) => o.toLowerCase()).includes(m)) ?? (soulOptions[0].toLowerCase() as LyrianMainStat);
            applyBonus(`${klass.name} Step 6 Soul`, bestMain, 1);
        }
    }

    // Joint Stat Training BT picks
    const allBts = [...draft.ownedBreakthroughSlugs, ...breakthroughSlugs];
    for (const slug of allBts) {
        if (slug === 'primary-stat-training') applyBonus('Primary Stat Training BT', mainOrder[0], 1);
        else if (slug === 'secondary-stat-training') applyBonus('Secondary Stat Training BT', subOrder[0], 1);
        else if (slug === 'universal-training') {
            applyBonus('Universal Training BT', mainOrder[0], 1);
            applyBonus('Universal Training BT', subOrder[0], 1);
        }
    }

    // Key Ability flat derived passives (+HP / +Mana / +Burden)
    let hpBonus = 0;
    let manaBonus = 0;
    let burdenBonus = 0;
    for (const entry of classEntries) {
        const klass = findLyrianClass(entry.class);
        const p = klass ? CLASS_KA_PASSIVES[klass.slug] : undefined;
        if (!p) continue;
        hpBonus += p.hp ?? 0;
        manaBonus += p.mana ?? 0;
        burdenBonus += p.burden ?? 0;
    }

    const baseDerived = computeLyrianDerivedStats({
        power: totals.power,
        focus: totals.focus,
        agility: totals.agility,
        toughness: totals.toughness,
        fitness: totals.fitness,
        cunning: totals.cunning,
        reason: totals.reason,
        awareness: totals.awareness,
        presence: totals.presence,
        spiritCore,
        baseBurdenLimit: 10 + burdenBonus,
    });

    const derivedPreview: LyrianDerivedStats = {
        ...baseDerived,
        maxHp: baseDerived.maxHp + hpBonus,
        maxMana: baseDerived.maxMana + manaBonus,
    };

    return {
        baseMainStats,
        baseSubStats,
        bonusPicks,
        projectedFinalStats: totals,
        derivedPreview,
        reasons: reasons.slice(0, 4),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// STEP 3 BREAKTHROUGH BUNDLE OPTIMIZER (PHASE 3)
// ═══════════════════════════════════════════════════════════════════════════

export interface BreakthroughBundlePlan {
    poolBudget: number;
    lockedCost: number;
    poolRemainingAfterRecommended: number;
    humanSpilloverNote?: string;
    recommended: Array<{
        slug: string;
        name: string;
        cost: number;
        spiritCoreImpact: number;
        reason: string;
        choiceHint?: string;
    }>;
    alternates: Array<{ slug: string; name: string; cost: number; reason: string }>;
}

export function recommendBreakthroughBundle(
    goalQuery: string,
    draft: PlannerDraftSnapshot,
    profs: ProficiencyReport,
): BreakthroughBundlePlan {
    const graph = getBuildGraph();
    const intent = parseGoalIntent(goalQuery);
    const owned = new Set(draft.ownedBreakthroughSlugs);
    const lockedCost = 300 - draft.breakthroughPoolRemaining;
    let budgetLeft = Math.max(0, draft.breakthroughPoolRemaining);

    const candidates: Array<{ bt: LyrianBreakthrough; score: number; reason: string; choiceHint?: string }> = [];

    const consider = (slug: string, score: number, reason: string, choiceHint?: string) => {
        if (owned.has(slug)) return;
        const bt = graph.btBySlug.get(slug);
        if (!bt || bt.cost <= 0) return;
        // Skip restricted racial BTs that don't match draft
        if (/\(spiderfolk\)/i.test(bt.name) && draft.ancestry !== 'spiderfolk') return;
        if (/\(slimefolk\)/i.test(bt.name) && draft.ancestry !== 'slimefolk') return;
        if (/\(demon\)/i.test(bt.name) && draft.primaryRace !== 'demon') return;
        if (/\(human\)/i.test(bt.name) && draft.primaryRace !== 'human') return;
        if (/\(fae\)/i.test(bt.name) && draft.primaryRace !== 'fae') return;
        if (bt.requirements && /restricted|race|ancestry/i.test(bt.requirements) && !draft.primaryRace) return;
        if (candidates.some((c) => c.bt.slug === slug)) return;
        candidates.push({ bt, score, reason, choiceHint });
    };

    if (intent.wantsHeavyArmor && !profs.fixed.includes('Heavy Armor')) {
        consider('heavy-armor-training', 30, 'Unlocks Heavy Armor proficiency without spending a class dip.');
    }
    if (intent.wantsShield && !profs.fixed.includes('Greatshields')) {
        consider('greatshield-training', 22, 'Unlocks Greatshield (+1 Guard, Block 8) proficiency.');
    }
    if (intent.matchedKeywords.length > 0 && intent.wantsMana) {
        consider('elemental-affinity', 28, `Grants Elemental Mastery for your ${intent.matchedKeywords[0]} abilities.`, `Pick "${intent.matchedKeywords[0]}" if selectable`);
    }
    if (intent.matchedKeywords.includes('holy') || intent.matchedKeywords.includes('miracle')) {
        consider('divine-s-chosen', 24, 'Aligns your build with a patron Divine damage type.');
    }
    consider('universal-training', 26, '+1 Main Stat, +1 Sub Stat, AND +5 Skill Points — strong value for any build.');
    consider('primary-stat-training', 22, '+1 to your top Main Stat for immediate combat/derived scaling.');
    consider('secondary-stat-training', 16, '+1 to your top Sub Stat.');
    consider('skill-training', 14, '+1 skill point (or +2 expertise) for key out-of-combat checks.');
    if (!draft.hasRichParents) {
        consider('rich-parents', 20, 'Doubles starting Clim from 3,000 to 6,000 for upgraded gear & mods.');
    }
    if (intent.wantsRanged || intent.wantsMelee) {
        consider('weapon-training', 15, 'Adds a missing common weapon group proficiency.');
    }

    // Add catalog-matched goal breakthroughs
    for (const hit of searchLyrianCatalog(goalQuery, { types: ['breakthroughs'], limit: 10 })) {
        if (hit.score >= 30) {
            consider(hit.slug, Math.round(hit.score * 0.4), `Matches "${goalQuery}"`);
        }
    }

    candidates.sort((a, b) => b.score - a.score || a.bt.cost - b.bt.cost);

    const recommended: BreakthroughBundlePlan['recommended'] = [];
    const alternates: BreakthroughBundlePlan['alternates'] = [];

    for (const c of candidates) {
        const spec = BREAKTHROUGH_CHOICE_SPECS[c.bt.slug];
        if (c.bt.cost <= budgetLeft) {
            budgetLeft -= c.bt.cost;
            recommended.push({
                slug: c.bt.slug,
                name: c.bt.name,
                cost: c.bt.cost,
                spiritCoreImpact: 0,
                reason: c.reason,
                ...(c.choiceHint ?? spec?.label ? { choiceHint: c.choiceHint ?? spec?.label } : {}),
            });
        } else if (alternates.length < 4) {
            alternates.push({ slug: c.bt.slug, name: c.bt.name, cost: c.bt.cost, reason: c.reason });
        }
    }

    return {
        poolBudget: 300,
        lockedCost: Math.max(0, lockedCost),
        poolRemainingAfterRecommended: budgetLeft,
        ...(draft.isHumanBonusActive ? {
            humanSpilloverNote: 'Human +100 Bonus EXP can cover a 400-EXP Step 3 combo (+100 SC), or stay in Step 4 for classes (+100 SC).',
        } : {}),
        recommended,
        alternates,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// CHOICE-SLOT, SKILL/EXPERTISE & STARTER EQUIPMENT PLANNERS (PHASE 4)
// ═══════════════════════════════════════════════════════════════════════════

export interface ChoiceSlotRecommendations {
    weaponProficiencyPicks: Array<{ source: string; suggested: string[]; note: string }>;
    demonClanPerk?: { recommend: 'weapon' | 'skills'; reason: string };
    elementalPicks: string[];
    divineSuggestion?: { name: string; damageType: string; reason: string };
}

export function recommendChoiceSlots(
    goalQuery: string,
    classEntries: PlannerClassEntry[],
    draft: PlannerDraftSnapshot,
    profs: ProficiencyReport,
): ChoiceSlotRecommendations {
    const intent = parseGoalIntent(goalQuery);
    const alreadyOwned = new Set(profs.fixed.map((p) => p.toLowerCase()));
    const picks: ChoiceSlotRecommendations['weaponProficiencyPicks'] = [];

    const preferredOrder = intent.wantsRanged
        ? [...COMMON_RANGED_GROUPS, ...COMMON_MELEE_GROUPS]
        : [...COMMON_MELEE_GROUPS, ...COMMON_RANGED_GROUPS];

    for (const p of profs.pendingPicks) {
        const filtered = p.options.filter((o) => !alreadyOwned.has(o.toLowerCase()));
        const ranked = filtered.sort((a, b) => {
            const ia = preferredOrder.indexOf(a as (typeof COMMON_WEAPON_GROUPS)[number]);
            const ib = preferredOrder.indexOf(b as (typeof COMMON_WEAPON_GROUPS)[number]);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
        picks.push({
            source: p.source,
            suggested: ranked.slice(0, p.source === 'Fighter' ? 5 : 3),
            note: `${p.label} — prioritized without duplicating owned proficiencies.`,
        });
    }

    let demonClanPerk: ChoiceSlotRecommendations['demonClanPerk'];
    if (draft.primaryRace === 'demon') {
        const needsWeapon = profs.weaponCoverage.length === 0 && (intent.wantsMelee || intent.wantsRanged);
        demonClanPerk = needsWeapon
            ? { recommend: 'weapon', reason: 'Your current classes do not grant a weapon group — take the weapon perk.' }
            : { recommend: 'skills', reason: 'Your class kit already covers weapons — +5 starting Skill Points is higher value.' };
    }

    const elemSet = new Set<string>();
    for (const kw of intent.matchedKeywords) {
        if ((SELECTABLE_ELEMENTS as readonly string[]).includes(kw)) elemSet.add(kw);
        if (draft.ancestry === 'ryujin' && (RYUJIN_ELEMENTS as readonly string[]).includes(kw)) elemSet.add(kw);
    }
    for (const entry of classEntries) {
        const k = findLyrianClass(entry.class);
        if (k && CLASS_KA_FIXED_ELEMENT[k.slug]) elemSet.add(CLASS_KA_FIXED_ELEMENT[k.slug]);
    }
    const elementalPicks = [...elemSet].slice(0, 3);

    let divineSuggestion: ChoiceSlotRecommendations['divineSuggestion'];
    if (elementalPicks.length > 0 || intent.matchedKeywords.includes('holy') || intent.matchedKeywords.includes('miracle')) {
        const match = DIVINE_CHOICES.find((d) => elementalPicks.includes(d.damageType.toLowerCase()))
            ?? DIVINE_CHOICES.find((d) => d.name === 'Kari');
        if (match) {
            divineSuggestion = {
                name: match.name,
                damageType: match.damageType,
                reason: `Matches build element/damage theme (${match.damageType}).`,
            };
        }
    }

    return {
        weaponProficiencyPicks: picks,
        ...(demonClanPerk ? { demonClanPerk } : {}),
        elementalPicks,
        ...(divineSuggestion ? { divineSuggestion } : {}),
    };
}

export interface SkillsExpertisePlan {
    totalSkillPoints: number;
    sources: {
        base: number;
        fromClassStep2: number;
        fromClassKeyAbilities: number;
        fromDemonClan: number;
        fromBreakthroughs: number;
    };
    skillCap: number | null;
    suggestedSkills: Array<{ skill: string; subStat: string; points: number; reason: string }>;
    suggestedExpertises: Array<{ skill: string; topic: string; points: number; skillPointCost: number }>;
}

const EXPERTISE_TOPICS: Readonly<Record<string, string>> = {
    athletics: 'Grappling / Climbing',
    stealth: 'Urban / Shadow Concealment',
    roguecraft: 'Lockpicking / Traps',
    perception: 'Spotting Ambushes',
    medicine: 'Field First Aid',
    magic: 'Spellcraft / Arcana',
    riding: 'Mounted Maneuvers',
    intimidation: 'Combat Presence',
    negotiation: 'Merchant Haggling',
    survival: 'Tracking',
};

export function recommendSkillsAndExpertises(
    goalQuery: string,
    classEntries: PlannerClassEntry[],
    draft: PlannerDraftSnapshot,
    subStats: Record<LyrianSubStat, number>,
    spiritCore: number,
    breakthroughSlugs: string[] = [],
): SkillsExpertisePlan {
    const intent = parseGoalIntent(goalQuery);
    let fromClassStep2 = 0;
    let fromClassKeyAbilities = 0;
    const fixedAllocations = new Map<string, number>();

    for (const entry of classEntries) {
        const klass = findLyrianClass(entry.class);
        if (!klass) continue;
        if (entry.level >= 2) fromClassStep2 += 5;
        for (const grant of CLASS_KA_SKILL_GRANTS[klass.slug] ?? []) {
            fromClassKeyAbilities += grant.points;
            if (grant.fixedSkills && grant.fixedSkills.length === 1) {
                const s = grant.fixedSkills[0];
                fixedAllocations.set(s, (fixedAllocations.get(s) ?? 0) + grant.points);
            }
        }
    }
    const fromDemonClan = draft.hasDemonClanSkills ? 5 : 0;
    const allBts = [...draft.ownedBreakthroughSlugs, ...breakthroughSlugs];
    const fromBreakthroughs = allBts.reduce((sum, slug) => {
        if (slug === 'universal-training') return sum + 5;
        if (slug === 'skill-training') return sum + 1;
        return sum;
    }, 0);

    const totalSkillPoints = 10 + fromClassStep2 + fromClassKeyAbilities + fromDemonClan + fromBreakthroughs;
    const mainCap = getSkillCap('main', spiritCore).skillPoints ?? 15;

    // Score main skills by sub-stat + goal intent
    const ranked = (LYRIAN_MAIN_SKILLS as readonly string[]).map((skill) => {
        const subStat = LYRIAN_MAIN_SKILL_SUBSTAT[skill as keyof typeof LYRIAN_MAIN_SKILL_SUBSTAT] as LyrianSubStat;
        let score = (subStats[subStat] ?? 1) * 2;
        if (fixedAllocations.has(skill)) score += 6;
        if (intent.wantsStealth && (skill === 'stealth' || skill === 'roguecraft' || skill === 'perception')) score += 10;
        if ((intent.wantsMelee || intent.wantsHeavyArmor) && (skill === 'athletics' || skill === 'intimidation')) score += 8;
        if (intent.wantsMana && (skill === 'magic' || skill === 'linguistics' || skill === 'history')) score += 9;
        if (intent.wantsRanged && (skill === 'perception' || skill === 'survival' || skill === 'stealth')) score += 8;
        if (intent.wantsMounted && (skill === 'riding' || skill === 'animal_husbandry')) score += 12;
        if (intent.matchedKeywords.includes('healing') && (skill === 'medicine' || skill === 'religion')) score += 10;
        if (intent.wantsCrafting && (skill === 'appraise' || skill === 'magic')) score += 6;
        if (/\b(grappl|athlet)/i.test(intent.raw) && skill === 'athletics') score += 12;
        if (/\b(intimidat)/i.test(intent.raw) && skill === 'intimidation') score += 12;
        return { skill, subStat, score };
    }).sort((a, b) => b.score - a.score || a.skill.localeCompare(b.skill));

    // Reserve 2 skill points (4 expertise pts) if pool >= 10 for a crisp expertise split
    const expertiseReserve = totalSkillPoints >= 10 ? 2 : 0;
    let poolLeft = totalSkillPoints - expertiseReserve;
    const suggestedSkills: SkillsExpertisePlan['suggestedSkills'] = [];

    for (const r of ranked.slice(0, 5)) {
        if (poolLeft <= 0) break;
        const alloc = Math.min(mainCap, poolLeft, fixedAllocations.get(r.skill) ? Math.max(5, Math.ceil(poolLeft * 0.45)) : Math.max(2, Math.ceil(poolLeft * 0.4)));
        if (alloc <= 0) continue;
        poolLeft -= alloc;
        suggestedSkills.push({
            skill: r.skill,
            subStat: r.subStat,
            points: alloc,
            reason: fixedAllocations.has(r.skill)
                ? `Class KA grant + high ${r.subStat} (${subStats[r.subStat]}).`
                : `Synergizes with ${r.subStat} (${subStats[r.subStat]}) and build theme.`,
        });
    }
    if (poolLeft > 0 && suggestedSkills.length > 0) {
        const first = suggestedSkills[0];
        const add = Math.min(poolLeft, mainCap - first.points);
        first.points += add;
    }

    const suggestedExpertises: SkillsExpertisePlan['suggestedExpertises'] = [];
    if (expertiseReserve > 0 && suggestedSkills.length > 0) {
        const top = suggestedSkills[0];
        suggestedExpertises.push({
            skill: top.skill,
            topic: EXPERTISE_TOPICS[top.skill] ?? 'Core Specialty',
            points: expertiseReserve * 2,
            skillPointCost: expertiseReserve,
        });
    }

    return {
        totalSkillPoints,
        sources: { base: 10, fromClassStep2, fromClassKeyAbilities, fromDemonClan, fromBreakthroughs },
        skillCap: mainCap,
        suggestedSkills,
        suggestedExpertises,
    };
}

export interface EquipmentLoadoutPlan {
    climBudget: number;
    climSpent: number;
    climRemaining: number;
    burdenLimit: number;
    combatBurden: number;
    overBurdened: boolean;
    items: Array<{
        slug: string;
        name: string;
        cost: number;
        burden: number;
        storageZone: LyrianStorageZone;
        equipped: boolean;
        reason: string;
    }>;
    recommendedMods: Array<{
        itemSlug: string;
        modId: string;
        modName: string;
        cost: number;
        effect: string;
    }>;
}

function findCatalogItem(slug: string): LyrianItem | undefined {
    return getLyrianCatalog().items.find((i) => i.slug === slug);
}

export function recommendEquipmentLoadout(
    goalQuery: string,
    draft: PlannerDraftSnapshot,
    profs: ProficiencyReport,
    derivedStats: LyrianDerivedStats,
    breakthroughSlugs: string[] = [],
): EquipmentLoadoutPlan {
    const intent = parseGoalIntent(goalQuery);
    const allBts = [...draft.ownedBreakthroughSlugs, ...breakthroughSlugs];
    const climBudget = draft.climTotal + (allBts.includes('rich-parents') && !draft.hasRichParents ? 3000 : 0);
    const burdenLimit = derivedStats.burdenLimit;
    let climLeft = climBudget;
    const chosen: EquipmentLoadoutPlan['items'] = [];
    const burdenItems: LyrianBurdenItem[] = [];

    const tryAdd = (item: LyrianItem | undefined, storageZone: LyrianStorageZone, equipped: boolean, reason: string): boolean => {
        if (!item || item.cost === null || item.cost > climLeft) return false;
        const eng = toEngineLyrianItem(item);
        const burden = resolveLyrianBurden(eng);
        climLeft -= item.cost;
        chosen.push({ slug: item.slug, name: item.name, cost: item.cost, burden, storageZone, equipped, reason });
        burdenItems.push({ name: item.name, quantity: 1, burden, storageZone });
        return true;
    };

    // 1. Armor matched to highest owned proficiency
    const hasHeavy = profs.armorCoverage.includes('Heavy Armor');
    const hasMedium = profs.armorCoverage.includes('Medium Armor');
    const hasLight = profs.armorCoverage.includes('Light Armor');
    const armorSlug = hasHeavy && (intent.wantsHeavyArmor || !intent.wantsStealth)
        ? 'armor--heavy-'
        : hasMedium && !intent.wantsStealth
            ? 'armor--medium-'
            : hasLight
                ? 'armor--light-'
                : 'armor--clothing-';
    tryAdd(findCatalogItem(armorSlug), 'combat', true, `Matches armor proficiency (${armorSlug === 'armor--heavy-' ? `Guard +${LYRIAN_ARMOR_PROFILES.heavy.guard}` : armorSlug === 'armor--medium-' ? `Guard +${LYRIAN_ARMOR_PROFILES.medium.guard}` : armorSlug === 'armor--light-' ? `Guard +${LYRIAN_ARMOR_PROFILES.light.guard}` : '0 Burden'}).`);

    // 2. Shield / Greatshield if proficient & frontline
    if (intent.wantsShield && profs.armorCoverage.includes('Greatshields')) {
        tryAdd(findCatalogItem('shield--great-'), 'combat', true, 'Greatshield (+1 Guard, +8 Block).');
    } else if (intent.wantsShield && profs.armorCoverage.includes('Shields')) {
        tryAdd(findCatalogItem('shield'), 'combat', true, 'Shield (+4 Block, 0 Evasion/Init penalty).');
    }

    // 3. Primary weapon matched to goal
    const weaponQuery = intent.wantsMana
        ? 'staff'
        : intent.wantsRanged
            ? 'bow'
            : intent.wantsStealth
                ? 'dagger'
                : 'longsword';
    const weaponHit = searchLyrianCatalog(weaponQuery, { types: ['items'], limit: 10 })
        .map((h) => findCatalogItem(h.slug))
        .find((i): i is LyrianItem => Boolean(i && i.subType.toLowerCase().includes('weapon') && i.cost !== null && i.cost <= climLeft));
    if (weaponHit) {
        tryAdd(weaponHit, 'combat', true, `Primary weapon suited for "${goalQuery}".`);
    }

    // 4. Backpack + Adventurer's Kit (stored in pack = 0 Combat Burden!)
    tryAdd(findCatalogItem('backpack'), 'combat', false, 'Container — lets stored items carry 0 Combat Burden (4 AP to retrieve).');
    tryAdd(findCatalogItem('adventurer-s-kit'), 'pack', false, 'Stored in pack (0 Combat Burden) for core adventuring utility.');
    if (intent.matchedKeywords.includes('healing')) {
        tryAdd(findCatalogItem('medical-kit'), 'pack', false, 'Stored in pack for Medicine & downtime healing.');
    }

    // 5. Affordable material/weapon/armor mod upgrades with remaining Clim
    const recommendedMods: EquipmentLoadoutPlan['recommendedMods'] = [];
    for (const ci of chosen.filter((i) => i.equipped)) {
        const base = findCatalogItem(ci.slug);
        if (!base) continue;
        const mods = getMaterialModsForItem(base)
            .filter((m) => m.cost > 0 && m.cost <= climLeft)
            .sort((a, b) => a.cost - b.cost);
        const pick = mods.find((m) => intent.wantsHeavyArmor && m.kind === 'armor_dr_material')
            ?? mods.find((m) => m.id === 'mycelite' || m.id === 'direhide' || m.id === 'tamahagane' || m.id === 'silver')
            ?? mods[0];
        if (pick && recommendedMods.length < 2) {
            recommendedMods.push({
                itemSlug: base.slug,
                modId: pick.id,
                modName: pick.name,
                cost: pick.cost,
                effect: pick.effect,
            });
            climLeft -= pick.cost;
        }
    }

    const burdenSummary = computeLyrianBurdenSummary(burdenItems, burdenLimit);
    return {
        climBudget,
        climSpent: climBudget - climLeft,
        climRemaining: climLeft,
        burdenLimit,
        combatBurden: burdenSummary.combatBurden,
        overBurdened: burdenSummary.isOverBurdened,
        items: chosen,
        recommendedMods,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// BOUNDED BUILD GENERATOR & COMPARATOR (PHASE 3)
// ═══════════════════════════════════════════════════════════════════════════

export interface GeneratedBuildCandidate {
    archetype: string;
    score: number;
    feasible: boolean;
    classes: PlannerClassEntry[];
    summary: ReturnType<PlannerClassEvalCallbacks['evaluateSplit']>['summary'];
    classBreakdown: ReturnType<PlannerClassEvalCallbacks['evaluateSplit']>['classes'];
    actionEconomy: ActionEconomyReport;
    proficiencies: ProficiencyReport;
    whyPicked: string[];
    howToApply: Array<Record<string, unknown>>;
    statsPlan?: RecommendedStatsPlan;
    breakthroughPlan?: BreakthroughBundlePlan;
    choicesPlan?: ChoiceSlotRecommendations;
    skillsPlan?: SkillsExpertisePlan;
    equipmentPlan?: EquipmentLoadoutPlan;
}

export function generateBuildsForGoal(
    goalQuery: string,
    draft: PlannerDraftSnapshot,
    callbacks: PlannerClassEvalCallbacks,
    options: {
        discovery: DiscoveryResult;
        constraints?: PlannerConstraints;
        style?: PlannerStyle;
        detail?: PlannerDetail;
    },
): GeneratedBuildCandidate[] {
    const constraints = options.constraints ?? {};
    const style = options.style ?? 'balanced';
    const preferDepth = constraints.preferDepth ?? 'any';
    const maxCandidates = Math.max(1, Math.min(constraints.maxCandidates ?? 4, 6));
    const intent = parseGoalIntent(goalQuery, constraints.mustIncludeKeywords);
    const { discovery } = options;

    const t1Top = discovery.tier1Classes;
    const t2Top = discovery.tier2Classes;
    const graph = getBuildGraph();

    const templates: Array<{ archetype: string; depth: PlannerDepthPreference; entries: PlannerClassEntry[]; reason: string }> = [];

    const a = t1Top[0];
    const b = t1Top[1];
    const c = t1Top[2];
    const bonusExp = Math.max(0, draft.classExpBudget - 1000);

    // 1. Free-Grant Boosted (when race/house grants a free class!)
    if (draft.freeGrants.length > 0 && a && b) {
        const fg = draft.freeGrants[0];
        const paidA = t1Top.find((x) => x.slug !== fg.classSlug) ?? a;
        const paidB = t1Top.find((x) => x.slug !== fg.classSlug && x.slug !== paidA.slug) ?? b;
        templates.push({
            archetype: 'Free-Grant Boosted',
            depth: 'splash',
            entries: [
                { class: fg.classSlug, level: fg.targetLevel },
                { class: paidA.slug, level: 4 },
                { class: paidB.slug, level: 4 },
            ],
            reason: `Uses FREE ${fg.classSlug} from ${fg.sourceLabel} (0 EXP, 0 IP) to run 3 classes for 2 IP.`,
        });
    }

    // 2. Tier 2 Specialist (Master T1 + Unlock T2 [+ T2 L1 if Human +100 EXP])
    for (const t2 of t2Top.slice(0, 3)) {
        const node = graph.classNodes.get(t2.slug);
        const t1Prereq = node?.prereqClassSlugs
            .map((s) => graph.classNodes.get(s)?.klass)
            .find((k): k is LyrianClass => Boolean(k && k.tier === 1));
        if (t1Prereq) {
            templates.push({
                archetype: 'Tier 2 Specialist',
                depth: 'specialist',
                entries: [
                    { class: t1Prereq.slug, level: 7 },
                    { class: t2.slug, level: bonusExp >= 100 ? 1 : 0 },
                ],
                reason: `Masters ${t1Prereq.name} (800 EXP) to unlock Tier 2 ${t2.name} (200 EXP)${bonusExp >= 100 ? ' + Step 1 with bonus EXP' : ''}.`,
            });
            break;
        }
    }

    // 3. Dual-Class Balanced (L4 + L4)
    if (a && b) {
        templates.push({
            archetype: 'Dual-Class Balanced',
            depth: 'balanced',
            entries: [
                { class: a.slug, level: bonusExp >= 100 ? 5 : 4 },
                { class: b.slug, level: 4 },
            ],
            reason: `Two Heart (+1 Sub Stat) picks, +10 bonus skill pts, both Key Ability kits, and 1 spare IP.`,
        });

        // 4. Primary + Deep Dip (L6 + L2 if 1100? Actually L6+L2 = 700 + 300 = 1,000! Soul +1 Main Stat!)
        templates.push({
            archetype: 'Primary + Soul Dip',
            depth: 'balanced',
            entries: [
                { class: a.slug, level: 6 },
                { class: b.slug, level: 2 },
            ],
            reason: `Reaches ${a.name} Step 6 Soul (+1 Main Stat!) while dipping ${b.name} L2 for Key Abilities, Step 1, and +5 skills.`,
        });
    }

    // 5. Tri-Class Splash (L3 + L2 + L2)
    if (a && b && c) {
        templates.push({
            archetype: 'Tri-Class Splash',
            depth: 'splash',
            entries: [
                { class: a.slug, level: 3 },
                { class: b.slug, level: 2 },
                { class: c.slug, level: 2 },
            ],
            reason: 'Three Key Ability kits, +15 bonus skill pts, and broad utility instead of rushing Tier 2.',
        });
    }

    // 6. Mastered T1 + Extra EXP room (L7 = 800 EXP, leaves 200+ for real-EXP Breakthrough & 2 spare IP)
    if (a) {
        templates.push({
            archetype: 'Mastered T1 + Breakthrough Room',
            depth: 'specialist',
            entries: [{ class: a.slug, level: 7 }],
            reason: `Masters ${a.name} (800 EXP, 1 IP) leaving ${draft.classExpBudget - 800} EXP for extra Step 4 Breakthrough(s) and 2 spare IP.`,
        });
    }

    const mustInclude = (constraints.mustIncludeClasses ?? []).map((s) => findLyrianClass(s)?.slug ?? normalizedLookup(s));
    const scoreMap = new Map<string, number>();
    for (const hit of [...discovery.tier1Classes, ...discovery.tier2Classes, ...discovery.tier3Classes]) {
        scoreMap.set(hit.slug, hit.score);
    }

    const evaluated: GeneratedBuildCandidate[] = [];
    const seenKeys = new Set<string>();

    for (const tpl of templates) {
        if (preferDepth !== 'any' && tpl.depth !== preferDepth) continue;
        const key = tpl.entries.map((e) => `${e.class}:${e.level}`).sort().join('|');
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        if (mustInclude.length > 0 && !mustInclude.every((m) => tpl.entries.some((e) => (findLyrianClass(e.class)?.slug ?? e.class) === m))) {
            continue;
        }

        const evalRes = callbacks.evaluateSplit(tpl.entries);
        const actionEconomy = analyzeActionEconomy(tpl.entries);
        if (constraints.requireReaction && actionEconomy.counts.rpReactions === 0) continue;

        const proficiencies = analyzeProficiencies(tpl.entries, draft, intent);

        // Compute multi-factor score respecting `style` knob
        const themeScore = tpl.entries.reduce((sum, e) => sum + (scoreMap.get(e.class) ?? 0), 0);
        const mechScore = (evalRes.feasible ? 40 : -30)
            + evalRes.summary.bonusSkillPointsFromClasses * 1.2
            + evalRes.summary.heartBonusesCount * 6
            + evalRes.summary.soulBonusesCount * 10
            + evalRes.summary.duplicateAbilityRefunds * 0.05
            + Math.min(12, actionEconomy.counts.rpReactions * 4)
            - actionEconomy.warnings.length * 4
            - proficiencies.overlaps.length * 2;
        const finalScore = style === 'thematic'
            ? themeScore * 1.5 + mechScore * 0.5
            : style === 'optimized'
                ? themeScore * 0.6 + mechScore * 1.4
                : themeScore + mechScore;

        const candidate: GeneratedBuildCandidate = {
            archetype: tpl.archetype,
            score: Math.round(finalScore * 10) / 10,
            feasible: evalRes.feasible,
            classes: tpl.entries,
            summary: evalRes.summary,
            classBreakdown: evalRes.classes,
            actionEconomy,
            proficiencies,
            whyPicked: [
                tpl.reason,
                ...actionEconomy.strengths.slice(0, 2),
                ...(evalRes.summary.duplicateAbilityRefunds > 0 ? [`Duplicate ability refund saves ${evalRes.summary.duplicateAbilityRefunds} EXP.`] : []),
            ],
            howToApply: evalRes.howToApply,
        };

        evaluated.push(candidate);
    }

    const top = evaluated
        .sort((x, y) => Number(y.feasible) - Number(x.feasible) || y.score - x.score)
        .slice(0, maxCandidates);

    // Attach optional Phase 3/4 deep plans onto top candidate(s) (keeps payload tight!)
    for (let i = 0; i < top.length; i += 1) {
        const attachDeep = options.detail === 'full' || i === 0;
        if (!attachDeep) continue;
        const cand = top[i];
        const wantsBt = constraints.includeBreakthroughPlan !== false;
        const wantsStats = constraints.includeDerivedStatsPreview !== false;
        const wantsSkills = constraints.includeSkillsPlan !== false;
        const wantsChoices = constraints.includeChoicesPlan !== false;
        const wantsGear = constraints.includeEquipmentPreview !== false;

        const btPlan = wantsBt ? recommendBreakthroughBundle(goalQuery, draft, cand.proficiencies) : undefined;
        const recBtSlugs = btPlan?.recommended.map((b) => b.slug) ?? [];
        const statsPlan = (wantsStats || wantsSkills || wantsGear)
            ? recommendStatsAndDerived(goalQuery, cand.classes, draft, cand.summary.projectedSpiritCore, recBtSlugs)
            : undefined;

        if (wantsBt) cand.breakthroughPlan = btPlan;
        if (wantsStats && statsPlan) cand.statsPlan = statsPlan;
        if (wantsChoices) cand.choicesPlan = recommendChoiceSlots(goalQuery, cand.classes, draft, cand.proficiencies);
        if (wantsSkills && statsPlan) {
            cand.skillsPlan = recommendSkillsAndExpertises(
                goalQuery,
                cand.classes,
                draft,
                {
                    fitness: statsPlan.projectedFinalStats.fitness,
                    cunning: statsPlan.projectedFinalStats.cunning,
                    reason: statsPlan.projectedFinalStats.reason,
                    awareness: statsPlan.projectedFinalStats.awareness,
                    presence: statsPlan.projectedFinalStats.presence,
                },
                cand.summary.projectedSpiritCore,
                recBtSlugs,
            );
        }
        if (wantsGear && statsPlan) {
            cand.equipmentPlan = recommendEquipmentLoadout(goalQuery, draft, cand.proficiencies, statsPlan.derivedPreview, recBtSlugs);
        }
    }

    return top;
}

export function compareClassBuilds(
    builds: Array<{ label?: string; classes: PlannerClassEntry[] }>,
    draft: PlannerDraftSnapshot,
    callbacks: PlannerClassEvalCallbacks,
) {
    return builds.slice(0, 4).map((b, idx) => {
        const evalRes = callbacks.evaluateSplit(b.classes);
        const actionEconomy = analyzeActionEconomy(b.classes);
        const proficiencies = analyzeProficiencies(b.classes, draft);
        return {
            label: b.label ?? `Build ${idx + 1}: ${b.classes.map((c) => `${c.class} L${c.level}`).join(' + ')}`,
            feasible: evalRes.feasible,
            classes: b.classes,
            summary: evalRes.summary,
            unlockedAbilitiesCount: actionEconomy.counts.totalAbilities,
            actionEconomy: actionEconomy.counts,
            warnings: [...actionEconomy.warnings, ...proficiencies.gaps],
            proficiencyOverlaps: proficiencies.overlaps,
        };
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// BFS MULTI-STAGE CAMPAIGN ROADMAP SOLVER (PHASE 4)
// ═══════════════════════════════════════════════════════════════════════════

export interface ClassRoadmapResult {
    found: boolean;
    targetClass?: { slug: string; name: string; tier: number; requirements: string };
    totalExpToUnlock?: number;
    totalIpToUnlock?: number;
    milestones?: Array<{
        stage: 'Creation' | 'Early Campaign' | 'Target Unlock';
        steps: string[];
        cumulativeExp: number;
        cumulativeIp: number;
    }>;
    note?: string;
}

export function solveClassRoadmap(targetQuery: string, draft: PlannerDraftSnapshot): ClassRoadmapResult {
    const graph = getBuildGraph();
    const target = findLyrianClass(targetQuery);
    if (!target) {
        return { found: false, note: `Class '${targetQuery}' not found.` };
    }

    const discount = CLASS_UNLOCK_DISCOUNTS.find(
        (d) => d.ancestry === (draft.ancestry ?? '').toLowerCase() && d.classSlug === target.slug,
    );
    if (discount?.waivesRequirements || evaluateClassRequirements(target.requirements, draft.requirementContext).met) {
        const cost = Math.max(0, target.tier * EXP_PER_CLASS_TIER - (discount?.expDiscount ?? 0));
        return {
            found: true,
            targetClass: { slug: target.slug, name: target.name, tier: target.tier, requirements: target.requirements || 'None' },
            totalExpToUnlock: cost,
            totalIpToUnlock: 1,
            milestones: [{
                stage: 'Creation',
                steps: [`Unlock ${target.name} directly (${cost} EXP, 1 IP)${discount ? ` — ${discount.sourceLabel}` : ''}`],
                cumulativeExp: cost,
                cumulativeIp: 1,
            }],
        };
    }

    // Shortest-path BFS from any Tier 1 class (or requirement-met class) to target
    const queue: Array<{ slug: string; path: string[] }> = [];
    const visited = new Set<string>();
    const startNode = graph.classNodes.get(target.slug);
    if (!startNode) return { found: false, note: `No dependency node for '${target.name}'.` };

    queue.push({ slug: target.slug, path: [target.slug] });
    visited.add(target.slug);

    let bestChain: string[] | null = null;
    while (queue.length > 0) {
        const cur = queue.shift()!;
        const node = graph.classNodes.get(cur.slug);
        if (!node) continue;
        if (node.klass.tier === 1 || node.prereqClassSlugs.length === 0) {
            bestChain = [...cur.path].reverse();
            break;
        }
        for (const prereq of node.prereqClassSlugs) {
            if (!visited.has(prereq)) {
                visited.add(prereq);
                queue.push({ slug: prereq, path: [...cur.path, prereq] });
            }
        }
    }

    if (!bestChain) {
        return {
            found: true,
            targetClass: { slug: target.slug, name: target.name, tier: target.tier, requirements: target.requirements || 'None' },
            note: `No automated prerequisite chain found — check GM/gear/breakthrough requirements: ${target.requirements}`,
        };
    }

    let cumExp = 0;
    let cumIp = 0;
    const milestones: NonNullable<ClassRoadmapResult['milestones']> = [];

    for (let i = 0; i < bestChain.length; i += 1) {
        const slug = bestChain[i];
        const node = graph.classNodes.get(slug)!;
        const isFinal = i === bestChain.length - 1;
        const stepCost = isFinal ? node.unlockCostExp : node.costToMaster;
        cumExp += stepCost;
        cumIp += 1;

        const stage: 'Creation' | 'Early Campaign' | 'Target Unlock' = i === 0
            ? 'Creation'
            : isFinal
                ? 'Target Unlock'
                : 'Early Campaign';
        milestones.push({
            stage,
            steps: [
                isFinal
                    ? `Unlock ${node.klass.name} (Tier ${node.klass.tier}, Key Abilities — ${stepCost} EXP, 1 IP)`
                    : `Master ${node.klass.name} (Tier ${node.klass.tier}, L0→L${node.ladderLength} — ${stepCost} EXP, 1 IP)`,
            ],
            cumulativeExp: cumExp,
            cumulativeIp: cumIp,
        });
    }

    return {
        found: true,
        targetClass: { slug: target.slug, name: target.name, tier: target.tier, requirements: target.requirements || 'None' },
        totalExpToUnlock: cumExp,
        totalIpToUnlock: cumIp,
        milestones,
        note: cumExp > draft.classExpBudget
            ? `Needs ${cumExp - draft.classExpBudget} additional campaign EXP beyond starting ${draft.classExpBudget} EXP.`
            : 'Reachable directly during character creation!',
    };
}
