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

interface IndexedSearchDoc {
    collection: LyrianCollectionName;
    record: LyrianRecord;
    name: string;
    nameNorm: string;
    idNorm: string;
    indexIdNorm: string;
    slugLower: string;
    slugNorm: string;
    namePhrase: string;
    metaPhrase: string;
    bodyPhrase: string;
    metaRaw: string;
    bodyRaw: string;
    nameWords: string[];
    nameWordSet: Set<string>;
    nameStemSet: Set<string>;
    metaWordSet: Set<string>;
    metaStemSet: Set<string>;
    bodyWordSet: Set<string>;
    bodyStemSet: Set<string>;
}

type LyrianCatalogIndex = {
    catalog: LyrianRuntimeCatalog;
    byId: Map<string, LyrianRecord>;
    byIndexId: Map<string, LyrianRecord>;
    bySlug: Map<string, LyrianRecord>;
    byName: Map<string, LyrianRecord>;
    byNameAll: Map<string, LyrianRecord[]>;
    searchDocs?: IndexedSearchDoc[];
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
        byNameAll: new Map(),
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
            if (nameKey) {
                const mapKey = `${collection}:${nameKey}`;
                index.byName.set(mapKey, record);
                const list = index.byNameAll.get(mapKey);
                if (list) list.push(record);
                else index.byNameAll.set(mapKey, [record]);
            }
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

/**
 * Return all lore entries matching an exact id/slug, or every entry sharing
 * the exact normalized title (e.g. duplicate rulebook headings like
 * "Initiative" or multi-source entries like "Axias").
 */
export function findAllLyrianLore(query: string): LyrianLoreEntry[] {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) return [];
    const index = getIndex();
    const normalized = normalizedLookup(trimmed);
    const direct = index.byId.get(`lore:${normalized}`)
        ?? index.bySlug.get(`lore:${normalized}`);
    if (direct) return [direct as LyrianLoreEntry];
    return (index.byNameAll.get(`lore:${normalized}`) ?? []) as LyrianLoreEntry[];
}

export type LyrianTrueAbilityFlagName = keyof LyrianTrueAbility['flags'];

export interface LyrianSearchOptions {
    /** Restrict to these collection names (e.g. ['classes', 'items']). */
    types?: string[];
    /** Max results; clamped to [1, 100]. Default 20. */
    limit?: number;
    /** Keep only classes of this tier when filtering class results. */
    tier?: number;
    /** Keep only items whose type matches (case-insensitive). */
    itemType?: string;
    /** Keep only lore entries whose source matches (case-insensitive). */
    source?: string;
    /** Keep only true abilities tagged with this keyword (parameter-aware). */
    keyword?: string;
    /** Keep only true abilities where every named boolean flag is true. */
    flags?: string[];
    /** Include short excerpt snippets in results (default true). */
    includeSnippets?: boolean;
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
    source?: string;
    section?: string;
    keywords?: string[];
    snippet?: string;
    empty?: boolean;
    isSupplement?: boolean;
}

// Conversational / grammatical filler words stripped only when at least one
// meaningful query token remains (so "is" alone still searches, while
// "how does grappling work" searches "grappling").
const SEARCH_STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'about', 'as', 'at', 'be', 'by', 'can', 'could',
    'did', 'do', 'does', 'explain', 'for', 'from', 'how', 'i', 'in', 'is',
    'it', 'me', 'my', 'of', 'on', 'or', 'should', 'tell', 'that', 'the',
    'their', 'them', 'this', 'to', 'us', 'was', 'were', 'what', 'when',
    'where', 'which', 'who', 'why', 'will', 'with', 'work', 'works', 'working',
    'would', 'you', 'your',
]);

const ABILITY_FLAG_LABELS: Readonly<Record<string, string>> = {
    isRapid: 'rapid',
    isHalfRapid: 'half rapid',
    isSecretArt: 'secret art',
    isEsotericArt: 'esoteric art',
    isMiracle: 'miracle',
    isSpell: 'spell',
    isReaction: 'reaction',
    hasUpkeep: 'upkeep',
    isStance: 'stance',
    isSong: 'song',
    isTransformation: 'transformation',
};

function phraseNormalize(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
}

function splitWords(value: string): string[] {
    const norm = phraseNormalize(value);
    return norm ? norm.split(' ') : [];
}

