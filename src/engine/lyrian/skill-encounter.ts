/**
 * LYRIAN CHRONICLES v0.13.3 — SKILL ENCOUNTERS ENGINE (P5.3)
 *
 * Pure state machine for Skill Encounters. "LLM describes, engine
 * validates" — no database, no MCP wiring (P5.4); every action returns a
 * new state object and never mutates its input (P5.2 pattern).
 *
 * Canon (rulebook-0.13.3.md § "Skill Encounters"):
 *
 * - Initiative: "Like in combat encounters, turn order is determined by
 *   initiative ... every participant rolls a 1d4 and adds their initiative
 *   bonus to it" (Combat § Initiative) — "The character or event with the
 *   highest initiative gets to act first." Tie-break: "If a grunt, heroic
 *   enemy and a player character have the same initiative, the player
 *   character gets to act first. If multiple player characters or enemy
 *   bosses have the same initiative, they may decide amongst themselves who
 *   acts first."
 * - Surprise: "All characters who are not surprised gain a +1 to their
 *   initiative. In addition, the character that triggers the event gets
 *   placed at the top of the initiative order."
 * - First Shot: "there is no surprise round if a person makes a move, but
 *   that character does automatically get placed at the top of the
 *   initiative order."
 * - Encounter Start: "After the initiative order has been determined
 *   characters may use Encounter Start abilities. Each character can only
 *   use one Encounter Start ability ... If multiple characters have
 *   Encounter Start abilities that conflict with each other, the character
 *   with the highest initiative goes first."
 * - Events: "Events have HP just like characters, but their HP can only be
 *   reduced through event specific skills or skill encounter abilities."
 *   "If the Skill Check meets or exceeds the Event's DC (determined by the
 *   GM) then the event takes a single point of damage ... When the Event's
 *   HP reaches 0, then the event is considered 'cleared'. On the other hand
 *   if the Event's Hazard counter reaches 0 then the event's failed state is
 *   triggered." "The Event's Hazard Counter lowers anytime the hazard
 *   condition is met, usually at the end of the Event's turn."
 * - Skill Check: "roll 1d20+Skill Bonus (or Expertise Bonus) against a DC
 *   determined by the GM. If the check is successful, then the Event takes
 *   1 damage. Using this Exhausts the base skill (example: Magic) against
 *   the Event, causing you to be unable to perform Skill Check again using
 *   the same skill." — exhaustion happens on ANY use, success or failure.
 * - Skill Engage: "You choose a single ability you have ... The GM decides
 *   if the ability is valid and if it is, if you need to make a skill roll.
 *   You must pay any mana cost as normal. If the check is successful, then
 *   the Event takes 1 damage." Hybrid combat (§ "Skill Encounters In
 *   Combat"): the "Skill Engage" basic ability costs "2 AP" — "You use a
 *   skill against a target event. The skill is exhausted against the event
 *   and can no longer be used against that target using Skill Check. If the
 *   check passes, deal 1 damage to the Event. Abilities can be used as
 *   normal though Skill Engage for the skill encounter. You pay the AP and
 *   Mana cost of that ability as normal."
 * - Once per encounter (keywords sheet): Secret Art / Esoteric Art "You can
 *   only use 1 ability with this keyword or with the Secret Art keyword per
 *   encounter."; Miracle "A character may only cast 1 Miracle per
 *   encounter." — modeled as the caller-declared `oncePerEncounter` flag
 *   (same pattern as the P7.2 ability validator's used-secret-art input).
 *
 * Design calls (beyond the minimum task shape):
 * - Tie-break ranks: pc/boss 0 ("player characters or enemy bosses ... may
 *   decide amongst themselves" — stable input order preserves it), heroic
 *   1, grunt 2; EVENTS rank below every character tier (the rulebook gives
 *   no event tie-break). Events join the initiative order only when they
 *   declare an `initiativeBonus`.
 * - First Shot and a surprise round are mutually exclusive at creation
 *   ("there is no surprise round if a person makes a move").
 * - A crit fail (natural 1, per the P5.1 resolver) triggers the Event's
 *   "On Player Crit Fail" on both Skill Check AND Skill Engage rolls — the
 *   trigger is the crit fail itself, not the action kind.
 * - Cleared wins over failed when both triggers land on the same
 *   resolution (HP 0 = the party solved it; a hazard countdown stopping at
 *   0 afterwards is moot).
 * - `onTurnHazardReduction` defaults to 1 (canon: the Hazard Counter
 *   "lowers anytime the hazard condition is met, usually at the end of the
 *   Event's turn"; both rulebook examples reduce by 1). `onCritFailHazard-
 *   Reduction` defaults to 0 ("Optionally, something can occur").
 * - `description`/`onTurn`/`onFail`/`onCritFail` texts are echoed for the
 *   GM/LLM; only the mechanical parts (hazard reductions, HP, status) are
 *   applied by the engine.
 */

