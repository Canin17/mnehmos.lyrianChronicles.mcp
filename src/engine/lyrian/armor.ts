/**
 * LYRIAN CHRONICLES v0.13.3 — ARMOR, SHIELDS, MODS & MODDED PRICING (P8.5)
 *
 * Pure armor/shield loadout math, armor-mod stacking validation, and modded
 * item Clim pricing. "LLM describes, engine validates" — no database, no
 * engine state. Integrates with the P3.2 derived stats calculator:
 * `computeArmorLoadout` produces the exact equipment fields
 * `computeLyrianDerivedStats` consumes.
 *
 * Canon (rulebook-0.13.3.md):
 *
 * - § "Armor": "A person can only wear 1 armor at the same time. Shields,
 *   while listed in this section, are not considered armor and can be used
 *   at the same time as armor." Stat lines (shared with LYRIAN_ARMOR_PROFILES
 *   in derived-stats.ts, P3.2):
 *   - Light: "Increases your Guard by 1, but reduces your Initiative by 1 and
 *     your Evasion and Dodge by 2. When taking the Block action, the guard
 *     value of this is increased to 4."
 *   - Medium: +2 Guard / -2 Initiative / -4 Evasion & Dodge / Block 8.
 *   - Heavy: +3 Guard / -3 Initiative / -6 Evasion & Dodge / Block 12.
 *   - "Shields: Increase your Guard by 4 when using the Block action."
 *     (No Guard/Initiative/Evasion line.)
 *   - "Greatshields (Specialty Shield): Increases your Guard by 1, but
 *     reduces your Initiative by 1 and your Evasion and Dodge by 2. When
 *     taking the Block action, the guard value of this is increased to 8."
 * - § "Armor" (improvised use): "Using a shield or greatshield as an
 *   improvised weapon disables their benefit (but not their negatives, if
 *   any) until the start of your next turn." — modeled by the
 *   `shieldUsedAsWeapon` flag; the caller clears it at turn start.
 * - § "Proficiency": "Using an armor or shield in which you aren't
 *   proficient lowers the guard gained from it by 1 and increases the
 *   Evasion penalty by 1." — applied downstream by
 *   computeLyrianDerivedStats via `armorProficient`; the loadout only
 *   carries the flag and the raw profile values.
 * - § "Armor Modifications": "Unless otherwise stated each armor can only
 *   benefit from 1 modification." and "Outside of Armor Plates, an armor
 *   modification is added at the creation of the armor and cannot be added
 *   to an existing armor."
 * - Armor Plates item text: "Gives the armor they are attached to +1 Guard
 *   (and +2 block), but increases the Burden of it by 3... Can be used
 *   together with other armor modifications. Can be put on regular clothing,
 *   but always requires an armor proficiency to have an effect. While you
 *   can wear multiple armor plates, the effect does not stack." — the
 *   Guard/Block effect applies once however many plates are worn; each
 *   plate still adds its +3 Burden (design call: burden is per-item bulk,
 *   "the effect" names the guard/block bonus).
 * - § "Value of Modded Items": "When pricing items there are three factors:
 *   Base Item Cost, Mod Cost (250c per 10cp, or 25c per 1cp), Material
 *   Cost." Worked examples verified by the tests:
 *   - Medium Armor (1000c) + Tamahagane Ingot (1050c) + Sunfire Infusion
 *     80cp (2000c) + 4000 Salachar units (2000c) + Berserker 10cp (250c)
 *     = 6300c.
 *   - Set of Missiles (500c) + Dark Iron Ingot (550c) + Alloying 15cp
 *     (375c) + Featherflight 35cp (875c) + Momentum 25cp (625c) = 2925c.
 *   - "For modded alchemy items, the value of a mod is divided by 3.
 *     Meaning a 10 point alchemy modification is only valued at 83c on an
 *     individual potion." → floor(10 × 25 / 3) = 83. (Per-mod division is
 *     indistinguishable from total division in the only canon example;
 *     the scalar `craftingPoints` input follows the task formula.)
 * - § "Burden values": "Light armor: 1 Medium armor: 2 Heavy armor: 3
 *   Shield: 1 Greatshield: 2" — and "A character can carry items up to a
 *   burden value of 10. If your burden goes over your limit, you become
 *   Rooted." The loadout totals carried burden for that comparison.
 */

import {
  LYRIAN_ARMOR_PROFILES,
  type LyrianArmorType,
  type LyrianDerivedStatsInput,
} from './derived-stats.js';

// ---------------------------------------------------------------------------
// Canon constants (rulebook-0.13.3.md)
// ---------------------------------------------------------------------------

/**
 * Carried burden per armor/shield type (§ "Burden values"). Kept separate
 * from LYRIAN_ARMOR_PROFILES (P3.2, derived-stats.ts) so that table stays
 * stat-only; getLyrianArmorProfile merges the two into the full canon
 * profile.
 */
