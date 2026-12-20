/**
 * Lyrian Chronicles v0.13.3 — Downed / Mortal Wound / Injury Table /
 * Encounter Conclusion engine tests (P6.8).
 *
 * Canon (rulebook-0.13.3.md):
 * - "The damage taken is then subtracted from the defender's hit points.
 *   A character that drops to 0 HP or lower is Downed." (L644)
 * - "When a player is reduced to 0 HP they are placed into a downed state
 *   and they fall prone. Any attack against a downed character automatically
 *   hits (Sure Hit) and guard value is reduced to 0 (Full Pierce). Downed
 *   players may still use actions with the 'downed' keyword." (L706)
 * - "Downed players may receive an Injury at the end of combat." (L708)
 * - "If a character is reduced to negative their max hit points they are
 *   mortally wounded and can no longer take any actions. If they are still
 *   mortally wounded at the start of their turn, any effects they have active
 *   or applied automatically vanish. Mortally wounded characters die at the
 *   end of the encounter resolution phase unless the mortal wound is
 *   removed." (L710)
 * - "Enemy heroic creatures may also end up in the downed state when they are
 *   reduced to 0 HP, but grunts always instantly die if they are reduced to 0
 *   (unless they have an ability that states otherwise)." (L712)
 * - Downed Actions (L866-876): Crawl 2 AP, Grit 2 AP (heal 4), Play Dead
 *   4 AP, Throw Rock 2 AP (40ft, 2 damage, Sure Hit/Full Pierce).
 * - Encounter Conclusion (L906-942): five ordered steps — Encounter
 *   Conclusion actions, resolve deaths, resolve injuries (1d10 table),
 *   distribute loot, distribute EXP.
 * - Injury table (L940-941): "Roll a 1d10 to determine which injury is
 *   received" — 10 injuries in roll order, verbatim pinned below.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    evaluateDownedState,
    resolveDownedAction,
    rollLyrianInjury,
    resolveEncounterConclusion,
    LYRIAN_INJURY_TABLE,
    LYRIAN_DOWNED_ACTIONS,
    LYRIAN_CONCLUSION_ACTIONS,
    type LyrianInjuryTableEntry,
    type EncounterConclusionParticipantInput,
} from '../../../src/engine/combat/encounter-conclusion';
import {
    LYRIAN_INJURY_TYPES,
    type LyrianInjuryType,
    type LyrianUnitTier,
} from '../../../src/schema/character';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function participant(
    overrides: Partial<EncounterConclusionParticipantInput> & { id: string },
): EncounterConclusionParticipantInput {
    return {
        unitTier: 'pc' as LyrianUnitTier,
        hp: 10,
        maxHp: 20,
        ...overrides,
    };
}

/** Roller returning a fixed sequence of die faces (cycled). */
function sequenceRoller(...faces: number[]): (sides: number) => number {
    let index = 0;
    return () => faces[index++ % faces.length];
}

/** Roller returning a fixed face regardless of sides. */
function fixedRoller(face: number): (sides: number) => number {
    return () => face;
}

// ---------------------------------------------------------------------------
// evaluateDownedState — HP threshold transitions
// ---------------------------------------------------------------------------

