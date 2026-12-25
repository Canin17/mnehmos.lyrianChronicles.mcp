/**
 * P7.4 — Wire use_ability, Lyrian concentration, and Domain/Song aura exclusivity.
 *
 * combat_action:use_ability (cast_spell alias) through the P7.1-P7.3 engines
 * (ability-database / ability-validator / ability-resolver) + the P6.5 attack
 * resolver, on REAL catalog abilities:
 *   - Fireball (2 AP, Light Attack, fire, scatter) — AP deduction, attack
 *     resolution, upgrade-family cooldown (Fireball = Fireball II).
 *   - Harvest Moon (2 AP + 3 Mana, concentration + upkeep, "must make a Save
 *     against your potency") — Mana deduction, Potency (11 + Focus) vs
 *     2d10+Toughness saves, Concentration + Upkeep registration.
 *   - Secret Art: Revitalize (2 AP + 2 Mana, secret-art) and Break Piggy Bank
 *     (0 AP, miracle) — the shared Secret Art/Esoteric Art encounter pool and
 *     the 1-Miracle-per-encounter cap.
 *   - Boundless Wind Stance / Inspiring Song / One Beat, One Heart / Cat Form /
 *     Molten Domain / Blue Tide — the Stance/Song/Transformation/Domain
 *     exclusivity slots and the Domain location replacement.
 *   - Fly / Darkness — the single Concentration slot (max 1, free swap).
 *
 * concentration_manage (P7.4 Lyrian): max 1 effect per character, 0 AP drop,
 * NO automatic CON save on damage, "When a character gets Downed, they lose
 * Concentration" — legacy 5e characters keep the CON-save path (kept at P12.4).
 *
 * aura_manage (P7.4): Domain "Only one domain area may be active at a location
 * at a time" (a new Domain replaces the previous one there) and Song "A
 * character can only have 1 Song active at the same time" (per character).
 *
 * Canon: rulebook-0.13.3.md + config/lyrian-v0.13.3-runtime.json keywords
 * (concentration/domain/song/stance/transformation/upkeep/secret-art/miracle).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { handleCombatAction, CombatActionTool } from '../../src/server/consolidated/combat-action.js';
import { handleConcentrationManage } from '../../src/server/consolidated/concentration-manage.js';
import { handleAuraManage } from '../../src/server/consolidated/aura-manage.js';
import { registerCustomAbility } from '../../src/engine/magic/ability-database.js';
import {
    handleCreateEncounter,
    clearCombatState
} from '../../src/server/handlers/combat-handlers.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ConcentrationRepository } from '../../src/storage/repos/concentration.repo.js';
import { AuraRepository } from '../../src/storage/repos/aura.repo.js';
import { randomUUID } from 'crypto';
import type { CombatEngine, CombatParticipant } from '../../src/engine/combat/engine.js';

process.env.NODE_ENV = 'test';

const PC_STATS = { power: 5, focus: 4, agility: 4, toughness: 3 };
const GRUNT_STATS = { power: 3, focus: 2, agility: 3, toughness: 2 };
const BOSS_STATS = { power: 6, focus: 5, agility: 4, toughness: 5 };

type Ctx = { sessionId: string };

function parseEmbedded(result: { content: Array<{ type: string; text: string }> }, tag: string): any {
    const text = result.content[0].text;
    const match = text.match(new RegExp(`<!-- ${tag}_JSON\\n([\\s\\S]*?)\\n${tag}_JSON -->`));
    if (match) return JSON.parse(match[1]);
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) return parsed;
    } catch {
        // not JSON
    }
    return { error: 'parse_failed', rawText: text };
}

const parseCombat = (result: { content: Array<{ type: string; text: string }> }): any =>
    parseEmbedded(result, 'COMBAT_ACTION');
const parseAura = (result: { content: Array<{ type: string; text: string }> }): any =>
    parseEmbedded(result, 'AURA_MANAGE');

describe('P7.4 — Lyrian ability wiring (use_ability, concentration, Domain/Song)', () => {
    let ctx: Ctx;
    let eid: string;
    let charRepo: CharacterRepository;
    let concentrationRepo: ConcentrationRepository;
    let auraRepo: AuraRepository;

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

    async function createEncounter(lyrian = true): Promise<string> {
        const participants = lyrian
            ? [
                { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30, isEnemy: false,
                  position: { x: 5, y: 5 }, unitTier: 'pc' as const, mainStats: PC_STATS },
                { id: 'goblin', name: 'Goblin', initiative: 5, hp: 7, maxHp: 7, isEnemy: true,
                  position: { x: 6, y: 5 }, unitTier: 'grunt' as const, mainStats: GRUNT_STATS },
                { id: 'boss', name: 'Boss', initiative: 4, hp: 40, maxHp: 40, isEnemy: true,
                  position: { x: 7, y: 5 }, unitTier: 'boss' as const, mainStats: BOSS_STATS }
            ]
            : [
                { id: 'hero', name: 'Hero', initiative: 10, hp: 30, maxHp: 30, isEnemy: false,
                  position: { x: 5, y: 5 }, ac: 15 },
                { id: 'goblin', name: 'Goblin', initiative: 5, hp: 7, maxHp: 7, isEnemy: true,
                  position: { x: 6, y: 5 }, ac: 13 }
            ];
        const created = await handleCreateEncounter({ seed: 'p7-4-test', participants }, ctx);
        const match = created.content[0].text.match(/encounter-[\w-]+/);
        if (!match) throw new Error('encounter id not found in create response');
        return match[0];
    }

    async function act(action: string, extra: Record<string, unknown> = {}) {
        return parseCombat(await handleCombatAction(
            { action, encounterId: eid, ...extra }, ctx));
    }

    const useAbility = (abilityName: string, extra: Record<string, unknown> = {}) =>
        act('use_ability', { actorId: 'hero', abilityName, ...extra });

    function createCharacter(id: string, lyrian: boolean, hp = 30): void {
        const now = new Date().toISOString();
        charRepo.create({
            id,
            name: id,
            characterType: 'pc',
            level: 5,
            hp,
            maxHp: 30,
            ac: 12,
            ...(lyrian
                ? {
                    mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
                    subStats: { fitness: 3, cunning: 2, reason: 2, awareness: 1, presence: 1 }
                }
                : { stats: { str: 8, dex: 14, con: 14, int: 18, wis: 12, cha: 10 } }),
            createdAt: now,
            updatedAt: now
        } as any);
    }

    beforeEach(async () => {
        ctx = { sessionId: `p7-4-${randomUUID()}` };
        closeDb();
        getDb(':memory:');
        clearCombatState();
        charRepo = new CharacterRepository(getDb());
        concentrationRepo = new ConcentrationRepository(getDb());
        auraRepo = new AuraRepository(getDb());
        // The concentration/aura tables carry FKs to characters(id), so the
        // Lyrian combatant needs a character row before concentration or
        // Domain effects persist.
        createCharacter('hero', true);
        eid = await createEncounter();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // TOOL SURFACE
    // ═══════════════════════════════════════════════════════════════════════

    describe('tool surface', () => {
        it('declares use_ability at the tool level with aliases', () => {
            expect(CombatActionTool.actionSchemas.use_ability).toBeDefined();
            expect(CombatActionTool.actionSchemas.use_ability.aliases).toContain('cast_ability');
            expect(CombatActionTool.description).toContain('use_ability');
            expect(CombatActionTool.description).toContain('cast_spell');
        });

        it('routes the cast_ability alias through the router', async () => {
            const res = await act('cast_ability', {
                actorId: 'hero', abilityName: 'Fireball', targetIds: ['goblin']
            });
            expect(res.success).toBe(true);
            expect(res.ability).toBe('Fireball');
            expect(res._fuzzyMatch).toBeDefined();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // combat_action:use_ability — costs, attacks, cooldowns
    // ═══════════════════════════════════════════════════════════════════════

    describe('use_ability — AP/Mana deduction, attack, cooldowns', () => {
        it('Fireball: deducts AP, resolves the Lyrian attack, records the family cooldown', async () => {
            const apBefore = participant('hero').ap ?? 0;
            expect(apBefore).toBe(4); // pc tier max

            const res = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(res.success).toBe(true);
            expect(res.ability).toBe('Fireball');
            expect(res.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(apBefore - 2);

            // Attack-based (P6.5 resolver): Light Attack, fire damage, scatter.
            expect(res.attacks).toHaveLength(1);
            expect(res.attacks[0].targetId).toBe('goblin');
            expect(res.attacks[0].damageFormula).toBe('2d4 + Power');
            expect(res.attacks[0].hit).toBeTypeOf('boolean');
            if (res.attacks[0].hit) {
                expect(participant('goblin').hp).toBe(res.attacks[0].hpAfter);
                expect(participant('goblin').hp).toBeLessThan(7);
            }
            expect(res.targeting.mode).toBe('scatter');
            expect(res.targeting.notes.join(' ')).toContain('scatter');

            // Once-per-round cooldown recorded on the participant (family key).
            expect(participant('hero').usedAbilitiesThisRound).toContain('fireball');
        });

        it('once per round: a second Fireball AND its Fireball II upgrade are rejected', async () => {
            await useAbility('Fireball', { targetIds: ['goblin'] });

            const second = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(second.error).toBe(true);
            expect(second.message).toContain('once per round');

            // "Upgraded abilities count as the same ability" — same family key.
            const upgrade = await useAbility('Fireball II', { targetIds: ['goblin'] });
            expect(upgrade.error).toBe(true);
            expect(upgrade.message).toContain('fireball');
        });

        it('invalid use deducts nothing (all-or-nothing)', async () => {
            await useAbility('Fireball', { targetIds: ['goblin'] });
            const apAfterFirst = participant('hero').ap;

            const second = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(second.error).toBe(true);
            expect(participant('hero').ap).toBe(apAfterFirst);
        });

        // ═══════════════════════════════════════════════════════════════════
        // Audit cycle 20261223-2250 (behavioral) — A2/A3 sibling-seam pins
        // (the ability-side twin of the combat-action attack seam).
        // ═══════════════════════════════════════════════════════════════════

        it('A2: downing a concentrating target breaks its Concentration (P7.4, no check_auto)', async () => {
            // Grunts skip the Downed state (instant death) — the downed
            // target must be a non-grunt; evasion 0 guarantees the hit.
            createCharacter('boss', true, 40);
            concentrationRepo.create({ characterId: 'boss', activeSpell: 'Darkness', spellLevel: 0, startedAt: 1 });
            participant('boss').hp = 1;
            participant('boss').evasion = 0;

            const res = await useAbility('Fireball', { targetIds: ['boss'], skipReactionWindow: true });
            expect(res.success).toBe(true);
            expect(participant('boss').isDowned).toBe(true);
            // "When a character gets Downed, they lose Concentration." —
            // the attack seam breaks it without concentration_manage check_auto.
            expect(concentrationRepo.isConcentrating('boss')).toBe(false);
        });

        it('A3: a Prone caster pays +1 AP for an ability without the Prone keyword', async () => {
            participant('hero').lyrianConditions = [{ id: 'prone', value: 0 }];
            const res = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(res.success).toBe(true);
            // Table cost 2 AP + the Prone surcharge; the warning names the rule.
            expect(res.apSpent).toBe(3);
            expect(res.warnings.join(' ')).toContain('Prone');
        });

        it('Harvest Moon: deducts Mana, rolls Potency vs 2d10+Toughness saves, registers Concentration + Upkeep', async () => {
            const manaBefore = participant('hero').mana ?? 0;
            expect(manaBefore).toBe(11); // 6 + Power 5

            const res = await useAbility('Harvest Moon', { targetIds: ['goblin', 'boss'] });
            expect(res.success).toBe(true);
            expect(res.apSpent).toBe(2);
            expect(res.manaSpent).toBe(3);
            expect(participant('hero').mana).toBe(manaBefore - 3);

            // Potency = 11 + Focus (4) = 15. Save = 2d10 + Toughness.
            expect(res.potency).toBe(15);
            expect(res.saves).toHaveLength(2);
            const byTarget = new Map((res.saves as any[]).map((s: any) => [s.targetId, s]));
            const goblinSave = byTarget.get('goblin')!;
            const bossSave = byTarget.get('boss')!;
            expect(goblinSave.targetBonus).toBe(2); // grunt toughness
            expect(bossSave.targetBonus).toBe(5);  // boss toughness
            for (const save of [goblinSave, bossSave]) {
                expect(save.potency).toBe(15);
                expect(save.dice).toHaveLength(2);
                expect(save.diceTotal).toBe(save.dice[0] + save.dice[1]);
                expect(save.saveTotal).toBe(save.diceTotal + save.targetBonus);
                expect(save.margin).toBe(save.saveTotal - 15);
                expect(save.succeeded).toBe(save.margin >= 0);
                expect(save.effect).toBe(save.succeeded ? 'none' : 'full');
            }

            // Concentration keyword → the single Concentration slot.
            expect(res.persistentEffects.concentration.ability).toBe('Harvest Moon');
            expect(concentrationRepo.findByCharacterId('hero')?.activeSpell).toBe('Harvest Moon');

            // Upkeep keyword → activeUpkeeps with the parsed cost text ("spend 1 mana").
            const upkeep = participant('hero').activeUpkeeps
                .find(u => u.name === 'Harvest Moon');
            expect(upkeep).toBeDefined();
            expect(upkeep!.manaCost).toBe(1);
        });

        it('Secret Art + Miracle encounter caps', async () => {
            const sa = await useAbility('Secret Art: Revitalize', { targetIds: ['goblin'] });
            expect(sa.success).toBe(true);
            expect(sa.apSpent).toBe(2);
            expect(sa.manaSpent).toBe(2);
            expect(participant('hero').usedSecretArtThisEncounter).toBe(true);

            // Second Secret Art this encounter: family cooldown + the shared
            // Secret Art/Esoteric Art encounter pool are both spent.
            const sa2 = await useAbility('Secret Art: Revitalize', { targetIds: ['goblin'] });
            expect(sa2.error).toBe(true);
            expect(sa2.message).toContain('Secret Art');
            expect(sa2.message).toContain('once per round');

            const miracle = await useAbility('Break Piggy Bank');
            expect(miracle.success).toBe(true);
            expect(miracle.apSpent).toBe(0);
            expect(participant('hero').usedMiracleThisEncounter).toBe(true);

            const miracle2 = await useAbility('Break Piggy Bank');
            expect(miracle2.error).toBe(true);
            expect(miracle2.message).toContain('Miracle');
        });

        it('Half Rapid: two distinct abilities each hit the same creature; reusing one is blocked (AUDIT #5)', async () => {
            registerCustomAbility({
                name: 'Test Half Rapid Surge',
                apCost: 1,
                keywords: ['half-rapid'],
                flags: { isHalfRapid: true },
            });

            const first = await useAbility('Offbeat Recovery', { targetIds: ['goblin'] });
            expect(first.success).toBe(true);
            expect(participant('hero').usedHalfRapidTargets).toEqual({ 'offbeat-recovery': ['goblin'] });

            // A DIFFERENT Half Rapid ability hits the same creature — its
            // own pool, so the earlier hit does not block it.
            const second = await useAbility('Test Half Rapid Surge', { targetIds: ['goblin'] });
            expect(second.success).toBe(true);
            expect(participant('hero').usedHalfRapidTargets).toEqual({
                'offbeat-recovery': ['goblin'],
                'test-half-rapid-surge': ['goblin'],
            });

            // Reusing Offbeat Recovery on that creature is blocked by its
            // own record entry (HALF_RAPID_TARGET_USED).
            const reuse = await useAbility('Offbeat Recovery', { targetIds: ['goblin'] });
            expect(reuse.error).toBe(true);
            expect(reuse.message).toContain('Half Rapid');
            expect(reuse.message).toContain('once on each creature every round');
        });

        it('registers Stance / Song (+Upkeep) / Transformation slots with exclusivity replacement', async () => {
            // Stance — "Only 1 Stance ability can be active at the same time."
            const stance = await useAbility('Boundless Wind Stance'); // 0 AP + 1 Mana
            expect(stance.success).toBe(true);
            expect(participant('hero').activeStance).toBe('Boundless Wind Stance');

            const stance2 = await useAbility('Heavenly Lightning Stance'); // 0 AP + 1 Mana
            expect(stance2.success).toBe(true);
            expect(participant('hero').activeStance).toBe('Heavenly Lightning Stance');

            // Song — "A character can only have 1 Song active at the same time."
            const song = await useAbility('Inspiring Song'); // 2 AP, song + upkeep
            expect(song.success).toBe(true);
            expect(participant('hero').activeSong).toBe('Inspiring Song');
            const songUpkeep = participant('hero').activeUpkeeps
                .find(u => u.name === 'Inspiring Song');
            expect(songUpkeep).toBeDefined();
            expect(songUpkeep!.apCost).toBe(1); // "Upkeep: ... spend 1 AP"

            const song2 = await useAbility('One Beat, One Heart'); // 2 AP, song
            expect(song2.success).toBe(true);
            expect(participant('hero').activeSong).toBe('One Beat, One Heart');
            expect(song2.registeredEffects.join(' ')).toContain('replaces Inspiring Song');

            // Transformation — "You can only have one transformation effect active."
            const form = await useAbility('Cat Form'); // 1 RP
            expect(form.success).toBe(true);
            expect(form.rpSpent).toBe(1);
            expect(participant('hero').activeTransformation).toBe('Cat Form');
        });

        it('Domain: max 1 per location — a new Domain replaces the previous one', async () => {
            const domain = await useAbility('Molten Domain'); // 1 AP, domain
            expect(domain.success).toBe(true);
            let domains = auraRepo.findAll().filter(a => a.effectKind === 'domain');
            expect(domains).toHaveLength(1);
            expect(domains[0].spellName).toBe('Molten Domain');
            expect(domains[0].ownerId).toBe('hero');
            expect(domains[0].location).toBe('5,5'); // caster position key

            const domain2 = await useAbility('Blue Tide'); // 1 AP, domain
            expect(domain2.success).toBe(true);
            domains = auraRepo.findAll().filter(a => a.effectKind === 'domain');
            expect(domains).toHaveLength(1);
            expect(domains[0].spellName).toBe('Blue Tide');
            expect(domain2.registeredEffects.join(' ')).toContain('replaces Molten Domain');
        });

        it('Concentration: max 1 slot — Darkness replaces Fly for free', async () => {
            const fly = await useAbility('Fly'); // 1 AP + 2 Mana, concentration
            expect(fly.success).toBe(true);
            expect(concentrationRepo.findByCharacterId('hero')?.activeSpell).toBe('Fly');
            expect(fly.registeredEffects.join(' ')).toContain('Concentration: Fly');

            const darkness = await useAbility('Darkness'); // 2 AP + 3 Mana, concentration
            expect(darkness.success).toBe(true);
            // The single Concentration slot — the previous effect is replaced.
            expect(concentrationRepo.findByCharacterId('hero')?.activeSpell).toBe('Darkness');
            expect(darkness.registeredEffects.join(' ')).toContain('Concentration: Darkness');
        });

        it('cast_spell is the alias on a Lyrian encounter (spellName = ability query)', async () => {
            const apBefore = participant('hero').ap;
            const res = await act('cast_spell', {
                actorId: 'hero', spellName: 'Fireball', targetIds: ['goblin']
            });
            expect(res.success).toBe(true);
            expect(res.ability).toBe('Fireball');
            expect(res.apSpent).toBe(2);
            expect(participant('hero').ap).toBe(apBefore - 2);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // Legacy encounters keep the 5e behaviour (kept at P12.4)
    // ═══════════════════════════════════════════════════════════════════════

    describe('legacy encounters (P12.4 fallback)', () => {
        let legacyEid: string;

        beforeEach(async () => {
            legacyEid = eid;
            eid = await createEncounter(false);
        });

        it('use_ability requires a Lyrian encounter', async () => {
            const res = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(res.error).toBe(true);
            expect(res.message).toContain('legacy 5e ruleset');
        });

        it('cast_spell keeps the 5e spell path on a legacy encounter', async () => {
            // The 'hero' character row exists (outer beforeEach, Lyrian) —
            // give it the 5e spellcasting data the legacy path validates.
            charRepo.update('hero', {
                stats: { str: 8, dex: 14, con: 14, int: 18, wis: 12, cha: 10 },
                characterClass: 'wizard',
                knownSpells: ['Fireball'],
                preparedSpells: ['Fireball'],
                spellSlots: {
                    level1: { current: 2, max: 2 },
                    level2: { current: 1, max: 1 },
                    level3: { current: 1, max: 1 }
                }
            });
            const res = await act('cast_spell', {
                actorId: 'hero', spellName: 'Fireball', targetId: 'goblin'
            });
            expect(res.success, JSON.stringify(res).slice(0, 800)).toBe(true);
            expect(res.actionType).toBe('cast_spell');
            expect(res.lyrianAction).toBeUndefined();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // concentration_manage — Lyrian rules
    // ═══════════════════════════════════════════════════════════════════════

    describe('concentration_manage (Lyrian)', () => {
        const concCtx: Ctx = { sessionId: 'p7-4-conc' };
        const run = (args: Record<string, unknown>) =>
            handleConcentrationManage(args, concCtx).then(r => JSON.parse(r.content[0].text));

        it('check_save: Lyrian damage does NOT force a CON save', async () => {
            createCharacter('lyric', true);
            concentrationRepo.create({
                characterId: 'lyric', activeSpell: 'Fly', spellLevel: 0, startedAt: 1
            });

            const parsed = await run({ action: 'check_save', characterId: 'lyric', damageAmount: 10 });
            expect(parsed.lyrian).toBe(true);
            expect(parsed.spell).toBe('Fly');
            expect(parsed.maintained).toBe(true);
            expect(parsed.broken).toBe(false);
            expect(parsed.saveRoll).toBeUndefined();
            expect(parsed.constitutionSave).toBeNull();
            expect(parsed.message).toContain('does not force a Concentration save');
            // Concentration survives the damage.
            expect(concentrationRepo.isConcentrating('lyric')).toBe(true);
        });

        it('check_save: legacy characters keep the 5e CON save (DC = max(10, damage/2))', async () => {
            createCharacter('legacy', false);
            concentrationRepo.create({
                characterId: 'legacy', activeSpell: 'Bless', spellLevel: 1, startedAt: 1
            });

            const parsed = await run({ action: 'check_save', characterId: 'legacy', damageAmount: 10 });
            expect(parsed.lyrian).toBe(false);
            expect(parsed.spell).toBe('Bless');
            expect(parsed.saveDC).toBe(10);
            expect(typeof parsed.saveRoll).toBe('number');
        });

        it('break: the Lyrian drop is free (0 AP)', async () => {
            createCharacter('lyric2', true);
            concentrationRepo.create({
                characterId: 'lyric2', activeSpell: 'Fly', spellLevel: 0, startedAt: 1
            });

            const parsed = await run({ action: 'break', characterId: 'lyric2', reason: 'voluntary' });
            expect(parsed.spell).toBe('Fly');
            expect(parsed.lyrian).toBe(true);
            expect(parsed.apCost).toBe(0);
            expect(parsed.message).toContain('dropped for 0 AP');
            expect(concentrationRepo.isConcentrating('lyric2')).toBe(false);
        });

        it('check_auto: "When a character gets Downed, they lose Concentration"', async () => {
            createCharacter('lyric3', true);
            concentrationRepo.create({
                characterId: 'lyric3', activeSpell: 'Darkness', spellLevel: 0, startedAt: 1
            });
            charRepo.update('lyric3', { hp: 0 });

            const parsed = await run({ action: 'check_auto', characterId: 'lyric3' });
            expect(parsed.broken).toBe(true);
            expect(parsed.spell).toBe('Darkness');
            expect(parsed.reason).toBe('downed');
            expect(concentrationRepo.isConcentrating('lyric3')).toBe(false);
        });

        it('get: reports the single-slot Lyrian state (0 AP drop)', async () => {
            createCharacter('lyric4', true);
            concentrationRepo.create({
                characterId: 'lyric4', activeSpell: 'Fly', spellLevel: 0, startedAt: 1
            });

            const parsed = await run({ action: 'get', characterId: 'lyric4' });
            expect(parsed.concentrating).toBe(true);
            expect(parsed.lyrian).toBe(true);
            expect(parsed.dropCostAp).toBe(0);
        });

        it('swap: use_ability replaces the Concentration effect (max 1 per character)', async () => {
            // 'hero' character row exists (outer beforeEach — Lyrian).
            await useAbility('Fly', { targetIds: ['goblin'] });
            expect(concentrationRepo.findByCharacterId('hero')?.activeSpell).toBe('Fly');

            const parsed = await run({ action: 'get', characterId: 'hero' });
            expect(parsed.concentrating).toBe(true);
            expect(parsed.spell).toBe('Fly');

            await useAbility('Darkness', { targetIds: ['goblin'] });
            const after = await run({ action: 'get', characterId: 'hero' });
            expect(after.spell).toBe('Darkness'); // replaced — the 0 AP swap
            // Still exactly one Concentration effect.
            expect(concentrationRepo.findAll().filter(c => c.characterId === 'hero')).toHaveLength(1);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // aura_manage — Domain & Song exclusivity
    // ═══════════════════════════════════════════════════════════════════════

    describe('aura_manage (Lyrian Domain/Song exclusivity)', () => {
        const auraCtx: Ctx = { sessionId: 'p7-4-aura' };
        const run = (args: Record<string, unknown>) =>
            handleAuraManage(args, auraCtx).then(r => parseAura(r));

        const createDomain = (ownerId: string, spellName: string, location?: string) =>
            run({
                action: 'create', ownerId, spellName, spellLevel: 0, radius: 5,
                effects: [], currentRound: 1, kind: 'domain', location
            });

        beforeEach(() => {
            // 'hero' character row exists (outer beforeEach); goblin needs one
            // for the auras/concentration FKs.
            createCharacter('goblin', true);
        });

        it('Domain: a new Domain at the same location replaces the previous one', async () => {
            const first = await createDomain('hero', 'Molten Domain', 'fort-caen');
            expect(first.success).toBe(true);
            expect(first.effectKind).toBe('domain');
            expect(first.replacedDomains).toEqual([]);

            const second = await createDomain('goblin', 'Blue Tide', 'fort-caen');
            expect(second.success).toBe(true);
            expect(second.replacedDomains).toHaveLength(1);
            expect(second.replacedDomains[0].spellName).toBe('Molten Domain');
            expect(second.message).toContain('Only one domain area may be active at a location');

            const list = await run({ action: 'list' });
            const domains = list.auras.filter((a: any) => a.effectKind === 'domain');
            expect(domains).toHaveLength(1);
            expect(domains[0].spellName).toBe('Blue Tide');
        });

        it('Domain: different locations do not contest', async () => {
            await createDomain('hero', 'Molten Domain', 'fort-caen');
            const other = await createDomain('goblin', 'Blue Tide', 'the-keep');
            expect(other.replacedDomains).toEqual([]);
            const list = await run({ action: 'list' });
            expect(list.auras.filter((a: any) => a.effectKind === 'domain')).toHaveLength(2);
        });

        it('Domain: the default location is the owner id', async () => {
            await createDomain('hero', 'Molten Domain');
            const same = await createDomain('hero', 'Blue Tide');
            expect(same.replacedDomains).toHaveLength(1);
            expect(same.replacedDomains[0].spellName).toBe('Molten Domain');
        });

        it('Song: max 1 per character — a new Song replaces the owner\'s previous Song', async () => {
            const first = await run({
                action: 'create', ownerId: 'hero', spellName: 'Inspiring Song',
                spellLevel: 0, radius: 30, effects: [], currentRound: 1, kind: 'song'
            });
            expect(first.success).toBe(true);
            expect(first.replacedSongs).toEqual([]);

            const second = await run({
                action: 'create', ownerId: 'hero', spellName: 'One Beat, One Heart',
                spellLevel: 0, radius: 30, effects: [], currentRound: 1, kind: 'song'
            });
            expect(second.replacedSongs).toHaveLength(1);
            expect(second.replacedSongs[0].spellName).toBe('Inspiring Song');
            expect(second.message).toContain('1 Song active at the same time');

            // Another character's Song is unaffected.
            const goblinSong = await run({
                action: 'create', ownerId: 'goblin', spellName: 'Dirge of Despair',
                spellLevel: 0, radius: 30, effects: [], currentRound: 1, kind: 'song'
            });
            expect(goblinSong.replacedSongs).toEqual([]);

            const list = await run({ action: 'list' });
            const songs = list.auras.filter((a: any) => a.effectKind === 'song');
            expect(songs).toHaveLength(2);
        });

        it('plain auras keep the legacy behaviour (no exclusivity)', async () => {
            const first = await run({
                action: 'create', ownerId: 'hero', spellName: 'Spirit Guardians',
                spellLevel: 3, radius: 15, effects: [], currentRound: 1
            });
            expect(first.success).toBe(true);
            expect(first.effectKind).toBe('aura');

            const second = await run({
                action: 'create', ownerId: 'hero', spellName: 'Aura of Protection',
                spellLevel: 1, radius: 10, effects: [], currentRound: 1
            });
            expect(second.success).toBe(true);
            const list = await run({ action: 'list' });
            expect(list.auras.filter((a: any) => (a.effectKind ?? 'aura') === 'aura')).toHaveLength(2);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // FIX-H4 — BUG-06 attack gating & faction targeting, BUG-09 preset enemy
    // abilities, H3-09 condition modifiers in combat resolution
    // ═══════════════════════════════════════════════════════════════════════

    describe('FIX-H4 — ability targeting, preset abilities, condition wiring', () => {
        it('BUG-06: Stratagem: Lightning resolves as a buff — no phantom attack, allies INCLUDING the caster', async () => {
            const res = await useAbility('Stratagem: Lightning');
            expect(res.success).toBe(true);
            expect(res.targeting.attackBased).toBe(false);
            expect(res.attacks).toHaveLength(0);
            // Default (undeclared) targeting: allies of the actor — the hero
            // is the only non-enemy, and "including yourself" covers the cast.
            expect(res.targetIds).toEqual(['hero']);
            // H3-05: the phantom "defaulting to Light/physical" warnings are gone.
            expect(res.warnings.join(' ')).not.toContain('defaulting');
        });

        it('BUG-06: Arcane Barrier (Range: Self) resolves as a self-buff; costs still deducted', async () => {
            const rpBefore = participant('hero').rp ?? 0;
            const manaBefore = participant('hero').mana ?? 0;
            const res = await useAbility('Arcane Barrier');
            expect(res.success).toBe(true);
            expect(res.targeting.attackBased).toBe(false);
            expect(res.attacks).toHaveLength(0);
            expect(res.targetIds).toEqual(['hero']);
            expect(res.rpSpent).toBe(1);
            expect(res.manaSpent).toBe(1);
            expect(participant('hero').rp).toBe(rpBefore - 1);
            expect(participant('hero').mana).toBe(manaBefore - 1);
        });

        it('BUG-06: default attack targeting hits the enemy side only — no friendly fire', async () => {
            // The Goblin (enemy side) casts Fireball with NO declared targets:
            // the pre-fix default was "every other participant" — including
            // its own ally the Boss.
            const res = await act('use_ability', { actorId: 'goblin', abilityName: 'Fireball', skipReactionWindow: true });
            expect(res.success).toBe(true);
            expect(res.attacks.map((attack: any) => attack.targetId)).toEqual(['hero']);
        });

        it('BUG-09: preset enemy abilities resolve through use_ability (Regeneration, Die for me)', async () => {
            const apBefore = participant('goblin').ap ?? 0;
            const manaBefore = participant('goblin').mana ?? 0;
            const regen = await act('use_ability', { actorId: 'goblin', abilityName: 'Regeneration' });
            expect(regen.success).toBe(true);
            expect(regen.ability).toBe('Regeneration');
            expect(regen.apSpent).toBe(1);
            expect(regen.manaSpent).toBe(1);
            expect(participant('goblin').ap).toBe(apBefore - 1);
            expect(participant('goblin').mana).toBe(manaBefore - 1);

            const die = await act('use_ability', { actorId: 'hero', abilityName: 'Die for me' });
            expect(die.success).toBe(true);
            expect(die.rpSpent).toBe(0); // printed cost "0 RP"
        });

        it('BUG-09: Isolated Strike — preset attack ability resolves Sure Hit through P6.5', async () => {
            const res = await act('use_ability', {
                actorId: 'goblin', abilityName: 'Isolated Strike', targetIds: ['hero'], skipReactionWindow: true,
            });
            expect(res.success).toBe(true);
            expect(res.attacks).toHaveLength(1);
            expect(res.attacks[0].targetId).toBe('hero');
            expect(res.attacks[0].hit).toBe(true); // Sure Hit — no accuracy roll
            expect(res.attacks[0].hpLost).toBeGreaterThan(0);
        });

        it('H3-09: Stagger + Expose on the target modify the attack (auto-hit, guaranteed crit)', async () => {
            engine().lyrianApplyCondition('goblin', { id: 'stagger', value: 10 });
            engine().lyrianApplyCondition('goblin', { id: 'expose', value: 19 });
            const res = await useAbility('Fireball', { targetIds: ['goblin'] });
            expect(res.success).toBe(true);
            expect(res.attacks[0].hit).toBe(true);      // Stagger 10: evasion floored at 0
            expect(res.attacks[0].critical).toBe(true); // Expose 19: threshold 1 — any roll crits
        });
    });
});