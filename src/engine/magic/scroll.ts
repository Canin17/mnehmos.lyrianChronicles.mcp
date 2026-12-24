/**
 * Spell Scroll System - Handles scroll creation, validation, and usage
 * Implements D&D 5e spell scroll rules
 *
 * P7.5: Lyrian Chronicles v0.13.3 Talismans & single-use consumables
 * (createTalismanFromCatalog / inspectTalisman / activateTalisman) replace
 * the 5e spell scrolls. The legacy 5e functions below stay as the
 * transitional fallback (scroll_manage legacy actions + tests).
 * Kept at P12.4: scroll_manage legacy surface (use/create/identify/
 * get_dc/get/check) + the engine scroll tests still consume it; retire
 * with the legacy scroll actions — per-function blockers inline below.
 */

import { randomUUID } from 'crypto';
import type { Character } from '../../schema/character.js';
import type { Item } from '../../schema/inventory.js';
import { findLyrianItem } from '../../content/lyrian-catalog.js';
import {
    type ScrollProperties,
    type ScrollUsageResult,
    calculateScrollDC,
    calculateScrollAttackBonus,
    calculateScrollValue,
    getScrollRarity,
    type LyrianTalisman,
    type LyrianTalismanActivationCost,
    LyrianTalismanSchema
} from '../../schema/scroll.js';
import type { SpellcastingClass } from '../../schema/spell.js';
import { getAbility } from './ability-database.js';
import type { InventoryRepository } from '../../storage/repos/inventory.repo.js';

/**
 * Validate if a character can use a spell scroll
 * Rules:
 * 1. If spell is on character's class list AND they can cast spells of that level: auto-success
 * 2. If spell is on character's class list BUT spell level too high: DC 10 + spell level Arcana check
 * 3. If spell is NOT on character's class list: DC 10 + spell level Arcana check
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: last consumer chain is the scroll_manage legacy use/check
 * actions (use/check → useSpellScroll/checkScrollUsability →
 * validateScrollUse). Retire with the legacy 5e scroll actions.
 */
export function validateScrollUse(
    character: Character,
    scrollProperties: ScrollProperties
): {
    requiresCheck: boolean;
    checkDC: number | null;
    reason: string;
} {
    const { spellLevel, spellClass } = scrollProperties;

    // Check if character is a spellcaster
    const isSpellcaster = character.maxSpellLevel !== undefined && character.maxSpellLevel > 0;

    if (!isSpellcaster) {
        // Non-spellcasters always require a check
        const checkDC = 10 + spellLevel;
        return {
            requiresCheck: true,
            checkDC,
            reason: 'not_a_spellcaster'
        };
    }

    // Check if spell is on character's class list
    const characterClass = character.characterClass?.toLowerCase();
    const spellClassList = spellClass?.toLowerCase();

    const isOnClassList = characterClass === spellClassList;

    if (!isOnClassList) {
        // Spell not on class list - requires check
        const checkDC = 10 + spellLevel;
        return {
            requiresCheck: true,
            checkDC,
            reason: 'spell_not_on_class_list'
        };
    }

    // Spell is on class list - check if they can cast that level
    const maxSpellLevel = character.maxSpellLevel || 0;

    if (spellLevel > maxSpellLevel) {
        // Can't cast that level yet - requires check
        const checkDC = 10 + spellLevel;
        return {
            requiresCheck: true,
            checkDC,
            reason: 'spell_level_too_high'
        };
    }

    // Spell on class list AND can cast that level - auto success!
    return {
        requiresCheck: false,
        checkDC: null,
        reason: 'auto_success'
    };
}

/**
 * Roll an Arcana check for scroll use
 * Uses Intelligence modifier + proficiency bonus (if proficient in Arcana)
 *
 * @param random - [0,1) roller; combat callers pass the encounter's seeded
 *   dice (CombatRNG shape) so the check rewinds with snapshot()/restore().
 *
 * @deprecated 5e Arcana check — Lyrian Talismans (P7.5) need no check.
 * Kept at P12.4: scroll_manage legacy identify/use actions roll it
 * (scroll-manage.ts:257; useSpellScroll :205). Retire with the legacy 5e
 * scroll actions.
 */
