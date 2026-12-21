/**
 * Chunk BM-A2 — pure Discord battle map payload builder: contract tests.
 * Covers customId round-trip (colon-bearing encounter ids + the 100-char
 * cap), auto-disambiguated shortLabels (G1/G2/G3), multi-tile footprints
 * (large=2, huge=3, gargantuan=4), concealed-enemy spoiler hiding,
 * terrain/prop "x,y" parsing, viewport clamping (8..30), unique custom_ids
 * across all buttons, background propagation, and the embed/legend shape.
 */
import { describe, it, expect } from 'vitest';
import {
    buildDiscordBattleMapPayload,
    encodeBattleMapCustomId,
    parseBattleMapCustomId,
    isDiscordBattleMapAction,
    DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX,
    DISCORD_BATTLEMAP_ACTIONS,
    DISCORD_BATTLEMAP_COLORS,
    type DiscordBattleMapAction,
    type DiscordBattleMapParticipant,
    type DiscordBattleMapPayload,
    type DiscordBattleMapState,
    type DiscordBattleMapToken,
} from '../../../src/server/utils/discord-battlemap.js';
import { assertUniqueDiscordCustomIds } from '../../../src/server/utils/discord-components.js';
import { ConditionType, DurationType } from '../../../src/engine/combat/conditions.js';

function participant(
    id: string,
    name: string,
    overrides: Partial<DiscordBattleMapParticipant> = {},
): DiscordBattleMapParticipant {
    return {
        id,
        name,
        initiativeBonus: 0,
        hp: 10,
        maxHp: 10,
        conditions: [],
        ...overrides,
    };
}

function battleState(
    participants: DiscordBattleMapParticipant[] = [],
    overrides: Partial<DiscordBattleMapState> = {},
): DiscordBattleMapState {
    return {
        participants,
        turnOrder: participants.map((p) => p.id),
        currentTurnIndex: 0,
        round: 1,
        ...overrides,
    };
}

function tokenById(
    payload: DiscordBattleMapPayload,
    id: string,
): DiscordBattleMapToken {
    const token = payload.tokens.find((t) => t.id === id);
    if (!token) throw new Error(`token ${id} missing from payload`);
    return token;
}

// ============================================================================
// CUSTOM ID
// ============================================================================

describe('BM-A2: battle map customId', () => {
    it('encodes lyrian_map customIds for all three actions', () => {
        expect(DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX).toBe('lyrian_map');
        expect(DISCORD_BATTLEMAP_ACTIONS).toEqual(['refresh', 'regen', 'legend']);
        for (const action of DISCORD_BATTLEMAP_ACTIONS) {
            const id = encodeBattleMapCustomId('enc-1', action);
            expect(id).toBe(`lyrian_map:enc-1:${action}`);
            expect(parseBattleMapCustomId(id)).toEqual({ encounterId: 'enc-1', action });
        }
    });

    it('round-trips colon-bearing encounter ids (tail-based parse)', () => {
        const id = encodeBattleMapCustomId('enc:a:b:c', 'legend');
        expect(id).toBe('lyrian_map:enc:a:b:c:legend');
        expect(parseBattleMapCustomId(id)).toEqual({
            encounterId: 'enc:a:b:c',
            action: 'legend',
        });
        // An encounter id that itself looks like an action segment:
        const nested = encodeBattleMapCustomId('enc:refresh', 'legend');
        expect(parseBattleMapCustomId(nested)).toEqual({
            encounterId: 'enc:refresh',
            action: 'legend',
        });
    });

    it('enforces the 100-char customId cap (81-char id fits, 82 throws)', () => {
        // 'lyrian_map:' (11) + 81 + ':' (1) + 'refresh' (7) = exactly 100.
        expect(encodeBattleMapCustomId('x'.repeat(81), 'refresh')).toHaveLength(100);
        expect(() => encodeBattleMapCustomId('x'.repeat(82), 'refresh')).toThrow(RangeError);
    });

    it('parses malformed customIds to null', () => {
        expect(parseBattleMapCustomId('lyrian_map:enc')).toBeNull();
        expect(parseBattleMapCustomId('lyrian_map::refresh')).toBeNull();
        expect(parseBattleMapCustomId('lyrian_sheet:enc:refresh')).toBeNull();
        expect(parseBattleMapCustomId('lyrian_map:enc:bogus')).toBeNull();
        expect(parseBattleMapCustomId('enc:refresh')).toBeNull();
    });

    it('guards the action vocabulary at encode time', () => {
        expect(isDiscordBattleMapAction('refresh')).toBe(true);
        expect(isDiscordBattleMapAction('regen')).toBe(true);
        expect(isDiscordBattleMapAction('legend')).toBe(true);
        expect(isDiscordBattleMapAction('bogus')).toBe(false);
        expect(() => encodeBattleMapCustomId('e', 'bogus' as DiscordBattleMapAction)).toThrow(TypeError);
        // Empty encounterId (the options default) is degenerate but legal.
        expect(encodeBattleMapCustomId('', 'refresh')).toBe('lyrian_map::refresh');
    });
});

