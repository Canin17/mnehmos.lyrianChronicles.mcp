# AUDIT-code-ponytail — Ponytail Code Quality, Structure & Architecture Audit

**Audit base:** `feat/lyrian-chronicles` @ `bd0c4e0` (byte-identical to the audit worktree HEAD; `git rev-list --count HEAD..feat/lyrian-chronicles` = 0).
**Method:** `ponytail-audit` — read the completed Lyrian migration areas end to end (ingest → catalog → schema → storage → services → handlers → engines), ran the full suite (`npm test`: **4,407 passed, 7 skipped, 226 files**) and the build (`npm run build`: clean, tsc). Read-only: this report is the only file changed.
**Companion audit:** `docs/AUDIT-lyrian-m1-m2.md` (spec/architecture, M1–M2). Items it already queued (P10.x tool wiring, engine-only reaction stack / mounted combat / ability chain, Encounter-Start ledger persistence) are **not** re-flagged here. This audit covers real bugs, state drift, duplication, bloat and missing tests in the completed code.

What this repo does: RPG-MCP is the backend game engine for the Lyrian Chronicles v0.13.3 TTRPG — 38 MCP tools (combat, characters, progression, skills, compendium, world) that an LLM Game Master calls to run a campaign. SQLite is the source of truth and the engine validates every rule ("LLM describes, engine validates"); the repo deploys as its own HTTP service consumed by `rpg-mcp-live`.

**Assumed load:** one campaign per SQLite database, MCP calls serialized per campaign (Unit-of-Work), a runtime catalog of ~2,700 records (973 true abilities, 246 lore, 208 items, 188 classes), encounters of ~2–20 participants, single-process Node server. Scale findings are judged against that, not against thousands of concurrent users.

---

## Must fix

### 1. Weapon damage rules are computed, then thrown away (`src/server/handlers/combat-lyrian-actions.ts:443-470`, `src/engine/lyrian/weapons.ts:605-650`, `src/engine/combat/lyrian-attack-resolver.ts:326-337,443`)

- **What this is:** `resolveWeaponAttackProfile()` (P8.4) resolves the full weapon profile for an attack: AP cost, Pinpoint, two-handed melee, **and the weapon's damage** (improvised "2d6+Power" heavy / "2d4 no Power bonus" light, unproficient-unarmed "1 damage"), plus `groupPassive` and `focusDoubledForAccuracy`. The combat pipeline calls it but consumes only `apCost`, `hasPinpoint` and `isTwoHanded`; the resolver then rolls its own base damage from the attack type alone.
- **Problem:** the same rule exists in two places and the pipeline picks the wrong one. Case: `combat_action {action:"light_attack", weaponGroup:"improvised"}` — the profile says "2d4, no power bonus", the resolution rolls `2d4 + Power` (resolver L336). Heavy improvised rolls `4d6 + (2 x Power)` instead of `2d6 + Power`. Unproficient unarmed ("1 damage") can never happen. `groupPassive` bonuses are never applied either. (`focusDoubledForAccuracy` is harmless — the resolver already doubles Focus for `precise` — but it is a second copy of that rule.)
- **Fix:** pass `profile.damage` into `resolveLyrianAttack` (add an optional `damageProfile` to the attacker input; the resolver already accepts dice counts/sides/powerMultiplier shapes) and prefer it over `getLyrianAttackDamageProfile` when present. One field on the input, one `??` in the resolver.
- **If we skip it:** every weapon-group damage rule in P8.4 is dead weight — tested in `weapons.test.ts`, invisible in play.

### 2. Downed participants are skipped forever: no turn, no condition ticks, no AP recovery (`src/engine/combat/engine.ts:2039,2060-2067`)

