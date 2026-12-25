import { z } from 'zod';
import { LyrianUnitTierSchema, LyrianMainStatsSchema } from './character.js';
import { computeLyrianDerivedStats } from '../engine/lyrian/derived-stats.js';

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

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 — COMBAT PARTICIPANT STATE (P6.1, ADR-006)
// ═══════════════════════════════════════════════════════════════════════════
// Canon (rulebook-0.13.3.md):
//   - "AP or Action Points are what a character uses to act on their turn."
//   - "At the start of combat and at the beginning of each Heroic character's
//     turn, they regain AP up to their max, normally 4 AP."
//   - "RP is only gained at the start of combat. Players and most Heroic
//     enemies have a max RP equal to 2 + Agility."
//   - "Non-heroic characters have a lower max, only 2 AP and 1 RP." (grunts)
//   - Unit tiers: "Bosses, Heroics and Grunts" (Derived Statistics).
//   - Downed at 0 HP / Mortally Wounded at -maxHp; downedCountThisCombat
//     feeds the post-encounter injury table (P6.8 encounter-conclusion).
//   - Defend: "3 AP: Your next basic Dodge or Block before the start of your
//     next turn costs 0 RP." → freeDefenseActive.
//   - Dual Wield: "Once on your turn when making a basic light attack with a
//     One-Handed weapon, you may immediately make another light attack with
//     the second weapon for 0 AP." → dualWieldUsedThisTurn.
//   - Keywords (keywords.json): Stance/Song/Transformation "only 1 active at
//     the same time"; Upkeep cost paid at the start of the turn "If you
//     don't, the effect is terminated"; Secret Art "1 ability with this
//     keyword per encounter"; Miracle "1 Miracle per encounter"; Half Rapid
//     "once on each creature every round".
//
// Every field is OPTIONAL on the wire so pre-Lyrian encounter rows keep
// loading and round-trip losslessly; lyrianParticipantDefaults() materializes
// the tier-correct canon defaults where a participant lacks them.

/** One active Upkeep effect — "pay the cost at the beginning of your turn" or it ends. */
export const LyrianUpkeepSchema = z.object({
    id: z.string(),
    name: z.string(),
    apCost: z.number().optional(),
    manaCost: z.number().optional(),
    rpCost: z.number().optional()
});

export type LyrianUpkeep = z.infer<typeof LyrianUpkeepSchema>;

/**
 * Lyrian encounter phase (P6.2, rulebook-0.13.3.md §Encounter Start):
 * "After the initiative order has been determined characters may use
 * Encounter Start abilities." The Encounter Start phase sits between
 * initiative and Round 1 (one action/ability per character, conflicts
 * resolving highest-initiative-first). 'concluded' is the Encounter
 * Conclusion phase (P6.8 encounter-conclusion). Legacy 5e encounters
 * record no phase.
 */
export const LyrianEncounterPhaseSchema = z.enum(['encounter_start', 'active', 'concluded']);

export type LyrianEncounterPhase = z.infer<typeof LyrianEncounterPhaseSchema>;

/**
 * The Lyrian combat-state field shape. Spread into TokenSchema AND the
 * create_encounter / combat_manage tool participant schemas so callers can
 * supply tier/stats at creation time.
 */