describe('evaluateDownedState — HP threshold transitions', () => {
    it('grunt at 0 HP dies instantly (no downed state, no count)', () => {
        const r = evaluateDownedState({ unitTier: 'grunt', hp: 0, maxHp: 6 });
        expect(r.status).toBe('dead');
        expect(r.dead).toBe(true);
        expect(r.downed).toBe(false);
        expect(r.mortallyWounded).toBe(false);
        expect(r.downedCountThisCombat).toBe(0);
        expect(r.newlyDowned).toBe(false);
        expect(r.canTakeActions).toBe(false);
    });

    it('grunt deep below 0 HP is still dead (never mortally wounded)', () => {
        const r = evaluateDownedState({ unitTier: 'grunt', hp: -12, maxHp: 6 });
        expect(r.status).toBe('dead');
        expect(r.mortallyWounded).toBe(false);
    });

    it('PC at exactly 0 HP becomes Downed + Prone', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: 0, maxHp: 20 });
        expect(r.status).toBe('downed');
        expect(r.downed).toBe(true);
        expect(r.prone).toBe(true);
        expect(r.mortallyWounded).toBe(false);
        expect(r.canTakeActions).toBe(true);
    });

    it('downed state carries attacksAgainstDowned { sureHit, fullPierce }', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: -5, maxHp: 20 });
        expect(r.attacksAgainstDowned).toEqual({ sureHit: true, fullPierce: true });
    });

    it('PC in the downed band (0 >= hp > -maxHp) is Downed, not Mortally Wounded', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: -5, maxHp: 20 });
        expect(r.status).toBe('downed');
        expect(r.downed).toBe(true);
        expect(r.mortallyWounded).toBe(false);
    });

    it('PC at hp <= -maxHp becomes Mortally Wounded (no actions, effects vanish)', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: -20, maxHp: 20 });
        expect(r.status).toBe('mortally_wounded');
        expect(r.mortallyWounded).toBe(true);
        // Mortally wounded is a superset of downed (hp <= -maxHp <= 0).
        expect(r.downed).toBe(true);
        expect(r.prone).toBe(true);
        expect(r.canTakeActions).toBe(false);
        expect(r.activeEffectsVanishAtTurnStart).toBe(true);
    });

    it('PC past -maxHp is Mortally Wounded', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: -21, maxHp: 20 });
        expect(r.status).toBe('mortally_wounded');
    });

    it('heroic and boss tiers downed like PCs (only grunts insta-die)', () => {
        for (const tier of ['heroic', 'boss'] as LyrianUnitTier[]) {
            const downed = evaluateDownedState({ unitTier: tier, hp: 0, maxHp: 30 });
            expect(downed.status).toBe('downed');
            const mortal = evaluateDownedState({ unitTier: tier, hp: -30, maxHp: 30 });
            expect(mortal.status).toBe('mortally_wounded');
        }
    });

    it('first downing increments downedCountThisCombat and sets newlyDowned', () => {
        const r = evaluateDownedState({
            unitTier: 'pc',
            hp: -5,
            maxHp: 20,
            downedCountThisCombat: 0,
            alreadyDowned: false,
        });
        expect(r.newlyDowned).toBe(true);
        expect(r.downedCountThisCombat).toBe(1);
    });

    it('already-downed character taking more damage does NOT double-count', () => {
        const r = evaluateDownedState({
            unitTier: 'pc',
            hp: -8,
            maxHp: 20,
            downedCountThisCombat: 1,
            alreadyDowned: true,
        });
        expect(r.newlyDowned).toBe(false);
        expect(r.downedCountThisCombat).toBe(1);
        expect(r.status).toBe('downed');
    });

    it('overkill straight to Mortally Wounded still counts as one downing', () => {
        const r = evaluateDownedState({
            unitTier: 'pc',
            hp: -25,
            maxHp: 20,
            downedCountThisCombat: 0,
            alreadyDowned: false,
        });
        expect(r.status).toBe('mortally_wounded');
        expect(r.newlyDowned).toBe(true);
        expect(r.downedCountThisCombat).toBe(1);
    });

    it('hp > 0 is active with no downed flags', () => {
        const r = evaluateDownedState({
            unitTier: 'pc',
            hp: 7,
            maxHp: 20,
            downedCountThisCombat: 2,
            alreadyDowned: true,
        });
        expect(r.status).toBe('active');
        expect(r.downed).toBe(false);
        expect(r.prone).toBe(false);
        expect(r.dead).toBe(false);
        expect(r.attacksAgainstDowned).toBeNull();
        // The combat downed count persists (it is a per-combat record).
        expect(r.downedCountThisCombat).toBe(2);
    });

    it('produces a human-readable breakdown', () => {
        const r = evaluateDownedState({ unitTier: 'pc', hp: 0, maxHp: 20 });
        expect(r.breakdown.length).toBeGreaterThan(0);
        expect(r.breakdown.join(' ')).toMatch(/downed/i);
    });
});

// ---------------------------------------------------------------------------
// resolveDownedAction — Downed Actions (rulebook L866-876)
// ---------------------------------------------------------------------------

