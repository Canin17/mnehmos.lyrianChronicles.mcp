/**
 * P5.5: Social Hearing Mechanics — Stealth vs. Perception on Lyrian skills.
 *
 * Implements Lyrian Chronicles v0.13.3 opposed checks for eavesdropping
 * detection and stealthy party travel:
 * - Speaker rolls Stealth: d20 + Cunning + Stealth points + highest matching
 *   expertise (P5.1 resolver).
 * - Listener rolls Perception against the speaker's total as the DC:
 *   d20 + Awareness + Perception points + highest matching expertise +
 *   environment modifier.
 * - If the listener's total meets or exceeds the speaker's total (and the
 *   check is not auto-failed), they hear the conversation.
 *
 * Canon (rulebook-0.13.3.md):
 * - "How To Use Skills": "d20 + (Affiliated Sub Stat) + (Main Skill) +
 *   (Expertise)" — "Only 1 (the highest) expertise applies per roll." —
 *   "If the roll meets or exceeds the challenge rating then the challenge is
 *   cleared." Stealth is Cunning-affiliated, Perception Awareness-affiliated.
 * - "Traveling Stealthily": "everyone rolls a stealth check. Then, you take
 *   the average of the highest and lowest check and use that as your group's
 *   stealth." — "For NPC's, it's recommended to just use 10 + Perception
 *   bonus or only roll the highest perception bonus." — "If no perception
 *   check beats the other party's stealth, they are surprised."
 * - General rules: "Unless stated otherwise, always round down."
 * - Astra corruption stage 3: "Character automatically fails all perception
 *   checks"; starvation -1/level to the sub stat, floored at 0 (both via the
 *   P5.1 resolver).
 *
 * Legacy 5e transition (kept at P12.4: subStats-less characters still resolve through it): characters without `subStats`
 * keep the old formula — Stealth = DEX mod + stealthBonus, Perception = WIS
 * mod + perceptionBonus — folded in as flat situational modifiers.
 */

import type { Character, NPC } from '../../schema/character.js';
import {
  resolveSkillCheck,
  type LyrianSkillCheckResult,
} from '../lyrian/skill-check.js';

export interface OpposedRollResult {
    // Speaker (trying to be stealthy)
    speakerRoll: number;           // Raw d20 roll
    speakerModifier: number;       // Cunning + Stealth + expertise (legacy: DEX mod + stealthBonus)
    speakerTotal: number;          // Roll + modifier

    // Listener (trying to perceive)
    listenerRoll: number;          // Raw d20 roll
    listenerModifier: number;      // Awareness + Perception + expertise + environment (legacy: WIS mod + perceptionBonus + environment)
    listenerTotal: number;         // Roll + modifier

    // Result
    success: boolean;              // Did listener hear it? (total >= speaker total, not auto-failed)
    margin: number;                // listenerTotal - speakerTotal
}

/**
 * Calculate ability modifier from ability score (D&D 5e formula)
 *
 * @param abilityScore - Ability score (1-30, typically 3-20)
 * @returns Modifier (-5 to +10 typically)
 */
export function getModifier(abilityScore: number): number {
    return Math.floor((abilityScore - 10) / 2);
}

/**
 * Determine environment modifier based on atmospherics
 *
 * @param atmospherics - Room atmospheric effects
 * @returns Modifier to apply to Perception checks
 */
export function getEnvironmentModifier(atmospherics: string[]): number {
    let modifier = 0;

    // SILENCE makes it easier to hear (no background noise)
    if (atmospherics.includes('SILENCE')) {
        modifier += 5;
    }

    // FOG doesn't affect hearing (visual only)
    // DARKNESS doesn't affect hearing
    // ANTIMAGIC doesn't affect natural hearing

    return modifier;
}

/**
 * Check if character is deafened (cannot hear)
 *
 * @param character - Character to check
 * @returns true if character cannot hear
 */
export function isDeafened(character: Character | NPC): boolean {
    return character.conditions?.some(c => c.name === 'DEAFENED') || false;
}

// ---------------------------------------------------------------------------
// P5.5 — Lyrian social skill checks
// ---------------------------------------------------------------------------

