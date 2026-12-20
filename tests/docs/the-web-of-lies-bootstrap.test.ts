/**
 * Tests for docs/the-web-of-lies/the-web-of-lies-bootstrap.json.
 *
 * The Web Of Lies bootstrap is the machine-readable contract that
 * scripts/seed-the-web-of-lies.ts seeds into the Lyrian MCP engine (the
 * skywrecked-heist-bootstrap.json pattern). These tests pin: JSON
 * validity, the Lyrian v0.13.3 ruleset/source metadata + worldId, zero
 * leftover sibling-module references, the settlement tavern + 5 locations
 * + 4 factions, the three profile-only NPCs (Haldren Valeryn, Enri
 * Maruege, Rudell Farhant), the EXACT module stat blocks for all eight
 * bestiary entries (mirrored by LYRIAN_ENEMY_PRESETS — including the
 * printed typos "R00t"/"o AP" and the out-of-band printed totals), the
 * seven scenes with their skill-check DCs and the Great Escape skill
 * encounter, the quest/reward tables (200 EXP advancement; 1,000 Clim
 * maximum), and the player brief.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getLyrianEnemyPreset } from '../../src/data/creature-presets.js';
import { findLyrianKeyword } from '../../src/content/lyrian-catalog.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'the-web-of-lies', 'the-web-of-lies-bootstrap.json');

const WEB_OF_LIES = [
    { presetId: 'gigas_arachnidia', bootstrapId: 'gigas-arachnidia', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'armored_spider', bootstrapId: 'armored-spider', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'astral_spider', bootstrapId: 'astral-spider', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'hunter_spider', bootstrapId: 'hunter-spider', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'rogue', bootstrapId: 'rogue', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'assassin', bootstrapId: 'assassin', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'animal_summoner', bootstrapId: 'animal-summoner', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'arachnera', bootstrapId: 'arachnera', tier: 'boss', printedType: 'Boss' },
] as const;

function loadBootstrap(): any {
    return JSON.parse(readFileSync(BOOTSTRAP_PATH, 'utf-8'));
}

describe('docs/the-web-of-lies/the-web-of-lies-bootstrap.json', () => {
    let boot: any;

    beforeAll(() => {
        boot = loadBootstrap();
    });

    describe('parses cleanly & metadata', () => {
        it('is valid JSON with a version, ruleset, source, and worldId', () => {
            expect(typeof boot.version).toBe('string');
            expect(boot.version.length).toBeGreaterThan(0);
            expect(boot.ruleset).toBe('Lyrian Chronicles v0.13.3');
            expect(boot.source).toBe('Premade Adventure - The Web Of Lies');
            expect(boot.worldId).toBe('the-web-of-lies-world');
        });

        it('has zero leftover sibling-module references', () => {
            const stripped = JSON.stringify(boot).toLowerCase();
            expect(stripped).not.toContain('bastion');
            expect(stripped).not.toContain('fort-caen');
            expect(stripped).not.toContain('fort caen');
            expect(stripped).not.toContain('skywrecked');
            expect(stripped).not.toContain('vengeance gale');
            expect(stripped).not.toContain('goblin');
            expect(stripped).not.toContain('hooge');
            expect(stripped).not.toContain('slarix');
            // Bastion-only top-level keys are absent from the shape.
            for (const key of ['city', 'bargain_ledger', 'plot_threads', 'timeline', 'pantheon', 'daily_life', 'rpg_mcp_seeds', 'synthesis']) {
                expect(boot).not.toHaveProperty(key);
            }
        });
    });

    describe('settlement — the Fairy Dust Tavern hub', () => {
        it('is the tavern: staff garrison, the Herbalist\'s Request + Assassin\'s Watch events', () => {
            expect(boot.settlement.id).toBe('fairy-dust-tavern');
            expect(boot.settlement.name).toBe('The Fairy Dust Tavern');
            expect(boot.settlement.kind).toBe('tavern');
            expect(boot.settlement.position).toContain('river');
            expect(boot.settlement.position).toContain('Sylvan');
            expect(boot.settlement.garrison.join(' ')).toContain('Enri Maruege');
            const request = boot.settlement.events.find((e: any) => e.id === 'herbalists-request');
            expect(request).toBeDefined();
            expect(request.name).toBe('The Herbalist\'s Request');
            expect(request.skill_check.dc).toBe(15);
            expect(request.lore).toContain('750 Clim');
            const watch = boot.settlement.events.find((e: any) => e.id === 'assassins-watch');
            expect(watch).toBeDefined();
            expect(watch.name).toBe('The Assassin\'s Watch');
            expect(watch.skill_check.dc).toBe(20);
        });
    });

    describe('locations', () => {
        it.each([
            ['great-forests-of-easter', 'The Great Forests of Easter'],
            ['sylvan', 'Sylvan'],
            ['hollowfang-cavern', 'Hollowfang Cavern'],
            ['spider-cave', 'The Spider Cave'],
            ['chasm-of-malice', 'The Chasm Of Malice'],
        ])('contains location %s (%s)', (id, name) => {
            const loc = boot.locations.find((l: any) => l.id === id);
            expect(loc).toBeDefined();
            expect(loc.name).toBe(name);
            expect(typeof loc.summary).toBe('string');
            expect(loc.summary.length).toBeGreaterThan(0);
            expect(Array.isArray(loc.scenes)).toBe(true);
        });

        it('ships exactly 5 locations, every scene location resolves', () => {
            expect(boot.locations).toHaveLength(5);
            const locIds = new Set(boot.locations.map((l: any) => l.id));
            locIds.add(boot.settlement.id);
            for (const scene of boot.scenes) {
                expect(locIds.has(scene.location), `scene ${scene.id} location ${scene.location}`).toBe(true);
            }
        });
    });

    describe('factions', () => {
        it.each([
            ['fae-alliance', 'The Fae Alliance'],
            ['adventurers-guild', 'The Adventurer\'s Guild'],
            ['assassins-guild', 'The Assassin\'s Guild (Telsin)'],
            ['riannon-institute-of-alchemy', 'The Riannon Institute of Alchemy'],
        ])('contains faction %s (%s)', (id, name) => {
            const fac = boot.factions.find((f: any) => f.id === id);
            expect(fac).toBeDefined();
            expect(fac.name).toBe(name);
        });

        it('binds key NPCs: Enri → Guild, Rudell → Telsin guild, Haldren → Riannon Institute', () => {
            const guild = boot.factions.find((f: any) => f.id === 'adventurers-guild');
            expect(guild.key_npc).toBe('enri-maruege');
            const telSin = boot.factions.find((f: any) => f.id === 'assassins-guild');
            expect(telSin.key_npc).toBe('rudell-farhant');
            const institute = boot.factions.find((f: any) => f.id === 'riannon-institute-of-alchemy');
            expect(institute.key_npc).toBe('haldren-valeryn');
            const fae = boot.factions.find((f: any) => f.id === 'fae-alliance');
            expect(fae.key_npc).toBeNull();
        });
    });

    describe('npcs', () => {
        it('contains Haldren Valeryn, Enri Maruege, and Rudell Farhant', () => {
            const ids = boot.npcs.map((n: any) => n.id);
            expect(ids).toContain('haldren-valeryn');
            expect(ids).toContain('enri-maruege');
            expect(ids).toContain('rudell-farhant');
        });

        it('Haldren Valeryn carries the expedition quest terms + the summoner stat block ref (profile-only)', () => {
            const haldren = boot.npcs.find((n: any) => n.id === 'haldren-valeryn');
            expect(haldren.race).toBe('High Fae');
            expect(haldren.primary_race).toBe('fae');
            expect(haldren.role).toContain('Summoner');
            expect(haldren.personality).toContain('Murderous Imposter');
            expect(haldren.goals).toContain('sell their belongings on the black market');
            expect(haldren.voice_cues.length).toBeGreaterThan(3);
            expect(haldren.quest.gives).toBe('quest-herbalists-expedition');
            expect(haldren.quest.terms).toContain('750 Clim');
            expect(haldren.stat_block).toBeNull();
            expect(haldren.stat_block_ref).toBe('animal-summoner');
            expect(haldren.llm_bindable).toBe(true);
        });

        it('Enri Maruege carries the forged certificate + the rogue stat block ref (profile-only)', () => {
            const enri = boot.npcs.find((n: any) => n.id === 'enri-maruege');
            expect(enri.race).toBe('Catfolk');
            expect(enri.primary_race).toBe('chimera');
            expect(enri.role).toContain('rookie adventurer');
            expect(enri.notable_item).toContain('Adventurer\'s Certificate');
            expect(enri.quirk).toContain('secretly follows');
            expect(enri.skills_and_abilities.join(' ')).toContain('Night Vision');
            expect(enri.stat_block).toBeNull();
            expect(enri.stat_block_ref).toBe('rogue');
            expect(enri.llm_bindable).toBe(true);
        });

        it('Rudell Farhant carries the Assassin\'s Greed + the assassin stat block ref (profile-only)', () => {
            const rudell = boot.npcs.find((n: any) => n.id === 'rudell-farhant');
            expect(rudell.race).toBe('Ancient Marionette');
            expect(rudell.primary_race).toBe('youkai');
            expect(rudell.weaknesses).toContain('Assassin\'s Greed');
            expect(rudell.skills_and_abilities.join(' ')).toContain('Thermal Vision');
            expect(rudell.voice_cues.join(' ')).toContain('Mission Complete');
            expect(rudell.stat_block).toBeNull();
            expect(rudell.stat_block_ref).toBe('assassin');
            expect(rudell.llm_bindable).toBe(true);
        });
    });

    describe('bestiary — exact module stat blocks (mirrored by LYRIAN_ENEMY_PRESETS)', () => {
        function bootstrapEntry(id: string): any {
            const entry = boot.bestiary.find((b: any) => b.id === id);
            if (!entry) throw new Error(`bootstrap bestiary entry missing: ${id}`);
            return entry;
        }

        it.each(WEB_OF_LIES)('$presetId mirrors the bootstrap entry $bootstrapId verbatim', (wol) => {
            const preset = getLyrianEnemyPreset(wol.presetId);
            expect(preset).not.toBeNull();
            const entry = bootstrapEntry(wol.bootstrapId);
            expect(preset!.name).toBe(entry.name);
            expect(preset!.sourceId).toBe(entry.id);
            expect(preset!.unitTier).toBe(wol.tier);
            expect(entry.type).toBe(wol.printedType);
            expect(preset!.summary).toBe(entry.summary);
            expect(preset!.tactics).toBe(entry.tactics);
            expect(preset!.equipment).toEqual(entry.equipment);
            expect(preset!.lyrianKeywordRefs).toEqual(entry.lyrian_keyword_refs);

            // Exact printed block, verbatim (conversion notes keep printed
            // values — including the two-value Evasion/Guard pairs and the
            // blank-Mana → 0 normalization).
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

        it('module types map from the printed/derived types (Boss/Elite/Grunt)', () => {
            expect(getLyrianEnemyPreset('gigas_arachnidia')!.unitTier).toBe('grunt');
            expect(getLyrianEnemyPreset('armored_spider')!.unitTier).toBe('grunt');
            expect(getLyrianEnemyPreset('astral_spider')!.unitTier).toBe('grunt');
            expect(getLyrianEnemyPreset('hunter_spider')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('rogue')!.unitTier).toBe('grunt');
            expect(getLyrianEnemyPreset('assassin')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('animal_summoner')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('arachnera')!.unitTier).toBe('boss');
        });

        it('printed typos ride verbatim: the Giant Spider\'s "R00t" keyword and the Rogue\'s "o AP" cost', () => {
            const giantSpider = bootstrapEntry('gigas-arachnidia');
            const webSpray = giantSpider.abilities.find((a: any) => a.name === 'Web Spray');
            expect(webSpray.keywords).toContain('R00t');
            expect(getLyrianEnemyPreset('gigas_arachnidia')!.abilities
                .find((a: any) => a.name === 'Web Spray')!.keywords).toContain('R00t');
            const rogue = bootstrapEntry('rogue');
            const feint = rogue.abilities.find((a: any) => a.name === 'Improved Feint');
            expect(feint.cost).toBe('o AP');
            // The Hunter Spider prints "Type: Heroic Insects" (plural).
            expect(bootstrapEntry('hunter-spider').stats_note).toContain('Heroic Insects');
        });

        it('out-of-band printed totals are kept as printed (Rogue 11, Summoner 17, Arachnera 20)', () => {
            expect(bootstrapEntry('rogue').stats_note).toContain('below the 13 grunt floor');
            expect(bootstrapEntry('animal-summoner').stats_note).toContain('below the 18 heroic floor');
            expect(bootstrapEntry('arachnera').stats_note).toContain('below the 22 boss floor');
            expect(bootstrapEntry('arachnera').stats.hp).toBe(135);
        });

        it('keyword refs resolve against the v0.13.3 catalog', () => {
            for (const entry of boot.bestiary) {
                for (const ref of entry.lyrian_keyword_refs) {
                    expect(findLyrianKeyword(ref), `${entry.id}: ${ref}`).toBeDefined();
                }
            }
        });
    });

    describe('scenes', () => {
        it('contains all seven scenes in order', () => {
            expect(boot.scenes).toHaveLength(7);
            expect(boot.scenes.map((s: any) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
            expect(boot.scenes.map((s: any) => s.id)).toEqual([
                'scene-1-spelunking-plan',
                'scene-2-hollowfang-cavern',
                'scene-3-giant-spider-ambush',
                'scene-4-resting-camp-ambush',
                'scene-5-the-interrogation',
                'scene-6-chasm-of-malice',
                'scene-7-episode-end',
            ]);
        });

        it('scene 1 maps the meeting skill checks to Lyrian skills with DCs (History 15, Negotiation 15, Insight 15/25/25, Perception 20)', () => {
            const scene1 = boot.scenes.find((s: any) => s.order === 1);
            const dcs = scene1.skill_checks.map((c: any) => `${c.lyrian_skill}:${c.dc}`).sort();
            expect(dcs).toEqual([
                'History:15', 'Insight:15', 'Insight:25', 'Insight:25', 'Negotiation:15', 'Perception:20',
            ]);
            expect(scene1.npcs).toEqual(['haldren-valeryn', 'enri-maruege', 'rudell-farhant']);
        });

        it('scene 2 carries the exploration-task DCs (Hidden Beneath 10, Common Knowledge 15, Perception 15, Gathering 10, Mining 15, maze puzzle)', () => {
            const scene2 = boot.scenes.find((s: any) => s.order === 2);
            const checks = scene2.skill_checks.map((c: any) => ({ skill: c.lyrian_skill, dc: c.dc }));
            expect(checks).toContainEqual({ skill: 'Perception', dc: 10 });
            expect(checks).toContainEqual({ skill: 'Common Knowledge', dc: 15 });
            expect(checks).toContainEqual({ skill: 'Perception', dc: 15 });
            expect(checks).toContainEqual({ skill: 'Perception / Survival', dc: 10 });
            expect(checks).toContainEqual({ skill: 'Athletics / Survival', dc: 15 });
            const maze = scene2.skill_checks.find((c: any) => c.module_skill === 'Map Outlining');
            expect(maze.dc).toBeNull();
            expect(scene2.dm_notes.join(' ')).toContain('Square Maze Map Puzzle');
        });

        it('scene 3 carries the Giant Spider Ambush roster + trigger roll', () => {
            const scene3 = boot.scenes.find((s: any) => s.order === 3);
            expect(scene3.combat.roster).toEqual([
                'gigas-arachnidia x2',
                'armored-spider x2',
                'astral-spider x1',
            ]);
            expect(scene3.combat.encounter_start).toContain('descend from the ceiling');
            expect(scene3.dm_notes.join(' ')).toContain('1d100');
            expect(scene3.skill_checks[0].dc).toBe(15);
        });

        it('scene 4 carries the assassin ambush + the hide/negotiate DCs', () => {
            const scene4 = boot.scenes.find((s: any) => s.order === 4);
            expect(scene4.combat.roster).toEqual(['assassin x1']);
            const stealth = scene4.skill_checks.find((c: any) => c.module_skill === 'Hide And Seek');
            expect(stealth.dc).toBe(15);
            expect(stealth.lyrian_skill).toBe('Stealth');
            const talk = scene4.skill_checks.find((c: any) => c.module_skill === 'What Lies Ahead');
            expect(talk.dc).toBe(15);
            expect(talk.effect).toContain('Imposter posing as him');
        });

        it('scene 5 branches into the three whom-to-believe outcomes', () => {
            const scene5 = boot.scenes.find((s: any) => s.order === 5);
            expect(scene5.branching_outcomes).toHaveLength(3);
            expect(scene5.branching_outcomes.map((b: any) => b.id))
                .toEqual(['believe-enri', 'believe-rudell', 'believe-haldren']);
            expect(scene5.skill_checks.map((c: any) => c.dc)).toEqual([25, 20, 15]);
        });

        it('scene 6 carries the Great Escape skill encounter parameters (HP formula, hazard 3, 3 turns, DC 15)', () => {
            const scene6 = boot.scenes.find((s: any) => s.order === 6);
            const se = scene6.skill_encounter;
            expect(se.id).toBe('great-escape');
            expect(se.name).toBe('Skill Encounter: The Great Escape');
            expect(se.event.name).toBe('The Great Escape');
            expect(se.event.hp.formula).toBe('7 + 1 * (players - 2)');
            expect(se.event.hazard_counter).toBe(3);
            expect(se.event.turns).toBe(3);
            expect(se.event.dc_guidance).toEqual({ great_idea: 10, average_idea: 15, difficult_idea: 20, very_difficult_idea: 25 });
            expect(se.event.on_turn).toBe('Reduce the Hazard Counter by 1.');
            expect(se.event.on_fail).toContain('Character Injuries table');
            expect(se.outcomes.success).toContain('NOOOOO!');
            expect(se.outcomes.failure).toContain('20 - meter drop');
            expect(se.character_injuries).toHaveLength(10);
            expect(se.turns).toHaveLength(3);
            expect(scene6.combat.roster).toEqual([
                'animal-summoner x1',
                'gigas-arachnidia x3',
            ]);
            const curse = scene6.skill_checks.find((c: any) => c.module_skill === 'Curse Of Arachnera');
            expect(curse.dc).toBe(20);
            expect(curse.effect).toContain('Arachnera');
        });

        it('scene 7 grants the advancement + findings reward table + 4 story awards', () => {
            const scene7 = boot.scenes.find((s: any) => s.order === 7);
            expect(scene7.rewards.advancement.experience).toBe(200);
            expect(scene7.rewards.clim_table).toHaveLength(6);
            expect(scene7.rewards.maximum_clim.amount).toBe(1000);
            expect(scene7.branching_outcomes).toHaveLength(4);
            expect(scene7.branching_outcomes.map((b: any) => b.id)).toEqual([
                'ending-a-web-of-lies',
                'ending-b-fools-dream',
                'ending-c-assassins-greed',
                'secret-ancient-malice',
            ]);
        });
    });

    describe('quests & rewards (Lyrian Clim + the printed 200 EXP advancement)', () => {
        it('carries the main expedition quest and the Ancient Malice thread', () => {
            expect(boot.quests).toHaveLength(2);
            const main = boot.quests.find((q: any) => q.id === 'quest-herbalists-expedition');
            expect(main.name).toBe('The Herbalist\'s Expedition');
            expect(main.giver).toBe('haldren-valeryn');
            expect(main.status).toBe('main');
            expect(main.objectives).toHaveLength(5);
            expect(main.scenes).toHaveLength(7);
            expect(main.summary).toContain('Story Objective A');
            expect(main.summary).toContain('Story Objective B');
            const malice = boot.quests.find((q: any) => q.id === 'quest-ancient-malice');
            expect(malice.status).toBe('background_thread');
            expect(malice.linked_quest).toBe('quest-herbalists-expedition');
            expect(malice.objectives).toHaveLength(3);
        });

        it('reward tables: 750/300 negotiated fee, 200 EXP advancement, 1,000 Clim maximum, findings table', () => {
            const main = boot.quests.find((q: any) => q.id === 'quest-herbalists-expedition');
            expect(main.rewards.negotiated_fee.clim_per_pc).toBe(750);
            expect(main.rewards.negotiated_fee.dc).toBe(15);
            expect(main.rewards.advancement.experience).toBe(200);
            expect(main.rewards.maximum_clim.amount).toBe(1000);
            expect(main.rewards.clim_table).toHaveLength(6);
            expect(main.rewards.interlude_points).toBe(0);
            expect(boot.rewards.clim.negotiated_fee.amount).toBe(750);
            expect(boot.rewards.clim.negotiated_fee.per_pc).toBe(true);
            expect(boot.rewards.advancement.experience).toBe(200);
            expect(boot.rewards.clim.maximum.amount).toBe(1000);
            expect(boot.rewards.interlude_points).toBe(0);
        });

        it('item rewards: the equipment table, the Web Flask + Spidersilk armor, the custom items, and 4 story awards', () => {
            const equipment = boot.rewards.equipment.map((i: any) => i.item);
            expect(equipment).toContain('Staff (Light)');
            expect(equipment).toContain('Saboteur Thread Daggers (Light)');
            expect(equipment).toContain('Grappling Hook Artifice');
            const artifice = boot.rewards.artifice_items.map((i: any) => i.item);
            expect(artifice).toContain('Web Flask');
            expect(artifice).toContain('Armor (Spidersilk)');
            const custom = boot.rewards.custom_items.map((i: any) => i.item);
            expect(custom).toContain('Pickaxe');
            expect(custom).toContain('Snake Poison Vial');
            expect(boot.rewards.story_awards).toHaveLength(4);
            expect(boot.rewards.story_awards.map((a: any) => a.award)).toEqual([
                'The Web Of Lies',
                "A Fool's Dream",
                'Assassin\'s Greed',
                'An Ancient Malice',
            ]);
        });
    });

    describe('player_brief', () => {
        it('is a trimmed day-one handout with the module level range', () => {
            expect(boot.player_brief.title).toBe('The Web Of Lies — Player Brief');
            expect(boot.player_brief.party).toContain('APL 10');
            expect(boot.player_brief.party).toContain('APL of 8th');
            expect(boot.player_brief.premise).toContain('cave system');
            expect(boot.player_brief.rewards_summary).toContain('200 Experience Points');
            expect(boot.player_brief.handout).toContain('Charles Adams');
        });
    });

    describe('companion docs', () => {
        it('ships the module markdown and the seeding SPEC', () => {
            const dir = join(REPO_ROOT, 'docs', 'the-web-of-lies');
            expect(existsSync(join(dir, '00-module-the-web-of-lies.md'))).toBe(true);
            expect(existsSync(join(dir, 'SPEC.md'))).toBe(true);
            const spec = readFileSync(join(dir, 'SPEC.md'), 'utf-8');
            expect(spec).toContain('scripts/seed-the-web-of-lies.ts');
            const module = readFileSync(join(dir, '00-module-the-web-of-lies.md'), 'utf-8');
            expect(module).toContain('750 Clim');
            expect(module).toContain('Arachnera');
            expect(module).toContain('Great Escape');
            expect(module).toContain('Conversion Notes');
            // P2-style pin: the printed two-value Evasion/Guard pairs are
            // module-internal and kept as printed.
            expect(module).toContain('Evasion: 12/25');
            expect(module).toMatch(/module-internal/i);
        });
    });
});