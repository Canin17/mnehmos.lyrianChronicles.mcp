/**
 * Lyrian Chronicles v0.13.3 — Interlude Phase engine tests (P10.1).
 *
 * Canon: rulebook-0.13.3.md § "Interlude" (L964-1018) + the Recover/injury
 * cross-reference (L942) + the Infirmary facility (L1440-1444):
 * - Interlude System (L966-978): the GM grants Interlude Points with the
 *   0/1/2/3 guide ("0 Interlude Points: No break before the next segment of
 *   adventure..." … "3 Interlude Points: A long period of time..."), and
 *   "The GM can choose to give more or less interlude points at their
 *   discretion." — so the engine validates int ≥ 0 with NO cap.
 * - IP/EP lockstep (L1014): "Essentially, you gain 1 Errand Point (EP)
 *   whenever you gain an Interlude Point." → startInterlude grants
 *   epGranted = ipGranted.
 * - No carry-over (L982): "Interlude points do not carry over between
 *   interludes and are lost at the start of the next arc." → endInterlude
 *   discards unspent IP. EP has no verbatim clearing sentence — it is
 *   cleared with the IP it mirrors (per-phase errand economy: "errands
 *   beyond the first on each Interlude Phase"), documented as a design call.
 * - The 14 Basic Interlude Actions (L984-1010), verbatim costs/effects:
 *   Appraise Item (1 IP, "up to two items", "You cannot appraise the same
 *   item twice in a single IP use"), Class action (the ability's own IP
 *   cost), Crafting (1 IP), Gather ("Gain 600 units... tier 1 gathering
 *   class ... mastered, you gain double the amount. If you have the tier 2
 *   gathering class mastered, half of what you gather can be the tier 1.5
 *   material (tamahagane or maple). If you have mastered Trapper, this
 *   bonus applies to gathering Food or Junk units."), Heal Injury (1 IP,
 *   heal-others ability OR "+5 medical skill points and a medical/surgery
 *   kit"), Investigate (lead found), Job (1 IP, "Base: 300 Clim" + "an
 *   additional 300 Clim (Does not stack)" with ≥1 crafting class mastered),
 *   Learn Class ("1 IP + 100 EXP Per Class Tier"), Mentor Class (1 IP,
 *   "Must have class mastery", "The student must still spend an EP and the
 *   required EXP, and must do so immediately"), Open Shop (1 IP,
 *   Negotiation/Intimidation/Deception), Recover (1 IP — L942: "A single
 *   injury is removed by taking a Recover Action during the Interlude
 *   Phase."), Research ("treat the relevant skill roll as if you had rolled
 *   a 20"), Rest ("an additional 20% HP and Mana as temporary HP and Mana.
 *   Does not stack."), Train ("You gain 25 exp.").
 * - Errands (L1012-1018): "Errands are actions that cost 0 IP, however
 *   errands beyond the first on each Interlude Phase costs 1 IP." +
 *   "The only basic errand action is the following: Learning from a Mentor"
 *   (teacher must have a class mastered + an IP to spend; student pays EXP
 *   as normal). The Infirmary facility adds the rulebook-named errand
 *   "treat their own injury as an errand action" (L1444; "Can heal
 *   injuries for EP", L1436).
 *
 * Catalog cross-checks (config/lyrian-v0.13.3-runtime.json): Trapper is
 * Tier 2 requiring "Ranger mastered" (the Gather action's Trapper bonus
 * references it); the decoded rulebook lore entries rulebook-errands and
 * rulebook-infirmary carry the same errand/infirmary text.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findLyrianClass, getLyrianCatalog } from '../../../src/content/lyrian-catalog';
import {
  APPRAISE_MAX_ITEMS,
  EP_PER_IP,
  GATHER_BASE_UNITS,
  HEAL_INJURY_MEDICAL_SKILL_MIN,
  INTERLUDE_ACTION_IP_COST,
  JOB_ARTISAN_MASTERY_CLIM,
  JOB_BASE_CLIM,
  LEARN_CLASS_EXP_PER_TIER,
  LYRIAN_BASIC_ERRANDS,
  LYRIAN_INTERLUDE_ACTIONS,
  LYRIAN_INTERLUDE_IP_GUIDE,
  LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION,
  RESEARCH_AUTO_ROLL,
  REST_TEMP_BONUS_PERCENT,
  TRAIN_EXP_GAIN,
  endInterlude,
  executeErrand,
  executeInterludeAction,
  startInterlude,
  type LyrianInterludeActionId,
  type LyrianInterludeState,
} from '../../../src/engine/lyrian/interlude';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** An active interlude with the given granted points (EP mirrors IP 1:1). */
const freshInterlude = (ipGranted = 2, actorId = 'hero-1'): LyrianInterludeState =>
  startInterlude(actorId, { ipGranted });

