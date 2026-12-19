/**
 * P4.5 — Lyrian EXP, Spirit Core, & Skybound Trial (9,999 cap).
 * (LyrianProgressionService.addExp / completeSkyboundTrial +
 * character_manage:add_xp / character_manage:complete_skybound_trial.)
 *
 * Canon (rulebook-0.13.3.md):
 *  - § Progression: "When you get EXP, it is added to your EXP count. Any EXP
 *    you spend is added to your Spirit Core. ... While there is no hard cap on
 *    EXP, to break past 9999 exp requires completing a 'Skybound Trial'."
 *  - § Skybound Trial: "Until the trial is completed, EXP cannot be spent past
 *    9999 exp. Any excess EXP obtained before completing the trial is stored,
 *    up to a maximum of 1000 stored exp." — pre-trial EXP gains fill the
 *    normal pool to 9999 - Spirit Core and the overflow is stored (max 1000);
 *    overflow past the stored cap is lost. "Due to the nature of the test,
 *    help from characters above 10000 SC is prohibited." — the trial rejects
 *    helpers above 10000 Spirit Core.
 *  - § Skill cap: "At Skybound tier (10k spirit core), this limit is removed."
 *    — post-trial, P3.4 getSkillCap reports the main-skill caps as uncapped.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    LYRIAN_SPIRIT_CORE_EXP_CAP,
    LYRIAN_STORED_EXP_CAP,
    LYRIAN_SKYBOUND_TRIAL_HELPER_SC_CAP,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { getSkillCap } from '../../src/engine/lyrian/skill-caps';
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
    storedExp?: number;
    skyboundCompleted?: boolean;
    interludePoints?: number;
    errandPoints?: number;
}

let charSeq = 0;

/** Canonical creation stats (P3.7 arrays [5,4,4,3] / [5,4,3,2,1]). */
const MAIN_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const SUB_STATS = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-skybound-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Skybound Tester',
        hp: 50,
        maxHp: 50,
        characterType: 'pc',
        primaryRace: options.primaryRace ?? 'human',
        mainStats: { ...MAIN_STATS },
        subStats: { ...SUB_STATS },
        exp: options.exp ?? 1000,
        spiritCore: options.spiritCore ?? 0,
        storedExp: options.storedExp ?? 0,
        skyboundCompleted: options.skyboundCompleted ?? false,
        interludePoints: options.interludePoints ?? 3,
        errandPoints: options.errandPoints ?? 3,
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

// ── addExp: EXP gain & 9999 overflow routing ───────────────────────────────

describe('LyrianProgressionService.addExp — EXP gain & 9999 overflow', () => {
    it('adds EXP normally below the cap (no overflow, no stored EXP)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 0 });
        const service = new LyrianProgressionService(db);

        const result = service.addExp(charId, 500);

        expect(result.success).toBe(true);
        expect(result.expGained).toBe(500);
        expect(result.storedExpGained).toBe(0);
        expect(result.storedExpLost).toBe(0);
        expect(result.character.exp).toBe(1500);
        expect(result.character.storedExp).toBe(0);
        // Gaining EXP never touches Spirit Core ("Any EXP you spend is added
        // to your Spirit Core" — spending does, gaining does not).
        expect(result.character.spiritCore).toBe(0);
    });

    it('fills EXP to 9999 - spiritCore and routes the overflow into storedExp', () => {
        const db = freshDb();
        // SC 9000 + EXP 500 + 1000 = 10500 > 9999: the normal pool fills to
        // 999 (9999 - 9000) and the 501 overflow is stored.
        const charId = seedCharacter(db, { exp: 500, spiritCore: 9000 });
        const service = new LyrianProgressionService(db);

        const result = service.addExp(charId, 1000);

        expect(result.expGained).toBe(499);
        expect(result.storedExpGained).toBe(501);
        expect(result.storedExpLost).toBe(0);
        expect(result.character.exp).toBe(LYRIAN_SPIRIT_CORE_EXP_CAP - 9000);
        expect(result.character.storedExp).toBe(501);
        expect(result.message).toContain('501');
    });

    it('caps storedExp at 1000 and reports the lost overflow clearly', () => {
        const db = freshDb();
        // Overflow 501 with 900 already stored: 100 fit, 401 are lost.
        const charId = seedCharacter(db, { exp: 500, spiritCore: 9000, storedExp: 900 });
        const service = new LyrianProgressionService(db);

        const result = service.addExp(charId, 1000);

        expect(result.storedExpGained).toBe(100);
        expect(result.storedExpLost).toBe(401);
        expect(result.character.storedExp).toBe(LYRIAN_STORED_EXP_CAP);
        expect(result.message).toContain('401');
        expect(result.message.toLowerCase()).toContain('lost');
    });

    it('accumulates storedExp across multiple gains up to the 1000 cap', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 500, spiritCore: 9000 });
        const service = new LyrianProgressionService(db);

        const first = service.addExp(charId, 800); // overflow 301 → stored 301
        expect(first.character.storedExp).toBe(301);
        const second = service.addExp(charId, 900); // overflow 900 → 699 fit, 201 lost (cap)
        expect(second.character.storedExp).toBe(1000);
        expect(second.storedExpLost).toBe(201);
    });

    it('lands exactly on 9999 without storing (the cap is strict >)', () => {
        const db = freshDb();
        // SC 9499 + EXP 0 + 500 = 9999 exactly → no overflow.
        const charId = seedCharacter(db, { exp: 0, spiritCore: 9499 });
        const service = new LyrianProgressionService(db);

        const result = service.addExp(charId, 500);

        expect(result.character.exp).toBe(500);
        expect(result.character.storedExp).toBe(0);
        expect(result.storedExpGained).toBe(0);
    });

    it('adds EXP uncapped once the Skybound Trial is complete', () => {
        const db = freshDb();
        const charId = seedCharacter(db, {
            exp: 12000, spiritCore: 10500, skyboundCompleted: true,
        });
        const service = new LyrianProgressionService(db);

        const result = service.addExp(charId, 5000);

        expect(result.skybound).toBe(true);
        expect(result.expGained).toBe(5000);
        expect(result.character.exp).toBe(17000);
        expect(result.character.storedExp).toBe(0);
        expect(result.message.toLowerCase()).toContain('uncapped');
    });

    it('rejects an unknown character and a non-positive amount', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        expect(() => service.addExp('char-nope', 100)).toThrow(/not found/);
        expect(() => service.addExp(charId, 0)).toThrow();
        expect(() => service.addExp(charId, 1.5)).toThrow();
    });
});

