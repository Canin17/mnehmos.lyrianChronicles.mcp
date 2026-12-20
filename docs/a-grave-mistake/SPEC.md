# A Grave Mistake Bundle — Seeding SPEC

*How `scripts/seed-a-grave-mistake.ts` seeds `docs/a-grave-mistake/a-grave-mistake-bootstrap.json` into the Lyrian MCP engine.*

This is the second premade-module bundle after Fort Caen (`docs/fort-caen/SPEC.md`). The pattern is identical — **one module, eight scenes, nine stat blocks, two skill encounters, two combat encounter presets** — with one addition: A Grave Mistake ships **two** seeded combat encounters (scene 5 ×1, scene 7 ×1), so the seeder loops `LYRIAN_ENCOUNTER_PRESETS` ids instead of hardcoding a single spawn.

---

## 1. The bundle contract

`a-grave-mistake-bootstrap.json` is the single input to the seeder. Top-level keys (mirrors the Fort Caen schema exactly):

| Key | Contents | Seed target |
|---|---|---|
| `version`, `generated_at` | Bundle metadata | Logged into the seed run; bump on bundle edits |
| `ruleset` | `"Lyrian Chronicles v0.13.3"` | Cross-checked against the loaded Lyrian catalog before seeding |
| `source` | `"Premade Module - A Grave Mistake"` | Provenance note on seeded records |
| `settlement` | The Woodcutter's House (hub) — pine forest outskirts between Rinka and Pinetree, Westria | POI (`type: settlement`) + narrative note |
| `locations` | 4 locations (pine forest approach, cliffside, forgotten cemetery, underground crypt) | POIs |
| `factions` | 4 factions (Adventurer's Guild Westria Star Branch, Cult of Heira, Merlin Academy of Magic, House Eckhart) | `narrative_manage.batch_add` (faction notes) |
| `npcs` | Eldric Holloway, Liliana Holloway, Tamasvie Murta (full printed Necromancer block), Lizbeth W. Blanche (letter-only) | `CharacterRepository` + `agent_manage` for the 3 `llm_bindable` NPCs |
| `bestiary` | Brute, Skeleton, Zombie, Ghoul, Wight [Grunt], Gargoyle [Heroic Elemental], Necromancer [Elite Humanoid], Skeletal Monstrosity, Wraith [Heroic Undead] — exact printed HP/AP/RP/Mana/Init/Dodge/Guard/main & sub stats/equipment/abilities | Lyrian enemy templates (`generateLyrianEnemy`) |
| `scenes` | 8 scenes with skill-check DCs mapped to Lyrian skills/Sub Stats, combat rosters, the Gargoyle Chase + Door Transcription skill encounters, branching endings A/B/C, full reward tables | `SceneRepository` (chained `previous_scene_id`) + Skill Encounter subsystem |
| `quests` + `rewards` | Main quest (Woodcutter investigation), Cult of Heira background thread, full Clim/EXP/Interlude Point reward tables | `QuestRepository` + reward grants on completion |
| `player_brief` | Trimmed day-one handout | `narrative_manage` handout note |

Every list entry carries `id`, `name`, `summary` plus structured detail fields. The seeder keys idempotency off `id`/exact-name lookups (and prefix scans for handler-generated encounter rows).

**Verbatim bestiary mirror:** every `bestiary` entry mirrors a `LYRIAN_ENEMY_PRESETS` entry with the matching `sourceId` (pinned by the seeder's validation and by `tests/data/creature-presets-lyrian.test.ts`'s A Grave Mistake mirror block). Printed danger levels `F+` (Ghoul, Wight) and `D+` (Wraith) map to the engine `F`/`D` bands — `LyrianDangerLevel` has no `+` suffixes.

## 2. Seeding flow

`scripts/seed-a-grave-mistake.ts` follows the `scripts/seed-fort-caen.ts` pattern — **bridge the bootstrap JSON to the live engine by invoking consolidated tool handlers in-process with a fabricated `SessionContext`** (`a-grave-mistake-seeder`):

1. **Load & validate.** Read `docs/a-grave-mistake/a-grave-mistake-bootstrap.json`; assert `ruleset === "Lyrian Chronicles v0.13.3"` and that the loaded catalog (`config/lyrian-v0.13.3-runtime.json`, `npm run lyrian:sync-runtime`) matches. Assert the entry counts (4 locations / 4 factions / 4 NPCs / 9 bestiary / 8 scenes / 2 quests). Assert every bestiary entry mirrors a preset and that `crypt_undead_horde` / `necromancer_ritual` are bound to scenes 5 / 7. Abort on mismatch.
2. **World + settlement & locations → POIs.** Create `a-grave-mistake-world` (100×100) and the hub + 4 locations as POIs (deterministic rough geography; north = up).
3. **NPCs → `CharacterRepository`.** Eldric, Liliana, and Lizbeth are profile-only NPCs (module ships no numeric stats — `stat_block: null`; 20 HP floor). Tamasvie Murta is created **from her full printed Necromancer block** (`stats` field: HP 88 / Mana 12; the printed AP/RP enemy-count formulas ride in the behavior text; printed type `Elite Humanoid` → `unitTier: heroic`).
4. **LLM binding → `agent_manage`.** Eldric, Liliana, and Tamasvie are `llm_bindable: true` (Tamasvie `autoOnTurn: true` — she drives the scene-7 climax). Their `personality`, `goals`, `weaknesses`, `voice_cues`, and printed blocks go into `agent_manage.add_secret`. Tamasvie's prompt must encode: the Grave Guard stance (no attack until within 15 ft of her minions), the ritual timer (1d6+2, minimum 5; threatened → flat 3), the final concession, and the `Kari . . . you . . . forgive me.` dying words.
5. **Bestiary → enemy templates.** Seed the 9 entries as enemy templates via `generateLyrianEnemy` + `buildLyrianEnemyCharacter` at party SC 1000 (the module creation preset), with the printed block + tactics + keyword refs in the behavior text. Categories `undead` / `elemental` / `humanoid` map to races via `LYRIAN_ENEMY_RACE_BY_CATEGORY`.
6. **Encounters → `spawn_manage.spawn_lyrian_encounter`.** Seed `crypt_undead_horde` (scene 5: 2× Zombie + 3× Skeleton + 1× Wight) and `necromancer_ritual` (scene 7: Necromancer + 2× Gargoyle + 1× Wight + 2× Ghoul + 2× Zombie). **Both are paused** (`EncounterRepository.pause` + `CombatManager.delete`) so no stray active combat appears on Turn 0 and `rest_manage` is not blocked (the Fort Caen lesson).
7. **Skill encounters → `skill_manage`.** The **Gargoyle Chase** (scene 3: Event HP `6 + 2 * (players - 2)`, Hazard Counter 5 — 4 if the Gargoyle was noticed, 3 turns, per-player one-skill rule, DC guidance 10/15/20) and the **Door Transcription** (scene 5: Event HP `3 + 2 * (players - 3)`, Hazard Counter 3, 2 AP cost, Inscription Journal +5 / Decipher Magic auto-success specials). Both carry `onCritFailHazardReduction: 1`.
8. **Quests & rewards → `QuestRepository`.** `quest-woodcutter-investigation` (main, giver Lizbeth, 3 objectives, scene order) and `quest-cult-of-heira` (background thread, prerequisite on the main quest). Headline rewards: 200 EXP + 1 Interlude Point per completing character; guaranteed Clim 350 (Eldric 100 + Association 250). The full conditional table (Necromancer Captured 250, item conversions, max 1,000 Clim each, story awards, Heira Morta sell-or-keep) rides in the quest description.
9. **Scenes → `SceneRepository`.** 8 scenes chained by `previous_scene_id`, each carrying `engineState` with order, location, NPCs, per-check DCs (Lyrian skill + Sub Stat + DC), combat rosters + encounter presets, rewards, and branching outcomes (Endings A/B/C).

### Idempotency & transactions

- Look up characters/locations/quests/scenes/skill encounters by exact `id` (and name where relevant) **before** create; encounter rows use prefix scans (`encounter-a-grave-mistake-<preset>-*`) because the spawn handler generates timestamped ids. Re-running must not duplicate.
- Every tool call is one SQLite transaction under the Unit-of-Work (`src/storage/unit-of-work.ts`): rolled back on throw or `isError`; in-memory state registers `onRollback()`; announcements go through `afterCommit()`.
- Run: `npx tsx scripts/seed-a-grave-mistake.ts [--db-path <path> | --db <path>] [--party-size <n>] [--bootstrap <path>]`.

## 3. What the seeder must NOT do

- No pantheon, bargain_ledger, timeline, daily_life, or `rpg_mcp_seeds` blocks — Bastion-campaign-specific, not in this bundle.
- No `character.origin` usage (removed cleanly in Phase 12 per ADR-006 Decision #3).
- No 5e vocabulary (the module prints **Clim** throughout — no gold→Clim conversion needed; no AC, spell slots, hit dice).
- Do not edit `docs/fort-caen/` or `scripts/seed-fort-caen.ts` (sibling-module isolation; zero overlap with `mod-skywrecked-heist`).

## 4. Module conversions the seeder inherits

From `00-module-a-grave-mistake.md` § Conversion Notes: Danger Levels `F+`/`D+` → engine `F`/`D` bands; `Type: Elite Humanoid` → heroic tier; the Necromancer's printed AP/RP enemy-count formulas → numeric base (4/6) with the formula kept in the stat block; the Gargoyle Chase hazard special (base 5 → "4" when noticed) and the Door Transcription "Door Health: 80 (minimum of 100)" contradiction kept verbatim; module skill names (`Awareness (Perception)`, `Presence (Negotiation)`, …) already print the Lyrian "Sub Stat (Skill)" notation and map 1:1 to v0.13.3 main skills; skill-encounter idea DCs Great/Average/Difficult → 10/15/20; the module's two internal year inconsistencies (726 vs 1730 P.W.) and the `Tamasive`/`Tamasvie` spelling drift kept as printed.

---

*End of SPEC. The bundle is the contract; the seeder is configuration.*