export const LyrianParticipantStateShape = {
    unitTier: LyrianUnitTierSchema.optional()
        .describe('Lyrian unit tier — drives AP/RP ceilings (pc/heroic/boss: 4 AP, 2+Agility RP; grunt: 2 AP, 1 RP)'),
    mainStats: LyrianMainStatsSchema.optional()
        .describe('Lyrian main stats (power/focus/agility/toughness) — source for derived combat defaults'),
    ap: z.number().optional().describe('Current Action Points'),
    maxAp: z.number().optional().describe('Maximum Action Points (default 4; grunt 2)'),
    rp: z.number().optional().describe('Current Reaction Points'),
    maxRp: z.number().optional().describe('Maximum Reaction Points (default 2 + Agility; grunt 1)'),
    mana: z.number().optional().describe('Current mana'),
    maxMana: z.number().optional().describe('Maximum mana (canon: 6 + Power)'),
    tempHp: z.number().optional().describe('Temporary HP (default 0)'),
    evasion: z.number().optional().describe('Effective evasion (canon: 7 + Agility - penalties)'),
    dodgeEvasion: z.number().optional().describe('Evasion against a Dodge reaction (canon: 20 + Agility)'),
    guard: z.number().optional().describe('Guard (canon: equipment Guard + Toughness)'),
    blockGuard: z.number().optional().describe('Guard against a Block reaction (canon: 2 x Toughness + armor/shield block)'),
    armorBlockValue: z.number().optional().describe('Armor Block value contributed to Block reactions'),
    shieldBlockBonus: z.number().optional().describe('Shield block bonus contributed to Block reactions'),
    armorInitPenalty: z.number().optional()
        .describe('Armor initiative penalty subtracted from the Agility initiative bonus (Light 1 / Medium 2 / Heavy 3 / Greatshield 1)'),
    potency: z.number().optional().describe('Potency (canon: 11 + Focus)'),
    speed: z.number().optional().describe('Lyrian movement speed in ft (canon base 20)'),
    draggingAllyId: z.string().nullable().optional()
        .describe('Downed ally being dragged — P6.6 Grab Ally: 1 AP to grab (L834), movement speed halved while held (L550), release 0 AP (L834)'),
    isDowned: z.boolean().optional().describe('Downed at 0 HP (prone; downed-keyword actions only)'),
    isMortallyWounded: z.boolean().optional().describe('Mortally Wounded at -maxHp HP (no actions; dies at encounter end)'),
    isSurprised: z.boolean().optional()
        .describe('Surprise: "considered to have 0 RP until they take their first turn in the battle or are attacked once" (P6.2)'),
    winsInitiativeTies: z.boolean().optional()
        .describe('Wins initiative ties — Fooker\'s Alacrity: "moves first if he ties in initiative" (P6.2)'),
    downedCountThisCombat: z.number().optional().describe('Downing episodes this combat — feeds the injury table'),
    playingDead: z.boolean().optional()
        .describe('Play Dead feigned-death state (P6.8: "ends when you take any action other than Play Dead")'),
    usedAbilitiesThisRound: z.array(z.string()).optional()
        .describe('Ids of abilities used this round (once-per-round abilities)'),
    usedHalfRapidTargets: z.record(z.string(), z.array(z.string())).optional()
        .describe('Half Rapid tracking: abilityId -> creature ids it already hit this round'),
    usedSecretArtThisEncounter: z.boolean().optional()
        .describe('Secret Art: "1 ability with this keyword per encounter"'),
    usedMiracleThisEncounter: z.boolean().optional().describe('Miracle: "1 Miracle per encounter"'),
    usedEncounterStartAction: z.boolean().optional()
        .describe('Encounter Start action allowance burned this encounter — P7.6 stunt cost (canon: "Each character can only use one Encounter Start ability")'),
    usedEncounterConclusionAction: z.boolean().optional()
        .describe('Encounter Conclusion action allowance burned this encounter — P7.6 stunt cost (canon: "Players may use a single Encounter Conclusion action each")'),
    circuitReductionUsed: z.boolean().optional()
        .describe('Circuit: "The first time each combat you use an ability with this keyword, the mana cost is reduced by 1" — true once ANY Circuit-keyword ability has taken its first-use reduction this combat'),
    activeStance: z.string().nullable().optional().describe('Active Stance ability id (only 1 Stance at a time)'),
    activeSong: z.string().nullable().optional().describe('Active Song ability id (only 1 Song at a time)'),
    activeTransformation: z.string().nullable().optional().describe('Active Transformation ability id (only 1 at a time)'),
    activeUpkeeps: z.array(LyrianUpkeepSchema).optional().describe('Active Upkeep effects (paid each turn or they end)'),
    preparedAction: z.record(z.string(), z.unknown()).nullable().optional()
        .describe('Prepared action: declared trigger + action (Prepare)'),
    overwatchCone: z.record(z.string(), z.unknown()).nullable().optional()
        .describe('Overwatch: 90-degree, 90-foot cone until the start of your next turn'),
    freeDefenseActive: z.boolean().optional().describe('Defend active: next basic Dodge/Block costs 0 RP'),
    dualWieldUsedThisTurn: z.boolean().optional().describe('Dual Wield free 0 AP off-hand attack used this turn'),
    // P6.7 — state for the Lyrian basic/stealth/escape/mounted/grunt actions.
    isHiding: z.boolean().optional()
        .describe('Hiding keyword state (Hide/Sneak): enemies cannot see or target; a Hiding attacker marks the Trick Attack'),
    declaredDefense: z.enum(['dodge', 'block']).nullable().optional()
        .describe('Dodge/Block action committed a defense reaction; the next attack against the declarer resolves against it'),
    hunkeredDown: z.boolean().optional()
        .describe('Hunker Down: a nearby low cover is treated as high cover until the start of the next turn'),
    attackedSinceLastTurn: z.boolean().optional()
        .describe('Target of an attack since the end of the last turn — blocks the Hide action'),
    lyrianActionsThisTurn: z.array(z.string()).optional()
        .describe('Lyrian actions taken this turn (Escape Map first-action rule; non-heroic once-per-turn gate)'),
    grapplingTargetId: z.string().nullable().optional()
        .describe('Grapple: the creature this actor is grappling (4 AP + 4 AP Upkeep)'),
    grappledBy: z.string().nullable().optional()
        .describe('Grapple: the creature grappling this actor'),
    grappleEscapePower: z.number().optional()
        .describe('Grapple: accumulated escape power (Power per attempt; escapes at 8)'),
    mountedOnId: z.string().nullable().optional()
        .describe('Mount (P6.10): the mount participant this rider is mounted on'),
    hasRider: z.boolean().optional().describe('Mount participant carrying a rider (an "unused mount" is mountable)'),
    hasEscapedMap: z.boolean().optional()
        .describe('Escaped the battle map — no Encounter Conclusion actions afterwards'),
    // AUDIT-FIX-2 — lore/rules audit findings 3 & 4 (RB L941 / L818).
    injuries: z.array(z.string()).optional()
        .describe('Injuries carried by the participant (injury-table ids; the Laceration source of the P6.8 injury roll)'),
    hasLacerationInjury: z.boolean().optional()
        .describe('Laceration Injury (RB L941): "If you use all of your available AP in a turn you immediately receive 1d6 true damage" — the start-of-turn tick fires on this flag plus a spent AP ledger'),
    spentAllApThisTurn: z.boolean().optional()
        .describe('All available AP spent this turn (Laceration Injury trigger — set when the AP pool reaches 0)'),
    presenceConcealed: z.boolean().optional()
        .describe('Presence Concealment keyword (RB L818): "An enemy in presence concealment always shows as non-heroic" to Aurasense — spirit core 0 for detection'),
    // BM-A4: GM disclosure flag — when the battle-map view hides NPC info
    // (hideNpcInfo), this token still shows its exact stats.
    revealStats: z.boolean().optional()
        .describe('GM-revealed token: show exact stats on player-facing battle-map views even when hideNpcInfo hides NPC info'),
    // Lyrian v0.13.3: granular stat-assessment disclosure (Status Assessment I-III,
    // Lifebeat Sense, Death Perception, Mana Sight, Spiritual Reading, Mystic Eyes,
    // Aurasense, Eagle Potion). Enables health/RP/mana bars (%) and weakness/tier
    // readouts on player-facing views without leaking raw unassessed numbers.
    assessedInfo: z.object({
        hp: z.boolean().optional(),
        rp: z.boolean().optional(),
        mana: z.boolean().optional(),
        weaknesses: z.boolean().optional(),
        unitTier: z.boolean().optional(),
        destructibleParts: z.boolean().optional(),
        sources: z.array(z.string()).optional()
    }).optional()
        .describe('Lyrian v0.13.3 per-layer assessment flags set by Analyze/Assessment abilities until end of combat'),
    // H2-17/H2-20 — token-side derived-stat inputs: the equipment terms the
    // defaults need to mirror the sheet, and starvation (each level -1 to
    // every stat — initiative and defenses drop with it).
    equipmentGuard: z.number().optional()
        .describe('Equipment Guard worn (Light 1 / Medium 2 / Heavy 3 / Greatshield 1) — feeds the defaults Guard'),
    armorEvasionPenalty: z.number().optional()
        .describe('Armor Evasion & Dodge penalty (Light 2 / Medium 4 / Heavy 6 / Greatshield 2) — feeds the defaults Evasion'),
    armorProficient: z.boolean().optional()
        .describe('Armor/shield proficiency (default true): unproficient loses 1 Guard and takes +1 Evasion penalty'),
    starvationLevel: z.number().optional()
        .describe('Starvation level (RB L1522): -1 per level to every stat — the initiative bonus and defenses drop with it (H2-20)')
};

