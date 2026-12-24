import type Database from 'better-sqlite3';
import { INVENTORY_LIMITS, type Inventory, type InventoryItem, InventorySchema, type LyrianStorageZone } from '../../schema/inventory.js';
import { CharacterRepository } from './character.repo.js';
import { onRollback } from '../unit-of-work.js';
import {
    getLyrianBurdenLimit,
    isLyrianMaterial,
    normalizeLyrianStorageZone,
    LYRIAN_BASE_BURDEN_LIMIT,
    LYRIAN_MATERIAL_STACK_CAP,
} from '../../engine/lyrian/burden.js';

/**
 * AF-12: Database instances this module has already schema-ensured. The
 * constructor used to run `PRAGMA table_info` + the guarded ALTER on every
 * `new InventoryRepository(getDb())` (a per-call hot path); keying by db
 * instance runs it once per connection. A fresh `new Database(':memory:')` is
 * a distinct object reference, so fresh in-memory test databases still migrate.
 */
const schemaEnsuredDbs = new WeakSet<Database.Database>();

export class InventoryRepository {
    constructor(private db: Database.Database) {
        if (!schemaEnsuredDbs.has(db)) {
            this.ensureSchema();
            schemaEnsuredDbs.add(db);
            // AF-12 + unit-of-work: the guarded ALTER above is transactional
            // DDL — a failing call that rolls back would leave the column
            // missing while the WeakSet still claims it is ensured. Un-mark
            // on rollback so the next contact re-runs it (onRollback is a
            // no-op outside a unit, where the ALTER already committed).
            onRollback(() => schemaEnsuredDbs.delete(db));
        }
    }

    /**
     * P8.3 (RB §Burden): `inventory_items.storage_zone` is added by an
     * idempotent guarded ALTER here rather than in migrations.ts, so parallel
     * phase branches never conflict on that file and pre-P8.3 campaign
     * databases self-heal on first contact (RB L1362-1390 storage zones).
     */
    private ensureSchema(): void {
        const columns = this.db.prepare('PRAGMA table_info(inventory_items)').all() as { name: string }[];
        // Empty PRAGMA result = table not created yet (migrate() pending) — nothing to alter.
        if (columns.length === 0) return;
        if (!columns.some(c => c.name === 'storage_zone')) {
            this.db.exec(
                `ALTER TABLE inventory_items ADD COLUMN storage_zone TEXT NOT NULL DEFAULT 'combat'`
            );
        }
    }

    getInventory(characterId: string): Inventory {
        const stmt = this.db.prepare(`
            SELECT i.*, ii.quantity, ii.equipped, ii.slot, ii.storage_zone
            FROM inventory_items ii
            JOIN items i ON ii.item_id = i.id
            WHERE ii.character_id = ?
        `);

        const rows = stmt.all(characterId) as InventoryRow[];

        const items: InventoryItem[] = rows.map(row => {
            const props = parseItemProperties(row.properties);
            return {
                itemId: row.id,
                quantity: row.quantity,
                equipped: Boolean(row.equipped),
                slot: row.slot || undefined,
                storageZone: normalizeLyrianStorageZone(row.storage_zone),
                burden: numProp(props, 'burden'),
                isKit: props.isKit === true || undefined,
                isMaterial: props.isMaterial === true || undefined,
                materialType: strProp(props, 'materialType')
            };
        });

        // Get currency from characters table
        const currency = this.getCurrency(characterId);
        const burden = this.getBurdenContext(characterId);

        return InventorySchema.parse({
            characterId,
            items,
            capacity: this.getCapacity(characterId),
            currency,
            burdenLimit: burden.burdenLimit,
            starvationLevel: burden.starvationLevel
        });
    }

    addItem(characterId: string, itemId: string, quantity: number = 1): void {
        // P8.3 (RB L1094): "A player cannot carry more than 1000 units of the
        // same material" — distinct materials (e.g. chorpa steak vs carrots,
        // both Food) each get their own cap; the cap is per material item.
        this.assertMaterialStackCap(characterId, itemId, quantity);

        const stmt = this.db.prepare(`
            INSERT INTO inventory_items (character_id, item_id, quantity)
            VALUES (?, ?, ?)
            ON CONFLICT(character_id, item_id) DO UPDATE SET
            quantity = quantity + excluded.quantity
        `);
        stmt.run(characterId, itemId, quantity);
    }

