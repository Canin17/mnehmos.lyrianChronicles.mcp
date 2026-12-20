/**
 * LYRIAN CHRONICLES v0.13.3 — CRAFTING SESSION ENGINE (P10.2)
 *
 * Pure rules encoding for interlude Crafting Sessions and their material
 * pools. "LLM describes, engine validates" — nothing here touches the
 * database or engine state; every transition returns a new state object
 * and never mutates its input. DB/tool wiring happens in Phase 10.
 *
 * Canon (rulebook-0.13.3.md § "Crafting & Gathering", L1044-1094):
 *
 * - Crafting Time: "By default, when you initiate crafting you are give 5
 *   'Crafting Dice', d10 dice that are used to determine the crafting
 *   result." (L1062 — the "you are give" grammar is the rulebook's own.)
 *   The crafting check: "D10 + Crafting Skill (+Expertise) + Modifiers"
 *   (L1064). "For example if you are crafting a longsword and you have
 *   Blacksmithing 5 and Longsword 10, then your crafting bonus would be
 *   +15." (L1066)
 * - "Your final crafting points must be equal to the items crafting HP in
 *   order to complete it. Once you are out of crafting dice and have no
 *   more actions you wish to perform during crafting, the crafting ends."
 *   (L1068). The rulebook's own worked example treats "equal" as "at
 *   least" (John Carpenter reaches 32/40/50 against a 30-point bow and
 *   "already has enough crafting points to successfully craft the
 *   weapon"), so the engine resolves with >=.
 * - "When crafting, you may only use each ability once during a craft
 *   unless it has the Rapid keyword." (L1070). Only Basic Craft carries
 *   Rapid ("Basic Craft:  Rapid. 1 Crafting Dice.", L1074; Rapid keyword:
 *   sheet-keywords-0.13.3.md "This ability can be used more than once per
 *   turn").
 * - Crafting Actions (L1074-1080), verbatim:
 *   - "Basic Craft:  Rapid. 1 Crafting Dice.  You add a crafting check to
 *     the item."
 *   - "Beginners Luck: 1 Crafting Dice.  You do not add your crafting
 *     skill to the check, but you roll two d10s and pick the highest one."
 *   - "Standard Finish: 2 Crafting Dice.  Double the current crafting
 *     points and end crafting. Cannot be used if the item being crafted
 *     has been modified beyond it's base form or cannot be modified at all.
 *     (for example, by adding a +1 power bonus to it via blacksmithing)."
 *   - "Steady Craft: 1 Crafting Dice.  You add a crafting check to the
 *     item.  The crafting dice automatically is a 5."
 * - Failed Crafting: "If you end your crafting and your crafting points
 *   does not equal the items crafting HP, then the craft fails.  You lose
 *   all materials used for crafting." (L1084)
 * - Alchemy: "For alchemy, the crafting requirements are different.
 *   Alchemists must pay the listed unit materials as well as the required
 *   herbs listed in the item they craft. Alchemists always craft at least
 *   3 of the item and this is reflected in the costs already." (L1054)
 * - Materials (L1092-1094): "All Materials sell on the market on average
 *   for 2 units for every 1 Clim, with the exception of junk units which
 *   sell for 4 units for every clim." + the type list (Ore: "Rocks, Gems,
 *   Minerals"; Wood: "Lumber"; Botany: "Plants, Herbs"; Hunter: "Leather";
 *   Magical Fuel: "Magic Crystals, Magical Liquids"; Artifice Parts:
 *   "Magical Technology Parts"; Airship Parts; Food: "Meats, vegetables")
 *   + "A player cannot carry more than 1000 units of the same material."
 *   Junk is named in the market-rate sentence and in the Gather interlude
 *   action ("Food or Junk units", L990).
 * - "Generic abilities that let you add extra dice or reroll such as human
 *   racial do not work while crafting." (L1058 — caller-side.)
 *
 * Worked example (rulebook L1088-1089, "John Carpenter" / Recurve Bow) —
 * replayed step by step in tests/engine/lyrian/crafting.test.ts:
 *   Bow (Two-Handed), "+5 bonus to his carpentry" (Carpenter class: "+5
 *   skill points to spend on Carpentry"), "a minimum of 30 crafting points
 *   to succeed" (catalog craftingPoints 30), "2 normal Pine Blocks" as
 *   material. Basic Craft rolls 6/7/4/3 → CP 11/23/32/40 (Rapid, 4 dice).
 *   "John wants a Recurve A Mod on his bow which requires a total of 50
 *   points." = item HP 30 + mod cost 20 ("Recurve (20 points)", Bow sheet).
 *   Steady Craft ("The crafting dice automatically is a 5") → "a 5 roll
 *   for 10 points added" → CP 50 (5th and last die). Carpenter's
 *   Modification A (Recurve) → "leaving him with 30 points" → 30 >= 30 →
 *   "John crafts a recurve bow."
 *
 * Design notes:
 * - expertiseBonus/modifiers are per-action caller inputs. The rulebook
 *   reads expertise at face value in the crafting example (L1066:
 *   Blacksmithing 5 + Longsword 10 = +15) while schema/skills
 *   getExpertiseBonus grants +2/point — the caller picks the rate ("only
 *   1 (the highest) expertise applies" is the caller's resolution); the
 *   engine adds only what it is given.
 * - Beginners Luck drops ONLY the Crafting Skill term; Expertise and
 *   Modifiers stay in the check formula ("D10 + Crafting Skill
 *   (+Expertise) + Modifiers" — the rulebook names only "your crafting
 *   skill" as dropped).
 * - Standard Finish's "or cannot be modified at all" clause (items with no
 *   mod slots) is GM/caller discretion — the engine tracks isUnmodified
 *   only, per the task's session shape.
 * - apply_mod gate: currentCp >= craftingHp + mod.craftingPoints ("requires
 *   a total of 50 points" in the worked example = item HP + mod cost);
 *   applying spends the mod's points and marks the item modified
 *   (Standard Finish disabled). Distinct mods stack (the Bow sheet carries
 *   A + B mod slots); the same mod twice is rejected. Mod slots themselves
 *   live in the item text (caller-side). apply_mod costs points, not dice.
 * - Material pools: the engine validates categories and pins market rates;
 *   carried unit pools are caller-side.
 * - isAlchemy comes from catalog craftingType === 'Alchemy' (58 items in
 *   the committed runtime catalog).
 */

