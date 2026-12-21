/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * character-discord — the Discord player-facing surface + the portable
 * character wire format, end to end:
 *
 *   1. The 9-tab discord_sheet — all 9 approved tabs in select-menu order,
 *      NO Private Copy button, colon-tolerant
 *      `lyrian_sheet:<id>:<view>:<0|1>` customId round-trip + the 100-char
 *      bound, gear zone grouping + burden/Clim totals, the
 *      ownerDiscordId/ownerDiscordName footer, and the handler-level
 *      build for every tab.
 *   2. Portable export_character / import_character — DB#1 → DB#2 full
 *      parity (row, derived stats, class tracks, breakthroughs, inventory,
 *      all 9 sheet tabs), owner fields preserved, new_id vs error
 *      collision handling, and unit-of-work rollback safety.
 *
 * Change control: banner above, tests/contracts/README.md, CODEOWNERS,
 * `npm run test:contract`. The unit test files keep the edge coverage.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */
import { closeDb, getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import {
    buildDiscordSheetPayload,
    encodeSheetCustomId,
    parseSheetCustomId,
    DISCORD_SHEET_VIEWS,
    DISCORD_SHEET_DEFAULT_VIEW,
    DISCORD_LIMITS,
    type DiscordSheetCharacter,
    type DiscordSheetClassProgress,
    type DiscordSheetDerivedStats,
    type DiscordSheetPayload,
} from '../../src/server/utils/discord-sheet.js';
import {
    handleCharacterManage,
    PortableCharacterSnapshotSchema,
} from '../../src/server/consolidated/character-manage.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import { withErrorFlag } from '../../src/utils/tool-response.js';

// ── helpers ────────────────────────────────────────────────────────────────

/** Extract embedded JSON from a formatted MCP response (bare JSON too). */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

const ctx = { sessionId: 'character-discord-contract' };

async function charCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleCharacterManage(args, ctx)).content[0].text);
}

/** Breakthrough rows without the autoincrement id, in a stable order. */
function normalizeBreakthroughs(
    rows: Array<{ breakthroughId: string; rank: number; expSpent: number; fromCreationPool: boolean }>,
): Array<{ breakthroughId: string; rank: number; expSpent: number; fromCreationPool: boolean }> {
    return rows
        .map(({ breakthroughId, rank, expSpent, fromCreationPool }) =>
            ({ breakthroughId, rank, expSpent, fromCreationPool }))
        .sort((a, b) => a.breakthroughId.localeCompare(b.breakthroughId) || a.rank - b.rank);
}

afterAll(() => {
    closeDb();
});

// ============================================================================
// 1 · THE 9-TAB DISCORD CHARACTER SHEET
// ============================================================================

