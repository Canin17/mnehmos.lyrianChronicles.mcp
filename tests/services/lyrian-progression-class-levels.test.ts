/**
 * Internal class levels vs class tiers vs character Spirit Core
 * (class-levels-model task; audit docs/audit-class-tiers-levels-requirements.md).
 *
 * Canon:
 *  - RB L104/L132/L152 — every class carries key abilities + "7 levels of
 *    normal abilities" (INTERNAL CLASS LEVELS) purchased in order at 100
 *    EXP each; all 7 => Mastered. Steps 2/4/6 are passive stat/skill picks.
 *  - RB L124-126 — characters have NO character level: power is EXP +
 *    Spirit Core (total EXP spent); 9999 spend cap until the Skybound Trial.
 *  - Audit §2.1 — all 188 v0.13.3 classes verified uniform 7-step ladder:
 *    every step1..step7 field populated, exactly 1 key ability each.
 *  - Audit §2.3 S6 — exactly 4 classes carry non-standard step-2 grant
 *    texts (Alkahest/Transmuter crafting points, Grandmaster direct skill
 *    ranks, Saboteur "skill in Stealth" phrasing — no "+N skill points").
 *  - Audit §3 N1 — 76/188 step-7 abilities are literally named
 *    "Secret Art: …" (the rulebook term); the engine labels level 7
 *    "Ultimate Ability" (the catalog isSecretArt flag is populated for 81
 *    abilities and OR-ed with the Secret Art keyword by the engine).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    lyrianClassLadderLength,
} from '../../src/services/lyrian-progression.service';
import { CLASS_STEPS, ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { CharacterSchema } from '../../src/schema/character';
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
    exp?: number;
    interludePoints?: number;
    mainStats?: { power: number; focus: number; agility: number; toughness: number };
}

let charSeq = 0;

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-levels-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Level Tester',
        hp: 50,
        maxHp: 50,
        characterType: 'pc',
        primaryRace: 'human',
        exp: options.exp ?? 1000,
        spiritCore: 0,
        interludePoints: options.interludePoints ?? 3,
        errandPoints: 3,
        skyboundCompleted: false,
        mainStats: options.mainStats,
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

// ── catalog ladder uniformity (audit §2.1) ─────────────────────────────────

describe('catalog ladder uniformity — internal class levels (audit §2.1)', () => {
    it('all 188 classes carry the uniform 7-step ladder with every step field populated', () => {
        const classes = getLyrianCatalog().classes;
        expect(classes).toHaveLength(188);
        expect(CLASS_STEPS).toBe(7);
        for (const klass of classes) {
            // The derived ladder length is the canonical 7 for every class —
            // no canonical class violates the assumption (audit §2.1 census).
            expect(lyrianClassLadderLength(klass), klass.name).toBe(CLASS_STEPS);
            const p = klass.progression;
            expect(p.step1AbilityId, `${klass.name} step1`).toBeTruthy();
            expect(p.step2SkillsText, `${klass.name} step2`).toBeTruthy();
            expect(p.step3AbilityId, `${klass.name} step3`).toBeTruthy();
            expect(p.step4HeartText, `${klass.name} step4`).toBeTruthy();
            expect(p.step5AbilityId, `${klass.name} step5`).toBeTruthy();
            expect(p.step6SoulText, `${klass.name} step6`).toBeTruthy();
            expect(p.step7UltimateAbilityId, `${klass.name} step7`).toBeTruthy();
            // Key abilities: exactly one per class (RB L104/L146).
            expect(klass.keyAbilityIds, klass.name).toHaveLength(1);
            // The tier is the 1–3 unlock gate, never a ladder length.
            expect([1, 2, 3]).toContain(klass.tier);
        }
    });

    it('lyrianClassLadderLength falls back to CLASS_STEPS on a degenerate record', () => {
        const fighter = getLyrianCatalog().classes.find((c) => c.slug === 'fighter')!;
        const degenerate = {
            ...fighter,
            progression: {
                step1AbilityId: null, step2SkillsText: null, step3AbilityId: null,
                step4HeartText: null, step5AbilityId: null, step6SoulText: null,
                step7UltimateAbilityId: null,
            },
        };
        expect(lyrianClassLadderLength(degenerate)).toBe(CLASS_STEPS);
    });

    it('step-2 grant texts: exactly the 4 documented non-standard classes (audit S6)', () => {
        const step2Points = /\+?(\d+)\s+skill\s+points?\b/i;
        const misses = getLyrianCatalog().classes
            .filter((c) => !step2Points.test(c.progression.step2SkillsText ?? ''))
            .map((c) => c.slug)
            .sort();
        // The documented exceptions: crafting-point grants (Alkahest/
        // Transmuter), direct skill-rank grants (Grandmaster), and the
        // "skill in Stealth" phrasing (Saboteur) — the GM still records
        // the step-2 choice in stepChoices; only the auto-allocation
        // hint is missed for these 4.
        expect(misses).toEqual(['alkahest', 'grandmaster', 'saboteur', 'transmuter']);
    });

    it('level 7 is the Ultimate Ability — the rulebook Secret Art term (audit N1)', () => {
        const catalog = getLyrianCatalog();
        const byId = new Map(catalog.trueAbilities.map((a) => [a.indexId, a]));
        const secretArtCount = catalog.classes.filter((klass) => {
            const ability = byId.get(klass.progression.step7UltimateAbilityId ?? '');
            return ability?.name.startsWith('Secret Art');
        }).length;
        // 76/188 step-7 abilities are literally named "Secret Art: …" —
        // the rulebook term. Audit N1's "dead isSecretArt flag" claim is
        // stale against the committed catalog: 81/973 flags are true and
        // the engine ORs the flag with the Secret Art keyword
        // (ability-resolver isArt / ability-validator).
        expect(secretArtCount).toBe(76);
    });
});

// ── internalLevel exposure — repo ───────────────────────────────────────────

describe('internal class level exposure — ClassProgressionRepo', () => {
    it('LyrianClassProgress.internalLevel mirrors the learned-step count', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: charId, classId: 'fighter', tier: 1 });
        expect(repo.getClass(charId, 'fighter')).toMatchObject({
            unlockedStep: 0, internalLevel: 0, isMastered: false,
        });
        for (let step = 1; step <= 3; step++) {
            const advanced = repo.advanceClassStep(charId, 'fighter', step, 100);
            expect(advanced.internalLevel).toBe(step);
            expect(advanced.unlockedStep).toBe(step);
        }
        const tracked = repo.getClass(charId, 'fighter')!;
        expect(tracked.internalLevel).toBe(3);
        expect(tracked.unlockedStep).toBe(3);
        expect(tracked.isMastered).toBe(false);
    });

    it('advanceClassStep caps at maxSteps (catalog-derived; default CLASS_STEPS)', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: charId, classId: 'fighter', tier: 1 });
        for (let step = 1; step <= 6; step++) {
            repo.advanceClassStep(charId, 'fighter', step, 0);
        }
        // A shorter explicit cap bites below the default.
        expect(() => repo.advanceClassStep(charId, 'fighter', 7, 0, undefined, 6))
            .toThrow(/Class ladder has 6 internal levels/);
        // Level 7 with the default cap => Mastered.
        const mastered = repo.advanceClassStep(charId, 'fighter', 7, 0);
        expect(mastered.internalLevel).toBe(7);
        expect(mastered.isMastered).toBe(true);
        // Default cap = the canonical 7-step ladder (the migration's
        // CHECK unlocked_step BETWEEN 0 AND 7 is the DB backstop — RB L132
        // "7 levels of normal abilities").
        expect(() => repo.advanceClassStep(charId, 'fighter', 8, 0))
            .toThrow(/Class ladder has 7 internal levels/);
    });
});

// ── internalLevel exposure — service ────────────────────────────────────────

describe('internal class level exposure — LyrianProgressionService', () => {
    it('unlockClass reports internalLevel 0 + the catalog-derived ladderLength', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });
        const service = new LyrianProgressionService(db);

        const result = service.unlockClass(charId, 'fighter');

        expect(result.internalLevel).toBe(0);
        expect(result.ladderLength).toBe(CLASS_STEPS);
        expect(result.classProgress).toMatchObject({
            unlockedStep: 0, internalLevel: 0, isMastered: false,
        });
        expect(result.message).toContain('internal level 0');
    });

    it('unlockClassAbility tracks the internal level and masters at level 7', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');

        let last: ReturnType<typeof service.unlockClassAbility> | undefined;
        for (let level = 1; level <= 7; level++) {
            // Step 2 (skills) and step 6 (Soul) are passive picks; step 4
            // (Heart) is a forced single option on the Fighter ladder.
            const options = level === 2 ? { skillChoice: { athletics: 5 } }
                : level === 6 ? { soulChoice: 'power' } : {};
            last = service.unlockClassAbility(charId, 'fighter', options);
            expect(last.step).toBe(level);
            expect(last.internalLevel).toBe(level);
            expect(last.ladderLength).toBe(CLASS_STEPS);
            expect(last.classProgress.internalLevel).toBe(level);
            expect(last.message).toContain(`internal level ${level}/${CLASS_STEPS}`);
        }
        // Level 7 = the Ultimate Ability (rulebook: Secret Art) + Mastered.
        expect(last!.mastered).toBe(true);
        expect(last!.stepKind).toBe('ultimate');
        expect(last!.classProgress.isMastered).toBe(true);
        expect(last!.classProgress.internalLevel).toBe(CLASS_STEPS);
    });

    it('character schema: Lyrian characters carry no level — EXP + Spirit Core only', () => {
        const lyrian = CharacterSchema.parse({
            id: 'char-levels-schema', name: 'No Level', hp: 50, maxHp: 50,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            exp: 500, spiritCore: 300,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP,
        });
        expect(lyrian.level).toBeUndefined();
        expect(lyrian.exp).toBe(500);
        expect(lyrian.spiritCore).toBe(300);
        // The legacy 5e level still parses for unmigrated rows.
        const legacy = CharacterSchema.parse({
            id: 'char-levels-schema-2', name: 'Legacy', hp: 50, maxHp: 50,
            level: 5,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP,
        });
        expect(legacy.level).toBe(5);
    });
});

// ── internalLevel exposure — character_manage handler ───────────────────────

describe('character_manage handler — internal class level fields', () => {
    beforeEach(() => {
        closeDb();
    });

    it('unlock_class + unlock_class_ability responses carry internalLevel + ladderLength', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });

        const unlock = await handleCharacterManage({
            action: 'unlock_class',
            characterId: charId,
            class: 'fighter',
        }, ctx);
        const unlockData = extractJson(unlock.content[0].text);
        expect(unlockData.success).toBe(true);
        expect(unlockData.classUnlocked).toMatchObject({
            id: 'fighter', name: 'Fighter', tier: 1,
            internalLevel: 0, ladderLength: CLASS_STEPS,
        });
        expect(unlock.content[0].text).toContain(`internal level 0/${CLASS_STEPS}`);

        const ability = await handleCharacterManage({
            action: 'unlock_class_ability',
            characterId: charId,
            class: 'fighter',
        }, ctx);
        const abilityData = extractJson(ability.content[0].text);
        expect(abilityData).toMatchObject({
            step: 1, internalLevel: 1, ladderLength: CLASS_STEPS, stepKind: 'ability',
        });
        expect(abilityData.classProgress.internalLevel).toBe(1);
        expect(ability.content[0].text).toContain(`**Internal level:** 1/${CLASS_STEPS}`);
        expect(ability.content[0].text).toContain('INTERNAL LEVEL 1');
    });

    it('level_up on a Lyrian character explains the per-class tiers + internal levels', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, {
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
        });

        const response = await handleCharacterManage({
            action: 'level_up',
            characterId: charId,
        }, ctx);
        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/no overall character level/);
        expect(data.message).toMatch(/internal class levels \(0–7 to Mastered\)/);
    });
});