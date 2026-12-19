/**
 * Lyrian Chronicles class tracks & breakthroughs persistence (P4.1, ADR-006).
 *
 * Canon (rulebook v0.13.3 "Classes, Abilities & Breakthroughs"):
 *  - Unlocking a class costs 1 interlude point + tier x 100 EXP; the class then
 *    has key abilities plus 7 ordered ability steps. All 7 learned => Mastered.
 *  - Breakthroughs cost EXP (no interlude point), are taken once unless the
 *    catalog marks them repeatable; creation grants a 300 EXP pool spendable
 *    only on breakthroughs.
 */
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import { ClassProgressionRepo, CLASS_STEPS } from '../../src/storage/repos/class-progression.repo';
import { FIXED_TIMESTAMP } from '../fixtures';

const CHARACTER = 'char-1';

function freshDb(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    seedCharacter(db, CHARACTER);
    return db;
}

function seedCharacter(db: Database.Database, id: string, name = 'Tester'): void {
    db.prepare(
        `INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at)
         VALUES (?, ?, '{}', 10, 10, 10, 1, ?, ?)`
    ).run(id, name, FIXED_TIMESTAMP, FIXED_TIMESTAMP);
}

function columns(db: Database.Database, table: string): string[] {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function tableExists(db: Database.Database, name: string): boolean {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

describe('class progression migration (Lyrian v0.13.3)', () => {
    it('creates Lyrian character_classes and character_breakthroughs on a fresh database', () => {
        const db = freshDb();
        expect(columns(db, 'character_classes')).toEqual(expect.arrayContaining([
            'character_id', 'class_id', 'tier', 'unlocked_step', 'is_mastered',
            'exp_spent', 'step_choices_json', 'created_at', 'updated_at',
        ]));
        expect(columns(db, 'character_breakthroughs')).toEqual(expect.arrayContaining([
            'id', 'character_id', 'breakthrough_id', 'rank', 'exp_spent',
            'from_creation_pool', 'created_at', 'updated_at',
        ]));
    });

    it('is idempotent and preserves rows across re-migrations', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });
        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'elemental-affinity', expSpent: 50, fromCreationPool: true });

        migrate(db);
        migrate(db);

        expect(repo.getClasses(CHARACTER)).toHaveLength(1);
        expect(repo.getBreakthroughs(CHARACTER)).toHaveLength(1);
        expect(tableExists(db, 'character_classes_legacy')).toBe(false);
    });

    it('drops the legacy 5e class_definitions table (catalog replaces it)', () => {
        const db = freshDb();
        expect(tableExists(db, 'class_definitions')).toBe(false);
    });

    it('rebuilds a legacy 5e character_classes table, mapping rows onto the Lyrian schema', () => {
        const db = new Database(':memory:');
        db.pragma('foreign_keys = ON');
        // A database from before the Lyrian migration: characters (old schema),
        // 5e progression tables and rows already in place.
        db.exec(`
            CREATE TABLE characters (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                stats TEXT NOT NULL,
                hp INTEGER NOT NULL,
                max_hp INTEGER NOT NULL,
                ac INTEGER NOT NULL,
                level INTEGER NOT NULL,
                faction_id TEXT,
                behavior TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE class_definitions (
                name TEXT PRIMARY KEY,
                hit_die INTEGER NOT NULL DEFAULT 8,
                key_ability TEXT NOT NULL DEFAULT 'str',
                is_homebrew INTEGER NOT NULL DEFAULT 0,
                description TEXT,
                features TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE TABLE character_classes (
                character_id TEXT NOT NULL,
                class_name TEXT NOT NULL,
                level INTEGER NOT NULL DEFAULT 1,
                xp_invested INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (character_id, class_name),
                FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
            );
        `);
        seedCharacter(db, CHARACTER);
        db.prepare(`INSERT INTO character_classes (character_id, class_name, level, xp_invested)
                    VALUES (?, 'Fighter', 3, 300), (?, 'Abjurer', 9, 900)`).run(CHARACTER, CHARACTER);

        migrate(db);

        // Legacy rows land on the Lyrian columns: class_name -> class_id,
        // level-1 -> unlocked_step (clamped at 7), xp_invested -> exp_spent.
        const rows = db.prepare('SELECT class_id, tier, unlocked_step, is_mastered, exp_spent FROM character_classes ORDER BY class_id').all();
        expect(rows).toEqual([
            { class_id: 'Abjurer', tier: 1, unlocked_step: 7, is_mastered: 1, exp_spent: 900 },
            { class_id: 'Fighter', tier: 1, unlocked_step: 2, is_mastered: 0, exp_spent: 300 },
        ]);
        expect(tableExists(db, 'class_definitions')).toBe(false);
        expect(tableExists(db, 'character_classes_legacy')).toBe(false);

        // The rebuild itself must not repeat on the next open.
        migrate(db);
        expect(db.prepare('SELECT COUNT(*) AS n FROM character_classes').get()).toEqual({ n: 2 });
    });
});

