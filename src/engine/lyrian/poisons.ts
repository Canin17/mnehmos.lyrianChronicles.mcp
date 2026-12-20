/**
 * LYRIAN CHRONICLES v0.13.3 — CONTACT POISONS (P8.6)
 *
 * Pure rules encoding for contact poison coatings. "LLM describes, engine
 * validates" — nothing here touches the database or engine state; every
 * transition returns a new state object and never mutates its input.
 *
 * Canon (rulebook-0.13.3.md § "Poisons"):
 *
 * - "Poisons listed as contact poisons may be applied to a weapon by spending
 *   1 AP."
 * - "Each poison has a set duration and a fixed number of hits it lasts."
 * - "Poison is only inflicted when damage is dealt and no 'hits' are consumed
 *   when an attack fails to deal damage through things such as block."
 * - "If the attack hits multiple targets at the same time, the poison is still
 *   only applied to 1 target but you may choose which one."
 * - "Poison may be applied to melee weapons as normal. If applying it to a
 *   ranged weapon, you are considered to be applying it to the ammunition (if
 *   applicable) instead. You cannot apply poison to a Wand."
 * - "A person may suffer the effects of the same poison multiple times,
 *   depending on the poison type. However, any negative statuses applied by
 *   poison do not stack unless stated otherwise."
 *
 * Design notes:
 * - Non-stacking is enforced per coating: a target receives this coating's
 *   poison status at most once (appliedToTargets). Cross-coating limits (a
 *   target already poisoned by another coating, e.g. Marlone Jelly Poison's
 *   "can only be affected by this poison once per combat") belong to the
 *   caller, which holds the target's status list — the engine reports
 *   statusApplied so the caller can decide.
 * - Isona Poison (catalog) lists duration only ("Lasts 2 minutes (12
 *   rounds)"); the rulebook's general rule ("a set duration and a fixed
 *   number of hits") requires both, so the engine requires hits >= 1 — a
 *   duration-only item is represented by the caller with a sentinel hit count.
 * - Unarmed/improvised carry no canon rejection (unarmed is "considered a
 *   One-Handed weapon"), so they coat like any other melee weapon.
 * - The poison's effect text (Dazed, Paralysis, Circuit Crash, ...) is the
 *   caller's concern; the engine tracks charges, duration and targets only.
 */

import { getWeaponGroupProfile, type LyrianWeaponGroupId } from './weapons.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "Poisons listed as contact poisons may be applied to a weapon by spending 1 AP." */
export const CONTACT_POISON_AP_COST = 1;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The poison as its item text defines it (catalog Alchemy/Poison items). */
export interface LyrianContactPoisonDef {
  /** Catalog slug or ad-hoc id (e.g. 'weak-spider-poison'). */
  id: string;
  /** Display name (e.g. 'Weak Spider Poison'). */
  name: string;
  /** "a set duration" — rounds; canon: 1 minute = 6 rounds. */
  durationRounds: number;
  /** "a fixed number of hits it lasts" — hit charges. */
  hits: number;
}

/**
 * The weapon (melee) or ammunition (ranged) receiving the coating. The group
 * decides the Wand rejection and the melee-vs-ammunition rule.
 */
export interface LyrianPoisonWeaponTarget {
  /** Id of the weapon, or of the ammunition stack for ranged weapons. */
  id: string;
  /** Weapon group (P8.4); 'unarmed'/'improvised' coat like melee weapons. */
  group: LyrianWeaponGroupId | 'unarmed' | 'improvised';
}

/** A live coating on a weapon/ammo slot. */
export interface LyrianPoisonCoating {
  weaponId: string;
  weaponGroup: LyrianWeaponGroupId | 'unarmed' | 'improvised';
  /** True for ranged weapons: "you are considered to be applying it to the ammunition". */
  isRanged: boolean;
  poisonId: string;
  poisonName: string;
  /** Rounds of life left; tickPoisonDuration decrements it. */
  durationRounds: number;
  /** Hit charges left; consumed one per damaging attack. */
  remainingHits: number;
  /** Targets this coating has already inflicted its status on (non-stacking). */
  appliedToTargets: string[];
}

export interface LyrianContactPoisonInput {
  weapon: LyrianPoisonWeaponTarget;
  poison: LyrianContactPoisonDef;
  /** AP the actor still has; must be >= CONTACT_POISON_AP_COST. */
  actorAp: number;
  /**
   * Coating currently on the weapon, if any. "Replaces any existing poison
   * coating on the same weapon" — the returned coating supersedes it (fresh
   * duration/hits; applied targets are not carried over).
   */
  existingCoating?: LyrianPoisonCoating;
}

