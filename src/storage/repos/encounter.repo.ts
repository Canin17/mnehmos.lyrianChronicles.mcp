import type Database from 'better-sqlite3';
import {
    type Encounter,
    EncounterSchema,
    DEFAULT_GRID_BOUNDS,
    lyrianParticipantDefaults,
    type LyrianParticipantState
} from '../../schema/encounter.js';
import { compareLyrianParticipants, detectPersistedLyrianRuleset } from '../../engine/combat/lyrian-initiative.js';
import { onRollback } from '../unit-of-work.js';

/**
 * EncounterRepository - Persistence layer for combat encounters
 *
 * PHASE 1: Position Persistence
 * - Positions are stored within the tokens JSON
 * - Terrain obstacles are stored in a separate terrain column
 * - Grid bounds define valid coordinate ranges
 *
 * P6.1 (Lyrian Chronicles v0.13.3):
 * - Lyrian combat state (unitTier, AP/RP/mana, defenses, downed lifecycle,
 *   exclusivity slots, per-round/per-encounter trackers) is declared on
 *   TokenSchema, so it round-trips losslessly through the tokens JSON.
 * - loadState() hydrates rows written before Lyrian state existed (or by
 *   unmigrated callers) with tier-correct canon defaults.
 *
 * Storage format:
 * - tokens: JSON array of TokenSchema (includes position, movementSpeed, size)
 * - terrain: JSON object with obstacles and difficultTerrain arrays
 * - grid_bounds: JSON object with minX, maxX, minY, maxY, minZ?, maxZ?
 * - map_background: JSON object — BM-A1 battle-map background identity
 * - overlays: JSON array — BM-A5 semi-transparent battle-map overlays
 */
/**
 * AF-12: Database instances this module has already schema-ensured. Guarding
 * the constructor's `PRAGMA table_info` + guarded ALTERs per db instance keeps
 * them off the `new EncounterRepository(getDb())` hot path; fresh
 * `new Database(':memory:')` connections are distinct references and still
 * migrate.
 */
const schemaEnsuredDbs = new WeakSet<Database.Database>();

export class EncounterRepository {
    constructor(private db: Database.Database) {
        // Ensure schema is up to date (add columns if missing)
        if (!schemaEnsuredDbs.has(db)) {
            this.ensureSchema();
            schemaEnsuredDbs.add(db);
            // AF-12 + unit-of-work: the guarded ALTERs above are transactional
            // DDL — a failing call that rolls back would leave the columns
            // missing while the WeakSet still claims they are ensured.
            // Un-mark on rollback so the next contact re-runs them (AF-12
            // pattern, inventory.repo.ts; onRollback is a no-op outside a
            // unit, where the ALTER already committed).
            onRollback(() => schemaEnsuredDbs.delete(db));
        }
    }

    /**
     * Ensure the encounters table has all required columns
     * This handles migration for existing databases
     */
    private ensureSchema(): void {
        // Check if terrain column exists
        const tableInfo = this.db.prepare('PRAGMA table_info(encounters)').all() as { name: string }[];
        const columnNames = tableInfo.map(c => c.name);

        if (!columnNames.includes('terrain')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN terrain TEXT').run();
        }
        if (!columnNames.includes('grid_bounds')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN grid_bounds TEXT').run();
        }
        if (!columnNames.includes('props')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN props TEXT').run();
        }
        // Ponytail #3: the ruleset persists with the row so an AP/RP-only
        // Lyrian encounter (no mainStats, default unit tier — hydration
        // stamps defaults on every token) reloads as Lyrian instead of
        // silently re-detecting as legacy.
        if (!columnNames.includes('ruleset')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN ruleset TEXT').run();
        }
        // BM-A1: battle-map background identity persists with the encounter
        // row (JSON). Nullable — NULL means "no background recorded".
        if (!columnNames.includes('map_background')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN map_background TEXT').run();
        }
        // BM-A5: semi-transparent battle-map overlays persist with the
        // encounter row (JSON). Nullable — NULL means "no overlays".
        if (!columnNames.includes('overlays')) {
            this.db.prepare('ALTER TABLE encounters ADD COLUMN overlays TEXT').run();
        }
    }

    create(encounter: Encounter): void {
        const validEncounter = EncounterSchema.parse(encounter);
        const stmt = this.db.prepare(`
      INSERT INTO encounters (id, region_id, tokens, round, active_token_id, status, terrain, props, grid_bounds, ruleset, map_background, overlays, created_at, updated_at)
      VALUES (@id, @regionId, @tokens, @round, @activeTokenId, @status, @terrain, @props, @gridBounds, @ruleset, @mapBackground, @overlays, @createdAt, @updatedAt)
    `);
        stmt.run({
            id: validEncounter.id,
            regionId: validEncounter.regionId || null,
            // PHASE 1: Tokens JSON now includes position data
            tokens: JSON.stringify(validEncounter.tokens),
            round: validEncounter.round,
            activeTokenId: validEncounter.activeTokenId || null,
            status: validEncounter.status,
            // PHASE 1: Persist terrain separately
            terrain: validEncounter.terrain ? JSON.stringify(validEncounter.terrain) : null,
            // PHASE 1: Persist props
            props: validEncounter.props ? JSON.stringify(validEncounter.props) : null,
            // PHASE 2: Persist grid bounds
            gridBounds: validEncounter.gridBounds ? JSON.stringify(validEncounter.gridBounds) : null,
            // Ponytail #3: persist the ruleset (P6.2) with the row.
            ruleset: validEncounter.ruleset ?? null,
            // BM-A1: persist the battle-map background identity.
            mapBackground: validEncounter.mapBackground ? JSON.stringify(validEncounter.mapBackground) : null,
            // BM-A5: persist the battle-map overlays.
            overlays: validEncounter.overlays ? JSON.stringify(validEncounter.overlays) : null,
            createdAt: validEncounter.createdAt,
            updatedAt: validEncounter.updatedAt,
        });
    }

