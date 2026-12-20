/**
 * P4.3 — Lyrian Chronicles v0.13.3 unlock_class_ability (the 7-step class ladder).
 * (LyrianProgressionService + character_manage:unlock_class_ability).
 *
 * Canon (rulebook-0.13.3.md § Classes "Unlocking more abilities"):
 *  - "You may spend 100 EXP in a class that is not yet maxed to learn the
 *    next ability in that class. The second, fourth and sixth abilities are
 *    instead passive increases to your stats or skills." Steps are bought
 *    IN ORDER (P4.1: nextStep === unlockedStep + 1); buying all 7 marks the
 *    class Mastered.
 *  - "Since it's possible to save EXP, you can unlock new abilities outside
 *    of an Interlude phase. However this can only be done when taking a
 *    rest." — never while the character is in active combat; 0 Interlude
 *    Points are spent.
 *  - Duplicate abilities refund their EXP (full); "the abilities don't
 *    exactly match, but you still have everything else the ability has to
 *    give" refunds half; literally-unusable abilities refund too. Spirit
 *    Core grows by the NET EXP spent.
 *  - "Until the trial is completed, EXP cannot be spent past 9999 exp"
 *    (Skybound Trial) — the cap is judged on the net spend.
 *  - Step 7 is the Ultimate Ability and masters the class.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    LyrianClassNotFoundError,
    LYRIAN_SPIRIT_CORE_EXP_CAP,
    LYRIAN_CLASS_STEP_EXP_COST,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { findLyrianClass, findLyrianAbility } from '../../src/content/lyrian-catalog';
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
}

let charSeq = 0;

/** Canonical creation stats (P3.7 arrays [5,4,4,3] / [5,4,3,2,1]). */
const MAIN_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const SUB_STATS = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-ladder-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Ladder Tester',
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
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
    } as any);
    return id;
}

/** Put the character into an active encounter (token id === character id). */
function seedActiveEncounter(db: Database.Database, charId: string, encounterId = 'enc-ladder'): void {
    db.prepare(`
        INSERT INTO encounters (id, tokens, round, status, created_at, updated_at)
        VALUES (?, ?, 1, 'active', ?, ?)
    `).run(
        encounterId,
        JSON.stringify([{ id: charId, name: 'Ladder Tester', initiativeBonus: 0, hp: 10, maxHp: 10, conditions: [] }]),
        FIXED_TIMESTAMP,
        FIXED_TIMESTAMP,
    );
}

/** Extract the embedded JSON (or plain JSON) from a formatted MCP response. */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

const ctx = { sessionId: 'test', worldId: '' };

// Catalog-resolved ladder fixtures (Fighter is the reference ladder).
const FIGHTER = findLyrianClass('fighter')!;
const FIGHTER_STEPS = [1, 3, 5, 7].map((step) => {
    const id = FIGHTER.progression[
        step === 1 ? 'step1AbilityId'
            : step === 3 ? 'step3AbilityId'
                : step === 5 ? 'step5AbilityId'
                    : 'step7UltimateAbilityId'
    ]!;
    return findLyrianAbility(id)!;
});
const [F_STEP1, F_STEP3, F_STEP5, F_STEP7] = FIGHTER_STEPS;

const SWORD_PALADIN = findLyrianClass('sword-paladin')!;

// ── the ordered 7-step ladder ──────────────────────────────────────────────

