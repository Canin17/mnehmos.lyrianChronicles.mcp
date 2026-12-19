import type Database from 'better-sqlite3';

/**
 * Data layer for Lyrian Chronicles class tracks & breakthroughs (v0.13.3).
 *
 * A character may learn any number of classes; each is an ordered 7-step
 * ladder (rulebook: key abilities on unlock, then 7 abilities at 100 EXP each,
 * purchased in order). Learning all 7 marks the class Mastered. Breakthroughs
 * are EXP purchases with no class tree; repeatable ones stack a rank.
 *
 * Ids are catalog slugs (findLyrianClass / findLyrianBreakthrough resolve
 * them); this repo stays database-only, like every other repo here — the
 * handlers validate against the catalog before calling in.
 */

/** A Lyrian class ladder is key abilities plus 7 ordered steps; all 7 => Mastered. */
export const CLASS_STEPS = 7;

/** Rulebook: unlocking a class costs tier x 100 EXP (plus 1 interlude point, tracked by interludes). */
export const EXP_PER_CLASS_TIER = 100;

export interface LyrianClassProgress {
  characterId: string;
  /** Lyrian class slug; resolve via findLyrianClass() (src/content/lyrian-catalog.ts). */
  classId: string;
  /** 1-3; higher tiers cost more EXP and carry requirements. */
  tier: number;
  /** Ordered steps learned in the class ladder, 0..7. */
  unlockedStep: number;
  /** True once all 7 steps are learned. */
  isMastered: boolean;
  expSpent: number;
  /** Per-step choices recorded when advancing (e.g. stat/skill picks), in step order. */
  stepChoices: unknown[];
}

export interface LyrianBreakthroughProgress {
  id: number;
  characterId: string;
  /** Lyrian breakthrough slug; resolve via findLyrianBreakthrough(). */
  breakthroughId: string;
  /** Acquisition number; repeatable breakthroughs stack ranks 1, 2, ... */
  rank: number;
  expSpent: number;
  /** True when bought with the 300 EXP character-creation breakthrough pool. */
  fromCreationPool: boolean;
}

export class ClassProgressionRepo {
  constructor(private db: Database.Database) {}

  // ---- class tracks ----

  getClasses(characterId: string): LyrianClassProgress[] {
    const rows = this.db
      .prepare('SELECT * FROM character_classes WHERE character_id = ? ORDER BY class_id')
      .all(characterId) as Record<string, unknown>[];
    return rows.map(rowToClassProgress);
  }

  getClass(characterId: string, classId: string): LyrianClassProgress | null {
    const row = this.db
      .prepare('SELECT * FROM character_classes WHERE character_id = ? AND class_id = ?')
      .get(characterId, classId) as Record<string, unknown> | undefined;
    return row ? rowToClassProgress(row) : null;
  }

  /**
   * Unlock a class at an interlude: 1 interlude point + tier x 100 EXP by
   * default (pass expSpent to override, e.g. a mentor-taught class).
   * Re-unlocking an already-tracked class refreshes the tier but keeps the
   * ladder progress (rulebook: duplicate abilities refund, the track persists).
   */
  unlockClass(record: {
    characterId: string;
    classId: string;
    tier: number;
    expSpent?: number;
    stepChoices?: unknown[];
  }): LyrianClassProgress {
    if (!record.classId) throw new Error('classId is required');
    if (!Number.isInteger(record.tier) || record.tier < 1 || record.tier > 3) {
      throw new Error(`Class tier must be 1, 2 or 3 (got ${String(record.tier)})`);
    }
    this.db.prepare(
      `INSERT INTO character_classes (character_id, class_id, tier, exp_spent, step_choices_json)
       VALUES (@characterId, @classId, @tier, @expSpent, @stepChoices)
       ON CONFLICT(character_id, class_id) DO UPDATE SET
         tier = excluded.tier,
         updated_at = datetime('now')`
    ).run({
      characterId: record.characterId,
      classId: record.classId,
      tier: record.tier,
      expSpent: record.expSpent ?? record.tier * EXP_PER_CLASS_TIER,
      stepChoices: JSON.stringify(record.stepChoices ?? []),
    });
    return this.getClass(record.characterId, record.classId)!;
  }

