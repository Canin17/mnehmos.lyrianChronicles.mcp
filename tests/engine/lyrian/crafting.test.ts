/**
 * Lyrian Chronicles v0.13.3 — Crafting Session engine tests (P10.2).
 *
 * Canon: rulebook-0.13.3.md § "Crafting & Gathering" (L1044-1094):
 * - Crafting Time: "By default, when you initiate crafting you are give 5
 *   'Crafting Dice', d10 dice that are used to determine the crafting
 *   result." (L1062, "you are give" grammar kept verbatim.) The check:
 *   "D10 + Crafting Skill (+Expertise) + Modifiers" (L1064).
 * - "Your final crafting points must be equal to the items crafting HP in
 *   order to complete it. Once you are out of crafting dice and have no
 *   more actions you wish to perform during crafting, the crafting ends."
 *   (L1068). The rulebook's own worked example treats "equal" as "at
 *   least" (John Carpenter reaches 32/40/50 against a 30-point bow:
 *   "already has enough crafting points"), so the engine resolves >=.
 * - "When crafting, you may only use each ability once during a craft
 *   unless it has the Rapid keyword." (L1070). Only Basic Craft is Rapid
 *   ("Basic Craft:  Rapid. 1 Crafting Dice.", L1074; Rapid keyword:
 *   sheet-keywords-0.13.3.md "This ability can be used more than once per
 *   turn").
 * - Crafting Actions (L1074-1080), verbatim:
 *   - "Beginners Luck: 1 Crafting Dice.  You do not add your crafting
 *     skill to the check, but you roll two d10s and pick the highest one."
 *   - "Standard Finish: 2 Crafting Dice.  Double the current crafting
 *     points and end crafting. Cannot be used if the item being crafted
 *     has been modified beyond it's base form or cannot be modified at
 *     all. (for example, by adding a +1 power bonus to it via
 *     blacksmithing)."
 *   - "Steady Craft: 1 Crafting Dice.  You add a crafting check to the
 *     item.  The crafting dice automatically is a 5."
 * - Failed Crafting: "If you end your crafting and your crafting points
 *   does not equal the items crafting HP, then the craft fails.  You lose
 *   all materials used for crafting." (L1084)
 * - Alchemy: "Alchemists must pay the listed unit materials as well as
 *   the required herbs listed in the item they craft. Alchemists always
 *   craft at least 3 of the item and this is reflected in the costs
 *   already." (L1054)
 * - Materials (L1092-1094): "All Materials sell on the market on average
 *   for 2 units for every 1 Clim, with the exception of junk units which
 *   sell for 4 units for every clim." + the type list (Airship Parts,
 *   Artifice Parts, Botany, Hunter, Magical Fuel, Ore, Wood, Food) +
 *   "A player cannot carry more than 1000 units of the same material."
 *   Junk is named in the market-rate sentence and in the Gather interlude
 *   action ("Food or Junk units", L990).
 * - Worked example (L1088-1089), the "John Carpenter" Recurve Bow:
 *   replayed step by step below.
 *
 * Catalog cross-check (config/lyrian-v0.13.3-runtime.json): Bow
 * (Two-Handed) carries craftingPoints 30 (=== the rulebook example's
 * "minimum of 30 crafting points"), craftingType 'Carpentry', and the
 * "Recurve (20 points)" A mod; 58 items carry craftingType 'Alchemy'.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CRAFTING_DICE_START,
  CRAFTING_STEADY_DIE_VALUE,
  LYRIAN_ALCHEMY_BATCH_MIN,
  LYRIAN_CRAFTING_ACTIONS,
  LYRIAN_MATERIAL_CARRY_LIMIT,
  LYRIAN_MATERIAL_CATEGORIES,
  LYRIAN_MATERIAL_DESCRIPTIONS,
  LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM,
  createCraftingSession,
  executeCraftingAction,
  finalizeCraftingSession,
  type LyrianCraftingSessionInput,
} from '../../../src/engine/lyrian/crafting';
import { findLyrianItem } from '../../../src/content/lyrian-catalog';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * The rulebook worked example (L1088): Bow (Two-Handed), "+5 bonus to his
 * carpentry" (Carpenter class: "+5 skill points to spend on Carpentry"),
 * "a minimum of 30 crafting points to succeed" (catalog craftingPoints 30),
 * "2 normal Pine Blocks as his material" (wood).
 */
const bowInput: LyrianCraftingSessionInput = {
  itemName: 'Bow (Two-Handed)',
  craftingHp: 30,
  craftingSkill: 5,
  materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
};

/** The Bow sheet's A mod: "Recurve (20 points): Range increased by 60ft." */
const recurveMod = { name: 'Recurve', craftingPoints: 20 };