/** Lightweight English inflection stemmer for catalog matching (pure, no deps). */
function stemToken(token: string): string {
    if (token.length <= 3) return token;
    if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
    if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
    if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
    if (token.length > 5 && /(?:shes|ches|xes|zes|sses)$/u.test(token)) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
    return token;
}

function tokenizeQuery(query: string): { rawTokens: string[]; tokens: string[]; stems: string[]; phrase: string } {
    const rawTokens = splitWords(query);
    const filtered = rawTokens.filter((token) => !SEARCH_STOP_WORDS.has(token));
    const tokens = filtered.length > 0 ? filtered : rawTokens;
    const stems = tokens.map(stemToken);
    return { rawTokens, tokens, stems, phrase: tokens.join(' ') };
}

function extractRecordText(collection: LyrianCollectionName, record: LyrianRecord): { metaRaw: string; bodyRaw: string } {
    const bodyParts: string[] = [];
    const metaParts: string[] = [];

    if (record.description) bodyParts.push(record.description);
    if (record.body) bodyParts.push(record.body);

    switch (collection) {
        case 'primaryRaces': {
            const race = record as LyrianPrimaryRace;
            if (race.attributesText) metaParts.push(race.attributesText);
            if (race.proficienciesText) metaParts.push(race.proficienciesText);
            if (race.proficiencies.length > 0) metaParts.push(race.proficiencies.join(' '));
            if (race.clans && race.clans.length > 0) metaParts.push(race.clans.join(' '));
            break;
        }
        case 'ancestries': {
            const ancestry = record as LyrianAncestry;
            if (ancestry.primaryRace) metaParts.push(ancestry.primaryRace);
            break;
        }
        case 'classes': {
            const klass = record as LyrianClass;
            metaParts.push(`tier ${klass.tier}`, klass.difficulty, klass.role1);
            if (klass.role2) metaParts.push(klass.role2);
            if (klass.requirements) metaParts.push(klass.requirements);
            if (klass.guide) bodyParts.push(klass.guide);
            break;
        }
        case 'keyAbilities': {
            const ka = record as LyrianKeyAbility;
            if (ka.benefits.length > 0) bodyParts.push(ka.benefits.join(' · '));
            break;
        }
        case 'trueAbilities': {
            const ab = record as LyrianTrueAbility;
            if (ab.keywords.length > 0) {
                metaParts.push(ab.keywords.map((kw) => kw.replace(/-/gu, ' ')).join(' '));
            }
            for (const [flagKey, label] of Object.entries(ABILITY_FLAG_LABELS)) {
                if (ab.flags[flagKey as keyof LyrianTrueAbility['flags']]) metaParts.push(label);
            }
            if (ab.requirement) metaParts.push(ab.requirement);
            if (ab.range) metaParts.push(ab.range);
            if (ab.otherCosts) metaParts.push(ab.otherCosts);
            if (ab.manaCost !== null && ab.manaCost !== 0) metaParts.push('mana');
            if (ab.rpCost !== null && ab.rpCost !== 0) metaParts.push('rp');
            if (ab.apCost !== null && ab.apCost !== 0) metaParts.push('ap');
            break;
        }
        case 'breakthroughs': {
            const bt = record as LyrianBreakthrough;
            if (bt.requirements) metaParts.push(bt.requirements);
            break;
        }
        case 'keywords': {
            const kw = record as LyrianKeyword;
            metaParts.push(kw.category.replace(/_/gu, ' '));
            break;
        }
        case 'items': {
            const item = record as LyrianItem;
            metaParts.push(item.type, item.subType);
            if (item.craftingType) metaParts.push(item.craftingType);
            if (item.costText) metaParts.push(item.costText);
            break;
        }
        case 'lore': {
            const lore = record as LyrianLoreEntry;
            metaParts.push(lore.source.replace(/-/gu, ' '), lore.section);
            break;
        }
        default:
            break;
    }

    return {
        metaRaw: metaParts.filter(Boolean).join(' | '),
        bodyRaw: bodyParts.filter(Boolean).join('\n'),
    };
}

