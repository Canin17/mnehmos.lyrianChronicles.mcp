/**
 * Class requirement EXCEPTIONS (audit task 4 —
 * docs/audit-class-tiers-levels-requirements.md §3): verification for the
 * non-mastery requirement kinds where the engine persists the required
 * character data —
 *
 *  - M8  expertise topics ("10 Points in the Athletics (Jumping) expertise
 *        skill") check the expertise pool for that skill+topic; a digit-less
 *        list item ("Art (Idol) expertise") inherits the preceding
 *        digit-anchored threshold of the same or-list.
 *  - S3  learned/possessed abilities ("Arcane Barrier learned", "possess the
 *        Decipher Magic ability") check the service's knownAbilityIds set.
 *  - S2  spell counts ("at least 1 spell that deals damage") check known
 *        abilities carrying the catalog Spell flag (flags.isSpell); Spellblade
 *        "Have one element mastered" checks elementalMasteries.
 *  - S1  weapon/armor proficiencies ("Proficient with Katana.", "proficient
 *        with shields and medium or heavy armor.") check the persisted
 *        weaponProficiencies/armorProficiencies lists (AF-07 normalization;
 *        an empty recorded list stays default-proficient per AF-07).
 *  - S4  mystic-eye slots ("at least 1 mystic eye slot open") count the
 *        persisted eye-source breakthroughs; "open" stays GM judgment.
 *  - S5  "Any points in \\<class\\>" (Executor) checks the class ladder
 *        track — any internal level purchased (unlockedStep >= 1).
 *
 * Every requirement string below is verbatim from
 * config/lyrian-v0.13.3-runtime.json (188 classes). Backwards compatibility:
 * a caller that does NOT wire the new context fields keeps the pre-task-4
 * behavior (the kind stays unverifiable / GM-judged).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../../src/storage/migrations';
import {
    evaluateClassRequirements,
    LyrianProgressionService,
    type LyrianRequirementContext,
    type LyrianRequirementsCheck,
} from '../../src/services/lyrian-progression.service';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo';
import { findLyrianAbility, findLyrianClass } from '../../src/content/lyrian-catalog';
import type { LyrianExpertise } from '../../src/schema/skills';
import { FIXED_TIMESTAMP } from '../fixtures';

// ── helpers ────────────────────────────────────────────────────────────────

function slugOf(name: string): string {
    const klass = findLyrianClass(name);
    if (!klass) throw new Error(`test fixture: unknown class '${name}'`);
    return klass.slug;
}

function abilityIndexId(name: string): string {
    const ability = findLyrianAbility(name);
    if (!ability) throw new Error(`test fixture: unknown ability '${name}'`);
    return ability.indexId;
}

interface CtxSeed {
    primaryRace?: string;
    ancestry?: string;
    elementalMasteries?: string[];
    skills?: Record<string, number>;
    expertises?: LyrianExpertise[];
    learnedAbilityIds?: Set<string>;
    spellCount?: number;
    weaponProficiencies?: string[];
    armorProficiencies?: string[];
    mysticEyeSlots?: number;
    ownedClassSteps?: Record<string, number>;
    /** Mastered class NAMES (canonical catalog spelling). */
    mastered?: string[];
    /** Breakthrough catalog slugs. */
    breakthroughs?: string[];
}

function ctx(seed: CtxSeed = {}): LyrianRequirementContext {
    return {
        primaryRace: seed.primaryRace,
        ancestry: seed.ancestry,
        elementalMasteries: seed.elementalMasteries,
        skills: seed.skills,
        expertises: seed.expertises,
        learnedAbilityIds: seed.learnedAbilityIds,
        spellCount: seed.spellCount,
        weaponProficiencies: seed.weaponProficiencies,
        armorProficiencies: seed.armorProficiencies,
        mysticEyeSlots: seed.mysticEyeSlots,
        ownedClassSteps: seed.ownedClassSteps,
        masteredClassSlugs: new Set((seed.mastered ?? []).map(slugOf)),
        ownedBreakthroughSlugs: new Set(seed.breakthroughs ?? []),
    };
}

function kinds(check: LyrianRequirementsCheck): string[] {
    return check.clauses.flatMap((clause) => clause.facts.map((fact) => fact.kind));
}

// ── M8 — expertise topics & shared thresholds ─────────────────────────────

