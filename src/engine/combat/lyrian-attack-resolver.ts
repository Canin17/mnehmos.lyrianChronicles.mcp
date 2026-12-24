/**
 * Lyrian Chronicles v0.13.3 — ATTACK & DEFENSE RESOLUTION PIPELINE (P6.5)
 *
 * Pure resolver for the complete attack sequence ("Attacking & Defending",
 * rulebook-0.13.3.md). "LLM describes, engine validates" — nothing here
 * touches the database or engine state.
 *
 * Canon sequence:
 *
 *   "Once you pick a target that matches these requirements, you roll the
 *   accuracy check. ... Light and Heavy attacks are usually 1d20 + your focus.
 *   Precise attacks are 1d20 + (focus x 2) ... The rolled number is compared
 *   to the target's Evasion. If it matches or surpasses the target's Evasion,
 *   the attack hits. Roll for damage. ... After seeing the damage, the
 *   defender may choose how they wish to react to the attack."
 *
 *   1. Accuracy — "Light/Heavy attacks: These require an accuracy check that
 *      is 1d20 + Focus. Precise attacks: These require an accuracy check that
 *      is 1d20 + (Focus x 2)."
 *   2. Damage roll — "Light attacks deal 2d4 + Power points of damage. Heavy
 *      attacks deal 4d6 + (Power x 2) damage. If the attack is a melee attack
 *      made with a Two-Handed melee weapon, it deals 5d6 + (Power x 2)
 *      instead." Precise deals 2d4 + Power ("Actions in combat").
 *   3. Defender choice (after seeing the damage):
 *      - Dodge (1 RP): "Dodge increases the Evasion of a character by 13 ...
 *        Evasion = 20 + Agility" (Rooted: 13 + Agility — derived stats).
 *      - Block (1 RP): "Guard (Block) = 2 x Toughness + Armor Block Value. An
 *        attack against a character using Block automatically hits, regardless
 *        of what the accuracy check was."
 *      - Do nothing: the attack resolves as normal.
 *   4. Guard — "After the damage is rolled, any guard the defender has is
 *      subtracted from the damage. If the block action, or a similar sort of
 *      damage reducing action was used then this damage can be reduced to 0.
 *      Otherwise, regardless of how much guard the defender has, the attack
 *      will always do at least 1 point of damage."
 *   5. Resistance/reduction — "Damage resistance or damage reduction effects
 *      such as from the acolyte's 'Angel's Embrace' are applied after the
 *      guard has been applied and may still reduce damage to 0."
 *   6. Temporary HP — "Temporary HP is subtracted before your actual hit
 *      points are." It "does not protect against 'On damage' effects".
 *   7. HP — "The damage taken is then subtracted from the defender's hit
 *      points. A character that drops to 0 HP or lower is Downed."
 *
 * Keywords (keywords.json / config/lyrian-v0.13.3-runtime.json — exact texts
 * verified against the runtime catalog):
 *   Sure Hit — "Sure hit attacks always hit and do not require an accuracy
 *     roll, but they automatically miss against targets with full cover."
 *   Lock On — "Lock On attacks ignore the bonus from dodge."
 *   Lockstep — "This attack always matches the target's base evasion
 *     (including bonuses etc, but they may still dodge it like normal)."
 *   Full Pierce — "Full pierce attacks cannot be reduced by guard."
 *   Half Pierce — "Half Pierce attacks ignore Guard, unless the target takes
 *     the Block action or Dodge action."
 *   Pinpoint — "You ignore points of the target's guard equal to your Focus.
 *     Cannot reduce guard below 0." (Precise attacks carry it implicitly:
 *     "This attack has Pinpoint".)
 *   Block Crush — "Block Crush attacks ignore any additional Guard gained
 *     from the Block action." (Wind Wall calls it "Guard Crush".)
 *   Crushing — "On an unblocked hit, this attack deals a minimum damage equal
 *     to your Power."
 *   Shieldbreaker — "This attack deals double damage to the HP of Shields and
 *     Temporary HP. Any carryover damage is not doubled."
 *   Expose — "The target's crit threshold is reduced by the expose value
 *     (base 1, reducing normal crit threshold from 20→19). Stacks with
 *     katana's reduced crit threshold ... Expose is removed once the target
 *     is critically hit (regardless of if they defend or not)." Removal is
 *     caller state; the resolution reports `critical` so the caller can drop it.
 *   Keen (Katana weapon property, not a catalog keyword) — "You score a
 *     critical hit on a 19 or 20."
 *
 * Critical hits — "When an accuracy roll is made and the number rolled is a
 *   20 and the attack is a hit, the attack is a critical hit. A person taking
 *   the Block action cannot be critically hit. A critical hit deals maximum
 *   damage instead of rolling for the damage done. It also gains the
 *   half-pierce (ignores Guard unless the target Dodges or Blocks) effect."
 *
 * True damage — "not reduced by Guard or any other effect such as shields or
 *   temporary HP ... ignores most forms of damage reduction, unless the damage
 *   reduction specifically states it works on true damage." Modelled via
 *   `isTrueDamage` + `matchesDamageType` (only a 'true' modifier matches).
 *
 * On hit / on damage — "On Hit abilities take effect if the accuracy roll was
 *   successful, regardless of whether the attack did damage or not. On damage
 *   abilities take effect when you deal damage to the target. If the damage is
 *   reduced to 0, then the effect is negated." Temp HP loss still counts as
 *   damage dealt, so `onDamage` is judged before pool absorption.
 *
 * Design calls (rulebook silent or task-level):
 *   - HALF PIERCE: the task brief summarizes it as "halves Guard rounded
 *     down", but every canon source (keywords.json v0.13.3, sheet-keywords,
 *     the 10 ability write-ups, the rulebook crit line) says "ignore Guard,
 *     unless the target takes the Block action or Dodge action". The engine
 *     implements the canon text: Guard is ignored entirely against a
 *     defender who neither Dodged nor Blocked, and applies in full when they did.
 *   - Damage modifier categories follow the existing combat engine's order
 *     (immunity → resistance → vulnerability) with hierarchical
 *     `matchesDamageType` matching; flat reductions (Angel's Embrace-style
 *     "damage reduction effects") subtract last and floor at 0. Resistance
 *     halves (round down), so resistance CAN reduce damage to 0 (halve(1)).
 *   - Block Crush: the Block action was still used (auto-hit, no crit,
 *     min-0 floor) — only its Guard boost is ignored, so the defender's
 *     normal Guard applies with the blocked floor of 0.
 *   - Shield/Temp HP pools absorb in order shield → temp → HP (airship canon:
 *     "All damage is transfered to the shields ... first"; temp HP:
 *     "subtracted before your actual hit points"). Shieldbreaker doubles the
 *     damage arriving at the pools; the carryover past them is not doubled.
 *   - Dodge/Block RP costs (1 RP each, 0 with Dueling) are the caller's —
 *     this resolver is the post-choice pipeline step.
 *   - Downed mortally-wounded thresholds and grunt instant-death are caller
 *     state; `downed` reports HP ≤ 0 only.
 *
 * P6.9 condition modifiers — `aggregateConditionModifiers` output rides on
 *   `attacker.conditionModifiers` / `defender.conditionModifiers` (caller-
 *   aggregated; H3-09). The resolver applies the attack-relevant subset:
 *   Blinded accuracy penalty + Sure-Hit loss (5+), Sickened/Calcification
 *   stat mods (Power/Focus), Illumination accuracy bonus, Offstep, Stagger
 *   evasion penalty, Sunder/Petrify guard delta, Expose crit-threshold
 *   reduction, Soaked incoming damage bonus. Derived-stat conditions
 *   (Rooted/Slowed/Prone/...) stay caller state.
 *
 * Defender values (`evasion`, `dodgeEvasion`, `guard`, `blockGuard`) are the
 * derived stats from computeLyrianDerivedStats (P3.2) or the two-value
 * statblock printout ("Dodge: a / b", "Guard: a / b").
 *
 * No engine imports: consumed by combat (P6) tool handlers.
 */

