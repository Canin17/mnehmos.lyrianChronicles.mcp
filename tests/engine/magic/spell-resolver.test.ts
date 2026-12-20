/**
 * AF-10 regression tests — legacy 5e spell-resolver dice handling.
 *
 * - rollDice accepted only a single "XdY±Z" shape and returned
 *   { total: 0, rolls: [] } for anything beyond it (multi-term chains like
 *   "2d4+1d4" silently zeroed). It now rides the house parseDiceTerms
 *   signed-term parser.
 * - resolveSpell overwrote damage / damageRolled / damageApplied /
 *   diceRolled / healing on every effect. A spell carrying several damage
 *   effects now accumulates the totals and keeps every rolled notation.
 */

import { describe, it, expect } from 'vitest';
import { rollDice, resolveSpell } from '../../../src/engine/magic/spell-resolver.js';
import type { Spell, SpellEffect } from '../../../src/schema/spell.js';
import type { Character } from '../../../src/schema/character.js';
import { FIXED_TIMESTAMP } from '../../fixtures.js';

/** Fixed roll source: every die shows its highest face. */
const MAX = 0.999;

function af10Caster(): Character {
    return {
        id: 'af10-caster',
        name: 'AF10 Caster',
        stats: { str: 10, dex: 10, con: 10, int: 16, wis: 10, cha: 10 },
        hp: 20,
        maxHp: 20,
        ac: 12,
        level: 3,
        characterType: 'pc',
        characterClass: 'wizard',
        race: 'Human',
        // Pinned so the resolver skips the class-table DC/attack calculations.
        spellSaveDC: 15,
        spellAttackBonus: 5,
        spellSlots: {
            level1: { current: 4, max: 4 },
            level2: { current: 2, max: 2 },
            level3: { current: 0, max: 0 },
            level4: { current: 0, max: 0 },
            level5: { current: 0, max: 0 },
            level6: { current: 0, max: 0 },
            level7: { current: 0, max: 0 },
            level8: { current: 0, max: 0 },
            level9: { current: 0, max: 0 }
        },
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP
    } as Character;
}

function af10Spell(effects: SpellEffect[], overrides: Partial<Spell> = {}): Spell {
    return {
        id: 'af10-spell',
        name: 'AF10 Spell',
        level: 1,
        school: 'evocation',
        castingTime: 'action',
        range: 60,
        components: { verbal: true, somatic: false, material: false },
        duration: 'Instantaneous',
        concentration: false,
        ritual: false,
        description: 'AF-10 fixture spell.',
        classes: ['wizard'],
        targetType: 'creature',
        autoHit: false,
        effects,
        ...overrides
    } as Spell;
}

describe('rollDice — multi-term notation (AF-10)', () => {
    it('sums a multi-term dice chain instead of zeroing it', () => {
        const result = rollDice('2d4+1d4+2', () => MAX);
        // 2d4 + 1d4 at max faces = 4+4+4; the flat +2 joins the total.
        expect(result.rolls).toEqual([4, 4, 4]);
        expect(result.total).toBe(14);
        expect(result.notation).toBe('2d4+1d4+2');
    });

    it('handles signed modifiers between dice terms', () => {
        const result = rollDice('1d8-1+1d4', () => MAX);
        expect(result.rolls).toEqual([8, 4]);
        expect(result.total).toBe(11); // 8 - 1 + 4
    });

    it('handles a flat modifier after dice', () => {
        const result = rollDice('3d6+2', () => MAX);
        expect(result.rolls).toEqual([6, 6, 6]);
        expect(result.total).toBe(20);
    });

    it('still rolls single XdY notation unchanged', () => {
        const result = rollDice('8d6', () => MAX);
        expect(result.rolls).toHaveLength(8);
        expect(result.total).toBe(48);
    });

    it('keeps the zero result for empty notation (dice-less effect)', () => {
        expect(rollDice('')).toEqual({ total: 0, rolls: [], notation: '' });
    });
});

describe('resolveSpell — multi-effect accumulation (AF-10)', () => {
    it('accumulates damage across multiple damage effects (auto-hit)', () => {
        const result = resolveSpell(
            af10Spell(
                [
                    { type: 'damage', dice: '2d6', damageType: 'fire' },
                    { type: 'damage', dice: '1d4', damageType: 'fire' }
                ],
                { autoHit: true }
            ),
            af10Caster(),
            1,
            { random: () => MAX }
        );

        // 2d6 + 1d4 at max = 12 + 4; auto-hit applies all of it.
        expect(result.damageRolled).toBe(16);
        expect(result.damageApplied).toBe(16);
        expect(result.damage).toBe(16);
        expect(result.diceRolled).toBe('2d6, 1d4');
    });

    it('accumulates the rolled total and halves the applied total on saves', () => {
        const result = resolveSpell(
            af10Spell([
                { type: 'damage', dice: '2d6', damageType: 'fire', saveType: 'dexterity', saveEffect: 'half' },
                { type: 'damage', dice: '1d4', damageType: 'fire', saveType: 'dexterity', saveEffect: 'half' }
            ]),
            af10Caster(),
            1,
            { random: () => MAX, targetSaveRoll: 20 } // beats DC 15 — both effects halve
        );

        expect(result.damageRolled).toBe(16); // raw dice across both effects
        expect(result.damageApplied).toBe(8); // floor(12/2) + floor(4/2)
        expect(result.damage).toBe(8);
        expect(result.saveResult).toBe('passed');
        expect(result.diceRolled).toBe('2d6, 1d4');
    });

    it('scales each effect from its own dice when upcasting', () => {
        const result = resolveSpell(
            af10Spell(
                [
                    { type: 'damage', dice: '8d6', damageType: 'fire', upcastBonus: { dice: '1d6', perLevel: 1 } },
                    { type: 'damage', dice: '2d4', damageType: 'fire' }
                ],
                { level: 3, autoHit: true }
            ),
            af10Caster(),
            5, // two slots above base: 8d6+2d6 = 10d6; the second effect keeps 2d4
            { random: () => MAX }
        );

        expect(result.diceRolled).toBe('10d6, 2d4');
        expect(result.damageRolled).toBe(68); // 60 + 8
        expect(result.damageApplied).toBe(68);
    });

    it('keeps the Magic Missile dart report intact', () => {
        const result = resolveSpell(
            af10Spell([{ type: 'damage', dice: '1d4+1', damageType: 'force' }], { name: 'Magic Missile' }),
            af10Caster(),
            3,
            { random: () => MAX }
        );

        expect(result.dartCount).toBe(5); // 3 base + 2 above 1st
        expect(result.damageRolled).toBe(25); // 5 darts × 5 at max faces
        expect(result.diceRolled).toBe('5d4+5');
        expect(result.damage).toBe(25);
    });

    it('accumulates healing across multiple healing effects', () => {
        const result = resolveSpell(
            af10Spell([
                { type: 'healing', dice: '1d8' },
                { type: 'healing', dice: '1d8' }
            ]),
            af10Caster(),
            1,
            { random: () => MAX, casterAbilityMod: 0 }
        );

        expect(result.healing).toBe(16); // 8 + 8, ability mod pinned to 0
        expect(result.diceRolled).toBe('1d8, 1d8');
    });
});
