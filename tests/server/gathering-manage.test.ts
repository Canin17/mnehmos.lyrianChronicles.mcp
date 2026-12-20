/**
 * Tests for the consolidated gathering_manage tool (P10.3b) — wiring the pure
 * Lyrian gathering engine (src/engine/lyrian/gathering.ts) through
 * OutcropRepository + the consolidated action router.
 *
 * Covers: outcrop generation + the 1d20 Variations table, the once-per-day
 * gatherer lock + reset_day, the full John Mining silver outcrop replay
 * (rulebook-0.13.3.md L1154-1157: 40 NP / 15 LP, +5 mining bonus) through
 * handleGatheringManage, and outcrop depletion persistence.
 */
import {
    handleGatheringManage,
    GatheringManageTool,
    GatheringManageSchema,
    GatheringManageActionSchemas,
    GatheringManageDescription,
} from '../../src/server/consolidated/gathering-manage.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { CraftingRepository } from '../../src/storage/repos/crafting.repo.js';
import {
    OutcropRepository,
    migrateOutcropTables,
} from '../../src/storage/repos/outcrop.repo.js';
import {
    createGatheringSession,
    generateOutcrop,
    type GatheringSessionState,
} from '../../src/engine/lyrian/gathering.js';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';

// Force test mode
process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'test-session' };

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    // Match HTML comment format: <!-- GATHERING_MANAGE_JSON ... GATHERING_MANAGE_JSON -->
    const jsonMatch = text.match(/<!-- GATHERING_MANAGE_JSON\n([\s\S]*?)\nGATHERING_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function createCharacter(name: string, skills: Record<string, number> = {}): string {
    const charRepo = new CharacterRepository(getDb());
    const id = randomUUID();
    const now = new Date().toISOString();
    charRepo.create({
        id,
        name,
        class: 'fighter',
        level: 1,
        race: 'human',
        hp: 10,
        maxHp: 10,
        ac: 10,
        stats: { str: 14, dex: 12, con: 13, int: 10, wis: 11, cha: 10 },
        currency: { clim: 10 },
        skills,
        speed: 30,
        createdAt: now,
        updatedAt: now,
    });
    return id;
}

/**
 * The rulebook's Example Node numbers as a persisted outcrop: HP 3, NP 40,
 * LP 15, 500/500 units (T1 Tough), Normal variation. rollOverride replays
 * the generation range rolls in engine order (HP, NP, LP).
 */
async function generateExampleNode(): Promise<string> {
    const gen = parseResult(await handleGatheringManage({
        action: 'generate_outcrop',
        tier: 1,
        difficulty: 'tough',
        variationRoll: 10, // Normal Node (7-14)
        rollOverride: [3, 40, 15],
    }, ctx));
    expect(gen.success).toBe(true);
    expect(gen.outcrop.state).toMatchObject({
        hp: 3, nodePoints: 40, luckyPoints: 15, remainingHp: 3,
        yieldUnits: 500, luckyYieldUnits: 500, variationId: 'normal',
    });
    return gen.outcrop.id;
}

// ---------------------------------------------------------------------------
// Miner class abilities — caller-side true abilities (the engine models the
// five Basic Gathering Actions). Copied from the engine test's replay
// helpers (tests/engine/lyrian/gathering.test.ts) per the P10.3 record.
// ---------------------------------------------------------------------------

/** "Make a gathering check at only half of your gathering bonus (rounded down) add the rolled amount to both node and lucky points." */
function powerRockStrike(
    state: GatheringSessionState,
    roll: number,
    skill: number,
): GatheringSessionState {
    const total = roll + Math.floor(skill / 2);
    return {
        ...state,
        nodePoints: state.nodePoints + total,
        luckyPoints: state.luckyPoints + total,
    };
}

/** "Make a gathering check and apply it to NP. If this maxes node points, all overflow is converted into lucky points." */
function efficientStrike(
    state: GatheringSessionState,
    roll: number,
    skill: number,
): GatheringSessionState {
    const total = roll + skill + state.ironFocusBonus;
    const room = Math.max(0, state.outcrop.nodePoints - state.nodePoints);
    const toNp = Math.min(total, room);
    return {
        ...state,
        nodePoints: state.nodePoints + toNp,
        luckyPoints: state.luckyPoints + (total - toNp),
    };
}

describe('gathering_manage consolidated tool', () => {
    beforeEach(() => {
        const db = getDb(':memory:');
        // The repo constructor migrates too; P10.5 folds this into runMigrations.
        migrateOutcropTables(db);
        db.exec('DELETE FROM outcrops');
        db.exec('DELETE FROM gathering_sessions');
        db.exec('DELETE FROM characters');
    });

    describe('tool definition', () => {
        it('has the gathering_manage name, description and schemas', () => {
            expect(GatheringManageTool.name).toBe('gathering_manage');
            const actions = [
                'generate_outcrop', 'get_outcrop', 'list_outcrops', 'reset_day',
                'start_session', 'strike', 'settle',
            ];
            for (const action of actions) {
                expect(GatheringManageDescription).toContain(action);
                expect(GatheringManageTool.description).toContain(action);
                expect(GatheringManageActionSchemas[action].schema).toBeDefined();
            }
            expect(GatheringManageTool.inputSchema.shape.action).toBeDefined();
            expect(
                GatheringManageSchema.parse({ action: 'list_outcrops' }).action
            ).toBe('list_outcrops');
        });
    });

    describe('outcrop.repo (standalone)', () => {
        it('migrateOutcropTables is idempotent and creates the canon columns', () => {
            const fresh = new Database(':memory:');
            migrateOutcropTables(fresh);
            expect(() => migrateOutcropTables(fresh)).not.toThrow();
            const columns = (table: string) =>
                (fresh.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
            expect(columns('outcrops')).toEqual([
                'id', 'location_id', 'status', 'state_json', 'created_at', 'updated_at',
            ]);
            expect(columns('gathering_sessions')).toEqual([
                'id', 'outcrop_id', 'character_id', 'status', 'state_json', 'created_at', 'updated_at',
            ]);
            fresh.close();
        });

        it('OutcropRepository migrates on construction and round-trips outcrops + sessions', () => {
            const fresh = new Database(':memory:');
            const repo = new OutcropRepository(fresh); // constructor migrates
            const state = generateOutcrop({ tier: 1, difficulty: 'easy', rollInt: (min) => min });

            const record = repo.createOutcrop({ locationId: 'fort-caen', state });
            expect(record.status).toBe('available');
            expect(repo.getOutcrop(record.id)).toMatchObject({
                locationId: 'fort-caen', status: 'available',
            });
            expect(repo.listOutcrops()).toHaveLength(1);
            expect(repo.listOutcrops('no-such-place')).toHaveLength(0);

            // The status mirror flips at 0 HP and is re-derived on every write.
            const depleted = repo.saveOutcrop(record.id, { ...state, remainingHp: 0 });
            expect(depleted.status).toBe('depleted');
            expect(() => repo.saveOutcrop('nope', state)).toThrow(/not found/);

            // Sessions round-trip with the engine status mirrored.
            const sessionState = createGatheringSession({
                outcrop: state, actorId: 'c1', gatheringSkill: 5,
            });
            const session = repo.createSession({
                outcropId: record.id, characterId: 'c1', state: sessionState,
            });
            expect(repo.getSession(session.id)?.status).toBe('in_progress');
            const saved = repo.saveSession(session.id, { ...sessionState, status: 'ended' });
            expect(saved.status).toBe('ended');
            expect(() => repo.saveSession('nope', sessionState)).toThrow(/not found/);

            // resetDailyGatherers clears the once-per-day lock for a new day.
            repo.saveOutcrop(record.id, { ...state, gatheredTodayByActorIds: ['c1', 'c2'] });
            const reset = repo.resetDailyGatherers(record.id);
            expect(reset.state.gatheredTodayByActorIds).toEqual([]);
            expect(() => repo.resetDailyGatherers('nope')).toThrow(/not found/);
            fresh.close();
        });
    });

    describe('generate_outcrop', () => {
        it('generates a T2 outcrop inside the rulebook ranges and persists it', async () => {
            const gen = parseResult(await handleGatheringManage({
                action: 'generate_outcrop',
                tier: 2,
                difficulty: 'standard',
                variationRoll: 19, // Rich Node
                locationId: 'mirane-foothills',
            }, ctx));
            expect(gen.success).toBe(true);
            const state = gen.outcrop.state;
            expect(state.tier).toBe(2);
            expect(state.difficulty).toBe('standard');
            expect(state.nodePoints).toBeGreaterThanOrEqual(55);
            expect(state.nodePoints).toBeLessThanOrEqual(65);
            expect(state.luckyPoints).toBeGreaterThanOrEqual(30);
            expect(state.luckyPoints).toBeLessThanOrEqual(40);
            expect(state.hp).toBeGreaterThanOrEqual(2);
            expect(state.hp).toBeLessThanOrEqual(4);
            expect(state.yieldUnits).toBe(750);
            expect(state.luckyYieldUnits).toBe(250);
            expect(gen.outcrop.locationId).toBe('mirane-foothills');
            expect(gen.variation.id).toBe('rich');
            expect(gen.variation.name).toBe('Rich Node');
            expect(gen.tierMeta.rareYieldCostCap).toBe(4050);

            const got = parseResult(await handleGatheringManage({
                action: 'get_outcrop', outcropId: gen.outcrop.id,
            }, ctx));
            expect(got.outcrop.state).toEqual(state);
            expect(got.outcrop.status).toBe('available');
        });

        it('replays deterministic roll overrides and seeds', async () => {
            const overridden = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'standard',
                rollOverride: [2, 45, 10],
            }, ctx));
            expect([
                overridden.outcrop.state.hp,
                overridden.outcrop.state.nodePoints,
                overridden.outcrop.state.luckyPoints,
            ]).toEqual([2, 45, 10]);
            expect(overridden.variation).toBeNull();

            const seedA = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'tough', seed: 'silver-vein',
            }, ctx));
            const seedB = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'tough', seed: 'silver-vein',
            }, ctx));
            expect(seedA.outcrop.state).toEqual(seedB.outcrop.state);

            // Generation needs 3 range rolls (HP, NP, LP) — an exhausted queue errors.
            const exhausted = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe', rollOverride: [3],
            }, ctx));
            expect(exhausted.error).toBeDefined();
            expect(exhausted.message).toContain('rollOverride');
        });

        it('rejects a variation roll outside 1-20', async () => {
            const bad = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe', variationRoll: 21,
            }, ctx));
            expect(bad.error).toBe('validation_error');
        });

        it('lists outcrops with an optional location filter', async () => {
            await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe',
                locationId: 'site-a', rollOverride: [2, 20, 0],
            }, ctx);
            await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe',
                locationId: 'site-b', rollOverride: [2, 20, 0],
            }, ctx);
            const all = parseResult(await handleGatheringManage(
                { action: 'list_outcrops' }, ctx));
            expect(all.count).toBe(2);
            const filtered = parseResult(await handleGatheringManage(
                { action: 'list_outcrops', locationId: 'site-b' }, ctx));
            expect(filtered.count).toBe(1);
            expect(filtered.outcrops[0].locationId).toBe('site-b');
        });
    });

    describe('once-per-day gatherer lock + reset_day', () => {
        it('locks the gatherer after a settled attempt and unlocks on reset_day', async () => {
            const outcropId = await generateExampleNode();
            const johnId = createCharacter('John Mining', { mining: 5 });

            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: johnId,
            }, ctx));
            expect(start.success).toBe(true);
            // The gathering skill hydrates from the character sheet.
            expect(start.session.state.gatheringSkill).toBe(5);
            await handleGatheringManage({
                action: 'strike', sessionId: start.session.id,
                strikeAction: 'basic_strike', rollOverride: 9,
            }, ctx);
            const settle = parseResult(await handleGatheringManage({
                action: 'settle', sessionId: start.session.id,
            }, ctx));
            expect(settle.success).toBe(true);
            expect(settle.outcrop.state.gatheredTodayByActorIds).toEqual([johnId]);

            // "You can only attempt to gather from an outcrop once per day."
            const again = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: johnId,
            }, ctx));
            expect(again.error).toBeDefined();
            expect(again.message).toContain('already gathered');

            // "multiple gatherers may gather from the same node while its HP lasts"
            const marlaId = createCharacter('Marla', { mining: 3 });
            const other = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: marlaId,
            }, ctx));
            expect(other.success).toBe(true);
            expect(other.session.state.gatheringSkill).toBe(3);

            // reset_day clears the lock for every gatherer.
            const reset = parseResult(await handleGatheringManage({
                action: 'reset_day', outcropId,
            }, ctx));
            expect(reset.success).toBe(true);
            expect(reset.outcrop.state.gatheredTodayByActorIds).toEqual([]);
            const fresh = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: johnId,
            }, ctx));
            expect(fresh.success).toBe(true);
        });
    });

    describe('John Mining silver outcrop end-to-end (rulebook-0.13.3.md L1154-1157)', () => {
        it('reproduces every published total (40 NP / 15 LP, +5 mining bonus)', async () => {
            const outcropId = await generateExampleNode();
            const johnId = createCharacter('John Mining', { mining: 5 });

            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: johnId,
            }, ctx));
            expect(start.success).toBe(true);
            expect(start.session.state.strikeDiceRemaining).toBe(5);
            expect(start.session.state.gatheringSkill).toBe(5);
            const sessionId = start.session.id;
            const repo = new OutcropRepository(getDb());

            // "He opens with Power Rock Strike and rolls a 6. His gathering
            // bonus is halved, so he adds an 8 to both NP and LP."
            // (Miner ability — caller-side; persisted through the repo.)
            let state = powerRockStrike(repo.getSession(sessionId)!.state, 6, 5);
            repo.saveSession(sessionId, state);
            expect([state.nodePoints, state.luckyPoints]).toEqual([8, 8]);

            // "Iron Focus as his second action, and rolls a 1. He adds 6 to
            // his NP and lowers his LP by 5 for a total of 14 NP and 3 LP."
            const ironFocus = parseResult(await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'iron_focus', rollOverride: 1,
            }, ctx));
            expect([
                ironFocus.session.state.nodePoints,
                ironFocus.session.state.luckyPoints,
            ]).toEqual([14, 3]);
            expect(ironFocus.session.state.ironFocusBonus).toBe(5);

            // "a basic strike and rolls a 9. He adds 9+5+5 (From IF) to his
            // NP for a total of 33 NP and 3 LP."
            const basic = parseResult(await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'basic_strike', rollOverride: 9,
            }, ctx));
            expect([
                basic.session.state.nodePoints,
                basic.session.state.luckyPoints,
            ]).toEqual([33, 3]);

            // "an efficient strike and rolls a 5. His total is 15, 7 of which
            // gets added to NP and 8 which overflows into LP for a total of
            // 40 NP and 11 LP." (Miner ability — caller-side.)
            state = efficientStrike(repo.getSession(sessionId)!.state, 5, 5);
            repo.saveSession(sessionId, state);
            expect([state.nodePoints, state.luckyPoints]).toEqual([40, 11]);

            // "Novice's Perseverance and rolls a 3 and a 2. He picks the 3
            // (+5 from IF) into LP for a total of 40 NP and 19 LP."
            const perseverance = parseResult(await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'novices_perseverance',
                target: 'lp', rollOverride: [3, 2],
            }, ctx));
            expect([
                perseverance.session.state.nodePoints,
                perseverance.session.state.luckyPoints,
            ]).toEqual([40, 19]);

            // "This beats both the NP and LP requirements, so John obtains
            // both the iron and silver rewards."
            const settle = parseResult(await handleGatheringManage({
                action: 'settle', sessionId,
            }, ctx));
            expect(settle.npCleared).toBe(true);
            expect(settle.lpCleared).toBe(true);
            expect(settle.yields).toEqual({
                normalYieldUnits: 500,
                luckyYieldUnits: 500,
                luckyYieldIsNormalMaterial: false,
                rareYieldMaterialCount: 1,
            });
            expect(settle.session.status).toBe('ended');
            // "A gathering attempt reduces this by 1 after it finishes."
            expect(settle.outcrop.state.remainingHp).toBe(2);
            expect(settle.outcrop.state.gatheredTodayByActorIds).toEqual([johnId]);
        });
    });

    describe('outcrop depletion persistence', () => {
        it('depletes the outcrop across attempts and refuses further gathering', async () => {
            // HP 2 node: two attempts exhaust it ("2 to 4 HP" guidance floor).
            const gen = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe',
                rollOverride: [2, 20, 0],
            }, ctx));
            const outcropId = gen.outcrop.id;
            expect(gen.outcrop.state.hp).toBe(2);

            const attempt = async (name: string) => {
                const characterId = createCharacter(name, { mining: 5 });
                const start = parseResult(await handleGatheringManage({
                    action: 'start_session', outcropId, characterId,
                }, ctx));
                if (start.error) return start;
                return parseResult(await handleGatheringManage({
                    action: 'settle', sessionId: start.session.id,
                }, ctx));
            };

            const first = await attempt('First');
            expect(first.success).toBe(true);
            expect(first.outcrop.state.remainingHp).toBe(1);
            expect(first.outcrop.status).toBe('available');

            const second = await attempt('Second');
            expect(second.outcrop.state.remainingHp).toBe(0);
            expect(second.outcrop.status).toBe('depleted');

            // "When an outcrop is reduced to 0 HP, it can no longer be gathered from."
            const third = await attempt('Third');
            expect(third.error).toBeDefined();
            expect(third.message).toContain('depleted');

            // The depletion survived in SQLite.
            const got = parseResult(await handleGatheringManage({
                action: 'get_outcrop', outcropId,
            }, ctx));
            expect(got.outcrop.status).toBe('depleted');
            expect(got.outcrop.state.remainingHp).toBe(0);
        });
    });

    describe('strike session rules', () => {
        it('requires an NP or LP target for Novice\'s Perseverance', async () => {
            const outcropId = await generateExampleNode();
            const characterId = createCharacter('Novice', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId,
            }, ctx));
            const strike = parseResult(await handleGatheringManage({
                action: 'strike', sessionId: start.session.id,
                strikeAction: 'novices_perseverance',
            }, ctx));
            expect(strike.error).toBeDefined();
            expect(strike.message).toContain('NP or LP');
        });

        it('enforces once-per-session on non-Rapid actions', async () => {
            const outcropId = await generateExampleNode();
            const characterId = createCharacter('Miner', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId,
            }, ctx));
            const sessionId = start.session.id;
            // Bank LP (Lucky Strike needs 10 NP), then Iron Focus twice.
            await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'basic_strike', rollOverride: 9,
            }, ctx); // 14 NP
            await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'lucky_strike', rollOverride: 9,
            }, ctx); // LP 24
            await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'iron_focus', rollOverride: 1,
            }, ctx); // LP 19; IF +5 active
            const twice = parseResult(await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'iron_focus', rollOverride: 1,
            }, ctx));
            expect(twice.error).toBeDefined();
            expect(twice.message).toContain('already used');
        });

        it('runs out of Strike Dice after five strikes', async () => {
            const outcropId = await generateExampleNode();
            const characterId = createCharacter('Miner', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId,
            }, ctx));
            const sessionId = start.session.id;
            for (let i = 0; i < 5; i += 1) {
                const strike = parseResult(await handleGatheringManage({
                    action: 'strike', sessionId, strikeAction: 'basic_strike', rollOverride: 9,
                }, ctx));
                expect(strike.success).toBe(true);
            }
            const sixth = parseResult(await handleGatheringManage({
                action: 'strike', sessionId, strikeAction: 'basic_strike', rollOverride: 9,
            }, ctx));
            expect(sixth.error).toBeDefined();
            expect(sixth.message).toContain('No Strike Dice remaining');
        });

        it('settles only once (no double settlement)', async () => {
            const outcropId = await generateExampleNode();
            const characterId = createCharacter('Miner', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId,
            }, ctx));
            await handleGatheringManage({
                action: 'settle', sessionId: start.session.id,
            }, ctx);
            const twice = parseResult(await handleGatheringManage({
                action: 'settle', sessionId: start.session.id,
            }, ctx));
            expect(twice.error).toBeDefined();
            expect(twice.message).toContain('already ended');
        });
    });

    describe('routing', () => {
        it('accepts the create_outcrop, gather_action and finalize aliases', async () => {
            const gen = parseResult(await handleGatheringManage({
                action: 'create_outcrop', tier: 1, difficulty: 'tough',
                rollOverride: [3, 40, 15],
            }, ctx));
            expect(gen.actionType).toBe('generate_outcrop');
            const characterId = createCharacter('John Mining', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId: gen.outcrop.id, characterId,
            }, ctx));
            const strike = parseResult(await handleGatheringManage({
                action: 'gather_action', sessionId: start.session.id,
                strikeAction: 'basic_strike', rollOverride: 9,
            }, ctx));
            expect(strike.actionType).toBe('strike');
            expect(strike.session.state.nodePoints).toBe(14);
            const fin = parseResult(await handleGatheringManage({
                action: 'finalize', sessionId: start.session.id,
            }, ctx));
            expect(fin.actionType).toBe('settle');
            expect(fin.session.status).toBe('ended');
        });

        it('guides on an unknown action', async () => {
            const data = parseResult(await handleGatheringManage({ action: 'xyz' }, ctx));
            expect(data.error).toBe('invalid_action');
            expect(data.suggestions).toBeDefined();
        });

        it('errors on missing outcrops, sessions and characters', async () => {
            const outcropId = await generateExampleNode();
            const noOutcrop = parseResult(await handleGatheringManage(
                { action: 'get_outcrop', outcropId: 'nope' }, ctx));
            expect(noOutcrop.message).toContain('Outcrop not found');
            const noSession = parseResult(await handleGatheringManage({
                action: 'strike', sessionId: 'nope', strikeAction: 'basic_strike',
            }, ctx));
            expect(noSession.message).toContain('Gathering session not found');
            const noChar = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId, characterId: 'nope',
            }, ctx));
            expect(noChar.message).toContain('Character not found');
        });
    });

    // H2-2: settle computed the declared rewards but persisted nothing —
    // the yield units never reached the material pool and the Explosive
    // Node injury never reached the character sheet.
    describe('settle pays its declared rewards (H2-2)', () => {
        it('credits the cleared yields to the gatherer material pool', async () => {
            // T1 Easy, Normal variation: HP 2, NP 40, LP 5, yields 500/250.
            const gen = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'easy',
                variationRoll: 10, rollOverride: [2, 40, 5],
            }, ctx));
            expect(gen.success).toBe(true);
            const johnId = createCharacter('John Mining', { mining: 5 });

            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId: gen.outcrop.id, characterId: johnId,
            }, ctx));
            expect(start.success).toBe(true);

            // Clear both pools: three basic strikes (10 + 5 mining = 15 NP
            // each) then Novice's Perseverance (2d10 keep highest, no
            // gathering skill) for the LP requirement.
            for (let i = 0; i < 3; i += 1) {
                await handleGatheringManage({
                    action: 'strike', sessionId: start.session.id,
                    strikeAction: 'basic_strike', rollOverride: 10,
                }, ctx);
            }
            const perseverance = parseResult(await handleGatheringManage({
                action: 'strike', sessionId: start.session.id,
                strikeAction: 'novices_perseverance', target: 'lp', rollOverride: [10, 10],
            }, ctx));
            expect(perseverance.success).toBe(true);

            const settle = parseResult(await handleGatheringManage({
                action: 'settle', sessionId: start.session.id,
            }, ctx));
            expect(settle.npCleared).toBe(true);
            expect(settle.lpCleared).toBe(true);
            expect(settle.yields.normalYieldUnits).toBe(500);
            expect(settle.yields.luckyYieldUnits).toBe(250);

            // The settlement's declared rewards are paid for real: mining
            // cleared the node, so the ore units land in the T1 pool.
            expect(settle.materialsCredited).toEqual([
                { materialType: 'ore', tier: 't1', units: 500, kind: 'normal' },
                { materialType: 'ore', tier: 't1', units: 250, kind: 'lucky' },
            ]);
            const craftingRepo = new CraftingRepository(getDb());
            const pool = craftingRepo.getMaterialPool(johnId, 'ore', 't1');
            expect(pool).toHaveLength(1);
            expect(pool[0].units).toBe(750);
        });

        it('persists the Explosive Node injury onto the character sheet', async () => {
            // Explosive variation (roll 1): uncleared NP → the rock explodes.
            const gen = parseResult(await handleGatheringManage({
                action: 'generate_outcrop', tier: 1, difficulty: 'safe',
                variationRoll: 1, rollOverride: [2, 20, 0],
            }, ctx));
            const johnId = createCharacter('John Mining', { mining: 5 });
            const start = parseResult(await handleGatheringManage({
                action: 'start_session', outcropId: gen.outcrop.id, characterId: johnId,
            }, ctx));

            // No strikes: NP 0 < 20 → the injury roll fires. Face 6 = Head.
            const settle = parseResult(await handleGatheringManage({
                action: 'settle', sessionId: start.session.id, rollOverride: 6,
            }, ctx));
            expect(settle.npCleared).toBe(false);
            expect(settle.explosionInjury).toMatchObject({
                roll: 6, type: 'head', name: 'Head Injury',
            });
            // Uncleared NP pays no yield.
            expect(settle.materialsCredited).toEqual([]);
            expect(settle.injuryPersisted).toEqual({ type: 'head', name: 'Head Injury' });

            const charRepo = new CharacterRepository(getDb());
            const injuries = charRepo.findById(johnId)!.injuries ?? [];
            expect(injuries).toHaveLength(1);
            expect(injuries[0]).toMatchObject({ type: 'head', name: 'Head Injury' });
            expect(injuries[0].id).toMatch(
                /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
            );
        });
    });
});