/**
 * Lyrian Chronicles v0.13.3 — Attack & Defense Resolution pipeline tests (P6.5).
 *
 * Canon: rulebook-0.13.3.md § "Attacking & Defending":
 * - "Once you pick a target that matches these requirements, you roll the
 *   accuracy check... If it matches or surpasses the target's Evasion, the
 *   attack hits. Roll for damage... After seeing the damage, the defender may
 *   choose how they wish to react to the attack." (Dodge / Block / do nothing)
 * - "Light/Heavy attacks: These require an accuracy check that is 1d20 +
 *   Focus. Precise attacks: These require an accuracy check that is 1d20 +
 *   (Focus x 2)."
 * - Dodge: "Dodge increases the Evasion of a character by 13... Evasion =
 *   20 + Agility" (Rooted: 13 + Agility). Block: "Guard (Block) = 2 x
 *   Toughness + Armor Block Value. An attack against a character using Block
 *   automatically hits, regardless of what the accuracy check was."
 * - "Light attacks deal 2d4 + Power points of damage. Heavy attacks deal 4d6
 *   + (Power x 2) damage. If the attack is a melee attack made with a
 *   Two-Handed melee weapon, it deals 5d6 + (Power x 2) instead."
 * - "After the damage is rolled, any guard the defender has is subtracted from
 *   the damage. If the block action, or a similar sort of damage reducing
 *   action was used then this damage can be reduced to 0. Otherwise,
 *   regardless of how much guard the defender has, the attack will always do
 *   at least 1 point of damage. Damage resistance or damage reduction effects
 *   ... are applied after the guard has been applied and may still reduce
 *   damage to 0."
 * - Temporary HP: "subtracted before your actual hit points are" and "does not
 *   protect against 'On damage' effects".
 * - Critical Hits: "When an accuracy roll is made and the number rolled is a
 *   20 and the attack is a hit, the attack is a critical hit. A person taking
 *   the Block action cannot be critically hit. A critical hit deals maximum
 *   damage instead of rolling for the damage done. It also gains the
 *   half-pierce (ignores Guard unless the target Dodges or Blocks) effect."
 * - True damage: "not reduced by Guard or any other effect such as shields or
 *   temporary HP... ignores most forms of damage reduction, unless the damage
 *   reduction specifically states it works on true damage."
 * - "On Hit abilities take effect if the accuracy roll was successful,
 *   regardless of whether the attack did damage or not. On damage abilities
 *   take effect when you deal damage to the target. If the damage is reduced
 *   to 0, then the effect is negated."
 * - Keen (Katana): "You score a critical hit on a 19 or 20."
 *
 * Keywords (keywords.json / config/lyrian-v0.13.3-runtime.json, exact texts
 * pinned in the catalog describe block below): sure hit, lock on, lockstep,
 * full pierce, half pierce, pinpoint, block crush, crushing, shieldbreaker,
 * expose.
 *
 * HALF PIERCE — canon vs task brief: the task brief summarizes Half Pierce as
 * "halves Guard rounded down", but every canon source (keywords.json v0.13.3,
 * sheet-keywords.md, the 10 ability write-ups that inline the keyword text,
 * and the rulebook critical-hit line) says: "Half Pierce attacks ignore
 * Guard, unless the target takes the Block action or Dodge action." The
 * engine implements the canon text: a Half Pierce attack ignores Guard
 * entirely against a defender who neither Dodged nor Blocked.
 */
import {
    resolveLyrianAttack,
    type LyrianAttackResolverInput,
    type LyrianDefenseReaction,
} from '../../../src/engine/combat/lyrian-attack-resolver';
import { findLyrianKeyword } from '../../../src/content/lyrian-catalog';
import {
    aggregateConditionModifiers,
    type ActiveLyrianCondition,
} from '../../../src/engine/combat/lyrian-conditions';

// ---------------------------------------------------------------------------
// Fixtures — deterministic, derived-stats-consistent numbers
// ---------------------------------------------------------------------------

/** Light attacker: Power 4, Focus 3. Accuracy 1d20+3; damage 2d4+4. */
const ATTACKER = { power: 4, focus: 3, damageType: 'slashing' };
/**
 * Defender sheet values (Agility 5, Toughness 5, medium armor):
 * evasion 7+5=12; dodgeEvasion 20+5=25; guard equipment 1 + Toughness 5 = 6;
 * blockGuard 2x5 + 8 = 18.
 */
const DEFENDER = { evasion: 12, dodgeEvasion: 25, guard: 6, blockGuard: 18, hp: 40 };

/** Fixed d20 + fixed die sequence (cycled) for deterministic rolls. */
function fixedRolls(d20: number, ...dice: number[]) {
    let dieIndex = 0;
    return {
        rollD20: () => d20,
        rollDie: () => {
            const value = dice.length > 0 ? dice[dieIndex % dice.length] : 1;
            dieIndex += 1;
            return value;
        },
    };
}

function resolveInput(
    attackerOverrides: Partial<LyrianAttackResolverInput['attacker']> = {},
    defenderOverrides: Partial<LyrianAttackResolverInput['defender']> = {},
    extra: Partial<LyrianAttackResolverInput> = {},
): LyrianAttackResolverInput {
    return {
        attacker: { attackType: 'light', ...ATTACKER, ...attackerOverrides },
        defender: { ...DEFENDER, ...defenderOverrides },
        ...extra,
    };
}

/** Light attack, d20 12 (total 15 ≥ 12 hit), dice 3+2 → damage 9, guard 6 → 3. */
const BASE = { ...fixedRolls(12, 3, 2) };

// ---------------------------------------------------------------------------
// Accuracy checks
// ---------------------------------------------------------------------------