describe('resolveDownedAction — Downed Actions', () => {
    it('pins the canon AP costs', () => {
        expect(LYRIAN_DOWNED_ACTIONS.crawl.apCost).toBe(2);
        expect(LYRIAN_DOWNED_ACTIONS.grit.apCost).toBe(2);
        expect(LYRIAN_DOWNED_ACTIONS.play_dead.apCost).toBe(4);
        expect(LYRIAN_DOWNED_ACTIONS.throw_rock.apCost).toBe(2);
    });

    it('crawl: 2 AP, moves up to 5ft while Prone', () => {
        const r = resolveDownedAction({
            action: 'crawl',
            downed: true,
            ap: 4,
        });
        expect(r.resolved).toBe(true);
        expect(r.apCost).toBe(2);
        expect(r.effects.moveFt).toBe(5);
        expect(r.effects.remainsProne).toBe(true);
    });

    it('grit: 2 AP, heals 4 HP', () => {
        const r = resolveDownedAction({
            action: 'grit',
            downed: true,
            ap: 2,
            hp: -3,
            maxHp: 20,
        });
        expect(r.resolved).toBe(true);
        expect(r.apCost).toBe(2);
        expect(r.effects.healAmount).toBe(4);
        expect(r.effects.hpAfter).toBe(1);
    });

    it('grit heal caps at maxHp', () => {
        const r = resolveDownedAction({
            action: 'grit',
            downed: true,
            ap: 2,
            hp: 0,
            maxHp: 2,
        });
        expect(r.effects.healAmount).toBe(4);
        expect(r.effects.hpAfter).toBe(2);
    });

    it('play_dead: 4 AP, GM may ask a Deception or Cunning check', () => {
        const r = resolveDownedAction({
            action: 'play_dead',
            downed: true,
            ap: 4,
        });
        expect(r.resolved).toBe(true);
        expect(r.apCost).toBe(4);
        expect(r.effects.playingDead).toBe(true);
        expect(r.effects.gmCheck).toMatch(/Deception or Cunning/);
    });

    it('throw_rock: 2 AP, 2 damage at up to 40ft, Sure Hit + Full Pierce', () => {
        const r = resolveDownedAction({
            action: 'throw_rock',
            downed: true,
            ap: 2,
            targetDistanceFt: 30,
        });
        expect(r.resolved).toBe(true);
        expect(r.apCost).toBe(2);
        expect(r.effects.damage).toBe(2);
        expect(r.effects.rangeFt).toBe(40);
        expect(r.effects.sureHit).toBe(true);
        expect(r.effects.fullPierce).toBe(true);
    });

    it('throw_rock beyond 40ft is rejected', () => {
        const r = resolveDownedAction({
            action: 'throw_rock',
            downed: true,
            ap: 2,
            targetDistanceFt: 45,
        });
        expect(r.resolved).toBe(false);
        expect(r.reason).toMatch(/40ft/);
    });

    it('rejects every downed action when Mortally Wounded', () => {
        for (const action of ['crawl', 'grit', 'play_dead', 'throw_rock'] as const) {
            const r = resolveDownedAction({
                action,
                downed: true,
                mortallyWounded: true,
                ap: 8,
            });
            expect(r.resolved).toBe(false);
            expect(r.reason).toMatch(/mortally wounded/i);
        }
    });

    it('rejects on insufficient AP', () => {
        const crawl = resolveDownedAction({ action: 'crawl', downed: true, ap: 1 });
        expect(crawl.resolved).toBe(false);
        expect(crawl.reason).toMatch(/AP/);
        const playDead = resolveDownedAction({ action: 'play_dead', downed: true, ap: 3 });
        expect(playDead.resolved).toBe(false);
    });

    it('rejects when not in the downed state', () => {
        const r = resolveDownedAction({ action: 'grit', downed: false, ap: 4 });
        expect(r.resolved).toBe(false);
        expect(r.reason).toMatch(/downed/i);
    });

    it('rejects a dead actor', () => {
        const r = resolveDownedAction({ action: 'grit', downed: false, dead: true, ap: 4 });
        expect(r.resolved).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// rollLyrianInjury — 1d10 Injury Table (rulebook L940-941)
// ---------------------------------------------------------------------------

describe('rollLyrianInjury — 1d10 Injury Table', () => {
    it('has exactly 10 entries in LYRIAN_INJURY_TYPES roll order', () => {
        expect(LYRIAN_INJURY_TABLE).toHaveLength(10);
        LYRIAN_INJURY_TABLE.forEach((entry, index) => {
            expect(entry.roll).toBe(index + 1);
            expect(entry.type).toBe(LYRIAN_INJURY_TYPES[index]);
        });
    });

    it('reuses LYRIAN_INJURY_TYPES from the character schema', () => {
        const tableTypes = LYRIAN_INJURY_TABLE.map((e) => e.type);
        expect(tableTypes).toEqual([...LYRIAN_INJURY_TYPES]);
    });

    it('maps each roll 1-10 to its canonical injury', () => {
        const byRoll = new Map<number, LyrianInjuryTableEntry>(
            LYRIAN_INJURY_TABLE.map((e) => [e.roll, e]),
        );
        expect(byRoll.get(1)!.type).toBe('main_hand');
        expect(byRoll.get(2)!.type).toBe('muscle');
        expect(byRoll.get(3)!.type).toBe('spirit_circuit');
        expect(byRoll.get(4)!.type).toBe('off_hand');
        expect(byRoll.get(5)!.type).toBe('leg');
        expect(byRoll.get(6)!.type).toBe('head');
        expect(byRoll.get(7)!.type).toBe('wound');
        expect(byRoll.get(8)!.type).toBe('eye');
        expect(byRoll.get(9)!.type).toBe('laceration');
        expect(byRoll.get(10)!.type).toBe('foot');
    });

    it('carries the exact canonical name + effect per injury', () => {
        const expectInjury = (roll: number, type: LyrianInjuryType, name: string, effect: string) => {
            const entry = rollLyrianInjury(roll);
            expect(entry).toMatchObject({ roll, type, name, effect });
        };
        expectInjury(
            1,
            'main_hand',
            'Main Hand Injury',
            'Your main hand becomes broken. You immediately drop whatever you are holding in your main hand after taking an action with the object you are wielding.',
        );
        expectInjury(2, 'muscle', 'Muscle Injury', 'You have 2 less RP.');
        expectInjury(3, 'spirit_circuit', 'Spirit Circuit Injury', 'You do not regenerate mana from food.');
        expectInjury(
            4,
            'off_hand',
            'Off Hand Injury',
            'Your off hand becomes broken. You immediately drop whatever you are holding in your off hand after taking an action with the object you are wielding.',
        );
        expectInjury(5, 'leg', 'Leg Injury', 'Your movement speed is reduced by 10.');
        expectInjury(6, 'head', 'Head Injury', 'You receive 1 less AP on your turn.');
        expectInjury(
            7,
            'wound',
            'Wound Injury',
            'Everytime you take damage, you take an additional 1 damage and your Evasion rating is reduced by 2.',
        );
        expectInjury(
            8,
            'eye',
            'Eye Injury',
            'Reduces any sight-related checks by 10 and reduces your hit rate by 3.',
        );
        expectInjury(
            9,
            'laceration',
            'Laceration Injury',
            'If you use all of your available AP in a turn you immediately receive 1d6 true damage.',
        );
        expectInjury(10, 'foot', 'Foot Injury', 'Your movement speed is reduced by 5.');
    });

    it('throws on a roll outside 1-10', () => {
        expect(() => rollLyrianInjury(0)).toThrow();
        expect(() => rollLyrianInjury(11)).toThrow();
        expect(() => rollLyrianInjury(2.5)).toThrow();
        expect(() => rollLyrianInjury(NaN)).toThrow();
    });
});

// Verbatim canon pin against the local wiki export (self-skips on CI, which
// only checks out the repo — mirrors tests/scripts/generate-lyrian-runtime-catalog.test.ts).
const WIKI_EXTRACTED_DIR =
    process.env.LYRIAN_WIKI_EXTRACTED_DIR ??
    process.env.LYRIAN_WIKI_DIR ??
    '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/extracted';
const RULEBOOK_PATH = join(WIKI_EXTRACTED_DIR, 'rulebook-0.13.3.md');
const wikiAvailable = existsSync(RULEBOOK_PATH);
const wikiDescribe = wikiAvailable ? describe : describe.skip;

wikiDescribe('injury table verbatim canon (rulebook-0.13.3.md L940-941)', () => {
    it('pins every injury name + effect against the rulebook text', () => {
        const raw = readFileSync(RULEBOOK_PATH, 'utf8');
        const line = raw
            .split('\n')
            .find((l) => l.includes('Main Hand Injury:'))!;
        // The wiki export uses non-breaking spaces (\xa0) and doubled spaces;
        // normalize before the substring check (author spelling kept as-is).
        const normalized = line.replace(/\s+/g, ' ').trim();
        for (const entry of LYRIAN_INJURY_TABLE) {
            expect(normalized).toContain(`${entry.name}: ${entry.effect}`);
        }
    });

    it('pins the roll ORDER (table order matches rulebook order)', () => {
        const raw = readFileSync(RULEBOOK_PATH, 'utf8');
        const line = raw.split('\n').find((l) => l.includes('Main Hand Injury:'))!;
        const normalized = line.replace(/\s+/g, ' ').trim();
        let previousIndex = -1;
        for (const entry of LYRIAN_INJURY_TABLE) {
            const index = normalized.indexOf(entry.name);
            expect(index).toBeGreaterThan(previousIndex);
            previousIndex = index;
        }
    });

    it('pins the "Roll a 1d10" instruction', () => {
        const raw = readFileSync(RULEBOOK_PATH, 'utf8');
        expect(raw).toContain('Roll a 1d10 to determine which injury is received');
    });
});

// ---------------------------------------------------------------------------
// resolveEncounterConclusion — 5-step Encounter Conclusion Phase
// ---------------------------------------------------------------------------

describe('LYRIAN_CONCLUSION_ACTIONS — canon action set', () => {
    it('pins the five Encounter Conclusion actions and their canon parameters', () => {
        expect(Object.keys(LYRIAN_CONCLUSION_ACTIONS).sort()).toEqual([
            'draw_mana',
            'gather_parts',
            'scavenge',
            'second_wind',
            'treat_conditions',
        ]);
        // "Average DC is 15 for grunts, 20 for heroics and 25 for bosses" (L892).
        expect(LYRIAN_CONCLUSION_ACTIONS.gather_parts.dcByTargetTier).toEqual({
            grunt: 15,
            heroic: 20,
            boss: 25,
        });
        // "Second Wind: You Heal yourself for 4d4." (L896).
        expect(LYRIAN_CONCLUSION_ACTIONS.second_wind.dice).toEqual({ count: 4, sides: 4 });
        expect(LYRIAN_CONCLUSION_ACTIONS.second_wind.canonText).toContain(
            'You Heal yourself for 4d4',
        );
        // "Draw Mana: You regain 1 mana." (L890).
        expect(LYRIAN_CONCLUSION_ACTIONS.draw_mana.canonText).toContain(
            'You regain 1 mana',
        );
        // "You may use a Medical Kit or Surgery Kit..." (L898).
        expect(LYRIAN_CONCLUSION_ACTIONS.treat_conditions.kits).toEqual([
            'medical_kit',
            'surgery_kit',
        ]);
    });
});

describe('resolveEncounterConclusion — step 1: Encounter Conclusion actions', () => {
    it('draw_mana regains 1 mana, capped at maxMana', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: 10,
                    maxHp: 20,
                    mana: 3,
                    maxMana: 6,
                    conclusionAction: { action: 'draw_mana' },
                }),
            ],
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.resolved).toBe(true);
        expect(action.effects.manaRegained).toBe(1);
        expect(action.effects.manaAfter).toBe(4);
    });

    it('draw_mana at max mana regains 0', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: 10,
                    maxHp: 20,
                    mana: 6,
                    maxMana: 6,
                    conclusionAction: { action: 'draw_mana' },
                }),
            ],
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.effects.manaRegained).toBe(0);
        expect(action.effects.manaAfter).toBe(6);
    });

    it('hasEscapedMap: no Encounter Conclusion actions after escaping (RB L576)', () => {
        // "After escaping a battle, you cannot take encounter conclusion
        // actions." (AUDIT-FIX-2 lore audit #10)
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: 10,
                    maxHp: 20,
                    mana: 3,
                    maxMana: 6,
                    hasEscapedMap: true,
                    conclusionAction: { action: 'draw_mana' },
                }),
            ],
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.resolved).toBe(false);
        expect(action.reason).toMatch(/escap/i);
        // The step still reports the declared action, just rejected.
        expect(action.action).toBe('draw_mana');
    });

    it('gather_parts uses the canon DC by slain-monster tier (15/20/25)', () => {
        const run = (tier: 'grunt' | 'heroic' | 'boss', rollTotal: number) =>
            resolveEncounterConclusion({
                participants: [
                    participant({
                        id: 'aria',
                        conclusionAction: {
                            action: 'gather_parts',
                            gatherTargetTier: tier,
                            gatherRollTotal: rollTotal,
                        },
                    }),
                ],
            }).participants[0].conclusionAction!;

        const gruntFail = run('grunt', 12);
        expect(gruntFail.effects.gatherDc).toBe(15);
        expect(gruntFail.effects.gatherSuccess).toBe(false);
        expect(gruntFail.effects.gatherYieldPercent).toBe(80);

        const gruntSuccess = run('grunt', 15);
        expect(gruntSuccess.effects.gatherSuccess).toBe(true);
        expect(gruntSuccess.effects.gatherYieldPercent).toBe(100);

        expect(run('heroic', 20).effects.gatherDc).toBe(20);
        expect(run('heroic', 19).effects.gatherSuccess).toBe(false);
        expect(run('boss', 25).effects.gatherDc).toBe(25);
    });

    it('gather_parts requires a target tier + survival roll total', () => {
        const noTier = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    conclusionAction: { action: 'gather_parts', gatherRollTotal: 15 },
                }),
            ],
        }).participants[0].conclusionAction!;
        expect(noTier.resolved).toBe(false);
        expect(noTier.reason).toMatch(/tier/);

        const noRoll = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    conclusionAction: { action: 'gather_parts', gatherTargetTier: 'grunt' },
                }),
            ],
        }).participants[0].conclusionAction!;
        expect(noRoll.resolved).toBe(false);
    });

    it('scavenge automatically finds hidden loot (no roll)', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    conclusionAction: { action: 'scavenge' },
                }),
            ],
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.resolved).toBe(true);
        expect(action.effects.hiddenLootFound).toBe(true);
    });

    it('second_wind heals 4d4 (capped at maxHp), rolls via the injected roller', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -2,
                    maxHp: 20,
                    downed: true,
                    conclusionAction: { action: 'second_wind' },
                }),
            ],
            rollDie: fixedRoller(3),
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.resolved).toBe(true);
        expect(action.effects.secondWindDice).toEqual([3, 3, 3, 3]);
        expect(action.effects.secondWindHeal).toBe(12);
        expect(action.effects.hpAfter).toBe(10);
    });

    it('treat_conditions requires a Medical/Surgery Kit', () => {
        const noKit = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    conclusionAction: { action: 'treat_conditions' },
                }),
            ],
        }).participants[0].conclusionAction!;
        expect(noKit.resolved).toBe(false);
        expect(noKit.reason).toMatch(/kit/i);

        const withKit = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    conclusionAction: {
                        action: 'treat_conditions',
                        treatKit: 'medical_kit',
                        treatEffectRemoved: 'Common Poison',
                    },
                }),
            ],
        }).participants[0].conclusionAction!;
        expect(withKit.resolved).toBe(true);
        expect(withKit.effects.treatKit).toBe('medical_kit');
        expect(withKit.effects.treatEffectRemoved).toBe('Common Poison');
    });

    it('only PCs may take a conclusion action', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'enrin',
                    unitTier: 'heroic',
                    conclusionAction: { action: 'scavenge' },
                }),
            ],
        });
        const action = r.participants[0].conclusionAction!;
        expect(action.eligible).toBe(false);
        expect(action.resolved).toBe(false);
        expect(action.reason).toMatch(/player/i);
    });

    it('a PC taking no action yields conclusionAction: null', () => {
        const r = resolveEncounterConclusion({
            participants: [participant({ id: 'aria' })],
        });
        expect(r.participants[0].conclusionAction).toBeNull();
    });
});