export function rollArcanaCheck(
    character: Character,
    random: () => number = Math.random
): { roll: number; total: number; modifier: number } {
    const roll = Math.floor(random() * 20) + 1;

    // Calculate Intelligence modifier
    const intModifier = Math.floor(((character.stats?.int ?? 0) - 10) / 2);

    // For now, assume no proficiency bonus.
    // TODO(medium, 5e residue): no scalar proficiency bonus exists in Lyrian —
    // proficiency is a weapon/armor GATE ("To use a weapon or armor, you are
    // required to be proficient in it", RB L1172-1178), and Lyrian characters
    // use skills/expertises (schema/skills.ts), not 5e proficiencies (the
    // character.ts proficiency fields are @deprecated). The 5e PB is computed
    // on the fly from level where needed (combat-handlers.ts attack
    // auto-calc), never stored. This whole check is @deprecated — Lyrian
    // Talismans (P7.5) need none. Upgrade only if a Lyrian check surface
    // reintroduces a scalar bonus.
    const proficiencyBonus = 0;

    const modifier = intModifier + proficiencyBonus;
    const total = roll + modifier;

    return { roll, total, modifier };
}

/**
 * Use a spell scroll
 * Handles validation, Arcana checks, and scroll consumption
 *
 * @param options - { random }: seeded [0,1) roller for combat callers;
 *   defaults to Math.random.
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: scroll_manage legacy `use` action (scroll-manage.ts:164);
 * P7.5 activate_talisman is the Lyrian replacement. Retire with the legacy
 * 5e scroll actions.
 */
export function useSpellScroll(
    character: Character,
    scroll: Item,
    inventoryRepo: InventoryRepository,
    options?: { random?: () => number }
): ScrollUsageResult {
    // Validate scroll type
    if (scroll.type !== 'scroll') {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'invalid_scroll',
            message: `Item "${scroll.name}" is not a scroll (type: ${scroll.type})`
        };
    }

    // Extract scroll properties
    const scrollProps = scroll.properties as ScrollProperties;
    if (!scrollProps || !scrollProps.spellName || scrollProps.spellLevel === undefined) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'invalid_scroll',
            message: `Scroll "${scroll.name}" is missing required spell properties`
        };
    }

    // Check if character has the scroll in inventory
    const inventory = inventoryRepo.getInventory(character.id);
    const hasScroll = inventory.items.some(i => i.itemId === scroll.id && i.quantity > 0);

    if (!hasScroll) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'not_in_inventory',
            message: `Character does not have scroll "${scroll.name}" in inventory`
        };
    }

    // Validate scroll use requirements
    const validation = validateScrollUse(character, scrollProps);

    if (!validation.requiresCheck) {
        // Auto-success - remove scroll and allow spell cast
        inventoryRepo.removeItem(character.id, scroll.id, 1);

        return {
            success: true,
            consumed: true,
            requiresCheck: false,
            reason: 'auto_success',
            message: `Successfully used scroll of ${scrollProps.spellName}. Scroll consumed.`
        };
    }

    // Requires Arcana check
    const checkDC = validation.checkDC!;
    const arcanaCheck = rollArcanaCheck(character, options?.random);
    const checkPassed = arcanaCheck.total >= checkDC;

    // Scroll is consumed regardless of check success
    inventoryRepo.removeItem(character.id, scroll.id, 1);

    if (checkPassed) {
        return {
            success: true,
            consumed: true,
            requiresCheck: true,
            checkRoll: arcanaCheck.roll,
            checkTotal: arcanaCheck.total,
            checkDC,
            checkPassed: true,
            reason: 'check_passed',
            message: `Arcana check passed (${arcanaCheck.total} vs DC ${checkDC}). Successfully used scroll of ${scrollProps.spellName}. Scroll consumed.`
        };
    } else {
        return {
            success: false,
            consumed: true,
            requiresCheck: true,
            checkRoll: arcanaCheck.roll,
            checkTotal: arcanaCheck.total,
            checkDC,
            checkPassed: false,
            reason: 'check_failed',
            message: `Arcana check failed (${arcanaCheck.total} vs DC ${checkDC}). Scroll of ${scrollProps.spellName} wasted and consumed.`
        };
    }
}

