/**
 * Progressive Lyrian Chronicles v0.13.3 Character Creation tests.
 *
 * Ground truth: https://clio.angelssword.com/characterbuilder/index.html
 * Verifies:
 *  - Strict single-step progression (race -> race_detail -> main_stats ->
 *    sub_stats -> derived_review -> breakthroughs -> classes -> skills ->
 *    equipment -> review -> creation_commit)
 *  - Anti-rush guards (STEP_MISMATCH, CROSS_STEP_PAYLOAD, playerChoice,
 *    multi-choice steps stay open until confirmStep: true, playerConfirmedSheet)
 *  - Rich LLM-facing explanations (systemOverview, stepGuide, pacing, STOP banner)
 *  - Ground-truth rules: Human +1 Main/+1 Sub/+100 EXP shared pool, Demon Houses
 *    & Clans, Catfolk 25ft speed, Pixie -2 Tou/+2 Agi, Ryujin element pick,
 *    Rich Parents +3000 Clim, Slow Starter -200 Class EXP, Arachne +2 Burden,
 *    Class Step 2 +5 skill points pooled into Step 5, Interlude Actions (Job/Train),
 *    1 skill pt = 2 expertise pts, Equipment Clim & Burden tracking, atomic commit.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */

import { handleCharacterManage, CharacterManageTool } from '../../../src/server/consolidated/character-manage.js';
import { handleSessionManage } from '../../../src/server/consolidated/session-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { ClassProgressionRepo } from '../../../src/storage/repos/class-progression.repo.js';
import { InventoryRepository } from '../../../src/storage/repos/inventory.repo.js';
import { computeLyrianBurdenSummary } from '../../../src/engine/lyrian/burden.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { withErrorFlag } from '../../../src/utils/tool-response.js';

const ctx = { sessionId: 'progressive-creation-test' };

function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

async function call(args: Record<string, unknown>): Promise<{ text: string; data: any; isError?: boolean }> {
    const response = await atomic(async () =>
        withErrorFlag(await handleCharacterManage(args, ctx)),
    );
    const text = response.content[0].text;
    return { text, data: extractJson(text), isError: response.isError };
}

const MAIN_ARRAY = { power: 4, focus: 4, agility: 5, toughness: 3 };
const SUB_ARRAY = { fitness: 4, cunning: 5, reason: 3, awareness: 2, presence: 1 };

