import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { isProModel } from '../../schema/agent.js';
import { resolveRuntimeConfigUrl } from '../../content/runtime-config.js';

export const ReasoningEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh']);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const CompetencySourceSchema = z.enum(['stat_derived', 'override']);
export type CompetencySource = z.infer<typeof CompetencySourceSchema>;

export const CompetencyOverrideSchema = z.object({
    model: z.string().min(1).optional(),
    reasoningEffort: ReasoningEffortSchema.nullable().optional()
});
export type CompetencyOverride = z.infer<typeof CompetencyOverrideSchema>;

/**
 * Lyrian Reason ladder (ADR-006 / P12.2). Reason is a sub stat created from
 * the canon array [5,4,3,2,1] and grows via Secondary Stat Training
 * breakthroughs (+1 each, stackable) — so the ladder spans Reason 0..12
 * instead of the legacy 5e INT range 1..20. Rows must be contiguous from 0.
 */
export const LADDER_MAX_REASON = 12;

const CompetencyLadderEntrySchema = z.object({
    reason: z.number().int().min(0).max(LADDER_MAX_REASON),
    tier: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: ReasoningEffortSchema.nullable()
});
export type CompetencyLadderEntry = z.infer<typeof CompetencyLadderEntrySchema>;

// ─── Spirit Core tier modifier ────────────────────────────────────────────
// Rulebook: Spirit Core = total EXP spent. Canon milestones: 5k raises the
// skill cap (+5 points), 10k is the Skybound tier. Each tier above base
// shifts effective Reason up by one rung per step.
export const SPIRIT_CORE_ASCENDANT_THRESHOLD = 5000;
export const SPIRIT_CORE_SKYBOUND_THRESHOLD = 10000;

export const SpiritCoreTierSchema = z.enum(['base', 'ascendant', 'skybound']);
export type SpiritCoreTier = z.infer<typeof SpiritCoreTierSchema>;

const SPIRIT_CORE_TIER_BONUS: Record<SpiritCoreTier, number> = {
    base: 0,
    ascendant: 1,
    skybound: 2
};

export function spiritCoreTier(spiritCore: number): SpiritCoreTier {
    if (!Number.isFinite(spiritCore)) return 'base';
    if (spiritCore >= SPIRIT_CORE_SKYBOUND_THRESHOLD) return 'skybound';
    if (spiritCore >= SPIRIT_CORE_ASCENDANT_THRESHOLD) return 'ascendant';
    return 'base';
}

export interface ResolvedCompetency extends CompetencyLadderEntry {
    /** Effective Reason: base Reason + Spirit Core tier bonus, clamped to the ladder top. */
    reason: number;
    spiritCoreTier: SpiritCoreTier;
    source: CompetencySource;
}

const LADDER_PATH = fileURLToPath(resolveRuntimeConfigUrl('competency-ladder.json', import.meta.url));

function assertNoProModel(model: string): void {
    if (isProModel(model)) {
        throw new Error(`Competency model "${model}" violates the no-pro-model rule`);
    }
}

function validateLadder(ladder: CompetencyLadderEntry[]): CompetencyLadderEntry[] {
    if (ladder.length !== LADDER_MAX_REASON + 1) {
        throw new Error(`Competency ladder must contain ${LADDER_MAX_REASON + 1} rows, found ${ladder.length}`);
    }

    for (let index = 0; index < ladder.length; index++) {
        const expectedReason = index;
        const entry = ladder[index];
        if (entry.reason !== expectedReason) {
            throw new Error(`Competency ladder row ${index} must map Reason ${expectedReason}`);
        }
        assertNoProModel(entry.model);
    }

    return ladder;
}

/** The shipped ladder, read once. It is a config file that changes only with a deploy. */
let defaultLadder: CompetencyLadderEntry[] | null = null;

export function loadCompetencyLadder(path = LADDER_PATH): CompetencyLadderEntry[] {
    // Every agent invoke resolves a competency; reading and validating the
    // file each time was a synchronous disk read per NPC turn.
    if (path === LADDER_PATH && defaultLadder) return defaultLadder;

    const raw = readFileSync(path, 'utf8');
    const parsed = z.array(CompetencyLadderEntrySchema).parse(JSON.parse(raw));
    const ladder = validateLadder(parsed);
    if (path === LADDER_PATH) defaultLadder = ladder;
    return ladder;
}

function clampReason(reasonStat: number): number {
    if (!Number.isFinite(reasonStat)) return 0;
    return Math.min(LADDER_MAX_REASON, Math.max(0, Math.trunc(reasonStat)));
}

export function resolveCompetency(
    reasonStat: number,
    override?: CompetencyOverride | null,
    spiritCore = 0
): ResolvedCompetency {
    const baseReason = clampReason(reasonStat);
    const tier = spiritCoreTier(spiritCore);
    const reason = Math.min(LADDER_MAX_REASON, baseReason + SPIRIT_CORE_TIER_BONUS[tier]);
    const entry = loadCompetencyLadder()[reason];
    const hasOverride = override !== null && override !== undefined
        && (override.model !== undefined || override.reasoningEffort !== undefined);

    const model = override?.model ?? entry.model;
    assertNoProModel(model);

    return {
        ...entry,
        reason,
        spiritCoreTier: tier,
        model,
        reasoningEffort: override?.reasoningEffort !== undefined
            ? override.reasoningEffort
            : entry.reasoningEffort,
        source: hasOverride ? 'override' : 'stat_derived'
    };
}

/** A character (PC or NPC) as the competency resolver sees it. */
export interface CompetencySubject {
    subStats?: { reason?: number } | null;
    /** @deprecated 5e INT — read only while subStats is absent. Remove in Phase 12.4. */
    stats?: { int?: number } | null;
    spiritCore?: number | null;
}

/**
 * Resolve competency from a character: Lyrian subStats.reason is primary.
 * The legacy 5e stats.int fallback fires only when subStats is absent, so
 * unmigrated fixtures keep working. @deprecated Remove in Phase 12.4.
 */
export function resolveCharacterCompetency(
    subject: CompetencySubject,
    override?: CompetencyOverride | null
): ResolvedCompetency {
    const reason = subject.subStats?.reason ?? subject.stats?.int ?? 0;
    return resolveCompetency(reason, override, subject.spiritCore ?? 0);
}