describe('LyrianProgressionService.unlockClassAbility — ordered 7-step ladder', () => {
    it('walks steps 1..7 in order: abilities, passive picks, mastery at step 7', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 3 });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);
        service.unlockClass(charId, 'fighter'); // 100 EXP + 1 IP

        // Step 1 — True Ability (Charge), 100 EXP, 0 IP.
        let result = service.unlockClassAbility(charId, 'fighter');
        expect(result.step).toBe(1);
        expect(result.stepKind).toBe('ability');
        expect(result.ability).toMatchObject({
            id: FIGHTER.progression.step1AbilityId,
            name: 'Charge',
            status: 'learned',
        });
        expect(result.costs).toMatchObject({
            expGross: LYRIAN_CLASS_STEP_EXP_COST,
            expRefunded: 0,
            expNet: 100,
            refundKind: 'none',
        });
        expect(result.character.exp).toBe(800);   // 900 - 100
        expect(result.character.spiritCore).toBe(200); // 100 (unlock) + 100
        expect(result.character.interludePoints).toBe(2); // steps cost 0 IP
        expect(result.classProgress.unlockedStep).toBe(1);
        expect(result.classProgress.isMastered).toBe(false);
        expect(result.mastered).toBe(false);

        // Step 2 — passive skill/expertise pick, recorded in stepChoices.
        result = service.unlockClassAbility(charId, 'fighter', {
            skillChoice: { athletics: 3, perception: 2 },
        });
        expect(result.step).toBe(2);
        expect(result.stepKind).toBe('skills');
        expect(result.stepChoice).toMatchObject({
            step: 2,
            kind: 'skills',
            choice: { athletics: 3, perception: 2 },
        });
        expect(result.classProgress.stepChoices).toHaveLength(1);
        expect(result.classProgress.unlockedStep).toBe(2);
        expect(result.character.spiritCore).toBe(300);

        // Step 3 — True Ability (Power Strike). Strict ordering: step 3 is
        // only reachable after steps 1 and 2 (never skippable).
        result = service.unlockClassAbility(charId, 'fighter');
        expect(result.step).toBe(3);
        expect(result.ability?.name).toBe('Power Strike');
        expect(result.classProgress.unlockedStep).toBe(3);
        expect(result.character.spiritCore).toBe(400);

        // Step 4 — Heart passive. Fighter's text forces "+1 Fitness"
        // (single option) — applied without a pick and recorded.
        result = service.unlockClassAbility(charId, 'fighter');
        expect(result.step).toBe(4);
        expect(result.stepKind).toBe('heart');
        expect(result.stepChoice).toMatchObject({ step: 4, kind: 'heart', choice: 'fitness' });
        expect((result.character as any).subStats.fitness).toBe(SUB_STATS.fitness + 1);
        expect(result.classProgress.unlockedStep).toBe(4);
        expect(result.character.spiritCore).toBe(500);

        // Step 5 — True Ability (Slam).
        result = service.unlockClassAbility(charId, 'fighter');
        expect(result.step).toBe(5);
        expect(result.ability?.name).toBe('Slam');
        expect(result.classProgress.unlockedStep).toBe(5);

        // Step 6 — Soul passive: 4 main-stat options, declared pick applied.
        result = service.unlockClassAbility(charId, 'fighter', { soulChoice: 'power' });
        expect(result.step).toBe(6);
        expect(result.stepKind).toBe('soul');
        expect(result.stepChoice).toMatchObject({ step: 6, kind: 'soul', choice: 'power' });
        expect((result.character as any).mainStats.power).toBe(MAIN_STATS.power + 1);
        expect(result.classProgress.unlockedStep).toBe(6);

        // Step 7 — Ultimate Ability (Defensive Flexibility) + MASTERY.
        result = service.unlockClassAbility(charId, 'fighter');
        expect(result.step).toBe(7);
        expect(result.stepKind).toBe('ultimate');
        expect(result.ability).toMatchObject({
            id: FIGHTER.progression.step7UltimateAbilityId,
            name: 'Defensive Flexibility',
            status: 'learned',
        });
        expect(result.mastered).toBe(true);
        expect(result.classProgress.unlockedStep).toBe(7);
        expect(result.classProgress.isMastered).toBe(true);
        expect(classRepo.getMasteredClasses(charId).map((entry) => entry.classId)).toContain('fighter');
        // Full accounting: 100 (unlock) + 7 x 100 (ladder) = 800 EXP.
        expect(result.character.exp).toBe(200);
        expect(result.character.spiritCore).toBe(800);
        expect(result.character.interludePoints).toBe(2); // only the unlock spent an IP
    });

    it('rejects a class the character does not own', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/does not own/);
        // Owns nothing else either: a different class is still "not owned".
        service.unlockClass(charId, 'fighter');
        expect(() => service.unlockClassAbility(charId, 'adventurer')).toThrow(/does not own/);
    });

    it('rejects an already-Mastered class', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        const picksByStep: Record<number, object> = {
            2: { skillChoice: { athletics: 5 } },
            6: { soulChoice: 'power' },
        };
        for (let step = 1; step <= 7; step++) {
            const result = service.unlockClassAbility(charId, 'fighter', picksByStep[step] ?? {});
            expect(result.step).toBe(step);
        }
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/Mastered/);
    });

    it('rejects insufficient EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 100 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter'); // spends the last 100 EXP
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/EXP/);
    });

    it('rejects while the character is in active combat (rest/interlude only)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        seedActiveEncounter(db, charId);
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/combat/);
        // The same character is free to buy the step once combat ends.
        db.prepare(`UPDATE encounters SET status = 'completed' WHERE id = 'enc-ladder'`).run();
        expect(service.unlockClassAbility(charId, 'fighter').step).toBe(1);
    });

    it('rejects unknown classes with close-match suggestions', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        let error: unknown;
        try {
            service.unlockClassAbility(charId, 'paladin');
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(LyrianClassNotFoundError);
        expect((error as LyrianClassNotFoundError).suggestions.join(' ')).toMatch(/Paladin/);
    });
});

