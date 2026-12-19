/**
 * Lyrian Chronicles v0.13.3 — Astra Corruption engine tests (P9.3).
 *
 * Canon: rulebook-0.13.3.md § "Astra corruption:" (L1660-1665):
 * - "A player's astra resistance is equal to their Spirit Core / 500 rounded
 *   down."
 * - "A player that suffers from Astra Corruption either through staying in an
 *   area with a high astra level or through an effect that directly makes them
 *   take it suffers the following effects:"
 * - The "Level difference" table rows 0-7 (Physical / Mental / Gameplay),
 *   verified verbatim below (source typos preserved: "vomitting", "nose ears").
 * - Level difference = area (or effect) astra level - Astra Resistance, mapped
 *   1:1 onto stages 0-7 and clamped to that range.
 * - Weakened keyword (keywords.json): "Your maximum AP goes down to 2 and
 *   maximum RP goes down to 1." — stage 4 applies it.
 * - Stages escalate cumulatively: a higher stage inherits every lower stage's
 *   mechanical effects (same reading skill-check.ts / derived-stats.ts already
 *   use via >= 3 / >= 4 / >= 5 thresholds).
 */
import {
  ASTRA_CORRUPTION_MAX_STAGE,
  ASTRA_CORRUPTION_STAGES,
  ASTRA_RESISTANCE_DIVISOR,
  computeAstraCorruptionStage,
  computeAstraResistance,
  evaluateAstraExposure,
  getAstraCorruptionEffects,
  type AstraCorruptionStage,
} from '../../../src/engine/lyrian/astra-corruption';
import { computeLyrianDerivedStats } from '../../../src/engine/lyrian/derived-stats';

/** Verbatim rulebook text per level difference (0-7), split from the single
 *  run-together table row on rulebook-0.13.3.md L1665. */
const VERBATIM: Record<AstraCorruptionStage, {
  physical: string;
  mental: string;
  gameplay: string;
}> = {
  0: {
    physical: 'Mild tingling sensation, goosebumps',
    mental: 'Slight anxiety, subtle feeling of being watched',
    gameplay: 'None',
  },
  1: {
    physical: 'Strong skin crawling, chills, nausea',
    mental: 'Growing paranoia, brief auditory hallucinations',
    gameplay: 'None',
  },
  2: {
    physical: 'Violent vomitting, muscle weakness, Dizziness',
    mental: 'Persistent paranoia, aggressive urges, vivid hallucinations',
    gameplay: 'All primary stats -1.',
  },
  3: {
    physical: 'Internal bleeding, coughing blood, vision impairment',
    mental: 'Severe psychosis, delirium, uncontrollable mood swings',
    gameplay:
      'Character automatically fails all perception checks, moving full movement in an AP in combat causes 1d6 true damage. Cannot take the disengage action.',
  },
  4: {
    physical: 'Visible corruption (black veins), bleeding from nose ears, partial paralysis.',
    mental: 'Frenzied aggression, loss of coherent thought',
    gameplay:
      'Character becomes weakened (as per keyword). Character must always target the closest enemy with their attacks and all movements must be towards the closest enemy and Character automatically fails all reason checks.',
  },
  5: {
    physical: 'Initial mutations (clawed hands, distorted limbs, glowing eyes)',
    mental: 'Mind rapidly deteriorates, monstrous impulses dominate',
    gameplay:
      'Character drops held weapons and items at the end of their turn and movement speed is halved.',
  },
  6: {
    physical: 'Advanced mutations (extra eyes, mouths, unnatural skin/scales)',
    mental: 'Near total mental breakdown, driven solely by violent instinct',
    gameplay:
      'Character must attack the closest creature (including allies) to the best of their abilities at all times while above 0 HP. If there are no creatures in range, they must move towards the closest enemy as best as they can.',
  },
  7: {
    physical: 'Catastrophic, grotesque mutations; monstrous corrupted form violently emerges',
    mental: 'Complete mental obliteration; soul fully consumed by astra.',
    gameplay: 'The character is lost and is replaced by a Fiend.',
  },
};

describe('astra corruption table — verbatim canon (rulebook-0.13.3.md L1660-1665)', () => {
  it('exports the resistance divisor and max stage as canon constants', () => {
    expect(ASTRA_RESISTANCE_DIVISOR).toBe(500);
    expect(ASTRA_CORRUPTION_MAX_STAGE).toBe(7);
  });

  it('has exactly 8 stages ordered 0-7 with index === stage', () => {
    expect(ASTRA_CORRUPTION_STAGES).toHaveLength(8);
    ASTRA_CORRUPTION_STAGES.forEach((def, index) => {
      expect(def.stage).toBe(index);
    });
  });

  it('carries the verbatim Physical / Mental / Gameplay text for every stage', () => {
    for (const stage of ASTRA_CORRUPTION_STAGES) {
      const expected = VERBATIM[stage.stage];
      expect(stage.physicalSymptoms).toBe(expected.physical);
      expect(stage.mentalSymptoms).toBe(expected.mental);
      expect(stage.gameplayEffects).toBe(expected.gameplay);
    }
  });
});