describe('accuracy checks', () => {
    it('light attack: 1d20 + Focus vs Evasion; matches or surpasses hits', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, BASE));
        expect(res.accuracy.rolled).toBe(true);
        expect(res.accuracy.roll).toBe(12);
        expect(res.accuracy.focusBonus).toBe(3);
        expect(res.accuracy.total).toBe(15);
        expect(res.accuracy.targetEvasion).toBe(12);
        expect(res.accuracy.hit).toBe(true);
        expect(res.onHit).toBe(true);
    });

    it('misses when the accuracy total is below Evasion', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(8, 3, 2)));
        expect(res.accuracy.total).toBe(11);
        expect(res.accuracy.hit).toBe(false);
        expect(res.onHit).toBe(false);
        expect(res.onDamage).toBe(false);
        expect(res.hpAfter).toBe(40);
    });

    it('precise attack doubles Focus for the accuracy check', () => {
        const res = resolveLyrianAttack(
            resolveInput({ attackType: 'precise' }, {}, fixedRolls(10, 3, 2)),
        );
        expect(res.accuracy.focusBonus).toBe(6);
        expect(res.accuracy.total).toBe(16);
        expect(res.accuracy.hit).toBe(true);
    });

    it('caller accuracy bonus is added to the check', () => {
        const miss = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(8, 3, 2)));
        expect(miss.accuracy.hit).toBe(false);
        const hit = resolveLyrianAttack(
            resolveInput({ accuracyBonus: 2 }, {}, fixedRolls(8, 3, 2)),
        );
        expect(hit.accuracy.accuracyBonus).toBe(2);
        expect(hit.accuracy.total).toBe(13);
        expect(hit.accuracy.hit).toBe(true);
    });

    it('dodge reaction compares the total against the boosted Dodge Evasion', () => {
        const miss = resolveLyrianAttack(
            resolveInput({}, {}, { ...BASE, reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(miss.accuracy.targetEvasion).toBe(25);
        expect(miss.accuracy.hit).toBe(false); // 15 < 25

        const hit = resolveLyrianAttack(
            resolveInput({ attackType: 'precise' }, {}, { ...fixedRolls(20, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(hit.accuracy.total).toBe(26); // 20 + 2x3
        expect(hit.accuracy.targetEvasion).toBe(25);
        expect(hit.accuracy.hit).toBe(true); // 26 >= 25
    });

    it('block reaction automatically hits regardless of the accuracy check', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...fixedRolls(1, 3, 2), reaction: 'block' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.total).toBe(4); // far below evasion
        expect(res.accuracy.hit).toBe(true);
        expect(res.accuracy.cause).toMatch(/block/i);
        expect(res.onHit).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Auto-hit keywords: Sure Hit, Lock On, Lockstep
// ---------------------------------------------------------------------------

describe('auto-hit keywords', () => {
    it('sure hit: no accuracy roll, always hits', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { sureHit: true } }, {}, { ...BASE, reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.rolled).toBe(false);
        expect(res.accuracy.roll).toBeNull();
        expect(res.accuracy.total).toBeNull();
        expect(res.accuracy.hit).toBe(true);
        // Sure Hit bypasses the dodge comparison entirely.
        expect(res.accuracy.cause).toMatch(/sure hit/i);
    });

    it('sure hit automatically misses against full cover', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { keywords: { sureHit: true } },
                { inFullCover: true },
                BASE,
            ),
        );
        expect(res.accuracy.hit).toBe(false);
        expect(res.onHit).toBe(false);
    });

    it('lock on: dodging defender is compared against base Evasion (dodge bonus ignored)', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { lockOn: true } }, {}, { ...fixedRolls(9, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.targetEvasion).toBe(12); // base evasion, not 25
        expect(res.accuracy.total).toBe(12);
        expect(res.accuracy.hit).toBe(true); // matches base evasion
    });

    it('lockstep: always matches the target base evasion when the target does not dodge', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { lockstep: true } }, {}, fixedRolls(1, 3, 2)),
        );
        expect(res.accuracy.total).toBe(4); // below evasion 12
        expect(res.accuracy.hit).toBe(true); // lockstep always matches
        expect(res.accuracy.cause).toMatch(/lockstep/i);
    });

    it('lockstep: the target may still dodge it like normal', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { lockstep: true } }, {}, { ...fixedRolls(20, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.targetEvasion).toBe(25);
        expect(res.accuracy.total).toBe(23); // 20 + 3 < 25
        expect(res.accuracy.hit).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Base damage rolls
// ---------------------------------------------------------------------------

describe('base damage rolls', () => {
    it('light: 2d4 + Power', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, BASE));
        expect(res.damageFormula).toBe('2d4 + Power');
        expect(res.diceCount).toBe(2);
        expect(res.diceSides).toBe(4);
        expect(res.diceRolls).toEqual([3, 2]);
        expect(res.powerBonus).toBe(4);
        expect(res.rolledDamage).toBe(9);
        expect(res.attackDamage).toBe(9);
    });

    it('heavy: 4d6 + (2 x Power)', () => {
        const res = resolveLyrianAttack(
            resolveInput({ attackType: 'heavy' }, {}, fixedRolls(12, 4, 4, 4, 4)),
        );
        expect(res.damageFormula).toBe('4d6 + (2 x Power)');
        expect(res.diceCount).toBe(4);
        expect(res.diceSides).toBe(6);
        expect(res.powerBonus).toBe(8);
        expect(res.rolledDamage).toBe(24);
    });

    it('two-handed melee heavy: 5d6 + (2 x Power)', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { attackType: 'heavy', isTwoHandedMelee: true },
                {},
                fixedRolls(12, 6, 6, 6, 6, 6),
            ),
        );
        expect(res.damageFormula).toBe('5d6 + (2 x Power)');
        expect(res.diceCount).toBe(5);
        expect(res.rolledDamage).toBe(38); // 30 + 8
    });

    it('precise: 2d4 + Power', () => {
        const res = resolveLyrianAttack(
            resolveInput({ attackType: 'precise' }, {}, fixedRolls(12, 3, 2)),
        );
        expect(res.damageFormula).toBe('2d4 + Power');
        expect(res.rolledDamage).toBe(9);
    });

    it('ability/item damage modifiers go through applyModifiers (flats before multipliers)', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { damageModifiers: [{ kind: 'flat', value: 2 }, { kind: 'multiplier', value: 2 }] },
                {},
                BASE,
            ),
        );
        // (5 dice + 4 power + 2 flat) x 2 = 22
        expect(res.rolledDamage).toBe(9);
        expect(res.attackDamage).toBe(22);
    });
});

