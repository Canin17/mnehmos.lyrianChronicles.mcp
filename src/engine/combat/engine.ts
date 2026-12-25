import { CombatRNG, type CheckResult, type DamageResult } from './rng.js';
import { type Condition, ConditionType, DurationType, type Ability, CONDITION_EFFECTS } from './conditions.js';

import {
    type SizeCategory, type GridBounds, lyrianParticipantDefaults,
    type EncounterMapBackground,
    type BattleMapOverlay,
    type LyrianEncounterPhase, type LyrianParticipantState, type LyrianUpkeep
} from '../../schema/encounter.js';
import {
    LYRIAN_ENCOUNTER_START_KEYWORD,
    LYRIAN_ENCOUNTER_START_MAX_ITEMS,
    LYRIAN_SURPRISE_INITIATIVE_BONUS,
    compareLyrianParticipants,
    detectLyrianRuleset,
    lyrianInitiativeBonus,
    type LyrianEncounterStartAction,
    type LyrianEncounterStartDeclaration,
    type LyrianEncounterStartResult
} from './lyrian-initiative.js';
import {
    tickStartOfTurnConditions,
    tickEndOfTurnConditions,
    applyLyrianCondition as applyLyrianConditionPure,
    removeLyrianCondition as removeLyrianConditionPure,
    clearBurningAction as clearBurningActionPure,
    type ActiveLyrianCondition,
    type LyrianConditionApplyInput,
    type LyrianConditionApplyResult,
    type LyrianConditionClearBurningOptions,
    type LyrianConditionClearBurningResult,
    type LyrianConditionId,
    type LyrianConditionRemoveOptions,
    type LyrianConditionRemoveResult,
    type LyrianConditionRng,
    type LyrianConditionTickActor,
    type LyrianConditionTickResourceModifiers,
    type LyrianConditionTickResult
} from './lyrian-conditions.js';
import {
    evaluateDownedState,
    resolveDownedAction,
    LYRIAN_DOWNED_ACTIONS,
    type DownedActionEffects,
    type LyrianCombatStatus,
    type LyrianDownedAction
} from './encounter-conclusion.js';
import {
    LYRIAN_DEFAULT_SPEED_FT,
    LYRIAN_RELEASE_ALLY_AP_COST,
    LYRIAN_STAND_AP_COST,
    computeLyrianDraggedSpeed,
    getLyrianCoverDefense,
    resolveLyrianFall,
    resolveLyrianGrabAlly,
    resolveLyrianJump,
    resolveLyrianMove,
    resolveLyrianWallSlam,
    type LyrianCoverDefenseResult,
    type LyrianFallResult,
    type LyrianGrabAllyRejection,
    type LyrianMoveOccupant,
    type LyrianMoveRejection,
    type LyrianWallSlamResult
} from './lyrian-movement.js';
import { findLyrianAbility } from '../../content/lyrian-catalog.js';

/**
 * AUDIT P0-1: the movement seed for a participant's movementRemaining.
 *
 * Lyrian encounters seed from the Lyrian derived `speed` (canon default
 * LYRIAN_DEFAULT_SPEED_FT = 20 ft), preferring it over the legacy 5e
 * `movementSpeed`. Legacy encounters keep `movementSpeed ?? 30` so the 5e
 * tests stay green.
 */
export function lyrianAwareMovementSeed(
    p: { speed?: number; movementSpeed?: number },
    lyrian: boolean | undefined
): number {
    return lyrian
        ? (p.speed ?? p.movementSpeed ?? LYRIAN_DEFAULT_SPEED_FT)
        : (p.movementSpeed ?? 30);
}

/**
 * Character interface for combat participants
 *
 * D&D 5e legendary creature properties:
 * - legendaryActions: Total actions available (usually 3)
 * - legendaryActionsRemaining: Actions left this round (resets at start of their turn)
 * - legendaryResistances: Total resistances (usually 3/day)
 * - legendaryResistancesRemaining: Resistances left (does NOT reset between rounds)
 * - hasLairActions: Whether this creature can use lair actions on initiative 20
 *
 * Spatial combat properties (Phase 1-4):
 * - position: Current grid position
 * - movementSpeed: Base speed in feet (default 20, Lyrian canon; 5e legacy 30)
 * - movementRemaining: Remaining movement this turn
 * - size: Creature size category (affects footprint)
 *
 * Lyrian Chronicles v0.13.3 (P6.1):
 * - Lyrian combat state (unitTier, AP/RP/mana, defenses, downed lifecycle,
 *   exclusivity slots, per-round/per-encounter trackers) is first-class via
 *   LyrianParticipantState. CombatEngine initializes it in startEncounter /
 *   addParticipants, regains AP at turn start, and the EncounterRepository
 *   persists it losslessly in the tokens JSON.
 *
 * Lyrian Chronicles v0.13.3 (P6.2):
 * - Initiative is a 1d4 + bonus roll (Agility - armorInitPenalty) with tier
 *   tie-breaks, Surprise (+1 initiative / 0 RP until first turn or attacked),
 *   First Shot top placement, and an Encounter Start phase (Delay /
 *   Unsheathe / class abilities) in Lyrian mode — auto-detected from
 *   Lyrian participant fields or set explicitly. Legacy 5e encounters keep
 *   1d20 + id tiebreak + LAIR — kept at P12.4: the legacy encounter path.
 *
 * Lyrian Chronicles v0.13.3 (P6.3):
 * - AP/RP turn economy: AP regains at the start of each turn up to the
 *   tier-correct max ("regain AP up to their max, normally 4 AP"; grunt 2),
 *   modified by the P6.9 start-of-turn condition tick (Daze regen penalty,
 *   Stun zeroing). RP is set ONLY at combat start (or restored after
 *   Surprise) and NEVER regenerates. Each round is 10 seconds
 *   (LYRIAN_ROUND_DURATION_SECONDS). Start of turn resets the per-round
 *   ability trackers and the per-turn windows (Defend / Dual Wield /
 *   Overwatch), processes active Upkeeps (pay from the refreshed pools or
 *   drop), and ticks the P6.9 conditions at Lyrian turn boundaries.
 */
export interface CombatParticipant extends LyrianParticipantState {
    id: string;
    name: string;
    initiativeBonus: number;
    initiative?: number;  // Rolled initiative value (set when encounter starts)
    isEnemy?: boolean;    // Whether this is an enemy (for turn automation)
    hp: number;
    maxHp: number;
    conditions: Condition[];
    /**
     * P6.3: Lyrian condition instances (P6.9 engine state) — the
     * start/end-of-turn ticks (tickStartOfTurnConditions /
     * tickEndOfTurnConditions) run on these at Lyrian turn boundaries.
     * Engine-only: persists losslessly through the EncounterRepository
     * tokens JSON (the saveState/loadState raw-JSON path); the
     * EncounterSchema create path strips undeclared keys (conditions start
     * empty at creation, so nothing is lost there).
     */
    lyrianConditions?: ActiveLyrianCondition[];
    position?: { x: number; y: number; z?: number };  // CRIT-003: Spatial position
    // Phase 4: Movement economy
    movementSpeed?: number;       // Base speed in feet (default 20, Lyrian canon; 5e legacy 30)
    movementRemaining?: number;   // Remaining movement this turn (in feet)
    size?: SizeCategory;          // Creature size for footprint calculation
    hasDashed?: boolean;          // Whether dash action was used this turn
    // HIGH-002: Damage modifiers
    resistances?: string[];    // Damage types that deal half damage
    vulnerabilities?: string[]; // Damage types that deal double damage
    immunities?: string[];      // Damage types that deal no damage
    // HIGH-003: Opportunity attack tracking
    /** @deprecated 5e reaction economy — Lyrian reactions spend RP (P6.1). Kept at P12.4: validateActionEconomy/commitAction + resetTurnResources still read/write it; combat-rules/combat-integrity tests pin it. */
    reactionUsed?: boolean;    // Whether reaction has been used this round
    hasDisengaged?: boolean;   // Whether creature took disengage action this turn
    // ACTION ECONOMY
    /** @deprecated 5e action economy — Lyrian spends AP/RP (P6.1). Kept at P12.4: validateActionEconomy/commitAction + resetTurnResources + the dash path still read/write it; combat-rules tests pin it. */
    actionUsed?: boolean;          // Has used main Action this turn
    /** @deprecated 5e action economy — Lyrian spends AP/RP (P6.1). Kept at P12.4: validateActionEconomy/commitAction + resetTurnResources still read/write it. */
    bonusActionUsed?: boolean;     // Has used Bonus Action this turn
    /** Kept at P12.4: the Bonus Action Spell rule — validateActionEconomy + commitAction read/write it (legacy 5e path). */
    spellsCast?: {                 // Track spells cast this turn for Bonus Action Rule
        action?: number;           // Level of spell cast as Action
        bonus?: number;            // Level of spell cast as Bonus Action
        reaction?: number;         // Level of spell cast as Reaction
    };
    // LEGENDARY CREATURE SUPPORT
    /** @deprecated 5e legendary actions. Kept at P12.4: engine useLegendaryAction/canUseLegendaryAction + startEncounter init + character.repo.ts/npc-manage.ts persistence read it. */
    legendaryActions?: number;           // Total legendary actions per round (usually 3)
    /** @deprecated 5e legendary actions. Kept at P12.4: useLegendaryAction/resetLegendaryActions read/write it; startEncounter seeds it from legendaryActions. */
    legendaryActionsRemaining?: number;  // Remaining legendary actions this round
    /** @deprecated 5e legendary resistances. Kept at P12.4: engine useLegendaryResistance + character.repo.ts persistence read it. */
    legendaryResistances?: number;       // Total legendary resistances (usually 3/day)
    /** @deprecated 5e legendary resistances. Kept at P12.4: useLegendaryResistance reads/writes it. */
    legendaryResistancesRemaining?: number; // Remaining legendary resistances
    /** @deprecated 5e lair actions. Kept at P12.4: legacy LAIR initiative — startEncounter LAIR slot + encounter.repo.ts lair-owner detection + combat-handlers.ts state still read it; lyrian-initiative/combat-action tests pin the round-trip. */
    hasLairActions?: boolean;            // Can use lair actions on initiative 20
    abilityScores?: {
        strength: number;
        dexterity: number;
        constitution: number;
        intelligence: number;
        wisdom: number;
        charisma: number;
    };
    // MED-003: Death Saving Throw tracking
    /** @deprecated 5e death saves — Lyrian uses Downed/Mortally Wounded (P6.1). Kept at P12.4: rollDeathSavingThrow/applyDamageAtZeroHp still read/write it; expanded-features tests pin it. */
    deathSaveSuccesses?: number;  // 0-3, 3 = stabilized
    /** @deprecated 5e death saves — Lyrian uses Downed/Mortally Wounded (P6.1). Kept at P12.4: rollDeathSavingThrow/applyDamageAtZeroHp still read/write it; expanded-features tests pin it. */
    deathSaveFailures?: number;   // 0-3, 3 = dead
    /** @deprecated 5e death saves — Lyrian uses Downed/Mortally Wounded (P6.1). Kept at P12.4: rollDeathSavingThrow + the combat-handlers.ts stabilize flow still read/write it. */
    isStabilized?: boolean;       // Unconscious but won't die
    /** @deprecated 5e death saves — Lyrian uses Downed/Mortally Wounded (P6.1). Kept at P12.4: legacy death saves AND the Lyrian downed lifecycle share it — applyLyrianDownedTransitions writes it for grunt instant death; combat-handlers/combat-manage read it. */
    isDead?: boolean;             // Permanently defeated
    /** RB L570: single melee attack after moving out of cover retains stealth/Trick Attack unless spotted by Overwatch. */
    stealthMeleeWindow?: boolean;
    /** RB L1227 Dueling Weapons: single-target non-Heavy attack counter for the current turn. */
    duelingTargetId?: string | null;
    duelingCount?: number;
    /** RB L1227 Small Weapons (Hidden Weapon): 1/combat Trick Attack on draw. */
    smallWeaponTrickUsedThisCombat?: boolean;
    // COMBAT STATS (Auto-resolution)
    /**
     * Armor Class. Used by the attack resolver. If omitted, the engine falls
     * back to a derived value (10 + initiativeBonus/2) for legacy compatibility.
     * @deprecated 5e Armor Class — Lyrian resolution uses evasion/guard (P6.1). Kept at P12.4: legacy 5e attack resolution (combat-handlers.ts d20+bonus vs AC) + creature presets still read it.
     */
    ac?: number;
    attackDamage?: string;     // Default attack damage (e.g., "1d6+2")
    attackBonus?: number;      // Default attack bonus used if none provided
}

/**
 * Combat state tracking
 */
export interface CombatState {
    participants: CombatParticipant[];
    turnOrder: string[]; // IDs in initiative order (may include 'LAIR' for lair actions)
    currentTurnIndex: number;
    round: number;
    terrain?: {  // CRIT-003: Terrain configuration
        obstacles: string[];  // "x,y" format blocking tiles
        difficultTerrain?: string[];
        water?: string[];  // Water terrain (streams, rivers)
    };
    props?: Array<{  // Improvised props/objects (trees, ladders, buildings, etc.)
        id: string;
        position: string;  // "x,y" format
        label: string;     // Free-text label
        propType: 'structure' | 'cover' | 'climbable' | 'hazard' | 'interactive' | 'decoration';
        heightFeet?: number;
        // P6.6: Lyrian cover tiers (low/high/full) — legacy 5e half/
        // three_quarter kept as transitional aliases (kept at P12.4:
        // normalizeLyrianCoverTier + combat-lyrian-actions.ts still consume
        // them; old map fixtures carry 5e values).
        cover?: 'none' | 'low' | 'high' | 'full' | 'half' | 'three_quarter';
        climbable?: boolean;
        climbDC?: number;
        breakable?: boolean;
        hp?: number;
        currentHp?: number;
        description?: string;
    }>;
    gridBounds?: GridBounds;   // Phase 2: Spatial boundary validation (BUG-001 fix)
    /**
     * BM-A1: battle-map background identity for this encounter. Persisted
     * with the encounter row (encounters.map_background, EncounterRepository)
     * and part of the engine state — snapshot()/restore() clone the whole
     * state, so a rolled-back call rewinds background changes cleanly.
     */
    mapBackground?: EncounterMapBackground;
    /**
     * BM-A5: semi-transparent battle-map overlays (AoE/aura/hazard/zone
     * markers stamped on grid cells) for this encounter. Persisted with the
     * encounter row (encounters.overlays, EncounterRepository) and part of
     * the engine state — snapshot()/restore() clone the whole state, so a
     * rolled-back call rewinds overlay changes cleanly.
     */
    overlays?: BattleMapOverlay[];
    hasLairActions?: boolean;  // Whether any participant has lair actions
    lairOwnerId?: string;      // ID of the creature that owns the lair
    /**
     * P6.2: ruleset this encounter runs under — auto-detected from Lyrian
     * participant fields at startEncounter unless an explicit mode is given.
     * Persisted encounters re-detect on load (EncounterRepository.loadState).
     */
    ruleset?: 'lyrian' | 'legacy';
    /**
     * P6.2: Lyrian encounter phase. Lyrian encounters open in
     * 'encounter_start' (Encounter Start actions before Round 1, one per
     * character); legacy encounters record no phase.
     */
    phase?: LyrianEncounterPhase;
    /**
     * P6.2: Encounter Start declarations, keyed by participant id —
     * "Each character can only use one Encounter Start ability".
     */
    encounterStartDeclarations?: Record<string, LyrianEncounterStartDeclaration>;
    /**
     * Progressive combat reaction gate (canon: "After seeing the damage, the
     * defender may choose how they wish to react to the attack"). Defaults to
     * true for PC defenders with affordable RP and no pre-declared reaction;
     * callers can pass `progressiveReactions: false` or `skipReactionWindow: true`
     * to resolve immediately.
     */
    progressiveReactions?: boolean;
    /** Open attacks awaiting a defender's RP / Guard / Dodge reaction decision. */
    pendingAttacks?: PendingLyrianAttack[];
}

