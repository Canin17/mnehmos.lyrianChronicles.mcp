/**
 * LYRIAN CHRONICLES v0.13.3 — DOWNED, MORTAL WOUND, INJURY TABLE &
 * ENCOUNTER CONCLUSION (P6.8)
 *
 * Pure rules encoding for the post-0-HP combat lifecycle and the end-of-
 * encounter phase. "LLM describes, engine validates" — nothing here touches
 * the database or engine state.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * - "The damage taken is then subtracted from the defender's hit points.
 *   A character that drops to 0 HP or lower is Downed." (L644)
 * - "When a player is reduced to 0 HP they are placed into a downed state
 *   and they fall prone. Any attack against a downed character automatically
 *   hits (Sure Hit) and guard value is reduced to 0 (Full Pierce). Downed
 *   players may still use actions with the 'downed' keyword." (L706)
 * - "Downed players may receive an Injury at the end of combat." (L708)
 * - "If a character is reduced to negative their max hit points they are
 *   mortally wounded and can no longer take any actions. If they are still
 *   mortally wounded at the start of their turn, any effects they have active
 *   or applied automatically vanish. Mortally wounded characters die at the
 *   end of the encounter resolution phase unless the mortal wound is
 *   removed." (L710)
 * - "Enemy heroic creatures may also end up in the downed state when they
 *   are reduced to 0 HP, but grunts always instantly die if they are reduced
 *   to 0 (unless they have an ability that states otherwise). Whether a
 *   creature ends up downed or dead is up to the GM." (L712)
 * - Downed Actions (L866-876): "Downed actions are special actions you can
 *   take while in a downed state. While in the downed state, you cannot use
 *   any other abilities unless they specifically say you can." — Crawl 2 AP
 *   ("you move up to 5ft while Prone"), Grit 2 AP ("You heal for 4 damage"),
 *   Play Dead 4 AP ("The GM may ask for a Deception or Cunning check. This
 *   state ends when you take any action other than Play Dead"), Throw Rock
 *   2 AP ("at a target up to 40ft away for 2 damage ... Sure Hit/Full
 *   Pierce").
 * - Encounter Conclusion (L906-942): "At the end of every encounter an
 *   Encounter Conclusion Phase occurs. The following events occur in order
 *   during this phase. Players may use one Encounter Conclusion action each.
 *   Resolve character deaths and recover from downed. Resolve character
 *   injuries. Distribute Loot. Distribute EXP." — and: "This phase occurs
 *   even if the fight was not a victory, but it may be delayed until the
 *   party is in a safe spot by the GM's discretion." (L910)
 * - Injuries (L932-941): "Characters that have been downed at least once
 *   during combat or received an injury effect receive their injuries now.
 *   A character may receive multiple injuries from being downed during
 *   combat. However, they can only suffer the effects of one injury from
 *   being downed. ... Roll a 1d10 to determine which injury is received"
 *   followed by the 10-injury table, and: "If a character receives an injury
 *   through something other than being downed, such as an ability, then this
 *   injury stacks with the injury from being downed."
 *
 * Design notes (rulebook silent or task-level):
 * - Mortally Wounded is a SUPERSET of Downed (hp <= -maxHp implies hp <= 0):
 *   the character keeps the downed/prone state and the Sure Hit / Full Pierce
 *   attack profile, loses all actions, and their active effects vanish at the
 *   start of their turn. Only grunts skip the downed state entirely (instant
 *   death at 0 HP).
 * - `downedCountThisCombat` counts DOWNING EPISODES (caller-tracked): the
 *   engine increments it on a fresh downing (hp <= 0 while not already
 *   downed) and never decrements — it is the per-combat record the injury
 *   step reads ("downed at least once during combat"). The caller owns
 *   recovery (a character healed above 0 HP is active again but still carries
 *   their downed count and injury eligibility).
 * - "An injury of varying levels" (L934) is encoded as `severity` on the
 *   downed-sourced injury = the number of downing episodes, per the schema's
 *   `LyrianInjurySchema.severity` comment ("tracks the rulebook's 'injury of
 *   varying levels' for repeated downed results"). Downed 3x => 3 injury
 *   levels but ONE table roll and ONE suffered injury (L934-936), exactly as
 *   the task states ("max 1 injury from being downed").
 * - Gather Parts partial yield: "On failure, you receive a % based of how
 *   close your roll was to the DC" (L892) => yieldPercent =
 *   floor(100 * rollTotal / DC), 100 on success. The DCs are canon: 15 grunt
 *   / 20 heroic / 25 boss. "Each monster can only be gathered from once" is
 *   caller state.
 * - Healing caps at max HP (Second Wind "You Heal yourself"; Grit "You heal
 *   for 4 damage"); Draw Mana regains 1 mana capped at maxMana.
 * - Conclusion actions are PLAYER actions ("Players may use one Encounter
 *   Conclusion action each", L909) — one per PC, enforced by the input
 *   shape; a non-PC declaring one is reported ineligible. The phase itself
 *   runs regardless of victory (L910); the GM's "delay until a safe spot"
 *   is caller-side.
 * - Loot (Clim + items) and EXP shares are GM-decided caller input; the
 *   engine echoes the distribution (steps 4-5) and never invents a split.
 *
 * No engine imports beyond the character schema (LYRIAN_INJURY_TYPES is the
 * single source of truth for the injury roll order). Consumed by combat
 * (P6) tool handlers.
 */

