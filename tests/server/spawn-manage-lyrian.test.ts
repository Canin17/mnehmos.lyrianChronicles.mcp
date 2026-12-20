/**
 * P11.2 — Lyrian party-balance budgets + spawn_manage Lyrian spawning.
 *
 * Canon (rulebook-0.13.3.md):
 *   - L1616-1618: danger levels F/E/D/C are party Spirit Core bands
 *     (F 800-2000 / E 2000-3000 / D 3000-4000 / C 4000-5000).
 *   - L1620-1624 (§Making Enemies): "you should consider 1 player equal to
 *     1 heroic enemy or 4 grunts. Bosses are equal to 4 players." +
 *     "If you wish to make more challenging or easier encounters, you can
 *     add or subtract enemies" (the engine's difficulty multipliers).
 *   - L1634/L1646/L1656: +1 enemy main-stat total per ~800 party SC above
 *     the SC 1000 baseline (Fort Caen newbie party).
 *   - Fort Caen module: docs/fort-caen/fort-caen-bootstrap.json scenes 3/5
 *     combat rosters + bestiary.
 */

import {
    LYRIAN_ENCOUNTER_PRESETS,
    LYRIAN_PARTY_BALANCE_RATIOS,
    LYRIAN_TIER_PC_EQUIVALENTS,
    LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS,
    calculateLyrianEncounterBudget,
    evaluateLyrianEncounterRoster,
    lyrianDifficultyForRosterRatio,
    getLyrianEncounterPreset,
    listLyrianEncounterPresets,
} from '../../src/data/encounter-presets';
import {
    generateLyrianEnemy,
    getLyrianEnemyPreset,
    lyrianDangerLevelForSpiritCore,
    LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    LYRIAN_DANGER_LEVEL_SC_RANGES,
} from '../../src/data/creature-presets';
import { handleSpawnManage, SpawnManageTool } from '../../src/server/consolidated/spawn-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { readFileSync } from 'fs';

process.env.NODE_ENV = 'test';

const BOOTSTRAP_PATH = new URL('../../docs/fort-caen/fort-caen-bootstrap.json', import.meta.url);

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- SPAWN_MANAGE_JSON\n([\s\S]*?)\nSPAWN_MANAGE_JSON -->/);
    if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
    }
    return { error: 'parse_failed', rawText: text };
}

function mainStatTotal(mainStats: Record<string, number>): number {
    return Object.values(mainStats).reduce((sum, value) => sum + value, 0);
}

/** Parse bootstrap roster entries like "hobgoblin-fighter x2" (reserves skipped). */
function parseBootstrapRoster(roster: string[]): Array<{ template: string; count: number }> {
    return roster
        .filter(entry => !entry.startsWith('('))
        .map(entry => {
            const match = entry.match(/^(.+?)\s+x(\d+)$/);
            if (!match) throw new Error(`Unparseable roster entry: ${entry}`);
            return { template: match[1].replace(/-/g, '_'), count: Number(match[2]) };
        });
}

