import * as fs from 'fs';
import { initDB } from '../../src/storage/db';
import { migrate } from '../../src/storage/migrations';
import { EncounterRepository } from '../../src/storage/repos/encounter.repo';
import { RegionRepository } from '../../src/storage/repos/region.repo';
import { WorldRepository } from '../../src/storage/repos/world.repo';
import { World } from '../../src/schema/world';
import { Region } from '../../src/schema/region';
import { Encounter } from '../../src/schema/encounter';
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
