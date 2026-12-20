/**
 * P4.4 — Lyrian Chronicles v0.13.3 buy_breakthrough + finalize_creation.
 * (LyrianProgressionService + character_manage:buy_breakthrough /
 * character_manage:finalize_creation).
 *
 * Canon (rulebook-0.13.3.md):
 *  - § Character Creation step 3: "Each character starts with 300 exp that
 *    can only be used on breakthroughs. This EXP is not added to your spirit
 *    core and any exp not spent during this time is removed after the
 *    character creation process." — the creation pool is isolated from Spirit
 *    Core; finalize_creation removes the leftover.
 *  - § EXP: "Any EXP you spend is added to your Spirit Core." — normal-EXP
 *    purchases grow Spirit Core by the cost; "Until the trial is completed,
 *    EXP cannot be spent past 9999 exp" (Skybound Trial).
 *  - § Breakthroughs: "The cost listed in a breakthrough is how much
 *    experience it costs to purchase. ... Unlike learning a class,
 *    Breakthroughs do not cost an interlude point. You can only take each
 *    Breakthrough once unless it is specified in the description." — 0 IP;
 *    once-only unless catalog `repeatable` (repeatables stack a rank).
 *  - Primary Stat Training (catalog description): "Each time you take this
 *    breakthrough the cost increases by 100, up to a maximum of 700."
 *  - 5 breakthroughs link a True Ability via `abilityId` (Flight ×2, the
 *    summon contracts ×3) — the linked ability joins known abilities.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    LyrianBreakthroughNotFoundError,
    LYRIAN_SPIRIT_CORE_EXP_CAP,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { findLyrianBreakthrough, findLyrianAbility } from '../../src/content/lyrian-catalog';
import { handleCharacterManage } from '../../src/server/consolidated/character-manage';
import { getDb, closeDb } from '../../src/storage/index';
import { FIXED_TIMESTAMP } from '../fixtures';

// ── helpers ────────────────────────────────────────────────────────────────

function freshDb(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db);
    return db;
}

interface SeedOptions {
    primaryRace?: string;
    exp?: number;
    spiritCore?: number;
    interludePoints?: number;
    errandPoints?: number;
    skyboundCompleted?: boolean;
    creationBreakthroughExp?: number;
    clim?: number;
}

let charSeq = 0;

/** Canonical creation stats (P3.7 arrays [5,4,4,3] / [5,4,3,2,1]). */
const MAIN_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const SUB_STATS = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-breakthrough-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Breakthrough Tester',
        hp: 50,
        maxHp: 50,
        characterType: 'pc',
        primaryRace: options.primaryRace ?? 'human',
        mainStats: { ...MAIN_STATS },
        subStats: { ...SUB_STATS },
        exp: options.exp ?? 1000,
        spiritCore: options.spiritCore ?? 0,
        interludePoints: options.interludePoints ?? 3,
        errandPoints: options.errandPoints ?? 3,
        skyboundCompleted: options.skyboundCompleted ?? false,
        creationBreakthroughExp: options.creationBreakthroughExp ?? 0,
        clim: options.clim ?? 0,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
    } as any);
    return id;
}

/** Extract the embedded JSON (or plain JSON) from a formatted MCP response. */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

const ctx = { sessionId: 'test', worldId: '' };

// Catalog-resolved breakthrough fixtures.
const RACIAL_FLIGHT = findLyrianBreakthrough('racial-flight')!; // 300 EXP, unique, grants Flight
const CELESTIAL_DRAGON = findLyrianBreakthrough('celestial-dragon--ryujin-')!; // 300 EXP, unique, SAME abilityId
const FLIGHT = findLyrianAbility(RACIAL_FLIGHT.abilityId!)!;
const PRIMARY_STAT_TRAINING = findLyrianBreakthrough('primary-stat-training')!; // 400, repeatable, escalating
const ELEMENTAL_AFFINITY = findLyrianBreakthrough('elemental-affinity')!; // 150, repeatable
const ORGANIZED_INVENTORY = findLyrianBreakthrough('organized-inventory')!; // 100, unique

