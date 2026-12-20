import { handleSceneManage, SceneManageTool } from '../../../src/server/consolidated/scene-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { SceneRepository } from '../../../src/storage/repos/scene.repo.js';
import { buildSceneSlice } from '../../../src/agent/prompt/slices/scene.js';
import { randomUUID } from 'crypto';

describe('scene_manage consolidated tool', () => {
    let worldId: string;
    let coleId: string;
    let renataId: string;
    let bohdanId: string;
    let db: ReturnType<typeof getDb>;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        const worldRepo = new WorldRepository(db);
        const charRepo = new CharacterRepository(db);

        worldId = randomUUID();
        const now = new Date().toISOString();
        worldRepo.create({
            id: worldId,
            name: 'Sebastopyr',
            seed: 'pd-606',
            width: 100,
            height: 100,
            tileData: '{}',
            createdAt: now,
            updatedAt: now
        });

        const mkChar = (name: string, cls: string) => {
            const id = randomUUID();
            charRepo.create({
                id,
                name,
                race: 'Human',
                characterClass: cls,
                level: 1,
                characterType: 'pc',
                hp: 9,
                maxHp: 9,
                ac: 11,
                stats: { str: 10, dex: 10, con: 10, int: 14, wis: 14, cha: 10 },
                createdAt: now,
                updatedAt: now
            });
            return id;
        };

        coleId = mkChar('Cole Maddox', 'Paladin');
        renataId = mkChar('Renata Salk', 'Field Surgeon');
        bohdanId = mkChar('Bohdan Cerny', 'Mason');
    });

    const ctx = { worldId: '', partyId: '', encounterContext: null };

    describe('tool definition', () => {
        it('exposes the canonical name', () => {
            expect(SceneManageTool.name).toBe('scene_manage');
        });

        it('lists all actions in the description', () => {
            expect(SceneManageTool.description).toContain('set');
            expect(SceneManageTool.description).toContain('list');
            expect(SceneManageTool.description).toContain('current');
        });
    });

    describe('action: set', () => {
        it('commits a scene and returns the persisted record', async () => {
            const result = await handleSceneManage({
                action: 'set',
                worldId,
                title: 'What the Hour Can Honestly Hold',
                whenLabel: 'PD 606 · Day 1 · 00:15',
                placeLabel: 'Vocation House Inner Chamber, Sebastopyr',
                narration: 'The address has closed. Mnehmos stands at the foot of the seven steps.',
                engineState: {
                    vas_halidani: '6412/15468',
                    brass_nail_line: 'nominal',
                    language_bridge_expires: 'PD 606 · Day 3 · 18:00'
                },
                participants: [coleId, renataId, bohdanId]
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.success).toBe(true);
            expect(payload.scene.title).toBe('What the Hour Can Honestly Hold');
            expect(payload.scene.participants).toEqual([coleId, renataId, bohdanId]);
            expect(payload.scene.engineState.vas_halidani).toBe('6412/15468');
        });

        it('rejects unknown world', async () => {
            const result = await handleSceneManage({
                action: 'set',
                worldId: 'nope',
                narration: 'x',
                participants: [coleId]
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.error).toBe(true);
            expect(payload.code).toBe('WORLD_NOT_FOUND');
        });

        it('rejects unknown participants', async () => {
            const result = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'x',
                participants: [coleId, 'ghost-id']
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.error).toBe(true);
            expect(payload.code).toBe('PARTICIPANT_NOT_FOUND');
        });

        it('returns a friendly conflict error instead of raw SQLite UNIQUE failure on duplicate sceneId (BUG-13)', async () => {
            const first = await handleSceneManage({
                action: 'set',
                worldId,
                sceneId: 'scene-dup-1',
                narration: 'initial frame',
                participants: [coleId]
            }, ctx) as any;
            expect(JSON.parse(first.content[0].text).success).toBe(true);

            const second = await handleSceneManage({
                action: 'set',
                worldId,
                sceneId: 'scene-dup-1',
                narration: 'duplicate frame',
                participants: [coleId]
            }, ctx) as any;
            const payload = JSON.parse(second.content[0].text);
            expect(payload.error).toBe(true);
            expect(payload.code).toBe('SCENE_ALREADY_EXISTS');
            expect(payload.message).not.toContain('UNIQUE constraint');
        });
    });

    describe('action: current — auto-injection lookup', () => {
        it('returns the latest scene for a participant', async () => {
            const setRes = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'first frame',
                participants: [coleId, renataId]
            }, ctx) as any;
            const sceneId = JSON.parse(setRes.content[0].text).sceneId;

            const curRes = await handleSceneManage({
                action: 'current',
                worldId,
                characterId: coleId
            }, ctx) as any;
            const payload = JSON.parse(curRes.content[0].text);
            expect(payload.scene.id).toBe(sceneId);
        });

        it('returns null for a character never in any scene', async () => {
            const result = await handleSceneManage({
                action: 'current',
                worldId,
                characterId: bohdanId
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.scene).toBeNull();
        });

        it('finds the most recent when multiple scenes exist', async () => {
            await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'scene 1',
                participants: [coleId]
            }, ctx);

            await new Promise(r => setTimeout(r, 5));
            const sndRes = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'scene 2',
                participants: [coleId, renataId]
            }, ctx) as any;
            const sndId = JSON.parse(sndRes.content[0].text).sceneId;

            const curRes = await handleSceneManage({
                action: 'current',
                worldId,
                characterId: coleId
            }, ctx) as any;
            const payload = JSON.parse(curRes.content[0].text);
            expect(payload.scene.id).toBe(sndId);
            expect(payload.scene.narration).toBe('scene 2');
        });

        it('the LIKE match is verified against the parsed array (no prefix false positives)', () => {
            const repo = new SceneRepository(db);
            const longId = 'aaaa1234-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
            const shortId = 'aaaa1234';
            const now = new Date().toISOString();
            repo.create({
                id: randomUUID(),
                worldId,
                narration: 'should not match shortId',
                participants: [longId],
                createdAt: now
            } as any);

            const found = repo.findLatestForParticipant(shortId, worldId);
            expect(found).toBeNull();
        });
    });

    describe('buildSceneSlice — what the agent sees', () => {
        it('renders title, when, place, narration, engine state, and party roster', async () => {
            await handleSceneManage({
                action: 'set',
                worldId,
                title: 'The Naming',
                whenLabel: 'PD 606 · Day 1 · 00:15',
                placeLabel: 'Vocation House Inner Chamber',
                narration: 'The address has closed.',
                engineState: { vas: '6412/15468', brass: 'nominal' },
                participants: [coleId, renataId, bohdanId]
            }, ctx);

            const sceneRepo = new SceneRepository(db);
            const charRepo = new CharacterRepository(db);
            const slice = buildSceneSlice(coleId, sceneRepo, charRepo);
            expect(slice).not.toBeNull();
            expect(slice).toContain('CURRENT SCENE');
            expect(slice).toContain('The Naming');
            expect(slice).toContain('PD 606 · Day 1 · 00:15');
            expect(slice).toContain('The address has closed.');
            expect(slice).toContain('vas: 6412/15468');
            expect(slice).toContain('Cole Maddox');
            expect(slice).toContain('Renata Salk');
            expect(slice).toContain('Bohdan Cerny');
            expect(slice).toContain('You submit your CHARACTER\'S INTENT');
        });

        it('returns null when the character has no scenes', () => {
            const sceneRepo = new SceneRepository(db);
            const charRepo = new CharacterRepository(db);
            const slice = buildSceneSlice(coleId, sceneRepo, charRepo);
            expect(slice).toBeNull();
        });
    });

    describe('action: list', () => {
        it('returns recent scenes newest-first', async () => {
            await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'first',
                participants: [coleId]
            }, ctx);
            await new Promise(r => setTimeout(r, 5));
            await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'second',
                participants: [coleId]
            }, ctx);

            const result = await handleSceneManage({
                action: 'list',
                worldId,
                limit: 5
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.count).toBe(2);
            expect(payload.scenes[0].narration).toBe('second');
            expect(payload.scenes[1].narration).toBe('first');
        });
    });

    // ── Progressive disclosure (scene-disclosure-api P1) ─────────────────
    // The DM sees the LIVE scene in full (sealed loot/chests as teaser
    // stubs), the ROADMAP (1 line/scene, no rosters/loot/rewards/DM notes)
    // for the world, and unlocks scenes/entries via reveal_scene /
    // reveal_secret when the players trigger the event. Reveal state is
    // persisted in engineState.disclosure — no migration.
    describe('progressive disclosure', () => {
        const BASE_TS = Date.now() - 30 * 60_000;

        const mkFutureScene = (order: number, id: string, engineState: Record<string, unknown>, narration: string) => {
            new SceneRepository(db).create({
                id,
                worldId,
                title: `Scene ${order}`,
                placeLabel: `Place ${order}`,
                narration,
                engineState,
                participants: [coleId],
                createdAt: new Date(BASE_TS + order * 60_000).toISOString()
            });
            return id;
        };

        /** Future scenes 2–3 (unrevealed, earlier timestamps) + the live scene 1 via set (latest). */
        const seedWorld = async (): Promise<string> => {
            mkFutureScene(3, 'scene-3', {
                order: 3,
                rewards: { interlude_points: 1 },
                branchingOutcomes: { pacifist: 'Hooge talks his way out.' },
                sealed: [{ id: 'trap-3', label: 'Pit trap', teaser: 'A tripwire glints.', contents: { damage: '2d6' } }]
            }, 'Scene 3 narration.\n\nDM notes:\n- Hooge parleys.');
            mkFutureScene(2, 'scene-2', {
                order: 2,
                combat: { roster: ['hooge-farker x1', 'hobgoblin-fighter x5'], encounter_start: 'Stratagem: Lightning.' },
                rewards: { exp: 100, clim: 300 },
                dmNotes: ['Boss monologue: Hooge mocks the party.']
            }, 'Scene 2 narration.\n\nDM notes:\n- Hooge enters monologuing.');
            const setRes = await handleSceneManage({
                action: 'set',
                worldId,
                title: 'Bread and Beer Briefing',
                placeLabel: 'Bread and Beer Tavern',
                narration: 'Mickey introduces himself over warm bread.\n\nDM notes:\n- Subvert the menace perception.',
                engineState: {
                    order: 1,
                    hook: 'The briefing that starts everything.',
                    loot: [{ item: 'Healing Potion', amount: 2 }],
                    combat: { roster: ['hobgoblin-fighter x2'] },
                    dmNotes: ['Subvert the menace perception.'],
                    sealed: [{ id: 'chest-1', label: 'Locked chest under the table', teaser: 'Something glints beneath the oilskin.', contents: { items: ['Silver key', '50 Clim'], note: 'Mickey forgot the key.' } }]
                },
                participants: [coleId]
            }, ctx) as any;
            return JSON.parse(setRes.content[0].text).sceneId as string;
        };

        it('outline returns the 1-line roadmap and hides rosters, loot, rewards, and DM notes', async () => {
            const scene1 = await seedWorld();
            const result = await handleSceneManage({ action: 'outline', worldId }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.success).toBe(true);
            expect(payload.count).toBe(3);
            expect(payload.scenes.map((s: any) => s.order)).toEqual([1, 2, 3]);
            for (const row of payload.scenes) {
                expect(Object.keys(row).sort()).toEqual(['hook', 'id', 'order', 'placeLabel', 'revealed', 'title']);
            }
            expect(payload.scenes.find((s: any) => s.id === scene1).revealed).toBe(true);
            expect(payload.scenes.find((s: any) => s.order === 2).revealed).toBe(false);
            expect(payload.scenes.find((s: any) => s.order === 3).revealed).toBe(false);
            // hook: engineState.hook when authored, else the first narration line.
            expect(payload.scenes.find((s: any) => s.order === 1).hook).toBe('The briefing that starts everything.');
            expect(payload.scenes.find((s: any) => s.order === 2).hook).toBe('Scene 2 narration.');
            const text = result.content[0].text;
            expect(text).not.toContain('hooge-farker');
            expect(text).not.toContain('Healing Potion');
            expect(text).not.toContain('interlude_points');
            expect(text).not.toContain('Hooge mocks');
            expect(text).not.toContain('Silver key');
        });

        it('current returns the live scene in full but keeps sealed loot/chest teaser-only', async () => {
            await seedWorld();
            const result = await handleSceneManage({ action: 'current', worldId, characterId: coleId }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.scene.narration).toContain('Mickey introduces himself');
            expect(payload.scene.revealed).toBe(true);
            expect(payload.scene.hook).toBe('The briefing that starts everything.');
            expect(payload.scene.engineState.order).toBe(1);
            expect(payload.scene.engineState.loot).toEqual({ sealed: true, name: 'loot', teaser: expect.any(String) });
            expect(payload.scene.engineState.combat).toEqual({ sealed: true, name: 'combat', teaser: expect.any(String) });
            expect(payload.scene.engineState.dmNotes).toEqual({ sealed: true, name: 'dmNotes', teaser: expect.any(String) });
            expect(payload.scene.engineState.sealed).toEqual([{ id: 'chest-1', label: 'Locked chest under the table', teaser: 'Something glints beneath the oilskin.', sealed: true }]);
            expect(payload.scene.engineState.disclosure).toBeUndefined();
            const text = result.content[0].text;
            expect(text).not.toContain('Healing Potion');
            expect(text).not.toContain('Silver key');
            expect(text).not.toContain('Mickey forgot');
            expect(text).not.toContain('hobgoblin-fighter x2');
        });

        it('reveal_secret returns exact contents and persists across reads', async () => {
            const scene1 = await seedWorld();
            const rev = await handleSceneManage({ action: 'reveal_secret', worldId, sceneId: scene1, secretId: 'chest-1' }, ctx) as any;
            const payload = JSON.parse(rev.content[0].text);
            expect(payload.success).toBe(true);
            expect(payload.contents).toEqual({ items: ['Silver key', '50 Clim'], note: 'Mickey forgot the key.' });
            expect(payload.scene.engineState.sealed[0].contents).toEqual({ items: ['Silver key', '50 Clim'], note: 'Mickey forgot the key.' });

            // Conventional spoiler keys reveal by name too.
            const rev2 = await handleSceneManage({ action: 'reveal_secret', worldId, sceneId: scene1, secretId: 'loot' }, ctx) as any;
            expect(JSON.parse(rev2.content[0].text).contents).toEqual([{ item: 'Healing Potion', amount: 2 }]);

            // Persists across reads (current + the persisted row).
            const cur = JSON.parse((await handleSceneManage({ action: 'current', worldId, characterId: coleId }, ctx) as any).content[0].text);
            expect(cur.scene.engineState.sealed[0].contents).toEqual({ items: ['Silver key', '50 Clim'], note: 'Mickey forgot the key.' });
            expect(cur.scene.engineState.loot).toEqual([{ item: 'Healing Potion', amount: 2 }]);
            const persisted = new SceneRepository(db).findById(scene1)!;
            expect(persisted.engineState.disclosure).toEqual({ revealed: true, revealedSecrets: ['chest-1', 'loot'] });

            // Unknown entry / unknown scene.
            const bad = JSON.parse((await handleSceneManage({ action: 'reveal_secret', worldId, sceneId: scene1, secretId: 'nope' }, ctx) as any).content[0].text);
            expect(bad.error).toBe(true);
            expect(bad.code).toBe('SECRET_NOT_FOUND');
            expect(bad.suggestion).toContain('chest-1');
            const missing = JSON.parse((await handleSceneManage({ action: 'reveal_secret', worldId, sceneId: 'ghost', secretId: 'chest-1' }, ctx) as any).content[0].text);
            expect(missing.error).toBe(true);
            expect(missing.code).toBe('NOT_FOUND');
        });

        it('reveal_scene unlocks a future scene (sealed entries stay masked) and persists', async () => {
            await seedWorld();
            const rev = await handleSceneManage({ action: 'reveal_scene', worldId, sceneId: 'scene-2' }, ctx) as any;
            const payload = JSON.parse(rev.content[0].text);
            expect(payload.success).toBe(true);
            expect(payload.scene.revealed).toBe(true);
            expect(payload.scene.narration).toContain('Scene 2 narration.');
            // Individually sealed entries stay masked until reveal_secret.
            expect(payload.scene.engineState.combat).toEqual({ sealed: true, name: 'combat', teaser: expect.any(String) });
            expect(payload.scene.engineState.rewards).toEqual({ sealed: true, name: 'rewards', teaser: expect.any(String) });
            const text = rev.content[0].text;
            expect(text).not.toContain('hooge-farker');
            expect(text).not.toContain('Boss monologue');
            // Persists: outline + list (revealed scenes get the full view) + the row.
            const outline = JSON.parse((await handleSceneManage({ action: 'outline', worldId }, ctx) as any).content[0].text);
            expect(outline.scenes.find((s: any) => s.id === 'scene-2').revealed).toBe(true);
            const list = JSON.parse((await handleSceneManage({ action: 'list', worldId }, ctx) as any).content[0].text);
            const row2 = list.scenes.find((s: any) => s.id === 'scene-2');
            expect(row2.narration).toContain('Scene 2 narration.');
            expect(row2.revealed).toBe(true);
            expect(new SceneRepository(db).findById('scene-2')!.engineState.disclosure).toEqual({ revealed: true, revealedSecrets: [] });
            const missing = JSON.parse((await handleSceneManage({ action: 'reveal_scene', worldId, sceneId: 'ghost' }, ctx) as any).content[0].text);
            expect(missing.error).toBe(true);
            expect(missing.code).toBe('NOT_FOUND');
        });

        it('list defaults to spoiler-safe summaries; includeSpoilers exposes raw rows', async () => {
            const scene1 = await seedWorld();
            const def = JSON.parse((await handleSceneManage({ action: 'list', worldId }, ctx) as any).content[0].text);
            expect(def.count).toBe(3);
            // Revealed scene → full disclosed view (narration + masked engineState).
            const row1 = def.scenes.find((s: any) => s.id === scene1);
            expect(row1.narration).toContain('Mickey introduces');
            expect(row1.revealed).toBe(true);
            expect(row1.engineState.loot).toEqual({ sealed: true, name: 'loot', teaser: expect.any(String) });
            // Unrevealed scenes → roadmap rows (no narration, no engineState).
            const row2 = def.scenes.find((s: any) => s.id === 'scene-2');
            expect(row2.narration).toBeUndefined();
            expect(row2.engineState).toBeUndefined();
            expect(row2.revealed).toBe(false);
            expect(row2.hook).toBe('Scene 2 narration.');
            const row3 = def.scenes.find((s: any) => s.id === 'scene-3');
            expect(row3.revealed).toBe(false);
            expect(JSON.stringify(def)).not.toContain('hooge-farker');
            expect(JSON.stringify(def)).not.toContain('Pit trap');
            // includeSpoilers → raw rows (exact contents + bookkeeping).
            const raw = JSON.parse((await handleSceneManage({ action: 'list', worldId, includeSpoilers: true }, ctx) as any).content[0].text);
            expect(raw.count).toBe(3);
            const raw1 = raw.scenes.find((s: any) => s.id === scene1);
            expect(raw1.engineState.loot).toEqual([{ item: 'Healing Potion', amount: 2 }]);
            expect(raw1.engineState.sealed[0].contents.items).toContain('Silver key');
            expect(raw1.engineState.disclosure.revealed).toBe(true);
        });

        it('get stays raw (backward compat) and aliases route the new actions', async () => {
            const scene1 = await seedWorld();
            const got = JSON.parse((await handleSceneManage({ action: 'get', sceneId: scene1 }, ctx) as any).content[0].text);
            expect(got.scene.engineState.loot).toEqual([{ item: 'Healing Potion', amount: 2 }]);
            expect(got.scene.engineState.sealed[0].contents.items).toContain('Silver key');
            expect(got.scene.hook).toBeUndefined();
            expect(got.scene.revealed).toBeUndefined();
            // Aliases: roadmap → outline, reveal-scene → reveal_scene, open_chest → reveal_secret.
            const roadmap = JSON.parse((await handleSceneManage({ action: 'roadmap', worldId }, ctx) as any).content[0].text);
            expect(roadmap.actionType).toBe('outline');
            const reveal = JSON.parse((await handleSceneManage({ action: 'reveal-scene', worldId, sceneId: 'scene-2' }, ctx) as any).content[0].text);
            expect(reveal.actionType).toBe('reveal_scene');
            const openChest = JSON.parse((await handleSceneManage({ action: 'open_chest', worldId, sceneId: scene1, secretId: 'chest-1' }, ctx) as any).content[0].text);
            expect(openChest.actionType).toBe('reveal_secret');
            expect(openChest.contents.items).toContain('Silver key');
        });

        it('outline on a world with no scenes returns an empty roadmap', async () => {
            const res = JSON.parse((await handleSceneManage({ action: 'outline', worldId: 'nope' }, ctx) as any).content[0].text);
            expect(res.count).toBe(0);
            expect(res.scenes).toEqual([]);
        });

        it('set marks the committed scene revealed; the agent slice hides disclosure bookkeeping', async () => {
            const setRes = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'Live scene.',
                participants: [coleId],
                engineState: { vas: '6412/15468', disclosure: { revealed: false } }
            }, ctx) as any;
            const payload = JSON.parse(setRes.content[0].text);
            expect(payload.scene.engineState.disclosure.revealed).toBe(true);
            const slice = buildSceneSlice(coleId, new SceneRepository(db), new CharacterRepository(db));
            expect(slice).toContain('vas: 6412/15468');
            expect(slice).not.toContain('disclosure');
        });
    });
});
