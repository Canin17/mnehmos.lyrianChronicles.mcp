# RPG-MCP - Claude Code Instructions

## This Repository

The reference backend game engine. **42 MCP tools** (37 consolidated action-routed + 5 meta/event) for complete RPG mechanics, including LLM-driven NPCs via `agent_manage` and the Operator's constraint-perception lens via `perception_manage`.
**Philosophy:** "LLM describes, engine validates" - Database is source of truth.
**Status:** Alpha - 5836 tests passing (2 skipped), 288 test files, MCP Protocol fully integrated
**Migration:** the D&D 5e SRD → **Lyrian Chronicles v0.13.3** migration is **complete** (finalized in P12.4) — a clean break per `docs/ADR-006-lyrian-chronicles-ruleset.md`: the Open5e SRD catalog artifacts and the Bastion seeder are deleted, and `scripts/seed-fort-caen.ts` replaces Bastion as the scenario seeder. Engine-only modules (`worldgen`, `spatial`, `strategy`, `agent`, `perception`, `secret`, `quest`, `narrative`) stay intact.

## Who consumes this engine

`rpg-mcp-live` (repo `Mnehmos/rpg-mcp-live`, local checkout `F:\Github\rpg mcp live`) is the hosted web product and the **only** active consumer. It calls this engine **over HTTP** — see its `src/reference-engine-client.ts` and `REFERENCE_ENGINE_URL`. It is not a submodule and does not vendor this code, so the two repos are deployed separately and share no build step. Changing a tool's contract here is a breaking change for that service.

The Tauri desktop app (`mnehmos.quest-keeper.game`, "Lantern") still declares this engine as an `externalBin` sidecar, but it is **deprecated and unused** — do not treat its build or deploy steps as live.

## Every tool call is all-or-nothing

Each MCP tool call runs as one unit of work (`src/storage/unit-of-work.ts`): one SQLite transaction, rolled back if the call throws or reports an error (`isError`, or `error` in its payload). Calls on the same campaign database are serialized.

- Don't `db.exec('BEGIN')` by hand. `db.transaction()` is fine; it nests as a savepoint.
- Anything that keeps authoritative state in memory must register an undo with `onRollback()` (see `CombatManager`). SQLite rolls back; JavaScript objects don't.
- Side effects that announce a change (pubsub) go through `afterCommit()`, so nothing is announced for a rolled-back call.
- One writer per table: put SQL for a table in its repository, not in a handler.

## Scenario bundle & subsystems

- **Scenario docs:** `docs/fort-caen/` — the *Trouble At Fort Caen* Lyrian newbie module (Markdown conversion, `fort-caen-bootstrap.json`, seeding `SPEC.md`). It replaces the old Bastion campaign docs (`docs/bastion/`, removed in P1.13 per ADR-006 Decision #3). `scripts/seed-fort-caen.ts` (P12.5) seeds the bundle, replacing `scripts/seed-bastion.ts` (removed in the P12.4 cleanup).
- **Layer-1 subsystems:** SubsystemDefs live in `data/subsystems/`. The first installed is the Operator's `constraint-perception` (Hierarchy of Controls as engine primitive) — the first ceremony, the first DLC, the first page of Biography #1, the first build, all the same act.

## Key Commands

```bash
npm test                          # Run all tests (Vitest)
npm test -- tests/specific.test.ts   # Single test file
npm test -- --watch               # Watch mode
npm run build                     # Compile TypeScript
npm run build:binaries            # Create standalone executables
npm run lyrian:sync-runtime       # Ingest Lyrian v0.13.3 JSON -> config/lyrian-v0.13.3-runtime.json
```

## Lyrian data sources

Canonical Lyrian Chronicles v0.13.3 data lives in the wiki checkout next to this repo:

- Rules JSON: `../Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3` — override with the `LYRIAN_SOURCE_DIR` env var.
- Extracted wiki sheets: `../Lyrian chronicals wiki/raw/extracted` (`sheet-*-0.13.3.md`, `rulebook-0.13.3.md`).

`npm run lyrian:sync-runtime` (`scripts/generate-lyrian-runtime-catalog.mjs`) ingests those JSON files into `config/lyrian-v0.13.3-runtime.json`. The legacy `npm run open5e:sync-runtime` and the SRD catalog artifacts (`config/open5e-srd-2014-runtime.json`, `src/content/open5e-catalog.ts`, …) were removed in the P12.4 cleanup.

## Key Directories

```
src/
├── server/
│   ├── consolidated/  # 37 action-routed tool handlers (index.ts = registry)
│   ├── handlers/      # Extracted handler implementations (combat, spatial)
│   ├── index.ts       # MCP server entry + transport setup
│   └── meta-tools.ts  # search_tools, load_tool_schema
├── engine/
│   ├── combat/   # Encounters, initiative, damage
│   ├── magic/    # Spells, concentration, scrolls, auras
│   ├── spatial/  # Grid, collision, movement
│   ├── worldgen/ # Procedural generation
│   └── strategy/ # Nation simulation
├── agent/        # LLM-driven NPC runtime
│   ├── provider/ # OpenAI + OpenRouter via native fetch
│   ├── prompt/   # Modular slices + composer
│   ├── runtime/  # invoke + preflight + circuit + auto-on-turn hook
│   └── audit/    # Replay
├── storage/      # SQLite repos & migrations
├── schema/       # Zod validation (31 schemas, incl. schema/agent.ts)
├── utils/        # Action router, fuzzy matching
└── math/         # Dice, algebra, physics

tests/            # Mirror of src/ structure (288 files)
docs/             # White paper, ADRs, LLM spatial guide
```

## Git Commit Convention

```
fix(component): description   # Bug fixes
feat(component): description  # New features
test(component): description  # Test additions
refactor(component): description  # Code cleanup
```

## The Git Pulse Rule

**After successful test pass, immediately commit:**

```bash
git add . && git commit -m "type(scope): message"
```

Do NOT ask permission for local commits. Just save the state.

## TDD Loop

1. Write failing test (RED)
2. Implement fix (GREEN)
3. Refactor if needed
4. Commit
5. Repeat

## Shell note

This repo runs on Linux bash/Node as well as Windows — use plain `bash` and `npm` for git, tests, and builds. The old Windows-only note (`fnm env` breaking bash startup, PowerShell required) is obsolete.

## Deploy

This engine deploys as its own service and is reached over HTTP by `rpg-mcp-live`. There is no copy-a-binary-into-the-frontend step anymore.

`npm run build:binaries` still produces standalone executables in `dist-bundle/` for local and MCP-client use. The old instruction to copy `rpg-mcp-win.exe` into the Quest Keeper Tauri app's `src-tauri/binaries/` is **obsolete** — that desktop app is deprecated and its target directory no longer exists.
