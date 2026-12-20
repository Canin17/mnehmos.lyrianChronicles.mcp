# The Web Of Lies — Seeding SPEC

How `scripts/seed-the-web-of-lies.ts` turns `the-web-of-lies-bootstrap.json` into a campaign database. Same pattern as `docs/skywrecked-heist/SPEC.md` (and `docs/fort-caen/SPEC.md`, P12.5), scaled to this module.

## Inputs

- `docs/the-web-of-lies/00-module-the-web-of-lies.md` — the faithful module conversion (scenes, monsters, NPC profiles, stat blocks, conversion notes).
- `docs/the-web-of-lies/the-web-of-lies-bootstrap.json` — the machine-readable bundle: world, settlement (the Fairy Dust Tavern), 5 locations, 4 factions, 3 NPCs, 8 bestiary entries, 7 scenes, 2 quests, rewards, player brief.
- `config/lyrian-v0.13.3-runtime.json` — the Lyrian catalog (v0.13.3). The seeder aborts if the catalog provenance isn't `0.13.3`.

## Seeding flow (one unit of work — `atomic()`)

1. **Resolve the DB** — `--db-path` / `--db` (or `RPG_MCP_DB_PATH` / appdata default); `getDb()`/`useSingleUserDatabase()`, then `migrate()`.
2. **Load + validate the bundle** — ruleset `Lyrian Chronicles v0.13.3`, catalog provenance 0.13.3, counts (5 locations / 4 factions / 3 NPCs / 8 bestiary / 7 scenes / 2 quests), every bestiary entry mirrors a `LYRIAN_ENEMY_PRESETS` entry, the three encounter presets bound to their scenes (scene 3 / 4 / 6), keyword refs resolved against the catalog (module-only strings like the Giant Spider's printed `R00t` kept verbatim with the mapping logged).
3. **World** — `WorldRepository.create` with the deterministic id `the-web-of-lies-world` (idempotent via `findById`).
4. **Locations** — settlement + 5 POIs via `PoiRepository` (deterministic ids from the bootstrap; the module prints no coordinates, so the seeder uses deterministic rough geography — north = up, party starts at the Fairy Dust Tavern, south-east of Sylvan).
5. **NPCs** — all three are **profile-only** (the module prints no numeric stat blocks): Haldren Valeryn (High Fae, fae), Enri Maruege (Catfolk, chimera), Rudell Farhant (Ancient Marionette, youkai) via `CharacterRepository` — engine HP floor 20; their combat forms are the bestiary generic blocks (`stat_block_ref`: animal-summoner / rogue / assassin). Haldren is the quest giver (750 Clim offer; DC 15 Negotiation → 300 upfront).
6. **Agents + secrets** — all three NPCs are `llm_bindable`: `agent_manage.create` (model via `resolveCharacterCompetency` — no printed sub-stats → reasonless tier for all; Haldren `autoOnTurn: true` — he drives the Part 2 climax + the Arachnera transformation) + `agent_manage.add_secret` for role/personality/goals/weaknesses/voice cues; Haldren additionally gets the true identity (Malias Cain) + Curse of Arachnera + Faerie Flash II + the demand speech as a `critical` secret; Enri gets the forged certificate + Night Vision; Rudell gets the Assassin's Greed + Thermal Vision + the surrender/escape behavior.
7. **Bestiary templates** — the 8-monster roster via `generateLyrianEnemy(preset.id, { partySpiritCore: 1000 })` + `buildLyrianEnemyCharacter` + `CharacterRepository.create`, behavior carrying the printed block + tactics + keyword refs (deterministic `the-web-of-lies-enemy-*` ids). The module prints no monster races — the category map applies (beast → Beast, bandit → Human). Printed blocks stay verbatim even outside the tier bands (Rogue 11, Animal Summoner 17, Arachnera 20).
8. **Narrative notes** — settlement (the Herbalist's Request, the Assassin's Watch, events with skill checks), 4 factions, and the player brief via `narrative_manage batch_add` (tag-scan idempotency).
9. **Encounters** — `spawn_manage` with the `giant_spider_ambush` (scene 3), `resting_camp_assassin` (scene 4), and `chasm_of_malice` (scene 6) presets at party SC 1000 (all easy — the rosters' party-balance cost), then **pause** each (`EncounterRepository.pause`) + delete the CombatManager state, so pre-seeded encounters never block `rest_manage` and no stray active combat appears on Turn 0.
10. **Skill encounter** — the Great Escape (`great-escape`) via `skill_manage encounter_create`: Event `The Great Escape` with HP `7 + 1 * (players - 2)` (the module's "7 (2 players, +1 per additional player)" — exported as `greatEscapeEventHp`), Hazard Counter 3 (fail state at 0; "On Turn: Reduce the Hazard Counter by 1" → `onTurnHazardReduction: 1`; "On Critical Failure: Reduce the Hazard counter by 1" → `onCritFailHazardReduction: 1`), DC 15 (the average_idea tier of the printed 10/15/20/25 guidance), `onTurn`/`onFail`/`onCritFail` from the module, the Character Injuries Table + the three escape turns in the description, party-size placeholder participants.
11. **Quests** — `quest-herbalists-expedition` (main: 5 objectives, the full reward table in the description; `rewards.experience = 200` — the printed advancement, `clim = 1000` — the printed Maximum Clim total each, `interludePoints = 0`) + `quest-ancient-malice` (background thread, prerequisite-linked — the Secret Ending's fiendish lodestone investigation). Status `available`; the GM assigns at the table.
12. **Scenes** — all 7 scenes via `SceneRepository` (deterministic ids, chained `previous_scene_id`, `engineState` carrying the verbatim module data: `skillChecks`, rosters, rewards, branching outcomes, the skill-encounter block).

## Idempotency

Every surface is re-runnable: deterministic ids (`the-web-of-lies-world`, `the-web-of-lies-npc-*`, `the-web-of-lies-enemy-*`, bootstrap scene/quest ids, `great-escape`) with `findById` guards; encounters via the `encounter-the-web-of-lies-<preset>-` id prefix scan; notes via tag scans. A second `seedTheWebOfLies()` on the same DB duplicates nothing (pinned in `tests/scripts/seed-the-web-of-lies.test.ts`).

## Running

```bash
npx tsx scripts/seed-the-web-of-lies.ts --db-path <path> [--party-size <n>] [--bootstrap <path>]
```

## Tests

- `tests/scripts/seed-the-web-of-lies.test.ts` — fresh-`:memory:` seed conformance (all surfaces above), paused-encounter rest gate, partySize option, ruleset drift, CLI parsing, re-run idempotency.
- `tests/docs/the-web-of-lies-bootstrap.test.ts` — bundle contract: metadata, zero residue, settlement/locations/factions/NPCs, exact stat blocks mirrored by `LYRIAN_ENEMY_PRESETS`, scene order + skill-check DCs + Great Escape parameters, quest/reward tables, player brief, companion docs.