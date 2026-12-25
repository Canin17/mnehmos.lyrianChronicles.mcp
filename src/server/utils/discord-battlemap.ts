/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD BATTLE MAP PAYLOAD BUILDER (Chunk BM-A2)
 *
 * Pure, SDK-free, DB-free builder that turns an encounter's CombatState +
 * optional character visual overrides into a structured, spoiler-safe
 * DiscordBattleMapPayload (`version: 3`): the grid viewport, background
 * identity, parsed terrain/props, visible tokens, semi-transparent
 * overlays, a compact embed, and a token-inspector select row ABOVE a
 * Refresh/Legend button row (BM-A4/BM-A5 shape — the BM-A5 amendment
 * dropped the third regen button; BM-A6 added the tokenLayout contract +
 * per-token centerX/centerY additively). The rendered PNG is a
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
 *   Legend, all style 2 (BM-A5 dropped the New Map/regen button — the
 *   regen_background TOOL action stays for the LLM) — NO Private Copy
 *   button.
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
 * - BM-A4 GM hide-NPC-info: with `options.hideNpcInfo` (the player-facing
 *   combat_map views default it ON; the pure builder defaults false for
 *   BM-A2 back-compat), enemies/NPCs without `revealStats` expose a
 *   qualitative `healthBand` INSTEAD of exact hp/maxHp/hpRatio.
 * - BM-A4 token inspector: a second action row ABOVE the buttons carries a
 *   string select menu (`lyrian_map:<encounterId>:inspect`) listing up to
 *   25 visible tokens — concealed enemies are never listed; B1: the row is
 *   omitted entirely when no visible tokens remain (the consumer mirror
 *   pins select options min(1)). `elevationFt` rides tokens from
 *   position.z (non-zero) so consumers can badge flyers.
 * - BM-A5 semi-transparent overlays: `overlays` carries the encounter's
 *   AoE/aura/hazard/zone ground-effect markers (hex color + opacity +
 *   viewport-filtered {x,y} tiles — "x,y" string tiles normalize; an
 *   overlay with no tile left in the viewport is omitted, the props rule).
 *   Also `turnOrder` — the visible token IDs in initiative order (the
 *   tokens array's spoiler-safe set: concealed enemies + LAIR omitted) —
 *   the BM-B6 mini-token turn strip source.
 * - BM-A6 token sizing + grid centering: collectPoints counts each
 *   token's FULL sizeSquares footprint (large..gargantuan never clip),
 *   unpositioned tokens at their (0,0) anchor included;
 *   `options.centerViewport` (default false; the player-facing combat_map
 *   views pass true) centers sub-8 content in the viewport instead of
 *   pinning it top-left; the payload carries the `tokenLayout` contract +
 *   per-token `centerX`/`centerY` cell-space centers (additive — the
 *   version stays 3: consumers validate z.union([1,2,3])).
 */

import {
    assertUniqueDiscordCustomIds,
    DISCORD_COMPONENT_LIMITS,
} from './discord-components.js';
import { prettifyLyrianToken } from './formatter.js';
import type { CombatState, CombatParticipant } from '../../engine/combat/engine.js';
import type { SizeCategory } from '../../schema/encounter.js';
import { computeResourcePercent, computeResourceRatio } from '../../engine/combat/lyrian-assessment.js';

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

export const DISCORD_BATTLEMAP_CUSTOM_ID_PREFIX = 'lyrian_map';

/**
 * The map BUTTON actions: re-render + legend. BM-A5 dropped the New Map
 * (regen) button from the rendered row — the combat_map regen_background
 * TOOL action stays for the LLM — so 'regen' is no longer a customId
 * action (encode throws, parse returns null).
 */
export const DISCORD_BATTLEMAP_ACTIONS = ['refresh', 'legend'] as const;

/**
 * BM-A4: the token-inspector select-menu action. A custom_id action (the
 * select's interaction), NOT a button — the button row still maps over
 * DISCORD_BATTLEMAP_ACTIONS only.
 */
export const DISCORD_BATTLEMAP_INSPECT_ACTION = 'inspect';

export type DiscordBattleMapAction =
    | (typeof DISCORD_BATTLEMAP_ACTIONS)[number]
    | typeof DISCORD_BATTLEMAP_INSPECT_ACTION;

export function isDiscordBattleMapAction(value: string): value is DiscordBattleMapAction {
    return (DISCORD_BATTLEMAP_ACTIONS as readonly string[]).includes(value)
        || value === DISCORD_BATTLEMAP_INSPECT_ACTION;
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
    /**
     * BM-A4 GM hide-NPC-info: when true, enemies/NPCs without `revealStats`
     * expose a qualitative `healthBand` INSTEAD of exact hp/maxHp/hpRatio
     * (PCs always show exact HP). The pure builder defaults false (BM-A2
     * contract back-compat); the player-facing combat_map views (discord_map
     * / inspect_token) default it ON.
     */
    hideNpcInfo?: boolean;
    /**
     * BM-A6: center sub-8 content in the viewport (padding split evenly on
     * both sides, shifted back inside gridBounds when they fit) instead of
     * the low-anchored expansion. Default false (BM-A2 back-compat); the
     * player-facing combat_map views pass true.
     */
    centerViewport?: boolean;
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

/** BM-A4: qualitative health vocabulary (the GM hide-NPC-info disclosure). */
export type DiscordBattleMapHealthBand = 'Healthy' | 'Wounded' | 'Bloodied' | 'Critical' | 'Downed';

/**
 * Qualitative health band from exact hit points. Thresholds are an engine
 * choice — the Lyrian rulebook carries no named bloodied/wounded bands:
 * Downed at hp <= 0, Critical <= 25%, Bloodied <= 50%, Wounded <= 75%,
 * otherwise Healthy.
 */
export function computeHealthBand(hp: number, maxHp: number): DiscordBattleMapHealthBand {
    if (hp <= 0) return 'Downed';
    const ratio = maxHp > 0 ? hp / maxHp : 1;
    if (ratio <= 0.25) return 'Critical';
    if (ratio <= 0.5) return 'Bloodied';
    if (ratio <= 0.75) return 'Wounded';
    return 'Healthy';
}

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
    /** BM-A6: cell-space center of the footprint: x + sizeSquares / 2. */
    centerX: number;
    /** BM-A6: cell-space center of the footprint: y + sizeSquares / 2. */
    centerY: number;
    /** BM-A4: exact HP — OMITTED for hidden NPCs/enemies (healthBand or hpPercent replaces it). */
    hp?: number;
    maxHp?: number;
    hpRatio?: number;
    /**
     * Lyrian v0.13.3: approximate HP percentage (0..100) — present with `hpRatio`
     * (and WITHOUT exact `hp`/`maxHp`) when an assessment ability enables the
     * enemy's health bar under `hideNpcInfo`.
     */
    hpPercent?: number;
    /**
     * BM-A4: qualitative health — present INSTEAD of exact hp/maxHp/hpRatio
     * for unassessed hidden NPCs/enemies (hideNpcInfo && faction !== 'pc' && !revealStats && !assessedInfo?.hp).
     */
    healthBand?: DiscordBattleMapHealthBand;
    isDowned: boolean;
    isActiveTurn: boolean;
    conditions: string[];
    /** BM-A4: token.position.z when non-zero — consumers badge flyers (↑15ft). */
    elevationFt?: number;
    tokenImageUrl?: string;
    ownerDiscordId?: string;
    tokenColor?: string;
}

/**
 * BM-A6: the token sizing + placement contract every consumer renders
 * from. Additive within payload version 3 (consumers validate
 * z.union([1,2,3]) — no version bump).
 */
export interface DiscordBattleMapTokenLayout {
    /** How each token's (x, y) coordinate anchors its sizeSquares footprint. */
    anchor: 'top_left';
    /** Tokens render centered inside their occupied cell(s). */
    align: 'center';
    /** Token outer box equals sizeSquares * cellPx (strictly grid-scaled). */
    fitToCell: true;
    /**
     * Recommended circular token diameter as a fraction of
     * sizeSquares * cellPx — 0.86 leaves a clean grid margin (TomoriBot's
     * 7% pad per side: 1 - 2 * 0.07).
     */
    fillRatio: number;
    /** Whether the viewport centered content (the centerViewport option). */
    viewportCentered: boolean;
}

export interface DiscordBattleMapEmbed {
    title: string;
    description: string;
    color: number;
    image: { url: string };
    footer: { text: string };
}

/**
 * BM-A5: a semi-transparent battle-map overlay — an AoE/aura/hazard/zone
 * ground-effect marker stamped on grid cells. `tiles` are viewport-filtered
 * and normalized to {x,y} objects (the BattleMapOverlaySchema union also
 * accepts "x,y" strings on the wire).
 */
export interface DiscordBattleMapOverlay {
    id: string;
    label?: string;
    /** Fill color — hex #RRGGBB. */
    color: string;
    /** Fill opacity (0.1..0.8). */
    opacity: number;
    kind?: 'aoe' | 'aura' | 'hazard' | 'zone' | 'custom';
    tiles: DiscordBattleMapCoord[];
}

export interface DiscordBattleMapButton {
    /** ComponentType.BUTTON. */
    type: 2;
    /** ButtonStyle — both map buttons are secondary (2). */
    style: 2;
    label: string;
    emoji?: { name: string };
    custom_id: string;
}

export interface DiscordBattleMapSelectOption {
    /** ≤100 chars: `${shortLabel} — ${name} (${x},${y} · ${health})`. */
    label: string;
    /** The token id the inspector resolves. */
    value: string;
}

/** BM-A4: the token-inspector string select (ComponentType 3). */
export interface DiscordBattleMapSelectMenu {
    type: 3;
    custom_id: string;
    placeholder?: string;
    min_values?: number;
    max_values?: number;
    options: DiscordBattleMapSelectOption[];
}

export interface DiscordBattleMapActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: Array<DiscordBattleMapButton | DiscordBattleMapSelectMenu>;
}

