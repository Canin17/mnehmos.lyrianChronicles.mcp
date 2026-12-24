import type Database from 'better-sqlite3';
import { type Character, CharacterSchema, type NPC, NPCSchema } from '../../schema/character.js';
import type { CharacterType } from '../../schema/party.js';

/**
 * SQL predicate for "is a player character": character_type='pc' OR
 * unit_tier='pc' AND character_type NOT IN ('npc','enemy') (AND binds
 * tighter than OR; equivalent to (ct='pc' OR ut='pc') AND ct NOT IN (...)).
 * Verified against src/schema/party.ts: CharacterTypeSchema =
 * pc|npc|enemy|neutral (default 'pc'), LyrianUnitTierSchema =
 * pc|heroic|boss|grunt (NOT NULL default 'pc'). The character_type
 * exclusion is load-bearing: Fort Caen seeds NPCs/enemies with
 * character_type npc/enemy while unit_tier keeps its 'pc' default.
 */
export const PLAYER_CHARACTER_SQL = `(
    character_type = 'pc'
    OR (unit_tier = 'pc' AND character_type NOT IN ('npc', 'enemy'))
)`;

export class CharacterRepository {
    constructor(private db: Database.Database) { }

    /**
     * Count player characters (see PLAYER_CHARACTER_SQL). Optional `ids`
     * scopes the count to a subset — e.g. scene_manage participants.
     */
    countPlayerCharacters(ids?: string[]): number {
        let sql = `SELECT COUNT(*) AS n FROM characters WHERE ${PLAYER_CHARACTER_SQL}`;
        const params: string[] = [];
        if (ids && ids.length > 0) {
            sql += ` AND id IN (${ids.map(() => '?').join(',')})`;
            params.push(...ids);
        }
        return (this.db.prepare(sql).get(...params) as { n: number }).n;
    }

