/**
 * Lyrian Chronicles v0.13.3 — Housing, Facilities & Raising Animals engine
 * tests (P10.4).
 *
 * Canon: rulebook-0.13.3.md § "Items & Equipment > Housing" (L1390-1478) and
 * § "Interlude > Raising Animals" (L1020-1042), plus the committed runtime
 * catalog (config/lyrian-v0.13.3-runtime.json):
 * - rulebook lore entries: rulebook-plot-costs, rulebook-house-costs,
 *   rulebook-upgrading-a-house, rulebook-facilities, the eight Effects
 *   entries, and rulebook-hatching-an-egg / rulebook-growing-it /
 *   rulebook-training-it.
 * - the "facilities" item (slug facilities, Crafting/Materials) carries the
 *   per-facility Level 1-3 costs ("The cost of these facilities are listed in
 *   the facilities item on the item page.", L1428).
 * - the "growth-potion" item (1100 Clim) for the Growing it step.
 *
 * The verbatim-canon block at the bottom pins the collapsed wiki export
 * (rulebook-0.13.3.md) and self-skips on CI, which only checks out the repo.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findLyrianItem, getLyrianCatalog } from '../../../src/content/lyrian-catalog';
import {
  FACILITY_CATALOG,
  FACILITY_LEVEL_MIN_HOUSE_SIZE,
  FACILITY_SLOTS_BY_HOUSE_SIZE,
  LYRIAN_HOUSE_COSTS,
  PLOT_LOCATIONS,
  PLOT_PRICES,
  PLOT_SIZES,
  contributeHouseConstruction,
  createAnimalRaisingState,
  createHouseFacilitiesState,
  createHouseProject,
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
  type LyrianAnimalRaisingState,
  type LyrianHouseFacilitiesState,
  type LyrianHouseProjectState,
} from '../../../src/engine/lyrian/housing';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const catalog = getLyrianCatalog();

const loreBody = (id: string): string => {
  const entry = catalog.lore.find((lore) => lore.id === id);
  if (!entry) throw new Error(`missing catalog lore entry: ${id}`);
  return entry.body;
};

/** Collapse whitespace (the wiki export uses U+00A0 and doubled spaces). */
const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

const slugify = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Parse the PLOT COSTS lore table ("Middle of Nowhere | 3000 | ..."). */
function parsePlotCostsLore(body: string): Record<string, Record<string, number>> {
  const parsed: Record<string, Record<string, number>> = {};
  let sizeColumns: string[] = [];
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line.includes(' | ')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells[0].includes('/')) {
      // Header: "Location/House Size | Tiny | Small | Medium | Large | Estate"
      sizeColumns = cells.slice(1).map((cell) => slugify(cell));
      continue;
    }
    const location = slugify(cells[0]);
    parsed[location] = {};
    cells.slice(1).forEach((cell, index) => {
      parsed[location][sizeColumns[index]] = Number(cell.replace(/,/g, ''));
    });
  }
  return parsed;
}

/**
 * Parse the HOUSE COSTS lore table
 * ("Tiny | 180 | 1200 Clim | 3 Weeks | 8000 | 2700 | 2700").
 */
function parseHouseCostsLore(
  body: string,
): Array<{
  size: string;
  craftingPoints: number;
  avgLaborCostClim: number;
  avgBuildingTimeWeeks: number;
  lumber: number;
  metal: number;
  alchemy: number;
}> {
  const rows: Array<{
    size: string;
    craftingPoints: number;
    avgLaborCostClim: number;
    avgBuildingTimeWeeks: number;
    lumber: number;
    metal: number;
    alchemy: number;
  }> = [];
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line.includes(' | ')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells[0].toLowerCase() === 'house size') continue; // header row
    rows.push({
      size: cells[0].toLowerCase(),
      craftingPoints: Number(cells[1]),
      avgLaborCostClim: Number(cells[2].replace(/[^0-9]/g, '')),
      avgBuildingTimeWeeks: Number(cells[3].replace(/[^0-9]/g, '')),
      lumber: Number(cells[4].replace(/,/g, '')),
      metal: Number(cells[5].replace(/,/g, '')),
      alchemy: Number(cells[6].replace(/,/g, '')),
    });
  }
  return rows;
}

/** Parse the facilities item description into per-level cost records. */
function parseFacilitiesItemDescription(
  description: string,
): Record<string, Record<number, { laborPoints: number; materials: Record<string, number> }>> {
  const parsed: Record<string, Record<number, { laborPoints: number; materials: Record<string, number> }>> = {};
  let currentFacility: string | null = null;
  let currentLevel: number | null = null;
  for (const rawLine of description.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const levelMatch = /^Level (\d)$/.exec(line);
    if (levelMatch) {
      currentLevel = Number(levelMatch[1]);
      parsed[currentFacility!] = parsed[currentFacility!] ?? {};
      parsed[currentFacility!][currentLevel] = { laborPoints: 0, materials: {} };
      continue;
    }
    const laborMatch = /^- Labor Required: ([\d,]+) labor points$/.exec(line);
    if (laborMatch && currentFacility && currentLevel) {
      parsed[currentFacility][currentLevel].laborPoints = Number(laborMatch[1].replace(/,/g, ''));
      continue;
    }
    const materialMatch = /^- ([A-Za-z ]+?) Units(?: \([^)]*\))?: ([\d,]+)$/.exec(line);
    if (materialMatch && currentFacility && currentLevel) {
      parsed[currentFacility][currentLevel].materials[`${materialMatch[1].trim()} Units`] = Number(
        materialMatch[2].replace(/,/g, ''),
      );
      continue;
    }
    // Anything else is a facility name heading.
    currentFacility = line;
    currentLevel = null;
  }
  return parsed;
}

/** Build a finished house project of the given size (test shortcut). */
function finishedProject(location: Parameters<typeof createHouseProject>[0]['location'], size: Parameters<typeof createHouseProject>[0]['size']): LyrianHouseProjectState {
  let state = createHouseProject({ location, size });
  const costs = LYRIAN_HOUSE_COSTS[size];
  state = contributeHouseConstruction(state, {
    craftingPoints: costs.craftingPoints,
    lumber: costs.lumber,
    metal: costs.metal,
    alchemy: costs.alchemy,
  });
  return state;
}

