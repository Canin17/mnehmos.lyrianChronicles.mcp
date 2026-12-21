/**
 * Chunk D3 — pure Discord quest journal payload builder: contract tests.
 * Covers customId round-trip (colon-bearing world ids + the 100-char cap +
 * the DISTINCT :refresh suffix), the tab filter (active/available/
 * completed + 'failed' in no tab + the empty state), the objective
 * checklist (☑/☐ + (N/M) progress where present), the spoiler-free reward
 * policy (exact breakdown ONLY on completed quests), the two component
 * rows (tab select menu + 🔄 Refresh button, unique custom_ids, NO Private
 * Copy button), the 25-field/1024/256 clamps with the `... (+N more)`
 * overflow note, and payload purity.
 */
import { describe, it, expect } from 'vitest';
import {
    buildDiscordQuestJournal,
    encodeQuestCustomId,
    parseQuestCustomId,
    isDiscordQuestTab,
    DISCORD_QUEST_PREFIX,
    DISCORD_QUEST_TABS,
    DISCORD_QUEST_REFRESH_SUFFIX,
    DISCORD_QUEST_JOURNAL_COLORS,
    type DiscordQuestJournalQuestInput,
} from '../../../src/server/utils/discord-quest-journal.js';
import { assertUniqueDiscordCustomIds } from '../../../src/server/utils/discord-components.js';

const ACTIVE_QUEST: DiscordQuestJournalQuestInput = {
    id: 'q-active',
    name: 'Clear the Cellar',
    status: 'active',
    objectives: [
        { description: 'Slay the cellar rats', completed: false, current: 1, required: 3 },
        { description: 'Find the wayshrine key', completed: true, current: 1, required: 1 },
    ],
    rewards: { experience: 300, clim: 100, items: ['torch'], interludePoints: 1 },
};

const AVAILABLE_QUEST: DiscordQuestJournalQuestInput = {
    id: 'q-avail',
    name: 'Escort the Merchant',
    status: 'available',
    objectives: [{ description: 'Meet the merchant at the gate', completed: false }],
    rewards: { experience: 200, clim: 50, items: [], interludePoints: 0 },
};

const COMPLETED_QUEST: DiscordQuestJournalQuestInput = {
    id: 'q-done',
    name: 'The Sealed Cache',
    status: 'completed',
    objectives: [{ description: 'Unseal the cache', completed: true, current: 1, required: 1 }],
    rewards: { experience: 500, clim: 300, items: ['ruby'], interludePoints: 2 },
};

const FAILED_QUEST: DiscordQuestJournalQuestInput = {
    id: 'q-failed',
    name: 'The Lost Letter',
    status: 'failed',
    objectives: [],
    rewards: { experience: 100, clim: 0, items: [], interludePoints: 0 },
};

const ALL_QUESTS: DiscordQuestJournalQuestInput[] = [
    ACTIVE_QUEST, AVAILABLE_QUEST, COMPLETED_QUEST, FAILED_QUEST,
];

function journal(
    quests: DiscordQuestJournalQuestInput[] = ALL_QUESTS,
    options: { worldId?: string; tab?: 'active' | 'available' | 'completed' } = {},
) {
    return buildDiscordQuestJournal(quests, { worldId: 'w1', ...options });
}

// ============================================================================
// CUSTOM ID
// ============================================================================

