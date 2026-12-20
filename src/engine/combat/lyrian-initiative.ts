/**
 * P6.2 — Lyrian Chronicles v0.13.3 initiative, Surprise, First Shot, and the
 * Encounter Start phase (rulebook-0.13.3.md).
 *
 * Canon:
 *   §Initiative (466-474): "At the start of the battle, before anything else
 *   is done, every participant rolls a 1d4 and adds their initiative bonus to
 *   it. Everyone's initiative is then ranked from high to low. The character
 *   with the highest initiative gets to act first."
 *   Tie-breaks: "If a grunt, heroic enemy and a player character have the
 *   same initiative, the player character gets to act first. If multiple
 *   player characters or enemy bosses have the same initiative, they may
 *   decide amongst themselves who acts first." — PC and boss share the top
 *   rank; the stable sort preserves the GM's "decide amongst themselves"
 *   input order (the P5.3 skill-encounter precedent). A PC-vs-PC deadlock
 *   falls back to "each of them must roll a dice" (caller-side).
 *   "Initiative cannot go below 0."
 *
 *   §Surprise (476-482): surprised "is considered to have 0 RP until they
 *   take their first turn in the battle or are attacked once"; "All
 *   characters who are not surprised gain a +1 to their initiative"; "the
 *   character that triggers the combat (by firing the first shot for example)
 *   gets placed at the top of the initiative order".
 *
 *   §First Shot (484-486): "In such a standoff, there is no surprise round if
 *   a person makes a move, but that character does automatically get placed
 *   at the top of the initiative order."
 *
 *   §Encounter Start Abilities (488-490): "After the initiative order has
 *   been determined characters may use Encounter Start abilities. Each
 *   character can only use one Encounter Start ability and Encounter Start
 *   abilities may only be used at this point of the encounter. If multiple
 *   characters have Encounter Start abilities that conflict with each other,
 *   the character with the highest initiative goes first."
 *
 *   §Encounter Start actions (900-904): "Delay: You may lower your initiative
 *   to any number between 0 and your initiative." / "Unsheathe: You may draw
 *   up to two weapons, shields and/or other items."
 *
 *   Derived Statistics: "Initiative: Your initiative is equal to your
 *   Agility." Armor reduces it (Light 1 / Medium 2 / Heavy 3 / Greatshield 1)
 *   — computeLyrianDerivedStats owns the formula
 *   (max(0, Agility - armorInitPenalty), P3.2).
 *
 *   Fort Caen (docs/fort-caen/fort-caen-bootstrap.json): Hooge Farker's
 *   "Fooker's Alacrity" — "Hooge moves first if he ties in initiative" ->
 *   winsInitiativeTies ranks above every tier on ties.
 *
 * Pure helpers — CombatEngine (P6.2) wires them into startEncounter /
 * addParticipants / the Encounter Start phase. The skill-encounter variant
 * (src/engine/lyrian/skill-encounter.ts, P5.3) mirrors this canon for skill
 * encounters (no LAIR slots, no Delay/Unsheathe, Event participants).
 */
import { type LyrianUnitTier, type LyrianMainStats } from '../../schema/character.js';
import { LYRIAN_PARTICIPANT_STATE_KEYS } from '../../schema/encounter.js';
import { computeLyrianDerivedStats } from '../lyrian/derived-stats.js';

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "every participant rolls a 1d4 and adds their initiative bonus to it". */
export const LYRIAN_INITIATIVE_DIE_SIDES = 4;

/** Surprise: "All characters who are not surprised gain a +1 to their initiative." */
export const LYRIAN_SURPRISE_INITIATIVE_BONUS = 1;

/** Unsheathe: "You may draw up to two weapons, shields and/or other items." */
export const LYRIAN_ENCOUNTER_START_MAX_ITEMS = 2;

/** Catalog keyword marking an ability as an Encounter Start ability. */
export const LYRIAN_ENCOUNTER_START_KEYWORD = 'encounter-start';

/**
 * Initiative tie-break ranks. pc/boss tie together ("they may decide amongst
 * themselves" — stable input order preserves that); a Fooker's-Alacrity
 * winner outranks every tier ("moves first if he ties in initiative").
 * Same table as the P5.3 skill-encounter variant.
 */
