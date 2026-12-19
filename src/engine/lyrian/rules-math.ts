/**
 * Lyrian Chronicles v0.13.3 general rules math.
 *
 * Pure functions centralizing the general modifier rules from the rulebook
 * ("General Rules", rulebook-0.13.3.md):
 *
 *   "Unless stated otherwise, always round down. Unless stated otherwise,
 *    apply flat effects before doubling or halving. Unless stated otherwise,
 *    effects from the same source or with the same name do not stack. A buff
 *    or debuff that does not have a specific name also does not stack with a
 *    buff/debuff that doesn't have a specific name and gives the same bonus.
 *    For example, a +1 Power bonus does not stack with other things that give
 *    a +1 Power bonus."
 *
 * Plus "Buffs, Debuffs and Conditions": same-name effects keep only the
 * highest value — "a +2 Power increase is considered the same effect as +1
 * Power increase and only the +2 would take effect" — and Temporary HP:
 * "only the higher number will take effect".
 *
 * No engine imports: consumed by combat (P6), abilities (P7) and character
 * sheet math. "LLM describes, engine validates" — these are the validation
 * primitives for every numeric modifier the engine applies.
 */

/** Flat bonus/penalty (points) vs multiplicative factor (2 = double, 0.5 = half, 1.25 = +25%). */
export type ModifierKind = 'flat' | 'multiplier';

/** A single numeric modifier, detached from its effect identity. */
export interface LyrianModifier {
    kind: ModifierKind;
    value: number;
}

// ---------------------------------------------------------------------------
// Rule 1 — "Unless stated otherwise, always round down."
// ---------------------------------------------------------------------------

/** Round down (floor, toward -Infinity — not toward zero). */
export function roundDown(value: number): number {
    return Math.floor(value);
}

/** Halving always rounds down: floor(value / 2). */
export function halve(value: number): number {
    return Math.floor(value / 2);
}

/** Scaling always rounds down: floor(value * multiplier). */
export function scale(value: number, multiplier: number): number {
    return Math.floor(value * multiplier);
}

// ---------------------------------------------------------------------------
// Rule 2 — "Unless stated otherwise, apply flat effects before doubling or halving."
// ---------------------------------------------------------------------------

/**
 * Apply modifiers to a base value: flat bonuses/penalties sum first, then
 * multiplicative factors compound (flats before doubling/halving), then the
 * result rounds down. Array order is irrelevant — `kind` decides the phase.
 */
export function applyModifiers(base: number, modifiers: readonly LyrianModifier[]): number {
    let flatSum = 0;
    let multiplierProduct = 1;
    for (const modifier of modifiers) {
        if (modifier.kind === 'flat') {
            flatSum += modifier.value;
        } else {
            multiplierProduct *= modifier.value;
        }
    }
    return Math.floor((base + flatSum) * multiplierProduct);
}

// ---------------------------------------------------------------------------
// Rule 3 — non-stacking buff/debuff deduplication
// ---------------------------------------------------------------------------

/**
 * One active buff/debuff entry.
 *
 * `target` names the stat/resource modified ('power', 'agility', 'hp', ...).
 * All dedup relations are target-scoped: a multi-stat ability package keeps
 * its highest bonus per stat instead of self-suppressing.
 *
 * `stackable: true` opts an unnamed generic modifier out of deduplication.
 *
 * `exclusiveGroup` marks canon at-most-one slots (the exclusivity keywords:
 * stance, song, transformation, enchantment, ...). Effects sharing a group do
 * not stack with each other even when named and sourced differently.
 */
export interface ModifierEffect extends LyrianModifier {
    /** Instance handle for logging; not a dedup key. */
    id?: string;
    /** Effect name (e.g. "Rage"). Same name + same target => one effect. */
    name?: string;
    /** Source identity (e.g. "iron-focus"). Same source + same target => one effect. */
    source?: string;
    /** Stat/resource modified, e.g. 'power'. */
    target: string;
    /** Explicit opt-in: unnamed generic modifiers with this flag always stack. */
    stackable?: boolean;
    /** At-most-one exclusivity slot, e.g. 'stance'. */
    exclusiveGroup?: string;
}

