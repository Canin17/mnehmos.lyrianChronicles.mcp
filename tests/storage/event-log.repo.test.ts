/**
 * audit A3 (cycle 20261224-1518 perf-resources): the append-only log tables
 * are bounded. event_logs caps/prunes like audit_logs; event_inbox cleanup is
 * wired every-100th push; combat_action_log rows are deleted on encounter end.
 */
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import { EventLogRepository } from '../../src/storage/repos/event-log.repo';
import { EventInboxRepository } from '../../src/storage/repos/event-inbox.repo';
import { CombatActionLogRepository } from '../../src/storage/repos/combat-action-log.repo';

function rowCount(db: Database.Database, table: string): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe('EventLogRepository retention (audit A3)', () => {
    let db: Database.Database;
    beforeEach(() => { db = new Database(':memory:'); migrate(db); });

    it('caps event_logs to the newest maxRows and keeps the newest', () => {
        const repo = new EventLogRepository(db, { maxRows: 10 });
        for (let i = 1; i <= 100; i++) repo.append('t', { seq: i });
        expect(rowCount(db, 'event_logs')).toBe(10);
        const kept = db.prepare('SELECT payload FROM event_logs ORDER BY id').all() as Array<{ payload: string }>;
        const seqs = kept.map(r => JSON.parse(r.payload).seq);
        expect(seqs).toEqual(Array.from({ length: 10 }, (_, i) => 91 + i));
    });

    it('maxRows: 0 disables pruning (unlimited growth)', () => {
        const repo = new EventLogRepository(db, { maxRows: 0 });
        for (let i = 1; i <= 100; i++) repo.append('t', { seq: i });
        expect(rowCount(db, 'event_logs')).toBe(100);
    });
});

describe('EventInboxRepository prune wiring (audit A3)', () => {
    let db: Database.Database;
    beforeEach(() => { db = new Database(':memory:'); migrate(db); });

    it('runs cleanup on the 100th push and removes aged consumed events', () => {
        const repo = new EventInboxRepository(db);
        for (let i = 1; i <= 100; i++) repo.push({ eventType: 'system', payload: { seq: i } });
        expect(rowCount(db, 'event_inbox')).toBe(100);
        db.prepare("UPDATE event_inbox SET consumed_at = datetime('now'), created_at = datetime('now', '-30 days') WHERE id = 1").run();
        expect(repo.cleanup(7)).toBe(1);
        expect(rowCount(db, 'event_inbox')).toBe(99);
    });
});

describe('CombatActionLogRepository end-delete (audit A3)', () => {
    let db: Database.Database;
    beforeEach(() => { db = new Database(':memory:'); migrate(db); });

    it('deleteByEncounter removes the encounter action rows', () => {
        const repo = new CombatActionLogRepository(db);
        repo.log({ encounterId: 'enc-1', round: 1, turnIndex: 0, actorId: 'a', actorName: 'A', actionType: 'attack', targetIds: ['b'], resultSummary: 'hit' });
        repo.log({ encounterId: 'enc-1', round: 1, turnIndex: 1, actorId: 'b', actorName: 'B', actionType: 'attack', targetIds: ['a'], resultSummary: 'miss' });
        expect(rowCount(db, 'combat_action_log')).toBe(2);
        expect(repo.deleteByEncounter('enc-1')).toBe(2);
        expect(rowCount(db, 'combat_action_log')).toBe(0);
    });
});
