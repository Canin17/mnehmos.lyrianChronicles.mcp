/**
 * Encounter Presets - Pre-configured combat scenarios
 *
 * These reduce token overhead by ~95% compared to manual specification.
 * An LLM can spawn a full encounter with just: { preset: "goblin_ambush" }
 *
 * Usage:
 *   ENCOUNTER_PRESETS['goblin_ambush'] -> full encounter config
 *   scaleEncounter(preset, partyLevel, partySize) -> adjusted for difficulty
 *
 * Lyrian Chronicles v0.13.3 (P11.2): the Lyrian section below adds the
 * party-balance budget calculator (RB "Making Enemies": 1 PC = 1 Heroic =
 * 4 Grunts; 1 Boss = 4 PCs), the canonical LYRIAN_ENCOUNTER_PRESETS
 * roster (Fort Caen module verbatim + staples across Danger F-C) and the
 * lookup/evaluation helpers. P12.4 audit: the legacy 5e section's
 * zero-caller helpers (getEncounterPreset, getEncountersByDifficulty,
 * getRandomEncounter) were removed; the rest stays until spawn-manage.ts's
 * 5e spawn path migrates.
 *
 * @module data/encounter-presets
 */

import { normalizeInput } from '../utils/fuzzy-enum.js';
import {
    getLyrianEnemyPreset,
    lyrianDangerLevelForSpiritCore,
    LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    LYRIAN_DANGER_LEVEL_SC_RANGES,
    type LyrianDangerLevel,
    type LyrianUnitTier,
} from './creature-presets.js';

/**
 * Participant in an encounter preset
 * @deprecated Superseded by LyrianEncounterParticipant (P11.2). Kept at P12.4:
 * EncounterPreset.participants shape (spawn-manage.ts).
 */
export interface EncounterParticipant {
    template: string;       // Creature template (e.g., "goblin:archer")
    name?: string;          // Optional name override
    position: string;       // Position shorthand "x,y"
    count?: number;         // Number of this creature (default 1)
}

/**
 * Terrain configuration for an encounter
 * @deprecated Legacy 5e terrain shape (P11.2). Kept at P12.4:
 * EncounterPreset.terrain shape (spawn-manage.ts).
 */
export interface EncounterTerrain {
    obstacles?: string[];           // Blocking terrain "x,y"
    difficultTerrain?: string[];    // Half-speed terrain
    water?: string[];               // Water tiles
    cover?: string[];               // Half cover positions
}

/**
 * Complete encounter preset
 * @deprecated Superseded by LyrianEncounterPreset (P11.2). Kept at P12.4:
 * spawn-manage.ts spawn_encounter 5e path.
 */
export interface EncounterPreset {
    id: string;
    name: string;
    description: string;
    difficulty: 'easy' | 'medium' | 'hard' | 'deadly';
    recommendedLevel: { min: number; max: number };
    participants: EncounterParticipant[];
    terrain?: EncounterTerrain;
    partyPositions?: string[];      // Suggested starting positions
    tags: string[];                 // Searchable tags
    narrativeHook?: string;         // DM prompt for roleplay
}

// ═══════════════════════════════════════════════════════════════════════════
// GOBLINOID ENCOUNTERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * D&D 5e SRD encounter presets.
 * @deprecated Superseded by LYRIAN_ENCOUNTER_PRESETS (P11.2). Kept at P12.4:
 * spawn-manage.ts spawn_encounter 5e path.
 */
