/**
 * LYRIAN CHRONICLES v0.13.3 — GATHERING & OUTCROPS ENGINE (P10.3)
 *
 * Pure rules encoding for resource-node gathering: outcrop generation
 * (T1/T2 Node Listings + the 1d20 Variations table), the gathering session
 * (5 Strike Dice, once-per-day bookkeeping) and the settlement yields.
 * "LLM describes, engine validates" — nothing here touches the database or
 * engine state. DB/tool wiring is Phase 10.
 *
 * Canon (rulebook-0.13.3.md § "Crafting & Gathering > Gathering",
 * L1096-1168; decoded rulebook.json lore entries carry the same text):
 *
 * - Outcrop values (rulebook-outcrops): "HP: All outcrops have an HP value.
 *   A gathering attempt reduces this by 1 after it finishes. When an outcrop
 *   is reduced to 0 HP, it can no longer be gathered from." — "Node Points:
 *   The node's normal gathering points which must be cleared to claim any
 *   reward." — "Lucky Points: The node's rare points which must be cleared in
 *   order to claim the node's rare reward. Note that node points must still
 *   be cleared to gain any reward." — "Yield: How much units are obtained
 *   from clearing" — "Lucky Yield: The rare resource that is obtained from
 *   clearing Lucky Points".
 * - Variations (rulebook-variations): "Outcrops may have modifiers on them
 *   that increase or decrease the difficulty or rewards. The GM should roll a
 *   d20 to determine the modifier" — 13 rows covering rolls 1-20 (Normal
 *   Node spans 7-14), encoded verbatim in OUTCROP_VARIATIONS.
 * - Node Listings (rulebook-t1 / rulebook-t2): the T1/T2 Difficulty tables
 *   (Node Points, Lucky Points, Yield, Lucky Yield — Safe Lucky Yield "-"),
 *   "The HP of a node should be between 2 to 4 HP on average." and the rare
 *   yield cost caps (T1 ≤ 1050, T2 ≤ 4050) with the verbatim material notes.
 * - Session (rulebook-gathering-2): "When you start gathering you receive 5
 *   strike dice you can use in the gathering session. Each Strike Dice is a
 *   d10 that you may use to make gathering checks. A gathering check is as
 *   follows: d10 + Gathering Skill + Modifiers" — "Abilities may cost Node or
 *   Lucky Points in addition to Strike Dice. You must be able to pay the cost
 *   for these abilities to use them and cannot go negative." — "You can only
 *   attempt to gather from an outcrop once per day. However, multiple
 *   gatherers may gather from the same node while its HP lasts."
 * - Basic Gathering Actions (rulebook-basic-gathering-actions): Basic Strike,
 *   Lucky Strike, Novice's Perseverance, Back To Basics, Iron Focus — encoded
 *   verbatim in LYRIAN_GATHERING_ACTIONS.
 * - Worked example (rulebook-example-2): John Mining's silver outcrop
 *   (40 NP / 15 LP, +5 mining bonus) — replayed test-for-test in
 *   tests/engine/lyrian/gathering.test.ts.
 *
 * Design notes (rulebook silent or task-level):
 * - HP depletes PER GATHERING ATTEMPT (session), not per strike: "A gathering
 *   attempt reduces this by 1 after it finishes", an attempt is the once-per-
 *   day session, and "multiple gatherers may gather from the same node while
 *   its HP lasts" — the node survives across attempts. createGatheringSession
 *   refuses a 0-HP outcrop; endGatheringSession reduces HP by 1.
 * - Non-Rapid actions are once per session. The gathering section never
 *   repeats the crafting limit ("When crafting, you may only use each ability
 *   once during a craft unless it has the Rapid keyword."), but the Rapid
 *   keyword exists precisely on Basic/Lucky Strike ("This ability can be used
 *   more than once per turn." — keywords.json), so within a turnless
 *   gathering session Rapid = repeatable and the rest = once.
 * - Hazard ("Every Strike Dice you use deals 1d4 damage to you") rolls 1d4
 *   per Strike Dice SPENT (Back To Basics = 2 rolls; Novice's Perseverance
 *   rolls two d10s but spends one Strike Dice = 1 roll). Strike dice are
 *   rolled before the hazard rolls.
 * - Muddy upgrades ALL gathering dice to d20 ("all other gathering dice are
 *   upgraded to d20"), including Novice's Perseverance's "two d10s".
 * - Volatile ("Rolls 1-5 are now 1. Rolls 6-10 are now 10.") is defined only
 *   for d10 faces; faces 11-20 (possible on a Muddy d20) pass through.
 * - Iron Focus checks go to NP (worked example: "He adds 6 to his NP"); the
 *   +5 bonus applies "Afterwards" (the check itself uses any prior bonus).
 * - Deep ("The last HP of the outcrop grants rare yield for both NP and LP
 *   values. However all other HP has only normal materials for both NP and
 *   LP Values."): on the session that takes the outcrop from 1 HP to 0, a
 *   cleared NP or LP value grants the rare yield; on any other HP an LP
 *   clearing yields normal materials instead (luckyYieldIsNormalMaterial).
 * - Alloy grants the rare yield as TWO materials at the node's Lucky Yield
 *   amount (the rulebook states the count, not a second amount); the normal
 *   yield is halved with the general round-down rule (rules-math).
 * - T2 HP uses the T1 "2 to 4 HP" guidance (the rulebook states it under T1
 *   only; the Example Node is HP 3). Safe Lucky Yield "-" = 0 units.
 * - The Miner class abilities used by the worked example (Power Rock Strike,
 *   Efficient Strike) are caller-side true abilities; the engine models the
 *   five Basic Gathering Actions.
 * - `gatheringSkill` is the invested points in the gatherer's gathering
 *   skill (mining / woodcutting / plant_gathering / trapping). "rollD10" in
 *   task terms = the injected `rollDie(10)`; `seed` seeds seedrandom.
 */

