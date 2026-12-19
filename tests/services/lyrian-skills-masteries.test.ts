/**
 * P4.6 — Lyrian Skills & Elemental Masteries.
 * (LyrianProgressionService.allocateSkills / grantElementalMastery +
 * character_manage:allocate_skills / character_manage:grant_elemental_mastery.)
 *
 * Canon (rulebook-0.13.3.md):
 *  - § Choose Skills: "Players start with 10 skill points that can be
 *    distributed at their choice."
 *  - § Expertise: "Any skill point added as expertise grants 2 points instead
 *    of 1." — 1 skill pt = 2 expertise pts; the creation pool charges it as
 *    2×skillPts + expertisePts ≤ 2×points (P3.7).
 *  - § Skill cap: "The maximum amount of skill points you can put into a skill
 *    is 15 points. The maximum expertise points you can put into an expertise
 *    is 15 points (for a +15 bonus). When you reach 5k spirit core, this limit
 *    is increased by another 5 points. At Skybound tier (10k spirit core), this
 *    limit is removed." Artisan skills cap at 10/10; gathering skills cap at
 *    15 skill points "but they have no possible expertises."
 *  - § Elemental Mastery: "Some classes or abilities give a character mastery
 *    of an element, like for example a mage's Arcane Mastery. Mastery of an
 *    element allows a character to use it with channeling weapons. In addition,
 *    this mastery lets them create minor magical effects relating to the
 *    element... These tricks do not do damage and the effects should never be
 *    big enough to affect something in combat."
 *  - § Damage Types: the elemental damage types are Magic (Arcane, Fire,
 *    Water, Earth, Wind, Lightning, Frost) + Divine (Holy, Dark). Astra is its
 *    own category ("Only commonly done by Fiends"); Physical/Poison are not
 *    elemental.
 *  - Catalog: Elemental Affinity breakthrough ("You gain Elemental Mastery in
 *    an element of your choice. You may pick this breakthrough more than
 *    once, choosing a different element each time."); Ryujin's Mastery offers
 *    "Ice" (= Frost); aeromancer requires "Any class mastered or Wind
 *    mastered."
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    LYRIAN_ELEMENTAL_MASTERIES,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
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
    skills?: Record<string, number>;
    expertises?: Array<{ skill: string; topic: string; points: number }>;
    elementalMasteries?: string[];
}

let charSeq = 0;

/** Canonical creation stats (P3.7 arrays [5,4,4,3] / [5,4,3,2,1]). */
const MAIN_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const SUB_STATS = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-skills-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Skills Tester',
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
        skills: options.skills,
        expertises: options.expertises,
        elementalMasteries: options.elementalMasteries,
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

// ── allocateSkills: allocation, merge, 1:2 conversion ─────────────────────