// ---------------------------------------------------------------------------
// Caller-resolved weapon damage profiles (P8.4 -> resolver; Ponytail #1)
// ---------------------------------------------------------------------------

describe('caller-resolved weapon damage profiles', () => {
    it('improvised light: 2d4 with NO Power bonus', () => {
        const res = resolveLyrianAttack(resolveInput(
            {
                attackType: 'light',
                damageProfile: {
                    formula: '2d4', diceCount: 2, diceSides: 4,
                    powerMultiplier: 0, flatDamage: 0
                }
            },
            {},
            fixedRolls(12, 3, 2),
        ));
        expect(res.damageFormula).toBe('2d4');
        expect(res.diceRolls).toEqual([3, 2]);
        expect(res.powerBonus).toBe(0); // "2d4 (no power bonus)"
        expect(res.rolledDamage).toBe(5); // dice only
    });

    it('improvised heavy: 2d6 + Power', () => {
        const res = resolveLyrianAttack(resolveInput(
            {
                attackType: 'heavy',
                damageProfile: {
                    formula: '2d6 + Power', diceCount: 2, diceSides: 6,
                    powerMultiplier: 1, flatDamage: 0
                }
            },
            {},
            fixedRolls(12, 4, 4),
        ));
        expect(res.damageFormula).toBe('2d6 + Power');
        expect(res.powerBonus).toBe(4);
        expect(res.rolledDamage).toBe(12); // 8 dice + 4 Power
    });

    it('unproficient unarmed: flat 1 damage', () => {
        const res = resolveLyrianAttack(resolveInput(
            {
                attackType: 'light',
                damageProfile: {
                    formula: '1', diceCount: 0, diceSides: 0,
                    powerMultiplier: 0, flatDamage: 1
                }
            },
            {},
            fixedRolls(12),
        ));
        expect(res.damageFormula).toBe('1');
        expect(res.diceCount).toBe(0);
        expect(res.rolledDamage).toBe(1);
    });

    it('two-handed melee: 5d6 + (2 x Power) via the resolved profile', () => {
        const res = resolveLyrianAttack(resolveInput(
            {
                attackType: 'heavy',
                damageProfile: {
                    formula: '5d6 + (2 x Power)', diceCount: 5, diceSides: 6,
                    powerMultiplier: 2, flatDamage: 0
                }
            },
            {},
            fixedRolls(12, 6, 6, 6, 6, 6),
        ));
        expect(res.damageFormula).toBe('5d6 + (2 x Power)');
        expect(res.powerBonus).toBe(8);
        expect(res.rolledDamage).toBe(38); // 30 dice + 8 Power
    });

    it('a provided profile wins over the attack-type base profile', () => {
        // attackType 'heavy' would resolve the base 4d6 + (2 x Power); the
        // caller-resolved improvised heavy rule (2d6 + Power) wins instead.
        const res = resolveLyrianAttack(resolveInput(
            {
                attackType: 'heavy',
                damageProfile: {
                    formula: '2d6 + Power', diceCount: 2, diceSides: 6,
                    powerMultiplier: 1, flatDamage: 0
                }
            },
            {},
            fixedRolls(12, 5, 5),
        ));
        expect(res.diceCount).toBe(2);
        expect(res.diceSides).toBe(6);
        expect(res.diceRolls).toEqual([5, 5]);
        expect(res.rolledDamage).toBe(14); // 10 dice + 4 Power
    });
});

// ---------------------------------------------------------------------------
// Defender choice: guard, minimum-damage rules, Block Crush
// ---------------------------------------------------------------------------

describe('guard and the minimum-damage rules', () => {
    it('normal guard reduces damage but never below 1 when unblocked', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(12, 1, 1)));
        // damage 2+4=6, guard 6 -> 0 -> floor 1
        expect(res.attackDamage).toBe(6);
        expect(res.guard.value).toBe(6);
        expect(res.guard.applied).toBe(true);
        expect(res.guard.floor).toBe(1);
        expect(res.resistance.after).toBe(1);
        expect(res.hpAfter).toBe(39);
    });

    it('block: boosted Guard can reduce damage all the way to 0', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...BASE, reaction: 'block' as LyrianDefenseReaction }),
        );
        expect(res.guard.value).toBe(18); // 2 x Toughness + armor/shield block values
        expect(res.guard.floor).toBe(0);
        expect(res.resistance.after).toBe(0);
        expect(res.onHit).toBe(true);
        expect(res.onDamage).toBe(false); // "reduced to 0 negates"
        expect(res.hpAfter).toBe(40);
    });

    it('dodge does not change Guard: normal guard still applies (min 1)', () => {
        const res = resolveLyrianAttack(
            resolveInput({ attackType: 'precise' }, {}, { ...fixedRolls(19, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        // hit: 19 + 2x3 = 25 >= 25 (meets, and no crit — below 20).
        // Damage 9; normal guard 6, minus precise Pinpoint 3 => 3
        expect(res.guard.value).toBe(3);
        expect(res.guard.floor).toBe(1);
        expect(res.resistance.after).toBe(6);
    });

    it('block crush: ignores the additional Guard gained from the Block action', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { keywords: { blockCrush: true } },
                {},
                { ...BASE, reaction: 'block' as LyrianDefenseReaction },
            ),
        );
        expect(res.guard.value).toBe(6); // normal guard, not 18
        expect(res.guard.source).toMatch(/block crush/i);
        expect(res.resistance.after).toBe(3); // 9 - 6, block floor 0 does not bite
        expect(res.hpAfter).toBe(37);
    });
});

