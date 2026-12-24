/**
 * Lyrian Chronicles v0.13.3 — Gathering & Outcrops engine tests (P10.3).
 *
 * Canon: rulebook-0.13.3.md § "Crafting & Gathering > Gathering" (L1096-1168)
 * and the decoded rulebook.json lore entries carried in the committed runtime
 * catalog (config/lyrian-v0.13.3-runtime.json):
 * - Outcrop values: "A gathering attempt reduces this by 1 after it finishes",
 *   NP "must be cleared to claim any reward", LP "must be cleared in order to
 *   claim the node's rare reward. Note that node points must still be cleared
 *   to gain any reward", Yield/Lucky Yield definitions.
 * - The 1d20 Variations table (13 rows covering rolls 1-20; Normal = 7-14).
 * - T1/T2 Node Listings (Difficulty | Node Points | Lucky Points | Yield |
 *   Lucky Yield), the "2 to 4 HP" guidance and the 1050/4050 rare-yield caps.
 * - Session rules: "you receive 5 strike dice", "d10 + Gathering Skill +
 *   Modifiers", point costs "cannot go negative", "once per day", "multiple
 *   gatherers may gather from the same node while its HP lasts".
 * - The five Basic Gathering Actions and the John Mining silver outcrop
 *   worked example (40 NP / 15 LP, +5 mining bonus).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  findLyrianAbility,
  findLyrianKeyword,
  getLyrianCatalog,
} from '../../../src/content/lyrian-catalog';
import { LYRIAN_INJURY_TABLE } from '../../../src/engine/combat/encounter-conclusion';
import {
  BACK_TO_BASICS_LP_CONVERSION_CAP,
  BASE_STRIKE_DICE,
  IRON_FOCUS_BONUS,
  LYRIAN_GATHERING_ACTIONS,
  LYRIAN_OUTCROP_NODE_LISTINGS,
  LYRIAN_OUTCROP_TIER_META,
  OUTCROP_VARIATIONS,
  createGatheringSession,
  endGatheringSession,
  executeGatheringStrike,
  generateOutcrop,
  getOutcropVariation,
  rollOutcropVariation,
  type GatheringSessionState,
  type OutcropDifficulty,
  type OutcropState,
  type OutcropTier,
} from '../../../src/engine/lyrian/gathering';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const catalog = getLyrianCatalog();

const loreBody = (id: string): string => {
  const entry = catalog.lore.find((lore) => lore.id === id);
  if (!entry) throw new Error(`missing catalog lore entry: ${id}`);
  return entry.body;
};

/** Collapse whitespace (the wiki export uses U+00A0 and doubled spaces). */
const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

const rollLabel = (rolls: readonly number[]): string =>
  rolls.length === 1
    ? String(rolls[0])
    : `${rolls[0]}-${rolls[rolls.length - 1]}`;

const rangeLabel = (range: { min: number; max: number }): string =>
  range.min === range.max ? String(range.min) : `${range.min}-${range.max}`;

const unitsLabel = (units: number): string => `${units} units`;

/** Safe difficulties list "-" (no Lucky Yield) in the rulebook tables. */
const luckyYieldLabel = (units: number): string =>
  units === 0 ? '-' : `${units} units`;

const DIFFICULTIES: readonly OutcropDifficulty[] = [
  'safe',
  'easy',
  'standard',
  'tough',
  'greedy',
];
const TIERS: readonly OutcropTier[] = [1, 2];

/** Fixed outcrop for the session mechanics tests (Tough T1 numbers). */
const outcrop = (overrides: Partial<OutcropState> = {}): OutcropState => ({
  tier: 1,
  difficulty: 'tough',
  hp: 3,
  nodePoints: 40,
  luckyPoints: 15,
  yieldUnits: 500,
  luckyYieldUnits: 500,
  remainingHp: 3,
  variationId: null,
  gatheredTodayByActorIds: [],
  ...overrides,
});

const session = (
  overrides: Partial<Parameters<typeof createGatheringSession>[0]> = {},
): GatheringSessionState =>
  createGatheringSession({
    outcrop: outcrop(),
    actorId: 'john-mining',
    gatheringSkill: 5,
    ...overrides,
  });

/** Sequential roller: returns the scripted faces in order, ignoring sides. */
const seqRollDie = (
  rolls: number[],
): ((sides: number) => number) => {
  let index = 0;
  return () => {
    const face = rolls[index];
    index += 1;
    return face;
  };
};

// ---------------------------------------------------------------------------
// OUTCROP_VARIATIONS — the 1d20 table
// ---------------------------------------------------------------------------

describe('OUTCROP_VARIATIONS — canonical 1d20 table', () => {
  it('encodes all 13 canonical variations with verbatim names', () => {
    expect(OUTCROP_VARIATIONS.map((v) => v.id)).toEqual([
      'explosive',
      'hazard',
      'barren',
      'obscured',
      'muddy',
      'volatile',
      'normal',
      'deep',
      'alloy',
      'hardened',
      'exposed',
      'rich',
      'exposed-rich',
    ]);
    expect(OUTCROP_VARIATIONS.map((v) => v.name)).toEqual([
      'Explosive Node',
      'Hazard Node',
      'Barren Node',
      'Obscured Node',
      'Muddy Node',
      'Volatile Node',
      'Normal Node',
      'Deep Node',
      'Alloy Node',
      'Hardened Node',
      'Exposed Node',
      'Rich Node',
      'Exposed Rich Node',
    ]);
  });

  it('covers every 1d20 face exactly once (Normal Node spans 7-14)', () => {
    const covered = OUTCROP_VARIATIONS.flatMap((v) => v.rolls);
    expect(covered).toHaveLength(20);
    expect(new Set(covered).size).toBe(20);
    for (let roll = 1; roll <= 20; roll += 1) {
      expect(covered).toContain(roll);
    }
    expect(rollLabel(getOutcropVariation('normal').rolls)).toBe('7-14');
  });

  it('encodes the exact rule modifiers per variation', () => {
    const rules = (id: string) => getOutcropVariation(id).rules;
    // Dice-count modifiers.
    expect(rules('obscured').strikeDiceDelta).toBe(-1);
    expect(rules('muddy').strikeDiceDelta).toBe(-1);
    expect(rules('exposed').strikeDiceDelta).toBe(1);
    expect(rules('exposed-rich').strikeDiceDelta).toBe(1);
    expect(rules('normal').strikeDiceDelta).toBe(0);
    // Muddy upgrades the gathering dice to d20.
    expect(rules('muddy').strikeDieSides).toBe(20);
    expect(rules('normal').strikeDieSides).toBe(10);
    // Volatile roll remap.
    expect(rules('volatile').volatileRollRemap).toBe(true);
    expect(rules('normal').volatileRollRemap).toBe(false);
    // Explosive injury / Hazard 1d4 / Barren no rare yield.
    expect(rules('explosive').explosiveInjuryOnUnclearedNp).toBe(true);
    expect(rules('normal').explosiveInjuryOnUnclearedNp).toBe(false);
    expect(rules('hazard').hazardDamageDieSides).toBe(4);
    expect(rules('normal').hazardDamageDieSides).toBe(0);
    expect(rules('barren').noRareYield).toBe(true);
    // Alloy half normal yield + two rare materials.
    expect(rules('alloy').halfNormalYield).toBe(true);
    expect(rules('alloy').rareYieldMaterialCount).toBe(2);
    expect(rules('normal').rareYieldMaterialCount).toBe(1);
    // Hardened doubles tool bonuses; Rich/Exposed Rich double yields.
    expect(rules('hardened').doubledToolBonus).toBe(true);
    expect(rules('rich').doubledYields).toBe(true);
    expect(rules('exposed-rich').doubledYields).toBe(true);
    expect(rules('normal').doubledToolBonus).toBe(false);
    expect(rules('normal').doubledYields).toBe(false);
    // Deep last-HP rules.
    expect(rules('deep').deepLastHpRareForBoth).toBe(true);
    expect(rules('normal').deepLastHpRareForBoth).toBe(false);
  });
});