describe('Lyrian party-balance budgets (P11.2)', () => {
    describe('canonical ratios (RB L1620-1624)', () => {
        it('pins 1 PC = 1 Heroic = 4 Grunts and 1 Boss = 4 PCs', () => {
            expect(LYRIAN_PARTY_BALANCE_RATIOS).toEqual({
                pcPerHeroic: 1,
                gruntPerHeroic: 4,
                pcPerBoss: 4,
            });
            expect(LYRIAN_TIER_PC_EQUIVALENTS).toEqual({
                grunt: 0.25,
                heroic: 1,
                boss: 4,
            });
        });

        it('1 PC = 1 heroic enemy (4-PC party, medium budget = 4 PC-equivalents)', () => {
            const budget = calculateLyrianEncounterBudget(4, 1000, 'medium');
            expect(budget.pcEquivalentBudget).toBe(4);

            // One heroic enemy alone balances one PC.
            const heroicOnly = evaluateLyrianEncounterRoster(
                [{ template: 'hobgoblin_tactician' }], 1, 1000, 'medium',
            );
            expect(heroicOnly.rosterPcEquivalents).toBe(1);
            expect(heroicOnly.meetsBudget).toBe(true);
            expect(heroicOnly.effectiveDifficulty).toBe('medium');
        });

        it('1 PC = 4 grunt enemies', () => {
            const fourGrunts = evaluateLyrianEncounterRoster(
                [{ template: 'hobgoblin_fighter', count: 4 }], 1, 1000, 'medium',
            );
            expect(fourGrunts.rosterPcEquivalents).toBe(1);
            expect(fourGrunts.meetsBudget).toBe(true);

            // And the 4-PC budget expresses the same ratios across units.
            const budget = calculateLyrianEncounterBudget(4, 1000, 'medium');
            expect(budget.gruntEquivalentBudget).toBe(16); // 4 PCs x 4 grunts
            expect(budget.bossEquivalentBudget).toBe(1);   // 4 PCs / 4 = 1 boss
        });

        it('1 Boss = 4 PCs', () => {
            const bossVsFourPcs = evaluateLyrianEncounterRoster(
                [{ template: 'hooge_farker' }], 4, 1000, 'medium',
            );
            expect(bossVsFourPcs.rosterPcEquivalents).toBe(4);
            expect(bossVsFourPcs.meetsBudget).toBe(true);
            expect(bossVsFourPcs.effectiveDifficulty).toBe('medium');

            // A boss alone against a single PC is deadly (4x the medium budget).
            const bossVsOnePc = evaluateLyrianEncounterRoster(
                [{ template: 'hooge_farker' }], 1, 1000, 'medium',
            );
            expect(bossVsOnePc.effectiveDifficulty).toBe('deadly');
        });
    });

    describe('difficulty scaling (RB L1624: add or subtract enemies)', () => {
        it('scales the party budget by the difficulty multiplier', () => {
            expect(LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS).toEqual({
                easy: 0.5, medium: 1, hard: 1.5, deadly: 2,
            });
            expect(calculateLyrianEncounterBudget(4, 1000, 'easy').pcEquivalentBudget).toBe(2);
            expect(calculateLyrianEncounterBudget(4, 1000, 'medium').pcEquivalentBudget).toBe(4);
            expect(calculateLyrianEncounterBudget(4, 1000, 'hard').pcEquivalentBudget).toBe(6);
            expect(calculateLyrianEncounterBudget(4, 1000, 'deadly').pcEquivalentBudget).toBe(8);
        });

        it('defaults to the SC 1000 baseline and medium difficulty', () => {
            const budget = calculateLyrianEncounterBudget(4);
            expect(budget.partySpiritCore).toBe(LYRIAN_BASELINE_PARTY_SPIRIT_CORE);
            expect(budget.difficulty).toBe('medium');
            expect(budget.pcEquivalentBudget).toBe(4);
        });

        it('maps roster cost per PC onto the difficulty bands', () => {
            expect(lyrianDifficultyForRosterRatio(0.5)).toBe('easy');
            expect(lyrianDifficultyForRosterRatio(1)).toBe('medium');
            expect(lyrianDifficultyForRosterRatio(1.5)).toBe('hard');
            expect(lyrianDifficultyForRosterRatio(2)).toBe('deadly');
            expect(lyrianDifficultyForRosterRatio(3)).toBe('deadly');
        });
    });

    describe('Danger Level scaling (RB L1616-1618)', () => {
        it('classifies party SC into the F/E/D/C bands', () => {
            expect(lyrianDangerLevelForSpiritCore(1000)).toBe('F');
            expect(lyrianDangerLevelForSpiritCore(2500)).toBe('E');
            expect(lyrianDangerLevelForSpiritCore(3500)).toBe('D');
            expect(lyrianDangerLevelForSpiritCore(4500)).toBe('C');
        });

        it('reports the danger level + SC band with the encounter budget', () => {
            const cases: Array<[number, 'F' | 'E' | 'D' | 'C']> = [
                [1000, 'F'], [2500, 'E'], [3500, 'D'], [4500, 'C'],
            ];
            for (const [sc, danger] of cases) {
                const budget = calculateLyrianEncounterBudget(4, sc, 'medium');
                expect(budget.dangerLevel).toBe(danger);
                expect(budget.dangerLevelScBand).toEqual(LYRIAN_DANGER_LEVEL_SC_RANGES[danger]);
            }
        });

        it('scales enemy stat totals +1 per ~800 party SC above the baseline (P11.1)', () => {
            const baseline = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1000 })!;
            expect(baseline.spiritCoreStatBonus).toBe(0);
            expect(baseline.mainStatTotal).toBe(13);
            expect(mainStatTotal(baseline.mainStats)).toBe(13);

            const scaled = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 2600 })!;
            expect(scaled.spiritCoreStatBonus).toBe(2);
            expect(scaled.mainStatTotal).toBe(15);
            expect(mainStatTotal(scaled.mainStats)).toBe(15);

            const dangerC = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 4500 })!;
            expect(dangerC.spiritCoreStatBonus).toBe(4);
            expect(dangerC.mainStatTotal).toBe(17);
            expect(dangerC.dangerLevel).toBe('C');
        });
    });

    describe('LYRIAN_ENCOUNTER_PRESETS', () => {
        it('declares Fort Caen, A Grave Mistake, bandit, beast, fiend and armatae encounters across Danger F-C', () => {
            expect(getLyrianEncounterPreset('goblin_ambush')).not.toBeNull();
            expect(getLyrianEncounterPreset('hobgoblin_patrol')).not.toBeNull();
            expect(getLyrianEncounterPreset('hooge_farkers_lair')).not.toBeNull();
            expect(getLyrianEncounterPreset('crypt_undead_horde')).not.toBeNull();
            expect(getLyrianEncounterPreset('necromancer_ritual')).not.toBeNull();
            expect(getLyrianEncounterPreset('bandit_roadblock')).not.toBeNull();
            expect(getLyrianEncounterPreset('beast_pack')).not.toBeNull();
            expect(getLyrianEncounterPreset('astra_fiend_lair')).not.toBeNull();
            expect(getLyrianEncounterPreset('armata_colossus_siege')).not.toBeNull();

            const dangers = new Set(listLyrianEncounterPresets().map(p => p.dangerLevel));
            expect(dangers).toEqual(new Set(['F', 'E', 'D', 'C']));
        });

        it('every preset is internally consistent and resolves its roster', () => {
            for (const [id, preset] of Object.entries(LYRIAN_ENCOUNTER_PRESETS)) {
                expect(preset.id, id).toBe(id);
                expect(preset.name).toBeTruthy();
                expect(preset.participants.length).toBeGreaterThan(0);
                expect(preset.tags.length).toBeGreaterThan(0);
                expect(['F', 'E', 'D', 'C']).toContain(preset.dangerLevel);
                expect(['easy', 'medium', 'hard', 'deadly']).toContain(preset.difficulty);
                for (const member of preset.participants) {
                    const enemy = getLyrianEnemyPreset(member.template);
                    expect(enemy, `${id}: unknown enemy template ${member.template}`).not.toBeNull();
                }
            }
        });

        it('every preset difficulty matches its roster cost for a 4-PC party', () => {
            for (const preset of Object.values(LYRIAN_ENCOUNTER_PRESETS)) {
                const evaluation = evaluateLyrianEncounterRoster(
                    preset.participants, 4, preset.partySpiritCore, preset.difficulty,
                );
                expect(
                    evaluation.effectiveDifficulty,
                    `${preset.id} roster costs ${evaluation.rosterPcEquivalents} PC-equivalents`,
                ).toBe(preset.difficulty);
            }
        });

        it('listLyrianEncounterPresets filters by danger level', () => {
            const dangerF = listLyrianEncounterPresets({ dangerLevel: 'F' });
            expect(dangerF.length).toBeGreaterThan(0);
            expect(dangerF.every(p => p.dangerLevel === 'F')).toBe(true);
        });

        it('getLyrianEncounterPreset normalizes case and separators, null for unknown', () => {
            expect(getLyrianEncounterPreset('Goblin-Ambush')?.id).toBe('goblin_ambush');
            expect(getLyrianEncounterPreset('hooge farkers lair')?.id).toBe('hooge_farkers_lair');
            expect(getLyrianEncounterPreset('no_such_encounter')).toBeNull();
        });
    });

    describe('Fort Caen bootstrap match (docs/fort-caen/fort-caen-bootstrap.json)', () => {
        const bootstrap = JSON.parse(readFileSync(BOOTSTRAP_PATH, 'utf-8'));
        const scene3 = bootstrap.scenes.find((s: { id: string }) => s.id === 'scene-3-ambush-in-the-woods');
        const scene5 = bootstrap.scenes.find((s: { id: string }) => s.id === 'scene-5-climax-meeting-hooge');

        it('goblin_ambush mirrors the scene-3 ambush roster (2x Fighter + 1x Tactician)', () => {
            const preset = getLyrianEncounterPreset('goblin_ambush')!;
            expect(preset.sourceSceneId).toBe('scene-3-ambush-in-the-woods');
            expect(preset.dangerLevel).toBe('F');
            expect(preset.partySpiritCore).toBe(1000);

            const expected = parseBootstrapRoster(scene3.combat.roster);
            expect(expected).toEqual([
                { template: 'hobgoblin_fighter', count: 2 },
                { template: 'hobgoblin_tactician', count: 1 },
            ]);
            expect(preset.participants.map(p => ({ template: p.template, count: p.count ?? 1 })))
                .toEqual(expected);
        });

        it('hooge_farkers_lair mirrors the scene-5 climax roster + reinforcement waves', () => {
            const preset = getLyrianEncounterPreset('hooge_farkers_lair')!;
            expect(preset.sourceSceneId).toBe('scene-5-climax-meeting-hooge');

            const expected = parseBootstrapRoster(scene5.combat.roster);
            expect(expected).toEqual([
                { template: 'hooge_farker', count: 1 },
                { template: 'hobgoblin_fighter', count: 5 },
            ]);
            expect(preset.participants.map(p => ({ template: p.template, count: p.count ?? 1 })))
                .toEqual(expected);
            expect(preset.reinforcements).toEqual({
                perRound: '1-2',
                max: 6,
                trigger: scene5.combat.reinforcements.trigger,
            });
        });

        it('Fort Caen encounter templates resolve to the bootstrap bestiary entries', () => {
            const bestiaryIds = new Set(bootstrap.bestiary.map((b: { id: string }) => b.id));
            for (const id of ['hobgoblin_fighter', 'hobgoblin_tactician', 'hooge_farker']) {
                const preset = getLyrianEnemyPreset(id)!;
                expect(preset.sourceId).toBeDefined();
                expect(bestiaryIds.has(preset.sourceId!)).toBe(true);
            }
        });
    });
});

