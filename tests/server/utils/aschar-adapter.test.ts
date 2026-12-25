import {
    ASCHAR_APP_ID,
    ASCHAR_FORMAT,
    ASCHAR_VERSION,
    buildAscharEnvelope,
    convertAscharToEngineData,
    parseAscharPayload,
    type AscharEnvelope,
} from '../../../src/server/utils/aschar-adapter.js';
import type { Character } from '../../../src/schema/character.js';

const SAMPLE_CLIO_ENVELOPE: AscharEnvelope = {
    format: ASCHAR_FORMAT,
    version: ASCHAR_VERSION,
    exportedAt: '2026-12-25T12:00:00.000Z',
    app: 'clio-characterbuilder',
    character: {
        vaultId: 'char_1794114201113_vdyc8p',
        name: 'Seraphina',
        gender: 'Female',
        gameMode: 'lyrian',
        background: 'Former Skyship Alchemist',
        alignment: 'neutral_good',
        race: {
            primaryRaceId: 'fae',
            primaryRaceName: 'Fae',
            ancestryId: 'salamander',
            ancestryName: 'Salamander',
            elementalMastery: 'fire',
        },
        mainStats: { power: 4, focus: 5, agility: 4, toughness: 3 },
        subStats: { fitness: 2, cunning: 4, reason: 5, awareness: 3, presence: 1 },
        effectiveMainStats: { power: 4, focus: 5, agility: 5, toughness: 3 },
        effectiveSubStats: { fitness: 2, cunning: 5, reason: 5, awareness: 3, presence: 1 },
        classes: [
            {
                classId: 'alchemist',
                name: 'Alchemist',
                tier: 1,
                levels: 8,
                levelBonuses: [
                    { level: 5, type: 'sub', statKey: 'reason' },
                    { level: 7, type: 'main', statKey: 'focus' },
                ],
            },
        ],
        breakthroughs: [
            {
                breakthroughId: 'weapon-training::bows',
                name: 'Weapon Training: Bows',
                cost: 100,
                choice: 'Bows',
                fromCreationPool: true,
            },
            {
                breakthroughId: 'elemental-affinity::frost',
                name: 'Elemental Affinity: Frost',
                cost: 200,
                choice: 'frost',
                paidWithExp: true,
            },
        ],
        skills: {
            'Common Knowledge': {
                points: 4,
                expertise: [{ name: 'Alchemy Guilds', points: 4 }],
            },
            Perception: {
                points: 2,
                expertise: [{ name: 'Illusion', points: 10, racial: true }],
            },
            Alchemist: { points: 5, expertise: [] },
        },
        inventory: [
            {
                itemId: 'iron-shortsword',
                name: 'Iron Shortsword',
                customName: 'Ember Fang',
                qty: 1,
                cost: 150,
                burden: 1,
                equipped: true,
                mods: ['Balanced'],
                materialBonus: {
                    material: 'Firesteel',
                    kind: 'armorDR',
                    effects: { dr: { fire: 5 } },
                },
            },
            {
                itemId: 'healing-salve',
                name: 'Healing Salve',
                qty: 3,
                cost: 25,
                burden: 1,
                equipped: false,
            },
        ],
        bags: {
            'alchemy-rig': [{ sourceIdx: 1, qty: 3 }],
        },
        proficiencies: {
            weapons: ['Daggers'],
            armor: ['Light Armor'],
            languages: ['Sylvan', 'Common'],
        },
        totalExp: 1400,
        clim: 2450,
        currentHp: 42,
        currentMana: 9,
        shieldHp: 6,
        maxBurden: 12,
        portraitData: 'data:image/png;base64,iVBORw0KGgo=',
        derivedOverrides: {
            hp: [{ amount: 5, source: 'GM Boon' }],
        },
        homebrewAbilities: [{ abilityId: 'hb-spark', name: 'Homebrew Ember Flick' }],
    },
};