const LyrianParticipantStateSchema = z.object(LyrianParticipantStateShape);

export type LyrianParticipantState = z.infer<typeof LyrianParticipantStateSchema>;

export type LyrianAssessedInfo = NonNullable<LyrianParticipantState['assessedInfo']>;

/** Every Lyrian participant-state key, in schema declaration order. */
export const LYRIAN_PARTICIPANT_STATE_KEYS = [
    'unitTier', 'mainStats', 'ap', 'maxAp', 'rp', 'maxRp', 'mana', 'maxMana',
    'tempHp', 'evasion', 'dodgeEvasion', 'guard', 'blockGuard', 'armorBlockValue',
    'shieldBlockBonus', 'armorInitPenalty', 'potency', 'speed', 'draggingAllyId',
    'isDowned',
    'isMortallyWounded', 'isSurprised', 'winsInitiativeTies',
    'downedCountThisCombat', 'playingDead', 'usedAbilitiesThisRound', 'usedHalfRapidTargets',
    'usedSecretArtThisEncounter', 'usedMiracleThisEncounter',
    'usedEncounterStartAction', 'usedEncounterConclusionAction', 'circuitReductionUsed',
    'activeStance',
    'activeSong', 'activeTransformation', 'activeUpkeeps', 'preparedAction',
    'overwatchCone', 'freeDefenseActive', 'dualWieldUsedThisTurn',
    'isHiding', 'declaredDefense', 'hunkeredDown', 'attackedSinceLastTurn',
    'lyrianActionsThisTurn', 'grapplingTargetId', 'grappledBy', 'grappleEscapePower',
    'mountedOnId', 'hasRider', 'hasEscapedMap',
    'injuries', 'hasLacerationInjury', 'spentAllApThisTurn', 'presenceConcealed',
    'revealStats', 'assessedInfo',
    'equipmentGuard', 'armorEvasionPenalty', 'armorProficient', 'starvationLevel'
] as const satisfies ReadonlyArray<keyof LyrianParticipantState>;

