/**
 * Tests for scripts/seed-the-web-of-lies.ts.
 *
 * The seeder bridges docs/the-web-of-lies/the-web-of-lies-bootstrap.json
 * into a fresh campaign DB through the real Lyrian repositories +
 * consolidated handlers (the seed-skywrecked-heist pattern). These tests
 * pin: a complete fresh seed, bootstrap conformance on every surface
 * (settlement the Fairy Dust Tavern + 5 locations, factions, the three
 * profile-only NPCs, agents + secrets incl. Haldren's true identity, the
 * 8-monster bestiary templates, encounter rosters for scenes 3/4/6, the
 * Great Escape skill encounter, quests with the 200 EXP advancement +
 * 1,000 Clim maximum, scenes 1–7 chained), the pre-seeded encounters
 * PAUSED (rest_manage is never blocked), and idempotency of a re-run.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';

import { closeDb, getDb } from '../../src/storage/index.js';
import {
    greatEscapeEventHp,
    parseSeedTheWebOfLiesArgs,
    seedTheWebOfLies,
    type SeedTheWebOfLiesSummary,
} from '../../scripts/seed-the-web-of-lies.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { AgentRepository } from '../../src/storage/repos/agent.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { PoiRepository } from '../../src/storage/repos/poi.repo.js';
import { QuestRepository } from '../../src/storage/repos/quest.repo.js';
import { SceneRepository } from '../../src/storage/repos/scene.repo.js';
import { SkillEncounterRepository } from '../../src/storage/repos/skill-encounter.repo.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog.js';
import { getLyrianEnemyPreset } from '../../src/data/creature-presets.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'the-web-of-lies', 'the-web-of-lies-bootstrap.json');
const WORLD_ID = 'the-web-of-lies-world';

function loadBootstrap(): any {
    return JSON.parse(readFileSync(BOOTSTRAP_PATH, 'utf-8'));
}

function db(): Database.Database {
    return getDb();
}

function rowCount(table: string): number {
    return (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function snapshotCounts(): Record<string, number> {
    const tables = [
        'worlds', 'pois', 'characters', 'narrative_notes', 'agents',
        'agent_secrets', 'quests', 'scenes', 'encounters', 'skill_encounters',
    ];
    return Object.fromEntries(tables.map(t => [t, rowCount(t)]));
}

/** Encounter token names with the spawn handler's " 1"/" 2" instance suffixes stripped. */
function encounterTokenBaseNames(encounterId: string): string[] {
    const row = db().prepare('SELECT tokens FROM encounters WHERE id = ?').get(encounterId) as { tokens: string };
    const tokens = JSON.parse(row.tokens) as Array<{ name: string }>;
    return tokens.map(t => t.name.replace(/ \d+$/, ''));
}

function tally(names: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const name of names) out[name] = (out[name] ?? 0) + 1;
    return out;
}

/** Bootstrap roster strings ("gigas-arachnidia x2") → { preset id: count }. */
function parseBootstrapRoster(roster: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const entry of roster) {
        if (entry.startsWith('(Reserve)')) continue;
        const match = entry.match(/^(.+) x(\d+)$/);
        if (match) out[match[1]] = (out[match[1]] ?? 0) + Number(match[2]);
    }
    return out;
}

beforeEach(() => {
    closeDb();
    getDb(':memory:');
});

afterAll(() => {
    closeDb();
});