describe('the 9-tab Discord character sheet', () => {
    const CHAR_ID = 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b';

    const SHEET_CHARACTER: DiscordSheetCharacter = {
        id: CHAR_ID,
        name: 'Contract Hero',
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
        ],
        skills: { athletics: 2, riding: 0, stealth: 3 },
        languages: ['common'],
        background: 'Soldier',
        alignment: 'lawful_good',
        gear: [
            { name: 'Iron Shortsword', quantity: 1, equipped: true, slot: 'mainhand', burden: 1, value: 150 },
            { name: 'Rations', quantity: 3, burden: 1, value: 5 },
            { name: 'Healing Salve', quantity: 2, storageZone: 'pack', burden: 1, value: 25 },
        ],
    };

    const SHEET_DERIVED: DiscordSheetDerivedStats = {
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

    const SHEET_CLASSES: DiscordSheetClassProgress[] = [
        { classId: 'fighter', tier: 2, internalLevel: 2, expSpent: 200 },
        { classId: 'acolyte', tier: 1, internalLevel: 7, isMastered: true, expSpent: 700 },
    ];

    type DiscordSheetViewLike = (typeof DISCORD_SHEET_VIEWS)[number];

    function buildSheet(
        character: DiscordSheetCharacter = SHEET_CHARACTER,
        derived: DiscordSheetDerivedStats = SHEET_DERIVED,
        classProgress: DiscordSheetClassProgress[] = SHEET_CLASSES,
        options: { view?: DiscordSheetViewLike } = {},
    ): DiscordSheetPayload {
        return buildDiscordSheetPayload(character, derived, classProgress, options, []);
    }

    function fieldOf(payload: DiscordSheetPayload, namePart: string) {
        const field = (payload.embeds[0].fields ?? []).find((f) => f.name.includes(namePart));
        expect(field, `field containing "${namePart}" present`).toBeDefined();
        return field!;
    }

    it('exposes exactly the 9 approved tabs in select-menu order; overview is the default', () => {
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
        // The canonical tab SET, independent of order.
        expect([...DISCORD_SHEET_VIEWS].sort()).toEqual([
            'abilities', 'bio', 'classes', 'combat', 'crafting', 'gear', 'injuries', 'overview', 'skills',
        ]);
        expect(DISCORD_SHEET_DEFAULT_VIEW).toBe('overview');
        expect(buildSheet().data.view).toBe('overview');
    });

    it('customId: lyrian_sheet:<id>:<view>:<0|1> round-trips, is colon-tolerant, and honors the 100-char bound', () => {
        expect(DISCORD_LIMITS.customId).toBe(100);
        for (const view of DISCORD_SHEET_VIEWS) {
            for (const showAll of [false, true]) {
                const encoded = encodeSheetCustomId(CHAR_ID, view, showAll);
                expect(parseSheetCustomId(encoded)).toEqual({ characterId: CHAR_ID, view, showAll });
            }
        }
        // Colon-bearing character ids round-trip (tail-based view/flag parse
        // — mirrors the TomoriBot consumer).
        expect(parseSheetCustomId('lyrian_sheet:char:kira:uuid-42:bio:1')).toEqual({
            characterId: 'char:kira:uuid-42',
            view: 'bio',
            showAll: true,
        });
        // 100-char bound: the worst view ('abilities', 9 chars) leaves
        // exactly 75 chars for the character id.
        expect(encodeSheetCustomId('a'.repeat(75), 'abilities', false).length).toBe(100);
        expect(() => encodeSheetCustomId('a'.repeat(76), 'abilities', false)).toThrow(RangeError);
        // Malformed shapes parse to null.
        expect(parseSheetCustomId('lyrian_sheet:x:bogus:0')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:overview:2')).toBeNull();
        expect(parseSheetCustomId('lyrian_sheet:x:overview')).toBeNull();
    });

    it('carries NO Private Copy button on any tab', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const json = JSON.stringify(buildSheet(SHEET_CHARACTER, SHEET_DERIVED, SHEET_CLASSES, { view }).components);
            expect(json, `${view}: no private`).not.toMatch(/private/i);
            expect(json, `${view}: no copy`).not.toMatch(/copy/i);
        }
    });

    it('gear tab groups storage zones with burden subtotals and the Clim total', () => {
        const payload = buildSheet(SHEET_CHARACTER, SHEET_DERIVED, SHEET_CLASSES, { view: 'gear' });
        const loadout = fieldOf(payload, 'Combat Loadout');
        expect(loadout.name).toContain('(2)');
        // Equipped first; the carried order is preserved otherwise.
        expect(loadout.value.indexOf('Iron Shortsword')).toBeLessThan(loadout.value.indexOf('Rations'));
        expect(loadout.value).toContain('Iron Shortsword [mainhand] B1');
        expect(loadout.value).toContain('Rations x3 B1');
        expect(loadout.value).toContain('Combat Burden: 4');
        const backpack = fieldOf(payload, 'Backpack');
        expect(backpack.value).toContain('Healing Salve x2 B1');
        expect(backpack.value).toContain('Burden: 2');
        const totals = fieldOf(payload, 'Totals');
        expect(totals.value).toContain('Combat Burden: 4 / 10');
        expect(totals.value).toContain('Total Burden: 6');
        expect(totals.value).toContain('Inventory Clim Value: 215');
        expect(payload.data.gearTotals).toMatchObject({
            combatBurden: 4,
            totalBurden: 6,
            climValue: 215,
            burdenLimit: 10,
        });
    });

    it('tags the embed footer with ownerDiscordName / ownerDiscordId', () => {
        const byName = buildSheet({ ...SHEET_CHARACTER, ownerDiscordName: 'Canin' });
        expect(byName.embeds[0].footer?.text).toContain('Player: @Canin');
        const byId = buildSheet({ ...SHEET_CHARACTER, ownerDiscordId: '149123456789012345' });
        expect(byId.embeds[0].footer?.text).toContain('Player: @149123456789012345');
        const plain = buildSheet(SHEET_CHARACTER);
        expect(plain.embeds[0].footer?.text).toBe('Lyrian Chronicles v0.13.3 · character sheet');
    });

    it('handler end-to-end: every tab builds from a persisted character with the owner footer', async () => {
        closeDb();
        getDb(':memory:');
        const created = await charCall({
            action: 'create',
            name: 'Contract Sheet Hero',
            primaryRace: 'chimera',
            mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
            subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
            ownerDiscordId: '149123456789012345',
            ownerDiscordName: 'Canin',
        });
        expect(created.success).toBe(true);
        const id = created.id as string;
        for (const view of DISCORD_SHEET_VIEWS) {
            const res = await charCall({ action: 'discord_sheet', characterId: id, view });
            expect(res.success, `${view}: success`).toBe(true);
            expect(res.view, `${view}: echoed view`).toBe(view);
            const sheet = res.discordSheet as DiscordSheetPayload;
            expect(sheet.data.view, `${view}: payload view`).toBe(view);
            expect(sheet.embeds[0].footer?.text, `${view}: owner footer`).toContain('Player: @Canin');
            // The select menu is bound to the current character + state.
            const row = sheet.components[0];
            const select = row.components[0] as { type: number; custom_id: string; options: unknown[] };
            expect(select.type).toBe(3);
            expect(select.options).toHaveLength(9);
            expect(select.custom_id).toBe(encodeSheetCustomId(id, view, false));
        }
    });
});

