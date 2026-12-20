/**
 * rest_manage Lyrian tests (P9.1 + P9.2) — 8h Rest, Food Mana Recovery, Starvation.
 *
 * Canon (rulebook-0.13.3.md):
 * - § "Food and Rest" (L1496-1514): "A rest usually takes 8 hours ... If a
 *   rest is interrupted, it may be continued if the interruption is no longer
 *   than one hour." + healing tiers "1x Toughness: Sleeping on the floor.
 *   2x Toughness: A camp or basic accommodations 3x Toughness: Luxury
 *   accommodations" (L1502-1504).
 * - "You can eat one food item to recover mana at any time, and you regain
 *   the ability to eat for mana after you've rested." (L1506); food quality
 *   tiers "1 Mana: A small snack, Meager Meals 2 Mana: A basic meal or
 *   rations 3 Mana: A well cooked gourmet meal 4 Mana: Legendary food..."
 *   (L1508).
 * - § "Rest Actions:" (L1510-1514): "During a rest, each adventurer can take
 *   one rest action. Most rest actions, but not all, require the use of a kit
 *   such as a Medical Kit, or setting up a Camp Kit. There are also abilities
 *   in class that can be used as a rest action."
 * - § "Starvation:" (L1516-1522): "At least 40 food units or a ration per
 *   day" else +1 starvation level per hungry day; "your Burden Limit is
 *   reduced by 5 and travel speed is decreased by 25% ... each level of
 *   starvation reduces all your primary and secondary stats by 1. If this
 *   reduces, your toughness to 0, the effects of starvation become lethal on
 *   the next day. After another day of not eating, you suffer a mortal wound."
 * - Rest phase (L1590-1596): "During this phase players regain HP, and their
 *   ability to regain Mana from food. Each player can use one rest action
 *   during a rest phase." + "Players may also use EXP to purchase new skills
 *   and abilities." (the EXP spend window — NOT new classes).
 * - Injury table (L941): "Spirit Circuit Injury: You do not regenerate mana
 *   from food."
 *
 * The pure engine (src/engine/lyrian/sustenance.ts, P9.2, commit bc3c76e)
 * owns the rules; this suite pins the rest_manage wiring (P9.1) — the
 * Lyrian 8h rest, eat, advance_day actions, the legacy short/long routing,
 * and the persistence through CharacterRepository (one writer: characters).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
process.env.NODE_ENV = 'test';

import { randomUUID } from 'crypto';
import { handleRestManage, RestManageTool } from '../../src/server/consolidated/rest-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import { LYRIAN_FOOD_MANA_RECOVERY } from '../../src/engine/lyrian/sustenance.js';

const ctx = { sessionId: 'p9-1-test', worldId: '' };

let db: ReturnType<typeof getDb>;
let charRepo: CharacterRepository;
let invRepo: InventoryRepository;

beforeEach(() => {
    closeDb();
    db = getDb(':memory:');
    charRepo = new CharacterRepository(db);
    invRepo = new InventoryRepository(db);
});

afterEach(() => {
    closeDb();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every handler call runs inside a unit of work, like the server registration. */
const run = (args: Record<string, unknown>) =>
    atomic(() => handleRestManage(args, ctx as any));

const now = () => new Date().toISOString();

/** Legal creation arrays: main [5,4,4,3], sub [5,4,3,2,1] (any order). */
const BASE_MAIN = { power: 4, focus: 3, agility: 4, toughness: 4 };
const BASE_SUB = { fitness: 3, cunning: 3, reason: 3, awareness: 3, presence: 3 };

/** A Lyrian character: mainStats present — the ruleset probe (P7.6 precedent). */
function createLyrian(overrides: Record<string, unknown> = {}) {
    const id = randomUUID();
    charRepo.create({
        id,
        name: 'Lyrian Adventurer',
        characterType: 'pc',
        hp: 10,
        maxHp: 100,
        mainStats: BASE_MAIN,
        subStats: BASE_SUB,
        mana: 0,
        maxMana: 10,
        ...overrides,
        createdAt: now(),
        updatedAt: now(),
    } as any);
    return charRepo.findById(id)!;
}

