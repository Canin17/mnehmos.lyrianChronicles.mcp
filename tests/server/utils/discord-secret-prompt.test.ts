/**
 * Chunk D2 — pure Discord secret prompt payload builder: contract tests.
 * Covers customId round-trip (colon-bearing scene ids + the 100-char cap),
 * the SEALED teaser card (amber, label + teaser ONLY — never the exact
 * contents — with the 🔓 Open / Inspect button), the OPENED card (green,
 * exact contents clamped to the Discord embed limits, no button), contents
 * formatting (string verbatim / JSON round-trip / missing-contents
 * fallback), the 256/4096 clamps, build-time RangeError on overflowing
 * ids, and payload purity.
 */
import { describe, it, expect } from 'vitest';
import {
    buildDiscordSecretPrompt,
    encodeSecretCustomId,
    parseSecretCustomId,
    DISCORD_SECRET_CUSTOM_ID_PREFIX,
    DISCORD_SECRET_OPEN_ACTION,
    DISCORD_SECRET_COLORS,
    type DiscordSecretPromptInput,
    type DiscordSecretPromptPayload,
} from '../../../src/server/utils/discord-secret-prompt.js';
import { assertUniqueDiscordCustomIds } from '../../../src/server/utils/discord-components.js';

const SEALED_INPUT: DiscordSecretPromptInput = {
    sceneId: 'scene-1',
    secretId: 'chest-a',
    label: 'Sealed chest',
    teaser: 'Dust, rumors, and a stuck lid.',
    contents: { items: ['rope'], clim: 25 },
    revealed: false,
};

function sealedCard(overrides: Partial<DiscordSecretPromptInput> = {}): DiscordSecretPromptPayload {
    return buildDiscordSecretPrompt({ ...SEALED_INPUT, ...overrides });
}

// ============================================================================
// CUSTOM ID
// ============================================================================

describe('Chunk D2: secret customId', () => {
    it('encodes lyrian_secret customIds and round-trips them', () => {
        expect(DISCORD_SECRET_CUSTOM_ID_PREFIX).toBe('lyrian_secret');
        expect(DISCORD_SECRET_OPEN_ACTION).toBe('open');
        const id = encodeSecretCustomId('scene-1', 'chest-a');
        expect(id).toBe('lyrian_secret:scene-1:chest-a:open');
        expect(parseSecretCustomId(id)).toEqual({ sceneId: 'scene-1', secretId: 'chest-a' });
    });

    it('round-trips colon-bearing scene ids (tail-based parse)', () => {
        const id = encodeSecretCustomId('scene:alpha:beta', 'chest');
        expect(id).toBe('lyrian_secret:scene:alpha:beta:chest:open');
        expect(parseSecretCustomId(id)).toEqual({ sceneId: 'scene:alpha:beta', secretId: 'chest' });
    });

    it('documents the greedy-middle limit: a colon-bearing secretId shifts into sceneId', () => {
        // shortcut: secretId is the segment immediately before the action;
        // a colon-bearing secretId is absorbed into sceneId (the sheet's
        // greedy-middle trade). Scene ids are UUIDs/slugs in practice.
        const id = encodeSecretCustomId('scene', 'chest:gold');
        expect(parseSecretCustomId(id)).toEqual({ sceneId: 'scene:chest', secretId: 'gold' });
    });

    it('enforces the 100-char customId cap (ids totaling 80 fit, 81 throws)', () => {
        // 'lyrian_secret:' (14) + 40 + ':' (1) + 40 + ':' (1) + 'open' (4) = exactly 100.
        expect(encodeSecretCustomId('x'.repeat(40), 'y'.repeat(40))).toHaveLength(100);
        expect(() => encodeSecretCustomId('x'.repeat(40), 'y'.repeat(41))).toThrow(RangeError);
    });

    it('names the true budget (80) in the RangeError message (audit A4)', () => {
        // Fixed overhead is the prefix (13) + THREE separator colons + the
        // action (4) = 20 chars, so sceneId + secretId may total at most 80
        // — the doc comment always said so; the code computed 19 and
        // advertised 81 (born wrong at 7c11723, message-only defect).
        expect(() => encodeSecretCustomId('x'.repeat(40), 'y'.repeat(41)))
            .toThrow(/at most 80 chars/);
    });

    it('parses malformed customIds to null', () => {
        expect(parseSecretCustomId('lyrian_secret:scene')).toBeNull();
        expect(parseSecretCustomId('lyrian_secret:scene:chest')).toBeNull();
        expect(parseSecretCustomId('lyrian_secret::chest:open')).toBeNull();
        expect(parseSecretCustomId('lyrian_secret:scene::open')).toBeNull();
        expect(parseSecretCustomId('lyrian_secret:scene:chest:close')).toBeNull();
        expect(parseSecretCustomId('lyrian_sheet:scene:chest:open')).toBeNull();
    });
});

// ============================================================================
// SEALED TEASER CARD
// ============================================================================

