/**
 * Lyrian Chronicles v0.13.3 — Ability Resolver tests (P7.3).
 *
 * resolveLyrianAbility(input) turns a validated ability use into engine
 * state, integrating P7.1 (ability-database), P7.2 (ability-validator),
 * P6.5 (lyrian-attack-resolver), P2.1 (damage) and P2.4 (rules-math):
 *
 * - validation & resource deduction: validateAbilityUse runs first (invalid
 *   uses deduct nothing); AP/RP/Mana deduction carries the Circuit first-use
 *   mana reduction and the Overcharge extra spend; cooldown tracking
 *   (usedAbilityFamilyKeys / usedHalfRapidTargets / usedSecretArt /
 *   usedMiracle / circuitReductionUsed) is recorded after a successful use
 * - Potency & 2d10 saves: resolveLyrianSave — potency = 11 + Focus (+
 *   potencyBonus, e.g. Dense Mana), the target rolls 2d10 + Toughness +
 *   saveBonus vs potency, meets-or-beats succeeds, margin + half/no-effect
 *   flags reported
 * - attack routing & AoE: attack-based abilities route through
 *   resolveLyrianAttack; Blanketing shares ONE accuracy/damage check across
 *   all targets, Scatter rolls separately per target; Artillery (cover from
 *   above the target) and Salvo (simultaneous rolls, shared reaction)
 * - Channeling: at most ONE enchanted channeling weapon benefit applies
 * - persistent effects: Upkeep cost registration, Concentration (max 1,
 *   freely replaced), Stance/Song/Transformation/Domain exclusivity slots
 *
 * Fixtures are pinned from the committed runtime catalog
 * (config/lyrian-v0.13.3-runtime.json); keyword texts are pinned via
 * findLyrianKeyword and the Potency/Save rulebook text via catalog lore.
 */

import {
    resolveLyrianAbility,
    resolveLyrianSave,
    detectAttackIntent,
    type LyrianAbilityResolution,
} from '../../../src/engine/magic/ability-resolver';
import {
    clearCustomAbilities,
    registerCustomAbility,
    getAbility,
} from '../../../src/engine/magic/ability-database';
import { findLyrianKeyword, getLyrianCatalog } from '../../../src/content/lyrian-catalog';
import seedrandom from 'seedrandom';
import type { LyrianAttackDefenderInput } from '../../../src/engine/combat/lyrian-attack-resolver';
import {
    aggregateConditionModifiers,
    type ActiveLyrianCondition,
} from '../../../src/engine/combat/lyrian-conditions';

// ---------------------------------------------------------------------------
// Fixtures pinned from config/lyrian-v0.13.3-runtime.json (v0.13.3 corpus)
// ---------------------------------------------------------------------------

const ACOLYTE_KA_INDEX_ID = '96265718-bb26-4b43-8b83-30dc06f3a8d8';

const CASTER = { power: 4, focus: 3 };

function defender(overrides: Partial<LyrianAttackDefenderInput> = {}): LyrianAttackDefenderInput {
    return {
        evasion: 12,
        dodgeEvasion: 25,
        guard: 3,
        blockGuard: 11,
        hp: 30,
        ...overrides,
    };
}

/** Injectable roller cycling a fixed sequence (last value repeats). */
function seqRoller(...values: number[]): () => number {
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)] ?? 1;
}

function codes(result: LyrianAbilityResolution): string[] {
    return result.errors.map((e) => e.code);
}

afterEach(() => {
    clearCustomAbilities();
});

// ---------------------------------------------------------------------------
// resolveLyrianSave — Potency & 2d10 saves
// ---------------------------------------------------------------------------

