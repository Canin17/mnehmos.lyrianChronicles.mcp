/**
 * scene_manage — DM-committed shared narrative state.
 *
 * The DM is the System; the System is the DM. set_scene commits the current
 * narrative frame to the engine. Every agent invocation auto-pulls the
 * latest scene the character is a participant in — so every party-mate
 * reads the same narration, the same engine state, the same NPC list.
 * Zero drift on shared facts. Agents contribute only their character's
 * INTENT; the DM (this tool) authors the world.
 *
 * Actions:
 *   set      — commit a new scene (DM "GM screen" voice); marks it revealed
 *   list     — recent scenes for a world (spoiler-safe by default)
 *   get      — fetch one by id (raw)
 *   current  — the participant's latest REVEALED scene (disclosed view:
 *              sealed loot/chests/rewards as teaser stubs until reveal_secret)
 *   outline  — 1-line roadmap for every scene in a world (Turn-0 safe)
 *   reveal_scene   — mark a scene revealed/entered; returns its full payload
 *   reveal_secret   — reveal a named sealed entry (chest/loot/reward/trap)
 *   prompt_secret  — Discord teaser card for a sealed entry (SCENE_SECRET_JSON;
 *                    amber teaser + 🔓 Open button until reveal_secret fires)
 *   list_assets    — spoiler-safe module asset listing for a scene/world
 *                    (context/trigger metadata; gm_only media never postable)
 *   show_asset     — post the player-safe discordAsset payload for an asset
 *                    (gm_only refused; missing media → missingMedia notice)
 *   list_modules   — the 4 premade modules (id, title, partyHint, sceneCount)
 *   seed_module    — seed a premade into the ACTIVE campaign DB (idempotent);
 *                    returns the disclosed Scene 1 + a spoiler-free outline
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import type { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import {
    SceneRepository,
    buildSceneView,
    sceneRoadmapRow,
    getDisclosure,
    sealedEntryIds,
    findSealedEntry,
    type Scene
} from '../../storage/repos/scene.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { ModuleAssetSchema, ModuleAssetKindSchema, type ModuleAsset } from '../../schema/module-asset.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { RichFormatter } from '../utils/formatter.js';
import { buildDiscordSecretPrompt } from '../utils/discord-secret-prompt.js';
import { seedFortCaenIntoDb } from '../../../scripts/seed-fort-caen.js';
import { seedAGraveMistakeIntoDb } from '../../../scripts/seed-a-grave-mistake.js';
import { seedSkywreckedHeistIntoDb } from '../../../scripts/seed-skywrecked-heist.js';
import { seedTheWebOfLiesIntoDb } from '../../../scripts/seed-the-web-of-lies.js';

const ACTIONS = ['set', 'list', 'get', 'current', 'outline', 'reveal_scene', 'reveal_secret', 'prompt_secret', 'list_assets', 'show_asset', 'list_modules', 'seed_module'] as const;
type SceneAction = typeof ACTIONS[number];

function ensureDb() {
    return getDb();
}

const SetSchema = z.object({
    action: z.literal('set'),
    worldId: z.string().describe('World/campaign ID'),
    title: z.string().optional().describe('Short scene title (e.g., "What the Hour Can Honestly Hold")'),
    whenLabel: z.string().optional().describe('In-world time label (e.g., "PD 606 · Day 1 · 00:15")'),
    placeLabel: z.string().optional().describe('In-world place label (e.g., "Vocation House Inner Chamber, Sebastopyr")'),
    narration: z.string().min(1).describe('DM-authored prose for the scene — the shared world state every participant sees'),
    engineState: z.record(z.string(), z.any()).optional().describe('Engine-tracked meters / hazards / flags for this moment (e.g., vas_halidani: "6412/15468", brass_nail_line: "nominal"). Free-form key/value.'),
    participants: z.array(z.string()).min(1).describe('Character IDs at the table for this scene — only these characters\' agents will see this scene on invoke'),
    previousSceneId: z.string().optional().describe('Optional back-pointer to the prior scene (for transcript / linked-list ordering)'),
    sceneId: z.string().optional().describe('Optional explicit scene ID (default: auto-generated UUID)')
});

const ListSchema = z.object({
    action: z.literal('list'),
    worldId: z.string().describe('World/campaign ID'),
    limit: z.number().int().min(1).max(100).optional().default(20),
    includeSpoilers: z.boolean().optional().describe('Admin/debug: return raw scene rows instead of spoiler-safe summaries')
});

const GetSchema = z.object({
    action: z.literal('get'),
    sceneId: z.string().describe('Scene ID'),
    includeSpoilers: z.boolean().optional().describe('Admin/debug: return raw scene row even when unrevealed')
});

const CurrentSchema = z.object({
    action: z.literal('current'),
    worldId: z.string(),
    characterId: z.string().describe('Character whose latest participating scene to fetch')
});

const OutlineSchema = z.object({
    action: z.literal('outline'),
    worldId: z.string().describe('World/campaign ID')
});

const RevealSceneSchema = z.object({
    action: z.literal('reveal_scene'),
    sceneId: z.string().describe('Scene the party has entered/reached')
});

const RevealSecretSchema = z.object({
    action: z.literal('reveal_secret'),
    sceneId: z.string().describe('Scene carrying the sealed entry'),
    secretId: z.string().describe('Sealed entry id (engineState.sealed[].id) or conventional key (combat/rewards/loot/dmNotes/...)')
});

// ═══════════════════════════════════════════════════════════════════════════
// CHUNK D2 — INTERACTIVE SECRET PROMPT (DISCORD TEASER CARD)
// ═══════════════════════════════════════════════════════════════════════════

const PromptSecretSchema = z.object({
    action: z.literal('prompt_secret'),
    sceneId: z.string().describe('Scene carrying the sealed entry'),
    secretId: z.string().describe('Sealed entry id (engineState.sealed[].id) or conventional key (combat/rewards/loot/dmNotes/...)')
});

const ListAssetsSchema = z.object({
    action: z.literal('list_assets'),
    sceneId: z.string().optional().describe('Scene to list assets for'),
    worldId: z.string().optional().describe('List assets across revealed scenes in the world (used when sceneId is omitted)'),
    includeUnrevealed: z.boolean().optional().default(false).describe('Admin/debug: include assets from unrevealed scenes')
});

const ShowAssetSchema = z.object({
    action: z.literal('show_asset'),
    sceneId: z.string().describe('Scene carrying the asset'),
    assetId: z.string().describe('Asset id (engineState.assets[].id)')
});

// MODULE ASSETS (Chunk M2) — spoiler-safe listing + player-safe posting.
//
// Assets ride the scene's engineState.assets, validated against M1's
// ModuleAssetSchema. list_assets exposes context/trigger metadata with
// hasMedia booleans — raw media references never surface, so a gm_only
// URL sitting in the output is never one copy-paste from the player chat.
// show_asset is the ONLY path that returns a media reference, and it
// hard-refuses gm_only first: the player Discord chat can never leak a
// labeled GM map. Reveal bookkeeping rides the raw asset entry
// (revealed: true) — the same no-migration pattern as disclosure.

/** The player-safe Discord post payload for a revealed asset (version 1). */
export const DiscordAssetSchema = z.object({
    version: z.literal(1),
    assetId: z.string(),
    title: z.string(),
    caption: z.string(),
    kind: ModuleAssetKindSchema,
    url: z.string().optional(),
    localPath: z.string().optional(),
    audience: z.literal('player')
});
export type DiscordAsset = z.infer<typeof DiscordAssetSchema>;

