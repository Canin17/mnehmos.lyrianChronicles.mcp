/**
 * Tests for scripts/seed-fort-caen.ts (P12.5).
 *
 * The seeder bridges docs/fort-caen/fort-caen-bootstrap.json into a fresh
 * campaign DB through the real Lyrian repositories + consolidated handlers.
 * These tests pin: a complete fresh seed, bootstrap conformance on every
 * surface (settlement/locations, factions, NPCs incl. Hooge Farker's exact
 * printed Lyrian block, agents + secrets, bestiary templates, encounter
 * rosters, the Goblin Chase skill encounter, quests with Clim/EXP/Interlude
 * Point rewards, scenes 1–6 chained), the Goblin Chase HP formula
 * "5 + 2 * (players - 2)" at 2/4/5 players, and idempotency of a re-run.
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
    goblinChaseEventHp,
    parseSeedFortCaenArgs,
    seedFortCaen,
    type SeedFortCaenSummary,
} from '../../scripts/seed-fort-caen.js';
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
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'fort-caen', 'fort-caen-bootstrap.json');
const WORLD_ID = 'fort-caen-world';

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

/** Bootstrap roster strings ("hobgoblin-fighter x2") → { preset id: count }, reserves skipped. */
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

describe('seedFortCaen', () => {
    it('seeds a fresh database completely and conforms to the bootstrap bundle', async () => {
        const boot = loadBootstrap();
        const summary: SeedFortCaenSummary = await seedFortCaen(undefined, { log: false });

        // ── World ────────────────────────────────────────────────────────────
        expect(summary.worldId).toBe(WORLD_ID);
        const world = new WorldRepository(db()).findById(summary.worldId);
        expect(world?.name).toBe('Trouble At Fort Caen');

        // ── Settlement + 7 locations as POIs ────────────────────────────────
        const poiRepo = new PoiRepository(db());
        const settlementPoi = poiRepo.getById(boot.settlement.id);
        expect(settlementPoi?.name).toBe(boot.settlement.name);
        expect(settlementPoi?.type).toBe('settlement');
        expect(summary.locationIds).toEqual(boot.locations.map((l: any) => l.id));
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
            expect(JSON.parse(note.tags)).toContain(`fort-caen:faction:${faction.id}`);
        }
        const settlementNote = db()
            .prepare("SELECT content FROM narrative_notes WHERE tags LIKE '%fort-caen:settlement%'")
            .get() as { content: string };
        expect(settlementNote.content).toContain('Gao Festival');
        const briefNote = db()
            .prepare("SELECT content, visibility FROM narrative_notes WHERE tags LIKE '%fort-caen:player-brief%'")
            .get() as { content: string; visibility: string };
        expect(briefNote.visibility).toBe('player_visible');
        expect(briefNote.content).toContain(boot.player_brief.title);

        // ── NPCs — Hooge Farker carries the exact printed Lyrian block ──────
        const charRepo = new CharacterRepository(db());
        expect(summary.npcIds).toHaveLength(boot.npcs.length);
        const hoogeNpc = boot.npcs.find((n: any) => n.id === 'hooge-farker');
        const hoogeSheet = charRepo.findById(summary.npcIds[boot.npcs.indexOf(hoogeNpc)]) as any;
        expect(hoogeSheet.name).toBe('Hooge Farker');
        expect(hoogeSheet.mainStats).toEqual({
            power: hoogeNpc.stats.power,
            focus: hoogeNpc.stats.focus,
            agility: hoogeNpc.stats.agility,
            toughness: hoogeNpc.stats.toughness,
        });
        expect(hoogeSheet.subStats).toEqual(hoogeNpc.stats.sub_stats);
        expect(hoogeSheet.hp).toBe(hoogeNpc.stats.hp);
        expect(hoogeSheet.maxHp).toBe(hoogeNpc.stats.hp);
        expect(hoogeSheet.mana).toBe(hoogeNpc.stats.mana);
        expect(hoogeSheet.maxMana).toBe(hoogeNpc.stats.mana);
        expect(hoogeSheet.unitTier).toBe('boss');
        expect(hoogeSheet.characterType).toBe('npc');
        expect(hoogeSheet.factionId).toBe('hooge-farker-hobgoblin-crew');
        const mickeySheet = charRepo.findById(summary.npcIds[0]) as any;
        expect(mickeySheet.behavior).toContain('Guard Captain of Fort Caen');

        // ── Agents — Mickey + Hooge bound (llm_bindable), Merchant not ──────
        const agentRepo = new AgentRepository(db());
        const mickeyAgent = agentRepo.findByCharacterId(summary.npcIds[0]);
        const hoogeAgent = agentRepo.findByCharacterId(summary.npcIds[2]);
        const merchantAgent = agentRepo.findByCharacterId(summary.npcIds[1]);
        // P12.2 ladder: Reason 0 → reasonless tier; Hooge Reason 3 → simple_language.
        expect(mickeyAgent?.model).toBe('babbage-002');
        expect(hoogeAgent?.model).toBe('gpt-4');
        expect(merchantAgent).toBeNull();
        const hoogeSecrets = agentRepo.listSecrets(hoogeAgent!.id).map(s => s.content).join('\n');
        expect(hoogeSecrets).toContain('Personality:');
        expect(hoogeSecrets).toContain('Voice cues:');
        expect(hoogeSecrets).toContain('Isolated Strike');
        expect(hoogeSecrets).toContain('peace');
        const mickeySecrets = agentRepo.listSecrets(mickeyAgent!.id).map(s => s.content).join('\n');
        expect(mickeySecrets).toContain('1000 Clim');

        // ── Bestiary enemy templates ─────────────────────────────────────────
        const fighter = charRepo.findById('fort-caen-enemy-hobgoblin-fighter') as any;
        expect(fighter?.characterType).toBe('enemy');
        expect(fighter?.unitTier).toBe('grunt');
        expect(fighter?.behavior).toContain('Regeneration');
        const tactician = charRepo.findById('fort-caen-enemy-hobgoblin-tactician') as any;
        expect(tactician?.unitTier).toBe('heroic');
        expect(tactician?.behavior).toContain('Stratagem: Lightning');
        const hoogeTemplate = charRepo.findById('fort-caen-enemy-hooge-farker') as any;
        expect(hoogeTemplate?.unitTier).toBe('boss');
        expect(hoogeTemplate?.race).toBe('Human');
        expect(hoogeTemplate?.behavior).toContain('Die for me');

        // ── Encounters — rosters match the bootstrap scene rosters ──────────
        expect(summary.encounterIds).toHaveLength(3);
        const scene3 = boot.scenes.find((s: any) => s.order === 3);
        const scene5 = boot.scenes.find((s: any) => s.order === 5);
        const expected3 = parseBootstrapRoster(scene3.combat.roster);
        const expected5 = parseBootstrapRoster(scene5.combat.roster);
        const actual3 = tally(encounterTokenBaseNames(summary.encounterIds[0]));
        const actual5 = tally(encounterTokenBaseNames(summary.encounterIds[2]));
        for (const [id, count] of Object.entries(expected3)) {
            expect(actual3[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const [id, count] of Object.entries(expected5)) {
            expect(actual5[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        const ambushRow = db().prepare('SELECT ruleset, status FROM encounters WHERE id = ?')
            .get(summary.encounterIds[0]) as { ruleset: string; status: string };
        expect(ambushRow.ruleset).toBe('lyrian');
        for (const encId of summary.encounterIds) {
            const row = db().prepare('SELECT status, active_token_id FROM encounters WHERE id = ?')
                .get(encId) as { status: string; active_token_id: string | null };
            expect(row.status).toBe('paused');
            expect(row.active_token_id).toBeNull();
            expect(getCombatManager().get(`fort-caen-seeder:${encId}`)).toBeNull();
        }

        // ── Goblin Chase skill encounter ─────────────────────────────────────
        expect(summary.skillEncounterId).toBe('goblin-chase');
        const scene4 = boot.scenes.find((s: any) => s.order === 4);
        const skillRec = new SkillEncounterRepository(db()).getSkillEncounter('goblin-chase')!;
        expect(skillRec.name).toBe(scene4.skill_encounter.name);
        // Seeded as a paused scene template (Turn-0 guard): the first engine
        // write re-derives status from the Events.
        expect(skillRec.status).toBe('paused');
        expect(skillRec.state.description).toContain('do not start until its scene is reached');
        expect(skillRec.state.events[0].name).toBe(scene4.skill_encounter.event.name);
        expect(skillRec.state.events[0].hp).toBe(goblinChaseEventHp(4));
        expect(skillRec.state.events[0].hazardCounter).toBe(scene4.skill_encounter.event.hazard_counter);
        expect(skillRec.state.events[0].onCritFailHazardReduction).toBe(1);

        // ── Quests — Clim / EXP / Interlude-Point rewards ────────────────────
        const questRepo = new QuestRepository(db());
        expect(summary.questIds).toEqual(['quest-missing-caravans', 'quest-hooge-bounty']);
        const mainQuest = questRepo.findById('quest-missing-caravans')!;
        expect(mainQuest.name).toBe('The Missing Caravans');
        expect(mainQuest.objectives).toHaveLength(3);
        expect(mainQuest.rewards.clim).toBe(2000);
        expect(mainQuest.rewards.experience).toBe(100);
        expect(mainQuest.rewards.interludePoints).toBe(1);
        expect(mainQuest.giver).toBe(summary.npcIds[0]);
        const bounty = questRepo.findById('quest-hooge-bounty')!;
        expect(bounty.prerequisites).toEqual(['quest-missing-caravans']);
        expect(bounty.objectives).toHaveLength(1);
        expect(bounty.objectives[0].target).toBe('hooge-farker');

        // ── Scenes 1–6 — chained, engineState carries the module data ───────
        const sceneRepo = new SceneRepository(db());
        expect(summary.sceneIds).toEqual(boot.scenes.map((s: any) => s.id));
        for (const scene of boot.scenes) {
            const row = sceneRepo.findById(scene.id)!;
            expect(row.title).toBe(scene.name);
            expect(row.engineState.order).toBe(scene.order);
        }
        expect(sceneRepo.findById('scene-2-the-investigation')!.previousSceneId)
            .toBe('scene-1-bread-and-beer-briefing');
        expect(sceneRepo.findById('scene-4-the-mystery-unravels')!.engineState.skillEncounter.id)
            .toBe('goblin-chase');
        expect(sceneRepo.findById('scene-1-bread-and-beer-briefing')!.participants)
            .toEqual([summary.npcIds[0], summary.npcIds[1]]);

        // ── Catalog cross-check ──────────────────────────────────────────────
        expect(getLyrianCatalog().provenance.rulesVersion).toBe('0.13.3');
    });

    it('orders listRecent() Scene 1 first and keeps the previousSceneId chain (Turn-0 fix)', async () => {
        const boot = loadBootstrap();
        await seedFortCaen(undefined, { log: false });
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

    it('scales the Goblin Chase event HP with party size', () => {
        expect(goblinChaseEventHp(2)).toBe(5);
        expect(goblinChaseEventHp(4)).toBe(9);
        expect(goblinChaseEventHp(5)).toBe(11);
    });

    it('seeds the Goblin Chase HP from the partySize option', async () => {
        for (const [partySize, expectedHp] of [[2, 5], [5, 11]] as const) {
            closeDb();
            getDb(':memory:');
            const summary = await seedFortCaen(undefined, { partySize, log: false });
            const rec = new SkillEncounterRepository(db()).getSkillEncounter(summary.skillEncounterId)!;
            expect(rec.state.events[0].hp).toBe(expectedHp);
            expect(rec.state.participants).toHaveLength(partySize);
        }
    });

    it('is idempotent: a second run duplicates nothing', async () => {
        const first = await seedFortCaen(undefined, { log: false });
        const counts = snapshotCounts();
        const second = await seedFortCaen(undefined, { log: false });
        expect(second).toEqual(first);
        expect(snapshotCounts()).toEqual(counts);
    });

    it('aborts when the bundle ruleset drifts from the engine', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'fort-caen-drift-'));
        const path = join(dir, 'drifted-bootstrap.json');
        writeFileSync(path, JSON.stringify({ ...loadBootstrap(), ruleset: 'D&D 5e' }));
        await expect(seedFortCaen(undefined, { bootstrapPath: path, log: false }))
            .rejects.toThrow(/ruleset/i);
        rmSync(dir, { recursive: true, force: true });
    });

    it('parses both --db-path and --db CLI flags (BUG-11)', () => {
        expect(parseSeedFortCaenArgs(['--db-path', '/tmp/a.db', '--party-size', '3']))
            .toEqual({ dbPath: '/tmp/a.db', partySize: 3, bootstrapPath: undefined });
        expect(parseSeedFortCaenArgs(['--db', '/tmp/b.db']))
            .toEqual({ dbPath: '/tmp/b.db', partySize: undefined, bootstrapPath: undefined });
        expect(parseSeedFortCaenArgs(['--db=/tmp/c.db', '--bootstrap=/tmp/boot.json']))
            .toEqual({ dbPath: '/tmp/c.db', partySize: undefined, bootstrapPath: '/tmp/boot.json' });
    });
});
