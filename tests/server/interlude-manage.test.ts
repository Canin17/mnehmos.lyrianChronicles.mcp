/**
 * interlude_manage tests (P10.1b) — the Interlude Phase tool wiring.
 *
 * Canon (rulebook-0.13.3.md):
 * - § Interlude (L964-1018): the GM grants Interlude Points with the 0/1/2/3
 *   guide; "Essentially, you gain 1 Errand Point (EP) whenever you gain an
 *   Interlude Point." (L1014); "Interlude points do not carry over between
 *   interludes and are lost at the start of the next arc." (L982).
 * - The 14 Basic Interlude Actions (L984-1010): Job "Base: 300 Clim" +
 *   "+300 Clim with ≥1 crafting class mastered (Does not stack)"; Train
 *   "You gain 25 exp."; Rest "+20% HP and Mana as temporary HP and Mana. Does
 *   not stack."; Gather "600 units ... tier 1 ... double ... tier 1.5 material
 *   (tamahagane or maple)"; Learn Class "1 IP + 100 EXP Per Class Tier";
 *   Mentor Class "The student must still spend an EP and the required EXP, and
 *   must do so immediately"; Research "treat the relevant skill roll as if you
 *   had rolled a 20"; Appraise Item "up to two items".
 * - Errands (L1012-1018): "Errands are actions that cost 0 IP, however
 *   errands beyond the first on each Interlude Phase costs 1 IP."; Learning
 *   from a Mentor "You must still pay EXP as normal"; the Infirmary
 *   "treat their own injury as an errand action" (L1444).
 * - Recover/injury (L942): "A single injury is removed by taking a Recover
 *   Action during the Interlude Phase."
 *
 * The pure engine (src/engine/lyrian/interlude.ts, P10.1) owns the rules;
 * this suite pins the interlude_manage wiring (P10.1b) — start/end lifecycle,
 * the 14 actions with persisted rewards/effects, errands with the beyond-first
 * IP rule, P4.2 class-unlock delegation, hydration of attested inputs, and
 * Unit-of-Work rollback safety. Every handler call runs inside a unit of work
 * (the same atomic wrap the server registration applies).
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
process.env.NODE_ENV = 'test';

import { randomUUID } from 'crypto';
import {
  handleInterludeManage,
  InterludeManageTool,
  InterludeManageSchema,
  InterludeManageActionSchemas,
  InterludeManageDescription,
} from '../../src/server/consolidated/interlude-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../src/storage/repos/class-progression.repo.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import { parseToolResponse } from '../../src/utils/tool-response.js';
import {
  LYRIAN_INTERLUDE_ACTIONS,
  LYRIAN_BASIC_ERRANDS,
  LYRIAN_INTERLUDE_IP_GUIDE,
  LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION,
} from '../../src/engine/lyrian/interlude.js';

const ctx = { sessionId: 'p10-1b-test', worldId: '' };

let db: ReturnType<typeof getDb>;
let charRepo: CharacterRepository;
let classRepo: ClassProgressionRepo;

beforeEach(() => {
  closeDb();
  db = getDb(':memory:');
  charRepo = new CharacterRepository(db);
  classRepo = new ClassProgressionRepo(db);
});

afterEach(() => {
  closeDb();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every handler call runs inside a unit of work, like the server registration. */
const run = (args: Record<string, unknown>) =>
  atomic(() => handleInterludeManage(args, ctx as any));

/** The rich-text response keeps the JSON embedded — parse it back out. */
const parse = (result: { content: Array<{ type: string; text: string }> }) =>
  parseToolResponse(result as any);

const now = () => new Date().toISOString();

/** A Lyrian character: mainStats present — the ruleset probe (P7.6 precedent). */
function createLyrian(overrides: Record<string, unknown> = {}) {
  const id = randomUUID();
  charRepo.create({
    id,
    name: 'Lyrian Adventurer',
    characterType: 'pc',
    hp: 10,
    maxHp: 100,
    mainStats: { power: 4, focus: 3, agility: 4, toughness: 4 },
    subStats: { fitness: 3, cunning: 3, reason: 3, awareness: 3, presence: 3 },
    mana: 0,
    maxMana: 50,
    ...overrides,
    createdAt: now(),
    updatedAt: now(),
  } as any);
  return charRepo.findById(id)!;
}

