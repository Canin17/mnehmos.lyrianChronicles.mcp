/**
 * Spell Resolver - Handles spell effects (damage, healing, conditions)
 * Calculates actual damage/healing based on dice rolls and spell level
 */

import type { Spell, DamageType, SpellCastResult } from '../../schema/spell.js';
import type { Character } from '../../schema/character.js';
import { calculateUpcastDice } from './spell-database.js';
import { calculateSpellSaveDC, calculateSpellAttackBonus, getSpellcastingAbilityModifier } from './spell-validator.js';
import { parseDiceTerms } from '../combat/rng.js';

/**
 * Roll dice and return total
 * @param diceNotation - e.g., "8d6", "3d4+3", "2d4+1d4", "1d8-1+1d4"
 */
export function rollDice(
    diceNotation: string,
    random: () => number = Math.random
): { total: number; rolls: number[]; notation: string } {
    const notation = diceNotation.trim();
    const rolls: number[] = [];
    let total = 0;

    // AF-10: multi-term signed notation rides the house parseDiceTerms
    // parser (the same one CombatRNG.rollDamageDetailed uses) instead of
    // zeroing everything beyond a single XdY+-Z shape. Empty notation -
    // a damage effect with no dice - keeps the legacy zero result.
    if (!notation) {
        return { total: 0, rolls: [], notation };
    }

    for (const term of parseDiceTerms(notation)) {
        if (term.kind === 'dice') {
            for (let i = 0; i < term.count; i++) {
                const roll = term.sign * (Math.floor(random() * term.sides) + 1);
                rolls.push(roll);
                total += roll;
            }
        } else {
            total += term.sign * term.value;
        }
    }

    return { total: Math.max(0, total), rolls, notation };
}

/** AF-10: a spell may carry several damage effects; keep every rolled notation. */
function appendDiceRolled(existing: string, next: string): string {
    return existing ? `${existing}, ${next}` : next;
}

/**
 * Get cantrip damage dice based on character level
 */
export function getCantripDamage(baseDice: string, characterLevel: number): string {
    const match = baseDice.match(/^(\d+)d(\d+)/);
    if (!match) return baseDice;

    const baseCount = parseInt(match[1]);
    const diceSize = match[2];

    let diceCount = baseCount;
    if (characterLevel >= 5) diceCount = baseCount * 2;
    if (characterLevel >= 11) diceCount = baseCount * 3;
    if (characterLevel >= 17) diceCount = baseCount * 4;

    return `${diceCount}d${diceSize}`;
}

/**
 * Calculate Magic Missile dart count based on slot level
 */
export function getMagicMissileDarts(slotLevel: number): number {
    return 3 + (slotLevel - 1); // Base 3 darts + 1 per level above 1st
}

export interface SpellResolutionOptions {
    targetSaveRoll?: number; // For testing - mock the save roll
    targetAC?: number; // For spell attack rolls
    casterAbilityMod?: number; // Override ability modifier
    /**
     * Source of randomness. In combat this is the encounter's seeded dice, so
     * a spell is as reproducible as a weapon attack and rewinds with a
     * rolled-back call. Defaults to Math.random outside combat.
     */
    random?: () => number;
}

export interface SpellResolutionResult {
    success: boolean;
    spellName: string;
    slotUsed?: number; // undefined for cantrips
    damage?: number;
    damageType?: DamageType;
    healing?: number;
    diceRolled: string;
    damageRolled?: number;
    damageApplied?: number;
    saveResult?: 'passed' | 'failed' | 'none';
    saveDC?: number;
    attackRoll?: number;
    attackTotal?: number;
    hit?: boolean;
    autoHit?: boolean;
    acBonus?: number; // For Shield
    dartCount?: number; // For Magic Missile
    concentration?: boolean;
    conditionsApplied?: string[];
    error?: string;
}

/**
 * Resolve a spell's effects
 */
