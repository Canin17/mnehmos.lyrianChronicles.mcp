/**
 * Lyrian Chronicles v0.13.3 — Conditions & Status Keywords engine tests (P6.9).
 *
 * Canon: rulebook-0.13.3.md § "Buffs, Debuffs and Conditions" (L174-178):
 * "Any effects with the same name do not stack, only apply the highest
 * value. Effects with a different number are still considered the same
 * effect." § "General Rules" (L23): "Unless stated otherwise, always round
 * down. ... effects from the same source or with the same name do not
 * stack." § "AP and RP" (L506-516): "At the start of combat and at the
 * beginning of each Heroic character's turn, they regain AP up to their
 * max, normally 4 AP." / "RP is only gained at the start of combat."
 * § "Potency": "The potency of an ability ... equal to 11+The caster's
 * Focus. When resisting an effect, the target rolls a save. A save is
 * 2d10+Toughness."
 *
 * Per-condition mechanics: the keywords.json v0.13.3 descriptions (committed
 * in config/lyrian-v0.13.3-runtime.json) — every LYRIAN_CONDITION_CATALOG
 * entry is re-asserted verbatim against the catalog by this suite, and the
 * rulebook canon lines are pinned from the catalog lore entries (no wiki
 * checkout needed in CI).
 */
import { describe, it, expect } from 'vitest';
import {
    LYRIAN_CONDITION_CATALOG,
    LYRIAN_CONDITION_IDS,
    applyLyrianCondition,
    removeLyrianCondition,
    clearBurningAction,
    consumeSanctifyStack,
    tickStartOfTurnConditions,
    tickEndOfTurnConditions,
    aggregateConditionModifiers,
    type ActiveLyrianCondition,
    type LyrianConditionId,
    type LyrianConditionRng,
    type LyrianConditionHealEvent,
} from '../../../src/engine/combat/lyrian-conditions';
import { findLyrianKeyword, findLyrianLore } from '../../../src/content/lyrian-catalog';
import { resolveLyrianAttack } from '../../../src/engine/combat/lyrian-attack-resolver';
import {
    computeLyrianDerivedStats,
    type LyrianDerivedStatsInput,
} from '../../../src/engine/lyrian/derived-stats';

/** Deterministic die roller: faces cycle, clamped to the die's sides. */
function fixedRng(faces: number[]): LyrianConditionRng {
    let index = 0;
    return {
        rollDie: (sides: number) => {
            const face = faces[index++ % faces.length];
            return Math.min(Math.max(1, face), sides);
        },
    };
}

// ---------------------------------------------------------------------------
// Catalog — the 31 conditions, verbatim canon
// ---------------------------------------------------------------------------

describe('LYRIAN_CONDITION_CATALOG', () => {
    it('covers exactly the 31 Lyrian status conditions', () => {
        expect(LYRIAN_CONDITION_IDS).toHaveLength(31);
        expect(Object.keys(LYRIAN_CONDITION_CATALOG)).toHaveLength(31);
        expect(new Set(LYRIAN_CONDITION_IDS)).toEqual(
            new Set(Object.keys(LYRIAN_CONDITION_CATALOG)),
        );
        // Canonical order is alphabetical — the engine's deterministic event order.
        expect([...LYRIAN_CONDITION_IDS].sort()).toEqual([...LYRIAN_CONDITION_IDS]);
    });

    it('matches the committed catalog keyword records (name, category, parameter, verbatim description)', () => {
        for (const id of LYRIAN_CONDITION_IDS) {
            const def = LYRIAN_CONDITION_CATALOG[id];
            const keyword = findLyrianKeyword(id);
            expect(keyword, `keyword record for ${id}`).toBeDefined();
            expect(def.slug).toBe(id);
            expect(def.name).toBe(keyword!.name);
            expect(def.category).toBe(keyword!.category);
            expect(def.parameterized).toBe(keyword!.hasParameter);
            expect(def.description).toBe(keyword!.description);
        }
    });

    it('marks exactly the 9 parameterized conditions', () => {
        const parameterized = LYRIAN_CONDITION_IDS.filter(
            (id) => LYRIAN_CONDITION_CATALOG[id].parameterized,
        );
        expect(parameterized).toEqual([
            'blinded',
            'burning',
            'expose',
            'hellfire',
            'illumination',
            'soaked',
            'stagger',
            'static',
            'sunder',
        ]);
    });

    it('preserves the canon text quirks verbatim', () => {
        // U+2019 apostrophes and the "Lighting" typo are upstream canon.
        expect(LYRIAN_CONDITION_CATALOG.hellfire.description).toContain(
            'before the end of the target\u2019s next turn',
        );
        expect(LYRIAN_CONDITION_CATALOG.mandate.description).toContain(
            'If you don\u2019t, you have defied the mandate.',
        );
        expect(LYRIAN_CONDITION_CATALOG.soaked.description).toContain(
            'additional damage when taking Lighting damage',
        );
        expect(LYRIAN_CONDITION_CATALOG.expose.description).toContain(
            'reducing normal crit threshold from 20\u219219',
        );
    });
});

