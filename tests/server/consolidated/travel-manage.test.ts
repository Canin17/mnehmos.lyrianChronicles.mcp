/**
 * Tests for consolidated travel_manage tool
 * Validates all 3 actions: travel, loot, rest
 */

import { handleTravelManage, TravelManageTool } from '../../../src/server/consolidated/travel-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { PartyRepository } from '../../../src/storage/repos/party.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { CorpseRepository } from '../../../src/storage/repos/corpse.repo.js';
import { InventoryRepository } from '../../../src/storage/repos/inventory.repo.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- TRAVEL_MANAGE_JSON\n([\s\S]*?)\nTRAVEL_MANAGE_JSON -->/);
    if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
    }
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) {
            return parsed;
        }
    } catch {
        // Not valid JSON
    }
    return { error: 'parse_failed', rawText: text };
}

/** Insert an item directly (the corpse_inventory/inventory_items FK needs the items row). */
function insertItem(name: string): string {
    const itemId = randomUUID();
    const nowIso = new Date().toISOString();
    getDb().prepare(`
        INSERT INTO items (id, name, description, type, weight, value, created_at, updated_at)
        VALUES (?, ?, '', 'misc', 1, 10, ?, ?)
    `).run(itemId, name, nowIso, nowIso);
    return itemId;
}

