import type Database from 'better-sqlite3';

/**
 * Lyrian Chronicles class tracks & breakthroughs (v0.13.3, ADR-006 Phase 4).
 *
 * Canon (rulebook v0.13.3 "Classes, Abilities & Breakthroughs"):
 *  - Unlocking a class costs 1 interlude point + tier x 100 EXP; the class then
 *    has key abilities plus 7 ordered ability steps. All 7 learned => Mastered.
 *  - Breakthroughs cost EXP (no interlude point), are taken once unless the
 *    catalog marks them repeatable; character creation grants a 300 EXP pool
 *    spendable only on breakthroughs.
 *
 * `class_id` / `breakthrough_id` store catalog slugs, resolvable with
 * findLyrianClass() / findLyrianBreakthrough() (src/content/lyrian-catalog.ts);
 * class ladders live in the catalog as `progression.step1..step7`.
 *
 * Idempotent; safe on every startup. Wire into migrate() in migrations.ts:
 *   import { migrateClassProgression } from './migrations.class-progression.js';
 *   // ...at the end of migrate():
 *   migrateClassProgression(db);
 */
export function migrateClassProgression(db: Database.Database): void {
  migrateCharacterClasses(db);
  migrateCharacterBreakthroughs(db);
  // 5e leftover: class definitions now live in the Lyrian runtime catalog
  // (188 classes, tiers 1-3), so the homebrew definitions table is gone.
  db.exec('DROP TABLE IF EXISTS class_definitions;');
}

/**
 * Legacy 5e databases carry `character_classes` with (class_name, level,
 * xp_invested). Rebuild them onto the Lyrian columns, keeping the rows:
 * class_name -> class_id, level-1 -> unlocked_step (clamped to the 7-step
 * ladder), xp_invested -> exp_spent. Tier defaults to 1 — legacy rows predate
 * Lyrian tier data; callers can re-resolve it via the catalog.
 */
function migrateCharacterClasses(db: Database.Database): void {
  const cols = tableColumns(db, 'character_classes');
  if (cols === null) {
    createCharacterClasses(db);
    return;
  }
  if (cols.includes('unlocked_step')) return; // already the Lyrian schema

  db.exec('ALTER TABLE character_classes RENAME TO character_classes_legacy;');
  createCharacterClasses(db);
  db.exec(`
    INSERT INTO character_classes
      (character_id, class_id, tier, unlocked_step, is_mastered, exp_spent, created_at, updated_at)
    SELECT
      character_id,
      class_name,
      1,
      MIN(MAX(level - 1, 0), 7),
      CASE WHEN MIN(MAX(level - 1, 0), 7) >= 7 THEN 1 ELSE 0 END,
      xp_invested,
      created_at,
      updated_at
    FROM character_classes_legacy;
  `);
  db.exec('DROP TABLE character_classes_legacy;');
}

function createCharacterClasses(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS character_classes (
      character_id TEXT NOT NULL,
      class_id TEXT NOT NULL,             -- Lyrian class slug; findLyrianClass() resolves it
      tier INTEGER NOT NULL DEFAULT 1 CHECK (tier IN (1, 2, 3)),
      -- Canonical backstop: RB L132 "7 levels of normal abilities" (audit §2.1:
      -- 188/188 uniform). The repo caps at the catalog-derived ladderLength;
      -- widen + rebuild here only if a class ever exceeds 7 steps.
      unlocked_step INTEGER NOT NULL DEFAULT 0 CHECK (unlocked_step BETWEEN 0 AND 7),
      is_mastered INTEGER NOT NULL DEFAULT 0 CHECK (is_mastered IN (0, 1)),
      exp_spent INTEGER NOT NULL DEFAULT 0,
      step_choices_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (character_id, class_id),
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
  `);
}

function migrateCharacterBreakthroughs(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS character_breakthroughs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id TEXT NOT NULL,
      breakthrough_id TEXT NOT NULL,     -- Lyrian breakthrough slug; findLyrianBreakthrough() resolves it
      rank INTEGER NOT NULL DEFAULT 1,   -- repeatable breakthroughs stack: 1st, 2nd, ...
      exp_spent INTEGER NOT NULL DEFAULT 0,
      from_creation_pool INTEGER NOT NULL DEFAULT 0 CHECK (from_creation_pool IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_character_breakthroughs_character ON character_breakthroughs(character_id);
  `);
}

function tableColumns(db: Database.Database, table: string): string[] | null {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return null;
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}