/**
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT EXPLICIT OWNER PERMISSION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * lyrian-rules — the Lyrian Chronicles v0.13.3 rules engine, end to end:
 *
 *   1. Class tiers / internal levels / the 188-class catalog — tier census
 *      28/113/47, uniform 7-step ladder (internalLevel 0–7), Spirit Core
 *      separation (no character level), zero crashes / zero unverifiable
 *      requirement clauses.
 *   2. Derived stats — the canon base formulas + Spirit Core / armor /
 *      starvation / injury layering.
 *   3. Crafting / gathering / skill-check resolvers — dice budgets, the
 *      full check formula, rank DCs, validation at the trust boundary.
 *   4. Combat & magic smoke — encounter create (Lyrian ruleset + seeded
 *      initiative), attack resolution (2d4 + Power light), saves, and the
 *      ability database.
 *
 * Change control: banner above, tests/contracts/README.md, CODEOWNERS,
 * `npm run test:contract`. The unit test files keep the edge coverage.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */
import { closeDb, getDb } from '../../src/storage/index.js';
import {
    getLyrianCatalog,
    findLyrianAbility,
    findLyrianKeyAbility,
} from '../../src/content/lyrian-catalog.js';
import {
    evaluateClassRequirements,
    lyrianClassLadderLength,
    type LyrianRequirementContext,
} from '../../src/services/lyrian-progression.service.js';
import { CLASS_STEPS, ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { CharacterSchema } from '../../src/schema/character.js';
import { handleCharacterManage } from '../../src/server/consolidated/character-manage.js';
import {
    computeLyrianDerivedStats,
    LYRIAN_ARMOR_PROFILES,
    type LyrianDerivedStatsInput,
} from '../../src/engine/lyrian/derived-stats.js';
import {
    createCraftingSession,
    executeCraftingAction,
    CRAFTING_DICE_START,
    LYRIAN_ALCHEMY_BATCH_MIN,
    type LyrianCraftingSessionInput,
} from '../../src/engine/lyrian/crafting.js';
import {
    createGatheringSession,
    executeGatheringStrike,
    generateOutcrop,
    BASE_STRIKE_DICE,
} from '../../src/engine/lyrian/gathering.js';
import { resolveSkillCheck, LYRIAN_RANK_DC } from '../../src/engine/lyrian/skill-check.js';
import { CombatEngine, type CombatParticipant } from '../../src/engine/combat/engine.js';
import { resolveLyrianAttack } from '../../src/engine/combat/lyrian-attack-resolver.js';
import { resolveLyrianSave } from '../../src/engine/magic/ability-resolver.js';
import { getAbility, getTrueAbility } from '../../src/engine/magic/ability-database.js';
import { detectAttackIntent } from '../../src/engine/magic/ability-resolver.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';
import type { LyrianMainStats } from '../../src/schema/character.js';

// ── helpers ────────────────────────────────────────────────────────────────

/** Extract embedded JSON from a formatted MCP response (bare JSON too). */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

const ctx = { sessionId: 'lyrian-rules-contract' };

async function charCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleCharacterManage(args, ctx)).content[0].text);
}

const PC_STATS: LyrianMainStats = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS: LyrianMainStats = { power: 3, focus: 2, agility: 3, toughness: 2 };

function lyrianParticipant(
    id: string,
    name: string,
    overrides: Partial<CombatParticipant> = {},
): CombatParticipant {
    return {
        id,
        name,
        initiativeBonus: 0,
        hp: 20,
        maxHp: 20,
        conditions: [],
        isEnemy: !id.startsWith('pc-'),
        unitTier: 'pc',
        mainStats: PC_STATS,
        ...overrides,
    };
}

function seededEncounterState(seed: string) {
    const engine = new CombatEngine(seed);
    engine.startEncounter([
        lyrianParticipant('pc-1', 'Hero'),
        lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS }),
    ]);
    return engine.getState()!;
}

afterAll(() => {
    closeDb();
});

// ============================================================================
// 1 · CLASS TIERS, INTERNAL LEVELS, AND THE 188-CLASS CATALOG
// ============================================================================

