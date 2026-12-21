/**
 * Chunk A1 — Discord character sheet payload builder: contract tests.
 * Covers the 9 tabs, the pinned header, HP-ratio colors, the showAll
 * toggle, customId round-trip/bounds, sheet-style Class Level display
 * (internalLevel + 1, Mastered = 8/8), the button row (no Private Copy),
 * the abilities/crafting tabs (Chunk A3), the gear tab (Chunk A4), and
 * every Discord length limit under fat fixtures.
 */
import {
    buildDiscordSheetPayload,
    encodeSheetCustomId,
    parseSheetCustomId,
    sheetHpColor,
    isDiscordSheetView,
    classifyDiscordSheetAbility,
    DISCORD_SHEET_VIEWS,
    DISCORD_SHEET_DEFAULT_VIEW,
    DISCORD_SHEET_COLORS,
    DISCORD_SHEET_VIEW_META,
    DISCORD_LIMITS,
    type DiscordSheetAbility,
    type DiscordSheetButton,
    type DiscordSheetCharacter,
    type DiscordSheetClassProgress,
    type DiscordSheetDerivedStats,
    type DiscordSheetEmbedField,
    type DiscordSheetPayload,
    type DiscordSheetSelectMenu,
    type DiscordSheetView,
} from '../../../src/server/utils/discord-sheet.js';

const CHAR_ID = 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b';

const CHARACTER: DiscordSheetCharacter = {
    id: CHAR_ID,
    name: 'Rana',
    primaryRace: 'Human',
    ancestry: 'bearfolk',
    characterClass: 'Fighter',
    mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
    subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
    hp: 30,
    maxHp: 40,
    mana: 9,
    maxMana: 11,
    spiritCore: 1200,
    exp: 2500,
    storedExp: 250,
    clim: 250,
    creationBreakthroughExp: 300,
    injuries: [
        { type: 'muscle', name: 'Pulled Muscle', effect: 'You have 2 less RP.', severity: 1 },
        { type: 'leg', name: 'Wounded Leg', effect: 'Movement speed -10.' },
    ],
    skills: { athletics: 2, riding: 0, stealth: 3, common_knowledge: 1, alchemist: 2 },
    languages: ['common', 'elysian'],
    background: 'Soldier',
    alignment: 'lawful_good',
    gear: [
        { name: 'Iron Shortsword', quantity: 1, equipped: true, slot: 'mainhand', burden: 1, value: 150 },
        { name: 'Rations', quantity: 3, burden: 1, value: 5 },
        { name: 'Healing Salve', quantity: 2, storageZone: 'pack', burden: 1, value: 25 },
    ],
};

const DERIVED: DiscordSheetDerivedStats = {
    maxHp: 40,
    maxMana: 11,
    maxAp: 3,
    maxRp: 2,
    speed: 30,
    initiativeBonus: 2,
    evasion: 15,
    dodgeEvasion: 13,
    guard: 4,
    blockGuard: 12,
    potency: 3,
    saveBonus: 2,
    astraResistance: 1,
    burdenLimit: 10,
};

const CLASS_PROGRESS: DiscordSheetClassProgress[] = [
    { classId: 'fighter', tier: 2, internalLevel: 2, expSpent: 200 },
    { classId: 'acolyte', tier: 1, internalLevel: 7, isMastered: true, expSpent: 700 },
];

/** Resolved unlocked abilities (Chunk A3) — what the handler feeds in. */
const ABILITIES: DiscordSheetAbility[] = [
    // Key abilities (passive, no cost) — Acolyte track.
    { name: "Acolyte's Journey", source: 'Acolyte', kind: 'key' },
    // Ladder true abilities with costs.
    { name: 'Arcane Blast', source: 'Acolyte', kind: 'spell', cost: '3 MP 1 AP', description: 'Heavy attack dealing Arcane damage.' },
    { name: 'Throw Potion', source: 'Alchemist', kind: 'step', cost: '1 MP', description: 'Throw a potion at a willing ally.' },
    // Crafting/gathering session abilities — crafting tab.
    { name: 'Basic Craft', source: 'Alchemist', kind: 'crafting', cost: '1 Crafting Dice', description: 'Add a crafting check to the item.' },
    { name: 'Basic Strike', source: 'Miner', kind: 'gathering', cost: '1 Strike Dice', description: 'Add a gathering check to the node points.' },
    // Ultimate (step 7) — abilities tab, ★ marker.
    { name: 'Secret Art: Entropic Magic Pulse', source: 'Acolyte', kind: 'ultimate', cost: '2 MP', ultimate: true },
];

function build(
    character: DiscordSheetCharacter = CHARACTER,
    derived: DiscordSheetDerivedStats = DERIVED,
    classProgress: DiscordSheetClassProgress[] = CLASS_PROGRESS,
    options: { view?: DiscordSheetView; showAll?: boolean } = {},
    abilities: DiscordSheetAbility[] = [],
): DiscordSheetPayload {
    return buildDiscordSheetPayload(character, derived, classProgress, options, abilities);
}

function fieldsOf(payload: DiscordSheetPayload): DiscordSheetEmbedField[] {
    return payload.embeds[0].fields ?? [];
}