- **What this is:** `nextTurnWithConditions()` is the shared turn advance. Its do-while skips every participant with `hp <= 0`, and both condition-processing gates (`processEndOfTurnConditions` at L2039, `processStartOfTurnConditions` at L2067) also require `hp > 0`.
- **Problem:** in Lyrian, 0 HP is *Downed*, not dead (P6.5: downed characters act with Downed-keyword actions — Crawl, Grit, Play Dead, Throw Rock — and die only at encounter end). A downed PC therefore never gets its own turn back, its start-of-turn AP recovery / Upkeep payment / P6.9 condition tick never runs, and its end-of-turn tick never runs. Case: a PC at 0 HP with Burning — `advance_turn` skips them every round; the burning counter never decrements and they can never spend a turn to Crawl. No test covers this (`ap-rp-economy.test.ts` only exercises living participants).
- **Fix:** make the skip ruleset-aware: in Lyrian, skip only `hp <= 0 && isMortallyWounded` (mortally wounded = "no actions"), and drop the `hp > 0` gates on the Lyrian tick paths (or gate on `isDowned` semantics). The encounter-conclusion engine already computes the right statuses.
- **If we skip it:** the headline P6.5 Downed lifecycle works in the conclusion engine but is unreachable through normal turn flow — downed characters are silently frozen.

### 3. AP/RP-only Lyrian encounters reload as legacy (`src/engine/combat/lyrian-initiative.ts:158-164 vs 176-186`, `src/storage/repos/encounter.repo.ts:159-168`)

- **What this is:** two ruleset detectors. At creation, `detectLyrianRuleset()` counts ANY Lyrian participant-state key (including `ap`/`rp`/`maxAp`/`maxRp`). After a save→load, `detectPersistedLyrianRuleset()` only counts evidence beyond hydrated defaults (mainStats, non-`pc` unitTier, isSurprised, winsInitiativeTies, non-zero armorInitPenalty) — because `lyrianParticipantDefaults()` stamps ap/rp/trackers on every row.
- **Problem:** an encounter created with only AP/RP supplied (no mainStats, default unit tier) is detected **Lyrian at creation** and **legacy after reload**: the 5e id tie-break replaces the tier tie-break, the LAIR handling switches back on (if any token carries lair actions), and the phase resets. Case: `create_encounter` with participants `{id, name, hp, maxHp, ap: 3, rp: 2}` → ruleset `lyrian`; `end_encounter`/restart → `loadState` → ruleset `legacy`.
- **Fix:** make the persisted detector count the same evidence as the creation one wherever hydration cannot fake it — e.g. persist the detected `ruleset` on the encounter row (one column or inside the tokens JSON) and read it back in `loadState` instead of re-inferring.
- **If we skip it:** every Lyrian encounter that leans on AP/RP-only state changes combat rules after a restart, silently.

---

## Should fix

### 4. Class-unlock duplicate refunds miss ladder-step and breakthrough duplicates (`src/services/lyrian-progression.service.ts:1708-1731 vs 1655-1675`)

- **What this is:** `unlockClass` classifies each key ability as duplicate/unusable/partial/learned to compute the rulebook's EXP refund. `classifyKeyAbilities()` builds the "already known" set from **other classes' key abilities only**. The service already has `knownAbilityIds()` (L1655) which also includes purchased ladder steps and breakthrough-linked abilities — used by `unlockClassAbility` but not by `unlockClass`.
- **Problem:** a duplicate obtained "by spending EXP in a class" refunds even when learning a new class — but not here. Case: X is Aeromancer's step-3 ability; the character learns X at step 3; then unlocks a class whose single key ability is X → status `learned`, no refund, full tier×100 charged.
- **Fix:** in `classifyKeyAbilities`, start from `this.knownAbilityIds(characterId)` minus the new class's own key abilities, instead of rebuilding the narrower set. Deletion of ~8 lines.
- **If we skip it:** money is over-charged on a whole class of duplicate cases, and the two refund paths disagree about what "duplicate" means.

### 5. Half Rapid / Secret Art / Miracle trackers exist in three shapes and nothing wires them (`src/schema/encounter.ts:200-204`, `src/engine/magic/ability-resolver.ts:270-274,613-634`, `src/engine/combat/engine.ts:1746-1747,1801-1802`)