import type { LyrianUnitTier } from '../../schema/character.js';
import type {
  LyrianExpertise,
  LyrianSkillId,
  LyrianSubStat,
} from '../../schema/skills.js';
import { resolveSkillCheck, type LyrianSkillCheckResult } from './skill-check.js';
import seedrandom from 'seedrandom';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "every participant rolls a 1d4 and adds their initiative bonus to it". */
export const LYRIAN_SKILL_ENCOUNTER_INITIATIVE_DIE_SIDES = 4;

/** Surprise: "All characters who are not surprised gain a +1 to their initiative." */
export const LYRIAN_SURPRISE_INITIATIVE_BONUS = 1;

/** Hybrid "Skill Engage" basic ability: "Cost: 2 AP". */
export const LYRIAN_SKILL_ENGAGE_HYBRID_AP_COST = 2;

/** "the event takes a single point of damage" per successful Skill Check/Engage. */
export const LYRIAN_SKILL_ENCOUNTER_EVENT_DAMAGE = 1;

/**
 * Default end-of-turn hazard reduction. Canon: "The Event's Hazard Counter
 * lowers anytime the hazard condition is met, usually at the end of the
 * Event's turn" — both rulebook examples ("Cave Collapse", Goblin Chase)
 * say "Reduce the Hazard Counter by 1".
 */
export const LYRIAN_SKILL_ENCOUNTER_DEFAULT_ON_TURN_HAZARD_REDUCTION = 1;

/**
 * Initiative tie-break ranks. pc/boss tie together ("they may decide
 * amongst themselves" — stable input order preserves that); events rank
 * below every character tier (design call: no canon event tie-break).
 */
