/**
 * Starting Equipment & Kit Provisioning Service
 *
 * Lyrian Chronicles v0.13.3 (P8.2): new characters start with 3000 Clim
 * (rulebook "Character Creation" step 6) and may provision catalog items —
 * weapons, armor, kits — from that pool. Purchases deduct the exact catalog
 * Clim cost; Burden is validated against the character's Burden Limit
 * (RB § Burden: over the limit = Rooted; § Kits: carried kits count,
 * pack-stored kits count 0 Burden).
 *
 * DESIGN PHILOSOPHY:
 * - Auto-provision by default (reduces manual follow-up prompts)
 * - Allow improv/override (GM can override Clim or request custom items)
 * - Fail gracefully (if item creation fails, character still works)
 *
 * P12.4: the legacy 5e class-pack/gold/spell provisioning was removed
 * with the Open5e SRD catalog — Lyrian options are the only route.
 */

import type Database from 'better-sqlite3';
import { ItemRepository } from '../storage/repos/item.repo.js';
import { InventoryRepository } from '../storage/repos/inventory.repo.js';
import { CharacterRepository } from '../storage/repos/character.repo.js';
import { materializeLyrianItem } from './lyrian-item.service.js';

/** Rulebook "Character Creation" step 6: "Each character starts with 3000 Clim they can spend on basic equipment and items." */
export const LYRIAN_STARTING_CLIM = 3000;

/**
 * Where a provisioned kit is stored (RB § Burden / § Kits):
 * - 'combat': carried on person — always counts toward Burden.
 * - 'pack': stored in a pack — counts 0 Burden but cannot be used during
 *   the adventure in which it is stored.
 */
export type LyrianStorageZone = 'combat' | 'pack';

/** One Lyrian catalog provisioning request. */
export interface LyrianRequestedItem {
    /** Catalog slug, id, indexId, or normalized name (findLyrianItem). */
    slugOrQuery: string;
    /** How many to provision. Default 1. */
    quantity?: number;
    /**
     * True (default): pay the exact catalog Clim cost from the starting
     * Clim pool. False: grant free (GM gift), no deduction.
     */
    purchase?: boolean;
    /** Kit storage zone. Default 'combat' (carried, counts toward Burden). */
    storageZone?: LyrianStorageZone;
}

/** Structured report of one Lyrian catalog provisioning entry. */
export interface LyrianProvisionedItem {
    slug: string;
    name: string;
    quantity: number;
    /** Per-unit catalog Clim cost (0 when the catalog cost is unparseable). */
    climCost: number;
    /** True when the Clim cost was deducted from the character's Clim. */
    purchased: boolean;
    /** 'combat' = carried (counts toward Burden); 'pack' = stored (0 Burden). */
    storageZone: LyrianStorageZone;
}

/** Post-provisioning Burden validation (RB § Burden). */
export interface LyrianBurdenReport {
    /** Total carried Burden after provisioning (already carried + granted). */
    carried: number;
    /** Character Burden Limit (canon 10; starvation reduces it). */
    limit: number;
    /** True when carried > limit — Rooted until Burden drops. */
    overLimit: boolean;
}

export interface ProvisioningResult {
    itemsGranted: string[];
    spellsGranted: string[];
    cantripsGranted: string[];
    spellSlots: number[] | null;
    pactMagicSlots: { current: number; max: number; slotLevel: number } | null;
    /** Starting currency granted (Clim in Lyrian mode). Name kept for continuity with legacy callers. */
    startingGold: number;
    errors: string[];
    /** Non-fatal warnings (Lyrian over-Burden today). */
    warnings: string[];
    /** Lyrian mode only: structured catalog provisioning report. */
    lyrianItems?: LyrianProvisionedItem[];
    /** Lyrian mode only: post-provisioning Burden validation. */
    burden?: LyrianBurdenReport;
}

export interface ProvisioningOptions {
    /** Skip equipment provisioning entirely */
    skipEquipment?: boolean;
    // ── Lyrian Chronicles v0.13.3 (P8.2) ─────────────────────────────
    /**
     * Starting Clim to grant (default LYRIAN_STARTING_CLIM = 3000, canon
     * "Character Creation" step 6), GM-overridable. Its presence routes to
     * Lyrian provisioning. Additive over any Clim the character carries.
     */
    startingClim?: number;
    /**
     * Lyrian catalog items to provision (weapons, armor, kits, ...). Its
     * presence — even an empty array — routes to Lyrian provisioning.
     */
    requestedItems?: LyrianRequestedItem[];
}

/**
 * Provision starting equipment, items, and currency for a newly created character.
 *
 * Lyrian Chronicles v0.13.3 (P8.2): Lyrian options present (`requestedItems`
 * or `startingClim`) routes to Lyrian provisioning — 3000 Clim by default,
 * catalog purchases with exact cost deduction, and Burden validation.
 * P12.4: the legacy 5e class-pack/gold/spell provisioning was removed with
 * the Open5e SRD catalog — absent Lyrian options => graceful no-op.
 */
