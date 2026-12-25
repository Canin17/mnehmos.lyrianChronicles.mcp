import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../../src/server/index';
import { AuditLogger } from '../../src/server/audit';
import { PubSub } from '../../src/engine/pubsub';
import { closeDb, useSingleUserDatabase } from '../../src/storage';

async function connectClient(options: { lazyTools?: boolean } = {}) {
    const server = buildServer(new PubSub(), new AuditLogger(), options);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'context-test', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { server, client };
}

describe('Initial MCP context optimization', () => {
    beforeEach(() => {
        closeDb();
        useSingleUserDatabase(':memory:');
    });

    afterEach(() => {
        closeDb();
    });

    it('default mode registers 42 tools with concise descriptions and shallow snapshot schema', async () => {
        const { server, client } = await connectClient();
        try {
            const list = await client.listTools();
            expect(list.tools).toHaveLength(42);

            const payload = JSON.stringify(list);
            const charTool = list.tools.find(t => t.name === 'character_manage');
            expect(charTool).toBeDefined();

            const snapshotSchema = (charTool!.inputSchema as any).properties.snapshot;
            expect(snapshotSchema).toBeDefined();
            expect(JSON.stringify(snapshotSchema).length).toBeLessThan(400);

            // Full manual moved out of tools/list descriptions (was ~84.6 KB -> now tiny)
            const totalDescChars = list.tools.reduce((sum, t) => sum + (t.description?.length ?? 0), 0);
            expect(totalDescChars).toBeLessThan(10000);
            // Whole list dropped from ~212 KB to well under 100 KB
            expect(Buffer.byteLength(payload, 'utf8')).toBeLessThan(100000);

            // No leftover non-load-bearing 5e prose in tools/list descriptions
            for (const tool of list.tools) {
                expect(tool.description ?? '').not.toMatch(/\b(legacy 5e|5e rules|5e scroll|5e fallback|SRD)\b/i);
            }

            // load_tool_schema still returns the full guide and full import_character schema
            const loaded = await client.callTool({
                name: 'load_tool_schema',
                arguments: { toolName: 'character_manage' },
            });
            const parsed = JSON.parse((loaded.content as any)[0].text);
            expect(parsed.description.length).toBeGreaterThan(5000);
            expect(parsed.actionSchemas.import_character.required).toEqual(
                expect.arrayContaining(['action', 'snapshot'])
            );

            // import_character still validates snapshots through PortableCharacterSnapshotSchema
            const badImport = await client.callTool({
                name: 'character_manage',
                arguments: { action: 'import_character', snapshot: { version: 999 } },
            });
            expect(badImport.isError).toBe(true);
        } finally {
            await client.close();
            await server.close();
        }
    });

    it('lazy mode exposes only 3 bootstrap tools, enables on load_tool_schema, and dispatches via call_tool', async () => {
        const { server, client } = await connectClient({ lazyTools: true });
        try {
            const initial = await client.listTools();
            expect(initial.tools.map(t => t.name).sort()).toEqual([
                'call_tool',
                'load_tool_schema',
                'search_tools',
            ]);

            const initialBytes = Buffer.byteLength(JSON.stringify(initial), 'utf8');
            expect(initialBytes).toBeLessThan(3000);

            // Dispatch a deferred tool through call_tool BEFORE enabling it in tools/list
            const worldsResp = await client.callTool({
                name: 'call_tool',
                arguments: { name: 'world_manage', args: { action: 'list' } },
            });
            expect(worldsResp.isError).not.toBe(true);
            // Still only 3 tools listed
            expect((await client.listTools()).tools).toHaveLength(3);

            // Unknown tool errors cleanly
            const badResp = await client.callTool({
                name: 'call_tool',
                arguments: { name: 'does_not_exist' },
            });
            expect(badResp.isError).toBe(true);

            // load_tool_schema dynamically enables a consolidated tool
            const loaded = await client.callTool({
                name: 'load_tool_schema',
                arguments: { toolName: 'world_manage' },
            });
            expect(loaded.isError).not.toBe(true);
            const afterLoad = await client.listTools();
            expect(afterLoad.tools.map(t => t.name)).toContain('world_manage');
            expect(afterLoad.tools).toHaveLength(4);

            // load_tool_schema also handles and enables event tools
            const eventLoaded = await client.callTool({
                name: 'load_tool_schema',
                arguments: { toolName: 'poll_events' },
            });
            expect(eventLoaded.isError).not.toBe(true);
            const afterEventLoad = await client.listTools();
            expect(afterEventLoad.tools.map(t => t.name)).toContain('poll_events');
            expect(afterEventLoad.tools).toHaveLength(5);
        } finally {
            await client.close();
            await server.close();
        }
    });
});