/** A legacy 5e fixture: stats/ac/level, NO Lyrian fields. */
function createLegacy5e(name = '5e Fighter') {
  const id = randomUUID();
  charRepo.create({
    id,
    name,
    characterType: 'pc',
    level: 5,
    hp: 20,
    maxHp: 45,
    ac: 16,
    stats: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 8 },
    createdAt: now(),
    updatedAt: now(),
  } as any);
  return charRepo.findById(id)!;
}

/** Seed a Mastered class track row (is_mastered = 1, all 7 steps learned). */
function seedMasteredClass(characterId: string, classId: string, tier = 1) {
  db.prepare(
    `INSERT INTO character_classes (character_id, class_id, tier, unlocked_step, is_mastered, exp_spent)
     VALUES (?, ?, ?, 7, 1, ?)`,
  ).run(characterId, classId, tier, tier * 100 * 7);
}

/** A canon injury record (LyrianInjurySchema: guid id, enum type, name, effect). */
function injuryFixture(type = 'head', name = 'Head Injury') {
  return {
    id: randomUUID(),
    type,
    name,
    effect: 'You receive 1 less AP on your turn.',
  };
}

// ---------------------------------------------------------------------------
// start — the IP/EP grant + the canonical guide
// ---------------------------------------------------------------------------

describe('interlude_manage start', () => {
  it('grants IP to one or more party characters with EP mirroring 1:1 (L1014)', async () => {
    const a = createLyrian();
    const b = createLyrian();
    const data = parse(await run({ action: 'start', characterIds: [a.id, b.id], ipGranted: 2 }));

    expect(data.success).toBe(true);
    expect(data.actionType).toBe('start');
    expect(data.ipGranted).toBe(2);
    expect(data.epGranted).toBe(2);
    expect(data.grants).toHaveLength(2);
    expect(charRepo.findById(a.id)!.interludePoints).toBe(2);
    expect(charRepo.findById(a.id)!.errandPoints).toBe(2);
    expect(charRepo.findById(b.id)!.interludePoints).toBe(2);
    expect(charRepo.findById(b.id)!.errandPoints).toBe(2);
  });

  it('returns the canonical 0-3 grant guide + the GM-discretion sentence (L966-978)', async () => {
    const pc = createLyrian();
    const data = parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    expect(data.ipGuide).toEqual(LYRIAN_INTERLUDE_IP_GUIDE);
    expect(data.ipGuide).toHaveLength(4);
    expect(data.guideRow.interludePoints).toBe(2);
    expect(data.guideRow.guide).toContain('medium amount of time');
    expect(data.gmDiscretion).toBe(LYRIAN_INTERLUDE_IP_GUIDE_GM_DISCRETION);
    expect(data.gmDiscretion).toContain('at their discretion');
  });

  it('allows 0 IP (the guide\'s "No break" row) and 12 IP (GM discretion, no cap)', async () => {
    const zero = createLyrian();
    const zeroData = parse(await run({ action: 'start', characterIds: [zero.id], ipGranted: 0 }));
    expect(zeroData.ipGranted).toBe(0);
    expect(zeroData.epGranted).toBe(0);
    expect(charRepo.findById(zero.id)!.interludePoints).toBe(0);
    expect(charRepo.findById(zero.id)!.errandPoints).toBe(0);

    const many = createLyrian();
    const manyData = parse(await run({ action: 'start', characterIds: [many.id], ipGranted: 12 }));
    expect(manyData.ipGranted).toBe(12);
    expect(manyData.guideRow).toBeNull(); // no guide row beyond 3 — GM discretion
    expect(charRepo.findById(many.id)!.interludePoints).toBe(12);
  });

  it('defaults ipGranted to 1 and re-starting replaces the pool (no carry-over, L982)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id] }));
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(1);

    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(3);
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(3);
  });

  it('rejects an unknown character and a legacy 5e character with no Lyrian sheet', async () => {
    const unknown = parse(await run({ action: 'start', characterIds: [randomUUID()], ipGranted: 1 }));
    expect(unknown.error).toBe(true);
    expect(unknown.message).toContain('not found');

    const legacy = createLegacy5e();
    const legacyData = parse(await run({ action: 'start', characterIds: [legacy.id], ipGranted: 1 }));
    expect(legacyData.error).toBe(true);
    expect(legacyData.message).toMatch(/Lyrian/);
  });

  it('UoW rollback: a failed second grant leaves the first character untouched', async () => {
    const valid = createLyrian();
    const data = parse(
      await run({ action: 'start', characterIds: [valid.id, randomUUID()], ipGranted: 2 }),
    );
    expect(data.error).toBe(true);
    // The first character's grant was written, then the call failed — rolled back.
    expect(charRepo.findById(valid.id)!.interludePoints).toBe(0);
    expect(charRepo.findById(valid.id)!.errandPoints).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// end — unspent points are lost at the start of the next arc
// ---------------------------------------------------------------------------

describe('interlude_manage end', () => {
  it('discards only the UNSPENT IP (and the EP it mirrors) at arc start (L982)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));
    // Spend 1 IP on Train — 2 IP remain unspent.
    parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'train' }));
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2);

    const data = parse(await run({ action: 'end', characterIds: [pc.id] }));
    expect(data.actionType).toBe('end');
    expect(data.discarded).toEqual({ interludePoints: 2, errandPoints: 3 });
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(0);
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(0);
    // EXP already gained stands — points are discarded, rewards are kept.
    expect(charRepo.findById(pc.id)!.exp).toBe(25);
  });

  it('ends a phase with nothing spent as a 0/0 discard (idempotent)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));
    parse(await run({ action: 'end', characterIds: [pc.id] }));
    const data = parse(await run({ action: 'end', characterIds: [pc.id] }));
    expect(data.discarded).toEqual({ interludePoints: 0, errandPoints: 0 });
  });
});