import seedrandom from 'seedrandom';
import { isTrueDamage, matchesDamageType } from '../../schema/damage.js';
import { applyModifiers, halve, roundDown, type LyrianModifier } from '../lyrian/rules-math.js';
import type { LyrianAttackType } from '../lyrian/weapons.js';
import type { LyrianConditionModifiers } from './lyrian-conditions.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The defender's choice after seeing the rolled damage. */
export type LyrianDefenseReaction = 'dodge' | 'block' | 'none';

/**
 * Attack keyword flags. Keyword texts are verified against
 * config/lyrian-v0.13.3-runtime.json (see module header for the canon
 * definitions each flag implements).
 */
export interface LyrianAttackKeywords {
    /** "Always hit and do not require an accuracy roll ... automatically miss against targets with full cover." */
    sureHit?: boolean;
    /** "Ignore the bonus from dodge." */
    lockOn?: boolean;
    /** "Always matches the target's base evasion ... may still dodge it like normal." */
    lockstep?: boolean;
    /** "Cannot be reduced by guard." */
    fullPierce?: boolean;
    /** "Ignore Guard, unless the target takes the Block action or Dodge action." */
    halfPierce?: boolean;
    /** "Ignore points of the target's guard equal to your Focus." (Precise attacks imply it.) */
    pinpoint?: boolean;
    /** "Ignore any additional Guard gained from the Block action." */
    blockCrush?: boolean;
    /** "On an unblocked hit, deals a minimum damage equal to your Power." */
    crushing?: boolean;
    /** "Double damage to the HP of Shields and Temporary HP." */
    shieldbreaker?: boolean;
    /** Katana: "You score a critical hit on a 19 or 20." */
    keen?: boolean;
    /** Expose value on the target (base 1): lowers the crit threshold. */
    expose?: number;
}