/**
 * Copy the declared Lyrian participant-state fields off an object (present
 * values only). Used by the create_encounter path so tool-supplied
 * tier/stats survive participant construction into the persisted token.
 */
export function lyrianParticipantStateFields(
    participant: LyrianParticipantState
): Partial<LyrianParticipantState> {
    const out: Partial<LyrianParticipantState> = {};
    const src = participant as Record<string, unknown>;
    const dst = out as Record<string, unknown>;
    for (const key of LYRIAN_PARTICIPANT_STATE_KEYS) {
        if (src[key] !== undefined) dst[key] = src[key];
    }
    return out;
}

/**
 * Canon defaults for a Lyrian participant's combat state.
 *
 * Fills every missing field with its rulebook value: tier-correct AP/RP/mana
 * ceilings and evasion/guard/potency/speed derived from mainStats via
 * computeLyrianDerivedStats, empty trackers, false flags, null exclusivity
 * slots. Explicitly supplied values always win, so the helper is idempotent
 * and safe to apply to participants that are already hydrated. Generic over
 * the input so caller-specific fields (id/name/hp/...) survive the fill.
 */
export function lyrianParticipantDefaults<T extends LyrianParticipantState>(
    participant?: T
): T & LyrianParticipantState {
    const p = participant ?? ({} as T);
    const unitTier = p.unitTier ?? 'pc';
    const mainStats = p.mainStats ?? { power: 0, focus: 0, agility: 0, toughness: 0 };
    const derived = computeLyrianDerivedStats({
        power: mainStats.power,
        focus: mainStats.focus,
        agility: mainStats.agility,
        toughness: mainStats.toughness,
        unitTier,
        armorBlockValue: p.armorBlockValue ?? 0,
        shieldBlockBonus: p.shieldBlockBonus ?? 0,
        armorInitPenalty: p.armorInitPenalty ?? 0,
        // H2-17/H2-20: the equipment + starvation terms so a token carrying
        // them materializes the same Guard/Evasion/initiative the sheet
        // would (identical to the prior behavior when they are absent).
        equipmentGuard: p.equipmentGuard ?? 0,
        armorEvasionPenalty: p.armorEvasionPenalty ?? 0,
        armorProficient: p.armorProficient ?? true,
        starvationLevel: p.starvationLevel ?? 0
    });

    return {
        ...p,
        unitTier,
        ap: p.ap ?? derived.maxAp,
        maxAp: p.maxAp ?? derived.maxAp,
        rp: p.rp ?? derived.maxRp,
        maxRp: p.maxRp ?? derived.maxRp,
        mana: p.mana ?? derived.maxMana,
        maxMana: p.maxMana ?? derived.maxMana,
        tempHp: p.tempHp ?? 0,
        evasion: p.evasion ?? derived.evasion,
        dodgeEvasion: p.dodgeEvasion ?? derived.dodgeEvasion,
        guard: p.guard ?? derived.guard,
        blockGuard: p.blockGuard ?? derived.blockGuard,
        armorBlockValue: p.armorBlockValue ?? 0,
        shieldBlockBonus: p.shieldBlockBonus ?? 0,
        armorInitPenalty: p.armorInitPenalty ?? 0,
        potency: p.potency ?? derived.potency,
        speed: p.speed ?? derived.speed,
        draggingAllyId: p.draggingAllyId ?? null,
        isDowned: p.isDowned ?? false,
        isMortallyWounded: p.isMortallyWounded ?? false,
        isSurprised: p.isSurprised ?? false,
        winsInitiativeTies: p.winsInitiativeTies ?? false,
        downedCountThisCombat: p.downedCountThisCombat ?? 0,
        playingDead: p.playingDead ?? false,
        usedAbilitiesThisRound: p.usedAbilitiesThisRound ?? [],
        usedHalfRapidTargets: p.usedHalfRapidTargets ?? {},
        usedSecretArtThisEncounter: p.usedSecretArtThisEncounter ?? false,
        usedMiracleThisEncounter: p.usedMiracleThisEncounter ?? false,
        // P7.6 — encounter-phase action allowances (stunt costs).
        usedEncounterStartAction: p.usedEncounterStartAction ?? false,
        usedEncounterConclusionAction: p.usedEncounterConclusionAction ?? false,
        circuitReductionUsed: p.circuitReductionUsed ?? false,
        activeStance: p.activeStance ?? null,
        activeSong: p.activeSong ?? null,
        activeTransformation: p.activeTransformation ?? null,
        activeUpkeeps: p.activeUpkeeps ?? [],
        preparedAction: p.preparedAction ?? null,
        overwatchCone: p.overwatchCone ?? null,
        freeDefenseActive: p.freeDefenseActive ?? false,
        dualWieldUsedThisTurn: p.dualWieldUsedThisTurn ?? false,
        // P6.7 — Lyrian basic/stealth/escape/mounted/grunt action state.
        isHiding: p.isHiding ?? false,
        declaredDefense: p.declaredDefense ?? null,
        hunkeredDown: p.hunkeredDown ?? false,
        attackedSinceLastTurn: p.attackedSinceLastTurn ?? false,
        lyrianActionsThisTurn: p.lyrianActionsThisTurn ?? [],
        grapplingTargetId: p.grapplingTargetId ?? null,
        grappledBy: p.grappledBy ?? null,
        grappleEscapePower: p.grappleEscapePower ?? 0,
        mountedOnId: p.mountedOnId ?? null,
        hasRider: p.hasRider ?? false,
        hasEscapedMap: p.hasEscapedMap ?? false,
        // AUDIT-FIX-2 — lore/rules audit defaults (RB L941 / L818).
        injuries: p.injuries ?? [],
        hasLacerationInjury: p.hasLacerationInjury ?? false,
        spentAllApThisTurn: p.spentAllApThisTurn ?? false,
        presenceConcealed: p.presenceConcealed ?? false,
        // BM-A4: GM disclosure flag — materialized like every other declared
        // state key so a persisted row round-trips it losslessly.
        revealStats: p.revealStats ?? false
    } as T & LyrianParticipantState;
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
    movementSpeed: z.number().default(20), // Base speed in feet — Lyrian canon 20ft (4 squares at 5ft/square); 5e legacy 30ft (6 squares)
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
    /**
     * @deprecated 5e Armor Class — Lyrian resolution uses evasion/guard (P6.1).
     * Kept at P12.4: the attack resolver's legacy fallback (combat-handlers.ts) + encounter.repo persistence read it.
     */
    ac: z.number().optional().describe('Armor Class for auto-resolution'),
    attackDamage: z.string().optional().describe('Default attack damage (e.g., "1d6+2")'),
    attackBonus: z.number().optional().describe('Default attack bonus'),
    // Lair-action ownership — must be persisted so loadState can rebuild the
    // LAIR slot in turnOrder (see encounter.repo.ts loadState lookup).
    /** @deprecated 5e lair actions. Kept at P12.4: encounter.repo.ts loadState LAIR-slot rebuild + combat-handlers.ts state read it. */
    hasLairActions: z.boolean().optional().describe('Whether this token owns lair actions'),
    // Damage modifiers (HIGH-002) — must persist so post-load attack resolution
    // continues to honor immunities/resistances/vulnerabilities.
    resistances: z.array(z.string()).optional().describe('Damage types dealt at half damage'),
    vulnerabilities: z.array(z.string()).optional().describe('Damage types dealt at double damage'),
    immunities: z.array(z.string()).optional().describe('Damage types ignored entirely'),
    // BM-A1: token visual identity — carried from the character sheet into
    // the encounter token. Optional so pre-BM-A1 tokens keep loading.
    tokenImageUrl: z.string().optional().describe('Custom portrait/token image URL for this token'),
    tokenColor: z.string().optional().describe('Token color override (hex #RRGGBB, e.g. #3b82f6)'),
    tokenLabel: z.string().optional().describe('Short token label override (1-4 chars, e.g. "KI", "HF")'),
    ownerDiscordId: z.string().optional().describe('Discord user ID of the player owning this token'),
    // P6.1: Lyrian Chronicles v0.13.3 combat state — first-class participant
    // resources/trackers. Optional on the wire (pre-Lyrian rows keep loading);
    // see lyrianParticipantDefaults() for the canon default materialization.
    ...LyrianParticipantStateShape
});