export interface DiscordBattleMapPayload {
    /**
     * Payload contract version — bump when the shape changes.
     * 2 = BM-A4: token-inspector select row above the buttons, hidden-NPC
     * healthBand (exact hp/maxHp/hpRatio optional), elevationFt.
     * 3 = BM-A5: overlays — viewport-filtered semi-transparent AoE/aura/
     * hazard/zone ground-effect markers (id/label?/color/opacity/kind?/tiles);
     * visible turnOrder (BM-B6 turn strip); regen button dropped from the
     * components row (Refresh + Legend only).
     * Additive within v3 (BM-A6, NO bump — consumers validate 1|2|3):
     * the tokenLayout contract + per-token centerX/centerY.
     */
    version: 3;
    encounterId: string;
    round: number;
    status: DiscordBattleMapStatus;
    /** Present only when a VISIBLE participant holds the turn. */
    activeTokenId?: string;
    /**
     * BM-A5: the visible participant IDs in initiative order (the tokens
     * array's spoiler-safe set — concealed enemies and the LAIR
     * placeholder omitted) — the BM-B6 mini-token turn strip source.
     * Present only when non-empty.
     */
    turnOrder?: string[];
    grid: DiscordBattleMapGrid;
    background: DiscordBattleMapBackground;
    terrain: DiscordBattleMapTerrain;
    props: DiscordBattleMapProp[];
    /** BM-A5: semi-transparent ground-effect overlays (viewport-filtered tiles). */
    overlays: DiscordBattleMapOverlay[];
    /** Spoiler-safe: concealed enemies are omitted. */
    tokens: DiscordBattleMapToken[];
    /** BM-A6: token sizing/placement contract (additive within v3). */
    tokenLayout: DiscordBattleMapTokenLayout;
    embed: DiscordBattleMapEmbed;
    /**
     * BM-A4: two action rows — the token-inspector select menu (row 0) ABOVE
     * the Refresh / Legend buttons (row 1 — BM-A5 dropped the New Map
     * button). Unique custom_ids.
     */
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

/** Every map-relevant point: tokens, terrain cells, props. */
function collectPoints(state: DiscordBattleMapState): Coord[] {
    const points: Coord[] = [];
    for (const participant of state.participants) {
        // Unpositioned tokens anchor at (0,0) exactly like the tokens array
        // does (the x/y ?? 0 fallbacks), so the viewport must count them —
        // otherwise the renderer clips them off-canvas.
        const anchor = participant.position ?? { x: 0, y: 0 };
        points.push({ x: anchor.x, y: anchor.y });
        // BM-A6: multi-square footprints (large 2x2 .. gargantuan 4x4)
        // must never clip — the bottom-right footprint cell counts too
        // (size 1 pushes a duplicate point: harmless to min/max).
        const size = SIZE_SQUARES[participant.size ?? 'medium'];
        points.push({
            x: anchor.x + size - 1,
            y: anchor.y + size - 1,
        });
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
 * BM-A6: expand a sub-min span by splitting the padding evenly on BOTH
 * sides (content centered in the viewport). When the encounter's bounds
 * fit the min span AND the content intersects them, the window shifts to
 * stay inside them; bounds too small for the min span — or content wholly
 * outside them (the content/bounds rule above) — never shift.
 */
function centerMinSpan(
    min: number,
    max: number,
    minSpan: number,
    boundsMin?: number,
    boundsMax?: number,
): [number, number] {
    const deficit = minSpan - (max - min + 1);
    const padBefore = Math.floor(deficit / 2);
    let newMin = min - padBefore;
    let newMax = max + deficit - padBefore;
    if (boundsMin !== undefined && boundsMax !== undefined
        && boundsMax - boundsMin + 1 >= minSpan
        // E5: content wholly outside the bounds wins over stray bounds
        // (the rule in computeGrid's doc) — only shift back on intersection.
        && min <= boundsMax && max >= boundsMin) {
        if (newMin < boundsMin) {
            newMin = boundsMin;
            newMax = boundsMin + minSpan - 1;
        } else if (newMax > boundsMax) {
            newMax = boundsMax;
            newMin = boundsMax - minSpan + 1;
        }
    }
    return [newMin, newMax];
}

/**
 * Tight viewport over the map content, clipped to the encounter's gridBounds
 * when the content sits inside them (a tight seeded room keeps the viewport
 * inside the room; content wholly outside the bounds wins over stray
 * bounds). Each axis span clamps to 8..30 cells so coordinates stay crisp
 * on Discord. With `centerViewport` (BM-A6) a sub-8 span is padded evenly
 * on both sides instead of the low-anchored expansion (BM-A2 back-compat
 * default). No content at all: the declared bounds ARE the viewport
 * (clamped); absent bounds, anchor at the origin.
 */
function computeGrid(
    state: DiscordBattleMapState,
    centerViewport: boolean,
): DiscordBattleMapGrid {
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
        // audit A1: single-pass min/max — the spread form blows the V8
        // argument-count limit on huge terrain (~125k+ cells).
        minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
        for (const p of points) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
        }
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
    if (maxX - minX + 1 < VIEWPORT_MIN_SPAN) {
        if (centerViewport) {
            [minX, maxX] = centerMinSpan(minX, maxX, VIEWPORT_MIN_SPAN, bounds?.minX, bounds?.maxX);
        } else {
            maxX = minX + VIEWPORT_MIN_SPAN - 1;
        }
    }
    if (maxX - minX + 1 > VIEWPORT_MAX_SPAN) maxX = minX + VIEWPORT_MAX_SPAN - 1;
    if (maxY - minY + 1 < VIEWPORT_MIN_SPAN) {
        if (centerViewport) {
            [minY, maxY] = centerMinSpan(minY, maxY, VIEWPORT_MIN_SPAN, bounds?.minY, bounds?.maxY);
        } else {
            maxY = minY + VIEWPORT_MIN_SPAN - 1;
        }
    }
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

/**
 * BM-A5: semi-transparent overlays, viewport-filtered. `tiles` accepts
 * {x,y} objects or "x,y" strings (the BattleMapOverlaySchema union); an
 * overlay with no tile left inside the viewport is omitted entirely (the
 * props rule). label/kind are omitted when the overlay carries none.
 */
function buildOverlays(
    state: DiscordBattleMapState,
    grid: DiscordBattleMapGrid,
): DiscordBattleMapOverlay[] {
    const overlays: DiscordBattleMapOverlay[] = [];
    for (const overlay of state.overlays ?? []) {
        const tiles: DiscordBattleMapCoord[] = [];
        for (const tile of overlay.tiles) {
            const coord = typeof tile === 'string'
                ? parseCoordPair(tile)
                : { x: Math.trunc(tile.x), y: Math.trunc(tile.y) };
            if (coord && inViewport(coord, grid)) tiles.push(coord);
        }
        if (tiles.length === 0) continue;
        const row: DiscordBattleMapOverlay = {
            id: overlay.id,
            color: overlay.color,
            opacity: overlay.opacity,
            tiles,
        };
        if (overlay.label !== undefined) row.label = overlay.label;
        if (overlay.kind !== undefined) row.kind = overlay.kind;
        overlays.push(row);
    }
    return overlays;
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
export function tokenFaction(p: DiscordBattleMapParticipant): DiscordBattleMapFaction {
    if (p.unitTier === 'boss') return 'boss';
    if (p.isEnemy) return 'enemy';
    if (p.unitTier === 'heroic' || p.unitTier === 'grunt') return 'npc';
    return 'pc';
}

/**
 * The participant holding the turn, if any ('LAIR' is a placeholder). The
 * lookup runs on the VISIBLE set — a concealed ambusher holding the turn
 * never leaks its id (the D1 tracker's own rule).
 */
function resolveActiveTokenId(
    state: DiscordBattleMapState,
    visibleIds: Set<string>,
): string | undefined {
    const id = state.turnOrder?.[state.currentTurnIndex];
    if (!id || id === 'LAIR') return undefined;
    return visibleIds.has(id) ? id : undefined;
}

/**
 * SPOILER SAFETY predicate (RB L818): a concealed enemy never reaches the
 * payload — not tokens, not the legend, not the turn indicator, not the
 * inspector select menu.
 */
function isConcealedEnemy(p: DiscordBattleMapParticipant): boolean {
    return p.isEnemy === true && p.presenceConcealed === true;
}

/**
 * Merge BM-A1 visual overrides over a participant set (override wins per
 * field). Extracted so the BM-A4 inspect path labels the SAME merged set
 * the map renders from (a tokenLabel override disambiguates there too).
 */
function mergeVisualOverrides(
    participants: DiscordBattleMapParticipant[],
    tokenVisuals?: Record<string, DiscordBattleMapTokenVisual>,
): DiscordBattleMapParticipant[] {
    return participants.map((p) => {
        const override = tokenVisuals?.[p.id];
        if (!override) return p;
        const copy: DiscordBattleMapParticipant = { ...p };
        if (override.tokenImageUrl !== undefined) copy.tokenImageUrl = override.tokenImageUrl;
        if (override.tokenColor !== undefined) copy.tokenColor = override.tokenColor;
        if (override.tokenLabel !== undefined) copy.tokenLabel = override.tokenLabel;
        if (override.ownerDiscordId !== undefined) copy.ownerDiscordId = override.ownerDiscordId;
        return copy;
    });
}

/**
 * BM-A4: short labels for EVERY participant — the map's disambiguated labels
 * for visible tokens (the exact payload pipeline), plus base labels
 * (tokenLabel > initials) for concealed tokens, which the map omits but
 * inspect_token resolves by explicit id. Concealed tokens keep their base
 * label so the visible pool's numbering never shifts.
 */
export function computeDiscordShortLabels(
    state: DiscordBattleMapState,
    options: { tokenVisuals?: Record<string, DiscordBattleMapTokenVisual> } = {},
): Map<string, string> {
    const visible = state.participants.filter((p) => !isConcealedEnemy(p));
    const labels = computeShortLabels(mergeVisualOverrides(visible, options.tokenVisuals));
    for (const p of state.participants) {
        if (!labels.has(p.id)) {
            labels.set(p.id, p.tokenLabel?.trim() || initialsOf(p.name));
        }
    }
    return labels;
}

/** BM-A4: cover tier strength for the "best cover on the square" resolution. */
const COVER_STRENGTH: Record<DiscordBattleMapCoverTier, number> = {
    none: 0, low: 1, half: 1, high: 2, three_quarter: 2, full: 3,
};

/** P12.4: legacy 5e cover tiers normalize onto the Lyrian union. */
function normalizeCoverTier(tier: DiscordBattleMapCoverTier): DiscordBattleMapCoverTier {
    if (tier === 'half') return 'low';
    if (tier === 'three_quarter') return 'high';
    return tier;
}

/**
 * BM-A4: the cover a token ENJOYS — the strongest prop cover tier on the
 * token's exact square (legacy half/three_quarter normalize to low/high,
 * the P12.4 union). No props on the square: 'none'.
 */
export function resolveDiscordCover(
    state: DiscordBattleMapState,
    x: number,
    y: number,
): DiscordBattleMapCoverTier {
    let best: DiscordBattleMapCoverTier = 'none';
    let bestStrength = 0;
    for (const prop of state.props ?? []) {
        const coord = parseCoordPair(prop.position);
        if (!coord || coord.x !== x || coord.y !== y) continue;
        const tier = prop.cover ?? 'none';
        const strength = COVER_STRENGTH[tier] ?? 0;
        if (strength > bestStrength) {
            bestStrength = strength;
            best = normalizeCoverTier(tier);
        }
    }
    return best;
}

/** BM-A4 / Lyrian: unassessed hidden tokens expose the band; assessed tokens show ~HP%; visible ones exact hp/maxHp. */
function healthText(token: DiscordBattleMapToken): string {
    if (token.healthBand !== undefined) return token.healthBand;
    if (token.hp === undefined && token.hpPercent !== undefined) return `~${token.hpPercent}% HP`;
    return `${token.hp ?? 0}/${token.maxHp ?? 0} HP`;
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
                    `${healthText(token)} · ${token.sizeSquares}×${token.sizeSquares}` +
                    `${token.isDowned ? ' · DOWNED' : ''}${conditions}`,
            );
        } else {
            lines.push(`\`${token.shortLabel}\` ${token.name} — ${healthText(token)}`);
        }
    }
    if (tokens.length === 0) lines.push('_No visible combatants._');
    return lines.join('\n');
}

const BATTLEMAP_BUTTON_META: Record<
    (typeof DISCORD_BATTLEMAP_ACTIONS)[number],
    { label: string; emoji: string }
> = {
    refresh: { label: 'Refresh', emoji: '🔄' },
    legend: { label: 'Legend', emoji: '📋' },
};

const BATTLEMAP_INSPECT_PLACEHOLDER = 'Inspect a token…';
/** Discord select-option label cap. */
const SELECT_OPTION_LABEL_MAX = 100;

function buildComponents(
    encounterId: string,
    tokens: DiscordBattleMapToken[],
): DiscordBattleMapActionRow[] {
    // BM-A4 row 0: the token-inspector string select — up to 25 VISIBLE
    // tokens (concealed enemies are already out of `tokens`), each option
    // valued with the token id so the interaction resolves it. The health
    // slot follows hideNpcInfo: hidden tokens show the band, never exact HP.
    const options = tokens.slice(0, DISCORD_COMPONENT_LIMITS.selectOptions).map((token) => ({
        label: clamp(
            `${token.shortLabel} — ${token.name} (${token.x},${token.y} · ${healthText(token)})`,
            SELECT_OPTION_LABEL_MAX,
        ),
        value: token.id,
    }));
    const inspectorRow: DiscordBattleMapActionRow = {
        type: 1,
        components: [{
            type: 3,
            custom_id: encodeBattleMapCustomId(encounterId, DISCORD_BATTLEMAP_INSPECT_ACTION),
            placeholder: BATTLEMAP_INSPECT_PLACEHOLDER,
            min_values: 1,
            max_values: 1,
            options,
        }],
    };
    // Row 1: the two map buttons (BM-A5 dropped the regen button).
    const components: DiscordBattleMapButton[] = DISCORD_BATTLEMAP_ACTIONS.map((action) => ({
        type: 2,
        style: 2,
        label: BATTLEMAP_BUTTON_META[action].label,
        emoji: { name: BATTLEMAP_BUTTON_META[action].emoji },
        custom_id: encodeBattleMapCustomId(encounterId, action),
    }));
    // B1: zero visible tokens -> the inspector's options would be empty and
    // the consumer mirror pins options min(1) (rejecting the whole payload),
    // so the button row stands alone.
    if (tokens.length === 0) return [{ type: 1, components }];
    return [inspectorRow, { type: 1, components }];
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
 * rows before label computation, so a tokenLabel override disambiguates;
 * `options.hideNpcInfo` swaps exact NPC/enemy HP for qualitative health
 * bands (BM-A4 — the player-facing views default it ON);
 * `options.centerViewport` centers sub-8 content in the viewport instead
 * of pinning it top-left (BM-A6 — the player-facing views pass true).
 */
export function buildDiscordBattleMapPayload(
    state: DiscordBattleMapState,
    options: DiscordBattleMapOptions = {},
): DiscordBattleMapPayload {
    const encounterId = options.encounterId ?? '';
    const status: DiscordBattleMapStatus = options.status ?? 'active';
    const showLegend = options.showLegend ?? false;
    // BM-A4: the pure builder defaults false (BM-A2 back-compat); the
    // player-facing combat_map views pass hideNpcInfo: true by default.
    const hideNpcInfo = options.hideNpcInfo ?? false;
    // BM-A6: the pure builder defaults false (BM-A2 back-compat); the
    // player-facing combat_map views pass centerViewport: true.
    const centerViewport = options.centerViewport ?? false;

    // SPOILER SAFETY: concealed enemies (Presence Concealment, RB L818)
    // never reach the payload — not the tokens array (the PNG source), not
    // the legend, not the turn indicator, not the inspector select menu.
    const visible = state.participants.filter((p) => !isConcealedEnemy(p));
    const visibleIds = new Set(visible.map((p) => p.id));
    const activeTokenId = resolveActiveTokenId(state, visibleIds);
    const grid = computeGrid(state, centerViewport);
    const background = buildBackground(state);
    // Merge BM-A1 visual overrides BEFORE label computation so a
    // tokenLabel override disambiguates like an explicit token label.
    const merged = mergeVisualOverrides(visible, options.tokenVisuals);

    const labels = computeShortLabels(merged);
    const tokens: DiscordBattleMapToken[] = merged.map((p) => {
        const hp = p.hp;
        const maxHp = p.maxHp;
        const faction = tokenFaction(p);
        const sizeSquares = SIZE_SQUARES[p.size ?? 'medium'];
        const token: DiscordBattleMapToken = {
            id: p.id,
            name: p.name,
            shortLabel: labels.get(p.id) ?? '??',
            faction,
            x: p.position?.x ?? 0,
            y: p.position?.y ?? 0,
            sizeSquares,
            // BM-A6: exact cell-space footprint centers — consumers place a
            // token with pixelCenter = margin + (center - grid.min) * cellPx.
            centerX: (p.position?.x ?? 0) + sizeSquares / 2,
            centerY: (p.position?.y ?? 0) + sizeSquares / 2,
            // BM-A4 + Lyrian v0.13.3: hidden NPCs/enemies expose the qualitative
            // band until assessed; once an assessment ability unlocks HP%, expose
            // `hpRatio` + `hpPercent` (health bar enabled, raw HP still hidden).
            // PCs and `revealStats` tokens keep full exact numbers.
            ...(hideNpcInfo && faction !== 'pc' && p.revealStats !== true
                ? (p.assessedInfo?.hp === true
                    ? {
                        hpRatio: computeResourceRatio(hp, maxHp),
                        hpPercent: computeResourcePercent(hp, maxHp),
                    }
                    : { healthBand: computeHealthBand(hp, maxHp) })
                : { hp, maxHp, hpRatio: computeResourceRatio(hp, maxHp) }),
            isDowned: hp <= 0,
            isActiveTurn: p.id === activeTokenId,
            conditions: (p.conditions ?? []).map((condition) => condition.type),
        };
        // BM-A4: elevation badge source — position.z when non-zero.
        if (p.position?.z) token.elevationFt = p.position.z;
        if (p.tokenImageUrl !== undefined) token.tokenImageUrl = p.tokenImageUrl;
        if (p.ownerDiscordId !== undefined) token.ownerDiscordId = p.ownerDiscordId;
        if (p.tokenColor !== undefined) token.tokenColor = p.tokenColor;
        return token;
    });

    const terrain = buildTerrain(state, grid);
    const props = buildProps(state, grid);
    // BM-A5: viewport-filtered semi-transparent overlays.
    const overlays = buildOverlays(state, grid);

    // BM-A5: the visible token IDs in initiative order for the consumer's
    // mini-token turn strip — the LAIR placeholder and concealed enemies
    // drop out via the visible-set membership check (LAIR is never a
    // participant id), array order preserved.
    const visibleTurnOrder = (state.turnOrder ?? []).filter((id) => visibleIds.has(id));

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

    // Chunk P6: unique custom_ids across BOTH rows (the inspector select +
    // the Refresh/Legend buttons) — a collision would be a Discord 400 50035
    // at post time; fail here with the offender named.
    const components = buildComponents(encounterId, tokens);
    assertUniqueDiscordCustomIds(components);

    const payload: DiscordBattleMapPayload = {
        version: 3,
        encounterId,
        round: state.round,
        status,
        grid,
        background,
        terrain,
        props,
        overlays,
        tokens,
        // BM-A6: the sizing/placement contract. fillRatio 0.86 = 1 - 2 *
        // 0.07 (TomoriBot's pad per side) — a clean grid margin.
        tokenLayout: {
            anchor: 'top_left',
            align: 'center',
            fitToCell: true,
            fillRatio: 0.86,
            viewportCentered: centerViewport,
        },
        embed,
        components,
    };
    if (activeTokenId !== undefined) payload.activeTokenId = activeTokenId;
    if (visibleTurnOrder.length > 0) payload.turnOrder = visibleTurnOrder;
    return payload;
}