describe('ClassProgressionRepo class tracks', () => {
    it('tracks multiple classes per character with tier-based unlock EXP', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);

        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });
        repo.unlockClass({ characterId: CHARACTER, classId: 'abjurer', tier: 2 });

        const classes = repo.getClasses(CHARACTER);
        expect(classes).toHaveLength(2);
        expect(classes.map((c) => c.classId).sort()).toEqual(['abjurer', 'fighter']);
        // Rulebook: unlock cost is tier x 100 EXP.
        expect(repo.getClass(CHARACTER, 'fighter')!.expSpent).toBe(100);
        expect(repo.getClass(CHARACTER, 'abjurer')!.expSpent).toBe(200);
        expect(repo.totalExpSpentOnClasses(CHARACTER)).toBe(300);
        expect(repo.getClass(CHARACTER, 'ghost')).toBeNull();
    });

    it('rejects unknown tiers and empty class ids', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        expect(() => repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 4 })).toThrow(/tier/);
        expect(() => repo.unlockClass({ characterId: CHARACTER, classId: '', tier: 1 })).toThrow(/classId/);
    });

    it('keeps ladder progress when a class is re-unlocked (no duplicate rows)', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });
        repo.advanceClassStep(CHARACTER, 'fighter', 1, 100);

        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });

        expect(repo.getClasses(CHARACTER)).toHaveLength(1);
        expect(repo.getClass(CHARACTER, 'fighter')!.unlockedStep).toBe(1);
    });

    it('advances steps sequentially 0..7 and marks the class Mastered at step 7', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });

        expect(repo.getClass(CHARACTER, 'fighter')!.unlockedStep).toBe(0);
        expect(repo.getClass(CHARACTER, 'fighter')!.isMastered).toBe(false);
        expect(repo.getMasteredClasses(CHARACTER)).toHaveLength(0);

        for (let step = 1; step <= CLASS_STEPS; step++) {
            repo.advanceClassStep(CHARACTER, 'fighter', step, 100);
            expect(repo.getClass(CHARACTER, 'fighter')!.unlockedStep).toBe(step);
        }

        const mastered = repo.getClass(CHARACTER, 'fighter')!;
        expect(mastered.isMastered).toBe(true);
        expect(repo.getMasteredClasses(CHARACTER).map((c) => c.classId)).toEqual(['fighter']);
        // Unlock cost (tier 1 x 100) + 7 steps x 100 EXP.
        expect(mastered.expSpent).toBe(100 + CLASS_STEPS * 100);
        expect(repo.totalExpSpentOnClasses(CHARACTER)).toBe(800);
    });

    it('enforces ordered advancement and the 7-step ladder limit', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: CHARACTER, classId: 'fighter', tier: 1 });
        repo.unlockClass({ characterId: CHARACTER, classId: 'abjurer', tier: 2 });

        // Skipping a step is rejected.
        expect(() => repo.advanceClassStep(CHARACTER, 'abjurer', 3, 100)).toThrow(/order/);
        // Unknown class is rejected.
        expect(() => repo.advanceClassStep(CHARACTER, 'ghost', 1, 100)).toThrow(/not unlocked/);
        // Past the 7th step is rejected.
        repo.advanceClassStep(CHARACTER, 'fighter', 1, 100);
        for (let step = 2; step <= CLASS_STEPS; step++) repo.advanceClassStep(CHARACTER, 'fighter', step, 100);
        expect(() => repo.advanceClassStep(CHARACTER, 'fighter', CLASS_STEPS + 1, 100)).toThrow(/7 steps|ladder/);
    });

    it('records per-step choices (stat/skill picks) in step_choices_json', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: CHARACTER, classId: 'trapper', tier: 1 });
        repo.advanceClassStep(CHARACTER, 'trapper', 1, 100);
        repo.advanceClassStep(CHARACTER, 'trapper', 2, 100, '+1 Fitness');

        expect(repo.getClass(CHARACTER, 'trapper')!.stepChoices).toEqual(['+1 Fitness']);
    });
});