/** A legacy 5e fixture: stats/ac/level, NO Lyrian fields. */
function createLegacy5e(name = '5e Fighter') {
    const id = randomUUID();
    charRepo.create({
        id,
        name,
        characterType: 'pc',
        level: 5,
        hp: 20,
        maxHp: 45,
        ac: 16,
        stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 8 },
        createdAt: now(),
        updatedAt: now(),
    } as any);
    return charRepo.findById(id)!;
}

/** The character token sits in an active encounter (lyrian-progression pattern). */
function seedActiveEncounter(characterId: string) {
    db.prepare(
        `INSERT INTO encounters (id, tokens, round, active_token_id, status, created_at, updated_at)
         VALUES (?, ?, 1, ?, 'active', ?, ?)`
    ).run(
        'enc-active',
        JSON.stringify([{ id: characterId, name: 'Lyrian Adventurer', hp: 10, maxHp: 100, conditions: [] }]),
        characterId,
        now(),
        now()
    );
}

/** rest_manage returns plain JSON (no rich-text branch) — parse it directly. */
function parse(result: { content: Array<{ type: string; text: string }> }) {
    return JSON.parse(result.content[0].text);
}

// ---------------------------------------------------------------------------
// Lyrian 8h rest (P9.1)
// ---------------------------------------------------------------------------

describe('rest_manage Lyrian 8h rest (P9.1)', () => {
    it.each([
        ['floor', 1, 4],
        ['camp', 2, 8],
        ['basic', 2, 8],
        ['luxury', 3, 12],
    ])('accommodation %s heals %dx effective Toughness (%i HP)', async (accommodation, multiplier, hp) => {
        const pc = createLyrian();
        const data = parse(await run({ action: 'rest', characterId: pc.id, accommodation }));
        expect(data.success).toBe(true);
        expect(data.restType).toBe('lyrian_8h');
        expect(data.restHours).toBe(8);
        expect(data.accommodation).toBe(accommodation);
        expect(data.healingMultiplier).toBe(multiplier);
        expect(data.previousHp).toBe(10);
        expect(data.newHp).toBe(10 + hp);
        expect(data.hpRestored).toBe(hp);
        // Persisted through CharacterRepository (DB is the source of truth).
        expect(charRepo.findById(pc.id)!.hp).toBe(10 + hp);
    });

    it('defaults to camp accommodations when unspecified', async () => {
        const pc = createLyrian();
        const data = parse(await run({ action: 'rest', characterId: pc.id }));
        expect(data.accommodation).toBe('camp');
        expect(data.healingMultiplier).toBe(2);
        expect(data.hpRestored).toBe(8);
    });

    it('applies the starvation penalty to effective Toughness', async () => {
        // Toughness 4 at starvation level 2 -> effective 2; camp heals 2x2.
        const pc = createLyrian({ starvationLevel: 2 });
        const data = parse(await run({ action: 'rest', characterId: pc.id, accommodation: 'camp' }));
        expect(data.effectiveToughness).toBe(2);
        expect(data.hpRestored).toBe(4);
    });

    it('heals nothing when starvation floors Toughness at 0', async () => {
        const pc = createLyrian({ starvationLevel: 4 });
        const data = parse(await run({ action: 'rest', characterId: pc.id, accommodation: 'luxury' }));
        expect(data.effectiveToughness).toBe(0);
        expect(data.hpRestored).toBe(0);
    });

    it('clamps healing at maxHp', async () => {
        const pc = createLyrian({ hp: 98 });
        const data = parse(await run({ action: 'rest', characterId: pc.id, accommodation: 'luxury' }));
        expect(data.newHp).toBe(100);
        expect(data.hpRestored).toBe(2);
    });

    it('blocks resting during an active encounter', async () => {
        const pc = createLyrian();
        seedActiveEncounter(pc.id);
        const data = parse(await run({ action: 'rest', characterId: pc.id }));
        expect(data.error).toBe(true);
        expect(data.message).toContain('combat');
        expect(charRepo.findById(pc.id)!.hp).toBe(10); // rolled back, nothing persisted
    });

    it('restores the eat-for-mana use (resetRestEatingFlag)', async () => {
        // "you regain the ability to eat for mana after you've rested" (L1506)
        const pc = createLyrian({ hasEatenForMana: true });
        const data = parse(await run({ action: 'rest', characterId: pc.id }));
        expect(data.hasEatenForMana).toBe(false);
        expect(charRepo.findById(pc.id)!.hasEatenForMana).toBe(false);
    });

    it('records the one Rest Action and opens the EXP spend window', async () => {
        // "During a rest, each adventurer can take one rest action." (L1512)
        const pc = createLyrian();
        const data = parse(await run({ action: 'rest', characterId: pc.id, restAction: 'medical_kit' }));
        expect(data.restActionUsed).toBe('medical_kit');
        // Rest phase: "Players may also use EXP to purchase new skills and
        // abilities." (L1596) — but NOT new classes.
        expect(data.expSpendWindowOpen).toBe(true);
    });

    it('restActionUsed is null when no rest action is taken', async () => {
        const pc = createLyrian();
        const data = parse(await run({ action: 'rest', characterId: pc.id }));
        expect(data.restActionUsed).toBeNull();
        expect(data.expSpendWindowOpen).toBe(true);
    });

    it('rejects a legacy 5e character with no Lyrian sheet', async () => {
        const legacy = createLegacy5e();
        const data = parse(await run({ action: 'rest', characterId: legacy.id }));
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/Lyrian/);
    });

    it('errors on an unknown character', async () => {
        const data = parse(await run({ action: 'rest', characterId: randomUUID() }));
        expect(data.error).toBe(true);
        expect(data.message).toContain('not found');
    });
});