describe('rollOutcropVariation', () => {
  it('maps every 1d20 face to its canonical variation', () => {
    const expected: [number, string][] = [
      [1, 'explosive'],
      [2, 'hazard'],
      [3, 'barren'],
      [4, 'obscured'],
      [5, 'muddy'],
      [6, 'volatile'],
      [7, 'normal'],
      [10, 'normal'],
      [14, 'normal'],
      [15, 'deep'],
      [16, 'alloy'],
      [17, 'hardened'],
      [18, 'exposed'],
      [19, 'rich'],
      [20, 'exposed-rich'],
    ];
    for (const [roll, id] of expected) {
      expect(rollOutcropVariation(roll).id).toBe(id);
    }
  });

  it('throws on a roll outside 1-20', () => {
    expect(() => rollOutcropVariation(0)).toThrow();
    expect(() => rollOutcropVariation(21)).toThrow();
    expect(() => rollOutcropVariation(7.5)).toThrow();
    expect(() => rollOutcropVariation(NaN)).toThrow();
  });
});

describe('getOutcropVariation', () => {
  it('resolves canonical ids', () => {
    expect(getOutcropVariation('deep').name).toBe('Deep Node');
  });

  it('throws on an unknown id', () => {
    expect(() => getOutcropVariation('shiny')).toThrow(/unknown outcrop variation/i);
  });
});

// ---------------------------------------------------------------------------
// Node Listings — T1 & T2 tables
// ---------------------------------------------------------------------------

describe('LYRIAN_OUTCROP_NODE_LISTINGS — verbatim T1/T2 tables', () => {
  it('encodes the T1 table exactly (Safe "-" Lucky Yield = 0 units)', () => {
    expect(LYRIAN_OUTCROP_NODE_LISTINGS[1]).toEqual({
      safe: {
        nodePoints: { min: 20, max: 25 },
        luckyPoints: { min: 0, max: 0 },
        yieldUnits: 250,
        luckyYieldUnits: 0,
      },
      easy: {
        nodePoints: { min: 40, max: 45 },
        luckyPoints: { min: 5, max: 10 },
        yieldUnits: 500,
        luckyYieldUnits: 250,
      },
      standard: {
        nodePoints: { min: 45, max: 50 },
        luckyPoints: { min: 10, max: 15 },
        yieldUnits: 750,
        luckyYieldUnits: 250,
      },
      tough: {
        nodePoints: { min: 35, max: 45 },
        luckyPoints: { min: 15, max: 20 },
        yieldUnits: 500,
        luckyYieldUnits: 500,
      },
      greedy: {
        nodePoints: { min: 25, max: 30 },
        luckyPoints: { min: 30, max: 35 },
        yieldUnits: 250,
        luckyYieldUnits: 750,
      },
    });
  });

  it('encodes the T2 table exactly (Safe NP is the fixed value 60)', () => {
    expect(LYRIAN_OUTCROP_NODE_LISTINGS[2]).toEqual({
      safe: {
        nodePoints: { min: 60, max: 60 },
        luckyPoints: { min: 0, max: 0 },
        yieldUnits: 500,
        luckyYieldUnits: 0,
      },
      easy: {
        nodePoints: { min: 50, max: 60 },
        luckyPoints: { min: 25, max: 35 },
        yieldUnits: 500,
        luckyYieldUnits: 250,
      },
      standard: {
        nodePoints: { min: 55, max: 65 },
        luckyPoints: { min: 30, max: 40 },
        yieldUnits: 750,
        luckyYieldUnits: 250,
      },
      tough: {
        nodePoints: { min: 45, max: 55 },
        luckyPoints: { min: 45, max: 55 },
        yieldUnits: 500,
        luckyYieldUnits: 500,
      },
      greedy: {
        nodePoints: { min: 35, max: 45 },
        luckyPoints: { min: 55, max: 65 },
        yieldUnits: 250,
        luckyYieldUnits: 750,
      },
    });
  });

  it('encodes the tier meta: 2-4 HP, 1050/4050 caps, verbatim material notes', () => {
    expect(LYRIAN_OUTCROP_TIER_META[1].hpRange).toEqual({ min: 2, max: 4 });
    expect(LYRIAN_OUTCROP_TIER_META[2].hpRange).toEqual({ min: 2, max: 4 });
    expect(LYRIAN_OUTCROP_TIER_META[1].rareYieldCostCap).toBe(1050);
    expect(LYRIAN_OUTCROP_TIER_META[2].rareYieldCostCap).toBe(4050);
    expect(LYRIAN_OUTCROP_TIER_META[1].normalYieldNote).toContain(
      'Iron or Magical Fuel for mining, Pine for woodcutting and alchemy units for plant gathering',
    );
    expect(LYRIAN_OUTCROP_TIER_META[2].normalYieldNote).toContain(
      'Tamahagane instead of iron and Maple instead of Pine',
    );
  });
});

// ---------------------------------------------------------------------------
// generateOutcrop
// ---------------------------------------------------------------------------

