/**
 * P3.7 — Lyrian Chronicles v0.13.3 6-step character creation
 * through character_manage:create.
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
            // Legacy path intact, including the 5e Human species +1-all bonus.
            expect(data.stats).toEqual({ str: 17, dex: 15, con: 15, int: 11, wis: 13, cha: 11 });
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