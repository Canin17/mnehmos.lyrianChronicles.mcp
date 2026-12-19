/**
 * P7.5 — Lyrian Talismans & single-use consumables replace 5e spell scrolls.
 *
 * scroll_manage's Lyrian actions (create_talisman / inspect_talisman /
 * activate_talisman) through the P7.5 engine (engine/magic/scroll.ts):
 *   - Catalog lookup: locking-seal is the ONLY v0.13.3 Talisman (activation
 *     cost '4 AP', burden 1, 500 Clim). Unknown slugs and non-talisman
 *     catalog items throw (router isError envelope).
 *   - Custom talismans: name + activationCost text ('2 RP') required;
 *     catalogSlug is 'custom'; overrides win over catalog values.
 *   - inspect: LyrianTalismanSchema payload validation; non-talisman items
 *     (legacy 5e scrolls included) are rejected.
 *   - activate: AP/RP activation cost validated against the caller's pools
 *     (all-or-nothing — an insufficient pool consumes nothing), executes
 *     WITHOUT 5e spell slots / class lists / Arcana checks, and consumes the
 *     single-use talisman from inventory.
 *   - Transitional fallback: the legacy 5e actions keep working until P12.4
 *     (legacy 'use' on a talisman item stays on the scroll path).
 *
 * Canon: rulebook-0.13.3.md + config/lyrian-v0.13.3-runtime.json items
 * (type 'Talisman' — locking-seal: activationCost '4 AP', burden 1, cost 500).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleScrollManage } from '../../src/server/consolidated/scroll-manage.js';
import {
    createTalismanFromCatalog,
    inspectTalisman,
    activateTalisman,
    parseTalismanActivationCost
} from '../../src/engine/magic/scroll.js';
import { LyrianTalismanSchema } from '../../src/schema/scroll.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { randomUUID } from 'crypto';
import type { Item } from '../../src/schema/inventory.js';
import type { Character } from '../../src/schema/character.js';

/** The only v0.13.3 catalog Talisman (pinned from the runtime catalog). */
const LOCKING_SEAL_ID = '6a9e68822d5e42e3f51b782e';