// ---------------------------------------------------------------------------
// Piercing & keyword flags
// ---------------------------------------------------------------------------

describe('piercing and keyword flags', () => {
    it('full pierce: guard cannot reduce the attack', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { fullPierce: true } }, {}, BASE),
        );
        expect(res.guard.value).toBe(0);
        expect(res.resistance.after).toBe(9);
        expect(res.hpAfter).toBe(31);
    });

    it('half pierce: ignores Guard unless the target takes Block or Dodge', () => {
        const none = resolveLyrianAttack(
            resolveInput({ keywords: { halfPierce: true } }, {}, BASE),
        );
        expect(none.guard.value).toBe(0);
        expect(none.resistance.after).toBe(9);

        // Dodge: Guard applies (min 1). Light attacker with Focus 6 to beat 25
        // (roll 19: 25 >= 25 meets, and no crit).
        const dodge = resolveLyrianAttack(
            resolveInput(
                { keywords: { halfPierce: true }, focus: 6 },
                {},
                { ...fixedRolls(19, 3, 2), reaction: 'dodge' as LyrianDefenseReaction },
            ),
        );
        expect(dodge.accuracy.hit).toBe(true); // 19 + 6 = 25 >= 25
        expect(dodge.guard.value).toBe(6);
        expect(dodge.resistance.after).toBe(3);

        // Block: Block Guard applies, floor 0.
        const block = resolveLyrianAttack(
            resolveInput(
                { keywords: { halfPierce: true } },
                {},
                { ...BASE, reaction: 'block' as LyrianDefenseReaction },
            ),
        );
        expect(block.guard.value).toBe(18);
        expect(block.resistance.after).toBe(0);
    });

    it('pinpoint: ignores Guard points equal to Focus, never below 0', () => {
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { pinpoint: true } }, {}, BASE),
        );
        expect(res.guard.value).toBe(3); // 6 - Focus 3
        expect(res.resistance.after).toBe(6);

        const low = resolveLyrianAttack(
            resolveInput({ keywords: { pinpoint: true } }, { guard: 2 }, BASE),
        );
        expect(low.guard.value).toBe(0); // cannot reduce guard below 0
        expect(low.resistance.after).toBe(9);
    });

    it('precise attacks implicitly have Pinpoint', () => {
        const res = resolveLyrianAttack(
            resolveInput({ attackType: 'precise' }, {}, fixedRolls(12, 3, 2)),
        );
        expect(res.guard.value).toBe(3); // 6 - Focus 3, no explicit keyword
    });

    it('crushing: an unblocked hit deals at least Power damage', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { keywords: { crushing: true }, power: 6 },
                {},
                fixedRolls(12, 1, 1),
            ),
        );
        // damage 2+6=8, guard 6 -> 2, Crushing floor = Power 6 (the resistance
        // step's own output stays 2; the floor shows in crushingMinimum/HP).
        expect(res.crushingMinimum).toBe(6);
        expect(res.resistance.after).toBe(2);
        expect(res.hpAfter).toBe(34);

        const blocked = resolveLyrianAttack(
            resolveInput(
                { keywords: { crushing: true }, power: 6 },
                {},
                { ...fixedRolls(12, 1, 1), reaction: 'block' as LyrianDefenseReaction },
            ),
        );
        expect(blocked.crushingMinimum).toBeNull(); // unblocked only
        expect(blocked.resistance.after).toBe(0);
    });

    it('shieldbreaker: double damage to shield/temp HP pools, carryover not doubled', () => {
        // Dice 4+4: damage 12, guard 6 -> 6; doubled to 12 against the pool.
        const res = resolveLyrianAttack(
            resolveInput({ keywords: { shieldbreaker: true } }, { tempHp: 10 }, fixedRolls(12, 4, 4)),
        );
        expect(res.pools.shieldbreaker).toBe(true);
        expect(res.pools.temp!.absorbed).toBe(10);
        expect(res.hpAfter).toBe(38); // carryover 2 hits HP undoubled
        expect(res.onDamage).toBe(true);

        const plain = resolveLyrianAttack(
            resolveInput({}, { tempHp: 10 }, fixedRolls(12, 4, 4)),
        );
        expect(plain.pools.temp!.absorbed).toBe(6); // no doubling: 6 absorbed
        expect(plain.hpAfter).toBe(40); // pool fully absorbs
    });

    it('shield HP pool absorbs damage before HP (shields first)', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, { shieldHp: 5 }, fixedRolls(12, 4, 4)),
        );
        // damage 12, guard 6 -> 6; shield absorbs 5, 1 carries to HP
        expect(res.pools.shield!.absorbed).toBe(5);
        expect(res.hpAfter).toBe(39);

        const broken = resolveLyrianAttack(
            resolveInput(
                { keywords: { shieldbreaker: true } },
                { shieldHp: 5, tempHp: 5 },
                fixedRolls(12, 4, 4),
            ),
        );
        // 12 doubled: shield 5 + temp 5 absorbed, 2 carryover
        expect(broken.pools.shield!.absorbed).toBe(5);
        expect(broken.pools.temp!.absorbed).toBe(5);
        expect(broken.hpAfter).toBe(38);
    });
});