describe('generateOutcrop', () => {
  it('is deterministic for a given seed', () => {
    const input = { tier: 1 as OutcropTier, difficulty: 'easy' as OutcropDifficulty, seed: 'iron-vein' };
    expect(generateOutcrop(input)).toEqual(generateOutcrop(input));
  });

  it('rolls every tier/difficulty inside the rulebook ranges with HP 2-4', () => {
    for (const tier of TIERS) {
      for (const difficulty of DIFFICULTIES) {
        const listing = LYRIAN_OUTCROP_NODE_LISTINGS[tier][difficulty];
        const generated = generateOutcrop({ tier, difficulty, seed: `${tier}-${difficulty}` });
        expect(generated.nodePoints).toBeGreaterThanOrEqual(listing.nodePoints.min);
        expect(generated.nodePoints).toBeLessThanOrEqual(listing.nodePoints.max);
        expect(generated.luckyPoints).toBeGreaterThanOrEqual(listing.luckyPoints.min);
        expect(generated.luckyPoints).toBeLessThanOrEqual(listing.luckyPoints.max);
        expect(generated.hp).toBeGreaterThanOrEqual(2);
        expect(generated.hp).toBeLessThanOrEqual(4);
        expect(generated.yieldUnits).toBe(listing.yieldUnits);
        expect(generated.luckyYieldUnits).toBe(listing.luckyYieldUnits);
        // A fresh outcrop: full HP, nobody gathered today, no variation.
        expect(generated.remainingHp).toBe(generated.hp);
        expect(generated.gatheredTodayByActorIds).toEqual([]);
        expect(generated.variationId).toBeNull();
      }
    }
  });

  it('honours the injected rollInt roller (floor/ceiling probes)', () => {
    const floored = generateOutcrop({
      tier: 1,
      difficulty: 'standard',
      rollInt: (min) => min,
    });
    expect(floored.nodePoints).toBe(45);
    expect(floored.luckyPoints).toBe(10);
    const ceiled = generateOutcrop({
      tier: 1,
      difficulty: 'standard',
      rollInt: (_min, max) => max,
    });
    expect(ceiled.nodePoints).toBe(50);
    expect(ceiled.luckyPoints).toBe(15);
  });

  it('pins the fixed T2 Safe values (NP 60, no Lucky Yield)', () => {
    for (const rollInt of [(min: number) => min, (_min: number, max: number) => max]) {
      const generated = generateOutcrop({ tier: 2, difficulty: 'safe', rollInt });
      expect(generated.nodePoints).toBe(60);
      expect(generated.luckyPoints).toBe(0);
      expect(generated.luckyYieldUnits).toBe(0);
    }
  });

  it('wires the GM variation roll (Normal 7-14, Deep 15, Exposed Rich 20)', () => {
    expect(generateOutcrop({ tier: 1, difficulty: 'tough', variationRoll: 7 }).variationId).toBe('normal');
    expect(generateOutcrop({ tier: 1, difficulty: 'tough', variationRoll: 15 }).variationId).toBe('deep');
    expect(generateOutcrop({ tier: 1, difficulty: 'tough', variationRoll: 20 }).variationId).toBe('exposed-rich');
    expect(() => generateOutcrop({ tier: 1, difficulty: 'tough', variationRoll: 21 })).toThrow();
  });

  it('throws on an unknown tier or difficulty', () => {
    expect(() => generateOutcrop({ tier: 3 as OutcropTier, difficulty: 'tough' })).toThrow();
    expect(() =>
      generateOutcrop({ tier: 1, difficulty: 'nightmare' as OutcropDifficulty }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// createGatheringSession
// ---------------------------------------------------------------------------

describe('createGatheringSession', () => {
  it('starts with 5 Strike Dice and empty point totals', () => {
    expect(BASE_STRIKE_DICE).toBe(5);
    const state = session();
    expect(state.actorId).toBe('john-mining');
    expect(state.gatheringSkill).toBe(5);
    expect(state.toolBonus).toBe(0);
    expect(state.strikeDiceRemaining).toBe(5);
    expect(state.strikeDiceSpent).toBe(0);
    expect(state.nodePoints).toBe(0);
    expect(state.luckyPoints).toBe(0);
    expect(state.ironFocusBonus).toBe(0);
    expect(state.hazardDamageTaken).toBe(0);
    expect(state.usedActions).toEqual([]);
    expect(state.status).toBe('in_progress');
  });

  it('applies the variation dice modifiers (Obscured/Muddy -1, Exposed/Exposed Rich +1)', () => {
    const dice = (variationId: string) =>
      createGatheringSession({
        outcrop: outcrop({ variationId }),
        actorId: 'a',
        gatheringSkill: 5,
      }).strikeDiceRemaining;
    expect(dice('normal')).toBe(5);
    expect(dice('obscured')).toBe(4);
    expect(dice('muddy')).toBe(4);
    expect(dice('exposed')).toBe(6);
    expect(dice('exposed-rich')).toBe(6);
  });

  it('enforces once-per-day per gatherer (gatheredTodayByActorIds)', () => {
    const taken = outcrop({ gatheredTodayByActorIds: ['john-mining', 'marla'] });
    expect(() =>
      createGatheringSession({ outcrop: taken, actorId: 'john-mining', gatheringSkill: 5 }),
    ).toThrow(/already gathered/i);
    // A different gatherer may still attempt the same node today.
    expect(() =>
      createGatheringSession({ outcrop: taken, actorId: 'marla', gatheringSkill: 5 }),
    ).toThrow(/already gathered/i);
    expect(() =>
      createGatheringSession({ outcrop: taken, actorId: 'enrin', gatheringSkill: 5 }),
    ).not.toThrow();
  });

  it('refuses a depleted outcrop (0 HP — "it can no longer be gathered from")', () => {
    expect(() =>
      createGatheringSession({
        outcrop: outcrop({ remainingHp: 0 }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
    ).toThrow(/depleted/i);
  });

  it('validates the gatherer inputs', () => {
    expect(() =>
      createGatheringSession({ outcrop: outcrop(), actorId: 'a', gatheringSkill: -1 }),
    ).toThrow();
    expect(() =>
      createGatheringSession({ outcrop: outcrop(), actorId: 'a', gatheringSkill: 5, toolBonus: -1 }),
    ).toThrow();
    expect(() =>
      createGatheringSession({ outcrop: outcrop(), actorId: 'a', gatheringSkill: 5, toolBonus: 2.5 }),
    ).toThrow();
  });

  it('does not mutate the outcrop it snapshots', () => {
    const source = outcrop({ gatheredTodayByActorIds: [] });
    createGatheringSession({ outcrop: source, actorId: 'a', gatheringSkill: 5 });
    expect(source.gatheredTodayByActorIds).toEqual([]);
    expect(source.remainingHp).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// LYRIAN_GATHERING_ACTIONS — the five Basic Gathering Actions
// ---------------------------------------------------------------------------

describe('LYRIAN_GATHERING_ACTIONS — canon action set', () => {
  it('pins costs, pools and the Rapid flag', () => {
    expect(LYRIAN_GATHERING_ACTIONS.basic_strike).toMatchObject({
      name: 'Basic Strike',
      rapid: true,
      strikeDiceCost: 1,
      npCost: 0,
      lpCost: 0,
      pool: 'np',
    });
    expect(LYRIAN_GATHERING_ACTIONS.lucky_strike).toMatchObject({
      name: 'Lucky Strike',
      rapid: true,
      strikeDiceCost: 1,
      npCost: 10,
      lpCost: 0,
      pool: 'lp',
    });
    expect(LYRIAN_GATHERING_ACTIONS.novices_perseverance).toMatchObject({
      name: 'Novice\u2019s Perseverance',
      rapid: false,
      strikeDiceCost: 1,
      pool: null,
    });
    expect(LYRIAN_GATHERING_ACTIONS.back_to_basics).toMatchObject({
      name: 'Back To Basics',
      rapid: false,
      strikeDiceCost: 2,
    });
    expect(LYRIAN_GATHERING_ACTIONS.iron_focus).toMatchObject({
      name: 'Iron Focus',
      rapid: false,
      strikeDiceCost: 1,
      npCost: 0,
      lpCost: 5,
      pool: 'np',
    });
    expect(BACK_TO_BASICS_LP_CONVERSION_CAP).toBe(60);
    expect(IRON_FOCUS_BONUS).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// executeGatheringStrike — per-action mechanics
// ---------------------------------------------------------------------------

describe('executeGatheringStrike — basic_strike', () => {
  it('adds d10 + gathering skill + modifiers to the node points', () => {
    const state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([7]),
    });
    // 7 + 5 skill = 12
    expect(state.nodePoints).toBe(12);
    expect(state.luckyPoints).toBe(0);
    expect(state.strikeDiceRemaining).toBe(4);
    expect(state.strikeDiceSpent).toBe(1);
    expect(state.usedActions).toEqual(['basic_strike']);
  });

  it('adds the tool bonus and doubles it on a Hardened node', () => {
    const plain = executeGatheringStrike(session({ toolBonus: 3 }), {
      action: 'basic_strike',
      rollDie: seqRollDie([7]),
    }).nodePoints;
    // 7 + 5 + 3 = 15
    expect(plain).toBe(15);
    const hardened = executeGatheringStrike(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'hardened' }),
        actorId: 'john-mining',
        gatheringSkill: 5,
        toolBonus: 3,
      }),
      { action: 'basic_strike', rollDie: seqRollDie([7]) },
    ).nodePoints;
    // "Tool bonuses are doubled." -> 7 + 5 + 6 = 18
    expect(hardened).toBe(18);
  });

  it('stacks the Iron Focus +5 bonus on later checks', () => {
    // Bank 16 LP (basic 14 NP, then a lucky strike paying 10 NP -> LP 16).
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    });
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([1]),
    });
    state = executeGatheringStrike(state, {
      action: 'iron_focus',
      rollDie: seqRollDie([1]),
    }); // pay 5 LP -> 11; NP 4 + 6 = 10; IF +5 active
    expect(state.ironFocusBonus).toBe(5);
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    });
    // 9 + 5 skill + 5 Iron Focus = 19 on top of the 10 already banked.
    expect(state.nodePoints).toBe(29);
  });

  it('remaps Volatile rolls (1-5 -> 1, 6-10 -> 10)', () => {
    const volatileSession = () =>
      createGatheringSession({
        outcrop: outcrop({ variationId: 'volatile' }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      });
    expect(
      executeGatheringStrike(volatileSession(), {
        action: 'basic_strike',
        rollDie: seqRollDie([3]),
      }).nodePoints,
    ).toBe(6); // 1 + 5
    expect(
      executeGatheringStrike(volatileSession(), {
        action: 'basic_strike',
        rollDie: seqRollDie([7]),
      }).nodePoints,
    ).toBe(15); // 10 + 5
    expect(
      executeGatheringStrike(volatileSession(), {
        action: 'basic_strike',
        rollDie: seqRollDie([10]),
      }).nodePoints,
    ).toBe(15); // 10 + 5
  });

  it('upgrades the strike die to d20 on a Muddy node', () => {
    const sidesSeen: number[] = [];
    const roller = (sides: number) => {
      sidesSeen.push(sides);
      return 7;
    };
    const state = executeGatheringStrike(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'muddy' }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { action: 'basic_strike', rollDie: roller },
    );
    expect(sidesSeen).toContain(20);
    expect(state.nodePoints).toBe(12); // 7 + 5 (d20 roll 7)
  });

  it('is Rapid — repeatable while Strike Dice last, then stops', () => {
    let state = session();
    for (let i = 0; i < 5; i += 1) {
      state = executeGatheringStrike(state, {
        action: 'basic_strike',
        rollDie: seqRollDie([1]),
      });
    }
    expect(state.strikeDiceRemaining).toBe(0);
    expect(state.nodePoints).toBe(30); // 5 x (1 + 5)
    expect(() =>
      executeGatheringStrike(state, { action: 'basic_strike', rollDie: seqRollDie([1]) }),
    ).toThrow(/no Strike Dice remaining/i);
  });

  it('returns a new state without mutating the input', () => {
    const state = session();
    executeGatheringStrike(state, { action: 'basic_strike', rollDie: seqRollDie([7]) });
    expect(state.nodePoints).toBe(0);
    expect(state.strikeDiceRemaining).toBe(5);
  });
});

describe('executeGatheringStrike — lucky_strike', () => {
  it('pays 10 Node Points and adds the check plus the +10 bonus to Lucky Points', () => {
    // Build up 10 NP first (Basic Strike roll 7 + skill 5 = 12 >= 10).
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([7]),
    });
    expect(state.nodePoints).toBe(12);
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    // Pay 10 NP (12 -> 2); check 7 + 5 skill + 10 strike bonus = 22 to LP.
    expect(state.nodePoints).toBe(2);
    expect(state.luckyPoints).toBe(22);
  });

  it('cannot go negative — refuses when the 10 NP cost is unpaid', () => {
    expect(() =>
      executeGatheringStrike(session(), {
        action: 'lucky_strike',
        rollDie: seqRollDie([7]),
      }),
    ).toThrow(/Node Points/i);
  });

  it('is Rapid — repeatable while the 10 NP cost stays payable', () => {
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // 14 NP
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([5]),
    }); // pay 10 -> 4 NP; LP 5+5+10 = 20
    expect(state.luckyPoints).toBe(20);
    expect(state.nodePoints).toBe(4);
    // Rapid again: allowed by the keyword, but the 10 NP cost is now unpaid.
    expect(() =>
      executeGatheringStrike(state, {
        action: 'lucky_strike',
        rollDie: seqRollDie([5]),
      }),
    ).toThrow(/Node Points/i);
  });
});

describe('executeGatheringStrike — novices_perseverance', () => {
  it('rolls two dice, picks the highest, and adds NO gathering skill', () => {
    const state = executeGatheringStrike(session(), {
      action: 'novices_perseverance',
      target: 'lp',
      rollDie: seqRollDie([3, 8]),
    });
    // 8 (highest) + 0 skill = 8 to LP; the lower roll is discarded.
    expect(state.luckyPoints).toBe(8);
    expect(state.nodePoints).toBe(0);
    expect(state.strikeDiceRemaining).toBe(4);
  });

  it('still applies the Iron Focus bonus and tool bonuses (only the skill is dropped)', () => {
    // Bank LP + activate Iron Focus (basic, lucky, iron_focus as above).
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    });
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([1]),
    }); // LP 16
    state = executeGatheringStrike(state, {
      action: 'iron_focus',
      rollDie: seqRollDie([1]),
    }); // LP 11; IF +5 active
    state = executeGatheringStrike(state, {
      action: 'novices_perseverance',
      target: 'lp',
      rollDie: seqRollDie([2, 3]),
    });
    // 3 (highest) + 5 Iron Focus = 8 (skill 5 NOT added); LP 11 + 8 = 19
    expect(state.luckyPoints).toBe(19);
  });

  it('can be used against either NP or LP', () => {
    const toNp = executeGatheringStrike(session(), {
      action: 'novices_perseverance',
      target: 'np',
      rollDie: seqRollDie([4, 9]),
    });
    expect(toNp.nodePoints).toBe(9);
    const toLp = executeGatheringStrike(session(), {
      action: 'novices_perseverance',
      target: 'lp',
      rollDie: seqRollDie([4, 9]),
    });
    expect(toLp.luckyPoints).toBe(9);
  });

  it('requires a target', () => {
    expect(() =>
      executeGatheringStrike(session(), {
        action: 'novices_perseverance',
        rollDie: seqRollDie([4, 9]),
      }),
    ).toThrow(/NP or LP/i);
  });

  it('is used once per session (no Rapid keyword)', () => {
    const state = executeGatheringStrike(session(), {
      action: 'novices_perseverance',
      target: 'lp',
      rollDie: seqRollDie([4, 9]),
    });
    expect(() =>
      executeGatheringStrike(state, {
        action: 'novices_perseverance',
        target: 'lp',
        rollDie: seqRollDie([4, 9]),
      }),
    ).toThrow(/already used/i);
  });
});

