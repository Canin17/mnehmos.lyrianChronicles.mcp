/**
 * Lyrian Chronicles v0.13.3 general rules math — table-driven tests.
 *
 * Canon (rulebook-0.13.3.md, "General Rules"):
 *   "Unless stated otherwise, always round down. Unless stated otherwise,
 *    apply flat effects before doubling or halving. Unless stated otherwise,
 *    effects from the same source or with the same name do not stack. A buff
 *    or debuff that does not have a specific name also does not stack with a
 *    buff/debuff that doesn't have a specific name and gives the same bonus.
 *    For example, a +1 Power bonus does not stack with other things that give
 *    a +1 Power bonus."
 *
 * Canon ("Buffs, Debuffs and Conditions"):
 *   "Any effects with the same name do not stack, only apply the highest
 *    value. Effects with a different number are still considered the same
 *    effect. For example, a +2 Power increase is considered the same effect
 *    as +1 Power increase and only the +2 would take effect."
 *
 * Canon (Temporary HP): "only the higher number will take effect."
 * Canon (exclusivity keywords): stance/song/transformation/... are
 *   at-most-one slots — modelled by `exclusiveGroup`.
 */

import {
    applyModifiers,
    halve,
    resolveActiveModifiers,
    roundDown,
    scale,
    type LyrianModifier,
    type ModifierEffect,
} from '../../../src/engine/lyrian/rules-math.js';

describe('rules-math / always round down', () => {
    it.each([
        { value: 7.9, expected: 7 },
        { value: 7.0, expected: 7 },
        { value: 0.999, expected: 0 },
        { value: -0.5, expected: -1 }, // floor rounds toward -Infinity, not toward zero
        { value: -2.5, expected: -3 },
        { value: 0, expected: 0 },
    ])('roundDown($value) === $expected', ({ value, expected }) => {
        expect(roundDown(value)).toBe(expected);
    });

    it.each([
        { value: 10, expected: 5 },
        { value: 11, expected: 5 }, // floor(11 / 2)
        { value: 1, expected: 0 },
        { value: -5, expected: -3 }, // floor(-2.5)
        { value: 0, expected: 0 },
    ])('halve($value) === $expected', ({ value, expected }) => {
        expect(halve(value)).toBe(expected);
    });

    it.each([
        { value: 10, multiplier: 2, expected: 20 },
        { value: 11, multiplier: 2, expected: 22 },
        { value: 7, multiplier: 1.5, expected: 10 }, // floor(10.5)
        { value: 25, multiplier: 0.2, expected: 5 },
        { value: 5500, multiplier: 1 / 500, expected: 11 }, // astra resistance = Spirit Core / 500 rounded down
        { value: 1234, multiplier: 1 / 500, expected: 2 },
        { value: -10, multiplier: 0.5, expected: -5 },
    ])('scale($value, $multiplier) === $expected', ({ value, multiplier, expected }) => {
        expect(scale(value, multiplier)).toBe(expected);
    });
});

