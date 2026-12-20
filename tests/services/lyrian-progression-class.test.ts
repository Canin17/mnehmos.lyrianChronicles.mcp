/**
 * P4.2 — Lyrian Chronicles v0.13.3 unlock_class progression
 * (LyrianProgressionService + character_manage:unlock_class).
 *
 * Canon (rulebook-0.13.3.md § Classes "Unlocking new classes" /
 * "Unlocking more abilities", § Interlude Actions "Mentor Class",
 * § Skybound Trial):
 *  - Unlocking a class costs 1 Interlude Point + tier × 100 EXP
 *    (T1 100 / T2 200 / T3 300); key abilities are learned immediately.
 *  - Mentor Class: the student spends 1 Errand Point instead of an IP
 *    (the mentor spends the IP); the student still pays the EXP.
 *  - Duplicate key abilities refund their EXP even when learning a new
 *    class (the Interlude Point is still spent); abilities that "don't
 *    exactly match, but you still have everything else the ability has to
 *    give" refund half; unusable abilities are refunded too (canon case:
 *    Arachne/Centaur getting Living Lightning).
 *  - Spirit Core = total EXP spent; "Until the trial is completed, EXP
 *    cannot be spent past 9999 exp" (Skybound Trial).
 *  - The class track is recorded at unlockedStep 0 (P4.1 ClassProgressionRepo).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    LyrianProgressionService,
    LyrianClassNotFoundError,
    LYRIAN_SPIRIT_CORE_EXP_CAP,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { findLyrianClass, getLyrianCatalog } from '../../src/content/lyrian-catalog';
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
    ancestry?: string;
    exp?: number;
    spiritCore?: number;
    interludePoints?: number;
    errandPoints?: number;
    skyboundCompleted?: boolean;
    skills?: Record<string, number>;
}

let charSeq = 0;

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-unlock-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Unlock Tester',
        hp: 50,
        maxHp: 50,
        characterType: 'pc',
        primaryRace: options.primaryRace ?? 'human',
        ancestry: options.ancestry,
        exp: options.exp ?? 1000,
        spiritCore: options.spiritCore ?? 0,
        interludePoints: options.interludePoints ?? 3,
        errandPoints: options.errandPoints ?? 3,
        skyboundCompleted: options.skyboundCompleted ?? false,
        skills: options.skills,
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

// ── costs ──────────────────────────────────────────────────────────────────

describe('LyrianProgressionService.unlockClass — costs', () => {
    it('T1: spends 1 IP + 100 EXP and records the class at unlockedStep 0', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 3 });
        const service = new LyrianProgressionService(db);

        const result = service.unlockClass(charId, 'fighter');

        expect(result.success).toBe(true);
        expect(result.classId).toBe('fighter');
        expect(result.className).toBe('Fighter');
        expect(result.tier).toBe(1);
        // Rulebook: 1 interlude point + 100 EXP per tier.
        expect(result.costs).toMatchObject({
            interludePointsSpent: 1,
            errandPointsSpent: 0,
            expGross: 100,
            expRefunded: 0,
            expNet: 100,
            refundKind: 'none',
        });
        expect(result.character.exp).toBe(900);
        expect(result.character.spiritCore).toBe(100);
        expect(result.character.interludePoints).toBe(2);
        expect(result.character.errandPoints).toBe(3);
        // The class track is recorded at step 0, not mastered, exp at net cost.
        expect(result.classProgress).toMatchObject({
            characterId: charId,
            classId: 'fighter',
            tier: 1,
            unlockedStep: 0,
            isMastered: false,
            expSpent: 100,
        });
        // Key abilities are learned immediately (Fighter has exactly one).
        expect(result.keyAbilities).toHaveLength(1);
        expect(result.keyAbilities[0].status).toBe('learned');
        expect(result.keyAbilities[0].name).toBeTruthy();
        expect(result.message).toMatch(/Fighter \(Tier 1\)/);
    });

    it('T2: spends 1 IP + 200 EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);

        const result = service.unlockClass(charId, 'aerial-mage', { overrideRequirements: true });

        expect(result.tier).toBe(2);
        expect(result.costs).toMatchObject({ expGross: 200, expNet: 200, refundKind: 'none' });
        expect(result.character.exp).toBe(800);
        expect(result.character.spiritCore).toBe(200);
    });

    it('T3: spends 1 IP + 300 EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);

        const result = service.unlockClass(charId, 'aeromaster', { overrideRequirements: true });

        expect(result.tier).toBe(3);
        expect(result.costs).toMatchObject({ expGross: 300, expNet: 300, refundKind: 'none' });
        expect(result.character.exp).toBe(700);
        expect(result.character.spiritCore).toBe(300);
    });

    it('rejects insufficient EXP', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 50 });
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClass(charId, 'fighter')).toThrow(/EXP/);
    });

    it('rejects an unlock without Interlude Points', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { interludePoints: 0, errandPoints: 3 });
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClass(charId, 'fighter')).toThrow(/Interlude Point/);
    });

    it('mentored: spends 1 EP instead of 1 IP, EXP still paid', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 1 });
        const service = new LyrianProgressionService(db);

        const result = service.unlockClass(charId, 'fighter', { mentored: true });

        expect(result.mentored).toBe(true);
        expect(result.costs).toMatchObject({
            interludePointsSpent: 0,
            errandPointsSpent: 1,
            expGross: 100,
            expNet: 100,
        });
        // The mentor spends the IP; the student's IP is untouched.
        expect(result.character.interludePoints).toBe(3);
        expect(result.character.errandPoints).toBe(0);
        expect(result.character.exp).toBe(900);
        expect(result.character.spiritCore).toBe(100);
    });

    it('mentored: rejects without Errand Points', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 0 });
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClass(charId, 'fighter', { mentored: true }))
            .toThrow(/Errand Point/);
    });
});

// ── key ability refunds ────────────────────────────────────────────────────

describe('LyrianProgressionService.unlockClass — key ability refunds', () => {
    it('full refund when the key ability duplicates another unlocked class', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { primaryRace: 'human', exp: 1000 });
        const service = new LyrianProgressionService(db);

        // Sword Paladin and Shield Paladin share the same key ability.
        service.unlockClass(charId, 'sword-paladin');
        const result = service.unlockClass(charId, 'shield-paladin');

        expect(result.keyAbilities[0].status).toBe('duplicate');
        expect(result.costs.refundKind).toBe('full');
        expect(result.costs.expGross).toBe(200);
        expect(result.costs.expRefunded).toBe(200);
        expect(result.costs.expNet).toBe(0);
        // "unlocking the class would still require an Interlude Point as normal"
        expect(result.character.interludePoints).toBe(1); // 3 - sword - shield
        expect(result.character.exp).toBe(800);           // only Sword Paladin's 200
        expect(result.character.spiritCore).toBe(200);
        expect(result.classProgress).toMatchObject({
            classId: 'shield-paladin',
            unlockedStep: 0,
            expSpent: 0,
        });
    });

    it('full refund when the key ability is literally unusable (Living Lightning case)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const keyAbilityId = findLyrianClass('aeromancer')!.keyAbilityIds[0];

        // Canon example: Arachne/Centaur getting Living Lightning — the
        // character "literally cannot use" the ability, so it is refunded.
        const result = service.unlockClass(charId, 'aeromancer', {
            overrideRequirements: true,
            unusableKeyAbilities: [keyAbilityId],
        });

        expect(result.keyAbilities[0].status).toBe('unusable');
        expect(result.costs.refundKind).toBe('full');
        expect(result.costs.expRefunded).toBe(200);
        expect(result.costs.expNet).toBe(0);
        expect(result.character.spiritCore).toBe(0);
        expect(result.character.interludePoints).toBe(2); // IP still spent
    });

    it('half refund when the key ability only partially matches', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const keyAbilityId = findLyrianClass('aeromancer')!.keyAbilityIds[0];

        // "the abilities don't exactly match, but you still have everything
        // else the ability has to give" → half EXP refund.
        const result = service.unlockClass(charId, 'aeromancer', {
            overrideRequirements: true,
            partialKeyAbilities: [keyAbilityId],
        });

        expect(result.keyAbilities[0].status).toBe('partial');
        expect(result.costs.refundKind).toBe('half');
        expect(result.costs.expRefunded).toBe(100); // T2 200 halved
        expect(result.costs.expNet).toBe(100);
        expect(result.character.exp).toBe(900);
        expect(result.character.spiritCore).toBe(100);
    });

    it('resolves unusable/partial lists given as slugs or names', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const kaId = findLyrianClass('aeromancer')!.keyAbilityIds[0];
        const record = getLyrianCatalog().keyAbilities.find((ka) => ka.indexId === kaId)!;

        // Slug and name forms resolve to the same catalog indexId.
        const bySlug = service.unlockClass(charId, 'aeromancer', {
            overrideRequirements: true,
            unusableKeyAbilities: [record.slug],
        });
        expect(bySlug.keyAbilities[0].status).toBe('unusable');

        const charId2 = seedCharacter(db, { exp: 1000 });
        const byName = service.unlockClass(charId2, 'aeromancer', {
            overrideRequirements: true,
            partialKeyAbilities: [record.name],
        });
        expect(byName.keyAbilities[0].status).toBe('partial');
    });
});

// ── Spirit Core 9999 spend gate ────────────────────────────────────────────

describe('LyrianProgressionService.unlockClass — Spirit Core 9999 cap', () => {
    it('blocks a spend that would pass 9999 before the Skybound Trial', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9900 });
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClass(charId, 'fighter'))
            .toThrow(new RegExp(`${LYRIAN_SPIRIT_CORE_EXP_CAP}|Skybound`));
    });

    it('allows landing exactly on 9999', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9899 });
        const service = new LyrianProgressionService(db);
        const result = service.unlockClass(charId, 'fighter');
        expect(result.character.spiritCore).toBe(9999);
    });

    it('allows passing 9999 once the Skybound Trial is complete', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9900, skyboundCompleted: true });
        const service = new LyrianProgressionService(db);
        const result = service.unlockClass(charId, 'fighter');
        expect(result.character.spiritCore).toBe(10000);
    });

    it('a full refund keeps Spirit Core unchanged even at the cap', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, spiritCore: 9900 });
        const service = new LyrianProgressionService(db);
        // Fighter's own key ability declared unusable → full refund → net 0:
        // the 9999 gate is judged on the NET spend, so the unlock passes.
        const fighterKa = findLyrianClass('fighter')!.keyAbilityIds[0];
        const result = service.unlockClass(charId, 'fighter', {
            unusableKeyAbilities: [fighterKa],
        });
        expect(result.costs.refundKind).toBe('full');
        expect(result.costs.expNet).toBe(0);
        expect(result.character.spiritCore).toBe(9900);
        expect(result.character.exp).toBe(1000);
    });
});

// ── rejections & requirements ──────────────────────────────────────────────

describe('LyrianProgressionService.unlockClass — rejections & requirements', () => {
    it('rejects unknown classes with close-match suggestions', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);

        let error: unknown;
        try {
            service.unlockClass(charId, 'paladin');
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(LyrianClassNotFoundError);
        const suggestions = (error as LyrianClassNotFoundError).suggestions;
        expect(suggestions.length).toBeGreaterThan(0);
        expect(suggestions.join(' ')).toMatch(/Paladin/);
    });

    it('rejects re-unlocking an already-owned class', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'fighter');
        expect(() => service.unlockClass(charId, 'fighter')).toThrow(/already owns/);
    });

    it('blocks an unmet requirement and names it', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        // Aeromancer: "Any class mastered or Wind mastered."
        expect(() => service.unlockClass(charId, 'aeromancer'))
            .toThrow(/Any class mastered or Wind mastered/);
    });

    it('passes when the requirement is a mastered class', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        // Master Adventurer (T1, requirements "None"), then Aeromancer opens.
        service.unlockClass(charId, 'adventurer');
        for (let step = 1; step <= 7; step++) {
            classRepo.advanceClassStep(charId, 'adventurer', step, 100);
        }
        expect(classRepo.getClass(charId, 'adventurer')!.isMastered).toBe(true);

        const result = service.unlockClass(charId, 'aeromancer');
        expect(result.requirements.met).toBe(true);
        expect(result.requirements.overridden).toBe(false);
    });

    it('GM override waives the requirements check', () => {
        const db = freshDb();
        const charId = seedCharacter(db);
        const service = new LyrianProgressionService(db);
        const result = service.unlockClass(charId, 'aeromancer', { overrideRequirements: true });
        expect(result.requirements).toMatchObject({ met: true, overridden: true });
    });

    it('checks race requirements (Human-only classes)', () => {
        const db = freshDb();
        const service = new LyrianProgressionService(db);
        // Sword Paladin: "Human."
        const humanId = seedCharacter(db, { primaryRace: 'human' });
        const faeId = seedCharacter(db, { primaryRace: 'fae' });
        expect(() => service.unlockClass(faeId, 'sword-paladin')).toThrow(/requirements/);
        expect(service.unlockClass(humanId, 'sword-paladin').success).toBe(true);
    });
});

// ── character_manage:unlock_class wiring ───────────────────────────────────

describe('character_manage:unlock_class (handler wiring)', () => {
    beforeEach(() => {
        closeDb();
    });

    it('unlocks through the handler and reports costs + updated sheet', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 3 });

        const response = await handleCharacterManage({
            action: 'unlock_class',
            characterId: charId,
            class: 'fighter',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(response.isError).toBeUndefined();
        expect(data.success).toBe(true);
        expect(data.classUnlocked).toMatchObject({ id: 'fighter', name: 'Fighter', tier: 1 });
        expect(data.costs).toMatchObject({
            interludePointsSpent: 1,
            errandPointsSpent: 0,
            expGross: 100,
            expNet: 100,
            refundKind: 'none',
        });
        expect(data.character.spiritCore).toBe(100);
        expect(data.character.exp).toBe(900);
        expect(data.character.interludePoints).toBe(2);
        expect(data.classProgress).toMatchObject({ classId: 'fighter', unlockedStep: 0 });
        // Rich-text rendering: header + key abilities + message.
        expect(response.content[0].text).toContain('CLASS UNLOCKED: FIGHTER');
        expect(response.content[0].text).toContain('Key Abilities');
    });

    it('surfaces close-match suggestions for an unknown class', async () => {
        const db = getDb(':memory:');
        const charId = seedCharacter(db);

        const response = await handleCharacterManage({
            action: 'unlock_class',
            characterId: charId,
            class: 'paladin',
        }, ctx);

        const data = extractJson(response.content[0].text);
        expect(data.error).toBe(true);
        expect(Array.isArray(data.suggestions)).toBe(true);
        expect(data.suggestions.join(' ')).toMatch(/Paladin/);
    });
});

// ── AUDIT-FIX-2 — active-combat gate + duplicate classification ────────────

describe('LyrianProgressionService.unlockClass — AUDIT-FIX-2', () => {
    it('rejects an unlock while the character is in an active encounter (Ponytail #11)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 3 });
        const service = new LyrianProgressionService(db);

        // The character token sits in an active encounter.
        db.prepare(
            `INSERT INTO encounters (id, tokens, round, active_token_id, status, created_at, updated_at)
             VALUES (?, ?, 1, ?, 'active', ?, ?)`
        ).run(
            'enc-active',
            JSON.stringify([{ id: charId, name: 'Unlock Tester', hp: 50, maxHp: 50, conditions: [] }]),
            charId,
            FIXED_TIMESTAMP,
            FIXED_TIMESTAMP
        );

        expect(() => service.unlockClass(charId, 'fighter')).toThrow(/active combat/);

        // Once the encounter is over, the same unlock succeeds.
        db.prepare("UPDATE encounters SET status = 'completed' WHERE id = 'enc-active'").run();
        expect(service.unlockClass(charId, 'fighter').success).toBe(true);
    });

    it('ladder-step & breakthrough knowledge feeds duplicate classification (Ponytail #4)', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3, errandPoints: 3 });
        const service = new LyrianProgressionService(db);

        // Own Fighter and buy its step-1 True Ability — the ladder step now
        // lands in knownAbilityIds (as do breakthrough abilityIds, P4.4).
        service.unlockClass(charId, 'fighter');
        service.unlockClassAbility(charId, 'fighter');

        // Sword Paladin + Shield Paladin share a key ability: the second
        // unlock still refunds fully with the expanded known set. (The
        // v0.13.3 catalog has zero key-ability ∩ ladder/breakthrough
        // overlaps, so this is the forward-looking case the guard exists for.)
        service.unlockClass(charId, 'sword-paladin');
        const shield = service.unlockClass(charId, 'shield-paladin');
        expect(shield.keyAbilities.some((ka) => ka.status === 'duplicate')).toBe(true);
        expect(shield.costs.refundKind).toBe('full');
    });
});

// ── V2-05(c): key-ability skill grants ─────────────────────────────────────

describe('LyrianProgressionService.unlockClass — key-ability skill grants (V2-05)', () => {
    it('Cavalier Mounted Basics auto-applies its unambiguous +5 Riding grant', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });
        const service = new LyrianProgressionService(db);

        // Cavalier: T1, requirements "None", key ability = Mounted Basics
        // ("You gain 5 skill points in Riding.").
        const result = service.unlockClass(charId, 'cavalier');

        expect(result.keyAbilities).toHaveLength(1);
        expect(result.keyAbilities[0].name).toBe('Mounted Basics');
        expect(result.keyAbilities[0].status).toBe('learned');
        // V2-05(c): the unambiguous single-skill grant is auto-applied.
        expect(result.character.skills?.riding).toBe(5);
        expect(result.message).toContain('+5 riding');
        // Persisted, not just returned.
        const reloaded = new CharacterRepository(db).findById(charId);
        expect(reloaded!.skills?.riding).toBe(5);
    });

    it('a duplicate key ability does not re-grant its skill points', () => {
        const db = freshDb();
        const charId = seedCharacter(db, { exp: 1000, interludePoints: 3 });
        const service = new LyrianProgressionService(db);
        service.unlockClass(charId, 'cavalier'); // +5 riding (learned)

        // A second class whose Mounted Basics twin is now known: the refund
        // path must not double-grant. (Exalted Blade/Shield share a key
        // ability with no skill grant; the duplicate check rides the same
        // classifyKeyAbilities status.)
        const result = service.unlockClass(charId, 'exalted-blade', { overrideRequirements: true });
        expect(result.keyAbilities[0].status).toBe('learned');
        expect(result.character.skills?.riding).toBe(5); // unchanged, not 10
    });
});