/** Collapse whitespace (the wiki export uses U+00A0 and doubled spaces). */
const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// startInterlude — lifecycle + the 1 EP per IP rule
// ---------------------------------------------------------------------------

describe('startInterlude', () => {
  it('grants ipGranted Interlude Points AND matching Errand Points (1 EP per IP)', () => {
    const state = startInterlude('hero-1', { ipGranted: 3 });
    expect(state.actorId).toBe('hero-1');
    expect(state.active).toBe(true);
    expect(state.interludePoints).toBe(3);
    expect(state.errandPoints).toBe(3);
    expect(state.ipGranted).toBe(3);
    expect(state.epGranted).toBe(3);
    expect(state.epGranted).toBe(state.ipGranted * EP_PER_IP);
    expect(state.errandsTakenThisInterlude).toBe(0);
  });

  it('allows 0 IP (the guide\'s "No break" row) and records provenance', () => {
    const state = startInterlude('hero-1', { ipGranted: 0 });
    expect(state.active).toBe(true);
    expect(state.interludePoints).toBe(0);
    expect(state.errandPoints).toBe(0);
    expect(state.log).toHaveLength(1);
    expect(state.log[0]).toContain('0 Interlude Point');
  });

  it('records a start log entry naming the actor and the grant', () => {
    const state = startInterlude('gale', { ipGranted: 2 });
    expect(state.log[0]).toContain('gale');
    expect(state.log[0]).toContain('2 Interlude Point');
    expect(state.log[0]).toContain('2 Errand Point');
  });

  it('rejects an empty actor id', () => {
    expect(() => startInterlude('', { ipGranted: 1 })).toThrow(/actor/i);
  });

  it('rejects a non-integer or negative ipGranted (GM discretion sets the floor, not a cap)', () => {
    expect(() => startInterlude('hero-1', { ipGranted: 1.5 })).toThrow(/integer/i);
    expect(() => startInterlude('hero-1', { ipGranted: -1 })).toThrow(/integer/i);
  });

  it('does not cap ipGranted — "The GM can choose to give more or less interlude points at their discretion."', () => {
    const state = startInterlude('hero-1', { ipGranted: 12 });
    expect(state.interludePoints).toBe(12);
    expect(state.errandPoints).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// The IP guide (L968-978) is canon data
// ---------------------------------------------------------------------------

describe('LYRIAN_INTERLUDE_IP_GUIDE', () => {
  it('encodes the 0-3 IP guide rows verbatim', () => {
    expect(LYRIAN_INTERLUDE_IP_GUIDE).toHaveLength(4);
    expect(LYRIAN_INTERLUDE_IP_GUIDE[0].interludePoints).toBe(0);
    expect(LYRIAN_INTERLUDE_IP_GUIDE[0].guide).toContain(
      'No break before the next segment of adventure',
    );
    expect(LYRIAN_INTERLUDE_IP_GUIDE[1].guide).toContain('very short amount of time');
    expect(LYRIAN_INTERLUDE_IP_GUIDE[1].guide).toContain('short length adventure');
    expect(LYRIAN_INTERLUDE_IP_GUIDE[2].guide).toContain('medium amount of time');
    expect(LYRIAN_INTERLUDE_IP_GUIDE[2].guide).toContain('medium length adventure');
    expect(LYRIAN_INTERLUDE_IP_GUIDE[3].guide).toContain('long period of time');
    expect(LYRIAN_INTERLUDE_IP_GUIDE[3].guide).toContain('long length adventure');
  });

  it('keeps the GM-discretion sentence (no hard cap on grants)', () => {
    expect(LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION).toContain('more or less interlude points');
    expect(LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION).toContain('at their discretion');
  });
});

// ---------------------------------------------------------------------------
// endInterlude — unspent points are lost at the start of the next arc
// ---------------------------------------------------------------------------

describe('endInterlude', () => {
  it('discards unspent IP and EP and deactivates the interlude', () => {
    const state = freshInterlude(3);
    const result = endInterlude(state);
    expect(result.discarded).toEqual({ interludePoints: 3, errandPoints: 3 });
    expect(result.state.active).toBe(false);
    expect(result.state.interludePoints).toBe(0);
    expect(result.state.errandPoints).toBe(0);
    expect(result.logEntry).toContain('hero-1');
    expect(result.logEntry).toContain('3 Interlude Point');
  });

  it('discards only what is UNSPENT (spent points are already gone)', () => {
    const started = freshInterlude(3);
    const spent = executeInterludeAction(started, { action: 'train' });
    const result = endInterlude(spent.state);
    expect(result.discarded).toEqual({ interludePoints: 2, errandPoints: 3 });
  });

  it('throws when there is no active interlude to end', () => {
    const state = freshInterlude(1);
    const ended = endInterlude(state).state;
    expect(() => endInterlude(ended)).toThrow(/active interlude/i);
  });
});

// ---------------------------------------------------------------------------
// The 14 Basic Interlude Actions registry
// ---------------------------------------------------------------------------

describe('LYRIAN_INTERLUDE_ACTIONS', () => {
  it('registers exactly the 14 rulebook actions (L984-1010)', () => {
    const ids = LYRIAN_INTERLUDE_ACTIONS.map((action) => action.id);
    expect(ids).toEqual([
      'appraise_item',
      'class_action',
      'crafting',
      'gather',
      'heal_injury',
      'investigate',
      'job',
      'learn_class',
      'mentor_class',
      'open_shop',
      'recover',
      'research',
      'rest',
      'train',
    ]);
  });

  it('costs 1 IP per action (Learn Class adds EXP on top; Class action follows the ability)', () => {
    for (const action of LYRIAN_INTERLUDE_ACTIONS) {
      expect(action.ipCost).toBe(INTERLUDE_ACTION_IP_COST);
      expect(action.ipCost).toBe(1);
    }
  });

  it('carries the rulebook display names', () => {
    const byId = new Map(LYRIAN_INTERLUDE_ACTIONS.map((a) => [a.id, a.name]));
    expect(byId.get('appraise_item')).toBe('Appraise Item');
    expect(byId.get('class_action')).toBe('Class action');
    expect(byId.get('crafting')).toBe('Crafting');
    expect(byId.get('gather')).toBe('Gather');
    expect(byId.get('heal_injury')).toBe('Heal Injury');
    expect(byId.get('investigate')).toBe('Investigate');
    expect(byId.get('job')).toBe('Job');
    expect(byId.get('learn_class')).toBe('Learn Class');
    expect(byId.get('mentor_class')).toBe('Mentor Class');
    expect(byId.get('open_shop')).toBe('Open Shop');
    expect(byId.get('recover')).toBe('Recover');
    expect(byId.get('research')).toBe('Research');
    expect(byId.get('rest')).toBe('Rest');
    expect(byId.get('train')).toBe('Train');
  });

  it('quotes the rulebook canon text per action', () => {
    const byId = new Map(LYRIAN_INTERLUDE_ACTIONS.map((a) => [a.id, a.canon]));
    expect(byId.get('appraise_item')).toContain('up to two items');
    expect(byId.get('gather')).toContain('600 units');
    expect(byId.get('job')).toContain('300 Clim');
    expect(byId.get('learn_class')).toContain('100 EXP Per Class Tier');
    expect(byId.get('mentor_class')).toContain('Must have class mastery');
    expect(byId.get('research')).toContain('rolled a 20');
    expect(byId.get('rest')).toContain('20% HP and Mana');
    expect(byId.get('train')).toContain('25 exp');
  });
});

// ---------------------------------------------------------------------------
// executeInterludeAction — shared gates + immutability
// ---------------------------------------------------------------------------

describe('executeInterludeAction — gates', () => {
  it('rejects actions outside an active interlude', () => {
    const started = freshInterlude(2);
    const ended = endInterlude(started).state;
    expect(() => executeInterludeAction(ended, { action: 'train' })).toThrow(
      /active interlude/i,
    );
  });

  it('rejects actions when ip < 1', () => {
    const state = freshInterlude(0);
    expect(() => executeInterludeAction(state, { action: 'train' })).toThrow(/Interlude Point/i);
  });

  it('rejects an unknown action id', () => {
    const state = freshInterlude(2);
    expect(() =>
      executeInterludeAction(state, { action: 'nap' as LyrianInterludeActionId }),
    ).toThrow(/nap/i);
  });

  it('deducts exactly 1 IP for every one of the 14 actions', () => {
    for (const action of LYRIAN_INTERLUDE_ACTIONS) {
      const state = freshInterlude(5);
      const input: Parameters<typeof executeInterludeAction>[1] = {
        action: action.id,
        classTier: 1,
        maxHp: 100,
        maxMana: 50,
        injury: { injuryId: 'inj-1' },
        canHealOthersInCombatOrConclusion: true,
      };
      const result = executeInterludeAction(state, input);
      expect(result.state.interludePoints).toBe(4);
      expect(result.ipSpent).toBe(1);
      expect(result.epSpent).toBe(0);
      expect(result.kind).toBe('interlude_action');
      expect(result.action).toBe(action.id);
    }
  });

  it('never mutates the input state (pure immutable updates)', () => {
    const state = freshInterlude(2);
    const snapshot = JSON.stringify(state);
    executeInterludeAction(state, { action: 'train' });
    executeInterludeAction(state, { action: 'gather' });
    expect(JSON.stringify(state)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Per-action canon numbers
// ---------------------------------------------------------------------------

describe('Appraise Item (L984)', () => {
  it('accepts up to two distinct items for one IP use', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'appraise_item',
      items: ['Longsword', 'Eye Lens'],
    });
    expect(result.deltas.climDelta).toBe(0);
    expect(result.logEntry).toContain('Longsword');
    expect(result.logEntry).toContain('Eye Lens');
  });

  it('rejects more than two items ("You appraise up to two items")', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'appraise_item',
        items: ['a', 'b', 'c'],
      }),
    ).toThrow(/two items/i);
  });

  it('rejects the same item twice in a single IP use', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'appraise_item',
        items: ['Longsword', 'Longsword'],
      }),
    ).toThrow(/same item twice/i);
  });

  it('pins the canon constant APPRAISE_MAX_ITEMS = 2', () => {
    expect(APPRAISE_MAX_ITEMS).toBe(2);
  });
});

