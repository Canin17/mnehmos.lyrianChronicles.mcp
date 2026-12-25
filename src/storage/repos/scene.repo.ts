/**
 * Scene repository — DM-committed shared narrative frames.
 *
 * A scene is the engine-side source of truth for "what is happening now"
 * across all participants. Agent invocations auto-inject the latest scene
 * the character is a participant in, so every party-mate reads the same
 * narration, the same engine state, the same NPC list. Zero drift on
 * shared facts; agents contribute only their character's INTENT.
 *
 * Append-only in spirit: DM advances by calling set_scene with a new id;
 * old scenes remain for transcript and audit.
 */

import type Database from 'better-sqlite3';

export interface SceneRow {
    id: string;
    world_id: string;
    title: string | null;
    when_label: string | null;
    place_label: string | null;
    narration: string;
    engine_state: string;
    participants: string;
    previous_scene_id: string | null;
    created_at: string;
}

export interface Scene {
    id: string;
    worldId: string;
    title: string | null;
    whenLabel: string | null;
    placeLabel: string | null;
    narration: string;
    engineState: Record<string, unknown>;
    participants: string[];
    previousSceneId: string | null;
    createdAt: string;
}

export interface CreateSceneInput {
    id: string;
    worldId: string;
    title?: string | null;
    whenLabel?: string | null;
    placeLabel?: string | null;
    narration: string;
    engineState?: Record<string, unknown>;
    participants: string[];
    previousSceneId?: string | null;
    createdAt: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// PROGRESSIVE DISCLOSURE
//
// Reveal state lives in the scene's persisted engineState.disclosure (no
// migration): { revealed: boolean, revealedSecrets: string[] }. Sealed
// spoilers are either conventional engineState keys (SEALED_ENGINE_KEYS) or
// DM-authored engineState.sealed entries [{ id, label, teaser, contents }].
// The tool masks sealed entries to teaser stubs until revealed; these pure
// helpers build the roadmap row / disclosed view the tool returns.
// ═══════════════════════════════════════════════════════════════════════════

/** Conventional spoiler keys masked until individually revealed by name. */
export const SEALED_ENGINE_KEYS = [
    'combat', 'rewards', 'loot', 'dmNotes', 'beats', 'skillChecks', 'skillEncounter', 'branchingOutcomes'
] as const;

export interface SceneDisclosure {
    revealed: boolean;
    revealedSecrets: string[];
}

export interface SceneRoadmapRow {
    id: string;
    order: number;
    title: string | null;
    placeLabel: string | null;
    hook: string;
    revealed: boolean;
}

export interface SceneView {
    id: string;
    worldId: string;
    title: string | null;
    whenLabel: string | null;
    placeLabel: string | null;
    narration: string;
    engineState: Record<string, unknown>;
    participants: string[];
    previousSceneId: string | null;
    createdAt: string;
    revealed: boolean;
    hook: string;
}

export function getDisclosure(scene: Scene): SceneDisclosure {
    const raw = scene.engineState.disclosure;
    if (raw && typeof raw === 'object') {
        const d = raw as Record<string, unknown>;
        return {
            revealed: d.revealed === true,
            revealedSecrets: Array.isArray(d.revealedSecrets)
                ? d.revealedSecrets.filter((s): s is string => typeof s === 'string')
                : []
        };
    }
    return { revealed: false, revealedSecrets: [] };
}

/** One-line spoiler-free hook: authored engineState.hook, else first narration line, else title. */
export function sceneHook(scene: Scene): string {
    const authored = scene.engineState.hook;
    if (typeof authored === 'string' && authored.trim()) return authored.trim();
    const firstLine = scene.narration.split('\n').map(l => l.trim()).find(l => l.length > 0);
    if (firstLine) return firstLine;
    return scene.title ?? '';
}

/** Narrative order: engineState.order when numeric, else the createdAt-ascending index. */
export function sceneOrder(scene: Scene, fallbackIndex: number): number {
    const o = scene.engineState.order;
    return typeof o === 'number' && Number.isFinite(o) ? o : fallbackIndex;
}

/** Spoiler-safe title for the roadmap: roadmapTitle while unrevealed, else scene.title. */
export function sceneRoadmapTitle(scene: Scene): string | null {
    if (getDisclosure(scene).revealed) return scene.title;
    const safeTitle = scene.engineState.roadmapTitle;
    return typeof safeTitle === 'string' && safeTitle.trim() ? safeTitle.trim() : scene.title;
}

/** Spoiler-safe place label for the roadmap: roadmapPlaceLabel while unrevealed, else scene.placeLabel. */
export function sceneRoadmapPlaceLabel(scene: Scene): string | null {
    if (getDisclosure(scene).revealed) return scene.placeLabel;
    const safePlace = scene.engineState.roadmapPlaceLabel;
    return typeof safePlace === 'string' && safePlace.trim() ? safePlace.trim() : scene.placeLabel;
}

export function sceneRoadmapRow(scene: Scene, fallbackIndex: number): SceneRoadmapRow {
    return {
        id: scene.id,
        order: sceneOrder(scene, fallbackIndex),
        title: sceneRoadmapTitle(scene),
        placeLabel: sceneRoadmapPlaceLabel(scene),
        hook: sceneHook(scene),
        revealed: getDisclosure(scene).revealed
    };
}

function sealedTeaser(key: string): string {
    return `Sealed ${key} — reveal with reveal_secret("${key}").`;
}

/** engineState with sealed entries replaced by teaser stubs (disclosure bookkeeping stripped). */
export function maskEngineState(scene: Scene): Record<string, unknown> {
    const { revealedSecrets } = getDisclosure(scene);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(scene.engineState)) {
        if (key === 'disclosure' || key === 'roadmapTitle' || key === 'roadmapPlaceLabel') continue;
        if ((SEALED_ENGINE_KEYS as readonly string[]).includes(key) && !revealedSecrets.includes(key)) {
            out[key] = { sealed: true, name: key, teaser: sealedTeaser(key) };
            continue;
        }
        if (key === 'sealed' && Array.isArray(value)) {
            out[key] = value.map(entry => {
                const e = (entry ?? {}) as Record<string, unknown>;
                const id = typeof e.id === 'string' ? e.id : '';
                if (revealedSecrets.includes(id)) return { ...e };
                return {
                    id,
                    label: e.label,
                    teaser: typeof e.teaser === 'string' ? e.teaser : `Sealed entry — reveal with reveal_secret("${id}").`,
                    sealed: true
                };
            });
            continue;
        }
        if (key === 'assets' && Array.isArray(value)) {
            // Raw `source` URLs/paths (gm_only media included) never ride a
            // disclosed view — each entry becomes a spoiler-safe summary.
            out[key] = value.map(entry => {
                if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
                const e = entry as Record<string, unknown>;
                const source = typeof e.source === 'string' ? e.source.trim() : '';
                return {
                    id: e.id,
                    title: e.name,
                    kind: e.kind,
                    audience: e.audience,
                    revealed: e.revealed === true,
                    hasMedia: source.length > 0
                };
            });
            continue;
        }
        out[key] = value;
    }
    return out;
}

