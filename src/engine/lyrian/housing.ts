/**
 * LYRIAN CHRONICLES v0.13.3 — HOUSING, FACILITIES & RAISING ANIMALS ENGINE (P10.4)
 *
 * Pure rules encoding for plots, house construction/upgrade, facilities and
 * animal raising. "LLM describes, engine validates" — nothing here touches
 * the database or engine state; every transition returns a new state object
 * and never mutates its input. DB & `housing_manage` MCP tool wiring happens
 * in Phase 10 (this module is the pure engine half).
 *
 * Canon (rulebook-0.13.3.md § "Items & Equipment > Housing", L1390-1478,
 * and § "Interlude > Raising Animals", L1020-1042; clean single-spaced text
 * in the committed runtime catalog's rulebook-* lore entries):
 *
 * - Land and Property (L1394-1410): the PLOT COSTS table (L1399, 6 locations
 *   x 5 sizes) and the HOUSE COSTS table (L1401: Crafting Points / Avg labor
 *   cost / Avg Building Time / Lumber / Metal / Alchemy per size). "The
 *   crafting points are the amount of crafting points total that is required
 *   to build the house. Unlike normal crafts, a house craft cannot fail and
 *   any progress made is stored. ... You do not need to finish all materials
 *   before you can start crafting, however you cannot complete all crafting
 *   points on a house until you finish collecting all materials." (L1402)
 *   "When the crafting points, lumber, metal and alchemy units are all
 *   fulfilled, the house is finished." (L1404) "A house that is finished can
 *   hold facilities based on the size. Tiny: 1 Small: 2 Medium: 3 Large: 4
 *   Estate: 6" (L1406-1408). The labor cost/build time columns are "a rough
 *   guideline for how long the crafting process takes when hiring an NPC
 *   carpenter" (L1410 — reported, never enforced here).
 * - Upgrading a house (L1412-1418): "You must first buy additional land by
 *   spending clim equal to the difference of plot costs. For example,
 *   upgrading from a tiny plot of land in the middle of nowhere to a small
 *   one would cost 7000-3000 = 4000 Clim." (L1416) "To upgrade the building
 *   itself, you must pay the difference in material cost x 125%. The
 *   crafting points required for the upgrade are likewise the difference in
 *   crafting points between the two sizes x 125%. For example, ... from a
 *   small house to a medium one, it would take (900-360)*1.25 = 675 crafting
 *   points. The materials required would be (36000-16000)*1.25 = 25000
 *   lumber and (12000-5400)*1.25 = 8250 metal and alchemy units." (L1418)
 * - Facilities (L1420-1478): "Each facility can have up to 3 levels, but
 *   they only take up 1 slot regardless of facility level. However, a house
 *   must be at least small size to fit a level 2 facility and at least
 *   medium size to fit a level 3 one." (L1424) "Each facility has a limited
 *   number of uses per interlude phase. A level 1 blacksmithing workshop has
 *   2 uses for example, this means that only 2 people can use it per
 *   interlude phase. After 2 people have used, any future people that want
 *   to use it have to wait for the next week." (L1426) "The cost of these
 *   facilities are listed in the facilities item on the item page. The cost
 *   listed there for level 2 and 3 assume that the previous level has
 *   already been added. For facilities, there is no additional cost for
 *   going step by step to upgrade it." (L1428) The 13-facility list is
 *   L1430-1431; the Effects sections (L1432-1478) carry the Uses/Slots and
 *   effect text pinned in FACILITY_CATALOG; the per-level labor + material
 *   costs come from the "facilities" item (slug `facilities`, Crafting/
 *   Materials) on the item page.
 * - Raising Animals (L1020-1042): "For all these steps, something like a
 *   Stables facility building is required." (L1024) Hatching: "Eggs must be
 *   hatched in a stables facility by spending an IP and making an animal
 *   husbandry check. The difficulty of this depends heavily on the type of
 *   animal the egg is from." (L1028) "On a successful check, the egg
 *   hatches." (L1030) "Some eggs may take multiple IP.." (L1032). Growing:
 *   "Most animals take months if not years to reach maturity. For such an
 *   animal to be able to be ridden, it must be given a Growth potion by
 *   spending an IP." (L1036 — the catalog `growth-potion` item, 1100 Clim).
 *   Training: "Finally, a creature must be trained by spending another IP
 *   and making another animal husbandry check. Like with the hatching, the
 *   difficulty and amount of training times will vary depending on the
 *   animal you are attempting to train." (L1040-1042)
 *
 * Design notes:
 * - The construction ledger clamps progress at the required amounts (a
 *   finished house needs no more CP/materials) and never fails — "any
 *   progress made is stored" (L1402). Completion requires ALL FOUR pools
 *   (CP + lumber + metal + alchemy) per L1404; the L1402 clause "you cannot
 *   complete all crafting points ... until you finish collecting all
 *   materials" is the same completion gate read from the materials side.
 * - upgradeHouse requires a FINISHED house: the "difference x 125%" formula
 *   only makes sense when the current size is fully paid for. It returns the
 *   plan (land Clim difference + the 125% difference requirements, rounded
 *   down per the general round-down rule) AND the upgrade ledger — a
 *   LyrianHouseProjectState at the new size that the same
 *   contributeHouseConstruction path completes. Land Clim and facility
 *   costs are reported, never debited (payment pools are caller-side, like
 *   AP in the artifices engine).
 * - Facility use counters: `usesRemaining` starts at the level's Uses
 *   (L1426). The Stable and the Greenhouse have NO per-interlude Uses in
 *   the rulebook — the Stable lists "Slots : 2/4/6" (animal storage
 *   capacity) and the Greenhouse has no Effects entry at all — so both keep
 *   `usesPerInterlude: null`; the Stable's counter starts at its slot count
 *   (storing an animal consumes a slot) and resetInterludeFacilityUses
 *   leaves slot-based facilities untouched. usedBy records the actors for
 *   the "only 2 people can use it" narrative; the counter is the canon
 *   limit (no per-actor dedup — canon is silent on one person using twice).
 * - Upgrading a facility refreshes usesRemaining to the new level's Uses
 *   (canon is silent mid-interlude; the listed level cost is the canon
 *   price, L1428).
 * - Animal husbandry checks resolve through the P5.1 resolver with the
 *   skill forced to 'animal_husbandry' (Awareness-affiliated main skill);
 *   the DC varies "depending on the type of animal" (L1028/L1042) and is
 *   caller input, as is requiredTrainings ("amount of training times will
 *   vary", L1042 — default 1). Growth Potion identity/cost is caller-side
 *   (the engine counts growthPotionsUsed).
 */

import { roundDown } from './rules-math.js';
import {
  resolveSkillCheck,
  type LyrianSkillCheckInput,
  type LyrianSkillCheckResult,
} from './skill-check.js';

// ---------------------------------------------------------------------------
// Land and Property — plot pricing (L1394-1399)
// ---------------------------------------------------------------------------