// ── the 9,999 spend gate on every EXP-spending method ──────────────────────

describe('EXP spending — 9,999 Spirit Core gate (all spend methods)', () => {
    it('unlockClass blocks a spend that would pass 9999 pre-trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9900, interludePoints: 3 });
        const service = new LyrianProgressionService(db);
        // 9900 + 100 (T1) = 10000 > 9999.
        expect(() => service.unlockClass(charId, 'fighter'))
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
        // 9899 + 100 = 9999 exactly → allowed.
        const ok = seedCharacter(db, { exp: 10000, spiritCore: 9899, interludePoints: 3 });
        const result = service.unlockClass(ok, 'fighter');
        expect(result.character.spiritCore).toBe(9999);
    });

    it('unlockClassAbility blocks a spend that would pass 9999 pre-trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9900 });
        // Own the class without going through the gated service spend.
        new ClassProgressionRepo(db).unlockClass({ characterId: charId, classId: 'fighter', tier: 1 });
        const service = new LyrianProgressionService(db);
        // 9900 + 100 (step cost) = 10000 > 9999.
        expect(() => service.unlockClassAbility(charId, 'fighter'))
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
    });

    it('buyBreakthrough blocks a spend that would pass 9999 pre-trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 10000, spiritCore: 9900 });
        const service = new LyrianProgressionService(db);
        // 9900 + 150 (Elemental Affinity) = 10050 > 9999.
        expect(() => service.buyBreakthrough(charId, 'elemental-affinity'))
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
    });

    it('all three spend methods pass past 9999 once the trial is complete', () => {
        const db = freshDb();
        const charId = seedCharacter(db, {
            exp: 10000, spiritCore: 9900, skyboundCompleted: true,
            interludePoints: 3, errandPoints: 3,
        });
        const service = new LyrianProgressionService(db);

        const unlock = service.unlockClass(charId, 'fighter'); // 9900 + 100
        expect(unlock.character.spiritCore).toBe(10000);
        const step = service.unlockClassAbility(charId, 'fighter'); // 10000 + 100
        expect(step.character.spiritCore).toBe(10100);
        const buy = service.buyBreakthrough(charId, 'elemental-affinity'); // 10100 + 150
        expect(buy.character.spiritCore).toBe(10250);
    });
});

// ── completeSkyboundTrial ──────────────────────────────────────────────────

