import type { Item } from '../schema/inventory.js';
import type { ItemRepository } from '../storage/repos/item.repo.js';
import {
    findLyrianItem,
    getLyrianCatalog,
    normalizedLookup,
    searchLyrianCatalog,
} from '../content/lyrian-catalog.js';
import type { LyrianItem } from '../content/lyrian-catalog.schema.js';
import { classifyLyrianArmorItem } from '../engine/lyrian/armor.js';
import {
    LYRIAN_WEAPON_GROUPS,
    type LyrianWeaponGroupId,
    type LyrianWeaponGroupProfile,
} from '../engine/lyrian/weapons.js';

/**
 * Lyrian Chronicles v0.13.3 item service (P8.1) — search, lookup, and
 * materialization of the 208 catalog items (config/lyrian-v0.13.3-runtime.json)
 * into SQLite `items` rows. From P8.1 on the Lyrian runtime catalog is the
 * primary item source; P12.4 removed the transitional SRD path
 * (open5e-item.service.ts + open5e-catalog.ts) entirely.
 *
 * Canon (rulebook-0.13.3.md):
 * - § "Items & Equipment": every item carries a Clim cost and a Burden; the
 *   engine maps cost -> `value` (ItemSchema, Clim) and burden -> `weight`.
 * - § "Burden values": Light armor 1 / Medium 2 / Heavy 3 / Shield 1 /
 *   Greatshield 2 — matches the catalog burdens (P8.5 armor.ts).
 * - Shields: § "Armor" lists shields beside armor but "not considered
 *   armor"; upstream items carry NO subType for them, so the name is the
 *   only discriminator. ItemSchema has no shield type — the SRD convention
 *   (srd_shield -> 'armor') and P8.5 keep them on the armor side.
 * - Talismans (P7.5) are Lyrian single-use consumables -> 'talisman'.
 * - Upstream cost/burden can be null (unparseable '--' / 'Original Weapon'
 *   quirks, see catalog provenance warnings): cost defaults to 0 (canon
 *   costText is preserved in properties), burden defaults to 0 for
 *   consumables and 1 for physical gear.
 */

/** Engine-side provider label (the catalog's own provenance.provider is 'AngelsSword'). */
export const LYRIAN_ITEM_PROVIDER = 'lyrian-v0.13.3';

export interface LyrianItemProvenance {
    provider: typeof LYRIAN_ITEM_PROVIDER;
    rulesVersion: string;
    packHash: string;
}

export function getLyrianItemProvenance(): LyrianItemProvenance {
    const provenance = getLyrianCatalog().provenance;
    return {
        provider: LYRIAN_ITEM_PROVIDER,
        rulesVersion: provenance.rulesVersion,
        packHash: provenance.packHash,
    };
}

/**
 * Maps a catalog item onto the engine ItemSchema type enum. Catalog types
 * (Alchemy, Artifice, Equipment, Mount, ...) are coarser than the engine
 * types, so subType carries the real discriminator; shields are the
 * subType-less exception (see module header).
 */
export function lyrianEngineItemType(item: Pick<LyrianItem, 'name' | 'type' | 'subType'>): Item['type'] {
    const type = item.type.toLowerCase();
    const subType = item.subType.toLowerCase();
    if (type === 'talisman') return 'talisman';
    // H2-12: 'Main' is the catalog subType of the signature main-hand
    // weapons (Ghostblade, Timeworn Katana) — they are weapons.
    if (['weapon', 'artisan weapon', 'channeling weapon', 'specialized weapon', 'main'].includes(subType)) return 'weapon';
    // H2-14: Armor Plates attach to an armor (RB §Armor Modifications), not
    // the armor slot itself — misc side; the attach seam is stamped in
    // toEngineLyrianItem.
    if (subType === 'armor' && !/plates/i.test(item.name)) return 'armor';
    // H2-11: the rulebook-prose Greatshield name beside the catalog's
    // "Shield (Great)".
    if (/^shield( \(.+\))?$/iu.test(item.name) || /^greatshield$/iu.test(item.name)) return 'armor';
    if (['potion', 'elixir', 'flask', 'poison'].includes(subType)) return 'consumable';
    // H2-13: items "treated as a shield" by name (Photon Shield — "treated
    // as a shield for things with that requirement"). After the consumable
    // checks so "Shielding Potion" stays a consumable.
    if (/shield/i.test(item.name)) return 'armor';
    return 'misc';
}