/** House sizes, smallest to largest (the PLOT/HOUSE COSTS table columns). */
export const PLOT_SIZES = ['tiny', 'small', 'medium', 'large', 'estate'] as const;

/** Canonical house/plot size. */
export type PlotSize = (typeof PLOT_SIZES)[number];

/** The 6 canonical plot locations (PLOT COSTS rows, L1399). */
export const PLOT_LOCATIONS = [
  'middle-of-nowhere',
  'frontier-town',
  'countryside-town',
  'outskirts-major-city',
  'suburbs-major-city',
  'major-city-center',
] as const;

/** Canonical plot location. */
export type PlotLocation = (typeof PLOT_LOCATIONS)[number];

/**
 * PLOT COSTS table (L1399), verbatim — Clim per location x size. "Before
 * building can begin, you must obtain land. Ownership and costs may vary by
 * region. Here we are providing some example pricing:" (L1396).
 */
export const PLOT_PRICES: Record<PlotLocation, Record<PlotSize, number>> = {
  'middle-of-nowhere': { tiny: 3000, small: 7000, medium: 10000, large: 16000, estate: 32000 },
  'frontier-town': { tiny: 7000, small: 15000, medium: 26000, large: 48000, estate: 96000 },
  'countryside-town': { tiny: 11000, small: 23000, medium: 42000, large: 80000, estate: 160000 },
  'outskirts-major-city': { tiny: 13000, small: 27000, medium: 50000, large: 96000, estate: 192000 },
  'suburbs-major-city': { tiny: 18000, small: 37000, medium: 70000, large: 136000, estate: 272000 },
  'major-city-center': { tiny: 28000, small: 57000, medium: 110000, large: 216000, estate: 432000 },
};

function assertPlotLocation(value: string): PlotLocation {
  if (!(PLOT_LOCATIONS as readonly string[]).includes(value)) {
    throw new Error(
      `Unknown plot location "${value}" — known locations: ${PLOT_LOCATIONS.join(', ')}.`,
    );
  }
  return value as PlotLocation;
}

function assertPlotSize(value: string): PlotSize {
  if (!(PLOT_SIZES as readonly string[]).includes(value)) {
    throw new Error(
      `Unknown house size "${value}" — known sizes: ${PLOT_SIZES.join(', ')}.`,
    );
  }
  return value as PlotSize;
}

/** Plot price in Clim; throws on unknown location/size. */
export function getPlotPrice(location: PlotLocation, size: PlotSize): number {
  assertPlotLocation(location);
  assertPlotSize(size);
  return PLOT_PRICES[location][size];
}

// ---------------------------------------------------------------------------
// Land and Property — house costs & facility slot limits (L1400-1410)
// ---------------------------------------------------------------------------

/** One row of the HOUSE COSTS table (L1401). */
export interface LyrianHouseCostProfile {
  /** "the amount of crafting points total that is required to build the house" (L1402). */
  craftingPoints: number;
  /** "Avg labor cost" — NPC-carpenter guideline only (L1401, L1410). */
  avgLaborCostClim: number;
  /** "Avg Building Time" in weeks — NPC-carpenter guideline only (L1401, L1410). */
  avgBuildingTimeWeeks: number;
  /** "The lumber, metal and alchemy fields show the total amount of units of these materials" (L1402). */
  lumber: number;
  metal: number;
  alchemy: number;
}

/**
 * HOUSE COSTS table (L1401), verbatim. The labor cost and building time are
 * "a rough guideline for how long the crafting process takes when hiring an
 * NPC carpenter" (L1410) — reported, never enforced by the engine.
 */
export const LYRIAN_HOUSE_COSTS: Record<PlotSize, LyrianHouseCostProfile> = {
  tiny: { craftingPoints: 180, avgLaborCostClim: 1200, avgBuildingTimeWeeks: 3, lumber: 8000, metal: 2700, alchemy: 2700 },
  small: { craftingPoints: 360, avgLaborCostClim: 2400, avgBuildingTimeWeeks: 6, lumber: 16000, metal: 5400, alchemy: 5400 },
  medium: { craftingPoints: 900, avgLaborCostClim: 6000, avgBuildingTimeWeeks: 15, lumber: 36000, metal: 12000, alchemy: 12000 },
  large: { craftingPoints: 1700, avgLaborCostClim: 11500, avgBuildingTimeWeeks: 29, lumber: 78000, metal: 26000, alchemy: 26000 },
  estate: { craftingPoints: 5100, avgLaborCostClim: 34000, avgBuildingTimeWeeks: 86, lumber: 153000, metal: 51000, alchemy: 51000 },
};

/**
 * "A house that is finished can hold facilities based on the size.
 * Tiny: 1 Small: 2 Medium: 3 Large: 4 Estate: 6" (L1406-1408).
 */
export const FACILITY_SLOTS_BY_HOUSE_SIZE: Record<PlotSize, number> = {
  tiny: 1,
  small: 2,
  medium: 3,
  large: 4,
  estate: 6,
};

/** Facility slot limit for a finished house; throws on unknown size. */
export function getFacilitySlotLimit(houseSize: PlotSize): number {
  assertPlotSize(houseSize);
  return FACILITY_SLOTS_BY_HOUSE_SIZE[houseSize];
}

// ---------------------------------------------------------------------------
// House construction ledger (L1402-1404)
// ---------------------------------------------------------------------------

/** 'constructing' until CP + all three material pools are fulfilled (L1404). */
export type LyrianHouseStatus = 'constructing' | 'complete';

/** The three house material pools (HOUSE COSTS columns, L1401). */
export interface LyrianHouseMaterials {
  lumber: number;
  metal: number;
  alchemy: number;
}

/**
 * A house construction (or upgrade) ledger. "Unlike normal crafts, a house
 * craft cannot fail and any progress made is stored." (L1402) — contributions
 * only ever accumulate until every pool is fulfilled.
 */
export interface LyrianHouseProjectState {
  location: PlotLocation;
  size: PlotSize;
  status: LyrianHouseStatus;
  requiredCraftingPoints: number;
  requiredMaterials: LyrianHouseMaterials;
  contributedCraftingPoints: number;
  contributedMaterials: LyrianHouseMaterials;
  /**
   * Upgrade-ledger provenance: the size upgraded FROM and the land Clim the
   * upgrade required (L1416). Null for a fresh build.
   */
  upgrade: { fromSize: PlotSize; landCostClim: number } | null;
}

export interface LyrianHouseProjectInput {
  location: PlotLocation;
  size: PlotSize;
}

/** Start a house project at the given location/size; progress starts at 0. */
export function createHouseProject(input: LyrianHouseProjectInput): LyrianHouseProjectState {
  const location = assertPlotLocation(input.location);
  const size = assertPlotSize(input.size);
  const costs = LYRIAN_HOUSE_COSTS[size];
  return {
    location,
    size,
    status: 'constructing',
    requiredCraftingPoints: costs.craftingPoints,
    requiredMaterials: { lumber: costs.lumber, metal: costs.metal, alchemy: costs.alchemy },
    contributedCraftingPoints: 0,
    contributedMaterials: { lumber: 0, metal: 0, alchemy: 0 },
    upgrade: null,
  };
}