describe('canon rules the engine encodes', () => {
    it('non-stacking: same name keeps only the highest value (rulebook lore + engine)', () => {
        const lore = findLyrianLore('rulebook-buffs-debuffs-and-conditions')!;
        expect(lore.body).toContain(
            'Any effects with the same name do not stack, only apply the highest value.',
        );
        let state = applyLyrianCondition([], { id: 'burning', value: 2 }).conditions;
        state = applyLyrianCondition(state, { id: 'burning', value: 5 }).conditions;
        expect(state).toHaveLength(1);
        expect(state[0].value).toBe(5);
        state = applyLyrianCondition(state, { id: 'burning', value: 3 }).conditions;
        expect(state[0].value).toBe(5);
    });

    it('saves: potency is 11 + Focus, a save is 2d10 + Toughness (rulebook lore + engine)', () => {
        const lore = findLyrianLore('rulebook-potency')!;
        expect(lore.body).toContain('11+The caster\u2019s Focus');
        expect(lore.body).toContain('A save is 2d10+Toughness.');
        const state: ActiveLyrianCondition[] = [
            { id: 'sunder', value: 2, saveEnds: true, applierFocus: 2 },
        ];
        const fail = tickEndOfTurnConditions(state, { toughness: 4 }, fixedRng([1, 1]));
        expect(fail.saves[0].save.potency).toBe(13); // 11 + 2
        expect(fail.saves[0].save.saveTotal).toBe(6); // 1 + 1 + 4
        expect(fail.saves[0].save.succeeded).toBe(false);
        expect(fail.saves[0].ended).toBe(false);
        expect(fail.conditions).toHaveLength(1);
        const win = tickEndOfTurnConditions(state, { toughness: 4 }, fixedRng([10, 10]));
        expect(win.saves[0].save.saveTotal).toBe(24); // 10 + 10 + 4
        expect(win.saves[0].save.succeeded).toBe(true);
        expect(win.saves[0].ended).toBe(true);
        expect(win.conditions).toHaveLength(0);
    });

    it('AP recovery: characters regain AP up to their max, normally 4 AP (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-ap-and-rp')!;
        expect(lore.body).toContain('regain AP up to their max, normally 4 AP');
        expect(lore.body).toContain('RP is only gained at the start of combat');
    });

    it('general rules: round down; same name/source effects do not stack (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-general-rules')!;
        expect(lore.body).toContain('always round down');
        expect(lore.body).toContain(
            'effects from the same source or with the same name do not stack',
        );
    });
});

// ---------------------------------------------------------------------------
// applyLyrianCondition
// ---------------------------------------------------------------------------

