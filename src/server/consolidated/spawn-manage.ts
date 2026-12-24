/**
 * Consolidated spawn_manage tool
 * Replaces: spawn_equipped_character, spawn_populated_location, spawn_preset_encounter, spawn_preset_location, setup_tactical_encounter
 * 5 tools → 1 tool with 5 actions
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { matchAction, isGuidingError } from '../../utils/fuzzy-enum.js';

export interface McpResponse {
    content: Array<{ type: 'text'; text: string }>;
}
import { RichFormatter } from '../utils/formatter.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { PartyRepository } from '../../storage/repos/party.repo.js';
import { EncounterRepository } from '../../storage/repos/encounter.repo.js';
import { SpatialRepository } from '../../storage/repos/spatial.repo.js';
import { PoiRepository } from '../../storage/repos/poi.repo.js';
import type { SessionContext } from '../types.js';
import { CombatEngine, type CombatParticipant } from '../../engine/combat/engine.js';
import { computeLyrianDerivedStats } from '../../engine/lyrian/derived-stats.js';
import { extractEquippedArmorLoadout } from '../../engine/lyrian/armor.js';
import { getAstraCorruptionEffects } from '../../engine/lyrian/astra-corruption.js';
import { getCombatManager } from '../state/combat-manager.js';
// generateEncounterMap removed - using local simple renderer
import {
    expandCreatureTemplate,
    generateLyrianEnemy,
    getLyrianEnemyPreset,
    listCreaturePresets,
    listLyrianEnemyPresets,
    LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    type LyrianEnemyCategory,
    type LyrianGeneratedEnemy,
} from '../../data/creature-presets.js';
import { getPatternGenerator } from '../terrain-patterns.js';

// Pattern type inline definition
type TerrainPatternName = 'river_valley' | 'canyon' | 'arena' | 'mountain_pass' | 'maze' | 'maze_rooms';

// Simple ASCII map generator for spawned encounters
function generateEncounterMap(encounterData: { state: { tokens?: Array<{ position?: { x: number; y: number }; type?: string }>; participants?: Array<{ position?: { x: number; y: number }; name: string; isEnemy?: boolean }> } }, width: number, height: number): string {
    const state = encounterData.state;
    const grid: string[][] = [];
    
    // Initialize empty grid
    for (let y = 0; y < height; y++) {
        grid[y] = [];
        for (let x = 0; x < width; x++) {
            grid[y][x] = '.';
        }
    }
    
    // Place tokens
    if (state.tokens) {
        for (const token of state.tokens) {
            if (token.position && token.position.x >= 0 && token.position.x < width && 
                token.position.y >= 0 && token.position.y < height) {
                const symbol = token.type === 'pc' ? '@' : token.type === 'enemy' ? 'E' : 'N';
                grid[token.position.y][token.position.x] = symbol;
            }
        }
    }
    
    // Build ASCII output
    const lines: string[] = [];
    lines.push('┌' + '─'.repeat(width) + '┐');
    for (const row of grid) {
        lines.push('│' + row.join('') + '│');
    }
    lines.push('└' + '─'.repeat(width) + '┘');
    
    return lines.join('\n');
}
import { parsePosition } from '../../utils/schema-shorthand.js';
import {
    ENCOUNTER_PRESETS, type EncounterPreset, getEncountersByTag, getEncountersForLevel,
    listEncounterPresets, scaleEncounter,
    // P11.2: Lyrian party-balance encounter presets
    calculateLyrianEncounterBudget,
    evaluateLyrianEncounterRoster,
    getLyrianEncounterPreset,
    listLyrianEncounterPresets,
    type LyrianEncounterDifficulty,
    type LyrianEncounterPreset,
    type LyrianRosterEvaluation,
} from '../../data/encounter-presets.js';
import { lyrianParticipantStateFields } from '../../schema/encounter.js';
import type { Character } from '../../schema/character.js';

// Helper function to build a complete Character object
function buildCharacter(data: {
    id: string;
    name: string;
    stats: { str: number; dex: number; con: number; int: number; wis: number; cha: number };
    hp: number;
    maxHp: number;
    ac: number;
    level: number;
    characterType: 'pc' | 'npc' | 'enemy' | 'ally';
    race: string;
    characterClass: string;
    resistances?: string[];
    vulnerabilities?: string[];
    immunities?: string[];
    position?: { x: number; y: number };
    inventory?: string[];
    createdAt: string;
    updatedAt: string;
}): Character {
    return {
        id: data.id,
        name: data.name,
        stats: data.stats,
        hp: data.hp,
        maxHp: data.maxHp,
        ac: data.ac,
        level: data.level,
        xp: 0,
        characterType: data.characterType as any,
        race: data.race,
        characterClass: data.characterClass,
        conditions: [],
        perceptionBonus: 0,
        stealthBonus: 0,
        knownSpells: [],
        preparedSpells: [],
        cantripsKnown: [],
        maxSpellLevel: 0,
        concentratingOn: null,
        activeSpells: [],
        resistances: data.resistances || [],
        vulnerabilities: data.vulnerabilities || [],
        immunities: data.immunities || [],
        resourcePools: {},
        skillProficiencies: [],
        saveProficiencies: [],
        expertise: [],
        armorProficiencies: [],
        weaponProficiencies: [],
        toolProficiencies: [],
        languages: [],
        currency: { clim: 0 },
        // Lyrian v0.13.3 defaults (P3.1): spawned creatures start at baseline PC tier.
        unitTier: 'pc',
        spiritCore: 0,
        exp: 0,
        storedExp: 0,
        skyboundCompleted: false,
        tempHp: 0,
        tempMana: 0,
        interludePoints: 0,
        errandPoints: 0,
        elementalMasteries: [],
        injuries: [],
        starvationLevel: 0,
        hasEatenForMana: false,
        astraCorruptionLevel: 0,
        burdenLimit: 10,
        clim: 0,
        creationBreakthroughExp: 0,
        hasLairActions: false,
        position: data.position,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt
    };
}

const ACTIONS = [
    'spawn_character', 'spawn_location', 'spawn_encounter',
    'spawn_preset_location', 'spawn_tactical',
    // P11.2: Lyrian party-balance spawning
    'spawn_lyrian_enemy', 'spawn_lyrian_encounter', 'list_presets', 'budget_check'
] as const;

type SpawnAction = typeof ACTIONS[number];

function ensureDb() {
    const db = getDb();
    return {
        db,
        charRepo: new CharacterRepository(db),
        partyRepo: new PartyRepository(db),
        encounterRepo: new EncounterRepository(db),
        spatialRepo: new SpatialRepository(db),
        poiRepo: new PoiRepository(db)
    };
}

// Alias map for fuzzy action matching
const ALIASES: Record<string, SpawnAction> = {
    'character': 'spawn_character',
    'create_character': 'spawn_character',
    'spawn_equipped': 'spawn_character',
    'equipped_character': 'spawn_character',
    'location': 'spawn_location',
    'populated_location': 'spawn_location',
    'spawn_populated': 'spawn_location',
    'encounter': 'spawn_encounter',
    'preset_encounter': 'spawn_encounter',
    'random_encounter': 'spawn_encounter',
    'preset_location': 'spawn_preset_location',
    'preset': 'spawn_preset_location',
    'location_preset': 'spawn_preset_location',
    'tactical': 'spawn_tactical',
    'tactical_encounter': 'spawn_tactical',
    'setup_tactical': 'spawn_tactical',
    'combat_setup': 'spawn_tactical',
    // P11.2: Lyrian party-balance aliases
    'lyrian_enemy': 'spawn_lyrian_enemy',
    'lyrian_character': 'spawn_lyrian_enemy',
    'spawn_lyrian': 'spawn_lyrian_enemy',
    'lyrian_encounter': 'spawn_lyrian_encounter',
    'lyrian_preset_encounter': 'spawn_lyrian_encounter',
    'presets': 'list_presets',
    'list_encounters': 'list_presets',
    'list_lyrian_presets': 'list_presets',
    'budget': 'budget_check',
    'encounter_budget': 'budget_check',
    'party_balance': 'budget_check'
};

// Input schema combining all spawn actions
const SpawnManageInputSchema = z.object({
    action: z.string().describe('Action: spawn_character, spawn_location, spawn_encounter, spawn_preset_location, spawn_tactical'),

    // Common fields
    name: z.string().optional().describe('Name for spawned entity'),
    worldId: z.string().optional().describe('World ID for location spawning'),

    // spawn_character fields
    template: z.string().optional().describe('Creature template (e.g., "goblin", "orc_warrior")'),
    equipment: z.array(z.string()).optional().describe('Equipment to give the character'),
    position: z.string().optional().describe('Position as "x,y" string'),
    characterType: z.enum(['pc', 'npc', 'enemy', 'ally']).optional().default('enemy'),

    // spawn_location fields (populated)
    locationType: z.string().optional().describe('Location type (tavern, shop, temple, etc.)'),
    npcs: z.array(z.object({
        name: z.string(),
        role: z.string(),
        race: z.string().optional().default('Human'),
        behavior: z.string().optional()
    })).optional().describe('NPCs to spawn in location'),
    rooms: z.array(z.object({
        name: z.string(),
        description: z.string().optional(),
        exits: z.array(z.string()).optional()
    })).optional().describe('Rooms in the location'),

    // spawn_encounter fields
    preset: z.string().optional().describe('Encounter preset ID'),
    random: z.boolean().optional().describe('Select random encounter'),
    difficulty: z.enum(['easy', 'medium', 'hard', 'deadly']).optional(),
    level: z.number().int().min(1).max(20).optional(),
    tags: z.array(z.string()).optional().describe('Tags to filter random encounters'),
    partySize: z.number().int().min(1).max(10).optional().default(4),
    partyLevel: z.number().int().min(1).max(20).optional(),
    partyId: z.string().optional().describe('Party ID for encounter setup'),
    partyPositions: z.array(z.string()).optional().describe('Party starting positions'),
    seed: z.string().optional().describe('Random seed for determinism'),

    // Lyrian party-balance fields (P11.2)
    ruleset: z.enum(['lyrian', 'legacy']).optional().describe('Ruleset for spawn_encounter: "lyrian" routes to the Lyrian preset registry (a preset id that exists only in LYRIAN_ENCOUNTER_PRESETS routes there automatically)'),
    partySpiritCore: z.number().int().min(0).optional().describe('Party Spirit Core (total EXP spent) the Lyrian enemies/encounter are balanced against; +1 enemy main-stat total per ~800 above the SC 1000 baseline'),
    unitTier: z.enum(['grunt', 'heroic', 'boss']).optional().describe('Override the Lyrian enemy unit tier (stat band + AP/RP economy follow)'),
    dangerLevel: z.enum(['F', 'E', 'D', 'C']).optional().describe('Override the reported Lyrian danger level (party SC band)'),

    // spawn_preset_location fields
    x: z.number().int().min(0).optional().describe('X coordinate'),
    y: z.number().int().min(0).optional().describe('Y coordinate'),
    customName: z.string().optional().describe('Override default name'),
    spawnNpcs: z.boolean().optional().default(false),
    discoveryState: z.enum(['unknown', 'rumored', 'discovered', 'explored', 'mapped']).optional().default('discovered'),

    // spawn_tactical fields
    participants: z.array(z.object({
        template: z.string().describe('Creature template'),
        name: z.string().optional(),
        position: z.string().describe('Position as "x,y"'),
        isEnemy: z.boolean().optional().default(true)
    })).optional().describe('Combat participants'),
    terrain: z.object({
        obstacles: z.array(z.string()).optional(),
        difficultTerrain: z.array(z.string()).optional(),
        water: z.array(z.string()).optional(),
        pattern: z.string().optional()
    }).optional().describe('Terrain configuration'),
    gridSize: z.object({
        width: z.number().int().min(5).max(100).default(20),
        height: z.number().int().min(5).max(100).default(20)
    }).optional().describe('Combat grid dimensions')
});

type SpawnManageInput = z.infer<typeof SpawnManageInputSchema>;

const SpawnManageActionSchemas = {
    spawn_character: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_character'),
            template: z.string().describe('Creature template (e.g., "goblin", "orc_warrior")')
        }),
        aliases: ['character', 'create_character', 'spawn_equipped', 'equipped_character'],
        description: 'Spawn an equipped character from a creature template (Lyrian Chronicles v0.13.3: Lyrian enemies use spawn_lyrian_enemy; legacy 5e stat block — stats/AC/CR)'
    },
    spawn_location: {
        schema: SpawnManageInputSchema.extend({ action: z.literal('spawn_location') }),
        aliases: ['location', 'populated_location', 'spawn_populated'],
        description: 'Spawn a populated location with optional NPCs and rooms'
    },
    spawn_encounter: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_encounter')
        }).refine(args => Boolean(args.preset || args.random), {
            message: 'spawn_encounter requires preset or random=true',
            path: ['preset']
        }),
        aliases: ['encounter', 'preset_encounter', 'random_encounter'],
        description: 'Spawn an encounter from a preset or random encounter filter'
    },
    spawn_preset_location: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_preset_location'),
            worldId: z.string().describe('World ID for location spawning'),
            preset: z.string().describe('Location preset ID'),
            x: z.number().int().min(0).describe('X coordinate'),
            y: z.number().int().min(0).describe('Y coordinate')
        }),
        aliases: ['preset_location', 'preset', 'location_preset'],
        description: 'Spawn a preset location at world coordinates'
    },
    spawn_tactical: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_tactical'),
            participants: z.array(z.object({
                template: z.string().describe('Creature template'),
                name: z.string().optional(),
                position: z.string().describe('Position as "x,y"'),
                isEnemy: z.boolean().optional().default(true)
            })).min(1).describe('Combat participants')
        }),
        aliases: ['tactical', 'tactical_encounter', 'setup_tactical', 'combat_setup'],
        description: 'Set up a tactical encounter with explicit participants'
    },
    // ─────────────────────────────────────────────────────────────────────────
    // P11.2: Lyrian party-balance actions
    // ─────────────────────────────────────────────────────────────────────────
    spawn_lyrian_enemy: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_lyrian_enemy'),
            template: z.string().describe('Lyrian enemy preset id/name/archetype (e.g., "hobgoblin_fighter", "hooge-farker", "fiend")')
        }),
        aliases: ['lyrian_enemy', 'lyrian_character', 'spawn_lyrian'],
        description: 'Spawn a single Lyrian enemy scaled to the party Spirit Core (full Lyrian sheet + derived stats)'
    },
    spawn_lyrian_encounter: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('spawn_lyrian_encounter'),
            preset: z.string().describe('Lyrian encounter preset ID (e.g., "goblin_ambush", "hooge_farkers_lair")')
        }),
        aliases: ['lyrian_encounter', 'lyrian_preset_encounter'],
        description: 'Spawn a Lyrian encounter from LYRIAN_ENCOUNTER_PRESETS with party-balance budget validation'
    },
    list_presets: {
        schema: SpawnManageInputSchema.extend({ action: z.literal('list_presets') }),
        aliases: ['presets', 'list_encounters', 'list_lyrian_presets'],
        description: 'List Lyrian encounter + enemy presets (Lyrian Chronicles v0.13.3; plus legacy 5e preset counts)'
    },
    budget_check: {
        schema: SpawnManageInputSchema.extend({
            action: z.literal('budget_check'),
            partySize: z.number().int().min(1).max(10).describe('Party size')
        }),
        aliases: ['budget', 'encounter_budget', 'party_balance'],
        description: 'Check the Lyrian party-balance budget (1 PC = 1 Heroic = 4 Grunts; 1 Boss = 4 PCs)'
    }
};

// Action handlers
async function handleSpawnCharacter(input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const { charRepo } = ensureDb();
    const now = new Date().toISOString();

    if (!input.template) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_character requires template parameter') +
                    RichFormatter.embedJson({ error: true, message: 'template required' }, 'SPAWN_MANAGE')
            }]
        };
    }

    const preset = expandCreatureTemplate(input.template, input.name);
    if (!preset) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Unknown creature template: ${input.template}`) +
                    RichFormatter.embedJson({ error: true, message: `Unknown template: ${input.template}` }, 'SPAWN_MANAGE')
            }]
        };
    }

    const pos = input.position ? parsePosition(input.position) : { x: 0, y: 0 };
    const characterId = randomUUID();

    const character = buildCharacter({
        id: characterId,
        name: preset.name,
        stats: preset.stats,
        hp: preset.hp,
        maxHp: preset.maxHp,
        ac: preset.ac,
        level: preset.level,
        characterType: input.characterType || preset.characterType || 'enemy',
        race: preset.race || 'Unknown',
        characterClass: preset.characterClass || 'monster',
        resistances: preset.resistances || [],
        vulnerabilities: preset.vulnerabilities || [],
        immunities: preset.immunities || [],
        position: pos,
        inventory: input.equipment || [],
        createdAt: now,
        updatedAt: now
    });

    charRepo.create(character);

    let output = RichFormatter.header('Character Spawned', '👤');
    output += RichFormatter.keyValue({
        'ID': characterId,
        'Name': preset.name,
        'Template': input.template,
        'HP': `${preset.hp}/${preset.maxHp}`,
        'AC': preset.ac,
        'Position': `(${pos.x}, ${pos.y})`
    });

    if (input.equipment && input.equipment.length > 0) {
        output += RichFormatter.section('Equipment');
        output += RichFormatter.list(input.equipment);
    }

    const result = {
        success: true,
        actionType: 'spawn_character',
        characterId,
        name: preset.name,
        template: input.template,
        hp: preset.hp,
        maxHp: preset.maxHp,
        ac: preset.ac,
        position: pos,
        equipment: input.equipment || []
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleSpawnLocation(input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const { charRepo, db } = ensureDb();
    const now = new Date().toISOString();

    const locationId = randomUUID();
    const locationName = input.name || `${input.locationType || 'Location'}-${locationId.slice(0, 8)}`;

    // Create NPCs if provided
    const createdNpcs: Array<{ id: string; name: string; role: string }> = [];
    if (input.npcs && input.npcs.length > 0) {
        for (const npcData of input.npcs) {
            const npcId = randomUUID();
            const npc = {
                id: npcId,
                name: npcData.name,
                race: npcData.race || 'Human',
                characterClass: npcData.role,
                characterType: 'npc' as const,
                behavior: npcData.behavior,
                hp: 10,
                maxHp: 10,
                ac: 10,
                level: 1,
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                createdAt: now,
                updatedAt: now,
                metadata: JSON.stringify({ location: locationName, locationId })
            };
            charRepo.create(npc as any);
            createdNpcs.push({ id: npcId, name: npcData.name, role: npcData.role });
        }
    }

    // Create rooms if provided
    const createdRooms: Array<{ id: string; name: string }> = [];
    if (input.rooms && input.rooms.length > 0) {
        for (const roomData of input.rooms) {
            const roomId = randomUUID();
            // Store room in database (simplified - real impl would use room repo)
            db.prepare(`
                INSERT OR REPLACE INTO rooms (id, networkId, name, description, exits, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                roomId,
                locationId,
                roomData.name,
                roomData.description || '',
                JSON.stringify(roomData.exits || []),
                now,
                now
            );
            createdRooms.push({ id: roomId, name: roomData.name });
        }
    }

    let output = RichFormatter.header('Location Spawned', '🏠');
    output += RichFormatter.keyValue({
        'ID': locationId,
        'Name': locationName,
        'Type': input.locationType || 'generic',
        'NPCs': createdNpcs.length,
        'Rooms': createdRooms.length
    });

    if (createdNpcs.length > 0) {
        output += RichFormatter.section('NPCs');
        const npcRows = createdNpcs.map(n => [n.name, n.role]);
        output += RichFormatter.table(['Name', 'Role'], npcRows);
    }

    if (createdRooms.length > 0) {
        output += RichFormatter.section('Rooms');
        output += RichFormatter.list(createdRooms.map(r => r.name));
    }

    const result = {
        success: true,
        actionType: 'spawn_location',
        locationId,
        name: locationName,
        type: input.locationType,
        npcs: createdNpcs,
        rooms: createdRooms
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleSpawnEncounter(input: SpawnManageInput, ctx: SessionContext): Promise<McpResponse> {
    const { charRepo, encounterRepo, partyRepo } = ensureDb();
    const combatManager = getCombatManager();
    const now = new Date().toISOString();

    // P11.2: Lyrian routing — explicit ruleset, or a preset id that exists
    // only in the Lyrian registry (legacy-first keeps the 5e ids intact).
    if (input.ruleset === 'lyrian'
        || (input.preset !== undefined && ENCOUNTER_PRESETS[input.preset] === undefined
            && getLyrianEncounterPreset(input.preset) !== null)) {
        return handleSpawnLyrianEncounter(input, ctx);
    }

    // Get encounter preset
    let encounterData: EncounterPreset | undefined;
    if (input.preset) {
        encounterData = ENCOUNTER_PRESETS[input.preset];
        if (!encounterData) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unknown encounter preset: ${input.preset}`) +
                        RichFormatter.embedJson({ error: true, message: `Unknown preset: ${input.preset}` }, 'SPAWN_MANAGE')
                }]
            };
        }
    } else if (input.random) {
        let candidates: EncounterPreset[] = [];
        if (input.tags && input.tags.length > 0) {
            // Get encounters matching any of the tags
            for (const tag of input.tags) {
                candidates = [...candidates, ...getEncountersByTag(tag)];
            }
            // Filter by difficulty if specified
            if (input.difficulty && candidates.length > 0) {
                const filtered = candidates.filter(e => e.difficulty === input.difficulty);
                if (filtered.length > 0) candidates = filtered;
            }
        } else if (input.level) {
            candidates = getEncountersForLevel(input.level);
            // Filter by difficulty if specified
            if (input.difficulty && candidates.length > 0) {
                const filtered = candidates.filter(e => e.difficulty === input.difficulty);
                if (filtered.length > 0) candidates = filtered;
            }
        } else {
            // Pick from all presets
            candidates = Object.values(ENCOUNTER_PRESETS);
        }

        if (candidates.length > 0) {
            encounterData = candidates[Math.floor(Math.random() * candidates.length)];
        }
    }

    if (!encounterData) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('No matching encounter found') +
                    RichFormatter.embedJson({ error: true, message: 'No matching encounter' }, 'SPAWN_MANAGE')
            }]
        };
    }

    // Scale if needed
    if (input.partySize && input.partyLevel) {
        encounterData = scaleEncounter(encounterData, input.partyLevel, input.partySize);
    }

    // Create participants
    const participants: CombatParticipant[] = [];
    const createdCharacterIds: string[] = [];

    for (const participant of encounterData.participants || []) {
        for (let i = 0; i < (participant.count || 1); i++) {
            const preset = expandCreatureTemplate(participant.template, participant.name);
            if (!preset) continue;

            const characterId = randomUUID();
            const pos = participant.position
                ? parsePosition(participant.position)
                : { x: Math.floor(Math.random() * 10), y: Math.floor(Math.random() * 10) };

            const character = buildCharacter({
                id: characterId,
                name: (participant.count || 1) > 1 ? `${preset.name} ${i + 1}` : preset.name,
                stats: preset.stats,
                hp: preset.hp,
                maxHp: preset.maxHp,
                ac: preset.ac,
                level: preset.level,
                characterType: 'enemy',
                race: preset.race || 'Unknown',
                characterClass: preset.characterClass || 'monster',
                position: pos,
                createdAt: now,
                updatedAt: now
            });

            charRepo.create(character);
            createdCharacterIds.push(characterId);

            const dexMod = Math.floor((preset.stats.dex - 10) / 2);
            participants.push({
                id: characterId,
                name: character.name,
                hp: preset.hp,
                maxHp: preset.maxHp,
                ac: preset.ac,
                attackDamage: preset.defaultAttack?.damage,
                attackBonus: preset.defaultAttack?.toHit,
                initiative: 0,
                initiativeBonus: dexMod,
                isEnemy: true,
                conditions: [],
                position: pos,
                size: preset.size || 'medium',
                movementSpeed: preset.speed || 30,
                movementRemaining: preset.speed || 30,
                resistances: preset.resistances || [],
                vulnerabilities: preset.vulnerabilities || [],
                immunities: preset.immunities || []
            });
        }
    }

    // Add party members if provided
    if (input.partyId) {
        const party = partyRepo.getPartyWithMembers(input.partyId);
        if (party && party.members) {
            const positions = input.partyPositions || [];
            for (let i = 0; i < party.members.length; i++) {
                const member = party.members[i];
                const char = member.character;
                const pos = positions[i] ? parsePosition(positions[i]) : { x: 15 + i, y: 10 };
                const dexMod = Math.floor((char.stats.dex - 10) / 2);

                participants.push({
                    id: char.id,
                    name: char.name,
                    hp: char.hp,
                    maxHp: char.maxHp,
                    ac: char.ac || 10,
                    initiative: 0,
                    initiativeBonus: dexMod,
                    isEnemy: false,
                    conditions: [],
                    position: pos,
                    size: 'medium',
                    movementSpeed: 30,
                    movementRemaining: 30,
                    resistances: [],
                    vulnerabilities: [],
                    immunities: []
                });
            }
        }
    }

    // Create encounter
    const encounterId = `encounter-${input.seed || randomUUID()}-${Date.now()}`;
    const namespacedId = `${ctx.sessionId}:${encounterId}`;
    const engine = new CombatEngine(input.seed || randomUUID());
    const encounterState = engine.startEncounter(participants);
    combatManager.create(namespacedId, engine);

    // Save to database
    encounterRepo.create({
        id: encounterId,
        tokens: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            initiativeBonus: p.initiativeBonus,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            hp: p.hp,
            maxHp: p.maxHp,
            conditions: p.conditions,
            position: p.position,
            movementSpeed: p.movementSpeed ?? 30,
            size: p.size ?? 'medium'
        })),
        round: encounterState.round,
        activeTokenId: encounterState.turnOrder[encounterState.currentTurnIndex],
        status: 'active',
        terrain: encounterData.terrain ? { ...encounterData.terrain, obstacles: encounterData.terrain.obstacles || [] } : { obstacles: [] },
        props: [],
        gridBounds: { minX: 0, maxX: 20, minY: 0, maxY: 20 },
        createdAt: now,
        updatedAt: now
    });

    const asciiMap = generateEncounterMap({ state: encounterState }, 20, 20);

    let output = RichFormatter.header('Encounter Spawned', '⚔️');
    output += RichFormatter.keyValue({
        'ID': encounterId,
        'Preset': input.preset || 'random',
        'Difficulty': encounterData.difficulty || 'medium',
        'Enemies': participants.filter(p => p.isEnemy).length,
        'Allies': participants.filter(p => !p.isEnemy).length,
        'Round': encounterState.round
    });

    output += RichFormatter.section('Battle Map');
    output += '```\n' + asciiMap + '\n```\n';

    output += RichFormatter.section('Turn Order');
    const turnRows = encounterState.participants.map((p: CombatParticipant, i: number) => [
        i === encounterState.currentTurnIndex ? '►' : '',
        p.name,
        (p.initiative ?? 0).toString(),
        `${p.hp}/${p.maxHp}`,
        p.isEnemy ? 'Enemy' : 'Ally'
    ]);
    output += RichFormatter.table(['', 'Name', 'Init', 'HP', 'Side'], turnRows);

    const result = {
        success: true,
        actionType: 'spawn_encounter',
        encounterId,
        preset: input.preset,
        difficulty: encounterData.difficulty,
        round: encounterState.round,
        participants: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            hp: p.hp,
            maxHp: p.maxHp,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            position: p.position
        })),
        turnOrder: encounterState.turnOrder,
        currentTurnIndex: encounterState.currentTurnIndex
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleSpawnPresetLocation(input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    if (!input.worldId || input.x === undefined || input.y === undefined) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_preset_location requires worldId, x, y') +
                    RichFormatter.embedJson({ error: true, message: 'worldId, x, y required' }, 'SPAWN_MANAGE')
            }]
        };
    }

    if (!input.preset) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_preset_location requires preset') +
                    RichFormatter.embedJson({ error: true, message: 'preset required' }, 'SPAWN_MANAGE')
            }]
        };
    }

    const { charRepo, spatialRepo, poiRepo } = ensureDb();
    const now = new Date().toISOString();

    // Location presets (simplified - real impl would use data files)
    const locationPresets: Record<string, any> = {
        'generic_tavern': {
            name: 'The Rusty Tankard',
            type: 'tavern',
            rooms: [
                { name: 'Common Room', description: 'A busy tavern common room' },
                { name: 'Kitchen', description: 'A warm kitchen' },
                { name: 'Upstairs Rooms', description: 'Guest rooms' }
            ],
            npcs: [
                { name: 'Barkeep', role: 'Innkeeper', race: 'Human' },
                { name: 'Serving Wench', role: 'Server', race: 'Human' }
            ]
        },
        'dungeon_entrance': {
            name: 'Dark Cave Entrance',
            type: 'dungeon',
            rooms: [
                { name: 'Cave Mouth', description: 'A dark cave entrance' },
                { name: 'Entry Chamber', description: 'First chamber of the dungeon' }
            ],
            npcs: []
        },
        'forest_clearing': {
            name: 'Forest Clearing',
            type: 'wilderness',
            rooms: [
                { name: 'Clearing', description: 'A peaceful forest clearing' }
            ],
            npcs: []
        }
    };

    const presetData = locationPresets[input.preset];
    if (!presetData) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Unknown location preset: ${input.preset}`) +
                    RichFormatter.embedJson({ error: true, message: `Unknown preset: ${input.preset}` }, 'SPAWN_MANAGE')
            }]
        };
    }

    const locationId = randomUUID();
    const locationName = input.customName || presetData.name;

    const biomeContext = presetData.type === 'dungeon'
        ? 'dungeon'
        : presetData.type === 'tavern'
            ? 'urban'
            : 'forest';

    // Persist the location in the canonical spatial graph and POI tables.
    spatialRepo.createNetwork({
        id: locationId,
        name: locationName,
        type: 'cluster',
        worldId: input.worldId,
        centerX: input.x,
        centerY: input.y,
        createdAt: now,
        updatedAt: now
    });

    // Create rooms
    const createdRooms: Array<{ id: string; name: string }> = [];
    for (const roomData of presetData.rooms) {
        const roomId = randomUUID();
        spatialRepo.create({
            id: roomId,
            name: roomData.name,
            baseDescription: roomData.description.length >= 10
                ? roomData.description
                : `${roomData.description} awaits exploration.`,
            biomeContext,
            atmospherics: [],
            networkId: locationId,
            exits: [],
            entityIds: [],
            createdAt: now,
            updatedAt: now,
            visitedCount: 0
        });
        createdRooms.push({ id: roomId, name: roomData.name });
    }

    // Link preset rooms into a traversable sequence.
    for (let i = 1; i < createdRooms.length; i++) {
        spatialRepo.addExit(createdRooms[i - 1].id, {
            direction: 'east',
            targetNodeId: createdRooms[i].id,
            type: 'OPEN'
        });
        spatialRepo.addExit(createdRooms[i].id, {
            direction: 'west',
            targetNodeId: createdRooms[i - 1].id,
            type: 'OPEN'
        });
    }

    // Create POI
    const poiId = randomUUID();
    poiRepo.create({
        id: poiId,
        worldId: input.worldId,
        name: locationName,
        type: presetData.type,
        x: input.x,
        y: input.y,
        discoveryState: input.discoveryState || 'discovered',
        discoveryDc: 15,
        networkId: locationId,
        createdAt: now,
        updatedAt: now
    });

    // Create NPCs if requested
    const createdNpcs: Array<{ id: string; name: string; role: string }> = [];
    if (input.spawnNpcs && presetData.npcs.length > 0) {
        for (const npcData of presetData.npcs) {
            const npcId = randomUUID();
            charRepo.create({
                id: npcId,
                name: npcData.name,
                race: npcData.race,
                characterClass: npcData.role,
                characterType: 'npc',
                hp: 10,
                maxHp: 10,
                ac: 10,
                level: 1,
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                createdAt: now,
                updatedAt: now
            } as any);
            if (createdRooms[0]) spatialRepo.addEntityToRoom(createdRooms[0].id, npcId);
            createdNpcs.push({ id: npcId, name: npcData.name, role: npcData.role });
        }
    }

    let output = RichFormatter.header('Preset Location Spawned', '🏰');
    output += RichFormatter.keyValue({
        'POI ID': poiId,
        'Network ID': locationId,
        'Name': locationName,
        'Preset': input.preset,
        'Position': `(${input.x}, ${input.y})`,
        'Discovery': input.discoveryState || 'discovered',
        'Rooms': createdRooms.length,
        'NPCs': createdNpcs.length
    });

    const result = {
        success: true,
        actionType: 'spawn_preset_location',
        poiId,
        networkId: locationId,
        name: locationName,
        preset: input.preset,
        position: { x: input.x, y: input.y },
        rooms: createdRooms,
        npcs: createdNpcs
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleSpawnTactical(input: SpawnManageInput, ctx: SessionContext): Promise<McpResponse> {
    if (!input.participants || input.participants.length === 0) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_tactical requires participants array') +
                    RichFormatter.embedJson({ error: true, message: 'participants required' }, 'SPAWN_MANAGE')
            }]
        };
    }

    const { charRepo, encounterRepo } = ensureDb();
    const combatManager = getCombatManager();
    const now = new Date().toISOString();

    const participants: CombatParticipant[] = [];
    const createdCharacterIds: string[] = [];

    for (const p of input.participants) {
        const preset = expandCreatureTemplate(p.template, p.name);
        if (!preset) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unknown template: ${p.template}`) +
                        RichFormatter.embedJson({ error: true, message: `Unknown template: ${p.template}` }, 'SPAWN_MANAGE')
                }]
            };
        }

        const pos = parsePosition(p.position);
        const characterId = randomUUID();

        const character = buildCharacter({
            id: characterId,
            name: preset.name,
            stats: preset.stats,
            hp: preset.hp,
            maxHp: preset.maxHp,
            ac: preset.ac,
            level: preset.level,
            characterType: p.isEnemy ? 'enemy' : 'ally',
            race: preset.race || 'Unknown',
            characterClass: preset.characterClass || 'monster',
            position: pos,
            createdAt: now,
            updatedAt: now
        });

        charRepo.create(character);
        createdCharacterIds.push(characterId);

        const dexMod = Math.floor((preset.stats.dex - 10) / 2);
        participants.push({
            id: characterId,
            name: preset.name,
            hp: preset.hp,
            maxHp: preset.maxHp,
            ac: preset.ac,
            attackDamage: preset.defaultAttack?.damage,
            attackBonus: preset.defaultAttack?.toHit,
            initiative: 0,
            initiativeBonus: dexMod,
            isEnemy: p.isEnemy ?? true,
            conditions: [],
            position: pos,
            size: preset.size || 'medium',
            movementSpeed: preset.speed || 30,
            movementRemaining: preset.speed || 30,
            resistances: preset.resistances || [],
            vulnerabilities: preset.vulnerabilities || [],
            immunities: preset.immunities || []
        });
    }

    // Build terrain
    const width = input.gridSize?.width || 20;
    const height = input.gridSize?.height || 20;
    let terrain: { obstacles: string[]; difficultTerrain?: string[]; water?: string[] } = {
        obstacles: input.terrain?.obstacles || [],
        difficultTerrain: input.terrain?.difficultTerrain,
        water: input.terrain?.water
    };

    if (input.terrain?.pattern) {
        const validPatterns: TerrainPatternName[] = ['river_valley', 'canyon', 'arena', 'mountain_pass', 'maze', 'maze_rooms'];
        if (validPatterns.includes(input.terrain.pattern as TerrainPatternName)) {
            const patternGen = getPatternGenerator(input.terrain.pattern as TerrainPatternName);
            const patternTerrain = patternGen(0, 0, width, height);
            terrain = {
                obstacles: [...terrain.obstacles, ...patternTerrain.obstacles],
                difficultTerrain: [...(terrain.difficultTerrain || []), ...(patternTerrain.difficultTerrain || [])],
                water: [...(terrain.water || []), ...(patternTerrain.water || [])]
            };
        }
    }

    // Create encounter
    const encounterId = `encounter-${input.seed || randomUUID()}-${Date.now()}`;
    const namespacedId = `${ctx.sessionId}:${encounterId}`;
    const engine = new CombatEngine(input.seed || randomUUID());
    const encounterState = engine.startEncounter(participants);
    (encounterState as any).terrain = terrain;
    combatManager.create(namespacedId, engine);

    // Save to database
    encounterRepo.create({
        id: encounterId,
        tokens: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            initiativeBonus: p.initiativeBonus,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            hp: p.hp,
            maxHp: p.maxHp,
            conditions: p.conditions,
            position: p.position,
            movementSpeed: p.movementSpeed ?? 30,
            size: p.size ?? 'medium'
        })),
        round: encounterState.round,
        activeTokenId: encounterState.turnOrder[encounterState.currentTurnIndex],
        status: 'active',
        terrain,
        props: [],
        gridBounds: { minX: 0, maxX: width, minY: 0, maxY: height },
        createdAt: now,
        updatedAt: now
    });

    const asciiMap = generateEncounterMap({ state: encounterState }, width, height);

    let output = RichFormatter.header('Tactical Encounter Created', '🎯');
    output += RichFormatter.keyValue({
        'ID': encounterId,
        'Grid': `${width}x${height}`,
        'Participants': participants.length,
        'Round': encounterState.round
    });

    output += RichFormatter.section('Battle Map');
    output += '```\n' + asciiMap + '\n```\n';

    const result = {
        success: true,
        actionType: 'spawn_tactical',
        encounterId,
        gridSize: { width, height },
        round: encounterState.round,
        participants: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            hp: p.hp,
            maxHp: p.maxHp,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            position: p.position
        })),
        turnOrder: encounterState.turnOrder,
        terrain
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

// ═══════════════════════════════════════════════════════════════════════════
// P11.2: LYRIAN PARTY-BALANCE SPAWNING
// ═══════════════════════════════════════════════════════════════════════════
//
// Enemies are generated with generateLyrianEnemy (P11.1: tier band floor +
// 1 main-stat total per ~800 party SC above the SC 1000 baseline, archetype
// stat weights, computeLyrianDerivedStats) and persisted as pure Lyrian
// character sheets (character-manage P3.7 pattern: legacy 5e stats/ac/level
// stay unset — the repo stores sentinels and rowToCharacter maps them back
// to undefined). Encounters run through CombatEngine with ruleset 'lyrian'
// (1d4 initiative, AP/RP economy) and persist the Lyrian participant state
// on the encounter tokens.
// ═══════════════════════════════════════════════════════════════════════════

/** Category → display race for spawned Lyrian enemies. */
const LYRIAN_ENEMY_RACE_BY_CATEGORY: Record<LyrianEnemyCategory, string> = {
    hobgoblin: 'Hobgoblin',
    bandit: 'Human',
    beast: 'Beast',
    mount: 'Mount',
    fiend: 'Fiend',
    armatae: 'Armatae',
    // A Grave Mistake module types (printed "Type:" lines).
    undead: 'Undead',
    elemental: 'Elemental',
    humanoid: 'Humanoid',
};

