/**
 * Lyrian Chronicles v0.13.3 — Ability Database tests (P7.1).
 *
 * The database is backed by the runtime catalog
 * (config/lyrian-v0.13.3-runtime.json via getLyrianCatalog()):
 * 973 True Abilities + 182 Key Abilities.
 *
 * Entry shape: `{ kind, custom, ability }` — the record is pristine under
 * `ability`; `kind` discriminates the collection.
 *
 * Coverage:
 * - corpus totals and per-kind counts
 * - unified lookups by name / slug / id / indexId UUID, case- and
 *   dash-insensitive (same normalization as lyrian-catalog.ts)
 * - true/key collision resolution (36 slugs and 43 names exist in BOTH
 *   collections; getAbility must prefer the true ability)
 * - upgrade family grouping: 22 real families in the corpus
 *   (Fireball / Fireball II, Devastating Strike / II / III, ...),
 *   roman AND arabic numeral detection, tier ordering, cross-kind
 *   grouping, custom-ability participation
 * - flag + keyword filters
 * - search ranking
 * - custom ability registration / unregistration / reset isolation
 */

import {
    getAbility,
    getTrueAbility,
    getKeyAbility,
    listAbilities,
    searchAbilities,
    getAbilityFamilyKey,
    getAbilityUpgradeFamily,
    registerCustomAbility,
    unregisterCustomAbility,
    clearCustomAbilities,
    registerPresetEnemyAbilities,
    type AbilityFilter,
    type CustomAbilityInput,
} from '../../../src/engine/magic/ability-database';

// ---------------------------------------------------------------------------
// Fixtures pinned from config/lyrian-v0.13.3-runtime.json (v0.13.3 corpus)
// ---------------------------------------------------------------------------

const FIREBALL_INDEX_ID = '0fe2d8bf-0ee9-4a7b-9d60-caa6f918e8d8';
const FIREBALL_II_INDEX_ID = '6b93f8ac-9ad8-4458-a3db-be8b636d13f5';
const DRAW_ELEMENTS_TA_INDEX_ID = 'f8c3cbae-1fed-4c8e-8557-1fa232a546f3';
const DRAW_ELEMENTS_II_KA_INDEX_ID = '0d56140f-a915-4511-821a-fa32827336f4';

const CUSTOM_RAPID: CustomAbilityInput = {
    name: 'Test Rapid Strike',
    slug: 'test-rapid-strike',
    keywords: ['strike'],
    flags: { isRapid: true },
};

const CUSTOM_SLOW: CustomAbilityInput = {
    name: 'Test Slow Curse',
    slug: 'test-slow-curse',
    keywords: ['curse'],
};

// ---------------------------------------------------------------------------
// Corpus totals
// ---------------------------------------------------------------------------

describe('ability-database corpus totals', () => {
    it('loads all 973 True Abilities and 182 Key Abilities from the catalog', () => {
        const all = listAbilities();
        expect(all.length).toBe(973 + 182);
        expect(all.filter((a) => a.kind === 'true')).toHaveLength(973);
        expect(all.filter((a) => a.kind === 'key')).toHaveLength(182);
    });

    it('exposes every catalog ability through listAbilities with stable identity', () => {
        const seen = new Set(listAbilities().map((a) => `${a.kind}:${a.ability.slug}`));
        expect(seen.size).toBe(973 + 182);
    });
});

// ---------------------------------------------------------------------------
// Unified lookups
// ---------------------------------------------------------------------------