export interface LyrianAttackAttackerInput {
    power: number;
    focus: number;
    attackType: LyrianAttackType;
    /** Two-Handed melee weapon: Heavy deals 5d6 + (2 x Power) instead of 4d6. */
    isTwoHandedMelee?: boolean;
    /** Flat situational/ability bonus to the accuracy check. */
    accuracyBonus?: number;
    /** Incoming damage type (Lyrian; hierarchical subtype matching applies). */
    damageType: string;
    /** Ability/item damage modifications — rules-math (flats before multipliers, round down). */
    damageModifiers?: readonly LyrianModifier[];
    keywords?: LyrianAttackKeywords;
    /**
     * P6.9 (H3-09): aggregated condition modifiers on the ATTACKER
     * (aggregateConditionModifiers — the caller aggregates). Blinded accuracy
     * penalty + Sure-Hit loss (5+), Sickened/Calcification stat mods.
     */
    conditionModifiers?: LyrianConditionModifiers;
    /**
     * Weapon-group damage profile (P8.4 resolveWeaponAttackProfile) — preferred
     * over the attack-type base profile when the caller resolved one: the
     * improvised ("2d4" no Power / "2d6 + Power"), unproficient-unarmed (flat
     * 1) and 2H-melee (5d6 + 2xPower) rules only reach play through here
     * (Ponytail #1). `flatDamage` carries the unproficient-unarmed flat value.
     */
    damageProfile?: LyrianAttackDamageProfile & { flatDamage?: number };
}

export interface LyrianAttackDefenderInput {
    /** Effective evasion (7 + Agility − penalties + cover/status bonuses). */
    evasion: number;
    /** Evasion against the Dodge reaction (20/13 + Agility − penalties). */
    dodgeEvasion: number;
    /** Normal Guard (equipment value + Toughness). */
    guard: number;
    /** Guard against the Block reaction (2 × Toughness + armor/shield block values). */
    blockGuard: number;
    hp: number;
    /** Temporary HP pool ("subtracted before your actual hit points"). Caller keeps the non-stacking "higher wins" rule on gain. */
    tempHp?: number;
    /** Shield HP pool (Angel's Embrace-style shield, airship shields). Absorbs before temp HP. */
    shieldHp?: number;
    resistances?: readonly string[];
    vulnerabilities?: readonly string[];
    immunities?: readonly string[];
    /** Flat damage reductions per type ("damage reduction effects"). */
    damageReductions?: readonly { type: string; amount: number }[];
    /**
     * P6.9 (H3-09): aggregated condition modifiers on the DEFENDER
     * (aggregateConditionModifiers — the caller aggregates). Stagger evasion
     * penalty, Sunder/Petrify guard delta, Expose crit-threshold reduction,
     * Soaked incoming damage bonus, Illumination accuracy bonus, Offstep.
     */
    conditionModifiers?: LyrianConditionModifiers;
    /** Wound Injury (RB L941): "you take an additional 1 damage" every time
     *  you take damage (H2-18) — flat, applied after resistance. */
    incomingDamageBonus?: number;
    /** Full cover: sure-hit attacks automatically miss against it. */
    inFullCover?: boolean;
}

export interface LyrianAttackResolverInput {
    attacker: LyrianAttackAttackerInput;
    defender: LyrianAttackDefenderInput;
    /** Defender's choice after seeing the rolled damage. Default 'none'. */
    reaction?: LyrianDefenseReaction;
    /** Injectable d20 roller (1-20). Not called on a sure hit (no accuracy roll). */
    rollD20?: () => number;
    /** Injectable single-die roller for damage dice. */
    rollDie?: (sides: number) => number;
    /** Deterministic seed (seedrandom) when rollers are not injected. */
    seed?: string;
    /** Injectable raw [0,1) roller (CombatRNG shape); one shared stream feeds
     *  accuracy + damage. Beats seed. */
    random?: () => number;
}

// ---------------------------------------------------------------------------
// Result breakdowns
// ---------------------------------------------------------------------------