// ---------------------------------------------------------------------------
// Critical hits
// ---------------------------------------------------------------------------

describe('critical hits', () => {
    it('natural 20 on a hitting roll crits: maximum dice + Half Pierce', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(20, 3, 2)));
        expect(res.critical).toBe(true);
        expect(res.critThreshold).toBe(20);
        // Maximum 2d4 damage, no dice rolled.
        expect(res.diceRolls).toEqual([]);
        expect(res.rolledDamage).toBe(12); // 8 + 4
        // Crit gains half-pierce: guard ignored vs a non-dodging/non-blocking target.
        expect(res.guard.value).toBe(0);
        expect(res.resistance.after).toBe(12);
        expect(res.hpAfter).toBe(28);
    });

    it('blocked attacks cannot critically hit', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...fixedRolls(20, 3, 2), reaction: 'block' as LyrianDefenseReaction }),
        );
        expect(res.critical).toBe(false);
        expect(res.diceRolls).toEqual([3, 2]); // normal roll
        expect(res.resistance.after).toBe(0);
    });

    it('natural 20 that misses (dodge) does not crit', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...fixedRolls(20, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.hit).toBe(false); // 23 < 25
        expect(res.critical).toBe(false);
        expect(res.onDamage).toBe(false);
    });

    it('crit against a dodging target: half-pierce does not ignore Guard', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { attackType: 'precise' },
                {},
                { ...fixedRolls(20, 3, 2), reaction: 'dodge' as LyrianDefenseReaction },
            ),
        );
        expect(res.critical).toBe(true); // 26 >= 25
        expect(res.rolledDamage).toBe(12); // max 2d4 + 4
        // Dodge: half-pierce keeps Guard; precise Pinpoint ignores Focus points.
        expect(res.guard.value).toBe(3); // 6 - 3
        expect(res.resistance.after).toBe(9); // 12 - 3
    });

    it('keen (katana): critical on 19 or 20', () => {
        const keen19 = resolveLyrianAttack(
            resolveInput({ keywords: { keen: true } }, {}, fixedRolls(19, 3, 2)),
        );
        expect(keen19.critThreshold).toBe(19);
        expect(keen19.critical).toBe(true);

        const plain19 = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(19, 3, 2)));
        expect(plain19.critThreshold).toBe(20);
        expect(plain19.critical).toBe(false);
    });

    it('expose lowers the crit threshold and stacks with keen', () => {
        const expose2 = resolveLyrianAttack(
            resolveInput({ keywords: { expose: 2 } }, {}, fixedRolls(18, 3, 2)),
        );
        expect(expose2.critThreshold).toBe(18);
        expect(expose2.critical).toBe(true);

        const expose2miss = resolveLyrianAttack(
            resolveInput({ keywords: { expose: 2 } }, {}, fixedRolls(17, 3, 2)),
        );
        expect(expose2miss.critical).toBe(false);

        const keenExpose = resolveLyrianAttack(
            resolveInput({ keywords: { keen: true, expose: 2 } }, {}, fixedRolls(17, 3, 2)),
        );
        expect(keenExpose.critThreshold).toBe(17); // 20 - 1 (keen) - 2 (expose)
        expect(keenExpose.critical).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Damage resistance / vulnerability / immunity / flat reduction
// ---------------------------------------------------------------------------

describe('resistance step', () => {
    it('resistance halves damage (round down) and can reduce it to 0', () => {
        // Dice 4+4: damage 12, guard 6 -> 6, halve -> 3.
        const res = resolveLyrianAttack(
            resolveInput({}, { resistances: ['slashing'] }, fixedRolls(12, 4, 4)),
        );
        expect(res.resistance.resistant).toBe(true);
        expect(res.resistance.after).toBe(3);

        const toZero = resolveLyrianAttack(
            resolveInput({}, { resistances: ['slashing'] }, fixedRolls(12, 1, 1)),
        );
        // damage 6 vs guard 6 -> floor 1 -> halve(1) = 0
        expect(toZero.resistance.after).toBe(0);
        expect(toZero.onDamage).toBe(false);
    });

    it('immunity ignores the damage entirely (hierarchical match)', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, { immunities: ['physical'] }, BASE), // slashing -> physical
        );
        expect(res.resistance.immune).toBe(true);
        expect(res.resistance.after).toBe(0);
        expect(res.onDamage).toBe(false);
    });

    it('vulnerability doubles damage', () => {
        // Dice 4+4: damage 12, guard 6 -> 6, doubled -> 12.
        const res = resolveLyrianAttack(
            resolveInput({}, { vulnerabilities: ['slashing'] }, fixedRolls(12, 4, 4)),
        );
        expect(res.resistance.vulnerable).toBe(true);
        expect(res.resistance.after).toBe(12);
    });

    it('flat damage reduction subtracts and floors at 0', () => {
        // Dice 4+4: damage 12, guard 6 -> 6, flat 4 -> 2.
        const res = resolveLyrianAttack(
            resolveInput({}, { damageReductions: [{ type: 'physical', amount: 4 }] }, fixedRolls(12, 4, 4)),
        );
        expect(res.resistance.flatReduction).toBe(4);
        expect(res.resistance.after).toBe(2);

        const zero = resolveLyrianAttack(
            resolveInput({}, { damageReductions: [{ type: 'physical', amount: 20 }] }, fixedRolls(12, 4, 4)),
        );
        expect(zero.resistance.after).toBe(0);
    });

    it('parent types match subtypes, never the reverse', () => {
        const acidOnEarthRes = resolveLyrianAttack(
            resolveInput({ damageType: 'acid' }, { resistances: ['earth'] }, BASE),
        );
        expect(acidOnEarthRes.resistance.resistant).toBe(true); // Earth(Acid) covered by Earth

        const earthOnAcidRes = resolveLyrianAttack(
            resolveInput({ damageType: 'earth' }, { resistances: ['acid'] }, BASE),
        );
        expect(earthOnAcidRes.resistance.resistant).toBe(false); // Earth(Acid) does not cover Earth
    });
});

