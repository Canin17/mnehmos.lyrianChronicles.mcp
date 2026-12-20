/**
 * P2.2 — Lyrian Clim currency (ADR-006 Decision #2).
 *
 * D&D `{ gold, silver, copper }` is replaced by `{ clim: number }` (non-negative
 * integer) across schemas, repos, migrations, and callers. Canon conversion
 * (docs/fort-caen Conversion Notes): 300 gold -> 300 Clim, i.e. 1 Clim = 1 gold;
 * silver/copper convert at the 5e rates (10 sp / 100 cp per gp), rounded down
 * per the Lyrian general rules (always round down).
 */
import Database from 'better-sqlite3';
import {
    ClimCurrencySchema,
    CurrencyFields,
} from '../../src/schema/base-schemas';
import { CharacterSchema, CurrencySchema } from '../../src/schema/character';
import { InventorySchema } from '../../src/schema/inventory';
import { CorpseSchema, LootTableSchema } from '../../src/schema/corpse';
import { QuestSchema } from '../../src/schema/quest';
import { migrate } from '../../src/storage/migrations';
import { FIXED_TIMESTAMP } from '../fixtures';

const baseCharacter = {
    id: 'char-clim',
    name: 'Clim Bearer',
    stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    hp: 10,
    maxHp: 10,
    ac: 10,
    level: 1,
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
};

describe('ClimCurrencySchema', () => {
    it('defaults to zero Clim', () => {
        expect(ClimCurrencySchema.parse({})).toEqual({ clim: 0 });
        expect(ClimCurrencySchema.parse(undefined)).toEqual({ clim: 0 });
    });

    it('accepts a non-negative integer', () => {
        expect(ClimCurrencySchema.parse({ clim: 3000 })).toEqual({ clim: 3000 });
    });

    it('rejects negative and fractional amounts', () => {
        expect(ClimCurrencySchema.safeParse({ clim: -1 }).success).toBe(false);
        expect(ClimCurrencySchema.safeParse({ clim: 1.5 }).success).toBe(false);
    });

    it('strips legacy 5e denomination keys', () => {
        const parsed = ClimCurrencySchema.parse({ clim: 5, gold: 10, silver: 20, copper: 30 });
        expect(parsed).toEqual({ clim: 5 });
    });

    it('keeps CurrencySchema and CurrencyFields as Clim aliases', () => {
        expect(CurrencySchema).toBe(ClimCurrencySchema);
        expect(CurrencyFields).toBe(ClimCurrencySchema);
    });
});

