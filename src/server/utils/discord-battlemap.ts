/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD BATTLE MAP PAYLOAD BUILDER (Chunk BM-A2)
 *
 * Pure, SDK-free, DB-free builder that turns an encounter's CombatState +
 * optional character visual overrides into a structured, spoiler-safe
 * DiscordBattleMapPayload (`version: 1`): the grid viewport, background
 * identity, parsed terrain/props, visible tokens, a compact embed, and one
 * action row of three unique custom_id buttons. The rendered PNG is a
 * CONSUMER concern (rpg-mcp-live / TomoriBot) — this module is the shared
 * JSON contract every consumer renders from.
 *
 * Approved design decisions:
 * - SPOILER SAFETY: concealed enemies (`isEnemy && presenceConcealed`, the
 *   Presence Concealment keyword, RB L818) are omitted from `tokens` — the
 *   array the PNG is rendered from — and from the embed legend / turn
 *   indicator, so players NEVER see concealed ambushers before the reveal.
 * - Auto-computed tight viewport from tokens/terrain/props (clipped to the
 *   encounter's gridBounds when content sits inside them), clamped to
 *   8..30 visible cells per axis so coordinates stay crisp on Discord.
 * - Stateless customId `lyrian_map:<encounterId>:<action>` with a
 *   tail-based parse (colon-bearing encounter ids round-trip cleanly, the
 *   same trick as the sheet's parseSheetCustomId). Buttons: Refresh /
 *   New Map / Legend, all style 2 — NO Private Copy button.
 * - Component rows pass assertUniqueDiscordCustomIds (Chunk P6,
 *   utils/discord-components.ts) before returning: a duplicate custom_id
 *   throws HERE instead of becoming a Discord 400 50035 at post time.
 * - shortLabel disambiguation: explicit tokenLabel first, else 2-letter
 *   initials; shared base labels or name prefixes number deterministically
 *   ('Goblin' x3 -> G1/G2/G3, name-then-id order — stable across reloads).
 * - Embed color follows the encounter status (active green / paused amber /
 *   completed dark gray); the footer stamps the background mode, map
 *   version and grid size.
 * - BM-A1 visual identity (tokenImageUrl/tokenColor/tokenLabel/
 *   ownerDiscordId) rides tokens from the hydrated token row and from
 *   `options.tokenVisuals` overrides (keyed by token id, override wins).
 */

import {
    assertUniqueDiscordCustomIds,
    DISCORD_COMPONENT_LIMITS,
} from './discord-components.js';
import { prettifyLyrianToken } from './formatter.js';
import type { CombatState, CombatParticipant } from '../../engine/combat/engine.js';
import type { SizeCategory } from '../../schema/encounter.js';

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

export const DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX = 'lyrian_map';

/** The three map actions: re-render, regenerate the background, legend. */
export const DISCORD_BATTLEMAP_ACTIONS = ['refresh', 'regen', 'legend'] as const;

export type DiscordBattleMapAction = (typeof DISCORD_BATTLEMAP_ACTIONS)[number];

export function isDiscordBattleMapAction(value: string): value is DiscordBattleMapAction {
    return (DISCORD_BATTLEMAP_ACTIONS as readonly string[]).includes(value);
}

export interface DiscordBattleMapCustomId {
    encounterId: string;
    action: DiscordBattleMapAction;
}

/**
 * Encode `lyrian_map:<encounterId>:<action>`. Throws TypeError on an
 * unknown action and RangeError when the result would exceed Discord's
 * 100-char customId limit (trust-boundary validation — the interaction
 * handler round-trips through parseBattleMapCustomId). An empty
 * encounterId (the options default) is degenerate but legal: it encodes to
 * `lyrian_map::<action>` and parses back to null.
 */
export function encodeBattleMapCustomId(
    encounterId: string,
    action: DiscordBattleMapAction,
): string {
    if (!isDiscordBattleMapAction(action)) {
        throw new TypeError(`Unknown Discord battle map action: ${String(action)}`);
    }
    const id = `${DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX}:${encounterId}:${action}`;
    if (id.length > DISCORD_COMPONENT_LIMITS.customId) {
        const budget = DISCORD_COMPONENT_LIMITS.customId - (id.length - encounterId.length);
        throw new RangeError(
            `Battle map customId would be ${id.length} chars (limit ${DISCORD_COMPONENT_LIMITS.customId}); ` +
                `encounterId must be at most ${budget} chars for action "${action}"`,
        );
    }
    return id;
}

/**
 * Parse a battle map customId back to its parts; null on any malformed
 * shape. The encounterId may itself contain ':' (encodeBattleMapCustomId
 * accepts any id string), so the action is read from the END of the split —
 * the same tail-based parse as parseSheetCustomId.
 */
export function parseBattleMapCustomId(customId: string): DiscordBattleMapCustomId | null {
    const parts = customId.split(':');
    if (parts.length < 3) return null;
    if (parts[0] !== DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX) return null;
    const action = parts.at(-1);
    const encounterId = parts.slice(1, -1).join(':');
    if (!encounterId) return null;
    if (action === undefined || !isDiscordBattleMapAction(action)) return null;
    return { encounterId, action };
}

// ============================================================================
// STATUS COLORS + LIMITS
// ============================================================================

/** Encounter status vocabulary (EncounterSchema.status). */
export type DiscordBattleMapStatus = 'active' | 'completed' | 'paused';

export const DISCORD_BATTLEMAP_COLORS = {
    /** Encounter active — Discord green. */
    active: 0x57f287,
    /** Encounter completed — dark gray. */
    completed: 0x2b2d31,
    /** Encounter paused — amber. */
    paused: 0xfab21e,
} as const;

/** Embed string caps (docs.discord.com embed limits). */
const EMBED_TITLE_MAX = 256;
const EMBED_DESCRIPTION_MAX = 4096;
const EMBED_FOOTER_MAX = 2048;

const BATTLEMAP_FOOTER_STAMP = 'Lyrian Chronicles v0.13.3 · battle map';

function clamp(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ============================================================================
// INPUT CONTRACT (structural subsets — a full CombatState is assignable)
// ============================================================================

/**
 * BM-A1 token visual identity (TokenSchema + CharacterSchema). The engine's
 * CombatParticipant does not declare these (BM-A1 added them to
 * TokenSchema/CharacterSchema only), but hydrated encounter tokens carry
 * them at runtime — the builder widens the participant shape to read them.
 */
export interface DiscordBattleMapTokenVisual {
    tokenImageUrl?: string;
    tokenColor?: string;
    tokenLabel?: string;
    ownerDiscordId?: string;
}

export interface DiscordBattleMapParticipant extends CombatParticipant {
    tokenImageUrl?: string;
    tokenColor?: string;
    tokenLabel?: string;
    ownerDiscordId?: string;
}

export interface DiscordBattleMapState extends Omit<CombatState, 'participants'> {
    participants: DiscordBattleMapParticipant[];
}

export interface DiscordBattleMapOptions {
    /**
     * Encounter id for the payload + button custom_ids. CombatState does
     * not carry it — the handler supplies it. Default '' (degenerate; the
     * custom_ids still stay unique).
     */
    encounterId?: string;
    /** Embed color + payload status. Default 'active'. */
    status?: DiscordBattleMapStatus;
    /** Render the expanded legend (faction/size/conditions/DOWNED). Default false. */
    showLegend?: boolean;
    /** Per-token BM-A1 visual overrides keyed by token id; overrides win. */
    tokenVisuals?: Record<string, DiscordBattleMapTokenVisual>;
}

// ============================================================================
// OUTPUT CONTRACT — Discord API JSON shapes (snake_case custom_id matches
// the REST API field names 1:1, same as the sheet contract).
// ============================================================================

export interface DiscordBattleMapCoord {
    x: number;
    y: number;
}

export interface DiscordBattleMapGrid {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    width: number;
    height: number;
    /** Feet per cell — the engine grid standard (5ft squares). */
    cellFeet: 5;
}

export interface DiscordBattleMapBackground {
    source: 'module' | 'generated' | 'procedural';
    url?: string;
    assetId?: string;
    prompt?: string;
    biome?: string;
    seed?: string;
    /** Background shape version — invalidates rendered-map caches. */
    version: number;
}

export interface DiscordBattleMapTerrain {
    obstacles: DiscordBattleMapCoord[];
    difficultTerrain: DiscordBattleMapCoord[];
    water: DiscordBattleMapCoord[];
}

/** Prop cover tiers (schema/encounter.ts PropCoverTierSchema — same union). */
export type DiscordBattleMapCoverTier = 'none' | 'low' | 'high' | 'full' | 'half' | 'three_quarter';

export interface DiscordBattleMapProp {
    id: string;
    x: number;
    y: number;
    label: string;
    propType: 'structure' | 'cover' | 'climbable' | 'hazard' | 'interactive' | 'decoration';
    cover: DiscordBattleMapCoverTier;
    hp?: number;
    maxHp?: number;
}

export type DiscordBattleMapFaction = 'pc' | 'enemy' | 'boss' | 'npc';

export interface DiscordBattleMapToken {
    id: string;
    name: string;
    /** Auto-disambiguated map label (tokenLabel > initials > numbered). */
    shortLabel: string;
    faction: DiscordBattleMapFaction;
    x: number;
    y: number;
    /** Grid squares per side (tiny/small/medium 1, large 2, huge 3, gargantuan 4). */
    sizeSquares: 1 | 2 | 3 | 4;
    hp: number;
    maxHp: number;
    hpRatio: number;
    isDowned: boolean;
    isActiveTurn: boolean;
    conditions: string[];
    tokenImageUrl?: string;
    ownerDiscordId?: string;
    tokenColor?: string;
}

export interface DiscordBattleMapEmbed {
    title: string;
    description: string;
    color: number;
    image: { url: string };
    footer: { text: string };
}

export interface DiscordBattleMapButton {
    /** ComponentType.BUTTON. */
    type: 2;
    /** ButtonStyle — all three map buttons are secondary (2). */
    style: 2;
    label: string;
    emoji?: { name: string };
    custom_id: string;
}

export interface DiscordBattleMapActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: DiscordBattleMapButton[];
}

export interface DiscordBattleMapPayload {
    /** Payload contract version — bump when the shape changes. */
    version: 1;
    encounterId: string;
    round: number;
    status: DiscordBattleMapStatus;
    /** Present only when a VISIBLE participant holds the turn. */
    activeTokenId?: string;
    grid: DiscordBattleMapGrid;
    background: DiscordBattleMapBackground;
    terrain: DiscordBattleMapTerrain;
    props: DiscordBattleMapProp[];
    /** Spoiler-safe: concealed enemies are omitted. */
    tokens: DiscordBattleMapToken[];
    embed: DiscordBattleMapEmbed;
    /** One action row: Refresh / New Map / Legend — unique custom_ids. */
    components: DiscordBattleMapActionRow[];
}
// ============================================================================
// INTERNAL BUILDERS
// ============================================================================

/**
 * Token footprint per size category (SizeCategorySchema). Deliberately NOT
 * getSizeFootprint(): Lyrian tiny occupies NO space (0 — tiny creatures
 * share squares), but the map must still render a tiny token ON its square,
 * so tiny/small/medium all read 1 here.
 */
const SIZE_SQUARES: Record<SizeCategory, 1 | 2 | 3 | 4> = {
    tiny: 1,
    small: 1,
    medium: 1,
    large: 2,
    huge: 3,
    gargantuan: 4,
};

/** Viewport span clamps: 8..30 visible grid cells per axis. */
const VIEWPORT_MIN_SPAN = 8;
const VIEWPORT_MAX_SPAN = 30;

interface Coord extends DiscordBattleMapCoord {}

function parseCoordPair(raw: string): Coord | null {
    const parts = raw.split(',');
    if (parts.length !== 2) return null;
    const [xs, ys] = parts.map((part) => part.trim());
    if (!xs || !ys) return null;
    const x = Number(xs);
    const y = Number(ys);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: Math.trunc(x), y: Math.trunc(y) };
}

function inViewport(coord: Coord, grid: DiscordBattleMapGrid): boolean {
    return (
        coord.x >= grid.minX && coord.x <= grid.maxX &&
        coord.y >= grid.minY && coord.y <= grid.maxY
    );
}

/** Every map-relevant point: positioned tokens, terrain cells, props. */
function collectPoints(state: DiscordBattleMapState): Coord[] {
    const points: Coord[] = [];
    for (const participant of state.participants) {
        if (participant.position) {
            points.push({ x: participant.position.x, y: participant.position.y });
        }
    }
    const terrain = state.terrain;
    if (terrain) {
        for (const cells of [terrain.obstacles, terrain.difficultTerrain, terrain.water]) {
            for (const raw of cells ?? []) {
                const coord = parseCoordPair(raw);
                if (coord) points.push(coord);
            }
        }
    }
    for (const prop of state.props ?? []) {
        const coord = parseCoordPair(prop.position);
        if (coord) points.push(coord);
    }
    return points;
}

/**
 * Tight viewport over the map content, clipped to the encounter's gridBounds
 * when the content sits inside them (a tight seeded room keeps the viewport
 * inside the room; content wholly outside the bounds wins over stray
 * bounds). Each axis span clamps to 8..30 cells (anchored at the low end)
 * so coordinates stay crisp on Discord. No content at all: the declared
 * bounds ARE the viewport (clamped); absent bounds, anchor at the origin.
 */
function computeGrid(state: DiscordBattleMapState): DiscordBattleMapGrid {
    const points = collectPoints(state);
    const bounds = state.gridBounds;
    let minX: number;
    let maxX: number;
    let minY: number;
    let maxY: number;
    if (points.length === 0) {
        minX = bounds?.minX ?? 0;
        maxX = bounds?.maxX ?? minX + VIEWPORT_MIN_SPAN - 1;
        minY = bounds?.minY ?? 0;
        maxY = bounds?.maxY ?? minY + VIEWPORT_MIN_SPAN - 1;
    } else {
        minX = Math.min(...points.map((p) => p.x));
        maxX = Math.max(...points.map((p) => p.x));
        minY = Math.min(...points.map((p) => p.y));
        maxY = Math.max(...points.map((p) => p.y));
        if (bounds) {
            const cxMin = Math.max(minX, bounds.minX);
            const cxMax = Math.min(maxX, bounds.maxX);
            if (cxMin <= cxMax) {
                minX = cxMin;
                maxX = cxMax;
            }
            const cyMin = Math.max(minY, bounds.minY);
            const cyMax = Math.min(maxY, bounds.maxY);
            if (cyMin <= cyMax) {
                minY = cyMin;
                maxY = cyMax;
            }
        }
    }
    if (maxX - minX + 1 < VIEWPORT_MIN_SPAN) maxX = minX + VIEWPORT_MIN_SPAN - 1;
    if (maxX - minX + 1 > VIEWPORT_MAX_SPAN) maxX = minX + VIEWPORT_MAX_SPAN - 1;
    if (maxY - minY + 1 < VIEWPORT_MIN_SPAN) maxY = minY + VIEWPORT_MIN_SPAN - 1;
    if (maxY - minY + 1 > VIEWPORT_MAX_SPAN) maxY = minY + VIEWPORT_MAX_SPAN - 1;
    return {
        minX,
        maxX,
        minY,
        maxY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        cellFeet: 5,
    };
}

function buildBackground(state: DiscordBattleMapState): DiscordBattleMapBackground {
    const bg = state.mapBackground;
    if (!bg) return { source: 'procedural', version: 1 };
    const background: DiscordBattleMapBackground = {
        source: bg.source,
        // Rows persisted before the BM-A1 schema default landed can lack it.
        version: bg.version ?? 1,
    };
    if (bg.url !== undefined) background.url = bg.url;
    if (bg.assetId !== undefined) background.assetId = bg.assetId;
    if (bg.prompt !== undefined) background.prompt = bg.prompt;
    if (bg.biome !== undefined) background.biome = bg.biome;
    if (bg.seed !== undefined) background.seed = bg.seed;
    return background;
}

function buildTerrain(
    state: DiscordBattleMapState,
    grid: DiscordBattleMapGrid,
): DiscordBattleMapTerrain {
    const parse = (cells: string[] | undefined): Coord[] =>
        (cells ?? [])
            .map(parseCoordPair)
            .filter((coord): coord is Coord => coord !== null)
            .filter((coord) => inViewport(coord, grid));
    return {
        obstacles: parse(state.terrain?.obstacles),
        difficultTerrain: parse(state.terrain?.difficultTerrain),
        water: parse(state.terrain?.water),
    };
}

function buildProps(
    state: DiscordBattleMapState,
    grid: DiscordBattleMapGrid,
): DiscordBattleMapProp[] {
    const props: DiscordBattleMapProp[] = [];
    for (const prop of state.props ?? []) {
        const coord = parseCoordPair(prop.position);
        if (!coord || !inViewport(coord, grid)) continue;
        const row: DiscordBattleMapProp = {
            id: prop.id,
            x: coord.x,
            y: coord.y,
            label: prop.label,
            propType: prop.propType,
            cover: prop.cover ?? 'none',
        };
        const hp = prop.currentHp ?? prop.hp;
        if (hp !== undefined) row.hp = hp;
        if (prop.hp !== undefined) row.maxHp = prop.hp;
        props.push(row);
    }
    return props;
}

function initialsOf(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '??';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Auto-disambiguated short labels: explicit tokenLabel first, else 2-letter
 * initials ('Kinu' -> 'KI'). Tokens sharing a base label or a name prefix
 * ('Goblin' x3, or 'Goblin Warrior/Archer/Shaman') number deterministically
 * from the base label's first letter ('G1', 'G2', 'G3') in name-then-id
 * order — array order is not stable across engine reloads.
 */
function computeShortLabels(
    participants: DiscordBattleMapParticipant[],
): Map<string, string> {
    const byId = new Map(participants.map((p) => [p.id, p]));
    const base = new Map<string, string>();
    for (const p of participants) {
        base.set(p.id, p.tokenLabel?.trim() || initialsOf(p.name));
    }

    const labels = new Map<string, string>();
    const numbered = new Set<string>();
    const numberGroup = (ids: string[]): void => {
        const fresh = ids.filter((id) => !numbered.has(id));
        if (fresh.length < 2) return;
        fresh.sort((a, b) => {
            const na = byId.get(a)?.name ?? '';
            const nb = byId.get(b)?.name ?? '';
            if (na !== nb) return na < nb ? -1 : 1;
            return a < b ? -1 : 1;
        });
        fresh.forEach((id, index) => {
            numbered.add(id);
            labels.set(id, `${base.get(id)?.[0] ?? 'T'}${index + 1}`);
        });
    };

    // Pass 1: shared base labels (e.g. three 'Goblin' tokens -> GO x3).
    const byBase = new Map<string, string[]>();
    for (const p of participants) {
        const key = base.get(p.id) ?? '??';
        const group = byBase.get(key);
        if (group) group.push(p.id);
        else byBase.set(key, [p.id]);
    }
    for (const ids of byBase.values()) numberGroup(ids);
    // Pass 2: shared name prefixes (e.g. 'Goblin Warrior/Archer/Shaman'),
    // for tokens pass 1 did not already number.
    const byPrefix = new Map<string, string[]>();
    for (const p of participants) {
        const key = p.name.trim().split(/\s+/)[0] ?? '';
        const group = byPrefix.get(key);
        if (group) group.push(p.id);
        else byPrefix.set(key, [p.id]);
    }
    for (const ids of byPrefix.values()) numberGroup(ids);

    for (const p of participants) {
        if (!numbered.has(p.id)) labels.set(p.id, base.get(p.id) ?? '??');
    }
    return labels;
}

/**
 * Faction from the participant's carried fields: unitTier 'boss' is a boss
 * regardless of side; isEnemy marks the enemy side; non-enemy heroic/grunt
 * units are NPCs (spawn-manage sets isEnemy false for allies, and unitTier
 * carries the stat band); everything else is a PC.
 */
function tokenFaction(p: DiscordBattleMapParticipant): DiscordBattleMapFaction {
    if (p.unitTier === 'boss') return 'boss';
    if (p.isEnemy) return 'enemy';
    if (p.unitTier === 'heroic' || p.unitTier === 'grunt') return 'npc';
    return 'pc';
}

/** The participant holding the turn, if any ('LAIR' is a placeholder). */
function resolveActiveTokenId(state: DiscordBattleMapState): string | undefined {
    const id = state.turnOrder?.[state.currentTurnIndex];
    if (!id || id === 'LAIR') return undefined;
    return state.participants.some((p) => p.id === id) ? id : undefined;
}

function buildDescription(
    tokens: DiscordBattleMapToken[],
    round: number,
    showLegend: boolean,
): string {
    // The active token is looked up in the VISIBLE set — a concealed
    // ambusher holding the turn never leaks its name.
    const active = tokens.find((t) => t.isActiveTurn);
    const lines: string[] = [
        active
            ? `🎯 Round ${round} — **${active.name}** (${active.shortLabel}) to act`
            : `⏳ Round ${round} — no visible combatant holds the turn`,
        '',
    ];
    for (const token of tokens) {
        if (showLegend) {
            const conditions = token.conditions.length > 0
                ? ` · ${token.conditions.map((c) => prettifyLyrianToken(c)).join(', ')}`
                : '';
            lines.push(
                `\`${token.shortLabel}\` **${token.name}** [${token.faction}] — ` +
                    `${token.hp}/${token.maxHp} HP · ${token.sizeSquares}×${token.sizeSquares}` +
                    `${token.isDowned ? ' · DOWNED' : ''}${conditions}`,
            );
        } else {
            lines.push(`\`${token.shortLabel}\` ${token.name} — ${token.hp}/${token.maxHp} HP`);
        }
    }
    if (tokens.length === 0) lines.push('_No visible combatants._');
    return lines.join('\n');
}

const BATTLEMAP_BUTTON_META: Record<
    DiscordBattleMapAction,
    { label: string; emoji: string }
> = {
    refresh: { label: 'Refresh', emoji: '🔄' },
    regen: { label: 'New Map', emoji: '🎨' },
    legend: { label: 'Legend', emoji: '📋' },
};

function buildComponents(encounterId: string): DiscordBattleMapActionRow[] {
    const components: DiscordBattleMapButton[] = DISCORD_BATTLEMAP_ACTIONS.map((action) => ({
        type: 2,
        style: 2,
        label: BATTLEMAP_BUTTON_META[action].label,
        emoji: { name: BATTLEMAP_BUTTON_META[action].emoji },
        custom_id: encodeBattleMapCustomId(encounterId, action),
    }));
    return [{ type: 1, components }];
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build the Discord battle map payload for one encounter. Pure: the result
 * is a deterministic function of (state, options) — no clock, no RNG, no
 * DB, no I/O. `options.encounterId` is required in practice (CombatState
 * does not carry the encounter id); `options.tokenVisuals` layers the BM-A1
 * character visual overrides (keyed by token id) over the hydrated token
 * rows before label computation, so a tokenLabel override disambiguates.
 */
export function buildDiscordBattleMapPayload(
    state: DiscordBattleMapState,
    options: DiscordBattleMapOptions = {},
): DiscordBattleMapPayload {
    const encounterId = options.encounterId ?? '';
    const status: DiscordBattleMapStatus = options.status ?? 'active';
    const showLegend = options.showLegend ?? false;

    const activeTokenId = resolveActiveTokenId(state);
    const grid = computeGrid(state);
    const background = buildBackground(state);

    // SPOILER SAFETY: concealed enemies (Presence Concealment, RB L818)
    // never reach the payload — not the tokens array (the PNG source), not
    // the legend, not the turn indicator.
    const visible = state.participants.filter(
        (p) => !(p.isEnemy === true && p.presenceConcealed === true),
    );
    // Merge BM-A1 visual overrides BEFORE label computation so a
    // tokenLabel override disambiguates like an explicit token label.
    const merged = visible.map((p) => {
        const override = options.tokenVisuals?.[p.id];
        if (!override) return p;
        const copy: DiscordBattleMapParticipant = { ...p };
        if (override.tokenImageUrl !== undefined) copy.tokenImageUrl = override.tokenImageUrl;
        if (override.tokenColor !== undefined) copy.tokenColor = override.tokenColor;
        if (override.tokenLabel !== undefined) copy.tokenLabel = override.tokenLabel;
        if (override.ownerDiscordId !== undefined) copy.ownerDiscordId = override.ownerDiscordId;
        return copy;
    });

    const labels = computeShortLabels(merged);
    const tokens: DiscordBattleMapToken[] = merged.map((p) => {
        const hp = p.hp;
        const maxHp = p.maxHp;
        const token: DiscordBattleMapToken = {
            id: p.id,
            name: p.name,
            shortLabel: labels.get(p.id) ?? '??',
            faction: tokenFaction(p),
            x: p.position?.x ?? 0,
            y: p.position?.y ?? 0,
            sizeSquares: SIZE_SQUARES[p.size ?? 'medium'],
            hp,
            maxHp,
            hpRatio: maxHp > 0 ? hp / maxHp : hp > 0 ? 1 : 0,
            isDowned: hp <= 0,
            isActiveTurn: p.id === activeTokenId,
            conditions: (p.conditions ?? []).map((condition) => condition.type),
        };
        if (p.tokenImageUrl !== undefined) token.tokenImageUrl = p.tokenImageUrl;
        if (p.ownerDiscordId !== undefined) token.ownerDiscordId = p.ownerDiscordId;
        if (p.tokenColor !== undefined) token.tokenColor = p.tokenColor;
        return token;
    });

    const terrain = buildTerrain(state, grid);
    const props = buildProps(state, grid);

    const embed: DiscordBattleMapEmbed = {
        title: clamp(`⚔️ Battle Map — Round ${state.round}`, EMBED_TITLE_MAX),
        description: clamp(
            buildDescription(tokens, state.round, showLegend),
            EMBED_DESCRIPTION_MAX,
        ),
        color: DISCORD_BATTLEMAP_COLORS[status] ?? DISCORD_BATTLEMAP_COLORS.active,
        image: { url: 'attachment://battlemap.png' },
        footer: {
            text: clamp(
                `${BATTLEMAP_FOOTER_STAMP} · background: ${background.source} (v${background.version})` +
                    ` · ${grid.width}×${grid.height} grid`,
                EMBED_FOOTER_MAX,
            ),
        },
    };

    // Chunk P6: three unique custom_ids — a collision would be a Discord
    // 400 50035 at post time; fail here with the offender named.
    const components = buildComponents(encounterId);
    assertUniqueDiscordCustomIds(components);

    const payload: DiscordBattleMapPayload = {
        version: 1,
        encounterId,
        round: state.round,
        status,
        grid,
        background,
        terrain,
        props,
        tokens,
        embed,
        components,
    };
    if (activeTokenId !== undefined) payload.activeTokenId = activeTokenId;
    return payload;
}