/** The Bow sheet's B mod: "Shortbow (25 points): ...". */
const shortbowMod = { name: 'Shortbow', craftingPoints: 25 };

/** Scripted d10 roller (one roll per call, in order). */
const scriptedRolls = (...rolls: number[]) => {
  let index = 0;
  return () => rolls[index++];
};

/** Fresh bow session (rulebook worked example). */
const freshBow = () => createCraftingSession(bowInput);

/** Normalize wiki-export quirks (nbsp/doubled spaces, curly quotes). */
const canon = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .trim();

// ---------------------------------------------------------------------------
// Canon constants & material pools
// ---------------------------------------------------------------------------

describe('canon constants (rulebook-0.13.3.md)', () => {
  it('pins the crafting dice start, steady die value and alchemy batch', () => {
    // "you are give 5 'Crafting Dice'" (L1062)
    expect(CRAFTING_DICE_START).toBe(5);
    // "The crafting dice automatically is a 5." (L1080)
    expect(CRAFTING_STEADY_DIE_VALUE).toBe(5);
    // "Alchemists always craft at least 3 of the item" (L1054)
    expect(LYRIAN_ALCHEMY_BATCH_MIN).toBe(3);
    // "cannot carry more than 1000 units of the same material" (L1094)
    expect(LYRIAN_MATERIAL_CARRY_LIMIT).toBe(1000);
  });

  it('pins the crafting action set (4 rulebook actions + apply_mod)', () => {
    expect([...LYRIAN_CRAFTING_ACTIONS]).toEqual([
      'basic_craft',
      'beginners_luck',
      'standard_finish',
      'steady_craft',
      'apply_mod',
    ]);
  });
});