export interface PendingLyrianAttack {
    id: string;
    kind?: 'attack' | 'push' | 'ability_attack';
    actionName: string;
    attackerId: string;
    attackerName: string;
    targetId: string;
    targetName: string;
    attackType: 'light' | 'heavy' | 'precise';
    isTwoHandedMelee: boolean;
    damageType: string;
    keywords: Record<string, boolean | number | undefined>;
    damageProfile?: {
        dice: string | null;
        diceCount: number;
        diceSides: number;
        powerMultiplier: number;
        flatDamage: number;
        formula: string;
    };
    apSpent: number;
    rpSpent: number;
    trickAttack: boolean;
    reactionRpCost: number;
    accuracyRoll: number;
    accuracyBonus: number;
    damageBonus: number;
    attackerPower: number;
    attackerFocus: number;
    /** Exact raw dice rolls captured at roll time so defender sees the real damage before reacting. */
    damageDice: number[];
    rawDamageTotal: number;
    damageFormula: string;
    effectiveEvasion: number;
    dodgeEvasion: number;
    effectiveGuard: number;
    blockGuard: number;
    inFullCover: boolean;
    coverCanon: string | null;
    defenderDr: number;
    defenderDrNote: string | null;
    targetWasDowned: boolean;
    meleeOpportunityAttackers: string[];
    hitIfNoReaction: boolean;
    hitIfDodge: boolean;
    criticalIfNoReaction: boolean;
    createdAtRound: number;
    // Weapon passive & combat-rule metadata frozen at roll time
    weaponGroup?: string;
    nonLethal?: boolean;
    isSetOfMissiles?: boolean;
    wildSwingDamage?: number;
    hollowBlowBonus?: number;
    overpowerCritDice?: '1d4' | '1d12';
    // Optional Push pending-resist metadata (RB L854)
    pushDestination?: { x: number; y: number; z?: number };
    // Optional use_ability metadata (for refunds & follow-up reporting)
    abilityMeta?: { abilityName: string; familyKey?: string; manaSpent: number };
}

/**
 * Result of a combat action with full transparency
 */
export interface CombatActionResult {
    type: 'attack' | 'heal' | 'damage' | 'save';
    actor: { id: string; name: string };
    target: { id: string; name: string; hpBefore: number; hpAfter: number; maxHp: number };
    
    // Attack specifics (if type === 'attack')
    attackRoll?: CheckResult;
    damage?: number;
    damageRolls?: number[];  // Individual damage dice
    
    // Heal specifics (if type === 'heal')
    healAmount?: number;
    
    // Status
    success: boolean;
    defeated: boolean;
    message: string;
    detailedBreakdown: string;
}

/**
 * Result of a legendary action use
 */
export interface LegendaryActionResult {
    success: boolean;
    remaining: number;
    error?: string;
}

/**
 * Result of a legendary resistance use
 */
export interface LegendaryResistanceResult {
    success: boolean;
    remaining: number;
    error?: string;
}

/**
 * MED-003: Result of a death saving throw
 */
export interface DeathSaveResult {
    roll: number;           // d20 result
    isNat20: boolean;       // Regain 1 HP
    isNat1: boolean;        // Counts as 2 failures
    success: boolean;       // 10+ = success
    successes: number;      // Total successes (0-3)
    failures: number;       // Total failures (0-3)
    isStabilized: boolean;  // 3 successes
    isDead: boolean;        // 3 failures
    regainedHp: boolean;    // Nat 20 - character is conscious again
}

export interface EventEmitter {
    publish(topic: string, payload: any): void;
}

/**
 * P6.2: Lyrian encounter setup for startEncounter — surprise round and
 * First Shot placement (P5.3 skill-encounter pattern: mutually exclusive;
 * unknown actor ids throw).
 */
export interface LyrianEncounterSetupInput {
    /** Explicit ruleset; default: auto-detect from Lyrian participant fields. */
    ruleset?: 'lyrian' | 'legacy';
    /** GM ruling on who is surprised ("All characters who are not surprised gain a +1 to their initiative."). */
    surprise?: {
        surprisedActorIds?: string[];
        /** "the character that triggers the combat (by firing the first shot for example) gets placed at the top of the initiative order" */
        triggeredByActorId?: string;
    };
    /** "In such a standoff ... that character does automatically get placed at the top of the initiative order." */
    firstShotActorId?: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// P6.6 — Lyrian tactical movement: action options + engine results
// (rules live in lyrian-movement.ts; these are the engine-side wiring)
// ═══════════════════════════════════════════════════════════════════════════

export interface LyrianMoveActionOptions {
    /** Declared movement distance in ft. */
    distanceFt: number;
    /** Difficult-terrain portion of the distance — counts double (L532). */
    difficultTerrainFt?: number;
    /**
     * Squares traversed (start square excluded, destination LAST). Occupancy
     * is derived from engine state per square: non-tiny enemies block the
     * path and the destination (L536; tiny sharing P2.3).
     */
    pathSquares?: Array<{ x: number; y: number }>;
    /** Destination — updates the actor position (and drags a held ally along, L834). */
    targetPosition?: { x: number; y: number };
}

export interface LyrianMoveActionResult {
    ok: boolean;
    /** Rejection details (pure resolver) or a lookup failure. */
    error?: string;
    reason?: LyrianMoveRejection;
    /** AP spent (0 when rejected). */
    apSpent: number;
    apRemaining: number | null;
    effectiveDistanceFt: number;
    effectiveSpeedFt: number;
    /** True when a prone mover may still reposition via Crawl (2 AP, 5ft, L824). */
    crawlAvailable: boolean;
    /** True when targetPosition was applied. */
    moved: boolean;
    position?: { x: number; y: number };
    draggedAllyId: string | null;
    /** Enemy ids that may make opportunity attacks off the new position (L538). */
    opportunityAttackers: string[];
}

export interface LyrianJumpActionOptions {
    /** Athletics skill-check value — the jump distance in ft (L542). */
    athleticsFt: number;
    /** Distance moved before the jump — ≥5ft earns the +10ft run-up bonus (L542). */
    movedBeforeJumpFt?: number;
    /** Destination — updates the actor position. */
    targetPosition?: { x: number; y: number };
}

export interface LyrianJumpActionResult {
    ok: boolean;
    error?: string;
    jumpDistanceFt: number;
    runUpBonusFt: number;
    hasRunUp: boolean;
    apSpent: number;
    apRemaining: number | null;
    moved: boolean;
    position?: { x: number; y: number };
    opportunityAttackers: string[];
}

export interface LyrianFallActionOptions {
    /** Fall distance in ft. */
    fallFt: number;
    /** "they treat the fall as being 30ft lower than it actually is" (L546). */
    intentionalJump?: boolean;
    rollDie?: () => number;
    seed?: string;
    /** Injectable raw [0,1) roller; defaults to the encounter's seeded stream. */
    random?: () => number;
}

export interface LyrianFallActionResult {
    ok: boolean;
    error?: string;
    /** The resolved fall (null on a lookup failure). */
    fall: LyrianFallResult | null;
    hpBefore: number;
    hpAfter: number;
    prone: boolean;
}

export interface LyrianWallSlamActionOptions {
    /** Distance the ability pushes/knocks the target back, in ft. */
    knockbackFt: number;
    /** Space available before the wall/obstacle/creature, in ft. */
    spaceAvailableFt: number;
    /** Position after the moved portion — min(knockback, space). */
    toPosition?: { x: number; y: number };
    rollDie?: () => number;
    seed?: string;
    /** Injectable raw [0,1) roller; defaults to the encounter's seeded stream. */
    random?: () => number;
}

export interface LyrianWallSlamActionResult {
    ok: boolean;
    error?: string;
    /** The resolved slam (null on a lookup failure). */
    slam: LyrianWallSlamResult | null;
    hpBefore: number;
    hpAfter: number;
    prone: boolean;
    moved: boolean;
    position?: { x: number; y: number };
}

export interface LyrianGrabAllyActionResult {
    ok: boolean;
    error?: string;
    reason?: LyrianGrabAllyRejection;
    apSpent: number;
    apRemaining: number | null;
    draggingAllyId: string | null;
    /** Movement speed while dragging — halved, round down (L550). */
    draggedSpeedFt: number;
    /** True on a release ("Letting go can be done for 0 AP", L834). */
    released: boolean;
}

export interface LyrianStandActionResult {
    ok: boolean;
    error?: string;
    apSpent: number;
    /** True when a Prone condition (5e or Lyrian) was removed. */
    proneRemoved: boolean;
}

/**
 * P6.3: "Each round in an encounter is 10 seconds long."
 * (rulebook-0.13.3.md §What is an encounter) — the Lyrian round clock.
 * Encounter Start / Encounter Conclusion abilities and duration conversions
 * ("1 minute (6 rounds)") key off this.
 */
export const LYRIAN_ROUND_DURATION_SECONDS = 10;

/**
 * Combat Engine for managing RPG combat encounters
 * Handles initiative, turn order, and combat flow
 * 
 * Now supports D&D 5e legendary creatures:
 * - Legendary Actions (usable at end of other creatures' turns)
 * - Legendary Resistances (auto-succeed failed saves)
 * - Lair Actions (trigger on initiative count 20)
 */
export class CombatEngine {
    private rng: CombatRNG;
    private state: CombatState | null = null;
    private emitter?: EventEmitter;

    /** AF-06: deterministic per-engine counter for condition instance IDs
     *  (was Date.now()+Math.random(), which broke seeded replay). */
    private conditionSeq = 0;

    private encounterId?: string;

    /**
     * @param encounterId Stamped on every event this engine publishes, so the
     *   durable inbox can say which encounter an event came from (#95 review:
     *   bridged combat events had no producer id).
     */
    constructor(seed: string, emitter?: EventEmitter, encounterId?: string) {
        this.rng = new CombatRNG(seed);
        this.emitter = emitter;
        this.encounterId = encounterId;
    }

    private emit(topic: string, payload: Record<string, unknown>): void {
        if (!this.emitter) return;
        this.emitter.publish(topic, this.encounterId && payload.encounterId === undefined
            ? { encounterId: this.encounterId, ...payload }
            : payload);
    }

    /**
     * Add new participants to an existing encounter. Rolls initiative for
     * each, resorts the turn order, and keeps currentTurnIndex pointing at
     * the same actor (so an insertion ahead of the active turn doesn't skip it).
     *
     * P6.2: Lyrian encounters roll 1d4 + initiative bonus and re-slot with
     * the canon tie-breaks; legacy encounters keep 1d20 + id tiebreak.
     */
    addParticipants(newParticipants: CombatParticipant[]): CombatState {
        if (!this.state) throw new Error('No active combat');

        // P6.2: late joiners roll on the encounter's dice. A reloaded engine
        // without a recorded ruleset re-detects from the joiners themselves.
        const ruleset = this.state.ruleset ?? detectLyrianRuleset(newParticipants);

        const withInit = newParticipants.map(p => ({
            ...lyrianParticipantDefaults(p),
            initiative: ruleset === 'lyrian'
                ? Math.max(0, this.rng.roll('1d4') + lyrianInitiativeBonus(p))
                : this.rng.d20(p.initiativeBonus),
            isEnemy: p.isEnemy ?? this.detectIsEnemy(p.id, p.name),
            // AUDIT P0-1: Lyrian encounters seed from p.speed (default 20).
            movementRemaining: lyrianAwareMovementSeed(p, ruleset === 'lyrian'),
            actionUsed: false,
            bonusActionUsed: false,
            spellsCast: {},
            reactionUsed: false,
            hasDashed: false,
            hasDisengaged: false
        }));

        const currentId = this.state.turnOrder[this.state.currentTurnIndex];
        const merged = [...this.state.participants, ...withInit];

        merged.sort((a, b) => ruleset === 'lyrian'
            ? compareLyrianParticipants(a, b)
            : ((b.initiative ?? 0) - (a.initiative ?? 0) || a.id.localeCompare(b.id)));

        // Rebuild turn order, preserving any LAIR slot at its initiative-20 position.
        const newTurnOrder: string[] = merged.map(p => p.id);
        if (this.state.hasLairActions) {
            const lairIndex = merged.findIndex(p => (p.initiative ?? 0) <= 20);
            if (lairIndex === -1) newTurnOrder.push('LAIR');
            else newTurnOrder.splice(lairIndex, 0, 'LAIR');
        }

        // Keep the active participant's turn anchored after the resort.
        const newIndex = newTurnOrder.indexOf(currentId);
        this.state.participants = merged;
        this.state.turnOrder = newTurnOrder;
        this.state.ruleset = ruleset;
        if (newIndex >= 0) this.state.currentTurnIndex = newIndex;

        return this.state;
    }

    /**
     * Start a new combat encounter
     * Rolls initiative for all participants and establishes turn order
     *
     * Legacy: 1d20 + initiativeBonus, id tiebreak, 'LAIR' at initiative 20.
     * Lyrian (P6.2): 1d4 + initiative bonus (Agility - armorInitPenalty),
     * tier tie-breaks, Surprise (+1 initiative / 0 RP), First Shot top
     * placement, and the Encounter Start phase — with no LAIR slot.
     * Ruleset: options.ruleset, else auto-detected from Lyrian participant
     * fields (unitTier/mainStats/AP/RP/...).
     */
    startEncounter(participants: CombatParticipant[], options: LyrianEncounterSetupInput = {}): CombatState {
        const ruleset = options.ruleset ?? detectLyrianRuleset(participants);

        // --- Surprise / First Shot setup validation (P5.3 pattern) ---------
        if (options.firstShotActorId && options.surprise) {
            throw new Error('First Shot and a surprise round are mutually exclusive ("there is no surprise round if a person makes a move")');
        }
        const participantIds = new Set(participants.map(p => p.id));
        if (options.firstShotActorId && !participantIds.has(options.firstShotActorId)) {
            throw new Error(`Unknown First Shot actor: ${options.firstShotActorId}`);
        }
        if (options.surprise?.triggeredByActorId && !participantIds.has(options.surprise.triggeredByActorId)) {
            throw new Error(`Unknown surprise trigger actor: ${options.surprise.triggeredByActorId}`);
        }
        for (const id of options.surprise?.surprisedActorIds ?? []) {
            if (!participantIds.has(id)) throw new Error(`Unknown surprised actor: ${id}`);
        }
        const surprisedSet = new Set(options.surprise?.surprisedActorIds ?? []);
        const surpriseActive = options.surprise !== undefined;

        // Roll initiative for each participant and store the value
        const participantsWithInitiative = participants.map(p => {
            const surprised = surpriseActive && surprisedSet.has(p.id);
            // Surprise: "All characters who are not surprised gain a +1 to
            // their initiative."
            const surpriseBonus = surpriseActive && !surprised ? LYRIAN_SURPRISE_INITIATIVE_BONUS : 0;
            let rolledInitiative: number;
            if (ruleset === 'lyrian') {
                // "every participant rolls a 1d4 and adds their initiative
                // bonus to it" — the bonus is Agility - armorInitPenalty
                // (P3.2 derived stats). A pre-set initiative (GM/module
                // override) is honored, same as legacy.
                const base = p.initiative ?? (this.rng.roll('1d4') + lyrianInitiativeBonus(p));
                // "Initiative cannot go below 0."
                rolledInitiative = Math.max(0, base + surpriseBonus);
            } else {
                rolledInitiative = Math.max(0, (p.initiative ?? this.rng.d20(p.initiativeBonus)) + surpriseBonus);
            }
            return {
                ...p,
                // P6.1: Lyrian combat state is first-class — every participant
                // enters combat with canon defaults (tier-correct full
                // AP/RP/mana, empty trackers). Canon: "RP is only gained at
                // the start of combat"; AP is full at combat start too.
                ...lyrianParticipantDefaults(p),
                ac: p.ac,
                attackDamage: p.attackDamage,
                attackBonus: p.attackBonus,
                initiative: rolledInitiative,
                // Surprise: "considered to have 0 RP until they take their
                // first turn in the battle or are attacked once."
                ...(surprised ? { rp: 0, isSurprised: true } : {}),
                // Auto-detect isEnemy if not explicitly set
                isEnemy: p.isEnemy ?? this.detectIsEnemy(p.id, p.name),
                // Initialize legendary actions remaining to max if applicable
                legendaryActionsRemaining: p.legendaryActions ?? p.legendaryActionsRemaining,
                legendaryResistancesRemaining: p.legendaryResistances ?? p.legendaryResistancesRemaining,
                // Initialize resources
                // AUDIT P0-1: Lyrian encounters seed from p.speed (default 20).
                movementRemaining: lyrianAwareMovementSeed(p, ruleset === 'lyrian'),
                actionUsed: false,
                bonusActionUsed: false,
                spellsCast: {},
                reactionUsed: false,
                hasDashed: false,
                hasDisengaged: false
            };
        });

        // Check if any participant has lair actions (5e only — Lyrian
        // encounters get no initiative-20 LAIR slot, P6.2).
        const lairOwner = ruleset === 'legacy'
            ? participantsWithInitiative.find(p => p.hasLairActions)
            : undefined;
        const hasLairActions = !!lairOwner;

        if (ruleset === 'lyrian') {
            // "everyone's initiative is then ranked from high to low" with the
            // canon tie-breaks; the stable sort keeps input order within a
            // rank ("they may decide amongst themselves").
            participantsWithInitiative.sort((a, b) => compareLyrianParticipants(a, b));
        } else {
            // Sort by initiative (highest first), use ID as tiebreaker for determinism
            participantsWithInitiative.sort((a, b) => {
                if (b.initiative !== a.initiative) {
                    return b.initiative - a.initiative;
                }
                return a.id.localeCompare(b.id);
            });
        }

        // Surprise trigger / First Shot: "placed at the top of the initiative order".
        const topActorId = options.firstShotActorId ?? options.surprise?.triggeredByActorId;
        if (topActorId !== undefined) {
            const topIndex = participantsWithInitiative.findIndex(p => p.id === topActorId);
            if (topIndex > 0) {
                const [moved] = participantsWithInitiative.splice(topIndex, 1);
                participantsWithInitiative.unshift(moved);
            }
        }

        // Build turn order
        const turnOrder = participantsWithInitiative.map(r => r.id);

        // If there's a lair owner, insert 'LAIR' at initiative 20
        if (hasLairActions) {
            // Find the right position for initiative 20
            // LAIR goes after all creatures with initiative > 20, before those with initiative <= 20
            const lairIndex = participantsWithInitiative.findIndex(p => (p.initiative ?? 0) <= 20);
            if (lairIndex === -1) {
                // All initiatives are above 20, add at end
                turnOrder.push('LAIR');
            } else {
                // Insert LAIR at the correct position
                turnOrder.splice(lairIndex, 0, 'LAIR');
            }
        }

        this.state = {
            participants: participantsWithInitiative,
            turnOrder,
            currentTurnIndex: 0,
            round: 1,
            hasLairActions,
            lairOwnerId: lairOwner?.id,
            // P6.2: ruleset + phase — Lyrian encounters open in the Encounter
            // Start phase (one action/ability per character before Round 1);
            // legacy encounters record no phase.
            ruleset,
            phase: ruleset === 'lyrian' ? 'encounter_start' : undefined
        };

        this.emit('combat', {
            type: 'encounter_started',
            state: this.state
        });

        return this.state;
    }

