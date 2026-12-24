## ADR-006: Lyrian Chronicles v0.13.3 Ruleset Migration (Clean Break from D&D 5e)

### Status
Accepted

### Date
2026-12-19

### Context
This engine (`mnehmos.rpg.mcp` v1.0.3) is the reference backend for D&D 5e. The open5e catalog, 5e ability scores, spell slots, AC, death saves, gold/silver/copper, and the 1–20 XP table are baked into schemas, repositories, engines, and agent prompt slices.

The Lyrian Chronicles setting (author "Rana") has a complete, independently published ruleset, currently v0.13.3, served from `rpg.angelssword.com`. Canonical website data was captured locally on 2026-12-16 into `Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/` (12 JSON files + changelog), with decoded derived sheets in `raw/extracted/` (`rulebook-0.13.3.md`, `sheet-*-0.13.3.md`).

The task-by-task migration is planned in `lyrian-mcp-migration-plan.md` (13 phases, 79 tasks, 5 milestones). Four architecture decisions were confirmed with the author before Phase 0 began; this ADR records them — plus the guardrails and milestone plan — as the contract every subsequent phase must honor.

### Decision
Adopt Lyrian Chronicles v0.13.3 as the engine's single ruleset via a clean break from D&D 5e, keeping the engine-only subsystems and all engineering invariants.

1. Clean break: replace D&D 5e rules directly
- No parallel 5e + Lyrian engine mode. Two rule engines would double schemas, repositories, engines, tests, and prompt slices for zero gameplay benefit.
- This fork intentionally breaks upstream `rpg-mcp-live`'s HTTP contracts. `rpg-mcp-live` calls this engine over HTTP (`src/reference-engine-client.ts`, `REFERENCE_ENGINE_URL`) and expects 5e payloads (character shape, spellcasting, AC, gold/silver/copper); on this fork those contracts change to Lyrian shapes and are not kept compatible. The Tauri "Lantern" desktop sidecar is already deprecated and unused, so nothing else depends on the 5e surface.
- 5e artifacts are deleted in Phase 12 (P12.4): `config/open5e-srd-2014-runtime.json`, `config/OPEN5E-SRD-ATTRIBUTION.md`, `scripts/generate-open5e-runtime-catalog.mjs`, `src/content/open5e-catalog.ts`, `src/data/class-starting-data.ts`, `src/services/open5e-item.service.ts`, `src/engine/rest/hit-dice.ts`, and obsolete 5e-only tests.

2. Keep engine-only subsystems; replace rules subsystems
- Kept intact (hooks adapted, not rewritten): `worldgen`, `spatial`, `strategy`, `agent`, `perception`, `secret`, `quest`, `narrative`, plus the SQLite Unit-of-Work & Audit Ledger.
- Shared hook adaptations: `stats.int` → `Reason`, `{ gold, silver, copper }` → `{ clim }`, and character-sheet formatting → Lyrian sheets. `spatial` also adopts Lyrian sizes/footprints (P2.3).
- Replaced / rewritten:

| Subsystem | Replaced by | Phase |
|---|---|---|
| Catalog | `src/content/lyrian-catalog.ts` replaces `open5e-catalog.ts` (same singleton + lookup pattern) | 1 |
| Character | Main stats (Power/Focus/Agility/Toughness), Sub stats (Fitness/Cunning/Reason/Awareness/Presence), 21 main skills + artisan/gathering skills, expertises, Spirit Core, derived stats (HP/Mana/AP/RP/Evasion/Guard/Potency) | 3–4 |
| Progression | 188 classes (tiers 1–3) with ordered 7-step ladders, 90 breakthroughs, Skybound Trial at Spirit Core 9,999 | 4 |
| Combat | AP/RP turn economy, FILO reaction stack, 1d4 initiative with Surprise/First Shot, Dodge/Block/None defense, Lyrian conditions, Downed/Mortal Wound, injury table, Encounter Conclusion phase | 6 |
| Abilities | 973 True + 182 Key abilities, Potency (11 + Focus) vs 2d10 + Toughness saves, keyword constraints; replaces 5e spells/scrolls with Talismans | 7 |
| Items & economy | Clim currency, Burden, Weapon Groups, Armor Mods, contact Poisons, Artifices, Airships | 2, 8 |
| Rest & survival | 8h Lyrian rest, food/mana recovery, starvation levels, Astra Corruption | 9 |

- New Lyrian subsystems (no 5e predecessor): Skill Encounters & Pressured Tasks (Phase 5), Interlude actions & errands, Crafting, Gathering, and Housing & animal raising (Phase 10).