describe('travel_manage consolidated tool', () => {
    let testPartyId: string;
    let testCharacterId: string;
    let testCharacter2Id: string;
    let testPoiId: string;
    let testEncounterId: string;
    const ctx = { sessionId: 'test-session' };

    beforeEach(async () => {
        closeDb();
        const db = getDb(':memory:');
        const now = new Date().toISOString();

        // Create pois table with snake_case column names (matching implementation)
        db.exec(`
            CREATE TABLE IF NOT EXISTS pois (
                id TEXT PRIMARY KEY,
                worldId TEXT,
                name TEXT,
                type TEXT,
                x INTEGER,
                y INTEGER,
                discoveryState TEXT DEFAULT 'unknown',
                discoveryDc INTEGER DEFAULT 15,
                networkId TEXT,
                created_at TEXT,
                updated_at TEXT
            )
        `);

        // Create rooms table
        db.exec(`
            CREATE TABLE IF NOT EXISTS rooms (
                id TEXT PRIMARY KEY,
                networkId TEXT,
                name TEXT,
                description TEXT,
                exits TEXT,
                createdAt TEXT,
                updatedAt TEXT
            )
        `);

        // Add currentLocation column to parties if needed
        try {
            db.exec(`ALTER TABLE parties ADD COLUMN currentLocation TEXT`);
        } catch {
            // Column might already exist
        }

        // Create test characters
        const charRepo = new CharacterRepository(db);
        testCharacterId = randomUUID();
        charRepo.create({
            id: testCharacterId,
            name: 'Test Fighter',
            race: 'Human',
            characterClass: 'Fighter',
            characterType: 'pc',
            level: 5,
            hp: 30,
            maxHp: 50,
            ac: 18,
            stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 },
            createdAt: now,
            updatedAt: now
        } as any);

        testCharacter2Id = randomUUID();
        charRepo.create({
            id: testCharacter2Id,
            name: 'Test Wizard',
            race: 'Elf',
            characterClass: 'Wizard',
            characterType: 'pc',
            level: 5,
            hp: 20,
            maxHp: 35,
            ac: 12,
            stats: { str: 8, dex: 14, con: 12, int: 18, wis: 14, cha: 10 },
            createdAt: now,
            updatedAt: now
        } as any);

        // Create test party
        const partyRepo = new PartyRepository(db);
        testPartyId = randomUUID();
        partyRepo.create({
            id: testPartyId,
            name: 'Test Party',
            createdAt: now,
            updatedAt: now
        });
        partyRepo.addMember({
            id: randomUUID(),
            partyId: testPartyId,
            characterId: testCharacterId,
            role: 'leader',
            isActive: true,
            position: 0,
            sharePercentage: 50,
            joinedAt: now,
            notes: ''
        });
        partyRepo.addMember({
            id: randomUUID(),
            partyId: testPartyId,
            characterId: testCharacter2Id,
            role: 'member',
            isActive: true,
            position: 1,
            sharePercentage: 50,
            joinedAt: now,
            notes: ''
        });

        // Create test POI
        testPoiId = randomUUID();
        db.prepare(`
            INSERT INTO pois (id, worldId, name, type, x, y, discoveryState, discoveryDc, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(testPoiId, 'world-1', 'Ancient Temple', 'dungeon', 50, 75, 'discovered', 15, now, now);

        // Create test encounter and corpses directly via SQL
        testEncounterId = randomUUID();
        db.prepare(`
            INSERT INTO corpses (
                id, character_id, character_name, character_type, creature_type, cr,
                world_id, region_id, position_x, position_y, encounter_id,
                state, state_updated_at, harvestable, harvestable_resources,
                currency, looted, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            randomUUID(), randomUUID(), 'Goblin Warrior', 'enemy', 'goblin', 0.25,
            null, null, 0, 0, testEncounterId,
            'fresh', now, 0, JSON.stringify([]),
            JSON.stringify({ clim: 5 }), 0, now, now
        );
        db.prepare(`
            INSERT INTO corpses (
                id, character_id, character_name, character_type, creature_type, cr,
                world_id, region_id, position_x, position_y, encounter_id,
                state, state_updated_at, harvestable, harvestable_resources,
                currency, looted, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            randomUUID(), randomUUID(), 'Goblin Archer', 'enemy', 'goblin', 0.25,
            null, null, 0, 0, testEncounterId,
            'fresh', now, 0, JSON.stringify([]),
            JSON.stringify({ clim: 3 }), 0, now, now
        );
    });

    describe('Tool Definition', () => {
        it('should have correct tool name', () => {
            expect(TravelManageTool.name).toBe('travel_manage');
        });

        it('should list all available actions in description', () => {
            expect(TravelManageTool.description).toContain('travel');
            expect(TravelManageTool.description).toContain('loot');
            expect(TravelManageTool.description).toContain('rest');
        });
    });

    describe('travel action', () => {
        it('should travel to discovered POI', async () => {
            const result = await handleTravelManage({
                action: 'travel',
                partyId: testPartyId,
                poiId: testPoiId
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('travel');
            expect(data.destination.name).toBe('Ancient Temple');
            expect(data.discovered).toBe(true);
        });

        it('should auto-discover undiscovered POI when flag set', async () => {
            // First set POI to unknown
            const db = getDb(':memory:');
            db.prepare('UPDATE pois SET discoveryState = ? WHERE id = ?')
                .run('unknown', testPoiId);

            const result = await handleTravelManage({
                action: 'travel',
                partyId: testPartyId,
                poiId: testPoiId,
                autoDiscover: true
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.discovered).toBe(true);
        });

        it('should promote rumored POI to discovered upon arrival (BUG-12)', async () => {
            const db = getDb(':memory:');
            db.prepare('UPDATE pois SET discoveryState = ? WHERE id = ?')
                .run('rumored', testPoiId);

            const result = await handleTravelManage({
                action: 'travel_stealthily',
                partyId: testPartyId,
                poiId: testPoiId,
                autoDiscover: true
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.discovered).toBe(true);

            const row = db.prepare('SELECT discoveryState FROM pois WHERE id = ?')
                .get(testPoiId) as { discoveryState: string };
            expect(row.discoveryState).toBe('discovered');
        });

        it('should return error for missing partyId', async () => {
            const result = await handleTravelManage({
                action: 'travel',
                poiId: testPoiId
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should return error for non-existent party', async () => {
            const result = await handleTravelManage({
                action: 'travel',
                partyId: 'non-existent',
                poiId: testPoiId
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should return error for non-existent POI', async () => {
            const result = await handleTravelManage({
                action: 'travel',
                partyId: testPartyId,
                poiId: 'non-existent'
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should accept "move" alias', async () => {
            const result = await handleTravelManage({
                action: 'move',
                partyId: testPartyId,
                poiId: testPoiId
            }, ctx);

            const data = parseResult(result);
            expect(data.actionType).toBe('travel');
        });
    });

    describe('loot action', () => {
        it('should loot all corpses from encounter', async () => {
            const result = await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('loot');
            expect(data.corpsesLooted).toBe(2);
            expect(data.currency.clim).toBe(8); // 5 + 3
        });

        it('should distribute loot evenly to party', async () => {
            const result = await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                partyId: testPartyId,
                distributeEvenly: true
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.distributions.length).toBe(2); // Two party members
        });

        it('should return error for missing encounterId', async () => {
            const result = await handleTravelManage({
                action: 'loot',
                looterId: testCharacterId
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should return error when no looter specified', async () => {
            const result = await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should accept "loot_encounter" alias', async () => {
            const result = await handleTravelManage({
                action: 'loot_encounter',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx);

            const data = parseResult(result);
            expect(data.actionType).toBe('loot');
        });
    });

    describe('rest action', () => {
        it('should perform long rest and restore HP', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('rest');
            expect(data.restType).toBe('long');
            expect(data.members.length).toBe(2);
            // Check that HP was restored
            const fighter = data.members.find((m: any) => m.characterName === 'Test Fighter');
            expect(fighter.hpAfter).toBe(50); // maxHp
        });

        it('should perform short rest with hit dice', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'short',
                hitDicePerMember: 2
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.restType).toBe('short');
            // HP should increase (but not necessarily to max)
            expect(data.totalHealed).toBeGreaterThanOrEqual(0);
        });

        it('should use custom hit dice allocation', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'short',
                hitDiceAllocation: {
                    [testCharacterId]: 3,
                    [testCharacter2Id]: 1
                }
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
        });

        it('should return error for missing partyId', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                restType: 'long'
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should return error for non-existent party', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: 'non-existent',
                restType: 'long'
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe(true);
        });

        it('should accept "long_rest" alias', async () => {
            const result = await handleTravelManage({
                action: 'long_rest',
                partyId: testPartyId
            }, ctx);

            const data = parseResult(result);
            expect(data.actionType).toBe('rest');
        });

        it('should accept "camp" alias', async () => {
            const result = await handleTravelManage({
                action: 'camp',
                partyId: testPartyId,
                restType: 'long'
            }, ctx);

            const data = parseResult(result);
            expect(data.actionType).toBe('rest');
        });
    });

    describe('fuzzy matching', () => {
        it('should auto-correct close typos', async () => {
            const result = await handleTravelManage({
                action: 'travl',  // Missing 'e'
                partyId: testPartyId,
                poiId: testPoiId
            }, ctx);

            const data = parseResult(result);
            expect(data.actionType).toBe('travel');
        });

        it('should provide helpful error for unknown action', async () => {
            const result = await handleTravelManage({
                action: 'xyz'
            }, ctx);

            const data = parseResult(result);
            expect(data.error).toBe('invalid_action');
            expect(data.message).toContain('Unknown action');
        });
    });

    describe('output formatting', () => {
        it('should include rich text formatting for travel', async () => {
            const result = await handleTravelManage({
                action: 'travel',
                partyId: testPartyId,
                poiId: testPoiId
            }, ctx);

            const text = result.content[0].text;
            expect(text.toUpperCase()).toContain('TRAVEL');
        });

        it('should include rich text formatting for loot', async () => {
            const result = await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx);

            const text = result.content[0].text;
            expect(text.toUpperCase()).toContain('LOOT');
        });

        it('should include rich text formatting for rest', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx);

            const text = result.content[0].text;
            expect(text.toUpperCase()).toContain('REST');
        });

        it('should embed JSON for parsing', async () => {
            const result = await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx);

            const text = result.content[0].text;
            expect(text).toContain('<!-- TRAVEL_MANAGE_JSON');
        });
    });

    // H1-3: the rest combat gate queried camelCase party_members columns
    // (characterId/partyId) and swallowed the resulting SQL error, so the
    // gate never fired. The real columns are snake_case.
    describe('rest party combat gate (H1-3)', () => {
        function insertEncounter(status: string, memberIds: string[]): string {
            const id = randomUUID();
            const nowIso = new Date().toISOString();
            getDb().prepare(`
                INSERT INTO encounters (id, tokens, round, active_token_id, status, created_at, updated_at)
                VALUES (?, ?, 1, NULL, ?, ?, ?)
            `).run(id, JSON.stringify(memberIds.map(memberId => ({ id: memberId }))), status, nowIso, nowIso);
            return id;
        }

        it('blocks rest while a party member is in an active encounter', async () => {
            insertEncounter('active', [testCharacterId]);

            const data = parseResult(await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx));

            expect(data.error).toBe(true);
            expect(data.message).toBe('In combat');
        });

        it('allows rest once the encounter is completed', async () => {
            insertEncounter('completed', [testCharacterId]);

            const data = parseResult(await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx));

            expect(data.success).toBe(true);
        });

        it('surfaces real SQL errors instead of swallowing them', async () => {
            // Invalid tokens JSON is a genuine query error — the old
            // swallow-everything catch let the rest slip through.
            const nowIso = new Date().toISOString();
            getDb().prepare(`
                INSERT INTO encounters (id, tokens, round, active_token_id, status, created_at, updated_at)
                VALUES (?, 'not-json', 1, NULL, 'active', ?, ?)
            `).run(randomUUID(), nowIso, nowIso);

            await expect(handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx)).rejects.toThrow();
        });

        it('tolerates a database without the encounters table', async () => {
            getDb().exec('DROP TABLE encounters');

            const data = parseResult(await handleTravelManage({
                action: 'rest',
                partyId: testPartyId,
                restType: 'long'
            }, ctx));

            expect(data.success).toBe(true);
        });
    });

    // H2-1: loot computed everything but persisted nothing — the `inventory`
    // pseudo-column write was stripped by CharacterSchema.parse,
    // lootCurrency ran with transferToLooter=false, and allItems was never
    // pushed. Items and Clim must actually move.
    describe('loot persistence (H2-1)', () => {
        it('grants corpse items and Clim to the looter and flags the corpses looted', async () => {
            const corpseRepo = new CorpseRepository(getDb());
            const corpses = corpseRepo.findByEncounterId(testEncounterId);
            expect(corpses).toHaveLength(2);
            const swordId = insertItem('Goblin Sword');
            corpseRepo.addToCorpseInventory(corpses[0].id, swordId, 2);

            const data = parseResult(await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx));

            expect(data.success).toBe(true);
            expect(data.corpsesLooted).toBe(2);
            expect(data.totalItems).toBe(2);

            // The item stack lands in the looter's inventory for real...
            const invRepo = new InventoryRepository(getDb());
            const sword = invRepo.getInventory(testCharacterId).items
                .find(i => i.itemId === swordId);
            expect(sword?.quantity).toBe(2);
            // ...and the distribution report names it.
            expect(data.distributions[0].items).toEqual(['2x Goblin Sword']);

            // The Clim (5 + 3) is credited, not just marked looted.
            const charRepo = new CharacterRepository(getDb());
            expect(charRepo.findById(testCharacterId)!.currency.clim).toBe(8);

            // Both corpses carry the looted flag — a re-run skips them
            // (the currency-only corpse never passes through lootItem).
            expect(corpseRepo.findById(corpses[0].id)!.looted).toBe(true);
            expect(corpseRepo.findById(corpses[1].id)!.looted).toBe(true);
        });

        it('skips already-looted corpses on a re-run', async () => {
            await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx);

            const second = parseResult(await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                looterId: testCharacterId
            }, ctx));

            expect(second.success).toBe(true);
            expect(second.corpsesLooted).toBe(0);
            expect(second.currency.clim).toBe(0);
        });

        it('distributes items and Clim evenly across the party', async () => {
            const corpseRepo = new CorpseRepository(getDb());
            const corpses = corpseRepo.findByEncounterId(testEncounterId);
            const swordId = insertItem('Goblin Sword');
            const bowId = insertItem('Goblin Bow');
            corpseRepo.addToCorpseInventory(corpses[0].id, swordId, 1);
            corpseRepo.addToCorpseInventory(corpses[0].id, bowId, 1);

            const data = parseResult(await handleTravelManage({
                action: 'loot',
                encounterId: testEncounterId,
                partyId: testPartyId,
                distributeEvenly: true
            }, ctx));

            expect(data.success).toBe(true);
            expect(data.distributions).toHaveLength(2);
            // Which member receives which stack follows the
            // corpse_inventory read order (not contractual), so pin the
            // split — one item per member, both items accounted for —
            // not the assignment.
            const distributed = [
                data.distributions[0].items[0],
                data.distributions[1].items[0],
            ];
            expect(distributed.slice().sort()).toEqual(['Goblin Bow', 'Goblin Sword']);

            const invRepo = new InventoryRepository(getDb());
            expect(invRepo.getInventory(testCharacterId).items).toHaveLength(1);
            expect(invRepo.getInventory(testCharacter2Id).items).toHaveLength(1);

            // Clim splits floor(8 / 2) = 4 per member.
            const charRepo = new CharacterRepository(getDb());
            expect(charRepo.findById(testCharacterId)!.currency.clim).toBe(4);
            expect(charRepo.findById(testCharacter2Id)!.currency.clim).toBe(4);
        });
    });
});
