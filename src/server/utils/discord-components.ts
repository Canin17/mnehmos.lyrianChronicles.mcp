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

// ============================================================================
// COMPONENTS V2 (IS_COMPONENTS_V2 = 1 << 15 = 32768)
// ============================================================================

/** Discord MessageFlags.IS_COMPONENTS_V2 (`1 << 15`). */
export const DISCORD_COMPONENTS_V2_FLAG = 1 << 15;

export const DISCORD_COMPONENTS_V2_LIMITS = {
    /** Total components allowed in one V2 message tree (including nested). */
    maxTotalComponents: 40,
    /** Combined character count across all TextDisplay components in a message. */
    maxTextDisplayChars: 4000,
    /** Max TextDisplay children inside one Section (type 9). */
    maxSectionChildren: 3,
    /** Max buttons in an ActionRow (type 1). */
    buttonsPerRow: 5,
    /** Max options in a String Select (type 3). */
    selectOptions: 25,
    /** custom_id length cap (Discord: 1-100 characters). */
    customId: 100,
} as const;

export interface DiscordV2NodeLike {
    type: number;
    content?: string;
    custom_id?: string;
    style?: number;
    url?: string;
    options?: Array<{ label?: string; value?: string }>;
    components?: DiscordV2NodeLike[];
    accessory?: DiscordV2NodeLike;
    items?: Array<unknown>;
}

/**
 * Pre-flight validator for Discord Components V2 message trees:
 * - Total component count (all nodes, including container children, section
 *   children, section accessories, and action-row children) <= 40.
 * - Combined TextDisplay (type 10) content length <= 4000 characters.
 * - Containers (type 17) are never nested inside another Container.
 * - Sections (type 9) carry 1-3 TextDisplay children + 1 Thumbnail (11) or Button (2) accessory.
 * - ActionRows (type 1) respect button (<=5) and select-option (<=25) budgets.
 * - Every interactive component (non-link Button or Select) carries a non-empty,
 *   unique custom_id <= 100 chars.
 */
export function assertValidDiscordComponentsV2(roots: DiscordV2NodeLike[]): void {
    let totalComponents = 0;
    let totalTextChars = 0;
    const customIds = new Map<string, string[]>();

    const walk = (node: DiscordV2NodeLike, path: string, insideContainer: boolean): void => {
        totalComponents += 1;

        if (node.type === 17) {
            if (insideContainer) {
                throw new Error(`Nested Discord Container at ${path} is not allowed.`);
            }
            for (let i = 0; i < (node.components?.length ?? 0); i++) {
                walk(node.components![i], `${path}.components[${i}]`, true);
            }
            return;
        }

        if (node.type === 9) {
            const children = node.components ?? [];
            if (children.length < 1 || children.length > DISCORD_COMPONENTS_V2_LIMITS.maxSectionChildren) {
                throw new Error(
                    `Discord Section at ${path} has ${children.length} children (must be 1-${DISCORD_COMPONENTS_V2_LIMITS.maxSectionChildren}).`,
                );
            }
            children.forEach((child, i) => {
                if (child.type !== 10) {
                    throw new Error(`Discord Section child at ${path}.components[${i}] must be TextDisplay (type 10), got ${child.type}.`);
                }
                walk(child, `${path}.components[${i}]`, insideContainer);
            });
            if (!node.accessory) {
                throw new Error(`Discord Section at ${path} requires an accessory (Thumbnail type 11 or Button type 2).`);
            }
            if (node.accessory.type !== 11 && node.accessory.type !== 2) {
                throw new Error(`Discord Section accessory at ${path} must be Thumbnail (11) or Button (2), got ${node.accessory.type}.`);
            }
            walk(node.accessory, `${path}.accessory`, insideContainer);
            return;
        }

        if (node.type === 10) {
            totalTextChars += (node.content ?? '').length;
            return;
        }

        if (node.type === 1) {
            const children = node.components ?? [];
            const buttonCount = children.filter((c) => c.type === 2).length;
            if (buttonCount > DISCORD_COMPONENTS_V2_LIMITS.buttonsPerRow) {
                throw new Error(
                    `Discord ActionRow at ${path} has ${buttonCount} buttons (limit ${DISCORD_COMPONENTS_V2_LIMITS.buttonsPerRow}).`,
                );
            }
            children.forEach((child, i) => walk(child, `${path}.components[${i}]`, insideContainer));
            return;
        }

        if (node.type === 2 || node.type === 3) {
            if (node.type === 3) {
                const optCount = node.options?.length ?? 0;
                if (optCount > DISCORD_COMPONENTS_V2_LIMITS.selectOptions) {
                    throw new Error(
                        `Discord select menu at ${path} has ${optCount} options (limit ${DISCORD_COMPONENTS_V2_LIMITS.selectOptions}).`,
                    );
                }
            }
            // Link buttons (style 5) use url instead of custom_id.
            const isLinkButton = node.type === 2 && node.style === 5;
            if (!isLinkButton) {
                const cid = node.custom_id;
                if (!cid) {
                    throw new Error(`Discord interactive component at ${path} has an empty custom_id.`);
                }
                if (cid.length > DISCORD_COMPONENTS_V2_LIMITS.customId) {
                    throw new Error(
                        `Discord custom_id at ${path} is ${cid.length} chars (limit ${DISCORD_COMPONENTS_V2_LIMITS.customId}).`,
                    );
                }
                const seen = customIds.get(cid);
                if (seen) seen.push(path);
                else customIds.set(cid, [path]);
            }
            return;
        }
    };

    roots.forEach((root, idx) => walk(root, `components[${idx}]`, false));

    if (totalComponents > DISCORD_COMPONENTS_V2_LIMITS.maxTotalComponents) {
        throw new Error(
            `Discord Components V2 message has ${totalComponents} components (limit ${DISCORD_COMPONENTS_V2_LIMITS.maxTotalComponents}).`,
        );
    }
    if (totalTextChars > DISCORD_COMPONENTS_V2_LIMITS.maxTextDisplayChars) {
        throw new Error(
            `Discord Components V2 message has ${totalTextChars} TextDisplay chars (limit ${DISCORD_COMPONENTS_V2_LIMITS.maxTextDisplayChars}).`,
        );
    }

    const duplicates = [...customIds].filter(([, seen]) => seen.length > 1);
    if (duplicates.length > 0) {
        throw new Error(
            `Duplicate Discord V2 custom_id(s): ` +
                duplicates.map(([cid, seen]) => `"${cid}" (at ${seen.join(' and ')})`).join('; '),
        );
    }
}