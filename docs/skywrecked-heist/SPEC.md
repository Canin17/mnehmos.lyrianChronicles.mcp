# Skywrecked Heist — Seeding SPEC

How `scripts/seed-skywrecked-heist.ts` turns `skywrecked-heist-bootstrap.json` into a campaign database. Same pattern as `docs/fort-caen/SPEC.md` (P12.5), scaled to this module.

## Inputs

- `docs/skywrecked-heist/00-module-skywrecked-heist.md` — the faithful module conversion (scenes, crew, stat blocks, conversion notes).
- `docs/skywrecked-heist/skywrecked-heist-bootstrap.json` — the machine-readable bundle: world, settlement (the Vengeance Gale skyship), 10 locations, 4 factions, 2 NPCs, 6 bestiary entries, 7 scenes, 2 quests, rewards, player brief.
- `config/lyrian-v0.13.3-runtime.json` — the Lyrian catalog (v0.13.3). The seeder aborts if the catalog provenance isn't `0.13.3`.

## Seeding flow (one unit of work — `atomic()`)

1. **Resolve the DB** — `--db-path` / `--db` (or `RPG_MCP_DB_PATH` / appdata default); `getDb()`/`useSingleUserDatabase()`, then `migrate()`.
2. **Load + validate the bundle** — ruleset `Lyrian Chronicles v0.13.3`, catalog provenance 0.13.3, counts (10 locations / 4 factions / 2 NPCs / 6 bestiary / 7 scenes / 2 quests), every bestiary entry mirrors a `LYRIAN_ENEMY_PRESETS` entry, both encounter presets bound to their scenes, keyword refs resolved against the catalog (module-only strings like `wind` kept verbatim with the mapping logged).
3. **World** — `WorldRepository.create` with the deterministic id `skywrecked-heist-world` (idempotent via `findById`).
4. **Locations** — settlement + 10 POIs via `PoiRepository` (deterministic ids from the bootstrap; the module prints no coordinates, so the seeder uses deterministic rough geography — north = up, party starts at the Guild Hall).
5. **NPCs** — Fyerra Volund (profile-only, engine HP floor 20) + Captain Slarix (exact printed Lyrian block: HP 50, AP 5, RP 10, Mana 11, Init +8, Evasion 15 / Guard 3 / Dodge 31 / Block 6, Focus 8 / Power 5 / Agility 8 / Toughness 6, boss tier) via `CharacterRepository`. Printed crew races (Salamander etc.) override the category map's Human.
6. **Agents + secrets** — both NPCs are `llm_bindable`: `agent_manage.create` (model via `resolveCharacterCompetency` — no printed sub-stats → reasonless tier for both; Slarix `autoOnTurn: true`) + `agent_manage.add_secret` for role/personality/goals/weaknesses/voice cues; Slarix additionally gets the Spark the Fuse reaction + Fyerra history as a `critical` secret.
7. **Bestiary templates** — the 6-crew roster via `generateLyrianEnemy(preset.id, { partySpiritCore: 5000 })` + `buildLyrianEnemyCharacter` + `CharacterRepository.create`, behavior carrying the printed block + tactics + keyword refs (deterministic `skywrecked-enemy-*` ids).
8. **Narrative notes** — settlement (fuse array, supply runs, events with skill checks), 4 factions, and the player brief via `narrative_manage batch_add` (tag-scan idempotency).
9. **Encounters** — `spawn_manage` with the `land_pirate_crew` (scene 4, deadly) and `bomb_deck_defense` (scene 5, easy) presets at party SC 5000, then **pause** each (`EncounterRepository.pause`) + delete the CombatManager state, so pre-seeded encounters never block `rest_manage` and no stray active combat appears on Turn 0.
10. **Skill encounter** — the Bomb Puzzle (`bomb-puzzle`) via `skill_manage encounter_create`: Event `skycore-bomb` with HP 3 (successes required, cleared at 0), Hazard Counter 3 (failures allowed, failed at 0), DC 14 (Artifice — the primary disarm skill), `onTurn`/`onFail`/`onCritFail` from the module, party-size placeholder participants.
11. **Quests** — `quest-reclaim-vengeance-gale` (main: 5 objectives, the full 5,000 Clim per PC reward table in the description; `rewards.clim = 5000`, `experience = 0`, `interludePoints = 0` — the module prints no EXP) + `quest-gem-of-domination` (background thread, prerequisite-linked). Status `available`; the GM assigns at the table.
12. **Scenes** — all 7 scenes via `SceneRepository` (deterministic ids, chained `previous_scene_id`, `engineState` carrying the verbatim module data: `skillChecks`, rosters, rewards, loot, branching outcomes, the skill-encounter block).

## Idempotency

Every surface is re-runnable: deterministic ids (`skywrecked-heist-world`, `skywrecked-npc-*`, `skywrecked-enemy-*`, bootstrap scene/quest ids, `bomb-puzzle`) with `findById` guards; encounters via the `encounter-skywrecked-heist-<preset>-` id prefix scan; notes via tag scans. A second `seedSkywreckedHeist()` on the same DB duplicates nothing (pinned in `tests/scripts/seed-skywrecked-heist.test.ts`).

## Running

```bash
npx tsx scripts/seed-skywrecked-heist.ts --db-path <path> [--party-size <n>] [--bootstrap <path>]
```

## Tests

- `tests/scripts/seed-skywrecked-heist.test.ts` — fresh-`:memory:` seed conformance (all surfaces above), paused-encounter rest gate, partySize option, ruleset drift, CLI parsing, re-run idempotency.
- `tests/docs/skywrecked-heist-bootstrap.test.ts` — bundle contract: metadata, zero residue, settlement/locations/factions/NPCs, exact stat blocks mirrored by `LYRIAN_ENEMY_PRESETS`, scene order + skill-check DCs + bomb-puzzle parameters, quest/reward tables, player brief, companion docs.