describe('Class action (L986)', () => {
  it('deducts 1 IP by default for an ability that costs an interlude point', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'class_action',
      abilityName: 'God\'s Blessing',
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.ipSpent).toBe(1);
    expect(result.logEntry).toContain('God\'s Blessing');
  });

  it('charges the ability\'s own IP cost when it differs from 1', () => {
    const result = executeInterludeAction(freshInterlude(3), {
      action: 'class_action',
      ipCost: 2,
      abilityName: 'Divine Release',
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.ipSpent).toBe(2);
  });

  it('rejects when the ability\'s IP cost exceeds the available IP', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(1), { action: 'class_action', ipCost: 2 }),
    ).toThrow(/Interlude Point/i);
  });
});

describe('Crafting (L988)', () => {
  it('spends 1 IP to initiate a craft (the session itself is the P10.2 engine)', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'crafting',
      itemName: 'Recurve Bow',
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.logEntry).toContain('Recurve Bow');
  });
});

describe('Gather (L990)', () => {
  it('gains 600 units of basic material at baseline', () => {
    const result = executeInterludeAction(freshInterlude(2), { action: 'gather' });
    expect(result.deltas.gatheredUnits).toBe(GATHER_BASE_UNITS);
    expect(result.deltas.gatheredUnits).toBe(600);
    expect(result.deltas.tierOneHalfUnits).toBe(0);
  });

  it('doubles to 1200 with the related tier 1 gathering class mastered', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      activity: 'mining',
      tier1GatheringMastered: true,
    });
    expect(result.deltas.gatheredUnits).toBe(1200);
  });

  it('lets half of what you gather be tier 1.5 material with the tier 2 class mastered', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      activity: 'mining',
      tier1GatheringMastered: true,
      tier2GatheringMastered: true,
    });
    expect(result.deltas.gatheredUnits).toBe(1200);
    // "half of what you gather can be the tier 1.5 material (tamahagane or maple)"
    expect(result.deltas.tierOneHalfUnits).toBe(600);
  });

  it('halves the BASE amount for tier 1.5 eligibility without tier 1 mastery', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      tier2GatheringMastered: true,
    });
    expect(result.deltas.gatheredUnits).toBe(600);
    expect(result.deltas.tierOneHalfUnits).toBe(300);
  });

  it('applies the Trapper bonus to gathering Food or Junk units', () => {
    const food = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      activity: 'Food',
      trapperMastered: true,
    });
    expect(food.deltas.gatheredUnits).toBe(1200);
    expect(food.deltas.tierOneHalfUnits).toBe(600);
    const junk = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      activity: 'junk',
      trapperMastered: true,
    });
    expect(junk.deltas.gatheredUnits).toBe(1200);
  });

  it('does not apply the Trapper bonus to non-Food/Junk activities', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'gather',
      activity: 'mining',
      trapperMastered: true,
    });
    expect(result.deltas.gatheredUnits).toBe(600);
    expect(result.deltas.tierOneHalfUnits).toBe(0);
  });
});