// ── passive picks (steps 2, 4, 6) ──────────────────────────────────────────

describe('LyrianProgressionService.unlockClassAbility — passive picks', () => {
    it('step 2 requires the skill/expertise pick, then records it', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        service.unlockClassAbility(charId, 'fighter'); // step 1
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/skillChoice/);
        const result = service.unlockClassAbility(charId, 'fighter', { skillChoice: ['Athletics'] });
        expect(result.stepChoice).toMatchObject({ step: 2, kind: 'skills', choice: ['Athletics'] });
    });

    it('step 4 Heart: declared multi-option pick is validated and applied', () => {
        const db = freshDb();
        // Sword Paladin step 4: "You gain +1 to Fitness, Awareness or Presence."
        const charId = seedCharacter(db, { primaryRace: 'human', exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'sword-paladin'); // T2 200 EXP, "Human."
        service.unlockClassAbility(charId, 'sword-paladin'); // step 1
        service.unlockClassAbility(charId, 'sword-paladin', { skillChoice: { stealth: 5 } }); // step 2
        service.unlockClassAbility(charId, 'sword-paladin'); // step 3

        // No pick + multiple options → reject with the option list.
        expect(() => service.unlockClassAbility(charId, 'sword-paladin'))
            .toThrow(/heartChoice/);
        // A stat outside the step's options → reject.
        expect(() => service.unlockClassAbility(charId, 'sword-paladin', { heartChoice: 'power' }))
            .toThrow(/not one of/);
        // Valid pick → applied +1 and recorded.
        const result = service.unlockClassAbility(charId, 'sword-paladin', { heartChoice: 'awareness' });
        expect(result.step).toBe(4);
        expect(result.stepKind).toBe('heart');
        expect(result.stepChoice).toMatchObject({ step: 4, kind: 'heart', choice: 'awareness' });
        expect((result.character as any).subStats.awareness).toBe(SUB_STATS.awareness + 1);
        expect((result.character as any).subStats.fitness).toBe(SUB_STATS.fitness); // untouched
    });

    it('step 6 Soul: declared pick is validated and applied', () => {
        const db = freshDb();
        // Fighter step 6: "You gain +1 to Power, Focus, Agility or Toughness."
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        for (let step = 1; step <= 5; step++) {
            service.unlockClassAbility(charId, 'fighter', step === 2 ? { skillChoice: ['Riding'] } : {});
        }
        expect(() => service.unlockClassAbility(charId, 'fighter')).toThrow(/soulChoice/);
        expect(() => service.unlockClassAbility(charId, 'fighter', { soulChoice: 'fitness' }))
            .toThrow(/not one of/);
        const result = service.unlockClassAbility(charId, 'fighter', { soulChoice: 'toughness' });
        expect(result.step).toBe(6);
        expect(result.stepChoice).toMatchObject({ step: 6, kind: 'soul', choice: 'toughness' });
        expect((result.character as any).mainStats.toughness).toBe(MAIN_STATS.toughness + 1);
    });
});

// ── duplicate / partial / unusable refunds ─────────────────────────────────

