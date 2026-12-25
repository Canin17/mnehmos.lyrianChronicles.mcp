/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD COMBAT TRACKER PAYLOAD BUILDER (Chunk D1)
 *
 * Pure, SDK-free, DB-free builder that turns an encounter's CombatState into
 * a structured, spoiler-safe DiscordTrackerPayload (`version: 1`): the live
 * initiative panel for ONE updating Discord embed — round, active-turn
 * marker, sorted initiative order, HP bars, Lyrian AP/RP remaining, and
 * condition tags, plus one button row (Refresh / Next Turn / Map). The
 * handler wiring landed on `combat_manage` (`discord_tracker` action,
 * COMBAT_TRACKER_JSON block).
 *
 * Approved design decisions:
 * - SPOILER SAFETY: concealed enemies (`isEnemy && presenceConcealed`, the
 *   Presence Concealment keyword, RB L818) are omitted from `combatants`
 *   (the array the panel renders from) AND the embed, and the active-turn
 *   lookup runs on the VISIBLE set — a concealed ambusher holding the turn
 *   never leaks its name.
 * - INITIATIVE ORDER: the engine's `turnOrder` is authoritative (it carries
 *   the canon tie-breaks and Delay moves); visible combatants the order
 *   omits (hand-built state / mid-join) are appended sorted by initiative
 *   descending, then id, as a defensive tail.
 * - HP DISPLAY: PCs (and GM-revealed tokens, and everyone when
 *   `hideNpcInfo` is off) get the exact `hp/maxHp` with a 10-segment bar;
 *   enemies/NPCs under `hideNpcInfo` expose the BM-A4 qualitative band
 *   (Healthy/Wounded/Bloodied/Critical/Downed, computeHealthBand) INSTEAD
 *   of the exact numbers. The pure builder defaults `hideNpcInfo` to false
 *   (the player-facing `combat_manage` view defaults it ON — the same
 *   builder/handler asymmetry as the BM-A4 battle map).
 * - AP/RP: carried on the rows + rendered ONLY for Lyrian encounters
 *   (`state.ruleset === 'lyrian'`); legacy 5e rows omit them even though
 *   the engine materializes the pools on every participant.
 * - CONDITIONS: Lyrian (P6.9 `lyrianConditions`, parameterized ids render
 *   `Name(value)`) and legacy `conditions[].type` are merged, prettified
 *   (prettifyLyrianToken), and deduped into concise tags.
 * - EMBED CLAMPS (docs.discord.com embed limits): title 256, description
 *   4096, field name 256, field value 1024, at most 25 fields (overflow
 *   combatants get a `... (+N more combatants)` note in the description —
 *   the structured `combatants` array always carries EVERYONE), footer
 *   2048.
 * - Statelessness: customId `lyrian_tracker:<encounterId>:<action>` with a
 *   tail-based parse (colon-bearing encounter ids round-trip, the same
 *   trick as the battle map / sheet). Buttons: 🔄 Refresh (style 2) /
 *   ⏭ Next Turn (style 1) / 🗺️ Map (style 2) — NO Private Copy button.
 * - Component rows pass assertUniqueDiscordCustomIds (Chunk P6,
 *   utils/discord-components.ts) before returning: a duplicate custom_id
 *   throws HERE instead of becoming a Discord 400 50035 at post time.
 */

import {
    assertUniqueDiscordCustomIds,
    DISCORD_COMPONENT_LIMITS,
} from './discord-components.js';
import { prettifyLyrianToken } from './formatter.js';
import {
    computeHealthBand,
    tokenFaction,
    type DiscordBattleMapFaction,
    type DiscordBattleMapHealthBand,
} from './discord-battlemap.js';
import type { CombatState, CombatParticipant } from '../../engine/combat/engine.js';
import { computeResourcePercent, computeResourceRatio } from '../../engine/combat/lyrian-assessment.js';

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