/** Facilities state with a finished house of the given size. */
function facilitiesState(
  houseSize: Parameters<typeof createHouseFacilitiesState>[0]['houseSize'],
): LyrianHouseFacilitiesState {
  return createHouseFacilitiesState({ houseSize, houseComplete: true });
}

// ---------------------------------------------------------------------------
// Plot pricing (rulebook L1394-1399)
// ---------------------------------------------------------------------------

describe('PLOT_PRICES — PLOT COSTS table (L1398)', () => {
  it('carries exactly the 6 canonical locations x 5 sizes', () => {
    expect(PLOT_LOCATIONS).toEqual([
      'middle-of-nowhere',
      'frontier-town',
      'countryside-town',
      'outskirts-major-city',
      'suburbs-major-city',
      'major-city-center',
    ]);
    expect(PLOT_SIZES).toEqual(['tiny', 'small', 'medium', 'large', 'estate']);
  });

  it('matches the rulebook-plot-costs lore table verbatim (all 30 cells)', () => {
    const lore = parsePlotCostsLore(loreBody('rulebook-plot-costs'));
    expect(Object.keys(lore)).toEqual([...PLOT_LOCATIONS]);
    for (const location of PLOT_LOCATIONS) {
      for (const size of PLOT_SIZES) {
        expect(lore[location][size]).toBe(PLOT_PRICES[location][size]);
      }
    }
  });

  it('pins the canonical table values', () => {
    expect(PLOT_PRICES['middle-of-nowhere']).toEqual({
      tiny: 3000, small: 7000, medium: 10000, large: 16000, estate: 32000,
    });
    expect(PLOT_PRICES['frontier-town']).toEqual({
      tiny: 7000, small: 15000, medium: 26000, large: 48000, estate: 96000,
    });
    expect(PLOT_PRICES['countryside-town']).toEqual({
      tiny: 11000, small: 23000, medium: 42000, large: 80000, estate: 160000,
    });
    expect(PLOT_PRICES['outskirts-major-city']).toEqual({
      tiny: 13000, small: 27000, medium: 50000, large: 96000, estate: 192000,
    });
    expect(PLOT_PRICES['suburbs-major-city']).toEqual({
      tiny: 18000, small: 37000, medium: 70000, large: 136000, estate: 272000,
    });
    expect(PLOT_PRICES['major-city-center']).toEqual({
      tiny: 28000, small: 57000, medium: 110000, large: 216000, estate: 432000,
    });
  });

  it('getPlotPrice resolves known cells and throws on unknown inputs', () => {
    expect(getPlotPrice('middle-of-nowhere', 'tiny')).toBe(3000);
    expect(getPlotPrice('major-city-center', 'estate')).toBe(432000);
    expect(getPlotPrice('suburbs-major-city', 'medium')).toBe(70000);
    expect(() => getPlotPrice('floating-island' as never, 'tiny')).toThrow(/floating-island/);
    expect(() => getPlotPrice('middle-of-nowhere', 'huge' as never)).toThrow(/huge/);
  });
});

// ---------------------------------------------------------------------------
// House costs & facility slot limits (rulebook L1400-1410)
// ---------------------------------------------------------------------------

describe('LYRIAN_HOUSE_COSTS — HOUSE COSTS table (L1400)', () => {
  it('matches the rulebook-house-costs lore table verbatim', () => {
    const lore = parseHouseCostsLore(loreBody('rulebook-house-costs'));
    expect(lore.map((row) => row.size)).toEqual([...PLOT_SIZES]);
    for (const row of lore) {
      expect(LYRIAN_HOUSE_COSTS[row.size as keyof typeof LYRIAN_HOUSE_COSTS]).toEqual({
        craftingPoints: row.craftingPoints,
        avgLaborCostClim: row.avgLaborCostClim,
        avgBuildingTimeWeeks: row.avgBuildingTimeWeeks,
        lumber: row.lumber,
        metal: row.metal,
        alchemy: row.alchemy,
      });
    }
  });

  it('pins the canonical table values', () => {
    expect(LYRIAN_HOUSE_COSTS.tiny).toEqual({
      craftingPoints: 180, avgLaborCostClim: 1200, avgBuildingTimeWeeks: 3,
      lumber: 8000, metal: 2700, alchemy: 2700,
    });
    expect(LYRIAN_HOUSE_COSTS.small).toEqual({
      craftingPoints: 360, avgLaborCostClim: 2400, avgBuildingTimeWeeks: 6,
      lumber: 16000, metal: 5400, alchemy: 5400,
    });
    expect(LYRIAN_HOUSE_COSTS.medium).toEqual({
      craftingPoints: 900, avgLaborCostClim: 6000, avgBuildingTimeWeeks: 15,
      lumber: 36000, metal: 12000, alchemy: 12000,
    });
    expect(LYRIAN_HOUSE_COSTS.large).toEqual({
      craftingPoints: 1700, avgLaborCostClim: 11500, avgBuildingTimeWeeks: 29,
      lumber: 78000, metal: 26000, alchemy: 26000,
    });
    expect(LYRIAN_HOUSE_COSTS.estate).toEqual({
      craftingPoints: 5100, avgLaborCostClim: 34000, avgBuildingTimeWeeks: 86,
      lumber: 153000, metal: 51000, alchemy: 51000,
    });
  });
});

describe('facility slots by house size (L1406-1408)', () => {
  it('is Tiny 1 / Small 2 / Medium 3 / Large 4 / Estate 6', () => {
    expect(FACILITY_SLOTS_BY_HOUSE_SIZE).toEqual({
      tiny: 1, small: 2, medium: 3, large: 4, estate: 6,
    });
    expect(getFacilitySlotLimit('estate')).toBe(6);
    expect(getFacilitySlotLimit('tiny')).toBe(1);
    expect(() => getFacilitySlotLimit('mansion' as never)).toThrow(/mansion/);
  });
});

// ---------------------------------------------------------------------------
// House construction ledger (rulebook L1402-1404)
// ---------------------------------------------------------------------------

