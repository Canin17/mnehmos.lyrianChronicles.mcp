/**
 * Ability Database — Lyrian Chronicles v0.13.3 (P7.1).
 *
 * Backed by the runtime catalog (config/lyrian-v0.13.3-runtime.json via
 * getLyrianCatalog()): all 973 True Abilities + 182 Key Abilities, plus
 * custom registrations. "LLM describes, engine validates" — the catalog
 * is the source of truth; this module is the query/registration layer.
 *
 * Custom registrations are NOT a campaign-scoped MCP surface: the registry
 * is a process-global module-level map (shared by every campaign in one
 * server process), and its only production caller is
 * registerPresetEnemyAbilities() — the printed abilities of the
 * four premade modules' bestiaries. Tests register ad-hoc customs through
 * the same API.
 *
 * Entry shape: a WRAPPER `{ kind, custom, ability }`. `ability` is the
 * pristine catalog record (LyrianTrueAbility | LyrianKeyAbility); `kind`
 * discriminates the collection and `custom` flags non-catalog entries.
 * Narrow on `kind` to reach record-specific fields (flags/keywords vs
 * benefits).
 *
 * - Unified lookups by id, indexId UUID, slug, or case-insensitive name
 *   (same normalization as src/content/lyrian-catalog.ts). On the 43 names
 *   and 36 slugs shared by both collections the true ability wins; custom
 *   registrations override the catalog.
 * - Upgrade family grouping: numbered upgrades (roman 'II'/'III' — the
 *   v0.13.3 corpus form — or arabic '2'/'3') collapse to a normalized
 *   familyKey so ability-validator can enforce ONE shared cooldown per
 *   family per round. Members are ordered by tier, then kind (true before
 *   key), then name/slug.
 *   shortcut: the suffix heuristic treats any trailing roman/arabic token
 *   as an upgrade (no v0.13.3 name false-positives, e.g. 'MIMIC' has no
 *   space); revisit if canon adds roman-letter words as name endings.
 * - Flag + keyword filters mirror the engine's ability-eligibility checks.
 *
 * spell-database.ts (5e SRD) stays untouched until Phase 7.4/12.4.
 */

import { getLyrianCatalog, normalizedLookup } from '../../content/lyrian-catalog.js';
import { LYRIAN_ENEMY_PRESETS } from '../../data/creature-presets.js';
import {
    LyrianKeyAbilitySchema,
    LyrianTrueAbilitySchema,
    type LyrianAbilityCost,
    type LyrianKeyAbility,
    type LyrianTrueAbility,
    type LyrianTrueAbilityFlags,
} from '../../content/lyrian-catalog.schema.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LyrianAbilityKind = 'true' | 'key';

export interface LyrianTrueAbilityEntry {
    kind: 'true';
    custom: boolean;
    ability: LyrianTrueAbility;
}

export interface LyrianKeyAbilityEntry {
    kind: 'key';
    custom: boolean;
    ability: LyrianKeyAbility;
}

export type LyrianAbilityEntry = LyrianTrueAbilityEntry | LyrianKeyAbilityEntry;

/** Catalog entry + upgrade tier (flattened so tier/kind/ability read directly). */
export type LyrianAbilityFamilyMember =
    | { tier: number; kind: 'true'; custom: boolean; ability: LyrianTrueAbility }
    | { tier: number; kind: 'key'; custom: boolean; ability: LyrianKeyAbility };

export interface LyrianAbilityUpgradeFamily {
    familyKey: string;
    /** Ordered by tier, then kind (true before key), then name/slug. */
    members: LyrianAbilityFamilyMember[];
    /** Lowest-tier member as a bare entry (the family root); undefined if none. */
    root: LyrianAbilityEntry | undefined;
}

export interface AbilityFilter {
    /** Restrict to one collection. */
    kind?: LyrianAbilityKind;
    /** Restrict to custom registrations (or the catalog when false). */
    custom?: boolean;
    /** Case-insensitive keyword match (true abilities only). */
    keyword?: string;
    isRapid?: boolean;
    isHalfRapid?: boolean;
    isSecretArt?: boolean;
    isEsotericArt?: boolean;
    isMiracle?: boolean;
    isSpell?: boolean;
    isReaction?: boolean;
    hasUpkeep?: boolean;
    isStance?: boolean;
    isSong?: boolean;
    isTransformation?: boolean;
}

