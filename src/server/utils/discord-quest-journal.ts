/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD QUEST JOURNAL PAYLOAD BUILDER (Chunk D3)
 *
 * Pure, SDK-free, DB-free builder that turns a world's quests into a
 * structured DiscordQuestJournalPayload (`version: 1`): the interactive
 * quest journal panel for Discord — a 📜 embed (one field per quest:
 * title, status badge, objective checklist with ☑/☐ + N/M progress, and
 * the reward line) + a String Select Menu switching the Active /
 * Available / Completed tabs + a 🔄 Refresh button. The handler wiring
 * landed on `quest_manage` (`discord_journal` action, QUEST_JOURNAL_JSON
 * block).
 *
 * Approved design decisions:
 * - SPOILER-FREE REWARDS: the exact reward breakdown (XP / Clim / IP /
 *   items) renders ONLY for completed quests; active and available
 *   quests show `Reward: Sealed until completed` — the unearned Clim /
 *   magic-item numbers never leak ahead of completion.
 * - TABS: `active` / `available` / `completed` — the builder filters the
 *   supplied quests by `status === tab` (input order preserved; 'failed'
 *   quests belong to no tab). The select menu switches tabs; the world
 *   id rides the custom_id and the selected option value carries the tab.
 * - EMBED CLAMPS (docs.discord.com embed limits): title 256, description
 *   4096, field name 256, field value 1024, at most 25 fields (overflow
 *   quests get a `... (+N more)` description note — the structured
 *   `quests` array always carries EVERYONE), footer 2048.
 * - Statelessness: customId `lyrian_quest:<worldId>:<tab>` (the select
 *   menu) with the Refresh button's DISTINCT
 *   `lyrian_quest:<worldId>:<tab>:refresh` suffix — reusing the select's
 *   custom_id would be a Discord 400 50035 COMPONENT_CUSTOM_ID_DUPLICATED.
 *   Tail-based parse (colon-bearing world ids round-trip, the same trick
 *   as parseTrackerCustomId / parseSecretCustomId / parseSheetCustomId).
 * - NO Private Copy button (that stays on the character sheet).
 * - Component rows pass assertUniqueDiscordCustomIds (Chunk P6,
 *   utils/discord-components.ts) before returning: a duplicate custom_id
 *   throws HERE instead of becoming a Discord 400 50035 at post time.
 */

import {
    assertUniqueDiscordCustomIds,
    DISCORD_COMPONENT_LIMITS,
} from './discord-components.js';

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

export const DISCORD_QUEST_PREFIX = 'lyrian_quest';

/** The journal tabs, in select-menu order. `active` is the default. */
export const DISCORD_QUEST_TABS = ['active', 'available', 'completed'] as const;

export type DiscordQuestTab = (typeof DISCORD_QUEST_TABS)[number];

export function isDiscordQuestTab(value: string): value is DiscordQuestTab {
    return (DISCORD_QUEST_TABS as readonly string[]).includes(value);
}

/** The Refresh button's custom_id suffix — DISTINCT from the select menu's. */
export const DISCORD_QUEST_REFRESH_SUFFIX = 'refresh';

export interface DiscordQuestCustomId {
    worldId: string;
    tab: DiscordQuestTab;
    /** Present only on the suffixed components (the Refresh button). */
    suffix?: string;
}

/**
 * Encode `lyrian_quest:<worldId>:<tab>` (select menu) or, with `suffix`,
 * `lyrian_quest:<worldId>:<tab>:<suffix>` (the Refresh button). Throws
 * TypeError on an unknown tab and RangeError when the result would exceed
 * Discord's 100-char customId limit (trust-boundary validation — the
 * interaction handler round-trips through parseQuestCustomId). An empty
 * worldId is legal at encode time (the handler's all-worlds default); the
 * parse round-trips it.
 */
export function encodeQuestCustomId(worldId: string, tab: DiscordQuestTab, suffix?: string): string {
    if (!isDiscordQuestTab(tab)) {
        throw new TypeError(`Unknown Discord quest journal tab: ${String(tab)}`);
    }
    const id = suffix !== undefined
        ? `${DISCORD_QUEST_PREFIX}:${worldId}:${tab}:${suffix}`
        : `${DISCORD_QUEST_PREFIX}:${worldId}:${tab}`;
    if (id.length > DISCORD_COMPONENT_LIMITS.customId) {
        const budget = DISCORD_COMPONENT_LIMITS.customId - (id.length - worldId.length);
        throw new RangeError(
            `Quest journal customId would be ${id.length} chars (limit ${DISCORD_COMPONENT_LIMITS.customId}); ` +
                `worldId must be at most ${budget} chars for tab "${tab}"` +
                (suffix !== undefined ? ` + suffix "${suffix}"` : ''),
        );
    }
    return id;
}

