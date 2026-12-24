/**
 * PHASE-2: Social Hearing Mechanics - Hearing Range Engine
 *
 * Calculates how far sound travels based on:
 * - Volume (WHISPER, TALK, SHOUT)
 * - Environment/Biome (urban tavern vs quiet forest)
 * - Atmospheric effects (SILENCE, etc.)
 *
 * P5.5 adds the eavesdropping check: a Perception check (rulebook:
 * "Perception: ... even when not paying full attention. Examples of
 * expertise: Urban, Forest, Snow, Hearing.") against a DC derived from how
 * clearly the sound should be heard, resolved through the Lyrian skill
 * resolver (P5.1) with the legacy 5e WIS-mod fallback — kept at P12.4: subStats-less characters still resolve through it.
 */

import type { BiomeType, Atmospheric } from '../../schema/spatial.js';
import type { Character, NPC } from '../../schema/character.js';
import { getEnvironmentModifier, resolveSocialSkillCheck } from './stealth-perception.js';
import { LYRIAN_RANK_DC } from '../lyrian/skill-check.js';
import type { LyrianSkillCheckResult } from '../lyrian/skill-check.js';

export type VolumeLevel = 'WHISPER' | 'TALK' | 'SHOUT';

export interface HearingRangeConfig {
    volume: VolumeLevel;
    biomeContext: BiomeType;
    atmospherics: Atmospheric[];
}

/**
 * Base hearing ranges by environment (in feet)
 *
 * Design philosophy:
 * - Urban = noisy (taverns, markets) → shorter ranges
 * - Forest/Mountain = quiet → longer ranges
 * - Divine/Arcane = magical acoustics → moderate ranges
 * - Dungeon = echo chambers → moderate ranges
 */
const BASE_HEARING_RANGES: Record<BiomeType, { WHISPER: number; TALK: number; SHOUT: number }> = {
    // Noisy environments
    urban: {
        WHISPER: 5,    // Crowded tavern, market chatter
        TALK: 15,      // Need to speak up
        SHOUT: 40      // Cuts through noise
    },

    // Quiet natural environments
    forest: {
        WHISPER: 10,   // Birds, wind, but mostly quiet
        TALK: 60,      // Sound carries well
        SHOUT: 300     // Echo through trees
    },
    mountain: {
        WHISPER: 15,   // Thin air, less interference
        TALK: 100,     // Wide open spaces
        SHOUT: 500     // Mountain echo
    },
    coastal: {
        WHISPER: 5,    // Crashing waves drown it out
        TALK: 30,      // Have to compete with ocean
        SHOUT: 150     // Carries over water
    },

    // Underground/enclosed
    dungeon: {
        WHISPER: 10,   // Stone echoes whispers
        TALK: 40,      // Moderate echo
        SHOUT: 120     // Loud echo down corridors
    },
    cavern: {
        WHISPER: 15,   // Huge echo chamber
        TALK: 80,      // Sound bounces everywhere
        SHOUT: 400     // Massive echo
    },

    // Magical environments
    divine: {
        WHISPER: 10,   // Sacred silence
        TALK: 50,      // Reverent acoustics
        SHOUT: 200     // Booming temple voice
    },
    arcane: {
        WHISPER: 8,    // Magic dampens sound slightly
        TALK: 40,      // Unpredictable acoustics
        SHOUT: 180     // Magical amplification
    }
};

/**
 * Calculate how far sound travels in feet
 *
 * @param config - Volume, biome, and atmospheric conditions
 * @returns Distance in feet that sound can be heard
 */
export function calculateHearingRadius(config: HearingRangeConfig): number {
    // Start with base range for biome + volume
    let range = BASE_HEARING_RANGES[config.biomeContext][config.volume];

    // Apply atmospheric modifiers
    if (config.atmospherics.includes('SILENCE')) {
        // SILENCE reduces all hearing ranges by 50%
        range = Math.floor(range * 0.5);
    }

    // DARKNESS doesn't affect hearing (sound still works in dark)
    // FOG might muffle sound slightly, but we'll leave this for future expansion
    // ANTIMAGIC doesn't affect natural hearing
    // MAGICAL could amplify (but we keep it neutral for now)

    return range;
}

/**
 * Determine if a listener can hear based on distance
 *
 * @param distance - Distance between speaker and listener in feet
 * @param hearingRadius - Maximum hearing range calculated above
 * @returns true if within hearing range
 */
export function canHearAtDistance(distance: number, hearingRadius: number): boolean {
    return distance <= hearingRadius;
}