const INITIATIVE_TIE_BREAK_RANK: Record<LyrianUnitTier | 'event', number> = {
  pc: 0,
  boss: 0,
  heroic: 1,
  grunt: 2,
  event: 3,
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LyrianSkillEncounterEventStatus = 'active' | 'cleared' | 'failed';

export interface LyrianSkillEncounterParticipantInput {
  id: string;
  name: string;
  unitTier: LyrianUnitTier;
  initiativeBonus: number;
  /**
   * Encounter Start abilities declared by this character. At most ONE
   * ("Each character can only use one Encounter Start ability"); effects
   * themselves are caller-side.
   */
  encounterStartAbilities?: string[];
}

export interface LyrianSkillEncounterParticipantState {
  id: string;
  name: string;
  unitTier: LyrianUnitTier;
  initiativeBonus: number;
  /** The rolled 1d4. */
  initiativeRoll: number;
  /** +1 applied by the surprise round (not-surprised characters). */
  surpriseBonus: number;
  /** roll + bonus + surprise bonus. */
  initiativeTotal: number;
  surprised: boolean;
  encounterStartAbilities: string[];
}

export interface LyrianSkillEncounterEventInput {
  id: string;
  name: string;
  /** Event HP — "Events have HP just like characters"; cleared at 0. */
  hp: number;
  /** Starting Hazard Counter — the failed state triggers at 0. */
  hazardCounter: number;
  /** GM-set Event DC for Skill Checks ("a DC determined by the GM"). */
  dc: number;
  description?: string;
  /** When set, the Event rolls 1d4 + bonus and joins the initiative order. */
  initiativeBonus?: number;
  /** Verbatim "On Turn" text (reported for the GM; mechanics below applied). */
  onTurn?: string;
  /** Verbatim "Fail" text, reported when the Hazard Counter reaches 0. */
  onFail?: string;
  /** Verbatim "On Player Crit Fail" text. */
  onCritFail?: string;
  /** Mechanical "Reduce the Hazard Counter by N" at the end of the Event's turn. Defaults to 1. */
  onTurnHazardReduction?: number;
  /** Mechanical "Reduce Hazard Counter by 1" on a player crit fail. Defaults to 0. */
  onCritFailHazardReduction?: number;
}

export interface LyrianSkillEncounterEventState {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  hazardCounter: number;
  dc: number;
  description: string | null;
  initiativeBonus: number | null;
  onTurn: string | null;
  onFail: string | null;
  onCritFail: string | null;
  onTurnHazardReduction: number;
  onCritFailHazardReduction: number;
  status: LyrianSkillEncounterEventStatus;
}

export interface LyrianSkillEncounterSurpriseRoundInput {
  /** GM's ruling on who is surprised; everyone else gains +1 initiative. */
  surprisedActorIds?: string[];
  /** "the character that triggers the event gets placed at the top of the initiative order". */
  triggeredByActorId?: string;
}

export interface LyrianSkillEncounterInput {
  id: string;
  name: string;
  description?: string;
  participants: LyrianSkillEncounterParticipantInput[];
  events: LyrianSkillEncounterEventInput[];
  /** "Skill Encounters In Combat": combat + skill encounters in one scene. */
  isHybridCombat?: boolean;
  surpriseRound?: LyrianSkillEncounterSurpriseRoundInput;
  /** First Shot: "that character does automatically get placed at the top". */
  firstShotActorId?: string;
  /** Injectable d4 roller for deterministic tests; overrides seed. */
  rollD4?: () => number;
  /** seedrandom seed; one stream rolled per participant (input order), then events. */
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed for initiative. */
  random?: () => number;
}

export interface LyrianSkillEncounterState {
  id: string;
  name: string;
  description: string | null;
  isHybridCombat: boolean;
  participants: LyrianSkillEncounterParticipantState[];
  /** Highest-first initiative order (participant and Event ids). */
  initiativeOrder: string[];
  events: LyrianSkillEncounterEventState[];
  /**
   * Per-actor, per-Event exhausted base skills ("Using this Exhausts the
   * base skill ... against the Event, causing you to be unable to perform
   * Skill Check again using the same skill").
   */
  exhaustedSkillsByActorAndEvent: Record<string, Record<string, LyrianSkillId[]>>;
  /**
   * Initiative-ordered ids of characters declaring Encounter Start
   * abilities ("the character with the highest initiative goes first").
   */
  encounterStartOrder: string[];
  /** Per-actor ledger of abilities spent via Skill Engage (once-per-encounter gate). */
  usedAbilitiesByActor: Record<string, string[]>;
}

/** Skill-roll inputs shared by Skill Check and Skill Engage rolls (P5.1 resolver shape). */
export interface LyrianSkillEncounterSkillRollInput {
  skill: LyrianSkillId;
  skillPoints: number;
  subStats?: Partial<Record<LyrianSubStat, number>>;
  expertises?: LyrianExpertise[];
  starvationLevel?: number;
  astraCorruptionLevel?: number;
  situationalModifiers?: number;
  seed?: string;
  rollD20?: () => number;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed for the check roll. */
  random?: () => number;
  }

  export interface LyrianSkillEncounterCheckInput extends LyrianSkillEncounterSkillRollInput {
  actorId: string;
  eventId: string;
  /** V2-11: per-check DC override; omitted = the Event's base DC. */
  dc?: number;
}

export interface LyrianSkillEncounterCheckResult {
  state: LyrianSkillEncounterState;
  /** Full P5.1 skill check breakdown. */
  check: LyrianSkillCheckResult;
  damageDealt: number;
  /** Always true — "Using this Exhausts the base skill" (success or failure). */
  skillExhausted: boolean;
  eventCleared: boolean;
  hazardReducedBy: number;
  eventFailed: boolean;
  /** The Event's Fail text, reported when the hazard countdown ends. */
  onFailText: string | null;
  breakdown: string[];
}

export interface LyrianSkillEncounterEngageInput {
  actorId: string;
  eventId: string;
  ability: {
    name: string;
    /** Normal mana cost ("You must pay any mana cost as normal"). Default 0. */
    manaCost?: number;
    /** Normal AP cost ("You pay the AP and Mana cost of that ability as normal"). Default 0. */
    apCost?: number;
    /** Secret Art / Esoteric Art / Miracle: 1 use per encounter per character. */
    oncePerEncounter?: boolean;
    /**
     * Hybrid "Skill Engage" basic ability (2 AP): "You use a skill against a
     * target event. The skill is exhausted against the event and can no
     * longer be used against that target using Skill Check. If the check
     * passes, deal 1 damage to the Event." Resolving this roll exhausts the
     * skill against the Event, like Skill Check.
     */
    baseSkill?: LyrianSkillEncounterSkillRollInput;
  };
  /**
   * GM-required roll for a true ability ("if you need to make a skill
   * roll"); omitted = the GM validated the ability without a roll
   * (automatic success).
   */
  skillRoll?: LyrianSkillEncounterSkillRollInput;
  /** Current actor resources; affordability validated when provided. */
  actorResources?: { mana?: number; ap?: number };
}

export interface LyrianSkillEncounterEngageResult {
  state: LyrianSkillEncounterState;
  /** What the actor pays: ability costs + the hybrid 2 AP surcharge. */
  costs: { ap: number; mana: number };
  success: boolean;
  check: LyrianSkillCheckResult | null;
  damageDealt: number;
  eventCleared: boolean;
  hazardReducedBy: number;
  eventFailed: boolean;
  onFailText: string | null;
  skillExhausted: boolean;
  breakdown: string[];
}

export interface LyrianSkillEncounterTurnInput {
  eventId: string;
}

export interface LyrianSkillEncounterTurnResult {
  state: LyrianSkillEncounterState;
  hazardReducedBy: number;
  hazardCounter: number;
  /** The Event's On Turn text for the GM (falling rocks, etc.). */
  onTurnText: string | null;
  eventCleared: boolean;
  eventFailed: boolean;
  onFailText: string | null;
  breakdown: string[];
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function makeInitiativeRng(input: {
  rollD4?: () => number;
  random?: () => number;
  seed?: string;
}): () => number {
  if (input.rollD4) return input.rollD4;
  if (input.random) {
    const random = input.random;
    return () => Math.floor(random() * LYRIAN_SKILL_ENCOUNTER_INITIATIVE_DIE_SIDES) + 1;
  }
  if (input.seed) {
    // One stream per encounter: participants roll in input order, then events.
    const rng = seedrandom(input.seed);
    return () => Math.floor(rng() * LYRIAN_SKILL_ENCOUNTER_INITIATIVE_DIE_SIDES) + 1;
  }
  return () => Math.floor(Math.random() * LYRIAN_SKILL_ENCOUNTER_INITIATIVE_DIE_SIDES) + 1;
}

function requireEvent(
  state: LyrianSkillEncounterState,
  eventId: string,
): LyrianSkillEncounterEventState {
  const event = state.events.find((e) => e.id === eventId);
  if (!event) throw new Error(`Unknown Event: ${eventId}`);
  return event;
}

function requireParticipant(
  state: LyrianSkillEncounterState,
  actorId: string,
): LyrianSkillEncounterParticipantState {
  const actor = state.participants.find((p) => p.id === actorId);
  if (!actor) throw new Error(`Unknown participant: ${actorId}`);
  return actor;
}

interface LyrianSkillEncounterEventResolution {
  event: LyrianSkillEncounterEventState;
  damageDealt: number;
  hazardReducedBy: number;
  eventCleared: boolean;
  eventFailed: boolean;
  onFailText: string | null;
  breakdown: string[];
}

/**
 * Shared Skill Check / Skill Engage resolution: 1 Event damage on success
 * ("the event takes a single point of damage"), cleared at HP 0, and the
 * "On Player Crit Fail" hazard reduction on a natural 1. Cleared wins over
 * failed when both trigger (HP 0 = the party solved it).
 */
function resolveEventEffects(
  event: LyrianSkillEncounterEventState,
  resolution: { dealDamage: boolean; critFail: boolean },
): LyrianSkillEncounterEventResolution {
  const next: LyrianSkillEncounterEventState = { ...event };
  const breakdown: string[] = [];
  let damageDealt = 0;
  let eventCleared = false;
  if (resolution.dealDamage) {
    damageDealt = LYRIAN_SKILL_ENCOUNTER_EVENT_DAMAGE;
    next.hp = Math.max(0, next.hp - damageDealt);
    breakdown.push(
      `Event ${event.id} takes ${damageDealt} damage (HP ${next.hp}/${next.maxHp})`,
    );
    if (next.hp <= 0) {
      next.status = 'cleared';
      eventCleared = true;
      breakdown.push(`Event ${event.id} HP reached 0 — cleared`);
    }
  }
  let hazardReducedBy = 0;
  let eventFailed = false;
  let onFailText: string | null = null;
  if (resolution.critFail && next.onCritFailHazardReduction > 0 && next.status === 'active') {
    hazardReducedBy = next.onCritFailHazardReduction;
    next.hazardCounter = Math.max(0, next.hazardCounter - hazardReducedBy);
    breakdown.push(
      `Player crit fail — Event ${event.id} Hazard Counter reduced by ${hazardReducedBy} (now ${next.hazardCounter})`,
    );
    if (next.hazardCounter <= 0) {
      next.status = 'failed';
      eventFailed = true;
      onFailText = next.onFail;
      breakdown.push(
        `Event ${event.id} Hazard Counter reached 0 — failed${onFailText ? `: ${onFailText}` : ''}`,
      );
    }
  }
  return {
    event: next,
    damageDealt,
    hazardReducedBy,
    eventCleared,
    eventFailed,
    onFailText,
    breakdown,
  };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Initialize a Skill Encounter: roll 1d4 + initiative bonus for every
 * participant (and every Event declaring a bonus), rank high to low with
 * the PC > Heroic > Grunt tie-break, apply the surprise round / First Shot
 * top placements, and order Encounter Start abilities by initiative.
 */
export function createSkillEncounter(
  input: LyrianSkillEncounterInput,
): LyrianSkillEncounterState {
  // --- validation ---------------------------------------------------------
  if (input.participants.length === 0) {
    throw new Error('A skill encounter needs at least one participant');
  }
  if (input.events.length === 0) {
    throw new Error('A skill encounter needs at least one Event');
  }
  const participantIds = new Set(input.participants.map((p) => p.id));
  if (participantIds.size !== input.participants.length) {
    throw new Error('Duplicate participant id in skill encounter');
  }
  const eventIds = new Set(input.events.map((e) => e.id));
  if (eventIds.size !== input.events.length) {
    throw new Error('Duplicate Event id in skill encounter');
  }
  if (input.firstShotActorId && input.surpriseRound) {
    throw new Error(
      'First Shot and a surprise round are mutually exclusive ("there is no surprise round if a person makes a move")',
    );
  }
  if (input.firstShotActorId && !participantIds.has(input.firstShotActorId)) {
    throw new Error(`Unknown First Shot actor: ${input.firstShotActorId}`);
  }
  if (
    input.surpriseRound?.triggeredByActorId &&
    !participantIds.has(input.surpriseRound.triggeredByActorId)
  ) {
    throw new Error(`Unknown surprise trigger actor: ${input.surpriseRound.triggeredByActorId}`);
  }
  for (const id of input.surpriseRound?.surprisedActorIds ?? []) {
    if (!participantIds.has(id)) throw new Error(`Unknown surprised actor: ${id}`);
  }
  for (const p of input.participants) {
    if ((p.encounterStartAbilities?.length ?? 0) > 1) {
      throw new Error(
        `Character ${p.id} declares more than one Encounter Start ability ("Each character can only use one Encounter Start ability")`,
      );
    }
  }
  for (const e of input.events) {
    if (e.hp < 1) throw new Error(`Event ${e.id} needs at least 1 HP`);
    if (e.hazardCounter < 1) {
      throw new Error(`Event ${e.id} needs a Hazard Counter of at least 1`);
    }
  }

  // --- initiative ---------------------------------------------------------
  const rng = makeInitiativeRng(input);
  const rollByParticipant = new Map<string, number>();
  for (const p of input.participants) rollByParticipant.set(p.id, rng());
  const rollByEvent = new Map<string, number>();
  for (const e of input.events) {
    if (e.initiativeBonus !== undefined) rollByEvent.set(e.id, rng());
  }

  const surpriseActive = input.surpriseRound !== undefined;
  const surprisedSet = new Set(input.surpriseRound?.surprisedActorIds ?? []);

  interface InitiativeCandidate {
    kind: 'participant' | 'event';
    id: string;
    initiativeRoll: number;
    surpriseBonus: number;
    initiativeTotal: number;
    tieBreakRank: number;
  }

  const candidates: InitiativeCandidate[] = [];
  for (const p of input.participants) {
    const roll = rollByParticipant.get(p.id)!;
    // "All characters who are not surprised gain a +1 to their initiative."
    const surpriseBonus =
      surpriseActive && !surprisedSet.has(p.id) ? LYRIAN_SURPRISE_INITIATIVE_BONUS : 0;
    candidates.push({
      kind: 'participant',
      id: p.id,
      initiativeRoll: roll,
      surpriseBonus,
      initiativeTotal: roll + p.initiativeBonus + surpriseBonus,
      tieBreakRank: INITIATIVE_TIE_BREAK_RANK[p.unitTier],
    });
  }
  for (const e of input.events) {
    const roll = rollByEvent.get(e.id);
    if (roll === undefined) continue; // events without a bonus stay out of the order
    candidates.push({
      kind: 'event',
      id: e.id,
      initiativeRoll: roll,
      surpriseBonus: 0,
      initiativeTotal: roll + e.initiativeBonus!,
      tieBreakRank: INITIATIVE_TIE_BREAK_RANK.event,
    });
  }

  // "every participant's initiative is ranked from high to low" — Array
  // sort is stable, so equal totals keep input order within a tie-break rank.
  candidates.sort(
    (a, b) => b.initiativeTotal - a.initiativeTotal || a.tieBreakRank - b.tieBreakRank,
  );

  // Surprise trigger / First Shot: "placed at the top of the initiative order".
  const topActorId = input.firstShotActorId ?? input.surpriseRound?.triggeredByActorId;
  if (topActorId !== undefined) {
    const index = candidates.findIndex(
      (c) => c.kind === 'participant' && c.id === topActorId,
    );
    if (index > 0) {
      const [moved] = candidates.splice(index, 1);
      candidates.unshift(moved);
    }
  }

  const initiativeOrder = candidates.map((c) => c.id);

  const participants: LyrianSkillEncounterParticipantState[] = input.participants.map((p) => {
    const candidate = candidates.find((c) => c.id === p.id)!;
    return {
      id: p.id,
      name: p.name,
      unitTier: p.unitTier,
      initiativeBonus: p.initiativeBonus,
      initiativeRoll: candidate.initiativeRoll,
      surpriseBonus: candidate.surpriseBonus,
      initiativeTotal: candidate.initiativeTotal,
      surprised: surpriseActive && surprisedSet.has(p.id),
      encounterStartAbilities: [...(p.encounterStartAbilities ?? [])],
    };
  });

  const events: LyrianSkillEncounterEventState[] = input.events.map((e) => ({
    id: e.id,
    name: e.name,
    hp: e.hp,
    maxHp: e.hp,
    hazardCounter: e.hazardCounter,
    dc: e.dc,
    description: e.description ?? null,
    initiativeBonus: e.initiativeBonus ?? null,
    onTurn: e.onTurn ?? null,
    onFail: e.onFail ?? null,
    onCritFail: e.onCritFail ?? null,
    onTurnHazardReduction:
      e.onTurnHazardReduction ?? LYRIAN_SKILL_ENCOUNTER_DEFAULT_ON_TURN_HAZARD_REDUCTION,
    onCritFailHazardReduction: e.onCritFailHazardReduction ?? 0,
    status: 'active',
  }));

  // "If multiple characters have Encounter Start abilities that conflict with
  // each other, the character with the highest initiative goes first."
  const encounterStartOrder = initiativeOrder.filter((id) => {
    const p = input.participants.find((candidate) => candidate.id === id);
    return p !== undefined && (p.encounterStartAbilities?.length ?? 0) > 0;
  });

  return {
    id: input.id,
    name: input.name,
    description: input.description ?? null,
    isHybridCombat: input.isHybridCombat ?? false,
    participants,
    initiativeOrder,
    events,
    exhaustedSkillsByActorAndEvent: {},
    encounterStartOrder,
    usedAbilitiesByActor: {},
  };
}

/**
 * Skill Check: "roll 1d20+Skill Bonus (or Expertise Bonus) against a DC
 * determined by the GM. If the check is successful, then the Event takes
 * 1 damage. Using this Exhausts the base skill ... against the Event" —
 * the exhaustion happens on ANY use, and a natural 1 triggers the Event's
 * "On Player Crit Fail" (Cave Collapse / Goblin Chase: reduce the Hazard
 * Counter by 1).
 */
export function executeSkillEncounterCheck(
  state: LyrianSkillEncounterState,
  input: LyrianSkillEncounterCheckInput,
): LyrianSkillEncounterCheckResult {
  const event = requireEvent(state, input.eventId);
  if (event.status !== 'active') {
    throw new Error(`Skill encounter event ${event.id} is already ${event.status}`);
  }
  const actor = requireParticipant(state, input.actorId);

  const perEvent: Record<string, LyrianSkillId[]> | undefined =
    state.exhaustedSkillsByActorAndEvent[input.actorId];
  const exhausted: LyrianSkillId[] | undefined = perEvent?.[input.eventId];
  if (exhausted?.includes(input.skill)) {
    throw new Error(
      `${actor.name}'s ${input.skill} is already exhausted against Event ${event.id}`,
    );
  }

  const check = resolveSkillCheck({
    skill: input.skill,
    skillPoints: input.skillPoints,
    subStats: input.subStats,
    expertises: input.expertises,
    // V2-11: a caller-supplied DC overrides the Event's base DC for this
    // check only; the Event keeps its base DC in the persisted state.
    dc: input.dc ?? event.dc,
    starvationLevel: input.starvationLevel,
    astraCorruptionLevel: input.astraCorruptionLevel,
    situationalModifiers: input.situationalModifiers,
    seed: input.seed,
    rollD20: input.rollD20,
    random: input.random,
  });

  const resolution = resolveEventEffects(event, {
    dealDamage: check.success,
    critFail: check.critFail,
  });

  const exhaustedSkillsByActorAndEvent: Record<string, Record<string, LyrianSkillId[]>> = {
    ...state.exhaustedSkillsByActorAndEvent,
    [input.actorId]: {
      ...(perEvent ?? {}),
      [input.eventId]: [...(exhausted ?? []), input.skill],
    },
  };

  return {
    state: {
      ...state,
      events: state.events.map((e) => (e.id === event.id ? resolution.event : e)),
      exhaustedSkillsByActorAndEvent,
    },
    check,
    damageDealt: resolution.damageDealt,
    skillExhausted: true,
    eventCleared: resolution.eventCleared,
    hazardReducedBy: resolution.hazardReducedBy,
    eventFailed: resolution.eventFailed,
    onFailText: resolution.onFailText,
    breakdown: [
      `Skill Check: ${actor.name} rolls ${input.skill} against Event ${event.id} (DC ${check.dc}) — total ${check.total} — ${check.success ? 'success' : 'failure'}`,
      `${input.skill} exhausted against Event ${event.id} for ${actor.name}`,
      ...resolution.breakdown,
    ],
  };
}

/**
 * Skill Engage: "You choose a single ability you have ... The GM decides if
 * the ability is valid and if it is, if you need to make a skill roll. You
 * must pay any mana cost as normal. If the check is successful, then the
 * Event takes 1 damage." In hybrid combat the "Skill Engage" basic ability
 * adds its 2 AP cost, and a base-skill engage rolls + exhausts the skill
 * against the Event ("You use a skill against a target event").
 */
export function executeSkillEncounterEngage(
  state: LyrianSkillEncounterState,
  input: LyrianSkillEncounterEngageInput,
): LyrianSkillEncounterEngageResult {
  const event = requireEvent(state, input.eventId);
  if (event.status !== 'active') {
    throw new Error(`Skill encounter event ${event.id} is already ${event.status}`);
  }
  const actor = requireParticipant(state, input.actorId);
  const ability = input.ability;

  // The ability's normal AP/Mana costs, plus the hybrid "Skill Engage"
  // basic ability's 2 AP ("Cost: 2 AP") in combat+skill-encounter scenes.
  const hybridSurcharge = state.isHybridCombat ? LYRIAN_SKILL_ENGAGE_HYBRID_AP_COST : 0;
  const costs = {
    ap: (ability.apCost ?? 0) + hybridSurcharge,
    mana: ability.manaCost ?? 0,
  };
  if (input.actorResources?.mana !== undefined && input.actorResources.mana < costs.mana) {
    throw new Error(
      `${actor.name} cannot afford ${ability.name}: needs ${costs.mana} mana, has ${input.actorResources.mana}`,
    );
  }
  if (input.actorResources?.ap !== undefined && input.actorResources.ap < costs.ap) {
    throw new Error(
      `${actor.name} cannot afford ${ability.name}: needs ${costs.ap} AP, has ${input.actorResources.ap}`,
    );
  }

  // "You can only use 1 ability with this keyword ... per encounter" —
  // per character, same scope as the P7.2 once-per-round ledger.
  const used: string[] | undefined = state.usedAbilitiesByActor[input.actorId];
  if (ability.oncePerEncounter && used?.includes(ability.name)) {
    throw new Error(`${actor.name} already used ${ability.name} this encounter`);
  }

  const breakdown: string[] = [
    `Skill Engage: ${actor.name} uses ${ability.name} against Event ${event.id} — costs ${costs.ap} AP, ${costs.mana} mana`,
  ];

  let check: LyrianSkillCheckResult | null = null;
  // No roll = the GM validated the ability ("The GM decides if the ability
  // is valid"); a roll gates the damage on its result.
  let success = true;
  let skillExhausted = false;
  let exhaustedUpdate: Record<string, Record<string, LyrianSkillId[]>> | null = null;

  if (ability.baseSkill) {
    // Hybrid basic ability: "You use a skill against a target event. The
    // skill is exhausted against the event and can no longer be used
    // against that target using Skill Check."
    const perEvent: Record<string, LyrianSkillId[]> | undefined =
      state.exhaustedSkillsByActorAndEvent[input.actorId];
    const exhausted: LyrianSkillId[] | undefined = perEvent?.[input.eventId];
    if (exhausted?.includes(ability.baseSkill.skill)) {
      throw new Error(
        `${actor.name}'s ${ability.baseSkill.skill} is already exhausted against Event ${event.id}`,
      );
    }
    check = resolveSkillCheck({ ...ability.baseSkill, dc: event.dc });
    success = check.success;
    skillExhausted = true;
    exhaustedUpdate = {
      ...state.exhaustedSkillsByActorAndEvent,
      [input.actorId]: {
        ...(perEvent ?? {}),
        [input.eventId]: [...(exhausted ?? []), ability.baseSkill.skill],
      },
    };
    breakdown.push(
      `Skill Engage check: ${ability.baseSkill.skill} — total ${check.total} vs DC ${event.dc} — ${check.success ? 'success' : 'failure'}`,
      `${ability.baseSkill.skill} exhausted against Event ${event.id} for ${actor.name}`,
    );
  } else if (input.skillRoll) {
    check = resolveSkillCheck({ ...input.skillRoll, dc: event.dc });
    success = check.success;
    breakdown.push(
      `Skill Engage check: ${input.skillRoll.skill} — total ${check.total} vs DC ${event.dc} — ${check.success ? 'success' : 'failure'}`,
    );
  }

  const resolution = resolveEventEffects(event, {
    dealDamage: success,
    critFail: check?.critFail ?? false,
  });
  breakdown.push(...resolution.breakdown);

  const usedAbilitiesByActor: Record<string, string[]> = {
    ...state.usedAbilitiesByActor,
    [input.actorId]: [...(used ?? []), ability.name],
  };

  return {
    state: {
      ...state,
      events: state.events.map((e) =>
        e.id === event.id ? resolution.event : e,
      ),
      exhaustedSkillsByActorAndEvent: exhaustedUpdate ?? state.exhaustedSkillsByActorAndEvent,
      usedAbilitiesByActor,
    },
    costs,
    success,
    check,
    damageDealt: resolution.damageDealt,
    eventCleared: resolution.eventCleared,
    hazardReducedBy: resolution.hazardReducedBy,
    eventFailed: resolution.eventFailed,
    onFailText: resolution.onFailText,
    skillExhausted,
    breakdown,
  };
}

/**
 * Event Turn: "The Event's Hazard Counter lowers anytime the hazard
 * condition is met, usually at the end of the Event's turn" — decrement the
 * Hazard Counter (default 1, or the Event's `onTurnHazardReduction`) and
 * report the On Turn text for the GM. "When the Event's HP reaches 0, then
 * the event is considered 'cleared'. On the other hand if the Event's
 * Hazard counter reaches 0 then the event's failed state is triggered."
 */
export function advanceSkillEncounterTurn(
  state: LyrianSkillEncounterState,
  input: LyrianSkillEncounterTurnInput,
): LyrianSkillEncounterTurnResult {
  const event = requireEvent(state, input.eventId);
  if (event.status !== 'active') {
    throw new Error(`Skill encounter event ${event.id} is already ${event.status}`);
  }

  const breakdown: string[] = [
    `Event Turn — Event ${event.id}${event.onTurn ? `: ${event.onTurn}` : ''}`,
  ];

  const next: LyrianSkillEncounterEventState = { ...event };
  const hazardReducedBy = next.onTurnHazardReduction;
  next.hazardCounter = Math.max(0, next.hazardCounter - hazardReducedBy);
  breakdown.push(
    `Event ${event.id} Hazard Counter reduced by ${hazardReducedBy} (now ${next.hazardCounter})`,
  );

  let eventFailed = false;
  let eventCleared = false;
  let onFailText: string | null = null;
  if (next.hazardCounter <= 0) {
    next.status = 'failed';
    eventFailed = true;
    onFailText = next.onFail;
    breakdown.push(
      `Event ${event.id} Hazard Counter reached 0 — failed${onFailText ? `: ${onFailText}` : ''}`,
    );
  } else if (next.hp <= 0) {
    next.status = 'cleared';
    eventCleared = true;
    breakdown.push(`Event ${event.id} HP reached 0 — cleared`);
  }

  return {
    state: {
      ...state,
      events: state.events.map((e) => (e.id === event.id ? next : e)),
    },
    hazardReducedBy,
    hazardCounter: next.hazardCounter,
    onTurnText: event.onTurn,
    eventCleared,
    eventFailed,
    onFailText,
    breakdown,
  };
}