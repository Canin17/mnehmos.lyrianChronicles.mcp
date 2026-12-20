/**
 * Lyrian Chronicles v0.13.3 — Skill Check resolver tests (P5.1).
 *
 * Canon: rulebook-0.13.3.md —
 * - "Choose Skills" / "How To Use Skills": "d20 + (Affiliated Sub Stat) +
 *   (Main Skill) + (Expertise)" — "Only 1 (the highest) expertise applies
 *   per roll." — "If the roll meets or exceeds the challenge rating then
 *   the challenge is cleared."
 * - Rank list: "10 = Initiate Task ... 15 = Professional Task ... 20 =
 *   Expert Task ... 25 = Specialist Task ... 30 = Master Task".
 * - "Expertise": "Any skill point added as expertise grants 2 points
 *   instead of 1."
 * - "Astra corruption" table (level difference): stage 3 "Character
 *   automatically fails all perception checks"; stage 4 "Character
 *   automatically fails all reason checks" (stages escalate cumulatively;
 *   stage 2 "All primary stats -1" does not touch sub stats).
 * - Starvation: -1 per level to the sub stat, floored at 0 (P3.2 rule).
 */
import {
  resolveSkillCheck,
  LYRIAN_RANK_DC,
  type LyrianSkillCheckInput,
} from '../../../src/engine/lyrian/skill-check';

/** Deterministic d20 roller for reproducible checks. */
const fixedRoll = (value: number) => () => value;

/** Athletics 5 + Fitness 4 base character used across the formula tests. */
const BASE: LyrianSkillCheckInput = {
  skill: 'athletics',
  skillPoints: 5,
  subStats: { fitness: 4 },
  dc: 15,
};

describe('formula — d20 + affiliated sub stat + skill points + expertise + modifiers', () => {
  it('resolves the full formula and exports the complete breakdown', () => {
    const result = resolveSkillCheck({
      ...BASE,
      expertises: [{ skill: 'athletics', topic: 'Swimming', points: 3 }],
      situationalModifiers: 2,
      rollD20: fixedRoll(10),
    });
    expect(result).toEqual({
      roll: 10,
      subStatBonus: 4,
      skillPoints: 5,
      appliedExpertise: { topic: 'Swimming', bonus: 6 },
      ignoredExpertises: [],
      modifiers: 2,
      total: 27, // 10 + 4 + 5 + 6 + 2
      dc: 15,
      success: true,
      margin: 12,
      autoFailedReason: null,
      critSuccess: false,
      critFail: false,
    });
  });

  it('no expertise: appliedExpertise is null and ignoredExpertises empty', () => {
    const result = resolveSkillCheck({ ...BASE, rollD20: fixedRoll(10) });
    expect(result.appliedExpertise).toBeNull();
    expect(result.ignoredExpertises).toEqual([]);
    expect(result.total).toBe(10 + 4 + 5);
  });

  it('negative situational modifiers subtract from the total', () => {
    const result = resolveSkillCheck({
      ...BASE,
      situationalModifiers: -3,
      rollD20: fixedRoll(10),
    });
    expect(result.modifiers).toBe(-3);
    expect(result.total).toBe(10 + 4 + 5 - 3);
  });

  it('expertise bonus is 2 points per expertise point (rulebook: Expertise)', () => {
    const result = resolveSkillCheck({
      ...BASE,
      expertises: [{ skill: 'athletics', topic: 'Climbing', points: 1 }],
      rollD20: fixedRoll(10),
    });
    expect(result.appliedExpertise?.bonus).toBe(2);
  });

  it('artisan skills have no affiliated sub stat (sub stat bonus 0)', () => {
    const result = resolveSkillCheck({
      skill: 'blacksmith',
      skillPoints: 5,
      subStats: { fitness: 4, cunning: 4 },
      dc: 15,
      rollD20: fixedRoll(10),
    });
    expect(result.subStatBonus).toBe(0);
    expect(result.total).toBe(10 + 5);
  });
});

describe('only 1 (the highest) expertise applies per roll', () => {
  it('the highest-points expertise is applied; the rest are reported ignored', () => {
    const result = resolveSkillCheck({
      ...BASE,
      expertises: [
        { skill: 'athletics', topic: 'Forests', points: 2 }, // +4
        { skill: 'athletics', topic: 'Wayfinding', points: 5 }, // +10
      ],
      rollD20: fixedRoll(10),
    });
    expect(result.appliedExpertise).toEqual({ topic: 'Wayfinding', bonus: 10 });
    expect(result.ignoredExpertises).toEqual([{ topic: 'Forests', bonus: 4 }]);
    // 10 + 4 + 5 + 10 — NOT +14: the lower expertise does not stack.
    expect(result.total).toBe(29);
  });

  it('expertises for other skills neither apply nor appear as ignored', () => {
    const result = resolveSkillCheck({
      ...BASE,
      expertises: [
        { skill: 'athletics', topic: 'Swimming', points: 3 },
        { skill: 'survival', topic: 'Fishing', points: 9 },
      ],
      rollD20: fixedRoll(10),
    });
    expect(result.appliedExpertise).toEqual({ topic: 'Swimming', bonus: 6 });
    expect(result.ignoredExpertises).toEqual([]);
    expect(result.total).toBe(10 + 4 + 5 + 6);
  });

  it('equal bonuses: the first-listed expertise wins (stable tie-break)', () => {
    const result = resolveSkillCheck({
      ...BASE,
      expertises: [
        { skill: 'athletics', topic: 'Swimming', points: 3 },
        { skill: 'athletics', topic: 'Jumping', points: 3 },
      ],
      rollD20: fixedRoll(10),
    });
    expect(result.appliedExpertise).toEqual({ topic: 'Swimming', bonus: 6 });
    expect(result.ignoredExpertises).toEqual([{ topic: 'Jumping', bonus: 6 }]);
  });
});