/** A scene asset entry read off engineState.assets: schema-validated + reveal bookkeeping. */
interface ParsedAssetEntry {
    asset: ModuleAsset;
    revealed: boolean;
    raw: Record<string, unknown>;
}

/**
 * Read engineState.assets and validate every entry against ModuleAssetSchema.
 * `set` gates authoring with this (trust boundary); the read actions reuse it
 * so hand-seeded scenes fail soft (invalid entries are reported/skipped).
 */
function parseAssetEntries(raw: unknown): { assets: ParsedAssetEntry[]; invalid: Array<{ id: string; issues: string[] }> } {
    const assets: ParsedAssetEntry[] = [];
    const invalid: Array<{ id: string; issues: string[] }> = [];
    if (!Array.isArray(raw)) return { assets, invalid };
    raw.forEach((entry, i) => {
        const e = (entry ?? {}) as Record<string, unknown>;
        const parsed = ModuleAssetSchema.safeParse(e);
        if (parsed.success) {
            assets.push({ asset: parsed.data, revealed: e.revealed === true, raw: e });
        } else {
            invalid.push({
                id: typeof e.id === 'string' ? e.id : `#${i}`,
                issues: parsed.error.issues.map(iss => `${iss.path.join('.') || '(root)'}: ${iss.message}`)
            });
        }
    });
    return { assets, invalid };
}