describe('executeGatheringStrike — back_to_basics', () => {
  it('converts all LP up to a maximum of 60 into NP (2 Strike Dice)', () => {
    // Bank 40 LP via two lucky strikes... simpler: convert from a banked LP.
    let state = session();
    // Bank LP with a lucky strike is NP-gated; use Novice's... NP is once-only.
    // Direct approach: two basic strikes to afford the 10 NP cost, then a
    // lucky strike, then convert.
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // 14 NP
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([9]),
    }); // pay 10 NP -> 4; LP 9+5+10 = 24
    const before = { np: state.nodePoints, lp: state.luckyPoints };
    state = executeGatheringStrike(state, { action: 'back_to_basics' });
    expect(before).toEqual({ np: 4, lp: 24 });
    expect(state.nodePoints).toBe(28); // 4 + 24
    expect(state.luckyPoints).toBe(0);
    expect(state.strikeDiceRemaining).toBe(1); // 1 + 1 + 2 Strike Dice spent
  });

  it('caps the conversion at 60 LP', () => {
    // Bank 80 LP over the cap within the 5-dice budget (tool bonus 15):
    // basic (30 NP), lucky x2 (pay 10 each, LP 40 each), then Back To Basics.
    let state = createGatheringSession({
      outcrop: outcrop(),
      actorId: 'john-mining',
      gatheringSkill: 5,
      toolBonus: 15,
    });
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([10]),
    }); // 10 + 5 + 15 = 30 NP
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([10]),
    }); // pay 10 NP -> 20; LP 10+5+15+10 = 40
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([10]),
    }); // pay 10 NP -> 10; LP 80 (> cap)
    expect(state.luckyPoints).toBe(80);
    state = executeGatheringStrike(state, { action: 'back_to_basics' });
    expect(state.luckyPoints).toBe(20); // 80 - 60 converted (cap)
    expect(state.nodePoints).toBe(70); // 10 + 60
    expect(state.strikeDiceRemaining).toBe(0); // 5 Strike Dice spent
  });

  it('deals 1d4 per Strike Dice used on a Hazard node (2 dice here)', () => {
    const state = executeGatheringStrike(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'hazard' }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { action: 'back_to_basics', rollDie: seqRollDie([2, 5]) },
    );
    expect(state.hazardDamageTaken).toBe(7);
  });

  it('is used once per session', () => {
    const state = executeGatheringStrike(session(), { action: 'back_to_basics' });
    expect(() =>
      executeGatheringStrike(state, { action: 'back_to_basics' }),
    ).toThrow(/already used/i);
  });
});