export const LYRIAN_ARMOR_BURDEN: Record<LyrianArmorType, number> = {
  light: 1,
  medium: 2,
  heavy: 3,
  shield: 1,
  greatshield: 2,
};

/** "Unless otherwise stated each armor can only benefit from 1 modification." */
export const MAX_ARMOR_MODS = 1;

/** Armor Plates: "+1 Guard (and +2 block), but increases the Burden of it by 3." */
export const ARMOR_PLATES_GUARD_BONUS = 1;
export const ARMOR_PLATES_BLOCK_BONUS = 2;
export const ARMOR_PLATES_BURDEN = 3;

/** "Mod Cost (250c per 10cp, or 25c per 1cp)" — Clim per crafting point. */
export const MOD_COST_PER_POINT = 25;

/** "For modded alchemy items, the value of a mod is divided by 3." */
export const ALCHEMY_MOD_DIVISOR = 3;

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

/** Full canon armor/shield profile: the P3.2 stat line + carried burden. */
export interface LyrianArmorProfile {
  guard: number;
  initiativePenalty: number;
  evasionPenalty: number;
  blockValue: number;
  burden: number;
}

/** LYRIAN_ARMOR_PROFILES entry merged with its § "Burden values" burden. */
export function getLyrianArmorProfile(type: LyrianArmorType): LyrianArmorProfile {
  return { ...LYRIAN_ARMOR_PROFILES[type], burden: LYRIAN_ARMOR_BURDEN[type] };
}

// ---------------------------------------------------------------------------
// Armor loadout
// ---------------------------------------------------------------------------

/** Wearable armor (shields/greatshields are off-hand, "not considered armor"). */
export type LyrianWearableArmorType = Exclude<LyrianArmorType, 'shield' | 'greatshield'>;

export interface LyrianArmorLoadoutInput {
  /** At most 1 armor — "A person can only wear 1 armor at the same time." */
  armor?: LyrianWearableArmorType;
  /** Shields "can be used at the same time as armor". */
  shield?: 'shield' | 'greatshield';
  /** Proficiency in the worn armor/shield. Default true. */
  proficient?: boolean;
  /**
   * "Using a shield or greatshield as an improvised weapon disables their
   * benefit (but not their negatives, if any) until the start of your next
   * turn." The caller clears this flag at turn start.
   */
  shieldUsedAsWeapon?: boolean;
  /** Armor Plates worn; default 0. */
  armorPlates?: number;
}

/**
 * The exact computeLyrianDerivedStats equipment fields computeArmorLoadout
 * produces (typed as a Pick so drift fails the build).
 */
export type LyrianArmorLoadoutEquipment = Pick<
  LyrianDerivedStatsInput,
  | 'equipmentGuard'
  | 'armorEvasionPenalty'
  | 'armorInitPenalty'
  | 'armorBlockValue'
  | 'shieldBlockBonus'
  | 'armorProficient'
>;

export interface LyrianArmorLoadout extends LyrianArmorLoadoutEquipment {
  /**
   * Total carried Burden of the loadout (§ "Burden values" + armor plates).
   * Compare against the Burden Limit (10, or 5 while starving): "If your
   * burden goes over your limit, you become Rooted."
   */
  burden: number;
}

/**
 * Resolve a worn loadout into derived-stats equipment inputs. Greatshield
 * contributions follow the P3.2 mapping (Guard/Initiative/Evasion penalties
 * and Block land in the armor fields; a plain shield's +4 Block lands in
 * shieldBlockBonus). Unproficient penalties are NOT applied here —
 * computeLyrianDerivedStats applies them from the carried flag.
 */
