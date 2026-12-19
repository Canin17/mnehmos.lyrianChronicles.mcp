/**
 * P6.3 — Lyrian Chronicles v0.13.3 AP/RP turn economy & Upkeep ticks.
 *
 * Verifies the CombatEngine's Lyrian turn boundary machinery:
 *   - AP regains at the start of each turn, tier-correct (PC/heroic/boss up
 *     to maxAp, normally 4; grunt up to 2) — and modified by the P6.9
 *     start-of-turn condition tick (Daze regen penalty, Stun zeroing).
 *   - RP is set ONLY at combat start (or restored after Surprise) and never
 *     regenerates at the start of subsequent rounds.
 *   - The Lyrian round clock: "Each round in an encounter is 10 seconds."
 *   - Start-of-turn resets: per-round ability trackers + the per-turn
 *     windows (Defend / Dual Wield / Overwatch).
 *   - Upkeep processing: pay from the refreshed pools, auto-drop when the
 *     pools cannot pay, voluntary drop ("not considered an action").
 *   - The P6.9 start/end-of-turn condition ticks fire at Lyrian turn
 *     boundaries (Regrowth heal, Burning damage, Stun zero + RP refund,
 *     Daze recovery penalty), with legacy 5e encounters skipping it all.
 *
 * Canon (rulebook-0.13.3.md):
 *   - §What is an encounter: "Each round in an encounter is 10 seconds long."
 *   - §AP and RP: "At the start of combat and at the beginning of each
 *     Heroic character's turn, they regain AP up to their max, normally
 *     4 AP." / "RP is only gained at the start of combat. Players and most
 *     Heroic enemies have a max RP equal to 2 + Agility." / "Non-heroic
 *     characters have a lower max, only 2 AP and 1 RP."
 *   - Defend: "3 AP: Your next basic Dodge or Block before the start of
 *     your next turn costs 0 RP." / Overwatch: "a 90 degree 90ft long cone
 *     until the start of your next turn." / Dual Wield: "Once on your turn..."
 *   - §Escape: "Dropping upkeep is not considered an action, but paying
 *     upkeep is."
 *   - Grapple: "This effect ends at the start of your next turn unless you
 *     pay Upkeep 4 AP. You may end this effect at any time for 0 RP."
 *   - Daze: "You immediately lose 1 AP. If you do not have any AP, you
 *     instead regen 1 less AP at the start of your next turn."
 *   - Stun: "Your AP, AP recovery and RP is set to 0 when afflicted by
 *     this." / Weakened: "When it ends, you regain any unused RP lost from
 *     this effect."
 *   - Regrowth: "You heal for 3+Focus (of the one who applied it) at the
 *     start of your turn." / Burning: "A Burning character takes X damage
 *     at the end of their turn."
 */
import { describe, it, expect } from 'vitest';
import {
    CombatEngine,
    LYRIAN_ROUND_DURATION_SECONDS,
    type CombatParticipant
} from '../../../src/engine/combat/engine';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };

type EmittedEvent = Record<string, unknown>;

function makeEngine(events: EmittedEvent[] = []): CombatEngine {
    return new CombatEngine('p6-3-ap-rp', {
        publish: (_topic, payload) => { events.push(payload as EmittedEvent); }
    });
}

function heroParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'hero', name: 'Hero', initiativeBonus: 0, initiative: 20,
        hp: 30, maxHp: 30, conditions: [], isEnemy: false,
        unitTier: 'pc', mainStats: PC_STATS,
        ...overrides
    };
}

function gruntParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'grunt-1', name: 'Grunt', initiativeBonus: 0, initiative: 19,
        hp: 12, maxHp: 12, conditions: [], isEnemy: true,
        unitTier: 'grunt', mainStats: GRUNT_STATS,
        ...overrides
    };
}

function participant(engine: CombatEngine, id: string): CombatParticipant {
    return engine.getState()!.participants.find(p => p.id === id)!;
}

// ═══════════════════════════════════════════════════════════════════════════
// AP REFILL AT START OF TURN
// ═══════════════════════════════════════════════════════════════════════════