// ---------------------------------------------------------------------------
// action — the 14 Basic Interlude Actions with persisted effects
// ---------------------------------------------------------------------------

describe('interlude_manage action — Job (L996-997)', () => {
  it('gains the base 300 Clim, persisted on currency.clim + the scalar mirror', async () => {
    // currency.clim prefaults to {clim: 0} and ?? only falls through on
    // null/undefined — set both sources so they agree (combat-manage read).
    const pc = createLyrian({ clim: 100, currency: { clim: 100 } });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'job' }));
    expect(data.success).toBe(true);
    expect(data.ipSpent).toBe(1);
    expect(data.interludePoints).toBe(1);
    expect(data.deltas.climDelta).toBe(300);

    const updated = charRepo.findById(pc.id)!;
    expect(updated.clim).toBe(400);
    expect(updated.currency?.clim).toBe(400);
    expect(updated.interludePoints).toBe(1);
  });

  it('adds +300 Clim with ≥1 crafting class mastered — does not stack (L997)', async () => {
    const artisan = createLyrian();
    seedMasteredClass(artisan.id, 'blacksmith', 1); // Artisan-role class
    parse(await run({ action: 'start', characterIds: [artisan.id], ipGranted: 2 }));

    const hydrated = parse(
      await run({ action: 'action', characterId: artisan.id, interludeAction: 'job' }),
    );
    expect(hydrated.deltas.climDelta).toBe(600); // hydration: 1 mastered artisan class
    expect(charRepo.findById(artisan.id)!.clim).toBe(600);

    const stacked = parse(
      await run({ action: 'action', characterId: artisan.id, interludeAction: 'job', craftingClassesMastered: 3 }),
    );
    expect(stacked.deltas.climDelta).toBe(600); // "Does not stack"
    expect(charRepo.findById(artisan.id)!.clim).toBe(1200);
  });
});