describe('1 · class tiers, internal levels, and the 188-class catalog', () => {
    const catalog = getLyrianCatalog();
    const classes = catalog.classes;

    it('the catalog holds exactly 188 classes with the audited tier census 28/113/47', () => {
        expect(classes).toHaveLength(188);
        const tiers: Record<number, number> = {};
        for (const klass of classes) {
            expect([1, 2, 3], klass.name).toContain(klass.tier);
            tiers[klass.tier] = (tiers[klass.tier] ?? 0) + 1;
        }
        expect(tiers).toEqual({ 1: 28, 2: 113, 3: 47 });
    });

    it('every class carries the uniform 7-step internal-level ladder with resolvable refs and zero unresolvedRefs', () => {
        expect(CLASS_STEPS).toBe(7);
        for (const klass of classes) {
            expect(lyrianClassLadderLength(klass), klass.name).toBe(CLASS_STEPS);
            const p = klass.progression;
            for (const abilityId of [
                p.step1AbilityId, p.step3AbilityId, p.step5AbilityId, p.step7UltimateAbilityId,
            ]) {
                expect(findLyrianAbility(abilityId ?? ''), `${klass.name} step ability ${abilityId}`).toBeTruthy();
            }
            expect(p.step2SkillsText, `${klass.name} step2`).toBeTruthy();
            expect(p.step4HeartText, `${klass.name} step4`).toBeTruthy();
            expect(p.step6SoulText, `${klass.name} step6`).toBeTruthy();
            // Key abilities: exactly one per class (RB L104/L146), resolvable.
            expect(klass.keyAbilityIds, klass.name).toHaveLength(1);
            expect(findLyrianKeyAbility(klass.keyAbilityIds[0]), `${klass.name} key ability`).toBeTruthy();
            expect(klass.unresolvedRefs, klass.name).toEqual([]);
        }
    });

    it('internalLevel runs 0–7: unlock reports 0, seven advances Master, the eighth throws', () => {
        closeDb();
        const db = getDb(':memory:');
        const charId = 'contract-ladder';
        new CharacterRepository(db).create({
            id: charId,
            name: 'Ladder Tester',
            hp: 50,
            maxHp: 50,
            characterType: 'pc',
            primaryRace: 'human',
            exp: 1000,
            spiritCore: 0,
            interludePoints: 3,
            errandPoints: 3,
            skyboundCompleted: false,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
        const repo = new ClassProgressionRepo(db);
        repo.unlockClass({ characterId: charId, classId: 'fighter', tier: 1 });
        expect(repo.getClass(charId, 'fighter')).toMatchObject({
            unlockedStep: 0, internalLevel: 0, isMastered: false,
        });
        for (let step = 1; step <= CLASS_STEPS; step++) {
            const advanced = repo.advanceClassStep(charId, 'fighter', step, 0);
            expect(advanced.internalLevel, `step ${step}`).toBe(step);
        }
        expect(repo.getClass(charId, 'fighter')).toMatchObject({
            internalLevel: CLASS_STEPS, isMastered: true,
        });
        expect(() => repo.advanceClassStep(charId, 'fighter', 8, 0))
            .toThrow(/Class ladder has 7 internal levels/);
    });

    it('Spirit Core separation: Lyrian characters carry no level — power is EXP + Spirit Core', async () => {
        const lyrian = CharacterSchema.parse({
            id: 'contract-spirit-core',
            name: 'No Level',
            hp: 50,
            maxHp: 50,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            exp: 500,
            spiritCore: 300,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        });
        expect(lyrian.level).toBeUndefined();
        expect(lyrian.exp).toBe(500);
        expect(lyrian.spiritCore).toBe(300);

        // The handler surface says it too: level_up on a Lyrian character
        // explains the per-class tiers + internal levels instead of granting one.
        closeDb();
        const db = getDb(':memory:');
        new CharacterRepository(db).create({
            id: 'contract-level-up',
            name: 'Level Probe',
            hp: 50,
            maxHp: 50,
            characterType: 'pc',
            primaryRace: 'human',
            exp: 1000,
            spiritCore: 0,
            interludePoints: 3,
            errandPoints: 3,
            skyboundCompleted: false,
            mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP,
        } as any);
        const data = await charCall({ action: 'level_up', characterId: 'contract-level-up' });
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/no overall character level/);
        expect(data.message).toMatch(/internal class levels \(0–7 to Mastered\)/);
    });

    it('requirements: zero crashes and zero unverifiable clauses across all 188 classes', () => {
        // Fully-wired EMPTY character (mirrors the requirement suite's
        // ctx()): every optional context field present with its empty
        // default — an ABSENT field reads as "unknown" and would mark the
        // clause unverifiable instead of verifiable-false.
        const empty: LyrianRequirementContext = {
            primaryRace: undefined,
            ancestry: undefined,
            elementalMasteries: [],
            skills: {},
            expertises: [],
            learnedAbilityIds: new Set<string>(),
            spellCount: 0,
            weaponProficiencies: [],
            armorProficiencies: [],
            mysticEyeSlots: 0,
            ownedClassSteps: {},
            masteredClassSlugs: new Set(),
            ownedBreakthroughSlugs: new Set(),
        };
        let noneClasses = 0;
        const clauseCensus: Record<number, number> = {};
        for (const klass of classes) {
            const check = evaluateClassRequirements(klass.requirements, empty);
            expect(check.unverifiable, `${klass.name}: unverifiable`).toEqual([]);
            clauseCensus[check.clauses.length] = (clauseCensus[check.clauses.length] ?? 0) + 1;
            if (check.clauses.length === 0) {
                noneClasses += 1;
                expect(check.met, `${klass.name}: None-requirement class passes`).toBe(true);
            } else {
                expect(check.met, `${klass.name}: empty character rejected`).toBe(false);
            }
        }
        expect(noneClasses).toBe(26);
        expect(clauseCensus).toEqual({ 0: 26, 1: 128, 2: 30, 3: 4 });
    });
});

// ============================================================================
// 2 · DERIVED STATS
// ============================================================================

describe('2 · derived stats — canon formulas', () => {
    /** Baseline PC: valid 5/4/4/3 main + 5/4/3/2/1 sub distribution. */
    const BASE_PC: LyrianDerivedStatsInput = {
        power: 4,
        focus: 3,
        agility: 5,
        toughness: 4,
        fitness: 3,
        cunning: 2,
        reason: 3,
        awareness: 2,
        presence: 1,
    };

    it('the base formulas: maxHp, action economy, RP, evasion', () => {
        const stats = computeLyrianDerivedStats(BASE_PC);
        expect(stats.maxHp).toBe(20 + 4 * 10);  // 20 + Toughness × 10
        expect(stats.maxAp).toBe(4);             // PC action economy
        expect(stats.maxRp).toBe(2 + 5);         // 2 + Agility
        expect(stats.evasion).toBe(7 + 5);       // 7 + Agility
    });

    it('Spirit Core, armor, starvation and injuries layer on', () => {
        // Astra Resistance = floor(Spirit Core / 500).
        expect(computeLyrianDerivedStats({ ...BASE_PC, spiritCore: 2500 }).astraResistance).toBe(5);

        // Armor Guard adds the canon profile value on top of Toughness.
        const base = computeLyrianDerivedStats(BASE_PC);
        const armored = computeLyrianDerivedStats({
            ...BASE_PC,
            equipmentGuard: LYRIAN_ARMOR_PROFILES.medium.guard,
        });
        expect(armored.guard).toBe(base.guard + LYRIAN_ARMOR_PROFILES.medium.guard);

        // Starvation: Burden Limit -5 (flat, once any level bites).
        const starved = computeLyrianDerivedStats({ ...BASE_PC, starvationLevel: 2 });
        expect(starved.burdenLimit).toBe(base.burdenLimit - 5);

        // Injury flags surface for the seams that consume them.
        const injured = computeLyrianDerivedStats({ ...BASE_PC, woundInjury: true, muscleInjury: true, headInjury: true });
        expect(injured.incomingDamageBonus).toBe(1); // Wound: +1 incoming damage
        expect(injured.maxRp).toBe(computeLyrianDerivedStats(BASE_PC).maxRp - 2); // Muscle: -2 RP
        expect(injured.maxAp).toBe(3);               // Head: "1 less AP on your turn"
    });
});

// ============================================================================
// 3 · CRAFTING / GATHERING / SKILL-CHECK RESOLVERS
// ============================================================================

describe('3 · crafting / gathering / skill-check resolvers', () => {
    const BOW_INPUT: LyrianCraftingSessionInput = {
        itemName: 'Bow (Two-Handed)',
        craftingHp: 30,
        craftingSkill: 5,
        materialsRequired: [{ category: 'wood', name: 'Pine Block', units: 2 }],
    };

    it('crafting: session creation, the 5-dice budget, and the Basic Craft check', () => {
        const session = createCraftingSession(BOW_INPUT);
        expect(session.itemName).toBe('Bow (Two-Handed)');
        expect(session.status).toBe('active');
        expect(session.isAlchemy).toBe(false);
        expect(session.isUnmodified).toBe(true);
        expect(session.craftingDiceRemaining).toBe(CRAFTING_DICE_START); // 5 (RB L1062)
        expect(session.currentCp).toBe(0);

        const result = executeCraftingAction(session, { action: 'basic_craft', rollD10: () => 6 });
        // Never mutates the input state.
        expect(session.craftingDiceRemaining).toBe(CRAFTING_DICE_START);
        expect(result.state.craftingDiceRemaining).toBe(CRAFTING_DICE_START - 1);
        expect(result.state.currentCp).toBe(6 + 5); // roll + crafting skill
        expect(result.breakdown).toMatchObject({
            action: 'basic_craft',
            rolls: [6],
            fixedRoll: null,
            craftingSkillBonus: 5,
            expertiseBonus: 0,
            modifiers: 0,
            cpDelta: 11,
            diceSpent: 1,
            resolution: null,
        });
    });

    it('crafting: alchemy batch floor + validation at the trust boundary', () => {
        expect(LYRIAN_ALCHEMY_BATCH_MIN).toBe(3);
        const alchemy = createCraftingSession({ ...BOW_INPUT, itemName: 'Blood Elixir', isAlchemy: true });
        expect(alchemy.isAlchemy).toBe(true);
        expect(() => createCraftingSession({ ...BOW_INPUT, itemName: '' })).toThrow(/missing an item name/);
        expect(() => createCraftingSession({ ...BOW_INPUT, craftingHp: 2.5 })).toThrow(/integer crafting HP/);
        expect(() => createCraftingSession({ ...BOW_INPUT, craftingSkill: 2.5 })).toThrow(/must be an integer/);
    });

    it('gathering: seeded outcrop generation, strike dice budget, NP accumulation', () => {
        const outcrop = generateOutcrop({ tier: 1, difficulty: 'standard', seed: 'contract-outcrop' });
        expect(outcrop.remainingHp).toBe(outcrop.hp); // full HP at start
        expect(outcrop.gatheredTodayByActorIds).toEqual([]);
        expect(outcrop.nodePoints).toBeGreaterThan(0);
        expect(outcrop.luckyPoints).toBeGreaterThan(0);

        const session = createGatheringSession({ outcrop, actorId: 'pc-1', gatheringSkill: 5 });
        expect(session.strikeDiceRemaining).toBe(BASE_STRIKE_DICE); // 5
        expect(session.status).toBe('in_progress');

        // Basic Strike: 1 strike die, d10 + gathering skill to Node Points.
        const struck = executeGatheringStrike(session, { action: 'basic_strike', rollDie: () => 4 });
        expect(struck.nodePoints).toBe(4 + 5);
        expect(struck.strikeDiceRemaining).toBe(BASE_STRIKE_DICE - 1);
    });

    it('gathering: validation at the trust boundary', () => {
        const outcrop = generateOutcrop({ tier: 1, difficulty: 'standard', seed: 'contract-outcrop-v' });
        expect(() => createGatheringSession({ outcrop, gatheringSkill: 5 } as any))
            .toThrow(/actorId/);
        expect(() => createGatheringSession({ outcrop, actorId: 'pc-1', gatheringSkill: 2.5 }))
            .toThrow(/integer/);
    });

    it('skill checks: the full formula breakdown + the rank DC ladder', () => {
        expect(LYRIAN_RANK_DC).toEqual({
            initiate: 10, professional: 15, expert: 20, specialist: 25, master: 30,
        });

        const base = resolveSkillCheck({
            skill: 'athletics', skillPoints: 5, subStats: { fitness: 4 },
            dc: 15, rollD20: () => 10,
        });
        expect(base).toMatchObject({
            roll: 10,
            subStatBonus: 4,
            skillPoints: 5,
            appliedExpertise: null,
            modifiers: 0,
            total: 19, // d20 + sub stat + skill points
            dc: 15,
            success: true,
            margin: 4,
            critSuccess: false,
            critFail: false,
        });

        // Expertise: 2 points per point invested; the highest-only rule.
        const expertised = resolveSkillCheck({
            skill: 'athletics', skillPoints: 5, subStats: { fitness: 4 },
            dc: 15,
            expertises: [{ skill: 'athletics', topic: 'Swimming', points: 3 }],
            situationalModifiers: 2,
            rollD20: () => 10,
        });
        expect(expertised.appliedExpertise).toEqual({ topic: 'Swimming', bonus: 6 });
        expect(expertised.total).toBe(10 + 4 + 5 + 6 + 2);
    });
});

// ============================================================================
// 4 · COMBAT & MAGIC SMOKE
// ============================================================================

describe('4 · combat & magic smoke', () => {
    it('encounter create: Lyrian ruleset, Encounter Start phase, seeded initiative', () => {
        const state = seededEncounterState('contract-combat');
        expect(state.ruleset).toBe('lyrian');
        expect(state.phase).toBe('encounter_start');
        expect(state.turnOrder).toHaveLength(2);
        const inits = state.participants.map(p => p.initiative!);
        expect(inits).toEqual([...inits].sort((a, b) => b - a)); // ranked high → low
    });

    it('Lyrian attack resolution: light = 2d4 + Power, full breakdown', () => {
        const res = resolveLyrianAttack({
            attacker: { power: 5, focus: 4, attackType: 'light', damageType: 'slashing' },
            defender: { evasion: 12, dodgeEvasion: 25, guard: 4, blockGuard: 12, hp: 20 },
            rollD20: () => 11,
            rollDie: () => 3,
        });
        expect(res.accuracy.rolled).toBe(true);
        expect(res.damageFormula).toBe('2d4 + Power');
        expect(res.diceCount).toBe(2);
        expect(res.diceSides).toBe(4);
        expect(res.powerBonus).toBe(5);
        expect(res.rolledDamage).toBe(6 + 5); // 2d4 (3+3) + Power
        expect(res.guard).toBeDefined();
        expect(res.resistance).toBeDefined();
        expect(res.pools).toBeDefined();
    });

    it('Lyrian saves: potency 11 + Focus vs 2d10 + Toughness', () => {
        const save = resolveLyrianSave({ casterFocus: 4, targetToughness: 3, rollD10: () => 5 });
        expect(save).toMatchObject({
            potency: 15,       // 11 + caster Focus
            dice: [5, 5],
            diceTotal: 10,
            targetBonus: 3,
            saveTotal: 13,
            margin: -2,
            succeeded: false,  // 13 < 15
            effect: 'full',
        });
    });

    it('ability database: catalog abilities resolve + attack intent detection', () => {
        const arcane = getAbility('Arcane Blast');
        expect(arcane).toBeTruthy();
        expect(getTrueAbility('Arcane Blast')).toBeTruthy();
        expect(detectAttackIntent(arcane)).toBe(true);
    });
});