import seedrandom from 'seedrandom';
import {
    LYRIAN_INJURY_TYPES,
    type LyrianInjuryType,
    type LyrianUnitTier,
} from '../../schema/character.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** Downed-state attack profile: "automatically hits (Sure Hit) and guard
 *  value is reduced to 0 (Full Pierce)". */
export interface DownedAttackProfile {
    sureHit: boolean;
    fullPierce: boolean;
}

export const DOWNED_ATTACK_PROFILE: DownedAttackProfile = {
    sureHit: true,
    fullPierce: true,
};

/** Downed-state status (rulebook L704-712). */
export type LyrianCombatStatus =
    | 'active'
    | 'downed'
    | 'mortally_wounded'
    | 'dead';

// ---------------------------------------------------------------------------
// 1. evaluateDownedState — HP threshold transitions
// ---------------------------------------------------------------------------

export interface DownedStateInput {
    unitTier: LyrianUnitTier;
    hp: number;
    maxHp: number;
    /** Downing episodes already recorded this combat (default 0). */
    downedCountThisCombat?: number;
    /** Whether the character is already downed/mortally wounded (default false). */
    alreadyDowned?: boolean;
}

export interface DownedStateResult {
    status: LyrianCombatStatus;
    downed: boolean;
    prone: boolean;
    mortallyWounded: boolean;
    dead: boolean;
    /** "Downed players may still use actions with the 'downed' keyword"; a
     *  mortally wounded character "can no longer take any actions". */
    canTakeActions: boolean;
    /** "If they are still mortally wounded at the start of their turn, any
     *  effects they have active or applied automatically vanish." */
    activeEffectsVanishAtTurnStart: boolean;
    /** Null unless the character is downed (including Mortally Wounded). */
    attacksAgainstDowned: DownedAttackProfile | null;
    downedCountThisCombat: number;
    /** True when THIS evaluation produced a fresh downing (count +1). */
    newlyDowned: boolean;
    breakdown: string[];
}

/**
 * Evaluate the Downed / Mortally Wounded / dead state implied by a character's
 * current HP.
 *
 * - Grunt at hp <= 0: instant death ("grunts always instantly die if they are
 *   reduced to 0"). An ability that states otherwise is caller-side.
 * - PC / Heroic / Boss at hp <= 0 and hp > -maxHp: Downed + Prone, with the
 *   Sure Hit / Full Pierce attack profile; a fresh downing increments
 *   `downedCountThisCombat`.
 * - Any non-grunt at hp <= -maxHp: Mortally Wounded (superset of Downed) —
 *   no actions, active effects vanish at the start of their turn.
 */
export function evaluateDownedState(input: DownedStateInput): DownedStateResult {
    const { unitTier, hp, maxHp } = input;
    const priorCount = input.downedCountThisCombat ?? 0;
    const alreadyDowned = input.alreadyDowned ?? false;
    const breakdown: string[] = [];

    // Grunts skip the downed state entirely (L712).
    if (hp <= 0 && unitTier === 'grunt') {
        breakdown.push(
            `HP ${hp} <= 0 — grunt dies instantly ("grunts always instantly die ` +
                `if they are reduced to 0").`,
        );
        return {
            status: 'dead',
            downed: false,
            prone: false,
            mortallyWounded: false,
            dead: true,
            canTakeActions: false,
            activeEffectsVanishAtTurnStart: false,
            attacksAgainstDowned: null,
            downedCountThisCombat: priorCount,
            newlyDowned: false,
            breakdown,
        };
    }

    if (hp > 0) {
        breakdown.push(
            `HP ${hp} > 0 — active. Downed count ${priorCount} persists as the ` +
                `per-combat record for the injury step.`,
        );
        return {
            status: 'active',
            downed: false,
            prone: false,
            mortallyWounded: false,
            dead: false,
            canTakeActions: true,
            activeEffectsVanishAtTurnStart: false,
            attacksAgainstDowned: null,
            downedCountThisCombat: priorCount,
            newlyDowned: false,
            breakdown,
        };
    }

    // hp <= 0, non-grunt: downed (L644/L706), mortally wounded at/below -maxHp (L710).
    const newlyDowned = !alreadyDowned;
    const downedCountThisCombat = priorCount + (newlyDowned ? 1 : 0);
    const mortallyWounded = hp <= -maxHp;

    breakdown.push(
        `HP ${hp} <= 0 — Downed ("A character that drops to 0 HP or lower is ` +
            `Downed"); falls Prone.`,
    );
    breakdown.push(
        'Attacks against them automatically hit (Sure Hit) and guard is reduced to 0 (Full Pierce).',
    );
    if (newlyDowned) {
        breakdown.push(
            `Fresh downing — downedCountThisCombat ${priorCount} -> ${downedCountThisCombat}.`,
        );
    } else {
        breakdown.push(
            `Already downed this combat — downedCountThisCombat stays ${downedCountThisCombat}.`,
        );
    }
    if (mortallyWounded) {
        breakdown.push(
            `HP ${hp} <= -maxHp (${maxHp}) — Mortally Wounded: can no longer ` +
                `take any actions; active effects vanish at the start of their ` +
                `turn; dies at the end of the encounter resolution phase unless ` +
                `the mortal wound is removed.`,
        );
    }

    return {
        status: mortallyWounded ? 'mortally_wounded' : 'downed',
        downed: true,
        prone: true,
        mortallyWounded,
        dead: false,
        canTakeActions: !mortallyWounded,
        activeEffectsVanishAtTurnStart: mortallyWounded,
        attacksAgainstDowned: DOWNED_ATTACK_PROFILE,
        downedCountThisCombat,
        newlyDowned,
        breakdown,
    };
}