function getSearchDocs(index: LyrianCatalogIndex): IndexedSearchDoc[] {
    if (index.searchDocs) return index.searchDocs;
    const docs: IndexedSearchDoc[] = [];
    for (const collection of COLLECTION_NAMES) {
        for (const record of index.catalog[collection] as LyrianRecord[]) {
            const name = displayName(record);
            const { metaRaw, bodyRaw } = extractRecordText(collection, record);
            const nameWords = splitWords(name);
            const metaWords = splitWords(metaRaw);
            const bodyWords = splitWords(bodyRaw);
            docs.push({
                collection,
                record,
                name,
                nameNorm: normalizedLookup(name),
                idNorm: normalizedLookup(record.id),
                indexIdNorm: normalizedLookup(record.indexId ?? ''),
                slugLower: record.slug.toLowerCase(),
                slugNorm: normalizedLookup(record.slug),
                namePhrase: nameWords.join(' '),
                metaPhrase: metaWords.join(' '),
                bodyPhrase: bodyWords.join(' '),
                metaRaw,
                bodyRaw,
                nameWords,
                nameWordSet: new Set(nameWords),
                nameStemSet: new Set(nameWords.map(stemToken)),
                metaWordSet: new Set(metaWords),
                metaStemSet: new Set(metaWords.map(stemToken)),
                bodyWordSet: new Set(bodyWords),
                bodyStemSet: new Set(bodyWords.map(stemToken)),
            });
        }
    }
    index.searchDocs = docs;
    return docs;
}

function tokenMatchesSets(token: string, stem: string, wordSet: Set<string>, stemSet: Set<string>): boolean {
    if (wordSet.has(token) || stemSet.has(stem)) return true;
    // Handle e-dropped stems like "grappling" -> "grappl" vs "grapple" ("grappl")
    // or "healing" -> "heal" vs "healed" ("heal") already covered by stemSet.
    // For stems ending in doubled consonants ("hitting" -> "hitt"), trim once.
    if (stem.length >= 4 && stem[stem.length - 1] === stem[stem.length - 2]) {
        if (stemSet.has(stem.slice(0, -1))) return true;
    }
    // Check prefix for stems of length >= 5 (e.g. "grappl" -> "grapple").
    if (stem.length >= 5) {
        for (const candidate of stemSet) {
            if (candidate.startsWith(stem) && candidate.length <= stem.length + 2) return true;
        }
    }
    return false;
}

function hasWordPrefix(words: string[], token: string): boolean {
    if (token.length < 3) return false;
    return words.some((word) => word.startsWith(token));
}

function isSubsequence(needle: string, haystack: string): boolean {
    let i = 0;
    for (const ch of haystack) {
        if (ch === needle[i]) i += 1;
        if (i === needle.length) return true;
    }
    return i === needle.length;
}

function containsWholePhrase(haystack: string, phrase: string): boolean {
    if (!phrase || !haystack) return false;
    const paddedHay = ` ${haystack} `;
    const paddedNeedle = ` ${phrase} `;
    return paddedHay.includes(paddedNeedle);
}

