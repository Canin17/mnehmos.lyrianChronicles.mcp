import { z } from 'zod';

// Zod v4 schemas for the Lyrian Chronicles runtime catalog ingested from
// "raw/Website Data/RPG v0.13.3/*.json" into config/lyrian-v0.13.3-runtime.json.
// Field shapes mirror the real API payloads; derived fields (slug, categories,
// flags, parsed costs) are produced by the sync step.

export const LyrianProvenanceSchema = z.object({
    provider: z.literal('AngelsSword'),
    rulesVersion: z.string(),
    packHash: z.string(),
    sourceFetchedAt: z.string(),
    generatedAt: z.string(),
    warnings: z.array(z.string()).default([]),
}).strict();

// Structured stat bonuses: a fixed { stat, bonus } list, or a choice descriptor.
export const LyrianStatBonusSchema = z.object({
    stat: z.string(),
    bonus: z.number().int(),
}).strict();

export const LyrianStatBonusChoiceSchema = z.object({
    count: z.number().int().min(0),
    options: z.array(z.string()).optional(),
}).strict();

export const LyrianStatBonusesSchema = z.union([
    z.array(LyrianStatBonusSchema),
    LyrianStatBonusChoiceSchema,
]);

export const LyrianPrimaryRaceSchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    attributesText: z.string(),
    statBonuses: LyrianStatBonusesSchema,
    proficienciesText: z.string(),
    proficiencies: z.array(z.string()),
    size: z.string(),
    lifespan: z.string(),
    clans: z.array(z.string()).optional(),
    imageSmUrl: z.string(),
}).strict();

export const LyrianAncestrySchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    primaryRace: z.string(),
    description: z.string(),
    traits: z.array(z.string()),
    statBonuses: LyrianStatBonusesSchema,
    size: z.string(),
    lifespan: z.string(),
    imageSmUrl: z.string(),
}).strict();

export const LyrianKeywordCategorySchema = z.enum([
    'condition',
    'attack_modifier',
    'action_timing',
    'exclusivity',
    'defense_bypass',
    'resource',
    'meta',
]);

export const LyrianKeywordSchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    category: LyrianKeywordCategorySchema,
    hasParameter: z.boolean(),
}).strict();

export const LyrianKeyAbilitySchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    benefits: z.array(z.string()),
    associatedAbilityId: z.string().nullable(),
}).strict();

// Upstream costs are raw strings ('2', '', '1 or 2'); the sync normalizes
// numeric ones to number, mixed text stays string, empty becomes null.
export const LyrianAbilityCostSchema = z.union([z.number(), z.string(), z.null()]);

export const LyrianTrueAbilityFlagsSchema = z.object({
    isRapid: z.boolean(),
    isHalfRapid: z.boolean(),
    isSecretArt: z.boolean(),
    isEsotericArt: z.boolean(),
    isMiracle: z.boolean(),
    isSpell: z.boolean(),
    isReaction: z.boolean(),
    hasUpkeep: z.boolean(),
    isStance: z.boolean(),
    isSong: z.boolean(),
    isTransformation: z.boolean(),
}).strict();

export const LyrianTrueAbilitySchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    requirement: z.string(),
    range: z.string(),
    apCost: LyrianAbilityCostSchema,
    rpCost: LyrianAbilityCostSchema,
    manaCost: LyrianAbilityCostSchema,
    otherCosts: z.string(),
    keywords: z.array(z.string()),
    flags: LyrianTrueAbilityFlagsSchema,
}).strict();

export const LyrianClassProgressionSchema = z.object({
    step1AbilityId: z.string().nullable(),
    step2SkillsText: z.string().nullable(),
    step3AbilityId: z.string().nullable(),
    step4HeartText: z.string().nullable(),
    step5AbilityId: z.string().nullable(),
    step6SoulText: z.string().nullable(),
    step7UltimateAbilityId: z.string().nullable(),
}).strict();

export const LyrianClassSchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    difficulty: z.string(),
    role1: z.string(),
    role2: z.string().nullable(),
    requirements: z.string(),
    guide: z.string(),
    keyAbilityIds: z.array(z.string()),
    progression: LyrianClassProgressionSchema,
    unresolvedRefs: z.array(z.string()),
}).strict();

