/**
 * Tests for unified Lyrian keyword registry, ability damage/effect hints &
 * Divine's Chosen override, skill condition notes & bonus reuse, combat
 * weapon/armor material mod hydration, Expose crit consumption, and the
 * progressive combat RP / Guard reaction gate.
 */
import { randomUUID } from 'crypto';
import {
    describeAbilityKeywords,
    getAllLyrianKeywords,
    getOrphanAbilityKeywords,
    resolveLyrianKeyword,
} from '../../src/engine/lyrian/keywords.js';
import {
    extractAbilityDamageType,
    extractAbilityEffectHints,
    resolveDivineDamageType,
} from '../../src/engine/magic/ability-resolver.js';
import { computeSkillCheckBonus, resolveSkillCheck } from '../../src/engine/lyrian/skill-check.js';
import { handleCombatAction } from '../../src/server/consolidated/combat-action.js';
import { handleCreateEncounter, clearCombatState } from '../../src/server/handlers/combat-handlers.js';
import { getCombatManager } from '../../src/server/state/combat-manager.js';
import { getDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { ItemRepository } from '../../src/storage/repos/item.repo.js';
import { InventoryRepository } from '../../src/storage/repos/inventory.repo.js';
import { getLyrianCatalog } from '../../src/content/lyrian-catalog.js';
import { resolveLyrianFall } from '../../src/engine/combat/lyrian-movement.js';
import type { CombatEngine, CombatParticipant } from '../../src/engine/combat/engine.js';
import { FIXED_TIMESTAMP } from '../fixtures.js';

process.env.NODE_ENV = 'test';

type Ctx = { sessionId: string };

function parseResult(result: { content: Array<{ type: string; text: string }> }): any {
    const text = result.content[0].text;
    const match = text.match(/<!-- COMBAT_ACTION_JSON\n([\s\S]*?)\nCOMBAT_ACTION_JSON -->/);
    if (match) return JSON.parse(match[1]);
    return JSON.parse(text);
}

describe('Lyrian Keywords, Abilities, Skills & Progressive Combat', () => {
    describe('Unified Keyword Registry', () => {
        it('resolves all official catalog keywords AND every orphan ability keyword tag with zero unknowns', () => {
            const orphans = getOrphanAbilityKeywords();
            expect(orphans.length).toBeGreaterThanOrEqual(35);
            expect(orphans).toContain('healing');
            expect(orphans).toContain('encounter-start');

            const resolvedOrphans = describeAbilityKeywords(orphans);
            expect(resolvedOrphans.every((k) => k.category !== 'unknown')).toBe(true);
            expect(resolvedOrphans.every((k) => k.description.length > 10)).toBe(true);
            expect(resolveLyrianKeyword('healing')?.isSupplement).toBe(true);
            expect(resolveLyrianKeyword('sure-hit')?.isSupplement).toBe(false);
            expect(getAllLyrianKeywords().length).toBeGreaterThanOrEqual(92 + orphans.length);
        });
    });

    describe('Ability damage detection, Divine\'s Chosen & effect hints', () => {
        it('prefers explicit "X damage" phrases and maps ice -> frost', () => {
            const res = extractAbilityDamageType(
                'You step across a water puddle and strike for 10 ice damage.',
            );
            expect(res.damageType).toBe('frost');
            expect(res.divineOverrideApplied).toBe(false);
        });

        it('overrides damage type for Divine-keyword abilities using Divine\'s Chosen', () => {
            expect(resolveDivineDamageType('Kari')).toBe('holy');
            expect(resolveDivineDamageType('Ayuzi Kirara')).toBe('fire');
            expect(resolveDivineDamageType('Makai')).toBe('water');

            const catalog = getLyrianCatalog();
            const divineAb = catalog.trueAbilities.find((a) => (a.keywords ?? []).includes('divine'));
            expect(divineAb).toBeDefined();
            const overridden = extractAbilityDamageType(divineAb!, { divineChosen: 'Ayuzi Kirara' });
            expect(overridden.damageType).toBe('fire');
            expect(overridden.divineOverrideApplied).toBe(true);
        });

        it('extracts healing, temp HP, mentioned conditions, and breaksHiding flag', () => {
            const fakeHeal: any = {
                slug: 'test-heal',
                name: 'Test Heal',
                description: 'The ally heals 12 HP and gains 5 temporary HP, removing Burning.',
                keywords: ['healing', 'aid'],
                flags: {},
            };
            const hints = extractAbilityEffectHints(fakeHeal);
            expect(hints.healingFormula).toBe('12');
            expect(hints.tempHpFormula).toBe('5');
            expect(hints.mentionedConditions).toContain('burning');
            expect(hints.breaksHiding).toBe(true);

            const fakeStealth: any = { ...fakeHeal, keywords: ['stealth'] };
            expect(extractAbilityEffectHints(fakeStealth).breaksHiding).toBe(false);
        });
    });

    describe('Skill check bonus helper & canon condition notes', () => {
        it('computeSkillCheckBonus applies starvation and highest matching expertise only', () => {
            const res = computeSkillCheckBonus({
                skill: 'stealth',
                skillPoints: 5,
                subStats: { cunning: 4 },
                starvationLevel: 1,
                expertises: [
                    { skill: 'stealth', topic: 'Shadows', points: 2 },
                    { skill: 'stealth', topic: 'Crowds', points: 1 },
                ],
            });
            expect(res.subStatBonus).toBe(3);
            expect(res.appliedExpertise?.topic).toBe('Shadows');
            expect(res.appliedExpertise?.bonus).toBe(4);
            expect(res.totalBonus).toBe(12); // 3 + 5 + 4
        });

        it('surfaces canon conditionNotes without inventing sub-stat penalties', () => {
            const check = resolveSkillCheck({
                skill: 'perception',
                skillPoints: 4,
                subStats: { awareness: 3 },
                dc: 10,
                conditionIds: ['blinded', 'sickened'],
                rollD20: () => 10,
            });
            expect(check.total).toBe(17); // Sickened does NOT penalize Awareness!
            expect(check.conditionNotes?.some((n) => n.includes('Blinded'))).toBe(true);
            expect(check.conditionNotes?.some((n) => n.includes('Sickened'))).toBe(true);
        });
    });

    describe('Progressive RP / Guard Reaction Gate, Hiding break, Expose crit & Equipment mods', () => {
        let ctx: Ctx;
        let eid: string;

        function engine(): CombatEngine {
            return getCombatManager().get(`${ctx.sessionId}:${eid}`)!;
        }

        function participant(id: string): CombatParticipant {
            return engine().getState()!.participants.find((p) => p.id === id)!;
        }

        async function setupEncounter() {
            getDb(':memory:');
            getDb().exec('DELETE FROM encounters; DELETE FROM inventory_items; DELETE FROM items; DELETE FROM characters;');
            clearCombatState();
            ctx = { sessionId: `prog-combat-${randomUUID()}` };
            const created = await handleCreateEncounter({
                seed: 'prog-combat-seed',
                participants: [
                    {
                        id: 'hero',
                        name: 'Hero',
                        initiative: 10,
                        hp: 40,
                        maxHp: 40,
                        isEnemy: false,
                        mainStats: { power: 5, focus: 5, agility: 3, toughness: 3 },
                        unitTier: 'pc',
                        position: { x: 0, y: 0 },
                    },
                    {
                        id: 'goblin',
                        name: 'Goblin',
                        initiative: 5,
                        hp: 30,
                        maxHp: 30,
                        isEnemy: true,
                        mainStats: { power: 4, focus: 8, agility: 2, toughness: 2 },
                        unitTier: 'grunt',
                        position: { x: 1, y: 0 },
                    },
                ],
            }, ctx);
            const match = created.content[0].text.match(/encounter-[\w-]+/);
            if (!match) throw new Error('encounter id not found in create response');
            eid = match[0];
            // Ensure hero has RP and goblin has AP for attacks
            participant('hero').rp = 3;
            participant('hero').maxRp = 3;
            participant('hero').evasion = 10;
            participant('hero').dodgeEvasion = 23;
            participant('hero').guard = 2;
            participant('hero').blockGuard = 10;
            participant('goblin').ap = 6;
            participant('goblin').maxAp = 6;
        }

        it('pauses on a PC hit for the defender RP / Guard reaction and resolves via block / dodge / none', async () => {
            await setupEncounter();
            // 1. Goblin swings a Heavy Attack at Hero (PC with 3 RP, no pre-declared defense)
            const pause = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
            }, ctx));
            expect(pause.pendingReaction).toBe(true);
            expect(pause.pendingAttackId).toBeTruthy();
            expect(pause.reactionOptions).toHaveLength(3);
            expect(pause.rawDamageTotal).toBeGreaterThan(0);
            // Target HP MUST NOT be deducted yet!
            expect(participant('hero').hp).toBe(40);
            expect(participant('hero').rp).toBe(3);
            expect(engine().getState()!.pendingAttacks).toHaveLength(1);

            // 2. Hero chooses BLOCK -> spends 1 RP, resolves exact frozen attack with Block Guard, clears pending!
            const blocked = parseResult(await handleCombatAction({
                action: 'block',
                encounterId: eid,
                actorId: 'hero',
                pendingAttackId: pause.pendingAttackId,
            }, ctx));
            expect(blocked.success).toBe(true);
            expect(blocked.reaction).toBe('block');
            expect(blocked.reactionSource).toBe('pending_reaction');
            expect(participant('hero').rp).toBe(2);
            expect(engine().getState()!.pendingAttacks).toHaveLength(0);

            // 3. Second attack: Hero chooses "none" (explicitly declines to spend RP)
            participant('goblin').ap = 6;
            const pause2 = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
            }, ctx));
            if (pause2.pendingReaction) {
                const rpBefore = participant('hero').rp;
                const noneRes = parseResult(await handleCombatAction({
                    action: 'light_attack',
                    encounterId: eid,
                    actorId: 'goblin',
                    targetId: 'hero',
                    pendingAttackId: pause2.pendingAttackId,
                    defenderReaction: 'none',
                }, ctx));
                expect(noneRes.reaction).toBe('none');
                expect(participant('hero').rp).toBe(rpBefore);
                expect(engine().getState()!.pendingAttacks).toHaveLength(0);
            }
        });

        it('applies skipReactionWindow: true immediately and hydrates weapon/armor material mods', async () => {
            await setupEncounter();
            const db = getDb();
            const charRepo = new CharacterRepository(db);
            const itemRepo = new ItemRepository(db);
            const invRepo = new InventoryRepository(db);

            charRepo.create({
                id: 'hero',
                name: 'Hero',
                hp: 40,
                maxHp: 40,
                mainStats: { power: 5, focus: 5, agility: 3, toughness: 3 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            charRepo.create({
                id: 'goblin',
                name: 'Goblin',
                hp: 30,
                maxHp: 30,
                mainStats: { power: 4, focus: 8, agility: 2, toughness: 2 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);

            // Equip Hero with a Luxaeterna weapon (+1/+1 and → holy)
            itemRepo.create({
                id: 'test-mod-sword',
                name: 'Sword (Luxaeterna)',
                type: 'weapon',
                value: 2050,
                weight: 1,
                properties: {
                    mod: {
                        id: 'luxaeterna',
                        name: 'Luxaeterna',
                        bonus: '+1/+1',
                        damageType: 'Holy',
                        effect: 'Changes physical damage type into Holy.',
                    },
                },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            });
            invRepo.setEntry('hero', 'test-mod-sword', { quantity: 1, equipped: true, slot: 'main_hand', storageZone: 'combat' });

            // Equip Goblin with Holy DR 5 armor
            itemRepo.create({
                id: 'test-dr-armor',
                name: 'Armor (Luxaeterna)',
                type: 'armor',
                value: 2550,
                weight: 2,
                properties: {
                    mod: {
                        id: 'luxaeterna',
                        name: 'Luxaeterna',
                        element: 'Holy',
                        dr: 5,
                        effect: 'Grants 5 DR vs Holy.',
                    },
                },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            });
            invRepo.setEntry('goblin', 'test-dr-armor', { quantity: 1, equipped: true, slot: 'armor', storageZone: 'combat' });

            participant('hero').ap = 6;
            const atk = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                skipReactionWindow: true,
            }, ctx));
            expect(atk.success).toBe(true);
            expect(atk.damageType).toBe('holy');
            expect(atk.weaponMod).toContain('Luxaeterna');
            expect(atk.rawText).toContain('Armor DR:');
        });

        it('consumes Expose condition automatically on a critical hit', async () => {
            await setupEncounter();
            // Expose value 20 reduces crit threshold to 1 -> guaranteed critical hit on any hit!
            participant('goblin').lyrianConditions = [{ id: 'expose', value: 20 } as any];
            participant('hero').ap = 6;
            const atk = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                skipReactionWindow: true,
            }, ctx));
            expect(atk.hit).toBe(true);
            expect(atk.critical).toBe(true);
            expect(atk.exposeRemoved).toBe(true);
            expect((participant('goblin').lyrianConditions ?? []).some((c) => c.id === 'expose')).toBe(false);
        });

        it('breaks Hiding on non-Stealth use_ability and surfaces keywordRules + effectHints', async () => {
            await setupEncounter();
            participant('hero').ap = 6;
            participant('hero').mana = 10;
            participant('hero').isHiding = true;

            const catalog = getLyrianCatalog();
            const healAb = catalog.trueAbilities.find(
                (a) => (a.keywords ?? []).includes('healing') && !(a.keywords ?? []).includes('stealth') && typeof a.apCost === 'number' && a.apCost <= 4,
            );
            expect(healAb).toBeDefined();

            const res = parseResult(await handleCombatAction({
                action: 'use_ability',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'hero',
                abilityName: healAb!.name,
                skipReactionWindow: true,
            }, ctx));
            expect(res.success).toBe(true);
            expect(res.lostHiding).toBe(true);
            expect(participant('hero').isHiding).toBe(false);
            expect(res.keywordRules.some((k: any) => k.slug === 'healing')).toBe(true);
        });

        it('matches rulebook-0.13.3: Grapple attack lock/redirect (L864), Wound -2 Evasion (L941), Eye -10 Search (L941), Ranged AoO (L676), and Preview DR parity', async () => {
            await setupEncounter();
            const db = getDb();
            const charRepo = new CharacterRepository(db);
            const itemRepo = new ItemRepository(db);
            const invRepo = new InventoryRepository(db);

            // 1a. Attack directed at grappled hero redirects to goblin (NO reaction pause!)
            participant('hero').grappledBy = 'goblin';
            participant('goblin').grapplingTargetId = 'hero';
            engine().getState()!.participants.push({
                id: 'bandit',
                name: 'Bandit',
                initiative: 3,
                hp: 20,
                maxHp: 20,
                isEnemy: true,
                ap: 6,
                maxAp: 6,
                rp: 1,
                maxRp: 1,
                evasion: 8,
                guard: 0,
                conditions: [],
                resistances: [],
                vulnerabilities: [],
                immunities: [],
                mainStats: { power: 4, focus: 8, agility: 2, toughness: 2 },
                position: { x: 2, y: 0 },
            } as any);
            const gobHpBefore = participant('goblin').hp;
            const heroHpBefore = participant('hero').hp;
            const redir = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'bandit',
                targetId: 'hero',
            }, ctx));
            expect(redir.error, JSON.stringify(redir)).toBeFalsy();
            expect(redir.pendingReaction).toBeFalsy();
            expect(redir.weaponMod).toContain('Redirected from grappled target Hero');
            expect(participant('hero').hp).toBe(heroHpBefore);
            expect(participant('goblin').hp).toBeLessThan(gobHpBefore);

            // 1b. Grappled victim cannot make attacks (RB L864)
            participant('hero').grappledBy = 'goblin';
            participant('goblin').grapplingTargetId = 'hero';
            participant('hero').ap = 6;
            const grappledAtk = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
            }, ctx));
            expect(grappledAtk.error).toBe(true);
            expect(grappledAtk.message).toMatch(/grappled/i);

            // Clear grapple for next checks
            participant('hero').grappledBy = null;
            participant('goblin').grapplingTargetId = null;

            // 2. Ranged AoO (L676): range > 5 triggers meleeOpportunityAttackers even on plain attack
            participant('hero').ap = 6;
            participant('hero').position = { x: 0, y: 0 };
            participant('goblin').position = { x: 1, y: 0 };
            const ranged = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'bandit',
                range: 30,
                skipReactionWindow: true,
            }, ctx));
            expect(ranged.meleeOpportunityAttackers).toContain('goblin');

            // 3. Eye Injury (L941): -10 on sight-based Search check
            participant('hero').injuries = ['eye'];
            participant('hero').ap = 6;
            const search = parseResult(await handleCombatAction({
                action: 'search',
                encounterId: eid,
                actorId: 'hero',
                perceptionBonus: 12,
            }, ctx));
            expect(search.perceptionBonus).toBe(2); // 12 - 10

            // 4. Wound Injury (L941): -2 Evasion + Preview DR parity with armor mod
            charRepo.create({
                id: 'hero',
                name: 'Hero',
                hp: 40,
                maxHp: 40,
                mainStats: { power: 5, focus: 5, agility: 3, toughness: 3 },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            } as any);
            itemRepo.create({
                id: 'hero-slash-dr',
                name: 'Armor (Slash DR)',
                type: 'armor',
                value: 2550,
                weight: 2,
                properties: { mod: { id: 'slash-dr', name: 'Reinforced', element: 'Slashing', dr: 5 } },
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP,
            });
            invRepo.setEntry('hero', 'hero-slash-dr', { quantity: 1, equipped: true, slot: 'armor', storageZone: 'combat' });
            participant('hero').injuries = ['wound'];
            participant('hero').evasion = 10;
            participant('hero').hp = 40;
            participant('hero').rp = 3;
            participant('goblin').ap = 6;

            const pause = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
            }, ctx));
            expect(pause.pendingReaction).toBe(true);
            const projectedNone = pause.reactionOptions.find((o: any) => o.reaction === 'none').projectedHpLoss;
            const resolved = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
                pendingAttackId: pause.pendingAttackId,
                defenderReaction: 'none',
            }, ctx));
            // Exact HP loss matches the preview shown BEFORE the player chose!
            expect(resolved.damage).toBe(projectedNone);
            expect(40 - participant('hero').hp).toBe(projectedNone);
        });

        it('executes Weapon Group Passives (Axe Wild Swing, Bludgeoning Hollow Blow, Shotgun Point Blank, Set of Missiles, Dueling, Non-lethal Unarmed)', async () => {
            await setupEncounter();
            // 1. Axe Wild Swing: guaranteed miss (evasion 99) still deals max(1, 4 - Guard) = 3 damage!
            participant('goblin').evasion = 99;
            participant('goblin').guard = 1;
            participant('goblin').hp = 30;
            participant('hero').ap = 6;
            const axeMiss = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                weaponGroup: 'axe',
                skipReactionWindow: true,
            }, ctx));
            expect(axeMiss.hit).toBe(false);
            expect(axeMiss.damage).toBe(3); // 4 - 1 Guard
            expect(participant('goblin').hp).toBe(27);

            // 2. Bludgeoning Hollow Blow: Heavy vs Block adds +4 bonus damage
            participant('goblin').evasion = 0;
            participant('goblin').guard = 0;
            participant('goblin').blockGuard = 0;
            participant('goblin').hp = 40;
            participant('hero').ap = 6;
            const bludgeon = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                weaponGroup: 'bludgeoning',
                defenderReaction: 'block',
            }, ctx));
            expect(bludgeon.weaponPassiveNotes.some((n: string) => n.includes('Hollow Blow'))).toBe(true);

            // 3. Shotgun Point Blank: no melee AoO even adjacent at range 15
            participant('hero').ap = 6;
            participant('hero').position = { x: 0, y: 0 };
            participant('goblin').position = { x: 1, y: 0 };
            const shot = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                weaponGroup: 'shotgun',
                range: 15,
                skipReactionWindow: true,
            }, ctx));
            expect(shot.meleeOpportunityAttackers).toHaveLength(0);

            // 4. Set of Missiles: preserves Hiding when attacking from stealth
            participant('hero').ap = 6;
            participant('hero').isHiding = true;
            const missiles = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                weaponGroup: 'set_of_missiles',
                skipReactionWindow: true,
            }, ctx));
            expect(participant('hero').isHiding).toBe(true);
            expect(missiles.weaponPassiveNotes.some((n: string) => n.includes('stealth preserved'))).toBe(true);

            // 5. Dueling Weapons: 3 non-Heavy attacks on same target -> freeDefenseActive = true!
            participant('hero').ap = 6;
            participant('hero').isHiding = false;
            participant('hero').freeDefenseActive = false;
            for (let i = 0; i < 3; i += 1) {
                await handleCombatAction({
                    action: 'light_attack',
                    encounterId: eid,
                    actorId: 'hero',
                    targetId: 'goblin',
                    weaponGroup: 'dueling',
                    skipReactionWindow: true,
                }, ctx);
            }
            expect(participant('hero').freeDefenseActive).toBe(true);

            // 6. Non-lethal Unarmed: dropping a Grunt to 0 HP knocks them Downed instead of slain!
            participant('goblin').hp = 1;
            participant('goblin').isDowned = false;
            participant('goblin').isDead = false;
            participant('hero').ap = 6;
            const nl = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                weaponGroup: 'unarmed',
                nonLethal: true,
                skipReactionWindow: true,
            }, ctx));
            expect(nl.weaponPassiveNotes.some((n: string) => n.includes('Non-lethal'))).toBe(true);
            expect(participant('goblin').isDowned).toBe(true);
            expect(participant('goblin').isDead).not.toBe(true);
        });

        it('supports Stealth Melee Window (L570), Boss auto-pause, FILO cancel refund (L522), non-attack Block (L632), Push resist pause (L854), and Jump/Fall helpers (L540)', async () => {
            await setupEncounter();
            // 1. Stealth Melee Window: move out of cover while Hiding (no Overwatch) -> next melee attack gets Trick Attack!
            participant('hero').isHiding = true;
            participant('hero').ap = 6;
            participant('hero').position = { x: 0, y: 0 };
            participant('goblin').position = { x: 1, y: 0 };
            await handleCombatAction({
                action: 'move',
                encounterId: eid,
                actorId: 'hero',
                targetPosition: { x: 1, y: 1 },
            }, ctx);
            expect(participant('hero').isHiding).toBe(false);
            expect(participant('hero').stealthMeleeWindow).toBe(true);

            const sneakStrike = parseResult(await handleCombatAction({
                action: 'light_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                skipReactionWindow: true,
            }, ctx));
            expect(sneakStrike.trickAttack).toBe(true);
            expect(participant('hero').stealthMeleeWindow).toBe(false);

            // 2. Boss auto-pause + FILO cancel refunds exact AP!
            participant('goblin').unitTier = 'boss';
            participant('goblin').rp = 3;
            participant('goblin').evasion = 0;
            participant('hero').ap = 4;
            const bossPause = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
            }, ctx));
            expect(bossPause.pendingReaction).toBe(true);
            expect(participant('hero').ap).toBe(2);

            const cancelled = parseResult(await handleCombatAction({
                action: 'heavy_attack',
                encounterId: eid,
                actorId: 'hero',
                targetId: 'goblin',
                pendingAttackId: bossPause.pendingAttackId,
                cancelPendingAttack: true,
            }, ctx));
            expect(cancelled.cancelled).toBe(true);
            expect(cancelled.refunded.ap).toBe(2);
            expect(participant('hero').ap).toBe(4);
            expect(engine().getState()!.pendingAttacks).toHaveLength(0);

            // 3. Non-attack Block (RB L632): 15 incoming - 10 blockGuard = 5 HP loss, 1 RP spent
            participant('hero').hp = 40;
            participant('hero').rp = 3;
            participant('hero').blockGuard = 10;
            participant('hero').freeDefenseActive = false;
            const nonAtkBlock = parseResult(await handleCombatAction({
                action: 'block',
                encounterId: eid,
                actorId: 'hero',
                incomingDamage: 15,
            }, ctx));
            expect(nonAtkBlock.damage).toBe(5);
            expect(participant('hero').hp).toBe(35);
            expect(participant('hero').rp).toBe(2);

            // 4. Push 1-RP Resist Pause (RB L854)
            participant('goblin').ap = 4;
            participant('goblin').position = { x: 0, y: 0 };
            participant('hero').position = { x: 1, y: 0 };
            const pushPause = parseResult(await handleCombatAction({
                action: 'push',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
            }, ctx));
            expect(pushPause.pendingReaction).toBe(true);
            const pushResist = parseResult(await handleCombatAction({
                action: 'push',
                encounterId: eid,
                actorId: 'goblin',
                targetId: 'hero',
                pendingAttackId: pushPause.pendingAttackId,
                resist: true,
            }, ctx));
            expect(pushResist.resisted).toBe(true);
            expect(participant('hero').rp).toBe(1);
            expect(participant('hero').position).toEqual({ x: 1, y: 0 });

            // 5. Existing canonical Falling resolver (RB L544-546)
            const jumpFall = resolveLyrianFall({ fallFt: 50, intentionalJump: true, rollDie: () => 4 });
            expect(jumpFall.effectiveFallFt).toBe(20);
            expect(jumpFall.damage.diceCount).toBe(2);
            expect(jumpFall.damage.total).toBe(8);
            expect(jumpFall.prone).toBe(false);
            expect(resolveLyrianFall({ fallFt: 30, rollDie: () => 3 }).prone).toBe(true);
        });
    });
});