/**
 * Build a pure Lyrian enemy character sheet. Legacy 5e stats/ac/level stay
 * unset: CharacterRepository stores '{}' / -1 / 0 sentinels for absent
 * values and rowToCharacter maps them back to undefined (P3.6), so the row
 * round-trips with zero 5e data. HP/mana carry the derived maxima; the
 * persisted sheet carries mainStats/subStats/unitTier/clim.
 */
export function buildLyrianEnemyCharacter(data: {
    id: string;
    name: string;
    generated: LyrianGeneratedEnemy;
    characterType: 'pc' | 'npc' | 'enemy' | 'ally';
    position?: { x: number; y: number };
    createdAt: string;
    updatedAt: string;
}): Record<string, unknown> {
    const derived = data.generated.derived;
    return {
        id: data.id,
        name: data.name,
        race: LYRIAN_ENEMY_RACE_BY_CATEGORY[data.generated.category],
        characterClass: 'monster',
        characterType: data.characterType,
        hp: derived.maxHp,
        maxHp: derived.maxHp,
        mana: derived.maxMana,
        maxMana: derived.maxMana,
        mainStats: data.generated.mainStats,
        subStats: data.generated.subStats,
        unitTier: data.generated.unitTier,
        spiritCore: 0,
        exp: 0,
        storedExp: 0,
        skyboundCompleted: false,
        interludePoints: 0,
        errandPoints: 0,
        clim: 0,
        currency: { clim: 0 },
        position: data.position,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
    };
}

