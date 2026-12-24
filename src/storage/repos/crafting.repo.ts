import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
    LYRIAN_MATERIAL_CARRY_LIMIT,
    type LyrianCraftingSessionState,
    type LyrianCraftingSessionStatus,
} from '../../engine/lyrian/crafting.js';

/**
 * Data layer for Lyrian Chronicles crafting (v0.13.3, P10.2b): carried
 * material pools and persisted crafting sessions.
 *
 * The crafting engine (src/engine/lyrian/crafting.ts) is a pure state
 * machine; this repo persists its state as JSON and mirrors the engine
 * status into `status` so a campaign can list active sessions without
 * parsing state_json (the skill-encounter.repo.ts convention). The repo is
 * the ONE WRITER of both tables.
 *
 * `material_type` stores a canonical material category (ore, wood, botany,
 * ... — LYRIAN_MATERIAL_CATEGORIES); the rulebook pins market rates and the
 * carry limit per category ("A player cannot carry more than 1000 units of
 * the same material.", rulebook-0.13.3.md L1094). `tier` is the caller-side
 * quality tier of a material stack (default 't1').
 */

export function migrateCraftingTables(db: Database.Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS character_materials (
            character_id TEXT NOT NULL,
            material_type TEXT NOT NULL,
            tier TEXT NOT NULL DEFAULT 't1',
            units INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (character_id, material_type, tier)
        );

        CREATE TABLE IF NOT EXISTS crafting_sessions (
            id TEXT PRIMARY KEY,
            character_id TEXT NOT NULL,
            status TEXT NOT NULL,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_crafting_sessions_character
            ON crafting_sessions(character_id);
    `);
}

export interface MaterialPoolEntry {
    characterId: string;
    materialType: string;
    tier: string;
    units: number;
    updatedAt: string;
}

export interface CraftingSessionRecord {
    id: string;
    characterId: string;
    /** Mirrored from state.status on every write (see the class comment). */
    status: LyrianCraftingSessionStatus;
    state: LyrianCraftingSessionState;
    createdAt: string;
    updatedAt: string;
}

interface MaterialRow {
    character_id: string;
    material_type: string;
    tier: string;
    units: number;
    updated_at: string;
}

interface SessionRow {
    id: string;
    character_id: string;
    status: string;
    state_json: string;
    created_at: string;
    updated_at: string;
}

function rowToMaterial(row: MaterialRow): MaterialPoolEntry {
    return {
        characterId: row.character_id,
        materialType: row.material_type,
        tier: row.tier,
        units: row.units,
        updatedAt: row.updated_at,
    };
}

function rowToSession(row: SessionRow): CraftingSessionRecord {
    return {
        id: row.id,
        characterId: row.character_id,
        status: row.status as LyrianCraftingSessionStatus,
        state: JSON.parse(row.state_json) as LyrianCraftingSessionState,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export class CraftingRepository {
    constructor(private db: Database.Database) {
        // Idempotent DDL on construction so the repo works standalone (tests,
        // scripts) before P10.5 folds migrateCraftingTables into runMigrations.
        migrateCraftingTables(db);
    }

    /**
     * The character's material pool — every (material_type, tier) stack, or
     * just the requested material/tier when filtered.
     */
    getMaterialPool(characterId: string, materialType?: string, tier?: string): MaterialPoolEntry[] {
        const clauses = ['character_id = ?'];
        const params: Array<string> = [characterId];
        if (materialType !== undefined) {
            clauses.push('material_type = ?');
            params.push(materialType);
        }
        if (tier !== undefined) {
            clauses.push('tier = ?');
            params.push(tier);
        }
        const rows = this.db
            .prepare(
                `SELECT * FROM character_materials WHERE ${clauses.join(' AND ')}
                 ORDER BY material_type, tier`
            )
            .all(...params) as MaterialRow[];
        return rows.map(rowToMaterial);
    }

    /**
     * Add (+delta) or remove (-delta) units from one material stack, keeping
     * the carry rules: no negative pool and "A player cannot carry more than
     * 1000 units of the same material." (L1094). Violations throw so the
     * unit of work rolls the whole call back.
     */
    adjustMaterial(
        characterId: string,
        materialType: string,
        delta: number,
        tier: string = 't1',
    ): MaterialPoolEntry {
        const now = new Date().toISOString();
        const existing = this.db
            .prepare(
                `SELECT units FROM character_materials
                 WHERE character_id = ? AND material_type = ? AND tier = ?`
            )
            .get(characterId, materialType, tier) as { units: number } | undefined;
        const units = (existing?.units ?? 0) + delta;

        if (units < 0) {
            throw new Error(
                `Material pool for '${materialType}' (${tier}) would go negative: ` +
                    `${existing?.units ?? 0} ${delta} = ${units}.`,
            );
        }
        if (units > LYRIAN_MATERIAL_CARRY_LIMIT) {
            throw new Error(
                `'${materialType}' (${tier}) would carry ${units} units — ` +
                    `"A player cannot carry more than ${LYRIAN_MATERIAL_CARRY_LIMIT} ` +
                    `units of the same material."`,
            );
        }

        this.db
            .prepare(
                `INSERT INTO character_materials (character_id, material_type, tier, units, updated_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (character_id, material_type, tier)
                 DO UPDATE SET units = excluded.units, updated_at = excluded.updated_at`
            )
            .run(characterId, materialType, tier, units, now);

        return { characterId, materialType, tier, units, updatedAt: now };
    }

    createSession(input: {
        characterId: string;
        state: LyrianCraftingSessionState;
        id?: string;
    }): CraftingSessionRecord {
        const id = input.id ?? randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                `INSERT INTO crafting_sessions
                    (id, character_id, status, state_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(id, input.characterId, input.state.status, JSON.stringify(input.state), now, now);
        return this.getSession(id)!;
    }

    getSession(id: string): CraftingSessionRecord | null {
        const row = this.db
            .prepare('SELECT * FROM crafting_sessions WHERE id = ?')
            .get(id) as SessionRow | undefined;
        return row ? rowToSession(row) : null;
    }

    /**
     * Persist an engine state transition. The status mirror is re-derived
     * from the state on every write (never from a caller-supplied value).
     */
    saveSession(id: string, state: LyrianCraftingSessionState): CraftingSessionRecord {
        const now = new Date().toISOString();
        const result = this.db
            .prepare(
                `UPDATE crafting_sessions
                 SET status = ?, state_json = ?, updated_at = ?
                 WHERE id = ?`
            )
            .run(state.status, JSON.stringify(state), now, id);
        if (result.changes === 0) {
            throw new Error(`Crafting session not found: ${id}`);
        }
        return this.getSession(id)!;
    }

    listSessions(
        characterId: string,
        status?: LyrianCraftingSessionStatus,
    ): CraftingSessionRecord[] {
        const clauses = ['character_id = ?'];
        const params: Array<string> = [characterId];
        if (status !== undefined) {
            clauses.push('status = ?');
            params.push(status);
        }
        const rows = this.db
            .prepare(
                `SELECT * FROM crafting_sessions WHERE ${clauses.join(' AND ')}
                 ORDER BY rowid`
            )
            .all(...params) as SessionRow[];
        return rows.map(rowToSession);
    }
}