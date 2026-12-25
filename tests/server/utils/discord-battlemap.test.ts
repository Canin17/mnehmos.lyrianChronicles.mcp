/**
 * Chunk BM-A2 — pure Discord battle map payload builder: contract tests.
 * Covers customId round-trip (colon-bearing encounter ids + the 100-char
 * cap), auto-disambiguated shortLabels (G1/G2/G3), multi-tile footprints
 * (large=2, huge=3, gargantuan=4), concealed-enemy spoiler hiding,
 * terrain/prop "x,y" parsing, viewport clamping (8..30), unique custom_ids
 * across all buttons, background propagation, and the embed/legend shape.
 * BM-A6 adds multi-square footprint viewport coverage, the centerViewport
 * option, and the tokenLayout contract + per-token centerX/centerY.
 */
import { describe, it, expect } from 'vitest';
import {
    buildDiscordBattleMapPayload,
    encodeBattleMapCustomId,
    parseBattleMapCustomId,
    isDiscordBattleMapAction,
    computeHealthBand,
    computeDiscordShortLabels,
    resolveDiscordCover,
    DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX,
    DISCORD_BATTLEMAP_ACTIONS,
    DISCORD_BATTLEMAP_INSPECT_ACTION,
    DISCORD_BATTLEMAP_COLORS,
    type DiscordBattleMapAction,
    type DiscordBattleMapParticipant,
    type DiscordBattleMapPayload,
    type DiscordBattleMapState,
    type DiscordBattleMapToken,
    type DiscordBattleMapButton,
    type DiscordBattleMapSelectMenu,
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
    it('encodes lyrian_map customIds for the button actions', () => {
        expect(DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX).toBe('lyrian_map');
        // BM-A5 dropped the New Map/regen button from the row.
        expect(DISCORD_BATTLEMAP_ACTIONS).toEqual(['refresh', 'legend']);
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
        // BM-A5 dropped the regen button — 'regen' left the vocabulary.
        expect(isDiscordBattleMapAction('regen')).toBe(false);
        expect(isDiscordBattleMapAction('legend')).toBe(true);
        // BM-A4: the inspector select's action joins the vocabulary (it is
        // a custom_id action, NOT a button — the button row is unchanged).
        expect(isDiscordBattleMapAction('inspect')).toBe(true);
        expect(DISCORD_BATTLEMAP_INSPECT_ACTION).toBe('inspect');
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
        // The payload field follows the same rule: a concealed holder's id
        // never surfaces as activeTokenId (the D1 tracker's visible-set rule).
        expect(payload.activeTokenId).toBeUndefined();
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

    it('builds the inspector select row above 2 unique custom_id buttons, no Private Copy', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 0, y: 0 } })]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1' });
        expect(payload.components).toHaveLength(2);
        // Row 0: the BM-A4 token-inspector string select (ABOVE the buttons).
        const inspector = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(inspector.type).toBe(3);
        expect(inspector.custom_id).toBe('lyrian_map:enc-1:inspect');
        expect(inspector.min_values).toBe(1);
        expect(inspector.max_values).toBe(1);
        expect(inspector.options.map((o) => o.value)).toEqual(['a']);
        // Row 1: the map buttons (BM-A5 dropped the New Map button).
        const buttons = payload.components[1].components as DiscordBattleMapButton[];
        expect(buttons.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc-1:refresh',
            'lyrian_map:enc-1:legend',
        ]);
        expect(new Set(buttons.map((b) => b.custom_id)).size).toBe(2);
        // Chunk P6 validator: BOTH rows must pass uniqueness + budgets.
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
        const json = JSON.stringify(payload.components);
        expect(json).not.toMatch(/private/i);
        expect(json).not.toMatch(/copy/i);
        expect(buttons.map((b) => b.style)).toEqual([2, 2]);
        expect(buttons.map((b) => b.emoji?.name)).toEqual(['🔄', '📋']);
        expect(buttons.map((b) => b.label)).toEqual(['Refresh', 'Legend']);
    });

    it('omits the inspector row entirely when there are no visible tokens (B1)', () => {
        // Zero visible tokens: the select's options would be empty and the
        // consumer mirror pins options min(1) -> the whole payload rejected.
        const payload = buildDiscordBattleMapPayload(battleState(), { encounterId: 'enc-0' });
        expect(payload.tokens).toHaveLength(0);
        expect(payload.components).toHaveLength(1);
        const buttons = payload.components[0].components as DiscordBattleMapButton[];
        expect(buttons.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc-0:refresh',
            'lyrian_map:enc-0:legend',
        ]);
        expect(buttons.every((b) => b.type === 2)).toBe(true);
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
    });

    it('emits engine-legal zero values cleanly (B3 mirror contract)', () => {
        // The engine guards token maxHp > 0 on the create tool by design,
        // but TokenSchema (hydration) and PropSchema allow 0 — the builder
        // must emit them; the mirror's .positive() pins drop with them.
        const state = battleState(
            [participant('a', 'Kinu', { position: { x: 5, y: 5 }, hp: 0, maxHp: 0 })],
            {
                props: [{ id: 'p1', position: '5,6', label: 'Shattered Crate', propType: 'interactive', hp: 0, currentHp: 0 }],
            },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        const token = tokenById(payload, 'a');
        expect(token.hp).toBe(0);
        expect(token.maxHp).toBe(0);
        expect(token.hpRatio).toBe(0);
        expect(token.isDowned).toBe(true);
        const prop = payload.props.find((p) => p.id === 'p1');
        expect(prop?.hp).toBe(0);
        expect(prop?.maxHp).toBe(0);
    });

    it('keeps colon-bearing encounter ids unique through both rows', () => {
        // B1: a zero-token payload carries ONLY the button row, so this
        // both-rows test needs a visible token to keep its intent.
        const payload = buildDiscordBattleMapPayload(battleState([participant('a', 'Kinu')]), { encounterId: 'enc:a:b' });
        expect(payload.components[1].components.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc:a:b:refresh',
            'lyrian_map:enc:a:b:legend',
        ]);
        const inspector = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(inspector.custom_id).toBe('lyrian_map:enc:a:b:inspect');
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
        // BM-A5 bumped the contract to 3 (the overlays array); BM-A4 was 2
        // (inspector row + healthBand + elevationFt); the test pins the
        // CURRENT contract version.
        expect(payload.version).toBe(3);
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
// ============================================================================
// BM-A4: HEALTH BANDS, HIDE-NPC-INFO, ELEVATION, TOKEN INSPECTOR
// ============================================================================

describe('BM-A4: qualitative health bands (computeHealthBand)', () => {
    it('bands exact hp onto the qualitative ladder', () => {
        expect(computeHealthBand(10, 10)).toBe('Healthy');
        expect(computeHealthBand(8, 10)).toBe('Healthy');   // 80%
        expect(computeHealthBand(7, 10)).toBe('Wounded');   // 70%
        expect(computeHealthBand(5, 10)).toBe('Bloodied');  // 50% (boundary)
        expect(computeHealthBand(2, 10)).toBe('Critical');  // 20%
        expect(computeHealthBand(0, 10)).toBe('Downed');
        expect(computeHealthBand(-3, 10)).toBe('Downed');
        // maxHp 0 with hp > 0: degenerate but legal — full health.
        expect(computeHealthBand(5, 0)).toBe('Healthy');
    });
});

describe('BM-A4: GM hide-NPC-info (hideNpcInfo)', () => {
    it('hides enemy exact HP behind the band; PCs keep exact HP', () => {
        const state = battleState([
            participant('pc', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('e', 'Goblin Warrior', { isEnemy: true, hp: 5, maxHp: 10, position: { x: 1, y: 0 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e', hideNpcInfo: true });
        const pc = tokenById(payload, 'pc');
        // PCs ALWAYS show exact HP.
        expect(pc.hp).toBe(10);
        expect(pc.healthBand).toBeUndefined();
        const enemy = tokenById(payload, 'e');
        // Hidden enemies expose the band INSTEAD of the exact numbers.
        expect(enemy.healthBand).toBe('Bloodied');
        expect(enemy.hp).toBeUndefined();
        expect(enemy.maxHp).toBeUndefined();
        expect(enemy.hpRatio).toBeUndefined();
        // The boolean state stays (the renderer badges DOWNED).
        expect(enemy.isDowned).toBe(false);
    });

    it('hideNpcInfo false shows exact HP for everyone; revealStats opts a token back in', () => {
        const state = battleState([
            participant('e', 'Goblin Warrior', { isEnemy: true, hp: 5, maxHp: 10 }),
            participant('r', 'Orc Captain', { isEnemy: true, hp: 5, maxHp: 10, revealStats: true }),
        ]);
        const shown = buildDiscordBattleMapPayload(state, { encounterId: 'e', hideNpcInfo: false });
        expect(tokenById(shown, 'e').hp).toBe(5);
        expect(tokenById(shown, 'e').healthBand).toBeUndefined();

        const hidden = buildDiscordBattleMapPayload(state, { encounterId: 'e', hideNpcInfo: true });
        expect(tokenById(hidden, 'e').healthBand).toBe('Bloodied');
        // revealStats: the GM-disclosed token keeps its exact numbers.
        const revealed = tokenById(hidden, 'r');
        expect(revealed.hp).toBe(5);
        expect(revealed.healthBand).toBeUndefined();
    });

    it('the legend + select labels follow the band (never exact HP when hidden)', () => {
        const state = battleState([
            participant('e', 'Goblin Warrior', { isEnemy: true, hp: 5, maxHp: 10 }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', hideNpcInfo: true, showLegend: true,
        });
        expect(payload.embed.description).toContain('Bloodied');
        expect(payload.embed.description).not.toContain('5/10 HP');
        const select = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(select.options[0].label).toContain('Bloodied');
        expect(select.options[0].label).not.toContain('5/10');
    });

    it('assessedInfo.hp enables health bar (hpRatio + hpPercent) under hideNpcInfo without leaking raw HP', () => {
        const state = battleState([
            participant('e', 'Goblin Warrior', {
                isEnemy: true, hp: 13, maxHp: 20,
                assessedInfo: { hp: true, sources: ['Status Assessment'] },
            }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', hideNpcInfo: true, showLegend: true,
        });
        const enemy = tokenById(payload, 'e');
        expect(enemy.hp).toBeUndefined();
        expect(enemy.maxHp).toBeUndefined();
        expect(enemy.healthBand).toBeUndefined();
        expect(enemy.hpRatio).toBeCloseTo(0.65);
        expect(enemy.hpPercent).toBe(65);
        expect(payload.embed.description).toContain('~65% HP');
        expect(payload.embed.description).not.toContain('13/20');
        const select = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(select.options[0].label).toContain('~65% HP');
        expect(select.options[0].label).not.toContain('13/20');
    });
});

describe('BM-A4: elevationFt', () => {
    it('carries position.z when non-zero and omits it otherwise', () => {
        const state = battleState([
            participant('fly', 'Wind Djai', { position: { x: 0, y: 0, z: 15 } }),
            participant('ground', 'Kinu', { position: { x: 1, y: 0, z: 0 } }),
            participant('flat', 'Haldren', { position: { x: 2, y: 0 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(tokenById(payload, 'fly').elevationFt).toBe(15);
        expect(tokenById(payload, 'ground').elevationFt).toBeUndefined();
        expect(tokenById(payload, 'flat').elevationFt).toBeUndefined();
    });
});

describe('BM-A4: token inspector select menu', () => {
    it('sits above the buttons with a unique inspect custom_id and visible-token options', () => {
        const state = battleState([
            participant('a', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('e', 'Goblin Scout', { isEnemy: true, hp: 6, maxHp: 10, position: { x: 3, y: 2 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1', hideNpcInfo: true });
        expect(payload.components).toHaveLength(2);
        const inspectorRow = payload.components[0];
        const select = inspectorRow.components[0] as DiscordBattleMapSelectMenu;
        expect(select.type).toBe(3);
        expect(select.custom_id).toBe('lyrian_map:enc-1:inspect');
        expect(parseBattleMapCustomId(select.custom_id)).toEqual({ encounterId: 'enc-1', action: 'inspect' });
        expect(select.min_values).toBe(1);
        expect(select.max_values).toBe(1);
        // Options: `shortLabel — Name (Coord · Health)`, valued by token id.
        // Hidden enemies show the band in the health slot, never exact HP.
        expect(select.options.map((o) => o.value).sort()).toEqual(['a', 'e']);
        const kinu = select.options.find((o) => o.value === 'a');
        expect(kinu.label).toBe('KI — Kinu (0,0 · 10/10 HP)');
        const goblin = select.options.find((o) => o.value === 'e');
        expect(goblin.label).toBe('GS — Goblin Scout (3,2 · Wounded)');
        // Row 1 keeps the two buttons unchanged (BM-A5 dropped regen).
        const buttons = payload.components[1].components;
        expect(buttons.map((b) => b.custom_id)).toEqual([
            'lyrian_map:enc-1:refresh',
            'lyrian_map:enc-1:legend',
        ]);
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
    });

    it('never lists concealed enemies (they are out of the tokens set)', () => {
        const state = battleState([
            participant('a', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('h', 'Ambusher', { isEnemy: true, presenceConcealed: true, position: { x: 4, y: 4 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1' });
        const select = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(select.options.map((o) => o.value)).toEqual(['a']);
    });

    it('caps the options at 25 (the Discord select budget)', () => {
        const participants = Array.from({ length: 30 }, (_, index) =>
            participant(`t${index}`, `Token ${index}`, { position: { x: index % 30, y: 0 } }),
        );
        const payload = buildDiscordBattleMapPayload(battleState(participants), { encounterId: 'enc-1' });
        const select = payload.components[0].components[0] as DiscordBattleMapSelectMenu;
        expect(select.options).toHaveLength(25);
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
    });
});

describe('BM-A4: inspect helpers', () => {
    it('computeDiscordShortLabels gives concealed tokens base labels without shifting the visible pool', () => {
        const state = battleState([
            participant('a', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('g1', 'Goblin', { isEnemy: true }),
            participant('g2', 'Goblin', { isEnemy: true }),
            participant('h', 'Ambush Hacker', { isEnemy: true, presenceConcealed: true, tokenLabel: 'AH' }),
        ]);
        const labels = computeDiscordShortLabels(state);
        // The visible pool keeps its disambiguation (G1/G2).
        expect(labels.get('g1')).toBe('G1');
        expect(labels.get('g2')).toBe('G2');
        expect(labels.get('a')).toBe('KI');
        // The concealed token gets its base label, outside the numbering.
        expect(labels.get('h')).toBe('AH');
    });

    it('resolveDiscordCover takes the strongest prop cover on the square (legacy normalized)', () => {
        const state = battleState(
            [participant('a', 'Kinu', { position: { x: 2, y: 2 } })],
            {
                props: [
                    { id: 'p1', position: '2,2', label: 'Sandbag', propType: 'cover', cover: 'low' },
                    { id: 'p2', position: '2,2', label: 'Broken Wall', propType: 'structure', cover: 'three_quarter' },
                    { id: 'p3', position: '9,9', label: 'Elsewhere', propType: 'cover', cover: 'full' },
                ],
            },
        );
        // three_quarter (legacy high) beats low on the token's square.
        expect(resolveDiscordCover(state, 2, 2)).toBe('high');
        // No props on the square: none.
        expect(resolveDiscordCover(state, 5, 5)).toBe('none');
    });
});

// ============================================================================
// BM-A5: SEMI-TRANSPARENT OVERLAYS
// ============================================================================

describe('BM-A5: battle map overlays', () => {
    it('emits overlays with normalized {x,y} tiles, viewport-filtered', () => {
        // Viewport: the single token at (10,10) is the only content -> tight
        // 10..10 clamped to the 8-cell min span -> 10..17 per axis. The
        // '40,40' string tile falls outside and is filtered.
        const state = battleState([participant('a', 'Kinu', { position: { x: 10, y: 10 } })], {
            overlays: [{
                id: 'fire',
                label: 'Fireball',
                color: '#ef4444',
                opacity: 0.4,
                kind: 'aoe',
                // Mixed forms: {x,y} objects + "x,y" strings (the schema union).
                tiles: [{ x: 10, y: 10 }, { x: 11, y: 10 }, '12,11', '40,40'],
            }],
        });
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1' });
        expect(payload.overlays).toEqual([{
            id: 'fire',
            label: 'Fireball',
            color: '#ef4444',
            opacity: 0.4,
            kind: 'aoe',
            tiles: [{ x: 10, y: 10 }, { x: 11, y: 10 }, { x: 12, y: 11 }],
        }]);
    });

    it('omits overlays with no tile inside the viewport; empty array when none declared', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 10, y: 10 } })], {
            overlays: [{ id: 'far', color: '#22c55e', opacity: 0.2, tiles: ['40,40'] }],
        });
        expect(buildDiscordBattleMapPayload(state).overlays).toEqual([]);
        // No overlays declared at all: the payload still carries the array.
        expect(buildDiscordBattleMapPayload(battleState()).overlays).toEqual([]);
    });

    it('omits label/kind when the overlay carries none', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 10, y: 10 } })], {
            overlays: [{ id: 'plain', color: '#22c55e', opacity: 0.8, tiles: [{ x: 10, y: 10 }] }],
        });
        const overlay = buildDiscordBattleMapPayload(state).overlays[0];
        expect(overlay).toEqual({ id: 'plain', color: '#22c55e', opacity: 0.8, tiles: [{ x: 10, y: 10 }] });
        expect('label' in overlay).toBe(false);
        expect('kind' in overlay).toBe(false);
    });

    it('emits turnOrder: visible token IDs in initiative order (concealed + LAIR omitted)', () => {
        const state = battleState([
            participant('a', 'Kinu'),
            participant('e', 'Goblin Scout', { isEnemy: true }),
            participant('h', 'Ambusher', { isEnemy: true, presenceConcealed: true }),
        ], { turnOrder: ['e', 'a', 'h', 'LAIR'] });
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'enc-1' });
        // Initiative order preserved; the concealed enemy + LAIR drop out
        // (LAIR is never a participant id, so the visible-set check owns it).
        expect(payload.turnOrder).toEqual(['e', 'a']);
        // Empty visible order -> the key is omitted (the activeTokenId rule).
        const none = buildDiscordBattleMapPayload(battleState([], { turnOrder: [] }), { encounterId: 'enc-1' });
        expect('turnOrder' in none).toBe(false);
    });
});

// ============================================================================
// BM-A6: TOKEN FOOTPRINTS, CENTERED VIEWPORTS, TOKEN LAYOUT CONTRACT
// ============================================================================

describe('BM-A6: multi-square footprints in the viewport', () => {
    it('never clips a 3x3 token — the footprint cells extend the viewport', () => {
        // The huge token occupies (28..30, 28..30). The neighbor keeps the
        // span at the 8-cell floor, so the footprint corner is the ONLY
        // thing that can extend the viewport — the old top-left-only
        // collectPoints clipped the token at 28.
        const state = battleState([
            participant('pc', 'Kinu', { position: { x: 21, y: 21 } }),
            participant('ogre', 'Ogre', { size: 'huge', position: { x: 28, y: 28 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toMatchObject({
            minX: 21, minY: 21, maxX: 30, maxY: 30, width: 10, height: 10,
        });
    });

    it('a 2x2 token expands a tight viewport by one cell on each axis', () => {
        const state = battleState([
            participant('pc', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('ogre', 'Ogre', { size: 'large', position: { x: 7, y: 7 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        // Without the footprint the tight viewport is the 8x8 floor 0..7;
        // the large token's (7..8) cells extend it to 0..8 per axis.
        expect(payload.grid).toMatchObject({
            minX: 0, minY: 0, maxX: 8, maxY: 8, width: 9, height: 9,
        });
    });
});

describe('BM-A6: unpositioned tokens in the viewport', () => {
    it('counts an unpositioned token at its (0,0) anchor — the viewport never clips it', () => {
        // The tokens array anchors position-less participants at (0,0) and
        // the renderer clips off-canvas tokens, yet collectPoints skipped
        // them — a distant positioned pair could pull the tight viewport
        // away from the origin. The neighbor token keeps the span at the
        // 8-cell floor so the origin is the ONLY extender.
        const state = battleState([
            participant('ghost', 'Unpositioned'),
            participant('pc', 'Kinu', { position: { x: 20, y: 20 } }),
            participant('ally', 'Ally', { position: { x: 21, y: 20 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid.minX).toBeLessThanOrEqual(0);
        expect(payload.grid.minY).toBeLessThanOrEqual(0);
        // Semantics preserved: the unpositioned token still renders at
        // (0,0) in the tokens array (the legend lists it either way).
        const ghost = tokenById(payload, 'ghost');
        expect(ghost.x).toBe(0);
        expect(ghost.y).toBe(0);
    });
});

describe('BM-A6: centerViewport', () => {
    it('centers small content instead of pinning it to the top-left corner', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 50, y: 50 } })]);
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', centerViewport: true,
        });
        // 8-cell viewport centered on the token: 47..54 per axis.
        expect(payload.grid).toEqual({
            minX: 47, maxX: 54, minY: 47, maxY: 54, width: 8, height: 8, cellFeet: 5,
        });
    });

    it('stays within gridBounds when the bounds fit the min span', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 50, y: 50 } })], {
            gridBounds: { minX: 48, maxX: 60, minY: 0, maxY: 100 },
        });
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', centerViewport: true,
        });
        // Centered 47..54 pokes below bounds.minX 48 -> shifted to 48..55.
        // The Y axis (bounds 0..100) stays centered at 47..54.
        expect(payload.grid).toMatchObject({ minX: 48, maxX: 55, minY: 47, maxY: 54 });
    });

    it('keeps the window on wholly-outside content instead of shifting back inside stray bounds (E5)', () => {
        // Content (12,12) is wholly outside bounds 0..11: the content/bounds
        // rule wins — the centered window stays on the content (evenly
        // padded 9..16), never shifting back inside the stray bounds
        // (the buggy 4..11 window that stranded the token off-canvas).
        const state = battleState([participant('a', 'Kinu', { position: { x: 12, y: 12 } })], {
            gridBounds: { minX: 0, maxX: 11, minY: 0, maxY: 11 },
        });
        const payload = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', centerViewport: true,
        });
        expect(payload.grid).toEqual({
            minX: 9, maxX: 16, minY: 9, maxY: 16, width: 8, height: 8, cellFeet: 5,
        });
    });

    it('defaults to the low-anchored expansion (centerViewport omitted)', () => {
        const state = battleState([participant('a', 'Kinu', { position: { x: 50, y: 50 } })]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toMatchObject({ minX: 50, maxX: 57, minY: 50, maxY: 57 });
    });
});

describe('BM-A6: tokenLayout contract + token centers', () => {
    it('emits the layout contract and exact cell-space token centers', () => {
        const state = battleState([
            participant('a', 'Kinu', { position: { x: 0, y: 0 } }),
            participant('b', 'Ogre', { size: 'large', position: { x: 5, y: 7 } }),
        ]);
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        // Additive within v3 — consumers validate z.union([1,2,3]).
        expect(payload.version).toBe(3);
        expect(payload.tokenLayout).toEqual({
            anchor: 'top_left',
            align: 'center',
            fitToCell: true,
            fillRatio: 0.86,
            viewportCentered: false,
        });
        // 1x1 token: center = anchor + 0.5. Large (2x2): anchor + 1.
        const a = tokenById(payload, 'a');
        expect(a.centerX).toBe(0.5);
        expect(a.centerY).toBe(0.5);
        const b = tokenById(payload, 'b');
        expect(b.centerX).toBe(6);
        expect(b.centerY).toBe(8);

        const centered = buildDiscordBattleMapPayload(state, {
            encounterId: 'e', centerViewport: true,
        });
        expect(centered.tokenLayout.viewportCentered).toBe(true);
    });
});


// ============================================================================
// audit A1 (cycle 20261224-1518 perf-resources): computeGrid's min/max is a
// single loop, so a 160k-cell terrain no longer blows the V8 spread-arg limit.
// ============================================================================
describe('audit A1: huge terrain past the V8 spread-arg limit', () => {
    it('builds a 160k-cell terrain payload without RangeError', () => {
        const obstacles: string[] = [];
        for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) obstacles.push(`${x},${y}`);
        expect(obstacles).toHaveLength(160000);
        const state = battleState(
            [participant('hero', 'Hero')],
            { terrain: { obstacles, difficultTerrain: [], water: [] } },
        );
        const payload = buildDiscordBattleMapPayload(state, { encounterId: 'e' });
        expect(payload.grid).toBeDefined();
        expect(payload.tokens).toHaveLength(1);
    });
});
