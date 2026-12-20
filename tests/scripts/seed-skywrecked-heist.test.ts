/**
 * Tests for scripts/seed-skywrecked-heist.ts.
 *
 * The seeder bridges docs/skywrecked-heist/skywrecked-heist-bootstrap.json
 * into a fresh campaign DB through the real Lyrian repositories +
 * consolidated handlers (the seed-fort-caen pattern). These tests pin: a
 * complete fresh seed, bootstrap conformance on every surface
 * (settlement skyship + 10 locations, factions, NPCs incl. Captain Slarix's
 * exact printed Lyrian block, agents + secrets, the 6-crew bestiary
 * templates with printed races, encounter rosters, the Bomb Puzzle skill
 * encounter, quests with the 5,000 Clim negotiated fee, scenes 1–7
 * chained), the pre-seeded encounters PAUSED (rest_manage is never
 * blocked), and idempotency of a re-run.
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
    parseSeedSkywreckedHeistArgs,
    seedSkywreckedHeist,
    type SeedSkywreckedHeistSummary,
} from '../../scripts/seed-skywrecked-heist.js';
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
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'skywrecked-heist', 'skywrecked-heist-bootstrap.json');
const WORLD_ID = 'skywrecked-heist-world';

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

/** Bootstrap roster strings ("captain-slarix-emberwake x1") → { preset id: count }. */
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