/** Full disclosed view: narration + roster + masked engineState + revealed/hook flags. */
export function buildSceneView(scene: Scene): SceneView {
    const d = getDisclosure(scene);
    return {
        id: scene.id,
        worldId: scene.worldId,
        title: scene.title,
        whenLabel: scene.whenLabel,
        placeLabel: scene.placeLabel,
        narration: scene.narration,
        engineState: maskEngineState(scene),
        participants: scene.participants,
        previousSceneId: scene.previousSceneId,
        createdAt: scene.createdAt,
        revealed: d.revealed,
        hook: sceneHook(scene)
    };
}

/** Ids of every sealed entry on a scene (authored sealed[] ids + conventional keys present). */
export function sealedEntryIds(scene: Scene): string[] {
    const ids: string[] = [];
    const sealed = scene.engineState.sealed;
    if (Array.isArray(sealed)) {
        for (const entry of sealed) {
            const id = (entry as Record<string, unknown> | null)?.id;
            if (typeof id === 'string' && id) ids.push(id);
        }
    }
    for (const key of SEALED_ENGINE_KEYS) {
        if (scene.engineState[key] !== undefined) ids.push(key);
    }
    return ids;
}

/**
 * A sealed entry behind a secret id (authored sealed[] entry or conventional
 * key): the exact `contents` PLUS the display `label` and spoiler-free
 * `teaser` the prompt_secret card needs. Authored entries carry label/teaser;
 * a missing one falls back to the id / the conventional sealed stub (the
 * same strings maskEngineState renders).
 */