3. Replace the Bastion campaign with the *Trouble At Fort Caen* scenario bundle
- `docs/bastion/` (campaign bible, engine integration spec, world briefs, decisions, `rpg-mcp-bootstrap.json`) is deleted (P1.13) and replaced by `docs/fort-caen/`: a faithful Markdown conversion of the official *Trouble At Fort Caen* newbie module (`00-module-trouble-at-fort-caen.md`), `fort-caen-bootstrap.json` tailored to Lyrian v0.13.3 (settlement, locations, factions, NPCs with full Lyrian stats, bestiary, six scenes with Lyrian skill-check DCs, the Goblin Chase skill encounter, quests, Clim/EXP/Interlude Point rewards), and `SPEC.md` for the seeder. Pinned by `tests/docs/fort-caen-bootstrap.test.ts`.
- `scripts/seed-fort-caen.ts` (Phase 12) replaces `scripts/seed-bastion.ts`, seeding the Fort Caen bundle through the same consolidated tool handlers. `character.origin` (the `CharacterOriginSchema` "summoned souls" tracker in `src/schema/character.ts`) is removed cleanly in Phase 12, not kept as optional metadata.
- Rationale: Bastion was a campaign-specific overlay for the Operator/constraint-perception DLC; Lyrian Chronicles campaigns need a rules-faithful starter scenario instead. *Trouble At Fort Caen* is an official Lyrian newbie module (2–4 PCs, Scenes 1–6, Lyrian stat blocks, Skill Encounters, Clim/EXP/Interlude Point rewards) that exercises the migrated engine end to end, and keeping dead optional fields perpetuates schema debt.

4. Track canonical data by version with a deterministic sync
- Canonical source: `RPG v0.13.3/*.json` (12 files), captured 2026-12-16 from `rpg.angelssword.com` and `api.angelssword.com/ttrpg/0.13.3/...`; decoded derived sheets in `raw/extracted/`.
- Ingestion: `npm run lyrian:sync-runtime` (script entry added in P0.3, generator assembled in P1.10) decodes base64-encoded HTML fields, cross-links UUID `indexId` references, validates against Zod schemas, and emits `config/lyrian-v0.13.3-runtime.json`.
- The catalog carries a provenance block (`provider: 'AngelsSword'`, `rulesVersion: '0.13.3'`, `sourceFetchedAt`) and a deterministic SHA-256 `packHash` over the canonicalized content, so any runtime can prove which capture it loaded.
- Tracking v0.13.x: future site updates are re-captured into a new `RPG v0.13.x/` folder and refreshed with the same one command; the version-pinned file name plus `packHash` makes drift visible.
- Data quirks to handle at build time: base64-encoded HTML text fields, session-header API replay requirement, and UUID cross-links between classes and abilities.

Captured counts (from the capture README):

| Entity | Count |
|---|---|
| Primary races | 5 (Chimera, Demon, Fae, Human, Youkai) |
| Ancestries (sub-races) | 44 |
| Classes | 188 (T1 28 / T2 113 / T3 47) |
| True abilities | 973 |
| Key abilities | 182 |
| Breakthroughs | 90 |
| Keywords | 92 |
| Items | 208 |

5. Keep the engineering guardrails unchanged
- SQLite Unit-of-Work (`src/storage/unit-of-work.ts`): one tool call is one all-or-nothing transaction (`atomic()`); in-memory engines register undos via `onRollback()`; change announcements go through `afterCommit()`; one writer per table (SQL lives in repositories, not handlers). New Lyrian engines and tool calls must honor this.
- Zod v4 (`^4.6.7`) schemas at every trust boundary: catalog entities, character records, combat state, and tool inputs/outputs.
- Vitest 1.6 with globals (`vitest.config.ts` `globals: true`), TDD loop RED → GREEN → commit, and the repo's Git Pulse Rule (commit immediately after a green suite, Conventional Commits).
- Green baseline before migration starts: ~2,425 tests across 167 test files (P0.1).

6. Execute in five milestones (M1–M5)

| Milestone | Phases | Tasks | Playable at milestone |
|---|---|---:|---|
| M1: Lyrian Data & Lookup | 0–1 | 16 | Query all classes, abilities, breakthroughs, keywords, races/ancestries, items, and lore via MCP |
| M2: Characters & Progression | 2–4 | 18 | Create Lyrian characters, buy classes/abilities/breakthroughs with EXP & Spirit Core, allocate skills/expertises, complete Skybound Trial |
| M3: Playable Combat & Skills | 5–7 | 21 | Run full Lyrian combat (AP/RP, FILO reactions, Dodge/Block, Evasion/Guard, Potency/2d10 saves, Downed/Injuries, Encounter Conclusion) & Skill Encounters |
| M4: Gear, Survival, & Downtime | 8–10 | 16 | Equip weapon groups/armor mods/poisons/artifices/airships with Burden; Rest/Food/Starvation/Astra Corruption; Interlude/Crafting/Gathering/Housing |
| M5: Polish & Cutover | 11–12 | 8 | Lyrian enemies/encounters, LLM NPC prompt slices & Reason competency ladder, zero 5e leftovers |

