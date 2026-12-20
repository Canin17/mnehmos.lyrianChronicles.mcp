/**
 * AF-03 + AF-04: lair action & death save handler regressions.
 *
 * AF-03: handleRollDeathSave and handleExecuteLairAction used to grab the
 * engine straight from the in-memory CombatManager — after a restart (or a
 * clearCombatState) they threw "No active encounter" while every other
 * handler auto-loaded from the DB via resolveCombatEngine (PR #60 pattern).
 *
 * AF-04: the lair save roll rode Math.random() (broke replay determinism
 * and the unit-of-work rewind — it must ride the encounter's seeded RNG),
 * and resistance/immunity matching was case-sensitive on the target side
 * only ("Fire" vs "fire" missed; calculateDamageWithModifiers lowercases
 * both sides).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import {
    handleCreateEncounter,
    handleRollDeathSave,
    handleExecuteLairAction,
    clearCombatState
} from '../../src/server/handlers/combat-handlers';
import { getCombatManager } from '../../src/server/state/combat-manager';
import { getDb, closeDb } from '../../src/storage';
import { EncounterRepository } from '../../src/storage/repos/encounter.repo';
import { closeTestDb } from '../helpers/legacy-handlers.js';

type Ctx = { sessionId: string };

describe('AF-03: death_save and lair_action auto-load from the DB', () => {
    let ctx: Ctx;

    beforeEach(() => {
        ctx = { sessionId: `af-03-${randomUUID()}` };
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    async function createEncounter(seed: string, participants: any[]): Promise<string> {
        const created = await handleCreateEncounter({ seed, participants }, ctx);
        const match = created.content[0].text.match(/Encounter ID: (encounter-[^\n]+)/);
        if (!match) throw new Error('encounter id not found in create response');
        return match[1];
    }

    it('roll_death_save resolves the encounter after the in-memory cache is cleared', async () => {
        const encounterId = await createEncounter('af-03-death', [
            { id: 'hero', name: 'Hero', initiative: 10, hp: 20, maxHp: 20, isEnemy: false },
            { id: 'orc', name: 'Orc', initiative: 5, hp: 15, maxHp: 15, isEnemy: true }
        ]);
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;
        engine.applyDamage('hero', 20); // → 0 HP (legacy clamps at 0)
        new EncounterRepository(getDb()).saveState(encounterId, engine.getState()!);
        clearCombatState(); // simulate a restart — engine gone from memory

        const result = await handleRollDeathSave(
            { encounterId, characterId: 'hero' }, ctx);
        expect(result.content[0].text).toContain('DEATH SAVING THROW');
        expect(result.content[0].text).toMatch(/🎲 Roll: d20 = \d+/);
    });

    it('execute_lair_action resolves the encounter after the in-memory cache is cleared', async () => {
        const encounterId = await createEncounter('af-03-lair', [
            { id: 'dragon', name: 'Dragon', initiative: 25, hp: 50, maxHp: 50,
              isEnemy: true, hasLairActions: true },
            { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30, isEnemy: false }
        ]);
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;
        const state = engine.getState()!;
        // Advance to the LAIR slot (dragon 25 → LAIR 20 → hero 10).
        state.currentTurnIndex = state.turnOrder.indexOf('LAIR');
        expect(engine.isLairActionPending()).toBe(true);
        new EncounterRepository(getDb()).saveState(encounterId, state);
        clearCombatState();

        const result = await handleExecuteLairAction({
            encounterId,
            actionDescription: 'Rockfall',
            targetIds: ['hero'],
            damage: 6,
            damageType: 'rock'
        }, ctx);
        expect(result.content[0].text).toContain('LAIR ACTION');
        expect(result.content[0].text).toContain('Rockfall');
        expect(result.content[0].text).toContain('Damage: 6 rock');

        // The damage landed on the auto-loaded engine's state.
        const reloaded = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;
        const hero = reloaded.getState()!.participants.find(p => p.id === 'hero')!;
        expect(hero.hp).toBe(24);
    });
});

describe('AF-04: lair saves ride the seeded RNG + case-insensitive resistances', () => {
    let ctx: Ctx;

    beforeEach(() => {
        ctx = { sessionId: `af-04-${randomUUID()}` };
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    async function createLairEncounter(seed: string): Promise<string> {
        const created = await handleCreateEncounter({
            seed,
            participants: [
                { id: 'dragon', name: 'Dragon', initiative: 25, hp: 50, maxHp: 50,
                  isEnemy: true, hasLairActions: true },
                { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30,
                  isEnemy: false }
            ]
        }, ctx);
        const encounterId = created.content[0].text.match(/Encounter ID: (encounter-[^\n]+)/)![1];
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;
        const state = engine.getState()!;
        state.currentTurnIndex = state.turnOrder.indexOf('LAIR');
        return encounterId;
    }

    it('save rolls come from the encounter seed (snapshot/restore replay)', async () => {
        const encounterId = await createLairEncounter('af-04-seed');
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;

        const runLair = async (): Promise<number> => {
            const result = await handleExecuteLairAction({
                encounterId,
                actionDescription: 'Boulder volley',
                targetIds: ['hero'],
                damage: 10,
                damageType: 'rock',
                savingThrow: { ability: 'dexterity', dc: 12 }
            }, ctx);
            const match = result.content[0].text.match(/Save: (\d+) \+/);
            if (!match) throw new Error('save roll not found in output');
            return Number(match[1]);
        };

        const snap = engine.snapshot();
        const roll1 = await runLair();
        engine.restore(snap);          // rewind state + RNG + condition counter
        const roll2 = await runLair();

        // Math.random() (pre-AF-04) would diverge ~19/20 runs; the seeded
        // RNG rewinds with the snapshot, so the replays must match.
        expect(roll1).toBe(roll2);
        expect(roll1).toBeGreaterThanOrEqual(1);
        expect(roll1).toBeLessThanOrEqual(20);
    });

    it('matches resistances/immunities case-insensitively on both sides', async () => {
        const encounterId = await createLairEncounter('af-04-casing');
        // Mixed-case typed defenses on the target (canon printout style).
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`)!;
        const hero = engine.getState()!.participants.find(p => p.id === 'hero')!;
        hero.immunities = ['Fire'];
        hero.resistances = ['Cold'];

        // 'fire' vs immunity 'Fire' → 0 damage (pre-AF-04: full 10).
        const fire = await handleExecuteLairAction({
            encounterId,
            actionDescription: 'Flame burst',
            targetIds: ['hero'],
            damage: 10,
            damageType: 'fire'
        }, ctx);
        expect(fire.content[0].text).toContain('Damage: 0 fire');

        // 'cold' vs resistance 'Cold' → halved (pre-AF-04: full 10).
        const cold = await handleExecuteLairAction({
            encounterId,
            actionDescription: 'Frost burst',
            targetIds: ['hero'],
            damage: 10,
            damageType: 'cold'
        }, ctx);
        expect(cold.content[0].text).toContain('Damage: 5 cold');
    });
});