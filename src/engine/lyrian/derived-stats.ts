/**
 * Lyrian Chronicles v0.13.3 derived stats calculator.
 *
 * Pure function `computeLyrianDerivedStats` turning base stats + equipment +
 * conditions into every derived stat from the rulebook
 * ("Character Creation > Derived Stats", rulebook-0.13.3.md):
 *
 *   HP: 20 + (Toughness x 10)     Mana: 6 + Power
 *   RP: 2 + Agility               Guard: (Equipment Value) + Toughness
 *   Evasion: 7 + Agility          Initiative: Agility
 *   Potency: 11 + Focus           Save bonus: Toughness
 *   Speed: 20 base
 *
 * Reactions: Dodge — Evasion becomes 20 + Agility (Root keyword: 13 + Agility
 * while rooted); Block — Guard becomes 2 x Toughness + Armor Block Value.
 *
 * Conditions/injuries that move these numbers (rulebook + keywords.json):
 *   Head Injury -1 AP; Muscle Injury -2 RP; Leg Injury -10 / Foot Injury -5
 *   speed; Wound Injury -2 Evasion +1 incoming damage; Eye Injury -3 hit /
 *   -10 sight-related checks; Main/Off Hand Injury flags for the
 *   weapon-equipment seam; Laceration Injury 1d6 true damage (P6.9 tick);
 *   Shaken max AP -1;
 *   Weakened caps max AP at 2 and max RP at 1; Starvation -1 per level to all
 *   main & sub stats (floor 0, lethal at toughness 0) and Burden Limit -5;
 *   Slow / Astra Corruption stage 5 halve Speed; Astra Resistance =
 *   Spirit Core / 500 rounded down. Grunts: "only 2 AP and 1 RP".
 *
 * Stat math goes through rules-math (P2.4): starvation and buffs are flat
 * effects applied before multipliers, and everything rounds down.
 *
 * No engine imports: consumed by character sheets (P5) and combat (P6).
 */

import { applyModifiers, halve, roundDown, type LyrianModifier } from './rules-math.js';

export type LyrianMainStat = 'power' | 'focus' | 'agility' | 'toughness';
export type LyrianSubStat = 'fitness' | 'cunning' | 'reason' | 'awareness' | 'presence';
export type LyrianStatName = LyrianMainStat | LyrianSubStat;

/** Grunts have 2 AP / 1 RP; pc/heroic/boss have 4 AP / 2 + Agility RP. */
export type LyrianUnitTier = 'pc' | 'heroic' | 'boss' | 'grunt';

export interface LyrianDerivedStatsInput {
    /** Main stats (base values, before starvation/modifiers). */
    power: number;
    focus: number;
    agility: number;
    toughness: number;
    /** Sub stats (base values); default 0. Starvation reduces them too. */
    fitness?: number;
    cunning?: number;
    reason?: number;
    awareness?: number;
    presence?: number;
    /** Per-stat flat/multiplicative modifiers (buffs, debuffs, breakthroughs). */
    statModifiers?: Partial<Record<LyrianStatName, readonly LyrianModifier[]>>;
    /** Days of starvation: -1 per level to all main & sub stats (floor 0), Burden Limit -5. */
    starvationLevel?: number;
    unitTier?: LyrianUnitTier;
    /** Total EXP spent; Astra Resistance = floor(Spirit Core / 500). Default 0. */
    spiritCore?: number;

    // --- Injuries & conditions ---
    /** Head Injury: "You receive 1 less AP on your turn." */
    headInjury?: boolean;
    /** Muscle Injury: "You have 2 less RP." */
    muscleInjury?: boolean;
    /** Leg Injury: "Your movement speed is reduced by 10." */
    legInjury?: boolean;
    /** Foot Injury: "Your movement speed is reduced by 5." */
    footInjury?: boolean;
    /** Wound Injury: "Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2." */
    woundInjury?: boolean;
    /** Eye Injury: "Reduces any sight-related checks by 10 and reduces your hit rate by 3." */
    eyeInjury?: boolean;
    /** Main Hand Injury: "Your main hand becomes broken..." — surfaced for the weapon-equipment seam. */
    mainHandInjury?: boolean;
    /** Off Hand Injury: "Your off hand becomes broken..." — surfaced for the weapon-equipment seam. */
    offHandInjury?: boolean;
    /** Shaken: "The target's maximum AP is reduced by 1." */
    shaken?: boolean;
    /** Weakened: "maximum AP goes down to 2 and maximum RP goes down to 1." */
    weakened?: boolean;
    /** Rooted: Dodge reaction Evasion becomes 13 + Agility instead of 20 + Agility. */
    isRooted?: boolean;
    /** Slowed: "Your movement speed is halved." */
    isSlowed?: boolean;
    /** Astra Corruption stage; stage 5 halves movement speed. */
    astraCorruptionLevel?: number;

