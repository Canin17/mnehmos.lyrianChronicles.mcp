/**
 * P5.5 — Hearing / Eavesdropping on Lyrian skills.
 *
 * Canon: rulebook-0.13.3.md —
 * - "Perception: This skill describes your ability to perceive what is around
 *   you, even when not paying full attention. Examples of expertise: Urban,
 *   Forest, Snow, Hearing." — hearing is a Perception expertise topic.
 * - Skill check: "d20 + (Affiliated Sub Stat) + (Main Skill) + (Expertise)"
 *   (Perception is Awareness-affiliated); "If the roll meets or exceeds the
 *   challenge rating then the challenge is cleared."
 * - Rank list: "10 = Initiate Task ... 15 = Professional Task ... 20 = Expert
 *   Task ... 25 = Specialist Task ... 30 = Master Task".
 * - Astra corruption stage 3: "Character automatically fails all perception
 *   checks."
 * - Legacy 5e transition: characters without `subStats` keep the WIS mod +
 *   perceptionBonus formula — kept at P12.4 (subStats-less rows still resolve through it).
 *
 * Engine convention (P5.5, not canon text): getHearingDC maps the existing
 * hearing-quality bands (clearly/distinctly/faintly/barely) onto the canon
 * rank presets; the GM may override via `dc`.
 */
import {
  calculateHearingRadius,
  canHearAtDistance,
  getAdjacentRoomPenalty,
  getHearingDC,
  getHearingQuality,
  resolveEavesdroppingCheck,
} from '../../../src/engine/social/hearing';
import type { Character } from '../../../src/schema/character';
import { FIXED_TIMESTAMP } from '../../fixtures.js';

/** Lyrian sub stats used across the checks (Awareness 3). */
const LYRIAN_SUBS = { fitness: 3, cunning: 4, reason: 2, awareness: 3, presence: 1 };

function char(id: string, overrides: Partial<Character> = {}): Character {
  return {
    id,
    name: id,
    hp: 10,
    maxHp: 10,
    characterType: 'pc',
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  } as Character;
}

