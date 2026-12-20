import type Database from 'better-sqlite3';
import type {
  LyrianPressuredTaskState,
  LyrianPressuredTaskStatus,
} from '../../engine/lyrian/pressured-task.js';
import type { LyrianSkillEncounterState } from '../../engine/lyrian/skill-encounter.js';

/**
 * Data layer for Lyrian Skill Encounters & Pressured Task Challenges
 * (v0.13.3, P5.4).
 *
 * Both engines are pure state machines (src/engine/lyrian/skill-encounter.ts,
 * src/engine/lyrian/pressured-task.ts); this repo persists their state as
 * JSON and mirrors the engine status into `status` so a campaign can list
 * active challenges without parsing state_json. The repo is the ONE WRITER of
 * both tables (migrations.ts owns the DDL; handlers never touch these tables
 * directly).
 *
 * The status mirror is derived on every write:
 * - Pressured task: state.status verbatim ('active' | 'cleared' | 'failed').
 * - Skill encounter: 'active' while ANY Event is active; otherwise 'cleared'
 *   when every Event is cleared, 'failed' otherwise (a mixed outcome — some
 *   Events solved, others failed — reads as a failed encounter; the canon
 *   shape is single-Event, so mixed only arises from GM multi-Event scenes).
 *   'paused' is the one non-derived value: pauseSkillEncounter() sets it for
 *   seeded scene templates (Turn-0 guard); the next engine write re-derives
 *   the mirror from the Events, so a paused encounter resumes as live.
 */

export interface PressuredTaskRecord {
  id: string;
  worldId: string;
  name: string;
  state: LyrianPressuredTaskState;
  status: LyrianPressuredTaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SkillEncounterRecord {
  id: string;
  worldId: string;
  name: string;
  state: LyrianSkillEncounterState;
  /** Derived from the Events' statuses (see the class comment), or 'paused'
   *  while a seeded scene template awaits its scene (pauseSkillEncounter). */
  status: 'active' | 'paused' | 'cleared' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export class SkillEncounterRepository {
  constructor(private db: Database.Database) {}

  // ---- Pressured Task challenges ----

  createPressuredTask(input: {
    id: string;
    worldId: string;
    name: string;
    state: LyrianPressuredTaskState;
  }): PressuredTaskRecord {
    this.db
      .prepare(
        `INSERT INTO pressured_tasks (id, world_id, name, state_json, status)
         VALUES (@id, @worldId, @name, @stateJson, @status)`,
      )
      .run({
        id: input.id,
        worldId: input.worldId,
        name: input.name,
        stateJson: JSON.stringify(input.state),
        status: input.state.status,
      });
    return this.getPressuredTask(input.id)!;
  }

  getPressuredTask(id: string): PressuredTaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM pressured_tasks WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? rowToPressuredTask(row) : null;
  }

  listPressuredTasks(worldId: string): PressuredTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM pressured_tasks WHERE world_id = ? ORDER BY created_at, id')
      .all(worldId) as Record<string, unknown>[];
    return rows.map(rowToPressuredTask);
  }

  /** Persist the engine's new state; the status mirror and updated_at follow the state. */
  updatePressuredTaskState(id: string, state: LyrianPressuredTaskState): PressuredTaskRecord {
    const result = this.db
      .prepare(
        `UPDATE pressured_tasks
         SET state_json = ?, status = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
      .run(JSON.stringify(state), state.status, id);
    if (result.changes === 0) throw new Error(`Pressured task not found: ${id}`);
    return this.getPressuredTask(id)!;
  }

  deletePressuredTask(id: string): boolean {
    return this.db.prepare('DELETE FROM pressured_tasks WHERE id = ?').run(id).changes > 0;
  }

  // ---- Skill encounters ----

  createSkillEncounter(input: {
    id: string;
    worldId: string;
    name: string;
    state: LyrianSkillEncounterState;
  }): SkillEncounterRecord {
    this.db
      .prepare(
        `INSERT INTO skill_encounters (id, world_id, name, state_json, status)
         VALUES (@id, @worldId, @name, @stateJson, @status)`,
      )
      .run({
        id: input.id,
        worldId: input.worldId,
        name: input.name,
        stateJson: JSON.stringify(input.state),
        status: deriveEncounterStatus(input.state),
      });
    return this.getSkillEncounter(input.id)!;
  }

  getSkillEncounter(id: string): SkillEncounterRecord | null {
    const row = this.db
      .prepare('SELECT * FROM skill_encounters WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? rowToSkillEncounter(row) : null;
  }

  listSkillEncounters(worldId: string): SkillEncounterRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skill_encounters WHERE world_id = ? ORDER BY created_at, id')
      .all(worldId) as Record<string, unknown>[];
    return rows.map(rowToSkillEncounter);
  }

  /** Persist the engine's new state; the status mirror and updated_at follow the state. */
  updateSkillEncounterState(id: string, state: LyrianSkillEncounterState): SkillEncounterRecord {
    const result = this.db
      .prepare(
        `UPDATE skill_encounters
         SET state_json = ?, status = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
      .run(JSON.stringify(state), deriveEncounterStatus(state), id);
    if (result.changes === 0) throw new Error(`Skill encounter not found: ${id}`);
    return this.getSkillEncounter(id)!;
  }

  deleteSkillEncounter(id: string): boolean {
    return this.db.prepare('DELETE FROM skill_encounters WHERE id = ?').run(id).changes > 0;
  }

  /**
   * Mark a skill encounter as a paused, not-yet-started template (the
   * seeder's Turn-0 guard, mirroring EncounterRepository.pause for combat).
   * The status mirror is re-derived from the Events on the next engine
   * write, so the encounter resumes as live on its first action.
   */
  pauseSkillEncounter(id: string): boolean {
    const result = this.db
      .prepare(`
        UPDATE skill_encounters
        SET status = 'paused', updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(id);
    return result.changes > 0;
  }
}

function deriveEncounterStatus(state: LyrianSkillEncounterState): 'active' | 'cleared' | 'failed' {
  if (state.events.some((e) => e.status === 'active')) return 'active';
  return state.events.every((e) => e.status === 'cleared') ? 'cleared' : 'failed';
}

function rowToPressuredTask(row: Record<string, unknown>): PressuredTaskRecord {
  return {
    id: row.id as string,
    worldId: row.world_id as string,
    name: row.name as string,
    state: JSON.parse(row.state_json as string) as LyrianPressuredTaskState,
    status: row.status as LyrianPressuredTaskStatus,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function rowToSkillEncounter(row: Record<string, unknown>): SkillEncounterRecord {
  return {
    id: row.id as string,
    worldId: row.world_id as string,
    name: row.name as string,
    state: JSON.parse(row.state_json as string) as LyrianSkillEncounterState,
    status: row.status as 'active' | 'paused' | 'cleared' | 'failed',
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}