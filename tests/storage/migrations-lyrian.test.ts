import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';

/**
 * P3.5 (ADR-006 Phase 3): the characters table must carry every Lyrian
 * column that CharacterSchema persists (src/schema/character.ts), on fresh
 * databases, on pre-Lyrian campaign databases, and across repeated opens.
 */

// The column contract exactly as the task spec / rulebook v0.13.3 define it:
// name -> PRAGMA table_info metadata (type, notnull, dflt_value as SQLite
// reports defaults, including the surrounding quotes for string literals).
const LYRIAN_COLUMN_CONTRACT: ReadonlyArray<{
    name: string;
    type: string;
    notnull: number;
    dflt: string | null;
}> = [
    { name: 'main_stats_json', type: 'TEXT', notnull: 0, dflt: null },
    { name: 'sub_stats_json', type: 'TEXT', notnull: 0, dflt: null },
    { name: 'primary_race', type: 'TEXT', notnull: 0, dflt: null },
    { name: 'ancestry', type: 'TEXT', notnull: 0, dflt: null },
    { name: 'unit_tier', type: 'TEXT', notnull: 1, dflt: "'pc'" },
    { name: 'spirit_core', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'exp', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'stored_exp', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'skybound_completed', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'mana', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'max_mana', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'temp_hp', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'temp_mana', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'interlude_points', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'errand_points', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'skills_json', type: 'TEXT', notnull: 1, dflt: "'{}'" },
    { name: 'expertises_json', type: 'TEXT', notnull: 1, dflt: "'[]'" },
    { name: 'elemental_masteries_json', type: 'TEXT', notnull: 1, dflt: "'[]'" },
    { name: 'injuries_json', type: 'TEXT', notnull: 1, dflt: "'[]'" },
    { name: 'starvation_level', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'has_eaten_for_mana', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'astra_corruption_level', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'burden_limit', type: 'INTEGER', notnull: 1, dflt: '10' },
    { name: 'clim', type: 'INTEGER', notnull: 1, dflt: '0' },
    { name: 'creation_breakthrough_exp', type: 'INTEGER', notnull: 1, dflt: '0' },
    // Discord player/owner tracking (multi-player Discord games): nullable,
    // no default — NULL means unassigned.
    { name: 'owner_discord_id', type: 'TEXT', notnull: 0, dflt: null },
    { name: 'owner_discord_name', type: 'TEXT', notnull: 0, dflt: null },
];

interface ColumnInfo {
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
}

const characterColumns = (db: Database.Database): ColumnInfo[] =>
    db.prepare('PRAGMA table_info(characters)').all() as ColumnInfo[];

const columnNames = (db: Database.Database): string[] => characterColumns(db).map(c => c.name);

const lyrianNames = (): string[] => LYRIAN_COLUMN_CONTRACT.map(c => c.name);

// A campaign database created before the Lyrian migration existed: the 5e-shaped
// characters table, exactly as older engines wrote it.
const createPreLyrianCharacters = (db: Database.Database, extraDdl = '') => {
    db.exec(`CREATE TABLE characters (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, stats TEXT NOT NULL,
        hp INTEGER NOT NULL, max_hp INTEGER NOT NULL, ac INTEGER NOT NULL, level INTEGER NOT NULL,
        faction_id TEXT, behavior TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        ${extraDdl})`);
};