describe('canonical rank DC presets ("How To Use Skills" rank list)', () => {
  it('match the rulebook rank numbers', () => {
    expect(LYRIAN_RANK_DC).toEqual({
      initiate: 10,
      professional: 15,
      expert: 20,
      specialist: 25,
      master: 30,
    });
  });

  it('the same character (total 19) passes professional and fails expert', () => {
    const base = { ...BASE, rollD20: fixedRoll(10) }; // 10 + 4 + 5 = 19
    expect(resolveSkillCheck({ ...base, dc: LYRIAN_RANK_DC.professional }).success).toBe(true);
    expect(resolveSkillCheck({ ...base, dc: LYRIAN_RANK_DC.expert }).success).toBe(false);
  });

  it('"meets or exceeds the challenge rating": total === dc clears, dc - 1 fails', () => {
    const base = { ...BASE, rollD20: fixedRoll(10) }; // total 19
    const meet = resolveSkillCheck({ ...base, dc: 19 });
    expect(meet.success).toBe(true);
    expect(meet.margin).toBe(0);
    const miss = resolveSkillCheck({ ...base, dc: 20 });
    expect(miss.success).toBe(false);
    expect(miss.margin).toBe(-1);
  });
});

describe('deterministic seeded RNG (seedrandom) and injected roller', () => {
  it('the same seed reproduces the identical roll and result', () => {
    const input: LyrianSkillCheckInput = { ...BASE, seed: 'fort-caen' };
    const first = resolveSkillCheck(input);
    const second = resolveSkillCheck(input);
    expect(first).toEqual(second);
    expect(first.roll).toBeGreaterThanOrEqual(1);
    expect(first.roll).toBeLessThanOrEqual(20);
  });

  it('different seeds roll differently (not all identical)', () => {
    const rolls = ['seed-a', 'seed-b', 'seed-c', 'seed-d', 'seed-e'].map(
      (seed) => resolveSkillCheck({ ...BASE, seed }).roll,
    );
    expect(new Set(rolls).size).toBeGreaterThan(1);
  });

  it('an injected rollD20 overrides the seed', () => {
    const result = resolveSkillCheck({ ...BASE, seed: 'fort-caen', rollD20: fixedRoll(20) });
    expect(result.roll).toBe(20);
    expect(result.critSuccess).toBe(true);
  });

  it('without seed or roller the roll stays in 1..20 and the total adds up', () => {
    const result = resolveSkillCheck({ ...BASE });
    expect(result.roll).toBeGreaterThanOrEqual(1);
    expect(result.roll).toBeLessThanOrEqual(20);
    expect(result.total).toBe(
      result.roll + result.subStatBonus + result.skillPoints + result.modifiers,
    );
  });
});

describe('starvation penalty (-1 per level to the sub stat, floored at 0)', () => {
  it('reduces the affiliated sub stat one-for-one', () => {
    const result = resolveSkillCheck({
      ...BASE,
      starvationLevel: 2,
      rollD20: fixedRoll(10),
    });
    expect(result.subStatBonus).toBe(2); // fitness 4 - 2
    expect(result.total).toBe(10 + 2 + 5);
  });

  it('floors at 0 for deep starvation', () => {
    const result = resolveSkillCheck({
      ...BASE,
      starvationLevel: 10,
      rollD20: fixedRoll(10),
    });
    expect(result.subStatBonus).toBe(0);
  });

  it('starvation level 0 (default) leaves the sub stat intact', () => {
    expect(resolveSkillCheck({ ...BASE, rollD20: fixedRoll(10) }).subStatBonus).toBe(4);
  });
});

