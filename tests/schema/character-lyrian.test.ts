/**
 * P3.1 — Lyrian Chronicles v0.13.3 character schema tests.
 *
 * Canon: rulebook-0.13.3.md ("Character Creation" steps 1-3, "Resolve
 * Character Injuries" 1d10 table, "Starvation", "Astra corruption",
 * Skybound Trial) + config/lyrian-v0.13.3-runtime.json via the catalog.
 */
import {
    CharacterSchema,
    NPCSchema,
    LyrianMainStatsSchema,
    LyrianSubStatsSchema,
    LYRIAN_MAIN_STAT_ARRAY,
    LYRIAN_SUB_STAT_ARRAY,
    validateCreationMainStats,
    validateCreationSubStats,
    LyrianPrimaryRaceSchema,
    LyrianUnitTierSchema,
    LyrianInjurySchema,
    LYRIAN_INJURY_TYPES,
    validateRaceAncestryPairing,
} from '../../src/schema/character';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog';
import { FIXED_TIMESTAMP } from '../fixtures';

const GUID = 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b';

describe('Lyrian creation stat arrays (rulebook: Main Stats / Sub Stats)', () => {
    it('pins the canon arrays', () => {
        expect(LYRIAN_MAIN_STAT_ARRAY).toEqual([5, 4, 4, 3]);
        expect(LYRIAN_SUB_STAT_ARRAY).toEqual([5, 4, 3, 2, 1]);
    });

    it('accepts legal main-stat assignments in any order', () => {
        expect(validateCreationMainStats({ power: 5, focus: 4, agility: 4, toughness: 3 }).valid).toBe(true);
        // Rulebook example: "Power: 4, Focus: 3, Agility: 5, Toughness: 4 is a valid array."
        expect(validateCreationMainStats({ power: 4, focus: 3, agility: 5, toughness: 4 }).valid).toBe(true);
        expect(validateCreationMainStats({ power: 3, focus: 4, agility: 5, toughness: 4 }).valid).toBe(true);
    });

    it('rejects illegal main-stat assignments', () => {
        // 5 used twice, 3 missing
        const dup = validateCreationMainStats({ power: 5, focus: 5, agility: 4, toughness: 3 });
        expect(dup.valid).toBe(false);
        expect(dup.reason).toBeTruthy();
        // Two 3s, no 5
        expect(validateCreationMainStats({ power: 4, focus: 4, agility: 3, toughness: 3 }).valid).toBe(false);
        // 2 instead of a 3
        expect(validateCreationMainStats({ power: 5, focus: 4, agility: 4, toughness: 2 }).valid).toBe(false);
        // 6 is not in the array
        expect(validateCreationMainStats({ power: 6, focus: 4, agility: 4, toughness: 3 }).valid).toBe(false);
    });

    it('accepts legal sub-stat assignments in any order', () => {
        expect(validateCreationSubStats({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 }).valid).toBe(true);
        expect(validateCreationSubStats({ fitness: 1, cunning: 2, reason: 3, awareness: 4, presence: 5 }).valid).toBe(true);
        expect(validateCreationSubStats({ fitness: 3, cunning: 5, reason: 1, awareness: 4, presence: 2 }).valid).toBe(true);
    });

    it('rejects illegal sub-stat assignments', () => {
        // 2 used twice, 1 missing
        expect(validateCreationSubStats({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 2 }).valid).toBe(false);
        // 0 is not in the array
        expect(validateCreationSubStats({ fitness: 5, cunning: 4, reason: 3, awareness: 1, presence: 0 }).valid).toBe(false);
        // Two 4s, no 5
        expect(validateCreationSubStats({ fitness: 4, cunning: 4, reason: 3, awareness: 2, presence: 1 }).valid).toBe(false);
    });
});

describe('LyrianMainStatsSchema / LyrianSubStatsSchema', () => {
    it('parses valid stat blocks', () => {
        expect(LyrianMainStatsSchema.parse({ power: 5, focus: 4, agility: 4, toughness: 3 }))
            .toEqual({ power: 5, focus: 4, agility: 4, toughness: 3 });
        expect(LyrianSubStatsSchema.parse({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 }))
            .toEqual({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 });
    });

    it('floors base stats at 0 (starvation rule) and rejects non-integers', () => {
        // Rulebook "Starvation": each level -1 to all main & sub stats,
        // "if this reduces your toughness to 0" — stats floor at 0, never negative.
        expect(LyrianMainStatsSchema.safeParse({ power: 0, focus: 0, agility: 0, toughness: 0 }).success).toBe(true);
        expect(LyrianMainStatsSchema.safeParse({ power: -1, focus: 4, agility: 4, toughness: 3 }).success).toBe(false);
        expect(LyrianMainStatsSchema.safeParse({ power: 4.5, focus: 4, agility: 4, toughness: 3 }).success).toBe(false);
        expect(LyrianSubStatsSchema.safeParse({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: -1 }).success).toBe(false);
        expect(LyrianSubStatsSchema.safeParse({ fitness: 5, cunning: 4, reason: 3.5, awareness: 2, presence: 1 }).success).toBe(false);
    });
});