/**
 * Create a spell scroll item
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: scroll_manage legacy `create` action (scroll-manage.ts:183);
 * P7.5 create_talisman is the Lyrian replacement. Retire with the legacy
 * 5e scroll actions.
 */
export function createSpellScroll(
    spellName: string,
    spellLevel: number,
    spellClass?: SpellcastingClass,
    customDC?: number,
    customAttackBonus?: number,
    customValue?: number,
    customDescription?: string
): Omit<Item, 'id' | 'createdAt' | 'updatedAt'> {
    const scrollDC = customDC || calculateScrollDC(spellLevel);
    const scrollAttackBonus = customAttackBonus || calculateScrollAttackBonus(spellLevel);
    const value = customValue || calculateScrollValue(spellLevel);
    const rarity = getScrollRarity(spellLevel);

    const scrollName = `Scroll of ${spellName}`;
    const description = customDescription ||
        `A spell scroll containing the ${spellLevel === 0 ? 'cantrip' : `${spellLevel}${getOrdinalSuffix(spellLevel)}-level spell`} ${spellName}. ` +
        `Rarity: ${rarity}. ` +
        `Spell Save DC: ${scrollDC}, Spell Attack Bonus: +${scrollAttackBonus}.`;

    const scrollProperties: ScrollProperties = {
        spellName,
        spellLevel,
        scrollDC,
        scrollAttackBonus,
        requiresCheck: false, // Will be determined at use time
        spellClass
    };

    return {
        name: scrollName,
        description,
        type: 'scroll',
        weight: 0.1, // Scrolls are light
        value,
        properties: scrollProperties
    };
}

/**
 * Get scroll details from an item
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: scroll_manage legacy identify/get actions
 * (scroll-manage.ts:235/326); P7.5 inspect_talisman is the Lyrian
 * replacement. Retire with the legacy 5e scroll actions.
 */
export function getScrollDetails(scroll: Item): {
    valid: boolean;
    spellName?: string;
    spellLevel?: number;
    scrollDC?: number;
    scrollAttackBonus?: number;
    spellClass?: string;
    rarity?: string;
    error?: string;
} {
    if (scroll.type !== 'scroll') {
        return {
            valid: false,
            error: 'Item is not a scroll'
        };
    }

    const props = scroll.properties as ScrollProperties;
    if (!props || !props.spellName || props.spellLevel === undefined) {
        return {
            valid: false,
            error: 'Scroll is missing required properties'
        };
    }

    return {
        valid: true,
        spellName: props.spellName,
        spellLevel: props.spellLevel,
        scrollDC: props.scrollDC,
        scrollAttackBonus: props.scrollAttackBonus,
        spellClass: props.spellClass,
        rarity: getScrollRarity(props.spellLevel)
    };
}

/**
 * Check if a character can use a specific scroll
 * (Doesn't consume the scroll, just checks)
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: scroll_manage legacy check + get_dc actions
 * (scroll-manage.ts:302/360). Retire with the legacy 5e scroll actions.
 */