/** Roll options shared by the social checks (P5.1 resolver conventions). */
export interface SocialRollOptions {
    /** Deterministic RNG seed (seedrandom); ignored when rollD20 is given. */
    seed?: string;
    /** Injectable d20 roller (1-20) for reproducible tests; overrides seed. */
    rollD20?: () => number;
    /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
    random?: () => number;
}

export interface SocialSkillCheckOptions extends SocialRollOptions {
    /** Challenge rating the roll must meet or exceed. */
    dc: number;
    /** Flat situational modifiers (GM-granted bonuses/penalties). */
    situationalModifiers?: number;
}

/**
 * Resolve one character's Stealth or Perception check (P5.5).
 *
 * Lyrian path (`subStats` present): the P5.1 resolver with the character's
 * skill points, expertises (highest-only), starvation and astra corruption.
 *
 * Legacy 5e path (no `subStats`; kept at P12.4: the resolver still folds it in): Stealth = DEX mod +
 * stealthBonus, Perception = WIS mod + perceptionBonus, folded into flat
 * situational modifiers.
 */
export function resolveSocialSkillCheck(
    character: Character | NPC,
    skill: 'stealth' | 'perception',
    options: SocialSkillCheckOptions
): LyrianSkillCheckResult {
    if (character.subStats) {
        return resolveSkillCheck({
            skill,
            skillPoints: character.skills?.[skill] ?? 0,
            subStats: character.subStats,
            expertises: character.expertises,
            starvationLevel: character.starvationLevel,
            astraCorruptionLevel: character.astraCorruptionLevel,
            dc: options.dc,
            situationalModifiers: options.situationalModifiers,
            seed: options.seed,
            rollD20: options.rollD20,
            random: options.random,
        });
    }

    const legacyModifier = skill === 'stealth'
        ? getModifier(character.stats?.dex ?? 0) + (character.stealthBonus ?? 0)
        : getModifier(character.stats?.wis ?? 0) + (character.perceptionBonus ?? 0);

    return resolveSkillCheck({
        skill,
        skillPoints: 0,
        starvationLevel: character.starvationLevel,
        astraCorruptionLevel: character.astraCorruptionLevel,
        dc: options.dc,
        situationalModifiers: (options.situationalModifiers ?? 0) + legacyModifier,
        seed: options.seed,
        rollD20: options.rollD20,
        random: options.random,
    });
}

/**
 * Perform a Stealth vs Perception opposed roll
 *
 * Speaker tries to hide their conversation (Stealth check).
 * Listener tries to overhear (Perception check against the speaker's total
 * as the challenge rating).
 *
 * @param speaker - Character attempting stealth
 * @param listener - Character attempting perception
 * @param environmentModifier - Optional modifier from environment (e.g., +5 for SILENCE)
 * @param options - Seed / d20 roller injection (P5.5)
 * @returns Detailed result of the opposed roll
 */
export function rollStealthVsPerception(
    speaker: Character | NPC,
    listener: Character | NPC,
    environmentModifier: number = 0,
    options: SocialRollOptions = {}
): OpposedRollResult {
    // Speaker's Stealth check — its total becomes the listener's DC.
    const speakerCheck = resolveSocialSkillCheck(speaker, 'stealth', {
        dc: 0,
        seed: options.seed ? `${options.seed}:speaker` : undefined,
        rollD20: options.rollD20,
        random: options.random,
    });

    // Listener's Perception check against the speaker's total.
    const listenerCheck = resolveSocialSkillCheck(listener, 'perception', {
        dc: speakerCheck.total,
        situationalModifiers: environmentModifier,
        seed: options.seed ? `${options.seed}:listener` : undefined,
        rollD20: options.rollD20,
        random: options.random,
    });

    return {
        speakerRoll: speakerCheck.roll,
        speakerModifier: speakerCheck.total - speakerCheck.roll,
        speakerTotal: speakerCheck.total,
        listenerRoll: listenerCheck.roll,
        listenerModifier: listenerCheck.total - listenerCheck.roll,
        listenerTotal: listenerCheck.total,
        success: listenerCheck.success,
        margin: listenerCheck.margin
    };
}

/**
 * Passive Perception — rulebook "Traveling Stealthily": "For NPC's, it's
 * recommended to just use 10 + Perception bonus". The bonus is the
 * character's full non-d20 Perception modifier (Awareness + Perception
 * points + highest matching expertise, starvation-floored); legacy 5e
 * characters fall back to 10 + WIS mod + perceptionBonus.
 */
