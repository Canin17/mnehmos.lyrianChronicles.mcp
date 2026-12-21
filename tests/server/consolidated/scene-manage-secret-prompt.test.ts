/**
 * Chunk D2 — scene_manage prompt_secret wiring: the interactive Discord
 * secret teaser card action.
 *
 * Covers:
 * - the SCENE_SECRET_JSON block carrying a valid discordSecretPrompt:
 *   SEALED -> amber teaser (label + teaser; the exact contents in NO
 *   surface — not the payload, not the embed, not the LLM-safe summary)
 *   + the 🔓 Open / Inspect button; revealed -> green opened card with
 *   the exact contents and no button,
 * - the chest_prompt / secret_card aliases + the withSession top-level
 *   inputSchema declaration (sceneId/secretId survive the strip),
 * - READ-ONLY: the scene row is byte-identical after the call,
 * - the NOT_FOUND / SECRET_NOT_FOUND error envelopes + conventional-key
 *   secrets (rewards with the synthesized teaser),
 * - the description refresh.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleSceneManage, SceneManageTool } from '../../../src/server/consolidated/scene-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { SceneRepository } from '../../../src/storage/repos/scene.repo.js';
import { randomUUID } from 'crypto';

// Force test mode
process.env.NODE_ENV = 'test';

const ctx = { worldId: '', partyId: '', encounterContext: null };

function parseSecretBlock(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- SCENE_SECRET_JSON\n([\s\S]*?)\nSCENE_SECRET_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

const CONTENTS_MARKER = 'EXACT-CONTENTS-MARKER';

describe('scene_manage prompt_secret (Chunk D2)', () => {
    let worldId: string;
    let pcId: string;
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

        pcId = randomUUID();
        charRepo.create({
            id: pcId,
            name: 'Cole Maddox',
            race: 'Human',
            characterClass: 'Paladin',
            level: 1,
            characterType: 'pc',
            hp: 9,
            maxHp: 9,
            ac: 11,
            stats: { str: 10, dex: 10, con: 10, int: 14, wis: 14, cha: 10 },
            createdAt: now,
            updatedAt: now
        });
    });

    /** Commit a scene carrying the sealed chest entry; returns its id. */
    async function commitSealedScene(): Promise<string> {
        const result = await handleSceneManage({
            action: 'set',
            worldId,
            title: 'The Sealed Cache',
            narration: 'The party finds a sealed cache beneath the wayshrine.',
            engineState: {
                sealed: [{
                    id: 'chest-a',
                    label: 'Sealed chest',
                    teaser: 'Dust, rumors, and a stuck lid.',
                    contents: CONTENTS_MARKER
                }]
            },
            participants: [pcId]
        }, ctx) as any;
        return JSON.parse(result.content[0].text).sceneId;
    }

    describe('tool definition', () => {
        it('declares sceneId + secretId on the top-level inputSchema (withSession stripping)', () => {
            const parsed = SceneManageTool.inputSchema.parse({
                action: 'prompt_secret',
                sceneId: 'scene-1',
                secretId: 'chest-a'
            });
            expect(parsed.sceneId).toBe('scene-1');
            expect(parsed.secretId).toBe('chest-a');
        });

        it('lists the action and aliases in the description', () => {
            for (const token of ['prompt_secret', 'chest_prompt', 'secret_card', 'SCENE_SECRET']) {
                expect(SceneManageTool.description).toContain(token);
            }
        });
    });

    describe('prompt_secret', () => {
        it('builds the SEALED teaser card: amber, label + teaser, NO contents, Open button', async () => {
            const sceneId = await commitSealedScene();
            const result = await handleSceneManage({ action: 'prompt_secret', sceneId, secretId: 'chest-a' }, ctx) as any;
            expect(result.content[0].text).toContain('<!-- SCENE_SECRET_JSON');
            const data = parseSecretBlock(result);
            expect(data.actionType).toBe('prompt_secret');
            expect(data.success).toBe(true);
            expect(data.revealed).toBe(false);
            expect(data.label).toBe('Sealed chest');

            const payload = data.discordSecretPrompt;
            expect(payload.version).toBe(1);
            expect(payload.revealed).toBe(false);
            expect(payload.teaser).toBe('Dust, rumors, and a stuck lid.');
            expect(payload.contents).toBeUndefined();
            // SPOILER SAFETY: the exact contents leak nowhere — not the
            // payload, not the embed, not the LLM-safe summary text.
            expect(JSON.stringify(payload)).not.toContain(CONTENTS_MARKER);
            expect(result.content[0].text).not.toContain(CONTENTS_MARKER);
            expect(result.content[0].text).toContain('Dust, rumors, and a stuck lid.');
            expect(payload.embed.color).toBe(0xfab21e);
            // ONE 🔓 Open / Inspect button (primary) with the stateless customId.
            expect(payload.components).toHaveLength(1);
            const button = payload.components[0].components[0];
            expect(button.label).toBe('Open / Inspect');
            expect(button.style).toBe(1);
            expect(button.custom_id).toBe(`lyrian_secret:${sceneId}:chest-a:open`);
        });

        it('shows the OPENED card (green, exact contents, no button) after reveal_secret', async () => {
            const sceneId = await commitSealedScene();
            await handleSceneManage({ action: 'reveal_secret', sceneId, secretId: 'chest-a' }, ctx);
            const result = await handleSceneManage({ action: 'prompt_secret', sceneId, secretId: 'chest-a' }, ctx) as any;
            const data = parseSecretBlock(result);
            expect(data.revealed).toBe(true);
            const payload = data.discordSecretPrompt;
            expect(payload.revealed).toBe(true);
            expect(payload.contents).toContain(CONTENTS_MARKER);
            expect(payload.embed.color).toBe(0x57f287);
            expect(payload.components).toHaveLength(0);
            // The revealed summary carries the contents — the spoiler is out.
            expect(result.content[0].text).toContain(CONTENTS_MARKER);
        });

        it('routes the chest_prompt / secret_card aliases to the same action', async () => {
            const sceneId = await commitSealedScene();
            for (const alias of ['chest_prompt', 'secret_card']) {
                const result = await handleSceneManage({ action: alias, sceneId, secretId: 'chest-a' }, ctx) as any;
                const data = parseSecretBlock(result);
                expect(data.actionType).toBe('prompt_secret');
                expect(data.success).toBe(true);
                expect(data.discordSecretPrompt.secretId).toBe('chest-a');
            }
        });

        it('errors NOT_FOUND on an unknown scene', async () => {
            const result = await handleSceneManage({ action: 'prompt_secret', sceneId: 'd2-nope', secretId: 'chest-a' }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.error).toBe(true);
            expect(payload.code).toBe('NOT_FOUND');
        });

        it('errors SECRET_NOT_FOUND on an unknown secret, listing the known ids', async () => {
            const sceneId = await commitSealedScene();
            const result = await handleSceneManage({ action: 'prompt_secret', sceneId, secretId: 'd2-nope' }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);
            expect(payload.error).toBe(true);
            expect(payload.code).toBe('SECRET_NOT_FOUND');
            expect(payload.suggestion).toContain('chest-a');
        });

        it('covers conventional sealed keys (rewards) with the synthesized teaser', async () => {
            const setResult = await handleSceneManage({
                action: 'set',
                worldId,
                title: 'Rewards Scene',
                narration: 'The reward is tabled.',
                engineState: { rewards: ['500 Clim', 'healing potion'] },
                participants: [pcId]
            }, ctx) as any;
            const sceneId = JSON.parse(setResult.content[0].text).sceneId;
            const result = await handleSceneManage({ action: 'prompt_secret', sceneId, secretId: 'rewards' }, ctx) as any;
            const data = parseSecretBlock(result);
            expect(data.success).toBe(true);
            expect(data.label).toBe('rewards');
            expect(data.discordSecretPrompt.teaser).toBe('Sealed rewards — reveal with reveal_secret("rewards").');
            expect(data.discordSecretPrompt.contents).toBeUndefined();
        });

        it('is READ-ONLY: the scene row is byte-identical after the call', async () => {
            const sceneId = await commitSealedScene();
            const repo = new SceneRepository(db);
            const before = JSON.stringify(repo.findById(sceneId));
            await handleSceneManage({ action: 'prompt_secret', sceneId, secretId: 'chest-a' }, ctx);
            expect(JSON.stringify(repo.findById(sceneId))).toBe(before);
        });
    });
});