function fieldByName(
    payload: DiscordSheetPayload,
    name: string,
): DiscordSheetEmbedField {
    const field = fieldsOf(payload).find((f) => f.name === name);
    expect(field, `field ${name} present`).toBeDefined();
    return field as DiscordSheetEmbedField;
}

/** Lookup for fields whose names carry rendered counts (e.g. "⚒️ Crafting (3)"). */
function fieldStartingWith(
    payload: DiscordSheetPayload,
    prefix: string,
): DiscordSheetEmbedField {
    const field = fieldsOf(payload).find((f) => f.name.startsWith(prefix));
    expect(field, `field starting with "${prefix}" present`).toBeDefined();
    return field as DiscordSheetEmbedField;
}

function selectMenuOf(payload: DiscordSheetPayload): DiscordSheetSelectMenu {
    const row = payload.components[0];
    const select = row.components[0] as DiscordSheetSelectMenu;
    expect(select.type).toBe(3);
    return select;
}

function buttonsOf(payload: DiscordSheetPayload): DiscordSheetButton[] {
    return payload.components[1].components as DiscordSheetButton[];
}

// ============================================================================
// VIEWS
// ============================================================================

describe('DISCORD_SHEET_VIEWS', () => {
    it('is exactly the 9 approved tabs in select-menu order', () => {
        expect(DISCORD_SHEET_VIEWS).toEqual([
            'overview',
            'combat',
            'classes',
            'skills',
            'abilities',
            'crafting',
            'gear',
            'injuries',
            'bio',
        ]);
    });

    it('defaults to overview', () => {
        expect(DISCORD_SHEET_DEFAULT_VIEW).toBe('overview');
        expect(build().data.view).toBe('overview');
        expect(build().embeds[0].title).toContain('Overview');
    });

    it('has display metadata for every tab', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const meta = DISCORD_SHEET_VIEW_META[view];
            expect(meta.label.length).toBeGreaterThan(0);
            expect(meta.emoji.length).toBeGreaterThan(0);
            expect(meta.blurb.length).toBeLessThanOrEqual(
                DISCORD_LIMITS.selectOptionDescription,
            );
        }
    });

    it('isDiscordSheetView accepts only exact view names', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            expect(isDiscordSheetView(view)).toBe(true);
        }
        expect(isDiscordSheetView('Overview')).toBe(false);
        expect(isDiscordSheetView('bogus')).toBe(false);
    });
});

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

describe('encodeSheetCustomId / parseSheetCustomId', () => {
    it('encodes lyrian_sheet:<characterId>:<view>:<showAll>', () => {
        expect(encodeSheetCustomId(CHAR_ID, 'combat', false)).toBe(
            `lyrian_sheet:${CHAR_ID}:combat:0`,
        );
        expect(encodeSheetCustomId(CHAR_ID, 'skills', true)).toBe(
            `lyrian_sheet:${CHAR_ID}:skills:1`,
        );
    });

    it('accepts 0/1 numbers for showAll', () => {
        expect(encodeSheetCustomId(CHAR_ID, 'bio', 0)).toBe(
            `lyrian_sheet:${CHAR_ID}:bio:0`,
        );
        expect(encodeSheetCustomId(CHAR_ID, 'bio', 1)).toBe(
            `lyrian_sheet:${CHAR_ID}:bio:1`,
        );
    });

    it('round-trips every view x showAll', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            for (const showAll of [false, true]) {
                const encoded = encodeSheetCustomId(CHAR_ID, view, showAll);
                expect(parseSheetCustomId(encoded)).toEqual({
                    characterId: CHAR_ID,
                    view,
                    showAll,
                });
            }
        }
    });

    it('round-trips colon-bearing character ids (tail-based view/flag parse)', () => {
        // encodeSheetCustomId accepts any id string (colons included);
        // parseSheetCustomId reads view + showAll from the END of the
        // split (mirrors TomoriBot's parseLyrianSheetCustomId), so
        // colon-bearing ids round-trip cleanly.
        const encoded = encodeSheetCustomId('char:kira:uuid-42', 'bio', true);
        expect(parseSheetCustomId(encoded)).toEqual({
            characterId: 'char:kira:uuid-42',
            view: 'bio',
            showAll: true,
        });
        expect(parseSheetCustomId('lyrian_sheet:x:y:overview:0')).toEqual({
            characterId: 'x:y',
            view: 'overview',
            showAll: false,
        });
    });

    it('stays within the 100-char Discord customId limit', () => {
        // Worst view ('abilities', 9 chars) leaves 75 chars for the id.
        const maxId = 'a'.repeat(75);
        expect(encodeSheetCustomId(maxId, 'abilities', false).length).toBe(100);
        expect(() => encodeSheetCustomId('a'.repeat(76), 'abilities', false)).toThrow(
            RangeError,
        );
        // A UUID-shaped id keeps the real payload well under the limit.
        expect(encodeSheetCustomId(CHAR_ID, 'overview', true).length).toBeLessThan(100);
    });

    it('throws on an unknown view or empty character id', () => {
        expect(() =>
            encodeSheetCustomId(CHAR_ID, 'bogus' as DiscordSheetView, false),
        ).toThrow(TypeError);
        expect(() => encodeSheetCustomId('', 'overview', false)).toThrow(TypeError);
    });

    it('parse returns null on every malformed shape', () => {
        expect(parseSheetCustomId('nope:x:overview:0')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet::overview:0')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:bogus:0')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:overview:2')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:overview')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:y:overview')).toBeNull();
    });
});