// ── creation pool vs normal EXP ────────────────────────────────────────────

describe('LyrianProgressionService.buyBreakthrough — creation pool vs normal EXP', () => {
    it('creation-pool purchase spends the pool and leaves EXP and Spirit Core untouched', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300, exp: 1000, spiritCore: 0 });
        const service = new LyrianProgressionService(db);

        const result = service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true });

        expect(result.costs).toMatchObject({
            expGross: 300,
            pool: 'creation',
            expSpent: 300,
            spiritCoreGained: 0,
        });
        expect(result.breakthroughProgress).toMatchObject({
            breakthroughId: 'racial-flight',
            rank: 1,
            expSpent: 300,
            fromCreationPool: true,
        });
        expect(result.character.creationBreakthroughExp).toBe(0);
        expect(result.character.exp).toBe(1000); // pool purchase leaves class EXP untouched
        // "This EXP is not added to your spirit core."
        expect(result.character.spiritCore).toBe(0);
        // "Breakthroughs do not cost an interlude point."
        expect(result.character.interludePoints).toBe(3);
        expect(result.message).toContain('Racial Flight');
    });

    it('creation-pool purchase rejects when the pool cannot cover the cost', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 100 });
        const service = new LyrianProgressionService(db);
        expect(() => service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true }))
            .toThrow(/creation/i);
    });

    it('normal EXP purchase deducts EXP and adds the cost to Spirit Core (0 IP)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 0 });
        const service = new LyrianProgressionService(db);

        // Default mode once creation is finalized: normal EXP.
        const result = service.buyBreakthrough(charId, 'elemental-affinity');

        expect(result.costs).toMatchObject({
            expGross: 150,
            pool: 'exp',
            expSpent: 150,
            spiritCoreGained: 150,
        });
        expect(result.breakthroughProgress.fromCreationPool).toBe(false);
        expect(result.character.exp).toBe(850);
        // "Any EXP you spend is added to your Spirit Core."
        expect(result.character.spiritCore).toBe(150);
        expect(result.character.interludePoints).toBe(3);
    });

    it('normal EXP purchase rejects insufficient EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 100 });
        const service = new LyrianProgressionService(db);
        expect(() => service.buyBreakthrough(charId, 'elemental-affinity'))
            .toThrow(/EXP/);
    });

    it('an unknown breakthrough is rejected with close-match suggestions', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        let error: unknown;
        try {
            service.buyBreakthrough(charId, 'fligh');
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(LyrianBreakthroughNotFoundError);
        expect((error as LyrianBreakthroughNotFoundError).suggestions.join(' '))
            .toMatch(/Racial Flight/);
    });
});

// ── once-only vs repeatable ────────────────────────────────────────────────

describe('LyrianProgressionService.buyBreakthrough — once-only vs repeatable', () => {
    it('a unique breakthrough can only be taken once', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        const first = service.buyBreakthrough(charId, 'organized-inventory');
        expect(first.rank).toBe(1);
        expect(first.breakthroughProgress.rank).toBe(1);

        // "You can only take each Breakthrough once unless it is specified
        // in the description." — Organized Inventory is not repeatable.
        expect(() => service.buyBreakthrough(charId, 'organized-inventory'))
            .toThrow(/once/);
        expect(classRepo.getBreakthrough(charId, 'organized-inventory')!.rank).toBe(1);
    });

    it('repeatable breakthroughs stack ranks; Primary Stat Training escalates +100 per acquisition, capped at 700', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 5000 });
        const service = new LyrianProgressionService(db);

        // Catalog description: "Each time you take this breakthrough the cost
        // increases by 100, up to a maximum of 700." (base 400).
        const sequence: Array<[number, number]> = [];
        let result;
        for (let acquisition = 1; acquisition <= 5; acquisition++) {
            result = service.buyBreakthrough(charId, 'primary-stat-training');
            sequence.push([result.costs.expGross, result.rank]);
        }
        expect(sequence).toEqual([[400, 1], [500, 2], [600, 3], [700, 4], [700, 5]]);
        expect(result.breakthroughProgress.fromCreationPool).toBe(false);

        // Full accounting: 400 + 500 + 600 + 700 + 700 = 2900 EXP, all to Spirit Core.
        expect(result.character.exp).toBe(5000 - 2900);
        expect(result.character.spiritCore).toBe(2900);
    });

    it('a repeatable breakthrough keeps its catalog cost (no escalation)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const first = service.buyBreakthrough(charId, 'elemental-affinity');
        const second = service.buyBreakthrough(charId, 'elemental-affinity');
        expect(first.costs.expGross).toBe(ELEMENTAL_AFFINITY.cost);
        expect(second.costs.expGross).toBe(ELEMENTAL_AFFINITY.cost);
        expect(second.rank).toBe(2);
    });
});

