import * as fs from 'fs';
import { initDB } from '../../src/storage/db';
import { migrate } from '../../src/storage/migrations';
import { EncounterRepository } from '../../src/storage/repos/encounter.repo';
import { RegionRepository } from '../../src/storage/repos/region.repo';
import { WorldRepository } from '../../src/storage/repos/world.repo';
import type { World } from '../../src/schema/world';
import type { Region } from '../../src/schema/region';
import { type Encounter, EncounterMapBackgroundSchema, type EncounterMapBackground } from '../../src/schema/encounter';
import { BattleMapOverlaySchema, type BattleMapOverlay } from '../../src/schema/encounter';
import { FIXED_TIMESTAMP } from '../fixtures';

const TEST_DB_PATH = 'test-encounter-repo.db';

describe('EncounterRepository', () => {
    let db: ReturnType<typeof initDB>;
    let repo: EncounterRepository;
    let regionRepo: RegionRepository;
    let worldRepo: WorldRepository;

    beforeEach(() => {
        if (fs.existsSync(TEST_DB_PATH)) {
            fs.unlinkSync(TEST_DB_PATH);
        }
        db = initDB(TEST_DB_PATH);
        migrate(db);
        repo = new EncounterRepository(db);
        regionRepo = new RegionRepository(db);
        worldRepo = new WorldRepository(db);

        const world: World = {
            id: 'world-1',
            name: 'Test World',
            seed: 'seed-1',
            width: 100,
            height: 100,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };
        worldRepo.create(world);

        const region: Region = {
            id: 'region-1',
            worldId: 'world-1',
            name: 'Test Region',
            type: 'wilderness',
            centerX: 0,
            centerY: 0,
            color: '#000',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };
        regionRepo.create(region);
    });

    afterEach(() => {
        db.close();
        if (fs.existsSync(TEST_DB_PATH)) {
            fs.unlinkSync(TEST_DB_PATH);
        }
    });

    it('should create and retrieve an encounter', () => {
        const encounter: Encounter = {
            id: 'enc-1',
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1',
                    name: 'Hero',
                    initiativeBonus: 0,
                    hp: 10,
                    maxHp: 10,
                    conditions: [],
                    // Spatial combat defaults (Phase 4)
                    movementSpeed: 30,
                    size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };

        repo.create(encounter);

        const retrieved = repo.findByRegionId('region-1');
        expect(retrieved).toHaveLength(1);
        expect(retrieved[0]).toEqual(encounter);
    });

    // Ponytail #3: the ruleset persists across save/load — an AP/RP-only
    // Lyrian encounter (tokens carry no mainStats, default unit tier) must
    // never silently reload as 'legacy'.
    it('persists the ruleset across create -> loadState', () => {
        const encounter: Encounter = {
            id: 'enc-ruleset-lyrian',
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            ruleset: 'lyrian',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };
        repo.create(encounter);

        // findByRegionId restores the persisted ruleset.
        const retrieved = repo.findByRegionId('region-1')
            .find((e) => e.id === 'enc-ruleset-lyrian');
        expect(retrieved?.ruleset).toBe('lyrian');

        // loadState: the raw tokens carry NO Lyrian evidence (no ap/rp, no
        // unitTier) — the detector alone would read 'legacy'. The persisted
        // column must win.
        const loaded = repo.loadState('enc-ruleset-lyrian');
        expect(loaded.ruleset).toBe('lyrian');
        expect(loaded.phase).toBe('active');
    });

    it('saveState persists the engine state ruleset', () => {
        repo.create({
            id: 'enc-ruleset-save',
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });

        repo.saveState('enc-ruleset-save', {
            participants: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            turnOrder: ['t1'],
            currentTurnIndex: 0,
            round: 2,
            ruleset: 'lyrian',
        });

        expect(repo.loadState('enc-ruleset-save').ruleset).toBe('lyrian');
    });

    it('falls back to raw-token detection when no ruleset was persisted', () => {
        repo.create({
            id: 'enc-ruleset-fallback',
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });

        // No ruleset on the row -> the legacy detector decides ('legacy').
        expect(repo.loadState('enc-ruleset-fallback').ruleset).toBe('legacy');
    });

    // BM-A1: the battle-map background identity persists with the encounter
    // row (encounters.map_background) through create -> findByRegionId and
    // saveState -> loadState, and pre-BM-A1 rows keep loading unchanged.
    describe('BM-A1 mapBackground persistence', () => {
        const baseEncounter = (id: string, mapBackground?: Encounter['mapBackground']): Encounter => ({
            id,
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            mapBackground,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        const engineState = {
            participants: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            turnOrder: ['t1'],
            currentTurnIndex: 0,
            round: 1,
        };

        it('persists mapBackground across create -> findByRegionId', () => {
            repo.create(baseEncounter('enc-map-bg', {
                source: 'module',
                url: 'https://cdn.lyrian/maps/fort-caen.png',
                assetId: 'asset-fort-caen',
                version: 1,
            }));

            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-map-bg');
            expect(retrieved?.mapBackground).toEqual({
                source: 'module',
                url: 'https://cdn.lyrian/maps/fort-caen.png',
                assetId: 'asset-fort-caen',
                version: 1,
            });
        });

        it('defaults mapBackground.version to 1 when the caller omits it', () => {
            // Schema level: the default materializes on parse ...
            expect(EncounterMapBackgroundSchema.parse({ source: 'generated' }))
                .toEqual({ source: 'generated', version: 1 });
            // ... and create() parses through EncounterSchema, so the row
            // persists the defaulted version.
            repo.create({
                ...baseEncounter('enc-map-bg-default'),
                mapBackground: { source: 'generated', prompt: 'misty pine valley' } as EncounterMapBackground,
            });
            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-map-bg-default');
            expect(retrieved?.mapBackground)
                .toEqual({ source: 'generated', prompt: 'misty pine valley', version: 1 });
        });

        it('persists mapBackground across saveState -> loadState', () => {
            repo.create(baseEncounter('enc-map-bg-save'));

            repo.saveState('enc-map-bg-save', {
                ...engineState,
                mapBackground: { source: 'procedural', biome: 'boreal', seed: '42', version: 2 },
            });

            expect(repo.loadState('enc-map-bg-save').mapBackground).toEqual({
                source: 'procedural', biome: 'boreal', seed: '42', version: 2,
            });
        });

        it('leaves mapBackground undefined on rows that carry none (backward compat)', () => {
            repo.create(baseEncounter('enc-map-bg-none'));

            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-map-bg-none');
            expect(retrieved?.mapBackground).toBeUndefined();
            expect(repo.loadState('enc-map-bg-none').mapBackground).toBeUndefined();
        });
    });

    // BM-A5: semi-transparent battle-map overlays persist with the encounter
    // row (encounters.overlays) through create -> findByRegionId and
    // saveState -> loadState, and pre-BM-A5 rows keep loading unchanged.
    describe('BM-A5 overlays persistence', () => {
        const baseEncounter = (id: string, overlays?: Encounter['overlays']): Encounter => ({
            id,
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            overlays,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        const engineState = {
            participants: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            turnOrder: ['t1'],
            currentTurnIndex: 0,
            round: 1,
        };

        it('persists overlays across create -> findByRegionId', () => {
            repo.create(baseEncounter('enc-overlays', [{
                id: 'fireball', label: 'Fireball', color: '#ef4444', opacity: 0.4, kind: 'aoe',
                // The schema union: "x,y" strings AND {x,y} objects round-trip.
                tiles: ['5,5', { x: 6, y: 5 }]
            }]));

            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-overlays');
            expect(retrieved?.overlays).toEqual([{
                id: 'fireball', label: 'Fireball', color: '#ef4444', opacity: 0.4, kind: 'aoe',
                tiles: ['5,5', { x: 6, y: 5 }]
            }]);
        });

        it('defaults overlay opacity to 0.35 and rejects a bad color (schema layer)', () => {
            expect(BattleMapOverlaySchema.parse({ id: 'x', color: '#22c55e', tiles: ['1,1'] }))
                .toEqual({ id: 'x', color: '#22c55e', opacity: 0.35, tiles: ['1,1'] });
            expect(() => BattleMapOverlaySchema.parse({ id: 'x', color: 'red', tiles: ['1,1'] })).toThrow();
            // create() parses through EncounterSchema -> the row persists the default.
            // (as unknown as: the tiles union + defaulted opacity make the
            // bare literal not directly comparable to the OUTPUT type — the
            // runtime parse is what materializes the default.)
            repo.create({
                ...baseEncounter('enc-overlay-default'),
                overlays: [{ id: 'x', color: '#22c55e', tiles: ['1,1'] }] as unknown as BattleMapOverlay[],
            });
            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-overlay-default');
            expect(retrieved?.overlays).toEqual([{ id: 'x', color: '#22c55e', opacity: 0.35, tiles: ['1,1'] }]);
        });

        it('persists overlays across saveState -> loadState', () => {
            repo.create(baseEncounter('enc-overlays-save'));

            repo.saveState('enc-overlays-save', {
                ...engineState,
                overlays: [{ id: 'zone', color: '#3b82f6', opacity: 0.2, kind: 'zone', tiles: [{ x: 1, y: 2 }] }],
            });

            expect(repo.loadState('enc-overlays-save').overlays).toEqual([
                { id: 'zone', color: '#3b82f6', opacity: 0.2, kind: 'zone', tiles: [{ x: 1, y: 2 }] },
            ]);
        });

        it('leaves overlays undefined on rows that carry none (backward compat)', () => {
            repo.create(baseEncounter('enc-overlays-none'));

            const retrieved = repo.findByRegionId('region-1')
                .find((e) => e.id === 'enc-overlays-none');
            expect(retrieved?.overlays).toBeUndefined();
            expect(repo.loadState('enc-overlays-none').overlays).toBeUndefined();
        });
    });

    // AF-12: the ensureSchema guard is a module-level WeakSet keyed by the
    // Database INSTANCE, so PRAGMA table_info + the guarded ALTERs run once per
    // connection instead of on every EncounterRepository construction.
    it('AF-12: constructs twice on the same db cleanly; a fresh db still migrates', () => {
        const columnsOf = (d: typeof db) =>
            d.prepare('PRAGMA table_info(encounters)').all() as { name: string }[];

        // Same instance twice: the guard skips the redundant ensureSchema.
        expect(() => {
            new EncounterRepository(db);
            new EncounterRepository(db);
        }).not.toThrow();
        const cols = columnsOf(db).map(c => c.name);
        for (const col of ['terrain', 'grid_bounds', 'props', 'ruleset', 'map_background', 'overlays']) {
            expect(cols).toContain(col);
        }

        // A fresh connection is a distinct reference the guard has not seen, so
        // it migrates: migrate leaves the guarded columns off, and the first
        // repository contact re-adds them.
        const freshPath = `${TEST_DB_PATH}-af12`;
        if (fs.existsSync(freshPath)) fs.unlinkSync(freshPath);
        const fresh = initDB(freshPath);
        migrate(fresh);
        expect(columnsOf(fresh).map(c => c.name)).not.toContain('terrain');
        expect(() => new EncounterRepository(fresh)).not.toThrow();
        expect(columnsOf(fresh).map(c => c.name)).toContain('terrain');
        fresh.close();
        if (fs.existsSync(freshPath)) fs.unlinkSync(freshPath);
    });

    // H1-1: saveState preserved the row's existing status instead of
    // resurrecting a completed/paused encounter to 'active'. 16 non-conclude
    // callers (spawn_quick_enemy, conditions, advance, death_save, lair_action,
    // terrain/prop handlers, improvisation) can run saveState AFTER end() /
    // pause(); the hardcoded 'active' re-blocked the rest / unlock / session
    // gates (the H1-1 sibling of BUG-01's conclude path).
    describe('saveState status preservation (H1-1)', () => {
        const baseEncounter = (id: string, status: Encounter['status']): Encounter => ({
            id,
            regionId: 'region-1',
            tokens: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            round: 1,
            activeTokenId: 't1',
            status,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        const engineState = {
            participants: [
                {
                    id: 't1', name: 'Hero', initiativeBonus: 0,
                    hp: 10, maxHp: 10, conditions: [],
                    movementSpeed: 30, size: 'medium'
                },
            ],
            turnOrder: ['t1'],
            currentTurnIndex: 0,
            round: 1,
        };
        const statusOf = (id: string) =>
            (db.prepare('SELECT status FROM encounters WHERE id = ?').get(id) as { status: string }).status;

        it('keeps a completed encounter completed across saveState', () => {
            repo.create(baseEncounter('enc-status-done', 'active'));
            repo.end('enc-status-done');
            expect(statusOf('enc-status-done')).toBe('completed');

            repo.saveState('enc-status-done', engineState);
            expect(statusOf('enc-status-done')).toBe('completed'); // was resurrected to 'active'
        });

        it('keeps a paused encounter paused across saveState', () => {
            repo.create(baseEncounter('enc-status-paused', 'active'));
            repo.pause('enc-status-paused');
            expect(statusOf('enc-status-paused')).toBe('paused');

            repo.saveState('enc-status-paused', engineState);
            expect(statusOf('enc-status-paused')).toBe('paused');
        });

        it('leaves a fresh active encounter active (fresh-insert default)', () => {
            repo.create(baseEncounter('enc-status-active', 'active'));

            repo.saveState('enc-status-active', engineState);
            expect(statusOf('enc-status-active')).toBe('active');
        });
    });
});
