# mnehmos.rpg.mcp: Agentic Embodied Simulation Kernel

[![npm version](https://img.shields.io/npm/v/mnehmos.rpg.mcp.svg)](https://www.npmjs.com/package/mnehmos.rpg.mcp)
[![License: ISC](https://img.shields.io/badge/license-ISC-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)]()
[![MCP](https://img.shields.io/badge/MCP-Compatible-green.svg)]()
[![Tests](https://img.shields.io/badge/tests-5858%20passing-brightgreen.svg)]()
[![Tools](https://img.shields.io/badge/MCP%20tools-42-blue.svg)]()

**A rules-enforced RPG backend that turns any LLM into a game master who can't cheat.**

**Ruleset: Lyrian Chronicles v0.13.3** (AngelsSword). Every action is validated against the pinned runtime catalog (`config/lyrian-v0.13.3-runtime.json`) — not the LLM's memory.

---

## Overview

You talk to an AI in natural language while this engine enforces the rules, rolls the dice, tracks HP/resources, and persists everything in SQLite. **Key invariant:** LLMs propose intentions; the engine validates and executes.

- **Combat:** Lyrian AP/RP turn economy, FILO reaction chains, Downed lifecycle, 25 keyword conditions, cover tiers, and mounted combat
- **Abilities & Talismans:** 973 true abilities (Secret Arts, Esoteric Arts, Miracles, Domains, Songs, Stances), real AP/RP/Mana costs, cooldowns, concentration, and Talismans
- **Characters:** 7-step Lyrian creation ladder across 188 classes, 90 breakthroughs, Skybound trials, 21 skills, Clim currency, and `.aschar.json` web builder import/export
- **World & Downtime:** Procedural worlds (12 biomes), quests, NPC memory, Interludes, crafting, gathering outcrops, housing, theft/fences, and Rule of Cool stunts
- **Rules Lookup:** `compendium_lookup` queries the pinned v0.13.3 catalog with provenance on every answer

### Quick Start

1. Install the MCP server (see [Installation](#installation)).
2. Connect it to Claude Desktop or any MCP-compatible client.
3. Say *"Let's start a new game. Create a character for me."* — or drop in a `.aschar.json` file from the web builder.

### Website Character Import / Export (`.aschar.json`)

Character creation supports bidirectional **Clio `.aschar.json`** files from the official Lyrian Chronicles Character Builder ([https://clio.angelssword.com/characterbuilder/index.html](https://clio.angelssword.com/characterbuilder/index.html)):

- **Import:** Open **My Characters** (`vault.html`), **hover over your character card**, and click the **save icon** to download `.aschar.json`. Drop it into chat to import via `character_manage` `action: "import_aschar"` (aliases: `import_clio`, `import_website_character`). It imports atomically, reports override/homebrew audit notes, and returns live Discord sheet payloads (`discordSheet` and `discordSheetV2`).
- **Export:** Export any in-game character with `character_manage` `action: "export_aschar"` (aliases: `export_clio`, `export_website_character`) — or the **Export `.aschar.json`** button on its Discord sheet — to load it in `vault.html` / `sheet.html` (including **Battle** mode).

---

## Ruleset & Tool Surface

Built for **Lyrian Chronicles v0.13.3** ([ADR-006](docs/ADR-006-lyrian-chronicles-ruleset.md)): 188 classes, 973 true abilities, 208 items, 92 keywords, and 90 breakthroughs ingested into `config/lyrian-v0.13.3-runtime.json` (`npm run lyrian:sync-runtime`). Shared action names route by encounter ruleset (Lyrian vs. legacy 5e).

195 original tools were consolidated into **42 tools** (37 action-based + 5 meta/event), cutting token overhead by ~85% (~50K → ~6–8K) with typo-tolerant fuzzy action matching and guiding errors.

### Meta-Tools (5)

| Tool | Purpose |
|------|---------|
| `search_tools` | Search tools by keyword, category, or capability |
| `load_tool_schema` | Load full parameter schema before first use |
| `subscribe_to_events` / `unsubscribe_from_events` | Manage PubSub event subscriptions |
| `poll_events` | Read durable world/combat events from the campaign inbox |

### Consolidated Tools (37)

| Category | Tools |
|----------|-------|
| **Character & Party** | `character_manage` (CRUD, 7-step ladder, Discord sheet/wizard, `.aschar.json` import/export, token binding), `party_manage` |
| **Combat** | `combat_manage` (lifecycle, initiative, conditions, conclusion, Discord tracker), `combat_action` (AP/RP, reactions, Downed, legacy 5e), `combat_map` (grid, cover, AoE, Discord map, overlays) |
| **Rules & Skills** | `skill_manage` (checks, Pressured Tasks, Skill Encounters), `compendium_lookup`, `perception_manage` |
| **Inventory & Economy** | `item_manage`, `inventory_manage`, `corpse_manage` (loot/harvest/scavenge), `theft_manage` (heat, witnesses, fences) |
| **World & Spatial** | `world_manage`, `world_map`, `spatial_manage` |
| **Quests, NPCs & Auras** | `quest_manage` (includes Discord journal), `npc_manage` (relationships & memory), `aura_manage` |
| **Magic & Rest** | `scroll_manage` (scrolls & Talismans), `rest_manage`, `concentration_manage` |
| **Downtime** | `interlude_manage`, `crafting_manage`, `gathering_manage`, `housing_manage` |
| **Agents** | `agent_manage` (autonomous LLM-driven NPCs with prompt slices, journals, audit logs, and `auto_on_turn`) |
| **Utility & Meta** | `secret_manage`, `narrative_manage`, `improvisation_manage`, `math_manage`, `strategy_manage`, `turn_manage`, `spawn_manage`, `session_manage`, `travel_manage`, `batch_manage`, `scene_manage` |

New public tools must be added to the consolidated contracts (`src/server/legacy-surface-policy.ts` enforces the compatibility matrix for legacy `world_map` helpers in `src/server/tools.ts`).

---

## Installation

**npm (recommended):** `npm install mnehmos.rpg.mcp`

**Pre-built binaries:** Download from [Releases](https://github.com/Canin17/mnehmos.lyrianChronicles.mcp/releases) (`rpg-mcp-win.exe`, `rpg-mcp-macos`, `rpg-mcp-macos-arm64`, `rpg-mcp-linux`).

**From source:**

```bash
git clone https://github.com/Canin17/mnehmos.lyrianChronicles.mcp.git
cd mnehmos.lyrianChronicles.mcp
npm install && npm run build
npm test  # 5858 tests across 293 files
```

To seed the Lyrian starter module (*Trouble At Fort Caen* from `docs/fort-caen/`):

```bash
npx tsx scripts/seed-fort-caen.ts
```

### MCP Client Configuration

```json
{
  "mcpServers": {
    "rpg-mcp": {
      "command": "npx",
      "args": ["-y", "-p", "mnehmos.rpg.mcp@1.0.3", "mnehmos-rpg-mcp"]
    }
  }
}
```

Pin an explicit package version in `args` to avoid running an unexpected release. For a standalone binary, set `"command"` to the binary path.

### Environment Variables

- `RPG_AUDIT_LOG_MAX_ROWS` — newest audit-log rows to keep (default `5000`; set `0` to disable pruning). See `.env.example`.

---

## Project Structure

```text
src/
├── schema/     # Zod schemas (entities, actions, world state, Lyrian sheets)
├── engine/     # combat, spatial, worldgen (12 biomes), lyrian rules, strategy
├── data/       # creature & encounter presets
├── storage/    # SQLite migrations and repositories
├── server/     # 37 consolidated tools, handlers, registry, meta-tools, events
└── utils/      # fuzzy-enum matching, schema shorthand
tests/          # 5858 tests mirroring src/
config/         # lyrian-v0.13.3-runtime.json (pinned rules catalog)
scripts/        # seed-fort-caen.ts, Lyrian catalog sync
docs/           # White paper, ADRs, fort-caen scenario bundle
```

---

## Roadmap

- [x] Lyrian ability pipeline (P7.1–P7.4), cover tiers, tool consolidation (195 → 42), fuzzy matching
- [x] Theft/fence economy, corpse/loot mechanics, NPC memory, improvisation engine, presets
- [ ] WebSocket real-time subscriptions
- [ ] Dialogue tree system
- [ ] Quest chains with prerequisites

## Contributing, License & Links

PRs welcome: fork, branch, add tests (TypeScript + Zod), and open a pull request.

- **License:** [ISC](LICENSE)
- **Related:** [MCP Spec](https://modelcontextprotocol.io) · [rpg-mcp-live](https://github.com/Mnehmos/rpg-mcp-live) · [Quest Keeper AI](https://github.com/Mnehmos/QuestKeeperAI-v2)
- **Docs:** [CLAUDE.md](CLAUDE.md) · [White Paper](docs/WHITE_PAPER.md) · [Spatial Guide](docs/LLMSpatialGuide.md) · [ADR-005](docs/ADR-005-unified-ownership-architecture.md) · [ADR-006](docs/ADR-006-lyrian-chronicles-ruleset.md) · [ADR-007](docs/ADR-007-internal-pubsub-listener-policy.md) · [Fort Caen](docs/fort-caen/) · [Execution Priorities](docs/EXECUTION-PRIORITIES-unified-ownership.md)