    create(character: Character | NPC): void {
        // Determine if it's an NPC or Character for validation
        const isNPC = 'factionId' in character || 'behavior' in character;
        const validChar = isNPC ? NPCSchema.parse(character) : CharacterSchema.parse(character);

        const stmt = this.db.prepare(`
      INSERT INTO characters (id, name, stats, hp, max_hp, ac, level, xp, faction_id, behavior, character_type,
                               character_class, race, spell_slots, pact_magic_slots, known_spells, prepared_spells,
                               cantrips_known, max_spell_level, concentrating_on, conditions,
                               currency,
                               legendary_actions, legendary_actions_remaining, legendary_resistances,
                              legendary_resistances_remaining, has_lair_actions, resistances, vulnerabilities, immunities,
                               current_room_id, perception_bonus, stealth_bonus, resource_pools,
                               skill_proficiencies, save_proficiencies, expertise,
                               armor_proficiencies, weapon_proficiencies, tool_proficiencies, languages,
                               background, alignment,
                               main_stats_json, sub_stats_json, primary_race, ancestry, unit_tier,
                               spirit_core, exp, stored_exp, skybound_completed, mana, max_mana,
                               temp_hp, temp_mana, interlude_points, errand_points,
                               skills_json, expertises_json, elemental_masteries_json, injuries_json,
                               starvation_level, has_eaten_for_mana, astra_corruption_level, burden_limit,
                               clim, creation_breakthrough_exp,
                               owner_discord_id, owner_discord_name,
                               token_image_url, token_color, token_label,
                              created_at, updated_at)
      VALUES (@id, @name, @stats, @hp, @maxHp, @ac, @level, @xp, @factionId, @behavior, @characterType,
               @characterClass, @race, @spellSlots, @pactMagicSlots, @knownSpells, @preparedSpells,
               @cantripsKnown, @maxSpellLevel, @concentratingOn, @conditions,
               @currency,
               @legendaryActions, @legendaryActionsRemaining, @legendaryResistances,
              @legendaryResistancesRemaining, @hasLairActions, @resistances, @vulnerabilities, @immunities,
               @currentRoomId, @perceptionBonus, @stealthBonus, @resourcePools,
               @skillProficiencies, @saveProficiencies, @expertise,
               @armorProficiencies, @weaponProficiencies, @toolProficiencies, @languages,
               @background, @alignment,
               @mainStatsJson, @subStatsJson, @primaryRace, @ancestry, @unitTier,
               @spiritCore, @exp, @storedExp, @skyboundCompleted, @mana, @maxMana,
               @tempHp, @tempMana, @interludePoints, @errandPoints,
               @skillsJson, @expertisesJson, @elementalMasteriesJson, @injuriesJson,
               @starvationLevel, @hasEatenForMana, @astraCorruptionLevel, @burdenLimit,
               @clim, @creationBreakthroughExp,
               @ownerDiscordId, @ownerDiscordName,
               @tokenImageUrl, @tokenColor, @tokenLabel,
              @createdAt, @updatedAt)
    `);

        stmt.run({
            id: validChar.id,
            name: validChar.name,
            // Pure Lyrian characters carry no 5e legacy fields; stats/ac/level
            // are NOT NULL columns, so store sentinels ('{}' / -1 / 0) for
            // absent values and map them back to undefined in rowToCharacter.
            stats: validChar.stats ? JSON.stringify(validChar.stats) : '{}',
            hp: validChar.hp,
            maxHp: validChar.maxHp,
            ac: validChar.ac ?? -1,
            level: validChar.level ?? 0,
            xp: validChar.xp ?? 0,
            factionId: (validChar as NPC).factionId || null,
            behavior: (validChar as NPC).behavior || null,
            characterType: validChar.characterType || 'pc',
            // CRIT-002/006: Spellcasting fields
            characterClass: validChar.characterClass || 'fighter',
            race: validChar.race || 'Human',
            spellSlots: validChar.spellSlots ? JSON.stringify(validChar.spellSlots) : null,
            pactMagicSlots: validChar.pactMagicSlots ? JSON.stringify(validChar.pactMagicSlots) : null,
            knownSpells: JSON.stringify(validChar.knownSpells || []),
            preparedSpells: JSON.stringify(validChar.preparedSpells || []),
            cantripsKnown: JSON.stringify(validChar.cantripsKnown || []),
            maxSpellLevel: validChar.maxSpellLevel || 0,
            concentratingOn: validChar.concentratingOn || null,
            conditions: JSON.stringify(validChar.conditions || []),
            currency: JSON.stringify(validChar.currency || { clim: 0 }),
            // HIGH-007: Legendary creature fields
            legendaryActions: validChar.legendaryActions ?? null,
            legendaryActionsRemaining: validChar.legendaryActionsRemaining ?? null,
            legendaryResistances: validChar.legendaryResistances ?? null,
            legendaryResistancesRemaining: validChar.legendaryResistancesRemaining ?? null,
            hasLairActions: validChar.hasLairActions ? 1 : 0,
            resistances: JSON.stringify(validChar.resistances || []),
            vulnerabilities: JSON.stringify(validChar.vulnerabilities || []),
            immunities: JSON.stringify(validChar.immunities || []),
            // PHASE-1: Spatial awareness
            currentRoomId: validChar.currentRoomId || null,
            // PHASE-2: Social hearing mechanics skill bonuses
            perceptionBonus: validChar.perceptionBonus || 0,
            stealthBonus: validChar.stealthBonus || 0,
            // §10.3: Generalized resource pools (attentional_capacity et al.)
            resourcePools: JSON.stringify(validChar.resourcePools || {}),
            skillProficiencies: JSON.stringify(validChar.skillProficiencies || []),
            saveProficiencies: JSON.stringify(validChar.saveProficiencies || []),
            expertise: JSON.stringify(validChar.expertise || []),
            armorProficiencies: JSON.stringify(validChar.armorProficiencies || []),
            weaponProficiencies: JSON.stringify(validChar.weaponProficiencies || []),
            toolProficiencies: JSON.stringify(validChar.toolProficiencies || []),
            languages: JSON.stringify(validChar.languages || []),
            // BASTION: background, alignment (silent-drop fix)
            background: validChar.background ?? null,
            alignment: validChar.alignment ?? null,
            // P3.6: Lyrian Chronicles v0.13.3 character data (ADR-006)
            mainStatsJson: validChar.mainStats ? JSON.stringify(validChar.mainStats) : null,
            subStatsJson: validChar.subStats ? JSON.stringify(validChar.subStats) : null,
            primaryRace: validChar.primaryRace ?? null,
            ancestry: validChar.ancestry ?? null,
            unitTier: validChar.unitTier ?? 'pc',
            spiritCore: validChar.spiritCore ?? 0,
            exp: validChar.exp ?? 0,
            storedExp: validChar.storedExp ?? 0,
            skyboundCompleted: validChar.skyboundCompleted ? 1 : 0,
            mana: validChar.mana ?? 0,
            maxMana: validChar.maxMana ?? 0,
            tempHp: validChar.tempHp ?? 0,
            tempMana: validChar.tempMana ?? 0,
            interludePoints: validChar.interludePoints ?? 0,
            errandPoints: validChar.errandPoints ?? 0,
            skillsJson: JSON.stringify(validChar.skills ?? {}),
            expertisesJson: JSON.stringify(validChar.expertises ?? []),
            elementalMasteriesJson: JSON.stringify(validChar.elementalMasteries ?? []),
            injuriesJson: JSON.stringify(validChar.injuries ?? []),
            starvationLevel: validChar.starvationLevel ?? 0,
            hasEatenForMana: validChar.hasEatenForMana ? 1 : 0,
            astraCorruptionLevel: validChar.astraCorruptionLevel ?? 0,
            burdenLimit: validChar.burdenLimit ?? 10,
            clim: validChar.clim ?? 0,
            creationBreakthroughExp: validChar.creationBreakthroughExp ?? 0,
            ownerDiscordId: validChar.ownerDiscordId ?? null,
            ownerDiscordName: validChar.ownerDiscordName ?? null,
            // BM-A1: token visual identity (NULL = derive from sheet defaults).
            tokenImageUrl: validChar.tokenImageUrl ?? null,
            tokenColor: validChar.tokenColor ?? null,
            tokenLabel: validChar.tokenLabel ?? null,
            createdAt: validChar.createdAt,
            updatedAt: validChar.updatedAt,
        });
    }