export const ENCOUNTER_PRESETS: Record<string, EncounterPreset> = {
    goblin_ambush: {
        id: 'goblin_ambush',
        name: 'Goblin Ambush',
        description: 'A group of goblins attacks from hiding, with archers providing cover fire.',
        difficulty: 'easy',
        recommendedLevel: { min: 1, max: 3 },
        participants: [
            { template: 'goblin:warrior', position: '5,8' },
            { template: 'goblin:warrior', position: '7,8' },
            { template: 'goblin:archer', position: '4,4' },
            { template: 'goblin:archer', position: '8,4' },
        ],
        terrain: {
            obstacles: ['3,3', '3,4', '9,3', '9,4'],  // Rocks for archer cover
            difficultTerrain: ['5,6', '6,6', '7,6'], // Underbrush
        },
        partyPositions: ['6,12', '7,12', '5,13', '8,13'],
        tags: ['goblin', 'ambush', 'forest', 'road'],
        narrativeHook: 'Rustling in the bushes... then arrows fly from the treeline!'
    },

    goblin_lair: {
        id: 'goblin_lair',
        name: 'Goblin Lair',
        description: 'The party discovers a goblin hideout with a boss and his minions.',
        difficulty: 'medium',
        recommendedLevel: { min: 1, max: 4 },
        participants: [
            { template: 'goblin:boss', name: 'Griknak the Cruel', position: '10,3' },
            { template: 'goblin:warrior', position: '8,5' },
            { template: 'goblin:warrior', position: '12,5' },
            { template: 'goblin:shaman', position: '10,2' },
            { template: 'goblin:archer', position: '6,3' },
            { template: 'goblin:archer', position: '14,3' },
        ],
        terrain: {
            obstacles: ['5,0', '5,1', '5,2', '15,0', '15,1', '15,2'],  // Cave walls
            difficultTerrain: ['9,4', '10,4', '11,4'],  // Debris
        },
        partyPositions: ['10,10', '9,11', '11,11', '10,12'],
        tags: ['goblin', 'lair', 'cave', 'boss'],
        narrativeHook: 'The stench of goblins fills the cave. Their leader sits on a crude throne of bones.'
    },

    hobgoblin_patrol: {
        id: 'hobgoblin_patrol',
        name: 'Hobgoblin Patrol',
        description: 'A disciplined hobgoblin patrol with a captain leading warriors.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'hobgoblin:captain', name: 'Sergeant Korgath', position: '10,5' },
            { template: 'hobgoblin:warrior', position: '8,6' },
            { template: 'hobgoblin:warrior', position: '12,6' },
            { template: 'hobgoblin:warrior', position: '9,7' },
            { template: 'hobgoblin:warrior', position: '11,7' },
            { template: 'hobgoblin:archer', position: '10,3' },
        ],
        terrain: {
            obstacles: ['5,5', '15,5'],  // Road markers/posts
        },
        partyPositions: ['10,12', '9,13', '11,13', '10,14'],
        tags: ['hobgoblin', 'patrol', 'road', 'military'],
        narrativeHook: 'The marching boots of hobgoblins echo down the road. Their captain barks orders.'
    },

    bugbear_ambush: {
        id: 'bugbear_ambush',
        name: 'Bugbear Ambush',
        description: 'Bugbears strike from surprise with devastating first hits.',
        difficulty: 'hard',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'bugbear', name: 'Skullcrusher', position: '5,5' },
            { template: 'bugbear', position: '8,4' },
            { template: 'bugbear', position: '11,5' },
            { template: 'goblin:warrior', position: '7,8' },
            { template: 'goblin:warrior', position: '9,8' },
        ],
        terrain: {
            obstacles: ['4,3', '5,3', '10,3', '11,3'],  // Boulders
            difficultTerrain: ['6,6', '7,6', '8,6', '9,6', '10,6'],  // Thick brush
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['bugbear', 'goblin', 'ambush', 'surprise', 'forest'],
        narrativeHook: 'Massive shapes burst from hiding! The bugbears\' first strikes are devastating.'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // ORC ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    orc_raiding_party: {
        id: 'orc_raiding_party',
        name: 'Orc Raiding Party',
        description: 'Aggressive orcs looking for plunder and violence.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'orc:warrior', position: '6,6' },
            { template: 'orc:warrior', position: '8,6' },
            { template: 'orc:warrior', position: '10,6' },
            { template: 'orc:berserker', name: 'Gromm Bloodrage', position: '8,4' },
        ],
        terrain: {
            difficultTerrain: ['7,8', '8,8', '9,8'],  // Churned ground
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['orc', 'raid', 'aggressive', 'open'],
        narrativeHook: 'WAAAGH! The orcs charge with reckless fury!'
    },

    orc_warband: {
        id: 'orc_warband',
        name: 'Orc Warband',
        description: 'A full orc warband with a war chief leading the charge.',
        difficulty: 'deadly',
        recommendedLevel: { min: 3, max: 6 },
        participants: [
            { template: 'orc:warleader', name: 'Warchief Gorgul', position: '10,4' },
            { template: 'orc:berserker', position: '8,5' },
            { template: 'orc:berserker', position: '12,5' },
            { template: 'orc:warrior', position: '7,6' },
            { template: 'orc:warrior', position: '9,6' },
            { template: 'orc:warrior', position: '11,6' },
            { template: 'orc:warrior', position: '13,6' },
        ],
        terrain: {
            obstacles: ['5,4', '5,5', '15,4', '15,5'],  // War banners/totems
            difficultTerrain: ['8,8', '9,8', '10,8', '11,8', '12,8'],
        },
        partyPositions: ['10,12', '8,13', '12,13', '10,14'],
        tags: ['orc', 'warband', 'boss', 'deadly'],
        narrativeHook: 'The Warchief raises his bloody greataxe. His warriors roar in response!'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // UNDEAD ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    skeleton_patrol: {
        id: 'skeleton_patrol',
        name: 'Skeleton Patrol',
        description: 'Animated skeletons guarding ancient ruins.',
        difficulty: 'easy',
        recommendedLevel: { min: 1, max: 3 },
        participants: [
            { template: 'skeleton:warrior', position: '6,6' },
            { template: 'skeleton:warrior', position: '10,6' },
            { template: 'skeleton:archer', position: '5,4' },
            { template: 'skeleton:archer', position: '11,4' },
        ],
        terrain: {
            obstacles: ['4,3', '5,3', '11,3', '12,3'],  // Broken pillars
            difficultTerrain: ['7,5', '8,5', '9,5'],  // Rubble
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['skeleton', 'undead', 'ruins', 'patrol'],
        narrativeHook: 'Bones rattle as the skeletons turn their empty eye sockets toward you.'
    },

    zombie_horde: {
        id: 'zombie_horde',
        name: 'Zombie Horde',
        description: 'A shambling mass of undead slowly closing in.',
        difficulty: 'medium',
        recommendedLevel: { min: 1, max: 4 },
        participants: [
            { template: 'zombie', position: '6,5' },
            { template: 'zombie', position: '8,5' },
            { template: 'zombie', position: '10,5' },
            { template: 'zombie', position: '7,6' },
            { template: 'zombie', position: '9,6' },
            { template: 'zombie:brute', name: 'Hulking Corpse', position: '8,4' },
        ],
        terrain: {
            difficultTerrain: ['6,7', '7,7', '8,7', '9,7', '10,7'],  // Graveyard mud
        },
        partyPositions: ['8,12', '6,13', '10,13', '8,14'],
        tags: ['zombie', 'undead', 'horde', 'graveyard'],
        narrativeHook: 'The dead rise from their graves, moaning hungrily...'
    },

    crypt_guardians: {
        id: 'crypt_guardians',
        name: 'Crypt Guardians',
        description: 'Powerful undead defending an ancient tomb.',
        difficulty: 'hard',
        recommendedLevel: { min: 3, max: 6 },
        participants: [
            { template: 'wight', name: 'Tomb Warden', position: '10,3' },
            { template: 'ghoul', position: '7,5' },
            { template: 'ghoul', position: '13,5' },
            { template: 'skeleton:warrior', position: '8,6' },
            { template: 'skeleton:warrior', position: '12,6' },
            { template: 'skeleton:mage', position: '10,4' },
        ],
        terrain: {
            obstacles: ['5,2', '5,3', '15,2', '15,3'],  // Sarcophagi
            difficultTerrain: ['9,5', '10,5', '11,5'],  // Ancient dust
        },
        partyPositions: ['10,10', '8,11', '12,11', '10,12'],
        tags: ['wight', 'ghoul', 'skeleton', 'undead', 'crypt', 'boss'],
        narrativeHook: 'Cold air emanates from the Tomb Warden as it draws its blackened blade.'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // BEAST ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    wolf_pack: {
        id: 'wolf_pack',
        name: 'Wolf Pack',
        description: 'A pack of hungry wolves with their alpha.',
        difficulty: 'easy',
        recommendedLevel: { min: 1, max: 3 },
        participants: [
            { template: 'wolf:alpha', name: 'Alpha', position: '8,5' },
            { template: 'wolf', position: '6,6' },
            { template: 'wolf', position: '10,6' },
            { template: 'wolf', position: '7,7' },
            { template: 'wolf', position: '9,7' },
        ],
        terrain: {
            obstacles: ['4,4', '12,4'],  // Trees
            difficultTerrain: ['5,6', '6,6', '10,6', '11,6'],  // Underbrush
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['wolf', 'beast', 'pack', 'forest', 'wilderness'],
        narrativeHook: 'Yellow eyes gleam in the darkness. The pack has found its prey.'
    },

    spider_nest: {
        id: 'spider_nest',
        name: 'Spider Nest',
        description: 'Giant spiders lurking in webbed terrain.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'giant_spider', position: '8,4' },
            { template: 'giant_spider', position: '10,6' },
            { template: 'giant_spider', position: '6,6' },
        ],
        terrain: {
            difficultTerrain: [
                '5,3', '6,3', '7,3', '8,3', '9,3', '10,3', '11,3',
                '5,4', '6,4', '10,4', '11,4',
                '5,5', '11,5',
            ],  // Web coverage
            obstacles: ['4,2', '12,2'],  // Cocooned victims
        },
        partyPositions: ['8,10', '7,11', '9,11', '8,12'],
        tags: ['spider', 'beast', 'cave', 'dungeon', 'web'],
        narrativeHook: 'Webs cover everything. Something large moves in the darkness above...'
    },

    owlbear_territory: {
        id: 'owlbear_territory',
        name: 'Owlbear Territory',
        description: 'The party stumbles into an owlbear\'s hunting ground.',
        difficulty: 'hard',
        recommendedLevel: { min: 3, max: 5 },
        participants: [
            { template: 'owlbear', name: 'Razorfeather', position: '8,5' },
        ],
        terrain: {
            obstacles: ['4,3', '5,3', '11,3', '12,3'],  // Dense trees
            difficultTerrain: ['6,6', '7,6', '8,6', '9,6', '10,6'],  // Thick underbrush
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['owlbear', 'beast', 'solo', 'forest'],
        narrativeHook: 'A terrifying screech echoes through the trees. The owlbear charges!'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // BANDIT ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    bandit_roadblock: {
        id: 'bandit_roadblock',
        name: 'Bandit Roadblock',
        description: 'Bandits demand toll or threaten violence.',
        difficulty: 'easy',
        recommendedLevel: { min: 1, max: 3 },
        participants: [
            { template: 'bandit', position: '7,6' },
            { template: 'bandit', position: '9,6' },
            { template: 'bandit:thug', name: 'Big Marcus', position: '8,5' },
            { template: 'bandit:archer', position: '5,4' },
            { template: 'bandit:archer', position: '11,4' },
        ],
        terrain: {
            obstacles: ['6,7', '7,7', '9,7', '10,7'],  // Overturned cart
        },
        partyPositions: ['8,12', '7,13', '9,13', '8,14'],
        tags: ['bandit', 'road', 'robbery', 'human'],
        narrativeHook: '"Your gold or your life!" A scarred thug steps forward, cracking his knuckles.'
    },

    bandit_camp: {
        id: 'bandit_camp',
        name: 'Bandit Camp',
        description: 'Raiding a bandit encampment with their captain.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'bandit_captain', name: 'Captain Redhand', position: '10,3' },
            { template: 'bandit:thug', position: '8,5' },
            { template: 'bandit:thug', position: '12,5' },
            { template: 'bandit', position: '7,6' },
            { template: 'bandit', position: '9,6' },
            { template: 'bandit', position: '11,6' },
            { template: 'bandit:archer', position: '6,4' },
            { template: 'bandit:archer', position: '14,4' },
        ],
        terrain: {
            obstacles: ['5,2', '5,3', '15,2', '15,3'],  // Tents
            difficultTerrain: ['8,4', '9,4', '10,4', '11,4', '12,4'],  // Camp debris
        },
        partyPositions: ['10,12', '8,13', '12,13', '10,14'],
        tags: ['bandit', 'camp', 'boss', 'raid'],
        narrativeHook: 'Captain Redhand draws twin blades. "Kill them all! Leave no witnesses!"'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // TAVERN/URBAN ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    tavern_brawl: {
        id: 'tavern_brawl',
        name: 'Tavern Brawl',
        description: 'A bar fight escalates into a full combat.',
        difficulty: 'easy',
        recommendedLevel: { min: 1, max: 3 },
        participants: [
            { template: 'thug', position: '6,6' },
            { template: 'thug', position: '8,5' },
            { template: 'thug', position: '10,6' },
            { template: 'bandit', name: 'Drunk Patron', position: '7,7' },
            { template: 'bandit', name: 'Angry Sailor', position: '9,7' },
        ],
        terrain: {
            obstacles: ['5,5', '11,5'],  // Tables
            difficultTerrain: ['6,7', '7,7', '9,7', '10,7'],  // Broken chairs/bottles
        },
        partyPositions: ['8,10', '7,11', '9,11', '8,12'],
        tags: ['thug', 'bandit', 'tavern', 'urban', 'brawl', 'nonlethal'],
        narrativeHook: '"You spilled my drink!" A chair flies across the room as chaos erupts!'
    },

    cult_ritual: {
        id: 'cult_ritual',
        name: 'Cult Ritual',
        description: 'Interrupting a dark ritual in progress.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'cultist', position: '8,4' },
            { template: 'cultist', position: '10,4' },
            { template: 'cultist', position: '7,5' },
            { template: 'cultist', position: '11,5' },
            { template: 'cultist', position: '9,3', name: 'Cult Leader' },
        ],
        terrain: {
            obstacles: ['9,4'],  // Ritual altar
            difficultTerrain: ['8,5', '9,5', '10,5'],  // Ritual circle
        },
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['cultist', 'ritual', 'urban', 'dungeon'],
        narrativeHook: 'Chanting fills the chamber. Dark energy swirls around the altar...'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // DUNGEON ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    animated_guardians: {
        id: 'animated_guardians',
        name: 'Animated Guardians',
        description: 'Magical constructs guarding a wizard\'s tower.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 5 },
        participants: [
            { template: 'animated_armor', position: '7,5' },
            { template: 'animated_armor', position: '11,5' },
            { template: 'flying_sword', position: '8,4' },
            { template: 'flying_sword', position: '10,4' },
        ],
        terrain: {
            obstacles: ['6,3', '12,3'],  // Pillars
        },
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['construct', 'animated', 'dungeon', 'tower', 'magic'],
        narrativeHook: 'The suits of armor creak to life. Swords float menacingly in the air!'
    },

    mimic_trap: {
        id: 'mimic_trap',
        name: 'Mimic Trap',
        description: 'What appears to be treasure is actually a deadly mimic.',
        difficulty: 'hard',
        recommendedLevel: { min: 3, max: 6 },
        participants: [
            { template: 'mimic', name: 'Treasure Chest', position: '9,5' },
        ],
        terrain: {
            obstacles: ['6,3', '12,3'],  // Real chests (for confusion)
        },
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['mimic', 'trap', 'dungeon', 'surprise', 'solo'],
        narrativeHook: 'The treasure chest\'s lid opens... revealing rows of teeth!'
    },

    troll_bridge: {
        id: 'troll_bridge',
        name: 'Troll Bridge',
        description: 'A troll guards the only crossing.',
        difficulty: 'deadly',
        recommendedLevel: { min: 4, max: 7 },
        participants: [
            { template: 'troll', name: 'Grukk the Bridge Keeper', position: '9,5' },
        ],
        terrain: {
            water: [
                '0,6', '1,6', '2,6', '3,6', '4,6', '5,6',
                '13,6', '14,6', '15,6', '16,6', '17,6', '18,6',
                '0,7', '1,7', '2,7', '3,7', '4,7', '5,7',
                '13,7', '14,7', '15,7', '16,7', '17,7', '18,7',
            ],  // River on both sides
            obstacles: ['6,5', '7,5', '11,5', '12,5'],  // Bridge railings
        },
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['troll', 'bridge', 'solo', 'regeneration'],
        narrativeHook: '"PAY TOLL OR GRUKK EAT YOU!" The massive troll blocks the bridge.'
    },

    dragon_wyrmling_lair: {
        id: 'dragon_wyrmling_lair',
        name: 'Dragon Wyrmling Lair',
        description: 'A young dragon\'s first hoard.',
        difficulty: 'deadly',
        recommendedLevel: { min: 3, max: 6 },
        participants: [
            { template: 'dragon_wyrmling_red', name: 'Flamescale', position: '10,3' },
        ],
        terrain: {
            obstacles: ['5,2', '6,2', '14,2', '15,2'],  // Cave walls
            difficultTerrain: ['8,4', '9,4', '10,4', '11,4', '12,4'],  // Gold coins/treasure
        },
        partyPositions: ['10,10', '8,11', '12,11', '10,12'],
        tags: ['dragon', 'wyrmling', 'lair', 'solo', 'fire', 'boss'],
        narrativeHook: 'Smoke curls from the wyrmling\'s nostrils. "MORE TREASURE FOR MY HOARD!"'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // FIEND ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    imp_swarm: {
        id: 'imp_swarm',
        name: 'Imp Swarm',
        description: 'Pesky imps harassing the party.',
        difficulty: 'medium',
        recommendedLevel: { min: 2, max: 4 },
        participants: [
            { template: 'imp', position: '6,5' },
            { template: 'imp', position: '8,4' },
            { template: 'imp', position: '10,4' },
            { template: 'imp', position: '12,5' },
        ],
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['imp', 'fiend', 'flying', 'annoying'],
        narrativeHook: 'Cackling laughter fills the air as tiny winged devils appear!'
    },

    // ═══════════════════════════════════════════════════════════════════════
    // ELEMENTAL ENCOUNTERS
    // ═══════════════════════════════════════════════════════════════════════

    elemental_breach: {
        id: 'elemental_breach',
        name: 'Elemental Breach',
        description: 'Elementals pour through a planar rift.',
        difficulty: 'deadly',
        recommendedLevel: { min: 5, max: 8 },
        participants: [
            { template: 'fire_elemental', position: '7,5' },
            { template: 'water_elemental', position: '11,5' },
        ],
        terrain: {
            difficultTerrain: ['8,4', '9,4', '10,4'],  // Planar rift energy
        },
        partyPositions: ['9,10', '8,11', '10,11', '9,12'],
        tags: ['elemental', 'fire', 'water', 'planar', 'magic'],
        narrativeHook: 'The air crackles as beings of pure elemental fury emerge from the rift!'
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * List all encounter presets
 * @deprecated Superseded by listLyrianEncounterPresets (P11.2). Kept at P12.4:
 * spawn-manage.ts list_presets.
 */
export function listEncounterPresets(): string[] {
    return Object.keys(ENCOUNTER_PRESETS);
}

/**
 * Get encounters by tag
 * @deprecated Legacy 5e surface (P11.2). Kept at P12.4:
 * spawn-manage.ts encounter selection by tag.
 */
export function getEncountersByTag(tag: string): EncounterPreset[] {
    const normalizedTag = tag.toLowerCase();
    return Object.values(ENCOUNTER_PRESETS).filter(e =>
        e.tags.some(t => t.toLowerCase() === normalizedTag)
    );
}

/**
 * Get encounters suitable for a party level
 * @deprecated Lyrian encounters scale by party Spirit Core, not 5e level
 * (P11.2). Kept at P12.4: spawn-manage.ts encounter selection by level.
 */
export function getEncountersForLevel(level: number): EncounterPreset[] {
    return Object.values(ENCOUNTER_PRESETS).filter(e =>
        level >= e.recommendedLevel.min && level <= e.recommendedLevel.max
    );
}

/**
 * Scale an encounter for party size/level
 * Returns a modified copy with adjusted creature counts
 * @deprecated Lyrian encounters scale through
 * calculateLyrianEncounterBudget (P11.2). Kept at P12.4:
 * spawn-manage.ts 5e encounter scaling.
 */
export function scaleEncounter(
    preset: EncounterPreset,
    _partyLevel: number,  // Reserved for future level-based scaling
    partySize: number
): EncounterPreset {
    const scaledPreset = { ...preset, participants: [...preset.participants] };

    // Simple scaling: adjust creature count based on party size
    // Default assumption is 4-player party
    const sizeFactor = partySize / 4;

    // For larger parties, add more minions (not bosses)
    if (sizeFactor > 1) {
        const minions = scaledPreset.participants.filter(p =>
            !p.name && !p.template.includes('boss') && !p.template.includes('captain')
        );

        // Add extra minions proportional to party size increase
        const extraCount = Math.floor((sizeFactor - 1) * minions.length);
        for (let i = 0; i < extraCount && minions.length > 0; i++) {
            const template = minions[i % minions.length];
            // Offset position slightly
            const [x, y] = template.position.split(',').map(Number);
            scaledPreset.participants.push({
                ...template,
                position: `${x + 1 + i},${y}`
            });
        }
    }

    return scaledPreset;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 — PARTY-BALANCE ENCOUNTER BUDGETS (P11.2)
// ═══════════════════════════════════════════════════════════════════════════
//
// Canon (rulebook-0.13.3.md):
//   - §Enemies L1616-1618: danger levels are party Spirit Core bands —
//     "F: 800-2000 E: 2000-3000 D: 3000-4000 C: 4000-5000".
//   - §Making Enemies L1620-1624: "you should consider 1 player equal to
//     1 heroic enemy or 4 grunts. Bosses are equal to 4 players." +
//     "If you wish to make more challenging or easier encounters, you can
//     add or subtract enemies." The engine encodes that as difficulty
//     multipliers (easy 0.5 / medium 1 / hard 1.5 / deadly 2) on the
//     party-size budget; the ratios themselves are canon.
//   - Individual enemy stat scaling with party SC (+1 total per ~800 SC
//     above the SC 1000 baseline) lives in generateLyrianEnemy (P11.1).
//   - Fort Caen module blocks: docs/fort-caen/fort-caen-bootstrap.json
//     scenes 3/5 combat rosters + bestiary (module party = SC 1000 →
//     danger F; conversion notes L521).
// ═══════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// Party-balance ratios (RB L1620-1624)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Canonical Lyrian party-balance ratios (RB L1622: "1 player equal to 1
 * heroic enemy or 4 grunts. Bosses are equal to 4 players.").
 */
export const LYRIAN_PARTY_BALANCE_RATIOS = {
    /** 1 PC = 1 heroic enemy. */
    pcPerHeroic: 1,
    /** 1 heroic enemy = 4 grunts (RB L1640). */
    gruntPerHeroic: 4,
    /** 1 boss = 4 PCs. */
    pcPerBoss: 4,
} as const;

/**
 * PC-equivalents per enemy unit tier, derived from the canon ratios:
 * grunt 1/4, heroic 1, boss 4.
 */
export const LYRIAN_TIER_PC_EQUIVALENTS: Record<LyrianUnitTier, number> = {
    grunt: LYRIAN_PARTY_BALANCE_RATIOS.pcPerHeroic / LYRIAN_PARTY_BALANCE_RATIOS.gruntPerHeroic,
    heroic: LYRIAN_PARTY_BALANCE_RATIOS.pcPerHeroic,
    boss: LYRIAN_PARTY_BALANCE_RATIOS.pcPerBoss,
};

// ─────────────────────────────────────────────────────────────────────────────
// Difficulty scaling (RB L1624: "add or subtract enemies")
// ─────────────────────────────────────────────────────────────────────────────

export type LyrianEncounterDifficulty = 'easy' | 'medium' | 'hard' | 'deadly';

/**
 * Difficulty multipliers on the party budget. Canon fixes only the ratios;
 * the 0.5/1/1.5/2 ladder is the engine's encoding of "add or subtract
 * enemies" (design call, P11.2).
 */
export const LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS: Record<LyrianEncounterDifficulty, number> = {
    easy: 0.5,
    medium: 1,
    hard: 1.5,
    deadly: 2,
};

export interface LyrianEncounterBudget {
    partySize: number;
    partySpiritCore: number;
    /** Danger band the party Spirit Core falls into (RB L1616-1618). */
    dangerLevel: LyrianDangerLevel;
    /** Canonical party SC band for that danger level. */
    dangerLevelScBand: { min: number; max: number };
    difficulty: LyrianEncounterDifficulty;
    /** The canon ratios this budget enforces. */
    ratios: typeof LYRIAN_PARTY_BALANCE_RATIOS;
    /** Enemy budget in PC-equivalents: partySize x difficulty multiplier. */
    pcEquivalentBudget: number;
    /** The same budget in grunt-equivalents (x4). */
    gruntEquivalentBudget: number;
    /** The same budget in boss-equivalents (/4). */
    bossEquivalentBudget: number;
}

/**
 * Calculate the Lyrian party-balance budget for a party (P11.2).
 *
 * - 1 PC = 1 heroic = 4 grunts; 1 boss = 4 PCs (RB L1622).
 * - The difficulty multiplier scales the budget ("add or subtract enemies",
 *   RB L1624); defaults: medium difficulty, SC 1000 baseline.
 * - dangerLevel + SC band come from lyrianDangerLevelForSpiritCore (P11.1).
 */
export function calculateLyrianEncounterBudget(
    partySize: number,
    partySpiritCore: number = LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    difficulty: LyrianEncounterDifficulty = 'medium',
): LyrianEncounterBudget {
    const dangerLevel = lyrianDangerLevelForSpiritCore(partySpiritCore);
    const pcEquivalentBudget = partySize * LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS[difficulty];
    return {
        partySize,
        partySpiritCore,
        dangerLevel,
        dangerLevelScBand: { ...LYRIAN_DANGER_LEVEL_SC_RANGES[dangerLevel] },
        difficulty,
        ratios: LYRIAN_PARTY_BALANCE_RATIOS,
        pcEquivalentBudget,
        gruntEquivalentBudget: pcEquivalentBudget * LYRIAN_PARTY_BALANCE_RATIOS.gruntPerHeroic,
        bossEquivalentBudget: pcEquivalentBudget / LYRIAN_PARTY_BALANCE_RATIOS.pcPerBoss,
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// Lyrian encounter presets
// ─────────────────────────────────────────────────────────────────────────────

/** One roster member of a Lyrian encounter. */
export interface LyrianEncounterParticipant {
    /** Lyrian enemy preset id / name / bootstrap sourceId / category. */
    template: string;
    count?: number;
    name?: string;
    position?: string;
}

/**
 * A canonical Lyrian encounter (P11.2). Fort Caen entries mirror the
 * bootstrap JSON scene rosters; staples are engine design within the canon
 * danger bands. `difficulty` is the roster's own party-balance difficulty
 * (validate with evaluateLyrianEncounterRoster).
 */
export interface LyrianEncounterPreset {
    id: string;
    name: string;
    description: string;
    dangerLevel: LyrianDangerLevel;
    /** Party Spirit Core the encounter is balanced against. */
    partySpiritCore: number;
    difficulty: LyrianEncounterDifficulty;
    /** Fort Caen bootstrap scene id when the encounter mirrors a module scene. */
    sourceSceneId?: string;
    participants: LyrianEncounterParticipant[];
    /** Module-printed encounter-start instruction. */
    encounterStart?: string;
    /** Module reinforcement waves (Hooge Farker's lair). */
    reinforcements?: { perRound: string; max: number; trigger: string };
    tags: string[];
    narrativeHook?: string;
}

/**
 * Canonical Lyrian encounter roster (P11.2).
 *
 * Fort Caen module (docs/fort-caen/fort-caen-bootstrap.json; the module
 * party starts at SC 1000 → danger F):
 *   - goblin_ambush = scene 3 "Ambush in the Woods" roster verbatim
 *     (2x Hobgoblin Fighter + 1x Hobgoblin Tactician).
 *   - hobgoblin_patrol = the module's standing hobgoblin crew patrol
 *     (fighters under one elite Tactician).
 *   - hooge_farkers_lair = scene 5 climax roster + reinforcement waves
 *     (Hooge Farker + 5 fighters; reserves 1-2/round up to 6).
 *
 * Skywrecked Heist module (docs/skywrecked-heist/skywrecked-heist-
 * bootstrap.json; mid-to-high module — engine anchor party SC 5000 →
 * danger C; the module prints "mid to high level play (11-16ish)"):
 *   - land_pirate_crew = scene 4 full-crew confrontation (Slarix + 3
 *     heroics + 2 grunts = 7.5 PC-equivalents → deadly at 4 PCs).
 *   - bomb_deck_defense = scene 5 Flintbun re-arming the bomb while the
 *     party disarms it (the bomb puzzle itself runs as a Skill Encounter).
 * A Grave Mistake module (docs/a-grave-mistake/a-grave-mistake-bootstrap.json;
 * party SC 1000 → danger F):
 *   - crypt_undead_horde = scene 5 "The Crypt Door" initial wave (2x Zombie +
 *     3x Skeleton + 1x Wight; the horde grows 1-2/round up to 9-12).
 *   - necromancer_ritual = scene 7 climax (Scythe Tamasvie Murta + her Grave
 *     Guard: 2x Gargoyle, 1x Wight, 2x Ghoul, 2x Zombie).
 *
 * Staples span Danger F-C across bandit / beast / fiend / armatae. Every
 * preset's `difficulty` is its roster's party-balance difficulty for a
 * 4-PC party at its own `partySpiritCore` (the suite pins that invariant).
 */
export const LYRIAN_ENCOUNTER_PRESETS: Record<string, LyrianEncounterPreset> = {
    // ─────────────────────────────────────────────────────────────────────────
    // FORT CAEN MODULE — docs/fort-caen/fort-caen-bootstrap.json
    // ─────────────────────────────────────────────────────────────────────────
    goblin_ambush: {
        id: 'goblin_ambush',
        name: 'Goblin Ambush',
        description: 'Fort Caen scene 3 "Ambush in the Woods": hobgoblins burst from the foliage around the broken caravan, one elite Tactician coordinating via Stratagem: Lightning.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        sourceSceneId: 'scene-3-ambush-in-the-woods',
        participants: [
            { template: 'hobgoblin_fighter', count: 2 },
            { template: 'hobgoblin_tactician', count: 1 },
        ],
        encounterStart: 'Hobgoblin Tactician uses Stratagem: Lightning immediately.',
        tags: ['fort-caen', 'hobgoblin', 'ambush', 'forest', 'caravan'],
        narrativeHook: 'Dense canopy, shifting light, unsettling silence — then savage war cries as hobgoblins burst from the foliage. The party is surrounded.',
    },

    hobgoblin_patrol: {
        id: 'hobgoblin_patrol',
        name: 'Hobgoblin Patrol',
        description: 'A marching patrol of the Fort Caen hobgoblin crew: four fighters under one elite Tactician — the module\'s standing crew shape on the road.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        participants: [
            { template: 'hobgoblin_fighter', count: 4 },
            { template: 'hobgoblin_tactician', count: 1 },
        ],
        encounterStart: 'Hobgoblin Tactician uses Stratagem: Lightning.',
        tags: ['fort-caen', 'hobgoblin', 'patrol', 'road'],
        narrativeHook: 'The marching boots of hobgoblins echo down the road. Their tactician barks orders.',
    },

    hooge_farkers_lair: {
        id: 'hooge_farkers_lair',
        name: "Hooge Farker's Lair",
        description: 'Fort Caen scene 5 climax: Hooge Farker on his throne of caravan parts inside the hobgoblin camp, five fighters swarming, reserve waves arriving.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'hard',
        sourceSceneId: 'scene-5-climax-meeting-hooge',
        participants: [
            { template: 'hooge_farker', count: 1 },
            { template: 'hobgoblin_fighter', count: 5 },
        ],
        encounterStart: 'Stratagem: Lightning via Hooge; goblins swarm immediately. Hooge acts early (initiative +6).',
        reinforcements: {
            perRound: '1-2',
            max: 6,
            trigger: 'Party swiftly defeating goblins or Hooge taking high damage',
        },
        tags: ['fort-caen', 'hobgoblin', 'boss', 'climax', 'lair', 'reinforcements'],
        narrativeHook: '"So, you\'ve managed to track me down. But do you really think you have what it takes to best me and my loyal cohorts?"',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // SKYWRECKED HEIST MODULE — docs/skywrecked-heist/skywrecked-heist-bootstrap.json
    // ─────────────────────────────────────────────────────────────────────────
    land_pirate_crew: {
        id: 'land_pirate_crew',
        name: 'Land Pirate Crew',
        description: 'Skywrecked Heist scene 4: the full Land Pirates crew defends the Vengeance Gale — Captain Slarix the Emberwake on his fuse-ringed platform, First Mate Glup, Flintbun Quickpaw, Skree the Cloud-Eye, Nia Gravebell, and Ogaru the Gentle Gloom. Once any bomb is triggered, a 5-round tension timer runs; if 3 or more bombs detonate the barge begins to collapse.',
        dangerLevel: 'C',
        partySpiritCore: 5000,
        difficulty: 'deadly',
        sourceSceneId: 'scene-4-crew-confrontation',
        participants: [
            { template: 'captain_slarix', count: 1 },
            { template: 'first_mate_glup', count: 1 },
            { template: 'flintbun_quickpaw', count: 1 },
            { template: 'skree_cloud_eye', count: 1 },
            { template: 'nia_gravebell', count: 1 },
            { template: 'ogaru_gentle_gloom', count: 1 },
        ],
        encounterStart: 'Captain Slarix commands from the raised platform ringed in smoldering fuse lines. Reaction — Spark the Fuse: ignites all unlit fuses (normally waits till 3 or more fuses are put out).',
        tags: ['skywrecked-heist', 'pirate', 'skyship', 'crew', 'boss', 'tension-timer'],
        narrativeHook: 'The air gets hotter. Fuses sizzle louder. The ship trembles beneath your boots...',
    },

    bomb_deck_defense: {
        id: 'bomb_deck_defense',
        name: 'Bomb Deck Defense',
        description: 'Skywrecked Heist scene 5: Flintbun Quickpaw tries to re-arm the Skycore bomb for fun while the party disarms it — the bomb puzzle itself runs as the bomb-puzzle Skill Encounter (3 successes before 3 failures or 5 rounds).',
        dangerLevel: 'C',
        partySpiritCore: 5000,
        difficulty: 'easy',
        sourceSceneId: 'scene-5-bomb-puzzle',
        participants: [
            { template: 'flintbun_quickpaw', count: 1 },
        ],
        encounterStart: 'Flintbun might try to re-arm the bomb for fun while the party disarms it — or the players are fighting their way on the top deck while the timer ticks.',
        tags: ['skywrecked-heist', 'pirate', 'skyship', 'bomb', 'skill-encounter'],
        narrativeHook: 'Wires... glowing with unstable runes... something\'s humming under your boots.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // THE WEB OF LIES MODULE — docs/the-web-of-lies/the-web-of-lies-bootstrap.json
    // ─────────────────────────────────────────────────────────────────────────
    //
    // Beginner-level one-shot: engine anchor party SC 1000 (danger F) — the
    // Adventure Information grants "1000 EXP, 3 Interlude Points, 3000 Clim,
    // and 300 EXP for Breakthroughs" to characters without one. The module
    // prints per-monster danger levels (F/E/C); the encounter presets carry
    // the party-band convention (Fort Caen F at SC 1000, Skywrecked C at
    // SC 5000). Difficulty = the roster's party-balance cost for a 4-PC
    // party at the preset's own SC (the suite pins that invariant).
    giant_spider_ambush: {
        id: 'giant_spider_ambush',
        name: 'Giant Spider Ambush',
        description: 'The Web of Lies Part 1: during the exploration tasks the party is ambushed by giant spiders descending from the ceiling webs. Printed composition: two Giant Spiders, two Armored Spiders, and one Astral Spider (the dice alternative: 2d4+4 Giant Spiders, minimum of six, up to a maximum of 9 per the GM tip). Roll 1d100 each time the party begins a task; 50 or higher triggers the ambush (once per adventure).',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        sourceSceneId: 'scene-3-giant-spider-ambush',
        participants: [
            { template: 'gigas_arachnidia', count: 2 },
            { template: 'armored_spider', count: 2 },
            { template: 'astral_spider', count: 1 },
        ],
        encounterStart: 'The spiders descend from the ceiling. The party is positioned inside a 15Wx15L box in the middle of the battlemap (The Spider Cave 18Wx18Lx6H); the spiders appear within 20 feet on an ambush (30 feet upon being spotted), positioned in (A), (B), (C), (D), (E), and (F). Haldren Valeryn and Enri Maruege are inside the box; if Enri followed instead of joining, she is positioned 15 feet near any giant spider and screams when they attack, revealing her presence on her initiative. Upon slaying the spiders, Gather Parts yields Armor (Spidersilk) modifications for the entire party.',
        tags: ['the-web-of-lies', 'spider', 'ambush', 'cave', 'ceiling'],
        narrativeHook: 'You hear skittering in the distance, sending a chill down your spine. Suddenly, the air grows heavy as large shadows cascade over the party. Looking up, you watch in horror as giant spiders descend from the ceiling.',
    },

    resting_camp_assassin: {
        id: 'resting_camp_assassin',
        name: 'The Resting Camp Ambush',
        description: 'The Web of Lies Part 1: during the rest camp after the tasks, Rudell Farhant — the assassin from the Assassin\'s Guild in Telsin — ambushes Haldren (Malias Cain) while the party reacts. She is more focused on taking down Haldren than engaging the party: she will fight, chase, and even deceive to achieve her goal, and will surrender upon being reduced to below 20 HP.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        sourceSceneId: 'scene-4-resting-camp-ambush',
        participants: [
            { template: 'assassin', count: 1 },
        ],
        encounterStart: 'Rudell begins her turn by throwing a Flashbang Flask at the group, followed by a Smoke Flask at her feet, vanishing into the cloud — fighting with her Thermal Vision and Snake-Poison-coated Saboteur Thread Daggers. "Tsk. Get out of my way!" She will surrender upon being reduced to below 20 HP. A group DC 15 Cunning (Stealth) check lets the party hide (slip away or counterattack).',
        tags: ['the-web-of-lies', 'assassin', 'ambush', 'camp', 'telsin'],
        narrativeHook: 'Just as you are about to set up camp, you hear the panicked shouts of Haldren in the distance, "Help! I\'m under attack!". Following his screams, you see him being pursued by a blurry figure. What are all of you doing?',
    },

    chasm_of_malice: {
        id: 'chasm_of_malice',
        name: 'The Chasm Of Malice',
        description: 'The Web of Lies climax: Malias Cain (the summoner) is protected by three Giant Spiders at the Chasm Of Malice (25Wx25Lx6H). He demands the party drop everything, summons more spiders as the confrontation escalates (increasing their numbers from the initial four to five), and transforms into the Arachnera when overly agitated. Seeded roster: the printed opening formation (Animal Summoner + 3 Giant Spiders); the GM swaps in the arachnera template on the transformation.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        sourceSceneId: 'scene-6-chasm-of-malice',
        participants: [
            { template: 'animal_summoner', count: 1 },
            { template: 'gigas_arachnidia', count: 3 },
        ],
        encounterStart: '"I am sorry, but I can\'t let you leave. Drop everything you have and you can all walk away." Malias Cain does not attack the characters until they refuse his demands. Caught In The Web: he attempts to summon as many Giant Spiders as he can while avoiding direct confrontation, increasing their numbers from the initial four to five. Curse Of Arachnera (DC 20 Presence Negotiation): regardless of success or failure he becomes overly agitated, chokes on his own blood, and — if further agitated — transforms into the Arachnera (swap in the arachnera template; she opens with Webbing, then Venom Bite / Pincer Attack). If the party flees instead, run the great-escape Skill Encounter.',
        tags: ['the-web-of-lies', 'summoner', 'arachnera', 'climax', 'chasms', 'webs'],
        narrativeHook: 'Suddenly, horrifying screeches echo around you, as these giant spiders just emerge out from the shadows. They stop right next to Haldren as if awaiting for his commands.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // A GRAVE MISTAKE MODULE — docs/a-grave-mistake/a-grave-mistake-bootstrap.json
    // ─────────────────────────────────────────────────────────────────────────
    crypt_undead_horde: {
        id: 'crypt_undead_horde',
        name: 'Crypt Door Undead Horde',
        description: 'A Grave Mistake scene 5 "The Crypt Door": touching the crypt door (or its Locking Seal) wakes the graves — the initial wave claws out of the earth (two zombies, three skeletons, one wight, per the Door Transcription event) and 1-2 more undead join each round up to 9-12.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'easy',
        sourceSceneId: 'scene-5-the-crypt-door',
        participants: [
            { template: 'zombie', count: 2 },
            { template: 'skeleton', count: 3 },
            { template: 'wight', count: 1 },
        ],
        encounterStart: 'The ground breaks open as skeletal hands and rotting limbs claw their way up from the earth; the horde keeps rising (1-2 undead per round, maximum 9-12).',
        tags: ['a-grave-mistake', 'undead', 'horde', 'crypt', 'cemetery'],
        narrativeHook: 'Hollow, glowing eyes pierce through the darkness as the undead arise from their graves, groaning with an insatiable hunger as they lurch towards the group, starving for the living.',
    },

    necromancer_ritual: {
        id: 'necromancer_ritual',
        name: "The Necromancer's Ritual",
        description: 'A Grave Mistake scene 7 climax: Scythe Tamasvie Murta completes the ritual sacrifice of Liliana Holloway at the ritual site, blocked by her Grave Guard (two gargoyles, one wight, two ghouls, two zombies — the labeled Underground Crypt placement). The ritual takes 1d6+2 rounds (minimum 5); if threatened, a flat 3.',
        dangerLevel: 'F',
        partySpiritCore: 1000,
        difficulty: 'hard',
        sourceSceneId: 'scene-7-the-necromancer',
        participants: [
            { template: 'necromancer', count: 1 },
            { template: 'gargoyle', count: 2 },
            { template: 'wight', count: 1 },
            { template: 'ghoul', count: 2 },
            { template: 'zombie', count: 2 },
        ],
        encounterStart: 'Grave Guard: Tamasvie Murta does not attack until the characters move within 15 ft. of her minions. Ritual timer: 1d6+2 rounds (minimum 5); threats hasten it to a flat 3 rounds.',
        tags: ['a-grave-mistake', 'undead', 'necromancer', 'climax', 'crypt', 'ritual'],
        narrativeHook: '"I\'m surprised that you\'ve made it this far. But tell me, adventurer\'s - are you truly prepared for death? Perhaps I can make you reconsider . . . "',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // BANDITS
    // ─────────────────────────────────────────────────────────────────────────
    bandit_roadblock: {
        id: 'bandit_roadblock',
        name: 'Bandit Roadblock',
        description: 'Road bandits demand toll on the northern trade routes: four grunts plus their captain.',
        dangerLevel: 'F',
        partySpiritCore: 1200,
        difficulty: 'easy',
        participants: [
            { template: 'bandit_grunt', count: 4 },
            { template: 'bandit_captain', count: 1 },
        ],
        tags: ['bandit', 'road', 'roadblock'],
        narrativeHook: '"Your gold or your life!" The captain cracks his knuckles.',
    },

    bandit_camp: {
        id: 'bandit_camp',
        name: 'Bandit Camp',
        description: 'Raiding the bandit encampment: two captains over eight grunts.',
        dangerLevel: 'E',
        partySpiritCore: 2500,
        difficulty: 'medium',
        participants: [
            { template: 'bandit_captain', count: 2 },
            { template: 'bandit_grunt', count: 8 },
        ],
        tags: ['bandit', 'camp', 'raid'],
        narrativeHook: 'Campfires ring the palisade. Whistles cut through the dark.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // BEASTS
    // ─────────────────────────────────────────────────────────────────────────
    beast_pack: {
        id: 'beast_pack',
        name: 'Beast Pack',
        description: 'Four dire wolves and a tusked boar hunting the same kill.',
        dangerLevel: 'F',
        partySpiritCore: 1200,
        difficulty: 'easy',
        participants: [
            { template: 'dire_wolf', count: 4 },
            { template: 'forest_boar', count: 1 },
        ],
        tags: ['beast', 'pack', 'forest'],
        narrativeHook: 'Yellow eyes gleam in the darkness. The pack has found its prey.',
    },

    canopy_ambush: {
        id: 'canopy_ambush',
        name: 'Canopy Ambush',
        description: 'Giant spiders drop from webbed canopy onto the party.',
        dangerLevel: 'D',
        partySpiritCore: 3500,
        difficulty: 'medium',
        participants: [
            { template: 'giant_spider', count: 4 },
        ],
        tags: ['beast', 'spider', 'canopy', 'ambush'],
        narrativeHook: 'Webs cover everything. Something large moves in the darkness above...',
    },

    wyvern_aerie: {
        id: 'wyvern_aerie',
        name: 'Wyvern Aerie',
        description: 'An apex aerial predator defends its cliff aerie — a boss-scale threat for a Danger C party.',
        dangerLevel: 'C',
        partySpiritCore: 4500,
        difficulty: 'medium',
        participants: [
            { template: 'wyvern', count: 1 },
        ],
        tags: ['beast', 'wyvern', 'aerie', 'boss'],
        narrativeHook: 'A screech splits the mountain air. The shadow dives.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // FIENDS (RB L1665: Astra Corruption stage 7 — "replaced by a Fiend")
    // ─────────────────────────────────────────────────────────────────────────
    astra_breach: {
        id: 'astra_breach',
        name: 'Astra Breach',
        description: 'Lesser fiends pour through a torn astra seam — the forms corrupted souls take short of full Fiendhood (RB L1665).',
        dangerLevel: 'D',
        partySpiritCore: 3500,
        difficulty: 'medium',
        participants: [
            { template: 'lesser_fiend', count: 4 },
        ],
        tags: ['fiend', 'astra', 'breach'],
        narrativeHook: 'The air splits like glass. Hellfire light spills through.',
    },

    astra_fiend_lair: {
        id: 'astra_fiend_lair',
        name: 'Astra Fiend Lair',
        description: 'The catastrophic end state: an Astra Fiend commands two lesser fiends at the heart of the corruption.',
        dangerLevel: 'C',
        partySpiritCore: 4500,
        difficulty: 'hard',
        participants: [
            { template: 'astra_fiend', count: 1 },
            { template: 'lesser_fiend', count: 2 },
        ],
        tags: ['fiend', 'astra', 'lair', 'boss'],
        narrativeHook: 'Black veins pulse from the rift. Something looks back.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // ARMATAE (RB L814: "mindless or unliving... not mounts"; RB L954 pilot)
    // ─────────────────────────────────────────────────────────────────────────
    armatae_watcher_patrol: {
        id: 'armatae_watcher_patrol',
        name: 'Armatae Watcher Patrol',
        description: 'Piloted iron sentinels hold the old road — mindless and unliving, they never break formation (RB L814, L954).',
        dangerLevel: 'D',
        partySpiritCore: 3500,
        difficulty: 'medium',
        participants: [
            { template: 'armata_sentinel', count: 4 },
        ],
        tags: ['armatae', 'patrol', 'iron', 'construct'],
        narrativeHook: 'Iron footsteps keep time. Hatch-sealed visors scan the road.',
    },

    armata_colossus_siege: {
        id: 'armata_colossus_siege',
        name: 'Armata Colossus Siege',
        description: 'A siege colossus advances in a straight line behind its sentinel escort (RB L954 GM example).',
        dangerLevel: 'C',
        partySpiritCore: 4500,
        difficulty: 'hard',
        participants: [
            { template: 'armata_colossus', count: 1 },
            { template: 'armata_sentinel', count: 2 },
        ],
        tags: ['armatae', 'colossus', 'siege', 'boss'],
        narrativeHook: 'The ground keeps time. Siege claws part the treeline.',
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Lookup helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Get a Lyrian encounter preset by id (normalized: case/space/dash
 * insensitive, same normalization as the legacy 5e helpers).
 */
export function getLyrianEncounterPreset(id: string): LyrianEncounterPreset | null {
    const normalized = normalizeInput(id);
    for (const preset of Object.values(LYRIAN_ENCOUNTER_PRESETS)) {
        if (normalizeInput(preset.id) === normalized) {
            return preset;
        }
    }
    return null;
}

export interface LyrianEncounterPresetFilter {
    dangerLevel?: LyrianDangerLevel;
    difficulty?: LyrianEncounterDifficulty;
}

/**
 * List Lyrian encounter presets (roster order), optionally filtered by
 * danger level / difficulty.
 */
export function listLyrianEncounterPresets(filter: LyrianEncounterPresetFilter = {}): LyrianEncounterPreset[] {
    return Object.values(LYRIAN_ENCOUNTER_PRESETS).filter(preset =>
        (filter.dangerLevel === undefined || preset.dangerLevel === filter.dangerLevel)
        && (filter.difficulty === undefined || preset.difficulty === filter.difficulty),
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Roster budget evaluation (P11.2)
// ─────────────────────────────────────────────────────────────────────────────

export interface LyrianRosterEvaluation {
    /** Per-roster-member tier + PC-equivalent cost (unknown templates: 0). */
    breakdown: Array<{
        template: string;
        count: number;
        unitTier: LyrianUnitTier | undefined;
        pcEquivalents: number;
    }>;
    /** Roster total in PC-equivalents (grunt 0.25 / heroic 1 / boss 4). */
    rosterPcEquivalents: number;
    budget: LyrianEncounterBudget;
    /** rosterPcEquivalents / budget.pcEquivalentBudget. */
    budgetRatio: number;
    /** True when the roster fits within the requested difficulty budget. */
    meetsBudget: boolean;
    /** The difficulty the roster's per-PC cost maps onto. */
    effectiveDifficulty: LyrianEncounterDifficulty;
}

/**
 * Map a roster's PC-equivalent cost per PC onto the difficulty bands
 * (inverse of LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS; RB L1624 "add or
 * subtract enemies").
 */
export function lyrianDifficultyForRosterRatio(perPcCost: number): LyrianEncounterDifficulty {
    if (perPcCost <= LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS.easy) return 'easy';
    if (perPcCost <= LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS.medium) return 'medium';
    if (perPcCost <= LYRIAN_DIFFICULTY_BUDGET_MULTIPLIERS.hard) return 'hard';
    return 'deadly';
}

/**
 * Evaluate an encounter roster against the party-balance budget: every
 * member resolves through getLyrianEnemyPreset to its unit tier, tiers
 * convert at the canon ratios (1 PC = 1 heroic = 4 grunts; 1 boss = 4 PCs),
 * and the total is checked against partySize x difficulty multiplier.
 */
export function evaluateLyrianEncounterRoster(
    roster: readonly LyrianEncounterParticipant[],
    partySize: number,
    partySpiritCore: number = LYRIAN_BASELINE_PARTY_SPIRIT_CORE,
    difficulty: LyrianEncounterDifficulty = 'medium',
): LyrianRosterEvaluation {
    const breakdown: LyrianRosterEvaluation['breakdown'] = [];
    let rosterPcEquivalents = 0;
    for (const member of roster) {
        const count = member.count ?? 1;
        const preset = getLyrianEnemyPreset(member.template);
        // Unresolvable templates contribute 0 and surface in the breakdown.
        const pcEquivalents = preset ? count * LYRIAN_TIER_PC_EQUIVALENTS[preset.unitTier] : 0;
        breakdown.push({ template: member.template, count, unitTier: preset?.unitTier, pcEquivalents });
        rosterPcEquivalents += pcEquivalents;
    }

    const budget = calculateLyrianEncounterBudget(partySize, partySpiritCore, difficulty);
    return {
        breakdown,
        rosterPcEquivalents,
        budget,
        budgetRatio: budget.pcEquivalentBudget > 0 ? rosterPcEquivalents / budget.pcEquivalentBudget : 0,
        meetsBudget: rosterPcEquivalents <= budget.pcEquivalentBudget,
        effectiveDifficulty: lyrianDifficultyForRosterRatio(rosterPcEquivalents / Math.max(1, partySize)),
    };
}
