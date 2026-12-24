/**
 * P5.5 — Social Stealth vs. Perception & Party Stealth (Lyrian v0.13.3).
 *
 * Canon: rulebook-0.13.3.md —
 * - "How To Use Skills": "d20 + (Affiliated Sub Stat) + (Main Skill) +
 *   (Expertise)" — "Only 1 (the highest) expertise applies per roll." —
 *   "If the roll meets or exceeds the challenge rating then the challenge is
 *   cleared." Stealth is Cunning-affiliated, Perception Awareness-affiliated
 *   (Main Skills List).
 * - "Traveling Stealthily": "everyone rolls a stealth check. Then, you take
 *   the average of the highest and lowest check and use that as your group's
 *   stealth." — "For NPC's, it's recommended to just use 10 + Perception
 *   bonus or only roll the highest perception bonus." — "If no perception
 *   check beats the other party's stealth, they are surprised."
 * - General rules: "Unless stated otherwise, always round down."
 * - Astra corruption stage 3: "Character automatically fails all perception
 *   checks"; starvation: -1 per level to the sub stat, floored at 0 (both
 *   inherited from the P5.1 resolver).
 * - Legacy 5e transition: characters without `subStats` keep the old
 *   DEX/WIS modifier + stealthBonus/perceptionBonus formula — kept at P12.4 (subStats-less rows still resolve through it).
 */
import {
  batchRollStealthVsPerception,
  getEnvironmentModifier,
  getModifier,
  getNpcPassivePerception,
  isDeafened,
  resolvePartyStealthCheck,
  resolveSocialSkillCheck,
  rollStealthVsPerception,
} from '../../../src/engine/social/stealth-perception';
import type { Character } from '../../../src/schema/character';
import { FIXED_TIMESTAMP } from '../../fixtures.js';

/** Lyrian sub stats used across the checks (Cunning 4, Awareness 3). */
const LYRIAN_SUBS = { fitness: 3, cunning: 4, reason: 2, awareness: 3, presence: 1 };
/** Zeroed sub stats — a character whose Stealth/Perception is the bare roll. */
const ZERO_SUBS = { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 };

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