describe('resolveEncounterConclusion — step 2: resolve deaths', () => {
    it('Mortally Wounded characters die during the phase', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({ id: 'aria', hp: -25, maxHp: 20, downedCountThisCombat: 1 }),
            ],
        });
        const death = r.participants[0].death;
        expect(death.died).toBe(true);
        expect(death.stabilized).toBe(false);
        expect(death.reason).toMatch(/mortal wound/i);
    });

    it('non-MW downed characters stabilize at 1 HP and lose the downed state', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -5,
                    maxHp: 20,
                    downedCountThisCombat: 1,
                }),
            ],
        });
        const death = r.participants[0].death;
        expect(death.died).toBe(false);
        expect(death.stabilized).toBe(true);
        expect(death.hpAfter).toBe(1);
        expect(death.downedRemoved).toBe(true);
    });

    it('a grunt reduced to 0 in combat is already dead (not stabilized)', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({ id: 'goblin', unitTier: 'grunt', hp: -3, maxHp: 6 }),
            ],
        });
        const death = r.participants[0].death;
        expect(death.alreadyDead).toBe(true);
        expect(death.died).toBe(false);
        expect(death.stabilized).toBe(false);
    });

    it('a healthy character is untouched', () => {
        const r = resolveEncounterConclusion({
            participants: [participant({ id: 'aria', hp: 10, maxHp: 20 })],
        });
        const death = r.participants[0].death;
        expect(death.died).toBe(false);
        expect(death.stabilized).toBe(false);
        expect(death.hpAfter).toBe(10);
    });
});

