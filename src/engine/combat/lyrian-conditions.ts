/**
 * LYRIAN CHRONICLES v0.13.3 — CONDITIONS & STATUS KEYWORDS (P6.9)
 *
 * Pure rules encoding for the Lyrian status conditions: the 31-condition
 * catalog (verbatim canon descriptions from keywords.json v0.13.3), apply /
 * remove under the general non-stacking rule, the 1-AP Burning clear, the
 * start/end-of-turn ticks (damage, healing, AP/RP modifiers, durations,
 * saves) and the net-modifier aggregate consumed by derived-stats and the
 * attack resolver. "LLM describes, engine validates" — nothing here touches
 * the database or engine state. The legacy 5e src/engine/combat/conditions.ts
 * stays untouched until the Phase 6.1-6.7 combat cutover.
 *
 * Canon (rulebook-0.13.3.md):
 * - § "Buffs, Debuffs and Conditions" (L174-178): "Buffs, Debuff and
 *   Conditions are lasting effects applied by abilities, items, traps etc.
 *   Any effects with the same name do not stack, only apply the highest
 *   value. Effects with a different number are still considered the same
 *   effect. For example, a +2 Power increase is considered the same effect
 *   as +1 Power increase and only the +2 would take effect."
 * - § "General Rules" (L23): "Unless stated otherwise, always round down.
 *   Unless stated otherwise, apply flat effects before doubling or halving.
 *   Unless stated otherwise, effects from the same source or with the same
 *   name do not stack."
 * - § "AP and RP" (L506-516): "At the start of combat and at the beginning
 *   of each Heroic character's turn, they regain AP up to their max,
 *   normally 4 AP." / "RP is only gained at the start of combat. Players and
 *   most Heroic enemies have a max RP equal to 2 + Agility."
 * - § "Potency": "The potency of an ability reflects how hard it is to avoid
 *   its effect. It's equal to 11+The caster's Focus. When resisting an
 *   effect, the target rolls a save. A save is 2d10+Toughness."
 * - Per-condition mechanics: the keywords.json v0.13.3 descriptions, pinned
 *   verbatim in LYRIAN_CONDITION_CATALOG and re-asserted against the
 *   committed runtime catalog by the test suite.
 *
 * Design notes:
 * - The 31-condition set: the catalog's 25 `condition`-category keywords
 *   minus `broken` (equipment-only) and `isolated` (positioning state), plus
 *   the 8 status keywords that live in other categories (expose, hiding,
 *   illumination, mandate, offstep, regrowth, sanctify, unbalanced).
 * - Non-stacking (applyLyrianCondition): same name keeps only the highest
 *   value, ties keep the first-applied (rules-math resolveActiveModifiers
 *   semantics). Sanctify is the canon exception — "the stacks of this debuff
 *   are reduced by 1" — so applications add a stack instead.
 * - Durations are caller-set: the keyword texts define the mechanics, not
 *   the duration. roundsRemaining + expiresAt phase ('start' expires on the
 *   start-of-turn tick, 'end' (default) on the end-of-turn tick).
 * - Hellfire grace: "can no longer be removed the normal way if not removed
 *   before the end of the target's next turn" — apRemovalRoundsRemaining
 *   (default 1) decrements on each end-of-turn tick; at 0 the 1-AP clear
 *   fails unless the actor is Burning-immune ("Hellfire can be applied to
 *   enemies immune to Burning, but it can still be removed like normal even
 *   after a turn has passed"). Encounter-end auto-removal is caller-side.
 * - Static discharge: "At the end of your next turn, you deal X lightning
 *   damage to all allies within 5ft of you" — fires when the duration
 *   expires; with no caller-set duration the default is the first
 *   end-of-turn tick after application (applied during another character's
 *   turn). Applied on the static target's own turn → caller sets
 *   roundsRemaining 2.
 * - Daze: "You immediately lose 1 AP. If you do not have any AP, you instead
 *   regen 1 less AP at the start of your next turn. A dazed target becomes
 *   immune to Daze until the end of their next turn." — the immediate loss
 *   is reported as apDelta; the no-AP case arms dazeRegenPenalty (fires on
 *   the next start-of-turn tick, one-shot); the immunity window is
 *   dazeImmuneRounds (default 1 = the common applied-during-another-turn
 *   case; own-turn application → caller sets 2) and the instance expires
 *   when the window closes.
 * - Stun/Weakened RP refund: "you regain any unused RP lost from this
 *   effect" — the RP lost is snapshotted at application (currentRp) and
 *   refunded when the condition ends (removeLyrianCondition / tick expiry).
 * - Burning/Hellfire damage type: the keyword texts state "X damage" with no
 *   type; the engine reports 'fire' — the inflicting abilities are fire
 *   effects (Elemental Bolt/Strike: "Fire: The target becomes Burning X").
 * - Saves route through P7.3 resolveLyrianSave: potency 11 + the applier's
 *   Focus (snapshotted applierFocus), 2d10 + Toughness, meets-or-beats.
 * - Laceration Injury tick (P1-5): "If you use all of your available AP in
 *   a turn you immediately receive 1d6 true damage." An injury, not one of
 *   the 31 conditions — the caller owns the AP ledger and flags the injury
 *   on the tick actor (hasLacerationInjury); the start-of-turn tick reports
 *   the 1d6 true damage alongside Bleeding/Toxic (after the catalog-ordered
 *   condition ticks, before the start-of-turn heals).
 */

import {
    resolveLyrianSave,
    type LyrianSaveResult,
} from '../magic/ability-resolver.js';
import type { LyrianModifier } from '../lyrian/rules-math.js';
import type { LyrianStatName } from '../lyrian/derived-stats.js';

// ---------------------------------------------------------------------------
// Condition ids & canon constants
// ---------------------------------------------------------------------------

/**
 * The 31 Lyrian status conditions (P6.9). Source: keywords.json v0.13.3 —
 * the 25 `condition`-category keywords minus broken/isolated, plus the 8
 * status keywords from the meta/resource/attack_modifier/action_timing/
 * defense_bypass categories.
 */
export type LyrianConditionId =
    | 'bleeding'
    | 'blinded'
    | 'burning'
    | 'calcification'
    | 'challenge'
    | 'charm'
    | 'daze'
    | 'disarm'
    | 'expose'
    | 'hellfire'
    | 'hiding'
    | 'illumination'
    | 'immovable'
    | 'mandate'
    | 'offstep'
    | 'petrify'
    | 'prone'
    | 'regrowth'
    | 'root'
    | 'sanctify'
    | 'shaken'
    | 'sickened'
    | 'slow'
    | 'soaked'
    | 'stagger'
    | 'static'
    | 'stun'
    | 'sunder'
    | 'toxic'
    | 'unbalanced'
    | 'weakened';

/** Canonical order (alphabetical) — the engine's deterministic event order. */
export const LYRIAN_CONDITION_IDS: readonly LyrianConditionId[] = [
    'bleeding',
    'blinded',
    'burning',
    'calcification',
    'challenge',
    'charm',
    'daze',
    'disarm',
    'expose',
    'hellfire',
    'hiding',
    'illumination',
    'immovable',
    'mandate',
    'offstep',
    'petrify',
    'prone',
    'regrowth',
    'root',
    'sanctify',
    'shaken',
    'sickened',
    'slow',
    'soaked',
    'stagger',
    'static',
    'stun',
    'sunder',
    'toxic',
    'unbalanced',
    'weakened',
];

