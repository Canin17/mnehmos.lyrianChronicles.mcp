/**
 * BM-A4 — combat_map token inspector + GM hide-NPC-info:
 * inspect_token (PC character-sheet card / hidden NPC spoiler card /
 * revealed NPC / concealed enemy / elevationFt / aliases), the discord_map
 * hideNpcInfo default + override, and the withSession top-level
 * inputSchema declarations (the BM-A1 stripping pitfall).
 */
import { handleCombatMap, CombatMapTool } from '../../../src/server/consolidated/combat-map.js';
import { handleCombatManage } from '../../../src/server/consolidated/combat-manage.js';
import { clearCombatState } from '../../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { SecretRepository } from '../../../src/storage/repos/secret.repo.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { randomUUID } from 'crypto';
import { FIXED_TIMESTAMP } from '../../fixtures.js';
import type { NPC } from '../../../src/schema/character.js';

// Force test mode
process.env.NODE_ENV = 'test';

const BASE_CTX = { sessionId: `bm-a4-test-${randomUUID()}` };

function parseMapResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_MAP_JSON\n([\s\S]*?)\nCOMBAT_MAP_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseManageResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_MANAGE_JSON\n([\s\S]*?)\nCOMBAT_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

describe('combat_map token inspector (BM-A4)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM characters');
        db.exec('DELETE FROM secrets');
        db.exec('DELETE FROM worlds');
        clearCombatState();

        // secrets.world_id is an FK — the world row must exist.
        new WorldRepository(db).create({
            id: 'bm-a4-world', name: 'BM A4 World', seed: 'bm-a4', width: 10, height: 10,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        });

        // hero-1 rides an NPC row: the behavior directive + the linked
        // secret's DM note feed the revealed card's GM notes. The
        // token->character match is the id (the BM-A1/BM-A3 convention).
        new CharacterRepository(db).create({
            id: 'hero-1',
            name: 'Test Hero',
            stats: { str: 12, dex: 14, con: 13, int: 10, wis: 10, cha: 10 },
            hp: 30,
            maxHp: 30,
            characterType: 'pc',
            behavior: 'Fights from the rear, duels the nearest flanker',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
            // z.infer output types require the defaulted fields (xp, bonus
            // mirrors, class, ...); create() fills them via schema parse —
            // the BM-A3 fixture cast convention.
        } as NPC);
        new SecretRepository(db).create({
            id: 'sec-hero',
            worldId: 'bm-a4-world',
            type: 'npc',
            category: 'secret',
            name: "Test Hero's Burden",
            publicDescription: 'The party trusts Test Hero.',
            secretDescription: 'Owes a debt to the fort.',
            linkedEntityId: 'hero-1',
            linkedEntityType: 'npc',
            notes: 'DM: redeem the debt before the vault',
            revealed: false,
            revealConditions: [],
            sensitivity: 'medium',
            leakPatterns: [],
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });

        const result = await handleCombatManage({
            action: 'create',
            seed: `bm-a4-${randomUUID().slice(0, 8)}`,
            participants: [
                { id: 'hero-1', name: 'Test Hero', initiativeBonus: 10, hp: 30, maxHp: 30, isEnemy: false, position: { x: 5, y: 5 } },
                { id: 'goblin-1', name: 'Goblin', initiativeBonus: 1, hp: 7, maxHp: 7, isEnemy: true, position: { x: 15, y: 15 } },
                // Concealed ambusher (RB L818): never listed by the map.
                // 'Ambusher' deliberately misses CREATURE_PRESETS (the
                // create path renames preset matches, e.g. Goblin Archer
                // -> Goblin), so the base label stays the name's initials.
                { id: 'goblin-2', name: 'Ambusher', initiativeBonus: 2, hp: 4, maxHp: 10, isEnemy: true, presenceConcealed: true, position: { x: 16, y: 15 } },
                // GM-revealed enemy: exact stats even under hideNpcInfo.
                { id: 'orc-1', name: 'Orc Captain', initiativeBonus: 3, hp: 20, maxHp: 25, isEnemy: true, revealStats: true, position: { x: 17, y: 15 } },
                // Flyer: position.z feeds elevationFt.
                { id: 'djinni-1', name: 'Wind Djinni', initiativeBonus: 4, hp: 12, maxHp: 16, isEnemy: true, position: { x: 20, y: 20, z: 15 } }
            ]
        }, BASE_CTX);
        encounterId = parseManageResult(result).encounterId;

        // Cover on the hero's square (P6.6 tiers).
        await handleCombatMap({
            action: 'place_prop', encounterId, position: '5,5',
            label: 'Broken Wall', propType: 'structure', cover: 'high'
        }, BASE_CTX);
    });

    describe('inspect_token', () => {
        it('PC with a character row: character_sheet card with exact HP, cover and GM notes', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'hero-1'
            }, BASE_CTX));
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('inspect_token');
            expect(data.kind).toBe('character_sheet');
            expect(data.characterId).toBe('hero-1');
            expect(data.name).toBe('Test Hero');
            expect(data.shortLabel).toBe('TH');
            expect(data.faction).toBe('pc');
            expect(data.gridCoord).toBe('5,5');
            expect(data.position).toEqual({ x: 5, y: 5 });
            // PCs ALWAYS show exact HP.
            expect(data.hp).toBe(30);
            expect(data.maxHp).toBe(30);
            expect(data.hiddenStats).toBeUndefined();
            // Cover from the prop on the square (P6.6 high).
            expect(data.cover).toBe('high');
            // GM notes: the behavior directive + the linked secret's DM note.
            expect(data.notes).toContain('Fights from the rear');
            expect(data.notes).toContain('DM: redeem the debt before the vault');
        });

        it('hidden enemy: spoiler token_card with the band — no exact HP/defenses/notes', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'goblin-1'
            }, BASE_CTX));
            expect(data.kind).toBe('token_card');
            expect(data.hiddenStats).toBe(true);
            expect(data.name).toBe('Goblin');
            expect(data.shortLabel).toBe('GO');
            expect(data.faction).toBe('enemy');
            expect(data.gridCoord).toBe('15,15');
            // 7/7 -> Healthy; the band REPLACES the exact numbers.
            expect(data.healthBand).toBe('Healthy');
            expect(data.hp).toBeUndefined();
            expect(data.maxHp).toBeUndefined();
            expect(data.cover).toBeUndefined();
            expect(data.notes).toBeUndefined();
            expect(data.characterId).toBeUndefined();
            expect(data.evasion).toBeUndefined();
            expect(data.guard).toBeUndefined();
        });

        it('revealed NPC (revealStats): exact stats despite hideNpcInfo', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'orc-1'
            }, BASE_CTX));
            expect(data.hp).toBe(20);
            expect(data.maxHp).toBe(25);
            expect(data.healthBand).toBeUndefined();
            expect(data.hiddenStats).toBeUndefined();
        });

        it('hideNpcInfo: false shows exact HP for enemies', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'goblin-1', hideNpcInfo: false
            }, BASE_CTX));
            expect(data.hp).toBe(7);
            expect(data.maxHp).toBe(7);
            expect(data.healthBand).toBeUndefined();
        });

        it('concealed enemy: base label (never disambiguated), hidden card', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'goblin-2'
            }, BASE_CTX));
            expect(data.kind).toBe('token_card');
            expect(data.hiddenStats).toBe(true);
            // Base label (tokenLabel > initials) — outside the visible pool's numbering.
            expect(data.shortLabel).toBe('AM');
            // 4/10 -> Bloodied.
            expect(data.healthBand).toBe('Bloodied');
        });

        it('elevationFt rides the card from position.z', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'djinni-1'
            }, BASE_CTX));
            expect(data.elevationFt).toBe(15);
            expect(data.hiddenStats).toBe(true);
        });

        it('errors on an unknown tokenId', async () => {
            const result = await handleCombatMap({
                action: 'inspect_token', encounterId, tokenId: 'nope'
            }, BASE_CTX);
            expect(result.content[0].text).toContain('not found');
        });

        it('routes the aliases: inspect / token_inspect', async () => {
            for (const alias of ['inspect', 'token_inspect']) {
                const data = parseMapResult(await handleCombatMap({
                    action: alias, encounterId, tokenId: 'hero-1'
                }, BASE_CTX));
                expect(data.actionType).toBe('inspect_token');
            }
        });
    });

    describe('discord_map hideNpcInfo', () => {
        it('hides enemy exact HP by default (healthBand on tokens; PCs exact)', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'discord_map', encounterId
            }, BASE_CTX));
            const payload = data.discordBattleMap;
            const goblin = payload.tokens.find((t: { id: string }) => t.id === 'goblin-1');
            expect(goblin.healthBand).toBe('Healthy');
            expect(goblin.hp).toBeUndefined();
            expect(goblin.maxHp).toBeUndefined();
            const hero = payload.tokens.find((t: { id: string }) => t.id === 'hero-1');
            expect(hero.hp).toBe(30);
            expect(hero.healthBand).toBeUndefined();
        });

        it('hideNpcInfo: false shows exact HP for everyone', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'discord_map', encounterId, hideNpcInfo: false
            }, BASE_CTX));
            const goblin = data.discordBattleMap.tokens.find((t: { id: string }) => t.id === 'goblin-1');
            expect(goblin.hp).toBe(7);
            expect(goblin.healthBand).toBeUndefined();
        });
    });

    describe('tool definition', () => {
        it('declares the BM-A4 fields on the top-level inputSchema (withSession stripping)', () => {
            const parsed = CombatMapTool.inputSchema.parse({
                action: 'inspect_token',
                encounterId: 'enc-1',
                tokenId: 'hero-1',
                hideNpcInfo: false
            });
            expect(parsed.tokenId).toBe('hero-1');
            expect(parsed.hideNpcInfo).toBe(false);
        });

        it('lists the new action and aliases in the description', () => {
            for (const token of ['inspect_token', 'inspect', 'token_inspect', 'hideNpcInfo', 'revealStats']) {
                expect(CombatMapTool.description).toContain(token);
            }
        });
    });
});