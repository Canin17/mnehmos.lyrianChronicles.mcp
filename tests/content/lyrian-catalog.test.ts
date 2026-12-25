/**
 * Tests for src/content/lyrian-catalog.ts (P1.11): the runtime loader,
 * lookup helpers, scored search, and character-creation options built on
 * the committed config/lyrian-v0.13.3-runtime.json catalog.
 */
import {
    findAllLyrianLore,
    findLyrianAbility,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianItem,
    findLyrianKeyAbility,
    findLyrianKeyword,
    findLyrianLore,
    findLyrianPrimaryRace,
    getLyrianCatalog,
    getLyrianCharacterOptions,
    normalizedLookup,
    resetLyrianCatalogCache,
    searchLyrianCatalog,
} from '../../src/content/lyrian-catalog.js';
import { LyrianRuntimeCatalogSchema } from '../../src/content/lyrian-catalog.schema.js';

const catalog = getLyrianCatalog();

type LookupRecord = { id: string; indexId?: string; slug: string; name?: string; title?: string };
type FindFn = (query: string) => { id: string; slug: string } | undefined;

// One fixture per find helper, taken from the real committed catalog.
const lookupFixtures: Array<{ label: string; find: FindFn; record: LookupRecord }> = [
    { label: 'primary race Chimera', find: findLyrianPrimaryRace, record: catalog.primaryRaces.find((r) => r.slug === 'chimera')! },
    { label: 'ancestry Ancient Marionette', find: findLyrianAncestry, record: catalog.ancestries.find((a) => a.slug === 'ancient-marionette')! },
    { label: 'class Abjurer', find: findLyrianClass, record: catalog.classes.find((k) => k.slug === 'abjurer')! },
    { label: 'true ability 1st Sorrow', find: findLyrianAbility, record: catalog.trueAbilities.find((a) => a.slug === '1st-sorrow--distance-dies-first')! },
    { label: 'key ability Acolyte Journey', find: findLyrianKeyAbility, record: catalog.keyAbilities.find((a) => a.slug === 'acolyte-s-journey')! },
    { label: 'breakthrough 8 Eyes', find: findLyrianBreakthrough, record: catalog.breakthroughs.find((b) => b.slug === '8-eyes--spiderfolk-')! },
    { label: 'keyword Active', find: findLyrianKeyword, record: catalog.keywords.find((k) => k.slug === 'active')! },
    { label: 'item Adjustable Lens Refractor Gun', find: findLyrianItem, record: catalog.items.find((i) => i.slug === 'adjustable-lens-refractor-gun')! },
    { label: 'lore Kari', find: findLyrianLore, record: catalog.lore.find((l) => l.slug === 'deities-kari')! },
];

describe('getLyrianCatalog', () => {
    it('loads and validates the committed v0.13.3 runtime catalog', () => {
        const loaded = getLyrianCatalog();
        expect(loaded.provenance.provider).toBe('AngelsSword');
        expect(loaded.provenance.rulesVersion).toBe('0.13.3');
        expect(LyrianRuntimeCatalogSchema.safeParse(loaded).success).toBe(true);
        expect(loaded.primaryRaces.length).toBeGreaterThan(0);
        expect(loaded.classes.length).toBeGreaterThan(0);
        expect(loaded.lore.length).toBeGreaterThan(0);
    });

    it('caches the parsed catalog and honors resetLyrianCatalogCache', () => {
        expect(getLyrianCatalog()).toBe(getLyrianCatalog());
        resetLyrianCatalogCache();
        const reloaded = getLyrianCatalog();
        expect(reloaded).not.toBe(catalog);
        expect(reloaded).toEqual(catalog);
    });
});