    /**
     * P8.3: material stack cap guard (RB L1094). Shared by addItem and the
     * transfer destination so every path that grows a material stack obeys
     * the 1000-unit-per-distinct-material limit.
     */
    private assertMaterialStackCap(characterId: string, itemId: string, addedQuantity: number): void {
        const itemRow = this.db.prepare('SELECT name, properties FROM items WHERE id = ?')
            .get(itemId) as { name: string; properties: string | null } | undefined;
        if (!itemRow) return;
        const props = parseItemProperties(itemRow.properties);
        if (!isLyrianMaterial({ name: itemRow.name, properties: props })) return;

        const existing = this.db.prepare(
            'SELECT quantity FROM inventory_items WHERE character_id = ? AND item_id = ?'
        ).get(characterId, itemId) as { quantity: number } | undefined;
        const total = (existing?.quantity ?? 0) + addedQuantity;
        if (total > LYRIAN_MATERIAL_STACK_CAP) {
            throw new Error(
                `Material stack cap: "${itemRow.name}" would reach ${total} units ` +
                `(cap ${LYRIAN_MATERIAL_STACK_CAP} per distinct material, RB L1094).`
            );
        }
    }

    removeItem(characterId: string, itemId: string, quantity: number = 1): boolean {
        const getStmt = this.db.prepare('SELECT quantity FROM inventory_items WHERE character_id = ? AND item_id = ?');
        const row = getStmt.get(characterId, itemId) as { quantity: number } | undefined;

        if (!row || row.quantity < quantity) return false;

        if (row.quantity === quantity) {
            const delStmt = this.db.prepare('DELETE FROM inventory_items WHERE character_id = ? AND item_id = ?');
            delStmt.run(characterId, itemId);
        } else {
            const updateStmt = this.db.prepare('UPDATE inventory_items SET quantity = quantity - ? WHERE character_id = ? AND item_id = ?');
            updateStmt.run(quantity, characterId, itemId);
        }
        return true;
    }

    equipItem(characterId: string, itemId: string, slot: string): void {
        // First, unequip anything in that slot
        const unequipStmt = this.db.prepare('UPDATE inventory_items SET equipped = 0, slot = NULL WHERE character_id = ? AND slot = ?');
        unequipStmt.run(characterId, slot);

        // Then equip the new item
        const equipStmt = this.db.prepare('UPDATE inventory_items SET equipped = 1, slot = ? WHERE character_id = ? AND item_id = ?');
        equipStmt.run(slot, characterId, itemId);
    }

    unequipItem(characterId: string, itemId: string): void {
        const stmt = this.db.prepare('UPDATE inventory_items SET equipped = 0, slot = NULL WHERE character_id = ? AND item_id = ?');
        stmt.run(characterId, itemId);
    }

    /**
     * Find all characters who own a specific item (for world-unique enforcement)
     */
    findItemOwners(itemId: string): string[] {
        const stmt = this.db.prepare('SELECT character_id FROM inventory_items WHERE item_id = ?');
        const rows = stmt.all(itemId) as { character_id: string }[];
        return rows.map(r => r.character_id);
    }

    transferItem(fromCharacterId: string, toCharacterId: string, itemId: string, quantity: number = 1): boolean {
        // Verify source has enough
        const getStmt = this.db.prepare('SELECT quantity, equipped FROM inventory_items WHERE character_id = ? AND item_id = ?');
        const row = getStmt.get(fromCharacterId, itemId) as { quantity: number; equipped: number } | undefined;

        if (!row || row.quantity < quantity) return false;

        // Can't transfer equipped items
        if (row.equipped) return false;

        // P8.3: the destination stack obeys the material cap too (RB L1094).
        this.assertMaterialStackCap(toCharacterId, itemId, quantity);

        // Use transaction for atomicity
        const transfer = this.db.transaction(() => {
            // Remove from source
            if (row.quantity === quantity) {
                const delStmt = this.db.prepare('DELETE FROM inventory_items WHERE character_id = ? AND item_id = ?');
                delStmt.run(fromCharacterId, itemId);
            } else {
                const updateStmt = this.db.prepare('UPDATE inventory_items SET quantity = quantity - ? WHERE character_id = ? AND item_id = ?');
                updateStmt.run(quantity, fromCharacterId, itemId);
            }

            // Add to destination
            const addStmt = this.db.prepare(`
                INSERT INTO inventory_items (character_id, item_id, quantity)
                VALUES (?, ?, ?)
                ON CONFLICT(character_id, item_id) DO UPDATE SET
                quantity = quantity + excluded.quantity
            `);
            addStmt.run(toCharacterId, itemId, quantity);
        });

        transfer();
        return true;
    }

