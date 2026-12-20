/**
 * corpse_manage Lyrian tests (P11.3) — Gather Parts & Scavenge.
 *
 * Canon (rulebook-0.13.3.md § "Encounter Conclusion actions"):
 * - Gather Parts: "You skin or remove parts from a slain monster. Each monster
 *   can only be gathered from once, unless stated otherwise. Make a survival
 *   check (Average DC is 15 for grunts, 20 for heroics and 25 for bosses). On
 *   success, you obtain the gatherable materials. On failure, you receive a %
 *   based of how close your roll was to the DC."
 * - Scavenge: "You carefully search the corpses, automatically finding any
 *   hidden loot they might have carried without having to roll."
 *
 * The Survival check runs through the P5.1 resolver (resolveSkillCheck:
 * 1d20 + affiliated Awareness sub stat + Survival skill points + the single
 * highest matching expertise, with the character's Starvation and Astra
 * Corruption applied). Partial yield scales with roundDown (rules-math).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
process.env.NODE_ENV = 'test';

import { randomUUID } from 'crypto';
import { handleCorpseManage } from '../../src/server/consolidated/corpse-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CorpseRepository } from '../../src/storage/repos/corpse.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import type { LyrianExpertise } from '../../src/schema/skills.js';

const ctx = { sessionId: 'p11-3-test' };

let db: ReturnType<typeof getDb>;
let corpseRepo: CorpseRepository;
let charRepo: CharacterRepository;
let invRepo: InventoryRepository;

beforeEach(() => {
    closeDb();
    db = getDb(':memory:');
    corpseRepo = new CorpseRepository(db);
    charRepo = new CharacterRepository(db);
    invRepo = new InventoryRepository(db);
});

afterEach(() => {
    closeDb();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const match = text.match(/<!-- CORPSE_MANAGE_JSON\n([\s\S]*?)\nCORPSE_MANAGE_JSON -->/);
    return match ? JSON.parse(match[1]) : null;
}

/** Every handler call runs inside a unit of work, like the server registration. */
const run = (args: Record<string, unknown>) =>
    atomic(() => handleCorpseManage(args, ctx as any));

const now = () => new Date().toISOString();

const SURVIVAL_EXPERTISES: LyrianExpertise[] = [
    { skill: 'survival', topic: 'Forests', points: 2 },  // +4 — highest, applies
    { skill: 'survival', topic: 'Mountains', points: 1 }, // +2 — ignored
];

/** A Lyrian hunter: mainStats present (the ruleset probe), Survival trained. */
function createLyrianHunter(overrides: {
    name?: string;
    awareness?: number;
    survival?: number;
    expertises?: LyrianExpertise[];
    starvationLevel?: number;
    astraCorruptionLevel?: number;
    unitTier?: 'pc' | 'heroic' | 'boss' | 'grunt';
    characterType?: 'pc' | 'npc' | 'enemy' | 'neutral';
} = {}) {
    const id = randomUUID();
    charRepo.create({
        id,
        name: overrides.name ?? 'Lyrian Hunter',
        race: 'Human',
        characterClass: 'Ranger',
        characterType: overrides.characterType ?? 'pc',
        level: 1,
        hp: 10,
        maxHp: 10,
        mainStats: { power: 5, focus: 4, agility: 4, toughness: 4 },
        subStats: {
            fitness: 3,
            cunning: 3,
            reason: 3,
            awareness: overrides.awareness ?? 3,
            presence: 3,
        },
        skills: { survival: overrides.survival ?? 3 },
        expertises: overrides.expertises ?? SURVIVAL_EXPERTISES,
        starvationLevel: overrides.starvationLevel ?? 0,
        astraCorruptionLevel: overrides.astraCorruptionLevel ?? 0,
        unitTier: overrides.unitTier ?? 'pc',
        createdAt: now(),
        updatedAt: now(),
    } as any);
    return charRepo.findById(id)!;
}

/** A legacy 5e fixture: stats/ac/level, NO Lyrian fields. */
function createLegacyCharacter(name = '5e Hunter') {
    const id = randomUUID();
    charRepo.create({
        id,
        name,
        stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
        hp: 20,
        maxHp: 20,
        ac: 10,
        level: 1,
        createdAt: now(),
        updatedAt: now(),
    } as any);
    return charRepo.findById(id)!;
}