import seedrandom from 'seedrandom';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "By default, when you initiate crafting you are give 5 'Crafting Dice'" (L1062). */
export const CRAFTING_DICE_START = 5;

/** "Steady Craft: ... The crafting dice automatically is a 5." (L1080). */
export const CRAFTING_STEADY_DIE_VALUE = 5;

/**
 * "Alchemists always craft at least 3 of the item and this is reflected in
 * the costs already." (L1054). The engine reports the canon minimum; the
 * listed costs already cover the batch, so nothing is multiplied.
 */
export const LYRIAN_ALCHEMY_BATCH_MIN = 3;

/** "A player cannot carry more than 1000 units of the same material." (L1094). */
export const LYRIAN_MATERIAL_CARRY_LIMIT = 1000;

/**
 * Canonical material categories: the rulebook type list (L1093) plus Junk,
 * named in the market-rate sentence (L1092) and the Gather interlude
 * action ("Food or Junk units", L990).
 */
export const LYRIAN_MATERIAL_CATEGORIES = [
  'ore',
  'wood',
  'botany',
  'hunter',
  'magical_fuel',
  'artifice_parts',
  'airship_parts',
  'food',
  'junk',
] as const;

export type LyrianMaterialCategory = (typeof LYRIAN_MATERIAL_CATEGORIES)[number];

/** Canon material examples (rulebook L1093, verbatim). */
export const LYRIAN_MATERIAL_DESCRIPTIONS: Record<
  LyrianMaterialCategory,
  string
