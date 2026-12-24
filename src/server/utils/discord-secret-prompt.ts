/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD SECRET PROMPT PAYLOAD BUILDER (Chunk D2)
 *
 * Pure, SDK-free, DB-free builder that turns ONE scene sealed entry
 * (engineState.sealed[] entry or a conventional spoiler key) into a
 * structured DiscordSecretPromptPayload (`version: 1`): the interactive
 * chest / secret teaser card for Discord. The handler wiring landed on
 * `scene_manage` (`prompt_secret` action, SCENE_SECRET_JSON block).
 *
 * Approved design decisions:
 * - SPOILER SAFETY: the SEALED card carries the entry's `label` and the
 *   spoiler-free `teaser` ONLY — the exact `contents` never appear in the
 *   embed, the payload, or the handler's LLM-safe summary. The handler
 *   (not this module) enforces the summary side.
 * - STATE: `revealed` (engineState.disclosure.revealedSecrets includes the
 *   secret id) flips the card: amber sealed teaser + ONE 🔓 Open / Inspect
 *   button (PRIMARY, style 1) -> green opened card (label + exact contents
 *   clamped to the Discord embed limits) and NO button (nothing left to
 *   unlock).
 * - EMBED CLAMPS (docs.discord.com embed limits): title 256, description
 *   4096, footer 2048.
 * - Statelessness: customId `lyrian_secret:<sceneId>:<secretId>:open` with
 *   a tail-based parse (colon-bearing ids round-trip, the same trick as
 *   parseTrackerCustomId / parseBattleMapCustomId / parseSheetCustomId).
 *   An empty sceneId or secretId is degenerate but legal at encode time;
 *   the parse returns null for it.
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

export const DISCORD_SECRET_CUSTOM_ID_PREFIX = 'lyrian_secret';

/** The single secret-card BUTTON action: open / inspect the sealed entry. */
export const DISCORD_SECRET_OPEN_ACTION = 'open';

export interface DiscordSecretCustomId {
    sceneId: string;
    secretId: string;
}

/**
 * Encode `lyrian_secret:<sceneId>:<secretId>:open`. Throws RangeError when
 * the result would exceed Discord's 100-char customId limit (trust-boundary
 * validation — the interaction handler round-trips through
 * parseSecretCustomId). The fixed overhead ('lyrian_secret:' + the two
 * separator colons + 'open') is 20 chars, so sceneId + secretId may total
 * at most 80 chars.
 */
export function encodeSecretCustomId(sceneId: string, secretId: string): string {
    const id = `${DISCORD_SECRET_CUSTOM_ID_PREFIX}:${sceneId}:${secretId}:${DISCORD_SECRET_OPEN_ACTION}`;
    if (id.length > DISCORD_COMPONENT_LIMITS.customId) {
        // Audit A4: THREE separator colons (prefix:scene:secret:action), not
        // two — overhead is 20, budget 80 (the doc comment above always said
        // so; the code contradicted it).
        const overhead = DISCORD_SECRET_CUSTOM_ID_PREFIX.length + 3 + DISCORD_SECRET_OPEN_ACTION.length;
        const budget = DISCORD_COMPONENT_LIMITS.customId - overhead;
        throw new RangeError(
            `Scene secret customId would be ${id.length} chars (limit ${DISCORD_COMPONENT_LIMITS.customId}); ` +
                `sceneId + secretId must total at most ${budget} chars for action "${DISCORD_SECRET_OPEN_ACTION}"`,
        );
    }
    return id;
}

/**
 * Parse a secret customId back to its parts; null on any malformed shape.
 * The action is read from the END of the split and the secretId is the
 * segment immediately before it; the sceneId absorbs everything in between
 * — so colon-bearing SCENE ids round-trip (the same greedy-middle trick as
 * parseSheetCustomId). An empty sceneId or secretId parses back to null.
 */
export function parseSecretCustomId(customId: string): DiscordSecretCustomId | null {
    const parts = customId.split(':');
    if (parts.length < 4) return null;
    if (parts[0] !== DISCORD_SECRET_CUSTOM_ID_PREFIX) return null;
    const action = parts.at(-1);
    if (action !== DISCORD_SECRET_OPEN_ACTION) return null;
    const secretId = parts.at(-2);
    const sceneId = parts.slice(1, -2).join(':');
    if (!sceneId || !secretId) return null;
    return { sceneId, secretId };
}

// ============================================================================
// LIMITS + COLORS
// ============================================================================

export const DISCORD_SECRET_COLORS = {
    /** Sealed (not yet revealed) — amber (house hurt/paused color). */
    sealed: 0xfab21e,
    /** Opened (revealed) — Discord green (house live color). */
    opened: 0x57f287,
} as const;

/** Embed string caps (docs.discord.com embed limits). */
const EMBED_TITLE_MAX = 256;
const EMBED_DESCRIPTION_MAX = 4096;
const EMBED_FOOTER_MAX = 2048;