describe('material pools & market rates (rulebook-0.13.3.md L1092-1094)', () => {
  it('pins the canonical material categories', () => {
    expect([...LYRIAN_MATERIAL_CATEGORIES]).toEqual([
      'ore',
      'wood',
      'botany',
      'hunter',
      'magical_fuel',
      'artifice_parts',
      'airship_parts',
      'food',
      'junk',
    ]);
  });

  it('pins the canon material descriptions', () => {
    // L1093: "Airship Parts: Airship Parts Artifice Parts: Magical
    // Technology Parts Botany:  Plants, Herbs Hunter:  Leather Magical
    // Fuel: Magic Crystals, Magical Liquids Ore:  Rocks, Gems, Minerals
    // Wood: Lumber Food: Meats, vegetables"
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.ore).toBe('Rocks, Gems, Minerals');
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.wood).toBe('Lumber');
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.botany).toBe('Plants, Herbs');
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.hunter).toBe('Leather');
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.magical_fuel).toBe(
      'Magic Crystals, Magical Liquids',
    );
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.artifice_parts).toBe(
      'Magical Technology Parts',
    );
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.airship_parts).toBe('Airship Parts');
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.food).toBe('Meats, vegetables');
    // Junk carries no canon description (named only in the market sentence).
    expect(LYRIAN_MATERIAL_DESCRIPTIONS.junk).toBe('Junk');
  });

  it('sells materials at 2 units per Clim, junk at 4 (L1092)', () => {
    // "All Materials sell on the market on average for 2 units for every
    // 1 Clim, with the exception of junk units which sell for 4 units for
    // every clim."
    for (const category of LYRIAN_MATERIAL_CATEGORIES) {
      const expected = category === 'junk' ? 4 : 2;
      expect(LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM[category]).toBe(
        expected,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// createCraftingSession
// ---------------------------------------------------------------------------

describe('createCraftingSession', () => {
  it('seeds a fresh active session with 5 crafting dice and 0 CP', () => {
    expect(createCraftingSession(bowInput)).toEqual({
      itemName: 'Bow (Two-Handed)',
      craftingHp: 30,
      craftingSkill: 5,
      materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
      isAlchemy: false,
      isUnmodified: true,
      craftingDiceRemaining: 5,
      currentCp: 0,
      usedNonRapidAbilities: [],
      appliedMods: [],
      status: 'active',
    });
  });

  it('carries the isAlchemy flag (catalog craftingType "Alchemy")', () => {
    const session = createCraftingSession({
      ...bowInput,
      itemName: 'Blood Elixir',
      isAlchemy: true,
    });
    expect(session.isAlchemy).toBe(true);
  });

  it('validates the item target', () => {
    expect(() =>
      createCraftingSession({ ...bowInput, itemName: '' }),
    ).toThrow(/missing an item name/);
    expect(() =>
      createCraftingSession({ ...bowInput, craftingHp: 0 }),
    ).toThrow(/integer crafting HP/);
    expect(() =>
      createCraftingSession({ ...bowInput, craftingHp: -5 }),
    ).toThrow(/integer crafting HP/);
    expect(() =>
      createCraftingSession({ ...bowInput, craftingHp: 2.5 }),
    ).toThrow(/integer crafting HP/);
    expect(() =>
      createCraftingSession({ ...bowInput, craftingSkill: 2.5 }),
    ).toThrow(/must be an integer/);
  });

  it('validates material requirements against the canonical categories', () => {
    expect(() =>
      createCraftingSession({
        ...bowInput,
        materialsRequired: [
          { category: 'mithril' as never, name: 'Mithril', units: 1 },
        ],
      }),
    ).toThrow(/Unknown material category/);
    expect(() =>
      createCraftingSession({
        ...bowInput,
        materialsRequired: [{ category: 'wood', name: '', units: 1 }],
      }),
    ).toThrow(/missing a material name/);
    expect(() =>
      createCraftingSession({
        ...bowInput,
        materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 0 }],
      }),
    ).toThrow(/integer unit count/);
  });
});

// ---------------------------------------------------------------------------
// executeCraftingAction — basic_craft (Rapid)
// ---------------------------------------------------------------------------

describe('executeCraftingAction — basic_craft', () => {
  it('adds d10 + crafting skill + expertise + modifiers and spends 1 die', () => {
    const session = freshBow();
    const result = executeCraftingAction(session, {
      action: 'basic_craft',
      expertiseBonus: 2,
      modifiers: 1,
      rollD10: scriptedRolls(6),
    });
    // "D10 + Crafting Skill (+Expertise) + Modifiers" (L1064): 6+5+2+1
    expect(result.breakdown).toEqual({
      action: 'basic_craft',
      rolls: [6],
      fixedRoll: null,
      craftingSkillBonus: 5,
      expertiseBonus: 2,
      modifiers: 1,
      cpDelta: 14,
      diceSpent: 1,
      resolution: null,
    });
    expect(result.state.currentCp).toBe(14);
    expect(result.state.craftingDiceRemaining).toBe(4);
    expect(result.state.status).toBe('active');
  });

  it('is Rapid — exempt from the once-per-craft limit', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state;
    }
    expect(session.currentCp).toBe(75); // 5 x (10 + 5)
    expect(session.craftingDiceRemaining).toBe(0);
    // "you may only use each ability once during a craft unless it has the
    // Rapid keyword" — Basic Craft never lands in the tracker.
    expect(session.usedNonRapidAbilities).toEqual([]);
  });

  it('never mutates the input state', () => {
    const before = freshBow();
    const snapshot = JSON.parse(JSON.stringify(before));
    executeCraftingAction(before, {
      action: 'basic_craft',
      rollD10: scriptedRolls(6),
    });
    expect(before).toEqual(snapshot);
  });

  it('rejects an unknown action', () => {
    expect(() =>
      executeCraftingAction(freshBow(), {
        action: 'hack_craft' as never,
      }),
    ).toThrow(/Unknown crafting action/);
  });
});

// ---------------------------------------------------------------------------
// executeCraftingAction — beginners_luck (once per craft)
// ---------------------------------------------------------------------------

describe('executeCraftingAction — beginners_luck', () => {
  it('rolls two d10s, picks the highest, and adds NO crafting skill', () => {
    const session = freshBow();
    const result = executeCraftingAction(session, {
      action: 'beginners_luck',
      expertiseBonus: 2,
      modifiers: 1,
      rollD10: scriptedRolls(3, 8),
    });
    // "You do not add your crafting skill to the check, but you roll two
    // d10s and pick the highest one." (L1076) — expertise and modifiers
    // stay in the check formula; max(3, 8) + 2 + 1 = 11 (skill 5 NOT added).
    expect(result.breakdown).toEqual({
      action: 'beginners_luck',
      rolls: [3, 8],
      fixedRoll: null,
      craftingSkillBonus: 0,
      expertiseBonus: 2,
      modifiers: 1,
      cpDelta: 11,
      diceSpent: 1,
      resolution: null,
    });
    expect(result.state.currentCp).toBe(11);
    expect(result.state.craftingDiceRemaining).toBe(4);
    expect(result.state.usedNonRapidAbilities).toEqual(['beginners_luck']);
  });

  it('is once per craft (no Rapid keyword)', () => {
    const session = executeCraftingAction(freshBow(), {
      action: 'beginners_luck',
      rollD10: scriptedRolls(5, 6),
    }).state;
    expect(() =>
      executeCraftingAction(session, {
        action: 'beginners_luck',
        rollD10: scriptedRolls(5, 6),
      }),
    ).toThrow(/already used during this craft/);
  });
});