/** Fixed d20 roller for reproducible checks. */
function seq(...values: number[]): () => number {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

describe('hearing radius (regression — unchanged by P5.5)', () => {
  it('keeps the base ranges and SILENCE halving', () => {
    expect(calculateHearingRadius({ volume: 'TALK', biomeContext: 'forest', atmospherics: [] })).toBe(60);
    expect(calculateHearingRadius({ volume: 'TALK', biomeContext: 'urban', atmospherics: [] })).toBe(15);
    expect(calculateHearingRadius({ volume: 'WHISPER', biomeContext: 'urban', atmospherics: [] })).toBe(5);
    expect(calculateHearingRadius({ volume: 'TALK', biomeContext: 'forest', atmospherics: ['SILENCE'] })).toBe(30);
  });

  it('canHearAtDistance is inclusive', () => {
    expect(canHearAtDistance(15, 15)).toBe(true);
    expect(canHearAtDistance(16, 15)).toBe(false);
  });

  it('getAdjacentRoomPenalty keeps the wall penalties', () => {
    expect(getAdjacentRoomPenalty('WHISPER')).toBe(999);
    expect(getAdjacentRoomPenalty('TALK')).toBe(30);
    expect(getAdjacentRoomPenalty('SHOUT')).toBe(10);
  });

  it('getHearingQuality keeps the flavor bands', () => {
    expect(getHearingQuality(10, 60)).toBe('clearly');
    expect(getHearingQuality(30, 60)).toBe('distinctly');
    expect(getHearingQuality(45, 60)).toBe('faintly');
    expect(getHearingQuality(50, 60)).toBe('barely');
  });
});

describe('getHearingDC — quality bands mapped onto the canon rank list', () => {
  it('maps ratio bands to 10/15/20/25', () => {
    expect(getHearingDC(10, 60)).toBe(10); // 0.17 -> clearly (Initiate)
    expect(getHearingDC(15, 60)).toBe(10); // 0.25 boundary
    expect(getHearingDC(30, 60)).toBe(15); // 0.5 -> distinctly (Professional)
    expect(getHearingDC(45, 60)).toBe(20); // 0.75 boundary -> faintly (Expert)
    expect(getHearingDC(50, 60)).toBe(25); // barely (Specialist)
  });
});

describe('resolveEavesdroppingCheck — Lyrian Awareness + Perception', () => {
  it('resolves a Lyrian eavesdropping check (Awareness + Perception + Hearing expertise)', () => {
    const listener = char('listener', {
      subStats: LYRIAN_SUBS,
      skills: { perception: 4 },
      expertises: [{ skill: 'perception', topic: 'Hearing', points: 2 }], // +4
    });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: [],
      distance: 10,
      rollD20: seq(12),
    });

    // Forest TALK radius 60; 10/60 <= 0.25 -> DC 10, quality "clearly".
    expect(result.hearingRadius).toBe(60);
    expect(result.dc).toBe(10);
    expect(result.quality).toBe('clearly');
    expect(result.check.subStatBonus).toBe(3);
    expect(result.check.appliedExpertise?.topic).toBe('Hearing');
    expect(result.check.total).toBe(12 + 3 + 4 + 4); // 23
    expect(result.heard).toBe(true);
  });

  it('keeps the legacy 5e fallback (WIS mod + perceptionBonus)', () => {
    const listener = char('listener', {
      stats: { str: 10, dex: 10, con: 10, int: 10, wis: 14, cha: 10 },
      perceptionBonus: 3,
    });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'WHISPER',
      biomeContext: 'urban',
      atmospherics: [],
      distance: 4,
      rollD20: seq(8),
    });

    // Urban WHISPER radius 5; 4/5 = 0.8 -> DC 25, quality "barely".
    expect(result.hearingRadius).toBe(5);
    expect(result.dc).toBe(25);
    expect(result.quality).toBe('barely');
    expect(result.check.modifiers).toBe(2 + 3); // WIS 14 -> +2, + perceptionBonus
    expect(result.check.total).toBe(8 + 5); // 13
    expect(result.heard).toBe(false); // 13 < 25
  });

  it('halves the radius under SILENCE and adds the +5 environment bonus', () => {
    const listener = char('listener', { subStats: LYRIAN_SUBS, skills: { perception: 0 } });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: ['SILENCE'],
      distance: 10,
      rollD20: seq(20),
    });

    // Forest TALK 60 halved -> 30; 10/30 <= 0.5 -> DC 15, quality "distinctly".
    expect(result.hearingRadius).toBe(30);
    expect(result.dc).toBe(15);
    expect(result.quality).toBe('distinctly');
    expect(result.check.modifiers).toBe(5); // getEnvironmentModifier(['SILENCE'])
    expect(result.check.total).toBe(20 + 3 + 5); // 28 >= 15
    expect(result.heard).toBe(true);
  });

  it('honors a GM dc override', () => {
    const listener = char('listener', { subStats: LYRIAN_SUBS, skills: { perception: 4 } });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: [],
      distance: 10,
      dc: 30,
      rollD20: seq(12),
    });

    expect(result.dc).toBe(30);
    expect(result.check.total).toBe(12 + 3 + 4); // 23
    expect(result.heard).toBe(false); // 23 < 30
  });

  it('auto-fails at Astra corruption stage 3+ (perception)', () => {
    const listener = char('listener', {
      subStats: LYRIAN_SUBS,
      skills: { perception: 10 },
      astraCorruptionLevel: 3,
    });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: [],
      distance: 10,
      rollD20: seq(20),
    });

    expect(result.check.total).toBe(20 + 3 + 10); // 33 — above the DC
    expect(result.heard).toBe(false); // "automatically fails all perception checks"
  });

  it('stacks caller situational modifiers with the environment bonus', () => {
    const listener = char('listener', { subStats: LYRIAN_SUBS, skills: { perception: 0 } });

    const result = resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: ['SILENCE'],
      distance: 10,
      situationalModifiers: -3,
      rollD20: seq(20),
    });

    expect(result.check.modifiers).toBe(5 - 3);
    expect(result.check.total).toBe(20 + 3 + 2); // 25 >= 15
    expect(result.heard).toBe(true);
  });

  it('is deterministic under a seed', () => {
    const config = {
      listener: char('listener', { subStats: LYRIAN_SUBS, skills: { perception: 4 } }),
      volume: 'TALK' as const,
      biomeContext: 'forest' as const,
      atmospherics: [],
      distance: 10,
    };

    const a = resolveEavesdroppingCheck({ ...config, seed: 'eavesdrop' });
    const b = resolveEavesdroppingCheck({ ...config, seed: 'eavesdrop' });

    expect(a.check).toEqual(b.check);
    expect(a.check.roll).toBeGreaterThanOrEqual(1);
    expect(a.check.roll).toBeLessThanOrEqual(20);
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — the eavesdropping check forwards the
// injected [0,1) roller to the social resolver.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  const listener = char('listener', { subStats: LYRIAN_SUBS, skills: { perception: 4 } });
  const eavesdrop = (random: () => number) =>
    resolveEavesdroppingCheck({
      listener,
      volume: 'TALK',
      biomeContext: 'forest',
      atmospherics: [],
      distance: 10,
      random,
    });

  it('the eavesdropping check replays deterministically from the same raw roller seed', () => {
    expect(eavesdrop(seedrandom('hear-rng')).check.roll).toBe(eavesdrop(seedrandom('hear-rng')).check.roll);
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 20) + 1 = 11.
    expect(eavesdrop(() => 0.5).check.roll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