describe('Progressive Lyrian Character Creation (character_manage)', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    afterAll(() => {
        closeDb();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 1. Full 7-step flow (Chimera / Catfolk -> Commit)
    // ═══════════════════════════════════════════════════════════════════════
    it('walks step-by-step from creation_start through all 7 steps to atomic creation_commit', async () => {
        // Start draft — zero characters created in DB yet
        const start = await call({ action: 'creation_start', ownerDiscordName: 'Canin' });
        expect(start.isError).toBeFalsy();
        expect(start.data.actionType).toBe('creation_start');
        expect(start.data.step).toBe('race');
        expect(start.data.stepNumber).toBe(1);
        expect(start.data.totalSteps).toBe(7);
        expect(start.data.pacing.stopAndAskPlayer).toBe(true);
        expect(start.data.pacing.doNotAutoFill).toBe(true);
        expect(start.data.pacing.doNotChainSteps).toBe(true);
        expect(start.data.systemOverview.ruleset).toContain('Lyrian Chronicles');
        expect(start.data.options.primaryRaces).toHaveLength(5);
        expect(start.text).toContain('STOP — WAIT FOR THE PLAYER\'S REPLY');
        expect(new CharacterRepository(getDb()).findAll()).toHaveLength(0);

        const draftId = start.data.draftId as string;

        // Step 1a: Primary Race (Chimera)
        const s1a = await call({
            action: 'creation_step',
            draftId,
            step: 'race',
            primaryRace: 'chimera',
            playerChoice: 'Player chose Chimera because they want to play a Catfolk.',
        });
        expect(s1a.isError).toBeFalsy();
        expect(s1a.data.step).toBe('race_detail');
        expect(s1a.data.options.mode).toBe('ancestry');
        expect(s1a.data.options.ancestries.some((a: any) => a.slug === 'catfolk')).toBe(true);

        // Step 1b: Ancestry (Catfolk — Fast Runner 25ft speed)
        const s1b = await call({
            action: 'creation_step',
            draftId,
            step: 'race_detail',
            ancestry: 'catfolk',
            playerChoice: 'Player picked Catfolk ancestry.',
        });
        expect(s1b.isError).toBeFalsy();
        expect(s1b.data.step).toBe('main_stats');
        expect(s1b.data.options.arrayToAssign).toEqual([5, 4, 4, 3]);

        // Step 2a: Main Stats
        const s2a = await call({
            action: 'creation_step',
            draftId,
            step: 'main_stats',
            mainStats: MAIN_ARRAY,
            playerChoice: 'Player assigned Agility 5, Power 4, Focus 4, Toughness 3.',
        });
        expect(s2a.isError).toBeFalsy();
        expect(s2a.data.step).toBe('sub_stats');
        expect(s2a.data.options.arrayToAssign).toEqual([5, 4, 3, 2, 1]);

        // Step 2b: Sub Stats
        const s2b = await call({
            action: 'creation_step',
            draftId,
            step: 'sub_stats',
            subStats: SUB_ARRAY,
            playerChoice: 'Player assigned Cunning 5, Fitness 4, Reason 3, Awareness 2, Presence 1.',
        });
        expect(s2b.isError).toBeFalsy();
        expect(s2b.data.step).toBe('derived_review');
        // Chimera gives +1 Toughness (3->4 => HP 60), +1 Awareness (2->3), Catfolk gives 25ft speed
        expect(s2b.data.draftSummary.effectiveMainStats).toEqual({
            power: 4, focus: 4, agility: 5, toughness: 4,
        });
        expect(s2b.data.draftSummary.effectiveSubStats).toEqual({
            fitness: 4, cunning: 5, reason: 3, awareness: 3, presence: 1,
        });
        expect(s2b.data.draftSummary.derivedStats.maxHp).toBe(60);
        expect(s2b.data.draftSummary.derivedStats.maxMana).toBe(10);
        expect(s2b.data.draftSummary.derivedStats.evasion).toBe(12);
        expect(s2b.data.draftSummary.derivedStats.maxRp).toBe(7);
        expect(s2b.data.draftSummary.derivedStats.speed).toBe(25);

        // Step 2c: Confirm Stats
        const s2c = await call({
            action: 'creation_step',
            draftId,
            step: 'derived_review',
            confirmStats: true,
            playerChoice: 'Player confirmed the derived stat summary.',
        });
        expect(s2c.isError).toBeFalsy();
        expect(s2c.data.step).toBe('breakthroughs');
        expect(s2c.data.draftSummary.budgets.breakthroughPoolRemaining).toBe(300);

        // Step 3: Breakthroughs — add Rich Parents (stays on breakthroughs until confirmStep: true!)
        const s3Add = await call({
            action: 'creation_step',
            draftId,
            step: 'breakthroughs',
            addBreakthrough: 'rich-parents',
            playerChoice: 'Player wants Rich Parents for extra starting Clim.',
        });
        expect(s3Add.isError).toBeFalsy();
        expect(s3Add.data.step).toBe('breakthroughs'); // stays open!
        expect(s3Add.data.draftSummary.budgets.breakthroughPoolRemaining).toBe(0);
        expect(s3Add.data.draftSummary.budgets.climTotal).toBe(6000);

        // Confirm Step 3 -> Step 4 (Classes)
        const s3Done = await call({
            action: 'creation_step',
            draftId,
            step: 'breakthroughs',
            confirmStep: true,
            playerChoice: 'Player is done with breakthroughs and ready for classes.',
        });
        expect(s3Done.isError).toBeFalsy();
        expect(s3Done.data.step).toBe('classes');
        expect(s3Done.data.draftSummary.budgets.classExpBudget).toBe(1000);
        expect(s3Done.data.draftSummary.budgets.ipRemaining).toBe(3);

        // Step 4: Classes — unlock Fighter & advance to Level 4 (with Heart +1 Fitness), plus 1 Job interlude (+300 Clim)
        const s4Unlock = await call({
            action: 'creation_step',
            draftId,
            step: 'classes',
            unlockClass: 'fighter',
            targetLevel: 4,
            heartChoice: 'fitness',
            playerChoice: 'Player unlocked Fighter to internal level 4 (Fitness Heart).',
        });
        expect(s4Unlock.isError).toBeFalsy();
        expect(s4Unlock.data.step).toBe('classes'); // stays open!
        expect(s4Unlock.data.draftSummary.budgets.classExpSpent).toBe(500); // 100 unlock + 400 steps
        expect(s4Unlock.data.draftSummary.budgets.classExpRemaining).toBe(500);
        expect(s4Unlock.data.draftSummary.budgets.ipRemaining).toBe(2);
        // Step 2 of Swordsman grants +5 skill points pooled into Step 5!
        expect(s4Unlock.data.draftSummary.budgets.skillPointsFromClasses).toBe(5);
        expect(s4Unlock.data.draftSummary.budgets.skillPointsTotal).toBe(15);
        // Step 4 Heart (+1 Fitness) reflected in effective sub stats preview
        expect(s4Unlock.data.draftSummary.effectiveSubStats.fitness).toBe(5);

        const s4Job = await call({
            action: 'creation_step',
            draftId,
            step: 'classes',
            interludeAction: 'job',
            playerChoice: 'Player spent 1 IP working a job for +300 Clim.',
        });
        expect(s4Job.isError).toBeFalsy();
        expect(s4Job.data.draftSummary.budgets.ipRemaining).toBe(1);
        expect(s4Job.data.draftSummary.budgets.climTotal).toBe(6300);

        // Confirm Step 4 -> Step 5 (Skills)
        const s4Done = await call({
            action: 'creation_step',
            draftId,
            step: 'classes',
            confirmStep: true,
            playerChoice: 'Player is done picking classes.',
        });
        expect(s4Done.isError).toBeFalsy();
        expect(s4Done.data.step).toBe('skills');
        expect(s4Done.data.options.skillPointsTotal).toBe(15);

        // Step 5: Skills — spend 10 skill points + 10 expertise points (= 5 skill pts) = 15 total
        const s5Alloc = await call({
            action: 'creation_step',
            draftId,
            step: 'skills',
            skills: { athletics: 5, stealth: 5 },
            expertises: [{ skill: 'stealth', topic: 'rooftops', points: 10 }],
            playerChoice: 'Player put 5 in Athletics, 5 in Stealth, and 5 pts (+10) in Stealth: Rooftops expertise.',
        });
        expect(s5Alloc.isError).toBeFalsy();
        expect(s5Alloc.data.step).toBe('skills'); // stays open until confirmStep!
        expect(s5Alloc.data.draftSummary.budgets.skillPointsRemaining).toBe(0);

        const s5Done = await call({
            action: 'creation_step',
            draftId,
            step: 'skills',
            confirmStep: true,
            playerChoice: 'Player confirmed skill allocation.',
        });
        expect(s5Done.isError).toBeFalsy();
        expect(s5Done.data.step).toBe('equipment');

        // Browse equipment with creation_status
        const eqBrowse = await call({
            action: 'creation_status',
            draftId,
            query: 'sword',
            filterCategory: 'Equipment',
        });
        expect(eqBrowse.isError).toBeFalsy();
        expect(eqBrowse.data.options.items.length).toBeGreaterThan(0);
        const firstSword = eqBrowse.data.options.items[0];

        // Step 6: Equipment — purchase an item and confirm
        const s6Buy = await call({
            action: 'creation_step',
            draftId,
            step: 'equipment',
            addItem: firstSword.slug,
            equipped: true,
            playerChoice: `Player bought ${firstSword.name}.`,
        });
        expect(s6Buy.isError).toBeFalsy();
        expect(s6Buy.data.step).toBe('equipment');
        expect(s6Buy.data.draftSummary.budgets.climSpent).toBe(firstSword.cost);
        expect(s6Buy.data.draftSummary.budgets.climRemaining).toBe(6300 - firstSword.cost);

        const s6Done = await call({
            action: 'creation_step',
            draftId,
            step: 'equipment',
            confirmStep: true,
            playerChoice: 'Player finished shopping for equipment.',
        });
        expect(s6Done.isError).toBeFalsy();
        expect(s6Done.data.step).toBe('review');
        expect(s6Done.data.options.readyToCommit).toBe(false); // no name yet

        // Still ZERO persisted characters before final review & commit!
        expect(new CharacterRepository(getDb()).findAll()).toHaveLength(0);

        // Step 7: Review — set name & background
        const s7Identity = await call({
            action: 'creation_step',
            draftId,
            step: 'review',
            name: 'Nyx Fleetfoot',
            background: 'Northi rooftop courier',
            playerChoice: 'Player named the character Nyx Fleetfoot with a Northi courier background.',
        });
        expect(s7Identity.isError).toBeFalsy();
        expect(s7Identity.data.step).toBe('review');
        expect(s7Identity.data.options.readyToCommit).toBe(true);

        // Commit!
        const committed = await call({
            action: 'creation_commit',
            draftId,
            playerConfirmedSheet: true,
        });
        expect(committed.isError).toBeFalsy();
        expect(committed.data.actionType).toBe('creation_commit');
        expect(committed.data.characterId).toBeTruthy();
        expect(committed.data.character.name).toBe('Nyx Fleetfoot');
        expect(committed.data.character.primaryRace).toBe('chimera');
        expect(committed.data.character.ancestry).toBe('catfolk');
        expect(committed.data.character.spiritCore).toBe(500); // Rich Parents was free creation pool; Swordsman L4 = 500 SC
        expect(committed.data.character.exp).toBe(500);
        expect(committed.data.character.creationBreakthroughExp).toBe(0);
        expect(committed.data.character.clim).toBe(6300 - firstSword.cost);
        expect(committed.data.character.skills).toEqual({ athletics: 5, stealth: 5 });
        expect(committed.data.character.expertises).toEqual([{ skill: 'stealth', topic: 'rooftops', points: 10 }]);
        expect(committed.data.character.subStats.fitness).toBe(5); // Heart +1 applied!
        expect(committed.data.discordSheet).toBeDefined();

        // Verify persisted tables
        const db = getDb();
        const savedChar = new CharacterRepository(db).findById(committed.data.characterId)!;
        expect(savedChar.name).toBe('Nyx Fleetfoot');
        const classRepo = new ClassProgressionRepo(db);
        expect(classRepo.getClasses(savedChar.id)).toHaveLength(1);
        expect(classRepo.getClasses(savedChar.id)[0].unlockedStep).toBe(4);
        expect(classRepo.getBreakthroughs(savedChar.id)).toHaveLength(1);
        expect(classRepo.getBreakthroughs(savedChar.id)[0].fromCreationPool).toBe(true);
        const inv = new InventoryRepository(db).getInventoryWithDetails(savedChar.id);
        expect(inv.items).toHaveLength(1);
        expect(inv.items[0].item.name).toBe(firstSword.name);
        expect(inv.items[0].equipped).toBe(true);
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 2. Anti-rush enforcement
    // ═══════════════════════════════════════════════════════════════════════
    describe('anti-rush guards', () => {
        it('rejects skipping ahead (STEP_MISMATCH) and premature creation_commit', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            const skipped = await call({
                action: 'creation_step',
                draftId,
                step: 'main_stats',
                mainStats: MAIN_ARRAY,
                playerChoice: 'Trying to skip straight to stats',
            });
            expect(skipped.isError).toBe(true);
            expect(skipped.data.message).toContain('STEP_MISMATCH');

            const prematureCommit = await call({
                action: 'creation_commit',
                draftId,
                playerConfirmedSheet: true,
                name: 'Rushed Hero',
            });
            expect(prematureCommit.isError).toBe(true);
            expect(prematureCommit.data.message).toContain('Step 7 ("review")');
            expect(new CharacterRepository(getDb()).findAll()).toHaveLength(0);
        });

        it('rejects cross-step payloads (CROSS_STEP_PAYLOAD)', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            const crossStep = await call({
                action: 'creation_step',
                draftId,
                step: 'race',
                primaryRace: 'human',
                mainStats: MAIN_ARRAY,
                unlockClass: 'fighter',
                playerChoice: 'Trying to fill everything in one call',
            });
            expect(crossStep.isError).toBe(true);
            expect(crossStep.data.message).toContain('CROSS_STEP_PAYLOAD');
            expect(crossStep.data.message).toContain('mainStats');
            expect(crossStep.data.message).toContain('unlockClass');
        });

        it('rejects missing playerChoice and requires confirmStats on derived_review', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            const noChoice = await call({
                action: 'creation_step',
                draftId,
                step: 'race',
                primaryRace: 'human',
            });
            expect(noChoice.isError).toBe(true);

            // Walk cleanly to derived_review
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'human', playerChoice: 'Human' });
            await call({ action: 'creation_step', draftId, step: 'race_detail', humanMainStat: 'power', humanSubStat: 'reason', playerChoice: 'Power & Reason' });
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Assigned main stats' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Assigned sub stats' });

            const unconfirmed = await call({
                action: 'creation_step',
                draftId,
                step: 'derived_review',
                playerChoice: 'Looking at derived stats',
            });
            expect(unconfirmed.isError).toBe(true);
            expect(unconfirmed.data.message).toContain('confirmStats: true');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 3. Ground-truth race & rule fidelity
    // ═══════════════════════════════════════════════════════════════════════
    describe('ground-truth Lyrian builder rules', () => {
        it('Human enforces strictly 1 Main + 1 Sub stat and grants +100 shared bonus EXP', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'human', playerChoice: 'Human' });

            // Two main stats -> rejected!
            const badTwoMain = await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                humanStatBonuses: ['power', 'agility'],
                playerChoice: 'Two main stats',
            });
            expect(badTwoMain.isError).toBe(true);
            expect(badTwoMain.data.message).toContain('ONE Main Stat');

            // Valid 1 main + 1 sub -> accepted
            const good = await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                humanMainStat: 'power',
                humanSubStat: 'reason',
                playerChoice: '+1 Power and +1 Reason',
            });
            expect(good.isError).toBeFalsy();
            expect(good.data.draftSummary.budgets.humanBonusExpTotal).toBe(100);
            expect(good.data.draftSummary.budgets.classExpBudget).toBe(1100);

            // Advance to breakthroughs and verify Human can spend up to 400 EXP (300 pool + 100 bonus)
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Confirmed' });

            // Rich Parents (300) + Organized Inventory (100) = 400 EXP (uses 100 Human bonus spillover!)
            await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'rich-parents', playerChoice: 'Rich Parents' });
            const spill = await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'organized-inventory',
                confirmStep: true,
                playerChoice: 'Organized Inventory + done',
            });
            expect(spill.isError).toBeFalsy();
            expect(spill.data.draftSummary.budgets.humanBonusSpentOnBreakthroughs).toBe(100);
            expect(spill.data.draftSummary.budgets.classExpBudget).toBe(1000); // 1100 - 100 spent on BT
            expect(spill.data.draftSummary.budgets.burdenLimit).toBe(11);
        });

        it('Demon accepts official Demon Houses (with catalog abilities) and Demon Clans', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            const r = await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'demon', playerChoice: 'Demon' });
            expect(r.data.options.mode).toBe('demon_house_and_clan');
            expect(r.data.options.demonHouses).toHaveLength(9);

            const h = await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                demonHouse: 'd',
                ancestry: 'saboteurs',
                playerChoice: "House D' and Saboteurs clan",
            });
            expect(h.isError).toBeFalsy();
            expect(h.data.draftSummary.demonHouse).toBe('d');
            expect(h.data.draftSummary.ancestry).toBe('saboteurs');
            expect(h.data.message).toContain('Mana Burst');
        });

        it('Pixie applies Tiny Pixie (-2 Toughness, +2 Agility) and Ryujin requires starting Elemental Mastery', async () => {
            // Pixie
            const pStart = await call({ action: 'creation_start' });
            const pId = pStart.data.draftId;
            await call({ action: 'creation_step', draftId: pId, step: 'race', primaryRace: 'fae', playerChoice: 'Fae' });
            await call({ action: 'creation_step', draftId: pId, step: 'race_detail', ancestry: 'pixie', playerChoice: 'Pixie' });
            await call({ action: 'creation_step', draftId: pId, step: 'main_stats', mainStats: { power: 4, focus: 4, agility: 5, toughness: 3 }, playerChoice: 'Main' });
            const pSub = await call({ action: 'creation_step', draftId: pId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            // Fae (+1 Agi, +1 Cun) + Pixie (+2 Agi, -2 Tou) -> Agi 8, Tou 1 (HP 30, Evasion 15)
            expect(pSub.data.draftSummary.effectiveMainStats.agility).toBe(8);
            expect(pSub.data.draftSummary.effectiveMainStats.toughness).toBe(1);
            expect(pSub.data.draftSummary.derivedStats.maxHp).toBe(30);
            expect(pSub.data.draftSummary.derivedStats.evasion).toBe(15);

            // Ryujin
            const rStart = await call({ action: 'creation_start' });
            const rId = rStart.data.draftId;
            await call({ action: 'creation_step', draftId: rId, step: 'race', primaryRace: 'youkai', playerChoice: 'Youkai' });
            const rMissing = await call({ action: 'creation_step', draftId: rId, step: 'race_detail', ancestry: 'ryujin', playerChoice: 'Ryujin' });
            expect(rMissing.isError).toBe(true);
            expect(rMissing.data.message).toContain('Elemental Mastery');

            const rGood = await call({
                action: 'creation_step',
                draftId: rId,
                step: 'race_detail',
                ancestry: 'ryujin',
                elementalMastery: 'ice', // aliases frost
                playerChoice: 'Ryujin with Ice mastery',
            });
            expect(rGood.isError).toBeFalsy();
            expect(rGood.data.draftSummary.elementalMastery).toBe('frost');
        });

        it('Slow Starter reduces Class EXP budget by 200 and Arachne adds +2 Burden Limit (Spiderfolk only)', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'chimera', playerChoice: 'Chimera' });
            await call({ action: 'creation_step', draftId, step: 'race_detail', ancestry: 'spiderfolk', playerChoice: 'Spiderfolk' });
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Confirmed' });

            const bt1 = await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'arachne--spiderfolk-',
                playerChoice: 'Arachne',
            });
            expect(bt1.isError).toBeFalsy();
            expect(bt1.data.draftSummary.budgets.burdenLimit).toBe(12);

            const bt2 = await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'slow-starter',
                confirmStep: true,
                playerChoice: 'Slow Starter and continue',
            });
            expect(bt2.isError).toBeFalsy();
            expect(bt2.data.draftSummary.budgets.classExpBudget).toBe(800);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 4. Back navigation, status listing, cancel & onboarding directives
    // ═══════════════════════════════════════════════════════════════════════
    describe('back navigation, status, cancel & onboarding', () => {
        it('supports creation_back, creation_status listing, and creation_cancel', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start', workingName: 'Draft One' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'fae', playerChoice: 'Fae' });
            await call({ action: 'creation_step', draftId, step: 'race_detail', ancestry: 'sylph', playerChoice: 'Sylph' });

            // List active drafts
            const listed = await call({ action: 'creation_status' });
            expect(listed.data.count).toBe(1);
            expect(listed.data.activeDrafts[0].draftId).toBe(draftId);
            expect(listed.data.activeDrafts[0].currentStep).toBe('main_stats');

            // Go back to race and switch race -> clears Sylph ancestry
            const back = await call({ action: 'creation_back', draftId, targetStep: 'race', reason: 'Player wants Demon instead' });
            expect(back.isError).toBeFalsy();
            expect(back.data.step).toBe('race');

            const switched = await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'demon', playerChoice: 'Switched to Demon' });
            expect(switched.isError).toBeFalsy();
            expect(switched.data.draftSummary.ancestry).toBeNull();

            // Cancel draft -> further edits rejected
            const cancelled = await call({ action: 'creation_cancel', draftId });
            expect(cancelled.isError).toBeFalsy();
            expect(cancelled.data.status).toBe('cancelled');

            const afterCancel = await call({ action: 'creation_step', draftId, step: 'race_detail', demonHouse: 'wi', playerChoice: 'House Wi' });
            expect(afterCancel.isError).toBe(true);
            expect(afterCancel.data.message).toContain('cancelled');
        });

        it('session_manage banner & CharacterManageTool description route the LLM to creation_start', async () => {
            expect(CharacterManageTool.description).toContain('creation_start');
            expect(CharacterManageTool.description).toContain('creation_step');
            expect(CharacterManageTool.description).toContain('creation_commit');
            expect(CharacterManageTool.description).toContain('clio.angelssword.com/characterbuilder');

            const init = await handleSessionManage({ action: 'initialize' }, ctx);
            const text = init.content[0].text;
            expect(text).toContain('creation_start');
            expect(text).toContain('ONE step per message');
            // Ground-truth order: Breakthroughs (3) before Classes (4) before Skills (5)
            expect(text.indexOf('Breakthroughs')).toBeLessThan(text.indexOf('Classes'));
            expect(text.indexOf('Classes')).toBeLessThan(text.indexOf('Skills'));
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 5. Build planning, Tier 2 at creation, Step-4 real-EXP breakthroughs,
    //    and exact Spirit Core accounting
    // ═══════════════════════════════════════════════════════════════════════
    describe('build planning, Tier 2 creation builds, and Spirit Core accuracy', () => {
        async function advanceToBreakthroughs(race: 'human' | 'chimera' = 'chimera') {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: race, playerChoice: race });
            if (race === 'human') {
                await call({ action: 'creation_step', draftId, step: 'race_detail', humanMainStat: 'power', humanSubStat: 'reason', playerChoice: 'Power & Reason' });
            } else {
                await call({ action: 'creation_step', draftId, step: 'race_detail', ancestry: 'catfolk', playerChoice: 'Catfolk' });
            }
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Confirmed' });
            return draftId as string;
        }

        it('1000 EXP Tier 2 build: Master Fighter (800) + Unlock Guardian (200) -> Spirit Core 1000, Astra Resistance 2', async () => {
            const draftId = await advanceToBreakthroughs('chimera');

            // Step 3: spend all 300 free creation breakthrough EXP (adds 0 to Spirit Core!)
            await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'rich-parents', confirmStep: true, playerChoice: 'Rich Parents' });

            // Step 4: Master Fighter (800 EXP, 1 IP)
            const masterFighter = await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'fighter',
                targetLevel: 7,
                heartChoice: 'fitness',
                soulChoice: 'toughness',
                playerChoice: 'Master Fighter (level 7, Fitness Heart, Toughness Soul)',
            });
            expect(masterFighter.isError).toBeFalsy();
            expect(masterFighter.data.draftSummary.budgets.classExpRemaining).toBe(200);
            expect(masterFighter.data.draftSummary.budgets.ipRemaining).toBe(2);
            expect(masterFighter.data.draftSummary.budgets.projectedSpiritCore).toBe(800);
            // Remaining budget suggestions IMMEDIATELY surface newly unlocked Tier 2 classes (200 EXP, 1 IP)!
            const unlockedT2 = masterFighter.data.options.remainingBudgetSuggestions.unlockedTier2Affordable;
            expect(unlockedT2.some((c: any) => c.slug === 'guardian')).toBe(true);
            expect(unlockedT2.some((c: any) => c.slug === 'battlemaster')).toBe(true);

            // Unlock Tier 2 Guardian (200 EXP, 1 IP, internal level 0 / Key Abilities) + spend 3rd IP on Job
            const unlockGuardian = await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'guardian',
                targetLevel: 0,
                interludeAction: 'job',
                confirmStep: true,
                playerChoice: 'Unlock Tier 2 Guardian + Job interlude and move to Skills',
            });
            expect(unlockGuardian.isError).toBeFalsy();
            expect(unlockGuardian.data.step).toBe('skills');
            expect(unlockGuardian.data.draftSummary.budgets.classExpRemaining).toBe(0);
            expect(unlockGuardian.data.draftSummary.budgets.ipRemaining).toBe(0);
            expect(unlockGuardian.data.draftSummary.budgets.projectedSpiritCore).toBe(1000);
            expect(unlockGuardian.data.draftSummary.budgets.spiritCoreBreakdown.fromCreationBreakthroughPool).toBe(0);
            expect(unlockGuardian.data.draftSummary.budgets.spiritCoreBreakdown.fromClassesNetExp).toBe(1000);
            expect(unlockGuardian.data.draftSummary.budgets.spiritCoreBreakdown.astraResistance).toBe(2);

            await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Skip skills for test' });
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Skip gear for test' });

            const committed = await call({
                action: 'creation_commit',
                draftId,
                playerConfirmedSheet: true,
                name: 'Vanguard Cat',
            });
            expect(committed.isError).toBeFalsy();
            expect(committed.data.character.spiritCore).toBe(1000);
            expect(committed.data.character.exp).toBe(0);
            expect(committed.data.character.creationBreakthroughExp).toBe(0);
            expect(committed.data.derivedStats.astraResistance).toBe(2);
            expect(committed.data.spiritCoreBreakdown.total).toBe(1000);
            expect(committed.data.classesApplied).toEqual([
                expect.objectContaining({ slug: 'fighter', targetLevel: 7, mastered: true }),
                expect.objectContaining({ slug: 'guardian', targetLevel: 0, mastered: false }),
            ]);
        });

        it('allows spending Step 4 real EXP on extra Breakthroughs (0 IP, +Spirit Core) while discarding unused Step 3 pool EXP', async () => {
            const draftId = await advanceToBreakthroughs('chimera');

            // Step 3: spend only 200 of 300 free pool (100 unused free pool MUST be discarded before Step 4!)
            await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'fearless',
                confirmStep: true,
                playerChoice: 'Take Fearless (200 pool EXP) and continue',
            });

            // Step 4: Master Fighter (800 EXP, 1 IP) + buy Kit Expert (200 real EXP, 0 IP, +200 SC)
            await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'fighter',
                targetLevel: 7,
                heartChoice: 'fitness',
                soulChoice: 'power',
                playerChoice: 'Master Fighter',
            });
            const step4Bt = await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                addBreakthrough: 'kit-expert',
                confirmStep: true,
                playerChoice: 'Spend remaining 200 real EXP on Kit Expert breakthrough',
            });
            expect(step4Bt.isError).toBeFalsy();
            expect(step4Bt.data.draftSummary.budgets.classExpRemaining).toBe(0);
            expect(step4Bt.data.draftSummary.budgets.step4BreakthroughExpSpent).toBe(200);
            expect(step4Bt.data.draftSummary.budgets.ipRemaining).toBe(2); // extra breakthrough cost 0 IP!
            expect(step4Bt.data.draftSummary.budgets.projectedSpiritCore).toBe(1000); // 800 Fighter + 200 real-EXP BT

            await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Done' });
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Done' });

            const committed = await call({
                action: 'creation_commit',
                draftId,
                playerConfirmedSheet: true,
                name: 'Prepared Striker',
            });
            expect(committed.isError).toBeFalsy();
            // 100 unused Step 3 creation pool discarded cleanly — NEVER leaked into Step 4!
            expect(committed.data.discardedCreationBreakthroughExp).toBe(100);
            expect(committed.data.character.creationBreakthroughExp).toBe(0);
            // Spirit Core = 0 (Step 3 Fearless) + 800 (Fighter) + 200 (Step 4 Kit Expert) = 1000!
            expect(committed.data.character.spiritCore).toBe(1000);
            expect(committed.data.character.exp).toBe(0);
            expect(committed.data.character.interludePoints).toBe(2);

            const db = getDb();
            const bts = new ClassProgressionRepo(db).getBreakthroughs(committed.data.characterId);
            const fearless = bts.find((b) => b.breakthroughId === 'fearless')!;
            const kitExpert = bts.find((b) => b.breakthroughId === 'kit-expert')!;
            expect(fearless.fromCreationPool).toBe(true);
            expect(kitExpert.fromCreationPool).toBe(false);
        });

        it('Human split-pool breakthroughs (200 + 200 = 400) charge 300 free (+0 SC) + 100 real (+100 SC) accurately on commit', async () => {
            const draftId = await advanceToBreakthroughs('human');

            // Two 200-EXP breakthroughs straddle the 300 creation pool boundary!
            await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'fearless', playerChoice: 'Fearless (200)' });
            const secondBt = await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'kit-expert',
                confirmStep: true,
                playerChoice: 'Kit Expert (200 -> uses 100 free pool + 100 Human bonus EXP)',
            });
            expect(secondBt.isError).toBeFalsy();
            expect(secondBt.data.draftSummary.budgets.breakthroughPoolRemaining).toBe(0);
            expect(secondBt.data.draftSummary.budgets.humanBonusSpentOnBreakthroughs).toBe(100);
            expect(secondBt.data.draftSummary.budgets.classExpBudget).toBe(1000);
            expect(secondBt.data.draftSummary.budgets.projectedSpiritCore).toBe(100);

            // Master Mage (800) + Unlock Chronomancer (200) = 1000 real EXP
            await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'mage',
                targetLevel: 7,
                heartChoice: 'reason',
                soulChoice: 'power',
                playerChoice: 'Master Mage',
            });
            await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'chronomancer',
                targetLevel: 0,
                confirmStep: true,
                playerChoice: 'Unlock Tier 2 Chronomancer',
            });
            await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Done' });
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Done' });

            const committed = await call({
                action: 'creation_commit',
                draftId,
                playerConfirmedSheet: true,
                name: 'Chrono Human',
            });
            expect(committed.isError).toBeFalsy();
            // EXACT Spirit Core: 0 (300 free pool) + 100 (Human split spillover) + 1000 (Mage+Chronomancer) = 1100!
            expect(committed.data.discardedCreationBreakthroughExp).toBe(0);
            expect(committed.data.character.creationBreakthroughExp).toBe(0);
            expect(committed.data.character.spiritCore).toBe(1100);
            expect(committed.data.character.exp).toBe(0);
            expect(committed.data.spiritCoreBreakdown).toMatchObject({
                total: 1100,
                fromCreationBreakthroughPool: 0,
                fromHumanBreakthroughSpillover: 100,
                fromClassesNetExp: 1000,
                astraResistance: 2,
            });
        });

        it('creation_status provides read-only build planning (targetClass, buildGoal, inspectClass, inspectBreakthrough)', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            // Plan for Tier 2 Chronomancer before even leaving Step 1 — read-only!
            const plan = await call({
                action: 'creation_status',
                draftId,
                targetClass: 'chronomancer',
                buildGoal: 'tank',
                inspectClass: 'fighter',
                inspectBreakthrough: 'rich-parents',
            });
            expect(plan.isError).toBeFalsy();
            // Draft step unchanged (still 'race', zero auto-fill!)
            expect(plan.data.step).toBe('race');

            const tc = plan.data.buildPlanner.targetClassPlan;
            expect(tc.found).toBe(true);
            expect(tc.reachableAtCreation).toBe(true);
            expect(tc.creationPaths.some((p: any) => p.prereqClass?.slug === 'mage' && p.totalExp === 1000 && p.totalIp === 2)).toBe(true);

            const goal = plan.data.buildPlanner.goalRecommendations;
            expect(goal.tier1Candidates.length).toBeGreaterThan(0);
            expect(goal.tier2CreationPaths.length).toBeGreaterThan(0);
            expect(goal.suggestedStatPriority.mainStats).toContain('Toughness');

            const clsInspect = plan.data.buildPlanner.classInspection;
            expect(clsInspect.slug).toBe('fighter');
            expect(clsInspect.costToMaster).toBe(800);
            expect(clsInspect.ladder).toHaveLength(7);
            expect(clsInspect.masteringUnlocksTier2.some((c: any) => c.slug === 'guardian')).toBe(true);

            const btInspect = plan.data.buildPlanner.breakthroughInspection;
            expect(btInspect.slug).toBe('rich-parents');
            expect(btInspect.cost).toBe(300);
            expect(btInspect.buyingNote).toContain('Step 4');
        });

        it('creation_status planClasses simulates multi-class Tier 1 splits without mutating the draft', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            // 1. Feasible 3-class Tier-1 splash: Fighter L2 (300) + Rogue L2 (300) + Ranger L3 (400) = 1,000 EXP, 3 IP
            const tri = await call({
                action: 'creation_status',
                draftId,
                planClasses: [
                    { class: 'fighter', level: 2 },
                    { class: 'rogue', level: 2 },
                    { class: 'ranger', level: 3 },
                ],
                buildGoal: 'stealth',
            });
            expect(tri.isError).toBeFalsy();
            expect(tri.data.step).toBe('race'); // Strictly read-only

            const split = tri.data.buildPlanner.classSplitPlan;
            expect(split.feasible).toBe(true);
            expect(split.summary.totalExpNet).toBe(1000);
            expect(split.summary.ipUsed).toBe(3);
            expect(split.summary.ipRemaining).toBe(0);
            expect(split.summary.bonusSkillPointsFromClasses).toBe(15);
            expect(split.summary.heartBonusesCount).toBe(0);
            expect(split.summary.soulBonusesCount).toBe(0);
            expect(split.classes).toHaveLength(3);
            expect(split.howToApply).toEqual([
                { action: 'creation_step', step: 'classes', unlockClass: 'fighter', targetLevel: 2 },
                { action: 'creation_step', step: 'classes', unlockClass: 'rogue', targetLevel: 2 },
                { action: 'creation_step', step: 'classes', unlockClass: 'ranger', targetLevel: 3 },
            ]);

            // buildGoal now includes concrete Tier-1 split ideas
            const goalIdeas = tri.data.buildPlanner.goalRecommendations.tier1SplitIdeas;
            expect(goalIdeas.length).toBeGreaterThanOrEqual(3);
            expect(goalIdeas.some((g: any) => g.classes.length === 3)).toBe(true);

            // 2. Balanced 2-class Tier-1 split: Fighter L4 (500) + Rogue L4 (500) = 1,000 EXP, 2 IP (1 spare IP)
            const dual = await call({
                action: 'creation_status',
                draftId,
                planClasses: [
                    { class: 'fighter', level: 4 },
                    { class: 'rogue', level: 4 },
                ],
            });
            const dualPlan = dual.data.buildPlanner.classSplitPlan;
            expect(dualPlan.feasible).toBe(true);
            expect(dualPlan.summary.ipRemaining).toBe(1);
            expect(dualPlan.summary.bonusSkillPointsFromClasses).toBe(10);
            expect(dualPlan.summary.heartBonusesCount).toBe(2);
            expect(dualPlan.summary.spareIpOptions).toContain('300 Clim');

            // 3. Over-EXP and over-IP detection
            const overBudget = await call({
                action: 'creation_status',
                draftId,
                planClasses: [
                    { class: 'fighter', level: 5 },
                    { class: 'rogue', level: 5 },
                    { class: 'ranger', level: 2 },
                ],
            });
            expect(overBudget.data.buildPlanner.classSplitPlan.feasible).toBe(false);
            expect(overBudget.data.buildPlanner.classSplitPlan.summary.overExpBy).toBe(500);

            const overIp = await call({
                action: 'creation_status',
                draftId,
                planClasses: [
                    { class: 'fighter', level: 0 },
                    { class: 'rogue', level: 0 },
                    { class: 'ranger', level: 0 },
                    { class: 'acolyte', level: 0 },
                ],
            });
            expect(overIp.data.buildPlanner.classSplitPlan.feasible).toBe(false);
            expect(overIp.data.buildPlanner.classSplitPlan.summary.overIpBy).toBe(1);
        });

        it('creation_status planner accounts for simulated race, ancestry/subrace, hybrids, and Demon houses', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            // 1. Human gets +100 Bonus EXP -> 1,100 EXP budget fits Fighter L5 + Rogue L4 (1,100 EXP, 2 IP)
            const human = await call({
                action: 'creation_status',
                draftId,
                primaryRace: 'human',
                planClasses: [
                    { class: 'fighter', level: 5 },
                    { class: 'rogue', level: 4 },
                ],
            });
            expect(human.data.step).toBe('race'); // Still read-only
            expect(human.data.buildPlanner.raceContext.classExpBudget).toBe(1100);
            expect(human.data.buildPlanner.classSplitPlan.feasible).toBe(true);
            expect(human.data.buildPlanner.classSplitPlan.summary.totalExpNet).toBe(1100);
            expect(human.data.buildPlanner.classSplitPlan.summary.expRemaining).toBe(0);

            // 2. Selkie (auto-inferred primaryRace = fae) gets FREE Hydromancer L1 (0 EXP, 0 IP, 0 SC)
            const selkie = await call({
                action: 'creation_status',
                ancestry: 'selkie',
                planClasses: [
                    { class: 'hydromancer', level: 3 }, // Only L2 + L3 cost EXP (200 EXP, 0 IP)
                    { class: 'mage', level: 3 },        // 400 EXP, 1 IP
                    { class: 'rogue', level: 3 },       // 400 EXP, 1 IP
                ],
                buildGoal: 'water mage',
            });
            expect(selkie.data.buildPlanner.raceContext.primaryRaceSlug).toBe('fae');
            expect(selkie.data.buildPlanner.raceContext.freeClassGrants[0]).toMatchObject({
                classSlug: 'hydromancer',
                freeTargetLevel: 1,
                expSaved: 300,
                ipSaved: 1,
            });
            const selkiePlan = selkie.data.buildPlanner.classSplitPlan;
            expect(selkiePlan.feasible).toBe(true);
            expect(selkiePlan.summary.totalExpNet).toBe(1000);
            expect(selkiePlan.summary.ipUsed).toBe(2);
            expect(selkiePlan.summary.ipRemaining).toBe(1);
            expect(selkie.data.buildPlanner.goalRecommendations.tier1SplitIdeas[0].label).toContain('Free-Grant Splash');

            // 3. Sheepfolk gets -100 EXP unlock discount & waived prereqs for Aetherie
            const sheep = await call({
                action: 'creation_status',
                subrace: 'sheepfolk',
                planClasses: [{ class: 'aetherie', level: 0 }],
            });
            expect(sheep.data.buildPlanner.raceContext.classUnlockDiscounts[0]).toMatchObject({
                classSlug: 'aetherie',
                expDiscount: 100,
                waivesRequirements: true,
            });
            expect(sheep.data.buildPlanner.classSplitPlan.classes[0].unlockCostExp).toBe(100);

            // 4. Demon Mixed House (wi + vi) stacks FREE Saboteur L0 + FREE Medic L0 and locks 100-EXP Mixed House BT
            const demon = await call({
                action: 'creation_status',
                primaryRace: 'demon',
                demonHouse: 'wi',
                demonHouse2: 'vi',
                planClasses: [{ class: 'fighter', level: 7 }],
            });
            expect(demon.data.buildPlanner.raceContext.freeClassGrants.map((g: any) => g.classSlug).sort()).toEqual([
                'medic',
                'saboteur',
            ]);
            expect(demon.data.buildPlanner.raceContext.breakthroughPoolRemaining).toBe(200);
            expect(demon.data.buildPlanner.classSplitPlan.summary.ipUsed).toBe(1);
            expect(demon.data.buildPlanner.classSplitPlan.summary.ipRemaining).toBe(2);

            // 5. Human-Chimera forfeits +100 Bonus EXP and locks 200-EXP hybrid BT
            const hybrid = await call({
                action: 'creation_status',
                hybridType: 'human-chimera',
                ancestry: 'catfolk',
                planClasses: [
                    { class: 'fighter', level: 5 },
                    { class: 'rogue', level: 4 },
                ],
            });
            expect(hybrid.data.buildPlanner.raceContext.classExpBudget).toBe(1000);
            expect(hybrid.data.buildPlanner.raceContext.breakthroughPoolRemaining).toBe(100);
            expect(hybrid.data.buildPlanner.classSplitPlan.feasible).toBe(false);
            expect(hybrid.data.buildPlanner.classSplitPlan.summary.overExpBy).toBe(100);
        });

        it('Planner v2: niche theme discovery, generateBuilds (with full sub-plans), compareBuilds, compareRaces, recommendRaces & Tier 3 BFS roadmap', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });

            // 1. Niche theme discovery + generateBuilds (detail: 'full') + Selkie Free-Grant Boosted template
            const fullPlan = await call({
                action: 'creation_status',
                draftId,
                ancestry: 'selkie',
                buildGoal: 'reaction lightning water mage',
                generateBuilds: true,
                recommendRaces: true,
                style: 'balanced',
                detail: 'full',
                constraints: { maxCandidates: 5 },
            });
            expect(fullPlan.isError).toBeFalsy();
            expect(fullPlan.data.step).toBe('race'); // Strictly read-only

            const goal = fullPlan.data.buildPlanner.goalRecommendations;
            expect(goal.detectedIntent.matchedFlags).toContain('reaction');
            expect(goal.detectedIntent.matchedKeywords).toEqual(expect.arrayContaining(['water', 'lightning']));
            expect(goal.tier1Candidates[0].whyMatched.length).toBeGreaterThan(0);
            expect(goal.topMatchingAbilities.length).toBeGreaterThan(0);
            expect(goal.raceRecommendations.length).toBeGreaterThan(0);

            const generated = fullPlan.data.buildPlanner.generatedBuilds;
            expect(generated.length).toBeGreaterThanOrEqual(3);
            expect(generated.some((b: any) => b.archetype === 'Free-Grant Boosted')).toBe(true);
            const top = generated[0];
            expect(top.actionEconomy.counts.totalAbilities).toBeGreaterThan(0);
            expect(top.proficiencies).toBeDefined();
            expect(top.statsPlan.derivedPreview.maxHp).toBeGreaterThan(0);
            expect(top.statsPlan.derivedPreview.maxMana).toBeGreaterThan(0);
            expect(top.breakthroughPlan.poolRemainingAfterRecommended).toBeGreaterThanOrEqual(0);
            expect(top.choicesPlan).toBeDefined();
            expect(top.skillsPlan.totalSkillPoints).toBeGreaterThanOrEqual(10);
            expect(top.skillsPlan.suggestedSkills.length).toBeGreaterThan(0);
            expect(top.equipmentPlan.items.length).toBeGreaterThan(0);
            expect(top.equipmentPlan.climRemaining).toBeGreaterThanOrEqual(0);

            // 2. compareBuilds + compareRaces side-by-side
            const compare = await call({
                action: 'creation_status',
                planClasses: [
                    { class: 'fighter', level: 4 },
                    { class: 'rogue', level: 4 },
                ],
                compareBuilds: [
                    { label: 'Specialist', classes: [{ class: 'fighter', level: 7 }, { class: 'guardian', level: 0 }] },
                    { label: 'Dual', classes: [{ class: 'fighter', level: 4 }, { class: 'rogue', level: 4 }] },
                    { label: 'Splash', classes: [{ class: 'fighter', level: 3 }, { class: 'rogue', level: 2 }, { class: 'ranger', level: 2 }] },
                ],
                compareRaces: [
                    { primaryRace: 'human', label: 'Human' },
                    { ancestry: 'selkie', label: 'Selkie' },
                    { primaryRace: 'demon', demonHouse: 'wi', label: 'Demon Wi' },
                ],
            });
            const bc = compare.data.buildPlanner.buildComparison;
            expect(bc).toHaveLength(3);
            expect(bc[0].label).toBe('Specialist');
            expect(bc[2].summary.bonusSkillPointsFromClasses).toBe(15);

            const rc = compare.data.buildPlanner.raceComparison;
            expect(rc).toHaveLength(3);
            expect(rc.find((r: any) => r.label === 'Human').expBudget).toBe(1100);
            expect(rc.find((r: any) => r.label === 'Selkie').freeGrants[0]).toContain('Hydromancer');
            expect(rc.find((r: any) => r.label === 'Demon Wi').freeGrants[0]).toContain('Saboteur');

            // 3. Niche concept ("intimidating grappling cook") finds relevant classes/abilities via reverse graph
            const niche = await call({
                action: 'creation_status',
                buildGoal: 'intimidating grappling cook',
            });
            const nicheGoal = niche.data.buildPlanner.goalRecommendations;
            expect(nicheGoal.tier1Candidates.some((c: any) => c.slug === 'culinarian')).toBe(true);
            expect(nicheGoal.detectedIntent.matchedKeywords).toContain('grapple');

            // 4. BFS multi-stage roadmap for a Tier 3 class
            const t3Class = (await import('../../../src/content/lyrian-catalog.js')).getLyrianCatalog()
                .classes.find((c) => c.tier === 3)!;
            const roadmapRes = await call({
                action: 'creation_status',
                targetClass: t3Class.slug,
            });
            const roadmap = roadmapRes.data.buildPlanner.targetClassPlan.roadmap;
            expect(roadmap.found).toBe(true);
            expect(roadmap.targetClass.slug).toBe(t3Class.slug);
            expect(Array.isArray(roadmap.milestones)).toBe(true);

            // 5. Proficiency overlap & action economy check on planClasses
            const overlap = await call({
                action: 'creation_status',
                planClasses: [
                    { class: 'fighter', level: 4 },
                    { class: 'acolyte', level: 4 },
                ],
                detail: 'full',
            });
            expect(overlap.data.buildPlanner.classSplitPlan.proficiencies.overlaps.some(
                (o: any) => o.proficiency === 'Light Armor' || o.proficiency === 'Shields',
            )).toBe(true);
            expect(overlap.data.buildPlanner.classSplitPlan.statsPlan.derivedPreview).toBeDefined();
            expect(overlap.data.buildPlanner.classSplitPlan.equipmentPlan.items.length).toBeGreaterThan(0);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 6. Step 6 Equipment: Burden, Storage Zones (combat/pack/mount/airship),
    //    Containers, Add/Remove/Move/Clear, Armor Preview & Commit Parity
    // ═══════════════════════════════════════════════════════════════════════
    describe('Step 6 equipment: burden, storage zones, containers, and cart editing', () => {
        async function advanceToEquipment() {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'chimera', playerChoice: 'Chimera' });
            await call({ action: 'creation_step', draftId, step: 'race_detail', ancestry: 'catfolk', playerChoice: 'Catfolk' });
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Confirmed' });
            await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'rich-parents', confirmStep: true, playerChoice: 'Rich Parents (+3000 Clim)' });
            await call({ action: 'creation_step', draftId, step: 'classes', confirmStep: true, playerChoice: 'Done classes' });
            const toEq = await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Done skills' });
            return { draftId: draftId as string, startStep: toEq };
        }

        it('tracks Combat Burden accurately for unequipped combat items, moving kits/items to pack/mount/airship, and container warnings', async () => {
            const { draftId, startStep } = await advanceToEquipment();
            expect(startStep.data.step).toBe('equipment');
            expect(startStep.data.options.starterContainers.some((c: any) => c.slug === 'backpack')).toBe(true);
            expect(startStep.data.options.starterContainers.some((c: any) => c.slug === 'adventurer-s-kit')).toBe(true);
            expect(startStep.data.options.storageZones).toHaveLength(4);

            // 1. Add 3x Cat Elixir in 'combat' (unequipped belt potions STILL count toward Combat Burden = 3!)
            const addPotions = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                addItem: 'cat-elixir',
                quantity: 3,
                playerChoice: 'Buy 3 Cat Elixirs for combat belt',
            });
            expect(addPotions.isError).toBeFalsy();
            expect(addPotions.data.draftSummary.budgets.combatBurden).toBe(3);
            expect(addPotions.data.draftSummary.budgets.climSpent).toBe(600);

            // 2. Partial remove: drop 1 Cat Elixir -> 2 remain, +200 Clim refunded, Combat Burden drops to 2
            const removeOne = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                removeItem: 'cat-elixir',
                quantity: 1,
                playerChoice: 'Remove 1 Cat Elixir',
            });
            expect(removeOne.isError).toBeFalsy();
            expect(removeOne.data.draftSummary.budgets.combatBurden).toBe(2);
            expect(removeOne.data.draftSummary.budgets.climSpent).toBe(400);

            // 3. Add Camping Kit in combat (burden 2, kit usableInCombat: true)
            const addKit = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                addItem: 'camping-kit',
                playerChoice: 'Buy Camping Kit',
            });
            expect(addKit.isError).toBeFalsy();
            expect(addKit.data.draftSummary.budgets.combatBurden).toBe(4);
            expect(addKit.data.draftSummary.budgets.burdenSummary.kitStatuses[0]).toMatchObject({
                name: 'Camping Kit',
                zone: 'combat',
                usableInCombat: true,
                retrieveApCost: 0,
            });

            // 4. Move Camping Kit to 'pack' -> 0 Combat Burden, 4 AP retrieve, triggers missing-backpack warning!
            const stowKit = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                moveItem: 'camping-kit',
                storageZone: 'pack',
                playerChoice: 'Stow Camping Kit in backpack',
            });
            expect(stowKit.isError).toBeFalsy();
            expect(stowKit.data.draftSummary.budgets.combatBurden).toBe(2);
            expect(stowKit.data.draftSummary.budgets.burdenSummary.zones.pack.itemCount).toBe(1);
            expect(stowKit.data.draftSummary.budgets.burdenSummary.kitStatuses[0]).toMatchObject({
                name: 'Camping Kit',
                zone: 'pack',
                usableInCombat: false,
                retrieveApCost: 4,
            });
            expect(stowKit.data.draftSummary.budgets.containerWarnings.some((w: string) => w.includes('Backpack'))).toBe(true);

            // 5. Buy a Backpack (50 Clim, 0 Burden) -> clears missing-backpack warning!
            const addBackpack = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                addItem: 'backpack',
                playerChoice: 'Buy a Backpack for pack storage',
            });
            expect(addBackpack.isError).toBeFalsy();
            expect(addBackpack.data.draftSummary.budgets.containersOwned.hasBackpack).toBe(true);
            expect(addBackpack.data.draftSummary.budgets.containerWarnings.some((w: string) => w.includes('Backpack'))).toBe(false);

            // 6. Equip Medium Armor in combat -> updates live Derived Stats (Guard +2, Evasion -4, Init -2) & Combat Burden +2!
            const baseGuard = addBackpack.data.draftSummary.derivedStats.guard;
            const baseEvasion = addBackpack.data.draftSummary.derivedStats.evasion;
            const addArmor = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                addItem: 'armor--medium-',
                storageZone: 'combat',
                equipped: true,
                playerChoice: 'Buy and equip Medium Armor',
            });
            expect(addArmor.isError).toBeFalsy();
            expect(addArmor.data.draftSummary.budgets.combatBurden).toBe(4); // 2 elixirs + 2 armor
            expect(addArmor.data.draftSummary.derivedStats.guard).toBe(baseGuard + 2);
            expect(addArmor.data.draftSummary.derivedStats.evasion).toBe(baseEvasion - 4);

            // Cannot equip an item while moving it into 'pack'
            const badEquipInPack = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                moveItem: 'armor--medium-',
                storageZone: 'pack',
                equipped: true,
                playerChoice: 'Try equipping armor in backpack',
            });
            expect(badEquipInPack.isError).toBe(true);
            expect(badEquipInPack.data.message).toContain("Cannot equip");

            // 7. Commit and verify exact SQLite storage_zone, equipped, and Burden parity!
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Equipment finalized' });
            const committed = await call({
                action: 'creation_commit',
                draftId,
                playerConfirmedSheet: true,
                name: 'Packrat Ranger',
            });
            expect(committed.isError).toBeFalsy();
            expect(committed.data.burdenSummary.combatBurden).toBe(4);
            expect(committed.data.derivedStats.guard).toBe(baseGuard + 2);
            expect(committed.data.derivedStats.evasion).toBe(baseEvasion - 4);

            const inv = new InventoryRepository(getDb()).getInventoryWithDetails(committed.data.characterId);
            const persistedKit = inv.items.find((i) => i.item.name === 'Camping Kit')!;
            const persistedArmor = inv.items.find((i) => i.item.name === 'Armor (Medium)')!;
            const persistedElixir = inv.items.find((i) => i.item.name === 'Cat Elixir')!;
            expect(persistedKit.storageZone).toBe('pack');
            expect(persistedKit.equipped).toBe(false);
            expect(persistedArmor.storageZone).toBe('combat');
            expect(persistedArmor.equipped).toBe(true);
            expect(persistedElixir.storageZone).toBe('combat');
            expect(persistedElixir.quantity).toBe(2);

            // Engine burden summary on persisted SQLite rows matches draft & commit 100%!
            const dbBurden = computeLyrianBurdenSummary(
                inv.items.map((e) => ({
                    itemId: e.item.id,
                    name: e.item.name,
                    type: e.item.type,
                    quantity: e.quantity,
                    weight: e.item.weight,
                    storageZone: e.storageZone,
                    burden: e.item.burden,
                    isKit: e.item.isKit,
                    isMaterial: e.item.isMaterial,
                    properties: e.item.properties,
                })),
                10,
            );
            expect(dbBurden.combatBurden).toBe(committed.data.burdenSummary.combatBurden);
            expect(dbBurden.zones.pack.itemCount).toBe(1);
        });

        it('detects over-burdened (Rooted) state, supports mount/airship storage, and clearEquipment refunds all Clim', async () => {
            const { draftId } = await advanceToEquipment();

            // Buy 11x Cat Elixirs in combat -> Combat Burden 11 > 10 => OVER BURDENED (Rooted)!
            const heavy = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                addItem: 'cat-elixir',
                quantity: 11,
                storageZone: 'combat',
                playerChoice: 'Buy 11 Cat Elixirs',
            });
            expect(heavy.isError).toBeFalsy();
            expect(heavy.data.draftSummary.budgets.overBurdenLimit).toBe(true);
            expect(heavy.data.draftSummary.budgets.burdenSummary.appliesRooted).toBe(true);
            expect(heavy.data.draftSummary.budgets.containerWarnings.some((w: string) => w.includes('ROOTED'))).toBe(true);

            // Buy a Mule and move Elixirs to 'mount' -> drops Combat Burden to 0, clears Rooted & mount warnings!
            await call({ action: 'creation_step', draftId, step: 'equipment', addItem: 'mule', playerChoice: 'Buy Mule' });
            const stowed = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                moveItem: 'cat-elixir',
                storageZone: 'mount',
                playerChoice: 'Put extra Elixirs in Mule saddlebags',
            });
            expect(stowed.isError).toBeFalsy();
            expect(stowed.data.draftSummary.budgets.combatBurden).toBe(0);
            expect(stowed.data.draftSummary.budgets.overBurdenLimit).toBe(false);
            expect(stowed.data.draftSummary.budgets.containersOwned.hasMount).toBe(true);
            expect(stowed.data.draftSummary.budgets.containerWarnings).toHaveLength(0);

            // clearEquipment wipes cart & refunds 100% of Clim
            const cleared = await call({
                action: 'creation_step',
                draftId,
                step: 'equipment',
                clearEquipment: true,
                playerChoice: 'Start equipment cart over',
            });
            expect(cleared.isError).toBeFalsy();
            expect(cleared.data.draftSummary.equipment).toHaveLength(0);
            expect(cleared.data.draftSummary.budgets.climSpent).toBe(0);
            expect(cleared.data.draftSummary.budgets.climRemaining).toBe(6000);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 7. Ground-truth v0.13.3 completeness:
    //    - Proficiencies (race, class KA, training BTs)
    //    - Breakthrough choices & stat/skill effects
    //    - Free class grants & discounts (House Wi, Gnome, Selkie, Pigfolk, Sheepfolk->Aetherie)
    //    - Step 5 skill sources (Demon +5 vs weapon, Rogue +10, Skill/Universal Training)
    //    - Hybrids (Faerie-Chimera, Human-Chimera forfeiting +100 EXP) & Mixed Demon House
    //    - Sorcerer mastery pick, Ryujin Celestial Dragon Dark/Holy, Fighter +5 HP / Arcanist +2 Mana / Merchant +1 Burden
    //    - Equipment material mods (Silver, Mycelite -1 burden, Direhide, base template untouched)
    //    - Step 7 pre-commit unspent budget checklist & canon gender locks (Yuki-Onna, Oni+Large Specimen)
    // ═══════════════════════════════════════════════════════════════════════
    describe('v0.13.3 rules parity: proficiencies, free grants, hybrids, choices, passives, mods, checklist & gender locks', () => {
        it('Human weapon/language proficiencies, Fighter 5 picks (+5 HP), Breakthrough choices, and Step 7 checklist', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'human', playerChoice: 'Human' });
            await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                humanMainStat: 'power',
                humanSubStat: 'reason',
                raceWeaponProf: 'Katana',
                raceLanguageChoice: 'Sylvan',
                playerChoice: 'Human Power/Reason, Katana prof, Sylvan language',
            });
            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            const derived = await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Confirm stats' });
            const baseMaxHp = derived.data.draftSummary.derivedStats.maxHp;

            // Missing choice on Secondary Stat Training must reject with clear error
            const missingChoice = await call({
                action: 'creation_step',
                draftId,
                step: 'breakthroughs',
                addBreakthrough: 'secondary-stat-training',
                playerChoice: 'Secondary stat training',
            });
            expect(missingChoice.isError).toBe(true);
            expect(missingChoice.data.message).toContain('btSubStat');

            // Add Secondary Stat Training (+1 awareness), Skill Training (+1 athletics), Weapon Training (Bow),
            // Elemental Affinity (fire), and Divine's Chosen (Kari) — total 200+25+25+150+0 = 400 (300 pool + 100 Human bonus)
            const bt1 = await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'secondary-stat-training', btSubStat: 'awareness', playerChoice: 'Awareness +1' });
            expect(bt1.isError).toBeFalsy();
            const bt2 = await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'skill-training', btChoice: 'athletics', playerChoice: 'Skill Training athletics' });
            expect(bt2.isError).toBeFalsy();
            const bt3 = await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'weapon-training', btChoice: 'Bow', playerChoice: 'Weapon Training Bow' });
            expect(bt3.isError).toBeFalsy();
            const bt4 = await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'elemental-affinity', btChoice: 'fire', playerChoice: 'Elemental Affinity fire' });
            expect(bt4.isError).toBeFalsy();
            const bt5 = await call({ action: 'creation_step', draftId, step: 'breakthroughs', addBreakthrough: 'divine-s-chosen', btChoice: 'Kari', confirmStep: true, playerChoice: 'Worship Kari' });
            expect(bt5.isError).toBeFalsy();
            expect(bt5.data.draftSummary.effectiveSubStats.awareness).toBe(SUB_ARRAY.awareness + 1);
            expect(bt5.data.draftSummary.elementalMasteries).toContain('fire');
            expect(bt5.data.draftSummary.divineChosen).toBe('Kari');

            // Unlock Fighter with 5 weapon picks -> +5 Max HP passive + Light/Medium/Shields armor profs
            const fighter = await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'fighter',
                targetLevel: 0,
                proficiencyPicks: ['Longsword', 'Axes', 'Polearms', 'Thrown', 'Crossbow'],
                playerChoice: 'Unlock Fighter with 5 picks',
            });
            expect(fighter.isError).toBeFalsy();
            expect(fighter.data.draftSummary.derivedStats.maxHp).toBe(baseMaxHp + 5);
            expect(fighter.data.draftSummary.weaponProficiencies).toEqual(expect.arrayContaining(['Katana', 'Bow', 'Longsword', 'Axes', 'Polearms', 'Thrown', 'Crossbow']));
            expect(fighter.data.draftSummary.armorProficiencies).toEqual(expect.arrayContaining(['Light Armor', 'Medium Armor', 'Shields']));

            // Also unlock Arcanist (0, overrideRequirements since Arcanist is T2 needing Mage/Sorcerer mastered) -> +2 Max Mana passive
            const manaBefore = fighter.data.draftSummary.derivedStats.maxMana;
            const arcanist = await call({
                action: 'creation_step',
                draftId,
                step: 'classes',
                unlockClass: 'arcanist',
                targetLevel: 0,
                overrideRequirements: true,
                confirmStep: true,
                playerChoice: 'Unlock Arcanist (GM override for T2 passive test)',
            });
            expect(arcanist.isError).toBeFalsy();
            expect(arcanist.data.draftSummary.derivedStats.maxMana).toBe(manaBefore + 2);

            // Step 5: Skill Training (+1) adds to pool (10 + 1 = 11)
            expect(arcanist.data.options.skillPointsFromBreakthroughs).toBe(1);
            expect(arcanist.data.options.skillPointsTotal).toBe(11);

            await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Proceed' });
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Proceed' });

            // Step 7 review checklist surfaces unspent Class EXP, IP, Skill Points, and Clim (non-blocking)
            const nameRes = await call({ action: 'creation_step', draftId, step: 'review', name: 'Aldric', playerChoice: 'Aldric' });
            expect(nameRes.data.options.reviewChecklist.allBudgetsSpent).toBe(false);
            expect(nameRes.data.options.reviewChecklist.warnings.some((w: string) => w.includes('unspent Class EXP'))).toBe(true);
            expect(nameRes.data.options.reviewChecklist.warnings.some((w: string) => w.includes('unspent Skill Point'))).toBe(true);
            expect(nameRes.data.options.reviewChecklist.warnings.some((w: string) => w.includes('unspent Clim'))).toBe(true);

            const committed = await call({ action: 'creation_commit', draftId, playerConfirmedSheet: true });
            expect(committed.isError).toBeFalsy();
            expect(committed.data.character.weaponProficiencies).toEqual(expect.arrayContaining(['Katana', 'Bow', 'Longsword']));
            expect(committed.data.character.armorProficiencies).toEqual(expect.arrayContaining(['Light Armor', 'Medium Armor', 'Shields']));
            expect(committed.data.character.languages).toEqual(expect.arrayContaining(['Common', 'Sylvan']));
            expect(committed.data.character.elementalMasteries).toContain('fire');
            expect(committed.data.character.maxHp).toBe(baseMaxHp + 5);
            expect(committed.data.character.maxMana).toBe(manaBefore + 2);
        });

        it('Selkie free Hydromancer (level 1, 0 EXP/IP/SC) and Pigfolk free Merchant (+1 Burden) + Sheepfolk -> Aetherie (-100 EXP & waived reqs)', async () => {
            // 1. Selkie -> Hydromancer L1 free (0 EXP, 0 IP, 0 SC)
            const { data: { draftId: selkieId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'race', primaryRace: 'fae', playerChoice: 'Fae' });
            const selkieDetail = await call({ action: 'creation_step', draftId: selkieId, step: 'race_detail', ancestry: 'selkie', playerChoice: 'Selkie' });
            expect(selkieDetail.isError).toBeFalsy();
            expect(selkieDetail.data.draftSummary.classes).toEqual([
                expect.objectContaining({ slug: 'hydromancer', isFreeGrant: true, freeLevel: 1, targetLevel: 1 }),
            ]);
            expect(selkieDetail.data.draftSummary.budgets.classExpSpent).toBe(0);
            expect(selkieDetail.data.draftSummary.budgets.ipSpentOnClasses).toBe(0);
            expect(selkieDetail.data.draftSummary.budgets.projectedSpiritCore).toBe(0);
            await call({ action: 'creation_step', draftId: selkieId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'breakthroughs', confirmStep: true, playerChoice: 'Skip' });
            // Cannot remove a free racial class grant
            const removeFree = await call({ action: 'creation_step', draftId: selkieId, step: 'classes', removeClass: 'hydromancer', playerChoice: 'Remove free class' });
            expect(removeFree.isError).toBe(true);
            await call({ action: 'creation_step', draftId: selkieId, step: 'classes', confirmStep: true, playerChoice: 'Done' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'skills', confirmStep: true, playerChoice: 'Done' });
            await call({ action: 'creation_step', draftId: selkieId, step: 'equipment', confirmStep: true, playerChoice: 'Done' });
            const selkieCommit = await call({ action: 'creation_commit', draftId: selkieId, playerConfirmedSheet: true, name: 'Selkie Tide' });
            expect(selkieCommit.isError).toBeFalsy();
            expect(selkieCommit.data.character.spiritCore).toBe(0);
            expect(selkieCommit.data.character.exp).toBe(1000);
            expect(selkieCommit.data.character.interludePoints).toBe(3);

            // 2. Pigfolk -> Merchant free (+1 Burden Limit = 11)
            const { data: { draftId: pigId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: pigId, step: 'race', primaryRace: 'chimera', playerChoice: 'Chimera' });
            const pigDetail = await call({ action: 'creation_step', draftId: pigId, step: 'race_detail', ancestry: 'pigfolk', playerChoice: 'Pigfolk' });
            expect(pigDetail.data.draftSummary.classes.some((c: any) => c.slug === 'merchant' && c.isFreeGrant)).toBe(true);
            expect(pigDetail.data.draftSummary.budgets.burdenLimit).toBe(11);

            // 3. Sheepfolk -> Aetherie (-100 EXP discount + waives requirements)
            const { data: { draftId: sheepId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'race', primaryRace: 'chimera', playerChoice: 'Chimera' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'race_detail', ancestry: 'sheepfolk', playerChoice: 'Sheepfolk' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            await call({ action: 'creation_step', draftId: sheepId, step: 'breakthroughs', confirmStep: true, playerChoice: 'Skip' });
            const aethRes = await call({ action: 'creation_step', draftId: sheepId, step: 'classes', unlockClass: 'aetherie', targetLevel: 0, playerChoice: 'Unlock Aetherie' });
            expect(aethRes.isError).toBeFalsy();
            expect(aethRes.data.draftSummary.budgets.classExpSpent).toBe(100); // Tier 2 (200) - 100 discount = 100!
        });

        it('Demon Mixed House auto-locks 100-EXP BT, grants both house abilities & free Saboteur, and +5 clan skills vs weapon prof', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', primaryRace: 'demon', playerChoice: 'Demon' });
            const detail = await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                demonHouse: 'wi',
                demonHouse2: 'd',
                demonClanPerk: 'skills',
                playerChoice: 'Mixed House Wi + D with +5 clan skills',
            });
            expect(detail.isError).toBeFalsy();
            // Auto-locked Mixed House BT (100 EXP) + free Saboteur class (from House Wi)
            expect(detail.data.draftSummary.breakthroughs.some((b: any) => b.slug === 'mixed-house--demon-' && b.locked === true && b.cost === 100)).toBe(true);
            expect(detail.data.draftSummary.classes.some((c: any) => c.slug === 'saboteur' && c.isFreeGrant === true)).toBe(true);
            expect(detail.data.draftSummary.budgets.skillPointsFromDemonClan).toBe(5);
            expect(detail.data.draftSummary.budgets.skillPointsTotal).toBe(15);

            await call({ action: 'creation_step', draftId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            // Cannot manually remove locked Mixed House BT
            const removeLocked = await call({ action: 'creation_step', draftId, step: 'breakthroughs', removeBreakthrough: 'mixed-house--demon-', playerChoice: 'Remove' });
            expect(removeLocked.isError).toBe(true);
            await call({ action: 'creation_step', draftId, step: 'breakthroughs', confirmStep: true, playerChoice: 'Done' });
            // Add Rogue (grants +10 KA skill points: 5 Roguecraft + 5 Flex!)
            const rogue = await call({ action: 'creation_step', draftId, step: 'classes', unlockClass: 'rogue', targetLevel: 0, confirmStep: true, playerChoice: 'Unlock Rogue' });
            expect(rogue.isError).toBeFalsy();
            expect(rogue.data.options.skillPointsFromClassKeyAbilities).toBe(10);
            expect(rogue.data.options.skillPointsTotal).toBe(25); // 10 personal + 5 Demon + 10 Rogue KA
            await call({ action: 'creation_step', draftId, step: 'skills', confirmStep: true, playerChoice: 'Done' });
            await call({ action: 'creation_step', draftId, step: 'equipment', confirmStep: true, playerChoice: 'Done' });
            const committed = await call({ action: 'creation_commit', draftId, playerConfirmedSheet: true, name: 'Mixed Demon' });
            expect(committed.isError).toBeFalsy();
            expect(committed.data.character.knownSpells).toEqual(expect.arrayContaining(['Presence Concealment', 'Mana Burst']));
        });

        it('Human-Chimera hybrid keeps stats/weapon prof, forfeits +100 Bonus EXP, and auto-locks 200-EXP BT', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', hybridType: 'human-chimera', primaryRace: 'human', playerChoice: 'Human-Chimera hybrid' });
            const detail = await call({
                action: 'creation_step',
                draftId,
                step: 'race_detail',
                ancestry: 'catfolk',
                humanMainStat: 'agility',
                humanSubStat: 'cunning',
                raceWeaponProf: 'Light Swords',
                playerChoice: 'Half Catfolk, Agility/Cunning, Light Swords',
            });
            expect(detail.isError).toBeFalsy();
            expect(detail.data.draftSummary.budgets.humanBonusExpTotal).toBe(0); // Forfeited!
            expect(detail.data.draftSummary.breakthroughs.some((b: any) => b.slug === 'human-chimera-hybrid--race-' && b.locked === true && b.cost === 200)).toBe(true);
            expect(detail.data.draftSummary.weaponProficiencies).toContain('Light Swords');
            expect(detail.data.draftSummary.statBonusSources.some((s: any) => s.source === 'Human Versatility' && s.stat === 'agility')).toBe(true);
        });

        it('Faerie-Chimera hybrid accepts opposite-pool ancestry and auto-locks 200-EXP BT', async () => {
            const { data: { draftId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId, step: 'race', hybridType: 'faerie-chimera', primaryRace: 'fae', playerChoice: 'Faerie-Chimera (Fae primary)' });
            const detail = await call({ action: 'creation_step', draftId, step: 'race_detail', ancestry: 'catfolk', playerChoice: 'Catfolk ancestry' });
            expect(detail.isError).toBeFalsy();
            expect(detail.data.draftSummary.breakthroughs.some((b: any) => b.slug === 'faerie-chimera-hybrid--race-' && b.locked === true && b.cost === 200)).toBe(true);
        });

        it('Sorcerer mastered elemental pick, Ryujin Celestial Dragon Dark/Holy, and Equipment material mods (without mutating base template)', async () => {
            // 1. Ryujin + Celestial Dragon (Dark)
            const { data: { draftId: rId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: rId, step: 'race', primaryRace: 'youkai', playerChoice: 'Youkai' });
            await call({ action: 'creation_step', draftId: rId, step: 'race_detail', ancestry: 'ryujin', elementalMastery: 'fire', playerChoice: 'Ryujin fire' });
            await call({ action: 'creation_step', draftId: rId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId: rId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId: rId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            const cd = await call({
                action: 'creation_step',
                draftId: rId,
                step: 'breakthroughs',
                addBreakthrough: 'celestial-dragon--ryujin-',
                btChoice: 'dark',
                confirmStep: true,
                playerChoice: 'Celestial Dragon choosing Dark',
            });
            expect(cd.isError).toBeFalsy();
            expect(cd.data.draftSummary.elementalMastery).toBe('dark');
            expect(cd.data.draftSummary.elementalMasteries).toContain('dark');

            // Master Sorcerer (800 EXP) with extra elemental pick (lightning) + fixed arcane
            const sorc = await call({
                action: 'creation_step',
                draftId: rId,
                step: 'classes',
                unlockClass: 'sorcerer',
                targetLevel: 7,
                heartChoice: 'reason',
                soulChoice: 'power',
                elementalPicks: ['lightning'],
                confirmStep: true,
                playerChoice: 'Master Sorcerer with Lightning mastery',
            });
            expect(sorc.isError).toBeFalsy();
            expect(sorc.data.draftSummary.elementalMasteries).toEqual(expect.arrayContaining(['dark', 'arcane', 'lightning']));

            await call({ action: 'creation_step', draftId: rId, step: 'skills', confirmStep: true, playerChoice: 'Done' });

            // Equipment mod: Two-Handed Axe (1000c, burden 2) + Mycelite (1550c, burden -1 -> min 1)
            const modAdd = await call({
                action: 'creation_step',
                draftId: rId,
                step: 'equipment',
                addItem: 'axe--two-handed-',
                modId: 'mycelite',
                confirmStep: true,
                playerChoice: 'Buy Mycelite Two-Handed Axe',
            });
            expect(modAdd.isError).toBeFalsy();
            expect(modAdd.data.draftSummary.budgets.climSpent).toBe(2550);
            expect(modAdd.data.draftSummary.budgets.combatBurden).toBe(1);

            const committed = await call({ action: 'creation_commit', draftId: rId, playerConfirmedSheet: true, name: 'Ryujin Sorc' });
            expect(committed.isError).toBeFalsy();
            const db = getDb();
            const inv = new InventoryRepository(db).getInventoryWithDetails(committed.data.characterId);
            const modAxe = inv.items.find((i) => i.item.name === 'Axe (Two-Handed) (Mycelite)')!;
            expect(modAxe).toBeDefined();
            expect(modAxe.item.value).toBe(2550);
            expect(modAxe.item.weight).toBe(1);
            // Base catalog template row must NOT be mutated
            const baseAxe = db.prepare(`SELECT name, value FROM items WHERE id = ?`).get('lyrian-axe--two-handed-') as any;
            expect(baseAxe.name).toBe('Axe (Two-Handed)');
            expect(baseAxe.value).toBe(1000);
        });

        it('enforces canon gender locks (Yuki-Onna Female, Oni + Large Specimen Male)', async () => {
            // 1. Yuki-Onna -> Female
            const { data: { draftId: yId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: yId, step: 'race', primaryRace: 'youkai', playerChoice: 'Youkai' });
            await call({ action: 'creation_step', draftId: yId, step: 'race_detail', ancestry: 'yuki-onna', playerChoice: 'Yuki-Onna' });
            await call({ action: 'creation_step', draftId: yId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId: yId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId: yId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            await call({ action: 'creation_step', draftId: yId, step: 'breakthroughs', confirmStep: true, playerChoice: 'Skip' });
            await call({ action: 'creation_step', draftId: yId, step: 'classes', confirmStep: true, playerChoice: 'Skip' });
            await call({ action: 'creation_step', draftId: yId, step: 'skills', confirmStep: true, playerChoice: 'Skip' });
            await call({ action: 'creation_step', draftId: yId, step: 'equipment', confirmStep: true, playerChoice: 'Skip' });
            const badGender = await call({ action: 'creation_step', draftId: yId, step: 'review', name: 'Yuki', gender: 'Male', playerChoice: 'Male' });
            expect(badGender.isError).toBe(true);
            expect(badGender.data.message).toContain('Female');
            const okGender = await call({ action: 'creation_step', draftId: yId, step: 'review', name: 'Yuki', gender: 'Female', playerChoice: 'Female' });
            expect(okGender.isError).toBeFalsy();

            // 2. Oni + Large Specimen -> Male
            const { data: { draftId: oId } } = await call({ action: 'creation_start' });
            await call({ action: 'creation_step', draftId: oId, step: 'race', primaryRace: 'youkai', playerChoice: 'Youkai' });
            await call({ action: 'creation_step', draftId: oId, step: 'race_detail', ancestry: 'oni', playerChoice: 'Oni' });
            await call({ action: 'creation_step', draftId: oId, step: 'main_stats', mainStats: MAIN_ARRAY, playerChoice: 'Main' });
            await call({ action: 'creation_step', draftId: oId, step: 'sub_stats', subStats: SUB_ARRAY, playerChoice: 'Sub' });
            await call({ action: 'creation_step', draftId: oId, step: 'derived_review', confirmStats: true, playerChoice: 'Ok' });
            const ls = await call({ action: 'creation_step', draftId: oId, step: 'breakthroughs', addBreakthrough: 'large-specimen--nio--bullfolk--bearfolk-or-male-oni-', confirmStep: true, playerChoice: 'Large Specimen' });
            expect(ls.isError).toBeFalsy();
            await call({ action: 'creation_step', draftId: oId, step: 'classes', confirmStep: true, playerChoice: 'Skip' });
            await call({ action: 'creation_step', draftId: oId, step: 'skills', confirmStep: true, playerChoice: 'Skip' });
            await call({ action: 'creation_step', draftId: oId, step: 'equipment', confirmStep: true, playerChoice: 'Skip' });
            const badOni = await call({ action: 'creation_step', draftId: oId, step: 'review', name: 'Big Oni', gender: 'Female', playerChoice: 'Female' });
            expect(badOni.isError).toBe(true);
            expect(badOni.data.message).toContain('Male');
        });
    });
});
