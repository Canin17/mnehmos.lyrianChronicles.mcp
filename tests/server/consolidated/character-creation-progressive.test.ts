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
});