describe('applyLyrianCondition', () => {
    it('applies a non-parameterized condition with value 0', () => {
        const result = applyLyrianCondition([], { id: 'bleeding' });
        expect(result.applied).toBe(true);
        expect(result.conditions).toHaveLength(1);
        expect(result.conditions[0]).toMatchObject({ id: 'bleeding', value: 0 });
    });

    it('throws on an unknown id and on a parameterized condition without X', () => {
        expect(() =>
            applyLyrianCondition([], { id: 'no-such-condition' as LyrianConditionId }),
        ).toThrow(/Unknown Lyrian condition/);
        expect(() => applyLyrianCondition([], { id: 'blinded' })).toThrow(/value/i);
        expect(() => applyLyrianCondition([], { id: 'burning', value: 0 })).toThrow(
            /value/i,
        );
    });

    it('defaults Expose to its canon base value 1', () => {
        // "The target's crit threshold is reduced by the expose value (base 1, ...)"
        const result = applyLyrianCondition([], { id: 'expose' });
        expect(result.conditions[0].value).toBe(1);
    });

    it('enforces the general non-stacking rule: highest X wins, ties keep the first', () => {
        const state = applyLyrianCondition([], { id: 'blinded', value: 3 }).conditions;
        const higher = applyLyrianCondition(state, { id: 'blinded', value: 5 });
        expect(higher.applied).toBe(true);
        expect(higher.conditions).toHaveLength(1);
        expect(higher.conditions[0].value).toBe(5);

        const lower = applyLyrianCondition(higher.conditions, { id: 'blinded', value: 3 });
        expect(lower.applied).toBe(false);
        expect(lower.reason).toBe('suppressed-same-name');
        expect(lower.keptValue).toBe(5);
        expect(lower.conditions[0].value).toBe(5);
    });

    it('suppresses a re-application of the same non-parameterized condition', () => {
        const state = applyLyrianCondition([], { id: 'bleeding' }).conditions;
        const again = applyLyrianCondition(state, { id: 'bleeding' });
        expect(again.applied).toBe(false);
        expect(again.reason).toBe('suppressed-same-name');
        expect(again.keptValue).toBe(0);
    });

    it('stacks Sanctify (the canon exception: "the stacks of this debuff")', () => {
        const first = applyLyrianCondition([], {
            id: 'sanctify',
            applierFocus: 2,
            sourceId: 'priest1',
        });
        expect(first.conditions[0]).toMatchObject({
            id: 'sanctify',
            value: 1,
            applierFocus: 2,
            sourceId: 'priest1',
        });
        const second = applyLyrianCondition(first.conditions, { id: 'sanctify' });
        expect(second.conditions).toHaveLength(1);
        expect(second.conditions[0].value).toBe(2);
    });

    it('Daze: immediate -1 AP with AP to lose; regen penalty when at 0 AP', () => {
        // "You immediately lose 1 AP. If you do not have any AP, you instead
        // regen 1 less AP at the start of your next turn."
        const withAp = applyLyrianCondition([], { id: 'daze', currentAp: 2 });
        expect(withAp.apDelta).toBe(-1);
        expect(withAp.conditions[0].dazeRegenPenalty).toBe(false);
        expect(withAp.conditions[0].dazeImmuneRounds).toBe(1);

        const noAp = applyLyrianCondition([], { id: 'daze', currentAp: 0 });
        expect(noAp.apDelta).toBe(0);
        expect(noAp.conditions[0].dazeRegenPenalty).toBe(true);

        const unspecified = applyLyrianCondition([], { id: 'daze' });
        expect(unspecified.apDelta).toBe(-1);
    });

    it('Daze: immune until the end of their next turn', () => {
        const applied = applyLyrianCondition([], { id: 'daze', currentAp: 2 });
        const rejected = applyLyrianCondition(applied.conditions, { id: 'daze' });
        expect(rejected.applied).toBe(false);
        expect(rejected.reason).toBe('daze-immune');

        const endTick = tickEndOfTurnConditions(applied.conditions, {});
        expect(endTick.expired.map((e) => e.id)).toContain('daze');
        const fresh = applyLyrianCondition(endTick.conditions, { id: 'daze', currentAp: 3 });
        expect(fresh.applied).toBe(true);
        expect(fresh.apDelta).toBe(-1);
    });

    it('Stun: AP, AP recovery and RP set to 0; RP lost is tracked for the refund', () => {
        const result = applyLyrianCondition([], { id: 'stun', currentAp: 3, currentRp: 2 });
        expect(result.apDelta).toBe(-3);
        expect(result.rpDelta).toBe(-2);
        expect(result.conditions[0].rpLost).toBe(2);
    });

    it('Weakened: maximum AP 2 / maximum RP 1 clip; RP lost is tracked', () => {
        const result = applyLyrianCondition([], { id: 'weakened', currentAp: 4, currentRp: 3 });
        expect(result.apDelta).toBe(-2);
        expect(result.rpDelta).toBe(-2);
        expect(result.conditions[0].rpLost).toBe(2);
    });

    it('Shaken: clips current AP to the reduced maximum (normally 4 AP)', () => {
        const clipped = applyLyrianCondition([], { id: 'shaken', currentAp: 4 });
        expect(clipped.apDelta).toBe(-1); // max AP 4 -> 3
        const below = applyLyrianCondition([], { id: 'shaken', currentAp: 2 });
        expect(below.apDelta).toBe(0); // already at or below the reduced max
        const custom = applyLyrianCondition([], { id: 'shaken', currentAp: 4, maxAp: 2 });
        expect(custom.apDelta).toBe(-3); // max AP 2 -> 1, clipped from 4
    });

    it('persists source, applier Focus, durations, expiry phase, save-end and weapon facts', () => {
        const result = applyLyrianCondition([], {
            id: 'disarm',
            sourceId: 'knight1',
            weaponId: 'longsword',
            applierFocus: 2,
            roundsRemaining: 3,
            expiresAt: 'end',
            saveEnds: true,
        });
        expect(result.conditions[0]).toMatchObject({
            id: 'disarm',
            value: 0,
            sourceId: 'knight1',
            weaponId: 'longsword',
            applierFocus: 2,
            roundsRemaining: 3,
            expiresAt: 'end',
            saveEnds: true,
        });
    });

    it('never mutates the input state', () => {
        const state: ActiveLyrianCondition[] = [{ id: 'blinded', value: 3 }];
        const before = JSON.parse(JSON.stringify(state));
        applyLyrianCondition(state, { id: 'blinded', value: 5 });
        expect(state).toEqual(before);
    });
});

// ---------------------------------------------------------------------------
// removeLyrianCondition / clearBurningAction / consumeSanctifyStack
// ---------------------------------------------------------------------------

describe('removeLyrianCondition', () => {
    it('removes the condition and reports it', () => {
        const state = applyLyrianCondition([], { id: 'bleeding' }).conditions;
        const result = removeLyrianCondition(state, 'bleeding');
        expect(result.removed).toBe(true);
        expect(result.condition?.id).toBe('bleeding');
        expect(result.conditions).toHaveLength(0);
        expect(state).toHaveLength(1); // input not mutated
    });

    it('reports not-found for an absent condition', () => {
        const result = removeLyrianCondition([], 'bleeding');
        expect(result.removed).toBe(false);
        expect(result.reason).toBe('not-found');
    });

    it('Petrify needs an explicit removal ("only by things that explicitly state it")', () => {
        const state = applyLyrianCondition([], { id: 'petrify' }).conditions;
        const normal = removeLyrianCondition(state, 'petrify');
        expect(normal.removed).toBe(false);
        expect(normal.reason).toBe('petrify-explicit-only');
        const explicit = removeLyrianCondition(state, 'petrify', {
            explicitPetrifyRemoval: true,
        });
        expect(explicit.removed).toBe(true);
    });

    it('refunds the RP lost to Stun when it ends', () => {
        // "When it ends, you regain any unused RP lost from this effect."
        const state = applyLyrianCondition([], { id: 'stun', currentRp: 2 }).conditions;
        const result = removeLyrianCondition(state, 'stun');
        expect(result.rpRefund).toBe(2);
    });
});

