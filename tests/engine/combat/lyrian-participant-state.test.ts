/**
 * P6.1 — Lyrian Chronicles v0.13.3 combat participant state.
 *
 * Verifies that Lyrian combat state is first-class across the three layers:
 *   - TokenSchema / CombatParticipant (schema + engine),
 *   - EncounterRepository (SQLite tokens JSON round-trip + hydration),
 *   - CombatEngine lifecycle (creation defaults, turn-start AP regain,
 *     round-scoped tracker resets).
 *
 * Canon (rulebook-0.13.3.md):
 *   - "At the start of combat and at the beginning of each Heroic character's
 *     turn, they regain AP up to their max, normally 4 AP." (AP and RP)
 *   - "RP is only gained at the start of combat. Players and most Heroic
 *     enemies have a max RP equal to 2 + Agility."
 *   - "Non-heroic characters have a lower max, only 2 AP and 1 RP." (grunts)
 *   - Defend: "3 AP: Your next basic Dodge or Block before the start of your
 *     next turn costs 0 RP." -> freeDefenseActive.
 *   - Dual Wield: free 0 AP off-hand light attack, "once on your turn".
 *   - keywords.json: Stance/Song/Transformation "only 1 active at the same
 *     time"; Upkeep cost paid each turn; Secret Art / Miracle "1 per
 *     encounter"; Half Rapid "once on each creature every round".
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDB } from '../../../src/storage/db';
import { migrate } from '../../../src/storage/migrations';
import { EncounterRepository } from '../../../src/storage/repos/encounter.repo';
import { WorldRepository } from '../../../src/storage/repos/world.repo';
import { RegionRepository } from '../../../src/storage/repos/region.repo';
import type { World } from '../../../src/schema/world';
import type { Region } from '../../../src/schema/region';
import {
    TokenSchema,
    lyrianParticipantDefaults,
    lyrianParticipantStateFields,
    type Encounter,
    type LyrianParticipantState
} from '../../../src/schema/encounter';
import { CombatEngine, type CombatParticipant } from '../../../src/engine/combat/engine';
import { FIXED_TIMESTAMP } from '../../fixtures';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };

/** A token with every Lyrian field set to a distinctive value. */
const KITCHEN_SINK_LYRIAN: LyrianParticipantState = {
    unitTier: 'grunt',
    mainStats: GRUNT_STATS,
    ap: 2, maxAp: 2, rp: 1, maxRp: 1,
    mana: 9, maxMana: 9,
    tempHp: 5,
    evasion: 10, dodgeEvasion: 23, guard: 2, blockGuard: 4,
    armorBlockValue: 8, shieldBlockBonus: 4, potency: 13,
    armorInitPenalty: 2,
    speed: 25,
    draggingAllyId: 'ally-1',
    isDowned: true, isMortallyWounded: false, downedCountThisCombat: 2,
    playingDead: true,
    isSurprised: true, winsInitiativeTies: true,
    usedAbilitiesThisRound: ['Throw Rock'],
    usedHalfRapidTargets: { 'half-rapid-1': ['hero-1', 'hero-2'] },
    usedSecretArtThisEncounter: true, usedMiracleThisEncounter: false,
    // P7.6 — encounter-phase action allowances (stunt costs).
    usedEncounterStartAction: true, usedEncounterConclusionAction: true,
    circuitReductionUsed: true,
    activeStance: 'Bear Stance', activeSong: null, activeTransformation: 'Dire Shape',
    activeUpkeeps: [
        { id: 'upkeep-1', name: 'Grapple', apCost: 4 },
        { id: 'upkeep-2', name: 'Fan of Flames', manaCost: 2, rpCost: 1 }
    ],
    preparedAction: { trigger: 'enemy enters reach', actionId: 'opportunity-attack', apCost: 0 },
    overwatchCone: { angleDeg: 90, rangeFt: 90 },
    freeDefenseActive: true, dualWieldUsedThisTurn: true,
    // P6.7 — action/economy state (non-default values prove losslessness).
    isHiding: true,
    declaredDefense: 'block',
    hunkeredDown: true,
    attackedSinceLastTurn: true,
    lyrianActionsThisTurn: ['hide'],
    grapplingTargetId: 'ally-2',
    grappledBy: 'ally-1',
    grappleEscapePower: 3,
    mountedOnId: 'mount-1',
    hasRider: true,
    hasEscapedMap: true,
    // AUDIT-FIX-2 — lore audit findings 3 & 4 (RB L941 / L818).
    injuries: ['laceration', 'head'],
    hasLacerationInjury: true,
    spentAllApThisTurn: true,
    presenceConcealed: true,
    // BM-A4 — the GM disclosure flag round-trips like every declared key.
    revealStats: true,
    // Lyrian v0.13.3 — granular stat-assessment flags round-trip losslessly.
    assessedInfo: {
        hp: true,
        rp: true,
        mana: true,
        weaknesses: true,
        unitTier: true,
        destructibleParts: true,
        sources: ['Status Assessment III', 'Mana Sight']
    }
};

