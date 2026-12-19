/**
 * Lyrian Chronicles v0.13.3 FILO reaction stack — exhaustive tests.
 *
 * Canon (rulebook-0.13.3.md, "Reactions"):
 *   "Any ability that only uses RP is a reaction. Reactions can be used any
 *    time during an encounter in response to an action or reaction from
 *    another character. When reacting to another action, it follows the
 *    First in, Last out principle. The ability that was activated first gets
 *    resolved last. Any ability that is no longer valid due to for example
 *    the target moving out of range has its cost refunded and is treated as
 *    if it was not used."
 *   Canonical example: "Ayra uses 2 AP to attack Enrin with a Heavy Attack
 *    from her sword. Enrin uses 1 RP in response to that to use her Evasive
 *    Maneuver skill, which lets her move 5ft away from Ayra. Since it was
 *    activated last, Enrin's reaction activates before Ayra's attack does and
 *    she makes her movement. Because the attack is now no longer valid due to
 *    Enrin no longer being in range, the attack is cancelled and Ayra is
 *    refunded the 2 AP she spent on the attack."
 * Canon (keywords.json):
 *   Trick Attack — "The target of the attack must spend double RP to react to
 *     a Trick Attack."
 *   Instant — "Can be used while another action is resolving to temporarily
 *     interrupt it. The Instant ability resolves immediately and before any
 *     interrupted ability can resolve. The current action is cancelled and
 *     refunded if the target becomes invalid."
 */

import {
    createReactionStack,
    pushAction,
    pushInstant,
    pushReaction,
    resolveStack,
    type ReactionCosts,
    type ReactionFrame,
    type ReactionFrameKind,
} from '../../../src/engine/combat/reaction-stack.js';

interface Position {
    x: number;
    y: number;
}

interface TestWorld {
    ayra: Position;
    enrin: Position;
    enrinHp: number;
    /** Frames executed append their id here; proves resolution order. */
    log: string[];
    /** Test-only flags frames can set and check. */
    flags: Record<string, boolean>;
}

/** Melee reach and square size, as the rulebook measures them. */
const MELEE_REACH_FT = 5;
const FT_PER_SQUARE = 5;

/** Chebyshev grid distance in feet (diagonals cost the same as movement). */
function distanceFt(a: Position, b: Position): number {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * FT_PER_SQUARE;
}

/** Ayra and Enrin engaged at 5 ft; the log records every executed frame. */
function freshWorld(): TestWorld {
    return {
        ayra: { x: 0, y: 0 },
        enrin: { x: 1, y: 0 },
        enrinHp: 20,
        log: [],
        flags: {},
    };
}

/**
 * Ayra's Heavy Attack: 2 AP, 5 ft melee reach, 8 damage on a hit. Invalid
 * once Enrin leaves melee reach — the rulebook's cancellation trigger.
 */
function ayraHeavyAttack(
    overrides: Partial<ReactionFrame<TestWorld>> = {},
): ReactionFrame<TestWorld> {
    return {
        id: 'ayra-heavy-attack',
        actorId: 'ayra',
        actionName: 'Heavy Attack',
        kind: 'action',
        targetIds: ['enrin'],
        costs: { ap: 2, rp: 0, mana: 0 },
        validate: (world) =>
            distanceFt(world.ayra, world.enrin) <= MELEE_REACH_FT
                ? { valid: true }
                : { valid: false, reason: 'Enrin is out of melee reach of the Heavy Attack' },
        execute: (world) => {
            world.log.push('ayra-heavy-attack');
            world.enrinHp -= 8;
            return world;
        },
        ...overrides,
    };
}

/** Enrin's Evasive Maneuver: 1 RP reaction moving her 5 ft away from Ayra. */
function enrinEvasiveManeuver(): ReactionFrame<TestWorld> {
    return {
        id: 'enrin-evasive-maneuver',
        actorId: 'enrin',
        actionName: 'Evasive Maneuver',
        kind: 'reaction',
        targetIds: [],
        costs: { ap: 0, rp: 1, mana: 0 },
        execute: (world) => {
            world.log.push('enrin-evasive-maneuver');
            world.enrin = { x: world.enrin.x + 1, y: world.enrin.y };
            return world;
        },
    };
}