    findById(id: string): Character | NPC | null {
        const stmt = this.db.prepare('SELECT * FROM characters WHERE id = ?');
        const row = stmt.get(id) as CharacterRow | undefined;

        if (!row) return null;
        return this.rowToCharacter(row);
    }

    /**
     * audit A2: batched token-visual fetch — one WHERE IN query returning only
     * the token-visual columns, instead of N+1 full-row findById hydrations.
     * Keyed by character id; absent fields are undefined (the builder merges
     * them over hydrated tokens, override wins).
     */
    findTokenVisuals(ids: string[]): Map<string, { ownerDiscordId?: string; tokenImageUrl?: string; tokenColor?: string; tokenLabel?: string }> {
        const out = new Map<string, { ownerDiscordId?: string; tokenImageUrl?: string; tokenColor?: string; tokenLabel?: string }>();
        if (ids.length === 0) return out;
        const placeholders = ids.map(() => '?').join(',');
        const stmt = this.db.prepare(
            `SELECT id, owner_discord_id, token_image_url, token_color, token_label
             FROM characters WHERE id IN (${placeholders})`
        );
        const rows = stmt.all(...ids) as Array<{ id: string; owner_discord_id: string | null; token_image_url: string | null; token_color: string | null; token_label: string | null }>;
        for (const row of rows) {
            out.set(row.id, {
                ownerDiscordId: row.owner_discord_id || undefined,
                tokenImageUrl: row.token_image_url || undefined,
                tokenColor: row.token_color || undefined,
                tokenLabel: row.token_label || undefined,
            });
        }
        return out;
    }

    findAll(filters?: { characterType?: CharacterType }): (Character | NPC)[] {
        let query = 'SELECT * FROM characters';
        const params: any[] = [];

        if (filters?.characterType) {
            query += ' WHERE character_type = ?';
            params.push(filters.characterType);
        }

        const stmt = this.db.prepare(query);
        const rows = stmt.all(...params) as CharacterRow[];
        return rows.map(row => this.rowToCharacter(row));
    }

