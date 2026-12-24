/**
 * Consolidated Crafting Management Tool (P10.2b)
 *
 * Persists and exposes the pure Lyrian crafting engine
 * (src/engine/lyrian/crafting.ts, P10.2): carried material pools, crafting
 * sessions and their resolution. "LLM describes, engine validates" — every
 * transition runs through the engine; this tool only moves state in/out of
 * SQLite (src/storage/repos/crafting.repo.ts).
 *
 * Canon (rulebook-0.13.3.md § "Crafting & Gathering", L1044-1094):
 * - "By default, when you initiate crafting you are give 5 'Crafting Dice'"
 *   (L1062); the check is "D10 + Crafting Skill (+Expertise) + Modifiers"
 *   (L1064).
 * - Completion: "Your final crafting points must be equal to the items
 *   crafting HP" (L1068, read as >= per the rulebook's own worked example).
 * - Failure: "You lose all materials used for crafting." (L1084).
 * - Alchemy: "Alchemists always craft at least 3 of the item and this is
 *   reflected in the costs already." (L1054) — the 3x batch on success.
 * - Market: "All Materials sell on the market on average for 2 units for
 *   every 1 Clim, with the exception of junk units which sell for 4 units
 *   for every clim." (L1092) + the 1000-unit carry limit (L1094).
 * - Worked example (L1088-1089): John Carpenter's Recurve Bow — replayed
 *   end-to-end in tests/server/crafting-manage.test.ts.
 */

import { z } from 'zod';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { CraftingRepository } from '../../storage/repos/crafting.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { getDb } from '../../storage/index.js';
import { atomic } from '../../storage/unit-of-work.js';
import { withErrorFlag } from '../../utils/tool-response.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { findLyrianItem } from '../../content/lyrian-catalog.js';
import { materializeLyrianItem } from '../../services/lyrian-item.service.js';
import {
    LYRIAN_ALCHEMY_BATCH_MIN,
    LYRIAN_CRAFTING_ACTIONS,
    LYRIAN_MATERIAL_CARRY_LIMIT,
    LYRIAN_MATERIAL_CATEGORIES,
    LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM,
    createCraftingSession,
    executeCraftingAction,
    finalizeCraftingSession,
    type LyrianCraftingFinalizeResult,
    type LyrianCraftingSessionState,
} from '../../engine/lyrian/crafting.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'materials_get', 'materials_add', 'materials_buy',
    'start_session', 'action', 'finalize',
    'get_session', 'list_sessions',
] as const;
type CraftingAction = typeof ACTIONS[number];

const MaterialCategoryEnum = z.enum(LYRIAN_MATERIAL_CATEGORIES);
const CraftingActionEnum = z.enum(LYRIAN_CRAFTING_ACTIONS);

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const MaterialsGetSchema = z.object({
    action: z.literal('materials_get'),
    characterId: z.string().min(1).describe('Character whose material pool to read'),
    materialType: MaterialCategoryEnum.optional().describe('Filter to one canonical material category'),
    tier: z.string().optional().describe('Filter to one material quality tier (default pool tier: t1)'),
});

const MaterialsAddSchema = z.object({
    action: z.literal('materials_add'),
    characterId: z.string().min(1),
    materialType: MaterialCategoryEnum.describe('Canonical material category (ore, wood, botany, ..., junk)'),
    units: z.number().int().min(1).describe('Units to add to the pool'),
    tier: z.string().optional().describe('Material quality tier (default t1)'),
});

const MaterialsBuySchema = z.object({
    action: z.literal('materials_buy'),
    characterId: z.string().min(1),
    materialType: MaterialCategoryEnum,
    units: z.number().int().min(1).describe('Units to buy (market sells in whole-Clim stacks: 2 units/Clim, junk 4)'),
    tier: z.string().optional().describe('Material quality tier (default t1)'),
});