describe('executeGatheringStrike — iron_focus', () => {
  it('pays 5 Lucky Points, adds the check to NP, then grants +5 for the session', () => {
    // Bank 5 LP first: a lucky strike needs 10 NP, so bank NP then LP.
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // 14 NP
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([1]),
    }); // pay 10 NP -> 4; LP 1+5+10 = 16 >= 5
    expect(state.luckyPoints).toBe(16);
    state = executeGatheringStrike(state, {
      action: 'iron_focus',
      rollDie: seqRollDie([1]),
    });
    // Pay 5 LP (16 -> 11); check 1 + 5 = 6 to NP (4 -> 10); +5 afterwards.
    expect(state.luckyPoints).toBe(11);
    expect(state.nodePoints).toBe(10);
    expect(state.ironFocusBonus).toBe(5);
  });

  it('cannot pay the 5 LP cost from nothing', () => {
    expect(() =>
      executeGatheringStrike(session(), {
        action: 'iron_focus',
        rollDie: seqRollDie([1]),
      }),
    ).toThrow(/Lucky Points/i);
  });

  it('is used once per session', () => {
    let state = executeGatheringStrike(session(), {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    });
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([1]),
    }); // LP 16
    state = executeGatheringStrike(state, {
      action: 'iron_focus',
      rollDie: seqRollDie([1]),
    });
    expect(() =>
      executeGatheringStrike(state, { action: 'iron_focus', rollDie: seqRollDie([1]) }),
    ).toThrow(/already used/i);
  });
});

describe('executeGatheringStrike — hazard damage & rejections', () => {
  it('deals 1d4 per Strike Dice used on a Hazard node', () => {
    const state = executeGatheringStrike(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'hazard' }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { action: 'basic_strike', rollDie: seqRollDie([9, 3]) },
    );
    // Strike roll 9 + 3 hazard 1d4.
    expect(state.nodePoints).toBe(14);
    expect(state.hazardDamageTaken).toBe(3);
  });

  it('rejects unknown actions', () => {
    expect(() =>
      executeGatheringStrike(session(), {
        action: 'quake_strike' as StrikeActionId,
        rollDie: seqRollDie([5]),
      }),
    ).toThrow(/unknown/i);
  });

  it('rejects strikes on an ended session', () => {
    const ended = endGatheringSession(session()).sessionAfter;
    expect(() =>
      executeGatheringStrike(ended, { action: 'basic_strike', rollDie: seqRollDie([5]) }),
    ).toThrow(/already ended/i);
  });
});

// ---------------------------------------------------------------------------
// endGatheringSession — yields, HP depletion, once-per-day bookkeeping
// ---------------------------------------------------------------------------

