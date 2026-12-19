/**
 * Lyrian Chronicles v0.13.3 — Pressured Task Challenge engine tests (P5.2).
 *
 * Canon: rulebook-0.13.3.md § "How to use Skills (Pressured Task Challenge)":
 * - "The GM gives the task 'Challenge HP'."
 * - Players roll "d20 + (Affiliated Sub Stat) + (Main Skill) + (Expertise)";
 *   "The total is subtracted from the Challenge HP. When the Challenge HP
 *   reaches zero then the task is cleared."
 * - "The task is also cleared if any threats are cleared and the party has
 *   unlimited time to perform the task. In this case the GM chooses an
 *   amount of time to advance in game for the task to clear."
 */
import {
  createPressuredTask,
  applyPressuredTaskCheck,
  checkInstantClear,
  failPressuredTask,
} from '../../../src/engine/lyrian/pressured-task';

/** Fresh 30 HP task ("turn a rusty valve" scale) for the subtraction tests. */
const freshTask = () =>
  createPressuredTask({ id: 'valve-turn', name: 'Turn the Rusty Valve', challengeHp: 30 });

describe('createPressuredTask', () => {
  it('initializes remainingHp = challengeHp with active status', () => {
    expect(freshTask()).toEqual({
      id: 'valve-turn',
      name: 'Turn the Rusty Valve',
      challengeHp: 30,
      remainingHp: 30,
      status: 'active',
      contributions: [],
      threatsPresent: true, // default: the task starts under pressure
      unlimitedTime: false, // default: time is limited
      failureReason: null,
    });
  });

  it('instant-clears at creation when no threats remain and time is unlimited', () => {
    const state = createPressuredTask({
      id: 'decipher',
      name: 'Decipher the Puzzle',
      challengeHp: 25,
      threatsPresent: false,
      unlimitedTime: true,
    });
    expect(state.status).toBe('cleared');
    expect(state.remainingHp).toBe(25); // cleared by time advance, not by rolls
  });
});

describe('applyPressuredTaskCheck', () => {
  it('subtracts roll totals and accumulates contributions across multiple rolls', () => {
    let state = freshTask();
    state = applyPressuredTaskCheck(state, {
      actorId: 'actor-1',
      skill: 'athletics',
      rollTotal: 15,
    });
    expect(state.remainingHp).toBe(15);
    expect(state.status).toBe('active');

    state = applyPressuredTaskCheck(state, {
      actorId: 'actor-2',
      skill: 'roguecraft',
      rollTotal: 10,
      note: 'jury-rigged the grip',
    });
    expect(state.remainingHp).toBe(5);
    expect(state.status).toBe('active');
    expect(state.contributions).toEqual([
      { actorId: 'actor-1', skill: 'athletics', rollTotal: 15, damageDealt: 15 },
      {
        actorId: 'actor-2',
        skill: 'roguecraft',
        rollTotal: 10,
        damageDealt: 10,
        note: 'jury-rigged the grip',
      },
    ]);
  });

  it('clears at exact zero', () => {
    const state = applyPressuredTaskCheck(freshTask(), {
      actorId: 'actor-1',
      skill: 'athletics',
      rollTotal: 30,
    });
    expect(state.remainingHp).toBe(0);
    expect(state.status).toBe('cleared');
  });

  it('clamps overkill at zero and records only the subtracted damage', () => {
    const state = applyPressuredTaskCheck(freshTask(), {
      actorId: 'actor-1',
      skill: 'magic',
      rollTotal: 45, // 30 Challenge HP; 15 overkill is wasted
    });
    expect(state.remainingHp).toBe(0);
    expect(state.status).toBe('cleared');
    expect(state.contributions[0].rollTotal).toBe(45);
    expect(state.contributions[0].damageDealt).toBe(30);
  });

  it('a negative roll total never ADDs Challenge HP (clamped to 0)', () => {
    // Ponytail #20: canon subtracts ("The total is subtracted from the
    // Challenge HP") — a negative total must not push remainingHp back up.
    const state = applyPressuredTaskCheck(freshTask(), {
      actorId: 'actor-1',
      skill: 'athletics',
      rollTotal: -5,
    });
    expect(state.remainingHp).toBe(30); // unchanged — no HP added
    expect(state.status).toBe('active');
    expect(state.contributions[0].rollTotal).toBe(-5); // raw roll recorded
    expect(state.contributions[0].damageDealt).toBe(0);
  });

  it('does not mutate the input state', () => {
    const state = freshTask();
    applyPressuredTaskCheck(state, { actorId: 'actor-1', skill: 'athletics', rollTotal: 10 });
    expect(state.remainingHp).toBe(30);
    expect(state.status).toBe('active');
    expect(state.contributions).toEqual([]);
  });

  it('rejects rolls on an already-cleared task', () => {
    const cleared = applyPressuredTaskCheck(freshTask(), {
      actorId: 'actor-1',
      skill: 'athletics',
      rollTotal: 30,
    });
    expect(() =>
      applyPressuredTaskCheck(cleared, { actorId: 'actor-2', skill: 'athletics', rollTotal: 5 }),
    ).toThrow(/already cleared/);
  });

  it('rejects rolls on an already-failed task', () => {
    const failed = failPressuredTask(freshTask(), 'the valve seized');
    expect(() =>
      applyPressuredTaskCheck(failed, { actorId: 'actor-2', skill: 'athletics', rollTotal: 5 }),
    ).toThrow(/already failed/);
  });
});

describe('checkInstantClear', () => {
  it('clears when threats are cleared and the party has unlimited time', () => {
    const cleared = checkInstantClear(freshTask(), { threatsPresent: false, unlimitedTime: true });
    expect(cleared.status).toBe('cleared');
    expect(cleared.threatsPresent).toBe(false);
    expect(cleared.unlimitedTime).toBe(true);
  });

  it('stays active while threats remain', () => {
    const state = checkInstantClear(freshTask(), { threatsPresent: true, unlimitedTime: true });
    expect(state.status).toBe('active');
  });

  it('stays active while time is limited', () => {
    const state = checkInstantClear(freshTask(), { threatsPresent: false, unlimitedTime: false });
    expect(state.status).toBe('active');
  });
});

describe('failPressuredTask', () => {
  it('marks the task failed with the abandonment reason', () => {
    const state = failPressuredTask(freshTask(), 'the 6-second window closed');
    expect(state.status).toBe('failed');
    expect(state.failureReason).toBe('the 6-second window closed');
  });

  it('rejects failing an already-cleared task', () => {
    const cleared = checkInstantClear(freshTask(), { threatsPresent: false, unlimitedTime: true });
    expect(() => failPressuredTask(cleared, 'timer expired')).toThrow(/already cleared/);
  });
});