describe('LyrianProgressionService.unlockClassAbility — ability refunds', () => {
    it('a duplicate ability refunds the full 100 EXP (Spirit Core grows by net)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        // Exalted Blade and Exalted Shield share "Undying Justice" at step 1.
        service.unlockClass(charId, 'exalted-blade', { overrideRequirements: true });  // T3 300
        service.unlockClass(charId, 'exalted-shield', { overrideRequirements: true }); // T3 300

        const learned = service.unlockClassAbility(charId, 'exalted-blade');
        expect(learned.ability?.name).toBe('Undying Justice');
        expect(learned.ability?.status).toBe('learned');
        expect(learned.costs.expNet).toBe(100);
        const spiritCoreAfterLearn = learned.character.spiritCore; // 700

        const duplicate = service.unlockClassAbility(charId, 'exalted-shield');
        expect(duplicate.ability?.status).toBe('duplicate');
        expect(duplicate.costs).toMatchObject({
            expGross: 100,
            expRefunded: 100,
            expNet: 0,
            refundKind: 'full',
        });
        // "the EXP spent is refunded" — Spirit Core grows by the NET spend.
        expect(duplicate.character.spiritCore).toBe(spiritCoreAfterLearn);
        expect(duplicate.character.exp).toBe(300); // 1000 - 300 - 300 - 100 - 0
        // The duplicate step is still consumed (the ladder advances).
        expect(duplicate.classProgress.unlockedStep).toBe(1);
    });

    it('detects duplicates from another class at a DIFFERENT step (Fencer 3 = Lancer 1)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fencer', { overrideRequirements: true }); // T2 200
        for (let step = 1; step <= 3; step++) {
            service.unlockClassAbility(charId, 'fencer', step === 2 ? { skillChoice: ['Athletics'] } : {});
        }
        // Fencer step 3 "Lunge" is known; Lancer step 1 is the same ability.
        service.unlockClass(charId, 'lancer', { overrideRequirements: true }); // T2 200
        const result = service.unlockClassAbility(charId, 'lancer');
        expect(result.ability?.name).toBe('Lunge');
        expect(result.ability?.status).toBe('duplicate');
        expect(result.costs.expNet).toBe(0);
        expect(result.character.spiritCore).toBe(700); // 200+300+200+0
    });

    it('a partial match refunds half EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        const result = service.unlockClassAbility(charId, 'fighter', {
            partialAbilities: [F_STEP1.name], // declared by NAME
        });
        expect(result.ability?.status).toBe('partial');
        expect(result.costs).toMatchObject({ expGross: 100, expRefunded: 50, expNet: 50, refundKind: 'half' });
        expect(result.character.spiritCore).toBe(150); // 100 + 50 net
    });

    it('an unusable ability refunds full EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        const result = service.unlockClassAbility(charId, 'fighter', {
            unusableAbilities: [FIGHTER.progression.step1AbilityId], // declared by indexId
        });
        expect(result.ability?.status).toBe('unusable');
        expect(result.costs).toMatchObject({ expRefunded: 100, expNet: 0, refundKind: 'full' });
        expect(result.character.spiritCore).toBe(100); // unchanged by the step
    });
});

// ── Spirit Core 9999 spend gate ────────────────────────────────────────────

describe('LyrianProgressionService.unlockClassAbility — Spirit Core 9999 cap', () => {
    it('blocks a step that would pass 9999 before the Skybound Trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9850 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter'); // 9850 + 100 = 9950
        expect(() => service.unlockClassAbility(charId, 'fighter'))
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
    });

    it('allows passing 9999 once the Skybound Trial is complete', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9850, skyboundCompleted: true });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        const result = service.unlockClassAbility(charId, 'fighter');
        expect(result.character.spiritCore).toBe(10050);
    });

    it('allows landing exactly on 9999', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9799 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter'); // 9799 + 100 = 9899
        const result = service.unlockClassAbility(charId, 'fighter'); // 9899 + 100 = 9999
        expect(result.character.spiritCore).toBe(9999);
    });

    it('judges the cap on the NET spend (a full refund passes at the cap)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9899 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter'); // lands exactly on 9999
        // Partial refund (net 50) would pass the cap → rejected.
        expect(() => service.unlockClassAbility(charId, 'fighter', {
            partialAbilities: [F_STEP1.indexId],
        })).toThrow(/cap/);
        // Full refund (net 0) keeps Spirit Core at 9999 → allowed.
        const result = service.unlockClassAbility(charId, 'fighter', {
            unusableAbilities: [F_STEP1.indexId],
        });
        expect(result.costs.expNet).toBe(0);
        expect(result.character.spiritCore).toBe(9999);
    });
});

// ── character_manage:unlock_class_ability wiring ───────────────────────────

