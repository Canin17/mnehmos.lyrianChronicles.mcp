/**
 * Tests for scripts/lib/ingest-classes.mjs (P1.5).
 *
 * The corpus block runs against the real v0.13.3 website export
 * ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3/*.json") and
 * self-skips when the wiki checkout is absent (CI only checks out the repo).
 * The synthetic block builds a minimal source dir so the dangling-reference
 * and gap handling is exercised even without the corpus.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestClasses } from '../../scripts/lib/ingest-classes.mjs';
import { decodeLyrianText, isLikelyBase64Html } from '../../scripts/lib/lyrian-decode.mjs';
import {
  LyrianClassSchema,
  LyrianKeyAbilitySchema,
} from '../../src/content/lyrian-catalog.schema';

const SOURCE_DIR =
  process.env.LYRIAN_SOURCE_DIR ??
  '/home/canin/Projects/Lyrian chronicals/Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3';

const CORPUS_FILES = [
  'classes.json',
  'class-details.json',
  'key-abilities.json',
  'true-abilities.json',
];
const corpusAvailable =
  existsSync(SOURCE_DIR) && CORPUS_FILES.every((file) => existsSync(join(SOURCE_DIR, file)));
const corpusDescribe = corpusAvailable ? describe : describe.skip;

function readCorpusJson(name: string): unknown {
  return JSON.parse(readFileSync(join(SOURCE_DIR, name), 'utf-8'));
}

// --- Real v0.13.3 corpus ----------------------------------------------------

corpusDescribe('ingestClasses — real v0.13.3 corpus', () => {
  // describe.skip still runs this callback at collection; guard the reads for CI (no wiki checkout).
  if (!corpusAvailable) return;
  const { classes, keyAbilities, warnings } = ingestClasses(SOURCE_DIR);
  const rawClasses = readCorpusJson('classes.json') as Array<Record<string, string>>;
  const rawKeyAbilities = readCorpusJson('key-abilities.json') as Array<Record<string, string>>;
  const rawTrueAbilities = readCorpusJson('true-abilities.json') as Array<Record<string, string>>;

  it('ingests 188 classes and 182 key abilities with no warnings', () => {
    expect(classes).toHaveLength(188);
    expect(keyAbilities).toHaveLength(182);
    // Upstream v0.13.3 is fully cross-linked: every progression UUID resolves.
    expect(warnings).toEqual([]);
  });

  it('breaks classes down as T1 28 / T2 113 / T3 47', () => {
    const tiers: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
    for (const klass of classes) {
      tiers[klass.tier] = (tiers[klass.tier] ?? 0) + 1;
    }
    expect(tiers).toEqual({ 1: 28, 2: 113, 3: 47 });
  });

  it('validates every class against LyrianClassSchema', () => {
    for (const klass of classes) {
      const result = LyrianClassSchema.safeParse(klass);
      expect(result.success, `${klass.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it('validates every key ability against LyrianKeyAbilitySchema', () => {
    for (const ability of keyAbilities) {
      const result = LyrianKeyAbilitySchema.safeParse(ability);
      expect(result.success, `${ability.slug}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it('asserts zero undecoded Base64 strings in every text field', () => {
    // Sanity: the raw exports really are encoded, so decoding is not a no-op.
    for (const raw of rawClasses) {
      expect(isLikelyBase64Html(raw.description)).toBe(true);
    }
    const rawDetails = readCorpusJson('class-details.json') as Array<Record<string, string>>;
    for (const raw of Object.values(rawDetails)) {
      expect(isLikelyBase64Html(raw.requirements)).toBe(true);
      expect(isLikelyBase64Html(raw.guide)).toBe(true);
    }

    // Every ingested text field is clean prose: not detectably encoded, and
    // stable under another decode pass (decodeLyrianText is idempotent).
    const decodedValues: string[] = [];
    for (const klass of classes) {
      decodedValues.push(klass.description, klass.requirements, klass.guide);
      decodedValues.push(
        klass.progression.step2SkillsText,
        klass.progression.step4HeartText,
        klass.progression.step6SoulText
      );
    }
    for (const ability of keyAbilities) decodedValues.push(...ability.benefits);

    for (const value of decodedValues) {
      expect(isLikelyBase64Html(value)).toBe(false);
      expect(decodeLyrianText(value)).toBe(value);
    }
  });

  it('maps the ordered 7-step progression and resolves every cross-link', () => {
    const trueAbilityIds = new Set(rawTrueAbilities.map((a) => a.indexId));
    const ingestedKeyAbilityIds = new Set(keyAbilities.map((k) => k.indexId));
    let resolvedAbilitySteps = 0;
    for (const klass of classes) {
      const abilitySteps = [
        klass.progression.step1AbilityId,
        klass.progression.step3AbilityId,
        klass.progression.step5AbilityId,
        klass.progression.step7UltimateAbilityId,
      ];
      for (const id of abilitySteps) {
        if (id !== null) {
          resolvedAbilitySteps += 1;
          expect(trueAbilityIds.has(id)).toBe(true);
        }
      }
      for (const id of klass.keyAbilityIds) {
        expect(ingestedKeyAbilityIds.has(id)).toBe(true);
      }
      // Zero dangling references in the real corpus.
      expect(klass.unresolvedRefs).toEqual([]);
    }
    // 4 ability steps x 188 classes, all populated upstream.
    expect(resolvedAbilitySteps).toBe(752);
  });

  it('normalizes tier, difficulty and roles from raw string quirks', () => {
    const rawById = new Map(rawClasses.map((c) => [c.classId, c]));
    let emptyRole2 = 0;
    for (const klass of classes) {
      expect(typeof klass.tier).toBe('number');
      expect([1, 2, 3]).toContain(klass.tier);
      expect(typeof klass.difficulty).toBe('string');
      expect(klass.difficulty).toMatch(/^[1-4]$/);
      expect(klass.role1.length).toBeGreaterThan(0);

      const raw = rawById.get(klass.slug);
      expect(raw).toBeDefined();
      if (raw!.role2 === '') {
        expect(klass.role2).toBeNull();
        emptyRole2 += 1;
      } else {
        expect(klass.role2).toBe(raw!.role2);
      }
    }
    expect(emptyRole2).toBe(106);
  });

  it('ingests the Abjurer exactly as the schema fixtures model it', () => {
    const abjurer = classes.find((c) => c.slug === 'abjurer');
    expect(abjurer).toBeDefined();
    expect(abjurer.id).toBe('6a9e68822d5e42e3f51b776e');
    expect(abjurer.indexId).toBe('1e259654-b060-4062-a134-51b5cae21bb1');
    expect(abjurer.tier).toBe(2);
    expect(abjurer.difficulty).toBe('3');
    expect(abjurer.role1).toBe('Defender');
    expect(abjurer.role2).toBeNull();
    expect(abjurer.keyAbilityIds).toEqual(['8f7ad9e9-ff8f-40a6-b757-a92e4fbf8f3b']); // Spell Challenge
    expect(abjurer.progression.step1AbilityId).toBe('0645ed43-d345-4ed4-aca8-a61cc02a85d0'); // Abjurer's Blast
    expect(abjurer.progression.step2SkillsText).toContain(
      'Athletics, Medicine, Magic, Religion, History, Flight, Artifice or Common Knowledge'
    );
    expect(abjurer.progression.step4HeartText).toBe('You gain +1 to Fitness, Reason or Awareness.');
    expect(abjurer.progression.step6SoulText).toBe('You gain +1 to Focus, Agility or Toughness.');
    expect(abjurer.progression.step7UltimateAbilityId).toBe('ba02b111-1da4-4841-afd8-cd42aeb9aee1'); // Arcane Pull
    expect(abjurer.requirements).toBe(
      'Arcane Barrier learned, must possess at least 1 spell that deals damage.'
    );
    expect(abjurer.description).toContain('Abjurers are incredibly durable');
  });

  it('ingests key abilities with decoded benefits and resolved associated links', () => {
    const acolyte = keyAbilities.find((k) => k.slug === 'acolyte-s-journey');
    expect(acolyte).toBeDefined();
    expect(acolyte.name).toBe("Acolyte's Journey");
    expect(acolyte.benefits).toHaveLength(4);
    expect(acolyte.benefits[0]).toContain('You gain proficiency in light armor');
    expect(acolyte.associatedAbilityId).toBeNull();

    const artificing = keyAbilities.find((k) => k.slug === 'advanced-artificing');
    expect(artificing.associatedAbilityId).toBe('0d745330-3f14-411b-8e6d-a45a76df75f3');

    // Raw '' / null associatedAbility becomes null; set values resolve in
    // true-abilities (93 of 182 populate it upstream).
    const rawById = new Map(rawKeyAbilities.map((k) => [k.abilityId, k]));
    const trueAbilityIds = new Set(rawTrueAbilities.map((a) => a.indexId));
    let associated = 0;
    for (const ability of keyAbilities) {
      const raw = rawById.get(ability.slug)!;
      if (raw.associatedAbility) {
        associated += 1;
        expect(ability.associatedAbilityId).toBe(raw.associatedAbility);
        expect(trueAbilityIds.has(raw.associatedAbility)).toBe(true);
      } else {
        expect(ability.associatedAbilityId).toBeNull();
      }
      expect(ability.benefits.length).toBeGreaterThan(0);
    }
    expect(associated).toBe(93);
  });
});

// --- Synthetic source: dangling refs and upstream gaps -----------------------

describe('ingestClasses — dangling refs and gaps (synthetic source)', () => {
  const dir = join(tmpdir(), 'lyrian-ingest-classes-test');
  const VALID_TA = '11111111-1111-4111-8111-111111111111';
  const DANGLING_ABILITY2 = '22222222-2222-4222-8222-222222222222';
  const DANGLING_ULTIMATE = '33333333-3333-4333-8333-333333333333';
  const DANGLING_KEY_ABILITY = '44444444-4444-4444-8444-444444444444';
  const b64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

  beforeAll(() => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'classes.json'),
      JSON.stringify([
        {
          id: '6a9e68822d5e42e3f51b7701',
          indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          classId: 'test-class',
          name: 'Test Class',
          description: b64('<p>Test class description.</p>'),
          tier: '1',
          difficulty: '2',
          role1: 'Striker',
          role2: '',
        },
      ])
    );
    writeFileSync(
      join(dir, 'class-details.json'),
      JSON.stringify({
        'test-class': {
          id: '6a9e68822d5e42e3f51b7701',
          indexId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          classId: 'test-class',
          name: 'Test Class',
          description: b64('<p>Test class description.</p>'),
          tier: '1',
          difficulty: '2',
          role1: 'Striker',
          role2: '',
          requirements: b64('Must be brave.'),
          guide: '',
          skills: '',
          heart: '',
          soul: '',
          ability1: VALID_TA,
          ability2: DANGLING_ABILITY2,
          ability3: '',
          ultimateAbility: DANGLING_ULTIMATE,
          keyAbility: DANGLING_KEY_ABILITY,
        },
      })
    );
    writeFileSync(
      join(dir, 'key-abilities.json'),
      JSON.stringify([
        {
          id: '6a9e68822d5e42e3f51b7702',
          indexId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          abilityId: 'test-key-ability',
          name: 'Test Key Ability',
          benefit1: b64('<p>You gain +1 to Fitness.</p>'),
          benefit2: '',
          benefit3: '',
          benefit4: '',
          associatedAbility: '',
        },
      ])
    );
    writeFileSync(
      join(dir, 'true-abilities.json'),
      JSON.stringify([
        {
          id: '6a9e68822d5e42e3f51b7703',
          indexId: VALID_TA,
          trueAbilityId: 'test-ability',
          name: 'Test Ability',
          description: '',
          requirement: '',
          range: '',
          apCost: '',
          rpCost: '',
          manaCost: '',
          otherCosts: '',
          keywords: [],
        },
      ])
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps dangling upstream UUIDs in unresolvedRefs and warnings', () => {
    const { classes, warnings } = ingestClasses(dir);
    expect(classes).toHaveLength(1);
    const klass = classes[0];
    expect(klass.progression.step1AbilityId).toBe(VALID_TA);
    expect(klass.progression.step3AbilityId).toBeNull();
    expect(klass.progression.step7UltimateAbilityId).toBeNull();
    expect(klass.keyAbilityIds).toEqual([]);
    expect(klass.unresolvedRefs).toEqual([
      DANGLING_ABILITY2,
      DANGLING_ULTIMATE,
      DANGLING_KEY_ABILITY,
    ]);
    expect(warnings).toHaveLength(3);
    expect(warnings.join('\n')).toContain(DANGLING_ABILITY2);
    expect(warnings.join('\n')).toContain(DANGLING_ULTIMATE);
    expect(warnings.join('\n')).toContain(DANGLING_KEY_ABILITY);
  });

  it('decodes Base64 fields and nulls empty progression text', () => {
    const { classes, keyAbilities } = ingestClasses(dir);
    const klass = classes[0];
    expect(klass.description).toBe('Test class description.');
    expect(klass.requirements).toBe('Must be brave.');
    expect(klass.guide).toBe('');
    expect(klass.progression.step2SkillsText).toBeNull();
    expect(klass.progression.step4HeartText).toBeNull();
    expect(klass.progression.step6SoulText).toBeNull();
    expect(klass.tier).toBe(1);
    expect(klass.role2).toBeNull();

    const ability = keyAbilities[0];
    expect(ability.benefits).toEqual(['You gain +1 to Fitness.']);
    expect(ability.associatedAbilityId).toBeNull();

    // Synthetic records must satisfy the same catalog schemas.
    expect(LyrianClassSchema.safeParse(klass).success).toBe(true);
    expect(LyrianKeyAbilitySchema.safeParse(ability).success).toBe(true);
  });

  it('warns and degrades gracefully when a class-detail entry is missing', () => {
    const noDetailDir = join(dir, 'no-detail');
    mkdirSync(noDetailDir, { recursive: true });
    writeFileSync(join(noDetailDir, 'classes.json'), readFileSync(join(dir, 'classes.json')));
    writeFileSync(join(noDetailDir, 'class-details.json'), '{}');
    writeFileSync(join(noDetailDir, 'key-abilities.json'), readFileSync(join(dir, 'key-abilities.json')));
    writeFileSync(join(noDetailDir, 'true-abilities.json'), readFileSync(join(dir, 'true-abilities.json')));

    const { classes, warnings } = ingestClasses(noDetailDir);
    expect(classes).toHaveLength(1);
    const klass = classes[0];
    // Base record still supplies identity + description; progression is null.
    expect(klass.slug).toBe('test-class');
    expect(klass.description).toBe('Test class description.');
    expect(klass.keyAbilityIds).toEqual([]);
    expect(klass.progression.step1AbilityId).toBeNull();
    expect(klass.unresolvedRefs).toEqual([]);
    expect(warnings.some((w: string) => w.includes('missing entry in class-details.json'))).toBe(true);
    rmSync(noDetailDir, { recursive: true, force: true });
  });

  it('is deterministic across runs', () => {
    expect(ingestClasses(dir)).toEqual(ingestClasses(dir));
  });
});