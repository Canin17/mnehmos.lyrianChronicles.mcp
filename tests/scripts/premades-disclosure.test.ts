/**
 * P2 regression tests — Turn-0 progressive disclosure for all 4 premades.
 *
 * Seeds each premade into a fresh DB, then proves via the real scene_manage
 * handler that at Turn 0 the LLM sees ONLY:
 *   - outline/list: the authored spoiler-free hook per scene (Scene 1
 *     revealed, later scenes sealed) — exact loot/chest items, reward
 *     amounts, and future combat rosters nowhere in the payloads;
 *   - current: the LIVE Scene 1 (latest-REVEALED preference — seeded NPCs
 *     appear in future scenes too) with its caches teaser-only.
 * And that the triggers unlock the exact module payloads:
 *   - reveal_secret on a sealed loot/rewards entry returns the verbatim
 *     bootstrap contents and persists (an idempotent re-seed keeps it);
 *   - reveal_scene flips the next scene to revealed (narration flows,
 *     conventional combat keys stay masked until reveal_secret).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeDb, getDb } from '../../src/storage/index.js';
import { handleSceneManage } from '../../src/server/consolidated/scene-manage.js';
import { handleSessionManage } from '../../src/server/consolidated/session-manage.js';
import { handleQuestManage } from '../../src/server/consolidated/quest-manage.js';
import { ModuleAssetSchema } from '../../src/schema/module-asset.js';
import { SceneRepository } from '../../src/storage/repos/scene.repo.js';
import { SCENE_DISCLOSURE as FORT_CAEN_DISCLOSURE, seedFortCaen } from '../../scripts/seed-fort-caen.js';
import { SCENE_DISCLOSURE as AGM_DISCLOSURE, seedAGraveMistake } from '../../scripts/seed-a-grave-mistake.js';
import { SCENE_DISCLOSURE as SKYWRECKED_DISCLOSURE, seedSkywreckedHeist } from '../../scripts/seed-skywrecked-heist.js';
import { SCENE_DISCLOSURE as WOL_DISCLOSURE, seedTheWebOfLies } from '../../scripts/seed-the-web-of-lies.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function loadBootstrap(bundle: string): any {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'docs', bundle, `${bundle}-bootstrap.json`), 'utf-8'));
}

// handleSceneManage ignores ctx (the router is stateless per call); a valid
// SessionContext shape keeps the LSP happy.
const ctx = { sessionId: 'premades-disclosure-test' };

async function sceneCall(args: Record<string, unknown>): Promise<{ payload: any; text: string }> {
    const result = await handleSceneManage(args, ctx) as any;
    const text = result.content[0].text as string;
    return { payload: JSON.parse(text), text };
}

interface SealedMeta {
    id: string;
    label: string;
    teaser: string;
}

type DisclosureTable = Record<string, {
    hook: string;
    roadmapTitle?: string;
    roadmapPlaceLabel?: string;
    openingNarration?: string;
    sealed?: { loot?: SealedMeta; rewards?: SealedMeta };
}>;

interface PremadeCase {
    label: string;
    /** Bootstrap dir name: docs/<bundle>/<bundle>-bootstrap.json. */
    bundle: string;
    disclosure: DisclosureTable;
    seed: () => Promise<{ worldId: string; sceneIds: string[] }>;
    /** Exact module contents that must NOT appear in any Turn-0 payload. */
    leakTokens: string[];
    /** Sealed caches to unlock: sceneId + the bootstrap key carrying contents. */
    sealedChecks: Array<{ sceneId: string; key: 'loot' | 'rewards' }>;
    /** First scene carrying a combat roster (masked conventional key). */
    combatSceneId: string;
}