// ---------------------------------------------------------------------------
// 2. resolveDownedAction — Downed Actions (rulebook L866-876)
// ---------------------------------------------------------------------------

export type LyrianDownedAction = 'crawl' | 'grit' | 'play_dead' | 'throw_rock';

/** Canon AP costs + verbatim action text (rulebook L866-876). */
export const LYRIAN_DOWNED_ACTIONS = {
    crawl: {
        name: 'Crawl',
        apCost: 2,
        canonText:
            'Crawl: 2 AP : you move up to 5ft while Prone. Can be used while Downed.',
    },
    grit: {
        name: 'Grit',
        apCost: 2,
        canonText: 'Grit: 2 AP: You heal for 4 damage. Can only be used while Downed.',
    },
    play_dead: {
        name: 'Play Dead',
        apCost: 4,
        canonText:
            'Play Dead: 4 AP: You feign death making targets less likely to ' +
            'attack you. The GM may ask for a Deception or Cunning check. This ' +
            'state ends when you take any action other than Play Dead. Can ' +
            'only be used while Downed.',
    },
    throw_rock: {
        name: 'Throw Rock',
        apCost: 2,
        canonText:
            'Throw Rock: 2 AP: You can throw a one handed object (like a stone) ' +
            'at a target up to 40ft away for 2 damage. Can be used while Downed. ' +
            'Sure Hit/Full Pierce.',
    },
} as const;

/** Crawl movement and Throw Rock range, as the rulebook measures them. */
const CRAWL_MOVE_FT = 5;
const THROW_ROCK_RANGE_FT = 40;
const THROW_ROCK_DAMAGE = 2;
const GRIT_HEAL = 4;

export interface DownedActionInput {
    action: LyrianDownedAction;
    /** Actor is in the downed state. */
    downed: boolean;
    mortallyWounded?: boolean;
    dead?: boolean;
    /** AP the actor currently has available. */
    ap: number;
    /** Current HP — enables the post-grit HP report. */
    hp?: number;
    maxHp?: number;
    /** Target distance for Throw Rock (range validation). */
    targetDistanceFt?: number;
}

export interface DownedActionEffects {
    /** Crawl: movement granted (up to 5ft). */
    moveFt?: number;
    /** Crawl: the actor stays Prone. */
    remainsProne?: boolean;
    /** Grit: flat heal. */
    healAmount?: number;
    /** Grit: HP after the heal (capped at maxHp). */
    hpAfter?: number;
    /** Play Dead: the feigned-death state is active. */
    playingDead?: boolean;
    /** Play Dead: "The GM may ask for a Deception or Cunning check." */
    gmCheck?: string;
    /** Throw Rock: damage dealt. */
    damage?: number;
    /** Throw Rock: maximum range. */
    rangeFt?: number;
    /** Throw Rock: "Sure Hit/Full Pierce". */
    sureHit?: boolean;
    fullPierce?: boolean;
}

export interface DownedActionResult {
    action: LyrianDownedAction;
    resolved: boolean;
    reason?: string;
    /** Canon AP cost (the caller pays it). */
    apCost: number;
    effects: DownedActionEffects;
    breakdown: string[];
}

/**
 * Resolve one of the four Downed Actions. Rejections: a dead actor, a
 * Mortally Wounded actor ("can no longer take any actions"), an actor not in
 * the downed state, insufficient AP, and a Throw Rock target beyond 40ft.
 */