async function handleSet(args: z.infer<typeof SetSchema>): Promise<object> {
    const db = ensureDb();

    const worldCheck = db.prepare('SELECT id FROM worlds WHERE id = ?').get(args.worldId);
    if (!worldCheck) {
        return {
            error: true,
            code: 'WORLD_NOT_FOUND',
            message: `World "${args.worldId}" not found. Create it first with world_manage.`,
            suggestion: `Call: world_manage action: 'create' with id: '${args.worldId}'`
        };
    }

    // Verify all participants exist as characters (or NPCs sharing the characters table).
    const missing: string[] = [];
    for (const id of args.participants) {
        const row = db.prepare('SELECT id FROM characters WHERE id = ?').get(id);
        if (!row) missing.push(id);
    }
    if (missing.length > 0) {
        return {
            error: true,
            code: 'PARTICIPANT_NOT_FOUND',
            message: `Participant characters not found: ${missing.join(', ')}`,
            suggestion: 'Verify character IDs with character_manage action: "list" or "get".'
        };
    }

    const repo = new SceneRepository(db);
    if (args.sceneId && repo.findById(args.sceneId)) {
        return {
            error: true,
            code: 'SCENE_ALREADY_EXISTS',
            message: `Scene "${args.sceneId}" already exists. Scenes are append-only; use a new sceneId to advance the narrative.`,
            suggestion: 'Omit sceneId to auto-generate a UUID, or provide a new unique sceneId.'
        };
    }
    // Module assets (Chunk M2): engineState.assets is a ModuleAssetSchema
    // manifest — validate at the trust boundary so malformed entries fail
    // the set with a clean error instead of leaking into every reader.
    const baseState = args.engineState ?? {};
    if (baseState.assets !== undefined) {
        const { invalid } = parseAssetEntries(baseState.assets);
        if (!Array.isArray(baseState.assets) || invalid.length > 0) {
            return {
                error: true,
                code: 'INVALID_ASSET',
                message: 'engineState.assets must be an array of module assets (ModuleAssetSchema).',
                suggestion: invalid.length > 0
                    ? invalid.map(a => `"${a.id}": ${a.issues.join('; ')}`).join(' | ')
                    : 'Each entry: { id, module, name, kind, audience, source?, triggerHint?, contextForLlm?, notes? } — player assets require triggerHint + contextForLlm.'
            };
        }
    }

    // Progressive disclosure: the committed scene IS the live scene — mark it
    // revealed (DM-authored revealedSecrets survive).
    const existingDisclosure = (baseState.disclosure && typeof baseState.disclosure === 'object')
        ? baseState.disclosure as Record<string, unknown>
        : {};
    const engineState = {
        ...baseState,
        disclosure: {
            revealed: true,
            revealedSecrets: Array.isArray(existingDisclosure.revealedSecrets) ? existingDisclosure.revealedSecrets : []
        }
    };
    const scene = repo.create({
        id: args.sceneId ?? randomUUID(),
        worldId: args.worldId,
        title: args.title ?? null,
        whenLabel: args.whenLabel ?? null,
        placeLabel: args.placeLabel ?? null,
        narration: args.narration,
        engineState,
        participants: args.participants,
        previousSceneId: args.previousSceneId ?? null,
        createdAt: new Date().toISOString()
    });

    // Onboarding gate (non-blocking): NPC-only participants => remind the
    // GM not to invent PCs. Seeded/cutscene scenes still commit as-is.
    const pcParticipants = new CharacterRepository(db).countPlayerCharacters(args.participants);
    const onboardingHint = pcParticipants === 0 ? {
        needsCharacterCreation: true,
        hint: 'No player characters are participating in this scene. Do not invent, rush, or auto-create PCs — let the player either build at https://clio.angelssword.com/characterbuilder/index.html and drop their `.aschar.json` export here (My Characters -> hover over the character -> click the save icon; import via character_manage action "import_aschar"), OR start the progressive Lyrian v0.13.3 builder (character_manage action: "creation_start") and walk them ONE step per message through creation.'
    } : undefined;

    return {
        actionType: 'set',
        success: true,
        sceneId: scene.id,
        scene,
        message: `Scene committed. ${scene.participants.length} participant(s) will see this on next invoke.`,
        ...(onboardingHint ? { onboardingHint } : {})
    };
}

async function handleList(args: z.infer<typeof ListSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scenes = repo.listRecent(args.worldId, args.limit);
    if (args.includeSpoilers) {
        return { actionType: 'list', count: scenes.length, scenes };
    }
    // Spoiler-safe by default: unrevealed scenes collapse to 1-line roadmap
    // rows; revealed scenes get the disclosed view (sealed entries masked).
    const rows = scenes.map(scene => getDisclosure(scene).revealed
        ? buildSceneView(scene)
        : sceneRoadmapRow(scene, 0));
    return { actionType: 'list', count: rows.length, spoilerSafe: true, scenes: rows };
}

async function handleGet(args: z.infer<typeof GetSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scene = repo.findById(args.sceneId);
    if (!scene) {
        return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
    }
    if (!getDisclosure(scene).revealed && !args.includeSpoilers) {
        return {
            actionType: 'get',
            spoilerSafe: true,
            scene: sceneRoadmapRow(scene, 0),
            message: `Scene "${scene.id}" is unrevealed — call reveal_scene when the party reaches it (or pass includeSpoilers: true for raw GM inspection).`
        };
    }
    return { actionType: 'get', scene };
}

async function handleCurrent(args: z.infer<typeof CurrentSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    // Current = the scene the party is IN: the character's latest REVEALED
    // scene. Unrevealed later scenes a character appears in (seeded premades
    // put NPCs in future scenes) are roadmap-only until reveal_scene, so
    // Turn-0 'current' stays spoiler-free. Falls back to the raw latest
    // scene when nothing is revealed for the character.
    const candidates = repo.listLatestForParticipant(args.characterId, 100, args.worldId);
    const scene = candidates.find(s => getDisclosure(s).revealed) ?? candidates[0] ?? null;
    if (!scene) {
        return {
            actionType: 'current',
            scene: null,
            message: `No scene committed yet for character ${args.characterId} in world ${args.worldId}.`
        };
    }
    // Disclosed view: full scene, but sealed loot/chests/rewards stay teaser
    // stubs until reveal_secret is called for them.
    return { actionType: 'current', scene: buildSceneView(scene) };
}

/** Spoiler-free roadmap rows for every scene in a world (narrative order). */
function outlineRows(repo: SceneRepository, worldId: string) {
    return repo.listAll(worldId)
        .map((scene, i) => sceneRoadmapRow(scene, i + 1))
        .sort((a, b) => a.order - b.order);
}

async function handleOutline(args: z.infer<typeof OutlineSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const rows = outlineRows(repo, args.worldId);
    return {
        actionType: 'outline',
        success: true,
        worldId: args.worldId,
        count: rows.length,
        scenes: rows,
        message: rows.length === 0
            ? `No scenes committed in world ${args.worldId} yet.`
            : 'Scene roadmap — one line per scene (id, order, title, placeLabel, hook, revealed). No rosters, loot, rewards, or DM notes until a scene is revealed.'
    };
}

