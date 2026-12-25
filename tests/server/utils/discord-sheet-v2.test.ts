import {
    assertValidDiscordComponentsV2,
    DISCORD_COMPONENTS_V2_FLAG,
    DISCORD_COMPONENTS_V2_LIMITS,
} from '../../../src/server/utils/discord-components.js';
import {
    buildDiscordSheetV2Payload,
    DISCORD_SHEET_V2_DEFAULT_TAB,
    DISCORD_SHEET_V2_TABS,
    encodeSheetV2ExportCustomId,
    encodeSheetV2TabCustomId,
    mapLegacyViewToV2Tab,
    parseSheetV2CustomId,
    type DiscordSheetV2Character,
} from '../../../src/server/utils/discord-sheet-v2.js';
import type {
    DiscordSheetAbility,
    DiscordSheetClassProgress,
    DiscordSheetDerivedStats,
} from '../../../src/server/utils/discord-sheet.js';

const CHAR_ID = 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b';

const V2_CHAR: DiscordSheetV2Character = {
    id: CHAR_ID,
    name: 'Seraphina',
    primaryRace: 'Fae',
    ancestry: 'salamander',
    gender: 'Female',
    mainStats: { power: 4, focus: 6, agility: 5, toughness: 3 },
    subStats: { fitness: 2, cunning: 5, reason: 6, awareness: 3, presence: 1 },
    hp: 40,
    maxHp: 50,
    tempHp: 8,
    mana: 9,
    maxMana: 10,
    spiritCore: 1000,
    exp: 400,
    clim: 2450,
    skills: { common_knowledge: 4, perception: 2, alchemist: 5 },
    expertises: [
        { skill: 'common_knowledge', topic: 'Alchemy Guilds', points: 2 },
        { skill: 'perception', topic: 'Illusion', points: 5 },
    ],
    breakthroughs: [
        { breakthroughId: 'racial-flight', rank: 1, expSpent: 0, fromCreationPool: true },
        { breakthroughId: 'primary-stat-training', rank: 2, expSpent: 300, fromCreationPool: false },
    ],
    elementalMasteries: ['fire', 'frost'],
    weaponProficiencies: ['Daggers', 'Bows'],
    armorProficiencies: ['Light Armor'],
    languages: ['sylvan', 'common'],
    background: 'Former Skyship Alchemist',
    alignment: 'neutral_good',
    conditions: [{ name: 'Hastened', duration: 2 }],
    injuries: [{ type: 'muscle', name: 'Pulled Muscle', effect: '-2 RP' }],
    tokenImageUrl: 'https://cdn.example.com/seraphina.png',
    ownerDiscordName: 'Canin',
    gear: [
        {
            name: 'Ember Fang',
            quantity: 1,
            equipped: true,
            slot: 'mainhand',
            storageZone: 'combat',
            burden: 1,
            value: 150,
            mods: ['Balanced'],
            materialBadge: 'Firesteel',
            elementalDr: { fire: 5 },
        },
        {
            name: 'Healing Salve',
            quantity: 3,
            equipped: false,
            storageZone: 'pack',
            burden: 1,
            value: 25,
            isConsumable: true,
        },
    ],
};

const DERIVED: DiscordSheetDerivedStats = {
    maxHp: 50,
    maxMana: 10,
    maxAp: 3,
    maxRp: 3,
    speed: 25,
    initiativeBonus: 3,
    evasion: 15,
    dodgeEvasion: 14,
    guard: 3,
    blockGuard: 11,
    potency: 6,
    saveBonus: 3,
    astraResistance: 2,
    burdenLimit: 10,
};

const CLASSES: DiscordSheetClassProgress[] = [
    { classId: 'alchemist', tier: 1, internalLevel: 7, isMastered: true, expSpent: 800 },
];

const ABILITIES: DiscordSheetAbility[] = [
    { name: 'Alchemist Key', source: 'Alchemist', kind: 'key', description: 'Core alchemy access.' },
    { name: 'Throw Potion', source: 'Alchemist', kind: 'step', cost: '1 MP 1 AP', description: 'Throw a potion to an ally.' },
    { name: 'Basic Craft', source: 'Alchemist', kind: 'crafting', cost: '1 Crafting Dice' },
    { name: 'Secret Art: Philosopher Surge', source: 'Alchemist', kind: 'ultimate', cost: '3 MP', ultimate: true },
];