> = {
  ore: 'Rocks, Gems, Minerals',
  wood: 'Lumber',
  botany: 'Plants, Herbs',
  hunter: 'Leather',
  magical_fuel: 'Magic Crystals, Magical Liquids',
  artifice_parts: 'Magical Technology Parts',
  airship_parts: 'Airship Parts',
  food: 'Meats, vegetables',
  // Junk carries no canon description; it is named only in the market-rate
  // sentence ("junk units which sell for 4 units for every clim", L1092).
  junk: 'Junk',
};

/**
 * "All Materials sell on the market on average for 2 units for every 1
 * Clim, with the exception of junk units which sell for 4 units for every
 * clim." (L1092).
 */
export const LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM: Record<
  LyrianMaterialCategory,
  number
> = {
  ore: 2,
  wood: 2,
  botany: 2,
  hunter: 2,
  magical_fuel: 2,
  artifice_parts: 2,
  airship_parts: 2,
  food: 2,
  junk: 4,
};

/**
 * The four rulebook "Crafting Actions" (L1074-1080) plus apply_mod, which
 * the task routes through the same entry point ("Now John uses Carpenter's
 * Modification A to add Recurve to his bow", L1089). apply_mod is not one
 * of the four ability entries — it costs points, not dice, and is gated by
 * mod uniqueness instead of the once-per-craft ability limit.
 */
export const LYRIAN_CRAFTING_ACTIONS = [
  'basic_craft',
  'beginners_luck',
  'standard_finish',
  'steady_craft',
  'apply_mod',
] as const;

export type LyrianCraftingActionId = (typeof LYRIAN_CRAFTING_ACTIONS)[number];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LyrianCraftingSessionStatus = 'active' | 'succeeded' | 'failed';

/** Why a craft failed (null on success). */
export type LyrianCraftingFailureReason =
  /** "Once you are out of crafting dice ... the crafting ends." (L1068). */
  | 'dice-exhausted'
  /** Ended by choice with dice remaining ("no more actions you wish to perform"). */
  | 'ended-early';

/** One material requirement (e.g. "2 normal Pine Blocks", L1088). */
export interface LyrianCraftingMaterialRequirement {
  /** Canonical material pool (ore, wood, botany, ...). */
  category: LyrianMaterialCategory;
  /** Specific material name (e.g. 'Pine Block', 'Chorpa Steak'). */
  name: string;
  /** Units required (the 1000-unit carry limit is caller-side). */
  units: number;
}

/** A modification offered by the item (e.g. Bow sheet "Recurve (20 points)"). */
export interface LyrianCraftingMod {
  /** Mod name (e.g. 'Recurve'). */
  name: string;
  /** Crafting points the mod costs (e.g. Recurve = 20). */
  craftingPoints: number;
}

/** A modification already applied during a session. */
export interface LyrianAppliedMod {
  name: string;
  craftingPoints: number;
}

export interface LyrianCraftingSessionInput {
  /** Item being crafted (e.g. 'Bow (Two-Handed)'). */
  itemName: string;
  /** The item's crafting HP — "the items crafting HP" (L1068); catalog craftingPoints. */
  craftingHp: number;
  /** Crafting skill bonus added to checks (e.g. Blacksmithing 5 → +5). */
  craftingSkill: number;
  /** Materials the crafter must pay to initiate the craft (L1050). */
  materialsRequired: LyrianCraftingMaterialRequirement[];
  /** Alchemy craft (catalog craftingType 'Alchemy') — 3x batch yield. */
  isAlchemy?: boolean;
}

/** A live crafting session. */
export interface LyrianCraftingSessionState {
  itemName: string;
  craftingHp: number;
  craftingSkill: number;
  materialsRequired: LyrianCraftingMaterialRequirement[];
  isAlchemy: boolean;
  /** False once a mod is applied — Standard Finish is then disabled. */
  isUnmodified: boolean;
  /** "'Crafting Dice', d10 dice" — starts at 5 (L1062). */
  craftingDiceRemaining: number;
  /** Crafting points accumulated toward the item's crafting HP. */
  currentCp: number;
  /**
   * Non-Rapid abilities already used ("you may only use each ability once
   * during a craft unless it has the Rapid keyword", L1070). Basic Craft
   * is Rapid and never tracked.
   */
  usedNonRapidAbilities: LyrianCraftingActionId[];
  appliedMods: LyrianAppliedMod[];
  status: LyrianCraftingSessionStatus;
}

