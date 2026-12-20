/**
 * P6.8b — Lyrian Chronicles v0.13.3: Downed / Mortal Wound, the 5-step
 * Encounter Conclusion Phase, and Lyrian conditions through `combat_manage`
 * (+ the `combat_action` Downed Action surface).
 *
 * Canon (rulebook-0.13.3.md):
 *   L644 "A character that drops to 0 HP or lower is Downed."
 *   L706 downed ⇒ prone; attacks vs downed are Sure Hit/Full Pierce; "Downed
 *        players may still use actions with the 'downed' keyword".
 *   L708 "Downed players may receive an Injury at the end of combat."
 *   L710 Mortally Wounded at -maxHp — "can no longer take any actions";
 *        active effects "automatically vanish" at turn start; "die at the end
 *        of the encounter resolution phase unless the mortal wound is removed".
 *   L712 enemies may be downed; "grunts always instantly die if they are
 *        reduced to 0 (unless they have an ability that states otherwise)".
 *   L866-876 Downed Actions: Crawl 2 AP / Grit 2 AP (heal 4) / Play Dead 4 AP
 *        ("state ends when you take any action other than Play Dead") /
 *        Throw Rock 2 AP (2 damage, 40ft, Sure Hit/Full Pierce).
 *   L906-942 Encounter Conclusion Phase — five ordered steps: conclusion
 *        actions (one per PC), deaths & downed recovery (stabilize at 1 HP),
 *        1d10 Injury Table, loot (Clim + items), EXP.
 *
 * P6.8b wiring under test:
 *   - CombatEngine.applyLyrianDownedTransitions (evaluateDownedState hooks in
 *     applyDamage/heal; grunt instant death; downedCountThisCombat episodes;
 *     Downed falls Prone; healing above 0 HP recovers but keeps the count).
 *   - CombatEngine.useLyrianDownedAction (resolveDownedAction + AP + effects)
 *     and the combat_action grit/play_dead/throw_rock routing.
 *   - combat_manage conclude — resolveEncounterConclusion driven through the
 *     handlers: injuries persisted onto CharacterRepository, Clim via
 *     updateCurrency, loot items via Item/Inventory repos, EXP via
 *     LyrianProgressionService.addExp, phase 'concluded'.
 *   - combat_manage apply_condition/remove_condition/clear_burning + the
 *     P6.9 start/end-of-turn ticks across advances (Bleeding/Toxic/Regrowth/
 *     Burning/Hellfire + 2d10+Toughness saves).
 *   - Lyrian encounters reject the 5e death_save/lair_action with guidance;
 *     legacy encounters keep both until P12.4.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleCombatManage, CombatManageTool } from '../../src/server/consolidated/combat-manage.js';
import { handleCombatAction, CombatActionTool } from '../../src/server/consolidated/combat-action.js';
import { handleRestManage } from '../../src/server/consolidated/rest-manage.js';
import {
    handleCreateEncounter,
    clearCombatState
} from '../../src/server/handlers/combat-handlers.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { EncounterRepository } from '../../src/storage/repos/encounter.repo.js';
import { randomUUID } from 'crypto';
import type { CombatEngine, CombatParticipant } from '../../src/engine/combat/engine.js';
import { ConditionType } from '../../src/engine/combat/conditions.js';
import {
    LYRIAN_INJURY_TABLE
} from '../../src/engine/combat/encounter-conclusion.js';
import { LYRIAN_INJURY_TYPES } from '../../src/schema/character.js';
import type { Character } from '../../src/schema/character.js';
import { LYRIAN_CONDITION_IDS } from '../../src/engine/combat/lyrian-conditions.js';
import { FIXED_TIMESTAMP } from '../fixtures';

process.env.NODE_ENV = 'test';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };
const BOSS_STATS = { power: 6, focus: 5, agility: 4, toughness: 5 };

type Ctx = { sessionId: string };

function parseResult(result: { content: Array<{ type: string; text: string }> }): any {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- (?:COMBAT_MANAGE|COMBAT_ACTION)_JSON\n([\s\S]*?)\n(?:COMBAT_MANAGE|COMBAT_ACTION)_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) return parsed;
    } catch {
        // not JSON
    }
    return { error: 'parse_failed', rawText: text };
}

describe('combat_manage Lyrian wiring (P6.8b)', () => {
    let ctx: Ctx;
    let eid: string;
    let legacyEid: string;

    function engineOf(encounterId: string): CombatEngine {
        const engine = getCombatManager().get(`${ctx.sessionId}:${encounterId}`);
        if (!engine) throw new Error('engine missing from combat manager');
        return engine;
    }

    function engine(): CombatEngine {
        return engineOf(eid);
    }

    function participant(id: string): CombatParticipant {
        const p = engine().getState()!.participants.find(p => p.id === id);
        if (!p) throw new Error(`participant ${id} missing`);
        return p;
    }

    function currentParticipantId(): string | undefined {
        const state = engine().getState()!;
        return state.turnOrder[state.currentTurnIndex];
    }

    async function createEncounter(): Promise<string> {
        const created = await handleCreateEncounter({
            seed: 'p6-8b-test',
            participants: [
                { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30, isEnemy: false,
                  position: { x: 5, y: 5 }, unitTier: 'pc', mainStats: PC_STATS },
                { id: 'goblin', name: 'Goblin', initiative: 5, hp: 7, maxHp: 7, isEnemy: true,
                  position: { x: 6, y: 5 }, unitTier: 'grunt', mainStats: GRUNT_STATS },
                { id: 'boss', name: 'Boss', initiative: 4, hp: 40, maxHp: 40, isEnemy: true,
                  position: { x: 7, y: 5 }, unitTier: 'boss', mainStats: BOSS_STATS },
                { id: 'ally', name: 'Ally', initiative: 3, hp: 25, maxHp: 25, isEnemy: false,
                  position: { x: 5, y: 6 }, unitTier: 'pc', mainStats: PC_STATS }
            ]
        }, ctx);
        const match = created.content[0].text.match(/encounter-[\w-]+/);
        if (!match) throw new Error('encounter id not found in create response');
        return match[0];
    }

    async function createLegacyEncounter(): Promise<string> {
        const created = await handleCreateEncounter({
            seed: 'p6-8b-legacy',
            participants: [
                { id: 'lhero', name: 'Legacy Hero', initiative: 10, hp: 20, maxHp: 20, isEnemy: false },
                { id: 'lorc', name: 'Legacy Orc', initiative: 5, hp: 15, maxHp: 15, isEnemy: true }
            ]
        }, ctx);
        const match = created.content[0].text.match(/encounter-[\w-]+/);
        if (!match) throw new Error('legacy encounter id not found in create response');
        return match[0];
    }

    async function manage(action: string, extra: Record<string, unknown> = {}, encounterId = eid) {
        return parseResult(await handleCombatManage(
            { action, encounterId, ...extra }, ctx));
    }

    async function act(action: string, extra: Record<string, unknown> = {}) {
        return parseResult(await handleCombatAction(
            { action, encounterId: eid, ...extra }, ctx));
    }

    /** The P6.8 downing sequence: downed, recovered, downed again (2 episodes). */
    function downHeroTwice(): void {
        engine().applyDamage('hero', 30); // 0 HP — Downed, episode 1
        engine().heal('hero', 31);        // healed above 0 — active, count kept
        engine().applyDamage('hero', 30); // 0 HP — Downed again, episode 2
    }

    beforeEach(async () => {
        ctx = { sessionId: `p6-8b-${randomUUID()}` };
        getDb(':memory:');
        getDb().exec('DELETE FROM inventory_items');
        getDb().exec('DELETE FROM items');
        getDb().exec('DELETE FROM characters');
        getDb().exec('DELETE FROM encounters');
        clearCombatState();
        // Character rows for the two PCs (injury/Clim/EXP persistence targets).
        const charRepo = new CharacterRepository(getDb());
        charRepo.create({
            id: 'hero', name: 'Hero', hp: 30, maxHp: 30,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        } as Character);
        charRepo.create({
            id: 'ally', name: 'Ally', hp: 25, maxHp: 25,
            createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
        } as Character);
        eid = await createEncounter();
        legacyEid = await createLegacyEncounter();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // A. DOWNED & MORTAL WOUND TRANSITIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('Downed & Mortal Wound transitions (P6.8)', () => {
        it('a grunt reduced to 0 HP dies instantly (never Downed)', () => {
            engine().applyDamage('goblin', 7);
            const goblin = participant('goblin');
            expect(goblin.hp).toBe(0);
            expect(goblin.isDead).toBe(true);
            expect(goblin.isDowned).toBeFalsy();
            expect(goblin.downedCountThisCombat ?? 0).toBe(0);
        });

        it('a PC reduced to 0 HP is Downed + Prone, downedCount 1', () => {
            engine().applyDamage('hero', 30);
            const hero = participant('hero');
            expect(hero.hp).toBe(0);
            expect(hero.isDowned).toBe(true);
            expect(hero.isMortallyWounded).toBeFalsy();
            expect(hero.downedCountThisCombat).toBe(1);
            expect(engine().hasCondition('hero', ConditionType.PRONE)).toBe(true);
        });

        it('a PC at -maxHp HP is Mortally Wounded (count unchanged)', () => {
            engine().applyDamage('hero', 30); // Downed, episode 1
            engine().applyDamage('hero', 31); // -31 <= -30 — Mortally Wounded
            const hero = participant('hero');
            expect(hero.hp).toBe(-31);
            expect(hero.isDowned).toBe(true);
            expect(hero.isMortallyWounded).toBe(true);
            expect(hero.downedCountThisCombat).toBe(1);
        });

        it('healing above 0 HP recovers; the downed count persists', () => {
            engine().applyDamage('hero', 30); // Downed, episode 1
            engine().heal('hero', 31);        // healed to full
            const hero = participant('hero');
            expect(hero.hp).toBe(30);
            expect(hero.isDowned).toBe(false);
            expect(hero.isMortallyWounded).toBe(false);
            // "a character healed above 0 HP is active again but still carries
            // their downed count" — the per-combat injury record.
            expect(hero.downedCountThisCombat).toBe(1);
        });

        it('a second downing increments the episode count', () => {
            downHeroTwice();
            const hero = participant('hero');
            expect(hero.hp).toBe(0);
            expect(hero.isDowned).toBe(true);
            expect(hero.downedCountThisCombat).toBe(2);
        });

        it('a Downed character keeps their turn (downed ≠ dead)', () => {
            engine().applyDamage('hero', 30); // hero Downed (turn order index 0)
            const state = engine().getState()!;
            // Put the last participant (ally) on the clock; the next advance
            // wraps to the downed hero instead of skipping them.
            state.currentTurnIndex = state.turnOrder.length - 1;
            expect(currentParticipantId()).toBe('ally');
            engine().nextTurnWithConditions();
            expect(currentParticipantId()).toBe('hero');
            expect(engine().getState()!.round).toBe(2);
        });

        it('a dead participant is still skipped', () => {
            engine().applyDamage('goblin', 7); // grunt dead (turn order index 1)
            const state = engine().getState()!;
            state.currentTurnIndex = 0; // hero on the clock
            engine().nextTurnWithConditions();
            expect(currentParticipantId()).toBe('boss'); // goblin skipped
        });

        it('Mortally Wounded effects vanish at the start of the turn', () => {
            downHeroTwice();
            engine().applyDamage('hero', 31); // -31 — Mortally Wounded
            expect(participant('hero').isMortallyWounded).toBe(true);
            engine().lyrianApplyCondition('hero', { id: 'bleeding' });
            expect(participant('hero').lyrianConditions?.some(c => c.id === 'bleeding')).toBe(true);
            // Advance the full round back to the hero — effects vanish.
            engine().nextTurnWithConditions(); // hero end -> goblin
            engine().nextTurnWithConditions(); // goblin end -> boss
            engine().nextTurnWithConditions(); // boss end -> ally
            engine().nextTurnWithConditions(); // ally end -> hero start: vanish
            expect(currentParticipantId()).toBe('hero');
            expect(participant('hero').lyrianConditions ?? []).toHaveLength(0);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // B. DOWNED ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('Downed actions (P6.8, rulebook L866-876)', () => {
        it('Grit: 2 AP heals 4 HP and recovers a downed actor', () => {
            engine().applyDamage('hero', 30); // Downed at 0 HP, 4 AP available
            const result = engine().useLyrianDownedAction('hero', 'grit');
            expect(result.ok).toBe(true);
            expect(result.apSpent).toBe(2);
            expect(result.apRemaining).toBe(2);
            expect(result.effects.healAmount).toBe(4);
            expect(participant('hero').hp).toBe(4);
            // Healed above 0 HP — active again (count kept for injuries).
            expect(participant('hero').isDowned).toBe(false);
            expect(participant('hero').downedCountThisCombat).toBe(1);
        });

        it('Play Dead: 4 AP sets the feigned-death state; any other action ends it', () => {
            engine().applyDamage('hero', 30); // Downed
            const dead = engine().useLyrianDownedAction('hero', 'play_dead');
            expect(dead.ok).toBe(true);
            expect(dead.apSpent).toBe(4);
            expect(dead.effects.playingDead).toBe(true);
            expect(participant('hero').playingDead).toBe(true);
            // "This state ends when you take any action other than Play Dead."
            participant('hero').ap = 4; // headroom for the follow-up action
            const next = engine().useLyrianDownedAction('hero', 'grit');
            expect(next.ok).toBe(true);
            expect(next.playingDeadEnded).toBe(true);
            expect(participant('hero').playingDead).toBe(false);
        });

        it('Throw Rock: 2 damage within 40ft; beyond 40ft is rejected', () => {
            engine().applyDamage('hero', 30); // Downed
            // goblin at (6,5) — 5ft from hero (5,5).
            const hit = engine().useLyrianDownedAction('hero', 'throw_rock', { targetId: 'goblin' });
            expect(hit.ok).toBe(true);
            expect(hit.apSpent).toBe(2);
            expect(hit.effects.damage).toBe(2);
            expect(hit.effects.sureHit).toBe(true);
            expect(participant('goblin').hp).toBe(5);
            // Move the goblin to (15,5) — 50ft — out of range.
            participant('goblin').position = { x: 15, y: 5 };
            const miss = engine().useLyrianDownedAction('hero', 'throw_rock', { targetId: 'goblin' });
            expect(miss.ok).toBe(false);
            expect(miss.error).toContain('40ft');
        });

        it('Crawl: 2 AP moves 5ft while Prone and stays Prone', () => {
            engine().applyDamage('hero', 30); // Downed + Prone
            const result = engine().useLyrianDownedAction('hero', 'crawl', {
                targetPosition: { x: 6, y: 5 }
            });
            expect(result.ok).toBe(true);
            expect(result.apSpent).toBe(2);
            expect(result.effects.moveFt).toBe(5);
            expect(result.effects.remainsProne).toBe(true);
            expect(participant('hero').position).toEqual({ x: 6, y: 5 });
            expect(engine().hasCondition('hero', ConditionType.PRONE)).toBe(true);
        });

        it('an actor who is not downed is rejected', () => {
            const result = engine().useLyrianDownedAction('hero', 'grit');
            expect(result.ok).toBe(false);
            expect(result.error).toContain('downed state');
        });

        it('a Mortally Wounded actor can take no actions', () => {
            engine().applyDamage('hero', 30);
            engine().applyDamage('hero', 31); // Mortally Wounded
            const result = engine().useLyrianDownedAction('hero', 'grit');
            expect(result.ok).toBe(false);
            expect(result.error).toContain('can no longer take any actions');
        });

        it('a dead actor takes no actions', () => {
            participant('hero').isDead = true;
            const result = engine().useLyrianDownedAction('hero', 'grit');
            expect(result.ok).toBe(false);
            expect(result.error).toContain('dead character takes no actions');
        });

        it('grit/play_dead/throw_rock route through combat_action', async () => {
            engine().applyDamage('hero', 30); // Downed
            const grit = await act('grit', { actorId: 'hero' });
            expect(grit.success).toBe(true);
            expect(grit.apSpent).toBe(2);
            expect(grit.downedAction).toBe('grit');
            expect(grit.effects.healAmount).toBe(4);
            expect(participant('hero').hp).toBe(4);

            // Down again for the Play Dead tool call (AP headroom — Grit
            // already spent 2 AP).
            engine().applyDamage('hero', 4);
            participant('hero').ap = 4;
            const feign = await act('play_dead', { actorId: 'hero' });
            expect(feign.success).toBe(true);
            expect(feign.apSpent).toBe(4);
            expect(participant('hero').playingDead).toBe(true);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // C. LYRIAN CONDITIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('Lyrian conditions (P6.9 wiring)', () => {
        it('apply_condition applies a condition (parameterized X carried)', async () => {
            const bleeding = await manage('apply_condition', {
                participantId: 'hero', conditionId: 'bleeding'
            });
            expect(bleeding.success).toBe(true);
            expect(bleeding.applied).toBe(true);
            expect(participant('hero').lyrianConditions?.some(c => c.id === 'bleeding')).toBe(true);

            const burning = await manage('apply_condition', {
                participantId: 'hero', conditionId: 'burning', value: 3
            });
            expect(burning.success).toBe(true);
            expect(participant('hero').lyrianConditions?.find(c => c.id === 'burning')?.value).toBe(3);
        });

        it('same-name application is suppressed (highest value kept)', async () => {
            await manage('apply_condition', { participantId: 'goblin', conditionId: 'burning', value: 3 });
            const weaker = await manage('apply_condition', {
                participantId: 'goblin', conditionId: 'burning', value: 2
            });
            expect(weaker.applied).toBe(false);
            expect(weaker.reason).toBe('suppressed-same-name');
            expect(weaker.keptValue).toBe(3);
            expect(participant('goblin').lyrianConditions?.find(c => c.id === 'burning')?.value).toBe(3);
        });

        it('Bleeding ticks 1d6 true damage at the start of the turn', async () => {
            await manage('apply_condition', { participantId: 'goblin', conditionId: 'bleeding' });
            await manage('advance'); // -> goblin's turn: start-of-turn tick
            const hp = participant('goblin').hp;
            expect(hp).toBeLessThan(7);
            expect(hp).toBeGreaterThanOrEqual(1);
        });

        it('Regrowth heals 3 + the applier Focus at the start of the turn', async () => {
            engine().applyDamage('boss', 10); // 40 -> 30
            await manage('apply_condition', {
                participantId: 'boss', conditionId: 'regrowth',
                sourceId: 'ally', applierFocus: 2
            });
            await manage('advance'); // -> goblin
            await manage('advance'); // -> boss: start-of-turn tick
            expect(participant('boss').hp).toBe(35); // 30 + 3 + 2
        });

        it('Burning ticks X damage at the end of the turn', async () => {
            await manage('apply_condition', { participantId: 'goblin', conditionId: 'burning', value: 3 });
            await manage('advance'); // -> goblin's turn (start phase: no damage)
            await manage('advance'); // goblin end-of-turn tick: 3 damage
            expect(participant('goblin').hp).toBe(4);
        });

        it('clear_burning spends 1 AP to remove Burning', async () => {
            await manage('apply_condition', { participantId: 'goblin', conditionId: 'burning', value: 3 });
            expect(participant('goblin').ap).toBe(2); // grunt AP budget
            const cleared = await manage('clear_burning', { participantId: 'goblin' });
            expect(cleared.success).toBe(true);
            expect(cleared.cleared).toBe('burning');
            expect(cleared.apSpent).toBe(1);
            expect(participant('goblin').ap).toBe(1);
            expect(participant('goblin').lyrianConditions ?? []).toHaveLength(0);
        });

        it('Hellfire locks its 1-AP removal after the target turn has passed', async () => {
            await manage('apply_condition', { participantId: 'goblin', conditionId: 'hellfire', value: 2 });
            await manage('advance'); // -> goblin's turn
            await manage('advance'); // goblin end tick: 2 damage + grace burn-down
            expect(participant('goblin').hp).toBe(5);
            const locked = await manage('clear_burning', { participantId: 'goblin' });
            expect(locked.error).toBe(true);
            expect(locked.message).toContain('window closed');
        });

        it('saveEnds: 2d10+Toughness vs 11+applierFocus — fails against high Focus', async () => {
            // Potency 11+15 = 26 vs the grunt's 2d10+2 (max 22) — always fails.
            await manage('apply_condition', {
                participantId: 'goblin', conditionId: 'bleeding',
                saveEnds: true, applierFocus: 15
            });
            await manage('advance'); // goblin start tick (damage)
            await manage('advance'); // goblin end tick: save fails — persists
            expect(participant('goblin').lyrianConditions?.some(c => c.id === 'bleeding' && c.saveEnds)).toBe(true);
        });

        it('saveEnds: a Toughness headroom save succeeds and ends the condition', async () => {
            // Potency 11+0 = 11 vs 2d10+15 (min 17) — always succeeds.
            participant('hero').mainStats = { ...PC_STATS, toughness: 15 };
            await manage('apply_condition', {
                participantId: 'hero', conditionId: 'bleeding', saveEnds: true
            });
            await manage('advance'); // hero end tick: save succeeds — removed
            expect(participant('hero').lyrianConditions ?? []).toHaveLength(0);
        });

        it('remove_condition removes; Petrify needs explicit removal', async () => {
            await manage('apply_condition', { participantId: 'hero', conditionId: 'bleeding' });
            const removed = await manage('remove_condition', {
                participantId: 'hero', conditionId: 'bleeding'
            });
            expect(removed.success).toBe(true);
            expect(removed.removed).toBe(true);
            expect(participant('hero').lyrianConditions ?? []).toHaveLength(0);

            await manage('apply_condition', { participantId: 'goblin', conditionId: 'petrify' });
            const rejected = await manage('remove_condition', {
                participantId: 'goblin', conditionId: 'petrify'
            });
            expect(rejected.error).toBe(true);
            expect(rejected.message).toContain('explicitPetrifyRemoval');
            const explicit = await manage('remove_condition', {
                participantId: 'goblin', conditionId: 'petrify', explicitPetrifyRemoval: true
            });
            expect(explicit.success).toBe(true);
            expect(participant('goblin').lyrianConditions ?? []).toHaveLength(0);
        });

        it('Stun zeroes AP/RP; removal refunds the lost RP', async () => {
            const applied = await manage('apply_condition', { participantId: 'goblin', conditionId: 'stun' });
            expect(applied.success).toBe(true);
            expect(applied.apDelta).toBe(-2);
            expect(applied.rpDelta).toBe(-1);
            expect(participant('goblin').ap).toBe(0);
            expect(participant('goblin').rp).toBe(0);
            const removed = await manage('remove_condition', { participantId: 'goblin', conditionId: 'stun' });
            expect(removed.success).toBe(true);
            expect(removed.rpRefund).toBe(1);
            expect(participant('goblin').rp).toBe(1);
        });

        it('legacy encounters reject Lyrian conditions', async () => {
            const data = await manage('apply_condition', {
                participantId: 'lhero', conditionId: 'bleeding'
            }, legacyEid);
            expect(data.error).toBe(true);
            expect(data.message).toContain('Lyrian encounter');
        });

        it('the condition catalog carries all 31 canon conditions', () => {
            expect(LYRIAN_CONDITION_IDS).toHaveLength(31);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // D. ENCOUNTER CONCLUSION (combat_manage:conclude)
    // ═══════════════════════════════════════════════════════════════════════

    describe('combat_manage:conclude — the 5-step Encounter Conclusion Phase', () => {
        it('runs all five steps and persists injuries, Clim, items and EXP', async () => {
            // Battle state entering the phase:
            //  hero: downed twice (injury severity 2), at 0 HP
            //  ally: downed once, at 0 HP, mana drained to 5
            //  goblin: grunt reduced to 0 — already dead
            //  boss: untouched at 40 HP
            downHeroTwice();
            engine().applyDamage('ally', 25);
            engine().applyDamage('goblin', 7);
            participant('ally').mana = 5; // headroom so Draw Mana is meaningful

            const data = await manage('conclude', {
                conclusionActions: [
                    { participantId: 'ally', action: 'draw_mana' },
                    { participantId: 'boss', action: 'second_wind' },
                    { participantId: 'goblin', action: 'draw_mana' }
                ],
                effectInjuries: [{ participantId: 'hero', injuryTypes: ['laceration'] }],
                lootShares: [
                    { participantId: 'hero', clim: 100, items: ['goblin ear'] },
                    { participantId: 'ally', clim: 50 }
                ],
                expShares: [
                    { participantId: 'hero', exp: 500 },
                    { participantId: 'ally', exp: 250 }
                ]
            });

            expect(data.success).toBe(true);
            expect(data.actionType).toBe('conclude');
            expect(data.phase).toBe('concluded');
            expect(engine().getState()!.phase).toBe('concluded');

            // The five steps, in canon order.
            expect(data.steps).toHaveLength(5);
            expect(data.steps[0]).toContain('Step 1 —');
            expect(data.steps[1]).toContain('Step 2 —');
            expect(data.steps[2]).toContain('Step 3 —');
            expect(data.steps[3]).toContain('Step 4 —');
            expect(data.steps[4]).toContain('Step 5 —');

            const byId = new Map<string, any>(
                data.participants.map((r: any) => [r.id, r] as [string, any])
            );

            // ── Step 1 — conclusion actions (PCs only) ──────────────────────
            const allyAction = byId.get('ally').conclusionAction;
            expect(allyAction.resolved).toBe(true);
            expect(allyAction.effects.manaAfter).toBe(6); // 5 + 1 regained
            expect(participant('ally').mana).toBe(6);
            // Boss + grunt don't qualify ("Players may use one Encounter
            // Conclusion action each" — player actions).
            expect(byId.get('boss').conclusionAction.resolved).toBe(false);
            expect(byId.get('boss').conclusionAction.reason).toContain('player actions');
            expect(byId.get('goblin').conclusionAction.resolved).toBe(false);

            // ── Step 2 — deaths & stabilization ─────────────────────────────
            const heroDeath = byId.get('hero').death;
            expect(heroDeath.stabilized).toBe(true);
            expect(heroDeath.hpAfter).toBe(1);
            expect(participant('hero').hp).toBe(1);
            expect(participant('hero').isDowned).toBeFalsy();
            expect(engine().hasCondition('hero', ConditionType.PRONE)).toBe(false);
            const allyDeath = byId.get('ally').death;
            expect(allyDeath.stabilized).toBe(true);
            expect(participant('ally').hp).toBe(1);
            expect(byId.get('boss').death.reason).toContain('Not downed');
            expect(byId.get('goblin').death.alreadyDead).toBe(true);

            // ── Step 3 — injuries persisted onto CharacterRepository ────────
            const charRepo = new CharacterRepository(getDb());
            const heroChar = charRepo.findById('hero')!;
            expect(heroChar.injuries).toHaveLength(2);
            const downedInjury = heroChar.injuries.find(i => i.severity !== undefined);
            expect(downedInjury).toBeDefined();
            expect(downedInjury!.severity).toBe(2); // "an injury of varying levels"
            expect(LYRIAN_INJURY_TYPES).toContain(downedInjury!.type);
            const tableEntry = LYRIAN_INJURY_TABLE.find(e => e.type === downedInjury!.type)!;
            expect(downedInjury!.name).toBe(tableEntry.name);
            expect(downedInjury!.effect).toBe(tableEntry.effect);
            expect(downedInjury!.id).toMatch(/^[0-9a-f-]{36}$/i);
            const effectInjury = heroChar.injuries.find(i => i.type === 'laceration');
            expect(effectInjury).toBeDefined(); // effect injuries stack
            const allyChar = charRepo.findById('ally')!;
            expect(allyChar.injuries).toHaveLength(1);
            expect(allyChar.injuries[0].severity).toBe(1);

            // ── Step 4 — loot: Clim currency + items into inventory ─────────
            expect(heroChar.currency?.clim).toBe(100);
            expect(heroChar.clim).toBe(100); // scalar mirror
            expect(charRepo.findById('ally')!.currency?.clim).toBe(50);
            const itemRows = getDb().prepare(
                'SELECT ii.quantity FROM inventory_items ii JOIN items i ON i.id = ii.item_id ' +
                "WHERE ii.character_id = 'hero' AND i.name = 'goblin ear'"
            ).all() as Array<{ quantity: number }>;
            expect(itemRows).toHaveLength(1);
            expect(itemRows[0].quantity).toBe(1);

            // ── Step 5 — EXP via LyrianProgressionService.addExp ────────────
            expect(heroChar.exp).toBe(500);
            expect(charRepo.findById('ally')!.exp).toBe(250);

            // HP/mana synced to the character records (DB is source of truth).
            expect(heroChar.hp).toBe(1);
            expect(allyChar.hp).toBe(1);
            expect(allyChar.mana).toBe(6);

            // The persisted encounter reflects the phase outcome.
            const reloaded = new EncounterRepository(getDb()).loadState(eid);
            const reloadedHero = reloaded!.participants.find((p: any) => p.id === 'hero');
            expect(reloadedHero!.hp).toBe(1);

            // Persisted report mirrors the DB writes.
            expect(data.persisted.injuries.find((i: any) => i.participantId === 'hero').injuries).toHaveLength(2);
            expect(data.persisted.clim).toContainEqual({ participantId: 'hero', clim: 100 });
            expect(data.persisted.exp).toContainEqual(
                expect.objectContaining({ participantId: 'hero', expGained: 500 }));
        });

        it('errors on an unknown encounter', async () => {
            const data = await manage('conclude', {}, 'encounter-does-not-exist');
            expect(data.error).toBe(true);
            expect(data.message).toContain('not found');
        });

        it('the "conclusion" alias routes to conclude', async () => {
            const data = await manage('conclusion');
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('conclude');
            expect(data.steps).toHaveLength(5);
        });

        it('escaped characters take no conclusion actions (RB L576)', async () => {
            // AUDIT-FIX-2 lore audit #10: the combat_manage wiring forwards
            // hasEscapedMap, and resolveEncounterConclusion rejects it.
            participant('hero').hasEscapedMap = true;
            const data = await manage('conclude', {
                conclusionActions: [
                    { participantId: 'hero', action: 'draw_mana' }
                ]
            });
            expect(data.success).toBe(true);
            const hero = data.participants.find((p: any) => p.id === 'hero');
            expect(hero.conclusionAction.resolved).toBe(false);
            expect(hero.conclusionAction.reason).toMatch(/escap/i);
        });

        it('marks the DB encounter completed so rest_manage and combat_manage:end succeed (BUG-01)', async () => {
            const db = getDb();
            new CharacterRepository(db).update('hero', { mainStats: PC_STATS });

            const concluded = await manage('conclude');
            expect(concluded.success).toBe(true);
            expect(concluded.phase).toBe('concluded');

            const row = db.prepare('SELECT status, active_token_id FROM encounters WHERE id = ?')
                .get(eid) as { status: string; active_token_id: string | null };
            expect(row.status).toBe('completed');
            expect(row.active_token_id).toBeNull();

            // Rest succeeds immediately after conclude (both rest and long routes).
            const restRes = await handleRestManage({
                action: 'rest',
                characterId: 'hero',
                accommodation: 'camp'
            }, ctx);
            expect(restRes.isError).toBeFalsy();
            expect(restRes.content[0].text).toContain('8-hour rest');

            const longRes = await handleRestManage({
                action: 'long',
                characterId: 'hero',
                accommodation: 'camp'
            }, ctx);
            expect(longRes.isError).toBeFalsy();
            expect(longRes.content[0].text).toContain('8-hour rest');

            // Simulate a restart/session mismatch where the in-memory engine is gone:
            // combat_manage:end still closes the persisted encounter idempotently.
            getCombatManager().delete(`${ctx.sessionId}:${eid}`);
            const endRes = await handleCombatManage({ action: 'end', encounterId: eid }, ctx);
            expect(endRes.isError).toBeFalsy();
            expect(endRes.content[0].text).toContain('COMBAT ENDED');
        });

        // H2-3 + BUG-07: a Mortally Wounded participant dies in the -maxHp
        // band. Before the fix, charRepo.update re-parsed the character through
        // CharacterSchema.hp.min(0) and threw, rolling back the whole conclude
        // call; the empty catch in the attack sync path dropped the negative HP
        // so the character row and the encounter token disagreed.
        it('conclude persists a Mortally Wounded death at negative HP and syncs token + character (H2-3 / BUG-07)', async () => {
            // Hero 30/30 -> Downed (0) -> Mortally Wounded (-31 <= -30).
            engine().applyDamage('hero', 30);
            engine().applyDamage('hero', 31);
            expect(participant('hero').hp).toBe(-31);
            expect(participant('hero').isMortallyWounded).toBe(true);

            const data = await manage('conclude');
            expect(data.success).toBe(true);
            expect(data.phase).toBe('concluded');

            // The death resolved during the Encounter Conclusion phase.
            const heroResult = data.participants.find((p: any) => p.id === 'hero');
            expect(heroResult.death.died).toBe(true);

            // BUG-07: the character row and the persisted token AGREE on HP —
            // no silent drop, no mismatch.
            const heroChar = new CharacterRepository(getDb()).findById('hero')!;
            expect(heroChar.hp).toBe(-31);
            const reloaded = new EncounterRepository(getDb()).loadState(eid);
            const reloadedHero = reloaded!.participants.find((p: any) => p.id === 'hero');
            expect(reloadedHero.hp).toBe(-31);
            expect(reloadedHero.isDead).toBe(true);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // E. 5e REJECTION + LEGACY FALLBACK (P12.4 transitional)
    // ═══════════════════════════════════════════════════════════════════════

    describe('death_save/lair_action rejection on Lyrian encounters', () => {
        it('death_save is rejected with Downed-lifecycle guidance', async () => {
            const data = await manage('death_save', { characterId: 'hero' });
            expect(data.error).toBe(true);
            expect(data.message).toContain('Downed');
            expect(data.message).toContain('conclude');
            expect(data.message).toContain('P12.4');
        });

        it('lair_action is rejected (Lyrian encounters have no LAIR slot)', async () => {
            const data = await manage('lair_action', { actionDescription: 'Boulder volley' });
            expect(data.error).toBe(true);
            expect(data.message).toContain('LAIR');
            expect(data.message).toContain('P6.2');
        });

        it('legacy encounters keep death saves and the 5e lair handler', async () => {
            engineOf(legacyEid).applyDamage('lhero', 20); // legacy clamps at 0
            const deathSave = await manage('death_save', { characterId: 'lhero' }, legacyEid);
            expect(deathSave.success).toBe(true);
            expect(deathSave.message).toContain('DEATH SAVING THROW');

            const lair = await manage('lair_action', { actionDescription: ' x' }, legacyEid);
            expect(lair.error).toBe(true);
            // Reached the 5e handler (lair-turn validation), not the Lyrian
            // rejection.
            expect(lair.message).toContain("lair's turn");
            expect(lair.message).not.toContain('P6.2');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // F. TOOL SURFACE
    // ═══════════════════════════════════════════════════════════════════════

    describe('tool surface (P6.8b)', () => {
        it('combat_manage declares the new actions + description', () => {
            for (const action of ['conclude', 'apply_condition', 'remove_condition', 'clear_burning']) {
                expect(CombatManageTool.actionSchemas[action], action).toBeDefined();
                expect(CombatManageTool.description).toContain(action);
            }
        });

        it('top-level inputSchema passes the new fields (withSession stripping)', () => {
            const parsed = CombatManageTool.inputSchema.safeParse({
                action: 'conclude', encounterId: eid,
                conclusionActions: [{ participantId: 'hero', action: 'draw_mana' }],
                effectInjuries: [{ participantId: 'hero', injuryTypes: ['laceration'] }],
                lootShares: [{ participantId: 'hero', clim: 100 }],
                expShares: [{ participantId: 'hero', exp: 500 }],
                participantId: 'hero', conditionId: 'bleeding', value: 2,
                sourceId: 'ally', applierFocus: 3, roundsRemaining: 2,
                expiresAt: 'end', saveEnds: true, weaponId: 'sword-1',
                burningImmune: false, explicitPetrifyRemoval: true
            });
            expect(parsed.success).toBe(true);
            if (parsed.success) {
                expect(parsed.data.conclusionActions).toHaveLength(1);
                expect(parsed.data.lootShares).toHaveLength(1);
                expect(parsed.data.expShares).toHaveLength(1);
                expect(parsed.data.conditionId).toBe('bleeding');
                expect(parsed.data.explicitPetrifyRemoval).toBe(true);
            }
        });

        it('combat_action declares the Downed Actions', () => {
            for (const action of ['grit', 'play_dead', 'throw_rock']) {
                expect(CombatActionTool.actionSchemas[action], action).toBeDefined();
                expect(CombatActionTool.description).toContain(action);
            }
        });
    });
});