describe('house construction ledger', () => {
  it('createHouseProject seeds the ledger from the HOUSE COSTS table', () => {
    const state = createHouseProject({ location: 'frontier-town', size: 'small' });
    expect(state.location).toBe('frontier-town');
    expect(state.size).toBe('small');
    expect(state.status).toBe('constructing');
    expect(state.requiredCraftingPoints).toBe(360);
    expect(state.requiredMaterials).toEqual({ lumber: 16000, metal: 5400, alchemy: 5400 });
    expect(state.contributedCraftingPoints).toBe(0);
    expect(state.contributedMaterials).toEqual({ lumber: 0, metal: 0, alchemy: 0 });
    expect(state.upgrade).toBeNull();
  });

  it('createHouseProject throws on unknown location/size', () => {
    expect(() => createHouseProject({ location: 'sky-castle' as never, size: 'tiny' })).toThrow(/sky-castle/);
    expect(() => createHouseProject({ location: 'frontier-town', size: 'huge' as never })).toThrow(/huge/);
  });

  it('a house craft cannot fail — progress is stored (L1402)', () => {
    let state = createHouseProject({ location: 'middle-of-nowhere', size: 'tiny' });
    const before = state;
    state = contributeHouseConstruction(state, { craftingPoints: 100 });
    // Partial progress stores; nothing is lost or rolled back.
    expect(state.contributedCraftingPoints).toBe(100);
    expect(state.status).toBe('constructing');
    // The input state is never mutated.
    expect(before.contributedCraftingPoints).toBe(0);
    expect(before.status).toBe('constructing');
  });

  it('materials may start later but CP cannot complete the house without them (L1402)', () => {
    let state = createHouseProject({ location: 'middle-of-nowhere', size: 'tiny' });
    // "You do not need to finish all materials before you can start crafting"
    state = contributeHouseConstruction(state, { craftingPoints: 180 });
    expect(state.contributedCraftingPoints).toBe(180);
    // "however you cannot complete all crafting points on a house until you
    // finish collecting all materials."
    expect(state.status).toBe('constructing');
    state = contributeHouseConstruction(state, { lumber: 8000 });
    expect(state.status).toBe('constructing');
    state = contributeHouseConstruction(state, { metal: 2700 });
    expect(state.status).toBe('constructing');
    state = contributeHouseConstruction(state, { alchemy: 2700 });
    // "When the crafting points, lumber, metal and alchemy units are all
    // fulfilled, the house is finished." (L1404)
    expect(state.status).toBe('complete');
  });

  it('contributions clamp at the required amounts', () => {
    let state = createHouseProject({ location: 'middle-of-nowhere', size: 'tiny' });
    state = contributeHouseConstruction(state, {
      craftingPoints: 500, lumber: 9000, metal: 3000, alchemy: 3000,
    });
    expect(state.contributedCraftingPoints).toBe(180);
    expect(state.contributedMaterials).toEqual({ lumber: 8000, metal: 2700, alchemy: 2700 });
    expect(state.status).toBe('complete');
  });

  it('contributeHouseConstruction throws on an already-finished house', () => {
    const state = finishedProject('middle-of-nowhere', 'tiny');
    expect(() => contributeHouseConstruction(state, { craftingPoints: 10 })).toThrow(/finished/i);
  });

  it('multi-pool contributions complete a house in one call', () => {
    let state = createHouseProject({ location: 'suburbs-major-city', size: 'medium' });
    state = contributeHouseConstruction(state, {
      craftingPoints: 900, lumber: 36000, metal: 12000, alchemy: 12000,
    });
    expect(state.status).toBe('complete');
  });
});

// ---------------------------------------------------------------------------
// Upgrading a house (rulebook L1412-1418)
// ---------------------------------------------------------------------------

describe('upgradeHouse — 125% upgrade formula (L1412-1418)', () => {
  it('replays the rulebook small->medium worked example (L1418)', () => {
    const state = finishedProject('middle-of-nowhere', 'small');
    const { plan } = upgradeHouse(state, 'medium');
    // "(900-360)*1.25 = 675 crafting points"
    expect(plan.requiredCraftingPoints).toBe(675);
    // "(36000-16000)*1.25 = 25000 lumber and (12000-5400)*1.25 = 8250 metal
    // and alchemy units."
    expect(plan.requiredMaterials).toEqual({ lumber: 25000, metal: 8250, alchemy: 8250 });
  });

  it('land cost is the difference of plot costs (L1416 example)', () => {
    const state = finishedProject('middle-of-nowhere', 'tiny');
    const { plan } = upgradeHouse(state, 'small');
    // "upgrading from a tiny plot of land in the middle of nowhere to a small
    // one would cost 7000-3000 = 4000 Clim."
    expect(plan.landCostClim).toBe(4000);
  });

  it('land cost tracks the plot price difference at any location', () => {
    const state = finishedProject('major-city-center', 'medium');
    const { plan } = upgradeHouse(state, 'estate');
    expect(plan.landCostClim).toBe(432000 - 110000);
  });

  it('multi-step upgrades use the difference between the two sizes', () => {
    const state = finishedProject('frontier-town', 'tiny');
    const { plan } = upgradeHouse(state, 'large');
    // (1700-180)*1.25 = 1900 CP; (78000-8000)*1.25 = 87500 lumber;
    // (26000-2700)*1.25 = 29125 metal and alchemy.
    expect(plan.requiredCraftingPoints).toBe(1900);
    expect(plan.requiredMaterials).toEqual({ lumber: 87500, metal: 29125, alchemy: 29125 });
  });

  it('the upgrade ledger is a constructible project at the new size', () => {
    const state = finishedProject('middle-of-nowhere', 'small');
    const { plan, state: upgraded } = upgradeHouse(state, 'medium');
    expect(upgraded.location).toBe('middle-of-nowhere');
    expect(upgraded.size).toBe('medium');
    expect(upgraded.status).toBe('constructing');
    expect(upgraded.requiredCraftingPoints).toBe(plan.requiredCraftingPoints);
    expect(upgraded.requiredMaterials).toEqual(plan.requiredMaterials);
    expect(upgraded.contributedCraftingPoints).toBe(0);
    expect(upgraded.contributedMaterials).toEqual({ lumber: 0, metal: 0, alchemy: 0 });
    expect(upgraded.upgrade).toEqual({ fromSize: 'small', landCostClim: plan.landCostClim });
    // The upgrade ledger completes through the same contribution path.
    let driven = upgraded;
    driven = contributeHouseConstruction(driven, {
      craftingPoints: plan.requiredCraftingPoints,
      lumber: plan.requiredMaterials.lumber,
      metal: plan.requiredMaterials.metal,
      alchemy: plan.requiredMaterials.alchemy,
    });
    expect(driven.status).toBe('complete');
    expect(driven.size).toBe('medium');
  });

  it('requires a finished house (the 125% formula assumes the old size is paid for)', () => {
    const building = createHouseProject({ location: 'middle-of-nowhere', size: 'small' });
    expect(() => upgradeHouse(building, 'medium')).toThrow(/finished/i);
  });

  it('requires a bigger size', () => {
    const state = finishedProject('middle-of-nowhere', 'small');
    expect(() => upgradeHouse(state, 'small')).toThrow(/bigger/i);
    expect(() => upgradeHouse(state, 'tiny')).toThrow(/bigger/i);
    expect(() => upgradeHouse(state, 'mansion' as never)).toThrow(/mansion/);
  });
});