describe('clearBurningAction', () => {
    it('removes Burning for 1 AP', () => {
        // "They may spend 1 AP to remove this effect."
        const state = applyLyrianCondition([], { id: 'burning', value: 3 }).conditions;
        const result = clearBurningAction(state, 2);
        expect(result.cleared).toBe('burning');
        expect(result.apSpent).toBe(1);
        expect(result.conditions).toHaveLength(0);
    });

    it('reports no-ap and no-burning without spending', () => {
        expect(clearBurningAction([], 0).reason).toBe('no-ap');
        expect(clearBurningAction([], 2).reason).toBe('no-burning');
    });

    it('Hellfire: removable within the grace window, locked after it', () => {
        // "it can no longer be removed the normal way if not removed before
        // the end of the target's next turn"
        const state = applyLyrianCondition([], { id: 'hellfire', value: 3 }).conditions;
        expect(state[0].apRemovalRoundsRemaining).toBe(1);
        const fresh = clearBurningAction(state, 1);
        expect(fresh.cleared).toBe('hellfire');
        expect(fresh.apSpent).toBe(1);

        const endTick = tickEndOfTurnConditions(state, {});
        expect(endTick.conditions[0].apRemovalRoundsRemaining).toBe(0);
        const locked = clearBurningAction(endTick.conditions, 1);
        expect(locked.cleared).toBeNull();
        expect(locked.reason).toBe('hellfire-locked');
        expect(locked.apSpent).toBe(0);
    });

    it('Hellfire on Burning-immune enemies stays removable after the window', () => {
        // "Hellfire can be applied to enemies immune to Burning, but it can
        // still be removed like normal even after a turn has passed."
        const state = applyLyrianCondition([], { id: 'hellfire', value: 3 }).conditions;
        const endTick = tickEndOfTurnConditions(state, {});
        const result = clearBurningAction(endTick.conditions, 1, { burningImmune: true });
        expect(result.cleared).toBe('hellfire');
        expect(result.apSpent).toBe(1);
    });
});

describe('consumeSanctifyStack', () => {
    it('heals 3 + the applier Focus and reduces the stacks by 1', () => {
        // "Attacks against you that hit heal an enemy attacker by 3+the
        // applier's focus. After this triggers, the stacks of this debuff are
        // reduced by 1."
        let state = applyLyrianCondition([], {
            id: 'sanctify',
            applierFocus: 2,
            sourceId: 'priest1',
        }).conditions;
        state = applyLyrianCondition(state, { id: 'sanctify' }).conditions; // 2 stacks
        expect(state[0].value).toBe(2);

        const first = consumeSanctifyStack(state);
        expect(first.healAmount).toBe(5);
        expect(first.applierId).toBe('priest1');
        expect(first.stacksRemaining).toBe(1);

        const second = consumeSanctifyStack(first.conditions);
        expect(second.stacksRemaining).toBe(0);
        expect(second.conditions.find((c) => c.id === 'sanctify')).toBeUndefined();
    });

    it('reports not-found without Sanctify', () => {
        const result = consumeSanctifyStack([]);
        expect(result.healAmount).toBeNull();
        expect(result.reason).toBe('not-found');
    });
});

// ---------------------------------------------------------------------------
// tickStartOfTurnConditions
// ---------------------------------------------------------------------------