    // --- Equipment ---
    /** Guard value from worn equipment (Light 1, Medium 2, Heavy 3, Greatshield 1). */
    equipmentGuard?: number;
    /** Evasion & Dodge penalty from armor (Light 2, Medium 4, Heavy 6, Greatshield 2). */
    armorEvasionPenalty?: number;
    /** Initiative penalty from armor (Light 1, Medium 2, Heavy 3, Greatshield 1). */
    armorInitPenalty?: number;
    /** Armor Block value (Light 4, Medium 8, Heavy 12, Greatshield 8). */
    armorBlockValue?: number;
    /** Shield block bonus ("Increases your Guard by 4 when using the Block action"). */
    shieldBlockBonus?: number;
    /** Unproficient armor/shield: guard gained -1, Evasion penalty +1. Default true. */
    armorProficient?: boolean;
    /** Base movement speed in ft. Default 20. */
    baseSpeed?: number;
    /**
     * Base Burden Limit before the starvation reduction (AF-08). The canon
     * limit is 10 (RB L1370), but a character's persisted `burden_limit`
     * override is the base — inventory.repo honors it via
     * getLyrianBurdenLimit, so the sheet calculator must too. Default 10.
     */
    baseBurdenLimit?: number;
}

export interface LyrianDerivedStats {
    /** All nine stats after starvation and stat modifiers. */
    effectiveStats: Record<LyrianStatName, number>;
    maxHp: number;
    maxMana: number;
    maxAp: number;
    maxRp: number;
    evasion: number;
    /** Evasion against a Dodge reaction (20 + Agility; 13 + Agility while Rooted). */
    dodgeEvasion: number;
    guard: number;
    /** Guard against a Block reaction (2 x Toughness + armor/shield block values). */
    blockGuard: number;
    potency: number;
    saveBonus: number;
    initiativeBonus: number;
    /** Movement speed in ft (halved by Slowed / Astra Corruption 5; Leg -10 / Foot -5 injuries). */
    speed: number;
    burdenLimit: number;
    astraResistance: number;

    // --- Injury-table surfaced modifiers (P1-5, RB L941) ---
    /** Wound Injury: "you take an additional 1 damage" every time you take damage. */
    incomingDamageBonus: number;
    /** Eye Injury: "reduces your hit rate by 3" — attack accuracy penalty. */
    accuracyPenalty: number;
    /** Eye Injury: "Reduces any sight-related checks by 10" — sight-based Perception checks. */
    sightCheckPenalty: number;
    /** Main Hand Injury: "Your main hand becomes broken..." — weapon-equipment seam flag. */
    mainHandInjured: boolean;
    /** Off Hand Injury: "Your off hand becomes broken..." — weapon-equipment seam flag. */
    offHandInjured: boolean;
}

/**
 * Canon armor profiles ("Armor" section, rulebook-0.13.3.md; matches the
 * armorTypes descriptions in the runtime catalog). Shields add no
 * Guard/Initiative/Evasion — only the Block bonus. Greatshield ("Specialty
 * Shield") carries the same negatives as Light armor with Block 8.
 */
export const LYRIAN_ARMOR_PROFILES = {
    light: { guard: 1, initiativePenalty: 1, evasionPenalty: 2, blockValue: 4 },
    medium: { guard: 2, initiativePenalty: 2, evasionPenalty: 4, blockValue: 8 },
    heavy: { guard: 3, initiativePenalty: 3, evasionPenalty: 6, blockValue: 12 },
    shield: { guard: 0, initiativePenalty: 0, evasionPenalty: 0, blockValue: 4 },
    greatshield: { guard: 1, initiativePenalty: 1, evasionPenalty: 2, blockValue: 8 },
} as const;

export type LyrianArmorType = keyof typeof LYRIAN_ARMOR_PROFILES;

/**
 * Starvation: -1 per level to the stat, floored at 0 ("if this reduces your
 * toughness to 0, the effects of starvation become lethal"). Flat/multiplier
 * modifiers then apply through rules-math (flats before multipliers, round down).
 */
function effectiveStat(base: number, starvationLevel: number, modifiers: readonly LyrianModifier[]): number {
    return applyModifiers(Math.max(0, base - starvationLevel), modifiers);
}

