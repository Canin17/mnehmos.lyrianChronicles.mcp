import { handleCharacterManage, CharacterManageTool } from '../../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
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
});
