import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
    resolveCompetency,
    resolveCharacterCompetency,
    type CompetencySubject,
    loadCompetencyLadder,
    spiritCoreTier,
    SPIRIT_CORE_ASCENDANT_THRESHOLD,
    SPIRIT_CORE_SKYBOUND_THRESHOLD
} from '../../../src/agent/runtime/competency';
import { isProModel } from '../../../src/schema/agent';

// P12.2: the ladder is calibrated on Lyrian subStats.reason (rulebook:
// creation sub-stat array [5,4,3,2,1]; grows via Secondary Stat Training
// breakthroughs and Spirit Core), NOT on the legacy 5e stats.int (~3-20).

describe('Lyrian Reason competency ladder', () => {
    it('loads the canonical Reason ladder from content config', () => {
        const ladder = loadCompetencyLadder();
        expect(ladder).toHaveLength(13);
        expect(ladder[0].reason).toBe(0);
        expect(ladder[12].reason).toBe(12);
        for (let index = 0; index < ladder.length; index++) {
            expect(ladder[index].reason).toBe(index);
            expect(ladder[index].tier.length).toBeGreaterThan(0);
            expect(ladder[index].model.length).toBeGreaterThan(0);
        }
    });

    it('maps every Reason rung 0..10+ to the canon tier, model and reasoning effort', () => {
        const expected = [
            [0, 'reasonless', 'babbage-002', null],
            [1, 'untrained', 'babbage-002', null],
            [2, 'novice', 'davinci-002', null],
            [3, 'simple_language', 'gpt-4', null],
            [4, 'low_cognition', 'gpt-oss-20b', null],
            [5, 'baseline_adventurer', 'gpt-4o-mini', null],
            [6, 'trained', 'gpt-oss-120b', null],
            [7, 'seasoned', 'gpt-4.1-mini', null],
            [8, 'expert', 'o3', 'medium'],
            [9, 'master', 'o3', 'high'],
            [10, 'genius', 'gpt-5-mini', 'high'],
            [11, 'strategic_genius', 'gpt-5.4', 'high'],
            [12, 'superhuman', 'gpt-5.5', 'xhigh']
        ] as const;

        for (const [reason, tier, model, reasoningEffort] of expected) {
            expect(resolveCompetency(reason)).toMatchObject({
                reason,
                tier,
                model,
                reasoningEffort,
                source: 'stat_derived'
            });
        }
    });

    it('ships zero *-pro models in the ladder file', () => {
        const raw = readFileSync(resolve('config/competency-ladder.json'), 'utf8');
        expect(raw.toLowerCase()).not.toMatch(/-pro\b/);
        for (const entry of loadCompetencyLadder()) {
            expect(isProModel(entry.model)).toBe(false);
        }
    });

    it('clamps out-of-range Reason to the nearest canonical rung', () => {
        expect(resolveCompetency(-5).reason).toBe(0);
        expect(resolveCompetency(0).reason).toBe(0);
        expect(resolveCompetency(30).reason).toBe(12);
    });
});

describe('Spirit Core tier modifier', () => {
    it('maps spirit core to canon tiers (5k cap raise, 10k Skybound)', () => {
        expect(spiritCoreTier(0)).toBe('base');
        expect(spiritCoreTier(SPIRIT_CORE_ASCENDANT_THRESHOLD - 1)).toBe('base');
        expect(spiritCoreTier(SPIRIT_CORE_ASCENDANT_THRESHOLD)).toBe('ascendant');
        expect(spiritCoreTier(SPIRIT_CORE_SKYBOUND_THRESHOLD - 1)).toBe('ascendant');
        expect(spiritCoreTier(SPIRIT_CORE_SKYBOUND_THRESHOLD)).toBe('skybound');
        expect(spiritCoreTier(NaN)).toBe('base');
    });

    it('boosts effective reason by tier and records the tier', () => {
        expect(resolveCompetency(5, null, 0)).toMatchObject({
            reason: 5,
            spiritCoreTier: 'base',
            model: 'gpt-4o-mini',
            source: 'stat_derived'
        });
        expect(resolveCompetency(5, null, SPIRIT_CORE_ASCENDANT_THRESHOLD)).toMatchObject({
            reason: 6,
            spiritCoreTier: 'ascendant',
            model: 'gpt-oss-120b'
        });
        expect(resolveCompetency(5, null, SPIRIT_CORE_SKYBOUND_THRESHOLD)).toMatchObject({
            reason: 7,
            spiritCoreTier: 'skybound',
            model: 'gpt-4.1-mini'
        });
    });

    it('clamps the Spirit Core boost at the ladder top', () => {
        expect(resolveCompetency(11, null, SPIRIT_CORE_SKYBOUND_THRESHOLD)).toMatchObject({
            reason: 12,
            spiritCoreTier: 'skybound',
            model: 'gpt-5.5',
            reasoningEffort: 'xhigh'
        });
    });
});

