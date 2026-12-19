/**
 * Lyrian Chronicles v0.13.3 — Contact Poisons engine tests (P8.6).
 *
 * Canon: rulebook-0.13.3.md § "Poisons":
 * - "Poisons listed as contact poisons may be applied to a weapon by spending
 *   1 AP."
 * - "Each poison has a set duration and a fixed number of hits it lasts."
 * - "Poison is only inflicted when damage is dealt and no 'hits' are consumed
 *   when an attack fails to deal damage through things such as block."
 * - "If the attack hits multiple targets at the same time, the poison is still
 *   only applied to 1 target but you may choose which one."
 * - "Poison may be applied to melee weapons as normal. If applying it to a
 *   ranged weapon, you are considered to be applying it to the ammunition (if
 *   applicable) instead. You cannot apply poison to a Wand."
 * - "A person may suffer the effects of the same poison multiple times,
 *   depending on the poison type. However, any negative statuses applied by
 *   poison do not stack unless stated otherwise."
 *
 * Item canon (config/lyrian-v0.13.3-runtime.json, Alchemy/Poison items):
 * - Weak Spider Poison: "Lasts 2 hits or 1 minute (6 rounds)."
 * - Mage's Blood: "Lasts 1 hit or 1 minute (6 rounds)."
 */
import {
  CONTACT_POISON_AP_COST,
  applyContactPoison,
  onPoisonedAttackResolved,
  tickPoisonDuration,
  type LyrianContactPoisonDef,
  type LyrianPoisonCoating,
  type LyrianPoisonWeaponTarget,
} from '../../../src/engine/lyrian/poisons';

/** Weak Spider Poison — "Lasts 2 hits or 1 minute (6 rounds)". */
const weakSpiderPoison: LyrianContactPoisonDef = {
  id: 'weak-spider-poison',
  name: 'Weak Spider Poison',
  durationRounds: 6,
  hits: 2,
};

/** Mage's Blood — "Lasts 1 hit or 1 minute (6 rounds)". */
const mageBloodPoison: LyrianContactPoisonDef = {
  id: 'mage-s-blood',
  name: "Mage's Blood",
  durationRounds: 6,
  hits: 1,
};

const MELEE_WEAPON: LyrianPoisonWeaponTarget = { id: 'longsword-1', group: 'light_sword' };

/** Coat the test longsword (or override weapon/poison/AP/existing coating). */
const coatWeapon = (
  weapon: LyrianPoisonWeaponTarget = MELEE_WEAPON,
  poison: LyrianContactPoisonDef = weakSpiderPoison,
  actorAp = CONTACT_POISON_AP_COST,
  existingCoating?: LyrianPoisonCoating,
) => applyContactPoison({ weapon, poison, actorAp, existingCoating });

describe('applyContactPoison', () => {
  it('costs 1 AP and coats a melee weapon with the poison duration and hits', () => {
    expect(CONTACT_POISON_AP_COST).toBe(1);
    expect(coatWeapon()).toEqual({
      weaponId: 'longsword-1',
      weaponGroup: 'light_sword',
      isRanged: false,
      poisonId: 'weak-spider-poison',
      poisonName: 'Weak Spider Poison',
      durationRounds: 6,
      remainingHits: 2,
      appliedToTargets: [],
    });
  });

  it('marks ranged weapons so the coating rides the ammunition', () => {
    const coating = coatWeapon({ id: 'arrow-1', group: 'bow' });
    expect(coating.isRanged).toBe(true);
    expect(coating.weaponId).toBe('arrow-1');
  });

  it('rejects Wands with an actionable error', () => {
    expect(() => coatWeapon({ id: 'wand-1', group: 'wand' })).toThrow(
      /cannot be applied to a Wand[\s\S]*melee weapon or ranged ammunition/,
    );
  });

  it('rejects when the actor cannot pay the 1 AP cost', () => {
    expect(() =>
      applyContactPoison({ weapon: MELEE_WEAPON, poison: weakSpiderPoison, actorAp: 0 }),
    ).toThrow(/costs 1 AP/);
  });

  it('validates the poison definition', () => {
    expect(() =>
      applyContactPoison({
        weapon: MELEE_WEAPON,
        poison: { ...weakSpiderPoison, hits: 0 },
        actorAp: 1,
      }),
    ).toThrow(/at least 1 hit/);
    expect(() =>
      applyContactPoison({
        weapon: MELEE_WEAPON,
        poison: { ...weakSpiderPoison, durationRounds: 0 },
        actorAp: 1,
      }),
    ).toThrow(/duration/);
  });

  it('replaces any existing coating on the same weapon instead of stacking', () => {
    let coating = coatWeapon(); // Weak Spider (2 hits)
    coating = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 4,
      targetsHit: ['goblin-1'],
    }).coating!;
    expect(coating.remainingHits).toBe(1);
    expect(coating.appliedToTargets).toEqual(['goblin-1']);

    // Re-coat the same weapon with Mage's Blood: full replacement, no carry-over.
    const replaced = coatWeapon(MELEE_WEAPON, mageBloodPoison, 1, coating);
    expect(replaced).toEqual({
      weaponId: 'longsword-1',
      weaponGroup: 'light_sword',
      isRanged: false,
      poisonId: 'mage-s-blood',
      poisonName: "Mage's Blood",
      durationRounds: 6,
      remainingHits: 1,
      appliedToTargets: [],
    });
  });

  it('rejects a coating recorded on a different weapon', () => {
    const other = coatWeapon({ id: 'dagger-1', group: 'small' });
    expect(() => coatWeapon(MELEE_WEAPON, weakSpiderPoison, 1, other)).toThrow(/dagger-1/);
  });

  it('rejects unknown weapon groups', () => {
    expect(() =>
      applyContactPoison({
        weapon: { id: 'w-1', group: 'greatsword' } as unknown as LyrianPoisonWeaponTarget,
        poison: weakSpiderPoison,
        actorAp: 1,
      }),
    ).toThrow(/Unknown Lyrian weapon group/);
  });
});

