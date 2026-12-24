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
    findLyrianLore,
    findLyrianPrimaryRace,
    searchLyrianCatalog,
} from '../../content/lyrian-catalog.js';
import type { LyrianClass, LyrianLoreEntry } from '../../content/lyrian-catalog.schema.js';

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

function findScopedLore(
    query: string,
    sources: string[],
): { entry?: LyrianLoreEntry; misplaced?: LyrianLoreEntry } {
    const exact = findLyrianLore(query);
    if (exact) {
        return sources.includes(exact.source) ? { entry: exact } : { misplaced: exact };
    }
    // Query-style fallback: scored search over lore, first in-scope hit wins.
    for (const hit of searchLyrianCatalog(query, { types: ['lore'], limit: 25 })) {
        const entry = findLyrianLore(hit.slug);
        if (entry && sources.includes(entry.source)) return { entry };
    }
    return {};
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const SearchSchema = z.object({
    action: z.literal('search'),
    query: z.string().min(1).describe('Search text (name, slug, UUID, or description fragment)'),
    types: z.array(z.enum(COLLECTION_NAMES)).optional()
        .describe('Restrict to these collections (e.g. ["classes", "items"])'),
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum results (default 20, clamped to 1-100)'),
    tier: z.number().int().min(1).max(3).optional()
        .describe('Keep only classes of this tier when searching classes'),
    itemType: z.string().optional()
        .describe('Keep only items whose type matches (case-insensitive)'),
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
    const results = searchLyrianCatalog(args.query, {
        types: args.types,
        limit: args.limit,
        tier: args.tier,
        itemType: args.itemType,
    });
    return {
        success: true,
        actionType: 'search',
        provenance: compendiumProvenance(),
        query: args.query,
        filters: {
            types: args.types ?? null,
            limit: args.limit ?? 20,
            tier: args.tier ?? null,
            itemType: args.itemType ?? null,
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

async function handleGetAbility(args: { query: string }): Promise<object> {
    const trueAbility = findLyrianAbility(args.query);
    if (trueAbility) {
        return {
            success: true,
            actionType: 'get_ability',
            provenance: compendiumProvenance(),
            abilityKind: 'true',
            ability: trueAbility,
        };
    }
    const keyAbility = findLyrianKeyAbility(args.query);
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
    return notFound('get_ability', 'Ability', args.query, ['trueAbilities', 'keyAbilities']);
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
    const keyword = findLyrianKeyword(args.query);
    if (!keyword) {
        return notFound('get_keyword', 'Keyword', args.query, ['keywords']);
    }
    return {
        success: true,
        actionType: 'get_keyword',
        provenance: compendiumProvenance(),
        keyword,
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
    const { entry, misplaced } = findScopedLore(args.query, sources);
    if (entry) {
        return {
            success: true,
            actionType,
            provenance: compendiumProvenance(),
            lore: entry,
        };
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
        description: 'Scored search across every compendium collection.',
    },
    get_class: {
        schema: queryAction('get_class', 'Class name, slug, id, or indexId UUID'),
        handler: handleGetClass,
        aliases: ['class', 'classes'],
        description: 'Full class record + resolved key abilities + 7-step progression summary.',
    },
    get_ability: {
        schema: queryAction('get_ability', 'Ability name, slug, id, or indexId UUID'),
        handler: handleGetAbility,
        aliases: ['ability', 'abilities'],
        description: 'True ability or key ability; key abilities resolve their associated true ability.',
    },
    get_breakthrough: {
        schema: queryAction('get_breakthrough', 'Breakthrough name, slug, id, or indexId UUID'),
        handler: handleGetBreakthrough,
        aliases: ['breakthrough'],
        description: 'Breakthrough record + linked ability when present.',
    },
    get_keyword: {
        schema: queryAction('get_keyword', 'Keyword name, slug, id, or indexId UUID'),
        handler: handleGetKeyword,
        aliases: ['keyword', 'keywords'],
        description: 'Keyword definition (category, parameterization).',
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
answer comes from the catalog, and every response carries provenance
(provider, rulesVersion, packHash).

📚 COMPENDIUM LOOKUP:
1. search         — scored search across every collection (classes, true/key
                    abilities, breakthroughs, keywords, races, ancestries,
                    items, weapon groups, armor types, lore); filter by
                    types/limit/tier/itemType
2. get_class      — full class record + resolved key abilities + 7-step
                    progression summary (ability steps resolve to names)
3. get_ability    — true ability OR key ability by name/slug/UUID; key
                    abilities resolve their associated true ability
4. get_breakthrough — breakthrough record + linked ability when present
5. get_keyword    — keyword definition (category, parameterization)
6. get_race       — primary race OR ancestry; ancestries resolve trait UUIDs
                    + canonical primary race
7. get_item       — item record (cost, burden, crafting, images)
8. get_lore       — setting lore: settings-guide, deities, cultures, regions
9. get_rule       — rulebook sections (the mechanics text itself)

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
        types: z.array(z.string()).optional(),
        limit: z.number().optional(),
        tier: z.number().optional(),
        itemType: z.string().optional(),
    }),
};

export async function handleCompendiumLookup(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}