
import * as fs from 'fs';
import { initDB } from '../../src/storage/db';
import { migrate } from '../../src/storage/migrations';
import { CharacterRepository } from '../../src/storage/repos/character.repo';
import type { Character, NPC } from '../../src/schema/character';
import { FIXED_TIMESTAMP } from '../fixtures.js';

const TEST_DB_PATH = 'test-character-repo.db';

describe('CharacterRepository', () => {
    let db: ReturnType<typeof initDB>;
    let repo: CharacterRepository;

    beforeEach(() => {
        if (fs.existsSync(TEST_DB_PATH)) {
            fs.unlinkSync(TEST_DB_PATH);
        }
        db = initDB(TEST_DB_PATH);
        migrate(db);
        repo = new CharacterRepository(db);
    });

    afterEach(() => {
        db.close();
        if (fs.existsSync(TEST_DB_PATH)) {
            fs.unlinkSync(TEST_DB_PATH);
        }
    });

    it('should create and retrieve a character', () => {
        const character: Character = {
            id: 'char-1',
            name: 'Hero',
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 20,
            maxHp: 20,
            ac: 15,
            level: 1,
            characterType: 'pc',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };

        repo.create(character);

        const retrieved = repo.findById('char-1');
        // Use toMatchObject since repository adds spellcasting defaults
        expect(retrieved).toMatchObject(character);
    });

    it('should create and retrieve an NPC', () => {
        const npc: NPC = {
            id: 'npc-1',
            name: 'Guard',
            stats: { str: 12, dex: 10, con: 12, int: 10, wis: 10, cha: 10 },
            hp: 15,
            maxHp: 15,
            ac: 16,
            level: 2,
            characterType: 'pc',
            factionId: 'guards',
            behavior: 'aggressive',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };

        repo.create(npc);

        const retrieved = repo.findById('npc-1') as NPC;
        // Use toMatchObject since repository adds spellcasting defaults
        expect(retrieved).toMatchObject(npc);
        expect(retrieved.factionId).toBe('guards');
    });

    it('should update a character', () => {
        const character: Character = {
            id: 'char-1',
            name: 'Hero',
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 20,
            maxHp: 20,
            ac: 15,
            level: 1,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };

        repo.create(character);

        const updated = repo.update('char-1', { hp: 15, level: 2 });
        expect(updated).not.toBeNull();
        expect(updated?.hp).toBe(15);
        expect(updated?.level).toBe(2);
        expect(updated?.updatedAt).not.toBe(FIXED_TIMESTAMP); // Should update timestamp

        const retrieved = repo.findById('char-1');
        expect(retrieved?.hp).toBe(15);
        expect(retrieved?.level).toBe(2);
    });

    it('should find all characters', () => {
        const c1: Character = {
            id: 'c1', name: 'C1', stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 10, maxHp: 10, ac: 10, level: 1, createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };
        const c2: Character = {
            id: 'c2', name: 'C2', stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 10, maxHp: 10, ac: 10, level: 1, createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };

        repo.create(c1);
        repo.create(c2);

        const all = repo.findAll();
        expect(all).toHaveLength(2);
        expect(all.map(c => c.id).sort()).toEqual(['c1', 'c2']);
    });

    // EDGE-003: Character name length limits
    it('EDGE-003: should reject empty character names', () => {
        const character: Character = {
            id: 'edge-empty',
            name: '',  // Empty name - should be rejected
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 10, maxHp: 10, ac: 10, level: 1,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };

        expect(() => repo.create(character)).toThrow();
    });

    it('EDGE-003: should reject excessively long character names', () => {
        const longName = 'A'.repeat(200);  // 200 chars - too long
        const character: Character = {
            id: 'edge-long',
            name: longName,
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 10, maxHp: 10, ac: 10, level: 1,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };

        expect(() => repo.create(character)).toThrow('Character name cannot exceed 100 characters');
    });

    it('EDGE-003: should accept character names up to 100 characters', () => {
        const maxName = 'A'.repeat(100);  // Exactly 100 chars - should work
        const character: Character = {
            id: 'edge-max',
            name: maxName,
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 10, maxHp: 10, ac: 10, level: 1,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };

        repo.create(character);
        const retrieved = repo.findById('edge-max');
        expect(retrieved?.name).toBe(maxName);
    });

    // The characters table has had an `xp` column since the XP-system migration,
    // but the repository never read or wrote it: create/update omitted the column
    // and rowToCharacter never mapped it, so CharacterSchema's `.default(0)`
    // silently re-synthesized 0 on every read. update() still *returned* the
    // merged in-memory object, so callers saw their own value echoed back and
    // only noticed on the next get.
    describe('xp persistence', () => {
        const baseCharacter = (id: string, xp?: number): Character => ({
            id,
            name: 'Adventurer',
            stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
            hp: 20, maxHp: 20, ac: 15, level: 1,
            ...(xp === undefined ? {} : { xp }),
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        } as Character);

        it('persists xp supplied at create time', () => {
            repo.create(baseCharacter('xp-create', 250));

            expect(repo.findById('xp-create')?.xp).toBe(250);
        });

        it('defaults xp to 0 when omitted at create time', () => {
            repo.create(baseCharacter('xp-default'));

            expect(repo.findById('xp-default')?.xp).toBe(0);
        });

        it('persists xp through update instead of resetting it to 0', () => {
            repo.create(baseCharacter('xp-update', 0));

            const returned = repo.update('xp-update', { xp: 500 });

            // The echoed response and the stored row must agree — the original
            // bug returned 500 here while writing nothing.
            expect(returned?.xp).toBe(500);
            expect(repo.findById('xp-update')?.xp).toBe(500);
        });

        it('leaves xp untouched when an unrelated field is updated', () => {
            repo.create(baseCharacter('xp-untouched', 1200));

            repo.update('xp-untouched', { hp: 12 });

            const retrieved = repo.findById('xp-untouched');
            expect(retrieved?.hp).toBe(12);
            expect(retrieved?.xp).toBe(1200);
        });
    });

    // ==========================================================================
    // P3.6 (ADR-006): Lyrian Chronicles v0.13.3 character persistence.
    // Pure Lyrian characters carry zero 5e legacy fields; legacy Phase 5-11
    // characters must keep hydrating exactly as before.
    // ==========================================================================
    describe('Lyrian Chronicles persistence (P3.6)', () => {
        const INJURY_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
        const MUSCLE_INJURY = {
            id: INJURY_ID,
            type: 'muscle' as const,
            name: 'Muscle Injury',
            effect: 'You have 2 less RP.',
            severity: 1,
        };

        // A pure Lyrian character: creation-chosen stats, race/ancestry,
        // progression, resources, skills/expertises and condition tracking —
        // and NO stats/ac/level/spellSlots/pactMagicSlots/legendaryActions.
        const lyrianCharacter = (id: string, overrides: Partial<Character> = {}): Character => ({
            id,
            name: 'Lyrian Adventurer',
            hp: 24,
            maxHp: 24,
            characterType: 'pc',
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
            primaryRace: 'youkai',
            ancestry: 'Kitsune',
            unitTier: 'pc',
            spiritCore: 300,
            exp: 1250,
            storedExp: 0,
            skyboundCompleted: false,
            mana: 11,
            maxMana: 11,
            tempHp: 4,
            tempMana: 2,
            interludePoints: 3,
            errandPoints: 3,
            skills: { athletics: 3, survival: 2, perception: 1 },
            expertises: [{ skill: 'survival', topic: 'Forests', points: 2 }],
            elementalMasteries: ['fire', 'wind'],
            injuries: [MUSCLE_INJURY],
            starvationLevel: 1,
            hasEatenForMana: true,
            astraCorruptionLevel: 2,
            burdenLimit: 5,
            clim: 42,
            creationBreakthroughExp: 0,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
            ...overrides,
        } as Character);

        it('round-trips a pure Lyrian PC through create/findById', () => {
            repo.create(lyrianCharacter('lyric-pc'));

            const retrieved = repo.findById('lyric-pc') as Character;

            expect(retrieved).toMatchObject({
                id: 'lyric-pc',
                name: 'Lyrian Adventurer',
                hp: 24,
                maxHp: 24,
                mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
                subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
                primaryRace: 'youkai',
                ancestry: 'Kitsune',
                unitTier: 'pc',
                spiritCore: 300,
                exp: 1250,
                storedExp: 0,
                skyboundCompleted: false,
                mana: 11,
                maxMana: 11,
                tempHp: 4,
                tempMana: 2,
                interludePoints: 3,
                errandPoints: 3,
                skills: { athletics: 3, survival: 2, perception: 1 },
                expertises: [{ skill: 'survival', topic: 'Forests', points: 2 }],
                elementalMasteries: ['fire', 'wind'],
                injuries: [MUSCLE_INJURY],
                starvationLevel: 1,
                hasEatenForMana: true,
                astraCorruptionLevel: 2,
                burdenLimit: 5,
                clim: 42,
                creationBreakthroughExp: 0,
            });

            // Zero 5e legacy data: those fields must hydrate as undefined.
            expect(retrieved.stats).toBeUndefined();
            expect(retrieved.ac).toBeUndefined();
            expect(retrieved.level).toBeUndefined();
            expect(retrieved.spellSlots).toBeUndefined();
            expect(retrieved.pactMagicSlots).toBeUndefined();
            expect(retrieved.legendaryActions).toBeUndefined();
        });

        it('supports every unit tier: pc, heroic, boss, grunt', () => {
            const tiers = ['pc', 'heroic', 'boss', 'grunt'] as const;
            for (const tier of tiers) {
                repo.create(lyrianCharacter(`tier-${tier}`, {
                    unitTier: tier,
                    // Grunts read as enemies in the legacy character_type column.
                    characterType: tier === 'grunt' ? 'enemy' : 'pc',
                }));
            }

            for (const tier of tiers) {
                expect((repo.findById(`tier-${tier}`) as Character).unitTier).toBe(tier);
            }
        });

        it('findAll returns all tiers with unit_tier intact and the legacy filter working', () => {
            repo.create(lyrianCharacter('all-pc', { unitTier: 'pc' }));
            repo.create(lyrianCharacter('all-heroic', { unitTier: 'heroic' }));
            repo.create(lyrianCharacter('all-boss', { unitTier: 'boss' }));
            repo.create(lyrianCharacter('all-grunt', { unitTier: 'grunt', characterType: 'enemy' }));

            const all = repo.findAll();
            expect(all).toHaveLength(4);
            expect(Object.fromEntries(all.map(c => [c.id, c.unitTier]))).toEqual({
                'all-pc': 'pc',
                'all-heroic': 'heroic',
                'all-boss': 'boss',
                'all-grunt': 'grunt',
            });

            // The legacy characterType filter keeps working alongside unit_tier.
            expect(repo.findAll({ characterType: 'pc' })).toHaveLength(3);
            expect(repo.findAll({ characterType: 'enemy' })).toHaveLength(1);
        });

        it('round-trips Lyrian fields through update()', () => {
            repo.create(lyrianCharacter('lyric-update'));

            const returned = repo.update('lyric-update', {
                exp: 5000,
                storedExp: 250,
                mana: 3,
                skyboundCompleted: true,
                hasEatenForMana: false,
                interludePoints: 0,
                errandPoints: 5,
                injuries: [{
                    id: '9c5b94b0-9134-4e89-b6cb-aa96db988051',
                    type: 'head' as const,
                    name: 'Head Injury',
                    effect: 'You receive 1 less AP on your turn.',
                }],
            });

            expect(returned?.exp).toBe(5000);
            expect(returned?.storedExp).toBe(250);
            expect(returned?.skyboundCompleted).toBe(true);

            const retrieved = repo.findById('lyric-update') as Character;
            expect(retrieved.exp).toBe(5000);
            expect(retrieved.storedExp).toBe(250);
            expect(retrieved.mana).toBe(3);
            expect(retrieved.skyboundCompleted).toBe(true);
            expect(retrieved.hasEatenForMana).toBe(false);
            expect(retrieved.interludePoints).toBe(0);
            expect(retrieved.errandPoints).toBe(5);
            expect(retrieved.injuries).toHaveLength(1);
            expect(retrieved.injuries[0].type).toBe('head');

            // Untouched Lyrian fields survive the update (one writer per table:
            // update() re-persists the merged character, they must not drift).
            expect(retrieved.mainStats).toEqual({ power: 5, focus: 4, agility: 4, toughness: 3 });
            expect(retrieved.primaryRace).toBe('youkai');
            expect(retrieved.ancestry).toBe('Kitsune');
            expect(retrieved.skills).toEqual({ athletics: 3, survival: 2, perception: 1 });
            expect(retrieved.expertises).toEqual([{ skill: 'survival', topic: 'Forests', points: 2 }]);
        });

        it('persists Lyrian fields when an unrelated field is updated', () => {
            repo.create(lyrianCharacter('lyric-untouched', { exp: 800 }));

            repo.update('lyric-untouched', { hp: 12 });

            const retrieved = repo.findById('lyric-untouched') as Character;
            expect(retrieved.hp).toBe(12);
            expect(retrieved.exp).toBe(800);
            expect(retrieved.mainStats).toEqual({ power: 5, focus: 4, agility: 4, toughness: 3 });
            expect(retrieved.mana).toBe(11);
        });

        // PT2-FIX-A — V2-04: the playtest reported character_manage update
        // {clim} resetting interlude_points/errand_points to 0 via Zod
        // defaults. update() spreads the hydrated row under the partial, so
        // the defaults must never fire for present keys — pin it.
        it('V2-04: a partial clim update preserves interlude/errand points', () => {
            repo.create(lyrianCharacter('v2-04-ip-ep', {
                interludePoints: 2,
                errandPoints: 2,
                clim: 3000,
                currency: { clim: 3000 }
            }));

            const returned = repo.update('v2-04-ip-ep', { clim: 1500 });

            expect(returned?.clim).toBe(1500);
            const retrieved = repo.findById('v2-04-ip-ep') as Character;
            expect(retrieved.interludePoints).toBe(2);
            expect(retrieved.errandPoints).toBe(2);
            expect(retrieved.clim).toBe(1500);
            // Untouched Lyrian fields survive too (one writer per table).
            expect(retrieved.exp).toBe(1250);
            expect(retrieved.spiritCore).toBe(300);
            expect(retrieved.mana).toBe(11);
            expect(retrieved.mainStats).toEqual({ power: 5, focus: 4, agility: 4, toughness: 3 });
        });

        it('keeps legacy 5e hydration intact for Phase 5-11 characters', () => {
            const legacy: Character = {
                id: 'legacy-5e',
                name: 'Old Guard',
                stats: { str: 16, dex: 12, con: 14, int: 10, wis: 11, cha: 9 },
                hp: 30,
                maxHp: 30,
                ac: 17,
                level: 3,
                characterType: 'pc',
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            };
            repo.create(legacy);

            const retrieved = repo.findById('legacy-5e') as Character;
            expect(retrieved.stats).toEqual({ str: 16, dex: 12, con: 14, int: 10, wis: 11, cha: 9 });
            expect(retrieved.ac).toBe(17);
            expect(retrieved.level).toBe(3);

            // Lyrian columns fall back to canon defaults for legacy rows.
            expect(retrieved.unitTier).toBe('pc');
            expect(retrieved.mainStats).toBeUndefined();
            expect(retrieved.subStats).toBeUndefined();
            expect(retrieved.primaryRace).toBeUndefined();
            expect(retrieved.ancestry).toBeUndefined();
            expect(retrieved.exp).toBe(0);
            expect(retrieved.burdenLimit).toBe(10);
        });

        it('updateCurrency keeps the scalar clim mirror in sync', () => {
            repo.create(lyrianCharacter('lyric-clim', { clim: 10 }));

            repo.updateCurrency('lyric-clim', { clim: 25 });

            const retrieved = repo.findById('lyric-clim') as Character;
            expect(retrieved.currency).toEqual({ clim: 25 });
            expect(retrieved.clim).toBe(25);
        });

        it('updateCurrency bumps updated_at (Ponytail #20)', () => {
            repo.create(lyrianCharacter('lyric-stale', { clim: 10 }));
            const before = (repo.findById('lyric-stale') as Character).updatedAt;

            repo.updateCurrency('lyric-stale', { clim: 25 });

            const after = repo.findById('lyric-stale') as Character;
            expect(after.clim).toBe(25);
            // The row must not go stale — updated_at is bumped (ISO, matching
            // CharacterSchema's z.string().datetime() round-trip).
            expect(after.updatedAt).not.toBe(before);
            expect(after.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
        });

        // ==========================================================================
        // H2-3: Negative HP persistence (Downed / Mortally Wounded band).
        // Canon HP goes negative — Downed at 0 HP, Mortally Wounded down to
        // -maxHp (RB L710; evaluateDownedState computes hp <= -maxHp). The
        // characters table must persist that band: update() re-parses the whole
        // row through CharacterSchema, so a 0 floor made every downing overshoot
        // throw and get silently dropped by callers with a bare catch (BUG-07),
        // and crash combat_manage:conclude outright.
        // ==========================================================================
        it('persists and hydrates negative HP through update() (H2-3)', () => {
            repo.create(lyrianCharacter('neg-hp-update'));

            // Downed overshoot — the report's Sera 11 -> -14 case.
            repo.update('neg-hp-update', { hp: -14 });

            expect(repo.findById('neg-hp-update')?.hp).toBe(-14);
        });

        it('persists the Mortally Wounded band (hp <= -maxHp) at create (H2-3)', () => {
            repo.create(lyrianCharacter('neg-hp-create', { hp: -30, maxHp: 30 }));

            const retrieved = repo.findById('neg-hp-create') as Character;
            expect(retrieved.hp).toBe(-30);
            expect(retrieved.maxHp).toBe(30);
        });
    });
});
