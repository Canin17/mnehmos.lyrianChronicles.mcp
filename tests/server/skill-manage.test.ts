/**
 * skill_manage consolidated tool tests (P5.4).
 *
 * Every action runs through the MCP handler inside a unit of work (the same
 * atomicHandler wrap the server registration applies), and the two canon
 * replays — the Cave Collapse worked example (rulebook § "Explaining an
 * example Event") and the Fort Caen Goblin Chase skill encounter
 * (docs/fort-caen/fort-caen-bootstrap.json, HP = 5 + 2 * (players - 2)) —
 * are exercised end-to-end through persisted state.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured and explicit imports break test collection.
 */
process.env.NODE_ENV = 'test';

import { randomUUID } from 'crypto';
import {
  handleSkillManage,
  SkillManageTool,
} from '../../src/server/consolidated/skill-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { migrate } from '../../src/storage/migrations.js';
import { SkillEncounterRepository } from '../../src/storage/repos/skill-encounter.repo.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { atomic } from '../../src/storage/unit-of-work.js';
import { responseFailure } from '../../src/utils/tool-response.js';
import seedrandom from 'seedrandom';

/** A seed whose d20 is never a natural 1 — crit fails would muddy the hazard math. */
function safeSeed(base: string): string {
  for (let i = 0; i < 50; i += 1) {
    const seed = `${base}-${i}`;
    if (Math.floor(seedrandom(seed)() * 20) + 1 >= 2) return seed;
  }
  return base;
}

const d20 = (seed: string): number => Math.floor(seedrandom(seed)() * 20) + 1;

// ---------------------------------------------------------------------------
// Canon fixtures (mirror tests/engine/lyrian/skill-encounter.test.ts)
// ---------------------------------------------------------------------------

/** The Cave Collapse worked example, verbatim (rulebook § "Explaining an example Event"). */
function caveCollapseEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cave-collapse',
    name: 'Cave Collapse',
    hp: 5,
    hazardCounter: 3,
    dc: 15,
    description: 'The cave is collapsing and rocks begin to fall from the ceiling.',
    onTurn:
      'Reduce the Hazard Counter by 1 and randomly attack a player with a falling rock. ' +
      'Falling Rock. Full Pierce. Hit: 16. Deals 2d8 Damage.',
    onFail: 'All players receive a random injury.',
    onCritFail: 'Reduce the Hazard Counter by 1.',
    onCritFailHazardReduction: 1,
    ...overrides,
  };
}

const twoPcParticipants = () => [
  { id: 'pc1', name: 'Ayra', unitTier: 'pc', initiativeBonus: 0 },
  { id: 'pc2', name: 'Enrin', unitTier: 'pc', initiativeBonus: 0 },
];