describe('Chunk D3: quest journal customId', () => {
    it('encodes lyrian_quest customIds and round-trips them (select + refresh)', () => {
        expect(DISCORD_QUEST_PREFIX).toBe('lyrian_quest');
        expect(DISCORD_QUEST_TABS).toEqual(['active', 'available', 'completed']);
        expect(DISCORD_QUEST_REFRESH_SUFFIX).toBe('refresh');

        const selectId = encodeQuestCustomId('w1', 'active');
        expect(selectId).toBe('lyrian_quest:w1:active');
        expect(parseQuestCustomId(selectId)).toEqual({ worldId: 'w1', tab: 'active' });

        const refreshId = encodeQuestCustomId('w1', 'active', 'refresh');
        expect(refreshId).toBe('lyrian_quest:w1:active:refresh');
        expect(parseQuestCustomId(refreshId)).toEqual({ worldId: 'w1', tab: 'active', suffix: 'refresh' });
    });

    it('round-trips colon-bearing world ids (tail-based parse)', () => {
        const selectId = encodeQuestCustomId('w:1:2', 'completed');
        expect(selectId).toBe('lyrian_quest:w:1:2:completed');
        expect(parseQuestCustomId(selectId)).toEqual({ worldId: 'w:1:2', tab: 'completed' });

        const refreshId = encodeQuestCustomId('w:1:2', 'completed', 'refresh');
        expect(parseQuestCustomId(refreshId)).toEqual({ worldId: 'w:1:2', tab: 'completed', suffix: 'refresh' });
    });

    it('keeps the Refresh button custom_id DISTINCT from the select menu (the 50035 pitfall)', () => {
        const selectId = encodeQuestCustomId('w1', 'available');
        const refreshId = encodeQuestCustomId('w1', 'available', 'refresh');
        expect(refreshId).not.toBe(selectId);
        expect(refreshId.endsWith(':available:refresh')).toBe(true);
        // Both parse back to the SAME tab/world — only the suffix differs.
        expect(parseQuestCustomId(refreshId)).toEqual({
            ...parseQuestCustomId(selectId),
            suffix: 'refresh',
        });
    });

    it('enforces the 100-char customId cap (77-char worldId fits, 78 throws)', () => {
        // 'lyrian_quest:' (13) + 77 + ':' (1) + 'completed' (9) = exactly 100.
        expect(encodeQuestCustomId('x'.repeat(77), 'completed')).toHaveLength(100);
        expect(() => encodeQuestCustomId('x'.repeat(78), 'completed')).toThrow(RangeError);
        // The refresh suffix eats 8 more chars: 69 + 31 = exactly 100.
        expect(encodeQuestCustomId('x'.repeat(69), 'completed', 'refresh')).toHaveLength(100);
        expect(() => encodeQuestCustomId('x'.repeat(70), 'completed', 'refresh')).toThrow(RangeError);
    });

    it('throws TypeError on an unknown tab and validates the guard', () => {
        expect(isDiscordQuestTab('active')).toBe(true);
        expect(isDiscordQuestTab('failed')).toBe(false);
        expect(() => encodeQuestCustomId('w1', 'failed' as never)).toThrow(TypeError);
    });

    it('parses malformed customIds to null', () => {
        expect(parseQuestCustomId('lyrian_quest')).toBeNull();
        expect(parseQuestCustomId('lyrian_quest:w1')).toBeNull(); // no tab
        expect(parseQuestCustomId('lyrian_quest:active')).toBeNull(); // the world segment must EXIST
        expect(parseQuestCustomId('lyrian_quest:w1:failed')).toBeNull(); // tab not a journal tab
        expect(parseQuestCustomId('lyrian_quest:w1:active:foo')).toBeNull(); // unknown suffix
        expect(parseQuestCustomId('lyrian_sheet:w1:active')).toBeNull(); // wrong prefix
    });

    it('round-trips the EMPTY worldId (the handler all-worlds default)', () => {
        // The default all-worlds journal renders `lyrian_quest::<tab>`
        // custom_ids — its Refresh/select controls must click, not fail.
        expect(parseQuestCustomId('lyrian_quest::active')).toEqual({ worldId: '', tab: 'active' });
        expect(parseQuestCustomId('lyrian_quest::completed:refresh')).toEqual({
            worldId: '',
            tab: 'completed',
            suffix: 'refresh',
        });
    });
});

// ============================================================================
// TAB FILTERING
// ============================================================================

describe('Chunk D3: tab filtering', () => {
    it('defaults to the active tab and filters to status === tab', () => {
        const payload = journal();
        expect(payload.version).toBe(1);
        expect(payload.worldId).toBe('w1');
        expect(payload.tab).toBe('active');
        expect(payload.quests).toHaveLength(1);
        expect(payload.quests[0].id).toBe('q-active');
    });

    it('renders the available and completed tabs', () => {
        const available = journal(ALL_QUESTS, { tab: 'available' });
        expect(available.tab).toBe('available');
        expect(available.quests.map((row) => row.id)).toEqual(['q-avail']);

        const completed = journal(ALL_QUESTS, { tab: 'completed' });
        expect(completed.tab).toBe('completed');
        expect(completed.quests.map((row) => row.id)).toEqual(['q-done']);
    });

    it('puts failed quests in NO tab', () => {
        for (const tab of DISCORD_QUEST_TABS) {
            const payload = journal(ALL_QUESTS, { tab });
            expect(payload.quests.map((row) => row.id)).not.toContain('q-failed');
        }
    });

    it('renders the empty state per tab', () => {
        const payload = journal([ACTIVE_QUEST], { tab: 'completed' });
        expect(payload.quests).toHaveLength(0);
        expect(payload.embed.fields).toHaveLength(0);
        expect(payload.embed.description).toContain('_No completed quests._');
        // Components still render (the panel switches tabs).
        expect(payload.components).toHaveLength(2);
    });

    it('colors each tab (active green / available blurple / completed gold)', () => {
        expect(journal().embed.color).toBe(DISCORD_QUEST_JOURNAL_COLORS.active);
        expect(journal(ALL_QUESTS, { tab: 'available' }).embed.color).toBe(DISCORD_QUEST_JOURNAL_COLORS.available);
        expect(journal(ALL_QUESTS, { tab: 'completed' }).embed.color).toBe(DISCORD_QUEST_JOURNAL_COLORS.completed);
        expect(journal().embed.color).toBe(0x57f287);
        expect(journal(ALL_QUESTS, { tab: 'available' }).embed.color).toBe(0x5865f2);
        expect(journal(ALL_QUESTS, { tab: 'completed' }).embed.color).toBe(0xfab21e);
    });
});