const StartSessionSchema = z.object({
    action: z.literal('start_session'),
    characterId: z.string().min(1),
    itemName: z.string().min(1).describe("Item being crafted (e.g. 'Bow (Two-Handed)'); catalog items default their crafting HP"),
    craftingSkill: z.number().int().min(0).describe('Crafting skill bonus added to checks (e.g. Carpenter +5)'),
    craftingHp: z.number().int().min(1).optional().describe('Item crafting HP override (default: catalog craftingPoints)'),
    materialsRequired: z.array(z.object({
        category: MaterialCategoryEnum,
        name: z.string().min(1).describe('Specific material name (e.g. Pine Block)'),
        units: z.number().int().min(1),
    })).optional().describe('Materials paid to initiate the craft (L1050); deducted from the character pool'),
    isAlchemy: z.boolean().optional().describe('Alchemy craft (default from catalog craftingType === Alchemy) — 3x batch on success'),
});

const ActionSchema = z.object({
    action: z.literal('action'),
    sessionId: z.string().min(1),
    craftingAction: CraftingActionEnum.describe('basic_craft | beginners_luck | standard_finish | steady_craft | apply_mod'),
    mod: z.object({
        name: z.string().min(1),
        craftingPoints: z.number().int().min(1),
    }).optional().describe('apply_mod only: the modification being applied (e.g. Recurve, 20 points)'),
    expertiseBonus: z.number().int().optional().describe('Expertise bonus for the crafting check'),
    modifiers: z.number().int().optional().describe('Flat situational modifiers'),
    seed: z.string().optional().describe('Deterministic RNG seed (seedrandom)'),
    rollOverride: z.union([
        z.number().int().min(1).max(10),
        z.array(z.number().int().min(1).max(10)),
    ]).optional().describe('Deterministic d10 roll(s) replayed in order (beats seed)'),
});

const FinalizeSchema = z.object({
    action: z.literal('finalize'),
    sessionId: z.string().min(1),
});

const GetSessionSchema = z.object({
    action: z.literal('get_session'),
    sessionId: z.string().min(1),
});

const ListSessionsSchema = z.object({
    action: z.literal('list_sessions'),
    characterId: z.string().min(1),
    status: z.enum(['active', 'succeeded', 'failed']).optional(),
});

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE & SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        craftingRepo: new CraftingRepository(db),
        charRepo: new CharacterRepository(db),
        itemRepo: new ItemRepository(db),
    };
}

function requireCharacter(characterId: string) {
    const character = new CharacterRepository(getDb()).findById(characterId);
    if (!character) {
        throw new Error(`Character not found: ${characterId}`);
    }
    return character;
}

/**
 * Re-resolve a session that `standard_finish` already ended inside `action`
 * (the engine's resolveCraftingSession is private). Mirrors the engine:
 * CP >= crafting HP succeeds (3x alchemy batch), else materials are lost.
 */