describe('LyrianProgressionService.completeSkyboundTrial', () => {
    it('rejects a helper above 10000 Spirit Core (rulebook prohibition)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 9000, spiritCore: 9500, storedExp: 700 });
        const service = new LyrianProgressionService(db);

        expect(() => service.completeSkyboundTrial(charId, {
            helperSpiritCores: [9000, 12000],
        })).toThrow(new RegExp(`${LYRIAN_SKYBOUND_TRIAL_HELPER_SC_CAP}|10000`));

        // The rejection persists nothing.
        const character = new CharacterRepository(db).findById(charId)!;
        expect(character.skyboundCompleted).toBe(false);
        expect(character.storedExp).toBe(700);
    });

    it('allows a helper at exactly 10000 Spirit Core', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        const result = service.completeSkyboundTrial(charId, {
            helperSpiritCores: [10000, 0],
        });
        expect(result.success).toBe(true);
        expect(result.helperSpiritCores).toEqual([10000, 0]);
    });

    it('sets skyboundCompleted and releases all storedExp into exp', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 9000, spiritCore: 9500, storedExp: 700 });
        const service = new LyrianProgressionService(db);

        const result = service.completeSkyboundTrial(charId);

        expect(result.success).toBe(true);
        expect(result.releasedExp).toBe(700);
        expect(result.character.skyboundCompleted).toBe(true);
        expect(result.character.exp).toBe(9700); // "exp += storedExp"
        expect(result.character.storedExp).toBe(0);
        expect(result.message).toContain('700');
    });

    it('releases nothing when no EXP was stored', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, storedExp: 0 });
        const service = new LyrianProgressionService(db);
        const result = service.completeSkyboundTrial(charId);
        expect(result.releasedExp).toBe(0);
        expect(result.character.exp).toBe(1000);
        expect(result.character.skyboundCompleted).toBe(true);
    });

    it('unlocks uncapped normal skill investment — getSkillCap reports null (P3.4)', () => {
        const db = freshDb();
        // Well below 10k SC: only the skyboundCompleted flag can remove the
        // main-skill cap (P3.4 treats both as the same canon gate).
        const charId = seedCharacter(db, { spiritCore: 5000 });
        const service = new LyrianProgressionService(db);

        const result = service.completeSkyboundTrial(charId);

        expect(result.skillCap).toEqual({ skillPoints: null, expertisePoints: null });
        expect(result.skillCap).toEqual(getSkillCap('main', 5000, true));
        // Pre-trial at the same Spirit Core the caps are 15 (below 5k) — the
        // trial is what removes them.
        expect(getSkillCap('main', 5000, false)).toEqual({ skillPoints: 20, expertisePoints: 20 });
    });

    it('unlocks uncapped EXP spending post-trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, {
            exp: 10000, spiritCore: 9900, skyboundCompleted: true,
        });
        const service = new LyrianProgressionService(db);
        const buy = service.buyBreakthrough(charId, 'elemental-affinity');
        expect(buy.character.spiritCore).toBe(10050); // past 9999
    });

    it('rejects an unknown character', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);
        expect(() => service.completeSkyboundTrial('char-nope')).toThrow(/not found/);
    });
});

// ── character_manage:add_xp / complete_skybound_trial wiring ───────────────

describe('character_manage:add_xp / complete_skybound_trial (handler wiring)', () => {
    beforeEach(() => {
        closeDb();
    });

    it('routes a Lyrian add_xp through the progression service (overflow + stored cap)', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 500, spiritCore: 9000, storedExp: 0 });

        const response = await handleCharacterManage({
            action: 'add_xp',
            characterId: charId,
            amount: 1000,
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.expGained).toBe(499);
        expect(data.storedExpGained).toBe(501);
        expect(data.storedExpLost).toBe(0);
        expect(data.character.exp).toBe(999);
        expect(data.character.storedExp).toBe(501);
        expect(data.skybound).toBe(false);
        // Rich-text rendering: Lyrian EXP block, not the 5e XP table.
        expect(response.content[0].text).toContain('EXP GAINED');
    });

    it('completes the Skybound Trial through the handler', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 9000, spiritCore: 9500, storedExp: 700 });

        const response = await handleCharacterManage({
            action: 'complete_skybound_trial',
            characterId: charId,
            helperSpiritCores: [8000, 10000],
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.releasedExp).toBe(700);
        expect(data.character.skyboundCompleted).toBe(true);
        expect(data.character.exp).toBe(9700);
        expect(data.skillCap).toEqual({ skillPoints: null, expertisePoints: null });
        expect(response.content[0].text).toContain('SKYBOUND TRIAL');
    });

    it('routes the skybound_trial alias to the same action', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 9000, storedExp: 200 });

        const response = await handleCharacterManage({
            action: 'skybound_trial',
            characterId: charId,
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.success).toBe(true);
        expect(data.releasedExp).toBe(200);
    });

    it('surfaces the helper 10000 SC rejection through the handler', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db);

        const response = await handleCharacterManage({
            action: 'complete_skybound_trial',
            characterId: charId,
            helperSpiritCores: [12000],
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(data.message).toContain('10000');
    });
});