/** Any subset of the four pools may be contributed at once (L1402). */
export interface LyrianHouseContribution {
  craftingPoints?: number;
  lumber?: number;
  metal?: number;
  alchemy?: number;
}

/**
 * Store progress on the ledger — a house craft cannot fail (L1402), so
 * contributions never bounce; they clamp at the required amounts and the
 * house finishes when CP + lumber + metal + alchemy are all fulfilled
 * (L1404). Returns a new state.
 */
export function contributeHouseConstruction(
  state: LyrianHouseProjectState,
  contribution: LyrianHouseContribution,
): LyrianHouseProjectState {
  if (state.status === 'complete') {
    throw new Error(
      `The ${state.size} house is already finished — "When the crafting points, ` +
      `lumber, metal and alchemy units are all fulfilled, the house is finished." (L1404).`,
    );
  }
  const contributedCraftingPoints = Math.min(
    state.requiredCraftingPoints,
    state.contributedCraftingPoints + Math.max(0, contribution.craftingPoints ?? 0),
  );
  const contributedMaterials: LyrianHouseMaterials = {
    lumber: Math.min(
      state.requiredMaterials.lumber,
      state.contributedMaterials.lumber + Math.max(0, contribution.lumber ?? 0),
    ),
    metal: Math.min(
      state.requiredMaterials.metal,
      state.contributedMaterials.metal + Math.max(0, contribution.metal ?? 0),
    ),
    alchemy: Math.min(
      state.requiredMaterials.alchemy,
      state.contributedMaterials.alchemy + Math.max(0, contribution.alchemy ?? 0),
    ),
  };
  const finished =
    contributedCraftingPoints >= state.requiredCraftingPoints &&
    contributedMaterials.lumber >= state.requiredMaterials.lumber &&
    contributedMaterials.metal >= state.requiredMaterials.metal &&
    contributedMaterials.alchemy >= state.requiredMaterials.alchemy;
  return {
    ...state,
    contributedCraftingPoints,
    contributedMaterials,
    status: finished ? 'complete' : 'constructing',
  };
}

// ---------------------------------------------------------------------------
// Upgrading a house (L1412-1418)
// ---------------------------------------------------------------------------

/** The canon upgrade costs for one size jump. */
export interface LyrianHouseUpgradePlan {
  fromSize: PlotSize;
  toSize: PlotSize;
  /** "spending clim equal to the difference of plot costs" (L1416). */
  landCostClim: number;
  /** "the difference in crafting points between the two sizes x 125%" (L1418). */
  requiredCraftingPoints: number;
  /** "the difference in material cost x 125%" (L1418). */
  requiredMaterials: LyrianHouseMaterials;
}

export interface LyrianHouseUpgradeResult {
  plan: LyrianHouseUpgradePlan;
  /**
   * The upgrade ledger — a LyrianHouseProjectState at the new size whose
   * requirements ARE the plan amounts; complete it through the same
   * contributeHouseConstruction path.
   */
  state: LyrianHouseProjectState;
}

/**
 * Upgrade a finished house to a bigger size (L1412-1418). Land cost is the
 * plot-price difference; building cost is each pool's difference x 125%
 * (rounded down, general round-down rule). The finished-house gate: the
 * "difference x 125%" formula assumes the current size is fully paid for.
 */
export function upgradeHouse(
  state: LyrianHouseProjectState,
  toSize: PlotSize,
): LyrianHouseUpgradeResult {
  const target = assertPlotSize(toSize);
  const fromSize = assertPlotSize(state.size);
  if (PLOT_SIZES.indexOf(target) <= PLOT_SIZES.indexOf(fromSize)) {
    throw new Error(
      `Upgrading requires a bigger size (${fromSize} -> ${target}); ` +
      `"It is possible to upgrade a house into a bigger size." (L1414).`,
    );
  }
  if (state.status !== 'complete') {
    throw new Error(
      `A finished house is required to upgrade (the ${fromSize} ledger is still ` +
      `constructing) — the 125% difference formula assumes the current size is paid for.`,
    );
  }
  const fromCosts = LYRIAN_HOUSE_COSTS[fromSize];
  const toCosts = LYRIAN_HOUSE_COSTS[target];
  const plan: LyrianHouseUpgradePlan = {
    fromSize,
    toSize: target,
    landCostClim:
      getPlotPrice(state.location, target) - getPlotPrice(state.location, fromSize),
    requiredCraftingPoints: roundDown(
      (toCosts.craftingPoints - fromCosts.craftingPoints) * 1.25,
    ),
    requiredMaterials: {
      lumber: roundDown((toCosts.lumber - fromCosts.lumber) * 1.25),
      metal: roundDown((toCosts.metal - fromCosts.metal) * 1.25),
      alchemy: roundDown((toCosts.alchemy - fromCosts.alchemy) * 1.25),
    },
  };
  return {
    plan,
    state: {
      location: state.location,
      size: target,
      status: 'constructing',
      requiredCraftingPoints: plan.requiredCraftingPoints,
      requiredMaterials: plan.requiredMaterials,
      contributedCraftingPoints: 0,
      contributedMaterials: { lumber: 0, metal: 0, alchemy: 0 },
      upgrade: { fromSize, landCostClim: plan.landCostClim },
    },
  };
}

// ---------------------------------------------------------------------------
// Facilities — catalog (L1420-1478 + the facilities item)
// ---------------------------------------------------------------------------

/** Facility levels: "Each facility can have up to 3 levels" (L1424). */
export type LyrianFacilityLevel = 1 | 2 | 3;

/**
 * Material keys as listed on the facilities item (verbatim; these differ
 * from the P10.2 material categories — Calligraphy/Medical/Artifice have no
 * category counterpart, and the item sheet says "Iron" where the house table
 * says "Metal").
 */
export const LYRIAN_FACILITY_MATERIAL_KEYS = [
  'Iron Units',
  'Lumber Units',
  'Alchemy Units',
  'Magical Fuel Units',
  'Calligraphy Units',
  'Food Units',
  'Medical Units',
  'Junk Units',
  'Artifice Units',
] as const;

/** A facilities-item material unit key. */
export type LyrianFacilityMaterialKey = (typeof LYRIAN_FACILITY_MATERIAL_KEYS)[number];

/** One level's listed cost: "Labor Required: N labor points" + material units. */
export interface LyrianFacilityLevelCost {
  laborPoints: number;
  materials: Partial<Record<LyrianFacilityMaterialKey, number>>;
}

