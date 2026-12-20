import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Resolve <repo>/config/<fileName> from a module at ANY compiled depth.
 *
 * The runtime catalogs ship at the repo root (config/). A fixed
 * `../../config/...` relative URL works from src/content/ and dist/content/,
 * but breaks when tsc emits the tree under dist/src/content/ (rootDir ".").
 * Walk up from this module's directory until the file exists; fall back to
 * the historical depth-relative URL so a missing catalog still fails loudly
 * with the familiar path.
 */
export function resolveRuntimeConfigUrl(fileName: string, moduleUrl: string): URL {
    let dir = dirname(fileURLToPath(moduleUrl));
    for (let depth = 0; depth < 5; depth += 1) {
        const candidate = join(dir, 'config', fileName);
        if (existsSync(candidate)) return pathToFileURL(candidate);
        dir = dirname(dir);
    }
    return new URL(`../../config/${fileName}`, moduleUrl);
}