export function resolveDownedAction(input: DownedActionInput): DownedActionResult {
    const canon = LYRIAN_DOWNED_ACTIONS[input.action];
    const apCost = canon.apCost;
    const breakdown: string[] = [`${canon.name}: ${canon.canonText}`];

    const reject = (reason: string): DownedActionResult => ({
        action: input.action,
        resolved: false,
        reason,
        apCost,
        effects: {},
        breakdown: [...breakdown, `REJECTED — ${reason}`],
    });

    if (input.dead) {
        return reject('A dead character takes no actions.');
    }
    if (input.mortallyWounded) {
        return reject(
            'Mortally wounded characters can no longer take any actions ' +
                '(rulebook: "can no longer take any actions").',
        );
    }
    if (!input.downed) {
        return reject(
            'Downed actions require the downed state ("special actions you can ' +
                'take while in a downed state").',
        );
    }
    if (input.ap < apCost) {
        return reject(`${canon.name} costs ${apCost} AP; the actor has ${input.ap} AP.`);
    }
    if (
        input.action === 'throw_rock' &&
        input.targetDistanceFt !== undefined &&
        input.targetDistanceFt > THROW_ROCK_RANGE_FT
    ) {
        return reject(
            `Throw Rock reaches targets up to ${THROW_ROCK_RANGE_FT}ft; the ` +
                `target is ${input.targetDistanceFt}ft away.`,
        );
    }

    const effects: DownedActionEffects = {};
    breakdown.push(`${input.action} resolves (${apCost} AP spent).`);

    if (input.action === 'crawl') {
        effects.moveFt = CRAWL_MOVE_FT;
        effects.remainsProne = true;
        breakdown.push(
            `Crawl: move up to ${CRAWL_MOVE_FT}ft while Prone (remains Prone).`,
        );
    } else if (input.action === 'grit') {
        effects.healAmount = GRIT_HEAL;
        if (input.hp !== undefined) {
            const cap = input.maxHp ?? Number.POSITIVE_INFINITY;
            effects.hpAfter = Math.min(input.hp + GRIT_HEAL, cap);
            breakdown.push(
                `Grit: heal ${GRIT_HEAL} HP${
                    input.hp + GRIT_HEAL > cap ? ` (capped at maxHp ${cap})` : ''
                } — HP ${input.hp} -> ${effects.hpAfter}.`,
            );
        } else {
            breakdown.push(`Grit: heal ${GRIT_HEAL} HP.`);
        }
    } else if (input.action === 'play_dead') {
        effects.playingDead = true;
        effects.gmCheck = 'The GM may ask for a Deception or Cunning check.';
        breakdown.push(
            'Play Dead: feign death (GM may ask a Deception or Cunning check); ' +
                'the state ends when the character takes any action other than ' +
                'Play Dead.',
        );
    } else {
        // throw_rock
        effects.damage = THROW_ROCK_DAMAGE;
        effects.rangeFt = THROW_ROCK_RANGE_FT;
        effects.sureHit = true;
        effects.fullPierce = true;
        breakdown.push(
            `Throw Rock: ${THROW_ROCK_DAMAGE} damage at a target up to ` +
                `${THROW_ROCK_RANGE_FT}ft — Sure Hit / Full Pierce.`,
        );
    }

    return { action: input.action, resolved: true, apCost, effects, breakdown };
}

// ---------------------------------------------------------------------------
// 3. rollLyrianInjury — 1d10 Injury Table (rulebook L940-941)
// ---------------------------------------------------------------------------

export interface LyrianInjuryTableEntry {
    /** 1d10 face (1-10). */
    roll: number;
    type: LyrianInjuryType;
    /** Canonical display name ("Main Hand Injury"). */
    name: string;
    /** Verbatim mechanical effect (rulebook L941). */
    effect: string;
}

/**
 * Canonical name + verbatim effect per injury, in LYRIAN_INJURY_TYPES roll
 * order. The rulebook export uses non-breaking spaces (\xa0) inside these
 * paragraphs; they are normalized here while the author's wording (including
 * "Everytime") is preserved exactly.
 */
const INJURY_TEXT: readonly { name: string; effect: string }[] = [
    {
        name: 'Main Hand Injury',
        effect:
            'Your main hand becomes broken. You immediately drop whatever you ' +
            'are holding in your main hand after taking an action with the ' +
            'object you are wielding.',
    },
    { name: 'Muscle Injury', effect: 'You have 2 less RP.' },
    {
        name: 'Spirit Circuit Injury',
        effect: 'You do not regenerate mana from food.',
    },
    {
        name: 'Off Hand Injury',
        effect:
            'Your off hand becomes broken. You immediately drop whatever you ' +
            'are holding in your off hand after taking an action with the ' +
            'object you are wielding.',
    },
    { name: 'Leg Injury', effect: 'Your movement speed is reduced by 10.' },
    { name: 'Head Injury', effect: 'You receive 1 less AP on your turn.' },
    {
        name: 'Wound Injury',
        effect:
            'Everytime you take damage, you take an additional 1 damage and ' +
            'your Evasion rating is reduced by 2.',
    },
    {
        name: 'Eye Injury',
        effect:
            'Reduces any sight-related checks by 10 and reduces your hit rate ' +
            'by 3.',
    },
    {
        name: 'Laceration Injury',
        effect:
            'If you use all of your available AP in a turn you immediately ' +
            'receive 1d6 true damage.',
    },
    { name: 'Foot Injury', effect: 'Your movement speed is reduced by 5.' },
];

if (INJURY_TEXT.length !== LYRIAN_INJURY_TYPES.length) {
    throw new Error(
        `Injury table drift: ${LYRIAN_INJURY_TYPES.length} injury types in the ` +
            `schema vs ${INJURY_TEXT.length} canonical rulebook texts.`,
    );
}

/**
 * The 10 canonical injuries in 1d10 roll order. The `type` is taken from
 * `LYRIAN_INJURY_TYPES` (src/schema/character.ts) so the schema and the
 * engine can never drift out of order.
 */
export const LYRIAN_INJURY_TABLE: readonly LyrianInjuryTableEntry[] =
    LYRIAN_INJURY_TYPES.map((type, index) => ({
        roll: index + 1,
        type,
        name: INJURY_TEXT[index].name,
        effect: INJURY_TEXT[index].effect,
    }));

/**
 * "Roll a 1d10 to determine which injury is received" (L940). Maps a rolled
 * 1d10 face (1-10) to its canonical injury.
 */
export function rollLyrianInjury(roll1to10: number): LyrianInjuryTableEntry {
    if (!Number.isInteger(roll1to10) || roll1to10 < 1 || roll1to10 > 10) {
        throw new Error(
            `Injury roll must be an integer 1-10 (got ${roll1to10}).`,
        );
    }
    return LYRIAN_INJURY_TABLE[roll1to10 - 1];
}