export interface LyrianAttackAccuracyBreakdown {
    /** false on a sure hit ("do not require an accuracy roll"). */
    rolled: boolean;
    /** d20 face value (null when no roll was made). */
    roll: number | null;
    /** Focus contribution (precise: 2 × Focus). */
    focusBonus: number;
    accuracyBonus: number;
    /** Blinded penalty subtracted from the accuracy total (P6.9). */
    accuracyPenalty: number;
    /** roll + focusBonus + accuracyBonus - accuracyPenalty (null when no roll). */
    total: number | null;
    /** Evasion actually compared against (dodge evasion on Dodge; Lock On undoes the dodge bonus). */
    targetEvasion: number;
    hit: boolean;
    /** Why the attack hit or missed. */
    cause: string;
}

export interface LyrianAttackGuardBreakdown {
    /** false on true damage or a miss (Guard does not participate). */
    applied: boolean;
    /** Effective Guard subtracted (after pierce/pinpoint/block-crush adjustments). */
    value: number;
    /** Which Guard value was used and why. */
    source: string;
    /** Minimum-damage floor applied after subtraction (blocked 0, unblocked 1). */
    floor: number;
    /** Damage after the Guard step. */
    after: number;
}

export interface LyrianAttackResistanceBreakdown {
    damageType: string;
    trueDamage: boolean;
    /** A matching immunity → damage 0. */
    immune: boolean;
    /** A matching resistance → halved (round down; can reach 0). */
    resistant: boolean;
    /** A matching vulnerability → doubled. */
    vulnerable: boolean;
    /** Sum of matching flat reductions. */
    flatReduction: number;
    /** Soaked-style incoming damage bonus applied after resistance (P6.9). */
    incomingBonus: number;
    /** Damage after the resistance step. */
    after: number;
}

export interface LyrianAttackPoolStep {
    before: number;
    absorbed: number;
    after: number;
}

export interface LyrianAttackPoolsBreakdown {
    shieldbreaker: boolean;
    /** null when the defender has no shield HP pool (or true damage / miss skips pools). */
    shield: LyrianAttackPoolStep | null;
    temp: LyrianAttackPoolStep | null;
}

export interface LyrianAttackResolution {
    /** The defender reaction the attack resolved against. */
    reaction: LyrianDefenseReaction;
    accuracy: LyrianAttackAccuracyBreakdown;
    /** Crit threshold: 20 − Keen (1) − Expose value, floored at 1. */
    critThreshold: number;
    critical: boolean;
    /** Damage formula: '2d4 + Power' / '4d6 + (2 x Power)' / '5d6 + (2 x Power)'. */
    damageFormula: string;
    diceCount: number;
    diceSides: number;
    /** Individual damage dice (empty on a crit — maximum instead of rolling). */
    diceRolls: number[];
    powerBonus: number;
    /** Dice total + Power (crit: maximum), before ability/item modifiers. */
    rolledDamage: number;
    /** Damage after applyModifiers — what the Guard step sees. */
    attackDamage: number;
    guard: LyrianAttackGuardBreakdown;
    resistance: LyrianAttackResistanceBreakdown;
    /** Crushing: the Power minimum applied on an unblocked hit (null when none). */
    crushingMinimum: number | null;
    pools: LyrianAttackPoolsBreakdown;
    hpBefore: number;
    hpAfter: number;
    hpLost: number;
    /** "A character that drops to 0 HP or lower is Downed." */
    downed: boolean;
    /** "On Hit abilities take effect if the accuracy roll was successful." */
    onHit: boolean;
    /** "On damage abilities take effect when you deal damage ... reduced to 0 negates." */
    onDamage: boolean;
    /** Step-by-step human-readable resolution. */
    breakdown: string[];
}

// ---------------------------------------------------------------------------
// Damage profiles
// ---------------------------------------------------------------------------

export interface LyrianAttackDamageProfile {
    formula: string;
    diceCount: number;
    diceSides: number;
    /** Power multiplier: Heavy deals (Power x 2). */
    powerMultiplier: number;
}

/**
 * Base attack damage ("Actions in combat"). Two-Handed melee Heavy: "you deal
 * 5d6 damage instead of 4d6" (melee-only — P8.4 verified).
 */