/** "You take 1d6 true damage at the start of your turn." (Bleeding) */
export const LYRIAN_BLEEDING_DIE_SIDES = 6;
/** "1d6 Full Pierce Poison damage at the start of their turn." (Toxic) */
export const LYRIAN_TOXIC_DIE_SIDES = 6;
/** "If you use all of your available AP in a turn you immediately receive 1d6 true damage." (Laceration Injury, RB L941) */
export const LYRIAN_LACERATION_DIE_SIDES = 6;
/** "You heal for 3+Focus (of the one who applied it) at the start of your turn." (Regrowth) */
export const LYRIAN_REGROWTH_HEAL_BASE = 3;
/** "heal an enemy attacker by 3+the applier's focus" (Sanctify, per trigger) */
export const LYRIAN_SANCTIFY_HEAL_BASE = 3;
/** "You gain +10 guard" (Petrify) */
export const LYRIAN_PETRIFY_GUARD_BONUS = 10;
/** "Your maximum AP goes down to 2 and maximum RP goes down to 1." (Weakened) */
export const LYRIAN_WEAKENED_MAX_AP = 2;
export const LYRIAN_WEAKENED_MAX_RP = 1;
/** "The target's maximum AP is reduced by 1." (Shaken) */
export const LYRIAN_SHAKEN_MAX_AP_PENALTY = 1;
/** "evasion when taking the Dodge reaction is changed to 13 + Agility" (Root) */
export const LYRIAN_ROOTED_DODGE_EVASION_BASE = 13;
/** Static discharges "to all allies within 5ft of you". */
export const LYRIAN_STATIC_DISCHARGE_RANGE_FT = 5;
/** Static with no caller-set duration discharges on the first end-of-turn tick. */
export const LYRIAN_STATIC_DEFAULT_DISCHARGE_ROUNDS = 1;
/** Daze immunity "until the end of their next turn" (applied-during-another-turn case). */
export const LYRIAN_DAZE_IMMUNE_ROUNDS = 1;
/** Hellfire 1-AP removal grace: "before the end of the target's next turn". */
export const LYRIAN_HELLFIRE_AP_REMOVAL_GRACE_ROUNDS = 1;
/** "regain AP up to their max, normally 4 AP" — the Shaken clip baseline. */
export const LYRIAN_NORMAL_MAX_AP = 4;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** When a duration expires: on the start-of-turn or the end-of-turn tick. */
export type LyrianConditionExpiryPhase = 'start' | 'end';

/**
 * An applied condition instance. The caller owns persistence (encounter
 * state); the engine owns the transitions. `value` is the X of parameterized
 * conditions (Blinded(2), Burning(3), ...) and the stack count of Sanctify.
 */
export interface ActiveLyrianCondition {
    id: LyrianConditionId;
    /** X for parameterized conditions; 0 otherwise. Sanctify: stack count. */
    value: number;
    /**
     * Rounds until expiry; undefined = until removed/dispelled/saved. The
     * keyword texts define the mechanics, not the duration — the caller sets
     * it from the applying ability.
     */
    roundsRemaining?: number;
    /** Which turn phase expires the duration. Default 'end'. */
    expiresAt?: LyrianConditionExpiryPhase;
    /**
     * The applier — Mandate/Challenge/Charm reference them; Regrowth/Sanctify
     * heal 3 + their Focus.
     */
    sourceId?: string;
    /** The applier's Focus snapshotted at application (healing + save potency). */
    applierFocus?: number;
    /** "Save ends": 2d10+Toughness vs 11+applierFocus on each end of turn. */
    saveEnds?: boolean;
    /**
     * Daze: the next start of turn regens 1 less AP (the no-AP case).
     * One-shot — cleared by the tick that fires it.
     */
    dazeRegenPenalty?: boolean;
    /**
     * Daze immunity window ("immune to Daze until the end of their next
     * turn"); decremented on end-of-turn ticks; the instance expires at 0.
     */
    dazeImmuneRounds?: number;
    /**
     * Hellfire: 1-AP removal grace rounds left ("before the end of the
     * target's next turn"); 0 = locked (dispel-only).
     */
    apRemovalRoundsRemaining?: number;
    /** RP lost to Stun/Weakened — refunded when the condition ends. */
    rpLost?: number;
    /** Disarm: the weapon unusable until redrawn. */
    weaponId?: string;
}

/** Input for {@link applyLyrianCondition}. */
export interface LyrianConditionApplyInput {
    id: LyrianConditionId;
    /** X for parameterized conditions (Expose defaults to its canon base 1). */
    value?: number;
    sourceId?: string;
    /** The applier's Focus — snapshotted onto the instance (healing/saves). */
    applierFocus?: number;
    roundsRemaining?: number;
    expiresAt?: LyrianConditionExpiryPhase;
    saveEnds?: boolean;
    /** Disarm: the weapon the disarmed creature was wielding. */
    weaponId?: string;
    /** Current AP at application — immediate losses (Daze -1, Stun/Weakened clips). */
    currentAp?: number;
    /** Current RP at application — the RP-loss ledger (Stun/Weakened refund). */
    currentRp?: number;
    /** Shaken: the character's current max AP (clip baseline). Default 4. */
    maxAp?: number;
    /** Daze immunity window override (default 1; own-turn application → 2). */
    dazeImmuneRounds?: number;
    /** Hellfire 1-AP removal grace override (default 1). */
    apRemovalRoundsRemaining?: number;
}

export type LyrianConditionApplyRejection = 'suppressed-same-name' | 'daze-immune';

export interface LyrianConditionApplyResult {
    /** New state (the input array is never mutated). */
    conditions: ActiveLyrianCondition[];
    applied: boolean;
    reason?: LyrianConditionApplyRejection;
    /** The value kept when a same-name application was suppressed. */
    keptValue?: number;
    /** Immediate AP delta to apply (negative = loss; Daze -1, Stun/Weakened clips). */
    apDelta?: number;
    /** Immediate RP delta to apply (Stun/Weakened RP loss). */
    rpDelta?: number;
}

export interface LyrianConditionRemoveOptions {
    /** "Petrify ... only by things that explicitly state it removes Petrify." */
    explicitPetrifyRemoval?: boolean;
}

export interface LyrianConditionRemoveResult {
    conditions: ActiveLyrianCondition[];
    removed: boolean;
    reason?: 'not-found' | 'petrify-explicit-only';
    condition?: ActiveLyrianCondition;
    /** "you regain any unused RP lost from this effect" (Stun/Weakened). */
    rpRefund?: number;
}

export interface LyrianConditionClearBurningOptions {
    /**
     * "Hellfire can be applied to enemies immune to Burning, but it can
     * still be removed like normal even after a turn has passed."
     */
    burningImmune?: boolean;
}

export interface LyrianConditionClearBurningResult {
    conditions: ActiveLyrianCondition[];
    cleared: 'burning' | 'hellfire' | null;
    apSpent: number;
    reason?: 'no-burning' | 'no-ap' | 'hellfire-locked';
}

export interface LyrianConditionSanctifyConsumeResult {
    conditions: ActiveLyrianCondition[];
    stacksRemaining: number;
    /** 3 + the applier's Focus — the hitting enemy attacker heals for this. */
    healAmount: number | null;
    applierId?: string;
    reason?: 'not-found';
}

// ---------------------------------------------------------------------------
// Catalog — verbatim canon (generated from keywords.json v0.13.3)
// ---------------------------------------------------------------------------

export interface LyrianConditionDefinition {
    slug: LyrianConditionId;
    /** Catalog keyword name (e.g. "Bleeding"). */
    name: string;
    /**
     * Catalog keyword category — the 31 conditions span six categories
     * (see module header).
     */
    category: string;
    /** Canon hasParameter: the condition carries a value X. */
    parameterized: boolean;
    /** Verbatim canon description (keywords.json v0.13.3). */
    description: string;
    /** Engine mechanics summary — what this module enforces. */
    mechanics: string;
}

