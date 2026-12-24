import { z } from 'zod';
import { ClimCurrencySchema } from './base-schemas.js';

// Constants for inventory system limits
export const INVENTORY_LIMITS = {
    MAX_ITEM_VALUE: 10_000_000, // 10 million Clim max per item
    MAX_STACK_SIZE: 9999,       // Max items in a single stack
    MAX_GIVE_QUANTITY: 9999,    // Max items that can be given at once
    DEFAULT_WEIGHT_CAPACITY: 100 // Default carry weight (based on STR in future)
} as const;

/**
 * Lyrian storage zones (P8.3; RB §Burden L1362-1390). Only `combat`-zone
 * items count toward Combat Burden; pack/mount/airship storage is "not
 * easily accessible during combat" and retrieving takes 4 AP.
 */
export const LyrianStorageZoneSchema = z.enum(['combat', 'pack', 'mount', 'airship']);
export type LyrianStorageZone = z.infer<typeof LyrianStorageZoneSchema>;

export const ItemSchema = z.object({
    id: z.string(),
    name: z.string()
        .min(1, 'Item name cannot be empty')
        .refine(s => s.trim().length > 0, 'Item name cannot be whitespace only'),
    description: z.string().optional(),
    // 'talisman' = Lyrian single-use consumable (P7.5); 'scroll' = legacy 5e
    // spell scroll — kept at P12.4: P7.5 Lyrian Talismans replace 5e scrolls; legacy scroll items + scroll-manage.ts 5e actions still parse it.
    type: z.enum(['weapon', 'armor', 'consumable', 'quest', 'misc', 'scroll', 'talisman']),
    /** @deprecated Kept at P12.4 — legacy 5e weight; Lyrian items carry `burden` instead. resolveLyrianBurden falls back to weight for burden-less legacy items. */
    weight: z.number().min(0).default(0),
    value: z.number().min(0).max(INVENTORY_LIMITS.MAX_ITEM_VALUE,
        `Item value cannot exceed ${INVENTORY_LIMITS.MAX_ITEM_VALUE.toLocaleString()} Clim`).default(0),
    properties: z.record(z.string(), z.any()).optional(),
    // ── Lyrian Burden System (P8.3; RB §Burden) ──────────────────────────
    // Optional so legacy 5e items parse unchanged; burden falls back to
    // `weight` when unset (resolveLyrianBurden).
    /** Lyrian burden value (RB §Burden "Burden values"); falls back to `weight` when unset. */
    burden: z.number().min(0).optional(),
    /** Kit items follow the carry/store rule (RB L1386-1388, AUDIT #20). */
    isKit: z.boolean().optional(),
    /** Material items carry no burden; the 1000-unit stack cap governs them (RB L1094). */
    isMaterial: z.boolean().optional(),
    /** Material category (e.g. 'Food', 'Wood', 'Ore') — distinct materials cap separately. */
    materialType: z.string().optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime()
});

export const InventoryItemSchema = z.object({
    itemId: z.string(),
    quantity: z.number().int().min(1),
    equipped: z.boolean().default(false),
    slot: z.string().optional(), // 'mainhand', 'offhand', 'armor', etc.
    /**
     * Lyrian storage zone (P8.3). Defaults to 'combat' (carried); 'pack',
     * 'mount', and 'airship' entries are stored — 0 Combat Burden contribution.
     */
    storageZone: LyrianStorageZoneSchema.default('combat'),
    // Denormalized item-level Lyrian fields (lifted from the items JOIN by
    // InventoryRepository) so an inventory entry is self-describing for the
    // burden summary without re-reading the item definition.
    /** @see ItemSchema.burden */
    burden: z.number().min(0).optional(),
    /** @see ItemSchema.isKit */
    isKit: z.boolean().optional(),
    /** @see ItemSchema.isMaterial */
    isMaterial: z.boolean().optional(),
    /** @see ItemSchema.materialType */
    materialType: z.string().optional()
});

export const InventorySchema = z.object({
    characterId: z.string(),
    items: z.array(InventoryItemSchema),
    capacity: z.number().default(100), // Weight limit
    currency: ClimCurrencySchema,
    // ── Lyrian Burden System (P8.3) ───────────────────────────────────────
    /** Effective Burden Limit (base minus the starvation penalty; RB L1522). */
    burdenLimit: z.number().min(0).optional(),
    /** Days without food (character sheet mirror; drives the Burden Limit penalty). */
    starvationLevel: z.number().int().min(0).optional()
});

export type Item = z.infer<typeof ItemSchema>;
export type InventoryItem = z.infer<typeof InventoryItemSchema>;
export type Inventory = z.infer<typeof InventorySchema>;
