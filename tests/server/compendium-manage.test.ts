/**
 * compendium_lookup (P1.12) — read-only Lyrian Chronicles v0.13.3 rules reference.
 *
 * Fixtures come from the committed runtime catalog
 * (config/lyrian-v0.13.3-runtime.json), same source as
 * tests/content/lyrian-catalog.test.ts.
 */
import {
    handleCompendiumLookup,
    CompendiumLookupTool,
} from '../../src/server/consolidated/compendium-manage.js';
import { ConsolidatedTools } from '../../src/server/consolidated/index.js';
import { buildConsolidatedRegistry } from '../../src/server/consolidated-registry.js';
import { handleLoadToolSchema } from '../../src/server/meta-tools.js';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog.js';

const ctx = { sessionId: 'compendium-test' };

// Deterministic catalog provenance: the generator excludes generatedAt and
// packHash from the hash, so this only moves when source data changes.
const PACK_HASH = '5d369c7b5611214eec177bc7bd5fbc7f651ed02c1a0151ff0c067d9827cd82f6';

async function call(args: Record<string, unknown>): Promise<Record<string, any>> {
    const response = await handleCompendiumLookup(args, ctx);
    expect(response.content).toHaveLength(1);
    return JSON.parse(response.content[0].text);
}

function expectProvenance(payload: Record<string, any>) {
    expect(payload.provenance).toEqual({
        provider: 'AngelsSword',
        rulesVersion: '0.13.3',
        packHash: PACK_HASH,
    });
}

describe('compendium_lookup tool definition', () => {
    it('is compendium_lookup and documents all nine actions', () => {
        expect(CompendiumLookupTool.name).toBe('compendium_lookup');
        const actions = [
            'search', 'get_class', 'get_ability', 'get_breakthrough',
            'get_keyword', 'get_race', 'get_item', 'get_lore', 'get_rule',
        ];
        for (const action of actions) {
            expect(CompendiumLookupTool.description).toContain(action);
            expect(CompendiumLookupTool.actionSchemas[action]).toBeDefined();
        }
    });

    it('registers as consolidated tool #32 with a meta descriptor', () => {
        // compendium_lookup stays entry #32; skill_manage (#33, P5.4) and the
        // Phase 10 downtime tools (#34-37, P10.5) were appended after it.
        expect(ConsolidatedTools).toHaveLength(37);
        const registry = buildConsolidatedRegistry();
        const entry = registry['compendium_lookup'];
        expect(entry).toBeDefined();
        expect(entry.metadata.category).toBe('meta');
        expect(entry.metadata.keywords).toContain('compendium');
        expect(entry.metadata.usageExample).toBe("compendium_lookup({ action: '...' })");
    });

    it('publishes action schema documentation through load_tool_schema', async () => {
        const result = await handleLoadToolSchema({ toolName: 'compendium_lookup' });
        expect('error' in result).toBe(false);
        if ('error' in result) throw new Error(result.error);
        expect(result.actionSchemas?.search.required).toEqual(
            expect.arrayContaining(['action', 'query']),
        );
        expect(result.actionSchemas?.get_class.required).toEqual(['action', 'query']);
        expect(result.actionSchemas?.search.aliases).toEqual(
            expect.arrayContaining(['find']),
        );
    });
});

