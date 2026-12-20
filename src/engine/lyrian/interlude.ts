/**
 * LYRIAN CHRONICLES v0.13.3 — INTERLUDE PHASE ENGINE (P10.1)
 *
 * Pure rules encoding for the Interlude Phase: the IP/EP lifecycle
 * (startInterlude / endInterlude), the 14 Basic Interlude Actions
 * (executeInterludeAction) and Errands (executeErrand). "LLM describes,
 * engine validates" — nothing here touches the database or engine state;
 * every transition returns a new state object and never mutates its input.
 * MCP tool wiring (interlude-manage.ts) happens later in Phase 10.
 *
 * Canon (rulebook-0.13.3.md § "Interlude", L964-1018; the Recover/Injury
 * cross-reference L942; the Infirmary facility L1436/L1440-1444. Decoded
 * rulebook.json lore entries rulebook-interlude-system,
 * rulebook-interlude-actions, rulebook-errands and rulebook-infirmary
 * carry the same text):
 *
 * - Interlude System (L966-978): "Interlude is the time between
 *   adventures. Players are given interlude points by the GM." + the
 *   0/1/2/3 grant guide (encoded verbatim in LYRIAN_INTERLUDE_IP_GUIDE) +
 *   "The GM can choose to give more or less interlude points at their
 *   discretion." — so the engine validates int >= 0 with NO cap.
 * - IP/EP lockstep (L1014): "Errands are actions that cost 0 IP, however
 *   errands beyond the first on each Interlude Phase costs 1 IP.
 *   Essentially, you gain 1 Errand Point (EP) whenever you gain an
 *   Interlude Point." → startInterlude grants epGranted = ipGranted.
 * - No carry-over (L982): "Interlude points do not carry over between
 *   interludes and are lost at the start of the next arc." → endInterlude
 *   discards unspent IP. EP has NO verbatim clearing sentence of its own;
 *   it is discarded together with the IP it mirrors (errands are a
 *   per-phase economy — "errands beyond the first on each Interlude
 *   Phase"), documented as a design call.
 * - The 14 Basic Interlude Actions (L984-1010), verbatim costs/effects in
 *   LYRIAN_INTERLUDE_ACTIONS. Shared gate: the interlude must be active
 *   and the actor must hold the IP ("During the interlude players may use
 *   their Interlude Points on actions."). Learn Class is the only action
 *   with a stated surcharge ("1 IP + 100 EXP Per Class Tier"); Class
 *   action follows the ability's own IP cost ("an ability that costs an
 *   interlude point") and defaults to 1.
 * - Errands (L1012-1018): 1 EP each; the first errand of an interlude
 *   phase costs 0 IP, "errands beyond the first on each Interlude Phase
 *   costs 1 IP". "Errands are mostly found in classes or other special
 *   abilities. The only basic errand action is the following: Learning
 *   from a Mentor" — the engine resolves the rulebook-named errands
 *   (learning_from_mentor + the Infirmary's "treat their own injury as an
 *   errand action", L1444; "Can heal injuries for EP", L1436) and passes
 *   caller-declared class/ability errands through at the same 1 EP cost.
 * - Recover/injury cross-reference (L942): "A single injury is removed by
 *   taking a Recover Action during the Interlude Phase."
 *
 * Design notes (rulebook silent or task-level):
 * - EXP sufficiency is caller-side: the interlude state holds the IP/EP
 *   pools only; learn_class / learning_from_mentor REPORT the EXP cost as
 *   a negative expDelta for the caller to apply (the P4.2 progression
 *   service remains the EXP/requirements authority for actual class
 *   unlocks — Mentor Class canon: "The student must still spend an EP and
 *   the required EXP, and must do so immediately when taking this
 *   action").
 * - Mentor Class student obligation is reported on the result as
 *   studentObligation — the student is a DIFFERENT actor, so the engine
 *   cannot deduct their EP/IP from the mentor's state here.
 * - Gather's tier 1.5 rule ("half of what you gather can be the tier 1.5
 *   material (tamahagane or maple)") is a QUALITY upgrade, not a 1.5x
 *   quantity multiplier: the engine reports the eligible half
 *   (tierOneHalfUnits) and the caller realizes the material split.
 *   Trapper (Tier 2, "Ranger mastered") extends the full mastery bonus
 *   package to Food/Junk gathering ("If you have mastered Trapper, this
 *   bonus applies to gathering Food or Junk units") — the rulebook names
 *   no T1 gathering class for those activities, so trapper mastery
 *   counts as tier1+tier2 mastery for them.
 * - Rest's "an additional 20% HP and Mana as temporary HP and Mana. Does
 *   not stack." is computed from the caller-provided max pools (round
 *   down, general rule L23); same-name non-stacking lives in the
 *   caller's temp HP application (rules-math rule 3).
 * - "The GM may disallow some interlude actions or reduce their
 *   effectiveness depending on where the interlude takes place" (L982)
 *   — caller-side; the engine validates the action itself.
 * - End-interlude EP clearing is a design call (see above): the rulebook
 *   names IP only ("lost at the start of the next arc"), but EP is
 *   granted per IP and errands are per-phase, so the engine discards
 *   both and reports the discarded totals.
 */

