/**
 * Multi-campaign hardening plan, Track C1: quiet unscoped audit logging.
 *
 * In HTTP multi-tenant mode a request without x-rpg-tenant (meta-tools,
 * tenant-free tools like compendium_lookup) runs with no tenant in scope.
 * The audit write in AuditLogger.wrapHandler's finally block must skip
 * cleanly instead of calling getDb() — which throws "No tenant context in
 * scope" — and spamming "Failed to write audit log:" on every unscoped call.
 *
 * Single-user transports (stdio, TCP, unix, WebSocket) open one database up
 * front, so isSingleUserDatabase() is true and auditing must keep working.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../src/server/index';
import { AuditLogger } from '../../src/server/audit';
import { AuditRepository } from '../../src/storage/audit.repo';
import { PubSub } from '../../src/engine/pubsub';
import { startHttpServerTransport } from '../../src/server/transport/http';
import { closeDb, getDb, useSingleUserDatabase } from '../../src/storage';
import { parseToolResponse, responseFailure } from '../../src/utils/tool-response';

const AUTH_TOKEN = '***';
const TENANT_SECRET = 'test…cret';

async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>(r => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>(r => probe.close(() => r()));
    return port;
}

describe('unscoped audit logging over HTTP (no x-rpg-tenant)', () => {
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        // Clean multi-tenant state: no override database, not single-user.
        // This is the state a hosted HTTP server is in for a request that
        // carried no verified tenant header.
        closeDb();
        errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        errorSpy.mockRestore();
        closeDb();
    });

    it('serves compendium_lookup with zero audit-write noise', async () => {
        const port = await freePort();
        const pubsub = new PubSub();
        const auditLogger = new AuditLogger();
        const server = await startHttpServerTransport(
            () => buildServer(pubsub, auditLogger),
            port,
            { host: '127.0.0.1', authToken: AUTH_TOKEN, tenantSecret: TENANT_SECRET }
        );

        // Bearer-authenticated, NO x-rpg-tenant header: the request is
        // authorized but unscoped.
        const transport = new StreamableHTTPClientTransport(
            new URL(`http://127.0.0.1:${port}/mcp`),
            { requestInit: { headers: { authorization: `Bearer ${AUTH_TOKEN}` } } }
        );
        const client = new Client({ name: 'unscoped-audit-probe', version: '0.0.0' });
        await client.connect(transport);

        try {
            const res = await client.callTool({
                name: 'compendium_lookup',
                arguments: { action: 'search', query: 'greatsword' },
            });
            // The tool itself is tenant-free (static pinned catalog): it must
            // succeed even though the audit write has nowhere to go.
            const parsed = parseToolResponse(res);
            expect(responseFailure(res, parsed)).toBeFalsy();
            expect(parsed.success).toBe(true);
            expect(Array.isArray(parsed.results)).toBe(true);
            expect(parsed.count).toBeGreaterThanOrEqual(1);

            // The C1 pin: the unscoped call produced no "Failed to write
            // audit log" noise. Pre-fix, wrapHandler's finally called
            // getDb(), threw "No tenant context in scope", and the catch
            // logged the failure for this call.
            const noise = errorSpy.mock.calls
                .map(call => String(call[0]))
                .filter(message => message.includes('Failed to write audit log'));
            expect(noise).toHaveLength(0);
        } finally {
            await client.close();
            server.close();
            server.closeAllConnections?.();
        }
    });
});

describe('single-user mode still audits', () => {
    beforeEach(() => {
        closeDb();
    });

    afterEach(() => {
        closeDb();
    });

    it('writes the audit row when the database is single-user', async () => {
        // Single-user transports open one database up front: the audit row
        // belongs to it, and the skip guard must NOT fire.
        useSingleUserDatabase(':memory:');

        const logger = new AuditLogger();
        const wrapped = logger.wrapHandler('single_user_probe', async () => ({ success: true }));
        await wrapped({ probe: 1 });

        const rows = new AuditRepository(getDb()).list();
        expect(rows.some(row => row.action === 'single_user_probe')).toBe(true);
    });
});