export const LYRIAN_CONDITION_CATALOG: Readonly<
    Record<LyrianConditionId, LyrianConditionDefinition>
> = {
    bleeding: {
        slug: "bleeding",
        name: "Bleeding",
        category: "condition",
        parameterized: false,
        description: "You take 1d6 true damage at the start of your turn.",
        mechanics: "Start of turn: 1d6 true damage.",
    },
    blinded: {
        slug: "blinded",
        name: "Blinded",
        category: "condition",
        parameterized: true,
        description: "Blinded characters suffer a -X penalty to their accuracy rolls where X is the blinded value. If they are Blinded for 3 or higher, they cannot make any ranged attacks without first locating a target through another means than sight. If they are blinded for 5 or higher, they also cannot gain Sure Hit on their attacks.",
        mechanics: "Accuracy -X; at 3+: ranged attacks require locating the target through another means than sight; at 5+: cannot gain Sure Hit.",
    },
    burning: {
        slug: "burning",
        name: "Burning",
        category: "condition",
        parameterized: true,
        description: "A Burning character takes X damage at the end of their turn. They may spend 1 AP to remove this effect.",
        mechanics: "End of turn: X damage; spend 1 AP to remove (clearBurningAction).",
    },
    calcification: {
        slug: "calcification",
        name: "Calcification",
        category: "condition",
        parameterized: false,
        description: "Your agility is lowered by 1.",
        mechanics: "Agility -1.",
    },
    challenge: {
        slug: "challenge",
        name: "Challenge",
        category: "condition",
        parameterized: false,
        description: "If a challenged character does not include the challenger as a target when making an attack, they provoke a melee attack of opportunity from the challenger.\n\nThis does not trigger if the challenged target makes an attack of opportunity or if the challenger is not a target due effects such as charm.",
        mechanics: "Attacks that do not target the challenger (source) provoke a melee attack of opportunity from them; not triggered by attacks of opportunity or effects such as charm.",
    },
    charm: {
        slug: "charm",
        name: "Charm",
        category: "condition",
        parameterized: false,
        description: "You may not willingly target the charmer with attacks unless you have no other valid targets (excluding allies) for the attack. Your AoE abilities that target allies also include the charmer, and your AoE attacks or abilities that exclude allies also exclude the charmer.",
        mechanics: "Attacks may not willingly target the charmer (source) unless there are no other valid targets (excluding allies); ally-targeting AoE includes the charmer, ally-excluding AoE excludes the charmer.",
    },
    daze: {
        slug: "daze",
        name: "Daze",
        category: "condition",
        parameterized: false,
        description: "You immediately lose 1 AP. If you do not have any AP, you instead regen 1 less AP at the start of your next turn. A dazed target becomes immune to Daze until the end of their next turn.",
        mechanics: "Immediately lose 1 AP (or regen 1 less AP at the start of the next turn when at 0 AP); immune to Daze until the end of their next turn.",
    },
    disarm: {
        slug: "disarm",
        name: "Disarm",
        category: "condition",
        parameterized: false,
        description: "When disarmed, you cannot make weapon attacks with the weapon you were wielding when you got disarmed. You must draw the weapon again to use it when the Disarm ends. Unarmed attacks are unaffected by Disarm.",
        mechanics: "No weapon attacks with the disarmed weapon (weaponId) until it is drawn again; unarmed attacks unaffected.",
    },
    expose: {
        slug: "expose",
        name: "Expose",
        category: "attack_modifier",
        parameterized: true,
        description: "The target's crit threshold is reduced by the expose value (base 1, reducing normal crit threshold from 20→19). Stacks with katana's reduced crit threshold and other abilities which lower the crit threshold of the user.\n\nExpose is removed once the target is critically hit (regardless of if they defend or not)",
        mechanics: "Crit threshold -X (base 1); stacks with Keen and other threshold-lowering effects; removed once the target is critically hit.",
    },
    hellfire: {
        slug: "hellfire",
        name: "Hellfire",
        category: "condition",
        parameterized: true,
        description: "Hellfire functions like Burning (You take X damage at the end of your turn), but it can no longer be removed the normal way if not removed before the end of the target’s next turn. It can still be dispelled through the use of abilities.\n\nHellfire can be applied to enemies immune to Burning, but it can still be removed like normal even after a turn has passed. Hellfire is automatically removed at the end of the encounter.",
        mechanics: "Functions like Burning (X damage at end of turn) but the 1-AP removal locks after the target's next turn ends; applies to Burning-immune enemies (never locked for them); auto-removed at the end of the encounter.",
    },
    hiding: {
        slug: "hiding",
        name: "Hiding",
        category: "meta",
        parameterized: false,
        description: "While in Hiding, enemies cannot see or target you and even if they are aware of your presence, they cannot pinpoint your exact location. You lose Hiding if you move, attack or use any other ability that does not have the Stealth keyword unless that movement or attack says otherwise.",
        mechanics: "Enemies cannot see or target you; broken by moving, attacking or using a non-Stealth-keyword ability.",
    },
    illumination: {
        slug: "illumination",
        name: "Illumination",
        category: "attack_modifier",
        parameterized: true,
        description: "The next attack against you gets an X bonus to the accuracy roll (Consumed even on a miss).",
        mechanics: "The next attack against the target gets +X accuracy; consumed even on a miss.",
    },
    immovable: {
        slug: "immovable",
        name: "Immovable",
        category: "condition",
        parameterized: false,
        description: "While not flying, effects from other creatures that knock you prone or force you to move such as knockbacks are ineffective.",
        mechanics: "While not flying: knockback and other forced-movement/prone effects from other creatures are ineffective.",
    },
    mandate: {
        slug: "mandate",
        name: "Mandate",
        category: "action_timing",
        parameterized: false,
        description: "You must target the inflicter of this debuff with your next single-target attack. If you don’t, you have defied the mandate. The Challenge effect is suppressed while Mandate is on you.",
        mechanics: "The next single-target attack must target the inflicter (source) or the mandate is defied; Challenge is suppressed while Mandate is on you.",
    },
    offstep: {
        slug: "offstep",
        name: "Offstep",
        category: "defense_bypass",
        parameterized: false,
        description: "Attacks against you always meet your base evasion (Including bonuses etc, but you may still dodge them like normal).",
        mechanics: "Attacks against the target always meet your base evasion (including bonuses); you may still dodge them like normal.",
    },
    petrify: {
        slug: "petrify",
        name: "Petrify",
        category: "condition",
        parameterized: false,
        description: "You gain +10 guard, but all attacks against you automatically hit and you cannot take any actions. You may be used as cover and any attack missing due to cover bonus you give hits you instead. Petrify cannot be removed by normal effects that remove debuffs, only by things that explicitly state it removes Petrify.",
        mechanics: "+10 Guard; all attacks against you automatically hit; no actions; usable as cover (attacks missing via the cover bonus hit you instead); removable only by effects that explicitly remove Petrify.",
    },
    prone: {
        slug: "prone",
        name: "Prone",
        category: "condition",
        parameterized: false,
        description: "An ability with this keyword can be used while Prone with no penalty. All attacks without the Prone keyword cost +1 AP and RP while prone.",
        mechanics: "Attacks without the Prone keyword cost +1 AP and +1 RP while prone (ability-validator enforces); Prone-keyword abilities are unaffected.",
    },
    regrowth: {
        slug: "regrowth",
        name: "Regrowth",
        category: "resource",
        parameterized: false,
        description: "You heal for 3+Focus (of the one who applied it) at the start of your turn.",
        mechanics: "Start of turn: heal 3 + the applier's Focus (snapshotted at application).",
    },
    root: {
        slug: "root",
        name: "Root",
        category: "condition",
        parameterized: false,
        description: "You cannot move and your evasion when taking the Dodge reaction is changed to 13 + Agility (rounded down)",
        mechanics: "Cannot move; Dodge reaction evasion becomes 13 + Agility (rounded down).",
    },
    sanctify: {
        slug: "sanctify",
        name: "Sanctify",
        category: "resource",
        parameterized: false,
        description: "Attacks against you that hit heal an enemy attacker by 3+the applier's focus. After this triggers, the stacks of this debuff are reduced by 1.\n\nAn attacker at full HP may choose not to trigger the effect.",
        mechanics: "Enemy attacks that hit heal the attacker 3 + the applier's Focus; stacks reduce by 1 per trigger; an attacker at full HP may choose not to trigger.",
    },
    shaken: {
        slug: "shaken",
        name: "Shaken",
        category: "condition",
        parameterized: false,
        description: "The target's maximum AP is reduced by 1.",
        mechanics: "Maximum AP -1.",
    },
    sickened: {
        slug: "sickened",
        name: "Sickened",
        category: "condition",
        parameterized: false,
        description: "When making a roll that uses Focus, Power, Agility or Toughness, they are treated as 1 lower.",
        mechanics: "Rolls using Focus, Power, Agility or Toughness treat those stats as 1 lower.",
    },
    slow: {
        slug: "slow",
        name: "Slow",
        category: "condition",
        parameterized: false,
        description: "Your movement speed is halved.",
        mechanics: "Movement speed halved.",
    },
    soaked: {
        slug: "soaked",
        name: "Soaked",
        category: "condition",
        parameterized: true,
        description: "A soaked target takes X additional damage when taking Lighting damage.",
        mechanics: "Takes +X damage from lightning damage.",
    },
    stagger: {
        slug: "stagger",
        name: "Stagger",
        category: "condition",
        parameterized: true,
        description: "A character inflicted with Stagger has their evasion reduced by X, where X is the Stagger value.",
        mechanics: "Evasion -X.",
    },
    static: {
        slug: "static",
        name: "Static",
        category: "condition",
        parameterized: true,
        description: "At the end of your next turn, you deal X lightning damage to all allies within 5ft of you.",
        mechanics: "End of your next turn: X lightning damage to all allies within 5ft of you.",
    },
    stun: {
        slug: "stun",
        name: "Stun",
        category: "condition",
        parameterized: false,
        description: "Your AP, AP recovery and RP is set to 0 when afflicted by this. When it ends, you regain any unused RP lost from this effect.",
        mechanics: "AP, AP recovery and RP set to 0 while afflicted; unused RP lost regained when it ends.",
    },
    sunder: {
        slug: "sunder",
        name: "Sunder",
        category: "condition",
        parameterized: true,
        description: "A character inflicted with Sunder has their guard reduced by X, where X is the Sunder value.",
        mechanics: "Guard -X.",
    },
    toxic: {
        slug: "toxic",
        name: "Toxic",
        category: "condition",
        parameterized: false,
        description: "A character suffering from Toxic takes 1d6 Full Pierce Poison damage at the start of their turn.",
        mechanics: "Start of turn: 1d6 Full Pierce Poison damage.",
    },
    unbalanced: {
        slug: "unbalanced",
        name: "Unbalanced",
        category: "resource",
        parameterized: false,
        description: "Your next attack that costs AP (even 0 AP) costs 1 extra AP.",
        mechanics: "The next attack that costs AP (even 0 AP) costs 1 extra AP.",
    },
    weakened: {
        slug: "weakened",
        name: "Weakened",
        category: "condition",
        parameterized: false,
        description: "Your maximum AP goes down to 2 and maximum RP goes down to 1. When it ends, you regain any unused RP lost from this effect.",
        mechanics: "Maximum AP goes down to 2 and maximum RP to 1; unused RP lost regained when it ends.",
    },
};

