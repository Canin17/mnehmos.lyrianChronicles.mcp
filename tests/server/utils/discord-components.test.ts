/**
 * Chunk P6 — shared Discord component validator: the 50035 guard.
 *
 * Discord rejects a whole message with HTTP 400 50035
 * COMPONENT_CUSTOM_ID_DUPLICATED when two components share a custom_id
 * (the sheet's Refresh button once collided with the select menu — fix
 * 5ea9fe5). These tests pin assertUniqueDiscordCustomIds: duplicate /
 * empty / oversized custom_id rejection, the valid 2-row sheet
 * acceptance, the row/button/option limits, and the builder wiring pin
 * (a colliding payload throws inside buildDiscordSheetPayload instead of
 * at Discord post time).
 */
import {
    assertUniqueDiscordCustomIds,
    DISCORD_COMPONENT_LIMITS,
    type DiscordActionRowLike,
} from '../../../src/server/utils/discord-components.js';
import {
    buildDiscordSheetPayload,
    DISCORD_SHEET_VIEWS,
    type DiscordSheetCharacter,
} from '../../../src/server/utils/discord-sheet.js';

const button = (custom_id: string) => ({ type: 2 as const, custom_id });
const select = (custom_id: string, optionCount: number) => ({
    type: 3 as const,
    custom_id,
    options: Array.from({ length: optionCount }, (_, i) => ({
        label: `Opt ${i}`,
        value: `v${i}`,
    })),
});

describe('assertUniqueDiscordCustomIds', () => {
    it('pins the verified Discord API limits', () => {
        expect(DISCORD_COMPONENT_LIMITS).toEqual({
            customId: 100,
            actionRows: 5,
            buttonsPerRow: 5,
            selectOptions: 25,
        });
    });

    it('accepts a valid 2-row sheet (select row + button row)', () => {
        const rows: DiscordActionRowLike[] = [
            {
                type: 1,
                components: [select('lyrian_sheet:char-1:overview:0', 9)],
            },
            {
                type: 1,
                components: [
                    button('lyrian_sheet:char-1:overview:0:refresh'),
                    button('lyrian_sheet:char-1:combat:0'),
                ],
            },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).not.toThrow();
    });

    it('rejects a duplicate custom_id across rows, naming it (50035)', () => {
        const rows: DiscordActionRowLike[] = [
            { type: 1, components: [button('dup_id')] },
            { type: 1, components: [button('dup_id'), button('other')] },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/dup_id/);
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/50035/);
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(
            /row 0 component 0 and row 1 component 0/,
        );
    });

    it('rejects a duplicate custom_id within the same row', () => {
        const rows: DiscordActionRowLike[] = [
            { type: 1, components: [button('twin'), button('twin')] },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/twin/);
    });

    it('rejects a custom_id longer than 100 chars', () => {
        const rows: DiscordActionRowLike[] = [
            { type: 1, components: [button('x'.repeat(101))] },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/101 chars/);
    });

    it('accepts a custom_id of exactly 100 chars', () => {
        const rows: DiscordActionRowLike[] = [
            { type: 1, components: [button('y'.repeat(100))] },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).not.toThrow();
    });

    it('rejects empty and missing custom_ids', () => {
        expect(() =>
            assertUniqueDiscordCustomIds([
                { type: 1, components: [button('')] },
            ]),
        ).toThrow(/empty custom_id/);
        expect(() =>
            assertUniqueDiscordCustomIds([
                { type: 1, components: [{ type: 2 }] },
            ]),
        ).toThrow(/empty custom_id/);
    });

    it('enforces the 5-action-row limit', () => {
        const rows: DiscordActionRowLike[] = Array.from({ length: 6 }, (_, i) => ({
            type: 1,
            components: [button(`row_btn_${i}`)],
        }));
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/6 action rows/);
    });

    it('enforces the 5-buttons-per-row limit', () => {
        const rows: DiscordActionRowLike[] = [
            {
                type: 1,
                components: Array.from({ length: 6 }, (_, i) =>
                    button(`btn_${i}`),
                ),
            },
        ];
        expect(() => assertUniqueDiscordCustomIds(rows)).toThrow(/6 buttons/);
    });

    it('enforces the 25-option limit per select menu', () => {
        expect(() =>
            assertUniqueDiscordCustomIds([
                { type: 1, components: [select('fat_select', 26)] },
            ]),
        ).toThrow(/26 options/);
        // 25 is the cap, not over it.
        expect(() =>
            assertUniqueDiscordCustomIds([
                { type: 1, components: [select('fat_select', 25)] },
            ]),
        ).not.toThrow();
    });
});

describe('buildDiscordSheetPayload wiring', () => {
    const CHARACTER: DiscordSheetCharacter = {
        id: 'd28f6a4e-3f5e-4c1a-9b7a-8e5f4c3d2a1b',
        name: 'Rana',
        primaryRace: 'Human',
        hp: 30,
        maxHp: 40,
    };

    it('validates the sheet components on every view before returning', () => {
        for (const view of DISCORD_SHEET_VIEWS) {
            const payload = buildDiscordSheetPayload(CHARACTER, {}, [], { view });
            expect(() =>
                assertUniqueDiscordCustomIds(payload.components),
            ).not.toThrow();
        }
    });

    it('throws inside the builder when the Refresh fallback would duplicate the select custom_id', () => {
        // Combat view, 77-char id: the base customId is 99 chars (fits), but
        // the ':refresh' (107) and ':r' (101) suffixes both overflow 100, so
        // the builder's fallback reuses the base id — duplicating the select
        // menu's id, the exact 50035 shape. At 76 chars ':r' lands on 100
        // and stays unique. (An 80-char id never gets this far: the Combat
        // button's encode throws RangeError at 102 first.)
        expect(() =>
            buildDiscordSheetPayload(
                { ...CHARACTER, id: 'a'.repeat(77) },
                {},
                [],
                { view: 'combat' },
            ),
        ).toThrow(/50035/);
        expect(() =>
            buildDiscordSheetPayload(
                { ...CHARACTER, id: 'a'.repeat(76) },
                {},
                [],
                { view: 'combat' },
            ),
        ).not.toThrow();
    });
});