const DRAGOON = 'Lancer mastered. 10 Points in the Athletics (Jumping) expertise skill or be a Jiangshi.';
const BARD = 'Idol mastered. Alternatively, have at least 5 skill points in the Art (Singing) expertise, Art (Idol) expertise or at least 5 points in an Art expertise of an instrument.';
const MIST_VEIL = 'Idol or Bard mastered or 10 points in Art (Flute) expertise and any class mastered.';

describe('M8 — expertise topics (Athletics (Jumping))', () => {
    it('satisfied: 10 expertise points in the named skill+topic gate Dragoon', () => {
        const check = evaluateClassRequirements(DRAGOON, ctx({
            mastered: ['Lancer'],
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 10 }],
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('expertise_points');
    });

    it('unsatisfied: 9 expertise points fail even with 10 raw Athletics points', () => {
        // The topic is wired, so the expertise pool — not the raw skill — is
        // the gate (audit M8: the pre-fix engine passed this on raw points).
        const check = evaluateClassRequirements(DRAGOON, ctx({
            mastered: ['Lancer'],
            skills: { athletics: 10 },
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 9 }],
        }));
        expect(check.met).toBe(false);
    });

    it('legacy fallback: unwired expertises keep the raw-skill check (regression pin)', () => {
        const check = evaluateClassRequirements(DRAGOON, ctx({
            mastered: ['Lancer'],
            skills: { athletics: 10 },
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('skill_points');
        expect(kinds(check)).not.toContain('expertise_points');
    });

    it('Bard: a digit-less list item inherits the preceding threshold (shared or-list)', () => {
        // "…5 skill points in the Art (Singing) expertise, Art (Idol)
        // expertise or …" — the second item carries no digit; it shares the
        // first item's threshold and folds as an or-list alternative.
        expect(evaluateClassRequirements(BARD, ctx({
            expertises: [{ skill: 'art', topic: 'Singing', points: 5 }],
        })).met).toBe(true);
        expect(evaluateClassRequirements(BARD, ctx({
            expertises: [{ skill: 'art', topic: 'Idol', points: 5 }],
        })).met).toBe(true);
        expect(evaluateClassRequirements(BARD, ctx({
            expertises: [{ skill: 'art', topic: 'Singing', points: 4 }],
        })).met).toBe(false);
    });

    it('Mist Veil Elegy: Art (Flute) expertise gates the or-list', () => {
        expect(evaluateClassRequirements(MIST_VEIL, ctx({
            mastered: ['Aeromancer'],
            expertises: [{ skill: 'art', topic: 'Flute', points: 10 }],
        })).met).toBe(true);
        expect(evaluateClassRequirements(MIST_VEIL, ctx({
            mastered: ['Aeromancer'],
            expertises: [{ skill: 'art', topic: 'Flute', points: 9 }],
        })).met).toBe(false);
    });
});

// ── S3 — learned / possessed abilities ────────────────────────────────────

const ABJURER = 'Arcane Barrier learned, must possess at least 1 spell that deals damage.';
const THIEF = 'Be a rabbitfolk or have Rogue mastered and possess the Decipher Magic ability.';

describe('S3 — learned abilities (Arcane Barrier learned)', () => {
    it('satisfied: a known ability resolves to a learned_ability fact', () => {
        const check = evaluateClassRequirements(ABJURER, ctx({
            learnedAbilityIds: new Set([abilityIndexId('Arcane Barrier')]),
            spellCount: 1,
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('learned_ability');
    });

    it('unsatisfied: the ability is not in the known set', () => {
        const check = evaluateClassRequirements(ABJURER, ctx({
            learnedAbilityIds: new Set(),
            spellCount: 1,
        }));
        expect(check.met).toBe(false);
    });

    it('partial: known ability but zero spells still blocks (and-join)', () => {
        const check = evaluateClassRequirements(ABJURER, ctx({
            learnedAbilityIds: new Set([abilityIndexId('Arcane Barrier')]),
            spellCount: 0,
        }));
        expect(check.met).toBe(false);
    });

    it('Thief: rabbitfolk OR Rogue mastered AND Decipher Magic possessed', () => {
        expect(evaluateClassRequirements(THIEF, ctx({
            ancestry: 'rabbitfolk',
            learnedAbilityIds: new Set([abilityIndexId('Decipher Magic')]),
        })).met).toBe(true);
        // Rabbitfolk satisfied, but the Decipher Magic conjunct is unmet.
        expect(evaluateClassRequirements(THIEF, ctx({
            ancestry: 'rabbitfolk',
            learnedAbilityIds: new Set(),
        })).met).toBe(false);
    });

    it('legacy: unwired knownAbilityIds keep the clause GM-only (regression pin)', () => {
        const check = evaluateClassRequirements(ABJURER, ctx());
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/Arcane Barrier/);
        const thief = evaluateClassRequirements(THIEF, ctx({ ancestry: 'rabbitfolk' }));
        expect(thief.met).toBe(true);
        expect(thief.unverifiable.join(' ')).toMatch(/Decipher Magic/);
    });
});

// ── S2 — spell & element counts ───────────────────────────────────────────

const BATTLE_MAGE = 'Have at least 1 spell, Be proficient in at least 1 melee weapon.';
const SPELLBLADE = 'Have at least 1 spell, Have one element mastered, Be proficient in 1 weapon.';

describe('S2 — spell & element counts', () => {
    it('Battle Mage: a known Spell-flagged ability + a melee proficiency gate', () => {
        const check = evaluateClassRequirements(BATTLE_MAGE, ctx({
            spellCount: 1,
            weaponProficiencies: ['Polearms'],
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('spell_count');
    });

    it('Battle Mage: zero spells block', () => {
        expect(evaluateClassRequirements(BATTLE_MAGE, ctx({
            spellCount: 0,
            weaponProficiencies: ['Polearms'],
        })).met).toBe(false);
    });

    it('Spellblade: spell + any element + any weapon all gate', () => {
        const check = evaluateClassRequirements(SPELLBLADE, ctx({
            spellCount: 1,
            elementalMasteries: ['fire'],
            weaponProficiencies: ['Katana'],
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('spell_count');
        expect(kinds(check)).toContain('any_element');
        expect(kinds(check)).toContain('proficiency');
    });

    it('Spellblade: no element mastered blocks', () => {
        expect(evaluateClassRequirements(SPELLBLADE, ctx({
            spellCount: 1,
            elementalMasteries: [],
            weaponProficiencies: ['Katana'],
        })).met).toBe(false);
    });
});

// ── S1 — weapon & armor proficiencies ─────────────────────────────────────

describe('S1 — proficiencies (persisted weaponProficiencies/armorProficiencies)', () => {
    it('Iai Style: "Proficient with Katana." — recorded entry covers it', () => {
        const text = 'Any class mastered. Proficient with Katana.';
        const ok = evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Katana'],
        }));
        expect(ok.met).toBe(true);
        expect(kinds(ok)).toContain('proficiency');
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Longbow'],
        })).met).toBe(false);
        // AF-07 precedent: no recorded proficiencies = default proficient.
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: [],
        })).met).toBe(true);
    });

    it('Lancer: "polearms or lances" — or-list, example names resolve', () => {
        const text = 'Cavalier, Adventurer or Fighter mastered, Proficient in polearms or lances.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Lance'],
        })).met).toBe(true);
        // "Spear" is a Polearms example — the entry resolves to the group.
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Spear'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Bow'],
        })).met).toBe(false);
    });

    it('Chronofighter: "any melee weapon" — category filter', () => {
        const text = 'Any class mastered, proficient in any melee weapon.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Katana'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Bow'],
        })).met).toBe(false);
    });

    it('Shield Paladin: "shields and medium or heavy armor" — armor segments', () => {
        const text = 'Human, proficient with shields and medium or heavy armor.';
        expect(evaluateClassRequirements(text, ctx({
            primaryRace: 'human',
            armorProficiencies: ['Shields', 'Medium Armor'],
        })).met).toBe(true);
        // Shields recorded, but neither medium nor heavy armor.
        expect(evaluateClassRequirements(text, ctx({
            primaryRace: 'human',
            armorProficiencies: ['Shields'],
        })).met).toBe(false);
    });

    it('Seven Sorrows: "at least one of Katanas, Scythes, Heavy Blades or Small weapons"', () => {
        const text = 'Any class mastered. Proficiency in at least one of Katanas, Scythes, Heavy Blades or Small weapons.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Scythe'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Bow'],
        })).met).toBe(false);
    });

    it('Earthcleaving Style: "any two-handed melee weapon" — handedness filter', () => {
        const text = 'Any class mastered. Proficiency in any two-handed melee weapon.';
        // Heavy Blades: two_handed melee.
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Heavy Blades'],
        })).met).toBe(true);
        // Light Swords: one_handed melee — not a two-handed weapon.
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Light Swords'],
        })).met).toBe(false);
    });

    it('Peltast: "throwing weapons" resolves to the Thrown group (example entry)', () => {
        const text = 'Any class mastered. Proficiency in throwing weapons.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Javelin'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Bow'],
        })).met).toBe(false);
    });

    it('Swashbuckler: "Proficient in Light Swords" — example entry resolves', () => {
        const text = 'Fighter, Rogue, Ranger, Cultivator, Adventurer, Maid or Forager mastered. Proficient in Light Swords.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Shortsword'],
        })).met).toBe(true);
    });

    it('Aurora Blade Style: "at least one of …" or-list — Rapier is a Dueling Weapons example', () => {
        const text = 'Any class mastered. Proficiency in at least one of light swords, longsword, katana or dueling weapon.';
        expect(evaluateClassRequirements(text, ctx({
            mastered: ['Fighter'],
            weaponProficiencies: ['Rapier'],
        })).met).toBe(true);
    });

    it('legacy: unwired proficiency lists keep the clause GM-only (regression pins)', () => {
        const chrono = evaluateClassRequirements('Any class mastered, proficient in any melee weapon.', ctx({ mastered: ['Fighter'] }));
        expect(chrono.met).toBe(true);
        expect(chrono.unverifiable.join(' ')).toMatch(/proficient/i);
        const lancer = evaluateClassRequirements('Cavalier, Adventurer or Fighter mastered, Proficient in polearms or lances.', ctx({ mastered: ['Adventurer'] }));
        expect(lancer.met).toBe(true);
        expect(lancer.unverifiable.join(' ')).toMatch(/polearms/i);
    });
});