import { halve, roundDown } from './rules-math.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "During the interlude players may use their Interlude Points on actions." (L982). */
export const INTERLUDE_ACTION_IP_COST = 1;

/** "Essentially, you gain 1 Errand Point (EP) whenever you gain an Interlude Point." (L1014). */
export const EP_PER_IP = 1;

/** "Learn Class: 1 IP + 100 EXP Per Class Tier" (L998). */
export const LEARN_CLASS_EXP_PER_TIER = 100;

/** "Gather: Gain 600 units of basic material related to the activity you are doing." (L990). */
export const GATHER_BASE_UNITS = 600;

/** "Job: ... Base: 300 Clim" (L996-997). */
export const JOB_BASE_CLIM = 300;

/** "Artisan Mastery: If you have at least 1 crafting class mastered, you gain an additional 300 Clim (Does not stack)." (L997). */
export const JOB_ARTISAN_MASTERY_CLIM = 300;

/** "Train: You spend your time training and improving your skills. You gain 25 exp." (L1010). */
export const TRAIN_EXP_GAIN = 25;

/** "Rest: ... you start with an additional 20% HP and Mana as temporary HP and Mana." (L1008). */
export const REST_TEMP_BONUS_PERCENT = 20;

/** "Research: ... you may treat the relevant skill roll as if you had rolled a 20." (L1006). */
export const RESEARCH_AUTO_ROLL = 20;

/** "Appraise Item: 1 IP: You appraise up to two items..." (L984). */
export const APPRAISE_MAX_ITEMS = 2;

/** "Heal Injury: ... alternatively you can have +5 medical skill points and a medical/surgery kit." (L992). */
export const HEAL_INJURY_MEDICAL_SKILL_MIN = 5;

/** "The student must still spend an EP and the required EXP..." (Mentor Class, L1000). */
export const MENTOR_STUDENT_EP_COST = 1;

// ---------------------------------------------------------------------------
// The IP grant guide (L968-978), verbatim
// ---------------------------------------------------------------------------

export interface LyrianInterludeIpGuideRow {
  interludePoints: number;
  guide: string;
}

export const LYRIAN_INTERLUDE_IP_GUIDE: readonly LyrianInterludeIpGuideRow[] = [
  {
    interludePoints: 0,
    guide:
      '0 Interlude Points: No break before the next segment of adventure. ' +
      'Not much occurred in the adventure.',
  },
  {
    interludePoints: 1,
    guide:
      '1 Interlude Point: A very short amount of time before the next segment of the adventure ' +
      'measured in days. When the party completes a short length adventure.',
  },
  {
    interludePoints: 2,
    guide:
      '2 Interlude Points: A medium amount of time before the next segment of the adventure ' +
      'measured in weeks. When the party completes a medium length adventure.',
  },
  {
    interludePoints: 3,
    guide:
      '3 Interlude Points: A long period of time before the next segment of adventure measured in ' +
      'months. When a party completes a long length adventure.',
  },
];

/** "The GM can choose to give more or less interlude points at their discretion." (L978). */
export const LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION =
  'The GM can choose to give more or less interlude points at their discretion.';

// ---------------------------------------------------------------------------
// The 14 Basic Interlude Actions (L984-1010), verbatim
// ---------------------------------------------------------------------------

export type LyrianInterludeActionId =
  | 'appraise_item'
  | 'class_action'
  | 'crafting'
  | 'gather'
  | 'heal_injury'
  | 'investigate'
  | 'job'
  | 'learn_class'
  | 'mentor_class'
  | 'open_shop'
  | 'recover'
  | 'research'
  | 'rest'
  | 'train';