// ============================================================================
// HP-RATIO EMBED COLOR
// ============================================================================

describe('sheetHpColor', () => {
    it('is green above 50%', () => {
        expect(sheetHpColor(30, 40)).toBe(DISCORD_SHEET_COLORS.healthy);
        expect(sheetHpColor(21, 40)).toBe(DISCORD_SHEET_COLORS.healthy);
    });

    it('is amber from 25% through 50% (bounds inclusive)', () => {
        expect(sheetHpColor(20, 40)).toBe(DISCORD_SHEET_COLORS.hurt);
        expect(sheetHpColor(10, 40)).toBe(DISCORD_SHEET_COLORS.hurt);
    });

    it('is red below 25%', () => {
        expect(sheetHpColor(9, 40)).toBe(DISCORD_SHEET_COLORS.critical);
        expect(sheetHpColor(1, 40)).toBe(DISCORD_SHEET_COLORS.critical);
    });

    it('is dark gray at 0 HP (regardless of max)', () => {
        expect(sheetHpColor(0, 40)).toBe(DISCORD_SHEET_COLORS.down);
        expect(sheetHpColor(0, 0)).toBe(DISCORD_SHEET_COLORS.down);
    });

    it('drives the embed color of the built payload', () => {
        expect(build().embeds[0].color).toBe(DISCORD_SHEET_COLORS.healthy);
        const hurt = build({ ...CHARACTER, hp: 16 });
        expect(hurt.embeds[0].color).toBe(DISCORD_SHEET_COLORS.hurt);
        const critical = build({ ...CHARACTER, hp: 8 });
        expect(critical.embeds[0].color).toBe(DISCORD_SHEET_COLORS.critical);
        const down = build({ ...CHARACTER, hp: 0 });
        expect(down.embeds[0].color).toBe(DISCORD_SHEET_COLORS.down);
        expect(down.data.hp.ratio).toBe(0);
    });
});

// ============================================================================
// PINNED HEADER — IDENTICAL ON EVERY TAB
// ============================================================================

describe('pinned header on every tab', () => {
    it('carries all 12 pinned items in the description of all 7 views', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view });
            const description = payload.embeds[0].description ?? '';
            expect(description, `${view}: name`).toContain('Rana');
            expect(description, `${view}: race`).toContain('Human');
            expect(description, `${view}: sub-race`).toContain('Bearfolk');
            expect(description, `${view}: spirit core`).toContain('Spirit Core** 1200');
            expect(description, `${view}: exp`).toContain('EXP** 2500');
            expect(description, `${view}: clim`).toContain('Clim** 250');
            expect(description, `${view}: breakthrough exp`).toContain(
                'Breakthrough EXP** 300',
            );
            expect(description, `${view}: hp`).toContain('HP** 30/40');
            expect(description, `${view}: mana`).toContain('Mana** 9/11');
            expect(description, `${view}: ap`).toContain('AP** 3');
            expect(description, `${view}: rp`).toContain('RP** 2');
            expect(description, `${view}: speed`).toContain('Speed** 30 ft');
            expect(description, `${view}: injuries`).toContain('Injuries** 2 active');
        }
    });

    it('falls back gracefully for sparse characters', () => {
        const payload = build({ id: CHAR_ID, name: 'Ghost' }, {}, []);
        const description = payload.embeds[0].description ?? '';
        expect(description).toContain('Ghost');
        expect(description).toContain('Unknown');
        expect(description).toContain('HP** 0/0');
        expect(description).toContain('Injuries** 0 active');
    });
});

// ============================================================================
// TAB CONTENT — overview / combat / classes / skills / gear / injuries / bio
// ============================================================================

describe('overview tab', () => {
    it('renders stats, defenses and class tracks at a glance', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'overview' });
        expect(fieldByName(payload, 'Main Stats').value).toContain('POW 5');
        expect(fieldByName(payload, 'Main Stats').value).toContain('TOU 3');
        expect(fieldByName(payload, 'Sub Stats').value).toContain('FIT 5');
        expect(fieldByName(payload, 'Sub Stats').value).toContain('PRS 1');
        expect(fieldByName(payload, 'Action Economy').value).toContain('AP 3');
        expect(fieldByName(payload, 'Defenses').value).toContain('Evasion 15 (Dodge 13)');
        expect(fieldByName(payload, 'Defenses').value).toContain('Guard 4 (Block 12)');
        expect(fieldByName(payload, 'Class Tracks').value).toContain('Fighter');
    });
});

describe('combat tab', () => {
    it('renders the AP/RP economy, defenses and carrying', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'combat' });
        const economy = fieldByName(payload, 'Action Economy').value;
        expect(economy).toContain('AP 3');
        expect(economy).toContain('RP 2');
        expect(economy).toContain('Speed 30 ft');
        expect(economy).toContain('Initiative +2');
        expect(fieldByName(payload, 'Defenses').value).toContain('Potency 3');
        expect(fieldByName(payload, 'Carrying').value).toContain('Burden Limit 10');
        expect(
            fieldsOf(payload).find((f) => f.name === 'Main Stats'),
        ).toBeUndefined();
    });
});