function createCorpse(
    monsterName: string,
    resources: Array<{ resourceType: string; quantity: number }> = [],
    options: { characterId?: string; creatureType?: string } = {},
) {
    const monsterId = options.characterId ?? randomUUID();
    const corpse = corpseRepo.createFromDeath(monsterId, monsterName, 'enemy', {
        creatureType: options.creatureType,
    });
    if (resources.length > 0) {
        // Same direct-SQL setup the legacy theft-corpse tests use (generateLoot
        // is the production writer; randomness would muddy the yield math).
        db.prepare('UPDATE corpses SET harvestable = 1, harvestable_resources = ? WHERE id = ?')
            .run(JSON.stringify(resources.map(r => ({ ...r, harvested: false }))), corpse.id);
    }
    return corpseRepo.findById(corpse.id)!;
}

function createItem(name: string): string {
    const itemId = randomUUID();
    db.prepare(`
        INSERT INTO items (id, name, description, type, weight, value, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(itemId, name, '', 'misc', 1, 10, now(), now());
    return itemId;
}

function setCorpseCurrency(corpseId: string, clim: number): void {
    db.prepare('UPDATE corpses SET currency = ? WHERE id = ?')
        .run(JSON.stringify({ clim }), corpseId);
}

// ---------------------------------------------------------------------------
// GATHER PARTS — Survival check hydration
// ---------------------------------------------------------------------------

describe('corpse_manage Lyrian Gather Parts (P11.3)', () => {

    test('G1 - gather_parts alias runs the Survival check via resolveSkillCheck ' +
        '(Awareness sub stat + Survival points + highest expertise, starvation applied)', async () => {
        const hunter = createLyrianHunter({ awareness: 3, survival: 3, starvationLevel: 1 });
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 1 }]);

        const data = parseResult(await run({
            action: 'gather_parts', // alias of harvest
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'grunt',
            rollOverride: 10,
        }));

        expect(data.actionType).toBe('gather_parts');
        expect(data.skillCheck.roll).toBe(10);
        expect(data.skillCheck.subStatBonus).toBe(2); // awareness 3 - starvation 1
        expect(data.skillCheck.skillPoints).toBe(3);
        expect(data.skillCheck.appliedExpertise).toEqual({ topic: 'Forests', bonus: 4 });
        expect(data.skillCheck.ignoredExpertises).toEqual([{ topic: 'Mountains', bonus: 2 }]);
        expect(data.skillCheck.total).toBe(19); // 10 + 2 + 3 + 4
        expect(data.skillCheck.dc).toBe(15);
        expect(data.skillCheck.passed).toBe(true);
        expect(data.yieldPercent).toBe(100);
    });

    test('G2 - the character\'s Astra Corruption stage is applied (stage 3 does not auto-fail Survival)', async () => {
        // Astra stage 3 auto-fails PERCEPTION checks only; Survival is
        // awareness-affiliated, so the resolver must not auto-fail it.
        const hunter = createLyrianHunter({ astraCorruptionLevel: 3 });
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 1 }]);

        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'grunt',
            rollOverride: 10,
        }));

        expect(data.skillCheck.autoFailedReason).toBeNull();
        expect(data.skillCheck.total).toBe(10 + 3 + 3 + 4); // unchanged by Astra stage 3
        expect(data.skillCheck.passed).toBe(true);
    });

    test('G3 - canonical DC by slain-monster tier: grunt 15, heroic 20, boss 25', async () => {
        // Total 20 for every corpse (10 + awareness 3 + survival 3 + expertise 4).
        const hunter = createLyrianHunter();
        const tiers: Array<{ tier: 'grunt' | 'heroic' | 'boss'; dc: number; passed: boolean; yieldPercent: number }> = [
            { tier: 'grunt', dc: 15, passed: true, yieldPercent: 100 },
            { tier: 'heroic', dc: 20, passed: true, yieldPercent: 100 }, // "meets or exceeds"
            { tier: 'boss', dc: 25, passed: false, yieldPercent: 80 },  // floor(100*20/25)
        ];

        for (const { tier, dc, passed, yieldPercent } of tiers) {
            const corpse = createCorpse(`Dead ${tier}`, [{ resourceType: 'ichor', quantity: 5 }]);
            const data = parseResult(await run({
                action: 'gather_parts',
                characterId: hunter.id,
                corpseId: corpse.id,
                unitTier: tier,
                rollOverride: 10,
            }));

            expect(data.dc).toBe(dc);
            expect(data.skillCheck.dc).toBe(dc);
            expect(data.skillCheck.passed).toBe(passed);
            expect(data.yieldPercent).toBe(yieldPercent);
        }
    });

    test('G4 - success yields 100% of the materials, transferred to the harvester', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Dead Wolf', [
            { resourceType: 'wolf pelt', quantity: 2 },
            { resourceType: 'wolf fang', quantity: 3 },
        ]);

        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'grunt',
            rollOverride: 15, // total 24 >= DC 15
        }));

        expect(data.skillCheck.passed).toBe(true);
        expect(data.yieldPercent).toBe(100);
        expect(data.materials).toEqual([
            { resourceType: 'wolf pelt', quantity: 2, itemId: expect.any(String) },
            { resourceType: 'wolf fang', quantity: 3, itemId: expect.any(String) },
        ]);

        // The materials landed in the harvester's inventory.
        const inventory = invRepo.getInventory(hunter.id);
        expect(inventory.items).toHaveLength(2);
        const pelt = inventory.items.find(i => i.itemId === data.materials[0].itemId);
        const fang = inventory.items.find(i => i.itemId === data.materials[1].itemId);
        expect(pelt?.quantity).toBe(2);
        expect(fang?.quantity).toBe(3);

        // The corpse is consumed: gathered lock + every resource harvested.
        const updated = corpseRepo.findById(corpse.id)!;
        expect(updated.gathered).toBe(true);
        expect(updated.harvestableResources.every(r => r.harvested)).toBe(true);
    });

    test('G5 - failure yields a partial % of each material (roundDown scaling)', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Dead Drake', [
            { resourceType: 'drake hide', quantity: 4 },
            { resourceType: 'drake fang', quantity: 3 },
        ]);

        // Total 14 (4 + 3 + 3 + 4) vs DC 25 -> floor(100*14/25) = 56%.
        // drake hide: roundDown(4 * 56 / 100) = roundDown(2.24) = 2
        // drake fang: roundDown(3 * 56 / 100) = roundDown(1.68) = 1
        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'boss',
            rollOverride: 4,
        }));

        expect(data.skillCheck.total).toBe(14);
        expect(data.skillCheck.passed).toBe(false);
        expect(data.yieldPercent).toBe(56);
        expect(data.materials).toEqual([
            { resourceType: 'drake hide', quantity: 2, itemId: expect.any(String) },
            { resourceType: 'drake fang', quantity: 1, itemId: expect.any(String) },
        ]);
    });

    test('G6 - a 0-quantity yield still consumes the monster (once per monster)', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Dead Drake', [{ resourceType: 'drake hide', quantity: 2 }]);

        // Total 11 (1 + 3 + 3 + 4) vs DC 25 -> 44% -> roundDown(2 * 0.44) = 0.
        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'boss',
            rollOverride: 1,
        }));

        expect(data.yieldPercent).toBe(44);
        expect(data.materials).toEqual([{ resourceType: 'drake hide', quantity: 0 }]);
        expect(invRepo.getInventory(hunter.id).items).toHaveLength(0);

        const updated = corpseRepo.findById(corpse.id)!;
        expect(updated.gathered).toBe(true);
        expect(updated.harvestableResources.every(r => r.harvested)).toBe(true);
    });

    test('G7 - once per monster: a second gather errors clearly', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 1 }]);

        const first = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'grunt',
            rollOverride: 10,
        }));
        expect(first.success).toBe(true);

        const second = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            unitTier: 'grunt',
            rollOverride: 20,
        }));
        expect(second.error).toBe(true);
        expect(second.message).toContain('already gathered');
    });

    test('G8 - the DC falls back to the corpse character record\'s unitTier', async () => {
        const hunter = createLyrianHunter();
        const bossMonster = createLyrianHunter({
            name: 'Boss Monster',
            characterType: 'enemy',
            unitTier: 'boss',
        });
        const corpse = createCorpse('Boss Monster', [{ resourceType: 'trophies', quantity: 1 }], {
            characterId: bossMonster.id,
        });

        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            // no unitTier param — resolved from the corpse's character record
            rollOverride: 10,
        }));

        expect(data.unitTier).toBe('boss');
        expect(data.dc).toBe(25);
    });

    test('G9 - an unresolvable monster tier errors with the canon requirement', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Nameless Corpse', [{ resourceType: 'parts', quantity: 1 }]);

        const data = parseResult(await run({
            action: 'gather_parts',
            characterId: hunter.id,
            corpseId: corpse.id,
            rollOverride: 10,
        }));

        expect(data.error).toBe(true);
        expect(data.message).toContain('tier');
        expect(data.message).toContain('grunt/heroic/boss');
    });
});

// ---------------------------------------------------------------------------
// SCAVENGE — automatic hidden loot + Clim discovery
// ---------------------------------------------------------------------------

describe('corpse_manage Lyrian Scavenge (P11.3)', () => {

    test('S1 - scavenge automatically finds hidden loot and Clim, no roll', async () => {
        const scavenger = createLyrianHunter({ name: 'Scavenger' });
        charRepo.updateCurrency(scavenger.id, { clim: 5 });

        const corpse = createCorpse('Dead Goblin', []);
        const swordId = createItem('Rusty Sword');
        const coinId = createItem('Copper Coins');
        corpseRepo.addToCorpseInventory(corpse.id, swordId, 1);
        corpseRepo.addToCorpseInventory(corpse.id, coinId, 3);
        setCorpseCurrency(corpse.id, 25);

        const data = parseResult(await run({
            action: 'scavenge',
            characterId: scavenger.id,
            corpseId: corpse.id,
        }));

        expect(data.success).toBe(true);
        expect(data.hiddenLootFound).toBe(true); // "without having to roll"
        expect(data.items).toHaveLength(2);
        expect(data.clim).toBe(25);

        // Items transferred to the scavenger's inventory.
        const inventory = invRepo.getInventory(scavenger.id);
        expect(inventory.items).toHaveLength(2);
        const sword = inventory.items.find(i => i.itemId === swordId);
        const coins = inventory.items.find(i => i.itemId === coinId);
        expect(sword?.quantity).toBe(1);
        expect(coins?.quantity).toBe(3);

        // Clim transferred via CharacterRepository.updateCurrency: the found
        // 25 adds to the scavenger's 5, scalar clim mirror in sync.
        const updated = charRepo.findById(scavenger.id)!;
        expect(updated.currency.clim).toBe(30);
        expect(updated.clim).toBe(30);
    });

    test('S2 - scavenging a stripped corpse finds nothing new (idempotent)', async () => {
        const scavenger = createLyrianHunter();
        const corpse = createCorpse('Empty Corpse', []);
        setCorpseCurrency(corpse.id, 10);

        const first = parseResult(await run({
            action: 'scavenge',
            characterId: scavenger.id,
            corpseId: corpse.id,
        }));
        expect(first.clim).toBe(10);

        const second = parseResult(await run({
            action: 'scavenge',
            characterId: scavenger.id,
            corpseId: corpse.id,
        }));
        expect(second.success).toBe(true);
        expect(second.items).toHaveLength(0);
        expect(second.clim).toBe(0); // currency already looted
    });
});

// ---------------------------------------------------------------------------
// UNIT OF WORK — rollback safety
// ---------------------------------------------------------------------------

describe('corpse_manage unit-of-work safety', () => {

    test('U1 - a failed unit rolls back every scavenge write', async () => {
        const scavenger = createLyrianHunter();
        charRepo.updateCurrency(scavenger.id, { clim: 5 });

        const corpse = createCorpse('Dead Goblin', []);
        const itemId = createItem('Hidden Gem');
        corpseRepo.addToCorpseInventory(corpse.id, itemId, 2);
        setCorpseCurrency(corpse.id, 25);

        await atomic(async () => {
            corpseRepo.scavengeCorpse(corpse.id, scavenger.id);
            throw new Error('boom');
        }).catch(() => undefined);

        // Nothing survived the rollback.
        expect(charRepo.findById(scavenger.id)!.currency.clim).toBe(5);
        expect(invRepo.getInventory(scavenger.id).items).toHaveLength(0);
        const updated = corpseRepo.findById(corpse.id)!;
        expect(updated.currencyLooted).toBe(false);
        expect(corpseRepo.getAvailableLoot(corpse.id)).toHaveLength(1);
    });

    test('U2 - a failed unit rolls back the gather lock and the materials', async () => {
        const hunter = createLyrianHunter();
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 2 }]);

        await atomic(async () => {
            corpseRepo.gatherParts(corpse.id, hunter.id, { rollTotal: 19, dc: 15, tier: 'grunt' });
            throw new Error('boom');
        }).catch(() => undefined);

        const updated = corpseRepo.findById(corpse.id)!;
        expect(updated.gathered).toBe(false);
        expect(updated.harvestableResources.every(r => !r.harvested)).toBe(true);
        expect(invRepo.getInventory(hunter.id).items).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// LEGACY 5e HARVEST FALLBACK (@deprecated Remove in Phase 12.4)
// ---------------------------------------------------------------------------

describe('corpse_manage legacy 5e harvest fallback', () => {

    test('L1 - a 5e character (no Lyrian fields) keeps the roll/DC harvest behavior', async () => {
        const hunter = createLegacyCharacter();
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 1 }]);

        const data = parseResult(await run({
            action: 'harvest',
            characterId: hunter.id,
            corpseId: corpse.id,
            resourceType: 'wolf pelt',
            skillRoll: 15,
            skillDC: 12,
        }));

        expect(data.harvestedBy).toBe(hunter.id);
        expect(data.resourceType).toBe('wolf pelt');
        expect(data.quantity).toBe(1);
        expect(data.skillCheck).toEqual({ roll: 15, dc: 12, passed: true });
        expect(data.actionType).toBeUndefined();
    });

    test('L2 - a failed legacy roll keeps the legacy failure reason', async () => {
        const hunter = createLegacyCharacter();
        const corpse = createCorpse('Dead Wolf', [{ resourceType: 'wolf pelt', quantity: 1 }]);

        const data = parseResult(await run({
            action: 'harvest',
            characterId: hunter.id,
            corpseId: corpse.id,
            resourceType: 'wolf pelt',
            skillRoll: 5,
            skillDC: 12,
        }));

        expect(data.success).toBe(false);
        expect(data.reason).toContain('Failed skill check');
    });
});

// ---------------------------------------------------------------------------
// CLIM CURRENCY LOOTING
// ---------------------------------------------------------------------------

describe('corpse_manage Clim currency looting', () => {

    test('C1 - loot_currency transfers the corpse Clim to the looter', async () => {
        const looter = createLyrianHunter();
        charRepo.updateCurrency(looter.id, { clim: 10 });

        const corpse = createCorpse('Dead Goblin', []);
        setCorpseCurrency(corpse.id, 40);

        const data = parseResult(await run({
            action: 'loot_currency',
            characterId: looter.id,
            corpseId: corpse.id,
        }));

        expect(data.success).toBe(true);
        expect(data.currency).toEqual({ clim: 40 });
        expect(data.transferred).toBe(true);
        expect(charRepo.findById(looter.id)!.currency.clim).toBe(50);
    });

    test('C2 - loot all reports and transfers the corpse Clim alongside the items', async () => {
        const looter = createLyrianHunter();
        const corpse = createCorpse('Dead Goblin', []);
        const itemId = createItem('Goblin Trinket');
        corpseRepo.addToCorpseInventory(corpse.id, itemId, 1);
        setCorpseCurrency(corpse.id, 15);

        const data = parseResult(await run({
            action: 'loot',
            characterId: looter.id,
            corpseId: corpse.id,
            lootAll: true,
        }));

        expect(data.success).toBe(true);
        expect(data.itemsLooted).toHaveLength(1);
        expect(data.currencyLooted).toEqual({ clim: 15 });
        expect(charRepo.findById(looter.id)!.currency.clim).toBe(15);
    });
});

// ---------------------------------------------------------------------------
// LOOTED-FLAG PERSISTENCE (H2-1e) — travel_manage loot re-runs
// ---------------------------------------------------------------------------

describe('corpse looted-flag persistence (H2-1e)', () => {

    test('M1 - markLooted flags a stripped corpse so a loot re-run skips it', () => {
        const corpse = createCorpse('Dead Goblin', []);
        setCorpseCurrency(corpse.id, 10);
        // A currency-only corpse never passes through lootItem, so the
        // looted flag only lands via markLooted.
        expect(corpseRepo.findById(corpse.id)!.looted).toBe(false);

        corpseRepo.markLooted(corpse.id);

        expect(corpseRepo.findById(corpse.id)!.looted).toBe(true);
    });

    test('M2 - lootAll flips the looted flag when the last item leaves', () => {
        const looter = createLyrianHunter();
        const corpse = createCorpse('Dead Goblin', []);
        const swordId = createItem('Rusty Sword');
        corpseRepo.addToCorpseInventory(corpse.id, swordId, 1);

        const looted = corpseRepo.lootAll(corpse.id, looter.id, false);
        expect(looted).toHaveLength(1);
        expect(looted[0].transferred).toBe(false);
        expect(corpseRepo.getAvailableLoot(corpse.id)).toHaveLength(0);
        expect(corpseRepo.findById(corpse.id)!.looted).toBe(true);
    });
});