/**
 * Parse a quest journal customId back to its parts; null on any malformed
 * shape. The worldId may itself contain ':' (encodeQuestCustomId accepts
 * any id string), so the parse is tail-based: a trailing known suffix
 * (the Refresh button's) is stripped first, then the tab is the segment
 * immediately before it — the same greedy-middle trick as
 * parseSecretCustomId / parseSheetCustomId. The world segment must EXIST
 * but may be EMPTY (the all-worlds default round-trips as worldId '');
 * an unknown tab parses back to null.
 */
export function parseQuestCustomId(customId: string): DiscordQuestCustomId | null {
    const parts = customId.split(':');
    if (parts[0] !== DISCORD_QUEST_PREFIX) return null;
    let cursor = parts.length;
    let suffix: string | undefined;
    // A trailing known suffix belongs to the Refresh button — strip it.
    if (cursor >= 4 && parts[cursor - 1] === DISCORD_QUEST_REFRESH_SUFFIX) {
        suffix = DISCORD_QUEST_REFRESH_SUFFIX;
        cursor -= 1;
    }
    // The canonical shape is prefix:worldId:tab (+suffix): the world
    // segment must EXIST but may be EMPTY — the handler's all-worlds
    // default renders `lyrian_quest::<tab>` custom_ids that must round-trip.
    if (cursor < 3) return null;
    // The tab is the segment immediately before the suffix (or the tail).
    const tab = parts[cursor - 1];
    const worldId = parts.slice(1, cursor - 1).join(':');
    if (!isDiscordQuestTab(tab)) return null;
    return suffix !== undefined ? { worldId, tab, suffix } : { worldId, tab };
}

// ============================================================================
// LIMITS + COLORS
// ============================================================================

/**
 * Per-tab embed colors: active = house live green (in progress),
 * available = Discord blurple (open for acceptance), completed = gold
 * (turned in, rewards paid).
 */
export const DISCORD_QUEST_JOURNAL_COLORS = {
    active: 0x57f287,
    available: 0x5865f2,
    completed: 0xfab21e,
} as const;

/** Display metadata per tab (select-menu option label/emoji + embed title). */
const QUEST_TAB_META: Record<DiscordQuestTab, { label: string; emoji: string }> = {
    active: { label: 'Active', emoji: '🟢' },
    available: { label: 'Available', emoji: '🔵' },
    completed: { label: 'Completed', emoji: '✅' },
};

/** Embed string caps (docs.discord.com embed limits). */
const EMBED_TITLE_MAX = 256;
const EMBED_DESCRIPTION_MAX = 4096;
const EMBED_FIELD_NAME_MAX = 256;
const EMBED_FIELD_VALUE_MAX = 1024;
const EMBED_FOOTER_MAX = 2048;
/** Discord: at most 25 embed fields per message. */
const EMBED_FIELDS_MAX = 25;

const QUEST_FOOTER_STAMP = 'Lyrian Chronicles v0.13.3 · quest journal';