- **What this is:** the same three keywords are tracked three ways. TokenSchema: `usedHalfRapidTargets: Record<abilityId, creatureIds[]>` + `usedSecretArtThisEncounter: boolean`. Resolver/validator: flat `string[]` of creature ids + `number` counters. Engine: `startNewRound`/`processLyrianStartOfTurn` **reset** the token Record every round/turn — but no handler ever writes to it or converts it for the resolver.
- **Problem:** the engine resets trackers nothing consumes; the resolver tracks usage the tokens never see. And the shapes contradict the canon: "Half Rapid — once on each creature every round" is per-ability, but the resolver's flat list means ability B cannot hit a creature already hit by ability A this round. Case: two Half Rapid characters each hit creature X in one round — the second is wrongly blocked.
- **Fix:** pick the Record shape (it is the canon-faithful one) as the single tracker: resolver input/output takes `Record<string, string[]>`, validator gates on `record[abilityId]?.includes(creatureId)`, engine keeps its resets, and the P7.4 handler wiring (already queued) passes participant state through. Until then, delete the dead resets or mark them `shortcut:`.
- **If we skip it:** three trackers must change together forever, and the first wiring pass discovers the mismatch in production.

### 6. Downed attack profile (Sure Hit + Full Pierce) is declared but never applied (`src/engine/combat/encounter-conclusion.ts:108-111,251`, `src/server/handlers/combat-lyrian-actions.ts:569-592`)

- **What this is:** "Attacks against a downed character automatically hit (Sure Hit) and guard value is reduced to 0 (Full Pierce)" — encoded as `DOWNED_ATTACK_PROFILE`, reported by `evaluateDownedState` as `attacksAgainstDowned`, and supported by the resolver (`sureHit`/`fullPierce` keywords).
- **Problem:** `executeLyrianAttack` builds the resolver input from the attacker's declared keywords only; `target.isDowned` is never read before resolution. Case: attack a downed enemy → the attack can still miss, and its guard still counts.
- **Fix:** in `executeLyrianAttack`, when `target.isDowned === true`, merge `DOWNED_ATTACK_PROFILE` into the keywords passed to the resolver (two lines).
- **If we skip it:** the P6.8 conclusion engine's most quotable rule stays engine-only while the combat pipeline that should use it ships without it.

### 7. Mounting a mount that is not a participant breaks dismount (`src/server/handlers/combat-lyrian-actions.ts:1137-1177,1193-1219`)

- **What this is:** the `mount` action accepts `mountId` (roster slug) with an optional `targetId` (the mount participant). When `targetId` is absent it sets `actor.mountedOnId = input.targetId ?? null` (L1172) — mounted on nothing.
- **Problem:** `dismount` requires `actor.mountedOnId != null` (L1198). Case: `combat_action {action:"mount", actorId:"hero", mountId:"horse"}` (no targetId) → succeeds, 1 AP spent, "mounted" → `dismount` throws "hero is not mounted" forever. Also `mountInUse` is always false without a mount participant, so an occupied roster mount can be double-mounted.
- **Fix:** either reject `mount` without `targetId` when no mount participant exists ("the mount must be a participant"), or store the roster slug in a separate field and let dismount clear it. The first is smaller.
- **If we skip it:** a legal mount call leaves the actor in a state the next legal action rejects.

### 8. The encounter auto-load block is copy-pasted 10 times; only one copy is race-safe (`src/server/handlers/combat-handlers.ts:1218,2229,2632,2670,3104,3199,3293,3376,3654` + `resolveCombatEngine` L1269-1282, `src/server/consolidated/combat-action.ts:273-304`)

