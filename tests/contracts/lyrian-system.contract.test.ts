/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The canonical Lyrian system contract: ONE fast, self-contained suite
 * pinning the end-to-end invariants across the five subsystems the engine
 * ships:
 *
 *   1. Class tiers / internal levels / the 188-class catalog
 *   2. The 9-tab Discord character sheet (discord_sheet)
 *   3. Portable character export_character / import_character
 *   4. Premade Turn-0 progressive disclosure (scene_manage)
 *   5. Module assets (list_assets / show_asset / maskEngineState)
 *
 * Change control:
 *   - Run this file alone:  npm run test:contract
 *   - .github/CODEOWNERS protects /tests/contracts/ (enforcement needs
 *     branch protection with "Require review from Code Owners").
 *   - tests/contracts/README.md carries the lock policy.
 *   The unit test files under tests/ keep their edge-case coverage; this
 *   file is the canonical master gate — a change here is a CONTRACT change
 *   (an invariant moved) and needs explicit owner permission even when the
 *   unit tests still pass.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import { closeDb, getDb } from '../../src/storage/index.js';
import {
    getLyrianCatalog,
    findLyrianAbility,
    findLyrianKeyAbility,
} from '../../src/content/lyrian-catalog.js';
import {
    evaluateClassRequirements,
    lyrianClassLadderLength,
    type LyrianRequirementContext,
} from '../../src/services/lyrian-progression.service.js';
import { CLASS_STEPS, ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { CharacterSchema } from '../../src/schema/character.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { SceneRepository, maskEngineState, type Scene } from '../../src/storage/repos/scene.repo.js';
import { SkillEncounterRepository } from '../../src/storage/repos/skill-encounter.repo.js';
import { buildSceneSlice } from '../../src/agent/prompt/slices/scene.js';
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
import { handleSceneManage, DiscordAssetSchema } from '../../src/server/consolidated/scene-manage.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import { withErrorFlag } from '../../src/utils/tool-response.js';
import { seedFortCaen, SCENE_DISCLOSURE as FORT_CAEN_DISCLOSURE } from '../../scripts/seed-fort-caen.js';
import { seedAGraveMistake, SCENE_DISCLOSURE as AGM_DISCLOSURE } from '../../scripts/seed-a-grave-mistake.js';
import { seedSkywreckedHeist, SCENE_DISCLOSURE as SKYWRECKED_DISCLOSURE } from '../../scripts/seed-skywrecked-heist.js';
import { seedTheWebOfLies, SCENE_DISCLOSURE as WOL_DISCLOSURE } from '../../scripts/seed-the-web-of-lies.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';

// ── helpers ────────────────────────────────────────────────────────────────

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function loadBootstrap(bundle: string): any {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'docs', bundle, `${bundle}-bootstrap.json`), 'utf-8'));
}

/** Extract embedded JSON from a formatted MCP response (bare JSON too). */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

// handleCharacterManage / handleSceneManage ignore ctx (routers are
// stateless per call); a valid SessionContext shape keeps the LSP happy.
const ctx = { sessionId: 'lyrian-system-contract' };

async function charCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleCharacterManage(args, ctx)).content[0].text);
}