export type Token = z.infer<typeof TokenSchema>;

// CRIT-003: Terrain schema for blocking obstacles
export const TerrainSchema = z.object({
    obstacles: z.array(z.string()).default([]), // "x,y" format for blocking tiles
    difficultTerrain: z.array(z.string()).optional() // Future: 2x movement cost
});

export type Terrain = z.infer<typeof TerrainSchema>;

/**
 * P6.6: Lyrian cover tiers (rulebook-0.13.3.md L680-686): Low (+4 Evasion),
 * High (+6 Evasion, +1 Guard), Full (blocks Line of Sight — "cannot be
 * targeted"). `none` is the no-cover state, not one of the three categories.
 */
export const LyrianCoverTierSchema = z.enum(['none', 'low', 'high', 'full']);

export type LyrianCoverTier = z.infer<typeof LyrianCoverTierSchema>;

/**
 * Cover values accepted on props: the Lyrian tiers plus the transitional
 * legacy 5e aliases (`half`/`three_quarter`) that old map fixtures still
 * carry — normalized by lyrian-movement.ts (half → low, three_quarter →
 * high). Kept at P12.4: normalizeLyrianCoverTier + combat-lyrian-actions.ts
 * still consume the aliases.
 */
export const PropCoverTierSchema = z.enum([
    'none', 'low', 'high', 'full', 'half', 'three_quarter'
]);

