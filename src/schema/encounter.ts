import { z } from 'zod';

export const ConditionSchema = z.object({
    id: z.string(),
    type: z.string(),
    durationType: z.string(),
    duration: z.number().optional(),
    sourceId: z.string().optional(),
    saveDC: z.number().optional(),
    saveAbility: z.string().optional(),
    ongoingEffects: z.array(z.any()).optional(),
    metadata: z.record(z.string(), z.any()).optional()
});

// CRIT-003: Position schema for spatial combat
export const PositionSchema = z.object({
    x: z.number(),
    y: z.number(),
    z: z.number().optional()
});

export type Position = z.infer<typeof PositionSchema>;

/**
 * Grid bounds schema for spatial validation (BUG-001 fix)
 * Defines the valid coordinate range for an encounter's grid.
 * Default: 0-100 for both axes (101x101 grid)
 */
export const GridBoundsSchema = z.object({
    minX: z.number().default(0),
    maxX: z.number().default(100),
    minY: z.number().default(0),
    maxY: z.number().default(100),
    minZ: z.number().optional(),
    maxZ: z.number().optional()
});

export type GridBounds = z.infer<typeof GridBoundsSchema>;

/**
 * Default grid bounds (101x101 grid from 0-100)
 */
export const DEFAULT_GRID_BOUNDS: GridBounds = {
    minX: 0,
    maxX: 100,
    minY: 0,
    maxY: 100
};

/**
 * Size category for creatures (affects occupied squares)
 * Lyrian Chronicles v0.13.3 (rulebook-0.13.3.md, §Creature Sizes):
 * tiny occupies no space (up to 4 share one square), small/medium 5x5ft,
 * large 10x10ft, huge 15x15ft+. 'gargantuan' is a legacy 5e category kept
 * mapped cleanly (4x4) for existing presets/tokens; Lyrian tops out at huge.
 */
export const SizeCategorySchema = z.enum([
    'tiny',      // 0 space, shares squares (max 4 per square)
    'small',     // 5x5ft, 1 square
    'medium',    // 5x5ft, 1 square
    'large',     // 10x10ft, 2x2 squares
    'huge',      // 15x15ft+, 3x3+ squares
    'gargantuan' // legacy 5e, 4x4 squares (kept for compatibility)
]);

export type SizeCategory = z.infer<typeof SizeCategorySchema>;

/**
 * Lyrian v0.13.3: maximum number of tiny creatures sharing one 5x5ft square.
 * Tiny creatures occupy no space and share with any ally or enemy.
 */
export const MAX_TINY_PER_SQUARE = 4;

/**
 * Get the grid footprint (squares occupied) for a size category
 * Lyrian v0.13.3: tiny occupies NO space (0 — it shares squares instead).
 * @param size The creature's size category
 * @returns Number of squares on each side (e.g., 2 for Large = 2x2; 0 for Tiny)
 */
export function getSizeFootprint(size: SizeCategory): number {
    switch (size) {
        case 'tiny':
            return 0; // occupies no space; shares squares (see MAX_TINY_PER_SQUARE)
        case 'small':
        case 'medium':
            return 1;
        case 'large':
            return 2;
        case 'huge':
            return 3;
        case 'gargantuan':
            return 4;
    }
}

/**
 * Lyrian v0.13.3 squeezing: a creature moving into a space one size smaller
 * than its own footprint treats that space as difficult terrain (2x movement
 * cost). Equal or larger spaces cost normal (1x).
 * @param creatureFootprint Footprint side length of the moving creature
 * @param spaceFootprint Footprint side length of the destination space
 * @returns Movement cost multiplier (2 = difficult terrain, 1 = normal)
 */
export function getSqueezingMovementCost(creatureFootprint: number, spaceFootprint: number): number {
    return spaceFootprint < creatureFootprint ? 2 : 1;
}

export const TokenSchema = z.object({
    id: z.string(),
    name: z.string(),
    initiativeBonus: z.number(),
    initiative: z.number().optional(),  // Rolled initiative value
    isEnemy: z.boolean().optional(),    // Whether this is an enemy
    hp: z.number(),
    maxHp: z.number(),
    conditions: z.array(ConditionSchema),
    position: PositionSchema.optional(), // CRIT-003: Spatial position for movement
    // Phase 4: Movement economy
    movementSpeed: z.number().default(30), // Base speed in feet (6 squares at 5ft/square)
    movementRemaining: z.number().optional(), // Remaining movement this turn
    size: SizeCategorySchema.default('medium'), // Creature size for footprint
    abilityScores: z.object({
        strength: z.number(),
        dexterity: z.number(),
        constitution: z.number(),
        intelligence: z.number(),
        wisdom: z.number(),
        charisma: z.number()
    }).optional(),
    // Combat Stats for Auto-Resolution
    ac: z.number().optional().describe('Armor Class for auto-resolution'),
    attackDamage: z.string().optional().describe('Default attack damage (e.g., "1d6+2")'),
    attackBonus: z.number().optional().describe('Default attack bonus'),
    // Lair-action ownership — must be persisted so loadState can rebuild the
    // LAIR slot in turnOrder (see encounter.repo.ts loadState lookup).
    hasLairActions: z.boolean().optional().describe('Whether this token owns lair actions'),
    // Damage modifiers (HIGH-002) — must persist so post-load attack resolution
    // continues to honor immunities/resistances/vulnerabilities.
    resistances: z.array(z.string()).optional().describe('Damage types dealt at half damage'),
    vulnerabilities: z.array(z.string()).optional().describe('Damage types dealt at double damage'),
    immunities: z.array(z.string()).optional().describe('Damage types ignored entirely')
});

export type Token = z.infer<typeof TokenSchema>;

// CRIT-003: Terrain schema for blocking obstacles
export const TerrainSchema = z.object({
    obstacles: z.array(z.string()).default([]), // "x,y" format for blocking tiles
    difficultTerrain: z.array(z.string()).optional() // Future: 2x movement cost
});

export type Terrain = z.infer<typeof TerrainSchema>;

export const PropSchema = z.object({
    id: z.string(),
    position: z.string(), // "x,y" format
    label: z.string(),
    propType: z.enum(['structure', 'cover', 'climbable', 'hazard', 'interactive', 'decoration']),
    heightFeet: z.number().optional(),
    cover: z.enum(['none', 'half', 'three_quarter', 'full']).optional(),
    climbable: z.boolean().optional(),
    climbDC: z.number().optional(),
    breakable: z.boolean().optional(),
    hp: z.number().optional(),
    currentHp: z.number().optional(),
    description: z.string().optional()
});

export type Prop = z.infer<typeof PropSchema>;

export const EncounterSchema = z.object({
    id: z.string(),
    regionId: z.string().optional(), // Made optional as it might not always be linked to a region
    tokens: z.array(TokenSchema),
    round: z.number().int().min(0),
    activeTokenId: z.string().optional(),
    status: z.enum(['active', 'completed', 'paused']),
    terrain: TerrainSchema.optional(), // CRIT-003: Terrain obstacles
    props: z.array(PropSchema).optional(), // PHASE 1: Improvised props
    gridBounds: GridBoundsSchema.optional(), // BUG-001: Spatial boundary validation
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
});

export type Encounter = z.infer<typeof EncounterSchema>;