export const DISCORD_TRACKER_PREFIX = 'lyrian_tracker';

/** The three tracker BUTTON actions: re-render, advance the turn, open the map. */
export const DISCORD_TRACKER_ACTIONS = ['refresh', 'next_turn', 'map'] as const;

export type DiscordTrackerAction = (typeof DISCORD_TRACKER_ACTIONS)[number];

export function isDiscordTrackerAction(value: string): value is DiscordTrackerAction {
    return (DISCORD_TRACKER_ACTIONS as readonly string[]).includes(value);
}

export interface DiscordTrackerCustomId {
    encounterId: string;
    action: DiscordTrackerAction;
}

/**
 * Encode `lyrian_tracker:<encounterId>:<action>`. Throws TypeError on an
 * unknown action and RangeError when the result would exceed Discord's
 * 100-char customId limit (trust-boundary validation — the interaction
 * handler round-trips through parseTrackerCustomId). An empty encounterId
 * is degenerate but legal: it encodes to `lyrian_tracker::<action>` and
 * parses back to null.
 */
export function encodeTrackerCustomId(
    encounterId: string,
    action: DiscordTrackerAction,
): string {
    if (!isDiscordTrackerAction(action)) {
        throw new TypeError(`Unknown Discord combat tracker action: ${String(action)}`);
    }
    const id = `${DISCORD_TRACKER_PREFIX}:${encounterId}:${action}`;
    if (id.length > DISCORD_COMPONENT_LIMITS.customId) {
        const budget = DISCORD_COMPONENT_LIMITS.customId - (id.length - encounterId.length);
        throw new RangeError(
            `Combat tracker customId would be ${id.length} chars (limit ${DISCORD_COMPONENT_LIMITS.customId}); ` +
                `encounterId must be at most ${budget} chars for action "${action}"`,
        );
    }
    return id;
}

/**
 * Parse a tracker customId back to its parts; null on any malformed shape.
 * The encounterId may itself contain ':' (encodeTrackerCustomId accepts any
 * id string), so the action is read from the END of the split — the same
 * tail-based parse as parseBattleMapCustomId / parseSheetCustomId.
 */
export function parseTrackerCustomId(customId: string): DiscordTrackerCustomId | null {
    const parts = customId.split(':');
    if (parts.length < 3) return null;
    if (parts[0] !== DISCORD_TRACKER_PREFIX) return null;
    const action = parts.at(-1);
    const encounterId = parts.slice(1, -1).join(':');
    if (!encounterId) return null;
    if (action === undefined || !isDiscordTrackerAction(action)) return null;
    return { encounterId, action };
}

// ============================================================================
// LIMITS + COLORS
// ============================================================================

/** Live-tracker green (Discord) — the panel is always the live encounter. */
export const DISCORD_TRACKER_COLOR = 0x57f287;

/** Embed string caps (docs.discord.com embed limits). */
const EMBED_TITLE_MAX = 256;
const EMBED_DESCRIPTION_MAX = 4096;
const EMBED_FIELD_NAME_MAX = 256;
const EMBED_FIELD_VALUE_MAX = 1024;
const EMBED_FOOTER_MAX = 2048;
/** Discord: at most 25 embed fields per message. */
const EMBED_FIELDS_MAX = 25;

const TRACKER_FOOTER_STAMP = 'Lyrian Chronicles v0.13.3 · combat tracker';

/** HP bar width (segments) — filled/empty blocks for exact-HP rows. */
const HP_BAR_SEGMENTS = 10;

