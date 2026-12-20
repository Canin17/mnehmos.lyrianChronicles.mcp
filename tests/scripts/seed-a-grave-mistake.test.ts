/**
 * Tests for scripts/seed-a-grave-mistake.ts.
 *
 * The seeder bridges docs/a-grave-mistake/a-grave-mistake-bootstrap.json into
 * a fresh campaign DB through the real Lyrian repositories + consolidated
 * handlers — the same pattern as tests/scripts/seed-fort-caen.test.ts.
 * These tests pin: a complete fresh seed, bootstrap conformance on every
 * surface (settlement/locations, factions, NPCs incl. Tamasvie Murta's exact
 * printed Necromancer block, agents + secrets, bestiary templates, encounter
 * rosters, the Gargoyle Chase + Door Transcription skill encounters, quests
 * with Clim/EXP/Interlude Point rewards, scenes 1–8 chained), the skill
 * encounter HP formulas "6 + 2 * (players - 2)" (Gargoyle Chase) and
 * "3 + 2 * (players - 3)" (Door Transcription), the paused pre-seeded
 * encounters (rest_manage is not blocked), and idempotency of a re-run.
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
    doorTranscriptionEventHp,
    gargoyleChaseEventHp,
    parseSeedAGraveMistakeArgs,
    seedAGraveMistake,
    type SeedAGraveMistakeSummary,
} from '../../scripts/seed-a-grave-mistake.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { handleRestManage } from '../../src/server/consolidated/rest-manage.js';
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
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'a-grave-mistake', 'a-grave-mistake-bootstrap.json');
const WORLD_ID = 'a-grave-mistake-world';
/** Matches the seeder's internal session id (encounter CombatManager keys). */
const SESSION_ID = 'a-grave-mistake-seeder';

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

/** Encounter token ids (character ids) in roster order. */
function encounterTokenIds(encounterId: string): string[] {
    const row = db().prepare('SELECT tokens FROM encounters WHERE id = ?').get(encounterId) as { tokens: string };
    const tokens = JSON.parse(row.tokens) as Array<{ id: string }>;
    return tokens.map(t => t.id);
}

function tally(names: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const name of names) out[name] = (out[name] ?? 0) + 1;
    return out;
}

/** Bootstrap roster strings ("zombie x2") → { preset id: count }. */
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