/** Enrin's Riposte: 1 RP melee reaction, valid only while Enrin is adjacent. */
function enrinRiposte(): ReactionFrame<TestWorld> {
    return {
        id: 'enrin-riposte',
        actorId: 'enrin',
        actionName: 'Riposte',
        kind: 'reaction',
        targetIds: ['ayra'],
        costs: { ap: 0, rp: 1, mana: 0 },
        validate: (world) =>
            distanceFt(world.enrin, world.ayra) <= MELEE_REACH_FT
                ? { valid: true }
                : { valid: false, reason: 'Ayra is out of Riposte range' },
        execute: (world) => {
            world.log.push('enrin-riposte');
            return world;
        },
    };
}

/** Ayra's Feint: an Instant displacing Enrin 5 ft, breaking melee reactions. */
function ayraFeint(): ReactionFrame<TestWorld> {
    return {
        id: 'ayra-feint',
        actorId: 'ayra',
        actionName: 'Feint',
        kind: 'instant',
        targetIds: ['enrin'],
        costs: { ap: 0, rp: 0, mana: 0 },
        execute: (world) => {
            world.log.push('ayra-feint');
            world.enrin = { x: world.enrin.x + 1, y: world.enrin.y };
            return world;
        },
    };
}

/** A frame that only records that it executed, for ordering assertions. */
function logFrame(
    id: string,
    kind: ReactionFrameKind,
    actorId: string,
    costs: ReactionCosts = { ap: 0, rp: 1, mana: 0 },
): ReactionFrame<TestWorld> {
    return {
        id,
        actorId,
        actionName: id,
        kind,
        targetIds: [],
        costs,
        execute: (world) => {
            world.log.push(id);
            return world;
        },
    };
}

describe('FILO ordering (First in, Last out)', () => {
    it('resolves and executes frames in reverse push order', () => {
        const stack = createReactionStack<TestWorld>({ ayra: 4, enrin: 4 });
        const world = freshWorld();

        pushAction(stack, logFrame('alpha', 'action', 'ayra', { ap: 2, rp: 0, mana: 0 }));
        pushReaction(stack, logFrame('beta', 'reaction', 'enrin'));
        pushReaction(stack, logFrame('gamma', 'reaction', 'ayra'));

        const result = resolveStack(stack, world);

        // Last in (gamma) resolves first; first in (alpha) resolves last.
        expect(result.resolutions.map((r) => r.frameId)).toEqual(['gamma', 'beta', 'alpha']);
        expect(world.log).toEqual(['gamma', 'beta', 'alpha']);
        expect(result.resolutions.every((r) => r.status === 'resolved')).toBe(true);
        // Resolution drains the stack.
        expect(stack.frames).toHaveLength(0);
    });
});