export interface LyrianInterludeActionDefinition {
  id: LyrianInterludeActionId;
  /** Rulebook display name. */
  name: string;
  /** Interlude Points spent by the action (Class action follows the ability's own cost). */
  ipCost: number;
  /** Verbatim rulebook text (single-spaced). */
  canon: string;
}

export const LYRIAN_INTERLUDE_ACTIONS: readonly LyrianInterludeActionDefinition[] = [
  {
    id: 'appraise_item',
    name: 'Appraise Item',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Appraise Item: 1 IP: You appraise up to two items by using various tests to find out its ' +
      'properties. You may always use Appraise for this, though depending on the material or ' +
      'equipment other checks such as magic, survival, blacksmithing etc could also work. You may ' +
      'still receive partial identification on a failure. You cannot appraise the same item twice ' +
      'in a single IP use.',
  },
  {
    id: 'class_action',
    name: 'Class action',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Class action: If you possess a class with an ability that costs an interlude point, you may ' +
      'do so here.',
  },
  {
    id: 'crafting',
    name: 'Crafting',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon: 'Crafting: 1 IP: You craft an item. (see Artisan Classes and Crafting)',
  },
  {
    id: 'gather',
    name: 'Gather',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Gather: Gain 600 units of basic material related to the activity you are doing. If you have ' +
      'the tier 1 gathering class related to the activity mastered, you gain double the amount. If ' +
      'you have the tier 2 gathering class mastered, half of what you gather can be the tier 1.5 ' +
      'material (tamahagane or maple). If you have mastered Trapper, this bonus applies to ' +
      'gathering Food or Junk units.',
  },
  {
    id: 'heal_injury',
    name: 'Heal Injury',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Heal Injury: 1 IP: Must have an ability that can heal others in combat or for encounter ' +
      "conclusion (including human racial), alternatively you can have +5 medical skill points and " +
      "a medical/surgery kit. You use your abilities, healing one of another character's injuries.",
  },
  {
    id: 'investigate',
    name: 'Investigate',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Investigate: You spend the interlude action investigating a topic, person or organization, ' +
      'such as Red Halo, in depth. Where the research action is more finding information in books ' +
      'or similar methods, the investigate action is closer to a detective doing fieldwork. When ' +
      'taking this action, if there is a lead to be found, you will find it. Additional rolls may ' +
      'still be required afterwards.',
  },
  {
    id: 'job',
    name: 'Job',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Job: 1 IP: You gain money through working at a job. Base: 300 Clim. Artisan Mastery: If you ' +
      'have at least 1 crafting class mastered, you gain an additional 300 Clim (Does not stack).',
  },
  {
    id: 'learn_class',
    name: 'Learn Class',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon: 'Learn Class: 1 IP + 100 EXP Per Class Tier: You learn a new class.',
  },
  {
    id: 'mentor_class',
    name: 'Mentor Class',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Mentor Class: 1 IP: Must have class mastery. You teach a person the ins and outs of your ' +
      'mastered class, allowing them to learn a class without spending IP. The student must still ' +
      'spend an EP and the required EXP, and must do so immediately when taking this action.',
  },
  {
    id: 'open_shop',
    name: 'Open Shop',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Open Shop: 1 IP: You attempt to sell your wares. Difficulty depends on location and your ' +
      'Negotiation, Intimidation or Deception.',
  },
  {
    id: 'recover',
    name: 'Recover',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon: 'Recover: 1 IP: You recover from an injury.',
  },
  {
    id: 'research',
    name: 'Research',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Research: You spend the interlude action researching a topic, such as the history of ' +
      'Westria, in depth, using whatever resources you have available to you. Instead of making a ' +
      'roll, you may treat the relevant skill roll as if you had rolled a 20.',
  },
  {
    id: 'rest',
    name: 'Rest',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Rest: You relax and recuperate from your adventures, making sure you\'re fully rested for ' +
      'the next one. When the next adventure starts, you start with an additional 20% HP and Mana ' +
      'as temporary HP and Mana. Does not stack.',
  },
  {
    id: 'train',
    name: 'Train',
    ipCost: INTERLUDE_ACTION_IP_COST,
    canon:
      'Train: You spend your time training and improving your skills. You gain 25 exp.',
  },
];