describe('LyrianProgressionService.allocateSkills — allocation & 1:2 conversion', () => {
    it('allocates skill points 1:1 and persists via CharacterRepository', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        const result = service.allocateSkills(charId, { skills: { athletics: 5 } });

        expect(result.success).toBe(true);
        expect(result.skills.athletics).toBe(5);
        // P3.4 caps that applied at Spirit Core 0 (main skill: 15/15).
        expect(result.caps.athletics).toEqual({ skillPoints: 15, expertisePoints: 15 });
        const persisted = new CharacterRepository(db).findById(charId)!;
        expect(persisted.skills?.athletics).toBe(5);
    });

    it('merges deltas onto existing skill & expertise totals (one merged entry)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, {
            skills: { athletics: 5 },
            expertises: [{ skill: 'survival', topic: 'forests', points: 4 }],
        });
        const service = new LyrianProgressionService(db);

        const result = service.allocateSkills(charId, {
            skills: { athletics: 3 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 2 }],
        });

        expect(result.skills.athletics).toBe(8);
        // Same skill + normalized topic merges into ONE entry (P3.4 convention).
        expect(result.expertises).toHaveLength(1);
        expect(result.expertises[0]).toMatchObject({ skill: 'survival', points: 6 });
        const persisted = new CharacterRepository(db).findById(charId)!;
        expect(persisted.skills?.athletics).toBe(8);
        expect(persisted.expertises).toHaveLength(1);
        expect(persisted.expertises?.[0]?.points).toBe(6);
    });

    it('charges expertise at 2× — 1 skill pt = 2 expertise pts (creation formula)', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        // Budget 5 = 10 half-points: 3 skill pts (6) + 4 expertise pts (4) = 10 ≤ 10.
        const ok = service.allocateSkills(charId, {
            points: 5,
            skills: { athletics: 3 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 4 }],
        });
        expect(ok.success).toBe(true);
        expect(ok.spent).toEqual({ skillPoints: 3, expertisePoints: 4, budget: 5 });
        expect(ok.expertises[0]).toMatchObject({ skill: 'survival', topic: 'Forests', points: 4 });

        // One expertise pt over the budget rejects (12 > 10).
        const charId2 = seedCharacter(db);
        expect(() => service.allocateSkills(charId2, {
            points: 5,
            skills: { athletics: 3 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 6 }],
        })).toThrow(/exceeds the 5-point budget/);
    });

    it('a 1-pt budget buys exactly 2 expertise pts', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const ok = seedCharacter(db);
        const result = service.allocateSkills(ok, {
            points: 1,
            expertises: [{ skill: 'survival', topic: 'Forests', points: 2 }],
        });
        expect(result.success).toBe(true);
        expect(result.expertises[0]?.points).toBe(2);

        const over = seedCharacter(db);
        expect(() => service.allocateSkills(over, {
            points: 1,
            expertises: [{ skill: 'survival', topic: 'Forests', points: 3 }],
        })).toThrow(/exceeds the 1-point budget/);
    });

    it('without a declared budget, resulting totals are still cap-validated', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        // 15 = the pre-5000 main-skill cap exactly.
        const ok = service.allocateSkills(charId, { skills: { athletics: 15 } });
        expect(ok.success).toBe(true);
        // +1 more → 16 > 15 rejects (P3.4 on resulting totals).
        expect(() => service.allocateSkills(charId, { skills: { athletics: 1 } }))
            .toThrow(/cap of 15/);
    });
});

// ── allocateSkills: caps (P3.4) & artisan domains (P3.3) ──────────────────

