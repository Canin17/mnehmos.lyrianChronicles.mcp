/**
 * Tests for scripts/lib/ingest-breakthroughs.mjs (P1.7).
 *
 * The corpus block runs against the real v0.13.3 website export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/breakthroughs.json")
 * and self-skips when the wiki checkout is absent (CI only checks out the
 * repo). The synthetic block builds a minimal source dir so the repeatable
 * detector and cost/ability edge handling is exercised even without the
 * corpus.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestBreakthroughs } from '../../scripts/lib/ingest-breakthroughs.mjs';
import { decodeLyrianText, isLikelyBase64Html } from '../../scripts/lib/lyrian-decode.mjs';
import { LyrianBreakthroughSchema } from '../../src/content/lyrian-catalog.schema';

const SOURCE_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';

const CORPUS_FILES = ['breakthroughs.json', 'true-abilities.json'];
const corpusAvailable =
  existsSync(SOURCE_DIR) && CORPUS_FILES.every((file) => existsSync(join(SOURCE_DIR, file)));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

function readCorpusJson(name: string): unknown {
  return JSON.parse(readFileSync(join(SOURCE_DIR, name), 'utf-8'));
}

// The 11 v0.13.3 breakthroughs whose own text says they may be taken
// repeatedly ("... this breakthrough ... multiple times" / "more than once").
const REPEATABLE_NAMES = [
  'Blend In II (Slimefolk)',
  'Elemental Affinity',
  'Language Training',
  'Organized Inventory III',
  'Primary Stat Training',
  'Secondary Stat Training',
  'Skill Training',
  'Speciality Weapon Training',
  'Universal Training',
  'Weapon Training',
  'Wide Circuits IV',
];

// --- Real v0.13.3 corpus ----------------------------------------------------

corpusDescribe('ingestBreakthroughs — real v0.13.3 corpus', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!corpusAvailable) return;
  const { breakthroughs, warnings } = ingestBreakthroughs(SOURCE_DIR);
  const rawRecords = readCorpusJson('breakthroughs.json') as Array<Record<string, string>>;
  const rawTrueAbilities = readCorpusJson('true-abilities.json') as Array<
    Record<string, string>
  >;

  it('ingests all 90 breakthroughs with no warnings', () => {
    expect(breakthroughs).toHaveLength(90);
    expect(warnings).toEqual([]);
  });

  it('validates every breakthrough against LyrianBreakthroughSchema', () => {
    for (const breakthrough of breakthroughs) {
      const result = LyrianBreakthroughSchema.safeParse(breakthrough);
      expect(
        result.success,
        `${breakthrough.slug}: ${JSON.stringify(result.error?.issues)}`
      ).toBe(true);
    }
  });

  it('parses every EXP cost as a non-negative integer', () => {
    const rawById = new Map(rawRecords.map((r) => [r.breakthroughId, r]));
    for (const breakthrough of breakthroughs) {
      expect(Number.isInteger(breakthrough.cost)).toBe(true);
      expect(breakthrough.cost).toBeGreaterThanOrEqual(0);
      expect(breakthrough.cost).toBe(Number(rawById.get(breakthrough.slug)!.cost));
    }
    // Spot checks across the range: free contracts and the 700-EXP cap.
    const fortuna = breakthroughs.find((b) => b.name === 'Summon Contract: Fortuna, Lady Luck');
    expect(fortuna!.cost).toBe(0);
    const primary = breakthroughs.find((b) => b.name === 'Primary Stat Training');
    expect(primary!.cost).toBe(400);
    expect(
      Math.max(...breakthroughs.map((b) => b.cost))
    ).toBe(700);
  });

  it('decodes Base64 HTML descriptions and keeps requirements as plain text', () => {
    // Sanity: every raw description really is encoded, so decoding is not a
    // no-op; requirements are plain upstream.
    for (const raw of rawRecords) {
      expect(isLikelyBase64Html(raw.description)).toBe(true);
      expect(isLikelyBase64Html(raw.requirements)).toBe(false);
    }
    // Every ingested text field is clean prose: not detectably encoded and
    // stable under another decode pass (decodeLyrianText is idempotent).
    for (const breakthrough of breakthroughs) {
      for (const value of [breakthrough.description, breakthrough.requirements]) {
        expect(isLikelyBase64Html(value)).toBe(false);
        expect(decodeLyrianText(value)).toBe(value);
      }
    }
    const spiderfolk = breakthroughs.find((b) => b.slug === '8-eyes--spiderfolk-');
    expect(spiderfolk!.description).toBe('You may have up to 8 Mystic Eyes instead of the regular 2.');
    expect(spiderfolk!.requirements).toBe('Must be a spiderfolk.');
  });

  it('detects the 11 repeatable breakthroughs and rejects lookalike phrasing', () => {
    const repeatable = breakthroughs.filter((b) => b.repeatable).map((b) => b.name).sort();
    expect(repeatable).toEqual([...REPEATABLE_NAMES].sort());

    // Lookalikes that must NOT trip the detector:
    // - "multiple times" about an ability, not the breakthrough (Fae Flash)
    // - "again" in a one-shot benefit (Deus Ex Machina)
    // - "does not stack" (Become Lightning)
    for (const name of [
      'Fae Flash Acrobat (Fae)',
      'Deus Ex Machina',
      'Become Lightning (Raijin)',
      'Summon Contract: Fortuna, Lady Luck',
    ]) {
      const found = breakthroughs.find((b) => b.name === name);
      expect(found!.repeatable, name).toBe(false);
    }
  });

  it('preserves the 5 ability indexId links and nulls the 85 empty ones', () => {
    const trueAbilityIds = new Set(rawTrueAbilities.map((a) => a.indexId));
    const rawById = new Map(rawRecords.map((r) => [r.breakthroughId, r]));
    let linked = 0;
    for (const breakthrough of breakthroughs) {
      const raw = rawById.get(breakthrough.slug)!;
      if (raw.ability) {
        linked += 1;
        expect(breakthrough.abilityId).toBe(raw.ability);
        expect(trueAbilityIds.has(raw.ability)).toBe(true);
      } else {
        expect(breakthrough.abilityId).toBeNull();
      }
    }
    expect(linked).toBe(5);

    // Spot check: Celestial Dragon (Ryujin) links the Flight true ability.
    const dragon = breakthroughs.find((b) => b.name === 'Celestial Dragon (Ryujin)');
    expect(dragon!.abilityId).toBe('5b304038-c45a-4521-b58f-2ad9545e1a9d');
  });
});

// --- Synthetic source: repeatable detection, cost and ability edges ---------

describe('ingestBreakthroughs — synthetic edge cases', () => {
  const dir = join(tmpdir(), 'lyrian-ingest-breakthroughs-test');
  const FLIGHT = '5b304038-c45a-4521-b58f-2ad9545e1a9d';
  const b64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

  beforeAll(() => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'breakthroughs.json'),
      JSON.stringify([
        {
          id: '6a9e68822d5e42e3f51b7801',
          indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          breakthroughId: 'repeatable-test',
          name: 'Repeatable Test',
          cost: '150',
          requirements: 'Must be brave.',
          description: b64(
            '<p>You may take this breakthrough <strong>multiple times</strong>.</p>'
          ),
          ability: FLIGHT,
        },
        {
          id: '6a9e68822d5e42e3f51b7802',
          indexId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          breakthroughId: 'lookalike-test',
          name: 'Lookalike Test',
          cost: '100',
          requirements: '',
          // "multiple times" here is about the ability, not the breakthrough.
          description: b64('<p>You may teleport multiple times while casting.</p>'),
          ability: '',
        },
        {
          id: '6a9e68822d5e42e3f51b7803',
          indexId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          breakthroughId: 'bad-cost',
          name: 'Bad Cost',
          cost: 'free',
          requirements: '-',
          description: '',
          ability: '',
        },
      ])
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('decodes Base64, detects repeatable phrasing and preserves the ability link', () => {
    const { breakthroughs, warnings } = ingestBreakthroughs(dir);
    // The only warning in the synthetic dir comes from the bad-cost record.
    expect(warnings.filter((w: string) => !w.includes('bad-cost'))).toEqual([]);

    const repeatable = breakthroughs.find((b) => b.slug === 'repeatable-test')!;
    expect(repeatable.description).toBe('You may take this breakthrough multiple times.');
    expect(repeatable.requirements).toBe('Must be brave.');
    expect(repeatable.cost).toBe(150);
    expect(repeatable.repeatable).toBe(true);
    expect(repeatable.abilityId).toBe(FLIGHT);
    expect(LyrianBreakthroughSchema.safeParse(repeatable).success).toBe(true);

    const lookalike = breakthroughs.find((b) => b.slug === 'lookalike-test')!;
    expect(lookalike.repeatable).toBe(false);
    expect(lookalike.abilityId).toBeNull();
  });

  it('warns on an unparseable cost instead of dropping the record', () => {
    const { breakthroughs, warnings } = ingestBreakthroughs(dir);
    const bad = breakthroughs.find((b) => b.slug === 'bad-cost')!;
    expect(bad).toBeDefined();
    expect(Number.isNaN(bad.cost)).toBe(true);
    expect(warnings.some((w: string) => w.includes('bad-cost') && w.includes('free'))).toBe(true);
  });

  it('is deterministic across runs', () => {
    expect(ingestBreakthroughs(dir)).toEqual(ingestBreakthroughs(dir));
  });
});