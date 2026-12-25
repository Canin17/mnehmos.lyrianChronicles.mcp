/**
 * LYRIAN CHRONICLES v0.13.3 — BURDEN SYSTEM & MATERIAL STACK CAPS (P8.3)
 *
 * Pure burden math: carry limits, the starvation reduction, canonical
 * per-item burden values, storage zones, and the kit carry/store rule.
 * "LLM describes, engine validates" — no database, no engine state.
 *
 * Canon (rulebook-0.13.3.md):
 * - §Burden (L1362-1378): "A character can carry items up to a burden value
 *   of 10." / "If your burden goes over your limit, you become Rooted."
 *   Burden values: One-Handed weapon 1, Longsword 1, Two-Handed Weapon 2,
 *   Light armor 1, Medium armor 2, Heavy armor 3, Shield 1, Greatshield 2,
 *   Potion/Elixir/Flask 1, Tools 1. "Special versions of items may be ruled
 *   to have a higher burden value."
 * - §Burden/Non-combat items (L1380-1384): items stored in a backpack,
 *   saddlebags, or airship are not easily accessible; "retrieving an item
 *   stored here takes 4 AP".
 * - §Burden/Kits (L1386-1388): "If you carry a kit on you, it is always
 *   considered to be a Burden item. Any kits picked up during an adventure
 *   can be stored for 0 Burden. However, they can not be used during that
 *   adventure [while] stored in this way." (AUDIT-lore-and-rules.md #20)
 * - §Material (L1092-1094): "A player cannot carry more than 1000 units of
 *   the same material" — different materials of the same type (chorpa steak
 *   vs carrots, both Food) each get their own cap.
 * - §Starvation (L1522): "When you have a level of starvation, your Burden
 *   Limit is reduced by 5…" (LYRIAN_STARVATION_BURDEN_PENALTY lives in
 *   sustenance.ts; re-exported here so the burden surface is one import).
 */

import { LyrianStorageZoneSchema, type LyrianStorageZone } from '../../schema/inventory.js';
import { ARMOR_PLATES_BURDEN, LYRIAN_ARMOR_BURDEN } from './armor.js';
import { LYRIAN_WEAPON_GROUPS, type LyrianWeaponGroupId } from './weapons.js';
import { LYRIAN_STARVATION_BURDEN_PENALTY } from './sustenance.js';

export type { LyrianStorageZone };
export { LyrianStorageZoneSchema };

// ---------------------------------------------------------------------------
// Canon constants
// ---------------------------------------------------------------------------

/** "A character can carry items up to a burden value of 10." (RB L1370) */
export const LYRIAN_BASE_BURDEN_LIMIT = 10;

export { LYRIAN_STARVATION_BURDEN_PENALTY };

/** "A player cannot carry more than 1000 units of the same material." (RB L1094) */
export const LYRIAN_MATERIAL_STACK_CAP = 1000;

/** "…retrieving an item stored here takes 4 AP" (RB L1382) */
export const LYRIAN_PACK_RETRIEVE_AP_COST = 4;

// ---------------------------------------------------------------------------
// Burden limit (starvation-aware)
// ---------------------------------------------------------------------------

/**
 * Effective Burden Limit: base (or a character override) reduced by 5 at ANY
 * starvation level > 0 (RB L1522), floored at 0. Mirrors the P3.2 derived
 * stats `burdenLimit` formula; this is the inventory-facing surface.
 */
export function getLyrianBurdenLimit(
    starvationLevel: number,
    baseOrOverride: number = LYRIAN_BASE_BURDEN_LIMIT
): number {
    return Math.max(0, baseOrOverride - (starvationLevel > 0 ? LYRIAN_STARVATION_BURDEN_PENALTY : 0));
}

// ---------------------------------------------------------------------------
// Item burden resolution
// ---------------------------------------------------------------------------

/**
 * Loose item shape accepted by the burden helpers (engine items, repo rows, fixtures).
 * A type alias (not interface) so callers can pass it where Record<string, unknown>
 * is expected — interfaces lack implicit index signatures.
 */
export type LyrianBurdenItem = {
    itemId?: string;
    name?: string;
    type?: string;
    subType?: string;
    quantity?: number;
    /** Explicit Lyrian burden value (top-level field or properties JSON). */
    burden?: number;
    /** Legacy 5e weight — fallback when no explicit/canonical value applies. */
    weight?: number;
    storageZone?: LyrianStorageZone;
    isKit?: boolean;
    isMaterial?: boolean;
    materialType?: string;
    properties?: Record<string, unknown>;
};

