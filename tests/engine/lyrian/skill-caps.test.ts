/**
 * Lyrian Chronicles v0.13.3 — Spirit Core skill cap validator tests (P3.4).
 *
 * Canon: rulebook-0.13.3.md —
 * - "Skill cap:" — 15 skill pts + 15 expertise pts; "When you reach 5k spirit
 *   core, this limit is increased by another 5 points"; "At Skybound tier
 *   (10k spirit core), this limit is removed"; "Any bonuses to skills, such
 *   as through presence concealment, items etc are not affected by this cap".
 * - "Artisan Skills: Cap" — 10 normal + 10 expertise points per expertise,
 *   "10 expertise points in multiple different expertise's"; NO Spirit Core
 *   scaling (the 5k/10k scaling lives in the main-skill section only).
 * - "Gathering Cap and Expertise" — 15 skill points, "no possible expertises".
 * - "Skybound Trial" — breaking past 9999 EXP requires the trial, so the
 *   skyboundCompleted flag and the 10k threshold are the same canon gate.
 */
import {
  getSkillCap,
  validateSkillAllocation,
  MAIN_SKILL_CAP,
  MAIN_SKILL_CAP_SPIRIT_CORE_THRESHOLD,
  MAIN_SKILL_CAP_SPIRIT_CORE_BONUS,
  SKYBOUND_SPIRIT_CORE,
  ARTISAN_SKILL_CAP,
  ARTISAN_EXPERTISE_CAP,
  GATHERING_SKILL_CAP,
} from '../../../src/engine/lyrian/skill-caps';

// Spirit Core boundaries required by the P3.4 task.
const SPIRIT_CORE_BOUNDARIES = [0, 4999, 5000, 9999, 10000, 12000];

describe('canon constants (rulebook-0.13.3.md)', () => {
  it('match the rulebook numbers', () => {
    expect(MAIN_SKILL_CAP).toBe(15);
    expect(MAIN_SKILL_CAP_SPIRIT_CORE_THRESHOLD).toBe(5000);
    expect(MAIN_SKILL_CAP_SPIRIT_CORE_BONUS).toBe(5);
    expect(SKYBOUND_SPIRIT_CORE).toBe(10000);
    expect(ARTISAN_SKILL_CAP).toBe(10);
    expect(ARTISAN_EXPERTISE_CAP).toBe(10);
    expect(GATHERING_SKILL_CAP).toBe(15);
  });
});

describe('getSkillCap — main skills ("Skill cap:" section)', () => {
  it.each([
    [0, 15],
    [4999, 15],
    [5000, 20],
    [9999, 20],
  ])('Spirit Core %i: %i skill pts / %i expertise pts', (spiritCore, expected) => {
    expect(getSkillCap('main', spiritCore)).toEqual({
      skillPoints: expected,
      expertisePoints: expected,
    });
  });

  it.each([10000, 12000])('Spirit Core %i: uncapped (Skybound tier)', (spiritCore) => {
    expect(getSkillCap('main', spiritCore)).toEqual({
      skillPoints: null,
      expertisePoints: null,
    });
  });

  it('skyboundCompleted lifts the cap (canon gate past 9999 EXP)', () => {
    expect(getSkillCap('main', 0, true)).toEqual({ skillPoints: null, expertisePoints: null });
    expect(getSkillCap('main', 9999, true)).toEqual({ skillPoints: null, expertisePoints: null });
  });

  it('the 5k threshold is inclusive (>= 5000), the Skybound tier is inclusive (>= 10000)', () => {
    expect(getSkillCap('main', 4999).skillPoints).toBe(15);
    expect(getSkillCap('main', 5000).skillPoints).toBe(20);
    expect(getSkillCap('main', 9999).skillPoints).toBe(20);
    expect(getSkillCap('main', 10000).skillPoints).toBeNull();
  });
});

describe('getSkillCap — artisan skills (self-contained 10/10 cap)', () => {
  it.each(SPIRIT_CORE_BOUNDARIES)(
    'Spirit Core %i: 10 skill pts / 10 expertise pts (no Spirit Core scaling)',
    (spiritCore) => {
      expect(getSkillCap('artisan', spiritCore)).toEqual({
        skillPoints: 10,
        expertisePoints: 10,
      });
    },
  );

  it('skyboundCompleted does not lift the artisan cap', () => {
    expect(getSkillCap('artisan', 12000, true)).toEqual({ skillPoints: 10, expertisePoints: 10 });
  });
});

describe('getSkillCap — gathering skills (15 pts, zero expertise)', () => {
  it.each(SPIRIT_CORE_BOUNDARIES)(
    'Spirit Core %i: 15 skill pts / 0 expertise pts (no expertises possible)',
    (spiritCore) => {
      expect(getSkillCap('gathering', spiritCore)).toEqual({
        skillPoints: 15,
        expertisePoints: 0,
      });
    },
  );

  it('skyboundCompleted does not lift the gathering cap', () => {
    expect(getSkillCap('gathering', 12000, true)).toEqual({ skillPoints: 15, expertisePoints: 0 });
  });
});

