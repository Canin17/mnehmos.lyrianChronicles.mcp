/**
 * P8.3 — InventoryRepository Lyrian persistence.
 *
 * Covers: the idempotent storage_zone column (constructor self-heal,
 * migrations.ts untouched per the parallel-merge rule), zone round-trips
 * through both read paths, the 1000-unit per-material stack cap on
 * addItem/transfer, the starvation-aware Burden context on getInventory,
 * the ItemRepository Lyrian fold/lift round-trip, and the legacy 5e
 * weight/capacity/currency paths staying green.
 */

import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { LYRIAN_MATERIAL_STACK_CAP } from '../../src/engine/lyrian/burden.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

describe('InventoryRepository Lyrian persistence (P8.3)', () => {
    let testCharId: string;
    let itemRepo: ItemRepository;
    let inventoryRepo: InventoryRepository;
    let swordId: string;
    let kitId: string;
    let foodId: string;
    const now = new Date().toISOString();

    beforeEach(() => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM inventory_items');
        db.exec('DELETE FROM items');
        db.exec('DELETE FROM characters');

        testCharId = randomUUID();
        const charRepo = new CharacterRepository(db);
        charRepo.create({
            id: testCharId,
            name: 'Repo Tester',
            class: 'fighter',
            level: 1,
            race: 'human',
            hp: 10,
            maxHp: 10,
            ac: 10,
            stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
            currency: { clim: 5 },
            speed: 30,
            createdAt: now,
            updatedAt: now
        });

        itemRepo = new ItemRepository(db);
        inventoryRepo = new InventoryRepository(db);

        swordId = randomUUID();
        itemRepo.create({
            id: swordId, name: 'Test Sword', type: 'weapon', weight: 3, value: 15,
            createdAt: now, updatedAt: now
        });

        kitId = randomUUID();
        itemRepo.create({
            id: kitId, name: 'Medical Kit', type: 'misc', weight: 2, value: 500,
            isKit: true, burden: 2,
            createdAt: now, updatedAt: now
        });

        foodId = randomUUID();
        itemRepo.create({
            id: foodId, name: 'Chorpa Steak', type: 'misc', weight: 0, value: 2,
            isMaterial: true, materialType: 'Food',
            createdAt: now, updatedAt: now
        });
    });

    // ── storage_zone column lifecycle ─────────────────────────────────────

    describe('storage_zone column', () => {
        it('is added idempotently by the repository constructor', () => {
            const db = getDb(':memory:');
            const columns = db.prepare('PRAGMA table_info(inventory_items)').all() as { name: string }[];
            expect(columns.map(c => c.name)).toContain('storage_zone');

            // Second construction on the same DB must not throw.
            expect(() => new InventoryRepository(db)).not.toThrow();
        });

        // AF-12: the ensureSchema guard is a module-level WeakSet keyed by the
        // Database INSTANCE, so PRAGMA table_info + the guarded ALTER run once
        // per connection instead of on every repository construction.
        it('AF-12: constructs twice on the same db cleanly; a fresh db still migrates', () => {
            // Same instance twice: the guard skips the redundant ensureSchema.
            const db = getDb(':memory:');
            const columnsOf = (d: typeof db) =>
                d.prepare('PRAGMA table_info(inventory_items)').all() as { name: string }[];
            expect(() => {
                new InventoryRepository(db);
                new InventoryRepository(db);
            }).not.toThrow();
            expect(columnsOf(db).map(c => c.name)).toContain('storage_zone');

            // A fresh connection is a distinct reference the guard has not seen,
            // so it migrates (migrate leaves storage_zone off; the first repo
            // contact re-adds it).
            closeDb();
            const fresh = getDb(':memory:');
            expect(columnsOf(fresh).map(c => c.name)).not.toContain('storage_zone');
            expect(() => new InventoryRepository(fresh)).not.toThrow();
            expect(columnsOf(fresh).map(c => c.name)).toContain('storage_zone');
        });

        it('self-heals a pre-P8.3 database that lacks the column', () => {
            // AF-12: the guard is per Database INSTANCE, so a pre-P8.3 database
            // is a connection the guard has not seen yet — the first repository
            // contact on it re-adds the column.
            closeDb();
            const db = getDb(':memory:');
            const charId = randomUUID();
            new CharacterRepository(db).create({
                id: charId, name: 'Heal Tester', class: 'fighter', level: 1, race: 'human',
                hp: 10, maxHp: 10, ac: 10,
                stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
                currency: { clim: 0 }, speed: 30,
                createdAt: now, updatedAt: now
            });
            const itemId = randomUUID();
            new ItemRepository(db).create({
                id: itemId, name: 'Test Sword', type: 'weapon', weight: 3, value: 15,
                createdAt: now, updatedAt: now
            });

            const repo = new InventoryRepository(db);
            const columns = db.prepare('PRAGMA table_info(inventory_items)').all() as { name: string }[];
            expect(columns.map(c => c.name)).toContain('storage_zone');
            // Existing rows default back to the combat zone.
            repo.addItem(charId, itemId, 1);
            expect(repo.getInventory(charId).items[0].storageZone).toBe('combat');
        });
    });

    // ── zone round-trips ──────────────────────────────────────────────────

    describe('storage zones', () => {
        it('defaults new entries to the combat zone on both read paths', () => {
            inventoryRepo.addItem(testCharId, swordId, 1);
            expect(inventoryRepo.getInventory(testCharId).items[0].storageZone).toBe('combat');
            expect(inventoryRepo.getInventoryWithDetails(testCharId).items[0].storageZone).toBe('combat');
        });

        it('setStorageZone persists across both readers and rejects unknown items', () => {
            inventoryRepo.addItem(testCharId, swordId, 1);

            expect(inventoryRepo.setStorageZone(testCharId, swordId, 'mount')).toBe(true);
            expect(inventoryRepo.getInventory(testCharId).items[0].storageZone).toBe('mount');
            expect(inventoryRepo.getInventoryWithDetails(testCharId).items[0].storageZone).toBe('mount');

            expect(inventoryRepo.setStorageZone(testCharId, randomUUID(), 'pack')).toBe(false);
            expect(inventoryRepo.setStorageZone(testCharId, swordId, 'airship')).toBe(true);
        });

        it('denormalizes Lyrian item flags for the burden summary', () => {
            inventoryRepo.addItem(testCharId, kitId, 1);
            inventoryRepo.addItem(testCharId, foodId, 1);

            const inv = inventoryRepo.getInventory(testCharId);
            const kit = inv.items.find(i => i.itemId === kitId);
            expect(kit?.isKit).toBe(true);
            expect(kit?.burden).toBe(2);

            const details = inventoryRepo.getInventoryWithDetails(testCharId);
            const foodEntry = details.items.find(e => e.item.id === foodId);
            expect(foodEntry?.item.isMaterial).toBe(true);
            expect(foodEntry?.item.materialType).toBe('Food');
        });
    });

    // ── material stack cap ────────────────────────────────────────────────

    describe('material stack cap (RB L1094)', () => {
        it('allows up to 1000 units per distinct material and rejects the excess', () => {
            inventoryRepo.addItem(testCharId, foodId, LYRIAN_MATERIAL_STACK_CAP);
            expect(inventoryRepo.getInventory(testCharId).items[0].quantity).toBe(LYRIAN_MATERIAL_STACK_CAP);

            expect(() => inventoryRepo.addItem(testCharId, foodId, 1))
                .toThrow(/Material stack cap.*1000/);
        });

        it('leaves non-material stacks uncapped at the repository layer', () => {
            inventoryRepo.addItem(testCharId, swordId, 1500);
            expect(inventoryRepo.getInventory(testCharId).items[0].quantity).toBe(1500);
        });

        it('applies the cap to transfer destinations too', () => {
            const db = getDb(':memory:');
            const charB = randomUUID();
            new CharacterRepository(db).create({
                id: charB, name: 'Receiver', class: 'fighter', level: 1, race: 'human',
                hp: 10, maxHp: 10, ac: 10,
                stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
                currency: { clim: 0 }, speed: 30,
                createdAt: now, updatedAt: now
            });

            inventoryRepo.addItem(charB, foodId, 600);
            inventoryRepo.addItem(testCharId, foodId, 600);

            // 600 + 500 would reach 1100 → rejected.
            expect(() => inventoryRepo.transferItem(testCharId, charB, foodId, 500))
                .toThrow(/Material stack cap/);
            // 600 + 300 stays within 1000 → allowed.
            expect(inventoryRepo.transferItem(testCharId, charB, foodId, 300)).toBe(true);
            expect(inventoryRepo.getInventoryWithDetails(charB).items
                .find(e => e.item.id === foodId)?.quantity).toBe(900);
        });
    });

    // ── burden context ────────────────────────────────────────────────────

    describe('getInventory burden context (RB L1522)', () => {
        it('reports the base limit of 10 and the starvation penalty', () => {
            const fresh = inventoryRepo.getInventory(testCharId);
            expect(fresh.burdenLimit).toBe(10);
            expect(fresh.starvationLevel).toBe(0);

            new CharacterRepository(getDb(':memory:')).update(testCharId, { starvationLevel: 1 });
            const starving = inventoryRepo.getInventory(testCharId);
            expect(starving.burdenLimit).toBe(5);
            expect(starving.starvationLevel).toBe(1);
        });

        it('honors a per-character burden_limit override as the base', () => {
            new CharacterRepository(getDb(':memory:')).update(testCharId, { burdenLimit: 12 });
            const inv = inventoryRepo.getInventory(testCharId);
            expect(inv.burdenLimit).toBe(12);

            new CharacterRepository(getDb(':memory:')).update(testCharId, { starvationLevel: 1 });
            expect(inventoryRepo.getInventory(testCharId).burdenLimit).toBe(7);
        });
    });

    // ── ItemRepository fold/lift ──────────────────────────────────────────

    describe('ItemRepository Lyrian field round-trip', () => {
        it('folds top-level fields into properties on write and lifts them on read', () => {
            const found = itemRepo.findById(kitId);
            expect(found?.isKit).toBe(true);
            expect(found?.burden).toBe(2);

            const food = itemRepo.findById(foodId);
            expect(food?.isMaterial).toBe(true);
            expect(food?.materialType).toBe('Food');

            // Legacy items without Lyrian fields stay untouched.
            const sword = itemRepo.findById(swordId);
            expect(sword?.burden).toBeUndefined();
            expect(sword?.isKit).toBeUndefined();
        });

        it('lets update() overwrite a folded field', () => {
            itemRepo.update(kitId, { burden: 5 });
            expect(itemRepo.findById(kitId)?.burden).toBe(5);
        });
    });

    // ── legacy paths ──────────────────────────────────────────────────────

    describe('legacy 5e paths stay green', () => {
        it('keeps weight capacity, currency, equip, and transfer behavior', () => {
            inventoryRepo.addItem(testCharId, swordId, 2);

            const inv = inventoryRepo.getInventoryWithDetails(testCharId);
            expect(inv.totalWeight).toBe(6);
            expect(inv.capacity).toBe(210); // str 14 × 15
            expect(inv.currency).toEqual({ clim: 5 });

            inventoryRepo.equipItem(testCharId, swordId, 'mainhand');
            expect(inventoryRepo.getInventoryWithDetails(testCharId).items[0].equipped).toBe(true);

            // Equipped items can't transfer.
            expect(inventoryRepo.transferItem(testCharId, randomUUID(), swordId, 1)).toBe(false);

            inventoryRepo.unequipItem(testCharId, swordId);
            const charB = randomUUID();
            new CharacterRepository(getDb(':memory:')).create({
                id: charB, name: 'Legacy Receiver', class: 'fighter', level: 1, race: 'human',
                hp: 10, maxHp: 10, ac: 10,
                stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
                currency: { clim: 0 }, speed: 30,
                createdAt: now, updatedAt: now
            });
            expect(inventoryRepo.transferItem(testCharId, charB, swordId, 1)).toBe(true);
            expect(inventoryRepo.getInventory(testCharId).items
                .find(i => i.itemId === swordId)?.quantity).toBe(1);
        });
    });
});
