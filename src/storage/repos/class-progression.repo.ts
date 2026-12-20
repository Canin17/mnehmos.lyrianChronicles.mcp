import type Database from 'better-sqlite3';

/**
 * Data layer for Lyrian Chronicles class tracks & breakthroughs (v0.13.3).
 *
 * A character may learn any number of classes; each is an ordered 7-step
 * ladder (rulebook: key abilities on unlock, then 7 abilities at 100 EXP each,
 * purchased in order). Learning all 7 marks the class Mastered. Breakthroughs
 * are EXP purchases with no class tree; repeatable ones stack a rank.
 *
 * Terminology (audit docs/audit-class-tiers-levels-requirements.md §1):
 *  - A CHARACTER has no level — power is EXP (current) + Spirit Core (total
 *    EXP spent). The legacy 5e `level` column is unrelated to classes.
 *  - A CLASS TIER (1–3) is the unlock gate: tier x 100 EXP + 1 Interlude
 *    Point, plus requirements. It is never a level.
 *  - INTERNAL CLASS LEVELS are the ordered ladder steps (0–7) purchased
 *    within one class — the rulebook's "7 levels of normal abilities"
 *    (RB L132). `unlockedStep`/`internalLevel` track them; level 7 (the
 *    "Ultimate Ability", the rulebook's Secret Art) => Mastered.
 *
 * Ids are catalog slugs (findLyrianClass / findLyrianBreakthrough resolve
 * them); this repo stays database-only, like every other repo here — the
 * handlers validate against the catalog before calling in.
 */

/**
 * A Lyrian class ladder is key abilities plus 7 ordered internal class
 * levels (steps); all 7 => Mastered. Audit §2.1
 * (docs/audit-class-tiers-levels-requirements.md) verified ALL 188 v0.13.3
 * catalog classes carry the uniform 7-step ladder, so this is the canonical
 * default; a class with a different step count passes its catalog-derived
 * length via advanceClassStep's maxSteps (lyrianClassLadderLength).
 */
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
  /** Alias of unlockedStep under the rulebook's term: the INTERNAL CLASS
   *  LEVEL — how many of the class's 7 ladder levels ("7 levels of normal
   *  abilities", RB L132) the character has learned (0 = fresh unlock,
   *  7 = Mastered). Per-class, never a character level: Lyrian characters
   *  have none (EXP + Spirit Core is character power). */
  internalLevel: number;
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
   * Spend EXP to learn the next ordered INTERNAL CLASS LEVEL (ladder step)
   * of a class (100 EXP per step per the rulebook; expDelta lets callers
   * pass refunds/duplicates). Steps must be learned in order; the final
   * level (7 on the uniform v0.13.3 ladder) marks the class Mastered.
   * stepChoice records the option taken when a step offers a pick;
   * maxSteps is the class's catalog-derived ladder length (default
   * CLASS_STEPS — audit §2.1: all 188 v0.13.3 classes are uniform 7-step).
   */
  advanceClassStep(
    characterId: string,
    classId: string,
    nextStep: number,
    expDelta: number,
    stepChoice?: unknown,
    maxSteps: number = CLASS_STEPS,
  ): LyrianClassProgress {
    const current = this.getClass(characterId, classId);
    if (!current) throw new Error(`Class not unlocked: ${characterId}/${classId}`);
    if (nextStep !== current.unlockedStep + 1) {
      throw new Error(
        `Class ladder must be advanced in order: ${classId} is at internal level ${current.unlockedStep}, next must be ${current.unlockedStep + 1}`,
      );
    }
    if (nextStep > maxSteps) {
      throw new Error(`Class ladder has ${maxSteps} internal levels (steps): cannot advance ${classId} to level ${nextStep}`);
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
      isMastered: nextStep === maxSteps ? 1 : 0,
    });
    return this.getClass(characterId, classId)!;
  }

  getMasteredClasses(characterId: string): LyrianClassProgress[] {
    const rows = this.db
      .prepare('SELECT * FROM character_classes WHERE character_id = ? AND is_mastered = 1 ORDER BY class_id')
      .all(characterId) as Record<string, unknown>[];
    return rows.map(rowToClassProgress);
  }

  /**
   * Portable import (character_manage:import_character): restore a class
   * track row verbatim — tier, unlocked ladder step, mastery, EXP and the
   * recorded step choices — as one upsert. Replaying unlockClass +
   * advanceClassStep cannot reproduce a snapshot: the per-step EXP split and
   * which steps recorded a choice are not stored per step, and a hand-edited
   * snapshot may disagree with the engine's mastery rule.
   */
  restoreClassProgress(record: {
    characterId: string;
    classId: string;
    tier: number;
    unlockedStep: number;
    isMastered: boolean;
    expSpent: number;
    stepChoices: unknown[];
  }): LyrianClassProgress {
    this.db.prepare(
      `INSERT INTO character_classes (character_id, class_id, tier, unlocked_step, is_mastered, exp_spent, step_choices_json)
       VALUES (@characterId, @classId, @tier, @unlockedStep, @isMastered, @expSpent, @stepChoices)
       ON CONFLICT(character_id, class_id) DO UPDATE SET
         tier = excluded.tier,
         unlocked_step = excluded.unlocked_step,
         is_mastered = excluded.is_mastered,
         exp_spent = excluded.exp_spent,
         step_choices_json = excluded.step_choices_json,
         updated_at = datetime('now')`,
    ).run({
      characterId: record.characterId,
      classId: record.classId,
      tier: record.tier,
      unlockedStep: record.unlockedStep,
      isMastered: record.isMastered ? 1 : 0,
      expSpent: record.expSpent,
      stepChoices: JSON.stringify(record.stepChoices),
    });
    return this.getClass(record.characterId, record.classId)!;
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
    // The internal class level IS the learned-step count (alias for callers
    // that speak the rulebook's "levels of normal abilities" vocabulary).
    internalLevel: row.unlocked_step as number,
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