describe('validateSkillAllocation — main skill boundaries', () => {
  it('Spirit Core 0: 15 pts valid, 16 pts invalid with an actionable error', () => {
    expect(validateSkillAllocation({ skills: { athletics: 15 }, spiritCore: 0, expertises: [] }).valid).toBe(true);

    const result = validateSkillAllocation({ skills: { athletics: 16 }, spiritCore: 0, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      skill: 'athletics',
      kind: 'skill-points',
      points: 16,
      cap: 15,
    });
    expect(result.errors[0].message).toContain('athletics');
    expect(result.errors[0].message).toContain('16');
    expect(result.errors[0].message).toContain('15');
  });

  it('Spirit Core 4999: still capped at 15 (5k threshold is >=)', () => {
    const result = validateSkillAllocation({ skills: { athletics: 16 }, spiritCore: 4999, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].cap).toBe(15);
  });

  it('Spirit Core 5000: 20 pts valid, 21 pts invalid', () => {
    expect(validateSkillAllocation({ skills: { athletics: 20 }, spiritCore: 5000, expertises: [] }).valid).toBe(true);
    const result = validateSkillAllocation({ skills: { athletics: 21 }, spiritCore: 5000, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ points: 21, cap: 20 });
  });

  it('Spirit Core 9999: capped at 20', () => {
    const result = validateSkillAllocation({ skills: { athletics: 21 }, spiritCore: 9999, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors[0].cap).toBe(20);
  });

  it('Spirit Core 10000: uncapped — any investment is valid', () => {
    expect(validateSkillAllocation({ skills: { athletics: 500 }, spiritCore: 10000, expertises: [] }).valid).toBe(true);
  });

  it('Spirit Core 12000 + skyboundCompleted: uncapped', () => {
    expect(
      validateSkillAllocation({
        skills: { athletics: 999 },
        spiritCore: 12000,
        skyboundCompleted: true,
        expertises: [],
      }).valid,
    ).toBe(true);
  });
});

describe('validateSkillAllocation — expertise caps (main skills)', () => {
  it('Spirit Core 0: 15 expertise pts valid, 16 invalid', () => {
    const valid = validateSkillAllocation({
      skills: {},
      expertises: [{ skill: 'athletics', topic: 'Swimming', points: 15 }],
      spiritCore: 0,
    });
    expect(valid.valid).toBe(true);

    const invalid = validateSkillAllocation({
      skills: {},
      expertises: [{ skill: 'athletics', topic: 'Swimming', points: 16 }],
      spiritCore: 0,
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors[0]).toMatchObject({
      skill: 'athletics',
      topic: 'Swimming',
      kind: 'expertise-points',
      points: 16,
      cap: 15,
    });
  });

  it('Spirit Core 5000: 20 expertise pts valid, 21 invalid', () => {
    expect(
      validateSkillAllocation({
        skills: {},
        expertises: [{ skill: 'perception', topic: 'Urban', points: 20 }],
        spiritCore: 5000,
      }).valid,
    ).toBe(true);
    const result = validateSkillAllocation({
      skills: {},
      expertises: [{ skill: 'perception', topic: 'Urban', points: 21 }],
      spiritCore: 5000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ points: 21, cap: 20 });
  });

  it('Spirit Core 10000: expertise uncapped', () => {
    expect(
      validateSkillAllocation({
        skills: {},
        expertises: [{ skill: 'perception', topic: 'Urban', points: 100 }],
        spiritCore: 10000,
      }).valid,
    ).toBe(true);
  });

  it('duplicate entries for the same expertise merge before capping', () => {
    // Two entries for one expertise (case/whitespace-insensitive topic match):
    // 10 + 10 = 20 > 15 cap at Spirit Core 0.
    const result = validateSkillAllocation({
      skills: {},
      expertises: [
        { skill: 'athletics', topic: 'Swimming', points: 10 },
        { skill: 'athletics', topic: 'swimming ', points: 10 },
      ],
      spiritCore: 0,
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ skill: 'athletics', points: 20, cap: 15 });
  });
});

describe('validateSkillAllocation — artisan caps', () => {
  it('blacksmith: 10 pts valid, 11 invalid at any Spirit Core', () => {
    expect(validateSkillAllocation({ skills: { blacksmith: 10 }, spiritCore: 0, expertises: [] }).valid).toBe(true);

    const atSkybound = validateSkillAllocation({ skills: { blacksmith: 11 }, spiritCore: 12000, expertises: [] });
    expect(atSkybound.valid).toBe(false);
    expect(atSkybound.errors[0]).toMatchObject({
      skill: 'blacksmith',
      kind: 'skill-points',
      points: 11,
      cap: 10,
    });
    expect(atSkybound.errors[0].message).toContain('blacksmith');
  });

  it('artisan expertise: 10 pts valid, 11 invalid (per expertise)', () => {
    expect(
      validateSkillAllocation({
        skills: { blacksmith: 10 },
        expertises: [{ skill: 'blacksmith', topic: 'tools', points: 10 }],
        spiritCore: 0,
      }).valid,
    ).toBe(true);

    const result = validateSkillAllocation({
      skills: { blacksmith: 10 },
      expertises: [{ skill: 'blacksmith', topic: 'tools', points: 11 }],
      spiritCore: 0,
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({
      skill: 'blacksmith',
      topic: 'tools',
      kind: 'expertise-points',
      points: 11,
      cap: 10,
    });
  });

  it('multiple artisan expertises may each hold 10 pts (rulebook: Artisan Skills Cap)', () => {
    const result = validateSkillAllocation({
      skills: { blacksmith: 10 },
      expertises: [
        { skill: 'blacksmith', topic: 'tools', points: 10 },
        { skill: 'blacksmith', topic: 'melee_weapons', points: 10 },
      ],
      spiritCore: 0,
    });
    expect(result.valid).toBe(true);
  });
});

describe('validateSkillAllocation — gathering skills', () => {
  it('mining: 15 pts valid, 16 invalid', () => {
    expect(validateSkillAllocation({ skills: { mining: 15 }, spiritCore: 0, expertises: [] }).valid).toBe(true);

    const result = validateSkillAllocation({ skills: { mining: 16 }, spiritCore: 0, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ skill: 'mining', points: 16, cap: 15 });
  });

  it('gathering skill rejects ANY expertise (zero expertise allowed)', () => {
    const result = validateSkillAllocation({
      skills: { mining: 5 },
      expertises: [{ skill: 'mining', topic: 'ores', points: 3 }],
      spiritCore: 0,
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      skill: 'mining',
      topic: 'ores',
      kind: 'expertise-points',
      points: 3,
      cap: 0,
    });
    expect(result.errors[0].message).toMatch(/no possible expertises/);
  });

  it('gathering expertise stays rejected at Skybound (main uncapping does not lift gathering)', () => {
    const result = validateSkillAllocation({
      skills: { woodcutting: 5 },
      expertises: [{ skill: 'woodcutting', topic: 'hardwood', points: 10 }],
      spiritCore: 12000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0].message).toMatch(/no possible expertises/);
  });
});

describe('validateSkillAllocation — external bonuses bypass investment caps', () => {
  it('a bonus on a capped skill is tracked separately and keeps the allocation valid', () => {
    const result = validateSkillAllocation({
      skills: { athletics: 15 },
      spiritCore: 0,
      expertises: [],
      externalBonuses: { athletics: 5 },
    });
    expect(result.valid).toBe(true);
    expect(result.externalBonuses).toEqual({ athletics: 5 });
  });

  it('a bonus does not raise the investment cap (16 invested still fails)', () => {
    const result = validateSkillAllocation({
      skills: { athletics: 16 },
      spiritCore: 0,
      expertises: [],
      externalBonuses: { athletics: 5 },
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ skill: 'athletics', points: 16, cap: 15 });
  });

  it('no bonuses given: externalBonuses tracks as an empty record', () => {
    const result = validateSkillAllocation({ skills: {}, spiritCore: 0, expertises: [] });
    expect(result.externalBonuses).toEqual({});
  });
});

describe('validateSkillAllocation — result shape and unknown skills', () => {
  it('caps map reports the cap applied to each skill in the allocation', () => {
    const result = validateSkillAllocation({
      skills: { athletics: 1, blacksmith: 1, mining: 1 },
      expertises: [{ skill: 'blacksmith', topic: 'tools', points: 1 }],
      spiritCore: 6000,
    });
    expect(result.valid).toBe(true);
    expect(result.caps).toEqual({
      athletics: { skillPoints: 20, expertisePoints: 20 },
      blacksmith: { skillPoints: 10, expertisePoints: 10 },
      mining: { skillPoints: 15, expertisePoints: 0 },
    });
  });

  it('unknown skill id in the skills record is an actionable error', () => {
    const result = validateSkillAllocation({ skills: { swimming: 5 }, spiritCore: 0, expertises: [] });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ skill: 'swimming', kind: 'unknown-skill', points: 5 });
    expect(result.errors[0].message).toMatch(/not a known Lyrian skill/);
  });

  it('unknown skill id on an expertise is an actionable error', () => {
    const result = validateSkillAllocation({
      skills: {},
      expertises: [{ skill: 'swimming', topic: 'laps', points: 5 }],
      spiritCore: 0,
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatchObject({ skill: 'swimming', topic: 'laps', kind: 'unknown-skill' });
  });

  it('empty allocation is valid with empty collections', () => {
    expect(validateSkillAllocation({ skills: {}, spiritCore: 0, expertises: [] })).toEqual({
      valid: true,
      errors: [],
      caps: {},
      externalBonuses: {},
    });
  });
});
