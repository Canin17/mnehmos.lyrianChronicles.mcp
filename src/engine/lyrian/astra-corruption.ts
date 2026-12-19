/**
 * LYRIAN CHRONICLES v0.13.3 — ASTRA CORRUPTION (P9.3)
 *
 * Pure rules encoding for the Astra Corruption ladder. "LLM describes,
 * engine validates" — nothing here touches the database or engine state.
 *
 * Canon (rulebook-0.13.3.md § "Astra corruption:", L1660-1665):
 *
 * - "A player's astra resistance is equal to their Spirit Core / 500
 *   rounded down."
 * - "A player that suffers from Astra Corruption either through staying in
 *   an area with a high astra level or through an effect that directly makes
 *   them take it suffers the following effects:" followed by the
 *   "Level difference" table (rows 0-7: Physical / Mental / Gameplay),
 *   encoded verbatim in ASTRA_CORRUPTION_STAGES (source quirks kept:
 *   "Violent vomitting", "bleeding from nose ears").
 * - Weakened keyword (keywords.json `weakened`): "Your maximum AP goes down
 *   to 2 and maximum RP goes down to 1. When it ends, you regain any unused
 *   RP lost from this effect." — applied from stage 4 ("Character becomes
 *   weakened (as per keyword)").
 * - True damage (rulebook § "True damage"): not reduced by Guard, shields
 *   or temporary HP — the stage 3 full-move penalty is true damage (1d6).
 *
 * Design notes:
 * - Level difference = area (or effect) astra level - Astra Resistance,
 *   mapped 1:1 onto the table rows and clamped to 0-7: a difference <= 0 is
 *   fully resisted (stage 0), and the table tops out at 7 ("The character
 *   is lost and is replaced by a Fiend"). The character schema already caps
 *   `astraCorruptionLevel` at 0-7 (P3.1).
 * - Cumulative inheritance: each table row lists the mechanics that level
 *   difference INTRODUCES; getAstraCorruptionEffects merges every stage up
 *   to the resolved one, so a stage 5 character also carries the stage 2
 *   stat penalty, the stage 3 perception auto-fail, the stage 4 Weakened
 *   keyword and closest-enemy targeting, etc. This is the engine reading
 *   skill-check.ts (P5.1) already encodes ("stages escalate cumulatively",
 *   auto-fails at >= 3 / >= 4) and derived-stats.ts (P3.2, speed halved at
 *   >= 5).
 * - The stage 2 penalty hits MAIN stats only ("All primary stats -1.";
 *   sub stats untouched, per skill-check.ts). Feed it to derived-stats via
 *   `statModifiers` (flat -1 per main stat) and the Weakened / speed flags
 *   map onto the existing `weakened` / `astraCorruptionLevel >= 5` inputs.
 * - Stage 6 "while above 0 HP" and "if there are no creatures in range,
 *   move towards the closest enemy" are runtime conditions the combat
 *   caller evaluates; `forcedClosestCreatureAttack` is the hook.
 * - Stage 7 loses the character: `transformedIntoFiend` is the hook; the
 *   Fiend replacement itself is caller-side (no Fiend entries exist in the
 *   v0.13.3 catalog yet).
 * - evaluateAstraExposure treats `currentStage` as the character's stored
 *   `astraCorruptionLevel`; `worsened` is stage > currentStage, and writing
 *   the new level back is the handler's decision (P9 wiring).
 */

import { roundDown } from './rules-math.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "A player's astra resistance is equal to their Spirit Core / 500 rounded down." */
export const ASTRA_RESISTANCE_DIVISOR = 500;

/** The "Level difference" table tops out at 7 ("replaced by a Fiend"). */
export const ASTRA_CORRUPTION_MAX_STAGE = 7;

/**
 * Stage 3: "moving full movement in an AP in combat causes 1d6 true
 * damage". Dice are reported for the combat caller; `fullMoveTrueDamage`
 * is the boolean hook.
 */
