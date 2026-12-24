/**
 * Consolidated Scroll Management Tool
 *
 * Replaces 6 individual scroll tools with a single action-based tool:
 * - use_spell_scroll -> action: 'use'
 * - create_spell_scroll -> action: 'create'
 * - identify_scroll -> action: 'identify'
 * - get_scroll_use_dc -> action: 'get_dc'
 * - get_scroll_details -> action: 'get'
 * - check_scroll_usability -> action: 'check'
 *
 * P7.5 — Lyrian Talismans & single-use consumables replace the 5e spell
 * scrolls: create_talisman / inspect_talisman / activate_talisman wire the
 * P7.5 engine (engine/magic/scroll.ts). The legacy 5e actions above stay as
 * the transitional fallback — kept at P12.4: pre-P7.5 scroll data and the 5e actions above still route through it.
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import type { SessionContext } from '../types.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import {
    useSpellScroll,
    createSpellScroll,
    getScrollDetails,
    checkScrollUsability,
    rollArcanaCheck,
    createTalismanFromCatalog,
    inspectTalisman,
    activateTalisman,
} from '../../engine/magic/scroll.js';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS & ENUMS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'use', 'create', 'identify', 'get_dc', 'get', 'check',
    'create_talisman', 'inspect_talisman', 'activate_talisman'
] as const;
type ScrollAction = typeof ACTIONS[number];

const SpellcastingClassEnum = z.enum([
    'bard', 'cleric', 'druid', 'paladin', 'ranger',
    'sorcerer', 'warlock', 'wizard', 'artificer'
]);

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        characterRepo: new CharacterRepository(db),
        itemRepo: new ItemRepository(db),
        inventoryRepo: new InventoryRepository(db),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const UseSchema = z.object({
    action: z.literal('use'),
    characterId: z.string().describe('Character using the scroll'),
    scrollItemId: z.string().describe('Item ID of the scroll'),
    targetId: z.string().optional().describe('Target character ID'),
    targetPoint: z.object({
        x: z.number(),
        y: z.number()
    }).optional().describe('Target point for area spells')
});

const CreateSchema = z.object({
    action: z.literal('create'),
    spellName: z.string().min(1).describe('Name of the spell on the scroll'),
    spellLevel: z.number().int().min(0).max(9).describe('Spell level (0-9)'),
    scrollDC: z.number().int().min(10).optional().describe('Spell save DC (default: 13 + spell level)'),
    scrollAttackBonus: z.number().int().optional().describe('Spell attack bonus (default: 5 + spell level)'),
    spellClass: SpellcastingClassEnum.optional().describe('Class list the spell is on'),
    value: z.number().int().min(0).optional().describe('Gold value'),
    description: z.string().optional().describe('Custom description')
});

const IdentifySchema = z.object({
    action: z.literal('identify'),
    characterId: z.string().describe('Character attempting identification'),
    scrollItemId: z.string().describe('Item ID of the scroll'),
    useIdentifySpell: z.boolean().default(false).describe('Use Identify spell (auto-success)')
});

const GetDCSchema = z.object({
    action: z.literal('get_dc'),
    characterId: z.string().describe('Character who would use the scroll'),
    scrollItemId: z.string().describe('Item ID of the scroll')
});

const GetSchema = z.object({
    action: z.literal('get'),
    scrollItemId: z.string().describe('Item ID of the scroll')
});

const CheckSchema = z.object({
    action: z.literal('check'),
    characterId: z.string().describe('Character to check'),
    scrollItemId: z.string().describe('Item ID of the scroll')
});

// ───────────────────────────────────────────────────────────────────────────
// LYRIAN TALISMAN ACTIONS (P7.5)
// ───────────────────────────────────────────────────────────────────────────

const CreateTalismanSchema = z.object({
    action: z.literal('create_talisman'),
    catalogSlug: z.string().optional()
        .describe("Catalog item slug/id/name (e.g. 'locking-seal'); omit for a custom talisman"),
    name: z.string().min(1).optional()
        .describe('Custom talisman name (required without catalogSlug)'),
    abilitySlug: z.string().optional()
        .describe('Ability the talisman activates (custom talismans)'),
    activationCost: z.string().optional()
        .describe('Activation cost text, e.g. "4 AP" (defaults to the catalog value)'),
    climValue: z.number().int().min(0).optional().describe('Clim price (defaults to the catalog cost)'),
    burden: z.number().int().min(0).optional().describe('Lyrian burden value (defaults to the catalog burden)'),
    description: z.string().optional().describe('Custom description')
});

const InspectTalismanSchema = z.object({
    action: z.literal('inspect_talisman'),
    talismanItemId: z.string().describe('Item ID of the talisman')
});

const ActivateTalismanSchema = z.object({
    action: z.literal('activate_talisman'),
    characterId: z.string().describe('Character activating the talisman'),
    talismanItemId: z.string().describe('Item ID of the talisman'),
    ap: z.number().int().min(0).optional().describe('Current AP pool (validated against the talisman cost)'),
    rp: z.number().int().min(0).optional().describe('Current RP pool (validated against the talisman cost)')
});

// ═══════════════════════════════════════════════════════════════════════════
// ACTION HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

async function handleUse(args: z.infer<typeof UseSchema>): Promise<object> {
    const { characterRepo, itemRepo, inventoryRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const scroll = itemRepo.findById(args.scrollItemId);
    if (!scroll) {
        return { error: true, message: `Scroll item ${args.scrollItemId} not found` };
    }

    const result = useSpellScroll(character, scroll, inventoryRepo);

    return {
        success: result.success,
        consumed: result.consumed,
        requiresCheck: result.requiresCheck,
        checkRoll: result.checkRoll,
        checkTotal: result.checkTotal,
        checkDC: result.checkDC,
        checkPassed: result.checkPassed,
        reason: result.reason,
        message: result.message,
        spellName: scroll.properties?.spellName
    };
}

async function handleCreate(args: z.infer<typeof CreateSchema>): Promise<object> {
    const { itemRepo } = ensureDb();

    const scrollData = createSpellScroll(
        args.spellName,
        args.spellLevel,
        args.spellClass,
        args.scrollDC,
        args.scrollAttackBonus,
        args.value,
        args.description
    );

    const now = new Date().toISOString();
    const scroll = {
        ...scrollData,
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
    };

    itemRepo.create(scroll);

    return {
        success: true,
        scrollId: scroll.id,
        name: scroll.name,
        spellName: args.spellName,
        spellLevel: args.spellLevel,
        spellClass: args.spellClass || 'universal',
        scrollDC: scroll.properties?.scrollDC,
        scrollAttackBonus: scroll.properties?.scrollAttackBonus,
        value: scroll.value,
        rarity: scroll.properties?.rarity || 'common',
        message: `Created scroll of ${args.spellName} (Level ${args.spellLevel})`
    };
}

async function handleIdentify(args: z.infer<typeof IdentifySchema>): Promise<object> {
    const { characterRepo, itemRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const scroll = itemRepo.findById(args.scrollItemId);
    if (!scroll) {
        return { error: true, message: `Scroll item ${args.scrollItemId} not found` };
    }

    if (scroll.type !== 'scroll') {
        return { error: true, message: `Item "${scroll.name}" is not a scroll` };
    }

    const scrollDetails = getScrollDetails(scroll);
    if (!scrollDetails.valid) {
        return { error: true, message: scrollDetails.error || 'Invalid scroll' };
    }

    // If using Identify spell, automatic success
    if (args.useIdentifySpell) {
        return {
            success: true,
            method: 'identify_spell',
            spellName: scrollDetails.spellName,
            spellLevel: scrollDetails.spellLevel,
            spellClass: scrollDetails.spellClass || 'universal',
            rarity: scrollDetails.rarity,
            scrollDC: scrollDetails.scrollDC,
            scrollAttackBonus: scrollDetails.scrollAttackBonus,
            message: `Identify spell reveals: ${scrollDetails.spellName} (Level ${scrollDetails.spellLevel})`
        };
    }

    // Otherwise, roll Arcana check
    const checkDC = 10 + scrollDetails.spellLevel!;
    const arcanaCheck = rollArcanaCheck(character);
    const success = arcanaCheck.total >= checkDC;

    if (success) {
        return {
            success: true,
            method: 'arcana_check',
            roll: arcanaCheck.roll,
            modifier: arcanaCheck.modifier,
            total: arcanaCheck.total,
            dc: checkDC,
            spellName: scrollDetails.spellName,
            spellLevel: scrollDetails.spellLevel,
            spellClass: scrollDetails.spellClass || 'universal',
            rarity: scrollDetails.rarity,
            scrollDC: scrollDetails.scrollDC,
            scrollAttackBonus: scrollDetails.scrollAttackBonus,
            message: `Arcana check succeeded (${arcanaCheck.total} vs DC ${checkDC}): ${scrollDetails.spellName}`
        };
    }

    return {
        success: false,
        method: 'arcana_check',
        roll: arcanaCheck.roll,
        modifier: arcanaCheck.modifier,
        total: arcanaCheck.total,
        dc: checkDC,
        message: `Arcana check failed (${arcanaCheck.total} vs DC ${checkDC}). The magical writing remains indecipherable.`
    };
}

async function handleGetDC(args: z.infer<typeof GetDCSchema>): Promise<object> {
    const { characterRepo, itemRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const scroll = itemRepo.findById(args.scrollItemId);
    if (!scroll) {
        return { error: true, message: `Scroll item ${args.scrollItemId} not found` };
    }

    const usability = checkScrollUsability(character, scroll);

    return {
        scrollName: scroll.name,
        canUse: usability.canUse,
        requiresCheck: usability.requiresCheck,
        checkDC: usability.checkDC,
        reason: usability.message,
        message: usability.requiresCheck
            ? `Arcana check DC ${usability.checkDC} required to use ${scroll.name}`
            : usability.canUse
                ? `${scroll.name} can be used without a check`
                : usability.message
    };
}

async function handleGet(args: z.infer<typeof GetSchema>): Promise<object> {
    const { itemRepo } = ensureDb();

    const scroll = itemRepo.findById(args.scrollItemId);
    if (!scroll) {
        return { error: true, message: `Scroll item ${args.scrollItemId} not found` };
    }

    const details = getScrollDetails(scroll);
    if (!details.valid) {
        return { error: true, message: details.error || 'Invalid scroll' };
    }

    return {
        id: scroll.id,
        name: scroll.name,
        description: scroll.description,
        spellName: details.spellName,
        spellLevel: details.spellLevel,
        spellClass: details.spellClass || 'universal',
        rarity: details.rarity,
        scrollDC: details.scrollDC,
        scrollAttackBonus: details.scrollAttackBonus,
        value: scroll.value,
        weight: scroll.weight,
        message: `${scroll.name}: ${details.spellName} (Level ${details.spellLevel})`
    };
}

async function handleCheck(args: z.infer<typeof CheckSchema>): Promise<object> {
    const { characterRepo, itemRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const scroll = itemRepo.findById(args.scrollItemId);
    if (!scroll) {
        return { error: true, message: `Scroll item ${args.scrollItemId} not found` };
    }

    const usability = checkScrollUsability(character, scroll);

    return {
        characterName: character.name,
        scrollName: scroll.name,
        canUse: usability.canUse,
        requiresCheck: usability.requiresCheck,
        checkDC: usability.checkDC,
        reason: usability.message,
        message: !usability.canUse
            ? `${character.name} cannot use ${scroll.name}: ${usability.message}`
            : !usability.requiresCheck
                ? `${character.name} can use ${scroll.name} without a check (spell on class list)`
                : `${character.name} needs Arcana DC ${usability.checkDC} to use ${scroll.name}`
    };
}

// ───────────────────────────────────────────────────────────────────────────
// LYRIAN TALISMAN HANDLERS (P7.5)
// ───────────────────────────────────────────────────────────────────────────

async function handleCreateTalisman(args: z.infer<typeof CreateTalismanSchema>): Promise<object> {
    const { itemRepo } = ensureDb();

    // Throws (unknown/non-talisman catalog entry, unparseable cost, missing
    // custom fields) → router formatMcpError → isError → unit-of-work rollback.
    const creation = createTalismanFromCatalog(args.catalogSlug, {
        name: args.name,
        abilitySlug: args.abilitySlug,
        activationCost: args.activationCost,
        climValue: args.climValue,
        burden: args.burden,
        description: args.description
    });

    const now = new Date().toISOString();
    const item = {
        ...creation.item,
        id: randomUUID(),
        createdAt: now,
        updatedAt: now
    };
    itemRepo.create(item);

    const cost = creation.talisman.activationCost;
    return {
        success: true,
        itemId: item.id,
        talismanId: creation.talisman.id,
        name: creation.talisman.name,
        catalogSlug: creation.talisman.catalogSlug,
        abilitySlug: creation.talisman.abilitySlug,
        activationCost: cost,
        climValue: creation.talisman.climValue,
        burden: creation.talisman.burden,
        singleUse: true,
        message: `Created Lyrian talisman "${creation.talisman.name}" (${cost.amount} ${cost.resource} to activate)`
    };
}

async function handleInspectTalisman(args: z.infer<typeof InspectTalismanSchema>): Promise<object> {
    const { itemRepo } = ensureDb();

    const item = itemRepo.findById(args.talismanItemId);
    if (!item) {
        return { error: true, message: `Talisman item ${args.talismanItemId} not found` };
    }

    const inspection = inspectTalisman(item);
    if (!inspection.valid || !inspection.talisman) {
        return { error: true, message: inspection.error ?? 'Invalid talisman' };
    }

    const t = inspection.talisman;
    return {
        success: true,
        id: t.id,
        itemId: item.id,
        catalogSlug: t.catalogSlug,
        name: t.name,
        abilitySlug: t.abilitySlug,
        activationCost: t.activationCost,
        climValue: t.climValue,
        burden: t.burden,
        singleUse: t.singleUse,
        description: t.description,
        value: item.value,
        message: `${t.name}: activate for ${t.activationCost.amount} ${t.activationCost.resource}`
            + (t.abilitySlug ? `, triggers ${t.abilitySlug}` : '')
            + ' (single-use)'
    };
}

async function handleActivateTalisman(args: z.infer<typeof ActivateTalismanSchema>): Promise<object> {
    const { characterRepo, itemRepo, inventoryRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const item = itemRepo.findById(args.talismanItemId);
    if (!item) {
        return { error: true, message: `Talisman item ${args.talismanItemId} not found` };
    }

    const result = activateTalisman(character, item, inventoryRepo, {
        ap: args.ap,
        rp: args.rp
    });

    return {
        success: result.success,
        consumed: result.consumed,
        requiresCheck: result.requiresCheck,
        reason: result.reason,
        talismanName: result.talisman?.name,
        activationCost: result.activationCost,
        apSpent: result.apSpent,
        rpSpent: result.rpSpent,
        apRemaining: result.apRemaining,
        rpRemaining: result.rpRemaining,
        abilitySlug: result.talisman?.abilitySlug,
        abilityName: result.abilityName,
        characterName: character.name,
        message: result.message
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION ROUTER
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<ScrollAction, ActionDefinition> = {
    use: {
        schema: UseSchema,
        handler: handleUse,
        aliases: ['cast', 'activate'],
        description: 'Use a spell scroll (consumes scroll)'
    },
    create: {
        schema: CreateSchema,
        handler: handleCreate,
        aliases: ['new', 'make', 'craft'],
        description: 'Create a spell scroll item (DM tool)'
    },
    identify: {
        schema: IdentifySchema,
        handler: handleIdentify,
        aliases: ['id', 'read'],
        description: 'Identify scroll via Arcana or Identify spell'
    },
    get_dc: {
        schema: GetDCSchema,
        handler: handleGetDC,
        aliases: ['dc'],
        description: 'Get DC required to use a scroll'
    },
    get: {
        schema: GetSchema,
        handler: handleGet,
        aliases: ['details', 'info'],
        description: 'Get scroll details'
    },
    check: {
        schema: CheckSchema,
        handler: handleCheck,
        aliases: ['usability', 'can_use'],
        description: 'Check if character can use scroll'
    },
    create_talisman: {
        schema: CreateTalismanSchema,
        handler: handleCreateTalisman,
        aliases: ['new_talisman', 'craft_talisman'],
        description: 'Create a Lyrian talisman (catalog or custom) — single-use consumable'
    },
    inspect_talisman: {
        schema: InspectTalismanSchema,
        handler: handleInspectTalisman,
        aliases: ['examine_talisman'],
        description: 'Inspect a Lyrian talisman (activation cost, burden, ability)'
    },
    activate_talisman: {
        schema: ActivateTalismanSchema,
        handler: handleActivateTalisman,
        aliases: ['use_talisman'],
        description: 'Activate a Lyrian talisman (AP/RP cost, single-use consumption)'
    }
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

// ═══════════════════════════════════════════════════════════════════════════
// TOOL DEFINITION & HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export const ScrollManageTool = {
    name: 'scroll_manage',
    description: `Manage Lyrian Talismans (Lyrian Chronicles v0.13.3 — P7.5 single-use consumables) and legacy 5e spell scrolls (kept for legacy 5e content).

🧿 LYRIAN TALISMANS (P7.5 — replace 5e spell scrolls):
1. create_talisman - catalog talisman (e.g. locking-seal) or custom (name + activationCost)
2. inspect_talisman - activation cost (AP/RP), burden, Clim value, ability
3. activate_talisman - pay the AP/RP activation cost, talisman is CONSUMED (single-use)
No Arcana checks, no spell slots, no class lists — cost validation only.

📜 5e SCROLL WORKFLOW (legacy 5e support):
1. create - DM creates scroll item (spell, level, DC, attack bonus)
2. identify - Character identifies via Arcana check or Identify spell
3. check - Check if character can use (spell on class list?)
4. use - Cast from scroll (consumed on use)

🎲 5E SCROLL USAGE RULES (legacy):
- Spell on your class list: Auto-success, scroll consumed
- Spell NOT on list: Arcana check DC 10 + spell level
- Failed check: Scroll wasted!

📊 5E SCROLL STATS BY LEVEL (legacy):
Level 0-1: DC 13, +5 attack | Level 2-3: DC 13-15, +5-7
Level 4-5: DC 15-17, +7-9 | Level 6+: DC 17+, +9+

Actions: use, create, identify, get_dc, get, check, create_talisman, inspect_talisman, activate_talisman
Aliases: cast→use, craft→create, id→identify, craft_talisman→create_talisman, use_talisman→activate_talisman`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe('Action: use, create, identify, get_dc, get, check, create_talisman, inspect_talisman, activate_talisman'),
        characterId: z.string().optional().describe('Character ID (for use, identify, get_dc, check, activate_talisman)'),
        scrollItemId: z.string().optional().describe('Scroll item ID'),
        spellName: z.string().optional().describe('Spell name (for create)'),
        spellLevel: z.number().optional().describe('Spell level 0-9 (for create)'),
        scrollDC: z.number().optional(),
        scrollAttackBonus: z.number().optional(),
        spellClass: SpellcastingClassEnum.optional(),
        value: z.number().optional(),
        description: z.string().optional(),
        useIdentifySpell: z.boolean().optional(),
        targetId: z.string().optional(),
        targetPoint: z.object({ x: z.number(), y: z.number() }).optional(),
        // Lyrian talisman fields (P7.5)
        name: z.string().optional().describe('Talisman name (custom talismans, for create_talisman)'),
        catalogSlug: z.string().optional().describe('Catalog item slug for create_talisman (e.g. locking-seal)'),
        abilitySlug: z.string().optional().describe('Ability the talisman activates (custom talismans)'),
        activationCost: z.string().optional().describe('Talisman activation cost text, e.g. "4 AP"'),
        climValue: z.number().optional().describe('Talisman Clim price (custom talismans)'),
        burden: z.number().optional().describe('Talisman burden value (custom talismans)'),
        talismanItemId: z.string().optional().describe('Talisman item ID (for inspect_talisman, activate_talisman)'),
        ap: z.number().optional().describe('Current AP pool (for activate_talisman cost validation)'),
        rp: z.number().optional().describe('Current RP pool (for activate_talisman cost validation)')
    })
};

export async function handleScrollManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    return router(args as Record<string, unknown>);
}
