/**
 * Lyrian Chronicles v0.13.3 derived stats — exhaustive tests.
 *
 * Canon (rulebook-0.13.3.md, "Character Creation > Derived Stats"):
 *   HP: 20 + (Toughness x 10) | Mana: 6 + Power | RP: 2 + Agility
 *   Guard: (Equipment Value) + Toughness | Initiative: Agility
 *   Evasion: 7 + Agility | Potency: 11 + Focus | Save bonus: Toughness
 *   Speed: 20 base.
 * Canon (reactions): Dodge — Evasion becomes 20 + Agility; Root keyword —
 *   "your evasion when taking the Dodge reaction is changed to 13 + Agility".
 *   Block — Guard becomes 2 x Toughness + Armor Block Value.
 * Canon (conditions, keywords.json): Shaken "maximum AP is reduced by 1";
 *   Weakened "maximum AP goes down to 2 and maximum RP goes down to 1";
 *   Slow "movement speed is halved"; injuries — Head "1 less AP",
 *   Muscle "2 less RP".
 * Canon (Grunts): "All grunts should have only 2 AP and 1 RP."
 * Canon (Astra corruption): level 5 "movement speed is halved";
 *   "A player's astra resistance is equal to their Spirit Core / 500
 *    rounded down."
 * Canon (Starvation): "your Burden Limit is reduced by 5" per level of
 *   starvation; "each level of starvation reduces all your primary and
 *   secondary stats by 1" (toughness floor 0 = lethal threshold).
 * Canon (Proficiency): unproficient armor/shield "lowers the guard gained
 *   from it by 1 and increases the Evasion penalty by 1".
 */

import {
    computeLyrianDerivedStats,
    LYRIAN_ARMOR_PROFILES,
    type LyrianArmorType,
    type LyrianDerivedStatsInput,
} from '../../../src/engine/lyrian/derived-stats.js';

/** Baseline PC: valid 5/4/4/3 main + 5/4/3/2/1 sub stat distribution. */
const BASE_PC: LyrianDerivedStatsInput = {
    power: 4,
    focus: 3,
    agility: 5,
    toughness: 4,
    fitness: 3,
    cunning: 2,
    reason: 3,
    awareness: 2,
    presence: 1,
};

function derived(overrides: Partial<LyrianDerivedStatsInput> = {}) {
    return computeLyrianDerivedStats({ ...BASE_PC, ...overrides });
}

/** Equipment penalty numbers for an armor type from the canon profile table. */
function armor(type: LyrianArmorType) {
    const profile = LYRIAN_ARMOR_PROFILES[type];
    return {
        equipmentGuard: profile.guard,
        armorEvasionPenalty: profile.evasionPenalty,
        armorInitPenalty: profile.initiativePenalty,
        armorBlockValue: profile.blockValue,
    };
}

describe('derived stats / base formulas (PC, no equipment)', () => {
    const stats = derived();

    it('maxHp = 20 + Toughness x 10', () => {
        expect(stats.maxHp).toBe(20 + 4 * 10);
    });

    it('maxMana = 6 + Power', () => {
        expect(stats.maxMana).toBe(6 + 4);
    });

    it('maxAp = 4 for PCs', () => {
        expect(stats.maxAp).toBe(4);
    });

    it('maxRp = 2 + Agility', () => {
        expect(stats.maxRp).toBe(2 + 5);
    });

    it('evasion = 7 + Agility', () => {
        expect(stats.evasion).toBe(7 + 5);
    });

    it('dodgeEvasion = 20 + Agility (Dodge reaction)', () => {
        expect(stats.dodgeEvasion).toBe(20 + 5);
    });

    it('guard = equipment guard + Toughness', () => {
        expect(stats.guard).toBe(0 + 4);
    });

    it('blockGuard = 2 x Toughness + armor/shield block values', () => {
        expect(stats.blockGuard).toBe(2 * 4);
    });

    it('potency = 11 + Focus', () => {
        expect(stats.potency).toBe(11 + 3);
    });

    it('saveBonus = Toughness', () => {
        expect(stats.saveBonus).toBe(4);
    });

    it('initiativeBonus = Agility with no armor penalty', () => {
        expect(stats.initiativeBonus).toBe(5);
    });

    it('speed defaults to 20 ft', () => {
        expect(stats.speed).toBe(20);
    });

    it('burdenLimit = 10', () => {
        expect(stats.burdenLimit).toBe(10);
    });

    it('astraResistance = floor(Spirit Core / 500), 0 at 0 SC', () => {
        expect(stats.astraResistance).toBe(0);
    });

    it('effectiveStats mirror the base stats when unmodified', () => {
        expect(stats.effectiveStats).toEqual({
            power: 4, focus: 3, agility: 5, toughness: 4,
            fitness: 3, cunning: 2, reason: 3, awareness: 2, presence: 1,
        });
    });

    it('sub stats default to 0 when omitted from the input', () => {
        const bare = computeLyrianDerivedStats({ power: 4, focus: 3, agility: 5, toughness: 4 });
        expect(bare.effectiveStats.fitness).toBe(0);
        expect(bare.effectiveStats.presence).toBe(0);
    });
});