describe('character-based competency resolution', () => {
    it('uses Lyrian subStats.reason as the sole ladder input', () => {
        expect(resolveCharacterCompetency({
            subStats: { reason: 9 }
        })).toMatchObject({
            reason: 9,
            model: 'o3',
            reasoningEffort: 'high',
            source: 'stat_derived'
        });
    });

    it('applies the Spirit Core modifier through character resolution', () => {
        expect(resolveCharacterCompetency({
            subStats: { reason: 9 },
            spiritCore: SPIRIT_CORE_ASCENDANT_THRESHOLD
        })).toMatchObject({
            reason: 10,
            spiritCoreTier: 'ascendant',
            model: 'gpt-5-mini'
        });
    });

    it('ignores legacy 5e stats.int — the P12.4 fallback is gone', () => {
        // A stats-only (unmigrated) row no longer lifts the rung.
        const legacyRow: CompetencySubject & { stats?: { int?: number } } = { stats: { int: 7 } };
        expect(resolveCharacterCompetency(legacyRow)).toMatchObject({
            reason: 0,
            tier: 'reasonless',
            model: 'babbage-002'
        });
        // subStats still wins outright, even against a higher legacy INT.
        const mixedRow: CompetencySubject & { stats?: { int?: number } } = {
            subStats: { reason: 4 },
            stats: { int: 20 }
        };
        expect(resolveCharacterCompetency(mixedRow)).toMatchObject({
            reason: 4,
            model: 'gpt-oss-20b'
        });
    });

    it('resolves to the bottom rung when a character has no stats at all', () => {
        expect(resolveCharacterCompetency({})).toMatchObject({
            reason: 0,
            tier: 'reasonless',
            model: 'babbage-002'
        });
    });

    it('lets overrides win over character stats and records the source', () => {
        expect(resolveCharacterCompetency(
            { subStats: { reason: 2 } },
            { model: 'gpt-5.5' }
        )).toMatchObject({
            reason: 2,
            model: 'gpt-5.5',
            source: 'override'
        });
    });
});

describe('competency mapping', () => {
    it('applies partial overrides and records override source', () => {
        expect(resolveCompetency(10, { reasoningEffort: 'high' })).toMatchObject({
            model: 'gpt-5-mini',
            reasoningEffort: 'high',
            source: 'override'
        });
        expect(resolveCompetency(10, { model: 'gpt-5.5' })).toMatchObject({
            model: 'gpt-5.5',
            reasoningEffort: 'high',
            source: 'override'
        });
        expect(resolveCompetency(10, {
            model: 'openai/gpt-5.6-luna',
            reasoningEffort: 'medium'
        })).toMatchObject({
            model: 'openai/gpt-5.6-luna',
            reasoningEffort: 'medium',
            source: 'override'
        });
    });

    it('rejects pro model variants in overrides', () => {
        expect(() => resolveCompetency(12, { model: 'gpt-5.5-pro' })).toThrow(/pro/i);
    });
});

describe('competency ladder loading', () => {
    it('reads the shipped ladder from disk once, not on every invoke', async () => {
        const { loadCompetencyLadder, resolveCompetency } = await import('../../../src/agent/runtime/competency');
        loadCompetencyLadder(); // make sure it is loaded
        const first = loadCompetencyLadder();

        expect(loadCompetencyLadder()).toBe(first);
        expect(resolveCompetency(10).reason).toBe(10);
        expect(resolveCompetency(12).reason).toBe(12);
    });
});