/**
 * Lyrian Chronicles v0.13.3 — Hierarchical Damage Types (P2.1)
 *
 * Canon: rulebook-0.13.3.md § "Damage Types" and § "True damage":
 * - Main damage types may have subtypes. Resistance/immunity to a MAIN type
 *   applies to every subtype of that type, but never the reverse.
 *   ("A character with Earth immunity is also immune to Earth(Acid) damage.
 *     However, a character with Earth(Acid) immunity is not immune to Earth
 *     damage.")
 * - True damage is not reduced by Guard, shields, temporary HP, or most
 *   damage reduction/resistance, unless the effect explicitly works on true
 *   damage.
 *
 * Engine categories: physical / magic / divine / special. The rulebook lists
 * Astra under its own heading; the engine groups astra + true under 'special'
 * because neither takes subtypes and both break the normal resistance model.
 *
 * @module schema/damage
 */

import { z } from 'zod';

// ============================================================================
// CATEGORIES
// ============================================================================

/**
 * Lyrian damage categories (rulebook groupings of the main damage types)
 */
export const LyrianDamageCategorySchema = z.enum(['physical', 'magic', 'divine', 'special']);

export type LyrianDamageCategory = z.infer<typeof LyrianDamageCategorySchema>;

// ============================================================================
// DAMAGE TYPES (main types + canonical subtypes)
// ============================================================================

/**
 * Every Lyrian Chronicles v0.13.3 damage type: 13 main types plus the
 * canonical subtypes named by the rulebook (Slashing/Piercing/Bludgeoning
 * under Physical, Acid under Earth, Necrotic under Dark).
 *
 * Pure Lyrian — unmigrated 5e names (cold, radiant, force, psychic, thunder)
 * are NOT in this enum; use {@link LEGACY_5E_DAMAGE_TYPE_SCHEMA} unions in
 * transitional schemas instead.
 */
export const LyrianDamageTypeSchema = z.enum([
    // Physical
    'physical',    // subtypes: slashing, piercing, bludgeoning
    'slashing',
    'piercing',
    'bludgeoning',
    'poison',      // "Poisonous stuff." — own main type, no subtypes
    // Magic
    'arcane',      // "Raw magical energy, unaligned but volatile."
    'fire',
    'water',
    'earth',       // subtype: acid
    'acid',
    'wind',
    'lightning',   // canon: "Lightning: Thunder."
    'frost',       // canon: "Frost: The cold."
    // Divine
    'holy',        // "Radiant energy that purges corruption."
    'dark',        // subtype: necrotic
    'necrotic',
    // Special
    'astra',       // "Unexplainable and chaotic. Only commonly done by Fiends."
    'true',        // ignores Guard, Temp HP, and damage reduction/resistance
]);

export type LyrianDamageType = z.infer<typeof LyrianDamageTypeSchema>;

/**
 * Array of Lyrian damage types (for resistances, immunities, vulnerabilities)
 */
export const LyrianDamageTypeArray = z.array(LyrianDamageTypeSchema).default([]);

// ============================================================================
// HIERARCHY LOOKUPS
// ============================================================================

/**
 * Subtype -> main damage type. Main types have no entry (no parent).
 * Canon: rulebook-0.13.3.md § "Damage Types".
 */
export const DAMAGE_TYPE_PARENT = {
    slashing: 'physical',
    piercing: 'physical',
    bludgeoning: 'physical',
    acid: 'earth',
    necrotic: 'dark',
} as const satisfies Partial<Record<LyrianDamageType, LyrianDamageType>>;

const DAMAGE_CATEGORY: Record<LyrianDamageType, LyrianDamageCategory> = {
    physical: 'physical',
    slashing: 'physical',
    piercing: 'physical',
    bludgeoning: 'physical',
    poison: 'physical',
    arcane: 'magic',
    fire: 'magic',
    water: 'magic',
    earth: 'magic',
    acid: 'magic',
    wind: 'magic',
    lightning: 'magic',
    frost: 'magic',
    holy: 'divine',
    dark: 'divine',
    necrotic: 'divine',
    astra: 'special',
    true: 'special',
};

function normalizeDamageType(value: string): string {
    return value.trim().toLowerCase();
}

/**
 * Type guard for (case-insensitive) Lyrian damage types
 */
