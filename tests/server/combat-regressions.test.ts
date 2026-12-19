
import { handleCreateEncounter, handleExecuteCombatAction, resolveCombatEngine } from '../../src/server/handlers/combat-handlers.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { CombatEngine } from '../../src/engine/combat/engine.js';

// The previous vi.mock here targeted '../../src/server/db.js', a path that
// does not exist — so it never intercepted anything, and these tests were
// really running against the database the handlers created implicitly. Using
// the real in-memory database makes that explicit instead of accidental.
import { useInMemoryDatabase } from '../helpers/test-db.js';

describe('Combat Regressions', () => {
    useInMemoryDatabase();

    const mockCtx = { sessionId: 'test-session', connectionId: 'test-conn' };

    beforeEach(() => {
        const manager = getCombatManager();
        manager.clear();
    });

    it('should fuzzy match "Goblin Warrior" to "goblin" preset and populate AC', async () => {
        const result = await handleCreateEncounter({
            seed: 'test-seed',
            participants: [
                {
                    id: 'goblin-1',
                    name: 'Goblin Warrior', // Should match 'goblin'
                    hp: 7,
                    maxHp: 7,
                    initiativeBonus: 2,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        // Extract encounter ID from output
        const output = result.content[0].text;
        const encounterId = output.match(/Encounter ID: (encounter-[\w-]+)/)?.[1];
        expect(encounterId).toBeDefined();

        const engine = getCombatManager().get(`test-session:${encounterId}`);
        const goblin = engine?.getState().participants.find(p => p.id === 'goblin-1');

        expect(goblin).toBeDefined();
        expect(goblin?.ac).toBe(15); // Goblin preset AC
        expect(goblin?.name).toBe('Goblin'); // Should adopt preset name
    });

    it('should block "damage" parameter in cast_spell (CRIT-006 anti-hallucination)', async () => {
        // Setup encounter first
        const initResult = await handleCreateEncounter({
            seed: 'test-seed-2',
            participants: [
                { id: 'wizard', name: 'Wizard', hp: 20, maxHp: 20, isEnemy: false, initiativeBonus: 0, conditions: [] },
                { id: 'target', name: 'Target', hp: 20, maxHp: 20, isEnemy: true, initiativeBonus: 0, conditions: [] }
            ]
        }, mockCtx);

        const encounterId = initResult.content[0].text.match(/Encounter ID: (encounter-[\w-]+)/)?.[1];

        // Try casting spell with forbidden "damage" parameter
        // CRIT-006: Should throw error to prevent LLM hallucination attacks
        try {
            await handleExecuteCombatAction({
                encounterId,
                action: 'cast_spell',
                actorId: 'wizard',
                targetId: 'target',
                spellName: 'Firebolt',
                slotLevel: 1,
                damage: 5, // SECURITY: This should be blocked
                damageType: 'fire'
            }, mockCtx);
            // If we reach here, the validation failed
            expect.fail('Expected damage parameter validation to throw error');
        } catch (e: any) {
            // CRIT-006: Should fail because of damage parameter validation
            expect(e.message).toContain('damage parameter not allowed');
        }
    });

    // ═══════════════════════════════════════════════════════════════════════
    // resolveCombatEngine — the single race-safe auto-load path (Ponytail #8)
    // ═══════════════════════════════════════════════════════════════════════

    describe('resolveCombatEngine (Ponytail #8)', () => {
        async function makeEncounter(seed: string): Promise<string> {
            const created = await handleCreateEncounter({
                seed,
                participants: [
                    { id: 'hero', name: 'Hero', hp: 10, maxHp: 10, initiativeBonus: 0, conditions: [] }
                ]
            }, mockCtx);
            return created.content[0].text.match(/Encounter ID: (encounter-[\w-]+)/)![1];
        }

        it('returns the manager engine when present (no DB reload)', async () => {
            const encounterId = await makeEncounter('race-existing');
            const manager = getCombatManager();
            const inMemory = manager.get(`${mockCtx.sessionId}:${encounterId}`);
            expect(inMemory).not.toBeNull();

            expect(resolveCombatEngine(encounterId, mockCtx.sessionId)).toBe(inMemory);
        });

        it('auto-loads from the DB when the engine is not in memory', async () => {
            const encounterId = await makeEncounter('race-autoload');
            const manager = getCombatManager();
            manager.delete(`${mockCtx.sessionId}:${encounterId}`); // force the auto-load path

            const engine = resolveCombatEngine(encounterId, mockCtx.sessionId);
            expect(engine).not.toBeNull();
            // It registered itself with the manager (auto-load + create).
            expect(manager.get(`${mockCtx.sessionId}:${encounterId}`)).toBe(engine);
        });

        it('adopts the winner engine when create races (PR #60 pattern)', async () => {
            const encounterId = await makeEncounter('race-lost');
            const manager = getCombatManager();
            manager.delete(`${mockCtx.sessionId}:${encounterId}`);

            const winner = new CombatEngine('winner');
            // Simulate the race: the existence-check get() misses, create()
            // throws because another request won, and the adopt get() returns
            // the winner's engine.
            let getCalls = 0;
            vi.spyOn(manager, 'get').mockImplementation((id: string) => {
                getCalls += 1;
                return getCalls === 1 ? null : (winner as CombatEngine);
            });
            vi.spyOn(manager, 'create').mockImplementation(() => {
                throw new Error('Encounter already exists');
            });

            const result = resolveCombatEngine(encounterId, mockCtx.sessionId);
            expect(result).toBe(winner);

            vi.restoreAllMocks();
        });
    });
});