export function computeArmorLoadout(
  input: LyrianArmorLoadoutInput = {},
): LyrianArmorLoadout {
  const proficient = input.proficient ?? true;
  const plates = Math.max(0, input.armorPlates ?? 0);
  const shieldBenefitActive = !input.shieldUsedAsWeapon;

  let equipmentGuard = 0;
  let armorEvasionPenalty = 0;
  let armorInitPenalty = 0;
  let armorBlockValue = 0;
  let shieldBlockBonus = 0;
  let burden = 0;

  if (input.armor) {
    const profile = getLyrianArmorProfile(input.armor);
    equipmentGuard += profile.guard;
    armorInitPenalty += profile.initiativePenalty;
    armorEvasionPenalty += profile.evasionPenalty;
    armorBlockValue += profile.blockValue;
    burden += profile.burden;
  }

  if (input.shield) {
    const profile = getLyrianArmorProfile(input.shield);
    burden += profile.burden;
    if (input.shield === 'shield') {
      // "Increase your Guard by 4 when using the Block action" — the only
      // shield line; no negatives exist to keep when used as a weapon.
      if (shieldBenefitActive) {
        shieldBlockBonus += profile.blockValue;
      }
    } else {
      // Greatshield negatives ("but not their negatives, if any") always
      // apply; Guard +1 and Block 8 are the benefits the flag disables.
      armorInitPenalty += profile.initiativePenalty;
      armorEvasionPenalty += profile.evasionPenalty;
      if (shieldBenefitActive) {
        equipmentGuard += profile.guard;
        armorBlockValue += profile.blockValue;
      }
    }
  }

  // Armor Plates: "+1 Guard (and +2 block), but increases the Burden of it
  // by 3". "While you can wear multiple armor plates, the effect does not
  // stack" — guard/block apply once; each plate still adds burden. "Can be
  // put on regular clothing, but always requires an armor proficiency to
  // have an effect."
  if (plates > 0) {
    burden += plates * ARMOR_PLATES_BURDEN;
    if (proficient) {
      equipmentGuard += ARMOR_PLATES_GUARD_BONUS;
      armorBlockValue += ARMOR_PLATES_BLOCK_BONUS;
    }
  }

  return {
    equipmentGuard,
    armorEvasionPenalty,
    armorInitPenalty,
    armorBlockValue,
    shieldBlockBonus,
    armorProficient: proficient,
    burden,
  };
}

// ---------------------------------------------------------------------------
// Armor mod stacking
// ---------------------------------------------------------------------------

/**
 * One armor modification. `armorPlates` marks the exception to the
 * 1-modification limit ("Can be used together with other armor
 * modifications", and multiple plates are wearable).
 */
export interface LyrianArmorMod {
  name: string;
  /** Crafting points the mod adds (for modded pricing); default 0. */
  points?: number;
  armorPlates?: boolean;
}

export interface LyrianArmorModError {
  mod: string;
  /** Index in the input mods array. */
  index: number;
  message: string;
}

export interface LyrianArmorModValidation {
  valid: boolean;
  errors: LyrianArmorModError[];
}

/**
 * "Unless otherwise stated each armor can only benefit from 1 modification."
 * Armor Plates are the stated exception and never count toward the limit.
 * (Creation-time rule — "an armor modification is added at the creation of
 * the armor and cannot be added to an existing armor" — is the crafting
 * flow's concern, not stacking validation.)
 */