/** Deterministic engine item id for a catalog slug. */
export function lyrianItemId(slug: string): string {
    return `lyrian-${slug}`;
}

/**
 * Derive the rulebook weapon group + grip at materialization (H2-16) so the
 * combat resolver and burden math read them off the item instead of the LLM
 * re-declaring them per attack. Exact matches beat prefix/substring matches,
 * so "Crossbow" resolves to the crossbow group, not bow; names with no group
 * token (Cannon, Ghostblade) stamp nothing — "LLM describes, engine
 * validates". A Two-Handed grip (explicit name marker or a two_handed group)
 * also pins the weapon to the mainhand slot: the slot model has no
 * "both hands" slot, and the resolver consumes isTwoHanded for the 5d6
 * heavy rule.
 */
export function deriveLyrianWeaponGripProperties(name: string): Record<string, unknown> {
    const gripMarker = /\(([^)]*)\)/u.exec(name)?.[1] ?? '';
    const base = normalizedLookup(name.replace(/\([^)]*\)/gu, ' '));
    if (!base) return {};
    let best: { group: LyrianWeaponGroupId; score: number } | undefined;
    const groups = Object.entries(LYRIAN_WEAPON_GROUPS) as Array<
        [LyrianWeaponGroupId, LyrianWeaponGroupProfile]
    >;
    for (const [groupId, profile] of groups) {
        const tokens = [groupId.replace(/_/gu, ' '), profile.name, ...(profile.passive.examples ?? [])];
        for (const token of tokens) {
            const norm = normalizedLookup(token);
            if (norm.length < 3) continue;
            const exact = base === norm;
            const partial = base.startsWith(norm) || norm.startsWith(base)
                || base.includes(norm) || norm.includes(base);
            if (!exact && !partial) continue;
            const score = exact ? 1000 + norm.length : norm.length;
            if (!best || score > best.score) best = { group: groupId, score };
        }
    }
    if (!best) return {};
    const profile = LYRIAN_WEAPON_GROUPS[best.group];
    const twoHanded = profile.handedness === 'two_handed'
        || (/two[\s-]?handed/iu.test(gripMarker) && !/one[\s-]?handed/iu.test(gripMarker));
    return {
        weaponGroup: best.group,
        handedness: twoHanded ? 'two_handed' : profile.handedness,
        ...(twoHanded ? { isTwoHanded: true, equipSlots: ['mainhand'] } : {}),
    };
}

export function toEngineLyrianItem(sourceItem: LyrianItem, timestamp = new Date().toISOString()): Item {
    const provenance = getLyrianItemProvenance();
    const type = lyrianEngineItemType(sourceItem);
    const armorClassification = type === 'armor'
        ? classifyLyrianArmorItem({ name: sourceItem.name, type })
        : null;
    const armorProps: Record<string, unknown> = armorClassification?.kind === 'shield'
        ? { armorType: armorClassification.armorType, equipSlots: ['offhand'] }
        : armorClassification?.kind === 'armor'
            ? { armorType: armorClassification.armorType }
            : {};
    // H2-14: Armor Plates attach to the armor worn (RB §Armor Modifications:
    // "Can be attached to an armor..."; the engine counts them separately in
    // extractEquippedArmorLoadout). The armor slot belongs to the armor, so
    // the attach seam rides the accessory slot — both equip at once.
    const isArmorPlates = type === 'misc'
        && sourceItem.subType.toLowerCase() === 'armor'
        && /plates/i.test(sourceItem.name);
    const platesProps: Record<string, unknown> = isArmorPlates
        ? { armorType: 'armor_plates', equipSlots: ['accessory'] }
        : {};
    // H2-16: stamp the rulebook weapon group + grip on materialized weapons.
    const weaponProps: Record<string, unknown> = type === 'weapon'
        ? deriveLyrianWeaponGripProperties(sourceItem.name)
        : {};
    return {
        id: lyrianItemId(sourceItem.slug),
        name: sourceItem.name,
        description: sourceItem.description,
        type,
        weight: sourceItem.burden ?? (type === 'consumable' ? 0 : 1),
        value: sourceItem.cost ?? 0,
        properties: {
            catalogSlug: sourceItem.slug,
            catalogId: sourceItem.id,
            lyrianType: sourceItem.type,
            subType: sourceItem.subType,
            clim: sourceItem.cost,
            burden: sourceItem.burden,
            costText: sourceItem.costText,
            activationCost: sourceItem.activationCost,
            craftingPoints: sourceItem.craftingPoints,
            craftingType: sourceItem.craftingType,
            fuelUsage: sourceItem.fuelUsage,
            shellSize: sourceItem.shellSize,
            isKit: sourceItem.subType.toLowerCase() === 'kit',
            provider: provenance.provider,
            rulesVersion: provenance.rulesVersion,
            packHash: provenance.packHash,
            ...armorProps,
            ...platesProps,
            ...weaponProps,
        },
        createdAt: timestamp,
        updatedAt: timestamp,
    };
}