export function getLyrianAttackDamageProfile(
    attackType: LyrianAttackType,
    isTwoHandedMelee: boolean,
): LyrianAttackDamageProfile {
    if (attackType === 'heavy') {
        return isTwoHandedMelee
            ? { formula: '5d6 + (2 x Power)', diceCount: 5, diceSides: 6, powerMultiplier: 2 }
            : { formula: '4d6 + (2 x Power)', diceCount: 4, diceSides: 6, powerMultiplier: 2 };
    }
    // Light: "2d4 + Power". Precise: "2d4 + Power" (focus doubled for accuracy).
    return { formula: '2d4 + Power', diceCount: 2, diceSides: 4, powerMultiplier: 1 };
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

function createRollers(input: LyrianAttackResolverInput) {
    const random = input.random;
    const seeded = input.seed ? seedrandom(input.seed) : null;
    const rollD20 =
        input.rollD20 ??
        (random
            ? () => Math.floor(random() * 20) + 1
            : seeded
              ? () => Math.floor(seeded() * 20) + 1
              : () => Math.floor(Math.random() * 20) + 1);
    const rollDie =
        input.rollDie ??
        (random
            ? (sides: number) => Math.floor(random() * sides) + 1
            : seeded
              ? (sides: number) => Math.floor(seeded() * sides) + 1
              : (sides: number) => Math.floor(Math.random() * sides) + 1);
    return { rollD20, rollDie };
}

export function resolveLyrianAttack(input: LyrianAttackResolverInput): LyrianAttackResolution {
    const { attacker, defender } = input;
    const reaction: LyrianDefenseReaction = input.reaction ?? 'none';
    const keywords = attacker.keywords ?? {};
    const damageType = attacker.damageType;
    const trueDamage = isTrueDamage(damageType);
    const { rollD20, rollDie } = createRollers(input);
    const breakdown: string[] = [];

    // --- P6.9 condition modifiers (aggregateConditionModifiers, caller-aggregated)
    const attackerMods = attacker.conditionModifiers;
    const defenderMods = defender.conditionModifiers;
    // "When making a roll that uses Focus, Power, Agility or Toughness, they
    // are treated as 1 lower" (Sickened/Calcification) — the stats this
    // resolver consumes are Focus (accuracy) and Power (damage).
    const attackerPower = attackerMods?.statModifiers.power !== undefined
        ? applyModifiers(attacker.power, attackerMods.statModifiers.power)
        : attacker.power;
    const attackerFocus = attackerMods?.statModifiers.focus !== undefined
        ? applyModifiers(attacker.focus, attackerMods.statModifiers.focus)
        : attacker.focus;

    breakdown.push(
        `Reaction: ${reaction === 'none' ? 'none — the attack resolves as normal' : reaction} ` +
            `(Dodge/Block cost 1 RP each — paid by the caller)`,
    );

    // --- 1. Accuracy check -------------------------------------------------
    const focusBonus = attacker.attackType === 'precise' ? attackerFocus * 2 : attackerFocus;
    // Blinded: "-X penalty to their accuracy rolls". Illumination (a defender
    // condition): "the next attack against you gets a X bonus to the accuracy
    // roll" — both fold into the same situational-bonus slot.
    const accuracyPenalty = attackerMods?.accuracyPenalty ?? 0;
    const accuracyBonus = (attacker.accuracyBonus ?? 0)
        + (defenderMods?.illuminationAccuracyBonus ?? 0)
        - accuracyPenalty;
    // "Blinded for 5 or higher ... cannot gain Sure Hit on their attacks."
    const sureHit = keywords.sureHit === true && attackerMods?.blindedBlocksSureHit !== true;

    // The evasion the accuracy total is compared against. Dodge boosts it
    // ("Dodge increases the Evasion of a character by 13"); Lock On ignores
    // that bonus; Lockstep still lets the target dodge like normal.
    // Stagger: "evasion reduced by X" (P6.9).
    const evasionPenalty = defenderMods?.evasionPenalty ?? 0;
    const targetEvasion = Math.max(0,
        (reaction === 'dodge' && !keywords.lockOn ? defender.dodgeEvasion : defender.evasion)
        - evasionPenalty);

    let roll: number | null = null;
    let total: number | null = null;
    let hit = false;
    let cause: string;

    if (sureHit) {
        // "Sure hit attacks always hit and do not require an accuracy roll,
        // but they automatically miss against targets with full cover."
        hit = defender.inFullCover !== true;
        cause = hit
            ? 'sure hit — always hits, no accuracy roll'
            : 'sure hit vs full cover — automatic miss';
    } else {
        roll = rollD20();
        total = roll + focusBonus + accuracyBonus;
        if (reaction === 'block') {
            // "An attack against a character using Block automatically hits,
            // regardless of what the accuracy check was."
            hit = true;
            cause = 'block — automatically hits regardless of the accuracy check';
        } else if (reaction === 'dodge') {
            hit = total >= targetEvasion;
            cause = keywords.lockOn
                ? `lock on — dodge bonus ignored; ${hit ? 'matches' : 'below'} base Evasion`
                : `dodge — accuracy total ${hit ? 'meets or surpasses' : 'below'} the boosted Dodge Evasion`;
        } else if (keywords.lockstep || defenderMods?.offstep === true) {
            // "This attack always matches the target's base evasion."
            // Offstep (P6.9): "attacks against you always match your base evasion".
            hit = true;
            cause = (keywords.lockstep ? 'lockstep' : 'offstep') + ' — always matches the target base evasion';
        } else {
            hit = total >= targetEvasion;
            cause = `accuracy total ${hit ? 'meets or surpasses' : 'below'} Evasion`;
        }
    }
    // Petrify (P6.9, A4): "+10 Guard; usable as cover; all attacks against
    // you automatically hit." The accuracy roll still happens — a natural 20
    // on a hit is still a critical — and Block's auto-hit stays as-is.
    if (defenderMods?.petrified === true) {
        hit = true;
        cause = 'petrified — all attacks automatically hit';
    }

    breakdown.push(
        sureHit
            ? `Accuracy: SURE HIT — no accuracy roll (${cause})`
            : `Accuracy: d20(${roll}) + Focus ${focusBonus} + bonus ${accuracyBonus} = ${total} ` +
                  `vs Evasion ${targetEvasion} — ${hit ? 'HIT' : 'MISS'} (${cause})`,
    );

    // --- 2. Critical hit ----------------------------------------------------
    // "When an accuracy roll is made and the number rolled is a 20 and the
    // attack is a hit, the attack is a critical hit. A person taking the Block
    // action cannot be critically hit." Keen: 19 or 20. Expose lowers the
    // threshold and stacks with Keen.
    const critThreshold = Math.max(
        1,
        20 - (keywords.keen === true ? 1 : 0) - Math.max(0, keywords.expose ?? 0)
            // Expose condition on the target (P6.9): "the target's crit
            // threshold is reduced by the expose value" — stacks with the keyword.
            - (defenderMods?.critThresholdReduction ?? 0),
    );
    const critical = roll !== null && hit && reaction !== 'block' && roll >= critThreshold;
    if (critical) {
        breakdown.push(
            `CRITICAL HIT — natural ${roll} >= threshold ${critThreshold}: maximum damage instead ` +
                'of rolling, gains Half Pierce (ignores Guard unless the target Dodged or Blocked)',
        );
    }

    // --- 3. Damage roll -----------------------------------------------------
    // A caller-resolved weapon profile (P8.4) wins over the attack-type base:
    // the improvised ("2d4" no Power / "2d6 + Power"), unproficient-unarmed
    // (flat 1) and 2H-melee (5d6) rules only reach play through here
    // (Ponytail #1).
    const profile: LyrianAttackDamageProfile & { flatDamage?: number } =
        attacker.damageProfile ?? getLyrianAttackDamageProfile(
            attacker.attackType,
            attacker.isTwoHandedMelee === true,
        );
    const diceRolls: number[] = [];
    let diceTotal = 0;
    if (critical) {
        // "A critical hit deals maximum damage instead of rolling."
        diceTotal = profile.diceCount * profile.diceSides;
    } else {
        for (let i = 0; i < profile.diceCount; i += 1) {
            const die = rollDie(profile.diceSides);
            diceRolls.push(die);
            diceTotal += die;
        }
    }
    const powerBonus = profile.powerMultiplier * attackerPower;
    const flatDamage = profile.flatDamage ?? 0;
    const rolledDamage = diceTotal + powerBonus + flatDamage;
    const modifiers = attacker.damageModifiers ?? [];
    const attackDamage = applyModifiers(rolledDamage, modifiers);
    breakdown.push(
        `Damage: ${profile.formula} = ` +
            (critical
                ? `MAX ${diceTotal}`
                : diceRolls.length > 0
                    ? `${diceRolls.join(' + ')} = ${diceTotal}`
                    : `0 (flat damage ${flatDamage})`) +
            ` + Power ${powerBonus} = ${rolledDamage}` +
            (modifiers.length > 0 ? `; ability/item modifiers -> ${attackDamage}` : ''),
    );

    // --- 4. Guard step ------------------------------------------------------
    const guard: LyrianAttackGuardBreakdown = {
        applied: false,
        value: 0,
        source: '',
        floor: 0,
        after: 0,
    };
    let afterGuard = 0;
    if (!hit) {
        guard.source = 'attack missed — no damage applied';
        afterGuard = 0;
    } else if (trueDamage) {
        // "True damage is damage that is not reduced by Guard..."
        guard.source = 'true damage — ignores Guard';
        afterGuard = attackDamage;
        guard.applied = false;
    } else {
        guard.applied = true;
        let value: number;
        let source: string;
        // Sunder: "guard reduced by X"; Petrify: "+10 guard" (P6.9 aggregate
        // guardDelta; never below 0).
        const guardDelta = defenderMods?.guardDelta ?? 0;
        if (reaction === 'block') {
            if (keywords.blockCrush === true) {
                // "Block Crush attacks ignore any additional Guard gained from
                // the Block action" — the normal Guard applies instead. The
                // Block action was still used (auto-hit, no crit, min-0 floor).
                value = defender.guard + guardDelta;
                source = 'block crush — ignores the additional Guard gained from the Block action (normal Guard)';
            } else {
                value = defender.blockGuard + guardDelta;
                source = 'block — Guard (Block) = 2 x Toughness + Armor Block Value + shield block bonus';
            }
        } else {
            value = defender.guard + guardDelta;
            source = 'normal guard (equipment value + Toughness)';
        }
        if (guardDelta !== 0) {
            value = Math.max(0, value);
            source += `; P6.9 condition guard delta ${guardDelta > 0 ? '+' : ''}${guardDelta}`;
        }
        if (keywords.fullPierce === true) {
            value = 0;
            source += '; full pierce — cannot be reduced by Guard';
        } else if ((keywords.halfPierce === true || critical) && reaction === 'none') {
            // Canon: "Half Pierce attacks ignore Guard, unless the target
            // takes the Block action or Dodge action." A critical hit GAINS
            // the half-pierce effect ("It also gains the half-pierce ...").
            value = 0;
            source +=
                (keywords.halfPierce === true ? '' : ' (critical hit gains half pierce)') +
                '; half pierce — ignores Guard (target took neither Block nor Dodge)';
        }
        // "You ignore points of the target's guard equal to your Focus.
        // Cannot reduce guard below 0." Precise attacks carry it implicitly.
        const pinpoint = keywords.pinpoint === true || attacker.attackType === 'precise';
        if (pinpoint && value > 0) {
            const ignored = Math.min(value, attackerFocus);
            value -= ignored;
            source += `; pinpoint — ignores ${ignored} Guard points equal to Focus (never below 0)`;
        }
        // "If the block action ... was used then this damage can be reduced
        // to 0. Otherwise ... the attack will always do at least 1 point."
        const floor = reaction === 'block' ? 0 : 1;
        afterGuard = Math.max(floor, roundDown(attackDamage) - value);
        guard.value = value;
        guard.source = source;
        guard.floor = floor;
        guard.after = afterGuard;
    }
    breakdown.push(
        hit
            ? trueDamage
                ? `Guard: skipped — true damage ignores Guard`
                : `Guard: ${guard.source} — ${guard.value} subtracted, floor ${guard.floor} -> ${guard.after}`
            : `Guard: ${guard.source}`,
    );

    // --- 5. Resistance / vulnerability / immunity / flat reduction ----------
    const resistances = defender.resistances ?? [];
    const vulnerabilities = defender.vulnerabilities ?? [];
    const immunities = defender.immunities ?? [];
    const reductions = defender.damageReductions ?? [];
    // Soaked (P6.9): "takes X additional damage when taking Lightning damage"
    // — additive after the resistance step (type-hierarchical matching).
    const incomingBonus = (defenderMods?.incomingDamageBonus ?? [])
        .filter((bonus) => matchesDamageType(damageType, bonus.type))
        .reduce((sum, bonus) => sum + bonus.amount, 0);
    const resistance: LyrianAttackResistanceBreakdown = {
        damageType,
        trueDamage,
        immune: immunities.some((modifier) => matchesDamageType(damageType, modifier)),
        resistant: resistances.some((modifier) => matchesDamageType(damageType, modifier)),
        vulnerable: vulnerabilities.some((modifier) => matchesDamageType(damageType, modifier)),
        flatReduction: reductions
            .filter((reduction) => matchesDamageType(damageType, reduction.type))
            .reduce((sum, reduction) => sum + reduction.amount, 0),
        incomingBonus,
        after: 0,
    };
    let afterResistance = 0;
    if (hit) {
        let current = afterGuard;
        if (resistance.immune) {
            current = 0;
        } else {
            // "Damage resistance ... applied after the guard has been applied
            // and may still reduce damage to 0." True damage bypasses every
            // modifier except a 'true' one (matchesDamageType enforces it).
            if (resistance.resistant) current = halve(current);
            if (resistance.vulnerable) current *= 2;
            current = Math.max(0, current - resistance.flatReduction);
            current += resistance.incomingBonus;
        }
        afterResistance = current;
        resistance.after = current;
    }
    breakdown.push(
        `Resistance (${damageType}${trueDamage ? ', true damage' : ''}): ` +
            `immune=${resistance.immune} resistant=${resistance.resistant} vulnerable=${resistance.vulnerable} ` +
            `flat=${resistance.flatReduction}` +
            (resistance.incomingBonus > 0 ? ` soaked=+${resistance.incomingBonus}` : '') +
            ` -> ${resistance.after}`,
    );

    // --- 5b. Wound Injury ----------------------------------------------------
    // "Everytime you take damage, you take an additional 1 damage" (RB L941)
    // — flat, after resistance, before the crushing floor and pool absorption
    // (H2-18: the sheet's incomingDamageBonus reaches the damage pipeline).
    const woundIncoming = hit ? Math.max(0, defender.incomingDamageBonus ?? 0) : 0;
    if (woundIncoming > 0) {
        afterResistance += woundIncoming;
        breakdown.push(`Wound Injury: +${woundIncoming} incoming damage -> ${afterResistance}`);
    }

    // --- 6. Crushing floor --------------------------------------------------
    // "On an unblocked hit, this attack deals a minimum damage equal to your
    // Power." Judged on the damage dealt so far (before pool absorption).
    let dealtDamage = afterResistance;
    let crushingMinimum: number | null = null;
    if (hit && keywords.crushing === true && reaction !== 'block' && dealtDamage < attackerPower) {
        crushingMinimum = attackerPower;
        dealtDamage = attackerPower;
        breakdown.push(`Crushing: unblocked hit — minimum damage raised to Power ${crushingMinimum}`);
    }

    // --- 7. Shield / Temp HP pools (Shieldbreaker) ---------------------------
    const pools: LyrianAttackPoolsBreakdown = {
        shieldbreaker: keywords.shieldbreaker === true,
        shield: null,
        temp: null,
    };
    let hpDamage = hit ? dealtDamage : 0;
    if (hit && !trueDamage) {
        // True damage: "not reduced by Guard or any other effect such as
        // shields or temporary HP."
        const shieldHp = defender.shieldHp ?? 0;
        const tempHp = defender.tempHp ?? 0;
        let incoming = dealtDamage;
        // "This attack deals double damage to the HP of Shields and Temporary
        // HP. Any carryover damage is not doubled." Doubling applies to the
        // damage arriving at the pools; a target without pools takes the
        // carryover undoubled.
        const hasPools = shieldHp > 0 || tempHp > 0;
        if (pools.shieldbreaker && hasPools) {
            incoming *= 2;
            breakdown.push(`Shieldbreaker: damage to shield/temp HP pools doubled -> ${incoming}`);
        }
        if (defender.shieldHp !== undefined) {
            const absorbed = Math.min(shieldHp, incoming);
            incoming -= absorbed;
            pools.shield = { before: shieldHp, absorbed, after: shieldHp - absorbed };
        }
        if (defender.tempHp !== undefined) {
            const absorbed = Math.min(tempHp, incoming);
            incoming -= absorbed;
            pools.temp = { before: tempHp, absorbed, after: tempHp - absorbed };
        }
        hpDamage = incoming;
    }

    // --- 8. HP deduction -----------------------------------------------------
    const hpBefore = defender.hp;
    const hpAfter = hpBefore - hpDamage;
    const downed = hpAfter <= 0;
    breakdown.push(
        `HP: ${hpBefore} - ${hpDamage} = ${hpAfter}` +
            (downed ? ' — DOWNED (0 HP or lower)' : ''),
    );

    // --- 9. On hit / on damage flags ------------------------------------------
    // On Hit: "if the accuracy roll was successful, regardless of whether the
    // attack did damage or not." On Damage: "when you deal damage to the
    // target. If the damage is reduced to 0, then the effect is negated."
    // Temp HP loss still counts ("even if you only lost temporary HP").
    const onHit = hit;
    const onDamage = hit && dealtDamage > 0;

    return {
        reaction,
        accuracy: {
            rolled: !sureHit,
            roll,
            focusBonus,
            accuracyBonus,
            accuracyPenalty,
            total,
            targetEvasion,
            hit,
            cause,
        },
        critThreshold,
        critical,
        damageFormula: profile.formula,
        diceCount: profile.diceCount,
        diceSides: profile.diceSides,
        diceRolls,
        powerBonus,
        rolledDamage,
        attackDamage,
        guard,
        resistance,
        crushingMinimum,
        pools,
        hpBefore,
        hpAfter,
        hpLost: hpDamage,
        downed,
        onHit,
        onDamage,
        breakdown,
    };
}