/** A canonical facility (the 13-entry list, L1430-1431). */
export interface LyrianFacilityDefinition {
  /** Stable kebab-case id. */
  id: string;
  /** Canonical name (rulebook list / Effects heading). */
  name: string;
  /** Alternate names (rulebook list variants + the facilities item sheet). */
  aliases: readonly string[];
  /** Verbatim "List of facilities" entry (L1430-1431). */
  listing: string;
  /**
   * Verbatim Effects-section effect text (L1432-1478). Null when the
   * rulebook carries no Effects entry for the facility (Greenhouse).
   */
  effect: string | null;
  /**
   * "Uses : a/b/c" per level (L1434-1478). Null for slot-based facilities:
   * the Stable lists "Slots : 2/4/6" instead, the Greenhouse lists no Uses.
   */
  usesPerInterlude: readonly [number, number, number] | null;
  /** Stable animal storage slots per level ("Slots : 2/4/6"); [0,0,0] elsewhere. */
  storageSlots: readonly [number, number, number];
  /**
   * Numeric per-level facility bonus: crafting workshops "+2/+4/+6 ... to
   * the respective crafting skill", the appraiser "+10/+20/+30", the dojo
   * "an additional 1/2/4 people". Null where the effect is not numeric.
   */
  bonusPerLevel: readonly [number, number, number] | null;
  /**
   * "The cost of these facilities are listed in the facilities item on the
   * item page. The cost listed there for level 2 and 3 assume that the
   * previous level has already been added." (L1428) — the listed cost of
   * each level, step-by-step included ("no additional cost").
   */
  costs: readonly [LyrianFacilityLevelCost, LyrianFacilityLevelCost, LyrianFacilityLevelCost];
}

/**
 * The Crafting Workshop/Atelier effect, shared by all five workshops and
 * ateliers (one Effects entry covers them, L1434-1438).
 */
const CRAFTING_WORKSHOP_EFFECT =
  'Gives a +2/+4/+6 facility bonus to the respective crafting skill.';

/**
 * The 13 canonical facilities in rulebook list order (L1430-1431). Costs are
 * the facilities item's per-level listings (labor points + material units,
 * verbatim keys). Uses/bonuses are the Effects-section values (L1432-1478).
 */
