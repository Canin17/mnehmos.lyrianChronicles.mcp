import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../../src/server/index';
import { AuditLogger } from '../../src/server/audit';
import { AuditRepository } from '../../src/storage/audit.repo';
import { PubSub } from '../../src/engine/pubsub';
import { atomic } from '../../src/storage/unit-of-work';
import { closeDb, getDb, useSingleUserDatabase } from '../../src/storage';

const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Meta-tool audit writes', () => {
    // Single-user mode: the A3 probe asserts the search_tools audit row is
    // written, and wrapHandler only audits when a database is in scope.
    beforeEach(() => { closeDb(); useSingleUserDatabase(':memory:'); });
    afterEach(() => { closeDb(); });

    // A3: search_tools/load_tool_schema used to skip the serializedHandler
    // wrapper every registry tool gets, so their audit row (written in
    // AuditLogger's finally) could land inside a neighbor call's still-open
    // transaction — a rolled-back neighbor ate the row.
    it('keeps the meta-tool audit row out of a neighbor rolled-back transaction', async () => {
        const auditLogger = new AuditLogger();
        const server = buildServer(new PubSub(), auditLogger);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'audit-probe', version: '0.0.0' });
        // Server first: client.connect() awaits the initialize handshake,
        // which only completes once the server side is listening.
        await server.connect(serverTransport);
        await client.connect(clientTransport);

        // Neighbor: hold the connection lock with an open transaction, then
        // roll it back. The meta call must be ordered behind the neighbor.
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const neighbor = atomic(async () => {
            await gate;
            return { isError: true };
        });
        await tick(10); // neighbor: lock acquired, BEGIN IMMEDIATE issued
        const metaCall = client.callTool({ name: 'search_tools', arguments: { query: 'combat' } });
        await tick(10); // RED: the audit row lands inside the neighbor's open transaction
        release();
        await Promise.all([neighbor, metaCall]);

        const rows = new AuditRepository(getDb()).list();
        expect(rows.some(row => row.action === 'search_tools')).toBe(true);
    });
});