describe('derived stats / unit tiers (AP & RP)', () => {
    it.each(['pc', 'heroic', 'boss'] as const)('%s: 4 AP and 2 + Agility RP', (tier) => {
        const stats = derived({ unitTier: tier });
        expect(stats.maxAp).toBe(4);
        expect(stats.maxRp).toBe(7);
    });

    it('grunt: 2 AP and 1 RP regardless of Agility ("only 2 AP and 1 RP")', () => {
        const stats = derived({ unitTier: 'grunt', agility: 6 });
        expect(stats.maxAp).toBe(2);
        expect(stats.maxRp).toBe(1);
    });

    it('unitTier defaults to pc', () => {
        expect(derived().maxAp).toBe(4);
        expect(derived().maxRp).toBe(7);
    });
});

describe('derived stats / armor profiles (rulebook "Armor")', () => {
    it.each([
        { type: 'light' as const, guard: 5, initiative: 4, evasion: 10, dodge: 23, block: 12 },
        { type: 'medium' as const, guard: 6, initiative: 3, evasion: 8, dodge: 21, block: 16 },
        { type: 'heavy' as const, guard: 7, initiative: 2, evasion: 6, dodge: 19, block: 20 },
    ])('$type armor: Guard +N, Initiative/Evasion/Dodge penalties, Block value', ({ type, guard, initiative, evasion, dodge, block }) => {
        const stats = derived(armor(type));
        expect(stats.guard).toBe(guard);
        expect(stats.initiativeBonus).toBe(initiative);
        expect(stats.evasion).toBe(evasion);
        expect(stats.dodgeEvasion).toBe(dodge);
        expect(stats.blockGuard).toBe(block);
    });

    it('shield adds only the Block bonus (+4): no Guard/Initiative/Evasion change', () => {
        const stats = derived({
            ...armor('medium'),
            shieldBlockBonus: LYRIAN_ARMOR_PROFILES.shield.blockValue,
        });
        expect(stats.guard).toBe(2 + 4);
        expect(stats.initiativeBonus).toBe(3);
        expect(stats.evasion).toBe(8);
        expect(stats.blockGuard).toBe(2 * 4 + 8 + 4);
    });

    it('greatshield: Guard +1, Initiative -1, Evasion/Dodge -2, Block 8', () => {
        const stats = derived(armor('greatshield'));
        expect(stats.guard).toBe(1 + 4);
        expect(stats.initiativeBonus).toBe(4);
        expect(stats.evasion).toBe(10);
        expect(stats.dodgeEvasion).toBe(23);
        expect(stats.blockGuard).toBe(2 * 4 + 8);
    });

    it('unproficient armor: guard gained -1 and evasion penalty +1', () => {
        const stats = derived({ ...armor('heavy'), armorProficient: false });
        expect(stats.guard).toBe(3 + 4 - 1);
        expect(stats.evasion).toBe(12 - (6 + 1));
        expect(stats.dodgeEvasion).toBe(20 + 5 - (6 + 1));
        expect(stats.initiativeBonus).toBe(2); // proficiency does not touch Initiative
    });

    it('unproficient light armor with Toughness 0 floors Guard at 0', () => {
        const stats = derived({ ...armor('light'), toughness: 0, armorProficient: false });
        expect(stats.guard).toBe(0);
    });

    it('initiative floors at 0 when the armor penalty exceeds Agility', () => {
        const stats = derived({ ...armor('heavy'), agility: 2 });
        expect(stats.initiativeBonus).toBe(0);
    });
});

describe('derived stats / reactions (Dodge, Block)', () => {
    it('Rooted: Dodge Evasion becomes 13 + Agility (Root keyword), base Evasion unchanged', () => {
        const stats = derived({ isRooted: true });
        expect(stats.dodgeEvasion).toBe(13 + 5);
        expect(stats.evasion).toBe(12);
    });

    it('Rooted Dodge still takes the armor Evasion penalty', () => {
        const stats = derived({ ...armor('heavy'), isRooted: true });
        expect(stats.dodgeEvasion).toBe(13 + 5 - 6);
    });
});

