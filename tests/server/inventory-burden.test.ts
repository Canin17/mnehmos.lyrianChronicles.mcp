/**
 * P8.3 — Lyrian Burden System & Material Stack Caps.
 *
 * Canon: rulebook-0.13.3.md §Burden (L1362-1390), §Material (L1092-1094),
 * starvation (L1522); docs/AUDIT-lore-and-rules.md #20 (kit carry/store rule).
 * Covers the engine helpers (src/engine/lyrian/burden.ts), the inventory
 * schemas, and the inventory_manage handler surface (burdenSummary on the
 * six actions + move_zone with store/retrieve aliases).
 */

import { handleInventoryManage, InventoryManageTool } from '../../src/server/consolidated/inventory-manage.js';
import { handleItemManage } from '../../src/server/consolidated/item-manage.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import {
    LYRIAN_BASE_BURDEN_LIMIT,
    LYRIAN_STARVATION_BURDEN_PENALTY,
    LYRIAN_MATERIAL_STACK_CAP,
    LYRIAN_PACK_RETRIEVE_AP_COST,
    getLyrianBurdenLimit,
    canonicalLyrianBurden,
    resolveLyrianBurden,
    isLyrianKit,
    isLyrianMaterial,
    normalizeLyrianStorageZone,
    computeLyrianBurdenSummary,
} from '../../src/engine/lyrian/burden.js';
import {
    LyrianStorageZoneSchema,
    InventoryItemSchema,
    ItemSchema,
} from '../../src/schema/inventory.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    // Match HTML comment format: <!-- INVENTORY_MANAGE_JSON ... INVENTORY_MANAGE_JSON -->
    const jsonMatch = text.match(/<!-- INVENTORY_MANAGE_JSON\n([\s\S]*?)\nINVENTORY_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseItemResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- ITEM_MANAGE_JSON\n([\s\S]*?)\nITEM_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

const ctx = { sessionId: 'p8-3-burden-test' };

async function createItem(
    name: string,
    type: string,
    weight: number,
    value: number,
    properties?: Record<string, unknown>
): Promise<string> {
    const result = await handleItemManage({
        action: 'create',
        name,
        type,
        weight,
        value,
        ...(properties ? { properties } : {})
    }, ctx);
    return parseItemResult(result).item.id as string;
}

// ═══════════════════════════════════════════════════════════════════════════
// ENGINE HELPERS (pure)
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian burden engine (P8.3)', () => {
    describe('canon constants', () => {
        it('pins the rulebook values', () => {
            expect(LYRIAN_BASE_BURDEN_LIMIT).toBe(10);
            expect(LYRIAN_STARVATION_BURDEN_PENALTY).toBe(5);
            expect(LYRIAN_MATERIAL_STACK_CAP).toBe(1000);
            expect(LYRIAN_PACK_RETRIEVE_AP_COST).toBe(4);
        });
    });

    describe('getLyrianBurdenLimit', () => {
        it('is 10 at no starvation (RB L1370)', () => {
            expect(getLyrianBurdenLimit(0)).toBe(10);
        });

        it('drops by 5 at ANY starvation level (RB L1522)', () => {
            expect(getLyrianBurdenLimit(1)).toBe(5);
            expect(getLyrianBurdenLimit(2)).toBe(5);
            expect(getLyrianBurdenLimit(7)).toBe(5);
        });

        it('honors a base override and floors at 0', () => {
            expect(getLyrianBurdenLimit(1, 20)).toBe(15);
            expect(getLyrianBurdenLimit(3, 2)).toBe(0);
        });
    });

    describe('canonical burden values (RB §Burden L1374-1376)', () => {
        it('maps armor & shields', () => {
            expect(canonicalLyrianBurden({ type: 'armor', properties: { armorType: 'heavy' } })).toBe(3);
            expect(canonicalLyrianBurden({ type: 'armor', properties: { armorType: 'medium' } })).toBe(2);
            expect(canonicalLyrianBurden({ type: 'armor', properties: { armorType: 'light' } })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'armor', properties: { armorType: 'shield' } })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'armor', properties: { armorType: 'greatshield' } })).toBe(2);
        });

        it('maps weapon handedness (Two-Handed 2; One-Handed/Longsword 1)', () => {
            expect(canonicalLyrianBurden({ type: 'weapon', properties: { weaponGroup: 'heavy_blade' } })).toBe(2);
            expect(canonicalLyrianBurden({ type: 'weapon', properties: { weaponGroup: 'light_sword' } })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'weapon', properties: { handedness: 'two_handed' } })).toBe(2);
            expect(canonicalLyrianBurden({ name: 'Longsword', type: 'weapon' })).toBe(1);
        });

        it('maps Potion/Elixir/Flask and Tools to 1', () => {
            expect(canonicalLyrianBurden({ type: 'consumable', subType: 'Potion' })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'consumable', subType: 'Elixir' })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'consumable', subType: 'Flask' })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'misc', subType: 'Tool' })).toBe(1);
        });

        it('maps materials to 0 (RB L1092-1094)', () => {
            expect(canonicalLyrianBurden({ type: 'misc', isMaterial: true, materialType: 'Food' })).toBe(0);
            expect(canonicalLyrianBurden({ type: 'misc', subType: 'Materials' })).toBe(0);
            expect(isLyrianMaterial({ type: 'misc', materialType: 'Wood' })).toBe(true);
            expect(isLyrianMaterial({ name: 'Rope', type: 'quest' })).toBe(false);
        });

        it('uses name heuristics when properties are absent', () => {
            expect(canonicalLyrianBurden({ name: 'Greatshield', type: 'armor' })).toBe(2);
            expect(canonicalLyrianBurden({ name: 'Heavy Armor', type: 'armor' })).toBe(3);
            expect(canonicalLyrianBurden({ name: 'Light Armor', type: 'armor' })).toBe(1);
        });

        it('resolves catalog "Armor (X)" naming and both word orders (H2-15)', () => {
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: 'Armor', name: 'Armor (Light)' })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: 'Armor', name: 'Armor (Medium)' })).toBe(2);
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: 'Armor', name: 'Armor (Heavy)' })).toBe(3);
            // The rulebook-prose order keeps working.
            expect(canonicalLyrianBurden({ type: 'armor', name: 'Light Armor' })).toBe(1);
            expect(canonicalLyrianBurden({ type: 'armor', name: 'Heavy Armor' })).toBe(3);
        });

        it('resolves Greatshield catalog naming and Armor Plates (H2-11/H2-15)', () => {
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: '', name: 'Shield (Great)' })).toBe(2);
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: '', name: 'Greatshield' })).toBe(2);
            expect(canonicalLyrianBurden({ type: 'Equipment', subType: 'Armor', name: 'Armor Plates' })).toBe(3);
        });

        it('does not treat mods as the item they modify (H2-15 / BUG-19)', () => {
            const camo = {
                name: 'Camo Mod (Light Armor, A-slot)',
                type: 'misc',
                weight: 0,
                properties: { modSlot: 'A', armorOwner: 'armor--light-' },
            };
            expect(canonicalLyrianBurden(camo)).toBeUndefined();
            // Weight fallback — not the Light armor 1 false positive.
            expect(resolveLyrianBurden(camo)).toBe(0);
            expect(canonicalLyrianBurden({ type: 'Crafting', subType: 'Mods', name: 'Universal Armor Mods' })).toBeUndefined();
        });

        it('honors a stamped Two-Handed grip over the group default (H2-16)', () => {
            expect(canonicalLyrianBurden({
                type: 'weapon', name: 'Axe (Two-Handed)',
                properties: { weaponGroup: 'axe', isTwoHanded: true },
            })).toBe(2);
            expect(canonicalLyrianBurden({
                type: 'weapon', name: 'Katana (One-Handed)',
                properties: { weaponGroup: 'katana' },
            })).toBe(1);
        });
    });

    describe('resolveLyrianBurden', () => {
        it('prefers an explicit burden over canonical class and weight', () => {
            expect(resolveLyrianBurden({ type: 'armor', properties: { armorType: 'heavy', burden: 5 }, burden: 5 })).toBe(5);
            expect(resolveLyrianBurden({ type: 'armor', properties: { armorType: 'heavy', burden: 4 } })).toBe(4);
        });

        it('falls back to legacy 5e weight when no canonical class applies', () => {
            expect(resolveLyrianBurden({ name: 'Strange Idol', type: 'quest', weight: 4 })).toBe(4);
        });

        it('resolves 0 when nothing is known', () => {
            expect(resolveLyrianBurden({ name: 'Mystery', type: 'misc' })).toBe(0);
        });
    });

    describe('isLyrianKit', () => {
        it('detects kits by flag, subType, and name', () => {
            expect(isLyrianKit({ name: 'Rope', isKit: true })).toBe(true);
            expect(isLyrianKit({ name: 'Rope', subType: 'Kit' })).toBe(true);
            expect(isLyrianKit({ name: 'Medical Kit' })).toBe(true);
            expect(isLyrianKit({ name: 'Rope', subType: 'Basic' })).toBe(false);
        });
    });

    describe('normalizeLyrianStorageZone', () => {
        it('coerces unknown values to combat', () => {
            expect(normalizeLyrianStorageZone('pack')).toBe('pack');
            expect(normalizeLyrianStorageZone('mount')).toBe('mount');
            expect(normalizeLyrianStorageZone('airship')).toBe('airship');
            expect(normalizeLyrianStorageZone('vault')).toBe('combat');
            expect(normalizeLyrianStorageZone(null)).toBe('combat');
        });
    });

    describe('computeLyrianBurdenSummary', () => {
        const potion = { name: 'Health Potion', type: 'consumable', subType: 'Potion' };

        it('counts only combat-zone items toward Combat Burden', () => {
            const summary = computeLyrianBurdenSummary([
                { ...potion, quantity: 2, storageZone: 'combat' },
                { ...potion, quantity: 3, storageZone: 'pack' },
                { ...potion, quantity: 1, storageZone: 'mount' },
                { ...potion, quantity: 1, storageZone: 'airship' },
            ], 10);
            expect(summary.combatBurden).toBe(2);
            expect(summary.zones.combat).toEqual({ itemCount: 1, burden: 2 });
            expect(summary.zones.pack).toEqual({ itemCount: 1, burden: 3 });
            expect(summary.zones.mount.itemCount).toBe(1);
            expect(summary.zones.airship.burden).toBe(1);
            expect(summary.isOverBurdened).toBe(false);
            expect(summary.appliesRooted).toBe(false);
            expect(summary.statusEffect).toBeNull();
        });

        it('multiplies burden by quantity and reports Rooted over the limit (RB L1372)', () => {
            const summary = computeLyrianBurdenSummary([{ ...potion, quantity: 11 }], 10);
            expect(summary.combatBurden).toBe(11);
            expect(summary.isOverBurdened).toBe(true);
            expect(summary.appliesRooted).toBe(true);
            expect(summary.statusEffect).toBe('Root');
        });

        it('counts a carried kit and marks it usable in combat', () => {
            const summary = computeLyrianBurdenSummary([
                { name: 'Medical Kit', type: 'misc', properties: { isKit: true, burden: 2 }, storageZone: 'combat' },
            ], 10);
            expect(summary.combatBurden).toBe(2);
            expect(summary.kitStatuses).toEqual([
                expect.objectContaining({ name: 'Medical Kit', zone: 'combat', usableInCombat: true, retrieveApCost: 0 }),
            ]);
        });

        it('gives a stored kit 0 Burden and marks it unusable (RB L1386-1388)', () => {
            const summary = computeLyrianBurdenSummary([
                { name: 'Medical Kit', type: 'misc', properties: { isKit: true, burden: 2 }, storageZone: 'pack' },
            ], 10);
            expect(summary.combatBurden).toBe(0);
            expect(summary.kitStatuses[0]).toMatchObject({ zone: 'pack', usableInCombat: false, retrieveApCost: 4 });
        });

        it('defaults a missing storageZone to combat', () => {
            const summary = computeLyrianBurdenSummary([{ ...potion }], 10);
            expect(summary.combatBurden).toBe(1);
            expect(summary.zones.combat.itemCount).toBe(1);
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian inventory schemas (P8.3)', () => {
    it('LyrianStorageZoneSchema accepts the four canon zones', () => {
        expect(LyrianStorageZoneSchema.parse('combat')).toBe('combat');
        expect(LyrianStorageZoneSchema.parse('pack')).toBe('pack');
        expect(LyrianStorageZoneSchema.parse('mount')).toBe('mount');
        expect(LyrianStorageZoneSchema.parse('airship')).toBe('airship');
        expect(LyrianStorageZoneSchema.safeParse('vault').success).toBe(false);
    });

    it('InventoryItemSchema defaults storageZone to combat', () => {
        const parsed = InventoryItemSchema.parse({ itemId: 'i1', quantity: 1 });
        expect(parsed.storageZone).toBe('combat');
    });

    it('ItemSchema accepts Lyrian fields and legacy items still parse', () => {
        const now = new Date().toISOString();
        const legacy = ItemSchema.parse({ id: 'i1', name: 'Rope', type: 'quest', createdAt: now, updatedAt: now });
        expect(legacy.burden).toBeUndefined();
        const lyrian = ItemSchema.parse({
            id: 'i2', name: 'Medical Kit', type: 'misc',
            burden: 2, isKit: true, isMaterial: false, materialType: 'Kit',
            createdAt: now, updatedAt: now
        });
        expect(lyrian.burden).toBe(2);
        expect(lyrian.isKit).toBe(true);
        expect(lyrian.materialType).toBe('Kit');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER INTEGRATION
// ═══════════════════════════════════════════════════════════════════════════

describe('inventory_manage Lyrian burden integration', () => {
    let testCharId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM inventory_items');
        db.exec('DELETE FROM items');
        db.exec('DELETE FROM characters');

        const charRepo = new CharacterRepository(db);
        testCharId = randomUUID();
        charRepo.create({
            id: testCharId,
            name: 'Burden Tester',
            class: 'fighter',
            level: 1,
            race: 'human',
            hp: 10,
            maxHp: 10,
            ac: 10,
            stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
            currency: { clim: 5 },
            speed: 30,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });
    });

    it('documents move_zone and the burden rules in the tool description', () => {
        expect(InventoryManageTool.description).toContain('move_zone');
        expect(InventoryManageTool.description).toContain('Burden');
        expect(InventoryManageTool.description).toContain('store→move_zone');
        expect(InventoryManageTool.description).toContain('retrieve→move_zone');
    });

    it('reports the base Burden Limit of 10 on get', async () => {
        const result = await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx);
        const data = parseResult(result);
        expect(data.burdenSummary.burdenLimit).toBe(10);
        expect(data.burdenSummary.combatBurden).toBe(0);
        expect(data.burdenSummary.appliesRooted).toBe(false);
        expect(data.burdenSummary.statusEffect).toBeNull();
        expect(data.burdenSummary.zones).toBeDefined();
        expect(data.burdenSummary.kitStatuses).toEqual([]);
    });

    it('reduces the Burden Limit by 5 while starving (RB L1522)', async () => {
        new CharacterRepository(getDb(':memory:')).update(testCharId, { starvationLevel: 1 });
        const result = await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx);
        expect(parseResult(result).burdenSummary.burdenLimit).toBe(5);
    });

    it('applies Rooted when Combat Burden exceeds the limit', async () => {
        const heavyId = await createItem('Heavy Armor', 'armor', 0, 100, { armorType: 'heavy' });
        await handleInventoryManage({ action: 'give', characterId: testCharId, itemId: heavyId, quantity: 4 }, ctx);
        const data = parseResult(await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(12);
        expect(data.burdenSummary.isOverBurdened).toBe(true);
        expect(data.burdenSummary.appliesRooted).toBe(true);
        expect(data.burdenSummary.statusEffect).toBe('Root');
    });

    it('carries the kit in combat and stores it at 0 Burden via move_zone', async () => {
        const kitId = await createItem('Medical Kit', 'misc', 2, 500, { isKit: true, subType: 'Kit', burden: 2 });
        await handleInventoryManage({ action: 'give', characterId: testCharId, itemId: kitId, quantity: 1 }, ctx);

        // Carried: counts toward Combat Burden, usable in combat.
        let data = parseResult(await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(2);
        expect(data.burdenSummary.kitStatuses[0]).toMatchObject({ zone: 'combat', usableInCombat: true, retrieveApCost: 0 });

        // Stored via the 'store' alias: 0 Combat Burden, unusable in combat.
        const stored = parseResult(await handleInventoryManage(
            { action: 'store', characterId: testCharId, itemId: kitId, zone: 'pack' }, ctx));
        expect(stored.actionType).toBe('move_zone');
        expect(stored.fromZone).toBe('combat');
        expect(stored.toZone).toBe('pack');
        expect(stored.kitUnusableInCombat).toBe(true);

        data = parseResult(await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(0);
        expect(data.burdenSummary.zones.pack.itemCount).toBe(1);
        expect(data.burdenSummary.kitStatuses[0]).toMatchObject({ zone: 'pack', usableInCombat: false, retrieveApCost: 4 });

        // Retrieval via the 'retrieve' alias costs 4 AP (RB L1382).
        const retrieved = parseResult(await handleInventoryManage(
            { action: 'retrieve', characterId: testCharId, itemId: kitId, zone: 'combat' }, ctx));
        expect(retrieved.apCost).toBe(4);
        expect(retrieved.toZone).toBe('combat');

        data = parseResult(await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(2);
        expect(data.burdenSummary.kitStatuses[0]).toMatchObject({ zone: 'combat', usableInCombat: true });
    });

    it('excludes mount and airship zones from Combat Burden', async () => {
        const swordId = await createItem('Test Sword', 'weapon', 3, 15);
        const lampId = await createItem('Signal Lamp', 'misc', 1, 10);
        await handleInventoryManage({ action: 'give', characterId: testCharId, itemId: swordId, quantity: 1 }, ctx);
        await handleInventoryManage({ action: 'give', characterId: testCharId, itemId: lampId, quantity: 1 }, ctx);
        await handleInventoryManage({ action: 'move_zone', characterId: testCharId, itemId: lampId, zone: 'mount' }, ctx);
        await handleInventoryManage({ action: 'move_zone', characterId: testCharId, itemId: swordId, zone: 'airship' }, ctx);

        const data = parseResult(await handleInventoryManage({ action: 'get', characterId: testCharId }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(0);
        expect(data.burdenSummary.zones.mount.itemCount).toBe(1);
        expect(data.burdenSummary.zones.airship.itemCount).toBe(1);
    });

    it('enforces the 1000-unit material stack cap on give (RB L1094)', async () => {
        const foodId = await createItem('Chorpa Steak', 'misc', 0, 2, { isMaterial: true, materialType: 'Food' });
        const ok = parseResult(await handleInventoryManage(
            { action: 'give', characterId: testCharId, itemId: foodId, quantity: LYRIAN_MATERIAL_STACK_CAP }, ctx));
        expect(ok.success).toBe(true);

        const over = parseResult(await handleInventoryManage(
            { action: 'give', characterId: testCharId, itemId: foodId, quantity: 1 }, ctx));
        expect(over.error).toBeDefined();
        expect(over.message).toContain('1000');
    });

    it('carries burdenSummary on give/equip/unequip/get_detailed/remove and keeps legacy weight fields', async () => {
        const swordId = await createItem('Test Sword', 'weapon', 3, 15);
        const given = parseResult(await handleInventoryManage(
            { action: 'give', characterId: testCharId, itemId: swordId, quantity: 2 }, ctx));
        expect(given.burdenSummary.combatBurden).toBe(2);

        const equipped = parseResult(await handleInventoryManage(
            { action: 'equip', characterId: testCharId, itemId: swordId, slot: 'mainhand' }, ctx));
        expect(equipped.burdenSummary).toBeDefined();

        const unequipped = parseResult(await handleInventoryManage(
            { action: 'unequip', characterId: testCharId, itemId: swordId }, ctx));
        expect(unequipped.burdenSummary).toBeDefined();

        // Legacy 5e weight/capacity fields keep working alongside the summary.
        const detailed = parseResult(await handleInventoryManage(
            { action: 'get_detailed', characterId: testCharId }, ctx));
        expect(detailed.totalWeight).toBe(6);
        expect(detailed.capacity).toBe(210);
        expect(detailed.burdenSummary.combatBurden).toBe(2);

        const removed = parseResult(await handleInventoryManage(
            { action: 'remove', characterId: testCharId, itemId: swordId, quantity: 1 }, ctx));
        expect(removed.burdenSummary.combatBurden).toBe(1);
    });

    it('reports the recipient burdenSummary on transfer', async () => {
        const swordId = await createItem('Test Sword', 'weapon', 3, 15);
        await handleInventoryManage({ action: 'give', characterId: testCharId, itemId: swordId, quantity: 1 }, ctx);

        const charB = randomUUID();
        new CharacterRepository(getDb(':memory:')).create({
            id: charB,
            name: 'Receiver',
            class: 'fighter',
            level: 1,
            race: 'human',
            hp: 10,
            maxHp: 10,
            ac: 10,
            stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
            currency: { clim: 0 },
            speed: 30,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const data = parseResult(await handleInventoryManage({
            action: 'transfer',
            fromCharacterId: testCharId,
            toCharacterId: charB,
            itemId: swordId,
            quantity: 1
        }, ctx));
        expect(data.burdenSummary.combatBurden).toBe(1);
    });

    it('errors on unknown item, unowned item, and invalid zone', async () => {
        const unknown = parseResult(await handleInventoryManage(
            { action: 'move_zone', characterId: testCharId, itemId: randomUUID(), zone: 'pack' }, ctx));
        expect(unknown.error).toBeDefined();
        expect(unknown.message).toContain('not found');

        const swordId = await createItem('Test Sword', 'weapon', 3, 15);
        const unowned = parseResult(await handleInventoryManage(
            { action: 'move_zone', characterId: testCharId, itemId: swordId, zone: 'pack' }, ctx));
        expect(unowned.message).toContain('does not own');

        const badZone = parseResult(await handleInventoryManage(
            { action: 'move_zone', characterId: testCharId, itemId: swordId, zone: 'vault' }, ctx));
        expect(badZone.error).toBeDefined();
    });
});
