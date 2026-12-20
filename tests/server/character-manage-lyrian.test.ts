/**
 * P3.7 — Lyrian Chronicles v0.13.3 6-step character creation
 * through character_manage:create.
 *
 * P3.8 — character_manage:options/get/update serve the Lyrian sheet:
 * options read the Lyrian runtime catalog (zero Open5e data), get/update
 * return every Lyrian field with derived stats recomputed on read, and the
 * formatted sheet carries zero 5e terminology.
 *
 * Canon: rulebook-0.13.3.md "Character Creation" (steps 1-6) +
 * config/lyrian-v0.13.3-runtime.json (primaryRaces / ancestries).
 *
 * The 6 steps:
 *  1. Primary race + ancestry (catalog-validated; racial stat bonuses and
 *     proficiencies applied automatically; Human picks via humanStatBonuses)
 *  2. Stat arrays — main [5,4,4,3], sub [5,4,3,2,1] for PCs;
 *     allowCustomStats / non-pc unitTier bypass enforcement
 *  3. Derived stats via computeLyrianDerivedStats (P3.2)
 *  4. Starting skills & expertises — 10-point pool, expertise costs 2x,
 *     validated with validateSkillAllocation (P3.4)
 *  5. Starting resources — new PCs: 300 breakthrough EXP / 1000 class EXP /
 *     3 Interlude Points / 3000 Clim (GM-overridable)
 *  6. Persist via CharacterRepository (P3.6) + return the full character
 *     with computed derived stats
 */
import { handleCharacterManage, CharacterManageTool } from '../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog.js';

/** Extract the embedded JSON (or plain JSON) from a formatted MCP response. */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

/**
 * Rulebook example (Character Creation step 2): Power 4 / Focus 3 /
 * Agility 5 / Toughness 4 — a legal [5,4,4,3] assignment in any order.
 */
const BASE_MAIN = { power: 4, focus: 3, agility: 5, toughness: 4 };
/** A legal [5,4,3,2,1] sub-stat assignment. */
const BASE_SUB = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

const ctx = { sessionId: 'test', worldId: '' };

async function createLyrian(payload: Record<string, unknown>) {
    const result = await handleCharacterManage({
        action: 'create',
        name: 'Lyrian Test',
        ...payload,
    }, ctx);
    return { data: extractJson(result.content[0].text), isError: result.isError };
}