function clamp(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ============================================================================
// INPUT / OUTPUT CONTRACTS
// ============================================================================

export interface DiscordTrackerOptions {
    /**
     * Encounter id for the payload + button custom_ids. CombatState does
     * not carry it — the handler supplies it. Default '' (degenerate; the
     * custom_ids still stay unique).
     */
    encounterId?: string;
    /**
     * GM hide-NPC-info: when true, enemies/NPCs without `revealStats`
     * expose a qualitative `healthBand` INSTEAD of exact hp/maxHp/hpRatio
     * (PCs always show exact HP). The pure builder defaults false; the
     * player-facing `combat_manage discord_tracker` view defaults it ON.
     */
    hideNpcInfo?: boolean;
}

export type DiscordTrackerHealthBand = DiscordBattleMapHealthBand;
export type DiscordTrackerFaction = DiscordBattleMapFaction;

export interface DiscordTrackerCombatant {
    id: string;
    name: string;
    faction: DiscordTrackerFaction;
    /** Rolled initiative value (informational; the order is the render). */
    initiative?: number;
    isActiveTurn: boolean;
    isDowned: boolean;
    /** Exact HP — OMITTED for hidden NPCs/enemies (healthBand or hpPercent replaces it). */
    hp?: number;
    maxHp?: number;
    hpRatio?: number;
    /**
     * Lyrian v0.13.3: approximate HP percentage (0..100) — present with `hpRatio`
     * (and WITHOUT exact `hp`/`maxHp`) when an Analyze/Assessment ability
     * (Status Assessment, Lifebeat Sense, Death Perception, Mystic Eyes) enables
     * the target's health bar under `hideNpcInfo`.
     */
    hpPercent?: number;
    /**
     * Qualitative health — present INSTEAD of exact hp/maxHp/hpRatio for
     * unassessed hidden NPCs/enemies (hideNpcInfo && faction !== 'pc' && !revealStats && !assessedInfo?.hp).
     */
    healthBand?: DiscordTrackerHealthBand;
    /** Lyrian turn economy — Lyrian encounters only. Hidden for unassessed enemies under hideNpcInfo. */
    ap?: number;
    maxAp?: number;
    rp?: number;
    maxRp?: number;
    /** Lyrian v0.13.3: approximate RP bar/percentage unlocked by Status Assessment III under hideNpcInfo. */
    rpRatio?: number;
    rpPercent?: number;
    /** Lyrian v0.13.3: approximate Mana bar/percentage unlocked by Mana Sight / Spiritual Reading / Mystic Eyes. */
    manaRatio?: number;
    manaPercent?: number;
    /** Visible condition tags (prettified, parameterized values included). */
    conditions: string[];
}

export interface DiscordTrackerEmbedField {
    name: string;
    value: string;
}

export interface DiscordTrackerEmbed {
    title: string;
    description: string;
    color: number;
    /**
     * One field per combatant in initiative order (name = position +
     * active marker + name; value = HP bar/band + AP/RP + conditions),
     * capped at 25 — overflow combatants stay in the `combatants` array
     * and get a count note in the description.
     */
    fields: DiscordTrackerEmbedField[];
    footer: { text: string };
}

export interface DiscordTrackerButton {
    /** ComponentType.BUTTON. */
    type: 2;
    /** ButtonStyle — Refresh/Map secondary (2), Next Turn primary (1). */
    style: 1 | 2;
    label: string;
    emoji?: { name: string };
    custom_id: string;
}

export interface DiscordTrackerActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: DiscordTrackerButton[];
}

export interface DiscordTrackerPayload {
    /**
     * Payload contract version — bump when the shape changes.
     * 1 = Chunk D1: initiative panel v1.
     */
    version: 1;
    encounterId: string;
    round: number;
    /** Present only when a VISIBLE participant holds the turn. */
    activeParticipantId?: string;
    /** Spoiler-safe: concealed enemies are omitted. Initiative order. */
    combatants: DiscordTrackerCombatant[];
    embed: DiscordTrackerEmbed;
    /** ONE action row: Refresh / Next Turn / Map. Unique custom_ids. */
    components: DiscordTrackerActionRow[];
}

// ============================================================================
// INTERNAL BUILDERS
// ============================================================================

/**
 * SPOILER SAFETY predicate (RB L818): a concealed enemy never reaches the
 * payload — not the combatants array, not the embed, not the turn marker.
 */