describe('seedSkywreckedHeist', () => {
    it('seeds a fresh database completely and conforms to the bootstrap bundle', async () => {
        const boot = loadBootstrap();
        const summary: SeedSkywreckedHeistSummary = await seedSkywreckedHeist(undefined, { log: false });

        // ── World ────────────────────────────────────────────────────────────
        expect(summary.worldId).toBe(WORLD_ID);
        const world = new WorldRepository(db()).findById(summary.worldId);
        expect(world?.name).toBe('Skywrecked Heist');

        // ── Settlement (the Vengeance Gale skyship) + 10 locations as POIs ──
        const poiRepo = new PoiRepository(db());
        const settlementPoi = poiRepo.getById(boot.settlement.id);
        expect(settlementPoi?.name).toBe('The Vengeance Gale');
        expect(settlementPoi?.type).toBe('skyship');
        expect(summary.locationIds).toEqual(boot.locations.map((l: any) => l.id));
        expect(summary.locationIds).toHaveLength(10);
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
            expect(JSON.parse(note.tags)).toContain(`skywrecked-heist:faction:${faction.id}`);
        }
        const settlementNote = db()
            .prepare("SELECT content FROM narrative_notes WHERE tags LIKE '%skywrecked-heist:settlement%'")
            .get() as { content: string };
        expect(settlementNote.content).toContain('Fuse Array');
        expect(settlementNote.content).toContain('5-round countdown');
        const briefNote = db()
            .prepare("SELECT content, visibility FROM narrative_notes WHERE tags LIKE '%skywrecked-heist:player-brief%'")
            .get() as { content: string; visibility: string };
        expect(briefNote.visibility).toBe('player_visible');
        expect(briefNote.content).toContain(boot.player_brief.title);

        // ── NPCs — Slarix carries the exact printed Lyrian block ────────────
        const charRepo = new CharacterRepository(db());
        expect(summary.npcIds).toHaveLength(boot.npcs.length);
        const slarixNpc = boot.npcs.find((n: any) => n.id === 'captain-slarix');
        const slarixSheet = charRepo.findById(summary.npcIds[boot.npcs.indexOf(slarixNpc)]) as any;
        expect(slarixSheet.name).toBe('Captain Slarix, the Emberwake');
        expect(slarixSheet.mainStats).toEqual({
            power: slarixNpc.stats.power,
            focus: slarixNpc.stats.focus,
            agility: slarixNpc.stats.agility,
            toughness: slarixNpc.stats.toughness,
        });
        // The module prints no sub-stats for Slarix → the seeded zeros.
        expect(slarixSheet.subStats).toEqual({ fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 });
        expect(slarixSheet.hp).toBe(slarixNpc.stats.hp);
        expect(slarixSheet.maxHp).toBe(slarixNpc.stats.hp);
        expect(slarixSheet.mana).toBe(slarixNpc.stats.mana);
        expect(slarixSheet.maxMana).toBe(slarixNpc.stats.mana);
        expect(slarixSheet.unitTier).toBe('boss');
        expect(slarixSheet.characterType).toBe('npc');
        expect(slarixSheet.factionId).toBe('land-pirates');
        expect(slarixSheet.race).toBe('Salamander');
        expect(slarixSheet.behavior).toContain('Printed block: HP 50');
        const fyerraSheet = charRepo.findById(summary.npcIds[0]) as any;
        expect(fyerraSheet.name).toBe('Lady Fyerra Volund');
        expect(fyerraSheet.behavior).toContain('The Fallen Noble Engineer');
        expect(fyerraSheet.hp).toBe(20); // profile-only engine HP floor

        // ── Agents — Fyerra + Slarix bound (llm_bindable) ────────────────────
        const agentRepo = new AgentRepository(db());
        const fyerraAgent = agentRepo.findByCharacterId(summary.npcIds[0]);
        const slarixAgent = agentRepo.findByCharacterId(summary.npcIds[1]);
        // P12.2 ladder: no printed sub-stats → reasonless tier for both.
        expect(fyerraAgent?.model).toBe('babbage-002');
        expect(slarixAgent?.model).toBe('babbage-002');
        const slarixSecrets = agentRepo.listSecrets(slarixAgent!.id).map(s => s.content).join('\n');
        expect(slarixSecrets).toContain('Personality:');
        expect(slarixSecrets).toContain('Voice cues:');
        expect(slarixSecrets).toContain('Spark the Fuse');
        expect(slarixSecrets).toContain('The skies shall remember my name');
        const fyerraSecrets = agentRepo.listSecrets(fyerraAgent!.id).map(s => s.content).join('\n');
        expect(fyerraSecrets).toContain('5,000 Clim');

        // ── Bestiary enemy templates — printed races + tiers ────────────────
        const slarixTemplate = charRepo.findById('skywrecked-enemy-captain-slarix') as any;
        expect(slarixTemplate?.characterType).toBe('enemy');
        expect(slarixTemplate?.unitTier).toBe('boss');
        expect(slarixTemplate?.race).toBe('Salamander');
        expect(slarixTemplate?.behavior).toContain('Spark the Fuse');
        expect(slarixTemplate?.behavior).toContain('HP 50');
        const glup = charRepo.findById('skywrecked-enemy-first-mate-glup') as any;
        expect(glup?.race).toBe('Slimefolk');
        expect(glup?.unitTier).toBe('heroic');
        expect(glup?.behavior).toContain('Absorb Impact');
        const flintbun = charRepo.findById('skywrecked-enemy-flintbun-quickpaw') as any;
        expect(flintbun?.race).toBe('Rabbitfolk');
        expect(flintbun?.unitTier).toBe('heroic');
        expect(flintbun?.behavior).toContain('handbomb');
        const skree = charRepo.findById('skywrecked-enemy-skree-cloud-eye') as any;
        expect(skree?.race).toBe('Harpy');
        expect(skree?.unitTier).toBe('heroic');
        expect(skree?.behavior).toContain('Downburst');
        const nia = charRepo.findById('skywrecked-enemy-nia-gravebell') as any;
        expect(nia?.race).toBe('Dullahan');
        expect(nia?.unitTier).toBe('grunt');
        expect(nia?.behavior).toContain('Charge');
        const ogaru = charRepo.findById('skywrecked-enemy-ogaru-gentle-gloom') as any;
        expect(ogaru?.race).toBe('Oni');
        expect(ogaru?.unitTier).toBe('grunt');
        expect(ogaru?.behavior).toContain('Tank Abilities');

        // ── Encounters — rosters match the bootstrap scene rosters, PAUSED ──
        expect(summary.encounterIds).toHaveLength(2);
        const scene4 = boot.scenes.find((s: any) => s.order === 4);
        const scene5 = boot.scenes.find((s: any) => s.order === 5);
        const expected4 = parseBootstrapRoster(scene4.combat.roster);
        const expected5 = parseBootstrapRoster(scene5.combat.roster);
        const actual4 = tally(encounterTokenBaseNames(summary.encounterIds[0]));
        const actual5 = tally(encounterTokenBaseNames(summary.encounterIds[1]));
        for (const [id, count] of Object.entries(expected4)) {
            expect(actual4[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const [id, count] of Object.entries(expected5)) {
            expect(actual5[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        const crewRow = db().prepare('SELECT ruleset, status FROM encounters WHERE id = ?')
            .get(summary.encounterIds[0]) as { ruleset: string; status: string };
        expect(crewRow.ruleset).toBe('lyrian');
        for (const encId of summary.encounterIds) {
            const row = db().prepare('SELECT status, active_token_id FROM encounters WHERE id = ?')
                .get(encId) as { status: string; active_token_id: string | null };
            // Paused pre-seeded templates: rest_manage only blocks on
            // status='active' encounters, so a paused row never blocks rest,
            // and no stray combat engine lingers on Turn 0.
            expect(row.status).toBe('paused');
            expect(row.active_token_id).toBeNull();
            expect(getCombatManager().get(`skywrecked-heist-seeder:${encId}`)).toBeNull();
        }
        expect(
            (db().prepare("SELECT COUNT(*) AS n FROM encounters WHERE status = 'active'").get() as { n: number }).n,
        ).toBe(0);

        // ── Bomb Puzzle skill encounter ─────────────────────────────────────
        expect(summary.skillEncounterId).toBe('bomb-puzzle');
        const scene5Se = scene5.skill_encounter;
        const skillRec = new SkillEncounterRepository(db()).getSkillEncounter('bomb-puzzle')!;
        expect(skillRec.name).toBe(scene5Se.name);
        // Seeded as a paused scene template (Turn-0 guard): the first engine
        // write re-derives status from the Events.
        expect(skillRec.status).toBe('paused');
        expect(skillRec.state.description).toContain('do not start until its scene is reached');
        expect(skillRec.state.events[0].name).toBe(scene5Se.event.name);
        // Mechanical form of "3 successes before 3 failures or 5 rounds":
        // Event HP 3 (cleared at 0), Hazard Counter 3 (failed at 0), DC 14.
        expect(skillRec.state.events[0].hp).toBe(3);
        expect(skillRec.state.events[0].hazardCounter).toBe(3);
        expect(skillRec.state.events[0].dc).toBe(14);
        expect(skillRec.state.events[0].onTurnHazardReduction).toBe(1);
        expect(skillRec.state.events[0].onCritFailHazardReduction ?? 0).toBe(0);
        expect(skillRec.state.participants).toHaveLength(4);

        // ── Quests — 5,000 Clim negotiated fee, no printed EXP ──────────────
        const questRepo = new QuestRepository(db());
        expect(summary.questIds).toEqual(['quest-reclaim-vengeance-gale', 'quest-gem-of-domination']);
        const mainQuest = questRepo.findById('quest-reclaim-vengeance-gale')!;
        expect(mainQuest.name).toBe('Reclaim the Vengeance Gale');
        expect(mainQuest.objectives).toHaveLength(5);
        expect(mainQuest.rewards.clim).toBe(5000);
        expect(mainQuest.rewards.experience).toBe(0);
        expect(mainQuest.rewards.interludePoints).toBe(0);
        expect(mainQuest.description).toContain('5000 Clim per PC');
        expect(mainQuest.giver).toBe(summary.npcIds[0]);
        const gemQuest = questRepo.findById('quest-gem-of-domination')!;
        expect(gemQuest.prerequisites).toEqual(['quest-reclaim-vengeance-gale']);
        expect(gemQuest.objectives).toHaveLength(3);

        // ── Scenes 1–7 — chained, engineState carries the module data ───────
        const sceneRepo = new SceneRepository(db());
        expect(summary.sceneIds).toEqual(boot.scenes.map((s: any) => s.id));
        expect(summary.sceneIds).toHaveLength(7);
        for (const scene of boot.scenes) {
            const row = sceneRepo.findById(scene.id)!;
            expect(row.title).toBe(scene.name);
            expect(row.engineState.order).toBe(scene.order);
        }
        expect(sceneRepo.findById('scene-2-infiltration')!.previousSceneId)
            .toBe('scene-1-mission-briefing');
        expect(sceneRepo.findById('scene-5-bomb-puzzle')!.engineState.skillEncounter.id)
            .toBe('bomb-puzzle');
        expect(sceneRepo.findById('scene-5-bomb-puzzle')!.engineState.skillEncounter.successesRequired)
            .toBe(3);
        expect(sceneRepo.findById('scene-1-mission-briefing')!.participants)
            .toEqual([summary.npcIds[0]]);
        expect(sceneRepo.findById('scene-4-crew-confrontation')!.participants)
            .toEqual([summary.npcIds[1]]);

        // ── Catalog cross-check ──────────────────────────────────────────────
        expect(getLyrianCatalog().provenance.rulesVersion).toBe('0.13.3');
    });

    it('orders listRecent() Scene 1 first and keeps the previousSceneId chain (Turn-0 fix)', async () => {
        const boot = loadBootstrap();
        await seedSkywreckedHeist(undefined, { log: false });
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

    it('seeds the Bomb Puzzle participant slots from the partySize option', async () => {
        for (const partySize of [2, 5] as const) {
            closeDb();
            getDb(':memory:');
            const summary = await seedSkywreckedHeist(undefined, { partySize, log: false });
            const rec = new SkillEncounterRepository(db()).getSkillEncounter(summary.skillEncounterId)!;
            expect(rec.state.participants).toHaveLength(partySize);
        }
    });

    it('is idempotent: a second run duplicates nothing', async () => {
        const first = await seedSkywreckedHeist(undefined, { log: false });
        const counts = snapshotCounts();
        const second = await seedSkywreckedHeist(undefined, { log: false });
        expect(second).toEqual(first);
        expect(snapshotCounts()).toEqual(counts);
    });

    it('aborts when the bundle ruleset drifts from the engine', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'skywrecked-drift-'));
        const path = join(dir, 'drifted-bootstrap.json');
        writeFileSync(path, JSON.stringify({ ...loadBootstrap(), ruleset: 'D&D 5e' }));
        await expect(seedSkywreckedHeist(undefined, { bootstrapPath: path, log: false }))
            .rejects.toThrow(/ruleset/i);
        rmSync(dir, { recursive: true, force: true });
    });

    it('parses both --db-path and --db CLI flags', () => {
        expect(parseSeedSkywreckedHeistArgs(['--db-path', '/tmp/a.db', '--party-size', '3']))
            .toEqual({ dbPath: '/tmp/a.db', partySize: 3, bootstrapPath: undefined });
        expect(parseSeedSkywreckedHeistArgs(['--db', '/tmp/b.db']))
            .toEqual({ dbPath: '/tmp/b.db', partySize: undefined, bootstrapPath: undefined });
        expect(parseSeedSkywreckedHeistArgs(['--db=/tmp/c.db', '--bootstrap=/tmp/boot.json']))
            .toEqual({ dbPath: '/tmp/c.db', partySize: undefined, bootstrapPath: '/tmp/boot.json' });
    });
});