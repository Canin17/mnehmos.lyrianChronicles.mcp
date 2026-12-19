import Database from 'better-sqlite3';
import { Inventory, InventoryItem, InventorySchema } from '../../schema/inventory.js';
import { CharacterRepository } from './character.repo.js';

export class InventoryRepository {
    constructor(private db: Database.Database) { }

    getInventory(characterId: string): Inventory {
        const stmt = this.db.prepare(`
            SELECT i.*, ii.quantity, ii.equipped, ii.slot
            FROM inventory_items ii
            JOIN items i ON ii.item_id = i.id
            WHERE ii.character_id = ?
        `);

        const rows = stmt.all(characterId) as InventoryRow[];

        const items: InventoryItem[] = rows.map(row => ({
            itemId: row.id,
            quantity: row.quantity,
            equipped: Boolean(row.equipped),
            slot: row.slot || undefined
        }));

        // Get currency from characters table
        const currency = this.getCurrency(characterId);

        return InventorySchema.parse({
            characterId,
            items,
            capacity: this.getCapacity(characterId),
            currency
        });
    }

    addItem(characterId: string, itemId: string, quantity: number = 1): void {
        const stmt = this.db.prepare(`
            INSERT INTO inventory_items (character_id, item_id, quantity)
            VALUES (?, ?, ?)
            ON CONFLICT(character_id, item_id) DO UPDATE SET
            quantity = quantity + excluded.quantity
        `);
        stmt.run(characterId, itemId, quantity);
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
            SELECT i.*, ii.quantity, ii.equipped, ii.slot
            FROM inventory_items ii
            JOIN items i ON ii.item_id = i.id
            WHERE ii.character_id = ?
            ORDER BY ii.equipped DESC, i.type, i.name
        `);

        const rows = stmt.all(characterId) as InventoryRowFull[];

        const items = rows.map(row => ({
            item: {
                id: row.id,
                name: row.name,
                description: row.description || undefined,
                type: row.type as 'weapon' | 'armor' | 'consumable' | 'quest' | 'misc',
                weight: row.weight,
                value: row.value,
                properties: row.properties ? JSON.parse(row.properties) : undefined
            },
            quantity: row.quantity,
            equipped: Boolean(row.equipped),
            slot: row.slot || undefined
        }));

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

    /** D&D 5e carrying capacity: Strength score multiplied by 15 pounds. */
    private getCapacity(characterId: string): number {
        const row = this.db.prepare('SELECT stats FROM characters WHERE id = ?').get(characterId) as { stats: string } | undefined;
        if (!row?.stats) return 0;

        try {
            const stats = JSON.parse(row.stats) as { str?: number };
            return Math.max(0, Math.trunc(stats.str ?? 0) * 15);
        } catch {
            return 0;
        }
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
        };
        quantity: number;
        equipped: boolean;
        slot?: string;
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
    quantity: number;
    equipped: number;
    slot: string | null;
}
