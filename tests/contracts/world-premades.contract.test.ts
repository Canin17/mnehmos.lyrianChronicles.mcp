/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * world-premades — the campaign content + disclosure surface, end to end:
 *
 *   1. Premade Turn-0 & progressive disclosure — all 4 premades return
 *      Scene 1 first in listRecent(), skill encounters start paused,
 *      outline/list/current + the PC/NPC agent scene.ts slice leak zero
 *      spoilers, reveal_scene/reveal_secret return verbatim bootstrap
 *      contents and persist.
 *   2. Module assets — gm_only hard-refused (GM_ONLY_ASSET), raw source
 *      stripped in list_assets and maskEngineState, valid player assets
 *      emit the discordAsset payload.
 *   3. Quest / narrative / world smoke — the content tools round-trip
 *      (world create/get/list, quest create/get/list, narrative
 *      add/search).
 *
 * Change control: banner above, tests/contracts/README.md, CODEOWNERS,
 * `npm run test:contract`. The unit test files keep the edge coverage.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import { closeDb, getDb } from '../../src/storage/index.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { SceneRepository, maskEngineState, type Scene } from '../../src/storage/repos/scene.repo.js';
import { SkillEncounterRepository } from '../../src/storage/repos/skill-encounter.repo.js';
import { buildSceneSlice } from '../../src/agent/prompt/slices/scene.js';
import { handleSceneManage, DiscordAssetSchema } from '../../src/server/consolidated/scene-manage.js';
import { handleWorldManage } from '../../src/server/consolidated/world-manage.js';
import { handleQuestManage } from '../../src/server/consolidated/quest-manage.js';
import { handleNarrativeManage } from '../../src/server/consolidated/narrative-manage.js';
import { seedFortCaen, SCENE_DISCLOSURE as FORT_CAEN_DISCLOSURE } from '../../scripts/seed-fort-caen.js';
import { seedAGraveMistake, SCENE_DISCLOSURE as AGM_DISCLOSURE } from '../../scripts/seed-a-grave-mistake.js';
import { seedSkywreckedHeist, SCENE_DISCLOSURE as SKYWRECKED_DISCLOSURE } from '../../scripts/seed-skywrecked-heist.js';
import { seedTheWebOfLies, SCENE_DISCLOSURE as WOL_DISCLOSURE } from '../../scripts/seed-the-web-of-lies.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';

// ── helpers ────────────────────────────────────────────────────────────────

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function loadBootstrap(bundle: string): any {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'docs', bundle, `${bundle}-bootstrap.json`), 'utf-8'));
}

/** Extract embedded JSON from a formatted MCP response (bare JSON too). */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

// The routers are stateless per call; a valid SessionContext keeps the LSP happy.
const ctx = { sessionId: 'world-premades-contract' };

async function sceneCall(args: Record<string, unknown>): Promise<{ payload: any; text: string }> {
    const result = await handleSceneManage(args, ctx) as any;
    const text = result.content[0].text as string;
    return { payload: JSON.parse(text), text };
}

async function worldCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleWorldManage(args, ctx)).content[0].text);
}

async function questCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleQuestManage(args, ctx)).content[0].text);
}

async function narrativeCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleNarrativeManage(args, ctx)).content[0].text);
}

afterAll(() => {
    closeDb();
});

// ============================================================================
// 1 · PREMades TURN-0 & PROGRESSIVE DISCLOSURE
// ============================================================================

interface SealedMeta {
    id: string;
    label: string;
    teaser: string;
}

type DisclosureTable = Record<string, { hook: string; sealed?: { loot?: SealedMeta; rewards?: SealedMeta } }>;

type PremadeSummary = {
    worldId: string;
    sceneIds: string[];
    skillEncounterId?: string;
    skillEncounterIds?: string[];
};

interface PremadeCase {
    label: string;
    /** Bootstrap dir name: docs/<bundle>/<bundle>-bootstrap.json. */
    bundle: string;
    disclosure: DisclosureTable;
    seed: () => Promise<PremadeSummary>;
    /** Exact module contents that must NOT appear in any Turn-0 payload. */
    leakTokens: string[];
    /** Sealed cache to unlock: sceneId + the bootstrap key carrying contents. */
    sealedCheck: { sceneId: string; key: 'loot' | 'rewards' };
    /** First scene carrying a combat roster (masked conventional key). */
    combatSceneId: string;
}