    // ═══════════════════════════════════════════════════════════════════
    // P6.2 — LYRIAN ENCOUNTER START PHASE + SURPRISE RESTORATION
    // ═══════════════════════════════════════════════════════════════════

    /**
     * P6.2: The initiative-ordered ids of the characters that have declared
     * an Encounter Start action — "If multiple characters have Encounter
     * Start abilities that conflict with each other, the character with the
     * highest initiative goes first."
     */
    getEncounterStartOrder(): string[] {
        if (!this.state) return [];
        const declared = this.state.encounterStartDeclarations ?? {};
        return this.state.turnOrder.filter(id => Object.hasOwn(declared, id));
    }

    /**
     * P6.2: Re-sort the Lyrian turn order after a Delay / ability initiative
     * delta changed a participant's initiative. Only reachable during the
     * Encounter Start phase (useEncounterStartAction is phase-gated), where
     * currentTurnIndex still points at the top: Round 1 starts from the
     * re-slotted order. (addParticipants anchors the active actor because a
     * resort can happen mid-encounter there.)
     */
    private resortLyrianTurnOrder(): string[] {
        const state = this.state!;
        state.participants.sort((a, b) => compareLyrianParticipants(a, b));
        state.turnOrder = state.participants.map(p => p.id);
        return state.turnOrder;
    }

    /**
     * P6.2: Use one Encounter Start action/ability during the Encounter
     * Start phase (before Round 1). "Each character can only use one
     * Encounter Start ability and Encounter Start abilities may only be
     * used at this point of the encounter."
     *
     * - delay: "You may lower your initiative to any number between 0 and
     *   your initiative" — re-slots the turn order.
     * - unsheathe: "You may draw up to two weapons, shields and/or other
     *   items" — readied; recorded on the declaration ledger.
     * - ability: class/module Encounter Start ability (catalog keyword
     *   'encounter-start', e.g. Fort Caen's Stratagem: Lightning).
     *   Mechanical deltas are caller-declared (P7.3 pattern: the caller
     *   describes, the engine validates). The catalog keyword RECORDS lag
     *   the ability lists (P1.6 sync gap), so validation reads the ability's
     *   own keyword list; abilities unknown to the catalog (module abilities
     *   like Hooge's Warhorn) are caller-declared.
     */
    useEncounterStartAction(participantId: string, action: LyrianEncounterStartAction): LyrianEncounterStartResult {
        if (!this.state) return { ok: false, error: 'No active combat', breakdown: [] };
        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return { ok: false, error: `Participant ${participantId} not found`, breakdown: [] };
        if (this.state.ruleset !== 'lyrian') {
            return { ok: false, error: 'Encounter Start actions are Lyrian-only (legacy encounter)', breakdown: [] };
        }
        if (this.state.phase !== 'encounter_start') {
            return {
                ok: false,
                error: `Encounter Start abilities may only be used at this point of the encounter (phase: ${this.state.phase ?? 'none'})`,
                breakdown: []
            };
        }
        const declarations = this.state.encounterStartDeclarations ??= {};
        if (declarations[participantId]) {
            return {
                ok: false,
                error: `${participant.name} already used their Encounter Start action ("Each character can only use one Encounter Start ability")`,
                breakdown: []
            };
        }

        const breakdown: string[] = [];
        let initiative: number | undefined;
        let turnOrder: string[] | undefined;

        if (action.type === 'delay') {
            // "You may lower your initiative to any number between 0 and your initiative."
            const current = participant.initiative ?? 0;
            if (!Number.isFinite(action.initiative) || action.initiative < 0) {
                return { ok: false, error: `Delay initiative cannot be negative (got ${action.initiative})`, breakdown };
            }
            if (action.initiative > current) {
                return {
                    ok: false,
                    error: `Delay initiative ${action.initiative} exceeds ${participant.name}'s initiative ${current} ("between 0 and your initiative")`,
                    breakdown
                };
            }
            participant.initiative = action.initiative;
            initiative = action.initiative;
            breakdown.push(`Delay: ${participant.name} lowers their initiative ${current} -> ${action.initiative}`);
            turnOrder = this.resortLyrianTurnOrder();
        } else if (action.type === 'unsheathe') {
            // "You may draw up to two weapons, shields and/or other items."
            const items = action.items ?? [];
            if (items.length > LYRIAN_ENCOUNTER_START_MAX_ITEMS) {
                return {
                    ok: false,
                    error: `Unsheathe draws "up to two weapons, shields and/or other items" (got ${items.length})`,
                    breakdown
                };
            }
            breakdown.push(`Unsheathe: ${participant.name} draws ${items.length > 0 ? items.join(', ') : 'their weapons'} (readied)`);
        } else {
            const catalogAbility = findLyrianAbility(action.name);
            const hasEncounterStartKeyword = !catalogAbility
                || catalogAbility.keywords.some(k =>
                    k.toLowerCase().replace(/[^a-z0-9]+/g, '-').includes(LYRIAN_ENCOUNTER_START_KEYWORD));
            if (!hasEncounterStartKeyword) {
                return {
                    ok: false,
                    error: `${action.name} has no '${LYRIAN_ENCOUNTER_START_KEYWORD}' keyword — not an Encounter Start ability`,
                    breakdown
                };
            }
            const targetIds = action.targetIds ?? [participantId];
            const targets: CombatParticipant[] = [];
            for (const id of targetIds) {
                const t = this.state.participants.find(p => p.id === id);
                if (!t) return { ok: false, error: `Unknown ability target: ${id}`, breakdown };
                targets.push(t);
            }
            const delta = action.initiativeDelta ?? 0;
            for (const t of targets) {
                const before = t.initiative ?? 0;
                t.initiative = Math.max(0, before + delta); // "Initiative cannot go below 0"
                breakdown.push(`${action.name}: ${t.name} initiative ${before} -> ${t.initiative}`);
            }
            if (action.grantMovement) {
                // "may immediately move up to their Speed"
                for (const t of targets) {
                    // AUDIT P0-1: ruleset-correct speed seed.
                    const speed = lyrianAwareMovementSeed(t, this.state?.ruleset === 'lyrian');
                    t.movementRemaining = Math.max(t.movementRemaining ?? 0, speed);
                    breakdown.push(`${action.name}: ${t.name} may immediately move up to their Speed (${speed} ft)`);
                }
            }
            initiative = participant.initiative;
            turnOrder = this.resortLyrianTurnOrder();
        }

        declarations[participantId] = { participantId, action: structuredClone(action) };
        this.emit('combat', {
            type: 'encounter_start_action_used',
            participantId,
            action,
            breakdown
        });
        return {
            ok: true,
            participantId,
            action,
            initiative,
            turnOrder,
            encounterStartOrder: this.getEncounterStartOrder(),
            breakdown
        };
    }

    /**
     * P6.2: End the Encounter Start phase — Round 1 begins. ('concluded'
     * belongs to the Encounter Conclusion phase, P6.8 encounter-conclusion.)
     */
    endEncounterStartPhase(): { ok: boolean; error?: string; phase?: LyrianEncounterPhase } {
        if (!this.state) return { ok: false, error: 'No active combat' };
        if (this.state.phase !== 'encounter_start') {
            return { ok: false, error: `Not in the Encounter Start phase (phase: ${this.state.phase ?? 'none'})` };
        }
        this.state.phase = 'active';
        this.emit('combat', {
            type: 'encounter_start_phase_ended',
            round: this.state.round,
            encounterStartOrder: this.getEncounterStartOrder()
        });
        return { ok: true, phase: 'active' };
    }

    /**
     * P6.2 Surprise: "considered to have 0 RP until they take their first
     * turn in the battle or are attacked once" — the first of those two
     * events restores RP to max. One-shot (isSurprised clears).
     */
    private restoreSurprisedRp(participant: CombatParticipant): boolean {
        if (!participant.isSurprised) return false;
        participant.isSurprised = false;
        if (participant.maxRp !== undefined) participant.rp = participant.maxRp;
        return true;
    }

    /**
     * P6.3: Voluntarily drop an active Upkeep — "You may end this effect at
     * any time for 0 RP." (Grapple) and "Dropping upkeep is not considered
     * an action, but paying upkeep is." (rulebook-0.13.3.md §Escape). No
     * cost, no action-economy gate; emits upkeep_dropped (reason:
     * 'voluntary').
     */
    dropUpkeep(participantId: string, upkeepId: string): { ok: boolean; error?: string; upkeep?: LyrianUpkeep } {
        if (!this.state) return { ok: false, error: 'No active combat' };
        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return { ok: false, error: `Participant ${participantId} not found` };
        const upkeeps = participant.activeUpkeeps ?? [];
        const index = upkeeps.findIndex(u => u.id === upkeepId);
        if (index === -1) {
            return { ok: false, error: `Upkeep ${upkeepId} is not active on ${participant.name}` };
        }
        const [upkeep] = upkeeps.splice(index, 1);
        participant.activeUpkeeps = upkeeps;
        this.emit('combat', {
            type: 'upkeep_dropped',
            participantId,
            upkeepId: upkeep.id,
            name: upkeep.name,
            reason: 'voluntary'
        });
        return { ok: true, upkeep };
    }

    /**
     * P6.3: The Lyrian round clock — "Each round in an encounter is 10
     * seconds long." (rulebook-0.13.3.md §What is an encounter). Returns the
     * round duration and the combat time elapsed before the current round
     * began (Round 1 = 0s, Round 2 = 10s, ...). Derived from the round
     * counter, so it survives engine reloads (loadState) unchanged.
     */
    getLyrianRoundClock(): { round: number; roundDurationSeconds: number; elapsedSeconds: number } {
        const round = this.state?.round ?? 0;
        return {
            round,
            roundDurationSeconds: LYRIAN_ROUND_DURATION_SECONDS,
            elapsedSeconds: Math.max(0, round - 1) * LYRIAN_ROUND_DURATION_SECONDS
        };
    }

    /**
     * Auto-detect if a participant is an enemy based on ID/name patterns
     * 
     * IMPORTANT: UUIDs (like "9e48fa16-0ee4-4b99-a1e0-a162528d1e24") are typically 
     * player characters created via the UI. Pattern-based IDs (like "goblin-1", 
     * "orc-archer-2") are typically spawned enemies. Default to false for UUIDs.
     */
    private detectIsEnemy(id: string, name: string): boolean {
        const idLower = id.toLowerCase();
        const nameLower = name.toLowerCase();

        // Common enemy patterns - check NAME first (most reliable for determination)
        const enemyPatterns = [
            'goblin', 'orc', 'wolf', 'bandit', 'skeleton', 'zombie',
            'dragon', 'troll', 'ogre', 'kobold', 'gnoll', 'demon',
            'devil', 'undead', 'enemy', 'monster', 'creature', 'beast',
            'spider', 'rat', 'bat', 'slime', 'ghost', 'wraith',
            'dracolich', 'lich', 'vampire', 'golem', 'elemental',
            'cultist', 'thug', 'assassin', 'minion', 'guard', 'scout',
            'warrior', 'archer', 'mage', 'shaman', 'warlord', 'boss'
        ];

        // Check NAME for enemy patterns (more reliable since IDs can be UUIDs)
        for (const pattern of enemyPatterns) {
            if (nameLower.includes(pattern)) {
                return true;
            }
        }

        // Check ID for enemy patterns (for pattern-based IDs like "goblin-1")
        for (const pattern of enemyPatterns) {
            if (idLower.includes(pattern)) {
                return true;
            }
        }

        // Common player/ally patterns (not enemies)
        const allyPatterns = [
            'hero', 'player', 'pc', 'ally', 'companion', 'npc-friendly',
            'party', 'adventurer', 'cleric', 'paladin', 'ranger', 'rogue',
            'wizard', 'sorcerer', 'warlock', 'bard', 'druid', 'monk', 'fighter'
        ];

        for (const pattern of allyPatterns) {
            if (idLower.includes(pattern) || nameLower.includes(pattern)) {
                return false;
            }
        }

        // Check if ID looks like a UUID (player characters created via UI have UUIDs)
        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (uuidPattern.test(id)) {
            // UUIDs are typically player characters - default to NOT enemy
            return false;
        }

        // Default: for non-UUID IDs that don't match patterns, check if ID starts with enemy pattern
        // This catches pattern-based IDs like "enemy-1" or "mob-3"
        if (idLower.startsWith('enemy') || idLower.startsWith('mob') || idLower.startsWith('hostile')) {
            return true;
        }

        // Fallback default: unknown entities default to NOT enemy
        // Reasoning: It's safer to have an enemy show as friendly (player corrects it)
        // than to have a player character show as enemy (breaks immersion)
        return false;
    }

    /**
     * Get the current state
     */
    getState(): CombatState | null {
        return this.state;
    }

    /**
     * Everything mutable in the engine: encounter state and dice position.
     * Restoring both means a rolled-back action replays with the same rolls.
     */
    snapshot(): { state: CombatState | null; rng: ReturnType<CombatRNG['snapshot']>; conditionSeq: number } {
        return {
            state: this.state == null ? null : structuredClone(this.state),
            rng: this.rng.snapshot(),
            // AF-06: the condition-ID counter is engine-local state like the
            // RNG — a rolled-back unit of work must rewind it so a replayed
            // applyCondition mints the same IDs as the original run.
            conditionSeq: this.conditionSeq
        };
    }

    restore(snapshot: ReturnType<CombatEngine['snapshot']>): void {
        this.state = snapshot.state == null ? null : structuredClone(snapshot.state);
        this.rng.restore(snapshot.rng);
        this.conditionSeq = snapshot.conditionSeq;
    }

    /**
     * Load an existing combat state
     */
    loadState(state: CombatState): void {
        this.state = state;
        // AF-06: advance the condition-ID counter past any IDs already in
        // the loaded state (minted by a previous engine instance) so a
        // re-applied condition cannot collide. Legacy IDs end in a
        // Date.now()/Math.random() suffix and simply do not match.
        for (const participant of state.participants) {
            for (const condition of participant.conditions ?? []) {
                const seq = /-(\d+)$/.exec(condition.id)?.[1];
                if (seq !== undefined) {
                    this.conditionSeq = Math.max(this.conditionSeq, Number(seq));
                }
            }
        }
    }