function baseToken(id: string, name: string) {
    // movementSpeed/size are pre-existing TokenSchema static defaults; the
    // round-trip tests supply them explicitly (same convention as
    // tests/storage/encounter.repo.test.ts).
    return { id, name, initiativeBonus: 0, hp: 12, maxHp: 12, conditions: [], movementSpeed: 30, size: 'medium' as const };
}

// ═══════════════════════════════════════════════════════════════════════════
// DEFAULTS
// ═══════════════════════════════════════════════════════════════════════════

describe('lyrianParticipantDefaults — canon defaults (P6.1)', () => {
    it('PC: 4 AP, RP = 2 + Agility, mana = 6 + Power, speed 20 ft', () => {
        const p = lyrianParticipantDefaults({ unitTier: 'pc', mainStats: PC_STATS });
        expect(p.unitTier).toBe('pc');
        expect(p.ap).toBe(4);
        expect(p.maxAp).toBe(4);
        expect(p.rp).toBe(6); // 2 + Agility(4)
        expect(p.maxRp).toBe(6);
        expect(p.mana).toBe(11); // 6 + Power(5)
        expect(p.maxMana).toBe(11);
        expect(p.speed).toBe(20);
    });

    it('defenses/potency follow the derived-stat formulas', () => {
        const p = lyrianParticipantDefaults({ mainStats: PC_STATS });
        expect(p.evasion).toBe(11); // 7 + Agility(4)
        expect(p.dodgeEvasion).toBe(24); // 20 + Agility(4)
        expect(p.guard).toBe(3); // equipment 0 + Toughness(3)
        expect(p.blockGuard).toBe(6); // 2 x Toughness(3)
        expect(p.potency).toBe(15); // 11 + Focus(4)
    });

    it('armor/shield block values feed Block guard', () => {
        const p = lyrianParticipantDefaults({
            mainStats: PC_STATS, armorBlockValue: 8, shieldBlockBonus: 4
        });
        expect(p.blockGuard).toBe(2 * 3 + 8 + 4);
    });

    it('heroic and boss share the PC AP/RP ceilings', () => {
        for (const unitTier of ['heroic', 'boss'] as const) {
            const p = lyrianParticipantDefaults({ unitTier, mainStats: PC_STATS });
            expect(p.maxAp).toBe(4);
            expect(p.maxRp).toBe(6);
        }
    });

    it('grunt: 2 AP and 1 RP ("Non-heroic characters have a lower max")', () => {
        const p = lyrianParticipantDefaults({ unitTier: 'grunt', mainStats: GRUNT_STATS });
        expect(p.ap).toBe(2);
        expect(p.maxAp).toBe(2);
        expect(p.rp).toBe(1);
        expect(p.maxRp).toBe(1);
    });

    it('materializes the static defaults (trackers, flags, exclusivity)', () => {
        const p = lyrianParticipantDefaults({});
        expect(p.unitTier).toBe('pc');
        expect(p.tempHp).toBe(0);
        expect(p.isDowned).toBe(false);
        expect(p.isMortallyWounded).toBe(false);
        expect(p.downedCountThisCombat).toBe(0);
        expect(p.usedAbilitiesThisRound).toEqual([]);
        expect(p.usedHalfRapidTargets).toEqual({});
        expect(p.usedSecretArtThisEncounter).toBe(false);
        expect(p.usedMiracleThisEncounter).toBe(false);
        // P7.6: Encounter Start / Conclusion allowances are once per encounter.
        expect(p.usedEncounterStartAction).toBe(false);
        expect(p.usedEncounterConclusionAction).toBe(false);
        // P7.4: Circuit first-use reduction is once per combat.
        expect(p.circuitReductionUsed).toBe(false);
        expect(p.activeStance).toBeNull();
        expect(p.activeSong).toBeNull();
        expect(p.activeTransformation).toBeNull();
        expect(p.activeUpkeeps).toEqual([]);
        expect(p.preparedAction).toBeNull();
        expect(p.overwatchCone).toBeNull();
        expect(p.freeDefenseActive).toBe(false);
        expect(p.dualWieldUsedThisTurn).toBe(false);
        // P6.6 static defaults.
        expect(p.draggingAllyId).toBeNull();
        // P6.7 static defaults.
        expect(p.isHiding).toBe(false);
        expect(p.declaredDefense).toBeNull();
        expect(p.hunkeredDown).toBe(false);
        expect(p.attackedSinceLastTurn).toBe(false);
        expect(p.lyrianActionsThisTurn).toEqual([]);
        expect(p.grapplingTargetId).toBeNull();
        expect(p.grappledBy).toBeNull();
        expect(p.grappleEscapePower).toBe(0);
        expect(p.mountedOnId).toBeNull();
        expect(p.hasRider).toBe(false);
        expect(p.hasEscapedMap).toBe(false);
        // P6.8 static defaults.
        expect(p.playingDead).toBe(false);
        // AUDIT-FIX-2 static defaults (lore audit #3 / #4).
        expect(p.injuries).toEqual([]);
        expect(p.hasLacerationInjury).toBe(false);
        expect(p.spentAllApThisTurn).toBe(false);
        expect(p.presenceConcealed).toBe(false);
        // BM-A4 static default.
        expect(p.revealStats).toBe(false);
        // P6.2 static defaults.
        expect(p.armorInitPenalty).toBe(0);
        expect(p.isSurprised).toBe(false);
        expect(p.winsInitiativeTies).toBe(false);
    });

    it('explicit values win over defaults', () => {
        const p = lyrianParticipantDefaults({
            unitTier: 'grunt',
            ap: 1, maxAp: 3, rp: 0, maxRp: 2,
            mana: 4, maxMana: 9,
            tempHp: 5, speed: 25,
            isDowned: true, isMortallyWounded: true, downedCountThisCombat: 2,
            playingDead: true,
            usedAbilitiesThisRound: ['Heavy Attack'],
            usedHalfRapidTargets: { 'half-rapid-1': ['hero-1'] },
            usedSecretArtThisEncounter: true, usedMiracleThisEncounter: true,
            usedEncounterStartAction: true, usedEncounterConclusionAction: true,
            activeStance: 'Bear Stance', activeSong: 'War Song', activeTransformation: 'Dire Shape',
            activeUpkeeps: [{ id: 'upkeep-1', name: 'Grapple', apCost: 4 }],
            preparedAction: { trigger: 'enemy enters reach', actionId: 'opportunity-attack' },
            overwatchCone: { angleDeg: 90, rangeFt: 90 },
            freeDefenseActive: true, dualWieldUsedThisTurn: true,
            // AUDIT-FIX-2 — explicit injury/concealment state wins over defaults.
            injuries: ['laceration'],
            hasLacerationInjury: true,
            spentAllApThisTurn: true,
            presenceConcealed: true,
            // BM-A4 — the GM disclosure flag wins over its default too.
            revealStats: true
        });
        expect(p.ap).toBe(1);
        expect(p.maxAp).toBe(3);
        expect(p.rp).toBe(0);
        expect(p.maxRp).toBe(2);
        expect(p.mana).toBe(4);
        expect(p.maxMana).toBe(9);
        expect(p.tempHp).toBe(5);
        expect(p.speed).toBe(25);
        expect(p.isDowned).toBe(true);
        expect(p.isMortallyWounded).toBe(true);
        expect(p.downedCountThisCombat).toBe(2);
        expect(p.playingDead).toBe(true);
        expect(p.usedAbilitiesThisRound).toEqual(['Heavy Attack']);
        expect(p.usedHalfRapidTargets).toEqual({ 'half-rapid-1': ['hero-1'] });
        expect(p.usedSecretArtThisEncounter).toBe(true);
        expect(p.usedMiracleThisEncounter).toBe(true);
        expect(p.usedEncounterStartAction).toBe(true);
        expect(p.usedEncounterConclusionAction).toBe(true);
        expect(p.activeStance).toBe('Bear Stance');
        expect(p.activeSong).toBe('War Song');
        expect(p.activeTransformation).toBe('Dire Shape');
        expect(p.activeUpkeeps).toEqual([{ id: 'upkeep-1', name: 'Grapple', apCost: 4 }]);
        expect(p.preparedAction).toEqual({ trigger: 'enemy enters reach', actionId: 'opportunity-attack' });
        expect(p.overwatchCone).toEqual({ angleDeg: 90, rangeFt: 90 });
        expect(p.freeDefenseActive).toBe(true);
        expect(p.dualWieldUsedThisTurn).toBe(true);
        expect(p.injuries).toEqual(['laceration']);
        expect(p.hasLacerationInjury).toBe(true);
        expect(p.spentAllApThisTurn).toBe(true);
        expect(p.presenceConcealed).toBe(true);
        expect(p.revealStats).toBe(true);
    });

    it('is idempotent', () => {
        const once = lyrianParticipantDefaults({ unitTier: 'grunt', mainStats: GRUNT_STATS });
        const twice = lyrianParticipantDefaults(once);
        expect(twice).toEqual(once);
    });

    it('materializes equipment + starvation terms onto the defaults (H2-17/H2-20)', () => {
        const bare = lyrianParticipantDefaults({ unitTier: 'pc', mainStats: PC_STATS });
        const withGear = lyrianParticipantDefaults({
            unitTier: 'pc', mainStats: PC_STATS,
            equipmentGuard: 2, armorEvasionPenalty: 4,
        });
        // Guard = equipmentGuard + Toughness; Evasion carries the armor penalty.
        expect(withGear.guard).toBe(bare.guard + 2);
        expect(withGear.evasion).toBe(bare.evasion - 4);
        // Starvation -1 per level to every stat: Toughness 3 → 2 (guard), Agility 4 → 3 (evasion).
        const starving = lyrianParticipantDefaults({
            unitTier: 'pc', mainStats: PC_STATS, starvationLevel: 1,
        });
        expect(starving.guard).toBe(bare.guard - 1);
        expect(starving.evasion).toBe(bare.evasion - 1);
    });
});