const PREMADES: PremadeCase[] = [
    {
        label: 'Trouble At Fort Caen',
        bundle: 'fort-caen',
        disclosure: FORT_CAEN_DISCLOSURE,
        seed: () => seedFortCaen(undefined, { log: false }),
        leakTokens: [
            'hobgoblin-tactician x1',              // scene-3 roster
            'hooge_captured_alive_total',          // scene-6 rewards internals
            "Hooge's Dual Short Swords",           // scene-6 loot
        ],
        sealedCheck: { sceneId: 'scene-6-epilogue', key: 'loot' },
        combatSceneId: 'scene-3-ambush-in-the-woods',
    },
    {
        label: 'A Grave Mistake',
        bundle: 'a-grave-mistake',
        disclosure: AGM_DISCLOSURE,
        seed: () => seedAGraveMistake(undefined, { log: false }),
        leakTokens: [
            'skeleton x3',                         // scene-5 roster
            'clim_table',                          // scene-8 rewards internals
            'Obsidian Skull',                      // scene-8 Clim table
        ],
        sealedCheck: { sceneId: 'scene-8-episode-end', key: 'rewards' },
        combatSceneId: 'scene-5-the-crypt-door',
    },
    {
        label: 'Skywrecked Heist',
        bundle: 'skywrecked-heist',
        disclosure: SKYWRECKED_DISCLOSURE,
        seed: () => seedSkywreckedHeist(undefined, { log: false }),
        leakTokens: [
            'captain-slarix-emberwake x1',         // scene-4 roster
            'clim_per_pc',                         // scene-7 rewards internals
            'Treasure Room contents',              // scene-3 loot
        ],
        sealedCheck: { sceneId: 'scene-3-treasure-room-secret', key: 'loot' },
        combatSceneId: 'scene-4-crew-confrontation',
    },
    {
        label: 'The Web Of Lies',
        bundle: 'the-web-of-lies',
        disclosure: WOL_DISCLOSURE,
        seed: () => seedTheWebOfLies(undefined, { log: false }),
        leakTokens: [
            'assassin x1',                         // scene-4 roster
            'maximum_clim',                        // scene-7 rewards internals
            'Summoner Captured / Arachnera Slain', // scene-7 Clim table
        ],
        sealedCheck: { sceneId: 'scene-7-episode-end', key: 'rewards' },
        combatSceneId: 'scene-3-giant-spider-ambush',
    },
];

