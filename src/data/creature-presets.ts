/**
 * Creature Presets — D&D 5e SRD (legacy, deprecated) + Lyrian Chronicles
 * v0.13.3 enemy templates & Danger Level scaling (P11.1).
 *
 * Legacy 5e section: pre-configured creature stat blocks for common
 * monsters; reduce token overhead by ~90% vs manual specification.
 * P12.4 audit: listCreatureVariants removed (zero callers). The rest stays
 * until the 5e surfaces migrate — combat-handlers.ts reads CREATURE_PRESETS,
 * combat-manage.ts / spawn-manage.ts read expandCreatureTemplate,
 * listAllTemplates and listCreaturePresets.
 *
 * Lyrian section: LYRIAN_ENEMY_PRESETS (Fort Caen module verbatim + staples),
 * lookup helpers, and generateLyrianEnemy (Party Spirit Core scaling).
 * See the Lyrian section banner for rulebook canon refs.
 *
 * Legacy usage:
 *   getCreaturePreset('goblin') -> full stat block
 *   expandCreatureTemplate('goblin:archer') -> goblin with shortbow
 * Template syntax: "creature" or "creature:variant"
 *
 * Lyrian usage:
 *   generateLyrianEnemy('hobgoblin_fighter', { partySpiritCore: 2600 })
 *   getLyrianEnemyPreset('hooge-farker-boss') -> Fort Caen boss template
 */

import {
    computeLyrianDerivedStats,
    type LyrianDerivedStats,
    type LyrianMainStat,
    type LyrianSubStat,
} from '../engine/lyrian/derived-stats.js';
import { normalizeInput, similarity } from '../utils/fuzzy-enum.js';

/**
 * Partial character data for presets - id, createdAt, updatedAt generated on use
 * @deprecated Superseded by the Lyrian enemy template API (P11.1). Kept at P12.4:
 * types CREATURE_PRESETS / expandCreatureTemplate (combat-manage, spawn-manage).
 */
export interface CreaturePreset {
    name: string;
    stats: { str: number; dex: number; con: number; int: number; wis: number; cha: number };
    hp: number;
    maxHp: number;
    ac: number;
    level: number;
    characterType: 'enemy' | 'npc';
    race?: string;
    characterClass?: string;

    // Combat modifiers
    resistances?: string[];
    vulnerabilities?: string[];
    immunities?: string[];

    // Default attack info (for reference - actual attacks go in items)
    defaultAttack?: {
        name: string;
        damage: string;  // e.g., "1d6+2"
        damageType: string;
        toHit?: number;
    };

    // Movement and size
    size?: 'tiny' | 'small' | 'medium' | 'large' | 'huge' | 'gargantuan';
    speed?: number;

    // Skill bonuses
    perceptionBonus?: number;
    stealthBonus?: number;

    // Challenge rating (for XP calculation)
    cr?: number;
    xpValue?: number;

    // Special traits description
    traits?: string[];
}

/**
 * Creature variant modifiers
 */
interface CreatureVariant {
    namePrefix?: string;
    nameSuffix?: string;
    hpModifier?: number;
    acModifier?: number;
    statModifiers?: Partial<{ str: number; dex: number; con: number; int: number; wis: number; cha: number }>;
    defaultAttack?: CreaturePreset['defaultAttack'];
    equipment?: string[];  // Item preset names to equip
}

// ═══════════════════════════════════════════════════════════════════════════
// BASE CREATURE PRESETS - D&D 5e SRD
// ═══════════════════════════════════════════════════════════════════════════

/**
 * D&D 5e SRD creature presets.
 * @deprecated Superseded by LYRIAN_ENEMY_PRESETS / generateLyrianEnemy (P11.1).
 * Kept at P12.4: combat-handlers.ts quick-spawn still reads it.
 */
