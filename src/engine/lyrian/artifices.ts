/**
 * LYRIAN CHRONICLES v0.13.3 — ARTIFICES, FUEL SHELLS & WEAPON ATTACHMENTS (P8.7)
 *
 * Pure rules encoding for Artifice devices and their attachments. "LLM
 * describes, engine validates" — nothing here touches the database or engine
 * state; every transition returns a new state object and never mutates its
 * input.
 *
 * Canon (rulebook-0.13.3.md § "Artifices"):
 *
 * - "In Lyrian Chronicles artifices are used in everyday life. They are
 *   devices created with a magical circuit that can perform a specific
 *   magical function. They are powered by small 'magical fuel shells', which
 *   are containers of magical fuel of varying sizes."
 * - "Reload Artifice (Small Shell): 2 AP. You reload an artifice item with a
 *   small shell in your possession."
 * - "Reload Artifice (Medium Shell): 1 Minute. You reload an artifice item
 *   with a medium shell in your possession."
 * - "Activate Artifice: Using an artifice is free unless stated otherwise.
 *   Some artifices can only be used after certain events. Each artifice can
 *   only be used once per turn unless stated otherwise."
 * - "Artifice attachments are artifices that attach to another weapon, such
 *   as the Buster Weapon artifice."
 * - "Only regularly crafted weapons have a 'slot' available for such an
 *   artifice and only one attachment can be attached."
 * - "Artifice weapons and unique weapons such as Astra Relics generally
 *   don't have an attachment slot and cannot take artifices."
 *
 * Design notes:
 * - Activation is free (0 AP) by canon default. Per-item overrides (catalog
 *   activationCost, "unless stated otherwise") and trigger-event conditions
 *   ("only be used after certain events") belong to the caller, which holds
 *   the item text.
 * - The fuel clock ticks on every startNewTurn regardless of the toggle —
 *   toggling off does not pause the shell's burn window. The rulebook is
 *   silent; this is the simplest consistent reading of "freely toggleable
 *   on/off while duration remains".
 * - Reload does not enforce shell-size matching against the artifice's
 *   catalog shellSize: the rulebook's reload actions are generic ("an
 *   artifice item with a small/medium shell in your possession"). The
 *   catalog's one 'L' shell item (Long Distance Communications Array) has
 *   no canon reload action and stays the caller's problem.
 * - AP payment is the caller's (the combat runtime deducts from the actor);
 *   the engine reports apCost/timeCostMinutes so the caller can charge it.
 */

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "Reload Artifice (Small Shell): 2 AP." (combat cost; free out of combat). */
export const SMALL_SHELL_RELOAD_AP_COST = 2;

/** "Reload Artifice (Medium Shell): 1 Minute." — out-of-combat action only. */
export const MEDIUM_SHELL_RELOAD_MINUTES = 1;

/**
 * "Only regularly crafted weapons have a 'slot' available for such an
 * artifice and only one attachment can be attached." Artifice weapons and
 * unique weapons such as Astra Relics "generally don't have an attachment
 * slot and cannot take artifices".
 */
export const ATTACHMENT_SLOTS_BY_WEAPON_KIND: Record<
  LyrianAttachmentWeaponKind,
  number