function clamp(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ============================================================================
// INPUT / OUTPUT CONTRACTS
// ============================================================================

export type DiscordQuestJournalQuestStatus = 'available' | 'active' | 'completed' | 'failed';

export interface DiscordQuestJournalObjectiveInput {
    description?: string;
    completed?: boolean;
    /** Numeric progress — rendered as (current/required) where present. */
    current?: number;
    required?: number;
}

export interface DiscordQuestJournalRewardsInput {
    experience?: number;
    clim?: number;
    items?: string[];
    interludePoints?: number;
}

export interface DiscordQuestJournalQuestInput {
    id: string;
    name: string;
    status: DiscordQuestJournalQuestStatus;
    objectives?: DiscordQuestJournalObjectiveInput[];
    rewards?: DiscordQuestJournalRewardsInput;
}

export interface DiscordQuestJournalOptions {
    /**
     * World id for the payload + component custom_ids. Default '' — the
     * all-worlds view; its `lyrian_quest::<tab>` custom_ids round-trip
     * the empty worldId.
     */
    worldId?: string;
    /** Tab to render. Default 'active'. */
    tab?: DiscordQuestTab;
}

/** One rendered quest row — the structured mirror of one embed field. */
export interface DiscordQuestJournalRow {
    id: string;
    name: string;
    status: DiscordQuestJournalQuestStatus;
    /** Checklist lines (☑/☐ + (N/M) progress where present). */
    objectives: string[];
    /** Spoiler-policy reward line (exact breakdown ONLY when completed). */
    reward: string;
}

export interface DiscordQuestJournalEmbedField {
    name: string;
    value: string;
}

export interface DiscordQuestJournalEmbed {
    title: string;
    description: string;
    color: number;
    /**
     * One field per quest in the tab (name = position + title; value =
     * status badge + objective checklist + reward line), capped at 25 —
     * overflow quests stay in the `quests` array and get a count note in
     * the description.
     */
    fields: DiscordQuestJournalEmbedField[];
    footer: { text: string };
}

export interface DiscordQuestJournalSelectOption {
    label: string;
    value: string;
    default?: boolean;
}

/** ComponentType.STRING_SELECT (type 3). */
export interface DiscordQuestJournalSelectMenu {
    type: 3;
    custom_id: string;
    placeholder: string;
    min_values: 1;
    max_values: 1;
    options: DiscordQuestJournalSelectOption[];
}

/** ComponentType.BUTTON (type 2) — the 🔄 Refresh button. */
export interface DiscordQuestJournalRefreshButton {
    type: 2;
    /** ButtonStyle — Refresh is secondary (2), matching the D1 tracker. */
    style: 2;
    label: string;
    emoji?: { name: string };
    custom_id: string;
}

export type DiscordQuestJournalComponent =
    | DiscordQuestJournalSelectMenu
    | DiscordQuestJournalRefreshButton;

export interface DiscordQuestJournalActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: DiscordQuestJournalComponent[];
}

export interface DiscordQuestJournalPayload {
    /**
     * Payload contract version — bump when the shape changes.
     * 1 = Chunk D3: interactive quest journal panel v1.
     */
    version: 1;
    worldId: string;
    tab: DiscordQuestTab;
    /** Every quest in the tab (structured, uncapped — the embed clamps). */
    quests: DiscordQuestJournalRow[];
    embed: DiscordQuestJournalEmbed;
    /**
     * TWO action rows: row 0 = the tab select menu, row 1 = the 🔄
     * Refresh button. Distinct custom_ids, validated at build time.
     */
    components: DiscordQuestJournalActionRow[];
}

// ============================================================================
// INTERNAL BUILDERS
// ============================================================================

/**
 * The reward line — SPOILER-FREE POLICY: the exact breakdown (XP / Clim /
 * IP / items) renders ONLY on completed quests; everything else stays
 * `Reward: Sealed until completed` so the unearned numbers never leak
 * ahead of completion.
 */
function rewardLine(quest: DiscordQuestJournalQuestInput): string {
    if (quest.status !== 'completed') return 'Reward: Sealed until completed';
    const rewards = quest.rewards ?? {};
    const parts: string[] = [];
    if (rewards.experience) parts.push(`${rewards.experience} XP`);
    if (rewards.clim) parts.push(`${rewards.clim} Clim`);
    if (rewards.interludePoints) parts.push(`${rewards.interludePoints} IP`);
    if (rewards.items && rewards.items.length > 0) {
        parts.push(`Items: ${rewards.items.join(', ')}`);
    }
    return parts.length > 0 ? `Reward: ${parts.join(' · ')}` : 'Reward: none recorded';
}

/**
 * One checklist line: ☑/☐ + the description, plus the numeric
 * (current/required) progress where present (the schema always carries
 * it; hand-built inputs may omit it).
 */
function objectiveLine(objective: DiscordQuestJournalObjectiveInput): string {
    const box = objective.completed === true ? '☑' : '☐';
    const description = objective.description?.trim() || '(unnamed objective)';
    if (typeof objective.current === 'number' && typeof objective.required === 'number') {
        return `${box} ${description} (${objective.current}/${objective.required})`;
    }
    return `${box} ${description}`;
}

function buildJournalRow(quest: DiscordQuestJournalQuestInput): DiscordQuestJournalRow {
    return {
        id: quest.id,
        name: quest.name,
        status: quest.status,
        objectives: (quest.objectives ?? []).map(objectiveLine),
        reward: rewardLine(quest),
    };
}