export const LyrianBreakthroughSchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    cost: z.number().int().min(0),
    requirements: z.string(),
    description: z.string(),
    repeatable: z.boolean(),
    abilityId: z.string().nullable(),
}).strict();

export const LyrianItemSchema = z.object({
    id: z.string(),
    indexId: z.string(),
    slug: z.string(),
    name: z.string(),
    type: z.string(),
    subType: z.string(),
    description: z.string(),
    cost: z.number().min(0).nullable(),
    costText: z.string(),
    burden: z.number().nullable(),
    activationCost: z.string(),
    craftingPoints: z.number().nullable(),
    craftingType: z.string(),
    fuelUsage: z.string(),
    shellSize: z.string(),
    extra: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const LyrianWeaponGroupSchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
}).strict();

export const LyrianArmorTypeNameSchema = z.enum(['Light', 'Medium', 'Heavy', 'Shield', 'Greatshield']);

export const LyrianArmorTypeSchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: LyrianArmorTypeNameSchema,
    description: z.string(),
}).strict();

export const LyrianLoreSourceSchema = z.enum(['settings-guide', 'rulebook', 'deities', 'cultures', 'regions']);

export const LyrianLoreEntrySchema = z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    source: LyrianLoreSourceSchema,
    section: z.string(),
    body: z.string(),
}).strict();

export const LyrianRuntimeCatalogSchema = z.object({
    provenance: LyrianProvenanceSchema,
    primaryRaces: z.array(LyrianPrimaryRaceSchema),
    ancestries: z.array(LyrianAncestrySchema),
    classes: z.array(LyrianClassSchema),
    keyAbilities: z.array(LyrianKeyAbilitySchema),
    trueAbilities: z.array(LyrianTrueAbilitySchema),
    breakthroughs: z.array(LyrianBreakthroughSchema),
    keywords: z.array(LyrianKeywordSchema),
    items: z.array(LyrianItemSchema),
    weaponGroups: z.array(LyrianWeaponGroupSchema),
    armorTypes: z.array(LyrianArmorTypeSchema),
    lore: z.array(LyrianLoreEntrySchema),
}).strict();

export type LyrianProvenance = z.infer<typeof LyrianProvenanceSchema>;
export type LyrianStatBonus = z.infer<typeof LyrianStatBonusSchema>;
export type LyrianStatBonusChoice = z.infer<typeof LyrianStatBonusChoiceSchema>;
export type LyrianStatBonuses = z.infer<typeof LyrianStatBonusesSchema>;
export type LyrianPrimaryRace = z.infer<typeof LyrianPrimaryRaceSchema>;
export type LyrianAncestry = z.infer<typeof LyrianAncestrySchema>;
export type LyrianKeywordCategory = z.infer<typeof LyrianKeywordCategorySchema>;
export type LyrianKeyword = z.infer<typeof LyrianKeywordSchema>;
export type LyrianKeyAbility = z.infer<typeof LyrianKeyAbilitySchema>;
export type LyrianAbilityCost = z.infer<typeof LyrianAbilityCostSchema>;
export type LyrianTrueAbilityFlags = z.infer<typeof LyrianTrueAbilityFlagsSchema>;
export type LyrianTrueAbility = z.infer<typeof LyrianTrueAbilitySchema>;
export type LyrianClassProgression = z.infer<typeof LyrianClassProgressionSchema>;
export type LyrianClass = z.infer<typeof LyrianClassSchema>;
export type LyrianBreakthrough = z.infer<typeof LyrianBreakthroughSchema>;
export type LyrianItem = z.infer<typeof LyrianItemSchema>;
export type LyrianWeaponGroup = z.infer<typeof LyrianWeaponGroupSchema>;
export type LyrianArmorTypeName = z.infer<typeof LyrianArmorTypeNameSchema>;
export type LyrianArmorType = z.infer<typeof LyrianArmorTypeSchema>;
export type LyrianLoreSource = z.infer<typeof LyrianLoreSourceSchema>;
export type LyrianLoreEntry = z.infer<typeof LyrianLoreEntrySchema>;
export type LyrianRuntimeCatalog = z.infer<typeof LyrianRuntimeCatalogSchema>;

export function validateLyrianRuntimeCatalog(data: unknown): LyrianRuntimeCatalog {
    return LyrianRuntimeCatalogSchema.parse(data);
}