export interface LyrianCraftingActionInput {
  action: LyrianCraftingActionId;
  /** apply_mod only: the modification being applied. */
  mod?: LyrianCraftingMod;
  /**
   * Expertise bonus for the crafting check ("(+Expertise)", L1064) — the
   * caller resolves the single highest matching expertise and its rate.
   */
  expertiseBonus?: number;
  /** Flat situational modifiers for the check ("+ Modifiers", L1064). */
  modifiers?: number;
  /** Deterministic RNG seed (seedrandom); ignored when rollD10 is given. */
  seed?: string;
  /** Injectable d10 roller (1-10) for reproducible tests; overrides seed. */
  rollD10?: () => number;
  /** Injectable raw [0,1) roller (CombatRNG shape); beats seed so dice ride
   *  the encounter stream. */
  random?: () => number;
}

/** The outcome of ending a craft (shared by Standard Finish and finalize). */
export interface LyrianCraftingResolution {
  status: 'succeeded' | 'failed';
  /** Items produced: the 3x alchemy batch on success, 1 otherwise, 0 on failure. */
  itemsCrafted: number;
  /** "You lose all materials used for crafting." (L1084) — true on failure. */
  materialsLost: boolean;
  failureReason: LyrianCraftingFailureReason | null;
}

export interface LyrianCraftingActionBreakdown {
  action: LyrianCraftingActionId;
  /** The d10s actually rolled (2 for Beginners Luck; none otherwise). */
  rolls: number[];
  /** Steady Craft's automatic die value ("The crafting dice automatically is a 5"). */
  fixedRoll: number | null;
  /** Crafting skill bonus applied to the check (0 when dropped by Beginners Luck). */
  craftingSkillBonus: number;
  expertiseBonus: number;
  modifiers: number;
  /** Net crafting-point change (negative for apply_mod). */
  cpDelta: number;
  /** Crafting dice spent by the action. */
  diceSpent: number;
  /** Set when the action ends the craft (Standard Finish). */
  resolution: LyrianCraftingResolution | null;
}

export interface LyrianCraftingActionResult {
  /** Updated session state (never a mutation of the input). */
  state: LyrianCraftingSessionState;
  breakdown: LyrianCraftingActionBreakdown;
}