describe('LyrianPrimaryRaceSchema', () => {
    it('accepts the 5 canon primary races', () => {
        for (const race of ['human', 'demon', 'chimera', 'fae', 'youkai']) {
            expect(LyrianPrimaryRaceSchema.safeParse(race).success).toBe(true);
        }
    });

    it('rejects non-canon races', () => {
        expect(LyrianPrimaryRaceSchema.safeParse('elf').success).toBe(false);
        expect(LyrianPrimaryRaceSchema.safeParse('goblin').success).toBe(false);
    });
});

describe('validateRaceAncestryPairing (real Lyrian catalog)', () => {
    it('accepts ancestries that belong to the primary race', () => {
        expect(validateRaceAncestryPairing('youkai', 'Kitsune').valid).toBe(true);
        expect(validateRaceAncestryPairing('fae', 'Anubis').valid).toBe(true);
        expect(validateRaceAncestryPairing('chimera', 'Bearfolk').valid).toBe(true);
    });

    it('rejects cross-race pairings', () => {
        expect(validateRaceAncestryPairing('youkai', 'Anubis').valid).toBe(false);
        expect(validateRaceAncestryPairing('chimera', 'Kitsune').valid).toBe(false);
        expect(validateRaceAncestryPairing('fae', 'Bearfolk').valid).toBe(false);
    });

    it('Human and Demon have no ancestries in the catalog', () => {
        // Rulebook: Demon picks a clan (not an ancestry); Human has neither.
        expect(validateRaceAncestryPairing('human', 'Kitsune').valid).toBe(false);
        expect(validateRaceAncestryPairing('demon', 'Anubis').valid).toBe(false);
    });

    it('no ancestry selected is valid; unknown ancestry or race is invalid', () => {
        expect(validateRaceAncestryPairing('human').valid).toBe(true);
        expect(validateRaceAncestryPairing('youkai', 'Nonexistent Folk').valid).toBe(false);
        expect(validateRaceAncestryPairing('goblin', 'Kitsune').valid).toBe(false);
    });

    it('normalizes case and whitespace on both sides', () => {
        expect(validateRaceAncestryPairing('Youkai', ' kitsune ').valid).toBe(true);
    });

    it('every catalog ancestry pairs with its own primary race', () => {
        const catalog = getLyrianCatalog();
        expect(catalog.ancestries.length).toBe(44);
        for (const ancestry of catalog.ancestries) {
            expect(validateRaceAncestryPairing(ancestry.primaryRace, ancestry.name).valid).toBe(true);
        }
    });
});

describe('LyrianUnitTierSchema', () => {
    it('accepts pc/heroic/boss/grunt and rejects anything else', () => {
        for (const tier of ['pc', 'heroic', 'boss', 'grunt']) {
            expect(LyrianUnitTierSchema.safeParse(tier).success).toBe(true);
        }
        expect(LyrianUnitTierSchema.safeParse('legendary').success).toBe(false);
        expect(LyrianUnitTierSchema.safeParse('npc').success).toBe(false);
    });
});

describe('LyrianInjurySchema (rulebook 1d10 injury table)', () => {
    it('carries all 10 canonical injuries in 1d10 order', () => {
        expect(LYRIAN_INJURY_TYPES).toEqual([
            'main_hand', 'muscle', 'spirit_circuit', 'off_hand', 'leg',
            'head', 'wound', 'eye', 'laceration', 'foot',
        ]);
    });

    it('parses a structured injury record for every canonical type', () => {
        for (const type of LYRIAN_INJURY_TYPES) {
            expect(LyrianInjurySchema.safeParse({
                id: GUID,
                type,
                name: 'Head Injury',
                effect: 'You receive 1 less AP on your turn.',
            }).success).toBe(true);
        }
    });

    it('rejects unknown types and missing fields', () => {
        expect(LyrianInjurySchema.safeParse({ id: GUID, type: 'burning', name: 'X', effect: 'Y' }).success).toBe(false);
        expect(LyrianInjurySchema.safeParse({ id: GUID, type: 'head', effect: 'Y' }).success).toBe(false); // no name
        expect(LyrianInjurySchema.safeParse({ id: GUID, type: 'head', name: 'Head Injury' }).success).toBe(false); // no effect
    });
});