describe('tickStartOfTurnConditions', () => {
    it('Bleeding deals 1d6 true damage at the start of turn', () => {
        // "You take 1d6 true damage at the start of your turn."
        const state: ActiveLyrianCondition[] = [{ id: 'bleeding', value: 0 }];
        const tick = tickStartOfTurnConditions(state, {}, fixedRng([4]));
        expect(tick.events).toHaveLength(1);
        expect(tick.events[0]).toMatchObject({
            kind: 'damage',
            conditionId: 'bleeding',
            amount: 4,
            dice: '1d6',
            faces: [4],
            damageType: 'true',
        });
    });

    it('Toxic deals 1d6 Full Pierce Poison damage at the start of turn', () => {
        // "A character suffering from Toxic takes 1d6 Full Pierce Poison
        // damage at the start of their turn."
        const state: ActiveLyrianCondition[] = [{ id: 'toxic', value: 0 }];
        const tick = tickStartOfTurnConditions(state, {}, fixedRng([6]));
        expect(tick.events[0]).toMatchObject({
            kind: 'damage',
            conditionId: 'toxic',
            amount: 6,
            dice: '1d6',
            damageType: 'poison',
            fullPierce: true,
        });
    });

    it('Regrowth heals 3 + the applier Focus at the start of turn', () => {
        // "You heal for 3+Focus (of the one who applied it) at the start of
        // your turn."
        const withFocus: ActiveLyrianCondition[] = [
            { id: 'regrowth', value: 0, applierFocus: 3, sourceId: 'cleric1' },
        ];
        const tick = tickStartOfTurnConditions(withFocus, {});
        expect(tick.events[0]).toMatchObject({
            kind: 'heal',
            conditionId: 'regrowth',
            amount: 6,
            applierId: 'cleric1',
        });

        const noFocus: ActiveLyrianCondition[] = [{ id: 'regrowth', value: 0 }];
        const plain = tickStartOfTurnConditions(noFocus, {});
        const event = plain.events[0] as LyrianConditionHealEvent;
        expect(event.amount).toBe(3);
        expect(event.applierId).toBeUndefined();
    });

    it('start-of-turn events fire in canonical (catalog) order', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'regrowth', value: 0 },
            { id: 'toxic', value: 0 },
            { id: 'bleeding', value: 0 },
        ];
        const tick = tickStartOfTurnConditions(state, {}, fixedRng([2, 3]));
        expect(tick.events.map((e) => e.conditionId)).toEqual([
            'bleeding',
            'toxic',
            'regrowth',
        ]);
    });

    it('Daze with no AP regens 1 less AP at the start of the next turn (one-shot)', () => {
        const applied = applyLyrianCondition([], { id: 'daze', currentAp: 0 }).conditions;
        const first = tickStartOfTurnConditions(applied, {});
        expect(first.resources.apRecoveryDelta).toBe(-1);
        expect(first.conditions.find((c) => c.id === 'daze')?.dazeRegenPenalty).toBeFalsy();
        const second = tickStartOfTurnConditions(first.conditions, {});
        expect(second.resources.apRecoveryDelta).toBe(0);
    });

    it('Stun zeroes AP recovery and the AP/RP pools', () => {
        // "Your AP, AP recovery and RP is set to 0 when afflicted by this."
        const applied = applyLyrianCondition([], { id: 'stun', currentAp: 3, currentRp: 2 })
            .conditions;
        const tick = tickStartOfTurnConditions(applied, {});
        expect(tick.resources).toEqual({
            apRecoveryDelta: 0,
            apRecoveryZero: true,
            apZero: true,
            rpZero: true,
        });
    });

    it('expires start-phase durations and reports RP refunds', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'daze', value: 0, expiresAt: 'start', roundsRemaining: 1 },
            { id: 'stun', value: 0, rpLost: 2, expiresAt: 'start', roundsRemaining: 1 },
            { id: 'blinded', value: 2, expiresAt: 'start', roundsRemaining: 2 },
        ];
        const tick = tickStartOfTurnConditions(state, {});
        expect(tick.expired).toContainEqual({ id: 'daze' });
        expect(tick.expired).toContainEqual({ id: 'stun', rpRefund: 2 });
        expect(tick.conditions.map((c) => c.id)).toEqual(['blinded']);
        expect(tick.conditions[0].roundsRemaining).toBe(1); // decremented, not expired
    });

    it('collapses hand-built duplicates: same name keeps only the highest', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'regrowth', value: 0, applierFocus: 1 },
            { id: 'regrowth', value: 0, applierFocus: 5 },
        ];
        const tick = tickStartOfTurnConditions(state, {});
        expect(tick.events).toHaveLength(1);
        // Ties keep the first-applied effect (general rule): 3 + Focus 1.
        expect(tick.events[0]).toMatchObject({ amount: 4 });
    });

    it('Laceration Injury deals 1d6 true damage at the start of turn (P1-5)', () => {
        // "If you use all of your available AP in a turn you immediately
        // receive 1d6 true damage." The caller owns the AP ledger and
        // flags the injury on the tick actor.
        const tick = tickStartOfTurnConditions([], { hasLacerationInjury: true }, fixedRng([3]));
        expect(tick.events).toHaveLength(1);
        expect(tick.events[0]).toMatchObject({
            kind: 'damage',
            conditionId: 'laceration-injury',
            amount: 3,
            dice: '1d6',
            faces: [3],
            damageType: 'true',
        });
    });

    it('Laceration reports alongside Bleeding/Toxic without disturbing catalog order', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'bleeding', value: 0 },
            { id: 'toxic', value: 0 },
        ];
        const tick = tickStartOfTurnConditions(state, { hasLacerationInjury: true }, fixedRng([2, 3, 4]));
        expect(tick.events.map((e) => e.conditionId)).toEqual([
            'bleeding',
            'toxic',
            'laceration-injury',
        ]);
    });

    it('returns empty results for an empty state and never mutates the input', () => {
        const tick = tickStartOfTurnConditions([], {});
        expect(tick.conditions).toHaveLength(0);
        expect(tick.events).toHaveLength(0);
        expect(tick.expired).toHaveLength(0);
        expect(tick.saves).toHaveLength(0);

        const state: ActiveLyrianCondition[] = [
            { id: 'daze', value: 0, dazeRegenPenalty: true, dazeImmuneRounds: 1 },
            { id: 'bleeding', value: 0 },
        ];
        const before = JSON.parse(JSON.stringify(state));
        tickStartOfTurnConditions(state, {}, fixedRng([5]));
        expect(state).toEqual(before);
    });
});

