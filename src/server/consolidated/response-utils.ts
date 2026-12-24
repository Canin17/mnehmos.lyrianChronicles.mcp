/**
 * Shared McpResponse unwrapping for consolidated action tools.
 *
 * Action handlers receive an McpResponse from the engine handlers; the
 * consolidated tools merge its payload into the tool result. Five tools used
 * to carry diverging copies of this unwrap (docs/AUDIT-code-ponytail.md #9) —
 * this is the single source. The branches mirror what the engine handlers
 * actually emit:
 *
 * 1. `LYRIAN_ACTION_JSON` — the P6.7 Lyrian action report (AP/RP spent,
 *    hit/damage, trick attack, ...): merged into the result, block stripped
 *    (convention from the original combat-action.ts copy).
 * 2. `STATE_JSON` — combat handlers append the encounter state for the
 *    frontend; the remaining text becomes `rawText`.
 * 3. Any other backreferenced `*_JSON` block (e.g. `AOE_JSON`).
 * 4. Whole-text JSON — spatial/world-map handlers emit bare JSON; `success`
 *    is derived when the handler did not set it (old world-map convention:
 *    `success !== false && !error`).
 * 5. Plain text — the trimmed text becomes `message` (success: true). The
 *    JSON-family tools (spatial/world-map) instead treat a non-JSON,
 *    blockless response as a failure — their old copies returned
 *    `{ success: false, rawData }`; pass `{ plainTextIsError: true }` to
 *    reproduce that (the only such case today is a patch script that fails
 *    to parse in tools.ts).
 */

import type { McpResponse } from '../../utils/action-router.js';

export function extractResultData(
    result: McpResponse,
    actionType: string,
    options: { plainTextIsError?: boolean } = {}
): Record<string, unknown> {
    const fullText = result.content[0].text;

    // P6.7: the Lyrian executor embeds a dedicated action report (AP/RP spent,
    // hit/damage, trick attack, ...). Merge it into the result and strip the
    // block from the raw text.
    let lyrianData: Record<string, unknown> = {};
    let text = fullText;
    const lyrianMatch = text.match(/<!-- LYRIAN_ACTION_JSON\n([\s\S]*?)\nLYRIAN_ACTION_JSON -->/);
    if (lyrianMatch) {
        try {
            lyrianData = JSON.parse(lyrianMatch[1]) as Record<string, unknown>;
        } catch {
            // Keep the report empty on malformed JSON.
        }
        text = text.replace(lyrianMatch[0], '');
    }

    // Try to extract STATE_JSON
    const stateMatch = text.match(/<!-- STATE_JSON\n([\s\S]*?)\nSTATE_JSON -->/);
    if (stateMatch) {
        try {
            const stateData = JSON.parse(stateMatch[1]) as Record<string, unknown>;
            // V2-21: merge any additional *_JSON action blocks (e.g.
            // HEAL_RESULT_JSON) so tool formatters see action-specific fields
            // (LYRIAN_ACTION_JSON was already merged into lyrianData above).
            let extra: Record<string, unknown> = {};
            const blockRe = /<!-- (\w+_JSON)\n([\s\S]*?)\n\1 -->/g;
            let blockMatch: RegExpExecArray | null;
            while ((blockMatch = blockRe.exec(text)) !== null) {
                if (blockMatch[1] === 'STATE_JSON') continue;
                try {
                    extra = { ...extra, ...(JSON.parse(blockMatch[2]) as Record<string, unknown>) };
                } catch {
                    // Malformed extra block — keep the other fields.
                }
            }
            return {
                success: true,
                actionType,
                ...stateData,
                ...extra,
                ...lyrianData,
                rawText: text
                    .replace(/<!-- STATE_JSON[\s\S]*?STATE_JSON -->/, '')
                    .replace(/<!-- (\w+_JSON)\n[\s\S]*?\n\1 -->/g, '')
                    .trim()
            };
        } catch {
            // Fall through
        }
    }

    // Any other embedded *_JSON block (e.g. AOE_JSON from calculateAoE)
    const blockMatch = text.match(/<!-- (\w+_JSON)\n([\s\S]*?)\n\1 -->/);
    if (blockMatch) {
        try {
            const data = JSON.parse(blockMatch[2]);
            return {
                success: true,
                actionType,
                ...data,
                ...lyrianData,
                rawText: text.replace(blockMatch[0], '').trim()
            };
        } catch {
            // Fall through
        }
    }

    // Whole-text JSON (spatial/world-map handlers emit bare JSON). Derive
    // `success` when the handler did not set it, like the old world-map copy.
    try {
        const data = JSON.parse(text) as Record<string, unknown>;
        if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
            return {
                ...data,
                actionType,
                success: data.success !== false && !data.error
            };
        }
    } catch {
        // Fall through
    }

    // Plain text
    if (options.plainTextIsError) {
        return { success: false, actionType, rawData: text };
    }
    return {
        success: true,
        actionType,
        ...lyrianData,
        message: text.trim()
    };
}