describe('aschar-adapter (Clio .aschar.json bidirectional bridge)', () => {
    it('parses envelope objects, raw JSON strings, and bare vault characters', () => {
        const fromEnvelope = parseAscharPayload(SAMPLE_CLIO_ENVELOPE as unknown as Record<string, unknown>);
        expect(fromEnvelope.character.name).toBe('Seraphina');
        expect(fromEnvelope.sourceApp).toBe('clio-characterbuilder');

        const fromString = parseAscharPayload(JSON.stringify(SAMPLE_CLIO_ENVELOPE));
        expect(fromString.character.vaultId).toBe('char_1794114201113_vdyc8p');

        const fromBare = parseAscharPayload(SAMPLE_CLIO_ENVELOPE.character as unknown as Record<string, unknown>);
        expect(fromBare.character.name).toBe('Seraphina');
        expect(fromBare.sourceApp).toBeUndefined();

        expect(() => parseAscharPayload('not json')).toThrow(/Invalid \.aschar\.json/);
        expect(() => parseAscharPayload({ hello: 'world' })).toThrow(/Not an Angel's Sword/);
    });

    it('converts a rich .aschar.json payload with finalStats folding, bags, expertises, proficiencies, and audit', () => {
        const converted = convertAscharToEngineData(SAMPLE_CLIO_ENVELOPE as unknown as Record<string, unknown>);
        const ci = converted.characterInput;

        expect(ci.name).toBe('Seraphina');
        expect(ci.primaryRace).toBe('fae');
        // effectiveMainStats (4/5/5/3) + Soul Focus +1 => 4/6/5/3
        expect(ci.mainStats).toEqual({ power: 4, focus: 6, agility: 5, toughness: 3 });
        // effectiveSubStats (2/5/5/3/1) + Heart Reason +1 => 2/5/6/3/1
        expect(ci.subStats).toEqual({ fitness: 2, cunning: 5, reason: 6, awareness: 3, presence: 1 });

        // Class track: levels 8 -> unlockedStep 7 (Mastered), 800 EXP spent
        expect(converted.classTracks).toHaveLength(1);
        expect(converted.classTracks[0]).toMatchObject({
            classId: 'alchemist',
            tier: 1,
            unlockedStep: 7,
            isMastered: true,
            expSpent: 800,
        });
        expect(converted.classTracks[0].stepChoices).toHaveLength(2);

        // Breakthroughs: creation pool costs 0 EXP, real EXP adds to spiritCore
        expect(converted.breakthroughs).toHaveLength(2);
        expect(converted.breakthroughs[0].fromCreationPool).toBe(true);
        expect(converted.breakthroughs[0].expSpent).toBe(0);
        expect(converted.breakthroughs[1].fromCreationPool).toBe(false);
        expect(converted.breakthroughs[1].expSpent).toBe(200);

        // Spirit Core = 800 (class) + 200 (real BT) = 1000; unspent EXP = 1400 - 1000 = 400
        expect(ci.spiritCore).toBe(1000);
        expect(ci.exp).toBe(400);
        expect(ci.clim).toBe(2450);
        expect(ci.tempHp).toBe(6);
        expect(ci.burdenLimit).toBe(12);

        // Skills & Expertises (web bonus points / 2 = engine invested points)
        expect(ci.skills).toEqual({ common_knowledge: 4, perception: 2, alchemist: 5 });
        expect(ci.expertises).toEqual([
            { skill: 'common_knowledge', topic: 'Alchemy Guilds', points: 2 },
            { skill: 'perception', topic: 'Illusion', points: 5 },
        ]);

        // Proficiencies & Elemental Masteries merged from race + proficiencies + BTs
        expect(ci.elementalMasteries).toEqual(['fire', 'frost']);
        expect(ci.weaponProficiencies).toEqual(['Daggers', 'Bows']);
        expect(ci.armorProficiencies).toEqual(['Light Armor']);
        expect(ci.languages).toEqual(['Sylvan', 'Common']);
        expect(ci.knownSpells).toEqual(['Homebrew Ember Flick']);

        // Inventory & bag storageZone mapping + materialBonus preservation
        expect(converted.inventory).toHaveLength(2);
        expect(converted.inventory[0]).toMatchObject({
            equipped: true,
            storageZone: 'combat',
            quantity: 1,
        });
        expect(converted.inventory[0].item.name).toBe('Ember Fang');
        expect(converted.inventory[0].item.properties).toMatchObject({
            mods: ['Balanced'],
            materialBonus: { material: 'Firesteel', effects: { dr: { fire: 5 } } },
        });
        expect(converted.inventory[1]).toMatchObject({
            equipped: false,
            storageZone: 'pack',
            quantity: 3,
        });

        // Audit surfaces sourceVaultId, base64 portrait extraction, overrides, and homebrew
        expect(converted.audit.sourceVaultId).toBe('char_1794114201113_vdyc8p');
        expect(converted.audit.hasOverrides).toBe(true);
        expect(converted.audit.overrideKeys).toContain('derived:hp');
        expect(converted.audit.homebrewAbilities).toEqual(['Homebrew Ember Flick']);
        expect(converted.audit.extractedPortraitDataUrl).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(converted.audit.warnings.length).toBeGreaterThanOrEqual(3);
    });

    it('exports an MCP character to a valid Clio .aschar.json envelope and round-trips stats without double-counting', () => {
        const now = '2026-12-25T12:00:00.000Z';
        const character: Character = {
            id: 'char-roundtrip-1',
            name: 'Kira Ashveil',
            hp: 45,
            maxHp: 50,
            mana: 8,
            maxMana: 11,
            tempHp: 4,
            tempMana: 0,
            xp: 0,
            characterType: 'pc',
            perceptionBonus: 0,
            stealthBonus: 0,
            characterClass: 'Alchemist',
            race: 'Demon',
            primaryRace: 'demon',
            ancestry: 'saboteurs',
            mainStats: { power: 6, focus: 5, agility: 4, toughness: 3 },
            subStats: { fitness: 4, cunning: 4, reason: 5, awareness: 2, presence: 1 },
            unitTier: 'pc',
            spiritCore: 800,
            exp: 200,
            storedExp: 0,
            skyboundCompleted: false,
            interludePoints: 2,
            errandPoints: 2,
            skills: { common_knowledge: 3, stealth: 2 },
            expertises: [{ skill: 'stealth', topic: 'Shadowing', points: 2 }],
            elementalMasteries: ['dark'],
            weaponProficiencies: ['Daggers'],
            armorProficiencies: ['Light Armor'],
            toolProficiencies: [],
            languages: ['Common', 'Sorthen'],
            knownSpells: [],
            preparedSpells: [],
            cantripsKnown: [],
            activeSpells: [],
            concentratingOn: null,
            conditions: [],
            resistances: [],
            vulnerabilities: [],
            immunities: [],
            resourcePools: {},
            skillProficiencies: [],
            saveProficiencies: [],
            expertise: [],
            currency: { clim: 1800 },
            clim: 1800,
            creationBreakthroughExp: 0,
            injuries: [],
            starvationLevel: 0,
            hasEatenForMana: false,
            astraCorruptionLevel: 0,
            burdenLimit: 10,
            background: 'Scout',
            alignment: 'chaotic_good',
            tokenImageUrl: 'https://cdn.example.com/kira.png',
            createdAt: now,
            updatedAt: now,
        };

        const envelope = buildAscharEnvelope({
            character,
            classProgress: [
                {
                    classId: 'alchemist',
                    tier: 1,
                    unlockedStep: 7,
                    isMastered: true,
                    expSpent: 800,
                    stepChoices: [
                        { step: 4, kind: 'heart', text: '+1 Reason', choice: 'reason' },
                        { step: 6, kind: 'soul', text: '+1 Power', choice: 'power' },
                    ],
                },
            ],
            breakthroughs: [
                { breakthroughId: 'racial-flight', rank: 1, expSpent: 0, fromCreationPool: true },
            ],
            inventory: [
                {
                    item: {
                        id: 'lyrian-dagger',
                        name: 'Dagger',
                        type: 'weapon',
                        weight: 1,
                        value: 50,
                        properties: { burden: 1 },
                        createdAt: now,
                        updatedAt: now,
                    },
                    quantity: 1,
                    equipped: true,
                    slot: 'mainhand',
                    storageZone: 'combat',
                },
            ],
            exportedAt: now,
        });

        expect(envelope.format).toBe(ASCHAR_FORMAT);
        expect(envelope.version).toBe(ASCHAR_VERSION);
        expect(envelope.app).toBe(ASCHAR_APP_ID);
        expect(envelope.character.vaultId).toBe('mcp_char-roundtrip-1');
        expect(envelope.character.mcpCharacterId).toBe('char-roundtrip-1');
        expect(envelope.character.race?.demonHouseName).toBe('Saboteurs');
        expect(envelope.character.skills?.Stealth?.expertise).toEqual([{ name: 'Shadowing', points: 4 }]);
        // Exported pre-class base backs out +1 Power (soul) and +1 Reason (heart)
        expect(envelope.character.effectiveMainStats?.power).toBe(5);
        expect(envelope.character.effectiveSubStats?.reason).toBe(4);

        // Re-importing lands on the exact original engine stats (zero double-counting!)
        const reimported = convertAscharToEngineData(envelope as unknown as Record<string, unknown>);
        expect(reimported.characterInput.mainStats).toEqual(character.mainStats);
        expect(reimported.characterInput.subStats).toEqual(character.subStats);
        expect(reimported.characterInput.expertises).toEqual(character.expertises);
        expect(reimported.characterInput.spiritCore).toBe(800);
        expect(reimported.characterInput.exp).toBe(200);
        expect(reimported.characterInput.ancestry).toBe('saboteurs');
        expect(reimported.characterInput.tokenImageUrl).toBe('https://cdn.example.com/kira.png');
    });
});
