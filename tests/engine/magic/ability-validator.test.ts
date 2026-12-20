/**
 * Lyrian Chronicles v0.13.3 — Ability Validator tests (P7.2).
 *
 * validateAbilityUse(input) answers every rulebook question before an
 * ability may be used, and reports what the use actually costs:
 *
 * - ownership & lookup (getAbility resolution; knownAbilityIds; GM override)
 * - resource costs: numeric AP/RP/Mana, null (free), '1 or 2' choice costs
 *   (Counterspell), '-1' 'X' variable markers (Glacial Wall mana, Cavalry
 *   Charge AP) with the declared-spend inputs, Circuit first-use mana
 *   reduction (Arcane Blast), otherCosts surfacing (Divining Petalfall)
 * - once per round with the upgrade-family shared cooldown (Fireball /
 *   Fireball II — "casting Fireball 2 expends the usage of Fireball"),
 *   Rapid bypass (Abjurer's Blast), Half Rapid once-per-target
 *   (Offbeat Recovery — the corpus's only half-rapid ability)
 * - per-encounter caps: Secret Art + Esoteric Art share ONE use per
 *   encounter; Miracle gets one per encounter
 * - action timing & state: Opener (first action), Active (no Prepare),
 *   Isolated (catalog proximity rule — hard gate when the ability's own
 *   requirement says 'must be Isolated'), Ninjutsu (two free hands),
 *   Unarmed Strike (Counter Stance), Prone penalty (Bottle Smash exempt),
 *   Summon cap (2 active), exclusivity categories (Stance/Song/
 *   Transformation/Domain -> replacesExclusive), Line of Sight
 * - result contract: { valid, errors[{code,message}], warnings,
 *   effectiveCosts, replacesExclusive?, ability, familyKey }
 *
 * Fixtures are pinned from the committed runtime catalog
 * (config/lyrian-v0.13.3-runtime.json); keyword texts are pinned via
 * findLyrianKeyword and the once-per-round rulebook text via catalog lore.
 */

import {
    validateAbilityUse,
    type AbilityUseResult,
} from '../../../src/engine/magic/ability-validator';
import {
    registerCustomAbility,
    clearCustomAbilities,
} from '../../../src/engine/magic/ability-database';
import { findLyrianKeyword, getLyrianCatalog } from '../../../src/content/lyrian-catalog';

// ---------------------------------------------------------------------------
// Fixtures pinned from config/lyrian-v0.13.3-runtime.json (v0.13.3 corpus)
// ---------------------------------------------------------------------------

const FIREBALL_INDEX_ID = '0fe2d8bf-0ee9-4a7b-9d60-caa6f918e8d8';
const FIREBALL_II_INDEX_ID = '6b93f8ac-9ad8-4458-a3db-be8b636d13f5';
const ACOLYTE_KA_INDEX_ID = '96265718-bb26-4b43-8b83-30dc06f3a8d8';

function codes(result: AbilityUseResult): string[] {
    return result.errors.map((e) => e.code);
}

function messages(result: AbilityUseResult): string {
    return result.errors.map((e) => e.message).join('\n');
}

afterEach(() => {
    clearCustomAbilities();
});

// ---------------------------------------------------------------------------
// Lookup & ownership
// ---------------------------------------------------------------------------

