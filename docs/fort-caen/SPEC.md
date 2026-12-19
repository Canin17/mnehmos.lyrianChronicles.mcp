# Fort Caen Bundle — Seeding SPEC

*How `scripts/seed-fort-caen.ts` (Phase 12) seeds `docs/fort-caen/fort-caen-bootstrap.json` into the Lyrian MCP engine.*

This is the scenario-bundle successor to the Bastion spec (`docs/bastion/SPEC.md`, removed in P1.13). The Bastion spec described a whole-campaign architecture (petition → adjudication → commit, biographies, fog of war). The Fort Caen bundle is deliberately smaller: **one newbie module, six scenes, three stat blocks, one skill encounter** — the smallest end-to-end exercise of the migrated Lyrian engine (ADR-006 milestones M3–M5).

---

## 1. The bundle contract

`fort-caen-bootstrap.json` is the single input to the seeder. Top-level keys (frozen by `tests/docs/fort-caen-bootstrap.test.ts`):

| Key | Contents | Seed target |
|---|---|---|
| `version`, `generated_at` | Bundle metadata | Logged into the seed run; bump on bundle edits |
| `ruleset` | `"Lyrian Chronicles v0.13.3"` | Cross-checked against the loaded Lyrian catalog before seeding |
| `source` | `"Newbie Module - Trouble At Fort Caen"` | Provenance note on seeded records |
| `settlement` | Fort Caen, northern frontier of Westria, Westrian/Northi garrison, Gao Festival | `spatial_manage` region + narrative note |
| `locations` | 7 locations (town square, tavern, markets, road to Houkaina, broken caravan, stream/glade chase trail, hobgoblin camp) | `spatial_manage` room/region creation |
| `factions` | 4 factions | `narrative_manage.batch_add` (faction notes) |
| `npcs` | Mickey Dastardly, Female Merchant, Hooge Farker (full Lyrian stats, personality, goals, weaknesses, voice cues) | `character_manage.create` + placement + `agent_manage` for LLM-bound NPCs |
| `bestiary` | Hobgoblin Fighter [Grunt], Hobgoblin Tactician [Elite], Hooge Farker [Boss] — exact HP/AP/RP/Mana/Init/Dodge/Guard/main & sub stats/equipment/abilities | Lyrian enemy templates + combat encounter rosters (M5 "Lyrian enemies/encounters") |
| `scenes` | 6 scenes with skill-check DCs mapped to Lyrian skills/Sub Stats, combat rosters, the Goblin Chase skill encounter, branching epilogue | `narrative_manage` scene notes; skill-encounter definitions (Phase 5 subsystem) |
| `quests` + `rewards` | Main quest, Hooge bounty thread, full Clim/EXP/Interlude Point reward tables | `quest_manage` + reward grants on completion |
| `player_brief` | Trimmed day-one handout | `narrative_manage` handout note |

Every list entry carries `id`, `name`, `summary` (bastion-bootstrap ergonomics, kept) plus structured detail fields. The seeder keys idempotency off `id`/exact name lookups.

## 2. Seeding flow (Phase 12)

`scripts/seed-fort-caen.ts` follows the proven `scripts/seed-bastion.ts` pattern — **bridge the bootstrap JSON to the live engine by invoking consolidated tool handlers in-process with a fabricated `SessionContext`** — but much smaller:

