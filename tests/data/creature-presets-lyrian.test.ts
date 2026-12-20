/**
 * P11.1 — Lyrian Chronicles v0.13.3 enemy templates & Danger Level scaling.
 *
 * Canon: rulebook-0.13.3.md §Enemies (L1616-1618 danger levels), §Making
 * Enemies (L1620-1660: tier stat bands, SC scaling, AP/RP economy), Downed &
 * grunt death (L704-712); docs/fort-caen/fort-caen-bootstrap.json bestiary
 * (exact module stat blocks, kept verbatim per the module conversion notes).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
    CREATURE_PRESETS,
    LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    LYRIAN_DANGER_LEVEL_SC_RANGES,
    LYRIAN_ENEMY_PRESETS,
    LYRIAN_SPIRIT_CORE_PER_STAT_POINT,
    LYRIAN_UNIT_TIER_BUDGETS,
    expandCreatureTemplate,
    generateLyrianEnemy,
    getCreaturePreset,
    getLyrianEnemyPreset,
    listAllTemplates,
    listLyrianEnemyPresets,
    lyrianDangerLevelForSpiritCore,
    searchLyrianEnemyPresets,
    type LyrianUnitTier,
} from '../../src/data/creature-presets.js';
import { computeLyrianDerivedStats } from '../../src/engine/lyrian/derived-stats.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOOTSTRAP = JSON.parse(
    readFileSync(join(REPO_ROOT, 'docs', 'fort-caen', 'fort-caen-bootstrap.json'), 'utf-8'),
);

const FORT_CAEN = [
    { presetId: 'hobgoblin_fighter', bootstrapId: 'hobgoblin-fighter', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'hobgoblin_tactician', bootstrapId: 'hobgoblin-tactician', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'hooge_farker', bootstrapId: 'hooge-farker-boss', tier: 'boss', printedType: 'Boss' },
] as const;

const AGM_BOOTSTRAP = JSON.parse(
    readFileSync(join(REPO_ROOT, 'docs', 'a-grave-mistake', 'a-grave-mistake-bootstrap.json'), 'utf-8'),
);

const AGRAVE_MISTAKE = [
    { presetId: 'brute', bootstrapId: 'brute', tier: 'grunt', printedType: 'Grunt Humanoid' },
    { presetId: 'skeleton', bootstrapId: 'skeleton', tier: 'grunt', printedType: 'Grunt Undead' },
    { presetId: 'zombie', bootstrapId: 'zombie', tier: 'grunt', printedType: 'Grunt Undead' },
    { presetId: 'ghoul', bootstrapId: 'ghoul', tier: 'grunt', printedType: 'Grunt Undead' },
    { presetId: 'wight', bootstrapId: 'wight', tier: 'grunt', printedType: 'Grunt Undead' },
    { presetId: 'gargoyle', bootstrapId: 'gargoyle', tier: 'heroic', printedType: 'Heroic Elemental' },
    { presetId: 'necromancer', bootstrapId: 'necromancer', tier: 'heroic', printedType: 'Elite Humanoid' },
    { presetId: 'skeletal_monstrosity', bootstrapId: 'skeletal-monstrosity', tier: 'heroic', printedType: 'Heroic Undead' },
    { presetId: 'wraith', bootstrapId: 'wraith', tier: 'heroic', printedType: 'Heroic Undead' },
] as const;

function bootstrapEntry(id: string): any {
    const entry = BOOTSTRAP.bestiary.find((b: any) => b.id === id);
    if (!entry) throw new Error(`bootstrap bestiary entry missing: ${id}`);
    return entry;
}

function agmBootstrapEntry(id: string): any {
    const entry = AGM_BOOTSTRAP.bestiary.find((b: any) => b.id === id);
    if (!entry) throw new Error(`A Grave Mistake bootstrap bestiary entry missing: ${id}`);
    return entry;
}

describe('Lyrian danger levels (RB L1616-1618)', () => {
    it('pins the canonical party Spirit Core ranges', () => {
        expect(LYRIAN_DANGER_LEVEL_SC_RANGES).toEqual({
            F: { min: 800, max: 2000 },
            E: { min: 2000, max: 3000 },
            D: { min: 3000, max: 4000 },
            C: { min: 4000, max: 5000 },
        });
    });

    it('maps party Spirit Core to danger levels (band minimum inclusive)', () => {
        expect(lyrianDangerLevelForSpiritCore(100)).toBe('F');
        expect(lyrianDangerLevelForSpiritCore(1000)).toBe('F');
        expect(lyrianDangerLevelForSpiritCore(1999)).toBe('F');
        expect(lyrianDangerLevelForSpiritCore(2000)).toBe('E');
        expect(lyrianDangerLevelForSpiritCore(2999)).toBe('E');
        expect(lyrianDangerLevelForSpiritCore(3000)).toBe('D');
        expect(lyrianDangerLevelForSpiritCore(3999)).toBe('D');
        expect(lyrianDangerLevelForSpiritCore(4000)).toBe('C');
        expect(lyrianDangerLevelForSpiritCore(99999)).toBe('C');
    });

    it('pins the scaling constants (+1 per ~800 SC over the SC 1000 baseline)', () => {
        expect(LYRIAN_BASELINE_PARTY_SPIRIT_CORE).toBe(1000);
        expect(LYRIAN_SPIRIT_CORE_PER_STAT_POINT).toBe(800);
    });
});

describe('Lyrian unit tier budgets (RB L1624-1660, L704-712)', () => {
    it('grunt: 13-14 main stats, 2 AP / 1 RP, dies instantly at 0 HP', () => {
        expect(LYRIAN_UNIT_TIER_BUDGETS.grunt).toMatchObject({
            mainStatTotalMin: 13,
            mainStatTotalMax: 14,
            baseMainStatTotal: 13,
            maxAp: 2,
            maxRpBase: 1,
            rpScalesWithAgility: false,
            diesInstantlyAtZeroHp: true,
            downedRulesApply: false,
        });
    });

    it('heroic: 18-19 main stats, PC AP/RP economy (4 AP, 2 + Agility RP), Downed applies', () => {
        expect(LYRIAN_UNIT_TIER_BUDGETS.heroic).toMatchObject({
            mainStatTotalMin: 18,
            mainStatTotalMax: 19,
            baseMainStatTotal: 18,
            maxAp: 4,
            maxRpBase: 2,
            rpScalesWithAgility: true,
            diesInstantlyAtZeroHp: false,
            downedRulesApply: true,
        });
    });

    it('boss: 22-24 main stats, PC AP/RP base + bonus AP/RP via abilities, Downed applies', () => {
        expect(LYRIAN_UNIT_TIER_BUDGETS.boss).toMatchObject({
            mainStatTotalMin: 22,
            mainStatTotalMax: 24,
            baseMainStatTotal: 22,
            maxAp: 4,
            maxRpBase: 2,
            rpScalesWithAgility: true,
            downedRulesApply: true,
            supportsBonusApRp: true,
        });
        // Bosses fight at an AP/RP disadvantage: the base economy matches
        // heroic (RB L1658) — the extra AP/RP comes from abilities.
        expect(LYRIAN_UNIT_TIER_BUDGETS.boss.maxAp).toBe(LYRIAN_UNIT_TIER_BUDGETS.heroic.maxAp);
    });

    it('every tier budget sits inside its canonical band', () => {
        for (const [tier, budget] of Object.entries(LYRIAN_UNIT_TIER_BUDGETS)) {
            expect(budget.baseMainStatTotal, tier).toBeGreaterThanOrEqual(budget.mainStatTotalMin);
            expect(budget.baseMainStatTotal, tier).toBeLessThanOrEqual(budget.mainStatTotalMax);
        }
    });
});

describe('LYRIAN_ENEMY_PRESETS roster', () => {
    const EXPECTED_IDS = [
        'hobgoblin_fighter', 'hobgoblin_tactician', 'hooge_farker',
        'bandit_grunt', 'bandit_captain',
        'captain_slarix', 'first_mate_glup', 'flintbun_quickpaw',
        'skree_cloud_eye', 'nia_gravebell', 'ogaru_gentle_gloom',
        'dire_wolf', 'forest_boar', 'giant_spider', 'wyvern',
        'gigas_arachnidia', 'armored_spider', 'astral_spider', 'hunter_spider',
        'rogue', 'assassin', 'animal_summoner', 'arachnera',
        'warhorse', 'giant_dragonfly', 'pegasus',
        'lesser_fiend', 'astra_fiend',
        'armata_sentinel', 'armata_colossus',
        // A Grave Mistake module (docs/a-grave-mistake/a-grave-mistake-bootstrap.json)
        'brute', 'skeleton', 'zombie', 'ghoul', 'wight',
        'gargoyle', 'necromancer', 'skeletal_monstrosity', 'wraith',
    ];

    it('contains exactly the canonical roster (39 templates)', () => {
        expect(Object.keys(LYRIAN_ENEMY_PRESETS).sort()).toEqual([...EXPECTED_IDS].sort());
    });

    it('covers every unit tier, danger level, and category', () => {
        const presets = Object.values(LYRIAN_ENEMY_PRESETS);
        expect([...new Set(presets.map(p => p.unitTier))].sort()).toEqual(['boss', 'grunt', 'heroic']);
        expect([...new Set(presets.map(p => p.dangerLevel))].sort()).toEqual(['C', 'D', 'E', 'F']);
        expect([...new Set(presets.map(p => p.category))].sort())
            .toEqual(['armatae', 'bandit', 'beast', 'elemental', 'fiend', 'hobgoblin', 'humanoid', 'mount', 'undead']);
    });

    it('every preset carries a usable stat block', () => {
        for (const preset of Object.values(LYRIAN_ENEMY_PRESETS)) {
            expect(preset.name.length, `${preset.id} name`).toBeGreaterThan(0);
            expect(preset.summary.length, `${preset.id} summary`).toBeGreaterThan(0);
            expect(preset.tactics.length, `${preset.id} tactics`).toBeGreaterThan(0);
            const total = preset.mainStats.power + preset.mainStats.focus
                + preset.mainStats.agility + preset.mainStats.toughness;
            expect(total, `${preset.id} main stat total`).toBeGreaterThan(0);
            for (const ability of preset.abilities) {
                expect(ability.name.length, `${preset.id} ability name`).toBeGreaterThan(0);
                expect(ability.description.length, `${preset.id} ${ability.name} description`).toBeGreaterThan(0);
            }
            for (const value of Object.values(preset.subStats)) {
                expect(value, `${preset.id} sub stat`).toBeGreaterThanOrEqual(0);
            }
        }
    });
});

describe('Fort Caen module stat blocks (fort-caen-bootstrap.json bestiary)', () => {
    it.each(FORT_CAEN)('$presetId mirrors the bootstrap entry $bootstrapId verbatim', (fc) => {
        const preset = getLyrianEnemyPreset(fc.presetId);
        expect(preset).not.toBeNull();
        const entry = bootstrapEntry(fc.bootstrapId);
        expect(preset!.name).toBe(entry.name);
        expect(preset!.sourceId).toBe(entry.id);
        expect(preset!.unitTier).toBe(fc.tier);
        expect(entry.type).toBe(fc.printedType);
        expect(preset!.summary).toBe(entry.summary);
        expect(preset!.tactics).toBe(entry.tactics);
        expect(preset!.equipment).toEqual(entry.equipment);
        expect(preset!.lyrianKeywordRefs).toEqual(entry.lyrian_keyword_refs);

        // Exact printed block, verbatim (conversion notes keep printed values).
        expect(preset!.printed).toEqual({
            hp: entry.stats.hp,
            ap: entry.stats.ap,
            rp: entry.stats.rp,
            mana: entry.stats.mana,
            initiative: entry.stats.initiative,
            dodge: entry.stats.dodge,
            guard: entry.stats.guard,
            lightAttack: entry.stats.light_attack,
            heavyAttack: entry.stats.heavy_attack,
            ...(entry.stats.heavy_crossbow !== undefined
                ? { heavyCrossbow: entry.stats.heavy_crossbow }
                : {}),
        });

        // Main & sub stats verbatim.
        expect(preset!.mainStats).toEqual({
            power: entry.stats.power,
            focus: entry.stats.focus,
            agility: entry.stats.agility,
            toughness: entry.stats.toughness,
        });
        expect(preset!.subStats).toEqual({
            fitness: entry.sub_stats.fitness,
            cunning: entry.sub_stats.cunning,
            reason: entry.sub_stats.reason,
            awareness: entry.sub_stats.awareness,
            presence: entry.sub_stats.presence,
        });
        expect(preset!.abilities).toEqual(entry.abilities.map((a: any) => ({
            name: a.name,
            cost: a.cost,
            keywords: a.keywords,
            description: a.description,
        })));
    });

    it('Hooge Farker keeps the printed encounter roster & reinforcements', () => {
        const preset = getLyrianEnemyPreset('hooge_farker');
        const entry = bootstrapEntry('hooge-farker-boss');
        expect(preset!.encounter).toEqual({
            roster: entry.encounter.roster,
            reinforcementsPerRound: entry.encounter.reinforcements_per_round,
            reinforcementMax: entry.encounter.reinforcement_max,
        });
    });

    it('Hobgoblin Tactician keeps the printed Intimidation skill', () => {
        expect(getLyrianEnemyPreset('hobgoblin_tactician')!.skills)
            .toEqual({ intimidation: '+6' });
    });

    it('module tiers map from the printed types (Grunt/Elite/Boss)', () => {
        expect(getLyrianEnemyPreset('hobgoblin_fighter')!.unitTier).toBe('grunt');
        expect(getLyrianEnemyPreset('hobgoblin_tactician')!.unitTier).toBe('heroic');
        expect(getLyrianEnemyPreset('hooge_farker')!.unitTier).toBe('boss');
    });
});

describe('A Grave Mistake module stat blocks (a-grave-mistake-bootstrap.json bestiary)', () => {
    it.each(AGRAVE_MISTAKE)('$presetId mirrors the bootstrap entry $bootstrapId verbatim', (agm) => {
        const preset = getLyrianEnemyPreset(agm.presetId);
        expect(preset).not.toBeNull();
        const entry = agmBootstrapEntry(agm.bootstrapId);
        expect(preset!.name).toBe(entry.name);
        expect(preset!.sourceId).toBe(entry.id);
        expect(preset!.unitTier).toBe(agm.tier);
        expect(entry.type).toBe(agm.printedType);
        expect(preset!.summary).toBe(entry.summary);
        expect(preset!.tactics).toBe(entry.tactics);
        expect(preset!.equipment).toEqual(entry.equipment);
        expect(preset!.lyrianKeywordRefs).toEqual(entry.lyrian_keyword_refs);

        // Exact printed block, verbatim (module-printed Danger F+/D+ map to
        // the engine F/D bands — LyrianDangerLevel has no "+" suffixes).
        expect(preset!.printed).toEqual({
            hp: entry.stats.hp,
            ap: entry.stats.ap,
            rp: entry.stats.rp,
            mana: entry.stats.mana,
            initiative: entry.stats.initiative,
            dodge: entry.stats.dodge,
            guard: entry.stats.guard,
            lightAttack: entry.stats.light_attack,
            heavyAttack: entry.stats.heavy_attack,
        });

        // Main & sub stats verbatim.
        expect(preset!.mainStats).toEqual({
            power: entry.stats.power,
            focus: entry.stats.focus,
            agility: entry.stats.agility,
            toughness: entry.stats.toughness,
        });
        expect(preset!.subStats).toEqual({
            fitness: entry.sub_stats.fitness,
            cunning: entry.sub_stats.cunning,
            reason: entry.sub_stats.reason,
            awareness: entry.sub_stats.awareness,
            presence: entry.sub_stats.presence,
        });
        expect(preset!.abilities).toEqual(entry.abilities.map((a: any) => ({
            name: a.name,
            cost: a.cost,
            keywords: a.keywords,
            description: a.description,
        })));
    });

    it('module tiers map from the printed types (Grunt/Elite/Heroic)', () => {
        expect(getLyrianEnemyPreset('brute')!.unitTier).toBe('grunt');
        expect(getLyrianEnemyPreset('ghoul')!.unitTier).toBe('grunt');
        expect(getLyrianEnemyPreset('gargoyle')!.unitTier).toBe('heroic');
        expect(getLyrianEnemyPreset('necromancer')!.unitTier).toBe('heroic');
        expect(getLyrianEnemyPreset('wraith')!.unitTier).toBe('heroic');
    });

    it('the Necromancer keeps the printed Cult of Heira skills', () => {
        expect(getLyrianEnemyPreset('necromancer')!.skills)
            .toEqual({ perception: '+5', intimidation: '+8', deception: '+8', necromancy: '+14', cult_of_heira: '+14' });
    });
});

describe('generateLyrianEnemy — tier bands & AP/RP pools', () => {
    const TIER_REPS: Record<LyrianUnitTier, string> = {
        grunt: 'hobgoblin_fighter',
        heroic: 'hobgoblin_tactician',
        boss: 'hooge_farker',
    };

    it('baseline generation lands inside the canonical tier bands', () => {
        for (const [tier, presetId] of Object.entries(TIER_REPS)) {
            const generated = generateLyrianEnemy(presetId, { partySpiritCore: 1000 });
            expect(generated).not.toBeNull();
            const budget = LYRIAN_UNIT_TIER_BUDGETS[tier as LyrianUnitTier];
            expect(generated!.mainStatTotal, tier)
                .toBeGreaterThanOrEqual(budget.mainStatTotalMin);
            expect(generated!.mainStatTotal, tier)
                .toBeLessThanOrEqual(budget.mainStatTotalMax);
        }
    });

    it('heroic and boss tiers use the PC AP/RP economy (4 AP, 2 + Agility RP)', () => {
        const hero = generateLyrianEnemy('hobgoblin_tactician', { partySpiritCore: 1000 })!;
        expect(hero.unitTier).toBe('heroic');
        expect(hero.derived.maxAp).toBe(4);
        expect(hero.derived.maxRp).toBe(2 + hero.mainStats.agility);

        const boss = generateLyrianEnemy('hooge_farker', { partySpiritCore: 1000 })!;
        expect(boss.unitTier).toBe('boss');
        expect(boss.derived.maxAp).toBe(4);
        expect(boss.derived.maxRp).toBe(2 + boss.mainStats.agility);
    });

    it('grunts use 2 AP / 1 RP regardless of the printed block', () => {
        const grunt = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1000 })!;
        expect(grunt.unitTier).toBe('grunt');
        expect(grunt.derived.maxAp).toBe(2);
        expect(grunt.derived.maxRp).toBe(1);
    });
});

describe('generateLyrianEnemy — Spirit Core scaling', () => {
    it('adds no bonus at the SC 1000 baseline', () => {
        for (const [tier, budget] of Object.entries(LYRIAN_UNIT_TIER_BUDGETS)) {
            const generated = generateLyrianEnemy(TIER_REPS_FOR_SCALING[tier], {
                partySpiritCore: LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
            })!;
            expect(generated.spiritCoreStatBonus).toBe(0);
            expect(generated.mainStatTotal).toBe(budget.baseMainStatTotal);
        }
    });

    it('adds +1 per ~800 party SC above baseline', () => {
        const at1800 = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1800 })!;
        expect(at1800.spiritCoreStatBonus).toBe(1);
        expect(at1800.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.grunt.baseMainStatTotal + 1);

        const at2600 = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 2600 })!;
        expect(at2600.spiritCoreStatBonus).toBe(2);
        expect(at2600.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.grunt.baseMainStatTotal + 2);
    });

    it('clamps the bonus at zero below baseline', () => {
        const weak = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 900 })!;
        expect(weak.spiritCoreStatBonus).toBe(0);
        expect(weak.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.grunt.baseMainStatTotal);
    });

    it('distributes the scaled total exactly across the archetype weights', () => {
        const base = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1000 })!;
        expect([base.mainStats.power, base.mainStats.focus, base.mainStats.agility, base.mainStats.toughness])
            .toEqual([6, 3, 1, 3]);

        const scaled = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 2600 })!;
        const sum = scaled.mainStats.power + scaled.mainStats.focus
            + scaled.mainStats.agility + scaled.mainStats.toughness;
        expect(sum).toBe(scaled.mainStatTotal);
        // Power-heavy weights (5/2/1/2) keep power the top stat at every SC.
        expect(scaled.mainStats.power).toBeGreaterThanOrEqual(scaled.mainStats.focus);
        expect(scaled.mainStats.power).toBeGreaterThanOrEqual(scaled.mainStats.agility);
        expect(scaled.mainStats.power).toBeGreaterThanOrEqual(scaled.mainStats.toughness);
    });
});

const TIER_REPS_FOR_SCALING: Record<LyrianUnitTier, string> = {
    grunt: 'hobgoblin_fighter',
    heroic: 'hobgoblin_tactician',
    boss: 'hooge_farker',
};

describe('generateLyrianEnemy — derived stats wiring', () => {
    it('computes derived stats through computeLyrianDerivedStats', () => {
        const generated = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1800 })!;
        const budget = LYRIAN_UNIT_TIER_BUDGETS.grunt;
        expect(generated.derived.maxHp).toBe(20 + generated.mainStats.toughness * 10);
        expect(generated.derived.maxMana).toBe(6 + generated.mainStats.power);
        expect(generated.derived.evasion).toBe(7 + generated.mainStats.agility);
        expect(generated.derived.guard).toBe(generated.mainStats.toughness);
        expect(generated.derived.blockGuard).toBe(2 * generated.mainStats.toughness);
        expect(generated.derived.potency).toBe(11 + generated.mainStats.focus);
        expect(generated.derived.maxAp).toBe(budget.maxAp);
        expect(generated.derived.maxRp).toBe(budget.maxRpBase);
        expect(generated.derived.speed).toBe(20);

        // Same numbers the engine produces for the same input.
        expect(generated.derived).toEqual(computeLyrianDerivedStats({
            power: generated.mainStats.power,
            focus: generated.mainStats.focus,
            agility: generated.mainStats.agility,
            toughness: generated.mainStats.toughness,
            ...generated.subStats,
            unitTier: generated.unitTier,
        }));
    });

    it('passes the preset base speed through to derived stats', () => {
        const wolf = generateLyrianEnemy('dire_wolf')!;
        expect(wolf.derived.speed).toBe(25); // catalog Wolf mount speed
    });
});

describe('generateLyrianEnemy — resolution', () => {
    it('resolves by preset id (case/space/dash insensitive)', () => {
        expect(generateLyrianEnemy('dire_wolf')!.id).toBe('dire_wolf');
        expect(generateLyrianEnemy('Dire Wolf')!.id).toBe('dire_wolf');
        expect(generateLyrianEnemy('DIRE-WOLF')!.id).toBe('dire_wolf');
    });

    it('resolves archetypes to the first roster member of the category', () => {
        expect(generateLyrianEnemy('beast')!.id).toBe('dire_wolf');
        expect(generateLyrianEnemy('mount')!.id).toBe('warhorse');
        expect(generateLyrianEnemy('hobgoblin')!.id).toBe('hobgoblin_fighter');
        expect(generateLyrianEnemy('bandit')!.id).toBe('bandit_grunt');
        expect(generateLyrianEnemy('fiend')!.id).toBe('lesser_fiend');
        expect(generateLyrianEnemy('armatae')!.id).toBe('armata_sentinel');
    });

    it('returns null for unknown templates', () => {
        expect(generateLyrianEnemy('beholder')).toBeNull();
    });

    it('honours unitTier overrides (base total + AP/RP economy follow the override)', () => {
        const asBoss = generateLyrianEnemy('bandit_grunt', { unitTier: 'boss' })!;
        expect(asBoss.unitTier).toBe('boss');
        expect(asBoss.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.boss.baseMainStatTotal);
        expect(asBoss.derived.maxAp).toBe(4);
        expect(asBoss.derived.maxRp).toBe(2 + asBoss.mainStats.agility);

        const asGrunt = generateLyrianEnemy('hooge_farker', { unitTier: 'grunt' })!;
        expect(asGrunt.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.grunt.baseMainStatTotal);
        expect(asGrunt.derived.maxAp).toBe(2);
        expect(asGrunt.derived.maxRp).toBe(1);
    });

    it('derives the danger level from party Spirit Core when not given', () => {
        const generated = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 4500 })!;
        expect(generated.dangerLevel).toBe('C');
        expect(generated.partySpiritCore).toBe(4500);
    });

    it('defaults party Spirit Core to the danger band floor when only a danger level is given', () => {
        const generated = generateLyrianEnemy('hobgoblin_fighter', { dangerLevel: 'C' })!;
        expect(generated.partySpiritCore).toBe(4000);
        expect(generated.spiritCoreStatBonus).toBe(3); // floor((4000-1000)/800)
        expect(generated.mainStatTotal).toBe(LYRIAN_UNIT_TIER_BUDGETS.grunt.baseMainStatTotal + 3);
        expect(generated.dangerLevel).toBe('C');
    });

    it('an explicit dangerLevel override is reported as given; scaling still follows SC', () => {
        const generated = generateLyrianEnemy('hobgoblin_fighter', { dangerLevel: 'F', partySpiritCore: 4500 })!;
        expect(generated.dangerLevel).toBe('F');
        expect(generated.partySpiritCore).toBe(4500);
        expect(generated.spiritCoreStatBonus).toBe(4); // floor((4500-1000)/800)
    });

    it("carries the source preset's equipment, abilities, tactics, summary, and sub stats", () => {
        const generated = generateLyrianEnemy('dire_wolf')!;
        const source = getLyrianEnemyPreset('dire_wolf')!;
        expect(generated.equipment).toEqual(source.equipment);
        expect(generated.abilities).toEqual(source.abilities);
        expect(generated.tactics).toBe(source.tactics);
        expect(generated.summary).toBe(source.summary);
        expect(generated.subStats).toEqual(source.subStats);
    });
});

describe('Lyrian lookup helpers', () => {
    describe('getLyrianEnemyPreset', () => {
        it('finds by id and by bootstrap sourceId (normalized)', () => {
            expect(getLyrianEnemyPreset('hobgoblin_fighter')?.name).toBe('Hobgoblin Fighter');
            expect(getLyrianEnemyPreset('hooge-farker-boss')?.id).toBe('hooge_farker');
            expect(getLyrianEnemyPreset('HOOGP FARKER')?.id).toBe('hooge_farker');
        });

        it('returns null for unknown ids (5e-only ids stay legacy)', () => {
            expect(getLyrianEnemyPreset('goblin')).toBeNull();
            expect(getLyrianEnemyPreset('beholder')).toBeNull();
        });
    });

    describe('listLyrianEnemyPresets', () => {
        it('lists the full roster', () => {
            expect(listLyrianEnemyPresets()).toHaveLength(39);
        });

        it('filters by category / unitTier / dangerLevel', () => {
            expect(listLyrianEnemyPresets({ category: 'mount' }).map(p => p.id))
                .toEqual(['warhorse', 'giant_dragonfly', 'pegasus']);
            // Roster order: Fort Caen first, then the Skywrecked Heist crew
            // (inserted after the bandit staples), then The Web Of Lies
            // bestiary (inserted after the beast staples), then the staple
            // sections.
            expect(listLyrianEnemyPresets({ unitTier: 'boss' }).map(p => p.id))
                .toEqual(['hooge_farker', 'captain_slarix', 'wyvern', 'arachnera', 'astra_fiend', 'armata_colossus']);
            expect(listLyrianEnemyPresets({ dangerLevel: 'F' })).toHaveLength(14);
            expect(listLyrianEnemyPresets({ category: 'beast', dangerLevel: 'F' }).map(p => p.id))
                .toEqual(['dire_wolf', 'gigas_arachnidia', 'armored_spider', 'astral_spider']);
            expect(listLyrianEnemyPresets({ category: 'undead' }).map(p => p.id))
                .toEqual(['skeleton', 'zombie', 'ghoul', 'wight', 'skeletal_monstrosity', 'wraith']);
        });
    });

    describe('searchLyrianEnemyPresets', () => {
        it('ranks name/id matches first', () => {
            expect(searchLyrianEnemyPresets('wyvern')[0]?.id).toBe('wyvern');
            expect(searchLyrianEnemyPresets('pegasus')[0]?.id).toBe('pegasus');
        });

        it('matches free text across summaries, abilities, and tactics', () => {
            const flying = searchLyrianEnemyPresets('flying').map(p => p.id);
            expect(flying).toContain('pegasus');
            expect(flying).toContain('wyvern');
            expect(flying).toContain('giant_dragonfly');
            expect(searchLyrianEnemyPresets('trample').map(p => p.id)).toContain('forest_boar');
        });

        it('returns [] for unknown queries and the full roster for empty queries', () => {
            expect(searchLyrianEnemyPresets('zzzz')).toEqual([]);
            expect(searchLyrianEnemyPresets('')).toHaveLength(39);
        });
    });
});

describe('legacy 5e exports stay intact (deprecated, Remove in Phase 12.4)', () => {
    it('keeps the SRD roster and helpers working beside the Lyrian API', () => {
        expect(CREATURE_PRESETS.goblin.hp).toBe(7);
        expect(getCreaturePreset('goblin')?.name).toBe('Goblin');
        expect(expandCreatureTemplate('goblin:archer')?.name).toBe('Goblin Archer');
        expect(listAllTemplates().length).toBeGreaterThan(40);
    });
});