/**
 * Row 0: the tab select menu (3 options, the current tab marked default).
 * Row 1: the 🔄 Refresh button with the DISTINCT `:refresh` custom_id
 * suffix. NO Private Copy button. Both rows pass
 * assertUniqueDiscordCustomIds (Chunk P6) before returning.
 */
function buildJournalComponents(
    worldId: string,
    tab: DiscordQuestTab,
): DiscordQuestJournalActionRow[] {
    const selectRow: DiscordQuestJournalActionRow = {
        type: 1,
        components: [{
            type: 3,
            custom_id: encodeQuestCustomId(worldId, tab),
            placeholder: 'Jump to tab…',
            min_values: 1,
            max_values: 1,
            options: DISCORD_QUEST_TABS.map((optionTab) => ({
                label: `${QUEST_TAB_META[optionTab].emoji} ${QUEST_TAB_META[optionTab].label}`,
                value: optionTab,
                default: optionTab === tab,
            })),
        }],
    };
    const buttonRow: DiscordQuestJournalActionRow = {
        type: 1,
        components: [{
            type: 2,
            style: 2,
            label: 'Refresh',
            emoji: { name: '🔄' },
            // DISTINCT suffix — reusing the select's custom_id would be a
            // Discord 400 50035 COMPONENT_CUSTOM_ID_DUPLICATED.
            custom_id: encodeQuestCustomId(worldId, tab, DISCORD_QUEST_REFRESH_SUFFIX),
        }],
    };
    const rows = [selectRow, buttonRow];
    // Chunk P6: unique custom_ids across the message — a collision would
    // be a Discord 400 50035 at post time; fail here with the offender named.
    assertUniqueDiscordCustomIds(rows);
    return rows;
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build the Discord quest journal payload for one world. Pure: the result
 * is a deterministic function of (quests, options) — no clock, no RNG, no
 * DB, no I/O, and the input is never mutated. The builder filters the
 * supplied quests to the rendered tab (`status === tab`, input order
 * preserved); the handler supplies the world's quests + the requested tab.
 */
export function buildDiscordQuestJournal(
    quests: DiscordQuestJournalQuestInput[],
    options: DiscordQuestJournalOptions = {},
): DiscordQuestJournalPayload {
    const worldId = options.worldId ?? '';
    const tab = options.tab ?? 'active';
    const meta = QUEST_TAB_META[tab];

    // The tab filter — input order preserved; 'failed' belongs to no tab.
    const rows = quests
        .filter((quest) => quest.status === tab)
        .map((quest) => buildJournalRow(quest));

    const descriptionLines: string[] = [];
    if (rows.length === 0) {
        descriptionLines.push(`_No ${meta.label.toLowerCase()} quests._`);
    } else {
        descriptionLines.push(`${meta.emoji} **${rows.length}** ${meta.label} quest(s)`);
    }

    // One embed field per quest (Discord caps fields at 25 — overflow
    // quests stay in the structured `quests` array and get a count note;
    // the D1 tracker / sheet group-collapse pattern).
    const fields: DiscordQuestJournalEmbedField[] = [];
    rows.forEach((row, index) => {
        if (fields.length < EMBED_FIELDS_MAX) {
            const value = [
                `${meta.emoji} ${meta.label}`,
                ...row.objectives,
                row.reward,
            ].join('\n');
            fields.push({
                name: clamp(`${index + 1}. ${row.name}`, EMBED_FIELD_NAME_MAX),
                value: clamp(value, EMBED_FIELD_VALUE_MAX),
            });
        } else if (index === EMBED_FIELDS_MAX) {
            descriptionLines.push(`... (+${rows.length - EMBED_FIELDS_MAX} more)`);
        }
    });

    const embed: DiscordQuestJournalEmbed = {
        title: clamp(`📜 Quest Journal — ${meta.label}`, EMBED_TITLE_MAX),
        description: clamp(descriptionLines.join('\n'), EMBED_DESCRIPTION_MAX),
        color: DISCORD_QUEST_JOURNAL_COLORS[tab],
        fields,
        footer: {
            text: clamp(
                `${QUEST_FOOTER_STAMP} · ${tab} · ${rows.length} quest(s)`,
                EMBED_FOOTER_MAX,
            ),
        },
    };

    return {
        version: 1,
        worldId,
        tab,
        quests: rows,
        embed,
        components: buildJournalComponents(worldId, tab),
    };
}