describe('ability-validator lookup & ownership', () => {
    it('rejects an unknown ability with an empty result shell', () => {
        const result = validateAbilityUse({ ability: 'Not An Ability' });
        expect(result.valid).toBe(false);
        expect(codes(result)).toEqual(['ABILITY_NOT_FOUND']);
        expect(result.ability).toBeUndefined();
        expect(result.familyKey).toBeUndefined();
        expect(result.effectiveCosts).toEqual({ ap: null, rp: null, mana: null, otherCosts: '' });
    });

    it('rejects an empty ability query', () => {
        const result = validateAbilityUse({ ability: '   ' });
        expect(result.valid).toBe(false);
        expect(codes(result)).toEqual(['ABILITY_NOT_FOUND']);
    });

    it('resolves abilities case- and dash-insensitively (fireball ii -> Fireball II)', () => {
        const result = validateAbilityUse({ ability: 'FIREBALL_II' });
        expect(result.ability?.ability.name).toBe('Fireball II');
        expect(result.familyKey).toBe('fireball');
    });

    it('resolves abilities by indexId UUID', () => {
        const result = validateAbilityUse({ ability: FIREBALL_INDEX_ID });
        expect(result.ability?.ability.name).toBe('Fireball');
    });

    it('verifies ownership against knownAbilityIds (indexId or name)', () => {
        const notOwned = validateAbilityUse({ ability: 'Fireball', knownAbilityIds: [ACOLYTE_KA_INDEX_ID] });
        expect(codes(notOwned)).toContain('ABILITY_NOT_OWNED');

        const ownedById = validateAbilityUse({ ability: 'Fireball', knownAbilityIds: [FIREBALL_INDEX_ID] });
        expect(codes(ownedById)).not.toContain('ABILITY_NOT_OWNED');

        const ownedByName = validateAbilityUse({ ability: 'Fireball', knownAbilityIds: ['fireball'] });
        expect(codes(ownedByName)).not.toContain('ABILITY_NOT_OWNED');
    });

    it('skips the ownership check with a GM override', () => {
        const result = validateAbilityUse({
            ability: 'Fireball',
            knownAbilityIds: [],
            gmOverride: true,
            ap: 2,
        });
        expect(codes(result)).not.toContain('ABILITY_NOT_OWNED');
        expect(result.warnings.some((w) => /GM override/i.test(w))).toBe(true);
    });

    it('skips ownership entirely when knownAbilityIds is omitted', () => {
        const result = validateAbilityUse({ ability: 'Fireball', ap: 2 });
        expect(codes(result)).not.toContain('ABILITY_NOT_OWNED');
        expect(result.valid).toBe(true);
    });

    it('validates key abilities (passive — no costs, no keyword gates)', () => {
        const result = validateAbilityUse({
            ability: "Acolyte's Journey",
            knownAbilityIds: [ACOLYTE_KA_INDEX_ID],
        });
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
        expect(result.effectiveCosts).toEqual({ ap: null, rp: null, mana: null, otherCosts: '' });
    });
});

// ---------------------------------------------------------------------------
// Resource costs
// ---------------------------------------------------------------------------

