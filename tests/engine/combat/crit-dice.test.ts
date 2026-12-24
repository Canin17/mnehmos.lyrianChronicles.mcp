/**
 * Critical-hit damage doubles the DICE, not the TOTAL (legacy 5e path).
 *
 * Canon judgment (lyrian-todo-backlog item 3): the Lyrian critical rule is
 * DIFFERENT — "A critical hit deals maximum damage instead of rolling for
 * the damage done. It also gains the half-pierce ... effect"
 * (rulebook-0.13.3.md L656-662) — and the Lyrian attack pipeline
 * (lyrian-attack-resolver.ts, P6.5) already owns it (max dice + half-pierce,
 * Keen 19/20, Block never crits). CombatEngine.executeAttack /
 * executeOpportunityAttack are the legacy 5e attack paths: they keep the 5e
 * rule and must roll the damage dice TWICE (flat modifiers once) on a crit,
 * on the engine's SEEDED stream (snapshot/restore stays deterministic).
 *
 * Both tests are seed-independent by construction: '3d1+5' has zero variance
 * (every d1 rolls 1), and the opportunity-attack stream is mirrored with a
 * parallel CombatRNG on the same seed (initiative is preset on the fixtures,
 * so startEncounter consumes no rolls).
 */
import { CombatEngine, type CombatParticipant } from '../../../src/engine/combat/engine.js';
import { CombatRNG } from '../../../src/engine/combat/rng.js';

function participant(id: string, name: string, overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id,
        name,
        initiativeBonus: 0,
        // Preset initiative: startEncounter skips the initiative roll, so the
        // engine RNG stream starts clean at the attack's own rolls.
        initiative: 10,
        hp: 30,
        maxHp: 30,
        conditions: [],
        ...overrides
    } as CombatParticipant;
}

// +20 attack vs AC 0: margin >= 21 on every roll -> critical-success.
const FORCED_CRIT = { attackBonus: 20, ac: 0 };

describe('CombatEngine critical-hit damage (legacy 5e path)', () => {
    it('doubles the dice, not the total, on a critical hit with dice notation', () => {
        const engine = new CombatEngine('crit-dice-execute');
        engine.startEncounter([
            participant('a', 'Attacker', FORCED_CRIT),
            participant('t', 'Target', FORCED_CRIT),
        ]);

        // '3d1+5' is zero-variance: diceTotal = 3, modifier = 5.
        // 5e crit = roll the dice twice, modifiers once -> 3 + 3 + 5 = 11.
        // (The old bug doubled the TOTAL: 2 * (3 + 5) = 16.)
        const result = engine.executeAttack('a', 't', 20, 0, '3d1+5');
        expect(result.attackRoll.isCrit).toBe(true);
        expect(result.damage).toBe(11);

        // Bare-number damage carries no dice to double: the documented
        // total-doubling approximation stays (shortcut note in executeAttack).
        const numeric = engine.executeAttack('a', 't', 20, 0, 10);
        expect(numeric.attackRoll.isCrit).toBe(true);
        expect(numeric.damage).toBe(20);
    });

    it('doubles the dice on an opportunity-attack critical too', () => {
        const seed = 'crit-dice-opp';
        const engine = new CombatEngine(seed);
        engine.startEncounter([
            participant('a', 'Attacker', FORCED_CRIT),
            participant('t', 'Target', FORCED_CRIT),
        ]);

        // Mirror the engine's stream: the fixed 1d6 damage dice (rolled
        // BEFORE the attack roll), the d20 attack roll, then the crit
        // second 1d6. Fixed damage is 1d6 + 2 (HIGH-003), so the crit total
        // is d1 + d2 + 2 — the old bug doubled the total: 2 * (d1 + 2).
        const ref = new CombatRNG(seed);
        const baseDice = ref.roll('1d6');
        ref.roll('1d20');
        const critDice = ref.roll('1d6');
        // Sanity: this seed must make the bug visible, else the test is weak.
        expect(baseDice + critDice + 2).not.toBe(2 * (baseDice + 2));

        const result = engine.executeOpportunityAttack('a', 't');
        expect(result.attackRoll.isCrit).toBe(true);
        expect(result.damage).toBe(baseDice + critDice + 2);
    });
});