// ---------------------------------------------------------------------------
// Errands (L1012-1018 + the Infirmary facility L1436/L1440-1444)
// ---------------------------------------------------------------------------

export type LyrianInterludeErrandId = 'learning_from_mentor' | 'treat_own_injury';

export interface LyrianInterludeErrandDefinition {
  id: LyrianInterludeErrandId;
  name: string;
  /** Verbatim rulebook text (single-spaced). */
  canon: string;
}

export const LYRIAN_BASIC_ERRANDS: readonly LyrianInterludeErrandDefinition[] = [
  {
    id: 'learning_from_mentor',
    name: 'Learning from a Mentor',
    canon:
      'Learning from a Mentor: If you have a willing teacher that has a class mastered and has an ' +
      'IP to spend on teaching you, you may use your errand action to learn that class. You must ' +
      'still pay EXP as normal.',
  },
  {
    id: 'treat_own_injury',
    name: 'Treat Own Injury (Infirmary)',
    canon:
      'Infirmary: Effect: Allows the user to treat their own injury as an errand action. ' +
      '(Uses: 2/4/6; facility list: "Infirmary (Can heal injuries for EP)")',
  },
];

// ---------------------------------------------------------------------------
// State & results (pure immutable updates)
// ---------------------------------------------------------------------------

export interface LyrianInterludeState {
  actorId: string;
  /** True while the interlude phase is open (startInterlude → endInterlude). */
  active: boolean;
  interludePoints: number;
  errandPoints: number;
  /** Provenance of the current grant ("1 EP whenever you gain an IP", L1014). */
  ipGranted: number;
  epGranted: number;
  /** "errands beyond the first on each Interlude Phase costs 1 IP" (L1014). */
  errandsTakenThisInterlude: number;
  log: string[];
}

export interface LyrianInterludeInjuryEcho {
  injuryId: string;
  injuryType?: string;
  injuryName?: string;
}

export interface LyrianInterludeDeltas {
  /** Job: 300 Clim (+300 with ≥1 crafting class mastered). */
  climDelta: number;
  /** Train: +25. Learn Class / Learning from a Mentor: -100 × class tier. */
  expDelta: number;
  /** Rest: roundDown(max × 20%). */
  tempHpBonus: number;
  tempManaBonus: number;
  /** Gather: units of basic material gained (600, doubled with T1 mastery). */
  gatheredUnits: number;
  /** Gather with T2 mastery: the half eligible to be tier 1.5 material. */
  tierOneHalfUnits: number;
  /** Heal Injury / Recover / Infirmary errand: the injury healed or removed. */
  healedInjury: LyrianInterludeInjuryEcho | null;
  /** Research: "treat the relevant skill roll as if you had rolled a 20". */
  autoRoll: number | null;
}

export interface LyrianInterludeActionResult {
  /** Updated interlude state (never a mutation of the input). */
  state: LyrianInterludeState;
  kind: 'interlude_action' | 'errand';
  action: LyrianInterludeActionId | null;
  /** Resolved errand id (registry id, or the caller-declared class errand). */
  errand: string | null;
  ipSpent: number;
  epSpent: number;
  deltas: LyrianInterludeDeltas;
  /** Mentor Class only: what the student must spend immediately (1 EP + required EXP). */
  studentObligation: { errandPoints: number; expCost: number | null } | null;
  logEntry: string;
}

export interface LyrianInterludeEndResult {
  state: LyrianInterludeState;
  discarded: { interludePoints: number; errandPoints: number };
  logEntry: string;
}

export interface LyrianInterludeActionInput {
  action: LyrianInterludeActionId;
  /** Appraise Item: the items being appraised ("up to two items"). */
  items?: string[];
  /** Class action: the ability's own IP cost ("an ability that costs an interlude point"). */
  ipCost?: number;
  abilityName?: string;
  /** Crafting: the item being crafted (the session itself is the P10.2 engine). */
  itemName?: string;
  /** Gather: the activity ("Food"/"Junk" engage the Trapper bonus). */
  activity?: string;
  tier1GatheringMastered?: boolean;
  tier2GatheringMastered?: boolean;
  trapperMastered?: boolean;
  /** Heal Injury: heal-others ability (combat/encounter conclusion, incl. human racial) OR medical path. */
  canHealOthersInCombatOrConclusion?: boolean;
  medicalSkillPoints?: number;
  hasMedicalOrSurgeryKit?: boolean;
  injury?: LyrianInterludeInjuryEcho;
  /** Investigate / Research: the topic being investigated/researched. */
  topic?: string;
  /** Job: crafting classes mastered (≥1 → +300 Clim, does not stack). */
  craftingClassesMastered?: number;
  /** Learn Class / Mentor Class: the class being learned/taught. */
  classId?: string;
  classTier?: number;
  /** Mentor Class: the student being taught. */
  studentActorId?: string;
  /** Mentor Class: "Must have class mastery" (caller attests; false rejects). */
  hasClassMastery?: boolean;
  /** Open Shop: location + the sales skill rolled by the caller. */
  location?: string;
  salesSkill?: 'negotiation' | 'intimidation' | 'deception';
  /** Rest: the character's max pools (+20% temp HP/Mana is computed from these). */
  maxHp?: number;
  maxMana?: number;
}

