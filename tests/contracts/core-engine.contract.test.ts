/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * core-engine — the program's load-bearing mechanics, end to end:
 *
 *   1. MCP tool registry & Zod schema validity — all 37 consolidated tools
 *      (single-source contracts + registry projection) and the 5 meta/event
 *      tools (42 registered tools total).
 *   2. Unit-of-work all-or-nothing — SQLite rollback, onRollback undos,
 *      afterCommit deferral, isError responses rolling back like throws.
 *   3. CombatRNG snapshot/restore determinism — the engine's rollback vehicle.
 *   4. Seeded RNG threading — no Math.random leaks when seeded/injected.
 *   5. audit_logs retention — positive maxRows keeps the newest; 0 disables.
 *   6. event_inbox / event_logs — durable queues (push/poll/claim/append).
 *   7. Agent runtime smoke — competency ladder + Spirit Core tiers + circuit.
 *
 * Change control: banner above, tests/contracts/README.md, CODEOWNERS,
 * `npm run test:contract`. The unit test files keep the edge coverage.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */
import { closeDb, getDb } from '../../src/storage/index.js';
import { ConsolidatedTools } from '../../src/server/consolidated/index.js';
import { buildConsolidatedRegistry } from '../../src/server/consolidated-registry.js';
import { getToolDescriptors } from '../../src/server/consolidated/contracts.js';
import { MetaTools } from '../../src/server/meta-tools.js';
import { EventTools } from '../../src/server/events.js';
import { atomic, inUnitOfWork, onRollback, afterCommit, isErrorResponse } from '../../src/storage/unit-of-work.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { AuditRepository } from '../../src/storage/audit.repo.js';
import { EventInboxRepository } from '../../src/storage/repos/event-inbox.repo.js';
import { EventLogRepository } from '../../src/storage/repos/event-log.repo.js';
import { CombatRNG } from '../../src/engine/combat/rng.js';
import { CombatEngine, type CombatParticipant } from '../../src/engine/combat/engine.js';
import { resolveSkillCheck } from '../../src/engine/lyrian/skill-check.js';
import { resolveLyrianSave } from '../../src/engine/magic/ability-resolver.js';
import { generateOutcrop } from '../../src/engine/lyrian/gathering.js';
import { resolveCompetency, resolveCharacterCompetency, spiritCoreTier, LADDER_MAX_REASON } from '../../src/agent/runtime/competency.js';
import { shouldTripCircuit } from '../../src/agent/runtime/circuit.js';
import { ProviderError } from '../../src/agent/provider/types.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';
import type { LyrianMainStats } from '../../src/schema/character.js';

// ── fixtures ───────────────────────────────────────────────────────────────

const PC_STATS: LyrianMainStats = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS: LyrianMainStats = { power: 3, focus: 2, agility: 3, toughness: 2 };

function lyrianParticipant(
    id: string,
    name: string,
    overrides: Partial<CombatParticipant> = {},
): CombatParticipant {
    return {
        id,
        name,
        initiativeBonus: 0,
        hp: 20,
        maxHp: 20,
        conditions: [],
        isEnemy: !id.startsWith('pc-'),
        unitTier: 'pc',
        mainStats: PC_STATS,
        ...overrides,
    };
}

function seededEncounterState(seed: string) {
    const engine = new CombatEngine(seed);
    engine.startEncounter([
        lyrianParticipant('pc-1', 'Hero'),
        lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS }),
    ]);
    return engine.getState()!;
}

afterAll(() => {
    closeDb();
});

// ============================================================================
// 1 · MCP TOOL REGISTRY & ZOD SCHEMA VALIDITY
// ============================================================================