describe('Heal Injury (L992)', () => {
  it('heals one of another character\'s injuries with a heal-others ability', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'heal_injury',
      canHealOthersInCombatOrConclusion: true,
      injury: { injuryId: 'inj-9', injuryType: 'head', injuryName: 'Head Injury' },
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.deltas.healedInjury).toEqual({
      injuryId: 'inj-9',
      injuryType: 'head',
      injuryName: 'Head Injury',
    });
  });

  it('accepts the alternative path: +5 medical skill points AND a medical/surgery kit', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'heal_injury',
        medicalSkillPoints: HEAL_INJURY_MEDICAL_SKILL_MIN,
        hasMedicalOrSurgeryKit: true,
      }),
    ).not.toThrow();
  });

  it('rejects the medical path without the kit', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'heal_injury',
        medicalSkillPoints: 5,
      }),
    ).toThrow(/medical/i);
  });

  it('rejects with under +5 medical skill points and no ability', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'heal_injury',
        medicalSkillPoints: 4,
        hasMedicalOrSurgeryKit: true,
      }),
    ).toThrow(/medical/i);
  });

  it('rejects when neither path is available', () => {
    expect(() => executeInterludeAction(freshInterlude(2), { action: 'heal_injury' })).toThrow(
      /heal others|medical/i,
    );
  });
});

