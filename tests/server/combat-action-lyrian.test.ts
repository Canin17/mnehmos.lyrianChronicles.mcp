/**
 * P6.7 — Lyrian Chronicles v0.13.3 combat actions through `combat_action`.
 *
 * Every action category from the task: attacks (light/heavy/precise/thrown/
 * opportunity), reactions & defense (dodge/block/defend), tactical actions
 * (move/disengage/stand/crawl/push/grapple/prepare/interact_object/
 * drop_object/grab_ally/aurasense/mount/dismount), stealth (hide/sneak/
 * hunker_down/overwatch/search + Trick Attack), the Escape Map action, the
 * grunt-only Retreat/Stride, and the legacy-alias ripple (shared action names
 * route by encounter ruleset; Kept at P12.4 for legacy encounters).
 *
 * Canon (rulebook-0.13.3.md §Actions in combat):
 *   Light Attack 1 AP / Heavy 2 AP (4d6 + 2xPower; 5d6 two-handed melee) /
 *   Precise 2 AP (2d4 + Power, focus doubled, Pinpoint) / Thrown "1 or 2 AP ...
 *   up to 15ft range" / Opportunity Attack "0 RP or 1 RP ... minimum damage
 *   equal to your Power regardless of the target's guard unless the target
 *   blocks" / Dodge 1 RP / Block 1 RP / Defend "3 AP: Your next basic Dodge or
 *   Block before the start of your next turn costs 0 RP" / Move "X AP" /
 *   Disengage 2 AP / Stand 1 AP / Crawl "2 AP: move up to 5ft while Prone" /
 *   Push "2 AP - 5ft ... target may spend 1 RP to not get pushed" / Grapple
 *   "4 AP ... escape power equal to their power ... equal to 8 ... Upkeep 4 AP
 *   ... Does not work against Boss enemies" / Prepare "X AP ... cannot prepare
 *   actions with a base AP cost of 0 or with a base cost of higher than 2 AP" /
 *   Interact "X AP" / Drop Object 0 AP / Grab Ally 1 AP / Aurasense "0 AP ...
 *   within 120ft" / Hide "3 AP ... reduced by 1 at +10 Stealth" / Sneak 2 AP /
 *   Hunker Down 2 AP / Overwatch "2 AP ... 90 degree 90ft long cone" / Search
 *   "2 AP ... 20x20ft area within 30ft ... +10ft per +5 Perception" / Escape
 *   "spend all your AP to escape as your first action of the turn" / Retreat
 *   1 AP + Stride 1 AP (non-heroic, once per turn) / Mount + Dismount 1 AP
 *   (P6.10, DC20 Riding for the fast variant).
 *
 * Trick Attack (keywords.json): "the target of the attack must spend double RP
 * to react to a Trick Attack" — a Hiding attacker marks it; an Overwatch cone
 * covering the attacker suppresses it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleCombatAction, CombatActionTool } from '../../src/server/consolidated/combat-action.js';
import {
    handleCreateEncounter,
    clearCombatState
} from '../../src/server/handlers/combat-handlers.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ConcentrationRepository } from '../../src/storage/repos/concentration.repo.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';
import { randomUUID } from 'crypto';
import type { CombatEngine, CombatParticipant } from '../../src/engine/combat/engine.js';
import { ConditionType, DurationType } from '../../src/engine/combat/conditions.js';

process.env.NODE_ENV = 'test';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };
const BOSS_STATS = { power: 6, focus: 5, agility: 4, toughness: 5 };

type Ctx = { sessionId: string };

function parseResult(result: { content: Array<{ type: string; text: string }> }): any {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_ACTION_JSON\n([\s\S]*?)\nCOMBAT_ACTION_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) return parsed;
    } catch {
        // not JSON
    }
    return { error: 'parse_failed', rawText: text };
}

describe('combat_action Lyrian actions (P6.7)', () => {
    let ctx: Ctx;
    let eid: string;

    function engine(): CombatEngine {
        const engine = getCombatManager().get(`${ctx.sessionId}:${eid}`);
        if (!engine) throw new Error('engine missing from combat manager');
        return engine;
    }

    function participant(id: string): CombatParticipant {
        const p = engine().getState()!.participants.find(p => p.id === id);
        if (!p) throw new Error(`participant ${id} missing`);
        return p;
    }

    async function createEncounter(): Promise<string> {
        const created = await handleCreateEncounter({
            seed: 'p6-7-test',
            participants: [
                { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30, isEnemy: false,
                  position: { x: 5, y: 5 }, unitTier: 'pc', mainStats: PC_STATS },
                { id: 'goblin', name: 'Goblin', initiative: 5, hp: 7, maxHp: 7, isEnemy: true,
                  position: { x: 6, y: 5 }, unitTier: 'grunt', mainStats: GRUNT_STATS },
                { id: 'boss', name: 'Boss', initiative: 4, hp: 40, maxHp: 40, isEnemy: true,
                  position: { x: 7, y: 5 }, unitTier: 'boss', mainStats: BOSS_STATS },
                { id: 'horse', name: 'Horse', initiative: 3, hp: 20, maxHp: 20, isEnemy: false,
                  position: { x: 5, y: 6 } }
            ]
        }, ctx);
        const match = created.content[0].text.match(/encounter-[\w-]+/);
        if (!match) throw new Error('encounter id not found in create response');
        return match[0];
    }

    async function act(action: string, extra: Record<string, unknown> = {}) {
        const data = parseResult(await handleCombatAction(
            { action, encounterId: eid, ...extra }, ctx));
        if (data.success === undefined && process.env.P67_DEBUG) {
            console.log('P67 DEBUG', action, JSON.stringify(data).slice(0, 800));
        }
        return data;
    }

    beforeEach(async () => {
        ctx = { sessionId: `p6-7-${randomUUID()}` };
        getDb(':memory:');
        getDb().exec('DELETE FROM encounters');
        clearCombatState();
        eid = await createEncounter();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // TOOL SURFACE
    // ═══════════════════════════════════════════════════════════════════════

    describe('tool surface', () => {
        it('declares every Lyrian action at the tool level', () => {
            const expected = [
                'light_attack', 'heavy_attack', 'precise_attack', 'thrown_attack',
                'opportunity_attack', 'block', 'defend', 'stand', 'crawl', 'push',
                'grapple', 'interact_object', 'drop_object', 'grab_ally', 'aurasense',
                'mount', 'dismount', 'hide', 'sneak', 'hunker_down', 'overwatch',
                'search', 'escape_map', 'stride'
            ];
            for (const action of expected) {
                expect(CombatActionTool.actionSchemas[action], action).toBeDefined();
                expect(CombatActionTool.description).toContain(action);
            }
        });

        it('top-level inputSchema declares the Lyrian action fields (withSession stripping)', () => {
            const parsed = CombatActionTool.inputSchema.safeParse({
                action: 'hide', encounterId: eid, actorId: 'hero',
                stealthBonus: 12, apCost: 2, mountId: 'horse', directionDeg: 90
            });
            expect(parsed.success).toBe(true);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // ATTACKS
    // ═══════════════════════════════════════════════════════════════════════

    describe('attacks', () => {
        it('threads injury-table modifiers into the attack seam (H2-18)', async () => {
            // Wound target: +1 incoming damage. Eye attacker: -3 hit rate.
            participant('goblin').injuries = ['wound'];
            participant('hero').injuries = ['eye'];
            participant('goblin').evasion = 0; // guarantee the hit for the wound line
            const result = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            const text = result.content[0].text;
            expect(text).toContain('bonus -3'); // Eye Injury accuracy penalty
            expect(text).toContain('Wound Injury: +1 incoming damage');
        });

        // ═══════════════════════════════════════════════════════════════════
        // Audit cycle 20261223-2250 (behavioral) — A1/A2/A3 pins.
        // ═══════════════════════════════════════════════════════════════════

        it('A1: the basic-attack seam threads P6.9 condition modifiers (attacker + defender)', async () => {
            // Baseline: the seeded light attack hits with no conditions
            // (evasion 0 guarantees the hit — the seeded d20 can miss).
            participant('goblin').evasion = 0;
            const baseResult = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            const base = parseResult(baseResult);
            expect(base.hit).toBe(true);

            // Sunder 4 on the defender: guard 2 floors to 0 — the damage
            // delta is exactly the guard Sunder removed (min(guard, sunder)).
            eid = await createEncounter();
            participant('goblin').evasion = 0;
            participant('goblin').lyrianConditions = [{ id: 'sunder', value: 4 }];
            const sunderResult = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            expect(sunderResult.content[0].text).toContain('guard delta -4');
            const sundered = parseResult(sunderResult);
            expect(sundered.damage).toBe(base.damage + 2);

            // Blinded 1 on the attacker: the -1 accuracy penalty reaches the
            // breakdown (the resolver side is pinned in the resolver tests).
            eid = await createEncounter();
            participant('goblin').evasion = 0;
            participant('hero').lyrianConditions = [{ id: 'blinded', value: 1 }];
            const blindedResult = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            expect(blindedResult.content[0].text).toContain('bonus -1');
        });

        it('A2: a Downed character loses Concentration automatically (P7.4)', async () => {
            const charRepo = new CharacterRepository(getDb());
            const concRepo = new ConcentrationRepository(getDb());
            // Character rows persist across tests in this file (AF-07 leaves
            // some behind); the concentration table FKs to characters(id).
            getDb().exec('DELETE FROM characters');
            charRepo.create({
                id: 'boss', name: 'Boss', characterType: 'pc', level: 5,
                hp: 40, maxHp: 40, ac: 12,
                mainStats: BOSS_STATS,
                subStats: { fitness: 3, cunning: 2, reason: 2, awareness: 1, presence: 1 },
                createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
            } as any);
            concRepo.create({ characterId: 'boss', activeSpell: 'Darkness', spellLevel: 0, startedAt: 1 });

            // One hit downs the boss (1 HP left; evasion 0 guarantees the
            // hit — grunts skip the Downed state, so the target must not be
            // one). "When a character gets Downed, they lose Concentration."
            participant('boss').hp = 1;
            participant('boss').evasion = 0;
            const data = await act('light_attack', { actorId: 'hero', targetId: 'boss', skipReactionWindow: true });
            expect(data.success).toBe(true);
            expect(participant('boss').isDowned).toBe(true);
            // No concentration_manage check_auto needed.
            expect(concRepo.isConcentrating('boss')).toBe(false);
        });

        it('A3: a Prone attacker pays +1 AP / +1 RP for attacks without the Prone keyword', async () => {
            participant('hero').lyrianConditions = [{ id: 'prone', value: 0 }];
            const data = await act('light_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            // Table cost 1 AP + the Prone surcharge; light attack RP 0 + 1.
            expect(data.apSpent).toBe(2);
            expect(data.rpSpent).toBe(1);
        });

        it('light_attack spends 1 AP and resolves through the P6.5 resolver', async () => {
            const before = participant('goblin').hp;
            const data = await act('light_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('light_attack');
            expect(data.apSpent).toBe(1);
            expect(participant('hero').ap).toBe(3); // 4 max - 1
            expect(data.hit).toBeTypeOf('boolean');
            if (data.hit) {
                // Unblocked hits floor at 1; guard (2x Toughness band) applies.
                expect(participant('goblin').hp).toBeLessThan(before);
            } else {
                expect(participant('goblin').hp).toBe(before);
            }
        });

        it('heavy_attack spends 2 AP', async () => {
            const data = await act('heavy_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
        });

        it('precise_attack spends 2 AP and carries Pinpoint', async () => {
            const data = await act('precise_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(data.rawText).toMatch(/Pinpoint/i);
        });

        it('rejects an attack the actor cannot pay AP for', async () => {
            participant('hero').ap = 0;
            const result = await handleCombatAction(
                { action: 'heavy_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            expect(result.content[0].text).toMatch(/AP/i);
        });

        it('thrown_attack is light (1 AP) or heavy (2 AP) and respects the 15ft range', async () => {
            const light = await act('thrown_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(light.success).toBe(true);
            expect(light.apSpent).toBe(1);

            // Goblin 4 squares (20ft) away is past the 15ft thrown range.
            participant('goblin').position = { x: 9, y: 5 };
            const heavy = await act('thrown_attack', {
                actorId: 'hero', targetId: 'goblin', attackType: 'heavy'
            });
            expect(heavy.error).toBe(true);
            expect(heavy.message).toMatch(/15ft/);

            const precise = await act('thrown_attack', {
                actorId: 'hero', targetId: 'goblin', attackType: 'precise'
            });
            expect(precise.error).toBe(true);
        });

        it('opportunity_attack spends RP (0 light / 1 heavy-precise) and floors at Power', async () => {
            const light = await act('opportunity_attack', { actorId: 'goblin', targetId: 'hero' });
            expect(light.success).toBe(true);
            expect(light.rpSpent).toBe(0);
            expect(participant('goblin').rp).toBe(participant('goblin').maxRp);

            const heavy = await act('opportunity_attack', {
                actorId: 'goblin', targetId: 'hero', attackType: 'heavy'
            });
            expect(heavy.success).toBe(true);
            expect(heavy.rpSpent).toBe(1);

            // "minimum damage equal to your Power regardless of the target's
            // guard unless the target blocks" — on an unblocked hit the loss
            // is at least the attacker's Power (3 for the grunt).
            if (heavy.hit) {
                expect(heavy.damage).toBeGreaterThanOrEqual(3);
            }
        });

        it('a defender reaction declared at attack time spends the defender RP', async () => {
            const rpBefore = participant('hero').rp;
            const data = await act('light_attack', {
                actorId: 'goblin', targetId: 'hero', defenderReaction: 'dodge'
            });
            expect(data.success).toBe(true);
            expect(data.reaction).toBe('dodge');
            expect(participant('hero').rp).toBe(rpBefore - 1);
        });

        it('a Hiding attacker marks the Trick Attack — the reaction costs double RP', async () => {
            participant('goblin').isHiding = true;
            const rpBefore = participant('hero').rp;
            const data = await act('light_attack', {
                actorId: 'goblin', targetId: 'hero', defenderReaction: 'dodge'
            });
            expect(data.success).toBe(true);
            expect(data.trickAttack).toBe(true);
            // "the target of the attack must spend double RP to react" — 2 RP.
            expect(participant('hero').rp).toBe(rpBefore - 2);
            // Attacking breaks Hiding.
            expect(participant('goblin').isHiding).toBe(false);
        });

        it('an Overwatch cone covering a Hiding attacker suppresses the Trick Attack', async () => {
            // Hero watches east (towards the goblin at +x) — 90 degree cone.
            participant('hero').overwatchCone = {
                directionDeg: 0, rangeFt: 90, angleDeg: 90, actorId: 'hero'
            };
            participant('goblin').isHiding = true;
            const rpBefore = participant('hero').rp;
            const data = await act('light_attack', {
                actorId: 'goblin', targetId: 'hero', defenderReaction: 'dodge'
            });
            expect(data.success).toBe(true);
            expect(data.trickAttack).toBe(false);
            expect(participant('hero').rp).toBe(rpBefore - 1);
        });

        it('a declared Dodge is consumed by the next attack against the declarer', async () => {
            await act('dodge', { actorId: 'hero' });
            expect(participant('hero').declaredDefense).toBe('dodge');
            const rpAfterDeclaration = participant('hero').rp;
            const data = await act('light_attack', { actorId: 'goblin', targetId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.reaction).toBe('dodge');
            expect(participant('hero').declaredDefense).toBeNull();
            // The RP was paid at declaration — the attack does not charge again.
            expect(participant('hero').rp).toBe(rpAfterDeclaration);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // REACTIONS & DEFENSE
    // ═══════════════════════════════════════════════════════════════════════

    describe('reactions & defense', () => {
        it('dodge spends 1 RP and declares the dodge defense', async () => {
            const rpBefore = participant('hero').rp;
            const data = await act('dodge', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.rpSpent).toBe(1);
            expect(participant('hero').rp).toBe(rpBefore - 1);
            expect(participant('hero').declaredDefense).toBe('dodge');
        });

        it('block spends 1 RP and declares the block defense', async () => {
            const rpBefore = participant('hero').rp;
            const data = await act('block', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.rpSpent).toBe(1);
            expect(participant('hero').rp).toBe(rpBefore - 1);
            expect(participant('hero').declaredDefense).toBe('block');
        });

        it('defend spends 3 AP and makes the next Dodge/Block free', async () => {
            const apBefore = participant('hero').ap;
            const defend = await act('defend', { actorId: 'hero' });
            expect(defend.success).toBe(true);
            expect(participant('hero').ap).toBe(apBefore - 3);
            expect(participant('hero').freeDefenseActive).toBe(true);

            const rpBefore = participant('hero').rp;
            const dodge = await act('dodge', { actorId: 'hero' });
            expect(dodge.success).toBe(true);
            expect(dodge.rpSpent).toBe(0);
            expect(participant('hero').rp).toBe(rpBefore);
            // The free window is consumed.
            expect(participant('hero').freeDefenseActive).toBe(false);
        });

        it('dodge with no RP left is rejected', async () => {
            participant('hero').rp = 0;
            const result = await handleCombatAction(
                { action: 'dodge', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/RP/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // TACTICAL ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('tactical actions', () => {
        it('move spends 1 AP per Speed increment and repositions (Lyrian route)', async () => {
            const data = await act('move', {
                actorId: 'hero', targetPosition: { x: 7, y: 5 } // 1 square = 5ft <= 20ft speed
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').ap).toBe(3);
            expect(participant('hero').position).toEqual({ x: 7, y: 5 });
        });

        it('move charges 2 AP for two Speed increments', async () => {
            const data = await act('move', {
                actorId: 'hero', targetPosition: { x: 10, y: 5 } // 25ft > 20ft speed
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
        });

        it('disengage spends 2 AP and suppresses opportunity attacks', async () => {
            const data = await act('disengage', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('hero').hasDisengaged).toBe(true);
        });

        it('stand spends 1 AP and removes Prone', async () => {
            engine().applyCondition('hero', {
                type: ConditionType.PRONE, durationType: DurationType.PERMANENT
            });
            const data = await act('stand', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').ap).toBe(3);
            expect(engine().hasCondition('hero', ConditionType.PRONE)).toBe(false);
        });

        it('crawl spends 2 AP to move 5ft while Prone (and may be used Downed)', async () => {
            engine().applyCondition('hero', {
                type: ConditionType.PRONE, durationType: DurationType.PERMANENT
            });
            const data = await act('crawl', {
                actorId: 'hero', targetPosition: { x: 6, y: 5 }
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('hero').position).toEqual({ x: 6, y: 5 });
            // Crawl "remains prone" (P6.8 downed actions).
            expect(engine().hasCondition('hero', ConditionType.PRONE)).toBe(true);

            const tooFar = await act('crawl', {
                actorId: 'hero', targetPosition: { x: 9, y: 5 } // 15ft > 5ft
            });
            expect(tooFar.error).toBe(true);
        });

        it('push spends 2 AP and shoves the target 5ft away', async () => {
            const data = await act('push', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('goblin').position).toEqual({ x: 7, y: 5 });
        });

        it('pushed target may spend 1 RP to resist', async () => {
            const rpBefore = participant('goblin').rp;
            const data = await act('push', { actorId: 'hero', targetId: 'goblin', resist: true });
            expect(data.success).toBe(true);
            expect(participant('goblin').rp).toBe(rpBefore - 1);
            expect(participant('goblin').position).toEqual({ x: 6, y: 5 });
        });

        it('grapple roots the target for 4 AP + a 4 AP Upkeep', async () => {
            const data = await act('grapple', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(4);
            expect(participant('hero').ap).toBe(0);
            expect(participant('hero').grapplingTargetId).toBe('goblin');
            expect(participant('goblin').grappledBy).toBe('hero');
            expect(participant('goblin').grappleEscapePower).toBe(0);
            expect(participant('hero').activeUpkeeps?.some(
                u => u.id.startsWith('grapple:') && u.apCost === 4)).toBe(true);
        });

        it('grapple does not work against Boss enemies', async () => {
            const result = await handleCombatAction(
                { action: 'grapple', encounterId: eid, actorId: 'hero', targetId: 'boss' }, ctx);
            expect(result.content[0].text).toMatch(/Boss/i);
        });

        it('grapple escape power accumulates to 8 (escape power = Power)', async () => {
            await act('grapple', { actorId: 'hero', targetId: 'goblin' });
            participant('goblin').ap = 6; // grunt ceiling is 2 — test headroom
            const first = await act('grapple', { actorId: 'goblin', escapeWith: 'ap' });
            expect(first.success).toBe(true);
            expect(participant('goblin').grappleEscapePower).toBe(3); // grunt Power 3
            expect(participant('goblin').grapplingTargetId ?? null).toBeNull();
            expect(participant('hero').grapplingTargetId).toBe('goblin');

            await act('grapple', { actorId: 'goblin', escapeWith: 'rp' });
            expect(participant('goblin').grappleEscapePower).toBe(6);

            const third = await act('grapple', { actorId: 'goblin', escapeWith: 'ap' });
            expect(third.success).toBe(true);
            // 9 >= 8 — the target escapes: the grapple is cleared both ways.
            expect(participant('hero').grapplingTargetId).toBeNull();
            expect(participant('goblin').grappledBy).toBeNull();
            expect(participant('hero').activeUpkeeps?.some(
                u => u.id.startsWith('grapple:'))).toBe(false);
        });

        it('a dropped Grapple Upkeep ends the grapple at the start of the turn', async () => {
            await act('grapple', { actorId: 'hero', targetId: 'goblin' });
            // Cap the hero's AP below the 4 AP upkeep so the pools cannot pay.
            participant('hero').maxAp = 2;
            const order = engine().getState()!.turnOrder;
            for (let i = 0; i < order.length; i++) {
                engine().nextTurnWithConditions();
                if (engine().getCurrentParticipant()?.id === 'hero') break;
            }
            expect(participant('hero').grapplingTargetId).toBeNull();
            expect(participant('goblin').grappledBy).toBeNull();
        });

        it('prepare consumes 1-2 AP, records the trigger, and rejects out-of-band costs', async () => {
            const data = await act('prepare', {
                actorId: 'hero', apCost: 2, trigger: 'the goblin closes', description: 'Heavy Attack'
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('hero').preparedAction).toMatchObject({
                trigger: 'the goblin closes', apCost: 2
            });

            const zero = await act('prepare', {
                actorId: 'hero', apCost: 0, trigger: 't', description: 'd'
            });
            expect(zero.error).toBe(true);
            const three = await act('prepare', {
                actorId: 'hero', apCost: 3, trigger: 't', description: 'd'
            });
            expect(three.error).toBe(true);
        });

        it('interact_object costs the declared AP (1 by default)', async () => {
            const data = await act('interact_object', {
                actorId: 'hero', description: 'open the door'
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').ap).toBe(3);
        });

        it('drop_object costs 0 AP', async () => {
            const apBefore = participant('hero').ap;
            const data = await act('drop_object', { actorId: 'hero', description: 'the lantern' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(0);
            expect(participant('hero').ap).toBe(apBefore);
        });

        it('grab_ally spends 1 AP on a Downed ally (release is free)', async () => {
            participant('horse').isDowned = true;
            const data = await act('grab_ally', { actorId: 'hero', targetId: 'horse' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').draggingAllyId).toBe('horse');

            const release = await act('grab_ally', { actorId: 'hero', release: true });
            expect(release.success).toBe(true);
            expect(release.apSpent).toBe(0);
            expect(participant('hero').draggingAllyId).toBeNull();
        });

        it('grab_ally rejects an ally that is not Downed', async () => {
            const result = await handleCombatAction(
                { action: 'grab_ally', encounterId: eid, actorId: 'hero', targetId: 'horse' }, ctx);
            expect(result.content[0].text).toMatch(/Downed/i);
        });

        it('aurasense reports the unit tier within 120ft for 0 AP', async () => {
            const data = await act('aurasense', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(0);
            expect(data.auraTier).toBe('Grunt');

            const boss = await act('aurasense', { actorId: 'hero', targetId: 'boss' });
            expect(boss.auraTier).toBe('Boss');

            participant('goblin').position = { x: 30, y: 5 }; // 125ft > 120ft
            const far = await act('aurasense', { actorId: 'hero', targetId: 'goblin' });
            expect(far.error).toBe(true);
        });

        it('mount costs 1 AP (0 on a fast-check success) and marks both ends', async () => {
            const data = await act('mount', {
                actorId: 'hero', mountId: 'horse', targetId: 'horse'
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').ap).toBe(3);
            expect(participant('hero').mountedOnId).toBe('horse');
            expect(participant('horse').hasRider).toBe(true);
        });

        it('a successful DC20 Riding check mounts for 0 AP', async () => {
            // 20 skill points beat DC20 on any roll (total >= 21).
            const data = await act('mount', {
                actorId: 'hero', mountId: 'horse', targetId: 'horse',
                attemptFast: true, ridingSkillPoints: 20, seed: 'p6-7-ride'
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(0);
            expect(participant('hero').ap).toBe(4);
            expect(participant('hero').mountedOnId).toBe('horse');
        });

        it('mount rejects a size mismatch and an in-use mount', async () => {
            const size = await handleCombatAction(
                { action: 'mount', encounterId: eid, actorId: 'hero', mountId: 'giant-dragonfly' }, ctx);
            expect(size.content[0].text).toMatch(/rider-size|tiny/i);

            participant('horse').hasRider = true;
            const inUse = await handleCombatAction(
                { action: 'mount', encounterId: eid, actorId: 'hero', mountId: 'horse', targetId: 'horse' }, ctx);
            expect(inUse.content[0].text).toMatch(/in use/i);
        });

        it('dismount costs 1 AP and clears the mount state', async () => {
            await act('mount', { actorId: 'hero', mountId: 'horse', targetId: 'horse' });
            const data = await act('dismount', { actorId: 'hero', destinationFt: 0 });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('hero').mountedOnId).toBeNull();
            expect(participant('horse').hasRider).toBe(false);
        });

        it('dismount while unmounted is rejected', async () => {
            const result = await handleCombatAction(
                { action: 'dismount', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/mounted/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // STEALTH ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('stealth actions', () => {
        it('hide costs 3 AP (2 at Stealth +10) and enters Hiding', async () => {
            const data = await act('hide', { actorId: 'hero', coverTier: 'low' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(3);
            expect(participant('hero').ap).toBe(1);
            expect(participant('hero').isHiding).toBe(true);
        });

        it('hide is 2 AP at a +10 Stealth bonus', async () => {
            const data = await act('hide', { actorId: 'hero', stealthBonus: 12, coverTier: 'low' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
        });

        it('hide is blocked after being the target of an attack since last turn', async () => {
            participant('hero').attackedSinceLastTurn = true;
            const result = await handleCombatAction(
                { action: 'hide', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/attack/i);
        });

        it('sneak moves within Speed while Hiding and ends in cover to stay Hidden', async () => {
            engine().getState()!.props = [{
                id: 'wall-1', position: '5,6', label: 'Half Wall',
                propType: 'cover', cover: 'low'
            }];
            await act('hide', { actorId: 'hero', stealthBonus: 12 });
            const data = await act('sneak', {
                actorId: 'hero', targetPosition: { x: 4, y: 5 } // 5ft, wall at (5,6) adjacent
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').position).toEqual({ x: 4, y: 5 });
            expect(participant('hero').isHiding).toBe(true);
        });

        it('sneak without ending in cover loses Hiding', async () => {
            await act('hide', { actorId: 'hero', stealthBonus: 12, coverTier: 'low' });
            const data = await act('sneak', {
                actorId: 'hero', targetPosition: { x: 3, y: 5 } // no cover near (3,5)
            });
            expect(data.success).toBe(true);
            expect(participant('hero').isHiding).toBe(false);
        });

        it('sneak requires Hiding', async () => {
            const result = await handleCombatAction(
                { action: 'sneak', encounterId: eid, actorId: 'hero', targetPosition: { x: 4, y: 5 } }, ctx);
            expect(result.content[0].text).toMatch(/Hiding/i);
        });

        it('hunker_down treats nearby low cover as high cover until next turn', async () => {
            const data = await act('hunker_down', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('hero').hunkeredDown).toBe(true);
        });

        it('overwatch opens a 90-degree 90ft cone for 2 AP', async () => {
            const data = await act('overwatch', { actorId: 'hero', directionDeg: 90 });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(2);
            expect(participant('hero').overwatchCone).toMatchObject({
                directionDeg: 90, rangeFt: 90, angleDeg: 90
            });
        });

        it('search reveals Hidden foes within the Perception-scaled 20x20ft search area', async () => {
            participant('goblin').isHiding = true;
            participant('goblin').position = { x: 12, y: 5 }; // 35ft from (5,5)

            // Default area = the actor's position: the goblin is 35ft from the
            // area centre — outside the 20x20ft area even at 40ft range.
            const shortRange = await act('search', { actorId: 'hero' });
            expect(shortRange.success).toBe(true);
            expect(shortRange.apSpent).toBe(2);
            expect(shortRange.revealed).toEqual([]); // 30ft base range

            // Declare the search area around the goblin's square: 35ft away is
            // within the +10ft-per-+5 range (40ft), and the goblin is inside
            // the 20x20ft area → revealed (RB L856).
            const longRange = await act('search', {
                actorId: 'hero',
                perceptionBonus: 5, // +10ft per +5 → 40ft
                searchAreaCenter: { x: 12, y: 5 }
            });
            expect(longRange.areaWithinRange).toBe(true);
            expect(longRange.revealed).toContain('goblin');

            // A declared area beyond the range reveals nothing.
            participant('hero').ap = 4; // the two searches above drained the pool
            const outOfRange = await act('search', {
                actorId: 'hero',
                searchAreaCenter: { x: 40, y: 5 } // 175ft from (5,5) > 30ft
            });
            expect(outOfRange.areaWithinRange).toBe(false);
            expect(outOfRange.revealed).toEqual([]);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // ESCAPE MAP
    // ═══════════════════════════════════════════════════════════════════════

    describe('escape_map', () => {
        function setupEscape(): void {
            engine().getState()!.gridBounds = { minX: 0, maxX: 10, minY: 0, maxY: 10 };
            participant('hero').position = { x: 0, y: 5 }; // map edge
        }

        it('spends all AP as the first action and reports the AoO check', async () => {
            setupEscape();
            participant('goblin').position = { x: 0, y: 6 }; // adjacent opponent, also on an edge
            const data = await act('escape_map', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(4);
            expect(participant('hero').ap).toBe(0);
            expect(participant('hero').hasEscapedMap).toBe(true);
            // Equal speeds — "If your movement speed is higher than an enemy,
            // that enemy does not get to make an attack of opportunity" does
            // NOT apply, so the adjacent goblin DOES get one.
            expect(data.opportunityAttackers).toContain('goblin');

            // A goblin escaping FASTER (30ft) denies the slower hero its AoO.
            participant('goblin').speed = 30;
            const faster = await act('escape_map', { actorId: 'goblin' });
            expect(faster.success).toBe(true);
            expect(faster.opportunityAttackers).toEqual([]);
        });

        it('requires starting the turn on a map edge', async () => {
            engine().getState()!.gridBounds = { minX: 0, maxX: 10, minY: 0, maxY: 10 };
            // hero at (5,5) — middle of the map
            const result = await handleCombatAction(
                { action: 'escape_map', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/edge/i);
        });

        it('is forfeited by any other action first', async () => {
            setupEscape();
            await act('interact_object', { actorId: 'hero', description: 'grab the rope' });
            const result = await handleCombatAction(
                { action: 'escape_map', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/escape/i);
        });

        it('requires standing (not Prone/Downed)', async () => {
            setupEscape();
            engine().applyCondition('hero', {
                type: ConditionType.PRONE, durationType: DurationType.PERMANENT
            });
            const result = await handleCombatAction(
                { action: 'escape_map', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/standing/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // GRUNT-ONLY ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('grunt-only actions', () => {
        it('retreat spends 1 AP and denies opportunity attacks (grunt only)', async () => {
            const data = await act('retreat', { actorId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('goblin').ap).toBe(1);
            expect(participant('goblin').hasDisengaged).toBe(true);

            const pc = await handleCombatAction(
                { action: 'retreat', encounterId: eid, actorId: 'hero' }, ctx);
            expect(pc.content[0].text).toMatch(/non-heroic|grunt/i);
        });

        it('retreat is once per turn', async () => {
            await act('retreat', { actorId: 'goblin' });
            const result = await handleCombatAction(
                { action: 'retreat', encounterId: eid, actorId: 'goblin' }, ctx);
            expect(result.content[0].text).toMatch(/once per turn/i);
        });

        it('stride moves double Speed for 1 AP (grunt only)', async () => {
            const data = await act('stride', {
                actorId: 'goblin', targetPosition: { x: 14, y: 5 } // 40ft = 2 x 20ft
            });
            expect(data.success).toBe(true);
            expect(data.apSpent).toBe(1);
            expect(participant('goblin').ap).toBe(1);
            expect(participant('goblin').position).toEqual({ x: 14, y: 5 });

            const pc = await handleCombatAction(
                { action: 'stride', encounterId: eid, actorId: 'hero', targetPosition: { x: 14, y: 5 } }, ctx);
            expect(pc.content[0].text).toMatch(/non-heroic|grunt/i);

            const tooFar = await handleCombatAction(
                { action: 'stride', encounterId: eid, actorId: 'goblin', targetPosition: { x: 24, y: 5 } }, ctx);
            // From (14,5) that is 50ft > the doubled 40ft speed.
            expect(tooFar.content[0].text).toMatch(/double/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // LEGACY ALIAS RIPPLE (shared names route by ruleset; Kept at P12.4)
    // ═══════════════════════════════════════════════════════════════════════

    // ═══════════════════════════════════════════════════════════════════════
    // AF-01 — PLAIN 'attack' ROUTES THROUGH THE LYRIAN PIPELINE
    // ═══════════════════════════════════════════════════════════════════════

    describe('AF-01: plain attack routes to the Lyrian resolver', () => {
        it('resolves via Evasion/Guard (P6.5), spends 1 AP, and downs a boss at 0 HP (RB L706)', async () => {
            // Boss at 5 HP with no guard/evasion: a light attack (2d4 + Power,
            // ≥ 7 damage) always hits (Evasion 0) and always knocks the boss
            // to ≤ 0 HP → Downed (non-grunt, RB L706-712).
            participant('boss').hp = 5;
            participant('boss').guard = 0;
            participant('boss').evasion = 0;

            const data = await act('attack', { actorId: 'hero', targetId: 'boss', skipReactionWindow: true });

            // The Lyrian report, not the 5e attack result.
            expect(data.success).toBe(true);
            expect(data.lyrianAction).toBe(true);
            expect(data.attackType).toBe('light');   // plain attack defaults to light
            expect(data.apSpent).toBe(1);            // light attack = 1 AP (RB L576)
            expect(data.hit).toBe(true);
            expect(participant('hero').ap).toBe(3);  // 4 max − 1 spent
            expect(data.rawText).toContain('LYRIAN LIGHT ATTACK');
            expect(data.rawText).not.toContain('ATTACK ACTION'); // 5e header absent

            // Downed transition (RB L706): ≤ 0 HP on a non-grunt → Downed.
            expect(participant('boss').hp).toBeLessThanOrEqual(0);
            expect(participant('boss').isDowned).toBe(true);
        });
    });

    describe('legacy encounters keep the 5e behaviour for shared names', () => {
        let legacyEid: string;

        beforeEach(async () => {
            const created = await handleCreateEncounter({
                seed: 'p6-7-legacy',
                participants: [
                    { id: 'hero', name: 'Hero', initiativeBonus: 10, hp: 30, maxHp: 30,
                      isEnemy: false, position: { x: 5, y: 5 } },
                    { id: 'goblin', name: 'Goblin', initiativeBonus: 1, hp: 7, maxHp: 7,
                      isEnemy: true, position: { x: 6, y: 5 } }
                ]
            }, ctx);
            legacyEid = created.content[0].text.match(/encounter-[\w-]+/)![0];
        });

        async function actLegacy(action: string, extra: Record<string, unknown> = {}) {
            return parseResult(await handleCombatAction(
                { action, encounterId: legacyEid, ...extra }, ctx));
        }

        it('dodge stays the 5e action with disadvantage', async () => {
            const data = await actLegacy('dodge', { actorId: 'hero' });
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('dodge');
            expect(data.effect).toContain('disadvantage');
        });

        it('prepare stays the 5e readied action', async () => {
            const data = await actLegacy('prepare', {
                actorId: 'hero', readiedAction: 'Cast Shield', trigger: 'When attacked'
            });
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('ready');
        });

        it('retreat stays the disengage alias', async () => {
            const data = await actLegacy('retreat', { actorId: 'hero' });
            expect(data.success).toBe(true);
        });

        it('AF-01: plain attack stays the 5e d20+bonus-vs-AC action', async () => {
            const data = await actLegacy('attack', {
                actorId: 'hero', targetId: 'goblin',
                attackBonus: 20, dc: 10, damage: 3
            });
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('attack');
            expect(data.lyrianAction).toBeUndefined();
            expect(data.rawText).toContain('ATTACK ACTION');   // 5e header
            // 5e damage applied (3, or 6 on a critical — never the Lyrian
            // 2d4 + Power pipeline).
            const legacyEngine = getCombatManager().get(`${ctx.sessionId}:${legacyEid}`)!;
            const goblin = legacyEngine.getState()!.participants.find(p => p.id === 'goblin')!;
            expect(goblin.hp).toBeLessThan(7);
        });

        it('Lyrian-only actions are rejected on a legacy encounter', async () => {
            const result = await handleCombatAction(
                { action: 'hide', encounterId: legacyEid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/Lyrian/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // AUDIT-FIX-2 — combined Ponytail + Lore/Rules audit regressions
    // ═══════════════════════════════════════════════════════════════════════

    describe('AUDIT-FIX-2 regressions', () => {
        // Ponytail #1 — the P8.4 weapon damage profile reaches the resolver.
        it('improvised light attack rolls 2d4 with NO Power bonus (Ponytail #1)', async () => {
            const data = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', weaponGroup: 'improvised'
            });
            expect(data.success).toBe(true);
            // "2d4 (no power bonus)" — the resolver reports the weapon's own
            // damage rule, not the attack-type base (2d4 + Power).
            expect(data.rawText).toMatch(/Damage: 2d4 =/);
            expect(data.rawText).not.toMatch(/Damage: 2d4 \+ Power/);
        });

        it('unproficient unarmed attack deals flat 1 damage (Ponytail #1)', async () => {
            const data = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', weaponGroup: 'unarmed', isProficient: false
            });
            expect(data.success).toBe(true);
            expect(data.rawText).toMatch(/Damage: 1 =/);
        });

        // Ponytail #2 / lore #12 / #28 — Downed / Mortally Wound gating.
        it('attacks against a Downed target are Sure Hit + Full Pierce (RB L706)', async () => {
            participant('goblin').isDowned = true;
            const data = await act('light_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(data.success).toBe(true);
            expect(data.hit).toBe(true); // Sure Hit — always hits
            expect(data.downedTarget).toBe(true);
        });

        it('a Mortally Wounded actor takes no actions (RB L710)', async () => {
            participant('hero').isMortallyWounded = true;
            const result = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            expect(result.content[0].text).toMatch(/Mortally Wounded/i);
        });

        it('a Downed actor may only use Downed actions (RB L868)', async () => {
            // Down for real (HP 0) — useLyrianDownedAction re-derives the
            // downed state from HP via the engine transitions.
            engine().applyDamage('hero', 30);
            const attack = await handleCombatAction(
                { action: 'light_attack', encounterId: eid, actorId: 'hero', targetId: 'goblin' }, ctx);
            expect(attack.content[0].text).toMatch(/Downed/i);
            // Grit (a Downed action) stays available.
            const grit = await act('grit', { actorId: 'hero' });
            expect(grit.success).toBe(true);
        });

        // Lore #4 — Aurasense reads Presence Concealment, not Hiding (RB L818).
        it('aurasense reads Presence Concealment, not Hiding (RB L818)', async () => {
            participant('goblin').presenceConcealed = true;
            const concealed = await act('aurasense', { actorId: 'hero', targetId: 'goblin' });
            expect(concealed.auraTier).toMatch(/Non-heroic/i);

            // Hiding alone does NOT conceal from Aurasense.
            participant('goblin').presenceConcealed = false;
            participant('goblin').isHiding = true;
            const hiding = await act('aurasense', { actorId: 'hero', targetId: 'goblin' });
            expect(hiding.auraTier).toBe('Grunt');
        });

        // Lore #5 / #8 — move clears Hiding and reveals movers to Overwatch.
        it('move clears Hiding (RB L568) and reveals the mover to Overwatch (RB L848)', async () => {
            participant('hero').isHiding = true;
            participant('goblin').position = { x: 5, y: 9 };
            participant('goblin').overwatchCone = {
                directionDeg: 270, rangeFt: 90, angleDeg: 90, actorId: 'goblin'
            };
            const data = await act('move', { actorId: 'hero', targetPosition: { x: 5, y: 2 } });
            expect(data.success).toBe(true);
            expect(participant('hero').isHiding).toBe(false);
            expect(data.lostHiding).toBe(true);
            expect(data.revealedByOverwatch).toBe(true);
        });

        // Lore #6 — Hide requires cover (RB L566/L838).
        it('hide requires cover (RB L566/L838)', async () => {
            // No cover prop near (5,5) and no declared coverTier.
            const result = await handleCombatAction(
                { action: 'hide', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/cover/i);
        });

        // Lore #13 — Crawl requires Prone or Downed (RB L824/L870).
        it('crawl requires Prone or Downed (RB L824/L870)', async () => {
            const standing = await handleCombatAction(
                { action: 'crawl', encounterId: eid, actorId: 'hero', targetPosition: { x: 6, y: 5 } }, ctx);
            expect(standing.content[0].text).toMatch(/Prone or Downed/i);
        });

        // Lore #14 — Trick Attack only applies to attacks costing <= 2 AP (RB L698).
        it('Trick Attack is gated to attacks with an AP cost of 2 or less (RB L698)', async () => {
            participant('hero').isHiding = true;
            const data = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', apCost: 3
            });
            expect(data.success).toBe(true);
            expect(data.trickAttack).toBe(false);
        });

        // Lore #16 — coverDestroyed nullifies the cover bonus (RB L688).
        it('coverDestroyed nullifies the cover bonus (RB L688)', async () => {
            const withCover = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', coverTier: 'high'
            });
            const destroyed = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', coverTier: 'high', coverDestroyed: true
            });
            expect(withCover.success).toBe(true);
            expect(destroyed.success).toBe(true);
            // High cover grants +6 Evasion; a destroyed cover grants neither
            // ("the cover bonus is nullified", RB L688).
            expect(withCover.coverDefense?.evasionBonus).toBe(6);
            expect(destroyed.coverDefense?.evasionBonus).toBe(0);
        });

        // Lore #17 — a ranged attack reports melee-range opportunity attackers (RB L676).
        it('thrown_attack reports melee-range opportunity attackers (RB L676)', async () => {
            participant('goblin').position = { x: 6, y: 5 }; // adjacent to hero (5,5)
            const data = await act('thrown_attack', { actorId: 'hero', targetId: 'boss' });
            expect(data.success).toBe(true);
            expect(data.meleeOpportunityAttackers).toContain('goblin');
        });

        // Ponytail #7 — mount requires the mount to be a participant.
        it('mount requires the mount to be a participant (Ponytail #7)', async () => {
            const result = await handleCombatAction(
                { action: 'mount', encounterId: eid, actorId: 'hero', mountId: 'horse' }, ctx);
            expect(result.content[0].text).toMatch(/participant/i);
        });

        it('mount -> dismount round-trips with a real mount participant (Ponytail #7)', async () => {
            const mount = await act('mount', {
                actorId: 'hero', mountId: 'horse', targetId: 'horse'
            });
            expect(mount.success).toBe(true);
            expect(participant('hero').mountedOnId).toBe('horse');
            expect(participant('horse').hasRider).toBe(true);
            const dismount = await act('dismount', { actorId: 'hero', destinationFt: 0 });
            expect(dismount.success).toBe(true);
            expect(participant('hero').mountedOnId).toBeNull();
            expect(participant('horse').hasRider).toBe(false);
        });

        // Lore #10 — escape_map rejects a Rooted actor (RB L576).
        it('escape_map rejects a Rooted actor (RB L576)', async () => {
            engine().getState()!.gridBounds = { minX: 0, maxX: 10, minY: 0, maxY: 10 };
            participant('hero').position = { x: 0, y: 5 }; // map edge
            participant('hero').lyrianConditions = [{ id: 'root', value: 0 }];
            const result = await handleCombatAction(
                { action: 'escape_map', encounterId: eid, actorId: 'hero' }, ctx);
            expect(result.content[0].text).toMatch(/rooted/i);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // AF-07 — weapon proficiency is derived from the actor character when the
    // caller omits isProficient (previously hardcoded `?? true`).
    // ═══════════════════════════════════════════════════════════════════════

    describe('AF-07: weapon proficiency derived from the actor character', () => {
        beforeEach(() => {
            // Character rows persist across tests in this file; clear them so
            // each case controls the actor's weaponProficiencies exactly.
            getDb().exec('DELETE FROM characters');
        });

        function createCharacter(id: string, weaponProficiencies: string[]): void {
            new CharacterRepository(getDb()).create({
                id, name: id, characterClass: 'Fighter', level: 1, race: 'Human',
                hp: 30, maxHp: 30, ac: 10,
                stats: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
                weaponProficiencies,
                currency: { clim: 0 },
                createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            });
        }

        it('an undeclared isProficient is derived from weaponProficiencies (unproficient -> improvised)', async () => {
            // The actor is proficient in Small weapons ONLY; the declared
            // Polearm is not among them.
            createCharacter('hero', ['small']);
            const data = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', weaponGroup: 'polearm',
            });
            expect(data.success).toBe(true);
            // "treat the weapon as an improvised weapon" — an improvised light
            // attack deals 2d4 with NO Power bonus (the resolver's damage rule).
            expect(data.rawText).toMatch(/Damage: 2d4 =/);
            expect(data.rawText).not.toMatch(/Damage: 2d4 \+ Power/);
        });

        it('an actor proficient in the weapon group keeps normal damage', async () => {
            createCharacter('hero', ['polearm']);
            const data = await act('light_attack', {
                actorId: 'hero', targetId: 'goblin', weaponGroup: 'polearm',
            });
            expect(data.success).toBe(true);
            expect(data.rawText).toMatch(/Damage: 2d4 \+ Power/);
        });

        it('defaults to proficient when the actor has no character record (legacy/NPC)', async () => {
            // 'goblin' is an encounter token with no character row -> proficient.
            const data = await act('light_attack', {
                actorId: 'goblin', targetId: 'boss', weaponGroup: 'polearm',
            });
            expect(data.success).toBe(true);
            expect(data.rawText).toMatch(/Damage: 2d4 \+ Power/);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // PT2-FIX-A — playtest V2 regressions (V2-02 / V2-21 / V2-03 seam)
    // ═══════════════════════════════════════════════════════════════════════

    describe('PT2-FIX-A regressions (V2-02 / V2-21 / V2-03)', () => {
        it('V2-02: thrown_attack honors an item-printed 40ft range over the 15ft default', async () => {
            // 25ft: hero (5,5) → goblin (10,5) = 5 squares.
            participant('goblin').position = { x: 10, y: 5 };

            // Untyped improvised throw: the generic 15ft cap still rejects.
            const untyped = await act('thrown_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(untyped.error).toBe(true);
            expect(untyped.message).toMatch(/15ft/);

            // Grapeshot/Flame Oil print: "thrown up to 40ft", fixed damage.
            participant('goblin').evasion = 0; // guarantee the hit
            const thrown = await act('thrown_attack', {
                actorId: 'hero', targetId: 'goblin', range: 40, damage: 5
            });
            expect(thrown.success).toBe(true);
            expect(thrown.apSpent).toBe(1);
            // "5 full pierce physical damage" — the flat damage lands
            // un-reduced by Guard.
            expect(thrown.damage).toBe(5);
        });

        it('V2-21: heal response reports the true HP delta and syncs the characters row', async () => {
            new CharacterRepository(getDb()).create({
                id: 'hero', name: 'Hero',
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                hp: 30, maxHp: 30,
                createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            });
            engine().applyDamage('hero', 30); // 0 HP — Downed

            const result = await handleCombatAction({
                action: 'heal', encounterId: eid, actorId: 'goblin', targetId: 'hero', amount: 10
            }, ctx);
            const text = result.content[0].text;
            const data = parseResult(result);

            // The header carries the TRUE delta (afterHp - beforeHp = 10).
            expect(data.amount).toBe(10);
            expect(text).toMatch(/HP Restored:\*\*\s*10/);

            // AF-02 pattern: the healed HP syncs back to the characters row.
            const row = getDb().prepare('SELECT hp FROM characters WHERE id = ?').get('hero') as { hp: number };
            expect(row.hp).toBe(10);

            // V2-03: the heal seam also recovers the Downed flag.
            expect(participant('hero').isDowned).toBe(false);
        });

        it('V2-03: a healed-then-recovered actor can act again (no Downed deadlock)', async () => {
            engine().applyDamage('hero', 30); // Downed
            // Heal above 0 HP through the combat_action:heal seam.
            const heal = await act('heal', { actorId: 'goblin', targetId: 'hero', amount: 12 });
            expect(heal.success).toBe(true);
            expect(participant('hero').hp).toBe(12);

            // Before the fix the stale isDowned made this throw "is Downed —
            // only the Downed actions are available".
            const attack = await act('light_attack', { actorId: 'hero', targetId: 'goblin' });
            expect(attack.error).toBeUndefined();
            expect(attack.success).toBe(true);
        });
    });
});