// ── S4 — mystic eye slots ─────────────────────────────────────────────────

describe('S4 — mystic eye slots (eye-source breakthroughs)', () => {
    const EVIL_EYE = 'Any class mastered. Must have at least 1 mystic eye slot open.';

    it('satisfied: an eye-source breakthrough counts as an open slot', () => {
        const check = evaluateClassRequirements(EVIL_EYE, ctx({
            mastered: ['Fighter'],
            mysticEyeSlots: 1,
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('mystic_eye_slot');
    });

    it('unsatisfied: zero eye sources block', () => {
        expect(evaluateClassRequirements(EVIL_EYE, ctx({
            mastered: ['Fighter'],
            mysticEyeSlots: 0,
        })).met).toBe(false);
    });

    it('legacy: unwired slots keep the sentence GM-only (regression pin)', () => {
        const check = evaluateClassRequirements(EVIL_EYE, ctx({ mastered: ['Fighter'] }));
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/mystic eye/i);
    });
});

// ── S5 — "Any points in \\<class\\>" ────────────────────────────────────────

describe('S5 — any points in a class (ladder track)', () => {
    const EXECUTOR = 'Any mastered class + Any points in Acolyte.';

    it('satisfied: an internal level purchased in the named class gates', () => {
        const check = evaluateClassRequirements(EXECUTOR, ctx({
            mastered: ['Fighter'],
            ownedClassSteps: { [slugOf('Acolyte')]: 1 },
        }));
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('class_points');
    });

    it('unsatisfied: Acolyte owned at step 0 (no points purchased) blocks', () => {
        expect(evaluateClassRequirements(EXECUTOR, ctx({
            mastered: ['Fighter'],
            ownedClassSteps: { [slugOf('Acolyte')]: 0 },
        })).met).toBe(false);
    });

    it('legacy: unwired ladder tracks keep the conjunct GM-only (regression pin)', () => {
        const check = evaluateClassRequirements(EXECUTOR, ctx({ mastered: ['Fighter'] }));
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/Acolyte/);
    });
});

// ── service wiring — unlockClass end-to-end ───────────────────────────────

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
    interludePoints?: number;
    errandPoints?: number;
    skills?: Record<string, number>;
    expertises?: LyrianExpertise[];
    weaponProficiencies?: string[];
    armorProficiencies?: string[];
}