describe('lyrianParticipantStateFields', () => {
    it('copies only declared Lyrian keys that are present', () => {
        const p = {
            id: 'hero', name: 'Hero', initiativeBonus: 0,
            hp: 30, maxHp: 30, conditions: [],
            unitTier: 'pc' as const,
            ap: 3,
            actionUsed: true // engine-only key — must NOT be copied
        };
        expect(lyrianParticipantStateFields(p)).toEqual({ unitTier: 'pc', ap: 3 });
    });

    it('copies the H2-17/H2-20 state keys when present (equipment + starvation)', () => {
        const p = {
            unitTier: 'pc' as const,
            equipmentGuard: 2, armorEvasionPenalty: 4,
            armorProficient: false, starvationLevel: 2,
        };
        expect(lyrianParticipantStateFields(p)).toEqual({
            unitTier: 'pc',
            equipmentGuard: 2, armorEvasionPenalty: 4,
            armorProficient: false, starvationLevel: 2,
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCHEMA
// ═══════════════════════════════════════════════════════════════════════════

describe('TokenSchema — Lyrian fields (P6.1)', () => {
    it('legacy token without Lyrian fields still parses', () => {
        const parsed = TokenSchema.parse(baseToken('t1', 'Hero'));
        expect(parsed.id).toBe('t1');
        expect(parsed.unitTier).toBeUndefined();
        expect(parsed.ap).toBeUndefined();
    });

    it('the full Lyrian state round-trips losslessly through parse', () => {
        const token = { ...baseToken('grunt-1', 'Grunt'), ...KITCHEN_SINK_LYRIAN };
        expect(TokenSchema.parse(token)).toEqual(token);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// ENGINE CREATION
// ═══════════════════════════════════════════════════════════════════════════

function heroParticipant(overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id: 'hero', name: 'Hero', initiativeBonus: 0, initiative: 20,
        hp: 30, maxHp: 30, conditions: [], isEnemy: false,
        unitTier: 'pc', mainStats: PC_STATS,
        ...overrides
    };
}

describe('CombatEngine — Lyrian state at creation (P6.1)', () => {
    it('startEncounter initializes tier-correct Lyrian state', () => {
        const engine = new CombatEngine('p6-1-test');
        engine.startEncounter([
            heroParticipant(),
            {
                id: 'grunt-1', name: 'Grunt', initiativeBonus: 0, initiative: 19,
                hp: 12, maxHp: 12, conditions: [], isEnemy: true,
                unitTier: 'grunt', mainStats: GRUNT_STATS
            }
        ]);
        const state = engine.getState()!;
        const hero = state.participants.find(p => p.id === 'hero')!;
        const grunt = state.participants.find(p => p.id === 'grunt-1')!;

        // Canon: full AP/RP at combat start ("RP is only gained at the start
        // of combat"); tier ceilings (4 AP / 2+Agility RP; grunt 2 AP / 1 RP).
        expect(hero.ap).toBe(4);
        expect(hero.maxAp).toBe(4);
        expect(hero.rp).toBe(6);
        expect(hero.maxRp).toBe(6);
        expect(hero.mana).toBe(11);
        expect(hero.maxMana).toBe(11);
        expect(grunt.ap).toBe(2);
        expect(grunt.maxAp).toBe(2);
        expect(grunt.rp).toBe(1);
        expect(grunt.maxRp).toBe(1);

        // Static defaults + trackers.
        expect(hero.tempHp).toBe(0);
        expect(hero.speed).toBe(20);
        expect(hero.isDowned).toBe(false);
        expect(hero.downedCountThisCombat).toBe(0);
        expect(hero.usedAbilitiesThisRound).toEqual([]);
        expect(hero.usedHalfRapidTargets).toEqual({});
        expect(hero.activeStance).toBeNull();
        expect(hero.activeUpkeeps).toEqual([]);
        expect(hero.preparedAction).toBeNull();
        expect(hero.freeDefenseActive).toBe(false);
        expect(hero.dualWieldUsedThisTurn).toBe(false);
    });

    it('explicit AP/RP supplied at creation win over the defaults', () => {
        const engine = new CombatEngine('p6-1-explicit');
        engine.startEncounter([heroParticipant({
            unitTier: 'boss',
            ap: 6, maxAp: 6, rp: 8, maxRp: 8
        })]);
        const boss = engine.getState()!.participants.find(p => p.id === 'hero')!;
        expect(boss.ap).toBe(6);
        expect(boss.maxAp).toBe(6);
        expect(boss.rp).toBe(8);
        expect(boss.maxRp).toBe(8);
    });

    it('addParticipants initializes Lyrian state for late joiners', () => {
        const engine = new CombatEngine('p6-1-late');
        engine.startEncounter([heroParticipant()]);
        engine.addParticipants([{
            id: 'grunt-1', name: 'Grunt', initiativeBonus: 0,
            hp: 12, maxHp: 12, conditions: [], isEnemy: true,
            unitTier: 'grunt'
        }]);
        const grunt = engine.getState()!.participants.find(p => p.id === 'grunt-1')!;
        expect(grunt.ap).toBe(2);
        expect(grunt.maxAp).toBe(2);
        expect(grunt.rp).toBe(1);
        expect(grunt.maxRp).toBe(1);
        expect(grunt.speed).toBe(20);
    });
});

describe('CombatEngine — Lyrian turn/round lifecycle (P6.1)', () => {
    it('turn start regains AP and clears per-turn flags; round wrap clears per-round trackers', () => {
        const engine = new CombatEngine('p6-1-lifecycle');
        engine.startEncounter([
            heroParticipant(),
            {
                id: 'grunt-1', name: 'Grunt', initiativeBonus: 0, initiative: 19,
                hp: 12, maxHp: 12, conditions: [], isEnemy: true,
                unitTier: 'grunt'
            }
        ]);
        const state = engine.getState()!;
        const hero = state.participants.find(p => p.id === 'hero')!;

        // Simulate a spent hero turn.
        hero.ap = 1;
        hero.freeDefenseActive = true;
        hero.dualWieldUsedThisTurn = true;
        hero.usedAbilitiesThisRound = ['Heavy Attack'];
        hero.usedHalfRapidTargets = { 'half-rapid-1': ['grunt-1'] };

        // hero -> grunt (round 1 still)
        engine.nextTurnWithConditions();
        expect(state.round).toBe(1);

        // grunt -> hero: round wraps, hero's turn begins.
        engine.nextTurnWithConditions();
        expect(state.round).toBe(2);

        // Canon: "At the start of combat and at the beginning of each Heroic
        // character's turn, they regain AP up to their max."
        expect(hero.ap).toBe(4);
        // Defend / Dual Wield windows closed at the start of the next turn.
        expect(hero.freeDefenseActive).toBe(false);
        expect(hero.dualWieldUsedThisTurn).toBe(false);
        // Per-round ability trackers reset with the round.
        expect(hero.usedAbilitiesThisRound).toEqual([]);
        expect(hero.usedHalfRapidTargets).toEqual({});
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// REPOSITORY — PERSISTENCE & HYDRATION
// ═══════════════════════════════════════════════════════════════════════════

describe('EncounterRepository — Lyrian persistence & hydration (P6.1)', () => {
    let db: ReturnType<typeof initDB>;
    let repo: EncounterRepository;

    beforeEach(() => {
        db = initDB(':memory:');
        migrate(db);
        repo = new EncounterRepository(db);

        const world: World = {
            id: 'world-1', name: 'Test World', seed: 'seed-1',
            width: 100, height: 100,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };
        new WorldRepository(db).create(world);
        const region: Region = {
            id: 'region-1', worldId: 'world-1', name: 'Test Region',
            type: 'wilderness', centerX: 0, centerY: 0, color: '#000',
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        };
        new RegionRepository(db).create(region);
    });

    afterEach(() => {
        db.close();
    });

    it('create -> findByRegionId round-trips every Lyrian field losslessly', () => {
        const token = { ...baseToken('grunt-1', 'Grunt'), ...KITCHEN_SINK_LYRIAN };
        repo.create({
            id: 'enc-lyrian',
            regionId: 'region-1',
            tokens: [token],
            round: 1,
            activeTokenId: 'grunt-1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });

        const retrieved = repo.findByRegionId('region-1');
        expect(retrieved).toHaveLength(1);
        expect(retrieved[0].tokens[0]).toEqual(token);
    });

    it('pre-Lyrian encounter round-trips unchanged (create path injects no defaults)', () => {
        const encounter: Encounter = {
            id: 'enc-legacy',
            regionId: 'region-1',
            tokens: [{ ...baseToken('t1', 'Hero'), movementSpeed: 30, size: 'medium' }],
            round: 1,
            activeTokenId: 't1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        };
        repo.create(encounter);
        expect(repo.findByRegionId('region-1')[0]).toEqual(encounter);
    });

    it('saveState -> loadState preserves the full Lyrian participant state', () => {
        repo.create({
            id: 'enc-save',
            regionId: 'region-1',
            tokens: [{ ...baseToken('grunt-1', 'Grunt'), ...KITCHEN_SINK_LYRIAN }],
            round: 1,
            activeTokenId: 'grunt-1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
        const saved = {
            ...baseToken('grunt-1', 'Grunt'),
            ...KITCHEN_SINK_LYRIAN,
            position: { x: 3, y: 4 },
            movementRemaining: 10
        };
        repo.saveState('enc-save', {
            participants: [saved],
            turnOrder: ['grunt-1'],
            currentTurnIndex: 0,
            round: 3
        });

        const loaded = repo.loadState('enc-save');
        expect(loaded.participants[0]).toEqual(saved);
    });

    it('loadState hydrates pre-Lyrian rows with tier-correct defaults', () => {
        repo.create({
            id: 'enc-hydrate',
            regionId: 'region-1',
            tokens: [
                { ...baseToken('g1', 'Grunt'), unitTier: 'grunt' },
                { ...baseToken('h1', 'Hero') }
            ],
            round: 1,
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });

        const loaded = repo.loadState('enc-hydrate');
        const grunt = loaded.participants.find((p: { id: string }) => p.id === 'g1');
        const hero = loaded.participants.find((p: { id: string }) => p.id === 'h1');

        // Grunt: "Non-heroic characters have a lower max, only 2 AP and 1 RP."
        expect(grunt.unitTier).toBe('grunt');
        expect(grunt.ap).toBe(2);
        expect(grunt.maxAp).toBe(2);
        expect(grunt.rp).toBe(1);
        expect(grunt.maxRp).toBe(1);

        // Untiered legacy rows default to the PC ceiling.
        expect(hero.unitTier).toBe('pc');
        expect(hero.ap).toBe(4);
        expect(hero.maxAp).toBe(4);
        expect(hero.maxRp).toBe(2); // 2 + Agility (no mainStats -> 0)

        // Static defaults.
        expect(grunt.tempHp).toBe(0);
        expect(grunt.speed).toBe(20);
        expect(grunt.isDowned).toBe(false);
        expect(grunt.isMortallyWounded).toBe(false);
        expect(grunt.downedCountThisCombat).toBe(0);
        expect(grunt.usedAbilitiesThisRound).toEqual([]);
        expect(grunt.usedHalfRapidTargets).toEqual({});
        expect(grunt.activeStance).toBeNull();
        expect(grunt.activeUpkeeps).toEqual([]);
        expect(grunt.preparedAction).toBeNull();
        expect(grunt.freeDefenseActive).toBe(false);
        expect(grunt.dualWieldUsedThisTurn).toBe(false);
        // P6.2 static defaults hydrate too.
        expect(grunt.armorInitPenalty).toBe(0);
        expect(grunt.isSurprised).toBe(false);
        expect(grunt.winsInitiativeTies).toBe(false);
        // P6.6 static default hydrates too.
        expect(grunt.draggingAllyId).toBeNull();
    });

    it('deprecated 5e fields (ac, hasLairActions) still round-trip and hydrate', () => {
        repo.create({
            id: 'enc-legacy-stats',
            regionId: 'region-1',
            tokens: [{
                ...baseToken('boss-1', 'Boss'),
                initiativeBonus: 3,
                hp: 40, maxHp: 40,
                ac: 17,
                attackDamage: '2d6+4',
                attackBonus: 7,
                hasLairActions: true
            }],
            round: 1,
            activeTokenId: 'boss-1',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });

        const loaded = repo.loadState('enc-legacy-stats');
        const boss = loaded.participants.find((p: { id: string }) => p.id === 'boss-1');
        expect(boss.ac).toBe(17);
        expect(boss.attackDamage).toBe('2d6+4');
        expect(boss.attackBonus).toBe(7);
        expect(loaded.hasLairActions).toBe(true);
        expect(loaded.turnOrder).toContain('LAIR');
        // Lyrian defaults hydrate alongside the legacy fields.
        expect(boss.maxAp).toBe(4);
    });

    // BUG-07 / H2-3: the token is the encounter's source of truth for HP +
    // downed flags. The desync was the CHARACTERS side dropping negative HP
    // (CharacterSchema.hp.min(0)); this locks the token side — a negative-HP
    // Downed participant round-trips through saveState/loadState with its HP
    // band and Downed / Mortally Wounded flags intact.
    it('negative-HP Downed token round-trips through saveState/loadState (BUG-07)', () => {
        const downed = {
            ...baseToken('hero', 'Hero'),
            hp: -14, maxHp: 30,
            unitTier: 'pc' as const,
            isDowned: true, isMortallyWounded: false, downedCountThisCombat: 1,
        };
        repo.create({
            id: 'enc-neghp-downed',
            regionId: 'region-1',
            tokens: [downed],
            round: 1,
            activeTokenId: 'hero',
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
        repo.saveState('enc-neghp-downed', {
            participants: [downed],
            turnOrder: ['hero'],
            currentTurnIndex: 0,
            round: 1
        });

        const loaded = repo.loadState('enc-neghp-downed');
        const hero = loaded.participants.find((p: { id: string }) => p.id === 'hero');
        expect(hero.hp).toBe(-14);
        expect(hero.isDowned).toBe(true);
        expect(hero.isMortallyWounded).toBe(false);
        expect(hero.downedCountThisCombat).toBe(1);
    });
});