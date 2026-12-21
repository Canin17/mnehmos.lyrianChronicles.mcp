/**
 * Chunk D3 — quest_manage discord_journal wiring: the interactive Discord
 * quest journal dropdown panel.
 *
 * Covers:
 * - the QUEST_JOURNAL_JSON block (tag switch — every OTHER quest_manage
 *   action keeps QUEST_MANAGE) carrying a valid discordQuestJournal:
 *   version-1 payload, the tab filter (default 'active'; available /
 *   completed on request), objective checklist lines, the spoiler-free
 *   reward policy (sealed on active, exact breakdown + resolved item
 *   names on completed), and the two unique component custom_ids
 *   (tab select + 🔄 Refresh :refresh suffix),
 * - the journal / quest_panel aliases (and 'log' staying on get_log —
 *   the alias moved with Chunk D3),
 * - the withSession top-level inputSchema declaration (the BM-A4
 *   stripping pitfall) for tab + worldId,
 * - READ-ONLY: the quests are byte-identical after the call,
 * - the empty state + the no-worldId (all worlds) degenerate custom_id,
 * - the invalid-tab validation error + the description refresh.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleQuestManage, QuestManageTool } from '../../../src/server/consolidated/quest-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { QuestRepository } from '../../../src/storage/repos/quest.repo.js';
import { ItemRepository } from '../../../src/storage/repos/item.repo.js';
import { randomUUID } from 'crypto';

// Force test mode
process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'd3-test-session' };

function parseJournalBlock(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- QUEST_JOURNAL_JSON\n([\s\S]*?)\nQUEST_JOURNAL_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseManageBlock(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- QUEST_MANAGE_JSON\n([\s\S]*?)\nQUEST_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

describe('quest_manage discord_journal (Chunk D3)', () => {
    let db: ReturnType<typeof getDb>;
    let worldId: string;
    let characterId: string;
    let questRepo: QuestRepository;
    const now = new Date().toISOString();

    const ACTIVE_ID = randomUUID();
    const AVAILABLE_ID = randomUUID();
    const COMPLETED_ID = randomUUID();
    const FAILED_ID = randomUUID();
    const RUBY_ITEM_ID = 'd3-ruby-item';

    beforeEach(async () => {
        closeDb();
        db = getDb(':memory:');
        const worldRepo = new WorldRepository(db);
        const charRepo = new CharacterRepository(db);
        questRepo = new QuestRepository(db);
        const itemRepo = new ItemRepository(db);

        worldId = randomUUID();
        worldRepo.create({
            id: worldId,
            name: 'Test World',
            seed: 'd3-seed',
            width: 100,
            height: 100,
            tileData: '{}',
            createdAt: now,
            updatedAt: now
        });

        characterId = randomUUID();
        charRepo.create({
            id: characterId,
            name: 'Test Hero',
            class: 'Fighter',
            level: 5,
            race: 'Human',
            stats: { str: 16, dex: 14, con: 15, int: 10, wis: 12, cha: 8 },
            hp: 45,
            maxHp: 45,
            ac: 18,
            worldId,
            createdAt: now,
            updatedAt: now
        });

        // The completed quest's reward item — the handler must resolve its
        // name in the exact breakdown.
        itemRepo.create({
            id: RUBY_ITEM_ID,
            name: 'Ruby of Reward',
            type: 'misc',
            createdAt: now,
            updatedAt: now
        });

        const objective = (description: string, overrides: Record<string, unknown> = {}) => ({
            id: randomUUID(),
            description,
            type: 'custom',
            target: '',
            required: 1,
            current: 0,
            completed: false,
            ...overrides
        });

        questRepo.create({
            id: ACTIVE_ID,
            worldId,
            name: 'Clear the Cellar',
            description: 'Rats in the cellar.',
            status: 'active',
            objectives: [
                objective('Slay the cellar rats', { current: 1, required: 3 }),
                objective('Find the wayshrine key', { completed: true, current: 1, required: 1 })
            ],
            rewards: { experience: 300, clim: 100, items: [], interludePoints: 1 },
            prerequisites: [],
            createdAt: now,
            updatedAt: now
        });
        questRepo.create({
            id: AVAILABLE_ID,
            worldId,
            name: 'Escort the Merchant',
            description: 'Caravan east.',
            status: 'available',
            objectives: [objective('Meet the merchant at the gate')],
            rewards: { experience: 200, clim: 50, items: [], interludePoints: 0 },
            prerequisites: [],
            createdAt: now,
            updatedAt: now
        });
        questRepo.create({
            id: COMPLETED_ID,
            worldId,
            name: 'The Sealed Cache',
            description: 'Unsealed at last.',
            status: 'completed',
            objectives: [objective('Unseal the cache', { completed: true, current: 1, required: 1 })],
            rewards: { experience: 500, clim: 300, items: [RUBY_ITEM_ID], interludePoints: 2 },
            prerequisites: [],
            createdAt: now,
            updatedAt: now
        });
        questRepo.create({
            id: FAILED_ID,
            worldId,
            name: 'The Lost Letter',
            description: 'Never delivered.',
            status: 'failed',
            objectives: [objective('Deliver the letter')],
            rewards: { experience: 100, clim: 0, items: [], interludePoints: 0 },
            prerequisites: [],
            createdAt: now,
            updatedAt: now
        });
    });

    describe('tool definition', () => {
        it('declares tab + worldId on the top-level inputSchema (withSession stripping)', () => {
            const parsed = QuestManageTool.inputSchema.parse({
                action: 'discord_journal',
                worldId,
                tab: 'completed'
            });
            expect(parsed.tab).toBe('completed');
            expect(parsed.worldId).toBe(worldId);
        });

        it('lists the action and aliases in the description', () => {
            for (const token of ['discord_journal', 'quest_panel', 'journal', 'QUEST_JOURNAL']) {
                expect(QuestManageTool.description).toContain(token);
            }
        });
    });

    describe('discord_journal', () => {
        it('defaults to the active tab: QUEST_JOURNAL block, sealed rewards, unique custom_ids', async () => {
            const result = await handleQuestManage(
                { action: 'discord_journal', worldId }, ctx
            ) as any;
            expect(result.content[0].text).toContain('<!-- QUEST_JOURNAL_JSON');
            // Tag switch: the journal action does NOT carry QUEST_MANAGE.
            expect(result.content[0].text).not.toContain('QUEST_MANAGE_JSON');

            const data = parseJournalBlock(result);
            expect(data.actionType).toBe('discord_journal');
            expect(data.success).toBe(true);
            expect(data.worldId).toBe(worldId);
            expect(data.tab).toBe('active');
            expect(data.count).toBe(1);

            const payload = data.discordQuestJournal;
            expect(payload.version).toBe(1);
            expect(payload.tab).toBe('active');
            expect(payload.quests).toHaveLength(1);
            expect(payload.quests[0].id).toBe(ACTIVE_ID);
            // Objective checklist: ☑/☐ + (N/M) progress.
            expect(payload.quests[0].objectives).toEqual([
                '☐ Slay the cellar rats (1/3)',
                '☑ Find the wayshrine key (1/1)'
            ]);
            // SPOILER-FREE REWARDS: sealed on the active tab.
            expect(payload.quests[0].reward).toBe('Reward: Sealed until completed');
            expect(result.content[0].text).not.toContain('500 XP');
            expect(payload.embed.color).toBe(0x57f287);
            // Row 0: tab select; Row 1: 🔄 Refresh with the DISTINCT suffix.
            expect(payload.components[0].components[0].custom_id)
                .toBe(`lyrian_quest:${worldId}:active`);
            expect(payload.components[1].components[0].custom_id)
                .toBe(`lyrian_quest:${worldId}:active:refresh`);
        });

        it('renders the available and completed tabs on request', async () => {
            const available = parseJournalBlock(await handleQuestManage(
                { action: 'discord_journal', worldId, tab: 'available' }, ctx
            ) as any);
            expect(available.tab).toBe('available');
            expect(available.count).toBe(1);
            expect(available.discordQuestJournal.quests[0].id).toBe(AVAILABLE_ID);
            expect(available.discordQuestJournal.quests[0].reward).toBe('Reward: Sealed until completed');
            expect(available.discordQuestJournal.embed.color).toBe(0x5865f2);

            const completed = parseJournalBlock(await handleQuestManage(
                { action: 'discord_journal', worldId, tab: 'completed' }, ctx
            ) as any);
            expect(completed.tab).toBe('completed');
            expect(completed.count).toBe(1);
            expect(completed.discordQuestJournal.quests[0].id).toBe(COMPLETED_ID);
            // The exact breakdown — reward item ids resolve to names.
            expect(completed.discordQuestJournal.quests[0].reward)
                .toBe('Reward: 500 XP · 300 Clim · 2 IP · Items: Ruby of Reward');
            expect(completed.discordQuestJournal.embed.color).toBe(0xfab21e);
        });

        it('routes the journal / quest_panel aliases (and keeps log on get_log)', async () => {
            for (const alias of ['journal', 'quest_panel']) {
                const result = await handleQuestManage(
                    { action: alias, worldId }, ctx
                ) as any;
                const data = parseJournalBlock(result);
                expect(data.actionType).toBe('discord_journal');
                expect(data.success).toBe(true);
            }
            // Chunk D3 moved 'journal' off get_log — 'log' still routes there.
            const log = parseManageBlock(await handleQuestManage(
                { action: 'log', characterId }, ctx
            ) as any);
            expect(log.actionType).toBe('get_log');
        });

        it('renders the empty state for a tab with no quests', async () => {
            // Failed quests belong to no tab; the completed tab of an empty
            // world is the empty-state probe.
            const result = await handleQuestManage(
                { action: 'discord_journal', worldId, tab: 'completed' }, ctx
            ) as any;
            // (the completed quest exists — use the no-world journal on a
            // fresh world instead: a quest-free worldId)
            const emptyWorldId = randomUUID();
            new WorldRepository(db).create({
                id: emptyWorldId,
                name: 'Empty World',
                seed: 'd3-empty',
                width: 100,
                height: 100,
                tileData: '{}',
                createdAt: now,
                updatedAt: now
            });
            const empty = parseJournalBlock(await handleQuestManage(
                { action: 'discord_journal', worldId: emptyWorldId }, ctx
            ) as any);
            expect(empty.count).toBe(0);
            expect(empty.discordQuestJournal.quests).toHaveLength(0);
            expect(empty.discordQuestJournal.embed.description).toContain('_No active quests._');
            // The panel still renders (the select menu switches tabs).
            expect(empty.discordQuestJournal.components).toHaveLength(2);
        });

        it('journals ALL worlds without worldId (degenerate custom_id)', async () => {
            const result = await handleQuestManage(
                { action: 'discord_journal' }, ctx
            ) as any;
            const data = parseJournalBlock(result);
            expect(data.worldId).toBe('');
            // All 4 quests exist in the test world; the active tab shows 1.
            expect(data.count).toBe(1);
            expect(data.discordQuestJournal.components[0].components[0].custom_id)
                .toBe('lyrian_quest::active');
        });

        it('is READ-ONLY: the quests are byte-identical after the call', async () => {
            const before = JSON.stringify(questRepo.findAll(worldId));
            await handleQuestManage({ action: 'discord_journal', worldId }, ctx);
            expect(JSON.stringify(questRepo.findAll(worldId))).toBe(before);
        });

        it('rejects an invalid tab with a validation error', async () => {
            const result = await handleQuestManage(
                { action: 'discord_journal', worldId, tab: 'failed' }, ctx
            ) as any;
            expect(result.content[0].text).toContain('validation_error');
        });

        it('keeps QUEST_MANAGE on every other action', async () => {
            const result = await handleQuestManage(
                { action: 'list', worldId }, ctx
            ) as any;
            expect(result.content[0].text).toContain('QUEST_MANAGE_JSON');
            expect(result.content[0].text).not.toContain('QUEST_JOURNAL_JSON');
        });

        it('renders the compact LLM-safe summary (names + statuses, no reward numbers)', async () => {
            const result = await handleQuestManage(
                { action: 'discord_journal', worldId }, ctx
            ) as any;
            const text = result.content[0].text;
            // RichFormatter.header UPPER-CASES the title.
            expect(text).toContain('QUEST JOURNAL — ACTIVE');
            expect(text).toContain('Clear the Cellar');
            expect(text).toContain('(active)');
            // Compact: no reward breakdown in the summary (sealed on active).
            expect(text).not.toContain('300 XP');
            expect(text).not.toContain('Clim');
        });
    });
});