    findByRegionId(regionId: string): Encounter[] {
        const stmt = this.db.prepare('SELECT * FROM encounters WHERE region_id = ?');
        const rows = stmt.all(regionId) as EncounterRow[];

        return rows.map((row) =>
            EncounterSchema.parse({
                id: row.id,
                regionId: row.region_id,
                tokens: JSON.parse(row.tokens),
                round: row.round,
                activeTokenId: row.active_token_id || undefined,
                status: row.status,
                // Restoring props
                props: row.props ? JSON.parse(row.props) : undefined,
                // Restoring terrain
                terrain: row.terrain ? JSON.parse(row.terrain) : undefined,
                // Ponytail #3: restore the persisted ruleset.
                ruleset: row.ruleset === 'lyrian' || row.ruleset === 'legacy'
                    ? row.ruleset
                    : undefined,
                // BM-A1: restore the persisted battle-map background.
                mapBackground: row.map_background ? JSON.parse(row.map_background) : undefined,
                // BM-A5: restore the persisted battle-map overlays.
                overlays: row.overlays ? JSON.parse(row.overlays) : undefined,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
            })
        );
    }
    /**
     * Save combat state to database
     * PHASE 1: Now persists positions, terrain, and grid bounds
     *
     * @param encounterId The encounter ID
     * @param state The CombatState object (includes participants with positions)
     */
    saveState(encounterId: string, state: any): void {
        const stmt = this.db.prepare(`
            UPDATE encounters
            SET tokens = ?, round = ?, active_token_id = ?, status = ?, terrain = ?, props = ?, grid_bounds = ?, ruleset = ?, map_background = ?, overlays = ?, updated_at = ?
            WHERE id = ?
        `);

        // Map CombatState to DB format
        // PHASE 1: Participants now include position, movementSpeed, size, movementRemaining
        const currentTurnId = state.turnOrder[state.currentTurnIndex];

        // H1-1: preserve the row's existing status. saveState runs from 16
        // non-conclude callers (spawn_quick_enemy, conditions, advance,
        // death_save, lair_action, terrain/prop handlers, improvisation) that
        // can fire AFTER end()/pause(); the hardcoded 'active' resurrected a
        // completed/paused encounter and re-blocked the rest/unlock/session
        // gates. Fresh rows (no row yet) default to 'active'.
        const preservedStatus = this.findById(encounterId)?.status ?? 'active';

        stmt.run(
            JSON.stringify(state.participants),
            state.round,
            currentTurnId,
            preservedStatus,
            // PHASE 1: Persist terrain
            state.terrain ? JSON.stringify(state.terrain) : null,
            // PHASE 1: Persist props
            state.props ? JSON.stringify(state.props) : null,
            // PHASE 2: Persist grid bounds
            state.gridBounds ? JSON.stringify(state.gridBounds) : null,
            // Ponytail #3: persist the ruleset so loadState never re-infers
            // it (an AP/RP-only Lyrian encounter stays Lyrian).
            state.ruleset ?? null,
            // BM-A1: persist the battle-map background identity.
            state.mapBackground ? JSON.stringify(state.mapBackground) : null,
            // BM-A5: persist the battle-map overlays.
            state.overlays ? JSON.stringify(state.overlays) : null,
            new Date().toISOString(),
            encounterId
        );
    }

    end(encounterId: string): boolean {
        const result = this.db.prepare(`
            UPDATE encounters
            SET status = 'completed', active_token_id = NULL, updated_at = ?
            WHERE id = ?
        `).run(new Date().toISOString(), encounterId);
        return result.changes > 0;
    }

    pause(encounterId: string): boolean {
        const result = this.db.prepare(`
            UPDATE encounters
            SET status = 'paused', active_token_id = NULL, updated_at = ?
            WHERE id = ?
        `).run(new Date().toISOString(), encounterId);
        return result.changes > 0;
    }

