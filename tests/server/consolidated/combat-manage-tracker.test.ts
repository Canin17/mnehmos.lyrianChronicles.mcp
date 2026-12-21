/**
 * Chunk D1 — combat_manage discord_tracker wiring:
 * the live Discord initiative panel action.
 *
 * Covers:
 * - the COMBAT_TRACKER_JSON block (tag switch — every OTHER combat_manage
 *   action keeps COMBAT_MANAGE) carrying a valid discordTracker payload:
 *   spoiler-safe initiative order (concealed enemy omitted), ▶ active-turn
 *   marker, Lyrian AP/RP on the rows, HP bars vs qualitative bands, and
 *   the three unique button custom_ids (styles 2/1/2),
 * - hideNpcInfo defaulting TRUE on the handler (band for enemies) with
 *   hideNpcInfo: false showing exact enemy HP,
 * - the withSession top-level inputSchema declaration (the BM-A4
 *   stripping pitfall) and the tracker/initiative_panel aliases,
 * - READ-ONLY: the engine state is byte-identical after the call,
 * - the unknown-encounter error envelope + description refresh.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleCombatManage, CombatManageTool } from '../../../src/server/consolidated/combat-manage.js';
import { clearCombatState, resolveCombatEngine } from '../../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../../src/storage/index.js';
import { randomUUID } from 'crypto';

// Force test mode
process.env.NODE_ENV = 'test';

const BASE_CTX = { sessionId: `d1-test-${randomUUID()}` };

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    // The tracker action (and its error envelopes) carry COMBAT_TRACKER;
    // every other action carries COMBAT_MANAGE — match both.
    const jsonMatch = text.match(/<!-- (?:COMBAT_TRACKER|COMBAT_MANAGE)_JSON\n([\s\S]*?)\n(?:COMBAT_TRACKER|COMBAT_MANAGE)_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseTrackerBlock(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_TRACKER_JSON\n([\s\S]*?)\nCOMBAT_TRACKER_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };

/**
 * A Lyrian encounter (mainStats -> auto-detected ruleset): PC on top of
 * initiative, a visible enemy, and a CONCEALED enemy last — so the active
 * marker pins to the PC and the spoiler pin omits the ambusher.
 */
async function createLyrianFight(): Promise<string> {
    const result = await handleCombatManage({
        action: 'create',
        seed: 'd1-fight',
        participants: [
            {
                id: 'pc-1', name: 'Kinu', initiative: 12, hp: 24, maxHp: 30, isEnemy: false,
                position: { x: 0, y: 0 }, unitTier: 'pc', mainStats: PC_STATS
            },
            {
                id: 'e-1', name: 'Goblin Warrior', initiative: 8, hp: 5, maxHp: 10, isEnemy: true,
                position: { x: 5, y: 0 }, unitTier: 'grunt', mainStats: GRUNT_STATS
            },
            {
                id: 'e-2', name: 'Ambusher X', initiative: 4, hp: 9, maxHp: 9, isEnemy: true,
                presenceConcealed: true, position: { x: 8, y: 0 }, unitTier: 'grunt', mainStats: GRUNT_STATS
            }
        ]
    }, BASE_CTX);
    const data = parseResult(result);
    return data.encounterId;
}

