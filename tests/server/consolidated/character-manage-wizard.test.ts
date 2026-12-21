/**
 * CW-A1 — Discord Character Creation Wizard support on character_manage:
 *
 *   1. Demon Clans as sub-races: `primaryRace: 'demon'` accepts any canon
 *      race.clans entry (Aerial Mages / Magical Artillery / Saboteurs) in
 *      `subrace`/`ancestry` on create/update/wizard_submit, case/slug
 *      insensitive; the canonical slug persists and the Discord sheet
 *      renders "Demon (Saboteurs)" like "Youkai (Kitsune)". Human stays
 *      sub-race-less; existing pairing errors are preserved.
 *   2. `wizard_options` (aliases creation_wizard_options /
 *      char_wizard_options): the compact ZERO-description catalog — 5
 *      races, sub-races by race slug (Demon carries the 3 clans), canon
 *      stat arrays + wizard stat codes, the 21 main skills grouped
 *      FIT->CUN->RSN->AWR->PRS (A-Z within group), the 28 Tier-1 classes
 *      (A-Z) with unlock costs + the parsed Heart/Soul step picks, and
 *      the starting budget.
 *   3. `discord_wizard` (aliases create_wizard / char_wizard /
 *      new_character_wizard): the CHARACTER_WIZARD_JSON payload
 *      (version 1 + the same options + owner/initial-name passthrough).
 *   4. `wizard_submit` (aliases submit_wizard / create_from_wizard): one
 *      all-or-nothing unit of work — Lyrian creation + class unlocks +
 *      ladder steps to internal level 0-7, returning the live 9-tab
 *      CHARACTER_SHEET_JSON sheet payload; any failure rolls back to
 *      ZERO character rows.
 *   5. The top-level inputSchema declares subrace/classes/initialName so
 *      withSession never strips them.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` —
 * vitest globals are configured.
 */
import { handleCharacterManage, CharacterManageTool } from '../../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../../src/storage/index.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { withErrorFlag } from '../../../src/utils/tool-response.js';

function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

const ctx = { sessionId: 'cw-a1-creation-wizard' };

async function call(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleCharacterManage(args, ctx)).content[0].text);
}

/** The registered path: atomic Unit-of-Work + the error flag, so a failed
 *  wizard_submit rolls back and the failure is observable (isError). */
async function callAtomic(args: Record<string, unknown>): Promise<{ isError?: boolean; payload: any }> {
    const response = await atomic(async () =>
        withErrorFlag(await handleCharacterManage(args, ctx)),
    );
    return {
        isError: response.isError,
        payload: extractJson(response.content[0].text),
    };
}

/** Canon creation stat arrays (rulebook: main [5,4,4,3], sub [5,4,3,2,1]). */
const BASE_MAIN = { power: 3, focus: 4, agility: 5, toughness: 4 };
const BASE_SUB = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

/** A Demon Saboteur wizard_submit fixture (subrace aliases ancestry). */
const WIZARD_SUBMIT = {
    name: 'Saboteur Wizard',
    primaryRace: 'demon',
    subrace: 'saboteurs',
    mainStats: BASE_MAIN,
    subStats: BASE_SUB,
    skills: { stealth: 3 },
};