export const ASTRA_FULL_MOVE_TRUE_DAMAGE_DICE = {
  diceCount: 1,
  diceSides: 6,
} as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Astra Corruption level difference (table rows 0-7). */
export type AstraCorruptionStage = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/**
 * Mechanical flags a level difference can carry. Each stage row in
 * ASTRA_CORRUPTION_STAGES lists only what THAT row introduces; cumulative
 * inheritance is applied by getAstraCorruptionEffects.
 */
export interface AstraCorruptionMechanics {
  /** Stage 2+: "All primary stats -1." (main stats only). 0 below stage 2. */
  primaryStatPenalty: number;
  /** Stage 3+: "Character automatically fails all perception checks". */
  autoFailPerception: boolean;
  /** Stage 3+: full movement in an AP deals 1d6 true damage. */
  fullMoveTrueDamage: boolean;
  /** Stage 3+: "Cannot take the disengage action." */
  canDisengage: boolean;
  /** Stage 4+: "Character becomes weakened (as per keyword)" — max AP 2, max RP 1. */
  weakened: boolean;
  /** Stage 4+: attacks must target the closest enemy and all movement is towards it. */
  forcedClosestEnemy: boolean;
  /** Stage 4+: "Character automatically fails all reason checks". */
  autoFailReason: boolean;
  /** Stage 5+: "Character drops held weapons and items at the end of their turn". */
  dropHeldItemsEndOfTurn: boolean;
  /** Stage 5+: "movement speed is halved". */
  movementSpeedHalved: boolean;
  /** Stage 6+: must attack the closest creature (including allies) while above 0 HP. */
  forcedClosestCreatureAttack: boolean;
  /** Stage 7: "The character is lost and is replaced by a Fiend." */
  transformedIntoFiend: boolean;
}

/** One "Level difference" table row: verbatim canon text + introduced mechanics. */
export interface AstraCorruptionStageDef {
  stage: AstraCorruptionStage;
  physicalSymptoms: string;
  mentalSymptoms: string;
  gameplayEffects: string;
  /** Mechanics this level difference introduces (not cumulative). */
  mechanics: AstraCorruptionMechanics;
}

/** Cumulative effects active at a resolved stage. */
export interface AstraCorruptionEffects extends AstraCorruptionMechanics {
  /** Resolved level difference (clamped 0-7). */
  stage: AstraCorruptionStage;
  /** Verbatim canon text of the resolved stage's row. */
  physicalSymptoms: string;
  mentalSymptoms: string;
  gameplayEffects: string;
}

export interface AstraExposureInput {
  /** Area astra level, or the astra level an effect directly imposes. */
  areaAstraLevel: number;
  /** Character's Spirit Core (resistance = floor(Spirit Core / 500)). */
  spiritCore: number;
  /** The character's currently stored corruption stage (default 0). */
  currentStage?: number;
}

export interface AstraExposureResult {
  astraResistance: number;
  /** Stage the exposure imposes (clamped 0-7). */
  stage: AstraCorruptionStage;
  /** Cumulative effects active at `stage`. */
  effects: AstraCorruptionEffects;
  /** The stored stage the exposure was compared against (clamped 0-7). */
  currentStage: number;
  /** stage - currentStage. */
  stageChange: number;
  /** True when the exposure pushes the character past their stored stage. */
  worsened: boolean;
}

// ---------------------------------------------------------------------------
// Canon table — verbatim from rulebook-0.13.3.md L1665
// ---------------------------------------------------------------------------

/** Baseline mechanics: no penalty, disengage allowed, nothing forced. */
const NO_MECHANICS: AstraCorruptionMechanics = {
  primaryStatPenalty: 0,
  autoFailPerception: false,
  fullMoveTrueDamage: false,
  canDisengage: true,
  weakened: false,
  forcedClosestEnemy: false,
  autoFailReason: false,
  dropHeldItemsEndOfTurn: false,
  movementSpeedHalved: false,
  forcedClosestCreatureAttack: false,
  transformedIntoFiend: false,
};