describe('P3.5 Lyrian character columns migration', () => {
    it('adds every Lyrian column to a fresh database with the canon contract', () => {
        const db = new Database(':memory:');
        migrate(db);

        const actual = characterColumns(db)
            .filter(c => lyrianNames().includes(c.name))
            .map(c => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value }))
            .sort((a, b) => a.name.localeCompare(b.name));
        const expected = [...LYRIAN_COLUMN_CONTRACT].sort((a, b) => a.name.localeCompare(b.name));
        expect(actual).toEqual(expected);

        // The defaults must materialize on real rows, not just in the DDL.
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at)
                    VALUES ('fresh-pc', 'Fresh PC', '{"str":10}', 10, 10, 10, 1, ?, ?)`).run(now, now);
        expect(db.prepare(`SELECT unit_tier, burden_limit, skills_json, expertises_json, injuries_json,
                                  clim, exp, main_stats_json, primary_race
                           FROM characters WHERE id = 'fresh-pc'`).get())
            .toEqual({
                unit_tier: 'pc',
                burden_limit: 10,
                skills_json: '{}',
                expertises_json: '[]',
                injuries_json: '[]',
                clim: 0,
                exp: 0,
                main_stats_json: null,
                primary_race: null,
            });
        db.close();
    });

    it('adds no origin column (removed at P12.4: Bastion-era surface)', () => {
        const db = new Database(':memory:');
        migrate(db);
        expect(columnNames(db)).not.toContain('origin');
        db.close();
    });

    it('upgrades a pre-Lyrian characters table, keeping the legacy row and applying defaults', () => {
        const db = new Database(':memory:');
        createPreLyrianCharacters(db);
        const old = '2026-01-01T00:00:00.000Z';
        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at)
                    VALUES ('veteran', 'Veteran', '{"str":16,"dex":12}', 22, 22, 15, 3, ?, ?)`).run(old, old);

        migrate(db);

        expect(columnNames(db)).toEqual(expect.arrayContaining(lyrianNames()));
        // Legacy game state survives; the new columns land on the old row with defaults.
        expect(db.prepare(`SELECT name, stats, hp, max_hp, ac, level, unit_tier, burden_limit,
                                  skills_json, clim
                           FROM characters WHERE id = 'veteran'`).get())
            .toEqual({
                name: 'Veteran',
                stats: '{"str":16,"dex":12}',
                hp: 22,
                max_hp: 22,
                ac: 15,
                level: 3,
                unit_tier: 'pc',
                burden_limit: 10,
                skills_json: '{}',
                clim: 0,
            });
        db.close();
    });

    it('skips a Lyrian column an earlier phase already added', () => {
        const db = new Database(':memory:');
        // Simulates a database where an earlier phase (e.g. the P2.2 currency
        // work) already added clim: the PRAGMA guard must skip it instead of
        // throwing "duplicate column name".
        createPreLyrianCharacters(db, ',\n        clim INTEGER NOT NULL DEFAULT 0');
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, clim, created_at, updated_at)
                    VALUES ('clim-bearer', 'Clim Bearer', '{}', 10, 10, 10, 1, 77, ?, ?)`).run(now, now);

        expect(() => migrate(db)).not.toThrow();

        expect(columnNames(db)).toEqual(expect.arrayContaining(lyrianNames()));
        // The pre-existing column keeps its value and definition.
        expect(db.prepare('SELECT clim FROM characters WHERE id = ?').get('clim-bearer'))
            .toEqual({ clim: 77 });
        db.close();
    });

    it('is idempotent across repeated opens and never rewrites game state', () => {
        const db = new Database(':memory:');
        migrate(db);
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at)
                    VALUES ('hero', 'Hero', '{}', 20, 20, 14, 1, ?, ?)`).run(now, now);
        // DM-tweaked values between opens:
        db.prepare(`UPDATE characters SET unit_tier = 'heroic', clim = 250, burden_limit = 15,
                                          skills_json = '{"athletics":2}', exp = 300
                    WHERE id = 'hero'`).run();

        const columnsBefore = columnNames(db).sort();
        migrate(db); // the next open
        migrate(db); // and the one after

        expect(columnNames(db).sort()).toEqual(columnsBefore);
        expect(db.prepare(`SELECT unit_tier, clim, burden_limit, skills_json, exp
                           FROM characters WHERE id = 'hero'`).get())
            .toEqual({
                unit_tier: 'heroic',
                clim: 250,
                burden_limit: 15,
                skills_json: '{"athletics":2}',
                exp: 300,
            });
        db.close();
    });
});

// ============================================================================
// audit A4 (cycle 20261224-1518 perf-resources): the queried non-PK columns
// (audit_logs.timestamp, inventory_items.item_id, quests.world_id) are indexed.
// ============================================================================
describe('queried non-PK columns are indexed (audit A4)', () => {
    function plan(db: Database.Database, sql: string): string {
        return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
            .map(r => r.detail).join('\n');
    }

    it('indexes audit_logs.timestamp, inventory_items.item_id, quests.world_id', () => {
        const db = new Database(':memory:');
        migrate(db);
        const auditPlan = plan(db, 'SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 50');
        expect(auditPlan).toContain('idx_audit_logs_timestamp');
        expect(auditPlan).not.toContain('TEMP B-TREE');
        expect(plan(db, "SELECT * FROM inventory_items WHERE item_id = 'x'")).toContain('idx_inventory_items_item');
        expect(plan(db, "SELECT * FROM quests WHERE world_id = 'w'")).toContain('idx_quests_world');
        db.close();
    });
});