function isConcealedEnemy(p: CombatParticipant): boolean {
    return p.isEnemy === true && p.presenceConcealed === true;
}

/**
 * Initiative order: the engine's `turnOrder` is authoritative (it carries
 * the canon tie-breaks, LAIR placement and Delay moves), filtered to the
 * VISIBLE participants. Visible combatants the order omits (hand-built
 * state, mid-join) are appended as a defensive tail sorted by initiative
 * descending, then id — deterministic, never mutating the input.
 */
function trackerOrder(
    state: CombatState,
    visible: CombatParticipant[],
): CombatParticipant[] {
    const visibleById = new Map(visible.map((p) => [p.id, p]));
    const ordered: CombatParticipant[] = [];
    const seen = new Set<string>();
    for (const id of state.turnOrder ?? []) {
        const participant = visibleById.get(id);
        if (participant && !seen.has(id)) {
            ordered.push(participant);
            seen.add(id);
        }
    }
    const rest = visible
        .filter((p) => !seen.has(p.id))
        .sort((a, b) =>
            (b.initiative ?? 0) - (a.initiative ?? 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
    ordered.push(...rest);
    return ordered;
}

/**
 * The participant holding the turn, if any ('LAIR' is a placeholder). The
 * lookup runs on the VISIBLE set — a concealed ambusher holding the turn
 * never leaks its name (the BM-A2 battle-map rule).
 */
function resolveTrackerActiveId(
    state: CombatState,
    visibleIds: Set<string>,
): string | undefined {
    const id = state.turnOrder?.[state.currentTurnIndex];
    if (!id || id === 'LAIR') return undefined;
    return visibleIds.has(id) ? id : undefined;
}

/** 10-segment HP bar (▰ filled / ▱ empty) for exact-HP rows. */
function hpBar(hpRatio: number): string {
    const filled = Math.max(0, Math.min(HP_BAR_SEGMENTS, Math.round(hpRatio * HP_BAR_SEGMENTS)));
    return '▰'.repeat(filled) + '▱'.repeat(HP_BAR_SEGMENTS - filled);
}

/**
 * Visible condition tags: Lyrian conditions (P6.9 — parameterized ids
 * render `Name(value)`) merged with legacy 5e condition types, prettified
 * and deduped (both surfaces can carry the same condition, e.g. Burning).
 */
function conditionTags(participant: CombatParticipant): string[] {
    const tags: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string, value?: number): void => {
        const tag = value !== undefined && value > 0
            ? `${prettifyLyrianToken(raw)}(${value})`
            : prettifyLyrianToken(raw);
        if (!seen.has(tag)) {
            seen.add(tag);
            tags.push(tag);
        }
    };
    for (const condition of participant.lyrianConditions ?? []) {
        add(condition.id, condition.value);
    }
    for (const condition of participant.conditions ?? []) {
        add(condition.type);
    }
    return tags;
}

/**
 * The HP segment of a combatant row: the qualitative band for hidden
 * NPCs/enemies (no exact numbers leak), otherwise the bar + exact
 * `hp/maxHp` (+ DOWNED when at 0 HP).
 */
function healthSegment(row: DiscordTrackerCombatant): string {
    if (row.healthBand !== undefined) return row.healthBand;
    if (row.hp === undefined && row.hpPercent !== undefined) {
        const bar = `${hpBar(row.hpRatio ?? 0)} ~${row.hpPercent}%`;
        return row.isDowned ? `${bar} · DOWNED` : bar;
    }
    const numbers = `${row.hp ?? 0}/${row.maxHp ?? 0}`;
    const bar = `${hpBar(row.hpRatio ?? 0)} ${numbers}`;
    return row.isDowned ? `${bar} · DOWNED` : bar;
}

/** AP/RP/Mana remaining segments — Lyrian encounters only. */
function economySegments(row: DiscordTrackerCombatant): string[] {
    const segments: string[] = [];
    if (row.ap !== undefined) {
        segments.push(row.maxAp !== undefined ? `AP ${row.ap}/${row.maxAp}` : `AP ${row.ap}`);
    }
    if (row.rp !== undefined) {
        segments.push(row.maxRp !== undefined ? `RP ${row.rp}/${row.maxRp}` : `RP ${row.rp}`);
    } else if (row.rpPercent !== undefined) {
        segments.push(`RP ~${row.rpPercent}%`);
    }
    if (row.manaPercent !== undefined) {
        segments.push(`Mana ~${row.manaPercent}%`);
    }
    return segments;
}

function buildCombatantRow(
    participant: CombatParticipant,
    activeId: string | undefined,
    hideNpcInfo: boolean,
    lyrian: boolean,
): DiscordTrackerCombatant {
    const faction = tokenFaction(participant);
    const row: DiscordTrackerCombatant = {
        id: participant.id,
        name: participant.name,
        faction,
        isActiveTurn: participant.id === activeId,
        isDowned: participant.hp <= 0,
        conditions: conditionTags(participant),
    };
    if (participant.initiative !== undefined) row.initiative = participant.initiative;

    // Hidden NPCs/enemies expose the qualitative band (or assessed % bars from
    // Lyrian Analyze abilities) INSTEAD of exact numbers; PCs and revealStats
    // tokens keep full exact numbers.
    const hidden = hideNpcInfo && faction !== 'pc' && participant.revealStats !== true;
    const assessed = participant.assessedInfo;
    if (hidden) {
        if (assessed?.hp === true) {
            row.hpRatio = computeResourceRatio(participant.hp, participant.maxHp);
            row.hpPercent = computeResourcePercent(participant.hp, participant.maxHp);
        } else {
            row.healthBand = computeHealthBand(participant.hp, participant.maxHp);
        }
    } else {
        row.hp = participant.hp;
        row.maxHp = participant.maxHp;
        row.hpRatio = computeResourceRatio(participant.hp, participant.maxHp);
    }

    if (lyrian) {
        if (!hidden) {
            if (participant.ap !== undefined) row.ap = participant.ap;
            if (participant.maxAp !== undefined) row.maxAp = participant.maxAp;
            if (participant.rp !== undefined) row.rp = participant.rp;
            if (participant.maxRp !== undefined) row.maxRp = participant.maxRp;
        } else {
            // Under hideNpcInfo, enemy AP/RP stay hidden so unit tier and RP pool
            // are not leaked; Status Assessment III unlocks approximate RP %, and
            // Mana Sight / Spiritual Reading / Mystic Eyes unlock approximate Mana %.
            if (assessed?.rp === true && participant.maxRp !== undefined) {
                row.rpRatio = computeResourceRatio(participant.rp ?? 0, participant.maxRp);
                row.rpPercent = computeResourcePercent(participant.rp ?? 0, participant.maxRp);
            }
            if (assessed?.mana === true && participant.maxMana !== undefined) {
                row.manaRatio = computeResourceRatio(participant.mana ?? 0, participant.maxMana);
                row.manaPercent = computeResourcePercent(participant.mana ?? 0, participant.maxMana);
            }
        }
    }
    return row;
}

const TRACKER_BUTTON_META: Record<
    DiscordTrackerAction,
    { label: string; emoji: string; style: 1 | 2 }
> = {
    refresh: { label: 'Refresh', emoji: '🔄', style: 2 },
    next_turn: { label: 'Next Turn', emoji: '⏭', style: 1 },
    map: { label: 'Map', emoji: '🗺️', style: 2 },
};

function buildComponents(encounterId: string): DiscordTrackerActionRow[] {
    const components: DiscordTrackerButton[] = DISCORD_TRACKER_ACTIONS.map((action) => ({
        type: 2,
        style: TRACKER_BUTTON_META[action].style,
        label: TRACKER_BUTTON_META[action].label,
        emoji: { name: TRACKER_BUTTON_META[action].emoji },
        custom_id: encodeTrackerCustomId(encounterId, action),
    }));
    const rows: DiscordTrackerActionRow[] = [{ type: 1, components }];
    // Chunk P6: unique custom_ids across the row — a collision would be a
    // Discord 400 50035 at post time; fail here with the offender named.
    assertUniqueDiscordCustomIds(rows);
    return rows;
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build the Discord combat tracker payload for one encounter. Pure: the
 * result is a deterministic function of (state, options) — no clock, no
 * RNG, no DB, no I/O, and the input is never mutated.
 * `options.encounterId` is required in practice (CombatState does not
 * carry the encounter id); `options.hideNpcInfo` swaps exact NPC/enemy HP
 * for qualitative health bands (the player-facing handler defaults it ON).
 */
export function buildDiscordTrackerPayload(
    state: CombatState,
    options: DiscordTrackerOptions = {},
): DiscordTrackerPayload {
    const encounterId = options.encounterId ?? '';
    const hideNpcInfo = options.hideNpcInfo ?? false;
    const lyrian = state.ruleset === 'lyrian';

    // SPOILER SAFETY: concealed enemies (Presence Concealment, RB L818)
    // never reach the payload — not the combatants array, not the embed.
    const visible = state.participants.filter((p) => !isConcealedEnemy(p));
    const visibleIds = new Set(visible.map((p) => p.id));
    const activeId = resolveTrackerActiveId(state, visibleIds);
    const combatants = trackerOrder(state, visible).map((participant) =>
        buildCombatantRow(participant, activeId, hideNpcInfo, lyrian),
    );

    const active = combatants.find((row) => row.isActiveTurn);
    const header = active
        ? `🎯 Round ${state.round} — **${active.name}** to act`
        : `🎯 Round ${state.round} — no visible combatant holds the turn`;
    const descriptionLines = [header, ''];

    // One embed field per combatant (Discord caps fields at 25 — overflow
    // combatants stay in the structured `combatants` array and get a count
    // note; the sheet's group-collapse pattern).
    const fields: DiscordTrackerEmbedField[] = [];
    combatants.forEach((row, index) => {
        const segments = [
            healthSegment(row),
            ...economySegments(row),
            ...(row.conditions.length > 0 ? [row.conditions.join(', ')] : []),
        ];
        if (fields.length < EMBED_FIELDS_MAX) {
            const marker = row.isActiveTurn ? '▶ ' : '';
            fields.push({
                name: clamp(`${index + 1}. ${marker}${row.name}`, EMBED_FIELD_NAME_MAX),
                value: clamp(segments.join(' · '), EMBED_FIELD_VALUE_MAX),
            });
        } else if (index === EMBED_FIELDS_MAX) {
            descriptionLines.push(`... (+${combatants.length - EMBED_FIELDS_MAX} more combatants)`);
        }
    });
    if (combatants.length === 0) {
        descriptionLines.push('_No visible combatants._');
    }

    const embed: DiscordTrackerEmbed = {
        title: clamp(`⚔️ Combat Tracker — Round ${state.round}`, EMBED_TITLE_MAX),
        description: clamp(descriptionLines.join('\n'), EMBED_DESCRIPTION_MAX),
        color: DISCORD_TRACKER_COLOR,
        fields,
        footer: {
            text: clamp(
                `${TRACKER_FOOTER_STAMP} · ${state.ruleset ?? 'unknown'} · ${combatants.length} combatant(s)`,
                EMBED_FOOTER_MAX,
            ),
        },
    };

    const components = buildComponents(encounterId);

    const payload: DiscordTrackerPayload = {
        version: 1,
        encounterId,
        round: state.round,
        combatants,
        embed,
        components,
    };
    if (activeId !== undefined) payload.activeParticipantId = activeId;
    return payload;
}