export const FACILITY_CATALOG: readonly LyrianFacilityDefinition[] = [
  {
    id: 'alchemy-atelier',
    name: 'Alchemy Atelier',
    aliases: [],
    listing: 'Alchemy Atelier (Facility bonus)',
    effect: CRAFTING_WORKSHOP_EFFECT,
    usesPerInterlude: [2, 3, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [2, 4, 6],
    costs: [
      { laborPoints: 450, materials: { 'Alchemy Units': 12000, 'Iron Units': 6000, 'Magical Fuel Units': 3600, 'Lumber Units': 2400 } },
      { laborPoints: 900, materials: { 'Alchemy Units': 24000, 'Iron Units': 12000, 'Magical Fuel Units': 7200, 'Lumber Units': 4800 } },
      { laborPoints: 1350, materials: { 'Alchemy Units': 36000, 'Iron Units': 18000, 'Magical Fuel Units': 10800, 'Lumber Units': 7200 } },
    ],
  },
  {
    id: 'carpentry-workshop',
    name: 'Carpentry Workshop',
    aliases: [],
    listing: 'Carpentry Workshop (Facility bonus)',
    effect: CRAFTING_WORKSHOP_EFFECT,
    usesPerInterlude: [2, 3, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [2, 4, 6],
    costs: [
      { laborPoints: 450, materials: { 'Lumber Units': 15600, 'Iron Units': 4800, 'Alchemy Units': 2400, 'Calligraphy Units': 1200 } },
      { laborPoints: 900, materials: { 'Lumber Units': 31200, 'Iron Units': 9600, 'Alchemy Units': 4800, 'Calligraphy Units': 2400 } },
      { laborPoints: 1350, materials: { 'Lumber Units': 46800, 'Iron Units': 14400, 'Alchemy Units': 7200, 'Calligraphy Units': 3600 } },
    ],
  },
  {
    id: 'blacksmith-workshop',
    name: 'Blacksmith Workshop',
    aliases: ['Blacksmithing Workshop'],
    listing: 'Blacksmith Workshop (Facility bonus)',
    effect: CRAFTING_WORKSHOP_EFFECT,
    usesPerInterlude: [2, 3, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [2, 4, 6],
    costs: [
      { laborPoints: 450, materials: { 'Iron Units': 10800, 'Lumber Units': 7200, 'Alchemy Units': 3600, 'Magical Fuel Units': 2400 } },
      { laborPoints: 900, materials: { 'Iron Units': 21600, 'Lumber Units': 14400, 'Alchemy Units': 7200, 'Magical Fuel Units': 4800 } },
      { laborPoints: 1350, materials: { 'Iron Units': 32400, 'Lumber Units': 21600, 'Alchemy Units': 10800, 'Magical Fuel Units': 7200 } },
    ],
  },
  {
    id: 'professional-kitchen',
    name: 'Professional Kitchen',
    aliases: [],
    listing: 'Professional Kitchen (Facility bonus)',
    effect: CRAFTING_WORKSHOP_EFFECT,
    usesPerInterlude: [2, 3, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [2, 4, 6],
    costs: [
      { laborPoints: 450, materials: { 'Iron Units': 9600, 'Food Units': 6000, 'Lumber Units': 4800, 'Alchemy Units': 2400, 'Magical Fuel Units': 1200 } },
      { laborPoints: 900, materials: { 'Iron Units': 19200, 'Food Units': 12000, 'Lumber Units': 9600, 'Alchemy Units': 4800, 'Magical Fuel Units': 2400 } },
      { laborPoints: 1350, materials: { 'Iron Units': 28800, 'Food Units': 18000, 'Lumber Units': 14400, 'Alchemy Units': 7200, 'Magical Fuel Units': 3600 } },
    ],
  },
  {
    id: 'artificer-atelier',
    name: 'Artificer Atelier',
    aliases: ["Artificer's Atelier"],
    listing: 'Artificer Atelier (Facility bonus)',
    effect: CRAFTING_WORKSHOP_EFFECT,
    usesPerInterlude: [2, 3, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [2, 4, 6],
    costs: [
      { laborPoints: 450, materials: { 'Magical Fuel Units': 9600, 'Alchemy Units': 7200, 'Iron Units': 3600, 'Calligraphy Units': 2400, 'Lumber Units': 1200 } },
      { laborPoints: 900, materials: { 'Magical Fuel Units': 19200, 'Alchemy Units': 14400, 'Iron Units': 7200, 'Calligraphy Units': 4800, 'Lumber Units': 2400 } },
      { laborPoints: 1350, materials: { 'Magical Fuel Units': 28800, 'Alchemy Units': 21600, 'Iron Units': 10800, 'Calligraphy Units': 7200, 'Lumber Units': 3600 } },
    ],
  },
  {
    id: 'infirmary',
    name: 'Infirmary',
    aliases: [],
    listing: 'Infirmary (Can heal injuries for EP).',
    effect: 'Allows the user to treat their own injury as an errand action.',
    usesPerInterlude: [2, 4, 6],
    storageSlots: [0, 0, 0],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 180, materials: { 'Lumber Units': 2688, 'Alchemy Units': 1920, 'Iron Units': 1920, 'Medical Units': 1920, 'Junk Units': 1152 } },
      { laborPoints: 180, materials: { 'Lumber Units': 2688, 'Alchemy Units': 1920, 'Iron Units': 1920, 'Medical Units': 1920, 'Junk Units': 1152 } },
      { laborPoints: 360, materials: { 'Lumber Units': 5376, 'Alchemy Units': 3840, 'Iron Units': 3840, 'Medical Units': 3840, 'Junk Units': 2304 } },
    ],
  },
  {
    id: 'shrine',
    name: 'Shrine',
    aliases: ['Meditation Garden', 'Meditation Garden / Shrine'],
    listing:
      'Meditation Garden / Shrine: Changes Rest Action to give double the mana. ' +
      'Does not stack with the Tub/Sauna.',
    effect: 'When taking the rest action, the temp mana gained is doubled.',
    usesPerInterlude: [5, 10, 20],
    storageSlots: [0, 0, 0],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 570, materials: { 'Lumber Units': 12160, 'Alchemy Units': 9120, 'Calligraphy Units': 6080, 'Magical Fuel Units': 3040 } },
      { laborPoints: 570, materials: { 'Lumber Units': 12160, 'Alchemy Units': 9120, 'Calligraphy Units': 6080, 'Magical Fuel Units': 3040 } },
      { laborPoints: 1140, materials: { 'Lumber Units': 24320, 'Alchemy Units': 18240, 'Calligraphy Units': 12160, 'Magical Fuel Units': 6080 } },
    ],
  },
  {
    id: 'sauna',
    name: 'Sauna',
    aliases: ['Artifice Heatstone Tub', 'Artifice Heatstone Tub or Sauna', 'Heatstone Tub'],
    listing:
      'Artifice Heatstone Tub or Sauna: Changes Rest Action to give double the HP. ' +
      'Does not stack with Garden/Shrine',
    effect: 'When taking the rest action, the temp HP gained is doubled.',
    usesPerInterlude: [5, 10, 20],
    storageSlots: [0, 0, 0],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 570, materials: { 'Lumber Units': 15200, 'Alchemy Units': 7600, 'Magical Fuel Units': 4560, 'Iron Units': 3040 } },
      { laborPoints: 570, materials: { 'Lumber Units': 15200, 'Alchemy Units': 7600, 'Magical Fuel Units': 4560, 'Iron Units': 3040 } },
      { laborPoints: 1140, materials: { 'Lumber Units': 30400, 'Alchemy Units': 15200, 'Magical Fuel Units': 9120, 'Iron Units': 6080 } },
    ],
  },
  {
    id: 'greenhouse',
    name: 'Greenhouse',
    aliases: ['Serene Garden', 'Greenhouse / Serene Garden'],
    listing: 'Greenhouse / Serene Garden (Facility Bonus)',
    // Listed "(Facility Bonus)" but carries NO Effects entry in v0.13.3 —
    // no canon Uses/effect until a future version defines one.
    effect: null,
    usesPerInterlude: null,
    storageSlots: [0, 0, 0],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 150, materials: { 'Lumber Units': 3200, 'Alchemy Units': 1600, 'Food Units': 1200, 'Iron Units': 800, 'Magical Fuel Units': 800, 'Calligraphy Units': 400 } },
      { laborPoints: 150, materials: { 'Lumber Units': 3200, 'Alchemy Units': 1600, 'Food Units': 1200, 'Iron Units': 800, 'Magical Fuel Units': 800, 'Calligraphy Units': 400 } },
      { laborPoints: 150, materials: { 'Lumber Units': 3200, 'Alchemy Units': 1600, 'Food Units': 1200, 'Iron Units': 800, 'Magical Fuel Units': 800, 'Calligraphy Units': 400 } },
    ],
  },
  {
    id: 'stable',
    name: 'Stable',
    aliases: [],
    listing: "Stable (Store a mount so it doesn't have to be with you)",
    effect:
      'People can store animals/mounts in the stable with each large animal taking up a slot. ' +
      'Two medium animals of the same kind may share 1 slot and 4 small animals of the same kind ' +
      'may share 1 slot.',
    // "Slots : 2/4/6" — storage capacity, not per-interlude uses.
    usesPerInterlude: null,
    storageSlots: [2, 4, 6],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 120, materials: { 'Lumber Units': 3840, 'Iron Units': 1280, 'Alchemy Units': 640, 'Food Units': 640 } },
      { laborPoints: 120, materials: { 'Lumber Units': 3840, 'Iron Units': 1280, 'Alchemy Units': 640, 'Food Units': 640 } },
      { laborPoints: 120, materials: { 'Lumber Units': 3840, 'Iron Units': 1280, 'Alchemy Units': 640, 'Food Units': 640 } },
    ],
  },
  {
    id: 'shop',
    name: 'Shop',
    aliases: [],
    listing: 'Shop (Sell things to NPCs)',
    effect: 'The user is able to use the Open Shop IP action without spending an IP.',
    usesPerInterlude: [1, 2, 4],
    storageSlots: [0, 0, 0],
    bonusPerLevel: null,
    costs: [
      { laborPoints: 150, materials: { 'Lumber Units': 2800, 'Calligraphy Units': 2400, 'Iron Units': 1600, 'Alchemy Units': 800, 'Food Units': 400 } },
      { laborPoints: 150, materials: { 'Lumber Units': 2800, 'Calligraphy Units': 2400, 'Iron Units': 1600, 'Alchemy Units': 800, 'Food Units': 400 } },
      { laborPoints: 300, materials: { 'Lumber Units': 5600, 'Calligraphy Units': 4800, 'Iron Units': 3200, 'Alchemy Units': 1600, 'Food Units': 800 } },
    ],
  },
  {
    id: 'dojo',
    name: 'Dojo',
    aliases: [],
    listing: 'Dojo (Can train multiple people instead of one when doing the mentor action.)',
    effect: 'Allows the user to mentor an additional 1/2/4 people at the same time.',
    usesPerInterlude: [1, 1, 1],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [1, 2, 4],
    costs: [
      { laborPoints: 150, materials: { 'Lumber Units': 4000, 'Iron Units': 2000, 'Calligraphy Units': 1200, 'Alchemy Units': 800 } },
      { laborPoints: 150, materials: { 'Lumber Units': 4000, 'Iron Units': 2000, 'Calligraphy Units': 1200, 'Alchemy Units': 800 } },
      { laborPoints: 300, materials: { 'Lumber Units': 8000, 'Iron Units': 4000, 'Calligraphy Units': 2400, 'Alchemy Units': 1600 } },
    ],
  },
  {
    id: 'appraisers-workshop',
    name: "Appraiser's Workshop",
    aliases: [],
    listing: "Appraiser's Workshop (Facility Bonus)",
    effect:
      'Gives a +10/+20/+30 facility bonus when taking the appraise interlude action in town. ' +
      'In addition, you may appraise a single item for an EP as a use of the workshop.',
    usesPerInterlude: [2, 4, 6],
    storageSlots: [0, 0, 0],
    bonusPerLevel: [10, 20, 30],
    costs: [
      { laborPoints: 120, materials: { 'Alchemy Units': 2560, 'Calligraphy Units': 1600, 'Artifice Units': 1280, 'Iron Units': 640, 'Lumber Units': 320 } },
      { laborPoints: 360, materials: { 'Alchemy Units': 7680, 'Calligraphy Units': 4800, 'Artifice Units': 3840, 'Iron Units': 1920, 'Lumber Units': 960 } },
      { laborPoints: 600, materials: { 'Alchemy Units': 12800, 'Calligraphy Units': 8000, 'Artifice Units': 6400, 'Iron Units': 3200, 'Lumber Units': 1600 } },
    ],
  },
];

function normalizeFacilityKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Resolve a facility by id, canonical name or alias; throws on unknown. */
export function getFacilityDefinition(query: string): LyrianFacilityDefinition {
  const needle = normalizeFacilityKey(query);
  for (const facility of FACILITY_CATALOG) {
    const candidates = [facility.id, facility.name, ...facility.aliases];
    if (candidates.some((candidate) => normalizeFacilityKey(candidate) === needle)) {
      return facility;
    }
  }
  throw new Error(
    `Unknown facility "${query}" — known facilities: ` +
    `${FACILITY_CATALOG.map((facility) => facility.id).join(', ')}.`,
  );
}

// ---------------------------------------------------------------------------
// Facilities — installation, use counters, interlude reset
// ---------------------------------------------------------------------------

/**
 * "a house must be at least small size to fit a level 2 facility and at
 * least medium size to fit a level 3 one" (L1424) — index-aligned with
 * facility levels 1-3.
 */
export const FACILITY_LEVEL_MIN_HOUSE_SIZE: readonly [PlotSize, PlotSize, PlotSize] = [
  'tiny',
  'small',
  'medium',
];

/** An installed facility and its per-interlude use counter. */
export interface LyrianInstalledFacility {
  facilityId: string;
  level: LyrianFacilityLevel;
  /**
   * Remaining uses this interlude phase. Slot-based facilities (Stable)
   * start at their slot count — storing an animal consumes a slot.
   */
  usesRemaining: number;
  /**
   * Actors that consumed a use this interlude ("only 2 people can use it
   * per interlude phase", L1426) — narrative ledger, not a canon limit.
   */
  usedBy: string[];
}

/** The facilities ledger attached to a finished house. */
export interface LyrianHouseFacilitiesState {
  houseSize: PlotSize;
  /** "A house that is finished can hold facilities based on the size." (L1406). */
  houseComplete: boolean;
  facilities: LyrianInstalledFacility[];
}

export interface LyrianHouseFacilitiesStateInput {
  houseSize: PlotSize;
  /** Defaults to false — facilities need a finished house (L1406). */
  houseComplete?: boolean;
}

/** Start an empty facilities ledger for a house. */
export function createHouseFacilitiesState(
  input: LyrianHouseFacilitiesStateInput,
): LyrianHouseFacilitiesState {
  return {
    houseSize: assertPlotSize(input.houseSize),
    houseComplete: input.houseComplete ?? false,
    facilities: [],
  };
}

/** The listed cost for the installed/upgraded level (payment is caller-side). */
export interface LyrianFacilityChangeResult {
  state: LyrianHouseFacilitiesState;
  facility: LyrianInstalledFacility;
  cost: LyrianFacilityLevelCost;
  details: string;
}

function initialUses(definition: LyrianFacilityDefinition, level: LyrianFacilityLevel): number {
  return definition.usesPerInterlude?.[level - 1] ?? definition.storageSlots[level - 1];
}

function assertFacilityLevelForHouse(
  definition: LyrianFacilityDefinition,
  houseSize: PlotSize,
  level: LyrianFacilityLevel,
): void {
  const minSize = FACILITY_LEVEL_MIN_HOUSE_SIZE[level - 1];
  if (PLOT_SIZES.indexOf(houseSize) < PLOT_SIZES.indexOf(minSize)) {
    throw new Error(
      `A house must be at least ${minSize} size to fit a level ${level} ` +
      `${definition.name} (L1424); the house is ${houseSize}.`,
    );
  }
}

export interface LyrianInstallFacilityInput {
  /** Facility id, canonical name or alias. */
  facilityId: string;
  /** Install at a level directly (default 1); the listed level cost applies. */
  level?: LyrianFacilityLevel;
}

/**
 * Install a facility into a finished house: one slot per facility
 * regardless of level (L1424), slot limits by house size (L1408), level
 * gated on house size (L1424). Returns the new ledger + the listed cost.
 */
export function installFacility(
  state: LyrianHouseFacilitiesState,
  input: LyrianInstallFacilityInput,
): LyrianFacilityChangeResult {
  const definition = getFacilityDefinition(input.facilityId);
  const level = input.level ?? 1;
  if (!Number.isInteger(level) || level < 1 || level > 3) {
    throw new Error(
      `Facility level must be 1-3 ("Each facility can have up to 3 levels", L1424); got ${input.level}.`,
    );
  }
  if (!state.houseComplete) {
    throw new Error(
      `"A house that is finished can hold facilities based on the size." ` +
      `(L1406) — the ${state.houseSize} house is not finished yet.`,
    );
  }
  assertFacilityLevelForHouse(definition, state.houseSize, level);
  if (state.facilities.some((facility) => facility.facilityId === definition.id)) {
    throw new Error(
      `A ${definition.name} is already installed — one slot per facility ` +
      `"regardless of facility level" (L1424).`,
    );
  }
  const slotLimit = getFacilitySlotLimit(state.houseSize);
  if (state.facilities.length >= slotLimit) {
    throw new Error(
      `No free facility slot: a ${state.houseSize} house holds ${slotLimit} ` +
      `(L1408), all ${state.facilities.length} in use.`,
    );
  }
  const facility: LyrianInstalledFacility = {
    facilityId: definition.id,
    level,
    usesRemaining: initialUses(definition, level),
    usedBy: [],
  };
  return {
    state: { ...state, facilities: [...state.facilities, facility] },
    facility,
    cost: definition.costs[level - 1],
    details:
      `Installed ${definition.name} level ${level} in the ${state.houseSize} house ` +
      `(${facility.usesRemaining} use(s) this interlude). Listed cost: ` +
      `${definition.costs[level - 1].laborPoints} labor points + materials (L1428).`,
  };
}

export interface LyrianUpgradeFacilityInput {
  /** Facility id, canonical name or alias. */
  facilityId: string;
}

/**
 * Step a facility up one level (max 3, L1424). The house size must fit the
 * NEW level (L1424); no new slot is needed ("they only take up 1 slot
 * regardless of facility level"). The listed cost of the new level is the
 * canon price — "no additional cost for going step by step" (L1428).
 * Design call: the use counter refreshes to the new level's Uses.
 */