export const CREATURE_PRESETS: Record<string, CreaturePreset> = {
    // ─────────────────────────────────────────────────────────────────────────
    // HUMANOIDS - Low CR
    // ─────────────────────────────────────────────────────────────────────────
    goblin: {
        name: 'Goblin',
        stats: { str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8 },
        hp: 7,
        maxHp: 7,
        ac: 15, // Leather armor + shield
        level: 1,
        characterType: 'enemy',
        race: 'Goblin',
        size: 'small',
        speed: 30,
        stealthBonus: 6,
        cr: 0.25,
        xpValue: 50,
        defaultAttack: {
            name: 'Scimitar',
            damage: '1d6+2',
            damageType: 'slashing',
            toHit: 4
        },
        traits: ['Nimble Escape: Disengage or Hide as bonus action']
    },

    hobgoblin: {
        name: 'Hobgoblin',
        stats: { str: 13, dex: 12, con: 12, int: 10, wis: 10, cha: 9 },
        hp: 11,
        maxHp: 11,
        ac: 18, // Chain mail + shield
        level: 1,
        characterType: 'enemy',
        race: 'Hobgoblin',
        size: 'medium',
        speed: 30,
        cr: 0.5,
        xpValue: 100,
        defaultAttack: {
            name: 'Longsword',
            damage: '1d8+1',
            damageType: 'slashing',
            toHit: 3
        },
        traits: ['Martial Advantage: Extra 2d6 damage once per turn if ally is within 5 ft of target']
    },

    bugbear: {
        name: 'Bugbear',
        stats: { str: 15, dex: 14, con: 13, int: 8, wis: 11, cha: 9 },
        hp: 27,
        maxHp: 27,
        ac: 16, // Hide armor + shield
        level: 3,
        characterType: 'enemy',
        race: 'Bugbear',
        size: 'medium',
        speed: 30,
        stealthBonus: 6,
        perceptionBonus: 2,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Morningstar',
            damage: '2d8+2',
            damageType: 'piercing',
            toHit: 4
        },
        traits: ['Surprise Attack: Extra 2d6 damage if creature is surprised', 'Brute: Extra damage die on melee hits']
    },

    orc: {
        name: 'Orc',
        stats: { str: 16, dex: 12, con: 16, int: 7, wis: 11, cha: 10 },
        hp: 15,
        maxHp: 15,
        ac: 13, // Hide armor
        level: 1,
        characterType: 'enemy',
        race: 'Orc',
        size: 'medium',
        speed: 30,
        cr: 0.5,
        xpValue: 100,
        defaultAttack: {
            name: 'Greataxe',
            damage: '1d12+3',
            damageType: 'slashing',
            toHit: 5
        },
        traits: ['Aggressive: Bonus action to move up to speed toward hostile creature']
    },

    bandit: {
        name: 'Bandit',
        stats: { str: 11, dex: 12, con: 12, int: 10, wis: 10, cha: 10 },
        hp: 11,
        maxHp: 11,
        ac: 12, // Leather armor
        level: 1,
        characterType: 'enemy',
        race: 'Human',
        characterClass: 'rogue',
        size: 'medium',
        speed: 30,
        cr: 0.125,
        xpValue: 25,
        defaultAttack: {
            name: 'Scimitar',
            damage: '1d6+1',
            damageType: 'slashing',
            toHit: 3
        }
    },

    bandit_captain: {
        name: 'Bandit Captain',
        stats: { str: 15, dex: 16, con: 14, int: 14, wis: 11, cha: 14 },
        hp: 65,
        maxHp: 65,
        ac: 15, // Studded leather
        level: 5,
        characterType: 'enemy',
        race: 'Human',
        characterClass: 'fighter',
        size: 'medium',
        speed: 30,
        cr: 2,
        xpValue: 450,
        defaultAttack: {
            name: 'Scimitar',
            damage: '1d6+3',
            damageType: 'slashing',
            toHit: 5
        },
        traits: ['Multiattack: Three melee attacks or two ranged']
    },

    thug: {
        name: 'Thug',
        stats: { str: 15, dex: 11, con: 14, int: 10, wis: 10, cha: 11 },
        hp: 32,
        maxHp: 32,
        ac: 11, // Leather armor
        level: 2,
        characterType: 'enemy',
        race: 'Human',
        size: 'medium',
        speed: 30,
        cr: 0.5,
        xpValue: 100,
        defaultAttack: {
            name: 'Mace',
            damage: '1d6+2',
            damageType: 'bludgeoning',
            toHit: 4
        },
        traits: ['Pack Tactics: Advantage when ally is within 5 ft of target']
    },

    cultist: {
        name: 'Cultist',
        stats: { str: 11, dex: 12, con: 10, int: 10, wis: 11, cha: 10 },
        hp: 9,
        maxHp: 9,
        ac: 12, // Leather armor
        level: 1,
        characterType: 'enemy',
        race: 'Human',
        size: 'medium',
        speed: 30,
        cr: 0.125,
        xpValue: 25,
        defaultAttack: {
            name: 'Scimitar',
            damage: '1d6+1',
            damageType: 'slashing',
            toHit: 3
        },
        traits: ['Dark Devotion: Advantage on saves vs charmed/frightened']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // UNDEAD
    // ─────────────────────────────────────────────────────────────────────────
    skeleton: {
        name: 'Skeleton',
        stats: { str: 10, dex: 14, con: 15, int: 6, wis: 8, cha: 5 },
        hp: 13,
        maxHp: 13,
        ac: 13, // Armor scraps
        level: 1,
        characterType: 'enemy',
        race: 'Undead',
        size: 'medium',
        speed: 30,
        vulnerabilities: ['bludgeoning'],
        immunities: ['poison'],
        cr: 0.25,
        xpValue: 50,
        defaultAttack: {
            name: 'Shortsword',
            damage: '1d6+2',
            damageType: 'piercing',
            toHit: 4
        }
    },

    zombie: {
        name: 'Zombie',
        stats: { str: 13, dex: 6, con: 16, int: 3, wis: 6, cha: 5 },
        hp: 22,
        maxHp: 22,
        ac: 8,
        level: 1,
        characterType: 'enemy',
        race: 'Undead',
        size: 'medium',
        speed: 20,
        immunities: ['poison'],
        cr: 0.25,
        xpValue: 50,
        defaultAttack: {
            name: 'Slam',
            damage: '1d6+1',
            damageType: 'bludgeoning',
            toHit: 3
        },
        traits: ['Undead Fortitude: DC 5 + damage CON save to stay at 1 HP instead of 0']
    },

    ghoul: {
        name: 'Ghoul',
        stats: { str: 13, dex: 15, con: 10, int: 7, wis: 10, cha: 6 },
        hp: 22,
        maxHp: 22,
        ac: 12,
        level: 2,
        characterType: 'enemy',
        race: 'Undead',
        size: 'medium',
        speed: 30,
        immunities: ['poison'],
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Claws',
            damage: '2d4+2',
            damageType: 'slashing',
            toHit: 4
        },
        traits: ['Paralyzing Touch: DC 10 CON save or paralyzed for 1 minute']
    },

    wight: {
        name: 'Wight',
        stats: { str: 15, dex: 14, con: 16, int: 10, wis: 13, cha: 15 },
        hp: 45,
        maxHp: 45,
        ac: 14, // Studded leather
        level: 4,
        characterType: 'enemy',
        race: 'Undead',
        size: 'medium',
        speed: 30,
        resistances: ['necrotic', 'nonmagical bludgeoning/piercing/slashing'],
        immunities: ['poison'],
        cr: 3,
        xpValue: 700,
        defaultAttack: {
            name: 'Longsword',
            damage: '1d8+2',
            damageType: 'slashing',
            toHit: 4
        },
        traits: ['Life Drain: Necrotic attack reduces max HP', 'Sunlight Sensitivity: Disadvantage in sunlight']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // BEASTS
    // ─────────────────────────────────────────────────────────────────────────
    wolf: {
        name: 'Wolf',
        stats: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
        hp: 11,
        maxHp: 11,
        ac: 13, // Natural armor
        level: 1,
        characterType: 'enemy',
        race: 'Beast',
        size: 'medium',
        speed: 40,
        perceptionBonus: 3,
        stealthBonus: 4,
        cr: 0.25,
        xpValue: 50,
        defaultAttack: {
            name: 'Bite',
            damage: '2d4+2',
            damageType: 'piercing',
            toHit: 4
        },
        traits: ['Pack Tactics: Advantage when ally within 5 ft', 'Keen Hearing and Smell: Advantage on Perception']
    },

    dire_wolf: {
        name: 'Dire Wolf',
        stats: { str: 17, dex: 15, con: 15, int: 3, wis: 12, cha: 7 },
        hp: 37,
        maxHp: 37,
        ac: 14,
        level: 3,
        characterType: 'enemy',
        race: 'Beast',
        size: 'large',
        speed: 50,
        perceptionBonus: 3,
        stealthBonus: 4,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Bite',
            damage: '2d6+3',
            damageType: 'piercing',
            toHit: 5
        },
        traits: ['Pack Tactics', 'Keen Hearing and Smell', 'Knockdown: DC 13 STR or prone']
    },

    giant_spider: {
        name: 'Giant Spider',
        stats: { str: 14, dex: 16, con: 12, int: 2, wis: 11, cha: 4 },
        hp: 26,
        maxHp: 26,
        ac: 14,
        level: 2,
        characterType: 'enemy',
        race: 'Beast',
        size: 'large',
        speed: 30,
        stealthBonus: 7,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Bite',
            damage: '1d8+3',
            damageType: 'piercing',
            toHit: 5
        },
        traits: ['Spider Climb', 'Web Sense', 'Web Walker', 'Poison: DC 11 CON or 2d8 poison damage']
    },

    giant_rat: {
        name: 'Giant Rat',
        stats: { str: 7, dex: 15, con: 11, int: 2, wis: 10, cha: 4 },
        hp: 7,
        maxHp: 7,
        ac: 12,
        level: 1,
        characterType: 'enemy',
        race: 'Beast',
        size: 'small',
        speed: 30,
        cr: 0.125,
        xpValue: 25,
        defaultAttack: {
            name: 'Bite',
            damage: '1d4+2',
            damageType: 'piercing',
            toHit: 4
        },
        traits: ['Pack Tactics', 'Keen Smell']
    },

    bear_black: {
        name: 'Black Bear',
        stats: { str: 15, dex: 10, con: 14, int: 2, wis: 12, cha: 7 },
        hp: 19,
        maxHp: 19,
        ac: 11,
        level: 2,
        characterType: 'enemy',
        race: 'Beast',
        size: 'medium',
        speed: 40,
        perceptionBonus: 3,
        cr: 0.5,
        xpValue: 100,
        defaultAttack: {
            name: 'Claws',
            damage: '2d4+2',
            damageType: 'slashing',
            toHit: 4
        },
        traits: ['Multiattack: Bite and claws', 'Keen Smell']
    },

    bear_brown: {
        name: 'Brown Bear',
        stats: { str: 19, dex: 10, con: 16, int: 2, wis: 13, cha: 7 },
        hp: 34,
        maxHp: 34,
        ac: 11,
        level: 3,
        characterType: 'enemy',
        race: 'Beast',
        size: 'large',
        speed: 40,
        perceptionBonus: 3,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Claws',
            damage: '2d6+4',
            damageType: 'slashing',
            toHit: 6
        },
        traits: ['Multiattack: Bite and claws', 'Keen Smell']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // DRAGONS (Wyrmlings)
    // ─────────────────────────────────────────────────────────────────────────
    dragon_wyrmling_red: {
        name: 'Red Dragon Wyrmling',
        stats: { str: 19, dex: 10, con: 17, int: 12, wis: 11, cha: 15 },
        hp: 75,
        maxHp: 75,
        ac: 17,
        level: 6,
        characterType: 'enemy',
        race: 'Dragon',
        size: 'medium',
        speed: 30,
        immunities: ['fire'],
        perceptionBonus: 4,
        stealthBonus: 2,
        cr: 4,
        xpValue: 1100,
        defaultAttack: {
            name: 'Bite',
            damage: '1d10+4',
            damageType: 'piercing',
            toHit: 6
        },
        traits: ['Fire Breath: 15 ft cone, 7d6 fire, DC 13 DEX half']
    },

    dragon_wyrmling_white: {
        name: 'White Dragon Wyrmling',
        stats: { str: 14, dex: 10, con: 14, int: 5, wis: 10, cha: 11 },
        hp: 32,
        maxHp: 32,
        ac: 16,
        level: 4,
        characterType: 'enemy',
        race: 'Dragon',
        size: 'medium',
        speed: 30,
        immunities: ['cold'],
        perceptionBonus: 4,
        stealthBonus: 2,
        cr: 2,
        xpValue: 450,
        defaultAttack: {
            name: 'Bite',
            damage: '1d10+2',
            damageType: 'piercing',
            toHit: 4
        },
        traits: ['Cold Breath: 15 ft cone, 5d8 cold, DC 12 CON half']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // CONSTRUCTS
    // ─────────────────────────────────────────────────────────────────────────
    animated_armor: {
        name: 'Animated Armor',
        stats: { str: 14, dex: 11, con: 13, int: 1, wis: 3, cha: 1 },
        hp: 33,
        maxHp: 33,
        ac: 18, // Natural armor
        level: 3,
        characterType: 'enemy',
        race: 'Construct',
        size: 'medium',
        speed: 25,
        immunities: ['poison', 'psychic'],
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Slam',
            damage: '1d6+2',
            damageType: 'bludgeoning',
            toHit: 4
        },
        traits: ['Antimagic Susceptibility: Incapacitated in antimagic', 'False Appearance: Looks like normal armor']
    },

    flying_sword: {
        name: 'Flying Sword',
        stats: { str: 12, dex: 15, con: 11, int: 1, wis: 5, cha: 1 },
        hp: 17,
        maxHp: 17,
        ac: 17, // Natural armor
        level: 1,
        characterType: 'enemy',
        race: 'Construct',
        size: 'small',
        speed: 50,
        immunities: ['poison', 'psychic'],
        cr: 0.25,
        xpValue: 50,
        defaultAttack: {
            name: 'Longsword',
            damage: '1d8+1',
            damageType: 'slashing',
            toHit: 3
        },
        traits: ['Antimagic Susceptibility', 'False Appearance']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // MONSTROSITIES
    // ─────────────────────────────────────────────────────────────────────────
    mimic: {
        name: 'Mimic',
        stats: { str: 17, dex: 12, con: 15, int: 5, wis: 13, cha: 8 },
        hp: 58,
        maxHp: 58,
        ac: 12,
        level: 4,
        characterType: 'enemy',
        race: 'Monstrosity',
        size: 'medium',
        speed: 15,
        immunities: ['acid'],
        stealthBonus: 5,
        cr: 2,
        xpValue: 450,
        defaultAttack: {
            name: 'Pseudopod',
            damage: '1d8+3',
            damageType: 'bludgeoning',
            toHit: 5
        },
        traits: ['Shapechanger: Polymorph into object', 'Adhesive: Grapples on hit', 'False Appearance', 'Grappler']
    },

    owlbear: {
        name: 'Owlbear',
        stats: { str: 20, dex: 12, con: 17, int: 3, wis: 12, cha: 7 },
        hp: 59,
        maxHp: 59,
        ac: 13,
        level: 5,
        characterType: 'enemy',
        race: 'Monstrosity',
        size: 'large',
        speed: 40,
        perceptionBonus: 3,
        cr: 3,
        xpValue: 700,
        defaultAttack: {
            name: 'Claws',
            damage: '2d8+5',
            damageType: 'slashing',
            toHit: 7
        },
        traits: ['Multiattack: Beak and claws', 'Keen Sight and Smell']
    },

    harpy: {
        name: 'Harpy',
        stats: { str: 12, dex: 13, con: 12, int: 7, wis: 10, cha: 13 },
        hp: 38,
        maxHp: 38,
        ac: 11,
        level: 3,
        characterType: 'enemy',
        race: 'Monstrosity',
        size: 'medium',
        speed: 20,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Claws',
            damage: '2d4+1',
            damageType: 'slashing',
            toHit: 3
        },
        traits: ['Multiattack: Claws and club', 'Luring Song: DC 11 WIS or charmed']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // DEMONS & FIENDS
    // ─────────────────────────────────────────────────────────────────────────
    imp: {
        name: 'Imp',
        stats: { str: 6, dex: 17, con: 13, int: 11, wis: 12, cha: 14 },
        hp: 10,
        maxHp: 10,
        ac: 13,
        level: 2,
        characterType: 'enemy',
        race: 'Fiend',
        size: 'tiny',
        speed: 20,
        resistances: ['cold', 'nonmagical bludgeoning/piercing/slashing'],
        immunities: ['fire', 'poison'],
        stealthBonus: 5,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Sting',
            damage: '1d4+3',
            damageType: 'piercing',
            toHit: 5
        },
        traits: ['Shapechanger', 'Devils Sight', 'Magic Resistance', 'Poison Sting: DC 11 CON or 3d6 poison']
    },

    quasit: {
        name: 'Quasit',
        stats: { str: 5, dex: 17, con: 10, int: 7, wis: 10, cha: 10 },
        hp: 7,
        maxHp: 7,
        ac: 13,
        level: 2,
        characterType: 'enemy',
        race: 'Fiend',
        size: 'tiny',
        speed: 40,
        resistances: ['cold', 'fire', 'lightning', 'nonmagical bludgeoning/piercing/slashing'],
        immunities: ['poison'],
        stealthBonus: 5,
        cr: 1,
        xpValue: 200,
        defaultAttack: {
            name: 'Claws',
            damage: '1d4+3',
            damageType: 'slashing',
            toHit: 5
        },
        traits: ['Shapechanger', 'Magic Resistance', 'Poison Claws: DC 10 CON or 2d4 poison']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // GIANTS
    // ─────────────────────────────────────────────────────────────────────────
    ogre: {
        name: 'Ogre',
        stats: { str: 19, dex: 8, con: 16, int: 5, wis: 7, cha: 7 },
        hp: 59,
        maxHp: 59,
        ac: 11, // Hide armor
        level: 4,
        characterType: 'enemy',
        race: 'Giant',
        size: 'large',
        speed: 40,
        cr: 2,
        xpValue: 450,
        defaultAttack: {
            name: 'Greatclub',
            damage: '2d8+4',
            damageType: 'bludgeoning',
            toHit: 6
        }
    },

    troll: {
        name: 'Troll',
        stats: { str: 18, dex: 13, con: 20, int: 7, wis: 9, cha: 7 },
        hp: 84,
        maxHp: 84,
        ac: 15,
        level: 6,
        characterType: 'enemy',
        race: 'Giant',
        size: 'large',
        speed: 30,
        perceptionBonus: 2,
        cr: 5,
        xpValue: 1800,
        defaultAttack: {
            name: 'Claws',
            damage: '2d6+4',
            damageType: 'slashing',
            toHit: 7
        },
        traits: ['Multiattack: Bite and 2 claws', 'Regeneration: 10 HP per turn unless fire/acid damage', 'Keen Smell']
    },

    // ─────────────────────────────────────────────────────────────────────────
    // ELEMENTALS
    // ─────────────────────────────────────────────────────────────────────────
    fire_elemental: {
        name: 'Fire Elemental',
        stats: { str: 10, dex: 17, con: 16, int: 6, wis: 10, cha: 7 },
        hp: 102,
        maxHp: 102,
        ac: 13,
        level: 8,
        characterType: 'enemy',
        race: 'Elemental',
        size: 'large',
        speed: 50,
        resistances: ['nonmagical bludgeoning/piercing/slashing'],
        immunities: ['fire', 'poison'],
        cr: 5,
        xpValue: 1800,
        defaultAttack: {
            name: 'Touch',
            damage: '2d6+3',
            damageType: 'fire',
            toHit: 6
        },
        traits: ['Fire Form: Move through 1-inch spaces', 'Illumination: Bright light 30 ft', 'Water Susceptibility: 1 cold damage per gallon']
    },

    water_elemental: {
        name: 'Water Elemental',
        stats: { str: 18, dex: 14, con: 18, int: 5, wis: 10, cha: 8 },
        hp: 114,
        maxHp: 114,
        ac: 14,
        level: 8,
        characterType: 'enemy',
        race: 'Elemental',
        size: 'large',
        speed: 30,
        resistances: ['acid', 'nonmagical bludgeoning/piercing/slashing'],
        immunities: ['poison'],
        cr: 5,
        xpValue: 1800,
        defaultAttack: {
            name: 'Slam',
            damage: '2d8+4',
            damageType: 'bludgeoning',
            toHit: 7
        },
        traits: ['Water Form: Move through 1-inch spaces', 'Freeze: 1 cold damage freezes 1 ft', 'Whelm: Engulf and drown']
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// CREATURE VARIANTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * D&D 5e SRD creature variants.
 * @deprecated Lyrian templates carry no variant layer (P11.1). Kept at P12.4:
 * expandCreatureTemplate / listAllTemplates variant layer.
 */
export const CREATURE_VARIANTS: Record<string, Record<string, CreatureVariant>> = {
    goblin: {
        warrior: {
            nameSuffix: ' Warrior',
            hpModifier: 3,
            acModifier: 0,
            equipment: ['scimitar', 'shield']
        },
        archer: {
            nameSuffix: ' Archer',
            hpModifier: 0,
            acModifier: -2, // No shield
            defaultAttack: {
                name: 'Shortbow',
                damage: '1d6+2',
                damageType: 'piercing',
                toHit: 4
            },
            equipment: ['shortbow']
        },
        boss: {
            namePrefix: 'Goblin ',
            nameSuffix: ' Boss',
            hpModifier: 15,
            acModifier: 2,
            statModifiers: { str: 2, con: 2, cha: 4 },
            equipment: ['scimitar', 'shield']
        },
        shaman: {
            nameSuffix: ' Shaman',
            hpModifier: 5,
            acModifier: -3, // No armor
            statModifiers: { wis: 4, cha: 2 },
            equipment: ['quarterstaff']
        }
    },

    skeleton: {
        warrior: {
            nameSuffix: ' Warrior',
            hpModifier: 5,
            acModifier: 2,
            equipment: ['shortsword', 'shield']
        },
        archer: {
            nameSuffix: ' Archer',
            hpModifier: 0,
            defaultAttack: {
                name: 'Shortbow',
                damage: '1d6+2',
                damageType: 'piercing',
                toHit: 4
            },
            equipment: ['shortbow']
        },
        mage: {
            nameSuffix: ' Mage',
            hpModifier: 10,
            statModifiers: { int: 6, wis: 4 }
        }
    },

    orc: {
        warrior: {
            nameSuffix: ' Warrior',
            hpModifier: 5,
            equipment: ['greataxe']
        },
        berserker: {
            nameSuffix: ' Berserker',
            hpModifier: 10,
            acModifier: -2,
            statModifiers: { str: 2, con: 2 },
            equipment: ['greataxe']
        },
        warleader: {
            namePrefix: 'Orc ',
            nameSuffix: ' War Chief',
            hpModifier: 30,
            acModifier: 3,
            statModifiers: { str: 4, con: 4, cha: 4 },
            equipment: ['greataxe', 'chainmail']
        }
    },

    bandit: {
        thug: {
            nameSuffix: ' Thug',
            hpModifier: 10,
            statModifiers: { str: 2 },
            equipment: ['mace']
        },
        archer: {
            nameSuffix: ' Archer',
            hpModifier: 0,
            defaultAttack: {
                name: 'Light Crossbow',
                damage: '1d8+1',
                damageType: 'piercing',
                toHit: 3
            },
            equipment: ['light_crossbow']
        }
    },

    hobgoblin: {
        warrior: {
            nameSuffix: ' Warrior',
            hpModifier: 5,
            equipment: ['longsword', 'shield', 'chainmail']
        },
        captain: {
            namePrefix: 'Hobgoblin ',
            nameSuffix: ' Captain',
            hpModifier: 30,
            acModifier: 2,
            statModifiers: { str: 2, con: 2, cha: 4 },
            equipment: ['longsword', 'shield', 'chainmail']
        },
        archer: {
            nameSuffix: ' Archer',
            hpModifier: 0,
            acModifier: -4,
            defaultAttack: {
                name: 'Longbow',
                damage: '1d8+1',
                damageType: 'piercing',
                toHit: 3
            },
            equipment: ['longbow']
        }
    },

    zombie: {
        fast: {
            namePrefix: 'Fast ',
            hpModifier: -5,
            statModifiers: { dex: 6 }
        },
        brute: {
            nameSuffix: ' Brute',
            hpModifier: 15,
            acModifier: 2,
            statModifiers: { str: 4, con: 4 }
        }
    },

    wolf: {
        alpha: {
            namePrefix: 'Alpha ',
            hpModifier: 10,
            acModifier: 1,
            statModifiers: { str: 2, con: 2, cha: 4 }
        },
        dire: {
            namePrefix: 'Dire ',
            hpModifier: 26,
            acModifier: 1,
            statModifiers: { str: 5, con: 3 }
        }
    }
};

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Get a raw creature preset by name
 * @deprecated Superseded by getLyrianEnemyPreset (P11.1). Kept at P12.4:
 * expandCreatureTemplate base lookup.
 */
export function getCreaturePreset(name: string): CreaturePreset | null {
    const normalized = name.toLowerCase().replace(/[\s-]/g, '_');
    return CREATURE_PRESETS[normalized] || null;
}

/**
 * Parse a creature template string like "goblin:archer" or just "goblin"
 * @deprecated Superseded by the Lyrian template API (P11.1). Kept at P12.4:
 * expandCreatureTemplate template parsing.
 */
export function parseCreatureTemplate(template: string): { base: string; variant?: string } {
    const [base, variant] = template.toLowerCase().split(':');
    return { base: base.replace(/[\s-]/g, '_'), variant };
}

/**
 * Expand a creature template into a full preset with variant applied
 * @deprecated Superseded by generateLyrianEnemy (P11.1). Kept at P12.4:
 * combat-manage.ts + spawn-manage.ts 5e spawn paths.
 */
export function expandCreatureTemplate(template: string, nameOverride?: string): CreaturePreset | null {
    const { base, variant } = parseCreatureTemplate(template);
    const basePreset = getCreaturePreset(base);

    if (!basePreset) {
        return null;
    }

    // No variant - return base
    if (!variant) {
        if (nameOverride) {
            return { ...basePreset, name: nameOverride };
        }
        return { ...basePreset };
    }

    // Find variant
    const variantDef = CREATURE_VARIANTS[base]?.[variant];
    if (!variantDef) {
        // Variant not found, return base with warning in name
        console.warn(`Unknown variant "${variant}" for "${base}", using base preset`);
        if (nameOverride) {
            return { ...basePreset, name: nameOverride };
        }
        return { ...basePreset };
    }

    // Apply variant modifications
    const expanded: CreaturePreset = {
        ...basePreset,
        name: nameOverride || `${variantDef.namePrefix || ''}${basePreset.name}${variantDef.nameSuffix || ''}`,
        hp: basePreset.hp + (variantDef.hpModifier || 0),
        maxHp: basePreset.maxHp + (variantDef.hpModifier || 0),
        ac: basePreset.ac + (variantDef.acModifier || 0),
    };

    // Apply stat modifiers
    if (variantDef.statModifiers) {
        expanded.stats = {
            str: basePreset.stats.str + (variantDef.statModifiers.str || 0),
            dex: basePreset.stats.dex + (variantDef.statModifiers.dex || 0),
            con: basePreset.stats.con + (variantDef.statModifiers.con || 0),
            int: basePreset.stats.int + (variantDef.statModifiers.int || 0),
            wis: basePreset.stats.wis + (variantDef.statModifiers.wis || 0),
            cha: basePreset.stats.cha + (variantDef.statModifiers.cha || 0),
        };
    }

    // Override default attack if specified
    if (variantDef.defaultAttack) {
        expanded.defaultAttack = variantDef.defaultAttack;
    }

    return expanded;
}

/**
 * List all available creature presets
 * @deprecated Superseded by listLyrianEnemyPresets (P11.1). Kept at P12.4:
 * spawn-manage.ts list_presets.
 */
export function listCreaturePresets(): string[] {
    return Object.keys(CREATURE_PRESETS);
}

/**
 * Get all available templates (base and variants) as strings
 * @deprecated Superseded by searchLyrianEnemyPresets (P11.1). Kept at P12.4:
 * combat-manage.ts quick-spawn template list.
 */
export function listAllTemplates(): string[] {
    const templates: string[] = [];

    for (const base of Object.keys(CREATURE_PRESETS)) {
        templates.push(base);
        const variants = CREATURE_VARIANTS[base];
        if (variants) {
            for (const variant of Object.keys(variants)) {
                templates.push(`${base}:${variant}`);
            }
        }
    }

    return templates;
}

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 — ENEMY TEMPLATES & DANGER LEVELS (P11.1)
// ═══════════════════════════════════════════════════════════════════════════
//
// Canon (rulebook-0.13.3.md):
//   - §Enemies L1616-1618: "Enemies are listed with a danger level... F:
//     800-2000 E: 2000-3000 D: 3000-4000 C: 4000-5000" (party Spirit Core).
//   - §Making Enemies L1620-1660: 1 player ≈ 1 heroic ≈ 4 grunts; boss ≈ 4
//     players. Grunt main-stat total ~13-14, "only 2 AP and 1 RP" (L1636),
//     dies instantly at 0 HP (L712). Heroic ~18-19, "same AP and RP as PC's"
//     (L1650) → 4 AP / 2 + Agility RP, Downed rules apply. Boss ~22-24,
//     fights at an AP/RP disadvantage → bonus AP/RP via abilities (L1658).
//   - SC scaling (L1634/L1646/L1656): "+1 stat total for roughly every 800
//     exp on the players" above the baseline party. Baseline = SC 1000 (the
//     Fort Caen newbie party; module conversion notes L521).
//   - Fort Caen module blocks: docs/fort-caen/fort-caen-bootstrap.json
//     `bestiary`, kept VERBATIM (module conversion notes L520-523: printed
//     two-value Dodge/Guard notation, "Fooker's" ability names, and the
//     Tactician's printed Guard 7/14 are all preserved as printed).
//
// The legacy 5e section above survives the P12.4 strip (only
// listCreatureVariants was removed) so spawn-manage.ts / combat-manage.ts /
// combat-handlers.ts and their tests keep compiling until the 5e surfaces
// migrate.
// ═══════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// Danger levels (RB L1616-1618)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lyrian enemy danger level — an approximate difficulty indicator for how
 * strong the party should be Spirit Core wise (RB L1616-1618).
 */
export type LyrianDangerLevel = 'F' | 'E' | 'D' | 'C';

/**
 * Canonical party Spirit Core ranges per danger level (RB L1618:
 * "F: 800-2000 E: 2000-3000 D: 3000-4000 C: 4000-5000"). Band minimums are
 * inclusive; the next band starts where the previous ends.
 */
export const LYRIAN_DANGER_LEVEL_SC_RANGES: Record<LyrianDangerLevel, { min: number; max: number }> = {
    F: { min: 800, max: 2000 },
    E: { min: 2000, max: 3000 },
    D: { min: 3000, max: 4000 },
    C: { min: 4000, max: 5000 },
};

/**
 * Baseline party Spirit Core. The Fort Caen newbie module starts parties at
 * 1000 class EXP (module conversion notes, 00-module L521: "newbie parties
 * start at 1000 class EXP"), and the SC-scaling rule is relative to that
 * baseline (RB L1634: "+1 for roughly every 800 exp on the players").
 */
export const LYRIAN_BASELINE_PARTY_SPIRIT_CORE = 1000;

/** Rulebook SC-scaling step: +1 main-stat total per ~800 party SC. */
export const LYRIAN_SPIRIT_CORE_PER_STAT_POINT = 800;

/**
 * Resolve the danger level a party Spirit Core falls into (band minimum
 * inclusive; everything ≥ 4000 is C, everything < 2000 is F).
 */
export function lyrianDangerLevelForSpiritCore(partySpiritCore: number): LyrianDangerLevel {
    if (partySpiritCore < LYRIAN_DANGER_LEVEL_SC_RANGES.E.min) return 'F';
    if (partySpiritCore < LYRIAN_DANGER_LEVEL_SC_RANGES.D.min) return 'E';
    if (partySpiritCore < LYRIAN_DANGER_LEVEL_SC_RANGES.C.min) return 'D';
    return 'C';
}

// ─────────────────────────────────────────────────────────────────────────────
// Unit tiers (RB L1624-1660, L704-712)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lyrian enemy unit tier. Enemy-side subset of the engine's LyrianUnitTier
 * (derived-stats.ts adds 'pc'); 'grunt' | 'heroic' | 'boss' per RB L498.
 * Consumers importing both types alias one of them.
 */
export type LyrianUnitTier = 'grunt' | 'heroic' | 'boss';

/**
 * Canonical stat budget & action economy per unit tier.
 *
 * - grunt:  main-stat total ~13-14 (RB L1634); "only 2 AP and 1 RP"
 *   (L1636); "grunts always instantly die if they are reduced to 0" (L712).
 * - heroic: ~18-19 (RB L1646); "same AP and RP as PC's" (L1650) → 4 AP /
 *   2 + Agility RP (derived-stats.ts); Downed rules apply (RB L712).
 * - boss:   ~22-24 (RB L1656); base economy matches heroic, and bosses
 *   "should have abilities that let them do more for less AP or give them
 *   additional AP and RP to work with" (RB L1658) → supportsBonusApRp.
 *
 * `baseMainStatTotal` is the band floor — the deterministic baseline the
 * SC-scaling generator starts from.
 */
export interface LyrianUnitTierBudget {
    mainStatTotalMin: number;
    mainStatTotalMax: number;
    baseMainStatTotal: number;
    maxAp: number;
    maxRpBase: number;
    /** Heroic/boss RP = maxRpBase + Agility; grunts are flat 1. */
    rpScalesWithAgility: boolean;
    diesInstantlyAtZeroHp: boolean;
    downedRulesApply: boolean;
    /** Bosses gain extra AP/RP through abilities (RB L1658). */
    supportsBonusApRp?: boolean;
}

export const LYRIAN_UNIT_TIER_BUDGETS: Record<LyrianUnitTier, LyrianUnitTierBudget> = {
    grunt: {
        mainStatTotalMin: 13,
        mainStatTotalMax: 14,
        baseMainStatTotal: 13,
        maxAp: 2,
        maxRpBase: 1,
        rpScalesWithAgility: false,
        diesInstantlyAtZeroHp: true,
        downedRulesApply: false,
    },
    heroic: {
        mainStatTotalMin: 18,
        mainStatTotalMax: 19,
        baseMainStatTotal: 18,
        maxAp: 4,
        maxRpBase: 2,
        rpScalesWithAgility: true,
        diesInstantlyAtZeroHp: false,
        downedRulesApply: true,
    },
    boss: {
        mainStatTotalMin: 22,
        mainStatTotalMax: 24,
        baseMainStatTotal: 22,
        maxAp: 4,
        maxRpBase: 2,
        rpScalesWithAgility: true,
        diesInstantlyAtZeroHp: false,
        downedRulesApply: true,
        supportsBonusApRp: true,
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Enemy templates
// ─────────────────────────────────────────────────────────────────────────────

export type LyrianEnemyCategory =
    | 'hobgoblin' | 'bandit' | 'beast' | 'mount' | 'fiend' | 'armatae'
    // A Grave Mistake module: the undead horde, the gargoyle, and the
    // human-form grunts/elites (Brute, Necromancer).
    | 'undead' | 'elemental' | 'humanoid';

/** One printed enemy ability (bootstrap-JSON shape, verbatim). */
export interface LyrianEnemyAbility {
    name: string;
    cost: string | null;
    keywords: string[];
    description: string;
}

/**
 * Verbatim printed stat block from a module (Fort Caen bestiary): HP/AP/RP/
 * Mana, the two-value Dodge/Guard notation (base / reaction value, module
 * conversion notes L522), and printed attack lines.
 */
export interface LyrianPrintedStatBlock {
    hp: number;
    ap: number;
    rp: number;
    mana: number;
    initiative: string;
    /** "8 / 21" — base Evasion (7 + Agility) / Dodge-reaction Evasion. */
    dodge: string;
    /** "2 / 4" — base Guard / Block-reaction Guard. */
    guard: string;
    lightAttack: string;
    heavyAttack: string;
    heavyCrossbow?: string;
}

/**
 * A Lyrian enemy template. Fort Caen entries mirror the bootstrap bestiary
 * verbatim (stats, sub stats, equipment, abilities, tactics, keyword refs);
 * staples anchor to catalog Mount/weapon stats or the tier bands and are
 * scaled by `generateLyrianEnemy`.
 */
export interface LyrianEnemyPreset {
    id: string;
    name: string;
    /** Bootstrap JSON id when the template mirrors a module entry. */
    sourceId?: string;
    category: LyrianEnemyCategory;
    unitTier: LyrianUnitTier;
    dangerLevel: LyrianDangerLevel;
    summary: string;
    /** Archetype main-stat weights — also the generator's distribution basis. */
    mainStats: Record<LyrianMainStat, number>;
    subStats: Record<LyrianSubStat, number>;
    speed?: number;
    size?: 'tiny' | 'small' | 'medium' | 'large' | 'huge' | 'gargantuan';
    equipment: string[];
    abilities: LyrianEnemyAbility[];
    tactics: string;
    skills?: Record<string, string>;
    /** Catalog keyword cross-refs (bootstrap `lyrian_keyword_refs`). */
    lyrianKeywordRefs?: string[];
    /** Verbatim printed module block (Fort Caen bestiary entries). */
    printed?: LyrianPrintedStatBlock;
    /** Climax encounter shape (Hooge Farker's reinforcement waves). */
    encounter?: {
        roster: string[];
        reinforcementsPerRound: string;
        reinforcementMax: number;
    };
}

/**
 * Canonical Lyrian enemy roster (P11.1).
 *
 * Fort Caen module (verbatim from fort-caen-bootstrap.json `bestiary`; the
 * whole module runs at party SC 1000 → danger level F):
 *   - hobgoblin_fighter (Grunt), hobgoblin_tactician (Elite → heroic),
 *     hooge_farker (Boss, with printed reinforcement roster).
 *
 * Skywrecked Heist module (verbatim from skywrecked-heist-bootstrap.json
 * `bestiary`; mid-to-high module — engine anchor party SC 5000 → danger C,
 * and Slarix's printed boss total 27 = boss floor 22 + 5 SC-scaling steps):
 *   - captain_slarix (Boss), first_mate_glup / flintbun_quickpaw /
 *     skree_cloud_eye (Elite → heroic), nia_gravebell / ogaru_gentle_gloom
 *     (Grunt). Inserted AFTER the bandit staples so the 'bandit' archetype
 *     still resolves to bandit_grunt.
 *
 * The Web Of Lies module (verbatim from the-web-of-lies-bootstrap.json
 * `bestiary`; beginner-level one-shot — engine anchor party SC 1000 →
 * danger F; the module prints per-monster danger levels F/E/C which ride
 * on the presets as printed):
 *   - gigas_arachnidia / armored_spider / astral_spider / hunter_spider
 *     (spiders; the Giant Spider takes the printed species name because
 *     the 5e-anchored giant_spider staple owns that key), rogue /
 *     assassin / animal_summoner (humanoid generics), arachnera (Boss).
 *     Inserted AFTER the beast staples so the 'beast' archetype still
 *     resolves to dire_wolf.
 *
 * A Grave Mistake module (verbatim from a-grave-mistake-bootstrap.json
 * `bestiary`; printed danger levels F/F+/E/D+ map to the engine F/E/D bands —
 * LyrianDangerLevel has no "+" suffixes):
 *   - brute (Grunt Humanoid), skeleton/zombie/ghoul/wight (Grunt Undead),
 *     gargoyle (Heroic Elemental), necromancer (Elite → heroic),
 *     skeletal_monstrosity/wraith (Heroic Undead).
 *
 * Staples span tiers and danger ranks; catalog-anchored stats note their
 * Mount item source. Insertion order matters: archetypes resolve to the
 * first roster member of their category, and `listLyrianEnemyPresets`
 * returns roster order.
 */
export const LYRIAN_ENEMY_PRESETS: Record<string, LyrianEnemyPreset> = {
    // ─────────────────────────────────────────────────────────────────────────
    // FORT CAEN MODULE — docs/fort-caen/fort-caen-bootstrap.json `bestiary`
    // ─────────────────────────────────────────────────────────────────────────
    hobgoblin_fighter: {
        id: 'hobgoblin_fighter',
        name: 'Hobgoblin Fighter',
        sourceId: 'hobgoblin-fighter',
        category: 'hobgoblin',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Feral hobgoblin raider; attacks the closest target and uses Dodge at the first possible opportunity. Rust-colored skin, bloodshot red eyes; crude speech; consumes the flesh of its victims.',
        mainStats: { power: 5, focus: 2, agility: 1, toughness: 2 },
        subStats: { fitness: 4, cunning: 1, reason: 0, awareness: 2, presence: 1 },
        equipment: ['Heavy bludgeoning weapon'],
        abilities: [
            {
                name: 'Regeneration',
                cost: '1 AP, 1 Mana',
                keywords: ['Range: Self'],
                description: 'You may heal yourself for 15+Toughness (17) HP.',
            },
            {
                name: 'Gobbo Throw Rock',
                cost: '1 AP',
                keywords: ['Sure Hit', 'Range: 30ft'],
                description: 'Deals 2 true damage to the target.',
            },
        ],
        tactics: 'Attack the closest target. Use only Dodge, at the first possible opportunity.',
        lyrianKeywordRefs: ['sure-hit'],
        printed: {
            hp: 25,
            ap: 2,
            rp: 1,
            mana: 1,
            initiative: '+1',
            dodge: '8 / 21',
            guard: '2 / 4',
            lightAttack: '+2 to hit, 2d4+5 damage',
            heavyAttack: '+2 to hit, 4d6+10 damage',
        },
    },

    hobgoblin_tactician: {
        id: 'hobgoblin_tactician',
        name: 'Hobgoblin Tactician',
        sourceId: 'hobgoblin-tactician',
        category: 'hobgoblin',
        // Module prints "Elite"; the engine tier is heroic (RB L498).
        unitTier: 'heroic',
        dangerLevel: 'F',
        summary: 'Elite hobgoblin, cunning and coordinated — a stark contrast to the other attackers. Somehow trained in a unique way; something or someone has sharpened the hobgoblins\' instincts.',
        mainStats: { power: 7, focus: 5, agility: 3, toughness: 5 },
        subStats: { fitness: 6, cunning: 1, reason: 1, awareness: 3, presence: 1 },
        equipment: ['Heavy sword'],
        skills: { intimidation: '+6' },
        abilities: [
            {
                name: 'Hardened Skin Mutation',
                cost: null,
                keywords: [],
                description: '+2 Guard.',
            },
            {
                name: 'Regeneration',
                cost: '1 AP, 1 Mana',
                keywords: ['Range: Self'],
                description: 'You may heal yourself for 15+Toughness (20) HP.',
            },
            {
                name: 'Stratagem: Lightning',
                cost: '-',
                keywords: ['Stratagem', 'Encounter Start Ability', 'Range: All allies in sight, including yourself'],
                description: 'All allied units (including yourself) gain +1 to initiative and may immediately move up to their speed.',
            },
        ],
        tactics: 'Immediately use Stratagem: Lightning. Attack the target of most opportunity (usually a healer or ranged character) and vary attacks. Best defense: Dodge for heavy attack damage, Guard for light attack damage.',
        lyrianKeywordRefs: ['stratagem-lightning'],
        // Printed Guard 7 / 14 kept as printed (conversion notes L523: the
        // rulebook Block formula gives 10; 14 only reconciles with the
        // Hardened Skin Mutation's +2 Guard doubling — do not "fix").
        printed: {
            hp: 70,
            ap: 4,
            rp: 5,
            mana: 3,
            initiative: '3',
            dodge: '10 / 23',
            guard: '7 / 14',
            lightAttack: '+5 to hit, 2d4+7 damage',
            heavyAttack: '+5 to hit, 4d6+14 damage',
        },
    },

    hooge_farker: {
        id: 'hooge_farker',
        name: 'Hooge Farker',
        sourceId: 'hooge-farker-boss',
        category: 'hobgoblin',
        unitTier: 'boss',
        dangerLevel: 'F',
        summary: 'The Elusive Bandit. Human bandit commanding a hobgoblin crew completely; lounges on a makeshift throne of caravan parts draped in stolen textiles. Climax boss of Scene 5.',
        mainStats: { power: 5, focus: 4, agility: 6, toughness: 4 },
        subStats: { fitness: 2, cunning: 6, reason: 3, awareness: 3, presence: 6 },
        equipment: ['Light armor', '2x Shortsword', '4x Throwing Dagger', 'Heavy Crossbow'],
        abilities: [
            {
                // Module prints "Fooker's" (conversion notes L520 — kept).
                name: "Fooker's Alacrity",
                cost: null,
                keywords: [],
                description: 'Hooge moves first if he ties in initiative.',
            },
            {
                name: "Fooker's Confidence",
                cost: null,
                keywords: [],
                description: 'Hooge cannot flee from combat.',
            },
            {
                name: 'Stratagem: Lightning',
                cost: '-',
                keywords: ['Stratagem', 'Encounter Start Ability', 'Range: All allies in sight, including yourself'],
                description: 'All allied units (including yourself) gain +1 to initiative and may immediately move up to their speed.',
            },
            {
                name: 'Die for me',
                cost: '0 RP',
                keywords: ['Range: Self'],
                description: "Whenever you are targeted by an attack, you may switch the target of the attack to an ally within 5ft of you, as long as the chosen ally isn't already targeted by the attack.",
            },
            {
                name: 'Stab & Run',
                cost: '2 AP, 1 Mana',
                keywords: ['Range: Melee Weapon Range'],
                description: 'You may make a Light attack against the target. Afterwards, you may Sidestep up to twice your movement (Move without provoking attacks of opportunity).',
            },
            {
                name: 'Isolated Strike',
                cost: '1 AP',
                keywords: ['Full-Pierce', 'Sure Hit', 'Range: Melee Weapon Range'],
                description: 'You may make a Light attack against the target. If the target has 0 RP or if they have 2 or more hobgoblins within 5ft of them, this attack gains Full-Pierce and Sure Hit.',
            },
        ],
        tactics: 'Start with atmosphere and a taunt. Act early (initiative +6). Attack swiftly via Stratagem: Lightning and rock-throwing chip damage; engage with caution (throw daggers, size up the party); use Die for me to redirect strong attacks onto goblins; Stab & Run to reposition with goblins between him and the party; Isolated Strike on low-RP or surrounded targets. Goblins swarm and aid Hooge. Reinforcements: 1-2 goblin fighters per round up to a maximum of 6 if the party is winning or Hooge takes high damage.',
        lyrianKeywordRefs: ['full-pierce', 'sure-hit', 'sidestep', 'isolated'],
        encounter: {
            roster: ['hooge-farker x1', 'hobgoblin-fighter x5', '(Reserve) 2-6 hobgoblin-fighter'],
            reinforcementsPerRound: '1-2',
            reinforcementMax: 6,
        },
        printed: {
            hp: 100,
            ap: 4,
            rp: 8,
            mana: 3,
            initiative: '+6',
            dodge: '13 / 26',
            guard: '5 / 12',
            lightAttack: '+4 to hit, 2d4+5 damage',
            heavyAttack: '+4 to hit, 4d6+10 damage',
            heavyCrossbow: '120 ft range, ignores 2 points of armor if within 30 ft.',
        },
    },

    // ─────────────────────────────────────────────────────────────────────────
    // A GRAVE MISTAKE MODULE — docs/a-grave-mistake/a-grave-mistake-bootstrap.json `bestiary`
    // ─────────────────────────────────────────────────────────────────────────
    brute: {
        id: 'brute',
        name: 'Brute',
        sourceId: 'brute',
        category: 'humanoid',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Brutes are combatants that specialize in melee combat. They exist in every race and civilization and can use a wide variety of weapons and armor. The stat block assumes light armor and a heavy melee weapon.',
        mainStats: { power: 4, focus: 3, agility: 2, toughness: 3 },
        subStats: { fitness: 4, cunning: 1, reason: 1, awareness: 2, presence: 1 },
        equipment: ['Heavy melee weapon', 'Light armor'],
        abilities: [
            {
                name: 'Charge',
                cost: '2 AP',
                keywords: ['Range: self'],
                description: 'You may spend 2 or 4 AP on this ability and move as though you had spent that AP on movement. After you finish moving, you may spend half of the AP you used on this ability on light or heavy melee attacks.',
            },
            {
                name: 'Slam',
                cost: '1 AP',
                keywords: ['Range: Melee Weapon Range'],
                description: 'You make a Light attack against the target. On damage, the target is moved 5ft away from you if the target is no more than twice your size.',
            },
        ],
        tactics: 'Brutes engage the frontline in combat and hit the most vulnerable target there. If they can\'t make a Heavy attack, they will use Slam if possible. If they have to get in range first, they will use Charge to do so.',
        skills: { athletics: '+9' },
        lyrianKeywordRefs: [],
        printed: {
            hp: 30,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+1',
            dodge: '7 / 20',
            guard: '4 / 10',
            lightAttack: '+3 to hit, 2d4+4 damage',
            heavyAttack: '+3 to hit, 5d6+8 damage',
        },
    },

    skeleton: {
        id: 'skeleton',
        name: 'Skeleton',
        sourceId: 'skeleton',
        category: 'undead',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Skeletons are the bones of people long dead that have been reanimated, usually through necromancy but rarely through astra corruption. They are mindless undead, swinging a weapon - oftentimes a bone of themselves - at the closest living creature they see.',
        mainStats: { power: 3, focus: 3, agility: 1, toughness: 2 },
        subStats: { fitness: 1, cunning: 1, reason: 1, awareness: 1, presence: 1 },
        equipment: ['Weapon (oftentimes a bone of themselves)'],
        abilities: [
            {
                name: 'Bludgeoning Weakness',
                cost: null,
                keywords: [],
                description: 'You take double damage from bludgeoning weapons.',
            },
            {
                name: 'Mindless',
                cost: null,
                keywords: [],
                description: 'You are immune to all mind-affecting effects.',
            },
            {
                name: 'Resurrection',
                cost: null,
                keywords: [],
                description: 'When you reach 0 HP, you are revived with 1 HP at the start of your next turn. Any damage dealt to you while you have 0 HP disables this ability.',
            },
        ],
        tactics: 'The skeleton attacks the nearest target. A very weak monster, especially against bludgeoning attacks; a large group is needed to challenge adventurers.',
        lyrianKeywordRefs: [],
        printed: {
            hp: 25,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+1',
            dodge: '8 / 21',
            guard: '2 / 4',
            lightAttack: '+3 to hit, 2d4+3 damage',
            heavyAttack: '+3 to hit, 4d6+6 damage',
        },
    },

    zombie: {
        id: 'zombie',
        name: 'Zombie',
        sourceId: 'zombie',
        category: 'undead',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Mindless corpses resurrected through necromancy or astra corruption. Slow, but relatively tanky for a grunt enemy; weak to holy damage.',
        mainStats: { power: 5, focus: 3, agility: 2, toughness: 6 },
        subStats: { fitness: 2, cunning: 1, reason: 1, awareness: 1, presence: 1 },
        speed: 15,
        equipment: [],
        abilities: [
            {
                name: 'Holy Weakness',
                cost: null,
                keywords: [],
                description: 'You take double damage from Holy damage.',
            },
            {
                name: 'Mindless',
                cost: null,
                keywords: [],
                description: 'You are immune to all mind-affecting effects.',
            },
            {
                name: 'Grab',
                cost: '1 AP',
                keywords: ['Root', 'Range: 5ft.'],
                description: 'You make a Light attack against the target. On damage, you and the target are both Rooted. The target may spend 1 AP to break free, after which the target and you are both no longer rooted. If the target is grabbed by multiple enemies through this ability, spending the 1 AP will free it from all grabs.',
            },
        ],
        tactics: 'Zombies move towards the near enemy. If the target is not already grabbed (by any zombie) and they can make a Heavy attack, they make a Heavy attack. Otherwise if they are not already grabbing an enemy, they will do so.',
        lyrianKeywordRefs: ['root'],
        printed: {
            hp: 40,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+2',
            dodge: '9 / 22',
            guard: '6 / 12',
            lightAttack: '+3 to hit, 2d4+5 damage',
            heavyAttack: '+3 to hit, 4d6+10 damage',
        },
    },

    ghoul: {
        id: 'ghoul',
        name: 'Ghoul',
        sourceId: 'ghoul',
        category: 'undead',
        unitTier: 'grunt',
        // Module prints Danger Level F+; the engine enum has no "+" suffixes.
        dangerLevel: 'F',
        summary: 'Ghouls are undead that are perpetually hungry. They feed on the corpses of dead creatures, preferably humanoids. A lot more powerful in a place with corpses ready to be devoured (they can even devour other ghouls).',
        mainStats: { power: 4, focus: 3, agility: 4, toughness: 3 },
        subStats: { fitness: 4, cunning: 4, reason: 1, awareness: 4, presence: 1 },
        equipment: [],
        abilities: [
            {
                name: 'Holy Vulnerability',
                cost: null,
                keywords: [],
                description: 'Holy damage dealt to you is treated as Full Pierce damage.',
            },
            {
                name: 'Revel in Death',
                cost: null,
                keywords: [],
                description: 'If there\'s a corpse within 5ft of you at the start of your turn, you heal for half your maximum HP and gain a +4 bonus to accuracy checks.',
            },
            {
                name: 'Ghoul Bite',
                cost: '2 AP',
                keywords: ['Range: 5ft.'],
                description: 'You attempt to bite a target creature making a Heavy attack against them. You heal for the damage this attack deals.',
            },
            {
                name: 'Devour Corpse',
                cost: '1 MP, 0 AP',
                keywords: ['Range: 5ft.'],
                description: 'You eat a nearby corpse, instantly devouring it and removing it from the field. You gain +2 AP and your maximum AP is increased by 2 until the end of the encounter.',
            },
        ],
        tactics: 'If a ghoul can eat a corpse with Devour Corpse, it will always do so (it may even move to the corpse safely). In combat it uses Ghoul Bite when missing HP; otherwise it attacks normally.',
        skills: { perception: '+9', stealth: '+7' },
        lyrianKeywordRefs: ['full-pierce'],
        printed: {
            hp: 25,
            ap: 2,
            rp: 1,
            mana: 1,
            initiative: '+4',
            dodge: '11 / 24',
            guard: '3 / 6',
            lightAttack: '+3 to hit, 2d4+4 damage',
            heavyAttack: '+3 to hit, 4d6+8 damage',
        },
    },

    wight: {
        id: 'wight',
        name: 'Wight',
        sourceId: 'wight',
        category: 'undead',
        unitTier: 'grunt',
        // Module prints Danger Level F+; the engine enum has no "+" suffixes.
        dangerLevel: 'F',
        summary: 'When a creature is slain by a Wraith, there\'s a high chance a Wight will be born from its corpse. Wights are automatically subservient to the Wraith that killed them and must stay within a mile radius of it or disappear entirely. Very strong against physical attackers.',
        mainStats: { power: 3, focus: 3, agility: 3, toughness: 2 },
        subStats: { fitness: 1, cunning: 3, reason: 3, awareness: 3, presence: 2 },
        equipment: [],
        abilities: [
            {
                name: 'Incorporeal',
                cost: null,
                keywords: [],
                description: 'You do not spend your RP when reacting against a physical attack made with a non-magical weapon. A weapon that is enchanted counts as magical.',
            },
            {
                name: 'Phase through',
                cost: null,
                keywords: [],
                description: 'You may move through solid objects and enemies with no penalty.',
            },
            {
                name: 'Draining Touch',
                cost: '1 AP',
                keywords: ['Full Pierce', 'Range: Melee'],
                description: 'You touch the target and attempt to steal its strength, making a Light attack against the target. On damage, you gain a bonus to your Power for your next attack this turn equal to the target\'s Power. The target\'s Power becomes 0 until after its next attack.',
            },
            {
                name: 'Spectral Touch',
                cost: '2 AP',
                keywords: ['Full Pierce', 'Rapid', 'Range: Melee'],
                description: 'You attempt to attack the soul of the target with a touch, making a Heavy attack against the target.',
            },
        ],
        tactics: 'The wight attacks the closest target; Spectral Touch or Draining Touch + a light attack are both valid. It may spend its RP immediately (opening it to physical attackers) or save it to always react against them.',
        lyrianKeywordRefs: ['full-pierce', 'rapid'],
        printed: {
            hp: 20,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+3',
            dodge: '10 / 23',
            guard: '2 / 4',
            lightAttack: '+3 to hit, 2d4+3 damage',
            heavyAttack: '+3 to hit, 4d6+6 damage',
        },
    },

    gargoyle: {
        id: 'gargoyle',
        name: 'Gargoyle',
        sourceId: 'gargoyle',
        category: 'elemental',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'Gargoyles are usually tied to an abandoned place made out of stone where they will lie dormant in their stone form until people approach. When living creatures get close enough, they will reveal themselves and attack them. Medium-sized stone-skinned creatures with a pair of small wings.',
        mainStats: { power: 5, focus: 5, agility: 2, toughness: 5 },
        subStats: { fitness: 3, cunning: 5, reason: 1, awareness: 4, presence: 2 },
        size: 'medium',
        equipment: [],
        abilities: [
            {
                name: 'Stone Skin',
                cost: null,
                keywords: [],
                description: 'You gain +2 guard, but lose 2 agility. (Already added to stats)',
            },
            {
                name: 'Limited Flight',
                cost: null,
                keywords: [],
                description: 'You may fly during your movement at your normal speed, but if you are still airborne at the end of your turn, you fall to the ground taking fall damage as normal.',
            },
            {
                name: 'Stone Form',
                cost: '1 RP',
                keywords: ['Range: Self'],
                description: 'You turn yourself to hardened stone, gaining a +10 guard bonus but becoming unable to take any actions. All attacks made against you automatically hit, but cannot crit. You may cancel this effect at the start of your turn. If used while flying, you drop down to the ground without taking falling damage. Any creature within 5ft of where you land may spend 1 RP or else they take Heavy damage.',
            },
        ],
        tactics: 'Start the fight by flying over the largest group of enemies and using Stone Form; then fight normally with light and heavy attacks unless Stone Form can be reused without provoking. Half Pierce attacks completely counter Stone Form (the gargoyle can\'t react at all while in it).',
        skills: { stealth: '+10', perception: '+9' },
        lyrianKeywordRefs: [],
        printed: {
            hp: 69,
            ap: 4,
            rp: 4,
            mana: 0,
            initiative: '+2',
            dodge: '9 / 22',
            guard: '7 / 18',
            lightAttack: '+5 to hit, 2d4+5 damage',
            heavyAttack: '+5 to hit, 4d6+10 damage',
        },
    },

    necromancer: {
        id: 'necromancer',
        name: 'Necromancer',
        sourceId: 'necromancer',
        category: 'humanoid',
        // Module prints "Elite Humanoid"; the engine tier is heroic (RB L498).
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'A dark and enigmatic spellcaster wielding the power of death and decay — summoning, controlling, and communing with the dead. Necromancers in the Cult of Heira are Necromasters that serve the great darkness of Heira. A group controller: the real threats come from their undead, but the players must focus on the necromancer to stop them.',
        mainStats: { power: 5, focus: 7, agility: 4, toughness: 4 },
        subStats: { fitness: 2, cunning: 4, reason: 7, awareness: 5, presence: 4 },
        equipment: ['Assortment of weapons (conduits for dark magic)'],
        abilities: [
            {
                name: 'Death Defy',
                cost: null,
                keywords: [],
                description: 'The first time you drop to 0 hit points, you drop to 1 hit point instead. After using this ability you cannot do so again until you take a rest.',
            },
            {
                name: 'Grim Reaper',
                cost: null,
                keywords: [],
                description: 'You deal from your choice of Arcane, Dark, and Astra damage or push them up to 5 ft away. On a killing blow, they are immediately raised as Grunt Undead of your choice. You may spend 2 MP to instead summon a Skeletal Champion.',
            },
            {
                name: 'After Life',
                cost: null,
                keywords: [],
                description: 'You can speak with the souls of the recently departed. And you can reroll any skill check related to the dead once and choose the higher roll.',
            },
            {
                name: 'Grave Guard',
                cost: null,
                keywords: ['Encounter Start', 'Summon', 'Range: 30 ft'],
                description: 'You summon 5 Grunt Undead within range such as a zombie, ghoul, skeleton, or wight (your choice). You can also use this ability outside of combat, and they last until the end of the arc or are killed.',
            },
            {
                name: 'Raise Undead',
                cost: '2 + X AP',
                keywords: ['Summon', 'Spell', 'Range: 30 ft.'],
                description: 'You animate up to three Undead within range, treated as Non-Heroic Grunts under your command (no special abilities; immune to mind-altering effects; last until the end of the encounter). Up to 10 controlled at a time; Overcharge animates X additional undead (X = AP spent). In combat they share your initiative and act immediately after your turn; each has 1 HP and together they share 4 AP and 1 RP (restored when Raise Undead is used again). Their Focus and Power equal 3 + 1 per 3 other controlled undead (rounded down); Agility 2 (Evasion 9/22), Toughness 4 (Guard 4/8). Variant: summon up to 2 Undead Minions that act on your turn, move as a unit and share 2 AP and 1 RP; Overcharge spends up to 4 MP to summon X more (X = MP spent) — 5 HP, 4 guard/12 block, 11 evasion/23 dodge, 2 toughness, 4 power, 4 focus.',
            },
            {
                name: 'Command Undead',
                cost: '1 MP, 1 RP',
                keywords: ['Spell', 'Range: 30 ft.'],
                description: 'You can command one Grunt Undead to immediately spend their AP as if they have taken their turn, regardless of whether they have already taken their turn or not. When used on your turn, you may spend 2 AP instead. Requirement: target must be an Undead.',
            },
            {
                name: 'Corpse Explosion',
                cost: '1 MP, 1 AP',
                keywords: ['Scatter', 'Range: 15 x 15 area circled on your undead'],
                description: 'You detonate 1 of your undead, making a Light Attack that deals Dark damage against all creatures in range but kills the undead in turn. You may detonate additional undead to increase the damage by 2 for each additional undead. Requirement: target must be an Undead that was summoned by you.',
            },
            {
                name: 'Secret Art: Greater Undead',
                cost: '2 MP, 4 AP (Upkeep: 2 AP)',
                keywords: ['Summon', 'Secret Art', 'Upkeep', 'Overcharge', 'Safe', 'Range: 30ft.'],
                description: 'You raise a skeletal monstrosity or a wraith under your command, which acts on their own initiative and has access to their entire stat block; it lasts until the end of the arc or until killed, after which the undead cannot be raised in this way again. Overcharge: spend 5 mana to give your summon the ability to act on the turn it is summoned. Requirement: the soul of a recently sacrificed victim (GM\'s Discretion).',
            },
        ],
        tactics: 'Start by calling Grave Guard as the Encounter Start action (raise undead in advance if enemies are nearby), then Raise Undead; move away from the party and use Command Undead to block them off. Keep summoning until 7-9 undead (or half as many) are on the field. Attack enemies surrounded by minions; detonate nearly-dead minions with Corpse Explosion. Summon Greater Undead on the first turn or when gaining the soul of a recently sacrificed victim. Danger level E alone; D+ if Greater Undead is summoned.',
        skills: { perception: '+5', intimidation: '+8', deception: '+8', necromancy: '+14', cult_of_heira: '+14' },
        lyrianKeywordRefs: ['summon', 'spell', 'scatter', 'secret-art', 'overcharge', 'upkeep', 'safe'],
        // Printed AP/RP scale with enemy count: "4 +1 for each additional enemy
        // beyond 4" / "6 +1 for each additional enemy beyond 4" — the numeric
        // block carries the base; the formula rides in the module doc + behavior.
        printed: {
            hp: 88,
            ap: 4,
            rp: 6,
            mana: 12,
            initiative: '+4',
            dodge: '11 / 23',
            guard: '4 / 8',
            lightAttack: '+7 to hit, 2d4+5 damage',
            heavyAttack: '+7 to hit, 4d6+10 damage',
        },
    },

    skeletal_monstrosity: {
        id: 'skeletal_monstrosity',
        name: 'Skeletal Monstrosity',
        sourceId: 'skeletal-monstrosity',
        category: 'undead',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'A large skeletal creature created by skilled necromancers, with 2 pairs of extra arms (frontal arms sharpened into blades); it sits low to the floor yet towers above the average person. Regenerative; its former instructions still linger. A good enemy to face by itself.',
        mainStats: { power: 7, focus: 6, agility: 4, toughness: 7 },
        subStats: { fitness: 10, cunning: 1, reason: 1, awareness: 2, presence: 1 },
        size: 'large',
        equipment: ['4x Armbades (sharpened frontal arms, targetable separately)'],
        abilities: [
            {
                name: 'Skeletal Part Targeting',
                cost: null,
                keywords: [],
                description: 'You have 4 arms which can be targeted separately from the main body. For each active arm, you gain 1 AP. Each arm has 40 HP and uses the Dodge and Guard of the main body. They have 1 RP, which regenerates at the start of your turn. Each arm is attached to the main body and moves along with it. They otherwise have a movement speed of 0 and are immune to Knockbacks, Prone and other disabling effects. An AoE attack only does damage to 1 part of your body, either the main body or an arm, chosen by the attacker.',
            },
            {
                name: 'Regenerating Bone',
                cost: null,
                keywords: [],
                description: 'Each of your individual parts regenerates Toughness HP at the start of your turn. This continues even after a body part reaches 0 HP until all body parts have been reduced to 0 HP or lower.',
            },
            {
                name: 'Reach',
                cost: null,
                keywords: [],
                description: 'Your attacks can attack targets up to 10ft away.',
            },
            {
                name: 'Mindless',
                cost: null,
                keywords: [],
                description: 'You are immune to all mind-affecting effects.',
            },
            {
                name: 'Bone Spike Shot',
                cost: '2 AP',
                keywords: ['Lock-0n', 'Rapid', 'Range: 40ft'],
                description: 'You fire a spike from your mouth, making a Precise attack against the target. On damage, the target is pulled next to you in the most direct line possible. If the space next to you is blocked by another creature, the target is placed as closest to the original square as possible.',
            },
            {
                name: 'Skeletal Arm Sweep',
                cost: '2 AP',
                keywords: ['Range: 10ft'],
                description: 'You make a Light attack against the target and any enemies adjacent to it. On damage, they are knocked back 20ft. If at least 3 arms are still alive, you may repeat this attack against a different target within range.',
            },
            {
                name: 'Skeletal Armblade Barrage',
                cost: '1 AP',
                keywords: ['Range: 10 ft.'],
                description: 'You make a Light attack against the target. This attack deals Light damage X amount of times, where X is the amount of arms still alive (Max 4). These are considered separate instances of damage, so you don\'t add the damage together before subtracting the guard from it.',
            },
        ],
        tactics: 'Attack a random target (or the one that did the most damage last round) with Skeletal Armblade Barrage, then Skeletal Arm Sweep against the largest group; keep making light and heavy attacks as appropriate. Out of its 10ft range it uses Bone Spike Shot until an enemy is pulled within range.',
        skills: { athletics: '+20' },
        lyrianKeywordRefs: ['lock-on', 'rapid'],
        printed: {
            hp: 140,
            ap: 4,
            rp: 6,
            mana: 0,
            initiative: '+4',
            dodge: '11 / 24',
            guard: '7 / 14',
            lightAttack: '+6 to hit, 2d4+7 damage',
            heavyAttack: '+6 to hit, 4d6+14 damage',
        },
    },

    wraith: {
        id: 'wraith',
        name: 'Wraith',
        sourceId: 'wraith',
        category: 'undead',
        unitTier: 'heroic',
        // Module prints Danger Level D+; the engine enum has no "+" suffixes.
        dangerLevel: 'D',
        summary: 'A vengeful spirit that died in the darkness while it was still alive. Brought back to life through a necromancer or through astra corruption, they attack any living creature that they can see. Weak to bright lights; will never willingly go into the sunlight. Stats higher than other incorporeal enemies — some members may have 0 chance of hitting it.',
        mainStats: { power: 6, focus: 6, agility: 6, toughness: 4 },
        subStats: { fitness: 2, cunning: 6, reason: 5, awareness: 6, presence: 3 },
        equipment: [],
        abilities: [
            {
                name: 'Deathtouch',
                cost: null,
                keywords: [],
                description: 'A non-heroic creature reduced to 0 HP by you immediately rises as a Wight after 24 hours have passed.',
            },
            {
                name: 'Incorporeal',
                cost: null,
                keywords: [],
                description: 'You do not spend your RP when reacting against a physical attack made with a non-magical weapon. A weapon that is enchanted counts as magical.',
            },
            {
                name: 'Light Vulnerability',
                cost: null,
                keywords: [],
                description: 'If you are in an area with a bright light, become Weakened.',
            },
            {
                name: 'Phase Through',
                cost: null,
                keywords: [],
                description: 'You may move through solid objects and enemies with no penalty.',
            },
            {
                name: 'Darkness',
                cost: '1 MP, 1 AP',
                keywords: ['Range: Self'],
                description: 'You conjure an area of pure darkness in a 30x30 ft area around it, centered on yourself. In the darkness, non-magical light ceases to function. The darkness lasts until your next turn.',
            },
            {
                name: 'Darkness Shade',
                cost: '0 AP',
                keywords: ['Range: Self'],
                description: 'If you are in a dark area, you attempt to Hide without using AP. When hiding in darkness, you may stay hidden if you are in direct Line of Sight of others. Leaving the dark area or having any source of light illuminate the area will immediately reveal you. Requirement: in a dark area.',
            },
            {
                name: 'Draining Touch',
                cost: '1 AP',
                keywords: ['Full Pierce', 'Range: Melee'],
                description: 'You touch the target and attempt to steal its strength, making a Light attack against the target. On damage, you gain a bonus to your Power for your next attack this turn equal to the target\'s Power. The target\'s Power becomes 0 until after its next attack.',
            },
            {
                name: 'Special Touch',
                cost: '2 AP',
                keywords: ['Full Pierce', 'Rapid', 'Range: Melee'],
                description: 'You attempt to attack the soul of the target with a touch, making a Heavy attack against the target.',
            },
        ],
        tactics: 'Avoid bright light (use Darkness if forced into it). Otherwise use Darkness after spending 3 AP, then Darkness Shade to hide. Attack with Special Touch and Draining Touch; freely react to physical attacks without burning RP. A source of bright light (northi lantern, holy weapon — not a torch alone) helps the party.',
        skills: { stealth: '+11' },
        lyrianKeywordRefs: ['full-pierce', 'rapid'],
        printed: {
            hp: 60,
            ap: 4,
            rp: 8,
            mana: 1,
            initiative: '+6',
            dodge: '13 / 26',
            guard: '4 / 8',
            lightAttack: '+6 to hit, 2d4+6 damage',
            heavyAttack: '+6 to hit, 4d6+12 damage',
        },
    },

    // ─────────────────────────────────────────────────────────────────────────
    // BANDITS
    // ─────────────────────────────────────────────────────────────────────────
    bandit_grunt: {
        id: 'bandit_grunt',
        name: 'Bandit',
        category: 'bandit',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Road bandit preying on the northern trade routes; individually weak, dangerous in a swarm.',
        // Total 13 = grunt band floor (RB L1634).
        mainStats: { power: 4, focus: 2, agility: 4, toughness: 3 },
        subStats: { fitness: 2, cunning: 2, reason: 1, awareness: 2, presence: 2 },
        equipment: ['Shortsword', 'Sling'],
        abilities: [
            {
                name: 'Sling Rock',
                cost: '1 AP',
                keywords: ['Range: 40ft'],
                description: 'Deals 2 true damage to the target.',
            },
        ],
        tactics: 'Swarm the closest target. Four grunts are equal to one heroic enemy (RB L1640).',
    },

    bandit_captain: {
        id: 'bandit_captain',
        name: 'Bandit Captain',
        category: 'bandit',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'Veteran bandit leader in studded leather; fights behind an elite guard and multiattacks.',
        // Total 19 = heroic band ceiling (RB L1646).
        mainStats: { power: 5, focus: 4, agility: 5, toughness: 5 },
        subStats: { fitness: 4, cunning: 4, reason: 3, awareness: 3, presence: 5 },
        equipment: ['Scimitar', 'Light armor', 'Throwing daggers'],
        abilities: [
            {
                name: 'Multiattack',
                cost: '2 AP',
                keywords: [],
                description: 'You may make two Light attacks against targets within your reach.',
            },
            {
                name: 'Press the Attack',
                cost: '1 AP',
                keywords: [],
                description: 'An ally within 10ft may immediately make a Light attack against the target you hit.',
            },
        ],
        tactics: 'Fight behind the crew; focus the weakest hero; retreat when the swarm breaks.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // SKYWRECKED HEIST MODULE — docs/skywrecked-heist/skywrecked-heist-bootstrap.json `bestiary`
    // ─────────────────────────────────────────────────────────────────────────
    captain_slarix: {
        id: 'captain_slarix',
        name: 'Captain Slarix, the Emberwake',
        sourceId: 'captain-slarix-emberwake',
        category: 'bandit',
        unitTier: 'boss',
        dangerLevel: 'C',
        summary: 'A salamander with molten eyes and flame-trailing hair in a tattered admiral coat reinforced with fire-resistant plating. Leader of the Land Pirates; commands from the center of the deck atop a raised platform ringed in smoldering fuse lines. Charismatic, theatrical, egotistical — obsessed with becoming a \'legend in the clouds.\' Fun fact: he and Fyerra used to date and he still has a thing for her.',
        mainStats: { power: 5, focus: 8, agility: 8, toughness: 6 },
        subStats: { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 },
        speed: 20,
        equipment: ['Longsword'],
        abilities: [
            {
                name: 'Fireblade',
                cost: '1 MP',
                keywords: ['Fire Spell'],
                description: 'When you hit with an attack, a Fire burst erupts in a 10x10ft area in front of you, making a Light Attack that deals Fire Damage against all units in the area. Range 10ft.',
            },
            {
                name: 'Fireball',
                cost: '2 AP',
                keywords: ['Fire Spell'],
                description: 'You hurl a Fireball at a 15x15ft area, making a Light Attack that deals Fire Damage against all units in the area. Range 60ft.',
            },
            {
                name: 'Consume Elements: Fire',
                cost: '1 RP',
                keywords: ['Fire', 'Instant'],
                description: 'You gain Damage Reduction 100 Fire. If the attacker is not yourself, you can then spend 2 Mana to heal for the original damage amount, up to 100 HP. Requirement: You take Fire Damage. Range: Self.',
            },
            {
                name: 'Flame Weapon',
                cost: '2 AP',
                keywords: ['Enchantment'],
                description: 'You touch one willing ally\'s or your own weapon and enchant it with Fire. Until the end of the encounter, the weapon deals Fire Damage and grants a +1 Power Enchantment. Range: Touch.',
            },
        ],
        tactics: 'Commands from the center of the deck atop a raised platform ringed in smoldering fuse lines. Uses fire magic strategically to threaten the bombs but not trigger them immediately — unless desperate. Reaction — Spark the Fuse: can ignite all unlit fuses (will normally wait till 3 or more fuses are put out). Likes setting the battlefield ablaze to isolate enemies; uses the ship\'s architecture (ropes, sails, catwalks) to swing and reposition with flair; will escape via flare burst if losing — unless his crew is captured, then he\'ll go down in a blaze. Always makes his dramatic entrances with summoned fire behind him. Often yells, \'The skies shall remember my name!\'',
        lyrianKeywordRefs: ['fire', 'spell', 'instant', 'enchantment'],
        // Printed block verbatim (module stats section): Evasion 15 / Guard 3 /
        // Dodge 31 / Block 6, speed 20ft. No sub-stats printed — all five 0.
        printed: {
            hp: 50,
            ap: 5,
            rp: 10,
            mana: 11,
            initiative: '+8',
            dodge: '31',
            guard: '3',
            lightAttack: '+8 Accuracy, 1d4+4',
            heavyAttack: '+8 Accuracy, 2d6+8',
        },
    },

    first_mate_glup: {
        id: 'first_mate_glup',
        name: 'First Mate Glup',
        sourceId: 'first-mate-glup',
        category: 'bandit',
        // Module prints no unit type; the Elite → heroic mapping follows the
        // printed heroic-band totals (main-stat total 18).
        unitTier: 'heroic',
        dangerLevel: 'C',
        summary: 'First Mate of the Vengeance Gale. Steady, loyal, and gooey — speech drawn-out, bubbly, and slightly gurgling. Surprisingly nurturing to the crew (like a squishy big sister) but terrifyingly ruthless when defending them. Doesn\'t fully understand sarcasm but loves being included in jokes. Avoids bombs by oozing around them; can absorb one active bomb to contain its explosion — only once.',
        mainStats: { power: 4, focus: 4, agility: 4, toughness: 6 },
        subStats: { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 },
        speed: 20,
        equipment: ['Longsword', 'Pistol (Light)'],
        abilities: [
            {
                name: 'Strechy arms',
                cost: '0 AP',
                keywords: [],
                description: 'You make a Melee attack from ten feet away. Range: Self.',
            },
            {
                name: 'Absorb Impact',
                cost: null,
                keywords: [],
                description: 'Can engulf projectiles or even small explosives temporarily. Can slip through vents or under doors, acting as a surprise flanker; absorbs grenades or bombs thrown at allies and spits them back out (usually toward Flintbun).',
            },
            {
                name: 'Squish-Fu',
                cost: null,
                keywords: [],
                description: 'Uses semi-liquid body for grappling and immobilizing enemies (Disarming Slam, Sticky Pull).',
            },
        ],
        tactics: 'Soaks up damage and grapples foes mid-battle. Avoids bombs by oozing around them; can absorb one active bomb to contain its explosion — only once. Can slip through vents or under doors, acting as a surprise flanker. Absorbs grenades or bombs thrown at allies and spits them back out (usually toward Flintbun).',
        lyrianKeywordRefs: [],
        // Printed block verbatim: Evasion 11 / Guard 3 / Dodge 23 / Block 6,
        // speed 20ft. No sub-stats printed — all five 0.
        printed: {
            hp: 50,
            ap: 4,
            rp: 10,
            mana: 10,
            initiative: '+4',
            dodge: '23',
            guard: '3',
            lightAttack: '+4 Accuracy, 1d4+4',
            heavyAttack: '+4 Accuracy, 2d6+8',
        },
    },

    flintbun_quickpaw: {
        id: 'flintbun_quickpaw',
        name: 'Flintbun Quickpaw',
        sourceId: 'flintbun-quickpaw',
        category: 'bandit',
        // Module prints no unit type; the Elite → heroic mapping follows the
        // printed heroic-band totals (main-stat total 19).
        unitTier: 'heroic',
        dangerLevel: 'C',
        summary: 'Rabbitfolk bomb artist — bouncy and enthusiastic, speaks rapidly, always seems to be juggling six ideas. Sweet and polite, but when it comes to bombs her voice drops, her ears stiffen, and she gets deadly serious. Thinks explosions are an art form and considers herself an artist (\'the Great Boom Theory\'). Names all her bombs like pets (Spicepop, Thudbunny, Napnap) and gets upset if they\'re defused without going off. Secret crush on Skree the harpy navigator — denied with maximum fluster. Always has smudges of soot on her cheeks.',
        mainStats: { power: 4, focus: 4, agility: 8, toughness: 3 },
        subStats: { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 },
        speed: 25,
        equipment: ['Longsword', 'Shotgun (Light)'],
        abilities: [
            {
                // Module prints the ability name lowercase — kept as printed.
                name: 'handbomb',
                cost: '2 AP',
                keywords: [],
                description: 'You hurl a bomb at a 10x10ft area, making a Heavy Attack that deals Fire Damage against all units in the area. Range 40ft.',
            },
            {
                name: 'Bunny-Boom Launcher',
                cost: null,
                keywords: [],
                description: 'Self-built gauntlet that lets her launch timed bombs. Controls the battlefield with homemade handbombs; uses Artifice, Roguecraft, and Acrobatics for setting/dodging traps.',
            },
            {
                name: 'Chain Boom Setup',
                cost: null,
                keywords: [],
                description: 'Can rig 2 bombs to detonate together next round. May scream: \'Watch this one go, BOOM — ahh-haha!\'',
            },
        ],
        tactics: 'Controls the battlefield with homemade handbombs. Uses Artifice, Roguecraft, and Acrobatics for setting/dodging traps. Chain Boom Setup: rigs 2 bombs to detonate together next round. Loves bombs way too much — and might try to re-arm the bomb for fun while the party disarms it (scene 5).',
        lyrianKeywordRefs: [],
        // Printed block verbatim: Evasion 15 / Guard 1 / Dodge 31 / Block 3,
        // speed 25ft. No sub-stats printed — all five 0.
        printed: {
            hp: 35,
            ap: 4,
            rp: 10,
            mana: 11,
            initiative: '+8',
            dodge: '31',
            guard: '1',
            lightAttack: '+4 Accuracy, 1d4+4',
            heavyAttack: '+4 Accuracy, 2d6+8',
        },
    },

    skree_cloud_eye: {
        id: 'skree_cloud_eye',
        name: 'Skree the Cloud-Eye',
        sourceId: 'skree-cloud-eye',
        category: 'bandit',
        // Module prints no unit type; the Elite → heroic mapping follows the
        // printed heroic-band totals (main-stat total 19).
        unitTier: 'heroic',
        dangerLevel: 'C',
        summary: 'Harpy navigator / wind oracle. Calm and cryptic — speaks in poetic riddles and sky-bound metaphors. Deeply attuned to wind currents and cosmic shifts; almost a spiritual guide to the crew. Holds deep respect for the sky and often whispers to it as if it whispers back. Always knows which way is north, even underground — but refuses to explain how. Refers to herself in third person during moments of intense focus (\'Cloud-Eye sees the path...\').',
        mainStats: { power: 4, focus: 4, agility: 7, toughness: 4 },
        subStats: { fitness: 0, cunning: 0, reason: 0, awareness: 0, presence: 0 },
        speed: 20,
        equipment: ['Pistol (Light)'],
        abilities: [
            {
                name: 'Flight',
                cost: '0 AP',
                keywords: [],
                description: 'You gain controlled Flight up to your speed. If you take damage while flying higher than 5ft above the ground, your altitude drops by 20ft. If this would reduce your altitude to the point where you touch the ground, you become rooted and cannot fly again until the end of your next turn. If the attack that reduced your HP came from an airborne creature other than yourself, you do not lose altitude. When you end your turn within 5ft of the ground, Flight ends. Range: Self.',
            },
            {
                name: 'Swallow Acrobatics',
                cost: '0 AP',
                keywords: [],
                description: 'Your next movement before the end of your turn does not provoke attacks of opportunity. Requirement: Can be used after you make a melee attack while flying. Range: Self.',
            },
            {
                name: 'Downburst',
                cost: '4 AP',
                keywords: ['Lock On', 'Spell', 'Wind'],
                description: 'You may make a Heavy Attack that deals Wind damage against the target. On damage, the target immediately begins to plummet to the ground, taking Falling Damage as normal. Requirement: Target must be Flying. Range 720ft.',
            },
            {
                name: 'Wind Sense',
                cost: null,
                keywords: [],
                description: 'Can feel changes in air pressure and magical disturbances — grants advantage on Perception and Survival in open air. (Profile ability.)',
            },
            {
                name: 'Mystic Featherburst',
                cost: null,
                keywords: [],
                description: 'Can summon a dazzling burst of wind and light feathers to blind or knock back foes (once per day). (Profile ability.)',
            },
        ],
        tactics: 'Attacks range and the control character first (module tactic note, verbatim: \'well attack range and control character first\'). Navigator / wind oracle of the crew; Sky Map Memory — recites entire star charts and cloud formations by heart.',
        // 'wind' is a module-only keyword string: the v0.13.3 catalog warns
        // "Unrecognized keyword \"Wind\" (11 abilities)" — kept verbatim.
        lyrianKeywordRefs: ['lock-on', 'spell', 'wind'],
        // Printed block verbatim: Evasion 14 / Guard 2 / Dodge 29 / Block 4,
        // speed 20ft. No sub-stats printed — all five 0.
        printed: {
            hp: 40,
            ap: 4,
            rp: 9,
            mana: 10,
            initiative: '+7',
            dodge: '29',
            guard: '2',
            lightAttack: '+4 Accuracy, 1d4+4',
            heavyAttack: '+4 Accuracy, 2d6+8',
        },
    },

    nia_gravebell: {
        id: 'nia_gravebell',
        name: 'Nia Gravebell',
        sourceId: 'nia-gravebell',
        category: 'bandit',
        // Module prints no unit type; minion-tier printed totals (12) map to
        // Grunt (below the 13 grunt floor — kept as printed).
        unitTier: 'grunt',
        dangerLevel: 'C',
        summary: 'Dullahan quartermaster, treasurer, and keeper of pirate codes. Reserved — until triggered: if fatally wounded, disrespected, or if her head is taken forcibly, she enters a wrathful transformation. A spectral flame ignites where her head should be, and her demeanor shifts from reserved to vengeful. Keeps a ledger where she records the souls owed to the ship, as well as coin. No one knows if it\'s metaphorical… or magical.',
        mainStats: { power: 4, focus: 3, agility: 2, toughness: 3 },
        subStats: { fitness: 4, cunning: 1, reason: 1, awareness: 2, presence: 1 },
        speed: 20,
        equipment: ['Longsword'],
        skills: { athletics: '+9' },
        abilities: [
            {
                name: 'Charge',
                cost: '2 AP',
                keywords: [],
                description: 'You may spend 2 or 4 AP on this ability and move as though you had spent that AP on movement. After you finish moving, you may spend half of the AP you used on this ability on light or heavy melee attacks. Range: Self.',
            },
            {
                name: 'Slam',
                cost: '1 AP',
                keywords: [],
                description: 'You make a Light attack against the target. On damage, the target is moved 5ft away from you if the target is no more than twice your size. Range: Melee Weapon Range.',
            },
        ],
        tactics: 'Rarely enters direct combat, but if forced, protects the person who took the most damage last round within their range (module text: \'will protect the person who took the most damage last round with in there range\'). Wrathful transformation trigger: fatally wounded, disrespected, or head taken forcibly.',
        lyrianKeywordRefs: [],
        // Printed block verbatim: two-value pairs "Evasion: 8/17" and
        // "Guard: 2/7" with NO separate Dodge/Block lines — the pairs ride in
        // the dodge/guard fields as printed. "Agility: 2 (1)" — the
        // parenthetical is the effective Agility (Evasion 7+1=8). Mana
        // printed blank → 0.
        printed: {
            hp: 24,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+1',
            dodge: '8 / 17',
            guard: '2 / 7',
            lightAttack: '+3 Accuracy, 1d4+4',
            heavyAttack: '+3 Accuracy, 2d6+8',
        },
    },

    ogaru_gentle_gloom: {
        id: 'ogaru_gentle_gloom',
        name: 'Ogaru the Gentle Gloom',
        sourceId: 'ogaru-gentle-gloom',
        category: 'bandit',
        // Module prints no unit type; minion-tier printed totals (11) map to
        // Grunt (below the 13 grunt floor — kept as printed).
        unitTier: 'grunt',
        dangerLevel: 'C',
        summary: 'Oni cook and morale officer (surprisingly). Towering, blue-skinned, with tusks, sharp horns, and an apron that reads \'Kiss the Oni.\' Speaks softly, even when furious. Fights with a ladle. Intimidating but sweet-natured. Quirk: makes comfort food for enemies after knocking them out — he\'s that kind of guy. He likes the ship.',
        mainStats: { power: 2, focus: 2, agility: 2, toughness: 5 },
        subStats: { fitness: 4, cunning: 1, reason: 1, awareness: 3, presence: 2 },
        speed: 20,
        equipment: ['Longsword', 'Shotgun (heavy)'],
        abilities: [
            {
                // The module prints "Tank Abilities" with no detail — the
                // printed tactics text rides as the description (conversion
                // notes; the engine requires an ability description).
                name: 'Tank Abilities',
                cost: null,
                keywords: [],
                description: 'Tank role (module prints the ability list with no detail): avoids hitting bombs; may block AoE attacks aimed near bombs with his body to protect the ship. He likes the ship — will stay near the captain.',
            },
        ],
        tactics: 'Avoids hitting bombs. May block AoE attacks aimed near bombs with his body to protect the ship. He likes the ship — will stay near the captain. Cook and morale officer; makes comfort food for enemies after knocking them out.',
        lyrianKeywordRefs: [],
        // Printed block verbatim: two-value pairs "Evasion: 7/15" and
        // "Guard: 4/15" with NO separate Dodge/Block lines — the pairs ride in
        // the dodge/guard fields as printed. "Agility: 2 (0)" — the
        // parenthetical is the effective Agility (Evasion 7+0=7). Mana
        // printed blank → 0.
        printed: {
            hp: 38,
            ap: 2,
            rp: 1,
            mana: 0,
            initiative: '+0',
            dodge: '7 / 15',
            guard: '4 / 15',
            lightAttack: '+2 Accuracy, 1d4+2',
            heavyAttack: '+2 Accuracy, 2d6+4',
        },
    },

    // ─────────────────────────────────────────────────────────────────────────
    // BEASTS (catalog Mount-item anchors where noted)
    // ─────────────────────────────────────────────────────────────────────────
    dire_wolf: {
        id: 'dire_wolf',
        name: 'Dire Wolf',
        category: 'beast',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Large pack hunter with keen smell; topples prey much larger than itself. Anchored to the catalog Wolf mount (HP 25, Speed 25ft, Large).',
        // Catalog Wolf mount main stats (total 14, inside the grunt band).
        mainStats: { power: 4, focus: 4, agility: 3, toughness: 3 },
        subStats: { fitness: 3, cunning: 1, reason: 0, awareness: 4, presence: 2 },
        speed: 25,
        size: 'large',
        equipment: ['Fangs and claws'],
        abilities: [
            {
                name: 'Topple Prey',
                cost: '2 AP',
                keywords: [],
                description: 'On a Light attack hit, the target is knocked prone.',
            },
            {
                name: 'Keen Scent',
                cost: null,
                keywords: [],
                description: 'Cannot be flanked by creatures it can smell.',
            },
        ],
        tactics: 'Circle and surround; topple the largest target, then feed on the downed.',
    },

    forest_boar: {
        id: 'forest_boar',
        name: 'Forest Boar',
        category: 'beast',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'Tusked brute that charges in a straight line and tramples anything in its path. Anchored to the catalog Boar mount (HP 45, Speed 30ft, Medium).',
        // Catalog Boar mount main stats.
        mainStats: { power: 4, focus: 2, agility: 2, toughness: 4 },
        subStats: { fitness: 5, cunning: 1, reason: 0, awareness: 2, presence: 2 },
        speed: 30,
        size: 'medium',
        equipment: ['Tusks'],
        abilities: [
            {
                name: 'Boar Charge',
                cost: '2 AP',
                keywords: ['Trample'],
                description: 'Move up to your speed in a straight line and make a Light attack; on hit, the target is knocked prone and you deal an additional Power damage.',
            },
        ],
        tactics: 'Charge the closest target in a straight line; trample healers and ranged characters.',
    },

    giant_spider: {
        id: 'giant_spider',
        name: 'Giant Spider',
        category: 'beast',
        unitTier: 'heroic',
        dangerLevel: 'D',
        summary: 'Canopy ambusher with a poisonous bite and web; drops onto prey from above. 5e SRD anchor re-skinned to Lyrian budgets.',
        // Total 15: agility-heavy ambusher inside the heroic band guidance.
        mainStats: { power: 3, focus: 3, agility: 5, toughness: 4 },
        subStats: { fitness: 3, cunning: 2, reason: 1, awareness: 4, presence: 1 },
        size: 'large',
        equipment: ['Fangs and claws', 'Web spinnerets'],
        abilities: [
            {
                name: 'Web',
                cost: '1 AP',
                keywords: ['Range: 30ft'],
                description: 'The target is rooted until it succeeds a Strength check or the web is dealt 5 damage.',
            },
            {
                name: 'Poisonous Bite',
                cost: '1 AP',
                keywords: [],
                description: 'On a Light attack hit, the target is Poisoned for 1 round.',
            },
        ],
        tactics: 'Ambush from the canopy; web the healers, poison the wounded.',
    },

    wyvern: {
        id: 'wyvern',
        name: 'Wyvern',
        category: 'beast',
        unitTier: 'boss',
        dangerLevel: 'C',
        summary: 'Apex aerial predator with a venomous sting; dives onto the softest target and climbs away before retaliation. Anchored to the catalog Wyvern mount (HP 75, Speed 40ft, Large).',
        // Catalog Wyvern mount main stats.
        mainStats: { power: 6, focus: 4, agility: 3, toughness: 6 },
        subStats: { fitness: 5, cunning: 2, reason: 1, awareness: 4, presence: 3 },
        speed: 40,
        size: 'large',
        equipment: ['Sting', 'Fangs and claws'],
        abilities: [
            {
                name: 'Poison Sting',
                cost: '1 AP',
                keywords: ['Range: Melee'],
                description: 'On a Light attack hit, the target is Poisoned and takes 1d4 true damage at the start of each of its turns.',
            },
            {
                name: 'Victory Dive',
                cost: '2 AP',
                keywords: [],
                description: 'Fly up to your speed and make a Light attack; on hit, the target is knocked prone.',
            },
            {
                name: 'Flying Mount',
                cost: null,
                keywords: [],
                description: 'Can fly; while flying it may only move in a straight line when making a movement action.',
            },
        ],
        tactics: 'Dive onto the softest target from altitude; never stay within reach of two heroes.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // THE WEB OF LIES MODULE — docs/the-web-of-lies/the-web-of-lies-bootstrap.json `bestiary`
    // ─────────────────────────────────────────────────────────────────────────
    //
    // The module's 8 monster stat blocks, verbatim. Beginner-level one-shot:
    // engine anchor party SC 1000 (danger F) — the Adventure Information
    // grants "1000 EXP, 3 Interlude Points, 3000 Clim, and 300 EXP for
    // Breakthroughs" to characters without one. Printed danger levels ride
    // per-monster (F/E/C exactly as printed). Printed blocks stay verbatim
    // even where they sit outside the tier bands (Rogue 11 < 13 grunt floor,
    // Animal Summoner 17 < 18 heroic floor, Arachnera 20 < 22 boss floor —
    // generateLyrianEnemy redistributes to the bands; the printed block
    // rides in `printed`). The module prints no equipment lines for the
    // monsters — natural weapons ride in the abilities.
    //
    // Inserted AFTER the beast staples so 'beast' still resolves to
    // dire_wolf and 'bandit' to bandit_grunt. The Giant Spider takes the
    // module's printed species name (Gigas Arachnidia) as its id because
    // the 5e-anchored `giant_spider` staple already owns that key.
    gigas_arachnidia: {
        id: 'gigas_arachnidia',
        name: 'Giant Spider',
        sourceId: 'gigas-arachnidia',
        category: 'beast',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'A large spider that preys on regular people. Webs prey from afar, then closes in for the venomous bite. Found underground or in caves where a broodmother has set up her lair. Strong against heavily armored enemies.',
        mainStats: { power: 3, focus: 4, agility: 3, toughness: 4 },
        subStats: { fitness: 3, cunning: 2, reason: 1, awareness: 2, presence: 1 },
        size: 'large',
        equipment: [],
        abilities: [
            {
                name: 'Spider Climb',
                cost: null,
                keywords: [],
                description: 'You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.',
            },
            {
                name: 'Poison Bite',
                cost: '1 AP',
                keywords: ['Full Pierce'],
                description: 'You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.',
            },
            {
                name: 'Web Spray',
                cost: '1 MP, 1 AP',
                keywords: ['R00t'],
                description: 'You make a Light attack against the target that deals no damage, but covers the target in webs. On hit, the target becomes rooted. This effect lasts until the target or an ally spends 4 AP to remove the webbing. If a creature rooted by this ability takes fire damage, the effect also disappears as the webs burn away.',
            },
        ],
        tactics: 'The Giant Spider will attempt to Web Spray the closest target if it is not in melee range. Afterwards, it will move up and attack using poison bite whenever it can.',
        lyrianKeywordRefs: ['full-pierce', 'root'],
        printed: {
            hp: 30, ap: 2, rp: 1, mana: 1, initiative: '+3',
            dodge: '10 / 21', guard: '2 / 4',
            lightAttack: '+4, 1d4+3', heavyAttack: '+4, 2d6+6',
        },
    },

    armored_spider: {
        id: 'armored_spider',
        name: 'Armored Spider',
        sourceId: 'armored-spider',
        category: 'beast',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'A type of large spider that has evolved into having a thick armored carapace, giving it more bulk than other spider species. Found underground or in caves where a broodmother has set up her lair. Weak against Guard Crush attacks.',
        mainStats: { power: 4, focus: 3, agility: 2, toughness: 4 },
        subStats: { fitness: 3, cunning: 3, reason: 1, awareness: 2, presence: 1 },
        size: 'large',
        equipment: [],
        abilities: [
            {
                name: 'Armored Chitin',
                cost: null,
                keywords: [],
                description: 'When using the Block reaction, gain +5 guard (Added into the stats already).',
            },
            {
                name: 'Spider Climb',
                cost: null,
                keywords: [],
                description: 'You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.',
            },
            {
                name: 'Threatening',
                cost: null,
                keywords: [],
                description: 'When making an opportunity attack, you are treated as having 4 higher Focus and Power.',
            },
            {
                name: 'Defensive Curl',
                cost: '1 RP',
                keywords: ['Stance'],
                description: 'You folds yourself, entering a defensive stance. While in this stance, you can use the Block reaction for 0 RP. You cannot willingly end the stance and cannot make reaction attacks while on it. The stance lasts until the end of the current creature\'s turn.',
            },
            {
                name: 'Poison Bite',
                cost: '1 AP',
                keywords: ['Full Pierce'],
                description: 'You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.',
            },
        ],
        tactics: 'The armored spider will move up and attacks the nearest enemy target, using Poison Bite whenever it can. If it gets targeted by an attack it will use Defensive Curl, then use Block every time it can while the stance lasts.',
        lyrianKeywordRefs: ['full-pierce', 'stance'],
        printed: {
            hp: 35, ap: 2, rp: 1, mana: 0, initiative: '+2',
            dodge: '7 / 15', guard: '4 / 13',
            lightAttack: '+3, 1d4+4', heavyAttack: '+3, 2d6+8',
        },
    },

    astral_spider: {
        id: 'astral_spider',
        name: 'Astral Spider',
        sourceId: 'astral-spider',
        category: 'beast',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'A type of large spiders that has suffered from astral corruption, giving it teleportation abilities. Found underground or in caves where a broodmother has set up her lair. Weak against Detection Abilities.',
        mainStats: { power: 4, focus: 4, agility: 4, toughness: 2 },
        subStats: { fitness: 2, cunning: 4, reason: 1, awareness: 2, presence: 1 },
        size: 'large',
        skills: { stealth: '+13' },
        equipment: [],
        abilities: [
            {
                name: 'Shimmer S',
                cost: null,
                keywords: [],
                description: 'You are permanently hidden until you attack or you are spotted with a perception check like normal (DC23).',
            },
            {
                name: 'Spider Climb',
                cost: null,
                keywords: [],
                description: 'You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.',
            },
            {
                name: 'Blink',
                cost: '2 AP',
                keywords: ['Spell', 'Teleport'],
                description: 'You teleport to an empty space within range. The next basic Heavy attack you make has it AP cost reduced to 0.',
            },
            {
                name: 'Poison Bite',
                cost: '1 AP',
                keywords: ['Full Pierce'],
                description: 'You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.',
            },
        ],
        tactics: 'The Astral Spider will start hidden and remain hidden until an enemy has moved the range of its blink. When that happens, it will Blink onto that target, choosing the least armored one if multiple targets are available, and attack it. After that, it will use Poison Bite each time it can.',
        lyrianKeywordRefs: ['spell', 'teleport', 'full-pierce'],
        printed: {
            hp: 25, ap: 2, rp: 1, mana: 0, initiative: '+4',
            dodge: '11 / 23', guard: '1 / 2',
            lightAttack: '+4, 1d4+4', heavyAttack: '+4, 2d6+8',
        },
    },

    hunter_spider: {
        id: 'hunter_spider',
        name: 'Hunter Spider',
        sourceId: 'hunter-spider',
        category: 'beast',
        // Module prints "Type: Heroic Insects" (plural as printed).
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'Human-sized arachnids that stalk their prey, ensnaring them in a binding web spray before lunging in for a venomous bite. Their potent toxin gradually weakens the victim, slowing their movements and wearing them down over time. 5x5 token size (medium monster). Strong against heavily armored enemies.',
        mainStats: { power: 4, focus: 5, agility: 5, toughness: 4 },
        subStats: { fitness: 5, cunning: 4, reason: 2, awareness: 4, presence: 2 },
        size: 'medium',
        skills: { perception: '+4', stealth: '+8' },
        equipment: [],
        abilities: [
            {
                name: 'Spider Climb',
                cost: null,
                keywords: [],
                description: 'You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.',
            },
            {
                name: 'Web Hunter',
                cost: null,
                keywords: [],
                description: 'When attacking a target that is Slowed or Rooted by webs, you gain Lock-On on your basic Light and Heavy Attack.',
            },
            {
                name: 'Venom Bite',
                cost: '1 AP',
                keywords: ['Full Pierce'],
                description: 'You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.',
            },
            {
                name: 'Web Spray',
                cost: '1 MP, 1 AP',
                keywords: ['Root'],
                description: 'You make a Light attack against the target that deals no damage, but covers the target in webs. On hit, the target becomes rooted. This effect lasts until the target or an ally spends 4 AP to remove the webbing. If a creature rooted by this ability takes fire damage, the effect also disappears as the webs burn away.',
            },
        ],
        tactics: 'The Hunter Spider will first attempt to Web Spray the closest target if it\'s not in melee range. Afterwards, it will move up and attack them using its Venom Bite whenever it can.',
        lyrianKeywordRefs: ['root', 'full-pierce'],
        printed: {
            hp: 50, ap: 4, rp: 5, mana: 3, initiative: '+5',
            dodge: '12 / 25', guard: '2 / 4',
            lightAttack: '+5, 1d4+4', heavyAttack: '+5, 2d6+8',
        },
    },

    rogue: {
        id: 'rogue',
        name: 'Rogue',
        sourceId: 'rogue',
        category: 'bandit',
        unitTier: 'grunt',
        dangerLevel: 'F',
        summary: 'Shifty individuals that use trickery and dirty tactics to win battles; they exist in every race and society. The grunt version of the Assassin generic enemy. Strong against parties with low RP; weak against tanky parties.',
        // Printed total 11 — below the 13 grunt floor; kept as printed.
        mainStats: { power: 3, focus: 3, agility: 4, toughness: 1 },
        subStats: { fitness: 3, cunning: 4, reason: 1, awareness: 2, presence: 2 },
        skills: { stealth: '+9', perception: '+7', roguecraft: '+9' },
        equipment: [],
        abilities: [
            {
                name: 'Evasive Rogue',
                cost: null,
                keywords: [],
                description: 'You may use Evasive Maneuver for 0 RP instead of its normal cost.',
            },
            {
                name: 'Evasive Maneuver',
                cost: '1 RP',
                keywords: [],
                description: 'You move 5ft in any direction and do not trigger any Attacks of Opportunity from this movement.',
            },
            {
                name: 'Devastating Strike',
                cost: '1 AP',
                keywords: ['Sure Hit', 'Full Pierce'],
                description: 'You make a Light attack against the target. Requirement: Target must have 0 RP remaining.',
            },
            {
                // Printed "o AP" (letter o) — kept verbatim.
                name: 'Improved Feint',
                cost: 'o AP',
                keywords: [],
                description: 'You do not provoke attacks of opportunity from the target.',
            },
        ],
        tactics: 'Rogues aim for the backline, targeting enemy mages or archers. They can slip past the frontlines using Feint and can avoid enemy attacks by using their 0 RP evasive maneuver. If an enemy is at 0 RP, they can move to that enemy and use their Devastating Strike on them.',
        lyrianKeywordRefs: ['sure-hit', 'full-pierce'],
        printed: {
            hp: 17, ap: 2, rp: 1, mana: 0, initiative: '+4',
            dodge: '11 / 23', guard: '0 / 1',
            lightAttack: '+3, 1d4+3', heavyAttack: '+3, 2d6+6',
        },
    },

    assassin: {
        id: 'assassin',
        name: 'Assassin',
        sourceId: 'assassin',
        category: 'bandit',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'While the original assassins come from the desert city of Telsin, the term has evolved since then: any stealthy individual who seeks to eliminate priority targets quickly and efficiently. They exist in the employ of all major nations, and people with a similar skill set are not hard to find in adventurer\'s guilds. The heroic version of the Rogue generic enemy. Strong against parties with low perception and low defense; weak against tanky parties.',
        mainStats: { power: 5, focus: 5, agility: 6, toughness: 3 },
        subStats: { fitness: 3, cunning: 8, reason: 2, awareness: 4, presence: 3 },
        skills: { stealth: '+13', perception: '+15', acrobatics: '+8' },
        equipment: [],
        abilities: [
            {
                name: 'Stealthy',
                cost: null,
                keywords: [],
                description: 'You start the battle in stealth (10+Your stealth skill bonus) unless spotted or visible before the battle starts.',
            },
            {
                name: 'Slippery',
                cost: null,
                keywords: [],
                description: 'You may use the Disengage action for 0 AP.',
            },
            {
                name: 'Backstab',
                cost: '3 AP',
                keywords: ['Sure Hit', 'Full Pierce'],
                description: 'You make a Heavy attack against the target. Requirement: Target must be unaware of you.',
            },
            {
                name: 'Devastating Strike',
                cost: '1 AP',
                keywords: ['Sure Hit', 'Full Pierce'],
                description: 'You make a Light attack against the target. Requirement: Target must have 0 RP remaining.',
            },
            {
                name: 'Evasive Maneuver',
                cost: '1 RP',
                keywords: [],
                description: 'You move 5ft in any direction and do not trigger any Attacks of Opportunity from this movement.',
            },
        ],
        tactics: 'Assassins aim for the backline, targeting enemy mages or archers. They aim to creep up while stealthed, then go in for a backstab. Once they\'re on a target, they will keep attacking that target, using Evasive Maneuver aggressively if needed. If they get swarmed, they will use the disengage action and retreat to wait for a better opportunity to strike again.',
        lyrianKeywordRefs: ['sure-hit', 'full-pierce'],
        printed: {
            hp: 43, ap: 4, rp: 8, mana: 0, initiative: '+6',
            dodge: '13 / 27', guard: '1 / 3',
            lightAttack: '+5, 1d4+5', heavyAttack: '+5, 2d6+10',
        },
    },

    animal_summoner: {
        id: 'animal_summoner',
        name: 'Animal Summoner (Spider Only)',
        sourceId: 'animal-summoner',
        category: 'bandit',
        unitTier: 'heroic',
        dangerLevel: 'E',
        summary: 'The process of animal summoning is usually done by Fae, but any mage can learn it if they are in tune with nature. The summoner shields itself behind summoned beasts and commands them from range. Weak against AoE attacks. Malias Cain (posing as Haldren Valeryn) is the module\'s Animal Summoner.',
        // Printed total 17 — below the 18 heroic floor; kept as printed.
        mainStats: { power: 4, focus: 4, agility: 5, toughness: 4 },
        subStats: { fitness: 2, cunning: 3, reason: 3, awareness: 3, presence: 6 },
        skills: { negotiation: '+11' },
        equipment: [],
        abilities: [
            {
                name: 'Animal Shield',
                cost: null,
                keywords: [],
                description: 'When a creature you summoned is within 5ft of you, you may change the target of any attack targeting you to that creature instead. Only works if the creature isn\'t already targeted as part of the attack.',
            },
            {
                name: 'Summon Beast',
                cost: '1 AP',
                keywords: ['Summon'],
                description: 'You summon a Wolf, Boar, Giant Spider or Cheetah (Chosen randomly). This creature is friendly to you and you may direct its actions in combat. It acts at initiative 0. It lasts until the end of the encounter, or until either your or its HP reaches 0 or lower, after which it immediately disappears.',
            },
            {
                name: 'Empowered Beast',
                cost: '1 MP, 1 AP',
                keywords: [],
                description: 'You empower a chosen animal, granting them +2 maximum AP and AP recovery until the end of the encounter. Requirement: Target must be summoned by you.',
            },
            {
                name: 'Bestial Command',
                cost: '3 AP',
                keywords: [],
                description: 'The target may immediately spend their AP as if they had taken their turn. Requirement: Target must be summoned by you.',
            },
        ],
        tactics: 'The summoner spends the first action of its turn casting Summon Beast. After that, it will use Empower Beast if none of the animals are currently empowered. If there is an empowered one, it will use Bestial Command on that creature, assuming the creature is able to attack. If the summoner is attacked, it will most likely use the animal shield ability to redirect the attack unless the summoner is high on HP/RP and the attack would kill the animal.',
        lyrianKeywordRefs: ['summon'],
        printed: {
            hp: 52, ap: 4, rp: 7, mana: 4, initiative: '+5',
            dodge: '12 / 25', guard: '2 / 4',
            lightAttack: '+4, 1d4+4', heavyAttack: '+4, 2d6+8',
        },
    },

    arachnera: {
        id: 'arachnera',
        name: 'Arachnera',
        sourceId: 'arachnera',
        category: 'beast',
        unitTier: 'boss',
        dangerLevel: 'C',
        summary: 'Fearsome monsters with the upper body of a human and the lower half of a massive spider. The original Arachnera was a gifted weaver who challenged the gods with her artistry and was transformed into a monstrous being. Those afflicted by the Curse of Arachnera are doomed to transform into a spider abomination, fueled by intense emotions directed towards others — the only way to resist is to acknowledge your flaws and embrace humility. Strong against heavily armored and dodgy enemies; weak against Fire and far-moving enemies. 2x2 (10x10 ft.) token size.',
        // Printed total 20 — below the 22 boss floor; kept as printed.
        mainStats: { power: 5, focus: 6, agility: 5, toughness: 4 },
        subStats: { fitness: 5, cunning: 4, reason: 4, awareness: 6, presence: 3 },
        speed: 25,
        size: 'large',
        skills: { perception: '+12', stealth: '+8' },
        equipment: [],
        abilities: [
            {
                name: 'Armored Chitin',
                cost: null,
                keywords: [],
                description: 'When using the Block reaction, gain +5 guard (Added into the stats already).',
            },
            {
                name: 'Spider Climb',
                cost: null,
                keywords: [],
                description: 'You can walk on walls as if it were solid ground. You ignore webbing and other difficult terrain created by spiders.',
            },
            {
                name: 'Web Hunter',
                cost: null,
                keywords: [],
                description: 'When attacking a target that is Slowed or Rooted by webs, you gain Lock-On on your basic Light and Heavy Attack.',
            },
            {
                name: 'Summoner Variant',
                cost: null,
                keywords: [],
                description: 'Replaces the Webbing Action with the Summon Beast Action (Giant Spider Only)',
            },
            {
                name: 'Venom Bite',
                cost: '1 AP',
                keywords: ['Full Pierce'],
                description: 'You make a Light attack against the target. On damage, the target becomes Dazed. If the target is already dazed, it takes 5 full pierce poison damage instead.',
            },
            {
                name: 'Pincer Attack',
                cost: '0 RP',
                keywords: ['Combo'],
                description: 'When you hit a target with your Venom Bite, you can follow it up with two Light Attacks.',
            },
            {
                // Printed 2 AP (the Giant/Hunter Web Spray print 1 AP) — verbatim.
                name: 'Web Spray',
                cost: '1 MP, 2 AP',
                keywords: ['Root'],
                description: 'You make a Light attack against the target that deals no damage, but covers the target in webs. On hit, the target becomes rooted. This effect lasts until the target or an ally spends 4 AP to remove the webbing. If a creature rooted by this ability takes fire damage, the effect also disappears as the webs burn away.',
            },
            {
                name: 'Spider Web',
                cost: '1 AP',
                keywords: [],
                description: 'You cover a 30x30ft square surface in webs. All creatures in the webbed area become slowed. The webs last until this ability is used again, or until the webs take fire damage on which they are immediately destroyed. Any creature touching the webbing when it is lit on fire becomes Burning 10. Any creature that ends their turn in the webbed area becomes rooted. This lasts until they or an ally spends 4 AP to free themselves. After a unit is freed from the webs, they cannot become rooted by the same web until the end of their next turn. If the webbing is destroyed, a rooted creature is also immediately freed.',
            },
            {
                name: 'Mana Razor',
                cost: '1 MP, 0 AP',
                keywords: [],
                description: 'Until the end of your turn you gain Mana Razor granting your basic attacks an additional 60 ft range. Augmenting melee attacks with this ability makes them into ranged attacks.',
            },
            {
                name: 'Summon Beast (Giant Spider Only)',
                cost: '1 AP',
                keywords: ['Summon'],
                description: 'You summon a Wolf, Boar, Giant Spider or Cheetah (Chosen randomly). This creature is friendly to you and you may direct its actions in combat. It acts at initiative 0. It lasts until the end of the encounter, or until either your or its HP reaches 0 or lower, after which it immediately disappears.',
            },
        ],
        tactics: 'The Arachnera begins their turn by using Webbing. Afterwards, it will move and attack with a Poison Bite whenever it can. If there are more than one enemy it will use its Web Spray and either: move away or attack with its Poison Bite. It will also try to climb up walls or crawl on ceilings when it can. For its Summoner Varian it will begin by Summoning a Giant Spider and then it will move and attack with a Poison Bite.',
        lyrianKeywordRefs: ['full-pierce', 'combo', 'root', 'summon'],
        printed: {
            hp: 135, ap: 4, rp: 7, mana: 10, initiative: '+5',
            dodge: '12 / 25', guard: '7 / 15',
            lightAttack: '+6, 1d4+5', heavyAttack: '+6, 2d6+10',
        },
    },

    // ─────────────────────────────────────────────────────────────────────────
    // MOUNTS (catalog Mount items — stat anchors noted per entry)
    // ─────────────────────────────────────────────────────────────────────────
    warhorse: {
        id: 'warhorse',
        name: 'Warhorse',
        category: 'mount',
        unitTier: 'grunt',
        dangerLevel: 'E',
        summary: 'Barded war mount; unseated or stolen, it kicks and tramples. Anchored to the catalog Horse mount (HP 30, Speed 50ft, Large).',
        // Catalog Horse mount main stats.
        mainStats: { power: 3, focus: 3, agility: 3, toughness: 3 },
        subStats: { fitness: 4, cunning: 1, reason: 0, awareness: 2, presence: 2 },
        speed: 50,
        size: 'large',
        equipment: ['Hooves', 'Barding'],
        abilities: [
            {
                name: 'Hooves',
                cost: '1 AP',
                keywords: [],
                description: 'You may make a Light attack with your hooves against an adjacent target.',
            },
            {
                // Catalog Horse mount special quality, verbatim.
                name: 'Line Movement',
                cost: null,
                keywords: [],
                description: 'You may only move in a straight line when making a movement action.',
            },
        ],
        tactics: 'Trample anything adjacent; only changes direction when cornered.',
    },

    giant_dragonfly: {
        id: 'giant_dragonfly',
        name: 'Giant Dragonfly',
        category: 'mount',
        unitTier: 'grunt',
        dangerLevel: 'E',
        summary: 'Tiny flying mount gone feral; hovers and darts at riders\' eyes. Anchored to the catalog Giant Dragonfly mount (HP 18, Speed 30ft, Small).',
        // Catalog Giant Dragonfly mount main stats.
        mainStats: { power: 2, focus: 3, agility: 6, toughness: 1 },
        subStats: { fitness: 1, cunning: 2, reason: 1, awareness: 4, presence: 1 },
        speed: 30,
        size: 'small',
        equipment: ['Mandibles'],
        abilities: [
            {
                name: 'Hovering Dive',
                cost: '1 AP',
                keywords: [],
                description: 'Fly up to your speed and make a Light attack, then retreat into the air.',
            },
            {
                // Catalog Giant Dragonfly mount special quality, adapted.
                name: 'Tiny Flying Mount',
                cost: null,
                keywords: [],
                description: 'A tiny flying mount; while moving only on the ground, speed is reduced to 5ft.',
            },
        ],
        tactics: 'Never land; harass mounted riders and soft targets from the air.',
    },

    pegasus: {
        id: 'pegasus',
        name: 'Pegasus',
        category: 'mount',
        unitTier: 'heroic',
        dangerLevel: 'D',
        summary: 'Pride of the skies; strikes from altitude and herds threats into the open. Anchored to the catalog Pegasus mount (HP 45, Speed 60ft, Large).',
        // Catalog Pegasus mount main stats.
        mainStats: { power: 4, focus: 4, agility: 5, toughness: 4 },
        subStats: { fitness: 4, cunning: 2, reason: 2, awareness: 4, presence: 4 },
        speed: 60,
        size: 'large',
        equipment: ['Hooves'],
        abilities: [
            {
                name: 'Aerial Strike',
                cost: '1 AP',
                keywords: [],
                description: 'Fly up to your speed and make a Light attack; on hit, the target is pushed back 5ft.',
            },
            {
                // Catalog Pegasus mount special quality, adapted.
                name: 'Flying Mount',
                cost: null,
                keywords: [],
                description: 'Can fly; while flying it may only move in a straight line when making a movement action.',
            },
        ],
        tactics: 'Dive, strike, climb; keep enemies separated from their formation.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // FIENDS (RB L1665: Astra Corruption stage 7 — "replaced by a Fiend")
    // ─────────────────────────────────────────────────────────────────────────
    lesser_fiend: {
        id: 'lesser_fiend',
        name: 'Lesser Fiend',
        category: 'fiend',
        unitTier: 'heroic',
        dangerLevel: 'D',
        summary: 'Minor astra-born demon; the form a corrupted soul takes short of full Fiendhood (RB L1665).',
        // Total 18 = heroic band floor (RB L1646).
        mainStats: { power: 5, focus: 4, agility: 4, toughness: 5 },
        subStats: { fitness: 4, cunning: 3, reason: 3, awareness: 3, presence: 4 },
        equipment: ['Claws', 'Infernal horns'],
        abilities: [
            {
                name: 'Hellfire Touch',
                cost: '1 AP',
                keywords: [],
                description: 'On a Light attack hit, the target catches fire (Burning 1).',
            },
            {
                name: 'Astra Bloom',
                cost: '2 AP',
                keywords: [],
                description: 'All enemies within 10ft gain 1 Astra Corruption exposure.',
            },
        ],
        tactics: 'Burn the formation; expose the healer; retreat through the astra when hurt.',
    },

    astra_fiend: {
        id: 'astra_fiend',
        name: 'Astra Fiend',
        category: 'fiend',
        unitTier: 'boss',
        dangerLevel: 'C',
        summary: 'The catastrophic end state of Astra Corruption: a soul fully consumed by astra, lost and replaced by a Fiend (RB L1665).',
        // Total 22 = boss band floor (RB L1656).
        mainStats: { power: 6, focus: 5, agility: 5, toughness: 6 },
        subStats: { fitness: 6, cunning: 4, reason: 4, awareness: 4, presence: 6 },
        equipment: ['Claws', 'Corrupted plating'],
        abilities: [
            {
                name: 'Corruption Aura',
                cost: null,
                keywords: ['Range: 30ft'],
                description: 'Enemies within 30ft gain 1 Astra Corruption exposure at the end of each combat.',
            },
            {
                name: 'Astra Nova',
                cost: '2 AP, 2 Mana',
                keywords: [],
                description: 'All enemies within 15ft take 2 + Focus true damage.',
            },
        ],
        tactics: 'Stand at the center; let the aura and novas grind the party down before closing.',
    },

    // ─────────────────────────────────────────────────────────────────────────
    // ARMATAE (RB L814: "mindless or unliving... not mounts"; RB L954 pilot)
    // ─────────────────────────────────────────────────────────────────────────
    armata_sentinel: {
        id: 'armata_sentinel',
        name: 'Armata Sentinel',
        category: 'armatae',
        unitTier: 'heroic',
        dangerLevel: 'D',
        summary: 'Piloted iron war machine; mindless and unliving, it holds the line until the hatch is forced open (RB L814, L954).',
        // Total 18 = heroic band floor (RB L1646).
        mainStats: { power: 5, focus: 3, agility: 3, toughness: 7 },
        subStats: { fitness: 6, cunning: 1, reason: 2, awareness: 3, presence: 1 },
        speed: 20,
        size: 'large',
        equipment: ['Iron plating', 'Integrated heavy blade'],
        abilities: [
            {
                name: 'Iron Frame',
                cost: null,
                keywords: [],
                description: 'This unit is mindless and unliving: it cannot be commanded, charmed, or used as a mount.',
            },
            {
                name: 'Lock the Hatch',
                cost: '1 RP',
                keywords: [],
                description: 'While the hatch is sealed, incoming critical hits are downgraded to normal hits.',
            },
        ],
        tactics: 'Hold the chokepoint; never break formation; retreat only when the hatch fails.',
    },

    armata_colossus: {
        id: 'armata_colossus',
        name: 'Armata Colossus',
        category: 'armatae',
        unitTier: 'boss',
        dangerLevel: 'C',
        summary: 'Giant metal colossus with a sealed hatch and a pilot inside; siege weight incarnate (RB L954 GM example).',
        // Total 22 = boss band floor (RB L1656).
        mainStats: { power: 7, focus: 3, agility: 2, toughness: 10 },
        subStats: { fitness: 8, cunning: 1, reason: 2, awareness: 2, presence: 1 },
        speed: 20,
        size: 'huge',
        equipment: ['Iron plating', 'Siege claws'],
        abilities: [
            {
                name: 'Iron Colossus',
                cost: null,
                keywords: [],
                description: 'Mindless and unliving; immune to forced movement against its will.',
            },
            {
                name: 'Siege Slam',
                cost: '2 AP',
                keywords: [],
                description: 'Make a Heavy attack against a target; on hit, everything within 5ft is pushed 5ft.',
            },
        ],
        tactics: 'Advance in a straight line toward the largest formation; slam, stomp, repeat.',
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Lookup helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Get a Lyrian enemy preset by id, bootstrap sourceId, or name
 * (normalized: case/space/dash insensitive — same normalization the legacy
 * 5e helpers use, via fuzzy-enum `normalizeInput`), with a typo-tolerant
 * similarity fallback (>= 0.85) for LLM-driven callers.
 */
const LYRIAN_PRESET_FUZZY_THRESHOLD = 0.85;

export function getLyrianEnemyPreset(id: string): LyrianEnemyPreset | null {
    const normalized = normalizeInput(id);
    for (const preset of Object.values(LYRIAN_ENEMY_PRESETS)) {
        if (normalizeInput(preset.id) === normalized
            || (preset.sourceId !== undefined && normalizeInput(preset.sourceId) === normalized)
            || normalizeInput(preset.name) === normalized) {
            return preset;
        }
    }
    let best: LyrianEnemyPreset | null = null;
    let bestScore = LYRIAN_PRESET_FUZZY_THRESHOLD;
    for (const preset of Object.values(LYRIAN_ENEMY_PRESETS)) {
        for (const candidate of [preset.id, preset.name, preset.sourceId ?? '']) {
            const score = similarity(normalized, normalizeInput(candidate));
            if (score > bestScore) {
                bestScore = score;
                best = preset;
            }
        }
    }
    return best;
}

export interface LyrianEnemyPresetFilter {
    category?: LyrianEnemyCategory;
    unitTier?: LyrianUnitTier;
    dangerLevel?: LyrianDangerLevel;
}

/**
 * List Lyrian enemy presets (roster order), optionally filtered by
 * category / unit tier / danger level.
 */
export function listLyrianEnemyPresets(filter: LyrianEnemyPresetFilter = {}): LyrianEnemyPreset[] {
    return Object.values(LYRIAN_ENEMY_PRESETS).filter(preset =>
        (filter.category === undefined || preset.category === filter.category)
        && (filter.unitTier === undefined || preset.unitTier === filter.unitTier)
        && (filter.dangerLevel === undefined || preset.dangerLevel === filter.dangerLevel),
    );
}

/**
 * Search Lyrian enemy presets by free text (id, name, summary, tactics,
 * category, equipment, ability names/descriptions). Score ladder mirrors
 * the catalog search: exact > prefix > substring > text; ties break by name.
 * Empty query returns the full roster.
 */
export function searchLyrianEnemyPresets(query: string): LyrianEnemyPreset[] {
    const normalizedQuery = normalizeInput(query);
    if (!normalizedQuery) return Object.values(LYRIAN_ENEMY_PRESETS);

    const scored: { preset: LyrianEnemyPreset; score: number }[] = [];
    for (const preset of Object.values(LYRIAN_ENEMY_PRESETS)) {
        const id = normalizeInput(preset.id);
        const name = normalizeInput(preset.name);
        const text = [
            preset.summary,
            preset.tactics,
            preset.category,
            ...preset.equipment,
            ...preset.abilities.map(ability => `${ability.name} ${ability.description}`),
        ].join(' ').toLowerCase();

        let score = 0;
        if (id === normalizedQuery || name === normalizedQuery) score = 100;
        else if (id.startsWith(normalizedQuery) || name.startsWith(normalizedQuery)) score = 80;
        else if (id.includes(normalizedQuery) || name.includes(normalizedQuery)) score = 65;
        else if (text.includes(normalizedQuery)) score = 30;

        if (score > 0) scored.push({ preset, score });
    }
    scored.sort((a, b) => b.score - a.score || a.preset.name.localeCompare(b.preset.name));
    return scored.map(entry => entry.preset);
}

// ─────────────────────────────────────────────────────────────────────────────
// Party Spirit Core scaling generator (RB L1620-1660)
// ─────────────────────────────────────────────────────────────────────────────

export interface LyrianGenerateOptions {
    /** Override the preset's danger level (reported as given). */
    dangerLevel?: LyrianDangerLevel;
    /** Override the preset's unit tier (stat band + AP/RP economy follow). */
    unitTier?: LyrianUnitTier;
    /**
     * Party Spirit Core the enemy is balanced against. Defaults to the
     * given danger level's band floor, else the SC 1000 baseline.
     */
    partySpiritCore?: number;
}

export interface LyrianGeneratedEnemy {
    id: string;
    name: string;
    category: LyrianEnemyCategory;
    unitTier: LyrianUnitTier;
    dangerLevel: LyrianDangerLevel;
    partySpiritCore: number;
    /** +1 per ~800 party SC above the SC 1000 baseline (RB L1634). */
    spiritCoreStatBonus: number;
    /** Tier band floor + spiritCoreStatBonus. */
    mainStatTotal: number;
    mainStats: Record<LyrianMainStat, number>;
    subStats: Record<LyrianSubStat, number>;
    /** Exact derived stats via computeLyrianDerivedStats (P3.2). */
    derived: LyrianDerivedStats;
    equipment: string[];
    abilities: LyrianEnemyAbility[];
    tactics: string;
    summary: string;
}

const LYRIAN_MAIN_STAT_ORDER: LyrianMainStat[] = ['power', 'focus', 'agility', 'toughness'];

/**
 * Distribute `total` main-stat points across the four main stats in
 * proportion to `weights` (the archetype's printed stat profile), using the
 * largest-remainder method with a deterministic tie-break (fraction desc,
 * then fixed stat order). The result sums to exactly `total`.
 */
function distributeLyrianMainStats(
    total: number,
    weights: Record<LyrianMainStat, number>,
): Record<LyrianMainStat, number> {
    const weightSum = LYRIAN_MAIN_STAT_ORDER.reduce(
        (sum, stat) => sum + Math.max(0, weights[stat]), 0,
    );

    const result = { power: 0, focus: 0, agility: 0, toughness: 0 } as Record<LyrianMainStat, number>;
    const fractions: { stat: LyrianMainStat; fraction: number; order: number }[] = [];
    let assigned = 0;

    for (let order = 0; order < LYRIAN_MAIN_STAT_ORDER.length; order += 1) {
        const stat = LYRIAN_MAIN_STAT_ORDER[order];
        const weight = Math.max(0, weights[stat]);
        const exact = weightSum > 0 ? (total * weight) / weightSum : total / LYRIAN_MAIN_STAT_ORDER.length;
        const whole = Math.floor(exact);
        result[stat] = whole;
        assigned += whole;
        fractions.push({ stat, fraction: exact - whole, order });
    }

    let remainder = total - assigned;
    fractions.sort((a, b) => b.fraction - a.fraction || a.order - b.order);
    for (let index = 0; remainder > 0; index = (index + 1) % fractions.length) {
        result[fractions[index].stat] += 1;
        remainder -= 1;
    }
    return result;
}

/**
 * Generate a Lyrian enemy from a template id / name / archetype (category),
 * scaled to the party's Spirit Core.
 *
 * - Stat total = tier band floor (13/18/22) + 1 per ~800 party SC above the
 *   SC 1000 baseline (RB L1634/L1646/L1656), distributed across the four
 *   main stats by the template's archetype weights (largest remainder).
 * - AP/RP economy and derived stats (maxHp, maxMana, evasion, guard,
 *   blockGuard, potency, speed, maxAp, maxRp) come from
 *   computeLyrianDerivedStats with the effective unit tier (grunts: 2 AP /
 *   1 RP; heroic/boss: 4 AP / 2 + Agility RP).
 *
 * Returns null for unknown templates.
 */
export function generateLyrianEnemy(
    templateOrArchetype: string,
    options: LyrianGenerateOptions = {},
): LyrianGeneratedEnemy | null {
    const normalized = normalizeInput(templateOrArchetype);
    const preset = getLyrianEnemyPreset(templateOrArchetype)
        // Archetype fallback: first roster member of the matching category.
        ?? Object.values(LYRIAN_ENEMY_PRESETS).find(candidate => candidate.category === normalized)
        ?? null;
    if (!preset) return null;

    const unitTier = options.unitTier ?? preset.unitTier;
    const budget = LYRIAN_UNIT_TIER_BUDGETS[unitTier];

    const partySpiritCore = options.partySpiritCore
        ?? (options.dangerLevel !== undefined
            ? LYRIAN_DANGER_LEVEL_SC_RANGES[options.dangerLevel].min
            : LYRIAN_BASELINE_PARTY_SPIRIT_CORE);

    const spiritCoreStatBonus = Math.max(0, Math.floor(
        (partySpiritCore - LYRIAN_BASELINE_PARTY_SPIRIT_CORE) / LYRIAN_SPIRIT_CORE_PER_STAT_POINT,
    ));
    const mainStatTotal = budget.baseMainStatTotal + spiritCoreStatBonus;
    const mainStats = distributeLyrianMainStats(mainStatTotal, preset.mainStats);

    const derived = computeLyrianDerivedStats({
        power: mainStats.power,
        focus: mainStats.focus,
        agility: mainStats.agility,
        toughness: mainStats.toughness,
        fitness: preset.subStats.fitness,
        cunning: preset.subStats.cunning,
        reason: preset.subStats.reason,
        awareness: preset.subStats.awareness,
        presence: preset.subStats.presence,
        unitTier,
        baseSpeed: preset.speed,
    });

    return {
        id: preset.id,
        name: preset.name,
        category: preset.category,
        unitTier,
        dangerLevel: options.dangerLevel ?? lyrianDangerLevelForSpiritCore(partySpiritCore),
        partySpiritCore,
        spiritCoreStatBonus,
        mainStatTotal,
        mainStats,
        subStats: { ...preset.subStats },
        derived,
        equipment: [...preset.equipment],
        abilities: preset.abilities.map(ability => ({ ...ability, keywords: [...ability.keywords] })),
        tactics: preset.tactics,
        summary: preset.summary,
    };
}