export const LYRIAN_INITIATIVE_TIE_BREAK_RANK: Record<LyrianUnitTier, number> = {
    pc: 0,
    boss: 0,
    heroic: 1,
    grunt: 2,
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Tie-break rank for initiative ordering. A participant that wins ties
 * (Fooker's Alacrity) outranks every unit tier; equal ranks fall through to
 * stable input order ("they may decide amongst themselves").
 */
export function lyrianInitiativeTieBreakRank(
    unitTier?: LyrianUnitTier,
    winsInitiativeTies?: boolean
): number {
    if (winsInitiativeTies) return -1;
    return LYRIAN_INITIATIVE_TIE_BREAK_RANK[unitTier ?? 'pc'] ?? LYRIAN_INITIATIVE_TIE_BREAK_RANK.pc;
}

/** Initiative-ordered comparison: high -> low, then tie-break rank. */
export interface LyrianInitiativeOrderEntry {
    initiative?: number;
    unitTier?: LyrianUnitTier;
    winsInitiativeTies?: boolean;
}

/**
 * "Everyone's initiative is then ranked from high to low" with the canon
 * tie-breaks. Array.sort is stable, so equal ranks keep input order — that
 * is how "player characters or enemy bosses ... decide amongst themselves"
 * is encoded (the GM's input order is the decision).
 */
export function compareLyrianParticipants(
    a: LyrianInitiativeOrderEntry,
    b: LyrianInitiativeOrderEntry
): number {
    return (b.initiative ?? 0) - (a.initiative ?? 0)
        || lyrianInitiativeTieBreakRank(a.unitTier, a.winsInitiativeTies)
            - lyrianInitiativeTieBreakRank(b.unitTier, b.winsInitiativeTies);
}

/**
 * The Lyrian initiative bonus. With main stats, P3.2 derived stats own the
 * formula: "Initiative: Your initiative is equal to your Agility" reduced by
 * armor (max(0, Agility - armorInitPenalty)). Starvation (H2-20) reduces
 * every stat — and with it the bonus. Module statblocks and legacy callers
 * carry the bonus directly; the floor keeps "Initiative cannot go below 0"
 * honest.
 */
export function lyrianInitiativeBonus(p: {
    initiativeBonus?: number;
    mainStats?: LyrianMainStats;
    armorInitPenalty?: number;
    unitTier?: LyrianUnitTier;
    /** H2-20: starvation levels — each level is -1 to every stat, so the
     *  Agility-based initiative drops with them (RB L1522 stat rules). */
    starvationLevel?: number;
}): number {
    if (p.mainStats) {
        return computeLyrianDerivedStats({
            power: p.mainStats.power,
            focus: p.mainStats.focus,
            agility: p.mainStats.agility,
            toughness: p.mainStats.toughness,
            unitTier: p.unitTier ?? 'pc',
            armorInitPenalty: p.armorInitPenalty ?? 0,
            starvationLevel: p.starvationLevel ?? 0
        }).initiativeBonus;
    }
    return Math.max(0, p.initiativeBonus ?? 0);
}

/**
 * Ruleset detection: an encounter runs Lyrian when any participant carries
 * any declared Lyrian participant-state field (unitTier/mainStats/AP/RP/...),
 * unless startEncounter is given an explicit mode. Detection must run on the
 * RAW input — lyrianParticipantDefaults() materializes unitTier on everyone.
 */
export function detectLyrianRuleset(participants: ReadonlyArray<object>): 'lyrian' | 'legacy' {
    const lyrian = participants.some(p => {
        const rec = p as Record<string, unknown>;
        return LYRIAN_PARTICIPANT_STATE_KEYS.some(key => rec[key] !== undefined);
    });
    return lyrian ? 'lyrian' : 'legacy';
}

/**
 * Ruleset detection for PERSISTED tokens (EncounterRepository.loadState).
 *
 * lyrianParticipantDefaults() stamps unitTier 'pc' + AP/RP/mana/trackers on
 * every row at creation, so a row persisted from a legacy-created encounter
 * carries Lyrian keys even though the encounter ran legacy (1d20, LAIR).
 * Only evidence beyond the materialized defaults counts: tool-supplied
 * mainStats, a non-default unitTier, or an engine-computed Lyrian flag
 * (isSurprised / winsInitiativeTies / a non-zero armorInitPenalty).
 */
export function detectPersistedLyrianRuleset(participants: ReadonlyArray<object>): 'lyrian' | 'legacy' {
    const lyrian = participants.some(p => {
        const rec = p as Record<string, unknown>;
        return rec.mainStats !== undefined
            || (rec.unitTier !== undefined && rec.unitTier !== 'pc')
            || rec.isSurprised === true
            || rec.winsInitiativeTies === true
            || (typeof rec.armorInitPenalty === 'number' && rec.armorInitPenalty !== 0);
    });
    return lyrian ? 'lyrian' : 'legacy';
}

// ---------------------------------------------------------------------------
// Encounter Start phase types (engine state + API)
// ---------------------------------------------------------------------------

/**
 * One Encounter Start action/ability declaration. "Each character can only
 * use one Encounter Start ability and Encounter Start abilities may only be
 * used at this point of the encounter."
 *
 * - delay: "You may lower your initiative to any number between 0 and your
 *   initiative" — re-slots the turn order.
 * - unsheathe: "You may draw up to two weapons, shields and/or other items"
 *   — readied; recorded on the declaration ledger.
 * - ability: class/module Encounter Start ability (e.g. Fort Caen's
 *   "Stratagem: Lightning"). Mechanical deltas are caller-declared (P7.3
 *   pattern: the caller describes, the engine validates): initiativeDelta
 *   applies to targetIds (default: self), grantMovement refreshes movement
 *   to the Lyrian speed ("may immediately move up to their Speed").
 */
export type LyrianEncounterStartAction =
    | { type: 'delay'; initiative: number }
    | { type: 'unsheathe'; items?: string[] }
    | { type: 'ability'; name: string; initiativeDelta?: number; targetIds?: string[]; grantMovement?: boolean };

/** A character's Encounter Start declaration (one per character). */
export interface LyrianEncounterStartDeclaration {
    participantId: string;
    action: LyrianEncounterStartAction;
}

/** Result of useEncounterStartAction — full transparency, engine convention. */
export interface LyrianEncounterStartResult {
    ok: boolean;
    error?: string;
    participantId?: string;
    action?: LyrianEncounterStartAction;
    /** Initiative after a Delay / ability initiativeDelta. */
    initiative?: number;
    /** Turn order after the re-slot. */
    turnOrder?: string[];
    /** Initiative-ordered declarers — the conflict resolution order. */
    encounterStartOrder?: string[];
    breakdown: string[];
}