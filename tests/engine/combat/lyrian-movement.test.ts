/**
 * P6.6 — Lyrian Chronicles v0.13.3 tactical movement, cover, jumping,
 * falling & dragging.
 *
 * Verifies:
 *   - AP-based Move: "spend 1 AP to move up to their movement speed"
 *     (L528), repeatable "each time spending 1 AP again" (L530); difficult
 *     terrain doubles the crossed distance (L532); prone cannot Move —
 *     Stand (1 AP) / Crawl (2 AP, 5ft) instead (L534/L824/L860); enemies
 *     block the path, allies pass, tiny sharing respected (L536 + P2.3).
 *   - Lyrian cover: Low +4 Evasion (L682), High +6 Evasion +1 Guard (L684),
 *     Full blocks Line of Sight (L686); destroyed cover nullified (L688);
 *     legacy half/three_quarter transitional aliases; Peeking downgrades
 *     high/full to low from a 5ft shifted origin (L690-694).
 *   - Jumping: distance = Athletics skill-check value, +10ft after a ≥5ft
 *     run-up; a jump rides the move AP economy — the rulebook's own example
 *     is a 40ft jump at 20ft speed for 2 AP (L542).
 *   - Falling: 1d6 true damage per 10ft, prone at ≥30ft (L544, reusing the
 *     P6.10 computeLyrianFallDamage); an intentional jump treats the fall
 *     as 30ft lower (L546).
 *   - Wall-slam knockback: the distance unable to move becomes fall damage
 *     (L544).
 *   - Dragging: Grab Ally 1 AP for a DOWNED ally, speed halved while held
 *     (L550/L834), release 0 AP (L834).
 *   - CombatEngine wiring: lyrianMoveAction / lyrianJumpAction /
 *     applyLyrianFallDamage / applyLyrianWallSlam / grabLyrianAlly /
 *     useLyrianStand / resolveLyrianCoverDefense spend AP, move tokens,
 *     apply the Prone condition, and emit events.
 *
 * Canon (rulebook-0.13.3.md):
 *   - §Movement: "Every character may on their turn spend 1 AP to move up to
 *     their movement speed. This movement has to be done in 1 go and a
 *     character cannot save movement to use later in their turn." /
 *     "Difficult terrain costs double movement to cross through. For example,
 *     moving through 5ft of difficult terrain would count as having moved
 *     10ft." / "A character that is prone cannot move using the move action,
 *     they can only move by using the crawl ability." / "They may not end
 *     their movement in the same space as another character." / "Knockbacks
 *     and other forced movements do not provoke."
 *   - §Jumping & Falling: "The jump distance is equal to the value of the
 *     skill check. If you moved 5 or more feet before jumping, it increases
 *     by 10. ... If your movement speed is 20ft and you wish to jump 40ft,
 *     you would need to spend 2 AP on that jump." / "For every 10 feet
 *     fallen, a character takes 1d6 true damage. If they took 30ft or more of
 *     fall damage, they also fall prone. When a character is knocked back
 *     through an ability, but is unable to move back the full distance, they
 *     also take fall damage." / "they treat the fall as being 30ft lower than
 *     it actually is."
 *   - §Dragging: "Doing so requires you to spend 1 AP to pick them up before
 *     you can move. While dragging or carrying an ally, your movement speed
 *     is halved." / "You cannot drag allies that are conscious."
 *   - §Cover: "Cover is divided into 3 categories: Low, High and Full" /
 *     "+4 bonus to their Evasion" / "+6 bonus to their Evasion and their
 *     Guard increases by 1" / "a character cannot be targeted" / "the cover
 *     bonus is nullified" / "if you peek from full cover or high cover using
 *     this rule, it is regarded as low cover instead."
 *   - §Actions in combat: "Grab Ally: 1 AP: ... movement speed is halved
 *     while holding on to an ally. ... Letting go can be done for 0 AP." /
 *     "Stand: 1 AP: Removes the Prone condition." / "Crawl: 2 AP: You move
 *     up to 5ft while Prone."
 */
import { describe, it, expect } from 'vitest';
import {
    CombatEngine,
    type CombatParticipant
} from '../../../src/engine/combat/engine';
import { ConditionType, DurationType } from '../../../src/engine/combat/conditions';
import {
    LYRIAN_MOVE_AP_COST,
    LYRIAN_DEFAULT_SPEED_FT,
    LYRIAN_STAND_AP_COST,
    LYRIAN_CRAWL_AP_COST,
    LYRIAN_CRAWL_MOVE_FT,
    LYRIAN_JUMP_RUNUP_FT,
    LYRIAN_JUMP_RUNUP_BONUS_FT,
    LYRIAN_INTENTIONAL_JUMP_FALL_REDUCTION_FT,
    LYRIAN_GRAB_ALLY_AP_COST,
    LYRIAN_RELEASE_ALLY_AP_COST,
    LYRIAN_COVER_BONUS,
    normalizeLyrianCoverTier,
    resolveLyrianPeek,
    getLyrianCoverDefense,
    computeLyrianMoveApCost,
    resolveLyrianMove,
    resolveLyrianJump,
    resolveLyrianFall,
    resolveLyrianWallSlam,
    computeLyrianDraggedSpeed,
    resolveLyrianGrabAlly
} from '../../../src/engine/combat/lyrian-movement';
import { computeLyrianFallDamage } from '../../../src/engine/combat/mounted-combat';
import { findLyrianLore } from '../../../src/content/lyrian-catalog';
import {
    LyrianCoverTierSchema,
    PropSchema,
    TokenSchema,
    lyrianParticipantDefaults,
    LYRIAN_PARTICIPANT_STATE_KEYS
} from '../../../src/schema/encounter';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };

