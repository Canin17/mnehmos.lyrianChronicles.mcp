/**
 * Consolidated Rest Management Tool
 *
 * Replaces 2 individual rest tools with a single action-based tool:
 * - take_long_rest -> action: 'long'
 * - take_short_rest -> action: 'short'
 *
 * Lyrian Chronicles v0.13.3 (P9.1 + P9.2) — the Lyrian path is first-class:
 * - action: 'rest'        — the 8h Rest: accommodation healing tiers, one
 *   Rest Action, the eat-for-mana reset (resetRestEatingFlag), EXP spend window
 * - action: 'eat'         — Food Mana Recovery (eatFoodForMana): once per
 *   rest, Spirit Circuit Injury block, clamped at maxMana
 * - action: 'advance_day' — Starvation progression (advanceDaySustenance):
 *   40 food units or a ration per day, the starvation ladder, Mortally Wounded
 *
 * Legacy 5e long/short stay intact for unmigrated campaigns under
 * `@deprecated Remove in Phase 12.4`; Lyrian characters route per call
 * (mainStats presence — the P7.6 ruleset probe).
 *
 * Canon: rulebook-0.13.3.md § "Food and Rest" (L1496-1514), § "Rest Actions:"
 * (L1510-1514), § "Starvation:" (L1516-1522), the injury table (L941) and the
 * Rest phase (L1590-1596). The pure engine src/engine/lyrian/sustenance.ts
 * (P9.2) owns the rules; this handler wires persistence through
 * CharacterRepository (one writer: characters table, inside the call's
 * Unit-of-Work).
 */