export function checkScrollUsability(
    character: Character,
    scroll: Item
): {
    canUse: boolean;
    requiresCheck: boolean;
    checkDC: number | null;
    reason: string;
    message: string;
} {
    if (scroll.type !== 'scroll') {
        return {
            canUse: false,
            requiresCheck: false,
            checkDC: null,
            reason: 'invalid_scroll',
            message: 'Item is not a scroll'
        };
    }

    const props = scroll.properties as ScrollProperties;
    if (!props || !props.spellName || props.spellLevel === undefined) {
        return {
            canUse: false,
            requiresCheck: false,
            checkDC: null,
            reason: 'invalid_scroll',
            message: 'Scroll is missing required properties'
        };
    }

    const validation = validateScrollUse(character, props);

    if (!validation.requiresCheck) {
        return {
            canUse: true,
            requiresCheck: false,
            checkDC: null,
            reason: validation.reason,
            message: `Can use scroll automatically (spell on class list and can cast ${props.spellLevel}${getOrdinalSuffix(props.spellLevel)}-level spells)`
        };
    }

    return {
        canUse: true,
        requiresCheck: true,
        checkDC: validation.checkDC,
        reason: validation.reason,
        message: `Requires DC ${validation.checkDC} Arcana check (${validation.reason.replace(/_/g, ' ')})`
    };
}

/**
 * Calculate effective spell DC/attack bonus for a scroll
 * Uses the higher of caster's spellcasting DC or scroll's default DC
 *
 * @deprecated 5e spell scroll — Lyrian Talismans (P7.5) replace it.
 * Kept at P12.4: ZERO production callers — get_dc uses
 * checkScrollUsability instead; only the engine's "Effective Scroll DC"
 * tests pin it. Delete with the legacy scroll surface + those tests.
 */
export function getEffectiveScrollDC(
    character: Character,
    scroll: Item
): {
    spellDC: number;
    spellAttackBonus: number;
    usingCasterStats: boolean;
} {
    const props = scroll.properties as ScrollProperties;
    const scrollDC = props.scrollDC || calculateScrollDC(props.spellLevel);
    const scrollAttackBonus = props.scrollAttackBonus || calculateScrollAttackBonus(props.spellLevel);

    // If character has spellcasting, use their stats if higher
    if (character.spellSaveDC && character.spellAttackBonus) {
        const useCasterDC = character.spellSaveDC > scrollDC;
        const useCasterAttack = character.spellAttackBonus > scrollAttackBonus;

        return {
            spellDC: useCasterDC ? character.spellSaveDC : scrollDC,
            spellAttackBonus: useCasterAttack ? character.spellAttackBonus : scrollAttackBonus,
            usingCasterStats: useCasterDC && useCasterAttack
        };
    }

    // Use scroll's default stats
    return {
        spellDC: scrollDC,
        spellAttackBonus: scrollAttackBonus,
        usingCasterStats: false
    };
}

/**
 * Helper function to get ordinal suffix (1st, 2nd, 3rd, etc.)
 */