describe('character_manage:create — Lyrian 6-step creation (P3.7)', () => {
    let db: ReturnType<typeof getDb>;
    let characterRepo: CharacterRepository;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        characterRepo = new CharacterRepository(db);
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 1 — primary race + ancestry
    // ─────────────────────────────────────────────────────────────────────
    describe('step 1: primary race + ancestry', () => {
        it('applies Chimera +1 Toughness / +1 Awareness and grants racial languages', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.success).toBe(true);
            expect(data.primaryRace).toBe('chimera');
            expect(data.race).toBe('Chimera');
            expect(data.mainStats.toughness).toBe(5);   // 4 + 1
            expect(data.subStats.awareness).toBe(3);    // 2 + 1
            expect(data.mainStats.power).toBe(4);      // untouched
            expect(data.subStats.fitness).toBe(5);     // untouched
            expect(data.languages).toContain('Common');
        });

        it('applies Demon +1 Power / +1 Reason', async () => {
            const { data } = await createLyrian({
                primaryRace: 'demon',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.mainStats.power).toBe(5);
            expect(data.subStats.reason).toBe(4);
            expect(data.languages).toContain('Common');
            expect(data.languages).toContain('Sorthen');
        });

        it('applies Fae +1 Agility / +1 Cunning', async () => {
            const { data } = await createLyrian({
                primaryRace: 'fae',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.mainStats.agility).toBe(6);
            expect(data.subStats.cunning).toBe(5);
            expect(data.languages).toContain('Sylvan');
        });

        it('applies Youkai +1 Focus / +1 Presence', async () => {
            const { data } = await createLyrian({
                primaryRace: 'youkai',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.mainStats.focus).toBe(4);
            expect(data.subStats.presence).toBe(2);
            expect(data.languages).toContain('Kiraran');
        });

        it('applies Human +2 stat picks via humanStatBonuses', async () => {
            const { data } = await createLyrian({
                primaryRace: 'human',
                humanStatBonuses: ['Power', 'Fitness'],
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.success).toBe(true);
            expect(data.mainStats.power).toBe(5);
            expect(data.subStats.fitness).toBe(6);
        });

        it('rejects Human without exactly 2 stat picks', async () => {
            const { data } = await createLyrian({
                primaryRace: 'human',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/humanStatBonuses/);
        });

        it('rejects Human picks outside the catalog options', async () => {
            const { data } = await createLyrian({
                primaryRace: 'human',
                humanStatBonuses: ['Power', 'Speed'],
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/not one of/);
        });

        it('rejects an unknown primary race', async () => {
            const { data } = await createLyrian({
                primaryRace: 'goblin',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/not a canon primary race/);
        });

        it('persists a valid ancestry pairing (Chimera + Bearfolk)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                ancestry: 'Bearfolk',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.success).toBe(true);
            expect(data.ancestry).toBe('bearfolk');
            const persisted = characterRepo.findById(data.id) as any;
            expect(persisted.ancestry).toBe('bearfolk');
        });

        it('rejects an ancestry that belongs to another race', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                ancestry: 'Anubis', // fae ancestry
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/belongs to fae/);
        });

        it('rejects an ancestry for Human (Human has no ancestries)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'human',
                humanStatBonuses: ['Power', 'Fitness'],
                ancestry: 'Bearfolk',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/belongs to chimera/);
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 2 — stat arrays
    // ─────────────────────────────────────────────────────────────────────
    describe('step 2: stat arrays', () => {
        it('accepts the rulebook example main array (Power 4 / Focus 3 / Agility 5 / Toughness 4)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBeUndefined();
            expect(data.success).toBe(true);
        });

        it('rejects an illegal main stat array', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: { power: 5, focus: 5, agility: 4, toughness: 3 },
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/Main stats/);
            expect(data.message).toMatch(/canon array/);
        });

        it('rejects an illegal sub stat array', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: { fitness: 5, cunning: 4, reason: 4, awareness: 3, presence: 2 },
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/Sub stats/);
        });

        it('requires sub stats for PCs', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/Sub stats/);
        });

        it('allowCustomStats bypasses array enforcement', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                allowCustomStats: true,
                mainStats: { power: 3, focus: 2, agility: 4, toughness: 3 },
                subStats: { fitness: 2, cunning: 2, reason: 2, awareness: 2, presence: 2 },
            });
            expect(data.success).toBe(true);
            expect(data.mainStats).toEqual({ power: 3, focus: 2, agility: 4, toughness: 4 }); // +1 Toughness
        });

        it('non-pc unitTier bypasses array enforcement (enemies like Hobgoblin presets)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                unitTier: 'grunt',
                characterType: 'enemy',
                mainStats: { power: 3, focus: 2, agility: 4, toughness: 3 },
                subStats: { fitness: 2, cunning: 2, reason: 2, awareness: 2, presence: 2 },
            });
            expect(data.success).toBe(true);
            expect(data.unitTier).toBe('grunt');
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 3 — derived stats
    // ─────────────────────────────────────────────────────────────────────
    describe('step 3: derived stats', () => {
        it('computes canon derived stats from post-bonus stats', async () => {
            // Chimera: Toughness 4 -> 5. All other stats stay at base.
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.derivedStats).toMatchObject({
                maxHp: 70,          // 20 + 5*10
                maxMana: 10,        // 6 + Power 4
                maxAp: 4,
                maxRp: 7,           // 2 + Agility 5
                evasion: 12,        // 7 + Agility 5
                dodgeEvasion: 25,   // 20 + Agility 5
                guard: 5,           // equipment 0 + Toughness 5
                blockGuard: 10,     // 2 x Toughness 5
                potency: 14,        // 11 + Focus 3
                saveBonus: 5,       // Toughness
                initiativeBonus: 5, // Agility
                speed: 20,
                burdenLimit: 10,
                astraResistance: 0, // spirit core 0
            });
            // Starting HP/mana equal their maxima.
            expect(data.hp).toBe(70);
            expect(data.mana).toBe(10);
        });

        it('grunts get 2 AP / 1 RP', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                unitTier: 'grunt',
                mainStats: { power: 3, focus: 2, agility: 4, toughness: 3 },
                subStats: { fitness: 2, cunning: 2, reason: 2, awareness: 2, presence: 2 },
            });
            expect(data.derivedStats.maxAp).toBe(2);
            expect(data.derivedStats.maxRp).toBe(1);
            expect(data.derivedStats.maxHp).toBe(60); // 20 + 4*10 (3 + 1 Chimera Toughness)
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 4 — starting skills & expertises
    // ─────────────────────────────────────────────────────────────────────
    describe('step 4: starting skills & expertises', () => {
        it('accepts a 10-point skill allocation', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                skills: { athletics: 5, stealth: 5 },
            });
            expect(data.success).toBe(true);
            expect(data.skills).toEqual({ athletics: 5, stealth: 5 });
        });

        it('accepts expertise at 2x cost (5 skill points + 10 expertise points = 10)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                skills: { perception: 5 },
                expertises: [{ skill: 'perception', topic: 'Forests', points: 10 }],
            });
            expect(data.success).toBe(true);
            expect(data.expertises).toEqual([{ skill: 'perception', topic: 'Forests', points: 10 }]);
        });

        it('rejects an allocation over the 10-point pool', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                skills: { athletics: 10, stealth: 5 },
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/exceeds the 10 starting points/);
        });

        it('rejects expertise on a gathering skill (no possible expertises)', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                expertises: [{ skill: 'mining', topic: 'iron', points: 2 }],
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/gathering/);
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 5 — starting resources
    // ─────────────────────────────────────────────────────────────────────
    describe('step 5: starting resources', () => {
        it('grants new PCs 300 breakthrough / 1000 exp / 3 IP / 3000 Clim', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.creationBreakthroughExp).toBe(300);
            expect(data.exp).toBe(1000);
            expect(data.interludePoints).toBe(3);
            expect(data.clim).toBe(3000);
            // "you gain 1 Errand Point (EP) whenever you gain an Interlude Point"
            expect(data.errandPoints).toBe(3);
        });

        it('honours GM overrides', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                creationBreakthroughExp: 100,
                exp: 2000,
                interludePoints: 1,
                clim: 500,
            });
            expect(data.creationBreakthroughExp).toBe(100);
            expect(data.exp).toBe(2000);
            expect(data.interludePoints).toBe(1);
            expect(data.clim).toBe(500);
            expect(data.errandPoints).toBe(1);
        });

        it('non-PC tiers start with zeroed creation pools', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                unitTier: 'grunt',
                mainStats: { power: 3, focus: 2, agility: 4, toughness: 3 },
                subStats: { fitness: 2, cunning: 2, reason: 2, awareness: 2, presence: 2 },
            });
            expect(data.creationBreakthroughExp).toBe(0);
            expect(data.exp).toBe(0);
            expect(data.interludePoints).toBe(0);
            expect(data.clim).toBe(0);
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // STEP 6 — persist & return
    // ─────────────────────────────────────────────────────────────────────
    describe('step 6: persist & return', () => {
        it('persists the Lyrian character and round-trips via CharacterRepository', async () => {
            const { data } = await createLyrian({
                primaryRace: 'chimera',
                ancestry: 'Bearfolk',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                skills: { athletics: 5, stealth: 5 },
            });
            expect(data.success).toBe(true);

            const persisted = characterRepo.findById(data.id) as any;
            expect(persisted).not.toBeNull();
            expect(persisted.primaryRace).toBe('chimera');
            expect(persisted.ancestry).toBe('bearfolk');
            expect(persisted.mainStats).toEqual({ ...BASE_MAIN, toughness: 5 });
            expect(persisted.subStats).toEqual({ ...BASE_SUB, awareness: 3 });
            expect(persisted.unitTier).toBe('pc');
            expect(persisted.skills).toEqual({ athletics: 5, stealth: 5 });
            expect(persisted.exp).toBe(1000);
            expect(persisted.clim).toBe(3000);
            expect(persisted.creationBreakthroughExp).toBe(300);
            expect(persisted.interludePoints).toBe(3);
            expect(persisted.hp).toBe(70);
            expect(persisted.maxHp).toBe(70);
            expect(persisted.mana).toBe(10);
            expect(persisted.maxMana).toBe(10);
            // Pure Lyrian character: no 5e legacy data (P3.6 sentinels round-trip).
            expect(persisted.stats).toBeUndefined();
            expect(persisted.ac).toBeUndefined();
            expect(persisted.level).toBeUndefined();
        });

        it('returns the full character + computed derivedStats in the response', async () => {
            const { data } = await createLyrian({
                primaryRace: 'fae',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.id).toBeDefined();
            expect(data.name).toBe('Lyrian Test');
            expect(data.derivedStats.evasion).toBe(13); // 7 + Agility 6 (5 + 1 Fae)
            expect(data._lyrianCreation.rulesVersion).toBe('0.13.3');
            expect(data.message).toMatch(/Created Lyrian character/);
        });
    });

    // ─────────────────────────────────────────────────────────────────────
    // Transitional fallback + tool surface
    // ─────────────────────────────────────────────────────────────────────
    describe('transitional 5e fallback', () => {
        it('keeps the legacy path when mainStats is omitted', async () => {
            const result = await handleCharacterManage({
                action: 'create',
                name: 'Old Guard',
                class: 'Fighter',
                race: 'Human',
                level: 3,
                stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 },
            }, ctx);
            const data = extractJson(result.content[0].text);
            expect(data.success).toBe(true);
            // Legacy path intact — self-contained since P12.4 (the SRD
            // species bonuses are gone; stats round-trip exactly as supplied).
            expect(data.stats).toEqual({ str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 });
            expect(data.level).toBe(3);
            expect(data.ac).toBe(12); // 10 + dex modifier
            expect(data.primaryRace).toBeUndefined();
            expect(data.mainStats).toBeUndefined();
        });

        it('top-level inputSchema declares the Lyrian create fields (withSession stripping)', () => {
            const parsed = CharacterManageTool.inputSchema.parse({
                action: 'create',
                name: 'Schema Probe',
                primaryRace: 'chimera',
                ancestry: 'Bearfolk',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
                unitTier: 'grunt',
                allowCustomStats: true,
                humanStatBonuses: ['Power', 'Fitness'],
                skills: { athletics: 5 },
                expertises: [{ skill: 'stealth', topic: 'Rooftops', points: 2 }],
                creationBreakthroughExp: 300,
                exp: 1000,
                interludePoints: 3,
                clim: 3000,
            });
            expect(parsed.primaryRace).toBe('chimera');
            expect(parsed.mainStats).toEqual(BASE_MAIN);
            expect(parsed.subStats).toEqual(BASE_SUB);
            expect(parsed.unitTier).toBe('grunt');
            expect(parsed.allowCustomStats).toBe(true);
            expect(parsed.humanStatBonuses).toEqual(['Power', 'Fitness']);
            expect(parsed.skills).toEqual({ athletics: 5 });
            expect(parsed.expertises).toEqual([{ skill: 'stealth', topic: 'Rooftops', points: 2 }]);
            expect(parsed.creationBreakthroughExp).toBe(300);
            expect(parsed.exp).toBe(1000);
            expect(parsed.interludePoints).toBe(3);
            expect(parsed.clim).toBe(3000);
        });
    });
});

