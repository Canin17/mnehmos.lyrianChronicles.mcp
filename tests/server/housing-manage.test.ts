/**
 * Tests for the consolidated housing_manage tool (P10.4b) — wiring the pure
 * Lyrian housing engine (src/engine/lyrian/housing.ts, P10.4) through
 * HousingRepository + the consolidated action router.
 *
 * Covers: plot purchase deducting Clim (PLOT COSTS, L1396-1399), the
 * non-failing construction ledger to completion (L1402-1404), the 125%
 * upgrade formula + plot-difference land cost (L1412-1418), facility
 * install/slot caps (L1406-1408)/use counters/interlude reset (L1424-1428),
 * and the hatch -> grow -> train animal raising arc (L1020-1042) with real
 * CharacterRepository animal husbandry checks.
 */
import {
    handleHousingManage,
    HousingManageTool,
    HousingManageSchema,
    HousingManageActionSchemas,
    HousingManageDescription,
} from '../../src/server/consolidated/housing-manage.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import {
    HousingRepository,
    migrateHousingTables,
} from '../../src/storage/repos/housing.repo.js';
import {
    LYRIAN_HOUSE_COSTS,
    PLOT_PRICES,
    createAnimalRaisingState,
    createHouseFacilitiesState,
    createHouseProject,
    type PlotLocation,
    type PlotSize,
} from '../../src/engine/lyrian/housing.js';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';