- **What this is:** every combat handler re-implements "engine not in memory → `EncounterRepository.loadState` → `new CombatEngine` → `loadState` → `CombatManager.create`". Ten near-identical ~14-line blocks; `handleExecuteCombatAction` at least shares `resolveCombatEngine`.
- **Problem:** (a) ~140 duplicated lines that must change together — the P6.1 hydration and P6.2 ruleset logic touched this path repeatedly already. (b) Inconsistent robustness: only the `dash` handler wraps `create()` in try/catch ("lost the race — adopt the winner's engine", PR #60); the other nine let `CombatManager.create` throw `already exists` on two concurrent requests after a restart. The dash comment even claims it "matches the pattern in handleExecuteCombatAction" — it does not.
- **Fix:** make `resolveCombatEngine` race-safe (try/create/catch-adopt, ~5 lines) and call it from all ten sites. Deletes ~100 lines.
- **If we skip it:** every future persistence change gets applied nine times with eight chances to miss one.

### 9. `extractResultData` is duplicated 5 times with diverging variants (`src/server/consolidated/combat-action.ts:467`, `combat-manage.ts`, `combat-map.ts:210`, `spatial-manage.ts`, `world-map.ts`)

- **What this is:** five consolidated tools each carry their own "unwrap McpResponse text → parse embedded `*_JSON` block → merge into result" helper.
- **Problem:** the variants drift: only `combat-action.ts`'s copy knows about the `LYRIAN_ACTION_JSON` report block (P6.7); the others strip `*_JSON` with a regex that does not backreference the tag. A Lyrian action routed through a non-combat tool would lose its report. ~120 duplicated lines.
- **Fix:** export the `combat-action.ts` variant from one shared module (e.g. `src/server/consolidated/response-utils.ts`) and import it five times.
- **If we skip it:** the P6.7 report convention keeps leaking one tool at a time.

### 10. `normalizedLookup` / `normalizeKey` is duplicated 6 times (`src/content/lyrian-catalog.ts:73`, `src/schema/character.ts:204`, `src/services/lyrian-progression.service.ts:92`, `src/engine/magic/ability-database.ts:120`, `ability-validator.ts:166`, `ability-resolver.ts:344`; plus `open5e-catalog.ts:136`)

- **What this is:** the identical 1-line body `value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, '')` under two names in six Lyrian modules.
- **Problem:** every lookup contract (catalog finders, ability matching, requirement parsing, race/ancestry pairing) depends on this exact normalization; a future tweak (e.g. keeping underscores) must be applied six times or the indexes silently disagree.
- **Fix:** export one `normalizedLookup` from `lyrian-catalog.ts` (the lowest layer) and import it everywhere; delete the copies.
- **If we skip it:** the "same input resolves to the same record" guarantee is held by copy-paste alone.

### 11. `unlockClass` has no active-combat gate; `unlockClassAbility` does (`src/services/lyrian-progression.service.ts:839-968 vs 1018-1023`)

- **What this is:** class ladder steps are rejected mid-combat via `isInActiveEncounter()` ("bought during an Interlude or a rest, never while the character fights"). Class *unlocking* — also canon an Interlude action ("Unlock a class during an interlude: 1 Interlude Point + tier × 100 EXP", the service's own header) — has no such check.
- **Problem:** the same rule ("interlude-only purchase") is enforced on one purchase path and not the other. Case: a character in an active encounter calls `unlock_class` → succeeds.
- **Fix:** add the same `isInActiveEncounter` throw to `unlockClass` (3 lines).
- **If we skip it:** GMs can unlock classes mid-battle through one action and not the sibling.

### 12. Same-name modifier survivor picks the weaker multiplier debuff (`src/engine/lyrian/rules-math.ts:276-280`)

- **What this is:** `resolveActiveModifiers` unions same-name/same-source effects into families and keeps one survivor: "highest magnitude", compared with `Math.abs(value)`.
- **Problem:** for multipliers below 1, magnitude and severity disagree. Case: two same-name Slow effects, `value: 0.5` and `value: 0.25` — `abs(0.5) > abs(0.25)` so the **0.5** (weaker slow) survives and the severe one is suppressed. The tests cover buff multipliers (2 vs 1.5 → 2 wins, correct) and flat debuffs (-1 vs -4 → -4 wins, correct), but not multiplier debuffs.
- **Fix:** compare by severity per kind: flat → most negative wins; multiplier → value closest to 0 (most severe) for debuffs, furthest from 1 for buffs. A kind-aware comparator in the survivor loop; one test.
- **If we skip it:** stacked slows resolve in the player's disfavour with no error anywhere.

### 13. `advance_turn` saves state before syncing HP; `end_encounter` drops the final state entirely (`src/server/handlers/combat-handlers.ts:2249-2258, 2279-2368`)

- **What this is:** two ordering gaps between in-memory combat state and SQLite. `handleAdvanceTurn` calls `repo.saveState(...)` (L2252) and only then `syncParticipantHpFromDb(state)` (L2257) — the DB→state HP sync (PLAYTEST-FIX, "database is source of truth") lands in memory *after* the row was written. `handleEndEncounter` never calls `saveState` at all: `repo.end()` (L2329) flips status to `completed`, and the encounter row keeps whatever the last action saved.
- **Problem:** case 1: `character_manage` sets a participant's HP mid-combat; `advance_turn` displays the corrected HP but persists the stale one until some later action saves. Case 2: whatever the engine mutated after the last save — final conditions, downed flags, an Encounter Conclusion's deaths/injuries — is discarded when the encounter ends; the completed row can never show it.
- **Fix:** move the sync above the `saveState` in `advance_turn` (one line), and add `repo.saveState(encounterId, finalState)` before `repo.end()` in `handleEndEncounter` (one line).
- **If we skip it:** "database is source of truth" holds for the character row but the encounter row trails it, and post-combat state is write-only.

### 14. `combat_map` AoE formatter reads keys the handler never emits (`src/server/consolidated/combat-map.ts:342-347`, `src/server/handlers/combat-handlers.ts:2690-2722`)

- **What this is:** the `combat_map` tool's `aoe` branch formats `parsed.affectedTiles.length` and `parsed.affectedEntities`. `handleCalculateAoe` embeds `AOE_JSON` of `calculateAoE`'s result — keys `tiles` and `affectedParticipants`.
- **Problem:** both formatter keys are always `undefined`, so the "Tiles Affected / Entities Hit" lines never render. Case: `combat_map {action:"aoe", shape:"circle", origin:{x:5,y:5}, radius:3}` → header only, no counts, while the JSON block underneath carries them.
- **Fix:** rename the two reads to `parsed.tiles` / `parsed.affectedParticipants` (2 lines).
- **If we skip it:** the tool's human-readable output silently disagrees with its own embedded JSON.

### 15. The keyword catalog is missing 40 keywords the abilities actually use (`config/lyrian-v0.13.3-runtime.json` provenance warnings, `scripts/lib/ingest-abilities.mjs:140-155`)

- **What this is:** the abilities carry 127 distinct keywords; the `keywords` collection holds 92. The ingester keeps unrecognized slugs on the ability (good — engine gating works) and warns "Unrecognized keyword" 40 times.
- **Problem:** mechanically important keywords are absent from the catalog: `encounter-start` (25 abilities), `healing` (32), `shield` (18), `downed` (2), `grapple`, `counter`, `dispel`, `illusion`, ... So `compendium_manage` keyword browsing, keyword categories (the 7-value enum), and any catalog-driven keyword metadata silently omit a third of the vocabulary. Case: search the compendium for "Encounter Start" → nothing, while 25 abilities gate on it.
- **Fix:** derive the missing catalog entries from ability usage at ingest time (union of ability keyword slugs not in keywords.json, category `special`, `hasParameter` false) — or add them upstream in keywords.json. ~10 lines in the ingester.
- **If we skip it:** the keyword collection stays decorative for a third of its real use, and every future keyword-driven rule has to remember the catalog is incomplete.

### 16. The lore catalog has 13 empty-body rulebook sections (`config/lyrian-v0.13.3-runtime.json` provenance warnings, `scripts/lib/ingest-lore.mjs`)

- **What this is:** 13 lore sections were ingested with empty bodies — including "Skills", "Main Skills List", "Weapon Groups", "Interlude", "Crafting & Gathering", "Crafting", "Items & Equipment", "Artifices", "Encounter Conclusion Actions"-adjacent rulebook pages — plus 8 slug-disambiguation `-2` suffixes from duplicate headings.
- **Problem:** these are exactly the sections the engine's own canon comments quote from. `compendium_manage` lore lookups for them return a title and an empty body. Case: `compendium_manage {collection:"lore", query:"Weapon Groups"}` → entry with `body: ""`.
- **Fix:** re-extract those sections from the wiki (`raw/extracted/rulebook-0.13.3.md`) — the content exists upstream (the engine quotes it); the section splitter is dropping bodies under some heading pattern. One ingest-lore fix + re-run `npm run lyrian:sync-runtime`.
- **If we skip it:** the compendium's most-consulted reference pages stay blank until someone diffs the extractor.

### 17. `combat-handlers.ts` mixes five jobs in 3,749 lines (`src/server/handlers/combat-handlers.ts`)

- **What this is:** one file holds: the 5e action executor (`handleExecuteCombatAction`, 928 lines, L1297-2225), the encounter lifecycle (create/advance/end/load), death saves, lair actions, map rendering, AoE, terrain editing, props, distance, and two terrain generators (~950 lines, L2731-3749).
- **Problem:** the Lyrian migration touched this file at every phase (P6.1–P6.10 all added branches here), and every audit fix since has needed the whole file in context to change 30 lines. `handleExecuteCombatAction` alone is a 928-line function mixing 5e auto-calculation, Lyrian routing, HP sync, concentration, and formatting. The Lyrian executor already lives in its own file (`combat-lyrian-actions.ts`, 1,533 lines — itself large but cohesive); the 5e branch and the map/terrain jobs have no such home.
- **Fix:** split by job, not by line count: (a) `combat-terrain-handlers.ts` for update_terrain/place_prop/measure/generate_* (~950 lines, zero Lyrian coupling), (b) keep lifecycle + 5e actions, (c) extract the Lyrian routing block out of `handleExecuteCombatAction` into `combat-lyrian-actions.ts` where the executor already lives. The auto-load consolidation (finding 8) is a prerequisite.
- **If we skip it:** the file keeps absorbing every combat phase and stays the hardest place to review.

### 18. Missing high-value tests (five concrete gaps)

- **What this is:** risky logic that ships without a test that would fail if it broke. The suite is broad (54 Lyrian-referencing test files); these are the gaps found:
  - **(a)** Downed skip in `nextTurnWithConditions` (finding 2) — `tests/combat/engine.test.ts` and `ap-rp-economy.test.ts` only exercise living participants.
  - **(b)** Ruleset create→save→reload round-trip (finding 3) — `lyrian-initiative.test.ts` tests `detectPersistedLyrianRuleset` directly, never through `EncounterRepository.loadState`.
  - **(c)** Multiplier-debuff survivor (finding 12) — `rules-math.test.ts` covers buffs and flat debuffs only.
  - **(d)** Ladder-step duplicate refund in `unlockClass` (finding 4) — `lyrian-progression-class.test.ts` covers key-ability duplicates only.
  - **(e)** `mount` without `targetId` (finding 7) — `combat-action-lyrian.test.ts` mounts with both ids.
- **Problem:** each gap sits exactly on a bug this audit found — the tests that exist stop one case short.
- **Fix:** one test per gap (a–e), each ~10 lines, written against the fix for its finding.
- **If we skip it:** all five bugs above can regress silently.

---

## Nice to have

### 19. Display/persistence drift cluster (`src/server/handlers/combat-handlers.ts:106,111-112`, `src/storage/repos/encounter.repo.ts:82-102,110-135`, `src/server/consolidated/combat-action.ts:233,247,331,393`)

- **What this is:** four small inconsistencies in what gets shown or persisted.
- **Problem:** (a) `buildStateJson` reports `isDefeated: p.hp <= 0` — a Lyrian *downed* participant is labeled defeated; and `movementRemaining ?? (movementSpeed ?? 30)` falls back to the 5e speed 30 where Lyrian canon is 20 (P0-1 fixed the seed, not this display fallback). (b) `EncounterRepository.findByRegionId` parses with `EncounterSchema` but never passes `gridBounds`, so the list path silently drops bounds that `create`/`saveState` persist. (c) `saveState` hardcodes `status = 'active'` — saving state after `end()` resurrects a completed encounter. (d) Three dead aliases in `combat-action.ts`: `disengage`'s `retreat` and `ready`'s `prepare` are shadowed by the exact Lyrian action names (exact match wins, `fuzzy-enum.ts:144-149`), and `move`'s `run` is overwritten by `dash`'s `run` (insertion order decides).
- **Fix:** (a) label `isDowned` separately and use the Lyrian speed fallback; (b) pass `gridBounds` in `findByRegionId`; (c) keep `end()` last or write status from the state; (d) delete the three stale alias entries.
- **If we skip it:** the frontend sees wrong labels/speeds on Lyrian encounters, and the alias table misleads readers.

### 20. Hygiene misc (`src/engine/magic/ability-database.ts:329-336`, `src/storage/repos/character.repo.ts:291-295`, `src/services/lyrian-progression.service.ts:1503-1523`, `src/engine/lyrian/pressured-task.ts:144-145`, catalog item/size warnings)

- **What this is:** seven small things, each with a case:
  - `clearCustomAbilities()` and `resetAbilityDatabase()` are identical (`customAbilities = []`), both test-only — keep one.
  - `updateCurrency()` syncs the `clim` mirror but never touches `updated_at` — the row goes stale (the only other writer, `update()`, always bumps it).
  - `allocateSkills` accepts negative and fractional skill points: `points: -5` passes the budget check (`2×-5 ≤ budget`) and the caps validate maxima only — the character ends with negative skill points.
  - `applyPressuredTaskCheck` with a negative `rollTotal` **adds** Challenge HP (`damageDealt = min(negative, remaining)`), where canon subtracts.
  - Five item fields survive ingest unparseable ("Original Weapon + 3000" cost/burden ×2, craftingPoints "lol" and "No") — upstream junk shipped into the catalog.
  - Four records ship without a `Size:` marker (Chimera, Fae, Youkai, horse-folk) — size left empty by design, but the derived-stats size paths read it.
  - `handleEndEncounter` does `await import('../../storage/repos/character.repo.js')` mid-function while every other handler imports it statically (circular-import workaround worth a `shortcut:` comment).
- **Problem:** none is wrong alone; together they are the "every line must be read later" tax.
- **Fix:** one-line deletions/fixes each; the allocateSkills guard is `Number.isInteger(points) && points > 0` per entry.
- **If we skip it:** minor drift accumulates; nothing breaks today.

---

**Left out (smaller, ~6 items):** the OA actor's RP is spent before the reaction stack and not refunded when the defender cannot pay (in-memory only; UoW covers the DB); `executeLyrianAttack` consumes `declaredDefense` even when `input.defenderReaction` overrides it (declared RP wasted); the resolver's shield pool is unreachable from the handler (no `shieldHp` on tokens); `startNewRound`'s tracker resets duplicate `processLyrianStartOfTurn`'s; `EncounterRepository.ensureSchema()` runs a PRAGMA on every repo instantiation (repos are constructed per handler call); `encounter-conclusion.ts:1049/1069` duplicates a ~20-line participant placeholder across two branches.

## Verdict

Healthy — 4,407 tests green, build clean, canon discipline (quoted rulebook text, `shortcut:` markers, one-writer-per-table) is the best part of this codebase. Fix order: **1** (weapon damage never reaches play), **2** (downed characters freeze), **3** (encounters change rules on reload), then the duplication cluster **8/9/10** while the fix worker is in there anyway.

## Lean

`-220 lines, -0 dependencies possible.` (auto-load consolidation ~100, `extractResultData` merge ~70, `normalizedLookup` single-source ~20, dead aliases ~4, duplicate reset functions ~6, encounter-conclusion duplicate block ~20. No new dependency is needed by any fix in this report; zod + better-sqlite3 already cover everything.)

## Not checked

- `combat-handlers.ts` L1500-2225 (the 5e action branches: cast_spell, help, ready, heal internals) and L2731-3749 (terrain generators) — structurally grepped, not line-read.
- `engine.ts` L912-1028, L1090-1430, L1490-1697 (5e damage/heal internals, condition apply) — read around the Lyrian hooks only.
- `lyrian-catalog.schema.ts` L121-232 — read pre-compaction, not re-verified this session.
- `interlude.ts`, `housing.ts`, `gathering.ts`, `crafting.ts`, `poisons.ts`, `artifices.ts`, `airships.ts`, `armor.ts`, `sustenance.ts` internals — structural grep + the M1–M2 rulebook cross-check; not line-read (M1–M2 verified them against RB line citations).
- Ingest scripts `races/keywords/classes/lore/breakthroughs/items` — structural grep; `abilities`, `lyrian-decode` and the generator were read in full.
- The wiki source dirs (`../Lyrian chronicals wiki/raw/...`) — not verified to exist in this worktree; `npm run lyrian:sync-runtime` was not re-run (the committed catalog was validated against the schema and counted instead).
- Runtime behaviour of the MCP server (no server started; verification is tests + build + catalog data checks).
- `docs/AUDIT-lyrian-m1-m2.md` read in full and used to avoid re-flagging queued items; `PROJECT_KNOWLEDGE.md` head only.