// ---------------------------------------------------------------------------
// executeCraftingAction — steady_craft (fixed 5)
// ---------------------------------------------------------------------------

describe('executeCraftingAction — steady_craft', () => {
  it('adds the automatic 5 plus skill + expertise + modifiers, spending 1 die', () => {
    const session = freshBow();
    const result = executeCraftingAction(session, {
      action: 'steady_craft',
      expertiseBonus: 2,
      modifiers: 1,
    });
    // "Steady Craft: 1 Crafting Dice.  You add a crafting check to the
    // item.  The crafting dice automatically is a 5." (L1080): 5+5+2+1
    expect(result.breakdown).toEqual({
      action: 'steady_craft',
      rolls: [], // no d10 is rolled
      fixedRoll: 5,
      craftingSkillBonus: 5,
      expertiseBonus: 2,
      modifiers: 1,
      cpDelta: 13,
      diceSpent: 1,
      resolution: null,
    });
    expect(result.state.currentCp).toBe(13);
    expect(result.state.craftingDiceRemaining).toBe(4);
    expect(result.state.usedNonRapidAbilities).toEqual(['steady_craft']);
  });

  it('is once per craft (no Rapid keyword)', () => {
    const session = executeCraftingAction(freshBow(), {
      action: 'steady_craft',
    }).state;
    expect(() =>
      executeCraftingAction(session, { action: 'steady_craft' }),
    ).toThrow(/already used during this craft/);
  });
});

// ---------------------------------------------------------------------------
// executeCraftingAction — standard_finish (2x CP, ends crafting)
// ---------------------------------------------------------------------------

describe('executeCraftingAction — standard_finish', () => {
  it('doubles the current crafting points, spends 2 dice and ends the craft', () => {
    let session = executeCraftingAction(freshBow(), {
      action: 'basic_craft',
      rollD10: scriptedRolls(7),
    }).state; // CP 12, dice 4
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(7),
    }).state; // CP 24, dice 3
    // "Standard Finish: 2 Crafting Dice.  Double the current crafting
    // points and end crafting." (L1078)
    const result = executeCraftingAction(session, {
      action: 'standard_finish',
    });
    expect(result.breakdown).toEqual({
      action: 'standard_finish',
      rolls: [],
      fixedRoll: null,
      craftingSkillBonus: 0,
      expertiseBonus: 0,
      modifiers: 0,
      cpDelta: 24, // the doubling increment
      diceSpent: 2,
      resolution: {
        status: 'succeeded', // 24 * 2 = 48 >= 30
        itemsCrafted: 1,
        materialsLost: false,
        failureReason: null,
      },
    });
    expect(result.state.currentCp).toBe(48);
    expect(result.state.craftingDiceRemaining).toBe(1);
    expect(result.state.status).toBe('succeeded');
    expect(result.state.usedNonRapidAbilities).toEqual(['standard_finish']);
  });

  it('fails (materials lost) when the doubled CP still misses the HP', () => {
    const session = executeCraftingAction(freshBow(), {
      action: 'basic_craft',
      rollD10: scriptedRolls(7),
    }).state; // CP 12
    const result = executeCraftingAction(session, {
      action: 'standard_finish',
    }); // 24 < 30
    expect(result.state.status).toBe('failed');
    expect(result.breakdown.resolution).toEqual({
      status: 'failed',
      itemsCrafted: 0,
      materialsLost: true,
      failureReason: 'ended-early', // dice remained (3) — ended by choice
    });
  });

  it('applies the 3x alchemy batch when a standard finish completes alchemy', () => {
    let session = executeCraftingAction(
      createCraftingSession({ ...bowInput, itemName: 'Blood Elixir', isAlchemy: true }),
      { action: 'basic_craft', rollD10: scriptedRolls(10) },
    ).state; // CP 15, dice 4
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state; // CP 30, dice 3
    const result = executeCraftingAction(session, {
      action: 'standard_finish',
    }); // 60 >= 30 -> succeeded
    expect(result.state.status).toBe('succeeded');
    // "Alchemists always craft at least 3 of the item" (L1054).
    expect(result.breakdown.resolution?.itemsCrafted).toBe(3);
  });

  it('cannot be used on a modified item', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state; // CP 75, dice 0
    }
    session = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: recurveMod,
    }).state; // CP 55, modified
    expect(() =>
      executeCraftingAction(session, { action: 'standard_finish' }),
    ).toThrow(/modified beyond its base form/);
  });

  it('needs 2 crafting dice remaining', () => {
    let session = freshBow();
    for (let i = 0; i < 4; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state; // dice 1 left
    }
    expect(() =>
      executeCraftingAction(session, { action: 'standard_finish' }),
    ).toThrow(/needs 2 crafting dice/);
  });
});