describe('1 · tool registry & Zod schema validity', () => {
    it('37 consolidated tools, each a single-source descriptor-backed contract', () => {
        expect(ConsolidatedTools).toHaveLength(37);
        const names = ConsolidatedTools.map(tool => tool.name);
        expect(new Set(names).size).toBe(37);

        const descriptors = getToolDescriptors();
        for (const tool of ConsolidatedTools) {
            // One contract per tool: metadata, schemas, action docs and the
            // handler are the SAME objects (no drifting second description).
            expect(tool.metadata.name).toBe(tool.name);
            expect(tool.metadata.description).toBe(tool.description);
            expect(tool.schema).toBe(tool.inputSchema);
            expect(tool.actionSchemas).toBeDefined();
            expect(typeof tool.handler).toBe('function');
            // defineToolContract throws without a descriptor — every tool has one.
            expect(descriptors[tool.name], tool.name).toBeDefined();
            expect(tool.metadata.category.length, tool.name).toBeGreaterThan(0);
            expect(Array.isArray(tool.metadata.keywords), tool.name).toBe(true);
            expect(Array.isArray(tool.metadata.capabilities), tool.name).toBe(true);
            expect(['low', 'medium', 'high', 'variable']).toContain(tool.metadata.estimatedTokenCost);
        }
    });

    it('the runtime registry is a projection of those contracts', () => {
        const registry = buildConsolidatedRegistry();
        for (const tool of ConsolidatedTools) {
            const entry = registry[tool.name];
            expect(entry, tool.name).toBeDefined();
            expect(entry.metadata).toBe(tool.metadata);
            expect(entry.schema).toBe(tool.schema);
            expect(entry.actionSchemas).toBe(tool.actionSchemas);
            expect(entry.handler).toBe(tool.handler);
        }
    });

    it('every action schema is a valid Zod schema keyed by its action literal', () => {
        let totalActions = 0;
        for (const tool of ConsolidatedTools) {
            const docs = tool.actionSchemas as Record<string, { schema: any; aliases: string[] }>;
            const actions = Object.keys(docs);
            expect(actions.length, tool.name).toBeGreaterThan(0);
            for (const action of actions) {
                const doc = docs[action];
                expect(typeof doc.schema.safeParse, `${tool.name}.${action}`).toBe('function');
                expect(Array.isArray(doc.aliases), `${tool.name}.${action}.aliases`).toBe(true);
                // The schema's own action discriminator accepts its key: a
                // mismatching literal is the only issue that can carry an
                // 'action' path (missing required fields carry their own).
                const parsed = doc.schema.safeParse({ action });
                const actionIssue = parsed.success
                    ? undefined
                    : parsed.error.issues.find((issue: any) => issue.path[0] === 'action');
                expect(actionIssue, `${tool.name}.${action}: action literal`).toBeUndefined();
            }
            totalActions += actions.length;
        }
        // 37 action-routed tools — a couple hundred actions across them.
        expect(totalActions).toBeGreaterThan(100);
    });

    it('registers 5 meta/event tools beyond the 37 consolidated (42 total)', () => {
        expect(MetaTools.SEARCH_TOOLS.name).toBe('search_tools');
        expect(MetaTools.LOAD_TOOL_SCHEMA.name).toBe('load_tool_schema');
        expect(EventTools.SUBSCRIBE.name).toBe('subscribe_to_events');
        expect(EventTools.POLL.name).toBe('poll_events');
        // The exported meta/event surface is exactly these 4; the fifth
        // (unsubscribe_from_events) is registered inline by registerEventTools
        // — 37 consolidated + 5 meta/event = 42 protocol tools.
        expect(Object.keys(MetaTools).sort()).toEqual(['LOAD_TOOL_SCHEMA', 'SEARCH_TOOLS']);
        expect(Object.keys(EventTools).sort()).toEqual(['POLL', 'SUBSCRIBE']);
        for (const schema of [
            MetaTools.SEARCH_TOOLS.inputSchema,
            MetaTools.LOAD_TOOL_SCHEMA.inputSchema,
            EventTools.SUBSCRIBE.inputSchema,
            EventTools.POLL.inputSchema,
        ]) {
            expect(typeof schema.safeParse).toBe('function');
        }
    });
});

// ============================================================================
// 2 · UNIT OF WORK — ALL-OR-NOthing
// ============================================================================

