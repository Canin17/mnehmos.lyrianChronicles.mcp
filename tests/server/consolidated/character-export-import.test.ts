import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { getDb, closeDb } from '../../../src/storage/index.js';
import {
    handleCharacterManage,
    PortableCharacterSnapshotSchema,
} from '../../../src/server/consolidated/character-manage.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../../src/storage/repos/class-progression.repo.js';
import { ItemRepository } from '../../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../../src/storage/repos/inventory.repo.js';
import { DISCORD_SHEET_VIEWS } from '../../../src/server/utils/discord-sheet.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { withErrorFlag } from '../../../src/utils/tool-response.js';

/**
 * Portable character export/import (character_manage export_character /
 * import_character): a versioned JSON snapshot carries a character between
 * campaign databases — persisted row + class tracks + breakthrough records +
 * inventory links with their item definitions — with full parity on the
 * target side (row, derived stats, Discord sheet, class tracks,
 * breakthroughs, inventory), new_id/error collision handling, newName
 * overrides, malformed-snapshot rejection and unit-of-work rollback.
 */

const BASE_MAIN = { power: 4, focus: 3, agility: 5, toughness: 4 };
const BASE_SUB = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };
const ctx = { sessionId: 'export-import-test', worldId: '' };

/** Extract embedded JSON from ASCII-formatted response. */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
    }
    return JSON.parse(text);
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

/** Class track rows without the characterId (the only field that differs
 *  between the source and an imported copy). */
function normalizeClasses<T extends { characterId: string }>(rows: T[]): Array<Omit<T, 'characterId'>> {
    return rows.map(({ characterId: _characterId, ...rest }) => rest);
}