// Force test mode
process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'test-session' };

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    // Match HTML comment format: <!-- HOUSING_MANAGE_JSON ... HOUSING_MANAGE_JSON -->
    const jsonMatch = text.match(/<!-- HOUSING_MANAGE_JSON\n([\s\S]*?)\nHOUSING_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function createCharacter(
    name: string,
    clim: number,
    lyrian: { skills?: Record<string, number>; subStats?: Record<string, number> } = {},
): string {
    const charRepo = new CharacterRepository(getDb());
    const id = randomUUID();
    const now = new Date().toISOString();
    charRepo.create({
        id,
        name,
        class: 'fighter',
        level: 1,
        race: 'human',
        hp: 10,
        maxHp: 10,
        ac: 10,
        stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
        currency: { clim },
        subStats: {
            fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0,
            ...lyrian.subStats,
        },
        ...(lyrian.skills !== undefined ? { skills: lyrian.skills } : {}),
        speed: 30,
        createdAt: now,
        updatedAt: now,
    });
    return id;
}

function climOf(characterId: string): number {
    return new CharacterRepository(getDb()).findById(characterId)?.currency?.clim ?? 0;
}

/**
 * Buy + complete a house through the tool: the construction ledger can
 * never fail (L1402), so one contribution of the full HOUSE COSTS row
 * (L1401) finishes it and opens the facilities gate (L1404-1406).
 */
async function buildHouse(
    characterId: string,
    location: PlotLocation,
    size: PlotSize,
): Promise<string> {
    const buy = parseResult(await handleHousingManage({
        action: 'buy_plot', characterId, location, size,
    }, ctx));
    expect(buy.success).toBe(true);
    const costs = LYRIAN_HOUSE_COSTS[size];
    const done = parseResult(await handleHousingManage({
        action: 'contribute', houseId: buy.house.id,
        craftingPoints: costs.craftingPoints,
        lumber: costs.lumber, metal: costs.metal, alchemy: costs.alchemy,
    }, ctx));
    expect(done.success).toBe(true);
    expect(done.house.state.project.status).toBe('complete');
    expect(done.house.state.facilities.houseComplete).toBe(true);
    return buy.house.id;
}

describe('housing_manage consolidated tool', () => {
    beforeEach(() => {
        const db = getDb(':memory:');
        // The repo constructor migrates too; P10.5 folds this into runMigrations.
        migrateHousingTables(db);
        db.exec('DELETE FROM houses');
        db.exec('DELETE FROM raised_animals');
        db.exec('DELETE FROM characters');
    });

    describe('tool definition', () => {
        it('has the housing_manage name, description and schemas', () => {
            expect(HousingManageTool.name).toBe('housing_manage');
            const actions = [
                'plot_price', 'buy_plot', 'contribute', 'upgrade_house',
                'install_facility', 'upgrade_facility', 'use_facility',
                'reset_interlude_uses', 'list_facilities',
                'hatch_egg', 'grow_animal', 'train_animal', 'list_animals',
                'get_house', 'list_houses',
            ];
            for (const action of actions) {
                expect(HousingManageDescription).toContain(action);
                expect(HousingManageTool.description).toContain(action);
                expect(HousingManageActionSchemas[action].schema).toBeDefined();
            }
            expect(HousingManageTool.inputSchema.shape.action).toBeDefined();
            expect(
                HousingManageSchema.parse({ action: 'list_houses' }).action
            ).toBe('list_houses');
        });
    });

    describe('housing.repo (standalone)', () => {
        it('migrateHousingTables is idempotent and creates the canon columns', () => {
            const fresh = new Database(':memory:');
            migrateHousingTables(fresh);
            expect(() => migrateHousingTables(fresh)).not.toThrow();
            const columns = (table: string) =>
                (fresh.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
            expect(columns('houses')).toEqual([
                'id', 'owner_id', 'location', 'size', 'state_json', 'created_at', 'updated_at',
            ]);
            expect(columns('raised_animals')).toEqual([
                'id', 'owner_id', 'house_id', 'species', 'stage', 'state_json', 'created_at', 'updated_at',
            ]);
            fresh.close();
        });

        it('HousingRepository migrates on construction and round-trips houses', () => {
            const fresh = new Database(':memory:');
            const repo = new HousingRepository(fresh); // constructor migrates
            const state = {
                project: createHouseProject({ location: 'frontier-town', size: 'medium' }),
                facilities: createHouseFacilitiesState({ houseSize: 'medium' }),
            };

            const record = repo.createHouse({ ownerId: 'char-1', state });
            expect(record.location).toBe('frontier-town');
            expect(record.size).toBe('medium');
            expect(repo.getHouse(record.id)).toMatchObject({
                ownerId: 'char-1', location: 'frontier-town', size: 'medium',
            });
            expect(repo.listHouses('char-1')).toHaveLength(1);
            expect(repo.listHouses()).toHaveLength(1);
            expect(repo.listHouses('char-2')).toHaveLength(0);

            // The location/size mirrors are re-derived from the project state
            // on every write (the crafting.repo.ts convention).
            const upgraded = {
                project: { ...state.project, size: 'large' as PlotSize },
                facilities: state.facilities,
            };
            expect(repo.saveHouse(record.id, upgraded).size).toBe('large');
            expect(() => repo.saveHouse('nope', upgraded)).toThrow(/not found/);
            fresh.close();
        });

        it('round-trips raised animals with the stage mirror', () => {
            const fresh = new Database(':memory:');
            const repo = new HousingRepository(fresh);
            const state = createAnimalRaisingState({
                animalId: 'a-1', name: 'Storm Drake', species: 'drake',
            });

            const animal = repo.createAnimal({
                ownerId: 'char-1', houseId: 'house-1', species: 'drake', state,
            });
            expect(animal.stage).toBe('egg');
            expect(animal.houseId).toBe('house-1');
            expect(repo.getAnimal(animal.id)).toMatchObject({
                ownerId: 'char-1', species: 'drake', stage: 'egg',
            });

            const hatched = repo.saveAnimal(animal.id, { ...state, stage: 'hatched' });
            expect(hatched.stage).toBe('hatched');
            expect(() => repo.saveAnimal('nope', state)).toThrow(/not found/);

            expect(repo.listAnimals('char-1')).toHaveLength(1);
            expect(repo.listAnimals('char-1', 'house-1')).toHaveLength(1);
            expect(repo.listAnimals('char-1', 'house-2')).toHaveLength(0);
            expect(repo.listAnimals('char-2')).toHaveLength(0);
            fresh.close();
        });
    });

    describe('plot_price', () => {
        it('returns the canonical PLOT COSTS price (L1399)', async () => {
            const price = parseResult(await handleHousingManage({
                action: 'plot_price', location: 'middle-of-nowhere', size: 'tiny',
            }, ctx));
            expect(price.success).toBe(true);
            expect(price.priceClim).toBe(PLOT_PRICES['middle-of-nowhere'].tiny);
            expect(price.priceClim).toBe(3000);
            expect(price.message).toContain('3000');

            const estate = parseResult(await handleHousingManage({
                action: 'plot_price', location: 'major-city-center', size: 'estate',
            }, ctx));
            expect(estate.priceClim).toBe(PLOT_PRICES['major-city-center'].estate);
            expect(estate.priceClim).toBe(432000);
        });

        it('rejects unknown locations and sizes', async () => {
            const badLocation = parseResult(await handleHousingManage({
                action: 'plot_price', location: 'elven-space-station', size: 'tiny',
            }, ctx));
            expect(badLocation.error).toBe('validation_error');
            const badSize = parseResult(await handleHousingManage({
                action: 'plot_price', location: 'tiny', size: 'hobbit',
            }, ctx));
            expect(badSize.error).toBe('validation_error');
        });
    });

    describe('buy_plot', () => {
        it('deducts the plot Clim and opens the construction ledger', async () => {
            const characterId = createCharacter('Rana', 10000);
            const buy = parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'small',
            }, ctx));
            expect(buy.success).toBe(true);
            expect(buy.house.ownerId).toBe(characterId);
            expect(buy.house.location).toBe('middle-of-nowhere');
            expect(buy.house.size).toBe('small');
            expect(buy.landCostClim).toBe(7000);
            // "Before building can begin, you must obtain land." (L1396)
            expect(climOf(characterId)).toBe(3000);

            const project = buy.house.state.project;
            expect(project.status).toBe('constructing');
            expect(project.requiredCraftingPoints).toBe(LYRIAN_HOUSE_COSTS.small.craftingPoints);
            expect(project.requiredMaterials).toEqual({
                lumber: LYRIAN_HOUSE_COSTS.small.lumber,
                metal: LYRIAN_HOUSE_COSTS.small.metal,
                alchemy: LYRIAN_HOUSE_COSTS.small.alchemy,
            });
            // Facilities need a finished house (L1406).
            expect(buy.house.state.facilities.houseComplete).toBe(false);
            expect(buy.house.state.facilities.houseSize).toBe('small');
        });

        it('honours a caller-supplied house id and the start_build alias', async () => {
            const characterId = createCharacter('Rana', 10000);
            const buy = parseResult(await handleHousingManage({
                action: 'start_build', characterId,
                location: 'frontier-town', size: 'tiny', houseId: 'my-home',
            }, ctx));
            expect(buy.actionType).toBe('buy_plot');
            expect(buy.house.id).toBe('my-home');
            expect(climOf(characterId)).toBe(10000 - 7000);
        });

        it('refuses a plot the character cannot afford and writes nothing', async () => {
            const characterId = createCharacter('Poor Rana', 5000);
            const fail = parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'small',
            }, ctx));
            expect(fail.error).toBe(true);
            expect(fail.message).toContain('Not enough Clim');
            expect(climOf(characterId)).toBe(5000);
            const listed = parseResult(await handleHousingManage({
                action: 'list_houses', characterId,
            }, ctx));
            expect(listed.count).toBe(0);
        });
    });

    describe('contribute (the non-failing ledger, L1402-1404)', () => {
        it('stores partial progress and finishes only when all four pools are fulfilled', async () => {
            const characterId = createCharacter('Rana', 10000);
            const houseId = (parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'tiny',
            }, ctx))).house.id;

            // "Unlike normal crafts, a house craft cannot fail and any
            // progress made is stored." (L1402)
            const partial = parseResult(await handleHousingManage({
                action: 'contribute', houseId, craftingPoints: 100,
            }, ctx));
            expect(partial.success).toBe(true);
            expect(partial.house.state.project.status).toBe('constructing');
            expect(partial.house.state.project.contributedCraftingPoints).toBe(100);

            // Materials without the CP requirement cannot finish the house
            // either (L1402: "you cannot complete all crafting points on a
            // house until you finish collecting all materials.").
            const materials = parseResult(await handleHousingManage({
                action: 'contribute', houseId,
                lumber: 8000, metal: 2700, alchemy: 2700,
            }, ctx));
            expect(materials.house.state.project.status).toBe('constructing');
            expect(materials.house.state.project.contributedMaterials.lumber).toBe(8000);

            // "When the crafting points, lumber, metal and alchemy units are
            // all fulfilled, the house is finished." (L1404)
            const done = parseResult(await handleHousingManage({
                action: 'contribute', houseId, craftingPoints: 80,
            }, ctx));
            expect(done.house.state.project.status).toBe('complete');
            expect(done.house.state.project.contributedCraftingPoints).toBe(180);
            // The finished house opens the facilities gate (L1406).
            expect(done.house.state.facilities.houseComplete).toBe(true);

            // A finished house takes no more contributions (L1404).
            const again = parseResult(await handleHousingManage({
                action: 'contribute', houseId, craftingPoints: 10,
            }, ctx));
            expect(again.error).toBe(true);
            expect(again.message).toContain('already finished');
        });

        it('clamps contributions at the required amounts', async () => {
            const characterId = createCharacter('Rana', 10000);
            const houseId = (parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'tiny',
            }, ctx))).house.id;
            const over = parseResult(await handleHousingManage({
                action: 'contribute', houseId,
                craftingPoints: 500, lumber: 9000,
            }, ctx));
            expect(over.house.state.project.contributedCraftingPoints).toBe(180);
            expect(over.house.state.project.contributedMaterials.lumber).toBe(8000);
            expect(over.house.state.project.status).toBe('constructing');
        });
    });

    describe('upgrade_house (the 125% formula, L1412-1418)', () => {
        it('charges the plot difference and plans differences x 125%', async () => {
            const characterId = createCharacter('Rana', 10000);
            const houseId = await buildHouse(characterId, 'middle-of-nowhere', 'tiny');
            expect(climOf(characterId)).toBe(7000);

            const up = parseResult(await handleHousingManage({
                action: 'upgrade_house', houseId, toSize: 'small',
            }, ctx));
            expect(up.success).toBe(true);
            // "spending clim equal to the difference of plot costs" (L1416):
            // the rulebook's own example is 7000-3000 = 4000 Clim.
            expect(up.plan).toMatchObject({
                fromSize: 'tiny',
                toSize: 'small',
                landCostClim: 4000,
                // "(900-360)*1.25 = 675" for small->medium; tiny->small:
                // (360-180)*1.25 = 225 CP.
                requiredCraftingPoints: 225,
                // "(36000-16000)*1.25 = 25000" lumber small->medium; here:
                // (16000-8000)*1.25 = 10000 lumber, (5400-2700)*1.25 = 3375
                // metal + alchemy.
                requiredMaterials: { lumber: 10000, metal: 3375, alchemy: 3375 },
            });
            expect(climOf(characterId)).toBe(3000);
            expect(up.house.size).toBe('small');
            expect(up.house.state.project.size).toBe('small');
            expect(up.house.state.project.upgrade).toEqual({
                fromSize: 'tiny', landCostClim: 4000,
            });
            // Facilities follow the house size (slot capacity, L1406-1408).
            expect(up.house.state.facilities.houseSize).toBe('small');
            expect(up.house.state.facilities.houseComplete).toBe(true);

            // The upgrade ledger completes through the same contribute path.
            const done = parseResult(await handleHousingManage({
                action: 'contribute', houseId,
                craftingPoints: 225, lumber: 10000, metal: 3375, alchemy: 3375,
            }, ctx));
            expect(done.house.state.project.status).toBe('complete');
            expect(done.house.state.project.size).toBe('small');
        });

        it('gates on a finished house and a bigger size', async () => {
            const characterId = createCharacter('Rana', 10000);
            const buy = parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'tiny',
            }, ctx));
            const houseId = buy.house.id;

            const unfinished = parseResult(await handleHousingManage({
                action: 'upgrade_house', houseId, toSize: 'small',
            }, ctx));
            expect(unfinished.error).toBe(true);
            expect(unfinished.message).toContain('finished house is required');

            // Complete it, then try an illegal direction.
            const costs = LYRIAN_HOUSE_COSTS.tiny;
            await handleHousingManage({
                action: 'contribute', houseId,
                craftingPoints: costs.craftingPoints,
                lumber: costs.lumber, metal: costs.metal, alchemy: costs.alchemy,
            }, ctx);
            const sameSize = parseResult(await handleHousingManage({
                action: 'upgrade_house', houseId, toSize: 'tiny',
            }, ctx));
            expect(sameSize.error).toBe(true);
            expect(sameSize.message).toContain('bigger size');
        });

        it('refuses an upgrade the owner cannot afford and changes nothing', async () => {
            // Exactly the plot price: 0 Clim left for the 4000 upgrade land.
            const characterId = createCharacter('Broke Rana', 3000);
            const houseId = await buildHouse(characterId, 'middle-of-nowhere', 'tiny');
            expect(climOf(characterId)).toBe(0);

            const up = parseResult(await handleHousingManage({
                action: 'upgrade_house', houseId, toSize: 'small',
            }, ctx));
            expect(up.error).toBe(true);
            expect(up.message).toContain('Not enough Clim');
            const house = new HousingRepository(getDb()).getHouse(houseId)!;
            expect(house.size).toBe('tiny');
            expect(house.state.project.size).toBe('tiny');
            expect(house.state.project.upgrade).toBeNull();
            expect(climOf(characterId)).toBe(0);
        });
    });

    describe('facilities (L1420-1478)', () => {
        it('installs, caps slots, counts uses per interlude and resets', async () => {
            const characterId = createCharacter('Rana', 50000);
            // Tiny house: 1 facility slot (L1408). Medium house: 3 slots and
            // tall enough for level 2/3 facilities (L1424).
            const tinyId = await buildHouse(characterId, 'middle-of-nowhere', 'tiny');
            const mediumId = await buildHouse(characterId, 'middle-of-nowhere', 'medium');
            const raw = parseResult(await handleHousingManage({
                action: 'buy_plot', characterId,
                location: 'middle-of-nowhere', size: 'tiny',
            }, ctx));
            const rawId = raw.house.id;

            // "A house that is finished can hold facilities." (L1406)
            const onRaw = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: rawId, facilityId: 'shrine',
            }, ctx));
            expect(onRaw.error).toBe(true);
            expect(onRaw.message).toContain('not finished');

            // Level gate: "a house must be at least small size to fit a
            // level 2 facility" (L1424).
            const levelGate = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: tinyId,
                facilityId: 'shrine', level: 2,
            }, ctx));
            expect(levelGate.error).toBe(true);
            expect(levelGate.message).toContain('at least small size');

            // Install (the alias 'Blacksmithing Workshop' resolves too).
            const installed = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: tinyId,
                facilityId: 'Blacksmithing Workshop',
            }, ctx));
            expect(installed.success).toBe(true);
            expect(installed.facility).toMatchObject({
                facilityId: 'blacksmith-workshop', level: 1, usesRemaining: 2,
            });
            expect(installed.cost.laborPoints).toBe(450);

            // "they only take up 1 slot regardless of facility level" (L1424)
            // + the tiny house's 1 slot (L1408).
            const duplicate = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: tinyId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(duplicate.error).toBe(true);
            expect(duplicate.message).toContain('already installed');
            const full = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: tinyId, facilityId: 'shrine',
            }, ctx));
            expect(full.error).toBe(true);
            expect(full.message).toContain('No free facility slot');

            // "A level 1 blacksmithing workshop has 2 uses ... only 2 people
            // can use it per interlude phase." (L1426)
            const use1 = parseResult(await handleHousingManage({
                action: 'use_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop', actorId: 'pc-1',
            }, ctx));
            expect(use1.error).toBe(true); // not installed in the medium house yet
            const installed2 = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(installed2.success).toBe(true);
            expect(installed2.facility.usesRemaining).toBe(2);
            const use2 = parseResult(await handleHousingManage({
                action: 'use_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop', actorId: 'pc-1',
            }, ctx));
            expect(use2.usesRemaining).toBe(1);
            expect(use2.house.state.facilities.facilities[0].usedBy).toEqual(['pc-1']);
            const use3 = parseResult(await handleHousingManage({
                action: 'use_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop', actorId: 'pc-2',
            }, ctx));
            expect(use3.usesRemaining).toBe(0);
            const use4 = parseResult(await handleHousingManage({
                action: 'use_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(use4.error).toBe(true);
            expect(use4.message).toContain('no uses remaining');

            // The next interlude phase restores the counters (L1426).
            const reset = parseResult(await handleHousingManage({
                action: 'reset_interlude_uses', houseId: mediumId,
            }, ctx));
            expect(reset.house.state.facilities.facilities[0]).toMatchObject({
                usesRemaining: 2, usedBy: [],
            });

            // Upgrades refresh to the new level's Uses; the listed level cost
            // is the canon price (L1428). The medium house fits levels 2/3.
            const up1 = parseResult(await handleHousingManage({
                action: 'upgrade_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(up1.facility).toMatchObject({ level: 2, usesRemaining: 3 });
            expect(up1.cost.laborPoints).toBe(900);
            const up2 = parseResult(await handleHousingManage({
                action: 'upgrade_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(up2.facility).toMatchObject({ level: 3, usesRemaining: 4 });
            expect(up2.cost.laborPoints).toBe(1350);
            const up3 = parseResult(await handleHousingManage({
                action: 'upgrade_facility', houseId: mediumId,
                facilityId: 'blacksmith-workshop',
            }, ctx));
            expect(up3.error).toBe(true);
            expect(up3.message).toContain('maximum level 3');

            // list_facilities reports the installed ledger + slot accounting.
            const list = parseResult(await handleHousingManage({
                action: 'list_facilities', houseId: mediumId,
            }, ctx));
            expect(list.count).toBe(1);
            expect(list.facilities[0]).toMatchObject({
                facilityId: 'blacksmith-workshop', name: 'Blacksmith Workshop',
                level: 3, usesRemaining: 4,
            });
            expect(list.slotLimit).toBe(3);
            expect(list.slotsUsed).toBe(1);
        });

        it('treats the Stable as slot-based (Slots: 2/4/6, L1430 + Effects)', async () => {
            const characterId = createCharacter('Rana', 50000);
            // Small house: 2 facility slots (L1408).
            const smallId = await buildHouse(characterId, 'middle-of-nowhere', 'small');

            const stable = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: smallId, facilityId: 'stable',
            }, ctx));
            expect(stable.success).toBe(true);
            // The Stable's counter starts at its slot count (2 at level 1).
            expect(stable.facility).toMatchObject({
                facilityId: 'stable', level: 1, usesRemaining: 2,
            });
            const stored = parseResult(await handleHousingManage({
                action: 'use_facility', houseId: smallId, facilityId: 'stable',
                actorId: 'pc-1',
            }, ctx));
            expect(stored.usesRemaining).toBe(1);
            // Slot-based facilities are untouched by the interlude reset —
            // their counter is capacity, not per-interlude uses.
            const reset = parseResult(await handleHousingManage({
                action: 'reset_interlude_uses', houseId: smallId,
            }, ctx));
            expect(reset.house.state.facilities.facilities[0].usesRemaining).toBe(1);

            // The second slot takes another facility; the third does not fit.
            const greenhouse = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: smallId, facilityId: 'greenhouse',
            }, ctx));
            expect(greenhouse.success).toBe(true);
            const shop = parseResult(await handleHousingManage({
                action: 'install_facility', houseId: smallId, facilityId: 'shop',
            }, ctx));
            expect(shop.error).toBe(true);
            expect(shop.message).toContain('No free facility slot');
        });
    });

    describe('raising animals (L1020-1042)', () => {
        it('hatches -> grows -> trains end-to-end with real husbandry checks', async () => {
            // animal_husbandry 5 + awareness 3: total = roll + 8.
            const characterId = createCharacter('Rana', 50000, {
                skills: { animal_husbandry: 5 },
                subStats: { awareness: 3 },
            });
            const houseId = await buildHouse(characterId, 'middle-of-nowhere', 'tiny');
            const stable = parseResult(await handleHousingManage({
                action: 'install_facility', houseId, facilityId: 'stable',
            }, ctx));
            expect(stable.success).toBe(true);

            // "Eggs must be hatched in a stables facility by spending an IP
            // and making an animal husbandry check." (L1028) — 12 + 3 + 5
            // = 20 vs DC 15: hatched.
            const hatch = parseResult(await handleHousingManage({
                action: 'hatch_egg', characterId, animalId: 'drake-egg',
                name: 'Storm Drake', species: 'drake', dc: 15, rollOverride: 12,
            }, ctx));
            expect(hatch.success).toBe(true);
            expect(hatch.hatched).toBe(true);
            expect(hatch.check.total).toBe(20);
            expect(hatch.animal).toMatchObject({
                id: 'drake-egg', ownerId: characterId, species: 'drake',
                stage: 'hatched', houseId,
            });
            expect(hatch.animal.state.ipSpent).toBe(1);
            expect(hatch.animal.state.hatchAttempts).toBe(1);

            // "Some eggs may take multiple IP.." (L1032) — fail, then retry.
            const miss = parseResult(await handleHousingManage({
                action: 'hatch_egg', characterId, animalId: 'egg-2',
                name: 'Ember Fox', species: 'fox', dc: 20, rollOverride: 1,
            }, ctx));
            expect(miss.hatched).toBe(false);
            expect(miss.animal.stage).toBe('egg');
            expect(miss.animal.state.ipSpent).toBe(1);
            expect(miss.animal.state.hatchAttempts).toBe(1);
            const retry = parseResult(await handleHousingManage({
                action: 'hatch_egg', characterId, animalId: 'egg-2',
                dc: 20, rollOverride: 20,
            }, ctx));
            expect(retry.hatched).toBe(true);
            expect(retry.animal.state.hatchAttempts).toBe(2);
            expect(retry.animal.state.ipSpent).toBe(2);

            // "it must be given a Growth potion by spending an IP" (L1036).
            const grow = parseResult(await handleHousingManage({
                action: 'grow_animal', characterId, animalId: 'drake-egg',
            }, ctx));
            expect(grow.success).toBe(true);
            expect(grow.animal.stage).toBe('mature');
            expect(grow.animal.state.growthPotionsUsed).toBe(1);
            expect(grow.animal.state.ipSpent).toBe(2);

            // Growing an egg is out of order (L1036).
            const growEgg = parseResult(await handleHousingManage({
                action: 'grow_animal', characterId, animalId: 'egg-3',
            }, ctx));
            expect(growEgg.error).toBe(true);
            expect(growEgg.message).toContain('Raised animal not found');

            // "a creature must be trained by spending another IP and making
            // another animal husbandry check" (L1040) — 20 + 8 = 28 vs 15.
            const train = parseResult(await handleHousingManage({
                action: 'train_animal', characterId, animalId: 'drake-egg',
                dc: 15, rollOverride: 20,
            }, ctx));
            expect(train.success).toBe(true);
            expect(train.trained).toBe(true);
            expect(train.fullyTrained).toBe(true);
            expect(train.animal.stage).toBe('trained');
            expect(train.animal.state.ipSpent).toBe(3);
            expect(train.animal.state.trainingsCompleted).toBe(1);

            // "amount of training times will vary depending on the animal"
            // (L1042) — requiredTrainings 2 needs two successes.
            await handleHousingManage({
                action: 'grow_animal', characterId, animalId: 'egg-2',
            }, ctx);
            const t1 = parseResult(await handleHousingManage({
                action: 'train_animal', characterId, animalId: 'egg-2',
                dc: 20, rollOverride: 1, requiredTrainings: 2,
            }, ctx));
            expect(t1.trained).toBe(false);
            expect(t1.fullyTrained).toBe(false);
            expect(t1.animal.stage).toBe('mature');
            expect(t1.animal.state.trainingsCompleted).toBe(0);
            const t2 = parseResult(await handleHousingManage({
                action: 'train_animal', characterId, animalId: 'egg-2',
                dc: 20, rollOverride: 20, requiredTrainings: 2,
            }, ctx));
            expect(t2.trained).toBe(true);
            expect(t2.fullyTrained).toBe(false);
            expect(t2.animal.state.trainingsCompleted).toBe(1);
            const t3 = parseResult(await handleHousingManage({
                action: 'train_animal', characterId, animalId: 'egg-2',
                dc: 20, rollOverride: 20, requiredTrainings: 2,
            }, ctx));
            expect(t3.fullyTrained).toBe(true);
            expect(t3.animal.stage).toBe('trained');

            // list_animals: both animals, filterable by owner and house.
            const list = parseResult(await handleHousingManage({
                action: 'list_animals', characterId,
            }, ctx));
            expect(list.count).toBe(2);
            expect(list.animals.map((animal: { id: string }) => animal.id).sort())
                .toEqual(['drake-egg', 'egg-2']);
            const byHouse = parseResult(await handleHousingManage({
                action: 'list_animals', houseId,
            }, ctx));
            expect(byHouse.count).toBe(2);
        });

        it('requires the stables facility (L1024) and existing animals', async () => {
            const characterId = createCharacter('Rana', 50000, {
                skills: { animal_husbandry: 5 },
                subStats: { awareness: 3 },
            });
            // No house, no stables facility.
            const noStables = parseResult(await handleHousingManage({
                action: 'hatch_egg', characterId, animalId: 'lost-egg',
                name: 'Lost Egg', dc: 15,
            }, ctx));
            expect(noStables.error).toBe(true);
            expect(noStables.message).toContain('stables facility');

            const noAnimal = parseResult(await handleHousingManage({
                action: 'grow_animal', characterId, animalId: 'nope',
            }, ctx));
            expect(noAnimal.message).toContain('Raised animal not found');
            const noChar = parseResult(await handleHousingManage({
                action: 'hatch_egg', characterId: 'nope', animalId: 'x', dc: 15,
            }, ctx));
            expect(noChar.message).toContain('Character not found');
        });
    });

    describe('house reads', () => {
        it('get_house and list_houses read the persisted ledger', async () => {
            const first = createCharacter('Rana', 50000);
            const houseId = await buildHouse(first, 'middle-of-nowhere', 'tiny');
            const second = createCharacter('Bran', 50000);

            const get = parseResult(await handleHousingManage({
                action: 'get_house', houseId,
            }, ctx));
            expect(get.house.id).toBe(houseId);
            expect(get.house.state.project.status).toBe('complete');

            const mine = parseResult(await handleHousingManage({
                action: 'list_houses', characterId: first,
            }, ctx));
            expect(mine.count).toBe(1);
            expect(mine.houses[0].id).toBe(houseId);

            const all = parseResult(await handleHousingManage({
                action: 'list_houses',
            }, ctx));
            expect(all.count).toBe(1);

            const missing = parseResult(await handleHousingManage({
                action: 'get_house', houseId: 'nope',
            }, ctx));
            expect(missing.message).toContain('House not found');
            expect(second).toBeTruthy();
        });
    });

    describe('routing', () => {
        it('accepts the get_plot_price and start_build aliases', async () => {
            const price = parseResult(await handleHousingManage({
                action: 'get_plot_price', location: 'suburbs-major-city', size: 'medium',
            }, ctx));
            expect(price.actionType).toBe('plot_price');
            expect(price.priceClim).toBe(PLOT_PRICES['suburbs-major-city'].medium);

            const characterId = createCharacter('Rana', 50000);
            const buy = parseResult(await handleHousingManage({
                action: 'start_build', characterId,
                location: 'middle-of-nowhere', size: 'tiny',
            }, ctx));
            expect(buy.actionType).toBe('buy_plot');
        });

        it('guides on an unknown action', async () => {
            const data = parseResult(await handleHousingManage({ action: 'xyz' }, ctx));
            expect(data.error).toBe('invalid_action');
            expect(data.suggestions).toBeDefined();
        });
    });
});