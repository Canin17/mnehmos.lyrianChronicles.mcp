/**
 * LYRIAN CHRONICLES v0.13.3 — SHARED DISCORD COMPONENT VALIDATOR (Chunk P6)
 *
 * Pre-flight for any Discord message payload the engine builds. Discord
 * rejects the WHOLE message with HTTP 400 when two components share a
 * custom_id (error 50035 COMPONENT_CUSTOM_ID_DUPLICATED) — the sheet's
 * Refresh button once collided with the select menu (fix 5ea9fe5) — or
 * when a row/select overflows its component budget. Payload builders run
 * their rows through assertUniqueDiscordCustomIds before returning, so a
 * collision throws HERE, naming the offender and its positions, instead of
 * surfacing as an opaque Discord 400 at post time.
 *
 * Limits (docs.discord.com/developers/components/reference, re-verified
 * 2026-12-20): custom_id 1-100 characters and unique per message; up to 5
 * action rows per message; up to 5 buttons per action row; select menus
 * carry at most 25 options.
 *
 * Structural subsets: the sheet's DiscordSheetActionRow[] (and any
 * consumer's equivalent rows) are assignable to DiscordActionRowLike[], so
 * this module imports nothing from discord-sheet.ts — the sheet imports
 * the validator, never the reverse (no import cycle).
 */

// ============================================================================
// LIMITS
// ============================================================================

export const DISCORD_COMPONENT_LIMITS = {
    /** custom_id length cap (Discord: 1-100 characters). */
    customId: 100,
    /** Action rows per message. */
    actionRows: 5,
    /** Buttons per action row. */
    buttonsPerRow: 5,
    /** Options per select menu. */
    selectOptions: 25,
} as const;

// ============================================================================
// STRUCTURAL INPUT SHAPES
// ============================================================================

/**
 * Minimal structural shape of a Discord component the validator reads.
 * DiscordSheetButton / DiscordSheetSelectMenu (and equivalent consumer
 * shapes) are assignable to this.
 */
export interface DiscordComponentLike {
    /** ComponentType: 2 = button, 3 = string select. */
    type: number;
    /** Every component in a validated message must carry a non-empty one. */
    custom_id?: string;
    /** Select-menu options (type 3 components). */
    options?: Array<{ label?: string; value?: string }>;
}

/** Minimal structural shape of an action row (ComponentType 1). */
export interface DiscordActionRowLike {
    type: number;
    components: DiscordComponentLike[];
}

// ============================================================================
// VALIDATOR
// ============================================================================

/**
 * Validate every component row of one Discord message:
 * - at most DISCORD_COMPONENT_LIMITS.actionRows action rows;
 * - at most buttonsPerRow buttons (type 2) per action row;
 * - at most selectOptions options per select menu (type 3);
 * - every component carries a non-empty custom_id of at most 100 chars;
 * - no custom_id repeats anywhere in the message (Discord otherwise
 *   rejects the whole message with 400 50035 COMPONENT_CUSTOM_ID_DUPLICATED).
 *
 * Throws Error naming the offender(s); the duplicate error lists every
 * duplicated custom_id with its row/component positions.
 */
export function assertUniqueDiscordCustomIds(rows: DiscordActionRowLike[]): void {
    if (rows.length > DISCORD_COMPONENT_LIMITS.actionRows) {
        throw new Error(
            `Discord message has ${rows.length} action rows (limit ${DISCORD_COMPONENT_LIMITS.actionRows}).`,
        );
    }

    /** custom_id -> every "row N component M" position it appears at. */
    const positions = new Map<string, string[]>();

    rows.forEach((row, rowIndex) => {
        const buttonCount = row.components.filter(
            (component) => component.type === 2,
        ).length;
        if (buttonCount > DISCORD_COMPONENT_LIMITS.buttonsPerRow) {
            throw new Error(
                `Discord action row ${rowIndex} has ${buttonCount} buttons (limit ${DISCORD_COMPONENT_LIMITS.buttonsPerRow}).`,
            );
        }
        row.components.forEach((component, componentIndex) => {
            const optionCount = component.options?.length ?? 0;
            if (optionCount > DISCORD_COMPONENT_LIMITS.selectOptions) {
                throw new Error(
                    `Discord select menu at row ${rowIndex} component ${componentIndex} has ${optionCount} options (limit ${DISCORD_COMPONENT_LIMITS.selectOptions}).`,
                );
            }
            const at = `row ${rowIndex} component ${componentIndex}`;
            const customId = component.custom_id;
            if (customId === undefined || customId.length === 0) {
                throw new Error(
                    `Discord component at ${at} has an empty custom_id.`,
                );
            }
            if (customId.length > DISCORD_COMPONENT_LIMITS.customId) {
                throw new Error(
                    `Discord custom_id at ${at} is ${customId.length} chars (limit ${DISCORD_COMPONENT_LIMITS.customId}).`,
                );
            }
            const seenAt = positions.get(customId);
            if (seenAt === undefined) positions.set(customId, [at]);
            else seenAt.push(at);
        });
    });

    const duplicates = [...positions].filter(([, seenAt]) => seenAt.length > 1);
    if (duplicates.length > 0) {
        throw new Error(
            `Duplicate Discord custom_id(s) — Discord would reject the message with 400 50035 COMPONENT_CUSTOM_ID_DUPLICATED: ` +
                duplicates
                    .map(([customId, seenAt]) => `"${customId}" (at ${seenAt.join(' and ')})`)
                    .join('; '),
        );
    }
}