// ============================================================================
// OBJECTIVE CHECKLIST
// ============================================================================

describe('Chunk D3: objective checklist', () => {
    it('renders ☑/☐ boxes with (N/M) progress where present', () => {
        const payload = journal();
        expect(payload.quests[0].objectives).toEqual([
            '☐ Slay the cellar rats (1/3)',
            '☑ Find the wayshrine key (1/1)',
        ]);
        // The checklist also reaches the embed field value.
        expect(payload.embed.fields[0].value).toContain('☐ Slay the cellar rats (1/3)');
        expect(payload.embed.fields[0].value).toContain('☑ Find the wayshrine key (1/1)');
    });

    it('renders a bare line when numeric progress is absent', () => {
        const payload = journal([AVAILABLE_QUEST], { tab: 'available' });
        expect(payload.quests[0].objectives).toEqual(['☐ Meet the merchant at the gate']);
    });

    it('renders no objective lines for a quest without objectives', () => {
        const payload = journal([{ ...COMPLETED_QUEST, objectives: [] }], { tab: 'completed' });
        expect(payload.quests[0].objectives).toEqual([]);
        // The field value carries the badge + the reward line only.
        expect(payload.embed.fields[0].value).toBe(
            `✅ Completed\n${payload.quests[0].reward}`,
        );
    });
});

// ============================================================================
// SPOILER-FREE REWARDS
// ============================================================================

describe('Chunk D3: spoiler-free rewards', () => {
    it('shows the exact breakdown ONLY on completed quests', () => {
        const completed = journal(ALL_QUESTS, { tab: 'completed' });
        expect(completed.quests[0].reward).toBe('Reward: 500 XP · 300 Clim · 2 IP · Items: ruby');
        expect(completed.embed.fields[0].value).toContain('Reward: 500 XP · 300 Clim · 2 IP · Items: ruby');
    });

    it('seals the reward on active and available quests — exact numbers leak nowhere', () => {
        const active = journal();
        expect(active.quests[0].reward).toBe('Reward: Sealed until completed');
        // SPOILER SAFETY: the active quest's 300 XP / 100 Clim / torch /
        // 1 IP reach nowhere — not the row, not the embed, not the payload.
        expect(JSON.stringify(active)).not.toContain('300');
        expect(JSON.stringify(active)).not.toContain('Clim');
        expect(JSON.stringify(active)).not.toContain('torch');

        const available = journal(ALL_QUESTS, { tab: 'available' });
        expect(available.quests[0].reward).toBe('Reward: Sealed until completed');
        expect(JSON.stringify(available)).not.toContain('200');
        expect(JSON.stringify(available)).not.toContain('Clim');
    });

    it('renders "none recorded" for a completed quest with zero rewards', () => {
        const payload = journal(
            [{ ...COMPLETED_QUEST, rewards: { experience: 0, clim: 0, items: [], interludePoints: 0 } }],
            { tab: 'completed' },
        );
        expect(payload.quests[0].reward).toBe('Reward: none recorded');
    });
});

// ============================================================================
// COMPONENTS
// ============================================================================