// Module-load guard: the id list and the catalog can never drift.
if (Object.keys(LYRIAN_CONDITION_CATALOG).length !== LYRIAN_CONDITION_IDS.length) {
    throw new Error(
        'LYRIAN_CONDITION_CATALOG drift: ' +
            `${Object.keys(LYRIAN_CONDITION_CATALOG).length} entries vs ` +
            `${LYRIAN_CONDITION_IDS.length} ids`,
    );
}

// ---------------------------------------------------------------------------
// Tick events & results
// ---------------------------------------------------------------------------

/**
 * Damage-source ids for tick events: the 31 condition ids, plus the
 * Laceration Injury tick (P1-5) — an injury, not one of the conditions.
 */
export type LyrianTickDamageSourceId = LyrianConditionId | 'laceration-injury';

export interface LyrianConditionDamageEvent {
    kind: 'damage';
    conditionId: LyrianTickDamageSourceId;
    amount: number;
    /** Dice the engine rolled (Bleeding/Toxic "1d6"); absent for flat X. */
    dice?: string;
    /** The rolled faces. */
    faces?: number[];
    damageType: string;
    /** Toxic: "Full Pierce Poison damage" — cannot be reduced by Guard. */
    fullPierce?: boolean;
    /** Static: the discharge hits ALL ALLIES within this many ft of the target. */
    targetsAlliesWithinFt?: number;
}

export interface LyrianConditionHealEvent {
    kind: 'heal';
    conditionId: LyrianConditionId;
    amount: number;
    /** Canon formula for the log (Regrowth: "3 + applier Focus"). */
    formula: string;
    /** The applier whose Focus feeds the heal (Regrowth/Sanctify). */
    applierId?: string;
}

export type LyrianConditionEvent = LyrianConditionDamageEvent | LyrianConditionHealEvent;

/** A 2d10+Toughness save against 11 + the applier's Focus (P7.3 resolveLyrianSave). */
export interface LyrianConditionSaveOutcome {
    conditionId: LyrianConditionId;
    save: LyrianSaveResult;
    /** The save succeeded — the condition ended. */
    ended: boolean;
}

export interface LyrianConditionExpiration {
    id: LyrianConditionId;
    /** Stun/Weakened: "you regain any unused RP lost from this effect". */
    rpRefund?: number;
}

/**
 * AP/RP modifiers the tick reports — the caller owns the pools and applies
 * them (AP recovery: "they regain AP up to their max, normally 4 AP").
 */
export interface LyrianConditionTickResourceModifiers {
    /** Added to AP recovery at the start of turn (Daze regen penalty: -1). */
    apRecoveryDelta: number;
    /** Stun: "AP recovery ... set to 0" — no AP is regained this turn. */
    apRecoveryZero: boolean;
    /** Stun: current AP is 0 while stunned. */
    apZero: boolean;
    /** Stun: current RP is 0 while stunned. */
    rpZero: boolean;
}

/** Facts about the ticking character (the caller owns the pools). */
export interface LyrianConditionTickActor {
    /** "A save is 2d10+Toughness." Default 0. */
    toughness?: number;
    /**
     * Laceration Injury (RB L941): "If you use all of your available AP in
     * a turn you immediately receive 1d6 true damage." The caller owns the
     * AP ledger — set this when the ticking character carries the injury
     * and has used all of their available AP, so the start-of-turn tick
     * reports the 1d6 true damage alongside Bleeding/Toxic.
     */
    hasLacerationInjury?: boolean;
}

/** Injectable die roller (Bleeding/Toxic 1d6; saves 2d10). */
export interface LyrianConditionRng {
    rollDie(sides: number): number;
}

