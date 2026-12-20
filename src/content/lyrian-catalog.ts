import { readFileSync } from 'node:fs';
import {
    LyrianRuntimeCatalogSchema,
    type LyrianAncestry,
    type LyrianBreakthrough,
    type LyrianClass,
    type LyrianItem,
    type LyrianKeyword,
    type LyrianKeyAbility,
    type LyrianLoreEntry,
    type LyrianPrimaryRace,
    type LyrianProvenance,
    type LyrianRuntimeCatalog,
    type LyrianStatBonuses,
    type LyrianTrueAbility,
} from './lyrian-catalog.schema.js';
import { resolveRuntimeConfigUrl } from './runtime-config.js';

// Runtime loader + query API for the Lyrian Chronicles v0.13.3 catalog
// (config/lyrian-v0.13.3-runtime.json, produced by npm run lyrian:sync-runtime).

export type LyrianCollectionName =
    | 'primaryRaces'
    | 'ancestries'
    | 'classes'
    | 'keyAbilities'
    | 'trueAbilities'
    | 'breakthroughs'
    | 'keywords'
    | 'items'
    | 'weaponGroups'
    | 'armorTypes'
    | 'lore';

const COLLECTION_NAMES: readonly LyrianCollectionName[] = [
    'primaryRaces',
    'ancestries',
    'classes',
    'keyAbilities',
    'trueAbilities',
    'breakthroughs',
    'keywords',
    'items',
    'weaponGroups',
    'armorTypes',
    'lore',
];

// Every collection record carries id + slug + name (lore uses title);
// weaponGroups and armorTypes have no indexId. The index holds the parsed
// records themselves, so lookups return full typed records.
type LyrianRecord = {
    id: string;
    indexId?: string;
    slug: string;
    name?: string;
    title?: string;
    description?: string;
    body?: string;
};

type LyrianCatalogIndex = {
    catalog: LyrianRuntimeCatalog;
    byId: Map<string, LyrianRecord>;
    byIndexId: Map<string, LyrianRecord>;
    bySlug: Map<string, LyrianRecord>;
    byName: Map<string, LyrianRecord>;
};

let catalogCache: LyrianRuntimeCatalog | undefined;
let indexCache: LyrianCatalogIndex | undefined;

/**
 * The one lookup normalization (Ponytail #10). Every lookup contract —
 * catalog finders, ability matching, requirement parsing, race/ancestry
 * pairing — depends on this exact normalization; a tweak (e.g. keeping
 * underscores) must apply everywhere or the indexes silently disagree.
 * Null-tolerant: the progression service normalizes caller-declared input.
 */
export function normalizedLookup(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/gu, '');
}

function displayName(record: LyrianRecord): string {
    return record.name ?? record.title ?? '';
}

export function getLyrianCatalog(): LyrianRuntimeCatalog {
    if (catalogCache) return catalogCache;

    // Depth-relative resolution: <repo>/config from src/content/ and any
    // compiled dist depth (see runtime-config.ts).
    const catalogUrl = resolveRuntimeConfigUrl('lyrian-v0.13.3-runtime.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(catalogUrl, 'utf8'));
    catalogCache = LyrianRuntimeCatalogSchema.parse(parsed);
    return catalogCache;
}

export function resetLyrianCatalogCache(): void {
    catalogCache = undefined;
    indexCache = undefined;
}

function getIndex(): LyrianCatalogIndex {
    if (indexCache) return indexCache;

    const catalog = getLyrianCatalog();
    const index: LyrianCatalogIndex = {
        catalog,
        byId: new Map(),
        byIndexId: new Map(),
        bySlug: new Map(),
        byName: new Map(),
    };
    for (const collection of COLLECTION_NAMES) {
        const records = catalog[collection] as LyrianRecord[];
        for (const record of records) {
            index.byId.set(`${collection}:${normalizedLookup(record.id)}`, record);
            if (record.indexId) {
                index.byIndexId.set(`${collection}:${normalizedLookup(record.indexId)}`, record);
            }
            index.bySlug.set(`${collection}:${normalizedLookup(record.slug)}`, record);
            const nameKey = normalizedLookup(displayName(record));
            if (nameKey) index.byName.set(`${collection}:${nameKey}`, record);
        }
    }
    indexCache = index;
    return index;
}

function findLyrianRecord(collection: LyrianCollectionName, query: string): LyrianRecord | undefined {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) return undefined;
    const index = getIndex();
    const normalized = normalizedLookup(trimmed);
    return index.byId.get(`${collection}:${normalized}`)
        ?? index.byIndexId.get(`${collection}:${normalized}`)
        ?? index.bySlug.get(`${collection}:${normalized}`)
        ?? index.byName.get(`${collection}:${normalized}`);
}