describe('currency on entity schemas', () => {
    it('CharacterSchema currency defaults to { clim: 0 }', () => {
        const parsed = CharacterSchema.parse(baseCharacter);
        expect(parsed.currency).toEqual({ clim: 0 });
    });

    it('CharacterSchema strips legacy gold/silver/copper currency', () => {
        const parsed = CharacterSchema.parse({
            ...baseCharacter,
            currency: { gold: 100, silver: 50, copper: 25 },
        });
        expect(parsed.currency).toEqual({ clim: 0 });
    });

    it('InventorySchema currency defaults to { clim: 0 }', () => {
        const parsed = InventorySchema.parse({ characterId: 'char-clim', items: [], capacity: 100 });
        expect(parsed.currency).toEqual({ clim: 0 });
    });

    it('CorpseSchema currency defaults to { clim: 0 }', () => {
        const parsed = CorpseSchema.parse({
            id: 'corpse-clim',
            characterId: 'char-clim',
            characterName: 'Fallen Goblin',
            characterType: 'enemy',
            worldId: null,
            regionId: null,
            position: null,
            encounterId: null,
            lootedBy: null,
            lootedAt: null,
            stateUpdatedAt: FIXED_TIMESTAMP,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(parsed.currency).toEqual({ clim: 0 });
    });

    it('LootTableSchema currencyRange carries a Clim range', () => {
        const base = {
            id: 'table-clim',
            name: 'Goblin Loot',
            creatureTypes: ['goblin'],
            guaranteedDrops: [],
            randomDrops: [],
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        };
        expect(LootTableSchema.parse({ ...base, currencyRange: { clim: { min: 0, max: 3 } } }).currencyRange)
            .toEqual({ clim: { min: 0, max: 3 } });
        // Legacy 5e-shaped ranges no longer validate (clean break).
        expect(LootTableSchema.safeParse({ ...base, currencyRange: { gold: { min: 0, max: 2 } } }).success)
            .toBe(false);
    });

    it('QuestSchema rewards use clim and default to zero', () => {
        const parsed = QuestSchema.parse({
            id: 'quest-clim',
            worldId: 'world-clim',
            name: 'Recover the Caravan',
            description: 'Find the missing caravan',
            status: 'available',
            objectives: [],
            rewards: {},
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(parsed.rewards).toEqual({ experience: 0, clim: 0, items: [], interludePoints: 0 });

        const withClim = QuestSchema.parse({
            id: 'quest-clim-2',
            worldId: 'world-clim',
            name: 'Hooge Bounty',
            description: 'Deal with Hooge',
            status: 'available',
            objectives: [],
            rewards: { experience: 100, clim: 1400 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(withClim.rewards.clim).toBe(1400);
    });
});

describe('currency migrations (legacy 5e -> Clim)', () => {
    const insertLegacyRows = (db: Database.Database) => {
        db.prepare(`INSERT INTO worlds (id, name, seed, width, height, created_at, updated_at)
            VALUES ('world-clim', 'Clim World', '1', 10, 10, ?, ?)`)
            .run(FIXED_TIMESTAMP, FIXED_TIMESTAMP);

        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at, currency)
            VALUES ('legacy-char', 'Old Guard',
                    '{"str":10,"dex":10,"con":10,"int":10,"wis":10,"cha":10}',
                    10, 10, 10, 1, ?, ?, ?)`)
            .run(FIXED_TIMESTAMP, FIXED_TIMESTAMP, JSON.stringify({ gold: 10, silver: 20, copper: 30 }));

        db.prepare(`INSERT INTO corpses (id, character_id, character_name, character_type,
                    state_updated_at, created_at, updated_at, currency)
            VALUES ('legacy-corpse', 'legacy-char', 'Old Guard', 'npc', ?, ?, ?, ?)`)
            .run(FIXED_TIMESTAMP, FIXED_TIMESTAMP, FIXED_TIMESTAMP, JSON.stringify({ gold: 5, silver: 0, copper: 0 }));

        db.prepare(`INSERT INTO quests (id, world_id, name, description, status, objectives, rewards, prerequisites, created_at, updated_at)
            VALUES ('legacy-quest', 'world-clim', 'Old Quest', 'd', 'available', '[]', ?, '[]', ?, ?)`)
            .run(JSON.stringify({ experience: 100, gold: 250, items: [] }),
                FIXED_TIMESTAMP, FIXED_TIMESTAMP);

        db.prepare(`INSERT INTO loot_tables (id, name, creature_types, guaranteed_drops, random_drops,
                    currency_range, created_at, updated_at)
            VALUES ('legacy-table', 'Old Table', '["goblin"]', '[]', '[]', ?, ?, ?)`)
            .run(JSON.stringify({ gold: { min: 0, max: 2 }, silver: { min: 1, max: 10 }, copper: { min: 5, max: 30 } }),
                FIXED_TIMESTAMP, FIXED_TIMESTAMP);
    };

    const readJson = (db: Database.Database, sql: string): Record<string, unknown> =>
        JSON.parse((db.prepare(sql).get() as Record<string, string>).value ?? 'null') as Record<string, unknown>;

    it('converts legacy gold/silver/copper JSON to Clim on re-open', () => {
        const db = new Database(':memory:');
        migrate(db);
        insertLegacyRows(db);

        migrate(db); // next open converts legacy currency shapes

        // 10 gold + 20 silver (2 Clim) + 30 copper (0 Clim) = 12 Clim
        expect(readJson(db, "SELECT currency AS value FROM characters WHERE id = 'legacy-char'"))
            .toEqual({ clim: 12 });
        expect(readJson(db, "SELECT currency AS value FROM corpses WHERE id = 'legacy-corpse'"))
            .toEqual({ clim: 5 });
        const rewards = readJson(db, "SELECT rewards AS value FROM quests WHERE id = 'legacy-quest'");
        expect(rewards.clim).toBe(250);
        expect(rewards.experience).toBe(100);
        expect(rewards.gold).toBeUndefined();
        expect(readJson(db, "SELECT currency_range AS value FROM loot_tables WHERE id = 'legacy-table'"))
            .toEqual({ clim: { min: 0, max: 3 } }); // 2 gold + 10 silver/10 + 30 copper/100
    });

    it('leaves Clim-shaped rows untouched and stays idempotent', () => {
        const db = new Database(':memory:');
        migrate(db);
        db.prepare(`INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, created_at, updated_at, currency)
            VALUES ('clim-char', 'New Guard',
                    '{"str":10,"dex":10,"con":10,"int":10,"wis":10,"cha":10}',
                    10, 10, 10, 1, ?, ?, ?)`)
            .run(FIXED_TIMESTAMP, FIXED_TIMESTAMP, JSON.stringify({ clim: 7 }));

        migrate(db);
        migrate(db);

        expect(readJson(db, "SELECT currency AS value FROM characters WHERE id = 'clim-char'"))
            .toEqual({ clim: 7 });
    });
});
