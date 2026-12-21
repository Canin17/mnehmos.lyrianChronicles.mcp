/**
 * BM-A1 — encounter battle-map background identity on the combat engine.
 *
 * The background rides CombatState.mapBackground (persisted with the
 * encounter row via EncounterRepository — see tests/storage/encounter.repo.test.ts)
 * and is engine-local mutable state like the RNG: snapshot() deep-clones the
 * whole state, so a rolled-back unit of work rewinds background changes
 * cleanly. These tests pin that contract — a snapshot that aliased the live
 * state (no deep clone) would fail the rewind assertion below.
 */
import { describe, it, expect } from 'vitest';
import { CombatEngine, type CombatParticipant, type CombatState } from '../../../src/engine/combat/engine.js';

function participant(id: string, name: string): CombatParticipant {
    return {
        id,
        name,
        initiativeBonus: 0,
        hp: 20,
        maxHp: 20,
        conditions: [],
    };
}

const MODULE_BACKGROUND = {
    source: 'module' as const,
    url: 'https://cdn.lyrian/maps/fort-caen.png',
    assetId: 'asset-fort-caen',
    version: 1,
};

function stateWithBackground(mapBackground: CombatState['mapBackground']): CombatState {
    return {
        participants: [participant('t1', 'Hero')],
        turnOrder: ['t1'],
        currentTurnIndex: 0,
        round: 1,
        mapBackground,
    };
}

describe('BM-A1: CombatEngine mapBackground', () => {
    it('carries mapBackground through loadState/getState', () => {
        const engine = new CombatEngine('bm-a1-carry');
        engine.loadState(stateWithBackground(MODULE_BACKGROUND));

        expect(engine.getState()?.mapBackground).toEqual(MODULE_BACKGROUND);
    });

    it('snapshot() captures mapBackground; restore() rewinds a background change', () => {
        const engine = new CombatEngine('bm-a1-snapshot');
        engine.loadState(stateWithBackground(MODULE_BACKGROUND));

        const snap = engine.snapshot();

        // A later unit of work swaps the background ...
        engine.getState()!.mapBackground = {
            source: 'procedural', biome: 'boreal', seed: '42', version: 2,
        };
        expect(engine.getState()?.mapBackground).not.toEqual(MODULE_BACKGROUND);

        // ... and the rolled-back call restores the snapshot exactly.
        engine.restore(snap);
        expect(engine.getState()?.mapBackground).toEqual(MODULE_BACKGROUND);
    });

    it('snapshot() deep-clones — the captured snapshot survives state mutation', () => {
        const engine = new CombatEngine('bm-a1-deep-clone');
        // loadState does NOT clone: hand the engine a private copy so the
        // mutation below cannot corrupt the shared MODULE_BACKGROUND literal.
        engine.loadState(stateWithBackground({ ...MODULE_BACKGROUND }));

        const snap = engine.snapshot();
        // Mutate the LIVE state (nested object included): if snapshot() had
        // aliased this.state, the mutation would corrupt the snapshot too.
        const live = engine.getState()!;
        live.mapBackground!.url = 'https://cdn.lyrian/maps/corrupted.png';
        live.round = 9;

        expect(snap.state?.mapBackground).toEqual(MODULE_BACKGROUND);
        expect(snap.state?.round).toBe(1);
    });

    it('rows without a background keep mapBackground undefined (backward compat)', () => {
        const engine = new CombatEngine('bm-a1-legacy');
        engine.loadState(stateWithBackground(undefined));

        expect(engine.getState()?.mapBackground).toBeUndefined();
        // snapshot/restore still round-trip the state cleanly.
        const snap = engine.snapshot();
        engine.restore(snap);
        expect(engine.getState()?.mapBackground).toBeUndefined();
        expect(engine.getState()?.round).toBe(1);
    });
});