import * as fs from 'fs';
import { initDB } from '../../src/storage/db';
import { migrate } from '../../src/storage/migrations';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo';
import {
    provisionStartingEquipment,
    LYRIAN_STARTING_CLIM,
} from '../../src/services/starting-equipment.service';
import { Character } from '../../src/schema/character';
import { FIXED_TIMESTAMP } from '../fixtures.js';

const TEST_DB = 'test-starting-equipment.db';

function cleanup() {
    for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(TEST_DB + suffix)) fs.unlinkSync(TEST_DB + suffix);
    }
}

function createCharacter(db: ReturnType<typeof initDB>, id: string, className: string) {
    new CharacterRepository(db).create({
        id,
        name: `Provisioning ${id}`,
        stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
        hp: 30,
        maxHp: 30,
        ac: 10,
        level: 1,
        characterType: 'pc',
        characterClass: className,
        race: 'Human',
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
    } as Character);
}

describe('starting equipment weight', () => {
    let db: ReturnType<typeof initDB>;

    beforeEach(() => {
        cleanup();
        db = initDB(TEST_DB);
        migrate(db);
        createCharacter(db, 'rogue-1', 'rogue');
    });

    afterEach(() => {
        db.close();
        cleanup();
    });

    function carried(): Array<{ name: string; weight: number; quantity: number }> {
        return db.prepare(
            `SELECT items.name AS name, items.weight AS weight, inventory_items.quantity AS quantity
             FROM inventory_items JOIN items ON items.id = inventory_items.item_id
             WHERE inventory_items.character_id = ?`
        ).all('rogue-1') as Array<{ name: string; weight: number; quantity: number }>;
    }

    it('gives a rogue one 2 lb bag of ball bearings, not 1,000 one-pound bearings', () => {
        provisionStartingEquipment(db, 'rogue-1', 'rogue', 1);

        const bearings = carried().filter((row) => /ball bearings/i.test(row.name));
        expect(bearings).toEqual([{ name: 'Ball Bearings (bag of 1000)', weight: 2, quantity: 1 }]);
    });

    it('keeps a starting rogue well under their carrying capacity', () => {
        provisionStartingEquipment(db, 'rogue-1', 'rogue', 1);

        const total = carried().reduce((sum, row) => sum + row.weight * row.quantity, 0);
        // Strength 10 carries 150 lb; a 1st-level rogue's kit is a few dozen pounds.
        expect(total).toBeLessThan(150);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// Lyrian Chronicles v0.13.3 provisioning (P8.2)
// Canon: rulebook-0.13.3.md "Character Creation" step 6 — "Each character
// starts with 3000 Clim they can spend on basic equipment and items." and
// § Burden / § Kits (carried kit = Burden item; stored kit = 0 Burden).
// ═══════════════════════════════════════════════════════════════════════════
describe('Lyrian 3000 Clim & kit provisioning', () => {
    let db: ReturnType<typeof initDB>;
    let invRepo: InventoryRepository;

    beforeEach(() => {
        cleanup();
        db = initDB(TEST_DB);
        migrate(db);
        invRepo = new InventoryRepository(db);
        createCharacter(db, 'lyrian-1', 'duelist');
        createCharacter(db, 'rogue-2', 'rogue');
    });

    afterEach(() => {
        db.close();
        cleanup();
    });

    it('grants the canon 3000 Clim by default', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(LYRIAN_STARTING_CLIM);
        expect(LYRIAN_STARTING_CLIM).toBe(3000);
        expect(result.startingGold).toBe(3000);
        expect(result.itemsGranted).toEqual([]);
        expect(result.errors).toEqual([]);
    });

    it('lets the GM override the starting Clim', () => {
        provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            startingClim: 1200,
            requestedItems: [],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(1200);
    });

    it('routes to Lyrian provisioning when Lyrian options are present, even for a 5e class name', () => {
        const result = provisionStartingEquipment(db, 'rogue-2', 'rogue', 1, {
            requestedItems: [{ slugOrQuery: 'adventurer-s-kit' }],
        });

        // Lyrian path: 3000 - 100 (Adventurer's Kit), not the 5e rogue pack.
        expect(invRepo.getCurrency('rogue-2').clim).toBe(2900);
        expect(result.itemsGranted).toContain("Adventurer's Kit");
        expect(result.itemsGranted.some((name) => /ball bearings/i.test(name))).toBe(false);
    });

    it('purchases a catalog weapon, deducting the exact Clim cost', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [{ slugOrQuery: 'light-sword--one-handed-' }],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(2500); // 3000 - 500
        expect(result.errors).toEqual([]);
        expect(result.itemsGranted).toContain('Light Sword (One-Handed)');
        expect(result.lyrianItems).toEqual([{
            slug: 'light-sword--one-handed-',
            name: 'Light Sword (One-Handed)',
            quantity: 1,
            climCost: 500,
            purchased: true,
            storageZone: 'combat',
        }]);

        const inv = invRepo.getInventoryWithDetails('lyrian-1');
        expect(inv.items).toHaveLength(1);
        expect(inv.items[0].item.name).toBe('Light Sword (One-Handed)');
        expect(inv.items[0].quantity).toBe(1);
    });

    it('purchases armor and kits together, deducting the sum of catalog costs', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [
                { slugOrQuery: 'armor--light-' },               // 500 Clim, burden 1
                { slugOrQuery: 'adventurer-s-kit' },            // 100 Clim, burden 1
                { slugOrQuery: 'medical-kit', quantity: 2 },    // 500 x2 Clim, burden 2 x2
            ],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(3000 - 500 - 100 - 1000);
        expect(result.errors).toEqual([]);
        expect(result.lyrianItems?.map((entry) => entry.climCost * entry.quantity))
            .toEqual([500, 100, 1000]);

        const inv = invRepo.getInventoryWithDetails('lyrian-1');
        const medical = inv.items.find((row) => row.item.name === 'Medical Kit');
        expect(medical?.quantity).toBe(2);
    });

    it('rejects a purchase when Clim is insufficient, granting nothing for it', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            startingClim: 400,
            requestedItems: [{ slugOrQuery: 'medical-kit' }], // 500 Clim
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(400);
        expect(result.itemsGranted).toEqual([]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatch(/insufficient clim/i);
        expect(invRepo.getInventoryWithDetails('lyrian-1').items).toHaveLength(0);
    });

    it('grants without deducting when purchase is false', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [{ slugOrQuery: 'medical-kit', purchase: false }],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(3000);
        expect(result.lyrianItems?.[0]).toMatchObject({
            name: 'Medical Kit',
            climCost: 500,
            purchased: false,
        });
        expect(invRepo.getInventoryWithDetails('lyrian-1').items).toHaveLength(1);
    });

    it('warns and reports when granted Burden exceeds the Burden Limit', () => {
        // Heavy armor burden 3 x4 = 12 > canon limit 10 (Rooted when over).
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [
                { slugOrQuery: 'armor--heavy-', quantity: 4, purchase: false },
            ],
        });

        expect(result.burden).toEqual({ carried: 12, limit: 10, overLimit: true });
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toMatch(/burden/i);
    });

    it('reports Burden within the limit without warnings', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [
                { slugOrQuery: 'armor--light-', quantity: 2, purchase: false }, // 1 x2 = 2
            ],
        });

        expect(result.burden).toEqual({ carried: 2, limit: 10, overLimit: false });
        expect(result.warnings).toEqual([]);
    });

    it('counts a pack-stored kit at 0 Burden (RB § Kits)', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [
                { slugOrQuery: 'light-sword--one-handed-', purchase: false }, // burden 1, carried
                { slugOrQuery: 'medical-kit', purchase: false, storageZone: 'pack' }, // burden 2, stored
            ],
        });

        expect(result.burden?.carried).toBe(1);
        expect(result.burden?.overLimit).toBe(false);
        expect(result.lyrianItems?.[1].storageZone).toBe('pack');
    });

    it('fails gracefully on an unknown item query, still granting the Clim', () => {
        const result = provisionStartingEquipment(db, 'lyrian-1', 'duelist', 1, {
            requestedItems: [{ slugOrQuery: 'definitely-not-an-item' }],
        });

        expect(invRepo.getCurrency('lyrian-1').clim).toBe(3000);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatch(/failed to provision/i);
    });
});