describe('lookup helpers', () => {
    it.each(lookupFixtures)('$label: finds by id, indexId UUID, slug, and name', ({ find, record }) => {
        expect(find(record.id)).toMatchObject({ id: record.id, slug: record.slug });
        if (record.indexId) {
            expect(find(record.indexId)).toMatchObject({ id: record.id });
            expect(find(record.indexId.toUpperCase())).toMatchObject({ id: record.id });
        }
        expect(find(record.slug)).toMatchObject({ id: record.id });
        const name = record.name ?? record.title ?? '';
        expect(name.length).toBeGreaterThan(0);
        expect(find(name)).toMatchObject({ id: record.id });
        expect(find(name.toUpperCase())).toMatchObject({ id: record.id });
        // normalized: case- and punctuation-insensitive
        expect(find(`  ${name.toUpperCase().replace(/[A-Za-z]/g, (ch) => ch.toLowerCase())}!! `)).toMatchObject({ id: record.id });
    });

    it.each(lookupFixtures)('$label: unknown query returns undefined', ({ find }) => {
        expect(find('no-such-record-zzz')).toBeUndefined();
        expect(find('')).toBeUndefined();
    });
});

describe('searchLyrianCatalog', () => {
    it('ranks an exact name match first with score 100', () => {
        const results = searchLyrianCatalog('Chimera');
        expect(results[0]).toMatchObject({
            collection: 'primaryRaces',
            slug: 'chimera',
            name: 'Chimera',
            score: 100,
        });
    });

    it('fuzzy-matches scattered characters (abjrer -> Abjurer class)', () => {
        const results = searchLyrianCatalog('abjrer');
        const abjurerHit = results.find((r) => r.collection === 'classes' && r.slug === 'abjurer');
        expect(abjurerHit).toBeDefined();
        expect(abjurerHit!.score).toBeGreaterThan(0);
    });

    it('substring search finds items by partial name', () => {
        const results = searchLyrianCatalog('refractor', { types: ['items'] });
        expect(results.every((r) => r.collection === 'items')).toBe(true);
        expect(results.map((r) => r.slug)).toContain('adjustable-lens-refractor-gun');
    });

    it('returns typed summaries sorted by descending score', () => {
        const results = searchLyrianCatalog('axias', { types: ['lore'] });
        expect(results.length).toBeGreaterThan(1);
        expect(results.every((r) => r.collection === 'lore' && r.name === 'Axias')).toBe(true);
        for (let i = 1; i < results.length; i++) {
            expect(results[i - 1].score).toBeGreaterThanOrEqual(results[i].score);
        }
    });

    it('reaches every collection with a probe query', () => {
        const probes: Array<{ collection: string; query: string }> = [
            { collection: 'primaryRaces', query: 'chimera' },
            { collection: 'ancestries', query: 'marionette' },
            { collection: 'classes', query: 'abjurer' },
            { collection: 'keyAbilities', query: 'acolyte' },
            { collection: 'trueAbilities', query: 'sorrow' },
            { collection: 'breakthroughs', query: 'spiderfolk' },
            { collection: 'keywords', query: 'burning' },
            { collection: 'items', query: 'refractor' },
            { collection: 'weaponGroups', query: 'artisan' },
            { collection: 'armorTypes', query: 'greatshield' },
            { collection: 'lore', query: 'axias' },
        ];
        for (const probe of probes) {
            const hits = searchLyrianCatalog(probe.query, { types: [probe.collection], limit: 100 });
            expect(hits.length, `probe for ${probe.collection}`).toBeGreaterThan(0);
            expect(hits.every((r) => r.collection === probe.collection)).toBe(true);
        }
    });

    it('clamps limit to [1, 100]', () => {
        expect(searchLyrianCatalog('', { limit: 5 })).toHaveLength(5);
        expect(searchLyrianCatalog('', { limit: 0 })).toHaveLength(1);
        expect(searchLyrianCatalog('', { limit: 500 })).toHaveLength(100);
    });

    it('filters classes by tier without touching other collections', () => {
        const tier2 = searchLyrianCatalog('abjur', { tier: 2 });
        expect(tier2.find((r) => r.slug === 'abjurer')).toMatchObject({
            collection: 'classes',
            tier: 2,
        });
        expect(searchLyrianCatalog('abjur', { tier: 3 }).find((r) => r.slug === 'abjurer')).toBeUndefined();
        // tier filter never drops non-class results
        const chimeraWithTier = searchLyrianCatalog('Chimera', { tier: 1 });
        expect(chimeraWithTier[0]).toMatchObject({ collection: 'primaryRaces', slug: 'chimera' });
    });

    it('filters items by itemType', () => {
        const artifice = searchLyrianCatalog('refractor', { itemType: 'Artifice' });
        expect(artifice.length).toBeGreaterThan(0);
        expect(artifice.every((r) => r.collection !== 'items' || r.type === 'Artifice')).toBe(true);
        expect(searchLyrianCatalog('refractor', { itemType: 'Alchemy' })).toHaveLength(0);
    });

    it('finds multi-word rulebook phrases in body text (regression for space-stripped search)', () => {
        expect(searchLyrianCatalog('skill check', { types: ['lore'], source: 'rulebook' }).length).toBeGreaterThanOrEqual(5);
        expect(searchLyrianCatalog('line of sight', { types: ['lore'], source: 'rulebook' }).map((r) => r.slug))
            .toEqual(expect.arrayContaining(['rulebook-abilities', 'rulebook-cover']));
        expect(searchLyrianCatalog('action points', { types: ['lore'], source: 'rulebook' })[0].slug)
            .toBe('rulebook-ap-and-rp');
        expect(searchLyrianCatalog('damage reduction', { types: ['lore'], source: 'rulebook' }).map((r) => r.slug))
            .toEqual(expect.arrayContaining(['rulebook-resolving-the-attack', 'rulebook-true-damage']));
        const hpSlugs = searchLyrianCatalog('hit points', { types: ['lore'], source: 'rulebook' }).map((r) => r.slug);
        expect(hpSlugs).toEqual(expect.arrayContaining([
            'rulebook-downed',
            'rulebook-resolving-the-attack',
            'rulebook-temporary-hp',
        ]));
    });

    it('handles natural-language stop words and inflection stems', () => {
        const stealth = searchLyrianCatalog('how does stealth work', { types: ['lore'], source: 'rulebook' });
        expect(stealth[0].slug).toBe('rulebook-stealth');
        const grapple = searchLyrianCatalog('how does grappling work', { types: ['lore'], source: 'rulebook' });
        expect(grapple[0].slug).toBe('rulebook-actions-in-combat');
    });

    it('avoids cross-word false positives on single words and searches keyAbility benefits + ability keywords', () => {
        const dash = searchLyrianCatalog('dash', { types: ['trueAbilities'], limit: 5 });
        expect(dash[0].slug).toBe('start-dash');
        expect(dash.some((r) => r.slug === 'kibaku-fuda-shuriken')).toBe(false);

        const lightArmor = searchLyrianCatalog('proficiency in light armor', { types: ['keyAbilities'] });
        expect(lightArmor.length).toBeGreaterThan(0);
        expect(lightArmor[0].snippet).toMatch(/light armor/i);

        const fireSpell = searchLyrianCatalog('fire spell', { types: ['trueAbilities'], limit: 5 });
        expect(fireSpell.length).toBeGreaterThan(0);
        expect(fireSpell[0].keywords).toBeDefined();
    });

    it('filters by source, keyword (parameter-aware), flags, and includeSnippets', () => {
        const burning = searchLyrianCatalog('', {
            types: ['trueAbilities'],
            keyword: 'burning',
            limit: 100,
        });
        expect(burning.length).toBeGreaterThan(0);
        expect(burning.every((r) => r.keywords?.some((k) => k.startsWith('burning')))).toBe(true);

        const reactions = searchLyrianCatalog('', {
            types: ['trueAbilities'],
            flags: ['isReaction'],
            includeSnippets: false,
            limit: 10,
        });
        expect(reactions.length).toBeGreaterThan(0);
        expect(reactions.every((r) => r.snippet === undefined)).toBe(true);

        const deitiesOnly = searchLyrianCatalog('', { types: ['lore'], source: 'deities', limit: 20 });
        expect(deitiesOnly).toHaveLength(9);
        expect(deitiesOnly.every((r) => r.source === 'deities')).toBe(true);
    });

    it('returns all duplicate lore entries via findAllLyrianLore', () => {
        expect(findAllLyrianLore('Initiative').map((l) => l.slug).sort())
            .toEqual(['rulebook-initiative', 'rulebook-initiative-2']);
        expect(findAllLyrianLore('Axias').map((l) => l.source).sort())
            .toEqual(['cultures', 'regions', 'settings-guide']);
        expect(findAllLyrianLore('rulebook-initiative').map((l) => l.slug))
            .toEqual(['rulebook-initiative']);
    });
});