describe('derived stats / injuries & statuses', () => {
    it('Head Injury: -1 AP', () => {
        expect(derived({ headInjury: true }).maxAp).toBe(3);
    });

    it('Shaken: maximum AP -1 (keyword)', () => {
        expect(derived({ shaken: true }).maxAp).toBe(3);
    });

    it('Head Injury + Shaken stack: -2 AP', () => {
        expect(derived({ headInjury: true, shaken: true }).maxAp).toBe(2);
    });

    it('grunt Head Injury + Shaken: AP floors at 0', () => {
        expect(derived({ unitTier: 'grunt', headInjury: true, shaken: true }).maxAp).toBe(0);
    });

    it('Muscle Injury: -2 RP', () => {
        expect(derived({ muscleInjury: true }).maxRp).toBe(5);
    });

    it('Weakened caps maximum AP at 2 and maximum RP at 1 (keyword)', () => {
        const stats = derived({ weakened: true });
        expect(stats.maxAp).toBe(2);
        expect(stats.maxRp).toBe(1);
    });

    it('Weakened caps after flat penalties: min(4 - 1 Shaken, 2) = 2', () => {
        expect(derived({ weakened: true, shaken: true }).maxAp).toBe(2);
    });

    it('Weakened + Muscle Injury: RP capped at 1 after -2', () => {
        expect(derived({ weakened: true, muscleInjury: true }).maxRp).toBe(1);
    });

    it('grunt + Weakened: AP stays 2, RP stays 1', () => {
        const stats = derived({ unitTier: 'grunt', weakened: true });
        expect(stats.maxAp).toBe(2);
        expect(stats.maxRp).toBe(1);
    });

    it('grunt + Muscle Injury floors RP at 0; + Weakened keeps the floor', () => {
        expect(derived({ unitTier: 'grunt', muscleInjury: true }).maxRp).toBe(0);
        expect(derived({ unitTier: 'grunt', muscleInjury: true, weakened: true }).maxRp).toBe(0);
    });
});

describe('derived stats / injury table hooks (P1-5, RB L941)', () => {
    it('Leg Injury: movement speed -10 ("Your movement speed is reduced by 10.")', () => {
        expect(derived({ legInjury: true }).speed).toBe(10);
    });

    it('Foot Injury: movement speed -5 ("Your movement speed is reduced by 5.")', () => {
        expect(derived({ footInjury: true }).speed).toBe(15);
    });

    it('Leg + Foot Injury stack: -15 (multiple injuries are cumulative)', () => {
        expect(derived({ legInjury: true, footInjury: true }).speed).toBe(5);
    });

    it('Leg Injury applies flat before the Slow halving (RB L23: flat before multipliers)', () => {
        expect(derived({ legInjury: true, isSlowed: true }).speed).toBe(5);
    });

    it('Wound Injury: Evasion -2 and +1 incoming damage surfaced on output', () => {
        const stats = derived({ woundInjury: true });
        expect(stats.evasion).toBe(12 - 2);
        expect(stats.incomingDamageBonus).toBe(1);
        // "Evasion rating" is the base rating; the Dodge reaction value
        // (20 + Agility) is a separate rating (RB "Reactions").
        expect(stats.dodgeEvasion).toBe(25);
    });

    it('Eye Injury: hit rate -3 and sight-related checks -10 surfaced on output', () => {
        const stats = derived({ eyeInjury: true });
        expect(stats.accuracyPenalty).toBe(3);
        expect(stats.sightCheckPenalty).toBe(10);
    });

    it('Main/Off Hand Injury flags surface for the weapon-equipment seam', () => {
        const stats = derived({ mainHandInjury: true, offHandInjury: true });
        expect(stats.mainHandInjured).toBe(true);
        expect(stats.offHandInjured).toBe(true);
    });

    it('no injuries: surfaced injury modifiers are zero/false', () => {
        const stats = derived();
        expect(stats.incomingDamageBonus).toBe(0);
        expect(stats.accuracyPenalty).toBe(0);
        expect(stats.sightCheckPenalty).toBe(0);
        expect(stats.mainHandInjured).toBe(false);
        expect(stats.offHandInjured).toBe(false);
    });
});