// ---------------------------------------------------------------------------
// Facility catalog (rulebook L1420-1478 + the facilities item)
// ---------------------------------------------------------------------------

describe('FACILITY_CATALOG — the canonical facility list (L1430)', () => {
  it('carries all 13 listed facilities', () => {
    expect(FACILITY_CATALOG).toHaveLength(13);
    expect(FACILITY_CATALOG.map((facility) => facility.id)).toEqual([
      'alchemy-atelier',
      'carpentry-workshop',
      'blacksmith-workshop',
      'professional-kitchen',
      'artificer-atelier',
      'infirmary',
      'shrine',
      'sauna',
      'greenhouse',
      'stable',
      'shop',
      'dojo',
      'appraisers-workshop',
    ]);
  });

  it('every listing matches the rulebook list of facilities verbatim', () => {
    const listBody = loreBody('rulebook-facilities');
    const bullets = listBody
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim());
    expect(bullets).toHaveLength(13);
    for (const facility of FACILITY_CATALOG) {
      expect(bullets).toContain(facility.listing);
    }
  });

  it('pins the uses-per-interlude and stable slots (L1434-1478)', () => {
    const byId = (id: string) => FACILITY_CATALOG.find((facility) => facility.id === id)!;
    // Crafting Workshop/Atelier: "Uses : 2/3/4" — all five workshops/ateliers.
    for (const id of [
      'alchemy-atelier', 'carpentry-workshop', 'blacksmith-workshop',
      'professional-kitchen', 'artificer-atelier',
    ]) {
      expect(byId(id).usesPerInterlude).toEqual([2, 3, 4]);
      expect(byId(id).bonusPerLevel).toEqual([2, 4, 6]);
    }
    // Infirmary: "Uses : 2/4/6"; Dojo: "Uses : 1/1/1" (+1/+2/+4 mentees).
    expect(byId('infirmary').usesPerInterlude).toEqual([2, 4, 6]);
    expect(byId('dojo').usesPerInterlude).toEqual([1, 1, 1]);
    expect(byId('dojo').bonusPerLevel).toEqual([1, 2, 4]);
    // Shrine/Sauna: "Uses : 5/10/20". Appraiser's Workshop: "Uses : 2/4/6"
    // (+10/+20/+30 appraise bonus). Shop: "Uses : 1/2/4".
    expect(byId('shrine').usesPerInterlude).toEqual([5, 10, 20]);
    expect(byId('sauna').usesPerInterlude).toEqual([5, 10, 20]);
    expect(byId('appraisers-workshop').usesPerInterlude).toEqual([2, 4, 6]);
    expect(byId('appraisers-workshop').bonusPerLevel).toEqual([10, 20, 30]);
    expect(byId('shop').usesPerInterlude).toEqual([1, 2, 4]);
    // Stable: "Slots : 2/4/6" — slot-based, not per-interlude uses.
    expect(byId('stable').usesPerInterlude).toBeNull();
    expect(byId('stable').storageSlots).toEqual([2, 4, 6]);
    // Greenhouse has no Effects section in the rulebook — no canon Uses.
    expect(byId('greenhouse').effect).toBeNull();
    expect(byId('greenhouse').usesPerInterlude).toBeNull();
    expect(byId('greenhouse').bonusPerLevel).toBeNull();
  });

  it('pins the verbatim Effects text against the rulebook lore entries', () => {
    const byId = (id: string) => FACILITY_CATALOG.find((facility) => facility.id === id)!;
    const effectOf = (loreId: string): string => {
      const body = loreBody(loreId);
      const match = /Effect:\s*([\s\S]+)$/.exec(body);
      if (!match) throw new Error(`missing Effect text in ${loreId}`);
      return normalize(match[1]);
    };
    const usesOf = (loreId: string): string => {
      const match = /Uses:\s*(\d+)\/(\d+)\/(\d+)/.exec(loreBody(loreId));
      if (!match) throw new Error(`missing Uses in ${loreId}`);
      return `${match[1]}/${match[2]}/${match[3]}`;
    };
    expect(normalize(byId('blacksmith-workshop').effect!)).toBe(
      effectOf('rulebook-crafting-workshop-atelier'),
    );
    expect(usesOf('rulebook-crafting-workshop-atelier')).toBe('2/3/4');
    expect(normalize(byId('infirmary').effect!)).toBe(effectOf('rulebook-infirmary'));
    expect(usesOf('rulebook-infirmary')).toBe('2/4/6');
    expect(normalize(byId('dojo').effect!)).toBe(effectOf('rulebook-dojo'));
    expect(usesOf('rulebook-dojo')).toBe('1/1/1');
    expect(normalize(byId('shrine').effect!)).toBe(effectOf('rulebook-shrine'));
    expect(usesOf('rulebook-shrine')).toBe('5/10/20');
    expect(normalize(byId('sauna').effect!)).toBe(effectOf('rulebook-sauna'));
    expect(usesOf('rulebook-sauna')).toBe('5/10/20');
    expect(normalize(byId('appraisers-workshop').effect!)).toBe(
      effectOf('rulebook-appraisers-workshop'),
    );
    expect(usesOf('rulebook-appraisers-workshop')).toBe('2/4/6');
    expect(normalize(byId('shop').effect!)).toBe(effectOf('rulebook-shop'));
    expect(usesOf('rulebook-shop')).toBe('1/2/4');
    expect(normalize(byId('stable').effect!)).toBe(effectOf('rulebook-stable'));
    const stableSlots = /Slots:\s*(\d+)\/(\d+)\/(\d+)/.exec(loreBody('rulebook-stable'));
    expect(`${stableSlots![1]}/${stableSlots![2]}/${stableSlots![3]}`).toBe('2/4/6');
  });

  it('pins every level cost against the facilities item on the item page (L1428)', () => {
    const item = catalog.items.find((entry) => entry.slug === 'facilities');
    expect(item).toBeDefined();
    const parsed = parseFacilitiesItemDescription(item!.description);
    // Item-sheet name -> catalog entry (the sheet uses the possessive for the
    // artificer atelier and the -ing form for the blacksmith workshop).
    const sheetNameToId: Record<string, string> = {
      'Blacksmithing Workshop': 'blacksmith-workshop',
      'Alchemy Atelier': 'alchemy-atelier',
      'Carpentry Workshop': 'carpentry-workshop',
      'Professional Kitchen': 'professional-kitchen',
      "Artificer's Atelier": 'artificer-atelier',
      Infirmary: 'infirmary',
      Greenhouse: 'greenhouse',
      Dojo: 'dojo',
      Shrine: 'shrine',
      Sauna: 'sauna',
      "Appraiser's Workshop": 'appraisers-workshop',
      Shop: 'shop',
      Stable: 'stable',
    };
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(sheetNameToId).sort());
    for (const [sheetName, facilityId] of Object.entries(sheetNameToId)) {
      const definition = FACILITY_CATALOG.find((facility) => facility.id === facilityId)!;
      const aliases = [definition.name, ...definition.aliases];
      expect(aliases).toContain(sheetName);
      for (const level of [1, 2, 3] as const) {
        const sheetCost = parsed[sheetName][level];
        expect(sheetCost).toBeDefined();
        expect(definition.costs[level - 1].laborPoints).toBe(sheetCost.laborPoints);
        expect(definition.costs[level - 1].materials).toEqual(sheetCost.materials);
      }
    }
  });

  it('getFacilityDefinition resolves ids, names and aliases; throws on unknown', () => {
    expect(getFacilityDefinition('shrine').id).toBe('shrine');
    expect(getFacilityDefinition('Shrine').id).toBe('shrine');
    expect(getFacilityDefinition('Meditation Garden / Shrine').id).toBe('shrine');
    expect(getFacilityDefinition('Artifice Heatstone Tub').id).toBe('sauna');
    expect(getFacilityDefinition('Serene Garden').id).toBe('greenhouse');
    expect(getFacilityDefinition("Artificer's Atelier").id).toBe('artificer-atelier');
    expect(getFacilityDefinition('Blacksmith Workshop').id).toBe('blacksmith-workshop');
    expect(() => getFacilityDefinition('flywheel')).toThrow(/flywheel/);
  });
});

