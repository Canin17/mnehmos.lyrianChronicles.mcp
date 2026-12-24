/**
 * Multi-campaign isolation plan, Chunk 5 item 3 (engine flavor).
 *
 * AsyncLocalStorage tenant affinity must survive the MCP SDK's Streamable
 * HTTP transport under concurrent requests (plan Pitfall #6): two signed
 * x-rpg-tenant UUIDs fire 20 interleaved tool calls at ONE spawned
 * `node dist/src/cli.js --http` server, and every read must see only its
 * own campaign's rows — zero cross-read/write between the two campaign
 * SQLite files.
 *
 * The server is spawned from dist (the production entrypoint), so this
 * test also proves the real boot path: assertNoLegacyDatabase on a clean
 * temp RPG_DATA_DIR, the transport-token requirement, and env-driven
 * secrets. Requires `npm run build` first (the task's gate order is
 * build -> test); the suite skips this file when dist is absent.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseToolResponse, responseFailure } from '../../../src/utils/tool-response.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DIST_CLI = join(projectRoot, 'dist/src/cli.js');

const AUTH_TOKEN = 'stress-transport-token';
const TENANT_SECRET = 'stress-t…cret';

const TENANTS = [
    { label: 'A', accountId: 'discord:1001', campaignId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    { label: 'B', accountId: 'discord:1002', campaignId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
] as const;
type Tenant = typeof TENANTS[number];

/** TomoriBot's exact signing rules: exp = iat + 120, HMAC over the encoded payload segment. */
function tenantHeader(tenant: Tenant): string {
    const iat = Math.floor(Date.now() / 1000);
    const payload = { accountId: tenant.accountId, campaignId: tenant.campaignId, iat, exp: iat + 120 };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', TENANT_SECRET).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>(r => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>(r => probe.close(() => r()));
    return port;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

describe.skipIf(!existsSync(DIST_CLI))('cross-tenant stress over HTTP (dist CLI)', () => {
    it('keeps 20 interleaved calls in two campaign databases fully isolated', async () => {
        const dataDir = mkdtempSync(join(tmpdir(), 'rpg-stress-'));
        let stderrTail = '';
        let exited: string | undefined;
        let child: ChildProcess | undefined;
        const clients: Client[] = [];

        try {
            const port = await freePort();
            child = spawn(
                process.execPath,
                [DIST_CLI, '--http', '--host', '127.0.0.1', '--port', String(port)],
                {
                    cwd: projectRoot,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    env: {
                        ...process.env,
                        RPG_DATA_DIR: dataDir,
                        RPG_MCP_TRANSPORT_TOKEN: AUTH_TOKEN,
                        RPG_MCP_TENANT_SECRET: TENANT_SECRET,
                    },
                }
            );
            child.stderr?.on('data', d => {
                stderrTail = (stderrTail + d.toString()).slice(-4000);
            });
            child.on('exit', code => {
                exited = `exit ${code} — stderr tail: ${stderrTail}`;
            });

            // Readiness: /health answers 200, or the child dies first.
            const baseUrl = `http://127.0.0.1:${port}`;
            let healthy = false;
            const deadline = Date.now() + 25_000;
            while (Date.now() < deadline && !healthy) {
                if (exited !== undefined) throw new Error(`server exited before becoming healthy — ${exited}`);
                try {
                    const health = await fetch(`${baseUrl}/health`);
                    healthy = health.ok;
                } catch { /* not listening yet */ }
                if (!healthy) await sleep(200);
            }
            if (!healthy) throw new Error(`server never became healthy — ${stderrTail}`);

            // One MCP client per tenant, each with its own signed header.
            const connected = await Promise.all(TENANTS.map(async tenant => {
                const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
                    requestInit: {
                        headers: {
                            authorization: `Bearer ${AUTH_TOKEN}`,
                            'x-rpg-tenant': tenantHeader(tenant),
                        },
                    },
                });
                const client = new Client({ name: `stress-${tenant.label}`, version: '0.0.0' });
                clients.push(client);
                await client.connect(transport);
                return client;
            }));
            const clientByLabel: Record<string, Client> = {
                A: connected[0],
                B: connected[1],
            };

            const call = async (label: string, name: string, args: Record<string, unknown>) => {
                const res = await clientByLabel[label].callTool({ name, arguments: args });
                // Tools report in two shapes (raw JSON, or rich text carrying
                // an embedded JSON block) — the repo's own reader handles both.
                const parsed = parseToolResponse(res);
                const failure = responseFailure(res, parsed);
                if (failure) {
                    throw new Error(`${name} errored for tenant ${label}: ${failure}`);
                }
                return parsed as Record<string, any>;
            };

            // Phase 1 (calls 1-2): each tenant creates its own world.
            const created = await Promise.all(TENANTS.map(tenant =>
                call(tenant.label, 'world_manage', {
                    action: 'create',
                    name: `Stress World ${tenant.label}`,
                    seed: `stress-${tenant.label}`,
                    width: 100,
                    height: 100,
                })
            ));
            expect(created[0].success).toBe(true);
            expect(created[1].success).toBe(true);
            const worldIdA: string = created[0].worldId;
            const worldIdB: string = created[1].worldId;
            expect(worldIdA).toBeTruthy();
            expect(worldIdB).toBeTruthy();
            expect(worldIdA).not.toBe(worldIdB);

            // Phase 2 (calls 3-20): 18 interleaved calls, 9 per tenant —
            // 3 marker adds, 3 searches (own marker, cross-sweep, own again),
            // and 3 get_context calls that OMIT worldId (default-world
            // resolution over HTTP). Every assertion is own-tenant-only: a
            // leaked ALS affinity shows up as a wrong worldId, a foreign
            // marker, or a count off by the neighbor's rows.
            const worldIdByLabel: Record<string, string> = { A: worldIdA, B: worldIdB };

            const mkAdd = (label: string, n: number) => async () => {
                const res = await call(label, 'narrative_manage', {
                    action: 'add',
                    worldId: worldIdByLabel[label],
                    type: 'canonical_moment',
                    content: `STRESS-${label}-${n}`,
                });
                expect(res.success).toBe(true);
            };
            const mkSearchOwn = (label: string) => async () => {
                const res = await call(label, 'narrative_manage', {
                    action: 'search',
                    worldId: worldIdByLabel[label],
                    query: `STRESS-${label}`,
                    limit: 50,
                });
                expect(res.count).toBe(3);
                const contents = res.notes.map((n: { content: string }) => n.content);
                expect(contents.every(c => c.startsWith(`STRESS-${label}-`))).toBe(true);
            };
            const mkSearchCross = (label: string) => async () => {
                const other = label === 'A' ? 'B' : 'A';
                const res = await call(label, 'narrative_manage', {
                    action: 'search',
                    worldId: worldIdByLabel[label],
                    query: 'STRESS-',
                    limit: 50,
                });
                // The broad sweep must find ONLY this tenant's three notes.
                expect(res.count).toBe(3);
                const contents = res.notes.map((n: { content: string }) => n.content);
                expect(contents.some(c => c.startsWith(`STRESS-${other}-`))).toBe(false);
            };
            const mkContext = (label: string) => async () => {
                const other = label === 'A' ? 'B' : 'A';
                const res = await call(label, 'narrative_manage', {
                    action: 'get_context',
                    // No worldId: the campaign's default world is resolved.
                });
                expect(res.sectionCount).toBeGreaterThan(0);
                expect(String(res.context)).toContain(`STRESS-${label}-1`);
                expect(String(res.context)).not.toContain(`STRESS-${other}-`);
            };

            const perTenant: Record<string, Array<() => Promise<void>>> = { A: [], B: [] };
            for (const label of ['A', 'B'] as const) {
                for (let n = 1; n <= 3; n++) perTenant[label].push(mkAdd(label, n));
                perTenant[label].push(mkSearchOwn(label), mkSearchCross(label), mkSearchOwn(label));
                perTenant[label].push(mkContext(label), mkContext(label), mkContext(label));
            }
            // Interleave the tenants so both continuations are in flight at
            // every await point — this is the affinity-under-concurrency probe.
            const interleaved: Array<() => Promise<void>> = [];
            for (let i = 0; i < 9; i++) {
                interleaved.push(perTenant.A[i], perTenant.B[i]);
            }
            await Promise.all(interleaved.map(fn => fn()));

            // Physical isolation proof: two separate campaign databases on
            // disk, sharded by the campaign id's first two hex characters.
            expect(existsSync(join(dataDir, 'campaigns', 'aa', `${TENANTS[0].campaignId}.db`))).toBe(true);
            expect(existsSync(join(dataDir, 'campaigns', 'bb', `${TENANTS[1].campaignId}.db`))).toBe(true);
        } finally {
            for (const client of clients) {
                try { await client.close(); } catch { /* already closed */ }
            }
            child?.kill('SIGTERM');
            rmSync(dataDir, { recursive: true, force: true });
        }
    }, 90_000);
});