  /**
   * Spend EXP to learn the next ordered step of a class ladder (100 EXP per
   * step per the rulebook; expDelta lets callers pass refunds/duplicates).
   * Steps must be learned in order; the 7th marks the class Mastered.
   * stepChoice records the option taken when a step offers a pick.
   */
  advanceClassStep(
    characterId: string,
    classId: string,
    nextStep: number,
    expDelta: number,
    stepChoice?: unknown,
  ): LyrianClassProgress {
    const current = this.getClass(characterId, classId);
    if (!current) throw new Error(`Class not unlocked: ${characterId}/${classId}`);
    if (nextStep !== current.unlockedStep + 1) {
      throw new Error(
        `Class steps must be advanced in order: ${classId} is at step ${current.unlockedStep}, next must be ${current.unlockedStep + 1}`,
      );
    }
    if (nextStep > CLASS_STEPS) {
      throw new Error(`Class ladder has ${CLASS_STEPS} steps: cannot advance ${classId} to step ${nextStep}`);
    }
    const stepChoices = [...current.stepChoices];
    if (stepChoice !== undefined) stepChoices.push(stepChoice);
    this.db.prepare(
      `UPDATE character_classes SET
         unlocked_step = @nextStep,
         exp_spent = exp_spent + @expDelta,
         step_choices_json = @stepChoices,
         is_mastered = @isMastered,
         updated_at = datetime('now')
       WHERE character_id = @characterId AND class_id = @classId`,
    ).run({
      characterId,
      classId,
      nextStep,
      expDelta,
      stepChoices: JSON.stringify(stepChoices),
      isMastered: nextStep === CLASS_STEPS ? 1 : 0,
    });
    return this.getClass(characterId, classId)!;
  }

  getMasteredClasses(characterId: string): LyrianClassProgress[] {
    const rows = this.db
      .prepare('SELECT * FROM character_classes WHERE character_id = ? AND is_mastered = 1 ORDER BY class_id')
      .all(characterId) as Record<string, unknown>[];
    return rows.map(rowToClassProgress);
  }

  totalExpSpentOnClasses(characterId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(exp_spent), 0) AS total FROM character_classes WHERE character_id = ?')
      .get(characterId) as { total: number };
    return row.total;
  }

  // ---- breakthroughs ----

  getBreakthroughs(characterId: string): LyrianBreakthroughProgress[] {
    const rows = this.db
      .prepare('SELECT * FROM character_breakthroughs WHERE character_id = ? ORDER BY id')
      .all(characterId) as Record<string, unknown>[];
    return rows.map(rowToBreakthroughProgress);
  }

  /** The most recent acquisition of a breakthrough (highest rank), or null. */
  getBreakthrough(characterId: string, breakthroughId: string): LyrianBreakthroughProgress | null {
    const row = this.db
      .prepare(
        'SELECT * FROM character_breakthroughs WHERE character_id = ? AND breakthrough_id = ? ORDER BY rank DESC, id DESC LIMIT 1',
      )
      .get(characterId, breakthroughId) as Record<string, unknown> | undefined;
    return row ? rowToBreakthroughProgress(row) : null;
  }

  /**
   * Record buying a breakthrough (cost per catalog; no interlude point).
   * Repeatable breakthroughs stack: each recording bumps the rank (1st, 2nd,
   * ...); unique ones are simply recorded once. fromCreationPool marks the
   * 300 EXP character-creation pool vs. the normal EXP pool.
   */
  recordBreakthrough(record: {
    characterId: string;
    breakthroughId: string;
    expSpent?: number;
    fromCreationPool?: boolean;
  }): LyrianBreakthroughProgress {
    if (!record.breakthroughId) throw new Error('breakthroughId is required');
    const existing = this.db
      .prepare(
        'SELECT COALESCE(MAX(rank), 0) AS maxRank FROM character_breakthroughs WHERE character_id = ? AND breakthrough_id = ?',
      )
      .get(record.characterId, record.breakthroughId) as { maxRank: number };
    const rank = existing.maxRank + 1;
    this.db.prepare(
      `INSERT INTO character_breakthroughs (character_id, breakthrough_id, rank, exp_spent, from_creation_pool)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(record.characterId, record.breakthroughId, rank, record.expSpent ?? 0, record.fromCreationPool ? 1 : 0);
    const row = this.db
      .prepare(
        'SELECT * FROM character_breakthroughs WHERE character_id = ? AND breakthrough_id = ? AND rank = ?',
      )
      .get(record.characterId, record.breakthroughId, rank) as Record<string, unknown> | undefined;
    return rowToBreakthroughProgress(row!);
  }

  totalExpSpentOnBreakthroughs(characterId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(exp_spent), 0) AS total FROM character_breakthroughs WHERE character_id = ?')
      .get(characterId) as { total: number };
    return row.total;
  }
}

function rowToClassProgress(row: Record<string, unknown>): LyrianClassProgress {
  let stepChoices: unknown[] = [];
  try {
    stepChoices = JSON.parse((row.step_choices_json as string) || '[]');
  } catch {
    stepChoices = [];
  }
  return {
    characterId: row.character_id as string,
    classId: row.class_id as string,
    tier: row.tier as number,
    unlockedStep: row.unlocked_step as number,
    isMastered: !!row.is_mastered,
    expSpent: row.exp_spent as number,
    stepChoices,
  };
}

function rowToBreakthroughProgress(row: Record<string, unknown>): LyrianBreakthroughProgress {
  return {
    id: row.id as number,
    characterId: row.character_id as string,
    breakthroughId: row.breakthrough_id as string,
    rank: row.rank as number,
    expSpent: row.exp_spent as number,
    fromCreationPool: !!row.from_creation_pool,
  };
}