describe('interlude_manage action — Train (L1010)', () => {
  it('gains 25 EXP via LyrianProgressionService.addExp', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'train' }));
    expect(data.deltas.expDelta).toBe(25);
    expect(data.ipSpent).toBe(1);

    const updated = charRepo.findById(pc.id)!;
    expect(updated.exp).toBe(25);
    expect(updated.interludePoints).toBe(1);
  });

  it('routes the gain through the 9999 Spirit Core cap + stored-EXP overflow (P4.5)', async () => {
    const pc = createLyrian({ exp: 9990 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'train' }));
    const updated = charRepo.findById(pc.id)!;
    expect(updated.exp).toBe(9999);
    expect(updated.storedExp).toBe(16);
  });
});

describe('interlude_manage action — Rest (L1008)', () => {
  it('grants +20% max HP/Mana as temporary HP/Mana, hydrated from the sheet', async () => {
    const pc = createLyrian({ maxHp: 100, maxMana: 50 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    const data = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'rest' }));
    expect(data.deltas.tempHpBonus).toBe(20);
    expect(data.deltas.tempManaBonus).toBe(10);

    const updated = charRepo.findById(pc.id)!;
    expect(updated.tempHp).toBe(20);
    expect(updated.tempMana).toBe(10);
  });

  it('"Does not stack" — an existing higher temp HP value is kept (rules-math rule 3)', async () => {
    const pc = createLyrian({ maxHp: 100, maxMana: 50, tempHp: 25, tempMana: 30 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    const data = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'rest' }));
    expect(data.deltas.tempHpBonus).toBe(20); // the engine still reports the bonus...

    const updated = charRepo.findById(pc.id)!;
    expect(updated.tempHp).toBe(25); // ...but only the higher stored value takes effect
    expect(updated.tempMana).toBe(30);
  });
});

describe('interlude_manage action — Gather (L990)', () => {
  it('gains 600 units at baseline, doubled with tier 1 mastery', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const base = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'gather' }));
    expect(base.deltas.gatheredUnits).toBe(600);
    expect(base.deltas.tierOneHalfUnits).toBe(0);

    const doubled = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'gather', tier1GatheringMastered: true }),
    );
    expect(doubled.deltas.gatheredUnits).toBe(1200);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(0);
  });

  it('lets half be tier 1.5 material with the Trapper bonus on Food/Junk (hydrated)', async () => {
    const pc = createLyrian();
    seedMasteredClass(pc.id, 'trapper', 2); // the rulebook-named Tier 2 gathering class
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'gather', activity: 'Food' }),
    );
    expect(data.deltas.gatheredUnits).toBe(1200); // Trapper extends the full bonus to Food
    expect(data.deltas.tierOneHalfUnits).toBe(600); // tamahagane or maple eligible
  });
});

describe('interlude_manage action — Heal Injury / Recover (L942, L992)', () => {
  it('removes the echoed injury with a heal-others ability', async () => {
    const injury = injuryFixture();
    const pc = createLyrian({ injuries: [injury] });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    const data = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'heal_injury',
        canHealOthersInCombatOrConclusion: true, injury: { injuryId: injury.id },
      }),
    );
    expect(data.deltas.healedInjury).toEqual({ injuryId: injury.id });
    expect(charRepo.findById(pc.id)!.injuries).toEqual([]);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(0);
  });

  it('accepts the medical path: +5 Medicine skill points (hydrated) + a kit', async () => {
    const injury = injuryFixture();
    const pc = createLyrian({ skills: { medicine: 5 }, injuries: [injury] });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    const data = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'heal_injury',
        hasMedicalOrSurgeryKit: true, injury: { injuryId: injury.id },
      }),
    );
    expect(data.success).toBe(true);
    expect(charRepo.findById(pc.id)!.injuries).toEqual([]);
  });

  it('rejects with under +5 medical skill points and no heal-others ability', async () => {
    const pc = createLyrian({ skills: { medicine: 4 } });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'heal_injury',
        hasMedicalOrSurgeryKit: true,
      }),
    );
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/medical/i);
  });

  it('heals ANOTHER character\'s injury via injuryTargetId ("healing one of another character\'s injuries")', async () => {
    const injury = injuryFixture('leg', 'Leg Injury');
    const healer = createLyrian();
    const patient = createLyrian({ injuries: [injury] });
    parse(await run({ action: 'start', characterIds: [healer.id, patient.id], ipGranted: 1 }));

    const data = parse(
      await run({
        action: 'action', characterId: healer.id, interludeAction: 'heal_injury',
        canHealOthersInCombatOrConclusion: true,
        injury: { injuryId: injury.id }, injuryTargetId: patient.id,
      }),
    );
    expect(data.success).toBe(true);
    expect(charRepo.findById(patient.id)!.injuries).toEqual([]);
    expect(charRepo.findById(healer.id)!.interludePoints).toBe(0); // the actor paid the IP
  });

  it('Recover removes a single injury — "A single injury is removed" (L942)', async () => {
    const head = injuryFixture('head', 'Head Injury');
    const leg = injuryFixture('leg', 'Leg Injury');
    const pc = createLyrian({ injuries: [head, leg] });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));

    parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'recover',
        injury: { injuryId: head.id },
      }),
    );
    const injuries = charRepo.findById(pc.id)!.injuries;
    expect(injuries).toHaveLength(1); // exactly one injury removed
    expect(injuries[0].id).toBe(leg.id);
  });
});

