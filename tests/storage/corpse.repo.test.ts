/**
 * AF-09 — CorpseRepository.generateLoot loot persistence + seeded RNG.
 *
 * generateLoot used to compute guaranteed + random drops into `itemsAdded` but
 * persist only the harvestable resources and currency, so the item drops were
 * phantom — `get_available_loot` / `loot_item` / `loot_all` never found them.
 * It also rolled with unseeded `Math.random()`. AF-09 materializes the drops
 * into the items + corpse_inventory tables and accepts an injectable `rng`.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { getDb } from '../../src/storage/index.js';
import { CorpseRepository } from '../../src/storage/repos/corpse.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

/** Deterministic LCG so seeded-rng assertions are reproducible. */
function seededRng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
    };
}

describe('CorpseRepository.generateLoot (AF-09)', () => {
    let repo: CorpseRepository;
    let itemRepo: ItemRepository;

    beforeEach(() => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM corpse_inventory');
        db.exec('DELETE FROM corpses');
        db.exec('DELETE FROM items');
        db.exec('DELETE FROM loot_tables');
        repo = new CorpseRepository(db);
        itemRepo = new ItemRepository(db);
    });

    function createCorpse(creatureType: string): string {
        return repo.createFromDeath(randomUUID(), `Dead ${creatureType}`, 'enemy', { creatureType }).id;
    }

    /** A goblin loot table: one guaranteed drop + one weighted random drop. */
    function createTestLootTable(): void {
        repo.createLootTable({
            name: 'AF-09 Test Loot',
            creatureTypes: ['goblin'],
            guaranteedDrops: [
                { itemId: null, itemTemplateId: null, itemName: 'Guaranteed Blade', quantity: { min: 1, max: 1 }, weight: 1 }
            ],
            randomDrops: [
                { itemId: null, itemTemplateId: null, itemName: 'Lucky Coin', quantity: { min: 1, max: 4 }, weight: 1 }
            ],
            currencyRange: { clim: { min: 1, max: 10 } }
        });
    }

    it('materializes guaranteed + random drops into corpse_inventory (retrievable)', () => {
        createTestLootTable();
        const corpseId = createCorpse('goblin');

        // rng always 0 -> every weight check passes and quantity rolls = min.
        const result = repo.generateLoot(corpseId, 'goblin', undefined, () => 0);
        expect(result.itemsAdded).toEqual([
            { name: 'Guaranteed Blade', quantity: 1 },
            { name: 'Lucky Coin', quantity: 1 }
        ]);

        // The drops are PERSISTED: getAvailableLoot retrieves them.
        const available = repo.getAvailableLoot(corpseId);
        expect(available).toHaveLength(2);
        const names = available.map(a => itemRepo.findById(a.itemId)?.name).sort();
        expect(names).toEqual(['Guaranteed Blade', 'Lucky Coin']);

        // lootItem retrieves one...
        const blade = available.find(a => itemRepo.findById(a.itemId)?.name === 'Guaranteed Blade')!;
        const looted = repo.lootItem(corpseId, blade.itemId, randomUUID());
        expect(looted.success).toBe(true);
        expect(looted.quantity).toBe(1);

        // ...and lootAll retrieves the rest.
        const rest = repo.lootAll(corpseId, randomUUID());
        expect(rest).toHaveLength(1);
        expect(rest[0].itemId).toBe(
            available.find(a => itemRepo.findById(a.itemId)?.name === 'Lucky Coin')!.itemId
        );
    });

    it('is deterministic with a seeded rng (same seed -> identical drops + currency)', () => {
        createTestLootTable();
        const corpseA = createCorpse('goblin');
        const corpseB = createCorpse('goblin');

        const first = repo.generateLoot(corpseA, 'goblin', undefined, seededRng(42));
        const second = repo.generateLoot(corpseB, 'goblin', undefined, seededRng(42));

        expect(first.itemsAdded).toEqual(second.itemsAdded);
        expect(first.currency).toEqual(second.currency);
        // The random drop's quantity is rng-dependent; prove the seed drives it
        // inside the table's declared range.
        const coin = first.itemsAdded.find(i => i.name === 'Lucky Coin');
        expect(coin?.quantity).toBeGreaterThanOrEqual(1);
        expect(coin?.quantity).toBeLessThanOrEqual(4);
    });

    it('reuses an existing item by exact name instead of minting a duplicate', () => {
        const now = new Date().toISOString();
        const existingId = randomUUID();
        itemRepo.create({
            id: existingId, name: 'Guaranteed Blade', type: 'misc', weight: 1, value: 10,
            createdAt: now, updatedAt: now
        });
        createTestLootTable();
        const corpseId = createCorpse('goblin');

        repo.generateLoot(corpseId, 'goblin', undefined, () => 0);

        const available = repo.getAvailableLoot(corpseId);
        const blade = available.find(a => a.itemId === existingId);
        expect(blade).toBeDefined(); // reused, not a new item row
    });
});