describe('ability-validator resource costs', () => {
    it('checks AP sufficiency and reports the effective cost (Fireball 2 AP)', () => {
        const poor = validateAbilityUse({ ability: 'Fireball', ap: 1 });
        expect(codes(poor)).toContain('INSUFFICIENT_AP');
        expect(poor.effectiveCosts.ap).toBe(2);

        const rich = validateAbilityUse({ ability: 'Fireball', ap: 2 });
        expect(rich.valid).toBe(true);
        expect(rich.effectiveCosts).toEqual({ ap: 2, rp: null, mana: null, otherCosts: '' });
    });

    it('checks RP sufficiency (Offbeat Recovery 1 RP)', () => {
        const poor = validateAbilityUse({ ability: 'Offbeat Recovery', rp: 0 });
        expect(codes(poor)).toContain('INSUFFICIENT_RP');

        const rich = validateAbilityUse({ ability: 'Offbeat Recovery', rp: 1 });
        expect(rich.valid).toBe(true);
        expect(rich.effectiveCosts.rp).toBe(1);
    });

    it('checks Mana sufficiency (Arcane Blast 3 mana, 2 after Circuit reduction)', () => {
        const poor = validateAbilityUse({ ability: 'Arcane Blast', ap: 1, mana: 1 });
        expect(codes(poor)).toContain('INSUFFICIENT_MANA');

        const rich = validateAbilityUse({ ability: 'Arcane Blast', ap: 1, mana: 3 });
        expect(rich.valid).toBe(true);
        expect(rich.effectiveCosts.mana).toBe(2); // Circuit first-use reduction (see below)
    });

    it('handles choice costs — Counterspell rp "1 or 2" validates at the cheapest affordable option', () => {
        const poor = validateAbilityUse({ ability: 'Counterspell', rp: 0 });
        expect(codes(poor)).toContain('INSUFFICIENT_RP');
        expect(messages(poor)).toContain('1 or 2');

        const cheap = validateAbilityUse({ ability: 'Counterspell', rp: 1 });
        expect(cheap.valid).toBe(true);
        expect(cheap.effectiveCosts.rp).toBe(1);
        expect(cheap.warnings.some((w) => /1 or 2/.test(w))).toBe(true);
    });

    it('handles -1 variable mana with manaToSpend (Glacial Wall)', () => {
        const undeclared = validateAbilityUse({ ability: 'Glacial Wall', ap: 2, mana: 3 });
        expect(codes(undeclared)).toContain('VARIABLE_COST_UNDECLARED');
        expect(messages(undeclared)).toContain('manaToSpend');

        const declared = validateAbilityUse({ ability: 'Glacial Wall', ap: 2, mana: 3, manaToSpend: 3 });
        expect(declared.valid).toBe(true);
        expect(declared.effectiveCosts).toEqual({ ap: 2, rp: null, mana: 3, otherCosts: '' });

        const overspend = validateAbilityUse({ ability: 'Glacial Wall', ap: 2, mana: 3, manaToSpend: 5 });
        expect(codes(overspend)).toContain('INSUFFICIENT_MANA');
    });

    it('handles -1 variable AP with apToSpend (Cavalry Charge)', () => {
        const undeclared = validateAbilityUse({ ability: 'Cavalry Charge', ap: 4 });
        expect(codes(undeclared)).toContain('VARIABLE_COST_UNDECLARED');
        expect(messages(undeclared)).toContain('apToSpend');

        const declared = validateAbilityUse({ ability: 'Cavalry Charge', ap: 4, apToSpend: 4 });
        expect(declared.valid).toBe(true);
        expect(declared.effectiveCosts.ap).toBe(4);
    });

    it('applies the Circuit first-use mana reduction once per combat (Arcane Blast 3 -> 2)', () => {
        const first = validateAbilityUse({ ability: 'Arcane Blast', ap: 1, mana: 3 });
        expect(first.effectiveCosts.mana).toBe(2);
        expect(first.warnings.some((w) => /Circuit/.test(w))).toBe(true);

        const later = validateAbilityUse({ ability: 'Arcane Blast', ap: 1, mana: 3, circuitReductionUsed: true });
        expect(later.effectiveCosts.mana).toBe(3);
        expect(later.warnings.some((w) => /Circuit/.test(w))).toBe(false);
    });

    it('surfaces otherCosts requirements (Divining Petalfall "1 Strike Dice")', () => {
        const result = validateAbilityUse({ ability: 'Divining Petalfall' });
        expect(result.valid).toBe(true);
        expect(result.effectiveCosts.otherCosts).toBe('1 Strike Dice');
        expect(result.warnings.some((w) => /1 Strike Dice/.test(w))).toBe(true);
    });

    it('accumulates every violation instead of stopping at the first', () => {
        const result = validateAbilityUse({
            ability: 'Fireball II',
            ap: 0,
            mana: 0,
            usedAbilityFamilyKeysThisRound: ['fireball'],
        });
        expect(result.valid).toBe(false);
        expect(codes(result)).toEqual(
            expect.arrayContaining(['INSUFFICIENT_AP', 'INSUFFICIENT_MANA', 'ONCE_PER_ROUND']),
        );
    });
});

// ---------------------------------------------------------------------------
// Once per round & upgrade families
// ---------------------------------------------------------------------------