import seedrandom from 'seedrandom';

import {
  rollLyrianInjury,
  type LyrianInjuryTableEntry,
} from '../combat/encounter-conclusion.js';
import { applyModifiers, type LyrianModifier } from './rules-math.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

export type OutcropTier = 1 | 2;

export type OutcropDifficulty = 'safe' | 'easy' | 'standard' | 'tough' | 'greedy';

/**
 * "When you start gathering you receive 5 strike dice you can use in the
 * gathering session." (rulebook-gathering-2)
 */
export const BASE_STRIKE_DICE = 5;

/** Back To Basics: "Convert all LP up to a maximum of 60 to NP." */
export const BACK_TO_BASICS_LP_CONVERSION_CAP = 60;

/**
 * Iron Focus: "you gain a +5 bonus to all gathering checks for the rest of
 * this gathering session."
 */
export const IRON_FOCUS_BONUS = 5;

/** Lucky Strike: "This strike has a +10 bonus." */
export const LUCKY_STRIKE_BONUS = 10;

// ---------------------------------------------------------------------------
// 1d20 Outcrop Variations
// ---------------------------------------------------------------------------

/**
 * The mechanical modifiers a variation applies. Everything a session or
 * settlement reads lives here; `description` carries the verbatim rulebook
 * text for the LLM/GM surface.
 */
export interface OutcropVariationRules {
  /** Strike Dice added to/removed from BASE_STRIKE_DICE (Obscured/Muddy -1, Exposed/Exposed Rich +1). */
  strikeDiceDelta: number;
  /** Strike die sides (Muddy: "all other gathering dice are upgraded to d20"). */
  strikeDieSides: number;
  /** Volatile: "Rolls 1-5 are now 1. Rolls 6-10 are now 10." */
  volatileRollRemap: boolean;
  /** Explosive: injury when the NP requirement is not completed. */
  explosiveInjuryOnUnclearedNp: boolean;
  /** Hazard: 1d4 damage per Strike Dice used (0 when not a hazard node). */
  hazardDamageDieSides: number;
  /** Barren: "There is no Rare Yield for this node." */
  noRareYield: boolean;
  /** Alloy: "This node has half normal yield". */
  halfNormalYield: boolean;
  /** Alloy: "grants two different rare yield materials". */
  rareYieldMaterialCount: number;
  /** Hardened: "Tool bonuses are doubled." */
  doubledToolBonus: boolean;
  /** Rich / Exposed Rich: "Yield and Rare Yield are doubled." */
  doubledYields: boolean;
  /** Deep: last-HP rare-yield rules. */
  deepLastHpRareForBoth: boolean;
}

export interface OutcropVariation {
  id: string;
  /** Canonical display name ("Explosive Node"). */
  name: string;
  /** 1d20 faces this variation covers (Normal Node spans 7-14). */
  rolls: readonly number[];
  /** Verbatim rulebook description (rulebook-variations). */
  description: string;
  rules: OutcropVariationRules;
}

const DEFAULT_VARIATION_RULES: OutcropVariationRules = {
  strikeDiceDelta: 0,
  strikeDieSides: 10,
  volatileRollRemap: false,
  explosiveInjuryOnUnclearedNp: false,
  hazardDamageDieSides: 0,
  noRareYield: false,
  halfNormalYield: false,
  rareYieldMaterialCount: 1,
  doubledToolBonus: false,
  doubledYields: false,
  deepLastHpRareForBoth: false,
};

const variation = (
  id: string,
  name: string,
  rolls: readonly number[],
  description: string,
  rules: Partial<OutcropVariationRules> = {},
): OutcropVariation => ({
  id,
  name,
  rolls,
  description,
  rules: { ...DEFAULT_VARIATION_RULES, ...rules },
});

/**
 * The canonical 1d20 Variations table — every roll 1-20 covered exactly once,
 * descriptions verbatim from the rulebook (decoded rulebook.json).
 */