export function resolveSpell(
    spell: Spell,
    caster: Character,
    slotLevel: number,
    options: SpellResolutionOptions = {}
): SpellResolutionResult {
    const random = options.random ?? Math.random;
    const result: SpellResolutionResult = {
        success: true,
        spellName: spell.name,
        slotUsed: spell.level === 0 ? undefined : slotLevel,
        diceRolled: '',
        concentration: spell.concentration
    };

    // Get caster's spell save DC and attack bonus
    const spellSaveDC = caster.spellSaveDC || calculateSpellSaveDC(caster);
    const spellAttackBonus = caster.spellAttackBonus || calculateSpellAttackBonus(caster);

    // Process effects
    for (const effect of spell.effects) {
        switch (effect.type) {
            case 'damage': {
                // Calculate dice to roll
                let diceNotation: string;
                if (spell.level === 0) {
                    // Cantrip - scales with character level
                    diceNotation = getCantripDamage(effect.dice || '1d10', caster.level ?? 1);
                } else {
                    // Leveled spell - may scale with slot level. AF-10: pass
                    // the current effect so each damage effect scales from
                    // its own dice.
                    diceNotation = calculateUpcastDice(spell, slotLevel, effect);
                }

                result.damageType = effect.damageType;

                // Special handling for Magic Missile
                if (spell.name.toLowerCase() === 'magic missile') {
                    const darts = getMagicMissileDarts(slotLevel);
                    result.dartCount = darts;
                    // Each dart does 1d4+1
                    let totalDamage = 0;
                    for (let i = 0; i < darts; i++) {
                        totalDamage += Math.floor(random() * 4) + 1 + 1;
                    }
                    result.autoHit = true;
                    // AF-10: accumulate across damage effects instead of
                    // overwriting; every rolled notation stays visible.
                    result.diceRolled = appendDiceRolled(result.diceRolled, `${darts}d4+${darts}`);
                    result.damageRolled = (result.damageRolled ?? 0) + totalDamage;
                    result.damageApplied = (result.damageApplied ?? 0) + totalDamage;
                    result.damage = result.damageApplied;
                    break;
                }

                // Roll damage
                const damageRoll = rollDice(diceNotation, random);
                result.diceRolled = appendDiceRolled(result.diceRolled, diceNotation);
                result.damageRolled = (result.damageRolled ?? 0) + damageRoll.total;

                // Check if spell requires attack roll or saving throw.
                // AF-10: each effect contributes to the accumulated totals.
                let applied: number;
                if (spell.autoHit) {
                    result.autoHit = true;
                    applied = damageRoll.total;
                } else if (effect.saveType && effect.saveType !== 'none') {
                    // Saving throw spell
                    result.saveDC = spellSaveDC;

                    // Roll save (or use provided mock).
                    // TODO(high, 5e residue): bare d20 save — resolveSpell has
                    // no target character in scope. The cast_spell handler
                    // re-resolves the save PER TARGET with the target's ability
                    // modifier and overwrites this generic result
                    // (combat-handlers.ts "Roll saving throw if spell requires
                    // it"). Lyrian saves differ anyway: 2d10+Toughness
                    // (RB L92 "Save bonus: Is equal to your toughness", L172),
                    // resolved by ability-resolver's resolveLyrianSave (P7.3).
                    // Upgrade when resolveSpell takes the target participant
                    // (or a Lyrian spell-like surface needs saves).
                    const saveRoll = options.targetSaveRoll ?? (Math.floor(random() * 20) + 1);
                    const saveTotal = saveRoll;

                    if (saveTotal >= spellSaveDC) {
                        result.saveResult = 'passed';
                        applied = effect.saveEffect === 'half'
                            ? Math.floor(damageRoll.total / 2)
                            : 0;
                    } else {
                        result.saveResult = 'failed';
                        applied = damageRoll.total;
                    }
                } else {
                    // Spell attack roll
                    const attackRoll = Math.floor(random() * 20) + 1;
                    result.attackRoll = attackRoll;
                    result.attackTotal = attackRoll + spellAttackBonus;

                    const targetAC = options.targetAC ?? 10;
                    // A natural 1 always misses and a natural 20 always hits,
                    // whatever the bonus or the armor class.
                    result.hit = attackRoll === 20 || (attackRoll !== 1 && result.attackTotal >= targetAC);

                    applied = result.hit ? damageRoll.total : 0;
                }
                result.damageApplied = (result.damageApplied ?? 0) + applied;
                result.damage = result.damageApplied;

                // Apply conditions if any
                if (effect.conditions && effect.conditions.length > 0) {
                    result.conditionsApplied = effect.conditions;
                }
                break;
            }

            case 'healing': {
                // Calculate healing dice
                let healingDice = effect.dice || '1d8';

                // Add upcast bonus if applicable
                if (effect.upcastBonus && slotLevel > spell.level) {
                    const bonusLevels = Math.floor((slotLevel - spell.level) / effect.upcastBonus.perLevel);
                    const bonusMatch = effect.upcastBonus.dice.match(/^(\d+)d(\d+)/);
                    const baseMatch = healingDice.match(/^(\d+)d(\d+)/);

                    if (bonusMatch && baseMatch) {
                        const newCount = parseInt(baseMatch[1]) + (parseInt(bonusMatch[1]) * bonusLevels);
                        healingDice = `${newCount}d${baseMatch[2]}`;
                    }
                }

                result.diceRolled = appendDiceRolled(result.diceRolled, healingDice);

                // Roll healing
                const healingRoll = rollDice(healingDice, random);

                // Add spellcasting modifier
                const abilityMod = options.casterAbilityMod ?? getSpellcastingAbilityModifier(caster);
                result.healing = (result.healing ?? 0) + healingRoll.total + abilityMod;
                break;
            }

            case 'buff': {
                // Apply buff conditions
                if (effect.conditions && effect.conditions.length > 0) {
                    result.conditionsApplied = effect.conditions;

                    // Special handling for Shield
                    if (effect.conditions.includes('AC_BONUS_5')) {
                        result.acBonus = 5;
                    }
                }

                if (effect.dice) {
                    result.diceRolled = appendDiceRolled(result.diceRolled, effect.dice);
                }
                break;
            }

            case 'debuff': {
                // Saving throw for debuff
                if (effect.saveType && effect.saveType !== 'none') {
                    result.saveDC = spellSaveDC;
                    const saveRoll = options.targetSaveRoll ?? (Math.floor(random() * 20) + 1);

                    if (saveRoll >= spellSaveDC) {
                        result.saveResult = 'passed';
                    } else {
                        result.saveResult = 'failed';
                        if (effect.conditions && effect.conditions.length > 0) {
                            result.conditionsApplied = effect.conditions;
                        }
                    }
                } else {
                    if (effect.conditions && effect.conditions.length > 0) {
                        result.conditionsApplied = effect.conditions;
                    }
                }
                break;
            }

            case 'utility': {
                // Utility spells don't have direct numerical effects
                result.success = true;
                break;
            }

            case 'summon': {
                // TODO(high, 5e residue): 5e conjuration summon stub — no spell
                // data uses it (spell-database has zero summon effects) and the
                // rulebook never says "summon". Lyrian summoning is an ABILITY
                // mechanic, already implemented at that layer: the 'summon'
                // keyword (exclusivity — "You can only have 2 summons active at
                // the same time", keywords.json) gated by ability-validator's
                // SUMMON_LIMIT (P7.2), riding 34 true abilities (Summoner /
                // Animal Summoner classes). P7.5 talismans (abilitySlug
                // activations, schema/scroll.ts) are the consumable surface
                // that triggers ability effects — no spell-level summon
                // surface exists. Upgrade only if a spell-like surface ever
                // needs summon effects.
                result.success = true;
                break;
            }
        }
    }

    return result;
}

/**
 * Convert spell resolution result to SpellCastResult schema
 */
export function toSpellCastResult(resolution: SpellResolutionResult): SpellCastResult {
    return {
        success: resolution.success,
        spellName: resolution.spellName,
        slotUsed: resolution.slotUsed,
        damage: resolution.damage,
        damageType: resolution.damageType,
        healing: resolution.healing,
        diceRolled: resolution.diceRolled,
        damageRolled: resolution.damageRolled,
        damageApplied: resolution.damageApplied,
        saveResult: resolution.saveResult,
        autoHit: resolution.autoHit,
        attackRoll: resolution.attackRoll,
        acBonus: resolution.acBonus,
        dartCount: resolution.dartCount,
        concentration: resolution.concentration,
        error: resolution.error
    };
}