/**
 * Calculate distance penalty for adjacent rooms
 *
 * Sound travels through walls/doors, but with degradation:
 * - SHOUT can be heard in adjacent rooms (muffled)
 * - TALK can sometimes be heard (requires good perception)
 * - WHISPER never penetrates walls
 *
 * @param volume - Volume level of speech
 * @returns Distance penalty in feet (added to actual distance)
 */
export function getAdjacentRoomPenalty(volume: VolumeLevel): number {
    switch (volume) {
        case 'WHISPER':
            return 999; // Effectively blocks whispers
        case 'TALK':
            return 30;  // Adds 30ft effective distance
        case 'SHOUT':
            return 10;  // Shouts penetrate walls better
    }
}

/**
 * Get a description of hearing quality based on distance
 *
 * Used for flavor text in conversation memories
 */
export function getHearingQuality(distance: number, hearingRadius: number): string {
    const ratio = distance / hearingRadius;

    if (ratio <= 0.25) {
        return 'clearly';
    } else if (ratio <= 0.5) {
        return 'distinctly';
    } else if (ratio <= 0.75) {
        return 'faintly';
    } else {
        return 'barely';
    }
}

// ---------------------------------------------------------------------------
// P5.5 — Eavesdropping check (Lyrian Awareness + Perception)
// ---------------------------------------------------------------------------

/**
 * Challenge rating for an eavesdropping check, mapped from the existing
 * hearing-quality bands onto the canon rank list (rulebook: "10 = Initiate
 * Task ... 15 = Professional Task ... 20 = Expert Task ... 25 = Specialist
 * Task"). shortcut: engine convention, not canon text — the GM may override
 * via `dc`; upgrade if the wiki gains an explicit hearing DC table.
 */
export function getHearingDC(distance: number, hearingRadius: number): number {
    const ratio = distance / hearingRadius;

    if (ratio <= 0.25) {
        return LYRIAN_RANK_DC.initiate;      // clearly
    } else if (ratio <= 0.5) {
        return LYRIAN_RANK_DC.professional;  // distinctly
    } else if (ratio <= 0.75) {
        return LYRIAN_RANK_DC.expert;        // faintly
    } else {
        return LYRIAN_RANK_DC.specialist;    // barely
    }
}

export interface EavesdroppingCheckConfig extends HearingRangeConfig {
    /** The listener trying to hear the conversation. */
    listener: Character | NPC;
    /** Distance in feet between listener and speaker. */
    distance: number;
    /** GM-set challenge rating; defaults to getHearingDC(distance, radius). */
    dc?: number;
    /** Extra flat modifiers stacked on the SILENCE environment bonus. */
    situationalModifiers?: number;
    /** Deterministic RNG seed (seedrandom); ignored when rollD20 is given. */
    seed?: string;
    /** Injectable d20 roller (1-20) for reproducible tests; overrides seed. */
    rollD20?: () => number;
    /** Injectable raw [0,1) roller (CombatRNG shape); beats seed. */
    random?: () => number;
}

export interface EavesdroppingCheckResult {
    hearingRadius: number;
    dc: number;
    quality: string;
    /** The full Perception check breakdown (P5.1 resolver). */
    check: LyrianSkillCheckResult;
    /** True when the check meets or exceeds the DC (and is not auto-failed). */
    heard: boolean;
}

/**
 * Resolve whether a listener eavesdrops on a conversation (P5.5).
 *
 * The listener rolls a Perception check (Lyrian: Awareness + Perception
 * points + highest matching expertise — "Hearing" is a canon Perception
 * expertise topic; legacy 5e: WIS mod + perceptionBonus) against the DC
 * derived from the hearing quality at that distance. The SILENCE
 * environment bonus (+5, via getEnvironmentModifier) is applied to the
 * check automatically.
 */
export function resolveEavesdroppingCheck(config: EavesdroppingCheckConfig): EavesdroppingCheckResult {
    const hearingRadius = calculateHearingRadius(config);
    const dc = config.dc ?? getHearingDC(config.distance, hearingRadius);

    const check = resolveSocialSkillCheck(config.listener, 'perception', {
        dc,
        situationalModifiers: (config.situationalModifiers ?? 0) + getEnvironmentModifier(config.atmospherics),
        seed: config.seed,
        rollD20: config.rollD20,
        random: config.random,
    });

    return {
        hearingRadius,
        dc,
        quality: getHearingQuality(config.distance, hearingRadius),
        check,
        heard: check.success,
    };
}
