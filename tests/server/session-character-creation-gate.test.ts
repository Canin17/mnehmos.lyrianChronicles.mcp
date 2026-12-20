/**
 * GM character creation onboarding gate
 *
 * When a campaign has no player characters, session_manage (initialize /
 * get_context) must flag needsCharacterCreation + pcCount + gmDirective and
 * render a STOP banner at the top pointing the GM at the 6-step Lyrian
 * v0.13.3 creation flow. scene_manage:set must attach a non-blocking
 * onboardingHint when no participant is a PC (seeded/cutscene scenes still
 * commit).
 */

import { handleSessionManage } from '../../src/server/consolidated/session-manage.js';
import { handleSceneManage } from '../../src/server/consolidated/scene-manage.js';
import { handleCharacterManage } from '../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'gate-test' };

function parseTag(text: string, tag: string): any {
    const m = text.match(new RegExp(`<!-- ${tag}_JSON\\n([\\s\\S]*?)\\n${tag}_JSON -->`));
    if (m) return JSON.parse(m[1]);
    return { parse_failed: true, rawText: text };
}

interface Fixture {
    db: ReturnType<typeof getDb>;
    worldId: string;
    now: string;
}

function freshWorld(): Fixture {
    closeDb();
    const db = getDb(':memory:');
    const now = new Date().toISOString();
    const worldId = randomUUID();
    new WorldRepository(db).create({
        id: worldId,
        name: 'Fort Caen Approach',
        seed: 'fc-1',
        width: 100,
        height: 100,
        tileData: '{}',
        createdAt: now,
        updatedAt: now
    });
    return { db, worldId, now };
}

function seedCharacter(db: Fixture['db'], now: string, name: string, characterType: string): string {
    const id = randomUUID();
    new CharacterRepository(db).create({
        id,
        name,
        race: 'Human',
        characterClass: 'Adventurer',
        characterType,
        level: 1,
        hp: 10,
        maxHp: 10,
        ac: 10,
        stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
        createdAt: now,
        updatedAt: now
    } as any);
    return id;
}

describe('GM character creation onboarding gate', () => {
    describe('session_manage', () => {
        it('initialize flags an empty campaign with a STOP banner and gmDirective', async () => {
            freshWorld();
            const result = await handleSessionManage({ action: 'initialize' }, ctx);
            const text = result.content[0].text;
            const data = parseTag(text, 'SESSION_MANAGE');

            expect(data.needsCharacterCreation).toBe(true);
            expect(data.pcCount).toBe(0);
            expect(data.gmDirective).toBeTruthy();
            expect(text).toContain('STOP');
            expect(text).toContain('NO PLAYER CHARACTERS');
            // Banner sits at the TOP of the rich-text response.
            expect(text.indexOf('STOP')).toBeLessThan(text.indexOf('SESSION INITIALIZED'));
            // The banner points at the Lyrian creation flow.
            expect(text).toContain('unlock_class');
            expect(text).toContain('finalize_creation');
        });

        it('get_context flags an empty campaign the same way', async () => {
            freshWorld();
            const result = await handleSessionManage({ action: 'get_context' }, ctx);
            const text = result.content[0].text;
            const data = parseTag(text, 'SESSION_MANAGE');

            expect(data.needsCharacterCreation).toBe(true);
            expect(data.pcCount).toBe(0);
            expect(data.gmDirective).toBeTruthy();
            expect(text).toContain('STOP');
            expect(text.indexOf('STOP')).toBeLessThan(text.indexOf('NARRATIVE CONTEXT'));
        });

        it('keeps NPC-only campaigns flagged (Fort Caen seeded shape: npc + enemy rows)', async () => {
            const { db, now } = freshWorld();
            // Fort Caen seeds NPCs with character_type 'npc'/'enemy' while
            // unit_tier defaults to 'pc' — the gate must still count 0 PCs.
            seedCharacter(db, now, 'Captain Vane', 'npc');
            seedCharacter(db, now, 'Hooge Farker', 'enemy');

            const init = await handleSessionManage({ action: 'initialize' }, ctx);
            const initData = parseTag(init.content[0].text, 'SESSION_MANAGE');
            expect(initData.needsCharacterCreation).toBe(true);
            expect(initData.pcCount).toBe(0);

            const context = await handleSessionManage({ action: 'get_context' }, ctx);
            const contextData = parseTag(context.content[0].text, 'SESSION_MANAGE');
            expect(contextData.needsCharacterCreation).toBe(true);
            expect(contextData.pcCount).toBe(0);
        });

        it('clears the gate after character_manage:create adds a real PC', async () => {
            freshWorld();
            const created = await handleCharacterManage({ action: 'create', name: 'Gate Test PC' }, ctx);
            const createdData = parseTag(created.content[0].text, 'CHARACTER_MANAGE');
            expect(createdData.id).toBeTruthy();

            const result = await handleSessionManage({ action: 'initialize' }, ctx);
            const text = result.content[0].text;
            const data = parseTag(text, 'SESSION_MANAGE');

            expect(data.needsCharacterCreation).toBe(false);
            expect(data.pcCount).toBe(1);
            expect(data.gmDirective).toBeUndefined();
            expect(text).not.toContain('NO PLAYER CHARACTERS');
        });
    });

    describe('scene_manage set', () => {
        it('attaches a non-blocking onboardingHint when only NPCs participate', async () => {
            const { db, worldId, now } = freshWorld();
            const npcId = seedCharacter(db, now, 'Captain Vane', 'npc');
            const enemyId = seedCharacter(db, now, 'Hooge Farker', 'enemy');

            const result = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'The gate closes at dusk.',
                participants: [npcId, enemyId]
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);

            // Scene still commits — the hint never blocks.
            expect(payload.success).toBe(true);
            expect(payload.sceneId).toBeTruthy();
            expect(payload.onboardingHint).toBeDefined();
            expect(payload.onboardingHint.needsCharacterCreation).toBe(true);
        });

        it('omits onboardingHint when a PC participates', async () => {
            const { db, worldId, now } = freshWorld();
            const pcId = seedCharacter(db, now, 'Gate Test PC', 'pc');

            const result = await handleSceneManage({
                action: 'set',
                worldId,
                narration: 'The party assembles at the gate.',
                participants: [pcId]
            }, ctx) as any;
            const payload = JSON.parse(result.content[0].text);

            expect(payload.success).toBe(true);
            expect(payload.onboardingHint).toBeUndefined();
        });
    });
});