// ---------------------------------------------------------------------------
// True damage
// ---------------------------------------------------------------------------

describe('true damage', () => {
    it('ignores Guard, resistance and Temp HP', () => {
        const res = resolveLyrianAttack(
            resolveInput(
                { damageType: 'true' },
                { tempHp: 10, resistances: ['slashing'] },
                BASE,
            ),
        );
        expect(res.resistance.trueDamage).toBe(true);
        expect(res.guard.applied).toBe(false);
        expect(res.resistance.resistant).toBe(false); // 'slashing' does not match true
        expect(res.pools.temp).toBeNull(); // temp HP bypassed
        expect(res.hpAfter).toBe(31); // full 9 to HP
    });

    it('only a true modifier works on true damage', () => {
        const res = resolveLyrianAttack(
            resolveInput({ damageType: 'true' }, { resistances: ['true'] }, BASE),
        );
        expect(res.resistance.resistant).toBe(true);
        expect(res.resistance.after).toBe(4); // halve(9)
    });
});

// ---------------------------------------------------------------------------
// Temporary HP, HP deduction, on-hit/on-damage flags
// ---------------------------------------------------------------------------

describe('temp HP and HP deduction', () => {
    it('temp HP absorbs damage before HP and does not suppress onDamage', () => {
        // Dice 4+4: damage 12, guard 6 -> 6; temp HP 5 absorbs 5, 1 carries to HP.
        const res = resolveLyrianAttack(
            resolveInput({}, { tempHp: 5 }, fixedRolls(12, 4, 4)),
        );
        expect(res.pools.temp!.absorbed).toBe(5);
        expect(res.pools.temp!.after).toBe(0);
        expect(res.hpAfter).toBe(39);
        expect(res.hpLost).toBe(1);
        expect(res.onDamage).toBe(true); // "even if you only lost temporary HP"
    });

    it('a character reduced to 0 HP or lower is Downed', () => {
        // Dice 4+4: damage 12, guard 6 -> 6; hp 3 - 6 = -3, no floor.
        const res = resolveLyrianAttack(resolveInput({}, { hp: 3 }, fixedRolls(12, 4, 4)));
        expect(res.hpAfter).toBe(-3);
        expect(res.hpLost).toBe(6);
        expect(res.downed).toBe(true);
    });

    it('onHit fires for auto-hits even when no damage is dealt', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...BASE, reaction: 'block' as LyrianDefenseReaction }),
        );
        expect(res.onHit).toBe(true);
        expect(res.onDamage).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Purity, determinism, breakdown
// ---------------------------------------------------------------------------