async function sceneCall(args: Record<string, unknown>): Promise<{ payload: any; text: string }> {
    const result = await handleSceneManage(args, ctx) as any;
    const text = result.content[0].text as string;
    return { payload: JSON.parse(text), text };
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
// 1 · CLASS TIERS, INTERNAL LEVELS, AND THE 188-CLASS CATALOG
// ============================================================================

describe('1 · class tiers, internal levels, and the 188-class catalog', () => {
    const catalog = getLyrianCatalog();
    const classes = catalog.classes;

    it('the catalog holds exactly 188 classes with the audited tier census 28/113/47', () => {
        expect(classes).toHaveLength(188);
        const tiers: Record<number, number> = {};
        for (const klass of classes) {
            expect([1, 2, 3], klass.name).toContain(klass.tier);
            tiers[klass.tier] = (tiers[klass.tier] ?? 0) + 1;
        }
        expect(tiers).toEqual({ 1: 28, 2: 113, 3: 47 });
    });

    it('every class carries the uniform 7-step internal-level ladder with resolvable refs and zero unresolvedRefs', () => {
        expect(CLASS_STEPS).toBe(7);
        for (const klass of classes) {
            expect(lyrianClassLadderLength(klass), klass.name).toBe(CLASS_STEPS);
            const p = klass.progression;
            for (const abilityId of [
                p.step1AbilityId, p.step3AbilityId, p.step5AbilityId, p.step7UltimateAbilityId,
            ]) {
                expect(findLyrianAbility(abilityId ?? ''), `${klass.name} step ability ${abilityId}`).toBeTruthy();
            }
            expect(p.step2SkillsText, `${klass.name} step2`).toBeTruthy();
            expect(p.step4HeartText, `${klass.name} step4`).toBeTruthy();
            expect(p.step6SoulText, `${klass.name} step6`).toBeTruthy();
            // Key abilities: exactly one per class (RB L104/L146), resolvable.
            expect(klass.keyAbilityIds, klass.name).toHaveLength(1);
            expect(findLyrianKeyAbility(klass.keyAbilityIds[0]), `${klass.name} key ability`).toBeTruthy();
            expect(klass.unresolvedRefs, klass.name).toEqual([]);
        }
    });

    it('internalLevel runs 0–7: unlock reports 0, seven advances Master, the eighth throws', () => {
        closeDb();
        const db = getDb(':memory:');
        const charId = 'contract-ladder';
        new CharacterRepository(db).create({
            id: charId,
            name: 'Ladder Tester',
            hp: 50,
            maxHp: 50,
            characterType: 'pc',
            primaryRace: 'human',
            exp: 1000,
            spiritCore: 0,
            interludePoints: 3,
            errandPoints: 3,
            skyboundCompleted: false,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: charId, classId: 'fighter', tier: 1 });
        expect(repo.getClass(charId, 'fighter')).toMatchObject({
            unlockedStep: 0, internalLevel: 0, isMastered: false,
        });
        for (let step = 1; step <= CLASS_STEPS; step++) {
            const advanced = repo.advanceClassStep(charId, 'fighter', step, 0);
            expect(advanced.internalLevel, `step ${step}`).toBe(step);
        }
        expect(repo.getClass(charId, 'fighter')).toMatchObject({
            internalLevel: CLASS_STEPS, isMastered: true,
        });
        expect(() => repo.advanceClassStep(charId, 'fighter', 8, 0))
            .toThrow(/Class ladder has 7 internal levels/);
    });

    it('Spirit Core separation: Lyrian characters carry no level — power is EXP + Spirit Core', async () => {
        const lyrian = CharacterSchema.parse({
            id: 'contract-spirit-core',
            name: 'No Level',
            hp: 50,
            maxHp: 50,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            exp: 500,
            spiritCore: 300,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(lyrian.level).toBeUndefined();
        expect(lyrian.exp).toBe(500);
        expect(lyrian.spiritCore).toBe(300);

        // The handler surface says it too: level_up on a Lyrian character
        // explains the per-class tiers + internal levels instead of granting one.
        closeDb();
        const db = getDb(':memory:');
        new CharacterRepository(db).create({
            id: 'contract-level-up',
            name: 'Level Probe',
            hp: 50,
            maxHp: 50,
            characterType: 'pc',
            primaryRace: 'human',
            exp: 1000,
            spiritCore: 0,
            interludePoints: 3,
            errandPoints: 3,
            skyboundCompleted: false,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
        const data = await charCall({ action: 'level_up', characterId: 'contract-level-up' });
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/no overall character level/);
        expect(data.message).toMatch(/internal class levels \(0–7 to Mastered\)/);
    });

    it('requirements: zero crashes and zero unverifiable clauses across all 188 classes', () => {
        // Fully-wired EMPTY character (mirrors the requirement suite's
        // ctx()): every optional context field present with its empty
        // default — an ABSENT field reads as "unknown" and would mark the
        // clause unverifiable instead of verifiable-false. Every requirement
        // string must still evaluate (zero crashes), no clause may stay
        // GM-only (zero unverifiable), and the verdicts must split exactly —
        // the 26 None-requirement T1 base classes pass with zero clauses,
        // the 162 gated classes reject an empty character.
        const empty: LyrianRequirementContext = {
            primaryRace: undefined,
            ancestry: undefined,
            elementalMasteries: [],
            skills: {},
            expertises: [],
            learnedAbilityIds: new Set<string>(),
            spellCount: 0,
            weaponProficiencies: [],
            armorProficiencies: [],
            mysticEyeSlots: 0,
            ownedClassSteps: {},
            masteredClassSlugs: new Set(),
            ownedBreakthroughSlugs: new Set(),
        };
        let noneClasses = 0;
        const clauseCensus: Record<number, number> = {};
        for (const klass of classes) {
            const check = evaluateClassRequirements(klass.requirements, empty);
            expect(check.unverifiable, `${klass.name}: unverifiable`).toEqual([]);
            clauseCensus[check.clauses.length] = (clauseCensus[check.clauses.length] ?? 0) + 1;
            if (check.clauses.length === 0) {
                noneClasses += 1;
                expect(check.met, `${klass.name}: None-requirement class passes`).toBe(true);
            } else {
                expect(check.met, `${klass.name}: empty character rejected`).toBe(false);
            }
        }
        expect(noneClasses).toBe(26);
        expect(clauseCensus).toEqual({ 0: 26, 1: 128, 2: 30, 3: 4 });
    });
});

// ============================================================================
// 2 · THE 9-TAB DISCORD CHARACTER SHEET
// ============================================================================

describe('2 · the 9-tab Discord character sheet', () => {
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

    type DiscordSheetViewLike = (typeof DISCORD_SHEET_VIEWS)[number];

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
// 3 · PORTABLE export_character / import_character
// ============================================================================

describe('3 · portable export_character / import_character', () => {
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

// ============================================================================
// 4 · PREMades TURN-0 & PROGRESSIVE DISCLOSURE
// ============================================================================

interface SealedMeta {
    id: string;
    label: string;
    teaser: string;
}

type DisclosureTable = Record<string, { hook: string; sealed?: { loot?: SealedMeta; rewards?: SealedMeta } }>;

type PremadeSummary = {
    worldId: string;
    sceneIds: string[];
    skillEncounterId?: string;
    skillEncounterIds?: string[];
};

interface PremadeCase {
    label: string;
    /** Bootstrap dir name: docs/<bundle>/<bundle>-bootstrap.json. */
    bundle: string;
    disclosure: DisclosureTable;
    seed: () => Promise<PremadeSummary>;
    /** Exact module contents that must NOT appear in any Turn-0 payload. */
    leakTokens: string[];
    /** Sealed cache to unlock: sceneId + the bootstrap key carrying contents. */
    sealedCheck: { sceneId: string; key: 'loot' | 'rewards' };
    /** First scene carrying a combat roster (masked conventional key). */
    combatSceneId: string;
}

const PREMADES: PremadeCase[] = [
    {
        label: 'Trouble At Fort Caen',
        bundle: 'fort-caen',
        disclosure: FORT_CAEN_DISCLOSURE,
        seed: () => seedFortCaen(undefined, { log: false }),
        leakTokens: [
            'hobgoblin-tactician x1',              // scene-3 roster
            'hooge_captured_alive_total',          // scene-6 rewards internals
            "Hooge's Dual Short Swords",           // scene-6 loot
        ],
        sealedCheck: { sceneId: 'scene-6-epilogue', key: 'loot' },
        combatSceneId: 'scene-3-ambush-in-the-woods',
    },
    {
        label: 'A Grave Mistake',
        bundle: 'a-grave-mistake',
        disclosure: AGM_DISCLOSURE,
        seed: () => seedAGraveMistake(undefined, { log: false }),
        leakTokens: [
            'skeleton x3',                         // scene-5 roster
            'clim_table',                          // scene-8 rewards internals
            'Obsidian Skull',                      // scene-8 Clim table
        ],
        sealedCheck: { sceneId: 'scene-8-episode-end', key: 'rewards' },
        combatSceneId: 'scene-5-the-crypt-door',
    },
    {
        label: 'Skywrecked Heist',
        bundle: 'skywrecked-heist',
        disclosure: SKYWRECKED_DISCLOSURE,
        seed: () => seedSkywreckedHeist(undefined, { log: false }),
        leakTokens: [
            'captain-slarix-emberwake x1',         // scene-4 roster
            'clim_per_pc',                         // scene-7 rewards internals
            'Treasure Room contents',              // scene-3 loot
        ],
        sealedCheck: { sceneId: 'scene-3-treasure-room-secret', key: 'loot' },
        combatSceneId: 'scene-4-crew-confrontation',
    },
    {
        label: 'The Web Of Lies',
        bundle: 'the-web-of-lies',
        disclosure: WOL_DISCLOSURE,
        seed: () => seedTheWebOfLies(undefined, { log: false }),
        leakTokens: [
            'assassin x1',                         // scene-4 roster
            'maximum_clim',                        // scene-7 rewards internals
            'Summoner Captured / Arachnera Slain', // scene-7 Clim table
        ],
        sealedCheck: { sceneId: 'scene-7-episode-end', key: 'rewards' },
        combatSceneId: 'scene-3-giant-spider-ambush',
    },
];

describe('4 · premade Turn-0 & progressive disclosure', () => {
    for (const premade of PREMADES) {
        describe(premade.label, () => {
            let summary!: PremadeSummary;
            let boot: any;

            beforeAll(async () => {
                closeDb();
                getDb(':memory:');
                summary = await premade.seed();
                boot = loadBootstrap(premade.bundle);
            });

            it('listRecent surfaces Scene 1 first (staggered Turn-0 timestamps)', () => {
                const scene1 = boot.scenes.find((s: any) => s.order === 1);
                expect(scene1).toBeTruthy();
                const recent = new SceneRepository(getDb()).listRecent(summary.worldId, 100);
                expect(recent.length).toBe(boot.scenes.length);
                // The seeders stagger created_at so the opening scene is the
                // NEWEST row — listRecent (ORDER BY created_at DESC) surfaces
                // it first on Turn 0 instead of the climax.
                expect(recent[0].id).toBe(scene1.id);
            });

            it('skill encounters start paused (Turn-0 guard)', () => {
                const skillRepo = new SkillEncounterRepository(getDb());
                const ids = summary.skillEncounterIds ?? [summary.skillEncounterId!];
                expect(ids.length).toBeGreaterThan(0);
                for (const id of ids) {
                    expect(skillRepo.getSkillEncounter(id)?.status, id).toBe('paused');
                }
            });

            it('outline / list / current + the agent scene slice leak zero spoilers', async () => {
                const sceneRepo = new SceneRepository(getDb());
                const scene1 = boot.scenes.find((s: any) => s.order === 1);

                // Seeded bookkeeping: Scene 1 revealed, later scenes sealed
                // with no revealed secrets; the authored hook rides the row.
                for (const scene of boot.scenes as any[]) {
                    const row = sceneRepo.findById(scene.id)!;
                    expect(row.engineState.disclosure, scene.id).toEqual({
                        revealed: scene.order === 1,
                        revealedSecrets: [],
                    });
                    expect(row.engineState.hook).toBe(premade.disclosure[scene.id].hook);
                }

                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.success).toBe(true);
                expect(outline.payload.count).toBe(boot.scenes.length);
                const orders = (boot.scenes as any[]).map(s => s.order).sort((a: number, b: number) => a - b);
                expect(outline.payload.scenes.map((s: any) => s.order)).toEqual(orders);
                for (const row of outline.payload.scenes) {
                    expect(Object.keys(row).sort()).toEqual(['hook', 'id', 'order', 'placeLabel', 'revealed', 'title']);
                    expect(row.hook.length).toBeGreaterThan(0);
                    expect(row.revealed).toBe(row.order === 1);
                }
                for (const token of premade.leakTokens) {
                    expect(outline.text).not.toContain(token);
                }

                const list = await sceneCall({ action: 'list', worldId: summary.worldId });
                expect(list.payload.spoilerSafe).toBe(true);
                const liveRow = list.payload.scenes.find((s: any) => s.id === scene1.id);
                expect(liveRow.revealed).toBe(true);
                expect(typeof liveRow.narration).toBe('string');
                for (const row of list.payload.scenes.filter((s: any) => s.order > 1)) {
                    expect(row.revealed).toBe(false);
                    expect(row.narration).toBeUndefined();
                    expect(row.engineState).toBeUndefined();
                }
                for (const token of premade.leakTokens) {
                    expect(list.text).not.toContain(token);
                }

                // current: the LIVE Scene 1 (latest-REVEALED preference —
                // seeded NPCs appear in future scenes too), with its own
                // skill checks masked.
                const scene1Row = sceneRepo.findById(scene1.id)!;
                const current = await sceneCall({
                    action: 'current',
                    worldId: summary.worldId,
                    characterId: scene1Row.participants[0],
                });
                expect(current.payload.scene.id).toBe(scene1.id);
                expect(current.payload.scene.revealed).toBe(true);
                expect(current.payload.scene.engineState.skillChecks).toEqual({
                    sealed: true,
                    name: 'skillChecks',
                    teaser: expect.any(String),
                });
                for (const token of premade.leakTokens) {
                    expect(current.text).not.toContain(token);
                }

                // The agent scene slice runs the SAME masking: zero spoilers
                // for the seeded seat.
                const slice = buildSceneSlice(
                    scene1Row.participants[0],
                    new SceneRepository(getDb()),
                    new CharacterRepository(getDb()),
                )!;
                expect(slice).toContain('Sealed skillChecks');
                for (const token of premade.leakTokens) {
                    expect(slice).not.toContain(token);
                }
            });

            it('reveal_secret returns verbatim bootstrap contents and persists; reveal_scene unlocks the next scene', async () => {
                const sceneRepo = new SceneRepository(getDb());

                // Combat roster: masked conventional key; reveal_secret
                // ('combat') returns it verbatim.
                const combat = await sceneCall({ action: 'reveal_scene', sceneId: premade.combatSceneId });
                expect(combat.payload.scene.engineState.combat).toEqual({
                    sealed: true, name: 'combat', teaser: expect.any(String),
                });
                const combatRev = await sceneCall({
                    action: 'reveal_secret',
                    sceneId: premade.combatSceneId,
                    secretId: 'combat',
                });
                const bootCombat = (boot.scenes as any[]).find((s: any) => s.id === premade.combatSceneId);
                expect(combatRev.payload.contents).toEqual(bootCombat.combat);

                // Sealed caches unlock to the VERBATIM bootstrap payload and
                // persist (an idempotent re-seed keeps them).
                const { sceneId, key } = premade.sealedCheck;
                const meta = premade.disclosure[sceneId].sealed![key]!;
                const bootScene = (boot.scenes as any[]).find((s: any) => s.id === sceneId);
                const rev = await sceneCall({ action: 'reveal_secret', sceneId, secretId: meta.id });
                expect(rev.payload.success).toBe(true);
                expect(rev.payload.contents).toEqual(bootScene[key]);
                const persisted = sceneRepo.findById(sceneId)!.engineState.disclosure as any;
                expect(persisted.revealed).toBe(true);
                expect(persisted.revealedSecrets).toContain(meta.id);

                const second = await premade.seed();
                expect(second.sceneIds).toEqual(summary.sceneIds);
                const afterReSeed = sceneRepo.findById(sceneId)!.engineState.disclosure as any;
                expect(afterReSeed.revealedSecrets).toContain(meta.id);

                // reveal_scene: the next scene unlocks — narration flows and
                // the roadmap flips.
                const scene2 = (boot.scenes as any[]).find((s: any) => s.order === 2);
                const next = await sceneCall({ action: 'reveal_scene', sceneId: scene2.id });
                expect(next.payload.success).toBe(true);
                expect(next.payload.scene.revealed).toBe(true);
                expect(next.payload.scene.narration.startsWith(scene2.setting)).toBe(true);
                const outline = await sceneCall({ action: 'outline', worldId: summary.worldId });
                expect(outline.payload.scenes.find((s: any) => s.id === scene2.id).revealed).toBe(true);
            });
        });
    }

    describe('agent scene slice — PC and NPC seats mask the same sealed state', () => {
        const SEAT_STATE: Record<string, unknown> = {
            combat: { roster: ['wolf-pack'] },
            rewards: { items: ['Silver key'] },
            sealed: [
                { id: 'chest-1', label: 'Sealed chest', teaser: 'Something metallic inside.', contents: { items: ['Silver key'] } },
            ],
            disclosure: { revealed: true, revealedSecrets: [] },
        };
        let worldId!: string;
        let pcId!: string;
        let npcId!: string;

        beforeEach(() => {
            closeDb();
            const db = getDb(':memory:');
            worldId = randomUUID();
            new WorldRepository(db).create({
                id: worldId,
                name: 'Seat World',
                seed: 'contract',
                width: 10,
                height: 10,
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            });
            const charRepo = new CharacterRepository(db);
            // PC seat: Lyrian-shaped row (mainStats defined).
            pcId = 'contract-seat-pc';
            charRepo.create({
                id: pcId,
                name: 'Seat PC',
                characterType: 'pc',
                hp: 50,
                maxHp: 50,
                primaryRace: 'human',
                exp: 1000,
                spiritCore: 0,
                interludePoints: 3,
                errandPoints: 3,
                skyboundCompleted: false,
                mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            // NPC seat: legacy-shaped row (no mainStats).
            npcId = 'contract-seat-npc';
            charRepo.create({
                id: npcId,
                name: 'Seat NPC',
                race: 'Human',
                characterClass: 'ranger',
                level: 1,
                characterType: 'npc',
                hp: 32,
                maxHp: 45,
                ac: 16,
                stats: { str: 12, dex: 17, con: 14, int: 10, wis: 14, cha: 12 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            new SceneRepository(db).create({
                id: 'scene-seats',
                worldId,
                title: 'Seated',
                narration: 'The party sits down.',
                engineState: SEAT_STATE,
                participants: [pcId, npcId],
                createdAt: FIXED_TIMESTAMP,
            });
        });

        it('buildSceneSlice leaks zero spoilers for both seats and masks the sealed entries', () => {
            const sceneRepo = new SceneRepository(getDb());
            const charRepo = new CharacterRepository(getDb());
            for (const seatId of [pcId, npcId]) {
                const slice = buildSceneSlice(seatId, sceneRepo, charRepo)!;
                // Sealed conventional keys + sealed[] entries stay teasers...
                expect(slice).toContain('Sealed combat');
                expect(slice).toContain('Sealed rewards');
                expect(slice).toContain('Sealed chest');
                // ...exact contents never leak, and bookkeeping stays filtered.
                expect(slice).not.toContain('wolf-pack');
                expect(slice).not.toContain('Silver key');
                expect(slice).not.toContain('disclosure');
            }
        });
    });
});

// ============================================================================
// 5 · MODULE ASSETS — SPOILER-SAFE LISTING AND POSTING
// ============================================================================

describe('5 · module assets — spoiler-safe listing and posting', () => {
    const PLAYER_MAP = {
        id: 'contract-map-decks',
        module: 'skywrecked-heist',
        name: 'Flying Ship (Decks).jpg',
        kind: 'battle_map',
        audience: 'player',
        source: 'assets/skywrecked-heist/Flying Ship (Decks).jpg',
        triggerHint: 'Show when the party boards the Vengeance Gale.',
        contextForLlm: 'Unlabeled deck plan of the prototype skyship The Vengeance Gale.',
    };
    const HOSTED_TOKEN = {
        id: 'contract-token-script',
        module: 'a-grave-mistake',
        name: 'Ancient Demonic Script',
        kind: 'token',
        audience: 'player',
        source: 'https://rpg.angelssword.com/assets/ancient-demonic-script.png',
        triggerHint: 'Show when the party deciphers the murals.',
        contextForLlm: 'Demonic script token art from the Lyrian bestiary.',
    };
    const GM_MAP = {
        id: 'contract-map-dm-labeled',
        module: 'skywrecked-heist',
        name: 'dm ship map.png',
        kind: 'battle_map',
        audience: 'gm_only',
        source: 'assets/skywrecked-heist/dm ship map.png',
    };

    let worldId!: string;
    let pcId!: string;

    beforeEach(() => {
        closeDb();
        const db = getDb(':memory:');
        worldId = randomUUID();
        new WorldRepository(db).create({
            id: worldId,
            name: 'Asset World',
            seed: 'contract',
            width: 10,
            height: 10,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        pcId = 'contract-asset-pc';
        new CharacterRepository(db).create({
            id: pcId,
            name: 'Asset PC',
            race: 'Human',
            characterClass: 'Fighter',
            level: 1,
            characterType: 'pc',
            hp: 9,
            maxHp: 9,
            ac: 11,
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
    });

    async function seedSceneWithAssets(assets: unknown[]): Promise<string> {
        const res = await sceneCall({
            action: 'set',
            worldId,
            narration: 'The party boards the Vengeance Gale.',
            engineState: { assets },
            participants: [pcId],
        });
        expect(res.payload.success).toBe(true);
        return res.payload.sceneId as string;
    }

    it('show_asset hard-refuses gm_only assets (GM_ONLY_ASSET) and does not reveal them', async () => {
        const sceneId = await seedSceneWithAssets([GM_MAP]);
        const refused = await sceneCall({ action: 'show_asset', sceneId, assetId: GM_MAP.id });
        expect(refused.payload.error).toBe(true);
        expect(refused.payload.code).toBe('GM_ONLY_ASSET');
        expect(refused.payload.message).toBe('GM-only asset cannot be posted to player chat');
        expect(refused.payload.discordAsset).toBeUndefined();
        // The refusal does not reveal: the labeled map stays sealed.
        const after = await sceneCall({ action: 'list_assets', sceneId });
        expect(after.payload.assets.find((a: any) => a.assetId === GM_MAP.id).revealed).toBe(false);
    });

    it('list_assets strips raw source — context/trigger metadata + hasMedia only', async () => {
        const sceneId = await seedSceneWithAssets([PLAYER_MAP, GM_MAP]);
        const listed = await sceneCall({ action: 'list_assets', sceneId });
        expect(listed.payload.count).toBe(2);
        const playerRow = listed.payload.assets.find((a: any) => a.assetId === PLAYER_MAP.id);
        expect(playerRow).toMatchObject({
            sceneId,
            assetId: PLAYER_MAP.id,
            title: PLAYER_MAP.name,
            kind: 'battle_map',
            audience: 'player',
            triggerHint: PLAYER_MAP.triggerHint,
            contextForLlm: PLAYER_MAP.contextForLlm,
            revealed: false,
            hasMedia: true,
        });
        // Raw media references never surface — not even for gm_only.
        expect(playerRow.source).toBeUndefined();
        expect(listed.text).not.toContain('assets/skywrecked-heist');
        expect(listed.text).not.toContain('rpg.angelssword.com');
    });

    it('maskEngineState strips raw source from the disclosed assets view', () => {
        const scene: Scene = {
            id: 'contract-mask-probe',
            worldId: 'w',
            title: null,
            whenLabel: null,
            placeLabel: null,
            narration: '',
            engineState: { assets: [PLAYER_MAP, GM_MAP] },
            participants: [],
            previousSceneId: null,
            createdAt: FIXED_TIMESTAMP,
        };
        const masked = maskEngineState(scene);
        expect(masked.assets).toEqual([
            { id: PLAYER_MAP.id, title: PLAYER_MAP.name, kind: 'battle_map', audience: 'player', revealed: false, hasMedia: true },
            { id: GM_MAP.id, title: GM_MAP.name, kind: 'battle_map', audience: 'gm_only', revealed: false, hasMedia: true },
        ]);
        expect(JSON.stringify(masked)).not.toContain('assets/skywrecked-heist');
    });

    it('a valid player asset emits the discordAsset payload (localPath / url routing) and marks revealed', async () => {
        const sceneId = await seedSceneWithAssets([PLAYER_MAP, HOSTED_TOKEN]);
        const local = await sceneCall({ action: 'show_asset', sceneId, assetId: PLAYER_MAP.id });
        expect(local.payload.discordAsset).toEqual({
            version: 1,
            assetId: PLAYER_MAP.id,
            title: PLAYER_MAP.name,
            caption: PLAYER_MAP.contextForLlm,
            kind: 'battle_map',
            localPath: PLAYER_MAP.source,
            audience: 'player',
        });
        expect(DiscordAssetSchema.safeParse(local.payload.discordAsset).success).toBe(true);
        // Hosted URL sources post as url (never localPath).
        const hosted = await sceneCall({ action: 'show_asset', sceneId, assetId: HOSTED_TOKEN.id });
        expect(hosted.payload.discordAsset.url).toBe(HOSTED_TOKEN.source);
        expect(hosted.payload.discordAsset.localPath).toBeUndefined();
        // Reveal persists on the scene row.
        const persisted = new SceneRepository(getDb()).findById(sceneId)!;
        const raw = persisted.engineState.assets as any[];
        expect(raw.find((a) => a.id === PLAYER_MAP.id).revealed).toBe(true);
        expect(raw.find((a) => a.id === HOSTED_TOKEN.id).revealed).toBe(true);
    });

    it('set validates the manifest at the trust boundary (INVALID_ASSET)', async () => {
        const bad = await sceneCall({
            action: 'set',
            worldId,
            narration: 'x',
            participants: [pcId],
            engineState: { assets: [{ ...PLAYER_MAP, kind: 'poster' }] },
        });
        expect(bad.payload.error).toBe(true);
        expect(bad.payload.code).toBe('INVALID_ASSET');
        expect(bad.payload.suggestion).toContain('kind');
    });
});