/**
 * Audit A2 (cycle 20261224-1651, trust-boundaries): the oversized-body 400
 * must reach the client. readBody used to req.destroy() the socket before
 * the caller's .catch wrote the 400, so the client saw ECONNRESET and
 * rpg-mcp-live (the only active consumer) could not distinguish "batch too
 * large" from "server died" — and might retry the same oversized batch.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { startHttpServerTransport } from '../../../src/server/transport/http';

const AUTH = 'aud-a2-auth';
const SECRET = 'aud-a2-secret';

describe('POST /mcp body limit (audit A2)', () => {
    let server: Server;
    let url: string;

    beforeAll(async () => {
        server = await startHttpServerTransport(
            () => new McpServer({ name: 'test', version: '0.0.0' }),
            0,
            { host: '127.0.0.1', authToken: AUTH, tenantSecret: SECRET, maxBodyBytes: 64 }
        );
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    });

    afterAll(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    it('delivers the too-large 400 instead of resetting the socket', async () => {
        const response = await fetch(url, {
            method: 'POST',
            headers: { authorization: `Bearer ${AUTH}`, 'content-type': 'application/json' },
            body: JSON.stringify({ pad: 'x'.repeat(200) }),
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
            error: 'invalid_request',
            message: 'Request body too large',
        });
    });
});