describe('resolver mechanics', () => {
    it('is pure: the input object is not mutated', () => {
        const input = resolveInput({}, { tempHp: 5 }, BASE);
        const before = JSON.parse(JSON.stringify(input));
        resolveLyrianAttack(input);
        expect(JSON.parse(JSON.stringify(input))).toEqual(before);
    });

    it('is deterministic under a seed', () => {
        const a = resolveLyrianAttack(resolveInput({}, {}, { seed: 'p6-5-seed' }));
        const b = resolveLyrianAttack(resolveInput({}, {}, { seed: 'p6-5-seed' }));
        expect(a).toEqual(b);
        expect(a.accuracy.roll).toBeGreaterThanOrEqual(1);
        expect(a.accuracy.roll).toBeLessThanOrEqual(20);
        for (const die of a.diceRolls) {
            expect(die).toBeGreaterThanOrEqual(1);
            expect(die).toBeLessThanOrEqual(6);
        }
    });

    it('emits a full step-by-step breakdown', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, BASE));
        expect(Array.isArray(res.breakdown)).toBe(true);
        expect(res.breakdown.length).toBeGreaterThan(3);
        expect(res.breakdown.some((line) => /accuracy|attack roll/i.test(line))).toBe(true);
        expect(res.breakdown.some((line) => /damage/i.test(line))).toBe(true);
        expect(res.breakdown.some((line) => /guard/i.test(line))).toBe(true);
        expect(res.breakdown.some((line) => /hp/i.test(line))).toBe(true);
    });

    it('a miss reports the rolled damage but deals none', () => {
        const res = resolveLyrianAttack(
            resolveInput({}, {}, { ...fixedRolls(8, 3, 2), reaction: 'dodge' as LyrianDefenseReaction }),
        );
        expect(res.accuracy.hit).toBe(false);
        expect(res.rolledDamage).toBe(9); // damage is rolled for transparency
        expect(res.resistance.after).toBe(0);
        expect(res.hpAfter).toBe(40);
        expect(res.onHit).toBe(false);
        expect(res.onDamage).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Catalog keyword texts (the exact strings the task told us to verify)
// ---------------------------------------------------------------------------

describe('runtime catalog keyword texts', () => {
    const expectDescription = (slug: string, ...fragments: string[]) => {
        const keyword = findLyrianKeyword(slug);
        expect(keyword, `keyword ${slug} in runtime catalog`).toBeDefined();
        for (const fragment of fragments) {
            expect(keyword!.description).toContain(fragment);
        }
    };

    it('pins the exact v0.13.3 keyword definitions used by the resolver', () => {
        expectDescription(
            'sure-hit',
            'always hit and do not require an accuracy roll',
            'automatically miss against targets with full cover',
        );
        expectDescription('lock-on', 'ignore the bonus from dodge');
        expectDescription(
            'lockstep',
            'always matches the target',
            'base evasion',
            'may still dodge it like normal',
        );
        expectDescription('full-pierce', 'cannot be reduced by guard');
        expectDescription(
            'half-pierce',
            'ignore Guard, unless the target takes the Block action or Dodge action',
        );
        expectDescription(
            'pinpoint',
            'points of the target',
            'guard equal to your Focus',
            'Cannot reduce guard below 0',
        );
        expectDescription(
            'block-crush',
            'ignore any additional Guard gained from the Block action',
        );
        expectDescription(
            'crushing',
            'unblocked hit',
            'minimum damage equal to your Power',
        );
        expectDescription(
            'shieldbreaker',
            'double damage to the HP of Shields and Temporary HP',
            'carryover damage is not doubled',
        );
        expectDescription(
            'expose',
            'crit threshold is reduced by the expose value',
            '20→19',
            'removed once the target is critically hit',
        );
        // Keen is a weapon property (Katana), not a catalog keyword.
        expect(findLyrianKeyword('keen')).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// P6.9 condition modifiers on attack resolution (H3-09)
// ---------------------------------------------------------------------------
//
// aggregateConditionModifiers was dead in production (tests only). The
// resolver now consumes the aggregate via attacker/defender.conditionModifiers
// (caller-aggregated): Soaked, Stagger, Sunder, Blinded, Expose — plus the
// adjacent attack-relevant fields (Sickened/Calcification stat mods,
// Illumination bonus, Offstep) — actually modify combat resolution.

const conditionMods = (conditions: ActiveLyrianCondition[]) => aggregateConditionModifiers(conditions);

describe('P6.9 condition modifiers on attack resolution (H3-09)', () => {
    it('Blinded attacker: -X accuracy penalty (can flip the hit)', () => {
        const control = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(10, 3, 2)));
        expect(control.accuracy.total).toBe(13); // 10 + Focus 3
        expect(control.accuracy.hit).toBe(true); // 13 >= 12

        const blinded = resolveLyrianAttack(resolveInput(
            { conditionModifiers: conditionMods([{ id: 'blinded', value: 2 }]) },
            {},
            fixedRolls(10, 3, 2),
        ));
        expect(blinded.accuracy.accuracyPenalty).toBe(2);
        expect(blinded.accuracy.total).toBe(11); // 10 + 3 - 2
        expect(blinded.accuracy.hit).toBe(false); // 11 < 12
    });

    it('Blinded 5+ attacker: loses Sure Hit (rolls instead)', () => {
        const sureHit = resolveLyrianAttack(resolveInput({ keywords: { sureHit: true } }, {}, fixedRolls(10, 3, 2)));
        expect(sureHit.accuracy.rolled).toBe(false);
        expect(sureHit.accuracy.hit).toBe(true);

        const blinded = resolveLyrianAttack(resolveInput(
            { keywords: { sureHit: true }, conditionModifiers: conditionMods([{ id: 'blinded', value: 5 }]) },
            {},
            fixedRolls(10, 3, 2),
        ));
        expect(blinded.accuracy.rolled).toBe(true); // "cannot gain Sure Hit"
        expect(blinded.accuracy.roll).toBe(10);
        expect(blinded.accuracy.hit).toBe(false); // 10 + 3 - 5 = 8 < 12
    });

    it('Sickened attacker: Power/Focus "treated as 1 lower"', () => {
        const result = resolveLyrianAttack(resolveInput(
            { conditionModifiers: conditionMods([{ id: 'sickened', value: 0 }]) },
            {},
            fixedRolls(12, 3, 2),
        ));
        expect(result.accuracy.focusBonus).toBe(2); // Focus 3 - 1
        expect(result.powerBonus).toBe(3);          // Power 4 - 1
        expect(result.rolledDamage).toBe(8);        // dice 3+2 + Power 3
        expect(result.accuracy.total).toBe(14);     // 12 + 2 >= 12 hit
    });

    it('Stagger defender: evasion reduced by X', () => {
        const control = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(8, 3, 2)));
        expect(control.accuracy.hit).toBe(false); // 11 < 12

        const staggered = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'stagger', value: 3 }]) },
            fixedRolls(8, 3, 2),
        ));
        expect(staggered.accuracy.targetEvasion).toBe(9); // 12 - 3
        expect(staggered.accuracy.hit).toBe(true);       // 11 >= 9
    });

    it('Sunder defender: guard reduced by X; Petrify: +10 guard', () => {
        const control = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(12, 3, 2)));
        expect(control.hpLost).toBe(3); // damage 9 - guard 6

        const sundered = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'sunder', value: 3 }]) },
            fixedRolls(12, 3, 2),
        ));
        expect(sundered.guard.value).toBe(3); // 6 - 3
        expect(sundered.guard.source).toContain('guard delta -3');
        expect(sundered.hpLost).toBe(6); // 9 - 3

        const petrified = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'petrify', value: 0 }]) },
            fixedRolls(12, 3, 2),
        ));
        expect(petrified.guard.value).toBe(16); // 6 + 10
        expect(petrified.hpLost).toBe(1);       // 9 - 16 -> unblocked floor 1
    });

    it('Petrify defender: all attacks automatically hit; the accuracy roll stays live (A4)', () => {
        // Control: the same low roll misses.
        const control = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(1, 3, 2)));
        expect(control.accuracy.hit).toBe(false); // 1 + Focus 3 = 4 < 12

        // "Petrify: +10 Guard; usable as cover; all attacks against you
        // automatically hit."
        const petrified = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'petrify', value: 0 }]) },
            fixedRolls(1, 3, 2),
        ));
        expect(petrified.accuracy.hit).toBe(true);
        expect(petrified.accuracy.cause).toContain('petrif');

        // "When an accuracy roll is made and the number rolled is a 20 and
        // the attack is a hit, the attack is a critical hit." — the fix keeps
        // the roll, so a natural 20 is still a crit.
        const crit = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'petrify', value: 0 }]) },
            fixedRolls(20, 3, 2),
        ));
        expect(crit.accuracy.hit).toBe(true);
        expect(crit.critical).toBe(true); // natural 20 >= threshold 20
    });

    it('Expose defender: crit threshold reduced (stacks with the Expose keyword)', () => {
        const control = resolveLyrianAttack(resolveInput({}, {}, fixedRolls(19, 3, 2)));
        expect(control.critThreshold).toBe(20);
        expect(control.critical).toBe(false);

        const exposed = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'expose', value: 2 }]) },
            fixedRolls(19, 3, 2),
        ));
        expect(exposed.critThreshold).toBe(18); // 20 - 2
        expect(exposed.critical).toBe(true);    // natural 19 >= 18
    });

    it('Soaked defender: +X damage taken from matching (lightning) type only', () => {
        const soaked = conditionMods([{ id: 'soaked', value: 2 }]);
        const lightning = resolveLyrianAttack(resolveInput(
            { damageType: 'lightning' },
            { conditionModifiers: soaked },
            fixedRolls(12, 3, 2),
        ));
        const slashing = resolveLyrianAttack(resolveInput(
            { damageType: 'slashing' },
            { conditionModifiers: soaked },
            fixedRolls(12, 3, 2),
        ));
        expect(lightning.resistance.incomingBonus).toBe(2);
        expect(slashing.resistance.incomingBonus).toBe(0);
        expect(lightning.hpLost).toBe(5); // 9 - guard 6 + soaked 2
        expect(slashing.hpLost).toBe(3); // unaffected
    });

    it('Illumination defender: +X accuracy to attacks against it', () => {
        const result = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'illumination', value: 2 }]) },
            fixedRolls(8, 3, 2),
        ));
        expect(result.accuracy.accuracyBonus).toBe(2);
        expect(result.accuracy.total).toBe(13); // 8 + Focus 3 + 2
    });

    it('Offstep defender: attack always matches base evasion', () => {
        const result = resolveLyrianAttack(resolveInput(
            {},
            { conditionModifiers: conditionMods([{ id: 'offstep', value: 0 }]) },
            fixedRolls(5, 3, 2),
        ));
        expect(result.accuracy.hit).toBe(true); // 8 < 12 would miss
        expect(result.accuracy.cause).toContain('offstep');
    });
});