// ---------------------------------------------------------------------------
// executeCraftingAction — apply_mod
// ---------------------------------------------------------------------------

describe('executeCraftingAction — apply_mod', () => {
  it('requires a total of item HP + mod points ("requires a total of 50 points")', () => {
    // Worked example: "John wants a Recurve A Mod on his bow which requires
    // a total of 50 points." = item crafting HP 30 + mod cost 20. A fresh
    // session (CP 0) misses the gate.
    expect(() =>
      executeCraftingAction(freshBow(), {
        action: 'apply_mod',
        mod: recurveMod,
      }),
    ).toThrow(/requires a total of 50 crafting points/);
  });

  it('spends the mod points, marks the item modified and disables Standard Finish', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state; // CP 75, dice 0
    }
    const result = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: recurveMod,
    });
    // Worked example: "Now John uses Carpenter's Modification A to add
    // Recurve to his bow, leaving him with 30 points." (L1089)
    expect(result.breakdown).toEqual({
      action: 'apply_mod',
      rolls: [],
      fixedRoll: null,
      craftingSkillBonus: 0,
      expertiseBonus: 0,
      modifiers: 0,
      cpDelta: -20,
      diceSpent: 0, // mods cost points, not dice
      resolution: null,
    });
    expect(result.state.currentCp).toBe(55);
    expect(result.state.isUnmodified).toBe(false);
    expect(result.state.appliedMods).toEqual([recurveMod]);
    expect(result.state.craftingDiceRemaining).toBe(0); // no dice spent
  });

  it('stacks distinct mods (the Bow sheet carries A + B mod slots)', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state; // CP 75, dice 0
    }
    session = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: recurveMod,
    }).state; // 75 >= 30+20 -> CP 55
    session = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: shortbowMod,
    }).state; // 55 >= 30+25 -> CP 30
    expect(session.appliedMods).toEqual([recurveMod, shortbowMod]);
    expect(session.currentCp).toBe(30);
    const finalized = finalizeCraftingSession(session);
    expect(finalized.state.status).toBe('succeeded'); // 30 >= 30
    expect(finalized.itemsCrafted).toBe(1);
  });

  it('rejects the same mod twice, a missing mod and bad point costs', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state; // CP 75
    }
    session = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: recurveMod,
    }).state; // CP 55
    expect(() =>
      executeCraftingAction(session, { action: 'apply_mod', mod: recurveMod }),
    ).toThrow(/already applied/);
    expect(() =>
      executeCraftingAction(session, { action: 'apply_mod' }),
    ).toThrow(/requires a mod/);
    expect(() =>
      executeCraftingAction(session, {
        action: 'apply_mod',
        mod: { name: 'Free Mod', craftingPoints: 0 },
      }),
    ).toThrow(/integer point cost/);
    expect(() =>
      executeCraftingAction(session, {
        action: 'apply_mod',
        mod: { name: 'Heavy Mod', craftingPoints: 2.5 },
      }),
    ).toThrow(/integer point cost/);
  });
});

// ---------------------------------------------------------------------------
// Dice exhaustion & terminal sessions
// ---------------------------------------------------------------------------

describe('crafting dice exhaustion & terminal sessions', () => {
  it('runs out of crafting dice after 5 actions', () => {
    let session = freshBow();
    for (let i = 0; i < 5; i += 1) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }).state;
    }
    expect(session.craftingDiceRemaining).toBe(0);
    expect(() =>
      executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }),
    ).toThrow(/needs 1 crafting dice/);
  });

  it('rejects actions and re-finalization on a resolved session', () => {
    let session = freshBow();
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state;
    const finalized = finalizeCraftingSession(session); // 15 < 30 -> failed
    expect(finalized.state.status).toBe('failed');
    expect(() =>
      executeCraftingAction(finalized.state, {
        action: 'basic_craft',
        rollD10: scriptedRolls(10),
      }),
    ).toThrow(/already failed/);
    expect(() =>
      finalizeCraftingSession(finalized.state),
    ).toThrow(/already failed/);
  });
});

// ---------------------------------------------------------------------------
// finalizeCraftingSession
// ---------------------------------------------------------------------------

