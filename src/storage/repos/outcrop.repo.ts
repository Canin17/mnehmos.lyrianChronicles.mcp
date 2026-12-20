import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
    type GatheringSessionState,
    type OutcropState,
} from '../../engine/lyrian/gathering.js';

/**
 * Data layer for Lyrian Chronicles gathering (v0.13.3, P10.3b): persisted
 * outcrops and gathering sessions.
 *
 * The gathering engine (src/engine/lyrian/gathering.ts) is a pure state
 * machine; this repo persists its state as JSON and mirrors the engine
 * status into `status` so a campaign can list live nodes and active sessions
 * without parsing state_json (the crafting.repo.ts convention). The repo is
 * the ONE WRITER of both tables.
 *
 * Outcrop status mirrors depletion: 'available' while HP lasts, 'depleted'
 * at 0 HP ("When an outcrop is reduced to 0 HP, it can no longer be gathered
 * from.", rulebook-outcrops). Session status mirrors the engine's
 * 'in_progress' | 'ended'.
 */

export type OutcropStatus = 'available' | 'depleted';

export function migrateOutcropTables(db: Database.Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS outcrops (
            id TEXT PRIMARY KEY,
            location_id TEXT,
            status TEXT NOT NULL,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gathering_sessions (
            id TEXT PRIMARY KEY,
            outcrop_id TEXT NOT NULL,
            character_id TEXT NOT NULL,
            status TEXT NOT NULL,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_gathering_sessions_outcrop
            ON gathering_sessions(outcrop_id);
    `);
}

export interface OutcropRecord {
    id: string;
    locationId: string | null;
    /** Mirrored from state.remainingHp on every write (see the class comment). */
    status: OutcropStatus;
    state: OutcropState;
    createdAt: string;
    updatedAt: string;
}

export interface GatheringSessionRecord {
    id: string;
    outcropId: string;
    characterId: string;
    /** Mirrored from state.status on every write (see the class comment). */
    status: GatheringSessionState['status'];
    state: GatheringSessionState;
    createdAt: string;
    updatedAt: string;
}

interface OutcropRow {
    id: string;
    location_id: string | null;
    status: string;
    state_json: string;
    created_at: string;
    updated_at: string;
}

interface GatheringSessionRow {
    id: string;
    outcrop_id: string;
    character_id: string;
    status: string;
    state_json: string;
    created_at: string;
    updated_at: string;
}

/** "All outcrops have an HP value." — 0 HP means the node is exhausted. */
function outcropStatusFromState(state: OutcropState): OutcropStatus {
    return state.remainingHp > 0 ? 'available' : 'depleted';
}

function rowToOutcrop(row: OutcropRow): OutcropRecord {
    return {
        id: row.id,
        locationId: row.location_id,
        status: row.status as OutcropStatus,
        state: JSON.parse(row.state_json) as OutcropState,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function rowToGatheringSession(row: GatheringSessionRow): GatheringSessionRecord {
    return {
        id: row.id,
        outcropId: row.outcrop_id,
        characterId: row.character_id,
        status: row.status as GatheringSessionState['status'],
        state: JSON.parse(row.state_json) as GatheringSessionState,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export class OutcropRepository {
    constructor(private db: Database.Database) {
        // Idempotent DDL on construction so the repo works standalone (tests,
        // scripts) before P10.5 folds migrateOutcropTables into runMigrations.
        migrateOutcropTables(db);
    }

    createOutcrop(input: {
        id?: string;
        locationId?: string;
        state: OutcropState;
    }): OutcropRecord {
        const id = input.id ?? randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                `INSERT INTO outcrops (id, location_id, status, state_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
                id,
                input.locationId ?? null,
                outcropStatusFromState(input.state),
                JSON.stringify(input.state),
                now,
                now,
            );
        return this.getOutcrop(id)!;
    }

    getOutcrop(id: string): OutcropRecord | null {
        const row = this.db
            .prepare('SELECT * FROM outcrops WHERE id = ?')
            .get(id) as OutcropRow | undefined;
        return row ? rowToOutcrop(row) : null;
    }

    /**
     * Persist an engine state transition (settlement HP depletion, the
     * once-per-day gathered list, a new-day reset). The status mirror is
     * re-derived from the state on every write (never from a caller-supplied
     * value).
     */
    saveOutcrop(id: string, state: OutcropState): OutcropRecord {
        const now = new Date().toISOString();
        const result = this.db
            .prepare(
                `UPDATE outcrops
                 SET status = ?, state_json = ?, updated_at = ?
                 WHERE id = ?`
            )
            .run(outcropStatusFromState(state), JSON.stringify(state), now, id);
        if (result.changes === 0) {
            throw new Error(`Outcrop not found: ${id}`);
        }
        return this.getOutcrop(id)!;
    }

    listOutcrops(locationId?: string): OutcropRecord[] {
        const clauses = ['1 = 1'];
        const params: Array<string> = [];
        if (locationId !== undefined) {
            clauses.push('location_id = ?');
            params.push(locationId);
        }
        const rows = this.db
            .prepare(
                `SELECT * FROM outcrops WHERE ${clauses.join(' AND ')}
                 ORDER BY rowid`
            )
            .all(...params) as OutcropRow[];
        return rows.map(rowToOutcrop);
    }

    createSession(input: {
        id?: string;
        outcropId: string;
        characterId: string;
        state: GatheringSessionState;
    }): GatheringSessionRecord {
        const id = input.id ?? randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                `INSERT INTO gathering_sessions
                    (id, outcrop_id, character_id, status, state_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
                id,
                input.outcropId,
                input.characterId,
                input.state.status,
                JSON.stringify(input.state),
                now,
                now,
            );
        return this.getSession(id)!;
    }

    getSession(id: string): GatheringSessionRecord | null {
        const row = this.db
            .prepare('SELECT * FROM gathering_sessions WHERE id = ?')
            .get(id) as GatheringSessionRow | undefined;
        return row ? rowToGatheringSession(row) : null;
    }

    /**
     * Persist an engine state transition (a strike, the settlement). The
     * status mirror is re-derived from the state on every write.
     */
    saveSession(id: string, state: GatheringSessionState): GatheringSessionRecord {
        const now = new Date().toISOString();
        const result = this.db
            .prepare(
                `UPDATE gathering_sessions
                 SET status = ?, state_json = ?, updated_at = ?
                 WHERE id = ?`
            )
            .run(state.status, JSON.stringify(state), now, id);
        if (result.changes === 0) {
            throw new Error(`Gathering session not found: ${id}`);
        }
        return this.getSession(id)!;
    }

    /**
     * "You can only attempt to gather from an outcrop once per day." — a new
     * day clears the gathered-today list so every gatherer may attempt again.
     * HP depletion and yields survive (the engine owns no calendar; the
     * caller decides when the day rolls over).
     */
    resetDailyGatherers(outcropId: string): OutcropRecord {
        const record = this.getOutcrop(outcropId);
        if (!record) {
            throw new Error(`Outcrop not found: ${outcropId}`);
        }
        return this.saveOutcrop(outcropId, {
            ...record.state,
            gatheredTodayByActorIds: [],
        });
    }
}