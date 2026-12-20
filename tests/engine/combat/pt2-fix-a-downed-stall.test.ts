/**
 * PT2-FIX-A — V2-03 (playtest V2): the Downed/stall cluster.
 *
 * Canon (rulebook-0.13.3.md):
 *   L644 "A character that drops to 0 HP or lower is Downed."
 *   L706 downed ⇒ Prone; "Downed players may still use actions with the
 *        'downed' keyword"; healing above 0 HP recovers (the downed count
 *        persists as the per-combat injury record).
 *   L866-876 Downed Actions — Grit (2 AP, heal 4 HP).
 *
 * Findings fixed here:
 *   (a) `executeHeal` (the combat_action:heal seam) raised HP above 0 but
 *       never re-ran the downed transitions — a healed actor kept a stale
 *       `isDowned` and deadlocked: normal actions rejected "is Downed",
 *       Grit rejected "not downed" (the "Grit on an 80/80 actor" report).
 *   (b) HP can change outside applyDamage/heal (AF-02 DB→engine sync, GM
 *       tools), leaving stale flags in BOTH directions: recovered-but-flagged
 *       (deadlock) and 0-HP-but-unflagged (skipped like the dead — a
 *       whole-party-Downed round stalled with no turn-start AP resets).
 *       `nextTurnWithConditions` now re-derives the flags before advancing.
 */
import { describe, it, expect } from 'vitest';
import { CombatEngine, type CombatParticipant } from '../../../src/engine/combat/engine';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };

function pc(id: string, initiative: number): CombatParticipant {
    return {
        id, name: id, initiativeBonus: 0, initiative,
        hp: 30, maxHp: 30, conditions: [], isEnemy: false,
        unitTier: 'pc', mainStats: PC_STATS
    };
}

function makeEngine(): CombatEngine {
    const engine = new CombatEngine('pt2-fix-a-downed');
    engine.startEncounter([
        pc('hero', 10),
        pc('ally', 8),
        {
            id: 'grunt', name: 'Grunt', initiativeBonus: 0, initiative: 5,
            hp: 12, maxHp: 12, conditions: [], isEnemy: true,
            unitTier: 'grunt', mainStats: GRUNT_STATS
        }
    ], { ruleset: 'lyrian' });
    return engine;
}

function participant(engine: CombatEngine, id: string): CombatParticipant {
    const p = engine.getState()!.participants.find(p => p.id === id);
    if (!p) throw new Error(`participant ${id} missing`);
    return p;
}

describe('V2-03 — Downed heal recovery & advance stall', () => {
    it('executeHeal above 0 HP clears isDowned and keeps the injury count', () => {
        const engine = makeEngine();
        engine.applyDamage('hero', 30); // 0 HP — Downed, episode 1
        expect(participant(engine, 'hero').isDowned).toBe(true);

        // The combat_action:heal seam — heals above 0 HP (clamped at max).
        engine.executeHeal('ally', 'hero', 90);

        const hero = participant(engine, 'hero');
        expect(hero.hp).toBe(30);
        expect(hero.isDowned).toBe(false);
        expect(hero.isMortallyWounded).toBe(false);
        // The per-combat injury record persists through recovery.
        expect(hero.downedCountThisCombat).toBe(1);
    });

    it('a recovered actor is no longer gated as Downed (deadlock resolved)', () => {
        const engine = makeEngine();
        engine.applyDamage('hero', 30);
        engine.executeHeal('ally', 'hero', 31);

        // Grit (the downed action) now rejects honestly — the actor is
        // recovered, not silently stuck between "is Downed" and "not downed".
        const grit = engine.useLyrianDownedAction('hero', 'grit');
        expect(grit.ok).toBe(false);
        expect(participant(engine, 'hero').isDowned).toBe(false);
    });

    it('advance resyncs a stale isDowned flag after an out-of-band HP restore', () => {
        const engine = makeEngine();
        engine.applyDamage('hero', 30); // Downed
        // Simulate the AF-02 DB→engine sync (or a GM tool) restoring HP
        // without re-running the transitions.
        participant(engine, 'hero').hp = 30;
        expect(participant(engine, 'hero').isDowned).toBe(true);

        engine.nextTurnWithConditions();

        expect(participant(engine, 'hero').isDowned).toBe(false);
    });

    it('advance flags an unflagged 0-HP actor instead of skipping it (stall fix)', () => {
        const engine = makeEngine();
        // 0 HP WITHOUT the downed flag (out-of-band HP change): the legacy
        // skip (hp <= 0 && !isDowned) would treat the actor as dead.
        const hero = participant(engine, 'hero');
        hero.hp = 0;
        hero.isDowned = false;
        hero.ap = 0;
        // Park the clock on the grunt's turn so the next advance wraps to hero.
        engine.getState()!.currentTurnIndex = 2;

        const next = engine.nextTurnWithConditions();

        expect(next?.id).toBe('hero'); // not skipped — keeps its turn
        expect(participant(engine, 'hero').isDowned).toBe(true);
        expect(participant(engine, 'hero').ap).toBe(4); // turn-start AP regain
        expect(engine.getState()!.round).toBe(2);
    });

    it('whole party Downed: advance keeps moving turns/round and resets AP', () => {
        const engine = makeEngine();
        // Down both PCs; drain every AP pool so resets are observable.
        engine.applyDamage('hero', 30);
        engine.applyDamage('ally', 30);
        for (const p of engine.getState()!.participants) p.ap = 0;

        const state = engine.getState()!;
        expect(state.currentTurnIndex).toBe(0); // hero leads

        // hero → ally (Downed, keeps its turn, AP regains)
        engine.nextTurnWithConditions();
        expect(engine.getState()!.currentTurnIndex).toBe(1);
        expect(participant(engine, 'ally').ap).toBe(4);

        // ally → grunt (alive enemy: AP regains)
        engine.nextTurnWithConditions();
        expect(engine.getState()!.currentTurnIndex).toBe(2);
        expect(participant(engine, 'grunt').ap).toBe(2);

        // grunt → wrap → hero (Downed, keeps its turn; round bumps)
        const roundBefore = engine.getState()!.round;
        engine.nextTurnWithConditions();
        expect(engine.getState()!.round).toBe(roundBefore + 1);
        expect(engine.getState()!.currentTurnIndex).toBe(0);
        expect(participant(engine, 'hero').ap).toBe(4);
    });
});