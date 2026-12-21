/**
 * BM-A4 — character_manage token CRUD: set_token / clear_token.
 * Covers the character-row update + the active-encounter token sync
 * (CombatManager engine state + encounter row via saveState), field
 * subsets + null single-field clears, the no-active-encounter path, the
 * aliases, the withSession top-level inputSchema declaration, and
 * unit-of-work rollback (row + engine).
 */
import { handleCharacterManage, CharacterManageTool } from '../../../src/server/consolidated/character-manage.js';
import { handleCombatManage } from '../../../src/server/consolidated/combat-manage.js';
import { clearCombatState, resolveCombatEngine } from '../../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { EncounterRepository } from '../../../src/storage/repos/encounter.repo.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { randomUUID } from 'crypto';
import { FIXED_TIMESTAMP } from '../../fixtures.js';
import type { Character } from '../../../src/schema/character.js';

// Force test mode
process.env.NODE_ENV = 'test';

const BASE_CTX = { sessionId: `bm-a4-token-${randomUUID()}` };

function parseCharResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- CHARACTER_MANAGE_JSON\n([\s\S]*?)\nCHARACTER_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseManageResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_MANAGE_JSON\n([\s\S]*?)\nCOMBAT_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

/** The persisted token row for tokenId (the encounter row's tokens JSON). */
function tokenRow(encounterId: string, tokenId: string): Record<string, unknown> | undefined {
    const row = new EncounterRepository(getDb()).findById(encounterId);
    const tokens: Array<{ id: string } & Record<string, unknown>> = row ? JSON.parse(row.tokens) : [];
    return tokens.find(t => t.id === tokenId);
}

/** The LIVE engine participant for tokenId (the CombatManager state). */
function engineParticipant(encounterId: string, tokenId: string): Record<string, unknown> | undefined {
    const state = resolveCombatEngine(encounterId, BASE_CTX.sessionId)?.getState();
    return state?.participants.find(p => p.id === tokenId) as Record<string, unknown> | undefined;
}