describe('endGatheringSession — yields', () => {
  /** Session that clears NP (roll 9 + 5 = 14 >= 10) and optionally LP. */
  const clearingSession = (overrides: Partial<OutcropState> = {}) => {
    const state = createGatheringSession({
      outcrop: outcrop({
        nodePoints: 10,
        luckyPoints: 5,
        yieldUnits: 500,
        luckyYieldUnits: 250,
        ...overrides,
      }),
      actorId: 'john-mining',
      gatheringSkill: 5,
    });
    return state;
  };

  const clearNp = (state: GatheringSessionState) =>
    executeGatheringStrike(state, { action: 'basic_strike', rollDie: seqRollDie([9]) });

  it('pays the normal yield when NP is cleared; no rare reward without LP', () => {
    const result = endGatheringSession(clearNp(clearingSession()));
    expect(result.npCleared).toBe(true);
    expect(result.lpCleared).toBe(false);
    expect(result.yields).toEqual({
      normalYieldUnits: 500,
      luckyYieldUnits: 0,
      luckyYieldIsNormalMaterial: false,
      rareYieldMaterialCount: 0,
    });
  });

  it('pays the Lucky Yield too when both pools are cleared', () => {
    let state = clearNp(clearingSession()); // 14 NP >= 10 requirement
    // Second basic strike: the Lucky Strike's 10 NP cost must leave NP
    // cleared too ("cannot go negative" — 14 - 10 = 4 < 10 otherwise).
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // 28 NP
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    }); // pay 10 NP -> 18; LP 7+5+10 = 22 >= 5
    const result = endGatheringSession(state);
    expect(result.npCleared).toBe(true);
    expect(result.lpCleared).toBe(true);
    expect(result.yields.normalYieldUnits).toBe(500);
    expect(result.yields.luckyYieldUnits).toBe(250);
    expect(result.yields.rareYieldMaterialCount).toBe(1);
  });

  it('gates the rare reward on NP: "node points must still be cleared to gain any reward"', () => {
    // LP cleared (22 >= 5) but NP requirement 30 > 14 earned.
    let state = clearNp(clearingSession({ nodePoints: 30 }));
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    const result = endGatheringSession(state);
    expect(result.lpCleared).toBe(true);
    expect(result.npCleared).toBe(false);
    expect(result.yields.normalYieldUnits).toBe(0);
    expect(result.yields.luckyYieldUnits).toBe(0);
  });

  it('doubles both yields on a Rich node', () => {
    let state = clearNp(clearingSession({ variationId: 'rich' }));
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // keep NP cleared through the 10 NP lucky-strike cost
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    const result = endGatheringSession(state);
    expect(result.yields.normalYieldUnits).toBe(1000);
    expect(result.yields.luckyYieldUnits).toBe(500);
  });

  it('grants no Rare Yield on a Barren node', () => {
    let state = clearNp(clearingSession({ variationId: 'barren' }));
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    const result = endGatheringSession(state);
    expect(result.lpCleared).toBe(true);
    expect(result.yields.luckyYieldUnits).toBe(0);
    expect(result.yields.rareYieldMaterialCount).toBe(0);
  });

  it('halves the normal yield (rounded down) but grants TWO rare materials on an Alloy node', () => {
    let state = clearNp(clearingSession({ variationId: 'alloy', yieldUnits: 251 }));
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    }); // keep NP cleared through the 10 NP lucky-strike cost
    state = executeGatheringStrike(state, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    const result = endGatheringSession(state);
    expect(result.yields.normalYieldUnits).toBe(125); // floor(251 / 2)
    expect(result.yields.luckyYieldUnits).toBe(250);
    expect(result.yields.rareYieldMaterialCount).toBe(2);
  });

  it('Deep node: only the LAST HP grants rare yield; other HP yields normal materials for LP', () => {
    // Not the last HP (remainingHp 3): LP clearing yields NORMAL materials.
    let mid = clearNp(clearingSession({ variationId: 'deep', remainingHp: 3 }));
    mid = executeGatheringStrike(mid, {
      action: 'lucky_strike',
      rollDie: seqRollDie([7]),
    });
    const midResult = endGatheringSession(mid);
    expect(midResult.yields.luckyYieldUnits).toBe(250);
    expect(midResult.yields.luckyYieldIsNormalMaterial).toBe(true);

    // Last HP (remainingHp 1): rare yield is granted for the cleared values.
    const last = clearNp(clearingSession({ variationId: 'deep', remainingHp: 1 }));
    const lastResult = endGatheringSession(last);
    expect(lastResult.yields.luckyYieldUnits).toBe(250);
    expect(lastResult.yields.luckyYieldIsNormalMaterial).toBe(false);

    // Last HP with nothing cleared: no yields at all.
    const emptyResult = endGatheringSession(
      createGatheringSession({
        outcrop: outcrop({
          variationId: 'deep',
          nodePoints: 10,
          luckyPoints: 5,
          remainingHp: 1,
        }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
    );
    expect(emptyResult.yields.luckyYieldUnits).toBe(0);
  });

  it('Explosive node: inflicts an injury when the NP requirement is not completed', () => {
    // NP 10 required, only 0 earned -> explosion on a 1d10 roll of 10.
    const result = endGatheringSession(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'explosive', nodePoints: 10, luckyPoints: 5 }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { rollDie: seqRollDie([10]) },
    );
    expect(result.npCleared).toBe(false);
    expect(result.explosionInjury).toEqual(LYRIAN_INJURY_TABLE[9]); // Foot Injury
    // NP cleared -> no explosion.
    const safe = endGatheringSession(clearNp(clearingSession({ variationId: 'explosive' })));
    expect(safe.npCleared).toBe(true);
    expect(safe.explosionInjury).toBeNull();
  });
});

