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
export class EventLogRepository {
    constructor(private db: Database.Database) { }

    append(type: string, payload: Record<string, unknown>, timestamp: string = new Date().toISOString()): number {
        const result = this.db.prepare(`
            INSERT INTO event_logs (type, payload, timestamp)
            VALUES (?, ?, ?)
        `).run(type, JSON.stringify(payload), timestamp);
        return Number(result.lastInsertRowid);
    }
}
