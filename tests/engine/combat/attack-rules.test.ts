/**
 * A7 — attack-rules bounds (cycle 20261224-0951, lens tests-gaps).
 *
 * assertAttackNumbersWithinBounds + maxPossibleDamage were exercised only
 * in-bounds via the handler (combat-integrity/combat-rules use the boundary
 * values themselves: attackBonus 30 / dc 1). The three throw branches and
 * the negative-damage path had zero coverage.
 */

import { describe, it, expect } from 'vitest';
import {
    assertAttackNumbersWithinBounds,
    maxPossibleDamage,
    MAX_ATTACK_BONUS,
    MIN_ATTACK_BONUS,
    MIN_ATTACK_DC,
    MAX_ATTACK_DC,
    MAX_ATTACK_DAMAGE
} from '../../../src/engine/combat/attack-rules';

describe('attack-rules bounds (A7)', () => {
    it('refuses an attack bonus above the ceiling', () => {
        expect(() => assertAttackNumbersWithinBounds(MAX_ATTACK_BONUS + 1, MIN_ATTACK_DC, 0))
            .toThrow(/attackBonus 31 is out of bounds/);
    });

    it('refuses a dc below the floor', () => {
        expect(() => assertAttackNumbersWithinBounds(0, MIN_ATTACK_DC - 1, 0))
            .toThrow(/dc 0 is out of bounds/);
    });

    it('refuses damage whose maximum exceeds the ceiling', () => {
        // The audit's probe '10000d10' trips the dice-count limit
        // (MAX_DICE_COUNT 1000) inside parseDiceTerms BEFORE the damage
        // bound is reached; '101d10' maxes at 1010 > 1000 and lands here.
        expect(() => assertAttackNumbersWithinBounds(0, MIN_ATTACK_DC, '101d10'))
            .toThrow(/damage 101d10 is out of bounds/);
    });

    it('refuses the audit probe 10000d10 via the dice-count limit', () => {
        expect(() => assertAttackNumbersWithinBounds(0, MIN_ATTACK_DC, '10000d10'))
            .toThrow(/Too many dice: 10000/);
    });

    it('accepts the boundary values themselves', () => {
        expect(() => assertAttackNumbersWithinBounds(MAX_ATTACK_BONUS, MIN_ATTACK_DC, MAX_ATTACK_DAMAGE)).not.toThrow();
        expect(() => assertAttackNumbersWithinBounds(MIN_ATTACK_BONUS, MAX_ATTACK_DC, 0)).not.toThrow();
    });

    it('maxPossibleDamage: number passthrough, dice maxima, negative terms skipped', () => {
        expect(maxPossibleDamage(25)).toBe(25);
        expect(maxPossibleDamage('10d6')).toBe(60);
        expect(maxPossibleDamage('10d6-5')).toBe(60); // negative term skipped
        expect(maxPossibleDamage('-10')).toBe(0);      // all-negative -> 0
    });
});