function getOrdinalSuffix(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return s[(v - 20) % 10] || s[v] || s[0];
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN TALISMANS (P7.5) — single-use consumables replacing 5e spell scrolls
// ═══════════════════════════════════════════════════════════════════════════

/** Per-field overrides when creating a talisman (they win over the catalog record). */
export interface LyrianTalismanOverrides {
    name?: string;
    abilitySlug?: string;
    /** '4 AP' text or a parsed cost; defaults to the catalog activationCost. */
    activationCost?: string | LyrianTalismanActivationCost;
    climValue?: number;
    burden?: number;
    description?: string;
}

export interface LyrianTalismanCreation {
    talisman: LyrianTalisman;
    /** Item row payload — id/createdAt/updatedAt are assigned by the caller. */
    item: Omit<Item, 'id' | 'createdAt' | 'updatedAt'>;
}

/**
 * Parse a catalog activationCost string ("4 AP", "2 RP") into
 * {resource, amount}. The rulebook is silent on talisman costs — the
 * v0.13.3 item data is the source.
 */
export function parseTalismanActivationCost(text: string): LyrianTalismanActivationCost {
    const match = /^\s*(\d+)\s*(AP|RP)\s*$/i.exec(text ?? '');
    if (!match) {
        throw new Error(`Cannot parse talisman activation cost "${text}" — expected "<amount> AP" or "<amount> RP"`);
    }
    return { resource: match[2].toUpperCase() as 'AP' | 'RP', amount: Number.parseInt(match[1], 10) };
}

/**
 * Create a Lyrian talisman (P7.5).
 * - catalogSlug: a v0.13.3 catalog item (slug/id/name) whose type is
 *   'Talisman' (v0.13.3 has exactly one: locking-seal). Overrides win.
 * - catalogSlug omitted: a fully custom talisman — name and activationCost
 *   are required; climValue/burden default to 0; catalogSlug is 'custom'.
 * Throws on unknown/non-talisman catalog entries and unparseable costs
 * (the consolidated tool turns throws into isError responses).
 */
export function createTalismanFromCatalog(
    catalogSlug?: string,
    overrides: LyrianTalismanOverrides = {}
): LyrianTalismanCreation {
    let talisman: LyrianTalisman;

    if (catalogSlug && catalogSlug.trim().length > 0) {
        const record = findLyrianItem(catalogSlug.trim());
        if (!record) {
            throw new Error(`Talisman "${catalogSlug}" not found in the Lyrian v0.13.3 item catalog`);
        }
        if (record.type.toLowerCase() !== 'talisman') {
            throw new Error(`Catalog item "${record.name}" is not a Talisman (type: ${record.type})`);
        }
        talisman = {
            id: record.id,
            catalogSlug: record.slug,
            name: overrides.name ?? record.name,
            abilitySlug: overrides.abilitySlug,
            activationCost: overrides.activationCost !== undefined
                ? (typeof overrides.activationCost === 'string'
                    ? parseTalismanActivationCost(overrides.activationCost)
                    : overrides.activationCost)
                : parseTalismanActivationCost(record.activationCost),
            climValue: overrides.climValue ?? record.cost ?? 0,
            burden: overrides.burden ?? record.burden ?? 0,
            singleUse: true,
            description: overrides.description ?? record.description
        };
    } else {
        if (!overrides.name || overrides.name.trim().length === 0) {
            throw new Error('Custom talisman requires a name (or pass catalogSlug for a catalog talisman)');
        }
        if (overrides.activationCost === undefined) {
            throw new Error('Custom talisman requires an activationCost (e.g. "4 AP")');
        }
        talisman = {
            id: randomUUID(),
            catalogSlug: 'custom',
            name: overrides.name,
            abilitySlug: overrides.abilitySlug,
            activationCost: typeof overrides.activationCost === 'string'
                ? parseTalismanActivationCost(overrides.activationCost)
                : overrides.activationCost,
            climValue: overrides.climValue ?? 0,
            burden: overrides.burden ?? 0,
            singleUse: true,
            description: overrides.description
        };
    }

    talisman = LyrianTalismanSchema.parse(talisman);

    const item: Omit<Item, 'id' | 'createdAt' | 'updatedAt'> = {
        name: talisman.name,
        description: talisman.description
            ?? `Single-use Lyrian talisman. Activation: ${talisman.activationCost.amount} ${talisman.activationCost.resource}.`,
        type: 'talisman',
        // shortcut: burden is the Lyrian carry metric (carried in the payload),
        // not 5e weight — upgrade if a Lyrian loadout engine claims item weight.
        weight: 0,
        value: talisman.climValue,
        properties: talisman
    };

    return { talisman, item };
}

/**
 * Inspect a talisman item: validate the LyrianTalisman payload.
 * The Lyrian counterpart of getScrollDetails.
 */
export function inspectTalisman(item: Item): {
    valid: boolean;
    talisman?: LyrianTalisman;
    error?: string;
} {
    if (item.type !== 'talisman') {
        return { valid: false, error: `Item "${item.name}" is not a talisman (type: ${item.type})` };
    }

    const parsed = LyrianTalismanSchema.safeParse(item.properties);
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        return {
            valid: false,
            error: `Talisman "${item.name}" has an invalid Lyrian talisman payload: `
                + `${first?.path.join('.') ?? ''} ${first?.message ?? 'unknown issue'}`.replace(/\s+/gu, ' ').trim()
        };
    }

    return { valid: true, talisman: parsed.data };
}