### Target Architecture
```mermaid
flowchart LR
    subgraph Source["Canon Source (v0.13.3)"]
        JSON["RPG v0.13.3/*.json (Base64 HTML + UUID refs)"]
        RB["rulebook-0.13.3.md + Lore Sheets"]
    end

    subgraph Replace["Replaced / Rewritten"]
        CAT["lyrian-catalog.ts"]
        CHAR["Character / Stats / Skills / Spirit Core"]
        PROG["Classes / Breakthroughs / Skybound"]
        COMB["Combat (AP/RP, FILO, Evasion/Guard)"]
        ABIL["Abilities (True/Key, Potency/2d10 saves)"]
        GEAR["Items, Burden, Weapon Groups, Artifices"]
        REST["Rest / Food / Starvation / Astra Corruption"]
    end

    subgraph New["New Lyrian Subsystems"]
        SKENC["Skill Encounters"]
        INT["Interlude"]
        CRAFT["Crafting & Gathering"]
        HOUSE["Housing & Animal Raising"]
    end

    subgraph Keep["Kept (Hooks Adapted)"]
        ENG["Worldgen / Spatial / Strategy / Agent / Perception / Secret / Quest / Narrative"]
        UOW["SQLite Unit-of-Work & Audit Ledger"]
    end

    JSON --> CAT
    RB --> CHAR
    CAT --> CHAR & PROG & ABIL & GEAR
    CHAR --> COMB & SKENC & REST & ENG
    GEAR --> COMB & CRAFT
    REST --> INT
    CRAFT --> INT & HOUSE
```

### Consequences
Positive:
- One rule engine and one vocabulary: schemas, repositories, engines, tests, and prompt slices all speak Lyrian, so connected LLM clients stop hallucinating 5e rules.
- Deterministic, hash-stamped canon data makes rules-version drift provable and future v0.13.x updates a one-command refresh.
- Kept subsystems (worldgen, spatial, agent runtime, Unit-of-Work/Audit Ledger) preserve the engine's hardest-won infrastructure.

Trade-offs:
- Upstream `rpg-mcp-live` HTTP contracts break on this fork; no 5e compatibility shim is maintained.
- Large-bang replacements (catalog, combat, progression) mean long red phases between green baselines; milestones M1–M5 bound the risk.
- Data ingestion depends on upstream API quirks (base64 HTML, session headers, UUID links); capture re-runs must stay deterministic for `packHash` to be meaningful.

### Acceptance Criteria
- [x] `npm run lyrian:sync-runtime` produces a deterministic, schema-valid `config/lyrian-v0.13.3-runtime.json` with provenance and SHA-256 `packHash`
- [x] Lyrian character creation validates stat arrays, applies racial bonuses, and computes all derived stats
- [x] Full combat loop runs under Unit-of-Work: AP/RP economy, FILO reactions, Dodge/Block, conditions, Downed/Injuries, Encounter Conclusion
- [x] Skill Encounters, Interlude, Crafting, Gathering, and Housing are playable through MCP tools
- [ ] Zero D&D 5e references remain in MCP tool schemas, descriptions, and catalogs (grep `5e`, `D&D`, `SRD`, `Open5e`, `spell slot`, `hit dice`, `AC`, `gold`, `short rest`) — open by design: residual `open5e`/`Open5e` identifiers are historical comments + the `properties.open5e` item passthrough (character-manage.ts, inventory-manage.ts, lyrian-item.service.ts, starting-equipment.service.ts); the README "Legacy 5e compatibility" line is deliberate (shared action names route by encounter ruleset); P12.4 deleted the Decision-#1 catalog artifacts, not every identifier.
- [x] `docs/bastion/` is replaced by `docs/fort-caen/` (P1.13); `character.origin` and `scripts/seed-bastion.ts` are removed in Phase 12, with `scripts/seed-fort-caen.ts` replacing the seeder
- [x] Full Vitest suite green and `npm run build` clean at every milestone boundary

### Related ADRs
- ADR-001: Unified Tool Contract Object Model
- ADR-002: Explicit Session Context Injection
- ADR-003: Domain Service/Facade Boundary
- ADR-004: Legacy Tool Surface Strategy
- ADR-005: Unified Ownership Architecture (Contract-First Multi-Adapter)

### Source
- `lyrian-mcp-migration-plan.md` (repo-external: `/home/canin/Projects/Lyrian chronicals/lyrian-mcp-migration-plan.md`)
- `Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/` (captured 2026-12-16) + `raw/extracted/` sheets
- `HANDOFF-lyrian-rules-vs-mcp.md`
- `docs/ADR-005-unified-ownership-architecture.md` (style and ownership model)
- `src/storage/unit-of-work.ts`
