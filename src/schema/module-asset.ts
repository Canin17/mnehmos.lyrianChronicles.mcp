/**
 * MODULE ASSET MANIFEST SCHEMAS (Chunk M1)
 *
 * Typed manifest for premade-module visual assets: handouts, battle maps,
 * scene art, and tokens. The hard safety invariant for the hosted Discord
 * product: every asset carries an `audience`, and `gm_only` assets (labeled
 * GM maps, secret reveals) are NEVER posted to the player chat. Only `player`
 * assets are posted — each with a `triggerHint` (when to show it) and a
 * `contextForLlm` (concise description of what the asset depicts, so the LLM
 * understands the image before showing it).
 *
 * Binaries stay out of git: `source` points at a path under the configured
 * LYRIAN_ASSETS_DIR (default <repo>/assets/, gitignored) or a hosted URL
 * (Lyrian website / Discord-server CDN); text-only handouts omit it.
 * Full inventory + audience policy: docs/module-assets-inventory.md.
 */

import { z } from 'zod';

// ============================================================================
// ENUMS
// ============================================================================

/**
 * Asset class.
 * - `handout`    — player-facing prop (text or image): letters, journals, menus, quotes
 * - `battle_map` — tactical map (unlabeled = player-safe; labeled/dm = gm_only)
 * - `scene_art`  — illustrative scene image
 * - `token`      — monster/NPC token art (public monster images)
 */
export const ModuleAssetKindSchema = z.enum(['handout', 'battle_map', 'scene_art', 'token']);
export type ModuleAssetKind = z.infer<typeof ModuleAssetKindSchema>;

/**
 * Hard invariant: `player` assets may be posted to the player Discord chat;
 * `gm_only` assets (labeled GM maps, secret reveals) never are.
 */
export const ModuleAssetAudienceSchema = z.enum(['player', 'gm_only']);
export type ModuleAssetAudience = z.infer<typeof ModuleAssetAudienceSchema>;

// ============================================================================
// ASSET
// ============================================================================

export const ModuleAssetSchema = z.object({
    id: z.string().min(1)
        .describe('Stable asset id, unique within the manifest (kebab-case recommended)'),
    module: z.string().min(1)
        .describe('Premade slug that ships the asset: fort-caen | a-grave-mistake | skywrecked-heist | the-web-of-lies'),
    name: z.string().min(1)
        .describe('Asset name as printed in the module (typos preserved, per conversion-notes policy)'),
    kind: ModuleAssetKindSchema,
    audience: ModuleAssetAudienceSchema,
    source: z.string().optional()
        .describe('Where the binary lives when supplied: a path under LYRIAN_ASSETS_DIR (default <repo>/assets/, gitignored) or a hosted URL; omit for text-only handouts'),
    triggerHint: z.string().optional()
        .describe('When to show the asset (required when audience is player)'),
    contextForLlm: z.string().optional()
        .describe('Concise description of what the asset depicts, for the LLM before showing it (required when audience is player)'),
    notes: z.string().optional()
        .describe('Free-form provenance / ambiguity notes')
}).superRefine((asset, ctx) => {
    // Player-facing assets are the ones posted to chat — the LLM must know
    // WHEN to show them and WHAT they depict. gm_only assets never post, so
    // the hints are optional there.
    if (asset.audience !== 'player') return;
    if (!asset.triggerHint || !asset.triggerHint.trim()) {
        ctx.addIssue({
            code: 'custom',
            path: ['triggerHint'],
            message: 'Player-facing assets require a triggerHint (when to show it)'
        });
    }
    if (!asset.contextForLlm || !asset.contextForLlm.trim()) {
        ctx.addIssue({
            code: 'custom',
            path: ['contextForLlm'],
            message: 'Player-facing assets require a contextForLlm (what the asset depicts)'
        });
    }
});
export type ModuleAsset = z.infer<typeof ModuleAssetSchema>;