// ---------------------------------------------------------------------------
// Facility installation, use counters and interlude reset
// ---------------------------------------------------------------------------

describe('installFacility (L1406, L1424)', () => {
  it('installs at level 1 with the level-1 use counter and reports the listed cost', () => {
    const state = facilitiesState('medium');
    const result = installFacility(state, { facilityId: 'blacksmith-workshop' });
    expect(result.facility).toEqual({
      facilityId: 'blacksmith-workshop',
      level: 1,
      usesRemaining: 2,
      usedBy: [],
    });
    expect(result.state.facilities).toHaveLength(1);
    expect(result.cost.laborPoints).toBe(450);
    expect(result.cost.materials['Iron Units']).toBe(10800);
    // Input state is not mutated.
    expect(state.facilities).toHaveLength(0);
  });

  it('requires a finished house (L1406)', () => {
    const state = createHouseFacilitiesState({ houseSize: 'medium' });
    expect(() => installFacility(state, { facilityId: 'dojo' })).toThrow(/finished/i);
  });

  it('enforces the slot limit by house size (L1408)', () => {
    let state = facilitiesState('tiny');
    state = installFacility(state, { facilityId: 'dojo' }).state;
    expect(() => installFacility(state, { facilityId: 'shop' })).toThrow(/slot/i);
    // An estate house holds 6.
    let estate = facilitiesState('estate');
    for (const id of [
      'alchemy-atelier', 'carpentry-workshop', 'blacksmith-workshop',
      'professional-kitchen', 'artificer-atelier', 'infirmary',
    ]) {
      estate = installFacility(estate, { facilityId: id }).state;
    }
    expect(estate.facilities).toHaveLength(6);
    expect(() => installFacility(estate, { facilityId: 'shop' })).toThrow(/slot/i);
  });

  it('enforces the house size for facility levels (L1424)', () => {
    // "a house must be at least small size to fit a level 2 facility and at
    // least medium size to fit a level 3 one."
    expect(FACILITY_LEVEL_MIN_HOUSE_SIZE).toEqual(['tiny', 'small', 'medium']);
    let tiny = facilitiesState('tiny');
    expect(() => installFacility(tiny, { facilityId: 'dojo', level: 2 })).toThrow(/level 2/i);
    expect(() => installFacility(tiny, { facilityId: 'dojo', level: 3 })).toThrow(/level 3/i);
    tiny = installFacility(tiny, { facilityId: 'dojo', level: 1 }).state;
    let small = facilitiesState('small');
    small = installFacility(small, { facilityId: 'dojo', level: 2 }).state;
    expect(small.facilities[0].level).toBe(2);
    expect(() => installFacility(small, { facilityId: 'shop', level: 3 })).toThrow(/level 3/i);
    const medium = facilitiesState('medium');
    expect(installFacility(medium, { facilityId: 'dojo', level: 3 }).facility.level).toBe(3);
  });

  it('direct-install cost is the listed cost of that level (L1428)', () => {
    const state = facilitiesState('estate');
    const result = installFacility(state, { facilityId: 'appraisers-workshop', level: 2 });
    expect(result.cost.laborPoints).toBe(360);
    expect(result.facility.usesRemaining).toBe(4);
  });

  it('rejects installing the same facility twice and unknown ids', () => {
    let state = facilitiesState('estate');
    state = installFacility(state, { facilityId: 'shop' }).state;
    expect(() => installFacility(state, { facilityId: 'shop' })).toThrow(/already/i);
    expect(() => installFacility(state, { facilityId: 'windmill' })).toThrow(/windmill/);
  });
});