const PREMades: PremadeCase[] = [
    {
        label: 'Trouble At Fort Caen',
        bundle: 'fort-caen',
        disclosure: FORT_CAEN_DISCLOSURE,
        seed: () => seedFortCaen(undefined, { log: false }),
        leakTokens: [
            'Grapeshot Flask',                 // scene-3 scavenge reward
            'scavenge_note',                   // scene-3 rewards internals
            'weapon_find',                     // scene-3 rewards internals
            "Hooge's Dual Short Swords",       // scene-6 loot
            'hooge_captured_alive_total',      // scene-6 rewards internals
            'interlude_points',                // scene-6 rewards internals
            'hooge-custody',                   // scene-6 branching outcome id
            'hobgoblin-tactician x1',          // scene-3 roster
            'hooge-farker x1',                 // scene-5 roster
        ],
        sealedChecks: [
            { sceneId: 'scene-3-ambush-in-the-woods', key: 'rewards' },
            { sceneId: 'scene-6-epilogue', key: 'loot' },
            { sceneId: 'scene-6-epilogue', key: 'rewards' },
        ],
        combatSceneId: 'scene-3-ambush-in-the-woods',
    },
    {
        label: 'A Grave Mistake',
        bundle: 'a-grave-mistake',
        disclosure: AGM_DISCLOSURE,
        seed: () => seedAGraveMistake(undefined, { log: false }),
        leakTokens: [
            'zombie x2',                       // scene-5/7 roster
            'skeleton x3',                     // scene-5 roster
            'wight x1',                        // scene-5/7 roster
            'necromancer x1',                  // scene-7 roster
            'gargoyle x2',                     // scene-7 roster
            'ghoul x2',                        // scene-7 roster
            'exp_per_completing_character',    // scene-8 rewards internals
            'Obsidian Skull',                  // scene-8 Clim table
            'clim_table',                      // scene-8 rewards internals
            'ending-a-heroic-beginnings',      // scene-8 branching outcome id
        ],
        sealedChecks: [
            { sceneId: 'scene-8-episode-end', key: 'rewards' },
        ],
        combatSceneId: 'scene-5-the-crypt-door',
    },
    {
        label: 'Skywrecked Heist',
        bundle: 'skywrecked-heist',
        disclosure: SKYWRECKED_DISCLOSURE,
        seed: () => seedSkywreckedHeist(undefined, { log: false }),
        leakTokens: [
            'DC 16 Wisdom save',               // scene-3 gem note
            'purple and silver veins',         // scene-3 gem note
            'Treasure Room contents',          // scene-3 loot
            'captain-slarix-emberwake x1',     // scene-4 roster
            'flintbun-quickpaw x1',            // scene-4/5 roster
            'return_ship_and_controller',      // scene-6 rewards internals
            'clim_per_pc',                     // scene-7 rewards internals
            'negotiate_success',               // scene-7 rewards internals
        ],
        sealedChecks: [
            { sceneId: 'scene-3-treasure-room-secret', key: 'loot' },
            { sceneId: 'scene-6-escape-sequence', key: 'rewards' },
            { sceneId: 'scene-7-ember-and-crown', key: 'rewards' },
        ],
        combatSceneId: 'scene-4-crew-confrontation',
    },
    {
        label: 'The Web Of Lies',
        bundle: 'the-web-of-lies',
        disclosure: WOL_DISCLOSURE,
        seed: () => seedTheWebOfLies(undefined, { log: false }),
        leakTokens: [
            'gigas-arachnidia x2',             // scene-3 roster
            'armored-spider x2',               // scene-3 roster
            'astral-spider x1',                // scene-3 roster
            'assassin x1',                     // scene-4 roster
            'animal-summoner x1',              // scene-6 roster
            'gather_parts',                    // scene-3 rewards internals
            'clim_note',                       // scene-3 rewards internals
            'maximum_clim',                    // scene-7 rewards internals
            'Summoner Captured / Arachnera Slain', // scene-7 Clim table
            'ending-a-web-of-lies',            // scene-7 branching outcome id
        ],
        sealedChecks: [
            { sceneId: 'scene-3-giant-spider-ambush', key: 'rewards' },
            { sceneId: 'scene-7-episode-end', key: 'rewards' },
        ],
        combatSceneId: 'scene-3-giant-spider-ambush',
    },
];

beforeEach(() => {
    closeDb();
    getDb(':memory:');
});

afterAll(() => {
    closeDb();
});