// Score ladder (higher is better, bounded to 0..100):
//   100     exact normalized name/title
//    95     exact normalized id / indexId UUID / slug
//    80     normalized name prefix (compact query)
//    72     whole word/phrase match in name
//    68     word-prefix match in name (e.g. "heal" -> "Healing Seed", "refracto" -> "Refractor Gun")
//    62     exact normalized phrase match in metadata (section, keywords, flags, roles, requirements)
//    58     exact normalized phrase match in body/description/benefits/guide
//    50     slug substring match
//    50-56  all meaningful query tokens matched across name/meta/body
//    40     single meaningful token matched in metadata (keyword/section/flag)
//    30     single meaningful token matched in body/description/benefits
//    26-38  partial multi-token coverage (when >=2 tokens or strong field match)
//    20-29  fuzzy subsequence on name (single-token queries only, keeps "abjrer" -> "Abjurer")
function scoreDoc(
    doc: IndexedSearchDoc,
    query: string,
    qNorm: string,
    parsed: ReturnType<typeof tokenizeQuery>,
): number | undefined {
    if (!qNorm) return 0;
    if (doc.nameNorm === qNorm) return 100;
    if (doc.idNorm === qNorm || doc.indexIdNorm === qNorm || doc.slugNorm === qNorm) return 95;
    if (doc.nameNorm.startsWith(qNorm)) return 80;

    const { rawTokens, tokens, stems, phrase } = parsed;
    const rawPhrase = rawTokens.join(' ');
    const isSingleToken = rawTokens.length === 1;

    if (phrase && containsWholePhrase(doc.namePhrase, phrase)) return 72;
    if (rawPhrase && rawPhrase !== phrase && containsWholePhrase(doc.namePhrase, rawPhrase)) return 72;

    if (tokens.length === 1 && hasWordPrefix(doc.nameWords, tokens[0])) return 68;

    // Multi-word (or >=4 char) phrase match inside metadata / body text.
    if (rawTokens.length >= 2 && containsWholePhrase(doc.metaPhrase, rawPhrase)) return 62;
    if (tokens.length >= 2 && containsWholePhrase(doc.metaPhrase, phrase)) return 61;
    if (rawTokens.length >= 2 && containsWholePhrase(doc.bodyPhrase, rawPhrase)) return 58;
    if (tokens.length >= 2 && containsWholePhrase(doc.bodyPhrase, phrase)) return 57;

    if (doc.slugLower.includes(query.trim().toLowerCase()) || (qNorm.length >= 4 && doc.slugNorm.includes(qNorm) && !isSingleToken)) {
        return 50;
    }

    // Token coverage scoring across name + metadata + body.
    if (tokens.length > 0) {
        let matchedCount = 0;
        let inName = 0;
        let inMeta = 0;
        for (let i = 0; i < tokens.length; i += 1) {
            const token = tokens[i];
            const stem = stems[i];
            const hitName = tokenMatchesSets(token, stem, doc.nameWordSet, doc.nameStemSet);
            const hitMeta = tokenMatchesSets(token, stem, doc.metaWordSet, doc.metaStemSet);
            const hitBody = tokenMatchesSets(token, stem, doc.bodyWordSet, doc.bodyStemSet);
            if (hitName || hitMeta || hitBody) {
                matchedCount += 1;
                if (hitName) inName += 1;
                if (hitMeta) inMeta += 1;
            }
        }

        if (matchedCount === tokens.length) {
            if (tokens.length === 1) {
                if (inName > 0) return 70;
                if (inMeta > 0) return 40;
                // Keep compatibility for literal compact matches in raw body/meta (e.g. "hitpoints")
                return 30;
            }
            const fieldBonus = (inName > 0 ? 4 : 0) + (inMeta > 0 ? 2 : 0);
            return Math.min(56, 50 + fieldBonus);
        }

        // Partial coverage for multi-token queries (require >=2 matches or >=50% with name/meta hit).
        if (tokens.length >= 2 && (matchedCount >= 2 || (matchedCount >= 1 && (inName > 0 || inMeta > 0) && tokens.length <= 2))) {
            const ratio = matchedCount / tokens.length;
            const fieldBonus = (inName > 0 ? 4 : 0) + (inMeta > 0 ? 2 : 0);
            return Math.min(42, 24 + Math.round(ratio * 12) + fieldBonus);
        }
    }

    // Legacy compact body hit (e.g. typo/concatenated terms like "hitpoints").
    if (qNorm.length >= 4 && isSingleToken && `${doc.metaRaw} ${doc.bodyRaw}`.toLowerCase().includes(qNorm)) {
        return 30;
    }

    // Fuzzy subsequence fallback ONLY for single-token queries so multi-word
    // natural-language questions don't return scattered-letter noise.
    if (isSingleToken && qNorm.length >= 3 && isSubsequence(qNorm, doc.nameNorm)) {
        return 20 + Math.round((10 * qNorm.length) / Math.max(doc.nameNorm.length, 1));
    }
    return undefined;
}