describe('2 · unit of work — all-or-nothing', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    it('a thrown unit rolls back the DB row, runs the undo, and drops afterCommit', async () => {
        const worldRepo = new WorldRepository(getDb());
        let undoFired = false;
        let commitFired = false;
        expect(inUnitOfWork()).toBe(false);

        await expect(atomic(async () => {
            expect(inUnitOfWork(), 'inside the unit').toBe(true);
            worldRepo.create({
                id: 'uow-1', name: 'UoW World', seed: 'uow',
                width: 10, height: 10,
                createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP,
            });
            onRollback(() => { undoFired = true; });
            afterCommit(() => { commitFired = true; });
            throw new Error('boom');
        })).rejects.toThrow('boom');

        // SQLite rolled back; the in-memory undo ran; the deferred effect dropped.
        expect(new WorldRepository(getDb()).findById('uow-1')).toBeNull();
        expect(undoFired).toBe(true);
        expect(commitFired).toBe(false);
        expect(inUnitOfWork()).toBe(false);
    });

    it('a clean unit commits the row and fires afterCommit', async () => {
        const worldRepo = new WorldRepository(getDb());
        let undoFired = false;
        let commitFired = false;

        await atomic(async () => {
            worldRepo.create({
                id: 'uow-2', name: 'UoW World', seed: 'uow',
                width: 10, height: 10,
                createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP,
            });
            onRollback(() => { undoFired = true; });
            afterCommit(() => { commitFired = true; });
        });

        expect(new WorldRepository(getDb()).findById('uow-2')).toBeTruthy();
        expect(undoFired).toBe(false);
        expect(commitFired).toBe(true);
    });

    it('an isError result rolls back like a throw', async () => {
        expect(isErrorResponse({ isError: true })).toBe(true);
        expect(isErrorResponse({ success: true })).toBe(false);

        const worldRepo = new WorldRepository(getDb());
        const result = await atomic(async () => {
            worldRepo.create({
                id: 'uow-3', name: 'UoW World', seed: 'uow',
                width: 10, height: 10,
                createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP,
            });
            return { isError: true, message: 'poison' };
        });
        expect(result.isError).toBe(true);
        expect(new WorldRepository(getDb()).findById('uow-3')).toBeNull();
    });
});

// ============================================================================
// 3 · COMBAT RNG SNAPSHOT / RESTORE
// ============================================================================

describe('3 · CombatRNG snapshot/restore determinism', () => {
    it('same seed → identical sequences; restore() rewinds the dice', () => {
        const a = new CombatRNG('contract-seed');
        const b = new CombatRNG('contract-seed');
        const notations = ['1d20', '2d6+3', '1d8-1', '4d6', '1d100'];
        expect(notations.map(n => a.roll(n))).toEqual(notations.map(n => b.roll(n)));

        // Snapshot mid-stream, roll ahead, restore: the tail replays exactly.
        const snap = a.snapshot();
        const tail = [a.roll('1d6'), a.roll('1d6'), a.roll('1d6')];
        a.restore(snap);
        expect([a.roll('1d6'), a.roll('1d6'), a.roll('1d6')]).toEqual(tail);
    });

    it('CombatEngine snapshot/restore rewinds state AND dice (AF-06 counter rides the snapshot)', () => {
        const engine = new CombatEngine('contract-engine');
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero'),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS }),
        ]);
        const before = JSON.parse(JSON.stringify(engine.getState()));
        const snap = engine.snapshot();

        // Mutate: damage a participant and advance the turn.
        engine.applyDamage('pc-1', 7);
        engine.nextTurn();
        expect(JSON.parse(JSON.stringify(engine.getState()))).not.toEqual(before);

        engine.restore(snap);
        expect(JSON.parse(JSON.stringify(engine.getState()))).toEqual(before);
    });
});

// ============================================================================
// 4 · SEEDED RNG THREADING — NO Math.random LEAKS
// ============================================================================