    findByType(characterType: CharacterType): (Character | NPC)[] {
        const stmt = this.db.prepare('SELECT * FROM characters WHERE character_type = ?');
        const rows = stmt.all(characterType) as CharacterRow[];
        return rows.map(row => this.rowToCharacter(row));
    }

    update(id: string, updates: Partial<Character | NPC>): Character | NPC | null {
        const existing = this.findById(id);
        if (!existing) return null;

        const updated = {
            ...existing,
            ...updates,
            updatedAt: new Date().toISOString()
        };

        // Validate
        const isNPC = 'factionId' in updated || 'behavior' in updated;
        const validChar = isNPC ? NPCSchema.parse(updated) : CharacterSchema.parse(updated);

        const stmt = this.db.prepare(`
            UPDATE characters
            SET name = ?, stats = ?, hp = ?, max_hp = ?, ac = ?, level = ?, xp = ?,
                faction_id = ?, behavior = ?, character_type = ?,
                 character_class = ?, race = ?, spell_slots = ?, pact_magic_slots = ?,
                 known_spells = ?, prepared_spells = ?, cantrips_known = ?,
                 max_spell_level = ?, concentrating_on = ?, conditions = ?,
                 currency = ?,
                 legendary_actions = ?, legendary_actions_remaining = ?,
                legendary_resistances = ?, legendary_resistances_remaining = ?,
                 has_lair_actions = ?, resistances = ?, vulnerabilities = ?, immunities = ?,
                 current_room_id = ?, perception_bonus = ?, stealth_bonus = ?,
                 resource_pools = ?,
                 skill_proficiencies = ?, save_proficiencies = ?, expertise = ?,
                 armor_proficiencies = ?, weapon_proficiencies = ?, tool_proficiencies = ?, languages = ?,
                 background = ?, alignment = ?,
                 main_stats_json = ?, sub_stats_json = ?, primary_race = ?, ancestry = ?, unit_tier = ?,
                 spirit_core = ?, exp = ?, stored_exp = ?, skybound_completed = ?, mana = ?, max_mana = ?,
                 temp_hp = ?, temp_mana = ?, interlude_points = ?, errand_points = ?,
                 skills_json = ?, expertises_json = ?, elemental_masteries_json = ?, injuries_json = ?,
                 starvation_level = ?, has_eaten_for_mana = ?, astra_corruption_level = ?, burden_limit = ?,
                 clim = ?, creation_breakthrough_exp = ?,
                 owner_discord_id = ?, owner_discord_name = ?,
                 token_image_url = ?, token_color = ?, token_label = ?,
                updated_at = ?
            WHERE id = ?
        `);

        stmt.run(
            validChar.name,
            // Sentinels mirror create(): '{}' / -1 / 0 for absent 5e fields.
            validChar.stats ? JSON.stringify(validChar.stats) : '{}',
            validChar.hp,
            validChar.maxHp,
            validChar.ac ?? -1,
            validChar.level ?? 0,
            validChar.xp ?? 0,
            (validChar as NPC).factionId || null,
            (validChar as NPC).behavior || null,
            validChar.characterType || 'pc',
            // CRIT-002/006: Spellcasting fields
            validChar.characterClass || 'fighter',
            validChar.race || 'Human',
            validChar.spellSlots ? JSON.stringify(validChar.spellSlots) : null,
            validChar.pactMagicSlots ? JSON.stringify(validChar.pactMagicSlots) : null,
            JSON.stringify(validChar.knownSpells || []),
            JSON.stringify(validChar.preparedSpells || []),
            JSON.stringify(validChar.cantripsKnown || []),
            validChar.maxSpellLevel || 0,
            validChar.concentratingOn || null,
            JSON.stringify(validChar.conditions || []),
            JSON.stringify(validChar.currency || { clim: 0 }),
            // HIGH-007: Legendary creature fields
            validChar.legendaryActions ?? null,
            validChar.legendaryActionsRemaining ?? null,
            validChar.legendaryResistances ?? null,
            validChar.legendaryResistancesRemaining ?? null,
            validChar.hasLairActions ? 1 : 0,
            JSON.stringify(validChar.resistances || []),
            JSON.stringify(validChar.vulnerabilities || []),
            JSON.stringify(validChar.immunities || []),
            // PHASE-1: Spatial awareness
            validChar.currentRoomId || null,
            // PHASE-2: Social hearing mechanics skill bonuses
            validChar.perceptionBonus || 0,
            validChar.stealthBonus || 0,
            // §10.3: Generalized resource pools
            JSON.stringify(validChar.resourcePools || {}),
            JSON.stringify(validChar.skillProficiencies || []),
            JSON.stringify(validChar.saveProficiencies || []),
            JSON.stringify(validChar.expertise || []),
            JSON.stringify(validChar.armorProficiencies || []),
            JSON.stringify(validChar.weaponProficiencies || []),
            JSON.stringify(validChar.toolProficiencies || []),
            JSON.stringify(validChar.languages || []),
            // BASTION: background, alignment
            validChar.background ?? null,
            validChar.alignment ?? null,
            // P3.6: Lyrian Chronicles v0.13.3 character data (ADR-006)
            validChar.mainStats ? JSON.stringify(validChar.mainStats) : null,
            validChar.subStats ? JSON.stringify(validChar.subStats) : null,
            validChar.primaryRace ?? null,
            validChar.ancestry ?? null,
            validChar.unitTier ?? 'pc',
            validChar.spiritCore ?? 0,
            validChar.exp ?? 0,
            validChar.storedExp ?? 0,
            validChar.skyboundCompleted ? 1 : 0,
            validChar.mana ?? 0,
            validChar.maxMana ?? 0,
            validChar.tempHp ?? 0,
            validChar.tempMana ?? 0,
            validChar.interludePoints ?? 0,
            validChar.errandPoints ?? 0,
            JSON.stringify(validChar.skills ?? {}),
            JSON.stringify(validChar.expertises ?? []),
            JSON.stringify(validChar.elementalMasteries ?? []),
            JSON.stringify(validChar.injuries ?? []),
            validChar.starvationLevel ?? 0,
            validChar.hasEatenForMana ? 1 : 0,
            validChar.astraCorruptionLevel ?? 0,
            validChar.burdenLimit ?? 10,
            validChar.clim ?? 0,
            validChar.creationBreakthroughExp ?? 0,
            validChar.ownerDiscordId ?? null,
            validChar.ownerDiscordName ?? null,
            // BM-A1: token visual identity (NULL = derive from sheet defaults).
            validChar.tokenImageUrl ?? null,
            validChar.tokenColor ?? null,
            validChar.tokenLabel ?? null,
            validChar.updatedAt,
            id
        );

        return validChar;
    }