describe('resolveEncounterConclusion — step 3: resolve injuries', () => {
    it('a character downed once rolls the 1d10 table once', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -5,
                    maxHp: 20,
                    downedCountThisCombat: 1,
                }),
            ],
            rollDie: fixedRoller(7),
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.eligible).toBe(true);
        expect(injuries.rolled).toBe(true);
        expect(injuries.roll).toBe(7);
        expect(injuries.injuries).toHaveLength(1);
        expect(injuries.injuries[0]).toMatchObject({
            type: 'wound',
            name: 'Wound Injury',
            source: 'downed',
            severity: 1,
        });
    });

    it('downed 3x still rolls ONCE (max 1 injury from downing), severity = 3', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -5,
                    maxHp: 20,
                    downedCountThisCombat: 3,
                }),
            ],
            rollDie: fixedRoller(2),
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.rolled).toBe(true);
        expect(injuries.injuries.filter((i) => i.source === 'downed')).toHaveLength(1);
        expect(injuries.injuries[0]).toMatchObject({ type: 'muscle', severity: 3 });
    });

    it('a character healed above 0 but downed during combat is still eligible', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: 10,
                    maxHp: 20,
                    downedCountThisCombat: 2,
                }),
            ],
            rollDie: fixedRoller(10),
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.eligible).toBe(true);
        expect(injuries.injuries[0]).toMatchObject({ type: 'foot', severity: 2 });
    });

    it('effect-inflicted injuries stack on the downed roll', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -5,
                    maxHp: 20,
                    downedCountThisCombat: 1,
                    effectInjuries: ['spirit_circuit'],
                }),
            ],
            rollDie: fixedRoller(6),
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.injuries).toHaveLength(2);
        expect(injuries.injuries).toContainEqual(
            expect.objectContaining({ type: 'head', source: 'downed' }),
        );
        expect(injuries.injuries).toContainEqual(
            expect.objectContaining({ type: 'spirit_circuit', source: 'effect' }),
        );
    });

    it('effect-only injuries (never downed) resolve without a roll', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: 10,
                    maxHp: 20,
                    downedCountThisCombat: 0,
                    effectInjuries: ['laceration'],
                }),
            ],
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.rolled).toBe(false);
        expect(injuries.injuries).toHaveLength(1);
        expect(injuries.injuries[0]).toMatchObject({
            type: 'laceration',
            source: 'effect',
        });
    });

    it('a never-downed character with no effect injuries is not eligible', () => {
        const r = resolveEncounterConclusion({
            participants: [participant({ id: 'aria', hp: 10, maxHp: 20 })],
        });
        const injuries = r.participants[0].injuries;
        expect(injuries.eligible).toBe(false);
        expect(injuries.injuries).toHaveLength(0);
    });
});

