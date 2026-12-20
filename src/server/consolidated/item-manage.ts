/**
 * Consolidated Item Management Tool
 * Replaces 6 separate tools: create_item_template, get_item, list_items, search_items, update_item, delete_item
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, ActionDefinition, McpResponse } from '../../utils/action-router.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { getDb } from '../../storage/index.js';
import { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { findOpen5eItem, searchOpen5eItems, type Open5eItemType } from '../../content/open5e-catalog.js';
import { materializeOpen5eItem } from '../../services/open5e-item.service.js';
import { findLyrianItem } from '../../content/lyrian-catalog.js';
import {
    getLyrianItemProvenance,
    materializeLyrianItem,
    searchLyrianItems,
} from '../../services/lyrian-item.service.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['create', 'get', 'list', 'search', 'update', 'delete', 'catalog_search', 'catalog_get', 'materialize'] as const;
type ItemAction = typeof ACTIONS[number];

// Engine template types (ItemSchema). The catalog actions additionally accept
// the capitalized Lyrian v0.13.3 catalog types (Alchemy, Equipment, Mount,
// ...), which filter the Lyrian path of catalog_search.
const ENGINE_ITEM_TYPES = ['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman'] as const;
const LYRIAN_CATALOG_TYPES = [
    'Adventuring Essentials', 'Alchemy', 'Artifice', 'Crafting',
    'Divine Arms', 'Equipment', 'Mount', 'Talisman', 'Astra Relic',
] as const;
const CATALOG_FILTER_TYPES = [...ENGINE_ITEM_TYPES, ...LYRIAN_CATALOG_TYPES] as const;

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    const itemRepo = new ItemRepository(db);
    return { itemRepo };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const CreateSchema = z.object({
    action: z.literal('create'),
    name: z.string().min(1).describe('Item name'),
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']).describe('Item type'),
    description: z.string().optional().describe('Item description'),
    weight: z.number().min(0).describe('Item weight in lbs'),
    value: z.number().min(0).describe('Item value in currency units (Lyrian items: Clim; SRD items: gp)'),
    properties: z.record(z.string(), z.any()).optional().describe('Additional item properties')
});

const GetSchema = z.object({
    action: z.literal('get'),
    itemId: z.string().describe('The unique ID of the item to retrieve')
});

const ListSchema = z.object({
    action: z.literal('list'),
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']).optional().describe('Filter by item type')
});

const SearchSchema = z.object({
    action: z.literal('search'),
    name: z.string().optional().describe('Search by name (partial match)'),
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']).optional().describe('Filter by item type'),
    minValue: z.number().min(0).optional().describe('Minimum item value'),
    maxValue: z.number().min(0).optional().describe('Maximum item value')
});

const UpdateSchema = z.object({
    action: z.literal('update'),
    itemId: z.string().describe('The ID of the item to update'),
    name: z.string().optional(),
    description: z.string().optional(),
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']).optional(),
    weight: z.number().min(0).optional(),
    value: z.number().min(0).optional(),
    properties: z.record(z.string(), z.any()).optional()
});

const DeleteSchema = z.object({
    action: z.literal('delete'),
    itemId: z.string().describe('The ID of the item to delete')
});

const CatalogSearchSchema = z.object({
    action: z.literal('catalog_search'),
    source: z.enum(['lyrian', 'open5e']).optional()
        .describe("Catalog source: 'lyrian' (default, Lyrian Chronicles v0.13.3) or 'open5e' (SRD 2014 — deprecated transitional fallback, removed in P12.4)"),
    query: z.string().optional().describe('Name, slug, catalog id, or description text to search in the pinned Lyrian v0.13.3 catalog'),
    // Engine/SRD types filter the Open5e path; capitalized Lyrian catalog
    // types (Alchemy, Equipment, Mount, ...) filter the Lyrian path.
    type: z.enum(CATALOG_FILTER_TYPES).optional().describe('Type filter: engine/SRD type or Lyrian catalog type'),
    subType: z.string().optional().describe('Lyrian subType filter (e.g. Weapon, Armor, Potion, Kit)'),
    limit: z.number().int().min(1).max(100).optional().default(20)
});

const CatalogGetSchema = z.object({
    action: z.literal('catalog_get'),
    sourceKey: z.string().describe('Lyrian slug/name/catalog id, or Open5e source key, content key, or exact item name'),
    source: z.enum(['lyrian', 'open5e']).optional()
        .describe("Catalog source: 'lyrian' (default, Lyrian Chronicles v0.13.3) or 'open5e' (SRD 2014 — deprecated transitional fallback, removed in P12.4)"),
});

const MaterializeSchema = z.object({
    action: z.literal('materialize'),
    sourceKey: z.string().describe('Lyrian slug/name/catalog id, or Open5e source key/name to create as an engine item template'),
    source: z.enum(['lyrian', 'open5e']).optional()
        .describe("Catalog source: 'lyrian' (default, Lyrian Chronicles v0.13.3) or 'open5e' (SRD 2014 — deprecated transitional fallback, removed in P12.4)"),
    name: z.string().optional().describe('Override the materialized item name'),
    description: z.string().optional().describe('Override the materialized item description'),
});

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<ItemAction, ActionDefinition> = {
    create: {
        schema: CreateSchema,
        handler: async (params: z.infer<typeof CreateSchema>) => {
            const { itemRepo } = ensureDb();

            const now = new Date().toISOString();
            const item = {
                name: params.name,
                type: params.type,
                description: params.description,
                weight: params.weight,
                value: params.value,
                properties: params.properties,
                id: randomUUID(),
                createdAt: now,
                updatedAt: now
            };

            itemRepo.create(item);

            return {
                success: true,
                item,
                message: `Item template "${item.name}" created`
            };
        },
        aliases: ['new', 'add', 'template']
    },

    get: {
        schema: GetSchema,
        handler: async (params: z.infer<typeof GetSchema>) => {
            const { itemRepo } = ensureDb();

            const item = itemRepo.findById(params.itemId);
            if (!item) {
                throw new Error(`Item not found: ${params.itemId}`);
            }

            return {
                success: true,
                item
            };
        },
        aliases: ['fetch', 'find', 'read']
    },

    list: {
        schema: ListSchema,
        handler: async (params: z.infer<typeof ListSchema>) => {
            const { itemRepo } = ensureDb();

            let items;
            if (params.type) {
                items = itemRepo.findByType(params.type);
            } else {
                items = itemRepo.findAll();
            }

            return {
                success: true,
                items,
                count: items.length,
                filter: params.type || null
            };
        },
        aliases: ['all', 'show']
    },

    search: {
        schema: SearchSchema,
        handler: async (params: z.infer<typeof SearchSchema>) => {
            const { itemRepo } = ensureDb();

            const items = itemRepo.search({
                name: params.name,
                type: params.type,
                minValue: params.minValue,
                maxValue: params.maxValue
            });

            return {
                success: true,
                items,
                count: items.length,
                query: params
            };
        },
        aliases: ['query', 'filter', 'find_by']
    },

    update: {
        schema: UpdateSchema,
        handler: async (params: z.infer<typeof UpdateSchema>) => {
            const { itemRepo } = ensureDb();

            const { itemId, action, ...updates } = params;
            const item = itemRepo.update(itemId, updates);

            if (!item) {
                throw new Error(`Item not found: ${itemId}`);
            }

            return {
                success: true,
                item,
                message: `Item "${item.name}" updated`
            };
        },
        aliases: ['modify', 'edit', 'patch']
    },

    delete: {
        schema: DeleteSchema,
        handler: async (params: z.infer<typeof DeleteSchema>) => {
            const { itemRepo } = ensureDb();

            const existing = itemRepo.findById(params.itemId);
            if (!existing) {
                throw new Error(`Item not found: ${params.itemId}`);
            }

            itemRepo.delete(params.itemId);

            return {
                success: true,
                deletedItem: existing,
                message: `Item "${existing.name}" deleted`
            };
        },
        aliases: ['remove', 'destroy']
    },

    catalog_search: {
        schema: CatalogSearchSchema,
        handler: async (params: z.infer<typeof CatalogSearchSchema>) => {
            const source = params.source ?? 'lyrian';

            if (source === 'lyrian') {
                const hits = searchLyrianItems({
                    query: params.query,
                    itemType: params.type,
                    subType: params.subType,
                    limit: params.limit
                });
                if (hits.length > 0) {
                    return {
                        success: true,
                        actionType: 'catalog_search',
                        source: 'lyrian',
                        items: hits.map((hit) => ({ ...hit, value: hit.clim ?? 0, weight: hit.burden ?? 0 })),
                        count: hits.length,
                        query: params.query ?? null,
                        filter: params.type ?? null,
                        subType: params.subType ?? null,
                        provenance: getLyrianItemProvenance(),
                        catalogOnly: true,
                        message: 'Pinned Lyrian v0.13.3 results; call materialize before giving an item to a character.'
                    };
                }
                // @deprecated Remove in Phase 12.4 — Lyrian catalog miss falls back to the SRD.
            }

            const items = searchOpen5eItems({
                query: params.query,
                type: params.type as Open5eItemType | undefined,
                limit: params.limit
            }).map((item) => ({
                ...item,
                value: item.valueCopper / 100
            }));

            return {
                success: true,
                actionType: 'catalog_search',
                source: 'open5e',
                items,
                count: items.length,
                query: params.query ?? null,
                filter: params.type ?? null,
                catalogOnly: true,
                message: `${source === 'lyrian' ? 'No Lyrian v0.13.3 matches; ' : ''}Pinned Open5e SRD results; call materialize before giving an item to a character.`
            };
        },
        aliases: ['source_search', 'srd_search']
    },

    catalog_get: {
        schema: CatalogGetSchema,
        handler: async (params: z.infer<typeof CatalogGetSchema>) => {
            const source = params.source ?? 'lyrian';

            if (source === 'lyrian') {
                const catalogItem = findLyrianItem(params.sourceKey);
                if (catalogItem) {
                    return {
                        success: true,
                        actionType: 'catalog_get',
                        source: 'lyrian',
                        catalogItem: {
                            ...catalogItem,
                            value: catalogItem.cost ?? 0,
                            weight: catalogItem.burden ?? 0
                        },
                        provenance: getLyrianItemProvenance(),
                        catalogOnly: true,
                        message: 'Call materialize to create the authoritative engine item template.'
                    };
                }
                // @deprecated Remove in Phase 12.4 — legacy SRD slug fallback.
            }

            const catalogItem = findOpen5eItem(params.sourceKey);
            if (!catalogItem) {
                throw new Error(source === 'lyrian'
                    ? `Lyrian v0.13.3 or Open5e SRD item not found: ${params.sourceKey}`
                    : `Open5e SRD item not found: ${params.sourceKey}`);
            }

            return {
                success: true,
                actionType: 'catalog_get',
                source: 'open5e',
                catalogItem: {
                    ...catalogItem,
                    value: catalogItem.valueCopper / 100
                },
                catalogOnly: true,
                message: 'Call materialize to create the authoritative engine item template.'
            };
        },
        aliases: ['source_get', 'srd_get']
    },

    materialize: {
        schema: MaterializeSchema,
        handler: async (params: z.infer<typeof MaterializeSchema>) => {
            const { itemRepo } = ensureDb();
            const source = params.source ?? 'lyrian';

            if (source === 'lyrian' && findLyrianItem(params.sourceKey)) {
                const overrides = {
                    ...(params.name !== undefined ? { name: params.name } : {}),
                    ...(params.description !== undefined ? { description: params.description } : {}),
                };
                const materialized = materializeLyrianItem(itemRepo, params.sourceKey, overrides);

                return {
                    success: true,
                    actionType: 'materialize',
                    source: 'lyrian',
                    item: materialized.item,
                    created: materialized.created,
                    sourceKey: materialized.sourceItem.slug,
                    provenance: getLyrianItemProvenance(),
                    message: materialized.created
                        ? `Materialized Lyrian v0.13.3 item "${materialized.item.name}"`
                        : `Refreshed Lyrian v0.13.3 item "${materialized.item.name}"`
                };
            }
            // @deprecated Remove in Phase 12.4 — legacy SRD materialization fallback.

            const materialized = materializeOpen5eItem(itemRepo, params.sourceKey);

            return {
                success: true,
                actionType: 'materialize',
                source: 'open5e',
                item: materialized.item,
                created: materialized.created,
                sourceKey: materialized.sourceItem.sourceKey,
                message: materialized.created
                    ? `Materialized source-backed item "${materialized.item.name}"`
                    : `Refreshed source-backed item "${materialized.item.name}"`
            };
        },
        aliases: ['source_create', 'srd_create']
    }
};

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

export const ItemManageTool = {
    name: 'item_manage',
    description: `Manage item templates (definitions, not instances).

📦 ITEM WORKFLOW:
1. catalog_search/catalog_get - Read exact pinned Lyrian v0.13.3 definitions without mutating state (source: 'open5e' for the SRD 2014 catalog — deprecated transitional, removed in P12.4)
2. materialize - Create or refresh a deterministic source-backed template (Lyrian v0.13.3 by default; Clim cost -> value, Burden -> weight, full catalog metadata in properties)
3. create - Define a custom item template
4. Then use inventory_manage to give items to characters

🗡️ ENGINE ITEM TYPES (create/update):
- weapon: Attack bonuses, damage dice in properties
- armor: AC bonuses & baseAC (legacy 5e AC); Lyrian armor items carry Burden + Clim cost (guard/block come from the P8.5 armor profiles)
- consumable: One-use items (potions, elixirs, flasks)
- talisman: Lyrian single-use sealed items
- quest/misc: Story items and general goods

📜 LYRIAN v0.13.3 CATALOG (default source):
- catalog_search filters: type (Alchemy, Artifice, Equipment, Mount, Talisman, Adventuring Essentials, Crafting, Astra Relic, Divine Arms) and subType (Weapon, Armor, Potion, Kit, ...)
- materialize accepts a Lyrian slug/name/catalog id; legacy SRD source keys still resolve (@deprecated Remove in Phase 12.4)

⚔️ WEAPON PROPERTIES EXAMPLE:
{ attackBonus: 1, damageDice: "1d8", damageType: "slashing" }

🛡️ ARMOR PROPERTIES EXAMPLE (legacy SRD):
{ baseAC: 14, maxDexBonus: 2 }

Actions: ${ACTIONS.join(', ')}
Aliases: new→create, fetch→get, query→search`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action to perform: ${ACTIONS.join(', ')}`),
        itemId: z.string().optional().describe('Item ID (for get, update, delete)'),
        name: z.string().optional().describe('Item name (or name override for materialize)'),
        type: z.enum(CATALOG_FILTER_TYPES).optional().describe('Item type: engine/SRD type or Lyrian catalog type'),
        description: z.string().optional().describe('Item description (or description override for materialize)'),
        weight: z.number().optional().describe('Item weight in lbs'),
        value: z.number().optional().describe('Item value (Clim for Lyrian items, gp for SRD items)'),
        properties: z.record(z.string(), z.any()).optional().describe('Additional properties'),
        minValue: z.number().optional().describe('Minimum value for search'),
        maxValue: z.number().optional().describe('Maximum value for search'),
        sourceKey: z.string().optional().describe('Lyrian slug/name/catalog id, or pinned Open5e source key/name (for catalog_get or materialize)'),
        query: z.string().optional().describe('Catalog search text (Lyrian v0.13.3 by default)'),
        subType: z.string().optional().describe('Lyrian subType filter for catalog_search'),
        source: z.enum(['lyrian', 'open5e']).optional().describe("Catalog source for catalog_search/catalog_get/materialize: 'lyrian' (default, v0.13.3) or 'open5e' (SRD 2014 — deprecated transitional fallback, removed in P12.4)"),
        limit: z.number().int().optional().describe('Maximum catalog results (1-100)')
    })
};

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleItemManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);

    // The router already returns McpResponse format
    // But we want to add rich formatting
    const parsed = JSON.parse(result.content[0].text);

    let output = '';

    if (parsed.error) {
        output = RichFormatter.header('Error', '❌');
        output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
        if (parsed.suggestions) {
            output += '\n**Did you mean:**\n';
            parsed.suggestions.forEach((s: { value: string; similarity: number }) => {
                output += `  • ${s.value} (${s.similarity}% match)\n`;
            });
        }
    } else if (parsed.catalogItem) {
        const item = parsed.catalogItem;
        if (parsed.source === 'lyrian') {
            output = RichFormatter.header(`${item.name} (Lyrian v0.13.3 Catalog)`, '📚');
            output += RichFormatter.keyValue({
                'Slug': item.slug,
                'Type': item.subType ? `${item.type} / ${item.subType}` : item.type,
                'Burden': `${item.burden ?? 0}`,
                'Cost': `${item.value} Clim`,
                'Activation Cost': item.activationCost || '—',
            });
        } else {
            output = RichFormatter.header(`${item.name} (SRD Catalog)`, 'ðŸ“š');
            output += RichFormatter.keyValue({
                'Source Key': item.sourceKey,
                'Type': item.type,
                'Weight': `${item.weight} lbs`,
                'Value': `${item.value} gp`
            });
        }
        if (item.description) output += `\n${item.description}\n`;
        output += RichFormatter.alert(parsed.message, 'info');
    } else if (parsed.item) {
        const item = parsed.item;
        const valueUnit = parsed.source === 'lyrian' ? 'Clim' : 'gp';
        output = RichFormatter.header(item.name || 'Item', '📦');
        output += RichFormatter.keyValue({
            'ID': `\`${item.id}\``,
            'Type': item.type,
            'Weight': `${item.weight} lbs`,
            'Value': `${item.value} ${valueUnit}`,
        });
        if (item.description) {
            output += `\n${item.description}\n`;
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.items) {
        output = RichFormatter.header('Items', '📦');
        if (parsed.filter) {
            output += RichFormatter.keyValue({ 'Filter': parsed.filter });
        }
        if (parsed.query) {
            const queryInfo: Record<string, unknown> = {};
            if (typeof parsed.query === 'string') {
                queryInfo['Query'] = parsed.query;
            } else {
                if (parsed.query.name) queryInfo['Name'] = parsed.query.name;
                if (parsed.query.type) queryInfo['Type'] = parsed.query.type;
                if (parsed.query.minValue !== undefined) queryInfo['Min Value'] = parsed.query.minValue;
                if (parsed.query.maxValue !== undefined) queryInfo['Max Value'] = parsed.query.maxValue;
            }
            output += RichFormatter.keyValue(queryInfo);
        }
        if (parsed.items.length === 0) {
            output += RichFormatter.alert('No items found.', 'info');
        } else {
            const valueUnit = parsed.source === 'lyrian' ? 'Clim' : 'gp';
            const rows = parsed.items.map((i: { name: string; type: string; weight: number; value: number }) =>
                [i.name, i.type, `${i.weight}`, `${i.value} ${valueUnit}`]
            );
            output += RichFormatter.table(['Name', 'Type', 'Weight', 'Value'], rows);
            output += `\n*${parsed.count} item(s) total*\n`;
        }
    } else if (parsed.deletedItem) {
        output = RichFormatter.header('Item Deleted', '🗑️');
        output += RichFormatter.keyValue({
            'Name': parsed.deletedItem.name,
            'ID': `\`${parsed.deletedItem.id}\``,
        });
        output += RichFormatter.success(parsed.message);
    }

    output += RichFormatter.embedJson(parsed, 'ITEM_MANAGE');

    return {
        content: [{
            type: 'text' as const,
            text: output
        }]
    };
}