describe('action: search', () => {
    it('ranks an exact name match first and stamps provenance', async () => {
        const payload = await call({ action: 'search', query: 'Chimera' });
        expect(payload.success).toBe(true);
        expect(payload.actionType).toBe('search');
        expectProvenance(payload);
        expect(payload.results[0]).toMatchObject({
            collection: 'primaryRaces',
            slug: 'chimera',
            name: 'Chimera',
            score: 100,
        });
        expect(payload.count).toBe(payload.results.length);
    });

    it('honors the types filter', async () => {
        const payload = await call({ action: 'search', query: 'Marionette', types: ['ancestries'] });
        expect(payload.results.length).toBeGreaterThan(0);
        for (const result of payload.results) {
            expect(result.collection).toBe('ancestries');
        }
        expect(payload.results[0].slug).toBe('ancient-marionette');
    });

    it('honors tier and itemType filters', async () => {
        const tier2 = await call({ action: 'search', query: 'abjur', tier: 2 });
        expect(tier2.results[0]).toMatchObject({ collection: 'classes', slug: 'abjurer', tier: 2 });
        const tier1 = await call({ action: 'search', query: 'abjur', tier: 1 });
        // The tier filter drops Abjurer (tier 2) from class results; the
        // true ability "Abjurer's Blast" still matches by name prefix.
        expect(tier1.results.some((r: any) => r.collection === 'classes' && r.slug === 'abjurer')).toBe(false);
        expect(tier1.results.some((r: any) => r.slug === 'abjurer-s-blast')).toBe(true);

        const artifice = await call({ action: 'search', query: 'refractor', types: ['items'], itemType: 'Artifice' });
        expect(artifice.results.map((r: any) => r.slug)).toEqual(
            expect.arrayContaining(['refractor-gun', 'adjustable-lens-refractor-gun']),
        );
        for (const result of artifice.results) {
            expect(result.type).toBe('Artifice');
        }
    });

    it('clamps to limit and returns zero results for nonsense', async () => {
        const limited = await call({ action: 'search', query: 'e', limit: 3 });
        expect(limited.results).toHaveLength(3);
        const none = await call({ action: 'search', query: 'zzznomatchzzz' });
        expect(none.success).toBe(true);
        expect(none.count).toBe(0);
    });

    it('supports source, keyword, flags, snippets, and supplement keyword discovery', async () => {
        const healingKw = await call({ action: 'search', query: 'healing', types: ['keywords'] });
        expect(healingKw.results[0]).toMatchObject({
            collection: 'keywords',
            slug: 'healing',
            isSupplement: true,
        });
        expect(healingKw.results[0].snippet).toContain('Hit Points');

        const reactionSpells = await call({
            action: 'search',
            query: '',
            types: ['trueAbilities'],
            flags: ['isReaction'],
            limit: 5,
        });
        expect(reactionSpells.count).toBe(5);
        expect(reactionSpells.filters.flags).toEqual(['isReaction']);

        const rulebookOnly = await call({
            action: 'search',
            query: 'line of sight',
            types: ['lore'],
            source: 'rulebook',
        });
        expect(rulebookOnly.results.length).toBeGreaterThanOrEqual(2);
        expect(rulebookOnly.results.every((r: any) => r.source === 'rulebook')).toBe(true);
    });
});