// ---------------------------------------------------------------------------
// 4. resolveEncounterConclusion — 5-step Encounter Conclusion Phase
// ---------------------------------------------------------------------------

export type LyrianConclusionAction =
    | 'draw_mana'
    | 'gather_parts'
    | 'scavenge'
    | 'second_wind'
    | 'treat_conditions';

/** Canon Encounter Conclusion actions (rulebook L886-898 / L912-924). */
export const LYRIAN_CONCLUSION_ACTIONS = {
    draw_mana: {
        name: 'Draw Mana',
        canonText: 'Draw Mana: You regain 1 mana.',
    },
    gather_parts: {
        name: 'Gather Parts',
        canonText:
            'Gather Parts: You skin or remove parts from a slain monster. ' +
            'Each monster can only be gathered from once, unless stated ' +
            'otherwise. Make a survival check (Average DC is 15 for grunts, ' +
            '20 for heroics and 25 for bosses). On success, you obtain the ' +
            'gatherable materials. On failure, you receive a % based of how ' +
            'close your roll was to the DC.',
        /** "Average DC is 15 for grunts, 20 for heroics and 25 for bosses". */
        dcByTargetTier: { grunt: 15, heroic: 20, boss: 25 } as const,
    },
    scavenge: {
        name: 'Scavenge',
        canonText:
            'Scavenge: You carefully search the corpses, automatically finding ' +
            'any hidden loot they might have carried without having to roll.',
    },
    second_wind: {
        name: 'Second Wind',
        canonText: 'Second Wind: You Heal yourself for 4d4.',
        dice: { count: 4, sides: 4 } as const,
    },
    treat_conditions: {
        name: 'Treat Conditions',
        canonText:
            'Treat Conditions: You may use a Medical Kit or Surgery Kit to ' +
            'remove a single harmful effect such as common Poisons or Diseases ' +
            'that were applied during the battle from yourself or allies.',
        kits: ['medical_kit', 'surgery_kit'] as const,
    },
} as const;

export interface ConclusionActionInput {
    action: LyrianConclusionAction;
    /** Gather Parts: tier of the slain monster being gathered (DC 15/20/25). */
    gatherTargetTier?: 'grunt' | 'heroic' | 'boss';
    /** Gather Parts: the survival check roll total (1d20 + Survival). */
    gatherRollTotal?: number;
    /** Treat Conditions: the kit used. */
    treatKit?: 'medical_kit' | 'surgery_kit';
    /** Treat Conditions: the harmful effect removed. */
    treatEffectRemoved?: string;
}

export interface ConclusionActionResolution {
    action: LyrianConclusionAction;
    /** "Players may use one Encounter Conclusion action each" — PCs only. */
    eligible: boolean;
    resolved: boolean;
    reason?: string;
    effects: {
        manaRegained?: number;
        manaAfter?: number;
        gatherDc?: number;
        gatherSuccess?: boolean;
        gatherYieldPercent?: number;
        hiddenLootFound?: boolean;
        secondWindDice?: number[];
        secondWindHeal?: number;
        hpAfter?: number;
        treatKit?: string;
        treatEffectRemoved?: string;
    };
    breakdown: string[];
}

export interface DeathResolution {
    /** Mortally Wounded characters "immediately die" during this phase. */
    died: boolean;
    /** Already dead entering the phase (e.g. a grunt reduced to 0 in combat). */
    alreadyDead: boolean;
    /** Downed without a Mortal Wound: "healed up to 1 HP and the downed state
     *  is removed from them". */
    stabilized: boolean;
    hpAfter: number;
    downedRemoved: boolean;
    reason: string;
    breakdown: string[];
}

export interface ResolvedInjury {
    type: LyrianInjuryType;
    name: string;
    effect: string;
    /** 'downed' = the 1d10 table roll; 'effect' = inflicted by an ability. */
    source: 'downed' | 'effect';
    /** Downed-sourced only: "an injury of varying levels" — the number of
     *  downing episodes. */
    severity?: number;
    /** Downed-sourced only: the 1d10 face rolled. */
    roll?: number;
}

export interface InjuryResolution {
    /** "downed at least once during combat or received an injury effect". */
    eligible: boolean;
    rolled: boolean;
    roll: number | null;
    injuries: ResolvedInjury[];
    breakdown: string[];
}

export interface EncounterConclusionParticipantInput {
    id: string;
    name?: string;
    unitTier: LyrianUnitTier;
    /** HP entering the phase (AFTER any step-1 healing, which the engine
     *  applies itself for Second Wind). */
    hp: number;
    maxHp: number;
    mana?: number;
    maxMana?: number;
    /** Downing episodes recorded during the combat (caller-tracked). */
    downedCountThisCombat?: number;
    /** Injuries explicitly inflicted by injury-causing effects (abilities). */
    effectInjuries?: readonly LyrianInjuryType[];
    /** The single Encounter Conclusion action this PC takes (step 1). */
    conclusionAction?: ConclusionActionInput;
    /** RB L576: "After escaping a battle, you cannot take encounter
     *  conclusion actions." (AUDIT-FIX-2 lore audit #10) */
    hasEscapedMap?: boolean;
    /** GM-decided loot share (step 4). */
    lootShare?: { clim?: number; items?: readonly string[] };
    /** GM-decided EXP share (step 5). */
    expShare?: number;
    /** Informational: whether the character is downed entering the phase.
     *  The engine re-derives the state from HP. */
    downed?: boolean;
}