async function handleRevealScene(args: z.infer<typeof RevealSceneSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scene = repo.findById(args.sceneId);
    if (!scene) {
        return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
    }
    // Check for out-of-order jumps (non-blocking — players may legitimately bypass optional scenes).
    const roadmap = outlineRows(repo, scene.worldId);
    const targetRow = roadmap.find(r => r.id === scene.id);
    const skipped = targetRow
        ? roadmap.filter(r => r.order < targetRow.order && !r.revealed).map(r => `${r.order}: ${r.title ?? r.id}`)
        : [];
    const d = getDisclosure(scene);
    const updated = repo.updateEngineState(scene.id, {
        ...scene.engineState,
        disclosure: { revealed: true, revealedSecrets: d.revealedSecrets }
    })!;
    return {
        actionType: 'reveal_scene',
        success: true,
        sceneId: scene.id,
        scene: buildSceneView(updated),
        ...(skipped.length > 0 ? {
            pacingWarning: `Skipping ahead — earlier scene(s) remain unrevealed: ${skipped.join(', ')}. Only advance when the party actually reaches this scene.`
        } : {}),
        message: `Scene "${updated.title ?? updated.id}" revealed. Narrate ONLY the opening setting, then STOP and wait for the players to act. Sealed entries (beats/dmNotes/skillChecks/loot/rewards/combat) stay masked until reveal_secret.`
    };
}

async function handleRevealSecret(args: z.infer<typeof RevealSecretSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scene = repo.findById(args.sceneId);
    if (!scene) {
        return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
    }
    const entry = findSealedEntry(scene, args.secretId);
    if (!entry.found) {
        const known = sealedEntryIds(scene);
        return {
            error: true,
            code: 'SECRET_NOT_FOUND',
            message: `Sealed entry "${args.secretId}" not found on scene "${scene.id}".`,
            suggestion: known.length > 0
                ? `Sealed entries on this scene: ${known.join(', ')}`
                : 'No sealed entries on this scene yet (author engineState.sealed: [{ id, label, teaser, contents }]).'
        };
    }
    const d = getDisclosure(scene);
    const wasUnrevealed = !d.revealed;
    const revealedSecrets = d.revealedSecrets.includes(args.secretId)
        ? d.revealedSecrets
        : [...d.revealedSecrets, args.secretId];
    const updated = repo.updateEngineState(scene.id, {
        ...scene.engineState,
        disclosure: { revealed: true, revealedSecrets }
    })!;
    return {
        actionType: 'reveal_secret',
        success: true,
        sceneId: scene.id,
        secretId: args.secretId,
        contents: entry.contents,
        scene: buildSceneView(updated),
        ...(wasUnrevealed ? {
            pacingWarning: 'This scene was not yet revealed before opening this secret. Do not narrate future-scene beats before the party arrives.'
        } : {}),
        message: `Sealed entry "${args.secretId}" revealed — exact contents above; later reads stay unmasked.`
    };
}

/**
 * Chunk D2 — the interactive Discord secret teaser card. READ-ONLY: builds
 * the card from the CURRENT disclosure state (no mutation, no persistence —
 * reveal_secret is the unlocking write). SEALED renders the amber teaser
 * (label + teaser, NEVER the exact contents) with the 🔓 Open / Inspect
 * button; already-revealed renders the green opened card with the exact
 * contents. The rich response carries a compact LLM-safe summary + the
 * SCENE_SECRET_JSON block the Discord consumer extracts.
 */
async function handlePromptSecret(args: z.infer<typeof PromptSecretSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scene = repo.findById(args.sceneId);
    if (!scene) {
        return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
    }
    const entry = findSealedEntry(scene, args.secretId);
    if (!entry.found) {
        const known = sealedEntryIds(scene);
        return {
            error: true,
            code: 'SECRET_NOT_FOUND',
            message: `Sealed entry "${args.secretId}" not found on scene "${scene.id}".`,
            suggestion: known.length > 0
                ? `Sealed entries on this scene: ${known.join(', ')}`
                : 'No sealed entries on this scene yet (author engineState.sealed: [{ id, label, teaser, contents }]).'
        };
    }
    const { revealedSecrets } = getDisclosure(scene);
    const revealed = revealedSecrets.includes(args.secretId);
    const label = entry.label ?? args.secretId;
    const discordSecretPrompt = buildDiscordSecretPrompt({
        sceneId: scene.id,
        secretId: args.secretId,
        label,
        teaser: entry.teaser,
        contents: entry.contents,
        revealed
    });
    const result = {
        actionType: 'prompt_secret',
        success: true,
        sceneId: scene.id,
        secretId: args.secretId,
        revealed,
        label,
        message: revealed
            ? `Sealed entry "${label}" is already revealed — the discordSecretPrompt card in the SCENE_SECRET_JSON block shows its exact contents (no Open button).`
            : `Sealed entry "${label}" — teaser: ${discordSecretPrompt.teaser}. Post the discordSecretPrompt card in the SCENE_SECRET_JSON block (🔓 Open / Inspect button); reveal_secret unlocks the exact contents.`,
        discordSecretPrompt
    };
    // Compact LLM-safe summary: the SEALED state must never leak the exact
    // contents (teaser only — the embed + payload already carry them).
    let output = RichFormatter.header(revealed ? 'Scene Secret — Opened' : 'Scene Secret — Sealed', revealed ? '🔓' : '🔒');
    output += RichFormatter.keyValue({
        'Scene': `\`${scene.id}\``,
        'Secret': `\`${args.secretId}\``,
        'Label': label,
        'State': revealed ? 'Opened' : 'Sealed (teaser only)'
    });
    output += revealed
        ? RichFormatter.alert(`Contents: ${discordSecretPrompt.contents}`, 'success')
        : RichFormatter.alert(`Teaser: ${discordSecretPrompt.teaser}`, 'info');
    output += RichFormatter.embedJson(result, 'SCENE_SECRET');
    return { content: [{ type: 'text', text: output }] };
}