describe('classes tab', () => {
    it('lists sheet-style Class Levels per track', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'classes' });
        const value = fieldByName(payload, 'Class Tracks').value;
        expect(value).toContain('Fighter');
        expect(value).toContain('T2');
        expect(value).toContain('L3/8'); // internalLevel 2 -> display level 3
        expect(value).toContain('Acolyte');
        expect(value).toContain('T1');
        expect(value).toContain('L8/8'); // mastered
        expect(value).toContain('★ Mastered');
    });

    it('says so when no class is unlocked', () => {
        const payload = build(CHARACTER, DERIVED, [], { view: 'classes' });
        expect(fieldByName(payload, 'Class Tracks').value).toContain(
            'No classes unlocked yet.',
        );
    });
});

describe('class level display (internalLevel + 1)', () => {
    it('shows L1/8 for a fresh unlock', () => {
        const payload = build(CHARACTER, DERIVED, [
            { classId: 'fighter', tier: 1, internalLevel: 0 },
        ], { view: 'classes' });
        expect(payload.data.classes[0]).toMatchObject({
            displayLevel: 1,
            displayMaxLevel: 8,
            mastered: false,
        });
        expect(fieldByName(payload, 'Class Tracks').value).toContain('L1/8');
    });

    it('derives mastery from internalLevel when isMastered is absent', () => {
        const payload = build(CHARACTER, DERIVED, [
            { classId: 'fighter', tier: 1, internalLevel: 7 },
        ], { view: 'classes' });
        expect(payload.data.classes[0].mastered).toBe(true);
        expect(fieldByName(payload, 'Class Tracks').value).toContain('L8/8');
    });

    it('honors a custom ladderLength', () => {
        const payload = build(CHARACTER, DERIVED, [
            { classId: 'fighter', tier: 1, internalLevel: 2, ladderLength: 5 },
        ], { view: 'classes' });
        expect(payload.data.classes[0].displayMaxLevel).toBe(6);
        expect(fieldByName(payload, 'Class Tracks').value).toContain('L3/6');
    });

    it('clamps internalLevel into the ladder', () => {
        const payload = build(CHARACTER, DERIVED, [
            { classId: 'fighter', tier: 1, internalLevel: 9 },
        ]);
        expect(payload.data.classes[0].internalLevel).toBe(7);
        expect(payload.data.classes[0].displayLevel).toBe(8);
    });

    it('keeps internalLevel + tier + ladderLength in the structured data', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS);
        expect(payload.data.classes[0]).toMatchObject({
            classId: 'fighter',
            className: 'Fighter',
            tier: 2,
            internalLevel: 2,
            ladderLength: 7,
            displayLevel: 3,
            displayMaxLevel: 8,
            mastered: false,
            expSpent: 200,
        });
    });

    it('prefers a className override, then the catalog, then a prettified slug', () => {
        const override = build(CHARACTER, DERIVED, [
            { classId: 'fighter', className: 'My Fighter', tier: 1, internalLevel: 0 },
        ]);
        expect(override.data.classes[0].className).toBe('My Fighter');
        const catalog = build(CHARACTER, DERIVED, [
            { classId: 'acolyte', tier: 1, internalLevel: 0 },
        ]);
        expect(catalog.data.classes[0].className).toBe('Acolyte');
        const stray = build(CHARACTER, DERIVED, [
            { classId: 'not_a_real_class', tier: 1, internalLevel: 0 },
        ]);
        expect(stray.data.classes[0].className).toBe('Not A Real Class');
    });
});

describe('skills tab', () => {
    it('groups the 21 main skills by governing sub stat', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills' });
        const names = fieldsOf(payload).map((f) => f.name);
        expect(names).toContain('FIT · Fitness');
        expect(names).toContain('CUN · Cunning');
        expect(names).toContain('RSN · Reason');
        expect(names).toContain('AWR · Awareness');
        expect(names).toContain('PRS · Presence');
    });

    it('shows trained skills and collapses untrained ones to a count', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills' });
        const fit = fieldByName(payload, 'FIT · Fitness').value;
        expect(fit).toContain('Athletics');
        expect(fit).toContain('+2');
        expect(fit).toContain('(+1 hidden)'); // riding is 0-point
        expect(fit).not.toContain('Riding');
        const cun = fieldByName(payload, 'CUN · Cunning').value;
        expect(cun).toContain('Stealth');
        expect(cun).toContain('+3');
        expect(cun).toContain('(+2 hidden)');
        const rsn = fieldByName(payload, 'RSN · Reason').value;
        expect(rsn).toContain('Common Knowledge');
        expect(rsn).toContain('+1');
        expect(rsn).toContain('(+8 hidden)');
        const awr = fieldByName(payload, 'AWR · Awareness').value;
        expect(awr).toContain('(+4 hidden)');
        expect(awr).not.toContain('Insight');
        const prs = fieldByName(payload, 'PRS · Presence').value;
        expect(prs).toContain('(+3 hidden)');
    });

    it('puts artisan/gathering points in the OTH group', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills' });
        const oth = fieldByName(payload, 'OTH · Artisan & Gathering').value;
        expect(oth).toContain('Alchemist');
        expect(oth).toContain('+2');
        expect(oth).toContain('(+9 hidden)');
    });

    it('showAll reveals every 0-point skill and drops the hidden counts', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, {
            view: 'skills',
            showAll: true,
        });
        const fit = fieldByName(payload, 'FIT · Fitness').value;
        expect(fit).toContain('Riding');
        expect(fit).toContain('+0');
        expect(fit).not.toContain('hidden');
        const awr = fieldByName(payload, 'AWR · Awareness').value;
        expect(awr).toContain('Insight');
        expect(awr).toContain('+0');
        expect(payload.data.skills.every((row) => !row.hidden)).toBe(true);
    });

    it('data mirror carries every canonical skill row with its hidden flag', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills' });
        // 21 main + 6 artisan + 4 gathering canonical skills.
        expect(payload.data.skills).toHaveLength(31);
        expect(
            payload.data.skills.find((r) => r.skillId === 'athletics'),
        ).toMatchObject({ name: 'Athletics', subStat: 'fitness', points: 2, hidden: false });
        expect(
            payload.data.skills.find((r) => r.skillId === 'riding'),
        ).toMatchObject({ subStat: 'fitness', points: 0, hidden: true });
        expect(
            payload.data.skills.find((r) => r.skillId === 'alchemist'),
        ).toMatchObject({ subStat: 'other', points: 2, hidden: false });
    });
});