function readNonNegativeNumber(source: Record<string, unknown> | undefined, key: string): number | undefined {
    const value = source?.[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Lowercase, strip everything outside a-z0-9 ('Heavy Armor' -> 'heavyarmor'). */
function normalized(value: unknown): string {
    return typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
}

/**
 * Material detection (RB §Material L1092-1094): items flagged isMaterial,
 * carrying a materialType, or catalog subType 'Materials'. Materials carry
 * no burden; the LYRIAN_MATERIAL_STACK_CAP governs them instead.
 */
export function isLyrianMaterial(item: LyrianBurdenItem): boolean {
    const props = item.properties;
    const subType = normalized(item.subType ?? props?.subType);
    return item.isMaterial === true || props?.isMaterial === true ||
        item.materialType !== undefined || props?.materialType !== undefined ||
        subType === 'material' || subType === 'materials';
}

/**
 * Canonical per-item burden (RB §Burden "Burden values", L1374-1376).
 * Returns undefined when the item has no canonical class — the caller then
 * falls back to legacy weight. Detection order: explicit properties first,
 * then item type/subType, then name heuristics.
 */
export function canonicalLyrianBurden(item: LyrianBurdenItem): number | undefined {
    const props = item.properties;
    const subType = normalized(item.subType ?? props?.subType);
    const type = normalized(item.type);
    const name = normalized(item.name);

    // Materials carry no burden; the 1000-unit stack cap governs them (RB L1092-1094).
    if (isLyrianMaterial(item)) return 0;

    // Non-combat storage containers (e.g., plain Backpack — subType "Storage",
    // catalog burden: null) carry 0 Combat Burden (explicit burden: 1 on items
    // like Fuel Cartridge Pack / Winged Backpack is already handled above).
    if (subType === 'storage') return 0;

    // Modifications & attachments are not the item they modify: "Camo Mod
    // (Light Armor, A-slot)" must not resolve as Light armor burden 1
    // (H2-15 / observer BUG-19 — combat burden read 7 instead of 6). The
    // canonical table has no mod row → undefined → the weight fallback.
    const isModification = subType === 'mod' || subType === 'mods'
        || subType === 'weaponattachment' || subType === 'attachment'
        || props?.modSlot !== undefined || props?.modType !== undefined
        || /\bmods?\b/iu.test(item.name ?? '');
    if (isModification) return undefined;

    // Armor & shields: Light 1 / Medium 2 / Heavy 3 / Shield 1 / Greatshield 2.
    const armorType = normalized(props?.armorType ?? props?.armor ?? (type === 'armor' ? subType : ''));
    if (armorType && armorType in LYRIAN_ARMOR_BURDEN) {
        return LYRIAN_ARMOR_BURDEN[armorType as keyof typeof LYRIAN_ARMOR_BURDEN];
    }
    // H2-15: the catalog names armor "Armor (Light)" — the qualifier is
    // parenthesized AFTER "Armor" — while the rulebook prose writes "Light
    // Armor" BEFORE it. Parse both word orders from the raw name/subType.
    const qualifierSource = `${item.name ?? ''} ${item.subType ?? ''}`;
    const armorQualifier = (/\barmor\s*\(\s*(light|medium|heavy)\s*\)/iu.exec(qualifierSource)?.[1]
        ?? /\b(light|medium|heavy)\s*armor\b/iu.exec(qualifierSource)?.[1])?.toLowerCase();
    if (armorQualifier) return LYRIAN_ARMOR_BURDEN[armorQualifier as keyof typeof LYRIAN_ARMOR_BURDEN];
    if (/greatshield|shieldgreat/.test(name)) return 2; // prose + catalog "Shield (Great)" (H2-11)
    if (/armorplates?/.test(name)) return ARMOR_PLATES_BURDEN; // "+3 Burden each" (H2-15)
    if (/heavy.*(armor|plate)/.test(name)) return 3;
    if (/medium.*armor/.test(name)) return 2;
    if (/light.*armor/.test(name)) return 1;
    if (/shield/.test(name)) return 1; // after greatshield — greatshield also contains "shield"

    // Weapons: Two-Handed 2; One-Handed / Longsword 1 (RB L1374-1376).
    const isWeapon = type === 'weapon' || subType.includes('weapon');
    const group = props?.weaponGroup;
    if (typeof group === 'string' && group in LYRIAN_WEAPON_GROUPS) {
        const profile = LYRIAN_WEAPON_GROUPS[group as LyrianWeaponGroupId];
        // H2-16: a stamped Two-Handed grip outranks the group default —
        // "Axe (Two-Handed)" (one_or_two_handed group) is Two-Handed burden 2.
        if (profile.handedness === 'two_handed' || props?.isTwoHanded === true) return 2;
        if (isWeapon) return 1; // one-handed / longsword / one-or-two-handed default to 1
    }
    const handedness = normalized(props?.handedness ?? props?.weaponHandedness);
    if (handedness === 'twohanded' || /twohanded/.test(name)) return 2;
    if (isWeapon) return 1;

    // Potion/Elixir/Flask 1, Tools 1 (RB L1376); consumables are combat items.
    if (subType === 'potion' || subType === 'elixir' || subType === 'flask' ||
        subType === 'tool' || subType === 'tools' || type === 'consumable') {
        return 1;
    }
    if (/potion|elixir|flask/.test(name)) return 1;
    if (/\btool\b|\btools\b/.test(item.name ?? '')) return 1;

    return undefined;
}

/**
 * Resolved burden for one item: explicit `burden` (field or properties) wins;
 * otherwise the canonical rulebook class value; otherwise the legacy 5e
 * `weight` fallback (kept at P12.4: resolveLyrianBurden still reads it for legacy 5e items without `burden`); otherwise 0.
 */
export function resolveLyrianBurden(item: LyrianBurdenItem): number {
    const explicit = readNonNegativeNumber(item, 'burden') ?? readNonNegativeNumber(item.properties, 'burden');
    if (explicit !== undefined) return explicit;

    const canonical = canonicalLyrianBurden(item);
    if (canonical !== undefined) return canonical;

    const weight = readNonNegativeNumber(item, 'weight') ?? readNonNegativeNumber(item.properties, 'weight');
    return weight ?? 0;
}

/** Kit detection: flag, properties, catalog subType, or "… Kit" naming. */
export function isLyrianKit(item: LyrianBurdenItem): boolean {
    const props = item.properties;
    const subType = normalized(item.subType ?? props?.subType);
    const name = item.name ?? '';
    return item.isKit === true || props?.isKit === true || subType === 'kit' ||
        /\bkit\b/i.test(name) || normalized(name).endsWith('kit');
}

/** Coerce a stored/unknown value to a valid zone; 'combat' is the default (RB L1368). */
export function normalizeLyrianStorageZone(value: unknown): LyrianStorageZone {
    const parsed = LyrianStorageZoneSchema.safeParse(value);
    return parsed.success ? parsed.data : 'combat';
}

// ---------------------------------------------------------------------------
// Burden summary
// ---------------------------------------------------------------------------

export interface LyrianZoneBurden {
    itemCount: number;
    burden: number;
}

export interface LyrianKitBurdenStatus {
    name: string;
    zone: LyrianStorageZone;
    /** False while stored: "they can not be used during that adventure [stored]" (RB L1388). */
    usableInCombat: boolean;
    /** 0 while carried; LYRIAN_PACK_RETRIEVE_AP_COST while stored (RB L1382). */
    retrieveApCost: number;
}

export interface LyrianBurdenSummary {
    /** Sum of resolved burden × quantity for items in the combat zone only. */
    combatBurden: number;
    burdenLimit: number;
    isOverBurdened: boolean;
    /** Over limit → Rooted (RB L1372); condition slug `root` (lyrian-conditions). */
    appliesRooted: boolean;
    statusEffect: 'Root' | null;
    zones: Record<LyrianStorageZone, LyrianZoneBurden>;
    kitStatuses: LyrianKitBurdenStatus[];
}

/**
 * Combat Burden accounting (RB §Burden):
 * - Only items in the `combat` storage zone count toward Combat Burden;
 *   pack/mount/airship storage is "not easily accessible during combat".
 * - Quantity multiplies each item's resolved burden.
 * - Kit rule (RB L1386-1388): a carried kit always counts as a Burden item;
 *   a stored kit contributes 0 Burden and is unusable in combat until
 *   retrieved (4 AP).
 * - Over the limit → `Rooted` (statusEffect 'Root').
 */
export function computeLyrianBurdenSummary(
    items: readonly LyrianBurdenItem[],
    burdenLimit: number
): LyrianBurdenSummary {
    const zones: Record<LyrianStorageZone, LyrianZoneBurden> = {
        combat: { itemCount: 0, burden: 0 },
        pack: { itemCount: 0, burden: 0 },
        mount: { itemCount: 0, burden: 0 },
        airship: { itemCount: 0, burden: 0 },
    };
    const kitStatuses: LyrianKitBurdenStatus[] = [];
    let combatBurden = 0;

    for (const item of items) {
        const zone: LyrianStorageZone = item.storageZone ?? 'combat';
        const quantity = item.quantity ?? 1;
        const kit = isLyrianKit(item);
        // "Any kits picked up during an adventure can be stored for 0 Burden." (RB L1388)
        const unitBurden = kit && zone !== 'combat' ? 0 : resolveLyrianBurden(item);
        const entryBurden = unitBurden * quantity;

        zones[zone].itemCount += 1;
        zones[zone].burden += entryBurden;
        if (zone === 'combat') combatBurden += entryBurden;

        if (kit) {
            kitStatuses.push({
                name: item.name ?? item.itemId ?? 'unknown kit',
                zone,
                usableInCombat: zone === 'combat',
                retrieveApCost: zone === 'combat' ? 0 : LYRIAN_PACK_RETRIEVE_AP_COST,
            });
        }
    }

    const isOverBurdened = combatBurden > burdenLimit;
    return {
        combatBurden,
        burdenLimit,
        isOverBurdened,
        appliesRooted: isOverBurdened,
        statusEffect: isOverBurdened ? 'Root' : null,
        zones,
        kitStatuses,
    };
}