describe('interlude_manage action — Research / Investigate / Appraise / Open Shop / Crafting / Class action', () => {
  it('Research treats the relevant skill roll as a 20 (L1006)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'research', topic: 'history of Westria' }),
    );
    expect(data.deltas.autoRoll).toBe(20);
    expect(data.logEntry).toContain('history of Westria');
  });

  it('Appraise Item covers up to two items and rejects a repeat in one IP use (L984)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));

    const ok = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'appraise_item',
        items: ['Longsword', 'Eye Lens'],
      }),
    );
    expect(ok.success).toBe(true);
    expect(ok.logEntry).toContain('Longsword');

    const tooMany = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'appraise_item',
        items: ['a', 'b', 'c'],
      }),
    );
    expect(tooMany.error).toBe(true);
    expect(tooMany.message).toMatch(/two items/i);

    const repeated = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'appraise_item',
        items: ['Longsword', 'Longsword'],
      }),
    );
    expect(repeated.error).toBe(true);
    expect(repeated.message).toMatch(/same item twice/i);
  });

  it('Class action charges the ability\'s own IP cost (L986)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));
    const data = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'class_action',
        ipCost: 2, abilityName: "God's Blessing",
      }),
    );
    expect(data.ipSpent).toBe(2);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(1);
    expect(data.logEntry).toContain("God's Blessing");
  });

  it('Investigate / Open Shop / Crafting log their canon effects', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));

    const investigate = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'investigate', topic: 'Red Halo' }),
    );
    expect(investigate.logEntry).toContain('Red Halo');

    const shop = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'open_shop',
        location: 'Vivian market district', salesSkill: 'negotiation',
      }),
    );
    expect(shop.logEntry).toContain('Vivian market district');
    expect(shop.logEntry).toContain('negotiation');

    const craft = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'crafting', itemName: 'Recurve Bow' }),
    );
    expect(craft.logEntry).toContain('Recurve Bow');
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(0);
  });
});