describe('Investigate (L994)', () => {
  it('spends 1 IP on fieldwork and finds any lead ("if there is a lead to be found, you will find it")', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'investigate',
      topic: 'Red Halo',
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.logEntry).toContain('Red Halo');
  });
});

describe('Job (L996-998)', () => {
  it('gains the base 300 Clim', () => {
    const result = executeInterludeAction(freshInterlude(2), { action: 'job' });
    expect(result.deltas.climDelta).toBe(JOB_BASE_CLIM);
    expect(result.deltas.climDelta).toBe(300);
    expect(result.state.interludePoints).toBe(1);
  });

  it('gains an additional 300 Clim with at least 1 crafting class mastered', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'job',
      craftingClassesMastered: 1,
    });
    expect(result.deltas.climDelta).toBe(600);
    expect(result.deltas.climDelta).toBe(JOB_BASE_CLIM + JOB_ARTISAN_MASTERY_CLIM);
  });

  it('does not stack the artisan bonus with more crafting classes ("Does not stack")', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'job',
      craftingClassesMastered: 3,
    });
    expect(result.deltas.climDelta).toBe(600);
  });
});

describe('Learn Class (L998)', () => {
  it('costs 1 IP + 100 EXP per class tier (tier 1)', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'learn_class',
      classId: 'fighter',
      classTier: 1,
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.deltas.expDelta).toBe(-100);
    expect(result.deltas.expDelta).toBe(-LEARN_CLASS_EXP_PER_TIER);
    expect(result.logEntry).toContain('fighter');
  });

  it('scales the EXP cost by tier (tier 2 = 200, tier 3 = 300)', () => {
    const t2 = executeInterludeAction(freshInterlude(3), {
      action: 'learn_class',
      classTier: 2,
    });
    expect(t2.deltas.expDelta).toBe(-200);
    const t3 = executeInterludeAction(freshInterlude(3), {
      action: 'learn_class',
      classTier: 3,
    });
    expect(t3.deltas.expDelta).toBe(-300);
  });

  it('requires a class tier of 1-3', () => {
    expect(() => executeInterludeAction(freshInterlude(2), { action: 'learn_class' })).toThrow(
      /tier/i,
    );
    expect(() =>
      executeInterludeAction(freshInterlude(2), { action: 'learn_class', classTier: 4 }),
    ).toThrow(/tier/i);
    expect(() =>
      executeInterludeAction(freshInterlude(2), { action: 'learn_class', classTier: 0 }),
    ).toThrow(/tier/i);
  });
});

describe('Mentor Class (L1000)', () => {
  it('spends the mentor\'s 1 IP and reports the student\'s immediate obligation (1 EP + required EXP)', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'mentor_class',
      studentActorId: 'student-1',
      classId: 'blacksmith',
      classTier: 2,
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.studentObligation).toEqual({ errandPoints: 1, expCost: 200 });
    expect(result.logEntry).toContain('student-1');
  });

  it('reports a null EXP obligation when the taught class tier is not declared', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'mentor_class',
      studentActorId: 'student-1',
    });
    expect(result.studentObligation).toEqual({ errandPoints: 1, expCost: null });
  });

  it('requires class mastery ("Must have class mastery")', () => {
    expect(() =>
      executeInterludeAction(freshInterlude(2), {
        action: 'mentor_class',
        hasClassMastery: false,
      }),
    ).toThrow(/class mastery/i);
  });
});

describe('Open Shop (L1002)', () => {
  it('spends 1 IP; difficulty is the caller\'s Negotiation/Intimidation/Deception roll', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'open_shop',
      location: 'Vivian market district',
      salesSkill: 'negotiation',
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.logEntry).toContain('Vivian market district');
    expect(result.logEntry).toContain('negotiation');
  });
});

describe('Recover (L1004, L942)', () => {
  it('recovers from an injury — "A single injury is removed"', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'recover',
      injury: { injuryId: 'inj-3', injuryType: 'leg' },
    });
    expect(result.state.interludePoints).toBe(1);
    expect(result.deltas.healedInjury).toEqual({ injuryId: 'inj-3', injuryType: 'leg' });
    expect(result.logEntry).toContain('inj-3');
  });
});