async function handleListAssets(args: z.infer<typeof ListAssetsSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    let scenes: Scene[];
    if (args.sceneId) {
        const scene = repo.findById(args.sceneId);
        if (!scene) {
            return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
        }
        if (!getDisclosure(scene).revealed && !args.includeUnrevealed) {
            return {
                actionType: 'list_assets',
                success: true,
                count: 0,
                assets: [],
                unrevealedScene: true,
                message: `Scene "${args.sceneId}" is unrevealed — call reveal_scene when the party reaches it before listing its assets (or pass includeUnrevealed: true).`
            };
        }
        scenes = [scene];
    } else if (args.worldId) {
        scenes = repo.listAll(args.worldId)
            .filter(s => args.includeUnrevealed || getDisclosure(s).revealed);
    } else {
        return {
            error: true,
            code: 'SCOPE_REQUIRED',
            message: 'Provide sceneId (one scene) or worldId (every scene in the world).',
            suggestion: 'list_assets needs a scope: { action: "list_assets", sceneId } or { action: "list_assets", worldId }.'
        };
    }
    // Spoiler-safe rows: context/trigger metadata + hasMedia booleans. Raw
    // media references are never listed — a gm_only URL in the output would
    // be one copy-paste away from the player chat.
    const assets: object[] = [];
    for (const scene of scenes) {
        for (const { asset, revealed } of parseAssetEntries(scene.engineState.assets).assets) {
            const isPlayer = asset.audience === 'player';
            assets.push({
                sceneId: scene.id,
                assetId: asset.id,
                title: asset.name,
                kind: asset.kind,
                audience: asset.audience,
                triggerHint: isPlayer ? asset.triggerHint : undefined,
                contextForLlm: isPlayer ? asset.contextForLlm : undefined,
                revealed,
                hasMedia: Boolean(asset.source && asset.source.trim())
            });
        }
    }
    return {
        actionType: 'list_assets',
        success: true,
        count: assets.length,
        assets,
        message: assets.length === 0
            ? 'No assets on the listed scene(s) yet — author engineState.assets with ModuleAssetSchema entries at set time.'
            : 'Assets listed with context metadata. show_asset posts the player-safe payload (gm_only is refused).'
    };
}