describe('computeAstraResistance — "Spirit Core / 500 rounded down"', () => {
  it.each([
    [0, 0],
    [1, 0],
    [499, 0],
    [500, 1],
    [501, 1],
    [2500, 5],
    [9999, 19],
    [10000, 20],
  ])('floor(%i / 500) = %i', (spiritCore, expected) => {
    expect(computeAstraResistance(spiritCore)).toBe(expected);
  });

  it('agrees with the P3.2 derived-stats astraResistance formula', () => {
    for (const spiritCore of [0, 499, 500, 2500, 7777, 10000]) {
      const derived = computeLyrianDerivedStats({
        power: 4,
        focus: 3,
        agility: 5,
        toughness: 4,
        spiritCore,
      }).astraResistance;
      expect(computeAstraResistance(spiritCore)).toBe(derived);
    }
  });
});

describe('computeAstraCorruptionStage — level difference mapped 1:1 to stages 0-7', () => {
  it('diff = area astra level - resistance, clamped to 0-7', () => {
    // No resistance, area 5 -> diff 5 -> stage 5.
    expect(computeAstraCorruptionStage(5, 0)).toBe(5);
    // Area 3 vs resistance 4 (SC 2000) -> diff -1 -> clamped to 0.
    expect(computeAstraCorruptionStage(3, 2000)).toBe(0);
    // Area 10 vs resistance 0 -> diff 10 -> clamped to 7.
    expect(computeAstraCorruptionStage(10, 0)).toBe(ASTRA_CORRUPTION_MAX_STAGE);
    // Area 7 vs resistance 0 -> diff 7 -> stage 7.
    expect(computeAstraCorruptionStage(7, 0)).toBe(7);
    // Area 0, SC 0 -> diff 0 -> stage 0.
    expect(computeAstraCorruptionStage(0, 0)).toBe(0);
  });

  it('maps each diff 0-7 onto the matching stage (identity)', () => {
    for (let diff = 0; diff <= 7; diff++) {
      expect(computeAstraCorruptionStage(diff, 0)).toBe(diff);
    }
  });

  it('reduces by resistance: SC 5000 (res 10) in area 12 -> diff 2', () => {
    expect(computeAstraResistance(5000)).toBe(10);
    expect(computeAstraCorruptionStage(12, 5000)).toBe(2);
  });
});