describe('allocateSkills — cap enforcement (P3.4) & domains (P3.3)', () => {
    it('pre-5000: main skill cap is 15 (skill AND expertise points)', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const charId = seedCharacter(db, { spiritCore: 0 });
        expect(() => service.allocateSkills(charId, { skills: { athletics: 16 } }))
            .toThrow(/athletics: 16 invested skill points exceed the cap of 15/);
        expect(() => service.allocateSkills(seedCharacter(db), {
            expertises: [{ skill: 'survival', topic: 'Forests', points: 16 }],
        })).toThrow(/survival \(Forests\): 16 expertise points exceed the cap of 15/);
    });

    it('post-5000 Spirit Core: the cap rises to 20', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const ok = seedCharacter(db, { spiritCore: 5000 });
        const result = service.allocateSkills(ok, { skills: { athletics: 16 } });
        expect(result.success).toBe(true);
        expect(result.caps.athletics).toEqual({ skillPoints: 20, expertisePoints: 20 });

        expect(() => service.allocateSkills(seedCharacter(db, { spiritCore: 5000 }), {
            skills: { athletics: 21 },
        })).toThrow(/cap of 20/);
    });

    it('post-Skybound: caps are removed (null)', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        // Well below 10k SC: only the skyboundCompleted flag removes the cap.
        const charId = seedCharacter(db, { spiritCore: 5000, skyboundCompleted: true });
        const result = service.allocateSkills(charId, { skills: { athletics: 25 } });
        expect(result.success).toBe(true);
        expect(result.caps.athletics).toEqual({ skillPoints: null, expertisePoints: null });
    });

    it('merged resulting expertise totals are re-capped, not just the delta', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const charId = seedCharacter(db, {
            expertises: [{ skill: 'survival', topic: 'forests', points: 14 }],
        });
        expect(() => service.allocateSkills(charId, {
            expertises: [{ skill: 'survival', topic: 'Forests', points: 2 }],
        })).toThrow(/expertise points exceed the cap of 15/);
    });

    it('artisan skills cap at 10/10 with NO Spirit Core scaling', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const ok = seedCharacter(db, { spiritCore: 9000 });
        const result = service.allocateSkills(ok, { skills: { blacksmith: 10 } });
        expect(result.success).toBe(true);
        expect(result.caps.blacksmith).toEqual({ skillPoints: 10, expertisePoints: 10 });

        expect(() => service.allocateSkills(seedCharacter(db, { spiritCore: 9000 }), {
            skills: { blacksmith: 11 },
        })).toThrow(/cap of 10/);
    });

    it('gathering: 15 skill points, ZERO expertise', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const ok = seedCharacter(db);
        expect(service.allocateSkills(ok, { skills: { mining: 15 } }).success).toBe(true);
        expect(() => service.allocateSkills(seedCharacter(db), { skills: { mining: 16 } }))
            .toThrow(/cap of 15/);
        // "Gathering skills have a max limit of 15 skill points, but they have
        // no possible expertises." (P3.3 reason surfaces.)
        expect(() => service.allocateSkills(seedCharacter(db), {
            expertises: [{ skill: 'mining', topic: 'Ore', points: 2 }],
        })).toThrow(/no possible expertises/);
    });

    it('artisan expertise topics must be canon domains (P3.3)', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const ok = seedCharacter(db);
        const result = service.allocateSkills(ok, {
            expertises: [{ skill: 'blacksmith', topic: 'tools', points: 2 }],
        });
        expect(result.success).toBe(true);
        expect(result.expertises[0]).toMatchObject({ skill: 'blacksmith', topic: 'tools', points: 2 });

        expect(() => service.allocateSkills(seedCharacter(db), {
            expertises: [{ skill: 'blacksmith', topic: 'Long Swords', points: 2 }],
        })).toThrow(/not a valid expertise domain for blacksmith/);
    });

    it('unknown skill ids and empty allocations reject', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        const charId = seedCharacter(db);
        expect(() => service.allocateSkills(charId, { skills: { flying: 3 } }))
            .toThrow(/not a known Lyrian skill/);
        expect(() => service.allocateSkills(charId, {})).toThrow(/nothing to allocate/i);
        expect(() => service.allocateSkills(charId, { points: 5 })).toThrow(/nothing to allocate/i);
    });

    it('rejects an unknown character', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);
        expect(() => service.allocateSkills('char-nope', { skills: { athletics: 1 } }))
            .toThrow(/not found/);
    });
});

// ── grantElementalMastery ──────────────────────────────────────────────────