export function findSealedEntry(
    scene: Scene,
    secretId: string
): { found: boolean; contents: unknown; label?: string; teaser?: string } {
    const sealed = scene.engineState.sealed;
    if (Array.isArray(sealed)) {
        for (const entry of sealed) {
            const e = (entry ?? {}) as Record<string, unknown>;
            if (e.id === secretId) {
                return {
                    found: true,
                    contents: e.contents,
                    label: typeof e.label === 'string' && e.label ? e.label : secretId,
                    teaser: typeof e.teaser === 'string' && e.teaser
                        ? e.teaser
                        : `Sealed entry — reveal with reveal_secret("${secretId}").`
                };
            }
        }
    }
    if (scene.engineState[secretId] !== undefined) {
        return { found: true, contents: scene.engineState[secretId], label: secretId, teaser: sealedTeaser(secretId) };
    }
    return { found: false, contents: undefined };
}

function rowToScene(row: SceneRow): Scene {
    return {
        id: row.id,
        worldId: row.world_id,
        title: row.title,
        whenLabel: row.when_label,
        placeLabel: row.place_label,
        narration: row.narration,
        engineState: row.engine_state ? JSON.parse(row.engine_state) : {},
        participants: row.participants ? JSON.parse(row.participants) : [],
        previousSceneId: row.previous_scene_id,
        createdAt: row.created_at
    };
}

export class SceneRepository {
    constructor(private db: Database.Database) {}

    create(input: CreateSceneInput): Scene {
        this.db.prepare(`
            INSERT INTO scenes (id, world_id, title, when_label, place_label, narration, engine_state, participants, previous_scene_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.id,
            input.worldId,
            input.title ?? null,
            input.whenLabel ?? null,
            input.placeLabel ?? null,
            input.narration,
            JSON.stringify(input.engineState ?? {}),
            JSON.stringify(input.participants),
            input.previousSceneId ?? null,
            input.createdAt
        );
        return this.findById(input.id)!;
    }

    findById(id: string): Scene | null {
        const row = this.db.prepare('SELECT * FROM scenes WHERE id = ?').get(id) as SceneRow | undefined;
        return row ? rowToScene(row) : null;
    }

    /**
     * Latest scene a given character participates in (across all worlds — characters
     * are typically bound to one world via party/region but we don't require it here).
     * Used by the prompt composer to inject the current scene as a system slice.
     * Returns null if the character has never been a participant.
     *
     * If worldId is provided, scopes the lookup to that world.
     */
    findLatestForParticipant(characterId: string, worldId?: string): Scene | null {
        const scenes = this.listLatestForParticipant(characterId, 1, worldId);
        return scenes[0] ?? null;
    }

    /**
     * Same as findLatestForParticipant but returns up to N most recent (newest-first).
     * Used when the DM wants to inject a short prior-context window.
     */
    listLatestForParticipant(characterId: string, limit: number, worldId?: string): Scene[] {
        // We over-fetch and filter, because the LIKE match on a JSON array is coarse:
        // "abc123" in participants ["abc12345..."] would falsely match. Fetch a few
        // extra and verify each scene's participants[] actually contains the id.
        const overFetch = Math.max(limit * 3, 10);
        let rows: SceneRow[];
        if (worldId) {
            rows = this.db.prepare(`
                SELECT * FROM scenes
                WHERE world_id = ?
                  AND participants LIKE ?
                ORDER BY created_at DESC
                LIMIT ?
            `).all(worldId, `%"${characterId}"%`, overFetch) as SceneRow[];
        } else {
            rows = this.db.prepare(`
                SELECT * FROM scenes
                WHERE participants LIKE ?
                ORDER BY created_at DESC
                LIMIT ?
            `).all(`%"${characterId}"%`, overFetch) as SceneRow[];
        }
        return rows
            .map(rowToScene)
            .filter(s => s.participants.includes(characterId))
            .slice(0, limit);
    }

    listRecent(worldId: string, limit: number): Scene[] {
        const rows = this.db.prepare(`
            SELECT * FROM scenes
            WHERE world_id = ?
            ORDER BY created_at DESC
            LIMIT ?
        `).all(worldId, limit) as SceneRow[];
        return rows.map(rowToScene);
    }

    /** Every scene in a world, narrative order (created_at ASC) — the roadmap source. */
    listAll(worldId: string): Scene[] {
        const rows = this.db.prepare(`
            SELECT * FROM scenes
            WHERE world_id = ?
            ORDER BY created_at ASC
        `).all(worldId) as SceneRow[];
        return rows.map(rowToScene);
    }

    /** Persist a scene's engineState (reveal bookkeeping rides the existing JSON column). */
    updateEngineState(id: string, engineState: Record<string, unknown>): Scene | null {
        this.db.prepare('UPDATE scenes SET engine_state = ? WHERE id = ?')
            .run(JSON.stringify(engineState), id);
        return this.findById(id);
    }
}
