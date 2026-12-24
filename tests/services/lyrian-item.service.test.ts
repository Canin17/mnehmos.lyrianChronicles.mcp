/**
 * P8.1 — lyrian-item.service: search / lookup / materialize across the 208
 * Lyrian v0.13.3 catalog items, plus the item_manage handler wiring that
 * makes the Lyrian catalog the primary item source (the transitional SRD
 * path was removed in P12.4 — see the service JSDoc).
 */
import { closeDb, getDb } from '../../src/storage/index.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog.js';
import {
    LYRIAN_ITEM_PROVIDER,
    deriveLyrianWeaponGripProperties,
    getLyrianItem,
    getLyrianItemProvenance,
    lyrianEngineItemType,
    lyrianItemId,
    materializeLyrianItem,
    searchLyrianItems,
    toEngineLyrianItem,
} from '../../src/services/lyrian-item.service.js';
import { handleItemManage } from '../../src/server/consolidated/item-manage.js';

const PACK_HASH = '5d369c7b5611214eec177bc7bd5fbc7f651ed02c1a0151ff0c067d9827cd82f6';
const ctx = { sessionId: 'lyrian-item-test', worldId: '' };

function embeddedJson(result: { content: Array<{ text: string }> }): any {
    const match = result.content[0].text.match(/<!-- ITEM_MANAGE_JSON\n([\s\S]*?)\nITEM_MANAGE_JSON -->/u);
    if (!match) throw new Error(`Missing embedded JSON: ${result.content[0].text}`);
    return JSON.parse(match[1]);
}

