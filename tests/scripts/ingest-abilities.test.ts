/**
 * Tests for scripts/lib/ingest-abilities.mjs (P1.6).
 *
 * Corpus tests run against the canonical v0.13.3 website export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3"), following the
 * same local-wiki-checkout pattern as tests/scripts/lyrian-decode.test.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ingestAbilities,
  normalizeCost,
  splitKeywords,
  matchKeywordToken,
  deriveFlags
} from '../../scripts/lib/ingest-abilities.mjs';
import {
  LyrianTrueAbilitySchema,
  LyrianTrueAbilityFlagsSchema
} from '../../src/content/lyrian-catalog.schema';
import { isLikelyBase64Html, slugifyLyrian } from '../../scripts/lib/lyrian-decode.mjs';

// --- Pure helpers -------------------------------------------------------------

describe('normalizeCost', () => {
  it('maps empty and missing values to null', () => {
    expect(normalizeCost('')).toBeNull();
    expect(normalizeCost('   ')).toBeNull();
    expect(normalizeCost(null)).toBeNull();
    expect(normalizeCost(undefined)).toBeNull();
  });

  it('parses pure integers (including 0 and -1) to numbers', () => {
    expect(normalizeCost('2')).toBe(2);
    expect(normalizeCost(' 2 ')).toBe(2);
    expect(normalizeCost('0')).toBe(0);
    expect(normalizeCost('-1')).toBe(-1);
  });

  it('keeps mixed text costs as trimmed strings', () => {
    expect(normalizeCost('1 or 2')).toBe('1 or 2');
  });
});

describe('splitKeywords', () => {
  it('splits a CSV into trimmed tokens', () => {
    expect(splitKeywords('Teleport,Trick Attack, Isolated')).toEqual([
      'Teleport',
      'Trick Attack',
      'Isolated'
    ]);
    expect(splitKeywords('')).toEqual([]);
    expect(splitKeywords(undefined)).toEqual([]);
  });
});

describe('matchKeywordToken', () => {
  const known = new Set(['burning', 'strafe', 'rapid', 'secret-art']);

  it('matches exact keywords (case-insensitive via slug)', () => {
    expect(matchKeywordToken('Burning', known).matched).toBe(true);
    expect(matchKeywordToken('Secret Art', known).matched).toBe(true);
  });

  it('recognizes parameterized forms via their base keyword', () => {
    const m = matchKeywordToken('Burning 2', known);
    expect(m.matched).toBe(true);
    expect(m.parameter).toBe('2');
    expect(m.slug).toBe('burning-2'); // full-token slug is preserved
  });

  it('recognizes "Strafe X"', () => {
    const m = matchKeywordToken('Strafe X', known);
    expect(m.matched).toBe(true);
    expect(m.parameter).toBe('X');
  });

  it('flags unrecognized tokens', () => {
    expect(matchKeywordToken('Aerial Mage', known).matched).toBe(false);
  });
});

describe('deriveFlags', () => {
  const base = {
    keywords: [] as string[],
    apCost: null,
    rpCost: null,
    manaCost: null,
    otherCosts: ''
  };

  it('derives every keyword flag from slug presence', () => {
    const flags = deriveFlags({
      ...base,
      keywords: [
        'rapid', 'half-rapid', 'secret-art', 'esoteric-art', 'miracle',
        'spell', 'upkeep', 'stance', 'song', 'transformation'
      ]
    });
    expect(flags).toEqual({
      isRapid: true,
      isHalfRapid: true,
      isSecretArt: true,
      isEsotericArt: true,
      isMiracle: true,
      isSpell: true,
      isReaction: false,
      hasUpkeep: true,
      isStance: true,
      isSong: true,
      isTransformation: true
    });
  });

  it('treats RP-only costs as reactions (rulebook: "Any ability that only uses RP is a reaction")', () => {
    expect(deriveFlags({ ...base, rpCost: 1 }).isReaction).toBe(true);
    expect(deriveFlags({ ...base, rpCost: '1 or 2' }).isReaction).toBe(true);
  });

  it('excludes abilities that also pay AP, variable mana or other costs', () => {
    expect(deriveFlags({ ...base, rpCost: 1, apCost: 1 }).isReaction).toBe(false);
    expect(deriveFlags({ ...base, rpCost: 1, manaCost: 0 }).isReaction).toBe(true); // 0 mana = free
    expect(deriveFlags({ ...base, rpCost: 1, manaCost: -1 }).isReaction).toBe(false); // variable (-1) mana
    expect(deriveFlags({ ...base, rpCost: 1, otherCosts: '1 IP' }).isReaction).toBe(false);
    expect(deriveFlags({ ...base, rpCost: 0 }).isReaction).toBe(false);
  });

  it('matches the strict flags schema', () => {
    expect(() => LyrianTrueAbilityFlagsSchema.parse(deriveFlags(base))).not.toThrow();
  });
});

// --- Real corpus (local wiki checkout; skipped in CI) --------------------------

const WIKI_RAW_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';
const corpusAvailable =
  existsSync(join(WIKI_RAW_DIR, 'true-abilities.json')) &&
  existsSync(join(WIKI_RAW_DIR, 'keywords.json'));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

corpusDescribe('ingestAbilities against the real v0.13.3 export', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!corpusAvailable) return;
  const { trueAbilities, warnings } = ingestAbilities(WIKI_RAW_DIR);
  const byName = new Map(trueAbilities.map((a) => [a.name, a]));

  it('parses all 973 abilities', () => {
    expect(trueAbilities).toHaveLength(973);
  });

  it('validates every ability against LyrianTrueAbilitySchema', () => {
    for (const ability of trueAbilities) {
      expect(() => LyrianTrueAbilitySchema.parse(ability)).not.toThrow();
    }
  });

  it('keeps ids, indexIds, slugs and names unique', () => {
    for (const field of ['id', 'indexId', 'slug', 'name'] as const) {
      expect(new Set(trueAbilities.map((a) => a[field])).size).toBe(973);
    }
  });

  it('decodes Base64 HTML and leaves zero undecoded strings', () => {
    const first = byName.get('1st Sorrow: Distance Dies First');
    expect(first?.description).toBe(
      'You teleport behind the target and make a Heavy attack against them.\n\n' +
      'If you would be isolated after the teleport, the range increased to 120ft.'
    );
    expect(first?.requirement).toBe(
      'Must be in Lone Wolf Stance. Must be made with a Katana, Heavy Blade, ' +
      'Scythe, Chainsaw or Small Weapon.'
    );
    for (const ability of trueAbilities) {
      for (const field of [
        ability.description,
        ability.requirement,
        ability.range,
        ability.otherCosts
      ] as const) {
        expect(isLikelyBase64Html(field)).toBe(false);
      }
    }
  });

  it('normalizes costs: numbers, nulls, -1 variable costs and "1 or 2" text', () => {
    expect(byName.get('1st Sorrow: Distance Dies First')).toMatchObject({
      apCost: 2,
      manaCost: 2,
      rpCost: null
    });
    expect(byName.get('Boundless Wind Stance')?.apCost).toBe(0); // zero stays zero, not null
    expect(byName.get('Last Stand')?.manaCost).toBe(-1); // variable costs stay numeric
    expect(byName.get('Counterspell')?.rpCost).toBe('1 or 2');
    for (const ability of trueAbilities) {
      for (const cost of [ability.apCost, ability.rpCost, ability.manaCost]) {
        expect(cost === null || typeof cost === 'number' || typeof cost === 'string').toBe(true);
      }
    }
  });

  it('normalizes keywords CSVs to slugs', () => {
    expect(byName.get('1st Sorrow: Distance Dies First')?.keywords).toEqual([
      'teleport',
      'trick-attack',
      'isolated'
    ]);
    expect(byName.get("Abjurer's Blast")?.keywords).toEqual(['rapid', 'spell', 'safe']);
    expect(byName.get('Cavalry Charge')?.keywords).toEqual([]); // "-" placeholder drops
  });

  it('derives flags accurately for known abilities', () => {
    expect(byName.get("Abjurer's Blast")?.flags).toMatchObject({
      isRapid: true,
      isSpell: true,
      isReaction: false
    });
    expect(byName.get('Banana Peel')?.flags).toMatchObject({ isReaction: true }); // 1 RP, nothing else
    expect(byName.get('Cat Form')?.flags).toMatchObject({
      isTransformation: true,
      isReaction: true
    });
    expect(byName.get('Offbeat Recovery')?.flags).toMatchObject({
      isHalfRapid: true,
      isReaction: true
    });
    expect(byName.get('Secret Art: Full Combo')?.flags).toMatchObject({
      isSecretArt: true,
      isSong: true,
      hasUpkeep: true
    });
    expect(byName.get('Miracle: Sanctuary')?.flags).toMatchObject({
      isMiracle: true,
      isSpell: true,
      hasUpkeep: true
    });
    expect(byName.get('Boundless Wind Stance')?.flags).toMatchObject({ isStance: true });
    expect(byName.get('Siren Song')?.flags).toMatchObject({ isSong: true });
    expect(byName.get('Inspiring Song')?.flags).toMatchObject({ hasUpkeep: true });
    // RP-only text cost still counts; variable (-1) mana does not
    expect(byName.get('Counterspell')?.flags).toMatchObject({ isReaction: true });
    expect(byName.get('Last Stand')?.flags).toMatchObject({ isReaction: false });
  });

  it('produces the expected flag totals across the corpus', () => {
    const totals: Record<string, number> = {
      isRapid: 32,
      isHalfRapid: 1,
      isSecretArt: 81,
      isEsotericArt: 0, // keyword exists in keywords.json but no v0.13.3 ability carries it
      isMiracle: 2,
      isSpell: 155,
      isReaction: 65,
      hasUpkeep: 36,
      isStance: 22,
      isSong: 13,
      isTransformation: 10
    };
    for (const [flag, expected] of Object.entries(totals)) {
      const actual = trueAbilities.filter(
        (a) => (a.flags as Record<string, boolean>)[flag]
      ).length;
      expect(actual, flag).toBe(expected);
    }
  });

  it('reports every unrecognized keyword once, aggregated with counts', () => {
    // 41 unique tokens appear in ability CSVs; "-" is a placeholder and drops
    // silently, leaving 40 unrecognized against the 92 keywords.json entries.
    expect(warnings).toHaveLength(40);
    expect(warnings.some((w) => w.includes('"Aerial Mage"'))).toBe(true);
    expect(warnings.some((w) => w.includes('"Encounter Start"'))).toBe(true);
    for (const warning of warnings) {
      expect(warning).toMatch(/^Unrecognized keyword ".+" \(\d+ (?:abilities|ability)\)$/);
    }
  });

  it('cross-validates: every emitted keyword slug is known or reported', () => {
    const keywordsJson = JSON.parse(
      readFileSync(join(WIKI_RAW_DIR, 'keywords.json'), 'utf8')
    ) as Array<{ name: string }>;
    const knownSlugs = new Set(keywordsJson.map((k) => slugifyLyrian(k.name)));
    const reportedSlugs = new Set(
      warnings.map((w) => slugifyLyrian(w.match(/^Unrecognized keyword "([^"]+)"/)![1]))
    );
    for (const ability of trueAbilities) {
      for (const slug of ability.keywords as string[]) {
        expect(knownSlugs.has(slug) || reportedSlugs.has(slug), slug).toBe(true);
      }
    }
  });
});