import { z } from 'zod';
import { ClimCurrencySchema } from './base-schemas.js';

// Constants for inventory system limits
export const INVENTORY_LIMITS = {
    MAX_ITEM_VALUE: 10_000_000, // 10 million Clim max per item
    MAX_STACK_SIZE: 9999,       // Max items in a single stack
    MAX_GIVE_QUANTITY: 9999,    // Max items that can be given at once
    DEFAULT_WEIGHT_CAPACITY: 100 // Default carry weight (based on STR in future)
} as const;

export const ItemSchema = z.object({
    id: z.string(),
    name: z.string()
        .min(1, 'Item name cannot be empty')
        .refine(s => s.trim().length > 0, 'Item name cannot be whitespace only'),
    description: z.string().optional(),
    // 'talisman' = Lyrian single-use consumable (P7.5); 'scroll' = legacy 5e
    // spell scroll, Remove in Phase 12.4.
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']),
    weight: z.number().min(0).default(0),
    value: z.number().min(0).max(INVENTORY_LIMITS.MAX_ITEM_VALUE,
        `Item value cannot exceed ${INVENTORY_LIMITS.MAX_ITEM_VALUE.toLocaleString()} Clim`).default(0),
    properties: z.record(z.string(), z.any()).optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime()
});

export const InventoryItemSchema = z.object({
    itemId: z.string(),
    quantity: z.number().int().min(1),
    equipped: z.boolean().default(false),
    slot: z.string().optional() // 'mainhand', 'offhand', 'armor', etc.
});

export const InventorySchema = z.object({
    characterId: z.string(),
    items: z.array(InventoryItemSchema),
    capacity: z.number().default(100), // Weight limit
    currency: ClimCurrencySchema
});

export type Item = z.infer<typeof ItemSchema>;
export type InventoryItem = z.infer<typeof InventoryItemSchema>;
export type Inventory = z.infer<typeof InventorySchema>;