describe('rules-math / applyModifiers (flat before doubling/halving, then round down)', () => {
    it('floors the base when no modifiers are given', () => {
        expect(applyModifiers(10.7, [])).toBe(10);
    });

    it.each([
        {
            label: 'flat bonuses sum first, then double (flat-before-multiplier)',
            base: 10,
            modifiers: [
                { kind: 'flat', value: 3 },
                { kind: 'flat', value: 2 },
                { kind: 'multiplier', value: 2 },
            ] as LyrianModifier[],
            expected: 30, // (10 + 5) * 2 — multiplier-first would give 25
        },
        {
            label: 'flat bonuses apply before halving',
            base: 20,
            modifiers: [
                { kind: 'flat', value: 6 },
                { kind: 'multiplier', value: 0.5 },
            ] as LyrianModifier[],
            expected: 13, // floor((20 + 6) * 0.5) — halve-first would give 16
        },
        {
            label: 'modifier array order does not matter; kind decides the phase',
            base: 10,
            modifiers: [
                { kind: 'multiplier', value: 2 },
                { kind: 'flat', value: 5 },
            ] as LyrianModifier[],
            expected: 30,
        },
        {
            label: 'multiple multipliers compound',
            base: 10,
            modifiers: [
                { kind: 'multiplier', value: 2 },
                { kind: 'multiplier', value: 1.5 },
            ] as LyrianModifier[],
            expected: 30,
        },
        {
            label: 'flat penalties subtract before multipliers',
            base: 10,
            modifiers: [
                { kind: 'flat', value: -4 },
                { kind: 'multiplier', value: 2 },
            ] as LyrianModifier[],
            expected: 12,
        },
        {
            label: 'fractional results round down',
            base: 10,
            modifiers: [
                { kind: 'flat', value: 0.5 },
                { kind: 'multiplier', value: 1.5 },
            ] as LyrianModifier[],
            expected: 15, // floor(10.5 * 1.5) = floor(15.75)
        },
        {
            label: 'negative results round down (floor, not truncate toward zero)',
            base: -5,
            modifiers: [{ kind: 'multiplier', value: 0.5 }],
            expected: -3, // floor(-2.5)
        },
        {
            label: 'zero multiplier zeroes the total',
            base: 10,
            modifiers: [{ kind: 'multiplier', value: 0 }],
            expected: 0,
        },
    ])('$label', ({ base, modifiers, expected }) => {
        expect(applyModifiers(base, modifiers)).toBe(expected);
    });

    it('composes with resolveActiveModifiers: the applied list feeds applyModifiers', () => {
        const resolution = resolveActiveModifiers([
            { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 },
            { name: 'Rage', source: 'champion', target: 'power', kind: 'flat', value: 5 },
            { name: 'Warhorn', source: 'ally', target: 'power', kind: 'multiplier', value: 2 },
        ]);
        // Highest-magnitude "Rage" (+5) wins; Warhorn doubles the package.
        expect(applyModifiers(10, resolution.applied)).toBe(30); // (10 + 5) * 2
    });
});

