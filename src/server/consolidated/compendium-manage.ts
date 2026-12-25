/**
 * compendium_lookup — read-only Lyrian Chronicles v0.13.3 rules reference.
 *
 * The engine's rules source of truth is the pinned AngelsSword runtime
 * catalog (config/lyrian-v0.13.3-runtime.json, loaded by
 * src/content/lyrian-catalog.ts). This tool exposes it to MCP clients
 * without duplicating any data: every lookup delegates to the catalog
 * query API, every response carries provenance (provider, rulesVersion,
 * packHash), and every miss carries the top close matches as suggestions.
 *
 * Actions:
 *   search            — scored search across every collection
 *   get_class         — class record + resolved key abilities + 7-step
 *                       progression summary (ability steps resolve to names)
 *   get_ability       — true ability OR key ability (key abilities resolve
 *                       their associated true ability)
 *   get_breakthrough  — breakthrough record + linked ability when present
 *   get_keyword       — keyword definition (category, parameterization)
 *   get_race          — primary race OR ancestry (ancestries resolve their
 *                       trait UUIDs + canonical primary race)
 *   get_item          — item record (cost, burden, crafting, images)
 *   get_lore          — setting lore: settings-guide, deities, cultures,
 *                       regions (rulebook sections point at get_rule)
 *   get_rule          — rulebook sections: the mechanics text itself
 */

import { z } from 'zod';
import type { SessionContext } from '../types.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import {
    getLyrianCatalog,
    findLyrianAbility,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianItem,
    findLyrianKeyword,
    findLyrianKeyAbility,
    findAllLyrianLore,
    findLyrianLore,
    findLyrianPrimaryRace,
    normalizedLookup,
    searchLyrianCatalog,
    type LyrianSearchResult,
} from '../../content/lyrian-catalog.js';
import type { LyrianClass, LyrianLoreEntry } from '../../content/lyrian-catalog.schema.js';
import {
    SUPPLEMENT_KEYWORDS,
    describeAbilityKeywords,
    resolveLyrianKeyword,
} from '../../engine/lyrian/keywords.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'search', 'get_class', 'get_ability', 'get_breakthrough',
    'get_keyword', 'get_race', 'get_item', 'get_lore', 'get_rule',
] as const;
type CompendiumAction = typeof ACTIONS[number];

const COLLECTION_NAMES = [
    'primaryRaces', 'ancestries', 'classes', 'keyAbilities', 'trueAbilities',
    'breakthroughs', 'keywords', 'items', 'weaponGroups', 'armorTypes', 'lore',
] as const;

const ABILITY_FLAG_NAMES = [
    'isRapid', 'isHalfRapid', 'isSecretArt', 'isEsotericArt', 'isMiracle',
    'isSpell', 'isReaction', 'hasUpkeep', 'isStance', 'isSong', 'isTransformation',
] as const;

const LORE_SOURCES = ['settings-guide', 'rulebook', 'deities', 'cultures', 'regions'] as const;

// Parameterized keyword query (e.g. "Burning 2", "Strafe X").
const PARAMETERIZED_KEYWORD_RE = /^(.*?)\s+([0-9]+|[Xx])$/u;

// get_lore covers setting lore; get_rule covers the rulebook. The lore
// collection mixes both sources, so each action filters by `source`.
const SETTING_LORE_SOURCES = ['settings-guide', 'deities', 'cultures', 'regions'];
const RULEBOOK_SOURCE = ['rulebook'];

// ═══════════════════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function compendiumProvenance(): { provider: string; rulesVersion: string; packHash: string } {
    const { provider, rulesVersion, packHash } = getLyrianCatalog().provenance;
    return { provider, rulesVersion, packHash };
}

interface ResolvedAbility {
    id: string;
    slug: string;
    name: string;
}

