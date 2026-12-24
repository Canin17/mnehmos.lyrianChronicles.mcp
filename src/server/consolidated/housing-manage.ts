/**
 * Consolidated Housing Management Tool (P10.4b)
 *
 * Persists and exposes the pure Lyrian housing engine
 * (src/engine/lyrian/housing.ts, P10.4): plot pricing, house construction
 * (the non-failing CP + materials ledger), house upgrades (the 125%
 * difference formula), the 13 canonical facilities with slot caps and
 * per-interlude use counters, and animal raising (hatch -> grow -> train)
 * with real CharacterRepository animal husbandry checks. "LLM describes,
 * engine validates" — every transition runs through the engine; this tool
 * only moves state in/out of SQLite (src/storage/repos/housing.repo.ts).
 *
 * Canon (rulebook-0.13.3.md § "Items & Equipment > Housing", L1390-1478 and
 * § "Interlude > Raising Animals", L1020-1042):
 * - "Before building can begin, you must obtain land." (L1396) — buy_plot
 *   deducts the PLOT COSTS price (L1399) from the character's Clim and
 *   opens the construction ledger (createHouseProject).
 * - "Unlike normal crafts, a house craft cannot fail and any progress made
 *   is stored." (L1402) — contribute stores any subset of the four pools
 *   (CP + lumber + metal + alchemy, L1401); "When the crafting points,
 *   lumber, metal and alchemy units are all fulfilled, the house is
 *   finished." (L1404).
 * - "You must first buy additional land by spending clim equal to the
 *   difference of plot costs." (L1416) + "the difference in material cost
 *   x 125%" (L1418) — upgrade_house debits the plot difference and plans
 *   each pool's difference x 125%; the upgrade ledger completes through
 *   the same contribute path.
 * - "A house that is finished can hold facilities based on the size. Tiny:
 *   1 Small: 2 Medium: 3 Large: 4 Estate: 6" (L1406-1408); level gates
 *   ("at least small size to fit a level 2 facility", L1424); "A level 1
 *   blacksmithing workshop has 2 uses ... per interlude phase" (L1426).
 * - "Eggs must be hatched in a stables facility by spending an IP and
 *   making an animal husbandry check." (L1028); growth potion (L1036);
 *   training (L1040-1042). The Stables resolves from the character's
 *   houses (the given houseId, else any house with a Stable installed).
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import { HousingRepository, type HouseRecord } from '../../storage/repos/housing.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { getDb } from '../../storage/index.js';
import { atomic } from '../../storage/unit-of-work.js';
import { withErrorFlag } from '../../utils/tool-response.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import {
    PLOT_LOCATIONS,
    PLOT_SIZES,
    createAnimalRaisingState,
    createHouseFacilitiesState,
    createHouseProject,
    contributeHouseConstruction,
    getFacilityDefinition,
    getFacilitySlotLimit,
    getPlotPrice,
    growAnimal,
    hatchEgg,
    installFacility,
    resetInterludeFacilityUses,
    trainAnimal,
    upgradeFacility,
    upgradeHouse,
    useFacility,
    type LyrianAnimalHusbandryCheckInput,
} from '../../engine/lyrian/housing.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'plot_price', 'buy_plot', 'contribute', 'upgrade_house',
    'install_facility', 'upgrade_facility', 'use_facility',
    'reset_interlude_uses', 'list_facilities',
    'hatch_egg', 'grow_animal', 'train_animal', 'list_animals',
    'get_house', 'list_houses',
] as const;
type HousingAction = typeof ACTIONS[number];

const PlotLocationEnum = z.enum(PLOT_LOCATIONS);
const PlotSizeEnum = z.enum(PLOT_SIZES);
const FacilityLevelUnion = z.union([z.literal(1), z.literal(2), z.literal(3)]);

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const PlotPriceSchema = z.object({
    action: z.literal('plot_price'),
    location: PlotLocationEnum.describe('Plot location (PLOT COSTS rows, L1399)'),
    size: PlotSizeEnum.describe('House size (PLOT COSTS columns)'),
});

const BuyPlotSchema = z.object({
    action: z.literal('buy_plot'),
    characterId: z.string().min(1).describe('Owner — the plot price is deducted from their Clim (L1396)'),
    location: PlotLocationEnum,
    size: PlotSizeEnum,
    houseId: z.string().min(1).optional().describe('Custom house id'),
});

const ContributeSchema = z.object({
    action: z.literal('contribute'),
    houseId: z.string().min(1),
    craftingPoints: z.number().int().min(0).optional().describe('Crafting Points contributed (HOUSE COSTS, L1401)'),
    lumber: z.number().int().min(0).optional(),
    metal: z.number().int().min(0).optional(),
    alchemy: z.number().int().min(0).optional(),
});

const UpgradeHouseSchema = z.object({
    action: z.literal('upgrade_house'),
    houseId: z.string().min(1),
    toSize: PlotSizeEnum.describe('Bigger size (L1414: "It is possible to upgrade a house into a bigger size.")'),
});

const InstallFacilitySchema = z.object({
    action: z.literal('install_facility'),
    houseId: z.string().min(1).describe('FINISHED house (L1406)'),
    facilityId: z.string().min(1).describe('Facility id, canonical name or alias (the 13-entry list, L1430-1431)'),
    level: FacilityLevelUnion.optional().describe('Install at a level directly (default 1); the listed level cost applies (L1428)'),
});

const UpgradeFacilitySchema = z.object({
    action: z.literal('upgrade_facility'),
    houseId: z.string().min(1),
    facilityId: z.string().min(1),
});

const UseFacilitySchema = z.object({
    action: z.literal('use_facility'),
    houseId: z.string().min(1),
    facilityId: z.string().min(1),
    actorId: z.string().min(1).optional().describe('Actor consuming the use — recorded in the usedBy ledger (L1426)'),
});

const ResetInterludeUsesSchema = z.object({
    action: z.literal('reset_interlude_uses'),
    houseId: z.string().min(1).describe('Start the next interlude phase for this house\'s facilities'),
});

const ListFacilitiesSchema = z.object({
    action: z.literal('list_facilities'),
    houseId: z.string().min(1),
});

const HatchEggSchema = z.object({
    action: z.literal('hatch_egg'),
    characterId: z.string().min(1).describe('Hatcher — the animal husbandry check hydrates from their sheet'),
    animalId: z.string().min(1).optional().describe('Existing raising-ledger id (retries keep it, L1032); generated when omitted'),
    name: z.string().min(1).optional().describe('Animal name (ledger creation)'),
    species: z.string().min(1).optional().describe('"the type of animal the egg is from" — drives the check DC (L1028)'),
    houseId: z.string().min(1).optional().describe('House whose Stables facility hatches the egg (default: any house of the character with a Stable)'),
    dc: z.number().int().min(1).describe('Husbandry check DC — "depends heavily on the type of animal" (L1028)'),
    seed: z.string().optional().describe('Deterministic RNG seed (seedrandom)'),
    rollOverride: z.number().int().min(1).max(20).optional().describe('Deterministic d20 face (beats seed)'),
});

const GrowAnimalSchema = z.object({
    action: z.literal('grow_animal'),
    animalId: z.string().min(1),
    characterId: z.string().min(1).describe('Raiser — resolves the Stables facility'),
    houseId: z.string().min(1).optional(),
});

const TrainAnimalSchema = z.object({
    action: z.literal('train_animal'),
    animalId: z.string().min(1),
    characterId: z.string().min(1).describe('Trainer — the animal husbandry check hydrates from their sheet'),
    houseId: z.string().min(1).optional(),
    dc: z.number().int().min(1).describe('"the difficulty ... will vary depending on the animal" (L1042)'),
    requiredTrainings: z.number().int().min(1).optional().describe('"amount of training times will vary" (L1042; default 1)'),
    seed: z.string().optional(),
    rollOverride: z.number().int().min(1).max(20).optional(),
});

const ListAnimalsSchema = z.object({
    action: z.literal('list_animals'),
    characterId: z.string().optional().describe('Filter to one owner'),
    houseId: z.string().optional().describe('Filter to one house'),
});

const GetHouseSchema = z.object({
    action: z.literal('get_house'),
    houseId: z.string().min(1),
});

const ListHousesSchema = z.object({
    action: z.literal('list_houses'),
    characterId: z.string().optional().describe('Filter to one owner'),
});

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE & SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        housingRepo: new HousingRepository(db),
        charRepo: new CharacterRepository(db),
    };
}

function requireCharacter(characterId: string) {
    const character = new CharacterRepository(getDb()).findById(characterId);
    if (!character) {
        throw new Error(`Character not found: ${characterId}`);
    }
    return character;
}

function requireHouse(housingRepo: HousingRepository, houseId: string): HouseRecord {
    const house = housingRepo.getHouse(houseId);
    if (!house) {
        throw new Error(`House not found: ${houseId}`);
    }
    return house;
}

/**
 * "Eggs must be hatched in a stables facility" (L1028) — resolve the
 * character's Stables: the given house, else the first of the character's
 * houses with a Stable installed. The engine throws when this is false.
 */