import { z } from 'zod';
import type Database from 'better-sqlite3';
import { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { getCombatManager } from '../state/combat-manager.js';
import { restoreAllSpellSlots, restorePactSlots, getSpellcastingConfig } from '../../engine/magic/spell-validator.js';
import { createActionRouter, ActionDefinition, McpResponse } from '../../utils/action-router.js';
import { recoverHitDice, spendHitDice } from '../../engine/rest/hit-dice.js';
import {
    LYRIAN_FOOD_MANA_RECOVERY,
    LYRIAN_DAILY_FOOD_UNITS,
    LYRIAN_STARVATION_BURDEN_PENALTY,
    LYRIAN_REST_HOURS,
    eatFoodForMana,
    advanceDaySustenance,
    resetRestEatingFlag,
    type LyrianFoodTier,
} from '../../engine/lyrian/sustenance.js';
import type { Character } from '../../schema/character.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['long', 'short', 'rest', 'eat', 'advance_day'] as const;
type RestAction = typeof ACTIONS[number];

/**
 * "1x Toughness: Sleeping on the floor. 2x Toughness: A camp or basic
 * accommodations 3x Toughness: Luxury accommodations" (L1502-1504).
 * 'basic' is a canon alias of 'camp' (same rulebook sentence).
 */
const LYRIAN_REST_ACCOMMODATION_MULTIPLIER = {
    floor: 1,
    camp: 2,
    basic: 2,
    luxury: 3,
} as const;
type LyrianAccommodation = keyof typeof LYRIAN_REST_ACCOMMODATION_MULTIPLIER;
const ACCOMMODATION_VALUES = Object.keys(LYRIAN_REST_ACCOMMODATION_MULTIPLIER) as
    [LyrianAccommodation, ...LyrianAccommodation[]];

/** Food quality tiers straight from the engine (single source of truth). */
const FOOD_TIER_VALUES = Object.keys(LYRIAN_FOOD_MANA_RECOVERY) as
    [LyrianFoodTier, ...LyrianFoodTier[]];

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        db,
        characterRepo: new CharacterRepository(db),
        inventoryRepo: new InventoryRepository(db)
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

function getAbilityModifier(score: number): number {
    return Math.floor((score - 10) / 2);
}

/**
 * Lyrian sheet detection on a persisted row: mainStats present. The P3.6
 * repository maps the NOT-NULL legacy columns back to defined sentinels
 * ('{}' stats), so key-presence checks fail — mainStats/subStats are the
 * genuinely nullable Lyrian columns (P7.6 stunt-router precedent).
 */
function isLyrianCharacter(character: Character): boolean {
    return Boolean(character.mainStats);
}

/**
 * Active-encounter query (lyrian-progression.service.ts pattern) — the DB is
 * the source of truth, so a character resting inside an active encounter is
 * blocked even when no in-memory CombatManager engine is loaded.
 */
function findActiveEncountersForCharacter(db: Database.Database, characterId: string): string[] {
    const rows = db.prepare(`
        SELECT e.id FROM encounters e
        JOIN json_each(e.tokens) t
        WHERE e.status = 'active' AND json_extract(t.value, '$.id') = ?
    `).all(characterId) as Array<{ id: string }>;
    return rows.map(row => row.id);
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const LongRestSchema = z.object({
    action: z.literal('long'),
    characterId: z.string().describe('Character taking the rest'),
    // Lyrian routing fields (P9.1) — a Lyrian long rest IS the 8h rest.
    accommodation: z.enum(ACCOMMODATION_VALUES).optional()
        .describe('Lyrian 8h rest accommodations (default: camp)'),
    restAction: z.string().optional()
        .describe('Lyrian rest action taken during the rest')
});

const ShortRestSchema = z.object({
    action: z.literal('short'),
    characterId: z.string().describe('Character taking the rest'),
    hitDiceToSpend: z.number().int().min(0).max(20).default(1)
        .describe('Hit dice to spend for healing (default: 1)')
});

const LyrianRestSchema = z.object({
    action: z.literal('rest'),
    characterId: z.string().describe('Character taking the 8-hour rest'),
    accommodation: z.enum(ACCOMMODATION_VALUES).optional().default('camp')
        .describe('Accommodations: floor heals 1x Toughness, camp/basic 2x, luxury 3x (default: camp)'),
    restAction: z.string().optional()
        .describe('The ONE rest action taken during the rest (camp_kit, medical_kit, class ability, or a custom description)')
});

const EatSchema = z.object({
    action: z.literal('eat'),
    characterId: z.string().describe('Character eating'),
    foodTier: z.enum(FOOD_TIER_VALUES)
        .describe('Food quality: snack/meager 1 Mana, basic/ration 2, gourmet 3, legendary 4'),
    itemId: z.string().optional()
        .describe('Food item consumed from the character inventory (optional)')
});

const AdvanceDaySchema = z.object({
    action: z.literal('advance_day'),
    characterId: z.string().describe('Character advancing the day'),
    foodUnitsAvailable: z.number().int().min(0).optional().default(0)
        .describe(`Food units carried — a day needs >= ${LYRIAN_DAILY_FOOD_UNITS} units or 1 ration (default: 0)`),
    rationsAvailable: z.number().int().min(0).optional().default(0)
        .describe('Rations carried — 1 ration feeds for the day when bulk food is short (default: 0)')
});

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN ACTION HANDLERS (P9.1 + P9.2)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The Lyrian 8h Rest. "A rest usually takes 8 hours of which the adventurer
 * takes no strenuous activity. If a rest is interrupted, it may be continued
 * if the interruption is no longer than one hour." (L1500). Healing scales
 * with the accommodation tier and the EFFECTIVE Toughness — "each level of
 * starvation reduces all your primary and secondary stats by 1" (L1522),
 * floored at 0 (P3.2). Completing the rest restores the eat-for-mana use
 * (L1506/L1594) and opens the rest-phase EXP spend window (L1596: "Players
 * may also use EXP to purchase new skills and abilities." — NOT new classes).
 */
async function handleLyrianRest(args: z.infer<typeof LyrianRestSchema>): Promise<object> {
    const { db, characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }
    if (!isLyrianCharacter(character)) {
        throw new Error(
            `rest (8h rest) is a Lyrian Chronicles action — ${character.name} has no Lyrian sheet; ` +
            `legacy 5e characters use 'long'/'short'`
        );
    }

    const activeEncounters = findActiveEncountersForCharacter(db, args.characterId);
    if (activeEncounters.length > 0) {
        throw new Error(`Cannot rest while in combat! Active encounter: ${activeEncounters.join(', ')}`);
    }

    const accommodation = (args.accommodation ?? 'camp') as LyrianAccommodation;
    const healingMultiplier = LYRIAN_REST_ACCOMMODATION_MULTIPLIER[accommodation];

    // "If this reduces, your toughness to 0" (L1522) — starvation floors at 0 (P3.2).
    const starvationLevel = character.starvationLevel ?? 0;
    const baseToughness = character.mainStats?.toughness ?? 0;
    const effectiveToughness = Math.max(0, baseToughness - starvationLevel);

    const previousHp = character.hp;
    const newHp = Math.min(character.maxHp, previousHp + healingMultiplier * effectiveToughness);
    const hpRestored = newHp - previousHp;

    // "you regain the ability to eat for mana after you've rested" (L1506).
    const restState = resetRestEatingFlag({ hasEatenForMana: character.hasEatenForMana ?? false });

    characterRepo.update(args.characterId, {
        hp: newHp,
        hasEatenForMana: restState.hasEatenForMana,
    });

    return {
        success: true,
        actionType: 'rest',
        restType: 'lyrian_8h',
        characterId: character.id,
        character: { id: character.id, name: character.name },
        restHours: LYRIAN_REST_HOURS,
        accommodation,
        healingMultiplier,
        previousHp,
        newHp,
        maxHp: character.maxHp,
        hpRestored,
        effectiveToughness,
        starvationLevel,
        // "During a rest, each adventurer can take one rest action." (L1512)
        restActionUsed: args.restAction ?? null,
        // Rest phase: "Players may also use EXP to purchase new skills and
        // abilities." (L1596) — but not new classes ("You cannot purchase
        // new classes during Intermissions.").
        expSpendWindowOpen: true,
        hasEatenForMana: restState.hasEatenForMana,
        message: `${character.name} completes an 8-hour rest (${accommodation}): ` +
            `+${hpRestored} HP (${healingMultiplier}x effective Toughness ${effectiveToughness}). ` +
            `The eat-for-mana use is regained.`,
    };
}

/**
 * Food Mana Recovery. "To regain mana, a character needs to consume food. ...
 * You can eat one food item to recover mana at any time, and you regain the
 * ability to eat for mana after you've rested." (L1506). Tiers (L1508):
 * snack/meager 1, basic/ration 2, gourmet 3, legendary 4 Mana. The engine
 * clamps at maxMana and blocks the Spirit Circuit Injury ("You do not
 * regenerate mana from food.", L941) ahead of the once-per-rest check.
 */
async function handleEat(args: z.infer<typeof EatSchema>): Promise<object> {
    const { characterRepo, inventoryRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }
    if (!isLyrianCharacter(character)) {
        throw new Error(
            `eat (food mana recovery) is a Lyrian Chronicles action — ${character.name} has no Lyrian sheet; ` +
            `legacy 5e characters recover through spell slots and hit dice`
        );
    }

    const manaBefore = character.mana ?? 0;
    const maxMana = character.maxMana ?? 0;

    const result = eatFoodForMana({
        currentMana: manaBefore,
        maxMana,
        foodTier: args.foodTier,
        hasEatenForMana: character.hasEatenForMana ?? false,
        injuries: character.injuries ?? [],
    });

    // "You can eat ONE food item" — the eaten item leaves the inventory.
    let itemIdConsumed: string | null = null;
    if (result.success && args.itemId) {
        if (inventoryRepo.removeItem(args.characterId, args.itemId, 1)) {
            itemIdConsumed = args.itemId;
        }
    }

    if (result.success) {
        characterRepo.update(args.characterId, {
            mana: result.currentMana,
            hasEatenForMana: result.hasEatenForMana,
        });
    }

    const message = result.success
        ? `${character.name} eats a ${args.foodTier} meal and recovers ${result.manaRecovered} Mana ` +
          `(${result.currentMana}/${maxMana}). The eat-for-mana use is spent until the next rest.`
        : result.reason === 'spirit_circuit_injury'
            ? `Spirit Circuit Injury — ${character.name} does not regenerate mana from food.`
            : `${character.name} has already eaten for mana this rest — the ability returns after a rest.`;

    return {
        success: result.success,
        actionType: 'eat',
        characterId: character.id,
        character: { id: character.id, name: character.name },
        foodTier: args.foodTier,
        manaBefore,
        manaRecovered: result.manaRecovered,
        manaAfter: result.currentMana,
        maxMana,
        hasEatenForMana: result.hasEatenForMana,
        reason: result.reason,
        itemIdConsumed,
        message,
    };
}

/**
 * Starvation progression. "If a character doesn't eat a sufficient amount
 * (At least 40 food units or a ration per day) for a day, they begin to
 * suffer the effects of starvation. For each day that you don't eat, you
 * suffer a level of starvation on the next day." (L1520). The engine owns
 * the ladder (burden -5 at any level > 0, travel speed -25%, stats -1/level,
 * lethal warning at toughness 0, Mortally Wounded on the next starved day);
 * this handler persists the resolved level and mirrors the flat Burden
 * reduction at the transition (idempotent across repeated calls).
 */
async function handleAdvanceDay(args: z.infer<typeof AdvanceDaySchema>): Promise<object> {
    const { characterRepo } = ensureDb();
    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }
    if (!isLyrianCharacter(character)) {
        throw new Error(
            `advance_day (starvation) is a Lyrian Chronicles action — ${character.name} has no Lyrian sheet; ` +
            `legacy 5e characters have no Toughness or starvation`
        );
    }

    const incomingLevel = character.starvationLevel ?? 0;
    const foodUnitsAvailable = args.foodUnitsAvailable ?? 0;
    const rationsAvailable = args.rationsAvailable ?? 0;

    const result = advanceDaySustenance({
        foodUnitsAvailable,
        rationsAvailable,
        starvationLevel: incomingLevel,
        baseToughness: character.mainStats?.toughness ?? 0,
    });

    const update: Record<string, unknown> = { starvationLevel: result.starvationLevel };

    // "your Burden Limit is reduced by 5" (L1522) — a FLAT reduction at any
    // level > 0, applied/removed exactly at the transition so repeated
    // advance_day calls never stack it.
    const wasStarving = incomingLevel > 0;
    const nowStarving = result.starvationLevel > 0;
    const baseBurden = character.burdenLimit ?? 10;
    if (nowStarving && !wasStarving) {
        update.burdenLimit = Math.max(0, baseBurden - LYRIAN_STARVATION_BURDEN_PENALTY);
    } else if (!nowStarving && wasStarving) {
        update.burdenLimit = baseBurden + LYRIAN_STARVATION_BURDEN_PENALTY;
    }

    // "After another day of not eating, you suffer a mortal wound." (L1522)
    let mortallyWoundedRecorded = false;
    if (result.mortallyWounded) {
        const conditions = character.conditions ?? [];
        const hasMortalWound = conditions.some(
            condition => condition.name.trim().toLowerCase() === 'mortally wounded'
        );
        if (!hasMortalWound) {
            update.conditions = [...conditions, { name: 'Mortally Wounded', source: 'Starvation' }];
            mortallyWoundedRecorded = true;
        }
    }

    const updated = characterRepo.update(args.characterId, update);
    if (!updated) {
        throw new Error(`Failed to update character: ${args.characterId}`);
    }

    return {
        success: true,
        actionType: 'advance_day',
        characterId: character.id,
        character: { id: character.id, name: character.name },
        ate: result.ate,
        foodUnitsAvailable,
        foodUnitsRemaining: result.foodUnitsRemaining,
        rationsAvailable,
        rationsRemaining: result.rationsRemaining,
        starvationLevelBefore: incomingLevel,
        starvationLevel: result.starvationLevel,
        effectiveToughness: result.effectiveToughness,
        lethalWarning: result.lethalWarning,
        mortallyWounded: result.mortallyWounded,
        mortallyWoundedRecorded,
        // Per-day penalty summary for the GM (P3.2 derived stats remain the
        // source of truth for stat application; travel speed -25% is reported
        // here because P3.2 deliberately keeps starvation out of it).
        penalties: result.penalties,
        burdenLimit: (updated as Character).burdenLimit ?? baseBurden,
        message: result.ate
            ? `${character.name} eats their day's sustenance — starvation cleared (level ${incomingLevel} → 0).`
            : result.mortallyWounded
                ? `${character.name} suffers a MORTAL WOUND — starvation level ${result.starvationLevel}, toughness at 0 for another day.`
                : `${character.name} goes hungry — starvation level ${incomingLevel} → ${result.starvationLevel} ` +
                  `(Burden Limit -${result.penalties.burdenLimitReduction}, travel speed x${result.penalties.travelSpeedMultiplier}, ` +
                  `stats -${result.penalties.statPenaltyPerStat}).` +
                  (result.lethalWarning ? ' Starvation is becoming LETHAL — another day without eating is a mortal wound.' : ''),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION HANDLERS (legacy 5e — transitional until Phase 12.4)
// ═══════════════════════════════════════════════════════════════════════════

async function handleLongRest(args: z.infer<typeof LongRestSchema>): Promise<object> {
    const { characterRepo } = ensureDb();

    // Combat validation
    const combatManager = getCombatManager();
    if (combatManager.isCharacterInCombat(args.characterId)) {
        const encounters = combatManager.getEncountersForCharacter(args.characterId);
        throw new Error(`Cannot rest while in combat! Active encounter: ${encounters.join(', ')}`);
    }

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // P9.1: a Lyrian long rest IS the 8h rest — route per call (mainStats
    // presence). Legacy characters keep the 5e behavior below.
    /** @deprecated Legacy 5e long rest — Remove in Phase 12.4. */
    if (isLyrianCharacter(character)) {
        return handleLyrianRest({
            action: 'rest',
            characterId: args.characterId,
            accommodation: args.accommodation ?? 'camp',
            restAction: args.restAction,
        });
    }

    const hpRestored = character.maxHp - character.hp;
    const newHp = character.maxHp;

    // Restore spell slots on long rest
    const charClass = character.characterClass || 'fighter';
    const spellConfig = getSpellcastingConfig(charClass);

    let spellSlotsRestored: { type: string; slotsRestored?: number; slotLevel?: number; level1?: number; level2?: number; level3?: number; level4?: number; level5?: number } | undefined = undefined;
    let updatedChar = { ...character, hp: newHp };

    if (spellConfig.canCast && (character.level ?? 1) >= spellConfig.startLevel) {
        const restoredChar = restoreAllSpellSlots(character);

        if (spellConfig.pactMagic) {
            spellSlotsRestored = {
                type: 'pactMagic',
                slotsRestored: restoredChar.pactMagicSlots?.max || 0,
                slotLevel: restoredChar.pactMagicSlots?.slotLevel || 0
            };
            updatedChar = { ...updatedChar, pactMagicSlots: restoredChar.pactMagicSlots };
        } else if (restoredChar.spellSlots) {
            spellSlotsRestored = {
                type: 'standard',
                level1: restoredChar.spellSlots.level1.max,
                level2: restoredChar.spellSlots.level2.max,
                level3: restoredChar.spellSlots.level3.max,
                level4: restoredChar.spellSlots.level4.max,
                level5: restoredChar.spellSlots.level5.max
            };
            updatedChar = { ...updatedChar, spellSlots: restoredChar.spellSlots };
        }

        updatedChar = { ...updatedChar, concentratingOn: null, activeSpells: [] };
    }

    // A long rest returns half the character's hit dice.
    const hitDice = recoverHitDice(character);
    updatedChar = { ...updatedChar, resourcePools: hitDice.resourcePools };

    characterRepo.update(args.characterId, updatedChar);

    return {
        message: `${character.name} completes a long rest.`,
        character: character.name,
        previousHp: character.hp,
        newHp,
        maxHp: character.maxHp,
        hpRestored,
        restType: 'long',
        hitDiceRestored: hitDice.restored,
        hitDiceRemaining: hitDice.remaining,
        spellSlotsRestored
    };
}

async function handleShortRest(args: z.infer<typeof ShortRestSchema>): Promise<object> {
    const { characterRepo } = ensureDb();

    // Combat validation
    const combatManager = getCombatManager();
    if (combatManager.isCharacterInCombat(args.characterId)) {
        const encounters = combatManager.getEncountersForCharacter(args.characterId);
        throw new Error(`Cannot rest while in combat! Active encounter: ${encounters.join(', ')}`);
    }

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        throw new Error(`Character ${args.characterId} not found`);
    }

    // P9.1: Lyrian Chronicles v0.13.3 has no Short Rest — route cleanly to
    // the Lyrian actions.
    /** @deprecated Legacy 5e short rest — Remove in Phase 12.4. */
    if (isLyrianCharacter(character)) {
        throw new Error(
            `Lyrian Chronicles v0.13.3 has no Short Rest — ${character.name} uses ` +
            `'rest' (8-hour rest: floor/camp/luxury accommodations) or ` +
            `'eat' (food mana recovery)`
        );
    }

    const conModifier = getAbilityModifier(character.stats?.con ?? 0);

    // Spend hit dice from the character's pool: at most what is left of it,
    // however many were asked for.
    const hitDice = spendHitDice(character, args.hitDiceToSpend ?? 1);
    const hitDiceToSpend = hitDice.spent;
    const hitDieSize = hitDice.dieSize;
    const rolls = hitDice.rolls;

    const actualHealing = Math.min(hitDice.healing, character.maxHp - character.hp);
    const newHp = character.hp + actualHealing;

    // Restore warlock pact slots on short rest
    const charClass = character.characterClass || 'fighter';
    const spellConfig = getSpellcastingConfig(charClass);

    let pactSlotsRestored: { slotsRestored: number; slotLevel: number } | undefined = undefined;
    let updatedChar: Record<string, unknown> = { hp: newHp, resourcePools: hitDice.resourcePools };

    if (spellConfig.pactMagic && spellConfig.canCast && (character.level ?? 1) >= spellConfig.startLevel) {
        const restoredChar = restorePactSlots(character);
        pactSlotsRestored = {
            slotsRestored: restoredChar.pactMagicSlots?.max || 0,
            slotLevel: restoredChar.pactMagicSlots?.slotLevel || 0
        };
        updatedChar = { ...updatedChar, pactMagicSlots: restoredChar.pactMagicSlots };
    }

    characterRepo.update(args.characterId, updatedChar);

    return {
        message: `${character.name} completes a short rest.`,
        character: character.name,
        previousHp: character.hp,
        newHp,
        maxHp: character.maxHp,
        hpRestored: actualHealing,
        hitDiceSpent: hitDiceToSpend,
        hitDiceRemaining: hitDice.remaining,
        hitDieSize: `d${hitDieSize}`,
        conModifier,
        rolls,
        restType: 'short',
        pactSlotsRestored
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION ROUTER
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<RestAction, ActionDefinition> = {
    long: {
        schema: LongRestSchema,
        handler: handleLongRest,
        aliases: ['long_rest', 'full'],
        description: 'Take a long rest (8 hours). Lyrian characters route to the Lyrian 8h Rest (Toughness healing, eat-for-mana reset, EXP spend window). Legacy 5e fallback: restores HP + spell slots (transitional until P12.4).'
    },
    short: {
        schema: ShortRestSchema,
        handler: handleShortRest,
        aliases: ['short_rest', 'quick'],
        description: 'Legacy 5e short rest (1 hour): spend hit dice to recover HP (roll d8 + CON per die) — transitional until P12.4. Lyrian characters use rest/eat instead.'
    },
    rest: {
        schema: LyrianRestSchema,
        handler: handleLyrianRest,
        aliases: ['take_rest', 'overnight_rest'],
        description: 'Lyrian 8h rest: accommodation healing (floor 1x / camp-basic 2x / luxury 3x effective Toughness), one Rest Action, eat-for-mana reset, EXP spend window'
    },
    eat: {
        schema: EatSchema,
        handler: handleEat,
        aliases: ['eat_food'],
        description: 'Food Mana Recovery: eat one food item (snack/meager 1, basic/ration 2, gourmet 3, legendary 4 Mana) — once per rest, blocked by Spirit Circuit Injury'
    },
    advance_day: {
        schema: AdvanceDaySchema,
        handler: handleAdvanceDay,
        aliases: ['next_day', 'daily_sustenance'],
        description: 'Advance one day of sustenance: >= 40 food units or 1 ration feeds; a hungry day adds a starvation level (Burden -5, speed -25%, stats -1/level) toward the Mortally Wounded wound'
    }
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

// ═══════════════════════════════════════════════════════════════════════════
// TOOL DEFINITION & HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export const RestManageTool = {
    name: 'rest_manage',
    description: `Manage character rest & sustenance mechanics.

🌙 LYRIAN 8H REST (v0.13.3 — rest):
- An 8-hour rest of no strenuous activity; an interruption of no longer than
  one hour may be continued
- HP recovery by accommodations: floor 1x Toughness, camp/basic 2x, luxury 3x
- Uses EFFECTIVE Toughness (base - starvation level, floored at 0)
- Resets the eat-for-mana use: "you regain the ability to eat for mana after
  you've rested"
- One Rest Action per rest (camp_kit, medical_kit, class ability, or custom)
  -> restActionUsed; expSpendWindowOpen: the rest phase allows spending EXP
  on skills/abilities (NOT new classes)
- Blocked while in an active combat encounter

🍖 FOOD MANA RECOVERY (v0.13.3 — eat):
- Eat one food item to recover Mana: snack/meager 1, basic/ration 2,
  gourmet 3, legendary 4
- Once per rest (hasEatenForMana resets after a rest); blocked by the
  Spirit Circuit Injury ("You do not regenerate mana from food"); clamped
  at maxMana
- Optional itemId consumes one food item from the inventory

🍽️ STARVATION (v0.13.3 — advance_day):
- A day needs >= 40 food units or 1 ration; a hungry day adds a starvation
  level (Burden Limit -5, travel speed -25%, -1 all main & sub stats/level)
- Toughness at 0 -> lethal warning; another hungry day -> Mortally Wounded

⏳ LEGACY 5E (transitional — Remove in Phase 12.4):
- long (8 hours): Full HP restoration, all spell slots restored
- short (1 hour): Spend hit dice to heal (roll d8 + CON per die)
- Lyrian characters: short rest errors (use rest/eat); long rest routes to
  the Lyrian 8h rest

⚔️ COMBAT RESTRICTION:
Lyrian rest is blocked while in an active combat encounter!

Actions: ${ACTIONS.join(', ')}
Aliases: long_rest/full→long, short_rest/quick→short, take_rest/overnight_rest→rest, eat_food→eat, next_day/daily_sustenance→advance_day`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        characterId: z.string().describe('Character ID'),
        hitDiceToSpend: z.number().int().min(0).max(20).optional()
            .describe('For legacy 5e short rest: hit dice to spend (default: 1)'),
        // Lyrian fields (P9.1/P9.2) — declared here too for the same
        // withSession stripping reason as the fields above.
        accommodation: z.enum(ACCOMMODATION_VALUES).optional()
            .describe('Lyrian 8h rest accommodations: floor 1x / camp-basic 2x / luxury 3x Toughness (default: camp)'),
        restAction: z.string().optional()
            .describe('Lyrian rest action taken during the rest (camp_kit, medical_kit, class ability, or custom)'),
        foodTier: z.enum(FOOD_TIER_VALUES).optional()
            .describe('Lyrian eat food quality tier (snack/meager 1, basic/ration 2, gourmet 3, legendary 4 Mana)'),
        itemId: z.string().optional()
            .describe('Lyrian eat: food item consumed from the character inventory'),
        foodUnitsAvailable: z.number().int().min(0).optional()
            .describe('Lyrian advance_day: food units carried (>= 40 feeds for the day)'),
        rationsAvailable: z.number().int().min(0).optional()
            .describe('Lyrian advance_day: rations carried (1 ration feeds for the day)')
    })
};

export async function handleRestManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}