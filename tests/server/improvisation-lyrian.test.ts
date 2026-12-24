/**
 * P7.6 — improvisation_manage: Lyrian Stunting & Custom Effects.
 *
 * Canon (rulebook-0.13.3.md):
 * - "Custom Actions / Stunting" (L944+): a stunt is a skill check; the GM may
 *   "demand the usage of resources such as: RP, Mana, Secret Arts, Encounter
 *   Start, Encounter Conclusion, Injuries and other resources" (L958-960).
 * - Skill check (P5.1): "d20 + (Affiliated Sub Stat) + (Main Skill) +
 *   (Expertise)" — only the highest expertise applies.
 * - Saves (P7.3): "2d10 + Toughness" vs Potency (11 + Focus).
 * - Damage (P2.1): Lyrian hierarchical types; true damage bypasses every
 *   modifier except 'true'.
 * - Conditions (P6.8): the 31-id Lyrian catalog.
 * - Injuries (P6.8): the canonical 1d10 injury table.
 *
 * The 5e stunt path stays as the fallback (kept at P12.4: legacy 5e actors) — the
 * legacy improvisation-manage tests must keep passing untouched.
 */

import { handleImprovisationManage } from '../../src/server/consolidated/improvisation-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { WorldRepository } from '../../src/storage/repos/world.repo.js';
import { EncounterRepository } from '../../src/storage/repos/encounter.repo.js';
import { LYRIAN_INJURY_TABLE } from '../../src/engine/combat/encounter-conclusion.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

function parseResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- IMPROVISATION_MANAGE_JSON\n([\s\S]*?)\nIMPROVISATION_MANAGE_JSON -->/);
    if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
    }
    try {
        return JSON.parse(text);
    } catch {
        return { error: 'parse_failed', rawText: text };
    }
}