describe('Chunk D2: sealed teaser card', () => {
    it('is version-1, amber, and carries label + teaser — NEVER the exact contents', () => {
        const payload = sealedCard();
        expect(payload.version).toBe(1);
        expect(payload.sceneId).toBe('scene-1');
        expect(payload.secretId).toBe('chest-a');
        expect(payload.revealed).toBe(false);
        expect(payload.label).toBe('Sealed chest');
        expect(payload.teaser).toBe('Dust, rumors, and a stuck lid.');
        // SPOILER SAFETY: the exact contents reach nowhere — not the
        // payload fields, not the embed, not the serialized payload.
        expect(payload.contents).toBeUndefined();
        expect(JSON.stringify(payload)).not.toContain('rope');
        expect(JSON.stringify(payload)).not.toContain('clim');
        expect(payload.embed.color).toBe(DISCORD_SECRET_COLORS.sealed);
        expect(payload.embed.title).toContain('Sealed chest');
        expect(payload.embed.description).toBe('Dust, rumors, and a stuck lid.');
        expect(payload.embed.footer.text).toContain('scene secret');
    });

    it('renders ONE 🔓 Open / Inspect button (primary) with the stateless customId', () => {
        const payload = sealedCard();
        expect(() => assertUniqueDiscordCustomIds(payload.components)).not.toThrow();
        expect(payload.components).toHaveLength(1);
        const buttons = payload.components[0].components;
        expect(buttons).toHaveLength(1);
        expect(buttons[0].type).toBe(2);
        expect(buttons[0].style).toBe(1);
        expect(buttons[0].label).toBe('Open / Inspect');
        expect(buttons[0].emoji?.name).toBe('🔓');
        expect(buttons[0].custom_id).toBe('lyrian_secret:scene-1:chest-a:open');
    });

    it('falls back to a generic teaser when the entry carries none', () => {
        const payload = sealedCard({ teaser: undefined });
        expect(payload.teaser).toContain('Open / Inspect');
        expect(payload.embed.description).toBe(payload.teaser);
    });
});

// ============================================================================
// OPENED CARD
// ============================================================================

describe('Chunk D2: opened card', () => {
    it('is green, carries the exact formatted contents, and has NO button', () => {
        const payload = sealedCard({ revealed: true });
        expect(payload.revealed).toBe(true);
        expect(payload.label).toBe('Sealed chest');
        expect(payload.teaser).toBeUndefined();
        expect(payload.contents).toBeDefined();
        expect(JSON.parse(payload.contents!)).toEqual({ items: ['rope'], clim: 25 });
        expect(payload.embed.color).toBe(DISCORD_SECRET_COLORS.opened);
        expect(payload.embed.title).toContain('Sealed chest');
        expect(payload.embed.description).toContain('rope');
        expect(payload.components).toHaveLength(0);
    });

    it('renders string contents verbatim', () => {
        const payload = sealedCard({ contents: 'A signed letter.', revealed: true });
        expect(payload.contents).toBe('A signed letter.');
    });

    it('falls back when the entry has no contents recorded', () => {
        const payload = buildDiscordSecretPrompt({
            sceneId: 'scene-1', secretId: 'chest-a', label: 'Sealed chest', revealed: true
        });
        expect(payload.contents).toBe('_No contents recorded._');
    });
});

// ============================================================================
// CLAMPS + LIMITS
// ============================================================================

describe('Chunk D2: Discord clamps + limits', () => {
    it('clamps the description to 4096 and the title to 256', () => {
        const fat = sealedCard({ contents: 'z'.repeat(5000), revealed: true });
        expect(fat.embed.description.length).toBeLessThanOrEqual(4096);
        expect(fat.embed.description.endsWith('…')).toBe(true);
        const fatLabel = sealedCard({ label: 'q'.repeat(300) });
        expect(fatLabel.embed.title.length).toBeLessThanOrEqual(256);
        expect(fatLabel.embed.title.endsWith('…')).toBe(true);
    });

    it('throws RangeError at build time when the ids overflow the customId cap', () => {
        expect(() => sealedCard({ sceneId: 'x'.repeat(60), secretId: 'y'.repeat(30) })).toThrow(RangeError);
    });
});

// ============================================================================
// PURITY
// ============================================================================

describe('Chunk D2: payload meta + purity', () => {
    it('is a deterministic function of the input and never mutates it', () => {
        const first = sealedCard();
        const second = sealedCard();
        expect(JSON.stringify(second)).toBe(JSON.stringify(first));
        expect(SEALED_INPUT).toEqual({
            sceneId: 'scene-1',
            secretId: 'chest-a',
            label: 'Sealed chest',
            teaser: 'Dust, rumors, and a stuck lid.',
            contents: { items: ['rope'], clim: 25 },
            revealed: false,
        });
        const openedFirst = sealedCard({ revealed: true });
        const openedSecond = sealedCard({ revealed: true });
        expect(JSON.stringify(openedSecond)).toBe(JSON.stringify(openedFirst));
    });
});
