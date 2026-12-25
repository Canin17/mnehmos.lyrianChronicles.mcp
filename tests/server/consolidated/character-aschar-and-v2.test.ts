import { closeDb, getDb } from '../../../src/storage/index.js';
import { handleCharacterManage } from '../../../src/server/consolidated/character-manage.js';
import { ASCHAR_FORMAT, ASCHAR_VERSION } from '../../../src/server/utils/aschar-adapter.js';
import { DISCORD_COMPONENTS_V2_FLAG } from '../../../src/server/utils/discord-components.js';
import { DISCORD_SHEET_V2_TABS } from '../../../src/server/utils/discord-sheet-v2.js';

const ctx = { sessionId: 'aschar-v2-handler-test', worldId: '' };

function extractJson(text: string): any {
    const match = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    return match ? JSON.parse(match[1]) : JSON.parse(text);
}

async function charCall(args: Record<string, unknown>): Promise<any> {
    return extractJson((await handleCharacterManage(args, ctx)).content[0].text);
}

describe('character_manage .aschar.json bridge + Components V2 discord_sheet', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
    });

    afterAll(() => {
        closeDb();
    });

    it('imports a Clio .aschar.json character, builds V2 sheets for all 5 tabs, and exports back to .aschar.json', async () => {
        const clioJson = JSON.stringify({
            format: ASCHAR_FORMAT,
            version: ASCHAR_VERSION,
            exportedAt: '2026-12-25T10:00:00.000Z',
            app: 'clio-characterbuilder',
            character: {
                vaultId: 'char_1794114201113_vdyc8p',
                name: 'Lyra Dawn',
                race: {
                    primaryRaceId: 'chimera',
                    primaryRaceName: 'Chimera',
                    ancestryId: 'bearfolk',
                    ancestryName: 'Bearfolk',
                    elementalMastery: 'earth',
                },
                effectiveMainStats: { power: 5, focus: 3, agility: 4, toughness: 5 },
                effectiveSubStats: { fitness: 5, cunning: 2, reason: 3, awareness: 5, presence: 1 },
                classes: [
                    {
                        classId: 'fighter',
                        name: 'Fighter',
                        tier: 1,
                        levels: 5,
                        levelBonuses: [{ level: 5, type: 'sub', statKey: 'fitness' }],
                    },
                ],
                breakthroughs: [
                    { breakthroughId: 'racial-flight', name: 'Racial Flight', cost: 200, fromCreationPool: true },
                ],
                skills: {
                    Athletics: { points: 4, expertise: [{ name: 'Climbing', points: 4 }] },
                },
                inventory: [
                    {
                        itemId: 'iron-shortsword',
                        name: 'Iron Shortsword',
                        qty: 1,
                        cost: 150,
                        burden: 1,
                        equipped: true,
                        materialBonus: { material: 'Aegis Iron', effects: { dr: { earth: 4 } } },
                    },
                ],
                proficiencies: {
                    weapons: ['Swords'],
                    armor: ['Medium Armor'],
                    languages: ['Common'],
                },
                totalExp: 1000,
                clim: 2850,
                portraitUrl: 'https://cdn.example.com/lyra.png',
            },
        });

        const imported = await charCall({
            action: 'import_aschar',
            aschar: clioJson,
            ownerDiscordId: '149123456789012345',
            ownerDiscordName: 'Canin',
        });

        expect(imported.success).toBe(true);
        expect(imported.name).toBe('Lyra Dawn');
        expect(imported.importedCounts).toEqual({ classes: 1, breakthroughs: 1, items: 1 });
        expect(imported.audit.sourceVaultId).toBe('char_1794114201113_vdyc8p');
        expect(imported.discordSheetV2.flags).toBe(DISCORD_COMPONENTS_V2_FLAG);
        expect(imported.discordSheetV2.data.hasPortrait).toBe(true);
        expect(imported.discordSheetV2.data.elementalDr).toEqual({ Earth: 4 });

        const charId = imported.characterId as string;

        // Every V2 tab renders cleanly through discord_sheet
        for (const v2Tab of DISCORD_SHEET_V2_TABS) {
            const sheetRes = await charCall({
                action: 'discord_sheet',
                characterId: charId,
                v2Tab,
            });
            expect(sheetRes.success).toBe(true);
            expect(sheetRes.v2Tab).toBe(v2Tab);
            expect(sheetRes.discordSheetV2.flags).toBe(DISCORD_COMPONENTS_V2_FLAG);
            expect(sheetRes.discordSheetV2.data.tab).toBe(v2Tab);
            // Legacy v1 payload stays present & valid alongside V2
            expect(sheetRes.discordSheet.embeds).toHaveLength(1);
        }

        // Export back to .aschar.json for clio.angelssword.com/characterbuilder/vault.html
        const exported = await charCall({ action: 'export_aschar', characterId: charId });
        expect(exported.success).toBe(true);
        expect(exported.format).toBe(ASCHAR_FORMAT);
        expect(exported.version).toBe(ASCHAR_VERSION);
        expect(exported.filename).toBe('lyra-dawn.aschar.json');
        expect(exported.aschar.character.mcpCharacterId).toBe(charId);
        expect(exported.aschar.character.skills.Athletics).toEqual({
            points: 4,
            expertise: [{ name: 'Climbing', points: 4 }],
        });
        expect(exported.aschar.character.proficiencies.weapons).toContain('Swords');
    });

    it('rejects malformed .aschar.json payloads cleanly without writing partial rows', async () => {
        const bad = await charCall({ action: 'import_aschar', aschar: '{"not":"a character"}' });
        expect(bad.error).toBeTruthy();
        const listed = await charCall({ action: 'list' });
        expect(listed.characters ?? []).toHaveLength(0);
    });
});
