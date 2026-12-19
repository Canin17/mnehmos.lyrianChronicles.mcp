/**
 * Lyrian Chronicles v0.13.3 — Food Mana Recovery & Starvation engine tests (P9.2).
 *
 * Canon: rulebook-0.13.3.md § "Food and Rest" (L1496-1514), § "Starvation:"
 * (L1516-1522), the injury table (L941) and the Rest phase (L1590-1596):
 * - "To regain mana, a character needs to consume food. ... You can eat one
 *   food item to recover mana at any time, and you regain the ability to eat
 *   for mana after you've rested."
 * - "1 Mana: A small snack, Meager Meals 2 Mana: A basic meal or rations
 *   3 Mana: A well cooked gourmet meal 4 Mana: Legendary food prepared by a
 *   master with the finest ingredients."
 * - "Spirit Circuit Injury: You do not regenerate mana from food."
 * - "If a character doesn't eat a sufficient amount (At least 40 food units or
 *   a ration per day) for a day, they begin to suffer the effects of
 *   starvation. For each day that you don't eat, you suffer a level of
 *   starvation on the next day."
 * - "When you have a level of starvation, your Burden Limit is reduced by 5
 *   and travel speed is decreased by 25%. Furthermore, each level of starvation
 *   reduces all your primary and secondary stats by 1. If this reduces, your
 *   toughness to 0, the effects of starvation become lethal on the next day.
 *   After another day of not eating, you suffer a mortal wound."
 * - "During this phase players regain HP, and their ability to regain Mana
 *   from food." (an 8-hour rest restores the eat-for-mana use)
 */
import {
  LYRIAN_FOOD_MANA_RECOVERY,
  advanceDaySustenance,
  eatFoodForMana,
  resetRestEatingFlag,
} from '../../../src/engine/lyrian/sustenance';
import {
  LYRIAN_INJURY_TYPES,
  type LyrianInjuryType,
} from '../../../src/schema/character';
import { computeLyrianDerivedStats } from '../../../src/engine/lyrian/derived-stats';

const EAT_BASE = {
  currentMana: 0,
  maxMana: 10,
  hasEatenForMana: false,
};

describe('LYRIAN_FOOD_MANA_RECOVERY (canon food quality tiers)', () => {
  it('matches the rulebook mana values per food quality (L1508)', () => {
    expect(LYRIAN_FOOD_MANA_RECOVERY).toEqual({
      snack: 1,
      meager: 1,
      basic: 2,
      ration: 2,
      gourmet: 3,
      legendary: 4,
    });
  });
});

describe('eatFoodForMana', () => {
  it('recovers the tier mana and sets hasEatenForMana on success', () => {
    for (const [tier, mana] of Object.entries(LYRIAN_FOOD_MANA_RECOVERY)) {
      const result = eatFoodForMana({
        ...EAT_BASE,
        foodTier: tier as keyof typeof LYRIAN_FOOD_MANA_RECOVERY,
      });
      expect(result, `tier ${tier}`).toEqual({
        success: true,
        reason: null,
        manaRecovered: mana,
        currentMana: mana,
        hasEatenForMana: true,
      });
    }
  });

  it('clamps recovery at maxMana', () => {
    const result = eatFoodForMana({
      currentMana: 8,
      maxMana: 10,
      foodTier: 'legendary',
      hasEatenForMana: false,
    });
    expect(result.manaRecovered).toBe(2);
    expect(result.currentMana).toBe(10);
    expect(result.success).toBe(true);
  });

  it('succeeds with zero recovery at full mana (the food use is still spent)', () => {
    const result = eatFoodForMana({
      currentMana: 10,
      maxMana: 10,
      foodTier: 'snack',
      hasEatenForMana: false,
    });
    expect(result.success).toBe(true);
    expect(result.manaRecovered).toBe(0);
    expect(result.hasEatenForMana).toBe(true);
  });

  it('rejects a second eat-for-mana use in the same rest', () => {
    const result = eatFoodForMana({
      ...EAT_BASE,
      foodTier: 'gourmet',
      hasEatenForMana: true,
    });
    expect(result).toEqual({
      success: false,
      reason: 'already_eaten_for_mana',
      manaRecovered: 0,
      currentMana: 0,
      hasEatenForMana: true,
    });
  });

  it('is blocked by the Spirit Circuit Injury ("You do not regenerate mana from food")', () => {
    const result = eatFoodForMana({
      ...EAT_BASE,
      foodTier: 'gourmet',
      injuries: [{ type: 'spirit_circuit' }],
    });
    expect(result).toEqual({
      success: false,
      reason: 'spirit_circuit_injury',
      manaRecovered: 0,
      currentMana: 0,
      hasEatenForMana: false,
    });
  });

  it('lets other injuries through — only spirit_circuit blocks recovery', () => {
    const result = eatFoodForMana({
      ...EAT_BASE,
      foodTier: 'basic',
      injuries: [{ type: 'head' }, { type: 'muscle' }],
    });
    expect(result.success).toBe(true);
    expect(result.manaRecovered).toBe(2);
  });

  it('validates injury types against LYRIAN_INJURY_TYPES', () => {
    expect(LYRIAN_INJURY_TYPES).toContain('spirit_circuit');
    expect(() =>
      eatFoodForMana({
        ...EAT_BASE,
        foodTier: 'snack',
        injuries: [{ type: 'broken_neck' as unknown as LyrianInjuryType }],
      }),
    ).toThrow(/Unknown injury type/);
  });

  it('never mutates its input', () => {
    const input = Object.freeze({
      ...EAT_BASE,
      foodTier: 'gourmet' as const,
    });
    expect(() => eatFoodForMana(input)).not.toThrow();
  });
});