// ============================================================================
// SHORT LABELS
// ============================================================================

describe('BM-A2: shortLabel disambiguation', () => {
    it('derives 2-letter initials (Kinu -> KI, Fire Bolt -> FB)', () => {
        const state = battleState([
            participant('a', 'Kinu'),
            participant('b', 'Fire Bolt'),
            participant('c', 'Goblin'),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'a').shortLabel).toBe('KI');
        expect(tokenById(payload, 'b').shortLabel).toBe('FB');
        expect(tokenById(payload, 'c').shortLabel).toBe('GO');
    });

    it('numbers three same-named Goblins deterministically (G1/G2/G3)', () => {
        const state = battleState([
            participant('g-1', 'Goblin'),
            participant('g-2', 'Goblin'),
            participant('g-3', 'Goblin'),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        // Name tie -> id order: g-1 < g-2 < g-3.
        expect(tokenById(payload, 'g-1').shortLabel).toBe('G1');
        expect(tokenById(payload, 'g-2').shortLabel).toBe('G2');
        expect(tokenById(payload, 'g-3').shortLabel).toBe('G3');
    });

    it('numbers a shared name prefix (Goblin Warrior/Archer/Shaman)', () => {
        const state = battleState([
            participant('gw', 'Goblin Warrior'),
            participant('ga', 'Goblin Archer'),
            participant('gs', 'Goblin Shaman'),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        // Deterministic name order: Archer < Shaman < Warrior.
        expect(tokenById(payload, 'ga').shortLabel).toBe('G1');
        expect(tokenById(payload, 'gs').shortLabel).toBe('G2');
        expect(tokenById(payload, 'gw').shortLabel).toBe('G3');
    });

    it('honors explicit tokenLabel and numbers colliding labels', () => {
        const state = battleState([
            participant('a', 'Haldren', { tokenLabel: 'HF' }),
            participant('b', 'Kinu', { tokenLabel: 'KI' }),
            participant('c', 'Kara', { tokenLabel: 'KI' }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'a').shortLabel).toBe('HF');
        // Colliding explicit labels number by name order: Kara < Kinu.
        expect(tokenById(payload, 'c').shortLabel).toBe('K1');
        expect(tokenById(payload, 'b').shortLabel).toBe('K2');
    });
});

// ============================================================================
// TOKEN ROWS
// ============================================================================

describe('BM-A2: token rows', () => {
    it('maps size categories to square footprints (tiny/small/medium=1, large=2, huge=3, gargantuan=4)', () => {
        const state = battleState([
            participant('s1', 'Tiny Thing', { size: 'tiny' }),
            participant('s2', 'Small Thing', { size: 'small' }),
            participant('s3', 'Medium Thing', { size: 'medium' }),
            participant('s4', 'Large Thing', { size: 'large' }),
            participant('s5', 'Huge Thing', { size: 'huge' }),
            participant('s6', 'Garg Thing', { size: 'gargantuan' }),
            participant('s7', 'No Size Set'),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 's1').sizeSquares).toBe(1);
        expect(tokenById(payload, 's2').sizeSquares).toBe(1);
        expect(tokenById(payload, 's3').sizeSquares).toBe(1);
        expect(tokenById(payload, 's4').sizeSquares).toBe(2);
        expect(tokenById(payload, 's5').sizeSquares).toBe(3);
        expect(tokenById(payload, 's6').sizeSquares).toBe(4);
        // Absent size reads as the schema default (medium).
        expect(tokenById(payload, 's7').sizeSquares).toBe(1);
    });

    it('derives faction (pc / enemy / boss / npc)', () => {
        const state = battleState([
            participant('f1', 'PC Guy'),
            participant('f2', 'Orc Warband', { isEnemy: true }),
            participant('f3', 'Boss Man', { isEnemy: true, unitTier: 'boss' }),
            participant('f4', 'Hero NPC', { unitTier: 'heroic' }),
            participant('f5', 'Grunt Guard', { unitTier: 'grunt' }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'f1').faction).toBe('pc');
        expect(tokenById(payload, 'f2').faction).toBe('enemy');
        expect(tokenById(payload, 'f3').faction).toBe('boss');
        expect(tokenById(payload, 'f4').faction).toBe('npc');
        expect(tokenById(payload, 'f5').faction).toBe('npc');
    });

    it('carries hp, hpRatio and isDowned (hp <= 0)', () => {
        const state = battleState([
            participant('h1', 'Wounded Guy', { hp: 5, maxHp: 10 }),
            participant('h2', 'Downed Guy', { hp: 0, maxHp: 10 }),
            participant('h3', 'Dead Guy', { hp: -3, maxHp: 10 }),
            participant('h4', 'Zero Max', { hp: 0, maxHp: 0 }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'h1')).toMatchObject({ hp: 5, maxHp: 10, hpRatio: 0.5, isDowned: false });
        expect(tokenById(payload, 'h2')).toMatchObject({ hp: 0, maxHp: 10, hpRatio: 0, isDowned: true });
        expect(tokenById(payload, 'h3')).toMatchObject({ isDowned: true });
        expect(tokenById(payload, 'h4')).toMatchObject({ hpRatio: 0, isDowned: true });
    });

    it('marks the active turn from turnOrder and guards the LAIR placeholder', () => {
        const state = battleState(
            [participant('t1', 'First'), participant('t2', 'Second')],
            { turnOrder: ['t1', 't2'], currentTurnIndex: 1 },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.activeTokenId).toBe('t2');
        expect(tokenById(payload, 't2').isActiveTurn).toBe(true);
        expect(tokenById(payload, 't1').isActiveTurn).toBe(false);

        const lair = battleState([participant('t1', 'First')], { turnOrder: ['LAIR'] });
        const lairPayload = buildDiscordBattleMapPayload(lair, { encounterId: 'e' });
        expect(lairPayload.activeTokenId).toBeUndefined();
        expect(lairPayload.tokens.every((t) => !t.isActiveTurn)).toBe(true);
    });

    it('mirrors conditions as string[]', () => {
        const state = battleState([
            participant('c1', 'Burned Guy', {
                conditions: [
                    { id: 'cond-1', type: ConditionType.BURNING, durationType: DurationType.ROUNDS, duration: 2 },
                ],
            }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'c1').conditions).toEqual(['burning']);
    });
});
// ============================================================================
// SPOILER SAFETY
// ============================================================================

describe('BM-A2: spoiler safety', () => {
    it('omits concealed enemies from tokens AND the embed legend', () => {
        const state = battleState([
            participant('e-hidden', 'Ambusher X', {
                isEnemy: true,
                presenceConcealed: true,
                position: { x: 1, y: 1 },
            }),
            participant('e-shown', 'Goblin Scout', { isEnemy: true, position: { x: 2, y: 1 } }),
            participant('pc-1', 'Kinu', { position: { x: 0, y: 0 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.tokens.map((t) => t.id)).toEqual(['e-shown', 'pc-1']);
        expect(payload.embed.description).toContain('Goblin Scout');
        expect(payload.embed.description).not.toContain('Ambusher X');
    });

    it('keeps concealed non-enemies and revealed enemies visible', () => {
        const state = battleState([
            participant('pc-h', 'Sneaky PC', { presenceConcealed: true, position: { x: 0, y: 0 } }),
            participant('e-h', 'Loud Enemy', { isEnemy: true, position: { x: 1, y: 0 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.tokens.map((t) => t.id)).toEqual(['pc-h', 'e-h']);
    });

    it('never names a concealed active token in the turn indicator', () => {
        const state = battleState(
            [
                participant('e-hidden', 'Ambusher X', { isEnemy: true, presenceConcealed: true }),
                participant('pc-1', 'Kinu'),
            ],
            { turnOrder: ['e-hidden', 'pc-1'], currentTurnIndex: 0 },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.embed.description).toContain('no visible combatant holds the turn');
        expect(payload.embed.description).not.toContain('Ambusher X');
    });
});

// ============================================================================
// TERRAIN + PROPS
// ============================================================================

describe('BM-A2: terrain + props parsing', () => {
    it('parses terrain "x,y" cells, skips malformed, filters to the viewport', () => {
        const state = battleState(
            [
                participant('a', 'Token A', { position: { x: 3, y: 4 } }),
                participant('b', 'Token B', { position: { x: 5, y: 6 } }),
            ],
            {
                terrain: {
                    obstacles: ['3,4', '20,20', 'bad', '7', '', '40,40'],
                    difficultTerrain: ['4,5'],
                    water: ['5,6'],
                },
            },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        // Viewport: content 3..40 x 4..40 clamped to 30 -> x 3..32, y 4..33.
        // '40,40' lands outside the clamped viewport; '20,20' stays inside.
        expect(payload.grid).toMatchObject({ minX: 3, maxX: 32, minY: 4, maxY: 33 });
        expect(payload.terrain.obstacles).toEqual([{ x: 3, y: 4 }, { x: 20, y: 20 }]);
        expect(payload.terrain.difficultTerrain).toEqual([{ x: 4, y: 5 }]);
        expect(payload.terrain.water).toEqual([{ x: 5, y: 6 }]);
    });

    it('parses props with cover default, hp/maxHp, and filters out-of-viewport', () => {
        const state = battleState(
            [
                participant('a', 'Token A', { position: { x: 3, y: 4 } }),
                participant('b', 'Token B', { position: { x: 5, y: 6 } }),
            ],
            {
                props: [
                    { id: 'p1', position: '5,6', label: 'Barrel', propType: 'cover', cover: 'low', hp: 5, currentHp: 2 },
                    { id: 'p2', position: '40,40', label: 'Tree', propType: 'structure' },
                    { id: 'p3', position: 'bad', label: 'Ghost', propType: 'hazard' },
                    { id: 'p4', position: '3,4', label: 'Crate', propType: 'interactive' },
                ],
            },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.props).toEqual([
            { id: 'p1', x: 5, y: 6, label: 'Barrel', propType: 'cover', cover: 'low', hp: 2, maxHp: 5 },
            { id: 'p4', x: 3, y: 4, label: 'Crate', propType: 'interactive', cover: 'none' },
        ]);
    });
});

// ============================================================================
// VIEWPORT
// ============================================================================

describe('BM-A2: viewport', () => {
    it('clamps tiny content up to the 8x8 minimum', () => {
        const state = battleState([
            participant('a', 'Token A', { position: { x: 0, y: 0 } }),
            participant('b', 'Token B', { position: { x: 1, y: 1 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toEqual({
            minX: 0,
            maxX: 7,
            minY: 0,
            maxY: 7,
            width: 8,
            height: 8,
            cellFeet: 5,
        });
    });

    it('clamps huge content down to the 30x30 maximum', () => {
        const state = battleState([
            participant('a', 'Token A', { position: { x: 0, y: 0 } }),
            participant('b', 'Token B', { position: { x: 40, y: 40 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toMatchObject({ minX: 0, maxX: 29, minY: 0, maxY: 29, width: 30, height: 30 });
    });

    it('stays tight around content instead of the default 0-100 gridBounds', () => {
        const state = battleState([participant('a', 'Token A', { position: { x: 50, y: 50 } })], {
            gridBounds: { minX: 0, maxX: 100, minY: 0, maxY: 100 },
        });
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toMatchObject({ minX: 50, width: 8 });
    });

    it('falls back to gridBounds when there is no content, and lets content win over stray bounds', () => {
        const empty = battleState([], {
            gridBounds: { minX: 5, maxX: 25, minY: 5, maxY: 25 },
        });
        const emptyPayload = buildDiscordBattleMapPayload(empty, { encounterId: 'e' });
        expect(emptyPayload.grid).toMatchObject({ minX: 5, maxX: 25, minY: 5, maxY: 25, width: 21, height: 21 });

        const stray = battleState([participant('a', 'Token A', { position: { x: 150, y: 150 } })], {
            gridBounds: { minX: 0, maxX: 100, minY: 0, maxY: 100 },
        });
        const strayPayload = buildDiscordBattleMapPayload(stray, { encounterId: 'e' });
        expect(strayPayload.grid).toMatchObject({ minX: 150, width: 8 });
    });

    it('anchors at the origin when there is neither content nor bounds', () => {
        const payload = buildDiscordBattleMapPayload(battleState(), { encounterId: 'e' });
        expect(payload.grid).toMatchObject({ minX: 0, maxX: 7, minY: 0, maxY: 7 });
    });
});

// ============================================================================
// EMBED + COMPONENTS
// ============================================================================

describe('BM-A2: embed + components', () => {
    it('titles by round, colors by status, and stamps background + grid in the footer', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 0, y: 0 } })], {
            round: 3,
            mapBackground: { source: 'module', url: 'https://cdn/x.png', version: 3 },
        });
        const active = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(active.embed.title).toBe('⚔️ Battle Map — Round 3');
        expect(active.embed.color).toBe(DISCORD_BATTLEMAP_COLORS.active);
        expect(active.embed.image).toEqual({ url: 'attachment://battlemap.png' });
        expect(active.embed.footer.text).toContain('background: module (v3)');
        expect(active.embed.footer.text).toContain('8×8 grid');

        const paused = buildDiscordBattleMapPayload(state, { encounterId: 'e', status: 'paused' });
        expect(paused.embed.color).toBe(DISCORD_BATTLEMAP_COLORS.paused);
        const completed = buildDiscordBattleMapPayload(state, { encounterId: 'e', status: 'completed' });
        expect(completed.embed.color).toBe(DISCORD_BATTLEMAP_COLORS.completed);
    });

    it('shows the turn indicator and expands the legend only when showLegend', () => {
        const state = battleState([
            participant('a', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('b', 'Goblin Scout', {
                isEnemy: true,
                size: 'large',
                hp: 0,
                position: { x: 1, y: 0 },
                conditions: [
                    { id: 'cond-1', type: ConditionType.BURNING, durationType: DurationType.ROUNDS, duration: 2 },
                ],
            }),
        ]);
        const compact = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(compact.embed.description).toContain('**Kinu** (KI) to act');
        expect(compact.embed.description).toContain('`GS` Goblin Scout — 0/10 HP');
        expect(compact.embed.description).not.toContain('Burning');
        expect(compact.embed.description).not.toContain('DOWNED');
        expect(compact.embed.description).not.toContain('[enemy]');

        const expanded = buildDiscordBattleMapPayload(state, { encounterId: 'e', showLegend: true });
        expect(expanded.embed.description).toContain('[enemy]');
        expect(expanded.embed.description).toContain('DOWNED');
        expect(expanded.embed.description).toContain('Burning');
        expect(expanded.embed.description).toContain('2×2');
    });

    it('builds one action row with 3 unique custom_id buttons and no Private Copy', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 0, y: 0 } })]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1' });
        expect(payload.components).toHaveLength(1);
        const buttons = payload.components[0].components;
        expect(buttons.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc-1:refresh',
            'lyrian_map:enc-1:regen',
            'lyrian_map:enc-1:legend',
        ]);
        expect(new Set(buttons.map((b) => b.custom_id)).size).toBe(3);
        // Chunk P6 validator: the row must pass uniqueness + budgets.
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
        const json = JSON.stringify(payload.components);
        expect(json).not.toMatch(/private/i);
        expect(json).not.toMatch(/copy/i);
        expect(buttons.map((b) => b.style)).toEqual([2, 2, 2]);
        expect(buttons.map((b) => b.emoji?.name)).toEqual(['🔄', '🎨', '📋']);
        expect(buttons.map((b) => b.label)).toEqual(['Refresh', 'New Map', 'Legend']);
    });

    it('keeps colon-bearing encounter ids unique through the buttons', () => {
        const payload = buildDiscordBattleMapPayload(battleState(), { encounterId: 'enc:a:b' });
        expect(payload.components[0].components.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc:a:b:refresh',
            'lyrian_map:enc:a:b:regen',
            'lyrian_map:enc:a:b:legend',
        ]);
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
    });

    it('throws RangeError at build time when the encounter id overflows the cap', () => {
        expect(() =>
            buildDiscordBattleMapPayload(battleState(), { encounterId: 'x'.repeat(82) }),
        ).toThrow(RangeError);
    });
});

// ============================================================================
// BACKGROUND
// ============================================================================

describe('BM-A2: background', () => {
    it('propagates module and generated backgrounds with their version', () => {
        const moduleState = battleState([], {
            mapBackground: {
                source: 'module',
                url: 'https://cdn.lyrian/maps/fort-caen.png',
                assetId: 'asset-fort-caen',
                prompt: 'a stone fort',
                biome: 'cave',
                seed: '42',
                version: 3,
            },
        });
        expect(buildDiscordBattleMapPayload(moduleState).background).toEqual({
            source: 'module',
            url: 'https://cdn.lyrian/maps/fort-caen.png',
            assetId: 'asset-fort-caen',
            prompt: 'a stone fort',
            biome: 'cave',
            seed: '42',
            version: 3,
        });

        const generatedState = battleState([], {
            mapBackground: { source: 'generated', prompt: 'misty bog', version: 2 },
        });
        expect(buildDiscordBattleMapPayload(generatedState).background).toEqual({
            source: 'generated',
            prompt: 'misty bog',
            version: 2,
        });
    });

    it('defaults to procedural v1 and backfills a missing version', () => {
        expect(buildDiscordBattleMapPayload(battleState()).background).toEqual({
            source: 'procedural',
            version: 1,
        });
        const legacyRow = battleState([], {
            mapBackground: { source: 'procedural', biome: 'boreal' } as DiscordBattleMapState['mapBackground'],
        });
        expect(buildDiscordBattleMapPayload(legacyRow).background).toEqual({
            source: 'procedural',
            biome: 'boreal',
            version: 1,
        });
    });
});

// ============================================================================
// PAYLOAD META + PURITY + VISUAL OVERRIDES
// ============================================================================

describe('BM-A2: payload meta, purity, visuals', () => {
    it('propagates encounterId/round/status and omits activeTokenId when none', () => {
        const state = battleState([participant('a', 'Kinu')], { round: 5 });
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-9' });
        expect(payload.version).toBe(1);
        expect(payload.encounterId).toBe('enc-9');
        expect(payload.round).toBe(5);
        expect(payload.status).toBe('active');
        const completed = buildDiscordBattleMapPayload(state, { encounterId: 'enc-9', status: 'completed' });
        expect(completed.status).toBe('completed');

        const empty = buildDiscordBattleMapPayload(battleState(), { encounterId: 'enc-9' });
        expect('activeTokenId' in empty).toBe(false);
    });

    it('is deterministic and does not mutate its input', () => {
        const state = battleState([
            participant('a', 'Goblin', { position: { x: 0, y: 0 }, isEnemy: true }),
            participant('b', 'Kinu', { position: { x: 1, y: 0 } }),
        ], { terrain: { obstacles: ['0,0'] } });
        const before = JSON.stringify(state);
        const first = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        const second = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(JSON.stringify(first)).toBe(JSON.stringify(second));
        expect(JSON.stringify(state)).toBe(before);
    });

    it('carries token visuals from the token and lets options override', () => {
        const state = battleState([
            participant('own', 'Haldren', {
                position: { x: 0, y: 0 },
                tokenImageUrl: 'https://img/h.png',
                tokenColor: '#ff0000',
                ownerDiscordId: '111',
            }),
            participant('ovr', 'Kinu', { position: { x: 1, y: 0 }, tokenLabel: 'OWN' }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e',
            tokenVisuals: {
                ovr: {
                    tokenImageUrl: 'https://img/k.png',
                    tokenColor: '#3b82f6',
                    tokenLabel: 'OV',
                    ownerDiscordId: '999',
                },
            },
        });
        const own = tokenById(payload, 'own');
        expect(own.tokenImageUrl).toBe('https://img/h.png');
        expect(own.tokenColor).toBe('#ff0000');
        expect(own.ownerDiscordId).toBe('111');
        expect(own.shortLabel).toBe('HA');

        const overridden = tokenById(payload, 'ovr');
        // The override wins over the token's own label.
        expect(overridden.shortLabel).toBe('OV');
        expect(overridden.tokenImageUrl).toBe('https://img/k.png');
        expect(overridden.tokenColor).toBe('#3b82f6');
        expect(overridden.ownerDiscordId).toBe('999');
    });
});