let charSeq = 0;

function seedCharacter(db: Database.Database, options: SeedOptions = {}): string {
    charSeq += 1;
    const id = `char-reqex-${charSeq}`;
    new CharacterRepository(db).create({
        id,
        name: 'Requirement Exception Tester',
        hp: 50,
        maxHp: 50,
        characterType: 'pc',
        primaryRace: options.primaryRace ?? 'human',
        ancestry: options.ancestry,
        exp: options.exp ?? 1000,
        spiritCore: 0,
        interludePoints: options.interludePoints ?? 3,
        errandPoints: options.errandPoints ?? 3,
        skyboundCompleted: false,
        skills: options.skills,
        expertises: options.expertises,
        weaponProficiencies: options.weaponProficiencies,
        armorProficiencies: options.armorProficiencies,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
    } as any);
    return id;
}

describe('LyrianProgressionService — requirement exceptions (end-to-end wiring)', () => {
    let db: Database.Database;

    beforeEach(() => {
        db = freshDb();
    });

    it('Dragoon: expertise pool + mastered Lancer gate; override waives', () => {
        const charId = seedCharacter(db, {
            exp: 1000,
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 10 }],
            weaponProficiencies: ['Polearms'],
        });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        service.unlockClass(charId, 'adventurer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(charId, 'adventurer', step, 100);
        service.unlockClass(charId, 'lancer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(charId, 'lancer', step, 100);

        const ok = service.unlockClass(charId, 'dragoon');
        expect(ok.success).toBe(true);
        expect(ok.requirements?.met).toBe(true);

        // Same ladder, expertise at 9 points: the gate blocks …
        const char2 = seedCharacter(db, {
            exp: 1000,
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 9 }],
            weaponProficiencies: ['Polearms'],
        });
        service.unlockClass(char2, 'adventurer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(char2, 'adventurer', step, 100);
        service.unlockClass(char2, 'lancer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(char2, 'lancer', step, 100);
        expect(() => service.unlockClass(char2, 'dragoon')).toThrow(/requirements not met/);

        // … and overrideRequirements: true waives it (GM judgment).
        const waived = service.unlockClass(char2, 'dragoon', { overrideRequirements: true });
        expect(waived.success).toBe(true);
        expect(waived.requirements?.overridden).toBe(true);
    });

    it('Abjurer: purchased ladder steps teach Arcane Barrier + a Spell-flagged spell', () => {
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        service.unlockClass(charId, 'mage');
        // Mage step 1 = Decipher Magic, step 3 = Arcane Barrier (isSpell).
        for (let step = 1; step <= 3; step += 1) classRepo.advanceClassStep(charId, 'mage', step, 100);

        const ok = service.unlockClass(charId, 'abjurer');
        expect(ok.success).toBe(true);
        expect(ok.requirements?.met).toBe(true);
        expect(ok.requirements?.clauses.flatMap((clause) => clause.facts.map((fact) => fact.kind)))
            .toEqual(expect.arrayContaining(['learned_ability', 'spell_count']));
    });

    it('Abjurer: a fresh character (no Mage track) is blocked', () => {
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        expect(() => service.unlockClass(charId, 'abjurer')).toThrow(/requirements not met/);
    });

    it('Iai Style: recorded Katana proficiency gates; Longbow does not', () => {
        const katanaId = seedCharacter(db, { exp: 1000, weaponProficiencies: ['Katana'] });
        const bowId = seedCharacter(db, { exp: 1000, weaponProficiencies: ['Longbow'] });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        for (const charId of [katanaId, bowId]) {
            service.unlockClass(charId, 'adventurer');
            for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(charId, 'adventurer', step, 100);
        }

        expect(service.unlockClass(katanaId, 'iai-style').success).toBe(true);
        expect(() => service.unlockClass(bowId, 'iai-style')).toThrow(/requirements not met/);
    });

    it('Evil Eye: the Third Eye breakthrough counts as an open mystic eye slot', () => {
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        service.unlockClass(charId, 'adventurer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(charId, 'adventurer', step, 100);
        service.buyBreakthrough(charId, 'third-eye');

        const ok = service.unlockClass(charId, 'evil-eye');
        expect(ok.success).toBe(true);
        expect(ok.requirements?.met).toBe(true);
    });

    it('Executor: an internal level purchased in Acolyte satisfies "Any points in Acolyte"', () => {
        const charId = seedCharacter(db, { exp: 1000 });
        const service = new LyrianProgressionService(db);
        const classRepo = new ClassProgressionRepo(db);

        service.unlockClass(charId, 'adventurer');
        for (let step = 1; step <= 7; step += 1) classRepo.advanceClassStep(charId, 'adventurer', step, 100);
        service.unlockClass(charId, 'acolyte');
        classRepo.advanceClassStep(charId, 'acolyte', 1, 100);

        const ok = service.unlockClass(charId, 'executor');
        expect(ok.success).toBe(true);
        expect(ok.requirements?.met).toBe(true);
    });
});