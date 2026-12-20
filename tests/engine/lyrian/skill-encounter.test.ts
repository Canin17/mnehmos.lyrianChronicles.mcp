/**
 * Lyrian Chronicles v0.13.3 — Skill Encounters engine tests (P5.3).
 *
 * Canon: rulebook-0.13.3.md § "Skill Encounters":
 * - Initiative: "Like in combat encounters, turn order is determined by
 *   initiative ... every participant rolls a 1d4 and adds their initiative
 *   bonus to it" (Combat § Initiative) — "The character or event with the
 *   highest initiative gets to act first." Tie-break: "If a grunt, heroic
 *   enemy and a player character have the same initiative, the player
 *   character gets to act first. If multiple player characters or enemy
 *   bosses have the same initiative, they may decide amongst themselves
 *   who acts first."
 * - Surprise: "All characters who are not surprised gain a +1 to their
 *   initiative. In addition, the character that triggers the event gets
 *   placed at the top of the initiative order."
 * - First Shot: "there is no surprise round if a person makes a move, but
 *   that character does automatically get placed at the top of the
 *   initiative order."
 * - Encounter Start: "Each character can only use one Encounter Start
 *   ability ... If multiple characters have Encounter Start abilities that
 *   conflict with each other, the character with the highest initiative
 *   goes first."
 * - Events: "Events have HP just like characters ... If the Skill Check
 *   meets or exceeds the Event's DC (determined by the GM) then the event
 *   takes a single point of damage ... When the Event's HP reaches 0, then
 *   the event is considered 'cleared'. On the other hand if the Event's
 *   Hazard counter reaches 0 then the event's failed state is triggered."
 *   "The Event's Hazard Counter lowers anytime the hazard condition is met,
 *   usually at the end of the Event's turn."
 * - Skill Check: "roll 1d20+Skill Bonus (or Expertise Bonus) against a DC
 *   determined by the GM. If the check is successful, then the Event takes
 *   1 damage. Using this Exhausts the base skill (example: Magic) against
 *   the Event, causing you to be unable to perform Skill Check again using
 *   the same skill."
 * - Skill Engage: "You choose a single ability you have ... The GM decides
 *   if the ability is valid and if it is, if you need to make a skill roll.
 *   You must pay any mana cost as normal. If the check is successful, then
 *   the Event takes 1 damage." Hybrid combat (§ "Skill Encounters In
 *   Combat"): the "Skill Engage" basic ability costs "2 AP" — "You use a
 *   skill against a target event. The skill is exhausted against the event
 *   and can no longer be used against that target using Skill Check. If the
 *   check passes, deal 1 damage to the Event. Abilities can be used as
 *   normal though Skill Engage ... You pay the AP and Mana cost of that
 *   ability as normal."
 * - Once per encounter (keywords sheet): Secret Art / Esoteric Art "You can
 *   only use 1 ability with this keyword or with the Secret Art keyword per
 *   encounter."; Miracle "A character may only cast 1 Miracle per
 *   encounter."
 *
 * Replays: the Cave Collapse worked example (§ "Explaining an example
 * Event") and the Goblin Chase skill encounter from
 * docs/fort-caen/fort-caen-bootstrap.json (HP = 5 + 2*(players-2), Hazard
 * Counter 3 — 4 if the playing-dead goblin was noticed — 3 turns, skill
 * exhaustion enforced, success vs. hazard-0 failure).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  createSkillEncounter,
  executeSkillEncounterCheck,
  executeSkillEncounterEngage,
  advanceSkillEncounterTurn,
  LYRIAN_SKILL_ENGAGE_HYBRID_AP_COST,
  type LyrianSkillEncounterEventInput,
  type LyrianSkillEncounterInput,
  type LyrianSkillEncounterParticipantInput,
  type LyrianSkillEncounterState,
  type LyrianSkillEncounterTurnResult,
} from '../../../src/engine/lyrian/skill-encounter';
import type { LyrianUnitTier } from '../../../src/schema/character';
import type { LyrianSkillId } from '../../../src/schema/skills';

// tests/engine/lyrian/ -> repo root is THREE levels up (unlike tests/docs/).
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'fort-caen', 'fort-caen-bootstrap.json');

// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/engine/combat/encounter-conclusion.test.ts).
const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function participant(
  id: string,
  name: string,
  unitTier: LyrianUnitTier = 'pc',
  initiativeBonus = 0,
  encounterStartAbilities?: string[],
): LyrianSkillEncounterParticipantInput {
  const p: LyrianSkillEncounterParticipantInput = { id, name, unitTier, initiativeBonus };
  if (encounterStartAbilities) p.encounterStartAbilities = encounterStartAbilities;
  return p;
}

/** The Cave Collapse worked example, verbatim (rulebook § "Explaining an example Event"). */
function caveCollapseEvent(
  overrides: Partial<LyrianSkillEncounterEventInput> = {},
): LyrianSkillEncounterEventInput {
  return {
    id: 'cave-collapse',
    name: 'Cave Collapse',
    hp: 5,
    hazardCounter: 3,
    // The rulebook example leaves the DC to the GM ("a DC determined by the
    // GM"); 15 = the Professional Task rank preset used across the replays.
    dc: 15,
    description: 'The cave is collapsing and rocks begin to fall from the ceiling.',
    onTurn:
      'Reduce the Hazard Counter by 1 and randomly attack a player with a falling rock. ' +
      'Falling Rock. Full Pierce. Hit: 16. Deals 2d8 Damage.',
    onFail: 'All players receive a random injury.',
    onCritFail: 'Reduce the Hazard Counter by 1.',
    // Mechanical form of "On Player Crit Fail: Reduce the Hazard Counter by 1."
    onCritFailHazardReduction: 1,
    ...overrides,
  };
}

