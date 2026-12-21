import { handleCharacterManage, CharacterManageTool } from '../../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../../src/storage/repos/class-progression.repo.js';
import { ItemRepository } from '../../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../../src/storage/repos/inventory.repo.js';
import { DISCORD_SHEET_VIEWS, DISCORD_SHEET_VIEW_META } from '../../../src/server/utils/discord-sheet.js';
import { randomUUID } from 'crypto';

/**
 * Extract embedded JSON from ASCII-formatted response
 * Looks for <!-- TAG_JSON ... TAG_JSON --> pattern
 */
function extractJson(text: string): unknown {
    // Try embedded JSON first (new format)
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
    }
    // Fall back to direct JSON parse (old format)
    return JSON.parse(text);
}

describe('character_manage consolidated tool', () => {
    let db: ReturnType<typeof getDb>;
    let characterRepo: CharacterRepository;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        characterRepo = new CharacterRepository(db);
    });

    const ctx = { worldId: '', partyId: '', encounterContext: null };

    describe('tool definition', () => {
        it('should have correct name and description', () => {
            expect(CharacterManageTool.name).toBe('character_manage');
            expect(CharacterManageTool.description).toContain('character');
        });

        it('should list all actions in description', () => {
            expect(CharacterManageTool.description).toContain('create');
            expect(CharacterManageTool.description).toContain('get');
            expect(CharacterManageTool.description).toContain('update');
            expect(CharacterManageTool.description).toContain('list');
            expect(CharacterManageTool.description).toContain('delete');
            expect(CharacterManageTool.description).toContain('add_xp');
            expect(CharacterManageTool.description).toContain('level_up');
            expect(CharacterManageTool.description).toContain('discord_sheet');
        });

        it('description directs Discord sheet display to discord_sheet, not get (Chunk P6)', () => {
            const description = CharacterManageTool.description;
            // The top-visible instruction, verbatim in substance.
            expect(description).toContain('SHOWING A SHEET IN DISCORD');
            expect(description).toContain('show, display, or pull up a character sheet in Discord');
            expect(description).toContain("ALWAYS call action: 'discord_sheet'");
            expect(description).toContain('(aliases: sheet, discord)');
            expect(description).toContain("do NOT call action: 'get'");
            expect(description).toContain('hand-format stats as prose');
            // 'get' is positioned as the compact silent/internal lookup.
            expect(description).toContain('compact silent/internal-DM lookup');
            // The instruction is top-visible: it precedes the GM ONBOARDING block.
            expect(description.indexOf('SHOWING A SHEET IN DISCORD')).toBeLessThan(
                description.indexOf('GM ONBOARDING'),
            );
        });

        it('documents class-aware spell choices and exposes the D&D level range', () => {
            expect(CharacterManageTool.description).toContain('knownSpells');
            expect(CharacterManageTool.description).toContain('preparedSpells');
            expect(CharacterManageTool.description).toContain('daily preparation is not used');
            expect(CharacterManageTool.inputSchema.parse({ action: 'create', name: 'Level Seven', level: 7 }).level).toBe(7);
            expect(() => CharacterManageTool.inputSchema.parse({ action: 'create', name: 'Too Powerful', level: 21 })).toThrow();
        });

        it('exposes cantripsKnown through the MCP registration schema', () => {
            const parsed = CharacterManageTool.inputSchema.parse({
                action: 'update',
                characterId: randomUUID(),
                cantripsKnown: ['Guidance'],
            });

            expect(parsed.cantripsKnown).toEqual(['Guidance']);
        });

        // BM-A1: withSession parses through inputSchema and z.object strips
        // undeclared fields — the token visual identity fields must be
        // declared here or create/update silently drops them.
        it('exposes token visual identity through the MCP registration schema (BM-A1)', () => {
            const parsed = CharacterManageTool.inputSchema.parse({
                action: 'create',
                name: 'Token Identity',
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'KI',
            });

            expect(parsed.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(parsed.tokenColor).toBe('#3b82f6');
            expect(parsed.tokenLabel).toBe('KI');
        });
    });

    describe('action: create', () => {
        it('should create a character with minimal params', async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Test Hero'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.id).toBeDefined();
            expect(parsed.name).toBe('Test Hero');
            expect(parsed.characterType).toBe('pc');
            expect(parsed.level).toBe(1);
        });

        it('should create a character with full params', async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Valeros',
                class: 'Fighter',
                race: 'Human',
                level: 5,
                hp: 45,
                maxHp: 45,
                ac: 18,
                stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 },
                saveProficiencies: ['str', 'con'],
                skillProficiencies: ['athletics', 'perception'],
                expertise: ['athletics'],
                languages: ['Common', 'Draconic'],
                toolProficiencies: ['vehicles (land)'],
                characterType: 'pc'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.name).toBe('Valeros');
            expect(parsed.characterClass).toBe('Fighter');
            expect(parsed.race).toBe('Human');
            expect(parsed.level).toBe(5);
            expect(parsed.saveProficiencies).toEqual(['str', 'con']);
            expect(parsed.skillProficiencies).toEqual(['athletics', 'perception']);
            expect(parsed.expertise).toEqual(['athletics']);
            expect(parsed.languages).toEqual(['Common', 'Draconic']);
            expect(parsed.toolProficiencies).toEqual(['vehicles (land)']);
        });

        it('persists explicit cantrips on create and update', async () => {
            const createdResult = await handleCharacterManage({
                action: 'create',
                name: 'Spellbook Test',
                class: 'Wizard',
                cantripsKnown: ['Fire Bolt'],
                knownSpells: ['Magic Missile'],
                preparedSpells: ['Magic Missile'],
            }, ctx);
            const created = extractJson(createdResult.content[0].text);

            expect(created.cantripsKnown).toEqual(['Fire Bolt']);

            const updatedResult = await handleCharacterManage({
                action: 'update',
                characterId: created.id,
                cantripsKnown: ['Ray of Frost'],
            }, ctx);
            const updated = extractJson(updatedResult.content[0].text);

            expect(updated.cantripsKnown).toEqual(['Ray of Frost']);
        });

        it('persists Discord owner tracking on create and get (Lyrian + legacy paths)', async () => {
            const lyrian = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Owner Lyric',
                primaryRace: 'chimera',
                mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
                subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
                ownerDiscordId: '149123456789012345',
                ownerDiscordName: 'Canin',
            }, ctx)).content[0].text);
            expect(lyrian.success).toBe(true);
            expect(lyrian.ownerDiscordId).toBe('149123456789012345');
            expect(lyrian.ownerDiscordName).toBe('Canin');

            const lyrianGet = extractJson((await handleCharacterManage({
                action: 'get', characterId: lyrian.id,
            }, ctx)).content[0].text);
            expect(lyrianGet.ownerDiscordId).toBe('149123456789012345');
            expect(lyrianGet.ownerDiscordName).toBe('Canin');

            // The legacy 5e create path persists the owner fields too.
            const legacy = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Owner Legacy',
                ownerDiscordId: '987654321098765432',
                ownerDiscordName: '@rana',
            }, ctx)).content[0].text);
            expect(legacy.success).toBe(true);
            const legacyGet = extractJson((await handleCharacterManage({
                action: 'get', characterId: legacy.id,
            }, ctx)).content[0].text);
            expect(legacyGet.ownerDiscordId).toBe('987654321098765432');
            expect(legacyGet.ownerDiscordName).toBe('@rana');
        });

        // BM-A1: token visual identity persists on the character row and
        // survives get/update (Lyrian + legacy create paths).
        it('persists token visual identity on create, get and update', async () => {
            // Lyrian creation path.
            const lyrian = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Token Lyric',
                primaryRace: 'chimera',
                mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
                subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'KI',
            }, ctx)).content[0].text);
            expect(lyrian.success).toBe(true);
            expect(lyrian.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(lyrian.tokenColor).toBe('#3b82f6');
            expect(lyrian.tokenLabel).toBe('KI');

            const lyrianGet = extractJson((await handleCharacterManage({
                action: 'get', characterId: lyrian.id,
            }, ctx)).content[0].text);
            expect(lyrianGet.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(lyrianGet.tokenColor).toBe('#3b82f6');
            expect(lyrianGet.tokenLabel).toBe('KI');

            // Legacy 5e creation path + update override.
            const legacy = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Token Legacy',
                tokenLabel: 'HF',
            }, ctx)).content[0].text);
            expect(legacy.success).toBe(true);

            const legacyUpdated = extractJson((await handleCharacterManage({
                action: 'update',
                characterId: legacy.id,
                tokenImageUrl: 'https://cdn.lyrian/tokens/hf.png',
                tokenColor: '#ef4444',
                tokenLabel: 'HF2',
            }, ctx)).content[0].text);
            expect(legacyUpdated.tokenImageUrl).toBe('https://cdn.lyrian/tokens/hf.png');
            expect(legacyUpdated.tokenColor).toBe('#ef4444');
            expect(legacyUpdated.tokenLabel).toBe('HF2');

            const legacyGet = extractJson((await handleCharacterManage({
                action: 'get', characterId: legacy.id,
            }, ctx)).content[0].text);
            expect(legacyGet.tokenImageUrl).toBe('https://cdn.lyrian/tokens/hf.png');
            expect(legacyGet.tokenColor).toBe('#ef4444');
            expect(legacyGet.tokenLabel).toBe('HF2');
        });

        it('rejects Wizard preparation outside the persisted spellbook', async () => {
            const createdResult = await handleCharacterManage({
                action: 'create',
                name: 'Wizard Invariant Test',
                class: 'Wizard',
                knownSpells: ['Magic Missile'],
                preparedSpells: ['Magic Missile'],
            }, ctx);
            const created = extractJson(createdResult.content[0].text);

            const rejectedResult = await handleCharacterManage({
                action: 'update',
                characterId: created.id,
                preparedSpells: ['Shield'],
            }, ctx);
            const rejected = extractJson(rejectedResult.content[0].text);

            expect(rejected.error).toBe(true);
            expect(rejected.message).toContain('spellbook');

            const fetchedResult = await handleCharacterManage({
                action: 'get',
                characterId: created.id,
            }, ctx);
            const fetched = extractJson(fetchedResult.content[0].text);
            expect(fetched.preparedSpells).toEqual(['Magic Missile']);
        });

        it('round-trips all character proficiency fields through get and update', async () => {
            const createdResult = await handleCharacterManage({
                action: 'create',
                name: 'Proficiency Test',
                class: 'Barbarian',
                saveProficiencies: ['str', 'con'],
                skillProficiencies: ['athletics'],
                expertise: [],
                languages: ['Common', 'Draconic'],
                armorProficiencies: ['light', 'medium', 'shields'],
                weaponProficiencies: ['simple', 'martial'],
                toolProficiencies: [],
                provisionEquipment: false,
            }, ctx);
            const created = extractJson(createdResult.content[0].text);

            expect(created.saveProficiencies).toEqual(['str', 'con']);
            expect(created.skillProficiencies).toEqual(['athletics']);
            expect(created.armorProficiencies).toEqual(['light', 'medium', 'shields']);

            const updatedResult = await handleCharacterManage({
                action: 'update',
                characterId: created.id,
                skillProficiencies: ['perception'],
                expertise: ['perception'],
                languages: ['Common'],
            }, ctx);
            const updated = extractJson(updatedResult.content[0].text);

            expect(updated.skillProficiencies).toEqual(['perception']);
            expect(updated.expertise).toEqual(['perception']);
            expect(updated.languages).toEqual(['Common']);

            const fetchedResult = await handleCharacterManage({
                action: 'get',
                characterId: created.id,
            }, ctx);
            const fetched = extractJson(fetchedResult.content[0].text);
            expect(fetched.skillProficiencies).toEqual(['perception']);
            expect(fetched.expertise).toEqual(['perception']);
            expect(fetched.languages).toEqual(['Common']);
        });

        it('should skip provisioning when provisionEquipment is false', async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Simple NPC',
                provisionEquipment: false
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed._provisioning).toBeUndefined();
        });

        it('should accept alias "new"', async () => {
            const result = await handleCharacterManage({
                action: 'new',
                name: 'Alias Test'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });

        it('should accept alias "spawn"', async () => {
            const result = await handleCharacterManage({
                action: 'spawn',
                name: 'Spawn Test'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
        });
    });

    describe('action: get', () => {
        let characterId: string;

        beforeEach(async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Get Test Hero',
                class: 'Rogue',
                level: 3
            }, ctx);
            characterId = extractJson(result.content[0].text).id;
        });

        it('should get character by ID', async () => {
            const result = await handleCharacterManage({
                action: 'get',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.name).toBe('Get Test Hero');
            expect(parsed.characterClass).toBe('Rogue');
            expect(parsed.level).toBe(3);
        });

        it('should return error for non-existent character', async () => {
            const result = await handleCharacterManage({
                action: 'get',
                characterId: randomUUID()
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not found');
        });

        it('should accept alias "fetch"', async () => {
            const result = await handleCharacterManage({
                action: 'fetch',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.name).toBe('Get Test Hero');
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: update', () => {
        let characterId: string;

        beforeEach(async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Update Test',
                hp: 20,
                maxHp: 20,
                level: 1
            }, ctx);
            characterId = extractJson(result.content[0].text).id;
        });

        it('should update character properties', async () => {
            const result = await handleCharacterManage({
                action: 'update',
                characterId,
                name: 'Updated Name',
                hp: 15,
                level: 2
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.name).toBe('Updated Name');
            expect(parsed.hp).toBe(15);
            expect(parsed.level).toBe(2);
        });

        // PT2-FIX-A — V2-04: the playtest reported that a partial
        // `update {clim}` re-parsed the character through Zod defaults
        // (interludePoints: 0, errandPoints: 0) and clobbered the row.
        it('V2-04: update {clim} preserves interlude/errand points (response + DB)', async () => {
            const charRepo = new CharacterRepository(getDb());
            const id = randomUUID();
            charRepo.create({
                id,
                name: 'IP Hero',
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                hp: 30, maxHp: 30,
                interludePoints: 2,
                errandPoints: 2,
                clim: 3000,
                currency: { clim: 3000 },
                createdAt: '2025-01-01T00:00:00.000Z',
                updatedAt: '2025-01-01T00:00:00.000Z',
            });

            const result = await handleCharacterManage({
                action: 'update',
                characterId: id,
                clim: 1500
            }, ctx);
            const parsed = extractJson(result.content[0].text);

            expect(parsed.success).toBe(true);
            expect(parsed.interludePoints).toBe(2);
            expect(parsed.errandPoints).toBe(2);
            expect(parsed.clim).toBe(1500);
            // The currency.clim mirror stays in sync (P3.6).
            expect(parsed.currency).toEqual({ clim: 1500 });

            const row = getDb()
                .prepare('SELECT interlude_points, errand_points, clim, currency FROM characters WHERE id = ?')
                .get(id) as { interlude_points: number; errand_points: number; clim: number; currency: string };
            expect(row.interlude_points).toBe(2);
            expect(row.errand_points).toBe(2);
            expect(row.clim).toBe(1500);
            expect(JSON.parse(row.currency)).toEqual({ clim: 1500 });
        });

        it('sets and replaces Discord owner tracking (response + DB)', async () => {
            const set = extractJson((await handleCharacterManage({
                action: 'update',
                characterId,
                ownerDiscordId: '111122223333444455',
                ownerDiscordName: 'Canin',
            }, ctx)).content[0].text);
            expect(set.success).toBe(true);
            expect(set.ownerDiscordId).toBe('111122223333444455');
            expect(set.ownerDiscordName).toBe('Canin');

            // A later partial update replaces the name and keeps the id.
            extractJson((await handleCharacterManage({
                action: 'update',
                characterId,
                ownerDiscordName: '@rana',
            }, ctx)).content[0].text);
            const row = db.prepare(
                'SELECT owner_discord_id, owner_discord_name FROM characters WHERE id = ?',
            ).get(characterId) as { owner_discord_id: string; owner_discord_name: string };
            expect(row).toEqual({
                owner_discord_id: '111122223333444455',
                owner_discord_name: '@rana',
            });
        });

        it('should add conditions', async () => {
            const result = await handleCharacterManage({
                action: 'update',
                characterId,
                addConditions: [{ name: 'Poisoned', duration: 3 }]
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.conditions).toBeDefined();
            expect(parsed.conditions.some((c: any) => c.name === 'Poisoned')).toBe(true);
        });

        it('should remove conditions', async () => {
            // First add a condition
            await handleCharacterManage({
                action: 'update',
                characterId,
                addConditions: [{ name: 'Blinded' }]
            }, ctx);

            // Then remove it
            const result = await handleCharacterManage({
                action: 'update',
                characterId,
                removeConditions: ['Blinded']
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.conditions.some((c: any) => c.name === 'Blinded')).toBe(false);
        });

        it('should accept alias "modify"', async () => {
            const result = await handleCharacterManage({
                action: 'modify',
                characterId,
                ac: 15
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.ac).toBe(15);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: list', () => {
        beforeEach(async () => {
            await handleCharacterManage({ action: 'create', name: 'PC 1', characterType: 'pc' }, ctx);
            await handleCharacterManage({ action: 'create', name: 'PC 2', characterType: 'pc' }, ctx);
            await handleCharacterManage({ action: 'create', name: 'Enemy 1', characterType: 'enemy' }, ctx);
        });

        it('should list all characters', async () => {
            const result = await handleCharacterManage({
                action: 'list'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.count).toBe(3);
            expect(parsed.characters).toHaveLength(3);
        });

        it('should filter by character type', async () => {
            const result = await handleCharacterManage({
                action: 'list',
                characterType: 'pc'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.count).toBe(2);
            expect(parsed.filter).toBe('pc');
        });

        it('should accept alias "all"', async () => {
            const result = await handleCharacterManage({
                action: 'all'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.count).toBe(3);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: delete', () => {
        let characterId: string;

        beforeEach(async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Delete Me'
            }, ctx);
            characterId = extractJson(result.content[0].text).id;
        });

        it('should delete a character', async () => {
            const result = await handleCharacterManage({
                action: 'delete',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);

            // Verify deleted
            const getResult = await handleCharacterManage({
                action: 'get',
                characterId
            }, ctx);
            const getParsed = extractJson(getResult.content[0].text) as any;
            expect(getParsed.error).toBe(true);
        });

        it('should accept alias "remove"', async () => {
            const result = await handleCharacterManage({
                action: 'remove',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: add_xp', () => {
        let characterId: string;

        beforeEach(async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'XP Test',
                level: 1
            }, ctx);
            characterId = extractJson(result.content[0].text).id;
        });

        it('should add XP to character', async () => {
            const result = await handleCharacterManage({
                action: 'add_xp',
                characterId,
                amount: 100
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.oldXp).toBe(0);
            expect(parsed.newXp).toBe(100);
            expect(parsed.canLevelUp).toBe(false);
        });

        it('should signal level up when threshold reached', async () => {
            const result = await handleCharacterManage({
                action: 'add_xp',
                characterId,
                amount: 300 // Level 2 threshold
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.newXp).toBe(300);
            expect(parsed.canLevelUp).toBe(true);
            expect(parsed.message).toContain('LEVEL UP');
        });

        it('should accept alias "xp"', async () => {
            const result = await handleCharacterManage({
                action: 'xp',
                characterId,
                amount: 50
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.newXp).toBe(50);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: get_progression', () => {
        it('should return XP requirements for a level', async () => {
            const result = await handleCharacterManage({
                action: 'get_progression',
                level: 5
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.level).toBe(5);
            expect(parsed.xpRequiredForLevel).toBe(6500);
            expect(parsed.xpForNextLevel).toBe(14000);
            expect(parsed.xpToNext).toBe(7500);
        });

        it('should handle max level', async () => {
            const result = await handleCharacterManage({
                action: 'get_progression',
                level: 20
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.level).toBe(20);
            expect(parsed.maxLevel).toBe(true);
        });

        it('should accept alias "progression"', async () => {
            const result = await handleCharacterManage({
                action: 'progression',
                level: 3
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.level).toBe(3);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('action: level_up', () => {
        let characterId: string;

        beforeEach(async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Level Up Test',
                level: 1,
                hp: 10,
                maxHp: 10
            }, ctx);
            characterId = extractJson(result.content[0].text).id;
        });

        it('should level up a character', async () => {
            const result = await handleCharacterManage({
                action: 'level_up',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.oldLevel).toBe(1);
            expect(parsed.newLevel).toBe(2);
            expect(parsed.message).toContain('Leveled up');
            expect(parsed.hpIncrease).toBeGreaterThan(0);
            expect(parsed.hpProvenance.mode).toBe('average');

            const stored = characterRepo.findById(characterId)!;
            expect(stored.maxHp).toBe(parsed.newMaxHp);
            expect(stored.hp).toBeGreaterThan(10);
        });

        it('should increase HP when specified', async () => {
            const result = await handleCharacterManage({
                action: 'level_up',
                characterId,
                hpIncrease: 8
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.hpIncrease).toBe(8);
            expect(parsed.newMaxHp).toBe(18);
        });

        it('should level up to specific target level', async () => {
            const result = await handleCharacterManage({
                action: 'level_up',
                characterId,
                targetLevel: 5
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.newLevel).toBe(5);
            expect(parsed.hpIncrease).toBe(20);
            expect(parsed.hpProvenance.levelsGained).toBe(4);
        });

        it('derives average d8 HP for a multi-level advancement (P12.4: SRD class data removed)', async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Mara',
                class: 'Paladin',
                race: 'Human',
                stats: { str: 16, dex: 10, con: 14, int: 8, wis: 10, cha: 14 },
                level: 1,
                hp: 12,
                maxHp: 12
            }, ctx);
            const paladinId = extractJson(result.content[0].text).id;

            const levelUp = await handleCharacterManage({
                action: 'level_up',
                characterId: paladinId,
                targetLevel: 7
            }, ctx);
            const parsed = extractJson(levelUp.content[0].text);

            // d8, CON +2: 7 average HP per level for six levels.
            expect(parsed.hpIncrease).toBe(42);
            expect(parsed.newMaxHp).toBe(54);
            expect(parsed.hpProvenance).toMatchObject({
                mode: 'average',
                levelsGained: 6,
                hitDie: 8,
                constitutionModifier: 2,
                hpPerLevel: 7
            });
        });

        it('should reject lower target level', async () => {
            // First level up to 3
            await handleCharacterManage({
                action: 'level_up',
                characterId,
                targetLevel: 3
            }, ctx);

            // Try to set to 2 (should fail)
            const result = await handleCharacterManage({
                action: 'level_up',
                characterId,
                targetLevel: 2
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('must be greater');
        });

        it('should accept alias "levelup"', async () => {
            const result = await handleCharacterManage({
                action: 'levelup',
                characterId
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.newLevel).toBe(2);
            expect(parsed._fuzzyMatch).toBeDefined();
        });
    });

    describe('fuzzy matching', () => {
        it('should match typo "creat" to "create"', async () => {
            const result = await handleCharacterManage({
                action: 'creat',
                name: 'Fuzzy Test'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            console.log('FUZZY TEST RESULT:', JSON.stringify(parsed, null, 2));
            expect(parsed.success).toBe(true);
            expect(parsed._fuzzyMatch).toBeDefined();
        });

        it('should match typo "updat" to "update"', async () => {
            const createResult = await handleCharacterManage({
                action: 'create',
                name: 'Typo Update Test'
            }, ctx);
            const characterId = (extractJson(createResult.content[0].text) as any).id;

            const result = await handleCharacterManage({
                action: 'updat',
                characterId,
                hp: 5
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
        });
    });

    describe('error handling', () => {
        it('should return guiding error for invalid action', async () => {
            const result = await handleCharacterManage({
                action: 'xyz'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe('invalid_action');
            expect(parsed.suggestions).toBeDefined();
            expect(parsed.message).toContain('Did you mean');
        });

        it('should return error for missing action', async () => {
            const result = await handleCharacterManage({
                name: 'No Action'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('action');
        });

        it('should return validation error for missing name on create', async () => {
            const result = await handleCharacterManage({
                action: 'create'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe('validation_error');
            expect(parsed.issues).toBeDefined();
        });

        it('should return validation error for missing characterId on get', async () => {
            const result = await handleCharacterManage({
                action: 'get'
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe('validation_error');
        });

        it('should return error for non-existent character on add_xp', async () => {
            const result = await handleCharacterManage({
                action: 'add_xp',
                characterId: randomUUID(),
                amount: 100
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('not found');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // Discord sheet (Chunk A2) — read-only character_manage:discord_sheet
    // ═══════════════════════════════════════════════════════════════════════
    describe('action: discord_sheet', () => {
        /** A persisted Lyrian character with trained skills, background and alignment. */
        async function seedSheetCharacter(name = 'Sheet Tester') {
            const result = await handleCharacterManage({
                action: 'create',
                name,
                primaryRace: 'chimera',
                mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
                subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
                skills: { athletics: 2, perception: 3 },
                background: 'Soldier of Fort Caen',
                alignment: 'neutral',
            }, ctx);
            const data = extractJson(result.content[0].text);
            expect(data.success).toBe(true);
            return data;
        }

        it('builds the default overview payload with summary + structured discordSheet', async () => {
            const char = await seedSheetCharacter('Sheet Tester');
            const result = await handleCharacterManage({
                action: 'discord_sheet',
                characterId: char.id,
            }, ctx);

            expect(result.isError).toBeUndefined();
            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.characterId).toBe(char.id);
            expect(parsed.name).toBe('Sheet Tester');
            expect(parsed.view).toBe('overview');
            expect(parsed.showAllSkills).toBe(false);
            expect(parsed.inActiveEncounter).toBe(false);

            const sheet = parsed.discordSheet;
            expect(sheet.embeds).toHaveLength(1);
            expect(sheet.embeds[0].title).toBe('Sheet Tester — Overview');
            expect(sheet.embeds[0].description).toContain('Sheet Tester');
            // Race renders as the display name (Chimera), not the stored slug
            expect(sheet.embeds[0].description).toContain('· Chimera');
            expect(sheet.components).toHaveLength(2);
            expect(sheet.components[0].components[0].custom_id)
                .toBe(`lyrian_sheet:${char.id}:overview:0`);
            expect(sheet.data.characterId).toBe(char.id);
            expect(sheet.data.view).toBe('overview');
            expect(sheet.data.showAll).toBe(false);
            expect(sheet.data.identity.name).toBe('Sheet Tester');

            // LLM-safe summary mirrors the pinned header + digest
            expect(parsed.summary).toContain('Sheet Tester');
            expect(parsed.summary).toContain('overview tab');
            expect(parsed.summary).toContain('Spirit Core');
            expect(parsed.summary).toContain('Gear: 0 item(s)');

            // The rich-formatter branch renders the digest for the LLM
            // (RichFormatter.header upper-cases the title)
            expect(result.content[0].text).toContain('DISCORD SHEET: SHEET TESTER');
        });

        it('builds every view without throwing', async () => {
            const char = await seedSheetCharacter('View Tester');
            for (const view of DISCORD_SHEET_VIEWS) {
                const result = await handleCharacterManage({
                    action: 'discord_sheet',
                    characterId: char.id,
                    view,
                }, ctx);

                const parsed = extractJson(result.content[0].text);
                expect(parsed.view).toBe(view);
                expect(parsed.discordSheet.data.view).toBe(view);
                expect(parsed.discordSheet.embeds[0].title)
                    .toContain(DISCORD_SHEET_VIEW_META[view].label);
                expect(parsed.discordSheet.components[0].components[0].custom_id)
                    .toBe(`lyrian_sheet:${char.id}:${view}:0`);
            }
        });

        it('showAllSkills: true reveals untrained skills on the skills tab', async () => {
            const char = await seedSheetCharacter('Skill Tester');

            const trained = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'skills',
            }, ctx)).content[0].text);
            expect(trained.showAllSkills).toBe(false);
            const hidden = trained.discordSheet.data.skills.filter((s: any) => s.hidden);
            expect(hidden.length).toBeGreaterThan(0);
            const trainedFields = trained.discordSheet.embeds[0].fields
                .map((f: any) => f.value).join('\n');
            expect(trainedFields).toContain('Athletics');
            expect(trainedFields).toContain('hidden)');

            const all = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'skills', showAllSkills: true,
            }, ctx)).content[0].text);
            expect(all.showAllSkills).toBe(true);
            expect(all.discordSheet.data.showAll).toBe(true);
            expect(all.discordSheet.data.skills.every((s: any) => !s.hidden)).toBe(true);
            const allFields = all.discordSheet.embeds[0].fields
                .map((f: any) => f.value).join('\n');
            expect(allFields).not.toContain('hidden)');
            expect(allFields).toContain('Athletics');
        });

        it('resolves a character by name (case-insensitive) and via the "discord" alias', async () => {
            const char = await seedSheetCharacter('Name Lookup Hero');
            const result = await handleCharacterManage({
                action: 'discord',
                name: 'nAmE lOoKuP hErO',
            }, ctx);

            const parsed = extractJson(result.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.characterId).toBe(char.id);
        });

        it('errors on a missing character (bad id, bad name, no lookup key)', async () => {
            await seedSheetCharacter('Missing Test');

            const byBadId = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: randomUUID(),
            }, ctx)).content[0].text);
            expect(byBadId.error).toBe(true);
            expect(byBadId.message).toContain('not found');

            const byBadName = extractJson((await handleCharacterManage({
                action: 'discord_sheet', name: 'No Such Person',
            }, ctx)).content[0].text);
            expect(byBadName.error).toBe(true);
            expect(byBadName.message).toContain('not found');

            const noLookup = extractJson((await handleCharacterManage({
                action: 'discord_sheet',
            }, ctx)).content[0].text);
            expect(noLookup.error).toBe(true);
            expect(noLookup.message).toContain('requires characterId or name');
        });

        it('errors ambiguously when several characters match a name', async () => {
            await seedSheetCharacter('Twin Hero');
            await seedSheetCharacter('Twin Hero Too');
            // 'Twin' matches neither name exactly — the substring fallback
            // hits both rows, so the lookup gates on uniqueness.
            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', name: 'Twin',
            }, ctx)).content[0].text);
            expect(parsed.error).toBe(true);
            expect(parsed.message).toContain('Ambiguous');
        });

        it('auto-defaults to combat when the character is in an active encounter', async () => {
            const char = await seedSheetCharacter('Combat Default');
            const now = new Date().toISOString();
            db.prepare(`
                INSERT INTO encounters (id, region_id, tokens, round, active_token_id, status, created_at, updated_at)
                VALUES (?, NULL, ?, 1, NULL, 'active', ?, ?)
            `).run(randomUUID(), JSON.stringify([{ id: char.id, name: char.name }]), now, now);

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id,
            }, ctx)).content[0].text);
            expect(parsed.inActiveEncounter).toBe(true);
            expect(parsed.view).toBe('combat');

            // An explicit view wins over the auto-default
            const explicit = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'bio',
            }, ctx)).content[0].text);
            expect(explicit.view).toBe('bio');
            expect(explicit.inActiveEncounter).toBe(true);
        });

        it('renders class tracks with sheet-style Class Levels', async () => {
            const char = await seedSheetCharacter('Class Track Hero');
            new ClassProgressionRepo(db).unlockClass({
                characterId: char.id, classId: 'acolyte', tier: 1,
            });

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'classes',
            }, ctx)).content[0].text);
            const rows = parsed.discordSheet.data.classes;
            expect(rows).toHaveLength(1);
            expect(rows[0].classId).toBe('acolyte');
            expect(rows[0].className).toBe('Acolyte');
            expect(rows[0].internalLevel).toBe(0);
            expect(rows[0].displayLevel).toBe(1);
            expect(rows[0].displayMaxLevel).toBe(8);
            expect(rows[0].mastered).toBe(false);
            const fieldValue = parsed.discordSheet.embeds[0].fields[0].value;
            expect(fieldValue).toContain('T1');
            expect(fieldValue).toContain('L1/8');
            expect(parsed.summary).toContain('Class Level 1/8');
        });

        it('resolves unlocked class abilities onto the abilities + crafting tabs', async () => {
            const char = await seedSheetCharacter('Ability Hero');
            const classRepo = new ClassProgressionRepo(db);
            classRepo.unlockClass({ characterId: char.id, classId: 'alchemist', tier: 1 });
            for (let step = 1; step <= 5; step += 1) {
                classRepo.advanceClassStep(char.id, 'alchemist', step, 100);
            }

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'abilities',
            }, ctx)).content[0].text);
            const rows = parsed.discordSheet.data.abilities;
            // Key ability learned on unlock + the True Ability it grants.
            expect(rows.some((a: any) => a.name === 'The Alchemist')).toBe(true);
            expect(rows.some((a: any) => a.name === 'Alchemist Core Crafting')).toBe(true);
            // Ladder steps 1/3/5 purchased; step 7 (ultimate) not yet.
            expect(rows.some((a: any) => a.name === 'Throw Potion')).toBe(true);
            expect(rows.some((a: any) => a.name === 'Doctor Jekyll')).toBe(true);
            expect(rows.some((a: any) => a.name === 'Light Work')).toBe(true);
            expect(rows.some((a: any) => a.name === 'Quickdraw Alchemy')).toBe(false);
            // Every row carries its teaching class.
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.every((a: any) => a.source === 'Alchemist')).toBe(true);
            // The LLM digest mirrors the render.
            expect(parsed.summary).toContain('Abilities:');

            const fields = parsed.discordSheet.embeds[0].fields
                .map((f: any) => `${f.name}\n${f.value}`).join('\n');
            // Non-session abilities render on the abilities tab with costs.
            expect(fields).toContain('Throw Potion');
            expect(fields).toContain('1 AP');
            expect(fields).toContain('Doctor Jekyll');

            // The crafting/gathering subset routes to the crafting tab.
            const crafting = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'crafting',
            }, ctx)).content[0].text);
            const craftingFields = crafting.discordSheet.embeds[0].fields
                .map((f: any) => `${f.name}\n${f.value}`).join('\n');
            expect(craftingFields).toContain('The Alchemist');
            expect(craftingFields).toContain('Alchemist Core Crafting');
            expect(craftingFields).toContain('Light Work');
            expect(craftingFields).toContain('Costs 1 Crafting Dice.');
        });

        it('lists breakthrough-linked abilities under Breakthrough', async () => {
            const char = await seedSheetCharacter('Sky Hero');
            new ClassProgressionRepo(db).recordBreakthrough({
                characterId: char.id, breakthroughId: 'racial-flight',
            });

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'abilities',
            }, ctx)).content[0].text);
            expect(parsed.discordSheet.data.abilities).toContainEqual(
                expect.objectContaining({
                    name: 'Flight', source: 'Breakthrough', kind: 'breakthrough',
                }),
            );
            const fields = parsed.discordSheet.embeds[0].fields
                .map((f: any) => f.value).join('\n');
            expect(fields).toContain('Flight');
        });

        it('lists persisted knownSpells under Spellbook', async () => {
            const legacy = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Spellbook Hero',
                race: 'Human',
                class: 'Wizard',
                level: 3,
                knownSpells: ['Magic Missile'],
            }, ctx)).content[0].text);

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: legacy.id, view: 'abilities',
            }, ctx)).content[0].text);
            expect(parsed.discordSheet.data.abilities).toContainEqual(
                expect.objectContaining({
                    name: 'Magic Missile', source: 'Spellbook', kind: 'spellbook',
                }),
            );
            const fields = parsed.discordSheet.embeds[0].fields
                .map((f: any) => f.value).join('\n');
            expect(fields).toContain('Magic Missile');
        });

        it('says so when nothing is unlocked yet', async () => {
            const char = await seedSheetCharacter('Fresh Hero');

            const abilities = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'abilities',
            }, ctx)).content[0].text);
            expect(abilities.discordSheet.embeds[0].fields[0].value)
                .toContain('No abilities unlocked yet.');

            const crafting = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'crafting',
            }, ctx)).content[0].text);
            expect(crafting.discordSheet.embeds[0].fields[0].value)
                .toContain('No crafting or gathering abilities yet.');
        });

        it('lists carried gear on the gear tab', async () => {
            const char = await seedSheetCharacter('Gear Hero');
            const now = new Date().toISOString();
            new ItemRepository(db).create({
                id: 'item-sheet-test-sword',
                name: 'Iron Shortsword',
                type: 'weapon',
                weight: 2,
                value: 10,
                createdAt: now,
                updatedAt: now,
            });
            new InventoryRepository(db).addItem(char.id, 'item-sheet-test-sword', 1);

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'gear',
            }, ctx)).content[0].text);
            expect(parsed.discordSheet.data.gearCount).toBe(1);
            const fields = parsed.discordSheet.embeds[0].fields;
            const loadout = fields.find((f: any) => f.name.startsWith('⚔️ Combat Loadout'));
            expect(loadout.value).toContain('Iron Shortsword B1');
            expect(loadout.value).toContain('Combat Burden: 1');
            const totals = fields.find((f: any) => f.name === '📊 Totals');
            expect(totals.value).toContain('Combat Burden: 1 / 10');
            expect(totals.value).toContain('Inventory Clim Value: 10');
            expect(parsed.summary).toContain('Gear: 1 item(s)');
        });

        it('groups gear by storage zone and applies the stored-kit rule', async () => {
            const char = await seedSheetCharacter('Zone Hero');
            const now = new Date().toISOString();
            const itemRepo = new ItemRepository(db);
            const inv = new InventoryRepository(db);
            // Combat: plain weapon (canonical burden 1, value 10).
            itemRepo.create({
                id: 'item-zone-sword', name: 'Iron Shortsword', type: 'weapon',
                weight: 2, value: 10, createdAt: now, updatedAt: now,
            });
            inv.addItem(char.id, 'item-zone-sword', 1);
            // Backpack: explicit-burden tools, value 25 each.
            itemRepo.create({
                id: 'item-zone-tools', name: "Thieves' Tools", type: 'misc',
                weight: 1, value: 25,
                properties: { subType: 'Tool', burden: 1 },
                createdAt: now, updatedAt: now,
            });
            inv.addItem(char.id, 'item-zone-tools', 2);
            inv.setStorageZone(char.id, 'item-zone-tools', 'pack');
            // Stored kit: 0 Burden while stored (RB L1386-88).
            itemRepo.create({
                id: 'item-zone-kit', name: 'Adventurer Kit', type: 'misc',
                weight: 3, value: 100,
                properties: { subType: 'Kit', burden: 1 },
                createdAt: now, updatedAt: now,
            });
            inv.addItem(char.id, 'item-zone-kit', 1);
            inv.setStorageZone(char.id, 'item-zone-kit', 'pack');
            // Airship: left-back storage → Stored / Elsewhere.
            itemRepo.create({
                id: 'item-zone-cache', name: 'Trail Rations', type: 'consumable',
                weight: 2, value: 30,
                properties: { subType: 'Food', burden: 2 },
                createdAt: now, updatedAt: now,
            });
            inv.addItem(char.id, 'item-zone-cache', 1);
            inv.setStorageZone(char.id, 'item-zone-cache', 'airship');

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'gear',
            }, ctx)).content[0].text);
            const fields = parsed.discordSheet.embeds[0].fields;
            const byPrefix = (prefix: string) =>
                fields.find((f: any) => f.name.startsWith(prefix)).value;

            expect(byPrefix('⚔️ Combat Loadout')).toContain('Iron Shortsword B1');
            expect(byPrefix('⚔️ Combat Loadout')).toContain('Combat Burden: 1');
            // Backpack: tools x2 (B1 each) + the stored kit at 0 Burden.
            const backpack = byPrefix('🎒 Backpack');
            expect(backpack).toContain("Thieves' Tools x2 B1");
            expect(backpack).toContain('Adventurer Kit');
            expect(backpack).toContain('Burden: 2');
            // Airship items leave the person → Stored / Elsewhere.
            expect(byPrefix('📦 Stored / Elsewhere')).toContain('Trail Rations B2');
            expect(byPrefix('📦 Stored / Elsewhere')).toContain('Burden: 2');
            // Totals: 1 combat + 2 pack + 0 kit + 2 airship; Clim 10+50+100+30.
            expect(byPrefix('📊 Totals')).toContain('Combat Burden: 1 / 10');
            expect(byPrefix('📊 Totals')).toContain('Total Burden: 5');
            expect(byPrefix('📊 Totals')).toContain('Inventory Clim Value: 190');
            expect(parsed.discordSheet.data.gearTotals).toMatchObject({
                combatBurden: 1, totalBurden: 5, climValue: 190, burdenLimit: 10,
            });
            expect(parsed.summary).toContain('Combat Burden 1/10');
        });

        it('renders active injuries on the injuries tab', async () => {
            const char = await seedSheetCharacter('Injury Hero');
            await handleCharacterManage({
                action: 'update',
                characterId: char.id,
                injuries: [{ id: randomUUID(), type: 'muscle', name: 'Pulled Muscle', effect: '-2 RP' }],
            }, ctx);

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: char.id, view: 'injuries',
            }, ctx)).content[0].text);
            expect(parsed.discordSheet.data.injuries.count).toBe(1);
            expect(parsed.discordSheet.embeds[0].fields[0].value).toContain('Pulled Muscle');
            expect(parsed.summary).toContain('Injuries: Pulled Muscle');
        });

        it('falls back to em-dash placeholders for a legacy 5e character', async () => {
            const legacy = extractJson((await handleCharacterManage({
                action: 'create',
                name: 'Legacy Hero',
                race: 'Human',
                class: 'Fighter',
                level: 3,
            }, ctx)).content[0].text);

            const parsed = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: legacy.id,
            }, ctx)).content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.discordSheet.embeds[0].description).toContain('HP');
            // No AP/RP/Speed on a legacy row — the builder renders em-dashes
            expect(parsed.discordSheet.embeds[0].description).toContain('—');
        });

        it('tags the sheet footer with the owning player when set, omits when unset', async () => {
            const owned = await seedSheetCharacter('Owner Sheet');
            extractJson((await handleCharacterManage({
                action: 'update',
                characterId: owned.id,
                ownerDiscordId: '149123456789012345',
                ownerDiscordName: 'Canin',
            }, ctx)).content[0].text);

            const sheet = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: owned.id,
            }, ctx)).content[0].text);
            expect(sheet.discordSheet.embeds[0].footer.text)
                .toBe('Lyrian Chronicles v0.13.3 · character sheet · Player: @Canin');

            const unowned = await seedSheetCharacter('No Owner Sheet');
            const plain = extractJson((await handleCharacterManage({
                action: 'discord_sheet', characterId: unowned.id,
            }, ctx)).content[0].text);
            expect(plain.discordSheet.embeds[0].footer.text)
                .toBe('Lyrian Chronicles v0.13.3 · character sheet');
        });
    });
});