describe('resolveLyrianSave (Potency & 2d10 saves)', () => {
    it('computes potency as 11 + Focus + potencyBonus', () => {
        expect(resolveLyrianSave({ casterFocus: 3, targetToughness: 0 }).potency).toBe(14);
        expect(resolveLyrianSave({ casterFocus: 3, potencyBonus: 2, targetToughness: 0 }).potency).toBe(16);
    });

    it('rolls 2d10 + Toughness + saveBonus vs potency and reports the margin', () => {
        const result = resolveLyrianSave({
            casterFocus: 3,
            targetToughness: 4,
            saveBonus: 1,
            rollD10: seqRoller(5, 6),
        });
        expect(result.dice).toEqual([5, 6]);
        expect(result.diceTotal).toBe(11);
        expect(result.targetBonus).toBe(5);
        expect(result.saveTotal).toBe(16);
        expect(result.margin).toBe(2);
        expect(result.succeeded).toBe(true);
        // Succeeded save => the declared scaling applies (default: no effect).
        expect(result.effect).toBe('none');
    });

    it('a failed save reports a negative margin and the full effect', () => {
        const result = resolveLyrianSave({
            casterFocus: 3,
            targetToughness: 4,
            rollD10: seqRoller(2, 3),
        });
        expect(result.saveTotal).toBe(9);
        expect(result.margin).toBe(-5);
        expect(result.succeeded).toBe(false);
        expect(result.effect).toBe('full');
    });

    it('meets-or-beats potency: an exact tie succeeds', () => {
        const result = resolveLyrianSave({
            casterFocus: 3, // potency 14
            targetToughness: 3,
            rollD10: seqRoller(5, 6), // 11 + 3 = 14
        });
        expect(result.margin).toBe(0);
        expect(result.succeeded).toBe(true);
    });

    it('a succeeded save applies the declared effect scaling (none by default, half when declared)', () => {
        const base = { casterFocus: 3, targetToughness: 4, rollD10: seqRoller(5, 6) };
        expect(resolveLyrianSave(base).effect).toBe('none');
        expect(resolveLyrianSave({ ...base, effectOnSuccess: 'none' }).effect).toBe('none');
        expect(resolveLyrianSave({ ...base, effectOnSuccess: 'half' }).effect).toBe('half');
        // A failed save is always the full effect regardless of scaling.
        expect(resolveLyrianSave({ ...base, rollD10: seqRoller(1, 1), effectOnSuccess: 'half' }).effect).toBe('full');
    });

    it('is deterministic under a seed and varies with a different seed', () => {
        const a = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, seed: 'lyrian-p7-3' });
        const b = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, seed: 'lyrian-p7-3' });
        expect(a.dice).toEqual(b.dice);
        const c = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, seed: 'other-seed' });
        expect(c.dice.some((d) => a.dice.includes(d))).toBe(true);
    });

    it('accepts a raw [0,1) random roller (CombatRNG shape) and never Math.random', () => {
        const spy = vi.spyOn(Math, 'random');
        const a = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, random: seedrandom('lyrian-save-rng') });
        const b = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, random: seedrandom('lyrian-save-rng') });
        expect(a.dice).toEqual(b.dice);
        // Fixed roller: 0.5 -> each d10 face = floor(0.5*10)+1 = 6.
        const fixed = resolveLyrianSave({ casterFocus: 3, targetToughness: 2, random: () => 0.5 });
        expect(fixed.dice).toEqual([6, 6]);
        expect(fixed.diceTotal).toBe(12);
        expect(fixed.saveTotal).toBe(14); // 12 + Toughness 2
        expect(fixed.margin).toBe(0); // potency 14 — meets-or-beats
        expect(fixed.succeeded).toBe(true);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('prefers rollD10 over random, and random over seed', () => {
        const withBoth = resolveLyrianSave({
            casterFocus: 3,
            targetToughness: 0,
            rollD10: seqRoller(5, 6),
            random: () => 0.5,
        });
        expect(withBoth.dice).toEqual([5, 6]);
        const randomBeatsSeed = resolveLyrianSave({
            casterFocus: 3,
            targetToughness: 0,
            random: () => 0.5,
            seed: 'lyrian-ignored',
        });
        expect(randomBeatsSeed.dice).toEqual([6, 6]);
    });

    it('pins the canon Potency/Save texts (rulebook lore)', () => {
        const lore = getLyrianCatalog().lore.find(
            (entry) => /potency/i.test(entry.section) && /Abilities/i.test(entry.section),
        );
        expect(lore).toBeDefined();
        expect(lore!.body).toContain("11+The caster’s Focus");
        expect(lore!.body).toContain('2d10+Toughness');
        const derived = getLyrianCatalog().lore.find((entry) => /Derived Stats/i.test(entry.section));
        expect(derived!.body).toContain('Potency: Your potency is equal to 11 + Focus');
        expect(derived!.body).toContain('Save bonus: Is equal to your toughness');
    });
});

// ---------------------------------------------------------------------------
// Validation & resource deduction
// ---------------------------------------------------------------------------