export interface LyrianCraftingFinalizeResult {
  /** Resolved session state (status 'succeeded' or 'failed'). */
  state: LyrianCraftingSessionState;
  itemsCrafted: number;
  materialsLost: boolean;
  failureReason: LyrianCraftingFailureReason | null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function requireActive(state: LyrianCraftingSessionState): void {
  if (state.status !== 'active') {
    throw new Error(
      `Crafting session for '${state.itemName}' is already ${state.status} ` +
        `(crafting has ended).`,
    );
  }
}

function requireDice(
  state: LyrianCraftingSessionState,
  count: number,
  actionLabel: string,
): void {
  if (state.craftingDiceRemaining < count) {
    throw new Error(
      `${actionLabel} needs ${count} crafting dice but '${state.itemName}' ` +
        `has ${state.craftingDiceRemaining} left ("By default, when you ` +
        `initiate crafting you are give 5 'Crafting Dice'").`,
    );
  }
}

function requireNonRapidUnused(
  state: LyrianCraftingSessionState,
  action: LyrianCraftingActionId,
): void {
  if (state.usedNonRapidAbilities.includes(action)) {
    throw new Error(
      `'${action}' was already used during this craft of ` +
        `'${state.itemName}' ("When crafting, you may only use each ability ` +
        `once during a craft unless it has the Rapid keyword").`,
    );
  }
}

/**
 * Resolve an ended craft:
 * - "Your final crafting points must be equal to the items crafting HP in
 *   order to complete it." (L1068) — read as >= per the rulebook's own
 *   worked example (32/40/50 against a 30-point bow "already has enough").
 * - "Alchemists always craft at least 3 of the item and this is reflected
 *   in the costs already." (L1054) — the 3x batch on success.
 * - "If you end your crafting and your crafting points does not equal the
 *   items crafting HP, then the craft fails.  You lose all materials used
 *   for crafting." (L1084)
 */
function resolveCraftingSession(
  state: LyrianCraftingSessionState,
): LyrianCraftingResolution {
  const succeeded = state.currentCp >= state.craftingHp;
  return {
    status: succeeded ? 'succeeded' : 'failed',
    itemsCrafted: succeeded
      ? state.isAlchemy
        ? LYRIAN_ALCHEMY_BATCH_MIN
        : 1
      : 0,
    materialsLost: !succeeded,
    failureReason: succeeded
      ? null
      : state.craftingDiceRemaining === 0
        ? 'dice-exhausted'
        : 'ended-early',
  };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Initiate a crafting session: "To initiate a crafting phase you must pay
 * the item crafting cost which is designated as 'Material'" (L1050). The
 * crafter receives the default 5 Crafting Dice (L1062) and starts at 0
 * crafting points.
 */
export function createCraftingSession(
  input: LyrianCraftingSessionInput,
): LyrianCraftingSessionState {
  if (!input.itemName) {
    throw new Error(`Crafting session is missing an item name.`);
  }
  if (!Number.isInteger(input.craftingHp) || input.craftingHp < 1) {
    throw new Error(
      `Crafting '${input.itemName}' needs an integer crafting HP of at ` +
        `least 1 ("Your final crafting points must be equal to the items ` +
        `crafting HP in order to complete it").`,
    );
  }
  if (!Number.isInteger(input.craftingSkill)) {
    throw new Error(
      `Crafting skill for '${input.itemName}' must be an integer (e.g. ` +
        `Blacksmithing 5, or Blacksmithing 5 + Longsword expertise 10 = +15).`,
    );
  }
  for (const requirement of input.materialsRequired) {
    if (!Object.hasOwn(LYRIAN_MATERIAL_DESCRIPTIONS, requirement.category)) {
      throw new Error(
        `Unknown material category '${requirement.category}' for ` +
          `'${input.itemName}' (expected one of: ` +
          `${LYRIAN_MATERIAL_CATEGORIES.join(', ')}).`,
      );
    }
    if (!requirement.name) {
      throw new Error(
        `Material requirement for '${input.itemName}' is missing a material name.`,
      );
    }
    if (!Number.isInteger(requirement.units) || requirement.units < 1) {
      throw new Error(
        `Material '${requirement.name}' for '${input.itemName}' needs an ` +
          `integer unit count of at least 1.`,
      );
    }
  }
  return {
    itemName: input.itemName,
    craftingHp: input.craftingHp,
    craftingSkill: input.craftingSkill,
    materialsRequired: input.materialsRequired.map((req) => ({ ...req })),
    isAlchemy: input.isAlchemy ?? false,
    isUnmodified: true,
    craftingDiceRemaining: CRAFTING_DICE_START,
    currentCp: 0,
    usedNonRapidAbilities: [],
    appliedMods: [],
    status: 'active',
  };
}

/**
 * Execute one crafting action. The crafting check is "D10 + Crafting Skill
 * (+Expertise) + Modifiers" (L1064); Steady Craft forces the die to 5
 * (L1080); Beginners Luck rolls two d10s, picks the highest and adds no
 * crafting skill (L1076); Standard Finish doubles CP and ends the craft
 * (L1078); apply_mod spends the mod's points and marks the item modified
 * (L1089 worked example).
 */
export function executeCraftingAction(
  state: LyrianCraftingSessionState,
  input: LyrianCraftingActionInput,
): LyrianCraftingActionResult {
  requireActive(state);
  if (
    !(LYRIAN_CRAFTING_ACTIONS as readonly string[]).includes(input.action)
  ) {
    throw new Error(
      `Unknown crafting action '${String(input.action)}' (expected ` +
        `${LYRIAN_CRAFTING_ACTIONS.map((action) => `'${action}'`).join(', ')}.`,
    );
  }

  // One rng stream per action call so multi-roll actions (Beginners Luck)
  // get distinct deterministic rolls from the same seed.
  const seededRng = !input.rollD10 && !input.random && input.seed ? seedrandom(input.seed) : null;
  const rollD10 = (): number => {
    if (input.rollD10) return input.rollD10();
    if (input.random) return Math.floor(input.random() * 10) + 1;
    if (seededRng) return Math.floor(seededRng() * 10) + 1;
    return Math.floor(Math.random() * 10) + 1;
  };

  const expertiseBonus = input.expertiseBonus ?? 0;
  const modifiers = input.modifiers ?? 0;

  switch (input.action) {
    // "Basic Craft:  Rapid. 1 Crafting Dice.  You add a crafting check to
    // the item." (L1074) — Rapid: exempt from the once-per-craft limit.
    case 'basic_craft': {
      requireDice(state, 1, 'Basic Craft');
      const roll = rollD10();
      const cpGained = roll + state.craftingSkill + expertiseBonus + modifiers;
      return {
        state: {
          ...state,
          currentCp: state.currentCp + cpGained,
          craftingDiceRemaining: state.craftingDiceRemaining - 1,
        },
        breakdown: {
          action: 'basic_craft',
          rolls: [roll],
          fixedRoll: null,
          craftingSkillBonus: state.craftingSkill,
          expertiseBonus,
          modifiers,
          cpDelta: cpGained,
          diceSpent: 1,
          resolution: null,
        },
      };
    }

    // "Beginners Luck: 1 Crafting Dice.  You do not add your crafting skill
    // to the check, but you roll two d10s and pick the highest one." (L1076)
    case 'beginners_luck': {
      requireNonRapidUnused(state, 'beginners_luck');
      requireDice(state, 1, 'Beginners Luck');
      const rolls = [rollD10(), rollD10()];
      const best = Math.max(rolls[0], rolls[1]);
      const cpGained = best + expertiseBonus + modifiers;
      return {
        state: {
          ...state,
          currentCp: state.currentCp + cpGained,
          craftingDiceRemaining: state.craftingDiceRemaining - 1,
          usedNonRapidAbilities: [
            ...state.usedNonRapidAbilities,
            'beginners_luck',
          ],
        },
        breakdown: {
          action: 'beginners_luck',
          rolls,
          fixedRoll: null,
          craftingSkillBonus: 0,
          expertiseBonus,
          modifiers,
          cpDelta: cpGained,
          diceSpent: 1,
          resolution: null,
        },
      };
    }

    // "Standard Finish: 2 Crafting Dice.  Double the current crafting
    // points and end crafting. Cannot be used if the item being crafted has
    // been modified beyond it's base form or cannot be modified at all."
    // (L1078) — the "cannot be modified at all" clause (items with no mod
    // slots) is caller-side; the engine gates on isUnmodified.
    case 'standard_finish': {
      requireNonRapidUnused(state, 'standard_finish');
      if (!state.isUnmodified) {
        throw new Error(
          `Standard Finish cannot be used on '${state.itemName}': the item ` +
            `has been modified beyond its base form ("Cannot be used if the ` +
            `item being crafted has been modified beyond it's base form or ` +
            `cannot be modified at all.").`,
        );
      }
      requireDice(state, 2, 'Standard Finish');
      const cpDelta = state.currentCp; // the doubling increment
      const ended: LyrianCraftingSessionState = {
        ...state,
        currentCp: state.currentCp * 2,
        craftingDiceRemaining: state.craftingDiceRemaining - 2,
        usedNonRapidAbilities: [
          ...state.usedNonRapidAbilities,
          'standard_finish',
        ],
      };
      const resolution = resolveCraftingSession(ended);
      return {
        state: { ...ended, status: resolution.status },
        breakdown: {
          action: 'standard_finish',
          rolls: [],
          fixedRoll: null,
          craftingSkillBonus: 0,
          expertiseBonus: 0,
          modifiers: 0,
          cpDelta,
          diceSpent: 2,
          resolution,
        },
      };
    }

    // "Steady Craft: 1 Crafting Dice.  You add a crafting check to the
    // item.  The crafting dice automatically is a 5." (L1080)
    case 'steady_craft': {
      requireNonRapidUnused(state, 'steady_craft');
      requireDice(state, 1, 'Steady Craft');
      const cpGained =
        CRAFTING_STEADY_DIE_VALUE +
        state.craftingSkill +
        expertiseBonus +
        modifiers;
      return {
        state: {
          ...state,
          currentCp: state.currentCp + cpGained,
          craftingDiceRemaining: state.craftingDiceRemaining - 1,
          usedNonRapidAbilities: [...state.usedNonRapidAbilities, 'steady_craft'],
        },
        breakdown: {
          action: 'steady_craft',
          rolls: [],
          fixedRoll: CRAFTING_STEADY_DIE_VALUE,
          craftingSkillBonus: state.craftingSkill,
          expertiseBonus,
          modifiers,
          cpDelta: cpGained,
          diceSpent: 1,
          resolution: null,
        },
      };
    }

    // apply_mod — "Now John uses Carpenter's Modification A to add Recurve
    // to his bow, leaving him with 30 points." (L1089): the mod requires a
    // TOTAL of item HP + mod points, spends the mod's points, and marks the
    // item modified (disabling Standard Finish). No dice are spent.
    case 'apply_mod': {
      const mod = input.mod;
      if (!mod) {
        throw new Error(
          `apply_mod requires a mod { name, craftingPoints } for ` +
            `'${state.itemName}'.`,
        );
      }
      if (!mod.name) {
        throw new Error(`Crafting mod for '${state.itemName}' is missing a name.`);
      }
      if (!Number.isInteger(mod.craftingPoints) || mod.craftingPoints < 1) {
        throw new Error(
          `Crafting mod '${mod.name}' needs an integer point cost of at ` +
            `least 1 (e.g. "Recurve (20 points)", Bow sheet).`,
        );
      }
      if (state.appliedMods.some((applied) => applied.name === mod.name)) {
        throw new Error(
          `Modification '${mod.name}' is already applied to ` +
            `'${state.itemName}'.`,
        );
      }
      const totalRequired = state.craftingHp + mod.craftingPoints;
      if (state.currentCp < totalRequired) {
        throw new Error(
          `'${mod.name}' requires a total of ${totalRequired} crafting ` +
            `points (item ${state.craftingHp} + mod ${mod.craftingPoints}) ` +
            `but '${state.itemName}' has only ${state.currentCp}.`,
        );
      }
      return {
        state: {
          ...state,
          currentCp: state.currentCp - mod.craftingPoints,
          isUnmodified: false,
          appliedMods: [
            ...state.appliedMods,
            { name: mod.name, craftingPoints: mod.craftingPoints },
          ],
        },
        breakdown: {
          action: 'apply_mod',
          rolls: [],
          fixedRoll: null,
          craftingSkillBonus: 0,
          expertiseBonus: 0,
          modifiers: 0,
          cpDelta: -mod.craftingPoints,
          diceSpent: 0,
          resolution: null,
        },
      };
    }

    default:
      throw new Error(
        `Unknown crafting action '${String(input.action)}' for ` +
          `'${state.itemName}'.`,
      );
  }
}

/**
 * End the crafting session: "Once you are out of crafting dice and have no
 * more actions you wish to perform during crafting, the crafting ends."
 * (L1068). Current CP >= crafting HP succeeds (with the 3x alchemy batch);
 * anything else fails and "You lose all materials used for crafting."
 * (L1084).
 */
export function finalizeCraftingSession(
  state: LyrianCraftingSessionState,
): LyrianCraftingFinalizeResult {
  requireActive(state);
  const resolution = resolveCraftingSession(state);
  return {
    state: { ...state, status: resolution.status },
    itemsCrafted: resolution.itemsCrafted,
    materialsLost: resolution.materialsLost,
    failureReason: resolution.failureReason,
  };
}