describe('P7.5 — Lyrian Talismans (scroll_manage)', () => {
    let characterId: string;
    let db: ReturnType<typeof getDb>;
    let characterRepo: CharacterRepository;
    let itemRepo: ItemRepository;
    let inventoryRepo: InventoryRepository;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        characterRepo = new CharacterRepository(db);
        itemRepo = new ItemRepository(db);
        inventoryRepo = new InventoryRepository(db);

        characterId = randomUUID();
        const now = new Date().toISOString();
        // charRepo.create takes the zod OUTPUT type — defaulted fields are
        // required in literals typed as Character (P5.4 precedent: cast).
        characterRepo.create({
            id: characterId,
            name: 'Talisman Tester',
            characterType: 'pc',
            level: 3,
            hp: 20,
            maxHp: 20,
            ac: 12,
            stats: { str: 10, dex: 12, con: 12, int: 14, wis: 10, cha: 10 },
            characterClass: 'wizard',
            createdAt: now,
            updatedAt: now
        } as Character);
    });

    const ctx = { sessionId: 'p7-5-test', worldId: '' };

    async function act(args: Record<string, unknown>): Promise<any> {
        const result = await handleScrollManage(args, ctx);
        return JSON.parse(result.content[0].text);
    }

    /** Create the catalog Locking Seal talisman; returns its item row id. */
    async function createCatalogTalisman(): Promise<string> {
        const parsed = await act({ action: 'create_talisman', catalogSlug: 'locking-seal' });
        expect(parsed.success).toBe(true);
        return parsed.itemId as string;
    }

    // ───────────────────────────────────────────────────────────────────────
    describe('catalog lookup (create_talisman)', () => {
        it('creates the Locking Seal from the Lyrian v0.13.3 catalog', async () => {
            const parsed = await act({ action: 'create_talisman', catalogSlug: 'locking-seal' });

            expect(parsed.success).toBe(true);
            expect(parsed.name).toBe('Locking Seal');
            expect(parsed.talismanId).toBe(LOCKING_SEAL_ID);
            expect(parsed.catalogSlug).toBe('locking-seal');
            expect(parsed.activationCost).toEqual({ resource: 'AP', amount: 4 });
            expect(parsed.climValue).toBe(500);
            expect(parsed.burden).toBe(1);
            expect(parsed.singleUse).toBe(true);
            expect(parsed.itemId).toBeDefined();
        });

        it('persists the talisman item row with the Lyrian payload', async () => {
            const parsed = await act({ action: 'create_talisman', catalogSlug: 'locking-seal' });

            const row = itemRepo.findById(parsed.itemId);
            expect(row).not.toBeNull();
            expect(row!.type).toBe('talisman');
            expect(row!.value).toBe(500);
            expect(row!.properties).toMatchObject({
                catalogSlug: 'locking-seal',
                singleUse: true,
                activationCost: { resource: 'AP', amount: 4 }
            });
        });

        it('rejects an unknown catalog slug', async () => {
            const parsed = await act({ action: 'create_talisman', catalogSlug: 'not-a-talisman' });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not found');
        });

        it('rejects a non-talisman catalog item', async () => {
            const parsed = await act({ action: 'create_talisman', catalogSlug: 'adventurer-s-kit' });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not a Talisman');
        });

        it('accepts the craft_talisman alias', async () => {
            const parsed = await act({ action: 'craft_talisman', catalogSlug: 'locking-seal' });
            expect(parsed.success).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    // ───────────────────────────────────────────────────────────────────────
    describe('custom talismans', () => {
        it('creates a custom talisman from name + activation cost', async () => {
            const parsed = await act({
                action: 'create_talisman',
                name: 'Seal of Holding',
                activationCost: '2 RP',
                abilitySlug: 'fireball',
                climValue: 300,
                burden: 1,
                description: 'A sealed tag that holds one object.'
            });

            expect(parsed.success).toBe(true);
            expect(parsed.name).toBe('Seal of Holding');
            expect(parsed.catalogSlug).toBe('custom');
            expect(parsed.activationCost).toEqual({ resource: 'RP', amount: 2 });
            expect(parsed.abilitySlug).toBe('fireball');
            expect(parsed.climValue).toBe(300);
            expect(parsed.burden).toBe(1);
            expect(parsed.singleUse).toBe(true);
            expect(parsed.talismanId).toBeDefined();
        });

        it('requires a name for custom talismans', async () => {
            const parsed = await act({ action: 'create_talisman', activationCost: '2 RP' });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('requires a name');
        });

        it('requires an activation cost for custom talismans', async () => {
            const parsed = await act({ action: 'create_talisman', name: 'Seal of Holding' });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('requires an activationCost');
        });

        it('rejects unparseable activation cost text', async () => {
            const parsed = await act({
                action: 'create_talisman',
                name: 'Bad Seal',
                activationCost: '4 Clim'
            });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('Cannot parse');
        });

        it('lets overrides win over catalog values', async () => {
            const parsed = await act({
                action: 'create_talisman',
                catalogSlug: 'locking-seal',
                activationCost: '1 RP',
                climValue: 100
            });
            expect(parsed.success).toBe(true);
            expect(parsed.activationCost).toEqual({ resource: 'RP', amount: 1 });
            expect(parsed.climValue).toBe(100);
        });
    });

    // ───────────────────────────────────────────────────────────────────────
    describe('inspect_talisman', () => {
        it('inspects a catalog talisman', async () => {
            const itemId = await createCatalogTalisman();

            const parsed = await act({ action: 'inspect_talisman', talismanItemId: itemId });

            expect(parsed.success).toBe(true);
            expect(parsed.name).toBe('Locking Seal');
            expect(parsed.catalogSlug).toBe('locking-seal');
            expect(parsed.activationCost).toEqual({ resource: 'AP', amount: 4 });
            expect(parsed.climValue).toBe(500);
            expect(parsed.burden).toBe(1);
            expect(parsed.singleUse).toBe(true);
            expect(parsed.description).toContain('Kiraran');
        });

        it('rejects a legacy 5e scroll', async () => {
            const created = await act({
                action: 'create',
                spellName: 'Fireball',
                spellLevel: 3,
                spellClass: 'wizard'
            });
            const scrollId = created.scrollId;

            const parsed = await act({ action: 'inspect_talisman', talismanItemId: scrollId });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not a talisman');
        });

        it('returns not found for a missing item', async () => {
            const parsed = await act({ action: 'inspect_talisman', talismanItemId: randomUUID() });
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not found');
        });

        it('accepts the examine_talisman alias', async () => {
            const itemId = await createCatalogTalisman();
            const parsed = await act({ action: 'examine_talisman', talismanItemId: itemId });
            expect(parsed.success).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    // ───────────────────────────────────────────────────────────────────────
    describe('activate_talisman', () => {
        it('activates with a sufficient AP pool and consumes the talisman', async () => {
            const itemId = await createCatalogTalisman();
            inventoryRepo.addItem(characterId, itemId, 1);

            const parsed = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: itemId,
                ap: 4
            });

            expect(parsed.success).toBe(true);
            expect(parsed.consumed).toBe(true);
            expect(parsed.requiresCheck).toBe(false);
            expect(parsed.reason).toBe('activated');
            expect(parsed.talismanName).toBe('Locking Seal');
            expect(parsed.activationCost).toEqual({ resource: 'AP', amount: 4 });
            expect(parsed.apSpent).toBe(4);
            expect(parsed.apRemaining).toBe(0);
            expect(parsed.message).toContain('consumed');

            // Single-use: the talisman is gone from inventory.
            const inventory = inventoryRepo.getInventory(characterId);
            expect(inventory.items.filter(i => i.itemId === itemId)).toHaveLength(0);
        });

        it('does not consume on an insufficient AP pool', async () => {
            const itemId = await createCatalogTalisman();
            inventoryRepo.addItem(characterId, itemId, 1);

            const parsed = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: itemId,
                ap: 3
            });

            expect(parsed.success).toBe(false);
            expect(parsed.consumed).toBe(false);
            expect(parsed.reason).toBe('insufficient_ap');
            expect(parsed.message).toContain('not consumed');

            const inventory = inventoryRepo.getInventory(characterId);
            expect(inventory.items.filter(i => i.itemId === itemId)).toHaveLength(1);
        });

        it('validates RP costs on custom talismans', async () => {
            const created = await act({
                action: 'create_talisman',
                name: 'Seal of Holding',
                activationCost: '2 RP'
            });
            const itemId = created.itemId;
            inventoryRepo.addItem(characterId, itemId, 1);

            const insufficient = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: itemId,
                rp: 1
            });
            expect(insufficient.success).toBe(false);
            expect(insufficient.reason).toBe('insufficient_rp');
            expect(insufficient.consumed).toBe(false);

            const ok = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: itemId,
                rp: 2
            });
            expect(ok.success).toBe(true);
            expect(ok.consumed).toBe(true);
            expect(ok.rpSpent).toBe(2);
            expect(ok.rpRemaining).toBe(0);
        });

        it('fails when the talisman is not in inventory', async () => {
            const itemId = await createCatalogTalisman();

            const parsed = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: itemId,
                ap: 4
            });

            expect(parsed.success).toBe(false);
            expect(parsed.consumed).toBe(false);
            expect(parsed.reason).toBe('not_in_inventory');
        });

        it('fails for a non-talisman item', async () => {
            const created = await act({
                action: 'create',
                spellName: 'Fireball',
                spellLevel: 3,
                spellClass: 'wizard'
            });
            inventoryRepo.addItem(characterId, created.scrollId, 1);

            const parsed = await act({
                action: 'activate_talisman',
                characterId,
                talismanItemId: created.scrollId,
                ap: 4
            });

            expect(parsed.success).toBe(false);
            expect(parsed.reason).toBe('invalid_talisman');
        });

        it('accepts the use_talisman alias', async () => {
            const itemId = await createCatalogTalisman();
            inventoryRepo.addItem(characterId, itemId, 1);

            const parsed = await act({
                action: 'use_talisman',
                characterId,
                talismanItemId: itemId,
                ap: 4
            });

            expect(parsed.success).toBe(true);
            expect(parsed.consumed).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });

        it('leaves the legacy 5e use action on the scroll path until P12.4', async () => {
            const itemId = await createCatalogTalisman();
            inventoryRepo.addItem(characterId, itemId, 1);

            // Legacy 'use' is the 5e scroll path: a talisman item is not a
            // scroll, so it fails as invalid_scroll (transitional fallback).
            const parsed = await act({
                action: 'use',
                characterId,
                scrollItemId: itemId
            });

            expect(parsed.success).toBe(false);
            expect(parsed.reason).toBe('invalid_scroll');
            expect(parsed.consumed).toBe(false);
        });
    });

    // ───────────────────────────────────────────────────────────────────────
    describe('engine primitives', () => {
        it('parseTalismanActivationCost normalizes catalog cost text', () => {
            expect(parseTalismanActivationCost('4 AP')).toEqual({ resource: 'AP', amount: 4 });
            expect(parseTalismanActivationCost(' 2 rp ')).toEqual({ resource: 'RP', amount: 2 });
            expect(parseTalismanActivationCost('0 AP')).toEqual({ resource: 'AP', amount: 0 });
            expect(() => parseTalismanActivationCost('4 Clim')).toThrow('Cannot parse');
            expect(() => parseTalismanActivationCost('')).toThrow('Cannot parse');
        });

        it('createTalismanFromCatalog builds a schema-valid catalog talisman', () => {
            const creation = createTalismanFromCatalog('locking-seal');

            expect(creation.talisman.id).toBe(LOCKING_SEAL_ID);
            expect(creation.talisman.catalogSlug).toBe('locking-seal');
            expect(creation.talisman.name).toBe('Locking Seal');
            expect(creation.talisman.activationCost).toEqual({ resource: 'AP', amount: 4 });
            expect(creation.talisman.climValue).toBe(500);
            expect(creation.talisman.burden).toBe(1);
            expect(creation.talisman.singleUse).toBe(true);
            expect(creation.item.type).toBe('talisman');
            expect(creation.item.value).toBe(500);

            // Round-trips through the schema.
            expect(LyrianTalismanSchema.parse(creation.talisman)).toEqual(creation.talisman);
        });

        it('createTalismanFromCatalog carries ability overrides', () => {
            const creation = createTalismanFromCatalog('locking-seal', { abilitySlug: 'fireball' });
            expect(creation.talisman.abilitySlug).toBe('fireball');
        });

        it('createTalismanFromCatalog builds custom talismans without a slug', () => {
            const creation = createTalismanFromCatalog(undefined, {
                name: 'Seal of Holding',
                activationCost: '2 RP',
                climValue: 300
            });

            expect(creation.talisman.catalogSlug).toBe('custom');
            expect(creation.talisman.activationCost).toEqual({ resource: 'RP', amount: 2 });
            expect(creation.talisman.climValue).toBe(300);
            expect(creation.talisman.id).toMatch(/^[0-9a-f-]{36}$/);
        });

        it('inspectTalisman rejects non-talisman items and broken payloads', () => {
            const sword: Item = {
                id: 'sword-1',
                name: 'Longsword',
                type: 'weapon',
                weight: 3,
                value: 15,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            };
            expect(inspectTalisman(sword).valid).toBe(false);
            expect(inspectTalisman(sword).error).toContain('not a talisman');

            const broken: Item = {
                id: 'broken-talisman',
                name: 'Broken Talisman',
                type: 'talisman',
                weight: 0,
                value: 0,
                properties: { singleUse: true },
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            };
            expect(inspectTalisman(broken).valid).toBe(false);
            expect(inspectTalisman(broken).error).toContain('invalid Lyrian talisman payload');
        });

        it('activateTalisman validates costs and consumes at the engine level', () => {
            const creation = createTalismanFromCatalog('locking-seal');
            const now = new Date().toISOString();
            const item: Item = {
                ...creation.item,
                id: 'talisman-1',
                createdAt: now,
                updatedAt: now
            };
            itemRepo.create(item);
            inventoryRepo.addItem(characterId, item.id, 1);

            const insufficient = activateTalisman(
                characterRepo.findById(characterId)!,
                item,
                inventoryRepo,
                { ap: 3 }
            );
            expect(insufficient.success).toBe(false);
            expect(insufficient.reason).toBe('insufficient_ap');
            expect(insufficient.consumed).toBe(false);

            const ok = activateTalisman(
                characterRepo.findById(characterId)!,
                item,
                inventoryRepo,
                { ap: 4 }
            );
            expect(ok.success).toBe(true);
            expect(ok.consumed).toBe(true);
            expect(ok.requiresCheck).toBe(false);
            expect(ok.apSpent).toBe(4);
            expect(ok.apRemaining).toBe(0);

            const inventory = inventoryRepo.getInventory(characterId);
            expect(inventory.items.filter(i => i.itemId === item.id)).toHaveLength(0);
        });
    });
});