describe('seedAGraveMistake', () => {
    it('seeds a fresh database completely and conforms to the bootstrap bundle', async () => {
        const boot = loadBootstrap();
        const summary: SeedAGraveMistakeSummary = await seedAGraveMistake(undefined, { log: false });

        // ── World ────────────────────────────────────────────────────────────
        expect(summary.worldId).toBe(WORLD_ID);
        const world = new WorldRepository(db()).findById(summary.worldId);
        expect(world?.name).toBe('A Grave Mistake');

        // ── Settlement + 4 locations as POIs ────────────────────────────────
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
            expect(JSON.parse(note.tags)).toContain(`a-grave-mistake:faction:${faction.id}`);
        }
        const settlementNote = db()
            .prepare("SELECT content FROM narrative_notes WHERE tags LIKE '%a-grave-mistake:settlement%'")
            .get() as { content: string };
        expect(settlementNote.content).toContain('Woodcutter');
        expect(settlementNote.content).toContain('Eldric Holloway');
        const briefNote = db()
            .prepare("SELECT content, visibility FROM narrative_notes WHERE tags LIKE '%a-grave-mistake:player-brief%'")
            .get() as { content: string; visibility: string };
        expect(briefNote.visibility).toBe('player_visible');
        expect(briefNote.content).toContain(boot.player_brief.title);

        // ── NPCs — Tamasvie Murta carries the exact printed Lyrian block ────
        const charRepo = new CharacterRepository(db());
        expect(summary.npcIds).toHaveLength(boot.npcs.length);
        const tamasvieNpc = boot.npcs.find((n: any) => n.id === 'tamasvie-murta');
        const tamasvieSheet = charRepo.findById(summary.npcIds[boot.npcs.indexOf(tamasvieNpc)]) as any;
        expect(tamasvieSheet.name).toBe('Tamasvie Murta');
        expect(tamasvieSheet.mainStats).toEqual({
            power: tamasvieNpc.stats.power,
            focus: tamasvieNpc.stats.focus,
            agility: tamasvieNpc.stats.agility,
            toughness: tamasvieNpc.stats.toughness,
        });
        expect(tamasvieSheet.subStats).toEqual(tamasvieNpc.stats.sub_stats);
        expect(tamasvieSheet.hp).toBe(tamasvieNpc.stats.hp);
        expect(tamasvieSheet.maxHp).toBe(tamasvieNpc.stats.hp);
        expect(tamasvieSheet.mana).toBe(tamasvieNpc.stats.mana);
        expect(tamasvieSheet.maxMana).toBe(tamasvieNpc.stats.mana);
        // Printed "Elite Humanoid" → heroic (RB tier mapping).
        expect(tamasvieSheet.unitTier).toBe('heroic');
        expect(tamasvieSheet.characterType).toBe('npc');
        expect(tamasvieSheet.factionId).toBe('cult-of-heira');
        expect(tamasvieSheet.behavior).toContain('Elite Humanoid');
        expect(tamasvieSheet.behavior).toContain('Printed block');
        const eldricSheet = charRepo.findById(summary.npcIds[0]) as any;
        expect(eldricSheet.name).toBe('Eldric Holloway');
        expect(eldricSheet.behavior).toContain('The Woodcutter');
        // Profile-only NPCs: the module prints no numeric block → engine HP floor.
        expect(eldricSheet.hp).toBe(20);

        // ── Agents — Eldric, Liliana, Tamasvie bound (llm_bindable) ─────────
        const agentRepo = new AgentRepository(db());
        const eldricAgent = agentRepo.findByCharacterId(summary.npcIds[0]);
        const lilianaAgent = agentRepo.findByCharacterId(summary.npcIds[1]);
        const tamasvieAgent = agentRepo.findByCharacterId(summary.npcIds[2]);
        const lizbethAgent = agentRepo.findByCharacterId(summary.npcIds[3]);
        // P12.2 ladder: profile-only NPCs → reasonless tier (babbage-002);
        // Tamasvie Reason 7 → seasoned tier.
        expect(eldricAgent?.model).toBe('babbage-002');
        expect(lilianaAgent?.model).toBe('babbage-002');
        expect(tamasvieAgent?.model).toBe('gpt-4.1-mini');
        expect(lizbethAgent).toBeNull();
        // Tamasvie drives the climax — auto-on-turn; the social NPCs do not.
        expect(tamasvieAgent?.autoOnTurn).toBe(true);
        expect(eldricAgent?.autoOnTurn).toBe(false);
        const tamasvieSecrets = agentRepo.listSecrets(tamasvieAgent!.id).map(s => s.content).join('\n');
        expect(tamasvieSecrets).toContain('Personality:');
        expect(tamasvieSecrets).toContain('Voice cues:');
        expect(tamasvieSecrets).toContain('Grave Guard');
        expect(tamasvieSecrets).toContain('Kari');
        expect(tamasvieSecrets).toContain('Printed block');
        const eldricSecrets = agentRepo.listSecrets(eldricAgent!.id).map(s => s.content).join('\n');
        expect(eldricSecrets).toContain('200 EXP');

        // ── Bestiary enemy templates ─────────────────────────────────────────
        const brute = charRepo.findById('a-grave-mistake-enemy-brute') as any;
        expect(brute?.characterType).toBe('enemy');
        expect(brute?.unitTier).toBe('grunt');
        expect(brute?.race).toBe('Humanoid');
        expect(brute?.behavior).toContain('Printed block');
        const skeleton = charRepo.findById('a-grave-mistake-enemy-skeleton') as any;
        expect(skeleton?.unitTier).toBe('grunt');
        expect(skeleton?.race).toBe('Undead');
        expect(skeleton?.behavior).toContain('Resurrection');
        const gargoyle = charRepo.findById('a-grave-mistake-enemy-gargoyle') as any;
        expect(gargoyle?.unitTier).toBe('heroic');
        expect(gargoyle?.race).toBe('Elemental');
        expect(gargoyle?.behavior).toContain('Stone Form');
        const necroTemplate = charRepo.findById('a-grave-mistake-enemy-necromancer') as any;
        expect(necroTemplate?.unitTier).toBe('heroic');
        expect(necroTemplate?.race).toBe('Humanoid');
        expect(necroTemplate?.behavior).toContain('Grave Guard');
        const wraith = charRepo.findById('a-grave-mistake-enemy-wraith') as any;
        expect(wraith?.unitTier).toBe('heroic');
        expect(wraith?.race).toBe('Undead');
        expect(wraith?.behavior).toContain('Phase Through');

        // ── Encounters — rosters match the bootstrap scene rosters ──────────
        expect(summary.encounterIds).toHaveLength(2);
        const scene5 = boot.scenes.find((s: any) => s.order === 5);
        const scene7 = boot.scenes.find((s: any) => s.order === 7);
        const expected5 = parseBootstrapRoster(scene5.combat.roster);
        const expected7 = parseBootstrapRoster(scene7.combat.roster);
        const actual5 = tally(encounterTokenBaseNames(summary.encounterIds[0]));
        const actual7 = tally(encounterTokenBaseNames(summary.encounterIds[1]));
        for (const [id, count] of Object.entries(expected5)) {
            expect(actual5[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const [id, count] of Object.entries(expected7)) {
            expect(actual7[getLyrianEnemyPreset(id)!.name]).toBe(count);
        }
        for (const encId of summary.encounterIds) {
            const row = db().prepare('SELECT ruleset, status, active_token_id FROM encounters WHERE id = ?')
                .get(encId) as { ruleset: string; status: string; active_token_id: string | null };
            expect(row.ruleset).toBe('lyrian');
            expect(row.status).toBe('paused');
            expect(row.active_token_id).toBeNull();
            expect(getCombatManager().get(`${SESSION_ID}:${encId}`)).toBeNull();
        }

        // ── Gargoyle Chase + Door Transcription skill encounters ────────────
        expect(summary.skillEncounterIds).toEqual(['gargoyle-chase', 'door-transcription']);
        const scene3 = boot.scenes.find((s: any) => s.order === 3);
        const skillRepo = new SkillEncounterRepository(db());
        const chaseRec = skillRepo.getSkillEncounter('gargoyle-chase')!;
        expect(chaseRec.name).toBe(scene3.skill_encounter.name);
        // Seeded as paused scene templates (Turn-0 guard): the first engine
        // write re-derives status from the Events.
        expect(chaseRec.status).toBe('paused');
        expect(chaseRec.state.description).toContain('do not start until its scene is reached');
        expect(chaseRec.state.events[0].name).toBe(scene3.skill_encounter.event.name);
        expect(chaseRec.state.events[0].hp).toBe(gargoyleChaseEventHp(4));
        expect(chaseRec.state.events[0].hazardCounter).toBe(scene3.skill_encounter.event.hazard_counter);
        expect(chaseRec.state.events[0].onCritFailHazardReduction).toBe(1);
        const doorRec = skillRepo.getSkillEncounter('door-transcription')!;
        expect(doorRec.state.events[0].name).toBe(scene5.skill_encounter.event.name);
        expect(doorRec.state.events[0].hp).toBe(doorTranscriptionEventHp(4));
        expect(doorRec.state.events[0].hazardCounter).toBe(scene5.skill_encounter.event.hazard_counter);
        expect(doorRec.state.events[0].onCritFailHazardReduction).toBe(1);

        // ── Quests — Clim / EXP / Interlude-Point rewards ────────────────────
        const questRepo = new QuestRepository(db());
        expect(summary.questIds).toEqual(['quest-woodcutter-investigation', 'quest-cult-of-heira']);
        const mainQuest = questRepo.findById('quest-woodcutter-investigation')!;
        expect(mainQuest.name).toBe("Investigation of the Strange Occurrences at the Woodcutter's House");
        expect(mainQuest.objectives).toHaveLength(3);
        // Guaranteed clim: Eldric 100 + Association quest success 250.
        expect(mainQuest.rewards.clim).toBe(350);
        expect(mainQuest.rewards.experience).toBe(200);
        expect(mainQuest.rewards.interludePoints).toBe(1);
        expect(mainQuest.giver).toBe(summary.npcIds[3]);
        const cultQuest = questRepo.findById('quest-cult-of-heira')!;
        expect(cultQuest.prerequisites).toEqual(['quest-woodcutter-investigation']);
        expect(cultQuest.objectives).toHaveLength(1);
        expect(cultQuest.objectives[0].target).toBe('cult-of-heira');
        expect(cultQuest.rewards.experience).toBe(0);

        // ── Scenes 1–8 — chained, engineState carries the module data ───────
        const sceneRepo = new SceneRepository(db());
        expect(summary.sceneIds).toEqual(boot.scenes.map((s: any) => s.id));
        for (const scene of boot.scenes) {
            const row = sceneRepo.findById(scene.id)!;
            expect(row.title).toBe(scene.name);
            expect(row.engineState.order).toBe(scene.order);
        }
        expect(sceneRepo.findById('scene-2-continuing-the-investigation')!.previousSceneId)
            .toBe('scene-1-arrival-strange-hauntings');
        expect(sceneRepo.findById('scene-3-the-kidnapping')!.engineState.skillEncounter.id)
            .toBe('gargoyle-chase');
        expect(sceneRepo.findById('scene-5-the-crypt-door')!.engineState.combat.encounter_preset)
            .toBe('crypt_undead_horde');
        expect(sceneRepo.findById('scene-7-the-necromancer')!.engineState.combat.encounter_preset)
            .toBe('necromancer_ritual');
        expect(sceneRepo.findById('scene-1-arrival-strange-hauntings')!.participants)
            .toEqual([summary.npcIds[0], summary.npcIds[1]]);

        // ── Pre-seeded encounters do not block rest_manage ───────────────────
        // A token character from the necromancer ritual encounter can take the
        // 8-hour rest: no "Cannot rest while in combat" gate fires.
        const necroTokenId = encounterTokenIds(summary.encounterIds[1])[0];
        const restRes = await handleRestManage(
            { action: 'rest', characterId: necroTokenId },
            { sessionId: 'a-grave-mistake-test' },
        );
        expect(JSON.stringify(restRes)).not.toContain('Cannot rest while in combat');

        // ── Catalog cross-check ──────────────────────────────────────────────
        expect(getLyrianCatalog().provenance.rulesVersion).toBe('0.13.3');
    });

    it('orders listRecent() Scene 1 first and keeps the previousSceneId chain (Turn-0 fix)', async () => {
        const boot = loadBootstrap();
        await seedAGraveMistake(undefined, { log: false });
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

    it('scales the skill encounter event HPs with party size', () => {
        // Gargoyle Chase: "6 + 2 * (players - 2)".
        expect(gargoyleChaseEventHp(2)).toBe(6);
        expect(gargoyleChaseEventHp(4)).toBe(10);
        expect(gargoyleChaseEventHp(5)).toBe(12);
        // Door Transcription: "3 + 2 * (players - 3)".
        expect(doorTranscriptionEventHp(3)).toBe(3);
        expect(doorTranscriptionEventHp(4)).toBe(5);
        expect(doorTranscriptionEventHp(5)).toBe(7);
    });

    it('seeds the skill encounter HP from the partySize option', async () => {
        for (const [partySize, expectedHp] of [[2, 6], [5, 12]] as const) {
            closeDb();
            getDb(':memory:');
            const summary = await seedAGraveMistake(undefined, { partySize, log: false });
            const rec = new SkillEncounterRepository(db()).getSkillEncounter('gargoyle-chase')!;
            expect(rec.state.events[0].hp).toBe(expectedHp);
            expect(rec.state.participants).toHaveLength(partySize);
            expect(summary.skillEncounterIds).toContain('gargoyle-chase');
        }
    });

    it('is idempotent: a second run duplicates nothing', async () => {
        const first = await seedAGraveMistake(undefined, { log: false });
        const counts = snapshotCounts();
        const second = await seedAGraveMistake(undefined, { log: false });
        expect(second).toEqual(first);
        expect(snapshotCounts()).toEqual(counts);
    });

    it('aborts when the bundle ruleset drifts from the engine', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'a-grave-mistake-drift-'));
        const path = join(dir, 'drifted-bootstrap.json');
        writeFileSync(path, JSON.stringify({ ...loadBootstrap(), ruleset: 'D&D 5e' }));
        await expect(seedAGraveMistake(undefined, { bootstrapPath: path, log: false }))
            .rejects.toThrow(/ruleset/i);
        rmSync(dir, { recursive: true, force: true });
    });

    it('parses both --db-path and --db CLI flags', () => {
        expect(parseSeedAGraveMistakeArgs(['--db-path', '/tmp/a.db', '--party-size', '3']))
            .toEqual({ dbPath: '/tmp/a.db', partySize: 3, bootstrapPath: undefined });
        expect(parseSeedAGraveMistakeArgs(['--db', '/tmp/b.db']))
            .toEqual({ dbPath: '/tmp/b.db', partySize: undefined, bootstrapPath: undefined });
        expect(parseSeedAGraveMistakeArgs(['--db=/tmp/c.db', '--bootstrap=/tmp/boot.json']))
            .toEqual({ dbPath: '/tmp/c.db', partySize: undefined, bootstrapPath: '/tmp/boot.json' });
    });
});