// ---------------------------------------------------------------------------
// tickEndOfTurnConditions
// ---------------------------------------------------------------------------

describe('tickEndOfTurnConditions', () => {
    it('Burning deals X damage at the end of turn', () => {
        // "A Burning character takes X damage at the end of their turn."
        const state: ActiveLyrianCondition[] = [{ id: 'burning', value: 4 }];
        const tick = tickEndOfTurnConditions(state, {});
        expect(tick.events[0]).toMatchObject({
            kind: 'damage',
            conditionId: 'burning',
            amount: 4,
            damageType: 'fire',
        });
    });

    it('Hellfire deals X damage and consumes its 1-AP removal grace', () => {
        const state: ActiveLyrianCondition[] = [{ id: 'hellfire', value: 3 }];
        const tick = tickEndOfTurnConditions(state, {});
        expect(tick.events[0]).toMatchObject({
            kind: 'damage',
            conditionId: 'hellfire',
            amount: 3,
            damageType: 'fire',
        });
        expect(tick.conditions[0].apRemovalRoundsRemaining).toBe(0);
    });

    it('Static discharges X lightning damage to allies within 5ft on expiry', () => {
        // "At the end of your next turn, you deal X lightning damage to all
        // allies within 5ft of you." Default: the first end-of-turn tick.
        const state = applyLyrianCondition([], { id: 'static', value: 2 }).conditions;
        const tick = tickEndOfTurnConditions(state, {});
        const discharge = tick.events.find((e) => e.conditionId === 'static');
        expect(discharge).toMatchObject({
            kind: 'damage',
            damageType: 'lightning',
            amount: 2,
            targetsAlliesWithinFt: 5,
        });
        expect(tick.expired.map((e) => e.id)).toContain('static');
    });

    it('Static with a caller-set duration discharges when that duration expires', () => {
        const state = applyLyrianCondition([], {
            id: 'static',
            value: 2,
            roundsRemaining: 2,
        }).conditions;
        const first = tickEndOfTurnConditions(state, {});
        expect(first.events).toHaveLength(0);
        expect(first.conditions[0].roundsRemaining).toBe(1);
        const second = tickEndOfTurnConditions(first.conditions, {});
        expect(second.events.find((e) => e.conditionId === 'static')).toBeDefined();
    });

    it('ticks end-phase durations down and expires them at 0', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'blinded', value: 2, roundsRemaining: 2, expiresAt: 'end' },
        ];
        const first = tickEndOfTurnConditions(state, {});
        expect(first.expired).toHaveLength(0);
        expect(first.conditions[0].roundsRemaining).toBe(1);
        const second = tickEndOfTurnConditions(first.conditions, {});
        expect(second.expired.map((e) => e.id)).toContain('blinded');
        expect(second.conditions).toHaveLength(0);
    });

    it('start-phase durations are not ticked by the end-of-turn tick', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'daze', value: 0, expiresAt: 'start', roundsRemaining: 2 },
        ];
        const tick = tickEndOfTurnConditions(state, {});
        expect(tick.conditions[0].roundsRemaining).toBe(2);
    });

    it('closes the Daze immunity window at the end of their next turn', () => {
        const applied = applyLyrianCondition([], { id: 'daze', currentAp: 2 }).conditions;
        const tick = tickEndOfTurnConditions(applied, {});
        expect(tick.expired.map((e) => e.id)).toContain('daze');
        expect(tick.conditions).toHaveLength(0);
    });

    it('end-of-turn events fire in canonical (catalog) order', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'static', value: 4 },
            { id: 'hellfire', value: 3 },
            { id: 'burning', value: 2 },
        ];
        const tick = tickEndOfTurnConditions(state, {});
        expect(tick.events.map((e) => e.conditionId)).toEqual([
            'burning',
            'hellfire',
            'static',
        ]);
    });

    it('refunds the RP lost to Stun/Weakened when they expire', () => {
        const state: ActiveLyrianCondition[] = [
            { id: 'stun', value: 0, rpLost: 2, roundsRemaining: 1, expiresAt: 'end' },
        ];
        const tick = tickEndOfTurnConditions(state, {});
        expect(tick.expired).toContainEqual({ id: 'stun', rpRefund: 2 });
    });
});

// ---------------------------------------------------------------------------
// aggregateConditionModifiers
// ---------------------------------------------------------------------------