export function getNpcPassivePerception(character: Character | NPC): number {
    // A zero roll reduces the resolver to the pure modifier total.
    return 10 + resolveSocialSkillCheck(character, 'perception', {
        dc: 0,
        rollD20: () => 0,
    }).total;
}

/**
 * Batch process opposed rolls for multiple listeners
 *
 * Optimized for scenarios where one speaker is heard by many listeners
 *
 * @param speaker - The character speaking
 * @param listeners - Array of characters trying to hear
 * @param environmentModifier - Modifier from environment
 * @param options - Seed / d20 roller injection (P5.5)
 * @returns Map of listenerId -> OpposedRollResult
 */
export function batchRollStealthVsPerception(
    speaker: Character | NPC,
    listeners: Array<Character | NPC>,
    environmentModifier: number = 0,
    options: SocialRollOptions = {}
): Map<string, OpposedRollResult> {
    const results = new Map<string, OpposedRollResult>();

    for (const listener of listeners) {
        // Skip deafened listeners
        if (isDeafened(listener)) {
            continue;
        }

        const result = rollStealthVsPerception(speaker, listener, environmentModifier, options);
        results.set(listener.id, result);
    }

    return results;
}

// ---------------------------------------------------------------------------
// P5.5 — Party Stealth ("Traveling Stealthily")
// ---------------------------------------------------------------------------

export interface PartyStealthMemberResult {
    characterId: string;
    check: LyrianSkillCheckResult;
}

export interface PartyStealthObserverResult {
    characterId: string;
    /** True when the observer is an NPC using passive perception (10 + Perception bonus). */
    passive: boolean;
    perceptionTotal: number;
    /** perceptionTotal meets or exceeds the party's stealth. */
    spotted: boolean;
}

export interface PartyStealthResult {
    members: PartyStealthMemberResult[];
    /** "the average of the highest and lowest check", rounded down. */
    partyStealth: number;
    observers: PartyStealthObserverResult[];
    /** "If no perception check beats the other party's stealth, they are surprised." */
    surprised: boolean;
}

/**
 * Resolve a stealthily traveling party (P5.5, rulebook "Traveling
 * Stealthily"): every member rolls a Stealth check; the group's stealth is
 * the average of the highest and lowest check, rounded down ("Unless stated
 * otherwise, always round down"). Each observer then tries to spot the
 * party: NPCs use the recommended passive perception (10 + Perception
 * bonus), PCs roll Perception against the party's stealth as the DC.
 */
export function resolvePartyStealthCheck(
    party: Array<Character | NPC>,
    observers: Array<Character | NPC> = [],
    options: SocialRollOptions = {}
): PartyStealthResult {
    const members: PartyStealthMemberResult[] = party.map((member, index) => ({
        characterId: member.id,
        check: resolveSocialSkillCheck(member, 'stealth', {
            dc: 0,
            seed: options.seed ? `${options.seed}:stealth:${index}` : undefined,
            rollD20: options.rollD20,
            random: options.random,
        }),
    }));

    const totals = members.map((member) => member.check.total);
    const partyStealth = totals.length === 0
        ? 0
        : Math.floor((Math.max(...totals) + Math.min(...totals)) / 2);

    const observerResults: PartyStealthObserverResult[] = observers.map((observer, index) => {
        // "For NPC's, it's recommended to just use 10 + Perception bonus".
        if (observer.characterType !== 'pc') {
            const perceptionTotal = getNpcPassivePerception(observer);
            return {
                characterId: observer.id,
                passive: true,
                perceptionTotal,
                spotted: perceptionTotal >= partyStealth,
            };
        }

        const check = resolveSocialSkillCheck(observer, 'perception', {
            dc: partyStealth,
            seed: options.seed ? `${options.seed}:perception:${index}` : undefined,
            rollD20: options.rollD20,
            random: options.random,
        });
        return {
            characterId: observer.id,
            passive: false,
            perceptionTotal: check.total,
            spotted: check.success,
        };
    });

    return {
        members,
        partyStealth,
        observers: observerResults,
        surprised: observerResults.length > 0 && !observerResults.some((observer) => observer.spotted),
    };
}