export interface CustomAbilityInput {
    name: string;
    kind?: LyrianAbilityKind;
    id?: string;
    indexId?: string;
    slug?: string;
    // True-ability fields (ignored for kind 'key'):
    description?: string;
    requirement?: string;
    range?: string;
    apCost?: LyrianAbilityCost;
    rpCost?: LyrianAbilityCost;
    manaCost?: LyrianAbilityCost;
    otherCosts?: string;
    keywords?: string[];
    flags?: Partial<LyrianTrueAbilityFlags>;
    // Key-ability fields (ignored for kind 'true'):
    benefits?: string[];
    associatedAbilityId?: string | null;
}

// ---------------------------------------------------------------------------
// Normalization (single-sourced from src/content/lyrian-catalog.ts — Ponytail #10)
// ---------------------------------------------------------------------------

/** Mirrors scripts/lib/lyrian-decode.mjs slugifyLyrian (mjs, not importable). */
function slugifyLyrian(name: string): string {
    return String(name)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['\u2019\u02BC\u00B4`]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------------------
// Upgrade-family parsing
// ---------------------------------------------------------------------------

const ROMAN_VALUES: Record<string, number> = {
    I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000,
};

function romanToNumber(token: string): number | undefined {
    let total = 0;
    let prev = 0;
    for (let i = token.length - 1; i >= 0; i--) {
        const value = ROMAN_VALUES[token[i]];
        if (value === undefined) return undefined;
        total += value < prev ? -value : value;
        prev = Math.max(prev, value);
    }
    return total;
}

const UPGRADE_SUFFIX_RE = /\s+(\d{1,3}|[IVXLCDM]+)$/;

/**
 * Split a trailing upgrade suffix (' II', ' III', ' 2', ...) off a name.
 * No suffix => base name at tier 1. Unparseable tokens are ignored.
 */
function parseUpgradeTier(name: string): { base: string; tier: number } {
    const trimmed = name.trim();
    const match = UPGRADE_SUFFIX_RE.exec(trimmed);
    if (!match) return { base: trimmed, tier: 1 };
    const token = match[1];
    const tier = /^\d/.test(token) ? Number.parseInt(token, 10) : romanToNumber(token);
    if (tier === undefined || tier < 1) return { base: trimmed, tier: 1 };
    return { base: trimmed.slice(0, match.index).trim(), tier };
}

/** Normalized family key shared by every numbered upgrade of a name. */
export function getAbilityFamilyKey(name: string): string {
    return normalizedLookup(parseUpgradeTier(name).base);
}

const KIND_RANK: Record<LyrianAbilityKind, number> = { true: 0, key: 1 };

function compareFamilyMembers(a: LyrianAbilityFamilyMember, b: LyrianAbilityFamilyMember): number {
    return a.tier - b.tier
        || KIND_RANK[a.kind] - KIND_RANK[b.kind]
        || a.ability.name.localeCompare(b.ability.name)
        || a.ability.slug.localeCompare(b.ability.slug);
}

function memberToEntry(member: LyrianAbilityFamilyMember): LyrianAbilityEntry {
    return member.kind === 'true'
        ? { kind: 'true', custom: member.custom, ability: member.ability }
        : { kind: 'key', custom: member.custom, ability: member.ability };
}

// ---------------------------------------------------------------------------
// Catalog index (lazily built; the catalog is static)
// ---------------------------------------------------------------------------

interface CollectionLookup {
    byId: Map<string, LyrianAbilityEntry>;
    byIndexId: Map<string, LyrianAbilityEntry>;
    bySlug: Map<string, LyrianAbilityEntry>;
    byName: Map<string, LyrianAbilityEntry>;
}

interface AbilityIndex {
    /** True abilities first, then key abilities (catalog order). */
    entries: LyrianAbilityEntry[];
    trueLookup: CollectionLookup;
    keyLookup: CollectionLookup;
}

let catalogIndex: AbilityIndex | undefined;

function makeCollectionLookup(): CollectionLookup {
    return { byId: new Map(), byIndexId: new Map(), bySlug: new Map(), byName: new Map() };
}

function indexEntry(lookup: CollectionLookup, entry: LyrianAbilityEntry): void {
    const ability = entry.ability;
    lookup.byId.set(normalizedLookup(ability.id), entry);
    if (ability.indexId) lookup.byIndexId.set(normalizedLookup(ability.indexId), entry);
    lookup.bySlug.set(normalizedLookup(ability.slug), entry);
    lookup.byName.set(normalizedLookup(ability.name), entry);
}

function getCatalogIndex(): AbilityIndex {
    if (catalogIndex) return catalogIndex;
    const catalog = getLyrianCatalog();
    const index: AbilityIndex = {
        entries: [],
        trueLookup: makeCollectionLookup(),
        keyLookup: makeCollectionLookup(),
    };
    for (const ability of catalog.trueAbilities) {
        const entry: LyrianTrueAbilityEntry = { kind: 'true', custom: false, ability };
        index.entries.push(entry);
        indexEntry(index.trueLookup, entry);
    }
    for (const ability of catalog.keyAbilities) {
        const entry: LyrianKeyAbilityEntry = { kind: 'key', custom: false, ability };
        index.entries.push(entry);
        indexEntry(index.keyLookup, entry);
    }
    catalogIndex = index;
    return index;
}

// ---------------------------------------------------------------------------
// Custom abilities (preset bestiary registration + tests)
// ---------------------------------------------------------------------------

/** Process-global registry — shared across campaigns; reset only by clearCustomAbilities(). */
let customAbilities: LyrianAbilityEntry[] = [];

const FALSE_FLAGS: LyrianTrueAbilityFlags = {
    isRapid: false,
    isHalfRapid: false,
    isSecretArt: false,
    isEsotericArt: false,
    isMiracle: false,
    isSpell: false,
    isReaction: false,
    hasUpkeep: false,
    isStance: false,
    isSong: false,
    isTransformation: false,
};

/**
 * Register a custom ability. Replaces an existing custom with the same
 * slug/id. Production caller: registerPresetEnemyAbilities() (the premade
 * modules' printed bestiary abilities); tests use it for ad-hoc customs.
 * Process-global map — no campaign-scoped MCP homebrew tool
 * exists yet.
 */
export function registerCustomAbility(input: CustomAbilityInput): LyrianAbilityEntry {
    const name = input.name.trim();
    if (!name) throw new Error('Custom ability requires a non-empty name');
    const kind = input.kind ?? 'true';
    const slug = input.slug?.trim() || slugifyLyrian(name);
    const id = input.id?.trim() || slug;
    const indexId = input.indexId ?? '';

    const normSlug = normalizedLookup(slug);
    const normId = normalizedLookup(id);
    customAbilities = customAbilities.filter(
        (existing) => normalizedLookup(existing.ability.slug) !== normSlug
            && normalizedLookup(existing.ability.id) !== normId,
    );

    const entry: LyrianAbilityEntry = kind === 'true'
        ? {
            kind: 'true',
            custom: true,
            ability: LyrianTrueAbilitySchema.parse({
                id,
                indexId,
                slug,
                name,
                description: input.description ?? '',
                requirement: input.requirement ?? '',
                range: input.range ?? '',
                apCost: input.apCost ?? null,
                rpCost: input.rpCost ?? null,
                manaCost: input.manaCost ?? null,
                otherCosts: input.otherCosts ?? '',
                keywords: input.keywords ?? [],
                flags: { ...FALSE_FLAGS, ...input.flags },
            }),
        }
        : {
            kind: 'key',
            custom: true,
            ability: LyrianKeyAbilitySchema.parse({
                id,
                indexId,
                slug,
                name,
                benefits: input.benefits ?? [],
                associatedAbilityId: input.associatedAbilityId ?? null,
            }),
        };
    customAbilities.push(entry);
    return entry;
}

/** Drop all custom registrations (catalog entries are immutable). Test isolation. */
export function clearCustomAbilities(): void {
    customAbilities = [];
    presetAbilitiesRegistered = false;
}

// ---------------------------------------------------------------------------
// Preset enemy abilities (BUG-09 / H3-10)
// ---------------------------------------------------------------------------

/**
 * Parse a preset's printed cost text ("1 AP, 1 Mana", "2 AP", "0 RP", "-")
 * into discrete numeric costs; unparseable residue stays visible in
 * `otherCosts` so the GM can still read it.
 */
function parsePresetEnemyCost(cost: string | null | undefined): {
    apCost?: number; rpCost?: number; manaCost?: number; otherCosts?: string;
} {
    const text = (cost ?? '').trim();
    if (!text || text === '-') return {};
    const out: { apCost?: number; rpCost?: number; manaCost?: number; otherCosts?: string } = {};
    const ap = /(\d+)\s*AP\b/i.exec(text);
    const rp = /(\d+)\s*RP\b/i.exec(text);
    const mana = /(\d+)\s*mana\b/i.exec(text);
    if (ap) out.apCost = Number.parseInt(ap[1], 10);
    if (rp) out.rpCost = Number.parseInt(rp[1], 10);
    if (mana) out.manaCost = Number.parseInt(mana[1], 10);
    if (!ap && !rp && !mana) out.otherCosts = text;
    return out;
}

let presetAbilitiesRegistered = false;

/**
 * BUG-09 / H3-10: register the Fort Caen bestiary's printed abilities
 * (LYRIAN_ENEMY_PRESETS) as custom abilities so `use_ability` resolves them
 * ("Regeneration", "Isolated Strike", "Die for me", ...). Names the runtime
 * catalog already resolves (e.g. "Stratagem: Lightning") keep the catalog
 * record; duplicate preset names register once (first roster entry wins).
 * Idempotent — `clearCustomAbilities` resets the flag. Returns how many
 * abilities THIS call registered.
 */
export function registerPresetEnemyAbilities(): number {
    if (presetAbilitiesRegistered) return 0;
    presetAbilitiesRegistered = true;
    let registered = 0;
    for (const preset of Object.values(LYRIAN_ENEMY_PRESETS)) {
        for (const ability of preset.abilities) {
            const name = ability.name.trim();
            if (!name || getAbility(name) !== undefined) continue;
            registerCustomAbility({
                name,
                description: ability.description,
                keywords: ability.keywords,
                ...parsePresetEnemyCost(ability.cost),
            });
            registered += 1;
        }
    }
    return registered;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

function entryMatchesQuery(entry: LyrianAbilityEntry, norm: string): boolean {
    const ability = entry.ability;
    return normalizedLookup(ability.id) === norm
        || normalizedLookup(ability.indexId) === norm
        || normalizedLookup(ability.slug) === norm
        || normalizedLookup(ability.name) === norm;
}

function findCustom(query: string, kind?: LyrianAbilityKind): LyrianAbilityEntry | undefined {
    const norm = normalizedLookup(query);
    if (!norm) return undefined;
    return customAbilities.find(
        (entry) => (kind === undefined || entry.kind === kind) && entryMatchesQuery(entry, norm),
    );
}

function findCatalog(query: string, kinds: LyrianAbilityKind[]): LyrianAbilityEntry | undefined {
    const norm = normalizedLookup(query);
    if (!norm) return undefined;
    const index = getCatalogIndex();
    for (const kind of kinds) {
        const lookup = kind === 'true' ? index.trueLookup : index.keyLookup;
        const hit = lookup.byId.get(norm)
            ?? lookup.byIndexId.get(norm)
            ?? lookup.bySlug.get(norm)
            ?? lookup.byName.get(norm);
        if (hit) return hit;
    }
    return undefined;
}

/** Unified lookup across customs, true abilities, then key abilities. */
export function getAbility(query: string): LyrianAbilityEntry | undefined {
    return findCustom(query) ?? findCatalog(query, ['true', 'key']);
}

export function getTrueAbility(query: string): LyrianTrueAbilityEntry | undefined {
    const hit = findCustom(query, 'true') ?? findCatalog(query, ['true']);
    return hit?.kind === 'true' ? hit : undefined;
}

export function getKeyAbility(query: string): LyrianKeyAbilityEntry | undefined {
    const hit = findCustom(query, 'key') ?? findCatalog(query, ['key']);
    return hit?.kind === 'key' ? hit : undefined;
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

const FLAG_NAMES = [
    'isRapid',
    'isHalfRapid',
    'isSecretArt',
    'isEsotericArt',
    'isMiracle',
    'isSpell',
    'isReaction',
    'hasUpkeep',
    'isStance',
    'isSong',
    'isTransformation',
] as const satisfies readonly (keyof LyrianTrueAbilityFlags)[];

function matchesAbilityFilter(entry: LyrianAbilityEntry, filter: AbilityFilter): boolean {
    if (filter.kind !== undefined && entry.kind !== filter.kind) return false;
    if (filter.custom !== undefined && entry.custom !== filter.custom) return false;
    if (filter.keyword !== undefined) {
        if (entry.kind !== 'true') return false;
        const keyword = normalizedLookup(filter.keyword);
        if (!keyword || !entry.ability.keywords.some((k) => normalizedLookup(k) === keyword)) {
            return false;
        }
    }
    for (const flag of FLAG_NAMES) {
        const wanted = filter[flag];
        if (wanted === undefined) continue;
        if (entry.kind !== 'true') return false;
        if (entry.ability.flags[flag] !== wanted) return false;
    }
    return true;
}

export function listAbilities(filter: AbilityFilter = {}): LyrianAbilityEntry[] {
    const { entries } = getCatalogIndex();
    return [...entries, ...customAbilities].filter((entry) => matchesAbilityFilter(entry, filter));
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function isSubsequence(needle: string, haystack: string): boolean {
    let i = 0;
    for (const ch of haystack) {
        if (ch === needle[i]) i += 1;
        if (i === needle.length) return true;
    }
    return i === needle.length;
}

/** Score ladder mirrors searchLyrianCatalog (name > ids > text > fuzzy). */
function scoreAbilityEntry(entry: LyrianAbilityEntry, q: string): number | undefined {
    const ability = entry.ability;
    const nameNorm = normalizedLookup(ability.name);
    if (nameNorm === q) return 100;
    if (normalizedLookup(ability.id) === q
        || normalizedLookup(ability.indexId) === q
        || normalizedLookup(ability.slug) === q) return 95;
    if (nameNorm.startsWith(q)) return 80;
    if (nameNorm.includes(q)) return 65;
    if (ability.slug.toLowerCase().includes(q)) return 50;
    const text = entry.kind === 'true'
        ? `${entry.ability.description} ${entry.ability.requirement} ${entry.ability.otherCosts}`
        : entry.ability.benefits.join(' ');
    if (text.toLowerCase().includes(q)) return 30;
    if (isSubsequence(q, nameNorm)) {
        return 20 + Math.round((10 * q.length) / Math.max(nameNorm.length, 1));
    }
    return undefined;
}

export function searchAbilities(query: string, filter: AbilityFilter = {}): LyrianAbilityEntry[] {
    const q = normalizedLookup(query);
    if (!q) return [];
    const scored = listAbilities(filter)
        .map((entry) => ({ entry, score: scoreAbilityEntry(entry, q) }))
        .filter((s): s is { entry: LyrianAbilityEntry; score: number } => s.score !== undefined);
    scored.sort((a, b) => b.score - a.score
        || a.entry.ability.name.localeCompare(b.entry.ability.name)
        || a.entry.ability.slug.localeCompare(b.entry.ability.slug));
    return scored.map((s) => s.entry);
}

// ---------------------------------------------------------------------------
// Upgrade families
// ---------------------------------------------------------------------------

/**
 * All abilities (catalog + custom) sharing the queried ability's family key,
 * ordered by tier. A string query resolves by name/id first, falling back to
 * treating the string itself as the ability name.
 */
export function getAbilityUpgradeFamily(
    ability: LyrianAbilityEntry | string,
): LyrianAbilityUpgradeFamily {
    const name = typeof ability === 'string'
        ? getAbility(ability)?.ability.name ?? ability
        : ability.ability.name;
    const familyKey = getAbilityFamilyKey(name);
    const members: LyrianAbilityFamilyMember[] = [];
    for (const entry of [...getCatalogIndex().entries, ...customAbilities]) {
        const entryName = entry.ability.name;
        if (getAbilityFamilyKey(entryName) !== familyKey) continue;
        const tier = parseUpgradeTier(entryName).tier;
        if (entry.kind === 'true') {
            members.push({ tier, kind: 'true', custom: entry.custom, ability: entry.ability });
        } else {
            members.push({ tier, kind: 'key', custom: entry.custom, ability: entry.ability });
        }
    }
    members.sort(compareFamilyMembers);
    return {
        familyKey,
        members,
        root: members.length > 0 ? memberToEntry(members[0]) : undefined,
    };
}