export interface LyrianConditionTickResult {
    /** New state (durations decremented, expirations, one-shot flags cleared). */
    conditions: ActiveLyrianCondition[];
    /** Damage/heal events to apply, in canonical (catalog) order. */
    events: LyrianConditionEvent[];
    resources: LyrianConditionTickResourceModifiers;
    expired: LyrianConditionExpiration[];
    /** End-of-turn tick: the saveEnds saves rolled this phase. */
    saves: LyrianConditionSaveOutcome[];
}

// ---------------------------------------------------------------------------
// Aggregate modifiers (derived-stats / attack-resolver feed)
// ---------------------------------------------------------------------------

export interface LyrianConditionModifiers {
    /**
     * Net stat modifiers for the derived-stats `statModifiers` input
     * (group by stat; rules-math applyModifiers sums the flats). Sickened:
     * -1 Power/Focus/Agility/Toughness on rolls; Calcification: -1 Agility.
     */
    statModifiers: Partial<Record<LyrianStatName, LyrianModifier[]>>;
    /** Blinded: "-X penalty to their accuracy rolls". */
    accuracyPenalty: number;
    /** Blinded 3+: "cannot make any ranged attacks without first locating a target through another means than sight." */
    blindedRangedRequiresOtherSenses: boolean;
    /** Blinded 5+: "cannot gain Sure Hit on their attacks." */
    blindedBlocksSureHit: boolean;
    /** Expose X: crit threshold reduction (attack-resolver `keywords.expose`). */
    critThresholdReduction: number;
    /** Stagger X: "evasion reduced by X". */
    evasionPenalty: number;
    /** Net Guard delta: Sunder -X, Petrify +10. */
    guardDelta: number;
    /** Soaked X: "+X damage when taking Lightning damage" (per damage type). */
    incomingDamageBonus: { type: string; amount: number }[];
    /** Shaken: "maximum AP is reduced by 1" (derived-stats `shaken`). */
    maxApPenalty: number;
    /** Weakened: "maximum AP goes down to 2" (derived-stats `weakened` cap). */
    maxApCap: number | null;
    /** Weakened: "maximum RP goes down to 1". */
    maxRpCap: number | null;
    /** Root: Dodge reaction Evasion 13 + Agility rounded down (derived-stats `isRooted`). */
    rooted: boolean;
    /** Slow: "movement speed is halved" (derived-stats `isSlowed`). */
    speedHalved: boolean;
    /** Petrify: +10 Guard (in guardDelta), auto-hit, no actions, usable as cover. */
    petrified: boolean;
    /** Prone: attacks without the Prone keyword cost +1 AP and +1 RP. */
    prone: boolean;
    /** Stun: AP, AP recovery and RP set to 0. */
    stunned: boolean;
    /** Illumination X: "the next attack against you gets an X bonus to the accuracy roll (Consumed even on a miss)". */
    illuminationAccuracyBonus: number;
    /** Unbalanced: "next attack that costs AP (even 0 AP) costs 1 extra AP". */
    unbalanced: boolean;
    /** Offstep: attacks against you always meet your base evasion (may still dodge). */
    offstep: boolean;
    /** Hiding: enemies cannot see or target you. */
    hiding: boolean;
    /** Immovable: knockback/prone effects from other creatures ineffective (while not flying). */
    immovable: boolean;
    /** Challenge: the challenger — attacks excluding them provoke an opportunity attack. */
    challengerId?: string;
    /** Mandate: the inflicter the next single-target attack must target. */
    mandateSourceId?: string;
    /** "The Challenge effect is suppressed while Mandate is on you." */
    challengeSuppressedByMandate: boolean;
    /** Charm: the charmer — attacks may not willingly target them. */
    charmerId?: string;
    /** Disarm: weapons unusable until redrawn (instance weaponId). */
    disarmedWeaponIds: string[];
    /** Sanctify: current stacks (-1 per hit trigger; heal 3 + applier Focus each). */
    sanctifyStacks: number;
    /** Regrowth: the applier's snapshotted Focus (start-of-turn heal 3 + Focus). */
    regrowthApplierFocus?: number;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function defaultRng(): LyrianConditionRng {
    return { rollDie: (sides: number) => Math.floor(Math.random() * sides) + 1 };
}

/**
 * The tick roller seam accepts either a LyrianConditionRng or a raw [0,1)
 * roller (CombatRNG shape; engine.random()), wrapped to the die's faces. This
 * lets pure callers ride the seeded stream instead of defaultRng()'s Math.random.
 */
function normalizeConditionRng(rng?: LyrianConditionRng | (() => number)): LyrianConditionRng {
    if (typeof rng === 'function') {
        const random = rng;
        return { rollDie: (sides: number) => Math.floor(random() * sides) + 1 };
    }
    return rng ?? defaultRng();
}

function findCondition(
    conditions: readonly ActiveLyrianCondition[],
    id: LyrianConditionId,
): ActiveLyrianCondition | undefined {
    return conditions.find((condition) => condition.id === id);
}

function withoutId(
    conditions: readonly ActiveLyrianCondition[],
    id: LyrianConditionId,
): ActiveLyrianCondition[] {
    return conditions.filter((condition) => condition.id !== id);
}

function replaceInstance(
    conditions: readonly ActiveLyrianCondition[],
    id: LyrianConditionId,
    instance: ActiveLyrianCondition,
): ActiveLyrianCondition[] {
    return conditions.map((condition) => (condition.id === id ? instance : condition));
}

function mergeInstance(
    conditions: readonly ActiveLyrianCondition[],
    id: LyrianConditionId,
    patch: Partial<ActiveLyrianCondition>,
): ActiveLyrianCondition[] {
    return conditions.map((condition) =>
        condition.id === id ? { ...condition, ...patch } : condition,
    );
}

/**
 * "Any effects with the same name do not stack, only apply the highest
 * value." Ties keep the first-applied effect (rules-math
 * resolveActiveModifiers semantics). Defensive collapse for hand-built
 * states — applyLyrianCondition maintains the one-instance-per-id invariant.
 */
function collapseNonStacking(
    conditions: readonly ActiveLyrianCondition[],
): ActiveLyrianCondition[] {
    const kept = new Map<LyrianConditionId, ActiveLyrianCondition>();
    for (const condition of conditions) {
        const existing = kept.get(condition.id);
        if (!existing || condition.value > existing.value) {
            kept.set(condition.id, condition);
        }
    }
    return [...kept.values()];
}

function expirationEntry(condition: ActiveLyrianCondition): LyrianConditionExpiration {
    const entry: LyrianConditionExpiration = { id: condition.id };
    if ((condition.rpLost ?? 0) > 0) entry.rpRefund = condition.rpLost;
    return entry;
}

/** Negation without the -0 edge (Object.is distinguishes -0 from 0). */
function negativeOf(amount: number): number {
    return amount > 0 ? -amount : 0;
}

// ---------------------------------------------------------------------------
// Apply / remove / clear
// ---------------------------------------------------------------------------

/**
 * Applies a condition, enforcing the general non-stacking rule: a
 * same-name application keeps only the highest value (ties keep the
 * first-applied effect). Sanctify is the canon stacking exception. The
 * immediate resource effects (Daze -1 AP, Stun/Weakened AP/RP losses, the
 * Shaken clip) are reported on the result — the caller owns the pools.
 */
export function applyLyrianCondition(
    activeConditions: readonly ActiveLyrianCondition[],
    input: LyrianConditionApplyInput,
): LyrianConditionApplyResult {
    const definition = LYRIAN_CONDITION_CATALOG[input.id];
    if (!definition) {
        throw new Error(`Unknown Lyrian condition id: "${input.id}"`);
    }

    // Sanctify — the canon stacking exception: "the stacks of this debuff are
    // reduced by 1", so applications add a stack instead of replacing. The
    // debuff keeps its applier identity ("3+the applier's focus"); a new
    // application may override it.
    if (input.id === 'sanctify') {
        const existing = findCondition(activeConditions, 'sanctify');
        const instance: ActiveLyrianCondition = {
            id: 'sanctify',
            value: (existing?.value ?? 0) + 1,
        };
        const sourceId = input.sourceId ?? existing?.sourceId;
        const applierFocus = input.applierFocus ?? existing?.applierFocus;
        if (sourceId !== undefined) instance.sourceId = sourceId;
        if (applierFocus !== undefined) instance.applierFocus = applierFocus;
        return {
            conditions: existing
                ? replaceInstance(activeConditions, 'sanctify', instance)
                : [...activeConditions, instance],
            applied: true,
        };
    }

    // Parameterized conditions carry X ("Burning(X)" ...); Expose defaults to
    // its canon base 1 ("base 1, reducing normal crit threshold from 20→19").
    let value = 0;
    if (definition.parameterized) {
        value = input.value ?? (input.id === 'expose' ? 1 : 0);
        if (value < 1) {
            throw new Error(
                `Condition "${input.id}" is parameterized and requires a value (X) of at least 1`,
            );
        }
    }

    // Daze — self-contained lifecycle: immediate AP loss (or the one-shot
    // regen penalty when at 0 AP) + the immunity window.
    if (input.id === 'daze') {
        const existing = findCondition(activeConditions, 'daze');
        if (existing && (existing.dazeImmuneRounds ?? 0) > 0) {
            return { conditions: [...activeConditions], applied: false, reason: 'daze-immune' };
        }
        const currentAp = input.currentAp ?? 1;
        const noAp = currentAp <= 0;
        const instance: ActiveLyrianCondition = { id: 'daze', value: 0 };
        if (input.sourceId !== undefined) instance.sourceId = input.sourceId;
        instance.dazeRegenPenalty = noAp;
        instance.dazeImmuneRounds = input.dazeImmuneRounds ?? LYRIAN_DAZE_IMMUNE_ROUNDS;
        if (input.roundsRemaining !== undefined) {
            instance.roundsRemaining = input.roundsRemaining;
        }
        if (input.expiresAt !== undefined) instance.expiresAt = input.expiresAt;
        const result: LyrianConditionApplyResult = {
            conditions: existing
                ? replaceInstance(activeConditions, 'daze', instance)
                : [...activeConditions, instance],
            applied: true,
        };
        // "You immediately lose 1 AP. If you do not have any AP, you instead
        // regen 1 less AP at the start of your next turn."
        result.apDelta = noAp ? 0 : -1;
        return result;
    }

    // General non-stacking rule: same name keeps only the highest value.
    const existing = findCondition(activeConditions, input.id);
    if (existing && value <= existing.value) {
        return {
            conditions: [...activeConditions],
            applied: false,
            reason: 'suppressed-same-name',
            keptValue: existing.value,
        };
    }

    const instance: ActiveLyrianCondition = { id: input.id, value };
    if (input.sourceId !== undefined) instance.sourceId = input.sourceId;
    if (input.applierFocus !== undefined) instance.applierFocus = input.applierFocus;
    if (input.roundsRemaining !== undefined) {
        instance.roundsRemaining = input.roundsRemaining;
    }
    if (input.expiresAt !== undefined) instance.expiresAt = input.expiresAt;
    if (input.saveEnds === true) instance.saveEnds = true;
    if (input.weaponId !== undefined) instance.weaponId = input.weaponId;
    if (input.id === 'hellfire') {
        instance.apRemovalRoundsRemaining =
            input.apRemovalRoundsRemaining ?? LYRIAN_HELLFIRE_AP_REMOVAL_GRACE_ROUNDS;
    }

    const result: LyrianConditionApplyResult = {
        conditions: existing
            ? replaceInstance(activeConditions, input.id, instance)
            : [...activeConditions, instance],
        applied: true,
    };

    // Immediate resource effects — the caller owns the pools.
    if (input.id === 'stun') {
        // "Your AP, AP recovery and RP is set to 0 when afflicted by this."
        result.apDelta = negativeOf(input.currentAp ?? 0);
        result.rpDelta = negativeOf(input.currentRp ?? 0);
        instance.rpLost = input.currentRp ?? 0;
    } else if (input.id === 'weakened') {
        // "Your maximum AP goes down to 2 and maximum RP goes down to 1."
        result.apDelta = negativeOf((input.currentAp ?? 0) - LYRIAN_WEAKENED_MAX_AP);
        result.rpDelta = negativeOf((input.currentRp ?? 0) - LYRIAN_WEAKENED_MAX_RP);
        instance.rpLost = Math.max(0, (input.currentRp ?? 0) - LYRIAN_WEAKENED_MAX_RP);
    } else if (input.id === 'shaken') {
        // "The target's maximum AP is reduced by 1." — clip to the reduced max.
        const maxAp = input.maxAp ?? LYRIAN_NORMAL_MAX_AP;
        result.apDelta = negativeOf((input.currentAp ?? 0) - (maxAp - LYRIAN_SHAKEN_MAX_AP_PENALTY));
    }
    return result;
}

/**
 * Removes a condition. Petrify ignores normal debuff removal ("only by
 * things that explicitly state it removes Petrify"); Stun/Weakened refund
 * the RP lost to the effect ("you regain any unused RP lost from this
 * effect").
 */
export function removeLyrianCondition(
    activeConditions: readonly ActiveLyrianCondition[],
    id: LyrianConditionId,
    options?: LyrianConditionRemoveOptions,
): LyrianConditionRemoveResult {
    const existing = findCondition(activeConditions, id);
    if (!existing) {
        return { conditions: [...activeConditions], removed: false, reason: 'not-found' };
    }
    if (id === 'petrify' && options?.explicitPetrifyRemoval !== true) {
        return {
            conditions: [...activeConditions],
            removed: false,
            condition: existing,
            reason: 'petrify-explicit-only',
        };
    }
    const result: LyrianConditionRemoveResult = {
        conditions: withoutId(activeConditions, id),
        removed: true,
        condition: existing,
    };
    if ((existing.rpLost ?? 0) > 0) result.rpRefund = existing.rpLost;
    return result;
}

/**
 * "A Burning character ... may spend 1 AP to remove this effect." Hellfire
 * functions like Burning but the 1-AP removal locks once the target's next
 * turn has ended — unless the actor is immune to Burning ("it can still be
 * removed like normal even after a turn has passed").
 */
export function clearBurningAction(
    activeConditions: readonly ActiveLyrianCondition[],
    actorAp: number,
    options?: LyrianConditionClearBurningOptions,
): LyrianConditionClearBurningResult {
    if (actorAp < 1) {
        return { conditions: [...activeConditions], cleared: null, apSpent: 0, reason: 'no-ap' };
    }
    const burning = findCondition(activeConditions, 'burning');
    if (burning) {
        return {
            conditions: withoutId(activeConditions, 'burning'),
            cleared: 'burning',
            apSpent: 1,
        };
    }
    const hellfire = findCondition(activeConditions, 'hellfire');
    if (hellfire) {
        const locked =
            (hellfire.apRemovalRoundsRemaining ?? LYRIAN_HELLFIRE_AP_REMOVAL_GRACE_ROUNDS) <= 0;
        if (locked && options?.burningImmune !== true) {
            return {
                conditions: [...activeConditions],
                cleared: null,
                apSpent: 0,
                reason: 'hellfire-locked',
            };
        }
        return {
            conditions: withoutId(activeConditions, 'hellfire'),
            cleared: 'hellfire',
            apSpent: 1,
        };
    }
    return { conditions: [...activeConditions], cleared: null, apSpent: 0, reason: 'no-burning' };
}

/**
 * Sanctify trigger: "Attacks against you that hit heal an enemy attacker by
 * 3+the applier's focus. After this triggers, the stacks of this debuff are
 * reduced by 1." An attacker at full HP may choose not to trigger (caller
 * side — the engine reports the heal amount either way).
 */
export function consumeSanctifyStack(
    activeConditions: readonly ActiveLyrianCondition[],
): LyrianConditionSanctifyConsumeResult {
    const existing = findCondition(activeConditions, 'sanctify');
    if (!existing) {
        return {
            conditions: [...activeConditions],
            stacksRemaining: 0,
            healAmount: null,
            reason: 'not-found',
        };
    }
    const healAmount = LYRIAN_SANCTIFY_HEAL_BASE + (existing.applierFocus ?? 0);
    const stacksRemaining = Math.max(0, existing.value - 1);
    const conditions =
        stacksRemaining === 0
            ? withoutId(activeConditions, 'sanctify')
            : mergeInstance(activeConditions, 'sanctify', { value: stacksRemaining });
    const result: LyrianConditionSanctifyConsumeResult = {
        conditions,
        stacksRemaining,
        healAmount,
    };
    if (existing.sourceId !== undefined) result.applierId = existing.sourceId;
    return result;
}

// ---------------------------------------------------------------------------
// Turn ticks
// ---------------------------------------------------------------------------

/**
 * Start-of-turn tick: Bleeding (1d6 true) and Toxic (1d6 Full Pierce
 * Poison) damage, the Laceration Injury tick (1d6 true, caller-flagged on
 * the actor), Regrowth healing (3 + the applier's Focus), the AP/RP
 * modifiers (Daze regen penalty, Stun zeroing) and start-phase expirations.
 * Condition damage events fire in canonical (catalog) order; the Laceration
 * Injury is an injury, not a condition, so it reports after them. Saves are
 * end-of-turn.
 */
export function tickStartOfTurnConditions(
    activeConditions: readonly ActiveLyrianCondition[],
    actor: LyrianConditionTickActor,
    rng?: LyrianConditionRng | (() => number),
): LyrianConditionTickResult {
    const roll = normalizeConditionRng(rng);
    const events: LyrianConditionEvent[] = [];
    const expired: LyrianConditionExpiration[] = [];
    const resources: LyrianConditionTickResourceModifiers = {
        apRecoveryDelta: 0,
        apRecoveryZero: false,
        apZero: false,
        rpZero: false,
    };

    // 1. Expirations — start-phase durations tick down at the start of turn.
    const survived: ActiveLyrianCondition[] = [];
    for (const condition of collapseNonStacking(activeConditions)) {
        if (condition.expiresAt !== 'start' || condition.roundsRemaining === undefined) {
            survived.push(condition);
            continue;
        }
        const remaining = condition.roundsRemaining - 1;
        if (remaining <= 0) {
            expired.push(expirationEntry(condition));
        } else {
            survived.push({ ...condition, roundsRemaining: remaining });
        }
    }
    let conditions = survived;

    // 2. Start-of-turn damage (canonical order = catalog order).
    for (const id of LYRIAN_CONDITION_IDS) {
        const condition = findCondition(conditions, id);
        if (!condition) continue;
        if (id === 'bleeding') {
            // "You take 1d6 true damage at the start of your turn."
            const face = roll.rollDie(LYRIAN_BLEEDING_DIE_SIDES);
            events.push({
                kind: 'damage',
                conditionId: 'bleeding',
                amount: face,
                dice: `1d${LYRIAN_BLEEDING_DIE_SIDES}`,
                faces: [face],
                damageType: 'true',
            });
        } else if (id === 'toxic') {
            // "1d6 Full Pierce Poison damage at the start of their turn."
            const face = roll.rollDie(LYRIAN_TOXIC_DIE_SIDES);
            events.push({
                kind: 'damage',
                conditionId: 'toxic',
                amount: face,
                dice: `1d${LYRIAN_TOXIC_DIE_SIDES}`,
                faces: [face],
                damageType: 'poison',
                fullPierce: true,
            });
        }
    }

    // Laceration Injury (RB L941): "If you use all of your available AP in
    // a turn you immediately receive 1d6 true damage." The caller owns the
    // AP ledger and flags the injury on the tick actor; the damage reports
    // alongside Bleeding/Toxic (after the catalog-ordered condition ticks,
    // before the start-of-turn heals).
    if (actor.hasLacerationInjury) {
        const face = roll.rollDie(LYRIAN_LACERATION_DIE_SIDES);
        events.push({
            kind: 'damage',
            conditionId: 'laceration-injury',
            amount: face,
            dice: `1d${LYRIAN_LACERATION_DIE_SIDES}`,
            faces: [face],
            damageType: 'true',
        });
    }

    // 3. Start-of-turn healing.
    const regrowth = findCondition(conditions, 'regrowth');
    if (regrowth) {
        // "You heal for 3+Focus (of the one who applied it) at the start of
        // your turn." — the applier's Focus is snapshotted at application.
        const focus = regrowth.applierFocus ?? 0;
        const event: LyrianConditionHealEvent = {
            kind: 'heal',
            conditionId: 'regrowth',
            amount: LYRIAN_REGROWTH_HEAL_BASE + focus,
            formula: `${LYRIAN_REGROWTH_HEAL_BASE} + Focus(${focus})`,
        };
        if (regrowth.sourceId !== undefined) event.applierId = regrowth.sourceId;
        events.push(event);
    }

    // 4. AP/RP modifiers.
    const daze = findCondition(conditions, 'daze');
    if (daze?.dazeRegenPenalty === true) {
        // "If you do not have any AP, you instead regen 1 less AP at the
        // start of your next turn." — one-shot.
        resources.apRecoveryDelta -= 1;
        conditions = mergeInstance(conditions, 'daze', { dazeRegenPenalty: false });
    }
    if (findCondition(conditions, 'stun')) {
        // "Your AP, AP recovery and RP is set to 0 when afflicted by this."
        resources.apRecoveryZero = true;
        resources.apZero = true;
        resources.rpZero = true;
    }

    return { conditions, events, resources, expired, saves: [] };
}

/**
 * End-of-turn tick: Burning/Hellfire damage (X, end of turn), the saveEnds
 * saves (2d10+Toughness vs 11 + the applier's Focus, via P7.3
 * resolveLyrianSave), duration decrements with expirations — Static
 * discharges on expiry ("At the end of your next turn, you deal X lightning
 * damage to all allies within 5ft of you"), the Daze immunity window
 * closes, and the Hellfire 1-AP removal grace burns down.
 */
export function tickEndOfTurnConditions(
    activeConditions: readonly ActiveLyrianCondition[],
    actor: LyrianConditionTickActor,
    rng?: LyrianConditionRng | (() => number),
): LyrianConditionTickResult {
    const roll = normalizeConditionRng(rng);
    const events: LyrianConditionEvent[] = [];
    const expired: LyrianConditionExpiration[] = [];
    const saves: LyrianConditionSaveOutcome[] = [];
    const resources: LyrianConditionTickResourceModifiers = {
        apRecoveryDelta: 0,
        apRecoveryZero: false,
        apZero: false,
        rpZero: false,
    };
    let conditions = collapseNonStacking(activeConditions);

    // 1. End-of-turn damage (canonical order = catalog order).
    for (const id of LYRIAN_CONDITION_IDS) {
        const condition = findCondition(conditions, id);
        if (!condition) continue;
        if (id === 'burning' || id === 'hellfire') {
            // "A Burning character takes X damage at the end of their turn." /
            // "Hellfire functions like Burning (You take X damage at the end
            // of your turn)". No damage type in the canon texts — the
            // inflicting abilities are fire effects (module header).
            events.push({
                kind: 'damage',
                conditionId: id,
                amount: condition.value,
                damageType: 'fire',
            });
        }
    }

    // 2. Saves — "When resisting an effect, the target rolls a save. A save
    //    is 2d10+Toughness" against potency 11 + the applier's Focus.
    for (const condition of [...conditions]) {
        if (condition.saveEnds !== true) continue;
        const save = resolveLyrianSave({
            casterFocus: condition.applierFocus ?? 0,
            targetToughness: actor.toughness ?? 0,
            rollD10: () => roll.rollDie(10),
        });
        const ended = save.succeeded;
        saves.push({ conditionId: condition.id, save, ended });
        if (ended) {
            expired.push(expirationEntry(condition));
            conditions = withoutId(conditions, condition.id);
        }
    }

    // 3. Duration ticks — end-phase durations decrement; expiry at 0.
    const survived: ActiveLyrianCondition[] = [];
    for (const condition of conditions) {
        if (condition.expiresAt === 'start') {
            survived.push(condition);
            continue;
        }
        let updated = condition;
        let expires = false;
        if (condition.roundsRemaining !== undefined || condition.id === 'static') {
            const base =
                condition.roundsRemaining ??
                (condition.id === 'static' ? LYRIAN_STATIC_DEFAULT_DISCHARGE_ROUNDS : 0);
            const remaining = base - 1;
            if (remaining <= 0) {
                expires = true;
                if (condition.id === 'static') {
                    // "At the end of your next turn, you deal X lightning
                    // damage to all allies within 5ft of you."
                    events.push({
                        kind: 'damage',
                        conditionId: 'static',
                        amount: condition.value,
                        damageType: 'lightning',
                        targetsAlliesWithinFt: LYRIAN_STATIC_DISCHARGE_RANGE_FT,
                    });
                }
            } else {
                updated = { ...updated, roundsRemaining: remaining };
            }
        }
        if (condition.id === 'daze' && condition.dazeImmuneRounds !== undefined) {
            // "A dazed target becomes immune to Daze until the end of their
            // next turn." — the window closing ends the condition.
            const immuneRounds = condition.dazeImmuneRounds - 1;
            if (immuneRounds <= 0) expires = true;
            else updated = { ...updated, dazeImmuneRounds: immuneRounds };
        }
        if (condition.id === 'hellfire') {
            // The 1-AP removal window closes with the target's turn
            // (undefined grace = the canon default, as in clearBurningAction).
            const grace =
                condition.apRemovalRoundsRemaining ?? LYRIAN_HELLFIRE_AP_REMOVAL_GRACE_ROUNDS;
            updated = { ...updated, apRemovalRoundsRemaining: grace - 1 };
        }
        if (expires) {
            expired.push(expirationEntry(condition));
        } else {
            survived.push(updated);
        }
    }
    conditions = survived;

    return { conditions, events, resources, expired, saves };
}

// ---------------------------------------------------------------------------
// Aggregate modifiers
// ---------------------------------------------------------------------------

/**
 * Net modifiers from the active conditions, ready for derived-stats.ts
 * (statModifiers, shaken/weakened/rooted/slowed flags) and
 * lyrian-attack-resolver.ts (critThresholdReduction → keywords.expose,
 * evasionPenalty, guardDelta, incomingDamageBonus). Hand-built duplicates
 * collapse under the general non-stacking rule first (highest X wins).
 */
export function aggregateConditionModifiers(
    activeConditions: readonly ActiveLyrianCondition[],
): LyrianConditionModifiers {
    const byId = new Map<LyrianConditionId, ActiveLyrianCondition>();
    for (const condition of collapseNonStacking(activeConditions)) {
        byId.set(condition.id, condition);
    }

    const statModifiers: Partial<Record<LyrianStatName, LyrianModifier[]>> = {};
    const addStatModifier = (stat: LyrianStatName, value: number): void => {
        const existing = statModifiers[stat];
        if (existing) existing.push({ kind: 'flat', value });
        else statModifiers[stat] = [{ kind: 'flat', value }];
    };

    // Calcification: "Your agility is lowered by 1."
    if (byId.has('calcification')) addStatModifier('agility', -1);
    // Sickened: "When making a roll that uses Focus, Power, Agility or
    // Toughness, they are treated as 1 lower."
    if (byId.has('sickened')) {
        addStatModifier('power', -1);
        addStatModifier('focus', -1);
        addStatModifier('agility', -1);
        addStatModifier('toughness', -1);
    }

    const blinded = byId.get('blinded');
    const blindedValue = blinded?.value ?? 0;
    const expose = byId.get('expose');
    const stagger = byId.get('stagger');
    const sunder = byId.get('sunder');
    const petrify = byId.get('petrify');
    const soaked = byId.get('soaked');
    const shaken = byId.get('shaken');
    const weakened = byId.get('weakened');
    const illumination = byId.get('illumination');
    const disarm = byId.get('disarm');
    const challenge = byId.get('challenge');
    const mandate = byId.get('mandate');
    const charm = byId.get('charm');
    const regrowth = byId.get('regrowth');
    const sanctify = byId.get('sanctify');

    return {
        statModifiers,
        accuracyPenalty: blindedValue,
        // "If they are Blinded for 3 or higher ... 5 or higher ..."
        blindedRangedRequiresOtherSenses: blindedValue >= 3,
        blindedBlocksSureHit: blindedValue >= 5,
        critThresholdReduction: expose?.value ?? 0,
        evasionPenalty: stagger?.value ?? 0,
        // Sunder: "guard reduced by X". Petrify: "You gain +10 guard".
        guardDelta: (sunder ? -sunder.value : 0) + (petrify ? LYRIAN_PETRIFY_GUARD_BONUS : 0),
        // Soaked: "takes X additional damage when taking Lighting damage."
        incomingDamageBonus: soaked ? [{ type: 'lightning', amount: soaked.value }] : [],
        maxApPenalty: shaken ? LYRIAN_SHAKEN_MAX_AP_PENALTY : 0,
        maxApCap: weakened ? LYRIAN_WEAKENED_MAX_AP : null,
        maxRpCap: weakened ? LYRIAN_WEAKENED_MAX_RP : null,
        rooted: byId.has('root'),
        speedHalved: byId.has('slow'),
        petrified: petrify !== undefined,
        prone: byId.has('prone'),
        stunned: byId.has('stun'),
        illuminationAccuracyBonus: illumination?.value ?? 0,
        unbalanced: byId.has('unbalanced'),
        offstep: byId.has('offstep'),
        hiding: byId.has('hiding'),
        immovable: byId.has('immovable'),
        challengerId: challenge?.sourceId,
        mandateSourceId: mandate?.sourceId,
        // "The Challenge effect is suppressed while Mandate is on you."
        challengeSuppressedByMandate: mandate !== undefined,
        charmerId: charm?.sourceId,
        disarmedWeaponIds: disarm?.weaponId !== undefined ? [disarm.weaponId] : [],
        sanctifyStacks: sanctify?.value ?? 0,
        regrowthApplierFocus: regrowth?.applierFocus,
    };
}