describe('gear tab', () => {
    it('groups the combat loadout with per-item burden and a subtotal', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        const value = fieldByName(payload, '⚔️ Combat Loadout (2)').value;
        // Equipped first; the carried order is preserved otherwise.
        expect(value.indexOf('Iron Shortsword')).toBeLessThan(value.indexOf('Rations'));
        expect(value).toContain('Iron Shortsword [mainhand] B1');
        expect(value).toContain('Rations x3 B1');
        expect(value).toContain('Combat Burden: 4');
    });

    it('groups each container zone into its own field with a subtotal', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        const value = fieldByName(payload, '🎒 Backpack (1)').value;
        expect(value).toContain('Healing Salve x2 B1');
        expect(value).toContain('Burden: 2');
    });

    it('labels custom container zones and routes airship to Stored / Elsewhere', () => {
        const payload = build({
            ...CHARACTER,
            gear: [
                { name: 'Elixir', quantity: 1, storageZone: 'alchemy_rig', burden: 1, value: 30 },
                { name: 'Rope', quantity: 2, storageZone: 'airship', burden: 1, value: 1 },
                { name: 'Torch', quantity: 1, storageZone: 'mount', burden: 1, value: 2 },
            ],
        }, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        expect(fieldByName(payload, '🎒 Alchemy Rig (1)').value).toContain('Elixir B1');
        expect(fieldByName(payload, '🎒 Saddlebags (1)').value).toContain('Torch B1');
        const elsewhere = fieldByName(payload, '📦 Stored / Elsewhere (1)').value;
        expect(elsewhere).toContain('Rope x2 B1');
        expect(elsewhere).toContain('Burden: 2');
    });

    it('totals combat vs total burden, the limit and the Clim value', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        const totals = fieldByName(payload, '📊 Totals').value;
        expect(totals).toContain('Combat Burden: 4 / 10');
        expect(totals).toContain('Total Burden: 6');
        expect(totals).toContain('Inventory Clim Value: 215');
    });

    it('omits the limit segment when derivedStats carries none', () => {
        const payload = build(CHARACTER, {}, CLASS_PROGRESS, { view: 'gear' });
        const totals = fieldByName(payload, '📊 Totals').value;
        expect(totals).toContain('Combat Burden: 4');
        expect(totals).not.toContain('/');
    });

    it('mirrors the gear totals in the structured data', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        expect(payload.data.gearCount).toBe(3);
        expect(payload.data.gearTotals).toMatchObject({
            combatBurden: 4,
            totalBurden: 6,
            climValue: 215,
            burdenLimit: 10,
        });
    });

    it('says so when empty', () => {
        const payload = build(
            { ...CHARACTER, gear: [] },
            DERIVED,
            CLASS_PROGRESS,
            { view: 'gear' },
        );
        expect(fieldByName(payload, '🎒 Gear').value).toContain('Empty');
        expect(payload.data.gearTotals).toMatchObject({
            combatBurden: 0,
            totalBurden: 0,
            climValue: 0,
        });
    });

    it('collapses a fat container to a count line and keeps subtotals exact', () => {
        const fatGear = Array.from({ length: 40 }, (_, i) => ({
            name: `Bag Item ${i} ${'X'.repeat(30)}`,
            quantity: 1,
            storageZone: 'backpack',
            burden: 1,
            value: 100,
        }));
        const payload = build(
            { ...CHARACTER, gear: fatGear },
            DERIVED,
            CLASS_PROGRESS,
            { view: 'gear' },
        );
        const value = fieldByName(payload, '🎒 Backpack (40)').value;
        expect(value.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldValue);
        expect(value).toMatch(/\.\.\. \(\+\d+ more\)/);
        // The subtotal counts every item, shown or collapsed.
        expect(value).toContain('Burden: 40');
        expect(fieldsOf(payload).length).toBeLessThanOrEqual(DISCORD_LIMITS.embedFields);
    });
});