describe('Chunk D3: components', () => {
    it('row 0: the tab select menu with 3 options (current tab default)', () => {
        const payload = journal();
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
        const selectRow = payload.components[0];
        expect(selectRow.type).toBe(1);
        const select = selectRow.components[0] as Extract<typeof selectRow.components[number], { type: 3 }>;
        expect(select.type).toBe(3);
        expect(select.custom_id).toBe('lyrian_quest:w1:active');
        expect(select.placeholder).toBe('Jump to tab…');
        expect(select.min_values).toBe(1);
        expect(select.max_values).toBe(1);
        expect(select.options).toHaveLength(3);
        expect(select.options.map((option) => option.value)).toEqual(['active', 'available', 'completed']);
        expect(select.options[0].label).toContain('Active');
        expect(select.options[1].label).toContain('Available');
        expect(select.options[2].label).toContain('Completed');
        // The CURRENT tab is the only default-marked option.
        expect(select.options.filter((option) => option.default === true).map((option) => option.value))
            .toEqual(['active']);
    });

    it('row 1: the 🔄 Refresh button with the DISTINCT :refresh custom_id — NO Private Copy', () => {
        const payload = journal();
        const buttonRow = payload.components[1];
        expect(buttonRow.type).toBe(1);
        const button = buttonRow.components[0] as Extract<typeof buttonRow.components[number], { type: 2 }>;
        expect(button.type).toBe(2);
        expect(button.style).toBe(2);
        expect(button.label).toBe('Refresh');
        expect(button.emoji?.name).toBe('🔄');
        expect(button.custom_id).toBe('lyrian_quest:w1:active:refresh');
        expect(button.custom_id).not.toBe(payload.components[0].components[0].custom_id);
        // Exactly ONE button in the whole message — the sheet's Private
        // Copy button stays on the sheet.
        const allButtons = payload.components.flatMap((row) =>
            row.components.filter((component) => component.type === 2));
        expect(allButtons).toHaveLength(1);
    });

    it('encodes the REQUESTED tab into both custom_ids', () => {
        const payload = journal(ALL_QUESTS, { tab: 'completed' });
        expect(payload.components[0].components[0].custom_id)
            .toBe('lyrian_quest:w1:completed');
        expect(payload.components[1].components[0].custom_id)
            .toBe('lyrian_quest:w1:completed:refresh');
        expect(parseQuestCustomId(payload.components[1].components[0].custom_id))
            .toEqual({ worldId: 'w1', tab: 'completed', suffix: 'refresh' });
    });
});

// ============================================================================
// CLAMPS + LIMITS
// ============================================================================

describe('Chunk D3: Discord clamps + limits', () => {
    it('caps fields at 25 with a `... (+N more)` note — the quests array carries everyone', () => {
        const fat = Array.from({ length: 30 }, (_, index) => ({
            id: `q-${index}`,
            name: `Quest ${index}`,
            status: 'active' as const,
            objectives: [],
            rewards: { experience: 0, clim: 0, items: [], interludePoints: 0 },
        }));
        const payload = journal(fat);
        expect(payload.quests).toHaveLength(30);
        expect(payload.embed.fields).toHaveLength(25);
        expect(payload.embed.description).toContain('... (+5 more)');
        expect(payload.embed.description).toContain('**30** Active quest(s)');
    });

    it('clamps field values to 1024 and field names to 256', () => {
        const fat = journal([{
            id: 'q-fat',
            name: `n`.repeat(300),
            status: 'active',
            objectives: [{ description: `o`.repeat(2000), completed: false, current: 0, required: 1 }],
            rewards: { experience: 0, clim: 0, items: [], interludePoints: 0 },
        }]);
        const field = fat.embed.fields[0];
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.name.endsWith('…')).toBe(true);
        expect(field.value.length).toBeLessThanOrEqual(1024);
        expect(field.value.endsWith('…')).toBe(true);
    });
});

// ============================================================================
// PURITY
// ============================================================================

describe('Chunk D3: payload meta + purity', () => {
    it('is a deterministic function of the input and never mutates it', () => {
        // Pristine copy BEFORE any build — the mutation pin must catch a
        // build that rewrites the input, not one that only rewrites it once.
        const pristine = JSON.parse(JSON.stringify(ALL_QUESTS));
        const first = journal();
        const second = journal();
        expect(JSON.stringify(second)).toBe(JSON.stringify(first));
        journal(ALL_QUESTS, { tab: 'available' });
        journal(ALL_QUESTS, { tab: 'completed' });
        expect(ALL_QUESTS).toEqual(pristine);
        expect(ALL_QUESTS.map((quest) => quest.id))
            .toEqual(['q-active', 'q-avail', 'q-done', 'q-failed']);
    });
});