describe('1 · premade Turn-0 & progressive disclosure', () => {
    for (const premade of PREMADES) {
        describe(premade.label, () => {
            let summary!: PremadeSummary;
            let boot: any;

            beforeAll(async () => {
                closeDb();
                getDb(':memory:');
                summary = await premade.seed();
                boot = loadBootstrap(premade.bundle);
            });

            it('listRecent surfaces Scene 1 first (staggered Turn-0 timestamps)', () => {
                const scene1 = boot.scenes.find((s: any) => s.order === 1);
                expect(scene1).toBeTruthy();
                const recent = new SceneRepository(getDb()).listRecent(summary.worldId, 100);
                expect(recent.length).toBe(boot.scenes.length);
                // The seeders stagger created_at so the opening scene is the
                // NEWEST row — listRecent (ORDER BY created_at DESC) surfaces
                // it first on Turn 0 instead of the climax.
                expect(recent[0].id).toBe(scene1.id);
            });

            it('skill encounters start paused (Turn-0 guard)', () => {
                const skillRepo = new SkillEncounterRepository(getDb());
                const ids = summary.skillEncounterIds ?? [summary.skillEncounterId!];
                expect(ids.length).toBeGreaterThan(0);
                for (const id of ids) {
                    expect(skillRepo.getSkillEncounter(id)?.status, id).toBe('paused');
                }
            });

            it('outline / list / current + the agent scene slice leak zero spoilers', async () => {
                const sceneRepo = new SceneRepository(getDb());
                const scene1 = boot.scenes.find((s: any) => s.order === 1);

                // Seeded bookkeeping: Scene 1 revealed, later scenes sealed
                // with no revealed secrets; the authored hook rides the row.
                for (const scene of boot.scenes as any[]) {
                    const row = sceneRepo.findById(scene.id)!;
                    expect(row.engineState.disclosure, scene.id).toEqual({
                        revealed: scene.order === 1,
                        revealedSecrets: [],
                    });
                    expect(row.engineState.hook).toBe(premade.disclosure[scene.id].hook);
                }

                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.success).toBe(true);
                expect(outline.payload.count).toBe(boot.scenes.length);
                const orders = (boot.scenes as any[]).map(s => s.order).sort((a: number, b: number) => a - b);
                expect(outline.payload.scenes.map((s: any) => s.order)).toEqual(orders);
                for (const row of outline.payload.scenes) {
                    expect(Object.keys(row).sort()).toEqual(['hook', 'id', 'order', 'placeLabel', 'revealed', 'title']);
                    expect(row.hook.length).toBeGreaterThan(0);
                    expect(row.revealed).toBe(row.order === 1);
                }
                for (const token of premade.leakTokens) {
                    expect(outline.text).not.toContain(token);
                }

                const list = await sceneCall({ action: 'list', worldId: summary.worldId });
                expect(list.payload.spoilerSafe).toBe(true);
                const liveRow = list.payload.scenes.find((s: any) => s.id === scene1.id);
                expect(liveRow.revealed).toBe(true);
                expect(typeof liveRow.narration).toBe('string');
                for (const row of list.payload.scenes.filter((s: any) => s.order > 1)) {
                    expect(row.revealed).toBe(false);
                    expect(row.narration).toBeUndefined();
                    expect(row.engineState).toBeUndefined();
                }
                for (const token of premade.leakTokens) {
                    expect(list.text).not.toContain(token);
                }

                // current: the LIVE Scene 1 (latest-REVEALED preference —
                // seeded NPCs appear in future scenes too), with its own
                // skill checks masked.
                const scene1Row = sceneRepo.findById(scene1.id)!;
                const current = await sceneCall({
                    action: 'current',
                    worldId: summary.worldId,
                    characterId: scene1Row.participants[0],
                });
                expect(current.payload.scene.id).toBe(scene1.id);
                expect(current.payload.scene.revealed).toBe(true);
                expect(current.payload.scene.engineState.skillChecks).toEqual({
                    sealed: true,
                    name: 'skillChecks',
                    teaser: expect.any(String),
                });
                for (const token of premade.leakTokens) {
                    expect(current.text).not.toContain(token);
                }

                // The agent scene slice runs the SAME masking: zero spoilers
                // for the seeded seat.
                const slice = buildSceneSlice(
                    scene1Row.participants[0],
                    new SceneRepository(getDb()),
                    new CharacterRepository(getDb()),
                )!;
                expect(slice).toContain('Sealed skillChecks');
                for (const token of premade.leakTokens) {
                    expect(slice).not.toContain(token);
                }
            });

            it('reveal_secret returns verbatim bootstrap contents and persists; reveal_scene unlocks the next scene', async () => {
                const sceneRepo = new SceneRepository(getDb());

                // Combat roster: masked conventional key; reveal_secret
                // ('combat') returns it verbatim.
                const combat = await sceneCall({ action: 'reveal_scene', sceneId: premade.combatSceneId });
                expect(combat.payload.scene.engineState.combat).toEqual({
                    sealed: true, name: 'combat', teaser: expect.any(String),
                });
                const combatRev = await sceneCall({
                    action: 'reveal_secret',
                    sceneId: premade.combatSceneId,
                    secretId: 'combat',
                });
                const bootCombat = (boot.scenes as any[]).find((s: any) => s.id === premade.combatSceneId);
                expect(combatRev.payload.contents).toEqual(bootCombat.combat);

                // Sealed caches unlock to the VERBATIM bootstrap payload and
                // persist (an idempotent re-seed keeps them).
                const { sceneId, key } = premade.sealedCheck;
                const meta = premade.disclosure[sceneId].sealed![key]!;
                const bootScene = (boot.scenes as any[]).find((s: any) => s.id === sceneId);
                const rev = await sceneCall({ action: 'reveal_secret', sceneId, secretId: meta.id });
                expect(rev.payload.success).toBe(true);
                expect(rev.payload.contents).toEqual(bootScene[key]);
                const persisted = sceneRepo.findById(sceneId)!.engineState.disclosure as any;
                expect(persisted.revealed).toBe(true);
                expect(persisted.revealedSecrets).toContain(meta.id);

                const second = await premade.seed();
                expect(second.sceneIds).toEqual(summary.sceneIds);
                const afterReSeed = sceneRepo.findById(sceneId)!.engineState.disclosure as any;
                expect(afterReSeed.revealedSecrets).toContain(meta.id);

                // reveal_scene: the next scene unlocks — narration flows and
                // the roadmap flips.
                const scene2 = (boot.scenes as any[]).find((s: any) => s.order === 2);
                const next = await sceneCall({ action: 'reveal_scene', sceneId: scene2.id });
                expect(next.payload.success).toBe(true);
                expect(next.payload.scene.revealed).toBe(true);
                expect(next.payload.scene.narration.startsWith(scene2.setting)).toBe(true);
                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.scenes.find((s: any) => s.id === scene2.id).revealed).toBe(true);
            });
        });
    }

    describe('agent scene slice — PC and NPC seats mask the same sealed state', () => {
        const SEAT_STATE: Record<string, unknown> = {
            combat: { roster: ['wolf-pack'] },
            rewards: { items: ['Silver key'] },
            sealed: [
                { id: 'chest-1', label: 'Sealed chest', teaser: 'Something metallic inside.', contents: { items: ['Silver key'] } },
            ],
            disclosure: { revealed: true, revealedSecrets: [] },
        };
        let worldId!: string;
        let pcId!: string;
        let npcId!: string;

        beforeEach(() => {
            closeDb();
            const db = getDb(':memory:');
            worldId = randomUUID();
            new WorldRepository(db).create({
                id: worldId,
                name: 'Seat World',
                seed: 'contract',
                width: 10,
                height: 10,
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            });
            const charRepo = new CharacterRepository(db);
            // PC seat: Lyrian-shaped row (mainStats defined).
            pcId = 'contract-seat-pc';
            charRepo.create({
                id: pcId,
                name: 'Seat PC',
                characterType: 'pc',
                hp: 50,
                maxHp: 50,
                primaryRace: 'human',
                exp: 1000,
                spiritCore: 0,
                interludePoints: 3,
                errandPoints: 3,
                skyboundCompleted: false,
                mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            // NPC seat: legacy-shaped row (no mainStats).
            npcId = 'contract-seat-npc';
            charRepo.create({
                id: npcId,
                name: 'Seat NPC',
                race: 'Human',
                characterClass: 'ranger',
                level: 1,
                characterType: 'npc',
                hp: 32,
                maxHp: 45,
                ac: 16,
                stats: { str: 12, dex: 17, con: 14, int: 10, wis: 14, cha: 12 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            new SceneRepository(db).create({
                id: 'scene-seats',
                worldId,
                title: 'Seated',
                narration: 'The party sits down.',
                engineState: SEAT_STATE,
                participants: [pcId, npcId],
                createdAt: FIXED_TIMESTAMP,
            });
        });

        it('buildSceneSlice leaks zero spoilers for both seats and masks the sealed entries', () => {
            const sceneRepo = new SceneRepository(getDb());
            const charRepo = new CharacterRepository(getDb());
            for (const seatId of [pcId, npcId]) {
                const slice = buildSceneSlice(seatId, sceneRepo, charRepo)!;
                // Sealed conventional keys + sealed[] entries stay teasers...
                expect(slice).toContain('Sealed combat');
                expect(slice).toContain('Sealed rewards');
                expect(slice).toContain('Sealed chest');
                // ...exact contents never leak, and bookkeeping stays filtered.
                expect(slice).not.toContain('wolf-pack');
                expect(slice).not.toContain('Silver key');
                expect(slice).not.toContain('disclosure');
            }
        });
    });
});

// ============================================================================
// 2 · MODULE ASSETS — SPOILER-SAFE LISTING AND POSTING
// ============================================================================

describe('2 · module assets — spoiler-safe listing and posting', () => {
    const PLAYER_MAP = {
        id: 'contract-map-decks',
        module: 'skywrecked-heist',
        name: 'Flying Ship (Decks).jpg',
        kind: 'battle_map',
        audience: 'player',
        source: 'assets/skywrecked-heist/Flying Ship (Decks).jpg',
        triggerHint: 'Show when the party boards the Vengeance Gale.',
        contextForLlm: 'Unlabeled deck plan of the prototype skyship The Vengeance Gale.',
    };
    const HOSTED_TOKEN = {
        id: 'contract-token-script',
        module: 'a-grave-mistake',
        name: 'Ancient Demonic Script',
        kind: 'token',
        audience: 'player',
        source: 'https://rpg.angelssword.com/assets/ancient-demonic-script.png',
        triggerHint: 'Show when the party deciphers the murals.',
        contextForLlm: 'Demonic script token art from the Lyrian bestiary.',
    };
    const GM_MAP = {
        id: 'contract-map-dm-labeled',
        module: 'skywrecked-heist',
        name: 'dm ship map.png',
        kind: 'battle_map',
        audience: 'gm_only',
        source: 'assets/skywrecked-heist/dm ship map.png',
    };

    let worldId!: string;
    let pcId!: string;

    beforeEach(() => {
        closeDb();
        const db = getDb(':memory:');
        worldId = randomUUID();
        new WorldRepository(db).create({
            id: worldId,
            name: 'Asset World',
            seed: 'contract',
            width: 10,
            height: 10,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        pcId = 'contract-asset-pc';
        new CharacterRepository(db).create({
            id: pcId,
            name: 'Asset PC',
            race: 'Human',
            characterClass: 'Fighter',
            level: 1,
            characterType: 'pc',
            hp: 9,
            maxHp: 9,
            ac: 11,
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
    });

    async function seedSceneWithAssets(assets: unknown[]): Promise<string> {
        const res = await sceneCall({
            action: 'set',
            worldId,
            narration: 'The party boards the Vengeance Gale.',
            engineState: { assets },
            participants: [pcId],
        });
        expect(res.payload.success).toBe(true);
        return res.payload.sceneId as string;
    }

    it('show_asset hard-refuses gm_only assets (GM_ONLY_ASSET) and does not reveal them', async () => {
        const sceneId = await seedSceneWithAssets([GM_MAP]);
        const refused = await sceneCall({ action: 'show_asset', sceneId, assetId: GM_MAP.id });
        expect(refused.payload.error).toBe(true);
        expect(refused.payload.code).toBe('GM_ONLY_ASSET');
        expect(refused.payload.message).toBe('GM-only asset cannot be posted to player chat');
        expect(refused.payload.discordAsset).toBeUndefined();
        // The refusal does not reveal: the labeled map stays sealed.
        const after = await sceneCall({ action: 'list_assets', sceneId });
        expect(after.payload.assets.find((a: any) => a.assetId === GM_MAP.id).revealed).toBe(false);
    });

    it('list_assets strips raw source — context/trigger metadata + hasMedia only', async () => {
        const sceneId = await seedSceneWithAssets([PLAYER_MAP, GM_MAP]);
        const listed = await sceneCall({ action: 'list_assets', sceneId });
        expect(listed.payload.count).toBe(2);
        const playerRow = listed.payload.assets.find((a: any) => a.assetId === PLAYER_MAP.id);
        expect(playerRow).toMatchObject({
            sceneId,
            assetId: PLAYER_MAP.id,
            title: PLAYER_MAP.name,
            kind: 'battle_map',
            audience: 'player',
            triggerHint: PLAYER_MAP.triggerHint,
            contextForLlm: PLAYER_MAP.contextForLlm,
            revealed: false,
            hasMedia: true,
        });
        // Raw media references never surface — not even for gm_only.
        expect(playerRow.source).toBeUndefined();
        expect(listed.text).not.toContain('assets/skywrecked-heist');
        expect(listed.text).not.toContain('rpg.angelssword.com');
    });

    it('maskEngineState strips raw source from the disclosed assets view', () => {
        const scene: Scene = {
            id: 'contract-mask-probe',
            worldId: 'w',
            title: null,
            whenLabel: null,
            placeLabel: null,
            narration: '',
            engineState: { assets: [PLAYER_MAP, GM_MAP] },
            participants: [],
            previousSceneId: null,
            createdAt: FIXED_TIMESTAMP,
        };
        const masked = maskEngineState(scene);
        expect(masked.assets).toEqual([
            { id: PLAYER_MAP.id, title: PLAYER_MAP.name, kind: 'battle_map', audience: 'player', revealed: false, hasMedia: true },
            { id: GM_MAP.id, title: GM_MAP.name, kind: 'battle_map', audience: 'gm_only', revealed: false, hasMedia: true },
        ]);
        expect(JSON.stringify(masked)).not.toContain('assets/skywrecked-heist');
    });

    it('a valid player asset emits the discordAsset payload (localPath / url routing) and marks revealed', async () => {
        const sceneId = await seedSceneWithAssets([PLAYER_MAP, HOSTED_TOKEN]);
        const local = await sceneCall({ action: 'show_asset', sceneId, assetId: PLAYER_MAP.id });
        expect(local.payload.discordAsset).toEqual({
            version: 1,
            assetId: PLAYER_MAP.id,
            title: PLAYER_MAP.name,
            caption: PLAYER_MAP.contextForLlm,
            kind: 'battle_map',
            localPath: PLAYER_MAP.source,
            audience: 'player',
        });
        expect(DiscordAssetSchema.safeParse(local.payload.discordAsset).success).toBe(true);
        // Hosted URL sources post as url (never localPath).
        const hosted = await sceneCall({ action: 'show_asset', sceneId, assetId: HOSTED_TOKEN.id });
        expect(hosted.payload.discordAsset.url).toBe(HOSTED_TOKEN.source);
        expect(hosted.payload.discordAsset.localPath).toBeUndefined();
        // Reveal persists on the scene row.
        const persisted = new SceneRepository(getDb()).findById(sceneId)!;
        const raw = persisted.engineState.assets as any[];
        expect(raw.find((a) => a.id === PLAYER_MAP.id).revealed).toBe(true);
        expect(raw.find((a) => a.id === HOSTED_TOKEN.id).revealed).toBe(true);
    });

    it('set validates the manifest at the trust boundary (INVALID_ASSET)', async () => {
        const bad = await sceneCall({
            action: 'set',
            worldId,
            narration: 'x',
            participants: [pcId],
            engineState: { assets: [{ ...PLAYER_MAP, kind: 'poster' }] },
        });
        expect(bad.payload.error).toBe(true);
        expect(bad.payload.code).toBe('INVALID_ASSET');
        expect(bad.payload.suggestion).toContain('kind');
    });
});

// ============================================================================
// 3 · QUEST / NARRATIVE / WORLD SMOKE
// ============================================================================

describe('3 · quest / narrative / world smoke', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    async function seedWorld(name: string): Promise<string> {
        const created = await worldCall({ action: 'create', name, seed: 'smoke', width: 20, height: 20 });
        expect(created.success).toBe(true);
        expect(created.worldId).toBeTruthy();
        return created.worldId as string;
    }

    it('world_manage: create → get round-trips; list sees it', async () => {
        const worldId = await seedWorld('Smoke World');
        const fetched = await worldCall({ action: 'get', id: worldId });
        expect(fetched.success).toBe(true);
        expect(fetched.world.name).toBe('Smoke World');
        expect(fetched.world.seed).toBe('smoke');
        expect(fetched.world.width).toBe(20);
        expect(fetched.world.height).toBe(20);
        const listed = await worldCall({ action: 'list' });
        expect(listed.success).toBe(true);
        const row = listed.worlds.find((w: any) => w.id === worldId);
        expect(row).toMatchObject({
            name: 'Smoke World',
            seed: 'smoke',
            dimensions: { width: 20, height: 20 },
        });
    });

    it('quest_manage: create → get → list carries the quest + objectives', async () => {
        const worldId = await seedWorld('Quest World');
        const created = await questCall({
            action: 'create',
            name: 'Clear the Cellar',
            description: 'Rats in the cellar.',
            worldId,
            objectives: [{ description: 'Slay the rat king', type: 'kill', target: 'rat king' }],
        });
        expect(created.success).toBe(true);
        expect(created.questId).toBeTruthy();
        expect(created.objectiveCount).toBe(1);
        expect(created.objectives[0]).toMatchObject({
            description: 'Slay the rat king', type: 'kill', target: 'rat king',
        });

        const fetched = await questCall({ action: 'get', questId: created.questId });
        expect(fetched.success).toBe(true);
        expect(fetched.quest.name).toBe('Clear the Cellar');
        expect(fetched.quest.worldId).toBe(worldId);
        expect(fetched.quest.objectives).toHaveLength(1);
        expect(fetched.quest.objectives[0]).toMatchObject({
            description: 'Slay the rat king', type: 'kill',
        });

        const listed = await questCall({ action: 'list', worldId });
        expect(listed.success).toBe(true);
        expect(listed.quests.map((q: any) => q.id)).toContain(created.questId);
    });

    it('narrative_manage: add → search round-trips the note', async () => {
        const worldId = await seedWorld('Narrative World');
        const added = await narrativeCall({
            action: 'add',
            worldId,
            type: 'plot_thread',
            content: 'The goblin camp moves south at dawn.',
        });
        expect(added.success).toBe(true);
        expect(added.noteId).toBeTruthy();
        expect(added.type).toBe('plot_thread');

        const searched = await narrativeCall({ action: 'search', worldId, query: 'goblin camp' });
        expect(searched.count).toBeGreaterThanOrEqual(1);
        const note = searched.notes.find((n: any) => n.id === added.noteId);
        expect(note).toBeTruthy();
        expect(note.content).toBe('The goblin camp moves south at dawn.');
        expect(note.type).toBe('plot_thread');
    });
});