describe('injuries tab', () => {
    it('lists active injuries with effects', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'injuries' });
        const field = fieldsOf(payload).find((f) => f.name === 'Injuries (2)');
        expect(field).toBeDefined();
        expect(field!.value).toContain('Pulled Muscle');
        expect(field!.value).toContain('You have 2 less RP.');
        expect(field!.value).toContain('Wounded Leg');
        expect(field!.value).toContain('Movement speed -10.');
    });

    it('says so when healthy', () => {
        const payload = build(
            { ...CHARACTER, injuries: [] },
            DERIVED,
            CLASS_PROGRESS,
            { view: 'injuries' },
        );
        expect(fieldByName(payload, 'Injuries (0)').value).toContain('None');
    });
});

describe('bio tab', () => {
    it('renders background, alignment and languages', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'bio' });
        expect(fieldByName(payload, 'Background').value).toBe('Soldier');
        expect(fieldByName(payload, 'Alignment').value).toBe('lawful_good');
        expect(fieldByName(payload, 'Languages').value).toBe('Common, Elysian');
    });

    it('falls back to an em dash for missing bio fields', () => {
        const payload = build(
            { id: CHAR_ID, name: 'Ghost' },
            DERIVED,
            CLASS_PROGRESS,
            { view: 'bio' },
        );
        expect(fieldByName(payload, 'Background').value).toBe('—');
        expect(fieldByName(payload, 'Alignment').value).toBe('—');
        expect(fieldByName(payload, 'Languages').value).toBe('—');
    });
});

// ============================================================================
// EMBED FOOTER — Discord player tracking (multi-player games)
// ============================================================================

describe('embed footer owner tag', () => {
    it('tags the footer with the owning player when owner tracking is set', () => {
        const atPrefixed = build({ ...CHARACTER, ownerDiscordName: '@canin' });
        expect(atPrefixed.embeds[0].footer?.text).toBe(
            'Lyrian Chronicles v0.13.3 · character sheet · Player: @canin',
        );
        const bare = build({ ...CHARACTER, ownerDiscordName: 'Canin' });
        expect(bare.embeds[0].footer?.text).toContain('Player: @Canin');
        const idOnly = build({ ...CHARACTER, ownerDiscordId: '149123456789012345' });
        expect(idOnly.embeds[0].footer?.text).toContain('Player: @149123456789012345');
    });

    it('keeps the plain ruleset stamp when no owner is set', () => {
        const plain = build();
        expect(plain.embeds[0].footer?.text).toBe(
            'Lyrian Chronicles v0.13.3 · character sheet',
        );
    });
});

// ============================================================================
// ABILITIES + CRAFTING TABS (Chunk A3)
// ============================================================================

describe('classifyDiscordSheetAbility', () => {
    it('routes Strike Dice / Node / Lucky / Outcrop / gathering text to gathering', () => {
        expect(
            classifyDiscordSheetAbility({ name: 'Basic Strike', cost: '1 Strike Dice' }),
        ).toBe('gathering');
        expect(
            classifyDiscordSheetAbility({
                name: 'Efficient Strike',
                description: 'Make a gathering check and apply it to NP.',
            }),
        ).toBe('gathering');
    });

    it('routes Crafting Dice / Crafting Points / craft text to crafting', () => {
        expect(
            classifyDiscordSheetAbility({ name: 'Basic Craft', cost: '1 Crafting Dice' }),
        ).toBe('crafting');
        expect(
            classifyDiscordSheetAbility({
                name: 'Alchemist Core Crafting',
                description: 'Efficient Dilution Cost: 10 Crafting Points.',
            }),
        ).toBe('crafting');
    });

    it('leaves combat/spell/passive abilities unclassified', () => {
        expect(
            classifyDiscordSheetAbility({ name: 'Arcane Blast', cost: '3 MP 1 AP' }),
        ).toBeNull();
        expect(classifyDiscordSheetAbility({ name: "Acolyte's Journey" })).toBeNull();
    });

    it('gathering wins when both vocabularies appear (session abilities name both)', () => {
        expect(
            classifyDiscordSheetAbility({
                name: 'Novice Gathering',
                description: '1 Strike Dice. Crafting skill is not added.',
            }),
        ).toBe('gathering');
    });
});

describe('abilities tab', () => {
    it('groups unlocked non-crafting abilities by source with costs', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'abilities' }, ABILITIES);
        const acolyte = fieldByName(payload, '✨ Acolyte');
        expect(acolyte.value).toContain("Acolyte's Journey");
        expect(acolyte.value).toContain('Arcane Blast');
        expect(acolyte.value).toContain('3 MP 1 AP');
        expect(acolyte.value).toContain('Heavy attack dealing Arcane damage.');
        const alchemist = fieldByName(payload, '✨ Alchemist');
        expect(alchemist.value).toContain('Throw Potion');
        expect(alchemist.value).toContain('1 MP');
        // Crafting/gathering abilities route to the crafting tab, not here.
        expect(acolyte.value).not.toContain('Basic Craft');
        expect(fieldsOf(payload).find((f) => f.name.includes('Basic Strike'))).toBeUndefined();
    });

    it('marks the ultimate ability with ★', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'abilities' }, ABILITIES);
        expect(fieldByName(payload, '✨ Acolyte').value).toContain(
            'Secret Art: Entropic Magic Pulse [2 MP] ★',
        );
    });

    it('says so when the character has no unlocked abilities', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'abilities' }, []);
        expect(fieldsOf(payload)).toHaveLength(1);
        expect(fieldByName(payload, '✨ Abilities').value).toContain(
            'No abilities unlocked yet.',
        );
    });

    it('collapses a fat source group to a count line and clamps the field', () => {
        const fat: DiscordSheetAbility[] = Array.from({ length: 12 }, (_, i) => ({
            name: `Ability ${i} ${'A'.repeat(40)}`,
            source: 'Fighter',
            kind: 'step',
            cost: '1 MP',
            description: `${'D'.repeat(120)} tail`,
        }));
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'abilities' }, fat);
        const field = fieldByName(payload, '✨ Fighter');
        expect(field.value).toContain('(+4 more)');
        expect(field.value.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldValue);
    });

    it('mirrors the abilities into structured data', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'abilities' }, ABILITIES);
        expect(payload.data.abilities).toHaveLength(ABILITIES.length);
        expect(
            payload.data.abilities.find((a) => a.name === 'Arcane Blast'),
        ).toMatchObject({ name: 'Arcane Blast', source: 'Acolyte', ultimate: false });
        expect(
            payload.data.abilities.find((a) => a.name === 'Secret Art: Entropic Magic Pulse'),
        ).toMatchObject({ ultimate: true });
    });
});