/** Resolve an indexId UUID cross-link (abilities, traits, linked breakthroughs). */
function resolveAbilityRef(indexId: string | null | undefined): ResolvedAbility | null {
    if (!indexId) return null;
    const trueAbility = findLyrianAbility(indexId);
    if (trueAbility) {
        return { id: trueAbility.id, slug: trueAbility.slug, name: trueAbility.name };
    }
    const keyAbility = findLyrianKeyAbility(indexId);
    if (keyAbility) {
        return { id: keyAbility.id, slug: keyAbility.slug, name: keyAbility.name };
    }
    return null;
}

function closeMatches(query: string, types: string[]) {
    return searchLyrianCatalog(query, { types, limit: 5 });
}

function notFound(
    actionType: CompendiumAction,
    label: string,
    query: string,
    types: string[],
    hint?: string,
) {
    return {
        success: false,
        actionType,
        error: 'not_found',
        code: 'NOT_FOUND',
        message: hint ?? `${label} not found: "${query}"`,
        suggestions: closeMatches(query, types),
        provenance: compendiumProvenance(),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// RESOLVING VIEWS (the value-add over a raw record dump)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Class progression is a 7-step chain: ability → skills → ability → heart
 * → ability → soul → ultimate ability. Ability steps carry indexId UUIDs;
 * resolve them to names so an LLM caller never has to chase references.
 */
function summarizeProgression(klass: LyrianClass) {
    const progression = klass.progression;
    return [
        { step: 1, kind: 'ability', abilityId: progression.step1AbilityId, ability: resolveAbilityRef(progression.step1AbilityId) },
        { step: 2, kind: 'skills', text: progression.step2SkillsText },
        { step: 3, kind: 'ability', abilityId: progression.step3AbilityId, ability: resolveAbilityRef(progression.step3AbilityId) },
        { step: 4, kind: 'heart', text: progression.step4HeartText },
        { step: 5, kind: 'ability', abilityId: progression.step5AbilityId, ability: resolveAbilityRef(progression.step5AbilityId) },
        { step: 6, kind: 'soul', text: progression.step6SoulText },
        { step: 7, kind: 'ability', abilityId: progression.step7UltimateAbilityId, ultimate: true, ability: resolveAbilityRef(progression.step7UltimateAbilityId) },
    ];
}

function resolveKeyAbilities(klass: LyrianClass) {
    return klass.keyAbilityIds.map((indexId) => {
        const keyAbility = findLyrianKeyAbility(indexId);
        if (!keyAbility) return { indexId, unresolved: true };
        return {
            indexId,
            id: keyAbility.id,
            slug: keyAbility.slug,
            name: keyAbility.name,
            benefits: keyAbility.benefits,
            associatedAbility: resolveAbilityRef(keyAbility.associatedAbilityId),
        };
    });
}

function loreSnippet(entry: LyrianLoreEntry, maxLen = 140): string | undefined {
    const flat = entry.body.replace(/\s+/gu, ' ').trim();
    if (!flat) return undefined;
    if (flat.length <= maxLen) return flat;
    const cut = flat.lastIndexOf(' ', maxLen);
    return `${flat.slice(0, cut > 50 ? cut : maxLen).trim()}…`;
}

function summarizeLoreEntry(entry: LyrianLoreEntry) {
    const summary: {
        id: string;
        slug: string;
        title: string;
        source: string;
        section: string;
        snippet?: string;
        empty?: boolean;
    } = {
        id: entry.id,
        slug: entry.slug,
        title: entry.title,
        source: entry.source,
        section: entry.section,
    };
    const snippet = loreSnippet(entry);
    if (snippet) summary.snippet = snippet;
    else summary.empty = true;
    return summary;
}

function childLoreSections(entry: LyrianLoreEntry) {
    if (!entry.section) return [];
    const prefix = `${entry.section} > `;
    return getLyrianCatalog().lore
        .filter((candidate) => candidate.source === entry.source
            && candidate.slug !== entry.slug
            && candidate.section.startsWith(prefix))
        .slice(0, 25)
        .map(summarizeLoreEntry);
}

interface ScopedLoreLookup {
    entry?: LyrianLoreEntry;
    alternates: LyrianLoreEntry[];
    related: LyrianSearchResult[];
    misplaced?: LyrianLoreEntry;
}

function findScopedLore(query: string, sources: string[]): ScopedLoreLookup {
    const exactMatches = findAllLyrianLore(query);
    if (exactMatches.length > 0) {
        const inScope = exactMatches.filter((m) => sources.includes(m.source));
        if (inScope.length > 0) {
            // Preserve last-wins deterministic primary match (matches index.byName),
            // while surfacing every other exact-title match as alternates.
            const primary = inScope[inScope.length - 1];
            const alternates = inScope.filter((m) => m.slug !== primary.slug);
            return { entry: primary, alternates, related: [] };
        }
        return {
            misplaced: exactMatches[exactMatches.length - 1],
            alternates: [],
            related: [],
        };
    }

    // Query-style fallback: search inside the scoped sources so out-of-scope
    // hits cannot crowd out relevant entries.
    const hits = sources.length === 1
        ? searchLyrianCatalog(query, { types: ['lore'], source: sources[0], limit: 10 })
        : searchLyrianCatalog(query, { types: ['lore'], limit: 30 })
            .filter((hit) => hit.source !== undefined && sources.includes(hit.source))
            .slice(0, 10);

    if (hits.length > 0) {
        const primary = findLyrianLore(hits[0].slug);
        if (primary && sources.includes(primary.source)) {
            return { entry: primary, alternates: [], related: hits.slice(1, 6) };
        }
    }
    return { alternates: [], related: [] };
}

function searchSupplementKeywords(query: string): LyrianSearchResult[] {
    const qNorm = normalizedLookup(query);
    if (!qNorm) return [];
    const qLower = query.trim().toLowerCase();
    const tokens = qLower.replace(/[^a-z0-9]+/gu, ' ').trim().split(/\s+/u).filter(Boolean);
    const out: LyrianSearchResult[] = [];
    for (const [slug, def] of Object.entries(SUPPLEMENT_KEYWORDS)) {
        const nameNorm = normalizedLookup(def.name);
        const slugNorm = normalizedLookup(slug);
        const hay = `${def.name} ${def.category} ${def.description}`.toLowerCase();
        let score: number | undefined;
        if (nameNorm === qNorm) score = 98;
        else if (slugNorm === qNorm) score = 94;
        else if (nameNorm.startsWith(qNorm)) score = 78;
        else if (def.name.toLowerCase().includes(qLower)) score = 68;
        else if (tokens.length > 0 && tokens.every((t) => hay.includes(t))) score = 42;
        if (score === undefined) continue;
        out.push({
            collection: 'keywords',
            id: slug,
            slug,
            name: def.name,
            score,
            category: def.category,
            snippet: def.description,
            isSupplement: true,
        });
    }
    return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const SearchSchema = z.object({
    action: z.literal('search'),
    query: z.string().describe('Search text (name, slug, UUID, phrase, or natural-language question; empty string allowed when browsing with filters)'),
    types: z.array(z.enum(COLLECTION_NAMES)).optional()
        .describe('Restrict to these collections (e.g. ["classes", "items", "lore"])'),
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum results (default 20, clamped to 1-100)'),
    tier: z.number().int().min(1).max(3).optional()
        .describe('Keep only classes of this tier when searching classes'),
    itemType: z.string().optional()
        .describe('Keep only items whose type matches (case-insensitive)'),
    source: z.enum(LORE_SOURCES).optional()
        .describe('Keep only lore entries from this source (e.g. "rulebook", "deities")'),
    keyword: z.string().optional()
        .describe('Keep only true abilities tagged with this keyword (parameter-aware, e.g. "burning" matches "burning-2")'),
    flags: z.array(z.enum(ABILITY_FLAG_NAMES)).optional()
        .describe('Keep only true abilities where every flag is true (e.g. ["isReaction"], ["isSpell", "isRapid"])'),
    includeSnippets: z.boolean().optional()
        .describe('Include short excerpt snippets in results (default true)'),
});

const GetAbilitySchema = z.object({
    action: z.literal('get_ability'),
    query: z.string().min(1).describe('Ability name, slug, id, or indexId UUID'),
    kind: z.enum(['true', 'key']).optional()
        .describe('Disambiguate when a true ability and key ability share a name'),
});

function queryAction<A extends CompendiumAction>(action: A, description: string) {
    return z.object({
        action: z.literal(action),
        query: z.string().min(1).describe(description),
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

async function handleSearch(args: z.infer<typeof SearchSchema>): Promise<object> {
    const limit = args.limit ?? 20;
    const baseResults = searchLyrianCatalog(args.query, {
        types: args.types,
        limit,
        tier: args.tier,
        itemType: args.itemType,
        source: args.source,
        keyword: args.keyword,
        flags: args.flags,
        includeSnippets: args.includeSnippets,
    });

    // Surface supplement keyword tags (the 40 ability keywords not yet in
    // catalog.keywords) when searching keywords without narrowing filters.
    const includeSupplements = args.query.trim().length > 0
        && (!args.types || args.types.includes('keywords'))
        && args.source === undefined
        && args.keyword === undefined
        && (!args.flags || args.flags.length === 0)
        && args.tier === undefined
        && args.itemType === undefined;

    let results = baseResults;
    if (includeSupplements) {
        const seen = new Set(baseResults.filter((r) => r.collection === 'keywords').map((r) => r.slug));
        const extra = searchSupplementKeywords(args.query)
            .filter((r) => !seen.has(r.slug))
            .map((r) => (args.includeSnippets === false ? { ...r, snippet: undefined } : r));
        if (extra.length > 0) {
            results = [...baseResults, ...extra]
                .sort((left, right) => right.score - left.score
                    || left.name.localeCompare(right.name)
                    || left.id.localeCompare(right.id))
                .slice(0, limit);
        }
    }

    return {
        success: true,
        actionType: 'search',
        provenance: compendiumProvenance(),
        query: args.query,
        filters: {
            types: args.types ?? null,
            limit,
            tier: args.tier ?? null,
            itemType: args.itemType ?? null,
            source: args.source ?? null,
            keyword: args.keyword ?? null,
            flags: args.flags ?? null,
            includeSnippets: args.includeSnippets ?? true,
        },
        results,
        count: results.length,
    };
}

async function handleGetClass(args: { query: string }): Promise<object> {
    const klass = findLyrianClass(args.query);
    if (!klass) {
        return notFound('get_class', 'Class', args.query, ['classes']);
    }
    return {
        success: true,
        actionType: 'get_class',
        provenance: compendiumProvenance(),
        class: klass,
        keyAbilities: resolveKeyAbilities(klass),
        progression: summarizeProgression(klass),
    };
}

async function handleGetAbility(args: z.infer<typeof GetAbilitySchema>): Promise<object> {
    const trueAbility = args.kind === 'key' ? undefined : findLyrianAbility(args.query);
    const keyAbility = args.kind === 'true' ? undefined : findLyrianKeyAbility(args.query);

    if (trueAbility) {
        const response: Record<string, unknown> = {
            success: true,
            actionType: 'get_ability',
            provenance: compendiumProvenance(),
            abilityKind: 'true',
            ability: trueAbility,
            resolvedKeywords: describeAbilityKeywords(trueAbility.keywords),
        };
        if (keyAbility) {
            response.alternates = [{
                kind: 'key',
                id: keyAbility.id,
                slug: keyAbility.slug,
                name: keyAbility.name,
            }];
            response.note = `A key ability also matches "${args.query}" — pass kind: "key" or id "${keyAbility.id}" to inspect it.`;
        }
        return response;
    }
    if (keyAbility) {
        return {
            success: true,
            actionType: 'get_ability',
            provenance: compendiumProvenance(),
            abilityKind: 'key',
            ability: keyAbility,
            associatedAbility: resolveAbilityRef(keyAbility.associatedAbilityId),
        };
    }
    const targetTypes = args.kind === 'true'
        ? ['trueAbilities']
        : args.kind === 'key'
            ? ['keyAbilities']
            : ['trueAbilities', 'keyAbilities'];
    return notFound('get_ability', 'Ability', args.query, targetTypes);
}

async function handleGetBreakthrough(args: { query: string }): Promise<object> {
    const breakthrough = findLyrianBreakthrough(args.query);
    if (!breakthrough) {
        return notFound('get_breakthrough', 'Breakthrough', args.query, ['breakthroughs']);
    }
    return {
        success: true,
        actionType: 'get_breakthrough',
        provenance: compendiumProvenance(),
        breakthrough,
        ability: resolveAbilityRef(breakthrough.abilityId),
    };
}

async function handleGetKeyword(args: { query: string }): Promise<object> {
    const raw = args.query.trim();
    const paramMatch = PARAMETERIZED_KEYWORD_RE.exec(raw);
    const baseQuery = paramMatch ? paramMatch[1].trim() : undefined;
    const parameter = paramMatch ? paramMatch[2] : undefined;

    const official = findLyrianKeyword(raw) ?? (baseQuery ? findLyrianKeyword(baseQuery) : undefined);
    if (official) {
        return {
            success: true,
            actionType: 'get_keyword',
            provenance: compendiumProvenance(),
            keyword: official,
            isSupplement: false,
            ...(parameter && official.hasParameter ? { parameter } : {}),
        };
    }

    const supplement = resolveLyrianKeyword(raw) ?? (baseQuery ? resolveLyrianKeyword(baseQuery) : undefined);
    if (supplement) {
        return {
            success: true,
            actionType: 'get_keyword',
            provenance: compendiumProvenance(),
            keyword: {
                id: supplement.slug,
                slug: supplement.slug,
                name: supplement.name,
                category: supplement.category,
                description: supplement.description,
                hasParameter: supplement.hasParameter,
                isSupplement: true,
            },
            isSupplement: true,
            note: 'Defined by the engine keyword supplement registry (no dedicated record in catalog.keywords).',
        };
    }

    const suggestions = closeMatches(raw, ['keywords']);
    const supHits = searchSupplementKeywords(raw)
        .filter((h) => !suggestions.some((s) => s.slug === h.slug));
    const mergedSuggestions = [...suggestions, ...supHits]
        .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
        .slice(0, 5);
    return {
        success: false,
        actionType: 'get_keyword',
        error: 'not_found',
        code: 'NOT_FOUND',
        message: `Keyword not found: "${args.query}"`,
        suggestions: mergedSuggestions,
        provenance: compendiumProvenance(),
    };
}

async function handleGetRace(args: { query: string }): Promise<object> {
    const race = findLyrianPrimaryRace(args.query);
    if (race) {
        return {
            success: true,
            actionType: 'get_race',
            provenance: compendiumProvenance(),
            raceKind: 'primaryRace',
            race,
        };
    }
    const ancestry = findLyrianAncestry(args.query);
    if (!ancestry) {
        return notFound('get_race', 'Race or ancestry', args.query, ['primaryRaces', 'ancestries']);
    }
    // Ancestry records carry raw cross-links: traits are ability UUIDs and
    // primaryRace is the lowercase upstream name. Resolve both.
    const primaryRace = findLyrianPrimaryRace(ancestry.primaryRace);
    return {
        success: true,
        actionType: 'get_race',
        provenance: compendiumProvenance(),
        raceKind: 'ancestry',
        ancestry,
        primaryRaceName: primaryRace?.name ?? ancestry.primaryRace,
        resolvedTraits: ancestry.traits.map((indexId) => ({
            indexId,
            ...(resolveAbilityRef(indexId) ?? { unresolved: true }),
        })),
    };
}

async function handleGetItem(args: { query: string }): Promise<object> {
    const item = findLyrianItem(args.query);
    if (!item) {
        return notFound('get_item', 'Item', args.query, ['items']);
    }
    return {
        success: true,
        actionType: 'get_item',
        provenance: compendiumProvenance(),
        item,
    };
}

function loreResponse(
    actionType: 'get_lore' | 'get_rule',
    args: { query: string },
    sources: string[],
    otherAction: string,
    otherLabel: string,
): object {
    const { entry, alternates, related, misplaced } = findScopedLore(args.query, sources);
    if (entry) {
        const response: Record<string, unknown> = {
            success: true,
            actionType,
            provenance: compendiumProvenance(),
            lore: entry,
        };
        if (alternates.length > 0) {
            response.alternates = alternates.map(summarizeLoreEntry);
        }
        if (related.length > 0) {
            response.relatedSections = related.map((hit) => ({
                slug: hit.slug,
                title: hit.name,
                source: hit.source,
                section: hit.section,
                score: hit.score,
                ...(hit.snippet ? { snippet: hit.snippet } : {}),
            }));
        }
        if (!entry.body.trim()) {
            const children = childLoreSections(entry);
            if (children.length > 0) {
                response.childSections = children;
                response.note = 'This heading has no body text; see childSections for its subsections.';
            }
        }
        return response;
    }
    const hint = misplaced
        ? `Lore "${misplaced.title}" (source: ${misplaced.source}) belongs to ${otherLabel} — use ${otherAction}.`
        : undefined;
    return notFound(actionType, 'Lore entry', args.query, ['lore'], hint);
}

async function handleGetLore(args: { query: string }): Promise<object> {
    return loreResponse('get_lore', args, SETTING_LORE_SOURCES, 'get_rule', 'the rulebook');
}

async function handleGetRule(args: { query: string }): Promise<object> {
    return loreResponse('get_rule', args, RULEBOOK_SOURCE, 'get_lore', 'setting lore (deities, cultures, regions, settings-guide)');
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER + TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CompendiumAction, ActionDefinition> = {
    search: {
        schema: SearchSchema,
        handler: handleSearch,
        aliases: ['find', 'lookup', 'browse'],
        description: 'Tokenized phrase & field-aware search across every compendium collection (includes snippets, lore source/section, ability keywords/flags, and supplement keywords).',
    },
    get_class: {
        schema: queryAction('get_class', 'Class name, slug, id, or indexId UUID'),
        handler: handleGetClass,
        aliases: ['class', 'classes'],
        description: 'Full class record + resolved key abilities + 7-step progression summary.',
    },
    get_ability: {
        schema: GetAbilitySchema,
        handler: handleGetAbility,
        aliases: ['ability', 'abilities'],
        description: 'True ability or key ability (optional kind: "true" | "key" to disambiguate shared names); includes resolvedKeywords and associated true ability.',
    },
    get_breakthrough: {
        schema: queryAction('get_breakthrough', 'Breakthrough name, slug, id, or indexId UUID'),
        handler: handleGetBreakthrough,
        aliases: ['breakthrough'],
        description: 'Breakthrough record + linked ability when present.',
    },
    get_keyword: {
        schema: queryAction('get_keyword', 'Keyword name, slug, id, UUID, or parameterized form (e.g. "Burning 2")'),
        handler: handleGetKeyword,
        aliases: ['keyword', 'keywords'],
        description: 'Keyword definition across official catalog keywords + the 40 supplement ability keywords (supports parameterized queries).',
    },
    get_race: {
        schema: queryAction('get_race', 'Primary race or ancestry name, slug, id, or indexId UUID'),
        handler: handleGetRace,
        aliases: ['race', 'races', 'ancestry'],
        description: 'Primary race or ancestry; ancestries resolve traits + canonical primary race.',
    },
    get_item: {
        schema: queryAction('get_item', 'Item name, slug, id, or indexId UUID'),
        handler: handleGetItem,
        aliases: ['item', 'items'],
        description: 'Item record (cost, burden, crafting, images).',
    },
    get_lore: {
        schema: queryAction('get_lore', 'Lore title, slug, or query (settings-guide, deities, cultures, regions)'),
        handler: handleGetLore,
        aliases: ['lore', 'setting'],
        description: 'Setting lore entries; rulebook sections point at get_rule.',
    },
    get_rule: {
        schema: queryAction('get_rule', 'Rulebook section title, slug, or query'),
        handler: handleGetRule,
        aliases: ['rule', 'rules', 'rulebook'],
        description: 'Rulebook sections (the mechanics text itself).',
    },
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const CompendiumLookupTool = {
    name: 'compendium_lookup',
    description: `Read-only lookup into the Lyrian Chronicles v0.13.3 compendium — the pinned
AngelsSword runtime catalog (config/lyrian-v0.13.3-runtime.json) that the
engine treats as rules source of truth. No data is duplicated here: every
answer comes from the catalog (with the engine's 40-tag keyword supplement
registry bridged into get_keyword/search/get_ability), and every response
carries provenance (provider, rulesVersion, packHash).

📚 COMPENDIUM LOOKUP:
1. search         — tokenized, phrase- & field-aware search across every
                    collection (including lore sections, key-ability benefits,
                    true-ability keywords/flags, and class guides) with
                    excerpt snippets; filter by types/limit/tier/itemType/
                    source/keyword/flags (pass query: "" to browse by filter)
2. get_class      — full class record + resolved key abilities + 7-step
                    progression summary (ability steps resolve to names)
3. get_ability    — true ability OR key ability by name/slug/UUID (pass
                    kind: "true" | "key" to disambiguate shared names); true
                    abilities include resolvedKeywords, key abilities link
                    their associated true ability
4. get_breakthrough — breakthrough record + linked ability when present
5. get_keyword    — official keyword + 40 supplement ability keyword
                    definitions (parameter-aware, e.g. "Burning 2")
6. get_race       — primary race OR ancestry; ancestries resolve trait UUIDs
                    + canonical primary race
7. get_item       — item record (cost, burden, crafting, images)
8. get_lore       — setting lore (settings-guide, deities, cultures, regions);
                    surfaces alternates on shared titles & relatedSections
9. get_rule       — rulebook sections (mechanics text); supports natural
                    language/phrases, surfaces alternates on duplicate
                    headings, relatedSections on query fallbacks, and
                    childSections on empty heading stubs

🔎 IDENTIFIERS: every get_* action accepts name, slug, id, or indexId UUID
(normalized — case/punctuation-insensitive). Not-found results carry the
top close matches as suggestions.

📦 PROVENANCE: every response includes { provider, rulesVersion, packHash }
of the pinned v0.13.3 pack.

Actions: search, get_class, get_ability, get_breakthrough, get_keyword, get_race, get_item, get_lore, get_rule
Aliases: find/lookup/browse→search, class/classes→get_class, ability/abilities→get_ability, breakthrough→get_breakthrough, keyword/keywords→get_keyword, race/races/ancestry→get_race, item/items→get_item, lore/setting→get_lore, rule/rules/rulebook→get_rule`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        query: z.string().optional(),
        kind: z.enum(['true', 'key']).optional(),
        types: z.array(z.string()).optional(),
        limit: z.number().optional(),
        tier: z.number().optional(),
        itemType: z.string().optional(),
        source: z.string().optional(),
        keyword: z.string().optional(),
        flags: z.array(z.string()).optional(),
        includeSnippets: z.boolean().optional(),
    }),
};

export async function handleCompendiumLookup(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}