describe('upgradeFacility (L1424, L1428)', () => {
  it('raises the level, refreshes the use counter and reports the new level cost', () => {
    let state = facilitiesState('estate');
    state = installFacility(state, { facilityId: 'blacksmith-workshop' }).state;
    const result = upgradeFacility(state, { facilityId: 'blacksmith-workshop' });
    expect(result.facility.level).toBe(2);
    expect(result.facility.usesRemaining).toBe(3);
    expect(result.cost.laborPoints).toBe(900);
    // "The cost listed there for level 2 and 3 assume that the previous level
    // has already been added." — the level-2 cost is the listed one.
    expect(result.cost.materials['Iron Units']).toBe(21600);
    expect(result.state.facilities).toHaveLength(1);
    expect(state.facilities[0].level).toBe(1);
  });

  it('steps up to level 3 and stops there (L1424)', () => {
    let state = facilitiesState('estate');
    state = installFacility(state, { facilityId: 'dojo' }).state;
    state = upgradeFacility(state, { facilityId: 'dojo' }).state;
    const result = upgradeFacility(state, { facilityId: 'dojo' });
    expect(result.facility.level).toBe(3);
    expect(result.facility.usesRemaining).toBe(1);
    expect(result.cost.laborPoints).toBe(300);
    expect(() => upgradeFacility(result.state, { facilityId: 'dojo' })).toThrow(/level 3/i);
  });

  it('enforces the house size for the new level (L1424)', () => {
    // "a house must be at least small size to fit a level 2 facility and at
    // least medium size to fit a level 3 one."
    let state = facilitiesState('tiny');
    state = installFacility(state, { facilityId: 'dojo' }).state;
    expect(() => upgradeFacility(state, { facilityId: 'dojo' })).toThrow(/level 2/i);
    // "they only take up 1 slot regardless of facility level" — upgrading
    // does not need a new slot.
    const small = installFacility(facilitiesState('small'), { facilityId: 'dojo' }).state;
    expect(upgradeFacility(small, { facilityId: 'dojo' }).facility.level).toBe(2);
  });

  it('throws when the facility is not installed', () => {
    const state = facilitiesState('estate');
    expect(() => upgradeFacility(state, { facilityId: 'shop' })).toThrow(/not installed/i);
  });
});

describe('useFacility + resetInterludeFacilityUses (L1426)', () => {
  it('consumes one use per person and records the actor', () => {
    let state = facilitiesState('small');
    state = installFacility(state, { facilityId: 'blacksmith-workshop' }).state;
    // "A level 1 blacksmithing workshop has 2 uses for example, this means
    // that only 2 people can use it per interlude phase."
    let result = useFacility(state, { facilityId: 'blacksmith-workshop', actorId: 'aria' });
    expect(result.usesRemaining).toBe(1);
    state = result.state;
    result = useFacility(state, { facilityId: 'blacksmith-workshop', actorId: 'bric' });
    expect(result.usesRemaining).toBe(0);
    state = result.state;
    expect(state.facilities[0].usedBy).toEqual(['aria', 'bric']);
  });

  it('exhausted facilities make future people wait for the next interlude', () => {
    let state = facilitiesState('small');
    state = installFacility(state, { facilityId: 'blacksmith-workshop' }).state;
    state = useFacility(state, { facilityId: 'blacksmith-workshop' }).state;
    state = useFacility(state, { facilityId: 'blacksmith-workshop' }).state;
    expect(() => useFacility(state, { facilityId: 'blacksmith-workshop' })).toThrow(
      /wait for the next week/i,
    );
  });

  it('the stable is slot-based — uses start at the slot count and do not reset', () => {
    let state = facilitiesState('estate');
    state = installFacility(state, { facilityId: 'stable' }).state;
    expect(state.facilities[0].usesRemaining).toBe(2); // "Slots : 2/4/6" L1
    // Storing animals consumes slots.
    state = useFacility(state, { facilityId: 'stable' }).state;
    state = useFacility(state, { facilityId: 'stable' }).state;
    expect(state.facilities[0].usesRemaining).toBe(0);
    // A reset interlude restores per-interlude uses but not stable slots.
    const reset = resetInterludeFacilityUses(state);
    expect(reset.facilities[0].usesRemaining).toBe(0);
    // A level-2 stable holds 4 slots.
    let upgraded = installFacility(facilitiesState('estate'), { facilityId: 'stable' }).state;
    upgraded = upgradeFacility(upgraded, { facilityId: 'stable' }).state;
    expect(upgraded.facilities[0].usesRemaining).toBe(4);
  });

  it('resetInterludeFacilityUses restores every per-interlude counter', () => {
    let state = facilitiesState('estate');
    state = installFacility(state, { facilityId: 'shrine' }).state;
    state = installFacility(state, { facilityId: 'dojo' }).state;
    state = useFacility(state, { facilityId: 'shrine', actorId: 'aria' }).state;
    state = useFacility(state, { facilityId: 'shrine', actorId: 'bric' }).state;
    const reset = resetInterludeFacilityUses(state);
    expect(reset.facilities.find((f) => f.facilityId === 'shrine')).toEqual({
      facilityId: 'shrine',
      level: 1,
      usesRemaining: 5,
      usedBy: [],
    });
    expect(reset.facilities.find((f) => f.facilityId === 'dojo')!.usesRemaining).toBe(1);
    // Input state is not mutated.
    expect(state.facilities.find((f) => f.facilityId === 'shrine')!.usesRemaining).toBe(3);
  });

  it('useFacility throws when the facility is not installed', () => {
    const state = facilitiesState('estate');
    expect(() => useFacility(state, { facilityId: 'shop' })).toThrow(/not installed/i);
  });
});