describe('improvisation_manage — Lyrian stunting (P7.6)', () => {
    const ACTOR_ID = 'p76-actor';
    const TARGET_ID = 'p76-target';
    const LEGACY_ID = 'p76-legacy-actor';
    const ENCOUNTER_ID = 'p76-encounter';
    const ctx = { sessionId: 'p76-lyrian' };
    const ACTOR_MAIN = { power: 4, focus: 4, agility: 4, toughness: 4 };
    const TARGET_MAIN = { power: 3, focus: 3, agility: 3, toughness: 4 };

    let worldId: string;
    let now: string;

    beforeEach(async () => {
        closeDb();
        const db = getDb(':memory:');
        now = new Date().toISOString();

        const worldRepo = new WorldRepository(db);
        worldId = randomUUID();
        worldRepo.create({
            id: worldId,
            name: 'P7.6 World',
            seed: '76767',
            width: 100,
            height: 100,
            tileData: '{}',
            createdAt: now,
            updatedAt: now
        });

        const characterRepo = new CharacterRepository(db);

        // Lyrian stunt actor: Athletics 5, Fitness 5, two Athletics expertises
        // (climbing 2 pts = +4 highest, swimming 1 pt = +2 ignored).
        characterRepo.create({
            id: ACTOR_ID,
            name: 'Lyrian Stunter',
            hp: 30,
            maxHp: 30,
            mainStats: ACTOR_MAIN,
            subStats: { fitness: 5, cunning: 3, reason: 3, awareness: 3, presence: 3 },
            skills: { athletics: 5, stealth: 3, perception: 4 },
            expertises: [
                { skill: 'athletics', topic: 'climbing', points: 2 },
                { skill: 'athletics', topic: 'swimming', points: 1 }
            ],
            mana: 8,
            maxMana: 12,
            injuries: [],
            unitTier: 'pc',
            worldId,
            createdAt: now,
            updatedAt: now
        } as any);

        // Lyrian target: Toughness 4 (saves), empty resistance lists.
        characterRepo.create({
            id: TARGET_ID,
            name: 'Lyrian Target',
            hp: 24,
            maxHp: 24,
            mainStats: TARGET_MAIN,
            skills: {},
            expertises: [],
            mana: 6,
            maxMana: 10,
            injuries: [],
            unitTier: 'pc',
            worldId,
            createdAt: now,
            updatedAt: now
        } as any);

        // Legacy 5e actor (kept at P12.4: must keep working).
        characterRepo.create({
            id: LEGACY_ID,
            name: 'Legacy Actor',
            class: 'Fighter',
            level: 5,
            race: 'Human',
            stats: { str: 16, dex: 14, con: 12, int: 10, wis: 12, cha: 10 },
            hp: 40,
            maxHp: 40,
            ac: 16,
            worldId,
            createdAt: now,
            updatedAt: now
        } as any);

        // Encounter with both Lyrian characters as participants. RP is set
        // explicitly (4) so cost tests are deterministic.
        const encounterRepo = new EncounterRepository(db);
        encounterRepo.create({
            id: ENCOUNTER_ID,
            tokens: [
                {
                    id: ACTOR_ID,
                    name: 'Lyrian Stunter',
                    initiativeBonus: 4,
                    hp: 30,
                    maxHp: 30,
                    conditions: [],
                    unitTier: 'pc',
                    mainStats: ACTOR_MAIN,
                    rp: 4,
                    maxRp: 6,
                    mana: 8,
                    maxMana: 12,
                    usedSecretArtThisEncounter: false,
                    usedEncounterStartAction: false,
                    usedEncounterConclusionAction: false
                },
                {
                    id: TARGET_ID,
                    name: 'Lyrian Target',
                    initiativeBonus: 2,
                    hp: 24,
                    maxHp: 24,
                    conditions: [],
                    unitTier: 'pc',
                    mainStats: TARGET_MAIN
                }
            ],
            round: 1,
            status: 'active',
            createdAt: now,
            updatedAt: now
        } as any);
    });

    async function stunt(args: Record<string, unknown>) {
        return parseResult(
            await handleImprovisationManage({ action: 'stunt', actorId: ACTOR_ID, ...args }, ctx)
        );
    }

    function charRow(id: string): Record<string, any> {
        return new CharacterRepository(getDb()).findById(id) as Record<string, any>;
    }

    function reloadEncounter(): Record<string, any> {
        return new EncounterRepository(getDb()).loadState(ENCOUNTER_ID);
    }

    function participant(id: string): Record<string, any> {
        return reloadEncounter().participants.find((p: any) => p.id === id);
    }

    // =========================================================================
    // Routing: Lyrian sheet or Lyrian skill => resolveSkillCheck path
    // =========================================================================

    it('routes a Lyrian actor + Lyrian skill through resolveSkillCheck', async () => {
        const data = await stunt({ skill: 'athletics', dc: 15 });

        expect(data.error).toBeUndefined();
        expect(data.ruleset).toBe('lyrian');
        expect(data.skillCheck.skillPoints).toBe(5);
        // Athletics is affiliated with Fitness (5).
        expect(data.skillCheck.subStatBonus).toBe(5);
        // "Only 1 (the highest) expertise applies per roll."
        expect(data.skillCheck.appliedExpertise).toEqual({ topic: 'climbing', bonus: 4 });
        expect(data.skillCheck.ignoredExpertises).toEqual([{ topic: 'swimming', bonus: 2 }]);
        expect(data.modifier).toBe(14); // 5 fitness + 5 skill + 4 expertise
        expect(data.total).toBe(data.roll + 14);
        expect(data.success).toBe(data.total >= 15);
        expect(data.rolls).toHaveLength(1); // Lyrian checks have no advantage
    });

    it('auto-fails perception at Astra corruption stage 3', async () => {
        new CharacterRepository(getDb()).update(ACTOR_ID, { astraCorruptionLevel: 3 } as any);
        const data = await stunt({ skill: 'perception', dc: 5 });

        expect(data.ruleset).toBe('lyrian');
        expect(data.skillCheck.autoFailedReason).toBe('astra-stage-3-perception');
        expect(data.success).toBe(false);
    });

    it('applies the starvation penalty to the affiliated sub stat', async () => {
        new CharacterRepository(getDb()).update(ACTOR_ID, { starvationLevel: 1 } as any);
        const data = await stunt({ skill: 'athletics', dc: 15 });

        expect(data.skillCheck.subStatBonus).toBe(4); // Fitness 5 - 1 starvation
        expect(data.total).toBe(data.roll + 13); // 4 + 5 skill + 4 expertise
    });

    it('routes a Lyrian-only skill to the Lyrian path even for a legacy actor', async () => {
        const data = await stunt({ actorId: LEGACY_ID, skill: 'riding', dc: 12 });

        expect(data.ruleset).toBe('lyrian');
        expect(data.skill).toBe('riding');
        expect(data.skillCheck.skillPoints).toBe(0);
        expect(data.skillCheck.subStatBonus).toBe(0); // no Lyrian sheet
    });

    it('keeps the 5e path for legacy actors with 5e skills', async () => {
        const data = await stunt({ actorId: LEGACY_ID, skill: 'acrobatics', dc: 12 });

        expect(data.ruleset).toBeUndefined();
        expect(data.skillCheck).toBeUndefined();
        expect(data.modifier).toBe(2); // Dex 14 => +2 (5e ability modifier)
        expect(data.rolls).toHaveLength(1);
    });

    it('rejects a 5e-only skill on the Lyrian path', async () => {
        const data = await stunt({ skill: 'acrobatics', dc: 12 });

        expect(data.error).toBe(true);
        expect(data.message).toContain('not a Lyrian skill');
    });

    it('reports advantage/disadvantage as ignored on the Lyrian path', async () => {
        const data = await stunt({ skill: 'athletics', dc: 15, advantage: true });

        expect(data.ignoredAdvantageDisadvantage.advantage).toBe(true);
        expect(data.rolls).toHaveLength(1);
    });

    // =========================================================================
    // Saves: 2d10 + Toughness vs Potency
    // =========================================================================

    it('rolls 2d10 + Toughness against the declared potency', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            successDamage: '2d6',
            targetIds: [TARGET_ID],
            savingThrowDc: 16,
            halfDamageOnSave: true
        });

        const target = data.targets[0];
        expect(target.save.potency).toBe(16);
        expect(target.save.dice).toHaveLength(2);
        for (const die of target.save.dice) {
            expect(die).toBeGreaterThanOrEqual(1);
            expect(die).toBeLessThanOrEqual(10);
        }
        expect(target.save.diceTotal).toBe(target.save.dice[0] + target.save.dice[1]);
        expect(target.save.targetBonus).toBe(4); // target Toughness
        expect(target.save.saveTotal).toBe(target.save.diceTotal + 4);
        expect(target.save.margin).toBe(target.save.saveTotal - 16);
        expect(target.save.succeeded).toBe(target.save.margin >= 0);
        // Save effect scaling on the committed damage.
        expect(target.damage).toBe(
            target.save.succeeded ? Math.floor(data.damage / 2) : data.damage
        );
    });

    it('defaults potency to 11 + caster Focus when no DC is declared', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            successDamage: '2d6',
            targetIds: [TARGET_ID],
            halfDamageOnSave: true
        });

        expect(data.targets[0].save.potency).toBe(15); // 11 + Focus 4
        expect(data.targets[0].save.succeeded)
            .toBe(data.targets[0].save.saveTotal >= 15);
    });

    it('negates damage on a failed save without halfDamageOnSave', async () => {
        // Potency 30 is unreachable (2d10 + 4 <= 24) — the save always fails.
        const data = await stunt({
            skill: 'athletics', dc: 10,
            successDamage: '2d6',
            targetIds: [TARGET_ID],
            savingThrowDc: 30
        });

        const target = data.targets[0];
        expect(target.save.succeeded).toBe(false);
        expect(target.damage).toBe(data.damage);
    });

    // =========================================================================
    // Damage hierarchy (matchesDamageType)
    // =========================================================================

    it('applies immunity > resistance > vulnerability per target', async () => {
        const characterRepo = new CharacterRepository(getDb());
        const makeTarget = (id: string, field: 'immunities' | 'resistances' | 'vulnerabilities', modifier: string) => {
            characterRepo.create({
                id, name: `T-${field}`, hp: 20, maxHp: 20,
                mainStats: TARGET_MAIN, unitTier: 'pc',
                [field]: [modifier],
                worldId, createdAt: now, updatedAt: now
            } as any);
        };
        makeTarget('p76-immune', 'immunities', 'earth');
        makeTarget('p76-resist', 'resistances', 'earth');
        makeTarget('p76-vuln', 'vulnerabilities', 'acid');

        const data = await stunt({
            skill: 'stealth', dc: 5,
            successDamage: '2d6',
            damageType: 'acid',
            targetIds: ['p76-immune', 'p76-resist', 'p76-vuln']
        });

        // Acid's main type is Earth: an 'earth' modifier covers it.
        expect(data.targets[0].damage).toBe(0);
        expect(data.targets[0].damageModifiers).toEqual([{ kind: 'immunity', detail: 'acid' }]);
        expect(data.targets[1].damage).toBe(Math.floor(data.damage / 2));
        expect(data.targets[1].damageModifiers).toEqual([{ kind: 'resistance', detail: 'acid' }]);
        expect(data.targets[2].damage).toBe(data.damage * 2);
        expect(data.targets[2].damageModifiers).toEqual([{ kind: 'vulnerability', detail: 'acid' }]);
        // HP commits follow the modified damage.
        expect(data.targets[0].hpAfter).toBe(20);
        expect(data.targets[1].hpAfter).toBe(20 - Math.floor(data.damage / 2));
        // HP commits follow the modified damage — the engine floors hpAfter
        // at 0 (improvisation-manage Math.max(0, ...)), and the unseeded
        // Date.now() roll can push the raw value negative.
        expect(data.targets[2].hpAfter).toBe(Math.max(0, 20 - data.damage * 2));
    });

    it('lets true damage bypass non-true modifiers', async () => {
        const characterRepo = new CharacterRepository(getDb());
        characterRepo.create({
            id: 'p76-resist2', name: 'T-resist2', hp: 20, maxHp: 20,
            mainStats: TARGET_MAIN, unitTier: 'pc',
            resistances: ['earth'],
            worldId, createdAt: now, updatedAt: now
        } as any);

        const data = await stunt({
            skill: 'stealth', dc: 5,
            successDamage: '2d6',
            damageType: 'true',
            targetIds: ['p76-resist2']
        });

        expect(data.targets[0].damage).toBe(data.damage);
        expect(data.targets[0].damageModifiers).toBeUndefined();
    });

    // =========================================================================
    // Conditions (P6.8 catalog)
    // =========================================================================

    it('applies and persists a Lyrian condition on the target sheet', async () => {
        const data = await stunt({
            skill: 'stealth', dc: 5, // always succeeds (total >= 7)
            applyCondition: 'bleeding',
            applyConditionRounds: 3,
            targetIds: [TARGET_ID]
        });

        expect(data.targets[0].condition.id).toBe('bleeding');
        expect(data.targets[0].condition.name).toBe('Bleeding');
        expect(charRow(TARGET_ID).conditions).toContainEqual(
            expect.objectContaining({ name: 'bleeding', duration: 3, source: ACTOR_ID })
        );
    });

    it('requires X for parameterized conditions', async () => {
        const withoutValue = await stunt({
            skill: 'stealth', dc: 5,
            applyCondition: 'burning',
            targetIds: [TARGET_ID]
        });
        expect(withoutValue.error).toBe(true);
        expect(withoutValue.message).toContain('parameterized');

        const withValue = await stunt({
            skill: 'stealth', dc: 5,
            applyCondition: 'burning',
            applyConditionValue: 2,
            targetIds: [TARGET_ID]
        });
        expect(withValue.targets[0].condition.value).toBe(2);
    });

    it('rejects unknown condition ids with the catalog', async () => {
        const data = await stunt({
            skill: 'stealth', dc: 5,
            applyCondition: 'poisoned',
            targetIds: [TARGET_ID]
        });

        expect(data.error).toBe(true);
        expect(data.message).toContain('not a Lyrian condition id');
        expect(data.message).toContain('bleeding');
    });

    // =========================================================================
    // GM-demanded resource costs (rulebook L958-960)
    // =========================================================================

    it('deducts RP from the encounter participant', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            rpCost: 2
        });

        expect(data.costs.rp).toEqual({
            spent: 2, remaining: 2,
            source: 'encounter-participant', persisted: true
        });
        expect(participant(ACTOR_ID).rp).toBe(2);
    });

    it('rejects unaffordable RP and mutates nothing (unit-of-work)', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            rpCost: 6
        });

        expect(data.error).toBe(true);
        expect(data.message).toContain('RP pool');
        expect(participant(ACTOR_ID).rp).toBe(4); // untouched
    });

    it('deducts mana from the character sheet', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            manaCost: 3
        });

        expect(data.costs.mana).toEqual({ spent: 3, remaining: 5 });
        expect(charRow(ACTOR_ID).mana).toBe(5);
    });

    it('consumes the one Secret Art per encounter', async () => {
        const first = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            consumesSecretArt: true
        });
        expect(first.costs.secretArt).toEqual({ consumed: true, encounterTracked: true });
        expect(participant(ACTOR_ID).usedSecretArtThisEncounter).toBe(true);

        const second = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            consumesSecretArt: true
        });
        expect(second.error).toBe(true);
        expect(second.message).toContain('Secret Art');
    });

    it('consumes the Encounter Start / Conclusion allowances separately', async () => {
        const start = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            consumesEncounterStartOrConclusion: 'encounter_start'
        });
        expect(start.error).toBeUndefined();
        expect(participant(ACTOR_ID).usedEncounterStartAction).toBe(true);
        expect(participant(ACTOR_ID).usedEncounterConclusionAction).toBe(false);

        // A different allowance is still free.
        const conclusion = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            consumesEncounterStartOrConclusion: 'encounter_conclusion'
        });
        expect(conclusion.error).toBeUndefined();
        expect(participant(ACTOR_ID).usedEncounterConclusionAction).toBe(true);

        // The same allowance is once per encounter.
        const again = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            consumesEncounterStartOrConclusion: 'encounter_start'
        });
        expect(again.error).toBe(true);
        expect(again.message).toContain('Encounter Start');
    });

    it('inflicts a canonical injury on the actor', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            inflictsInjury: true
        });

        const injury = data.costs.injury;
        expect(injury.roll).toBeGreaterThanOrEqual(1);
        expect(injury.roll).toBeLessThanOrEqual(10);
        const tableEntry = LYRIAN_INJURY_TABLE[injury.roll - 1];
        expect(injury.type).toBe(tableEntry.type);
        expect(injury.name).toBe(tableEntry.name);
        expect(injury.effect).toBe(tableEntry.effect);

        const injuries = charRow(ACTOR_ID).injuries;
        expect(injuries).toHaveLength(1);
        expect(injuries[0].type).toBe(injury.type);
        expect(injuries[0].name).toBe(injury.name);
    });

    it('requires a persisted actor for injuries', async () => {
        const data = await stunt({
            actorId: 'p76-ghost',
            skill: 'riding', // Lyrian-only => Lyrian path without a sheet
            dc: 10,
            inflictsInjury: true
        });

        expect(data.error).toBe(true);
        expect(data.message).toContain('persisted actor');
    });

    it('validates every cost before rolling (all-or-nothing)', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            encounterId: ENCOUNTER_ID,
            rpCost: 1,      // affordable
            manaCost: 99    // not — must reject before anything mutates
        });

        expect(data.error).toBe(true);
        expect(data.message).toContain('mana');
        expect(participant(ACTOR_ID).rp).toBe(4); // RP untouched despite being affordable
        expect(charRow(ACTOR_ID).mana).toBe(8);
    });

    it('falls back to the derived RP pool outside an encounter', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            rpCost: 2
        });

        // Derived max RP = 2 + Agility 4 = 6 (P6.3: sheets own no RP column).
        expect(data.costs.rp).toEqual({
            spent: 2, remaining: 4,
            source: 'derived-maxRp', persisted: false
        });
    });

    it('reports Secret Art consumption as untracked without an encounter', async () => {
        const data = await stunt({
            skill: 'athletics', dc: 10,
            consumesSecretArt: true
        });

        expect(data.costs.secretArt).toEqual({ consumed: true, encounterTracked: false });
    });

    // =========================================================================
    // Determinism
    // =========================================================================

    it('is deterministic under an explicit seed', async () => {
        const args = {
            skill: 'athletics', dc: 15,
            seed: 'p76-determinism',
            successDamage: '2d6',
            targetIds: [TARGET_ID]
        };

        const first = await stunt(args);
        const second = await stunt(args);

        expect(first.roll).toBe(second.roll);
        expect(first.total).toBe(second.total);
        expect(first.damage).toBe(second.damage);
        // The second commit stacks on the first (same deterministic damage);
        // hpAfter is clamped at 0 like the engine.
        expect(second.targets[0].hpAfter).toBe(Math.max(0, first.targets[0].hpAfter - first.damage));
    });
});