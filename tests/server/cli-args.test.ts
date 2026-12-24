/**
 * Audit A3 (cycle 20261224-1651, trust-boundaries): CLI/env integer knobs
 * must not poison consumers with NaN. `--max-message-bytes abc` used to
 * disable the body-size guard silently (`total > NaN` is always false);
 * `--port abc` crashed listen() with ERR_SOCKET_BAD_PORT blaming the port
 * range, not the input. parsePositiveInt is the house-pattern guard the
 * rest of the repo already uses (storage/index.ts, audit.repo.ts,
 * event-log.repo.ts, world-manager.ts). The server entry point was the
 * only unguarded boundary.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parsePositiveInt } from '../../src/server/index.js';

describe('parsePositiveInt (audit A3)', () => {
    it('falls back on garbage, absent, zero, and negative input', () => {
        // --max-message-bytes abc -> the 1 MiB default, not NaN.
        expect(parsePositiveInt('abc', 1048576)).toBe(1048576);
        expect(parsePositiveInt(undefined, 1048576)).toBe(1048576);
        expect(parsePositiveInt('', 3000)).toBe(3000);
        expect(parsePositiveInt('0', 3000)).toBe(3000);
        expect(parsePositiveInt('-5', 3000)).toBe(3000);
    });

    it('passes valid positive integers through', () => {
        expect(parsePositiveInt('8080', 3000)).toBe(8080);
        expect(parsePositiveInt('1048576', 1048576)).toBe(1048576);
        expect(parsePositiveInt(' 42 ', 3000)).toBe(42);
    });

    it('wires the guard into all four server-entry knob sites', () => {
        const source = readFileSync(new URL('../../src/server/index.ts', import.meta.url), 'utf8');
        // No raw parseInt left in the server entry point (the helper's own
        // Number.parseInt is not a bare call)...
        expect(source).not.toMatch(/(^|[^.\w])parseInt\(/);
        // ...and every knob resolves through the shared guard:
        // --max-message-bytes (default 1048576), tcp --port (3000),
        // ws --port (3001), http --port over PORT over 3000.
        expect(source).toMatch(/parsePositiveInt\(getArgValue\('--max-message-bytes'\), 1048576\)/);
        expect(source).toMatch(/parsePositiveInt\(getArgValue\('--port'\), 3000\)/);
        expect(source).toMatch(/parsePositiveInt\(getArgValue\('--port'\), 3001\)/);
        expect(source).toMatch(/parsePositiveInt\(getArgValue\('--port'\), parsePositiveInt\(process\.env\.PORT, 3000\)\)/);
    });
});