    /**
     * Write only the currency column. InventoryRepository used to issue its own
     * UPDATE against `characters`; routing it here keeps one writer per table.
     */
    updateCurrency(id: string, currency: { clim: number }): void {
        // Keep the scalar clim mirror (P3.6) in sync with currency.clim.
        // Ponytail #20: bump updated_at like every other writer — the row
        // must not go stale. ISO (not datetime('now')): the characters table
        // round-trips through CharacterSchema (z.string().datetime() requires
        // the T...Z form), and update() writes new Date().toISOString().
        this.db.prepare(
            'UPDATE characters SET currency = ?, clim = ?, updated_at = ? WHERE id = ?'
        ).run(JSON.stringify(currency), currency.clim ?? 0, new Date().toISOString(), id);
    }

    delete(id: string): boolean {
        const stmt = this.db.prepare('DELETE FROM characters WHERE id = ?');
        const result = stmt.run(id);
        return result.changes > 0;
    }

    private rowToCharacter(row: CharacterRow): Character | NPC {
        // P3.6 sentinels: pure Lyrian characters store '{}' / -1 / 0 for the
        // NOT NULL legacy 5e columns (stats/ac/level) — map them back to
        // undefined so a pure Lyrian character round-trips with zero 5e data.
        const legacyStats = row.stats ? JSON.parse(row.stats) : null;
        const base = {
            id: row.id,
            name: row.name,
            stats: legacyStats && legacyStats.str !== undefined ? legacyStats : undefined,
            hp: row.hp,
            maxHp: row.max_hp,
            ac: row.ac >= 0 ? row.ac : undefined,
            level: row.level >= 1 ? row.level : undefined,
            xp: row.xp ?? 0,
            characterType: (row.character_type as CharacterType) || 'pc',
            // CRIT-002/006: Spellcasting fields
            characterClass: row.character_class || 'fighter',
            race: row.race || 'Human',
            spellSlots: row.spell_slots ? JSON.parse(row.spell_slots) : undefined,
            pactMagicSlots: row.pact_magic_slots ? JSON.parse(row.pact_magic_slots) : undefined,
            knownSpells: row.known_spells ? JSON.parse(row.known_spells) : [],
            preparedSpells: row.prepared_spells ? JSON.parse(row.prepared_spells) : [],
            cantripsKnown: row.cantrips_known ? JSON.parse(row.cantrips_known) : [],
            maxSpellLevel: row.max_spell_level || 0,
            concentratingOn: row.concentrating_on || null,
            conditions: row.conditions ? JSON.parse(row.conditions) : [],
            currency: row.currency ? JSON.parse(row.currency) : { clim: 0 },
            // HIGH-007: Legendary creature fields
            legendaryActions: row.legendary_actions ?? undefined,
            legendaryActionsRemaining: row.legendary_actions_remaining ?? undefined,
            legendaryResistances: row.legendary_resistances ?? undefined,
            legendaryResistancesRemaining: row.legendary_resistances_remaining ?? undefined,
            hasLairActions: row.has_lair_actions === 1,
            resistances: row.resistances ? JSON.parse(row.resistances) : [],
            vulnerabilities: row.vulnerabilities ? JSON.parse(row.vulnerabilities) : [],
            immunities: row.immunities ? JSON.parse(row.immunities) : [],
            // PHASE-1: Spatial awareness
            currentRoomId: row.current_room_id || undefined,
            // PHASE-2: Social hearing mechanics skill bonuses
            perceptionBonus: row.perception_bonus ?? 0,
            stealthBonus: row.stealth_bonus ?? 0,
            // §10.3: Generalized resource pools (attentional_capacity et al.)
            resourcePools: row.resource_pools ? JSON.parse(row.resource_pools) : {},
            skillProficiencies: row.skill_proficiencies ? JSON.parse(row.skill_proficiencies) : [],
            saveProficiencies: row.save_proficiencies ? JSON.parse(row.save_proficiencies) : [],
            expertise: row.expertise ? JSON.parse(row.expertise) : [],
            armorProficiencies: row.armor_proficiencies ? JSON.parse(row.armor_proficiencies) : [],
            weaponProficiencies: row.weapon_proficiencies ? JSON.parse(row.weapon_proficiencies) : [],
            toolProficiencies: row.tool_proficiencies ? JSON.parse(row.tool_proficiencies) : [],
            languages: row.languages ? JSON.parse(row.languages) : [],
            background: row.background || undefined,
            alignment: row.alignment || undefined,
            // P3.6: Lyrian Chronicles v0.13.3 character data (ADR-006)
            mainStats: row.main_stats_json ? JSON.parse(row.main_stats_json) : undefined,
            subStats: row.sub_stats_json ? JSON.parse(row.sub_stats_json) : undefined,
            primaryRace: row.primary_race || undefined,
            ancestry: row.ancestry || undefined,
            unitTier: row.unit_tier || 'pc',
            spiritCore: row.spirit_core ?? 0,
            exp: row.exp ?? 0,
            storedExp: row.stored_exp ?? 0,
            skyboundCompleted: row.skybound_completed === 1,
            mana: row.mana ?? 0,
            maxMana: row.max_mana ?? 0,
            tempHp: row.temp_hp ?? 0,
            tempMana: row.temp_mana ?? 0,
            interludePoints: row.interlude_points ?? 0,
            errandPoints: row.errand_points ?? 0,
            skills: row.skills_json ? JSON.parse(row.skills_json) : undefined,
            expertises: row.expertises_json ? JSON.parse(row.expertises_json) : undefined,
            elementalMasteries: row.elemental_masteries_json ? JSON.parse(row.elemental_masteries_json) : [],
            injuries: row.injuries_json ? JSON.parse(row.injuries_json) : [],
            starvationLevel: row.starvation_level ?? 0,
            hasEatenForMana: row.has_eaten_for_mana === 1,
            astraCorruptionLevel: row.astra_corruption_level ?? 0,
            burdenLimit: row.burden_limit ?? 10,
            clim: row.clim ?? 0,
            creationBreakthroughExp: row.creation_breakthrough_exp ?? 0,
            ownerDiscordId: row.owner_discord_id || undefined,
            ownerDiscordName: row.owner_discord_name || undefined,
            // BM-A1: token visual identity (NULL -> undefined; the schema
            // treats an absent override as "derive from sheet defaults").
            tokenImageUrl: row.token_image_url || undefined,
            tokenColor: row.token_color || undefined,
            tokenLabel: row.token_label || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };

        if (row.faction_id || row.behavior) {
            return NPCSchema.parse({
                ...base,
                factionId: row.faction_id || undefined,
                behavior: row.behavior || undefined,
            });
        }

        return CharacterSchema.parse(base);
    }
}