describe('character_manage — Discord creation wizard (CW-A1)', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    afterAll(() => {
        closeDb();
    });

    // ═══════════════════════════════════════════════════════════════════
    // 1 · Demon Clans as sub-races
    // ═══════════════════════════════════════════════════════════════════
    describe('Demon Clans as sub-races', () => {
        it('create accepts a Demon clan via subrace and persists the canonical slug', async () => {
            const data = await call({
                action: 'create',
                name: 'Clan Saboteur',
                primaryRace: 'demon',
                subrace: 'saboteurs',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.success).toBe(true);
            expect(data.ancestry).toBe('saboteurs');
            const row = new CharacterRepository(getDb()).findById(data.id)!;
            expect((row as any).ancestry).toBe('saboteurs');
            expect(row.race).toBe('Demon');
            expect((row as any).primaryRace).toBe('demon');
        });

        it('matches Demon clans case/slug-insensitively and canonicalizes the slug', async () => {
            const cases: Array<[string, string]> = [
                ['Aerial Mages', 'aerial-mages'],
                ['aerial-mages', 'aerial-mages'],
                ['AERIAL MAGES', 'aerial-mages'],
                ['Magical Artillery', 'magical-artillery'],
                ['magical-artillery', 'magical-artillery'],
                ['Saboteurs', 'saboteurs'],
            ];
            for (const [query, slug] of cases) {
                const data = await call({
                    action: 'create',
                    name: `Clan ${slug} ${query}`,
                    primaryRace: 'Demon',
                    subrace: query,
                    mainStats: BASE_MAIN,
                    subStats: BASE_SUB,
                });
                expect(data.success, query).toBe(true);
                expect(data.ancestry, query).toBe(slug);
            }
        });

        it('create accepts a Demon clan via ancestry (subrace is an alias)', async () => {
            const data = await call({
                action: 'create',
                name: 'Ancestry Clan Hero',
                primaryRace: 'demon',
                ancestry: 'aerial mages',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.success).toBe(true);
            expect(data.ancestry).toBe('aerial-mages');
        });

        it('update accepts subrace (and ancestry) for a Demon character', async () => {
            const created = await call({
                action: 'create',
                name: 'Clan Switcher',
                primaryRace: 'demon',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(created.success).toBe(true);
            expect(created.ancestry).toBeUndefined();

            const viaSubrace = await call({
                action: 'update',
                characterId: created.id,
                subrace: 'aerial-mages',
            });
            expect(viaSubrace.success).toBe(true);
            expect(viaSubrace.ancestry).toBe('aerial-mages');

            const viaAncestry = await call({
                action: 'update',
                characterId: created.id,
                ancestry: 'magical-artillery',
            });
            expect(viaAncestry.success).toBe(true);
            expect(viaAncestry.ancestry).toBe('magical-artillery');

            const row = new CharacterRepository(getDb()).findById(created.id)!;
            expect((row as any).ancestry).toBe('magical-artillery');
        });

        it('discord_sheet renders Demon (Saboteurs) like Youkai (Kitsune)', async () => {
            const demon = await call({
                action: 'create',
                name: 'Sheet Clan Demon',
                primaryRace: 'demon',
                subrace: 'saboteurs',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            const youkai = await call({
                action: 'create',
                name: 'Sheet Kitsune Youkai',
                primaryRace: 'youkai',
                ancestry: 'Kitsune',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            const demonSheet = await call({ action: 'discord_sheet', characterId: demon.id });
            expect(demonSheet.discordSheet.embeds[0].description).toContain('Demon (Saboteurs)');
            const youkaiSheet = await call({ action: 'discord_sheet', characterId: youkai.id });
            expect(youkaiSheet.discordSheet.embeds[0].description).toContain('Youkai (Kitsune)');
        });

        it('rejects non-clan ancestries for Demon and Demon clans for other races', async () => {
            const kitsuneOnDemon = await call({
                action: 'create',
                name: 'Bad Pairing Demon',
                primaryRace: 'demon',
                ancestry: 'Kitsune',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(kitsuneOnDemon.error).toBe(true);
            expect(kitsuneOnDemon.message).toMatch(/belongs to youkai/);

            const saboteurOnChimera = await call({
                action: 'create',
                name: 'Bad Pairing Chimera',
                primaryRace: 'chimera',
                ancestry: 'Saboteurs',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(saboteurOnChimera.error).toBe(true);
            expect(saboteurOnChimera.message).toMatch(/not a canon ancestry/);
        });

        it('keeps Human sub-race-less (rejects any ancestry/subrace)', async () => {
            const data = await call({
                action: 'create',
                name: 'Human No Clan',
                primaryRace: 'human',
                humanStatBonuses: ['Power', 'Fitness'],
                subrace: 'saboteurs',
                mainStats: BASE_MAIN,
                subStats: BASE_SUB,
            });
            expect(data.error).toBe(true);
            expect(data.message).toMatch(/not a canon ancestry/);
        });
    });

    // ═══════════════════════════════════════════════════════════════════
    // 2 · wizard_options
    // ═══════════════════════════════════════════════════════════════════
    describe('action: wizard_options', () => {
        async function wizardOptions(): Promise<any> {
            const data = await call({ action: 'wizard_options' });
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('wizard_options');
            return data.options;
        }

        it('returns the versioned compact catalog', async () => {
            const options = await wizardOptions();
            expect(options.version).toBe(1);
        });

        it('lists the 5 races sorted A-Z with hasSubraces/needsHumanBonuses flags', async () => {
            const options = await wizardOptions();
            expect(options.races.map((r: any) => r.name))
                .toEqual(['Chimera', 'Demon', 'Fae', 'Human', 'Youkai']);
            expect(options.races.map((r: any) => r.slug))
                .toEqual(['chimera', 'demon', 'fae', 'human', 'youkai']);
            for (const race of options.races) {
                expect(Object.keys(race).sort())
                    .toEqual(['hasSubraces', 'name', 'needsHumanBonuses', 'slug']);
            }
            // Human is the only choice-bonus race; the only sub-race-less one.
            const human = options.races.find((r: any) => r.slug === 'human');
            expect(human.needsHumanBonuses).toBe(true);
            expect(human.hasSubraces).toBe(false);
            for (const race of options.races) {
                if (race.slug !== 'human') {
                    expect(race.needsHumanBonuses, race.slug).toBe(false);
                }
            }
            // Demon hasSubraces via its clans; the ancestry races via rows.
            for (const slug of ['chimera', 'demon', 'fae', 'youkai']) {
                expect(options.races.find((r: any) => r.slug === slug).hasSubraces, slug).toBe(true);
            }
        });

        it('groups sub-races by race slug, sorted A-Z; Demon carries the 3 clans', async () => {
            const options = await wizardOptions();
            expect(Object.keys(options.subracesByRace).sort())
                .toEqual(['chimera', 'demon', 'fae', 'human', 'youkai']);
            expect(options.subracesByRace.demon).toEqual([
                { slug: 'aerial-mages', name: 'Aerial Mages' },
                { slug: 'magical-artillery', name: 'Magical Artillery' },
                { slug: 'saboteurs', name: 'Saboteurs' },
            ]);
            expect(options.subracesByRace.human).toEqual([]);
            expect(options.subracesByRace.chimera).toHaveLength(20);
            expect(options.subracesByRace.fae).toHaveLength(13);
            expect(options.subracesByRace.youkai).toHaveLength(11);
            for (const [slug, list] of Object.entries(options.subracesByRace) as Array<[string, any[]]>) {
                const names = list.map((s) => s.name);
                expect(names, slug).toEqual([...names].sort((a, b) => a.localeCompare(b)));
                for (const sub of list) {
                    expect(Object.keys(sub).sort()).toEqual(['name', 'slug']);
                }
            }
        });

        it('carries the canon stat arrays + the wizard stat codes', async () => {
            const options = await wizardOptions();
            expect(options.mainStats).toEqual(['pow', 'foc', 'agi', 'tou']);
            expect(options.mainStatArray).toEqual([5, 4, 4, 3]);
            expect(options.subStats).toEqual(['fit', 'cun', 'rsn', 'awr', 'prs']);
            expect(options.subStatArray).toEqual([5, 4, 3, 2, 1]);
            expect(options.startingSkillPoints).toBe(10);
        });

        it('lists the 21 main skills grouped FIT->CUN->RSN->AWR->PRS, A-Z within each group', async () => {
            const options = await wizardOptions();
            expect(options.skills).toHaveLength(21);
            expect(options.skills.map((s: any) => s.subStat)).toEqual([
                'fitness', 'fitness',
                'cunning', 'cunning', 'cunning',
                'reason', 'reason', 'reason', 'reason', 'reason',
                'reason', 'reason', 'reason', 'reason',
                'awareness', 'awareness', 'awareness', 'awareness',
                'presence', 'presence', 'presence',
            ]);
            const namesOf = (subStat: string) =>
                options.skills.filter((s: any) => s.subStat === subStat).map((s: any) => s.name);
            expect(namesOf('fitness')).toEqual(['Athletics', 'Riding']);
            expect(namesOf('cunning')).toEqual(['Deception', 'Roguecraft', 'Stealth']);
            expect(namesOf('reason')).toEqual([
                'Appraise', 'Artifice', 'Common Knowledge', 'Flight', 'History',
                'Linguistics', 'Magic', 'Medicine', 'Religion',
            ]);
            expect(namesOf('awareness')).toEqual(['Animal Husbandry', 'Insight', 'Perception', 'Survival']);
            expect(namesOf('presence')).toEqual(['Art', 'Intimidation', 'Negotiation']);
            for (const skill of options.skills) {
                expect(Object.keys(skill).sort()).toEqual(['id', 'name', 'subStat']);
            }
        });

        it('lists the 28 Tier-1 classes sorted A-Z with unlock costs + Heart/Soul options', async () => {
            const options = await wizardOptions();
            expect(options.tier1Classes).toHaveLength(28);
            expect(options.tier1Classes.map((c: any) => c.name)).toEqual([
                'Acolyte', 'Adventurer', 'Alchemist', 'Armorsmith', 'Artificer',
                'Blacksmith', 'Carpenter', 'Cavalier', 'Culinarian', 'Cultivator',
                'Farmer', 'Fighter', 'Forager', 'Idol', 'Mage', 'Maid',
                'Manifestor', 'Martial Artist', 'Medic', 'Merchant', 'Mime',
                'Miner', 'Pierrot', 'Ranger', 'Rogue', 'Sorcerer', 'Transmuter',
                'Vampire',
            ]);
            for (const klass of options.tier1Classes) {
                expect(Object.keys(klass).sort()).toEqual([
                    'heartOptions', 'ladderLength', 'name', 'slug', 'soulOptions',
                    'stepExp', 'tier', 'unlockExp', 'unlockIp',
                ]);
                expect(klass.tier, klass.slug).toBe(1);
                expect(klass.unlockExp, klass.slug).toBe(100);
                expect(klass.unlockIp, klass.slug).toBe(1);
                expect(klass.stepExp, klass.slug).toBe(100);
                expect(klass.ladderLength, klass.slug).toBe(7);
            }
            const bySlug = (slug: string) =>
                options.tier1Classes.find((c: any) => c.slug === slug);
            // Forced single-option steps yield EMPTY pick lists (the engine
            // applies them without asking); multi-option steps list the
            // parsed choices in stat-name order.
            expect(bySlug('acolyte').heartOptions).toEqual([]); // +1 Presence, forced
            expect(bySlug('acolyte').soulOptions).toEqual(['power', 'toughness']);
            expect(bySlug('adventurer').heartOptions)
                .toEqual(['fitness', 'cunning', 'reason', 'awareness', 'presence']);
            expect(bySlug('adventurer').soulOptions).toEqual(['power', 'focus', 'agility', 'toughness']);
            expect(bySlug('fighter').heartOptions).toEqual([]); // +1 Fitness, forced
            expect(bySlug('fighter').soulOptions).toEqual(['power', 'focus', 'agility', 'toughness']);
        });

        it('carries the starting budget', async () => {
            const options = await wizardOptions();
            expect(options.startingBudget).toEqual({
                exp: 1000, ip: 3, clim: 3000, breakthroughExp: 300,
            });
        });

        it('has ZERO description fields', async () => {
            const options = await wizardOptions();
            const serialized = JSON.stringify(options);
            expect(serialized).not.toContain('description');
            expect(serialized).not.toContain('flavor');
        });

        it('accepts the creation_wizard_options / char_wizard_options aliases', async () => {
            const viaAlias = await call({ action: 'creation_wizard_options' });
            expect(viaAlias.success).toBe(true);
            expect(viaAlias.actionType).toBe('wizard_options');
            expect(viaAlias._fuzzyMatch).toBeDefined();
            const viaOther = await call({ action: 'char_wizard_options' });
            expect(viaOther.success).toBe(true);
            expect(viaOther.actionType).toBe('wizard_options');
        });
    });

    // ═══════════════════════════════════════════════════════════════════
    // 3 · discord_wizard
    // ═══════════════════════════════════════════════════════════════════
    describe('action: discord_wizard', () => {
        it('emits CHARACTER_WIZARD_JSON with version 1 + the options catalog', async () => {
            const response = await handleCharacterManage({ action: 'discord_wizard' }, ctx);
            expect(response.content[0].text).toContain('CHARACTER_WIZARD_JSON');
            const parsed = extractJson(response.content[0].text);
            expect(parsed.success).toBe(true);
            expect(parsed.actionType).toBe('discord_wizard');
            expect(parsed.discordWizard.version).toBe(1);
            expect(parsed.message).toBe('Opened the interactive Lyrian character creation wizard.');

            const optionsCall = await call({ action: 'wizard_options' });
            expect(parsed.discordWizard.options).toEqual(optionsCall.options);
        });

        it('passes initialName/ownerDiscordId/ownerDiscordName through', async () => {
            const parsed = await call({
                action: 'discord_wizard',
                initialName: 'New Hero',
                ownerDiscordId: '149123456789012345',
                ownerDiscordName: 'Canin',
            });
            expect(parsed.discordWizard.initialName).toBe('New Hero');
            expect(parsed.discordWizard.ownerDiscordId).toBe('149123456789012345');
            expect(parsed.discordWizard.ownerDiscordName).toBe('Canin');
        });

        it('accepts the create_wizard / char_wizard / new_character_wizard aliases', async () => {
            for (const alias of ['create_wizard', 'char_wizard', 'new_character_wizard']) {
                const parsed = await call({ action: alias });
                expect(parsed.success, alias).toBe(true);
                expect(parsed.actionType, alias).toBe('discord_wizard');
                expect(parsed._fuzzyMatch, alias).toBeDefined();
            }
        });
    });

    // ═══════════════════════════════════════════════════════════════════
    // 4 · wizard_submit
    // ═══════════════════════════════════════════════════════════════════
    describe('action: wizard_submit', () => {
        it('creates the PC, masters a class and returns the live sheet (CHARACTER_SHEET_JSON)', async () => {
            const { isError, payload } = await callAtomic({
                ...WIZARD_SUBMIT,
                action: 'wizard_submit',
                background: 'Fort Caen saboteur',
                classes: [
                    { class: 'fighter', targetLevel: 7, skillChoice: { athletics: 5 }, soulChoice: 'Toughness' },
                    { class: 'rogue', targetLevel: 0 },
                ],
                ownerDiscordId: '149123456789012345',
                ownerDiscordName: 'Canin',
            });
            expect(isError).toBeUndefined();
            expect(payload.success).toBe(true);
            expect(payload.actionType).toBe('wizard_submit');
            expect(payload.characterId).toBeDefined();
            expect(payload.character.name).toBe('Saboteur Wizard');
            expect(payload.character.ancestry).toBe('saboteurs');
            expect(payload.character.race).toBe('Demon');
            expect(payload.character.ownerDiscordId).toBe('149123456789012345');
            expect(payload.character.ownerDiscordName).toBe('Canin');
            expect(payload.classesApplied).toEqual([
                { class: 'fighter', targetLevel: 7 },
                { class: 'rogue', targetLevel: 0 },
            ]);

            // Racial + Heart/Soul picks applied through the ladder:
            // Demon +1 Power (main), Demon +1 Reason (sub),
            // Fighter Heart +1 Fitness (forced single option),
            // Fighter Soul +1 Toughness (declared pick).
            expect(payload.character.mainStats.power).toBe(4);
            expect(payload.character.mainStats.toughness).toBe(5);
            expect(payload.character.subStats.fitness).toBe(6);
            expect(payload.character.subStats.reason).toBe(4);

            // Budget: 1000 creation EXP - 100 Fighter unlock - 700 Fighter
            // ladder - 100 Rogue unlock = 100 EXP; IP 3 - 2 unlocks = 1.
            expect(payload.character.exp).toBe(100);
            expect(payload.character.spiritCore).toBe(900);
            expect(payload.character.interludePoints).toBe(1);

            // The live 9-tab sheet: Fighter Mastered (7/7 -> display 8/8),
            // Rogue unlocked at internal level 0.
            const sheet = payload.discordSheet;
            const rows = sheet.data.classes;
            const fighter = rows.find((c: any) => c.classId === 'fighter');
            expect(fighter.internalLevel).toBe(7);
            expect(fighter.mastered).toBe(true);
            expect(fighter.displayLevel).toBe(8);
            expect(fighter.displayMaxLevel).toBe(8);
            const rogue = rows.find((c: any) => c.classId === 'rogue');
            expect(rogue.internalLevel).toBe(0);
            expect(rogue.mastered).toBe(false);
            expect(sheet.embeds[0].footer.text).toContain('Player: @Canin');
            expect(payload.derivedStats).toBeDefined();
            expect(payload.message).toContain('Saboteur Wizard');

            // The persisted row matches the response.
            const row = new CharacterRepository(getDb()).findById(payload.characterId)!;
            expect((row as any).ancestry).toBe('saboteurs');
            expect((row as any).ownerDiscordId).toBe('149123456789012345');
            expect((row as any).ownerDiscordName).toBe('Canin');
        });

        it('rollback: an invalid class leaves ZERO character rows', async () => {
            const { isError, payload } = await callAtomic({
                ...WIZARD_SUBMIT,
                action: 'wizard_submit',
                classes: [{ class: 'not-a-class', targetLevel: 0 }],
            });
            expect(isError).toBe(true);
            expect(payload.error).toBe(true);
            expect(payload.message).toContain('not-a-class');
            const db = getDb();
            expect(new CharacterRepository(db).findAll()).toHaveLength(0);
            expect(db.prepare('SELECT COUNT(*) AS n FROM character_classes').get()).toEqual({ n: 0 });
        });

        it('rollback: over-budget leveling leaves ZERO character rows', async () => {
            // Two classes to Mastered = 2 x 800 EXP > the 1000 creation pool.
            const { isError, payload } = await callAtomic({
                ...WIZARD_SUBMIT,
                action: 'wizard_submit',
                classes: [
                    { class: 'fighter', targetLevel: 7, skillChoice: { athletics: 5 }, soulChoice: 'Toughness' },
                    { class: 'mage', targetLevel: 7, skillChoice: { magic: 5 }, soulChoice: 'Power' },
                ],
            });
            expect(isError).toBe(true);
            expect(payload.message).toMatch(/Not enough EXP/);
            const db = getDb();
            expect(new CharacterRepository(db).findAll()).toHaveLength(0);
            expect(db.prepare('SELECT COUNT(*) AS n FROM character_classes').get()).toEqual({ n: 0 });
        });

        it('accepts the submit_wizard / create_from_wizard aliases', async () => {
            const viaSubmit = await call({ ...WIZARD_SUBMIT, action: 'submit_wizard' });
            expect(viaSubmit.success).toBe(true);
            expect(viaSubmit.actionType).toBe('wizard_submit');
            expect(viaSubmit._fuzzyMatch).toBeDefined();
            const viaCreate = await call({
                ...WIZARD_SUBMIT,
                action: 'create_from_wizard',
                name: 'Alias Wizard Two',
            });
            expect(viaCreate.success).toBe(true);
            expect(viaCreate.actionType).toBe('wizard_submit');
        });
    });

    // ═══════════════════════════════════════════════════════════════════
    // 5 · registration surfaces
    // ═══════════════════════════════════════════════════════════════════
    describe('registration surfaces', () => {
        it('declares subrace / classes / initialName on the top-level inputSchema (withSession stripping)', () => {
            const parsed = CharacterManageTool.inputSchema.parse({
                action: 'wizard_submit',
                name: 'Schema Probe',
                primaryRace: 'demon',
                subrace: 'saboteurs',
                classes: [{
                    class: 'fighter', targetLevel: 7,
                    skillChoice: { athletics: 5 }, heartChoice: 'Fitness', soulChoice: 'Toughness',
                }],
                initialName: 'Probe',
            });
            expect(parsed.subrace).toBe('saboteurs');
            expect(parsed.classes).toHaveLength(1);
            expect((parsed.classes as any[])[0].targetLevel).toBe(7);
            expect(parsed.initialName).toBe('Probe');
        });

        it('tool description routes interactive Discord creation to discord_wizard', () => {
            const description = CharacterManageTool.description;
            expect(description).toContain('discord_wizard');
            expect(description).toContain('wizard_options');
            expect(description).toContain('wizard_submit');
            expect(description).toContain('create a new character interactively in Discord');
            expect(description).toContain('submit_wizard/create_from_wizard->wizard_submit');
        });
    });
});