export const OUTCROP_VARIATIONS: readonly OutcropVariation[] = [
  variation(
    'explosive',
    'Explosive Node',
    [1],
    'If you do not complete the NP requirement, the rock explodes and you are inflicted by an injury.',
    { explosiveInjuryOnUnclearedNp: true },
  ),
  variation(
    'hazard',
    'Hazard Node',
    [2],
    'Every Strike Dice you use deals 1d4 damage to you.',
    { hazardDamageDieSides: 4 },
  ),
  variation('barren', 'Barren Node', [3], 'There is no Rare Yield for this node.', {
    noRareYield: true,
  }),
  variation('obscured', 'Obscured Node', [4], '-1 Dice', { strikeDiceDelta: -1 }),
  variation(
    'muddy',
    'Muddy Node',
    [5],
    '-1 Dice, all other gathering dice are upgraded to d20.',
    { strikeDiceDelta: -1, strikeDieSides: 20 },
  ),
  variation(
    'volatile',
    'Volatile Node',
    [6],
    'Rolls 1-5 are now 1. Rolls 6-10 are now 10.',
    { volatileRollRemap: true },
  ),
  variation('normal', 'Normal Node', [7, 8, 9, 10, 11, 12, 13, 14], 'No changes'),
  variation(
    'deep',
    'Deep Node',
    [15],
    'The last HP of the outcrop grants rare yield for both NP and LP values. However all other HP has only normal materials for both NP and LP Values.',
    { deepLastHpRareForBoth: true },
  ),
  variation(
    'alloy',
    'Alloy Node',
    [16],
    'This node has half normal yield, but grants two different rare yield materials.',
    { halfNormalYield: true, rareYieldMaterialCount: 2 },
  ),
  variation('hardened', 'Hardened Node', [17], 'Tool bonuses are doubled.', {
    doubledToolBonus: true,
  }),
  variation('exposed', 'Exposed Node', [18], '+1 Dice', { strikeDiceDelta: 1 }),
  variation('rich', 'Rich Node', [19], 'Yield and Rare Yield are doubled.', {
    doubledYields: true,
  }),
  variation(
    'exposed-rich',
    'Exposed Rich Node',
    [20],
    '+1 Dice and Yield and Rare Yield are doubled.',
    { strikeDiceDelta: 1, doubledYields: true },
  ),
];

// Module-load guard: the table must cover every 1d20 face exactly once.
const COVERED_VARIATION_ROLLS = OUTCROP_VARIATIONS.flatMap((v) => v.rolls);
if (
  COVERED_VARIATION_ROLLS.length !== 20 ||
  new Set(COVERED_VARIATION_ROLLS).size !== 20
) {
  throw new Error(
    `Outcrop variation table drift: ${COVERED_VARIATION_ROLLS.length} rolls ` +
      `covered vs 20 expected.`,
  );
}

/** Resolve a variation by canonical id. Throws on an unknown id. */
export function getOutcropVariation(id: string): OutcropVariation {
  const found = OUTCROP_VARIATIONS.find((v) => v.id === id);
  if (!found) {
    throw new Error(`Unknown outcrop variation: ${id}.`);
  }
  return found;
}

/**
 * "The GM should roll a d20 to determine the modifier" — maps a rolled 1d20
 * face (1-20) to its canonical variation.
 */
export function rollOutcropVariation(roll1to20: number): OutcropVariation {
  if (!Number.isInteger(roll1to20) || roll1to20 < 1 || roll1to20 > 20) {
    throw new Error(
      `Outcrop variation roll must be an integer 1-20 (got ${roll1to20}).`,
    );
  }
  for (const candidate of OUTCROP_VARIATIONS) {
    if (candidate.rolls.includes(roll1to20)) return candidate;
  }
  // Unreachable while the coverage guard above holds.
  throw new Error(`Outcrop variation table does not cover roll ${roll1to20}.`);
}

/**
 * "Rolls 1-5 are now 1.  Rolls 6-10 are now 10." (Volatile Node). Faces
 * 11-20 are undefined by canon (they only exist on a Muddy d20) and pass
 * through unchanged.
 */
function applyVolatileRollRemap(roll: number): number {
  if (roll <= 5) return 1;
  if (roll <= 10) return 10;
  return roll;
}

// ---------------------------------------------------------------------------
// Node Listings — T1 & T2
// ---------------------------------------------------------------------------

export interface OutcropDifficultyListing {
  /** Node Points requirement range (rulebook table cells; fixed values are min === max). */
  nodePoints: { min: number; max: number };
  /** Lucky Points requirement range. */
  luckyPoints: { min: number; max: number };
  /** "How much units are obtained from clearing" the Node Points. */
  yieldUnits: number;
  /** "The rare resource that is obtained from clearing Lucky Points" (Safe "-" = 0). */
  luckyYieldUnits: number;
}

/** The T1/T2 Node Listing tables, verbatim (rulebook-t1 / rulebook-t2). */
export const LYRIAN_OUTCROP_NODE_LISTINGS: Record<
  OutcropTier,
  Record<OutcropDifficulty, OutcropDifficultyListing>
> = {
  1: {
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
  },
  2: {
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
  },
};

export interface LyrianOutcropTierMeta {
  /** "The HP of a node should be between 2 to 4 HP on average." (stated under T1; applied to both tiers). */
  hpRange: { min: number; max: number };
  /** Rare-yield cost cap: T1 "≤ 1050" per ingot/block, T2 "≤ 4050". */
  rareYieldCostCap: number;
  /** Verbatim rulebook material notes (rulebook-t1 / rulebook-t2). */
  normalYieldNote: string;
  rareYieldNote: string;
}