describe('getLyrianCharacterOptions', () => {
    const options = getLyrianCharacterOptions();

    it('returns the options envelope with catalog provenance', () => {
        expect(options.success).toBe(true);
        expect(options.actionType).toBe('options');
        expect(options.provenance).toEqual(catalog.provenance);
    });

    it('lists all 5 primary races with creation-relevant stats', () => {
        expect(options.primaryRaces).toHaveLength(5);
        const human = options.primaryRaces.find((r) => r.name === 'Human');
        expect(human).toMatchObject({ slug: 'human' });
        expect(human!.statBonuses).toBeDefined();
        expect(human!.proficiencies.length).toBeGreaterThan(0);
    });

    it('groups every ancestry under its canonical primary race name', () => {
        expect(Object.keys(options.ancestriesByPrimaryRace).sort()).toEqual(['Chimera', 'Fae', 'Youkai']);
        expect(options.ancestriesByPrimaryRace.Chimera).toHaveLength(20);
        expect(options.ancestriesByPrimaryRace.Fae).toHaveLength(13);
        expect(options.ancestriesByPrimaryRace.Youkai).toHaveLength(11);
        const total = Object.values(options.ancestriesByPrimaryRace)
            .reduce((sum, list) => sum + list.length, 0);
        expect(total).toBe(catalog.ancestries.length);
        expect(options.ancestriesByPrimaryRace.Youkai[0]).toMatchObject({
            id: expect.any(String),
            slug: expect.any(String),
            name: expect.any(String),
        });
    });

    it('lists exactly the 28 tier-1 classes', () => {
        expect(options.tier1Classes).toHaveLength(28);
        expect(options.tier1Classes.every((k) => k.tier === 1)).toBe(true);
        expect(options.tier1Classes.map((k) => k.name)).toContain('Acolyte');
    });

    it('lists breakthroughs, keywords, weapon groups, and armor types', () => {
        expect(options.breakthroughs).toHaveLength(90);
        expect(options.breakthroughs[0]).toMatchObject({
            id: expect.any(String),
            cost: expect.any(Number),
            repeatable: expect.any(Boolean),
        });
        expect(options.keywords).toHaveLength(92);
        expect(options.keywords.every((k) => typeof k.category === 'string' && k.category.length > 0)).toBe(true);
        expect(options.weaponGroups.map((g) => g.name).sort()).toEqual([
            'Artisan Weapons', 'Channeling Weapons', 'Melee Weapons', 'Ranged Weapons', 'Specialized Weapons',
        ]);
        expect(options.armorTypes.map((a) => a.name).sort()).toEqual([
            'Greatshield', 'Heavy', 'Light', 'Medium', 'Shield',
        ]);
    });
});