describe('getAstraCorruptionEffects — cumulative mechanical flags per stage', () => {
  it('stage 0: unaffected (no penalty, disengage allowed, nothing forced)', () => {
    const e = getAstraCorruptionEffects(0);
    expect(e.stage).toBe(0);
    expect(e.primaryStatPenalty).toBe(0);
    expect(e.autoFailPerception).toBe(false);
    expect(e.fullMoveTrueDamage).toBe(false);
    expect(e.canDisengage).toBe(true);
    expect(e.weakened).toBe(false);
    expect(e.forcedClosestEnemy).toBe(false);
    expect(e.autoFailReason).toBe(false);
    expect(e.dropHeldItemsEndOfTurn).toBe(false);
    expect(e.movementSpeedHalved).toBe(false);
    expect(e.forcedClosestCreatureAttack).toBe(false);
    expect(e.transformedIntoFiend).toBe(false);
  });

  it('stage 1: cosmetic/narrative only — same mechanics as stage 0', () => {
    const e = getAstraCorruptionEffects(1);
    expect(e.primaryStatPenalty).toBe(0);
    expect(e.autoFailPerception).toBe(false);
    expect(e.canDisengage).toBe(true);
    expect(e.weakened).toBe(false);
    expect(e.transformedIntoFiend).toBe(false);
  });

  it('stage 2: -1 to all primary stats, no auto-fails, disengage still allowed', () => {
    const e = getAstraCorruptionEffects(2);
    expect(e.primaryStatPenalty).toBe(-1);
    expect(e.autoFailPerception).toBe(false);
    expect(e.autoFailReason).toBe(false);
    expect(e.canDisengage).toBe(true);
    expect(e.weakened).toBe(false);
  });

  it('stage 3: inherits stage 2 penalty + auto-fail Perception + 1d6 true damage on full move + no disengage', () => {
    const e = getAstraCorruptionEffects(3);
    // Inherits stage 2.
    expect(e.primaryStatPenalty).toBe(-1);
    // Stage 3 introduces.
    expect(e.autoFailPerception).toBe(true);
    expect(e.fullMoveTrueDamage).toBe(true);
    expect(e.canDisengage).toBe(false);
    // Does NOT yet have stage 4+.
    expect(e.weakened).toBe(false);
    expect(e.autoFailReason).toBe(false);
  });

  it('stage 4: inherits 2-3 + Weakened + closest-enemy targeting + auto-fail Reason', () => {
    const e = getAstraCorruptionEffects(4);
    // Inherits 2 + 3.
    expect(e.primaryStatPenalty).toBe(-1);
    expect(e.autoFailPerception).toBe(true);
    expect(e.fullMoveTrueDamage).toBe(true);
    expect(e.canDisengage).toBe(false);
    // Stage 4 introduces.
    expect(e.weakened).toBe(true);
    expect(e.forcedClosestEnemy).toBe(true);
    expect(e.autoFailReason).toBe(true);
    // Not yet 5+.
    expect(e.dropHeldItemsEndOfTurn).toBe(false);
    expect(e.movementSpeedHalved).toBe(false);
  });

  it('stage 5: inherits 2-4 + drop held items at end of turn + halve movement', () => {
    const e = getAstraCorruptionEffects(5);
    // Inherits 2 + 3 + 4.
    expect(e.primaryStatPenalty).toBe(-1);
    expect(e.autoFailPerception).toBe(true);
    expect(e.autoFailReason).toBe(true);
    expect(e.weakened).toBe(true);
    expect(e.forcedClosestEnemy).toBe(true);
    expect(e.canDisengage).toBe(false);
    // Stage 5 introduces.
    expect(e.dropHeldItemsEndOfTurn).toBe(true);
    expect(e.movementSpeedHalved).toBe(true);
    // Not yet 6+.
    expect(e.forcedClosestCreatureAttack).toBe(false);
    expect(e.transformedIntoFiend).toBe(false);
  });

  it('stage 6: inherits 2-5 + forced closest-creature attack (incl. allies)', () => {
    const e = getAstraCorruptionEffects(6);
    // Inherits 2-5.
    expect(e.primaryStatPenalty).toBe(-1);
    expect(e.autoFailPerception).toBe(true);
    expect(e.autoFailReason).toBe(true);
    expect(e.weakened).toBe(true);
    expect(e.dropHeldItemsEndOfTurn).toBe(true);
    expect(e.movementSpeedHalved).toBe(true);
    // Stage 6 introduces.
    expect(e.forcedClosestCreatureAttack).toBe(true);
    // Not yet 7.
    expect(e.transformedIntoFiend).toBe(false);
  });

  it('stage 7: inherits 2-6 + transformed into a Fiend (character lost)', () => {
    const e = getAstraCorruptionEffects(7);
    // Inherits 2-6.
    expect(e.primaryStatPenalty).toBe(-1);
    expect(e.autoFailPerception).toBe(true);
    expect(e.autoFailReason).toBe(true);
    expect(e.weakened).toBe(true);
    expect(e.forcedClosestEnemy).toBe(true);
    expect(e.dropHeldItemsEndOfTurn).toBe(true);
    expect(e.movementSpeedHalved).toBe(true);
    expect(e.forcedClosestCreatureAttack).toBe(true);
    // Stage 7 introduces.
    expect(e.transformedIntoFiend).toBe(true);
  });

  it('carries the resolved stage verbatim symptom text', () => {
    for (const stage of [0, 2, 4, 7] as const) {
      const e = getAstraCorruptionEffects(stage);
      expect(e.physicalSymptoms).toBe(VERBATIM[stage].physical);
      expect(e.mentalSymptoms).toBe(VERBATIM[stage].mental);
      expect(e.gameplayEffects).toBe(VERBATIM[stage].gameplay);
    }
  });

  it('clamps out-of-range stages to 0-7', () => {
    expect(getAstraCorruptionEffects(-1).stage).toBe(0);
    expect(getAstraCorruptionEffects(99).stage).toBe(ASTRA_CORRUPTION_MAX_STAGE);
    expect(getAstraCorruptionEffects(99).transformedIntoFiend).toBe(true);
    expect(getAstraCorruptionEffects(-1).primaryStatPenalty).toBe(0);
  });
});

describe('evaluateAstraExposure — area/effect exposure vs current stage', () => {
  it('computes resistance, stage and cumulative effects from an exposure', () => {
    const r = evaluateAstraExposure({ areaAstraLevel: 5, spiritCore: 0 });
    expect(r.astraResistance).toBe(0);
    expect(r.stage).toBe(5);
    expect(r.effects.movementSpeedHalved).toBe(true);
    expect(r.effects.dropHeldItemsEndOfTurn).toBe(true);
    expect(r.currentStage).toBe(0);
    expect(r.stageChange).toBe(5);
    expect(r.worsened).toBe(true);
  });

  it('resistance can cancel an area exposure (stage clamps to 0)', () => {
    const r = evaluateAstraExposure({ areaAstraLevel: 3, spiritCore: 2000 });
    expect(r.astraResistance).toBe(4);
    expect(r.stage).toBe(0);
    expect(r.effects.primaryStatPenalty).toBe(0);
    expect(r.worsened).toBe(false);
  });

  it('reports worsening vs a higher current stage', () => {
    const r = evaluateAstraExposure({
      areaAstraLevel: 6,
      spiritCore: 0,
      currentStage: 2,
    });
    expect(r.stage).toBe(6);
    expect(r.currentStage).toBe(2);
    expect(r.stageChange).toBe(4);
    expect(r.worsened).toBe(true);
  });

  it('does NOT report worsening when current stage already exceeds the area', () => {
    const r = evaluateAstraExposure({
      areaAstraLevel: 2,
      spiritCore: 0,
      currentStage: 5,
    });
    expect(r.stage).toBe(2);
    expect(r.currentStage).toBe(5);
    expect(r.stageChange).toBe(-3);
    expect(r.worsened).toBe(false);
  });
});