export const LYRIAN_OUTCROP_TIER_META: Record<OutcropTier, LyrianOutcropTierMeta> = {
  1: {
    hpRange: { min: 2, max: 4 },
    rareYieldCostCap: 1050,
    normalYieldNote:
      'A tier 1 node contains the basic materials in its normal yield, such as ' +
      'Iron or Magical Fuel for mining, Pine for woodcutting and alchemy units ' +
      'for plant gathering.',
    rareYieldNote:
      'For its rare yield, it may contain any material where the cost per ' +
      'ingot/block is \u2264 1050. For alchemy, it can contain common and rare ' +
      'herbs to a similar clim value.',
  },
  2: {
    hpRange: { min: 2, max: 4 },
    rareYieldCostCap: 4050,
    normalYieldNote:
      'For tier 2 nodes, the yield remains mostly the same, however the base ' +
      'yield turns into Tamahagane instead of iron and Maple instead of Pine. ' +
      'Alchemy units are unchanged.',
    rareYieldNote:
      'For its rare yield, it may contain any material where the cost is ' +
      '\u2264 4050. For alchemy, it can contain Common, Rare and Mystic herbs.',
  },
};

// ---------------------------------------------------------------------------
// Outcrop generation
// ---------------------------------------------------------------------------

export interface GenerateOutcropInput {
  tier: OutcropTier;
  difficulty: OutcropDifficulty;
  /** Optional GM variation roll (1-20) — see rollOutcropVariation. */
  variationRoll?: number;
  /** Injectable inclusive range roller; overrides seed. */
  rollInt?: (min: number, max: number) => number;
  /** Deterministic seed (seedrandom) when the roller is not injected. */
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed so the generated
   *  outcrop rides the encounter stream. */
  random?: () => number;
}

/**
 * A generated outcrop — the session-facing state. `remainingHp` starts at
 * full HP and `gatheredTodayByActorIds` empty; both are updated by
 * endGatheringSession (the caller persists/threads the returned state).
 */
export interface OutcropState {
  tier: OutcropTier;
  difficulty: OutcropDifficulty;
  /** Full outcrop HP ("All outcrops have an HP value"). */
  hp: number;
  /** Node Points requirement ("must be cleared to claim any reward"). */
  nodePoints: number;
  /** Lucky Points requirement ("must be cleared in order to claim the node's rare reward"). */
  luckyPoints: number;
  /** "How much units are obtained from clearing" the Node Points. */
  yieldUnits: number;
  /** "The rare resource that is obtained from clearing Lucky Points". */
  luckyYieldUnits: number;
  remainingHp: number;
  /** Canonical variation id (getOutcropVariation), null for no roll. */
  variationId: string | null;
  /**
   * Actors that already attempted this outcrop today ("You can only attempt
   * to gather from an outcrop once per day"). Reset by the caller on a new
   * day — the engine owns no calendar.
   */
  gatheredTodayByActorIds: string[];
}