// ---------------------------------------------------------------------------
// Raising Animals (rulebook L1020-1042)
// ---------------------------------------------------------------------------

const HUSBANDRY_CHECK = { skillPoints: 5, subStats: { awareness: 3 } };

function eggState(stage: LyrianAnimalRaisingState['stage'] = 'egg'): LyrianAnimalRaisingState {
  return createAnimalRaisingState({
    animalId: 'animal-1',
    name: 'Storm Drake',
    species: 'drake',
    stage,
  });
}

describe('createAnimalRaisingState (L1020)', () => {
  it('starts at the egg stage with empty ledgers', () => {
    const state = createAnimalRaisingState({ animalId: 'a-1', name: 'Drake' });
    expect(state).toEqual({
      animalId: 'a-1',
      name: 'Drake',
      species: undefined,
      stage: 'egg',
      ipSpent: 0,
      hatchAttempts: 0,
      growthPotionsUsed: 0,
      trainingAttempts: 0,
      trainingsCompleted: 0,
    });
  });

  it('young or wild animals may start past the egg stage (L1020)', () => {
    // "Players can find eggs, young or wild animals in their adventures"
    expect(eggState('hatched').stage).toBe('hatched');
  });
});

describe('hatchEgg (L1026-1032)', () => {
  it('hatches on a successful animal husbandry check for 1 IP', () => {
    // "Eggs must be hatched in a stables facility by spending an IP and
    // making an animal husbandry check." (L1028)
    const result = hatchEgg(eggState(), {
      hasStablesFacility: true,
      dc: 15,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
    });
    // 12 + 3 awareness + 5 points = 20 >= DC15.
    expect(result.check.success).toBe(true);
    expect(result.check.total).toBe(20);
    expect(result.hatched).toBe(true);
    expect(result.ipSpent).toBe(1);
    // "On a successful check, the egg hatches." (L1030)
    expect(result.state.stage).toBe('hatched');
    expect(result.state.hatchAttempts).toBe(1);
    expect(result.state.ipSpent).toBe(1);
  });

  it('a failed check keeps the egg — "Some eggs may take multiple IP.." (L1032)', () => {
    let state = eggState();
    const first = hatchEgg(state, {
      hasStablesFacility: true,
      dc: 25,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 1 },
    });
    // 1 + 3 + 5 = 9 < DC25.
    expect(first.hatched).toBe(false);
    expect(first.state.stage).toBe('egg');
    expect(first.state.hatchAttempts).toBe(1);
    expect(first.state.ipSpent).toBe(1);
    // A second IP may be spent on another attempt.
    state = first.state;
    const second = hatchEgg(state, {
      hasStablesFacility: true,
      dc: 25,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 20 },
    });
    expect(second.hatched).toBe(true);
    expect(second.state.hatchAttempts).toBe(2);
    expect(second.state.ipSpent).toBe(2);
    expect(second.state.stage).toBe('hatched');
  });

  it('requires a stables facility (L1024, L1028)', () => {
    expect(() =>
      hatchEgg(eggState(), {
        hasStablesFacility: false,
        dc: 15,
        check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
      }),
    ).toThrow(/stables/i);
  });

  it('throws when the animal is not an egg', () => {
    expect(() =>
      hatchEgg(eggState('hatched'), {
        hasStablesFacility: true,
        dc: 15,
        check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
      }),
    ).toThrow(/egg/i);
  });
});

describe('growAnimal (L1034-1036)', () => {
  it('a Growth Potion + 1 IP brings the animal to maturity', () => {
    // "Most animals take months if not years to reach maturity. For such an
    // animal to be able to be ridden, it must be given a Growth potion by
    // spending an IP." (L1036)
    const result = growAnimal(eggState('hatched'), { hasStablesFacility: true });
    expect(result.state.stage).toBe('mature');
    expect(result.state.growthPotionsUsed).toBe(1);
    expect(result.state.ipSpent).toBe(1);
    expect(result.ipSpent).toBe(1);
  });

  it('the Growth Potion is the catalog item (1100 Clim)', () => {
    const potion = findLyrianItem('growth-potion');
    expect(potion).toBeDefined();
    expect(potion!.name).toBe('Growth Potion');
    expect(potion!.costText).toBe('1100 Clim');
    expect(potion!.type).toBe('Alchemy');
  });

  it('requires the hatched stage and a stables facility', () => {
    expect(() => growAnimal(eggState('egg'), { hasStablesFacility: true })).toThrow(/hatch/i);
    expect(() => growAnimal(eggState('mature'), { hasStablesFacility: true })).toThrow(/mature/i);
    expect(() =>
      growAnimal(eggState('hatched'), { hasStablesFacility: false }),
    ).toThrow(/stables/i);
  });
});