describe('endGatheringSession — depletion & once-per-day bookkeeping', () => {
  it('reduces the outcrop HP by 1 and records the gatherer for the day', () => {
    const result = endGatheringSession(session());
    expect(result.outcropAfter.remainingHp).toBe(2);
    expect(result.outcropAfter.gatheredTodayByActorIds).toEqual(['john-mining']);
    expect(result.actorId).toBe('john-mining');
    expect(result.breakdown.length).toBeGreaterThan(0);
  });

  it('supports multiple gatherers while HP lasts, then depletes', () => {
    const first = endGatheringSession(session());
    // A second gatherer may attempt the same node today.
    const second = endGatheringSession(
      createGatheringSession({
        outcrop: first.outcropAfter,
        actorId: 'marla',
        gatheringSkill: 5,
      }),
    );
    expect(second.outcropAfter.remainingHp).toBe(1);
    expect(second.outcropAfter.gatheredTodayByActorIds).toEqual([
      'john-mining',
      'marla',
    ]);
    // John may not gather again today.
    expect(() =>
      createGatheringSession({
        outcrop: second.outcropAfter,
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
    ).toThrow(/already gathered/i);
    // A third gatherer uses the last HP; the outcrop is now depleted.
    const third = endGatheringSession(
      createGatheringSession({
        outcrop: second.outcropAfter,
        actorId: 'enrin',
        gatheringSkill: 5,
      }),
    );
    expect(third.outcropAfter.remainingHp).toBe(0);
    expect(() =>
      createGatheringSession({
        outcrop: third.outcropAfter,
        actorId: 'marla',
        gatheringSkill: 5,
      }),
    ).toThrow(/depleted/i);
  });

  it('a new day resets the gathered-today list (caller-owned)', () => {
    const first = endGatheringSession(session());
    const newDay: OutcropState = {
      ...first.outcropAfter,
      gatheredTodayByActorIds: [],
    };
    expect(() =>
      createGatheringSession({
        outcrop: newDay,
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
    ).not.toThrow();
  });

  it('marks the session ended (no double settlement)', () => {
    const result = endGatheringSession(session());
    expect(result.sessionAfter.status).toBe('ended');
    expect(() => endGatheringSession(result.sessionAfter)).toThrow(/already ended/i);
  });

  it('accepts a deterministic seed for the injury roll', () => {
    const withSeed = endGatheringSession(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'explosive', nodePoints: 10, luckyPoints: 5 }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { seed: 'explosion' },
    );
    const replayed = endGatheringSession(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'explosive', nodePoints: 10, luckyPoints: 5 }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { seed: 'explosion' },
    );
    expect(withSeed.explosionInjury).toEqual(replayed.explosionInjury);
    expect(withSeed.explosionInjury).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// John Mining silver outcrop — the rulebook worked example (L1154-1157)
// ---------------------------------------------------------------------------

/**
 * Miner class abilities are caller-side in P10.3 (the engine models the five
 * Basic Gathering Actions). The worked example needs them, so the replay
 * applies them per their catalog texts:
 * - Power Rock Strike: "Make a gathering check at only half of your gathering
 *   bonus (rounded down) add the rolled amount to both node and lucky points."
 * - Efficient Strike: "Make a gathering check and apply it to NP. If this
 *   maxes node points, all overflow is converted into lucky points."
 */
const powerRockStrike = (
  state: GatheringSessionState,
  roll: number,
  skill: number,
): GatheringSessionState => {
  const total = roll + Math.floor(skill / 2); // half bonus, rounded down
  return {
    ...state,
    nodePoints: state.nodePoints + total,
    luckyPoints: state.luckyPoints + total,
  };
};

const efficientStrike = (
  state: GatheringSessionState,
  roll: number,
  skill: number,
): GatheringSessionState => {
  const total = roll + skill + state.ironFocusBonus;
  const room = Math.max(0, state.outcrop.nodePoints - state.nodePoints);
  const toNp = Math.min(total, room);
  return {
    ...state,
    nodePoints: state.nodePoints + toNp,
    luckyPoints: state.luckyPoints + (total - toNp),
  };
};

describe('John Mining silver outcrop — worked example replay', () => {
  it('reproduces every published total (40 NP / 15 LP, +5 mining bonus)', () => {
    // "a silver outcrop with 40 NP and 15 LP" — the Example Node numbers
    // (HP 3, 500 units yield / 500 lucky yield), Normal variation.
    const johnOutcrop = outcrop({
      difficulty: 'tough',
      nodePoints: 40,
      luckyPoints: 15,
      yieldUnits: 500,
      luckyYieldUnits: 500,
      variationId: 'normal',
    });
    let state = createGatheringSession({
      outcrop: johnOutcrop,
      actorId: 'john-mining',
      gatheringSkill: 5,
    });

    // "He opens with Power Rock Strike and rolls a 6. His gathering bonus is
    // halved, so he adds an 8 to both NP and LP"
    state = powerRockStrike(state, 6, 5);
    expect([state.nodePoints, state.luckyPoints]).toEqual([8, 8]);

    // "Iron Focus as his second action, and rolls a 1. He adds 6 to his NP
    // and lowers his LP by 5 for a total of 14 NP and 3 LP"
    state = executeGatheringStrike(state, {
      action: 'iron_focus',
      rollDie: seqRollDie([1]),
    });
    expect([state.nodePoints, state.luckyPoints]).toEqual([14, 3]);
    expect(state.ironFocusBonus).toBe(5);

    // "a basic strike and rolls a 9. He adds 9+5+5 (From IF) to his NP for a
    // total of 33 NP and 3 LP"
    state = executeGatheringStrike(state, {
      action: 'basic_strike',
      rollDie: seqRollDie([9]),
    });
    expect([state.nodePoints, state.luckyPoints]).toEqual([33, 3]);

    // "an efficient strike and rolls a 5. His total is 15, 7 of which gets
    // added to NP and 8 which overflows into LP for a total of 40 NP and 11 LP"
    state = efficientStrike(state, 5, 5);
    expect([state.nodePoints, state.luckyPoints]).toEqual([40, 11]);

    // "Novice's Perseverance and rolls a 3 and a 2. He picks the 3 (+5 from
    // IF) into LP for a total of 40 NP and 19 LP"
    state = executeGatheringStrike(state, {
      action: 'novices_perseverance',
      target: 'lp',
      rollDie: seqRollDie([3, 2]),
    });
    expect([state.nodePoints, state.luckyPoints]).toEqual([40, 19]);

    // "This beats both the NP and LP requirements, so John obtains both the
    // iron and silver rewards."
    const result = endGatheringSession(state);
    expect(result.npCleared).toBe(true);
    expect(result.lpCleared).toBe(true);
    expect(result.yields.normalYieldUnits).toBe(500);
    expect(result.yields.luckyYieldUnits).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// Canon pins — committed runtime catalog (CI-safe)
// ---------------------------------------------------------------------------

describe('canon pin — committed runtime catalog', () => {
  it('pins every variation description + roll range verbatim', () => {
    const body = loreBody('rulebook-variations');
    for (const variation of OUTCROP_VARIATIONS) {
      expect(body).toContain(
        `(${rollLabel(variation.rolls)}) ${variation.name}: ${variation.description}`,
      );
    }
    expect(body).toContain('The GM should roll a d20 to determine the modifier');
  });

  it('pins both Node Listing tables verbatim (pipe format)', () => {
    const capName: Record<OutcropDifficulty, string> = {
      safe: 'Safe',
      easy: 'Easy',
      standard: 'Standard',
      tough: 'Tough',
      greedy: 'Greedy',
    };
    for (const tier of TIERS) {
      const body = loreBody(tier === 1 ? 'rulebook-t1' : 'rulebook-t2');
      for (const difficulty of DIFFICULTIES) {
        const listing = LYRIAN_OUTCROP_NODE_LISTINGS[tier][difficulty];
        const row =
          `${capName[difficulty]} | ${rangeLabel(listing.nodePoints)} | ` +
          `${rangeLabel(listing.luckyPoints)} | ${unitsLabel(listing.yieldUnits)} | ` +
          `${luckyYieldLabel(listing.luckyYieldUnits)}`;
        expect(body).toContain(row);
      }
    }
  });

  it('pins the tier material notes + HP guidance verbatim', () => {
    expect(loreBody('rulebook-t1')).toContain(
      'The HP of a node should be between 2 to 4 HP on average.',
    );
    expect(loreBody('rulebook-t1')).toContain(LYRIAN_OUTCROP_TIER_META[1].normalYieldNote);
    expect(loreBody('rulebook-t1')).toContain(LYRIAN_OUTCROP_TIER_META[1].rareYieldNote);
    expect(loreBody('rulebook-t2')).toContain(LYRIAN_OUTCROP_TIER_META[2].normalYieldNote);
    expect(loreBody('rulebook-t2')).toContain(LYRIAN_OUTCROP_TIER_META[2].rareYieldNote);
  });

  it('pins the five Basic Gathering Action texts verbatim', () => {
    const body = loreBody('rulebook-basic-gathering-actions');
    for (const action of Object.values(LYRIAN_GATHERING_ACTIONS)) {
      expect(body).toContain(`${action.name}: ${action.description}`);
    }
  });

  it('pins the Rapid keyword (repeatable abilities) verbatim', () => {
    expect(findLyrianKeyword('rapid')!.description).toBe(
      'This ability can be used more than once per turn.',
    );
  });

  it('pins the session rules verbatim', () => {
    const body = loreBody('rulebook-gathering-2');
    expect(body).toContain('you receive 5 strike dice');
    expect(body).toContain('d10 + Gathering Skill + Modifiers');
    expect(body).toContain(
      'You must be able to pay the cost for these abilities to use them and cannot go negative.',
    );
    expect(body).toContain('You can only attempt to gather from an outcrop once per day.');
    expect(body).toContain(
      'multiple gatherers may gather from the same node while its HP lasts',
    );
  });

  it('pins the outcrop value definitions verbatim', () => {
    const body = loreBody('rulebook-outcrops');
    expect(body).toContain('A gathering attempt reduces this by 1 after it finishes.');
    expect(body).toContain(
      "The node's normal gathering points which must be cleared to claim any reward.",
    );
    expect(body).toContain('node points must still be cleared to gain any reward');
    expect(body).toContain('Yield: How much units are obtained from clearing');
    expect(body).toContain(
      'Lucky Yield: The rare resource that is obtained from clearing Lucky Points',
    );
  });

  it('pins the Example Node (Normal Dark Iron Outcrop) verbatim', () => {
    const body = loreBody('rulebook-example-node');
    expect(body).toContain('Normal Dark Iron Outcrop');
    expect(body).toContain('HP: 3');
    expect(body).toContain('Node Points: 40');
    expect(body).toContain('Lucky Points: 15');
    expect(body).toContain('Yield: 500 units of iron');
    expect(body).toContain('Lucky Yield: 500 units of Dark Iron.');
  });

  it('pins the John Mining worked example numbers verbatim', () => {
    const body = loreBody('rulebook-example-2');
    for (const fragment of [
      'John Mining comes across a silver outcrop with 40 NP and 15 LP',
      'mining bonus is a +5',
      'Power Rock Strike and rolls a 6',
      'adds an 8 to both NP and LP',
      'Iron Focus as his second action, and rolls a 1',
      '14 NP and 3 LP',
      'basic strike and rolls a 9',
      '9+5+5 (From IF)',
      '33 NP and 3 LP',
      'efficient strike and rolls a 5',
      'His total is 15, 7 of which gets added to NP and 8 which overflows into LP',
      '40 NP and 11 LP',
      'rolls a 3 and a 2',
      '40 NP and 19 LP',
      'obtains both the iron and silver rewards',
    ]) {
      expect(body).toContain(fragment);
    }
  });

  it('pins the Miner ability texts the worked example relies on', () => {
    expect(findLyrianAbility('power-rock-strike')!.description).toContain(
      'half of your gathering bonus (rounded down)',
    );
    expect(findLyrianAbility('power-rock-strike')!.description).toContain(
      'both node and lucky points',
    );
    expect(findLyrianAbility('efficient-strike')!.description).toContain(
      'all overflow is converted into lucky points',
    );
  });
});

// ---------------------------------------------------------------------------
// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/engine/combat/encounter-conclusion.test.ts).
// ---------------------------------------------------------------------------

const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

wikiDescribe('verbatim canon — rulebook-0.13.3.md (Gathering, L1096-1168)', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!wikiAvailable) return;
  const raw = readFileSync(RULEBOOK_PATH, 'utf8');
  const lines = raw.split('\n');
  const findLine = (needle: string): string =>
    normalize(lines.find((line) => line.includes(needle)) ?? '');

  it('pins the 1d20 Variations table (L1114) verbatim', () => {
    const variationsLine = findLine('(1) Explosive Node:');
    for (const variation of OUTCROP_VARIATIONS) {
      expect(variationsLine).toContain(
        `(${rollLabel(variation.rolls)}) ${variation.name}: ${variation.description}`,
      );
    }
    expect(variationsLine).toContain('(7-14) Normal Node: No changes');
  });

  it('pins the T1 Node Listing (L1127) verbatim', () => {
    const t1Line = findLine('Safe 20-25 0 250 units -');
    for (const difficulty of DIFFICULTIES) {
      const listing = LYRIAN_OUTCROP_NODE_LISTINGS[1][difficulty];
      const capName = difficulty[0].toUpperCase() + difficulty.slice(1);
      expect(t1Line).toContain(
        `${capName} ${rangeLabel(listing.nodePoints)} ${rangeLabel(listing.luckyPoints)} ` +
          `${unitsLabel(listing.yieldUnits)} ${luckyYieldLabel(listing.luckyYieldUnits)}`,
      );
    }
    // The HP guidance is its own line (L1126), right above the table.
    expect(normalize(raw)).toContain('The HP of a node should be between 2 to 4 HP on average.');
  });

  it('pins the T2 Node Listing (L1135) verbatim', () => {
    const t2Line = findLine('Safe 60 0 500 units -');
    for (const difficulty of DIFFICULTIES) {
      const listing = LYRIAN_OUTCROP_NODE_LISTINGS[2][difficulty];
      const capName = difficulty[0].toUpperCase() + difficulty.slice(1);
      expect(t2Line).toContain(
        `${capName} ${rangeLabel(listing.nodePoints)} ${rangeLabel(listing.luckyPoints)} ` +
          `${unitsLabel(listing.yieldUnits)} ${luckyYieldLabel(listing.luckyYieldUnits)}`,
      );
    }
  });

  it('pins the five Basic Gathering Actions (L1158-1168) verbatim', () => {
    for (const action of Object.values(LYRIAN_GATHERING_ACTIONS)) {
      const line = findLine(`${action.name}:`);
      expect(line).toContain(`${action.name}: ${action.description}`);
    }
  });

  it('pins the session rules + Example Node (L1102-1157) verbatim', () => {
    expect(findLine('When you start gathering you receive 5 strike dice')).toContain(
      'Each Strike Dice is a d10 that you may use to make gathering checks',
    );
    // The check formula is its own line (L1144) in the collapsed md export.
    expect(normalize(raw)).toContain('d10 + Gathering Skill + Modifiers');
    expect(findLine('You can only attempt to gather from an outcrop once per day')).toContain(
      'multiple gatherers may gather from the same node while its HP lasts',
    );
    const exampleNode = findLine('Normal Dark Iron Outcrop');
    expect(exampleNode).toContain('HP: 3');
    expect(exampleNode).toContain('Node Points: 40');
    expect(exampleNode).toContain('Lucky Points: 15');
    expect(exampleNode).toContain('Yield: 500 units of iron');
    expect(exampleNode).toContain('Lucky Yield: 500 units of Dark Iron.');
    const john = findLine('John Mining comes across a silver outcrop');
    expect(john).toContain('40 NP and 15 LP');
    expect(john).toContain('mining bonus is a +5');
    // The final bullet rides the same collapsed line as the Novice's roll.
    const johnFinal = findLine('rolls a 3 and a 2');
    expect(johnFinal).toContain('40 NP and 19 LP');
    expect(johnFinal).toContain('obtains both the iron and silver rewards');
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — outcrop generation + Strike/Explosive dice
// ride the injected [0,1) roller. Precedence: rollDie/rollInt > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('outcrop generation replays deterministically from the same raw roller seed', () => {
    const run = () => generateOutcrop({ tier: 1, difficulty: 'easy', random: seedrandom('outcrop-rng') });
    expect(run()).toEqual(run());
  });

  it('strike dice ride the injected roller and never Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 10) + 1 = 6; 6 + gathering skill 5 = 11 NP.
    const state = executeGatheringStrike(session(), { action: 'basic_strike', random: () => 0.5 });
    expect(state.nodePoints).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('the Explosive injury roll rides the injected roller', () => {
    const spy = vi.spyOn(Math, 'random');
    // NP 10 required, 0 earned -> explosion; floor(0.5 * 10) + 1 = 6 -> LYRIAN_INJURY_TABLE[5].
    const result = endGatheringSession(
      createGatheringSession({
        outcrop: outcrop({ variationId: 'explosive', nodePoints: 10, luckyPoints: 5 }),
        actorId: 'john-mining',
        gatheringSkill: 5,
      }),
      { random: () => 0.5 },
    );
    expect(result.npCleared).toBe(false);
    expect(result.explosionInjury).toEqual(LYRIAN_INJURY_TABLE[5]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