interface CharacterRow {
    id: string;
    name: string;
    stats: string;
    hp: number;
    max_hp: number;
    ac: number;
    level: number;
    xp: number | null;
    faction_id: string | null;
    behavior: string | null;
    character_type: string | null;
    // CRIT-002/006: Spellcasting columns
    character_class: string | null;
    race: string | null;
    spell_slots: string | null;
    pact_magic_slots: string | null;
    known_spells: string | null;
    prepared_spells: string | null;
    cantrips_known: string | null;
    max_spell_level: number | null;
    concentrating_on: string | null;
    conditions: string | null;
    currency: string | null;
    // HIGH-007: Legendary creature columns
    legendary_actions: number | null;
    legendary_actions_remaining: number | null;
    legendary_resistances: number | null;
    legendary_resistances_remaining: number | null;
    has_lair_actions: number | null;
    resistances: string | null;
    vulnerabilities: string | null;
    immunities: string | null;
    // PHASE-1: Spatial awareness
    current_room_id: string | null;
    // PHASE-2: Social hearing mechanics skill bonuses
    perception_bonus: number | null;
    stealth_bonus: number | null;
    // §10.3: Generalized resource pools
    resource_pools: string | null;
    skill_proficiencies: string | null;
    save_proficiencies: string | null;
    expertise: string | null;
    armor_proficiencies: string | null;
    weapon_proficiencies: string | null;
    tool_proficiencies: string | null;
    languages: string | null;
    background: string | null;
    alignment: string | null;
    // P3.6: Lyrian Chronicles v0.13.3 columns (src/storage/migrations.ts)
    main_stats_json: string | null;
    sub_stats_json: string | null;
    primary_race: string | null;
    ancestry: string | null;
    unit_tier: string | null;
    spirit_core: number | null;
    exp: number | null;
    stored_exp: number | null;
    skybound_completed: number | null;
    mana: number | null;
    max_mana: number | null;
    temp_hp: number | null;
    temp_mana: number | null;
    interlude_points: number | null;
    errand_points: number | null;
    skills_json: string | null;
    expertises_json: string | null;
    elemental_masteries_json: string | null;
    injuries_json: string | null;
    starvation_level: number | null;
    has_eaten_for_mana: number | null;
    astra_corruption_level: number | null;
    burden_limit: number | null;
    clim: number | null;
    creation_breakthrough_exp: number | null;
    owner_discord_id: string | null;
    owner_discord_name: string | null;
    // BM-A1: token visual identity columns (src/storage/migrations.ts)
    token_image_url: string | null;
    token_color: string | null;
    token_label: string | null;
    created_at: string;
    updated_at: string;
}