describe('resolveEncounterConclusion — steps 4-5: distribute loot & EXP', () => {
    it('echoes per-participant loot (Clim + items) and EXP shares', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    lootShare: { clim: 120, items: ['iron_sword'] },
                    expShare: 250,
                }),
                participant({ id: 'enrin', lootShare: { clim: 80 }, expShare: 250 }),
            ],
        });
        expect(r.participants[0].loot).toEqual({ clim: 120, items: ['iron_sword'] });
        expect(r.participants[0].exp).toBe(250);
        expect(r.participants[1].loot).toEqual({ clim: 80, items: [] });
        expect(r.participants[1].exp).toBe(250);
    });

    it('participants with no share get nothing', () => {
        const r = resolveEncounterConclusion({
            participants: [participant({ id: 'aria' })],
        });
        expect(r.participants[0].loot).toEqual({ clim: 0, items: [] });
        expect(r.participants[0].exp).toBe(0);
    });
});

describe('resolveEncounterConclusion — phase ordering & determinism', () => {
    it('runs the five steps in canon order in the breakdown', () => {
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -5,
                    maxHp: 20,
                    downedCountThisCombat: 1,
                    conclusionAction: { action: 'scavenge' },
                    lootShare: { clim: 50 },
                    expShare: 100,
                }),
            ],
            rollDie: fixedRoller(4),
        });
        const text = r.breakdown.join('\n');
        const step1 = text.search(/step 1/i);
        const step2 = text.search(/step 2/i);
        const step3 = text.search(/step 3/i);
        const step4 = text.search(/step 4/i);
        const step5 = text.search(/step 5/i);
        expect(step1).toBeGreaterThanOrEqual(0);
        expect(step2).toBeGreaterThan(step1);
        expect(step3).toBeGreaterThan(step2);
        expect(step4).toBeGreaterThan(step3);
        expect(step5).toBeGreaterThan(step4);
    });

    it('second_wind (step 1) resolves before death/stabilization (step 2)', () => {
        // A downed PC uses Second Wind and is healed above 0 HP — step 2 must
        // see the post-heal HP and NOT stabilize them again.
        const r = resolveEncounterConclusion({
            participants: [
                participant({
                    id: 'aria',
                    hp: -2,
                    maxHp: 20,
                    downedCountThisCombat: 1,
                    conclusionAction: { action: 'second_wind' },
                }),
            ],
            rollDie: sequenceRoller(4, 4, 4, 4),
        });
        const p = r.participants[0];
        expect(p.conclusionAction!.effects.hpAfter).toBe(14);
        // HP is now 14 > 0, so no stabilization; hpAfter stays 14.
        expect(p.death.stabilized).toBe(false);
        expect(p.death.hpAfter).toBe(14);
    });

    it('is deterministic for the same seed', () => {
        const build = () =>
            resolveEncounterConclusion({
                participants: [
                    participant({
                        id: 'aria',
                        hp: -5,
                        maxHp: 20,
                        downedCountThisCombat: 1,
                        conclusionAction: { action: 'second_wind' },
                    }),
                ],
                seed: 'p6-8-fort-caen',
            });
        const a = build();
        const b = build();
        expect(a.participants[0].conclusionAction!.effects.secondWindDice).toEqual(
            b.participants[0].conclusionAction!.effects.secondWindDice,
        );
        expect(a.participants[0].injuries.injuries).toEqual(
            b.participants[0].injuries.injuries,
        );
    });

    it('resolves a full mixed party through all five steps', () => {
        const r = resolveEncounterConclusion({
            participants: [
                // PC: downed once, uses Second Wind, takes loot + EXP.
                participant({
                    id: 'aria',
                    hp: -3,
                    maxHp: 20,
                    mana: 2,
                    maxMana: 6,
                    downedCountThisCombat: 1,
                    conclusionAction: { action: 'draw_mana' },
                    lootShare: { clim: 100, items: ['potion'] },
                    expShare: 300,
                }),
                // PC: mortally wounded -> dies; downed 2x -> injury severity 2.
                participant({
                    id: 'enrin',
                    hp: -25,
                    maxHp: 20,
                    downedCountThisCombat: 2,
                    effectInjuries: ['eye'],
                    expShare: 300,
                }),
                // Grunt: dead in combat.
                participant({ id: 'goblin', unitTier: 'grunt', hp: -2, maxHp: 6 }),
            ],
            rollDie: fixedRoller(5),
        });

        const aria = r.participants[0];
        expect(aria.conclusionAction!.effects.manaAfter).toBe(3);
        expect(aria.death.stabilized).toBe(true);
        expect(aria.death.hpAfter).toBe(1);
        expect(aria.injuries.injuries[0]).toMatchObject({ type: 'leg', severity: 1 });
        expect(aria.loot).toEqual({ clim: 100, items: ['potion'] });
        expect(aria.exp).toBe(300);

        const enrin = r.participants[1];
        expect(enrin.death.died).toBe(true);
        // Downed injury (severity 2) + the effect-inflicted Eye Injury stack.
        expect(enrin.injuries.injuries).toHaveLength(2);
        expect(enrin.injuries.injuries).toContainEqual(
            expect.objectContaining({ type: 'leg', source: 'downed', severity: 2 }),
        );
        expect(enrin.injuries.injuries).toContainEqual(
            expect.objectContaining({ type: 'eye', source: 'effect' }),
        );

        const goblin = r.participants[2];
        expect(goblin.death.alreadyDead).toBe(true);
        expect(goblin.injuries.eligible).toBe(false);
    });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — Second Wind 4d4 + injury 1d10 ride the