// ---------------------------------------------------------------------------
// Wound Injury incoming damage (H2-18)
// ---------------------------------------------------------------------------

describe('Wound Injury incoming damage (RB L941)', () => {
    it('adds the defender incoming damage bonus after resistance', () => {
        const res = resolveLyrianAttack(resolveInput({}, { incomingDamageBonus: 1 }, BASE));
        // Baseline: 2d4(3+2) + Power 4 = 9, guard 6 → 3. Wound: +1 → 4.
        expect(res.resistance.after).toBe(3);
        expect(res.hpLost).toBe(4);
        expect(res.hpAfter).toBe(36);
        expect(res.breakdown.join('\n')).toContain('Wound Injury: +1 incoming damage');
    });

    it('no bonus by default; a miss takes no wound damage', () => {
        const res = resolveLyrianAttack(resolveInput({}, {}, BASE));
        expect(res.hpLost).toBe(3);
        expect(res.hpAfter).toBe(37);
        const miss = resolveLyrianAttack(resolveInput({}, { incomingDamageBonus: 1 }, fixedRolls(8, 3, 2)));
        expect(miss.accuracy.hit).toBe(false);
        expect(miss.hpLost).toBe(0);
        expect(miss.hpAfter).toBe(40);
    });
});

import seedrandom from 'seedrandom';
// ---------------------------------------------------------------------------
// Seeded RNG threading (fix(rng)) — accuracy d20 + damage dice ride the
// injected [0,1) roller (one shared stream). rollD20/rollDie > random > seed.
// ---------------------------------------------------------------------------
describe('seeded RNG threading — random roller (fix(rng))', () => {
  it('accuracy + damage dice replay deterministically from the same raw roller seed', () => {
    const run = () => resolveLyrianAttack(resolveInput({}, {}, { random: seedrandom('atk-rng') }));
    const a = run();
    const b = run();
    expect(a.accuracy.roll).toBe(b.accuracy.roll);
    expect(a.diceRolls).toEqual(b.diceRolls);
    expect(a.rolledDamage).toBe(b.rolledDamage);
  });

  it('rides the injected roller, never Math.random, and outranks seed', () => {
    const spy = vi.spyOn(Math, 'random');
    // floor(0.5 * 20) + 1 = 11; light attack 2d4 -> floor(0.5 * 4) + 1 = 3.
    const fixed = resolveLyrianAttack(resolveInput({}, {}, { random: () => 0.5 }));
    expect(fixed.accuracy.roll).toBe(11);
    expect(fixed.diceRolls).toEqual([3, 3]);
    expect(resolveLyrianAttack(resolveInput({}, {}, { random: () => 0.5, seed: 'ignored' })).accuracy.roll).toBe(11);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rollD20/rollDie outrank the injected roller', () => {
    const forced = resolveLyrianAttack(resolveInput({}, {}, { ...BASE, random: () => 0.5 }));
    expect(forced.accuracy.roll).toBe(12);
    expect(forced.diceRolls).toEqual([3, 2]);
  });
});