// ── linked ability grant ───────────────────────────────────────────────────

describe('LyrianProgressionService.buyBreakthrough — linked ability grant', () => {
    it('a breakthrough abilityId grants the linked True Ability', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300 });
        const service = new LyrianProgressionService(db);

        const result = service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true });
        expect(result.ability).toEqual({
            id: FLIGHT.indexId,
            slug: FLIGHT.slug,
            name: FLIGHT.name, // 'Flight'
            alreadyKnown: false,
        });
    });

    it('a second breakthrough granting the same ability reports it as already known', () => {
        const db = freshDb();
        // Both Racial Flight and Celestial Dragon (Ryujin) grant the same
        // Flight ability (catalog abilityId).
        const charId = seedCharacter(db, { creationBreakthroughExp: 600 });
        const service = new LyrianProgressionService(db);

        service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true });
        const second = service.buyBreakthrough(charId, 'celestial-dragon--ryujin-', { useCreationPool: true });
        expect(second.ability?.id).toBe(FLIGHT.indexId);
        expect(second.ability?.alreadyKnown).toBe(true);
    });

    it('an unlinked breakthrough grants no ability', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'organized-inventory');
        expect(result.ability).toBeUndefined();
    });
});

// ── Spirit Core 9999 spend gate ────────────────────────────────────────────

describe('LyrianProgressionService.buyBreakthrough — Spirit Core 9999 cap', () => {
    it('blocks a normal-EXP purchase that would pass 9999 before the Skybound Trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9900 });
        const service = new LyrianProgressionService(db);
        expect(() => service.buyBreakthrough(charId, 'elemental-affinity')) // 9900 + 150 = 10050
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
    });

    it('allows landing exactly on 9999', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9849 });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'elemental-affinity'); // 9849 + 150 = 9999
        expect(result.character.spiritCore).toBe(9999);
    });

    it('allows passing 9999 once the Skybound Trial is complete', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9900, skyboundCompleted: true });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'elemental-affinity');
        expect(result.character.spiritCore).toBe(10050);
    });

    it('creation-pool purchases bypass the Spirit Core cap (pool EXP never reaches Spirit Core)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9950, creationBreakthroughExp: 300 });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true });
        expect(result.character.spiritCore).toBe(9950); // pool purchase adds nothing to Spirit Core
        expect(result.character.creationBreakthroughExp).toBe(0);
    });
});

// ── finalize_creation ──────────────────────────────────────────────────────

describe('LyrianProgressionService.finalizeCreation', () => {
    it('discards leftover creation breakthrough EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300, exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.buyBreakthrough(charId, 'skill-training', { useCreationPool: true }); // 25 EXP

        const result = service.finalizeCreation(charId);
        // "any exp not spent during this time is removed after the character
        // creation process" — 300 - 25 = 275 leftover.
        expect(result.discardedExp).toBe(275);
        expect(result.character.creationBreakthroughExp).toBe(0);
        expect(result.message).toContain('275');
    });

    it('a finalized character can no longer spend the creation pool', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300 });
        const service = new LyrianProgressionService(db);
        service.finalizeCreation(charId);
        expect(() => service.buyBreakthrough(charId, 'racial-flight', { useCreationPool: true }))
            .toThrow(/creation/i);
    });

    it('finalizing an empty pool discards nothing (idempotent)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 0 });
        const service = new LyrianProgressionService(db);
        const first = service.finalizeCreation(charId);
        expect(first.discardedExp).toBe(0);
        const second = service.finalizeCreation(charId);
        expect(second.discardedExp).toBe(0);
        expect(second.character.creationBreakthroughExp).toBe(0);
    });

    it('rejects an unknown character', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);
        expect(() => service.finalizeCreation('char-nope')).toThrow(/not found/);
    });
});

