/**
 * LYRIAN CHRONICLES v0.13.3 — COMBAT STAT ASSESSMENT & DISCLOSURE ENGINE
 *
 * Canon rules (rulebook-0.13.3.md + lyrian-v0.13.3-runtime.json):
 * Enemy/NPC stats (exact HP, health bars, RP, Mana, damage weaknesses/strengths,
 * unit tier, defenses) are hidden from players by default until revealed by a
 * specific Lyrian assessment ability, item, or GM override:
 *
 * - Aurasense (0 AP, 120ft): reveals unitTier (Boss/Heroic/Grunt); Presence
 *   Concealment always reads as non-heroic.
 * - Status Assessment (0 AP, Sight, [analyze, quick, stealth]): reveals approx
 *   HP% (enables health bar) + destructible parts until end of combat.
 * - Status Assessment II (0 AP, Sight, [analyze, quick, stealth]) / Eagle Potion:
 *   Status Assessment + current damage type weaknesses & strengths.
 * - Status Assessment III (0 AP, Sight, [analyze, stealth]): Status Assessment II
 *   + approx RP% (enables RP bar) until end of combat.
 * - Lifebeat Sense (1 AP, 1 Mana, 30ft, [expose, analyze]): reveals approx HP%
 *   until end of combat AND afflicts Expose 1 (crit threshold -1 until crit).
 * - Death Perception (0 AP, 1 Mana, Sight, [mystic-eye]): reveals approx HP% of
 *   all living units currently in sight until end of combat.
 * - Mana Sight (0 AP, Sight, [quick]): reveals approx Mana% (enables mana bar)
 *   until end of combat.
 * - Spiritual Reading (0 AP, 1 Mana, 120ft, [analyze]): reveals relative strength
 *   / Spirit Core (detects Presence Concealment without accurate reading) AND
 *   Mana% until end of encounter.
 * - Mystic Eyes of Life Perception (0 AP, 2 Mana, Self, 30ft, [mystic-eye]):
 *   detects enemies in 30ft radius + reveals their approx HP% and Mana%.
 * - Scent of Blood (0 AP, 120ft, [quick]): reveals which targets in 120ft have
 *   below half (< 50%) max HP — explicitly does NOT reveal HP percentage.
 */

import type { LyrianAssessedInfo } from '../../schema/encounter.js';

export type AssessmentTargetingMode =
    | 'single_enemy'
    | 'all_living_sight'
    | 'enemies_radius'
    | 'targets_radius';

export interface LyrianAssessmentRevealFlags {
    hp?: boolean;
    rp?: boolean;
    mana?: boolean;
    weaknesses?: boolean;
    unitTier?: boolean;
    destructibleParts?: boolean;
}

export interface LyrianAssessmentAbilitySpec {
    slug: string;
    name: string;
    targeting: AssessmentTargetingMode;
    maxRangeFt?: number;
    reveals: LyrianAssessmentRevealFlags;
    /** Inflicts Expose X on assessed targets (Lifebeat Sense: Expose 1). */
    inflictsExpose?: number;
    /** Automatically detects Hiding enemies in radius (Mystic Eyes of Life Perception). */
    detectsHidden?: boolean;
    /** Checks strictly `< 50%` HP without revealing HP% (Scent of Blood). */
    bloodiedCheckOnly?: boolean;
    /** Reads relative strength / Spirit Core while respecting Presence Concealment. */
    checksSpiritCore?: boolean;
}

const ASSESSMENT_SPECS: Record<string, LyrianAssessmentAbilitySpec> = {
    'status-assessment': {
        slug: 'status-assessment',
        name: 'Status Assessment',
        targeting: 'single_enemy',
        reveals: { hp: true, destructibleParts: true }
    },
    'status-assessment-ii': {
        slug: 'status-assessment-ii',
        name: 'Status Assessment II',
        targeting: 'single_enemy',
        reveals: { hp: true, weaknesses: true, destructibleParts: true }
    },
    'status-assessment-iii': {
        slug: 'status-assessment-iii',
        name: 'Status Assessment III',
        targeting: 'single_enemy',
        reveals: { hp: true, rp: true, weaknesses: true, destructibleParts: true }
    },
    'lifebeat-sense': {
        slug: 'lifebeat-sense',
        name: 'Lifebeat Sense',
        targeting: 'single_enemy',
        maxRangeFt: 30,
        reveals: { hp: true },
        inflictsExpose: 1
    },
    'death-perception': {
        slug: 'death-perception',
        name: 'Death Perception',
        targeting: 'all_living_sight',
        reveals: { hp: true }
    },
    'mana-sight': {
        slug: 'mana-sight',
        name: 'Mana Sight',
        targeting: 'single_enemy',
        reveals: { mana: true }
    },
    'spiritual-reading': {
        slug: 'spiritual-reading',
        name: 'Spiritual Reading',
        targeting: 'single_enemy',
        maxRangeFt: 120,
        reveals: { mana: true, unitTier: true },
        checksSpiritCore: true
    },
    'mystic-eyes-of-life-perception': {
        slug: 'mystic-eyes-of-life-perception',
        name: 'Mystic Eyes of Life Perception',
        targeting: 'enemies_radius',
        maxRangeFt: 30,
        reveals: { hp: true, mana: true },
        detectsHidden: true
    },
    'scent-of-blood': {
        slug: 'scent-of-blood',
        name: 'Scent of Blood',
        targeting: 'targets_radius',
        maxRangeFt: 120,
        reveals: {},
        bloodiedCheckOnly: true
    }
};

export const LYRIAN_ASSESSMENT_ABILITY_SLUGS = Object.keys(ASSESSMENT_SPECS);

