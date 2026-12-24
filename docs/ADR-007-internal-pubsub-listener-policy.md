## ADR-007: Internal Pub/Sub Listener Policy (and the Three Log Tables)

### Status
Accepted

### Date
2026-12-20

### Context

The engine has three SQLite log tables that are easy to confuse, and one Pub/Sub system (`src/engine/pubsub.ts`) whose listener wiring looks "incomplete" against the white paper's Event System section ("Systems react — e.g., Quest System would listen for `RAT_KILLED` to update objective"). Contributors have repeatedly asked: which table is the event log, why isn't anything listening to combat events, and should we wire listeners everywhere to match the paper?

The three tables, verified against the code:

| Table | Repo | Role |
|---|---|---|
| `audit_logs` | `src/storage/audit.repo.ts` | Rolling MCP tool-call buffer. `AuditLogger.wrapHandler` (`src/server/audit.ts`) appends one row per audited tool call. Newest 5,000 rows kept by default; `RPG_AUDIT_LOG_MAX_ROWS` overrides it, `0` disables pruning entirely. A recent-history aid, not an archive. |
| `event_inbox` | `src/storage/repos/event-inbox.repo.ts` | Durable, polled notification queue for the frontend/agent. Producers today: `invokeAgent` emits `npc_action` rows (`src/agent/runtime/invoke.ts`), and `registerEventInboxBridge` (`src/server/events.ts`) bridges `world`/`combat` pubsub events into it. Consumed via the `poll_events` tool. |
| `event_logs` | `src/storage/repos/event-log.repo.ts` | Structured domain event log (`EventLogRepository.append`). Written today **only** by `perception_manage` (`perception_assessment`) and `math_manage` (`calculation`) — a historical quirk of those two tools, not a universal event sink. |

Meanwhile the in-process Pub/Sub has real emitters — the combat engine publishes ~30 `combat` events (`encounter_started`, `attack`, `damage_applied`, `lyrian_downed_state`, …) and the world-map tool publishes `world` events (`patch_applied`) — but only two subscriber families exist: the inbox bridge and the live `subscribe_to_events` MCP tool. No domain system (quest, narrative, secret) subscribes.

### Decision

1. **Do not wire internal Pub/Sub listeners broadly just to match the white paper.** The paper's listener examples (`RAT_KILLED`, `ENTITY_MOVED`) describe an aspirational decoupling, not the current design. Each listener is a second writer reacting to a commit, and the engine's value is that one tool call is one all-or-nothing unit of work; broad reaction wiring would add ordering and rollback questions without a consumer that needs them today.

2. **The good candidate class for a future listener is opt-in strict numeric counters** — e.g. "kill 5 goblins". These are the objectives a machine can verify without judgment: the event carries the fact (`type: 'death_save_failure'`, downed state, item collected), the counter is arithmetic, and the objective can auto-complete via `QuestRepository.updateObjectiveProgress` (`src/storage/repos/quest.repo.ts`). A listener for this class is safe because it only *records* a count the engine already proved.

3. **Narrative quest objectives stay DM-judged.** Creative resolution — negotiating past a guard instead of killing, hiding instead of fighting, "explore the ruins" satisfied by any plausible route — must not be bypassed by a listener that fires on the first matching event. The DM (or the GM-facing `quest_manage` actions) decides when the narrative condition is met; the engine records the decision.

4. **Any future listener must emit its side effects via `afterCommit()`** per the unit-of-work contract in `CLAUDE.md` ("Side effects that announce a change (pubsub) go through `afterCommit()`, so nothing is announced for a rolled-back call"). A listener that writes durable state must therefore either subscribe with `{ transactional: true }` (running inside the publishing call's transaction, like the inbox bridge) or defer through `afterCommit()`, so a rolled-back tool call can never announce — or record — an event that never committed.

### Consequences

Positive:
- Contributors get one place that names each log table's role and the deliberate reason listener wiring is narrow; the white paper's Event System section now points here instead of implying universal serialization.
- The counter-vs-narrative split gives future quest automation a ready decision rule: machine-verifiable counts may listen; story conditions stay with the DM.
- No runtime behavior changes — this ADR and the accompanying doc/comment fixes record the existing design.

Trade-offs:
- The white paper's `RAT_KILLED` example remains aspirational; readers who want quest auto-completion from combat events must add the first narrow listener themselves, under rules 2–4.
- `event_logs` stays a two-writer table until a third consumer appears; renaming or merging it with `event_inbox` was considered and rejected (different consumers: durable domain record vs. polled frontend queue).

### Related ADRs
- ADR-005: Unified Ownership Architecture (Contract-First Multi-Adapter)
- ADR-006: Lyrian Chronicles v0.13.3 Ruleset Migration (Clean Break from D&D 5e)

### Source
- `docs/WHITE_PAPER.md` §8 (Event System) — updated to describe the three log tables and link here
- `src/engine/pubsub.ts`, `src/server/events.ts`, `src/server/audit.ts`
- `src/storage/audit.repo.ts`, `src/storage/repos/event-inbox.repo.ts`, `src/storage/repos/event-log.repo.ts`
- `src/storage/repos/quest.repo.ts` (`updateObjectiveProgress`), `src/schema/quest.ts` (objective types incl. `kill`)
- `CLAUDE.md` — unit-of-work / `afterCommit()` contract