describe('crafting tab', () => {
    it('splits crafting and gathering abilities into separate fields', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'crafting' }, ABILITIES);
        const crafting = fieldStartingWith(payload, '⚒️ Crafting');
        expect(crafting.value).toContain('Basic Craft');
        expect(crafting.value).toContain('1 Crafting Dice');
        expect(crafting.value).toContain('Add a crafting check to the item.');
        const gathering = fieldStartingWith(payload, '⛏️ Gathering');
        expect(gathering.value).toContain('Basic Strike');
        expect(gathering.value).toContain('1 Strike Dice');
    });

    it('shows the source class on each entry', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'crafting' }, ABILITIES);
        expect(fieldStartingWith(payload, '⚒️ Crafting').value).toContain('Alchemist');
        expect(fieldStartingWith(payload, '⛏️ Gathering').value).toContain('Miner');
    });

    it('says so when the character has no crafting or gathering abilities', () => {
        const payload = build(
            CHARACTER,
            DERIVED,
            CLASS_PROGRESS,
            { view: 'crafting' },
            [{ name: 'Arcane Blast', source: 'Acolyte', kind: 'spell' }],
        );
        expect(fieldByName(payload, '⚒️ Crafting').value).toContain(
            'No crafting or gathering abilities yet.',
        );
        expect(fieldsOf(payload)).toHaveLength(1);
    });

    it('clamps a fat crafting group', () => {
        const fat: DiscordSheetAbility[] = Array.from({ length: 15 }, (_, i) => ({
            name: `Core Crafting ${i} ${'C'.repeat(40)}`,
            source: 'Blacksmith',
            kind: 'crafting',
            description: `${'E'.repeat(160)} tail`,
        }));
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'crafting' }, fat);
        const field = fieldStartingWith(payload, '⚒️ Crafting');
        expect(field.value).toContain('(+7 more)');
        expect(field.value.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldValue);
    });
});

// ============================================================================
// COMPONENTS — select menu + button row
// ============================================================================

describe('components — select menu + button row', () => {
    it('row 1 is a 9-option select menu bound to the current state', () => {
        const payload = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'gear' });
        const select = selectMenuOf(payload);
        expect(select.custom_id).toBe(encodeSheetCustomId(CHAR_ID, 'gear', false));
        expect(select.options).toHaveLength(9);
        expect(select.options.map((o) => o.value)).toEqual([...DISCORD_SHEET_VIEWS]);
        expect(
            select.options.filter((o) => o.default).map((o) => o.value),
        ).toEqual(['gear']);
        expect(select.min_values).toBe(1);
        expect(select.max_values).toBe(1);
        for (const option of select.options) {
            expect(option.label.length).toBeLessThanOrEqual(
                DISCORD_LIMITS.selectOptionLabel,
            );
            expect((option.description ?? '').length).toBeLessThanOrEqual(
                DISCORD_LIMITS.selectOptionDescription,
            );
        }
    });

    it('every non-combat, non-skills tab gets Refresh + Combat', () => {
        const views: DiscordSheetView[] = [
            'overview',
            'classes',
            'abilities',
            'crafting',
            'gear',
            'injuries',
            'bio',
        ];
        for (const view of views) {
            const p = build(CHARACTER, DERIVED, CLASS_PROGRESS, { view });
            const buttons = buttonsOf(p);
            expect(buttons, `${view}: two buttons`).toHaveLength(2);
            expect(buttons[0].label).toBe('Refresh');
            expect(buttons[0].custom_id).toBe(
                `${encodeSheetCustomId(CHAR_ID, view, false)}:refresh`,
            );
            expect(parseSheetCustomId(buttons[0].custom_id)).toEqual({
                characterId: CHAR_ID,
                view,
                showAll: false,
            });
            // Discord rejects duplicate custom_ids in the same message (error 50035).
            const allIds = p.components.flatMap((row) =>
                row.components.map((c) => c.custom_id),
            );
            expect(new Set(allIds).size).toBe(allIds.length);
            expect(buttons[1].label).toBe('Combat');
            expect(buttons[1].custom_id).toBe(
                encodeSheetCustomId(CHAR_ID, 'combat', false),
            );
        }
    });

    it('the combat tab gets Refresh only', () => {
        const buttons = buttonsOf(
            build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'combat' }),
        );
        expect(buttons).toHaveLength(1);
        expect(buttons[0].label).toBe('Refresh');
    });

    it('the skills tab toggles Show All Skills / Trained Only', () => {
        const off = buttonsOf(
            build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills' }),
        );
        expect(off.map((b) => b.label)).toEqual(['Refresh', 'Show All Skills']);
        expect(off[1].custom_id).toBe(encodeSheetCustomId(CHAR_ID, 'skills', true));
        const on = buttonsOf(
            build(CHARACTER, DERIVED, CLASS_PROGRESS, { view: 'skills', showAll: true }),
        );
        expect(on.map((b) => b.label)).toEqual(['Refresh', 'Trained Only']);
        expect(on[1].custom_id).toBe(encodeSheetCustomId(CHAR_ID, 'skills', false));
    });

    it('has NO Private Copy button on any tab', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const json = JSON.stringify(
                build(CHARACTER, DERIVED, CLASS_PROGRESS, { view }).components,
            );
            expect(json, `${view}: no private`).not.toMatch(/private/i);
            expect(json, `${view}: no copy`).not.toMatch(/copy/i);
        }
    });
});

