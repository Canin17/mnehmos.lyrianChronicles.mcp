/**
 * P3.8 — RichFormatter.characterSheet: the pure Lyrian Chronicles v0.13.3
 * character sheet. Renders Main/Sub stats, derived stats (HP/Mana/AP/RP,
 * Evasion/Guard/Potency), progression & economy (Spirit Core, EXP, Clim),
 * afflictions (injuries, starvation, Astra Corruption) and skills with
 * zero 5e terminology (no AC, STR/DEX/CON, spell slots, gold).
 */
import { RichFormatter } from '../../../src/server/utils/formatter.js';

const LYRIAN_CHAR = {
    id: 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b',
    name: 'Sheet Test',
    race: 'Chimera',
    ancestry: 'bearfolk',
    characterClass: 'Fighter',
    unitTier: 'pc',
    characterType: 'pc',
    mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
    subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
    hp: 50,
    maxHp: 50,
    tempHp: 0,
    mana: 9,
    maxMana: 11,
    tempMana: 0,
    spiritCore: 1200,
    exp: 2500,
    storedExp: 250,
    skyboundCompleted: false,
    interludePoints: 2,
    errandPoints: 5,
    clim: 750,
    starvationLevel: 1,
    astraCorruptionLevel: 5,
    burdenLimit: 5,
    injuries: [
        { id: 'a1000000-0000-4000-8000-000000000001', type: 'head', name: 'Head Injury', effect: 'You receive 1 less AP on your turn.' },
    ],
    conditions: [{ name: 'Shaken', duration: 2 }],
    skills: { athletics: 5, common_knowledge: 3 },
    expertises: [{ skill: 'perception', topic: 'Forests', points: 4 }],
    elementalMasteries: ['fire'],
};

const LYRIAN_DERIVED = {
    maxHp: 50,
    maxMana: 11,
    maxAp: 3,
    maxRp: 5,
    evasion: 10,
    dodgeEvasion: 23,
    guard: 3,
    blockGuard: 6,
    potency: 12,
    saveBonus: 3,
    initiativeBonus: 3,
    speed: 10,
    burdenLimit: 5,
    astraResistance: 2,
};

describe('RichFormatter.characterSheet — Lyrian sheet (P3.8)', () => {
    it('renders every Lyrian sheet section', () => {
        const output = RichFormatter.characterSheet(LYRIAN_CHAR, LYRIAN_DERIVED);

        // Identity.
        expect(output).toContain('SHEET TEST');
        expect(output).toContain('Chimera');
        expect(output).toContain('Bearfolk');
        expect(output).toContain('Unit Tier');

        // Main + sub stats.
        expect(output).toContain('Main Stats');
        expect(output).toContain('Power');
        expect(output).toContain('Focus');
        expect(output).toContain('Agility');
        expect(output).toContain('Toughness');
        expect(output).toContain('Sub Stats');
        expect(output).toContain('Fitness');
        expect(output).toContain('Cunning');
        expect(output).toContain('Reason');
        expect(output).toContain('Awareness');
        expect(output).toContain('Presence');

        // Derived stats.
        expect(output).toContain('Derived Stats');
        expect(output).toContain('50/50');       // HP
        expect(output).toContain('9/11');        // Mana
        expect(output).toContain('Action Points');
        expect(output).toContain('Reaction Points');
        expect(output).toContain('Evasion');
        expect(output).toContain('Guard');
        expect(output).toContain('Potency');
        expect(output).toContain('Save Bonus');
        expect(output).toContain('Initiative');
        expect(output).toContain('Speed');
        expect(output).toContain('Astra Resistance');
        expect(output).toContain('Burden Limit');

        // Progression & economy.
        expect(output).toContain('Spirit Core');
        expect(output).toContain('1200');
        expect(output).toContain('EXP');
        expect(output).toContain('2500');
        expect(output).toContain('Stored EXP');
        expect(output).toContain('Skybound Trial');
        expect(output).toContain('Interlude Points');
        expect(output).toContain('Errand Points');
        expect(output).toContain('Clim');
        expect(output).toContain('750');

        // Afflictions.
        expect(output).toContain('Afflictions');
        expect(output).toContain('Head Injury');
        expect(output).toContain('1 less AP');
        expect(output).toContain('Starvation');
        expect(output).toContain('Astra Corruption');
        expect(output).toContain('Shaken');

        // Skills & expertises.
        expect(output).toContain('Skills & Expertises');
        expect(output).toContain('Athletics');
        expect(output).toContain('Common Knowledge');
        expect(output).toContain('Forests');
        expect(output).toContain('Elemental Masteries');
    });

    it('carries zero 5e terminology', () => {
        const output = RichFormatter.characterSheet(LYRIAN_CHAR, LYRIAN_DERIVED);

        expect(output).not.toMatch(/\bAC\b/);
        expect(output).not.toMatch(/\bSTR\b|\bDEX\b|\bCON\b|\bINT\b|\bWIS\b|\bCHA\b/);
        expect(output).not.toMatch(/armor class/i);
        expect(output).not.toMatch(/spell slots?/i);
        expect(output).not.toMatch(/\bgold\b/i);
        expect(output).not.toMatch(/\blevel \d/i); // no 5e "Level 3"
    });

    it('omits the derived section when derived stats are absent', () => {
        const output = RichFormatter.characterSheet(LYRIAN_CHAR);

        expect(output).not.toContain('Derived Stats');
        expect(output).toContain('Main Stats');
        expect(output).toContain('Sub Stats');
        expect(output).toContain('Progression & Economy');
    });
});