describe('ClassProgressionRepo breakthroughs', () => {
    it('records a unique breakthrough once (rank 1, creation-pool funded)', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);

        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: '8-eyes--spiderfolk-', expSpent: 100, fromCreationPool: true });

        expect(repo.getBreakthrough(CHARACTER, '8-eyes--spiderfolk-')).toMatchObject({
            rank: 1,
            expSpent: 100,
            fromCreationPool: true,
        });
        expect(repo.getBreakthroughs(CHARACTER)).toHaveLength(1);
        expect(repo.getBreakthrough(CHARACTER, 'nope')).toBeNull();
        expect(repo.totalExpSpentOnBreakthroughs(CHARACTER)).toBe(100);
    });

    it('stacks ranks for repeatable breakthroughs and tracks the funding pool', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);

        // 'elemental-affinity' and 'language-training' are repeatable in the catalog.
        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'elemental-affinity', expSpent: 50, fromCreationPool: true });
        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'elemental-affinity', expSpent: 50, fromCreationPool: false });
        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'language-training', expSpent: 100, fromCreationPool: true });
        repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'language-training', expSpent: 100, fromCreationPool: false });

        const affinity = repo.getBreakthroughs(CHARACTER).filter((b) => b.breakthroughId === 'elemental-affinity');
        expect(affinity.map((b) => b.rank)).toEqual([1, 2]);
        // getBreakthrough returns the most recent acquisition.
        expect(repo.getBreakthrough(CHARACTER, 'elemental-affinity')!.rank).toBe(2);
        expect(repo.getBreakthrough(CHARACTER, 'elemental-affinity')!.fromCreationPool).toBe(false);
        const language = repo.getBreakthroughs(CHARACTER).filter((b) => b.breakthroughId === 'language-training');
        expect(language.map((b) => b.fromCreationPool)).toEqual([true, false]);
        expect(repo.totalExpSpentOnBreakthroughs(CHARACTER)).toBe(300);
    });

    it('rejects empty breakthrough ids and defaults to the normal EXP pool', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        expect(() => repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: '', expSpent: 50 })).toThrow(/breakthroughId/);

        const record = repo.recordBreakthrough({ characterId: CHARACTER, breakthroughId: 'language-training' });
        expect(record).toMatchObject({ rank: 1, expSpent: 0, fromCreationPool: false });
    });

    it('totals are zero for a character with no progression', () => {
        const db = freshDb();
        const repo = new ClassProgressionRepo(db);
        expect(repo.totalExpSpentOnClasses(CHARACTER)).toBe(0);
        expect(repo.totalExpSpentOnBreakthroughs(CHARACTER)).toBe(0);
        expect(repo.getClasses(CHARACTER)).toEqual([]);
        expect(repo.getBreakthroughs(CHARACTER)).toEqual([]);
    });
});