async function handleSpawnLyrianEnemy(input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const { charRepo } = ensureDb();
    const now = new Date().toISOString();

    if (!input.template) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_lyrian_enemy requires template parameter') +
                    RichFormatter.embedJson({ error: true, message: 'template required' }, 'SPAWN_MANAGE')
            }]
        };
    }

    const generated = generateLyrianEnemy(input.template, {
        partySpiritCore: input.partySpiritCore,
        unitTier: input.unitTier,
        dangerLevel: input.dangerLevel,
    });
    if (!generated) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Unknown Lyrian enemy template: ${input.template}`) +
                    RichFormatter.embedJson({ error: true, message: `Unknown Lyrian template: ${input.template}` }, 'SPAWN_MANAGE')
            }]
        };
    }

    const pos = input.position ? parsePosition(input.position) : { x: 0, y: 0 };
    const characterId = randomUUID();
    const name = input.name ?? generated.name;

    charRepo.create(buildLyrianEnemyCharacter({
        id: characterId,
        name,
        generated,
        characterType: input.characterType,
        position: pos,
        createdAt: now,
        updatedAt: now
    }) as any);

    let output = RichFormatter.header('Lyrian Enemy Spawned', '👹');
    output += RichFormatter.keyValue({
        'ID': characterId,
        'Name': name,
        'Template': input.template,
        'Unit Tier': generated.unitTier,
        'Danger Level': generated.dangerLevel,
        'Party SC': generated.partySpiritCore,
        'SC Stat Bonus': generated.spiritCoreStatBonus,
        'Main Stat Total': generated.mainStatTotal,
        'HP': `${generated.derived.maxHp}/${generated.derived.maxHp}`,
        'Position': `(${pos.x}, ${pos.y})`
    });
    output += RichFormatter.section('Derived Stats (RB Derived Stats)');
    output += RichFormatter.keyValue({
        'Max HP': generated.derived.maxHp,
        'Max Mana': generated.derived.maxMana,
        'Max AP': generated.derived.maxAp,
        'Max RP': generated.derived.maxRp,
        'Evasion': generated.derived.evasion,
        'Guard': generated.derived.guard,
        'Potency': generated.derived.potency,
        'Initiative Bonus': generated.derived.initiativeBonus,
        'Speed': `${generated.derived.speed} ft`,
        'Clim': 0
    });

    const result = {
        success: true,
        actionType: 'spawn_lyrian_enemy',
        characterId,
        name,
        template: input.template,
        presetId: generated.id,
        unitTier: generated.unitTier,
        dangerLevel: generated.dangerLevel,
        partySpiritCore: generated.partySpiritCore,
        spiritCoreStatBonus: generated.spiritCoreStatBonus,
        mainStatTotal: generated.mainStatTotal,
        mainStats: generated.mainStats,
        subStats: generated.subStats,
        stats: {
            maxHp: generated.derived.maxHp,
            maxMana: generated.derived.maxMana,
            maxAp: generated.derived.maxAp,
            maxRp: generated.derived.maxRp,
            evasion: generated.derived.evasion,
            dodgeEvasion: generated.derived.dodgeEvasion,
            guard: generated.derived.guard,
            blockGuard: generated.derived.blockGuard,
            potency: generated.derived.potency,
            initiativeBonus: generated.derived.initiativeBonus,
            speed: generated.derived.speed,
            clim: 0
        },
        position: pos,
        equipment: generated.equipment,
        abilities: generated.abilities
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleListPresets(_input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const encounters = listLyrianEncounterPresets().map(preset => ({
        id: preset.id,
        name: preset.name,
        dangerLevel: preset.dangerLevel,
        difficulty: preset.difficulty,
        partySpiritCore: preset.partySpiritCore,
        roster: preset.participants.map(member => `${member.template} x${member.count ?? 1}`),
        sourceSceneId: preset.sourceSceneId
    }));
    const enemies = listLyrianEnemyPresets().map(preset => ({
        id: preset.id,
        name: preset.name,
        category: preset.category,
        unitTier: preset.unitTier,
        dangerLevel: preset.dangerLevel
    }));

    const result = {
        success: true,
        actionType: 'list_presets',
        lyrian: { encounters, enemies },
        // @deprecated Kept at P12.4 — legacy 5e registries (spawn-manage-lyrian.test.ts pins the legacy5e key).
        legacy5e: {
            encounterPresets: listEncounterPresets(),
            creaturePresets: listCreaturePresets()
        }
    };

    let output = RichFormatter.header('Spawn Presets', '📋');
    output += RichFormatter.section(`Lyrian Encounters (${encounters.length})`);
    output += RichFormatter.table(
        ['ID', 'Name', 'Danger', 'Difficulty', 'Party SC'],
        encounters.map(e => [e.id, e.name, e.dangerLevel, e.difficulty, e.partySpiritCore])
    );
    output += RichFormatter.section(`Lyrian Enemies (${enemies.length})`);
    output += RichFormatter.table(
        ['ID', 'Name', 'Category', 'Tier', 'Danger'],
        enemies.map(e => [e.id, e.name, e.category, e.unitTier, e.dangerLevel])
    );
    output += RichFormatter.section('Legacy 5e (deprecated — kept at P12.4)');
    output += `${result.legacy5e.encounterPresets.length} encounter presets, ${result.legacy5e.creaturePresets.length} creature presets\n`;

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleBudgetCheck(input: SpawnManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const partySpiritCore = input.partySpiritCore ?? LYRIAN_BASELINE_PARTY_SPIRIT_CORE;
    const difficulty: LyrianEncounterDifficulty = input.difficulty ?? 'medium';
    const budget = calculateLyrianEncounterBudget(input.partySize, partySpiritCore, difficulty);

    let rosterEvaluation: LyrianRosterEvaluation | undefined;
    if (input.preset) {
        const presetData = getLyrianEncounterPreset(input.preset);
        if (!presetData) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unknown Lyrian encounter preset: ${input.preset}`) +
                        RichFormatter.embedJson({ error: true, message: `Unknown preset: ${input.preset}` }, 'SPAWN_MANAGE')
                }]
            };
        }
        rosterEvaluation = evaluateLyrianEncounterRoster(presetData.participants, input.partySize, partySpiritCore, difficulty);
    }

    const result = {
        success: true,
        actionType: 'budget_check',
        budget,
        preset: input.preset,
        rosterEvaluation
    };

    let output = RichFormatter.header('Party-Balance Budget Check', '⚖️');
    output += RichFormatter.keyValue({
        'Party Size': budget.partySize,
        'Party SC': budget.partySpiritCore,
        'Danger Level': budget.dangerLevel,
        'SC Band': `${budget.dangerLevelScBand.min}-${budget.dangerLevelScBand.max}`,
        'Difficulty': budget.difficulty,
        'Budget (PC-equivalents)': budget.pcEquivalentBudget,
        'Budget (grunt-equivalents)': budget.gruntEquivalentBudget,
        'Budget (boss-equivalents)': budget.bossEquivalentBudget
    });
    output += 'Ratios: 1 PC = 1 Heroic = 4 Grunts; 1 Boss = 4 PCs (RB L1622)\n';
    if (rosterEvaluation) {
        output += RichFormatter.section('Roster Evaluation');
        output += RichFormatter.keyValue({
            'Roster Cost (PC-equivalents)': rosterEvaluation.rosterPcEquivalents,
            'Budget Ratio': rosterEvaluation.budgetRatio.toFixed(2),
            'Meets Budget': rosterEvaluation.meetsBudget ? 'yes' : 'no',
            'Effective Difficulty': rosterEvaluation.effectiveDifficulty
        });
    }

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleSpawnLyrianEncounter(input: SpawnManageInput, ctx: SessionContext): Promise<McpResponse> {
    const { charRepo, encounterRepo, partyRepo } = ensureDb();
    const combatManager = getCombatManager();
    const now = new Date().toISOString();

    // Resolve the Lyrian encounter preset (explicit id or random selection).
    let presetData: LyrianEncounterPreset | undefined;
    if (input.preset) {
        presetData = getLyrianEncounterPreset(input.preset) ?? undefined;
        if (!presetData) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unknown Lyrian encounter preset: ${input.preset}`) +
                        RichFormatter.embedJson({ error: true, message: `Unknown preset: ${input.preset}` }, 'SPAWN_MANAGE')
                }]
            };
        }
    } else if (input.random) {
        let candidates = listLyrianEncounterPresets();
        if (input.difficulty) {
            const filtered = candidates.filter(e => e.difficulty === input.difficulty);
            if (filtered.length > 0) candidates = filtered;
        }
        if (candidates.length > 0) {
            presetData = candidates[Math.floor(Math.random() * candidates.length)];
        }
    }

    if (!presetData) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('spawn_lyrian_encounter requires preset (or random=true)') +
                    RichFormatter.embedJson({ error: true, message: 'No matching Lyrian encounter' }, 'SPAWN_MANAGE')
            }]
        };
    }

    // Party-balance budget (RB L1620-1624): roster cost vs party budget.
    const partySpiritCore = input.partySpiritCore ?? presetData.partySpiritCore;
    const difficulty: LyrianEncounterDifficulty = input.difficulty ?? 'medium';
    const budget = calculateLyrianEncounterBudget(input.partySize, partySpiritCore, difficulty);
    const rosterEvaluation = evaluateLyrianEncounterRoster(presetData.participants, input.partySize, partySpiritCore, difficulty);

    // Pre-validate the whole roster before mutating anything (all-or-nothing).
    for (const member of presetData.participants) {
        if (!generateLyrianEnemy(member.template, { partySpiritCore })) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unknown Lyrian enemy template in roster: ${member.template}`) +
                        RichFormatter.embedJson({ error: true, message: `Unknown Lyrian template: ${member.template}` }, 'SPAWN_MANAGE')
                }]
            };
        }
    }

    // Spawn each roster member: persisted Lyrian sheet + Lyrian combat state.
    const participants: CombatParticipant[] = [];
    const createdCharacterIds: string[] = [];
    let enemyIndex = 0;

    for (const member of presetData.participants) {
        const count = member.count ?? 1;
        for (let i = 0; i < count; i++) {
            const generated = generateLyrianEnemy(member.template, { partySpiritCore })!;
            const enemyPreset = getLyrianEnemyPreset(member.template)!;
            const characterId = randomUUID();
            // Deterministic battle-line layout unless the roster pins a position.
            const pos = member.position
                ? parsePosition(member.position)
                : { x: 6 + (enemyIndex % 8) * 2, y: 5 + Math.floor(enemyIndex / 8) };
            const name = count > 1
                ? `${member.name ?? generated.name} ${i + 1}`
                : (member.name ?? generated.name);

            charRepo.create(buildLyrianEnemyCharacter({
                id: characterId,
                name,
                generated,
                characterType: 'enemy',
                position: pos,
                createdAt: now,
                updatedAt: now
            }) as any);
            createdCharacterIds.push(characterId);

            const derived = generated.derived;
            participants.push({
                id: characterId,
                name,
                hp: derived.maxHp,
                maxHp: derived.maxHp,
                initiativeBonus: derived.initiativeBonus,
                isEnemy: true,
                conditions: [],
                position: pos,
                size: enemyPreset.size ?? 'medium',
                movementSpeed: derived.speed,
                movementRemaining: derived.speed,
                // P11.2: full Lyrian participant state — the engine and the
                // persisted tokens carry tier-correct AP/RP/mana + derived values.
                unitTier: generated.unitTier,
                mainStats: generated.mainStats,
                ap: derived.maxAp,
                maxAp: derived.maxAp,
                rp: derived.maxRp,
                maxRp: derived.maxRp,
                mana: derived.maxMana,
                maxMana: derived.maxMana,
                evasion: derived.evasion,
                dodgeEvasion: derived.dodgeEvasion,
                guard: derived.guard,
                blockGuard: derived.blockGuard,
                potency: derived.potency,
                speed: derived.speed
            });
            enemyIndex += 1;
        }
    }

    // Add party members if provided. Pure Lyrian PCs derive initiative,
    // defenses, and AP/RP/speed from main_stats_json + equipped armor/shield;
    // legacy 5e PCs fall back to their DEX modifier.
    if (input.partyId) {
        const party = partyRepo.getPartyWithMembers(input.partyId);
        if (party && party.members) {
            const inventoryRepo = new InventoryRepository(getDb());
            const positions = input.partyPositions || [];
            for (let i = 0; i < party.members.length; i++) {
                const member = party.members[i];
                const char = member.character;
                const pos = positions[i] ? parsePosition(positions[i]) : { x: 8 + i * 2, y: 11 };
                const fullChar = charRepo.findById(char.id);
                const mainStats = fullChar?.mainStats ?? char.mainStats;

                if (mainStats) {
                    const equippedItems = inventoryRepo.getInventoryWithDetails(char.id).items;
                    const loadout = extractEquippedArmorLoadout(equippedItems, fullChar?.armorProficiencies);
                    const astra = getAstraCorruptionEffects(fullChar?.astraCorruptionLevel ?? 0);
                    const injuryTypes = new Set((fullChar?.injuries ?? []).map((injury) => injury.type));
                    const conditionNames = new Set(
                        (fullChar?.conditions ?? []).map((condition) => condition.name.trim().toLowerCase()),
                    );
                    const primaryPenalty = astra.primaryStatPenalty;
                    const derived = computeLyrianDerivedStats({
                        ...mainStats,
                        ...(fullChar?.subStats ?? { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 }),
                        unitTier: fullChar?.unitTier,
                        spiritCore: fullChar?.spiritCore ?? 0,
                        starvationLevel: fullChar?.starvationLevel ?? 0,
                        astraCorruptionLevel: fullChar?.astraCorruptionLevel ?? 0,
                        equipmentGuard: loadout.equipmentGuard,
                        armorEvasionPenalty: loadout.armorEvasionPenalty,
                        armorInitPenalty: loadout.armorInitPenalty,
                        armorBlockValue: loadout.armorBlockValue,
                        shieldBlockBonus: loadout.shieldBlockBonus,
                        armorProficient: loadout.armorProficient,
                        // AF-08: the persisted burden_limit override is the base limit.
                        baseBurdenLimit: fullChar?.burdenLimit,
                        headInjury: injuryTypes.has('head'),
                        muscleInjury: injuryTypes.has('muscle'),
                        legInjury: injuryTypes.has('leg'),
                        footInjury: injuryTypes.has('foot'),
                        woundInjury: injuryTypes.has('wound'),
                        eyeInjury: injuryTypes.has('eye'),
                        mainHandInjury: injuryTypes.has('main_hand'),
                        offHandInjury: injuryTypes.has('off_hand'),
                        shaken: conditionNames.has('shaken'),
                        weakened: conditionNames.has('weakened') || astra.weakened,
                        isRooted: conditionNames.has('rooted') || conditionNames.has('root'),
                        isSlowed: conditionNames.has('slow') || conditionNames.has('slowed'),
                        statModifiers: primaryPenalty !== 0 ? {
                            power: [{ kind: 'flat', value: primaryPenalty }],
                            focus: [{ kind: 'flat', value: primaryPenalty }],
                            agility: [{ kind: 'flat', value: primaryPenalty }],
                            toughness: [{ kind: 'flat', value: primaryPenalty }],
                        } : undefined,
                    });

                    participants.push({
                        id: char.id,
                        name: char.name,
                        hp: fullChar?.hp ?? char.hp,
                        maxHp: fullChar?.maxHp ?? char.maxHp,
                        initiativeBonus: derived.initiativeBonus,
                        isEnemy: false,
                        conditions: [],
                        position: pos,
                        size: 'medium',
                        movementSpeed: derived.speed,
                        movementRemaining: derived.speed,
                        unitTier: fullChar?.unitTier ?? 'pc',
                        mainStats,
                        // H2-18/H2-20: the token carries the injury ids and
                        // starvation the seams (attack resolution, initiative)
                        // consume — same injury-type ids as the injury table.
                        injuries: (fullChar?.injuries ?? []).map((injury) => injury.type),
                        starvationLevel: fullChar?.starvationLevel ?? 0,
                        ap: derived.maxAp,
                        maxAp: derived.maxAp,
                        rp: derived.maxRp,
                        maxRp: derived.maxRp,
                        mana: fullChar?.mana ?? derived.maxMana,
                        maxMana: fullChar?.maxMana || derived.maxMana,
                        evasion: derived.evasion,
                        dodgeEvasion: derived.dodgeEvasion,
                        guard: derived.guard,
                        blockGuard: derived.blockGuard,
                        potency: derived.potency,
                        speed: derived.speed,
                        resistances: fullChar?.resistances ?? [],
                        vulnerabilities: fullChar?.vulnerabilities ?? [],
                        immunities: fullChar?.immunities ?? []
                    });
                    continue;
                }

                const dexMod = typeof char.stats?.dex === 'number'
                    ? Math.floor((char.stats.dex - 10) / 2)
                    : 0;

                participants.push({
                    id: char.id,
                    name: char.name,
                    hp: char.hp,
                    maxHp: char.maxHp,
                    ac: char.ac ?? 10,
                    initiativeBonus: dexMod,
                    isEnemy: false,
                    conditions: [],
                    position: pos,
                    size: 'medium',
                    movementSpeed: 20,
                    movementRemaining: 20,
                    resistances: [],
                    vulnerabilities: [],
                    immunities: []
                });
            }
        }
    }

    // Create the encounter (Lyrian ruleset: 1d4 initiative, AP/RP economy).
    const encounterId = `encounter-${input.seed || randomUUID()}-${Date.now()}`;
    const namespacedId = `${ctx.sessionId}:${encounterId}`;
    const engine = new CombatEngine(input.seed || randomUUID());
    const encounterState = engine.startEncounter(participants, { ruleset: 'lyrian' });
    combatManager.create(namespacedId, engine);

    // Save to database (tokens carry the Lyrian participant state).
    encounterRepo.create({
        id: encounterId,
        tokens: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            initiativeBonus: p.initiativeBonus,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            hp: p.hp,
            maxHp: p.maxHp,
            conditions: p.conditions,
            position: p.position,
            movementSpeed: p.movementSpeed ?? 20,
            size: p.size ?? 'medium',
            ...lyrianParticipantStateFields(p)
        })),
        round: encounterState.round,
        activeTokenId: encounterState.turnOrder[encounterState.currentTurnIndex],
        status: 'active',
        ruleset: 'lyrian',
        terrain: { obstacles: [] },
        props: [],
        gridBounds: { minX: 0, maxX: 20, minY: 0, maxY: 20 },
        createdAt: now,
        updatedAt: now
    });

    const asciiMap = generateEncounterMap({ state: encounterState }, 20, 20);

    let output = RichFormatter.header('Lyrian Encounter Spawned', '⚔️');
    output += RichFormatter.keyValue({
        'ID': encounterId,
        'Preset': presetData.name,
        'Danger Level': presetData.dangerLevel,
        'Party SC': partySpiritCore,
        'Budget (PC-equivalents)': `${budget.pcEquivalentBudget} (${difficulty})`,
        'Roster Cost (PC-equivalents)': rosterEvaluation.rosterPcEquivalents,
        'Meets Budget': rosterEvaluation.meetsBudget ? 'yes' : 'no',
        'Enemies': participants.filter(p => p.isEnemy).length,
        'Allies': participants.filter(p => !p.isEnemy).length,
        'Round': encounterState.round
    });
    if (presetData.encounterStart) {
        output += RichFormatter.section('Encounter Start');
        output += presetData.encounterStart + '\n';
    }
    if (presetData.reinforcements) {
        output += RichFormatter.section('Reinforcements');
        output += `${presetData.reinforcements.perRound} per round (max ${presetData.reinforcements.max}): ${presetData.reinforcements.trigger}\n`;
    }

    output += RichFormatter.section('Battle Map');
    output += '```\n' + asciiMap + '\n```\n';

    output += RichFormatter.section('Turn Order');
    const turnRows = encounterState.participants.map((p: CombatParticipant, i: number) => [
        i === encounterState.currentTurnIndex ? '►' : '',
        p.name,
        (p.initiative ?? 0).toString(),
        `${p.hp}/${p.maxHp}`,
        p.isEnemy ? 'Enemy' : 'Ally'
    ]);
    output += RichFormatter.table(['', 'Name', 'Init', 'HP', 'Side'], turnRows);

    const result = {
        success: true,
        actionType: 'spawn_lyrian_encounter',
        encounterId,
        preset: presetData.id,
        presetName: presetData.name,
        dangerLevel: presetData.dangerLevel,
        difficulty,
        partySpiritCore,
        budget,
        rosterEvaluation,
        characterIds: createdCharacterIds,
        round: encounterState.round,
        participants: encounterState.participants.map((p: CombatParticipant) => ({
            id: p.id,
            name: p.name,
            hp: p.hp,
            maxHp: p.maxHp,
            initiative: p.initiative,
            isEnemy: p.isEnemy,
            position: p.position
        })),
        turnOrder: encounterState.turnOrder,
        currentTurnIndex: encounterState.currentTurnIndex
    };

    output += RichFormatter.embedJson(result, 'SPAWN_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

// Main handler
export async function handleSpawnManage(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    const input = SpawnManageInputSchema.parse(args);
    const matchResult = matchAction(input.action, ACTIONS, ALIASES, 0.6);

    if (isGuidingError(matchResult)) {
        let output = RichFormatter.error(`Unknown action: "${input.action}"`);
        output += `\nAvailable actions: ${ACTIONS.join(', ')}`;
        if (matchResult.suggestions.length > 0) {
            output += `\nDid you mean: ${matchResult.suggestions.map(s => `"${s.value}" (${Math.round(s.similarity * 100)}%)`).join(', ')}?`;
        }
        output += RichFormatter.embedJson(matchResult, 'SPAWN_MANAGE');
        return { content: [{ type: 'text', text: output }] };
    }

    switch (matchResult.matched) {
        case 'spawn_character':
            return handleSpawnCharacter(input, ctx);
        case 'spawn_location':
            return handleSpawnLocation(input, ctx);
        case 'spawn_encounter':
            return handleSpawnEncounter(input, ctx);
        case 'spawn_preset_location':
            return handleSpawnPresetLocation(input, ctx);
        case 'spawn_tactical':
            return handleSpawnTactical(input, ctx);
        case 'spawn_lyrian_enemy':
            return handleSpawnLyrianEnemy(input, ctx);
        case 'spawn_lyrian_encounter':
            return handleSpawnLyrianEncounter(input, ctx);
        case 'list_presets':
            return handleListPresets(input, ctx);
        case 'budget_check':
            return handleBudgetCheck(input, ctx);
        default:
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unhandled action: ${matchResult.matched}`) +
                        RichFormatter.embedJson({ error: true, message: `Unhandled: ${matchResult.matched}` }, 'SPAWN_MANAGE')
                }]
            };
    }
}

// Tool definition for registration
export const SpawnManageTool = {
    name: 'spawn_manage',
    description: `Create game entities from templates - characters, locations, encounters.

🎯 QUICK START:
- spawn_character: Single creature from template (goblin, orc, bandit)
- spawn_encounter: Full combat from preset or random selection

🏠 LOCATIONS:
- spawn_location: Custom populated location with NPCs and rooms
- spawn_preset_location: Pre-built location (tavern, dungeon entrance) at world coordinates

⚔️ TACTICAL COMBAT:
- spawn_tactical: Custom combat setup with positioned participants and terrain patterns

🐉 LYRIAN CHRONICLES v0.13.3 (party-balance budgets, RB "Making Enemies"):
- spawn_lyrian_enemy: Single Lyrian enemy scaled to party Spirit Core (full Lyrian sheet + derived stats)
- spawn_lyrian_encounter: Lyrian encounter from LYRIAN_ENCOUNTER_PRESETS (Fort Caen: goblin_ambush, hobgoblin_patrol, hooge_farkers_lair) with budget validation
- list_presets: List Lyrian encounter + enemy presets (plus legacy 5e counts)
- budget_check: Party-balance budget check — 1 PC = 1 Heroic = 4 Grunts; 1 Boss = 4 PCs
- spawn_encounter routes Lyrian-only preset IDs automatically (or pass ruleset: 'lyrian')

📋 TEMPLATES: goblin, orc, skeleton, zombie, bandit, wolf, bear, etc.
Lyrian enemies: hobgoblin_fighter, hobgoblin_tactician, hooge_farker, bandit_grunt, dire_wolf, wyvern, astra_fiend, armata_colossus, ...
Terrain patterns: arena, canyon, river_valley, mountain_pass, maze

🔄 WORKFLOW:
1. spawn_encounter/spawn_tactical/spawn_lyrian_encounter creates combat → Returns encounterId
2. Use combat_action for attacks, combat_map for visualization
3. Use corpse_manage after combat ends

Actions: spawn_character, spawn_location, spawn_encounter, spawn_preset_location, spawn_tactical, spawn_lyrian_enemy, spawn_lyrian_encounter, list_presets, budget_check`,
    actionSchemas: SpawnManageActionSchemas,
    inputSchema: SpawnManageInputSchema
};