export type SuppressionReason =
    | 'exclusive-group'
    | 'same-name'
    | 'same-source'
    | 'unnamed-generic'
    /** Defensive fallback: family member reached only through chained links. */
    | 'same-effect-family';

export interface AppliedModifier extends ModifierEffect {
    /** Position in the input effects array (stable logging reference). */
    index: number;
}

export interface SuppressedModifier extends ModifierEffect {
    index: number;
    reason: SuppressionReason;
    /** Human-readable explanation for combat/sheet logs. */
    detail: string;
    /** The surviving effect that takes this one's place. */
    suppressedBy: { index: number; value: number };
}

export interface ModifierResolution {
    /** Effects that take effect, in input order. Feeds applyModifiers(base, applied). */
    applied: AppliedModifier[];
    /** Effects suppressed by deduplication, with reason and survivor. */
    suppressed: SuppressedModifier[];
    /** Sum of applied flat modifiers. */
    flatSum: number;
    /** Product of applied multiplier modifiers (1 when none). */
    multiplierProduct: number;
    /**
     * Final total: floor(flatSum * multiplierProduct) — flats before
     * multipliers, rounded down, with no base applied (equals
     * applyModifiers(0, applied)). Multiplier-only packages total 0 until
     * composed with a base: applyModifiers(base, resolution.applied).
     */
    total: number;
}

const REASON_PRIORITY: readonly SuppressionReason[] = [
    'exclusive-group',
    'same-name',
    'same-source',
    'unnamed-generic',
];

const REASON_PHRASE: Record<SuppressionReason, string> = {
    'exclusive-group': 'exclusive group allows only one effect',
    'same-name': 'same name does not stack',
    'same-source': 'same source does not stack',
    'unnamed-generic': 'unnamed generic modifiers giving the same bonus do not stack',
    'same-effect-family': 'chained same-name/same-source links form one non-stacking family',
};

function normalized(value: string): string {
    return value.trim().toLowerCase();
}

/** Unnamed-generic dedup buckets buffs and debuffs apart ("the same bonus"). */
function signBucket(value: number): 'buff' | 'debuff' {
    return value >= 0 ? 'buff' : 'debuff';
}

/**
 * Survivor severity for the non-stacking family (Ponytail #12). Flat effects
 * rank by magnitude. Multipliers rank by distance from the neutral 1: a buff
 * multiplier (> 1) is more severe the larger (2 beats 1.5), and a debuff
 * multiplier (< 1) is more severe the closer to 0 (0.25 beats 0.5 — a naive
 * Math.abs compared the two as 0.5 > 0.25 and kept the WEAKER slow).
 */
function survivorSeverity(effect: ModifierEffect): number {
    return effect.kind === 'flat'
        ? Math.abs(effect.value)
        : Math.abs(effect.value - 1);
}

function describeEffect(index: number, effect: ModifierEffect): string {
    const identity = effect.name
        ? `"${effect.name}"`
        : effect.source
          ? `source "${effect.source}"`
          : 'unnamed';
    const amount =
        effect.kind === 'multiplier'
            ? `x${effect.value}`
            : `${effect.value >= 0 ? '+' : ''}${effect.value}`;
    return `#${index} ${identity} ${amount} ${effect.kind} on ${effect.target}`;
}

/**
 * Highest-priority rule linking two effects into one non-stacking family, or
 * null when they stack. Priority: exclusive group > same name > same source >
 * unnamed generic (both unnamed, same target/kind/sign, neither stackable).
 */