describe('action: get_class', () => {
    it('resolves Fighter with key abilities and the 7-step progression', async () => {
        const payload = await call({ action: 'get_class', query: 'Fighter' });
        expect(payload.success).toBe(true);
        expectProvenance(payload);
        expect(payload.class).toMatchObject({
            slug: 'fighter',
            name: 'Fighter',
            tier: 1,
            indexId: '00622212-0ce8-4c78-9a3d-dc88188d245a',
        });
        expect(payload.keyAbilities).toHaveLength(1);
        expect(payload.keyAbilities[0]).toMatchObject({
            indexId: 'e0e19be7-0e99-4566-9bb7-169dfb1157ee',
            name: "Fighter's Journey",
        });
        expect(payload.keyAbilities[0].benefits).toHaveLength(3);
        expect(payload.keyAbilities[0].associatedAbility).toBeNull();

        expect(payload.progression).toHaveLength(7);
        expect(payload.progression[0]).toMatchObject({ step: 1, kind: 'ability' });
        expect(payload.progression[0].ability).toMatchObject({ slug: 'charge', name: 'Charge' });
        expect(payload.progression[1]).toMatchObject({ step: 2, kind: 'skills' });
        expect(payload.progression[1].text).toContain('Athletics');
        expect(payload.progression[2].ability).toMatchObject({ slug: 'power-strike', name: 'Power Strike' });
        expect(payload.progression[3]).toMatchObject({ step: 4, kind: 'heart', text: 'You gain +1 Fitness.' });
        expect(payload.progression[4].ability).toMatchObject({ slug: 'slam', name: 'Slam' });
        expect(payload.progression[5]).toMatchObject({ step: 6, kind: 'soul' });
        expect(payload.progression[6]).toMatchObject({ step: 7, kind: 'ability', ultimate: true });
        expect(payload.progression[6].ability).toMatchObject({
            slug: 'defensive-flexibility',
            name: 'Defensive Flexibility',
        });
    });

    it('resolves by slug and by indexId UUID', async () => {
        const bySlug = await call({ action: 'get_class', query: 'fighter' });
        const byUuid = await call({ action: 'get_class', query: '00622212-0ce8-4c78-9a3d-dc88188d245a' });
        expect(bySlug.class.id).toBe('6a9e68822d5e42e3f51b7786');
        expect(byUuid.class.id).toBe(bySlug.class.id);
    });

    it('resolves Abjurer progression ability links', async () => {
        const payload = await call({ action: 'get_class', query: 'Abjurer' });
        expect(payload.class.tier).toBe(2);
        expect(payload.keyAbilities[0]).toMatchObject({ name: 'Spell Challenge' });
        expect(payload.progression[0].ability).toMatchObject({ slug: 'abjurer-s-blast' });
        expect(payload.progression[6].ability).toMatchObject({ name: 'Arcane Pull' });
    });

    it('suggests close matches when not found', async () => {
        const payload = await call({ action: 'get_class', query: 'abjur' });
        expect(payload.error).toBe('not_found');
        expectProvenance(payload);
        expect(payload.suggestions[0]).toMatchObject({
            collection: 'classes',
            slug: 'abjurer',
            name: 'Abjurer',
            score: 80,
        });
    });
});

describe('action: get_ability', () => {
    it('resolves a true ability by name and by UUID', async () => {
        const byName = await call({ action: 'get_ability', query: 'Charge' });
        expect(byName.success).toBe(true);
        expect(byName.abilityKind).toBe('true');
        expect(byName.ability).toMatchObject({
            slug: 'charge',
            name: 'Charge',
            indexId: '2a259932-86db-44da-b716-2bb172e14938',
        });
        const byUuid = await call({ action: 'get_ability', query: '63b690aa-183e-4fa0-ac41-f928de091e16' });
        expect(byUuid.ability).toMatchObject({
            slug: '1st-sorrow--distance-dies-first',
            name: '1st Sorrow: Distance Dies First',
        });
        expect(byUuid.ability.keywords).toEqual(expect.arrayContaining(['teleport']));
    });

    it('resolves a key ability and its associated true ability', async () => {
        const payload = await call({ action: 'get_ability', query: 'Adventurer Essentials' });
        expect(payload.abilityKind).toBe('key');
        expect(payload.ability).toMatchObject({
            slug: 'adventurer-essentials',
            name: 'Adventurer Essentials',
        });
        expect(payload.associatedAbility).toMatchObject({
            slug: 'presence-concealment',
            name: 'Presence Concealment',
        });
    });

    it('suggests close matches when not found', async () => {
        const payload = await call({ action: 'get_ability', query: 'charg' });
        expect(payload.error).toBe('not_found');
        expect(payload.suggestions[0]).toMatchObject({
            collection: 'trueAbilities',
            slug: 'charge',
            score: 80,
        });
    });

    it('resolves keywords and disambiguates shared true/key ability names via kind', async () => {
        const withKeywords = await call({ action: 'get_ability', query: '1st Sorrow: Distance Dies First' });
        expect(withKeywords.resolvedKeywords).toEqual(
            expect.arrayContaining([expect.objectContaining({ slug: 'teleport' })]),
        );

        const defaultMatch = await call({ action: 'get_ability', query: 'Advanced Artificing' });
        expect(defaultMatch.abilityKind).toBe('true');
        expect(defaultMatch.alternates).toEqual([
            expect.objectContaining({ kind: 'key', slug: 'advanced-artificing' }),
        ]);

        const keyOnly = await call({ action: 'get_ability', query: 'Advanced Artificing', kind: 'key' });
        expect(keyOnly.abilityKind).toBe('key');
        expect(keyOnly.ability.slug).toBe('advanced-artificing');
    });
});