/** Goblin Chase HP formula from the bootstrap: "5 + 2 * (players - 2)". */
const goblinChaseHp = (players: number): number => 5 + 2 * (players - 2);

function goblinChaseEvent(players: number, noticedPlayingDead = false): LyrianSkillEncounterEventInput {
  return {
    id: 'goblin-chase',
    name: 'Hobgoblin Chase',
    hp: goblinChaseHp(players),
    hazardCounter: noticedPlayingDead ? 4 : 3,
    // dc_guidance: great_idea 10 / average_idea 15 / difficult_or_not_that_useful 20.
    dc: 15,
    description: 'The goblin is attempting to flee to alert its companions.',
    onTurn: 'Reduce the Hazard Counter by 1.',
    onFail: 'The goblin escapes, and the party loses the ability to surprise the enemy.',
    onCritFail: 'Reduce Hazard Counter by 1.',
    // Mechanical form of "On Player Crit Fail: Reduce Hazard Counter by 1."
    onCritFailHazardReduction: 1,
  };
}

function skillEncounterInput(
  overrides: Partial<LyrianSkillEncounterInput> = {},
): LyrianSkillEncounterInput {
  return {
    id: 'test-skill-encounter',
    name: 'Test Skill Encounter',
    participants: [participant('pc1', 'Ayra'), participant('pc2', 'Enrin')],
    events: [caveCollapseEvent()],
    ...overrides,
  };
}

/** Two PCs + the Cave Collapse event (the rulebook worked example). */
const twoPcEncounter = (overrides: Partial<LyrianSkillEncounterInput> = {}): LyrianSkillEncounterState =>
  createSkillEncounter(skillEncounterInput(overrides));

const getEvent = (state: LyrianSkillEncounterState, id = 'cave-collapse') =>
  state.events.find((e) => e.id === id)!;

// ---------------------------------------------------------------------------
// createSkillEncounter — initiative & setup
// ---------------------------------------------------------------------------