describe('4 · seeded RNG threading — no Math.random leaks when seeded', () => {
    it('resolvers are deterministic per seed (skill check, save, outcrop)', () => {
        const skillInput = {
            skill: 'athletics' as const,
            skillPoints: 5,
            subStats: { fitness: 4 },
            dc: 15,
            seed: 'contract-sc',
        };
        expect(resolveSkillCheck(skillInput)).toEqual(resolveSkillCheck(skillInput));

        const saveInput = { casterFocus: 4, targetToughness: 3, seed: 'contract-save' };
        expect(resolveLyrianSave(saveInput)).toEqual(resolveLyrianSave(saveInput));

        const outcropInput = { tier: 1 as const, difficulty: 'standard' as const, seed: 'contract-outcrop' };
        expect(generateOutcrop(outcropInput)).toEqual(generateOutcrop(outcropInput));
    });

    it('injected rollers beat seeds (explicit control)', () => {
        const res = resolveSkillCheck({
            skill: 'athletics',
            skillPoints: 5,
            subStats: { fitness: 4 },
            dc: 15,
            seed: 'contract-sc',
            rollD20: () => 10,
        });
        expect(res.roll).toBe(10);
        expect(res.total).toBe(10 + 4 + 5); // d20 + sub stat + skill points
    });

    it('CombatEngine initiative is deterministic per seed', () => {
        const a = seededEncounterState('contract-init-det');
        const b = seededEncounterState('contract-init-det');
        expect(a.turnOrder).toEqual(b.turnOrder);
        expect(a.participants.map(p => p.initiative)).toEqual(b.participants.map(p => p.initiative));
    });
});

// ============================================================================
// 5 · audit_logs RETENTION
// ============================================================================

describe('5 · audit_logs retention', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    function insertN(repo: AuditRepository, n: number): void {
        for (let i = 0; i < n; i++) {
            repo.create({
                action: 'contract_audit',
                actorId: 'a',
                targetId: 't',
                details: { i },
                timestamp: FIXED_TIMESTAMP,
            });
        }
    }

    function auditCount(): number {
        return (getDb().prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as any).c as number;
    }

    it('positive maxRows keeps only the newest rows', () => {
        const repo = new AuditRepository(getDb(), { maxRows: 150 });
        insertN(repo, 200);
        // Prune fires every 100 inserts; at insert 200 the 150-row cap bites.
        expect(auditCount()).toBe(150);
        const oldest = getDb()
            .prepare('SELECT details FROM audit_logs ORDER BY id ASC LIMIT 1')
            .get() as any;
        expect(JSON.parse(oldest.details)).toEqual({ i: 50 });
    });

    it('maxRows: 0 disables pruning entirely', () => {
        const repo = new AuditRepository(getDb(), { maxRows: 0 });
        insertN(repo, 25);
        expect(repo.prune()).toBe(0);
        expect(auditCount()).toBe(25);
    });

    it('RPG_AUDIT_LOG_MAX_ROWS=0 disables pruning for default-constructed repos', () => {
        const prev = process.env.RPG_AUDIT_LOG_MAX_ROWS;
        process.env.RPG_AUDIT_LOG_MAX_ROWS = '0';
        try {
            const repo = new AuditRepository(getDb());
            insertN(repo, 20);
            expect(repo.prune()).toBe(0);
            expect(auditCount()).toBe(20);
        } finally {
            if (prev === undefined) delete process.env.RPG_AUDIT_LOG_MAX_ROWS;
            else process.env.RPG_AUDIT_LOG_MAX_ROWS = prev;
        }
    });
});

// ============================================================================
// 6 · event_inbox / event_logs
// ============================================================================