describe('action: get_breakthrough', () => {
    it('resolves a breakthrough and its linked ability', async () => {
        const racial = await call({ action: 'get_breakthrough', query: 'Racial Flight' });
        expect(racial.success).toBe(true);
        expectProvenance(racial);
        expect(racial.breakthrough).toMatchObject({ slug: 'racial-flight', name: 'Racial Flight' });
        expect(racial.ability).toMatchObject({ name: 'Flight' });

        const blend = await call({ action: 'get_breakthrough', query: 'Blend In II (Slimefolk)' });
        expect(blend.breakthrough).toMatchObject({
            slug: 'blend-in-ii--slimefolk-',
            cost: 25,
            repeatable: true,
        });
        expect(blend.ability).toBeNull();
    });

    it('resolves by raw slug and suggests close matches otherwise', async () => {
        const bySlug = await call({ action: 'get_breakthrough', query: '8-eyes--spiderfolk-' });
        expect(bySlug.breakthrough).toMatchObject({
            name: '8 Eyes (Spiderfolk)',
            cost: 100,
            repeatable: false,
        });
        const miss = await call({ action: 'get_breakthrough', query: 'Blend In' });
        expect(miss.error).toBe('not_found');
        expect(miss.suggestions[0]).toMatchObject({
            collection: 'breakthroughs',
            slug: 'blend-in--slimefolk-',
        });
    });
});

describe('action: get_keyword', () => {
    it('resolves a keyword by name and UUID and suggests near matches', async () => {
        const byName = await call({ action: 'get_keyword', query: 'Burning' });
        expectProvenance(byName);
        expect(byName.keyword).toMatchObject({
            slug: 'burning',
            category: 'condition',
            hasParameter: true,
        });
        const byUuid = await call({ action: 'get_keyword', query: 'a1145a79-b6f8-4e1c-8242-46bc19db0fb8' });
        expect(byUuid.keyword.slug).toBe('burning');

        const miss = await call({ action: 'get_keyword', query: 'burn' });
        expect(miss.error).toBe('not_found');
        expect(miss.suggestions[0]).toMatchObject({
            collection: 'keywords',
            slug: 'burning',
            score: 80,
        });
    });

    it('resolves supplement ability keywords and parameterized forms', async () => {
        const healing = await call({ action: 'get_keyword', query: 'Healing' });
        expect(healing.success).toBe(true);
        expect(healing.isSupplement).toBe(true);
        expect(healing.keyword).toMatchObject({ slug: 'healing', isSupplement: true });

        const param = await call({ action: 'get_keyword', query: 'Burning 2' });
        expect(param.success).toBe(true);
        expect(param.isSupplement).toBe(false);
        expect(param.keyword.slug).toBe('burning');
        expect(param.parameter).toBe('2');
    });
});