describe('character_manage token CRUD (BM-A4)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM characters');
        clearCombatState();

        new CharacterRepository(db).create({
            id: 'ki-1',
            name: 'Kinu',
            stats: { str: 10, dex: 14, con: 12, int: 10, wis: 10, cha: 12 },
            hp: 10,
            maxHp: 10,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
            // z.infer output types require the defaulted fields; create()
            // fills them via schema parse (the BM-A3 fixture convention).
        } as Character);

        // The token->character match is the id (the BM-A1/BM-A3 convention).
        const result = await handleCombatManage({
            action: 'create',
            seed: `bm-a4-tok-${randomUUID().slice(0, 8)}`,
            participants: [
                { id: 'ki-1', name: 'Kinu', initiativeBonus: 5, hp: 10, maxHp: 10, isEnemy: false, position: { x: 3, y: 4 } }
            ]
        }, BASE_CTX);
        encounterId = parseManageResult(result).encounterId;
    });

    describe('set_token', () => {
        it('updates the character row AND syncs the active encounter token (engine + row)', async () => {
            const data = parseCharResult(await handleCharacterManage({
                action: 'set_token',
                characterId: 'ki-1',
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'KI'
            }, BASE_CTX));
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('set_token');
            expect(data.name).toBe('Kinu');
            expect(data.tokenVisuals).toEqual({
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'KI'
            });
            expect(data.syncedEncounters).toEqual([encounterId]);

            // The character row carries the visuals.
            const character = new CharacterRepository(getDb()).findById('ki-1');
            expect(character?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(character?.tokenColor).toBe('#3b82f6');
            expect(character?.tokenLabel).toBe('KI');

            // The live engine state carries them ...
            const participant = engineParticipant(encounterId, 'ki-1');
            expect(participant?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(participant?.tokenColor).toBe('#3b82f6');
            expect(participant?.tokenLabel).toBe('KI');

            // ... and the encounter row persists them.
            const token = tokenRow(encounterId, 'ki-1');
            expect(token?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(token?.tokenColor).toBe('#3b82f6');
            expect(token?.tokenLabel).toBe('KI');
        });

        it('touches only the provided fields; null clears a single field', async () => {
            parseCharResult(await handleCharacterManage({
                action: 'set_token', characterId: 'ki-1',
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6'
            }, BASE_CTX));
            parseCharResult(await handleCharacterManage({
                action: 'set_token', characterId: 'ki-1', tokenColor: null
            }, BASE_CTX));

            const character = new CharacterRepository(getDb()).findById('ki-1');
            // The untouched image survives; the nulled color is cleared.
            expect(character?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(character?.tokenColor).toBeUndefined();
            expect(character?.tokenLabel).toBeUndefined();
        });

        it('requires at least one field', async () => {
            const data = parseCharResult(await handleCharacterManage({
                action: 'set_token', characterId: 'ki-1'
            }, BASE_CTX));
            expect(data.error).toBe(true);
            expect(data.message).toContain('at least one');
        });

        it('routes the aliases: update_token / token_set', async () => {
            for (const alias of ['update_token', 'token_set']) {
                const data = parseCharResult(await handleCharacterManage({
                    action: alias, characterId: 'ki-1', tokenLabel: 'KI'
                }, BASE_CTX));
                expect(data.actionType).toBe('set_token');
                expect(new CharacterRepository(getDb()).findById('ki-1')?.tokenLabel).toBe('KI');
            }
        });

        it('still updates the row when no active encounter carries the token', async () => {
            new CharacterRepository(getDb()).create({
                id: 'solo-1',
                name: 'Solo',
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                hp: 5,
                maxHp: 5,
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP
            } as Character);
            const data = parseCharResult(await handleCharacterManage({
                action: 'set_token', characterId: 'solo-1', tokenLabel: 'SO'
            }, BASE_CTX));
            expect(data.success).toBe(true);
            expect(data.syncedEncounters).toEqual([]);
            expect(data.message).toContain('no active encounter');
            expect(new CharacterRepository(getDb()).findById('solo-1')?.tokenLabel).toBe('SO');
        });
    });

    describe('clear_token', () => {
        beforeEach(async () => {
            await handleCharacterManage({
                action: 'set_token', characterId: 'ki-1',
                tokenImageUrl: 'https://cdn.lyrian/tokens/ki.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'KI'
            }, BASE_CTX);
        });

        it('clears all three fields by default, on the row AND the token', async () => {
            const data = parseCharResult(await handleCharacterManage({
                action: 'clear_token', characterId: 'ki-1'
            }, BASE_CTX));
            expect(data.actionType).toBe('clear_token');
            expect(data.clearedFields).toEqual(['tokenImageUrl', 'tokenColor', 'tokenLabel']);
            expect(data.syncedEncounters).toEqual([encounterId]);

            const character = new CharacterRepository(getDb()).findById('ki-1');
            expect(character?.tokenImageUrl).toBeUndefined();
            expect(character?.tokenColor).toBeUndefined();
            expect(character?.tokenLabel).toBeUndefined();

            // The engine state + the persisted row cleared too.
            expect(engineParticipant(encounterId, 'ki-1')?.tokenImageUrl).toBeUndefined();
            const token = tokenRow(encounterId, 'ki-1');
            expect(token?.tokenImageUrl).toBeUndefined();
            expect(token?.tokenLabel).toBeUndefined();
        });

        it('narrows to specific fields', async () => {
            const data = parseCharResult(await handleCharacterManage({
                action: 'clear_token', characterId: 'ki-1', fields: ['tokenColor']
            }, BASE_CTX));
            expect(data.clearedFields).toEqual(['tokenColor']);

            const character = new CharacterRepository(getDb()).findById('ki-1');
            expect(character?.tokenColor).toBeUndefined();
            // The others survive.
            expect(character?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/ki.png');
            expect(character?.tokenLabel).toBe('KI');
        });

        it('routes the aliases: delete_token / remove_token', async () => {
            for (const alias of ['delete_token', 'remove_token']) {
                const data = parseCharResult(await handleCharacterManage({
                    action: alias, characterId: 'ki-1'
                }, BASE_CTX));
                expect(data.actionType).toBe('clear_token');
                expect(new CharacterRepository(getDb()).findById('ki-1')?.tokenLabel).toBeUndefined();
            }
        });
    });

    describe('unit of work', () => {
        it('rollback rewinds the character row AND the encounter token', async () => {
            await handleCharacterManage({
                action: 'set_token', characterId: 'ki-1', tokenLabel: 'KI'
            }, BASE_CTX); // committed

            await expect(atomic(async () => {
                await handleCharacterManage({
                    action: 'set_token', characterId: 'ki-1', tokenLabel: 'DOOMED'
                }, BASE_CTX);
                throw new Error('bm-a4-token-rollback');
            })).rejects.toThrow('bm-a4-token-rollback');

            // The character row rolled back ...
            expect(new CharacterRepository(getDb()).findById('ki-1')?.tokenLabel).toBe('KI');
            // ... and the engine state + the encounter row too.
            expect(engineParticipant(encounterId, 'ki-1')?.tokenLabel).toBe('KI');
            expect(tokenRow(encounterId, 'ki-1')?.tokenLabel).toBe('KI');
        });
    });

    describe('tool definition', () => {
        it('declares fields on the top-level inputSchema (withSession stripping)', () => {
            const parsed = CharacterManageTool.inputSchema.parse({
                action: 'clear_token',
                characterId: 'ki-1',
                fields: ['tokenColor', 'tokenLabel']
            });
            expect(parsed.fields).toEqual(['tokenColor', 'tokenLabel']);
        });

        it('lists the new actions and aliases in the description', () => {
            for (const token of ['set_token', 'clear_token', 'update_token', 'token_set', 'delete_token', 'remove_token']) {
                expect(CharacterManageTool.description).toContain(token);
            }
        });
    });
});