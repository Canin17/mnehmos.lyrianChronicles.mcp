/**
 * P2.1 — Lyrian Chronicles v0.13.3 hierarchical damage types.
 *
 * Canon: rulebook-0.13.3.md § "Damage Types" and § "True damage":
 * - Main damage types may have subtypes. Resistance/immunity to a MAIN type
 *   applies to every subtype of that type, but never the reverse
 *   ("A character with Earth immunity is also immune to Earth(Acid) damage.
 *      However, a character with Earth(Acid) immunity is not immune to Earth
 *      damage.").
 * - True damage is not reduced by Guard, shields, temporary HP, or most
 *   damage reduction/resistance, unless the effect explicitly works on true
 *   damage.
 */
import {
    LyrianDamageTypeSchema,
    LyrianDamageCategorySchema,
    LyrianDamageTypeArray,
    DAMAGE_TYPE_PARENT,
    getDamageCategory,
    isTrueDamage,
    isBypassedByTrueDamage,
    matchesDamageType,
    LEGACY_5E_TO_LYRIAN_DAMAGE,
} from '../../src/schema/damage';

const ALL_LYRIAN_TYPES = [
    // Physical
    'physical', 'slashing', 'piercing', 'bludgeoning', 'poison',
    // Magic
    'arcane', 'fire', 'water', 'earth', 'acid', 'wind', 'lightning', 'frost',
    // Divine
    'holy', 'dark', 'necrotic',
    // Special
    'astra', 'true',
] as const;

describe('LyrianDamageTypeSchema', () => {
    it('accepts every Lyrian main type and canonical subtype', () => {
        for (const type of ALL_LYRIAN_TYPES) {
            expect(LyrianDamageTypeSchema.parse(type)).toBe(type);
        }
    });

    it('rejects unmigrated 5e-only names (pure Lyrian)', () => {
        expect(() => LyrianDamageTypeSchema.parse('cold')).toThrow();
        expect(() => LyrianDamageTypeSchema.parse('radiant')).toThrow();
        expect(() => LyrianDamageTypeSchema.parse('force')).toThrow();
        expect(() => LyrianDamageTypeSchema.parse('psychic')).toThrow();
        expect(() => LyrianDamageTypeSchema.parse('thunder')).toThrow();
        expect(() => LyrianDamageTypeSchema.parse('invalid')).toThrow();
    });
});

describe('LyrianDamageCategorySchema', () => {
    it('has exactly the four Lyrian categories', () => {
        for (const category of ['physical', 'magic', 'divine', 'special']) {
            expect(LyrianDamageCategorySchema.parse(category)).toBe(category);
        }
        expect(() => LyrianDamageCategorySchema.parse('elemental')).toThrow();
    });
});

describe('getDamageCategory', () => {
    it('assigns every main type to its rulebook category', () => {
        const expectations: Array<[string, string]> = [
            ['physical', 'physical'],
            ['poison', 'physical'],
            ['arcane', 'magic'],
            ['fire', 'magic'],
            ['water', 'magic'],
            ['earth', 'magic'],
            ['wind', 'magic'],
            ['lightning', 'magic'],
            ['frost', 'magic'],
            ['holy', 'divine'],
            ['dark', 'divine'],
            ['astra', 'special'],
            ['true', 'special'],
        ];
        for (const [type, category] of expectations) {
            expect(getDamageCategory(type)).toBe(category);
        }
    });

    it('resolves subtypes to their main type category', () => {
        expect(getDamageCategory('slashing')).toBe('physical');
        expect(getDamageCategory('piercing')).toBe('physical');
        expect(getDamageCategory('bludgeoning')).toBe('physical');
        expect(getDamageCategory('acid')).toBe('magic');
        expect(getDamageCategory('necrotic')).toBe('divine');
    });

    it('is case-insensitive and returns undefined for unknown types', () => {
        expect(getDamageCategory('Acid')).toBe('magic');
        expect(getDamageCategory(' FROST ')).toBe('magic');
        expect(getDamageCategory('cold')).toBeUndefined();
        expect(getDamageCategory('')).toBeUndefined();
    });
});

describe('DAMAGE_TYPE_PARENT', () => {
    it('maps each canonical subtype to its main damage type', () => {
        expect(DAMAGE_TYPE_PARENT.slashing).toBe('physical');
        expect(DAMAGE_TYPE_PARENT.piercing).toBe('physical');
        expect(DAMAGE_TYPE_PARENT.bludgeoning).toBe('physical');
        expect(DAMAGE_TYPE_PARENT.acid).toBe('earth');
        expect(DAMAGE_TYPE_PARENT.necrotic).toBe('dark');
    });

    it('has no parent entry for main types', () => {
        expect(DAMAGE_TYPE_PARENT.physical).toBeUndefined();
        expect(DAMAGE_TYPE_PARENT.earth).toBeUndefined();
        expect(DAMAGE_TYPE_PARENT.dark).toBeUndefined();
        expect(DAMAGE_TYPE_PARENT['true']).toBeUndefined();
    });
});