describe('finalizeCraftingSession', () => {
  it('succeeds when currentCp >= craftingHp (1 item, materials kept)', () => {
    let session = freshBow();
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state; // CP 15
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state; // CP 30 >= 30
    const result = finalizeCraftingSession(session);
    expect(result.state.status).toBe('succeeded');
    expect(result.itemsCrafted).toBe(1);
    expect(result.materialsLost).toBe(false);
    expect(result.failureReason).toBeNull();
  });

  it('yields the 3x batch on a successful alchemy craft', () => {
    let session = createCraftingSession({
      ...bowInput,
      itemName: 'Blood Elixir',
      isAlchemy: true,
    });
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state; // 15
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state; // 30
    const result = finalizeCraftingSession(session);
    expect(result.state.status).toBe('succeeded');
    // "Alchemists always craft at least 3 of the item and this is reflected
    // in the costs already." (L1054) — the engine reports the canon minimum.
    expect(result.itemsCrafted).toBe(LYRIAN_ALCHEMY_BATCH_MIN);
  });

  it('fails with materials lost when dice are exhausted below the HP', () => {
    let failSession = freshBow();
    for (let i = 0; i < 5; i += 1) {
      failSession = executeCraftingAction(failSession, {
        action: 'basic_craft',
        modifiers: -6,
        rollD10: scriptedRolls(1),
      }).state; // 1 + 5 - 6 = 0 CP per craft
    }
    expect(failSession.craftingDiceRemaining).toBe(0);
    const result = finalizeCraftingSession(failSession);
    expect(result.state.status).toBe('failed');
    // "If you end your crafting and your crafting points does not equal the
    // items crafting HP, then the craft fails.  You lose all materials used
    // for crafting." (L1084)
    expect(result.materialsLost).toBe(true);
    expect(result.failureReason).toBe('dice-exhausted');
    expect(result.itemsCrafted).toBe(0);
  });

  it('fails an early end (dice remaining, below HP) as ended-early', () => {
    let session = freshBow();
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(1),
    }).state; // CP 6, dice 4 — the player stops crafting
    const result = finalizeCraftingSession(session);
    expect(result.state.status).toBe('failed');
    expect(result.materialsLost).toBe(true);
    expect(result.failureReason).toBe('ended-early');
  });

  it('never mutates the input state', () => {
    let session = freshBow();
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(10),
    }).state;
    const snapshot = JSON.parse(JSON.stringify(session));
    finalizeCraftingSession(session);
    expect(session).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Deterministic RNG injection
// ---------------------------------------------------------------------------

describe('roll injection (rollD10 / seed)', () => {
  it('replays the same seeded rolls', () => {
    const first = executeCraftingAction(freshBow(), {
      action: 'basic_craft',
      seed: 'recurve-bow',
    });
    const second = executeCraftingAction(freshBow(), {
      action: 'basic_craft',
      seed: 'recurve-bow',
    });
    expect(second.breakdown.rolls).toEqual(first.breakdown.rolls);
    expect(second.state.currentCp).toBe(first.state.currentCp);
  });

  it('draws two distinct deterministic rolls for beginners luck', () => {
    const first = executeCraftingAction(freshBow(), {
      action: 'beginners_luck',
      seed: 'seed-two-rolls',
    });
    const second = executeCraftingAction(freshBow(), {
      action: 'beginners_luck',
      seed: 'seed-two-rolls',
    });
    expect(first.breakdown.rolls).toHaveLength(2);
    expect(second.breakdown.rolls).toEqual(first.breakdown.rolls);
  });

  it('prefers the injected roller over the seed', () => {
    const result = executeCraftingAction(freshBow(), {
      action: 'basic_craft',
      seed: 'recurve-bow',
      rollD10: scriptedRolls(9),
    });
    expect(result.breakdown.rolls).toEqual([9]);
  });
});

// ---------------------------------------------------------------------------
// The worked example — John Carpenter & the Recurve Bow (rulebook L1088-1089)
// ---------------------------------------------------------------------------