describe('skill_manage consolidated tool', () => {
  let db: ReturnType<typeof getDb>;
  let worldId: string;
  let ayraId: string;
  let enrinId: string;
  let repo: SkillEncounterRepository;

  const ctx = () => ({ sessionId: 'test-session', worldId });

  /** Every handler call runs inside a unit of work, like the server registration. */
  const run = (args: Record<string, unknown>) =>
    atomic(() => handleSkillManage(args, ctx() as any));

  const payload = (result: { content: Array<{ text: string }> }) =>
    JSON.parse(result.content[0].text);

  const createCaveCollapse = async (extra: Record<string, unknown> = {}) =>
    payload(
      await run({
        action: 'encounter_create',
        name: 'Skill Encounter: Cave Collapse',
        worldId,
        participants: twoPcParticipants(),
        events: [caveCollapseEvent()],
        seed: safeSeed('cave'),
        ...extra,
      }),
    );

  beforeEach(() => {
    closeDb();
    db = getDb(':memory:');
    repo = new SkillEncounterRepository(db);

    worldId = randomUUID();
    const now = new Date().toISOString();
    new WorldRepository(db).create({
      id: worldId,
      name: 'Fort Caen',
      seed: 'fc-1',
      width: 100,
      height: 100,
      tileData: '{}',
      createdAt: now,
      updatedAt: now,
    } as any);

    const charRepo = new CharacterRepository(db);
    // Ayra: the skill-check hydration subject — Magic 5 with two expertises
    // (only the highest applies), Reason 3 starved to 2 by starvation 1.
    ayraId = randomUUID();
    charRepo.create({
      id: ayraId,
      name: 'Ayra',
      race: 'Human',
      characterClass: 'Mage',
      characterType: 'pc',
      level: 1,
      hp: 10,
      maxHp: 10,
      ac: 10,
      stats: { str: 10, dex: 10, con: 10, int: 14, wis: 14, cha: 10 },
      subStats: { fitness: 2, cunning: 2, reason: 3, awareness: 2, presence: 2 },
      skills: { magic: 5, perception: 3, athletics: 4, survival: 2, stealth: 1 },
      expertises: [
        { skill: 'magic', topic: 'Fireball', points: 3 },
        { skill: 'magic', topic: 'Ice Shard', points: 2 },
      ],
      starvationLevel: 1,
      astraCorruptionLevel: 0,
      createdAt: now,
      updatedAt: now,
    } as any);

    // Enrin: Astra Corruption stage 4 — auto-fails perception (stage 3+) and
    // reason-affiliated skills (stage 4+).
    enrinId = randomUUID();
    charRepo.create({
      id: enrinId,
      name: 'Enrin',
      race: 'Demon',
      characterClass: 'Ranger',
      characterType: 'pc',
      level: 1,
      hp: 10,
      maxHp: 10,
      ac: 10,
      stats: { str: 10, dex: 10, con: 10, int: 14, wis: 14, cha: 10 },
      subStats: { fitness: 2, cunning: 3, reason: 2, awareness: 4, presence: 2 },
      skills: { perception: 4, stealth: 3, survival: 2 },
      starvationLevel: 0,
      astraCorruptionLevel: 4,
      createdAt: now,
      updatedAt: now,
    } as any);
  });

  afterEach(() => closeDb());

  // -------------------------------------------------------------------------
  // Tool definition + registration surface
  // -------------------------------------------------------------------------

  describe('tool definition', () => {
    it('exposes the canonical name and lists all 8 actions', () => {
      expect(SkillManageTool.name).toBe('skill_manage');
      for (const action of [
        'check', 'pressured_create', 'pressured_roll',
        'encounter_create', 'encounter_check', 'encounter_engage',
        'encounter_advance', 'encounter_get',
      ]) {
        expect(SkillManageTool.description).toContain(action);
      }
    });

    it('the top-level inputSchema declares every field the router re-validates', () => {
      // withSession parses args through the top-level schema BEFORE the router
      // re-validates, and z.object strips undeclared fields — every action
      // field must survive this parse.
      const parsed = SkillManageTool.inputSchema.parse({
        action: 'encounter_create',
        worldId,
        encounterId: 'enc-1',
        name: 'X',
        description: 'd',
        isHybridCombat: true,
        participants: [{ id: 'p', name: 'P', unitTier: 'pc', initiativeBonus: 0 }],
        events: [{ id: 'e', name: 'E', hp: 1, hazardCounter: 1, dc: 10 }],
        surpriseRound: { surprisedActorIds: ['p'] },
        firstShotActorId: 'p',
        seed: 's',
        ability: { name: 'A' },
        skillRoll: { skill: 'magic', skillPoints: 0 },
        actorResources: { mana: 1 },
        instantClear: { threatsPresent: false, unlimitedTime: true },
        rollTotal: 3,
        dc: 15,
        skill: 'magic',
        skillPoints: 2,
        subStats: { reason: 3 },
        expertises: [{ skill: 'magic', topic: 'T', points: 1 }],
        starvationLevel: 1,
        astraCorruptionLevel: 2,
        situationalModifiers: -1,
        note: 'n',
        challengeHp: 10,
        threatsPresent: true,
        unlimitedTime: false,
        characterId: 'c',
        actorId: 'a',
        eventId: 'ev',
        taskId: 't',
      });
      expect(parsed.firstShotActorId).toBe('p');
      expect(parsed.ability).toEqual({ name: 'A' });
      expect(parsed.skillRoll).toEqual({ skill: 'magic', skillPoints: 0 });
      expect(parsed.actorResources).toEqual({ mana: 1 });
      expect(parsed.instantClear).toEqual({ threatsPresent: false, unlimitedTime: true });
      expect(parsed.surpriseRound).toEqual({ surprisedActorIds: ['p'] });
      expect(parsed.subStats).toEqual({ reason: 3 });
      expect(parsed.expertises).toEqual([{ skill: 'magic', topic: 'T', points: 1 }]);
    });
  });

  // -------------------------------------------------------------------------
  // Migrations (P5.4 tables)
  // -------------------------------------------------------------------------

  describe('migrations', () => {
    it('creates pressured_tasks and skill_encounters with the task-spec columns', () => {
      const cols = (table: string) =>
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      expect(cols('pressured_tasks')).toEqual(
        expect.arrayContaining(['id', 'world_id', 'name', 'state_json', 'status', 'created_at', 'updated_at']),
      );
      expect(cols('skill_encounters')).toEqual(
        expect.arrayContaining(['id', 'world_id', 'name', 'state_json', 'status', 'created_at', 'updated_at']),
      );
    });

    it('is idempotent on re-open and preserves persisted state', async () => {
      const task = payload(await run({ action: 'pressured_create', name: 'Hold the Line', challengeHp: 10, worldId }));
      await run({ action: 'pressured_roll', taskId: task.taskId, actorId: 'pc1', skill: 'athletics', rollTotal: 4 });
      const enc = await createCaveCollapse();

      migrate(db); // the next open — must not touch game state

      const tasks = repo.listPressuredTasks(worldId);
      const encounters = repo.listSkillEncounters(worldId);
      expect(tasks).toHaveLength(1);
      expect(encounters).toHaveLength(1);
      expect(tasks[0].state.remainingHp).toBe(6); // the roll survived
      expect(tasks[0].status).toBe('active');
      expect(encounters[0].id).toBe(enc.encounterId);
      expect(encounters[0].status).toBe('active');
    });
  });

  // -------------------------------------------------------------------------
  // Action: check (P5.1 resolver)
  // -------------------------------------------------------------------------

  describe('action: check', () => {
    it('resolves an inline skill check: d20 + sub stat + skill points vs DC', async () => {
      const seed = safeSeed('inline');
      const result = await run({
        action: 'check', skill: 'magic', skillPoints: 5, subStats: { reason: 3 }, dc: 15, seed,
      });
      const p = payload(result);
      expect(p.success).toBe(true);
      expect(p.check.roll).toBe(d20(seed));
      expect(p.check.subStatBonus).toBe(3);
      expect(p.check.total).toBe(d20(seed) + 3 + 5);
      expect(p.check.success).toBe(p.check.total >= 15);
    });

    it('hydrates Sub Stat, Skill, Expertises, Starvation and Astra Corruption from a persisted character', async () => {
      const seed = safeSeed('hydrated');
      const result = await run({ action: 'check', characterId: ayraId, skill: 'magic', dc: 15, seed });
      const p = payload(result);
      // Ayra: magic 5, reason 3 starved to 2 (starvation 1); only the highest
      // expertise applies (Fireball 3 pts = +6; Ice Shard 2 pts = +4 ignored).
      expect(p.check.skillPoints).toBe(5);
      expect(p.check.subStatBonus).toBe(2);
      expect(p.check.appliedExpertise).toEqual({ topic: 'Fireball', bonus: 6 });
      expect(p.check.ignoredExpertises).toEqual([{ topic: 'Ice Shard', bonus: 4 }]);
      expect(p.check.total).toBe(d20(seed) + 2 + 5 + 6);
    });

    it('applies Astra Corruption auto-fails (stage 3+ perception, stage 4+ reason)', async () => {
      const perception = payload(
        await run({ action: 'check', characterId: enrinId, skill: 'perception', dc: 10, seed: safeSeed('astra-p') }),
      );
      expect(perception.check.autoFailedReason).toBe('astra-stage-3-perception');
      expect(perception.check.success).toBe(false);

      const magic = payload(
        await run({ action: 'check', characterId: enrinId, skill: 'magic', dc: 10, seed: safeSeed('astra-m') }),
      );
      expect(magic.check.autoFailedReason).toBe('astra-stage-4-reason');
      expect(magic.check.success).toBe(false);
    });

    it('errors on an unknown character', async () => {
      const result = await run({ action: 'check', characterId: 'ghost', skill: 'magic', dc: 10 });
      expect(result.isError).toBe(true);
      expect(responseFailure(result)).toContain('ghost');
    });
  });

  // -------------------------------------------------------------------------
  // Actions: pressured_create / pressured_roll (P5.2 engine)
  // -------------------------------------------------------------------------

  describe('actions: pressured_create / pressured_roll', () => {
    it('creates and persists a Pressured Task challenge', async () => {
      const p = payload(await run({ action: 'pressured_create', name: 'Repair the Bridge', challengeHp: 20, worldId }));
      expect(p.success).toBe(true);
      const record = repo.getPressuredTask(p.taskId)!;
      expect(record.state).toMatchObject({
        name: 'Repair the Bridge',
        challengeHp: 20,
        remainingHp: 20,
        status: 'active',
      });
      expect(record.status).toBe('active');
      expect(record.worldId).toBe(worldId);
    });

    it('subtracts skill check totals from Challenge HP and clears at 0', async () => {
      const created = payload(await run({ action: 'pressured_create', name: 'Hold the Line', challengeHp: 20, worldId }));
      const first = payload(
        await run({ action: 'pressured_roll', taskId: created.taskId, actorId: 'pc1', skill: 'athletics', rollTotal: 12 }),
      );
      expect(first.task.state.remainingHp).toBe(8);
      expect(first.task.state.contributions[0]).toMatchObject({
        actorId: 'pc1', skill: 'athletics', rollTotal: 12, damageDealt: 12,
      });

      const second = payload(
        await run({ action: 'pressured_roll', taskId: created.taskId, actorId: 'pc2', skill: 'survival', rollTotal: 8 }),
      );
      expect(second.task.state.remainingHp).toBe(0);
      expect(second.task.state.status).toBe('cleared');
      expect(second.task.status).toBe('cleared');
      expect(repo.getPressuredTask(created.taskId)!.status).toBe('cleared');
    });

    it('computes the roll from a persisted character when rollTotal is omitted', async () => {
      const seed = safeSeed('pt');
      const created = payload(await run({ action: 'pressured_create', name: 'T', challengeHp: 50, worldId }));
      const rolled = payload(
        await run({
          action: 'pressured_roll', taskId: created.taskId, actorId: 'pc1',
          skill: 'magic', characterId: ayraId, dc: 0, seed,
        }),
      );
      // Ayra's magic total = roll + 2 (starved reason) + 5 (skill) + 6 (Fireball).
      expect(rolled.check.total).toBe(d20(seed) + 13);
      expect(rolled.task.state.remainingHp).toBe(50 - (d20(seed) + 13));
    });

    it('instant-clears when threats are cleared and time is unlimited', async () => {
      const created = payload(await run({ action: 'pressured_create', name: 'T', challengeHp: 10, worldId }));
      const cleared = payload(
        await run({
          action: 'pressured_roll', taskId: created.taskId,
          instantClear: { threatsPresent: false, unlimitedTime: true },
        }),
      );
      expect(cleared.task.state.status).toBe('cleared');
      // "the GM chooses an amount of time to advance" — a clear is not HP loss.
      expect(cleared.task.state.remainingHp).toBe(10);
      expect(repo.getPressuredTask(created.taskId)!.status).toBe('cleared');
    });

    it('rejects rolls on terminal tasks, unknown tasks, and missing check inputs', async () => {
      const created = payload(await run({ action: 'pressured_create', name: 'T', challengeHp: 5, worldId }));
      await run({ action: 'pressured_roll', taskId: created.taskId, actorId: 'pc1', skill: 'magic', rollTotal: 5 });

      const again = await run({ action: 'pressured_roll', taskId: created.taskId, actorId: 'pc1', skill: 'magic', rollTotal: 1 });
      expect(again.isError).toBe(true);
      expect(responseFailure(again)).toContain('already cleared');

      const ghost = await run({ action: 'pressured_roll', taskId: 'ghost', actorId: 'pc1', skill: 'magic', rollTotal: 1 });
      expect(ghost.isError).toBe(true);

      const noInputs = await run({ action: 'pressured_roll', taskId: created.taskId });
      expect(noInputs.isError).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Actions: encounter_create / check / engage / advance / get (P5.3 engine)
  // -------------------------------------------------------------------------

  describe('actions: encounter_*', () => {
    it('creates and persists a skill encounter with initiative order', async () => {
      const p = await createCaveCollapse();
      expect(p.success).toBe(true);
      const record = repo.getSkillEncounter(p.encounterId)!;
      expect(record.state.initiativeOrder).toHaveLength(2);
      expect(record.state.initiativeOrder).toEqual(expect.arrayContaining(['pc1', 'pc2']));
      expect(record.status).toBe('active');
      expect(record.worldId).toBe(worldId);
    });

    it('encounter_check deals 1 damage on success, exhausts the skill, and persists', async () => {
      const p = await createCaveCollapse();
      const seed = safeSeed('check1');
      const result = await run({
        action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
        eventId: 'cave-collapse', skill: 'magic', skillPoints: 20, seed,
      });
      const q = payload(result);
      expect(q.check.total).toBe(d20(seed) + 20);
      expect(q.check.success).toBe(true);
      expect(q.damageDealt).toBe(1);
      expect(q.encounter.state.events[0].hp).toBe(4);
      expect(q.encounter.state.exhaustedSkillsByActorAndEvent.pc1).toEqual({ 'cave-collapse': ['magic'] });
      // Persisted: the repo round-trips the updated state.
      expect(
        repo.getSkillEncounter(p.encounterId)!.state.exhaustedSkillsByActorAndEvent.pc1!['cave-collapse'],
      ).toEqual(['magic']);
    });

    it('encounter_check via characterId hydrates the roll (starved sub stat + highest expertise)', async () => {
      const p = await createCaveCollapse();
      const seed = safeSeed('check-hydrated');
      const result = await run({
        action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
        eventId: 'cave-collapse', skill: 'magic', characterId: ayraId, seed,
      });
      const q = payload(result);
      expect(q.check.subStatBonus).toBe(2);
      expect(q.check.skillPoints).toBe(5);
      expect(q.check.appliedExpertise).toEqual({ topic: 'Fireball', bonus: 6 });
      expect(q.check.total).toBe(d20(seed) + 2 + 5 + 6);
    });

    it('encounter_check rejects a re-used exhausted skill', async () => {
      const p = await createCaveCollapse();
      const seed = safeSeed('exhaust');
      await run({
        action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
        eventId: 'cave-collapse', skill: 'magic', skillPoints: 20, seed,
      });
      const second = await run({
        action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
        eventId: 'cave-collapse', skill: 'magic', skillPoints: 20, seed,
      });
      expect(second.isError).toBe(true);
      expect(responseFailure(second)).toContain('already exhausted');
    });

    it('encounter_check honors a per-check dc override (V2-11)', async () => {
      const p = await createCaveCollapse(); // Cave Collapse event: DC 15
      // A seed whose d20 lands in [11..14]: the roll FAILS the event's DC 15
      // but SUCCEEDS the dc: 10 override — the override flips the outcome.
      let seed = '';
      for (let i = 0; i < 50; i += 1) {
        const candidate = `dc-override-${i}`;
        const roll = d20(candidate);
        if (roll >= 11 && roll <= 14) { seed = candidate; break; }
      }
      expect(seed).toBeTruthy();
      const result = await run({
        action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
        eventId: 'cave-collapse', skill: 'magic', skillPoints: 0, dc: 10, seed,
      });
      const q = payload(result);
      expect(q.check.dc).toBe(10);
      expect(q.check.total).toBe(d20(seed));
      expect(q.check.success).toBe(true);
      expect(q.damageDealt).toBe(1);
      // The Event keeps its base DC — the override is per-check, not persisted.
      expect(repo.getSkillEncounter(p.encounterId)!.state.events[0].dc).toBe(15);
    });

    it('encounter_engage charges ability costs and records the once-per-encounter ledger', async () => {
      const p = await createCaveCollapse();
      const ability = { name: 'Fireball', manaCost: 3, apCost: 1, oncePerEncounter: true };
      const first = payload(
        await run({ action: 'encounter_engage', encounterId: p.encounterId, actorId: 'pc1', eventId: 'cave-collapse', ability }),
      );
      expect(first.costs).toEqual({ ap: 1, mana: 3 });
      expect(first.checkSuccess).toBe(true); // "The GM decides if the ability is valid"
      expect(first.damageDealt).toBe(1);
      expect(repo.getSkillEncounter(p.encounterId)!.state.usedAbilitiesByActor.pc1).toEqual(['Fireball']);

      const second = await run({
        action: 'encounter_engage', encounterId: p.encounterId, actorId: 'pc1', eventId: 'cave-collapse', ability,
      });
      expect(second.isError).toBe(true);
      expect(responseFailure(second)).toContain('this encounter');
      // Per character: another PC may still use it.
      const other = payload(
        await run({ action: 'encounter_engage', encounterId: p.encounterId, actorId: 'pc2', eventId: 'cave-collapse', ability }),
      );
      expect(other.checkSuccess).toBe(true);
    });

    it('hybrid Skill Engage costs the 2 AP surcharge and exhausts the base skill', async () => {
      const p = await createCaveCollapse({ isHybridCombat: true });
      const seed = safeSeed('hybrid');
      const result = await run({
        action: 'encounter_engage', encounterId: p.encounterId, actorId: 'pc1', eventId: 'cave-collapse',
        ability: { name: 'Skill Engage', baseSkill: { skill: 'magic', skillPoints: 20, subStats: {}, seed } },
      });
      const q = payload(result);
      expect(q.costs.ap).toBe(2); // the hybrid "Skill Engage" basic ability
      expect(q.check.total).toBe(d20(seed) + 20);
      expect(q.checkSuccess).toBe(true);
      expect(q.skillExhausted).toBe(true);
      expect(
        repo.getSkillEncounter(p.encounterId)!.state.exhaustedSkillsByActorAndEvent.pc1!['cave-collapse'],
      ).toEqual(['magic']);
    });

    it('encounter_advance decrements the hazard counter and fails the Event at 0', async () => {
      const p = await createCaveCollapse();
      const t1 = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'cave-collapse' }));
      expect(t1.hazardReducedBy).toBe(1);
      expect(t1.encounter.state.events[0].hazardCounter).toBe(2);
      expect(t1.onTurnText).toContain('Reduce the Hazard Counter by 1 and randomly attack');

      await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'cave-collapse' });
      const t3 = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'cave-collapse' }));
      expect(t3.eventFailed).toBe(true);
      expect(t3.onFailText).toBe('All players receive a random injury.');
      expect(t3.encounter.state.events[0].status).toBe('failed');
      expect(repo.getSkillEncounter(p.encounterId)!.status).toBe('failed');
    });

    it('encounter_get returns state + formatted summary for encounters and tasks', async () => {
      const p = await createCaveCollapse();
      const task = payload(await run({ action: 'pressured_create', name: 'Hold the Line', challengeHp: 12, worldId }));
      await run({ action: 'pressured_roll', taskId: task.taskId, actorId: 'pc1', skill: 'athletics', rollTotal: 4 });

      const enc = payload(await run({ action: 'encounter_get', encounterId: p.encounterId }));
      expect(enc.encounter.state.name).toBe('Skill Encounter: Cave Collapse');
      expect(enc.summary).toContain('Cave Collapse');
      expect(enc.summary).toContain('Initiative order');
      expect(enc.summary).toContain('HP 5/5');
      expect(enc.summary).toContain('Hazard Counter 3');
      expect(enc.summary).toContain('DC 15');
      expect(enc.summary).toContain('On Turn:');

      const t = payload(await run({ action: 'encounter_get', taskId: task.taskId }));
      expect(t.summary).toContain('Pressured Task "Hold the Line"');
      expect(t.summary).toContain('Challenge HP 12, remaining 8');
      expect(t.summary).toContain('athletics');

      const none = await run({ action: 'encounter_get' });
      expect(none.isError).toBe(true);
    });

    it('pauseSkillEncounter marks a seeded template paused; the first engine write re-derives status', async () => {
      const p = await createCaveCollapse();
      expect(repo.getSkillEncounter(p.encounterId)!.status).toBe('active');
      expect(repo.pauseSkillEncounter(p.encounterId)).toBe(true);
      expect(repo.pauseSkillEncounter('no-such-id')).toBe(false);
      expect(repo.getSkillEncounter(p.encounterId)!.status).toBe('paused');
      // The mirror is re-derived from the Events on the next engine write —
      // a paused encounter resumes as live on its first action (same
      // resume-as-live semantics as combat encounters, H1-1).
      await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'cave-collapse' });
      expect(repo.getSkillEncounter(p.encounterId)!.status).toBe('active');
    });
  });

  // -------------------------------------------------------------------------
  // Cave Collapse replay (rulebook § "Explaining an example Event")
  // -------------------------------------------------------------------------

  describe('Cave Collapse replay', () => {
    it('clears by damage: 5 successful checks across the party solve the Event', async () => {
      const p = await createCaveCollapse();
      const seed = safeSeed('cc-replay');
      const skills = ['athletics', 'survival', 'perception', 'stealth', 'intimidation'];
      let last: any;
      for (let i = 0; i < 5; i += 1) {
        last = payload(
          await run({
            action: 'encounter_check', encounterId: p.encounterId,
            actorId: i % 2 === 0 ? 'pc1' : 'pc2',
            eventId: 'cave-collapse', skill: skills[i],
            skillPoints: 20, // d20 + 20 always beats DC 15
            seed,
          }),
        );
      }
      expect(last.eventCleared).toBe(true);
      expect(last.encounter.state.events[0].status).toBe('cleared');
      expect(last.encounter.state.events[0].hp).toBe(0);
      expect(last.encounter.state.events[0].hazardCounter).toBe(3); // turns never ran
      expect(last.encounter.state.exhaustedSkillsByActorAndEvent.pc1).toEqual({
        'cave-collapse': ['athletics', 'perception', 'intimidation'],
      });
      expect(last.encounter.state.exhaustedSkillsByActorAndEvent.pc2).toEqual({
        'cave-collapse': ['survival', 'stealth'],
      });
    });

    it('fails by countdown: 3 Event turns exhaust the hazard counter', async () => {
      const p = await createCaveCollapse();
      let last: any;
      for (let i = 0; i < 3; i += 1) {
        last = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'cave-collapse' }));
      }
      expect(last.eventFailed).toBe(true);
      expect(last.encounter.state.events[0].status).toBe('failed');
      expect(last.encounter.state.events[0].hazardCounter).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Fort Caen Goblin Chase replay (fort-caen-bootstrap.json)
  // -------------------------------------------------------------------------

  describe('Fort Caen Goblin Chase replay', () => {
    const goblinChaseEvent = (players: number, overrides: Record<string, unknown> = {}) => ({
      id: 'goblin-chase',
      name: 'Hobgoblin Chase',
      // Bootstrap HP formula: "5 + 2 * (players - 2)".
      hp: 5 + 2 * (players - 2),
      hazardCounter: 3,
      dc: 15, // dc_guidance average_idea
      description: 'The goblin is attempting to flee to alert its companions.',
      onTurn: 'Reduce the Hazard Counter by 1.',
      onFail: 'The goblin escapes, and the party loses the ability to surprise the enemy.',
      onCritFail: 'Reduce Hazard Counter by 1.',
      onCritFailHazardReduction: 1,
      ...overrides,
    });

    const createChase = async (players: number, overrides: Record<string, unknown> = {}) =>
      payload(
        await run({
          action: 'encounter_create',
          name: 'Skill Encounter: Goblin Chase',
          description: 'The goblin is attempting to flee to alert its companions.',
          worldId,
          participants: Array.from({ length: players }, (_, i) => ({
            id: `pc${i + 1}`, name: `Chaser ${i + 1}`, unitTier: 'pc', initiativeBonus: 0,
          })),
          events: [goblinChaseEvent(players, overrides)],
          seed: safeSeed('chase'),
        }),
      );

    it('HP scales with the party: 5 + 2 * (players - 2)', async () => {
      expect(repo.getSkillEncounter((await createChase(2)).encounterId)!.state.events[0].hp).toBe(5);
      expect(repo.getSkillEncounter((await createChase(3)).encounterId)!.state.events[0].hp).toBe(7);
      expect(repo.getSkillEncounter((await createChase(4)).encounterId)!.state.events[0].hp).toBe(9);
    });

    it('success: 5 distinct skill checks across the 3 chase turns corner the goblin', async () => {
      const p = await createChase(2);
      const seed = safeSeed('chase-success');
      const check = (actorId: string, skill: string) =>
        run({
          action: 'encounter_check', encounterId: p.encounterId, actorId,
          eventId: 'goblin-chase', skill, skillPoints: 20, seed,
        });
      // Turn 1 (forest): vault the fallen tree / keep up.
      await check('pc1', 'athletics');
      await check('pc2', 'survival');
      const t1 = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'goblin-chase' }));
      expect(t1.encounter.state.events[0].hazardCounter).toBe(2);
      // Turn 2 (stream): pick the stones / spot the vine.
      await check('pc1', 'perception');
      await check('pc2', 'stealth');
      const t2 = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'goblin-chase' }));
      expect(t2.encounter.state.events[0].hazardCounter).toBe(1);
      // Turn 3 (glade): the 5th check corners the goblin.
      const final = payload(
        await run({
          action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
          eventId: 'goblin-chase', skill: 'intimidation', skillPoints: 20, seed,
        }),
      );
      expect(final.eventCleared).toBe(true);
      expect(final.encounter.state.events[0].hp).toBe(0);
      expect(final.encounter.state.events[0].status).toBe('cleared');
      // "each player can only use a specific skill or ability once" — the
      // exhaustion ledger records exactly what each player contributed.
      expect(final.encounter.state.exhaustedSkillsByActorAndEvent.pc1).toEqual({
        'goblin-chase': ['athletics', 'perception', 'intimidation'],
      });
      expect(final.encounter.state.exhaustedSkillsByActorAndEvent.pc2).toEqual({
        'goblin-chase': ['survival', 'stealth'],
      });
    });

    it('failure: missed checks let 3 Event turns exhaust the hazard counter — the goblin escapes', async () => {
      const p = await createChase(2);
      const seed = safeSeed('chase-fail');
      const failSkills = ['athletics', 'survival', 'perception', 'stealth', 'intimidation', 'insight'];
      for (let round = 0; round < 3; round += 1) {
        // Every check fails (d20 - 25 < DC 15), no crit fail (safeSeed).
        await run({
          action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc1',
          eventId: 'goblin-chase', skill: failSkills[round * 2], skillPoints: 0,
          situationalModifiers: -25, seed,
        });
        await run({
          action: 'encounter_check', encounterId: p.encounterId, actorId: 'pc2',
          eventId: 'goblin-chase', skill: failSkills[round * 2 + 1], skillPoints: 0,
          situationalModifiers: -25, seed,
        });
      }
      let last: any;
      for (let i = 0; i < 3; i += 1) {
        last = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'goblin-chase' }));
      }
      expect(last.encounter.state.events[0].hp).toBe(5); // never damaged
      expect(last.encounter.state.events[0].status).toBe('failed');
      expect(last.eventFailed).toBe(true);
      expect(last.onFailText).toBe('The goblin escapes, and the party loses the ability to surprise the enemy.');
    });

    it('noticed playing-dead: Hazard Counter 4 buys one extra turn before the escape', async () => {
      const p = await createChase(2, { hazardCounter: 4 });
      for (let i = 0; i < 3; i += 1) {
        const t = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'goblin-chase' }));
        expect(t.encounter.state.events[0].status).toBe('active');
      }
      const fourth = payload(await run({ action: 'encounter_advance', encounterId: p.encounterId, eventId: 'goblin-chase' }));
      expect(fourth.encounter.state.events[0].status).toBe('failed');
    });
  });

  // -------------------------------------------------------------------------
  // Unit of work
  // -------------------------------------------------------------------------

  describe('unit of work', () => {
    it('rolls the whole unit back when a call inside it fails', async () => {
      const result = await atomic(async () => {
        await handleSkillManage(
          {
            action: 'encounter_create', name: 'Doomed', worldId,
            participants: twoPcParticipants(), events: [caveCollapseEvent()],
          },
          ctx() as any,
        );
        // Unknown encounter -> router error (isError) -> the unit rolls back.
        return handleSkillManage(
          { action: 'encounter_check', encounterId: 'ghost', actorId: 'pc1', eventId: 'cave-collapse', skill: 'magic', skillPoints: 0 },
          ctx() as any,
        );
      });
      expect(result.isError).toBe(true);
      expect(repo.listSkillEncounters(worldId)).toHaveLength(0);
    });
  });
});