describe('aggregateConditionModifiers', () => {
    it('returns zeroed modifiers for an empty state', () => {
        expect(aggregateConditionModifiers([])).toEqual({
            statModifiers: {},
            accuracyPenalty: 0,
            blindedRangedRequiresOtherSenses: false,
            blindedBlocksSureHit: false,
            critThresholdReduction: 0,
            evasionPenalty: 0,
            guardDelta: 0,
            incomingDamageBonus: [],
            maxApPenalty: 0,
            maxApCap: null,
            maxRpCap: null,
            rooted: false,
            speedHalved: false,
            petrified: false,
            prone: false,
            stunned: false,
            illuminationAccuracyBonus: 0,
            unbalanced: false,
            offstep: false,
            hiding: false,
            immovable: false,
            challengeSuppressedByMandate: false,
            disarmedWeaponIds: [],
            sanctifyStacks: 0,
        });
    });

    it('Blinded: -X accuracy, ranged lock at 3+, Sure Hit ban at 5+', () => {
        const b3 = aggregateConditionModifiers([{ id: 'blinded', value: 3 }]);
        expect(b3.accuracyPenalty).toBe(3);
        expect(b3.blindedRangedRequiresOtherSenses).toBe(true);
        expect(b3.blindedBlocksSureHit).toBe(false);
        const b5 = aggregateConditionModifiers([{ id: 'blinded', value: 5 }]);
        expect(b5.accuracyPenalty).toBe(5);
        expect(b5.blindedBlocksSureHit).toBe(true);
    });

    it('Expose/Stagger/Sunder/Petrify feed the attack resolver numbers', () => {
        const expose = aggregateConditionModifiers([{ id: 'expose', value: 2 }]);
        expect(expose.critThresholdReduction).toBe(2);
        const stagger = aggregateConditionModifiers([{ id: 'stagger', value: 2 }]);
        expect(stagger.evasionPenalty).toBe(2);
        const sunder = aggregateConditionModifiers([{ id: 'sunder', value: 3 }]);
        expect(sunder.guardDelta).toBe(-3);
        const both = aggregateConditionModifiers([
            { id: 'sunder', value: 3 },
            { id: 'petrify', value: 0 },
        ]);
        expect(both.guardDelta).toBe(7); // +10 Petrify guard - 3 Sunder
        expect(both.petrified).toBe(true);
    });

    it('Soaked adds +X lightning damage taken', () => {
        const soaked = aggregateConditionModifiers([{ id: 'soaked', value: 2 }]);
        expect(soaked.incomingDamageBonus).toEqual([{ type: 'lightning', amount: 2 }]);
    });

    it('Sickened (-1 main stats on rolls) and Calcification (-1 Agility) stack as flats', () => {
        const agg = aggregateConditionModifiers([
            { id: 'sickened', value: 0 },
            { id: 'calcification', value: 0 },
        ]);
        expect(agg.statModifiers.power).toEqual([{ kind: 'flat', value: -1 }]);
        expect(agg.statModifiers.focus).toEqual([{ kind: 'flat', value: -1 }]);
        expect(agg.statModifiers.toughness).toEqual([{ kind: 'flat', value: -1 }]);
        // Sickened -1 AND Calcification -1 on Agility (distinct named effects stack).
        expect(agg.statModifiers.agility).toEqual([
            { kind: 'flat', value: -1 },
            { kind: 'flat', value: -1 },
        ]);
    });

    it('Shaken lowers max AP by 1; Weakened caps max AP 2 / max RP 1', () => {
        const agg = aggregateConditionModifiers([
            { id: 'shaken', value: 0 },
            { id: 'weakened', value: 0 },
        ]);
        expect(agg.maxApPenalty).toBe(1);
        expect(agg.maxApCap).toBe(2);
        expect(agg.maxRpCap).toBe(1);
    });

    it('flags the positioning and action conditions', () => {
        const agg = aggregateConditionModifiers([
            { id: 'root', value: 0 },
            { id: 'slow', value: 0 },
            { id: 'prone', value: 0 },
            { id: 'stun', value: 0 },
            { id: 'unbalanced', value: 0 },
            { id: 'offstep', value: 0 },
            { id: 'hiding', value: 0 },
            { id: 'immovable', value: 0 },
        ]);
        expect(agg.rooted).toBe(true);
        expect(agg.speedHalved).toBe(true);
        expect(agg.prone).toBe(true);
        expect(agg.stunned).toBe(true);
        expect(agg.unbalanced).toBe(true);
        expect(agg.offstep).toBe(true);
        expect(agg.hiding).toBe(true);
        expect(agg.immovable).toBe(true);
    });

    it('reports Illumination, Challenge/Mandate/Charm sources and Disarm weapons', () => {
        const illum = aggregateConditionModifiers([{ id: 'illumination', value: 2 }]);
        expect(illum.illuminationAccuracyBonus).toBe(2);

        const targeting = aggregateConditionModifiers([
            { id: 'challenge', value: 0, sourceId: 'rival1' },
            { id: 'mandate', value: 0, sourceId: 'rival2' },
            { id: 'charm', value: 0, sourceId: 'siren1' },
        ]);
        expect(targeting.challengerId).toBe('rival1');
        expect(targeting.mandateSourceId).toBe('rival2');
        expect(targeting.charmerId).toBe('siren1');
        // "The Challenge effect is suppressed while Mandate is on you."
        expect(targeting.challengeSuppressedByMandate).toBe(true);

        const disarm = aggregateConditionModifiers([
            { id: 'disarm', value: 0, weaponId: 'longsword' },
        ]);
        expect(disarm.disarmedWeaponIds).toEqual(['longsword']);
    });

    it('reports Sanctify stacks and the Regrowth applier Focus', () => {
        const agg = aggregateConditionModifiers([
            { id: 'sanctify', value: 2, applierFocus: 4 },
            { id: 'regrowth', value: 0, applierFocus: 3 },
        ]);
        expect(agg.sanctifyStacks).toBe(2);
        expect(agg.regrowthApplierFocus).toBe(3);
    });

    it('collapses hand-built duplicates before aggregating (highest X wins)', () => {
        const agg = aggregateConditionModifiers([
            { id: 'blinded', value: 2 },
            { id: 'blinded', value: 5 },
        ]);
        expect(agg.accuracyPenalty).toBe(5);
        expect(agg.blindedBlocksSureHit).toBe(true);
    });

    it('is ready for derived-stats.ts (shaken/weakened/rooted/slowed + stat mods)', () => {
        const agg = aggregateConditionModifiers([
            { id: 'shaken', value: 0 },
            { id: 'weakened', value: 0 },
            { id: 'root', value: 0 },
            { id: 'slow', value: 0 },
            { id: 'sickened', value: 0 },
            { id: 'calcification', value: 0 },
        ]);
        const derived = computeLyrianDerivedStats({
            power: 4,
            focus: 3,
            agility: 5,
            toughness: 4,
            statModifiers: agg.statModifiers,
            shaken: agg.maxApPenalty > 0,
            weakened: agg.maxApCap !== null,
            isRooted: agg.rooted,
            isSlowed: agg.speedHalved,
        } satisfies LyrianDerivedStatsInput);
        // Sickened -1 on all four main stats; Calcification another -1 Agility.
        expect(derived.effectiveStats.power).toBe(3);
        expect(derived.effectiveStats.focus).toBe(2);
        expect(derived.effectiveStats.agility).toBe(3);
        expect(derived.effectiveStats.toughness).toBe(3);
        // Shaken: max AP 4-1=3; Weakened caps it at 2. Weakened caps RP at 1.
        expect(derived.maxAp).toBe(2);
        expect(derived.maxRp).toBe(1);
        // Rooted: Dodge reaction Evasion is 13 + Agility (rounded down).
        expect(derived.dodgeEvasion).toBe(16);
        // Slow: movement speed halved (20 -> 10).
        expect(derived.speed).toBe(10);
        expect(derived.potency).toBe(13); // 11 + effective Focus 2
        expect(derived.saveBonus).toBe(3);
    });

    it('is ready for lyrian-attack-resolver.ts (Expose lowers the crit threshold)', () => {
        const agg = aggregateConditionModifiers([{ id: 'expose', value: 1 }]);
        expect(agg.critThresholdReduction).toBe(1);
        const attacker = {
            power: 4,
            focus: 3,
            attackType: 'light' as const,
            damageType: 'slashing',
        };
        const defender = {
            evasion: 10,
            dodgeEvasion: 25,
            guard: 5,
            blockGuard: 10,
            hp: 40,
        };
        const plain = resolveLyrianAttack({ attacker, defender, rollD20: () => 19 });
        expect(plain.critThreshold).toBe(20);
        expect(plain.critical).toBe(false);
        const exposed = resolveLyrianAttack({
            attacker: { ...attacker, keywords: { expose: agg.critThresholdReduction } },
            defender,
            rollD20: () => 19,
        });
        expect(exposed.critThreshold).toBe(19);
        expect(exposed.critical).toBe(true);
    });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — condition ticks + saves ride the injected
// raw [0,1) roller (the tick rng seam accepts a CombatRNG-shape roller).
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('start-of-turn condition damage replays deterministically from the same raw roller seed', () => {
    const state: ActiveLyrianCondition[] = [{ id: 'bleeding', value: 0 }];
    const run = () => tickStartOfTurnConditions(state, {}, seedrandom('cond-rng'));
    expect(run().events).toEqual(run().events);
  });

  it('condition dice ride the injected roller and never Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    const state: ActiveLyrianCondition[] = [{ id: 'bleeding', value: 0 }];
    // floor(0.5 * 6) + 1 = 4.
    const tick = tickStartOfTurnConditions(state, {}, () => 0.5);
    expect(tick.events[0]).toMatchObject({ kind: 'damage', conditionId: 'bleeding', amount: 4 });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('end-of-turn saves ride the injected roller', () => {
    const spy = vi.spyOn(Math, 'random');
    const state: ActiveLyrianCondition[] = [{ id: 'sunder', value: 2, saveEnds: true, applierFocus: 2 }];
    // floor(0.5 * 10) + 1 = 6 -> 2d10 = 12 + Toughness 4 = 16 vs potency 11+2 = 13.
    const tick = tickEndOfTurnConditions(state, { toughness: 4 }, () => 0.5);
    expect(tick.saves[0].save.dice).toEqual([6, 6]);
    expect(tick.saves[0].save.saveTotal).toBe(16);
    expect(tick.saves[0].save.succeeded).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
