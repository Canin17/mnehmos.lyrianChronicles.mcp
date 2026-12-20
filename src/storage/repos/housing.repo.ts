import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
    type AnimalRaisingStage,
    type LyrianAnimalRaisingState,
    type LyrianHouseFacilitiesState,
    type LyrianHouseProjectState,
    type PlotLocation,
    type PlotSize,
} from '../../engine/lyrian/housing.js';

/**
 * Data layer for Lyrian Chronicles housing (v0.13.3, P10.4b): persisted
 * houses and raised animals.
 *
 * The housing engine (src/engine/lyrian/housing.ts) is a pure state
 * machine; this repo persists its state as JSON and mirrors the engine
 * status into the indexed columns (`location`/`size`, `stage`) so a
 * campaign can list houses and animals without parsing state_json (the
 * crafting.repo.ts convention). The repo is the ONE WRITER of both tables.
 *
 * A house's state_json carries BOTH ledgers the engine owns for a house:
 * the construction/upgrade ledger (LyrianHouseProjectState) and the
 * facilities ledger (LyrianHouseFacilitiesState). `location`/`size` are
 * mirrors re-derived from project on every write; `house_id` links a raised
 * animal to the house whose Stables facility raises it ("Eggs must be
 * hatched in a stables facility", rulebook-0.13.3.md L1028).
 */