describe('createSkillEncounter — initiative', () => {
  it('ranks 1d4 + initiativeBonus high to low; events without a bonus stay out of the order', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'init-test',
        participants: [
          participant('slow', 'Slow', 'pc', 0),
          participant('fast', 'Fast', 'pc', 3),
          participant('mid', 'Mid', 'pc', 1),
        ],
        events: [caveCollapseEvent()],
        rollD4: () => 2,
      }),
    );
    // Every roll is 2: fast 5 > mid 3 > slow 2 (event has no bonus -> not ranked).
    expect(state.initiativeOrder).toEqual(['fast', 'mid', 'slow']);
    expect(state.participants.find((p) => p.id === 'fast')!.initiativeTotal).toBe(5);
  });

  it('events with an initiative bonus join the order ("The character or event with the highest initiative")', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'event-init-test',
        events: [caveCollapseEvent({ initiativeBonus: 5 })],
        rollD4: () => 2,
      }),
    );
    // Event rolls 2 + 5 = 7, above both PCs (2).
    expect(state.initiativeOrder).toEqual(['cave-collapse', 'pc1', 'pc2']);
  });

  it('tie-breaks PC > Heroic > Grunt; bosses tie with PCs in stable input order', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'tie-test',
        participants: [
          participant('grunt', 'Grunt', 'grunt', 0),
          participant('heroic', 'Heroic', 'heroic', 0),
          participant('pc', 'PC', 'pc', 0),
          participant('boss', 'Boss', 'boss', 0),
        ],
        rollD4: () => 2,
      }),
    );
    // All totals equal: pc/boss (they "decide amongst themselves" — stable
    // input order keeps pc first), then heroic, then grunt.
    expect(state.initiativeOrder).toEqual(['pc', 'boss', 'heroic', 'grunt']);
  });

  it('surprise round: non-surprised characters gain +1 initiative and the trigger goes to the top', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'surprise-test',
        participants: [
          participant('p1', 'P1', 'pc', 0),
          participant('p2', 'P2', 'pc', 0),
          participant('p3', 'P3', 'pc', 0),
        ],
        surpriseRound: { surprisedActorIds: ['p2'], triggeredByActorId: 'p3' },
        rollD4: () => 2,
      }),
    );
    // p1 is not surprised (+1 -> 3); p2 is surprised (2); p3 triggers the
    // event and is placed at the top regardless of totals.
    expect(state.initiativeOrder).toEqual(['p3', 'p1', 'p2']);
    const p1 = state.participants.find((p) => p.id === 'p1')!;
    expect(p1.surprised).toBe(false);
    expect(p1.surpriseBonus).toBe(1);
    expect(p1.initiativeTotal).toBe(3);
    const p2 = state.participants.find((p) => p.id === 'p2')!;
    expect(p2.surprised).toBe(true);
    expect(p2.surpriseBonus).toBe(0);
  });

  it('First Shot places the mover at the top; a surprise round on top is rejected', () => {
    const input = skillEncounterInput({
      id: 'first-shot-test',
      participants: [
        participant('p1', 'P1', 'pc', 0),
        participant('p2', 'P2', 'pc', 0),
        participant('p3', 'P3', 'pc', 0),
      ],
    });
    const state = createSkillEncounter({ ...input, firstShotActorId: 'p2', rollD4: () => 2 });
    // Standoff: no surprise bonuses, p2 "makes a move" -> top, rest stable.
    expect(state.initiativeOrder).toEqual(['p2', 'p1', 'p3']);
    expect(state.participants.every((p) => p.surpriseBonus === 0)).toBe(true);
    // "there is no surprise round if a person makes a move"
    expect(() =>
      createSkillEncounter({
        ...input,
        firstShotActorId: 'p2',
        surpriseRound: { surprisedActorIds: [] },
        rollD4: () => 2,
      }),
    ).toThrow(/mutually exclusive/);
  });

  it('Encounter Start abilities resolve in initiative order; more than one per character is rejected', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'esa-test',
        participants: [
          participant('p1', 'P1', 'pc', 0, ['Stratagem: Lightning']),
          participant('p2', 'P2', 'pc', 5, ['Ambush Trapper']),
        ],
        rollD4: () => 2,
      }),
    );
    // p2 (2+5=7) acts before p1 (2): "the character with the highest
    // initiative goes first" among Encounter Start users.
    expect(state.encounterStartOrder).toEqual(['p2', 'p1']);
    expect(() =>
      createSkillEncounter(
        skillEncounterInput({
          id: 'esa-dup-test',
          participants: [participant('p1', 'P1', 'pc', 0, ['Ambush Trapper', 'Clearcasting'])],
          rollD4: () => 2,
        }),
      ),
    ).toThrow(/only use one Encounter Start ability/);
  });

  it('seeded initiative rolls are deterministic and within 1-4', () => {
    const make = () =>
      createSkillEncounter(skillEncounterInput({ id: 'seeded-test', seed: 'cave' }));
    const a = make();
    const b = make();
    expect(a.initiativeOrder).toEqual(b.initiativeOrder);
    for (const p of a.participants) {
      expect(p.initiativeRoll).toBeGreaterThanOrEqual(1);
      expect(p.initiativeRoll).toBeLessThanOrEqual(4);
    }
  });

  it('validates ids, references, and Event HP/Hazard Counter bounds', () => {
    expect(() =>
      createSkillEncounter(
        skillEncounterInput({
          id: 'dup-test',
          participants: [participant('pc1', 'Ayra'), participant('pc1', 'Clone')],
        }),
      ),
    ).toThrow(/Duplicate participant id/);
    expect(() =>
      createSkillEncounter(
        skillEncounterInput({
          id: 'dup-event-test',
          events: [caveCollapseEvent(), caveCollapseEvent({ id: 'cave-collapse' })],
        }),
      ),
    ).toThrow(/Duplicate Event id/);
    expect(() =>
      createSkillEncounter(skillEncounterInput({ id: 'fs-ghost', firstShotActorId: 'ghost' })),
    ).toThrow(/Unknown First Shot actor/);
    expect(() =>
      createSkillEncounter(
        skillEncounterInput({ id: 'tr-ghost', surpriseRound: { triggeredByActorId: 'ghost' } }),
      ),
    ).toThrow(/Unknown/);
    expect(() =>
      createSkillEncounter(skillEncounterInput({ id: 'hp0', events: [caveCollapseEvent({ hp: 0 })] })),
    ).toThrow(/at least 1 HP/);
    expect(() =>
      createSkillEncounter(
        skillEncounterInput({ id: 'hz0', events: [caveCollapseEvent({ hazardCounter: 0 })] }),
      ),
    ).toThrow(/Hazard Counter of at least 1/);
  });

  it('initializes events with maxHp, active status and canon defaults', () => {
    const state = twoPcEncounter();
    const ev = getEvent(state);
    expect(ev).toMatchObject({
      id: 'cave-collapse',
      name: 'Cave Collapse',
      hp: 5,
      maxHp: 5,
      hazardCounter: 3,
      dc: 15,
      status: 'active',
    });
    expect(ev.onTurn).toContain('Reduce the Hazard Counter by 1');
    expect(ev.onFail).toBe('All players receive a random injury.');
    expect(ev.onCritFail).toBe('Reduce the Hazard Counter by 1.');
    // The fixture declares "Reduce the Hazard Counter by 1" mechanically.
    expect(ev.onCritFailHazardReduction).toBe(1);
    expect(state.isHybridCombat).toBe(false);
    expect(state.exhaustedSkillsByActorAndEvent).toEqual({});

    // Engine defaults on an event with no declared mechanics: the hazard
    // counter still lowers at the end of the turn ("usually at the end of
    // the Event's turn"), the crit-fail effect is optional (default 0).
    const bare = createSkillEncounter(
      skillEncounterInput({
        id: 'bare-event',
        events: [{ id: 'bare', name: 'Bare Event', hp: 3, hazardCounter: 2, dc: 10 }],
      }),
    );
    expect(getEvent(bare, 'bare').onTurnHazardReduction).toBe(1);
    expect(getEvent(bare, 'bare').onCritFailHazardReduction).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// executeSkillEncounterCheck
// ---------------------------------------------------------------------------

describe('executeSkillEncounterCheck', () => {
  it('deals exactly 1 damage on success and exhausts the base skill against the Event', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 5,
      subStats: { reason: 3 },
      rollD20: () => 15,
    });
    expect(res.check.total).toBe(15 + 3 + 5); // d20 + affiliated sub stat + skill
    expect(res.check.success).toBe(true);
    expect(res.damageDealt).toBe(1);
    expect(res.state.events[0].hp).toBe(4);
    expect(res.skillExhausted).toBe(true);
    expect(res.state.exhaustedSkillsByActorAndEvent.pc1!['cave-collapse']).toEqual(['magic']);
  });

  it('integrates the P5.1 resolver: only the highest expertise applies', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'athletics',
      skillPoints: 2,
      subStats: { fitness: 4 },
      expertises: [
        { skill: 'athletics', topic: 'Jumping', points: 3 },
        { skill: 'athletics', topic: 'Climbing', points: 5 },
      ],
      rollD20: () => 10,
    });
    expect(res.check.appliedExpertise).toEqual({ topic: 'Climbing', bonus: 10 });
    expect(res.check.ignoredExpertises).toEqual([{ topic: 'Jumping', bonus: 6 }]);
    expect(res.check.total).toBe(10 + 4 + 2 + 10);
    expect(res.check.dc).toBe(15); // the Event's DC
  });

  it('exhausts the skill even on failure ("Using this Exhausts the base skill")', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 0,
      rollD20: () => 5,
    });
    expect(res.check.success).toBe(false);
    expect(res.damageDealt).toBe(0);
    expect(res.state.events[0].hp).toBe(5);
    expect(res.state.exhaustedSkillsByActorAndEvent.pc1!['cave-collapse']).toEqual(['magic']);
  });

  it('blocks a second use of the exhausted skill but allows the other actor and other Events', () => {
    const state = twoPcEncounter();
    const after = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    expect(() =>
      executeSkillEncounterCheck(after, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).toThrow(/already exhausted/);
    // Exhaustion is per actor AND per event.
    expect(() =>
      executeSkillEncounterCheck(after, {
        actorId: 'pc2',
        eventId: 'cave-collapse',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).not.toThrow();
    const twoEvents = createSkillEncounter(
      skillEncounterInput({
        id: 'two-events',
        events: [caveCollapseEvent(), caveCollapseEvent({ id: 'rockfall', name: 'Rockfall' })],
      }),
    );
    const afterTwo = executeSkillEncounterCheck(twoEvents, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    expect(() =>
      executeSkillEncounterCheck(afterTwo, {
        actorId: 'pc1',
        eventId: 'rockfall',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).not.toThrow();
  });

  it('a player crit fail reduces the Hazard Counter (Cave Collapse / Goblin Chase rule)', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'athletics',
      skillPoints: 0,
      rollD20: () => 1,
    });
    expect(res.check.critFail).toBe(true);
    expect(res.hazardReducedBy).toBe(1);
    expect(res.state.events[0].hazardCounter).toBe(2);
    // The failed check deals no damage but still exhausts the skill.
    expect(res.damageDealt).toBe(0);
    expect(res.state.events[0].hp).toBe(5);
  });

  it('crit-failing the last hazard point fails the Event and reports the Fail text', () => {
    const state = twoPcEncounter();
    const oneHazard = {
      ...state,
      events: state.events.map((e) => ({ ...e, hazardCounter: 1 })),
    };
    const res = executeSkillEncounterCheck(oneHazard, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'athletics',
      skillPoints: 0,
      rollD20: () => 1,
    });
    expect(res.eventFailed).toBe(true);
    expect(res.onFailText).toBe('All players receive a random injury.');
    expect(res.state.events[0].status).toBe('failed');
  });

  it('clears the Event when HP reaches 0 and rejects further checks', () => {
    let cur = twoPcEncounter();
    const skills: LyrianSkillId[] = ['athletics', 'survival', 'perception', 'stealth', 'intimidation'];
    for (let i = 0; i < 5; i++) {
      const res = executeSkillEncounterCheck(cur, {
        actorId: i % 2 === 0 ? 'pc1' : 'pc2',
        eventId: 'cave-collapse',
        skill: skills[i],
        skillPoints: 0,
        rollD20: () => 20,
      });
      cur = res.state;
      if (i === 4) {
        expect(res.eventCleared).toBe(true);
        expect(res.damageDealt).toBe(1);
      }
    }
    expect(getEvent(cur).hp).toBe(0);
    expect(getEvent(cur).status).toBe('cleared');
    expect(() =>
      executeSkillEncounterCheck(cur, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).toThrow(/already cleared/);
  });

  it('rejects unknown actors/events and terminal events', () => {
    const state = twoPcEncounter();
    expect(() =>
      executeSkillEncounterCheck(state, {
        actorId: 'ghost',
        eventId: 'cave-collapse',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).toThrow(/Unknown participant/);
    expect(() =>
      executeSkillEncounterCheck(state, {
        actorId: 'pc1',
        eventId: 'ghost',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).toThrow(/Unknown Event/);
  });
});

// ---------------------------------------------------------------------------
// executeSkillEncounterEngage
// ---------------------------------------------------------------------------

describe('executeSkillEncounterEngage', () => {
  it('charges the ability normal AP/Mana costs and deals 1 damage on GM-validated success', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Fireball', manaCost: 3, apCost: 1 },
    });
    expect(res.costs).toEqual({ ap: 1, mana: 3 });
    expect(res.success).toBe(true); // "The GM decides if the ability is valid"
    expect(res.check).toBeNull();
    expect(res.damageDealt).toBe(1);
    expect(res.state.events[0].hp).toBe(4);
  });

  it('hybrid combat adds the 2 AP Skill Engage basic ability cost', () => {
    const state = twoPcEncounter({ isHybridCombat: true });
    const res = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Fireball', manaCost: 3, apCost: 1 },
    });
    expect(res.costs.ap).toBe(1 + LYRIAN_SKILL_ENGAGE_HYBRID_AP_COST);
    expect(res.costs.mana).toBe(3);
  });

  it('validates affordability when actor resources are provided', () => {
    const state = twoPcEncounter();
    expect(() =>
      executeSkillEncounterEngage(state, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        ability: { name: 'Fireball', manaCost: 3 },
        actorResources: { mana: 2 },
      }),
    ).toThrow(/mana/);
    expect(() =>
      executeSkillEncounterEngage(state, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        ability: { name: 'Fireball', apCost: 3 },
        actorResources: { mana: 0, ap: 2 },
      }),
    ).toThrow(/AP/);
    expect(() =>
      executeSkillEncounterEngage(state, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        ability: { name: 'Fireball', manaCost: 3 },
        actorResources: { mana: 3, ap: 2 },
      }),
    ).not.toThrow();
  });

  it('enforces the once-per-encounter ability rule per character', () => {
    const state = twoPcEncounter();
    const ability = { name: 'Secret Art: Summon Eidolon', oncePerEncounter: true };
    const afterPc1 = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability,
    }).state;
    expect(() =>
      executeSkillEncounterEngage(afterPc1, { actorId: 'pc1', eventId: 'cave-collapse', ability }),
    ).toThrow(/this encounter/);
    // "A character may only cast 1 Miracle per encounter" — per character:
    // another character may still use it.
    expect(() =>
      executeSkillEncounterEngage(afterPc1, { actorId: 'pc2', eventId: 'cave-collapse', ability }),
    ).not.toThrow();
    // Without the flag the same ability is reusable.
    expect(() =>
      executeSkillEncounterEngage(afterPc1, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        ability: { name: 'Ice Shard', manaCost: 1 },
      }),
    ).not.toThrow();
  });

  it('resolves a GM-required skill roll and only damages on success', () => {
    const state = twoPcEncounter();
    const fail = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Ice Shard' },
      skillRoll: { skill: 'magic', skillPoints: 0, rollD20: () => 5 },
    });
    expect(fail.check?.total).toBe(5);
    expect(fail.success).toBe(false);
    expect(fail.damageDealt).toBe(0);
    expect(fail.state.events[0].hp).toBe(5);
    const pass = executeSkillEncounterEngage(state, {
      actorId: 'pc2',
      eventId: 'cave-collapse',
      ability: { name: 'Ice Shard' },
      skillRoll: { skill: 'magic', skillPoints: 0, rollD20: () => 20 },
    });
    expect(pass.success).toBe(true);
    expect(pass.damageDealt).toBe(1);
    expect(pass.state.events[0].hp).toBe(4);
  });

  it('hybrid Skill Engage with a base skill rolls, exhausts it against the Event, and costs 2 AP', () => {
    const state = twoPcEncounter({ isHybridCombat: true });
    const res = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: {
        name: 'Skill Engage',
        baseSkill: { skill: 'magic', skillPoints: 4, subStats: { reason: 2 }, rollD20: () => 12 },
      },
    });
    expect(res.costs.ap).toBe(LYRIAN_SKILL_ENGAGE_HYBRID_AP_COST);
    expect(res.check?.total).toBe(12 + 2 + 4);
    expect(res.success).toBe(true);
    expect(res.damageDealt).toBe(1);
    expect(res.skillExhausted).toBe(true);
    expect(res.state.exhaustedSkillsByActorAndEvent.pc1!['cave-collapse']).toEqual(['magic']);
    // "can no longer be used against that target using Skill Check"
    expect(() =>
      executeSkillEncounterCheck(res.state, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        skill: 'magic',
        skillPoints: 0,
      }),
    ).toThrow(/already exhausted/);
  });

  it('a crit fail on the engage roll still triggers the Event On Player Crit Fail', () => {
    const state = twoPcEncounter();
    const res = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Ice Shard' },
      skillRoll: { skill: 'magic', skillPoints: 0, rollD20: () => 1 },
    });
    expect(res.check?.critFail).toBe(true);
    expect(res.state.events[0].hazardCounter).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// advanceSkillEncounterTurn