describe('matchesDamageType', () => {
    it('matches exact types case-insensitively', () => {
        expect(matchesDamageType('fire', 'fire')).toBe(true);
        expect(matchesDamageType('Fire', 'fire')).toBe(true);
        expect(matchesDamageType('fire', 'FIRE')).toBe(true);
        expect(matchesDamageType('holy', 'holy')).toBe(true);
    });

    it('applies a parent modifier to any of its subtypes', () => {
        expect(matchesDamageType('slashing', 'physical')).toBe(true);
        expect(matchesDamageType('piercing', 'physical')).toBe(true);
        expect(matchesDamageType('bludgeoning', 'physical')).toBe(true);
        expect(matchesDamageType('acid', 'earth')).toBe(true);
        expect(matchesDamageType('necrotic', 'dark')).toBe(true);
        // Rulebook example: Earth immunity covers Earth(Acid) damage
        expect(matchesDamageType('Acid', 'Earth')).toBe(true);
    });

    it('never reverses: a subtype modifier does not cover the main type', () => {
        expect(matchesDamageType('earth', 'acid')).toBe(false);
        expect(matchesDamageType('physical', 'slashing')).toBe(false);
        expect(matchesDamageType('dark', 'necrotic')).toBe(false);
    });

    it('does not match sibling subtypes', () => {
        expect(matchesDamageType('slashing', 'piercing')).toBe(false);
        expect(matchesDamageType('acid', 'necrotic')).toBe(false);
        expect(matchesDamageType('poison', 'physical')).toBe(false);
    });

    it('lets true damage match only a true modifier', () => {
        expect(matchesDamageType('true', 'true')).toBe(true);
        expect(matchesDamageType('true', 'physical')).toBe(false);
        expect(matchesDamageType('true', 'fire')).toBe(false);
        expect(matchesDamageType('true', 'magic')).toBe(false);
        expect(matchesDamageType('true', 'dark')).toBe(false);
    });

    it('does not apply a true modifier to non-true damage', () => {
        expect(matchesDamageType('fire', 'true')).toBe(false);
    });

    it('is consistent with isBypassedByTrueDamage for every type', () => {
        for (const modifier of ALL_LYRIAN_TYPES) {
            expect(matchesDamageType('true', modifier)).toBe(!isBypassedByTrueDamage(modifier));
        }
    });
});

describe('isTrueDamage', () => {
    it('recognizes true damage case-insensitively', () => {
        expect(isTrueDamage('true')).toBe(true);
        expect(isTrueDamage('True')).toBe(true);
        expect(isTrueDamage('fire')).toBe(false);
        expect(isTrueDamage('astra')).toBe(false);
    });
});

describe('isBypassedByTrueDamage', () => {
    it('bypasses every modifier except a true modifier', () => {
        expect(isBypassedByTrueDamage('physical')).toBe(true);
        expect(isBypassedByTrueDamage('earth')).toBe(true);
        expect(isBypassedByTrueDamage('dark')).toBe(true);
        expect(isBypassedByTrueDamage('TRUE')).toBe(false);
        expect(isBypassedByTrueDamage('true')).toBe(false);
    });
});

describe('astra rules', () => {
    it('is a special-category type that only matches itself exactly', () => {
        expect(getDamageCategory('astra')).toBe('special');
        expect(matchesDamageType('astra', 'astra')).toBe(true);
        expect(matchesDamageType('astra', 'physical')).toBe(false);
        expect(matchesDamageType('physical', 'astra')).toBe(false);
        expect(isBypassedByTrueDamage('astra')).toBe(true);
    });
});

describe('LyrianDamageTypeArray', () => {
    it('defaults to an empty array', () => {
        expect(LyrianDamageTypeArray.parse(undefined)).toEqual([]);
    });

    it('accepts arrays of Lyrian types', () => {
        expect(LyrianDamageTypeArray.parse(['earth', 'acid', 'holy'])).toEqual(['earth', 'acid', 'holy']);
        expect(LyrianDamageTypeArray.parse([])).toEqual([]);
    });

    it('rejects unknown or unmigrated 5e-only types', () => {
        expect(() => LyrianDamageTypeArray.parse(['fire', 'cold'])).toThrow();
        expect(() => LyrianDamageTypeArray.parse(['invalid'])).toThrow();
    });
});

describe('legacy 5e aliases (transitional, @deprecated)', () => {
    it('maps every legacy 5e name to a valid Lyrian type', () => {
        const entries = Object.entries(LEGACY_5E_TO_LYRIAN_DAMAGE);
        expect(entries.length).toBe(5);
        for (const [, lyrianType] of entries) {
            expect(LyrianDamageTypeSchema.safeParse(lyrianType).success).toBe(true);
        }
    });
});