export const PropSchema = z.object({
    id: z.string(),
    position: z.string(), // "x,y" format
    label: z.string(),
    propType: z.enum(['structure', 'cover', 'climbable', 'hazard', 'interactive', 'decoration']),
    heightFeet: z.number().optional(),
    cover: PropCoverTierSchema.optional(),
    climbable: z.boolean().optional(),
    climbDC: z.number().optional(),
    breakable: z.boolean().optional(),
    hp: z.number().optional(),
    currentHp: z.number().optional(),
    description: z.string().optional()
});

export type Prop = z.infer<typeof PropSchema>;

/**
 * BM-A1: encounter battle-map background identity. `source` records where
 * the image came from (module-provided, generated, or procedural);
 * url/assetId resolve it, prompt/biome/seed regenerate it, and `version`
 * invalidates caches when the background shape changes. Optional end-to-end
 * so pre-BM-A1 encounter rows keep loading unchanged.
 */
export const EncounterMapBackgroundSchema = z.object({
    source: z.enum(['module', 'generated', 'procedural']),
    url: z.string().optional(),
    assetId: z.string().optional(),
    prompt: z.string().optional(),
    biome: z.string().optional(),
    seed: z.string().optional(),
    version: z.number().int().min(1).default(1)
});

export type EncounterMapBackground = z.infer<typeof EncounterMapBackgroundSchema>;

