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
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import {
    SceneRepository,
    buildSceneView,
    sceneRoadmapRow,
    getDisclosure,
    sealedEntryIds,
    findSealedEntry
} from '../../storage/repos/scene.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { createActionRouter, ActionDefinition, McpResponse } from '../../utils/action-router.js';

const ACTIONS = ['set', 'list', 'get', 'current', 'outline', 'reveal_scene', 'reveal_secret'] as const;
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
    sceneId: z.string().describe('Scene ID')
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
    // Progressive disclosure: the committed scene IS the live scene — mark it
    // revealed (DM-authored revealedSecrets survive).
    const baseState = args.engineState ?? {};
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
        hint: 'No player characters are participating in this scene. Do not invent or auto-create PCs — ask the player to walk through Lyrian v0.13.3 character creation (character_manage options → create) before or alongside the scene.'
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

async function handleOutline(args: z.infer<typeof OutlineSchema>): Promise<object> {
    const repo = new SceneRepository(ensureDb());
    const scenes = repo.listAll(args.worldId);
    const rows = scenes
        .map((scene, i) => sceneRoadmapRow(scene, i + 1))
        .sort((a, b) => a.order - b.order);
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
        message: `Scene "${updated.title ?? updated.id}" revealed. Sealed entries (loot/chests/rewards) stay masked until reveal_secret.`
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
        message: `Sealed entry "${args.secretId}" revealed — exact contents above; later reads stay unmasked.`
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
        description: 'Fetch a single scene by id (raw).'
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

⏪ AUDIT:
  - 'list' recent scenes (spoiler-safe; includeSpoilers: true for raw rows)
  - 'get' one by id (raw)
  - 'current' to preview what a given character's next invoke will see

Actions: set, list, get, current, outline, reveal_scene, reveal_secret
Aliases: commit/set_scene/frame/narrate_scene→set, recent/history→list, now/latest→current, roadmap→outline, reveal/enter_scene→reveal_scene, reveal_container/reveal_item/open_chest→reveal_secret`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe('Action: set, list, get, current, outline, reveal_scene, reveal_secret'),
        worldId: z.string().optional(),
        sceneId: z.string().optional(),
        characterId: z.string().optional(),
        secretId: z.string().optional(),
        includeSpoilers: z.boolean().optional(),
        title: z.string().optional(),
        whenLabel: z.string().optional(),
        placeLabel: z.string().optional(),
        narration: z.string().optional(),
        engineState: z.record(z.string(), z.any()).optional(),
        participants: z.array(z.string()).optional(),
        previousSceneId: z.string().optional(),
        limit: z.number().optional()
    })
};

export async function handleSceneManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}