export interface MaterializedLyrianItem {
    item: Item;
    created: boolean;
    sourceItem: LyrianItem;
}

/** Catalog lookup by id / indexId / slug / normalized name (lyrian-catalog index). */
export function getLyrianItem(query: string): LyrianItem | undefined {
    return findLyrianItem(query);
}

export function materializeLyrianItem(
    itemRepo: ItemRepository,
    queryOrSlug: string,
    overrides: Partial<Item> = {},
): MaterializedLyrianItem {
    const sourceItem = findLyrianItem(queryOrSlug);
    if (!sourceItem) throw new Error(`Lyrian item not found: ${queryOrSlug}`);

    const desired: Item = { ...toEngineLyrianItem(sourceItem), ...overrides };
    const existing = itemRepo.findById(desired.id);
    if (!existing) {
        itemRepo.create(desired);
        return { item: desired, created: true, sourceItem };
    }

    const item = itemRepo.update(existing.id, {
        name: desired.name,
        description: desired.description,
        type: desired.type,
        weight: desired.weight,
        value: desired.value,
        properties: desired.properties,
        updatedAt: desired.updatedAt,
    });
    if (!item) throw new Error(`Failed to refresh Lyrian item: ${queryOrSlug}`);
    return { item, created: false, sourceItem };
}

export interface LyrianItemSearchOptions {
    /** Free-text query (name/slug/id/description scored by searchLyrianCatalog). */
    query?: string;
    /** Exact catalog type match, case-insensitive (e.g. 'Alchemy', 'Mount'). */
    itemType?: string;
    /** Exact catalog subType match, case-insensitive (e.g. 'Weapon', 'Kit'). */
    subType?: string;
    /** Max results, clamped to [1, 100]. Default 20. */
    limit?: number;
}

export interface LyrianItemSearchHit {
    id: string;
    slug: string;
    name: string;
    type: string;
    subType: string;
    score: number;
    clim: number | null;
    burden: number | null;
    costText: string;
    activationCost: string;
    engineType: Item['type'];
}

function toSearchHit(item: LyrianItem, score: number): LyrianItemSearchHit {
    return {
        id: item.id,
        slug: item.slug,
        name: item.name,
        type: item.type,
        subType: item.subType,
        score,
        clim: item.cost,
        burden: item.burden,
        costText: item.costText,
        activationCost: item.activationCost,
        engineType: lyrianEngineItemType(item),
    };
}

export function searchLyrianItems(options: LyrianItemSearchOptions = {}): LyrianItemSearchHit[] {
    const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
    const itemType = options.itemType?.trim().toLowerCase();
    const subType = options.subType?.trim().toLowerCase();
    const query = options.query?.trim() ?? '';

    let candidates: Array<{ item: LyrianItem; score: number }>;
    if (query) {
        // Scored across id/indexId/slug/name/description — the score ladder
        // lives in lyrian-catalog.ts. searchLyrianCatalog caps pages at 100;
        // narrow the query for more.
        const bySlug = new Map(getLyrianCatalog().items.map((item) => [normalizedLookup(item.slug), item]));
        candidates = searchLyrianCatalog(query, {
            types: ['items'],
            limit: 100,
            ...(itemType ? { itemType } : {}),
        }).flatMap((result) => {
            const item = bySlug.get(normalizedLookup(result.slug));
            return item ? [{ item, score: result.score }] : [];
        });
    } else {
        // No query: enumerate the whole catalog (name order); filters apply.
        candidates = getLyrianCatalog().items.map((item) => ({ item, score: 0 }));
    }

    return candidates
        .filter(({ item }) => !itemType || item.type.toLowerCase() === itemType)
        .filter(({ item }) => !subType || item.subType.toLowerCase() === subType)
        .sort((left, right) => right.score - left.score
            || left.item.name.localeCompare(right.item.name))
        .slice(0, limit)
        .map(({ item, score }) => toSearchHit(item, score));
}