// ─────────────────────────────────────────────────────────────────────────
// P3.8 — options / get / update: the Lyrian sheet read & write path
// ─────────────────────────────────────────────────────────────────────────
describe('character_manage:options — Lyrian catalog (P3.8)', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    it('returns the Lyrian v0.13.3 creation options with zero Open5e data', async () => {
        const result = await handleCharacterManage({ action: 'options' }, ctx);
        const data = extractJson(result.content[0].text);

        expect(data.success).toBe(true);
        expect(data.actionType).toBe('options');
        expect(data.provenance).toEqual(getLyrianCatalog().provenance);
        expect(data.provenance.rulesVersion).toBe('0.13.3');

        expect(data.primaryRaces).toHaveLength(5);
        expect(data.primaryRaces.map((race: { slug: string }) => race.slug).sort())
            .toEqual(['chimera', 'demon', 'fae', 'human', 'youkai']);
        expect(Object.keys(data.ancestriesByPrimaryRace).sort()).toEqual(['Chimera', 'Fae', 'Youkai']);
        expect(data.tier1Classes).toHaveLength(28);
        expect(data.tier1Classes.every((klass: { tier: number }) => klass.tier === 1)).toBe(true);
        expect(data.breakthroughs).toHaveLength(90);
        expect(data.keywords).toHaveLength(92);
        expect(data.weaponGroups.map((group: { name: string }) => group.name).sort()).toEqual([
            'Artisan Weapons', 'Channeling Weapons', 'Melee Weapons', 'Ranged Weapons', 'Specialized Weapons',
        ]);
        expect(data.armorTypes.map((armor: { name: string }) => armor.name).sort()).toEqual([
            'Greatshield', 'Heavy', 'Light', 'Medium', 'Shield',
        ]);

        // Zero Open5e data (ADR-006 clean break).
        expect(data.classes).toBeUndefined();
        expect(data.species).toBeUndefined();
        expect(data.backgrounds).toBeUndefined();
        expect(data.skills).toBeUndefined();
        expect(data.languages).toBeUndefined();
        expect(data.alignments).toBeUndefined();
    });

    it('filters by category and query', async () => {
        const result = await handleCharacterManage(
            { action: 'options', category: 'classes', query: 'fighter' }, ctx);
        const data = extractJson(result.content[0].text);

        expect(data.tier1Classes).toHaveLength(1);
        expect(data.tier1Classes[0]).toMatchObject({ name: 'Fighter', tier: 1 });
        expect(data.primaryRaces).toBeUndefined();
        expect(data.breakthroughs).toBeUndefined();
    });
});