describe('seedTheWebOfLies', () => {
    it('seeds a fresh database completely and conforms to the bootstrap bundle', async () => {
        const boot = loadBootstrap();
        const summary: SeedTheWebOfLiesSummary = await seedTheWebOfLies(undefined, { log: false });

        // ── World ────────────────────────────────────────────────────────────
        expect(summary.worldId).toBe(WORLD_ID);
        const world = new WorldRepository(db()).findById(summary.worldId);
        expect(world?.name).toBe('The Web Of Lies');

        // ── Settlement (the Fairy Dust Tavern) + 5 locations as POIs ─────────
        const poiRepo = new PoiRepository(db());
        const settlementPoi = poiRepo.getById(boot.settlement.id);
        expect(settlementPoi?.name).toBe('The Fairy Dust Tavern');
        expect(settlementPoi?.type).toBe('tavern');
        expect(summary.locationIds).toEqual(boot.locations.map((l: any) => l.id));
        expect(summary.locationIds).toHaveLength(5);
        for (const loc of boot.locations) {
            const poi = poiRepo.getById(loc.id);
            expect(poi?.name).toBe(loc.name);
            expect(poi?.type).toBe(loc.kind);
        }

        // ── Factions as narrative notes + settlement + player brief ─────────
        expect(summary.factionIds).toHaveLength(boot.factions.length);
        for (const [i, faction] of boot.factions.entries()) {
            const note = db().prepare('SELECT content, tags FROM narrative_notes WHERE id = ?')
                .get(summary.factionIds[i]) as { content: string; tags: string };
            expect(note.content).toContain(faction.name);
            expect(JSON.parse(note.tags)).toContain(`the-web-of-lies:faction:${faction.id}`);
        }
        const settlementNote = db()
            .prepare("SELECT content FROM narrative_notes WHERE tags LIKE '%the-web-of-lies:settlement%'")
            .get() as { content: string };
        expect(settlementNote.content).toContain('The Herbalist\'s Request');
        expect(settlementNote.content).toContain('The Assassin\'s Watch');
        const briefNote = db()
            .prepare("SELECT content, visibility FROM narrative_notes WHERE tags LIKE '%the-web-of-lies:player-brief%'")
            .get() as { content: string; visibility: string };
        expect(briefNote.visibility).toBe('player_visible');
        expect(briefNote.content).toContain(boot.player_brief.title);

        // ── NPCs — all three are profile-only (engine HP floor 20) ───────────
        const charRepo = new CharacterRepository(db());
        expect(summary.npcIds).toHaveLength(boot.npcs.length);
        const haldrenSheet = charRepo.findById('the-web-of-lies-npc-haldren-valeryn') as any;
        expect(haldrenSheet.name).toBe('Haldren Valeryn');
        expect(haldrenSheet.race).toBe('High Fae');
        expect(haldrenSheet.primaryRace).toBe('fae');
        expect(haldrenSheet.characterClass).toBe('Herbalist');
        expect(haldrenSheet.characterType).toBe('npc');
        expect(haldrenSheet.factionId).toBe('riannon-institute-of-alchemy');
        expect(haldrenSheet.hp).toBe(20); // profile-only engine HP floor
        expect(haldrenSheet.behavior).toContain('Renowned herbalist researcher');
        expect(haldrenSheet.behavior).not.toContain('Malias Cain');
        expect(haldrenSheet.behavior).not.toContain('Murderous Imposter');
        expect(haldrenSheet.behavior).toContain('Quest (quest-herbalists-expedition)');
        const enriSheet = charRepo.findById('the-web-of-lies-npc-enri-maruege') as any;
        expect(enriSheet.race).toBe('Catfolk');
        expect(enriSheet.primaryRace).toBe('chimera');
        expect(enriSheet.characterClass).toBe('Rogue');
        const rudellSheet = charRepo.findById('the-web-of-lies-npc-rudell-farhant') as any;
        expect(rudellSheet.race).toBe('Ancient Marionette');
        expect(rudellSheet.primaryRace).toBe('youkai');
        expect(rudellSheet.characterClass).toBe('Assassin');

        // ── Agents — all three bound (llm_bindable) ──────────────────────────
        const agentRepo = new AgentRepository(db());
        const haldrenAgent = agentRepo.findByCharacterId('the-web-of-lies-npc-haldren-valeryn');
        const enriAgent = agentRepo.findByCharacterId('the-web-of-lies-npc-enri-maruege');
        const rudellAgent = agentRepo.findByCharacterId('the-web-of-lies-npc-rudell-farhant');
        // P12.2 ladder: no printed sub-stats → reasonless tier for all three.
        expect(haldrenAgent?.model).toBe('babbage-002');
        expect(enriAgent?.model).toBe('babbage-002');
        expect(rudellAgent?.model).toBe('babbage-002');
        // Haldren drives the Part 2 climax + the Arachnera transformation.
        expect(haldrenAgent?.autoOnTurn).toBe(true);
        expect(enriAgent?.autoOnTurn).toBe(false);
        const haldrenSecrets = agentRepo.listSecrets(haldrenAgent!.id).map(s => s.content).join('\n');
        expect(haldrenSecrets).toContain('Personality:');
        expect(haldrenSecrets).toContain('Voice cues:');
        expect(haldrenSecrets).toContain('COVER IDENTITY');
        expect(haldrenSecrets).toContain('Malias Cain');
        expect(haldrenSecrets).toContain('Faerie Flash II');
        expect(haldrenSecrets).not.toContain('Curse of Arachnera');
        expect(haldrenSecrets).toContain('demand they drop everything');
        const enriSecrets = agentRepo.listSecrets(enriAgent!.id).map(s => s.content).join('\n');
        expect(enriSecrets).toContain('Produced by the Merchants Guild');
        expect(enriSecrets).toContain('Night Vision');
        const rudellSecrets = agentRepo.listSecrets(rudellAgent!.id).map(s => s.content).join('\n');
        expect(rudellSecrets).toContain('Assassin\'s Greed');
        expect(rudellSecrets).toContain('Thermal Vision');

        // ── Bestiary enemy templates — printed blocks + category-map races ───
        const giantSpider = charRepo.findById('the-web-of-lies-enemy-giant-spider') as any;
        expect(giantSpider?.characterType).toBe('enemy');
        expect(giantSpider?.unitTier).toBe('grunt');
        expect(giantSpider?.race).toBe('Beast');
        expect(giantSpider?.behavior).toContain('HP 30');
        expect(giantSpider?.behavior).toContain('Poison Bite');
        const arachnera = charRepo.findById('the-web-of-lies-enemy-arachnera') as any;
        expect(arachnera?.unitTier).toBe('boss');
        expect(arachnera?.race).toBe('Beast');
        expect(arachnera?.behavior).toContain('HP 135');
        expect(arachnera?.behavior).toContain('Spider Web');
        const summoner = charRepo.findById('the-web-of-lies-enemy-animal-summoner') as any;
        expect(summoner?.unitTier).toBe('heroic');
        expect(summoner?.race).toBe('Human');
        expect(summoner?.behavior).toContain('Summon Beast');
        expect(charRepo.findById('the-web-of-lies-enemy-hunter-spider')?.name).toBe('Hunter Spider');
        expect(charRepo.findById('the-web-of-lies-enemy-rogue')?.name).toBe('Rogue');
        expect(charRepo.findById('the-web-of-lies-enemy-assassin')?.name).toBe('Assassin');
        expect(charRepo.findById('the-web-of-lies-enemy-astral-spider')?.name).toBe('Astral Spider');
        expect(charRepo.findById('the-web-of-lies-enemy-armored-spider')?.name).toBe('Armored Spider');

        // ── Encounters — rosters match the bootstrap scene rosters, PAUSED ──
        expect(summary.encounterIds).toHaveLength(3);
        const scene3 = boot.scenes.find((s: any) => s.order === 3);
        const scene4 = boot.scenes.find((s: any) => s.order === 4);
        const scene6 = boot.scenes.find((s: any) => s.order === 6);
        const expected3 = parseBootstrapRoster(scene3.combat.roster);
        const expected4 = parseBootstrapRoster(scene4.combat.roster);
        const expected6 = parseBootstrapRoster(scene6.combat.roster);
        const actual3 = tally(encounterTokenBaseNames(summary.encounterIds[0]));
        const actual4 = tally(encounterTokenBaseNames(summary.encounterIds[1]));
        const actual6 = tally(encounterTokenBaseNames(summary.encounterIds[2]));
        for (const [id, count] of Object.entries(expected3)) {
            expect(actual3[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const [id, count] of Object.entries(expected4)) {
            expect(actual4[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const [id, count] of Object.entries(expected6)) {
            expect(actual6[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const encId of summary.encounterIds) {
            const row = db().prepare('SELECT ruleset, status, active_token_id FROM encounters WHERE id = ?')
                .get(encId) as { ruleset: string; status: string; active_token_id: string | null };
            expect(row.ruleset).toBe('lyrian');
            // Paused pre-seeded templates: rest_manage only blocks on
            // status='active' encounters, so a paused row never blocks rest,
            // and no stray combat engine lingers on Turn 0.
            expect(row.status).toBe('paused');
            expect(row.active_token_id).toBeNull();
            expect(getCombatManager().get(`the-web-of-lies-seeder:${encId}`)).toBeNull();
        }
        expect(
            (db().prepare("SELECT COUNT(*) AS n FROM encounters WHERE status = 'active'").get() as { n: number }).n,
        ).toBe(0);

        // ── Great Escape skill encounter ─────────────────────────────────────
        expect(summary.skillEncounterId).toBe('great-escape');
        const scene6Se = scene6.skill_encounter;
        const skillRec = new SkillEncounterRepository(db()).getSkillEncounter('great-escape')!;
        expect(skillRec.name).toBe(scene6Se.name);
        // Seeded as a paused scene template (Turn-0 guard): the first engine
        // write re-derives status from the Events.
        expect(skillRec.status).toBe('paused');
        expect(skillRec.state.events[0].name).toBe(scene6Se.event.name);
        // Mechanical form of "Hit Points: 7 (2 players, +1 per additional
        // player)": 4 players → 7 + 1*(4-2) = 9. Hazard Counter 3 (failed
        // at 0), DC 15 (the average_idea tier of the printed guidance).
        expect(greatEscapeEventHp(4)).toBe(9);
        expect(skillRec.state.events[0].hp).toBe(greatEscapeEventHp(4));
        expect(skillRec.state.events[0].hazardCounter).toBe(3);
        expect(skillRec.state.events[0].dc).toBe(15);
        expect(skillRec.state.events[0].onTurn).toBe(scene6Se.event.on_turn);
        expect(skillRec.state.events[0].onFail).toBe(scene6Se.event.on_fail);
        expect(skillRec.state.events[0].onCritFail).toBe(scene6Se.event.on_player_crit_fail);
        expect(skillRec.state.events[0].onTurnHazardReduction).toBe(1);
        expect(skillRec.state.events[0].onCritFailHazardReduction).toBe(1);
        expect(skillRec.state.participants).toHaveLength(4);
        expect(skillRec.state.description).toContain('Turn 1');
        expect(skillRec.state.description).toContain('Turn 2');
        expect(skillRec.state.description).toContain('Turn 3');
        expect(skillRec.state.description).toContain('Character Injuries Table');
        expect(skillRec.state.description).toContain('NOOOOO!');
        expect(skillRec.state.description).toContain('Event HP: 9');
        expect(skillRec.state.description).toContain('do not start until its scene is reached');

        // ── Quests — 200 EXP advancement + 1,000 Clim maximum ────────────────
        const questRepo = new QuestRepository(db());
        expect(summary.questIds).toEqual(['quest-herbalists-expedition', 'quest-ancient-malice']);
        const mainQuest = questRepo.findById('quest-herbalists-expedition')!;
        expect(mainQuest.name).toBe('The Herbalist\'s Expedition');
        expect(mainQuest.objectives).toHaveLength(5);
        expect(mainQuest.rewards.clim).toBe(1000);
        expect(mainQuest.rewards.experience).toBe(200);
        expect(mainQuest.rewards.interludePoints).toBe(0);
        expect(mainQuest.description).toContain('750 Clim per PC');
        expect(mainQuest.description).not.toContain('Summoner Captured / Arachnera Slain');
        const questDmNote = db()
            .prepare("SELECT content, visibility FROM narrative_notes WHERE tags LIKE '%the-web-of-lies:quest-dm-notes%'")
            .get() as { content: string; visibility: string };
        expect(questDmNote.visibility).toBe('dm_only');
        expect(questDmNote.content).toContain('200 Experience Points');
        expect(questDmNote.content).toContain('Summoner Captured / Arachnera Slain');
        expect(mainQuest.giver).toBe('the-web-of-lies-npc-haldren-valeryn');
        const maliceQuest = questRepo.findById('quest-ancient-malice')!;
        expect(maliceQuest.prerequisites).toEqual(['quest-herbalists-expedition']);
        expect(maliceQuest.objectives).toHaveLength(3);
        expect(maliceQuest.description).toContain('An Ancient Malice');

        // ── Scenes 1–7 — chained, engineState carries the module data ───────
        const sceneRepo = new SceneRepository(db());
        expect(summary.sceneIds).toEqual(boot.scenes.map((s: any) => s.id));
        expect(summary.sceneIds).toHaveLength(7);
        for (const scene of boot.scenes) {
            const row = sceneRepo.findById(scene.id)!;
            expect(row.title).toBe(scene.name);
            expect(row.engineState.order).toBe(scene.order);
        }
        expect(sceneRepo.findById('scene-2-hollowfang-cavern')!.previousSceneId)
            .toBe('scene-1-spelunking-plan');
        expect(sceneRepo.findById('scene-6-chasm-of-malice')!.engineState.skillEncounter.id)
            .toBe('great-escape');
        expect(sceneRepo.findById('scene-6-chasm-of-malice')!.engineState.skillEncounter.hpFormula)
            .toBe('7 + 1 * (players - 2)');
        expect(sceneRepo.findById('scene-1-spelunking-plan')!.participants)
            .toEqual([
                'the-web-of-lies-npc-haldren-valeryn',
                'the-web-of-lies-npc-enri-maruege',
            ]);
        // Scene 3 carries the Giant Spider Ambush combat data verbatim.
        expect(sceneRepo.findById('scene-3-giant-spider-ambush')!.engineState.combat.roster)
            .toEqual(['gigas-arachnidia x2', 'armored-spider x2', 'astral-spider x1']);

        // ── Catalog cross-check ──────────────────────────────────────────────
        expect(getLyrianCatalog().provenance.rulesVersion).toBe('0.13.3');
    });

    it('orders listRecent() Scene 1 first and keeps the previousSceneId chain (Turn-0 fix)', async () => {
        const boot = loadBootstrap();
        await seedTheWebOfLies(undefined, { log: false });
        const sceneRepo = new SceneRepository(db());
        // listRecent() is ORDER BY created_at DESC. The seeder stamps Scene 1
        // as the NEWEST scene so the Turn-0 AI DM context window surfaces the
        // opening scene first instead of the climax.
        const ordered = [...boot.scenes].sort((a: any, b: any) => a.order - b.order);
        const recent = sceneRepo.listRecent(WORLD_ID, ordered.length);
        expect(recent.map(s => s.id)).toEqual(ordered.map((s: any) => s.id));
        // The timestamp flip must not disturb the chain: 1 -> 2 -> ... -> N.
        for (let i = 1; i < ordered.length; i++) {
            expect(sceneRepo.findById(ordered[i].id)!.previousSceneId).toBe(ordered[i - 1].id);
        }
    });

    it('seeds the Great Escape participant slots from the partySize option', async () => {
        for (const partySize of [2, 5] as const) {
            closeDb();
            getDb(':memory:');
            const summary = await seedTheWebOfLies(undefined, { partySize, log: false });
            const rec = new SkillEncounterRepository(db()).getSkillEncounter(summary.skillEncounterId)!;
            expect(rec.state.participants).toHaveLength(partySize);
            expect(rec.state.events[0].hp).toBe(greatEscapeEventHp(partySize));
        }
    });

    it('is idempotent: a second run duplicates nothing', async () => {
        const first = await seedTheWebOfLies(undefined, { log: false });
        const counts = snapshotCounts();
        const second = await seedTheWebOfLies(undefined, { log: false });
        expect(second).toEqual(first);
        expect(snapshotCounts()).toEqual(counts);
    });

    it('aborts when the bundle ruleset drifts from the engine', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'web-of-lies-drift-'));
        const path = join(dir, 'drifted-bootstrap.json');
        writeFileSync(path, JSON.stringify({ ...loadBootstrap(), ruleset: 'D&D 5e' }));
        await expect(seedTheWebOfLies(undefined, { bootstrapPath: path, log: false }))
            .rejects.toThrow(/ruleset/i);
        rmSync(dir, { recursive: true, force: true });
    });

    it('parses both --db-path and --db CLI flags', () => {
        expect(parseSeedTheWebOfLiesArgs(['--db-path', '/tmp/a.db', '--party-size', '3']))
            .toEqual({ dbPath: '/tmp/a.db', partySize: 3, bootstrapPath: undefined });
        expect(parseSeedTheWebOfLiesArgs(['--db', '/tmp/b.db']))
            .toEqual({ dbPath: '/tmp/b.db', partySize: undefined, bootstrapPath: undefined });
        expect(parseSeedTheWebOfLiesArgs(['--db=/tmp/c.db', '--bootstrap=/tmp/boot.json']))
            .toEqual({ dbPath: '/tmp/c.db', partySize: undefined, bootstrapPath: '/tmp/boot.json' });
    });
});