> = {
  crafted: 1,
  'artifice-weapon': 0,
  'astra-relic': 0,
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Fuel shell sizes with canon reload actions ("varying sizes" in general,
 * small/medium in the rulebook). Catalog items also carry shellSize 'L'
 * (Long Distance Communications Array) with no canon reload action.
 */
export type LyrianFuelShellSize = 'small' | 'medium';

/**
 * Weapon categories for attachment slots: regular crafted weapons have the
 * canon slot; Artifice Weapons (catalog Artifice/Weapon) and Astra Relics
 * (catalog type 'Astra Relic') have none.
 */
export type LyrianAttachmentWeaponKind = 'crafted' | 'artifice-weapon' | 'astra-relic';

/** An artifice attachment — an artifice that attaches to another weapon. */
export interface LyrianArtificeAttachmentDef {
  /** Catalog slug or ad-hoc id (e.g. 'buster-weapon'). */
  id: string;
  /** Display name (e.g. 'Buster Weapon'). */
  name: string;
}

/** The artifice device as its item text defines it. */
export interface LyrianArtificeDef {
  /** Catalog slug or ad-hoc id (e.g. 'refractor-gun'). */
  id: string;
  /** Display name (e.g. 'Refractor Gun'). */
  name: string;
  /** Shell size the device is built for (catalog shellSize S/M). */
  shellSize: LyrianFuelShellSize;
  /** Rounds one fuel shell powers this artifice; canon: 1 minute = 6 rounds. */
  durationRounds: number;
}

/** A live artifice device: loaded shells, fuel burn and the per-turn flag. */
export interface LyrianArtificeState {
  id: string;
  name: string;
  shellSize: LyrianFuelShellSize;
  /** Rounds one fuel shell powers this artifice (set at creation). */
  durationRounds: number;
  /** Fuel shells currently loaded ("You reload an artifice item with ..."). */
  loadedShells: number;
  /** Is the artifice currently on? */
  active: boolean;
  /** Fuel rounds left on the current activation; startNewTurn burns one. */
  durationRoundsRemaining: number;
  /** "Each artifice can only be used once per turn" — startNewTurn resets. */
  activatedArtificeThisTurn: boolean;
}

export interface LyrianArtificeReloadInput {
  /** The shell being loaded ("a small/medium shell in your possession"). */
  shellSize: LyrianFuelShellSize;
  /** In combat: small costs 2 AP; medium is rejected (1 Minute, OOC only). */
  inCombat: boolean;
}

export interface LyrianArtificeReloadResult {
  /** Updated state with one more loaded shell. */
  state: LyrianArtificeState;
  /** AP the reload charges the actor (2 = small shell in combat). */
  apCost: number;
  /** Time the reload consumes in minutes (1 = medium shell), null if none. */
  timeCostMinutes: number | null;
}

/** The weapon receiving an artifice attachment. */
export interface LyrianWeaponAttachmentTarget {
  /** Id of the weapon. */
  id: string;
  /** Attachment-slot category (crafted 1 slot; artifice/relic 0). */
  kind: LyrianAttachmentWeaponKind;
  /** Attachment already on the weapon, if any. */
  attachment?: LyrianArtificeAttachmentDef | null;
}

/** A successfully attached artifice attachment. */
export interface LyrianWeaponAttachment {
  weaponId: string;
  weaponKind: LyrianAttachmentWeaponKind;
  attachment: LyrianArtificeAttachmentDef;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

function validateShellSize(shellSize: LyrianFuelShellSize): void {
  if (shellSize !== 'small' && shellSize !== 'medium') {
    throw new Error(
      `Unknown fuel shell size '${shellSize}' (expected 'small' or 'medium')`,
    );
  }
}

/**
 * Initialize an artifice device: empty, off, no fuel burned, per-turn flag
 * clear. The definition (shell size, duration per shell) is fixed here.
 */
export function createArtifice(def: LyrianArtificeDef): LyrianArtificeState {
  if (!def.id) {
    throw new Error(`Artifice definition is missing an id`);
  }
  if (!def.name) {
    throw new Error(`Artifice '${def.id}' is missing a name`);
  }
  validateShellSize(def.shellSize);
  if (!Number.isInteger(def.durationRounds) || def.durationRounds < 1) {
    throw new Error(
      `Artifice '${def.id}' needs a duration of at least 1 round`,
    );
  }
  return {
    id: def.id,
    name: def.name,
    shellSize: def.shellSize,
    durationRounds: def.durationRounds,
    loadedShells: 0,
    active: false,
    durationRoundsRemaining: 0,
    activatedArtificeThisTurn: false,
  };
}

/**
 * Reload an artifice item with a fuel shell:
 * - small shell, in combat: "Reload Artifice (Small Shell): 2 AP".
 * - small shell, out of combat: free (the 2 AP is the combat action cost).
 * - medium shell: "Reload Artifice (Medium Shell): 1 Minute" — out of
 *   combat only; a combat reload is rejected.
 */
export function reloadArtifice(
  state: LyrianArtificeState,
  input: LyrianArtificeReloadInput,
): LyrianArtificeReloadResult {
  validateShellSize(input.shellSize);
  if (input.shellSize === 'medium' && input.inCombat) {
    throw new Error(
      `A medium shell cannot be reloaded in combat for artifice '${state.id}': ` +
        `"Reload Artifice (Medium Shell): 1 Minute" is an out-of-combat action.`,
    );
  }
  const apCost =
    input.inCombat && input.shellSize === 'small'
      ? SMALL_SHELL_RELOAD_AP_COST
      : 0;
  return {
    state: { ...state, loadedShells: state.loadedShells + 1 },
    apCost,
    timeCostMinutes: input.shellSize === 'medium' ? MEDIUM_SHELL_RELOAD_MINUTES : null,
  };
}

/**
 * Activate the artifice: "Using an artifice is free unless stated
 * otherwise" (0 AP — no budget to pay), "Each artifice can only be used
 * once per turn unless stated otherwise" (activatedArtificeThisTurn), and
 * one loaded fuel shell is consumed to power the artifice for its full
 * duration.
 */
export function activateArtifice(state: LyrianArtificeState): LyrianArtificeState {
  if (state.activatedArtificeThisTurn) {
    throw new Error(
      `Artifice '${state.id}' has already been activated this turn ` +
        `("Each artifice can only be used once per turn unless stated otherwise").`,
    );
  }
  if (state.loadedShells <= 0) {
    throw new Error(
      `Artifice '${state.id}' has no loaded fuel shell to consume — reload one first.`,
    );
  }
  return {
    ...state,
    loadedShells: state.loadedShells - 1,
    active: true,
    durationRoundsRemaining: state.durationRounds,
    activatedArtificeThisTurn: true,
  };
}

/**
 * Toggle the artifice on/off: free while fuel duration remains ("Using an
 * artifice is free"; the shell already powers the whole burn window). Once
 * the duration is exhausted the artifice must be reloaded and re-activated.
 */
export function toggleArtifice(state: LyrianArtificeState): LyrianArtificeState {
  if (state.durationRoundsRemaining <= 0) {
    throw new Error(
      `Artifice '${state.id}' has no fuel duration remaining — reload a shell and activate again.`,
    );
  }
  return { ...state, active: !state.active };
}

/**
 * New turn (one round): reset the once-per-turn activation flag and burn
 * one round of the current fuel duration. At zero the artifice powers off —
 * the fuel clock keeps ticking whether or not the artifice is toggled on.
 */
export function startNewTurn(state: LyrianArtificeState): LyrianArtificeState {
  const durationRoundsRemaining = Math.max(0, state.durationRoundsRemaining - 1);
  return {
    ...state,
    durationRoundsRemaining,
    active: state.active && durationRoundsRemaining > 0,
    activatedArtificeThisTurn: false,
  };
}

/**
 * Attach an artifice attachment (e.g. the Buster Weapon) to a weapon. Only
 * regularly crafted weapons have a slot ("only one attachment can be
 * attached"); Artifice weapons and unique weapons such as Astra Relics
 * "generally don't have an attachment slot and cannot take artifices".
 */
export function attachToWeapon(
  weapon: LyrianWeaponAttachmentTarget,
  attachment: LyrianArtificeAttachmentDef,
): LyrianWeaponAttachment {
  if (!Object.hasOwn(ATTACHMENT_SLOTS_BY_WEAPON_KIND, weapon.kind)) {
    throw new Error(
      `Unknown weapon kind '${weapon.kind}' (expected 'crafted', ` +
        `'artifice-weapon' or 'astra-relic')`,
    );
  }
  if (!attachment.id) {
    throw new Error(`Attachment definition is missing an id`);
  }
  if (!attachment.name) {
    throw new Error(`Attachment '${attachment.id}' is missing a name`);
  }
  const slots = ATTACHMENT_SLOTS_BY_WEAPON_KIND[weapon.kind];
  if (slots === 0) {
    throw new Error(
      `Weapon '${weapon.id}' (${weapon.kind}) has no attachment slot — ` +
        `"Artifice weapons and unique weapons such as Astra Relics generally ` +
        `don't have an attachment slot and cannot take artifices".`,
    );
  }
  if (weapon.attachment) {
    throw new Error(
      `Weapon '${weapon.id}' already carries attachment ` +
        `'${weapon.attachment.id}' — "only one attachment can be attached".`,
    );
  }
  return {
    weaponId: weapon.id,
    weaponKind: weapon.kind,
    attachment: { ...attachment },
  };
}