// ---------------------------------------------------------------------------

describe('advanceSkillEncounterTurn', () => {
  it('decrements the Hazard Counter and reports the On Turn text', () => {
    const state = twoPcEncounter();
    const res = advanceSkillEncounterTurn(state, { eventId: 'cave-collapse' });
    expect(res.hazardReducedBy).toBe(1);
    expect(res.state.events[0].hazardCounter).toBe(2);
    expect(res.onTurnText).toContain('Reduce the Hazard Counter by 1 and randomly attack a player');
    expect(res.state.events[0].status).toBe('active');
  });

  it('fails the Event when the Hazard Counter reaches 0', () => {
    let cur = twoPcEncounter();
    let last = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' });
    cur = last.state;
    last = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' });
    cur = last.state;
    last = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' });
    expect(last.eventFailed).toBe(true);
    expect(last.onFailText).toBe('All players receive a random injury.');
    expect(getEvent(last.state).hazardCounter).toBe(0);
    expect(getEvent(last.state).status).toBe('failed');
  });

  it('clears the Event when its HP is 0 and the hazard is still above 0', () => {
    const state = twoPcEncounter();
    const drained: LyrianSkillEncounterState = {
      ...state,
      events: state.events.map((e) => ({ ...e, hp: 0 })),
    };
    const res = advanceSkillEncounterTurn(drained, { eventId: 'cave-collapse' });
    expect(res.eventCleared).toBe(true);
    expect(res.state.events[0].status).toBe('cleared');
  });

  it('honours a custom on-turn hazard reduction', () => {
    const state = createSkillEncounter(
      skillEncounterInput({
        id: 'big-rockfall',
        events: [caveCollapseEvent({ hazardCounter: 5, onTurnHazardReduction: 2 })],
      }),
    );
    let cur = state;
    cur = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' }).state;
    expect(getEvent(cur).hazardCounter).toBe(3);
    cur = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' }).state;
    expect(getEvent(cur).hazardCounter).toBe(1);
    cur = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' }).state;
    expect(getEvent(cur).status).toBe('failed');
  });

  it('rejects unknown events and terminal events', () => {
    const state = twoPcEncounter();
    expect(() => advanceSkillEncounterTurn(state, { eventId: 'ghost' })).toThrow(/Unknown Event/);
    let cur = state;
    for (let i = 0; i < 3; i++) {
      cur = advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' }).state;
    }
    expect(() => advanceSkillEncounterTurn(cur, { eventId: 'cave-collapse' })).toThrow(
      /already failed/,
    );
  });
});