export interface EncounterConclusionParticipantResult {
    id: string;
    name?: string;
    unitTier: LyrianUnitTier;
    /** Null when the participant took no Encounter Conclusion action. */
    conclusionAction: ConclusionActionResolution | null;
    death: DeathResolution;
    injuries: InjuryResolution;
    loot: { clim: number; items: string[] };
    exp: number;
}

export interface EncounterConclusionInput {
    participants: readonly EncounterConclusionParticipantInput[];
    /** Injectable single-die roller (Second Wind 4d4 + injury 1d10). */
    rollDie?: (sides: number) => number;
    /** Deterministic seed (seedrandom) when the roller is not injected. */
    seed?: string;
    /** Injectable raw [0,1) roller (CombatRNG shape); beats seed so the
     *  conclusion dice ride the encounter stream. */
    random?: () => number;
}

export interface EncounterConclusionResult {
    participants: EncounterConclusionParticipantResult[];
    /** The five steps in canon order. */
    breakdown: string[];
}

function createRollDie(input: {
    rollDie?: (sides: number) => number;
    random?: () => number;
    seed?: string;
}): (sides: number) => number {
    const random = input.random;
    const seeded = input.seed ? seedrandom(input.seed) : null;
    return (
        input.rollDie ??
        (random
            ? (sides: number) => Math.floor(random() * sides) + 1
            : seeded
              ? (sides: number) => Math.floor(seeded() * sides) + 1
              : (sides: number) => Math.floor(Math.random() * sides) + 1)
    );
}

function resolveConclusionAction(
    participant: EncounterConclusionParticipantInput,
    rollDie: (sides: number) => number,
): ConclusionActionResolution {
    const declared = participant.conclusionAction;
    if (!declared) {
        // Represented as null on the participant result; this overload is only
        // called when an action was declared.
        return {
            action: 'scavenge',
            eligible: participant.unitTier === 'pc',
            resolved: false,
            reason: 'No Encounter Conclusion action declared.',
            effects: {},
            breakdown: [],
        };
    }

    const canon = LYRIAN_CONCLUSION_ACTIONS[declared.action];
    const eligible = participant.unitTier === 'pc';
    const breakdown: string[] = [
        `${canon.name}: ${canon.canonText}`,
    ];
    const effects: ConclusionActionResolution['effects'] = {};

    const reject = (reason: string): ConclusionActionResolution => {
        breakdown.push(`REJECTED — ${reason}`);
        return {
            action: declared.action,
            eligible,
            resolved: false,
            reason,
            effects,
            breakdown,
        };
    };

    if (!eligible) {
        return reject(
            'Encounter Conclusion actions are player actions ("Players may use ' +
                `one Encounter Conclusion action each") — '${participant.unitTier}' ` +
                'does not qualify.',
        );
    }

    // AUDIT-FIX-2 lore audit #10 (RB L576): "After escaping a battle, you
    // cannot take encounter conclusion actions."
    if (participant.hasEscapedMap === true) {
        return reject(
            'After escaping a battle, you cannot take encounter conclusion ' +
            'actions (RB L576).'
        );
    }

    if (declared.action === 'draw_mana') {
        const mana = participant.mana ?? 0;
        const maxMana = participant.maxMana;
        const regained =
            maxMana === undefined ? 1 : Math.max(0, Math.min(1, maxMana - mana));
        effects.manaRegained = regained;
        effects.manaAfter = mana + regained;
        breakdown.push(
            `Draw Mana: regain ${regained} mana (${mana} -> ${effects.manaAfter}).`,
        );
        return { action: 'draw_mana', eligible, resolved: true, effects, breakdown };
    }

    if (declared.action === 'gather_parts') {
        if (!declared.gatherTargetTier) {
            return reject(
                'Gather Parts requires the slain monster\'s tier (grunt/heroic/boss) ' +
                    'to set the survival DC.',
            );
        }
        if (declared.gatherRollTotal === undefined) {
            return reject('Gather Parts requires the survival check roll total.');
        }
        const dc = LYRIAN_CONCLUSION_ACTIONS.gather_parts.dcByTargetTier[
            declared.gatherTargetTier
        ];
        const success = declared.gatherRollTotal >= dc;
        const yieldPercent = success
            ? 100
            : Math.max(0, Math.floor((100 * declared.gatherRollTotal) / dc));
        effects.gatherDc = dc;
        effects.gatherSuccess = success;
        effects.gatherYieldPercent = yieldPercent;
        breakdown.push(
            `Gather Parts: survival ${declared.gatherRollTotal} vs DC ${dc} (${declared.gatherTargetTier}) — ` +
                (success
                    ? 'success, full materials.'
                    : `failure, ${yieldPercent}% yield ("a % based of how close your roll was to the DC").`),
        );
        return {
            action: 'gather_parts',
            eligible,
            resolved: true,
            effects,
            breakdown,
        };
    }

    if (declared.action === 'scavenge') {
        effects.hiddenLootFound = true;
        breakdown.push(
            'Scavenge: hidden loot found automatically ("without having to roll").',
        );
        return { action: 'scavenge', eligible, resolved: true, effects, breakdown };
    }

    if (declared.action === 'second_wind') {
        const { count, sides } = LYRIAN_CONCLUSION_ACTIONS.second_wind.dice;
        const dice: number[] = [];
        let heal = 0;
        for (let i = 0; i < count; i += 1) {
            const face = rollDie(sides);
            dice.push(face);
            heal += face;
        }
        effects.secondWindDice = dice;
        effects.secondWindHeal = heal;
        const cap = participant.maxHp;
        const healedHp =
            cap === undefined ? participant.hp + heal : Math.min(participant.hp + heal, cap);
        effects.hpAfter = healedHp;
        breakdown.push(
            `Second Wind: heal ${heal} (4d4 = [${dice.join(', ')}]) — HP ` +
                `${participant.hp} -> ${healedHp}${
                    cap !== undefined && participant.hp + heal > cap
                        ? ` (capped at maxHp ${cap})`
                        : ''
                }.`,
        );
        return {
            action: 'second_wind',
            eligible,
            resolved: true,
            effects,
            breakdown,
        };
    }

    // treat_conditions
    if (!declared.treatKit) {
        return reject(
            'Treat Conditions requires a Medical Kit or Surgery Kit ("You may ' +
                'use a Medical Kit or Surgery Kit...").',
        );
    }
    effects.treatKit = declared.treatKit;
    effects.treatEffectRemoved = declared.treatEffectRemoved;
    breakdown.push(
        `Treat Conditions: ${declared.treatKit.replace('_', ' ')} removes a single ` +
            `harmful effect${
                declared.treatEffectRemoved
                    ? ` (${declared.treatEffectRemoved})`
                    : ''
            }.`,
    );
    return {
        action: 'treat_conditions',
        eligible,
        resolved: true,
        effects,
        breakdown,
    };
}