    /**
     * Get the participant whose turn it currently is
     * Returns null if it's LAIR's turn
     */
    getCurrentParticipant(): CombatParticipant | null {
        if (!this.state) return null;

        const currentId = this.state.turnOrder[this.state.currentTurnIndex];
        
        // LAIR is a special entry, not a participant
        if (currentId === 'LAIR') return null;
        
        return this.state.participants.find(p => p.id === currentId) || null;
    }

    /**
     * Check if it's currently the LAIR's turn (initiative 20)
     */
    isLairActionPending(): boolean {
        if (!this.state) return false;
        return this.state.turnOrder[this.state.currentTurnIndex] === 'LAIR';
    }

    /**
     * Check if a legendary creature can use a legendary action
     * Rules: Can only use at the end of another creature's turn, not their own
     */
    canUseLegendaryAction(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return false;

        // Must have legendary actions
        if (!participant.legendaryActions || participant.legendaryActions <= 0) return false;

        // Must have remaining uses
        if (!participant.legendaryActionsRemaining || participant.legendaryActionsRemaining <= 0) return false;

        // Cannot use on their own turn
        const currentId = this.state.turnOrder[this.state.currentTurnIndex];
        if (currentId === participantId) return false;

        // Cannot use if it's the LAIR's turn (no creature to follow)
        if (currentId === 'LAIR') return false;

        return true;
    }

    /**
     * Use a legendary action
     * @param participantId - ID of the legendary creature
     * @param cost - How many legendary actions this use costs (default 1)
     * @returns Result with success status and remaining actions
     */
    useLegendaryAction(participantId: string, cost: number = 1): LegendaryActionResult {
        if (!this.state) {
            return { success: false, remaining: 0, error: 'No active combat' };
        }

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) {
            return { success: false, remaining: 0, error: 'Participant not found' };
        }

        if (!this.canUseLegendaryAction(participantId)) {
            return { 
                success: false, 
                remaining: participant.legendaryActionsRemaining ?? 0,
                error: 'Cannot use legendary action (own turn, no actions, or none remaining)'
            };
        }

        const remaining = participant.legendaryActionsRemaining ?? 0;
        if (remaining < cost) {
            return {
                success: false,
                remaining,
                error: `Not enough legendary actions (need ${cost}, have ${remaining})`
            };
        }

        participant.legendaryActionsRemaining = remaining - cost;

        this.emit('combat', {
            type: 'legendary_action_used',
            participantId,
            cost,
            remaining: participant.legendaryActionsRemaining
        });

        return {
            success: true,
            remaining: participant.legendaryActionsRemaining
        };
    }

    /**
     * Use a legendary resistance to automatically succeed on a failed save
     * Unlike legendary actions, these do NOT reset each round
     */
    useLegendaryResistance(participantId: string): LegendaryResistanceResult {
        if (!this.state) {
            return { success: false, remaining: 0, error: 'No active combat' };
        }

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) {
            return { success: false, remaining: 0, error: 'Participant not found' };
        }

        // Must have legendary resistances
        if (!participant.legendaryResistances || participant.legendaryResistances <= 0) {
            return { success: false, remaining: 0, error: 'No legendary resistances' };
        }

        const remaining = participant.legendaryResistancesRemaining ?? 0;
        if (remaining <= 0) {
            return { success: false, remaining: 0, error: 'No legendary resistances remaining' };
        }

        participant.legendaryResistancesRemaining = remaining - 1;

        this.emit('combat', {
            type: 'legendary_resistance_used',
            participantId,
            remaining: participant.legendaryResistancesRemaining
        });