1. **Load & validate.** Read `docs/fort-caen/fort-caen-bootstrap.json`; assert `ruleset === "Lyrian Chronicles v0.13.3"` and that the loaded catalog (`config/lyrian-v0.13.3-runtime.json`, `npm run lyrian:sync-runtime`) matches. Abort on mismatch.
2. **Settlement & locations → `spatial_manage`.** Create the Fort Caen region and its 7 locations. Unlike Bastion, there are **no pre-built rooms to skip** — Fort Caen starts empty; everything is net-new.
3. **NPCs → `character_manage.create` + placement.** Mickey and the Female Merchant are profile-only NPCs (module ships no numeric stats — `stat_block: null`). Hooge Farker is created **from his full Lyrian stat block** (the `stats` field mirrors `bestiary[hooge-farker-boss]` exactly).
4. **LLM binding → `agent_manage`.** Hooge and Mickey are `llm_bindable: true`. Their `personality`, `goals`, `weaknesses`, and `voice_cues` go into `agent_manage.add_secret` (the bastion lesson: secrets are what the bound LLM actually reads — not canonical_moment notes). Hooge's LLM prompt must encode: cannot be convinced towards peace; Die for me / Stab & Run / Isolated Strike tactics; the Chimerae grievance monologue.
5. **Bestiary → enemy templates.** Unlike Bastion's narrative-only bestiary, Fort Caen's three entries have **real Lyrian stat blocks** — seed them as enemy templates/encounter rosters (M5), not just notes. Keyword cross-refs (`sure-hit`, `full-pierce`, `sidestep`, `isolated`, and the `Stratagem: Lightning` True Ability) resolve against the v0.13.3 catalog; module-only keywords (`Stratagem`, `Encounter Start Ability` as keyword strings) are kept verbatim from the module with the catalog mapping noted.
6. **Scenes → `narrative_manage.batch_add`** with proper note types: setting, dm_notes, beats, per-check DCs (Lyrian skill + Sub Stat + DC), combat rosters, branching epilogue outcomes. The **Goblin Chase** entry seeds through the Skill Encounter subsystem (Phase 5): Event HP `5 + 2 * (players - 2)`, Hazard Counter 3 (4 if playing-dead noticed), 3 turns, per-player one-skill rule, DC guidance 10/15/20.
7. **Quests & rewards → `quest_manage`.** `quest-missing-caravans` (main, with objectives and scene order) and `quest-hooge-bounty` (background thread). Reward tables (1000 Clim/PC locate, 1000–1400 resolve, half recovered goods, 300 Clim ambush loot, ~500 Clim weapon find, Healing Potion, Grapeshot Flask, Dual Short Swords +1 to hit, Hooge's Warhorn, 300 Clim stolen goods, 50–100 EXP ambush, 100–125 EXP climax, 1 Interlude Point) are granted on quest completion — EXP/Interlude Points feed Lyrian progression (classes/breakthroughs/interlude actions), Clim feeds the Lyrian economy.
8. **Player brief → `narrative_manage`** handout note.

### Idempotency & transactions

- Look up characters/locations/quests by exact name (and `id` where present) **before** create; skip if present — re-running must not duplicate (the bastion seeder's hard-won lesson: no 38 duplicate NPCs).
- Every tool call is one SQLite transaction under the Unit-of-Work (`src/storage/unit-of-work.ts`): rolled back on throw or `isError`; in-memory state registers `onRollback()`; announcements go through `afterCommit()`.
- Run: `npx tsx scripts/seed-fort-caen.ts` (DB path via `getDb()` — `RPG_MCP_DB_PATH` or platform default).

## 3. What the seeder must NOT do

- No pantheon, bargain_ledger, timeline, daily_life, or `rpg_mcp_seeds` blocks — those were Bastion-campaign-specific and are not in the Fort Caen bundle.
- No `character.origin` ("summoned souls") usage — removed cleanly in Phase 12 per ADR-006 Decision #3.
- No 5e vocabulary (gold/silver/copper → Clim; no AC, spell slots, hit dice).
- `scripts/seed-bastion.ts` stays until Phase 12 (P1.13 constraint: existing tests must remain 100% green); `seed-fort-caen.ts` **replaces** it then.

## 4. Module conversions the seeder inherits

From `00-module-trouble-at-fort-caen.md` § Conversion Notes: `300 gold` → **300 Clim**; `Grapeshoft` → **Grapeshot Flask**; `Strategm` → **Stratagem: Lightning**; module skill names mapped to Lyrian main skills (Negotiation, Common Knowledge, Magic, Athletics…); two-value `Dodge`/`Guard` notation = base / reaction values (Evasion 7+Agility / Dodge-reaction 20+Agility; Guard / Block-reaction 2×Toughness + Armor Block Value). `SC 1000` in the Scene 3 EXP rule is read as a Spirit Core threshold.

---

*End of SPEC. The bundle is the contract; the seeder is configuration.*