describe('combat_manage discord_tracker (Chunk D1)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        clearCombatState();
        encounterId = await createLyrianFight();
    });

    describe('tool definition', () => {
        it('declares hideNpcInfo on the top-level inputSchema (withSession stripping)', () => {
            const hidden = CombatManageTool.inputSchema.parse({
                action: 'discord_tracker',
                encounterId: 'enc-1',
                hideNpcInfo: false
            });
            expect(hidden.hideNpcInfo).toBe(false);

            const defaulted = CombatManageTool.inputSchema.parse({
                action: 'discord_tracker',
                encounterId: 'enc-1'
            });
            expect(defaulted.hideNpcInfo).toBeUndefined();
        });

        it('lists the action and aliases in the description', () => {
            for (const token of ['discord_tracker', 'initiative_panel', 'tracker', 'COMBAT_TRACKER']) {
                expect(CombatManageTool.description).toContain(token);
            }
        });
    });

    describe('discord_tracker', () => {
        it('builds a valid COMBAT_TRACKER_JSON payload (spoiler-safe, Lyrian economy)', async () => {
            const result = await handleCombatManage({ action: 'discord_tracker', encounterId }, BASE_CTX);
            expect(result.content[0].text).toContain('<!-- COMBAT_TRACKER_JSON');
            const data = parseResult(result);
            expect(data.actionType).toBe('discord_tracker');
            expect(data.success).toBe(true);
            expect(typeof data.message).toBe('string');

            const payload = data.discordTracker;
            expect(payload.version).toBe(1);
            expect(payload.encounterId).toBe(encounterId);
            expect(payload.round).toBe(1);
            // SPOILER SAFETY: the concealed ambusher never reaches the panel.
            expect(payload.combatants.map((c: { id: string }) => c.id)).toEqual(['pc-1', 'e-1']);
            expect(JSON.stringify(payload.embed)).not.toContain('Ambusher X');
            // Active turn: the top-initiative VISIBLE participant.
            expect(payload.activeParticipantId).toBe('pc-1');
            expect(payload.combatants[0].isActiveTurn).toBe(true);
            expect(payload.embed.description).toContain('**Kinu** to act');
            // Lyrian AP/RP remaining rides the rows.
            expect(payload.combatants[0].maxAp).toBe(4);
            expect(typeof payload.combatants[0].ap).toBe('number');
            expect(typeof payload.combatants[0].rp).toBe('number');
            // HP display: PC exact, hidden enemy behind the band (default).
            expect(payload.combatants[0].hp).toBe(24);
            expect(payload.combatants[1].healthBand).toBe('Bloodied');
            expect(payload.combatants[1].hp).toBeUndefined();
            // Buttons: ONE row, three unique custom_ids, Next Turn primary.
            expect(payload.components).toHaveLength(1);
            const buttons = payload.components[0].components;
            expect(buttons.map((b: { custom_id: string }) => b.custom_id)).toEqual([
                `lyrian_tracker:${encounterId}:refresh`,
                `lyrian_tracker:${encounterId}:next_turn`,
                `lyrian_tracker:${encounterId}:map`
            ]);
            expect(buttons.map((b: { style: number }) => b.style)).toEqual([2, 1, 2]);
        });

        it('hideNpcInfo: false shows exact enemy HP', async () => {
            const result = await handleCombatManage({
                action: 'discord_tracker',
                encounterId,
                hideNpcInfo: false
            }, BASE_CTX);
            const payload = parseResult(result).discordTracker;
            expect(payload.combatants[1].hp).toBe(5);
            expect(payload.combatants[1].maxHp).toBe(10);
            expect(payload.combatants[1].healthBand).toBeUndefined();
        });

        it('routes the tracker / initiative_panel aliases to the same action', async () => {
            for (const alias of ['tracker', 'initiative_panel']) {
                const result = await handleCombatManage({ action: alias, encounterId }, BASE_CTX);
                const data = parseResult(result);
                expect(data.actionType).toBe('discord_tracker');
                expect(data.success).toBe(true);
                expect(data.discordTracker.encounterId).toBe(encounterId);
            }
        });

        it('is READ-ONLY: the engine state is byte-identical after the call', async () => {
            const engine = resolveCombatEngine(encounterId, BASE_CTX.sessionId)!;
            const before = JSON.stringify(engine.getState());
            await handleCombatManage({ action: 'discord_tracker', encounterId }, BASE_CTX);
            expect(JSON.stringify(engine.getState())).toBe(before);
        });

        it('errors on an unknown encounter', async () => {
            const result = await handleCombatManage({
                action: 'discord_tracker',
                encounterId: 'd1-nope'
            }, BASE_CTX);
            const data = parseResult(result);
            expect(data.error).toBe(true);
            expect(data.actionType).toBe('discord_tracker');
            expect(data.message).toContain('not found');
        });

        it('keeps COMBAT_MANAGE as the block tag for every other action', async () => {
            const result = await handleCombatManage({ action: 'get', encounterId }, BASE_CTX);
            expect(result.content[0].text).toContain('<!-- COMBAT_MANAGE_JSON');
            expect(result.content[0].text).not.toContain('<!-- COMBAT_TRACKER_JSON');
        });
    });
});