describe('nested reaction chains', () => {
    it('a reaction to a reaction resolves before both', () => {
        const stack = createReactionStack<TestWorld>({ ayra: 4, enrin: 4 });
        const world = freshWorld();

        pushAction(stack, logFrame('strike', 'action', 'ayra', { ap: 2, rp: 0, mana: 0 }));
        pushReaction(stack, logFrame('parry', 'reaction', 'enrin'));
        pushReaction(stack, logFrame('riposte', 'reaction', 'ayra'));

        const result = resolveStack(stack, world);

        expect(result.resolutions.map((r) => r.frameId)).toEqual(['riposte', 'parry', 'strike']);
        expect(world.log).toEqual(['riposte', 'parry', 'strike']);
    });

    it('cancels one frame in the middle of a chain without stopping the rest', () => {
        const stack = createReactionStack<TestWorld>({ ayra: 4, enrin: 4 });
        const world = freshWorld();

        pushAction(stack, logFrame('strike', 'action', 'ayra', { ap: 2, rp: 0, mana: 0 }));
        pushReaction(stack, {
            ...logFrame('parry', 'reaction', 'enrin'),
            validate: (w) =>
                w.flags.parryBlocked
                    ? { valid: false, reason: 'Parry is broken by the feint' }
                    : { valid: true },
        });
        pushInstant(stack, {
            ...logFrame('feint', 'instant', 'ayra', { ap: 0, rp: 0, mana: 0 }),
            execute: (w) => {
                w.log.push('feint');
                w.flags.parryBlocked = true;
                return w;
            },
        });

        const result = resolveStack(stack, world);

        // feint resolves, parry is cancelled, strike still resolves.
        expect(result.resolutions.map((r) => [r.frameId, r.status])).toEqual([
            ['feint', 'resolved'],
            ['parry', 'cancelled'],
            ['strike', 'resolved'],
        ]);
        expect(result.resolutions[1].refund).toEqual({ ap: 0, rp: 1, mana: 0 });
        expect(result.resolutions[1].reason).toBe('Parry is broken by the feint');
        // "treated as if it was not used" — Enrin's RP is handed back.
        expect(stack.rpBudget.enrin).toBe(4);
        expect(world.log).toEqual(['feint', 'strike']);
    });
});

describe('Trick Attack keyword (double RP to react)', () => {
    it('doubles the RP cost of a reaction to a Trick Attack', () => {
        const stack = createReactionStack<TestWorld>({ enrin: 4 });
        pushAction(stack, ayraHeavyAttack({ isTrickAttack: true }));

        const dodge = pushReaction(stack, logFrame('enrin-dodge', 'reaction', 'enrin'));

        // Base 1 RP x2 — "the target must spend double RP to react".
        expect(dodge.costs.rp).toBe(2);
        expect(stack.rpBudget.enrin).toBe(2);
    });

    it('leaves the RP cost of a normal reaction untouched', () => {
        const stack = createReactionStack<TestWorld>({ enrin: 4 });
        pushAction(stack, ayraHeavyAttack()); // not a Trick Attack

        const dodge = pushReaction(stack, logFrame('enrin-dodge', 'reaction', 'enrin'));

        expect(dodge.costs.rp).toBe(1);
        expect(stack.rpBudget.enrin).toBe(3);
    });

    it('refuses a reaction the actor cannot afford at doubled cost', () => {
        const stack = createReactionStack<TestWorld>({ enrin: 1 });
        pushAction(stack, ayraHeavyAttack({ isTrickAttack: true }));

        expect(() => pushReaction(stack, logFrame('enrin-dodge', 'reaction', 'enrin'))).toThrow(
            /costs 2 RP/,
        );
        // A refused reaction is never pushed.
        expect(stack.frames).toHaveLength(1);
    });

    it('still doubles the cost when no RP budget is seeded', () => {
        const stack = createReactionStack<TestWorld>();
        pushAction(stack, ayraHeavyAttack({ isTrickAttack: true }));

        const dodge = pushReaction(stack, logFrame('enrin-dodge', 'reaction', 'enrin'));

        expect(dodge.costs.rp).toBe(2);
    });

    it('refunds the doubled RP when the trick reaction is cancelled', () => {
        const stack = createReactionStack<TestWorld>({ enrin: 4 });
        const world = freshWorld();

        pushAction(stack, ayraHeavyAttack({ isTrickAttack: true })); // 2 AP trick attack
        pushReaction(stack, enrinRiposte()); // 1 RP -> 2 RP (Trick Attack)
        pushInstant(stack, ayraFeint()); // displaces Enrin out of melee reach

        const result = resolveStack(stack, world);

        expect(result.resolutions.map((r) => [r.frameId, r.status])).toEqual([
            ['ayra-feint', 'resolved'],
            ['enrin-riposte', 'cancelled'],
            ['ayra-heavy-attack', 'cancelled'],
        ]);
        // Exact refund of what was actually paid: the doubled 2 RP, not the
        // 1 RP base cost.
        expect(result.resolutions[1].refund).toEqual({ ap: 0, rp: 2, mana: 0 });
        expect(result.resolutions[2].refund).toEqual({ ap: 2, rp: 0, mana: 0 });
        expect(stack.rpBudget.enrin).toBe(4);
    });
});