    getInventoryWithDetails(characterId: string): InventoryWithItems {
        const stmt = this.db.prepare(`
            SELECT i.*, ii.quantity, ii.equipped, ii.slot, ii.storage_zone
            FROM inventory_items ii
            JOIN items i ON ii.item_id = i.id
            WHERE ii.character_id = ?
            ORDER BY ii.equipped DESC, i.type, i.name
        `);

        const rows = stmt.all(characterId) as InventoryRowFull[];

        const items = rows.map(row => {
            const props = parseItemProperties(row.properties);
            return {
                item: {
                    id: row.id,
                    name: row.name,
                    description: row.description || undefined,
                    type: row.type as 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc',
                    weight: row.weight,
                    value: row.value,
                    properties: row.properties ? JSON.parse(row.properties) : undefined,
                    // P8.3 denormalized Lyrian flags for the burden summary.
                    burden: numProp(props, 'burden'),
                    isKit: props.isKit === true || undefined,
                    isMaterial: props.isMaterial === true || undefined,
                    materialType: strProp(props, 'materialType')
                },
                quantity: row.quantity,
                equipped: Boolean(row.equipped),
                slot: row.slot || undefined,
                storageZone: normalizeLyrianStorageZone(row.storage_zone)
            };
        });

        const totalWeight = items.reduce((sum, i) => sum + (i.item.weight * i.quantity), 0);

        const currency = this.getCurrency(characterId);

        return {
            characterId,
            items,
            totalWeight,
            capacity: this.getCapacity(characterId),
            currency
        };
    }

    /** D&D 5e carrying capacity: Strength score multiplied by 15 pounds. @deprecated Kept at P12.4 — Lyrian burden replaces 5e weight capacity; getInventory/getInventoryWithDetails still expose capacity. */
    private getCapacity(characterId: string): number {
        const row = this.db.prepare('SELECT stats, main_stats_json FROM characters WHERE id = ?').get(characterId) as { stats: string; main_stats_json: string | null } | undefined;
        if (!row) return 0;

        if (row.stats) {
            try {
                const stats = JSON.parse(row.stats) as { str?: number };
                if (typeof stats.str === 'number') {
                    return Math.max(0, Math.trunc(stats.str) * 15);
                }
            } catch {
                // Fall through to Lyrian default if main_stats_json is present.
            }
        }

        return row.main_stats_json ? INVENTORY_LIMITS.DEFAULT_WEIGHT_CAPACITY : 0;
    }

    /**
     * P8.3 (RB L1522): starvation-aware Burden context for a character.
     * The sheet's own `burden_limit` is the base/override; any starvation
     * level > 0 reduces the effective limit by 5 (floored at 0).
     */
    private getBurdenContext(characterId: string): { starvationLevel: number; burdenLimit: number } {
        const row = this.db.prepare(
            'SELECT starvation_level, burden_limit FROM characters WHERE id = ?'
        ).get(characterId) as { starvation_level: number | null; burden_limit: number | null } | undefined;
        const starvationLevel = row?.starvation_level ?? 0;
        const baseLimit = row?.burden_limit ?? LYRIAN_BASE_BURDEN_LIMIT;
        return { starvationLevel, burdenLimit: getLyrianBurdenLimit(starvationLevel, baseLimit) };
    }

    /**
     * P8.3: move a carried/stored entry between Lyrian storage zones
     * (RB L1362-1390). Returns false when the character owns no such item.
     */
    setStorageZone(characterId: string, itemId: string, zone: LyrianStorageZone): boolean {
        const stmt = this.db.prepare(
            'UPDATE inventory_items SET storage_zone = ? WHERE character_id = ? AND item_id = ?'
        );
        const result = stmt.run(zone, characterId, itemId);
        return result.changes > 0;
    }