describe('action: get_race', () => {
    it('resolves a primary race', async () => {
        const payload = await call({ action: 'get_race', query: 'Chimera' });
        expect(payload.raceKind).toBe('primaryRace');
        expectProvenance(payload);
        expect(payload.race).toMatchObject({ slug: 'chimera', name: 'Chimera', lifespan: 'Human x 2' });
        expect(payload.race.statBonuses).toEqual([
            { stat: 'Toughness', bonus: 1 },
            { stat: 'Awareness', bonus: 1 },
        ]);
    });

    it('resolves an ancestry with canonical primary race and trait names', async () => {
        const payload = await call({ action: 'get_race', query: 'Ancient Marionette' });
        expect(payload.raceKind).toBe('ancestry');
        expect(payload.ancestry).toMatchObject({
            slug: 'ancient-marionette',
            name: 'Ancient Marionette',
        });
        expect(payload.primaryRaceName).toBe('Youkai');
        expect(payload.resolvedTraits[0]).toMatchObject({
            slug: 'thermal-vision',
            name: 'Thermal Vision',
        });
    });

    it('suggests close matches when not found', async () => {
        const miss = await call({ action: 'get_race', query: 'Chimer' });
        expect(miss.error).toBe('not_found');
        expect(miss.suggestions[0]).toMatchObject({
            collection: 'primaryRaces',
            slug: 'chimera',
            score: 80,
        });
    });
});

describe('action: get_item', () => {
    it('resolves an item by name and by slug', async () => {
        const byName = await call({ action: 'get_item', query: 'Adjustable Lens Refractor Gun' });
        expectProvenance(byName);
        expect(byName.item).toMatchObject({
            slug: 'adjustable-lens-refractor-gun',
            type: 'Artifice',
            subType: 'Weapon',
            costText: 'Original Weapon + 3000',
            craftingPoints: 30,
        });
        const bySlug = await call({ action: 'get_item', query: 'refractor-gun' });
        expect(bySlug.item).toMatchObject({ name: 'Refractor Gun', costText: 'Original Weapon + 1000' });
    });

    it('suggests close matches when not found', async () => {
        const miss = await call({ action: 'get_item', query: 'refracto' });
        expect(miss.error).toBe('not_found');
        expect(miss.suggestions[0]).toMatchObject({
            collection: 'items',
            slug: 'refractor-gun',
            score: 80,
        });
    });
});

describe('action: get_lore', () => {
    it('resolves setting lore by title', async () => {
        const payload = await call({ action: 'get_lore', query: 'Kari' });
        expectProvenance(payload);
        expect(payload.lore).toMatchObject({
            slug: 'deities-kari',
            title: 'Kari',
            source: 'deities',
            section: 'Deities',
        });
        expect(payload.lore.body).toContain('goddess of Light');
    });

    it('resolves regions lore and duplicate titles deterministically', async () => {
        const dacquoise = await call({ action: 'get_lore', query: 'Dacquoise' });
        expect(dacquoise.lore).toMatchObject({ slug: 'regions-dacquoise', source: 'regions' });

        const axias = await call({ action: 'get_lore', query: 'Axias' });
        // 'Axias' titles exist in cultures, regions, AND settings-guide; the
        // shared lookup index is last-wins, so settings-guide wins — while
        // alternates expose the other two entries so nothing is hidden.
        expect(axias.lore).toMatchObject({ slug: 'settings-guide-axias', source: 'settings-guide' });
        expect(axias.alternates.map((a: any) => a.slug).sort()).toEqual([
            'cultures-axias',
            'regions-axias',
        ]);
    });

    it('excludes rulebook sections and points at get_rule', async () => {
        const miss = await call({ action: 'get_lore', query: 'Weapon Groups' });
        expect(miss.error).toBe('not_found');
        expect(miss.message).toContain('get_rule');
        expect(miss.suggestions[0]).toMatchObject({
            slug: 'rulebook-weapon-groups',
            score: 100,
        });
    });
});