describe('spawn_manage Lyrian actions (P11.2)', () => {
    const ctx = { sessionId: 'p11-2-lyrian-test' };

    beforeEach(async () => {
        closeDb();
        getDb(':memory:');
    });

    afterAll(() => {
        closeDb();
    });

    describe('spawn_lyrian_enemy', () => {
        it('spawns a Fort Caen grunt with full Lyrian derived stats', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_enemy',
                template: 'hobgoblin_fighter',
                position: '5,5',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('spawn_lyrian_enemy');
            expect(data.name).toBe('Hobgoblin Fighter');
            expect(data.unitTier).toBe('grunt');
            expect(data.dangerLevel).toBe('F');
            expect(data.partySpiritCore).toBe(1000);
            expect(data.position).toMatchObject({ x: 5, y: 5 });

            // RB: grunts have "only 2 AP and 1 RP"; derived stats from P3.2.
            const generated = generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 1000 })!;
            expect(data.stats.maxAp).toBe(2);
            expect(data.stats.maxRp).toBe(1);
            expect(data.stats.maxHp).toBe(generated.derived.maxHp);
            expect(data.stats.maxHp).toBe(20 + generated.mainStats.toughness * 10);
            expect(data.stats.maxMana).toBe(6 + generated.mainStats.power);
            expect(data.stats.evasion).toBe(7 + generated.mainStats.agility);
            expect(data.stats.guard).toBe(generated.mainStats.toughness);
            expect(data.stats.speed).toBe(20);
            expect(data.stats.clim).toBe(0);
            expect(mainStatTotal(data.mainStats)).toBe(13);
        });

        it('persists the Lyrian character sheet (mainStats/subStats/unitTier/mana/clim)', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_enemy',
                template: 'hobgoblin_tactician',
                name: 'Crew Tactician',
                position: '2,3',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.name).toBe('Crew Tactician');

            const db = getDb(':memory:');
            const row = db.prepare(
                'SELECT name, hp, max_hp, main_stats_json, sub_stats_json, unit_tier, mana, max_mana, clim, character_type FROM characters WHERE id = ?',
            ).get(data.characterId) as Record<string, unknown>;
            expect(row).toBeDefined();
            expect(row.name).toBe('Crew Tactician');
            expect(row.unit_tier).toBe('heroic');
            expect(row.character_type).toBe('enemy');
            expect(row.clim).toBe(0);

            const mainStats = JSON.parse(row.main_stats_json as string);
            const subStats = JSON.parse(row.sub_stats_json as string);
            expect(mainStatTotal(mainStats)).toBe(18); // heroic band floor at SC 1000
            expect(Object.keys(subStats).sort()).toEqual(
                ['awareness', 'cunning', 'fitness', 'presence', 'reason'],
            );
            // Heroic/boss economy: 4 AP, 2 + Agility RP; HP/mana from derived stats.
            expect(row.max_hp).toBe(20 + mainStats.toughness * 10);
            expect(row.hp).toBe(row.max_hp);
            expect(row.max_mana).toBe(6 + mainStats.power);
            expect(row.mana).toBe(row.max_mana);
        });

        it('honors unitTier and dangerLevel overrides', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_enemy',
                template: 'hobgoblin_fighter',
                unitTier: 'heroic',
                dangerLevel: 'C',
                partySpiritCore: 4500,
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.unitTier).toBe('heroic');
            expect(data.dangerLevel).toBe('C');
            expect(data.spiritCoreStatBonus).toBe(4);
            expect(mainStatTotal(data.mainStats)).toBe(22); // heroic floor 18 + 4
            expect(data.stats.maxAp).toBe(4);
        });

        it('scales stats with party Spirit Core (Danger F-C)', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_enemy',
                template: 'bandit_grunt',
                partySpiritCore: 3500,
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.dangerLevel).toBe('D');
            expect(data.spiritCoreStatBonus).toBe(3);
            expect(mainStatTotal(data.mainStats)).toBe(16); // grunt floor 13 + 3
        });

        it('errors on an unknown Lyrian template', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_enemy',
                template: 'not_a_lyrian_monster',
            }, ctx);
            const data = parseResult(result);
            expect(data.error).toBe(true);
        });
    });

    describe('spawn_lyrian_encounter (Fort Caen)', () => {
        it('spawns the goblin ambush with budget validation + Lyrian tokens', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: 'goblin_ambush',
                partySize: 4,
                seed: 'fc-ambush',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('spawn_lyrian_encounter');
            expect(data.preset).toBe('goblin_ambush');
            expect(data.dangerLevel).toBe('F');

            // Budget: 4-PC medium = 4 PC-equivalents; roster = 2 grunts + 1 heroic = 1.5.
            expect(data.budget.pcEquivalentBudget).toBe(4);
            expect(data.rosterEvaluation.rosterPcEquivalents).toBe(1.5);
            expect(data.rosterEvaluation.meetsBudget).toBe(true);
            expect(data.rosterEvaluation.effectiveDifficulty).toBe('easy');

            const enemies = data.participants.filter((p: { isEnemy: boolean }) => p.isEnemy);
            expect(enemies.length).toBe(3);

            // Persisted characters: 2 grunts (13 stat total) + 1 heroic (18).
            const db = getDb(':memory:');
            const rows = db.prepare(
                'SELECT unit_tier, main_stats_json, max_hp FROM characters WHERE name LIKE ?',
            ).all('Hobgoblin%') as Array<{ unit_tier: string; main_stats_json: string; max_hp: number }>;
            expect(rows.length).toBe(3);
            const tiers = rows.map(r => r.unit_tier).sort();
            expect(tiers).toEqual(['grunt', 'grunt', 'heroic']);
            for (const row of rows) {
                const total = mainStatTotal(JSON.parse(row.main_stats_json));
                expect(total).toBe(row.unit_tier === 'grunt' ? 13 : 18);
            }

            // Persisted encounter: ruleset lyrian + tokens carry full Lyrian state.
            const encRow = db.prepare(
                'SELECT ruleset, tokens FROM encounters WHERE id = ?',
            ).get(data.encounterId) as { ruleset: string; tokens: string };
            expect(encRow.ruleset).toBe('lyrian');
            const tokens = JSON.parse(encRow.tokens) as Array<Record<string, unknown>>;
            expect(tokens.length).toBe(3);
            for (const token of tokens) {
                expect(token.unitTier).toBeDefined();
                expect(token.mainStats).toBeDefined();
                expect(token.evasion).toBe(7 + (token.mainStats as Record<string, number>).agility);
                expect(token.maxAp).toBe(token.unitTier === 'grunt' ? 2 : 4);
                expect(typeof token.maxRp).toBe('number');
                expect(typeof token.speed).toBe('number');
            }
            const gruntToken = tokens.find(t => t.unitTier === 'grunt')!;
            expect(gruntToken.maxRp).toBe(1); // "All grunts should have only 2 AP and 1 RP"
            const heroicToken = tokens.find(t => t.unitTier === 'heroic')!;
            expect(heroicToken.maxRp).toBe(2 + (heroicToken.mainStats as Record<string, number>).agility);
        });

        it('spawns Hooge Farker\'s lair: boss + 5 fighters, boss = 4 PC-equivalents', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: 'hooge_farkers_lair',
                partySize: 4,
                difficulty: 'hard',
                seed: 'fc-hooge',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.rosterEvaluation.rosterPcEquivalents).toBe(5.25); // boss 4 + 5x0.25
            expect(data.rosterEvaluation.meetsBudget).toBe(true); // hard budget = 6

            const db = getDb(':memory:');
            const bossRow = db.prepare(
                "SELECT unit_tier, max_hp FROM characters WHERE name = 'Hooge Farker'",
            ).get() as { unit_tier: string; max_hp: number };
            expect(bossRow.unit_tier).toBe('boss');

            const encRow = db.prepare(
                'SELECT tokens FROM encounters WHERE id = ?',
            ).get(data.encounterId) as { tokens: string };
            const tokens = JSON.parse(encRow.tokens) as Array<Record<string, unknown>>;
            const bossToken = tokens.find(t => t.name === 'Hooge Farker')!;
            expect(bossToken.unitTier).toBe('boss');
            expect(bossToken.maxAp).toBe(4);
            expect(bossToken.maxRp).toBe(2 + (bossToken.mainStats as Record<string, number>).agility);
        });

        it('spawn_encounter routes Lyrian-only preset IDs to the Lyrian path', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_encounter',
                preset: 'hooge_farkers_lair',
                seed: 'route-test',
            }, ctx);
            const data = parseResult(result);
            expect(data.actionType).toBe('spawn_lyrian_encounter');
            expect(data.budget).toBeDefined();
        });

        it('spawn_encounter with ruleset lyrian forces the Lyrian path on a shared ID', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_encounter',
                preset: 'goblin_ambush',
                ruleset: 'lyrian',
                seed: 'route-ruleset-test',
            }, ctx);
            const data = parseResult(result);
            expect(data.actionType).toBe('spawn_lyrian_encounter');
            expect(data.budget).toBeDefined();
        });

        it('legacy 5e presets keep the legacy spawn_encounter path', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_encounter',
                preset: 'goblin_ambush',
                seed: 'legacy-route-test',
            }, ctx);
            const data = parseResult(result);
            expect(data.actionType).toBe('spawn_encounter');
            expect(data.budget).toBeUndefined();
        });

        it('errors on an unknown Lyrian preset', async () => {
            const result = await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: 'no_such_lair',
            }, ctx);
            const data = parseResult(result);
            expect(data.error).toBe(true);
        });
    });

    describe('budget_check', () => {
        it('reports the party-balance budget with danger level and SC band', async () => {
            const result = await handleSpawnManage({
                action: 'budget_check',
                partySize: 4,
                partySpiritCore: 2500,
                difficulty: 'medium',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('budget_check');
            expect(data.budget.partySize).toBe(4);
            expect(data.budget.dangerLevel).toBe('E');
            expect(data.budget.dangerLevelScBand).toEqual({ min: 2000, max: 3000 });
            expect(data.budget.pcEquivalentBudget).toBe(4);
            expect(data.budget.gruntEquivalentBudget).toBe(16);
            expect(data.budget.bossEquivalentBudget).toBe(1);
        });

        it('evaluates a preset roster against the party budget', async () => {
            const result = await handleSpawnManage({
                action: 'budget_check',
                partySize: 4,
                partySpiritCore: 1000,
                difficulty: 'hard',
                preset: 'hooge_farkers_lair',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.rosterEvaluation.rosterPcEquivalents).toBe(5.25);
            expect(data.rosterEvaluation.budget.pcEquivalentBudget).toBe(6);
            expect(data.rosterEvaluation.meetsBudget).toBe(true);
            expect(data.rosterEvaluation.effectiveDifficulty).toBe('hard');

            // Breakdown shows the 1 Boss = 4 PCs + 4 Grunts = 1 PC composition.
            const boss = data.rosterEvaluation.breakdown.find(
                (b: { template: string }) => b.template === 'hooge_farker',
            );
            expect(boss.unitTier).toBe('boss');
            expect(boss.pcEquivalents).toBe(4);
            const grunts = data.rosterEvaluation.breakdown.find(
                (b: { template: string }) => b.template === 'hobgoblin_fighter',
            );
            expect(grunts.count).toBe(5);
            expect(grunts.pcEquivalents).toBeCloseTo(1.25);
        });
    });

    describe('list_presets', () => {
        it('lists Lyrian encounter + enemy presets alongside the legacy 5e registries', async () => {
            const result = await handleSpawnManage({
                action: 'list_presets',
            }, ctx);

            const data = parseResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('list_presets');

            const encounterIds = data.lyrian.encounters.map((e: { id: string }) => e.id);
            expect(encounterIds).toContain('goblin_ambush');
            expect(encounterIds).toContain('hooge_farkers_lair');
            const enemyIds = data.lyrian.enemies.map((e: { id: string }) => e.id);
            expect(enemyIds).toContain('hobgoblin_fighter');
            expect(enemyIds).toContain('hooge_farker');
            expect(data.legacy5e.encounterPresets.length).toBeGreaterThan(15);
            expect(data.legacy5e.creaturePresets.length).toBeGreaterThan(0);
        });
    });

    describe('tool surface', () => {
        it('documents the Lyrian actions in the tool description', () => {
            expect(SpawnManageTool.description).toContain('spawn_lyrian_enemy');
            expect(SpawnManageTool.description).toContain('spawn_lyrian_encounter');
            expect(SpawnManageTool.description).toContain('list_presets');
            expect(SpawnManageTool.description).toContain('budget_check');
            // Legacy actions stay documented.
            expect(SpawnManageTool.description).toContain('spawn_character');
            expect(SpawnManageTool.description).toContain('spawn_encounter');
        });
    });

    describe('Lyrian PC initiative and derived state in spawn_lyrian_encounter (BUG-08)', () => {
        it('uses main_stats_json agility and equipped armor penalties instead of legacy DEX', async () => {
            const { CharacterRepository } = await import('../../src/storage/repos/character.repo.js');
            const { PartyRepository } = await import('../../src/storage/repos/party.repo.js');
            const { InventoryRepository } = await import('../../src/storage/repos/inventory.repo.js');
            const { ItemRepository } = await import('../../src/storage/repos/item.repo.js');
            const { materializeLyrianItem } = await import('../../src/services/lyrian-item.service.js');
            const { randomUUID } = await import('crypto');

            const db = getDb(':memory:');
            const charRepo = new CharacterRepository(db);
            const partyRepo = new PartyRepository(db);
            const inventoryRepo = new InventoryRepository(db);
            const itemRepo = new ItemRepository(db);
            const now = new Date().toISOString();

            const garrickId = randomUUID();
            charRepo.create({
                id: garrickId,
                name: 'Garrick Vance',
                characterType: 'pc',
                hp: 70,
                maxHp: 70,
                mana: 12,
                maxMana: 12,
                mainStats: { power: 6, focus: 3, agility: 4, toughness: 5 },
                subStats: { fitness: 5, cunning: 2, reason: 2, awareness: 4, presence: 3 },
                unitTier: 'pc',
                spiritCore: 400,
                createdAt: now,
                updatedAt: now
            } as any);
            const seraId = randomUUID();
            charRepo.create({
                id: seraId,
                name: 'Sera Vane',
                characterType: 'pc',
                hp: 50,
                maxHp: 50,
                mana: 10,
                maxMana: 10,
                mainStats: { power: 4, focus: 6, agility: 5, toughness: 3 },
                subStats: { fitness: 2, cunning: 4, reason: 5, awareness: 5, presence: 3 },
                unitTier: 'pc',
                spiritCore: 800,
                createdAt: now,
                updatedAt: now
            } as any);

            const armor = materializeLyrianItem(itemRepo, 'armor--medium-');
            inventoryRepo.addItem(garrickId, armor.item.id, 1);
            inventoryRepo.equipItem(garrickId, armor.item.id, 'armor');

            const partyId = randomUUID();
            partyRepo.create({
                id: partyId,
                name: 'Fort Caen Party',
                status: 'active',
                formation: 'standard',
                createdAt: now,
                updatedAt: now
            });
            partyRepo.addMember({
                id: randomUUID(),
                partyId,
                characterId: garrickId,
                role: 'leader',
                isActive: true,
                sharePercentage: 50,
                joinedAt: now
            });
            partyRepo.addMember({
                id: randomUUID(),
                partyId,
                characterId: seraId,
                role: 'member',
                isActive: false,
                sharePercentage: 50,
                joinedAt: now
            });

            const res = parseResult(await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: 'goblin_ambush',
                partyId,
                partySize: 2,
                seed: 'bug-08-init-test'
            }, { sessionId: 'bug-08-session' }));

            expect(res.success).toBe(true);
            const row = db.prepare('SELECT tokens FROM encounters WHERE id = ?')
                .get(res.encounterId) as { tokens: string };
            const tokens = JSON.parse(row.tokens) as Array<any>;
            const garrick = tokens.find(t => t.id === garrickId);
            const sera = tokens.find(t => t.id === seraId);

            // Garrick: Agility 4 - Medium Armor init penalty 2 = +2.
            expect(garrick.initiativeBonus).toBe(2);
            expect(garrick.guard).toBe(7); // Toughness 5 + Medium Armor 2
            expect(garrick.mainStats).toEqual({ power: 6, focus: 3, agility: 4, toughness: 5 });
            // Sera: Agility 5, unarmored = +5.
            expect(sera.initiativeBonus).toBe(5);
        });
    });
});