describe('character_manage:unlock_class_ability (handler wiring)', () => {
    beforeEach(() => {
        closeDb();
    });

    it('unlocks through the handler and reports the step + updated sheet', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });
        new LyrianProgressionService(db).unlockClass(charId, 'fighter');

        const response = await handleCharacterManage({
            action: 'unlock_class_ability',
            characterId: charId,
            class: 'fighter',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.step).toBe(1);
        expect(data.stepKind).toBe('ability');
        expect(data.ability.name).toBe('Charge');
        expect(data.costs).toMatchObject({ expGross: 100, expNet: 100, refundKind: 'none' });
        expect(data.character.spiritCore).toBe(200);
        expect(data.character.exp).toBe(800);
        expect(data.classProgress.unlockedStep).toBe(1);
        expect(data.classProgress.internalLevel).toBe(1);
        expect(data.internalLevel).toBe(1);
        expect(data.ladderLength).toBe(7);
        expect(data.mastered).toBe(false);
        // Rich-text rendering: header + ability + message (internal level).
        expect(response.content[0].text).toContain('CLASS INTERNAL LEVEL 1');
        expect(response.content[0].text).toContain('Charge');
    });

    it('routes the unlock_ability alias to the same action', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });
        new LyrianProgressionService(db).unlockClass(charId, 'fighter');

        const response = await handleCharacterManage({
            action: 'unlock_ability',
            characterId: charId,
            class: 'fighter',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.success).toBe(true);
        expect(data.step).toBe(1);
    });

    it('surfaces close-match suggestions for an unknown class', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });
        new LyrianProgressionService(db).unlockClass(charId, 'fighter');

        const response = await handleCharacterManage({
            action: 'unlock_class_ability',
            characterId: charId,
            class: 'paladin',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(Array.isArray(data.suggestions)).toBe(true);
        expect(data.suggestions.join(' ')).toMatch(/Paladin/);
    });

    it('masters the class through the handler at step 7 (picks survive withSession)', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000 });
        new LyrianProgressionService(db).unlockClass(charId, 'fighter');

        const picksByStep: Record<number, object> = {
            2: { skillChoice: { athletics: 5 } },
            6: { soulChoice: 'focus' },
        };
        let response!: Awaited<ReturnType<typeof handleCharacterManage>>;
        for (let step = 1; step <= 7; step++) {
            response = await handleCharacterManage({
                action: 'unlock_class_ability',
                characterId: charId,
                class: 'fighter',
                ...(picksByStep[step] ?? {}),
            }, ctx);
            const data = extractJson(response.content[0].text);
            expect(data.step).toBe(step);
        }

        const data = extractJson(response.content[0].text);
        expect(data.mastered).toBe(true);
        expect(data.classProgress.isMastered).toBe(true);
        expect(data.ability.name).toBe('Defensive Flexibility');
        expect(response.content[0].text).toContain('MASTERED');
    });
});

// ── V2-05: Heart/Soul pool resync + step-2 skill-point guidance ────────────

describe('LyrianProgressionService.unlockClassAbility — V2-05 pool resync & step-2 guidance', () => {
    it('Soul +1 Toughness recomputes maxHp and credits the +10 delta to hp', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        for (let step = 1; step <= 5; step++) {
            service.unlockClassAbility(charId, 'fighter', step === 2 ? { skillChoice: ['Riding'] } : {});
        }
        // Creation-consistent fixture: Toughness 3 -> maxHp/hp 50 (20 + 3×10).
        const beforeStep = new CharacterRepository(db).findById(charId)!;
        expect(beforeStep.maxHp).toBe(50);
        expect(beforeStep.hp).toBe(50);
        const result = service.unlockClassAbility(charId, 'fighter', { soulChoice: 'toughness' });
        expect((result.character as any).mainStats.toughness).toBe(MAIN_STATS.toughness + 1);
        // V2-05(b): the derived pools follow the stat — 20 + 4×10 = 60.
        expect(result.character.maxHp).toBe(60);
        expect(result.character.hp).toBe(60); // 50 + the +10 delta
        expect(result.message).toContain('maxHp/hp +10');
        // Persisted, not just returned.
        const reloaded = new CharacterRepository(db).findById(charId);
        expect(reloaded!.maxHp).toBe(60);
        expect(reloaded!.hp).toBe(60);
    });

    it('Heart +1 Fitness leaves the HP pool untouched (sub stats never move HP)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        for (let step = 1; step <= 3; step++) {
            service.unlockClassAbility(charId, 'fighter', step === 2 ? { skillChoice: ['Riding'] } : {});
        }
        // Fighter step 4: "You gain +1 Fitness." — forced single option.
        const result = service.unlockClassAbility(charId, 'fighter');
        expect(result.stepKind).toBe('heart');
        expect((result.character as any).subStats.fitness).toBe(SUB_STATS.fitness + 1);
        expect(result.character.maxHp).toBe(50);
        expect(result.character.hp).toBe(50);
    });

    it('step 2 surfaces the unallocated skill points instead of silently dropping them', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        service.unlockClassAbility(charId, 'fighter'); // step 1
        const result = service.unlockClassAbility(charId, 'fighter', { skillChoice: { athletics: 5 } });
        expect(result.stepKind).toBe('skills');
        // Fighter step 2: "You gain +5 skill points to spend in ..." — the
        // points are recorded, NOT auto-applied; allocate_skills stays the
        // allocation path.
        expect(result.unallocatedSkillPoints).toBe(5);
        expect(result.message).toContain('allocate_skills');
        expect(result.stepChoice).toMatchObject({ step: 2, kind: 'skills', choice: { athletics: 5 } });
        expect(((result.character.skills ?? {}) as Record<string, number>).athletics ?? 0).toBe(0);
    });
});