describe('premades — Turn-0 spoiler-free disclosure', () => {
    for (const premade of PREMades) {
        describe(premade.label, () => {
            it('outline + list expose the Scene 1 hook and future outlines only — exact contents do not leak', async () => {
                const boot = loadBootstrap(premade.bundle);
                const summary = await premade.seed();
                const sceneRepo = new SceneRepository(getDb());
                expect(summary.sceneIds).toEqual(boot.scenes.map((s: any) => s.id));

                // Seeded bookkeeping: authored hook per scene; Scene 1 revealed,
                // later scenes sealed with no revealed secrets.
                for (const scene of boot.scenes as any[]) {
                    const row = sceneRepo.findById(scene.id)!;
                    expect(row.engineState.hook).toBe(premade.disclosure[scene.id].hook);
                    expect(row.engineState.disclosure).toEqual({
                        revealed: scene.order === 1,
                        revealedSecrets: [],
                    });
                }

                const orders = (boot.scenes as any[]).map(s => s.order).sort((a: number, b: number) => a - b);
                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.success).toBe(true);
                expect(outline.payload.count).toBe(boot.scenes.length);
                expect(outline.payload.scenes.map((s: any) => s.order)).toEqual(orders);
                for (const row of outline.payload.scenes) {
                    expect(Object.keys(row).sort()).toEqual(['hook', 'id', 'order', 'placeLabel', 'revealed', 'title']);
                    // The hook IS the authored spoiler-free one-liner.
                    expect(row.hook).toBe(premade.disclosure[row.id].hook);
                    expect(row.hook.length).toBeGreaterThan(0);
                    expect(row.hook).not.toContain('\n');
                    expect(row.revealed).toBe(row.order === 1);
                }
                for (const token of premade.leakTokens) {
                    expect(outline.text).not.toContain(token);
                }

                const list = await sceneCall({ action: 'list', worldId: summary.worldId });
                expect(list.payload.spoilerSafe).toBe(true);
                expect(list.payload.count).toBe(boot.scenes.length);
                const scene1 = (boot.scenes as any[]).find(s => s.order === 1);
                // Revealed scenes get the disclosed view (SceneView has no
                // order field) — match by id; roadmap rows keep order.
                const liveRow = list.payload.scenes.find((s: any) => s.id === scene1.id);
                expect(liveRow.revealed).toBe(true);
                expect(liveRow.hook).toBe(premade.disclosure[scene1.id].hook);
                expect(typeof liveRow.narration).toBe('string');
                for (const row of list.payload.scenes.filter((s: any) => s.order > 1)) {
                    expect(row.revealed).toBe(false);
                    expect(row.narration).toBeUndefined();
                    expect(row.engineState).toBeUndefined();
                }
                for (const token of premade.leakTokens) {
                    expect(list.text).not.toContain(token);
                }
            });

            it('current returns the LIVE Scene 1 (latest-revealed preference) without future spoilers', async () => {
                const boot = loadBootstrap(premade.bundle);
                const summary = await premade.seed();
                const sceneRepo = new SceneRepository(getDb());
                const scene1Row = sceneRepo.findById(summary.sceneIds[0])!;
                // A scene-1 NPC who also appears in later scenes: Turn-0
                // 'current' must prefer the revealed scene, not the raw latest.
                const current = await sceneCall({
                    action: 'current',
                    worldId: summary.worldId,
                    characterId: scene1Row.participants[0],
                });
                expect(current.payload.scene.id).toBe(summary.sceneIds[0]);
                expect(current.payload.scene.revealed).toBe(true);
                expect(current.payload.scene.hook).toBe(premade.disclosure[summary.sceneIds[0]].hook);
                const scene1Boot = (boot.scenes as any[]).find((s: any) => s.order === 1);
                const expectedOpening = premade.disclosure[summary.sceneIds[0]].openingNarration ?? scene1Boot.setting;
                expect(current.payload.scene.narration).toBe(expectedOpening);
                // Scene 1's own beats, dmNotes, and skill checks stay masked (conventional sealed keys).
                expect(current.payload.scene.engineState.beats).toEqual({
                    sealed: true,
                    name: 'beats',
                    teaser: expect.any(String),
                });
                expect(current.payload.scene.engineState.dmNotes).toEqual({
                    sealed: true,
                    name: 'dmNotes',
                    teaser: expect.any(String),
                });
                expect(current.payload.scene.engineState.skillChecks).toEqual({
                    sealed: true,
                    name: 'skillChecks',
                    teaser: expect.any(String),
                });
                for (const token of premade.leakTokens) {
                    expect(current.text).not.toContain(token);
                }
            });

            it('reveal_secret returns the exact hidden payload; reveal_scene unlocks the next scene', async () => {
                const boot = loadBootstrap(premade.bundle);
                const summary = await premade.seed();
                const sceneRepo = new SceneRepository(getDb());

                // Teasers/labels carry no exact contents either.
                for (const check of premade.sealedChecks) {
                    const meta = premade.disclosure[check.sceneId].sealed![check.key]!;
                    for (const token of premade.leakTokens) {
                        expect(meta.label).not.toContain(token);
                        expect(meta.teaser).not.toContain(token);
                    }
                }

                // A combat scene FIRST (before its sealed caches open): the
                // roster is a masked conventional key, and reveal_secret
                // ('combat') returns it verbatim.
                const combat = await sceneCall({ action: 'reveal_scene', worldId: summary.worldId, sceneId: premade.combatSceneId });
                expect(combat.payload.scene.engineState.combat).toEqual({ sealed: true, name: 'combat', teaser: expect.any(String) });
                for (const token of premade.leakTokens) {
                    expect(combat.text).not.toContain(token);
                }
                const combatRev = await sceneCall({
                    action: 'reveal_secret',
                    worldId: summary.worldId,
                    sceneId: premade.combatSceneId,
                    secretId: 'combat',
                });
                const bootCombat = (boot.scenes as any[]).find(s => s.id === premade.combatSceneId);
                expect(combatRev.payload.contents).toEqual(bootCombat.combat);

                // Sealed caches unlock to the VERBATIM bootstrap payload.
                for (const check of premade.sealedChecks) {
                    const meta = premade.disclosure[check.sceneId].sealed![check.key]!;
                    const bootScene = (boot.scenes as any[]).find(s => s.id === check.sceneId);
                    const rev = await sceneCall({
                        action: 'reveal_secret',
                        worldId: summary.worldId,
                        sceneId: check.sceneId,
                        secretId: meta.id,
                    });
                    expect(rev.payload.success).toBe(true);
                    expect(rev.payload.contents).toEqual(bootScene[check.key]);
                    const d = sceneRepo.findById(check.sceneId)!.engineState.disclosure as any;
                    expect(d.revealed).toBe(true);
                    expect(d.revealedSecrets).toContain(meta.id);
                }

                // Unknown secret on a sealed-free scene errors with a suggestion.
                const bad = await sceneCall({
                    action: 'reveal_secret',
                    worldId: summary.worldId,
                    sceneId: summary.sceneIds[0],
                    secretId: 'nope',
                });
                expect(bad.payload.error).toBe(true);
                expect(bad.payload.code).toBe('SECRET_NOT_FOUND');

                // Idempotent re-seed: scenes skipped, reveal state intact.
                const second = await premade.seed();
                expect(second.sceneIds).toEqual(summary.sceneIds);
                for (const check of premade.sealedChecks) {
                    const persisted = sceneRepo.findById(check.sceneId)!.engineState.disclosure as any;
                    expect(persisted.revealedSecrets).toContain(premade.disclosure[check.sceneId].sealed![check.key]!.id);
                }

                // reveal_scene: the next scene unlocks — narration flows and
                // the roadmap flips.
                const scene2 = (boot.scenes as any[]).find(s => s.order === 2);
                const next = await sceneCall({ action: 'reveal_scene', worldId: summary.worldId, sceneId: scene2.id });
                expect(next.payload.success).toBe(true);
                expect(next.payload.scene.revealed).toBe(true);
                expect(next.payload.scene.narration.startsWith(scene2.setting)).toBe(true);
                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.scenes.find((s: any) => s.id === scene2.id).revealed).toBe(true);
            });

            it('Turn-0 tool guards: get, list_assets, show_asset, session_manage, quest_manage, briefs & assets', async () => {
                const boot = loadBootstrap(premade.bundle);
                const summary = await premade.seed();
                const sceneRepo = new SceneRepository(getDb());

                // 1. Every wired scene asset conforms to ModuleAssetSchema.
                let totalAssets = 0;
                for (const sceneId of summary.sceneIds) {
                    const row = sceneRepo.findById(sceneId)!;
                    const assets = (row.engineState.assets ?? []) as unknown[];
                    for (const asset of assets) {
                        const parsed = ModuleAssetSchema.safeParse(asset);
                        expect(parsed.success, `${premade.bundle}:${sceneId} asset invalid`).toBe(true);
                        totalAssets++;
                    }
                }
                expect(totalAssets).toBeGreaterThan(0);

                // 2. Unrevealed scene `get` returns roadmap row unless includeSpoilers: true.
                const scene2 = (boot.scenes as any[]).find(s => s.order === 2);
                const gatedGet = await sceneCall({ action: 'get', sceneId: scene2.id });
                expect(gatedGet.payload.spoilerSafe).toBe(true);
                expect(gatedGet.payload.scene.narration).toBeUndefined();
                expect(gatedGet.payload.scene.engineState).toBeUndefined();
                const rawGet = await sceneCall({ action: 'get', sceneId: scene2.id, includeSpoilers: true });
                expect(rawGet.payload.spoilerSafe).toBeUndefined();
                expect(typeof rawGet.payload.scene.narration).toBe('string');

                // 3. list_assets hides unrevealed scenes by default; show_asset refuses them.
                const turn0Assets = await sceneCall({ action: 'list_assets', worldId: summary.worldId });
                for (const row of turn0Assets.payload.assets) {
                    expect(row.sceneId).toBe(summary.sceneIds[0]);
                }
                const unrevealedAssetScene = summary.sceneIds.slice(1).find(id => {
                    const a = sceneRepo.findById(id)!.engineState.assets as Array<{ audience?: string }> | undefined;
                    return a?.some(x => x.audience === 'player');
                });
                if (unrevealedAssetScene) {
                    const hiddenList = await sceneCall({ action: 'list_assets', sceneId: unrevealedAssetScene });
                    expect(hiddenList.payload.count).toBe(0);
                    expect(hiddenList.payload.unrevealedScene).toBe(true);
                    const playerAsset = (sceneRepo.findById(unrevealedAssetScene)!.engineState.assets as Array<{ id: string; audience: string }>)
                        .find(a => a.audience === 'player')!;
                    const refused = await sceneCall({ action: 'show_asset', sceneId: unrevealedAssetScene, assetId: playerAsset.id });
                    expect(refused.payload.error).toBe(true);
                    expect(refused.payload.code).toBe('SCENE_NOT_REVEALED');
                }

                // 4. session_manage:get_context hides dm_only notes by default.
                const sessRes = await handleSessionManage({
                    action: 'get_context',
                    worldId: summary.worldId,
                    includeNarrative: true,
                    narrativeLimit: 50,
                }, ctx) as any;
                const sessText = sessRes.content[0].text as string;
                const sessMatch = sessText.match(/<!-- SESSION_MANAGE_JSON\n([\s\S]*?)\nSESSION_MANAGE_JSON -->/);
                const sessPayload = JSON.parse(sessMatch![1]);
                expect(sessPayload.narrative.length).toBe(1);
                expect(sessPayload.narrative[0].content).toContain(boot.player_brief.title);
                expect(sessPayload.narrative[0].content).not.toContain('Premise:');
                expect(sessPayload.narrative[0].content).not.toContain('Rewards:');

                // 5. quest_manage hides prerequisite-locked secret/background quests by default.
                const qList = await handleQuestManage({ action: 'list', worldId: summary.worldId }, ctx) as any;
                const qListPayload = JSON.parse(qList.content[0].text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/)?.[1] ?? qList.content[0].text);
                expect(qListPayload.count).toBe(1);
                const qListAll = await handleQuestManage({ action: 'list', worldId: summary.worldId, includeLocked: true }, ctx) as any;
                const qListAllPayload = JSON.parse(qListAll.content[0].text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/)?.[1] ?? qListAll.content[0].text);
                expect(qListAllPayload.count).toBe(2);
                const qJournal = await handleQuestManage({ action: 'discord_journal', worldId: summary.worldId, tab: 'available' }, ctx) as any;
                const qJournalPayload = JSON.parse(qJournal.content[0].text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/)?.[1] ?? qJournal.content[0].text);
                expect(qJournalPayload.count).toBe(1);
                const lockedId = qListAllPayload.quests.find((q: any) => q.id !== qListPayload.quests[0].id).id;
                const qLockedGet = await handleQuestManage({ action: 'get', questId: lockedId }, ctx) as any;
                const qLockedPayload = JSON.parse(qLockedGet.content[0].text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/)?.[1] ?? qLockedGet.content[0].text);
                expect(qLockedPayload.locked).toBe(true);
                expect(qLockedPayload.quest.name).toBe('Locked Quest');

                // 6. seed_module surfaces the character creation gate when 0 PCs exist.
                const seeded = await sceneCall({ action: 'seed_module', module: premade.bundle });
                expect(seeded.payload.needsCharacterCreation).toBe(true);
                expect(seeded.payload.onboardingHint?.needsCharacterCreation).toBe(true);

                // 7. Out-of-order reveal_scene attaches a non-blocking pacingWarning.
                const scene3 = (boot.scenes as any[]).find(s => s.order === 3);
                const jumped = await sceneCall({ action: 'reveal_scene', sceneId: scene3.id });
                expect(jumped.payload.success).toBe(true);
                expect(jumped.payload.pacingWarning).toContain('Skipping ahead');
            });
        });
    }
});