describe('LyrianProgressionService.grantElementalMastery', () => {
    it('grants and persists; idempotent on re-grant (any case)', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        const first = service.grantElementalMastery(charId, 'fire');
        expect(first.success).toBe(true);
        expect(first.element).toBe('fire');
        expect(first.alreadyKnown).toBe(false);
        expect(first.elementalMasteries).toEqual(['fire']);
        expect(new CharacterRepository(db).findById(charId)!.elementalMasteries).toEqual(['fire']);

        const second = service.grantElementalMastery(charId, 'FIRE');
        expect(second.alreadyKnown).toBe(true);
        expect(second.elementalMasteries).toEqual(['fire']);
        // Idempotent: still ONE entry after the repeat grant.
        expect(new CharacterRepository(db).findById(charId)!.elementalMasteries).toEqual(['fire']);
    });

    it('all nine canon elements are grantable', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        for (const element of LYRIAN_ELEMENTAL_MASTERIES) {
            const result = service.grantElementalMastery(charId, element);
            expect(result.alreadyKnown).toBe(false);
            expect(result.element).toBe(element);
        }
        const persisted = new CharacterRepository(db).findById(charId)!;
        expect(persisted.elementalMasteries).toHaveLength(9);
        expect([...persisted.elementalMasteries!].sort()).toEqual([...LYRIAN_ELEMENTAL_MASTERIES].sort());
    });

    it('"ice" aliases frost (Ryujin\'s Mastery offers Ice)', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        const result = service.grantElementalMastery(charId, 'ice');
        expect(result.element).toBe('frost');
        expect(new CharacterRepository(db).findById(charId)!.elementalMasteries).toEqual(['frost']);
    });

    it('non-elemental damage types reject with the canon list', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        for (const element of ['poison', 'physical', 'astra']) {
            expect(() => service.grantElementalMastery(charId, element))
                .toThrow(/not a canon Lyrian element/);
        }
        expect(() => service.grantElementalMastery(charId, 'poison'))
            .toThrow(/fire, water, earth, wind, lightning, frost, arcane, holy, dark/);
    });

    it('feeds class requirements — aeromancer unlocks once Wind is mastered', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);

        // aeromancer (Tier 2): "Any class mastered or Wind mastered."
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });
        expect(() => service.unlockClass(charId, 'aeromancer'))
            .toThrow(/requirements not met/);

        service.grantElementalMastery(charId, 'wind');
        const unlocked = service.unlockClass(charId, 'aeromancer');
        expect(unlocked.success).toBe(true);
        // T2 = 200 EXP + 1 IP.
        expect(unlocked.character.spiritCore).toBe(200);
        expect(unlocked.character.exp).toBe(800);
        expect(unlocked.character.interludePoints).toBe(2);
    });

    it('rejects an unknown character', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);
        expect(() => service.grantElementalMastery('char-nope', 'fire')).toThrow(/not found/);
    });
});

// ── character_manage:allocate_skills / grant_elemental_mastery wiring ──────

describe('character_manage:allocate_skills / grant_elemental_mastery (handler wiring)', () => {
    beforeEach(() => {
        closeDb();
    });

    it('routes allocate_skills through the progression service (budget + deltas)', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db);

        const response = await handleCharacterManage({
            action: 'allocate_skills',
            characterId: charId,
            points: 5,
            skills: { athletics: 3 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 4 }],
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.skills.athletics).toBe(3);
        expect(data.spent).toEqual({ skillPoints: 3, expertisePoints: 4, budget: 5 });
        const persisted = new CharacterRepository(db).findById(charId)!;
        expect(persisted.skills?.athletics).toBe(3);
        expect(persisted.expertises).toEqual([
            expect.objectContaining({ skill: 'survival', topic: 'Forests', points: 4 }),
        ]);
        // Rich-text rendering: skill allocation block.
        expect(response.content[0].text).toContain('SKILL ALLOCATION');
    });

    it('grants elemental mastery through the handler (alias elemental_mastery)', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db);

        const response = await handleCharacterManage({
            action: 'elemental_mastery',
            characterId: charId,
            element: 'Frost',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.element).toBe('frost');
        expect(data.alreadyKnown).toBe(false);
        expect(data.elementalMasteries).toEqual(['frost']);
        expect(new CharacterRepository(db).findById(charId)!.elementalMasteries).toEqual(['frost']);
        expect(response.content[0].text).toContain('ELEMENTAL MASTERY');
    });

    it('surfaces cap rejection through the handler', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db);

        const response = await handleCharacterManage({
            action: 'allocate_skills',
            characterId: charId,
            skills: { athletics: 16 },
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(data.message).toContain('cap of 15');
    });
});

// ── AUDIT-FIX-2 — allocation validation (Ponytail #20) ─────────────────────

describe('allocateSkills — AUDIT-FIX-2 validation', () => {
    it('rejects negative skill points', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        expect(() => service.allocateSkills(charId, { skills: { athletics: -3 } }))
            .toThrow(/positive integer/);
    });

    it('rejects fractional skill points', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        expect(() => service.allocateSkills(charId, { skills: { athletics: 2.5 } }))
            .toThrow(/positive integer/);
    });

    it('rejects zero/negative expertise points', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        expect(() => service.allocateSkills(charId, {
            expertises: [{ skill: 'survival', topic: 'forests', points: 0 }]
        })).toThrow(/positive integer/);
    });
});