describe('ability-validator once per round & upgrade families', () => {
    it('shares one cooldown across an upgrade family (Fireball II after Fireball)', () => {
        const result = validateAbilityUse({
            ability: 'Fireball II',
            ap: 2,
            mana: 1,
            usedAbilityFamilyKeysThisRound: ['fireball'],
        });
        expect(codes(result)).toContain('ONCE_PER_ROUND');
        expect(messages(result)).toContain('fireball');
    });

    it('blocks the base ability too once the family is spent', () => {
        const result = validateAbilityUse({
            ability: 'Fireball',
            ap: 2,
            usedAbilityFamilyKeysThisRound: ['fireball'],
        });
        expect(codes(result)).toContain('ONCE_PER_ROUND');
    });

    it('accepts ability names in the used list — they normalize to the family key', () => {
        const result = validateAbilityUse({
            ability: 'Fireball II',
            ap: 2,
            mana: 1,
            usedAbilityFamilyKeysThisRound: ['Fireball'],
        });
        expect(codes(result)).toContain('ONCE_PER_ROUND');
    });

    it('keeps distinct families distinct (Fireball Barrage is NOT Fireball)', () => {
        const result = validateAbilityUse({
            ability: 'Fireball Barrage',
            ap: 3,
            usedAbilityFamilyKeysThisRound: ['fireball'],
        });
        expect(codes(result)).not.toContain('ONCE_PER_ROUND');
        expect(result.familyKey).toBe('fireballbarrage');
    });

    it('Rapid bypasses the once-per-round limitation completely', () => {
        const result = validateAbilityUse({
            ability: "Abjurer's Blast",
            ap: 1,
            usedAbilityFamilyKeysThisRound: ['abjurersblast'],
        });
        expect(result.valid).toBe(true);
        expect(result.familyKey).toBe('abjurersblast');
    });

    it('Half Rapid is once per distinct target per round, with no round cap', () => {
        const reused = validateAbilityUse({
            ability: 'Offbeat Recovery',
            rp: 1,
            targetId: 'goblin-1',
            halfRapidUsedTargetsThisRound: { 'offbeat-recovery': ['goblin-1'] },
            usedAbilityFamilyKeysThisRound: ['offbeatrecovery'],
        });
        expect(codes(reused)).toContain('HALF_RAPID_TARGET_USED');

        const freshTarget = validateAbilityUse({
            ability: 'Offbeat Recovery',
            rp: 1,
            targetId: 'goblin-2',
            halfRapidUsedTargetsThisRound: { 'offbeat-recovery': ['goblin-1'] },
        });
        expect(codes(freshTarget)).not.toContain('HALF_RAPID_TARGET_USED');
        expect(freshTarget.valid).toBe(true);

        // The record is keyed by ability id: another Half Rapid ability's
        // hit on the same creature does not block this one.
        const otherAbility = validateAbilityUse({
            ability: 'Offbeat Recovery',
            rp: 1,
            targetId: 'goblin-1',
            halfRapidUsedTargetsThisRound: { 'other-half-rapid': ['goblin-1'] },
        });
        expect(codes(otherAbility)).not.toContain('HALF_RAPID_TARGET_USED');
        expect(otherAbility.valid).toBe(true);
    });

    it('exposes the family key for the caller to record after a successful use', () => {
        const result = validateAbilityUse({ ability: 'Raise Undead II', ap: 2 });
        expect(result.familyKey).toBe('raiseundead');
    });
});

// ---------------------------------------------------------------------------
// Per-encounter caps
// ---------------------------------------------------------------------------

describe('ability-validator per-encounter caps', () => {
    it('caps Secret Art at 1 per encounter (Dharani: Blooming Conciousness)', () => {
        const fresh = validateAbilityUse({ ability: 'Dharani: Blooming Conciousness', ap: 2 });
        expect(fresh.valid).toBe(true);

        const spent = validateAbilityUse({
            ability: 'Dharani: Blooming Conciousness',
            ap: 2,
            usedSecretArtThisEncounter: true,
        });
        expect(codes(spent)).toContain('SECRET_ART_ENCOUNTER_LIMIT');
    });

    it('shares the Secret Art pool with Esoteric Art (rulebook: 1 keyword-or-the-other)', () => {
        registerCustomAbility({
            name: 'Test Esoteric Art',
            slug: 'test-esoteric-art',
            flags: { isEsotericArt: true },
        });
        const spentSecretArt = validateAbilityUse({
            ability: 'Test Esoteric Art',
            usedSecretArtThisEncounter: true,
        });
        expect(codes(spentSecretArt)).toContain('SECRET_ART_ENCOUNTER_LIMIT');

        const spentEsoteric = validateAbilityUse({
            ability: 'Dharani: Blooming Conciousness',
            ap: 2,
            usedSecretArtThisEncounter: true,
        });
        expect(codes(spentEsoteric)).toContain('SECRET_ART_ENCOUNTER_LIMIT');
    });

    it('caps Miracle at 1 per encounter, independent of the art pool', () => {
        const fresh = validateAbilityUse({ ability: 'Miracle: Sanctuary', ap: 2, mana: 2 });
        expect(fresh.valid).toBe(true);

        const spent = validateAbilityUse({
            ability: 'Miracle: Sanctuary',
            ap: 2,
            mana: 2,
            usedMiracleThisEncounter: true,
        });
        expect(codes(spent)).toContain('MIRACLE_ENCOUNTER_LIMIT');

        // Secret Art usage does not spend the Miracle cap.
        const artSpentMiracleFresh = validateAbilityUse({
            ability: 'Miracle: Sanctuary',
            ap: 2,
            mana: 2,
            usedSecretArtThisEncounter: true,
        });
        expect(codes(artSpentMiracleFresh)).not.toContain('MIRACLE_ENCOUNTER_LIMIT');
    });
});