describe('Research (L1006)', () => {
  it('treats the relevant skill roll as if a 20 had been rolled', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'research',
      topic: 'history of Westria',
    });
    expect(result.deltas.autoRoll).toBe(RESEARCH_AUTO_ROLL);
    expect(result.deltas.autoRoll).toBe(20);
    expect(result.state.interludePoints).toBe(1);
    expect(result.logEntry).toContain('history of Westria');
  });

  it('leaves autoRoll null on actions that do not auto-roll', () => {
    const result = executeInterludeAction(freshInterlude(2), { action: 'train' });
    expect(result.deltas.autoRoll).toBeNull();
  });
});

describe('Rest (L1008)', () => {
  it('grants +20% max HP and max Mana as temporary HP/Mana (rounded down)', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'rest',
      maxHp: 100,
      maxMana: 50,
    });
    expect(result.deltas.tempHpBonus).toBe(20);
    expect(result.deltas.tempManaBonus).toBe(10);
    expect(result.state.interludePoints).toBe(1);
  });

  it('rounds the 20% bonus down (57 max HP → 11 temporary HP, not 11.4)', () => {
    const result = executeInterludeAction(freshInterlude(2), {
      action: 'rest',
      maxHp: 57,
      maxMana: 57,
    });
    expect(result.deltas.tempHpBonus).toBe(11);
    expect(result.deltas.tempManaBonus).toBe(11);
    expect(REST_TEMP_BONUS_PERCENT).toBe(20);
  });

  it('defaults missing max pools to 0 bonus and rejects negative pools', () => {
    const result = executeInterludeAction(freshInterlude(2), { action: 'rest' });
    expect(result.deltas.tempHpBonus).toBe(0);
    expect(result.deltas.tempManaBonus).toBe(0);
    expect(() =>
      executeInterludeAction(freshInterlude(2), { action: 'rest', maxHp: -5 }),
    ).toThrow(/max/i);
  });
});