// ---------------------------------------------------------------------------
// eat — Food Mana Recovery (P9.2)
// ---------------------------------------------------------------------------

describe('rest_manage eat — Food Mana Recovery (P9.2)', () => {
    it.each(Object.entries(LYRIAN_FOOD_MANA_RECOVERY))(
        'tier %s recovers %i Mana and spends the once-per-rest use',
        async (foodTier, mana) => {
            const pc = createLyrian();
            const data = parse(await run({ action: 'eat', characterId: pc.id, foodTier }));
            expect(data.success).toBe(true);
            expect(data.foodTier).toBe(foodTier);
            expect(data.manaBefore).toBe(0);
            expect(data.manaRecovered).toBe(mana);
            expect(data.manaAfter).toBe(mana);
            expect(data.hasEatenForMana).toBe(true);
            const updated = charRepo.findById(pc.id)!;
            expect(updated.mana).toBe(mana);
            expect(updated.hasEatenForMana).toBe(true);
        }
    );

    it('clamps recovery at maxMana', async () => {
        const pc = createLyrian({ mana: 9 });
        const data = parse(await run({ action: 'eat', characterId: pc.id, foodTier: 'legendary' }));
        expect(data.manaRecovered).toBe(1);
        expect(data.manaAfter).toBe(10);
    });

    it('blocks a second eat-for-mana use in the same rest', async () => {
        const pc = createLyrian();
        parse(await run({ action: 'eat', characterId: pc.id, foodTier: 'snack' }));
        const data = parse(await run({ action: 'eat', characterId: pc.id, foodTier: 'gourmet' }));
        expect(data.success).toBe(false);
        expect(data.reason).toBe('already_eaten_for_mana');
        expect(data.manaAfter).toBe(1); // unchanged
    });

    it('is blocked by the Spirit Circuit Injury', async () => {
        // "Spirit Circuit Injury: You do not regenerate mana from food." (L941)
        const pc = createLyrian({
            injuries: [{
                id: randomUUID(),
                type: 'spirit_circuit',
                name: 'Spirit Circuit Injury',
                effect: 'You do not regenerate mana from food.',
            }],
        });
        const data = parse(await run({ action: 'eat', characterId: pc.id, foodTier: 'legendary' }));
        expect(data.success).toBe(false);
        expect(data.reason).toBe('spirit_circuit_injury');
        expect(data.manaAfter).toBe(0);
        // The injury outranks the per-rest check — the use is never spent.
        expect(charRepo.findById(pc.id)!.hasEatenForMana).toBe(false);
    });

    it('consumes the supplied food item from inventory', async () => {
        const pc = createLyrian();
        db.prepare(`INSERT INTO items (id, name, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
            .run('ration-item', 'Military Ration', 'consumable', now(), now());
        invRepo.addItem(pc.id, 'ration-item', 2);
        const data = parse(await run({
            action: 'eat', characterId: pc.id, foodTier: 'ration', itemId: 'ration-item',
        }));
        expect(data.success).toBe(true);
        expect(data.itemIdConsumed).toBe('ration-item');
        const remaining = invRepo.getInventory(pc.id).items.find(i => i.itemId === 'ration-item');
        expect(remaining?.quantity).toBe(1);
    });

    it('rejects a legacy 5e character with no Lyrian sheet', async () => {
        const legacy = createLegacy5e();
        const data = parse(await run({ action: 'eat', characterId: legacy.id, foodTier: 'snack' }));
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/Lyrian/);
    });

    it('top-level inputSchema declares the Lyrian eat fields (withSession stripping)', () => {
        const parsed = RestManageTool.inputSchema.parse({
            action: 'eat',
            characterId: 'char-1',
            foodTier: 'gourmet',
            itemId: 'ration-item',
        });
        expect(parsed.foodTier).toBe('gourmet');
        expect(parsed.itemId).toBe('ration-item');
    });
});

// ---------------------------------------------------------------------------
// advance_day — Starvation (P9.2)
// ---------------------------------------------------------------------------

describe('rest_manage advance_day — Starvation (P9.2)', () => {
    it('a fed day (>= 40 food units) consumes 40 units and clears starvation', async () => {
        const pc = createLyrian({ starvationLevel: 2, burdenLimit: 5 });
        const data = parse(await run({
            action: 'advance_day', characterId: pc.id, foodUnitsAvailable: 50,
        }));
        expect(data.success).toBe(true);
        expect(data.ate).toBe(true);
        expect(data.foodUnitsRemaining).toBe(10);
        expect(data.starvationLevelBefore).toBe(2);
        expect(data.starvationLevel).toBe(0);
        expect(data.penalties).toEqual({
            burdenLimitReduction: 0,
            travelSpeedMultiplier: 1,
            statPenaltyPerStat: 0,
        });
        const updated = charRepo.findById(pc.id)!;
        expect(updated.starvationLevel).toBe(0);
        // The flat -5 Burden penalty lifts when the day is fed.
        expect(updated.burdenLimit).toBe(10);
    });

    it('falls back to a ration when bulk food is short', async () => {
        const pc = createLyrian();
        const data = parse(await run({
            action: 'advance_day', characterId: pc.id, foodUnitsAvailable: 10, rationsAvailable: 1,
        }));
        expect(data.ate).toBe(true);
        expect(data.foodUnitsRemaining).toBe(10);
        expect(data.rationsRemaining).toBe(0);
        expect(data.starvationLevel).toBe(0);
    });

    it('escalates starvation day by day to the Mortally Wounded wound', async () => {
        const pc = createLyrian(); // Toughness 4, no food at all
        const args = { action: 'advance_day', characterId: pc.id };

        // Days 1-3: levels 1-3, effective toughness 3/2/1 — no flags yet.
        for (let day = 1; day <= 3; day++) {
            const data = parse(await run(args));
            expect(data.ate).toBe(false);
            expect(data.starvationLevel).toBe(day);
            expect(data.effectiveToughness).toBe(4 - day);
            expect(data.lethalWarning).toBe(false);
            expect(data.mortallyWounded).toBe(false);
            expect(data.penalties.burdenLimitReduction).toBe(5);
            expect(data.penalties.travelSpeedMultiplier).toBe(0.75);
            expect(data.penalties.statPenaltyPerStat).toBe(day);
        }
        // The flat -5 Burden penalty applied exactly at the first transition.
        expect(charRepo.findById(pc.id)!.burdenLimit).toBe(5);

        // Day 4: toughness reaches 0 — "the effects of starvation become
        // lethal on the next day" (L1522).
        const day4 = parse(await run(args));
        expect(day4.starvationLevel).toBe(4);
        expect(day4.effectiveToughness).toBe(0);
        expect(day4.lethalWarning).toBe(true);
        expect(day4.mortallyWounded).toBe(false);

        // Day 5: "After another day of not eating, you suffer a mortal wound."
        const day5 = parse(await run(args));
        expect(day5.mortallyWounded).toBe(true);
        const updated = charRepo.findById(pc.id)!;
        expect(updated.starvationLevel).toBe(5);
        expect(updated.conditions.some(c => c.name === 'Mortally Wounded')).toBe(true);
    });

    it('eating on the lethal day avoids the mortal wound', async () => {
        const pc = createLyrian({ starvationLevel: 4, burdenLimit: 5 });
        const data = parse(await run({
            action: 'advance_day', characterId: pc.id, foodUnitsAvailable: 40,
        }));
        expect(data.ate).toBe(true);
        expect(data.starvationLevel).toBe(0);
        expect(data.mortallyWounded).toBe(false);
        expect(charRepo.findById(pc.id)!.burdenLimit).toBe(10);
    });

    it('rejects a legacy 5e character with no Lyrian sheet', async () => {
        const legacy = createLegacy5e();
        const data = parse(await run({ action: 'advance_day', characterId: legacy.id }));
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/Lyrian/);
    });

    it('top-level inputSchema declares the advance_day fields (withSession stripping)', () => {
        const parsed = RestManageTool.inputSchema.parse({
            action: 'advance_day',
            characterId: 'char-1',
            foodUnitsAvailable: 50,
            rationsAvailable: 1,
        });
        expect(parsed.foodUnitsAvailable).toBe(50);
        expect(parsed.rationsAvailable).toBe(1);
    });
});

// ---------------------------------------------------------------------------
// Legacy routing (transitional until Phase 12.4)
// ---------------------------------------------------------------------------

describe('rest_manage legacy routing (transitional until P12.4)', () => {
    it('Lyrian short rest rejects with a pointer to the Lyrian actions', async () => {
        const pc = createLyrian();
        for (const action of ['short', 'short_rest']) {
            const data = parse(await run({ action, characterId: pc.id }));
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/no Short Rest/i);
            expect(data.message).toContain('rest');
            expect(data.message).toContain('eat');
        }
    });

    it('Lyrian long rest routes to the 8h rest (default camp accommodations)', async () => {
        const pc = createLyrian();
        const data = parse(await run({ action: 'long', characterId: pc.id }));
        expect(data.success).toBe(true);
        expect(data.restType).toBe('lyrian_8h');
        expect(data.healingMultiplier).toBe(2);
        expect(data.hpRestored).toBe(8);
    });

    it('legacy short rest recovers CON modifier HP (hit dice removed in P12.4)', async () => {
        const legacy = createLegacy5e();
        const data = parse(await run({ action: 'short', characterId: legacy.id }));
        expect(data.restType).toBe('short');
        // The legacy fixture has CON 14: +2 modifier healing.
        expect(data.hpRestored).toBe(2);
        expect(data.newHp).toBe(22);
    });

    it('legacy 5e long rest still restores to full HP', async () => {
        const legacy = createLegacy5e();
        const data = parse(await run({ action: 'long', characterId: legacy.id }));
        expect(data.restType).toBe('long');
        expect(data.newHp).toBe(45);
    });

    it('tool description + action schemas surface the Lyrian actions', () => {
        expect(RestManageTool.description).toContain('rest');
        expect(RestManageTool.description).toContain('long');
        expect(RestManageTool.description).toContain('short');
        expect(RestManageTool.description).toContain('eat');
        expect(RestManageTool.description).toContain('advance_day');
        expect(RestManageTool.actionSchemas.rest.aliases).toEqual(
            expect.arrayContaining(['take_rest'])
        );
        expect(RestManageTool.actionSchemas.eat.aliases).toEqual(
            expect.arrayContaining(['eat_food'])
        );
        expect(RestManageTool.actionSchemas.advance_day.aliases).toEqual(
            expect.arrayContaining(['next_day'])
        );
    });
});