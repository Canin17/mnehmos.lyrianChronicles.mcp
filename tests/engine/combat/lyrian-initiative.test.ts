/**
 * P6.2 — Lyrian Chronicles v0.13.3 initiative, Surprise, First Shot, and the
 * Encounter Start phase.
 *
 * Canon (rulebook-0.13.3.md):
 *   §Initiative (466-474): "At the start of the battle, before anything else
 *   is done, every participant rolls a 1d4 and adds their initiative bonus to
 *   it. Everyone's initiative is then ranked from high to low." Tie-breaks:
 *   "If a grunt, heroic enemy and a player character have the same initiative,
 *   the player character gets to act first. If multiple player characters or
 *   enemy bosses have the same initiative, they may decide amongst themselves
 *   who acts first." (PC and boss share the top rank — stable input order
 *   preserves that decision, the P5.3 precedent.) "Initiative cannot go below
 *   0."
 *   §Surprise (476-482): non-surprised "gain a +1 to their initiative";
 *   surprised "is considered to have 0 RP until they take their first turn in
 *   the battle or are attacked once"; the trigger "gets placed at the top of
 *   the initiative order".
 *   §First Shot (484-486): "there is no surprise round if a person makes a
 *   move, but that character does automatically get placed at the top of the
 *   initiative order."
 *   §Encounter Start Abilities (488-490): "After the initiative order has been
 *   determined characters may use Encounter Start abilities. Each character
 *   can only use one Encounter Start ability ... If multiple characters have
 *   Encounter Start abilities that conflict with each other, the character
 *   with the highest initiative goes first."
 *   §Encounter Start actions (900-904): "Delay: You may lower your initiative
 *   to any number between 0 and your initiative." / "Unsheathe: You may draw
 *   up to two weapons, shields and/or other items."
 *   Derived Statistics: "Initiative: Your initiative is equal to your
 *   Agility." Armor reduces it (Light 1 / Medium 2 / Heavy 3 / Greatshield 1).
 *
 * Fort Caen (docs/fort-caen/fort-caen-bootstrap.json):
 *   - Hooge Farker's "Fooker's Alacrity": "Hooge moves first if he ties in
 *     initiative." -> winsInitiativeTies.
 *   - "Stratagem: Lightning": "All allied units (including yourself) gain +1
 *     to Initiative and may immediately move up to their Speed." (catalog
 *     keyword 'encounter-start').
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { initDB } from '../../../src/storage/db';
import { migrate } from '../../../src/storage/migrations';
import { EncounterRepository } from '../../../src/storage/repos/encounter.repo';
import { WorldRepository } from '../../../src/storage/repos/world.repo';
import { RegionRepository } from '../../../src/storage/repos/region.repo';
import type { World } from '../../../src/schema/world';
import type { Region } from '../../../src/schema/region';
import type { LyrianMainStats } from '../../../src/schema/character';
import { CombatEngine, type CombatParticipant } from '../../../src/engine/combat/engine';
import {
    LYRIAN_SURPRISE_INITIATIVE_BONUS,
    lyrianInitiativeBonus,
    detectLyrianRuleset,
    detectPersistedLyrianRuleset,
} from '../../../src/engine/combat/lyrian-initiative';
import { findLyrianAbility, findLyrianKeyword } from '../../../src/content/lyrian-catalog';
import { FIXED_TIMESTAMP } from '../../fixtures';

const PC_STATS: LyrianMainStats = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS: LyrianMainStats = { power: 3, focus: 2, agility: 3, toughness: 2 };

function lyrianParticipant(
    id: string,
    name: string,
    overrides: Partial<CombatParticipant> = {}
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
        ...overrides
    };
}

function legacyParticipant(id: string, name: string, overrides: Partial<CombatParticipant> = {}): CombatParticipant {
    return {
        id,
        name,
        initiativeBonus: 2,
        hp: 20,
        maxHp: 20,
        conditions: [],
        ...overrides
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 1d4 INITIATIVE
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian 1d4 initiative (P6.2)', () => {
    it('rolls 1d4 + initiative bonus (Agility - armorInitPenalty)', () => {
        const engine = new CombatEngine('p6-2-d4');
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', {
                mainStats: { power: 5, focus: 4, agility: 6, toughness: 3 }
            }),
            lyrianParticipant('grunt-1', 'Grunt', {
                unitTier: 'grunt', mainStats: GRUNT_STATS, armorInitPenalty: 2
            }),
            lyrianParticipant('pc-2', 'Heroine', {
                mainStats: { power: 5, focus: 4, agility: 1, toughness: 3 }, armorInitPenalty: 3
            }),
        ]);
        const state = engine.getState()!;
        expect(state.ruleset).toBe('lyrian');

        const initiativeOf = (id: string) => state.participants.find(p => p.id === id)!.initiative!;
        // bonus = max(0, Agility - armorInitPenalty): 6, 3-2=1, 1-3 -> 0.
        // The roll is 1d4, so each total sits in [bonus+1, bonus+4].
        expect(initiativeOf('pc-1')).toBeGreaterThanOrEqual(7);
        expect(initiativeOf('pc-1')).toBeLessThanOrEqual(10);
        expect(initiativeOf('grunt-1')).toBeGreaterThanOrEqual(2);
        expect(initiativeOf('grunt-1')).toBeLessThanOrEqual(5);
        expect(initiativeOf('pc-2')).toBeGreaterThanOrEqual(1);
        expect(initiativeOf('pc-2')).toBeLessThanOrEqual(4);
    });

    it('initiative bonus: derived from Agility, floored at 0 ("Initiative cannot go below 0")', () => {
        expect(lyrianInitiativeBonus({
            mainStats: { power: 5, focus: 4, agility: 6, toughness: 3 }
        })).toBe(6);
        expect(lyrianInitiativeBonus({
            mainStats: { power: 5, focus: 4, agility: 2, toughness: 3 }, armorInitPenalty: 2
        })).toBe(0);
        // Module statblocks and legacy callers carry the bonus directly.
        expect(lyrianInitiativeBonus({ initiativeBonus: 6 })).toBe(6);
        expect(lyrianInitiativeBonus({ initiativeBonus: -3 })).toBe(0);
    });

    it('starvation levels drop the initiative bonus (H2-20)', () => {
        expect(lyrianInitiativeBonus({
            mainStats: { power: 5, focus: 4, agility: 6, toughness: 3 }, starvationLevel: 2
        })).toBe(4); // Agility 6 - 2 starvation levels
        expect(lyrianInitiativeBonus({
            mainStats: { power: 5, focus: 4, agility: 1, toughness: 3 }, starvationLevel: 3
        })).toBe(0); // floored at 0 ("Initiative cannot go below 0")
    });

    it('is deterministic per seed and ranks high -> low', () => {
        const build = () => {
            const engine = new CombatEngine('p6-2-determinism');
            engine.startEncounter([
                lyrianParticipant('pc-1', 'Hero'),
                lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS }),
            ]);
            return engine.getState()!;
        };
        const a = build();
        const b = build();
        expect(a.turnOrder).toEqual(b.turnOrder);
        const initA = a.participants.map(p => p.initiative!);
        expect(initA).toEqual(b.participants.map(p => p.initiative!));
        expect(initA).toEqual([...initA].sort((x, y) => y - x));
    });

    it('auto-detects the ruleset from Lyrian participant fields; explicit modes override', () => {
        expect(detectLyrianRuleset([{ id: 'a' }, { id: 'b' }])).toBe('legacy');
        expect(detectLyrianRuleset([{ id: 'a' }, { id: 'b', unitTier: 'grunt' }])).toBe('lyrian');
        expect(detectLyrianRuleset([{ id: 'a', mainStats: PC_STATS }])).toBe('lyrian');

        // No Lyrian fields -> legacy (1d20, no Encounter Start phase).
        const legacyEngine = new CombatEngine('p6-2-legacy-auto');
        legacyEngine.startEncounter([legacyParticipant('hero', 'Hero')]);
        expect(legacyEngine.getState()!.ruleset).toBe('legacy');
        expect(legacyEngine.getState()!.phase).toBeUndefined();

        // Explicit Lyrian mode on plain 5e participants: 1d4 + bonus, phase opens.
        const lyrianEngine = new CombatEngine('p6-2-lyrian-explicit');
        lyrianEngine.startEncounter([legacyParticipant('hero', 'Hero', { initiativeBonus: 5 })], { ruleset: 'lyrian' });
        const lyrianState = lyrianEngine.getState()!;
        expect(lyrianState.ruleset).toBe('lyrian');
        expect(lyrianState.phase).toBe('encounter_start');
        expect(lyrianState.participants[0].initiative!).toBeGreaterThanOrEqual(6); // 1d4 min 1 + 5
        expect(lyrianState.participants[0].initiative!).toBeLessThanOrEqual(9); // 1d4 max 4 + 5

        // Explicit legacy mode on Lyrian participants.
        const forcedLegacy = new CombatEngine('p6-2-legacy-forced');
        forcedLegacy.startEncounter([lyrianParticipant('pc-1', 'Hero')], { ruleset: 'legacy' });
        expect(forcedLegacy.getState()!.ruleset).toBe('legacy');
    });

    it('detectPersistedLyrianRuleset ignores the materialized P6.1 defaults', () => {
        // A row persisted from a legacy-created encounter carries the
        // lyrianParticipantDefaults stamps (unitTier 'pc', AP/RP, trackers).
        expect(detectPersistedLyrianRuleset([
            { id: 'pc', unitTier: 'pc', ap: 4, maxAp: 4, rp: 6, maxRp: 6, armorInitPenalty: 0, isSurprised: false, winsInitiativeTies: false },
        ])).toBe('legacy');
        // Evidence beyond the defaults: mainStats, non-pc tier, engine flags.
        expect(detectPersistedLyrianRuleset([{ id: 'a', unitTier: 'pc', mainStats: PC_STATS }])).toBe('lyrian');
        expect(detectPersistedLyrianRuleset([{ id: 'a', unitTier: 'boss' }])).toBe('lyrian');
        expect(detectPersistedLyrianRuleset([{ id: 'a', unitTier: 'pc', isSurprised: true }])).toBe('lyrian');
        expect(detectPersistedLyrianRuleset([{ id: 'a', winsInitiativeTies: true }])).toBe('lyrian');
        expect(detectPersistedLyrianRuleset([{ id: 'a', armorInitPenalty: 2 }])).toBe('lyrian');
    });

    it('honors a pre-set initiative (GM/module override) and floors the total at 0', () => {
        const engine = new CombatEngine('p6-2-preset');
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 7 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', initiative: -3 }),
        ]);
        const state = engine.getState()!;
        expect(state.participants.find(p => p.id === 'pc-1')!.initiative).toBe(7);
        expect(state.participants.find(p => p.id === 'grunt-1')!.initiative).toBe(0);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// TIE-BREAKERS
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian initiative tie-breakers (P6.2)', () => {
    // Everyone pinned to the same initiative so only tie-breaks decide.
    function tiedEncounter(
        order: Array<{ id: string; tier: 'pc' | 'heroic' | 'boss' | 'grunt'; wins?: boolean }>,
        seed = 'p6-2-ties'
    ) {
        const engine = new CombatEngine(seed);
        engine.startEncounter(order.map(o => lyrianParticipant(o.id, o.id, {
            unitTier: o.tier,
            mainStats: o.tier === 'grunt' ? GRUNT_STATS : PC_STATS,
            winsInitiativeTies: o.wins,
            initiative: 7,
        })));
        return engine.getState()!;
    }

    it('PC acts first over heroic and grunt on equal initiative', () => {
        const state = tiedEncounter([
            { id: 'grunt-1', tier: 'grunt' },
            { id: 'heroic-1', tier: 'heroic' },
            { id: 'pc-1', tier: 'pc' },
        ]);
        expect(state.turnOrder).toEqual(['pc-1', 'heroic-1', 'grunt-1']);
    });

    it('PC and boss ties are decided amongst themselves (stable input order)', () => {
        // "If multiple player characters or enemy bosses have the same
        // initiative, they may decide amongst themselves who acts first."
        // The stable sort preserves the GM's input order within the top rank.
        const state = tiedEncounter([
            { id: 'boss-1', tier: 'boss' },
            { id: 'pc-1', tier: 'pc' },
        ]);
        expect(state.turnOrder).toEqual(['boss-1', 'pc-1']);
        const flipped = tiedEncounter([
            { id: 'pc-1', tier: 'pc' },
            { id: 'boss-1', tier: 'boss' },
        ], 'p6-2-ties-flip');
        expect(flipped.turnOrder).toEqual(['pc-1', 'boss-1']);
    });

    it("Fooker's Alacrity: the boss wins ties (Hooge Farker, Fort Caen)", () => {
        const state = tiedEncounter([
            { id: 'pc-1', tier: 'pc' },
            { id: 'hooge-1', tier: 'boss', wins: true },
        ]);
        expect(state.turnOrder).toEqual(['hooge-1', 'pc-1']);
    });

    it('canon data pins: Fooker\'s Alacrity + Stratagem: Lightning in the committed sources', () => {
        const bootstrap = JSON.parse(
            readFileSync(new URL('../../../docs/fort-caen/fort-caen-bootstrap.json', import.meta.url), 'utf8')
        );
        const hooge = bootstrap.bestiary.find((e: { id: string }) => e.id === 'hooge-farker-boss');
        const alacrity = hooge.abilities.find((a: { name: string }) => a.name === "Fooker's Alacrity");
        expect(alacrity.description).toMatch(/moves first if he ties in initiative/i);

        const stratagem = findLyrianAbility('Stratagem: Lightning')!;
        expect(stratagem.description).toMatch(/All allied units \(including yourself\) gain \+1 to Initiative/i);
        expect(stratagem.keywords).toContain('encounter-start');
        // The keyword RECORD lags the ability keyword lists (P1.6 sync gap),
        // so the engine validates against the ability's own keyword list.
        expect(findLyrianKeyword('encounter-start')).toBeUndefined();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SURPRISE
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian Surprise (P6.2)', () => {
    function surpriseEncounter(
        surprise?: { surprisedActorIds?: string[]; triggeredByActorId?: string },
        seed = 'p6-2-surprise'
    ) {
        const engine = new CombatEngine(seed);
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('pc-2', 'Heroine', { initiative: 8 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS, initiative: 7 }),
        ], surprise ? { surprise } : {});
        return engine;
    }

    it('non-surprised gain +1 initiative; the surprised do not', () => {
        const base = surpriseEncounter();
        const surprised = surpriseEncounter({ surprisedActorIds: ['grunt-1'] }, 'p6-2-surprise-2');
        const initiativeOf = (engine: CombatEngine, id: string) =>
            engine.getState()!.participants.find(p => p.id === id)!.initiative!;
        expect(initiativeOf(surprised, 'pc-1')).toBe(initiativeOf(base, 'pc-1') + LYRIAN_SURPRISE_INITIATIVE_BONUS);
        expect(initiativeOf(surprised, 'pc-2')).toBe(initiativeOf(base, 'pc-2') + LYRIAN_SURPRISE_INITIATIVE_BONUS);
        expect(initiativeOf(surprised, 'grunt-1')).toBe(initiativeOf(base, 'grunt-1'));
    });

    it('surprised characters start at 0 RP (maxRp preserved)', () => {
        const state = surpriseEncounter({ surprisedActorIds: ['pc-2'] }, 'p6-2-surprise-rp').getState()!;
        const pc2 = state.participants.find(p => p.id === 'pc-2')!;
        expect(pc2.rp).toBe(0);
        expect(pc2.maxRp).toBe(6); // 2 + Agility(4)
        expect(pc2.isSurprised).toBe(true);
        // The non-surprised keep full RP ("RP is only gained at the start of combat").
        expect(state.participants.find(p => p.id === 'pc-1')!.rp).toBe(6);
    });

    it('RP restores to maxRp when the initiative reaches the surprised unit (first turn)', () => {
        const engine = surpriseEncounter({ surprisedActorIds: ['pc-2'] }, 'p6-2-surprise-turn');
        // pc-1 acts; then pc-2's turn begins.
        engine.nextTurnWithConditions();
        const pc2 = engine.getState()!.participants.find(p => p.id === 'pc-2')!;
        expect(pc2.rp).toBe(6); // "0 RP until they take their first turn"
        expect(pc2.isSurprised).toBe(false);
    });

    it('RP restores to maxRp when the surprised unit is attacked once', () => {
        const engine = surpriseEncounter({ surprisedActorIds: ['pc-2'] }, 'p6-2-surprise-attack');
        // A miss still counts: "attacked once", not "attacked successfully".
        engine.executeAttack('pc-1', 'pc-2', 5, 15, 3);
        const pc2 = engine.getState()!.participants.find(p => p.id === 'pc-2')!;
        expect(pc2.rp).toBe(6);
        expect(pc2.isSurprised).toBe(false);
    });

    it('the combat trigger is placed at the top of the initiative order', () => {
        const state = surpriseEncounter(
            { surprisedActorIds: ['pc-2'], triggeredByActorId: 'grunt-1' },
            'p6-2-surprise-trigger'
        ).getState()!;
        expect(state.turnOrder[0]).toBe('grunt-1');
        // The trigger is not surprised, so it keeps its +1 (7 + 1).
        expect(state.participants.find(p => p.id === 'grunt-1')!.initiative).toBe(8);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// FIRST SHOT
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian First Shot (P6.2)', () => {
    it('places the acting character at the top with no surprise round (no +1, no 0 RP)', () => {
        const engine = new CombatEngine('p6-2-first-shot');
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('pc-2', 'Heroine', { initiative: 8 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS, initiative: 7 }),
        ], { firstShotActorId: 'grunt-1' });
        const state = engine.getState()!;
        expect(state.turnOrder[0]).toBe('grunt-1');
        // "In such a standoff, there is no surprise round if a person makes a move"
        expect(state.participants.find(p => p.id === 'pc-1')!.initiative).toBe(9);
        const grunt = state.participants.find(p => p.id === 'grunt-1')!;
        expect(grunt.rp).toBe(grunt.maxRp);
        expect(grunt.isSurprised).toBe(false);
    });

    it('First Shot and a surprise round are mutually exclusive', () => {
        const engine = new CombatEngine('p6-2-fs-exclusive');
        expect(() => engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', initiative: 7 }),
        ], { firstShotActorId: 'grunt-1', surprise: { surprisedActorIds: ['pc-1'] } }))
            .toThrow(/mutually exclusive/);
    });

    it('unknown First Shot actors throw', () => {
        const engine = new CombatEngine('p6-2-fs-unknown');
        expect(() => engine.startEncounter(
            [lyrianParticipant('pc-1', 'Hero', { initiative: 9 })],
            { firstShotActorId: 'ghost' }
        )).toThrow(/Unknown First Shot actor/);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// ENCOUNTER START PHASE
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian Encounter Start phase (P6.2)', () => {
    function startPhase(seed = 'p6-2-encounter-start') {
        const engine = new CombatEngine(seed);
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('pc-2', 'Heroine', { initiative: 8 }),
            lyrianParticipant('tactician-1', 'Hobgoblin Tactician', {
                unitTier: 'heroic',
                mainStats: { power: 4, focus: 4, agility: 4, toughness: 3 },
                initiative: 7
            }),
            lyrianParticipant('grunt-1', 'Goblin', { unitTier: 'grunt', mainStats: GRUNT_STATS, initiative: 6 }),
        ]);
        return engine;
    }

    it('Lyrian encounters open in the encounter_start phase; legacy records none', () => {
        expect(startPhase().getState()!.phase).toBe('encounter_start');
        const legacy = new CombatEngine('p6-2-legacy-phase');
        legacy.startEncounter([legacyParticipant('hero', 'Hero')]);
        expect(legacy.getState()!.phase).toBeUndefined();
    });

    it('Delay lowers the initiative slot and re-slots the turn order', () => {
        const engine = startPhase('p6-2-delay');
        const result = engine.useEncounterStartAction('pc-1', { type: 'delay', initiative: 2 });
        expect(result.ok).toBe(true);
        expect(result.initiative).toBe(2);
        expect(result.turnOrder).toEqual(['pc-2', 'tactician-1', 'grunt-1', 'pc-1']);
        expect(engine.getState()!.participants.find(p => p.id === 'pc-1')!.initiative).toBe(2);
        expect(result.breakdown.length).toBeGreaterThan(0);
    });

    it('Delay validates the canon window (0 .. own initiative)', () => {
        const engine = startPhase('p6-2-delay-validate');
        expect(engine.useEncounterStartAction('pc-1', { type: 'delay', initiative: 10 }).ok).toBe(false);
        expect(engine.useEncounterStartAction('pc-1', { type: 'delay', initiative: -1 }).ok).toBe(false);
        // "between 0 and your initiative" — 0 is allowed.
        expect(engine.useEncounterStartAction('pc-1', { type: 'delay', initiative: 0 }).ok).toBe(true);
    });

    it('Unsheathe readies up to two weapons, shields and/or other items', () => {
        const engine = startPhase('p6-2-unsheathe');
        const ok = engine.useEncounterStartAction('pc-1', { type: 'unsheathe', items: ['Longsword', 'Shield'] });
        expect(ok.ok).toBe(true);
        expect(engine.getEncounterStartOrder()).toEqual(['pc-1']);
        const three = engine.useEncounterStartAction('pc-2', { type: 'unsheathe', items: ['Sword', 'Dagger', 'Shield'] });
        expect(three.ok).toBe(false);
        expect(three.error).toMatch(/up to two/);
    });

    it('one Encounter Start action per character', () => {
        const engine = startPhase('p6-2-one-per-char');
        expect(engine.useEncounterStartAction('pc-1', { type: 'unsheathe' }).ok).toBe(true);
        const second = engine.useEncounterStartAction('pc-1', { type: 'unsheathe' });
        expect(second.ok).toBe(false);
        expect(second.error).toMatch(/only use one Encounter Start/i);
        // Other characters may still declare.
        expect(engine.useEncounterStartAction('pc-2', { type: 'delay', initiative: 0 }).ok).toBe(true);
    });

    it('Stratagem: Lightning — +1 initiative to allies and immediate movement (Fort Caen)', () => {
        const engine = startPhase('p6-2-stratagem');
        const state = engine.getState()!;
        // Simulate spent movement so the grant is observable.
        for (const p of state.participants) p.movementRemaining = 0;

        const result = engine.useEncounterStartAction('tactician-1', {
            type: 'ability',
            name: 'Stratagem: Lightning',
            initiativeDelta: 1,
            targetIds: ['tactician-1', 'grunt-1'],
            grantMovement: true
        });
        expect(result.ok).toBe(true);
        expect(state.participants.find(p => p.id === 'tactician-1')!.initiative).toBe(8);
        expect(state.participants.find(p => p.id === 'grunt-1')!.initiative).toBe(7);
        expect(state.participants.find(p => p.id === 'grunt-1')!.movementRemaining).toBe(20); // Lyrian speed
        // Re-slot: tactician (8, heroic) still ranks below pc-2 (8, pc).
        expect(result.turnOrder).toEqual(['pc-1', 'pc-2', 'tactician-1', 'grunt-1']);
    });

    it('ability keyword validation: catalog abilities need the encounter-start keyword', () => {
        const engine = startPhase('p6-2-ability-kw');
        // Aimed Shot is a catalog ability keyed ['lock-on'] — not an Encounter Start ability.
        const result = engine.useEncounterStartAction('pc-1', { type: 'ability', name: 'Aimed Shot' });
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/encounter-start/);
    });

    it("module abilities unknown to the catalog are caller-declared (Hooge's Warhorn)", () => {
        const engine = startPhase('p6-2-warhorn');
        const result = engine.useEncounterStartAction('tactician-1', { type: 'ability', name: "Hooge's Warhorn" });
        expect(result.ok).toBe(true);
        expect(engine.getEncounterStartOrder()).toEqual(['tactician-1']);
    });

    it('conflicting abilities resolve highest-initiative-first', () => {
        const engine = startPhase('p6-2-conflicts');
        engine.useEncounterStartAction('pc-2', { type: 'unsheathe' }); // initiative 8
        engine.useEncounterStartAction('pc-1', { type: 'unsheathe' }); // initiative 9
        // "the character with the highest initiative goes first"
        expect(engine.getEncounterStartOrder()).toEqual(['pc-1', 'pc-2']);
    });

    it('the phase ends into Round 1 and gates further declarations', () => {
        const engine = startPhase('p6-2-phase-end');
        const ended = engine.endEncounterStartPhase();
        expect(ended.ok).toBe(true);
        expect(engine.getState()!.phase).toBe('active');
        expect(engine.useEncounterStartAction('pc-1', { type: 'unsheathe' }).ok).toBe(false);
        expect(engine.endEncounterStartPhase().ok).toBe(false);
    });

    it('legacy encounters have no Encounter Start phase', () => {
        const legacy = new CombatEngine('p6-2-legacy-es');
        legacy.startEncounter([legacyParticipant('hero', 'Hero')]);
        const result = legacy.useEncounterStartAction('hero', { type: 'unsheathe' });
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/Lyrian-only/);
    });

    it('emits encounter_start events (durable inbox)', () => {
        const events: Array<{ type: string }> = [];
        const engine = new CombatEngine('p6-2-events', { publish: (_topic, payload) => { events.push(payload); } });
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', initiative: 8 }),
        ]);
        engine.useEncounterStartAction('pc-1', { type: 'unsheathe' });
        engine.endEncounterStartPhase();
        const types = events.map(e => e.type);
        expect(types).toContain('encounter_start_action_used');
        expect(types).toContain('encounter_start_phase_ended');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// LAIR ABSENCE
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian encounters get no LAIR slot (P6.2)', () => {
    it('hasLairActions is ignored in Lyrian mode', () => {
        const engine = new CombatEngine('p6-2-no-lair');
        engine.startEncounter([
            lyrianParticipant('boss-1', 'Boss Dragon', { unitTier: 'boss', initiative: 9, hasLairActions: true }),
            lyrianParticipant('pc-1', 'Hero', { initiative: 8 }),
        ]);
        const state = engine.getState()!;
        expect(state.turnOrder).not.toContain('LAIR');
        expect(state.hasLairActions).toBe(false);
        expect(state.lairOwnerId).toBeUndefined();
    });

    it('legacy encounters keep the initiative-20 LAIR slot', () => {
        const engine = new CombatEngine('p6-2-lair-legacy');
        engine.startEncounter([
            legacyParticipant('dragon', 'Dragon', { initiativeBonus: 5, hp: 200, maxHp: 200, hasLairActions: true }),
            legacyParticipant('hero', 'Hero', { initiativeBonus: 2, hp: 50, maxHp: 50 }),
        ]);
        expect(engine.getState()!.turnOrder).toContain('LAIR');
    });

    it('late joiners do not resurrect a LAIR slot', () => {
        const engine = new CombatEngine('p6-2-no-lair-join');
        engine.startEncounter([
            lyrianParticipant('boss-1', 'Boss Dragon', { unitTier: 'boss', initiative: 9, hasLairActions: true }),
        ]);
        engine.addParticipants([lyrianParticipant('pc-1', 'Hero')]);
        expect(engine.getState()!.turnOrder).not.toContain('LAIR');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// LATE JOINERS
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian late joiners (P6.2)', () => {
    it('addParticipants rolls 1d4 + bonus on the encounter ruleset', () => {
        const engine = new CombatEngine('p6-2-join');
        engine.startEncounter([lyrianParticipant('pc-1', 'Hero', { initiative: 9 })]);
        engine.addParticipants([
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', mainStats: GRUNT_STATS }),
        ]);
        const grunt = engine.getState()!.participants.find(p => p.id === 'grunt-1')!;
        expect(grunt.initiative!).toBeGreaterThanOrEqual(4); // 1d4 min 1 + bonus 3
        expect(grunt.initiative!).toBeLessThanOrEqual(7); // 1d4 max 4 + bonus 3
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// UNIT-OF-WORK
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian initiative survives snapshot/restore (unit-of-work)', () => {
    it('phase, initiative and declarations replay identically after restore', () => {
        const engine = new CombatEngine('p6-2-snapshot');
        engine.startEncounter([
            lyrianParticipant('pc-1', 'Hero', { initiative: 9 }),
            lyrianParticipant('grunt-1', 'Grunt', { unitTier: 'grunt', initiative: 8 }),
        ]);
        const snap = engine.snapshot();
        engine.useEncounterStartAction('pc-1', { type: 'delay', initiative: 1 });
        expect(engine.getState()!.participants.find(p => p.id === 'pc-1')!.initiative).toBe(1);
        engine.restore(snap);
        expect(engine.getState()!.participants.find(p => p.id === 'pc-1')!.initiative).toBe(9);
        expect(engine.getState()!.phase).toBe('encounter_start');
        expect(engine.getEncounterStartOrder()).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// REPOSITORY — TURN-ORDER REBUILD
// ═══════════════════════════════════════════════════════════════════════════

describe('EncounterRepository — Lyrian turn-order rebuild (P6.2)', () => {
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

    it('Lyrian rows rebuild with tier tie-breaks, no LAIR, ruleset recorded', () => {
        repo.create({
            id: 'enc-lyrian-order',
            regionId: 'region-1',
            tokens: [
                // Legacy id ordering would put alpha-grunt first; the Lyrian
                // comparator puts the PC first on the tie.
                { id: 'alpha-grunt', name: 'Grunt', initiativeBonus: 0, hp: 12, maxHp: 12, conditions: [], movementSpeed: 30, size: 'medium' as const, unitTier: 'grunt', initiative: 5 },
                { id: 'zebra-pc', name: 'Hero', initiativeBonus: 0, hp: 20, maxHp: 20, conditions: [], movementSpeed: 30, size: 'medium' as const, unitTier: 'pc', mainStats: PC_STATS, initiative: 5 },
            ],
            round: 1,
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
        const loaded = repo.loadState('enc-lyrian-order');
        expect(loaded.turnOrder).toEqual(['zebra-pc', 'alpha-grunt']);
        expect(loaded.ruleset).toBe('lyrian');
        expect(loaded.phase).toBe('active');
        expect(loaded.hasLairActions).toBe(false);
    });

    it('legacy rows keep the id tie-break and the LAIR slot', () => {
        repo.create({
            id: 'enc-legacy-order',
            regionId: 'region-1',
            tokens: [
                { id: 'zebra-boss', name: 'Boss', initiativeBonus: 3, hp: 40, maxHp: 40, conditions: [], movementSpeed: 30, size: 'medium' as const, hasLairActions: true, initiative: 5 },
                { id: 'alpha-hero', name: 'Hero', initiativeBonus: 2, hp: 20, maxHp: 20, conditions: [], movementSpeed: 30, size: 'medium' as const, initiative: 5 },
            ],
            round: 1,
            status: 'active',
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
        const loaded = repo.loadState('enc-legacy-order');
        // LAIR sits before every initiative <= 20 entry (existing convention).
        expect(loaded.turnOrder).toEqual(['LAIR', 'alpha-hero', 'zebra-boss']);
        expect(loaded.ruleset).toBe('legacy');
        expect(loaded.hasLairActions).toBe(true);
        expect(loaded.phase).toBeUndefined();
    });
});