describe('CharacterSchema Lyrian fields', () => {
    const baseCharacter = {
        id: 'char-lyrian-1',
        name: 'Lyrian PC',
        hp: 50,
        maxHp: 50,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP,
    };

    it('parses a full Lyrian character', () => {
        const result = CharacterSchema.parse({
            ...baseCharacter,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
            primaryRace: 'youkai',
            ancestry: 'Kitsune',
            unitTier: 'pc',
            spiritCore: 1200,
            exp: 1500,
            storedExp: 0,
            skyboundCompleted: false,
            mana: 11,
            maxMana: 11,
            tempHp: 0,
            tempMana: 2,
            interludePoints: 3,
            errandPoints: 1,
            skills: { athletics: 5, stealth: 3 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 1 }],
            elementalMasteries: ['fire'],
            injuries: [{ id: GUID, type: 'head', name: 'Head Injury', effect: 'You receive 1 less AP on your turn.' }],
            starvationLevel: 0,
            hasEatenForMana: false,
            astraCorruptionLevel: 0,
            burdenLimit: 10,
            clim: 300,
            creationBreakthroughExp: 300,
        });
        expect(result.mainStats).toEqual({ power: 5, focus: 4, agility: 4, toughness: 3 });
        expect(result.subStats).toEqual({ fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 });
        expect(result.primaryRace).toBe('youkai');
        expect(result.ancestry).toBe('Kitsune');
        expect(result.skills).toEqual({ athletics: 5, stealth: 3 });
        expect(result.expertises).toEqual([{ skill: 'survival', topic: 'Forests', points: 1 }]);
        expect(result.clim).toBe(300);
        expect(result.creationBreakthroughExp).toBe(300);
    });

    it('applies Lyrian defaults to a minimal character', () => {
        const result = CharacterSchema.parse(baseCharacter);
        expect(result.unitTier).toBe('pc');
        expect(result.spiritCore).toBe(0);
        expect(result.exp).toBe(0);
        expect(result.storedExp).toBe(0);
        expect(result.skyboundCompleted).toBe(false);
        expect(result.tempHp).toBe(0);
        expect(result.tempMana).toBe(0);
        expect(result.interludePoints).toBe(0);
        expect(result.errandPoints).toBe(0);
        expect(result.elementalMasteries).toEqual([]);
        expect(result.injuries).toEqual([]);
        expect(result.starvationLevel).toBe(0);
        expect(result.hasEatenForMana).toBe(false);
        expect(result.astraCorruptionLevel).toBe(0);
        expect(result.burdenLimit).toBe(10);
        expect(result.clim).toBe(0);
        expect(result.creationBreakthroughExp).toBe(0);
        // Creation-chosen fields stay absent until a Lyrian creation flow sets them.
        expect(result.mainStats).toBeUndefined();
        expect(result.subStats).toBeUndefined();
        expect(result.primaryRace).toBeUndefined();
        expect(result.ancestry).toBeUndefined();
        expect(result.mana).toBeUndefined();
        expect(result.maxMana).toBeUndefined();
        expect(result.skills).toBeUndefined();
        expect(result.expertises).toBeUndefined();
    });

    it('caps storedExp at the canon 1000 (Skybound Trial)', () => {
        // "Any excess EXP obtained before completing the trial is stored,
        // up to a maximum of 1000 stored exp."
        expect(CharacterSchema.safeParse({ ...baseCharacter, storedExp: 1000 }).success).toBe(true);
        expect(CharacterSchema.safeParse({ ...baseCharacter, storedExp: 1001 }).success).toBe(false);
    });

    it('caps astraCorruptionLevel at the canon stage 7', () => {
        // Rulebook "Astra corruption" table runs 0-7 (7 = replaced by a Fiend).
        expect(CharacterSchema.safeParse({ ...baseCharacter, astraCorruptionLevel: 7 }).success).toBe(true);
        expect(CharacterSchema.safeParse({ ...baseCharacter, astraCorruptionLevel: 8 }).success).toBe(false);
    });

    it('keeps legacy 5e fields parsing (optional + deprecated, removed in P12.4)', () => {
        const legacy = CharacterSchema.parse({
            id: 'char-5e-1',
            name: 'Old Guard',
            stats: { str: 10, dex: 12, con: 14, int: 8, wis: 10, cha: 9 },
            hp: 20,
            maxHp: 20,
            ac: 15,
            level: 1,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(legacy.stats?.str).toBe(10);
        expect(legacy.ac).toBe(15);
        expect(legacy.level).toBe(1);

        // Transitional: a Lyrian character may carry no 5e fields at all.
        const lyrianOnly = CharacterSchema.parse(baseCharacter);
        expect(lyrianOnly.stats).toBeUndefined();
        expect(lyrianOnly.ac).toBeUndefined();
        expect(lyrianOnly.level).toBeUndefined();
    });

    it('NPCSchema inherits the Lyrian fields', () => {
        const result = NPCSchema.parse({
            ...baseCharacter,
            id: 'npc-lyrian-1',
            factionId: 'faction-1',
            mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
            primaryRace: 'chimera',
            ancestry: 'Catfolk',
            unitTier: 'grunt',
        });
        expect(result.unitTier).toBe('grunt');
        expect(result.primaryRace).toBe('chimera');
        expect(result.ancestry).toBe('Catfolk');
        expect(result.mainStats).toEqual({ power: 4, focus: 3, agility: 5, toughness: 4 });
    });
});