export function findLyrianPrimaryRace(query: string): LyrianPrimaryRace | undefined {
    return findLyrianRecord('primaryRaces', query) as LyrianPrimaryRace | undefined;
}

export function findLyrianAncestry(query: string): LyrianAncestry | undefined {
    return findLyrianRecord('ancestries', query) as LyrianAncestry | undefined;
}

export function findLyrianClass(query: string): LyrianClass | undefined {
    return findLyrianRecord('classes', query) as LyrianClass | undefined;
}

export function findLyrianAbility(query: string): LyrianTrueAbility | undefined {
    return findLyrianRecord('trueAbilities', query) as LyrianTrueAbility | undefined;
}

export function findLyrianKeyAbility(query: string): LyrianKeyAbility | undefined {
    return findLyrianRecord('keyAbilities', query) as LyrianKeyAbility | undefined;
}

export function findLyrianBreakthrough(query: string): LyrianBreakthrough | undefined {
    const exact = findLyrianRecord('breakthroughs', query);
    if (exact) return exact as LyrianBreakthrough;
    // Audit M4: catalog names carry parenthetical suffixes ("Angelblooded
    // (Human) (Restricted)", "Mystic Eyes of Faerie Light (Fae)") while
    // requirement text uses the base name — fall back to the base name.
    // An ambiguous prefix ("Blend In" matches two catalog entries) stays a
    // miss so the caller's close-match suggestions decide.
    const normalized = normalizedLookup(query);
    if (!normalized) return undefined;
    const prefixMatches = getLyrianCatalog().breakthroughs
        .filter((record) => normalizedLookup(record.name).startsWith(normalized));
    if (prefixMatches.length !== 1) return undefined;
    return prefixMatches[0] as LyrianBreakthrough;
}

export function findLyrianKeyword(query: string): LyrianKeyword | undefined {
    return findLyrianRecord('keywords', query) as LyrianKeyword | undefined;
}

export function findLyrianItem(query: string): LyrianItem | undefined {
    return findLyrianRecord('items', query) as LyrianItem | undefined;
}

export function findLyrianLore(query: string): LyrianLoreEntry | undefined {
    return findLyrianRecord('lore', query) as LyrianLoreEntry | undefined;
}

export interface LyrianSearchOptions {
    /** Restrict to these collection names (e.g. ['classes', 'items']). */
    types?: string[];
    /** Max results; clamped to [1, 100]. Default 20. */
    limit?: number;
    /** Keep only classes of this tier when filtering class results. */
    tier?: number;
    /** Keep only items whose type matches (case-insensitive). */
    itemType?: string;
}

export interface LyrianSearchResult {
    collection: LyrianCollectionName;
    id: string;
    slug: string;
    name: string;
    score: number;
    tier?: number;
    type?: string;
    subType?: string;
    category?: string;
}

function isSubsequence(needle: string, haystack: string): boolean {
    let i = 0;
    for (const ch of haystack) {
        if (ch === needle[i]) i += 1;
        if (i === needle.length) return true;
    }
    return i === needle.length;
}

// Score ladder: exact name > exact id/UUID/slug > name prefix > name
// substring > slug substring > description/body text > fuzzy subsequence.
function scoreRecord(record: LyrianRecord, query: string): number | undefined {
    const q = normalizedLookup(query);
    if (!q) return 0;
    const nameNorm = normalizedLookup(displayName(record));
    if (nameNorm === q) return 100;
    if (normalizedLookup(record.id) === q
        || normalizedLookup(record.indexId ?? '') === q
        || normalizedLookup(record.slug) === q) return 95;
    if (nameNorm.startsWith(q)) return 80;
    if (nameNorm.includes(q)) return 65;
    if (record.slug.toLowerCase().includes(q)) return 50;
    const text = `${record.description ?? ''} ${record.body ?? ''}`.toLowerCase();
    if (text.includes(q)) return 30;
    if (isSubsequence(q, nameNorm)) {
        return 20 + Math.round((10 * q.length) / Math.max(nameNorm.length, 1));
    }
    return undefined;
}

