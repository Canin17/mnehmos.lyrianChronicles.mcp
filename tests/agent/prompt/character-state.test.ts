import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { initDB } from '../../../src/storage/db';
import { migrate } from '../../../src/storage/migrations';
import { CharacterRepository } from '../../../src/storage/repos/character.repo';
import { ConcentrationRepository } from '../../../src/storage/repos/concentration.repo';
import { InventoryRepository } from '../../../src/storage/repos/inventory.repo';
import { ClassProgressionRepo } from '../../../src/storage/repos/class-progression.repo';
import { buildCharacterStateSlice } from '../../../src/agent/prompt/slices/character_state';
import { Character } from '../../../src/schema/character';
import { FIXED_TIMESTAMP } from '../../fixtures.js';

// P12.1 — the Lyrian Chronicles v0.13.3 character sheet branch of
// buildCharacterStateSlice. The legacy 5e branch keeps its own coverage in
// tests/agent/prompt/character_state.test.ts (Remove in Phase 12.4).

const TEST_DB = 'test-char-state-lyrian.db';

function cleanup() {
    for (const s of ['', '-wal', '-shm']) {
        const p = TEST_DB + s;
        if (fs.existsSync(p)) fs.unlinkSync(p);
    }
}

/**
 * A pure Lyrian sheet: canon stat arrays ([5,4,4,3] / [5,4,3,2,1]) and zero
 * 5e fields — stats/ac/level/spellSlots unset, so the repo stores the P3.6
 * sentinels and rowToCharacter maps them back to undefined.
 */
function lyrianChar(id: string, overrides: Partial<Character> = {}): Character {
    return {
        id,
        name: 'Kara',
        characterType: 'pc',
        characterClass: 'Adventurer',
        race: 'Youkai',
        hp: 50,
        maxHp: 50,
        mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
        subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
        primaryRace: 'youkai',
        ancestry: 'jiangshi',
        unitTier: 'pc',
        spiritCore: 2500,
        exp: 3200,
        storedExp: 150,
        skyboundCompleted: false,
        mana: 11,
        maxMana: 11,
        tempHp: 5,
        tempMana: 2,
        skills: { athletics: 3, stealth: 4 },
        expertises: [{ skill: 'stealth', topic: 'Forests', points: 2 }],
        elementalMasteries: ['fire', 'frost'],
        injuries: [],
        starvationLevel: 0,
        astraCorruptionLevel: 0,
        burdenLimit: 10,
        clim: 3000,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
        ...overrides
    } as Character;
}

/** A legacy 5e row (no mainStats) — the @deprecated fallback branch. */
function legacyChar(id: string, overrides: Partial<Character> = {}): Character {
    return {
        id,
        name: 'Kara',
        stats: { str: 12, dex: 17, con: 14, int: 10, wis: 14, cha: 12 },
        hp: 32,
        maxHp: 45,
        ac: 16,
        level: 5,
        characterType: 'pc',
        characterClass: 'ranger',
        race: 'Half-Elf',
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
        ...overrides
    } as Character;
}