describe('advanceDaySustenance', () => {
  it('feeds on >= 40 food units: deducts exactly 40 and clears starvation', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 100,
      rationsAvailable: 0,
      starvationLevel: 3,
      baseToughness: 4,
    });
    expect(result.ate).toBe(true);
    expect(result.foodUnitsRemaining).toBe(60);
    expect(result.rationsRemaining).toBe(0);
    expect(result.starvationLevel).toBe(0);
    expect(result.effectiveToughness).toBe(4);
    expect(result.lethalWarning).toBe(false);
    expect(result.mortallyWounded).toBe(false);
  });

  it('starves below the threshold: +1 level, food untouched', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 39,
      rationsAvailable: 0,
      starvationLevel: 2,
      baseToughness: 4,
    });
    expect(result.ate).toBe(false);
    expect(result.foodUnitsRemaining).toBe(39);
    expect(result.starvationLevel).toBe(3);
    expect(result.effectiveToughness).toBe(1);
  });

  it('consumes bulk food units before rations and reports exact remainders', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 45,
      rationsAvailable: 2,
      starvationLevel: 0,
      baseToughness: 4,
    });
    expect(result.ate).toBe(true);
    expect(result.foodUnitsRemaining).toBe(5);
    expect(result.rationsRemaining).toBe(2);
  });

  it('falls back to a ration when fewer than 40 food units are available', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 39,
      rationsAvailable: 1,
      starvationLevel: 0,
      baseToughness: 4,
    });
    expect(result.ate).toBe(true);
    expect(result.foodUnitsRemaining).toBe(39);
    expect(result.rationsRemaining).toBe(0);
    expect(result.starvationLevel).toBe(0);
  });

  it('reports the rulebook penalties per resolved level', () => {
    const starved = advanceDaySustenance({
      foodUnitsAvailable: 0,
      rationsAvailable: 0,
      starvationLevel: 2,
      baseToughness: 4,
    });
    expect(starved.penalties).toEqual({
      burdenLimitReduction: 5,
      travelSpeedMultiplier: 0.75,
      statPenaltyPerStat: 3,
    });

    const fed = advanceDaySustenance({
      foodUnitsAvailable: 40,
      rationsAvailable: 0,
      starvationLevel: 0,
      baseToughness: 4,
    });
    expect(fed.penalties).toEqual({
      burdenLimitReduction: 0,
      travelSpeedMultiplier: 1,
      statPenaltyPerStat: 0,
    });
  });

  it('arms lethalWarning when toughness hits 0 and inflicts the mortal wound on the NEXT starved day', () => {
    const base = { foodUnitsAvailable: 0, rationsAvailable: 0, baseToughness: 4 };
    let level = 0;
    // Days 1-3: toughness 3, 2, 1 — no flags yet.
    for (let day = 1; day <= 3; day++) {
      const result = advanceDaySustenance({ ...base, starvationLevel: level });
      level = result.starvationLevel;
      expect(result.effectiveToughness).toBe(4 - day);
      expect(result.lethalWarning).toBe(false);
      expect(result.mortallyWounded).toBe(false);
    }
    // Day 4: toughness reaches 0 — "the effects of starvation become lethal
    // on the next day".
    const day4 = advanceDaySustenance({ ...base, starvationLevel: level });
    expect(day4.starvationLevel).toBe(4);
    expect(day4.effectiveToughness).toBe(0);
    expect(day4.lethalWarning).toBe(true);
    expect(day4.mortallyWounded).toBe(false);
    // Day 5: "After another day of not eating, you suffer a mortal wound."
    const day5 = advanceDaySustenance({ ...base, starvationLevel: day4.starvationLevel });
    expect(day5.lethalWarning).toBe(true);
    expect(day5.mortallyWounded).toBe(true);
  });

  it('eating on the lethal day clears starvation and avoids the mortal wound', () => {
    // Reach toughness 0 (level 4 at baseToughness 4), then eat the next day.
    const atLethal = advanceDaySustenance({
      foodUnitsAvailable: 0,
      rationsAvailable: 0,
      starvationLevel: 3,
      baseToughness: 4,
    });
    expect(atLethal.lethalWarning).toBe(true);

    const fed = advanceDaySustenance({
      foodUnitsAvailable: 0,
      rationsAvailable: 1,
      starvationLevel: atLethal.starvationLevel,
      baseToughness: 4,
    });
    expect(fed.ate).toBe(true);
    expect(fed.starvationLevel).toBe(0);
    expect(fed.lethalWarning).toBe(false);
    expect(fed.mortallyWounded).toBe(false);
  });

  it('a fed day resets accumulated starvation (levels count days WITHOUT food)', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 40,
      rationsAvailable: 1,
      starvationLevel: 5,
      baseToughness: 4,
    });
    expect(result.ate).toBe(true);
    expect(result.starvationLevel).toBe(0);
  });

  it('feeds P3.2 derived stats consistently (stat -1/level floored at 0, Burden Limit -5)', () => {
    const result = advanceDaySustenance({
      foodUnitsAvailable: 0,
      rationsAvailable: 0,
      starvationLevel: 1,
      baseToughness: 4,
    });
    expect(result.starvationLevel).toBe(2);
    const derived = computeLyrianDerivedStats({
      power: 4,
      focus: 3,
      agility: 4,
      toughness: 4,
      fitness: 2,
      cunning: 3,
      reason: 3,
      awareness: 2,
      presence: 3,
      starvationLevel: result.starvationLevel,
    });
    expect(derived.effectiveStats.toughness).toBe(2);
    expect(derived.effectiveStats.power).toBe(2);
    expect(derived.burdenLimit).toBe(5);
  });

  it('never mutates its input', () => {
    const input = Object.freeze({
      foodUnitsAvailable: 40,
      rationsAvailable: 0,
      starvationLevel: 1,
      baseToughness: 4,
    });
    const result = advanceDaySustenance(input);
    expect(result.ate).toBe(true);
    expect(input.starvationLevel).toBe(1);
  });
});

describe('resetRestEatingFlag', () => {
  it('clears hasEatenForMana after a rest and preserves the rest of the state', () => {
    const state = Object.freeze({
      id: 'char-1',
      hasEatenForMana: true,
      starvationLevel: 2,
    });
    expect(resetRestEatingFlag(state)).toEqual({
      id: 'char-1',
      hasEatenForMana: false,
      starvationLevel: 2,
    });
    expect(state.hasEatenForMana).toBe(true);
  });

  it('is idempotent when the use is already available', () => {
    expect(resetRestEatingFlag({ hasEatenForMana: false })).toEqual({
      hasEatenForMana: false,
    });
  });
});