export function isLyrianDamageType(value: string): value is LyrianDamageType {
    return LyrianDamageTypeSchema.safeParse(normalizeDamageType(value)).success;
}

/**
 * Category of a Lyrian damage type. Subtypes resolve to their main type's
 * category. Returns undefined for unknown/unmigrated names.
 */
export function getDamageCategory(type: string): LyrianDamageCategory | undefined {
    const normalized = normalizeDamageType(type);
    return isLyrianDamageType(normalized) ? DAMAGE_CATEGORY[normalized] : undefined;
}

// ============================================================================
// TRUE DAMAGE + RESISTANCE MATCHING
// ============================================================================

/**
 * Is this damage true damage? (case-insensitive)
 * True damage ignores Guard, temporary HP, and damage reduction/resistance
 * unless the effect explicitly states it works on true damage.
 */
export function isTrueDamage(type: string): boolean {
    return normalizeDamageType(type) === 'true';
}

/**
 * Does true damage bypass this resistance/immunity modifier?
 * True damage bypasses every modifier except a 'true' modifier — the only
 * resistance model it respects. Consistent with
 * {@link matchesDamageType}: `matchesDamageType('true', m) === !isBypassedByTrueDamage(m)`.
 */
export function isBypassedByTrueDamage(modifier: string): boolean {
    return normalizeDamageType(modifier) !== 'true';
}

/**
 * Does the resistance/immunity `modifier` apply to incoming damage `incoming`?
 *
 * - Exact match (case-insensitive) always applies.
 * - A modifier on a MAIN type covers every subtype of that type:
 *   `matchesDamageType('acid', 'earth') === true`,
 *   `matchesDamageType('slashing', 'physical') === true`,
 *   `matchesDamageType('necrotic', 'dark') === true`.
 * - Never the reverse: `matchesDamageType('earth', 'acid') === false`,
 *   `matchesDamageType('physical', 'slashing') === false`.
 * - True damage is only stopped by a 'true' modifier:
 *   `matchesDamageType('true', 'physical') === false`,
 *   `matchesDamageType('true', 'true') === true`.
 *
 * Unknown names (e.g. unmigrated 5e data) only ever exact-match.
 */
export function matchesDamageType(incoming: string, modifier: string): boolean {
    const inc = normalizeDamageType(incoming);
    const mod = normalizeDamageType(modifier);
    if (inc === mod) {
        return true;
    }
    if (isTrueDamage(inc)) {
        return false;
    }
    const parent = (DAMAGE_TYPE_PARENT as Record<string, string>)[inc];
    return parent !== undefined && parent === mod;
}

// ============================================================================
// LEGACY D&D 5e ALIASES (kept at P12.4 — ADR-006 clean break; base-schemas/spell/improvisation unions still parse them)
// ============================================================================

/**
 * 5e damage types with no Lyrian counterpart, kept as parse aliases so
 * unmigrated Phase 5–7 data (spell database, creature presets, improvisation
 * fixtures) keeps validating during the Lyrian migration.
 *
 * @deprecated Kept at P12.4 (ADR-006 clean break): the base-schemas/spell/improvisation
 * DamageType unions still parse these; base-schemas.test.ts pins cold/radiant/force.
 */
export const LEGACY_5E_DAMAGE_TYPE_SCHEMA = z.enum(['cold', 'radiant', 'force', 'psychic', 'thunder']);

export type Legacy5eDamageType = z.infer<typeof LEGACY_5E_DAMAGE_TYPE_SCHEMA>;

/**
 * Canonical 5e -> Lyrian mapping for migrated data.
 * cold/radiant/thunder are explicit rulebook canon ("Frost: The cold.",
 * "Holy: Radiant energy that purges corruption.", "Lightning: Thunder.").
 * force/psychic have no Lyrian counterpart; arcane is the closest magical
 * catch-all (author call — flag if canon later splits them).
 *
 * @deprecated Kept at P12.4 (ADR-006 clean break): damage.test.ts pins the 5e->Lyrian mapping entries.
 */
export const LEGACY_5E_TO_LYRIAN_DAMAGE = {
    cold: 'frost',
    radiant: 'holy',
    thunder: 'lightning',
    force: 'arcane',
    psychic: 'arcane',
} as const satisfies Record<Legacy5eDamageType, LyrianDamageType>;