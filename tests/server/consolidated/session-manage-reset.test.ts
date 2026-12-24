/**
 * session_manage reset_campaign — the confirm-gated campaign wipe
 *
 * - Preview (no confirm): reports non-zero row counts per table, deletes
 *   nothing. Aliases (wipe/reset/restart/purge/clear) route to the same action.
 * - confirm: true empties EVERY table (FK-safe delete order — the NO ACTION
 *   stolen_items → characters FK is the ordering stress) and keeps the schema.
 * - The wipe rides the call's unit of work: a failure after the wipe rolls
 *   every row back.
 * - Restart: initialize after a wipe builds a fresh campaign and re-arms the
 *   onboarding gate.
 */

import { handleSessionManage } from '../../../src/server/consolidated/session-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { QuestRepository } from '../../../src/storage/repos/quest.repo.js';
import { PartyRepository } from '../../../src/storage/repos/party.repo.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'reset-test' };

function parseTag(text: string, tag: string): any {
    const m = text.match(new RegExp(`<!-- ${tag}_JSON\\n([\\s\\S]*?)\\n${tag}_JSON -->`));
    if (m) return JSON.parse(m[1]);
    return { parse_failed: true, rawText: text };
}

function rowCount(table: string): number {
    const db = getDb();
    return (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
}

/** World + PC/NPC + item + stolen_items + quest + party + narrative note. */
function seedCampaign() {
    closeDb();
    const db = getDb(':memory:');
    const now = new Date().toISOString();

    const worldId = randomUUID();
    new WorldRepository(db).create({
        id: worldId, name: 'Wipe World', seed: 'w-1', width: 10, height: 10,
        tileData: '{}', createdAt: now, updatedAt: now
    });

    const charRepo = new CharacterRepository(db);
    const pcId = randomUUID();
    const npcId = randomUUID();
    const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    charRepo.create({
        id: pcId, name: 'Test PC', race: 'Human', characterClass: 'Fighter',
        characterType: 'pc', level: 1, hp: 10, maxHp: 10, ac: 10, stats,
        createdAt: now, updatedAt: now
    } as any);
    charRepo.create({
        id: npcId, name: 'Test NPC', race: 'Human', characterClass: 'Innkeeper',
        characterType: 'npc', level: 1, hp: 10, maxHp: 10, ac: 10, stats,
        createdAt: now, updatedAt: now
    } as any);

    // items + stolen_items: the NO ACTION FK (stolen_items → characters) is
    // the delete-order stress — a wrong order throws mid-wipe.
    const itemId = randomUUID();
    db.prepare(`INSERT INTO items (id, name, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
        .run(itemId, 'Torn Map', 'equipment', now, now);
    db.prepare(`INSERT INTO stolen_items (id, item_id, stolen_from, stolen_by, stolen_at, heat_updated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), itemId, npcId, pcId, now, now, now, now);

    new QuestRepository(db).create({
        id: randomUUID(), worldId, name: 'Clean Up', description: 'Test quest',
        status: 'active', objectives: [], rewards: { experience: 0, clim: 0, items: [] },
        prerequisites: [], createdAt: now, updatedAt: now
    });

    const partyRepo = new PartyRepository(db);
    const partyId = randomUUID();
    partyRepo.create({ id: partyId, name: 'Test Party', createdAt: now, updatedAt: now });
    partyRepo.addMember({
        id: randomUUID(), partyId, characterId: pcId, role: 'leader',
        isActive: true, position: 0, sharePercentage: 100, joinedAt: now, notes: ''
    });

    db.prepare(`INSERT INTO narrative_notes (id, world_id, type, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), worldId, 'session_log', 'The party entered the dark forest', now, now);

    return { worldId, pcId, npcId };
}

describe('session_manage reset_campaign', () => {
    it('previews row counts without deleting (no confirm)', async () => {
        seedCampaign();
        const result = await handleSessionManage({ action: 'reset_campaign' }, ctx);
        const data = parseTag(result.content[0].text, 'SESSION_MANAGE');

        expect(data.success).toBe(true);
        expect(data.actionType).toBe('reset_campaign');
        expect(data.confirmed).toBe(false);
        expect(data.rowCountByTable.characters).toBe(2);
        expect(data.rowCountByTable.worlds).toBe(1);
        expect(data.rowCountByTable.quests).toBe(1);
        expect(data.rowCountByTable.stolen_items).toBe(1);
        expect(data.totalRows).toBeGreaterThanOrEqual(7);

        // Nothing deleted.
        expect(rowCount('characters')).toBe(2);
        expect(rowCount('stolen_items')).toBe(1);
        expect(rowCount('worlds')).toBe(1);
    });

    it('routes wipe/reset/restart/purge/clear aliases to the same action', async () => {
        seedCampaign();
        for (const action of ['wipe', 'reset', 'restart', 'purge', 'clear']) {
            const result = await handleSessionManage({ action }, ctx);
            const data = parseTag(result.content[0].text, 'SESSION_MANAGE');
            expect(data.actionType).toBe('reset_campaign');
            expect(data.confirmed).toBe(false);
        }
    });

    it('deletes every row on confirm and keeps the schema', async () => {
        seedCampaign();
        const result = await handleSessionManage({ action: 'reset_campaign', confirm: true }, ctx);
        const data = parseTag(result.content[0].text, 'SESSION_MANAGE');

        expect(data.success).toBe(true);
        expect(data.confirmed).toBe(true);
        expect(data.totalRowsDeleted).toBeGreaterThanOrEqual(7);

        for (const table of ['characters', 'worlds', 'quests', 'items', 'stolen_items', 'narrative_notes', 'parties', 'party_members']) {
            expect(rowCount(table)).toBe(0);
        }
        // Schema intact: the tables still exist.
        const db = getDb();
        const tableCount = (db.prepare(
            "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        ).get() as { n: number }).n;
        expect(tableCount).toBeGreaterThan(10);
    });

    it('rolls back with the call when the wipe is followed by a failure', async () => {
        seedCampaign();
        await expect(atomic(async () => {
            await handleSessionManage({ action: 'reset_campaign', confirm: true }, ctx);
            throw new Error('boom after wipe');
        })).rejects.toThrow('boom after wipe');

        expect(rowCount('characters')).toBe(2);
        expect(rowCount('stolen_items')).toBe(1);
        expect(rowCount('narrative_notes')).toBe(1);
    });

    it('restarts: initialize after a wipe builds a fresh campaign', async () => {
        seedCampaign();
        await handleSessionManage({ action: 'reset_campaign', confirm: true }, ctx);

        const result = await handleSessionManage({
            action: 'initialize', createNew: true,
            worldName: 'Restart World', partyName: 'Restart Party'
        }, ctx);
        const data = parseTag(result.content[0].text, 'SESSION_MANAGE');

        expect(data.success).toBe(true);
        expect(data.created.world).toBe(true);
        expect(data.created.party).toBe(true);
        // The onboarding gate re-arms on the empty campaign.
        expect(data.needsCharacterCreation).toBe(true);
    });
});