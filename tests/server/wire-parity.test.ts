/**
 * Audit A1 (cycle 20261224-1651, trust-boundaries): the SDK wire parse is a
 * plain z.object(schemaShape(inputSchema.extend({sessionId}))) with NO
 * passthrough (sdk mcp.js validateToolInput -> normalizeObjectSchema ->
 * objectFromShape), so any key declared only on a per-action schema is
 * stripped before the action router validates — and withSession re-parses
 * with entry.schema, stripping again. Four fields leaked: interlude
 * errand (REQUIRED — the errand action was dead on the wire), combat
 * get_history round/limit (silent fallback to all-rounds/default-20), and
 * perception assess _interrupt (test hook unreachable).
 *
 * Test 1 pins wire parity across all 37 tools (catches future drift
 * class-wide). Test 2 pins the four fields end-to-end: wire -> session ->
 * action parse.
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ConsolidatedTools } from '../../src/server/consolidated/index.js';
import { schemaShape } from '../../src/server/schema-shape.js';

/** The exact shape the SDK validates a tools/call payload against. */
function wireParse(inputSchema: any) {
    return z.object(schemaShape(inputSchema.extend({ sessionId: z.string().optional() })));
}

function tool(name: string) {
    const contract = ConsolidatedTools.find(c => c.name === name);
    expect(contract).toBeDefined();
    return contract!;
}

describe('wire parity: per-action keys survive the registered inputSchema (audit A1)', () => {
    it('loses no per-action schema key across all 37 tools', () => {
        const lost: string[] = [];
        let actionSchemaCount = 0;
        for (const contract of ConsolidatedTools) {
            const wireKeys = new Set(
                Object.keys(schemaShape(contract.inputSchema.extend({ sessionId: z.string().optional() })))
            );
            for (const [action, doc] of Object.entries(contract.actionSchemas ?? {})) {
                actionSchemaCount += 1;
                for (const key of Object.keys(schemaShape(doc.schema))) {
                    if (!wireKeys.has(key)) lost.push(`${contract.name}.${action}.${key}`);
                }
            }
        }
        // Census: the sweep actually ran over every tool and action schema.
        expect(ConsolidatedTools).toHaveLength(37);
        expect(actionSchemaCount).toBe(383);
        expect(lost).toEqual([]);
    });

    it('keeps the four formerly-stripped fields through wire -> session -> action parse', () => {
        // interlude_manage errand: REQUIRED on ErrandSchema — the leak made
        // the errand action dead on the wire (validation_error: expected
        // string, received undefined). The action boundary still enforces
        // its own rules (min(1)).
        const interlude = tool('interlude_manage');
        const errandWire = wireParse(interlude.inputSchema).parse({
            action: 'errand', characterId: 'char-1', errand: 'Learning from a Mentor',
        });
        expect(errandWire).toHaveProperty('errand', 'Learning from a Mentor');
        expect(interlude.inputSchema.parse(errandWire)).toHaveProperty('errand', 'Learning from a Mentor');
        expect(() => interlude.actionSchemas.errand.schema.parse(errandWire)).not.toThrow();

        // combat_manage get_history: round/limit must survive with their
        // values (today: stripped — the handler reads all rounds and the
        // limit silently defaults).
        const combat = tool('combat_manage');
        const historyWire = wireParse(combat.inputSchema).parse({
            action: 'get_history', encounterId: 'enc-1', round: 3, limit: 5,
        });
        expect(historyWire).toMatchObject({ round: 3, limit: 5 });
        expect(combat.inputSchema.parse(historyWire)).toMatchObject({ round: 3, limit: 5 });
        expect(() => combat.actionSchemas.get_history.schema.parse(historyWire)).not.toThrow();

        // perception_manage assess: the _interrupt test hook must survive.
        const perception = tool('perception_manage');
        const assessWire = wireParse(perception.inputSchema).parse({
            action: 'assess', observerId: 'op-1',
            targetRef: { kind: 'room', roomId: 'r-1' }, _interrupt: true,
        });
        expect(assessWire).toHaveProperty('_interrupt', true);
        expect(perception.inputSchema.parse(assessWire)).toHaveProperty('_interrupt', true);
        expect(() => perception.actionSchemas.assess.schema.parse(assessWire)).not.toThrow();
    });
});