describe('onPoisonedAttackResolved', () => {
  it('consumes one hit charge and applies the status to the damaged target', () => {
    const coating = coatWeapon();
    const before = JSON.parse(JSON.stringify(coating)) as LyrianPoisonCoating;
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 5,
      targetsHit: ['goblin-1'],
    });
    expect(result.hitConsumed).toBe(true);
    expect(result.targetId).toBe('goblin-1');
    expect(result.statusApplied).toBe(true);
    expect(result.coating).toEqual({ ...coating, remainingHits: 1, appliedToTargets: ['goblin-1'] });
    // Pure engine: the input coating is never mutated.
    expect(coating).toEqual(before);
  });

  it('preserves charges and inflicts nothing when a blocked attack deals 0 damage', () => {
    const coating = coatWeapon();
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 0,
      targetsHit: ['goblin-1'],
    });
    expect(result.hitConsumed).toBe(false);
    expect(result.statusApplied).toBe(false);
    expect(result.targetId).toBeNull();
    // "no 'hits' are consumed when an attack fails to deal damage"
    expect(result.coating).toEqual(coating);
  });

  it('poisons the chosen target of an AoE attack', () => {
    const coating = coatWeapon();
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 3,
      targetsHit: ['goblin-1', 'goblin-2', 'goblin-3'],
      chosenAoETargetId: 'goblin-2',
    });
    expect(result.targetId).toBe('goblin-2');
    expect(result.coating?.appliedToTargets).toEqual(['goblin-2']);
  });

  it('defaults an AoE attack to the first damaged target', () => {
    const coating = coatWeapon();
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 3,
      targetsHit: ['goblin-2', 'goblin-1'],
    });
    expect(result.targetId).toBe('goblin-2');
  });

  it('does not stack the poison status on a target it already reached', () => {
    let coating = coatWeapon(); // Weak Spider: 2 hits
    const first = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 4,
      targetsHit: ['goblin-1'],
    });
    expect(first.statusApplied).toBe(true);
    coating = first.coating!;

    const second = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 4,
      targetsHit: ['goblin-1'],
    });
    expect(second.statusApplied).toBe(false); // same coating, same target: no stack
    expect(second.hitConsumed).toBe(true); // damage was still dealt -> charge consumed
    expect(second.targetId).toBe('goblin-1');
    expect(second.coating).toBeNull(); // last charge gone -> coating cleared
  });

  it('still inflicts the status on a different target', () => {
    // 3 hits so the coating survives the second resolution.
    let coating = coatWeapon(MELEE_WEAPON, { ...weakSpiderPoison, hits: 3 });
    coating = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 4,
      targetsHit: ['goblin-1'],
    }).coating!;
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 4,
      targetsHit: ['goblin-2'],
    });
    expect(result.statusApplied).toBe(true);
    expect(result.coating?.appliedToTargets).toEqual(['goblin-1', 'goblin-2']);
  });

  it('clears the coating when the last hit charge is consumed', () => {
    const coating = coatWeapon(MELEE_WEAPON, mageBloodPoison); // 1 hit
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 7,
      targetsHit: ['goblin-1'],
    });
    expect(result.statusApplied).toBe(true);
    expect(result.coating).toBeNull();
  });

  it('consumes a charge even when no target id is reported', () => {
    const coating = coatWeapon();
    const result = onPoisonedAttackResolved({
      coating,
      actualDamageDealt: 5,
      targetsHit: [],
    });
    expect(result.hitConsumed).toBe(true);
    expect(result.statusApplied).toBe(false);
    expect(result.targetId).toBeNull();
    expect(result.coating?.remainingHits).toBe(1);
  });
});

describe('tickPoisonDuration', () => {
  it('decrements the remaining duration each round', () => {
    let coating = coatWeapon(); // 6 rounds ("1 minute (6 rounds)")
    expect(tickPoisonDuration(coating)!.durationRounds).toBe(5);
    coating = tickPoisonDuration(coating)!;
    expect(tickPoisonDuration(coating)!.durationRounds).toBe(4);
    expect(tickPoisonDuration(coating)!.remainingHits).toBe(2); // time does not touch hits
  });

  it('expires the coating when the duration runs out', () => {
    let coating = coatWeapon();
    for (let i = 0; i < 5; i++) {
      coating = tickPoisonDuration(coating)!; // 6 -> 1
    }
    expect(coating.durationRounds).toBe(1);
    expect(tickPoisonDuration(coating)).toBeNull(); // 1 -> 0: expired
  });

  it('clears an already depleted coating', () => {
    const depleted = { ...coatWeapon(), remainingHits: 0 };
    expect(tickPoisonDuration(depleted)).toBeNull();
  });
});