// ============================================================================
// DISCORD LIMITS UNDER FAT FIXTURES
// ============================================================================

describe('Discord length limits', () => {
    const fatCharacter: DiscordSheetCharacter = {
        id: CHAR_ID,
        name: 'N'.repeat(300),
        primaryRace: 'Human',
        ancestry: 'bearfolk',
        hp: 30,
        maxHp: 40,
        spiritCore: 9999,
        exp: 9999,
        clim: 9999,
        creationBreakthroughExp: 300,
        background: 'B'.repeat(5000),
        alignment: 'A'.repeat(300),
        languages: Array.from({ length: 30 }, (_, i) => `language_number_${i}`),
        injuries: Array.from({ length: 30 }, (_, i) => ({
            name: `Injury ${i} ${'I'.repeat(40)}`,
            effect: `${'E'.repeat(100)} tail`,
        })),
        gear: Array.from({ length: 60 }, (_, i) => ({
            name: `Gear item ${i} ${'G'.repeat(40)}`,
            quantity: 9,
        })),
        skills: { athletics: 15, alchemist: 10 },
    };
    const fatClasses: DiscordSheetClassProgress[] = Array.from(
        { length: 40 },
        (_, i) => ({
            classId: 'fighter',
            tier: (i % 3) + 1,
            internalLevel: i % 8,
        }),
    );
    // Fat ability groups: 30 per source (cap 8 → count lines), fat names,
    // fat costs and descriptions; ~half route to the crafting tab.
    const fatAbilities: DiscordSheetAbility[] = Array.from({ length: 60 }, (_, i) => ({
        name: `Ability ${i} ${'F'.repeat(60)}`,
        source: i % 2 === 0 ? 'Acolyte' : 'Alchemist',
        kind: i % 3 === 0 ? 'crafting' : i % 3 === 1 ? 'gathering' : 'step',
        cost: `${'C'.repeat(40)} MP`,
        description: `${'D'.repeat(200)} tail`,
        ultimate: i % 7 === 0,
    }));

    it('clamps title, description, every field, the field count and the embed total', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const payload = build(fatCharacter, DERIVED, fatClasses, { view }, fatAbilities);
            const embed = payload.embeds[0];
            expect(embed.title!.length).toBeLessThanOrEqual(DISCORD_LIMITS.embedTitle);
            expect(embed.description!.length).toBeLessThanOrEqual(
                DISCORD_LIMITS.embedDescription,
            );
            expect((embed.fields ?? []).length).toBeLessThanOrEqual(
                DISCORD_LIMITS.embedFields,
            );
            for (const field of embed.fields ?? []) {
                expect(field.name.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldName);
                expect(field.value.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldValue);
            }
            const total =
                (embed.title?.length ?? 0) +
                (embed.description?.length ?? 0) +
                (embed.fields ?? []).reduce(
                    (sum, f) => sum + f.name.length + f.value.length,
                    0,
                ) +
                (embed.footer?.text.length ?? 0);
            expect(total).toBeLessThanOrEqual(DISCORD_LIMITS.embedTotalChars);
        }
    });

    it('fat class tracks clamp into one field instead of exploding', () => {
        const payload = build(fatCharacter, DERIVED, fatClasses, { view: 'classes' });
        expect(payload.embeds[0].fields).toHaveLength(1);
        expect(payload.embeds[0].fields![0].value.length).toBeLessThanOrEqual(
            DISCORD_LIMITS.fieldValue,
        );
    });
});

// ============================================================================
// PURITY
// ============================================================================

describe('purity', () => {
    it('is deterministic: the same inputs build the same payload', () => {
        expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
    });

    it('does not mutate its inputs', () => {
        const character = JSON.parse(JSON.stringify(CHARACTER));
        const classProgress = JSON.parse(JSON.stringify(CLASS_PROGRESS));
        const abilities = JSON.parse(JSON.stringify(ABILITIES));
        build(character, DERIVED, classProgress, { view: 'skills', showAll: true }, abilities);
        expect(character).toEqual(CHARACTER);
        expect(classProgress).toEqual(CLASS_PROGRESS);
        expect(abilities).toEqual(ABILITIES);
    });
});