function resolveStables(
    housingRepo: HousingRepository,
    characterId: string,
    houseId?: string,
): { houseId: string | null; hasStablesFacility: boolean } {
    const houses = houseId !== undefined
        ? [requireHouse(housingRepo, houseId)]
        : housingRepo.listHouses(characterId);
    for (const house of houses) {
        if (house.state.facilities.facilities.some((facility) => facility.facilityId === 'stable')) {
            return { houseId: house.id, hasStablesFacility: true };
        }
    }
    return { houseId: houseId ?? null, hasStablesFacility: false };
}

/**
 * The character's animal husbandry check state (P5.1 resolver; the engine
 * forces skill 'animal_husbandry' + the DC — L1028/L1040).
 */
function husbandryCheckInput(
    character: NonNullable<ReturnType<CharacterRepository['findById']>>,
    seed?: string,
    rollOverride?: number,
): LyrianAnimalHusbandryCheckInput {
    return {
        skillPoints: character.skills?.['animal_husbandry'] ?? 0,
        subStats: character.subStats ?? {},
        expertises: character.expertises ?? [],
        starvationLevel: character.starvationLevel ?? 0,
        astraCorruptionLevel: character.astraCorruptionLevel ?? 0,
        ...(seed !== undefined ? { seed } : {}),
        ...(rollOverride !== undefined ? { rollD20: () => rollOverride } : {}),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<HousingAction, ActionDefinition> = {
    plot_price: {
        schema: PlotPriceSchema,
        aliases: ['get_plot_price', 'plot_costs'],
        handler: async (params: z.infer<typeof PlotPriceSchema>) => {
            // Engine gates first (pure, throws): known location/size.
            const price = getPlotPrice(params.location, params.size);
            return {
                success: true,
                actionType: 'plot_price',
                location: params.location,
                size: params.size,
                priceClim: price,
                message: `A ${params.size} plot at ${params.location} costs ${price} Clim ` +
                    `(PLOT COSTS table, L1399).`,
            };
        },
    },

    buy_plot: {
        schema: BuyPlotSchema,
        aliases: ['start_build', 'buy_land'],
        handler: async (params: z.infer<typeof BuyPlotSchema>) => {
            const { housingRepo, charRepo } = ensureDb();
            const character = requireCharacter(params.characterId);
            const price = getPlotPrice(params.location, params.size);
            const available = character.currency?.clim ?? 0;
            if (available < price) {
                throw new Error(
                    `Not enough Clim to buy the ${params.size} plot at ${params.location}: ` +
                    `${price} Clim required (PLOT COSTS, L1399), ${available} available.`,
                );
            }
            const project = createHouseProject({ location: params.location, size: params.size });
            const facilities = createHouseFacilitiesState({ houseSize: params.size, houseComplete: false });
            const house = housingRepo.createHouse({
                id: params.houseId,
                ownerId: params.characterId,
                state: { project, facilities },
            });
            // "Before building can begin, you must obtain land." (L1396)
            charRepo.updateCurrency(params.characterId, { clim: available - price });
            return {
                success: true,
                actionType: 'buy_plot',
                house,
                landCostClim: price,
                climRemaining: available - price,
                message: `Bought a ${params.size} plot at ${params.location} for ${price} Clim ` +
                    `(L1396-1399). Construction ledger open: ` +
                    `${project.requiredCraftingPoints} CP + ${project.requiredMaterials.lumber} lumber, ` +
                    `${project.requiredMaterials.metal} metal, ${project.requiredMaterials.alchemy} alchemy ` +
                    `(HOUSE COSTS, L1401).`,
            };
        },
    },

    contribute: {
        schema: ContributeSchema,
        aliases: ['contribute_materials'],
        handler: async (params: z.infer<typeof ContributeSchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            // "Unlike normal crafts, a house craft cannot fail and any
            // progress made is stored." (L1402) — contributions clamp at
            // the required amounts and never bounce.
            const project = contributeHouseConstruction(house.state.project, {
                ...(params.craftingPoints !== undefined ? { craftingPoints: params.craftingPoints } : {}),
                ...(params.lumber !== undefined ? { lumber: params.lumber } : {}),
                ...(params.metal !== undefined ? { metal: params.metal } : {}),
                ...(params.alchemy !== undefined ? { alchemy: params.alchemy } : {}),
            });
            // "A house that is finished can hold facilities based on the
            // size." (L1406) — the finished gate opens with the ledger.
            const facilities = project.status === 'complete' && !house.state.facilities.houseComplete
                ? { ...house.state.facilities, houseComplete: true }
                : house.state.facilities;
            const saved = housingRepo.saveHouse(house.id, { project, facilities });
            const message = project.status === 'complete'
                ? `The ${project.size} house is FINISHED (L1404) — facilities can now be installed ` +
                  `(slot limit ${getFacilitySlotLimit(project.size)}, L1406-1408).`
                : `Construction progress stored (a house craft cannot fail, L1402): ` +
                  `CP ${project.contributedCraftingPoints}/${project.requiredCraftingPoints}, ` +
                  `lumber ${project.contributedMaterials.lumber}/${project.requiredMaterials.lumber}, ` +
                  `metal ${project.contributedMaterials.metal}/${project.requiredMaterials.metal}, ` +
                  `alchemy ${project.contributedMaterials.alchemy}/${project.requiredMaterials.alchemy}.`;
            return { success: true, actionType: 'contribute', house: saved, message };
        },
    },

    upgrade_house: {
        schema: UpgradeHouseSchema,
        aliases: ['upgrade'],
        handler: async (params: z.infer<typeof UpgradeHouseSchema>) => {
            const { housingRepo, charRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            const owner = requireCharacter(house.ownerId);
            // Engine gates first (pure, throws): finished house + bigger size.
            const { plan, state } = upgradeHouse(house.state.project, params.toSize);
            const available = owner.currency?.clim ?? 0;
            if (available < plan.landCostClim) {
                throw new Error(
                    `Not enough Clim for the upgrade land: ${plan.landCostClim} Clim required ` +
                    `(plot-cost difference, L1416), ${available} available.`,
                );
            }
            // "You must first buy additional land by spending clim equal to
            // the difference of plot costs." (L1416)
            charRepo.updateCurrency(house.ownerId, { clim: available - plan.landCostClim });
            // The house was finished; the upgrade ledger builds the delta.
            // Facilities stay — only the slot capacity grows (L1406-1408).
            const facilities = { ...house.state.facilities, houseSize: params.toSize };
            const saved = housingRepo.saveHouse(house.id, { project: state, facilities });
            return {
                success: true,
                actionType: 'upgrade_house',
                house: saved,
                plan,
                landCostClim: plan.landCostClim,
                climRemaining: available - plan.landCostClim,
                message: `Upgrade ${plan.fromSize} -> ${plan.toSize}: land ${plan.landCostClim} Clim ` +
                    `(debited, L1416) + ${plan.requiredCraftingPoints} CP, ` +
                    `${plan.requiredMaterials.lumber} lumber, ${plan.requiredMaterials.metal} metal, ` +
                    `${plan.requiredMaterials.alchemy} alchemy (differences x 125%, L1418) — ` +
                    `contribute them to finish the upgrade.`,
            };
        },
    },

    install_facility: {
        schema: InstallFacilitySchema,
        aliases: ['install'],
        handler: async (params: z.infer<typeof InstallFacilitySchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            // One slot per facility regardless of level (L1424), slot limits
            // by house size (L1406-1408), level gated on house size (L1424).
            const result = installFacility(house.state.facilities, {
                facilityId: params.facilityId,
                ...(params.level !== undefined ? { level: params.level } : {}),
            });
            const saved = housingRepo.saveHouse(house.id, {
                project: house.state.project,
                facilities: result.state,
            });
            return {
                success: true,
                actionType: 'install_facility',
                house: saved,
                facility: result.facility,
                cost: result.cost,
                message: result.details,
            };
        },
    },

    upgrade_facility: {
        schema: UpgradeFacilitySchema,
        aliases: [],
        handler: async (params: z.infer<typeof UpgradeFacilitySchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            // "The cost listed there for level 2 and 3 assume that the
            // previous level has already been added." (L1428)
            const result = upgradeFacility(house.state.facilities, { facilityId: params.facilityId });
            const saved = housingRepo.saveHouse(house.id, {
                project: house.state.project,
                facilities: result.state,
            });
            return {
                success: true,
                actionType: 'upgrade_facility',
                house: saved,
                facility: result.facility,
                cost: result.cost,
                message: result.details,
            };
        },
    },

    use_facility: {
        schema: UseFacilitySchema,
        aliases: ['use'],
        handler: async (params: z.infer<typeof UseFacilitySchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            // "only 2 people can use it per interlude phase" (L1426)
            const result = useFacility(house.state.facilities, {
                facilityId: params.facilityId,
                ...(params.actorId !== undefined ? { actorId: params.actorId } : {}),
            });
            const saved = housingRepo.saveHouse(house.id, {
                project: house.state.project,
                facilities: result.state,
            });
            return {
                success: true,
                actionType: 'use_facility',
                house: saved,
                facilityId: result.facilityId,
                usesRemaining: result.usesRemaining,
                message: result.details,
            };
        },
    },

    reset_interlude_uses: {
        schema: ResetInterludeUsesSchema,
        aliases: ['new_interlude', 'reset_uses'],
        handler: async (params: z.infer<typeof ResetInterludeUsesSchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            // "any future people that want to use it have to wait for the
            // next week" (L1426) — the next interlude phase restores the
            // counters (slot-based facilities are untouched).
            const facilities = resetInterludeFacilityUses(house.state.facilities);
            const saved = housingRepo.saveHouse(house.id, {
                project: house.state.project,
                facilities,
            });
            return {
                success: true,
                actionType: 'reset_interlude_uses',
                house: saved,
                message: `New interlude phase: every per-interlude use counter in house ` +
                    `${saved.id} is restored (L1426); the usedBy ledgers are cleared.`,
            };
        },
    },

    list_facilities: {
        schema: ListFacilitiesSchema,
        aliases: ['facilities'],
        handler: async (params: z.infer<typeof ListFacilitiesSchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            const ledger = house.state.facilities;
            const slotLimit = getFacilitySlotLimit(ledger.houseSize);
            const facilities = ledger.facilities.map((facility) => {
                const definition = getFacilityDefinition(facility.facilityId);
                return {
                    facilityId: facility.facilityId,
                    name: definition.name,
                    level: facility.level,
                    usesRemaining: facility.usesRemaining,
                    usedBy: facility.usedBy,
                    usesPerInterlude: definition.usesPerInterlude,
                    storageSlots: definition.storageSlots,
                    bonusPerLevel: definition.bonusPerLevel,
                    effect: definition.effect,
                };
            });
            return {
                success: true,
                actionType: 'list_facilities',
                houseId: house.id,
                houseSize: ledger.houseSize,
                houseComplete: ledger.houseComplete,
                slotLimit,
                slotsUsed: facilities.length,
                facilities,
                count: facilities.length,
            };
        },
    },

    hatch_egg: {
        schema: HatchEggSchema,
        aliases: ['hatch'],
        handler: async (params: z.infer<typeof HatchEggSchema>) => {
            const { housingRepo } = ensureDb();
            const character = requireCharacter(params.characterId);
            const stables = resolveStables(housingRepo, params.characterId, params.houseId);
            const animalId = params.animalId ?? randomUUID();
            let record = housingRepo.getAnimal(animalId);
            if (!record) {
                // "Players can find eggs, young or wild animals in their
                // adventures and may want to raise these into a mount they
                // can ride into battle." (L1022)
                record = housingRepo.createAnimal({
                    id: animalId,
                    ownerId: params.characterId,
                    houseId: stables.houseId ?? undefined,
                    species: params.species ?? 'unknown',
                    state: createAnimalRaisingState({
                        animalId,
                        name: params.name ?? params.species ?? animalId,
                        species: params.species,
                    }),
                });
            }
            // "Eggs must be hatched in a stables facility by spending an IP
            // and making an animal husbandry check." (L1028)
            const result = hatchEgg(record.state, {
                hasStablesFacility: stables.hasStablesFacility,
                dc: params.dc,
                check: husbandryCheckInput(character, params.seed, params.rollOverride),
            });
            const animal = housingRepo.saveAnimal(animalId, result.state);
            return {
                success: true,
                actionType: 'hatch_egg',
                animal,
                hatched: result.hatched,
                check: result.check,
                ipSpent: result.ipSpent,
                message: result.details,
            };
        },
    },

    grow_animal: {
        schema: GrowAnimalSchema,
        aliases: ['grow'],
        handler: async (params: z.infer<typeof GrowAnimalSchema>) => {
            const { housingRepo } = ensureDb();
            requireCharacter(params.characterId);
            const record = housingRepo.getAnimal(params.animalId);
            if (!record) {
                throw new Error(`Raised animal not found: ${params.animalId}`);
            }
            const stables = resolveStables(housingRepo, params.characterId, params.houseId);
            // "it must be given a Growth potion by spending an IP" (L1036)
            const result = growAnimal(record.state, { hasStablesFacility: stables.hasStablesFacility });
            const animal = housingRepo.saveAnimal(params.animalId, result.state);
            return {
                success: true,
                actionType: 'grow_animal',
                animal,
                ipSpent: result.ipSpent,
                message: result.details,
            };
        },
    },

    train_animal: {
        schema: TrainAnimalSchema,
        aliases: ['train'],
        handler: async (params: z.infer<typeof TrainAnimalSchema>) => {
            const { housingRepo } = ensureDb();
            const character = requireCharacter(params.characterId);
            const record = housingRepo.getAnimal(params.animalId);
            if (!record) {
                throw new Error(`Raised animal not found: ${params.animalId}`);
            }
            const stables = resolveStables(housingRepo, params.characterId, params.houseId);
            // "a creature must be trained by spending another IP and making
            // another animal husbandry check" (L1040)
            const result = trainAnimal(record.state, {
                hasStablesFacility: stables.hasStablesFacility,
                dc: params.dc,
                check: husbandryCheckInput(character, params.seed, params.rollOverride),
                ...(params.requiredTrainings !== undefined
                    ? { requiredTrainings: params.requiredTrainings }
                    : {}),
            });
            const animal = housingRepo.saveAnimal(params.animalId, result.state);
            return {
                success: true,
                actionType: 'train_animal',
                animal,
                trained: result.trained,
                fullyTrained: result.fullyTrained,
                check: result.check,
                ipSpent: result.ipSpent,
                message: result.details,
            };
        },
    },

    list_animals: {
        schema: ListAnimalsSchema,
        aliases: ['animals'],
        handler: async (params: z.infer<typeof ListAnimalsSchema>) => {
            const { housingRepo } = ensureDb();
            const animals = housingRepo.listAnimals(params.characterId, params.houseId);
            return {
                success: true,
                actionType: 'list_animals',
                animals,
                count: animals.length,
                filter: { characterId: params.characterId ?? null, houseId: params.houseId ?? null },
            };
        },
    },

    get_house: {
        schema: GetHouseSchema,
        aliases: ['house'],
        handler: async (params: z.infer<typeof GetHouseSchema>) => {
            const { housingRepo } = ensureDb();
            const house = requireHouse(housingRepo, params.houseId);
            return { success: true, actionType: 'get_house', house };
        },
    },

    list_houses: {
        schema: ListHousesSchema,
        aliases: ['houses'],
        handler: async (params: z.infer<typeof ListHousesSchema>) => {
            const { housingRepo } = ensureDb();
            const houses = housingRepo.listHouses(params.characterId);
            return {
                success: true,
                actionType: 'list_houses',
                houses,
                count: houses.length,
                filter: params.characterId ?? null,
            };
        },
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6,
});

export const HousingManageDescription = `Manage Lyrian Chronicles v0.13.3 housing, facilities and animal raising.

🏠 HOUSING WORKFLOW (rulebook-0.13.3.md § "Items & Equipment > Housing", L1390-1478):
1. plot_price - the canonical PLOT COSTS table (L1399): 6 locations x 5 sizes
   (tiny | small | medium | large | estate), in Clim
2. buy_plot (alias start_build) - "Before building can begin, you must obtain
   land." (L1396): deducts the plot price from the character's Clim and opens
   the house construction ledger (CP + lumber/metal/alchemy, HOUSE COSTS L1401)
3. contribute - store progress on the ledger: "Unlike normal crafts, a house
   craft cannot fail and any progress made is stored." (L1402). Any subset of
   the four pools may be contributed; contributions clamp at the required
   amounts. "When the crafting points, lumber, metal and alchemy units are all
   fulfilled, the house is finished." (L1404)
4. upgrade_house - "You must first buy additional land by spending clim equal
   to the difference of plot costs." (L1416); the building costs each pool's
   difference x 125% (L1418). Requires a FINISHED house; the upgrade ledger
   completes through the same contribute path
5. install_facility / upgrade_facility / use_facility / reset_interlude_uses /
   list_facilities - the 13 canonical facilities (L1430-1431):
   - slot caps by house size: Tiny 1 / Small 2 / Medium 3 / Large 4 / Estate 6
     (L1406-1408); one slot per facility regardless of level (L1424)
   - level gates: "a house must be at least small size to fit a level 2
     facility and at least medium size to fit a level 3 one" (L1424)
   - per-interlude use counters: "A level 1 blacksmithing workshop has 2 uses
     ... only 2 people can use it per interlude phase" (L1426);
     reset_interlude_uses starts the next phase (the Stable's slot counter is
     capacity, not uses, and is left untouched)
   - listed level costs are reported, not debited (L1428)
6. get_house / list_houses - read the persisted ledger

🐣 RAISING ANIMALS (§ "Interlude > Raising Animals", L1020-1042):
- hatch_egg - "Eggs must be hatched in a stables facility by spending an IP
  and making an animal husbandry check." (L1028); the check hydrates from the
  character sheet (animal_husbandry + Awareness sub stat); failures keep the
  egg — "Some eggs may take multiple IP.." (L1032) — so retry with the same
  animalId
- grow_animal - "it must be given a Growth potion by spending an IP" (L1036)
- train_animal - "another IP and ... another animal husbandry check" (L1040);
  requiredTrainings varies per animal (L1042, default 1)
- list_animals - the persisted raising ledgers (stage, IP spent, attempts)
The Stables facility resolves from the character's houses (the given houseId,
else any house of theirs with a Stable installed).

🎲 Deterministic checks: pass rollOverride (d20 face) or seed.

Actions: ${ACTIONS.join(', ')}
Aliases: get_plot_price→plot_price, start_build→buy_plot, facilities→list_facilities`;

export const HousingManageSchema = z.object({
    action: z.string().describe(`Action to perform: ${ACTIONS.join(', ')}`),
    location: z.string().optional().describe('Plot location (plot_price, buy_plot)'),
    size: z.string().optional().describe('House size: tiny | small | medium | large | estate (plot_price, buy_plot)'),
    toSize: z.string().optional().describe('Target size for upgrade_house'),
    characterId: z.string().optional().describe('Owner/hatcher/trainer character id (buy_plot, hatch_egg, grow_animal, train_animal, list_houses)'),
    houseId: z.string().optional().describe('House id (contribute, upgrade_house, facility actions, get_house, list_facilities)'),
    animalId: z.string().optional().describe('Raised animal id (hatch_egg, grow_animal, train_animal)'),
    name: z.string().optional().describe('Animal name (hatch_egg ledger creation)'),
    species: z.string().optional().describe('Animal species (hatch_egg)'),
    craftingPoints: z.number().optional().describe('CP contributed (contribute)'),
    lumber: z.number().optional().describe('Lumber units contributed (contribute)'),
    metal: z.number().optional().describe('Metal units contributed (contribute)'),
    alchemy: z.number().optional().describe('Alchemy units contributed (contribute)'),
    facilityId: z.string().optional().describe('Facility id, name or alias (facility actions)'),
    level: z.number().optional().describe('Facility level 1-3 (install_facility)'),
    actorId: z.string().optional().describe('Actor consuming a facility use (use_facility)'),
    dc: z.number().optional().describe('Husbandry check DC (hatch_egg, train_animal)'),
    requiredTrainings: z.number().optional().describe('Successful trainings required (train_animal, default 1)'),
    seed: z.string().optional().describe('Deterministic RNG seed (hatch_egg, train_animal)'),
    rollOverride: z.number().optional().describe('Deterministic d20 face (hatch_egg, train_animal)'),
});

export const HousingManageTool = {
    name: 'housing_manage',
    description: HousingManageDescription,
    actionSchemas: router.actionSchemas,
    inputSchema: HousingManageSchema,
};

export const HousingManageActionSchemas = router.actionSchemas;

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleHousingManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    // One unit of work per call: joins the tool call's transaction when
    // registered through the server, opens its own when driven directly
    // (tests) — the gathering-manage precedent. withErrorFlag re-derives the
    // MCP error flag from the payload so atomic() rolls a failed call back.
    return atomic(async () => withErrorFlag(await routeHousing(args)));
}

async function routeHousing(args: unknown): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);
    const parsed = JSON.parse(result.content[0].text);

    let output = '';

    if (parsed.error) {
        output = RichFormatter.header('Error', '🏠');
        output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
        if (parsed.suggestions) {
            output += '\n**Did you mean:**\n';
            for (const suggestion of parsed.suggestions) {
                output += `  • ${suggestion.value} (${suggestion.similarity}% match)\n`;
            }
        }
    } else if (parsed.houses) {
        output = RichFormatter.header('Houses', '🏠');
        if (parsed.houses.length === 0) {
            output += RichFormatter.alert('No houses found.', 'info');
        } else {
            const rows = parsed.houses.map((house: { id: string; ownerId: string; location: string; size: string; state: { project: { status: string; contributedCraftingPoints: number; requiredCraftingPoints: number }; facilities: { facilities: unknown[]; houseComplete: boolean } } }) =>
                [house.id, house.ownerId, house.location, house.size,
                 house.state.project.status,
                 `${house.state.project.contributedCraftingPoints}/${house.state.project.requiredCraftingPoints} CP`,
                 house.state.facilities.facilities.length,
                 house.state.facilities.houseComplete ? 'complete' : '—']
            );
            output += RichFormatter.table(
                ['House', 'Owner', 'Location', 'Size', 'Build', 'CP progress', 'Facilities', 'House finished'], rows);
        }
    } else if (parsed.animals) {
        output = RichFormatter.header('Raised Animals', '🐣');
        if (parsed.animals.length === 0) {
            output += RichFormatter.alert('No raised animals found.', 'info');
        } else {
            const rows = parsed.animals.map((animal: { id: string; ownerId: string; species: string; stage: string; houseId: string | null; state: { ipSpent: number } }) =>
                [animal.id, animal.ownerId, animal.species, animal.stage,
                 animal.houseId ?? '—', animal.state.ipSpent]
            );
            output += RichFormatter.table(
                ['Animal', 'Owner', 'Species', 'Stage', 'House', 'IP spent'], rows);
        }
    } else if (parsed.facilities) {
        output = RichFormatter.header('House Facilities', '🏭');
        output += RichFormatter.keyValue({
            'House': `\`${parsed.houseId}\``,
            'House size': parsed.houseSize,
            'Finished': parsed.houseComplete ? 'yes' : 'no',
            'Facility slots': `${parsed.slotsUsed} / ${parsed.slotLimit}`,
        });
        if (parsed.facilities.length === 0) {
            output += RichFormatter.alert('No facilities installed.', 'info');
        } else {
            const rows = parsed.facilities.map((facility: { facilityId: string; name: string; level: number; usesRemaining: number; usedBy: string[] }) =>
                [facility.name, `L${facility.level}`, facility.usesRemaining,
                 facility.usedBy.join(', ') || '—']
            );
            output += RichFormatter.table(
                ['Facility', 'Level', 'Uses remaining', 'Used by'], rows);
        }
    } else if (parsed.house) {
        const house = parsed.house;
        output = RichFormatter.header(`House — ${house.size} at ${house.location}`, '🏠');
        output += RichFormatter.keyValue({
            'House': `\`${house.id}\``,
            'Owner': house.ownerId,
            'Location': house.location,
            'Size': house.size,
            'Construction': house.state.project.status,
            'CP': `${house.state.project.contributedCraftingPoints} / ${house.state.project.requiredCraftingPoints}`,
            'Lumber': `${house.state.project.contributedMaterials.lumber} / ${house.state.project.requiredMaterials.lumber}`,
            'Metal': `${house.state.project.contributedMaterials.metal} / ${house.state.project.requiredMaterials.metal}`,
            'Alchemy': `${house.state.project.contributedMaterials.alchemy} / ${house.state.project.requiredMaterials.alchemy}`,
            'Upgrade': house.state.project.upgrade
                ? `from ${house.state.project.upgrade.fromSize} (land ${house.state.project.upgrade.landCostClim} Clim)`
                : '—',
            'House finished': house.state.facilities.houseComplete ? 'yes' : 'no',
            'Facilities': house.state.facilities.facilities
                .map((facility: { facilityId: string; level: number; usesRemaining: number }) =>
                    `${facility.facilityId} L${facility.level} (${facility.usesRemaining} use(s))`)
                .join(', ') || '—',
        });
        if (parsed.plan) {
            output += RichFormatter.keyValue({
                'Upgrade plan': `${parsed.plan.fromSize} -> ${parsed.plan.toSize}`,
                'Land cost': `${parsed.plan.landCostClim} Clim (L1416)`,
                'CP (x125%)': parsed.plan.requiredCraftingPoints,
                'Materials (x125%)': `lumber ${parsed.plan.requiredMaterials.lumber}, ` +
                    `metal ${parsed.plan.requiredMaterials.metal}, alchemy ${parsed.plan.requiredMaterials.alchemy}`,
            });
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.animal) {
        const animal = parsed.animal;
        output = RichFormatter.header(`Raised Animal — ${animal.state.name}`, '🐣');
        output += RichFormatter.keyValue({
            'Animal': `\`${animal.id}\``,
            'Owner': animal.ownerId,
            'Species': animal.species,
            'Stage': animal.stage,
            'House': animal.houseId ?? '—',
            'IP spent': animal.state.ipSpent,
            'Hatch attempts': animal.state.hatchAttempts,
            'Growth potions': animal.state.growthPotionsUsed,
            'Trainings': `${animal.state.trainingsCompleted} completed / ${animal.state.trainingAttempts} attempts`,
        });
        if (parsed.check) {
            output += RichFormatter.keyValue({
                'Husbandry check': `d20 ${parsed.check.roll} + sub stat ${parsed.check.subStatBonus}` +
                    ` + skill ${parsed.check.skillPoints} = ${parsed.check.total} vs DC ${parsed.check.dc}` +
                    ` — ${parsed.check.success ? 'success' : 'failure'}`,
            });
        }
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    } else if (parsed.priceClim !== undefined) {
        output = RichFormatter.header('Plot Price', '🗺️');
        output += RichFormatter.keyValue({
            'Location': parsed.location,
            'Size': parsed.size,
            'Price': `${parsed.priceClim} Clim`,
        });
        if (parsed.message) {
            output += RichFormatter.success(parsed.message);
        }
    }

    output += RichFormatter.embedJson(parsed, 'HOUSING_MANAGE');

    return {
        content: [{ type: 'text' as const, text: output }],
        ...(result.isError ? { isError: true } : {}),
    };
}