function resolutionFromState(state: LyrianCraftingSessionState): LyrianCraftingFinalizeResult {
    const succeeded = state.currentCp >= state.craftingHp;
    return {
        state,
        itemsCrafted: succeeded ? (state.isAlchemy ? LYRIAN_ALCHEMY_BATCH_MIN : 1) : 0,
        materialsLost: !succeeded,
        failureReason: succeeded
            ? null
            : state.craftingDiceRemaining === 0 ? 'dice-exhausted' : 'ended-early',
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CraftingAction, ActionDefinition> = {
    materials_get: {
        schema: MaterialsGetSchema,
        aliases: ['pool'],
        handler: async (params: z.infer<typeof MaterialsGetSchema>) => {
            const { craftingRepo } = ensureDb();
            const materials = craftingRepo.getMaterialPool(params.characterId, params.materialType, params.tier);
            return {
                success: true,
                actionType: 'materials_get',
                characterId: params.characterId,
                materials,
                count: materials.length,
                marketRateUnitsPerClim: LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM,
                carryLimit: LYRIAN_MATERIAL_CARRY_LIMIT,
            };
        },
    },

    materials_add: {
        schema: MaterialsAddSchema,
        aliases: ['add'],
        handler: async (params: z.infer<typeof MaterialsAddSchema>) => {
            requireCharacter(params.characterId);
            const { craftingRepo } = ensureDb();
            const material = craftingRepo.adjustMaterial(
                params.characterId, params.materialType, params.units, params.tier ?? 't1'
            );
            return {
                success: true,
                actionType: 'materials_add',
                material,
                message: `Added ${params.units} ${params.materialType} unit(s) — pool now ${material.units}.`,
            };
        },
    },

    materials_buy: {
        schema: MaterialsBuySchema,
        aliases: ['buy'],
        handler: async (params: z.infer<typeof MaterialsBuySchema>) => {
            const character = requireCharacter(params.characterId);
            const { craftingRepo, charRepo } = ensureDb();
            // "All Materials sell on the market on average for 2 units for
            // every 1 Clim, with the exception of junk units which sell for
            // 4 units for every clim." (L1092)
            const rate = LYRIAN_MATERIAL_MARKET_RATE_UNITS_PER_CLIM[params.materialType];
            const cost = params.units / rate;
            if (!Number.isInteger(cost)) {
                throw new Error(
                    `Market sells ${params.materialType} at ${rate} units per 1 Clim — ` +
                    `${params.units} units is not a whole-Clim price (buy multiples of ${rate}).`
                );
            }
            const current = character.currency?.clim ?? 0;
            if (current < cost) {
                throw new Error(
                    `Not enough Clim: ${params.units} ${params.materialType} unit(s) cost ` +
                    `${cost} Clim, character carries ${current}.`
                );
            }
            // Currency first, materials second: a carry-limit violation below
            // rolls the whole purchase back (unit of work).
            charRepo.updateCurrency(params.characterId, { clim: current - cost });
            const material = craftingRepo.adjustMaterial(
                params.characterId, params.materialType, params.units, params.tier ?? 't1'
            );
            return {
                success: true,
                actionType: 'materials_buy',
                material,
                climSpent: cost,
                climRemaining: current - cost,
                message: `Bought ${params.units} ${params.materialType} unit(s) for ${cost} Clim (${rate} units/Clim, L1092).`,
            };
        },
    },

    start_session: {
        schema: StartSessionSchema,
        aliases: ['create_session', 'begin_craft'],
        handler: async (params: z.infer<typeof StartSessionSchema>) => {
            requireCharacter(params.characterId);
            const { craftingRepo } = ensureDb();

            // Catalog defaults: crafting HP and the alchemy flag come from the
            // pinned Lyrian catalog (craftingPoints / craftingType).
            const catalogItem = findLyrianItem(params.itemName);
            let craftingHp = params.craftingHp;
            if (craftingHp === undefined) {
                if (catalogItem?.craftingPoints != null) {
                    craftingHp = catalogItem.craftingPoints;
                } else {
                    throw new Error(
                        `No crafting HP for '${params.itemName}': not in the Lyrian v0.13.3 ` +
                        `catalog (or its entry carries no craftingPoints) — pass craftingHp.`
                    );
                }
            }
            const isAlchemy = params.isAlchemy ?? catalogItem?.craftingType === 'Alchemy';
            const materialsRequired = params.materialsRequired ?? [];

            // Engine validation first (pure), then the material payment inside
            // the unit of work: "To initiate a crafting phase you must pay the
            // item crafting cost which is designated as 'Material'" (L1050).
            const state = createCraftingSession({
                itemName: params.itemName,
                craftingHp,
                craftingSkill: params.craftingSkill,
                materialsRequired,
                isAlchemy,
            });

            const paid: Array<{ category: string; name: string; units: number; tier: string }> = [];
            for (const requirement of materialsRequired) {
                const tier = 't1';
                const pool = craftingRepo.getMaterialPool(params.characterId, requirement.category, tier);
                const available = pool[0]?.units ?? 0;
                if (available < requirement.units) {
                    throw new Error(
                        `Insufficient ${requirement.category} materials for '${params.itemName}': ` +
                        `need ${requirement.units} ${requirement.name} unit(s), carry ${available}.`
                    );
                }
                craftingRepo.adjustMaterial(params.characterId, requirement.category, -requirement.units, tier);
                paid.push({ ...requirement, tier });
            }

            const session = craftingRepo.createSession({ characterId: params.characterId, state });
            return {
                success: true,
                actionType: 'start_session',
                session,
                materialsPaid: paid,
                catalogItem: catalogItem
                    ? {
                        name: catalogItem.name,
                        slug: catalogItem.slug,
                        craftingPoints: catalogItem.craftingPoints,
                        craftingType: catalogItem.craftingType,
                    }
                    : null,
                message: `Crafting session for '${params.itemName}' started: ` +
                    `${state.craftingDiceRemaining} crafting dice, ${craftingHp} crafting HP to reach.`,
            };
        },
    },

    action: {
        schema: ActionSchema,
        aliases: ['craft_action', 'perform'],
        handler: async (params: z.infer<typeof ActionSchema>) => {
            const { craftingRepo } = ensureDb();
            const record = craftingRepo.getSession(params.sessionId);
            if (!record) {
                throw new Error(`Crafting session not found: ${params.sessionId}`);
            }

            // rollOverride: a number or a queue of d10 values replayed in
            // order (Beginners Luck draws two); beats the seed when both are
            // given, mirroring the engine's rollD10-over-seed precedence.
            let rollD10: (() => number) | undefined;
            if (params.rollOverride !== undefined) {
                const rolls = Array.isArray(params.rollOverride)
                    ? [...params.rollOverride]
                    : [params.rollOverride];
                let index = 0;
                rollD10 = () => {
                    if (index >= rolls.length) {
                        throw new Error(
                            `rollOverride exhausted: ${rolls.length} roll(s) supplied, the action draws more.`
                        );
                    }
                    return rolls[index++];
                };
            }

            const result = executeCraftingAction(record.state, {
                action: params.craftingAction,
                ...(params.mod !== undefined ? { mod: params.mod } : {}),
                ...(params.expertiseBonus !== undefined ? { expertiseBonus: params.expertiseBonus } : {}),
                ...(params.modifiers !== undefined ? { modifiers: params.modifiers } : {}),
                ...(params.seed !== undefined ? { seed: params.seed } : {}),
                ...(rollD10 !== undefined ? { rollD10 } : {}),
            });
            const session = craftingRepo.saveSession(params.sessionId, result.state);

            return {
                success: true,
                actionType: 'action',
                session,
                breakdown: result.breakdown,
                message: `${params.craftingAction} on '${record.state.itemName}': CP ${result.state.currentCp}/${result.state.craftingHp}, ${result.state.craftingDiceRemaining} crafting dice left.`,
            };
        },
    },

    finalize: {
        schema: FinalizeSchema,
        aliases: ['finish', 'end_craft'],
        handler: async (params: z.infer<typeof FinalizeSchema>) => {
            const { craftingRepo, itemRepo } = ensureDb();
            const record = craftingRepo.getSession(params.sessionId);
            if (!record) {
                throw new Error(`Crafting session not found: ${params.sessionId}`);
            }

            // standard_finish already ended the craft inside `action` (the
            // engine resolves it there); a terminal session is re-resolved
            // from its stored state instead of re-finalizing.
            const result = record.state.status === 'active'
                ? finalizeCraftingSession(record.state)
                : resolutionFromState(record.state);
            const session = craftingRepo.saveSession(params.sessionId, result.state);

            // Success materializes the item from the pinned Lyrian catalog
            // (the template; the alchemy 3x batch count rides in itemsCrafted).
            let materialized: { id: string; name: string; created: boolean } | null = null;
            if (result.state.status === 'succeeded') {
                const catalogItem = findLyrianItem(result.state.itemName);
                if (catalogItem) {
                    const materializedItem = materializeLyrianItem(itemRepo, catalogItem.slug);
                    materialized = {
                        id: materializedItem.item.id,
                        name: materializedItem.item.name,
                        created: materializedItem.created,
                    };
                }
            }

            return {
                success: true,
                actionType: 'finalize',
                session,
                itemsCrafted: result.itemsCrafted,
                materialsLost: result.materialsLost,
                failureReason: result.failureReason,
                materializedItem: materialized,
                message: result.state.status === 'succeeded'
                    ? `Craft complete: ${result.itemsCrafted} x '${result.state.itemName}'` +
                      (result.state.isAlchemy ? ` (alchemy ${LYRIAN_ALCHEMY_BATCH_MIN}x batch, L1054)` : '') + '.'
                    : `Craft failed (${result.failureReason}): '${result.state.itemName}' missed its ` +
                      `${result.state.craftingHp} crafting HP — all materials used are lost (L1084).`,
            };
        },
    },

    get_session: {
        schema: GetSessionSchema,
        aliases: ['session'],
        handler: async (params: z.infer<typeof GetSessionSchema>) => {
            const { craftingRepo } = ensureDb();
            const session = craftingRepo.getSession(params.sessionId);
            if (!session) {
                throw new Error(`Crafting session not found: ${params.sessionId}`);
            }
            return { success: true, actionType: 'get_session', session };
        },
    },

    list_sessions: {
        schema: ListSessionsSchema,
        aliases: ['sessions'],
        handler: async (params: z.infer<typeof ListSessionsSchema>) => {
            const { craftingRepo } = ensureDb();
            const sessions = craftingRepo.listSessions(params.characterId, params.status);
            return {
                success: true,
                actionType: 'list_sessions',
                sessions,
                count: sessions.length,
                filter: params.status ?? null,
            };
        },
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const CraftingManageDescription = `Manage Lyrian Chronicles v0.13.3 crafting: material pools, crafting sessions and their resolution.

🔨 CRAFTING WORKFLOW (rulebook-0.13.3.md § "Crafting & Gathering"):
1. materials_add / materials_buy - stock the character's material pool
   (market: 2 units per 1 Clim; Junk sells at 4 units per Clim; 1000-unit carry limit)
2. start_session - pay the materials and begin the craft: 5 Crafting Dice (L1062);
   catalog items default their crafting HP from craftingPoints
3. action - spend dice on crafting actions:
   - basic_craft (Rapid, 1 die): d10 + crafting skill (+expertise) + modifiers
   - beginners_luck (once, 1 die): roll 2d10 keep the highest, NO crafting skill
   - steady_craft (once, 1 die): the crafting die is automatically a 5
   - standard_finish (once, 2 dice): double current CP and end the craft
   - apply_mod (costs points, not dice): needs CP >= item HP + mod points
4. finalize - CP >= item crafting HP succeeds (Alchemy crafts 3x, L1054);
   below it the craft fails and all materials are lost (L1084)

🎲 Deterministic rolls: pass rollOverride (d10 value or queue) or seed.
📦 Catalog items (Bow, Elixirs, ...) resolve crafting HP + alchemy automatically.

Actions: ${ACTIONS.join(', ')}
Aliases: create_session→start_session, craft_action→action, buy→materials_buy, add→materials_add`;

export const CraftingManageSchema = z.object({
    action: z.string().describe(`Action to perform: ${ACTIONS.join(', ')}`),
    characterId: z.string().optional().describe('Character id (materials_*, start_session, list_sessions)'),
    sessionId: z.string().optional().describe('Crafting session id (action, finalize, get_session)'),
    itemName: z.string().optional().describe('Item being crafted (start_session)'),
    craftingSkill: z.number().optional().describe('Crafting skill bonus (start_session)'),
    craftingHp: z.number().optional().describe('Item crafting HP override (start_session; default: catalog craftingPoints)'),
    isAlchemy: z.boolean().optional().describe('Alchemy flag (start_session; default from catalog craftingType)'),
    materialsRequired: z.array(z.object({
        category: z.string(),
        name: z.string(),
        units: z.number(),
    })).optional().describe('Materials paid to initiate the craft (start_session)'),
    materialType: z.string().optional().describe('Canonical material category (materials_*)'),
    tier: z.string().optional().describe('Material quality tier (default t1)'),
    units: z.number().optional().describe('Units to add or buy (materials_add / materials_buy)'),
    craftingAction: z.string().optional().describe('Crafting action: basic_craft | beginners_luck | standard_finish | steady_craft | apply_mod (action)'),
    mod: z.object({ name: z.string(), craftingPoints: z.number() }).optional().describe('Modification for apply_mod'),
    expertiseBonus: z.number().optional().describe('Expertise bonus for the crafting check'),
    modifiers: z.number().optional().describe('Flat situational modifiers'),
    seed: z.string().optional().describe('Deterministic RNG seed (action)'),
    rollOverride: z.union([z.number(), z.array(z.number())]).optional().describe('Deterministic d10 roll(s) (action)'),
    status: z.string().optional().describe('Session status filter (list_sessions)'),
});

export const CraftingManageTool = {
    name: 'crafting_manage',
    description: CraftingManageDescription,
    actionSchemas: router.actionSchemas,
    inputSchema: CraftingManageSchema,
};

export const CraftingManageActionSchemas = router.actionSchemas;

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleCraftingManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    // One unit of work per call: joins the tool call's transaction when
    // registered through the server, opens its own when driven directly
    // (tests) — the batch-manage precedent. withErrorFlag re-derives the MCP
    // error flag from the payload so atomic() rolls a failed call back.
    return atomic(async () => withErrorFlag(await routeCrafting(args)));
}

async function routeCrafting(args: unknown): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);
    const parsed = JSON.parse(result.content[0].text);

    let output = '';

    if (parsed.error) {
        output = RichFormatter.header('Error', '❌');
        output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
        if (parsed.suggestions) {
            output += '\n**Did you mean:**\n';
            for (const suggestion of parsed.suggestions) {
                output += `  • ${suggestion.value} (${suggestion.similarity}% match)\n`;
            }
        }
    } else if (parsed.session) {
        const session = parsed.session;
        output = RichFormatter.header(`Crafting — ${session.state.itemName}`, '🔨');
        output += RichFormatter.keyValue({
            'Session': `\`${session.id}\``,
            'Character': session.characterId,
            'Status': session.status,
            'Crafting HP': `${session.state.currentCp} / ${session.state.craftingHp}`,
            'Crafting Dice': session.state.craftingDiceRemaining,
            'Alchemy batch': session.state.isAlchemy ? `yes (${LYRIAN_ALCHEMY_BATCH_MIN}x on success)` : 'no',
            'Applied mods': session.state.appliedMods.map((mod: { name: string; craftingPoints: number }) => `${mod.name} (${mod.craftingPoints} pts)`).join(', ') || '—',
        });
        if (parsed.breakdown) {
            output += RichFormatter.keyValue({
                'Action': parsed.breakdown.action,
                'Rolls': parsed.breakdown.rolls.length > 0
                    ? parsed.breakdown.rolls.join(', ')
                    : (parsed.breakdown.fixedRoll ?? '—'),
                'CP delta': parsed.breakdown.cpDelta,
                'Dice spent': parsed.breakdown.diceSpent,
            });
        }
        if (parsed.materialsPaid?.length) {
            output += RichFormatter.keyValue({
                'Materials paid': parsed.materialsPaid
                    .map((material: { units: number; name: string; category: string }) => `${material.units}x ${material.name} (${material.category})`)
                    .join(', '),
            });
        }
        if (parsed.itemsCrafted !== undefined) {
            output += RichFormatter.keyValue({
                'Items crafted': parsed.itemsCrafted,
                'Materials lost': parsed.materialsLost ? 'yes' : 'no',
                'Failure reason': parsed.failureReason ?? '—',
                'Item materialized': parsed.materializedItem ? parsed.materializedItem.name : '—',
            });
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.sessions) {
        output = RichFormatter.header('Crafting Sessions', '🔨');
        if (parsed.sessions.length === 0) {
            output += RichFormatter.alert('No crafting sessions found.', 'info');
        } else {
            const rows = parsed.sessions.map((session: { id: string; state: { itemName: string; currentCp: number; craftingHp: number; craftingDiceRemaining: number }; status: string }) =>
                [session.id, session.state.itemName, session.status,
                 `${session.state.currentCp}/${session.state.craftingHp}`, session.state.craftingDiceRemaining]
            );
            output += RichFormatter.table(['Session', 'Item', 'Status', 'CP/HP', 'Dice'], rows);
        }
        if (parsed.message) {
            output += RichFormatter.alert(parsed.message, 'info');
        }
    } else if (parsed.materials) {
        output = RichFormatter.header('Material Pool', '📦');
        if (parsed.materials.length === 0) {
            output += RichFormatter.alert('No materials carried.', 'info');
        } else {
            const rows = parsed.materials.map((material: { materialType: string; tier: string; units: number }) =>
                [material.materialType, material.tier, material.units]
            );
            output += RichFormatter.table(['Material', 'Tier', 'Units'], rows);
        }
        output += `\n*Market rates (units per Clim): ${JSON.stringify(parsed.marketRateUnitsPerClim)} — carry limit ${parsed.carryLimit}.*\n`;
    } else if (parsed.material) {
        output = RichFormatter.header('Materials', '📦');
        output += RichFormatter.keyValue({
            'Material': parsed.material.materialType,
            'Tier': parsed.material.tier,
            'Units': parsed.material.units,
            'Clim spent': parsed.climSpent,
            'Clim remaining': parsed.climRemaining,
        });
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    }

    output += RichFormatter.embedJson(parsed, 'CRAFTING_MANAGE');

    return {
        content: [{ type: 'text' as const, text: output }],
        ...(result.isError ? { isError: true } : {}),
    };
}