export function searchLyrianCatalog(query: string, options: LyrianSearchOptions = {}): LyrianSearchResult[] {
    const index = getIndex();
    const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
    const itemType = options.itemType?.trim().toLowerCase();
    const results: LyrianSearchResult[] = [];

    for (const collection of COLLECTION_NAMES) {
        if (options.types && !options.types.includes(collection)) continue;
        for (const record of index.catalog[collection] as LyrianRecord[]) {
            if (options.tier !== undefined && collection === 'classes'
                && (record as LyrianClass).tier !== options.tier) continue;
            if (itemType !== undefined && collection === 'items'
                && (record as LyrianItem).type.toLowerCase() !== itemType) continue;
            const score = scoreRecord(record, query);
            if (score === undefined) continue;
            const result: LyrianSearchResult = {
                collection,
                id: record.id,
                slug: record.slug,
                name: displayName(record),
                score,
            };
            if (collection === 'classes') result.tier = (record as LyrianClass).tier;
            if (collection === 'items') {
                result.type = (record as LyrianItem).type;
                result.subType = (record as LyrianItem).subType;
            }
            if (collection === 'keywords') result.category = (record as LyrianKeyword).category;
            results.push(result);
        }
    }

    results.sort((left, right) => right.score - left.score
        || left.name.localeCompare(right.name)
        || left.id.localeCompare(right.id));
    return results.slice(0, limit);
}

export interface LyrianPrimaryRaceOption {
    id: string;
    slug: string;
    name: string;
    size: string;
    lifespan: string;
    statBonuses: LyrianStatBonuses;
    proficiencies: string[];
}

export interface LyrianAncestryOption {
    id: string;
    slug: string;
    name: string;
    size: string;
    statBonuses: LyrianStatBonuses;
    traits: string[];
}

export interface LyrianTier1ClassOption {
    id: string;
    slug: string;
    name: string;
    tier: number;
    difficulty: string;
    role1: string;
    role2: string | null;
}

export interface LyrianBreakthroughOption {
    id: string;
    slug: string;
    name: string;
    cost: number;
    repeatable: boolean;
}

export interface LyrianKeywordOption {
    id: string;
    slug: string;
    name: string;
    category: string;
    hasParameter: boolean;
}

export interface LyrianNamedOption {
    id: string;
    slug: string;
    name: string;
}

export interface LyrianCharacterOptions {
    success: true;
    actionType: 'options';
    provenance: LyrianProvenance;
    primaryRaces: LyrianPrimaryRaceOption[];
    /** Ancestry summaries keyed by canonical primary race name (e.g. 'Youkai'). */
    ancestriesByPrimaryRace: Record<string, LyrianAncestryOption[]>;
    tier1Classes: LyrianTier1ClassOption[];
    breakthroughs: LyrianBreakthroughOption[];
    keywords: LyrianKeywordOption[];
    weaponGroups: LyrianNamedOption[];
    armorTypes: LyrianNamedOption[];
}

export function getLyrianCharacterOptions(): LyrianCharacterOptions {
    const catalog = getLyrianCatalog();

    // ancestry.primaryRace is a lowercase name upstream; map it to the
    // canonical race name for stable grouping keys.
    const raceNameByKey = new Map<string, string>();
    for (const race of catalog.primaryRaces) {
        raceNameByKey.set(normalizedLookup(race.name), race.name);
    }
    const grouped: Record<string, LyrianAncestryOption[]> = {};
    for (const ancestry of catalog.ancestries) {
        const raceName = raceNameByKey.get(normalizedLookup(ancestry.primaryRace)) ?? ancestry.primaryRace;
        (grouped[raceName] ??= []).push({
            id: ancestry.id,
            slug: ancestry.slug,
            name: ancestry.name,
            size: ancestry.size,
            statBonuses: ancestry.statBonuses,
            traits: ancestry.traits,
        });
    }

    return {
        success: true,
        actionType: 'options',
        provenance: catalog.provenance,
        primaryRaces: catalog.primaryRaces.map((race) => ({
            id: race.id,
            slug: race.slug,
            name: race.name,
            size: race.size,
            lifespan: race.lifespan,
            statBonuses: race.statBonuses,
            proficiencies: race.proficiencies,
        })),
        ancestriesByPrimaryRace: Object.fromEntries(
            Object.keys(grouped).sort().map((key) => [key, grouped[key]]),
        ),
        tier1Classes: catalog.classes
            .filter((klass) => klass.tier === 1)
            .map(({ id, slug, name, tier, difficulty, role1, role2 }) => ({
                id, slug, name, tier, difficulty, role1, role2,
            })),
        breakthroughs: catalog.breakthroughs.map(({ id, slug, name, cost, repeatable }) => ({
            id, slug, name, cost, repeatable,
        })),
        keywords: catalog.keywords.map(({ id, slug, name, category, hasParameter }) => ({
            id, slug, name, category, hasParameter,
        })),
        weaponGroups: catalog.weaponGroups.map(({ id, slug, name }) => ({ id, slug, name })),
        armorTypes: catalog.armorTypes.map(({ id, slug, name }) => ({ id, slug, name })),
    };
}