describe('Discord Components V2 character sheet builder', () => {
    it('exposes the exact 5 ground-truth sheet.html tabs and maps legacy views cleanly', () => {
        expect(DISCORD_SHEET_V2_TABS).toEqual([
            'stats',
            'abilities',
            'battle',
            'inventory',
            'proficiencies',
        ]);
        expect(DISCORD_SHEET_V2_DEFAULT_TAB).toBe('stats');
        expect(mapLegacyViewToV2Tab('overview')).toBe('stats');
        expect(mapLegacyViewToV2Tab('combat')).toBe('battle');
        expect(mapLegacyViewToV2Tab('abilities')).toBe('abilities');
        expect(mapLegacyViewToV2Tab('gear')).toBe('inventory');
        expect(mapLegacyViewToV2Tab('bio')).toBe('proficiencies');
    });

    it('round-trips colon-tolerant V2 customIds and enforces the 100-char Discord bound', () => {
        for (const tab of DISCORD_SHEET_V2_TABS) {
            const id = encodeSheetV2TabCustomId('char:colon:id', tab, true);
            expect(parseSheetV2CustomId(id)).toEqual({
                kind: 'tab',
                characterId: 'char:colon:id',
                tab,
                showAll: true,
            });
            const refreshId = encodeSheetV2TabCustomId('char:colon:id', tab, false, 'refresh');
            expect(parseSheetV2CustomId(refreshId)).toEqual({
                kind: 'tab',
                characterId: 'char:colon:id',
                tab,
                showAll: false,
                action: 'refresh',
            });
        }
        const exportId = encodeSheetV2ExportCustomId('char:colon:id');
        expect(parseSheetV2CustomId(exportId)).toEqual({
            kind: 'export_aschar',
            characterId: 'char:colon:id',
        });
        expect(parseSheetV2CustomId('lyrian_sheet_v2:x:bogus:0')).toBeNull();
        expect(() => encodeSheetV2TabCustomId('a'.repeat(90), 'proficiencies', true, 'refresh')).toThrow(RangeError);
    });

    it('renders every ground-truth tab with IS_COMPONENTS_V2 flag, portrait Thumbnail, 5-button tab bar, and Export .aschar.json button', () => {
        for (const tab of DISCORD_SHEET_V2_TABS) {
            const payload = buildDiscordSheetV2Payload(V2_CHAR, DERIVED, CLASSES, { tab }, ABILITIES);
            expect(payload.flags).toBe(DISCORD_COMPONENTS_V2_FLAG);
            expect(payload.flags).toBe(32768);
            expect(payload.components).toHaveLength(1);
            expect(payload.components[0].type).toBe(17); // Container
            expect(payload.data.tab).toBe(tab);
            expect(payload.data.hasPortrait).toBe(true);

            // Header section carries portrait Thumbnail (type 11)
            const header = payload.components[0].components[0];
            expect(header.type).toBe(9);
            if (header.type === 9) {
                expect(header.accessory.type).toBe(11);
                if (header.accessory.type === 11) {
                    expect(header.accessory.media.url).toBe('https://cdn.example.com/seraphina.png');
                }
            }

            // Never carries a Private Copy button
            const raw = JSON.stringify(payload.components);
            expect(raw).not.toMatch(/private/i);
            expect(raw).not.toMatch(/copy/i);
            // Always exposes the Export .aschar.json button
            expect(raw).toContain('Export .aschar.json');
            expect(raw).toContain(encodeSheetV2ExportCustomId(CHAR_ID));
        }
    });

    it('surfaces Breakthroughs, Expertises with governing-stat totals, Elemental DR, and Proficiencies', () => {
        const statsText = JSON.stringify(buildDiscordSheetV2Payload(V2_CHAR, DERIVED, CLASSES, { tab: 'stats' }, ABILITIES));
        expect(statsText).toContain('SC **1000** (Total 1400 · Unspent 400)');
        expect(statsText).toContain('Breakthroughs');
        expect(statsText).toContain('Racial Flight');
        expect(statsText).toContain('RSN 6 + 4 = **+10**');
        expect(statsText).toContain('Alchemy Guilds +4');
        expect(statsText).toContain('+5 vs Fire');

        const battleText = JSON.stringify(buildDiscordSheetV2Payload(V2_CHAR, DERIVED, CLASSES, { tab: 'battle' }, ABILITIES));
        expect(battleText).toContain('+8 Shield');
        expect(battleText).toContain('Hastened');
        expect(battleText).toContain('Pulled Muscle');
        expect(battleText).toContain('Throw Potion');

        const invText = JSON.stringify(buildDiscordSheetV2Payload(V2_CHAR, DERIVED, CLASSES, { tab: 'inventory' }, ABILITIES));
        expect(invText).toContain('Ember Fang');
        expect(invText).toContain('Firesteel');
        expect(invText).toContain('Carried Pack / Bags (1)');

        const profText = JSON.stringify(buildDiscordSheetV2Payload(V2_CHAR, DERIVED, CLASSES, { tab: 'proficiencies' }, ABILITIES));
        expect(profText).toContain('Fire, Frost');
        expect(profText).toContain('Daggers, Bows');
        expect(profText).toContain('Light Armor');
        expect(profText).toContain('Sylvan, Common');
    });

    it('falls back cleanly to a Refresh button accessory when no portrait URL is set (no duplicate custom_id)', () => {
        const noPortrait = { ...V2_CHAR, tokenImageUrl: null };
        const payload = buildDiscordSheetV2Payload(noPortrait, DERIVED, CLASSES, { tab: 'stats' }, ABILITIES);
        expect(payload.data.hasPortrait).toBe(false);
        const header = payload.components[0].components[0];
        expect(header.type).toBe(9);
        if (header.type === 9) {
            expect(header.accessory.type).toBe(2); // Button accessory
        }
        expect(() => assertValidDiscordComponentsV2(payload.components)).not.toThrow();
    });

    it('stays within Discord V2 limits (<=40 components, <=4000 text chars) even on fat characters', () => {
        const fatChar: DiscordSheetV2Character = {
            ...V2_CHAR,
            breakthroughs: Array.from({ length: 30 }, (_, i) => ({
                breakthroughId: `bt-${i}`,
                name: `Very Long Breakthrough Title Number ${i}`,
                expSpent: 100,
            })),
            gear: Array.from({ length: 40 }, (_, i) => ({
                name: `Masterwork Item Of Endless Description #${i}`,
                quantity: 2,
                equipped: i < 10,
                storageZone: i < 20 ? 'combat' : i < 30 ? 'pack' : 'airship',
                burden: 1,
                value: 100,
            })),
        };
        const fatAbilities: DiscordSheetAbility[] = Array.from({ length: 50 }, (_, i) => ({
            name: `Ultimate Secret Art Technique #${i}`,
            source: `Class ${i % 8}`,
            cost: '3 MP 2 AP',
            description: 'Deals massive elemental damage in a huge radius with secondary status effects.',
            ultimate: i % 7 === 0,
        }));

        for (const tab of DISCORD_SHEET_V2_TABS) {
            const payload = buildDiscordSheetV2Payload(fatChar, DERIVED, CLASSES, { tab, showAll: true }, fatAbilities);
            expect(() => assertValidDiscordComponentsV2(payload.components)).not.toThrow();
        }
    });

    it('validator rejects nested containers, duplicate custom_ids, and over-budget text', () => {
        expect(() =>
            assertValidDiscordComponentsV2([
                { type: 17, components: [{ type: 17, components: [] }] },
            ]),
        ).toThrow(/Nested Discord Container/);

        expect(() =>
            assertValidDiscordComponentsV2([
                {
                    type: 1,
                    components: [
                        { type: 2, style: 2, custom_id: 'dup' },
                        { type: 2, style: 2, custom_id: 'dup' },
                    ],
                },
            ]),
        ).toThrow(/Duplicate Discord V2 custom_id/);

        expect(() =>
            assertValidDiscordComponentsV2([
                { type: 10, content: 'x'.repeat(DISCORD_COMPONENTS_V2_LIMITS.maxTextDisplayChars + 1) },
            ]),
        ).toThrow(/TextDisplay chars/);
    });
});