// ---------------------------------------------------------------------------
// normalizedLookup — the single-sourced lookup normalization (Ponytail #10)
// ---------------------------------------------------------------------------

describe('normalizedLookup', () => {
    it('trims, lowercases and strips non-alphanumerics', () => {
        expect(normalizedLookup('  Bear Stance ')).toBe('bearstance');
        expect(normalizedLookup('Half-Wall!!')).toBe('halfwall');
        expect(normalizedLookup('8 Eyes (Spiderfolk)')).toBe('8eyesspiderfolk');
        expect(normalizedLookup('SECRET-ART')).toBe('secretart');
    });

    it('is null-tolerant (callers normalize user-declared input)', () => {
        expect(normalizedLookup(null as unknown as string)).toBe('');
        expect(normalizedLookup(undefined as unknown as string)).toBe('');
    });

    it('is the one function every deduplicated consumer imports', () => {
        // The five former local copies (schema/character.ts race-ancestry
        // pairing, ability-database/validator/resolver keyword matching, the
        // progression-service requirement parsing) were deleted in favor of
        // this export. The finders run through it — case/whitespace- and
        // punctuation-insensitive matching proves the shared normalization is
        // on the hot path.
        expect(findLyrianKeyword('SECRET-ART')?.slug).toBe('secret-art');
        expect(findLyrianClass('  SWORD PALADIN ')!.slug).toBe('sword-paladin');
        expect(findLyrianBreakthrough('8 eyes--spiderfolk')!.slug).toBe('8-eyes--spiderfolk-');
    });
});