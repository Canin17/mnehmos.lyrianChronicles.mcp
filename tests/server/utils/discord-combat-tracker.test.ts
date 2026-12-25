/**
 * Chunk D1 — pure Discord combat tracker payload builder: contract tests.
 * Covers customId round-trip (colon-bearing encounter ids + the 100-char
 * cap), engine-authoritative initiative order + the defensive tail, the
 * ▶ active-turn marker (incl. the LAIR/concealed-holder guards),
 * hideNpcInfo true vs false + revealStats, concealed-enemy spoiler hiding,
 * Lyrian-only AP/RP, merged prettified condition tags, unique custom_ids
 * across the button row, and the Discord 1024/4096 (field/description)
 * length clamps + the 25-field cap.
 */
import { describe, it, expect } from 'vitest';
import {
    buildDiscordTrackerPayload,
    encodeTrackerCustomId,
    parseTrackerCustomId,
    isDiscordTrackerAction,
    DISCORD_TRACKER_PREFIX,
    DISCORD_TRACKER_ACTIONS,
    DISCORD_TRACKER_COLOR,
    type DiscordTrackerAction,
    type DiscordTrackerPayload,
    type DiscordTrackerCombatant,
    type DiscordTrackerButton,
} from '../../../src/server/utils/discord-combat-tracker.js';
import { assertUniqueDiscordCustomIds } from '../../../src/server/utils/discord-components.js';
import { ConditionType, DurationType } from '../../../src/engine/combat/conditions.js';
import type { CombatState, CombatParticipant } from '../../../src/engine/combat/engine.js';