// ============================================================================
// 2 · PORTABLE export_character / import_character
// ============================================================================

describe('portable export_character / import_character', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    /**
     * A populated Lyrian character with owner tracking: post-creation row
     * state, a class track with a recorded step choice, a breakthrough
     * record, and gear across zones (equipped weapon + airship-stored
     * material stack — the 1000-unit cap path).
     */
    async function seedPortableCharacter(): Promise<string> {
        const created = await charCall({
            action: 'create',
            name: 'Portable Hero',
            primaryRace: 'chimera',
            mainStats: { power: 4, focus: 3, agility: 5, toughness: 4 },
            subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
            skills: { athletics: 2 },
            ownerDiscordId: '149123456789012345',
            ownerDiscordName: 'Canin',
        });
        expect(created.success).toBe(true);
        const id = created.id as string;

        await charCall({
            action: 'update',
            characterId: id,
            hp: 17,
            maxHp: 33,
            mana: 5,
            maxMana: 9,
            spiritCore: 1200,
            exp: 400,
        });

        const db = getDb();
        const classRepo = new ClassProgressionRepo(db);
        classRepo.unlockClass({ characterId: id, classId: 'alchemist', tier: 1 });
        classRepo.advanceClassStep(id, 'alchemist', 1, 100);
        classRepo.advanceClassStep(id, 'alchemist', 2, 100, {
            step: 2, kind: 'skills', text: '+5 skill points', choice: { alchemist: 5 },
        });
        classRepo.recordBreakthrough({ characterId: id, breakthroughId: 'racial-flight', expSpent: 200 });

        const itemRepo = new ItemRepository(db);
        const inv = new InventoryRepository(db);
        const now = new Date().toISOString();
        itemRepo.create({ id: 'item-contract-sword', name: 'Iron Shortsword', type: 'weapon', weight: 2, value: 10, createdAt: now, updatedAt: now });
        inv.addItem(id, 'item-contract-sword', 1);
        inv.equipItem(id, 'item-contract-sword', 'mainhand');
        itemRepo.create({ id: 'item-contract-rations', name: 'Trail Rations', type: 'consumable', weight: 2, value: 30, properties: { subType: 'Food', burden: 2, isMaterial: true, materialType: 'Food' }, createdAt: now, updatedAt: now });
        inv.addItem(id, 'item-contract-rations', 3);
        inv.setStorageZone(id, 'item-contract-rations', 'airship');
        return id;
    }

    it('exports a versioned snapshot that re-parses through its own contract', async () => {
        const id = await seedPortableCharacter();
        const exported = await charCall({ action: 'export_character', characterId: id });
        expect(exported.success).toBe(true);
        expect(exported.version).toBe(1);
        expect(exported.snapshot.version).toBe(1);
        // The export self-check: the snapshot re-parses through its own
        // contract and survives JSON serialization untouched.
        expect(PortableCharacterSnapshotSchema.parse(exported.snapshot)).toEqual(exported.snapshot);
        expect(JSON.parse(JSON.stringify(exported.snapshot))).toEqual(exported.snapshot);
    });

    it('DB#1 -> DB#2: import reproduces the character with full parity', async () => {
        const id = await seedPortableCharacter();
        const exported = await charCall({ action: 'export_character', characterId: id });
        const snapshot = exported.snapshot;

        // Baselines on database #1.
        const row1 = new CharacterRepository(getDb()).findById(id);
        const derived1 = (await charCall({ action: 'get', characterId: id })).derivedStats;
        const classRepo1 = new ClassProgressionRepo(getDb());
        const classes1 = classRepo1.getClasses(id);
        const breakthroughs1 = normalizeBreakthroughs(classRepo1.getBreakthroughs(id));
        const inv1 = new InventoryRepository(getDb()).getInventoryWithDetails(id);
        const sheets1: Record<string, unknown> = {};
        for (const view of DISCORD_SHEET_VIEWS) {
            sheets1[view] = (await charCall({ action: 'discord_sheet', characterId: id, view })).discordSheet;
        }

        // Fresh empty database #2.
        closeDb();
        getDb(':memory:');

        const imported = await charCall({ action: 'import_character', snapshot });
        expect(imported.success).toBe(true);
        expect(imported.characterId).toBe(id); // no collision in a fresh database
        expect(imported.importedCounts).toEqual({ classes: 1, breakthroughs: 1, items: 2 });

        // Full parity on database #2 — row, derived stats, class tracks,
        // breakthroughs, inventory, and all 9 sheet tabs.
        const charRepo2 = new CharacterRepository(getDb());
        expect(charRepo2.findById(id)).toEqual(row1);
        // Owner tracking rides the snapshot verbatim.
        expect(charRepo2.findById(id)?.ownerDiscordId).toBe('149123456789012345');
        expect(charRepo2.findById(id)?.ownerDiscordName).toBe('Canin');
        expect((await charCall({ action: 'get', characterId: id })).derivedStats).toEqual(derived1);
        expect(new ClassProgressionRepo(getDb()).getClasses(id)).toEqual(classes1);
        expect(normalizeBreakthroughs(new ClassProgressionRepo(getDb()).getBreakthroughs(id)))
            .toEqual(breakthroughs1);
        expect(new InventoryRepository(getDb()).getInventoryWithDetails(id)).toEqual(inv1);
        for (const view of DISCORD_SHEET_VIEWS) {
            expect((await charCall({ action: 'discord_sheet', characterId: id, view })).discordSheet)
                .toEqual(sheets1[view]);
        }
    });

    it('collision: new_id (default) mints a fresh id and keeps both; conflictPolicy error writes nothing', async () => {
        const id = await seedPortableCharacter();
        const exported = await charCall({ action: 'export_character', characterId: id });

        // Default policy: fresh id, both characters present.
        const copy = await charCall({ action: 'import_character', snapshot: exported.snapshot });
        expect(copy.success).toBe(true);
        expect(copy.characterId).not.toBe(id);
        const charRepo = new CharacterRepository(getDb());
        expect(charRepo.findById(copy.characterId)?.name).toBe('Portable Hero');
        expect(charRepo.findAll()).toHaveLength(2);

        // Error policy: fails loudly, writes nothing.
        const err = await charCall({
            action: 'import_character',
            snapshot: exported.snapshot,
            conflictPolicy: 'error',
        });
        expect(err.error).toBe(true);
        expect(err.message).toMatch(/already exists/i);
        expect(charRepo.findAll()).toHaveLength(2);
    });

    it('rollback safety: a poisoned import rolls the whole unit of work back', async () => {
        const id = await seedPortableCharacter();
        const exported = await charCall({ action: 'export_character', characterId: id });

        // Import into a fresh database: the snapshot id is free, so the
        // poisoned import writes the character row first and fails later.
        closeDb();
        getDb(':memory:');

        // Poison: a material stack past the 1000-unit cap fails inside the
        // import after the character row and inventory links were written.
        const poisoned = {
            ...exported.snapshot,
            inventory: exported.snapshot.inventory.map((entry: any) =>
                entry.item.name === 'Trail Rations' ? { ...entry, quantity: 1500 } : entry),
        };
        const result = await atomic(async () =>
            withErrorFlag(await handleCharacterManage({ action: 'import_character', snapshot: poisoned }, ctx)),
        );
        expect(result.isError).toBe(true);

        const db = getDb();
        expect(new CharacterRepository(db).findById(id)).toBeNull();
        expect(new ClassProgressionRepo(db).getClasses(id)).toEqual([]);
        expect(new InventoryRepository(db).getInventoryWithDetails(id).items).toEqual([]);
    });
});