function seededRollInt(
  random?: () => number,
  seed?: string,
): (min: number, max: number) => number {
  const rng = random ?? (seed ? seedrandom(seed) : Math.random);
  return (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
}

/**
 * Generate a T1/T2 outcrop: every ranged field rolls inside its rulebook
 * range (fixed cells like the T2 Safe NP 60 pass through), HP rolls inside
 * the 2-4 guidance, and the optional GM variation roll resolves through
 * rollOutcropVariation.
 */
export function generateOutcrop(input: GenerateOutcropInput): OutcropState {
  if (input.tier !== 1 && input.tier !== 2) {
    throw new Error(`Unknown outcrop tier: ${input.tier} (expected 1 or 2).`);
  }
  const tierMeta: LyrianOutcropTierMeta | undefined =
    LYRIAN_OUTCROP_TIER_META[input.tier];
  const listing: OutcropDifficultyListing | undefined =
    LYRIAN_OUTCROP_NODE_LISTINGS[input.tier][input.difficulty];
  if (!tierMeta || !listing) {
    throw new Error(
      `Unknown outcrop tier/difficulty: ${input.tier}/${input.difficulty}.`,
    );
  }
  const rollInt = input.rollInt ?? seededRollInt(input.random, input.seed);
  const rollRange = (range: { min: number; max: number }): number =>
    rollInt(range.min, range.max);
  const variationRoll =
    input.variationRoll !== undefined
      ? rollOutcropVariation(input.variationRoll)
      : null;
  const hp = rollRange(tierMeta.hpRange);
  return {
    tier: input.tier,
    difficulty: input.difficulty,
    hp,
    nodePoints: rollRange(listing.nodePoints),
    luckyPoints: rollRange(listing.luckyPoints),
    yieldUnits: listing.yieldUnits,
    luckyYieldUnits: listing.luckyYieldUnits,
    remainingHp: hp,
    variationId: variationRoll ? variationRoll.id : null,
    gatheredTodayByActorIds: [],
  };
}

// ---------------------------------------------------------------------------
// Basic Gathering Actions
// ---------------------------------------------------------------------------

export type StrikeActionId =
  | 'basic_strike'
  | 'lucky_strike'
  | 'novices_perseverance'
  | 'back_to_basics'
  | 'iron_focus';

export type PointPool = 'np' | 'lp';

export interface LyrianGatheringAction {
  /** Canonical display name. */
  name: string;
  /**
   * Rapid keyword: "This ability can be used more than once per turn."
   * (keywords.json). Within a turnless gathering session: Rapid actions are
   * repeatable, the rest are once per session (the crafting limit analogue:
   * "you may only use each ability once during a craft unless it has the
   * Rapid keyword.").
   */
  rapid: boolean;
  strikeDiceCost: number;
  /** Node Points cost paid from accumulated NP ("cannot go negative"). */
  npCost: number;
  /** Lucky Points cost paid from accumulated LP. */
  lpCost: number;
  /** Pool the gathering check adds to (null: the gatherer chooses, or the action converts). */
  pool: PointPool | null;
  /** Flat bonus the action's check gains (Lucky Strike "+10 bonus"). */
  strikeBonus: number;
  /** Verbatim rulebook text (rulebook-basic-gathering-actions). */
  description: string;
}

export const LYRIAN_GATHERING_ACTIONS: Record<
  StrikeActionId,
  LyrianGatheringAction
> = {
  basic_strike: {
    name: 'Basic Strike',
    rapid: true,
    strikeDiceCost: 1,
    npCost: 0,
    lpCost: 0,
    pool: 'np',
    strikeBonus: 0,
    description:
      'Rapid. 1 Strike Dice. You add a gathering check to the node points ' +
      'to the target node.',
  },
  lucky_strike: {
    name: 'Lucky Strike',
    rapid: true,
    strikeDiceCost: 1,
    npCost: 10,
    lpCost: 0,
    pool: 'lp',
    strikeBonus: LUCKY_STRIKE_BONUS,
    description:
      'Rapid. 1 Strike Dice, 10 Node Points. You add a gathering check to ' +
      'the lucky points to the target node. This strike has a +10 bonus.',
  },
  novices_perseverance: {
    name: 'Novice\u2019s Perseverance',
    rapid: false,
    strikeDiceCost: 1,
    npCost: 0,
    lpCost: 0,
    pool: null,
    strikeBonus: 0,
    description:
      '1 Strike Dice. You do not add your crafting skill to the check, but ' +
      'you roll two d10s and pick the highest. Can be used against either ' +
      'NP or LP',
  },
  back_to_basics: {
    name: 'Back To Basics',
    rapid: false,
    strikeDiceCost: 2,
    npCost: 0,
    lpCost: 0,
    pool: null,
    strikeBonus: 0,
    description:
      '2 Strike Dice. Convert all LP up to a maximum of ' +
      `${BACK_TO_BASICS_LP_CONVERSION_CAP} to NP.`,
  },
  iron_focus: {
    name: 'Iron Focus',
    rapid: false,
    strikeDiceCost: 1,
    npCost: 0,
    lpCost: 5,
    pool: 'np',
    strikeBonus: 0,
    description:
      '1 Strike Dice, 5 Lucky Points: Make a gathering check. Afterwards, ' +
      `you gain a +${IRON_FOCUS_BONUS} bonus to all gathering checks for ` +
      'the rest of this gathering session.',
  },
};

// ---------------------------------------------------------------------------
// Gathering session
// ---------------------------------------------------------------------------

export interface CreateGatheringSessionInput {
  /** The outcrop to gather from (its HP and today's list are enforced). */
  outcrop: OutcropState;
  actorId: string;
  /** Invested points in the gatherer's gathering skill (mining, ...). */
  gatheringSkill: number;
  /** Flat tool bonus (pickaxe, etc.); Hardened Nodes double it. */
  toolBonus?: number;
}

export interface GatheringSessionState {
  actorId: string;
  gatheringSkill: number;
  toolBonus: number;
  /** Outcrop snapshot at session start (requirements, yields, HP, today's list). */
  outcrop: OutcropState;
  strikeDiceRemaining: number;
  strikeDiceSpent: number;
  /** Accumulated Node Points progress toward the NP requirement. */
  nodePoints: number;
  /** Accumulated Lucky Points progress toward the LP requirement. */
  luckyPoints: number;
  /** Iron Focus session bonus (0 until Iron Focus is used). */
  ironFocusBonus: number;
  /** Accumulated Hazard Node damage (1d4 per Strike Dice used). */
  hazardDamageTaken: number;
  usedActions: StrikeActionId[];
  status: 'in_progress' | 'ended';
  breakdown: string[];
}

export interface ExecuteGatheringStrikeInput {
  action: StrikeActionId;
  /** Required for Novice's Perseverance ("Can be used against either NP or LP"). */
  target?: PointPool;
  /** Injectable die roller (sides passed per roll); overrides seed. */
  rollDie?: (sides: number) => number;
  /** Deterministic seed (seedrandom) when the roller is not injected. */
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
  random?: () => number;
}

function createRollDie(input: {
  rollDie?: (sides: number) => number;
  random?: () => number;
  seed?: string;
}): (sides: number) => number {
  if (input.rollDie) return input.rollDie;
  if (input.random) {
    const random = input.random;
    return (sides: number) => Math.floor(random() * sides) + 1;
  }
  const seeded = input.seed ? seedrandom(input.seed) : null;
  return seeded
    ? (sides: number) => Math.floor(seeded() * sides) + 1
    : (sides: number) => Math.floor(Math.random() * sides) + 1;
}

const POOL_LABEL: Record<PointPool, string> = {
  np: 'Node Points',
  lp: 'Lucky Points',
};

/**
 * Start a gathering session on an outcrop. Enforces the two session gates:
 * the outcrop must have HP left ("When an outcrop is reduced to 0 HP, it can
 * no longer be gathered from") and the actor must not have gathered from it
 * today ("You can only attempt to gather from an outcrop once per day").
 */
export function createGatheringSession(
  input: CreateGatheringSessionInput,
): GatheringSessionState {
  const { outcrop, actorId } = input;
  if (!actorId) {
    throw new Error('Gathering session needs an actorId.');
  }
  if (!Number.isInteger(input.gatheringSkill) || input.gatheringSkill < 0) {
    throw new Error(
      `gatheringSkill must be an integer >= 0 (got ${input.gatheringSkill}).`,
    );
  }
  const toolBonus = input.toolBonus ?? 0;
  if (!Number.isInteger(toolBonus) || toolBonus < 0) {
    throw new Error(
      `toolBonus must be an integer >= 0 (got ${toolBonus}).`,
    );
  }
  if (outcrop.remainingHp <= 0) {
    throw new Error(
      'Outcrop is depleted (0 HP) — it can no longer be gathered from.',
    );
  }
  if (outcrop.gatheredTodayByActorIds.includes(actorId)) {
    throw new Error(
      `${actorId} has already gathered from this outcrop today ` +
        '(once per day per gatherer).',
    );
  }
  const variation = outcrop.variationId
    ? getOutcropVariation(outcrop.variationId)
    : null;
  return {
    actorId,
    gatheringSkill: input.gatheringSkill,
    toolBonus,
    outcrop: {
      ...outcrop,
      gatheredTodayByActorIds: [...outcrop.gatheredTodayByActorIds],
    },
    strikeDiceRemaining:
      BASE_STRIKE_DICE + (variation ? variation.rules.strikeDiceDelta : 0),
    strikeDiceSpent: 0,
    nodePoints: 0,
    luckyPoints: 0,
    ironFocusBonus: 0,
    hazardDamageTaken: 0,
    usedActions: [],
    status: 'in_progress',
    breakdown: [],
  };
}

/**
 * Spend Strike Dice on a Basic Gathering Action. A gathering check is
 * "d10 + Gathering Skill + Modifiers" (the strike die is d20 on Muddy nodes,
 * Volatile nodes remap the faces), point costs are paid from accumulated
 * points and "cannot go negative", and non-Rapid actions are once per
 * session. Pure: returns a new state.
 */
export function executeGatheringStrike(
  state: GatheringSessionState,
  input: ExecuteGatheringStrikeInput,
): GatheringSessionState {
  if (state.status !== 'in_progress') {
    throw new Error('Gathering session already ended.');
  }
  const action: LyrianGatheringAction | undefined =
    LYRIAN_GATHERING_ACTIONS[input.action];
  if (!action) {
    throw new Error(`Unknown strike action: ${input.action}.`);
  }
  if (!action.rapid && state.usedActions.includes(input.action)) {
    throw new Error(
      `${action.name} was already used this session (only Rapid actions ` +
        'may be used more than once).',
    );
  }
  if (
    input.action === 'novices_perseverance' &&
    input.target !== 'np' &&
    input.target !== 'lp'
  ) {
    throw new Error(
      `${action.name} can be used against either NP or LP — no valid target given.`,
    );
  }
  if (state.strikeDiceRemaining < action.strikeDiceCost) {
    throw new Error(
      state.strikeDiceRemaining === 0
        ? 'No Strike Dice remaining in this gathering session.'
        : `${action.name} needs ${action.strikeDiceCost} Strike Dice ` +
          `(${state.strikeDiceRemaining} remaining).`,
    );
  }
  if (action.npCost > 0 && state.nodePoints < action.npCost) {
    throw new Error(
      `${action.name} costs ${action.npCost} Node Points (the node has ` +
        `${state.nodePoints}) — costs cannot go negative.`,
    );
  }
  if (action.lpCost > 0 && state.luckyPoints < action.lpCost) {
    throw new Error(
      `${action.name} costs ${action.lpCost} Lucky Points (the node has ` +
        `${state.luckyPoints}) — costs cannot go negative.`,
    );
  }

  const variation = state.outcrop.variationId
    ? getOutcropVariation(state.outcrop.variationId)
    : null;
  const rules = variation ? variation.rules : DEFAULT_VARIATION_RULES;
  const roller = createRollDie(input);
  const breakdown: string[] = [];

  let nodePoints = state.nodePoints;
  let luckyPoints = state.luckyPoints;
  let ironFocusBonus = state.ironFocusBonus;
  let hazardDamageTaken = state.hazardDamageTaken;

  // "Tool bonuses are doubled." (Hardened Node)
  const toolBonus = rules.doubledToolBonus
    ? state.toolBonus * 2
    : state.toolBonus;
  const toolNote = rules.doubledToolBonus ? ' (Hardened: doubled)' : '';
  const diceSides = rules.strikeDieSides;

  const rollStrikeDie = (): number => {
    const face = roller(diceSides);
    return rules.volatileRollRemap ? applyVolatileRollRemap(face) : face;
  };
  const volatileNote = rules.volatileRollRemap ? ' (Volatile: remapped)' : '';
  const modifierStack = (roll: number, strikeBonus = 0): number =>
    roll + state.gatheringSkill + toolBonus + ironFocusBonus + strikeBonus;

  switch (input.action) {
    case 'basic_strike': {
      const roll = rollStrikeDie();
      const total = modifierStack(roll);
      nodePoints += total;
      breakdown.push(
        `Basic Strike: d${diceSides} roll ${roll}${volatileNote} + gathering ` +
          `skill ${state.gatheringSkill} + tool ${toolBonus}${toolNote} + ` +
          `Iron Focus ${ironFocusBonus} = ${total} to Node Points ` +
          `(node total ${nodePoints}).`,
      );
      break;
    }
    case 'lucky_strike': {
      nodePoints -= action.npCost;
      const roll = rollStrikeDie();
      const total = modifierStack(roll, action.strikeBonus);
      luckyPoints += total;
      breakdown.push(
        `Lucky Strike: paid ${action.npCost} Node Points; d${diceSides} roll ` +
          `${roll}${volatileNote} + gathering skill ${state.gatheringSkill} + ` +
          `tool ${toolBonus}${toolNote} + Iron Focus ${ironFocusBonus} + ` +
          `${action.strikeBonus} strike bonus = ${total} to Lucky Points ` +
          `(node total ${luckyPoints}).`,
      );
      break;
    }
    case 'novices_perseverance': {
      const first = rollStrikeDie();
      const second = rollStrikeDie();
      const highest = Math.max(first, second);
      // "You do not add your crafting skill to the check" — the skill is
      // dropped; tool/Iron Focus modifiers still apply (worked example:
      // "He picks the 3 (+5 from IF) into LP").
      const total = highest + toolBonus + ironFocusBonus;
      const target = input.target as PointPool;
      if (target === 'np') nodePoints += total;
      else luckyPoints += total;
      breakdown.push(
        `Novice\u2019s Perseverance: rolled ${first} and ${second}, kept ` +
          `${highest} (no gathering skill) + tool ${toolBonus}${toolNote} + ` +
          `Iron Focus ${ironFocusBonus} = ${total} to ${POOL_LABEL[target]} ` +
          `(node total ${target === 'np' ? nodePoints : luckyPoints}).`,
      );
      break;
    }
    case 'back_to_basics': {
      const converted = Math.min(
        luckyPoints,
        BACK_TO_BASICS_LP_CONVERSION_CAP,
      );
      luckyPoints -= converted;
      nodePoints += converted;
      breakdown.push(
        `Back To Basics: converted ${converted} Lucky Points into Node ` +
          `Points (maximum ${BACK_TO_BASICS_LP_CONVERSION_CAP}).`,
      );
      break;
    }
    case 'iron_focus': {
      luckyPoints -= action.lpCost;
      const roll = rollStrikeDie();
      const total = modifierStack(roll);
      nodePoints += total;
      ironFocusBonus = IRON_FOCUS_BONUS;
      breakdown.push(
        `Iron Focus: paid ${action.lpCost} Lucky Points; d${diceSides} roll ` +
          `${roll}${volatileNote} + gathering skill ${state.gatheringSkill} + ` +
          `tool ${toolBonus}${toolNote} + Iron Focus ${ironFocusBonus} = ` +
          `${total} to Node Points (node total ${nodePoints}); +` +
          `${IRON_FOCUS_BONUS} Iron Focus bonus for the rest of the session.`,
      );
      break;
    }
  }

  // "Every Strike Dice you use deals 1d4 damage to you." (Hazard Node)
  let hazardDamage = 0;
  if (rules.hazardDamageDieSides > 0) {
    for (let i = 0; i < action.strikeDiceCost; i += 1) {
      hazardDamage += roller(rules.hazardDamageDieSides);
    }
    hazardDamageTaken += hazardDamage;
    breakdown.push(
      `Hazard Node: ${action.strikeDiceCost} Strike Dice used deals ` +
        `${hazardDamage} damage (hazard total ${hazardDamageTaken}).`,
    );
  }

  return {
    ...state,
    nodePoints,
    luckyPoints,
    ironFocusBonus,
    hazardDamageTaken,
    strikeDiceRemaining: state.strikeDiceRemaining - action.strikeDiceCost,
    strikeDiceSpent: state.strikeDiceSpent + action.strikeDiceCost,
    usedActions: [...state.usedActions, input.action],
    breakdown: [...state.breakdown, ...breakdown],
  };
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export interface GatheringSessionYields {
  /** Units from clearing the NP requirement (Alloy halves, Rich doubles). */
  normalYieldUnits: number;
  /** Units of rare yield from clearing the LP requirement (0 when gated). */
  luckyYieldUnits: number;
  /** Deep Node on a non-last HP: the LP clearing yields normal materials instead of rare. */
  luckyYieldIsNormalMaterial: boolean;
  /** "grants two different rare yield materials" (Alloy = 2); 0 when no rare yield. */
  rareYieldMaterialCount: number;
}

export interface EndGatheringSessionInput {
  /** Injectable die roller for the Explosive injury roll; overrides seed. */
  rollDie?: (sides: number) => number;
  /** Deterministic seed (seedrandom) when the roller is not injected. */
  seed?: string;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
  random?: () => number;
}

export interface GatheringSessionResult {
  actorId: string;
  nodePoints: number;
  luckyPoints: number;
  npCleared: boolean;
  lpCleared: boolean;
  yields: GatheringSessionYields;
  /** Explosive Node + uncleared NP: "the rock explodes and you are inflicted by an injury". */
  explosionInjury: LyrianInjuryTableEntry | null;
  hazardDamageTaken: number;
  /**
   * Outcrop after the attempt: HP reduced by 1 ("A gathering attempt reduces
   * this by 1 after it finishes") and the actor recorded for today. Thread
   * this back into createGatheringSession for the next gatherer/day.
   */
  outcropAfter: OutcropState;
  /** The session state marked 'ended' (guards against double settlement). */
  sessionAfter: GatheringSessionState;
  breakdown: string[];
}

/**
 * End the gathering session and settle it:
 * - "If you've cleared the Node Points when you are done with the gathering
 *   session, you receive the yield. If you also cleared the Lucky Points, you
 *   also receive the Lucky Yield." — and "node points must still be cleared
 *   to gain any reward" gates the rare reward on NP.
 * - Variation yield modifiers (Barren/Alloy/Rich/Deep/Exposed Rich) apply.
 * - Explosive Nodes inflict an injury roll (1d10 injury table) when the NP
 *   requirement was not completed.
 * - The outcrop loses 1 HP and the actor joins today's gathered list.
 */
export function endGatheringSession(
  state: GatheringSessionState,
  input: EndGatheringSessionInput = {},
): GatheringSessionResult {
  if (state.status !== 'in_progress') {
    throw new Error('Gathering session already ended.');
  }
  const variation = state.outcrop.variationId
    ? getOutcropVariation(state.outcrop.variationId)
    : null;
  const rules = variation ? variation.rules : DEFAULT_VARIATION_RULES;
  const breakdown: string[] = [...state.breakdown];

  const npCleared = state.nodePoints >= state.outcrop.nodePoints;
  const lpCleared = state.luckyPoints >= state.outcrop.luckyPoints;

  // Normal yield: "How much units are obtained from clearing" the NP
  // requirement. Alloy halves it, Rich doubles it (flats-before-multipliers
  // and round-down live in rules-math).
  let normalYieldUnits = 0;
  if (npCleared) {
    const modifiers: LyrianModifier[] = [];
    if (rules.doubledYields) modifiers.push({ kind: 'multiplier', value: 2 });
    if (rules.halfNormalYield) modifiers.push({ kind: 'multiplier', value: 0.5 });
    normalYieldUnits = applyModifiers(state.outcrop.yieldUnits, modifiers);
  }

  // Lucky yield: gated on NP ("node points must still be cleared to gain any
  // reward") unless the Deep Node's last-HP rule fires.
  let luckyYieldUnits = 0;
  let luckyYieldIsNormalMaterial = false;
  if (!rules.noRareYield) {
    if (rules.deepLastHpRareForBoth) {
      const isLastHp = state.outcrop.remainingHp === 1;
      if (isLastHp) {
        // "The last HP of the outcrop grants rare yield for both NP and LP values."
        if (npCleared || lpCleared) {
          luckyYieldUnits = state.outcrop.luckyYieldUnits;
        }
      } else if (lpCleared) {
        // "However all other HP has only normal materials for both NP and LP Values."
        luckyYieldUnits = state.outcrop.luckyYieldUnits;
        luckyYieldIsNormalMaterial = true;
      }
    } else if (lpCleared && npCleared) {
      luckyYieldUnits = state.outcrop.luckyYieldUnits;
    }
  }
  if (rules.doubledYields) luckyYieldUnits *= 2;

  const rareYieldMaterialCount =
    luckyYieldUnits > 0 ? rules.rareYieldMaterialCount : 0;

  // Explosive Node: "If you do not complete the NP requirement, the rock
  // explodes and you are inflicted by an injury." (1d10 injury table).
  let explosionInjury: LyrianInjuryTableEntry | null = null;
  if (rules.explosiveInjuryOnUnclearedNp && !npCleared) {
    const roller = createRollDie(input);
    const face = roller(10);
    explosionInjury = rollLyrianInjury(face);
    breakdown.push(
      `Explosive Node: NP requirement not completed — the rock explodes and ` +
        `${state.actorId} is inflicted by an injury (1d10 roll ${face}: ` +
        `${explosionInjury.name}).`,
    );
  }

  const remainingHpAfter = Math.max(0, state.outcrop.remainingHp - 1);
  const outcropAfter: OutcropState = {
    ...state.outcrop,
    remainingHp: remainingHpAfter,
    gatheredTodayByActorIds: [
      ...state.outcrop.gatheredTodayByActorIds,
      state.actorId,
    ],
  };

  breakdown.push(
    `Settlement: NP ${state.nodePoints}/${state.outcrop.nodePoints} ` +
      `${npCleared ? 'CLEARED' : 'not cleared'}; LP ${state.luckyPoints}/` +
      `${state.outcrop.luckyPoints} ${lpCleared ? 'CLEARED' : 'not cleared'}.`,
    `Yields: normal ${normalYieldUnits} units, lucky ${luckyYieldUnits} units` +
      `${luckyYieldIsNormalMaterial ? ' (normal materials — Deep Node, not the last HP)' : ''}, ` +
      `rare material count ${rareYieldMaterialCount}.`,
    `Outcrop: HP ${state.outcrop.remainingHp} -> ${remainingHpAfter}; ` +
      `${state.actorId} recorded as gathered today.`,
  );

  return {
    actorId: state.actorId,
    nodePoints: state.nodePoints,
    luckyPoints: state.luckyPoints,
    npCleared,
    lpCleared,
    yields: {
      normalYieldUnits,
      luckyYieldUnits,
      luckyYieldIsNormalMaterial,
      rareYieldMaterialCount,
    },
    explosionInjury,
    hazardDamageTaken: state.hazardDamageTaken,
    outcropAfter,
    sessionAfter: { ...state, status: 'ended' },
    breakdown,
  };
}