        return {
            success: true,
            remaining: participant.legendaryResistancesRemaining
        };
    }

    /**
     * Reset legendary actions for a participant (called at start of their turn)
     */
    private resetLegendaryActions(participant: CombatParticipant): void {
        if (participant.legendaryActions && participant.legendaryActions > 0) {
            participant.legendaryActionsRemaining = participant.legendaryActions;
        }
    }

    /**
     * Advance to the next turn
     * Returns the participant whose turn it now is
     */
    nextTurn(): CombatParticipant | null {
        if (!this.state) return null;

        this.state.currentTurnIndex++;

        // If we've gone through everyone, start a new round
        if (this.state.currentTurnIndex >= this.state.turnOrder.length) {
            this.startNewRound(this.state);
        }

        return this.getCurrentParticipant();
    }

    /**
     * HIGH-002: Calculate damage after applying resistance/vulnerability/immunity
     */
    private calculateDamageWithModifiers(
        baseDamage: number,
        damageType: string | undefined,
        target: CombatParticipant
    ): { finalDamage: number; modifier: 'immune' | 'resistant' | 'vulnerable' | 'normal' } {
        if (!damageType) {
            return { finalDamage: baseDamage, modifier: 'normal' };
        }

        const typeLC = damageType.toLowerCase();

        // Check immunity first (takes precedence)
        if (target.immunities?.some(i => i.toLowerCase() === typeLC)) {
            return { finalDamage: 0, modifier: 'immune' };
        }

        // Check resistance
        if (target.resistances?.some(r => r.toLowerCase() === typeLC)) {
            return { finalDamage: Math.floor(baseDamage / 2), modifier: 'resistant' };
        }

        // Check vulnerability
        if (target.vulnerabilities?.some(v => v.toLowerCase() === typeLC)) {
            return { finalDamage: baseDamage * 2, modifier: 'vulnerable' };
        }

        return { finalDamage: baseDamage, modifier: 'normal' };
    }

    /**
     * Execute an attack with full transparency
     * Returns detailed breakdown of what happened
     */
    executeAttack(
        actorId: string,
        targetId: string,
        attackBonus: number,
        dc: number,
        damage: number | string,
        damageType?: string  // HIGH-002: Optional damage type for resistance calculation
    ): CombatActionResult {
        if (!this.state) throw new Error('No active combat');

        const actor = this.state.participants.find(p => p.id === actorId);
        const target = this.state.participants.find(p => p.id === targetId);

        if (!actor) throw new Error(`Actor ${actorId} not found`);
        if (!target) throw new Error(`Target ${targetId} not found`);

        // P6.2 Surprise: "attacked once" restores the surprised unit's RP
        // (a miss still counts as an attack).
        const surpriseBroken = this.restoreSurprisedRp(target);

        // Checked before any roll: a negative amount would be subtracted from
        // the target's HP as healing, with no cap at maxHp.
        if (typeof damage === 'number' && (!Number.isFinite(damage) || damage < 0)) {
            throw new Error(`Damage cannot be negative (got ${damage}). Use the heal action to restore hit points.`);
        }

        const hpBefore = target.hp;

        // Roll with full transparency
        const attackRoll = this.rng.checkDegreeDetailed(attackBonus, dc);

        let damageDealt = 0;
        let damageModifier: 'immune' | 'resistant' | 'vulnerable' | 'normal' = 'normal';

        // Calculate base damage from number or string
        let baseDamageVal = 0;
        let damageBreakdownStr = '';
        let dmgResult: DamageResult | undefined;

        if (typeof damage === 'string') {
            dmgResult = this.rng.rollDamageDetailed(damage);
            // A penalty can take a roll to zero, never below: damage does not heal.
            baseDamageVal = Math.max(0, dmgResult.total);
            damageBreakdownStr = ` (${dmgResult.rolls.join('+')}${dmgResult.modifier >= 0 ? '+' + dmgResult.modifier : dmgResult.modifier})`;
        } else {
            baseDamageVal = damage;
        }

        if (attackRoll.isHit) {
            let finalBaseDamage = baseDamageVal;
            if (attackRoll.isCrit) {
                // 5e criticals double the DICE; flat modifiers apply once.
                // Lyrian canon differs — "A critical hit deals maximum damage
                // instead of rolling for the damage done" (RB L656-662) — and
                // the Lyrian attack pipeline (lyrian-attack-resolver.ts, P6.5)
                // owns that rule; this legacy 5e path keeps the 5e rule.
                if (typeof damage === 'string' && dmgResult) {
                    const critDice = this.rng.rollDamageDetailed(damage);
                    finalBaseDamage = Math.max(0, dmgResult.diceTotal + critDice.diceTotal + dmgResult.modifier);
                    damageBreakdownStr += ` ⭐crit: ${critDice.rolls.join('+')} (dice doubled)`;
                } else {
                    // shortcut: bare-number damage carries no dice to double —
                    // double the total; upgrade if legacy attacks always carry notation.
                    finalBaseDamage = baseDamageVal * 2;
                }
            }
            
            // HIGH-002: Apply resistance/vulnerability/immunity
            const modResult = this.calculateDamageWithModifiers(finalBaseDamage, damageType, target);
            damageDealt = modResult.finalDamage;
            damageModifier = modResult.modifier;
            damageDealt = Math.max(0, damageDealt);
            target.hp = Math.max(0, target.hp - damageDealt);
        }

        const defeated = target.hp <= 0;

        // Build detailed breakdown
        let breakdown = `🎲 Attack Roll: d20(${attackRoll.roll}) + ${attackBonus} = ${attackRoll.total} vs AC ${dc}\n`;

        if (attackRoll.isNat20) {
            breakdown += `   ⭐ NATURAL 20!\n`;
        } else if (attackRoll.isNat1) {
            breakdown += `   💀 NATURAL 1!\n`;
        }

        breakdown += `   ${attackRoll.isHit ? '✅ HIT' : '❌ MISS'}`;

        if (attackRoll.isHit) {
            breakdown += attackRoll.isCrit ? ' (CRITICAL!)' : '';

            // HIGH-002: Show damage type and modifier
            const typeStr = damageType ? ` ${damageType}` : '';
            let modStr = '';
            if (damageModifier === 'immune') {
                modStr = ' [IMMUNE - No damage!]';
            } else if (damageModifier === 'resistant') {
                modStr = ' [Resistant - Halved!]';
            } else if (damageModifier === 'vulnerable') {
                modStr = ' [Vulnerable - Doubled!]';
            }

            breakdown += `\n\n💥 Damage: ${damageDealt}${typeStr}${damageBreakdownStr}${attackRoll.isCrit ? ' (crit)' : ''}${modStr}\n`;
            breakdown += `   ${target.name}: ${hpBefore} → ${target.hp}/${target.maxHp} HP`;
            if (defeated) {
                breakdown += ` [DEFEATED]`;
            }
        }

        // Build simple message
        let message = '';
        if (attackRoll.isHit) {
            message = `${attackRoll.isCrit ? 'CRITICAL ' : ''}HIT! ${actor.name} deals ${damageDealt} damage to ${target.name}`;
            if (defeated) message += ' [DEFEATED]';
        } else {
            message = `MISS! ${actor.name}'s attack misses ${target.name}`;
        }

        if (surpriseBroken) {
            breakdown += `   💥 Surprise broken: ${target.name} regains their RP\n`;
        }

        this.emit('combat', {
            type: 'attack_executed',
            result: {
                actor: actor.name,
                target: target.name,
                roll: attackRoll.roll,
                total: attackRoll.total,
                dc,
                hit: attackRoll.isHit,
                crit: attackRoll.isCrit,
                damage: damageDealt,
                targetHp: target.hp
            }
        });

        return {
            type: 'attack',
            actor: { id: actor.id, name: actor.name },
            target: { id: target.id, name: target.name, hpBefore, hpAfter: target.hp, maxHp: target.maxHp },
            attackRoll,
            damage: damageDealt,
            success: attackRoll.isHit,
            defeated,
            message,
            detailedBreakdown: breakdown
        };
    }

    /**
     * Execute a heal action
     */
    executeHeal(actorId: string, targetId: string, amount: number): CombatActionResult {
        if (!this.state) throw new Error('No active combat');

        const actor = this.state.participants.find(p => p.id === actorId);
        const target = this.state.participants.find(p => p.id === targetId);
        
        if (!actor) throw new Error(`Actor ${actorId} not found`);
        if (!target) throw new Error(`Target ${targetId} not found`);

        if (!Number.isFinite(amount) || amount < 0) {
            throw new Error(`Heal amount cannot be negative (got ${amount}).`);
        }

        const hpBefore = target.hp;
        const actualHeal = Math.min(amount, target.maxHp - target.hp);
        target.hp = Math.min(target.maxHp, target.hp + amount);

        const breakdown = `💚 Heal: ${amount} HP\n` +
            `   ${target.name}: ${hpBefore} → ${target.hp}/${target.maxHp} HP\n` +
            (actualHeal < amount ? `   (${amount - actualHeal} HP wasted - at max)` : '');

        const message = `${actor.name} heals ${target.name} for ${actualHeal} HP`;

        this.emit('combat', {
            type: 'heal_executed',
            result: {
                actor: actor.name,
                target: target.name,
                amount: actualHeal,
                targetHp: target.hp
            }
        });

        // V2-03: healing above 0 HP recovers a Downed participant — this
        // combat_action seam must re-run the transitions like heal() does.
        // Without it a healed actor keeps a stale isDowned flag and deadlocks:
        // normal actions reject "is Downed", Downed actions reject "not downed".
        if (this.state.ruleset === 'lyrian') {
            this.applyLyrianDownedTransitions(targetId);
        }

        return {
            type: 'heal',
            actor: { id: actor.id, name: actor.name },
            target: { id: target.id, name: target.name, hpBefore, hpAfter: target.hp, maxHp: target.maxHp },
            healAmount: actualHeal,
            success: true,
            defeated: false,
            message,
            detailedBreakdown: breakdown
        };
    }

    /**
     * Pathfinder 2e: Make a check and return degree of success
     */
    makeCheck(
        modifier: number,
        dc: number
    ): 'critical-failure' | 'failure' | 'success' | 'critical-success' {
        return this.rng.checkDegree(modifier, dc);
    }

    /**
     * Make a detailed check exposing all dice mechanics
     */
    /** The next raw value from this encounter's seeded dice (see CombatRNG.random). */
    random(): number {
        return this.rng.random();
    }

    makeCheckDetailed(modifier: number, dc: number): CheckResult {
        return this.rng.checkDegreeDetailed(modifier, dc);
    }

    /**
     * Apply damage to a participant
     */
    applyDamage(participantId: string, damage: number): void {
        if (!this.state) return;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (participant) {
            // Damage never heals: a negative amount is no damage at all.
            damage = Math.max(0, damage);
            // P6.8: Lyrian HP goes negative — "If a character is reduced to
            // negative their max hit points they are mortally wounded". The
            // legacy 5e path clamps at 0 (death saves).
            const lyrian = this.state.ruleset === 'lyrian';
            participant.hp = lyrian
                ? participant.hp - damage
                : Math.max(0, participant.hp - damage);
            this.emit('combat', {
                type: 'damage_applied',
                participantId,
                amount: damage,
                newHp: participant.hp
            });
            // P6.8: Downed / Mortal Wound transitions on every Lyrian damage
            // application (condition ticks, falls, grit, ...).
            if (lyrian) this.applyLyrianDownedTransitions(participantId);
        }
    }

    /**
     * Heal a participant
     * MED-003: Also resets death saves if healing from 0 HP
     */
    heal(participantId: string, amount: number): void {
        if (!this.state) return;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (participant) {
            const wasAtZero = participant.hp === 0;
            // Healing never harms: a negative amount is no healing at all.
            amount = Math.max(0, amount);
            participant.hp = Math.min(participant.maxHp, participant.hp + amount);

            // MED-003: Reset death saves when healed from 0 HP
            if (wasAtZero && participant.hp > 0) {
                participant.deathSaveSuccesses = 0;
                participant.deathSaveFailures = 0;
                participant.isStabilized = false;
            }

            this.emit('combat', {
                type: 'healed',
                participantId,
                amount,
                newHp: participant.hp
            });

            // P6.8: recovery — a Lyrian character healed above 0 HP is active
            // again; the downed count persists as the per-combat injury record.
            if (this.state.ruleset === 'lyrian') {
                this.applyLyrianDownedTransitions(participantId);
            }
        }
    }

    /**
     * MED-003: Roll a death saving throw for a participant at 0 HP
     * D&D 5e Rules:
     * - Roll d20
     * - 10+ = success
     * - 9 or less = failure
     * - Natural 20 = regain 1 HP (conscious again)
     * - Natural 1 = counts as 2 failures
     * - 3 successes = stabilized (unconscious but won't die)
     * - 3 failures = dead
     */
    rollDeathSave(participantId: string): DeathSaveResult | null {
        if (!this.state) return null;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return null;

        // Can only roll death saves at 0 HP
        if (participant.hp > 0) {
            return null;
        }

        // Already dead - can't roll
        if (participant.isDead) {
            return null;
        }

        // Already stabilized - no need to roll
        if (participant.isStabilized) {
            return null;
        }

        // Initialize death save counters if needed
        if (participant.deathSaveSuccesses === undefined) {
            participant.deathSaveSuccesses = 0;
        }
        if (participant.deathSaveFailures === undefined) {
            participant.deathSaveFailures = 0;
        }

        // Roll the d20
        const roll = Math.floor(this.rng.random() * 20) + 1;
        const isNat20 = roll === 20;
        const isNat1 = roll === 1;
        const success = roll >= 10;

        // Apply results
        if (isNat20) {
            // Natural 20: regain 1 HP, reset death saves
            participant.hp = 1;
            participant.deathSaveSuccesses = 0;
            participant.deathSaveFailures = 0;
            participant.isStabilized = false;
        } else if (isNat1) {
            // Natural 1: counts as 2 failures
            participant.deathSaveFailures = Math.min(3, participant.deathSaveFailures + 2);
        } else if (success) {
            participant.deathSaveSuccesses = Math.min(3, participant.deathSaveSuccesses + 1);
        } else {
            participant.deathSaveFailures = Math.min(3, participant.deathSaveFailures + 1);
        }

        // Check for stabilization or death
        if (participant.deathSaveSuccesses >= 3) {
            participant.isStabilized = true;
        }
        if (participant.deathSaveFailures >= 3) {
            participant.isDead = true;
        }

        const result: DeathSaveResult = {
            roll,
            isNat20,
            isNat1,
            success,
            successes: participant.deathSaveSuccesses,
            failures: participant.deathSaveFailures,
            isStabilized: participant.isStabilized ?? false,
            isDead: participant.isDead ?? false,
            regainedHp: isNat20
        };

        this.emit('combat', {
            type: 'death_save',
            participantId,
            result
        });

        return result;
    }

    /**
     * MED-003: Apply damage at 0 HP (causes automatic death save failures)
     * D&D 5e Rules: Taking damage at 0 HP = 1 failure (crit = 2 failures)
     */
    applyDamageAtZeroHp(participantId: string, isCritical: boolean = false): void {
        if (!this.state) return;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant || participant.hp > 0 || participant.isDead) return;

        // Initialize if needed
        if (participant.deathSaveFailures === undefined) {
            participant.deathSaveFailures = 0;
        }

        // Critical hits cause 2 failures, normal hits cause 1
        const failures = isCritical ? 2 : 1;
        participant.deathSaveFailures = Math.min(3, participant.deathSaveFailures + failures);

        if (participant.deathSaveFailures >= 3) {
            participant.isDead = true;
        }

        // No longer stabilized if taking damage
        participant.isStabilized = false;

        this.emit('combat', {
            type: 'death_save_failure',
            participantId,
            failures,
            total: participant.deathSaveFailures,
            isDead: participant.isDead
        });
    }

    /**
     * Check if a participant is still conscious (hp > 0)
     */
    isConscious(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        return participant ? participant.hp > 0 : false;
    }

    /**
     * Get count of conscious participants
     */
    getConsciousCount(): number {
        if (!this.state) return 0;

        return this.state.participants.filter(p => p.hp > 0).length;
    }

    /**
     * Apply a condition to a participant
     */
    applyCondition(participantId: string, condition: Omit<Condition, 'id'>): Condition {
        if (!this.state) throw new Error('No active combat');

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) throw new Error(`Participant ${participantId} not found`);

        // Generate unique ID for condition instance (AF-06: deterministic
        // per-engine counter — identically seeded encounters replay to the
        // same IDs, and the counter survives rollback via snapshot/restore).
        const fullCondition: Condition = {
            ...condition,
            id: `${participantId}-${condition.type}-${++this.conditionSeq}`
        };

        participant.conditions.push(fullCondition);
        return fullCondition;
    }

    /**
     * Remove a specific condition instance by ID
     */
    removeCondition(participantId: string, conditionId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return false;

        const initialLength = participant.conditions.length;
        participant.conditions = participant.conditions.filter(c => c.id !== conditionId);
        return participant.conditions.length < initialLength;
    }

    /**
     * Remove all conditions of a specific type from a participant
     */
    removeConditionsByType(participantId: string, type: ConditionType): number {
        if (!this.state) return 0;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return 0;

        const initialLength = participant.conditions.length;
        participant.conditions = participant.conditions.filter(c => c.type !== type);
        return initialLength - participant.conditions.length;
    }

    /**
     * Check if a participant has a specific condition type
     */
    hasCondition(participantId: string, type: ConditionType): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        return participant ? participant.conditions.some(c => c.type === type) : false;
    }

    /**
     * Get all conditions on a participant
     */
    getConditions(participantId: string): Condition[] {
        if (!this.state) return [];

        const participant = this.state.participants.find(p => p.id === participantId);
        return participant ? [...participant.conditions] : [];
    }

    /**
     * HIGH-003: Reset reaction and disengage status at start of turn
     *
     * P6.3: `lyrianRegen` carries the start-of-turn condition tick's resource
     * modifiers (P6.9) — Daze "regen 1 less AP" (apRecoveryDelta), Stun
     * "Your AP, AP recovery and RP is set to 0" (apZero / apRecoveryZero /
     * rpZero). The caller owns the pools and applies them here.
     */
    private resetTurnResources(
        participant: CombatParticipant,
        lyrianRegen?: LyrianConditionTickResourceModifiers
    ): void {
        participant.reactionUsed = false;
        participant.hasDisengaged = false;
        participant.hasDashed = false;
        participant.actionUsed = false;
        participant.bonusActionUsed = false;
        participant.spellsCast = {};
        // AUDIT P0-1: Lyrian turn-start reseeds from p.speed (default 20),
        // legacy from movementSpeed ?? 30.
        participant.movementRemaining = lyrianAwareMovementSeed(
            participant, this.state?.ruleset === 'lyrian'
        );
        // P6.1 (rulebook-0.13.3.md "AP and RP"): "At the start of combat and
        // at the beginning of each Heroic character's turn, they regain AP up
        // to their max." Defend's free Dodge/Block and the Dual Wield off-hand
        // attack both last only until the start of the next turn.
        if (participant.maxAp !== undefined) {
            if (lyrianRegen?.apZero) {
                participant.ap = 0; // Stun: "Your AP ... is set to 0"
            } else if (!lyrianRegen?.apRecoveryZero) {
                // Stun: "AP recovery ... set to 0" — no AP is regained.
                const target = Math.max(0, participant.maxAp + (lyrianRegen?.apRecoveryDelta ?? 0));
                participant.ap = Math.max(participant.ap ?? 0, target);
            }
        }
        if (lyrianRegen?.rpZero) participant.rp = 0; // Stun: "RP is set to 0"
        participant.freeDefenseActive = false;
        participant.dualWieldUsedThisTurn = false;
        participant.stealthMeleeWindow = false;
        participant.duelingTargetId = null;
        participant.duelingCount = 0;
        // P6.2 Surprise: "0 RP until they take their first turn in the battle
        // or are attacked once" — taking the turn restores RP. (The engine
        // processes start-of-turn on advance; the round-1 index-0
        // participant's turn start is the pre-existing unprocessed case,
        // same convention as the AP regain above.)
        this.restoreSurprisedRp(participant);
    }

    /**
     * P6.1: Begin the next round — bump the round counter and clear each
     * participant's per-round Lyrian ability trackers. "Half Rapid" abilities
     * may be used "once on each creature every round" (keywords.json), so the
     * per-creature usage maps reset with the round.
     */
    private startNewRound(state: CombatState): void {
        state.currentTurnIndex = 0;
        state.round++;
        for (const p of state.participants) {
            p.usedAbilitiesThisRound = [];
            p.usedHalfRapidTargets = {};
        }
    }

    /**
     * Apply the Dash action for a participant. Adds a fresh movement
     * allotment on top of whatever they already have left, and flags
     * hasDashed so the budget-check in move actions sees the doubled
     * window. Consumes the main action.
     */
    applyDash(participantId: string): { ok: true; movementRemaining: number } | { ok: false; error: string } {
        if (!this.state) return { ok: false, error: 'No active combat' };
        const participant = this.state.participants.find((p) => p.id === participantId);
        if (!participant) return { ok: false, error: `Participant ${participantId} not found` };
        if (participant.hasDashed) return { ok: false, error: 'Already dashed this turn' };

        // Dash IS the action. Reject if the participant already burned their
        // main action this turn (5e action economy). Without this guard, a
        // caller could attack and then dash for a free 60ft of movement.
        const econ = this.validateActionEconomy(participantId, 'action');
        if (!econ.valid) {
            return { ok: false, error: econ.error || 'Action already used this turn' };
        }

        // AUDIT P0-1: Dash adds the ruleset-correct base speed (Lyrian
        // p.speed ?? 20, legacy movementSpeed ?? 30).
        const baseSpeed = lyrianAwareMovementSeed(
            participant, this.state?.ruleset === 'lyrian'
        );
        const currentRemaining = participant.movementRemaining ?? baseSpeed;
        participant.movementRemaining = currentRemaining + baseSpeed;
        participant.hasDashed = true;
        participant.actionUsed = true;

        return { ok: true, movementRemaining: participant.movementRemaining };
    }

    /**
     * P6.3: Lyrian start of turn — the per-turn tracker/window resets and
     * the P6.9 start-of-turn condition tick. The tick runs BEFORE the AP
     * recovery because its resource modifiers (Daze regen penalty, Stun
     * zeroing) feed resetTurnResources.
     *
     * Resets: the per-round ability trackers (Half Rapid "once on each
     * creature every round") and the per-turn windows that last "until the
     * start of your next turn" (Overwatch's 90-degree 90ft cone; Defend's
     * free Dodge/Block and the Dual Wield off-hand attack are cleared by
     * resetTurnResources).
     *
     * Returns the tick result so the AP recovery can honor its resource
     * modifiers; the tick's damage/heal events and Stun/Weakened RP refunds
     * are applied here.
     */
    private processLyrianStartOfTurn(participant: CombatParticipant): LyrianConditionTickResult | undefined {
        // AUDIT-FIX-2 (lore audit #3): capture the tick actor BEFORE the
        // per-turn resets below — the Laceration Injury tick (RB L941) reads
        // the end-of-previous-turn AP ledger (spentAllApThisTurn / ap === 0;
        // AP recovery runs after this method).
        const tickActor = this.lyrianConditionTickActor(participant);

        participant.usedAbilitiesThisRound = [];
        participant.usedHalfRapidTargets = {};
        participant.overwatchCone = null;
        // P6.7: per-turn windows of the Lyrian basic actions — Hunker Down's
        // cover upgrade ("until the start of your next turn"), a committed
        // Dodge/Block defense, the Hide "target of an attack since the end of
        // your last turn" tracker, and the action ledger gating Escape Map's
        // first-action rule + the non-heroic once-per-turn limit.
        participant.hunkeredDown = false;
        participant.declaredDefense = null;
        participant.attackedSinceLastTurn = false;
        participant.lyrianActionsThisTurn = [];
        // AUDIT-FIX-2: the Laceration ledger is consumed by the tick above;
        // the new turn starts fresh.
        participant.spentAllApThisTurn = false;

        // P6.8: "If they are still mortally wounded at the start of their
        // turn, any effects they have active or applied automatically vanish."
        if (participant.isMortallyWounded === true) {
            participant.lyrianConditions = [];
            participant.conditions = [];
            this.emit('combat', {
                type: 'lyrian_mortal_wound_effects_vanished',
                participantId: participant.id
            });
        }

        const conditions = participant.lyrianConditions ?? [];
        // The Laceration Injury is participant state, not a condition — its
        // 1d6 true-damage tick fires even with zero Lyrian conditions
        // (RB L941; AUDIT-FIX-2 lore audit #3).
        if (conditions.length === 0 && !tickActor.hasLacerationInjury) return undefined;
        const tick = tickStartOfTurnConditions(
            conditions,
            tickActor,
            this.lyrianConditionRng()
        );
        participant.lyrianConditions = tick.conditions;
        this.applyLyrianConditionTick(participant, tick);
        return tick;
    }

    /**
     * P6.3: Lyrian end of turn — the P6.9 end-of-turn condition tick:
     * Burning/Hellfire X damage, saveEnds saves (2d10+Toughness vs 11 + the
     * applier's Focus), duration expirations (Static discharge, Daze
     * immunity close, Hellfire grace burn-down), and the Stun/Weakened RP
     * refunds carried on the expiration entries.
     */
    private processLyrianEndOfTurn(participant: CombatParticipant): void {
        const conditions = participant.lyrianConditions ?? [];
        if (conditions.length === 0) return;
        const tick = tickEndOfTurnConditions(
            conditions,
            this.lyrianConditionTickActor(participant),
            this.lyrianConditionRng()
        );
        participant.lyrianConditions = tick.conditions;
        this.applyLyrianConditionTick(participant, tick);
    }

    /**
     * The tick actor: "A save is 2d10+Toughness." (P6.9) + the Laceration
     * Injury flag (AUDIT-FIX-2 lore audit #3, RB L941): "If you use all of
     * your available AP in a turn you immediately receive 1d6 true damage."
     * The start-of-turn tick reports it when the actor carries the injury
     * AND used all of their available AP in the turn that just ended. AP
     * recovery runs AFTER the tick, so ap === 0 here is the end-of-previous-
     * turn state; spentAllApThisTurn is the explicit ledger flag (set by the
     * AP spend paths when the pool reaches 0).
     */
    private lyrianConditionTickActor(participant: CombatParticipant): LyrianConditionTickActor {
        const laceration = participant.hasLacerationInjury === true
            || (participant.injuries ?? []).includes('laceration');
        return {
            toughness: participant.mainStats?.toughness ?? 0,
            hasLacerationInjury:
                laceration
                && (participant.spentAllApThisTurn === true || (participant.ap ?? 0) === 0)
        };
    }

    /** The tick rolls ride the encounter's seeded dice (snapshot/restore safe). */
    private lyrianConditionRng(): LyrianConditionRng {
        return { rollDie: (sides: number) => this.rng.roll(`1d${sides}`) };
    }

    /**
     * P6.3: Apply a condition tick — damage/heal events (canonical catalog
     * order) and the Stun/Weakened "you regain any unused RP lost from this
     * effect" refunds carried on the expiration entries.
     */
    private applyLyrianConditionTick(participant: CombatParticipant, tick: LyrianConditionTickResult): void {
        for (const event of tick.events) {
            if (event.kind === 'damage') this.applyDamage(participant.id, event.amount);
            else this.heal(participant.id, event.amount);
        }
        for (const expiration of tick.expired) {
            if (expiration.rpRefund === undefined) continue;
            participant.rp = (participant.rp ?? 0) + expiration.rpRefund;
            if (participant.maxRp !== undefined) {
                participant.rp = Math.min(participant.maxRp, participant.rp);
            }
        }
    }

    /**
     * P6.3: Upkeep processing at the start of the turn — each active Upkeep
     * is paid from the refreshed pools ("pay the cost at the beginning of
     * your turn or it ends"); one the pools cannot pay is dropped (the
     * effect terminates) with an upkeep_dropped event. Paid from the
     * REFRESHED pools: the AP regain happens first ("Dropping upkeep is not
     * considered an action, but paying upkeep is.").
     */
    private processStartOfTurnUpkeeps(participant: CombatParticipant): void {
        const upkeeps = participant.activeUpkeeps ?? [];
        if (upkeeps.length === 0) return;
        const kept: LyrianUpkeep[] = [];
        for (const upkeep of upkeeps) {
            const apCost = upkeep.apCost ?? 0;
            const manaCost = upkeep.manaCost ?? 0;
            const rpCost = upkeep.rpCost ?? 0;
            const affordable =
                (participant.ap ?? 0) >= apCost &&
                (participant.mana ?? 0) >= manaCost &&
                (participant.rp ?? 0) >= rpCost;
            if (affordable) {
                participant.ap = (participant.ap ?? 0) - apCost;
                participant.mana = (participant.mana ?? 0) - manaCost;
                participant.rp = (participant.rp ?? 0) - rpCost;
                kept.push(upkeep);
                this.emit('combat', {
                    type: 'upkeep_paid',
                    participantId: participant.id,
                    upkeepId: upkeep.id,
                    name: upkeep.name,
                    apCost,
                    manaCost,
                    rpCost
                });
            } else {
                this.emit('combat', {
                    type: 'upkeep_dropped',
                    participantId: participant.id,
                    upkeepId: upkeep.id,
                    name: upkeep.name,
                    reason: 'insufficient-resources'
                });
                // P6.7: Grapple — "This effect ends at the start of your next
                // turn unless you pay Upkeep 4 AP." A dropped grapple upkeep
                // ends the grapple.
                if (upkeep.id.startsWith('grapple:')) {
                    this.releaseLyrianGrapple(participant.id);
                }
            }
        }
        participant.activeUpkeeps = kept;
    }

    /**
     * Process start-of-turn condition effects
     */
    private processStartOfTurnConditions(participant: CombatParticipant): void {
        // P6.3: Lyrian start of turn — per-turn tracker/window resets + the
        // P6.9 start-of-turn condition tick (BEFORE the AP recovery, whose
        // resource modifiers the tick reports).
        const lyrian = this.state?.ruleset === 'lyrian';
        const lyrianTick = lyrian ? this.processLyrianStartOfTurn(participant) : undefined;

        // HIGH-003: Reset reaction at start of turn
        this.resetTurnResources(participant, lyrianTick?.resources);

        // P6.3: Upkeep is paid at the beginning of the turn — after the AP
        // regain, from the refreshed pools.
        if (lyrian) this.processStartOfTurnUpkeeps(participant);

        // LEGENDARY: Reset legendary actions at start of legendary creature's turn
        this.resetLegendaryActions(participant);

        for (const condition of [...participant.conditions]) {
            // Process ongoing effects
            if (condition.ongoingEffects) {
                for (const effect of condition.ongoingEffects) {
                    if (effect.trigger === 'start_of_turn') {
                        if (effect.type === 'damage' && effect.amount) {
                            this.applyDamage(participant.id, effect.amount);
                        } else if (effect.type === 'healing' && effect.amount) {
                            this.heal(participant.id, effect.amount);
                        } else if (effect.type === 'damage' && effect.dice) {
                            const damage = this.rng.roll(effect.dice);
                            this.applyDamage(participant.id, damage);
                        }
                    }
                }
            }

            // Handle duration for START_OF_TURN conditions
            if (condition.durationType === DurationType.START_OF_TURN) {
                this.removeCondition(participant.id, condition.id);
            } else if (condition.durationType === DurationType.ROUNDS && condition.duration !== undefined) {
                // Decrement round-based durations at start of turn
                condition.duration--;
                if (condition.duration <= 0) {
                    this.removeCondition(participant.id, condition.id);
                }
            }
        }
    }

    /**
     * Process end-of-turn condition effects
     */
    private processEndOfTurnConditions(participant: CombatParticipant): void {
        // P6.3: Lyrian end of turn — the P6.9 end-of-turn condition tick.
        if (this.state?.ruleset === 'lyrian') {
            this.processLyrianEndOfTurn(participant);
        }
        for (const condition of [...participant.conditions]) {
            // Process ongoing effects
            if (condition.ongoingEffects) {
                for (const effect of condition.ongoingEffects) {
                    if (effect.trigger === 'end_of_turn') {
                        if (effect.type === 'damage' && effect.amount) {
                            this.applyDamage(participant.id, effect.amount);
                        } else if (effect.type === 'healing' && effect.amount) {
                            this.heal(participant.id, effect.amount);
                        } else if (effect.type === 'damage' && effect.dice) {
                            const damage = this.rng.roll(effect.dice);
                            this.applyDamage(participant.id, damage);
                        }
                    }
                }
            }

            // Handle duration for END_OF_TURN conditions
            if (condition.durationType === DurationType.END_OF_TURN) {
                this.removeCondition(participant.id, condition.id);
            }

            // Handle save-ends conditions
            if (condition.durationType === DurationType.SAVE_ENDS && condition.saveDC && condition.saveAbility) {
                const saveBonus = this.getSaveBonus(participant, condition.saveAbility);
                const degree = this.rng.checkDegree(saveBonus, condition.saveDC);

                if (degree === 'success' || degree === 'critical-success') {
                    this.removeCondition(participant.id, condition.id);
                }
            }
        }
    }

    /**
     * Get saving throw bonus for a participant
     */
    private getSaveBonus(participant: CombatParticipant, ability: Ability): number {
        if (!participant.abilityScores) return 0;

        const score = participant.abilityScores[ability];
        // D&D 5e modifier calculation: (score - 10) / 2
        return Math.floor((score - 10) / 2);
    }

    /**
     * Enhanced nextTurn with condition processing and legendary action reset
     * Now auto-skips dead participants (HP <= 0)
     */
    nextTurnWithConditions(): CombatParticipant | null {
        if (!this.state) return null;

        // V2-03: HP can change outside applyDamage/heal (AF-02 DB→engine
        // sync, GM tools, executeHeal), leaving stale downed flags: an actor
        // healed above 0 keeps "Downed" (actions deadlock — normal actions
        // reject "is Downed", Downed actions reject "not downed"), and an
        // actor at 0 HP without the flag is skipped like the dead — a
        // whole-party-Downed round then stalls with no turn-start AP resets.
        // Re-derive the flags from current HP before the turn advances
        // (idempotent: evaluateDownedState keeps the downed-count record).
        if (this.state.ruleset === 'lyrian') {
            for (const p of [...this.state.participants]) {
                this.applyLyrianDownedTransitions(p.id);
            }
        }

        // P6.8: a Lyrian downed character is NOT dead — "downed players may
        // still use actions with the 'downed' keyword" — so they keep their
        // turn (and their condition ticks). Only the truly dead are skipped;
        // legacy 5e keeps the hp <= 0 skip.
        const isSkipped = (p: CombatParticipant): boolean =>
            this.state?.ruleset === 'lyrian'
                ? p.isDead === true || (p.hp <= 0 && p.isDowned !== true)
                : p.hp <= 0;

        // Process end-of-turn conditions for current participant (if not LAIR)
        const currentParticipant = this.getCurrentParticipant();
        if (currentParticipant && !isSkipped(currentParticipant)) {
            this.processEndOfTurnConditions(currentParticipant);
        }

        // Advance turn, automatically skipping dead participants
        let iterations = 0;
        const maxIterations = this.state.turnOrder.length + 1; // Safety limit
        let newParticipant: CombatParticipant | null = null;

        do {
            // Advance turn index
            this.state.currentTurnIndex++;

            if (this.state.currentTurnIndex >= this.state.turnOrder.length) {
                this.startNewRound(this.state);
            }

            newParticipant = this.getCurrentParticipant();
            iterations++;

            // Exit if we found a living participant or exhausted all options
        } while (
            newParticipant && 
            isSkipped(newParticipant) && 
            iterations < maxIterations
        );

        // Process start-of-turn conditions for new current participant (if alive)
        if (newParticipant && !isSkipped(newParticipant)) {
            this.processStartOfTurnConditions(newParticipant);
        }

        this.emit('combat', {
            type: 'turn_changed',
            round: this.state.round,
            activeParticipantId: newParticipant?.id,
            isLairAction: this.isLairActionPending()
        });

        return newParticipant;
    }

    /**
     * Check if a participant can take actions (not incapacitated)
     */
    canTakeActions(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant || participant.hp <= 0) return false;

        // Check for incapacitating conditions
        return !participant.conditions.some(c => {
            const effects = CONDITION_EFFECTS[c.type];
            return effects.canTakeActions === false;
        });
    }

    /**
     * Check if a participant can take reactions
     */
    canTakeReactions(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant || participant.hp <= 0) return false;

        return !participant.conditions.some(c => {
            const effects = CONDITION_EFFECTS[c.type];
            return effects.canTakeReactions === false;
        });
    }

    /**
     * Validate Action Economy rules
     * Handles: Action/Bonus Action availability and "Bonus Action Spell" rule
     */
    validateActionEconomy(
        participantId: string, 
        actionType: 'action' | 'bonus' | 'reaction',
        spellLevel?: number
    ): { valid: boolean; error?: string } {
        if (!this.state) return { valid: false, error: 'No active combat' };

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return { valid: false, error: 'Participant not found' };

        // 1. Check strict incapacitation
        if (!this.canTakeActions(participantId)) {
            return { valid: false, error: 'Participant is incapacitated' };
        }

        // 2. Check Action availability
        if (actionType === 'action') {
            if (participant.actionUsed) {
                return { valid: false, error: 'Action already used this turn' };
            }
            
            // Bonus Action Spell Rule: If bonus spell cast, Action can only be Cantrip (level 0)
            if (spellLevel !== undefined && spellLevel > 0) {
                if (participant.spellsCast?.bonus !== undefined) {
                    return { valid: false, error: 'Cannot cast leveled spell as Action after casting Bonus Action spell (only Cantrips allowed)' };
                }
            }
        } 
        else if (actionType === 'bonus') {
            if (participant.bonusActionUsed) {
                return { valid: false, error: 'Bonus Action already used this turn' };
            }

            // Bonus Action Spell Rule: If casting spell as BA, no leveled Action spell allowed
            if (spellLevel !== undefined) {
                // If we already cast a leveled action spell, we cannot cast a BA spell
                if (participant.spellsCast?.action !== undefined && participant.spellsCast.action > 0) {
                     return { valid: false, error: 'Cannot cast Bonus Action spell if leveled spell was cast as Action' };
                }
            }
        }
        else if (actionType === 'reaction') {
            if (!this.canTakeReactions(participantId)) {
                return { valid: false, error: 'Cannot take reactions (incapacitated or condition)' };
            }
            if (participant.reactionUsed) {
                return { valid: false, error: 'Reaction already used this round' };
            }
        }

        return { valid: true };
    }

    /**
     * Commit an action to the economy tracking
     */
    commitAction(
        participantId: string, 
        actionType: 'action' | 'bonus' | 'reaction', 
        spellLevel?: number
    ): void {
        if (!this.state) return;
        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return;

        if (!participant.spellsCast) participant.spellsCast = {};

        if (actionType === 'action') {
            participant.actionUsed = true;
            if (spellLevel !== undefined) participant.spellsCast.action = spellLevel;
        } else if (actionType === 'bonus') {
            participant.bonusActionUsed = true;
            if (spellLevel !== undefined) participant.spellsCast.bonus = spellLevel;
        } else if (actionType === 'reaction') {
            participant.reactionUsed = true;
            if (spellLevel !== undefined) participant.spellsCast.reaction = spellLevel;
        }
    }

    /**
     * HIGH-003: Check if two positions are adjacent (within 1 tile - 8-directional)
     */
    isAdjacent(pos1: { x: number; y: number }, pos2: { x: number; y: number }): boolean {
        const dx = Math.abs(pos1.x - pos2.x);
        const dy = Math.abs(pos1.y - pos2.y);
        return dx <= 1 && dy <= 1 && !(dx === 0 && dy === 0);
    }

    /**
     * HIGH-003: Get adjacent enemies that could make opportunity attacks
     * @param moverId - The creature that is moving
     * @param fromPos - Starting position
     * @param toPos - Target position
     * @returns Array of participants who can make opportunity attacks
     */
    getOpportunityAttackers(
        moverId: string,
        fromPos: { x: number; y: number },
        toPos: { x: number; y: number }
    ): CombatParticipant[] {
        if (!this.state) return [];

        const mover = this.state.participants.find(p => p.id === moverId);
        if (!mover) return [];

        // If mover has disengaged, no opportunity attacks are provoked
        if (mover.hasDisengaged) return [];

        const attackers: CombatParticipant[] = [];

        for (const p of this.state.participants) {
            // Skip self
            if (p.id === moverId) continue;

            // Skip defeated participants
            if (p.hp <= 0) continue;

            // Skip same faction (allies don't attack each other)
            if (p.isEnemy === mover.isEnemy) continue;

            // Skip if reaction already used
            if (p.reactionUsed) continue;

            // Skip if no position
            if (!p.position) continue;

            // Check if creature was adjacent to mover at start and is no longer adjacent at end
            const wasAdjacent = this.isAdjacent(fromPos, p.position);
            const stillAdjacent = this.isAdjacent(toPos, p.position);

            // Opportunity attack triggers when leaving threatened square (was adjacent, now not)
            if (wasAdjacent && !stillAdjacent) {
                attackers.push(p);
            }
        }

        return attackers;
    }

    /**
     * HIGH-003: Execute an opportunity attack
     * Uses simplified attack: d20 + attacker's initiative bonus vs target's initiative + 10
     * Damage is fixed at 1d6 + 2 for simplicity
     */
    executeOpportunityAttack(
        attackerId: string,
        targetId: string
    ): CombatActionResult {
        if (!this.state) throw new Error('No active combat');

        const attacker = this.state.participants.find(p => p.id === attackerId);
        const target = this.state.participants.find(p => p.id === targetId);

        if (!attacker) throw new Error(`Attacker ${attackerId} not found`);
        if (!target) throw new Error(`Target ${targetId} not found`);

        // P6.2 Surprise: an opportunity attack counts as "attacked once".
        this.restoreSurprisedRp(target);

        // Mark reaction as used
        attacker.reactionUsed = true;

        // Use the combatants' real numbers when the encounter has them. The
        // initiative-based estimate is only a fallback: on its own it turned
        // a high or low initiative bonus into an absurd attack bonus or AC.
        const attackBonus = attacker.attackBonus ?? attacker.initiativeBonus + 2;
        const targetAC = target.ac
            ?? 10 + (target.initiativeBonus > 0 ? Math.floor(target.initiativeBonus / 2) : 0);

        // Fixed damage for opportunity attacks: 1d6 + 2. Rolled via
        // rollDamageDetailed so a critical can double the DICE (same RNG
        // consumption as roll('1d6') — one d6 either way).
        const oppDice = this.rng.rollDamageDetailed('1d6');
        const baseDamage = oppDice.diceTotal + 2;

        const hpBefore = target.hp;
        const attackRoll = this.rng.checkDegreeDetailed(attackBonus, targetAC);

        let damageDealt = 0;
        if (attackRoll.isHit) {
            // 5e crit doubles the dice, modifiers once (see executeAttack;
            // the Lyrian max-damage crit rule lives in lyrian-attack-resolver).
            damageDealt = attackRoll.isCrit
                ? Math.max(0, oppDice.diceTotal + this.rng.rollDamageDetailed('1d6').diceTotal + 2)
                : baseDamage;
            target.hp = Math.max(0, target.hp - damageDealt);
        }

        const defeated = target.hp <= 0;

        // Build detailed breakdown
        let breakdown = `⚡ OPPORTUNITY ATTACK by ${attacker.name}!\n`;
        breakdown += `🎲 Attack Roll: d20(${attackRoll.roll}) + ${attackBonus} = ${attackRoll.total} vs AC ${targetAC}\n`;

        if (attackRoll.isNat20) {
            breakdown += `   ⭐ NATURAL 20!\n`;
        } else if (attackRoll.isNat1) {
            breakdown += `   💀 NATURAL 1!\n`;
        }

        breakdown += `   ${attackRoll.isHit ? '✅ HIT' : '❌ MISS'}`;

        if (attackRoll.isHit) {
            breakdown += attackRoll.isCrit ? ' (CRITICAL!)' : '';
            breakdown += `\n\n💥 Damage: ${damageDealt}${attackRoll.isCrit ? ' (crit)' : ''}\n`;
            breakdown += `   ${target.name}: ${hpBefore} → ${target.hp}/${target.maxHp} HP`;
            if (defeated) {
                breakdown += ` [DEFEATED]`;
            }
        }

        const message = attackRoll.isHit
            ? `OPPORTUNITY ATTACK HIT! ${attacker.name} strikes ${target.name} for ${damageDealt} damage`
            : `OPPORTUNITY ATTACK MISS! ${attacker.name}'s attack misses ${target.name}`;

        this.emit('combat', {
            type: 'opportunity_attack',
            result: {
                attacker: attacker.name,
                target: target.name,
                roll: attackRoll.roll,
                total: attackRoll.total,
                ac: targetAC,
                hit: attackRoll.isHit,
                crit: attackRoll.isCrit,
                damage: damageDealt,
                targetHp: target.hp
            }
        });

        return {
            type: 'attack',
            actor: { id: attacker.id, name: attacker.name },
            target: { id: target.id, name: target.name, hpBefore, hpAfter: target.hp, maxHp: target.maxHp },
            attackRoll,
            damage: damageDealt,
            success: attackRoll.isHit,
            defeated,
            message,
            detailedBreakdown: breakdown
        };
    }

    /**
     * HIGH-003: Mark a participant as having taken the disengage action
     */
    disengage(participantId: string): void {
        if (!this.state) return;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (participant) {
            participant.hasDisengaged = true;
        }
    }

    /**
     * Check if attacks against a participant have advantage
     */
    attacksAgainstHaveAdvantage(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return false;

        return participant.conditions.some(c => {
            const effects = CONDITION_EFFECTS[c.type];
            return effects.attacksAgainstAdvantage === true;
        });
    }

    /**
     * Check if a participant's attacks have disadvantage
     */
    attacksHaveDisadvantage(participantId: string): boolean {
        if (!this.state) return false;

        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) return false;

        return participant.conditions.some(c => {
            const effects = CONDITION_EFFECTS[c.type];
            return effects.attackDisadvantage === true;
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // P6.6 — LYRIAN TACTICAL MOVEMENT, COVER, JUMPING, FALLING & DRAGGING
    //
    // The rules live in the pure lyrian-movement.ts module (canon quoted
    // there); these methods are the engine-side wiring: AP pools, positions,
    // the Prone condition, and pubsub announcements. "LLM describes, engine
    // validates."
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * P6.6: Occupants of a square from engine state — every other positioned
     * participant. Enemies block movement, allies pass (L536); tiny occupants
     * share the space and block no one (P2.3).
     */
    private lyrianOccupantsAt(
        square: { x: number; y: number },
        moverId: string
    ): LyrianMoveOccupant[] {
        if (!this.state) return [];
        return this.state.participants
            .filter(p =>
                p.id !== moverId &&
                p.position !== undefined &&
                p.position.x === square.x &&
                p.position.y === square.y)
            .map(p => ({ isEnemy: p.isEnemy === true, size: p.size ?? 'medium' }));
    }

    /**
     * P6.6: Lyrian Move action — "Every character may on their turn spend
     * 1 AP to move up to their movement speed" (L528), repeatable "each time
     * spending 1 AP again" (L530). Difficult terrain doubles the crossed
     * distance (L532); prone cannot Move (L534 — Stand/Crawl instead);
     * dragging an ally halves speed (L550); enemies block the path and a
     * mover may not end in another character's space (L536, tiny sharing
     * P2.3). Voluntary movement may provoke opportunity attacks (L538).
     */
    lyrianMoveAction(
        participantId: string,
        options: LyrianMoveActionOptions
    ): LyrianMoveActionResult {
        const empty: LyrianMoveActionResult = {
            ok: false, apSpent: 0, apRemaining: null,
            effectiveDistanceFt: 0, effectiveSpeedFt: 0,
            crawlAvailable: false, moved: false,
            draggedAllyId: null, opportunityAttackers: []
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ...empty, error: `Participant ${participantId} not found` };
        }

        const result = resolveLyrianMove({
            actorAp: actor.ap ?? 0,
            speedFt: actor.speed ?? LYRIAN_DEFAULT_SPEED_FT,
            distanceFt: options.distanceFt,
            difficultTerrainFt: options.difficultTerrainFt,
            isProne: this.hasCondition(participantId, ConditionType.PRONE) || actor.isDowned === true,
            isDraggingAlly: actor.draggingAllyId != null,
            moverSize: actor.size ?? 'medium',
            pathSquareOccupants: (options.pathSquares ?? []).map(sq =>
                this.lyrianOccupantsAt(sq, participantId))
        });

        if (!result.resolved) {
            return {
                ...empty,
                error: result.details ?? `Move rejected: ${result.reason}`,
                reason: result.reason ?? undefined,
                effectiveDistanceFt: result.effectiveDistanceFt,
                effectiveSpeedFt: result.effectiveSpeedFt,
                crawlAvailable: result.crawlAvailable,
                draggedAllyId: actor.draggingAllyId ?? null
            };
        }

        // Spend the AP and move — the movement "has to be done in 1 go"
        // (L528) and is repeatable while AP remains (L530).
        actor.ap = (actor.ap ?? 0) - result.apCost;
        let moved = false;
        let opportunityAttackers: string[] = [];
        if (options.targetPosition) {
            const fromPos = actor.position
                ? { x: actor.position.x, y: actor.position.y }
                : undefined;
            actor.position = {
                x: options.targetPosition.x,
                y: options.targetPosition.y,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            moved = true;
            // "A character leaving the threatened range of an enemy by moving
            // may provoke an Attack of Opportunity" (L538).
            if (fromPos) {
                opportunityAttackers = this.getOpportunityAttackers(
                    participantId, fromPos, actor.position
                ).map(p => p.id);
            }
            // Grab Ally: "allowing you to move them with you" (L834) — the
            // dragged ally travels with the actor.
            const allyId = actor.draggingAllyId;
            const ally = allyId
                ? this.state.participants.find(p => p.id === allyId)
                : undefined;
            if (ally?.position) {
                ally.position = { ...actor.position };
            }
        }

        this.emit('combat', {
            type: 'lyrian_move',
            participantId,
            apSpent: result.apCost,
            distanceFt: options.distanceFt,
            effectiveDistanceFt: result.effectiveDistanceFt,
            effectiveSpeedFt: result.effectiveSpeedFt,
            moved,
            position: actor.position ?? null,
            draggedAllyId: actor.draggingAllyId ?? null
        });

        return {
            ok: true,
            apSpent: result.apCost,
            apRemaining: result.apRemaining,
            effectiveDistanceFt: result.effectiveDistanceFt,
            effectiveSpeedFt: result.effectiveSpeedFt,
            crawlAvailable: false,
            moved,
            position: actor.position
                ? { x: actor.position.x, y: actor.position.y }
                : undefined,
            draggedAllyId: actor.draggingAllyId ?? null,
            opportunityAttackers
        };
    }

    /**
     * P6.6: Stand — "Stand: 1 AP: Removes the Prone condition." (L860). The
     * prone alternative when the move action is blocked (L534); Crawl
     * (2 AP, 5ft, L824) is the other.
     */
    useLyrianStand(participantId: string): LyrianStandActionResult {
        if (!this.state) return { ok: false, error: 'No active combat', apSpent: 0, proneRemoved: false };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ok: false, error: `Participant ${participantId} not found`, apSpent: 0, proneRemoved: false };
        }
        const ap = actor.ap ?? 0;
        if (ap < LYRIAN_STAND_AP_COST) {
            return {
                ok: false,
                error: `Stand costs ${LYRIAN_STAND_AP_COST} AP (L860) — actor has ${ap} AP`,
                apSpent: 0,
                proneRemoved: false
            };
        }
        actor.ap = ap - LYRIAN_STAND_AP_COST;
        let proneRemoved = this.removeConditionsByType(participantId, ConditionType.PRONE) > 0;
        // Also clear a Lyrian 'prone' condition instance (P6.9 catalog).
        const lyrian = actor.lyrianConditions ?? [];
        if (lyrian.some(c => c.id === 'prone')) {
            actor.lyrianConditions = lyrian.filter(c => c.id !== 'prone');
            proneRemoved = true;
        }
        this.emit('combat', {
            type: 'lyrian_stand',
            participantId,
            apSpent: LYRIAN_STAND_AP_COST,
            proneRemoved
        });
        return { ok: true, apSpent: LYRIAN_STAND_AP_COST, proneRemoved };
    }

    /**
     * P6.6: Jump — "As part of a movement, a character may jump by using
     * their athletics skill. The jump distance is equal to the value of the
     * skill check. If you moved 5 or more feet before jumping, it increases
     * by 10." (L542). A jump is part of a movement, so it rides the same
     * AP-per-Speed-increment economy (L542's own example: a 40ft jump at
     * 20ft speed costs 2 AP).
     */
    lyrianJumpAction(
        participantId: string,
        options: LyrianJumpActionOptions
    ): LyrianJumpActionResult {
        const empty: LyrianJumpActionResult = {
            ok: false, jumpDistanceFt: 0, runUpBonusFt: 0, hasRunUp: false,
            apSpent: 0, apRemaining: null, moved: false, opportunityAttackers: []
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ...empty, error: `Participant ${participantId} not found` };
        }

        const result = resolveLyrianJump({
            actorAp: actor.ap ?? 0,
            athleticsFt: options.athleticsFt,
            movedBeforeJumpFt: options.movedBeforeJumpFt,
            speedFt: actor.speed ?? LYRIAN_DEFAULT_SPEED_FT
        });
        if (!result.resolved) {
            return {
                ...empty,
                error: result.details ?? 'Jump rejected',
                jumpDistanceFt: result.jumpDistanceFt,
                runUpBonusFt: result.runUpBonusFt,
                hasRunUp: result.hasRunUp
            };
        }

        actor.ap = (actor.ap ?? 0) - result.apCost;
        let moved = false;
        let opportunityAttackers: string[] = [];
        if (options.targetPosition) {
            const fromPos = actor.position
                ? { x: actor.position.x, y: actor.position.y }
                : undefined;
            actor.position = {
                x: options.targetPosition.x,
                y: options.targetPosition.y,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            moved = true;
            if (fromPos) {
                opportunityAttackers = this.getOpportunityAttackers(
                    participantId, fromPos, actor.position
                ).map(p => p.id);
            }
        }

        this.emit('combat', {
            type: 'lyrian_jump',
            participantId,
            jumpDistanceFt: result.jumpDistanceFt,
            runUpBonusFt: result.runUpBonusFt,
            apSpent: result.apCost,
            moved,
            position: actor.position ?? null
        });

        return {
            ok: true,
            jumpDistanceFt: result.jumpDistanceFt,
            runUpBonusFt: result.runUpBonusFt,
            hasRunUp: result.hasRunUp,
            apSpent: result.apCost,
            apRemaining: result.apRemaining,
            moved,
            position: actor.position
                ? { x: actor.position.x, y: actor.position.y }
                : undefined,
            opportunityAttackers
        };
    }

    /**
     * P6.6: Falling — "For every 10 feet fallen, a character takes 1d6 true
     * damage. If they took 30ft or more of fall damage, they also fall
     * prone." (L544; reuses the P6.10 computeLyrianFallDamage). An
     * intentional jump off a high place treats the fall as 30ft lower
     * before damage (L546).
     */
    applyLyrianFallDamage(
        participantId: string,
        options: LyrianFallActionOptions
    ): LyrianFallActionResult {
        const empty: LyrianFallActionResult = {
            ok: false, fall: null, hpBefore: 0, hpAfter: 0, prone: false
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ...empty, error: `Participant ${participantId} not found` };
        }

        const result = resolveLyrianFall({
            fallFt: options.fallFt,
            intentionalJump: options.intentionalJump,
            rollDie: options.rollDie,
            seed: options.seed,
            // Engine-backed fallback: ride the encounter's seeded stream when the
            // GM injected no roller or seed, so replay rewinds with
            // snapshot()/restore() instead of diverging on Math.random().
            random:
                options.random ??
                (options.rollDie === undefined && options.seed === undefined
                    ? () => this.random()
                    : undefined),
        });
        const hpBefore = actor.hp;
        // Fall damage is true damage (L544) — applied raw.
        if (result.damage.total > 0) this.applyDamage(participantId, result.damage.total);
        // "If they took 30ft or more of fall damage, they also fall prone" (L544).
        if (result.prone) {
            this.applyCondition(participantId, {
                type: ConditionType.PRONE,
                durationType: DurationType.PERMANENT,
                sourceId: 'fall-damage',
                metadata: {
                    effectiveFallFt: result.effectiveFallFt,
                    intentionalJump: options.intentionalJump === true
                }
            });
        }

        this.emit('combat', {
            type: 'lyrian_fall',
            participantId,
            fallFt: result.fallFt,
            effectiveFallFt: result.effectiveFallFt,
            damage: result.damage.total,
            prone: result.prone
        });

        return {
            ok: true,
            fall: result,
            hpBefore,
            hpAfter: actor.hp,
            prone: result.prone
        };
    }

    /**
     * P6.6: Wall-slam knockback — "When a character is knocked back through
     * an ability, but is unable to move back the full distance, they also
     * take fall damage. The fall distance in this case is equal to the
     * distance they were unable to move." (L544). Knockbacks and other
     * forced movements do not provoke (L538).
     */
    applyLyrianWallSlam(
        participantId: string,
        options: LyrianWallSlamActionOptions
    ): LyrianWallSlamActionResult {
        const empty: LyrianWallSlamActionResult = {
            ok: false, slam: null, hpBefore: 0, hpAfter: 0, prone: false, moved: false
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ...empty, error: `Participant ${participantId} not found` };
        }

        const result = resolveLyrianWallSlam({
            knockbackFt: options.knockbackFt,
            spaceAvailableFt: options.spaceAvailableFt,
            rollDie: options.rollDie,
            seed: options.seed,
            // Engine-backed fallback: ride the encounter's seeded stream (see
            // applyLyrianFallDamage) so replay rewinds with snapshot()/restore().
            random:
                options.random ??
                (options.rollDie === undefined && options.seed === undefined
                    ? () => this.random()
                    : undefined),
        });
        const hpBefore = actor.hp;
        if (result.fall && result.fall.total > 0) {
            this.applyDamage(participantId, result.fall.total);
        }
        if (result.prone) {
            this.applyCondition(participantId, {
                type: ConditionType.PRONE,
                durationType: DurationType.PERMANENT,
                sourceId: 'wall-slam',
                metadata: { blockedFt: result.blockedFt }
            });
        }
        let moved = false;
        if (options.toPosition && result.movedFt > 0) {
            actor.position = {
                x: options.toPosition.x,
                y: options.toPosition.y,
                ...(actor.position?.z !== undefined ? { z: actor.position.z } : {})
            };
            moved = true;
        }

        this.emit('combat', {
            type: 'lyrian_wall_slam',
            participantId,
            movedFt: result.movedFt,
            blockedFt: result.blockedFt,
            damage: result.fall?.total ?? 0,
            prone: result.prone,
            moved
        });

        return {
            ok: true,
            slam: result,
            hpBefore,
            hpAfter: actor.hp,
            prone: result.prone,
            moved,
            position: moved && actor.position
                ? { x: actor.position.x, y: actor.position.y }
                : undefined
        };
    }

    /**
     * P6.6: Grab Ally — "1 AP: You grab hold of a downed ally, allowing you
     * to move them with you. Your movement speed is halved while holding on
     * to an ally. Requires at least 1 hand free and does not work on allies
     * that are not Downed. Letting go can be done for 0 AP." (L834; L550).
     * Pass `null` as the allyId to let go.
     */
    grabLyrianAlly(
        participantId: string,
        allyId: string | null
    ): LyrianGrabAllyActionResult {
        const speedFt = this.state?.participants.find(p => p.id === participantId)?.speed
            ?? LYRIAN_DEFAULT_SPEED_FT;
        const empty: LyrianGrabAllyActionResult = {
            ok: false, apSpent: 0, apRemaining: null,
            draggingAllyId: null, draggedSpeedFt: speedFt, released: false
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return { ...empty, error: `Participant ${participantId} not found` };
        }

        // "Letting go can be done for 0 AP." (L834)
        if (allyId === null) {
            const released = actor.draggingAllyId != null;
            actor.draggingAllyId = null;
            this.emit('combat', {
                type: 'lyrian_release_ally',
                participantId,
                released
            });
            return {
                ok: true,
                apSpent: LYRIAN_RELEASE_ALLY_AP_COST,
                apRemaining: actor.ap ?? 0,
                draggingAllyId: null,
                draggedSpeedFt: actor.speed ?? LYRIAN_DEFAULT_SPEED_FT,
                released
            };
        }

        const ally = this.state.participants.find(p => p.id === allyId);
        if (!ally) {
            return {
                ...empty,
                error: `Ally ${allyId} not found`,
                draggingAllyId: actor.draggingAllyId ?? null
            };
        }

        const result = resolveLyrianGrabAlly({
            actorAp: actor.ap ?? 0,
            // "does not work on allies that are not Downed" (L834) —
            // Downed is the 0-HP band (P6.1).
            allyIsDowned: ally.isDowned === true || ally.hp <= 0,
            allyIsEnemy: ally.isEnemy === true,
            alreadyDragging: actor.draggingAllyId != null
        });
        if (!result.grabbed) {
            return {
                ...empty,
                error: result.details ?? `Grab rejected: ${result.reason}`,
                reason: result.reason ?? undefined,
                draggingAllyId: actor.draggingAllyId ?? null
            };
        }

        actor.ap = (actor.ap ?? 0) - result.apCost;
        actor.draggingAllyId = allyId;
        this.emit('combat', {
            type: 'lyrian_grab_ally',
            participantId,
            allyId,
            apSpent: result.apCost,
            draggedSpeedFt: computeLyrianDraggedSpeed(actor.speed ?? LYRIAN_DEFAULT_SPEED_FT)
        });

        return {
            ok: true,
            apSpent: result.apCost,
            apRemaining: actor.ap,
            draggingAllyId: allyId,
            draggedSpeedFt: computeLyrianDraggedSpeed(
                actor.speed ?? LYRIAN_DEFAULT_SPEED_FT
            ),
            released: false
        };
    }

    /**
     * P6.6: Cover defense for a participant — the pure getLyrianCoverDefense
     * (lyrian-movement.ts) with the participant's current evasion/guard as
     * the base. Feed effectiveEvasion/effectiveGuard/blocksLineOfSight into
     * the P6.5 attack resolver (`inFullCover`).
     */
    resolveLyrianCoverDefense(
        participantId: string,
        options: { coverTier: string; peeking?: boolean; coverDestroyed?: boolean }
    ): LyrianCoverDefenseResult {
        if (!this.state) throw new Error('No active combat');
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) throw new Error(`Participant ${participantId} not found`);
        return getLyrianCoverDefense({
            coverTier: options.coverTier,
            peeking: options.peeking,
            coverDestroyed: options.coverDestroyed,
            baseEvasion: actor.evasion,
            baseGuard: actor.guard
        });
    }

    /**
     * P6.7: End an active grapple — the grappler releases ("You may end this
     * effect at any time for 0 RP"), the grappled target escapes (escape power
     * reached 8), or the 4 AP Upkeep was dropped at the start of the turn
     * ("This effect ends at the start of your next turn unless you pay Upkeep
     * 4 AP"). Clears both ends of the hold and the grappler's upkeep entry.
     */
    releaseLyrianGrapple(grapplerId: string): { ok: boolean; targetId: string | null; error?: string } {
        if (!this.state) return { ok: false, targetId: null, error: 'No active combat' };
        const grappler = this.state.participants.find(p => p.id === grapplerId);
        if (!grappler) {
            return { ok: false, targetId: null, error: `Participant ${grapplerId} not found` };
        }
        const targetId = grappler.grapplingTargetId ?? null;
        if (!targetId) {
            return { ok: false, targetId: null, error: `${grappler.name} is not grappling` };
        }
        const target = this.state.participants.find(p => p.id === targetId);
        if (target) {
            target.grappledBy = null;
            target.grappleEscapePower = 0;
            this.removeConditionsByType(target.id, ConditionType.GRAPPLED);
        }
        grappler.grapplingTargetId = null;
        grappler.activeUpkeeps = (grappler.activeUpkeeps ?? [])
            .filter(u => !u.id.startsWith('grapple:'));
        this.emit('combat', {
            type: 'lyrian_grapple_ended',
            participantId: grapplerId,
            targetId
        });
        return { ok: true, targetId };
    }

    /**
     * P6.7: Dice for the Lyrian action handlers (attack accuracy/damage ride
     * the encounter's seeded stream, snapshot/restore safe — a rolled-back
     * call replays with the same rolls).
     */
    lyrianDice(): { rollD20: () => number; rollDie: (sides: number) => number } {
        return {
            rollD20: () => this.rng.roll('1d20'),
            rollDie: (sides: number) => this.rng.roll(`1d${sides}`)
        };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // P6.8 — DOWNED / MORTAL WOUND TRANSITIONS (encounter-conclusion wiring)
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * P6.8: Evaluate a Lyrian participant's HP against the Downed / Mortally
     * Wounded thresholds and persist the result:
     *   - grunt at hp <= 0: instant death ("grunts always instantly die if
     *     they are reduced to 0") — carried on the shared isDead flag
     *     (kept at P12.4: legacy death saves still read it);
     *   - non-grunt at hp <= 0: Downed + Prone, `downedCountThisCombat`
     *     incremented on a FRESH downing — healing above 0 HP recovers the
     *     character but keeps the count (the per-combat injury record);
     *   - non-grunt at hp <= -maxHp: Mortally Wounded (superset of Downed).
     *
     * Idempotent — applyDamage/heal call it after every application.
     */
    applyLyrianDownedTransitions(participantId: string): LyrianDownedTransitionResult {
        if (!this.state) return { ok: false, participantId, error: 'No active combat' };
        const participant = this.state.participants.find(p => p.id === participantId);
        if (!participant) {
            return { ok: false, participantId, error: `Participant ${participantId} not found` };
        }
        if (this.state.ruleset !== 'lyrian') {
            return {
                ok: false, participantId,
                error: 'Downed/Mortal Wound transitions are Lyrian (P6.8) — this encounter runs the legacy 5e ruleset'
            };
        }

        const wasDowned = participant.isDowned === true || participant.isMortallyWounded === true;
        const result = evaluateDownedState({
            unitTier: participant.unitTier ?? 'pc',
            hp: participant.hp,
            maxHp: participant.maxHp,
            downedCountThisCombat: participant.downedCountThisCombat ?? 0,
            alreadyDowned: wasDowned
        });

        participant.isDowned = result.downed;
        participant.isMortallyWounded = result.mortallyWounded;
        participant.downedCountThisCombat = result.downedCountThisCombat;
        if (result.dead) {
            // Grunt instant death — the 5e isDead flag carries it (P12.4).
            participant.isDead = true;
        }

        let proneApplied = false;
        if (result.downed && !this.hasCondition(participantId, ConditionType.PRONE)) {
            this.applyCondition(participantId, {
                type: ConditionType.PRONE,
                durationType: DurationType.PERMANENT,
                sourceId: 'downed'
            });
            proneApplied = true;
        }

        this.emit('combat', {
            type: 'lyrian_downed_state',
            participantId,
            status: result.status,
            newlyDowned: result.newlyDowned,
            downedCountThisCombat: result.downedCountThisCombat,
            recovered: wasDowned && result.status === 'active'
        });

        return {
            ok: true,
            participantId,
            status: result.status,
            downed: result.downed,
            mortallyWounded: result.mortallyWounded,
            dead: result.dead,
            newlyDowned: result.newlyDowned,
            downedCountThisCombat: result.downedCountThisCombat,
            proneApplied,
            recovered: wasDowned && result.status === 'active',
            breakdown: result.breakdown
        };
    }

    /**
     * P6.8: Resolve one of the four Downed Actions (rulebook L866-876) for a
     * Lyrian participant: Crawl (2 AP, 5ft while Prone), Grit (2 AP, heal 4),
     * Play Dead (4 AP, feign death), Throw Rock (2 AP, 2 damage at a target
     * up to 40ft, Sure Hit/Full Pierce). The pure engine validates (dead /
     * mortally wounded / not downed / AP / range); this method pays the AP
     * and applies the resolved effects to the live state.
     */
    useLyrianDownedAction(
        participantId: string,
        action: LyrianDownedAction,
        options: LyrianDownedActionOptions = {}
    ): LyrianDownedActionResult {
        const empty: LyrianDownedActionResult = {
            ok: false, action, apSpent: 0, apRemaining: null,
            effects: {}, message: '', breakdown: []
        };
        if (!this.state) return { ...empty, error: 'No active combat' };
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) return { ...empty, error: `Participant ${participantId} not found` };
        if (this.state.ruleset !== 'lyrian') {
            return {
                ...empty,
                error: 'Downed actions are Lyrian (P6.8) — this encounter runs the legacy 5e ruleset'
            };
        }

        // The transitions are the single source of truth for the downed /
        // mortally wounded / dead flags — sync them from current HP first.
        this.applyLyrianDownedTransitions(participantId);

        // "This state ends when you take any action other than Play Dead."
        let playingDeadEnded: boolean | undefined;
        if (actor.playingDead === true && action !== 'play_dead') {
            actor.playingDead = false;
            playingDeadEnded = true;
        }

        // Throw Rock range: the declared target's distance (Chebyshev * 5ft).
        let targetDistanceFt = options.targetDistanceFt;
        if (targetDistanceFt === undefined && options.targetId) {
            const target = this.state.participants.find(p => p.id === options.targetId);
            if (target?.position && actor.position) {
                targetDistanceFt = Math.max(
                    Math.abs(target.position.x - actor.position.x),
                    Math.abs(target.position.y - actor.position.y)
                ) * 5;
            }
        }

        const result = resolveDownedAction({
            action,
            downed: actor.isDowned === true,
            mortallyWounded: actor.isMortallyWounded === true,
            dead: actor.isDead === true,
            ap: actor.ap ?? 0,
            hp: actor.hp,
            maxHp: actor.maxHp,
            targetDistanceFt
        });
        if (!result.resolved) {
            return {
                ...empty,
                error: result.reason ?? 'Downed action rejected',
                playingDeadEnded,
                breakdown: result.breakdown
            };
        }

        actor.ap = (actor.ap ?? 0) - result.apCost;

        if (action === 'crawl' && options.targetPosition && actor.position) {
            actor.position = {
                ...options.targetPosition,
                ...(actor.position.z !== undefined ? { z: actor.position.z } : {})
            };
        }
        if (action === 'grit' && result.effects.healAmount !== undefined) {
            // The heal hook re-runs the transitions: Grit above 0 HP recovers.
            this.heal(participantId, result.effects.healAmount);
        }
        if (action === 'play_dead') {
            actor.playingDead = true;
        }
        if (action === 'throw_rock' && options.targetId && result.effects.damage !== undefined) {
            // Sure Hit / Full Pierce — no roll; the target's own downed
            // transitions fire through applyDamage.
            this.applyDamage(options.targetId, result.effects.damage);
        }

        const canon = LYRIAN_DOWNED_ACTIONS[action];
        this.emit('combat', {
            type: 'lyrian_downed_action',
            participantId,
            action,
            apSpent: result.apCost
        });
        return {
            ok: true,
            action,
            apSpent: result.apCost,
            apRemaining: actor.ap ?? 0,
            effects: result.effects,
            playingDeadEnded,
            message: `${actor.name} uses ${canon.name} (${result.apCost} AP)`,
            breakdown: result.breakdown
        };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // P6.9 — LYRIAN CONDITIONS WIRING (lyrian-conditions persistence)
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * P6.9: Apply a Lyrian condition to a participant. The pure engine owns
     * the transitions (stacking suppression, parameterized values, the
     * immediate AP/RP losses of Daze/Stun/Weakened/Shaken); this method
     * persists the result onto the participant and applies the resource
     * deltas to the pools. The start/end-of-turn ticks (advance) then run it.
     */
    lyrianApplyCondition(
        participantId: string,
        input: LyrianConditionApplyInput
    ): LyrianConditionParticipantApplyResult {
        if (!this.state) {
            return { ok: false, participantId, conditions: [], applied: false, error: 'No active combat' };
        }
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return {
                ok: false, participantId, conditions: [], applied: false,
                error: `Participant ${participantId} not found`
            };
        }
        if (this.state.ruleset !== 'lyrian') {
            return {
                ok: false, participantId, conditions: actor.lyrianConditions ?? [], applied: false,
                error: 'Lyrian conditions require a Lyrian encounter (P6.9) — this encounter runs the legacy 5e ruleset'
            };
        }

        const result = applyLyrianConditionPure(actor.lyrianConditions ?? [], {
            ...input,
            currentAp: input.currentAp ?? actor.ap ?? 0,
            currentRp: input.currentRp ?? actor.rp ?? 0,
            maxAp: input.maxAp ?? actor.maxAp
        });
        actor.lyrianConditions = result.conditions;
        if (result.apDelta) {
            actor.ap = Math.max(0, (actor.ap ?? 0) + result.apDelta);
        }
        if (result.rpDelta) {
            actor.rp = Math.max(0, (actor.rp ?? 0) + result.rpDelta);
        }
        this.emit('combat', {
            type: 'lyrian_condition_applied',
            participantId,
            conditionId: input.id,
            applied: result.applied,
            reason: result.reason
        });
        return { ...result, ok: true, participantId };
    }

    /**
     * P6.9: Remove a Lyrian condition (Petrify only by effects that
     * explicitly state it). Stun/Weakened refund the RP lost to the effect.
     */
    lyrianRemoveCondition(
        participantId: string,
        conditionId: LyrianConditionId,
        options?: LyrianConditionRemoveOptions
    ): LyrianConditionParticipantRemoveResult {
        if (!this.state) {
            return { ok: false, participantId, conditions: [], removed: false, error: 'No active combat' };
        }
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) {
            return {
                ok: false, participantId, conditions: [], removed: false,
                error: `Participant ${participantId} not found`
            };
        }
        if (this.state.ruleset !== 'lyrian') {
            return {
                ok: false, participantId, conditions: actor.lyrianConditions ?? [], removed: false,
                error: 'Lyrian conditions require a Lyrian encounter (P6.9) — this encounter runs the legacy 5e ruleset'
            };
        }

        const result = removeLyrianConditionPure(actor.lyrianConditions ?? [], conditionId, options);
        actor.lyrianConditions = result.conditions;
        if (result.rpRefund !== undefined) {
            actor.rp = (actor.rp ?? 0) + result.rpRefund;
            if (actor.maxRp !== undefined) {
                actor.rp = Math.min(actor.maxRp, actor.rp);
            }
        }
        this.emit('combat', {
            type: 'lyrian_condition_removed',
            participantId,
            conditionId,
            removed: result.removed,
            rpRefund: result.rpRefund
        });
        return { ...result, ok: true, participantId };
    }

    /**
     * P6.9: "A Burning character ... may spend 1 AP to remove this effect."
     * Hellfire functions like Burning but the 1-AP removal locks once the
     * target's next turn has ended (unless Burning-immune).
     */
    lyrianClearBurning(
        participantId: string,
        options?: LyrianConditionClearBurningOptions
    ): LyrianConditionParticipantClearBurningResult {
        const gates = (error?: string): LyrianConditionParticipantClearBurningResult => ({
            ok: false, participantId, conditions: [], cleared: null, apSpent: 0,
            apRemaining: null as unknown as number, error
        });
        if (!this.state) return gates('No active combat');
        const actor = this.state.participants.find(p => p.id === participantId);
        if (!actor) return gates(`Participant ${participantId} not found`);
        if (this.state.ruleset !== 'lyrian') {
            return {
                ...gates('Lyrian conditions require a Lyrian encounter (P6.9) — this encounter runs the legacy 5e ruleset'),
                conditions: actor.lyrianConditions ?? []
            };
        }

        const result = clearBurningActionPure(actor.lyrianConditions ?? [], actor.ap ?? 0, options);
        actor.lyrianConditions = result.conditions;
        actor.ap = Math.max(0, (actor.ap ?? 0) - result.apSpent);
        this.emit('combat', {
            type: 'lyrian_burning_cleared',
            participantId,
            cleared: result.cleared,
            apSpent: result.apSpent
        });
        return { ...result, ok: true, participantId, apRemaining: actor.ap ?? 0 };
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// P6.8b — DOWNED / MORTAL WOUND / CONDITIONS WIRING result shapes
// ═══════════════════════════════════════════════════════════════════════════

/** Result of {@link CombatEngine.applyLyrianDownedTransitions}. */
export interface LyrianDownedTransitionResult {
    ok: boolean;
    error?: string;
    participantId: string;
    status?: LyrianCombatStatus;
    downed?: boolean;
    mortallyWounded?: boolean;
    dead?: boolean;
    newlyDowned?: boolean;
    downedCountThisCombat?: number;
    proneApplied?: boolean;
    recovered?: boolean;
    breakdown?: string[];
}

/** Options for {@link CombatEngine.useLyrianDownedAction}. */
export interface LyrianDownedActionOptions {
    /** Throw Rock target (range validation + damage application). */
    targetId?: string;
    /** Crawl destination (up to 5ft, remains Prone). */
    targetPosition?: { x: number; y: number };
    /** Override the computed Throw Rock target distance (ft). */
    targetDistanceFt?: number;
}

/** Result of {@link CombatEngine.useLyrianDownedAction}. */
export interface LyrianDownedActionResult {
    ok: boolean;
    error?: string;
    action: LyrianDownedAction;
    apSpent: number;
    apRemaining: number | null;
    effects: DownedActionEffects;
    /** True when Play Dead's state ended because another action was taken. */
    playingDeadEnded?: boolean;
    message: string;
    breakdown: string[];
}

/** Result of {@link CombatEngine.lyrianApplyCondition}. */
export interface LyrianConditionParticipantApplyResult extends LyrianConditionApplyResult {
    ok: boolean;
    error?: string;
    participantId: string;
}

/** Result of {@link CombatEngine.lyrianRemoveCondition}. */
export interface LyrianConditionParticipantRemoveResult extends LyrianConditionRemoveResult {
    ok: boolean;
    error?: string;
    participantId: string;
}

/** Result of {@link CombatEngine.lyrianClearBurning}. */
export interface LyrianConditionParticipantClearBurningResult extends LyrianConditionClearBurningResult {
    ok: boolean;
    error?: string;
    participantId: string;
    apRemaining: number;
}
