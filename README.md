# mnehmos.rpg.mcp: Agentic Embodied Simulation Kernel

[![npm version](https://img.shields.io/npm/v/mnehmos.rpg.mcp.svg)](https://www.npmjs.com/package/mnehmos.rpg.mcp)
[![License: ISC](https://img.shields.io/badge/license-ISC-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)]()
[![MCP](https://img.shields.io/badge/MCP-Compatible-green.svg)]()
[![Tests](https://img.shields.io/badge/tests-5836%20passing-brightgreen.svg)]()
[![Tools](https://img.shields.io/badge/MCP%20tools-42-blue.svg)]()

**A rules-enforced RPG backend that turns any LLM into a game master who can't cheat.**

**Ruleset: Lyrian Chronicles v0.13.3** (AngelsSword). Every action is validated against the pinned runtime catalog (`config/lyrian-v0.13.3-runtime.json`) — not against the LLM's memory.

---

## What Is This? (Start Here)

**You are the player. The AI is the dungeon master.**

You talk to an AI (Claude, GPT, etc.) in natural language. You say things like "I attack the goblin" or "I search the room for traps." The AI narrates what happens and describes the world.

**The difference from pure AI storytelling:** This engine enforces the rules. When you attack, it actually rolls dice, resolves the attack against the target's defense and reactions, calculates damage, and updates HP in a real database. The AI can't just decide you hit or miss—the math happens, and both you and the AI see the result.

### What can you actually do?

- **Explore procedurally generated worlds** with 12 biome types
- **Fight enemies** with Lyrian Chronicles combat — AP/RP turn economy, FILO reaction chains, the Downed lifecycle, conditions, mounted combat
- **Channel abilities** — Secret Arts, Miracles, Domain and Song — with real AP/RP/Mana costs, cooldowns, concentration and Talismans; if you can't pay the cost, it doesn't fire
- **Build characters** through the 7-step Lyrian creation ladder — classes across three tiers, breakthroughs, EXP overflow and Skybound trials, Clim currency
- **Manage inventory** with equipment slots, burden and item properties
- **Complete quests** with tracked objectives and rewards
- **Interact with NPCs** who remember your conversations across sessions
- **Run downtime between adventures** — Interludes (Interlude Points fund the 14 Basic Interlude Actions and Errands), crafting, gathering outcrops, and housing with facilities and animal raising
- **Look up rules** — `compendium_lookup` reads the pinned v0.13.3 compendium (classes, abilities, items, lore) with provenance on every answer
- **Everything persists**—close the game, come back tomorrow, your character is exactly where you left them

### Who is this for?

- **Solo RPG players** who want AI-driven adventures with mechanical integrity
- **People frustrated with AI RPGs** that fall apart when you ask "wait, how much HP do I have?"
- **Developers** building AI game integrations who need a reference implementation

### How do I play?

1. Install the MCP server (see Installation below)
2. Connect it to Claude Desktop (or any MCP-compatible client)
3. Tell the AI: "Let's start a new game. Create a character for me."
4. Play naturally—the AI handles narration, the engine handles mechanics

---

## Ruleset: Lyrian Chronicles v0.13.3

The engine runs **Lyrian Chronicles v0.13.3** rules — a clean break per [ADR-006](docs/ADR-006-lyrian-chronicles-ruleset.md): the old D&D 5e SRD catalog artifacts are gone. Where a consolidated action name existed in both rulesets (attack, dodge, move, …), the encounter's ruleset routes it: Lyrian encounters get the Lyrian behaviour, legacy 5e encounters keep the old one.

- **Rules data:** 188 classes, 973 true abilities, 208 items, 92 keywords, 90 breakthroughs — ingested from the wiki into `config/lyrian-v0.13.3-runtime.json` (`npm run lyrian:sync-runtime`).
- **`compendium_lookup`** — read-only, provenance-carrying lookups into that catalog (classes, abilities, breakthroughs, keywords, races, items, lore, rules).
- **`skill_manage`** — the Lyrian skill system: skill checks, Pressured Task Challenges, and Skill Encounters with persisted state.
- **Downtime (Phase 10):** `interlude_manage`, `crafting_manage`, `gathering_manage`, `housing_manage`.
- **Scenario:** `scripts/seed-fort-caen.ts` seeds *Trouble At Fort Caen* (`docs/fort-caen/`), the Lyrian newbie module.

### Tool Surface: 42 Tools (37 Consolidated + 5 Meta/Event)

The original 195 tools were consolidated into **37 action-based tools** plus 5 standalone meta/event tools using:

- **Action enums** - Each tool handles multiple operations via an `action` parameter
- **Fuzzy matching** - Typo-tolerant action matching with suggestions
- **Guiding errors** - Clear feedback when actions don't match

**Before:** `create_character`, `get_character`, `update_character`, `delete_character`, `list_characters`...
**After:** `character_manage` with action-based CRUD, the Lyrian creation ladder, and progression

### Key Metrics

| Metric | Before | After | Change |
|--------|--------|-------|--------|
| MCP Tools | 195 | 42 | **78% reduction** |
| Tests | 1,242 | 5,837 | +370% coverage |
| Token overhead | ~50K | ~6-8K | **85% reduction** |

### Meta-Tools for Discovery

Five standalone tools support discovery, real-time events, and the durable event inbox:

| Tool | Purpose |
|------|---------|
| `search_tools` | Search tools by keyword, category, or capability |
| `load_tool_schema` | Load full parameter schema before first use |
| `subscribe_to_events` | Subscribe to PubSub event topics (combat, quest, etc.) |
| `unsubscribe_from_events` | Unsubscribe from event topics |
| `poll_events` | Read durable world/combat events from the campaign inbox |

---

## Architecture Philosophy

This engine implements the **Event-Driven Agentic AI Architecture**:

```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│                                                                                         │
│   EVENT                                                                                 │
│     │                                                                                   │
│     ▼                                                                                   │
│   ┌───────────┐     ┌───────────┐     ┌────────────┐     ┌───────────┐     ┌─────────┐ │
│   │  OBSERVE  │ ──▶ │  ORIENT   │ ──▶ │   DECIDE   │ ──▶ │    ACT    │ ──▶ │VALIDATE │ │
│   │           │     │           │     │            │     │           │     │         │ │
│   │ MCP Read  │     │ LLM Brain │     │Orchestrator│     │ MCP Write │     │ Engine  │ │
│   │  Tools    │     │  Analyze  │     │   Plan     │     │   Tools   │     │  Rules  │ │
│   └───────────┘     │           │     │            │     │           │     │         │ │
│         ▲           └───────────┘     └────────────┘     └───────────┘     └────┬────┘ │
│         │                                                                       │      │
│         │                                                                       │      │
│         └───────────────────────────────────────────────────────────────────────┘      │
│                                    WORLD STATE                                         │
│                                  (updates & loops)                                     │
│                                                                                         │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

### The Embodiment Model

| Biological System  | RPG-MCP Component     | Role                                                   |
| ------------------ | --------------------- | ------------------------------------------------------ |
| **Brain**          | LLM Agent (external)  | Strategic reasoning, planning, interpretation          |
| **Nervous System** | Engine + Orchestrator | Validates intent, enforces constraints, routes actions |
| **Reflex Arc**     | Constraint Validator  | Blocks impossible actions before execution             |
| **Sensory Organs** | Observation Tools     | `getObservation`, `queryEntities`, `getWorldSnapshot`  |
| **Muscles**        | Action Tools          | `proposeAction`, `moveEntity`, `attack`, `interact`    |
| **Environment**    | World State + Physics | SQLite-persisted, deterministic, forkable reality      |

**Key invariant**: LLMs propose intentions. The engine validates and executes. LLMs never directly mutate world state.

---

## Consolidated Tools Reference (37 Tools)

### Character & Party

| Tool | Actions | Description |
|------|---------|-------------|
| `character_manage` | create, get, update, list, delete, add_xp, get_progression, level_up, options, unlock_class, unlock_class_ability, buy_breakthrough, finalize_creation, complete_skybound_trial, allocate_skills, grant_elemental_mastery, evaluate_astra_exposure, discord_sheet, wizard_options, discord_wizard, wizard_submit, export_character, import_character, set_token, clear_token | Character CRUD plus the 7-step Lyrian creation ladder (class unlock, breakthroughs, Skybound trials, skill allocation, astra exposure); Discord sheet + creation wizard, export/import, and token binding |
| `party_manage` | create, get, list, update, delete, add_member, remove_member, update_member, set_leader, set_active, get_members, assign_role, set_arc_phase, get_arc_phase, get_context, get_unassigned, move, get_position, get_in_region | Party management, story arcs, and positioning |

### Combat System (Lyrian Chronicles)

| Tool | Actions | Description |
|------|---------|-------------|
| `combat_manage` | create, get, end, load, advance, death_save, lair_action, spawn_quick_enemy, get_history, conclude, apply_condition, remove_condition, clear_burning, discord_tracker | Encounter lifecycle, Lyrian initiative, conditions, the 5-step Encounter Conclusion, and the Discord combat tracker |
| `combat_action` | attack, heal, move, disengage, cast_spell, dash, dodge, help, ready, use_ability, block, defend, prepare, retreat, stand, crawl, push, grapple, interact_object, drop_object, grab_ally, aurasense, mount, dismount, hide, sneak, hunker_down, overwatch, search, escape_map, stride, light/heavy/precise/thrown/opportunity attacks, grit, play_dead, throw_rock | Every combat action — legacy 5e and the Lyrian suite (rulebook §Actions in combat); AP/RP costs, reactions, Downed actions |
| `combat_map` | render, aoe, update_terrain, place_prop, measure, generate_patch, generate_pattern, discord_map, set_background, regen_background, inspect_token, resize_grid, add_overlay, clear_overlay | Tactical grid, Lyrian cover tiers, terrain and AoE; Discord battle-map, backgrounds, token inspection, grid resize, and overlays |

### Lyrian Rules & Skills

| Tool | Actions | Description |
|------|---------|-------------|
| `skill_manage` | check, pressured_create, pressured_roll, encounter_create, encounter_check, encounter_engage, encounter_advance, encounter_get | Skill checks (d20 + sub-stat + main skill + expertise vs DC), Pressured Task Challenges, Skill Encounters |
| `compendium_lookup` | search, get_class, get_ability, get_breakthrough, get_keyword, get_race, get_item, get_lore, get_rule | Read-only lookup into the pinned v0.13.3 compendium; every answer carries provenance |
| `perception_manage` | assess, list_hazards, read_hazard, recover, get_capacity | The Operator's constraint-perception lens (Hierarchy of Controls) |

### Inventory & Economy

| Tool | Actions | Description |
|------|---------|-------------|
| `item_manage` | create, get, list, search, update, delete, catalog_search, catalog_get, materialize | Custom items plus Lyrian catalog lookup/materialization |
| `inventory_manage` | give, remove, transfer, use, extinguish, equip, unequip, get, get_detailed, move_zone | Inventory operations between characters |
| `corpse_manage` | create, get, get_by_character, list_in_encounter, list_nearby, get_inventory, loot, loot_currency, harvest, scavenge, generate_loot, advance_decay, cleanup, loot_table_create, loot_table_get, loot_table_list | Death, loot, Gather Parts / Scavenge |
| `theft_manage` | steal, check, search, recognize, sell, register_fence, report, decay, get_fence, list_fences | Theft with heat tracking |

### World & Spatial

| Tool | Actions | Description |
|------|---------|-------------|
| `world_manage` | create, get, list, delete, update, generate, get_state | Procedural world generation |
| `world_map` | overview, region, tiles, patch, preview, find_poi, suggest_poi | Map queries, DSL patches, POI placement |
| `spatial_manage` | look, generate, update, get_exits, move, list, network_create, network_get, network_list | Dungeon navigation and room networks |

### Quests & NPCs

| Tool | Actions | Description |
|------|---------|-------------|
| `quest_manage` | create, get, list, assign, update_objective, complete_objective, complete, get_log, discord_journal | Quest lifecycle management; Discord quest journal |
| `npc_manage` | create, get_full_context, get_relationship, update_relationship, record_memory, get_history, get_recent, get_context, interact | NPC memory and social interactions |
| `aura_manage` | create, list, get_affecting, process, remove, remove_by_owner, expire | Area effects and buffs/debuffs |

### Magic & Rest

| Tool | Actions | Description |
|------|---------|-------------|
| `scroll_manage` | use, create, identify, get_dc, get, check, create_talisman, inspect_talisman, activate_talisman | Scrolls and Lyrian Talismans |
| `rest_manage` | long, short, rest, eat, advance_day | Recovery, food & starvation |
| `concentration_manage` | check_save, break, get, check_duration, check_auto | Concentration tracking (max 1 per character, Lyrian rules) |

### Downtime (Phase 10)

| Tool | Actions | Description |
|------|---------|-------------|
| `interlude_manage` | start, end, action, errand, list_actions | The Interlude Phase: Interlude Points fund the 14 Basic Interlude Actions; Errand Points mirror 1:1 and fund Errands (rulebook §Interlude) |
| `crafting_manage` | materials_get, materials_add, materials_buy, start_session, action, finalize, get_session, list_sessions | Material pools and crafting sessions with 5 Crafting Dice |
| `gathering_manage` | generate_outcrop, get_outcrop, list_outcrops, reset_day, start_session, strike, settle | Outcrops with 1d20 variation tables; gathering sessions with Strike Dice |
| `housing_manage` | plot_price, buy_plot, contribute, upgrade_house, install_facility, upgrade_facility, use_facility, reset_interlude_uses, list_facilities, hatch_egg, grow_animal, train_animal, list_animals, get_house, list_houses | Plots, house construction, facilities, and animal raising |

### Utility & Meta

| Tool | Actions | Description |
|------|---------|-------------|
| `secret_manage` | create, get, list, update, delete, reveal, check_conditions, get_context, check_leaks | DM secrets with reveal conditions |
| `narrative_manage` | add, batch_add, search, update, get, delete, get_context | Story notes and session history |
| `improvisation_manage` | stunt, apply_effect, get_effects, remove_effect, process_triggers, advance_durations, synthesize, get_spellbook | Rule of Cool and custom effects |
| `math_manage` | roll, probability, solve, simplify, projectile | Dice and calculations |
| `strategy_manage` | create_nation, get_state, propose_alliance, claim_region, resolve_turn, list_nations | Grand strategy simulation |
| `turn_manage` | init, get_status, submit_actions, mark_ready, poll_results | Async turn management |
| `spawn_manage` | spawn_character, spawn_location, spawn_encounter, spawn_preset_location, spawn_tactical, spawn_lyrian_enemy, spawn_lyrian_encounter, list_presets, budget_check | Entity and encounter spawning (legacy + Lyrian) |
| `session_manage` | initialize, get_context, reset_campaign | Session state management; confirm-gated campaign wipe + restart |
| `travel_manage` | travel, loot, rest, travel_stealthily | Party movement and field actions |
| `batch_manage` | create_characters, create_npcs, distribute_items, execute_workflow, list_templates, get_template, execute_sequence | Bulk operations |
| `scene_manage` | set, list, get, current, outline, reveal_scene, reveal_secret, prompt_secret, list_assets, show_asset, list_modules, seed_module | DM-committed shared scenes — the engine-side "what is happening now"; scene outlines/reveals, secret prompts, asset browsing, and module seeding |

### LLM-Driven NPCs (Agents)

| Tool | Actions | Description |
|------|---------|-------------|
| `agent_manage` | create, get, list, update, delete, resume, health, budget, set_slice, remove_slice, toggle_slice, list_slices, narrate, broadcast, preview_prompt, add_secret, list_secrets, remove_secret, add_journal, get_journal, invoke, replay | Bind an LLM (OpenAI / OpenRouter) to a character as an autonomous NPC mind. Modular prompt slices (persona/directive/secrets/narrative_feed/recent/character_state), private journal, audit-logged calls, circuit breaker, plain-text intent declarations for DM dispatch. Auto-invokes on initiative when `auto_on_turn=true`. Emits `npc_action` events to `event_inbox` for frontend polling. |

---

## Installation

### Option 1: npm (Recommended)

```bash
npm install mnehmos.rpg.mcp
```

### Option 2: Standalone Binaries

Download pre-built binaries from [Releases](https://github.com/Canin17/mnehmos.lyrianChronicles.mcp/releases):

```bash
# Windows
.\rpg-mcp-win.exe

# macOS (Intel)
chmod +x rpg-mcp-macos && ./rpg-mcp-macos

# macOS (Apple Silicon)
chmod +x rpg-mcp-macos-arm64 && ./rpg-mcp-macos-arm64

# Linux
chmod +x rpg-mcp-linux && ./rpg-mcp-linux
```

### Option 3: From Source

```bash
git clone https://github.com/Canin17/mnehmos.lyrianChronicles.mcp.git
cd mnehmos.lyrianChronicles.mcp
npm install
npm run build
npm test  # 5836 tests should pass
```

**Try the Lyrian newbie module** — `scripts/seed-fort-caen.ts` seeds *Trouble At Fort Caen* from `docs/fort-caen/` (module text, bootstrap JSON, seed SPEC):

```bash
npx tsx scripts/seed-fort-caen.ts
```

### MCP Client Configuration

**Claude Desktop / MCP Clients:**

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

Security note: pin an explicit package version in `args` to avoid unintentionally running a newly published release.

**Using Binary:**

```json
{
  "mcpServers": {
    "rpg-mcp": {
      "command": "path/to/rpg-mcp-win.exe"
    }
  }
}
```

### Environment Variables

- `RPG_AUDIT_LOG_MAX_ROWS` — newest audit-log rows to keep. Default is a 5,000-row rolling recent-history buffer (pruned as calls are logged); set higher for a longer buffer, or `0` to disable pruning and keep every row. See `.env.example`.

---

## Core Systems

### Combat & Encounters (Lyrian Chronicles)

- **AP/RP turn economy** with upkeep ticks and per-turn resource windows
- **Lyrian initiative** and the Encounter Start phase
- **FILO reaction stack** — Trick Attack / Instant keyword timing (rulebook §Reaction Chains)
- **Attack & defense resolution** — Blanketing/Scatter/Salvo, multi-attack abilities, AoE via target lists
- **Movement, cover, jumping, falling, dragging** — Lyrian cover tiers (low/high/full)
- **Downed lifecycle & the 5-step Encounter Conclusion** (rulebook L906-942)
- **Conditions** — 25 keyword conditions (Prone, Burning, Hellfire, Soaked, …)
- **Mounted combat**, unit tiers (PC / grunt / boss), Danger Level enemy scaling
- **Legacy 5e compatibility** — shared action names route by encounter ruleset

### Lyrian Abilities & Talismans

- **973 true abilities / 182 key abilities** from the pinned catalog
- **Secret Arts, Esoteric Arts (one use per encounter), Miracles (one per encounter)**
- **Domain / Song / Stance / Transformation exclusivity slots**
- **Costs:** AP/RP/Mana with choice and variable ('X') costs, Overcharge, Circuit reductions
- **Saves:** Potency (11 + Focus + bonus) vs 2d10 + Toughness
- **Lyrian Talismans** replace 5e spell scrolls; **Concentration** (max 1 per character)

### Character Creation & Progression

- **188 classes** across three tiers (T1 28 / T2 113 / T3 47)
- **7-step creation ladder** with buy/finalize gates; class tracks & breakthroughs persist
- **EXP overflow & Skybound trials**; **Clim currency**
- **21 main skills** with sub-stats and expertise; **Pressured Task Challenges**; **Skill Encounters**
- **Astra corruption** exposure and evaluation

### Downtime & Crafting

- **Interludes** — Interlude Points (IP) fund the 14 Basic Interlude Actions; Errand Points (EP) mirror 1:1
- **Crafting** — material pools (2 units/Clim market, 1000-unit carry limit), 5 Crafting Dice per session
- **Gathering** — T1/T2 outcrops with 1d20 variation tables, Strike Dice sessions
- **Housing** — plot costs, house construction ledger, facilities, animal raising

### Theft & Economy

- **Stolen item tracking** with heat levels (burning → cold)
- **Witness recording** for theft detection
- **Fence NPCs** with buy rates and heat capacity
- **Item recognition** - original owners detect their stolen goods

### NPC Memory

- **Relationship tracking** (familiarity + disposition)
- **Conversation memory** with importance levels
- **Context injection** for LLM prompts
- **Interaction history** across sessions

### Improvisation Engine

- **Rule of Cool stunts** - "I kick the brazier into the zombies"
- **Custom effects** - Divine boons, curses, transformations
- **Arcane synthesis** - Dynamic spell creation with wild surge risk

---

## Project Structure

```
src/
├── schema/           # Zod schemas: entities, actions, world state, Lyrian character sheets
├── engine/
│   ├── combat/       # Encounters, initiative, Lyrian actions, conditions, encounter conclusion
│   ├── spatial/      # Grid, collision, movement
│   ├── worldgen/     # Procedural generation (12 biomes)
│   ├── lyrian/       # Derived stats, skill taxonomy, progression
│   └── strategy/     # Nation simulation
├── data/
│   ├── creature-presets.ts   # Lyrian enemy templates (Fort Caen module + staples, DL scaling)
│   └── encounter-presets.ts  # Balanced encounter presets
├── storage/
│   ├── migrations.ts # SQLite schema definitions
│   └── repos/        # Repository pattern for persistence
├── server/
│   ├── consolidated/ # 37 action-based tools (+ response-utils.ts shared unwrap)
│   ├── handlers/     # Extracted handler implementations (combat, spatial)
│   ├── consolidated-registry.ts  # Tool registration
│   ├── meta-tools.ts # search_tools, load_tool_schema
│   └── events.ts     # PubSub + MCP notification streaming
└── utils/
    ├── fuzzy-enum.ts      # Action matching with typo tolerance
    └── schema-shorthand.ts # Token-efficient parsing

tests/                # 5836 tests mirroring src/ structure
docs/                 # White paper, ADRs, fort-caen scenario bundle, audit docs
scripts/              # seed-fort-caen.ts, Lyrian catalog sync
config/               # lyrian-v0.13.3-runtime.json (pinned rules catalog)
```

---

## Design Principles

1. **LLMs propose, never execute**
   The brain suggests; the nervous system validates.

2. **All action is tool-mediated**
   No direct world mutation. Every change flows through MCP tools.

3. **Validation precedes observation**
   Act → Validate → Observe. The reflex arc pattern.

4. **Deterministic outcomes**
   Same inputs → same outputs. Always reproducible.

5. **Schema-driven everything**
   Zod validates all data at boundaries. Type safety end-to-end.

6. **Anti-hallucination by design**
   LLMs cannot cast abilities they don't know or claim damage they didn't roll.

7. **Token efficiency**
   37 consolidated tools with action routing reduce context overhead by 85%.

8. **Guiding errors**
   Invalid actions return suggestions, not just failures.

## Tool-surface policy

The consolidated MCP contracts are the public tool surface. The older
world-map helpers in `src/server/tools.ts` are retained in compatibility mode
as an internal adapter because `world_map` still delegates to their validated
world persistence and patch implementation. New public tools must be added to
the consolidated contracts, and the adapter matrix is enforced by
`src/server/legacy-surface-policy.ts`.

---

## Test Coverage

```bash
npm test
# 5836 tests passing, 2 skipped
# 288 test files
# Coverage across all 42 tools (37 consolidated + 5 meta/event)
```

---

## Contributing

Contributions welcome! Please:

1. Fork the repo
2. Create a feature branch (`git checkout -b feature/your-feature`)
3. Write tests for new functionality
4. Follow existing code style (TypeScript + Zod + tests)
5. Submit a pull request

---

## Roadmap

- [x] Lyrian ability pipeline with validation (P7.1–P7.4)
- [x] Theft and fence economy
- [x] Corpse and loot mechanics
- [x] NPC memory and relationships
- [x] Improvisation engine
- [x] Tool consolidation (195 → 42)
- [x] Fuzzy action matching
- [x] Preset systems (creatures, encounters, locations)
- [x] Cover mechanics in combat (Lyrian cover tiers)
- [ ] WebSocket real-time subscriptions
- [ ] Dialogue tree system
- [ ] Quest chains with prerequisites

---

## License

[ISC](LICENSE) — Use freely, attribution appreciated.

---

## Related

- [Model Context Protocol Specification](https://modelcontextprotocol.io)
- [rpg-mcp-live](https://github.com/Mnehmos/rpg-mcp-live) — hosted web product consuming this engine over HTTP
- [Quest Keeper AI](https://github.com/Mnehmos/QuestKeeperAI-v2) — Desktop AI dungeon master using this engine

---

## Documentation

- **[CLAUDE.md](CLAUDE.md)** - Development instructions
- **[docs/WHITE_PAPER.md](docs/WHITE_PAPER.md)** - Design philosophy and architecture
- **[docs/LLMSpatialGuide.md](docs/LLMSpatialGuide.md)** - LLM spatial navigation guide
- **[docs/ADR-006-lyrian-chronicles-ruleset.md](docs/ADR-006-lyrian-chronicles-ruleset.md)** - The Lyrian Chronicles ruleset decision
- **[docs/ADR-007-internal-pubsub-listener-policy.md](docs/ADR-007-internal-pubsub-listener-policy.md)** - The three log tables and the internal Pub/Sub listener policy
- **[docs/fort-caen/](docs/fort-caen/)** - *Trouble At Fort Caen* scenario bundle (module text, bootstrap JSON, seed SPEC)
- **[docs/ADR-005-unified-ownership-architecture.md](docs/ADR-005-unified-ownership-architecture.md)** - Target ownership architecture
- **[docs/EXECUTION-PRIORITIES-unified-ownership.md](docs/EXECUTION-PRIORITIES-unified-ownership.md)** - Outcome-based execution priorities

---

<p align="center">
<em>"AI-native autonomic organisms capable of maintaining and improving themselves in complex environments"</em>
</p>