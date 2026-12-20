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

## Terminology — tier vs internal class level vs character power

Three distinct axes; none of them is a character level (audit
`docs/audit-class-tiers-levels-requirements.md` §1.3):

- **Character**: Lyrian characters have **no overall character level**.
  Character power is EXP (current) + **Spirit Core** (total EXP spent;
  9999 spend cap until the Skybound Trial). The legacy 5e `level` column /
  `level_up` action is for unmigrated 5e rows only.
- **Class tier (1–3)**: the class's own **unlock gate** — tier x 100 EXP +
  1 Interlude Point, plus the class requirements. A tier is never a level
  and never scales with a class's ladder.
- **Internal class level (0–7)**: the ordered ladder a character purchases
  *within one class* — the rulebook's "7 levels of normal abilities"
  (RB L132). Levels 1/3/5 are True Abilities, 2/4/6 passive stat/skill
  picks, level 7 the class's **Ultimate Ability** (engine/catalog term; the
  rulebook's term is **Secret Art** — audit N1: 76/188 step-7 abilities are
  literally named "Secret Art: …", and the catalog `isSecretArt` flag is
  dead — the keyword carries it). Level 7 = **Mastered**.

The ladder length is **catalog-derived**, not assumed:
`lyrianClassLadderLength()` (lyrian-progression.service.ts) counts the
class's populated `progression.step1..step7` fields; audit §2.1 verified
all 188 v0.13.3 classes are uniform 7-step, and
`ClassProgressionRepo.advanceClassStep` caps advancement at the derived
length (default `CLASS_STEPS`). The `character_classes` row exposes the
learned count as both `unlocked_step` and its rulebook-vocabulary alias
`internalLevel` (`LyrianClassProgress.internalLevel`).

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