describe('resolveLyrianAbility validation & resource deduction', () => {
    it('rejects an unknown ability without deducting anything', () => {
        const result = resolveLyrianAbility({ ability: 'Not An Ability', caster: CASTER });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('ABILITY_NOT_FOUND');
        expect(result.resources).toBeUndefined();
        expect(result.cooldown).toBeUndefined();
        expect(result.breakdown.length).toBeGreaterThan(0);
    });

    it('returns validator failures without deducting or recording state', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 1,
            mana: 1,
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('INSUFFICIENT_AP');
        expect(result.resources).toBeUndefined();
        expect(result.cooldown).toBeUndefined();
        expect(result.saves).toBeUndefined();
        expect(result.attacks).toBeUndefined();
    });

    it('deducts AP/RP/Mana at the effective costs and records the family cooldown', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 4,
            mana: 3,
        });
        expect(result.valid).toBe(true);
        expect(result.resources).toEqual({
            apSpent: 2,
            rpSpent: 0,
            manaSpent: 1,
            apRemaining: 2,
            rpRemaining: 0,
            manaRemaining: 2,
            overcharge: { ap: 0, mana: 0 },
            circuitReductionApplied: false,
        });
        expect(result.cooldown!.usedAbilityFamilyKeys).toContain('fireball');
    });

    it('shares the once-per-round cooldown across the upgrade family', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 4,
            mana: 1,
            usedAbilityFamilyKeysThisRound: ['Fireball'],
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('ONCE_PER_ROUND');
        expect(result.familyKey).toBe('fireball');
    });

    it('applies the Circuit first-use mana reduction once per combat', () => {
        const first = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 5,
        });
        expect(first.valid).toBe(true);
        // Arcane Blast mana cost 3 -> Circuit reduces the first use by 1.
        expect(first.resources!.manaSpent).toBe(2);
        expect(first.resources!.circuitReductionApplied).toBe(true);
        expect(first.cooldown!.circuitReductionUsed).toBe(true);
        expect(first.warnings.some((w) => /Circuit/i.test(w))).toBe(true);

        const second = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 5,
            circuitReductionUsed: true,
        });
        expect(second.resources!.manaSpent).toBe(3);
        expect(second.resources!.circuitReductionApplied).toBe(false);
        expect(second.cooldown!.circuitReductionUsed).toBe(true);
    });

    it('adds the Overcharge extra spend to the deduction (keyword-gated)', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 4,
            mana: 3,
            overchargeMana: 2,
        });
        expect(result.valid).toBe(true);
        expect(result.resources!.manaSpent).toBe(3);
        expect(result.resources!.overcharge).toEqual({ ap: 0, mana: 2 });
    });

    it('rejects an unaffordable Overcharge spend', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 4,
            mana: 2,
            overchargeMana: 2,
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('OVERCHARGE_UNAFFORDABLE');
        expect(result.resources).toBeUndefined();
    });

    it('rejects an Overcharge spend on an ability without the keyword', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball',
            caster: CASTER,
            ap: 4,
            overchargeAp: 1,
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('OVERCHARGE_WITHOUT_KEYWORD');
    });

    it('Rapid bypasses the once-per-round cooldown entirely', () => {
        const first = resolveLyrianAbility({
            ability: "Abjurer's Blast",
            caster: CASTER,
            ap: 1,
        });
        expect(first.valid).toBe(true);
        expect(first.familyKey).toBe('abjurersblast');
        expect(first.cooldown!.usedAbilityFamilyKeys).not.toContain('abjurersblast');

        const second = resolveLyrianAbility({
            ability: "Abjurer's Blast",
            caster: CASTER,
            ap: 1,
            usedAbilityFamilyKeysThisRound: ['abjurersblast'],
        });
        expect(second.valid).toBe(true);
    });

    it('Half Rapid tracks used targets instead of the family key', () => {
        const first = resolveLyrianAbility({
            ability: 'Offbeat Recovery',
            caster: CASTER,
            rp: 1,
            targetId: 'ally-1',
        });
        expect(first.valid).toBe(true);
        expect(first.resources!.rpSpent).toBe(1);
        expect(first.cooldown!.usedHalfRapidTargets).toEqual({ 'offbeat-recovery': ['ally-1'] });

        const second = resolveLyrianAbility({
            ability: 'Offbeat Recovery',
            caster: CASTER,
            rp: 1,
            targetId: 'ally-1',
            halfRapidUsedTargetsThisRound: { 'offbeat-recovery': ['ally-1'] },
        });
        expect(second.valid).toBe(false);
        expect(codes(second)).toContain('HALF_RAPID_TARGET_USED');
    });

    it('two distinct Half Rapid abilities can each hit the same creature; reusing one is blocked (AUDIT #5)', () => {
        registerCustomAbility({
            name: 'Test Half Rapid Surge',
            apCost: 1,
            keywords: ['half-rapid'],
            flags: { isHalfRapid: true },
        });

        // Ability A (catalog) hits the creature — recorded under its own slug.
        const first = resolveLyrianAbility({
            ability: 'Offbeat Recovery',
            caster: CASTER,
            rp: 1,
            targetId: 'ally-1',
        });
        expect(first.valid).toBe(true);
        const record = first.cooldown!.usedHalfRapidTargets;
        expect(record['offbeat-recovery']).toEqual(['ally-1']);

        // Ability B (distinct ability id) hits the SAME creature — its own
        // pool, so the round's earlier hit by ability A does not block it.
        const second = resolveLyrianAbility({
            ability: 'Test Half Rapid Surge',
            caster: CASTER,
            ap: 1,
            targetId: 'ally-1',
            halfRapidUsedTargetsThisRound: record,
        });
        expect(second.valid).toBe(true);
        expect(second.cooldown!.usedHalfRapidTargets['test-half-rapid-surge']).toEqual(['ally-1']);
        expect(second.cooldown!.usedHalfRapidTargets['offbeat-recovery']).toEqual(['ally-1']);

        // Reusing EITHER ability on that creature is blocked by its own entry.
        const reuseA = resolveLyrianAbility({
            ability: 'Offbeat Recovery',
            caster: CASTER,
            rp: 1,
            targetId: 'ally-1',
            halfRapidUsedTargetsThisRound: second.cooldown!.usedHalfRapidTargets,
        });
        expect(reuseA.valid).toBe(false);
        expect(codes(reuseA)).toContain('HALF_RAPID_TARGET_USED');

        const reuseB = resolveLyrianAbility({
            ability: 'Test Half Rapid Surge',
            caster: CASTER,
            ap: 1,
            targetId: 'ally-1',
            halfRapidUsedTargetsThisRound: second.cooldown!.usedHalfRapidTargets,
        });
        expect(reuseB.valid).toBe(false);
        expect(codes(reuseB)).toContain('HALF_RAPID_TARGET_USED');
    });

    it('flips the shared Secret Art / Esoteric Art encounter pool', () => {
        const fresh = resolveLyrianAbility({
            ability: 'Secret Art: Meteor',
            caster: CASTER,
            ap: 2,
            mana: 4,
        });
        expect(fresh.valid).toBe(true);
        expect(fresh.cooldown!.usedSecretArtThisEncounter).toBe(true);

        const spent = resolveLyrianAbility({
            ability: 'Secret Art: Meteor',
            caster: CASTER,
            ap: 2,
            mana: 4,
            usedSecretArtThisEncounter: true,
        });
        expect(spent.valid).toBe(false);
        expect(codes(spent)).toContain('SECRET_ART_ENCOUNTER_LIMIT');
    });

    it('flips the Miracle encounter cap', () => {
        const fresh = resolveLyrianAbility({
            ability: 'Miracle: Sanctuary',
            caster: CASTER,
            ap: 2,
            mana: 2,
        });
        expect(fresh.valid).toBe(true);
        expect(fresh.cooldown!.usedMiracleThisEncounter).toBe(true);

        const spent = resolveLyrianAbility({
            ability: 'Miracle: Sanctuary',
            caster: CASTER,
            ap: 2,
            mana: 2,
            usedMiracleThisEncounter: true,
        });
        expect(spent.valid).toBe(false);
        expect(codes(spent)).toContain('MIRACLE_ENCOUNTER_LIMIT');
    });

    it('resolves a Key Ability as a zero-cost validation shell', () => {
        const result = resolveLyrianAbility({ ability: ACOLYTE_KA_INDEX_ID, caster: CASTER });
        expect(result.valid).toBe(true);
        expect(result.resources).toEqual({
            apSpent: 0,
            rpSpent: 0,
            manaSpent: 0,
            apRemaining: 0,
            rpRemaining: 0,
            manaRemaining: 0,
            overcharge: { ap: 0, mana: 0 },
            circuitReductionApplied: false,
        });
        expect(result.targeting!.attackBased).toBe(false);
        expect(result.persistentEffects!.exclusivity).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// Saves inside resolveLyrianAbility
// ---------------------------------------------------------------------------

describe('resolveLyrianAbility saves', () => {
    it('auto-detects a save-based ability and resolves the target save vs potency', () => {
        const result = resolveLyrianAbility({
            ability: 'Anathema',
            caster: CASTER,
            ap: 2,
            mana: 2,
            targets: [{ id: 't1', toughness: 3, saveBonus: 1 }],
            rollD10: seqRoller(5, 6),
        });
        expect(result.valid).toBe(true);
        expect(result.potency).toBe(14);
        expect(result.attacks).toBeUndefined();
        expect(result.targeting!.attackBased).toBe(false);
        const save = result.saves![0]!.save;
        expect(save.dice).toEqual([5, 6]);
        expect(save.saveTotal).toBe(15); // 11 + 3 toughness + 1 save bonus
        expect(save.margin).toBe(1);
        expect(save.succeeded).toBe(true);
    });

    it('applies the caster potencyBonus (Dense Mana-style) to the save DC', () => {
        const result = resolveLyrianAbility({
            ability: 'Anathema',
            caster: { ...CASTER, potencyBonus: 2 },
            ap: 2,
            mana: 2,
            targets: [{ id: 't1', toughness: 3, saveBonus: 1 }],
            rollD10: seqRoller(5, 6),
        });
        expect(result.potency).toBe(16);
        expect(result.saves![0]!.save.succeeded).toBe(false);
        expect(result.saves![0]!.save.margin).toBe(-1);
    });

    it('honours the save effect scaling and defaults missing toughness to 0', () => {
        const result = resolveLyrianAbility({
            ability: 'Anathema',
            caster: CASTER,
            ap: 2,
            mana: 2,
            save: { effectOnSuccess: 'half' },
            targets: [
                { id: 't1', toughness: 4 },
                { id: 't2' },
            ],
            // Scatter: each target rolls independently — 4 dice total.
            rollD10: seqRoller(5, 6, 5, 6),
        });
        expect(result.saves![0]!.save.effect).toBe('half');
        expect(result.saves![1]!.save.saveTotal).toBe(11); // dice only, toughness 0
    });

    it('Blanketing saves share ONE roll across all targets', () => {
        const result = resolveLyrianAbility({
            ability: 'Cursed Evil Eye',
            caster: CASTER,
            ap: 1,
            mana: 1,
            targets: [
                { id: 't1', toughness: 3 },
                { id: 't2', toughness: 3 },
            ],
            rollD10: seqRoller(5, 6, 5, 6),
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.mode).toBe('blanketing');
        expect(result.saves).toHaveLength(2);
        expect(result.saves![0]!.save.dice).toEqual([5, 6]);
        expect(result.saves![1]!.save.dice).toEqual([5, 6]);
    });

    it('forwards a raw random roller into save resolution (engine.random shape)', () => {
        const spy = vi.spyOn(Math, 'random');
        const result = resolveLyrianAbility({
            ability: 'Anathema',
            caster: CASTER,
            ap: 2,
            mana: 2,
            targets: [{ id: 't1', toughness: 3 }],
            random: () => 0.5,
        });
        expect(result.valid).toBe(true);
        const save = result.saves![0]!.save;
        expect(save.dice).toEqual([6, 6]);
        expect(save.saveTotal).toBe(15); // 12 + Toughness 3
        expect(save.margin).toBe(1); // potency 14
        expect(save.succeeded).toBe(true);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});

// ---------------------------------------------------------------------------
// Attack-based abilities & AoE targeting
// ---------------------------------------------------------------------------

describe('resolveLyrianAbility attack routing', () => {
    it('routes a detected attack-based ability through resolveLyrianAttack', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 3,
            targets: [{ id: 't1', defender: defender() }],
            rollD20: () => 15,
            rollDie: () => 4,
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.attackBased).toBe(true);
        expect(result.targeting!.mode).toBe('scatter');
        expect(result.saves).toBeUndefined();
        const attack = result.attacks![0]!.attack;
        // Arcane Blast: "a Heavy attack that deals Arcane damage".
        expect(attack.damageFormula).toBe('4d6 + (2 x Power)');
        expect(attack.resistance.damageType).toBe('arcane');
        expect(attack.accuracy.roll).toBe(15);
        expect(attack.accuracy.total).toBe(18); // 15 + Focus 3
        expect(attack.accuracy.hit).toBe(true); // 18 >= Evasion 12
        expect(attack.rolledDamage).toBe(24); // 4x4 dice + 2 x Power 4
        expect(attack.attackDamage).toBe(24);
        expect(attack.hpLost).toBe(21); // guard 3
    });

    it('Scatter rolls a separate accuracy check per target', () => {
        const result = resolveLyrianAbility({
            ability: 'Fireball II',
            caster: CASTER,
            ap: 2,
            mana: 1,
            targets: [
                { id: 't1', defender: defender({ evasion: 20 }) },
                { id: 't2', defender: defender({ evasion: 12 }) },
            ],
            rollD20: seqRoller(10, 18),
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.mode).toBe('scatter');
        expect(result.attacks).toHaveLength(2);
        expect(result.attacks![0]!.attack.accuracy.roll).toBe(10);
        expect(result.attacks![0]!.attack.accuracy.hit).toBe(false); // 13 < 20
        expect(result.attacks![1]!.attack.accuracy.roll).toBe(18);
        expect(result.attacks![1]!.attack.accuracy.hit).toBe(true); // 21 >= 12
    });

    it('Blanketing shares ONE accuracy and damage check across all targets', () => {
        const result = resolveLyrianAbility({
            ability: 'Secret Art: Meteor',
            caster: CASTER,
            ap: 2,
            mana: 4,
            targets: [
                { id: 't1', defender: defender() },
                { id: 't2', defender: defender() },
            ],
            rollDie: () => 3,
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.mode).toBe('blanketing');
        expect(result.attacks).toHaveLength(2);
        // Sure hit: no accuracy roll at all.
        expect(result.attacks![0]!.attack.accuracy.rolled).toBe(false);
        expect(result.attacks![0]!.attack.accuracy.hit).toBe(true);
        // The single damage check (4d6, all 3s) applies against both targets.
        expect(result.attacks![0]!.attack.diceRolls).toEqual([3, 3, 3, 3]);
        expect(result.attacks![1]!.attack.diceRolls).toEqual([3, 3, 3, 3]);
        expect(result.attacks![1]!.attack.rolledDamage).toBe(20); // 12 dice + 2 x Power 4
        expect(result.targeting!.notes.some((n) => /Blanketing/i.test(n))).toBe(true);
    });

    it('Salvo resolves every attack of the ability at the same time', () => {
        const result = resolveLyrianAbility({
            ability: 'Burst Fire',
            caster: CASTER,
            ap: 2,
            targets: [{ id: 't1', defender: defender() }],
            attack: { attackCount: 3 },
            rollD20: () => 15,
            rollDie: () => 3,
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.salvo).toBe(true);
        expect(result.attacks).toHaveLength(3);
        expect(result.attacks!.map((a) => a.attackIndex)).toEqual([0, 1, 2]);
        expect(result.targeting!.notes.some((n) => /Salvo/i.test(n))).toBe(true);
        // Burst Fire: "You make 3 light attacks" — light damage profile.
        expect(result.attacks![0]!.attack.damageFormula).toBe('2d4 + Power');
    });

    it('detects multi-attack counts from the ability text (Cannonball)', () => {
        const result = resolveLyrianAbility({
            ability: 'Cannonball',
            caster: CASTER,
            ap: 4,
            targets: [{ id: 't1', defender: defender() }],
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.attackBased).toBe(true);
        expect(result.targeting!.artillery).toBe(true);
        expect(result.targeting!.notes.some((n) => /above the target/i.test(n))).toBe(true);
        // "You make 2 heavy attacks against the target..."
        expect(result.attacks).toHaveLength(2);
    });

    it('honours an explicit attack spec override (type, damage type, count)', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 3,
            targets: [{ id: 't1', defender: defender() }],
            attack: { attackType: 'light', damageType: 'fire', attackCount: 1 },
            rollD20: () => 15,
            rollDie: () => 3,
        });
        expect(result.valid).toBe(true);
        expect(result.attacks![0]!.attack.damageFormula).toBe('2d4 + Power');
        expect(result.attacks![0]!.attack.resistance.damageType).toBe('fire');
    });

    it('rejects an unknown damage type on an explicit attack spec', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 3,
            targets: [{ id: 't1', defender: defender() }],
            attack: { damageType: 'cold' },
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('INVALID_DAMAGE_TYPE');
    });

    it('requires defender facts on every target of an attack-based ability', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 3,
            targets: [{ id: 't1' }],
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toContain('ATTACK_TARGET_MISSING_DEFENDER');
    });

    it('Channeling transfers at most ONE enchanted channeling weapon benefit', () => {
        const base = {
            ability: 'Fireball II',
            caster: CASTER,
            ap: 2,
            mana: 1,
            targets: [{ id: 't1', defender: defender() }],
            rollD20: () => 15,
            rollDie: () => 3,
        };
        const plain = resolveLyrianAbility(base);
        const channeled = resolveLyrianAbility({
            ...base,
            channelingEnchantments: [
                { weapon: 'Wand', enchantment: 'Flaming', modifiers: [{ kind: 'flat', value: 2 }] },
                { weapon: 'Magic Staff', enchantment: 'Frost', modifiers: [{ kind: 'flat', value: 3 }] },
            ],
        });
        expect(channeled.valid).toBe(true);
        expect(channeled.channeling!.applied!.enchantment).toBe('Flaming');
        expect(channeled.channeling!.ignored).toHaveLength(1);
        expect(channeled.channeling!.ignored[0]!.weapon).toBe('Magic Staff');
        // The single applied enchantment adds +2 flat damage via rules-math.
        expect(channeled.attacks![0]!.attack.attackDamage).toBe(plain.attacks![0]!.attack.attackDamage + 2);
    });
});

// ---------------------------------------------------------------------------
// Persistent effect state registration
// ---------------------------------------------------------------------------

describe('resolveLyrianAbility persistent effects', () => {
    it('registers Upkeep costs (Cursed Evil Eye: 1 AP)', () => {
        const result = resolveLyrianAbility({
            ability: 'Cursed Evil Eye',
            caster: CASTER,
            ap: 1,
            mana: 1,
            targets: [{ id: 't1', toughness: 3 }],
            rollD10: seqRoller(5, 6),
        });
        expect(result.valid).toBe(true);
        expect(result.persistentEffects!.upkeep).toEqual({
            ability: 'Cursed Evil Eye',
            cost: '1 AP',
        });
    });

    it('Concentration is a max-1 slot that freely replaces the previous effect', () => {
        const fresh = resolveLyrianAbility({
            ability: 'Wind Wall',
            caster: CASTER,
            ap: 2,
            mana: 1,
        });
        expect(fresh.valid).toBe(true);
        expect(fresh.persistentEffects!.concentration).toEqual({
            ability: 'Wind Wall',
            replaces: null,
        });

        const replacing = resolveLyrianAbility({
            ability: 'Wind Wall',
            caster: CASTER,
            ap: 2,
            mana: 1,
            activeConcentration: 'Flame Wall',
        });
        expect(replacing.persistentEffects!.concentration).toEqual({
            ability: 'Wind Wall',
            replaces: 'Flame Wall',
        });
    });

    it('registers Stance / Song / Transformation / Domain exclusivity slots', () => {
        const stance = resolveLyrianAbility({
            ability: 'Heavenly Lightning Stance',
            caster: CASTER,
            ap: 0,
            mana: 1,
            activeExclusiveAbilities: ['Counter Stance'],
        });
        expect(stance.valid).toBe(true);
        expect(stance.persistentEffects!.exclusivity).toEqual([
            { category: 'stance', ability: 'Heavenly Lightning Stance', replaces: ['Counter Stance'] },
        ]);
        expect(stance.persistentEffects!.concentration).toBeUndefined();

        const song = resolveLyrianAbility({
            ability: 'Dirge of Despair',
            caster: CASTER,
            ap: 2,
        });
        expect(song.persistentEffects!.exclusivity.some((s) => s.category === 'song')).toBe(true);
        expect(song.persistentEffects!.upkeep).toBeDefined();

        const transformation = resolveLyrianAbility({
            ability: 'Cat Form',
            caster: CASTER,
            rp: 1,
        });
        expect(transformation.persistentEffects!.exclusivity.some((s) => s.category === 'transformation')).toBe(true);

        const domain = resolveLyrianAbility({
            ability: 'Molten Domain',
            caster: CASTER,
            ap: 1,
        });
        expect(domain.persistentEffects!.exclusivity.some((s) => s.category === 'domain')).toBe(true);
    });

    it('registers Concentration + Upkeep + Miracle together (Miracle: Sanctuary)', () => {
        const result = resolveLyrianAbility({
            ability: 'Miracle: Sanctuary',
            caster: CASTER,
            ap: 2,
            mana: 2,
        });
        expect(result.valid).toBe(true);
        expect(result.persistentEffects!.concentration!.ability).toBe('Miracle: Sanctuary');
        expect(result.persistentEffects!.upkeep!.ability).toBe('Miracle: Sanctuary');
        expect(result.persistentEffects!.upkeep!.cost).toContain('1 Mana');
    });
});

// ---------------------------------------------------------------------------
// Keyword & rulebook text pins (canon verification)
// ---------------------------------------------------------------------------

describe('keyword & rulebook text pins', () => {
    it('pins the Circuit, Overcharge, Blanketing, Scatter, Artillery and Salvo texts', () => {
        expect(findLyrianKeyword('circuit')!.description).toContain('first time each combat');
        expect(findLyrianKeyword('circuit')!.description).toContain('mana cost is reduced by 1');
        expect(findLyrianKeyword('overcharge')!.description).toContain('spend additional AP and/or Mana');
        expect(findLyrianKeyword('blanketing')!.description)
            .toContain('roll one accuracy and damage check that applies against all targets');
        expect(findLyrianKeyword('scatter')!.description)
            .toContain('roll a separate accuracy and damage check against each target');
        expect(findLyrianKeyword('artillery')!.description).toContain('calculated from above the target');
        expect(findLyrianKeyword('salvo')!.description).toContain('rolled at the same time');
        expect(findLyrianKeyword('salvo')!.description).toContain('no additional cost');
    });

    it('pins the Concentration and Upkeep texts', () => {
        expect(findLyrianKeyword('concentration')!.description)
            .toContain('only have 1 Concentration effect active at the same time');
        expect(findLyrianKeyword('upkeep')!.description).toContain('pay the cost at the beginning of your turn');
        // No 'channeling' keyword exists — it is a weapon-group rule, not a keyword.
        expect(findLyrianKeyword('channeling')).toBeUndefined();
    });

    it('pins the Channeling weapon rule (max one benefit) in the rulebook lore', () => {
        const lore = getLyrianCatalog().lore.find((entry) => /Channeling Weapons/i.test(entry.section ?? '') || /channeling weapon/i.test(entry.body));
        expect(lore).toBeDefined();
        expect(lore!.body).toContain('You can only gain this benefit once');
    });
});

// ---------------------------------------------------------------------------
// Custom (homebrew) abilities
// ---------------------------------------------------------------------------

describe('resolveLyrianAbility custom abilities', () => {
    it('resolves a registered homebrew ability with blanketing + overcharge', () => {
        registerCustomAbility({
            name: 'Test Blanket Bolt',
            apCost: 1,
            keywords: ['blanketing', 'overcharge'],
            description: 'You make a Light attack against all targets in a line that deals Fire damage.',
        });
        const result = resolveLyrianAbility({
            ability: 'Test Blanket Bolt',
            caster: CASTER,
            ap: 2,
            overchargeAp: 1,
            targets: [
                { id: 't1', defender: defender() },
                { id: 't2', defender: defender() },
            ],
            rollD20: seqRoller(15, 15),
            rollDie: () => 3,
        });
        expect(result.valid).toBe(true);
        expect(result.targeting!.mode).toBe('blanketing');
        expect(result.resources!.apSpent).toBe(2); // 1 base + 1 overcharge
        expect(result.attacks).toHaveLength(2);
        expect(result.attacks![0]!.attack.accuracy.roll).toBe(15);
        expect(result.attacks![1]!.attack.accuracy.roll).toBe(15);
        expect(result.attacks![0]!.attack.resistance.damageType).toBe('fire');
    });
});

// ---------------------------------------------------------------------------
// FIX-H4 — attack intent detection (BUG-06 gating) + P6.9 condition
// modifier forwarding (H3-09)
// ---------------------------------------------------------------------------

describe('detectAttackIntent (BUG-06 gating)', () => {
    it('attack text/keywords read as attack intent; buffs and stratagems do not', () => {
        expect(detectAttackIntent(getAbility('Fireball'))).toBe(true);
        expect(detectAttackIntent(getAbility('Arcane Blast'))).toBe(true);
        expect(detectAttackIntent(getAbility('Stratagem: Lightning'))).toBe(false);
        expect(detectAttackIntent(getAbility('Arcane Barrier'))).toBe(false);
        expect(detectAttackIntent(getAbility('Definitely Not An Ability'))).toBe(false);
        expect(detectAttackIntent(undefined)).toBe(false);
    });
});

describe('P6.9 condition modifiers forwarded into attack resolution (H3-09)', () => {
    const conditionMods = (conditions: ActiveLyrianCondition[]) => aggregateConditionModifiers(conditions);

    it('caster condition modifiers reach the attacker (Sickened: Power/Focus -1)', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: {
                ...CASTER,
                conditionModifiers: conditionMods([{ id: 'sickened', value: 0 }]),
            },
            ap: 1,
            mana: 3,
            targets: [{ id: 't1', defender: defender() }],
            rollD20: () => 15,
            rollDie: () => 4,
        });
        expect(result.valid).toBe(true);
        const attack = result.attacks![0]!.attack;
        expect(attack.accuracy.focusBonus).toBe(2); // Focus 3 - 1
        expect(attack.powerBonus).toBe(6);          // 2 x (Power 4 - 1)
        expect(attack.rolledDamage).toBe(22);      // 4x4 dice + 6
        expect(attack.accuracy.total).toBe(17);    // 15 + 2
    });

    it('target defender condition modifiers reach the defender (Stagger: evasion -5)', () => {
        const result = resolveLyrianAbility({
            ability: 'Arcane Blast',
            caster: CASTER,
            ap: 1,
            mana: 3,
            targets: [{
                id: 't1',
                defender: defender({
                    conditionModifiers: conditionMods([{ id: 'stagger', value: 5 }]),
                }),
            }],
            rollD20: () => 15,
            rollDie: () => 4,
        });
        expect(result.valid).toBe(true);
        expect(result.attacks![0]!.attack.accuracy.targetEvasion).toBe(7); // 12 - 5
    });
});

// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — attack-based abilities forward the injected
// [0,1) roller into resolveLyrianAttack (the save path already rode it, af37b41).
// ---------------------------------------------------------------------------
describe('seeded RNG threading — attack rolls ride the injected roller (fix(rng))', () => {
  const arcaneBlast = (random: () => number) =>
    resolveLyrianAbility({
      ability: 'Arcane Blast',
      caster: CASTER,
      ap: 1,
      mana: 5,
      targets: [{ id: 't1', defender: defender() }],
      random,
    });

  it('attack-based abilities replay deterministically from the same raw roller seed', () => {
    const a = arcaneBlast(seedrandom('ability-atk-rng'));
    const b = arcaneBlast(seedrandom('ability-atk-rng'));
    expect(a.attacks![0]!.attack.accuracy.roll).toBe(b.attacks![0]!.attack.accuracy.roll);
    expect(a.attacks![0]!.attack.diceRolls).toEqual(b.attacks![0]!.attack.diceRolls);
  });

  it('the attack loop rides the injected roller and never Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    const result = arcaneBlast(() => 0.5);
    // floor(0.5 * 20) + 1 = 11; Arcane Blast 4d6 -> floor(0.5 * 6) + 1 = 4 per die.
    expect(result.attacks![0]!.attack.accuracy.roll).toBe(11);
    expect(result.attacks![0]!.attack.diceRolls).toEqual([4, 4, 4, 4]);
    expect(result.attacks![0]!.attack.rolledDamage).toBe(24); // 4x4 dice + 2 x Power 4
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