describe('trainAnimal (L1038-1042)', () => {
  it('trains a mature creature for 1 IP + an animal husbandry check', () => {
    // "Finally, a creature must be trained by spending another IP and making
    // another animal husbandry check." (L1040)
    const result = trainAnimal(eggState('mature'), {
      hasStablesFacility: true,
      dc: 15,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
    });
    expect(result.check.success).toBe(true);
    expect(result.trained).toBe(true);
    expect(result.fullyTrained).toBe(true);
    expect(result.ipSpent).toBe(1);
    expect(result.state.stage).toBe('trained');
    expect(result.state.trainingsCompleted).toBe(1);
    expect(result.state.trainingAttempts).toBe(1);
    expect(result.state.ipSpent).toBe(1);
  });

  it('"amount of training times will vary" — requiredTrainings gates completion (L1042)', () => {
    const state = eggState('mature');
    const first = trainAnimal(state, {
      hasStablesFacility: true,
      dc: 15,
      requiredTrainings: 2,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
    });
    expect(first.trained).toBe(true);
    expect(first.fullyTrained).toBe(false);
    expect(first.state.stage).toBe('mature');
    expect(first.state.trainingsCompleted).toBe(1);
    const second = trainAnimal(first.state, {
      hasStablesFacility: true,
      dc: 15,
      requiredTrainings: 2,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
    });
    expect(second.fullyTrained).toBe(true);
    expect(second.state.stage).toBe('trained');
    expect(second.state.trainingsCompleted).toBe(2);
    expect(second.state.ipSpent).toBe(2);
  });

  it('a failed training attempt spends the IP without completing a training', () => {
    const result = trainAnimal(eggState('mature'), {
      hasStablesFacility: true,
      dc: 25,
      check: { ...HUSBANDRY_CHECK, rollD20: () => 1 },
    });
    expect(result.trained).toBe(false);
    expect(result.state.stage).toBe('mature');
    expect(result.state.trainingsCompleted).toBe(0);
    expect(result.state.trainingAttempts).toBe(1);
    expect(result.state.ipSpent).toBe(1);
  });

  it('requires the mature stage and a stables facility', () => {
    expect(() =>
      trainAnimal(eggState('hatched'), {
        hasStablesFacility: true,
        dc: 15,
        check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
      }),
    ).toThrow(/mature/i);
    expect(() =>
      trainAnimal(eggState('trained'), {
        hasStablesFacility: true,
        dc: 15,
        check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
      }),
    ).toThrow(/mature/i);
    expect(() =>
      trainAnimal(eggState('mature'), {
        hasStablesFacility: false,
        dc: 15,
        check: { ...HUSBANDRY_CHECK, rollD20: () => 12 },
      }),
    ).toThrow(/stables/i);
  });
});

// ---------------------------------------------------------------------------
// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/engine/lyrian/gathering.test.ts).
// ---------------------------------------------------------------------------

const WIKI_EXTRACTED_DIR =
  process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
  process.env.LYRIAN_WIKI_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

wikiDescribe('verbatim canon — rulebook-0.13.3.md (Housing L1390-1478, Raising Animals L1020-1042)', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!wikiAvailable) return;
  const raw = readFileSync(RULEBOOK_PATH, 'utf8');
  const lines = raw.split('\n');
  const findLine = (needle: string): string =>
    normalize(lines.find((line) => line.includes(needle)) ?? '');

  it('pins the PLOT COSTS table rows (L1399)', () => {
    const plotLine = findLine('Location/House Size');
    expect(plotLine).toContain('Middle of Nowhere 3000 7000 10000 16000 32000');
    expect(plotLine).toContain('Frontier Town 7000 15000 26000 48000 96000');
    expect(plotLine).toContain('Countryside Town 11000 23000 42000 80000 160000');
    expect(plotLine).toContain('Outskirts Major City 13000 27000 50000 96000 192000');
    expect(plotLine).toContain('Suburbs Major City 18000 37000 70000 136000 272000');
    expect(plotLine).toContain('Major City Center 28000 57000 110000 216000 432000');
  });

  it('pins the HOUSE COSTS table rows (L1401)', () => {
    const houseLine = findLine('House Size Crafting Points');
    expect(houseLine).toContain('Tiny 180 1200 Clim 3 Weeks 8000 2700 2700');
    expect(houseLine).toContain('Small 360 2400 Clim 6 Weeks 16000 5400 5400');
    expect(houseLine).toContain('Medium 900 6000 Clim 15 Weeks 36000 12000 12000');
    expect(houseLine).toContain('Large 1700 11500 Clim 29 Weeks 78000 26000 26000');
    expect(houseLine).toContain('Estate 5100 34000 Clim 86 Weeks 153000 51000 51000');
  });

  it('pins the non-failing ledger + completion rules (L1402, L1404, L1408)', () => {
    expect(findLine('a house craft cannot fail')).toContain(
      'Unlike normal crafts, a house craft cannot fail and any progress made is stored.',
    );
    expect(findLine('all fulfilled, the house is finished')).toContain(
      'When the crafting points, lumber, metal and alchemy units are all fulfilled, the house is finished.',
    );
    expect(findLine('Tiny: 1 Small: 2')).toBe(
      'Tiny: 1 Small: 2 Medium: 3 Large: 4 Estate: 6',
    );
  });

  it('pins the upgrade formula examples (L1416, L1418)', () => {
    expect(findLine('difference of plot costs')).toContain('7000-3000 = 4000 Clim');
    const upgradeLine = findLine('difference in material cost');
    expect(upgradeLine).toContain('(900-360)*1.25 = 675 crafting points');
    expect(upgradeLine).toContain('(36000-16000)*1.25 = 25000 lumber');
    expect(upgradeLine).toContain('(12000-5400)*1.25 = 8250 metal and alchemy units');
  });

  it('pins the facility slot/level/use rules (L1424, L1426, L1428)', () => {
    expect(findLine('up to 3 levels')).toContain(
      'a house must be at least small size to fit a level 2 facility and at least medium size to fit a level 3 one',
    );
    expect(findLine('blacksmithing workshop has 2 uses')).toContain(
      'only 2 people can use it per interlude phase',
    );
    expect(findLine('step by step')).toContain(
      'there is no additional cost for going step by step to upgrade it',
    );
  });

  it('pins the raising-animals steps (L1024-1042)', () => {
    expect(findLine('Stables facility building is required')).toContain(
      'For all these steps, something like a Stables facility building is required.',
    );
    expect(findLine('Eggs must be hatched in a stables facility')).toContain(
      'by spending an IP and making an animal husbandry check',
    );
    expect(findLine('the egg hatches')).toContain('On a successful check, the egg hatches.');
    expect(findLine('Some eggs may take')).toContain('Some eggs may take multiple IP..');
    expect(findLine('Growth potion by spending an IP')).toContain(
      'it must be given a Growth potion by spending an IP',
    );
    expect(findLine('Finally, a creature must be trained')).toContain(
      'by spending another IP and making another animal husbandry check',
    );
    expect(findLine('amount of training times will vary')).toContain(
      'the difficulty and amount of training times will vary depending on the animal you are attempting to train',
    );
  });
});