function directRelation(a: ModifierEffect, b: ModifierEffect): SuppressionReason | null {
    if (normalized(a.target) !== normalized(b.target)) return null;
    if (
        a.exclusiveGroup && b.exclusiveGroup &&
        normalized(a.exclusiveGroup) === normalized(b.exclusiveGroup)
    ) {
        return 'exclusive-group';
    }
    if (a.name && b.name && normalized(a.name) === normalized(b.name)) return 'same-name';
    if (a.source && b.source && normalized(a.source) === normalized(b.source)) return 'same-source';
    if (
        !a.name && !b.name && !a.stackable && !b.stackable &&
        a.kind === b.kind && signBucket(a.value) === signBucket(b.value)
    ) {
        return 'unnamed-generic';
    }
    return null;
}

/** Most specific reason linking a suppressed effect to any family member. */
function suppressionReason(
    suppressedIndex: number,
    family: readonly number[],
    effects: readonly ModifierEffect[],
): SuppressionReason {
    const suppressed = effects[suppressedIndex]!;
    for (const reason of REASON_PRIORITY) {
        for (const other of family) {
            if (other === suppressedIndex) continue;
            if (directRelation(suppressed, effects[other]!) === reason) return reason;
        }
    }
    return 'same-effect-family';
}

/**
 * Resolve a set of active buff/debuff effects under the non-stacking rules:
 * same name, same source, or unnamed generic modifiers of the same bonus on
 * the same target keep only the most severe one (flat: highest magnitude;
 * multiplier: furthest from the neutral 1 — a 0.25 Slow beats a 0.5 Slow;
 * ties go to the first-applied effect).
 * Distinct named effects from distinct sources stack unless they share an
 * `exclusiveGroup`. Returns a structured breakdown (applied, suppressed +
 * reason, final total) for transparent combat/sheet logging.
 *
 * Relations are transitive within a target: A~B by name and B~C by source put
 * all three in one non-stacking family (union-find).
 */
export function resolveActiveModifiers(effects: readonly ModifierEffect[]): ModifierResolution {
    const count = effects.length;
    const parent: number[] = Array.from({ length: count }, (_, index) => index);

    const find = (index: number): number => {
        while (parent[index] !== index) {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        return index;
    };
    const union = (a: number, b: number): void => {
        const rootA = find(a);
        const rootB = find(b);
        if (rootA !== rootB) parent[rootB] = rootA;
    };

    for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
            if (directRelation(effects[i], effects[j])) union(i, j);
        }
    }

    const families = new Map<number, number[]>();
    for (let i = 0; i < count; i++) {
        const root = find(i);
        const family = families.get(root);
        if (family) family.push(i);
        else families.set(root, [i]);
    }

    const appliedIndexes: number[] = [];
    const suppressed: SuppressedModifier[] = [];

    for (const family of families.values()) {
        if (family.length === 1) {
            appliedIndexes.push(family[0]);
            continue;
        }
        // Survivor: most severe by kind (flat: highest magnitude; multiplier:
        // furthest from the neutral 1 — Ponytail #12); ties go to the
        // first-applied effect.
        let survivor = family[0];
        for (const index of family) {
            if (survivorSeverity(effects[index]) > survivorSeverity(effects[survivor])) {
                survivor = index;
            }
        }
        appliedIndexes.push(survivor);
        for (const index of family) {
            if (index === survivor) continue;
            const effect = effects[index];
            const survivorEffect = effects[survivor];
            const reason = suppressionReason(index, family, effects);
            suppressed.push({
                ...effect,
                index,
                reason,
                detail: `${REASON_PHRASE[reason]} — ${describeEffect(survivor, survivorEffect)} takes precedence.`,
                suppressedBy: { index: survivor, value: survivorEffect.value },
            });
        }
    }

    appliedIndexes.sort((a, b) => a - b);
    const applied: AppliedModifier[] = appliedIndexes.map(index => ({ ...effects[index], index }));
    suppressed.sort((a, b) => a.index - b.index);

    let flatSum = 0;
    let multiplierProduct = 1;
    for (const effect of applied) {
        if (effect.kind === 'flat') {
            flatSum += effect.value;
        } else {
            multiplierProduct *= effect.value;
        }
    }

    return {
        applied,
        suppressed,
        flatSum,
        multiplierProduct,
        total: applyModifiers(0, applied),
    };
}