/**
 * The "Level difference" table, verbatim (Physical / Mental / Gameplay per
 * row). `mechanics` lists only what each row introduces; source spelling
 * quirks ("vomitting", "nose ears", capitalization) are preserved.
 */
export const ASTRA_CORRUPTION_STAGES: readonly AstraCorruptionStageDef[] = [
  {
    stage: 0,
    physicalSymptoms: 'Mild tingling sensation, goosebumps',
    mentalSymptoms: 'Slight anxiety, subtle feeling of being watched',
    gameplayEffects: 'None',
    mechanics: NO_MECHANICS,
  },
  {
    stage: 1,
    physicalSymptoms: 'Strong skin crawling, chills, nausea',
    mentalSymptoms: 'Growing paranoia, brief auditory hallucinations',
    gameplayEffects: 'None',
    mechanics: NO_MECHANICS,
  },
  {
    stage: 2,
    physicalSymptoms: 'Violent vomitting, muscle weakness, Dizziness',
    mentalSymptoms: 'Persistent paranoia, aggressive urges, vivid hallucinations',
    gameplayEffects: 'All primary stats -1.',
    mechanics: { ...NO_MECHANICS, primaryStatPenalty: -1 },
  },
  {
    stage: 3,
    physicalSymptoms: 'Internal bleeding, coughing blood, vision impairment',
    mentalSymptoms: 'Severe psychosis, delirium, uncontrollable mood swings',
    gameplayEffects:
      'Character automatically fails all perception checks, moving full movement in an AP in combat causes 1d6 true damage. Cannot take the disengage action.',
    mechanics: {
      ...NO_MECHANICS,
      autoFailPerception: true,
      fullMoveTrueDamage: true,
      canDisengage: false,
    },
  },
  {
    stage: 4,
    physicalSymptoms:
      'Visible corruption (black veins), bleeding from nose ears, partial paralysis.',
    mentalSymptoms: 'Frenzied aggression, loss of coherent thought',
    gameplayEffects:
      'Character becomes weakened (as per keyword). Character must always target the closest enemy with their attacks and all movements must be towards the closest enemy and Character automatically fails all reason checks.',
    mechanics: {
      ...NO_MECHANICS,
      weakened: true,
      forcedClosestEnemy: true,
      autoFailReason: true,
    },
  },
  {
    stage: 5,
    physicalSymptoms: 'Initial mutations (clawed hands, distorted limbs, glowing eyes)',
    mentalSymptoms: 'Mind rapidly deteriorates, monstrous impulses dominate',
    gameplayEffects:
      'Character drops held weapons and items at the end of their turn and movement speed is halved.',
    mechanics: {
      ...NO_MECHANICS,
      dropHeldItemsEndOfTurn: true,
      movementSpeedHalved: true,
    },
  },
  {
    stage: 6,
    physicalSymptoms: 'Advanced mutations (extra eyes, mouths, unnatural skin/scales)',
    mentalSymptoms: 'Near total mental breakdown, driven solely by violent instinct',
    gameplayEffects:
      'Character must attack the closest creature (including allies) to the best of their abilities at all times while above 0 HP. If there are no creatures in range, they must move towards the closest enemy as best as they can.',
    mechanics: { ...NO_MECHANICS, forcedClosestCreatureAttack: true },
  },
  {
    stage: 7,
    physicalSymptoms:
      'Catastrophic, grotesque mutations; monstrous corrupted form violently emerges',
    mentalSymptoms: 'Complete mental obliteration; soul fully consumed by astra.',
    gameplayEffects: 'The character is lost and is replaced by a Fiend.',
    mechanics: { ...NO_MECHANICS, transformedIntoFiend: true },
  },
];

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

/** "Spirit Core / 500 rounded down" (rules-math round-down). */
export function computeAstraResistance(spiritCore: number): number {
  return roundDown(spiritCore / ASTRA_RESISTANCE_DIVISOR);
}