function resolveDeath(
    participant: EncounterConclusionParticipantInput,
    hpAfterActions: number,
): DeathResolution {
    const breakdown: string[] = [];
    const state = evaluateDownedState({
        unitTier: participant.unitTier,
        hp: hpAfterActions,
        maxHp: participant.maxHp,
        downedCountThisCombat: participant.downedCountThisCombat ?? 0,
    });

    if (state.dead) {
        breakdown.push(
            `${participant.id} is already dead entering the Encounter Conclusion ` +
                `phase (grunt reduced to 0 HP in combat).`,
        );
        return {
            died: false,
            alreadyDead: true,
            stabilized: false,
            hpAfter: hpAfterActions,
            downedRemoved: false,
            reason: 'Already dead entering the phase.',
            breakdown,
        };
    }
    if (state.mortallyWounded) {
        breakdown.push(
            `${participant.id} carries a Mortal Wound — "any characters with ` +
                `Mortal Wound immediately die" during this phase.`,
        );
        return {
            died: true,
            alreadyDead: false,
            stabilized: false,
            hpAfter: hpAfterActions,
            downedRemoved: false,
            reason: 'Mortal Wound — dies during the Encounter Conclusion phase.',
            breakdown,
        };
    }
    if (state.downed) {
        breakdown.push(
            `${participant.id} is downed without a Mortal Wound — "gets healed ` +
                `up to 1 HP and the downed state is removed from them".`,
        );
        return {
            died: false,
            alreadyDead: false,
            stabilized: true,
            hpAfter: 1,
            downedRemoved: true,
            reason: 'Downed without a Mortal Wound — stabilized at 1 HP.',
            breakdown,
        };
    }
    breakdown.push(`${participant.id} is not downed — no death resolution needed.`);
    return {
        died: false,
        alreadyDead: false,
        stabilized: false,
        hpAfter: hpAfterActions,
        downedRemoved: false,
        reason: 'Not downed entering the resolution.',
        breakdown,
    };
}

function resolveInjuries(
    participant: EncounterConclusionParticipantInput,
    rollDie: (sides: number) => number,
): InjuryResolution {
    const breakdown: string[] = [];
    const downedCount = participant.downedCountThisCombat ?? 0;
    const effectInjuries = participant.effectInjuries ?? [];
    const eligible = downedCount >= 1 || effectInjuries.length > 0;

    if (!eligible) {
        breakdown.push(
            `${participant.id}: not downed this combat and no injury-causing ` +
                `effects — receives no injuries.`,
        );
        return { eligible: false, rolled: false, roll: null, injuries: [], breakdown };
    }

    const injuries: ResolvedInjury[] = [];
    let roll: number | null = null;

    if (downedCount >= 1) {
        roll = rollDie(10);
        const entry = rollLyrianInjury(roll);
        injuries.push({
            type: entry.type,
            name: entry.name,
            effect: entry.effect,
            source: 'downed',
            // "an injury of varying levels": the level IS the downed count;
            // "they can only suffer the effects of one injury from being
            // downed" => ONE roll regardless of episode count.
            severity: downedCount,
            roll,
        });
        breakdown.push(
            `${participant.id}: downed ${downedCount}x — rolled ${roll} on the ` +
                `1d10 injury table => ${entry.name} (severity ${downedCount}).`,
        );
    }

    for (const type of effectInjuries) {
        const entry = LYRIAN_INJURY_TABLE.find((e) => e.type === type);
        if (!entry) {
            breakdown.push(`${participant.id}: unknown effect injury '${type}'.`);
            continue;
        }
        injuries.push({
            type: entry.type,
            name: entry.name,
            effect: entry.effect,
            source: 'effect',
        });
        breakdown.push(
            `${participant.id}: effect-inflicted ${entry.name} stacks with the ` +
                `downed injury.`,
        );
    }

    return { eligible: true, rolled: roll !== null, roll, injuries, breakdown };
}

