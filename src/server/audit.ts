import { AuditRepository } from '../storage/audit.repo.js';
import { getDb, isSingleUserDatabase } from '../storage/index.js';
import { getTenant } from '../storage/tenant-context.js';
import { responseFailure } from '../utils/tool-response.js';

const REDACTED = '[REDACTED]';
const MAX_STRING_LENGTH = 2000;
const MAX_ARRAY_LENGTH = 50;
const MAX_DEPTH = 5;
const SENSITIVE_KEY_PATTERN = /(password|passwd|secret|token|api[_-]?key|authorization|authToken|bearer|privateMemory|secretDescription)/i;

function sanitizeForAudit(value: unknown, depth: number = 0): unknown {
    if (depth > MAX_DEPTH) return '[Max depth exceeded]';

    if (typeof value === 'string') {
        return value.length > MAX_STRING_LENGTH
            ? `${value.slice(0, MAX_STRING_LENGTH)}...[truncated ${value.length - MAX_STRING_LENGTH} chars]`
            : value;
    }

    if (value === null || typeof value !== 'object') {
        return value;
    }

    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_ARRAY_LENGTH).map(item => sanitizeForAudit(item, depth + 1));
        if (value.length > MAX_ARRAY_LENGTH) {
            items.push(`[truncated ${value.length - MAX_ARRAY_LENGTH} items]`);
        }
        return items;
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        sanitized[key] = SENSITIVE_KEY_PATTERN.test(key)
            ? REDACTED
            : sanitizeForAudit(child, depth + 1);
    }
    return sanitized;
}

export class AuditLogger {
    /**
     * Resolved per write rather than held from construction.
     *
     * The logger is built at server boot, where there is no tenant and so no
     * database to bind to. Resolving at write time also puts each audit row in
     * its own campaign's database, which is where it belongs.
     *
     * Only called when a database is in scope: wrapHandler skips the write
     * entirely when the request carried no verified tenant and the server is
     * not in single-user mode, so an unscoped call is not audited rather than
     * failing with "No tenant context in scope" on every call.
     */
    private repo(): AuditRepository {
        return new AuditRepository(getDb());
    }

    wrapHandler(toolName: string, handler: (args: any) => Promise<any>) {
        return async (args: any) => {
            const startTime = Date.now();
            let result: any;
            let error: any;

            try {
                result = await handler(args);
                return result;
            } catch (e: any) {
                error = e;
                throw e;
            } finally {
                // Multi-tenant HTTP requests without x-rpg-tenant (meta-tools,
                // tenant-free tools like compendium_lookup) have no campaign
                // database to audit into: getDb() would throw "No tenant
                // context in scope" and the catch below would log a failure
                // on every unscoped call. Skip the write instead. Single-user
                // transports always have a database, so they keep auditing.
                if (getTenant() || isSingleUserDatabase()) {
                    try {
                        // A1: responseFailure reads the MCP-standard isError flag
                        // and embedded *_JSON blocks; the old detectSoftError only
                        // whole-text-JSON-parsed content[0].text and audited
                        // isError failures as success.
                        const softError = error ? undefined : responseFailure(result);
                        this.repo().create({
                            action: toolName,
                            actorId: null,
                            targetId: null,
                            details: {
                                args: sanitizeForAudit(args),
                                result: sanitizeForAudit(result),
                                success: !error && !softError,
                                error: error ? error.message : softError,
                                duration: Date.now() - startTime
                            },
                            timestamp: new Date().toISOString()
                        });
                    } catch (logError) {
                        console.error('Failed to write audit log:', logError);
                    }
                }
            }
        };
    }
}