describe('interlude_manage action — Learn Class (P4.2 delegation)', () => {
  it('delegates to LyrianProgressionService.unlockClass: 1 IP + 100 EXP/tier, class track + key abilities', async () => {
    const pc = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'fighter' }),
    );
    expect(data.success).toBe(true);
    expect(data.classUnlock).not.toBeNull();
    expect(data.classUnlock.classId).toBe('fighter');
    expect(data.classUnlock.tier).toBe(1);
    expect(data.classUnlock.costs.interludePointsSpent).toBe(1);
    expect(data.classUnlock.costs.expNet).toBe(100);

    const updated = charRepo.findById(pc.id)!;
    expect(updated.interludePoints).toBe(1); // spent ONCE (engine + service agree)
    expect(updated.exp).toBe(900);
    expect(updated.spiritCore).toBe(100);
    expect(classRepo.getClass(pc.id, 'fighter')).not.toBeNull(); // class track recorded
    expect(data.classUnlock.keyAbilities[0].status).toBe('learned');
  });

  it('hydrates the class tier from the catalog (100 EXP per tier, L998)', async () => {
    const pc = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'fighter', classTier: 1 }),
    );
    expect(data.classUnlock.tier).toBe(1);
    expect(charRepo.findById(pc.id)!.exp).toBe(900);
  });

  it('UoW rollback: insufficient EXP leaves the IP spend rolled back', async () => {
    const pc = createLyrian({ exp: 50 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));
    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'fighter' }),
    );
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/Not enough EXP/i);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2); // rolled back
    expect(charRepo.findById(pc.id)!.exp).toBe(50);
  });

  it('UoW rollback: re-learning an owned class fails without spending IP', async () => {
    const pc = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 3 }));
    parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'fighter' }));
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2);

    const again = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'fighter' }),
    );
    expect(again.error).toBe(true);
    expect(again.message).toMatch(/already owns/i);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2); // rolled back
  });

  it('checks class requirements, with a GM override (L998-1000)', async () => {
    const pc = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const blocked = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'learn_class', classId: 'trapper' }),
    );
    expect(blocked.error).toBe(true);
    expect(blocked.message).toMatch(/requirements not met/i);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2);

    const overridden = parse(
      await run({
        action: 'action', characterId: pc.id, interludeAction: 'learn_class',
        classId: 'trapper', overrideRequirements: true,
      }),
    );
    expect(overridden.success).toBe(true);
    expect(classRepo.getClass(pc.id, 'trapper')).not.toBeNull();
  });
});

describe('interlude_manage action — Mentor Class (L1000)', () => {
  it('the student spends 1 EP + the required EXP immediately via the mentored unlock', async () => {
    const mentor = createLyrian();
    seedMasteredClass(mentor.id, 'blacksmith', 1); // "Must have class mastery"
    const student = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [mentor.id, student.id], ipGranted: 2 }));
    // Student gets exactly 1 EP for the mentored unlock.
    charRepo.update(student.id, { errandPoints: 1 });

    const data = parse(
      await run({
        action: 'action', characterId: mentor.id, interludeAction: 'mentor_class',
        studentActorId: student.id, classId: 'fighter', classTier: 1,
      }),
    );
    expect(data.success).toBe(true);
    expect(data.studentObligation).toEqual({ errandPoints: 1, expCost: 100 });
    expect(data.studentUnlock).not.toBeNull();
    expect(data.studentUnlock.mentored).toBe(true);

    expect(charRepo.findById(mentor.id)!.interludePoints).toBe(1); // mentor spent 1 IP
    const updatedStudent = charRepo.findById(student.id)!;
    expect(updatedStudent.errandPoints).toBe(0); // student spent the EP
    expect(updatedStudent.exp).toBe(900);
    expect(updatedStudent.spiritCore).toBe(100);
    expect(classRepo.getClass(student.id, 'fighter')).not.toBeNull();
  });

  it('requires class mastery — hydrated from the mastered class track', async () => {
    const mentor = createLyrian();
    const student = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [mentor.id, student.id], ipGranted: 2 }));

    const data = parse(
      await run({
        action: 'action', characterId: mentor.id, interludeAction: 'mentor_class',
        studentActorId: student.id, classId: 'fighter',
      }),
    );
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/class mastery/i);
  });

  it('reports the student obligation without an unlock when no class is named', async () => {
    const mentor = createLyrian();
    seedMasteredClass(mentor.id, 'blacksmith', 1);
    const student = createLyrian();
    parse(await run({ action: 'start', characterIds: [mentor.id, student.id], ipGranted: 1 }));

    const data = parse(
      await run({
        action: 'action', characterId: mentor.id, interludeAction: 'mentor_class',
        studentActorId: student.id,
      }),
    );
    expect(data.studentObligation).toEqual({ errandPoints: 1, expCost: null });
    expect(data.studentUnlock).toBeNull();
    expect(charRepo.findById(student.id)!.errandPoints).toBe(1); // untouched
  });
});

// ---------------------------------------------------------------------------
// errand — 1 EP each, beyond the first costs 1 IP (L1012-1018)
// ---------------------------------------------------------------------------

