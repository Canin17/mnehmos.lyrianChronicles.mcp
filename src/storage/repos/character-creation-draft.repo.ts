import type Database from 'better-sqlite3';

export type CreationDraftStatus = 'active' | 'committed' | 'cancelled';

export interface CreationDraftRecord {
    id: string;
    currentStep: string;
    status: CreationDraftStatus;
    ownerDiscordId: string | null;
    ownerDiscordName: string | null;
    characterId: string | null;
    stateJson: string;
    createdAt: string;
    updatedAt: string;
}

export function migrateCharacterCreationDraftTables(db: Database.Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS character_creation_drafts (
            id TEXT PRIMARY KEY,
            current_step TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            owner_discord_id TEXT,
            owner_discord_name TEXT,
            character_id TEXT,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_creation_drafts_status ON character_creation_drafts(status);
        CREATE INDEX IF NOT EXISTS idx_creation_drafts_owner ON character_creation_drafts(owner_discord_id);
    `);
}

interface DraftRow {
    id: string;
    current_step: string;
    status: CreationDraftStatus;
    owner_discord_id: string | null;
    owner_discord_name: string | null;
    character_id: string | null;
    state_json: string;
    created_at: string;
    updated_at: string;
}

function rowToRecord(row: DraftRow): CreationDraftRecord {
    return {
        id: row.id,
        currentStep: row.current_step,
        status: row.status,
        ownerDiscordId: row.owner_discord_id,
        ownerDiscordName: row.owner_discord_name,
        characterId: row.character_id,
        stateJson: row.state_json,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

/**
 * One writer for the `character_creation_drafts` table.
 * All writes run inside the enclosing MCP tool call Unit-of-Work.
 */
export class CharacterCreationDraftRepository {
    constructor(private readonly db: Database.Database) {
        migrateCharacterCreationDraftTables(db);
    }

    create(record: CreationDraftRecord): CreationDraftRecord {
        this.db.prepare(`
            INSERT INTO character_creation_drafts (
                id, current_step, status, owner_discord_id, owner_discord_name,
                character_id, state_json, created_at, updated_at
            ) VALUES (
                @id, @currentStep, @status, @ownerDiscordId, @ownerDiscordName,
                @characterId, @stateJson, @createdAt, @updatedAt
            )
        `).run({
            id: record.id,
            currentStep: record.currentStep,
            status: record.status,
            ownerDiscordId: record.ownerDiscordId,
            ownerDiscordName: record.ownerDiscordName,
            characterId: record.characterId,
            stateJson: record.stateJson,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
        });
        return record;
    }

    findById(id: string): CreationDraftRecord | null {
        const row = this.db.prepare(
            'SELECT * FROM character_creation_drafts WHERE id = ?',
        ).get(id) as DraftRow | undefined;
        return row ? rowToRecord(row) : null;
    }

    list(filter?: { status?: CreationDraftStatus; ownerDiscordId?: string }): CreationDraftRecord[] {
        const clauses: string[] = [];
        const params: unknown[] = [];
        if (filter?.status) {
            clauses.push('status = ?');
            params.push(filter.status);
        }
        if (filter?.ownerDiscordId) {
            clauses.push('owner_discord_id = ?');
            params.push(filter.ownerDiscordId);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = this.db.prepare(
            `SELECT * FROM character_creation_drafts ${where} ORDER BY updated_at DESC`,
        ).all(...params) as DraftRow[];
        return rows.map(rowToRecord);
    }

    update(
        id: string,
        patch: Partial<Pick<CreationDraftRecord, 'currentStep' | 'status' | 'ownerDiscordId' | 'ownerDiscordName' | 'characterId' | 'stateJson' | 'updatedAt'>>,
    ): CreationDraftRecord | null {
        const existing = this.findById(id);
        if (!existing) return null;
        const next: CreationDraftRecord = {
            ...existing,
            ...patch,
            updatedAt: patch.updatedAt ?? new Date().toISOString(),
        };
        this.db.prepare(`
            UPDATE character_creation_drafts
            SET current_step = @currentStep,
                status = @status,
                owner_discord_id = @ownerDiscordId,
                owner_discord_name = @ownerDiscordName,
                character_id = @characterId,
                state_json = @stateJson,
                updated_at = @updatedAt
            WHERE id = @id
        `).run({
            id: next.id,
            currentStep: next.currentStep,
            status: next.status,
            ownerDiscordId: next.ownerDiscordId,
            ownerDiscordName: next.ownerDiscordName,
            characterId: next.characterId,
            stateJson: next.stateJson,
            updatedAt: next.updatedAt,
        });
        return next;
    }

    delete(id: string): boolean {
        const res = this.db.prepare('DELETE FROM character_creation_drafts WHERE id = ?').run(id);
        return res.changes > 0;
    }
}