const SECRET_FOOTER_STAMP = 'Lyrian Chronicles v0.13.3 · scene secret';

function clamp(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ============================================================================
// INPUT / OUTPUT CONTRACTS
// ============================================================================

export interface DiscordSecretPromptInput {
    sceneId: string;
    secretId: string;
    /** Sealed entry label (authored sealed[].label; conventional keys use the key). */
    label: string;
    /** Spoiler-free teaser (authored sealed[].teaser; conventional keys get the sealed stub). */
    teaser?: string;
    /** Exact hidden contents — rendered ONLY on the revealed card. */
    contents?: unknown;
    /** True when engineState.disclosure.revealedSecrets already includes the secretId. */
    revealed: boolean;
}

export interface DiscordSecretPromptEmbed {
    title: string;
    description: string;
    color: number;
    footer: { text: string };
}

export interface DiscordSecretButton {
    /** ComponentType.BUTTON. */
    type: 2;
    /** ButtonStyle — Open / Inspect is PRIMARY (1). */
    style: 1;
    label: string;
    emoji?: { name: string };
    custom_id: string;
}

export interface DiscordSecretActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: DiscordSecretButton[];
}

export interface DiscordSecretPromptPayload {
    /**
     * Payload contract version — bump when the shape changes.
     * 1 = Chunk D2: secret prompt card v1.
     */
    version: 1;
    sceneId: string;
    secretId: string;
    revealed: boolean;
    label: string;
    /** Spoiler-free teaser — present ONLY when NOT revealed. */
    teaser?: string;
    /** Formatted exact contents — present ONLY when revealed. */
    contents?: string;
    embed: DiscordSecretPromptEmbed;
    /** ONE action row with the 🔓 Open / Inspect button — EMPTY when revealed. */
    components: DiscordSecretActionRow[];
}

// ============================================================================
// INTERNAL BUILDERS
// ============================================================================

/**
 * The exact contents as Discord-safe text: strings render verbatim, scalars
 * as-is, structured payloads as indented JSON. The 4096-char description
 * clamp is the outer bound.
 */
function formatSecretContents(contents: unknown): string {
    if (contents === undefined || contents === null) return '_No contents recorded._';
    if (typeof contents === 'string') return contents;
    if (typeof contents === 'number' || typeof contents === 'boolean' || typeof contents === 'bigint') {
        return String(contents);
    }
    return JSON.stringify(contents, null, 2);
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build the Discord secret prompt card for one sealed entry. Pure: the
 * result is a deterministic function of the input — no clock, no RNG, no
 * DB, no I/O, and the input is never mutated. SEALED (revealed: false)
 * renders the amber teaser card with the 🔓 Open / Inspect button;
 * revealed: true renders the green opened card with the exact contents and
 * NO button.
 */
export function buildDiscordSecretPrompt(input: DiscordSecretPromptInput): DiscordSecretPromptPayload {
    const { sceneId, secretId, label, revealed } = input;

    if (revealed) {
        const contents = formatSecretContents(input.contents);
        const embed: DiscordSecretPromptEmbed = {
            title: clamp(`🔓 ${label}`, EMBED_TITLE_MAX),
            description: clamp(contents, EMBED_DESCRIPTION_MAX),
            color: DISCORD_SECRET_COLORS.opened,
            footer: { text: clamp(`${SECRET_FOOTER_STAMP} · opened`, EMBED_FOOTER_MAX) },
        };
        return {
            version: 1,
            sceneId,
            secretId,
            revealed: true,
            label,
            contents,
            embed,
            // No Open button on the opened card — nothing left to unlock.
            components: [],
        };
    }

    const teaser = input.teaser?.trim()
        || 'Sealed entry — press the Open / Inspect button to reveal its contents.';
    const embed: DiscordSecretPromptEmbed = {
        title: clamp(`🔒 ${label}`, EMBED_TITLE_MAX),
        description: clamp(teaser, EMBED_DESCRIPTION_MAX),
        color: DISCORD_SECRET_COLORS.sealed,
        footer: { text: clamp(`${SECRET_FOOTER_STAMP} · sealed`, EMBED_FOOTER_MAX) },
    };
    const components: DiscordSecretActionRow[] = [{
        type: 1,
        components: [{
            type: 2,
            style: 1,
            label: 'Open / Inspect',
            emoji: { name: '🔓' },
            custom_id: encodeSecretCustomId(sceneId, secretId),
        }],
    }];
    // Chunk P6: unique custom_ids across the row — a collision would be a
    // Discord 400 50035 at post time; fail here with the offender named.
    assertUniqueDiscordCustomIds(components);
    return {
        version: 1,
        sceneId,
        secretId,
        revealed: false,
        label,
        teaser,
        embed,
        components,
    };
}