describe('derived stats / starvation', () => {
    it('level 1: -1 to all main & sub stats, feeding every derived stat', () => {
        const stats = derived({ starvationLevel: 1 });
        expect(stats.effectiveStats).toEqual({
            power: 3, focus: 2, agility: 4, toughness: 3,
            fitness: 2, cunning: 1, reason: 2, awareness: 1, presence: 0,
        });
        expect(stats.maxHp).toBe(20 + 3 * 10);
        expect(stats.maxMana).toBe(6 + 3);
        expect(stats.maxRp).toBe(2 + 4);
        expect(stats.evasion).toBe(7 + 4);
        expect(stats.potency).toBe(11 + 2);
        expect(stats.saveBonus).toBe(3);
        expect(stats.initiativeBonus).toBe(4);
    });

    it('level 2: -2, stats floor at 0 (presence 1 -> 0, not -1)', () => {
        const stats = derived({ starvationLevel: 2 });
        expect(stats.effectiveStats.presence).toBe(0);
        expect(stats.effectiveStats.toughness).toBe(2);
    });

    it('toughness starved to 0 (lethal threshold): HP 20, saveBonus 0', () => {
        const stats = derived({ toughness: 2, starvationLevel: 3 });
        expect(stats.effectiveStats.toughness).toBe(0);
        expect(stats.maxHp).toBe(20);
        expect(stats.saveBonus).toBe(0);
    });

    it('Burden Limit drops 10 -> 5 at any starvation level (flat, not per level)', () => {
        expect(derived({ starvationLevel: 0 }).burdenLimit).toBe(10);
        expect(derived({ starvationLevel: 1 }).burdenLimit).toBe(5);
        expect(derived({ starvationLevel: 3 }).burdenLimit).toBe(5);
    });
});

describe('derived stats / AF-08 burden limit override', () => {
    it('honors a baseBurdenLimit override as the base limit (not hardcoded 10)', () => {
        expect(derived({ baseBurdenLimit: 15 }).burdenLimit).toBe(15);
        expect(derived({ baseBurdenLimit: 0 }).burdenLimit).toBe(0);
    });

    it('defaults to the canon 10 when baseBurdenLimit is omitted', () => {
        expect(derived().burdenLimit).toBe(10);
    });

    it('starvation still cuts 5 from the override (flat, floored at 0)', () => {
        expect(derived({ baseBurdenLimit: 15, starvationLevel: 1 }).burdenLimit).toBe(10);
        expect(derived({ baseBurdenLimit: 15, starvationLevel: 3 }).burdenLimit).toBe(10);
        expect(derived({ baseBurdenLimit: 4, starvationLevel: 2 }).burdenLimit).toBe(0);
    });
});

describe('derived stats / stat modifiers (rules-math)', () => {
    it('flat bonuses apply to the effective stat', () => {
        const stats = derived({ statModifiers: { power: [{ kind: 'flat', value: 2 }] } });
        expect(stats.effectiveStats.power).toBe(6);
        expect(stats.maxMana).toBe(6 + 6);
    });

    it('flats apply before multipliers, result rounds down', () => {
        const stats = derived({
            agility: 4,
            statModifiers: {
                agility: [
                    { kind: 'flat', value: 2 },
                    { kind: 'multiplier', value: 2 },
                ],
            },
        });
        expect(stats.effectiveStats.agility).toBe(12); // (4 + 2) x 2
        expect(stats.evasion).toBe(7 + 12);
    });

    it('multipliers round down (5 x 1.5 -> 7)', () => {
        const stats = derived({
            statModifiers: { agility: [{ kind: 'multiplier', value: 1.5 }] },
        });
        expect(stats.effectiveStats.agility).toBe(7);
        expect(stats.maxRp).toBe(2 + 7);
    });

    it('starvation applies before modifiers', () => {
        const stats = derived({
            starvationLevel: 1,
            statModifiers: { agility: [{ kind: 'flat', value: 1 }] },
        });
        expect(stats.effectiveStats.agility).toBe(5); // (5 - 1) + 1
    });

    it('sub stats accept modifiers too', () => {
        const stats = derived({
            statModifiers: { fitness: [{ kind: 'flat', value: 1 }] },
        });
        expect(stats.effectiveStats.fitness).toBe(4);
    });
});

describe('derived stats / speed & Astra Corruption', () => {
    it('baseSpeed override replaces the 20 ft default', () => {
        expect(derived({ baseSpeed: 30 }).speed).toBe(30);
    });

    it('Slowed halves Speed, rounding down', () => {
        expect(derived({ isSlowed: true }).speed).toBe(10);
        expect(derived({ baseSpeed: 25, isSlowed: true }).speed).toBe(12);
    });

    it('Astra Corruption 5 halves Speed; level 4 does not', () => {
        expect(derived({ astraCorruptionLevel: 5 }).speed).toBe(10);
        expect(derived({ astraCorruptionLevel: 4 }).speed).toBe(20);
    });

    it('Slowed + Astra 5 halve once (non-stacking)', () => {
        expect(derived({ isSlowed: true, astraCorruptionLevel: 5 }).speed).toBe(10);
    });

    it.each([
        { spiritCore: 0, expected: 0 },
        { spiritCore: 499, expected: 0 },
        { spiritCore: 500, expected: 1 },
        { spiritCore: 5000, expected: 10 },
        { spiritCore: 10000, expected: 20 },
    ])('astraResistance = floor($spiritCore / 500) === $expected', ({ spiritCore, expected }) => {
        expect(derived({ spiritCore }).astraResistance).toBe(expected);
    });
});