describe('6 · event_inbox / event_logs durable queues', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    it('event_inbox: push → priority-ordered poll → pollAndConsume claims once', () => {
        const inbox = new EventInboxRepository(getDb());
        inbox.push({ eventType: 'combat_update', payload: { low: true }, sourceType: 'combat', sourceId: 'enc-1', priority: 1 });
        inbox.push({ eventType: 'world_change', payload: { high: true }, sourceType: 'world', priority: 5 });

        const polled = inbox.poll();
        expect(polled).toHaveLength(2);
        expect(polled[0].priority).toBe(5); // priority DESC, then time ASC
        expect(polled[0].payload).toEqual({ high: true });
        expect(polled[0].eventType).toBe('world_change');
        expect(polled[1].payload).toEqual({ low: true });

        // Durable claim: pollAndConsume returns + marks; a second poll is empty.
        const claimed = inbox.pollAndConsume();
        expect(claimed).toHaveLength(2);
        expect(inbox.poll()).toHaveLength(0);
        expect(inbox.getPendingCount()).toBe(0);
    });

    it('event_logs: append persists domain records', () => {
        const log = new EventLogRepository(getDb());
        const id = log.append('combat_update', { encounterId: 'enc-1', round: 2 }, FIXED_TIMESTAMP);
        expect(Number.isInteger(id)).toBe(true);

        const row = getDb()
            .prepare('SELECT type, payload, timestamp FROM event_logs WHERE id = ?')
            .get(id) as any;
        expect(row.type).toBe('combat_update');
        expect(JSON.parse(row.payload)).toEqual({ encounterId: 'enc-1', round: 2 });
        expect(row.timestamp).toBe(FIXED_TIMESTAMP);
    });
});

// ============================================================================
// 7 · AGENT RUNTIME SMOKE — COMPETENCY LADDER + CIRCUIT BREAKER
// ============================================================================

describe('7 · agent runtime smoke — competency ladder + circuit breaker', () => {
    it('Spirit Core tiers gate at 5000 / 10000', () => {
        expect(spiritCoreTier(0)).toBe('base');
        expect(spiritCoreTier(4999)).toBe('base');
        expect(spiritCoreTier(5000)).toBe('ascendant');
        expect(spiritCoreTier(9999)).toBe('ascendant');
        expect(spiritCoreTier(10000)).toBe('skybound');
    });

    it('reason runs the competency ladder; out-of-range clamps to the top rung', () => {
        expect(resolveCharacterCompetency({ subStats: { reason: 0 } })).toMatchObject({
            reason: 0, tier: 'reasonless', model: 'babbage-002', source: 'stat_derived',
        });
        expect(resolveCharacterCompetency({ subStats: { reason: 7 } })).toMatchObject({
            reason: 7, tier: 'seasoned', model: 'gpt-4.1-mini', reasoningEffort: null,
        });
        expect(resolveCharacterCompetency({ subStats: { reason: 10 } })).toMatchObject({
            reason: 10, tier: 'genius', model: 'gpt-5-mini', reasoningEffort: 'high',
        });
        // 18 clamps to LADDER_MAX_REASON (12) — the superhuman rung.
        expect(resolveCharacterCompetency({ subStats: { reason: 18 } })).toMatchObject({
            reason: LADDER_MAX_REASON, tier: 'superhuman', model: 'gpt-5.5', reasoningEffort: 'xhigh',
        });
    });

    it('Spirit Core tier bonus + overrides layer on the ladder', () => {
        // +2 skybound bonus: reason 10 ascends to 12 (superhuman).
        expect(resolveCompetency(10, null, 10000)).toMatchObject({
            reason: 12, tier: 'superhuman', model: 'gpt-5.5', spiritCoreTier: 'skybound',
        });
        const overridden = resolveCompetency(7, { model: 'gpt-5-mini' }, 0);
        expect(overridden.model).toBe('gpt-5-mini');
        expect(overridden.source).toBe('override');
    });

    it('circuit breaker: transport errors trip, auth does not, empty content does not', () => {
        expect(shouldTripCircuit(new Error('unknown'))).toBe(true);
        expect(shouldTripCircuit(new ProviderError('t', 'timeout'))).toBe(true);
        expect(shouldTripCircuit(new ProviderError('n', 'network'))).toBe(true);
        expect(shouldTripCircuit(new ProviderError('r', 'rate_limited'))).toBe(true);
        expect(shouldTripCircuit(new ProviderError('k', 'auth'))).toBe(false);
        expect(shouldTripCircuit(new ProviderError('Empty content', 'malformed'))).toBe(false);
    });
});