describe('interlude_manage errand', () => {
  it('Learning from a Mentor costs 1 EP and 0 IP on the first errand of the phase', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(
      await run({ action: 'errand', characterId: pc.id, errand: 'learning_from_mentor' }),
    );
    expect(data.success).toBe(true);
    expect(data.errand).toBe('learning_from_mentor');
    expect(data.epSpent).toBe(1);
    expect(data.ipSpent).toBe(0);
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(1);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(2);
  });

  it('"errands beyond the first on each Interlude Phase costs 1 IP" (L1014)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    parse(await run({ action: 'errand', characterId: pc.id, errand: 'learning_from_mentor' }));
    const second = parse(
      await run({ action: 'errand', characterId: pc.id, errand: 'treat_own_injury', errandsTakenThisInterlude: 1 }),
    );
    expect(second.epSpent).toBe(1);
    expect(second.ipSpent).toBe(1); // beyond the first
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(0);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(1);
  });

  it('rejects an errand with no EP left', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 0 }));
    const data = parse(await run({ action: 'errand', characterId: pc.id, errand: 'learning_from_mentor' }));
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/Errand Point/i);
  });

  it('learning_from_mentor with a classId delegates to the mentored P4.2 unlock ("pay EXP as normal")', async () => {
    const pc = createLyrian({ exp: 1000 });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(
      await run({
        action: 'errand', characterId: pc.id, errand: 'Learning from a Mentor',
        classId: 'fighter', classTier: 1,
      }),
    );
    expect(data.errand).toBe('learning_from_mentor'); // display name resolves
    expect(data.classUnlock).not.toBeNull();
    expect(data.classUnlock.mentored).toBe(true);
    expect(data.classUnlock.costs.errandPointsSpent).toBe(1);

    const updated = charRepo.findById(pc.id)!;
    expect(updated.errandPoints).toBe(1); // ONE EP spend (errand == class-learn), not doubled
    expect(updated.interludePoints).toBe(2); // first errand: 0 IP
    expect(updated.exp).toBe(900);
    expect(classRepo.getClass(pc.id, 'fighter')).not.toBeNull();
  });

  it('the Infirmary errand treats the user\'s own injury (L1444)', async () => {
    const injury = injuryFixture('spirit_circuit', 'Spirit Circuit Injury');
    const pc = createLyrian({ injuries: [injury] });
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 2 }));

    const data = parse(
      await run({
        action: 'errand', characterId: pc.id, errand: 'treat_own_injury',
        injury: { injuryId: injury.id },
      }),
    );
    expect(data.deltas.healedInjury).toEqual({ injuryId: injury.id });
    expect(charRepo.findById(pc.id)!.injuries).toEqual([]);
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(1);
  });

  it('class/ability errands pass through at the same 1 EP cost (L1016)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(await run({ action: 'errand', characterId: pc.id, errand: 'create_ingot' }));
    expect(data.errand).toBe('create_ingot');
    expect(data.epSpent).toBe(1);
    expect(charRepo.findById(pc.id)!.errandPoints).toBe(0);
  });

  it('rejects an empty errand', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(await run({ action: 'errand', characterId: pc.id, errand: '   ' }));
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/errand/i);
  });
});

// ---------------------------------------------------------------------------
// Insufficient resources + engine gates
// ---------------------------------------------------------------------------

describe('interlude_manage — insufficient points', () => {
  it('rejects an action with no IP left (engine gate)', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'train' }));

    const data = parse(await run({ action: 'action', characterId: pc.id, interludeAction: 'train' }));
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/Interlude Point/i);
    expect(charRepo.findById(pc.id)!.interludePoints).toBe(0);
  });

  it('rejects an unknown interlude action with the registry suggestions', async () => {
    const pc = createLyrian();
    parse(await run({ action: 'start', characterIds: [pc.id], ipGranted: 1 }));
    const data = parse(
      await run({ action: 'action', characterId: pc.id, interludeAction: 'nap' }),
    );
    expect(data.error).toBe(true);
    expect(data.message).toMatch(/nap/i);
  });

  it('rejects an unknown character on action/errand', async () => {
    const data = parse(
      await run({ action: 'action', characterId: randomUUID(), interludeAction: 'train' }),
    );
    expect(data.error).toBe(true);
    expect(data.message).toContain('not found');
  });
});