describe('character_manage:get / update — Lyrian sheet (P3.8)', () => {
    let db: ReturnType<typeof getDb>;
    let characterRepo: CharacterRepository;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        characterRepo = new CharacterRepository(db);
    });

    async function createTestPc(): Promise<any> {
        const { data } = await createLyrian({
            primaryRace: 'chimera',
            ancestry: 'Bearfolk',
            mainStats: BASE_MAIN,
            subStats: BASE_SUB,
            skills: { athletics: 5 },
        });
        expect(data.success).toBe(true);
        return data;
    }

    it('get returns every Lyrian field plus recomputed derived stats', async () => {
        const created = await createTestPc();
        const result = await handleCharacterManage({ action: 'get', characterId: created.id }, ctx);
        const data = extractJson(result.content[0].text);

        expect(data.primaryRace).toBe('chimera');
        expect(data.ancestry).toBe('bearfolk');
        expect(data.mainStats).toEqual({ ...BASE_MAIN, toughness: 5 });
        expect(data.subStats).toEqual({ ...BASE_SUB, awareness: 3 });
        expect(data.unitTier).toBe('pc');
        expect(data.spiritCore).toBe(0);
        expect(data.exp).toBe(1000);
        expect(data.storedExp).toBe(0);
        expect(data.skyboundCompleted).toBe(false);
        expect(data.mana).toBe(10);
        expect(data.maxMana).toBe(10);
        expect(data.tempHp).toBe(0);
        expect(data.tempMana).toBe(0);
        expect(data.interludePoints).toBe(3);
        expect(data.errandPoints).toBe(3);
        expect(data.skills).toEqual({ athletics: 5 });
        expect(data.expertises).toEqual([]);
        expect(data.elementalMasteries).toEqual([]);
        expect(data.injuries).toEqual([]);
        expect(data.starvationLevel).toBe(0);
        expect(data.astraCorruptionLevel).toBe(0);
        expect(data.burdenLimit).toBe(10);
        expect(data.clim).toBe(3000);

        // Derived stats recomputed on read (P3.2 engine wired in P3.8).
        expect(data.derivedStats).toMatchObject({
            maxHp: 70,
            maxMana: 10,
            maxAp: 4,
            maxRp: 7,
            evasion: 12,
            dodgeEvasion: 25,
            guard: 5,
            blockGuard: 10,
            potency: 14,
            saveBonus: 5,
            initiativeBonus: 5,
            speed: 20,
            astraResistance: 0,
        });
    });

    it('get renders the Lyrian sheet with zero 5e terminology', async () => {
        const created = await createTestPc();
        const result = await handleCharacterManage({ action: 'get', characterId: created.id }, ctx);
        const text = result.content[0].text;

        expect(text).toContain('Main Stats');
        expect(text).toContain('Derived Stats');
        expect(text).toContain('Clim');
        expect(text).not.toMatch(/\bAC\b/);
        expect(text).not.toMatch(/\bSTR\b|\bDEX\b|\bCON\b/);
        expect(text).not.toMatch(/spell slots?/i);
        expect(text).not.toMatch(/\bgold\b/i);
    });

    it('update persists Lyrian fields and recomputes derived stats', async () => {
        const created = await createTestPc();
        const result = await handleCharacterManage({
            action: 'update',
            characterId: created.id,
            spiritCore: 1200,
            exp: 2500,
            storedExp: 250,
            skyboundCompleted: true,
            mana: 12,
            maxMana: 14,
            tempHp: 5,
            tempMana: 3,
            interludePoints: 1,
            errandPoints: 4,
            clim: 750,
            elementalMasteries: ['fire'],
            injuries: [
                { id: 'a1000000-0000-4000-8000-000000000001', type: 'head', name: 'Head Injury', effect: 'You receive 1 less AP on your turn.' },
                { id: 'a2000000-0000-4000-8000-000000000002', type: 'muscle', name: 'Muscle Injury', effect: 'You have 2 less RP.' },
            ],
            starvationLevel: 1,
            astraCorruptionLevel: 5,
            burdenLimit: 8,
        }, ctx);
        const data = extractJson(result.content[0].text);

        expect(data.success).toBe(true);
        expect(data.spiritCore).toBe(1200);
        expect(data.exp).toBe(2500);
        expect(data.storedExp).toBe(250);
        expect(data.skyboundCompleted).toBe(true);
        expect(data.mana).toBe(12);
        expect(data.maxMana).toBe(14);
        expect(data.tempHp).toBe(5);
        expect(data.tempMana).toBe(3);
        expect(data.interludePoints).toBe(1);
        expect(data.errandPoints).toBe(4);
        // Clim mirrors into the currency column (P3.6 invariant).
        expect(data.clim).toBe(750);
        expect(data.currency).toEqual({ clim: 750 });
        expect(data.elementalMasteries).toEqual(['fire']);
        expect(data.injuries).toHaveLength(2);
        expect(data.starvationLevel).toBe(1);
        expect(data.astraCorruptionLevel).toBe(5);

        // Recomputed post-update: starvation -1 + Astra stage 5 (-1 main
        // stats, Weakened, Speed halved), Head injury, Muscle injury.
        expect(data.derivedStats.effectiveStats).toEqual({
            power: 2, focus: 1, agility: 3, toughness: 3,
            fitness: 4, cunning: 3, reason: 2, awareness: 2, presence: 0,
        });
        expect(data.derivedStats).toMatchObject({
            maxHp: 50,          // 20 + Toughness 3 x 10
            maxMana: 8,         // 6 + Power 2
            maxAp: 2,           // Weakened caps AP at 2 (Head injury also applied)
            maxRp: 1,           // Weakened caps RP at 1 (Muscle injury also applied)
            evasion: 10,        // 7 + Agility 3
            guard: 3,
            blockGuard: 6,
            potency: 12,        // 11 + Focus 1
            saveBonus: 3,
            initiativeBonus: 3,
            speed: 10,          // Astra stage 5 halves Speed
            astraResistance: 2, // floor(1200 / 500)
        });

        // Persisted round-trip (Unit-of-Work committed).
        const persisted = characterRepo.findById(created.id) as Record<string, unknown>;
        expect(persisted.spiritCore).toBe(1200);
        expect(persisted.clim).toBe(750);
        expect(persisted.currency).toEqual({ clim: 750 });
        expect(persisted.starvationLevel).toBe(1);
        expect(persisted.astraCorruptionLevel).toBe(5);
        expect(persisted.burdenLimit).toBe(8);
        expect(persisted.injuries).toHaveLength(2);

        // The update response renders the post-update Lyrian sheet.
        expect(result.content[0].text).toContain('Main Stats');
    });

    it('update maps the full injury table onto derived stats (P1-5)', async () => {
        const created = await createTestPc();
        const result = await handleCharacterManage({
            action: 'update',
            characterId: created.id,
            injuries: [
                { id: 'b1000000-0000-4000-8000-000000000001', type: 'leg', name: 'Leg Injury', effect: 'Your movement speed is reduced by 10.' },
                { id: 'b2000000-0000-4000-8000-000000000002', type: 'foot', name: 'Foot Injury', effect: 'Your movement speed is reduced by 5.' },
                { id: 'b3000000-0000-4000-8000-000000000003', type: 'wound', name: 'Wound Injury', effect: 'Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2.' },
                { id: 'b4000000-0000-4000-8000-000000000004', type: 'eye', name: 'Eye Injury', effect: 'Reduces any sight-related checks by 10 and reduces your hit rate by 3.' },
                { id: 'b5000000-0000-4000-8000-000000000005', type: 'main_hand', name: 'Main Hand Injury', effect: 'Your main hand becomes broken.' },
            ],
        }, ctx);
        const data = extractJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.injuries).toHaveLength(5);
        // createTestPc: Agility 5 → base Evasion 12, base Speed 20.
        expect(data.derivedStats).toMatchObject({
            speed: 5,               // 20 - 10 (Leg) - 5 (Foot)
            evasion: 10,            // 7 + Agility 5 - 2 (Wound)
            incomingDamageBonus: 1, // Wound
            accuracyPenalty: 3,     // Eye
            sightCheckPenalty: 10,  // Eye
            mainHandInjured: true,  // Main Hand
            offHandInjured: false,
        });
    });

    it('starvation reduces initiative and the burden limit on the sheet (H2-20 sheet side)', async () => {
        const created = await createTestPc();
        const baseline = await handleCharacterManage({ action: 'get', characterId: created.id }, ctx);
        const base = extractJson(baseline.content[0].text).derivedStats;
        // createTestPc: Agility 5 → base initiative 5; not starving.
        expect(base.initiativeBonus).toBe(5);
        expect(base.burdenLimit).toBe(10);

        const result = await handleCharacterManage({
            action: 'update', characterId: created.id, starvationLevel: 1,
        }, ctx);
        const data = extractJson(result.content[0].text);
        // Each starvation level is -1 to every stat: initiative = Agility - 1,
        // Burden Limit 10 - 5 (RB L1522), effective stats all -1.
        expect(data.derivedStats.initiativeBonus).toBe(4);
        expect(data.derivedStats.burdenLimit).toBe(5);
        for (const stat of Object.keys(data.derivedStats.effectiveStats)) {
            expect(data.derivedStats.effectiveStats[stat]).toBe(base.effectiveStats[stat] - 1);
        }
    });

    it('update validates race/ancestry pairing and stores catalog slugs', async () => {
        const created = await createTestPc();

        const ok = await handleCharacterManage({
            action: 'update', characterId: created.id, primaryRace: 'fae', ancestry: 'Anubis',
        }, ctx);
        const okData = extractJson(ok.content[0].text);
        expect(okData.success).toBe(true);
        expect(okData.primaryRace).toBe('fae');
        expect(okData.race).toBe('Fae');
        expect(okData.ancestry).toBe('anubis');

        // Bearfolk/Anubis belong to Fae — pairing with Chimera is illegal.
        const bad = await handleCharacterManage({
            action: 'update', characterId: created.id, primaryRace: 'chimera', ancestry: 'Anubis',
        }, ctx);
        expect(extractJson(bad.content[0].text).message).toMatch(/belongs to fae/i);
    });

    it('update enforces skill caps at the effective Spirit Core', async () => {
        const created = await createTestPc();

        const over = await handleCharacterManage({
            action: 'update', characterId: created.id, skills: { athletics: 16 },
        }, ctx);
        expect(extractJson(over.content[0].text).message).toMatch(/exceed the cap of 15/);

        // Spirit Core 5000 raises the main-skill cap to 20.
        const atCap = await handleCharacterManage({
            action: 'update', characterId: created.id, spiritCore: 5000, skills: { athletics: 20 },
        }, ctx);
        const atCapData = extractJson(atCap.content[0].text);
        expect(atCapData.success).toBe(true);
        expect(atCapData.skills).toEqual({ athletics: 20 });
        expect(atCapData.derivedStats.astraResistance).toBe(10); // floor(5000 / 500)
    });

    it('get on a legacy 5e character keeps the 5e shape (no derivedStats)', async () => {
        const created = await handleCharacterManage({
            action: 'create',
            name: 'Old Guard',
            class: 'Fighter',
            race: 'Human',
            level: 3,
            stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 },
        }, ctx);
        const createdData = extractJson(created.content[0].text);

        const result = await handleCharacterManage({ action: 'get', characterId: createdData.id }, ctx);
        const data = extractJson(result.content[0].text);
        expect(data.mainStats).toBeUndefined();
        expect(data.derivedStats).toBeUndefined();
        expect(data.level).toBe(3);
        // Legacy rendering stays on the 5e sheet.
        expect(result.content[0].text).toContain('AC');
    });

    it('get applies equipped Lyrian armor and shield modifiers to derivedStats (BUG-03)', async () => {
        const { handleItemManage } = await import('../../src/server/consolidated/item-manage.js');
        const { handleInventoryManage } = await import('../../src/server/consolidated/inventory-manage.js');

        const created = await createTestPc();
        const before = extractJson((await handleCharacterManage({
            action: 'get', characterId: created.id,
        }, ctx)).content[0].text).derivedStats;

        const armorId = extractJson((await handleItemManage({
            action: 'materialize', sourceKey: 'armor--medium-',
        }, ctx)).content[0].text).item.id;
        const shieldId = extractJson((await handleItemManage({
            action: 'materialize', sourceKey: 'shield',
        }, ctx)).content[0].text).item.id;

        await handleInventoryManage({ action: 'give', characterId: created.id, itemId: armorId, quantity: 1 }, ctx);
        await handleInventoryManage({ action: 'give', characterId: created.id, itemId: shieldId, quantity: 1 }, ctx);
        await handleInventoryManage({ action: 'equip', characterId: created.id, itemId: armorId, slot: 'armor' }, ctx);
        await handleInventoryManage({ action: 'equip', characterId: created.id, itemId: shieldId, slot: 'offhand' }, ctx);

        const after = extractJson((await handleCharacterManage({
            action: 'get', characterId: created.id,
        }, ctx)).content[0].text).derivedStats;

        expect(after.guard).toBe(before.guard + 2);
        expect(after.initiativeBonus).toBe(before.initiativeBonus - 2);
        expect(after.evasion).toBe(before.evasion - 4);
        expect(after.dodgeEvasion).toBe(before.dodgeEvasion - 4);
        expect(after.blockGuard).toBe(before.blockGuard + 8 + 4);
    });

    it('AF-07: the sheet consults persisted armor proficiencies for equipped armor', async () => {
        const { handleItemManage } = await import('../../src/server/consolidated/item-manage.js');
        const { handleInventoryManage } = await import('../../src/server/consolidated/inventory-manage.js');

        const created = await createTestPc();
        const armorId = extractJson((await handleItemManage({
            action: 'materialize', sourceKey: 'armor--medium-',
        }, ctx)).content[0].text).item.id;
        await handleInventoryManage({ action: 'give', characterId: created.id, itemId: armorId, quantity: 1 }, ctx);
        await handleInventoryManage({ action: 'equip', characterId: created.id, itemId: armorId, slot: 'armor' }, ctx);

        // Baseline: armorProficiencies [] (the create default) stays proficient.
        const proficient = extractJson((await handleCharacterManage({
            action: 'get', characterId: created.id,
        }, ctx)).content[0].text).derivedStats;

        // Record proficiency in Light ONLY — the worn Medium armor is unproficient.
        await handleCharacterManage({
            action: 'update', characterId: created.id, armorProficiencies: ['Light'],
        }, ctx);
        const unproficient = extractJson((await handleCharacterManage({
            action: 'get', characterId: created.id,
        }, ctx)).content[0].text).derivedStats;

        // RB "Proficiency": unproficient armor lowers guard by 1 and raises the
        // Evasion penalty by 1 (Medium: guard 2, evasion penalty 4).
        expect(unproficient.guard).toBe(proficient.guard - 1);
        expect(unproficient.evasion).toBe(proficient.evasion - 1);
        expect(unproficient.dodgeEvasion).toBe(proficient.dodgeEvasion - 1);
    });

    it('AF-08: the sheet honors a persisted burden_limit override (not hardcoded 10)', async () => {
        const { computeLyrianBurdenSummary } = await import('../../src/engine/lyrian/burden.js');

        const created = await createTestPc();
        // Baseline: the canon limit is 10.
        const baseline = extractJson((await handleCharacterManage({
            action: 'get', characterId: created.id,
        }, ctx)).content[0].text).derivedStats;
        expect(baseline.burdenLimit).toBe(10);

        // Override the limit to 15; computeLyrianSheetDerivedStats must use it.
        const result = await handleCharacterManage({
            action: 'update', characterId: created.id, burdenLimit: 15,
        }, ctx);
        const data = extractJson(result.content[0].text);
        expect(data.burdenLimit).toBe(15);
        expect(data.derivedStats.burdenLimit).toBe(15);

        // RB: over the limit = Rooted. At limit 15 a 12-burden load is NOT
        // over-burdened (a hardcoded 10 would call 12 over and Root the PC).
        const load = [{ name: 'Boulder', quantity: 1, burden: 12 }];
        expect(computeLyrianBurdenSummary(load, data.derivedStats.burdenLimit).appliesRooted).toBe(false);
        expect(computeLyrianBurdenSummary(load, 10).appliesRooted).toBe(true);
    });
});