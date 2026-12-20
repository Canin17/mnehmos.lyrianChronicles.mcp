/**
 * Tests for the consolidated crafting_manage tool (P10.2b) — wiring the pure
 * Lyrian crafting engine (src/engine/lyrian/crafting.ts) through
 * CraftingRepository + the consolidated action router.
 *
 * Covers: the material market (Clim purchases at the canon 2 units/Clim and
 * 4 units/Clim junk rates), the full John Carpenter Recurve Bow session
 * end-to-end (rulebook-0.13.3.md L1088-1089), the alchemy 3x batch (L1054),
 * material-loss failure (L1084) and unit-of-work rollback.
 */
import {
    handleCraftingManage,
    CraftingManageTool,
    CraftingManageSchema,
    CraftingManageActionSchemas,
    CraftingManageDescription,
} from '../../src/server/consolidated/crafting-manage.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { CraftingRepository, migrateCraftingTables } from '../../src/storage/repos/crafting.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { createCraftingSession } from '../../src/engine/lyrian/crafting.js';
import { findLyrianItem } from '../../src/content/lyrian-catalog.js';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';

// Force test mode
process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'test-session' };

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    // Match HTML comment format: <!-- CRAFTING_MANAGE_JSON ... CRAFTING_MANAGE_JSON -->
    const jsonMatch = text.match(/<!-- CRAFTING_MANAGE_JSON\n([\s\S]*?)\nCRAFTING_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function createCharacter(name: string, clim: number): string {
    const charRepo = new CharacterRepository(getDb());
    const id = randomUUID();
    const now = new Date().toISOString();
    charRepo.create({
        id,
        name,
        class: 'fighter',
        level: 1,
        race: 'human',
        hp: 10,
        maxHp: 10,
        ac: 10,
        stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
        currency: { clim },
        speed: 30,
        createdAt: now,
        updatedAt: now,
    });
    return id;
}

function poolUnits(characterId: string, materialType: string, tier = 't1'): number {
    return new CraftingRepository(getDb()).getMaterialPool(characterId, materialType, tier)[0]?.units ?? 0;
}

function climOf(characterId: string): number {
    return new CharacterRepository(getDb()).findById(characterId)?.currency?.clim ?? 0;
}

/** The rulebook worked example's fresh session (Bow, 30 HP, +5 carpentry). */
const bowState = () => createCraftingSession({
    itemName: 'Bow (Two-Handed)',
    craftingHp: 30,
    craftingSkill: 5,
    materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
});

describe('crafting_manage consolidated tool', () => {
    beforeEach(() => {
        const db = getDb(':memory:');
        // The repo constructor migrates too; P10.5 folds this into runMigrations.
        migrateCraftingTables(db);
        db.exec('DELETE FROM character_materials');
        db.exec('DELETE FROM crafting_sessions');
        db.exec('DELETE FROM characters');
        db.exec('DELETE FROM items');
    });

    describe('tool definition', () => {
        it('has the crafting_manage name, description and schemas', () => {
            expect(CraftingManageTool.name).toBe('crafting_manage');
            const actions = [
                'materials_get', 'materials_add', 'materials_buy',
                'start_session', 'action', 'finalize', 'get_session', 'list_sessions',
            ];
            for (const action of actions) {
                expect(CraftingManageDescription).toContain(action);
                expect(CraftingManageTool.description).toContain(action);
                expect(CraftingManageActionSchemas[action].schema).toBeDefined();
            }
            expect(CraftingManageTool.inputSchema.shape.action).toBeDefined();
            expect(
                CraftingManageSchema.parse({ action: 'materials_get', characterId: 'x' }).action
            ).toBe('materials_get');
        });
    });

    describe('crafting.repo (standalone)', () => {
        it('migrateCraftingTables is idempotent and creates the canon columns', () => {
            const fresh = new Database(':memory:');
            migrateCraftingTables(fresh);
            expect(() => migrateCraftingTables(fresh)).not.toThrow();
            const columns = (table: string) =>
                (fresh.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
            expect(columns('character_materials')).toEqual([
                'character_id', 'material_type', 'tier', 'units', 'updated_at',
            ]);
            expect(columns('crafting_sessions')).toEqual([
                'id', 'character_id', 'status', 'state_json', 'created_at', 'updated_at',
            ]);
            fresh.close();
        });

        it('CraftingRepository migrates on construction and round-trips pools + sessions', () => {
            const fresh = new Database(':memory:');
            const repo = new CraftingRepository(fresh); // constructor migrates
            repo.adjustMaterial('c1', 'wood', 3);
            expect(repo.getMaterialPool('c1')[0]).toMatchObject({
                materialType: 'wood', tier: 't1', units: 3,
            });
            repo.adjustMaterial('c1', 'wood', -1);
            expect(repo.getMaterialPool('c1', 'wood')[0].units).toBe(2);
            expect(() => repo.adjustMaterial('c1', 'wood', -5)).toThrow(/negative/);
            expect(() => repo.adjustMaterial('c1', 'ore', 1001)).toThrow(/1000/);

            const record = repo.createSession({ characterId: 'c1', state: bowState() });
            expect(repo.getSession(record.id)?.state.currentCp).toBe(0);
            const saved = repo.saveSession(record.id, { ...bowState(), currentCp: 15 });
            expect(saved.status).toBe('active'); // mirror re-derived from state
            expect(repo.listSessions('c1')).toHaveLength(1);
            expect(repo.listSessions('c1', 'failed')).toHaveLength(0);
            expect(repo.listSessions('c1', 'active')).toHaveLength(1);
            fresh.close();
        });
    });

    describe('material market (rulebook-0.13.3.md L1092-1094)', () => {
        it('adds materials and lists the pool with canon market rates', async () => {
            const characterId = createCharacter('Gatherer', 10);
            const add = parseResult(await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 3 }, ctx));
            expect(add.success).toBe(true);
            expect(add.material.units).toBe(3);

            const get = parseResult(await handleCraftingManage(
                { action: 'materials_get', characterId }, ctx));
            expect(get.count).toBe(1);
            expect(get.materials[0]).toMatchObject({ materialType: 'wood', tier: 't1', units: 3 });
            // "2 units for every 1 Clim, with the exception of junk units
            // which sell for 4 units for every clim." (L1092)
            expect(get.marketRateUnitsPerClim.wood).toBe(2);
            expect(get.marketRateUnitsPerClim.junk).toBe(4);
            expect(get.carryLimit).toBe(1000);
        });

        it('buys wood at 2 units/Clim and junk at 4 units/Clim, deducting Clim', async () => {
            const characterId = createCharacter('Trader', 10);
            const wood = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'wood', units: 4 }, ctx));
            expect(wood.success).toBe(true);
            expect(wood.climSpent).toBe(2);
            expect(wood.material.units).toBe(4);
            expect(climOf(characterId)).toBe(8);

            const junk = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'junk', units: 8 }, ctx));
            expect(junk.climSpent).toBe(2); // 8 junk units at 4 units/Clim
            expect(junk.material.units).toBe(8);
            expect(climOf(characterId)).toBe(6);
        });

        it('rejects unaffordable and non-whole-Clim purchases', async () => {
            const characterId = createCharacter('Pauper', 1);
            const poor = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'wood', units: 4 }, ctx));
            expect(poor.error).toBeDefined();
            expect(poor.message).toContain('Not enough Clim');

            const odd = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'wood', units: 3 }, ctx));
            expect(odd.message).toContain('whole-Clim price');
        });

        it('enforces the 1000-unit carry limit on add', async () => {
            const characterId = createCharacter('Mule', 1000);
            const atLimit = parseResult(await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 1000 }, ctx));
            expect(atLimit.material.units).toBe(1000);
            const over = parseResult(await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 1 }, ctx));
            expect(over.message).toContain('1000');
        });
    });

    describe('unit-of-work rollback', () => {
        it('rolls the Clim spend back when a purchase breaches the carry limit', async () => {
            const characterId = createCharacter('Hoarder', 1000);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 995 }, ctx);
            const buy = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'wood', units: 6 }, ctx));
            expect(buy.error).toBeDefined(); // 995 + 6 > 1000
            expect(climOf(characterId)).toBe(1000); // the 3 Clim never left the purse
            expect(poolUnits(characterId, 'wood')).toBe(995);
        });

        it('rolls the first material payment back when a later requirement is short', async () => {
            const characterId = createCharacter('Impatient', 10);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 2 }, ctx);
            const start = parseResult(await handleCraftingManage({
                action: 'start_session', characterId, itemName: 'Bow (Two-Handed)', craftingSkill: 5,
                materialsRequired: [
                    { category: 'wood', name: 'Pine Block', units: 2 },
                    { category: 'ore', name: 'Iron Lump', units: 1 },
                ],
            }, ctx));
            expect(start.error).toBeDefined();
            expect(start.message).toContain('Insufficient ore');
            expect(poolUnits(characterId, 'wood')).toBe(2); // the wood payment rolled back
            const list = parseResult(await handleCraftingManage(
                { action: 'list_sessions', characterId }, ctx));
            expect(list.count).toBe(0);
        });
    });

    describe('John Carpenter Recurve Bow end-to-end (rulebook-0.13.3.md L1088-1089)', () => {
        it('crafts the Recurve Bow through the full tool flow', async () => {
            const characterId = createCharacter('John Carpenter', 10);
            // "He uses 2 normal Pine Blocks as his material."
            const buy = parseResult(await handleCraftingManage(
                { action: 'materials_buy', characterId, materialType: 'wood', units: 2 }, ctx));
            expect(buy.success).toBe(true);
            expect(climOf(characterId)).toBe(9);

            // Catalog defaults: Bow (Two-Handed) carries craftingPoints 30.
            expect(findLyrianItem('Bow (Two-Handed)')?.craftingPoints).toBe(30);
            const start = parseResult(await handleCraftingManage({
                action: 'start_session', characterId, itemName: 'Bow (Two-Handed)', craftingSkill: 5,
                materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
            }, ctx));
            expect(start.success).toBe(true);
            const sessionId = start.session.id;
            expect(start.session.state.craftingHp).toBe(30);
            expect(start.session.state.craftingDiceRemaining).toBe(5);
            expect(start.session.state.status).toBe('active');
            expect(start.session.state.isAlchemy).toBe(false);
            expect(start.catalogItem.craftingType).toBe('Carpentry');
            expect(poolUnits(characterId, 'wood')).toBe(0); // materials paid

            // The rulebook's exact rolls: 6/7/4/3 basic craft (+5 carpentry).
            const expectedCp = [11, 23, 32, 40];
            for (const [index, roll] of [6, 7, 4, 3].entries()) {
                const craft = parseResult(await handleCraftingManage(
                    { action: 'action', sessionId, craftingAction: 'basic_craft', rollOverride: roll }, ctx));
                expect(craft.success).toBe(true);
                expect(craft.breakdown.rolls).toEqual([roll]);
                expect(craft.session.state.currentCp).toBe(expectedCp[index]);
                expect(craft.session.state.craftingDiceRemaining).toBe(4 - index);
            }

            // "he uses Steady Craft to guarantee a 5 roll for 10 points added"
            const steady = parseResult(await handleCraftingManage(
                { action: 'action', sessionId, craftingAction: 'steady_craft' }, ctx));
            expect(steady.breakdown.fixedRoll).toBe(5);
            expect(steady.session.state.currentCp).toBe(50);

            // Recurve (20 points): "requires a total of 50 points" → 30 left.
            const modded = parseResult(await handleCraftingManage({
                action: 'action', sessionId, craftingAction: 'apply_mod',
                mod: { name: 'Recurve', craftingPoints: 20 },
            }, ctx));
            expect(modded.session.state.currentCp).toBe(30);
            expect(modded.session.state.isUnmodified).toBe(false);
            expect(modded.session.state.appliedMods).toEqual([{ name: 'Recurve', craftingPoints: 20 }]);

            // "30 points is enough to complete the item and John crafts a recurve bow."
            const fin = parseResult(await handleCraftingManage(
                { action: 'finalize', sessionId }, ctx));
            expect(fin.session.status).toBe('succeeded');
            expect(fin.itemsCrafted).toBe(1);
            expect(fin.materialsLost).toBe(false);
            expect(fin.failureReason).toBeNull();
            expect(fin.materializedItem.name).toBe('Bow (Two-Handed)');
            expect(new ItemRepository(getDb()).findById('lyrian-bow--two-handed-')).not.toBeNull();

            // get_session / list_sessions read it back.
            const got = parseResult(await handleCraftingManage(
                { action: 'get_session', sessionId }, ctx));
            expect(got.session.status).toBe('succeeded');
            const list = parseResult(await handleCraftingManage(
                { action: 'list_sessions', characterId }, ctx));
            expect(list.count).toBe(1);
            const active = parseResult(await handleCraftingManage(
                { action: 'list_sessions', characterId, status: 'active' }, ctx));
            expect(active.count).toBe(0);
        });
    });

    describe('alchemy 3x batch (L1054)', () => {
        it('yields 3 items for a successful Blood Elixir craft', async () => {
            const characterId = createCharacter('Alchemist', 20);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'botany', units: 3 }, ctx);
            const start = parseResult(await handleCraftingManage({
                action: 'start_session', characterId, itemName: 'Blood Elixir', craftingSkill: 5,
                materialsRequired: [{ category: 'botany', name: 'Blood Herb', units: 3 }],
            }, ctx));
            // Catalog: Blood Elixir carries craftingPoints 53 + Alchemy type.
            expect(start.session.state.craftingHp).toBe(53);
            expect(start.session.state.isAlchemy).toBe(true);
            const sessionId = start.session.id;

            // 4 x basic_craft(10 + 5) = 60 >= 53.
            for (let i = 0; i < 4; i += 1) {
                const craft = parseResult(await handleCraftingManage(
                    { action: 'action', sessionId, craftingAction: 'basic_craft', rollOverride: 10 }, ctx));
                expect(craft.success).toBe(true);
            }
            const fin = parseResult(await handleCraftingManage(
                { action: 'finalize', sessionId }, ctx));
            expect(fin.session.status).toBe('succeeded');
            // "Alchemists always craft at least 3 of the item" (L1054).
            expect(fin.itemsCrafted).toBe(3);
            expect(fin.message).toContain('alchemy 3x batch');
        });
    });

    describe('failed crafting (L1084)', () => {
        it('loses the paid materials when the craft ends below its HP', async () => {
            const characterId = createCharacter('Novice', 10);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 2 }, ctx);
            const start = parseResult(await handleCraftingManage({
                action: 'start_session', characterId, itemName: 'Bow (Two-Handed)', craftingSkill: 5,
                materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
            }, ctx));
            const sessionId = start.session.id;
            // One poor roll: 1 + 5 = 6 CP, then the crafter stops (dice left).
            await handleCraftingManage(
                { action: 'action', sessionId, craftingAction: 'basic_craft', rollOverride: 1 }, ctx);

            const fin = parseResult(await handleCraftingManage(
                { action: 'finalize', sessionId }, ctx));
            expect(fin.session.status).toBe('failed');
            expect(fin.itemsCrafted).toBe(0);
            expect(fin.materialsLost).toBe(true);
            expect(fin.failureReason).toBe('ended-early');
            expect(fin.materializedItem).toBeNull();
            // "You lose all materials used for crafting." — paid at start, not refunded.
            expect(poolUnits(characterId, 'wood')).toBe(0);
        });
    });

    describe('routing', () => {
        it('accepts the create_session and craft_action aliases', async () => {
            const characterId = createCharacter('Alias Tester', 10);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 2 }, ctx);
            const start = parseResult(await handleCraftingManage({
                action: 'create_session', characterId, itemName: 'Bow (Two-Handed)', craftingSkill: 5,
                materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
            }, ctx));
            expect(start.actionType).toBe('start_session');
            const craft = parseResult(await handleCraftingManage(
                { action: 'craft_action', sessionId: start.session.id, craftingAction: 'basic_craft', rollOverride: 10 }, ctx));
            expect(craft.actionType).toBe('action');
            expect(craft.session.state.currentCp).toBe(15);
        });

        it('guides on an unknown action', async () => {
            const data = parseResult(await handleCraftingManage({ action: 'xyz' }, ctx));
            expect(data.error).toBe('invalid_action');
            expect(data.suggestions).toBeDefined();
        });

        it('errors on missing sessions and characters', async () => {
            const missing = parseResult(await handleCraftingManage(
                { action: 'get_session', sessionId: 'nope' }, ctx));
            expect(missing.message).toContain('Crafting session not found');
            const noChar = parseResult(await handleCraftingManage(
                { action: 'materials_add', characterId: 'nope', materialType: 'wood', units: 1 }, ctx));
            expect(noChar.message).toContain('Character not found');
        });

        it('replays seeded rolls deterministically', async () => {
            const characterId = createCharacter('Seer', 10);
            await handleCraftingManage(
                { action: 'materials_add', characterId, materialType: 'wood', units: 2 }, ctx);
            const rolls: number[] = [];
            for (let i = 0; i < 2; i += 1) {
                const start = parseResult(await handleCraftingManage({
                    action: 'start_session', characterId, itemName: 'Bow (Two-Handed)', craftingSkill: 5,
                    materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 1 }],
                }, ctx));
                const craft = parseResult(await handleCraftingManage(
                    { action: 'action', sessionId: start.session.id, craftingAction: 'basic_craft', seed: 'recurve-bow' }, ctx));
                rolls.push(...craft.breakdown.rolls);
            }
            expect(rolls[0]).toBe(rolls[1]);
        });
    });
});