// ---------------------------------------------------------------------------
// list_actions — the canonical registry
// ---------------------------------------------------------------------------

describe('interlude_manage list_actions', () => {
  it('lists all 14 Basic Interlude Actions with verbatim canon text', async () => {
    const data = parse(await run({ action: 'list_actions' }));
    expect(data.success).toBe(true);
    expect(data.actions).toHaveLength(14);
    expect(data.actions.map((a: { id: string }) => a.id)).toEqual(
      LYRIAN_INTERLUDE_ACTIONS.map((a) => a.id),
    );
    const gather = data.actions.find((a: { id: string }) => a.id === 'gather');
    expect(gather.canon).toContain('600 units');
    const train = data.actions.find((a: { id: string }) => a.id === 'train');
    expect(train.canon).toContain('25 exp');
  });

  it('lists the rulebook errands + the errand rules (EP 1:1, beyond-first 1 IP)', async () => {
    const data = parse(await run({ action: 'list_actions' }));
    expect(data.errands).toHaveLength(LYRIAN_BASIC_ERRANDS.length);
    expect(data.errands.map((e: { id: string }) => e.id)).toContain('learning_from_mentor');
    expect(data.errandRules.epPerIp).toBe(1);
    expect(data.errandRules.firstErrandIpCost).toBe(0);
    expect(data.errandRules.beyondFirstErrandIpCost).toBe(1);
    expect(data.errandRules.canon).toContain('beyond the first');
    expect(data.ipGuide.rows).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// Tool surface — schemas, aliases, description (P10.5 registration contract)
// ---------------------------------------------------------------------------

describe('interlude_manage tool surface', () => {
  it('exports the tool contract pieces P10.5 registers', () => {
    expect(InterludeManageTool.name).toBe('interlude_manage');
    expect(typeof InterludeManageDescription).toBe('string');
    expect(InterludeManageTool.description).toBe(InterludeManageDescription);
    expect(InterludeManageTool.inputSchema).toBe(InterludeManageSchema);
    expect(InterludeManageTool.actionSchemas).toBe(InterludeManageActionSchemas);
  });

  it('routes the task-specified aliases', async () => {
    expect(InterludeManageActionSchemas.start.aliases).toEqual(
      expect.arrayContaining(['start_interlude']),
    );
    expect(InterludeManageActionSchemas.action.aliases).toEqual(
      expect.arrayContaining(['perform_action', 'interlude_action']),
    );
    expect(InterludeManageActionSchemas.errand.aliases).toEqual(
      expect.arrayContaining(['perform_errand']),
    );

    const pc = createLyrian();
    const started = parse(
      await run({ action: 'start_interlude', characterIds: [pc.id], ipGranted: 1 }),
    );
    expect(started.actionType).toBe('start');

    const acted = parse(
      await run({ action: 'perform_action', characterId: pc.id, interludeAction: 'train' }),
    );
    expect(acted.actionType).toBe('action');
  });

  it('top-level inputSchema declares the action fields (withSession stripping)', () => {
    const parsed = InterludeManageSchema.parse({
      action: 'action',
      characterId: 'char-1',
      interludeAction: 'train',
      craftingClassesMastered: 2,
      maxHp: 100,
      injuryTargetId: 'char-2',
      errandsTakenThisInterlude: 1,
      overrideRequirements: true,
    });
    expect(parsed.interludeAction).toBe('train');
    expect(parsed.craftingClassesMastered).toBe(2);
    expect(parsed.injuryTargetId).toBe('char-2');
    expect(parsed.errandsTakenThisInterlude).toBe(1);
  });

  it('description surfaces the lifecycle, the 14 actions, errands, and aliases', () => {
    expect(InterludeManageDescription).toContain('start');
    expect(InterludeManageDescription).toContain('end');
    expect(InterludeManageDescription).toContain('list_actions');
    expect(InterludeManageDescription).toContain('learning_from_mentor');
    expect(InterludeManageDescription).toContain('perform_errand');
    expect(InterludeManageDescription).toContain('14 Basic Interlude Actions');
  });
});