function buildSnippet(doc: IndexedSearchDoc, phrase: string, tokens: string[], maxLen = 180): string | undefined {
    const source = doc.bodyRaw.trim() || doc.metaRaw.trim();
    if (!source) return undefined;
    const flat = source.replace(/\s+/gu, ' ');
    if (flat.length <= maxLen) return flat;

    const lower = flat.toLowerCase();
    let matchIndex = -1;
    if (phrase && phrase.length >= 3) {
        matchIndex = lower.indexOf(phrase);
    }
    if (matchIndex === -1) {
        for (const token of tokens) {
            if (token.length < 2) continue;
            const idx = lower.indexOf(token);
            if (idx !== -1) {
                matchIndex = idx;
                break;
            }
            const stem = stemToken(token);
            if (stem.length >= 4) {
                const sIdx = lower.indexOf(stem);
                if (sIdx !== -1) {
                    matchIndex = sIdx;
                    break;
                }
            }
        }
    }

    if (matchIndex === -1) {
        const cut = flat.lastIndexOf(' ', maxLen);
        return `${flat.slice(0, cut > 60 ? cut : maxLen).trim()}…`;
    }

    const startTarget = Math.max(0, matchIndex - 50);
    const start = startTarget === 0 ? 0 : (flat.indexOf(' ', startTarget) + 1 || startTarget);
    const endTarget = Math.min(flat.length, start + maxLen);
    const end = endTarget === flat.length ? flat.length : (flat.lastIndexOf(' ', endTarget) > start + 60 ? flat.lastIndexOf(' ', endTarget) : endTarget);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < flat.length ? '…' : '';
    return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

function abilityHasKeyword(ability: LyrianTrueAbility, wanted: string): boolean {
    const targetNorm = normalizedLookup(wanted);
    if (!targetNorm) return true;
    for (const kw of ability.keywords) {
        const kwNorm = normalizedLookup(kw);
        if (kwNorm === targetNorm) return true;
        const base = kw.replace(/-(?:\d+|x)$/iu, '');
        if (normalizedLookup(base) === targetNorm) return true;
    }
    return false;
}

function abilityHasFlags(ability: LyrianTrueAbility, flags: readonly string[]): boolean {
    for (const rawFlag of flags) {
        const flagKey = rawFlag.trim() as keyof LyrianTrueAbility['flags'];
        if (!(flagKey in ability.flags)) return false;
        if (!ability.flags[flagKey]) return false;
    }
    return true;
}

export function searchLyrianCatalog(query: string, options: LyrianSearchOptions = {}): LyrianSearchResult[] {
    const index = getIndex();
    const docs = getSearchDocs(index);
    const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
    const itemType = options.itemType?.trim().toLowerCase();
    const sourceFilter = options.source?.trim().toLowerCase();
    const keywordFilter = options.keyword?.trim();
    const flagFilters = options.flags?.filter((f) => f.trim().length > 0);
    const includeSnippets = options.includeSnippets !== false;
    const qNorm = normalizedLookup(query);
    const parsed = tokenizeQuery(query);
    const results: LyrianSearchResult[] = [];

    for (const doc of docs) {
        const { collection, record } = doc;
        if (options.types && !options.types.includes(collection)) continue;
        if (options.tier !== undefined && collection === 'classes'
            && (record as LyrianClass).tier !== options.tier) continue;
        if (itemType !== undefined && collection === 'items'
            && (record as LyrianItem).type.toLowerCase() !== itemType) continue;
        if (sourceFilter !== undefined && collection === 'lore'
            && (record as LyrianLoreEntry).source.toLowerCase() !== sourceFilter) continue;
        if (keywordFilter !== undefined && collection === 'trueAbilities'
            && !abilityHasKeyword(record as LyrianTrueAbility, keywordFilter)) continue;
        if (flagFilters && flagFilters.length > 0 && collection === 'trueAbilities'
            && !abilityHasFlags(record as LyrianTrueAbility, flagFilters)) continue;

        const score = scoreDoc(doc, query, qNorm, parsed);
        if (score === undefined) continue;
        const result: LyrianSearchResult = {
            collection,
            id: record.id,
            slug: record.slug,
            name: doc.name,
            score,
        };
        if (collection === 'classes') result.tier = (record as LyrianClass).tier;
        if (collection === 'items') {
            result.type = (record as LyrianItem).type;
            result.subType = (record as LyrianItem).subType;
        }
        if (collection === 'keywords') result.category = (record as LyrianKeyword).category;
        if (collection === 'trueAbilities') {
            result.keywords = (record as LyrianTrueAbility).keywords;
        }
        if (collection === 'lore') {
            const lore = record as LyrianLoreEntry;
            result.source = lore.source;
            result.section = lore.section;
            if (!lore.body.trim()) result.empty = true;
        }
        if (includeSnippets) {
            const snippet = buildSnippet(doc, parsed.phrase, parsed.tokens);
            if (snippet) result.snippet = snippet;
        }
        results.push(result);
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