describe('John Carpenter Recurve Bow worked example (rulebook-0.13.3.md L1088-1089)', () => {
  it('replays every roll, the Recurve mod and the finished bow', () => {
    let session = freshBow();

    // "He starts with a basic craft and rolls a 6. With his 5 bonus, he is
    // now at an 11 Crafting points"
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(6),
    }).state;
    expect(session.currentCp).toBe(11);
    expect(session.craftingDiceRemaining).toBe(4);

    // "On his second basic craft he rolls a 7. Adding the 5 bonus again, we
    // add 12+11 and get to a total of 23."
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(7),
    }).state;
    expect(session.currentCp).toBe(23);
    expect(session.craftingDiceRemaining).toBe(3);

    // "For this third basic craft he rolls an 4. With the 5 bonus, we add 9
    // to the 23 and get a total of 32. John already has enough crafting
    // points to successfully craft the weapon."
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(4),
    }).state;
    expect(session.currentCp).toBe(32);
    expect(session.craftingDiceRemaining).toBe(2);
    // He does NOT stop here — he keeps crafting for the mod.

    // "However, he can try to put a mod on it if he gets enough points. He
    // makes another basic craft check and rolls a 3. With the 5 bonus, we
    // add an 8 to the 32 and get a total of 40."
    session = executeCraftingAction(session, {
      action: 'basic_craft',
      rollD10: scriptedRolls(3),
    }).state;
    expect(session.currentCp).toBe(40);
    expect(session.craftingDiceRemaining).toBe(1);

    // Recurve gate at 40: "requires a total of 50 points" — not yet.
    expect(() =>
      executeCraftingAction(session, { action: 'apply_mod', mod: recurveMod }),
    ).toThrow(/requires a total of 50 crafting points/);

    // "Seeing that he only need 10 more points, he uses Steady Craft to
    // guarantee a 5 roll for 10 points added and making it a total of 50
    // points." (5th and last crafting die)
    const steady = executeCraftingAction(session, {
      action: 'steady_craft',
    });
    expect(steady.breakdown.fixedRoll).toBe(5);
    expect(steady.breakdown.cpDelta).toBe(10); // "a 5 roll for 10 points"
    session = steady.state;
    expect(session.currentCp).toBe(50);
    expect(session.craftingDiceRemaining).toBe(0);

    // "John wants a Recurve A Mod on his bow which requires a total of 50
    // points." = item 30 + mod 20. "Now John uses Carpenter's Modification
    // A to add Recurve to his bow, leaving him with 30 points."
    const modded = executeCraftingAction(session, {
      action: 'apply_mod',
      mod: recurveMod,
    });
    session = modded.state;
    expect(session.currentCp).toBe(30);
    expect(session.isUnmodified).toBe(false);
    expect(session.appliedMods).toEqual([recurveMod]);

    // "30 points is enough to complete the item and John crafts a recurve
    // bow."
    const finalized = finalizeCraftingSession(session);
    expect(finalized.state.status).toBe('succeeded');
    expect(finalized.itemsCrafted).toBe(1);
    expect(finalized.materialsLost).toBe(false);
  });

  it('finalizes right after the third roll — "already has enough crafting points"', () => {
    let session = freshBow();
    for (const roll of [6, 7, 4]) {
      session = executeCraftingAction(session, {
        action: 'basic_craft',
        rollD10: scriptedRolls(roll),
      }).state;
    }
    expect(session.currentCp).toBe(32); // >= 30
    const result = finalizeCraftingSession(session);
    expect(result.state.status).toBe('succeeded');
    expect(result.materialsLost).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Catalog cross-checks (committed runtime catalog)
// ---------------------------------------------------------------------------

describe('catalog cross-checks (config/lyrian-v0.13.3-runtime.json)', () => {
  it('Bow (Two-Handed): craftingPoints 30, Carpentry, Recurve (20 points)', () => {
    const bow = findLyrianItem('bow--two-handed-');
    expect(bow).toBeDefined();
    // The rulebook example: "a minimum of 30 crafting points to succeed".
    expect(bow!.craftingPoints).toBe(30);
    expect(bow!.craftingType).toBe('Carpentry');
    expect(bow!.description).toContain('Recurve (20 points)');
    expect(bow!.description).toContain('Shortbow (25 points)');
  });

  it('alchemy items carry craftingType "Alchemy" (3x batch reflected in costs)', () => {
    const elixir = findLyrianItem('antidote-shot-potion');
    expect(elixir).toBeDefined();
    expect(elixir!.craftingType).toBe('Alchemy');
    const bloodElixir = findLyrianItem('blood-elixir');
    expect(bloodElixir!.craftingType).toBe('Alchemy');
  });
});

// ---------------------------------------------------------------------------
// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/engine/combat/encounter-conclusion.test.ts).
// ---------------------------------------------------------------------------

const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

wikiDescribe('crafting verbatim canon (rulebook-0.13.3.md L1044-1094)', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!wikiAvailable) return;
  const rulebook = canon(readFileSync(RULEBOOK_PATH, 'utf8'));

  it('pins the 5 Crafting Dice start and the crafting check formula', () => {
    expect(rulebook).toContain(
      'By default, when you initiate crafting you are give 5 "Crafting Dice", d10 dice',
    );
    expect(rulebook).toContain('D10 + Crafting Skill (+Expertise) + Modifiers');
  });

  it('pins the completion, end-of-craft and once-per-ability rules', () => {
    expect(rulebook).toContain(
      'Your final crafting points must be equal to the items crafting HP in order to complete it.',
    );
    expect(rulebook).toContain(
      'Once you are out of crafting dice and have no more actions you wish to perform during crafting, the crafting ends.',
    );
    expect(rulebook).toContain(
      'When crafting, you may only use each ability once during a craft unless it has the Rapid keyword.',
    );
  });

  it('pins the four Crafting Actions verbatim', () => {
    expect(rulebook).toContain(
      'Basic Craft: Rapid. 1 Crafting Dice. You add a crafting check to the item.',
    );
    expect(rulebook).toContain(
      'Beginners Luck: 1 Crafting Dice. You do not add your crafting skill to the check, but you roll two d10s and pick the highest one.',
    );
    expect(rulebook).toContain(
      'Standard Finish: 2 Crafting Dice. Double the current crafting points and end crafting. Cannot be used if the item being crafted has been modified beyond it\'s base form or cannot be modified at all.',
    );
    expect(rulebook).toContain(
      'Steady Craft: 1 Crafting Dice. You add a crafting check to the item. The crafting dice automatically is a 5.',
    );
  });

  it('pins the failed crafting rule', () => {
    expect(rulebook).toContain(
      'If you end your crafting and your crafting points does not equal the items crafting HP, then the craft fails. You lose all materials used for crafting.',
    );
  });

  it('pins the alchemy 3x batch rule and the reroll restriction', () => {
    expect(rulebook).toContain(
      'Alchemists must pay the listed unit materials as well as the required herbs listed in the item they craft.',
    );
    expect(rulebook).toContain(
      'Alchemists always craft at least 3 of the item and this is reflected in the costs already.',
    );
    expect(rulebook).toContain(
      'Generic abilities that let you add extra dice or reroll such as human racial do not work while crafting.',
    );
  });

  it('pins the material market rates, type list and carry limit', () => {
    expect(rulebook).toContain(
      'All Materials sell on the market on average for 2 units for every 1 Clim, with the exception of junk units which sell for 4 units for every clim.',
    );
    // L1093 type list (collapsed onto one line in the wiki export).
    expect(rulebook).toContain('Airship Parts: Airship Parts');
    expect(rulebook).toContain('Artifice Parts: Magical Technology Parts');
    expect(rulebook).toContain('Botany: Plants, Herbs');
    expect(rulebook).toContain('Hunter: Leather');
    expect(rulebook).toContain('Magical Fuel: Magic Crystals, Magical Liquids');
    expect(rulebook).toContain('Ore: Rocks, Gems, Minerals');
    expect(rulebook).toContain('Wood: Lumber');
    expect(rulebook).toContain('Food: Meats, vegetables');
    expect(rulebook).toContain(
      'A player cannot carry more than 1000 units of the same material.',
    );
  });

  it('pins the John Carpenter Recurve Bow worked example', () => {
    expect(rulebook).toContain(
      'John Carpenter wants to craft a Bow (Two-Handed). He has a +5 bonus to his carpentry and he needs to get a minimum of 30 crafting points to succeed. He uses 2 normal Pine Blocks as his material and begins crafting.',
    );
    expect(rulebook).toContain(
      'John wants a Recurve A Mod on his bow which requires a total of 50 points.',
    );
    expect(rulebook).toContain(
      'he uses Steady Craft to guarantee a 5 roll for 10 points added and making it a total of 50 points.',
    );
    expect(rulebook).toContain(
      "Now John uses Carpenter's Modification A to add Recurve to his bow, leaving him with 30 points. 30 points is enough to complete the item and John crafts a recurve bow.",
    );
  });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — Crafting Dice ride the injected [0,1)
// roller. Precedence: rollD10 > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('crafting dice replay deterministically from the same raw roller seed', () => {
    const run = () => executeCraftingAction(freshBow(), { action: 'basic_craft', random: seedrandom('craft-rng') });
    const a = run();
    const b = run();
    expect(a.breakdown.rolls).toEqual(b.breakdown.rolls);
    expect(a.state.currentCp).toBe(b.state.currentCp);
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 10) + 1 = 6; 6 + Crafting Skill 5 = 11 CP.
    const fixed = executeCraftingAction(freshBow(), { action: 'basic_craft', random: () => 0.5 });
    expect(fixed.breakdown.rolls).toEqual([6]);
    expect(fixed.state.currentCp).toBe(11);
    expect(executeCraftingAction(freshBow(), { action: 'basic_craft', random: () => 0.5, seed: 'ignored' }).breakdown.rolls).toEqual([6]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rollD10 outranks the injected roller', () => {
    const forced = executeCraftingAction(freshBow(), { action: 'basic_craft', rollD10: scriptedRolls(9), random: () => 0.5 });
    expect(forced.breakdown.rolls).toEqual([9]);
  });
});