describe('Train (L1010)', () => {
  it('gains 25 EXP for 1 IP', () => {
    const result = executeInterludeAction(freshInterlude(2), { action: 'train' });
    expect(result.deltas.expDelta).toBe(TRAIN_EXP_GAIN);
    expect(result.deltas.expDelta).toBe(25);
    expect(result.state.interludePoints).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Errands (L1012-1018)
// ---------------------------------------------------------------------------

describe('executeErrand', () => {
  it('registers the rulebook errands: Learning from a Mentor (the only basic errand) + the Infirmary treatment', () => {
    const ids = LYRIAN_BASIC_ERRANDS.map((errand) => errand.id);
    expect(ids).toContain('learning_from_mentor');
    expect(ids).toContain('treat_own_injury');
    const mentor = LYRIAN_BASIC_ERRANDS.find((e) => e.id === 'learning_from_mentor');
    expect(mentor?.canon).toContain('willing teacher');
    expect(mentor?.canon).toContain('pay EXP as normal');
    const infirmary = LYRIAN_BASIC_ERRANDS.find((e) => e.id === 'treat_own_injury');
    expect(infirmary?.canon).toContain('treat their own injury as an errand action');
  });

  it('Learning from a Mentor costs 1 EP (the first errand of the phase costs 0 IP)', () => {
    const state = freshInterlude(2);
    const result = executeErrand(state, { errand: 'learning_from_mentor', classTier: 1 });
    expect(result.kind).toBe('errand');
    expect(result.errand).toBe('learning_from_mentor');
    expect(result.epSpent).toBe(1);
    expect(result.ipSpent).toBe(0);
    expect(result.state.errandPoints).toBe(1);
    expect(result.state.interludePoints).toBe(2);
    expect(result.state.errandsTakenThisInterlude).toBe(1);
  });

  it('the student still pays EXP as normal (100 per class tier)', () => {
    const t1 = executeErrand(freshInterlude(2), {
      errand: 'learning_from_mentor',
      classTier: 1,
    });
    expect(t1.deltas.expDelta).toBe(-100);
    const t3 = executeErrand(freshInterlude(2), {
      errand: 'learning_from_mentor',
      classTier: 3,
    });
    expect(t3.deltas.expDelta).toBe(-300);
    expect(() =>
      executeErrand(freshInterlude(2), { errand: 'learning_from_mentor', classTier: 4 }),
    ).toThrow(/tier/i);
  });

  it('rejects errands when ep < 1', () => {
    const state = freshInterlude(0);
    expect(() => executeErrand(state, { errand: 'learning_from_mentor' })).toThrow(
      /Errand Point/i,
    );
  });

  it('rejects errands outside an active interlude', () => {
    const ended = endInterlude(freshInterlude(2)).state;
    expect(() => executeErrand(ended, { errand: 'learning_from_mentor' })).toThrow(
      /active interlude/i,
    );
  });

  it('errands beyond the first on each Interlude Phase cost 1 IP (L1014)', () => {
    const started = freshInterlude(3);
    const first = executeErrand(started, { errand: 'learning_from_mentor' });
    expect(first.ipSpent).toBe(0);
    const second = executeErrand(first.state, { errand: 'treat_own_injury' });
    expect(second.errand).toBe('treat_own_injury');
    expect(second.epSpent).toBe(1);
    expect(second.ipSpent).toBe(1);
    expect(second.state.errandPoints).toBe(1);
    expect(second.state.interludePoints).toBe(2);
    expect(second.state.errandsTakenThisInterlude).toBe(2);
  });

  it('rejects a beyond-first errand when no IP remains to pay its IP cost', () => {
    let state = freshInterlude(3);
    state = executeInterludeAction(state, { action: 'train' }).state;
    state = executeInterludeAction(state, { action: 'train' }).state;
    state = executeInterludeAction(state, { action: 'train' }).state; // 0 IP left
    const first = executeErrand(state, { errand: 'learning_from_mentor' }); // first errand: 0 IP
    expect(first.ipSpent).toBe(0);
    expect(() => executeErrand(first.state, { errand: 'treat_own_injury' })).toThrow(
      /Interlude Point/i,
    );
  });

  it('resolves errands by rulebook display name ("Learning from a Mentor")', () => {
    const result = executeErrand(freshInterlude(2), { errand: 'Learning from a Mentor' });
    expect(result.errand).toBe('learning_from_mentor');
  });

  it('Infirmary: treats the user\'s own injury as an errand action (1 EP)', () => {
    const result = executeErrand(freshInterlude(2), {
      errand: 'treat_own_injury',
      injury: { injuryId: 'inj-7', injuryType: 'muscle' },
    });
    expect(result.epSpent).toBe(1);
    expect(result.deltas.healedInjury).toEqual({ injuryId: 'inj-7', injuryType: 'muscle' });
    expect(result.logEntry).toContain('inj-7');
  });

  it('accepts class/ability errands ("mostly found in classes or other special abilities") at 1 EP', () => {
    const result = executeErrand(freshInterlude(2), { errand: 'create_ingot' });
    expect(result.errand).toBe('create_ingot');
    expect(result.epSpent).toBe(1);
    expect(result.state.errandPoints).toBe(1);
  });

  it('rejects an empty errand id', () => {
    expect(() => executeErrand(freshInterlude(2), { errand: '   ' })).toThrow(/errand/i);
  });

  it('never mutates the input state', () => {
    const state = freshInterlude(2);
    const snapshot = JSON.stringify(state);
    executeErrand(state, { errand: 'learning_from_mentor', classTier: 2 });
    expect(JSON.stringify(state)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Catalog cross-checks (committed runtime catalog)
// ---------------------------------------------------------------------------

describe('catalog cross-checks', () => {
  it('Trapper is a Tier 2 class requiring "Ranger mastered" (the Gather Trapper bonus)', () => {
    const trapper = findLyrianClass('trapper');
    expect(trapper).toBeDefined();
    expect(trapper?.tier).toBe(2);
    expect(trapper?.requirements).toBe('Ranger mastered');
  });

  it('the decoded rulebook lore entries carry the errand + infirmary canon', () => {
    const catalog = getLyrianCatalog();
    const errands = catalog.lore.find((lore) => lore.id === 'rulebook-errands');
    expect(errands?.body).toContain(
      'you gain 1 Errand Point (EP) whenever you gain an Interlude Point',
    );
    const infirmary = catalog.lore.find((lore) => lore.id === 'rulebook-infirmary');
    expect(infirmary?.body).toContain('treat their own injury as an errand action');
  });
});

// ---------------------------------------------------------------------------
// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/engine/lyrian/housing.test.ts).
// ---------------------------------------------------------------------------

const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

wikiDescribe('verbatim canon — rulebook-0.13.3.md (Interlude L964-1018, Recover L942, Infirmary L1440-1444)', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!wikiAvailable) return;
  const raw = readFileSync(RULEBOOK_PATH, 'utf8');
  const lines = raw.split('\n');
  const findLine = (needle: string): string =>
    normalize(lines.find((line) => line.includes(needle)) ?? '');

  it('pins the IP grant guide rows (L968-978)', () => {
    expect(findLine('0 Interlude Points')).toContain(
      'No break before the next segment of adventure. Not much occurred in the adventure.',
    );
    expect(findLine('1 Interlude Point:')).toContain('very short amount of time');
    expect(findLine('1 Interlude Point:')).toContain('short length adventure');
    expect(findLine('2 Interlude Points:')).toContain('medium amount of time');
    expect(findLine('3 Interlude Points:')).toContain('long period of time');
    expect(findLine('give more or less interlude points')).toContain('at their discretion');
  });

  it('pins the no-carry-over + GM-disallowance note (L982)', () => {
    const line = findLine('do not carry over between interludes');
    expect(line).toContain(
      'Interlude points do not carry over between interludes and are lost at the start of the next arc.',
    );
    expect(line).toContain('The GM may disallow some interlude actions');
  });

  it('pins all 14 Basic Interlude Action entries (L984-1010)', () => {
    expect(findLine('Appraise Item:')).toContain('1 IP');
    expect(findLine('Appraise Item:')).toContain('up to two items');
    expect(findLine('Appraise Item:')).toContain(
      'You cannot appraise the same item twice in a single IP use.',
    );
    expect(findLine('Class action:')).toContain(
      'an ability that costs an interlude point',
    );
    expect(findLine('Crafting: 1 IP')).toContain('You craft an item');
    expect(findLine('Gather: Gain 600 units')).toContain('you gain double the amount');
    expect(findLine('Gather: Gain 600 units')).toContain(
      'tier 1.5 material (tamahagane or maple)',
    );
    expect(findLine('Gather: Gain 600 units')).toContain(
      'mastered Trapper, this bonus applies to gathering Food or Junk units',
    );
    expect(findLine('Heal Injury: 1 IP')).toContain(
      '+5 medical skill points and a medical/surgery kit',
    );
    expect(findLine('Investigate: You spend the interlude action')).toContain(
      'if there is a lead to be found, you will find it',
    );
    expect(findLine('Job: 1 IP')).toContain('You gain money through working at a job.');
    expect(findLine('Base: 300 Clim')).toContain('Base: 300 Clim');
    expect(findLine('Artisan Mastery:')).toContain(
      'at least 1 crafting class mastered, you gain an additional 300 Clim (Does not stack)',
    );
    expect(findLine('Learn Class:')).toContain('1 IP + 100 EXP Per Class Tier');
    expect(findLine('Mentor Class: 1 IP')).toContain('Must have class mastery');
    expect(findLine('Mentor Class: 1 IP')).toContain(
      'The student must still spend an EP and the required EXP, and must do so immediately when taking this action.',
    );
    expect(findLine('Open Shop: 1 IP')).toContain('Negotiation, Intimidation or Deception');
    expect(findLine('Recover: 1 IP')).toContain('You recover from an injury.');
    expect(findLine('Research: You spend the interlude action')).toContain(
      'treat the relevant skill roll as if you had rolled a 20',
    );
    expect(findLine('Rest: You relax and recuperate')).toContain(
      'an additional 20% HP and Mana as temporary HP and Mana. Does not stack.',
    );
    expect(findLine('Train: You spend your time training')).toContain('You gain 25 exp.');
  });

  it('pins the errand rules + Learning from a Mentor (L1012-1018)', () => {
    expect(findLine('Errands are actions that cost 0 IP')).toContain(
      'errands beyond the first on each Interlude Phase costs 1 IP',
    );
    expect(findLine('Errands are actions that cost 0 IP')).toContain(
      'you gain 1 Errand Point (EP) whenever you gain an Interlude Point',
    );
    expect(findLine('The only basic errand action')).toContain(
      'mostly found in classes or other special abilities',
    );
    expect(findLine('Learning from a Mentor:')).toContain(
      'willing teacher that has a class mastered and has an IP to spend on teaching you',
    );
    expect(findLine('Learning from a Mentor:')).toContain('You must still pay EXP as normal');
  });

  it('pins the Recover/injury cross-reference (L942)', () => {
    expect(findLine('A single injury is removed')).toContain(
      'removed by taking a Recover Action during the Interlude Phase',
    );
  });

  it('pins the Infirmary errand facility (L1436, L1440-1444)', () => {
    expect(findLine('Can heal injuries for EP')).toContain(
      'Infirmary (Can heal injuries for EP)',
    );
    expect(findLine('treat their own injury as an errand action')).toContain(
      'Allows the user to treat their own injury as an errand action',
    );
  });

  it('pins the errand-ability costs in the class ability sheet ("Cost: Errand" + the Errand keyword)', () => {
    const sheetPath = join(WIKI_EXTRACTED_DIR, 'sheet-abilities-0.13.3.md');
    expect(existsSync(sheetPath)).toBe(true);
    const sheet = readFileSync(sheetPath, 'utf8');
    expect(sheet).toContain('Cost: Errand');
    expect(sheet).toContain('| Errand |');
  });
});