export interface LyrianPoisonAttackResolutionInput {
  /** The live coating on the attacking weapon/ammo. */
  coating: LyrianPoisonCoating;
  /** Actual damage the attack dealt; 0 (e.g. blocked) consumes no charges. */
  actualDamageDealt: number;
  /** Ids of the targets the attack hit (AoE: every damaged target). */
  targetsHit: string[];
  /**
   * AoE: "the poison is still only applied to 1 target but you may choose
   * which one" — defaults to the first damaged target.
   */
  chosenAoETargetId?: string;
}

export interface LyrianPoisonAttackResolution {
  /** Updated coating; null when the coating was cleared (last charge consumed). */
  coating: LyrianPoisonCoating | null;
  /** True when damage was dealt and one hit charge was consumed. */
  hitConsumed: boolean;
  /** Target the status went to (chosen AoE target or first hit); null when no damage. */
  targetId: string | null;
  /**
   * True when the poison status was (re)applied to targetId — false when the
   * target already carries this coating's status (non-stacking).
   */
  statusApplied: boolean;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Apply a contact poison: "spending 1 AP" on a melee weapon or ranged
 * ammunition. Wands are rejected ("You cannot apply poison to a Wand"); any
 * existing coating on the weapon is replaced, never stacked.
 */
export function applyContactPoison(input: LyrianContactPoisonInput): LyrianPoisonCoating {
  const { weapon, poison, actorAp, existingCoating } = input;

  if (weapon.group === 'wand') {
    throw new Error(
      `Contact poison cannot be applied to a Wand (${weapon.id}): apply it to a ` +
        `melee weapon or ranged ammunition instead ("You cannot apply poison to a Wand").`,
    );
  }
  if (actorAp < CONTACT_POISON_AP_COST) {
    throw new Error(
      `Applying contact poison costs ${CONTACT_POISON_AP_COST} AP; the actor has ${actorAp} AP.`,
    );
  }
  if (!poison.name) {
    throw new Error(`Poison '${poison.id}' is missing a name`);
  }
  if (!Number.isInteger(poison.durationRounds) || poison.durationRounds < 1) {
    throw new Error(`Poison '${poison.id}' needs a duration of at least 1 round`);
  }
  if (!Number.isInteger(poison.hits) || poison.hits < 1) {
    throw new Error(`Poison '${poison.id}' needs at least 1 hit charge`);
  }
  if (existingCoating && existingCoating.weaponId !== weapon.id) {
    throw new Error(
      `Existing coating is on weapon '${existingCoating.weaponId}', not '${weapon.id}'`,
    );
  }

  // Unarmed/improvised have no group profile; everything else resolves through
  // the P8.4 table (unknown groups throw there).
  const groupProfile =
    weapon.group === 'unarmed' || weapon.group === 'improvised'
      ? null
      : getWeaponGroupProfile(weapon.group);

  return {
    weaponId: weapon.id,
    weaponGroup: weapon.group,
    isRanged: groupProfile?.isRanged ?? false,
    poisonId: poison.id,
    poisonName: poison.name,
    durationRounds: poison.durationRounds,
    remainingHits: poison.hits,
    appliedToTargets: [],
  };
}

/**
 * Resolve one attack made with a coated weapon/ammo. "Poison is only
 * inflicted when damage is dealt and no 'hits' are consumed when an attack
 * fails to deal damage through things such as block." AoE attacks inflict on
 * one chosen target ("you may choose which one"; default: the first damaged
 * target). The coating's status does not stack on a target it already
 * reached; the coating is cleared when its last hit charge is consumed.
 */
export function onPoisonedAttackResolved(
  input: LyrianPoisonAttackResolutionInput,
): LyrianPoisonAttackResolution {
  const { coating, actualDamageDealt, targetsHit, chosenAoETargetId } = input;

  if (actualDamageDealt <= 0) {
    // "no 'hits' are consumed when an attack fails to deal damage"
    return { coating, hitConsumed: false, targetId: null, statusApplied: false };
  }

  const remainingHits = coating.remainingHits - 1;
  const targetId: string | undefined = chosenAoETargetId ?? targetsHit.at(0);

  let appliedToTargets = coating.appliedToTargets;
  let statusApplied = false;
  if (targetId !== undefined && !appliedToTargets.includes(targetId)) {
    // Non-stacking: a target carries this coating's status at most once.
    appliedToTargets = [...appliedToTargets, targetId];
    statusApplied = true;
  }

  return {
    coating:
      remainingHits <= 0 ? null : { ...coating, remainingHits, appliedToTargets },
    hitConsumed: true,
    targetId: targetId ?? null,
    statusApplied,
  };
}

/**
 * End-of-round tick: "Each poison has a set duration" — decrement the
 * remaining duration. The coating expires (null) when the duration runs out
 * or its last hit charge is gone.
 */
export function tickPoisonDuration(coating: LyrianPoisonCoating): LyrianPoisonCoating | null {
  if (coating.remainingHits <= 0) {
    return null;
  }
  const durationRounds = coating.durationRounds - 1;
  if (durationRounds <= 0) {
    return null;
  }
  return { ...coating, durationRounds };
}