export interface LyrianInterludeErrandInput {
  /** Errand id or rulebook display name ("Learning from a Mentor"); class/ability errands pass through. */
  errand: string;
  /** Learning from a Mentor: the class tier being learned (EXP = 100 × tier). */
  classTier?: number;
  /** Infirmary errand: the injury being treated. */
  injury?: LyrianInterludeInjuryEcho;
}

const emptyDeltas = (): LyrianInterludeDeltas => ({
  climDelta: 0,
  expDelta: 0,
  tempHpBonus: 0,
  tempManaBonus: 0,
  gatheredUnits: 0,
  tierOneHalfUnits: 0,
  healedInjury: null,
  autoRoll: null,
});

const validateClassTier = (tier: number | undefined, action: string): number => {
  if (tier === undefined || !Number.isInteger(tier) || tier < 1 || tier > 3) {
    throw new Error(
      `${action}: "1 IP + 100 EXP Per Class Tier" — a classTier of 1-3 is required (got ${tier}).`,
    );
  }
  return tier;
};

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Opens an interlude phase for the actor: grants `ipGranted` Interlude
 * Points AND matching Errand Points ("you gain 1 Errand Point (EP)
 * whenever you gain an Interlude Point", L1014). The 0-3 guide is advisory
 * only — "The GM can choose to give more or less interlude points at
 * their discretion" (L978).
 */
export function startInterlude(
  actorId: string,
  input: { ipGranted: number },
): LyrianInterludeState {
  if (!actorId || !actorId.trim()) {
    throw new Error('Interlude start is missing an actor id.');
  }
  if (!Number.isInteger(input.ipGranted) || input.ipGranted < 0) {
    throw new Error(
      `Interlude grant for '${actorId}' needs an integer Interlude Point count of at least 0 ` +
        `("The GM can choose to give more or less interlude points at their discretion.").`,
    );
  }
  const logEntry =
    `${actorId}: interlude begins — ${input.ipGranted} Interlude Point(s) granted ` +
    `(+${input.ipGranted} Errand Point(s); "you gain 1 Errand Point (EP) whenever you gain an ` +
    `Interlude Point").`;
  return {
    actorId,
    active: true,
    interludePoints: input.ipGranted,
    errandPoints: input.ipGranted,
    ipGranted: input.ipGranted,
    epGranted: input.ipGranted,
    errandsTakenThisInterlude: 0,
    log: [logEntry],
  };
}

/**
 * Closes the interlude phase: unspent points are lost ("Interlude points
 * do not carry over between interludes and are lost at the start of the
 * next arc.", L982). EP has no verbatim clearing sentence — it is
 * discarded together with the IP it mirrors (design call, module header).
 */
export function endInterlude(state: LyrianInterludeState): LyrianInterludeEndResult {
  if (!state.active) {
    throw new Error(`No active interlude to end for '${state.actorId}'.`);
  }
  const discarded = {
    interludePoints: state.interludePoints,
    errandPoints: state.errandPoints,
  };
  const logEntry =
    `${state.actorId}: interlude ends — ${discarded.interludePoints} Interlude Point(s) + ` +
    `${discarded.errandPoints} Errand Point(s) discarded ("Interlude points do not carry over ` +
    `between interludes and are lost at the start of the next arc.").`;
  return {
    state: {
      ...state,
      active: false,
      interludePoints: 0,
      errandPoints: 0,
      log: [...state.log, logEntry],
    },
    discarded,
    logEntry,
  };
}

// ---------------------------------------------------------------------------
// The 14 Basic Interlude Actions
// ---------------------------------------------------------------------------

export function executeInterludeAction(
  state: LyrianInterludeState,
  input: LyrianInterludeActionInput,
): LyrianInterludeActionResult {
  if (!state.active) {
    throw new Error(
      `Interlude action '${input.action}' requires an active interlude for '${state.actorId}'.`,
    );
  }
  const definition = LYRIAN_INTERLUDE_ACTIONS.find((action) => action.id === input.action);
  if (!definition) {
    throw new Error(
      `Unknown interlude action '${input.action}' (expected one of: ` +
        `${LYRIAN_INTERLUDE_ACTIONS.map((action) => action.id).join(', ')}).`,
    );
  }
  // Class action follows the ability's own IP cost ("an ability that costs
  // an interlude point"); every other action costs the rulebook's 1 IP.
  const ipCost =
    input.action === 'class_action' && input.ipCost !== undefined
      ? input.ipCost
      : definition.ipCost;
  if (!Number.isInteger(ipCost) || ipCost < 1) {
    throw new Error(
      `Interlude action '${definition.name}' needs an integer IP cost of at least 1 (got ${input.ipCost}).`,
    );
  }
  if (state.interludePoints < ipCost) {
    throw new Error(
      `Interlude action '${definition.name}' costs ${ipCost} Interlude Point(s) — ` +
        `'${state.actorId}' has ${state.interludePoints} IP.`,
    );
  }

  const deltas = emptyDeltas();
  let studentObligation: LyrianInterludeActionResult['studentObligation'] = null;
  const effectParts: string[] = [];

  switch (input.action) {
    case 'appraise_item': {
      const items = input.items ?? [];
      if (items.length > APPRAISE_MAX_ITEMS) {
        throw new Error(
          `Appraise Item covers "up to two items" per IP use — ${items.length} given.`,
        );
      }
      const seen = new Set<string>();
      for (const item of items) {
        if (seen.has(item)) {
          throw new Error(
            `Appraise Item: "You cannot appraise the same item twice in a single IP use" ` +
              `('${item}' repeated).`,
          );
        }
        seen.add(item);
      }
      effectParts.push(
        items.length > 0
          ? `appraises ${items.join(', ')} (up to two items; partial identification possible on a failure)`
          : 'appraises items (Appraise always usable; partial identification possible on a failure)',
      );
      break;
    }
    case 'class_action': {
      effectParts.push(
        input.abilityName
          ? `performs class ability '${input.abilityName}' (an ability that costs an interlude point)`
          : 'performs a class ability that costs an interlude point',
      );
      break;
    }
    case 'crafting': {
      effectParts.push(
        input.itemName
          ? `initiates crafting of '${input.itemName}' (the crafting session is the P10.2 engine)`
          : 'initiates a craft (see Artisan Classes and Crafting)',
      );
      break;
    }
    case 'gather': {
      const activity = (input.activity ?? '').trim().toLowerCase();
      const foodOrJunk = activity === 'food' || activity === 'junk';
      // "If you have mastered Trapper, this bonus applies to gathering Food or Junk units."
      const tier1 =
        Boolean(input.tier1GatheringMastered) || (Boolean(input.trapperMastered) && foodOrJunk);
      const tier2 =
        Boolean(input.tier2GatheringMastered) || (Boolean(input.trapperMastered) && foodOrJunk);
      let units = GATHER_BASE_UNITS;
      // "If you have the tier 1 gathering class related to the activity mastered, you gain double the amount."
      if (tier1) {
        units *= 2;
      }
      deltas.gatheredUnits = units;
      // "If you have the tier 2 gathering class mastered, half of what you gather can be the tier 1.5 material."
      if (tier2) {
        deltas.tierOneHalfUnits = halve(units);
      }
      effectParts.push(
        `gains ${units} units of basic material` +
          (deltas.tierOneHalfUnits > 0
            ? ` (${deltas.tierOneHalfUnits} may be tier 1.5 material — tamahagane or maple)`
            : '') +
          (activity ? ` from ${input.activity}` : ''),
      );
      break;
    }
    case 'heal_injury': {
      const medicalPath =
        (input.medicalSkillPoints ?? 0) >= HEAL_INJURY_MEDICAL_SKILL_MIN &&
        Boolean(input.hasMedicalOrSurgeryKit);
      if (!input.canHealOthersInCombatOrConclusion && !medicalPath) {
        throw new Error(
          `Heal Injury: "Must have an ability that can heal others in combat or for encounter ` +
            `conclusion (including human racial), alternatively you can have +5 medical skill ` +
            `points and a medical/surgery kit."`,
        );
      }
      deltas.healedInjury = input.injury ? { ...input.injury } : null;
      effectParts.push(
        `heals one of another character's injuries` +
          (input.injury ? ` (${input.injury.injuryId})` : '') +
          (input.canHealOthersInCombatOrConclusion
            ? ' via a heal-others ability'
            : ' via Medicine + medical/surgery kit'),
      );
      break;
    }
    case 'investigate': {
      effectParts.push(
        `investigates ${input.topic ?? 'a topic, person or organization'} in depth ` +
          `("if there is a lead to be found, you will find it")`,
      );
      break;
    }
    case 'job': {
      const artisan = (input.craftingClassesMastered ?? 0) >= 1;
      deltas.climDelta = JOB_BASE_CLIM + (artisan ? JOB_ARTISAN_MASTERY_CLIM : 0);
      effectParts.push(
        `works a job for ${deltas.climDelta} Clim` +
          (artisan
            ? ' (base 300 + 300 artisan mastery — does not stack)'
            : ' (base 300 Clim)'),
      );
      break;
    }
    case 'learn_class': {
      const tier = validateClassTier(input.classTier, 'Learn Class');
      deltas.expDelta = -(LEARN_CLASS_EXP_PER_TIER * tier);
      effectParts.push(
        `learns a new class${input.classId ? ` (${input.classId})` : ''} for ` +
          `${LEARN_CLASS_EXP_PER_TIER * tier} EXP (tier ${tier})`,
      );
      break;
    }
    case 'mentor_class': {
      if (input.hasClassMastery === false) {
        throw new Error(
          `Mentor Class: "Must have class mastery" — '${state.actorId}' teaches no mastered class.`,
        );
      }
      const tier =
        input.classTier === undefined
          ? undefined
          : validateClassTier(input.classTier, 'Mentor Class');
      studentObligation = {
        errandPoints: MENTOR_STUDENT_EP_COST,
        expCost: tier === undefined ? null : LEARN_CLASS_EXP_PER_TIER * tier,
      };
      effectParts.push(
        `teaches a student${input.studentActorId ? ` (${input.studentActorId})` : ''} a mastered ` +
          `class — "The student must still spend an EP and the required EXP, and must do so ` +
          `immediately"` +
          (studentObligation.expCost !== null
            ? ` (${studentObligation.expCost} EXP, tier ${tier})`
            : ''),
      );
      break;
    }
    case 'open_shop': {
      effectParts.push(
        `opens shop${input.location ? ` in ${input.location}` : ''}` +
          (input.salesSkill
            ? ` (difficulty via ${input.salesSkill})`
            : ' (Negotiation, Intimidation or Deception)'),
      );
      break;
    }
    case 'recover': {
      deltas.healedInjury = input.injury ? { ...input.injury } : null;
      effectParts.push(
        `recovers from an injury ("A single injury is removed by taking a Recover Action during ` +
          `the Interlude Phase.")` + (input.injury ? ` (${input.injury.injuryId})` : ''),
      );
      break;
    }
    case 'research': {
      deltas.autoRoll = RESEARCH_AUTO_ROLL;
      effectParts.push(
        `researches ${input.topic ?? 'a topic'} in depth — "you may treat the relevant skill roll ` +
          `as if you had rolled a 20"`,
      );
      break;
    }
    case 'rest': {
      const maxHp = input.maxHp ?? 0;
      const maxMana = input.maxMana ?? 0;
      if (
        !Number.isInteger(maxHp) ||
        !Number.isInteger(maxMana) ||
        maxHp < 0 ||
        maxMana < 0
      ) {
        throw new Error(
          `Rest computes the +20% temporary HP/Mana from the character's max pools — maxHp/maxMana ` +
            `must be non-negative integers.`,
        );
      }
      deltas.tempHpBonus = roundDown((maxHp * REST_TEMP_BONUS_PERCENT) / 100);
      deltas.tempManaBonus = roundDown((maxMana * REST_TEMP_BONUS_PERCENT) / 100);
      effectParts.push(
        `rests — starts the next adventure with +${deltas.tempHpBonus} temporary HP and ` +
          `+${deltas.tempManaBonus} temporary Mana ("an additional 20% HP and Mana as temporary ` +
          `HP and Mana. Does not stack.")`,
      );
      break;
    }
    case 'train': {
      deltas.expDelta = TRAIN_EXP_GAIN;
      effectParts.push(`trains and improves skills ("You gain 25 exp.")`);
      break;
    }
  }

  const logEntry =
    `${state.actorId}: ${definition.name} (${ipCost} IP) — ${effectParts.join('; ')}.`;
  return {
    state: {
      ...state,
      interludePoints: state.interludePoints - ipCost,
      log: [...state.log, logEntry],
    },
    kind: 'interlude_action',
    action: input.action,
    errand: null,
    ipSpent: ipCost,
    epSpent: 0,
    deltas,
    studentObligation,
    logEntry,
  };
}

// ---------------------------------------------------------------------------
// Errands
// ---------------------------------------------------------------------------

export function executeErrand(
  state: LyrianInterludeState,
  input: LyrianInterludeErrandInput,
): LyrianInterludeActionResult {
  if (!state.active) {
    throw new Error(
      `Errands require an active interlude for '${state.actorId}'.`,
    );
  }
  const rawErrand = (input.errand ?? '').trim();
  if (!rawErrand) {
    throw new Error('Errand is missing an errand id or name.');
  }
  const normalized = rawErrand.toLowerCase();
  const definition = LYRIAN_BASIC_ERRANDS.find(
    (errand) => errand.id === normalized || errand.name.toLowerCase() === normalized,
  );
  // Rulebook-named errands resolve to their registry id; everything else is
  // a caller-declared class/ability errand ("mostly found in classes or
  // other special abilities", L1016) and passes through at the same cost.
  const errandId = definition?.id ?? rawErrand;

  if (state.errandPoints < 1) {
    throw new Error(
      `Errand '${errandId}' costs 1 Errand Point — '${state.actorId}' has ` +
        `${state.errandPoints} EP.`,
    );
  }
  // "Errands are actions that cost 0 IP, however errands beyond the first on
  // each Interlude Phase costs 1 IP." (L1014)
  const beyondFirst = state.errandsTakenThisInterlude >= 1;
  const ipCost = beyondFirst ? 1 : 0;
  if (beyondFirst && state.interludePoints < ipCost) {
    throw new Error(
      `Errand '${errandId}' is beyond the first on this Interlude Phase and costs 1 Interlude ` +
        `Point — '${state.actorId}' has ${state.interludePoints} IP.`,
    );
  }

  const deltas = emptyDeltas();
  const effectParts: string[] = [];
  if (definition?.id === 'learning_from_mentor') {
    const tier =
      input.classTier === undefined ? undefined : validateClassTier(input.classTier, 'Learning from a Mentor');
    if (tier !== undefined) {
      deltas.expDelta = -(LEARN_CLASS_EXP_PER_TIER * tier);
    }
    effectParts.push(
      `learns a class from a willing teacher that has a class mastered and an IP to spend on ` +
        `teaching ("You must still pay EXP as normal")` +
        (deltas.expDelta !== 0 ? ` (${Math.abs(deltas.expDelta)} EXP, tier ${tier})` : ''),
    );
  } else if (definition?.id === 'treat_own_injury') {
    deltas.healedInjury = input.injury ? { ...input.injury } : null;
    effectParts.push(
      `treats their own injury as an errand action (Infirmary)` +
        (input.injury ? ` (${input.injury.injuryId})` : ''),
    );
  } else {
    effectParts.push(
      `performs the '${errandId}' errand (errands are "mostly found in classes or other special ` +
        `abilities")`,
    );
  }

  const costText = beyondFirst
    ? '1 EP + 1 IP (beyond the first on this Interlude Phase)'
    : '1 EP';
  const logEntry = `${state.actorId}: errand '${errandId}' (${costText}) — ${effectParts.join('; ')}.`;
  return {
    state: {
      ...state,
      interludePoints: state.interludePoints - ipCost,
      errandPoints: state.errandPoints - 1,
      errandsTakenThisInterlude: state.errandsTakenThisInterlude + 1,
      log: [...state.log, logEntry],
    },
    kind: 'errand',
    action: null,
    errand: errandId,
    ipSpent: ipCost,
    epSpent: 1,
    deltas,
    studentObligation: null,
    logEntry,
  };
}