// ── character_manage:buy_breakthrough / finalize_creation wiring ───────────

describe('character_manage:buy_breakthrough / finalize_creation (handler wiring)', () => {
    beforeEach(() => {
        closeDb();
    });

    it('buys a breakthrough through the handler and reports rank + costs + granted ability', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { creationBreakthroughExp: 300, exp: 1000 });

        const response = await handleCharacterManage({
            action: 'buy_breakthrough',
            characterId: charId,
            breakthrough: 'racial-flight',
            useCreationPool: true,
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.breakthrough).toMatchObject({ id: 'racial-flight', name: 'Racial Flight', repeatable: false, rank: 1 });
        expect(data.costs).toMatchObject({ expGross: 300, pool: 'creation', expSpent: 300, spiritCoreGained: 0 });
        expect(data.ability.name).toBe('Flight');
        expect(data.ability.alreadyKnown).toBe(false);
        expect(data.breakthroughProgress.fromCreationPool).toBe(true);
        expect(data.character.spiritCore).toBe(0);
        // Rich-text rendering: header + ability.
        expect(response.content[0].text).toContain('BREAKTHROUGH');
        expect(response.content[0].text).toContain('Flight');
    });

    it('routes the breakthrough alias to the same action', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });

        const response = await handleCharacterManage({
            action: 'breakthrough',
            characterId: charId,
            breakthrough: 'organized-inventory',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.success).toBe(true);
        expect(data.costs.pool).toBe('exp');
        expect(data.costs.expSpent).toBe(100);
    });

    it('surfaces close-match suggestions for an unknown breakthrough', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });

        const response = await handleCharacterManage({
            action: 'buy_breakthrough',
            characterId: charId,
            breakthrough: 'fligh',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(Array.isArray(data.suggestions)).toBe(true);
        expect(data.suggestions.join(' ')).toMatch(/Racial Flight/);
    });

    it('finalizes creation through the handler and reports the discarded pool', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { creationBreakthroughExp: 300 });

        const response = await handleCharacterManage({
            action: 'finalize_creation',
            characterId: charId,
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.discardedExp).toBe(300);
        expect(data.character.creationBreakthroughExp).toBe(0);
        expect(response.content[0].text).toContain('CREATION FINALIZED');
    });
});

// ── V2-05(a): Rich Parents Clim credit ─────────────────────────────────────

describe('LyrianProgressionService.buyBreakthrough — Rich Parents credit (V2-05)', () => {
    it('credits +3000 Clim when Rich Parents is bought', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300 });
        const service = new LyrianProgressionService(db);

        const result = service.buyBreakthrough(charId, 'rich-parents', { useCreationPool: true });

        expect(result.success).toBe(true);
        // "You start the game with an additional 3000 Clim of funds."
        expect(result.character.clim).toBe(3000);
        expect(result.character.currency).toEqual({ clim: 3000 });
        expect(result.message).toContain('3000');
        // Persisted, not just returned.
        const reloaded = new CharacterRepository(db).findById(charId);
        expect(reloaded!.clim).toBe(3000);
        expect(reloaded!.currency).toEqual({ clim: 3000 });
    });

    it('stacks the credit onto existing Clim', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { creationBreakthroughExp: 300, clim: 500 });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'rich-parents', { useCreationPool: true });
        expect(result.character.clim).toBe(3500);
    });

    it('leaves Clim untouched for other breakthroughs', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const result = service.buyBreakthrough(charId, 'organized-inventory');
        expect(result.character.clim).toBe(0);
        expect(result.message).not.toContain('Clim');
    });
});