// ---------------------------------------------------------------------------
// Immutability (P5.2 pattern: pure state machine)
// ---------------------------------------------------------------------------

describe('immutability', () => {
  it('every action returns a new state without mutating the input', () => {
    const state = twoPcEncounter();
    const snapshot = JSON.parse(JSON.stringify(state));
    executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 0,
      rollD20: () => 20,
    });
    executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Fireball', manaCost: 3 },
    });
    advanceSkillEncounterTurn(state, { eventId: 'cave-collapse' });
    expect(JSON.parse(JSON.stringify(state))).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Cave Collapse replay (rulebook § "Explaining an example Event")
// ---------------------------------------------------------------------------

describe('Cave Collapse replay', () => {
  it('replays the worked example: clear by damage OR fail by hazard countdown', () => {
    // Success path: 5 successful skill checks (1 damage each) clear the 5 HP
    // Event before the hazard countdown ends.
    let cleared = twoPcEncounter();
    const skills: LyrianSkillId[] = ['athletics', 'survival', 'perception', 'stealth', 'intimidation'];
    for (let i = 0; i < 5; i++) {
      cleared = executeSkillEncounterCheck(cleared, {
        actorId: i % 2 === 0 ? 'pc1' : 'pc2',
        eventId: 'cave-collapse',
        skill: skills[i],
        skillPoints: 0,
        rollD20: () => 20,
      }).state;
    }
    expect(getEvent(cleared).status).toBe('cleared');
    expect(getEvent(cleared).hp).toBe(0);
    expect(getEvent(cleared).hazardCounter).toBe(3); // turns never ran

    // Failure path: no checks — 3 Event turns exhaust the hazard counter.
    let failed = twoPcEncounter();
    for (let i = 0; i < 3; i++) {
      failed = advanceSkillEncounterTurn(failed, { eventId: 'cave-collapse' }).state;
    }
    expect(getEvent(failed).status).toBe('failed');
    expect(getEvent(failed).hazardCounter).toBe(0);

    // Crit-fail path: each crit fail pulls the countdown one step closer.
    let crit = twoPcEncounter();
    const critSkills: LyrianSkillId[] = ['athletics', 'survival', 'perception'];
    for (let i = 0; i < 3; i++) {
      crit = executeSkillEncounterCheck(crit, {
        actorId: 'pc1',
        eventId: 'cave-collapse',
        skill: critSkills[i],
        skillPoints: 0,
        rollD20: () => 1,
      }).state;
    }
    expect(getEvent(crit).hazardCounter).toBe(0);
    expect(getEvent(crit).status).toBe('failed');
    expect(getEvent(crit).hp).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Goblin Chase replay (docs/fort-caen/fort-caen-bootstrap.json)
// ---------------------------------------------------------------------------

describe('Goblin Chase replay', () => {
  const getChaseEvent = (state: LyrianSkillEncounterState) => getEvent(state, 'goblin-chase');

  const chaseEncounter = (players: number, noticed = false) =>
    createSkillEncounter({
      id: 'goblin-chase',
      name: 'Skill Encounter: Goblin Chase',
      description: 'The goblin is attempting to flee to alert its companions.',
      participants: Array.from({ length: players }, (_, i) =>
        participant(`pc${i + 1}`, `Chaser ${i + 1}`),
      ),
      events: [goblinChaseEvent(players, noticed)],
    });

  it('HP scales with the party: 5 + 2 * (players - 2)', () => {
    expect(goblinChaseHp(2)).toBe(5);
    expect(goblinChaseHp(3)).toBe(7);
    expect(goblinChaseHp(4)).toBe(9);
    expect(getChaseEvent(chaseEncounter(2)).hp).toBe(5);
    expect(getChaseEvent(chaseEncounter(3)).hp).toBe(7);
    expect(getChaseEvent(chaseEncounter(4)).hp).toBe(9);
  });

  it('success: 5 distinct skill checks across the 3 chase turns corner the goblin', () => {
    let cur = chaseEncounter(2);
    // Turn 1 (forest): vault the fallen tree / keep up.
    cur = executeSkillEncounterCheck(cur, {
      actorId: 'pc1',
      eventId: 'goblin-chase',
      skill: 'athletics',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    cur = executeSkillEncounterCheck(cur, {
      actorId: 'pc2',
      eventId: 'goblin-chase',
      skill: 'survival',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    cur = advanceSkillEncounterTurn(cur, { eventId: 'goblin-chase' }).state;
    expect(getChaseEvent(cur).hazardCounter).toBe(2);
    // Turn 2 (stream): pick the stones / spot the vine.
    cur = executeSkillEncounterCheck(cur, {
      actorId: 'pc1',
      eventId: 'goblin-chase',
      skill: 'perception',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    cur = executeSkillEncounterCheck(cur, {
      actorId: 'pc2',
      eventId: 'goblin-chase',
      skill: 'stealth',
      skillPoints: 0,
      rollD20: () => 20,
    }).state;
    cur = advanceSkillEncounterTurn(cur, { eventId: 'goblin-chase' }).state;
    expect(getChaseEvent(cur).hazardCounter).toBe(1);
    // Turn 3 (glade): the 5th check corners the goblin.
    const final = executeSkillEncounterCheck(cur, {
      actorId: 'pc1',
      eventId: 'goblin-chase',
      skill: 'intimidation',
      skillPoints: 0,
      rollD20: () => 20,
    });
    expect(final.eventCleared).toBe(true);
    expect(getChaseEvent(final.state).hp).toBe(0);
    expect(getChaseEvent(final.state).status).toBe('cleared');
    // "each player can only use a specific skill or ability once" — the
    // exhaustion ledger records exactly what each player contributed.
    expect(final.state.exhaustedSkillsByActorAndEvent.pc1).toEqual({
      'goblin-chase': ['athletics', 'perception', 'intimidation'],
    });
    expect(final.state.exhaustedSkillsByActorAndEvent.pc2).toEqual({
      'goblin-chase': ['survival', 'stealth'],
    });
  });

  it('failure: missed checks let 3 Event turns exhaust the hazard counter — the goblin escapes', () => {
    let cur = chaseEncounter(2);
    const failSkills: LyrianSkillId[] = [
      'athletics', 'survival',
      'perception', 'stealth',
      'intimidation', 'insight',
    ];
    let last: LyrianSkillEncounterTurnResult | undefined;
    for (let round = 0; round < 3; round++) {
      // Every check fails (roll 10 + 0 < DC 15, no crit fail).
      cur = executeSkillEncounterCheck(cur, {
        actorId: 'pc1',
        eventId: 'goblin-chase',
        skill: failSkills[round * 2],
        skillPoints: 0,
        rollD20: () => 10,
      }).state;
      cur = executeSkillEncounterCheck(cur, {
        actorId: 'pc2',
        eventId: 'goblin-chase',
        skill: failSkills[round * 2 + 1],
        skillPoints: 0,
        rollD20: () => 10,
      }).state;
      const turn = advanceSkillEncounterTurn(cur, { eventId: 'goblin-chase' });
      last = turn;
      cur = turn.state;
    }
    expect(getChaseEvent(cur).hp).toBe(5); // never damaged
    expect(getChaseEvent(cur).hazardCounter).toBe(0);
    expect(getChaseEvent(cur).status).toBe('failed');
    expect(last!.eventFailed).toBe(true);
    expect(last!.onFailText).toBe(
      'The goblin escapes, and the party loses the ability to surprise the enemy.',
    );
  });

  it('noticed playing-dead: Hazard Counter 4 buys one extra turn before the escape', () => {
    let cur = chaseEncounter(2, true);
    expect(getChaseEvent(cur).hazardCounter).toBe(4);
    for (let i = 0; i < 3; i++) {
      cur = advanceSkillEncounterTurn(cur, { eventId: 'goblin-chase' }).state;
    }
    expect(getChaseEvent(cur).hazardCounter).toBe(1);
    expect(getChaseEvent(cur).status).toBe('active');
    const fourth = advanceSkillEncounterTurn(cur, { eventId: 'goblin-chase' });
    expect(getChaseEvent(fourth.state).status).toBe('failed');
  });

  it('crit fails pull the escape closer ("Reduce Hazard Counter by 1")', () => {
    let cur = chaseEncounter(2);
    const critSkills: LyrianSkillId[] = ['athletics', 'survival', 'perception'];
    for (let i = 0; i < 3; i++) {
      cur = executeSkillEncounterCheck(cur, {
        actorId: 'pc1',
        eventId: 'goblin-chase',
        skill: critSkills[i],
        skillPoints: 0,
        rollD20: () => 1,
      }).state;
    }
    expect(getChaseEvent(cur).hazardCounter).toBe(0);
    expect(getChaseEvent(cur).status).toBe('failed');
  });
});

// ---------------------------------------------------------------------------
// Bootstrap contract pins (committed repo file — no self-skip needed)
// ---------------------------------------------------------------------------

describe('Goblin Chase bootstrap contract', () => {
  let chase: any;
  beforeAll(() => {
    const boot = JSON.parse(readFileSync(BOOTSTRAP_PATH, 'utf-8'));
    const s4 = boot.scenes.find((s: any) => s.id === 'scene-4-the-mystery-unravels');
    chase = s4.skill_encounter;
  });

  it('carries the exact HP formula, hazard counters, turns and effects', () => {
    expect(chase.id).toBe('goblin-chase');
    expect(chase.name).toBe('Skill Encounter: Goblin Chase');
    expect(chase.type).toBe('skill_encounter');
    expect(chase.event.name).toBe('Hobgoblin Chase');
    expect(chase.event.hp).toEqual({
      two_players: 5,
      per_additional_player: 2,
      formula: '5 + 2 * (players - 2)',
    });
    expect(chase.event.hazard_counter).toBe(3);
    expect(chase.event.hazard_counter_special).toContain('increase the Hazard Counter to 4');
    expect(chase.event.turns).toBe(3);
    expect(chase.event.on_turn).toBe('Reduce the Hazard Counter by 1.');
    expect(chase.event.on_fail).toBe(
      'The goblin escapes, and the party loses the ability to surprise the enemy.',
    );
    expect(chase.event.on_player_crit_fail).toBe('Reduce Hazard Counter by 1.');
    expect(chase.event.dc_guidance).toEqual({
      great_idea: 10,
      average_idea: 15,
      difficult_or_not_that_useful: 20,
    });
    expect(chase.event.player_turn_rules).toContain('only use a specific skill or ability once');
    expect(chase.turns).toHaveLength(3);
    expect(chase.outcomes.success).toContain('corners the snarling hobgoblin');
    expect(chase.outcomes.failure).toContain('remains a step ahead');
  });
});

// ---------------------------------------------------------------------------
// Verbatim canon pin (rulebook — self-skips on CI)
// ---------------------------------------------------------------------------

wikiDescribe('Skill Encounters verbatim canon (rulebook-0.13.3.md)', () => {
  const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim();

  it('pins the Cave Collapse worked example against the rulebook text', () => {
    const raw = normalize(readFileSync(RULEBOOK_PATH, 'utf8'));
    expect(raw).toContain(
      normalize(
        'Name: Cave Collapse HP: 5 Hazard Counter: 3 On Turn: Reduce the Hazard Counter by 1 ' +
          'and randomly attack a player with a falling rock. Falling Rock. Full Pierce. ' +
          'Hit: 16. Deals 2d8 Damage.',
      ),
    );
    expect(raw).toContain(normalize('Fail: When Hazard Counter = 0, Fail is triggered.'));
    expect(raw).toContain(normalize('All players receive a random injury.'));
    expect(raw).toContain(normalize('On Player Crit Fail: Reduce the Hazard Counter by 1.'));
    expect(raw).toContain(
      normalize('The cave is collapsing and rocks begin to fall from the ceiling.'),
    );
  });

  it('pins the Skill Check / Skill Engage / hybrid rules against the rulebook text', () => {
    const raw = normalize(readFileSync(RULEBOOK_PATH, 'utf8'));
    expect(raw).toContain(
      normalize(
        'If the Skill Check meets or exceeds the Event’s DC (determined by the GM) ' +
          'then the event takes a single point of damage',
      ),
    );
    expect(raw).toContain(
      normalize(
        'Using this Exhausts the base skill (example: Magic) against the Event, causing you ' +
          'to be unable to perform Skill Check again using the same skill.',
      ),
    );
    expect(raw).toContain(
      normalize('Name: Skill Engage Cost: 2 AP Keywords: – Range: – Requirement: None'),
    );
    expect(raw).toContain(
      normalize(
        'The skill is exhausted against the event and can no longer be used against that ' +
          'target using Skill Check . If the check passes, deal 1 damage to the Event.',
      ),
    );
    expect(raw).toContain(
      normalize(
        'Abilities can be used as normal though Skill Engage for the skill encounter. ' +
          'You pay the AP and Mana cost of that ability as normal.',
      ),
    );
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — initiative + Skill Check/Engage rolls ride
// the injected [0,1) roller so the encounter rewinds with snapshot()/restore().
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('initiative replays deterministically from the same raw roller seed', () => {
    const run = () => createSkillEncounter(skillEncounterInput({ random: seedrandom('se-init-rng') }));
    expect(run().initiativeOrder).toEqual(run().initiativeOrder);
  });

  it('the Skill Check roll rides the injected roller and never Math.random', () => {
    const state = twoPcEncounter();
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 20) + 1 = 11.
    const res = executeSkillEncounterCheck(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      skill: 'magic',
      skillPoints: 5,
      subStats: { reason: 3 },
      random: () => 0.5,
    });
    expect(res.check.roll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('the Skill Engage roll rides the injected roller (spread forwarding)', () => {
    const state = twoPcEncounter();
    const spy = vi.spyOn(Math, 'random');
    const res = executeSkillEncounterEngage(state, {
      actorId: 'pc1',
      eventId: 'cave-collapse',
      ability: { name: 'Fireball', manaCost: 3, apCost: 1 },
      skillRoll: { skill: 'magic', skillPoints: 5, subStats: { reason: 3 }, random: () => 0.5 },
    });
    expect(res.check!.roll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