export function computeLyrianDerivedStats(input: LyrianDerivedStatsInput): LyrianDerivedStats {
    const starvationLevel = Math.max(0, input.starvationLevel ?? 0);
    const mods = input.statModifiers ?? {};

    const effectiveStats: Record<LyrianStatName, number> = {
        power: effectiveStat(input.power, starvationLevel, mods.power ?? []),
        focus: effectiveStat(input.focus, starvationLevel, mods.focus ?? []),
        agility: effectiveStat(input.agility, starvationLevel, mods.agility ?? []),
        toughness: effectiveStat(input.toughness, starvationLevel, mods.toughness ?? []),
        fitness: effectiveStat(input.fitness ?? 0, starvationLevel, mods.fitness ?? []),
        cunning: effectiveStat(input.cunning ?? 0, starvationLevel, mods.cunning ?? []),
        reason: effectiveStat(input.reason ?? 0, starvationLevel, mods.reason ?? []),
        awareness: effectiveStat(input.awareness ?? 0, starvationLevel, mods.awareness ?? []),
        presence: effectiveStat(input.presence ?? 0, starvationLevel, mods.presence ?? []),
    };

    const isGrunt = (input.unitTier ?? 'pc') === 'grunt';

    // AP: 4 (grunts 2); Head Injury and Shaken -1 each; Weakened caps at 2; floor 0.
    let maxAp = isGrunt ? 2 : 4;
    if (input.headInjury) maxAp -= 1;
    if (input.shaken) maxAp -= 1;
    if (input.weakened) maxAp = Math.min(maxAp, 2);
    maxAp = Math.max(0, maxAp);

    // RP: 2 + Agility (grunts 1); Muscle Injury -2; Weakened caps at 1; floor 0.
    let maxRp = isGrunt ? 1 : 2 + effectiveStats.agility;
    if (input.muscleInjury) maxRp -= 2;
    if (input.weakened) maxRp = Math.min(maxRp, 1);
    maxRp = Math.max(0, maxRp);

    // Unproficient armor/shield: "lowers the guard gained from it by 1 and
    // increases the Evasion penalty by 1."
    const proficient = input.armorProficient ?? true;
    const proficiencyGuardPenalty = proficient ? 0 : 1;
    const evasionPenalty = (input.armorEvasionPenalty ?? 0) + (proficient ? 0 : 1);

    // Speed: 20 base; Leg Injury -10 / Foot Injury -5 are flat effects and
    // apply BEFORE the Slow / Astra halving (RB L23: "apply flat effects
    // before doubling or halving").
    let speed = input.baseSpeed ?? 20;
    if (input.legInjury) speed -= 10;
    if (input.footInjury) speed -= 5;
    if (input.isSlowed || (input.astraCorruptionLevel ?? 0) >= 5) {
        speed = halve(speed);
    }

    return {
        effectiveStats,
        maxHp: 20 + effectiveStats.toughness * 10,
        maxMana: 6 + effectiveStats.power,
        maxAp,
        maxRp,
        // Wound Injury: "your Evasion rating is reduced by 2" — the base
        // Evasion rating only; the Dodge reaction value is separate.
        evasion: 7 + effectiveStats.agility - evasionPenalty - (input.woundInjury ? 2 : 0),
        dodgeEvasion: (input.isRooted ? 13 : 20) + effectiveStats.agility - evasionPenalty,
        guard: Math.max(0, (input.equipmentGuard ?? 0) + effectiveStats.toughness - proficiencyGuardPenalty),
        blockGuard: 2 * effectiveStats.toughness + (input.armorBlockValue ?? 0) + (input.shieldBlockBonus ?? 0),
        potency: 11 + effectiveStats.focus,
        saveBonus: effectiveStats.toughness,
        initiativeBonus: Math.max(0, effectiveStats.agility - (input.armorInitPenalty ?? 0)),
        speed,
        // AF-08: the persisted burden_limit override is the base (mirrors
        // inventory.repo getLyrianBurdenLimit); starvation still cuts 5.
        burdenLimit: Math.max(0, (input.baseBurdenLimit ?? 10) - (starvationLevel > 0 ? 5 : 0)),
        astraResistance: roundDown((input.spiritCore ?? 0) / 500),
        // Injury-table surfaced modifiers (RB L941): consumed by the damage
        // pipeline (incoming damage), the attack resolver (accuracy), the
        // Perception/sight checks, and the weapon-equipment seam (hands).
        incomingDamageBonus: input.woundInjury ? 1 : 0,
        accuracyPenalty: input.eyeInjury ? 3 : 0,
        sightCheckPenalty: input.eyeInjury ? 10 : 0,
        mainHandInjured: input.mainHandInjury ?? false,
        offHandInjured: input.offHandInjury ?? false,
    };
}