// ---------------------------------------------------------------------------
// Action timing & state constraints
// ---------------------------------------------------------------------------

describe('ability-validator action timing & state', () => {
    it('Opener must be the first action of the turn (Start Dash)', () => {
        const first = validateAbilityUse({ ability: 'Start Dash' });
        expect(first.valid).toBe(true);

        const later = validateAbilityUse({ ability: 'Start Dash', actionsTakenThisTurn: 1 });
        expect(codes(later)).toContain('OPENER_NOT_FIRST_ACTION');
        expect(messages(later)).toContain('first action');
    });

    it('Active cannot be used with the Prepare action (Check)', () => {
        const preparing = validateAbilityUse({ ability: 'Check', ap: 1, isPreparing: true });
        expect(codes(preparing)).toContain('ACTIVE_WITH_PREPARE');
        expect(messages(preparing)).toContain('Prepare');

        const normal = validateAbilityUse({ ability: 'Check', ap: 1 });
        expect(codes(normal)).not.toContain('ACTIVE_WITH_PREPARE');
    });

    it('Isolated hard-gates abilities whose requirement says "must be Isolated" (2nd Sorrow)', () => {
        const notIsolated = validateAbilityUse({ ability: '2nd Sorrow: One Against The World', ap: 2, mana: 1 });
        expect(codes(notIsolated)).toContain('ISOLATED_REQUIRED');

        const stillNotIsolated = validateAbilityUse({
            ability: '2nd Sorrow: One Against The World',
            ap: 2,
            mana: 1,
            alliesWithin10ft: 1,
            enemiesWithin10ft: 3,
        });
        expect(codes(stillNotIsolated)).toContain('ISOLATED_REQUIRED');

        const isolated = validateAbilityUse({
            ability: '2nd Sorrow: One Against The World',
            ap: 2,
            mana: 1,
            enemiesWithin10ft: 2,
        });
        expect(codes(isolated)).not.toContain('ISOLATED_REQUIRED');
        expect(isolated.valid).toBe(true);

        const bossIsolated = validateAbilityUse({
            ability: '2nd Sorrow: One Against The World',
            ap: 2,
            mana: 1,
            bossEnemiesWithin10ft: 1,
        });
        expect(bossIsolated.valid).toBe(true);
    });

    it('Isolated warns (but does not block) abilities with conditional Isolated effects (3rd Sorrow)', () => {
        const notIsolated = validateAbilityUse({ ability: '3rd Sorrow: Blade Without Witness', ap: 1, mana: 1 });
        expect(notIsolated.valid).toBe(true);
        expect(notIsolated.warnings.some((w) => /Isolated/.test(w))).toBe(true);

        const isolated = validateAbilityUse({
            ability: '3rd Sorrow: Blade Without Witness',
            ap: 1,
            mana: 1,
            enemiesWithin10ft: 2,
        });
        expect(isolated.valid).toBe(true);
        expect(isolated.warnings.some((w) => /Isolated/.test(w))).toBe(false);
    });

    it('Ninjutsu requires two free hands (Bunshin Tai no Jutsu)', () => {
        const busy = validateAbilityUse({ ability: 'Bunshin Tai no Jutsu', ap: 1, mana: 2, freeHands: 1 });
        expect(codes(busy)).toContain('NINJUTSU_FREE_HANDS');

        const free = validateAbilityUse({ ability: 'Bunshin Tai no Jutsu', ap: 1, mana: 2 });
        expect(free.valid).toBe(true);
    });

    it('Unarmed Strike must be made with an unarmed attack (Counter Stance)', () => {
        const armed = validateAbilityUse({ ability: 'Counter Stance', ap: 1 });
        expect(codes(armed)).toContain('UNARMED_STRIKE_REQUIRED');

        const unarmed = validateAbilityUse({ ability: 'Counter Stance', ap: 1, isUnarmedAttack: true });
        expect(unarmed.valid).toBe(true);
    });

    it('Summon caps at 2 active summons (Raise Undead)', () => {
        const full = validateAbilityUse({ ability: 'Raise Undead', ap: 2, activeSummonCount: 2 });
        expect(codes(full)).toContain('SUMMON_LIMIT');

        const room = validateAbilityUse({ ability: 'Raise Undead', ap: 2, activeSummonCount: 1 });
        expect(room.valid).toBe(true);
    });

    it('Prone: attacks without the Prone keyword cost +1 AP and RP (Bottle Smash is exempt)', () => {
        const exempt = validateAbilityUse({ ability: 'Bottle Smash', ap: 1, isProne: true });
        expect(exempt.valid).toBe(true);
        expect(exempt.effectiveCosts.ap).toBe(1);

        const penalized = validateAbilityUse({ ability: 'Fireball', ap: 3, isProne: true });
        expect(penalized.valid).toBe(true);
        expect(penalized.effectiveCosts.ap).toBe(3);
        expect(penalized.warnings.some((w) => /Prone/.test(w))).toBe(true);

        const broke = validateAbilityUse({ ability: 'Fireball', ap: 2, isProne: true });
        expect(codes(broke)).toContain('INSUFFICIENT_AP');
    });

    it('Line of Sight: targets need LoS unless the ability says otherwise', () => {
        const blocked = validateAbilityUse({ ability: 'Fireball', ap: 2, hasLineOfSight: false });
        expect(codes(blocked)).toContain('NO_LINE_OF_SIGHT');

        const clear = validateAbilityUse({ ability: 'Fireball', ap: 2 });
        expect(codes(clear)).not.toContain('NO_LINE_OF_SIGHT');

        registerCustomAbility({
            name: 'Test No LoS Strike',
            slug: 'test-no-los-strike',
            description: 'You strike at the target without line of sight.',
            apCost: 1,
        });
        const exempt = validateAbilityUse({ ability: 'Test No LoS Strike', ap: 1, hasLineOfSight: false });
        expect(exempt.valid).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Exclusivity categories
// ---------------------------------------------------------------------------

describe('ability-validator exclusivity categories', () => {
    it('surfaces the active Stance a new Stance would replace', () => {
        const result = validateAbilityUse({
            ability: 'Boundless Wind Stance',
            mana: 1,
            activeExclusiveAbilities: ['Counter Stance'],
        });
        expect(result.valid).toBe(true);
        expect(result.replacesExclusive).toEqual(['Counter Stance']);
        expect(result.warnings.some((w) => /Counter Stance/.test(w))).toBe(true);
    });

    it('does not report the ability itself as replaced', () => {
        const result = validateAbilityUse({
            ability: 'Boundless Wind Stance',
            mana: 1,
            activeExclusiveAbilities: ['Boundless Wind Stance'],
        });
        expect(result.replacesExclusive ?? []).toHaveLength(0);
    });

    it('keeps categories independent (a Song does not replace a Stance)', () => {
        const result = validateAbilityUse({
            ability: 'Inspiring Song',
            ap: 2,
            activeExclusiveAbilities: ['Counter Stance'],
        });
        expect(result.replacesExclusive ?? []).toHaveLength(0);
    });

    it('enforces Transformation and Domain the same way', () => {
        const transform = validateAbilityUse({
            ability: 'Cat Form',
            rp: 1,
            activeExclusiveAbilities: ['Dog Form'],
        });
        expect(transform.replacesExclusive).toEqual(['Dog Form']);

        const domain = validateAbilityUse({
            ability: 'Molten Domain',
            ap: 1,
            activeExclusiveAbilities: ['Blue Tide'],
        });
        expect(domain.replacesExclusive).toEqual(['Blue Tide']);
    });
});

// ---------------------------------------------------------------------------
// Corpus anchors (committed runtime catalog)
// ---------------------------------------------------------------------------

describe('ability-validator corpus anchors', () => {
    it('pins the keyword texts the validator branches on', () => {
        const pins: Array<[string, string]> = [
            ['opener', 'This ability can only be used as the first action in a turn. (Paying upkeep does not count as an action)'],
            ['active', 'You cannot use the Prepare action on this ability.'],
            ['isolated', 'If you have no allies within 10ft of you and at least 2 enemies (or 1 boss type enemy) within 10ft of you, you are considered Isolated.'],
            ['ninjutsu', 'This ability requires two free hands. You may wield Small weapon, Saboteur threaded dagger, One-handed thrown and Sets of Missiles weapons and still count as having your hand free.'],
            ['unarmed-strike', 'This ability must be made with an unarmed attack.'],
            ['prone', 'An ability with this keyword can be used while Prone with no penalty. All attacks without the Prone keyword cost +1 AP and RP while prone.'],
            ['circuit', 'The first time each combat you use an ability with this keyword, the mana cost is reduced by 1. Afterwards, this mana cost reduction is removed from all abilities with this keyword.'],
            ['secret-art', 'You can only use 1 ability with this keyword or with the Esoteric Art keyword per encounter.'],
            ['esoteric-art', 'You can only use 1 ability with this keyword or with the Secret Art keyword per encounter.'],
            ['miracle', 'A character may only cast 1 Miracle per encounter.'],
            ['stance', 'Only 1 Stance ability can be active at the same time.'],
            ['song', 'A character can only have 1 Song active at the same time.'],
            ['transformation', 'You can only have one transformation effect active at one time.'],
            ['domain', 'A domain area spell. Only one domain area may be active at a location at a time.'],
            ['rapid', 'This ability can be used more than once per turn.'],
            ['half-rapid', 'This ability may be used once on each creature every round.'],
        ];
        for (const [slug, text] of pins) {
            const keyword = findLyrianKeyword(slug);
            expect(keyword, `keyword ${slug} missing from the catalog`).toBeDefined();
            expect(keyword!.description).toBe(text);
        }
    });

    it('pins the Summon cap and the rulebook once-per-round text in the catalog', () => {
        const summon = findLyrianKeyword('summon');
        expect(summon).toBeDefined();
        expect(summon!.description).toContain('You can only have 2 summons active at the same time.');

        const lore = getLyrianCatalog().lore.find((entry) => /once per round limitation/i.test(entry.section));
        expect(lore).toBeDefined();
        expect(lore!.body).toContain('can only be used once per round');
        expect(lore!.body).toContain('Upgraded abilities count as the same ability');
        expect(lore!.body).toContain('Fireball 2 expends the usage of Fireball');
    });

    it('keeps flag derivations aligned with the keyword corpus', () => {
        const { trueAbilities } = getLyrianCatalog();
        expect(trueAbilities.filter((a) => a.flags.isRapid)).toHaveLength(32);
        expect(trueAbilities.filter((a) => a.keywords.includes('rapid'))).toHaveLength(32);
        expect(trueAbilities.filter((a) => a.flags.isHalfRapid)).toHaveLength(1);
        expect(trueAbilities.filter((a) => a.flags.isSecretArt)).toHaveLength(81);
        expect(trueAbilities.filter((a) => a.flags.isEsotericArt)).toHaveLength(0);
        expect(trueAbilities.filter((a) => a.flags.isMiracle)).toHaveLength(2);
    });
});