/**
 * Run the five-step Encounter Conclusion Phase (rulebook L906-942), in canon
 * order:
 *
 *   1. Players may use one Encounter Conclusion action each.
 *   2. Resolve character deaths and recover from downed.
 *   3. Resolve character injuries (1d10 table; max 1 from downing, effect
 *      injuries stack).
 *   4. Distribute loot (Clim + items).
 *   5. Distribute EXP.
 *
 * Second Wind healing (step 1) is applied before the death resolution (step
 * 2) reads HP, so a downed PC healed above 0 HP is NOT stabilized again.
 */
export function resolveEncounterConclusion(
    input: EncounterConclusionInput,
): EncounterConclusionResult {
    const rollDie = createRollDie(input);
    const participants: EncounterConclusionParticipantResult[] = [];
    const stepLines: string[][] = [[], [], [], [], []];

    // Step 1 — Encounter Conclusion actions (PCs, one each).
    const hpAfterActions = new Map<string, number>();
    for (const participant of input.participants) {
        let hp = participant.hp;
        if (participant.conclusionAction) {
            const resolution = resolveConclusionAction(participant, rollDie);
            if (
                participant.conclusionAction.action === 'second_wind' &&
                resolution.resolved &&
                resolution.effects.hpAfter !== undefined
            ) {
                hp = resolution.effects.hpAfter;
            }
            stepLines[0].push(
                `${participant.id}: ${resolution.resolved ? 'resolved' : 'NOT resolved'} ` +
                    `(${participant.conclusionAction.action})`,
            );
            participants.push({
                id: participant.id,
                name: participant.name,
                unitTier: participant.unitTier,
                conclusionAction: resolution,
                // Filled in below; placeholder to preserve participant order.
                death: {
                    died: false,
                    alreadyDead: false,
                    stabilized: false,
                    hpAfter: hp,
                    downedRemoved: false,
                    reason: '',
                    breakdown: [],
                },
                injuries: { eligible: false, rolled: false, roll: null, injuries: [], breakdown: [] },
                loot: { clim: 0, items: [] },
                exp: 0,
            });
        } else {
            participants.push({
                id: participant.id,
                name: participant.name,
                unitTier: participant.unitTier,
                conclusionAction: null,
                death: {
                    died: false,
                    alreadyDead: false,
                    stabilized: false,
                    hpAfter: hp,
                    downedRemoved: false,
                    reason: '',
                    breakdown: [],
                },
                injuries: { eligible: false, rolled: false, roll: null, injuries: [], breakdown: [] },
                loot: { clim: 0, items: [] },
                exp: 0,
            });
        }
        hpAfterActions.set(participant.id, hp);
    }

    // Steps 2-3 — death resolution, then injuries (per participant).
    for (let i = 0; i < input.participants.length; i += 1) {
        const participant = input.participants[i];
        const result = participants[i];
        const hp = hpAfterActions.get(participant.id) ?? participant.hp;
        result.death = resolveDeath(participant, hp);
        stepLines[1].push(
            `${participant.id}: ${result.death.reason}`,
        );
        result.injuries = resolveInjuries(participant, rollDie);
        stepLines[2].push(...result.injuries.breakdown);
    }

    // Steps 4-5 — distribute loot (Clim + items) and EXP.
    for (let i = 0; i < input.participants.length; i += 1) {
        const participant = input.participants[i];
        const result = participants[i];
        const clim = participant.lootShare?.clim ?? 0;
        const items = [...(participant.lootShare?.items ?? [])];
        const exp = participant.expShare ?? 0;
        result.loot = { clim, items };
        result.exp = exp;
        if (clim > 0 || items.length > 0) {
            stepLines[3].push(
                `${participant.id}: ${clim} Clim${
                    items.length > 0 ? ` + ${items.length} item(s) [${items.join(', ')}]` : ''
                }`,
            );
        }
        if (exp > 0) {
            stepLines[4].push(`${participant.id}: +${exp} EXP`);
        }
    }

    // Phase-level breakdown, five steps in canon order.
    const phaseBreakdown: string[] = [
        'Step 1 — Encounter Conclusion actions ("Players may use one Encounter ' +
            `Conclusion action each"): ${stepLines[0].length > 0 ? stepLines[0].join('; ') : 'none declared'}.`,
        `Step 2 — Resolve character deaths and recover from downed: ${stepLines[1].join('; ') || 'none'}.`,
        `Step 3 — Resolve character injuries ("Roll a 1d10"): ${stepLines[2].join('; ') || 'none'}.`,
        `Step 4 — Distribute loot (Clim + items): ${stepLines[3].join('; ') || 'none'}.`,
        `Step 5 — Distribute EXP: ${stepLines[4].join('; ') || 'none'}.`,
    ];

    return { participants, breakdown: phaseBreakdown };
}