describe('Instant keyword (interrupt)', () => {
    it('resolves immediately before the interrupted action', () => {
        const stack = createReactionStack<TestWorld>({ ayra: 4 });
        const world = freshWorld();

        pushAction(stack, ayraHeavyAttack());
        pushInstant(stack, ayraFeint()); // invalidates the attack's target

        const result = resolveStack(stack, world);

        expect(result.resolutions[0]).toEqual({ frameId: 'ayra-feint', status: 'resolved' });
        expect(result.resolutions[1]).toEqual(
            expect.objectContaining({
                frameId: 'ayra-heavy-attack',
                status: 'cancelled',
                refund: { ap: 2, rp: 0, mana: 0 },
            }),
        );
        // "The current action is cancelled and refunded if the target becomes
        //  invalid" — the attack never executed, so Enrin took no damage.
        expect(result.finalState.enrinHp).toBe(20);
        expect(world.log).toEqual(['ayra-feint']);
    });

    it('lets the action below resolve when the instant does not invalidate it', () => {
        const stack = createReactionStack<TestWorld>();
        const world = freshWorld();

        pushAction(stack, ayraHeavyAttack());
        pushInstant(stack, logFrame('enrin-smoke', 'instant', 'enrin', { ap: 0, rp: 0, mana: 0 }));

        const result = resolveStack(stack, world);

        expect(result.resolutions.map((r) => [r.frameId, r.status])).toEqual([
            ['enrin-smoke', 'resolved'],
            ['ayra-heavy-attack', 'resolved'],
        ]);
        expect(result.finalState.enrinHp).toBe(12); // 20 - 8
    });
});

describe('rulebook example — Ayra vs Enrin (Reactions)', () => {
    it('Evasive Maneuver resolves first, cancelling and refunding the Heavy Attack', () => {
        const stack = createReactionStack<TestWorld>({ ayra: 4, enrin: 7 });
        const world = freshWorld(); // Enrin adjacent: 5 ft, inside melee reach

        // "Ayra uses 2 AP to attack Enrin with a Heavy Attack from her sword."
        pushAction(stack, ayraHeavyAttack());
        // "Enrin uses 1 RP in response ... to use her Evasive Maneuver skill."
        pushReaction(stack, enrinEvasiveManeuver());

        const result = resolveStack(stack, world);

        // "Since it was activated last, Enrin's reaction activates before
        //  Ayra's attack does and she makes her movement."
        expect(result.resolutions.map((r) => r.frameId)).toEqual([
            'enrin-evasive-maneuver',
            'ayra-heavy-attack',
        ]);
        expect(result.resolutions[0].status).toBe('resolved');
        expect(distanceFt(result.finalState.ayra, result.finalState.enrin)).toBe(10);

        // "Because the attack is now no longer valid due to Enrin no longer
        //  being in range, the attack is cancelled and Ayra is refunded the
        //  2 AP she spent on the attack."
        expect(result.resolutions[1].status).toBe('cancelled');
        expect(result.resolutions[1].refund).toEqual({ ap: 2, rp: 0, mana: 0 });
        expect(result.resolutions[1].reason).toBe('Enrin is out of melee reach of the Heavy Attack');

        // "treated as if it was not used" — the attack never dealt damage.
        expect(result.finalState.enrinHp).toBe(20);
        expect(world.log).toEqual(['enrin-evasive-maneuver']);
    });
});

describe('edge cases', () => {
    it('resolving an empty stack returns the initial state untouched', () => {
        const stack = createReactionStack<TestWorld>();
        const world = freshWorld();

        expect(resolveStack(stack, world)).toEqual({ finalState: world, resolutions: [] });
    });
});