# tests/contracts — locked canonical contract suite

Four LOCKED category files, each carrying the banner
**LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION**,
pinning the end-to-end invariants of the whole MCP program. Fast,
self-contained, no shared state between files:

| File | Category |
|---|---|
| `core-engine.contract.test.ts` | Tool registry & Zod schema validity (37 consolidated + 5 meta/event tools), unit-of-work all-or-nothing rollback, CombatRNG snapshot/restore determinism, seeded RNG threading (no Math.random leaks), audit_logs retention (maxRows; 0 disables), event_inbox / event_logs durable queues, agent runtime smoke (competency ladder + circuit breaker) |
| `lyrian-rules.contract.test.ts` | The 188-class catalog (tier census 28/113/47, uniform 7-step ladder, internalLevel 0–7, Spirit Core separation, zero crashes / zero unverifiable clauses), derived-stat formulas, crafting / gathering / skill-check resolvers, combat & magic smoke |
| `character-discord.contract.test.ts` | The 9-tab `discord_sheet` (tabs, colon-tolerant customId + 100-char bound, gear zone grouping + burden/Clim totals, owner footer, no Private Copy), portable `export_character` / `import_character` (DB#1 → DB#2 parity, owner fields, new_id/error collision, rollback safety) |
| `world-premades.contract.test.ts` | Premade Turn-0 disclosure (Scene 1 first in `listRecent()`, paused skill encounters, zero-spoiler outline/list/current + the PC/NPC agent `scene.ts` slice, reveal persistence), module assets (`GM_ONLY_ASSET` refusal, source stripping, `discordAsset` posting), quest / narrative / world smoke |

## Change control

- Each file's banner is the lock of record; this README restates it.
- `.github/CODEOWNERS` protects `/tests/contracts/`. Enforcement needs
  branch protection with "Require review from Code Owners" enabled; until
  then the banner + this file are the process of record.
- Run it: `npm run test:contract` (the whole directory).

## Relationship to the unit tests

The unit test files under `tests/` keep their edge-case coverage — these
files do not replace them. They are the canonical cross-subsystem gate: a
change here is a CONTRACT change (an invariant moved) and needs explicit
owner permission even when the unit tests still pass.