export function validateArmorModStacking(
  mods: readonly LyrianArmorMod[],
): LyrianArmorModValidation {
  const errors: LyrianArmorModError[] = [];
  let modCount = 0;
  mods.forEach((mod, index) => {
    if (mod.armorPlates) return;
    modCount += 1;
    if (modCount > MAX_ARMOR_MODS) {
      errors.push({
        mod: mod.name,
        index,
        message: `"${mod.name}" rejected: an armor can only benefit from ${MAX_ARMOR_MODS} modification (Armor Plates excepted).`,
      });
    }
  });
  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Modded item pricing
// ---------------------------------------------------------------------------

export interface LyrianModdedItemPriceInput {
  /** Base Item Cost in Clim (e.g. Medium Armor 1000c). */
  baseCost: number;
  /** Total mod/alloy crafting points; 25 Clim per point. */
  craftingPoints: number;
  /** Material Cost in Clim (e.g. Tamahagane Ingot 1050c). Default 0. */
  materialCost?: number;
  /**
   * "For modded alchemy items, the value of a mod is divided by 3."
   * Rounded down per the general rules ("always round down").
   */
  alchemy?: boolean;
}

/**
 * § "Value of Modded Items": Base Item Cost + Mod Cost + Material Cost,
 * where Mod Cost is 25 Clim per crafting point (÷3, rounded down, for
 * alchemy items). Verified against both rulebook worked examples (6300c
 * Medium Armor, 2925c Set of Missiles) in the tests.
 */
export function calculateModdedItemPrice(input: LyrianModdedItemPriceInput): number {
  const modCost = input.alchemy
    ? Math.floor((input.craftingPoints * MOD_COST_PER_POINT) / ALCHEMY_MOD_DIVISOR)
    : input.craftingPoints * MOD_COST_PER_POINT;
  return input.baseCost + modCost + (input.materialCost ?? 0);
}

// ---------------------------------------------------------------------------
// Inventory item → armor loadout resolution
// ---------------------------------------------------------------------------

export type ClassifiedLyrianArmorItem =
  | { kind: 'armor'; armorType: LyrianWearableArmorType }
  | { kind: 'shield'; armorType: 'shield' | 'greatshield' }
  | { kind: 'plates' };

const WEARABLE_ARMOR_TYPES = new Set<string>(['light', 'medium', 'heavy']);

/**
 * Identify whether an inventory item corresponds to a canon Lyrian armor,
 * shield, greatshield, or Armor Plates entry. Prefers explicit
 * `properties.armorType` / `properties.armor`, then falls back to catalog name
 * patterns so pre-existing materialized rows work without re-seeding.
 */
export function classifyLyrianArmorItem(item: {
  name?: string;
  type?: string;
  properties?: Record<string, unknown>;
}): ClassifiedLyrianArmorItem | null {
  const props = item.properties ?? {};
  const explicit = typeof props.armorType === 'string'
    ? props.armorType.trim().toLowerCase()
    : typeof props.armor === 'string'
      ? props.armor.trim().toLowerCase()
      : '';

  if (WEARABLE_ARMOR_TYPES.has(explicit)) {
    return { kind: 'armor', armorType: explicit as LyrianWearableArmorType };
  }
  if (explicit === 'shield' || explicit === 'greatshield') {
    return { kind: 'shield', armorType: explicit };
  }
  if (explicit === 'armor_plates' || explicit === 'plates') {
    return { kind: 'plates' };
  }

  // Only treat armor-typed items (or callers omitting type) by name so
  // consumables like "Shielding Potion" never match. The broad shield
  // pattern also catches "treated as a shield" items such as the Photon
  // Shield (H2-13 — engine-typed armor since the fix; pre-fix rows keep
  // working through the stamped properties.armorType regardless of type).
  if (item.type && item.type !== 'armor') return null;

  const name = (item.name ?? '').trim();
  if (/^armor plates$/iu.test(name)) return { kind: 'plates' };
  if (/^shield\s*\(\s*great\s*\)$|\bgreatshield\b/iu.test(name)) {
    return { kind: 'shield', armorType: 'greatshield' };
  }
  if (/\bshield\b/iu.test(name)) {
    return { kind: 'shield', armorType: 'shield' };
  }
  if (/^armor\s*\(\s*light\s*\)$|\blight\s+armor\b/iu.test(name)) {
    return { kind: 'armor', armorType: 'light' };
  }
  if (/^armor\s*\(\s*medium\s*\)$|\bmedium\s+armor\b/iu.test(name)) {
    return { kind: 'armor', armorType: 'medium' };
  }
  if (/^armor\s*\(\s*heavy\s*\)$|\bheavy\s+armor\b/iu.test(name)) {
    return { kind: 'armor', armorType: 'heavy' };
  }
  return null;
}

/**
 * AF-07: does a persisted armor-proficiency entry name a worn category?
 * Entries are free-form GM/LLM strings ("medium", "shields", "Light Armor"),
 * so match case-insensitively after stripping everything outside a-z0-9: an
 * entry covers the category when it equals it, is its plural ("shields"), or
 * carries a qualifier ("light armor").
 */
function armorProficiencyCovers(
  armorProficiencies: readonly string[],
  category: LyrianArmorType,
): boolean {
  return armorProficiencies
    .map(entry => entry.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
    .some(entry => entry.startsWith(category));
}

/**
 * Derive computeLyrianDerivedStats equipment fields from a character's
 * currently equipped inventory entries via computeArmorLoadout.
 *
 * `armorProficiencies` is the character's persisted armor-proficiency list
 * (AF-07). When omitted — or empty, the legacy/NPC fixture default — the
 * character stays proficient and the loadout matches the pre-AF-07 behavior;
 * a non-empty list that does not name a worn category makes the character
 * unproficient in it (guard -1 / Evasion penalty +1 downstream).
 */
export function extractEquippedArmorLoadout(
  items: ReadonlyArray<{
    equipped: boolean;
    quantity?: number;
    item: {
      name?: string;
      type?: string;
      properties?: Record<string, unknown>;
    };
  }>,
  armorProficiencies?: string[],
): LyrianArmorLoadout {
  let armor: LyrianWearableArmorType | undefined;
  let shield: 'shield' | 'greatshield' | undefined;
  let armorPlates = 0;

  for (const entry of items) {
    if (!entry.equipped) continue;
    const classified = classifyLyrianArmorItem(entry.item);
    if (!classified) continue;
    if (classified.kind === 'armor' && !armor) {
      armor = classified.armorType;
    } else if (classified.kind === 'shield' && !shield) {
      shield = classified.armorType;
    } else if (classified.kind === 'plates') {
      armorPlates += Math.max(1, entry.quantity ?? 1);
    }
  }

  // AF-07: consult the persisted armor proficiencies for the worn pieces.
  const wornCategories: LyrianArmorType[] = [
    ...(armor ? [armor] : []),
    ...(shield ? [shield] : []),
  ];
  const proficient =
    armorProficiencies === undefined || armorProficiencies.length === 0
      ? true
      : wornCategories.every(category => armorProficiencyCovers(armorProficiencies, category));

  return computeArmorLoadout({ armor, shield, armorPlates, proficient });
}
