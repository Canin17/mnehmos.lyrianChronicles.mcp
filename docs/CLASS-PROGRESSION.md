# Class Tracks & Breakthroughs (Lyrian Chronicles v0.13.3)

Per-character class progression per ADR-006 (clean break from the 5e
`hit_die`/`key_ability` progression layer). Canon: rulebook v0.13.3
"Classes, Abilities & Breakthroughs".

## Rules

- **Classes** (188 in the catalog, tiers 1–3): unlocking one at an interlude
  costs **1 interlude point + tier x 100 EXP**. The class then has key
  abilities plus **7 ordered ability steps** (100 EXP each, purchased in
  order). Steps 2/4/6 are usually stat/skill picks — record the choice taken.
  Learning all 7 marks the class **Mastered**.
- **Breakthroughs** (90 in the catalog): EXP purchases with no class tree and
  no interlude point. Taken **once** unless the catalog marks them
  `repeatable` (11 of 90 are). Character creation grants a **300 EXP pool**
  spendable only on breakthroughs; later purchases come from normal EXP.
- Class ladders live in the catalog as `progression.step1..step7`
  (`config/lyrian-v0.13.3-runtime.json`, queried via
  `src/content/lyrian-catalog.ts`). The database stores *character progress*,
  not definitions.

## Data model

**`character_classes`** — one row per character/class:
`(character_id, class_id)` PK, `tier` (1–3), `unlocked_step` (0–7),
`is_mastered` (0/1), `exp_spent`, `step_choices_json` (per-step picks, in
step order), timestamps, FK to `characters`. `class_id` is a catalog **slug**
(`findLyrianClass()` resolves it).

**`character_breakthroughs`** — one row per acquisition:
`id`, `character_id`, `breakthrough_id` (catalog slug), `rank` (repeatable
breakthroughs stack 1, 2, …), `exp_spent`, `from_creation_pool` (0/1),
timestamps, FK to `characters`.

## Migration

`src/storage/migrations.class-progression.ts` — `migrateClassProgression(db)`,
wired at the end of `migrate()` in `migrations.ts`. Idempotent; also rebuilds
legacy 5e databases in place (`class_name` → `class_id`, `level-1` →
`unlocked_step` clamped to 7, `xp_invested` → `exp_spent`, tier defaults to 1)
and drops the old `class_definitions` table (the catalog replaces it).

## Code

- `src/storage/repos/class-progression.repo.ts` — `ClassProgressionRepo`:
  `getClasses` / `getClass` / `unlockClass` (default cost tier x 100 EXP) /
  `advanceClassStep` (ordered, 100 EXP/step, master at 7, records step
  choices) / `getMasteredClasses` / `getBreakthroughs` / `getBreakthrough`
  (latest rank) / `recordBreakthrough` (auto-stacking rank) /
  `totalExpSpentOnClasses` / `totalExpSpentOnBreakthroughs`.
- `tests/storage/class-progression.repo.test.ts` — schema, legacy rebuild,
  ladder advancement 0–7, mastery, repeatable/unique breakthroughs,
  creation-pool tracking, idempotency.

## Tool surface (later Phase 4 task)

Handlers in `character-manage.ts` should validate against the catalog
(`findLyrianClass` / `findLyrianBreakthrough`: tier, cost, `repeatable`,
requirements, ladder steps) and call the repo — the repo is database-only,
like every other repo here. Interlude points stay with the interlude system
(Phase 10).