export function provisionStartingEquipment(
    db: Database.Database,
    characterId: string,
    _className: string,
    _level: number = 1,
    options: ProvisioningOptions = {}
): ProvisioningResult {
    const itemRepo = new ItemRepository(db);
    const invRepo = new InventoryRepository(db);

    const result: ProvisioningResult = {
        itemsGranted: [],
        spellsGranted: [],
        cantripsGranted: [],
        spellSlots: null,
        pactMagicSlots: null,
        startingGold: 0,
        errors: [],
        warnings: []
    };

    // P8.2 routing: Lyrian options present => Lyrian Chronicles provisioning.
    // An empty requestedItems array still counts — the key's presence is the
    // GM's Lyrian intent. P12.4: the legacy 5e provisioning fell through to
    // class packs/gold/spells; that path is gone with the SRD catalog.
    if (options.requestedItems !== undefined || options.startingClim !== undefined) {
        if (!options.skipEquipment) {
            provisionLyrianStartingEquipment(db, characterId, itemRepo, invRepo, result, options);
        }
        // Spell provisioning is 5e-only; Lyrian creation grants Talents/Abilities elsewhere.
    }

    return result;
}

/**
 * Lyrian Chronicles v0.13.3 starting provisioning (P8.2).
 *
 * Canon (rulebook-0.13.3.md):
 * - "Character Creation" step 6: "Each character starts with 3000 Clim they
 *   can spend on basic equipment and items." — granted by default,
 *   GM-overridable via options.startingClim; additive over any Clim the
 *   character already carries (same semantics as the legacy gold grant).
 * - § Items & Equipment: catalog cost is Clim, burden is weight (P8.1
 *   materializeLyrianItem). A purchase deducts the exact catalog Clim cost.
 * - § Burden: "A character can carry items up to a burden value of 10";
 *   over the limit => Rooted. § Kits: a kit carried on you is always a
 *   Burden item; a kit stored in a pack counts 0 Burden but cannot be used
 *   during the adventure in which it is stored.
 */
function provisionLyrianStartingEquipment(
    db: Database.Database,
    characterId: string,
    itemRepo: ItemRepository,
    invRepo: InventoryRepository,
    result: ProvisioningResult,
    options: ProvisioningOptions
): void {
    // 1. Starting Clim grant (canon 3000; GM override).
    const grantedClim = options.startingClim ?? LYRIAN_STARTING_CLIM;
    try {
        invRepo.addCurrency(characterId, { clim: grantedClim });
        // startingGold stays the currency field — kept at P12.4: npc-manage.ts input + starting-equipment.service.test.ts pin it.
        result.startingGold = grantedClim;
    } catch (err) {
        result.errors.push(`Failed to grant starting Clim: ${(err as Error).message}`);
    }

    // 2. Burden baseline — everything already carried (engine convention:
    //    character_state counts getInventoryWithDetails().totalWeight).
    let carriedBurden = 0;
    try {
        carriedBurden = invRepo.getInventoryWithDetails(characterId).totalWeight;
    } catch {
        // Inventory queries can fail on minimal test fixtures — report 0.
    }
    const char = new CharacterRepository(db).findById(characterId);
    const burdenLimit = char?.burdenLimit ?? 10;

    // 3. Catalog provisioning: materialize each requested item, deduct the
    //    exact Clim cost (unless purchase: false), and track Burden.
    const lyrianItems: LyrianProvisionedItem[] = [];
    for (const requested of options.requestedItems ?? []) {
        const quantity = Math.max(1, Math.trunc(requested.quantity ?? 1));
        const storageZone: LyrianStorageZone = requested.storageZone ?? 'combat';
        const purchased = requested.purchase ?? true;
        try {
            const materialized = materializeLyrianItem(itemRepo, requested.slugOrQuery);
            const climCost = materialized.sourceItem.cost ?? 0;
            const totalCost = climCost * quantity;

            if (purchased && !invRepo.hasCurrency(characterId, { clim: totalCost })) {
                const have = invRepo.getCurrency(characterId).clim;
                result.errors.push(
                    `Insufficient Clim for ${materialized.item.name} x${quantity}: need ${totalCost}, have ${have}`
                );
                continue;
            }
            if (purchased) {
                invRepo.removeCurrency(characterId, { clim: totalCost });
            }
            invRepo.addItem(characterId, materialized.item.id, quantity);
            result.itemsGranted.push(
                quantity > 1 ? `${materialized.item.name} x${quantity}` : materialized.item.name
            );
            lyrianItems.push({
                slug: materialized.sourceItem.slug,
                name: materialized.item.name,
                quantity,
                climCost,
                purchased,
                storageZone
            });

            // § Kits: a pack-stored kit counts 0 Burden; carried items count
            // their catalog burden (the engine maps burden -> weight, P8.1).
            carriedBurden += storageZone === 'pack' ? 0 : materialized.item.weight * quantity;
        } catch (err) {
            result.errors.push(`Failed to provision "${requested.slugOrQuery}": ${(err as Error).message}`);
        }
    }

    // 4. Report the provisioning and validate Burden (RB § Burden: over the limit = Rooted).
    result.lyrianItems = lyrianItems;
    const overLimit = carriedBurden > burdenLimit;
    result.burden = { carried: carriedBurden, limit: burdenLimit, overLimit };
    if (overLimit) {
        result.warnings.push(
            `Over Burden limit: carrying ${carriedBurden}/${burdenLimit} — Rooted until Burden drops (RB § Burden)`
        );
    }
}