    /**
     * Load combat state from database
     * PHASE 1: Now restores positions, terrain, and grid bounds
     *
     * @param encounterId The encounter ID
     * @returns CombatState object with all spatial data, or null if not found
     */
    loadState(encounterId: string): any | null {
        const row = this.findById(encounterId);
        if (!row) return null;

        // PHASE 1: Parse participants with position data
        const rawParticipants = JSON.parse(row.tokens);
        // Ponytail #3: the persisted ruleset column wins. Rows written before
        // it existed (or by callers that pass no ruleset) fall back to the
        // raw-token detector — which cannot see AP/RP-only evidence that
        // hydration stamps on every row.
        const ruleset = row.ruleset === 'lyrian' || row.ruleset === 'legacy'
            ? row.ruleset
            : detectPersistedLyrianRuleset(rawParticipants as Array<Record<string, unknown>>);
        // P6.1: Hydrate Lyrian combat state — rows written before Lyrian
        // state existed (or by unmigrated callers) load with tier-correct
        // canon defaults instead of undefined resources/trackers.
        const participants = (rawParticipants as Array<LyrianParticipantState & { id: string }>).map((p) =>
            lyrianParticipantDefaults(p)
        );

        // PHASE 1: Parse terrain if present
        const terrain = row.terrain ? JSON.parse(row.terrain) : undefined;
        
        // PHASE 1: Parse props if present
        const props = row.props ? JSON.parse(row.props) : undefined;

        // PHASE 2: Parse grid bounds if present, else use defaults
        const gridBounds = row.grid_bounds
            ? JSON.parse(row.grid_bounds)
            : DEFAULT_GRID_BOUNDS;

        // Reconstruct turn order from participants (sorted by initiative)
        // Note: This assumes participants are stored in initiative order
        // P6.2: Lyrian rows rebuild with the engine's initiative comparator
        // (tier tie-breaks); legacy rows keep the 5e id tiebreak.
        const sortedParticipants = [...participants].sort((a: any, b: any) => {
            if (ruleset === 'lyrian') return compareLyrianParticipants(a, b);
            const initA = a.initiative ?? 0;
            const initB = b.initiative ?? 0;
            if (initB !== initA) return initB - initA;
            return (a.id as string).localeCompare(b.id);
        });

        const turnOrder = sortedParticipants.map((p: any) => p.id);

        // Handle LAIR action if applicable (5e only — Lyrian encounters have
        // no initiative-20 LAIR slot, P6.2).
        const lairOwner = ruleset === 'legacy'
            ? participants.find((p: any) => p.hasLairActions)
            : undefined;
        if (lairOwner) {
            // Insert LAIR at initiative 20 position
            const lairIndex = sortedParticipants.findIndex((p: any) => (p.initiative ?? 0) <= 20);
            if (lairIndex === -1) {
                turnOrder.push('LAIR');
            } else {
                turnOrder.splice(lairIndex, 0, 'LAIR');
            }
        }

        return {
            participants: participants,
            turnOrder,
            currentTurnIndex: turnOrder.indexOf(row.active_token_id ?? turnOrder[0]),
            round: row.round,
            // PHASE 1: Restore terrain
            terrain,
            props,
            // PHASE 2: Restore grid bounds
            gridBounds,
            // BM-A1: restore the battle-map background (undefined when the
            // row carries none — pre-BM-A1 rows keep loading unchanged).
            mapBackground: row.map_background ? JSON.parse(row.map_background) : undefined,
            // BM-A5: restore the battle-map overlays (undefined when the row
            // carries none — pre-BM-A5 rows keep loading unchanged).
            overlays: row.overlays ? JSON.parse(row.overlays) : undefined,
            // LAIR action support
            hasLairActions: !!lairOwner,
            lairOwnerId: lairOwner?.id,
            // Ponytail #3: the persisted ruleset column wins; rows written
            // before it existed fall back to raw-token detection. The phase a
            // reloaded encounter resumes in follows its persisted status:
            // 'completed' -> 'concluded'; 'active'/'paused' -> 'active' (a
            // paused encounter resumes as live combat — the engine has no
            // paused phase; saveState preserves the status, H1-1). The
            // Encounter Start phase and its declaration ledger are in-memory
            // state — persisting them is handler-wiring work, P6.8b/P12.4.
            ruleset,
            phase: ruleset === 'lyrian'
                ? (row.status === 'completed' ? 'concluded' : 'active')
                : undefined
        };
    }

    findById(id: string): EncounterRow | undefined {
        const stmt = this.db.prepare('SELECT * FROM encounters WHERE id = ?');
        return stmt.get(id) as EncounterRow | undefined;
    }

    delete(id: string): boolean {
        const stmt = this.db.prepare('DELETE FROM encounters WHERE id = ?');
        const result = stmt.run(id);
        return result.changes > 0;
    }
}

interface EncounterRow {
    id: string;
    region_id: string | null;
    tokens: string;
    round: number;
    active_token_id: string | null;
    status: string;
    // PHASE 1: Terrain and bounds persistence
    terrain: string | null;
    props: string | null;
    grid_bounds: string | null;
    // Ponytail #3: persisted P6.2 ruleset ('lyrian' | 'legacy' | null).
    ruleset: string | null;
    // BM-A1: persisted battle-map background identity (JSON | null).
    map_background: string | null;
    // BM-A5: persisted battle-map overlays (JSON | null).
    overlays: string | null;
    created_at: string;
    updated_at: string;
}