export function upgradeFacility(
  state: LyrianHouseFacilitiesState,
  input: LyrianUpgradeFacilityInput,
): LyrianFacilityChangeResult {
  const definition = getFacilityDefinition(input.facilityId);
  const installed = state.facilities.find(
    (facility) => facility.facilityId === definition.id,
  );
  if (!installed) {
    throw new Error(
      `The ${definition.name} is not installed — upgrade it first.`,
    );
  }
  if (installed.level >= 3) {
    throw new Error(
      `The ${definition.name} is already at the maximum level 3 ` +
      `("Each facility can have up to 3 levels", L1424).`,
    );
  }
  const nextLevel = (installed.level + 1) as LyrianFacilityLevel;
  assertFacilityLevelForHouse(definition, state.houseSize, nextLevel);
  const facility: LyrianInstalledFacility = {
    facilityId: definition.id,
    level: nextLevel,
    usesRemaining: initialUses(definition, nextLevel),
    usedBy: [],
  };
  const cost = definition.costs[nextLevel - 1];
  return {
    state: {
      ...state,
      facilities: state.facilities.map((entry) =>
        entry.facilityId === definition.id ? facility : entry,
      ),
    },
    facility,
    cost,
    details:
      `Upgraded ${definition.name} to level ${nextLevel} ` +
      `(${facility.usesRemaining} use(s) this interlude). Listed cost: ` +
      `${cost.laborPoints} labor points + materials (L1428).`,
  };
}

export interface LyrianUseFacilityInput {
  /** Facility id, canonical name or alias. */
  facilityId: string;
  /** Actor consuming the use — recorded in usedBy (L1426). */
  actorId?: string;
}

export interface LyrianUseFacilityResult {
  state: LyrianHouseFacilitiesState;
  facilityId: string;
  /** Uses remaining AFTER this consumption. */
  usesRemaining: number;
  details: string;
}

/**
 * Spend one use of a facility ("A level 1 blacksmithing workshop has 2 uses
 * ... only 2 people can use it per interlude phase", L1426). Exhausted
 * facilities make future users wait for the next interlude phase;
 * resetInterludeFacilityUses restores the counters.
 */
export function useFacility(
  state: LyrianHouseFacilitiesState,
  input: LyrianUseFacilityInput,
): LyrianUseFacilityResult {
  const definition = getFacilityDefinition(input.facilityId);
  const installed = state.facilities.find(
    (facility) => facility.facilityId === definition.id,
  );
  if (!installed) {
    throw new Error(
      `The ${definition.name} is not installed — nothing to use.`,
    );
  }
  if (installed.usesRemaining <= 0) {
    throw new Error(
      definition.usesPerInterlude === null
        ? `The ${definition.name} has no remaining uses this interlude ` +
          `(slot-based facility, L1430 list + Slots entry).`
        : `The ${definition.name} has no uses remaining this interlude — ` +
          `"any future people that want to use it have to wait for the next ` +
          `week" (L1426); resetInterludeFacilityUses starts the next phase.`,
    );
  }
  const usesRemaining = installed.usesRemaining - 1;
  const usedBy = input.actorId
    ? [...installed.usedBy, input.actorId]
    : installed.usedBy;
  const facility: LyrianInstalledFacility = { ...installed, usesRemaining, usedBy };
  return {
    state: {
      ...state,
      facilities: state.facilities.map((entry) =>
        entry.facilityId === definition.id ? facility : entry,
      ),
    },
    facilityId: definition.id,
    usesRemaining,
    details:
      `${definition.name} used${input.actorId ? ` by ${input.actorId}` : ''} — ` +
      `${usesRemaining} use(s) remaining this interlude.`,
  };
}

/**
 * Start the next interlude phase: every per-interlude use counter resets to
 * its level's Uses and the usedBy ledger clears. Slot-based facilities
 * (Stable slots, Greenhouse's missing Uses) are untouched — their counters
 * are capacity, not per-interlude uses.
 */