describe('buildCharacterStateSlice — Lyrian Chronicles v0.13.3 sheet', () => {
    let db: ReturnType<typeof initDB>;
    let deps: {
        characterRepo: CharacterRepository;
        concentrationRepo: ConcentrationRepository;
        inventoryRepo: InventoryRepository;
        classProgressionRepo: ClassProgressionRepo;
    };

    beforeEach(() => {
        cleanup();
        db = initDB(TEST_DB);
        migrate(db);
        deps = {
            characterRepo: new CharacterRepository(db),
            concentrationRepo: new ConcentrationRepository(db),
            inventoryRepo: new InventoryRepository(db),
            classProgressionRepo: new ClassProgressionRepo(db)
        };
    });

    afterEach(() => {
        db.close();
        cleanup();
    });

    it('returns null for a missing character', () => {
        expect(buildCharacterStateSlice('nope', deps)).toBeNull();
    });

    it('renders every Lyrian section with ZERO 5e terms', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        const slice = buildCharacterStateSlice('c1', deps)!;

        // Identity: name, primary race & ancestry, unit tier.
        expect(slice).toContain('--- YOUR CHARACTER ---');
        expect(slice).toContain('Kara — Youkai (Jiangshi) — Unit Tier: PC');

        // Progression & EXP (Spirit Core = total EXP spent; Skybound status).
        expect(slice).toContain('Spirit Core: 2500');
        expect(slice).toContain('EXP: 3200');
        expect(slice).toContain('Stored EXP: 150');
        expect(slice).toContain('Skybound Trial: not completed');

        // Vitals & resources.
        expect(slice).toContain('HP: 50/50');
        expect(slice).toContain('Temp HP: 5');
        expect(slice).toContain('Mana: 11/11');
        expect(slice).toContain('Temp Mana: 2');

        // Derived stats (clean sheet): HP 20+3x10=50, Mana 6+5=11,
        // AP 4 / RP 2+4=6, Evasion 7+4=11 (Dodge 20+4=24),
        // Guard = Toughness 3 (Block 2x3=6), Potency 11+4=15, Speed 20.
        expect(slice).toContain('AP: 4');
        expect(slice).toContain('RP: 6');
        expect(slice).toContain('Evasion: 11 (Dodge 24)');
        expect(slice).toContain('Guard: 3 (Block 6)');
        expect(slice).toContain('Potency: 15');
        expect(slice).toContain('Speed: 20 ft');

        // Main & sub stats.
        expect(slice).toContain('Main Stats: Power 5  Focus 4  Agility 4  Toughness 3');
        expect(slice).toContain('Sub Stats: Fitness 5  Cunning 4  Reason 3  Awareness 2  Presence 1');

        // Skills & expertises (each expertise point grants +2).
        expect(slice).toContain('Skills: Athletics 3, Stealth 4');
        expect(slice).toContain('Expertises: Stealth (Forests): +4');

        // Elemental masteries.
        expect(slice).toContain('Elemental Masteries: fire, frost');

        // Afflictions & economy.
        expect(slice).toContain('Injuries: none');
        expect(slice).toContain('Starvation Level: 0');
        expect(slice).toContain('Astra Corruption Stage: 0');
        expect(slice).toContain('Burden: 0/10');
        expect(slice).toContain('Clim: 3000');

        // ZERO 5e lines: AC, ability scores, spell slots, hit dice, currency.
        expect(slice).not.toMatch(/\bAC\b/);
        expect(slice).not.toMatch(/\b(STR|DEX|CON|INT|WIS|CHA)\b/);
        expect(slice).not.toMatch(/spell slot/i);
        expect(slice).not.toMatch(/hit dice/i);
        expect(slice).not.toMatch(/gold|silver|copper/i);
    });

    it('renders race-only identity when no ancestry is set', () => {
        deps.characterRepo.create(lyrianChar('c1', {
            primaryRace: 'human',
            ancestry: undefined,
            race: 'Human'
        }));
        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain('Kara — Human — Unit Tier: PC');
    });

    it('renders Skybound Trial status when completed', () => {
        deps.characterRepo.create(lyrianChar('c1', { skyboundCompleted: true, storedExp: 0 }));
        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain('Skybound Trial: Completed');
        expect(slice).not.toContain('Stored EXP');
    });

    it('grunts render with the canon 2 AP / 1 RP and Grunt tier label', () => {
        deps.characterRepo.create(lyrianChar('c1', { unitTier: 'grunt' }));
        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain('Unit Tier: Grunt');
        expect(slice).toContain('AP: 2');
        expect(slice).toContain('RP: 1');
    });

    it('renders class tracks with ladder steps and the Mastered flag', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        deps.classProgressionRepo.unlockClass({ characterId: 'c1', classId: 'adventurer', tier: 1, expSpent: 100 });
        deps.classProgressionRepo.advanceClassStep('c1', 'adventurer', 1, 100);
        deps.classProgressionRepo.unlockClass({ characterId: 'c1', classId: 'fighter', tier: 1, expSpent: 100 });
        for (let step = 1; step <= 7; step++) {
            deps.classProgressionRepo.advanceClassStep('c1', 'fighter', step, 100);
        }

        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain(
            'Classes: Adventurer (Tier 1) — step 1/7; Fighter (Tier 1) — step 7/7 [MASTERED]'
        );
        // Key abilities of both classes + the purchased ladder steps
        // (Adventurer step 1; Fighter steps 1/3/5/7) — the same set the
        // progression service computes for duplicate refunds.
        expect(slice).toContain(
            'Known Abilities: Adventurer Essentials, Power Jump, '
            + "Fighter's Journey, Charge, Power Strike, Slam, Defensive Flexibility"
        );
    });

    it('renders breakthroughs, stacking ranks for repeatable purchases', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        deps.classProgressionRepo.recordBreakthrough({ characterId: 'c1', breakthroughId: 'elemental-affinity', expSpent: 150 });
        deps.classProgressionRepo.recordBreakthrough({ characterId: 'c1', breakthroughId: 'elemental-affinity', expSpent: 150 });
        deps.classProgressionRepo.recordBreakthrough({ characterId: 'c1', breakthroughId: 'primary-stat-training', expSpent: 400 });

        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain('Breakthroughs: Elemental Affinity x2, Primary Stat Training');
    });

    it('omits Classes/Known Abilities/Breakthroughs without class tracks', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).not.toContain('Classes:');
        expect(slice).not.toContain('Known Abilities:');
        expect(slice).not.toContain('Breakthroughs:');
    });

    it('renders the Lyrian sheet without a class progression repo at all', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        const { classProgressionRepo, ...base } = deps;
        const slice = buildCharacterStateSlice('c1', base)!;
        expect(slice).toContain('--- YOUR CHARACTER ---');
        expect(slice).toContain('HP: 50/50');
        expect(slice).not.toContain('Classes:');
    });

    it('derived stats reflect injuries, starvation and astra corruption', () => {
        deps.characterRepo.create(lyrianChar('c1', {
            injuries: [
                { id: randomUUID(), type: 'head', name: 'Head Injury', effect: 'You receive 1 less AP on your turn.' },
                { id: randomUUID(), type: 'muscle', name: 'Muscle Injury', effect: 'You have 2 less RP.' },
                { id: randomUUID(), type: 'leg', name: 'Leg Injury', effect: 'Your movement speed is reduced by 10.' },
                { id: randomUUID(), type: 'wound', name: 'Wound Injury', effect: 'Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2.' },
            ],
            starvationLevel: 1,
            astraCorruptionLevel: 5,
        }));

        const slice = buildCharacterStateSlice('c1', deps)!;
        // Starvation 1 drops every stat by 1 (Agility 3, Focus 3,
        // Toughness 2, Power 4); Head Injury -1 AP; Muscle Injury -2 RP;
        // Wound Injury -2 Evasion; Leg Injury -10 speed halved by Astra 5.
        expect(slice).toContain('AP: 3');
        expect(slice).toContain('RP: 3');
        expect(slice).toContain('Evasion: 8 (Dodge 23)');
        expect(slice).toContain('Guard: 2 (Block 4)');
        expect(slice).toContain('Potency: 14');
        expect(slice).toContain('Speed: 5 ft');
        expect(slice).toContain('Burden: 0/5'); // starvation -5 Burden Limit
        expect(slice).toContain(
            'Injuries: Head Injury (You receive 1 less AP on your turn.); '
            + 'Muscle Injury (You have 2 less RP.); '
            + 'Leg Injury (Your movement speed is reduced by 10.); '
            + 'Wound Injury (Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2.)'
        );
        expect(slice).toContain('Starvation Level: 1 (-1 per level to all main & sub stats)');
        expect(slice).toContain('Astra Corruption Stage: 5');
    });

    it('reports carried burden against the Burden Limit', () => {
        deps.characterRepo.create(lyrianChar('c1'));
        db.prepare(`INSERT INTO items (id, name, type, weight, value, created_at, updated_at)
                    VALUES ('rock', 'Rock', 'misc', 2, 1, ?, ?)`).run(FIXED_TIMESTAMP, FIXED_TIMESTAMP);
        deps.inventoryRepo.addItem('c1', 'rock', 3);

        const slice = buildCharacterStateSlice('c1', deps)!;
        expect(slice).toContain('Burden: 6/10');
    });

    it('falls back to the legacy 5e sheet when the character has no mainStats', () => {
        deps.characterRepo.create(legacyChar('c1'));
        const slice = buildCharacterStateSlice('c1', deps)!;
        // @deprecated Remove in Phase 12.4 — pure 5e rows keep the old sheet.
        expect(slice).toContain('HP: 32/45');
        expect(slice).toContain('AC: 16');
        expect(slice).toContain('STR 12 (+1)');
        expect(slice).toContain('level 5');
        expect(slice).not.toContain('Evasion:');
        expect(slice).not.toContain('Spirit Core:');
    });
});