type EmittedEvent = Record<string, unknown>;

function makeEngine(events: EmittedEvent[] = []): CombatEngine {
    return new CombatEngine('p6-6-movement', {
        publish: (_topic, payload) => { events.push(payload as EmittedEvent); }
    });
}

function heroParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'hero', name: 'Hero', initiativeBonus: 0, initiative: 20,
        hp: 30, maxHp: 30, conditions: [], isEnemy: false,
        unitTier: 'pc', mainStats: PC_STATS,
        position: { x: 0, y: 0 },
        ...overrides
    };
}

function gruntParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'grunt-1', name: 'Grunt', initiativeBonus: 0, initiative: 19,
        hp: 12, maxHp: 12, conditions: [], isEnemy: true,
        unitTier: 'grunt', mainStats: GRUNT_STATS,
        position: { x: 10, y: 10 },
        ...overrides
    };
}

function allyParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'ally-1', name: 'Ally', initiativeBonus: 0, initiative: 18,
        hp: 0, maxHp: 24, conditions: [], isEnemy: false,
        unitTier: 'pc', mainStats: PC_STATS,
        position: { x: 0, y: 0 },
        ...overrides
    };
}

function participant(engine: CombatEngine, id: string): CombatParticipant {
    return engine.getState()!.participants.find(p => p.id === id)!;
}

// ═══════════════════════════════════════════════════════════════════════════
// CANON RULES THE ENGINE ENCODES (catalog lore cross-checks)
// ═══════════════════════════════════════════════════════════════════════════