/** Current AP/RP pools the caller validates the talisman cost against. */
export interface TalismanActivationResources {
    /** Current AP pool (defaults to 0 when omitted). */
    ap?: number;
    /** Current RP pool (defaults to 0 when omitted). */
    rp?: number;
}

export interface TalismanActivationResult {
    success: boolean;
    consumed: boolean;
    /** Always false — talismans skip the 5e spell-slot/class-list/Arcana checks. */
    requiresCheck: boolean;
    reason: 'activated' | 'insufficient_ap' | 'insufficient_rp' | 'not_in_inventory' | 'invalid_talisman';
    talisman?: LyrianTalisman;
    activationCost?: LyrianTalismanActivationCost;
    apSpent?: number;
    rpSpent?: number;
    apRemaining?: number;
    rpRemaining?: number;
    abilitySlug?: string;
    abilityName?: string;
    message: string;
}

/**
 * Activate a single-use Lyrian talisman.
 * Validates the AP/RP activation cost against the caller's pools, executes
 * WITHOUT the 5e spell-slot/class-list/Arcana-DC machinery, and consumes the
 * talisman. All-or-nothing: an insufficient pool (or a missing talisman)
 * consumes nothing — the same rule the ability resolver applies to costs.
 * Pool deduction is REPORTED (apRemaining/rpRemaining), not stored: the
 * character sheet owns no AP/RP columns (P6.3 keeps them in combat state).
 */
export function activateTalisman(
    character: Character,
    talismanItem: Item,
    inventoryRepo: InventoryRepository,
    resources: TalismanActivationResources = {}
): TalismanActivationResult {
    const inspection = inspectTalisman(talismanItem);
    if (!inspection.valid || !inspection.talisman) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'invalid_talisman',
            message: inspection.error ?? 'Invalid talisman'
        };
    }
    const talisman = inspection.talisman;

    const inventory = inventoryRepo.getInventory(character.id);
    const hasTalisman = inventory.items.some(i => i.itemId === talismanItem.id && i.quantity > 0);
    if (!hasTalisman) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'not_in_inventory',
            talisman,
            message: `Character does not have talisman "${talisman.name}" in inventory`
        };
    }

    const cost = talisman.activationCost;
    const apPool = resources.ap ?? 0;
    const rpPool = resources.rp ?? 0;

    if (cost.resource === 'AP' && apPool < cost.amount) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'insufficient_ap',
            talisman,
            activationCost: cost,
            apRemaining: apPool,
            message: `${talisman.name} costs ${cost.amount} AP — only ${apPool} AP available. Talisman not consumed.`
        };
    }
    if (cost.resource === 'RP' && rpPool < cost.amount) {
        return {
            success: false,
            consumed: false,
            requiresCheck: false,
            reason: 'insufficient_rp',
            talisman,
            activationCost: cost,
            rpRemaining: rpPool,
            message: `${talisman.name} costs ${cost.amount} RP — only ${rpPool} RP available. Talisman not consumed.`
        };
    }

    // Consume the single-use talisman.
    inventoryRepo.removeItem(character.id, talismanItem.id, 1);

    const abilityName = talisman.abilitySlug
        ? getAbility(talisman.abilitySlug)?.ability.name
        : undefined;

    return {
        success: true,
        consumed: true,
        requiresCheck: false,
        reason: 'activated',
        talisman,
        activationCost: cost,
        apSpent: cost.resource === 'AP' ? cost.amount : 0,
        rpSpent: cost.resource === 'RP' ? cost.amount : 0,
        apRemaining: apPool - (cost.resource === 'AP' ? cost.amount : 0),
        rpRemaining: rpPool - (cost.resource === 'RP' ? cost.amount : 0),
        abilitySlug: talisman.abilitySlug,
        abilityName,
        message: `${character.name} activates ${talisman.name} (${cost.amount} ${cost.resource})`
            + (abilityName ? ` — ${abilityName} effect` : '')
            + '. Single-use talisman consumed.'
    };
}
