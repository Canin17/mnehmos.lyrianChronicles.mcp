/**
 * scene_manage list_modules / seed_module — premade module seeding.
 *
 * list_modules is the Turn-0 menu; seed_module runs the CLI seeders' exact
 * idempotent code into the ACTIVE db and must return the disclosed Scene 1
 * plus a spoiler-free outline (zero loot/combat/reward leaks — the same
 * token set premades-disclosure pins). The unit-of-work test pins the
 * CLAUDE.md guarantee: the seed joins the caller's transaction and rolls
 * back with it (no second connection, no hand-rolled BEGIN).
 *
 * Vitest globals only (no `import { describe, it, expect }` — breaks
 * collection on Windows + vitest 1.x).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeDb, getDb } from '../../../src/storage/index.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { handleSceneManage } from '../../../src/server/consolidated/scene-manage.js';
import { SceneRepository } from '../../../src/storage/repos/scene.repo.js';
import { SkillEncounterRepository } from '../../../src/storage/repos/skill-encounter.repo.js';
import { goblinChaseEventHp } from '../../../scripts/seed-fort-caen.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ctx = { sessionId: 'scene-manage-modules-test' };

const MODULE_IDS = ['fort-caen', 'a-grave-mistake', 'skywrecked-heist', 'the-web-of-lies'] as const;

/** Scene-1 identity per premade (the bootstrap order-1 scene ids). */
const SCENE_ONE: Record<string, string> = {
    'fort-caen': 'scene-1-bread-and-beer-briefing',
    'a-grave-mistake': 'scene-1-arrival-strange-hauntings',
    'skywrecked-heist': 'scene-1-mission-briefing',
    'the-web-of-lies': 'scene-1-spelunking-plan'
};

function loadBootstrap(bundle: string): { scenes: Array<{ id: string; order: number }> } {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'docs', bundle, `${bundle}-bootstrap.json`), 'utf-8'));
}

async function sceneCall(args: Record<string, unknown>): Promise<{ payload: any; text: string; isError?: boolean }> {
    const result = await handleSceneManage(args, ctx) as any;
    const text = result.content[0].text as string;
    return { payload: JSON.parse(text), text, isError: result.isError };
}

beforeEach(() => {
    closeDb();
    getDb(':memory:');
});

afterAll(() => {
    closeDb();
});

describe('scene_manage — list_modules', () => {
    it('lists all 4 premades with bootstrap-pinned scene counts', async () => {
        const { payload } = await sceneCall({ action: 'list_modules' });
        expect(payload.actionType).toBe('list_modules');
        expect(payload.success).toBe(true);
        expect(payload.modules.map((m: any) => m.id)).toEqual([...MODULE_IDS]);
        for (const m of payload.modules) {
            expect(typeof m.title).toBe('string');
            expect(m.title.length).toBeGreaterThan(0);
            expect(typeof m.partyHint).toBe('string');
            expect(m.partyHint.length).toBeGreaterThan(0);
            // sceneCount is pinned to the bootstrap (single source of truth).
            expect(m.sceneCount, m.id).toBe(loadBootstrap(m.id).scenes.length);
        }
    });

    it('routes the modules/premades aliases to list_modules', async () => {
        for (const alias of ['modules', 'premades']) {
            const { payload } = await sceneCall({ action: alias });
            expect(payload.actionType, alias).toBe('list_modules');
            expect(payload.success, alias).toBe(true);
        }
    });
});