/** Sequential d20 roller — one value per check draw, clamped at the last. */
function seq(...values: number[]): () => number {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

function lyrianSpeaker(overrides: Partial<Character> = {}): Character {
  return char('sneak', {
    subStats: LYRIAN_SUBS,
    skills: { stealth: 5 },
    ...overrides,
  });
}

function lyrianListener(overrides: Partial<Character> = {}): Character {
  return char('watcher', {
    subStats: LYRIAN_SUBS,
    skills: { perception: 4 },
    ...overrides,
  });
}

describe('rollStealthVsPerception — Lyrian opposed rolls (P5.5)', () => {
  it('resolves Stealth (Cunning + Stealth + highest expertise) vs Perception (Awareness + Perception + expertise)', () => {
    const speaker = lyrianSpeaker({
      expertises: [{ skill: 'stealth', topic: 'Forests', points: 2 }], // +4
    });
    const listener = lyrianListener();

    const result = rollStealthVsPerception(speaker, listener, 0, { rollD20: seq(10, 18) });

    expect(result.speakerRoll).toBe(10);
    expect(result.speakerModifier).toBe(4 + 5 + 4); // Cunning + Stealth + expertise
    expect(result.speakerTotal).toBe(23);
    expect(result.listenerRoll).toBe(18);
    expect(result.listenerModifier).toBe(3 + 4); // Awareness + Perception
    expect(result.listenerTotal).toBe(25);
    expect(result.success).toBe(true); // 25 >= 23
    expect(result.margin).toBe(2);
  });

  it('fails the listener when their total is below the speaker\'s stealth total', () => {
    const result = rollStealthVsPerception(
      lyrianSpeaker(),
      lyrianListener(),
      0,
      { rollD20: seq(12, 12) },
    );

    expect(result.speakerTotal).toBe(12 + 4 + 5); // 21
    expect(result.listenerTotal).toBe(12 + 3 + 4); // 19
    expect(result.success).toBe(false);
    expect(result.margin).toBe(19 - 21); // -2
  });

  it('applies only the highest matching expertise per roll', () => {
    const speaker = lyrianSpeaker({
      expertises: [
        { skill: 'stealth', topic: 'Forests', points: 1 }, // +2 (ignored)
        { skill: 'stealth', topic: 'Urban', points: 3 }, // +6 (applies)
        { skill: 'perception', topic: 'Hearing', points: 5 }, // other skill (ignored)
      ],
    });

    const result = rollStealthVsPerception(speaker, lyrianListener(), 0, { rollD20: seq(10, 25) });

    expect(result.speakerModifier).toBe(4 + 5 + 6);
    expect(result.speakerTotal).toBe(25);
    expect(result.listenerTotal).toBe(25 + 3 + 4); // 32 >= 25
    expect(result.success).toBe(true);
  });

  it('applies the environment modifier to the listener\'s Perception check', () => {
    expect(getEnvironmentModifier(['SILENCE'])).toBe(5);

    const speaker = char('sneak', { subStats: LYRIAN_SUBS, skills: { stealth: 0 } });
    const result = rollStealthVsPerception(
      speaker,
      lyrianListener(),
      getEnvironmentModifier(['SILENCE']),
      { rollD20: seq(10, 18) },
    );

    expect(result.listenerModifier).toBe(3 + 4 + 5);
    expect(result.listenerTotal).toBe(18 + 12); // 30
    expect(result.margin).toBe(30 - 14); // speaker: 10 + Cunning 4
  });

  it('auto-fails the listener\'s Perception check at Astra corruption stage 3+', () => {
    const speaker = char('sneak', { subStats: LYRIAN_SUBS, skills: { stealth: 0 } });
    const listener = lyrianListener({ skills: { perception: 10 }, astraCorruptionLevel: 3 });

    const result = rollStealthVsPerception(speaker, listener, 0, { rollD20: seq(5, 20) });

    expect(result.speakerTotal).toBe(5 + 4); // 9
    expect(result.listenerTotal).toBe(20 + 3 + 10); // 33 — above the speaker
    expect(result.success).toBe(false); // "automatically fails all perception checks"
    expect(result.margin).toBe(24);
  });

  it('applies starvation to the listener\'s Awareness sub stat', () => {
    const speaker = char('sneak', { subStats: LYRIAN_SUBS, skills: { stealth: 0 } });
    const listener = lyrianListener({ starvationLevel: 1 }); // Awareness 3 -> 2

    const result = rollStealthVsPerception(speaker, listener, 0, { rollD20: seq(10, 20) });

    expect(result.listenerModifier).toBe(2 + 4); // floored sub stat + Perception
    expect(result.listenerTotal).toBe(20 + 6); // 26 >= 14
    expect(result.success).toBe(true);
  });

  it('keeps the legacy 5e formula for callers without subStats (DEX/WIS + bonuses)', () => {
    const speaker = char('sneak', {
      stats: { str: 10, dex: 16, con: 10, int: 10, wis: 10, cha: 10 },
      stealthBonus: 2,
    });
    const listener = char('watcher', {
      stats: { str: 10, dex: 10, con: 10, int: 10, wis: 14, cha: 10 },
      perceptionBonus: 1,
    });

    const result = rollStealthVsPerception(speaker, listener, 0, { rollD20: seq(10, 20) });

    expect(result.speakerModifier).toBe(3 + 2); // DEX 16 -> +3, + proficiency
    expect(result.speakerTotal).toBe(15);
    expect(result.listenerModifier).toBe(2 + 1); // WIS 14 -> +2
    expect(result.listenerTotal).toBe(23);
    expect(result.success).toBe(true);
    expect(result.margin).toBe(8);
  });

  it('is deterministic under a seed', () => {
    const speaker = lyrianSpeaker();
    const listener = lyrianListener();

    const a = rollStealthVsPerception(speaker, listener, 0, { seed: 'fort-caen' });
    const b = rollStealthVsPerception(speaker, listener, 0, { seed: 'fort-caen' });

    expect(a).toEqual(b);
    expect(a.speakerRoll).toBeGreaterThanOrEqual(1);
    expect(a.speakerRoll).toBeLessThanOrEqual(20);
    expect(a.listenerRoll).toBeGreaterThanOrEqual(1);
    expect(a.listenerRoll).toBeLessThanOrEqual(20);
  });
});

describe('batchRollStealthVsPerception', () => {
  it('skips deafened listeners and keys results by listener id', () => {
    const speaker = lyrianSpeaker();
    const l1 = lyrianListener();
    const l2 = char('l2', {
      subStats: LYRIAN_SUBS,
      skills: { perception: 4 },
      conditions: [{ name: 'DEAFENED' }],
    });
    const l3 = lyrianListener({ id: 'l3' });

    const results = batchRollStealthVsPerception(
      speaker,
      [l1, l2, l3],
      0,
      { rollD20: seq(10, 10, 10, 10) },
    );

    expect(results.size).toBe(2);
    expect(results.has('watcher')).toBe(true); // l1
    expect(results.has(l2.id)).toBe(false); // deafened
    expect(results.has('l3')).toBe(true);
  });
});

describe('getNpcPassivePerception — "10 + Perception bonus"', () => {
  it('is 10 + Awareness + Perception points + highest matching expertise', () => {
    const guard = char('guard', {
      characterType: 'npc',
      subStats: LYRIAN_SUBS,
      skills: { perception: 5 },
      expertises: [
        { skill: 'perception', topic: 'Hearing', points: 1 }, // +2 (ignored)
        { skill: 'perception', topic: 'Urban', points: 3 }, // +6 (applies)
      ],
    });

    expect(getNpcPassivePerception(guard)).toBe(10 + 3 + 5 + 6); // 24
  });

  it('applies starvation to the Awareness sub stat, floored at 0', () => {
    const guard = char('guard', {
      characterType: 'npc',
      subStats: { ...LYRIAN_SUBS, awareness: 3 },
      skills: { perception: 3 },
      starvationLevel: 5, // 3 - 5 -> floored at 0
    });

    expect(getNpcPassivePerception(guard)).toBe(10 + 0 + 3);
  });

  it('falls back to 10 + WIS mod + perceptionBonus for legacy characters', () => {
    const guard = char('guard', {
      characterType: 'npc',
      stats: { str: 10, dex: 10, con: 10, int: 10, wis: 14, cha: 10 },
      perceptionBonus: 3,
    });

    expect(getNpcPassivePerception(guard)).toBe(10 + 2 + 3); // 15
  });
});

describe('resolvePartyStealthCheck — "Traveling Stealthily"', () => {
  it('averages the highest and lowest member check, rounded down', () => {
    const party = [
      char('a', { subStats: ZERO_SUBS }),
      char('b', { subStats: ZERO_SUBS }),
      char('c', { subStats: ZERO_SUBS }),
    ];

    const result = resolvePartyStealthCheck(party, [], { rollD20: seq(21, 17, 14) });

    expect(result.members.map((member) => member.check.total)).toEqual([21, 17, 14]);
    // floor((21 + 14) / 2) = 17 — "Unless stated otherwise, always round down."
    expect(result.partyStealth).toBe(17);
  });

  it('member Stealth checks use Cunning + Stealth + expertise', () => {
    const sneak = lyrianSpeaker({
      expertises: [{ skill: 'stealth', topic: 'Forests', points: 2 }], // +4
    });

    const result = resolvePartyStealthCheck([sneak], [], { rollD20: seq(10) });

    expect(result.members[0].check.total).toBe(10 + 4 + 5 + 4); // 23
    expect(result.members[0].check.appliedExpertise?.bonus).toBe(4);
    // Single member: highest = lowest = their own check.
    expect(result.partyStealth).toBe(23);
  });

  it('NPC observers spot with passive perception (10 + Perception bonus)', () => {
    const party = [char('a', { subStats: ZERO_SUBS })];
    const guard = char('guard', {
      characterType: 'npc',
      subStats: LYRIAN_SUBS,
      skills: { perception: 5 },
      expertises: [{ skill: 'perception', topic: 'Hearing', points: 1 }], // +2
    });

    // Member rolls 17 -> partyStealth 17; guard passive = 10+3+5+2 = 20 >= 17.
    const result = resolvePartyStealthCheck(party, [guard], { rollD20: seq(17) });

    expect(result.partyStealth).toBe(17);
    expect(result.observers[0].passive).toBe(true);
    expect(result.observers[0].perceptionTotal).toBe(20);
    expect(result.observers[0].spotted).toBe(true);
    expect(result.surprised).toBe(false);
  });

  it('PC observers roll Perception against the party stealth as the DC', () => {
    const party = [char('a', { subStats: ZERO_SUBS })];
    const scout = char('scout', { subStats: LYRIAN_SUBS, skills: { perception: 0 } });

    // Member 17 -> partyStealth 17; scout rolls 10 + Awareness 3 = 13 < 17.
    const result = resolvePartyStealthCheck(party, [scout], { rollD20: seq(17, 10) });

    expect(result.observers[0].passive).toBe(false);
    expect(result.observers[0].perceptionTotal).toBe(13);
    expect(result.observers[0].spotted).toBe(false);
    // "If no perception check beats the other party's stealth, they are surprised."
    expect(result.surprised).toBe(true);
  });

  it('counts a tie as spotted (meets-or-exceeds convention)', () => {
    const party = [char('a', { subStats: ZERO_SUBS })];
    const scout = char('scout', { subStats: LYRIAN_SUBS, skills: { perception: 0 } });

    // Member 17 -> partyStealth 17; scout rolls 14 + Awareness 3 = 17 -> spotted.
    const result = resolvePartyStealthCheck(party, [scout], { rollD20: seq(17, 14) });

    expect(result.observers[0].perceptionTotal).toBe(17);
    expect(result.observers[0].spotted).toBe(true);
    expect(result.surprised).toBe(false);
  });

  it('auto-fails an Astra-corrupted PC observer (stage 3+ perception)', () => {
    const party = [char('a', { subStats: ZERO_SUBS })];
    const scout = char('scout', {
      subStats: LYRIAN_SUBS,
      skills: { perception: 10 },
      astraCorruptionLevel: 3,
    });

    const result = resolvePartyStealthCheck(party, [scout], { rollD20: seq(17, 20) });

    expect(result.observers[0].perceptionTotal).toBe(20 + 3 + 10); // 33, above 17
    expect(result.observers[0].spotted).toBe(false); // auto-failed
    expect(result.surprised).toBe(true);
  });
});

describe('resolveSocialSkillCheck — Lyrian vs legacy 5e paths', () => {
  it('resolves Lyrian characters through the P5.1 resolver', () => {
    const sneak = lyrianSpeaker({
      expertises: [{ skill: 'stealth', topic: 'Forests', points: 2 }], // +4
    });

    const result = resolveSocialSkillCheck(sneak, 'stealth', { dc: 20, rollD20: seq(15) });

    expect(result.roll).toBe(15);
    expect(result.subStatBonus).toBe(4);
    expect(result.skillPoints).toBe(5);
    expect(result.appliedExpertise?.bonus).toBe(4);
    expect(result.total).toBe(15 + 4 + 5 + 4); // 28
    expect(result.success).toBe(true); // 28 >= 20
    expect(result.margin).toBe(8);
  });

  it('folds DEX/WIS mod + proficiency bonus into flat modifiers for legacy characters', () => {
    const sneak = char('sneak', {
      stats: { str: 10, dex: 16, con: 10, int: 10, wis: 10, cha: 10 },
      stealthBonus: 2,
    });

    const result = resolveSocialSkillCheck(sneak, 'stealth', { dc: 20, rollD20: seq(15) });

    expect(result.subStatBonus).toBe(0);
    expect(result.skillPoints).toBe(0);
    expect(result.modifiers).toBe(3 + 2); // DEX 16 -> +3, + stealthBonus
    expect(result.total).toBe(15 + 5); // 20
    expect(result.success).toBe(true); // meets the DC
  });

  it('stacks caller situational modifiers on both paths', () => {
    const watcher = char('watcher', {
      stats: { str: 10, dex: 10, con: 10, int: 10, wis: 14, cha: 10 },
      perceptionBonus: 1,
    });

    const result = resolveSocialSkillCheck(watcher, 'perception', {
      dc: 15,
      situationalModifiers: -5,
      rollD20: seq(10),
    });

    expect(result.modifiers).toBe(2 + 1 - 5);
    expect(result.total).toBe(10 - 2); // 8
    expect(result.success).toBe(false);
    expect(result.margin).toBe(-7);
  });
});

describe('unchanged helpers (regression)', () => {
  it('getModifier keeps the 5e formula', () => {
    expect(getModifier(16)).toBe(3);
    expect(getModifier(10)).toBe(0);
    expect(getModifier(9)).toBe(-1);
  });

  it('getEnvironmentModifier gives +5 for SILENCE only', () => {
    expect(getEnvironmentModifier(['SILENCE'])).toBe(5);
    expect(getEnvironmentModifier(['FOG', 'DARKNESS'])).toBe(0);
    expect(getEnvironmentModifier([])).toBe(0);
  });

  it('isDeafened checks the DEAFENED condition', () => {
    expect(isDeafened(char('d', { conditions: [{ name: 'DEAFENED' }] }))).toBe(true);
    expect(isDeafened(char('d', { conditions: [{ name: 'POISONED' }] }))).toBe(false);
    expect(isDeafened(char('d'))).toBe(false);
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — the opposed social roll forwards the
// injected [0,1) roller to the P5.1 resolver. rollD20 > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('the opposed roll replays deterministically from the same raw roller seed', () => {
    const run = () => rollStealthVsPerception(lyrianSpeaker(), lyrianListener(), 0, { random: seedrandom('social-rng') });
    const a = run();
    const b = run();
    expect(a.speakerRoll).toBe(b.speakerRoll);
    expect(a.listenerRoll).toBe(b.listenerRoll);
  });

  it('social checks ride the injected roller, never Math.random, and outrank seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 20) + 1 = 11 for both opposed checks.
    const fixed = rollStealthVsPerception(lyrianSpeaker(), lyrianListener(), 0, { random: () => 0.5 });
    expect(fixed.speakerRoll).toBe(11);
    expect(fixed.listenerRoll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rollD20 outranks the injected roller', () => {
    const forced = rollStealthVsPerception(lyrianSpeaker(), lyrianListener(), 0, { rollD20: seq(14, 9), random: () => 0.5 });
    expect(forced.speakerRoll).toBe(14);
    expect(forced.listenerRoll).toBe(9);
  });
});