describe('character_manage portable export/import', () => {
    let db: ReturnType<typeof getDb>;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
    });

    async function exportSnapshot(characterId: string): Promise<any> {
        return extractJson(
            (await handleCharacterManage({ action: 'export_character', characterId }, ctx)).content[0].text,
        );
    }

    async function getCharacter(characterId: string): Promise<any> {
        return extractJson(
            (await handleCharacterManage({ action: 'get', characterId }, ctx)).content[0].text,
        );
    }

    async function discordSheet(characterId: string, view: string): Promise<any> {
        return extractJson(
            (await handleCharacterManage({ action: 'discord_sheet', characterId, view }, ctx)).content[0].text,
        );
    }

    /**
     * A populated Lyrian character: stats/skills/expertise/spellbook,
     * post-creation row state (HP/Mana, Spirit Core/EXP/stored EXP, Skybound,
     * IP/EP, starvation/astra/burden, masteries, injuries, a condition), a
     * Mastered alchemist track with recorded step choices, stacked
     * breakthrough ranks (incl. a creation-pool purchase), and equipped +
     * packed + airship-stored gear.
     */
    async function seedRichCharacter(name = 'Portable Hero'): Promise<{ id: string; created: any }> {
        const created = extractJson((await handleCharacterManage({
            action: 'create',
            name,
            primaryRace: 'chimera',
            mainStats: BASE_MAIN,
            subStats: BASE_SUB,
            skills: { athletics: 2, perception: 3 },
            expertises: [{ skill: 'survival', topic: 'forests', points: 1 }],
            knownSpells: ['Detect Magic'],
            background: 'Soldier of Fort Caen',
            alignment: 'neutral',
            ownerDiscordId: '149123456789012345',
            ownerDiscordName: 'Canin',
        }, ctx)).content[0].text);
        expect(created.success).toBe(true);
        const id = created.id as string;

        await handleCharacterManage({
            action: 'update',
            characterId: id,
            hp: 17, maxHp: 33, mana: 5, maxMana: 9, tempHp: 3,
            spiritCore: 1200, exp: 400, storedExp: 250, skyboundCompleted: true,
            interludePoints: 2, errandPoints: 1,
            starvationLevel: 1, astraCorruptionLevel: 3, burdenLimit: 12,
            elementalMasteries: ['fire'],
            injuries: [
                { id: randomUUID(), type: 'muscle', name: 'Pulled Muscle', effect: '-2 RP' },
                { id: randomUUID(), type: 'head', name: 'Concussion', effect: '-1 AP' },
            ],
            conditions: [{ name: 'Weakened', duration: 2, source: 'seed' }],
        }, ctx);

        // Class track: Alchemist to Mastered with recorded step choices.
        const classRepo = new ClassProgressionRepo(db);
        classRepo.unlockClass({ characterId: id, classId: 'alchemist', tier: 1 });
        classRepo.advanceClassStep(id, 'alchemist', 1, 100);
        classRepo.advanceClassStep(id, 'alchemist', 2, 100, { step: 2, kind: 'skills', text: '+5 skill points', choice: { alchemist: 5 } });
        classRepo.advanceClassStep(id, 'alchemist', 3, 100);
        classRepo.advanceClassStep(id, 'alchemist', 4, 50, { step: 4, kind: 'heart', text: '+1 sub stat', choice: 'fitness' });
        classRepo.advanceClassStep(id, 'alchemist', 5, 100);
        classRepo.advanceClassStep(id, 'alchemist', 6, 100, { step: 6, kind: 'soul', text: '+1 main stat', choice: 'power' });
        classRepo.advanceClassStep(id, 'alchemist', 7, 100);

        // Breakthrough records: one unique + one repeatable (stacked ranks),
        // one bought from the creation pool.
        classRepo.recordBreakthrough({ characterId: id, breakthroughId: 'racial-flight', expSpent: 200 });
        classRepo.recordBreakthrough({ characterId: id, breakthroughId: 'primary-stat-training', expSpent: 100 });
        classRepo.recordBreakthrough({ characterId: id, breakthroughId: 'primary-stat-training', expSpent: 200 });
        classRepo.recordBreakthrough({ characterId: id, breakthroughId: 'racial-flight', expSpent: 0, fromCreationPool: true });

        // Gear: equipped weapon (combat zone), packed kit, airship-stored
        // material stack (the 1000-unit cap path).
        const itemRepo = new ItemRepository(db);
        const inv = new InventoryRepository(db);
        const now = new Date().toISOString();
        itemRepo.create({ id: 'item-export-sword', name: 'Iron Shortsword', type: 'weapon', weight: 2, value: 10, createdAt: now, updatedAt: now });
        inv.addItem(id, 'item-export-sword', 1);
        inv.equipItem(id, 'item-export-sword', 'mainhand');
        itemRepo.create({ id: 'item-export-kit', name: 'Adventurer Kit', type: 'misc', weight: 3, value: 100, properties: { subType: 'Kit', burden: 1 }, createdAt: now, updatedAt: now });
        inv.addItem(id, 'item-export-kit', 1);
        inv.setStorageZone(id, 'item-export-kit', 'pack');
        itemRepo.create({ id: 'item-export-rations', name: 'Trail Rations', type: 'consumable', weight: 2, value: 30, properties: { subType: 'Food', burden: 2, isMaterial: true, materialType: 'Food' }, createdAt: now, updatedAt: now });
        inv.addItem(id, 'item-export-rations', 3);
        inv.setStorageZone(id, 'item-export-rations', 'airship');

        return { id, created };
    }

    it('exports a populated Lyrian character as a versioned snapshot', async () => {
        const { id, created } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);

        expect(exported.success).toBe(true);
        expect(exported.version).toBe(1);
        expect(exported.characterId).toBe(id);
        expect(exported.name).toBe('Portable Hero');

        const snapshot = exported.snapshot;
        expect(snapshot.version).toBe(1);
        // The export self-check: the snapshot re-parses through its own
        // contract, and it survives JSON serialization untouched.
        expect(PortableCharacterSnapshotSchema.parse(snapshot)).toEqual(snapshot);
        expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);

        // Core character row.
        expect(snapshot.character.id).toBe(id);
        expect(snapshot.character.name).toBe('Portable Hero');
        // Racial bonuses apply on top of the canon arrays (Chimera:
        // Toughness +1 / Awareness +1) — the snapshot carries the persisted,
        // post-bonus stats exactly as the create response returned them.
        expect(snapshot.character.mainStats).toEqual(created.mainStats);
        expect(snapshot.character.subStats).toEqual(created.subStats);
        expect(snapshot.character.primaryRace).toBe('chimera');
        expect(snapshot.character.hp).toBe(17);
        expect(snapshot.character.maxHp).toBe(33);
        expect(snapshot.character.mana).toBe(5);
        expect(snapshot.character.maxMana).toBe(9);
        expect(snapshot.character.tempHp).toBe(3);
        expect(snapshot.character.spiritCore).toBe(1200);
        expect(snapshot.character.exp).toBe(400);
        expect(snapshot.character.storedExp).toBe(250);
        expect(snapshot.character.skyboundCompleted).toBe(true);
        expect(snapshot.character.interludePoints).toBe(2);
        expect(snapshot.character.errandPoints).toBe(1);
        expect(snapshot.character.clim).toBe(3000);
        expect(snapshot.character.skills).toEqual({ athletics: 2, perception: 3 });
        expect(snapshot.character.expertises).toEqual([{ skill: 'survival', topic: 'forests', points: 1 }]);
        expect(snapshot.character.knownSpells).toEqual(['Detect Magic']);
        expect(snapshot.character.injuries).toHaveLength(2);
        expect(snapshot.character.background).toBe('Soldier of Fort Caen');
        expect(snapshot.character.alignment).toBe('neutral');
        expect(snapshot.character.ownerDiscordId).toBe('149123456789012345');
        expect(snapshot.character.ownerDiscordName).toBe('Canin');
        expect(snapshot.character.elementalMasteries).toEqual(['fire']);
        expect(snapshot.character.starvationLevel).toBe(1);
        expect(snapshot.character.astraCorruptionLevel).toBe(3);
        expect(snapshot.character.burdenLimit).toBe(12);

        // Class track: Mastered alchemist with the three recorded picks.
        expect(snapshot.classProgress).toHaveLength(1);
        expect(snapshot.classProgress[0]).toMatchObject({
            classId: 'alchemist',
            tier: 1,
            unlockedStep: 7,
            isMastered: true,
            expSpent: 750,
        });
        expect(snapshot.classProgress[0].stepChoices).toHaveLength(3);

        // Breakthrough records: ranks + pool flag ride verbatim.
        expect(snapshot.breakthroughs).toHaveLength(4);
        expect(snapshot.breakthroughs).toContainEqual(
            { breakthroughId: 'racial-flight', rank: 1, expSpent: 200, fromCreationPool: false },
        );
        expect(snapshot.breakthroughs).toContainEqual(
            { breakthroughId: 'primary-stat-training', rank: 2, expSpent: 200, fromCreationPool: false },
        );
        expect(snapshot.breakthroughs).toContainEqual(
            { breakthroughId: 'racial-flight', rank: 2, expSpent: 0, fromCreationPool: true },
        );

        // Inventory: carried state + item definitions.
        expect(snapshot.inventory).toHaveLength(3);
        const sword = snapshot.inventory.find((e: any) => e.item.name === 'Iron Shortsword');
        expect(sword).toMatchObject({ quantity: 1, equipped: true, slot: 'mainhand', storageZone: 'combat' });
        const kit = snapshot.inventory.find((e: any) => e.item.name === 'Adventurer Kit');
        expect(kit).toMatchObject({ quantity: 1, equipped: false, storageZone: 'pack' });
        expect(kit.item.burden).toBe(1);
        const rations = snapshot.inventory.find((e: any) => e.item.name === 'Trail Rations');
        expect(rations).toMatchObject({ quantity: 3, equipped: false, storageZone: 'airship' });
        expect(rations.item.isMaterial).toBe(true);
        expect(rations.item.materialType).toBe('Food');
    });

    it('imports into a fresh database with full parity', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);
        const snapshot = exported.snapshot;

        // Baselines on database #1.
        const row1 = new CharacterRepository(db).findById(id);
        const derived1 = (await getCharacter(id)).derivedStats;
        const classRepo1 = new ClassProgressionRepo(db);
        const classes1 = classRepo1.getClasses(id);
        const breakthroughs1 = normalizeBreakthroughs(classRepo1.getBreakthroughs(id));
        const inv1 = new InventoryRepository(db).getInventoryWithDetails(id);
        const sheets1: Record<string, unknown> = {};
        for (const view of DISCORD_SHEET_VIEWS) {
            sheets1[view] = (await discordSheet(id, view)).discordSheet;
        }

        // Fresh empty database #2.
        closeDb();
        db = getDb(':memory:');

        const imported = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        expect(imported.characterId).toBe(id); // no collision in a fresh database
        expect(imported.name).toBe('Portable Hero');
        expect(imported.importedCounts).toEqual({ classes: 1, breakthroughs: 4, items: 3 });

        // Full parity on database #2.
        expect(new CharacterRepository(db).findById(id)).toEqual(row1);
        // Discord owner tracking rides the snapshot verbatim.
        expect(new CharacterRepository(db).findById(id)?.ownerDiscordId).toBe('149123456789012345');
        expect(new CharacterRepository(db).findById(id)?.ownerDiscordName).toBe('Canin');
        expect((await getCharacter(id)).derivedStats).toEqual(derived1);
        expect(new ClassProgressionRepo(db).getClasses(id)).toEqual(classes1);
        expect(normalizeBreakthroughs(new ClassProgressionRepo(db).getBreakthroughs(id)))
            .toEqual(breakthroughs1);
        expect(new InventoryRepository(db).getInventoryWithDetails(id)).toEqual(inv1);
        for (const view of DISCORD_SHEET_VIEWS) {
            expect((await discordSheet(id, view)).discordSheet).toEqual(sheets1[view]);
        }
    });

    it('mints a fresh id on collision by default (new_id) and keeps both characters', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);

        const copy = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(copy.success).toBe(true);
        expect(copy.characterId).not.toBe(id);
        expect(copy.name).toBe('Portable Hero');

        // The copy carries the same data; the source is untouched.
        const charRepo = new CharacterRepository(db);
        expect(charRepo.findById(id)?.name).toBe('Portable Hero');
        expect(charRepo.findById(copy.characterId)?.name).toBe('Portable Hero');
        const classRepo = new ClassProgressionRepo(db);
        expect(normalizeClasses(classRepo.getClasses(copy.characterId)))
            .toEqual(normalizeClasses(classRepo.getClasses(id)));
        expect(normalizeBreakthroughs(classRepo.getBreakthroughs(copy.characterId)))
            .toEqual(normalizeBreakthroughs(classRepo.getBreakthroughs(id)));
        const invRepo = new InventoryRepository(db);
        expect(invRepo.getInventoryWithDetails(copy.characterId).items)
            .toEqual(invRepo.getInventoryWithDetails(id).items);
    });

    it('fails loudly with conflictPolicy error and writes nothing', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);

        const err = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot, conflictPolicy: 'error' }, ctx)).content[0].text,
        );
        expect(err.error).toBe(true);
        expect(err.message).toMatch(/already exists/i);
        expect(new CharacterRepository(db).findAll()).toHaveLength(1);
    });

    it('applies the newName override', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);

        const imported = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot, newName: 'Renamed Hero' }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        expect(imported.name).toBe('Renamed Hero');
        expect(new CharacterRepository(db).findById(imported.characterId)?.name).toBe('Renamed Hero');
    });

    it('rejects malformed snapshots', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const good = (await exportSnapshot(id)).snapshot;

        const bad: unknown[] = [
            { ...good, version: 2 },
            { version: 1 },
            { ...good, classProgress: [{ classId: 'x', tier: 9, unlockedStep: 0, isMastered: false, expSpent: 0, stepChoices: [] }] },
            { ...good, breakthroughs: [{ breakthroughId: 'x', rank: 0, expSpent: 0, fromCreationPool: false }] },
            { ...good, inventory: [{ item: { id: 'i', name: 'N', type: 'potion' }, quantity: 0, equipped: false, storageZone: 'combat' }] },
            { ...good, inventory: [{ item: { id: 'i', name: 'N', type: 'weapon' }, quantity: 1, equipped: false, storageZone: 'boat' }] },
            { ...good, character: { ...good.character, mainStats: { ...good.character.mainStats, power: 'four' } } },
        ];
        for (const snapshot of bad) {
            const res = extractJson(
                (await handleCharacterManage({ action: 'import_character', snapshot }, ctx)).content[0].text,
            );
            expect(res.error).toBe('validation_error');
        }
        // Missing snapshot entirely.
        const missing = extractJson(
            (await handleCharacterManage({ action: 'import_character' }, ctx)).content[0].text,
        );
        expect(missing.error).toBe('validation_error');
    });

    it('rolls the whole import back when a later write fails (unit of work)', async () => {
        const { id } = await seedRichCharacter('Portable Hero');
        const exported = await exportSnapshot(id);

        // Import into a fresh database: the snapshot id is free, so the
        // poisoned import writes the character row first and fails later.
        closeDb();
        db = getDb(':memory:');

        // Poison: a material stack past the 1000-unit cap fails inside the
        // import after the character row and two inventory links were written.
        const poisoned = {
            ...exported.snapshot,
            inventory: exported.snapshot.inventory.map((entry: any) =>
                entry.item.name === 'Trail Rations' ? { ...entry, quantity: 1500 } : entry),
        };
        const result = await atomic(async () =>
            withErrorFlag(await handleCharacterManage({ action: 'import_character', snapshot: poisoned }, ctx)),
        );
        expect(result.isError).toBe(true);

        expect(new CharacterRepository(db).findById(id)).toBeNull();
        expect(new ClassProgressionRepo(db).getClasses(id)).toEqual([]);
        expect(new InventoryRepository(db).getInventoryWithDetails(id).items).toEqual([]);
    });

    it('round-trips a freshly created character (empty tracks/breakthroughs/inventory)', async () => {
        const created = extractJson((await handleCharacterManage({
            action: 'create',
            name: 'Bare Hero',
            primaryRace: 'chimera',
            mainStats: BASE_MAIN,
            subStats: BASE_SUB,
        }, ctx)).content[0].text);
        expect(created.success).toBe(true);

        const exported = await exportSnapshot(created.id);
        expect(exported.snapshot.classProgress).toEqual([]);
        expect(exported.snapshot.breakthroughs).toEqual([]);
        expect(exported.snapshot.inventory).toEqual([]);
        const row1 = new CharacterRepository(db).findById(created.id);

        closeDb();
        db = getDb(':memory:');

        const imported = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        expect(imported.importedCounts).toEqual({ classes: 0, breakthroughs: 0, items: 0 });
        expect(new CharacterRepository(db).findById(created.id)).toEqual(row1);
    });

    it('exports by case-insensitive name and errors cleanly', async () => {
        await seedRichCharacter('Name Export Hero');

        const byName = extractJson(
            (await handleCharacterManage({ action: 'export_character', name: 'nAmE eXpOrT hErO' }, ctx)).content[0].text,
        );
        expect(byName.success).toBe(true);
        expect(byName.name).toBe('Name Export Hero');

        const missing = extractJson(
            (await handleCharacterManage({ action: 'export_character', name: 'No Such Person' }, ctx)).content[0].text,
        );
        expect(missing.error).toBe(true);
        expect(missing.message).toMatch(/not found/i);

        const noKey = extractJson(
            (await handleCharacterManage({ action: 'export_character' }, ctx)).content[0].text,
        );
        expect(noKey.error).toBe(true);
        expect(noKey.message).toContain('export_character requires characterId or name');
    });

    it('routes the export/backup and import/restore aliases', async () => {
        const { id } = await seedRichCharacter('Alias Hero');

        const exported = extractJson(
            (await handleCharacterManage({ action: 'backup', characterId: id }, ctx)).content[0].text,
        );
        expect(exported.success).toBe(true);

        const imported = extractJson(
            (await handleCharacterManage({ action: 'restore', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        expect(imported.importedCounts).toEqual({ classes: 1, breakthroughs: 4, items: 3 });
    });

    it('keeps the room id when the target database has the room, drops it when it does not', async () => {
        const { id } = await seedRichCharacter('Room Hero');
        const roomId = randomUUID();
        const insertRoom = () => db.prepare(
            `INSERT INTO room_nodes (id, name, base_description, biome_context, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(roomId, 'Test Room', 'A test room for the portable import guard.', 'urban',
            new Date().toISOString(), new Date().toISOString());
        insertRoom();
        db.prepare('UPDATE characters SET current_room_id = ? WHERE id = ?').run(roomId, id);

        const exported = await exportSnapshot(id);
        expect(exported.snapshot.character.currentRoomId).toBe(roomId);

        // Fresh database without the room: the id is dropped, the import succeeds.
        closeDb();
        db = getDb(':memory:');
        const imported = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        expect(new CharacterRepository(db).findById(id)?.currentRoomId).toBeUndefined();

        // Recreate the room; a second import (new_id) keeps the room id.
        insertRoom();
        const copy = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(copy.success).toBe(true);
        expect(copy.characterId).not.toBe(id);
        expect(new CharacterRepository(db).findById(copy.characterId)?.currentRoomId).toBe(roomId);
    });

    // BM-A1: token visual identity rides the portable snapshot — export
    // carries the token fields, import restores them verbatim.
    it('round-trips token visual identity through export/import', async () => {
        const created = extractJson((await handleCharacterManage({
            action: 'create',
            name: 'Token Carrier',
            primaryRace: 'chimera',
            mainStats: BASE_MAIN,
            subStats: BASE_SUB,
            tokenImageUrl: 'https://cdn.lyrian/tokens/tc.png',
            tokenColor: '#3b82f6',
            tokenLabel: 'TC',
        }, ctx)).content[0].text);
        expect(created.success).toBe(true);
        const id = created.id as string;

        const exported = await exportSnapshot(id);
        expect(exported.snapshot.character.tokenImageUrl).toBe('https://cdn.lyrian/tokens/tc.png');
        expect(exported.snapshot.character.tokenColor).toBe('#3b82f6');
        expect(exported.snapshot.character.tokenLabel).toBe('TC');
        // The export self-check: the snapshot re-parses through its own
        // contract with the token fields intact.
        expect(PortableCharacterSnapshotSchema.parse(exported.snapshot)).toEqual(exported.snapshot);

        // Import (new_id) — the imported character carries the identity.
        const imported = extractJson(
            (await handleCharacterManage({ action: 'import_character', snapshot: exported.snapshot }, ctx)).content[0].text,
        );
        expect(imported.success).toBe(true);
        const importedChar = new CharacterRepository(db).findById(imported.characterId as string);
        expect(importedChar?.tokenImageUrl).toBe('https://cdn.lyrian/tokens/tc.png');
        expect(importedChar?.tokenColor).toBe('#3b82f6');
        expect(importedChar?.tokenLabel).toBe('TC');
    });
});