export function resetInterludeFacilityUses(
  state: LyrianHouseFacilitiesState,
): LyrianHouseFacilitiesState {
  return {
    ...state,
    facilities: state.facilities.map((facility) => {
      const definition = getFacilityDefinition(facility.facilityId);
      if (definition.usesPerInterlude === null) return facility;
      return {
        ...facility,
        usesRemaining: definition.usesPerInterlude[facility.level - 1],
        usedBy: [],
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Raising Animals (L1020-1042)
// ---------------------------------------------------------------------------

/**
 * The raising arc: egg -> hatched (husbandry check) -> mature (Growth
 * Potion) -> trained (husbandry check x requiredTrainings). "Players can
 * find eggs, young or wild animals in their adventures and may want to
 * raise these into a mount they can ride into battle." (L1022)
 */
export type AnimalRaisingStage = 'egg' | 'hatched' | 'mature' | 'trained';

/** Per-animal raising ledger (IP spend + attempt counters). */
export interface LyrianAnimalRaisingState {
  animalId: string;
  name: string;
  /** "the type of animal the egg is from" — drives the check DC (caller-side). */
  species?: string;
  stage: AnimalRaisingStage;
  /** Total interlude points spent on this animal (hatching/growing/training). */
  ipSpent: number;
  /** "Some eggs may take multiple IP.." (L1032). */
  hatchAttempts: number;
  /** Growth Potions administered (L1036). */
  growthPotionsUsed: number;
  trainingAttempts: number;
  /** "amount of training times will vary depending on the animal" (L1042). */
  trainingsCompleted: number;
}

export interface LyrianAnimalRaisingStateInput {
  animalId: string;
  name: string;
  species?: string;
  /**
   * Young or wild animals skip hatching ("Players can find eggs, young or
   * wild animals", L1022) — start them at a later stage. Default 'egg'.
   */
  stage?: AnimalRaisingStage;
}

/** Start a raising ledger (an egg by default). */
export function createAnimalRaisingState(
  input: LyrianAnimalRaisingStateInput,
): LyrianAnimalRaisingState {
  if (!input.animalId || !input.name) {
    throw new Error('createAnimalRaisingState requires animalId and name.');
  }
  return {
    animalId: input.animalId,
    name: input.name,
    species: input.species,
    stage: input.stage ?? 'egg',
    ipSpent: 0,
    hatchAttempts: 0,
    growthPotionsUsed: 0,
    trainingAttempts: 0,
    trainingsCompleted: 0,
  };
}

/**
 * An animal husbandry check as the P5.1 resolver takes it (skill + DC are
 * forced by the raising functions — "making an animal husbandry check",
 * L1028/L1040).
 */
export type LyrianAnimalHusbandryCheckInput = Omit<LyrianSkillCheckInput, 'skill' | 'dc'>;

function resolveHusbandryCheck(
  check: LyrianAnimalHusbandryCheckInput,
  dc: number,
): LyrianSkillCheckResult {
  return resolveSkillCheck({ ...check, skill: 'animal_husbandry', dc });
}

export interface LyrianHatchEggInput {
  /** "something like a Stables facility building is required" (L1024). */
  hasStablesFacility: boolean;
  /** "The difficulty of this depends heavily on the type of animal the egg is from." (L1028). */
  dc: number;
  /** The character's animal husbandry check state. */
  check: LyrianAnimalHusbandryCheckInput;
}

export interface LyrianHatchEggResult {
  state: LyrianAnimalRaisingState;
  hatched: boolean;
  check: LyrianSkillCheckResult;
  /** Always 1 — "by spending an IP" (L1028), success or failure. */
  ipSpent: number;
  details: string;
}

/**
 * Hatch an egg: 1 IP + an animal husbandry check in a stables facility.
 * "On a successful check, the egg hatches." (L1030) A failure keeps the egg
 * — "Some eggs may take multiple IP.." (L1032) — so the attempt can repeat.
 */
export function hatchEgg(
  state: LyrianAnimalRaisingState,
  input: LyrianHatchEggInput,
): LyrianHatchEggResult {
  if (state.stage !== 'egg') {
    throw new Error(
      `Only an egg can be hatched (the ${state.name} is '${state.stage}') — ` +
      `"On a successful check, the egg hatches." (L1030).`,
    );
  }
  if (!input.hasStablesFacility) {
    throw new Error(
      `"Eggs must be hatched in a stables facility" (L1028) — no Stables ` +
      `facility is available.`,
    );
  }
  const check = resolveHusbandryCheck(input.check, input.dc);
  const hatched = check.success;
  const nextState: LyrianAnimalRaisingState = {
    ...state,
    stage: hatched ? 'hatched' : 'egg',
    ipSpent: state.ipSpent + 1,
    hatchAttempts: state.hatchAttempts + 1,
  };
  return {
    state: nextState,
    hatched,
    check,
    ipSpent: 1,
    details: hatched
      ? `The ${state.name} egg hatched (animal husbandry ${check.total} vs DC${input.dc}, L1030).`
      : `The ${state.name} egg did not hatch (animal husbandry ${check.total} vs DC${input.dc}) — ` +
        `"Some eggs may take multiple IP.." (L1032). 1 IP spent.`,
  };
}

export interface LyrianGrowAnimalInput {
  /** "something like a Stables facility building is required" (L1024). */
  hasStablesFacility: boolean;
}

export interface LyrianGrowAnimalResult {
  state: LyrianAnimalRaisingState;
  /** Always 1 — "by spending an IP" (L1036). */
  ipSpent: number;
  details: string;
}

/**
 * Grow a hatched animal to maturity: "it must be given a Growth potion by
 * spending an IP" (L1036). No check — the Growth Potion (catalog item
 * `growth-potion`, 1100 Clim) does the work; its identity/cost is
 * caller-side and the engine counts growthPotionsUsed.
 */
export function growAnimal(
  state: LyrianAnimalRaisingState,
  input: LyrianGrowAnimalInput,
): LyrianGrowAnimalResult {
  if (state.stage !== 'hatched') {
    throw new Error(
      `Growing requires a hatched animal (the ${state.name} is '${state.stage}') — ` +
      `"For such an animal to be able to be ridden, it must be given a Growth ` +
      `potion by spending an IP." (L1036).`,
    );
  }
  if (!input.hasStablesFacility) {
    throw new Error(
      `Raising happens at the stables facility (L1024) — no Stables facility ` +
      `is available.`,
    );
  }
  const nextState: LyrianAnimalRaisingState = {
    ...state,
    stage: 'mature',
    ipSpent: state.ipSpent + 1,
    growthPotionsUsed: state.growthPotionsUsed + 1,
  };
  return {
    state: nextState,
    ipSpent: 1,
    details:
      `The ${state.name} was given a Growth Potion (1100 Clim) and 1 IP was ` +
      `spent — it reached maturity and can now be ridden (L1036).`,
  };
}

export interface LyrianTrainAnimalInput {
  /** "something like a Stables facility building is required" (L1024). */
  hasStablesFacility: boolean;
  /** "the difficulty ... will vary depending on the animal you are attempting to train" (L1042). */
  dc: number;
  /** The character's animal husbandry check state. */
  check: LyrianAnimalHusbandryCheckInput;
  /**
   * "amount of training times will vary depending on the animal" (L1042) —
   * successful trainings required before the creature counts as trained.
   * Default 1.
   */
  requiredTrainings?: number;
}

export interface LyrianTrainAnimalResult {
  state: LyrianAnimalRaisingState;
  /** This attempt's animal husbandry check succeeded. */
  trained: boolean;
  /** trainingsCompleted reached requiredTrainings — the creature is trained. */
  fullyTrained: boolean;
  check: LyrianSkillCheckResult;
  /** Always 1 — "by spending another IP" (L1040). */
  ipSpent: number;
  details: string;
}

/**
 * Train a mature creature: "another IP and ... another animal husbandry
 * check" (L1040). The number of successful trainings varies per animal
 * (L1042) — requiredTrainings (default 1) gates the trained stage.
 */
export function trainAnimal(
  state: LyrianAnimalRaisingState,
  input: LyrianTrainAnimalInput,
): LyrianTrainAnimalResult {
  if (state.stage !== 'mature') {
    throw new Error(
      `Training requires a mature animal (the ${state.name} is '${state.stage}') — ` +
      `"Finally, a creature must be trained by spending another IP and making ` +
      `another animal husbandry check." (L1040).`,
    );
  }
  if (!input.hasStablesFacility) {
    throw new Error(
      `Raising happens at the stables facility (L1024) — no Stables facility ` +
      `is available.`,
    );
  }
  const required = input.requiredTrainings ?? 1;
  if (!Number.isInteger(required) || required < 1) {
    throw new Error(
      `requiredTrainings must be a positive integer; got ${input.requiredTrainings}.`,
    );
  }
  const check = resolveHusbandryCheck(input.check, input.dc);
  const trainingsCompleted = state.trainingsCompleted + (check.success ? 1 : 0);
  const fullyTrained = trainingsCompleted >= required;
  const nextState: LyrianAnimalRaisingState = {
    ...state,
    stage: fullyTrained ? 'trained' : 'mature',
    ipSpent: state.ipSpent + 1,
    trainingAttempts: state.trainingAttempts + 1,
    trainingsCompleted,
  };
  return {
    state: nextState,
    trained: check.success,
    fullyTrained,
    check,
    ipSpent: 1,
    details: check.success
      ? `The ${state.name} completed a training (animal husbandry ${check.total} ` +
        `vs DC${input.dc}) — ${trainingsCompleted}/${required} trainings done.`
      : `The ${state.name} failed a training (animal husbandry ${check.total} ` +
        `vs DC${input.dc}) — 1 IP spent, ${trainingsCompleted}/${required} trainings done.`,
  };
}