describe('lyrian-item.service (P8.1)', () => {
    describe('provenance', () => {
        it('exposes lyrian-v0.13.3 provenance from the runtime catalog', () => {
            expect(getLyrianItemProvenance()).toEqual({
                provider: 'lyrian-v0.13.3',
                rulesVersion: '0.13.3',
                packHash: PACK_HASH,
            });
            expect(LYRIAN_ITEM_PROVIDER).toBe('lyrian-v0.13.3');
        });
    });

    describe('searchLyrianItems', () => {
        it('enumerates all 208 catalog items across the 9 catalog types', () => {
            const catalog = getLyrianCatalog();
            expect(catalog.items).toHaveLength(208);
            const types = [...new Set(catalog.items.map((item) => item.type))];
            expect(types.sort()).toEqual([
                'Adventuring Essentials', 'Alchemy', 'Artifice', 'Astra Relic', 'Crafting',
                'Divine Arms', 'Equipment', 'Mount', 'Talisman',
            ]);
            const seen = new Set<string>();
            for (const type of types) {
                const hits = searchLyrianItems({ itemType: type, limit: 100 });
                expect(hits).toHaveLength(catalog.items.filter((item) => item.type === type).length);
                for (const hit of hits) seen.add(hit.slug);
            }
            expect(seen.size).toBe(208);
        });

        it('sorts unqueried enumeration by name', () => {
            const hits = searchLyrianItems({ itemType: 'Mount', limit: 100 });
            expect(hits).toHaveLength(8);
            const names = hits.map((hit) => hit.name);
            expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
        });

        it('ranks an exact name query first with score 100', () => {
            const hits = searchLyrianItems({ query: 'Locking Seal', limit: 5 });
            expect(hits[0]).toMatchObject({ slug: 'locking-seal', name: 'Locking Seal', score: 100, engineType: 'talisman' });
        });

        it('matches by catalog id with score 95', () => {
            const hits = searchLyrianItems({ query: '6a9e68822d5e42e3f51b782e', limit: 5 });
            expect(hits[0]).toMatchObject({ slug: 'locking-seal', score: 95 });
        });

        it('filters by itemType case-insensitively', () => {
            const hits = searchLyrianItems({ query: 'shield', itemType: 'alchemy', limit: 100 });
            expect(hits.length).toBeGreaterThan(0);
            expect(hits.every((hit) => hit.type === 'Alchemy')).toBe(true);
            expect(hits.some((hit) => hit.slug === 'shielding-potion')).toBe(true);
        });

        it('filters by subType (Kit -> the 10 adventuring kits)', () => {
            const hits = searchLyrianItems({ subType: 'Kit', limit: 100 });
            expect(hits).toHaveLength(10);
            expect(hits.every((hit) => hit.subType === 'Kit' && hit.type === 'Adventuring Essentials')).toBe(true);
        });

        it('honours the limit and carries catalog stat fields on hits', () => {
            expect(searchLyrianItems({ limit: 3 })).toHaveLength(3);
            const hit = searchLyrianItems({ query: 'Locking Seal', limit: 1 })[0];
            expect(hit).toMatchObject({ clim: 500, burden: 1, costText: '500 Clim', activationCost: '4 AP' });
        });
    });

    describe('lyrianEngineItemType', () => {
        it('maps every one of the 208 items onto a valid ItemSchema type', () => {
            const valid = new Set(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']);
            for (const item of getLyrianCatalog().items) {
                expect(valid.has(lyrianEngineItemType(item))).toBe(true);
            }
        });

        it('maps the known families', () => {
            const map = (slug: string) => lyrianEngineItemType(getLyrianItem(slug)!);
            expect(map('locking-seal')).toBe('talisman');
            expect(map('longsword--one-handed-two-handed-')).toBe('weapon');
            expect(map('polaris-pair')).toBe('weapon'); // Astra Relic, subType Weapon
            expect(map('armor--medium-')).toBe('armor');
            expect(map('armor-plates')).toBe('misc'); // H2-14: plates attach to armor, not the armor slot
            expect(map('shield')).toBe('armor'); // shields carry no subType upstream
            expect(map('shield--great-')).toBe('armor');
            expect(map('shielding-potion')).toBe('consumable'); // name starts with "Shield" but is Alchemy
            expect(map('boar')).toBe('misc');
            expect(map('medical-kit')).toBe('misc');
            expect(map('ghostblade')).toBe('weapon'); // H2-12: subType Main
        });

        it('maps Main-subType signature weapons, Photon Shield, and the prose Greatshield (H2-11/12/13)', () => {
            const map = (slug: string) => lyrianEngineItemType(getLyrianItem(slug)!);
            expect(map('ghostblade')).toBe('weapon');      // Divine Arms, subType Main
            expect(map('timeworn-katana')).toBe('weapon'); // Astra Relic, subType Main
            expect(map('photon-shield')).toBe('armor');    // "treated as a shield"
            // Ordering keeps consumables on the consumable side.
            expect(map('shielding-potion')).toBe('consumable');
            // The rulebook-prose greatshield name (the catalog uses "Shield (Great)").
            expect(lyrianEngineItemType({ name: 'Greatshield', type: 'Equipment', subType: '' })).toBe('armor');
        });
    });

    describe('toEngineLyrianItem', () => {
        it('maps Clim cost to value and burden to weight', () => {
            const item = toEngineLyrianItem(getLyrianItem('armor--medium-')!);
            expect(item.id).toBe(lyrianItemId('armor--medium-'));
            expect(item).toMatchObject({
                name: 'Armor (Medium)',
                type: 'armor',
                weight: 2,
                value: 1000,
            });
        });

        it('defaults null burden to 0 for consumables and 1 for gear', () => {
            const consumable = toEngineLyrianItem({ ...getLyrianItem('shielding-potion')!, burden: null });
            expect(consumable.weight).toBe(0);
            const gear = toEngineLyrianItem({ ...getLyrianItem('backpack')!, burden: null });
            expect(gear.weight).toBe(1);
        });

        it('defaults null cost to 0 and keeps the canon costText', () => {
            const relic = toEngineLyrianItem(getLyrianItem('timeworn-katana')!);
            expect(relic.value).toBe(0);
            expect(relic.properties).toMatchObject({ clim: null, costText: '-' });
        });

        it('stores the full Lyrian metadata block in properties', () => {
            const item = toEngineLyrianItem(getLyrianItem('locking-seal')!);
            expect(item.properties).toEqual({
                catalogSlug: 'locking-seal',
                catalogId: '6a9e68822d5e42e3f51b782e',
                lyrianType: 'Talisman',
                subType: '',
                clim: 500,
                burden: 1,
                costText: '500 Clim',
                activationCost: '4 AP',
                craftingPoints: null,
                craftingType: '',
                fuelUsage: '',
                shellSize: '',
                isKit: false,
                provider: LYRIAN_ITEM_PROVIDER,
                rulesVersion: '0.13.3',
                packHash: PACK_HASH,
            });
        });
    });

    describe('equip-seam stamps (H2-13/H2-14/H2-16)', () => {
        it('stamps the Photon Shield as an offhand shield', () => {
            const shield = toEngineLyrianItem(getLyrianItem('photon-shield')!);
            expect(shield.type).toBe('armor');
            expect(shield.properties).toMatchObject({ armorType: 'shield', equipSlots: ['offhand'] });
        });

        it('maps Armor Plates to misc with the plates attach seam', () => {
            const plates = toEngineLyrianItem(getLyrianItem('armor-plates')!);
            expect(plates.type).toBe('misc');
            // The attach seam: classifyLyrianArmorItem + extractEquippedArmorLoadout
            // count equipped plates regardless of engine type.
            expect(plates.properties).toMatchObject({
                armorType: 'armor_plates',
                equipSlots: ['accessory'], // attaches alongside the armor, not displacing it
            });
        });

        it('stamps weaponGroup + grip on materialized weapons', () => {
            const axe = toEngineLyrianItem(getLyrianItem('axe--two-handed-')!);
            expect(axe.properties).toMatchObject({
                weaponGroup: 'axe',
                isTwoHanded: true,
                equipSlots: ['mainhand'], // 2H pins the weapon hand (no offhand-alone)
            });
            const katana = toEngineLyrianItem(getLyrianItem('katana--one-handed-')!);
            expect(katana.properties).toMatchObject({ weaponGroup: 'katana' });
            expect(katana.properties?.isTwoHanded).toBeUndefined();
            // Versatile Longsword: the group is stamped; the grip is the caller's choice.
            const longsword = toEngineLyrianItem(getLyrianItem('longsword--one-handed-two-handed-')!);
            expect(longsword.properties).toMatchObject({ weaponGroup: 'longsword' });
            expect(longsword.properties?.isTwoHanded).toBeUndefined();
            // Signature weapons resolve through their names too.
            expect(toEngineLyrianItem(getLyrianItem('timeworn-katana')!).properties)
                .toMatchObject({ weaponGroup: 'katana' });
        });

        it('resolves groups by longest match and skips unmatched weapons', () => {
            expect(deriveLyrianWeaponGripProperties('Crossbow (Two-Handed)')).toMatchObject({ weaponGroup: 'crossbow' });
            expect(deriveLyrianWeaponGripProperties("Shepherd's Sling (One-Handed)")).toMatchObject({ weaponGroup: 'sling' });
            expect(deriveLyrianWeaponGripProperties('Ghostblade')).toEqual({});
            // A Two-Handed grip pins the mainhand slot.
            expect(deriveLyrianWeaponGripProperties('Axe (Two-Handed)')).toMatchObject({
                weaponGroup: 'axe', isTwoHanded: true, equipSlots: ['mainhand'],
            });
        });
    });

    describe('materializeLyrianItem', () => {
        let repo: ItemRepository;
        beforeEach(() => {
            closeDb();
            getDb(':memory:');
            repo = new ItemRepository(getDb());
        });

        it('materializes a talisman with exact Clim, burden and properties', () => {
            const result = materializeLyrianItem(repo, 'locking-seal');
            expect(result.created).toBe(true);
            expect(result.sourceItem.slug).toBe('locking-seal');
            expect(result.item.id).toBe('lyrian-locking-seal');
            expect(result.item.type).toBe('talisman');
            expect(result.item.value).toBe(500);
            expect(result.item.weight).toBe(1);
            expect(repo.findById('lyrian-locking-seal')).toMatchObject({
                name: 'Locking Seal',
                properties: { catalogSlug: 'locking-seal', provider: 'lyrian-v0.13.3' },
            });
        });

        it('is idempotent — a second materialize refreshes the same row', () => {
            const first = materializeLyrianItem(repo, 'Locking Seal');
            const again = materializeLyrianItem(repo, 'locking-seal');
            expect(first.created).toBe(true);
            expect(again.created).toBe(false);
            expect(again.item.id).toBe(first.item.id);
            expect(repo.findAll().filter((item) => item.id === 'lyrian-locking-seal')).toHaveLength(1);
        });

        it('materializes weapons, armor, alchemy, kits, mounts and relics with exact stats', () => {
            const longsword = materializeLyrianItem(repo, 'longsword--one-handed-two-handed-');
            expect(longsword.item).toMatchObject({ type: 'weapon', value: 750, weight: 1 });
            expect(longsword.item.properties).toMatchObject({ craftingType: 'Blacksmithing', isKit: false });

            const medium = materializeLyrianItem(repo, 'Armor (Medium)');
            expect(medium.item).toMatchObject({ type: 'armor', value: 1000, weight: 2 });

            const potion = materializeLyrianItem(repo, 'Shielding Potion');
            expect(potion.item).toMatchObject({ type: 'consumable', value: 200, weight: 1 });

            const kit = materializeLyrianItem(repo, 'medical-kit');
            expect(kit.item).toMatchObject({ value: 500, weight: 2 });
            expect(kit.item.properties).toMatchObject({ isKit: true, lyrianType: 'Adventuring Essentials' });

            const mount = materializeLyrianItem(repo, 'Boar');
            expect(mount.item).toMatchObject({ type: 'misc', value: 1500, weight: 0 });

            const relic = materializeLyrianItem(repo, 'Timeworn Katana');
            expect(relic.item).toMatchObject({ type: 'weapon', value: 0, weight: 1 }); // H2-12: subType Main
            expect(relic.item.properties).toMatchObject({ clim: null, costText: '-' });
        });

        it('applies overrides without changing the deterministic id', () => {
            const result = materializeLyrianItem(repo, 'locking-seal', { name: 'Sealing Seal' });
            expect(result.item.id).toBe('lyrian-locking-seal');
            expect(result.item.name).toBe('Sealing Seal');
        });

        it('throws for unknown queries', () => {
            expect(() => materializeLyrianItem(repo, 'not-a-lyrian-item')).toThrow('Lyrian item not found: not-a-lyrian-item');
        });
    });

    describe('item_manage handler wiring', () => {
        beforeEach(() => {
            closeDb();
            getDb(':memory:');
        });

        it('catalog_search defaults to the Lyrian catalog with lyrian provenance', async () => {
            const data = embeddedJson(await handleItemManage({ action: 'catalog_search', query: 'Locking Seal' }, ctx));
            expect(data.source).toBe('lyrian');
            expect(data.catalogOnly).toBe(true);
            expect(data.items[0]).toMatchObject({ slug: 'locking-seal', name: 'Locking Seal', clim: 500, engineType: 'talisman' });
            expect(data.provenance).toMatchObject({ provider: 'lyrian-v0.13.3', rulesVersion: '0.13.3', packHash: PACK_HASH });
        });

        it('catalog_search filters Lyrian results by type and subType', async () => {
            const alchemy = embeddedJson(await handleItemManage({ action: 'catalog_search', query: 'shield', type: 'Alchemy', limit: 10 }, ctx));
            expect(alchemy.source).toBe('lyrian');
            expect(alchemy.items.length).toBeGreaterThan(0);
            expect(alchemy.items.every((item: { type: string }) => item.type === 'Alchemy')).toBe(true);

            const kits = embeddedJson(await handleItemManage({ action: 'catalog_search', subType: 'Kit', limit: 100 }, ctx));
            expect(kits.source).toBe('lyrian');
            expect(kits.count).toBe(10);
            expect(kits.items.every((item: { subType: string }) => item.subType === 'Kit')).toBe(true);
        });

        it('catalog_search returns empty Lyrian results on a miss (SRD fallback removed in P12.4)', async () => {
            const data = embeddedJson(await handleItemManage({ action: 'catalog_search', query: 'zzz-definitely-missing' }, ctx));
            expect(data.source).toBe('lyrian');
            expect(data.count).toBe(0);
        });

        it('catalog_get reads Lyrian items; legacy SRD keys no longer resolve (P12.4)', async () => {
            const lyrian = embeddedJson(await handleItemManage({ action: 'catalog_get', sourceKey: 'locking-seal' }, ctx));
            expect(lyrian.source).toBe('lyrian');
            expect(lyrian.catalogItem).toMatchObject({ name: 'Locking Seal', type: 'Talisman', value: 500 });
            expect(lyrian.provenance).toMatchObject({ provider: 'lyrian-v0.13.3' });

            const srd = embeddedJson(await handleItemManage({ action: 'catalog_get', sourceKey: 'srd_chain-mail' }, ctx));
            expect(srd.error).toBe(true);
            expect(srd.message).toContain('not found');
        });

        it('materialize creates Lyrian templates idempotently', async () => {
            const first = embeddedJson(await handleItemManage({ action: 'materialize', sourceKey: 'Locking Seal' }, ctx));
            expect(first.source).toBe('lyrian');
            expect(first.created).toBe(true);
            expect(first.item.id).toBe('lyrian-locking-seal');
            expect(first.item.properties).toMatchObject({ provider: 'lyrian-v0.13.3', catalogSlug: 'locking-seal' });

            const again = embeddedJson(await handleItemManage({ action: 'materialize', sourceKey: 'locking-seal' }, ctx));
            expect(again.created).toBe(false);
            expect(again.item.id).toBe(first.item.id);
        });

        it('materialize rejects legacy SRD source keys (P12.4)', async () => {
            const data = embeddedJson(await handleItemManage({ action: 'materialize', sourceKey: 'srd_longsword' }, ctx));
            expect(data.error).toBe(true);
            expect(data.message).toContain('not found');
        });

        it('materialize applies name/description overrides', async () => {
            const data = embeddedJson(await handleItemManage({
                action: 'materialize', sourceKey: 'locking-seal', name: 'Sealing Seal', description: 'A custom seal',
            }, ctx));
            expect(data.item.id).toBe('lyrian-locking-seal');
            expect(data.item.name).toBe('Sealing Seal');
            expect(data.item.description).toBe('A custom seal');
        });
    });
});