    /**
     * Portable import (character_manage:import_character): restore one
     * inventory link with its exact carried state — quantity, equipped flag,
     * slot and Lyrian storage zone — as a single upsert. The give/equip/
     * setStorageZone trio composes from defaults; a restore writes the
     * snapshot verbatim. Obey the material stack cap like every path that
     * grows a stack (P8.3, RB L1094).
     */
    setEntry(characterId: string, itemId: string, entry: {
        quantity: number;
        equipped: boolean;
        slot?: string;
        storageZone: LyrianStorageZone;
    }): void {
        this.assertMaterialStackCap(characterId, itemId, entry.quantity);
        this.db.prepare(`
            INSERT INTO inventory_items (character_id, item_id, quantity, equipped, slot, storage_zone)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(character_id, item_id) DO UPDATE SET
                quantity = excluded.quantity,
                equipped = excluded.equipped,
                slot = excluded.slot,
                storage_zone = excluded.storage_zone
        `).run(characterId, itemId, entry.quantity, entry.equipped ? 1 : 0, entry.slot ?? null, entry.storageZone);
    }

    // ============================================================
    // CURRENCY OPERATIONS (Lyrian Clim; ADR-006 Decision #2)
    // ============================================================

    /**
     * Get currency for a character
     */
    getCurrency(characterId: string): { clim: number } {
        const stmt = this.db.prepare('SELECT currency FROM characters WHERE id = ?');
        const row = stmt.get(characterId) as { currency: string | null } | undefined;

        if (!row || !row.currency) {
            return { clim: 0 };
        }

        try {
            const parsed = JSON.parse(row.currency);
            return { clim: parsed.clim ?? 0 };
        } catch {
            return { clim: 0 };
        }
    }

    /**
     * Set currency for a character (replaces existing)
     */
    setCurrency(characterId: string, currency: { clim?: number }): void {
        const current = this.getCurrency(characterId);
        const updated = { clim: currency.clim ?? current.clim };

        new CharacterRepository(this.db).updateCurrency(characterId, updated);
    }

    /**
     * Add currency to a character
     */
    addCurrency(characterId: string, currency: { clim?: number }): { clim: number } {
        const current = this.getCurrency(characterId);
        const updated = { clim: current.clim + (currency.clim ?? 0) };

        new CharacterRepository(this.db).updateCurrency(characterId, updated);

        return updated;
    }

    /**
     * Remove currency from a character
     * @returns true if successful, false if insufficient funds
     */
    removeCurrency(characterId: string, currency: { clim?: number }): boolean {
        const current = this.getCurrency(characterId);
        const removeAmount = currency.clim ?? 0;

        if (removeAmount > current.clim) {
            return false;
        }

        new CharacterRepository(this.db).updateCurrency(characterId, { clim: current.clim - removeAmount });

        return true;
    }

    /**
     * Transfer currency between characters
     * @returns true if successful, false if insufficient funds
     */
    transferCurrency(fromCharacterId: string, toCharacterId: string, currency: { clim?: number }): boolean {
        const transfer = this.db.transaction(() => {
            if (!this.removeCurrency(fromCharacterId, currency)) {
                return false;
            }
            this.addCurrency(toCharacterId, currency);
            return true;
        });

        return transfer();
    }

    /**
     * Check if character has at least this much currency
     */
    hasCurrency(characterId: string, currency: { clim?: number }): boolean {
        const current = this.getCurrency(characterId);
        return current.clim >= (currency.clim ?? 0);
    }
}

interface InventoryRowFull {
    id: string;
    name: string;
    description: string | null;
    type: string;
    weight: number;
    value: number;
    properties: string | null;
    quantity: number;
    equipped: number;
    slot: string | null;
    storage_zone: string | null;
}

interface InventoryWithItems {
    characterId: string;
    items: Array<{
        item: {
            id: string;
            name: string;
            description?: string;
            type: 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc';
            weight: number;
            value: number;
            properties?: Record<string, any>;
            // P8.3 Lyrian burden flags (denormalized from items.properties).
            burden?: number;
            isKit?: boolean;
            isMaterial?: boolean;
            materialType?: string;
        };
        quantity: number;
        equipped: boolean;
        slot?: string;
        storageZone: LyrianStorageZone;
    }>;
    totalWeight: number;
    capacity: number;
    currency: { clim: number };
}

interface InventoryRow {
    id: string;
    name: string;
    type: string;
    weight: number;
    value: number;
    properties: string | null;
    quantity: number;
    equipped: number;
    slot: string | null;
    storage_zone: string | null;
}

// ── P8.3 helpers: Lyrian item flags live in items.properties JSON ─────────

function parseItemProperties(properties: string | null): Record<string, unknown> {
    if (!properties) return {};
    try {
        const parsed = JSON.parse(properties);
        return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

function numProp(props: Record<string, unknown>, key: string): number | undefined {
    const value = props[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function strProp(props: Record<string, unknown>, key: string): string | undefined {
    const value = props[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