describe('scene_manage — seed_module', () => {
    it('seeds Fort Caen into the active db: disclosed Scene 1 + spoiler-free outline', async () => {
        const { payload } = await sceneCall({ action: 'seed_module', module: 'fort-caen' });
        expect(payload.actionType).toBe('seed_module');
        expect(payload.success).toBe(true);
        expect(payload.module).toBe('fort-caen');
        expect(payload.worldId).toBe('fort-caen-world');
        expect(typeof payload.message).toBe('string');
        // Seeded into the ACTIVE db (the handler's own getDb()), not a side connection.
        const scenes = new SceneRepository(getDb()).listAll('fort-caen-world');
        expect(scenes).toHaveLength(6);
        // currentScene = the disclosed Scene 1.
        expect(payload.currentScene.id).toBe(SCENE_ONE['fort-caen']);
        expect(payload.currentScene.revealed).toBe(true);
        expect(typeof payload.currentScene.hook).toBe('string');
        // outline = every scene as an order-sorted roadmap row.
        expect(payload.outline.map((r: any) => r.order)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(payload.outline[0].id).toBe(SCENE_ONE['fort-caen']);
        expect(payload.outline[0].revealed).toBe(true);
        // Zero Turn-0 leaks: scene-3/5/6 rosters, loot and reward internals
        // (the premades-disclosure leak set) appear nowhere in the output.
        const turn0 = JSON.stringify({ outline: payload.outline, currentScene: payload.currentScene });
        for (const token of [
            'Grapeshot Flask', 'scavenge_note', 'weapon_find',
            "Hooge's Dual Short Swords", 'hooge_captured_alive_total',
            'interlude_points', 'hooge-custody',
            'hobgoblin-tactician x1', 'hooge-farker x1'
        ]) {
            expect(turn0, token).not.toContain(token);
        }
    });

    it('is idempotent: a second seed_module duplicates nothing', async () => {
        const first = await sceneCall({ action: 'seed_module', module: 'fort-caen' });
        const db = getDb();
        const before = new SceneRepository(db).listAll('fort-caen-world');
        const second = await sceneCall({ action: 'seed_module', module: 'fort-caen' });
        expect(second.payload.success).toBe(true);
        expect(second.payload.worldId).toBe('fort-caen-world');
        expect(second.payload.summary).toEqual(first.payload.summary);
        const after = new SceneRepository(db).listAll('fort-caen-world');
        expect(after).toHaveLength(before.length);
        expect(after.map(s => s.id)).toEqual(before.map(s => s.id));
    });

    it('partySize flows into the module skill-encounter event HP', async () => {
        const { payload } = await sceneCall({ action: 'seed_module', module: 'fort-caen', partySize: 6 });
        expect(payload.success).toBe(true);
        const rec = new SkillEncounterRepository(getDb()).getSkillEncounter(payload.summary.skillEncounterId);
        expect(rec).not.toBeNull();
        expect(rec!.state.events[0].hp).toBe(goblinChaseEventHp(6));
        expect(rec!.state.participants).toHaveLength(6);
    });

    it('runs inside the caller unit of work: an outer rollback removes the seed', async () => {
        await expect(atomic(async () => {
            const { payload } = await sceneCall({ action: 'seed_module', module: 'fort-caen' });
            expect(payload.success).toBe(true);
            throw new Error('outer failure');
        })).rejects.toThrow('outer failure');
        expect(new SceneRepository(getDb()).listAll('fort-caen-world')).toHaveLength(0);
    });

    it('seeds all 4 module ids (smoke)', async () => {
        for (const moduleId of MODULE_IDS) {
            closeDb();
            getDb(':memory:');
            const { payload } = await sceneCall({ action: 'seed_module', module: moduleId });
            expect(payload.success, moduleId).toBe(true);
            expect(payload.module, moduleId).toBe(moduleId);
            expect(payload.worldId, moduleId).toBe(`${moduleId}-world`);
            expect(payload.currentScene.id, moduleId).toBe(SCENE_ONE[moduleId]);
            expect(payload.outline, moduleId).toHaveLength(loadBootstrap(moduleId).scenes.length);
        }
    });

    it('routes the load_module/start_module/init_module aliases to seed_module', async () => {
        for (const alias of ['load_module', 'start_module', 'init_module']) {
            const { payload } = await sceneCall({ action: alias, module: 'fort-caen' });
            expect(payload.actionType, alias).toBe('seed_module');
        }
    });

    it('rejects an unknown module id with a helpful error', async () => {
        const { payload, isError } = await sceneCall({ action: 'seed_module', module: 'dragonlance' });
        expect(isError).toBe(true);
        expect(payload.error).toBe('validation_error');
        expect(payload.action).toBe('seed_module');
        // The validation issue names the valid module ids.
        for (const id of MODULE_IDS) {
            expect(JSON.stringify(payload), id).toContain(id);
        }
    });
});