/**
 * Tests for docs/skywrecked-heist/skywrecked-heist-bootstrap.json.
 *
 * The Skywrecked Heist bootstrap is the machine-readable contract that
 * scripts/seed-skywrecked-heist.ts seeds into the Lyrian MCP engine (the
 * fort-caen-bootstrap.json pattern). These tests pin: JSON validity, the
 * Lyrian v0.13.3 ruleset/source metadata + worldId, zero leftover
 * Fort Caen/Bastion references, the settlement skyship + 10 locations +
 * 4 factions, the NPCs (Fyerra Volund profile-only; Captain Slarix with
 * his exact printed Lyrian block), the EXACT module stat blocks for all
 * six Land Pirates crew entries (mirrored by LYRIAN_ENEMY_PRESETS), the
 * seven scenes with their skill-check DCs, the Bomb Puzzle skill
 * encounter, the quest/reward tables (5,000 Clim per PC negotiated fee;
 * no printed EXP), and the player brief.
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
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'skywrecked-heist', 'skywrecked-heist-bootstrap.json');

const SKYWRECKED = [
    { presetId: 'captain_slarix', bootstrapId: 'captain-slarix-emberwake', tier: 'boss', printedType: 'Boss' },
    { presetId: 'first_mate_glup', bootstrapId: 'first-mate-glup', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'flintbun_quickpaw', bootstrapId: 'flintbun-quickpaw', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'skree_cloud_eye', bootstrapId: 'skree-cloud-eye', tier: 'heroic', printedType: 'Elite' },
    { presetId: 'nia_gravebell', bootstrapId: 'nia-gravebell', tier: 'grunt', printedType: 'Grunt' },
    { presetId: 'ogaru_gentle_gloom', bootstrapId: 'ogaru-gentle-gloom', tier: 'grunt', printedType: 'Grunt' },
] as const;

function loadBootstrap(): any {
    return JSON.parse(readFileSync(BOOTSTRAP_PATH, 'utf-8'));
}

describe('docs/skywrecked-heist/skywrecked-heist-bootstrap.json', () => {
    let boot: any;

    beforeAll(() => {
        boot = loadBootstrap();
    });

    describe('parses cleanly & metadata', () => {
        it('is valid JSON with a version, ruleset, source, and worldId', () => {
            expect(typeof boot.version).toBe('string');
            expect(boot.version.length).toBeGreaterThan(0);
            expect(boot.ruleset).toBe('Lyrian Chronicles v0.13.3');
            expect(boot.source).toBe('Premade Adventure - Skywrecked Heist');
            expect(boot.worldId).toBe('skywrecked-heist-world');
        });

        it('has zero leftover Fort Caen / Bastion references', () => {
            const stripped = JSON.stringify(boot).toLowerCase();
            expect(stripped).not.toContain('bastion');
            expect(stripped).not.toContain('fort-caen');
            expect(stripped).not.toContain('fort caen');
            expect(stripped).not.toContain('hooge');
            expect(stripped).not.toContain('goblin');
            // Bastion-only top-level keys are absent from the shape.
            for (const key of ['city', 'bargain_ledger', 'plot_threads', 'timeline', 'pantheon', 'daily_life', 'rpg_mcp_seeds', 'synthesis']) {
                expect(boot).not.toHaveProperty(key);
            }
        });
    });

    describe('settlement — the Vengeance Gale skyship hub', () => {
        it('is the skyship: 6-crew garrison, fuse array + supply-run events', () => {
            expect(boot.settlement.id).toBe('vengeance-gale');
            expect(boot.settlement.name).toBe('The Vengeance Gale');
            expect(boot.settlement.kind).toBe('skyship');
            expect(boot.settlement.position).toContain('mountain pass');
            expect(boot.settlement.garrison).toHaveLength(6);
            expect(boot.settlement.garrison.join(' ')).toContain('Captain Slarix');
            const fuse = boot.settlement.events.find((e: any) => e.id === 'fuse-array');
            expect(fuse).toBeDefined();
            expect(fuse.name).toBe('The Fuse Array');
            expect(fuse.skill_check.dc).toBe(14);
            const supply = boot.settlement.events.find((e: any) => e.id === 'supply-runs');
            expect(supply).toBeDefined();
            expect(supply.skill_check.dc).toBe(13);
        });
    });

    describe('locations', () => {
        it.each([
            ['adventurers-guild-hall', "Adventurer's Guild Hall"],
            ['guild-grounds', "Adventurer's Guild Grounds"],
            ['mountain-pass-outpost', 'Mountain Pass & Ruined Outpost'],
            ['vengeance-gale-deck', 'Vengeance Gale — Deck 1'],
            ['captains-quarters', "Captain's Quarters"],
            ['engine-compartment', 'Engine Compartment'],
            ['treasure-room', 'Treasure Room'],
            ['bridge', 'Control Bridge'],
            ['crew-quarters', 'Crew Quarters'],
            ['cargo-hold', 'Cargo Hold'],
        ])('contains location %s (%s)', (id, name) => {
            const loc = boot.locations.find((l: any) => l.id === id);
            expect(loc).toBeDefined();
            expect(loc.name).toBe(name);
            expect(typeof loc.summary).toBe('string');
            expect(loc.summary.length).toBeGreaterThan(0);
            expect(Array.isArray(loc.scenes)).toBe(true);
        });

        it('ships exactly 10 locations, every scene location resolves', () => {
            expect(boot.locations).toHaveLength(10);
            const locIds = new Set(boot.locations.map((l: any) => l.id));
            locIds.add(boot.settlement.id);
            for (const scene of boot.scenes) {
                expect(locIds.has(scene.location), `scene ${scene.id} location ${scene.location}`).toBe(true);
            }
        });
    });

    describe('factions', () => {
        it.each([
            ['land-pirates', 'The Land Pirates'],
            ['adventurers-guild', "Adventurer's Guild"],
            ['volund-house', 'House Volund'],
            ['the-crown', 'The Crown'],
        ])('contains faction %s (%s)', (id, name) => {
            const fac = boot.factions.find((f: any) => f.id === id);
            expect(fac).toBeDefined();
            expect(fac.name).toBe(name);
        });

        it('binds key NPCs: Slarix → Land Pirates, Fyerra → House Volund', () => {
            const pirates = boot.factions.find((f: any) => f.id === 'land-pirates');
            expect(pirates.key_npc).toBe('captain-slarix');
            const house = boot.factions.find((f: any) => f.id === 'volund-house');
            expect(house.key_npc).toBe('fyerra-volund');
        });
    });

    describe('npcs', () => {
        it('contains Lady Fyerra Volund and Captain Slarix', () => {
            const ids = boot.npcs.map((n: any) => n.id);
            expect(ids).toContain('fyerra-volund');
            expect(ids).toContain('captain-slarix');
        });

        it('Fyerra Volund carries profile, quest terms, and voice cues (profile-only)', () => {
            const fyerra = boot.npcs.find((n: any) => n.id === 'fyerra-volund');
            expect(fyerra.role).toContain('Fallen Noble Engineer');
            expect(fyerra.personality).toContain('no time for pleasantries');
            expect(fyerra.weaknesses.length).toBeGreaterThan(0);
            expect(fyerra.goals).toContain('Vengeance Gale');
            expect(fyerra.voice_cues.length).toBeGreaterThan(3);
            expect(fyerra.notable_item).toContain('pocket watch');
            expect(fyerra.quest.gives).toBe('quest-reclaim-vengeance-gale');
            expect(fyerra.quest.terms).toContain('5,000 Clim');
            expect(fyerra.stat_block).toBeNull();
            expect(fyerra.llm_bindable).toBe(true);
        });

        it('Captain Slarix carries the exact printed Lyrian block + crew roster', () => {
            const slarix = boot.npcs.find((n: any) => n.id === 'captain-slarix');
            expect(slarix.race).toBe('Salamander');
            expect(slarix.stat_block_ref).toBe('captain-slarix-emberwake');
            expect(slarix.stats).toMatchObject({
                type: 'Boss',
                hp: 50,
                ap: 5,
                rp: 10,
                mana: 11,
                initiative: '+8',
                evasion: '15',
                guard: '3',
                dodge: '31',
                block: '6',
                speed_ft: 20,
                focus: 8,
                power: 5,
                agility: 8,
                toughness: 6,
                light_attack: '+8 Accuracy, 1d4+4',
                heavy_attack: '+8 Accuracy, 2d6+8',
            });
            // The module prints no sub-stats for Slarix.
            expect(slarix.stats.sub_stats).toBeUndefined();
            expect(slarix.encounter.scene).toBe('scene-4-crew-confrontation');
            expect(slarix.encounter.roster).toHaveLength(6);
            expect(slarix.llm_bindable).toBe(true);
        });
    });

    describe('bestiary — exact module stat blocks (mirrored by LYRIAN_ENEMY_PRESETS)', () => {
        function bootstrapEntry(id: string): any {
            const entry = boot.bestiary.find((b: any) => b.id === id);
            if (!entry) throw new Error(`bootstrap bestiary entry missing: ${id}`);
            return entry;
        }

        it.each(SKYWRECKED)('$presetId mirrors the bootstrap entry $bootstrapId verbatim', (sw) => {
            const preset = getLyrianEnemyPreset(sw.presetId);
            expect(preset).not.toBeNull();
            const entry = bootstrapEntry(sw.bootstrapId);
            expect(preset!.name).toBe(entry.name);
            expect(preset!.sourceId).toBe(entry.id);
            expect(preset!.unitTier).toBe(sw.tier);
            expect(entry.type).toBe(sw.printedType);
            expect(preset!.summary).toBe(entry.summary);
            expect(preset!.tactics).toBe(entry.tactics);
            expect(preset!.equipment).toEqual(entry.equipment);
            expect(preset!.lyrianKeywordRefs).toEqual(entry.lyrian_keyword_refs);

            // Exact printed block, verbatim (conversion notes keep printed
            // values — including the two-value Evasion/Guard pairs for
            // Nia/Ogaru and the blank-Mana → 0 normalization).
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
            expect(getLyrianEnemyPreset('captain_slarix')!.unitTier).toBe('boss');
            expect(getLyrianEnemyPreset('first_mate_glup')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('flintbun_quickpaw')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('skree_cloud_eye')!.unitTier).toBe('heroic');
            expect(getLyrianEnemyPreset('nia_gravebell')!.unitTier).toBe('grunt');
            expect(getLyrianEnemyPreset('ogaru_gentle_gloom')!.unitTier).toBe('grunt');
        });

        it('Slarix keeps the Spark the Fuse reaction + Fyerra history; Nia keeps Athletics +9', () => {
            const slarix = bootstrapEntry('captain-slarix-emberwake');
            expect(slarix.tactics).toContain('Spark the Fuse');
            expect(slarix.summary).toContain('used to date');
            expect(getLyrianEnemyPreset('captain_slarix')!.tactics).toContain('Spark the Fuse');
            const nia = bootstrapEntry('nia-gravebell');
            expect(nia.skills).toEqual({ athletics: '+9' });
            expect(getLyrianEnemyPreset('nia_gravebell')!.skills).toEqual({ athletics: '+9' });
            // Ogaru's printed "Tank Abilities" block has no module detail —
            // the tactics text rides as the ability description.
            const ogaru = bootstrapEntry('ogaru-gentle-gloom');
            expect(ogaru.abilities[0].name).toBe('Tank Abilities');
            expect(ogaru.abilities[0].description.length).toBeGreaterThan(0);
        });

        it('keyword refs: Slarix\'s resolve; Skree\'s "wind" is module-only (kept verbatim)', () => {
            const slarix = bootstrapEntry('captain-slarix-emberwake');
            for (const ref of slarix.lyrian_keyword_refs) {
                expect(findLyrianKeyword(ref), ref).toBeDefined();
            }
            const skree = bootstrapEntry('skree-cloud-eye');
            expect(skree.lyrian_keyword_refs).toContain('lock-on');
            expect(findLyrianKeyword('lock-on')).toBeDefined();
            // The v0.13.3 catalog warns "Unrecognized keyword \"Wind\"
            // (11 abilities)" — the module-only string is kept verbatim.
            expect(findLyrianKeyword('wind')).toBeUndefined();
        });
    });

    describe('scenes', () => {
        it('contains all seven scenes in order', () => {
            expect(boot.scenes).toHaveLength(7);
            expect(boot.scenes.map((s: any) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
            expect(boot.scenes.map((s: any) => s.id)).toEqual([
                'scene-1-mission-briefing',
                'scene-2-infiltration',
                'scene-3-treasure-room-secret',
                'scene-4-crew-confrontation',
                'scene-5-bomb-puzzle',
                'scene-6-escape-sequence',
                'scene-7-ember-and-crown',
            ]);
        });

        it('scene 1 maps the briefing skill checks to Lyrian skills with DCs (Insight 13, Perception 12, Negotiation 15, Artifice 14, History 12)', () => {
            const scene1 = boot.scenes.find((s: any) => s.order === 1);
            const dcs = scene1.skill_checks.map((c: any) => `${c.lyrian_skill}:${c.dc}`).sort();
            expect(dcs).toEqual([
                'Artifice:14', 'History:12', 'Insight:13', 'Negotiation:15', 'Perception:12',
            ].sort());
            expect(scene1.npcs).toEqual(['fyerra-volund']);
        });

        it('scene 2 carries the three infiltration option DC ranges + the ramp encounter', () => {
            const scene2 = boot.scenes.find((s: any) => s.order === 2);
            const ranges = scene2.skill_checks
                .filter((c: any) => typeof c.dc === 'string')
                .map((c: any) => c.dc);
            expect(ranges).toContain('13-15');
            expect(ranges).toContain('14-16');
            expect(ranges).toContain('12-14');
            const stealth = scene2.skill_checks.find((c: any) => c.module_skill === 'Stealth (Infiltration Encounter)');
            expect(stealth.dc).toBe(14);
        });

        it('scene 4 crew confrontation is the full 6-crew roster with the 5-round tension timer', () => {
            const scene4 = boot.scenes.find((s: any) => s.order === 4);
            expect(scene4.combat.roster).toEqual([
                'captain-slarix-emberwake x1',
                'first-mate-glup x1',
                'flintbun-quickpaw x1',
                'skree-cloud-eye x1',
                'nia-gravebell x1',
                'ogaru-gentle-gloom x1',
            ]);
            expect(scene4.combat.tension_timer.rounds).toBe(5);
            expect(scene4.combat.tension_timer.collapse).toContain('3 or more bombs');
            expect(scene4.npcs).toEqual(['captain-slarix']);
        });

        it('scene 5 carries the Bomb Puzzle skill encounter parameters (3/3/5, DC 14)', () => {
            const scene5 = boot.scenes.find((s: any) => s.order === 5);
            const se = scene5.skill_encounter;
            expect(se.id).toBe('bomb-puzzle');
            expect(se.name).toBe('Skill Encounter: 5 Rounds to Boom');
            expect(se.event.name).toBe('Skycore Bomb');
            expect(se.event.hp.successes_required).toBe(3);
            expect(se.event.hazard_counter).toBe(3);
            expect(se.event.turns).toBe(5);
            expect(se.event.dc).toBe(14);
            expect(se.event.on_turn).toContain('One character works on the bomb per turn');
            expect(se.outcomes.success).toContain('disarmed');
            expect(se.outcomes.failure).toContain('Detonation');
            // The six printed puzzle skill DCs.
            const dcs = scene5.skill_checks.map((c: any) => `${c.module_skill.split(' ')[0]}:${c.dc}`).sort();
            expect(dcs).toEqual([
                'Artifice:14', 'Artisan:13', 'Elemental:13', 'Insight:14', 'Perception:12', 'Roguecraft:15',
            ].sort());
            expect(scene5.combat.roster).toEqual(['flintbun-quickpaw x1']);
        });

        it('scene 6 branches into explosion vs controller-secured with the keep-or-return pay table', () => {
            const scene6 = boot.scenes.find((s: any) => s.order === 6);
            expect(scene6.branching_outcomes).toHaveLength(2);
            expect(scene6.branching_outcomes[0].id).toBe('bomb-explodes');
            expect(scene6.branching_outcomes[1].id).toBe('controller-secured');
            expect(scene6.rewards.return_ship_and_controller).toContain('5,000 Clim');
            expect(scene6.skill_checks.some((c: any) => c.dc === 18)).toBe(true);
        });

        it('scene 7 final scene grants the hand-over reward table (5,000 Clim + item + favor)', () => {
            const scene7 = boot.scenes.find((s: any) => s.order === 7);
            expect(scene7.rewards.hand_over.clim_per_pc).toBe(5000);
            expect(scene7.rewards.hand_over.item).toContain('magic item');
            expect(scene7.rewards.refuse.clim_per_pc).toBe(0);
            expect(scene7.skill_checks[0].dc).toBe(18);
            expect(scene7.npcs).toEqual(['fyerra-volund']);
        });
    });

    describe('quests & rewards (Lyrian Clim; no printed EXP)', () => {
        it('carries the main reclamation quest and the Gem thread', () => {
            expect(boot.quests).toHaveLength(2);
            const main = boot.quests.find((q: any) => q.id === 'quest-reclaim-vengeance-gale');
            expect(main.name).toBe('Reclaim the Vengeance Gale');
            expect(main.giver).toBe('fyerra-volund');
            expect(main.status).toBe('main');
            expect(main.objectives).toHaveLength(5);
            expect(main.scenes).toHaveLength(7);
            const gem = boot.quests.find((q: any) => q.id === 'quest-gem-of-domination');
            expect(gem.status).toBe('background_thread');
            expect(gem.linked_quest).toBe('quest-reclaim-vengeance-gale');
            expect(gem.objectives).toHaveLength(3);
        });

        it('Clim rewards: 5,000/PC negotiated fee + hand-over table + keep-or-return options', () => {
            const main = boot.quests.find((q: any) => q.id === 'quest-reclaim-vengeance-gale');
            expect(main.rewards.negotiated_fee.clim_per_pc).toBe(5000);
            expect(main.rewards.negotiated_fee.dc).toBe(15);
            expect(main.rewards.hand_over.clim_per_pc).toBe(5000);
            expect(main.rewards.hand_over.item).toContain('magic item');
            expect(Object.keys(main.rewards.keep_or_return)).toContain('bargain');
            expect(main.rewards.interlude_points).toBe(0);
            expect(boot.rewards.clim.negotiated_fee.amount).toBe(5000);
            expect(boot.rewards.clim.negotiated_fee.per_pc).toBe(true);
            expect(boot.rewards.interlude_points).toBe(0);
        });

        it('item rewards: Skyhelm Controller, Gem of Domination, the ship, and the custom upgrade', () => {
            const items = boot.rewards.items.map((i: any) => i.item);
            expect(items).toContain('Skyhelm Controller');
            expect(items).toContain('Gem of Domination');
            expect(items).toContain('The Vengeance Gale');
            expect(items).toContain('Custom crafted magic item or upgrade');
            // The module prints no EXP table (mid-to-high module).
            expect(boot.rewards.exp.note).toContain('prints no EXP');
        });
    });

    describe('player_brief', () => {
        it('is a trimmed day-one handout with the module level range', () => {
            expect(boot.player_brief.title).toBe('Skywrecked Heist — Player Brief');
            expect(boot.player_brief.party).toContain('11-16ish');
            expect(boot.player_brief.premise).toContain('Vengeance Gale');
            expect(boot.player_brief.rewards_summary).toContain('5,000 Clim per PC');
            expect(boot.player_brief.handout).toContain('Land Pirates');
        });
    });

    describe('companion docs', () => {
        it('ships the module markdown and the seeding SPEC', () => {
            const dir = join(REPO_ROOT, 'docs', 'skywrecked-heist');
            expect(existsSync(join(dir, '00-module-skywrecked-heist.md'))).toBe(true);
            expect(existsSync(join(dir, 'SPEC.md'))).toBe(true);
            const spec = readFileSync(join(dir, 'SPEC.md'), 'utf-8');
            expect(spec).toContain('scripts/seed-skywrecked-heist.ts');
            const module = readFileSync(join(dir, '00-module-skywrecked-heist.md'), 'utf-8');
            expect(module).toContain('5,000 Clim');
            expect(module).toContain('Spark the Fuse');
            expect(module).toContain('Gem of Domination');
            expect(module).toContain('Conversion Notes');
            // P2-style pin: Nia's printed two-value Evasion/Guard pairs are
            // module-internal and kept as printed.
            expect(module).toContain('Evasion: 8/17');
            expect(module).toMatch(/module-internal/i);
        });
    });
});