/**
 * BM-A5: semi-transparent battle-map overlay — an AoE / aura / hazard / zone
 * marker the GM stamps on grid cells. `tiles` accepts {x,y} objects OR "x,y"
 * strings (the terrain convention); the combat_map add_overlay action expands
 * circle/rect shapes and lists "x,y" tiles, persisting normalized {x,y}
 * objects. Optional end-to-end so pre-BM-A5 encounter rows keep loading.
 */
export const BattleMapOverlaySchema = z.object({
    id: z.string(),
    label: z.string().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color must be hex #RRGGBB (e.g. #ef4444)'),
    opacity: z.number().min(0.1).max(0.8).default(0.35),
    tiles: z.array(z.union([
        z.object({ x: z.number(), y: z.number() }),
        z.string()
    ])),
    kind: z.enum(['aoe', 'aura', 'hazard', 'zone', 'custom']).optional()
});

export type BattleMapOverlay = z.infer<typeof BattleMapOverlaySchema>;

export const EncounterSchema = z.object({
    id: z.string(),
    regionId: z.string().optional(), // Made optional as it might not always be linked to a region
    tokens: z.array(TokenSchema),
    round: z.number().int().min(0),
    activeTokenId: z.string().optional(),
    status: z.enum(['active', 'completed', 'paused']),
    // Ponytail #3: the ruleset persists with the encounter row so an
    // AP/RP-only Lyrian encounter (no mainStats, default unit tier) reloads
    // as Lyrian instead of silently re-detecting as legacy.
    ruleset: z.enum(['lyrian', 'legacy']).optional()
        .describe('P6.2 ruleset — persisted across save/load (EncounterRepository)'),
    // BM-A1: battle-map background identity — persisted with the encounter
    // row (encounters.map_background) and carried in CombatState so
    // snapshot()/restore() rewind background changes on rollback.
    mapBackground: EncounterMapBackgroundSchema.optional()
        .describe('BM-A1: battle-map background identity (source, url/assetId, prompt/biome/seed, version)'),
    terrain: TerrainSchema.optional(), // CRIT-003: Terrain obstacles
    props: z.array(PropSchema).optional(), // PHASE 1: Improvised props
    gridBounds: GridBoundsSchema.optional(), // BUG-001: Spatial boundary validation
    // BM-A5: semi-transparent AoE/aura/hazard/zone overlays stamped on grid
    // cells — persisted with the encounter row (encounters.overlays) and
    // carried in CombatState so snapshot()/restore() rewind overlay changes
    // on rollback.
    overlays: z.array(BattleMapOverlaySchema).optional()
        .describe('BM-A5: battle-map overlays (semi-transparent AoE/aura/hazard/zone markers with hex color + opacity)'),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
});

export type Encounter = z.infer<typeof EncounterSchema>;