// injected [0,1) roller. Precedence: rollDie > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  const downedSecondWind = () =>
    participant({
      id: 'aria',
      hp: -2,
      maxHp: 20,
      downed: true,
      downedCountThisCombat: 1,
      conclusionAction: { action: 'second_wind' },
    });

  it('Second Wind + injury dice replay deterministically from the same raw roller seed', () => {
    const build = () =>
      resolveEncounterConclusion({
        participants: [downedSecondWind()],
        random: seedrandom('conclusion-rng'),
      });
    const a = build();
    const b = build();
    expect(a.participants[0].conclusionAction!.effects.secondWindDice).toEqual(
      b.participants[0].conclusionAction!.effects.secondWindDice,
    );
    expect(a.participants[0].injuries.roll).toBe(b.participants[0].injuries.roll);
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    const r = resolveEncounterConclusion({
      participants: [downedSecondWind()],
      random: () => 0.5,
    });
    // Second Wind 4d4: floor(0.5 * 4) + 1 = 3 per die; injury 1d10: floor(0.5 * 10) + 1 = 6.
    const action = r.participants[0].conclusionAction!;
    expect(action.effects.secondWindDice).toEqual([3, 3, 3, 3]);
    expect(action.effects.secondWindHeal).toBe(12);
    expect(r.participants[0].injuries.roll).toBe(6);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