/**
 * Level difference = area/effect astra level - Astra Resistance, mapped 1:1
 * onto the table rows and clamped to 0-7 (a difference <= 0 is fully
 * resisted; the table tops out at the Fiend replacement).
 */
export function computeAstraCorruptionStage(
  areaOrEffectAstraLevel: number,
  spiritCore: number,
): AstraCorruptionStage {
  const resistance = computeAstraResistance(spiritCore);
  const diff = Math.max(
    0,
    Math.min(ASTRA_CORRUPTION_MAX_STAGE, areaOrEffectAstraLevel - resistance),
  );
  return diff as AstraCorruptionStage;
}

function clampStage(stage: number): AstraCorruptionStage {
  return Math.max(0, Math.min(ASTRA_CORRUPTION_MAX_STAGE, Math.trunc(stage))) as AstraCorruptionStage;
}

/**
 * Merge the mechanics introduced by every stage row 0..stage into the
 * cumulative set active at `resolvedStage`. Flags OR together; the stat
 * penalty takes the worst value; disengage stays allowed only while no
 * stage below forbids it.
 */
function mergeCumulativeMechanics(resolvedStage: AstraCorruptionStage): AstraCorruptionMechanics {
  const merged: AstraCorruptionMechanics = { ...NO_MECHANICS };
  for (let stage = 0; stage <= resolvedStage; stage += 1) {
    const mechanics = ASTRA_CORRUPTION_STAGES[stage].mechanics;
    merged.primaryStatPenalty = Math.min(merged.primaryStatPenalty, mechanics.primaryStatPenalty);
    merged.autoFailPerception ||= mechanics.autoFailPerception;
    merged.fullMoveTrueDamage ||= mechanics.fullMoveTrueDamage;
    merged.canDisengage &&= mechanics.canDisengage;
    merged.weakened ||= mechanics.weakened;
    merged.forcedClosestEnemy ||= mechanics.forcedClosestEnemy;
    merged.autoFailReason ||= mechanics.autoFailReason;
    merged.dropHeldItemsEndOfTurn ||= mechanics.dropHeldItemsEndOfTurn;
    merged.movementSpeedHalved ||= mechanics.movementSpeedHalved;
    merged.forcedClosestCreatureAttack ||= mechanics.forcedClosestCreatureAttack;
    merged.transformedIntoFiend ||= mechanics.transformedIntoFiend;
  }
  return merged;
}

/**
 * Cumulative mechanical flags + verbatim symptoms for a resolved stage.
 * Out-of-range stages clamp to 0-7 (same bounds as computeAstraCorruptionStage).
 */
export function getAstraCorruptionEffects(stage: number): AstraCorruptionEffects {
  const resolvedStage = clampStage(stage);
  const def = ASTRA_CORRUPTION_STAGES[resolvedStage];
  return {
    stage: resolvedStage,
    physicalSymptoms: def.physicalSymptoms,
    mentalSymptoms: def.mentalSymptoms,
    gameplayEffects: def.gameplayEffects,
    ...mergeCumulativeMechanics(resolvedStage),
  };
}

/**
 * Evaluate an Astra exposure (area astra level or a directly-imposing
 * effect) against the character's Spirit Core and stored corruption stage.
 * The engine reports; writing the new stage back to the character is the
 * caller's (P9 handler wiring).
 */
export function evaluateAstraExposure(input: AstraExposureInput): AstraExposureResult {
  const astraResistance = computeAstraResistance(input.spiritCore);
  const stage = computeAstraCorruptionStage(input.areaAstraLevel, input.spiritCore);
  const currentStage = clampStage(input.currentStage ?? 0);
  const stageChange = stage - currentStage;
  return {
    astraResistance,
    stage,
    effects: getAstraCorruptionEffects(stage),
    currentStage,
    stageChange,
    worsened: stageChange > 0,
  };
}