describe('astra corruption auto-fails ("Astra corruption" table)', () => {
  it('stage 3 auto-fails perception checks even above the DC', () => {
    const result = resolveSkillCheck({
      skill: 'perception',
      skillPoints: 5,
      subStats: { awareness: 4 },
      dc: 10,
      astraCorruptionLevel: 3,
      rollD20: fixedRoll(20),
    });
    expect(result.autoFailedReason).toBe('astra-stage-3-perception');
    // 20 + 4 + 5 = 29 — above the DC of 10, yet failed by corruption.
    expect(result.total).toBe(29);
    expect(result.success).toBe(false);
    expect(result.critSuccess).toBe(true);
  });

  it('stage 3 does not auto-fail other awareness skills', () => {
    const result = resolveSkillCheck({
      skill: 'survival',
      skillPoints: 5,
      subStats: { awareness: 4 },
      dc: 10,
      astraCorruptionLevel: 3,
      rollD20: fixedRoll(10),
    });
    expect(result.autoFailedReason).toBeNull();
    expect(result.success).toBe(true);
  });

  it('stage 4 auto-fails every reason-affiliated skill', () => {
    for (const skill of ['magic', 'medicine', 'history', 'common_knowledge'] as const) {
      const result = resolveSkillCheck({
        skill,
        skillPoints: 5,
        subStats: { reason: 4 },
        dc: 10,
        astraCorruptionLevel: 4,
        rollD20: fixedRoll(20),
      });
      expect(result.autoFailedReason).toBe('astra-stage-4-reason');
      expect(result.success).toBe(false);
    }
  });

  it('stage 4 does not auto-fail non-reason skills', () => {
    const result = resolveSkillCheck({
      ...BASE, // athletics — fitness-affiliated
      astraCorruptionLevel: 4,
      rollD20: fixedRoll(20),
    });
    expect(result.autoFailedReason).toBeNull();
    expect(result.success).toBe(true);
  });

  it('stage 2 (primary stats -1) auto-fails no check', () => {
    const result = resolveSkillCheck({
      skill: 'perception',
      skillPoints: 5,
      subStats: { awareness: 4 },
      dc: 10,
      astraCorruptionLevel: 2,
      rollD20: fixedRoll(10),
    });
    expect(result.autoFailedReason).toBeNull();
    expect(result.success).toBe(true);
  });

  it('stages escalate: stage 5+ still auto-fails (cumulative table)', () => {
    const perception = resolveSkillCheck({
      skill: 'perception',
      skillPoints: 5,
      subStats: { awareness: 4 },
      dc: 10,
      astraCorruptionLevel: 5,
      rollD20: fixedRoll(10),
    });
    expect(perception.autoFailedReason).toBe('astra-stage-3-perception');
    const magic = resolveSkillCheck({
      skill: 'magic',
      skillPoints: 5,
      subStats: { reason: 4 },
      dc: 10,
      astraCorruptionLevel: 7,
      rollD20: fixedRoll(10),
    });
    expect(magic.autoFailedReason).toBe('astra-stage-4-reason');
  });
});

describe('natural 1 / natural 20 critical flags', () => {
  it('a natural 1 flags critFail (and never critSuccess)', () => {
    const result = resolveSkillCheck({ ...BASE, rollD20: fixedRoll(1) });
    expect(result.critFail).toBe(true);
    expect(result.critSuccess).toBe(false);
    expect(result.total).toBe(1 + 4 + 5);
  });

  it('a natural 20 flags critSuccess (and never critFail)', () => {
    const result = resolveSkillCheck({ ...BASE, rollD20: fixedRoll(20) });
    expect(result.critSuccess).toBe(true);
    expect(result.critFail).toBe(false);
  });

  it('mid rolls flag neither', () => {
    const result = resolveSkillCheck({ ...BASE, rollD20: fixedRoll(10) });
    expect(result.critFail).toBe(false);
    expect(result.critSuccess).toBe(false);
  });

  it('a natural 20 does not auto-succeed: success still follows the total', () => {
    const result = resolveSkillCheck({
      ...BASE,
      dc: LYRIAN_RANK_DC.master, // 20 + 4 + 5 = 29 < 30
      rollD20: fixedRoll(20),
    });
    expect(result.critSuccess).toBe(true);
    expect(result.success).toBe(false);
  });
});

describe('affiliated sub stat lookup (getAffiliatedSubStat wiring)', () => {
  it.each([
    ['riding', 1], // fitness
    ['stealth', 2], // cunning
    ['magic', 3], // reason
    ['perception', 4], // awareness
    ['negotiation', 5], // presence
  ] as const)('%s adds its affiliated sub stat value (%i)', (skill, expected) => {
    const result = resolveSkillCheck({
      skill,
      skillPoints: 3,
      // Distinct values per sub stat so a wrong affiliation is caught.
      subStats: { fitness: 1, cunning: 2, reason: 3, awareness: 4, presence: 5 },
      dc: 15,
      rollD20: fixedRoll(10),
    });
    expect(result.subStatBonus).toBe(expected);
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — the P5.1 resolver accepts a raw [0,1)
// roller (CombatRNG shape) so encounter rolls ride the seeded stream and
// rewind with snapshot()/restore(). Precedence: rollD20 > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('replays deterministically from the same raw roller seed', () => {
    const run = () => resolveSkillCheck({ ...BASE, random: seedrandom('skill-check-rng') });
    expect(run()).toEqual(run());
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 20) + 1 = 11.
    expect(resolveSkillCheck({ ...BASE, random: () => 0.5 }).roll).toBe(11);
    // random beats seed.
    expect(resolveSkillCheck({ ...BASE, random: () => 0.5, seed: 'ignored' }).roll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rollD20 outranks the injected roller', () => {
    expect(resolveSkillCheck({ ...BASE, rollD20: fixedRoll(4), random: () => 0.5 }).roll).toBe(4);
  });
});