describe('canon rules the engine encodes (P6.6)', () => {
    it('movement: 1 AP per speed move, no saving, difficult terrain doubles, prone cannot move (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-movement')!;
        expect(lore.body).toContain('spend 1 AP to move up to their movement speed');
        expect(lore.body).toContain('cannot save movement to use later in their turn');
        expect(lore.body).toContain('each time spending 1 AP again');
        expect(lore.body).toContain('Difficult terrain costs double movement to cross through');
        expect(lore.body).toContain('moving through 5ft of difficult terrain would count as having moved 10ft');
        expect(lore.body).toContain('prone cannot move using the move action');
        expect(lore.body).toContain('may not end their movement in the same space as another character');
        expect(lore.body).toContain('Knockbacks and other forced movements do not provoke');
    });

    it('jumping & falling: athletics jump + 10 run-up, 2 AP for an over-speed jump, 1d6/10ft, 30ft lower intentional (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-jumping-falling')!;
        expect(lore.body).toContain('jump distance is equal to the value of the skill check');
        expect(lore.body).toContain('moved 5 or more feet before jumping, it increases by 10');
        expect(lore.body).toContain('20ft and you wish to jump 40ft, you would need to spend 2 AP');
        expect(lore.body).toContain('For every 10 feet fallen, a character takes 1d6 true damage');
        expect(lore.body).toContain('30ft or more of fall damage, they also fall prone');
        expect(lore.body).toContain('The fall distance in this case is equal to the distance they were unable to move');
        expect(lore.body).toContain('treat the fall as being 30ft lower than it actually is');
    });

    it('dragging: 1 AP to pick up, halved speed, conscious allies cannot be dragged (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-dragging')!;
        expect(lore.body).toContain('spend 1 AP to pick them up before you can move');
        expect(lore.body).toContain('movement speed is halved');
        expect(lore.body).toContain('You cannot drag allies that are conscious');
    });

    it('cover: three categories, low +4 evasion, high +6 evasion +1 guard, full untargetable, peeking downgrades (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-cover')!;
        expect(lore.body).toContain('Low, High and Full');
        expect(lore.body).toContain('+4 bonus to their Evasion');
        expect(lore.body).toContain('+6 bonus to their Evasion and their Guard increases by 1');
        expect(lore.body).toContain('a character cannot be targeted');
        expect(lore.body).toContain('the cover bonus is nullified');
        expect(lore.body).toContain('regarded as low cover instead');
    });

    it('actions: Grab Ally 1 AP / release 0 AP, Stand 1 AP, Crawl 2 AP 5ft (rulebook lore)', () => {
        const lore = findLyrianLore('rulebook-actions-in-combat')!;
        expect(lore.body).toContain('Grab Ally: 1 AP');
        expect(lore.body).toContain('movement speed is halved while holding on to an ally');
        expect(lore.body).toContain('Letting go can be done for 0 AP');
        expect(lore.body).toContain('Stand: 1 AP: Removes the Prone condition');
        expect(lore.body).toContain('Crawl: 2 AP: You move up to 5ft while Prone');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CANON CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

describe('P6.6 canon constants', () => {
    it('move/stand/crawl AP costs and the default speed', () => {
        expect(LYRIAN_MOVE_AP_COST).toBe(1);
        expect(LYRIAN_DEFAULT_SPEED_FT).toBe(20);
        expect(LYRIAN_STAND_AP_COST).toBe(1);
        expect(LYRIAN_CRAWL_AP_COST).toBe(2);
        expect(LYRIAN_CRAWL_MOVE_FT).toBe(5);
    });

    it('cover bonus table (L680-686)', () => {
        expect(LYRIAN_COVER_BONUS.none).toEqual({ evasionBonus: 0, guardBonus: 0, blocksLineOfSight: false });
        expect(LYRIAN_COVER_BONUS.low).toEqual({ evasionBonus: 4, guardBonus: 0, blocksLineOfSight: false });
        expect(LYRIAN_COVER_BONUS.high).toEqual({ evasionBonus: 6, guardBonus: 1, blocksLineOfSight: false });
        // Full cover blocks targeting outright — no evasion bonus to add.
        expect(LYRIAN_COVER_BONUS.full).toEqual({ evasionBonus: 0, guardBonus: 0, blocksLineOfSight: true });
    });

    it('legacy 5e cover aliases normalize (transitional, P12.4)', () => {
        expect(normalizeLyrianCoverTier('half')).toBe('low');
        expect(normalizeLyrianCoverTier('three_quarter')).toBe('high');
        expect(normalizeLyrianCoverTier('low')).toBe('low');
        expect(normalizeLyrianCoverTier('FULL')).toBe('full');
        expect(() => normalizeLyrianCoverTier('diagonal')).toThrow();
    });

    it('jump run-up, intentional-jump fall reduction, grab/release costs', () => {
        expect(LYRIAN_JUMP_RUNUP_FT).toBe(5);
        expect(LYRIAN_JUMP_RUNUP_BONUS_FT).toBe(10);
        expect(LYRIAN_INTENTIONAL_JUMP_FALL_REDUCTION_FT).toBe(30);
        expect(LYRIAN_GRAB_ALLY_AP_COST).toBe(1);
        expect(LYRIAN_RELEASE_ALLY_AP_COST).toBe(0);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// AP-BASED MOVEMENT (L526-538)
// ═══════════════════════════════════════════════════════════════════════════

describe('AP-based movement (P6.6)', () => {
    it('1 AP per full speed increment; partial increments still cost a full AP', () => {
        expect(computeLyrianMoveApCost({ distanceFt: 20 }).apCost).toBe(1);
        expect(computeLyrianMoveApCost({ distanceFt: 25 }).apCost).toBe(2);
        // The rulebook's own example (L542): 40ft at 20ft speed = 2 AP.
        expect(computeLyrianMoveApCost({ distanceFt: 40 }).apCost).toBe(2);
        expect(computeLyrianMoveApCost({ distanceFt: 60 }).apCost).toBe(3);
        // A declared move always costs at least 1 AP.
        expect(computeLyrianMoveApCost({ distanceFt: 0 }).apCost).toBe(1);
    });

    it('difficult terrain counts double (L532)', () => {
        // Canon example: 5ft of difficult terrain counts as 10ft moved.
        const canon = computeLyrianMoveApCost({ distanceFt: 15, difficultTerrainFt: 5 });
        expect(canon.effectiveDistanceFt).toBe(20);
        expect(canon.apCost).toBe(1);
        // A 20ft move through 10ft difficult = 30ft effective -> 2 AP.
        expect(computeLyrianMoveApCost({ distanceFt: 20, difficultTerrainFt: 10 }).apCost).toBe(2);
    });

    it('prone cannot move — Stand or Crawl instead (L534)', () => {
        const result = resolveLyrianMove({ actorAp: 4, distanceFt: 20, isProne: true });
        expect(result.resolved).toBe(false);
        expect(result.reason).toBe('prone');
        expect(result.crawlAvailable).toBe(true);
        expect(result.details).toContain('Stand');
        expect(result.details).toContain('Crawl');
        expect(result.details).toContain('2');
    });

    it('dragging an ally halves the speed, rounded down (L550 + L23)', () => {
        expect(computeLyrianDraggedSpeed(20)).toBe(10);
        expect(computeLyrianDraggedSpeed(25)).toBe(12); // round down
        expect(computeLyrianDraggedSpeed(15)).toBe(7);
        // 15ft dragged at the halved 10ft speed = 2 AP.
        const dragged = resolveLyrianMove({ actorAp: 4, distanceFt: 15, isDraggingAlly: true });
        expect(dragged.resolved).toBe(true);
        expect(dragged.effectiveSpeedFt).toBe(10);
        expect(dragged.apCost).toBe(2);
        // 10ft dragged at 10ft speed = 1 AP.
        expect(resolveLyrianMove({ actorAp: 4, distanceFt: 10, isDraggingAlly: true }).apCost).toBe(1);
    });

    it('enemies block the path; friendly/neutral characters pass (L536)', () => {
        const enemyPath = resolveLyrianMove({
            actorAp: 4, distanceFt: 10,
            pathSquareOccupants: [[{ isEnemy: true }], []]
        });
        expect(enemyPath.resolved).toBe(false);
        expect(enemyPath.reason).toBe('enemy-in-path');
        const allyPath = resolveLyrianMove({
            actorAp: 4, distanceFt: 10,
            pathSquareOccupants: [[{ isEnemy: false }], []]
        });
        expect(allyPath.resolved).toBe(true);
    });

    it('tiny occupants share squares and block no one (P2.3)', () => {
        const tinyEnemyPath = resolveLyrianMove({
            actorAp: 4, distanceFt: 10,
            pathSquareOccupants: [[{ isEnemy: true, size: 'tiny' }], []]
        });
        expect(tinyEnemyPath.resolved).toBe(true);
    });

    it('may not end movement in another character\'s space (L536); tiny movers share (P2.3)', () => {
        const occupied = resolveLyrianMove({
            actorAp: 4, distanceFt: 10,
            pathSquareOccupants: [[], [{ isEnemy: true }]]
        });
        expect(occupied.resolved).toBe(false);
        expect(occupied.reason).toBe('destination-occupied');
        // A tiny mover shares spaces — capped at MAX_TINY_PER_SQUARE (4).
        const tinyMover = resolveLyrianMove({
            actorAp: 4, distanceFt: 10, moverSize: 'tiny',
            pathSquareOccupants: [[], [
                { isEnemy: true, size: 'tiny' },
                { isEnemy: false, size: 'tiny' },
                { isEnemy: true, size: 'tiny' }
            ]]
        });
        expect(tinyMover.resolved).toBe(true); // 3 tinies < the 4 cap
        const tinyCap = resolveLyrianMove({
            actorAp: 4, distanceFt: 10, moverSize: 'tiny',
            pathSquareOccupants: [[], [
                { isEnemy: true, size: 'tiny' }, { isEnemy: false, size: 'tiny' },
                { isEnemy: true, size: 'tiny' }, { isEnemy: false, size: 'tiny' }
            ]]
        });
        expect(tinyCap.resolved).toBe(false);
        expect(tinyCap.reason).toBe('destination-tiny-cap');
    });

    it('insufficient AP rejects; resolved moves report the AP remaining', () => {
        const rejected = resolveLyrianMove({ actorAp: 1, distanceFt: 40 });
        expect(rejected.resolved).toBe(false);
        expect(rejected.reason).toBe('insufficient-ap');
        expect(rejected.apCost).toBe(2);
        const ok = resolveLyrianMove({ actorAp: 4, distanceFt: 20 });
        expect(ok.resolved).toBe(true);
        expect(ok.apCost).toBe(1);
        expect(ok.apRemaining).toBe(3);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// COVER & PEEKING (L678-694)
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian cover & peeking (P6.6)', () => {
    it('low cover: +4 Evasion (L682)', () => {
        const defense = getLyrianCoverDefense({ coverTier: 'low', baseEvasion: 11, baseGuard: 14 });
        expect(defense.evasionBonus).toBe(4);
        expect(defense.guardBonus).toBe(0);
        expect(defense.blocksLineOfSight).toBe(false);
        expect(defense.effectiveEvasion).toBe(15);
        expect(defense.effectiveGuard).toBe(14);
        expect(defense.canon).toContain('L682');
    });

    it('high cover: +6 Evasion, +1 Guard (L684)', () => {
        const defense = getLyrianCoverDefense({ coverTier: 'high', baseEvasion: 11, baseGuard: 14 });
        expect(defense.evasionBonus).toBe(6);
        expect(defense.guardBonus).toBe(1);
        expect(defense.effectiveEvasion).toBe(17);
        expect(defense.effectiveGuard).toBe(15);
    });

    it('full cover: blocks Line of Sight, cannot be targeted (L686)', () => {
        const defense = getLyrianCoverDefense({ coverTier: 'full', baseEvasion: 11 });
        expect(defense.blocksLineOfSight).toBe(true);
        expect(defense.evasionBonus).toBe(0); // untargetable — no bonus to stack
    });

    it('legacy half/three_quarter normalize to low/high (transitional)', () => {
        expect(getLyrianCoverDefense({ coverTier: 'half' }).effectiveTier).toBe('low');
        expect(getLyrianCoverDefense({ coverTier: 'three_quarter' }).effectiveTier).toBe('high');
    });

    it('destroyed cover nullifies the bonus (L688)', () => {
        const defense = getLyrianCoverDefense({
            coverTier: 'high', coverDestroyed: true, baseEvasion: 11, baseGuard: 14
        });
        expect(defense.evasionBonus).toBe(0);
        expect(defense.guardBonus).toBe(0);
        expect(defense.blocksLineOfSight).toBe(false);
        expect(defense.effectiveEvasion).toBe(11);
        expect(defense.canon).toContain('Nullified');
    });

    it('peeking: 5ft shifted origin; high/full downgraded to low (L690-694)', () => {
        const fromHigh = resolveLyrianPeek({ coverTier: 'high' });
        expect(fromHigh.canPeek).toBe(true);
        expect(fromHigh.effectiveTier).toBe('low');
        expect(fromHigh.shiftFt).toBe(5);
        expect(fromHigh.mayProvokeOpportunityAttack).toBe(true);
        expect(resolveLyrianPeek({ coverTier: 'full' }).effectiveTier).toBe('low');
        // Low cover is already low; none is not peeking.
        expect(resolveLyrianPeek({ coverTier: 'low' }).effectiveTier).toBe('low');
        expect(resolveLyrianPeek({ coverTier: 'none' }).canPeek).toBe(false);
        // Through the cover defense: peeking from high = low bonuses.
        const defense = getLyrianCoverDefense({ coverTier: 'high', peeking: true, baseEvasion: 11 });
        expect(defense.effectiveTier).toBe('low');
        expect(defense.evasionBonus).toBe(4);
        expect(defense.effectiveEvasion).toBe(15);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// JUMPING (L540-542)
// ═══════════════════════════════════════════════════════════════════════════

describe('Jumping (P6.6)', () => {
    it('jump distance = the athletics skill-check value (L542)', () => {
        const result = resolveLyrianJump({ actorAp: 4, athleticsFt: 15 });
        expect(result.jumpDistanceFt).toBe(15);
        expect(result.hasRunUp).toBe(false);
        expect(result.runUpBonusFt).toBe(0);
        // Within one 20ft speed increment -> 1 AP.
        expect(result.apCost).toBe(1);
        expect(result.resolved).toBe(true);
    });

    it('+10ft after moving 5 or more feet before the jump (L542)', () => {
        expect(resolveLyrianJump({ actorAp: 4, athleticsFt: 15, movedBeforeJumpFt: 5 }).jumpDistanceFt).toBe(25);
        expect(resolveLyrianJump({ actorAp: 4, athleticsFt: 15, movedBeforeJumpFt: 20 }).runUpBonusFt).toBe(10);
        // 4.9ft of run-up does not qualify.
        const short = resolveLyrianJump({ actorAp: 4, athleticsFt: 15, movedBeforeJumpFt: 4.9 });
        expect(short.hasRunUp).toBe(false);
        expect(short.jumpDistanceFt).toBe(15);
    });

    it('canon example: a 40ft jump at 20ft speed costs 2 AP (L542)', () => {
        const result = resolveLyrianJump({ actorAp: 4, athleticsFt: 40 });
        expect(result.jumpDistanceFt).toBe(40);
        expect(result.apCost).toBe(2);
        expect(result.apRemaining).toBe(2);
        // Only 1 AP available -> rejected.
        expect(resolveLyrianJump({ actorAp: 1, athleticsFt: 40 }).resolved).toBe(false);
    });

    it('run-up + over-speed: a 25ft jump costs 2 AP', () => {
        const result = resolveLyrianJump({ actorAp: 4, athleticsFt: 15, movedBeforeJumpFt: 5 });
        expect(result.jumpDistanceFt).toBe(25);
        expect(result.apCost).toBe(2);
        expect(result.apRemaining).toBe(2);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// FALLING (L544-546)
// ═══════════════════════════════════════════════════════════════════════════

describe('Falling (P6.6)', () => {
    it('1d6 true damage per 10ft; prone at 30ft or more (L544)', () => {
        const result = resolveLyrianFall({ fallFt: 35, rollDie: () => 4 });
        expect(result.damage.diceCount).toBe(3); // roundDown(35/10), L23
        expect(result.damage.diceSides).toBe(6);
        expect(result.damage.formula).toBe('3d6');
        expect(result.damage.damageType).toBe('true');
        expect(result.damage.total).toBe(12);
        expect(result.prone).toBe(true);
        const shallow = resolveLyrianFall({ fallFt: 25, rollDie: () => 4 });
        expect(shallow.damage.diceCount).toBe(2);
        expect(shallow.prone).toBe(false);
    });

    it('reuses the P6.10 computeLyrianFallDamage calculator', () => {
        const direct = computeLyrianFallDamage({ fallFt: 45, seed: 'p6-6-fall' });
        const viaMovement = resolveLyrianFall({ fallFt: 45, seed: 'p6-6-fall' });
        expect(viaMovement.damage).toEqual(direct);
    });

    it('intentional jump: the fall is treated as 30ft lower (L546)', () => {
        const result = resolveLyrianFall({ fallFt: 65, intentionalJump: true, rollDie: () => 4 });
        expect(result.reductionFt).toBe(30);
        expect(result.effectiveFallFt).toBe(35);
        expect(result.damage.diceCount).toBe(3);
        expect(result.prone).toBe(true);
        // A 40ft intentional jump -> 10ft effective: 1d6, no prone.
        const short = resolveLyrianFall({ fallFt: 40, intentionalJump: true, rollDie: () => 4 });
        expect(short.effectiveFallFt).toBe(10);
        expect(short.damage.diceCount).toBe(1);
        expect(short.prone).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// WALL-SLAM KNOCKBACK (L544)
// ═══════════════════════════════════════════════════════════════════════════

describe('Wall-slam knockback (P6.6)', () => {
    it('collision damage = fall damage for the distance unable to move (L544)', () => {
        const result = resolveLyrianWallSlam({ knockbackFt: 20, spaceAvailableFt: 5, rollDie: () => 4 });
        expect(result.movedFt).toBe(5);
        expect(result.blockedFt).toBe(15);
        expect(result.slammed).toBe(true);
        expect(result.fall!.diceCount).toBe(1); // roundDown(15/10)
        expect(result.fall!.total).toBe(4);
        expect(result.prone).toBe(false); // blocked < 30ft
    });

    it('full block: a 40ft knockback into a wall is 4d6 + prone', () => {
        const result = resolveLyrianWallSlam({ knockbackFt: 40, spaceAvailableFt: 0, rollDie: () => 4 });
        expect(result.blockedFt).toBe(40);
        expect(result.fall!.diceCount).toBe(4);
        expect(result.fall!.total).toBe(16);
        expect(result.prone).toBe(true);
    });

    it('no slam when the full knockback fits the space', () => {
        const result = resolveLyrianWallSlam({ knockbackFt: 20, spaceAvailableFt: 20, rollDie: () => 4 });
        expect(result.slammed).toBe(false);
        expect(result.blockedFt).toBe(0);
        expect(result.fall).toBeNull();
        expect(result.prone).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// DRAGGING A DOWNED ALLY (L548-552, L834)
// ═══════════════════════════════════════════════════════════════════════════

describe('Dragging a downed ally (P6.6)', () => {
    it('Grab Ally: 1 AP, downed allies only, free hand required (L552/L834)', () => {
        const ok = resolveLyrianGrabAlly({ actorAp: 4, allyIsDowned: true });
        expect(ok.grabbed).toBe(true);
        expect(ok.apCost).toBe(1);
        expect(ok.draggedSpeedMultiplier).toBe(0.5);
        const conscious = resolveLyrianGrabAlly({ actorAp: 4, allyIsDowned: false });
        expect(conscious.grabbed).toBe(false);
        expect(conscious.reason).toBe('ally-not-downed');
        const enemy = resolveLyrianGrabAlly({ actorAp: 4, allyIsDowned: true, allyIsEnemy: true });
        expect(enemy.reason).toBe('not-an-ally');
        const noHand = resolveLyrianGrabAlly({ actorAp: 4, allyIsDowned: true, hasFreeHand: false });
        expect(noHand.reason).toBe('no-free-hand');
        const dragging = resolveLyrianGrabAlly({ actorAp: 4, allyIsDowned: true, alreadyDragging: true });
        expect(dragging.reason).toBe('already-dragging');
        const noAp = resolveLyrianGrabAlly({ actorAp: 0, allyIsDowned: true });
        expect(noAp.reason).toBe('insufficient-ap');
    });

    it('the dragged speed halves and rounds down (L550 + L23)', () => {
        expect(computeLyrianDraggedSpeed(20)).toBe(10);
        expect(computeLyrianDraggedSpeed(15)).toBe(7);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// COMBAT ENGINE WIRING
// ═══════════════════════════════════════════════════════════════════════════

describe('CombatEngine movement wiring (P6.6)', () => {
    it('lyrianMoveAction spends AP, moves the token, emits lyrian_move', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        expect(hero.ap).toBe(4); // PC tier ceiling (P6.3)

        const result = engine.lyrianMoveAction('hero', {
            distanceFt: 20,
            targetPosition: { x: 4, y: 0 }
        });
        expect(result.ok).toBe(true);
        expect(result.apSpent).toBe(1);
        expect(result.apRemaining).toBe(3);
        expect(result.moved).toBe(true);
        expect(hero.ap).toBe(3);
        expect(hero.position).toEqual({ x: 4, y: 0 });
        expect(events.some(e => e.type === 'lyrian_move' && e.participantId === 'hero')).toBe(true);
    });

    it('movement is repeatable while AP remains (L530)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        const first = engine.lyrianMoveAction('hero', { distanceFt: 20, targetPosition: { x: 4, y: 0 } });
        const second = engine.lyrianMoveAction('hero', { distanceFt: 20, targetPosition: { x: 8, y: 0 } });
        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        expect(hero.ap).toBe(2); // 4 - 1 - 1
        expect(hero.position).toEqual({ x: 8, y: 0 });
        // Out of AP for a third move.
        hero.ap = 0;
        const third = engine.lyrianMoveAction('hero', { distanceFt: 20 });
        expect(third.ok).toBe(false);
        expect(third.reason).toBe('insufficient-ap');
    });

    it('difficult terrain doubles the distance cost at the engine (L532)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const result = engine.lyrianMoveAction('hero', {
            distanceFt: 20,
            difficultTerrainFt: 10 // 30ft effective -> 2 AP at 20ft speed
        });
        expect(result.ok).toBe(true);
        expect(result.effectiveDistanceFt).toBe(30);
        expect(result.apSpent).toBe(2);
    });

    it('prone blocks the move action; Stand (1 AP) removes Prone (L534/L860)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        engine.applyCondition('hero', { type: ConditionType.PRONE, durationType: DurationType.PERMANENT });
        hero.lyrianConditions = [{ id: 'prone', value: 0 }];

        const blocked = engine.lyrianMoveAction('hero', { distanceFt: 20 });
        expect(blocked.ok).toBe(false);
        expect(blocked.reason).toBe('prone');
        expect(blocked.crawlAvailable).toBe(true);
        expect(hero.ap).toBe(4); // nothing spent

        const stand = engine.useLyrianStand('hero');
        expect(stand.ok).toBe(true);
        expect(stand.apSpent).toBe(1);
        expect(stand.proneRemoved).toBe(true);
        expect(hero.ap).toBe(3);
        expect(engine.hasCondition('hero', ConditionType.PRONE)).toBe(false);
        expect(hero.lyrianConditions).toEqual([]);
    });

    it('enemies in the path block; the engine derives occupancy from state (L536)', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({ position: { x: 0, y: 0 } }),
            gruntParticipant({ position: { x: 2, y: 0 } }) // enemy on the path
        ]);
        const blocked = engine.lyrianMoveAction('hero', {
            distanceFt: 20,
            pathSquares: [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }],
            targetPosition: { x: 4, y: 0 }
        });
        expect(blocked.ok).toBe(false);
        expect(blocked.reason).toBe('enemy-in-path');

        // An ally on the path passes (L536).
        const engine2 = makeEngine();
        engine2.startEncounter([
            heroParticipant({ position: { x: 0, y: 0 } }),
            allyParticipant({ position: { x: 2, y: 0 } })
        ]);
        const passed = engine2.lyrianMoveAction('hero', {
            distanceFt: 20,
            pathSquares: [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }],
            targetPosition: { x: 4, y: 0 }
        });
        expect(passed.ok).toBe(true);
    });

    it('leaving an enemy\'s threatened range provokes opportunity attackers (L538)', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({ position: { x: 0, y: 0 } }),
            gruntParticipant({ position: { x: 1, y: 0 } }) // adjacent at the start
        ]);
        const result = engine.lyrianMoveAction('hero', {
            distanceFt: 10,
            pathSquares: [{ x: 0, y: 1 }, { x: 0, y: 2 }],
            targetPosition: { x: 0, y: 2 }
        });
        expect(result.ok).toBe(true);
        expect(result.opportunityAttackers).toEqual(['grunt-1']);
    });

    it('lyrianJumpAction spends AP per the jump economy (L542)', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        const result = engine.lyrianJumpAction('hero', {
            athleticsFt: 40, // the rulebook example: 2 AP
            targetPosition: { x: 8, y: 0 }
        });
        expect(result.ok).toBe(true);
        expect(result.jumpDistanceFt).toBe(40);
        expect(result.hasRunUp).toBe(false);
        expect(result.apSpent).toBe(2);
        expect(hero.ap).toBe(2);
        expect(hero.position).toEqual({ x: 8, y: 0 });
        expect(events.some(e => e.type === 'lyrian_jump')).toBe(true);
    });

    it('applyLyrianFallDamage applies true damage + the Prone condition (L544)', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        const result = engine.applyLyrianFallDamage('hero', { fallFt: 35, rollDie: () => 4 });
        expect(result.ok).toBe(true);
        expect(result.fall!.damage.total).toBe(12); // 3d6
        expect(result.hpBefore).toBe(30);
        expect(result.hpAfter).toBe(18);
        expect(result.prone).toBe(true);
        expect(engine.hasCondition('hero', ConditionType.PRONE)).toBe(true);
        expect(events.some(e => e.type === 'lyrian_fall' && e.damage === 12)).toBe(true);
    });

    it('the intentional-jump fall reduction applies at the engine (L546)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        const result = engine.applyLyrianFallDamage('hero', {
            fallFt: 40, intentionalJump: true, rollDie: () => 4
        });
        expect(result.fall!.effectiveFallFt).toBe(10);
        expect(result.fall!.damage.total).toBe(4); // 1d6
        expect(result.prone).toBe(false);
        expect(hero.hp).toBe(26);
        expect(engine.hasCondition('hero', ConditionType.PRONE)).toBe(false);
    });

    it('applyLyrianWallSlam applies collision damage + prone and moves the token (L544)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        const result = engine.applyLyrianWallSlam('hero', {
            knockbackFt: 40,
            spaceAvailableFt: 10, // 30ft blocked -> 3d6 + prone
            toPosition: { x: 2, y: 0 },
            rollDie: () => 4
        });
        expect(result.ok).toBe(true);
        expect(result.slam!.blockedFt).toBe(30);
        expect(result.slam!.fall!.diceCount).toBe(3);
        expect(result.hpBefore).toBe(30);
        expect(result.hpAfter).toBe(18);
        expect(result.prone).toBe(true);
        expect(result.moved).toBe(true);
        expect(hero.position).toEqual({ x: 2, y: 0 });
    });

    it('grabLyrianAlly: 1 AP, halved drag speed, the ally moves along, release 0 AP (L834/L550)', () => {
        const events: EmittedEvent[] = [];
        const engine = makeEngine(events);
        engine.startEncounter([
            heroParticipant({ position: { x: 5, y: 5 } }),
            allyParticipant({ position: { x: 5, y: 5 }, hp: 0, isDowned: true }),
            gruntParticipant()
        ]);
        const hero = participant(engine, 'hero');
        const ally = participant(engine, 'ally-1');

        const grab = engine.grabLyrianAlly('hero', 'ally-1');
        expect(grab.ok).toBe(true);
        expect(grab.apSpent).toBe(1);
        expect(grab.draggingAllyId).toBe('ally-1');
        expect(grab.draggedSpeedFt).toBe(10); // 20 halved (L550)
        expect(hero.ap).toBe(3);
        expect(hero.draggingAllyId).toBe('ally-1');
        expect(events.some(e => e.type === 'lyrian_grab_ally')).toBe(true);

        // Moving while dragging: the halved 10ft speed makes 15ft cost 2 AP,
        // and the ally is moved along ("allowing you to move them with you").
        const move = engine.lyrianMoveAction('hero', {
            distanceFt: 15,
            targetPosition: { x: 5, y: 0 }
        });
        expect(move.ok).toBe(true);
        expect(move.apSpent).toBe(2);
        expect(hero.ap).toBe(1);
        expect(ally.position).toEqual({ x: 5, y: 0 });

        // "Letting go can be done for 0 AP." (L834)
        const release = engine.grabLyrianAlly('hero', null);
        expect(release.ok).toBe(true);
        expect(release.released).toBe(true);
        expect(release.apSpent).toBe(0);
        expect(hero.draggingAllyId).toBeNull();
        expect(hero.ap).toBe(1);
    });

    it('grabLyrianAlly rejects a conscious ally and an enemy (L552/L834)', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant(),
            allyParticipant({ hp: 12, isDowned: false }),
            gruntParticipant({ hp: 0, isDowned: true })
        ]);
        const conscious = engine.grabLyrianAlly('hero', 'ally-1');
        expect(conscious.ok).toBe(false);
        expect(conscious.reason).toBe('ally-not-downed');
        const enemy = engine.grabLyrianAlly('hero', 'grunt-1');
        expect(enemy.ok).toBe(false);
        expect(enemy.reason).toBe('not-an-ally');
    });

    it('resolveLyrianCoverDefense uses the participant\'s defenses as the base', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant(), gruntParticipant()]);
        const hero = participant(engine, 'hero');
        // Derived (P3.2): evasion 7 + Agility(4) = 11, guard = Toughness(3).
        expect(hero.evasion).toBe(11);
        expect(hero.guard).toBe(3);

        const high = engine.resolveLyrianCoverDefense('hero', { coverTier: 'high' });
        expect(high.effectiveEvasion).toBe(17); // 11 + 6
        expect(high.effectiveGuard).toBe(4);   // 3 + 1

        // Peeking from full cover is regarded as low cover (L694).
        const peeked = engine.resolveLyrianCoverDefense('hero', { coverTier: 'full', peeking: true });
        expect(peeked.effectiveTier).toBe('low');
        expect(peeked.evasionBonus).toBe(4);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCHEMA SURFACES
// ═══════════════════════════════════════════════════════════════════════════

describe('schema surfaces (P6.6)', () => {
    it('Lyrian cover tiers + prop cover accept the Lyrian tiers and legacy aliases', () => {
        expect(LyrianCoverTierSchema.parse('low')).toBe('low');
        expect(LyrianCoverTierSchema.parse('high')).toBe('high');
        expect(LyrianCoverTierSchema.parse('full')).toBe('full');
        // The legacy aliases are transitional prop values, not Lyrian tiers.
        expect(() => LyrianCoverTierSchema.parse('half')).toThrow();
        const prop = PropSchema.parse({
            id: 'prop-1', position: '3,4', label: 'Chest-high wall',
            propType: 'cover', cover: 'low'
        });
        expect(prop.cover).toBe('low');
        const legacy = PropSchema.parse({
            id: 'prop-2', position: '5,6', label: 'Arrow slit',
            propType: 'cover', cover: 'three_quarter'
        });
        expect(legacy.cover).toBe('three_quarter');
    });

    it('draggingAllyId: declared state key, null default, TokenSchema round-trip', () => {
        expect(LYRIAN_PARTICIPANT_STATE_KEYS).toContain('draggingAllyId');
        expect(lyrianParticipantDefaults({}).draggingAllyId).toBeNull();
        const token = TokenSchema.parse({
            id: 'hero', name: 'Hero', initiativeBonus: 0,
            hp: 30, maxHp: 30, conditions: [],
            draggingAllyId: 'ally-1'
        });
        expect(token.draggingAllyId).toBe('ally-1');
    });
});
// ═══════════════════════════════════════════════════════════════════════════
// AUDIT P0-1 — movementRemaining seed: Lyrian p.speed (20), not legacy 30
// ═══════════════════════════════════════════════════════════════════════════

describe('AUDIT P0-1 — Lyrian movementRemaining seeds from speed (20 ft)', () => {
    it('a Lyrian participant with speed: 20 and no movementSpeed gets movementRemaining === 20 at combat start', () => {
        const engine = makeEngine();
        engine.startEncounter([
            heroParticipant({ speed: 20, movementSpeed: undefined }),
            gruntParticipant({ speed: 20 })
        ]);
        expect(participant(engine, 'hero').movementRemaining).toBe(20);
        expect(participant(engine, 'grunt-1').movementRemaining).toBe(20);
    });

    it('the turn-start reset reseeds from speed (not the legacy 30)', () => {
        const engine = makeEngine();
        engine.startEncounter([heroParticipant({ speed: 20 }), gruntParticipant({ speed: 20 })]);
        const grunt = participant(engine, 'grunt-1');
        grunt.movementRemaining = 0;
        // Hero (initiative 20) acts, then the turn passes to the grunt (19).
        engine.nextTurnWithConditions();
        expect(grunt.movementRemaining).toBe(20);
    });

    it('legacy 5e encounters keep the movementSpeed ?? 30 seed', () => {
        const engine = makeEngine();
        engine.startEncounter([{
            id: 'knight', name: 'Knight', initiativeBonus: 0, initiative: 15,
            hp: 30, maxHp: 30, conditions: [], isEnemy: false,
            movementSpeed: 30, position: { x: 0, y: 0 }
        } as CombatParticipant]);
        expect(participant(engine, 'knight').movementRemaining).toBe(30);
    });
});

// ---------------------------------------------------------------------------
// Seeded RNG rewind (fix(rng)) — the engine seeds fall / wall-slam dice from
// the encounter CombatRNG, so snapshot()/restore() replays identical rolls.
// ---------------------------------------------------------------------------
describe('seeded RNG rewind — snapshot/restore replays seeded fall rolls (fix(rng))', () => {
  it('applyLyrianFallDamage rolls ride the encounter seed and rewind with snapshot()/restore()', () => {
    const engine = makeEngine();
    engine.startEncounter([heroParticipant(), gruntParticipant()]);
    const snapshot = engine.snapshot();
    const first = engine.applyLyrianFallDamage('hero', { fallFt: 35 });
    const firstRolls = first.fall!.damage.rolls;
    expect(firstRolls).toHaveLength(3);
    // Burn the stream so a non-rewinding replay would diverge.
    engine.random();
    engine.restore(snapshot);
    const second = engine.applyLyrianFallDamage('hero', { fallFt: 35 });
    expect(second.fall!.damage.rolls).toEqual(firstRolls);
  });

  it('applyLyrianWallSlam rolls ride the encounter seed and rewind with snapshot()/restore()', () => {
    const engine = makeEngine();
    engine.startEncounter([heroParticipant(), gruntParticipant()]);
    const snapshot = engine.snapshot();
    const first = engine.applyLyrianWallSlam('hero', { knockbackFt: 40, spaceAvailableFt: 10 });
    const firstRolls = first.slam!.fall!.rolls;
    expect(firstRolls).toHaveLength(3);
    engine.random();
    engine.restore(snapshot);
    const second = engine.applyLyrianWallSlam('hero', { knockbackFt: 40, spaceAvailableFt: 10 });
    expect(second.slam!.fall!.rolls).toEqual(firstRolls);
  });

  it('the engine fall never touches Math.random when the encounter seeds it', () => {
    const engine = makeEngine();
    engine.startEncounter([heroParticipant(), gruntParticipant()]);
    const spy = vi.spyOn(Math, 'random');
    const result = engine.applyLyrianFallDamage('hero', { fallFt: 35 });
    expect(result.fall!.damage.rolls).toHaveLength(3);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
