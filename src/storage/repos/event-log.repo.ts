import type Database from 'better-sqlite3';

/**
 * EVENT LOG REPOSITORY — `event_logs` table.
 *
 * Structured domain event log: one row per notable domain event
 * (type + JSON payload + timestamp). Written today ONLY by
 * perception_manage (`perception_assessment`) and math_manage
 * (`calculation`) — a historical quirk, not a universal event sink;
 * engine-level events flow through pubsub and `event_inbox` instead
 * (see docs/ADR-007-internal-pubsub-listener-policy.md).
 *
 * This class is the one writer of the table's row shape.
 *
 * perception_manage and math_manage each used to carry their own INSERT. Two
 * copies of the column list is how a field quietly stops persisting (#81), so
 * the row shape now lives in one place.
 */
export interface EventLogRepositoryOptions {
    /** Maximum rows to keep; 0 disables pruning (unlimited growth). */
    maxRows?: number;
}

const DEFAULT_EVENT_LOG_MAX_ROWS = 5000;
const PRUNE_EVERY = 100;

export class EventLogRepository {
    private insertCount = 0;
    private readonly maxRows: number;

    constructor(private db: Database.Database, options: EventLogRepositoryOptions = {}) {
        this.maxRows = options.maxRows ?? DEFAULT_EVENT_LOG_MAX_ROWS;
    }

    private configuredMaxRows(): number {
        if (this.maxRows !== DEFAULT_EVENT_LOG_MAX_ROWS) return this.maxRows;
        const raw = process.env.RPG_EVENT_LOG_MAX_ROWS;
        if (raw === undefined) return DEFAULT_EVENT_LOG_MAX_ROWS;
        const n = Number.parseInt(raw, 10);
        return Number.isFinite(n) && n >= 0 ? n : DEFAULT_EVENT_LOG_MAX_ROWS;
    }

    private prune(): void {
        const maxRows = this.configuredMaxRows();
        if (maxRows <= 0) return;
        this.db.prepare(
            'DELETE FROM event_logs WHERE id <= (SELECT MAX(id) FROM event_logs) - ?'
        ).run(maxRows);
    }

    append(type: string, payload: Record<string, unknown>, timestamp: string = new Date().toISOString()): number {
        const result = this.db.prepare(`
            INSERT INTO event_logs (type, payload, timestamp)
            VALUES (?, ?, ?)
        `).run(type, JSON.stringify(payload), timestamp);
        this.insertCount += 1;
        if (this.insertCount % PRUNE_EVERY === 0) this.prune();
        return Number(result.lastInsertRowid);
    }
}