async function handleShowAsset(args: z.infer<typeof ShowAssetSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scene = repo.findById(args.sceneId);
    if (!scene) {
        return { error: true, code: 'NOT_FOUND', message: `Scene "${args.sceneId}" not found.` };
    }
    const { assets } = parseAssetEntries(scene.engineState.assets);
    const entry = assets.find(a => a.asset.id === args.assetId);
    if (!entry) {
        const known = assets.map(a => a.asset.id);
        return {
            error: true,
            code: 'ASSET_NOT_FOUND',
            message: `Asset "${args.assetId}" not found on scene "${scene.id}".`,
            suggestion: known.length > 0
                ? `Assets on this scene: ${known.join(', ')}`
                : 'No valid assets on this scene yet (author engineState.assets with ModuleAssetSchema entries).'
        };
    }
    const asset = entry.asset;
    // HARD GUARD: the gm_only audience never posts to the player chat —
    // labeled GM maps and secret reveals stay in the DM's hands.
    if (asset.audience === 'gm_only') {
        return {
            error: true,
            code: 'GM_ONLY_ASSET',
            message: 'GM-only asset cannot be posted to player chat',
            sceneId: scene.id,
            assetId: asset.id,
            title: asset.name,
            kind: asset.kind,
            suggestion: 'Describe it in prose, or show_asset a player-audience asset instead.'
        };
    }
    // HARD GUARD: never post a handout, battle map, or token from an
    // unrevealed scene — prevents handing out later-act assets early.
    if (!getDisclosure(scene).revealed) {
        return {
            error: true,
            code: 'SCENE_NOT_REVEALED',
            message: `Cannot show asset "${asset.name}" from unrevealed scene "${scene.id}".`,
            sceneId: scene.id,
            assetId: asset.id,
            suggestion: 'Call scene_manage action "reveal_scene" when the party reaches this scene, then show_asset.'
        };
    }
    // Mark revealed (persists) before either return path: the asset has been
    // surfaced, and later reads should show it as consumed.
    const rawList = scene.engineState.assets;
    const updatedAssets = Array.isArray(rawList)
        ? rawList.map(e => {
            const rec = (e ?? {}) as Record<string, unknown>;
            return rec.id === asset.id ? { ...entry.raw, revealed: true } : e;
        })
        : rawList;
    repo.updateEngineState(scene.id, { ...scene.engineState, assets: updatedAssets });

    const source = asset.source?.trim();
    if (!source) {
        // Reference-only asset (no media configured yet): a clean notice with
        // the description so the DM can narrate it instead of crashing.
        return {
            actionType: 'show_asset',
            success: true,
            sceneId: scene.id,
            assetId: asset.id,
            title: asset.name,
            kind: asset.kind,
            audience: 'player',
            missingMedia: true,
            contextForLlm: asset.contextForLlm ?? '',
            revealed: true,
            message: `No media configured for "${asset.name}" — describe it with contextForLlm instead of posting.`
        };
    }
    const discordAsset: DiscordAsset = {
        version: 1,
        assetId: asset.id,
        title: asset.name,
        caption: asset.contextForLlm ?? '',
        kind: asset.kind,
        ...(/^https?:\/\//i.test(source) ? { url: source } : { localPath: source }),
        audience: 'player'
    };
    return {
        actionType: 'show_asset',
        success: true,
        sceneId: scene.id,
        assetId: asset.id,
        revealed: true,
        discordAsset,
        message: `Asset "${asset.name}" is player-safe — posting the discordAsset payload above to the player chat.`
    };
}

// PREMAD MODULES (list_modules / seed_module) — the four bundled premades
// seed into the ACTIVE campaign DB through the CLI seeders' exact idempotent
// code (seed<Module>IntoDb), inside this tool call's unit of work: the
// seeder's atomic() joins the enclosing transaction, so a failed call rolls
// the seed back with everything else.

const MODULE_IDS = ['fort-caen', 'a-grave-mistake', 'skywrecked-heist', 'the-web-of-lies'] as const;

interface PremadeModule {
    id: typeof MODULE_IDS[number];
    title: string;
    partyHint: string;
    sceneCount: number;
    seed: (db: Database.Database, partySize: number) => Promise<{ worldId: string; sceneIds: string[] }>;
}

// sceneCount mirrors each bootstrap's scenes[] (pinned by the seeder count
// gates + tests/docs/*-bootstrap.test.ts); partyHint condenses player_brief.party.
const PREMades: PremadeModule[] = [
    { id: 'fort-caen', title: 'Trouble At Fort Caen', partyHint: '2-4 PCs · newbie (party Spirit Core 1000)', sceneCount: 6, seed: (db, partySize) => seedFortCaenIntoDb(db, { partySize, log: false }) },
    { id: 'a-grave-mistake', title: 'A Grave Mistake', partyHint: '4-5 PCs · beginner (up to four players per session)', sceneCount: 8, seed: (db, partySize) => seedAGraveMistakeIntoDb(db, { partySize, log: false }) },
    { id: 'skywrecked-heist', title: 'Skywrecked Heist', partyHint: 'mid-to-high PCs (party Spirit Core 5000, danger C)', sceneCount: 7, seed: (db, partySize) => seedSkywreckedHeistIntoDb(db, { partySize, log: false }) },
    { id: 'the-web-of-lies', title: 'The Web Of Lies', partyHint: 'beginner one-shot, 3-4h (party Spirit Core 1000, danger F)', sceneCount: 7, seed: (db, partySize) => seedTheWebOfLiesIntoDb(db, { partySize, log: false }) }
];

const ListModulesSchema = z.object({
    action: z.literal('list_modules')
});

const SeedModuleSchema = z.object({
    action: z.literal('seed_module'),
    module: z.enum(MODULE_IDS).describe('Premade module id — list_modules returns the full menu'),
    partySize: z.number().int().min(1).max(12).optional().default(4).describe('Party size for the module skill-encounter HP formulas and placeholder slots')
});

async function handleListModules(): Promise<object> {
    return {
        actionType: 'list_modules',
        success: true,
        modules: PREMades.map(({ id, title, partyHint, sceneCount }) => ({ id, title, partyHint, sceneCount })),
        message: 'Premade modules — seed one with scene_manage action: "seed_module" (module id, optional partySize). Seeding runs into the ACTIVE campaign DB, is idempotent, and returns the disclosed Scene 1 plus a spoiler-free outline.'
    };
}

async function handleSeedModule(args: z.infer<typeof SeedModuleSchema>): Promise<object> {
    const db = ensureDb();
    const premade = PREMades.find(m => m.id === args.module);
    if (!premade) {
        return {
            error: true,
            code: 'MODULE_NOT_FOUND',
            message: `Unknown module "${args.module}".`,
            suggestion: `Valid modules: ${MODULE_IDS.join(', ')} (scene_manage action: "list_modules").`
        };
    }
    const summary = await premade.seed(db, args.partySize);
    const repo = new SceneRepository(db);
    const outline = outlineRows(repo, summary.worldId);
    // Scene 1 is the disclosed starting scene: the seeders return sceneIds in
    // narrative order and mark only it revealed at seed time.
    const scene1 = summary.sceneIds[0] ? repo.findById(summary.sceneIds[0]) : null;
    // Onboarding gate (non-blocking): if no PCs exist yet, remind the GM to
    // run progressive character creation BEFORE narrating Scene 1.
    const pcCount = new CharacterRepository(db).countPlayerCharacters();
    const needsCharacterCreation = pcCount === 0;
    const onboardingHint = needsCharacterCreation ? {
        needsCharacterCreation: true,
        hint: 'No player characters exist in this campaign yet. Do NOT invent, rush, or auto-create PCs — let the player either build at https://clio.angelssword.com/characterbuilder/index.html and drop their `.aschar.json` export here (My Characters -> hover over the character -> click the save icon; import via character_manage action "import_aschar"), OR start the progressive Lyrian v0.13.3 builder (character_manage action: "creation_start") and walk them ONE step per message through creation BEFORE starting Scene 1.'
    } : undefined;
    return {
        actionType: 'seed_module',
        success: true,
        module: premade.id,
        worldId: summary.worldId,
        summary,
        needsCharacterCreation,
        pcCount,
        ...(onboardingHint ? { onboardingHint } : {}),
        currentScene: scene1 ? buildSceneView(scene1) : null,
        outline,
        message: needsCharacterCreation
            ? `Module "${premade.title}" seeded into world ${summary.worldId} (${outline.length} scenes). STOP: no player characters exist yet — offer the player either to build at https://clio.angelssword.com/characterbuilder/index.html and export their .aschar.json (My Characters -> hover over the character -> save icon -> import via character_manage action "import_aschar"), OR run character_manage action "creation_start" (ONE step per message) BEFORE starting Scene 1. Once PCs exist, narrate ONLY currentScene's opening setting, then STOP and wait for the players. Do NOT call get/reveal_scene on future scenes ahead of play. Re-running seed_module is idempotent.`
            : `Module "${premade.title}" seeded into world ${summary.worldId} (${outline.length} scenes). currentScene is the disclosed Scene 1 — narrate ONLY its opening setting, then STOP and wait for the players to act. outline is the spoiler-free roadmap; do NOT call get(includeSpoilers) or reveal_scene on future scenes ahead of play, and open sealed caches/notes only when triggered with reveal_secret. Re-running seed_module is idempotent.`
    };
}

const definitions: Record<SceneAction, ActionDefinition> = {
    set: {
        schema: SetSchema,
        handler: handleSet,
        aliases: ['commit', 'set_scene', 'create', 'new', 'frame', 'narrate_scene'],
        description: 'Commit a new scene — DM voice. Auto-injected into all participants\' next invoke. Marks the scene revealed (live).'
    },
    list: {
        schema: ListSchema,
        handler: handleList,
        aliases: ['recent', 'history', 'transcript'],
        description: 'List recent scenes for a world (newest-first). Spoiler-safe by default; includeSpoilers: true returns raw rows.'
    },
    get: {
        schema: GetSchema,
        handler: handleGet,
        aliases: ['fetch', 'read'],
        description: 'Fetch a single scene by id (spoiler-safe roadmap row for unrevealed scenes unless includeSpoilers: true; raw when revealed).'
    },
    current: {
        schema: CurrentSchema,
        handler: handleCurrent,
        aliases: ['now', 'present', 'latest'],
        description: 'The latest REVEALED scene a given character is a participant in (falls back to the raw latest) — disclosed view (sealed loot/chests/rewards as teaser stubs until reveal_secret).'
    },
    outline: {
        schema: OutlineSchema,
        handler: handleOutline,
        aliases: ['roadmap', 'scene_roadmap', 'campaign_roadmap'],
        description: 'Compact 1-line roadmap for every scene in a world (id, order, title, placeLabel, hook, revealed) — safe for Turn-0 LLM context.'
    },
    reveal_scene: {
        schema: RevealSceneSchema,
        handler: handleRevealScene,
        aliases: ['reveal', 'enter_scene', 'advance_scene', 'unlock_scene'],
        description: 'Mark a scene revealed/entered (party advanced into it) and return its full payload; sealed entries stay masked until reveal_secret.'
    },
    reveal_secret: {
        schema: RevealSecretSchema,
        handler: handleRevealSecret,
        aliases: ['reveal_container', 'reveal_item', 'open_chest', 'open', 'unseal'],
        description: 'Reveal a named sealed entry (chest, loot cache, hidden reward, trap, bonus objective) on a scene — returns exact contents; persists.'
    },
    prompt_secret: {
        schema: PromptSecretSchema,
        handler: handlePromptSecret,
        aliases: ['chest_prompt', 'secret_card'],
        description: 'Build the Discord secret teaser card for a sealed entry (SCENE_SECRET_JSON discordSecretPrompt): SEALED → amber embed with the label + spoiler-free teaser (NEVER the exact contents) + 🔓 Open / Inspect button (lyrian_secret:<sceneId>:<secretId>:open); already-revealed → green opened card with the exact contents and no button. READ-ONLY.'
    },
    list_assets: {
        schema: ListAssetsSchema,
        handler: handleListAssets,
        aliases: ['assets', 'list_media', 'media'],
        description: 'List module assets for a scene (sceneId) or every scene in a world (worldId): assetId, title, kind, audience, triggerHint, contextForLlm, revealed, hasMedia. Raw gm_only media references are never exposed.'
    },
    show_asset: {
        schema: ShowAssetSchema,
        handler: handleShowAsset,
        aliases: ['post_asset', 'show_image', 'post_image', 'display_asset'],
        description: 'Post a player-safe discordAsset payload ({ version, assetId, title, caption, kind, url?, localPath?, audience: "player" }) and mark the asset revealed. gm_only assets are refused; missing media returns a missingMedia notice with contextForLlm.'
    },
    list_modules: {
        schema: ListModulesSchema,
        handler: handleListModules,
        aliases: ['modules', 'premades'],
        description: 'Menu of the four premade modules ({ id, title, partyHint, sceneCount }) — seed one into the active campaign DB with seed_module.'
    },
    seed_module: {
        schema: SeedModuleSchema,
        handler: handleSeedModule,
        aliases: ['load_module', 'start_module', 'init_module'],
        description: 'Seed a premade module into the ACTIVE campaign DB (idempotent — safe to re-run; joins this call\'s unit of work). Returns worldId, the seed summary, the disclosed Scene 1 (currentScene), and a spoiler-free outline of every scene.'
    }
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

export const SceneManageTool = {
    name: 'scene_manage',
    description: `Manage DM-committed shared scenes — the engine-side source of truth for "what is happening now."

🎬 SET A SCENE (DM voice):
  scene_manage action: 'set'
  - worldId, narration, participants[] required
  - title, whenLabel, placeLabel, engineState, previousSceneId optional
  - Sealed spoilers: engineState.sealed: [{ id, label, teaser, contents }]
    (chests, loot caches, traps, bonus objectives) + conventional keys
    (combat/rewards/loot/dmNotes/...) are masked until revealed.

🔎 PROGRESSIVE DISCLOSURE (use at session start):
  - 'outline' → 1-line roadmap per scene ({ id, order, title, placeLabel,
    hook, revealed }) — NO combat rosters, loot contents, reward tables,
    or DM notes for unvisited scenes. Safe for Turn-0 context.
  - 'current' → the LIVE (latest revealed) scene in full; sealed
    loot/chests/rewards show spoiler-free teaser stubs until opened.
  - 'prompt_secret' → sceneId + secretId: the Discord secret teaser card
    (SCENE_SECRET_JSON discordSecretPrompt). Sealed entries render an
    amber teaser (label + teaser ONLY — never the exact contents) with a
    🔓 Open / Inspect button; already-revealed entries render the green
    opened card with the exact contents and no button. READ-ONLY.

🎭 UNLOCKING (call only when players trigger the event):
  - 'reveal_scene' → party entered/reached a scene: marks it revealed and
    returns its full payload (sealed entries stay masked).
  - 'reveal_secret' → players open a chest / step outside / finish a beat:
    sceneId + secretId (sealed[].id or a conventional key) returns the
    EXACT hidden contents; persists across later reads.

🎭 AUTO-INJECTION:
  After set, every participant agent's invoke will automatically include this
  scene as a system slice — same narration, same engine state, same party
  roster for everyone. Agents submit INTENT; they do not author the scene.

🖼️ MODULE ASSETS (spoiler-safe media — premade handouts/maps/tokens):
  Assets ride scene engineState.assets (ModuleAssetSchema: id, module, name,
  kind, audience player|gm_only, source?, triggerHint?, contextForLlm?).
  - 'list_assets' → sceneId or worldId scope (revealed scenes only by default;
    includeUnrevealed: true for admin inspection): rows of { sceneId, assetId,
    title, kind, audience, triggerHint, contextForLlm, revealed, hasMedia }.
    Raw media URLs/paths are NEVER listed — gm_only media is not postable.
  - 'show_asset' → sceneId + assetId: returns the player-safe discordAsset
    payload ({ version: 1, assetId, title, caption, kind, url?, localPath?,
    audience: "player" }) and marks the asset revealed. HARD GUARD: gm_only
    assets are refused ("GM-only asset cannot be posted to player chat"), and
    assets on unrevealed scenes are refused ("SCENE_NOT_REVEALED");
    assets without configured media return missingMedia: true +
    contextForLlm so you can describe them instead.

⏪ AUDIT:
  - 'list' recent scenes (spoiler-safe; includeSpoilers: true for raw rows)
  - 'get' one by id (unrevealed scenes return roadmap row unless includeSpoilers: true)
  - 'current' to preview what a given character's next invoke will see

📦 PREMAD MODULES (run a bundled adventure — Fort Caen + 3 others):
  - 'list_modules' → the four premades: { id, title, partyHint, sceneCount }.
  - 'seed_module' → module id (+ optional partySize 1-12, default 4) runs the
    module seeder INTO the active campaign DB (idempotent — safe to re-run)
    and returns { worldId, summary, currentScene (the disclosed Scene 1),
    outline (spoiler-free roadmap of every scene), needsCharacterCreation, message }.
  - If the scene ledger is empty and players ask to play a premade module
    (e.g., Fort Caen), call seed_module FIRST — do NOT spawn combat presets
    directly. STOP after narrating Scene 1's opening setting and wait for the players.

Actions: set, list, get, current, outline, reveal_scene, reveal_secret, prompt_secret, list_assets, show_asset, list_modules, seed_module
Aliases: commit/set_scene/frame/narrate_scene→set, recent/history→list, now/latest→current, roadmap→outline, reveal/enter_scene→reveal_scene, reveal_container/reveal_item/open_chest→reveal_secret, chest_prompt/secret_card→prompt_secret, assets/media→list_assets, post_asset/show_image→show_asset, modules/premades→list_modules, load_module/start_module/init_module→seed_module`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe('Action: set, list, get, current, outline, reveal_scene, reveal_secret, prompt_secret, list_assets, show_asset, list_modules, seed_module'),
        worldId: z.string().optional(),
        sceneId: z.string().optional(),
        characterId: z.string().optional(),
        secretId: z.string().optional(),
        assetId: z.string().optional(),
        includeSpoilers: z.boolean().optional(),
        includeUnrevealed: z.boolean().optional(),
        title: z.string().optional(),
        whenLabel: z.string().optional(),
        placeLabel: z.string().optional(),
        narration: z.string().optional(),
        engineState: z.record(z.string(), z.any()).optional(),
        participants: z.array(z.string()).optional(),
        previousSceneId: z.string().optional(),
        limit: z.number().optional(),
        module: z.string().optional(),
        partySize: z.number().optional()
    })
};

export async function handleSceneManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}