describe('action: get_rule', () => {
    it('resolves rulebook sections by title', async () => {
        const weaponGroups = await call({ action: 'get_rule', query: 'Weapon Groups' });
        expectProvenance(weaponGroups);
        expect(weaponGroups.lore).toMatchObject({
            slug: 'rulebook-weapon-groups',
            source: 'rulebook',
            section: 'Items & Equipment > Weapons > Weapon Groups',
        });
        const raceRule = await call({ action: 'get_rule', query: '1. Choose a race' });
        expect(raceRule.lore).toMatchObject({
            slug: 'rulebook-1-choose-a-race',
            source: 'rulebook',
        });
        expect(raceRule.lore.section).toContain('Character Creation');
    });

    it('resolves duplicate rulebook titles (last indexed wins) and exposes alternates', async () => {
        const payload = await call({ action: 'get_rule', query: 'Initiative' });
        expect(payload.lore.title).toBe('Initiative');
        expect(payload.lore.source).toBe('rulebook');
        // rulebook-initiative (pos 142) and rulebook-initiative-2 (pos 143)
        // collide after slugification; the shared index is last-wins, and
        // alternates surfaces the other matching section.
        expect(payload.lore.slug).toBe('rulebook-initiative-2');
        expect(payload.alternates.map((a: any) => a.slug)).toEqual(['rulebook-initiative']);
    });

    it('expands empty heading stubs with childSections and surfaces relatedSections on query fallbacks', async () => {
        const skillsStub = await call({ action: 'get_rule', query: 'Skills' });
        expect(skillsStub.lore.body).toBe('');
        expect(skillsStub.childSections.length).toBeGreaterThan(0);

        const skillCheck = await call({ action: 'get_rule', query: 'skill check' });
        expect(skillCheck.success).toBe(true);
        expect(skillCheck.lore.source).toBe('rulebook');
        expect(skillCheck.relatedSections.length).toBeGreaterThan(0);

        const grappling = await call({ action: 'get_rule', query: 'how does grappling work' });
        expect(grappling.success).toBe(true);
        expect(grappling.lore.slug).toBe('rulebook-actions-in-combat');
    });

    it('excludes setting lore and points at get_lore', async () => {
        const miss = await call({ action: 'get_rule', query: 'Kari' });
        expect(miss.error).toBe('not_found');
        expect(miss.message).toContain('get_lore');
        expect(miss.suggestions[0]).toMatchObject({ slug: 'deities-kari', score: 100 });
    });
});

describe('routing, aliases, and errors', () => {
    it('normalizes hyphenated action names', async () => {
        const payload = await call({ action: 'Get-Class', query: 'Fighter' });
        expect(payload.actionType).toBe('get_class');
        expect(payload.class.slug).toBe('fighter');
    });

    it('routes aliases', async () => {
        const race = await call({ action: 'race', query: 'Chimera' });
        expect(race.actionType).toBe('get_race');
        const search = await call({ action: 'lookup', query: 'Chimera' });
        expect(search.actionType).toBe('search');
    });

    it('guides on an unknown action', async () => {
        const payload = await call({ action: 'frobnicate' });
        expect(payload.error).toBe('invalid_action');
        expect(Array.isArray(payload.suggestions)).toBe(true);
    });

    it('reports validation errors for a missing query', async () => {
        const payload = await call({ action: 'get_class' });
        expect(payload.error).toBe('validation_error');
        expect(payload.action).toBe('get_class');
    });
});

describe('provenance', () => {
    it('stamps provider, rulesVersion, and packHash on every action response', async () => {
        const calls = [
            { action: 'search', query: 'Chimera' },
            { action: 'get_class', query: 'Fighter' },
            { action: 'get_ability', query: 'Charge' },
            { action: 'get_breakthrough', query: 'Racial Flight' },
            { action: 'get_keyword', query: 'Burning' },
            { action: 'get_race', query: 'Chimera' },
            { action: 'get_item', query: 'Refractor Gun' },
            { action: 'get_lore', query: 'Kari' },
            { action: 'get_rule', query: 'Weapon Groups' },
            { action: 'get_class', query: 'qqqq-no-such-class' },
        ];
        for (const args of calls) {
            const payload = await call(args);
            expectProvenance(payload);
        }
        // The pinned hash matches the committed catalog.
        expect(getLyrianCatalog().provenance.packHash).toBe(PACK_HASH);
    });
});