/**
 * Look up the assessment spec for a catalog ability slug or display name.
 * Also recognizes key-ability aliases (e.g. `superior_assessment` -> Status Assessment III).
 */
export function getAssessmentAbilitySpec(slugOrName: string | undefined): LyrianAssessmentAbilitySpec | undefined {
    if (!slugOrName) return undefined;
    const normalized = slugOrName
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, '-');
    if (normalized === 'superior-assessment') {
        return ASSESSMENT_SPECS['status-assessment-iii'];
    }
    return ASSESSMENT_SPECS[normalized];
}

/** Clamped [0, 1] resource ratio for health / RP / mana bars. */
export function computeResourceRatio(current: number, max: number): number {
    if (max <= 0) return current > 0 ? 1 : 0;
    return Math.max(0, Math.min(1, current / max));
}

/** Clamped integer 0..100 percentage for approximate bar readouts. */
export function computeResourcePercent(current: number, max: number): number {
    return Math.round(computeResourceRatio(current, max) * 100);
}

/**
 * Monotonically merge newly revealed assessment layers onto a participant's
 * `assessedInfo` (never erases already-revealed layers; deduplicates sources).
 */
export function mergeAssessedInfo(
    existing: LyrianAssessedInfo | undefined,
    patch: LyrianAssessmentRevealFlags,
    source?: string
): LyrianAssessedInfo {
    const next: LyrianAssessedInfo = { ...(existing ?? {}) };
    if (patch.hp) next.hp = true;
    if (patch.rp) next.rp = true;
    if (patch.mana) next.mana = true;
    if (patch.weaknesses) next.weaknesses = true;
    if (patch.unitTier) next.unitTier = true;
    if (patch.destructibleParts) next.destructibleParts = true;
    if (source) {
        const sources = new Set(next.sources ?? []);
        sources.add(source);
        next.sources = Array.from(sources);
    }
    return next;
}

/** Returns true if ANY assessment layer has been unlocked on the participant. */
export function hasAnyAssessedInfo(info: LyrianAssessedInfo | undefined): boolean {
    if (!info) return false;
    return Boolean(
        info.hp ||
        info.rp ||
        info.mana ||
        info.weaknesses ||
        info.unitTier ||
        info.destructibleParts
    );
}

/**
 * Compare target aura / Spirit Core strength against the caster for Spiritual Reading:
 * "whether a creature is non-heroic, weaker than you, around the same as you,
 * stronger than you or much stronger than you."
 */
export function evaluateSpiritualReadingStrength(params: {
    actorSpiritCore?: number;
    targetSpiritCore?: number;
    targetUnitTier?: string;
    presenceConcealed?: boolean;
}): {
    reading: string;
    concealed: boolean;
    spiritCore?: number;
} {
    if (params.presenceConcealed) {
        return {
            reading: 'Spirit Core concealed (unable to get an accurate strength reading)',
            concealed: true
        };
    }
    if (params.targetUnitTier === 'grunt') {
        return {
            reading: 'Non-heroic (Grunt)',
            concealed: false,
            ...(params.targetSpiritCore !== undefined ? { spiritCore: params.targetSpiritCore } : {})
        };
    }
    if (params.actorSpiritCore !== undefined && params.targetSpiritCore !== undefined) {
        const diff = params.targetSpiritCore - params.actorSpiritCore;
        let band: string;
        if (diff >= 1000) band = 'Much stronger than you';
        else if (diff > 300) band = 'Stronger than you';
        else if (diff >= -300) band = 'Around the same as you';
        else band = 'Weaker than you';
        return {
            reading: band,
            concealed: false,
            spiritCore: params.targetSpiritCore
        };
    }
    if (params.targetUnitTier === 'boss') {
        return { reading: 'Much stronger than you (Boss)', concealed: false };
    }
    return { reading: 'Around the same as you (Heroic)', concealed: false };
}

/** Preset disclosure modes for `combat_manage` `reveal_stats` (GM / items like Eagle Potion). */
export const REVEAL_STATS_MODES = [
    'status_assessment',
    'status_assessment_ii',
    'status_assessment_iii',
    'eagle_potion',
    'lifebeat_sense',
    'mana_sight',
    'spiritual_reading',
    'aurasense',
    'full',
    'hide'
] as const;

export type RevealStatsMode = (typeof REVEAL_STATS_MODES)[number];

export function resolveRevealStatsMode(mode: RevealStatsMode): {
    revealStats?: boolean;
    clearAssessed?: boolean;
    patch?: LyrianAssessmentRevealFlags;
    source: string;
} {
    switch (mode) {
        case 'status_assessment':
            return { patch: { hp: true, destructibleParts: true }, source: 'Status Assessment' };
        case 'status_assessment_ii':
            return { patch: { hp: true, weaknesses: true, destructibleParts: true }, source: 'Status Assessment II' };
        case 'eagle_potion':
            return { patch: { hp: true, weaknesses: true, destructibleParts: true }, source: 'Eagle Potion' };
        case 'status_assessment_iii':
            return { patch: { hp: true, rp: true, weaknesses: true, destructibleParts: true }, source: 'Status Assessment III' };
        case 'lifebeat_sense':
            return { patch: { hp: true }, source: 'Lifebeat Sense' };
        case 'mana_sight':
            return { patch: { mana: true }, source: 'Mana Sight' };
        case 'spiritual_reading':
            return { patch: { mana: true, unitTier: true }, source: 'Spiritual Reading' };
        case 'aurasense':
            return { patch: { unitTier: true }, source: 'Aurasense' };
        case 'full':
            return { revealStats: true, source: 'GM Reveal' };
        case 'hide':
            return { revealStats: false, clearAssessed: true, source: 'GM Hide' };
    }
}