describe('rules-math / resolveActiveModifiers', () => {
    describe('baseline', () => {
        it('empty input yields an empty breakdown with neutral totals', () => {
            const resolution = resolveActiveModifiers([]);
            expect(resolution.applied).toEqual([]);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.flatSum).toBe(0);
            expect(resolution.multiplierProduct).toBe(1);
            expect(resolution.total).toBe(0);
        });

        it('a lone effect always applies', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.total).toBe(2);
        });
    });

    describe('same-name effects do not stack', () => {
        it('keeps only the highest-magnitude buff', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 },
                { name: 'Rage', source: 'champion', target: 'power', kind: 'flat', value: 3 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(3);
            expect(resolution.applied[0]!.index).toBe(1);
            expect(resolution.suppressed).toHaveLength(1);
            expect(resolution.suppressed[0]!.reason).toBe('same-name');
            expect(resolution.total).toBe(3);
        });

        it('keeps the most severe debuff, not the numerically greatest value', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Bleeding', source: 'trap', target: 'hp', kind: 'flat', value: -1 },
                { name: 'Bleeding', source: 'trap', target: 'hp', kind: 'flat', value: -4 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(-4); // naive Math.max would keep -1
            expect(resolution.suppressed[0]!.reason).toBe('same-name');
            expect(resolution.total).toBe(-4);
        });

        it('multiplier debuffs: the reduction closest to 0 is the more severe (0.25 beats 0.5)', () => {
            // Ponytail #12: a naive Math.abs compared 0.5 vs 0.25 as
            // |0.5| > |0.25| and kept the WEAKER slow. Severity is distance
            // from the neutral 1 — 0.25 (a 75% cut) outranks 0.5 (a 50% cut).
            const resolution = resolveActiveModifiers([
                { name: 'Slow', source: 'hex', target: 'speed', kind: 'multiplier', value: 0.5 },
                { name: 'Slow', source: 'hex', target: 'speed', kind: 'multiplier', value: 0.25 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(0.25);
            expect(resolution.suppressed[0]!.reason).toBe('same-name');
            // Composed with a base: 100 speed x 0.25 = 25 (the 0.5 would be 50).
            expect(applyModifiers(100, resolution.applied)).toBe(25);
        });

        it('multiplier buffs: the largest multiplier survives (2.0 beats 1.5)', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Embolden', source: 'banner', target: 'power', kind: 'multiplier', value: 1.5 },
                { name: 'Embolden', source: 'banner', target: 'power', kind: 'multiplier', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(2);
            expect(resolution.suppressed[0]!.reason).toBe('same-name');
        });

        it('rulebook example: +2 Power is the same effect as +1 Power — only +2 takes effect', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Power Increase', source: 'potion', target: 'power', kind: 'flat', value: 1 },
                { name: 'Power Increase', source: 'elixir', target: 'power', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(2);
            expect(resolution.total).toBe(2);
        });

        it('name comparison ignores case and surrounding whitespace', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'a', target: 'power', kind: 'flat', value: 2 },
                { name: ' rage ', source: 'b', target: 'power', kind: 'flat', value: 3 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(3);
            expect(resolution.suppressed[0]!.reason).toBe('same-name');
        });

        it('the same name on different targets still stacks (multi-stat ability packages)', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Battle Cry', source: 'warlord', target: 'power', kind: 'flat', value: 2 },
                { name: 'Battle Cry', source: 'herald', target: 'agility', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.flatSum).toBe(4);
        });
    });

    describe('same-source effects do not stack', () => {
        it('two applications of one source on one stat keep only the highest', () => {
            const resolution = resolveActiveModifiers([
                { source: 'iron-focus', target: 'np', kind: 'flat', value: 5 },
                { source: 'iron-focus', target: 'np', kind: 'flat', value: 3 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(5);
            expect(resolution.suppressed[0]!.reason).toBe('same-source');
            expect(resolution.total).toBe(5);
        });

        it('differently named effects from one source on one stat do not stack', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'berserk', target: 'power', kind: 'flat', value: 2 },
                { name: 'Frenzy', source: 'berserk', target: 'power', kind: 'flat', value: 3 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(3);
            expect(resolution.suppressed[0]!.reason).toBe('same-source');
        });

        it('one source modifying different stats stacks (source relations are target-scoped)', () => {
            const resolution = resolveActiveModifiers([
                { source: 'ring-of-fire', target: 'power', kind: 'flat', value: 1 },
                { source: 'ring-of-fire', target: 'agility', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
        });
    });

    describe('unnamed generic modifiers do not stack', () => {
        it('two unnamed +1 Power bonuses: only one applies (rulebook example)', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1 },
                { target: 'power', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.suppressed).toHaveLength(1);
            expect(resolution.suppressed[0]!.reason).toBe('unnamed-generic');
            expect(resolution.total).toBe(1);
        });

        it('unnamed +1 and +2 Power: only the highest magnitude (+2) applies', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1 },
                { target: 'power', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(2);
            expect(resolution.suppressed[0]!.reason).toBe('unnamed-generic');
            expect(resolution.total).toBe(2);
        });

        it('stackable: true exempts generic modifiers from deduplication', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1, stackable: true },
                { target: 'power', kind: 'flat', value: 2, stackable: true },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.total).toBe(3);
        });

        it('an explicit stackable flag lets the pair stack even if the other side is not flagged', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1, stackable: true },
                { target: 'power', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.total).toBe(3);
        });

        it('unnamed buff and unnamed debuff on the same stat are different bonuses and stack', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1 },
                { target: 'power', kind: 'flat', value: -2 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.flatSum).toBe(-1);
            expect(resolution.total).toBe(-1);
        });

        it('generic modifiers on different targets stack', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1 },
                { target: 'agility', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.total).toBe(2);
        });

        it('flat and multiplier kinds are different bonuses and stack', () => {
            const resolution = resolveActiveModifiers([
                { target: 'power', kind: 'flat', value: 1 },
                { target: 'power', kind: 'multiplier', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.total).toBe(2); // floor(1 * 2)
        });

        it('a named effect and an unnamed generic on the same stat both apply', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 },
                { target: 'power', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.total).toBe(3);
        });
    });

    describe('distinct named effects from distinct sources stack', () => {
        it('"Rage" +2 Power and "Blessing" +1 Power both apply', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 },
                { name: 'Blessing', source: 'cleric', target: 'power', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.suppressed).toEqual([]);
            expect(resolution.total).toBe(3);
        });

        it('mutually exclusive group: only the highest magnitude applies', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Tiger Stance', source: 'monk-a', target: 'power', kind: 'flat', value: 2, exclusiveGroup: 'stance' },
                { name: 'Crane Stance', source: 'monk-b', target: 'power', kind: 'flat', value: 1, exclusiveGroup: 'stance' },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(2);
            expect(resolution.suppressed).toHaveLength(1);
            expect(resolution.suppressed[0]!.reason).toBe('exclusive-group');
            expect(resolution.total).toBe(2);
        });
    });

    describe('mixed buffs, debuffs and multipliers', () => {
        it('deduplicates each side independently, then totals flats before multipliers', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'barbarian', target: 'power', kind: 'flat', value: 2 }, // #0 same name, lower -> suppressed
                { name: 'Rage', source: 'champion', target: 'power', kind: 'flat', value: 5 }, // #1 same-name winner
                { name: 'Rage', source: 'hero', target: 'power', kind: 'flat', value: 3 }, // #2 same name -> suppressed
                { name: 'Calcification', source: 'poison', target: 'agility', kind: 'flat', value: -1 }, // #3 distinct -> applies
                { name: 'Dread', source: 'trap', target: 'agility', kind: 'flat', value: -3 }, // #4 distinct -> applies
                { name: 'Battle Fury', source: 'warhorn', target: 'power', kind: 'multiplier', value: 2 }, // #5 applies
            ]);
            expect(resolution.applied).toHaveLength(4);
            expect(resolution.suppressed).toHaveLength(2);
            expect(resolution.flatSum).toBe(1); // 5 + (-1) + (-3)
            expect(resolution.multiplierProduct).toBe(2);
            expect(resolution.total).toBe(2); // floor(1 * 2)
            for (const entry of resolution.suppressed) {
                expect(entry.reason).toBe('same-name');
                expect(entry.suppressedBy.value).toBe(5);
            }
        });

        it('records index, suppressedBy and detail for combat/sheet logging', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'a', target: 'power', kind: 'flat', value: 2 },
                { name: 'Rage', source: 'b', target: 'power', kind: 'flat', value: 5 },
            ]);
            expect(resolution.applied[0]).toMatchObject({ index: 1, name: 'Rage', value: 5 });
            expect(resolution.suppressed[0]).toMatchObject({ index: 0, name: 'Rage', value: 2 });
            expect(resolution.suppressed[0]!.suppressedBy).toEqual({ index: 1, value: 5 });
            expect(resolution.suppressed[0]!.detail).toContain('Rage');
            expect(resolution.suppressed[0]!.detail).toContain('power');
        });
    });

    describe('determinism and edge cases', () => {
        it('equal magnitudes: the first-applied effect survives', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Rage', source: 'a', target: 'power', kind: 'flat', value: 2 },
                { name: 'Rage', source: 'b', target: 'power', kind: 'flat', value: 2 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.index).toBe(0);
            expect(resolution.suppressed[0]!.index).toBe(1);
        });

        it('chained same-name/same-source links form one non-stacking family', () => {
            const resolution = resolveActiveModifiers([
                // #0 ~ #1 via same name; #1 ~ #2 via same source -> one family
                { name: 'Rage', source: 's1', target: 'power', kind: 'flat', value: 5 },
                { name: 'Rage', source: 's2', target: 'power', kind: 'flat', value: 3 },
                { name: 'Frenzy', source: 's2', target: 'power', kind: 'flat', value: 1 },
            ]);
            expect(resolution.applied).toHaveLength(1);
            expect(resolution.applied[0]!.value).toBe(5);
            expect(resolution.suppressed).toHaveLength(2);
            expect(resolution.total).toBe(5);
        });

        it('multiplier-only packages total 0 without a base; components stay visible', () => {
            const resolution = resolveActiveModifiers([
                { name: 'Empower', source: 'ritual', target: 'power', kind: 'multiplier', value: 2 },
                { name: 'Fury', source: 'warhorn', target: 'power', kind: 'multiplier', value: 1.5 },
            ]);
            expect(resolution.applied).toHaveLength(2);
            expect(resolution.flatSum).toBe(0);
            expect(resolution.multiplierProduct).toBe(3);
            expect(resolution.total).toBe(0); // no base: compose with applyModifiers(base, applied)
            expect(applyModifiers(10, resolution.applied)).toBe(30);
        });
    });
});

// Type-level guard: ModifierEffect stays structurally compatible with the
// modifier input accepted by applyModifiers.
const _typeGuard: ModifierEffect[] = [
    { target: 'power', kind: 'flat', value: 1 },
];
expect(_typeGuard.length).toBe(1);