describe('ability-database lookups', () => {
    it('getAbility resolves a true ability by name, slug, id and indexId UUID', () => {
        const expected = getTrueAbility('Fireball')!;
        expect(expected.ability.name).toBe('Fireball');
        expect(expected.kind).toBe('true');
        expect(expected.custom).toBe(false);

        expect(getAbility('Fireball')).toEqual(expected);
        expect(getAbility('fireball')).toEqual(expected);
        expect(getAbility('FIRE-BALL')).toEqual(expected);
        expect(getAbility('fire_ball')).toEqual(expected);
        expect(getAbility('fireball-ii')!.ability.name).toBe('Fireball II');
        expect(getAbility(expected.ability.id)).toEqual(expected);
        expect(getAbility(FIREBALL_INDEX_ID)).toEqual(expected);
        expect(getAbility(FIREBALL_II_INDEX_ID)!.ability.name).toBe('Fireball II');
    });

    it('getAbility resolves key abilities by name and indexId', () => {
        const ka = getKeyAbility("Acolyte's Journey")!;
        expect(ka.kind).toBe('key');
        expect(ka.ability.benefits.length).toBeGreaterThan(0);
        expect(getAbility(ka.ability.indexId)).toEqual(ka);
        expect(getAbility('acolytes-journey')).toEqual(ka);
    });

    it('getTrueAbility / getKeyAbility stay inside their collection', () => {
        // Draw Elements exists in BOTH collections; the typed getters
        // must not cross over.
        const ta = getTrueAbility('Draw Elements')!;
        const ka = getKeyAbility('Draw Elements')!;
        expect(ta.kind).toBe('true');
        expect(ta.ability.indexId).toBe(DRAW_ELEMENTS_TA_INDEX_ID);
        expect(ka.kind).toBe('key');
        expect(ka.ability.indexId).not.toBe(DRAW_ELEMENTS_TA_INDEX_ID);
        expect(getTrueAbility(ka.ability.indexId)).toBeUndefined();
        expect(getKeyAbility(ta.ability.indexId)).toBeUndefined();
    });

    it('unified getAbility prefers the true ability on name/slug collisions', () => {
        // 43 names and 36 slugs are shared between the collections.
        expect(getAbility('Draw Elements')!.kind).toBe('true');
        expect(getAbility('draw-elements-ii')!.kind).toBe('true');
        expect(getAbility('Status Assessment II')!.kind).toBe('true');
        // Key-only names still resolve.
        expect(getAbility("Acolyte's Journey")!.kind).toBe('key');
    });

    it('returns undefined for unknown queries', () => {
        expect(getAbility('totally-made-up-ability-xyz')).toBeUndefined();
        expect(getTrueAbility('Fireball')).toBeDefined();
        expect(getTrueAbility('totally-made-up-ability-xyz')).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// Upgrade family grouping
// ---------------------------------------------------------------------------

describe('ability-database upgrade families', () => {
    it('normalizes family keys, collapsing roman and arabic upgrades', () => {
        expect(getAbilityFamilyKey('Fireball')).toBe('fireball');
        expect(getAbilityFamilyKey('Fireball II')).toBe('fireball');
        expect(getAbilityFamilyKey('fireball 2')).toBe('fireball');
        expect(getAbilityFamilyKey('Fireball  III')).toBe('fireball');
        expect(getAbilityFamilyKey('Devastating Strike III')).toBe('devastatingstrike');
        // Non-upgrade names keep their own key.
        expect(getAbilityFamilyKey('Fireball Barrage')).toBe('fireballbarrage');
        expect(getAbilityFamilyKey('Riposte')).toBe('riposte');
    });

    it('groups the real Fireball family (base + II) in tier order', () => {
        const family = getAbilityUpgradeFamily(getTrueAbility('Fireball')!);
        expect(family.members.map((m) => m.ability.name)).toEqual(['Fireball', 'Fireball II']);
        expect(family.members.map((m) => m.tier)).toEqual([1, 2]);
        expect(family.familyKey).toBe('fireball');
        expect(family.root!.kind).toBe('true');
        expect(family.root!.ability).toEqual(family.members[0].ability);
    });

    it('groups three-tier families (Devastating Strike, Status Assessment)', () => {
        const ds = getAbilityUpgradeFamily(getTrueAbility('Devastating Strike')!);
        expect(ds.members.map((m) => m.ability.name)).toEqual([
            'Devastating Strike',
            'Devastating Strike II',
            'Devastating Strike III',
        ]);
        expect(ds.members.map((m) => m.tier)).toEqual([1, 2, 3]);

        // Status Assessment: 3 true abilities + the key ability
        // 'Status Assessment II' — the family spans collections.
        const sa = getAbilityUpgradeFamily(getTrueAbility('Status Assessment')!);
        expect(sa.members.map((m) => `${m.kind}:${m.ability.name}:${m.tier}`)).toEqual([
            'true:Status Assessment:1',
            'true:Status Assessment II:2',
            'key:Status Assessment II:2',
            'true:Status Assessment III:3',
        ]);
    });

    it('does not merge distinct abilities into one family', () => {
        const family = getAbilityUpgradeFamily(getTrueAbility('Fireball Barrage')!);
        expect(family.familyKey).toBe('fireballbarrage');
        expect(family.members.map((m) => m.ability.name)).toEqual(['Fireball Barrage']);
    });

    it('accepts a name query and keeps roman/arabic variants in one family', () => {
        const family = getAbilityUpgradeFamily('Ki Blast II');
        expect(family.members.map((m) => m.ability.name)).toEqual(['Ki Blast', 'Ki Blast II']);
        // A homebrew-style arabic upgrade joins the same family key.
        const mixed = getAbilityUpgradeFamily('Magic Blast 2');
        expect(mixed.familyKey).toBe('magicblast');
    });

    it('groups key abilities within their own upgrade family', () => {
        // Draw Elements / Draw Elements II exist in BOTH collections, so the
        // family spans kinds: 4 members, ordered base-first per kind.
        const family = getAbilityUpgradeFamily(getKeyAbility('Draw Elements II')!);
        expect(getKeyAbility(DRAW_ELEMENTS_II_KA_INDEX_ID)!.ability.name).toBe('Draw Elements II');
        expect(family.familyKey).toBe('drawelements');
        expect(family.members.map((m) => `${m.kind}:${m.ability.name}:${m.tier}`)).toEqual([
            'true:Draw Elements:1',
            'key:Draw Elements:1',
            'true:Draw Elements II:2',
            'key:Draw Elements II:2',
        ]);
    });

    it('treats a suffix-only ability as its own family root at its tier', () => {
        // Steady Craft II exists in the corpus with NO base ability.
        const orphan = getTrueAbility('Steady Craft II')!;
        const family = getAbilityUpgradeFamily(orphan);
        expect(family.familyKey).toBe('steadycraft');
        expect(family.members).toHaveLength(1);
        expect(family.members[0].tier).toBe(2);
        expect(family.root).toEqual(orphan);
    });
});

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

describe('ability-database filters', () => {
    it('filters true abilities by flags (catalog counts)', () => {
        const counts: Array<[keyof AbilityFilter, number]> = [
            ['isRapid', 32],
            ['isSecretArt', 81],
            ['isMiracle', 2],
            ['isSpell', 155],
            ['isReaction', 65],
            ['hasUpkeep', 36],
            ['isStance', 22],
            ['isSong', 13],
            ['isTransformation', 10],
        ];
        for (const [flag, expected] of counts) {
            const filtered = listAbilities({ kind: 'true', [flag]: true } as AbilityFilter);
            expect(filtered, `flag ${String(flag)}`).toHaveLength(expected);
            for (const entry of filtered) {
                if (entry.kind !== 'true') throw new Error('kind filter leaked');
                expect((entry.ability.flags as Record<string, boolean>)[flag]).toBe(true);
            }
        }
    });

    it('filtering by a false flag excludes set abilities', () => {
        const rapid = listAbilities({ kind: 'true', isRapid: true } as AbilityFilter);
        const notRapid = listAbilities({ kind: 'true', isRapid: false } as AbilityFilter);
        expect(notRapid.length).toBe(973 - rapid.length);
        const rapidIds = new Set(rapid.map((a) => a.ability.indexId));
        expect(notRapid.every((a) => !rapidIds.has(a.ability.indexId))).toBe(true);
    });

    it('filters by keyword (case-insensitive)', () => {
        const trickAttacks = listAbilities({ keyword: 'trick-attack' } as AbilityFilter);
        expect(trickAttacks.length).toBe(5);
        for (const entry of trickAttacks) {
            expect(entry.kind).toBe('true');
            if (entry.kind === 'true') {
                expect(entry.ability.keywords).toContain('trick-attack');
            }
        }
        expect(listAbilities({ keyword: 'TRICK-ATTACK' } as AbilityFilter)).toHaveLength(5);
        expect(listAbilities({ keyword: 'no-such-keyword' } as AbilityFilter)).toHaveLength(0);
    });

    it('combines kind + keyword + flag filters', () => {
        const filtered = listAbilities({
            kind: 'true',
            keyword: 'fire',
            isSpell: true,
        } as AbilityFilter);
        expect(filtered.length).toBeGreaterThan(0);
        for (const entry of filtered) {
            if (entry.kind !== 'true') throw new Error('kind filter leaked');
            expect(entry.ability.keywords).toContain('fire');
            expect(entry.ability.flags.isSpell).toBe(true);
        }
    });

    it('keyword filter excludes key abilities (they carry no keywords)', () => {
        const filtered = listAbilities({ keyword: 'teleport' } as AbilityFilter);
        expect(filtered.every((a) => a.kind === 'true')).toBe(true);
        expect(filtered.length).toBe(17);
    });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe('ability-database search', () => {
    it('ranks exact name matches first', () => {
        const results = searchAbilities('fireball');
        expect(results[0].ability.name).toBe('Fireball');
        expect(results[0].kind).toBe('true');
        expect(results.some((r) => r.ability.name === 'Fireball II')).toBe(true);
    });

    it('searches across both collections and respects filters', () => {
        const results = searchAbilities('draw elements', { kind: 'key' });
        expect(results.length).toBeGreaterThan(0);
        for (const r of results) expect(r.kind).toBe('key');
        expect(results.some((r) => r.ability.name === 'Draw Elements II')).toBe(true);
    });

    it('returns an empty list for unmatched queries', () => {
        expect(searchAbilities('zzzqqqxxx')).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// Custom ability registration
// ---------------------------------------------------------------------------

describe('ability-database custom abilities', () => {
    afterEach(() => {
        clearCustomAbilities();
    });

    it('registers a custom ability and finds it through every lookup', () => {
        registerCustomAbility(CUSTOM_RAPID);

        const found = getAbility('Test Rapid Strike');
        expect(found).toBeDefined();
        expect(found!.kind).toBe('true');
        expect(found!.custom).toBe(true);
        expect(found!.ability.slug).toBe('test-rapid-strike');
        expect(found!.ability.indexId).toBe('');
        expect(getAbility('test-rapid-strike')).toEqual(found);
        expect(getTrueAbility('test rapid strike')).toEqual(found);
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(1);
    });

    it('applies flag and keyword filters to custom abilities', () => {
        registerCustomAbility(CUSTOM_RAPID);
        registerCustomAbility(CUSTOM_SLOW);

        const rapid = listAbilities({ custom: true, isRapid: true } as AbilityFilter);
        expect(rapid).toHaveLength(1);
        expect(rapid[0].ability.slug).toBe('test-rapid-strike');

        const cursed = listAbilities({ custom: true, keyword: 'curse' } as AbilityFilter);
        expect(cursed).toHaveLength(1);
        expect(cursed[0].ability.slug).toBe('test-slow-curse');
    });

    it('derives a slug from the name when none is provided', () => {
        registerCustomAbility({ name: "Homebrew: Flare Bolt" });
        const found = getAbility('Homebrew: Flare Bolt');
        expect(found).toBeDefined();
        expect(found!.ability.slug).toBe('homebrew-flare-bolt');
        expect(found!.ability.id).toBe('homebrew-flare-bolt');
    });

    it('registers custom key abilities separately from true abilities', () => {
        registerCustomAbility({ name: 'Homebrew Path', kind: 'key', benefits: ['You gain +1'] });
        const found = getAbility('Homebrew Path');
        expect(found!.kind).toBe('key');
        expect(found!.custom).toBe(true);
        if (found!.kind === 'key') {
            expect(found!.ability.benefits).toEqual(['You gain +1']);
        }
        expect(getKeyAbility('homebrew-path')).toEqual(found);
        expect(getTrueAbility('Homebrew Path')).toBeUndefined();
    });

    it('places custom abilities into upgrade families', () => {
        registerCustomAbility({ name: 'Homebrew Blast' });
        registerCustomAbility({ name: 'Homebrew Blast II' });

        const family = getAbilityUpgradeFamily('Homebrew Blast');
        expect(family.members.map((m) => `${m.ability.name}:${m.tier}`)).toEqual([
            'Homebrew Blast:1',
            'Homebrew Blast II:2',
        ]);
    });

    it('unregisters by slug or id and is idempotent', () => {
        registerCustomAbility(CUSTOM_RAPID);
        expect(unregisterCustomAbility('test-rapid-strike')).toBe(true);
        expect(getAbility('Test Rapid Strike')).toBeUndefined();
        expect(unregisterCustomAbility('test-rapid-strike')).toBe(false);

        registerCustomAbility(CUSTOM_RAPID);
        expect(unregisterCustomAbility('test-rapid-strike')).toBe(true);
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(0);
    });

    it('does not unregister catalog abilities', () => {
        expect(unregisterCustomAbility('fireball')).toBe(false);
        expect(getAbility('Fireball')).toBeDefined();
    });

    it('clearCustomAbilities removes every registration', () => {
        registerCustomAbility(CUSTOM_RAPID);
        registerCustomAbility(CUSTOM_SLOW);
        clearCustomAbilities();
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(0);
        expect(getAbility('Test Rapid Strike')).toBeUndefined();
        expect(listAbilities()).toHaveLength(973 + 182);
    });

    it('clearCustomAbilities isolates registrations between tests', () => {
        // This test runs after others registered customs; the shared
        // afterEach reset must have cleared them, so the count is exact.
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(0);
        registerCustomAbility(CUSTOM_SLOW);
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(1);
        clearCustomAbilities();
        expect(listAbilities({ custom: true } as AbilityFilter)).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// Preset enemy ability registration (BUG-09 / H3-10)
// ---------------------------------------------------------------------------
//
// The Fort Caen bestiary (src/data/creature-presets.ts) prints 33 distinct
// ability names; only Stratagem: Lightning resolves through the runtime
// catalog. The Skywrecked Heist crew prints 18 more; 7 of those resolve
// through the runtime catalog (Fireball, Flight, Charge, Slam, Downburst,
// Flame Weapon, Swallow Acrobatics). The Web Of Lies bestiary prints 26
// more (39 entries with duplicates). registerPresetEnemyAbilities()
// registers the rest so combat use_ability can resolve them like any other
// ability.

describe('preset enemy ability registration (BUG-09 / H3-10)', () => {
    afterEach(() => clearCustomAbilities());

    it('registers the Fort Caen bestiary abilities the catalog lacks', () => {
        // 33 Fort Caen + 18 Skywrecked Heist crew + 26 Web Of Lies distinct
        // preset ability names; 13 of them already resolve through the
        // runtime catalog (the catalog record wins) — Stratagem: Lightning,
        // Fireball, Flight, Charge, Slam, Downburst, Flame Weapon, Swallow
        // Acrobatics, plus the Web Of Lies' Spider Climb, Evasive Maneuver,
        // Devastating Strike, Bestial Command, Mana Razor.
        expect(registerPresetEnemyAbilities()).toBe(94);

        const regen = getAbility('Regeneration');
        expect(regen).toBeDefined();
        expect(regen!.custom).toBe(true);
        expect(regen!.kind).toBe('true');
        expect(getTrueAbility('Regeneration')!.ability.description).toContain('heal yourself');

        expect(getAbility('Isolated Strike')).toBeDefined();
        expect(getAbility('Gobbo Throw Rock')).toBeDefined();
        expect(getAbility('Stab & Run')).toBeDefined();
        expect(getAbility('Die for me')).toBeDefined();
    });

    it('parses the printed cost strings into discrete AP/RP/Mana costs', () => {
        registerPresetEnemyAbilities();
        // "1 AP, 1 Mana" (Regeneration)
        expect(getTrueAbility('Regeneration')!.ability.apCost).toBe(1);
        expect(getTrueAbility('Regeneration')!.ability.manaCost).toBe(1);
        // "2 AP, 1 Mana" (Stab & Run)
        expect(getTrueAbility('Stab & Run')!.ability.apCost).toBe(2);
        expect(getTrueAbility('Stab & Run')!.ability.manaCost).toBe(1);
        // "0 RP" (Die for me)
        expect(getTrueAbility('Die for me')!.ability.rpCost).toBe(0);
        // "2 AP, 2 Mana" (Astra Nova)
        expect(getTrueAbility('Astra Nova')!.ability.apCost).toBe(2);
        expect(getTrueAbility('Astra Nova')!.ability.manaCost).toBe(2);
        // null cost (Hardened Skin Mutation) stays null
        expect(getTrueAbility('Hardened Skin Mutation')!.ability.apCost).toBeNull();
    });

    it('carries the printed keywords (Sure Hit / Full Pierce drive P6.5 detection)', () => {
        registerPresetEnemyAbilities();
        expect(getTrueAbility('Isolated Strike')!.ability.keywords).toEqual(
            expect.arrayContaining(['Full-Pierce', 'Sure Hit']),
        );
    });

    it('keeps catalog-resolvable names on the catalog record', () => {
        registerPresetEnemyAbilities();
        const stratagem = getTrueAbility('Stratagem: Lightning')!;
        expect(stratagem.custom).toBe(false);
        expect(stratagem.ability.keywords).toContain('encounter-start');
    });

    it('is idempotent; clearCustomAbilities allows re-registration', () => {
        expect(registerPresetEnemyAbilities()).toBe(94);
        expect(registerPresetEnemyAbilities()).toBe(0);
        clearCustomAbilities();
        expect(getAbility('Regeneration')).toBeUndefined();
        expect(registerPresetEnemyAbilities()).toBe(94);
    });

    it('duplicate preset names register once — first roster entry wins', () => {
        registerPresetEnemyAbilities();
        // hobgoblin_fighter prints "(17)"; hobgoblin_tactician prints "(20)".
        expect(getTrueAbility('Regeneration')!.ability.description).toContain('(17)');
    });
});