function participant(
    id: string,
    name: string,
    overrides: Partial<CombatParticipant> = {},
): CombatParticipant {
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

function trackerState(
    participants: CombatParticipant[] = [],
    overrides: Partial<CombatState> = {},
): CombatState {
    return {
        participants,
        turnOrder: participants.map((p) => p.id),
        currentTurnIndex: 0,
        round: 1,
        ...overrides,
    };
}

function rowById(
    payload: DiscordTrackerPayload,
    id: string,
): DiscordTrackerCombatant {
    const row = payload.combatants.find((c) => c.id === id);
    if (!row) throw new Error(`combatant ${id} missing from payload`);
    return row;
}

// ============================================================================
// CUSTOM ID
// ============================================================================

describe('Chunk D1: tracker customId', () => {
    it('encodes lyrian_tracker customIds for all three actions', () => {
        expect(DISCORD_TRACKER_PREFIX).toBe('lyrian_tracker');
        expect(DISCORD_TRACKER_ACTIONS).toEqual(['refresh', 'next_turn', 'map']);
        for (const action of DISCORD_TRACKER_ACTIONS) {
            const id = encodeTrackerCustomId('enc-1', action);
            expect(id).toBe(`lyrian_tracker:enc-1:${action}`);
            expect(parseTrackerCustomId(id)).toEqual({ encounterId: 'enc-1', action });
        }
    });

    it('round-trips colon-bearing encounter ids (tail-based parse)', () => {
        const id = encodeTrackerCustomId('enc:a:b:c', 'next_turn');
        expect(id).toBe('lyrian_tracker:enc:a:b:c:next_turn');
        expect(parseTrackerCustomId(id)).toEqual({
            encounterId: 'enc:a:b:c',
            action: 'next_turn',
        });
        // An encounter id that itself looks like an action segment:
        const nested = encodeTrackerCustomId('enc:refresh', 'map');
        expect(parseTrackerCustomId(nested)).toEqual({
            encounterId: 'enc:refresh',
            action: 'map',
        });
    });

    it('enforces the 100-char customId cap (77-char id fits, 78 throws)', () => {
        // 'lyrian_tracker:' (15) + 77 + ':' (1) + 'refresh' (7) = exactly 100.
        expect(encodeTrackerCustomId('x'.repeat(77), 'refresh')).toHaveLength(100);
        expect(() => encodeTrackerCustomId('x'.repeat(78), 'refresh')).toThrow(RangeError);
    });

    it('parses malformed customIds to null', () => {
        expect(parseTrackerCustomId('lyrian_tracker:enc')).toBeNull();
        expect(parseTrackerCustomId('lyrian_tracker::refresh')).toBeNull();
        expect(parseTrackerCustomId('lyrian_sheet:enc:refresh')).toBeNull();
        expect(parseTrackerCustomId('lyrian_tracker:enc:bogus')).toBeNull();
        expect(parseTrackerCustomId('enc:refresh')).toBeNull();
    });

    it('guards the action vocabulary at encode time', () => {
        expect(isDiscordTrackerAction('refresh')).toBe(true);
        expect(isDiscordTrackerAction('next_turn')).toBe(true);
        expect(isDiscordTrackerAction('map')).toBe(true);
        expect(isDiscordTrackerAction('bogus')).toBe(false);
        expect(() => encodeTrackerCustomId('e', 'bogus' as DiscordTrackerAction)).toThrow(TypeError);
        // Empty encounterId (the options default) is degenerate but legal.
        expect(encodeTrackerCustomId('', 'refresh')).toBe('lyrian_tracker::refresh');
    });
});

// ============================================================================
// INITIATIVE ORDER + ACTIVE TURN
// ============================================================================

describe('Chunk D1: initiative order + active turn', () => {
    it('follows the engine turnOrder, not the participant array order', () => {
        const state = trackerState(
            [participant('a', 'Alpha'), participant('b', 'Bravo'), participant('c', 'Charlie')],
            { turnOrder: ['b', 'a', 'c'], currentTurnIndex: 1 },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.combatants.map((c) => c.id)).toEqual(['b', 'a', 'c']);
        expect(payload.activeParticipantId).toBe('a');
        expect(rowById(payload, 'a').isActiveTurn).toBe(true);
        expect(rowById(payload, 'b').isActiveTurn).toBe(false);
    });

    it('marks the active turn with ▶ in the embed field name and the header', () => {
        const state = trackerState(
            [participant('a', 'Kinu'), participant('b', 'Goblin')],
            { currentTurnIndex: 0 },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.embed.description).toContain('🎯 Round 1 — **Kinu** to act');
        expect(payload.embed.fields[0].name).toBe('1. ▶ Kinu');
        expect(payload.embed.fields[1].name).toBe('2. Goblin');
    });

    it('guards the LAIR placeholder (no combatant holds the turn)', () => {
        const state = trackerState(
            [participant('a', 'Kinu')],
            { turnOrder: ['LAIR'] },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.activeParticipantId).toBeUndefined();
        expect(payload.combatants.every((c) => !c.isActiveTurn)).toBe(true);
        expect(payload.embed.description).toContain('no visible combatant holds the turn');
    });

    it('appends combatants missing from the turn order (initiative desc, then id)', () => {
        // Defensive tail: the engine order stays authoritative FIRST.
        const partial = trackerState(
            [participant('a', 'Alpha', { initiative: 5 }), participant('b', 'Bravo', { initiative: 20 })],
            { turnOrder: ['a'] },
        );
        expect(
            buildDiscordTrackerPayload(partial, { encounterId: 'e' }).combatants.map((c) => c.id),
        ).toEqual(['a', 'b']);

        // No order at all: pure initiative-desc sort.
        const unorded = trackerState(
            [participant('a', 'Alpha', { initiative: 5 }), participant('b', 'Bravo', { initiative: 20 })],
            { turnOrder: [] },
        );
        expect(
            buildDiscordTrackerPayload(unorded, { encounterId: 'e' }).combatants.map((c) => c.id),
        ).toEqual(['b', 'a']);
    });

    it('badges DOWNED + empties the bar at 0 HP (exact-HP rows)', () => {
        const state = trackerState([
            participant('down', 'Downed Guy', { hp: 0, maxHp: 10 }),
            participant('fine', 'Healthy Guy', { hp: 10, maxHp: 10 }),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(rowById(payload, 'down').isDowned).toBe(true);
        const downValue = payload.embed.fields[0].value;
        expect(downValue).toContain('DOWNED');
        expect(downValue).toContain('0/10');
        expect(downValue.startsWith('▱▱▱▱▱▱▱▱▱▱')).toBe(true);
        // Healthy: full bar + exact numbers, no DOWNED.
        const fineValue = payload.embed.fields[1].value;
        expect(fineValue).toContain('▰▰▰▰▰▰▰▰▰▰ 10/10');
        expect(fineValue).not.toContain('DOWNED');
    });
});

// ============================================================================
// SPOILER SAFETY
// ============================================================================

describe('Chunk D1: spoiler safety', () => {
    it('omits concealed enemies from combatants AND the embed', () => {
        const state = trackerState([
            participant('e-hidden', 'Ambusher X', { isEnemy: true, presenceConcealed: true }),
            participant('e-shown', 'Goblin Scout', { isEnemy: true }),
            participant('pc-1', 'Kinu'),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.combatants.map((c) => c.id)).toEqual(['e-shown', 'pc-1']);
        const fieldText = JSON.stringify(payload.embed);
        expect(fieldText).toContain('Goblin Scout');
        expect(fieldText).not.toContain('Ambusher X');
    });

    it('keeps concealed non-enemies and plain enemies visible', () => {
        const state = trackerState([
            participant('pc-h', 'Sneaky PC', { presenceConcealed: true }),
            participant('e-h', 'Loud Enemy', { isEnemy: true }),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.combatants.map((c) => c.id)).toEqual(['pc-h', 'e-h']);
    });

    it('never names a concealed active combatant', () => {
        const state = trackerState(
            [
                participant('e-hidden', 'Ambusher X', { isEnemy: true, presenceConcealed: true }),
                participant('pc-1', 'Kinu'),
            ],
            { turnOrder: ['e-hidden', 'pc-1'], currentTurnIndex: 0 },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.activeParticipantId).toBeUndefined();
        expect(payload.embed.description).toContain('no visible combatant holds the turn');
        expect(payload.embed.description).not.toContain('Ambusher X');
    });
});

// ============================================================================
// HP DISPLAY: hideNpcInfo
// ============================================================================

describe('Chunk D1: hideNpcInfo', () => {
    it('hides enemy exact HP behind the band; PCs keep exact HP', () => {
        const state = trackerState([
            participant('pc', 'Kinu', { hp: 8, maxHp: 10 }),
            participant('e', 'Goblin Warrior', { isEnemy: true, hp: 5, maxHp: 10 }),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e', hideNpcInfo: true });
        const pc = rowById(payload, 'pc');
        // PCs ALWAYS show exact HP.
        expect(pc.hp).toBe(8);
        expect(pc.maxHp).toBe(10);
        expect(pc.healthBand).toBeUndefined();
        const enemy = rowById(payload, 'e');
        // Hidden enemies expose the band INSTEAD of the exact numbers.
        expect(enemy.healthBand).toBe('Bloodied');
        expect(enemy.hp).toBeUndefined();
        expect(enemy.maxHp).toBeUndefined();
        expect(enemy.hpRatio).toBeUndefined();
        // The boolean state stays (the renderer badges DOWNED).
        expect(enemy.isDowned).toBe(false);
        // The embed shows the band, never the numbers.
        const enemyField = payload.embed.fields.find((f) => f.name.includes('Goblin Warrior'));
        expect(enemyField?.value).toContain('Bloodied');
        expect(enemyField?.value).not.toContain('5/10');
    });

    it('hideNpcInfo false (and the pure-builder default) shows exact HP for everyone', () => {
        const state = trackerState([
            participant('e', 'Goblin Warrior', { isEnemy: true, hp: 5, maxHp: 10 }),
        ]);
        const shown = buildDiscordTrackerPayload(state, { encounterId: 'e', hideNpcInfo: false });
        expect(rowById(shown, 'e').hp).toBe(5);
        expect(rowById(shown, 'e').healthBand).toBeUndefined();

        const defaulted = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(rowById(defaulted, 'e').hp).toBe(5);
        expect(rowById(defaulted, 'e').healthBand).toBeUndefined();
    });

    it('revealStats opts a token back in under hideNpcInfo', () => {
        const state = trackerState([
            participant('r', 'Orc Captain', { isEnemy: true, hp: 5, maxHp: 10, revealStats: true }),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e', hideNpcInfo: true });
        const revealed = rowById(payload, 'r');
        expect(revealed.hp).toBe(5);
        expect(revealed.healthBand).toBeUndefined();
    });

    it('bands the full qualitative ladder (BM-A4 vocabulary)', () => {
        const state = trackerState([
            participant('b1', 'A', { isEnemy: true, hp: 10, maxHp: 10 }),  // Healthy
            participant('b2', 'B', { isEnemy: true, hp: 7, maxHp: 10 }),   // Wounded
            participant('b3', 'C', { isEnemy: true, hp: 5, maxHp: 10 }),   // Bloodied
            participant('b4', 'D', { isEnemy: true, hp: 2, maxHp: 10 }),   // Critical
            participant('b5', 'E', { isEnemy: true, hp: 0, maxHp: 10 }),   // Downed
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e', hideNpcInfo: true });
        expect(rowById(payload, 'b1').healthBand).toBe('Healthy');
        expect(rowById(payload, 'b2').healthBand).toBe('Wounded');
        expect(rowById(payload, 'b3').healthBand).toBe('Bloodied');
        expect(rowById(payload, 'b4').healthBand).toBe('Critical');
        expect(rowById(payload, 'b5').healthBand).toBe('Downed');
    });

    it('hides Lyrian enemy AP/RP under hideNpcInfo and progressively reveals HP%/RP%/Mana% via assessedInfo', () => {
        const state = trackerState([
            participant('pc', 'Kinu', {
                hp: 30, maxHp: 40, ap: 3, maxAp: 4, rp: 4, maxRp: 6,
                unitTier: 'pc',
            }),
            participant('unassessed', 'Goblin Grunt', {
                isEnemy: true, hp: 10, maxHp: 20, ap: 2, maxAp: 2, rp: 1, maxRp: 1, mana: 4, maxMana: 8,
                unitTier: 'grunt',
            }),
            participant('assessed', 'Shadow Captain', {
                isEnemy: true, hp: 30, maxHp: 60, ap: 4, maxAp: 4, rp: 3, maxRp: 6, mana: 6, maxMana: 8,
                unitTier: 'heroic',
                assessedInfo: { hp: true, rp: true, mana: true, sources: ['Status Assessment III', 'Mana Sight'] },
            }),
        ], { ruleset: 'lyrian' });

        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e', hideNpcInfo: true });

        // PC keeps exact HP/AP/RP
        const pc = rowById(payload, 'pc');
        expect(pc.hp).toBe(30);
        expect(pc.ap).toBe(3);
        expect(pc.rp).toBe(4);

        // Unassessed enemy hides HP behind healthBand AND omits AP/RP/Mana
        const unassessed = rowById(payload, 'unassessed');
        expect(unassessed.healthBand).toBe('Bloodied');
        expect(unassessed.hp).toBeUndefined();
        expect(unassessed.hpRatio).toBeUndefined();
        expect(unassessed.ap).toBeUndefined();
        expect(unassessed.maxAp).toBeUndefined();
        expect(unassessed.rp).toBeUndefined();
        expect(unassessed.maxRp).toBeUndefined();
        const unassessedField = payload.embed.fields.find((f) => f.name.includes('Goblin Grunt'));
        expect(unassessedField?.value).not.toContain('AP');
        expect(unassessedField?.value).not.toContain('RP');

        // Assessed enemy exposes HP%/RP%/Mana% bars without leaking raw numbers or AP
        const assessed = rowById(payload, 'assessed');
        expect(assessed.healthBand).toBeUndefined();
        expect(assessed.hp).toBeUndefined();
        expect(assessed.maxHp).toBeUndefined();
        expect(assessed.hpRatio).toBeCloseTo(0.5);
        expect(assessed.hpPercent).toBe(50);
        expect(assessed.ap).toBeUndefined();
        expect(assessed.rp).toBeUndefined();
        expect(assessed.rpRatio).toBeCloseTo(0.5);
        expect(assessed.rpPercent).toBe(50);
        expect(assessed.manaRatio).toBeCloseTo(0.75);
        expect(assessed.manaPercent).toBe(75);
        const assessedField = payload.embed.fields.find((f) => f.name.includes('Shadow Captain'));
        expect(assessedField?.value).toContain('~50%');
        expect(assessedField?.value).toContain('RP ~50%');
        expect(assessedField?.value).toContain('Mana ~75%');
        expect(assessedField?.value).not.toContain('30/60');
        expect(assessedField?.value).not.toContain('3/6');
    });
});

// ============================================================================
// AP/RP + CONDITIONS
// ============================================================================

describe('Chunk D1: AP/RP + conditions', () => {
    it('carries AP/RP remaining for Lyrian encounters (rendered in the row)', () => {
        const state = trackerState(
            [participant('pc', 'Kinu', {
                ap: 3, maxAp: 4, rp: 2, maxRp: 6,
                unitTier: 'pc',
                mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            })],
            { ruleset: 'lyrian' },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        const row = rowById(payload, 'pc');
        expect(row.ap).toBe(3);
        expect(row.maxAp).toBe(4);
        expect(row.rp).toBe(2);
        expect(row.maxRp).toBe(6);
        expect(payload.embed.fields[0].value).toContain('AP 3/4');
        expect(payload.embed.fields[0].value).toContain('RP 2/6');
    });

    it('omits AP/RP on legacy 5e encounters even when the fields exist', () => {
        const state = trackerState(
            [participant('pc', 'Kinu', { ap: 3, maxAp: 4, rp: 2, maxRp: 6 })],
            { ruleset: 'legacy' },
        );
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        const row = rowById(payload, 'pc');
        expect(row.ap).toBeUndefined();
        expect(row.maxAp).toBeUndefined();
        expect(row.rp).toBeUndefined();
        expect(row.maxRp).toBeUndefined();
        expect(payload.embed.fields[0].value).not.toContain('AP');
    });

    it('merges Lyrian + legacy conditions into prettified, deduped tags', () => {
        const state = trackerState([
            participant('c1', 'Burned Guy', {
                // P6.9 Lyrian condition (parameterized -> Name(value))...
                lyrianConditions: [{ id: 'bleeding', value: 2 }],
                // ...AND the legacy 5e surface, incl. a Burning duplicate.
                conditions: [
                    { id: 'cond-1', type: ConditionType.BURNING, durationType: DurationType.ROUNDS, duration: 2 },
                    { id: 'cond-2', type: ConditionType.BURNING, durationType: DurationType.ROUNDS },
                    { id: 'cond-3', type: ConditionType.PRONE, durationType: DurationType.ROUNDS },
                ],
            }),
        ]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(rowById(payload, 'c1').conditions).toEqual(['Bleeding(2)', 'Burning', 'Prone']);
        expect(payload.embed.fields[0].value).toContain('Bleeding(2), Burning, Prone');
    });
});

// ============================================================================
// EMBED + COMPONENTS
// ============================================================================

describe('Chunk D1: embed + components', () => {
    it('titles by round, colors the panel, and stamps ruleset + count in the footer', () => {
        const state = trackerState([participant('a', 'Kinu')], { round: 3, ruleset: 'lyrian' });
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(payload.embed.title).toBe('⚔️ Combat Tracker — Round 3');
        expect(payload.embed.color).toBe(DISCORD_TRACKER_COLOR);
        expect(payload.embed.footer.text).toContain('Lyrian Chronicles v0.13.3 · combat tracker');
        expect(payload.embed.footer.text).toContain('lyrian');
        expect(payload.embed.footer.text).toContain('1 combatant(s)');
    });

    it('builds ONE action row with three unique custom_id buttons, no Private Copy', () => {
        const state = trackerState([participant('a', 'Kinu')]);
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'enc-1' });
        expect(payload.components).toHaveLength(1);
        const buttons = payload.components[0].components as DiscordTrackerButton[];
        expect(buttons.map((b) => b.custom_id)).toEqual([
            'lyrian_tracker:enc-1:refresh',
            'lyrian_tracker:enc-1:next_turn',
            'lyrian_tracker:enc-1:map',
        ]);
        expect(new Set(buttons.map((b) => b.custom_id)).size).toBe(3);
        // Chunk P6 validator: the row must pass uniqueness + budgets.
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
        const json = JSON.stringify(payload.components);
        expect(json).not.toMatch(/private/i);
        expect(json).not.toMatch(/copy/i);
        // Styles: Refresh secondary, Next Turn PRIMARY, Map secondary.
        expect(buttons.map((b) => b.style)).toEqual([2, 1, 2]);
        expect(buttons.map((b) => b.label)).toEqual(['Refresh', 'Next Turn', 'Map']);
        expect(buttons.map((b) => b.emoji?.name)).toEqual(['🔄', '⏭', '🗺️']);
    });

    it('keeps colon-bearing encounter ids unique through the row', () => {
        const payload = buildDiscordTrackerPayload(trackerState(), { encounterId: 'enc:a:b' });
        expect(payload.components[0].components.map((b) => b.custom_id)).toEqual([
            'lyrian_tracker:enc:a:b:refresh',
            'lyrian_tracker:enc:a:b:next_turn',
            'lyrian_tracker:enc:a:b:map',
        ]);
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
    });

    it('throws RangeError at build time when the encounter id overflows the cap', () => {
        expect(() =>
            buildDiscordTrackerPayload(trackerState(), { encounterId: 'x'.repeat(78) }),
        ).toThrow(RangeError);
    });

    it('caps embed fields at 25 with a (+N more) description note; combatants keeps EVERYONE', () => {
        const roster = Array.from({ length: 30 }, (_, i) =>
            participant(`t-${i}`, `Combatant ${i}`),
        );
        const payload = buildDiscordTrackerPayload(trackerState(roster), { encounterId: 'e' });
        expect(payload.combatants).toHaveLength(30);
        expect(payload.embed.fields).toHaveLength(25);
        expect(payload.embed.description).toContain('(+5 more combatants)');
    });

    it('clamps field values to 1024 and the description to 4096 (Discord caps)', () => {
        // Field VALUE clamp: fat condition tags push past 1024.
        const fat = trackerState([
            participant('fat', 'Fat Guy', {
                conditions: [
                    { id: 'c1', type: 'y'.repeat(600) as unknown as ConditionType, durationType: DurationType.ROUNDS },
                    { id: 'c2', type: 'z'.repeat(600) as unknown as ConditionType, durationType: DurationType.ROUNDS },
                ],
            }),
        ]);
        const fatPayload = buildDiscordTrackerPayload(fat, { encounterId: 'e' });
        const fatValue = fatPayload.embed.fields[0].value;
        expect(fatValue.length).toBeLessThanOrEqual(1024);
        expect(fatValue.endsWith('…')).toBe(true);

        // DESCRIPTION clamp: a 5000-char active name pushes the header past 4096.
        const giant = trackerState([
            participant('giant', 'N'.repeat(5000)),
            participant('other', 'Other'),
        ]);
        const giantPayload = buildDiscordTrackerPayload(giant, { encounterId: 'e' });
        expect(giantPayload.embed.description.length).toBeLessThanOrEqual(4096);
        expect(giantPayload.embed.description.endsWith('…')).toBe(true);
        // The same fat name clamps the FIELD NAME (256).
        expect(giantPayload.embed.fields[0].name.length).toBeLessThanOrEqual(256);
    });
});

// ============================================================================
// PAYLOAD META + PURITY
// ============================================================================

describe('Chunk D1: payload meta + purity', () => {
    it('propagates encounterId/round and omits activeParticipantId when none', () => {
        const state = trackerState([participant('a', 'Kinu')], { round: 5, turnOrder: ['LAIR'] });
        const payload = buildDiscordTrackerPayload(state, { encounterId: 'enc-9' });
        expect(payload.version).toBe(1);
        expect(payload.encounterId).toBe('enc-9');
        expect(payload.round).toBe(5);
        expect('activeParticipantId' in payload).toBe(false);
    });

    it('renders the empty-panel shape for zero visible combatants', () => {
        const payload = buildDiscordTrackerPayload(trackerState(), { encounterId: 'e' });
        expect(payload.combatants).toEqual([]);
        expect(payload.embed.fields).toEqual([]);
        expect(payload.embed.description).toContain('_No visible combatants._');
    });

    it('is deterministic and does not mutate its input', () => {
        const state = trackerState([
            participant('a', 'Goblin', { isEnemy: true, hp: 4, maxHp: 10 }),
            participant('b', 'Kinu'),
        ], { ruleset: 'lyrian', turnOrder: ['b', 'a'] });
        const before = JSON.stringify(state);
        const first = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        const second = buildDiscordTrackerPayload(state, { encounterId: 'e' });
        expect(JSON.stringify(first)).toBe(JSON.stringify(second));
        expect(JSON.stringify(state)).toBe(before);
    });
});