describe('AP refill at start of turn (P6.3)', () => {
    it('PC regains AP to its max (4) every round; the grunt regains to its 2 AP cap', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const state = engine.getState()!;
        const hero = participant(engine, 'hero');
        const grunt = participant(engine, 'grunt-1');

        // The round-1 index-0 participant's turn start is the pre-existing
        // unprocessed case (P6.1 convention) — simulate spent pools.
        hero.ap = 1;
        grunt.ap = 0;

        // hero -> grunt (round 1): the grunt's turn start regains its 2 AP.
        engine.nextTurnWithConditions();
        expect(state.round).toBe(1);
        expect(grunt.ap).toBe(2);

        // Spend both pools again, then wrap the round.
        hero.ap = 0;
        grunt.ap = 0;
        engine.nextTurnWithConditions(); // grunt -> hero (round 2): wrap
        expect(state.round).toBe(2);
        expect(hero.ap).toBe(4); // "regain AP up to their max, normally 4 AP"

        // Round 2 -> Round 3: spend both again; both refill at their turn starts.
        hero.ap = 0;
        grunt.ap = 0;
        engine.nextTurnWithConditions(); // hero -> grunt (round 2)
        expect(grunt.ap).toBe(2);
        engine.nextTurnWithConditions(); // grunt -> hero (round 3): wrap
        expect(state.round).toBe(3);
        expect(hero.ap).toBe(4);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// RP PERSISTENCE ACROSS ROUNDS
// ═══════════════════════════════════════════════════════════════════════════

describe('RP persistence across rounds (P6.3)', () => {
    it('RP is set only at combat start — spent RP never regenerates at round wrap', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const state = engine.getState()!;
        const hero = participant(engine, 'hero');
        const grunt = participant(engine, 'grunt-1');

        // "RP is only gained at the start of combat." Tier ceilings:
        // PC 2 + Agility(4) = 6; grunt 1.
        expect(hero.rp).toBe(6);
        expect(grunt.rp).toBe(1);

        // Spend RP on reactions.
        hero.rp = 2;
        grunt.rp = 0;

        // Two turn advances wrap the round (hero -> grunt -> hero).
        engine.nextTurnWithConditions();
        engine.nextTurnWithConditions();
        expect(state.round).toBe(2);
        expect(hero.rp).toBe(2); // never regenerates
        expect(grunt.rp).toBe(0);
    });

    it('Surprise: 0 RP at combat start, restored on the first turn — then persists', () => {
        const engine = makeEngine();
        engine.startEncounter(
            [heroParticipant(), gruntParticipant()],
            { surprise: { surprisedActorIds: ['hero'] } }
        );
        const state = engine.getState()!;
        const hero = participant(engine, 'hero');

        // "considered to have 0 RP until they take their first turn in the
        // battle or are attacked once."
        expect(hero.rp).toBe(0);
        expect(hero.isSurprised).toBe(true);

        // The hero's first turn (round 2) restores the RP one-shot.
        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): turn start
        expect(hero.rp).toBe(6);
        expect(hero.isSurprised).toBe(false);

        // Spent RP still never regenerates.
        hero.rp = 1;
        engine.nextTurnWithConditions();
        engine.nextTurnWithConditions();
        expect(state.round).toBe(3);
        expect(hero.rp).toBe(1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// ROUND CLOCK
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian round clock (P6.3)', () => {
    it('each round is 10 seconds; the clock advances with the round counter', () => {
        expect(LYRIAN_ROUND_DURATION_SECONDS).toBe(10);

        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        expect(engine.getLyrianRoundClock()).toEqual({
            round: 1,
            roundDurationSeconds: 10,
            elapsedSeconds: 0
        });

        engine.nextTurnWithConditions();
        engine.nextTurnWithConditions(); // round 2
        expect(engine.getLyrianRoundClock()).toEqual({
            round: 2,
            roundDurationSeconds: 10,
            elapsedSeconds: 10
        });

        engine.nextTurnWithConditions();
        engine.nextTurnWithConditions(); // round 3
        expect(engine.getLyrianRoundClock().elapsedSeconds).toBe(20);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// START-OF-TURN RESETS
// ═══════════════════════════════════════════════════════════════════════════

describe('Start-of-turn resets (P6.3)', () => {
    it('each turn start clears the per-round trackers and the per-turn windows', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const state = engine.getState()!;
        const hero = participant(engine, 'hero');
        const grunt = participant(engine, 'grunt-1');

        // Dirty every per-turn/per-round Lyrian field on both participants.
        for (const p of [hero, grunt]) {
            p.usedAbilitiesThisRound = ['Fireball'];
            p.usedHalfRapidTargets = { 'half-rapid-1': ['other'] };
            p.freeDefenseActive = true;
            p.dualWieldUsedThisTurn = true;
            p.overwatchCone = { angleDeg: 90, rangeFt: 90 };
        }

        // hero -> grunt (round 1 — NO round wrap): the grunt's turn start
        // clears its own trackers/windows mid-round.
        engine.nextTurnWithConditions();
        expect(state.round).toBe(1);
        expect(grunt.usedAbilitiesThisRound).toEqual([]);
        expect(grunt.usedHalfRapidTargets).toEqual({});
        expect(grunt.freeDefenseActive).toBe(false);
        expect(grunt.dualWieldUsedThisTurn).toBe(false);
        expect(grunt.overwatchCone).toBeNull();
        // The hero's fields wait for the hero's own turn start.
        expect(hero.freeDefenseActive).toBe(true);
        expect(hero.overwatchCone).toEqual({ angleDeg: 90, rangeFt: 90 });

        // grunt -> hero (round 2): the hero's turn start clears theirs.
        engine.nextTurnWithConditions();
        expect(state.round).toBe(2);
        expect(hero.usedAbilitiesThisRound).toEqual([]);
        expect(hero.usedHalfRapidTargets).toEqual({});
        expect(hero.freeDefenseActive).toBe(false);
        expect(hero.dualWieldUsedThisTurn).toBe(false);
        expect(hero.overwatchCone).toBeNull();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// UPKEEP TICKS
// ═══════════════════════════════════════════════════════════════════════════

describe('Upkeep ticks (P6.3)', () => {
    const GRAPPLE = { id: 'grapple', name: 'Grapple', apCost: 4 };
    const FAN_OF_FLAMES = { id: 'fan-of-flames', name: 'Fan of Flames', manaCost: 2, rpCost: 1 };

    it('pays affordable upkeeps from the refreshed pools at turn start', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({ activeUpkeeps: [GRAPPLE, FAN_OF_FLAMES] }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        // Spend everything; the turn-start AP regain refills AP (mana/RP do
        // not regenerate), then the upkeeps pay from the refreshed pools.
        hero.ap = 0;
        hero.mana = 5;
        hero.rp = 2;
        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): turn start

        expect(hero.ap).toBe(0);   // 4 regained - 4 AP Grapple upkeep
        expect(hero.mana).toBe(3); // 5 - 2 Fan of Flames
        expect(hero.rp).toBe(1);   // 2 - 1 Fan of Flames
        expect(hero.activeUpkeeps).toEqual([GRAPPLE, FAN_OF_FLAMES]);
        expect(events.filter(e => e.type === 'upkeep_paid')).toHaveLength(2);
        expect(events.filter(e => e.type === 'upkeep_dropped')).toHaveLength(0);
    });

    it('auto-drops an upkeep the refreshed pools cannot pay', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({
                activeUpkeeps: [{ id: 'heavy', name: 'Heavy Upkeep', manaCost: 99 }]
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');
        hero.mana = 5;

        engine.nextTurnWithConditions();
        engine.nextTurnWithConditions(); // -> hero (round 2): turn start

        expect(hero.activeUpkeeps).toEqual([]); // "If you don't, the effect is terminated"
        expect(hero.ap).toBe(4); // AP regained, no AP cost paid
        const dropped = events.filter(e => e.type === 'upkeep_dropped');
        expect(dropped).toHaveLength(1);
        expect(dropped[0]).toMatchObject({
            participantId: 'hero',
            upkeepId: 'heavy',
            reason: 'insufficient-resources'
        });
    });

    it('dropUpkeep ends an effect for free — "not considered an action"', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({ activeUpkeeps: [GRAPPLE] }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        // "You may end this effect at any time for 0 RP." — no turn boundary,
        // no cost, no action-economy gate.
        const result = engine.dropUpkeep('hero', 'grapple');
        expect(result.ok).toBe(true);
        expect(hero.activeUpkeeps).toEqual([]);
        expect(hero.ap).toBe(4); // untouched — dropping costs nothing
        const dropped = events.filter(e => e.type === 'upkeep_dropped');
        expect(dropped).toHaveLength(1);
        expect(dropped[0]).toMatchObject({ participantId: 'hero', upkeepId: 'grapple', reason: 'voluntary' });

        // Unknown upkeep / participant -> error results.
        expect(engine.dropUpkeep('hero', 'grapple').ok).toBe(false);
        expect(engine.dropUpkeep('nobody', 'grapple').ok).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CONDITION TICKS AT TURN BOUNDARIES
// ═══════════════════════════════════════════════════════════════════════════

describe('Condition ticks at Lyrian turn boundaries (P6.3)', () => {
    it('start of turn: Regrowth heals 3 + the applier Focus', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({
                hp: 10,
                lyrianConditions: [{ id: 'regrowth', value: 0, applierFocus: 4, sourceId: 'hero' }]
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): start-of-turn tick

        expect(hero.hp).toBe(17); // 10 + 3 + Focus(4)
        expect(events.some(e => e.type === 'healed' && e.amount === 7)).toBe(true);
    });

    it('Stun zeroes AP/RP at turn start and refunds the lost RP when it ends', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({
                // Stun applied during the hero's round-1 turn: rpLost
                // snapshots the RP at application; 1 round of end-phase
                // duration left after the first end-of-turn tick.
                lyrianConditions: [{ id: 'stun', value: 0, rpLost: 6, roundsRemaining: 2, expiresAt: 'end' }]
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');
        hero.ap = 3;
        hero.rp = 6;

        // hero's end of turn (round 1): the Stun duration ticks 2 -> 1.
        engine.nextTurnWithConditions();
        expect(hero.lyrianConditions?.some(c => c.id === 'stun')).toBe(true);

        // Round 2, hero's turn start: "Your AP, AP recovery and RP is set
        // to 0 when afflicted by this."
        engine.nextTurnWithConditions();
        expect(engine.getState()!.round).toBe(2);
        expect(hero.ap).toBe(0);
        expect(hero.rp).toBe(0);

        // hero's end of turn (round 2): the Stun expires — "you regain any
        // unused RP lost from this effect."
        engine.nextTurnWithConditions();
        expect(hero.rp).toBe(6);
        expect(hero.lyrianConditions?.some(c => c.id === 'stun')).toBe(false);
    });

    it('Daze: "regen 1 less AP at the start of your next turn"', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({ lyrianConditions: [{ id: 'daze', value: 0, dazeRegenPenalty: true }] }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');
        hero.ap = 0;

        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): recovery -1

        expect(hero.ap).toBe(3); // maxAp(4) + apRecoveryDelta(-1)
    });

    it('end of turn: Burning deals X damage and the duration decrements', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({
                lyrianConditions: [{ id: 'burning', value: 3, roundsRemaining: 2, expiresAt: 'end' }]
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        // hero's end of turn (round 1): Burning 3 damage + duration 2 -> 1.
        engine.nextTurnWithConditions();
        expect(hero.hp).toBe(27);
        expect(events.some(e => e.type === 'damage_applied' && e.amount === 3)).toBe(true);
        expect(hero.lyrianConditions?.find(c => c.id === 'burning')?.roundsRemaining).toBe(1);
    });

    // AUDIT-FIX-2 (lore audit #3, RB L941): the Laceration Injury is
    // participant state, not a condition — its start-of-turn tick fires even
    // with zero Lyrian conditions, and only when all AP was spent.
    it('start of turn: Laceration Injury deals 1d6 true damage after a full-AP turn', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({
                hp: 30,
                hasLacerationInjury: true,
                spentAllApThisTurn: true,
                ap: 0 // AP recovery runs AFTER the tick
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): start-of-turn tick

        // "If you use all of your available AP in a turn you immediately
        // receive 1d6 true damage." — 30 HP minus 1d6, reported like a
        // condition tick even with an empty lyrianConditions list.
        expect(hero.hp).toBeGreaterThanOrEqual(24);
        expect(hero.hp).toBeLessThanOrEqual(29);
        expect(events.some(e => e.type === 'damage_applied')).toBe(true);
    });

    it('start of turn: Laceration Injury is dormant while AP remains', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({
                hp: 30,
                hasLacerationInjury: true,
                spentAllApThisTurn: false,
                ap: 4
            }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');

        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2): no full-AP spend

        expect(hero.hp).toBe(30); // the injury never triggered
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// LEGACY GATING
// ═══════════════════════════════════════════════════════════════════════════

describe('Legacy 5e encounters skip the Lyrian turn economy (P6.3)', () => {
    it('no upkeep processing, no per-turn Lyrian resets', () => {
        const engine = makeEngine();
        engine.startEncounter([
            { id: 'hero', name: 'Hero', initiativeBonus: 0, initiative: 20, hp: 30, maxHp: 30, conditions: [], isEnemy: false },
            { id: 'grunt-1', name: 'Grunt', initiativeBonus: 0, initiative: 19, hp: 12, maxHp: 12, conditions: [], isEnemy: true }
        ]);
        const state = engine.getState()!;
        expect(state.ruleset).toBe('legacy');
        const hero = participant(engine, 'hero');

        hero.activeUpkeeps = [{ id: 'g', name: 'G', apCost: 4 }];
        hero.overwatchCone = { angleDeg: 90, rangeFt: 90 };

        engine.nextTurnWithConditions(); // -> grunt (round 1)
        engine.nextTurnWithConditions(); // -> hero (round 2)

        // Neither the upkeep nor the Overwatch cone is touched in legacy mode.
        expect(hero.activeUpkeeps).toEqual([{ id: 'g', name: 'G', apCost: 4 }]);
        expect(hero.overwatchCone).toEqual({ angleDeg: 90, rangeFt: 90 });
    });
});