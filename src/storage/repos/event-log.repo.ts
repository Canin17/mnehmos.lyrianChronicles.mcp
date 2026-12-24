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
    /**
     * Maximum rows to keep; 0 disables pruning (unlimited growth). Defaults
     * to RPG_EVENT_LOG_MAX_ROWS, or 5000. An explicit value always wins over
     * the env knob (audit A5: same precedence as AuditLogRepository).
     */
    maxRows?: number;
}

const DEFAULT_EVENT_LOG_MAX_ROWS = 5000;
const PRUNE_EVERY = 100;

/**
 * Newest event rows to keep. RPG_EVENT_LOG_MAX_ROWS accepts a positive
 * number or 0 (disable pruning); unset/garbage/negative falls back to the
 * 5,000-row default. Resolved once per repository in the constructor, like
 * AuditLogRepository (audit A5): an explicit `maxRows` option always wins.
 */
function configuredMaxRows(): number {
    const configured = Number.parseInt(process.env.RPG_EVENT_LOG_MAX_ROWS ?? '', 10);
    return Number.isInteger(configured) && configured >= 0 ? configured : DEFAULT_EVENT_LOG_MAX_ROWS;
}

export class EventLogRepository {
    private insertCount = 0;
    private readonly maxRows: number;

    constructor(private db: Database.Database, options: EventLogRepositoryOptions = {}) {
        this.maxRows = options.maxRows ?? configuredMaxRows();
    }

    private prune(): void {
        // maxRows <= 0 means "unlimited": pruning disabled, keep every row.
        if (this.maxRows <= 0) return;
        this.db.prepare(
            'DELETE FROM event_logs WHERE id <= (SELECT MAX(id) FROM event_logs) - ?'
        ).run(this.maxRows);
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