export function migrateHousingTables(db: Database.Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS houses (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            location TEXT NOT NULL,
            size TEXT NOT NULL,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS raised_animals (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            house_id TEXT,
            species TEXT NOT NULL,
            stage TEXT NOT NULL,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_houses_owner ON houses(owner_id);
        CREATE INDEX IF NOT EXISTS idx_raised_animals_owner ON raised_animals(owner_id);
    `);
}

/** The house's persisted state: both engine ledgers in one state_json. */
export interface LyrianHouseRecordState {
    project: LyrianHouseProjectState;
    facilities: LyrianHouseFacilitiesState;
}

export interface HouseRecord {
    id: string;
    ownerId: string;
    /** Mirrored from state.project.location on every write (see the class comment). */
    location: PlotLocation;
    /** Mirrored from state.project.size on every write. */
    size: PlotSize;
    state: LyrianHouseRecordState;
    createdAt: string;
    updatedAt: string;
}

export interface RaisedAnimalRecord {
    id: string;
    ownerId: string;
    /** The house whose Stables facility raises the animal (narrative link). */
    houseId: string | null;
    /** Set at creation; the raising arc never changes the species. */
    species: string;
    /** Mirrored from state.stage on every write. */
    stage: AnimalRaisingStage;
    state: LyrianAnimalRaisingState;
    createdAt: string;
    updatedAt: string;
}

interface HouseRow {
    id: string;
    owner_id: string;
    location: string;
    size: string;
    state_json: string;
    created_at: string;
    updated_at: string;
}

interface RaisedAnimalRow {
    id: string;
    owner_id: string;
    house_id: string | null;
    species: string;
    stage: string;
    state_json: string;
    created_at: string;
    updated_at: string;
}

function rowToHouse(row: HouseRow): HouseRecord {
    return {
        id: row.id,
        ownerId: row.owner_id,
        location: row.location as PlotLocation,
        size: row.size as PlotSize,
        state: JSON.parse(row.state_json) as LyrianHouseRecordState,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function rowToRaisedAnimal(row: RaisedAnimalRow): RaisedAnimalRecord {
    return {
        id: row.id,
        ownerId: row.owner_id,
        houseId: row.house_id,
        species: row.species,
        stage: row.stage as AnimalRaisingStage,
        state: JSON.parse(row.state_json) as LyrianAnimalRaisingState,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export class HousingRepository {
    constructor(private db: Database.Database) {
        // Idempotent DDL on construction so the repo works standalone (tests,
        // scripts) before P10.5 folds migrateHousingTables into runMigrations.
        migrateHousingTables(db);
    }

    createHouse(input: {
        id?: string;
        ownerId: string;
        state: LyrianHouseRecordState;
    }): HouseRecord {
        const id = input.id ?? randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                `INSERT INTO houses (id, owner_id, location, size, state_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
                id,
                input.ownerId,
                input.state.project.location,
                input.state.project.size,
                JSON.stringify(input.state),
                now,
                now,
            );
        return this.getHouse(id)!;
    }

    getHouse(id: string): HouseRecord | null {
        const row = this.db
            .prepare('SELECT * FROM houses WHERE id = ?')
            .get(id) as HouseRow | undefined;
        return row ? rowToHouse(row) : null;
    }

    /**
     * Persist an engine state transition (a contribution, an upgrade, a
     * facilities change). The location/size mirrors are re-derived from the
     * project state on every write (never from a caller-supplied value).
     */
    saveHouse(id: string, state: LyrianHouseRecordState): HouseRecord {
        const now = new Date().toISOString();
        const result = this.db
            .prepare(
                `UPDATE houses
                 SET location = ?, size = ?, state_json = ?, updated_at = ?
                 WHERE id = ?`
            )
            .run(
                state.project.location,
                state.project.size,
                JSON.stringify(state),
                now,
                id,
            );
        if (result.changes === 0) {
            throw new Error(`House not found: ${id}`);
        }
        return this.getHouse(id)!;
    }

    listHouses(ownerId?: string): HouseRecord[] {
        const clauses = ['1 = 1'];
        const params: Array<string> = [];
        if (ownerId !== undefined) {
            clauses.push('owner_id = ?');
            params.push(ownerId);
        }
        const rows = this.db
            .prepare(
                `SELECT * FROM houses WHERE ${clauses.join(' AND ')}
                 ORDER BY rowid`
            )
            .all(...params) as HouseRow[];
        return rows.map(rowToHouse);
    }

    createAnimal(input: {
        id?: string;
        ownerId: string;
        houseId?: string;
        species: string;
        state: LyrianAnimalRaisingState;
    }): RaisedAnimalRecord {
        const id = input.id ?? randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                `INSERT INTO raised_animals
                    (id, owner_id, house_id, species, stage, state_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
                id,
                input.ownerId,
                input.houseId ?? null,
                input.species,
                input.state.stage,
                JSON.stringify(input.state),
                now,
                now,
            );
        return this.getAnimal(id)!;
    }

    getAnimal(id: string): RaisedAnimalRecord | null {
        const row = this.db
            .prepare('SELECT * FROM raised_animals WHERE id = ?')
            .get(id) as RaisedAnimalRow | undefined;
        return row ? rowToRaisedAnimal(row) : null;
    }

    /**
     * Persist an engine state transition (an egg hatch, a growth potion, a
     * training). The stage mirror is re-derived from the state on every
     * write (never from a caller-supplied value).
     */
    saveAnimal(id: string, state: LyrianAnimalRaisingState): RaisedAnimalRecord {
        const now = new Date().toISOString();
        const result = this.db
            .prepare(
                `UPDATE raised_animals
                 SET stage = ?, state_json = ?, updated_at = ?
                 WHERE id = ?`
            )
            .run(state.stage, JSON.stringify(state), now, id);
        if (result.changes === 0) {
            throw new Error(`Raised animal not found: ${id}`);
        }
        return this.getAnimal(id)!;
    }

    listAnimals(ownerId?: string, houseId?: string): RaisedAnimalRecord[] {
        const clauses = ['1 = 1'];
        const params: Array<string> = [];
        if (ownerId !== undefined) {
            clauses.push('owner_id = ?');
            params.push(ownerId);
        }
        if (houseId !== undefined) {
            clauses.push('house_id = ?');
            params.push(houseId);
        }
        const rows = this.db
            .prepare(
                `SELECT * FROM raised_animals WHERE ${clauses.join(' AND ')}
                 ORDER BY rowid`
            )
            .all(...params) as RaisedAnimalRow[];
        return rows.map(rowToRaisedAnimal);
    }
}