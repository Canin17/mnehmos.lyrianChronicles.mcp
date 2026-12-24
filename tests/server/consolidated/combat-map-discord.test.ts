/**
 * BM-A3 — combat_map Discord battle-map wiring:
 * discord_map / set_background / regen_background.
 *
 * Covers:
 * - the COMBAT_MAP_JSON discordBattleMap payload (valid shape, character
 *   token enrichment, module battle_map auto-detect with the gm_only /
 *   local-path hard guards, revealed-scene preference, generated default),
 * - background persistence + version bumping (set_background full replace,
 *   regen_background fresh seed + url clear + tokens/terrain preservation),
 * - unit-of-work rollback restoring the prior background (row + engine),
 * - the withSession top-level inputSchema declarations (the BM-A1 stripping
 *   pitfall) and the action aliases,
 * - pre-BM-A3 action backwards compatibility.
 */
import { handleCombatMap, CombatMapTool } from '../../../src/server/consolidated/combat-map.js';
import { handleCombatManage } from '../../../src/server/consolidated/combat-manage.js';
import { clearCombatState, resolveCombatEngine } from '../../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../../src/storage/index.js';
import { EncounterRepository } from '../../../src/storage/repos/encounter.repo.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';
import { WorldRepository } from '../../../src/storage/repos/world.repo.js';
import { SceneRepository } from '../../../src/storage/repos/scene.repo.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { randomUUID } from 'crypto';
import { FIXED_TIMESTAMP, FIXED_TIMESTAMP_2 } from '../../fixtures.js';
import type { Character } from '../../../src/schema/character.js';

// Force test mode
process.env.NODE_ENV = 'test';

const BASE_CTX = { sessionId: `bm-a3-test-${randomUUID()}` };

function parseMapResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_MAP_JSON\n([\s\S]*?)\nCOMBAT_MAP_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function parseManageResult(result: { content: Array<{ type: string; text: string }> }) {
    const text = result.content[0].text;
    const jsonMatch = text.match(/<!-- COMBAT_MANAGE_JSON\n([\s\S]*?)\nCOMBAT_MANAGE_JSON -->/);
    return jsonMatch ? JSON.parse(jsonMatch[1]) : null;
}

function mapBackgroundRow(encounterId: string): Record<string, unknown> | null {
    const row = new EncounterRepository(getDb()).findById(encounterId);
    return row?.map_background ? JSON.parse(row.map_background) : null;
}

// Module asset fixtures (M1 ModuleAssetSchema): player battle maps require
// triggerHint + contextForLlm; gm_only assets do not.
const PLAYER_MAP = {
    id: 'map-player', module: 'fort-caen', name: 'Fort Caen Gatehouse Map',
    kind: 'battle_map', audience: 'player',
    source: 'https://cdn.lyrian/maps/fort-caen-gatehouse.png',
    triggerHint: 'Combat at the gatehouse',
    contextForLlm: 'The fort gatehouse seen from above'
};
const GM_MAP = {
    id: 'map-gm', module: 'fort-caen', name: 'Labeled GM Map',
    kind: 'battle_map', audience: 'gm_only',
    source: 'https://cdn.lyrian/maps/fort-caen-gm.png'
};
const LOCAL_PLAYER_MAP = {
    id: 'map-local', module: 'fort-caen', name: 'Local Player Map',
    kind: 'battle_map', audience: 'player',
    source: 'assets/fort-caen/local.png',
    triggerHint: 'Combat', contextForLlm: 'Local map'
};

/**
 * One world, two scenes: an OLDER REVEALED scene carrying the guard gauntlet
 * (gm_only + local-path + player map-old) and a NEWER UNREVEALED scene
 * carrying map-new. The world fallback must pick map-old (revealed beats
 * unrevealed; player beats gm_only/local-path); the sceneId param must pick
 * map-new even unrevealed.
 */
function seedBmWorld(): void {
    const db = getDb();
    new WorldRepository(db).create({
        id: 'bm-world', name: 'BM A3 World', seed: 'bm-a3', width: 10, height: 10,
        createdAt: FIXED_TIMESTAMP, updatedAt: FIXED_TIMESTAMP
    });
    new SceneRepository(db).create({
        id: 'bm-scene-old', worldId: 'bm-world', title: 'Gatehouse Fight',
        narration: 'The party reaches the fort gatehouse.',
        participants: ['hero-1'],
        createdAt: FIXED_TIMESTAMP,
        engineState: {
            disclosure: { revealed: true, revealedSecrets: [] },
            assets: [GM_MAP, LOCAL_PLAYER_MAP, { ...PLAYER_MAP, id: 'map-old', source: 'https://cdn.lyrian/maps/old.png' }]
        }
    });
    new SceneRepository(db).create({
        id: 'bm-scene-new', worldId: 'bm-world', title: 'Vault Heist',
        narration: 'Later that night — the vault.',
        participants: ['hero-1'],
        createdAt: FIXED_TIMESTAMP_2,
        engineState: {
            disclosure: { revealed: false, revealedSecrets: [] },
            assets: [{ ...PLAYER_MAP, id: 'map-new', source: 'https://cdn.lyrian/maps/new.png' }]
        }
    });
}

describe('combat_map discord battle map (BM-A3)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM scenes');
        db.exec('DELETE FROM worlds');
        db.exec('DELETE FROM world_snapshots');
        db.exec('DELETE FROM characters');
        clearCombatState();

        const result = await handleCombatManage({
            action: 'create',
            seed: `bm-a3-${randomUUID().slice(0, 8)}`,
            participants: [
                {
                    id: 'hero-1',
                    name: 'Test Hero',
                    initiativeBonus: 10,
                    hp: 30,
                    maxHp: 30,
                    isEnemy: false,
                    position: { x: 5, y: 5 }
                },
                {
                    id: 'goblin-1',
                    name: 'Goblin',
                    initiativeBonus: 1,
                    hp: 7,
                    maxHp: 7,
                    isEnemy: true,
                    position: { x: 15, y: 15 }
                }
            ],
            terrain: {
                obstacles: ['10,10', '10,11', '11,10'],
                water: ['3,3', '3,4', '4,3']
            }
        }, BASE_CTX);
        encounterId = parseManageResult(result).encounterId;
    });

    describe('tool definition', () => {
        it('declares the BM-A3 fields on the top-level inputSchema (withSession stripping)', () => {
            const mapArgs = CombatMapTool.inputSchema.parse({
                action: 'discord_map',
                encounterId: 'enc-1',
                showLegend: false,
                sceneId: 'bm-scene-old'
            });
            expect(mapArgs.showLegend).toBe(false);
            expect(mapArgs.sceneId).toBe('bm-scene-old');

            const bgArgs = CombatMapTool.inputSchema.parse({
                action: 'set_background',
                encounterId: 'enc-1',
                source: 'module',
                url: 'https://cdn.lyrian/maps/x.png',
                assetId: 'map-x',
                prompt: 'p',
                biome: 'boreal',
                seed: 's'
            });
            expect(bgArgs.source).toBe('module');
            expect(bgArgs.url).toBe('https://cdn.lyrian/maps/x.png');
            expect(bgArgs.assetId).toBe('map-x');
            expect(bgArgs.prompt).toBe('p');
            expect(bgArgs.biome).toBe('boreal');
            expect(bgArgs.seed).toBe('s');
        });

        it('lists the new actions and aliases in the description', () => {
            for (const token of ['discord_map', 'set_background', 'regen_background', 'discord', 'visual_map', 'battlemap', 'map_background', 'use_map', 'regen_map', 'new_map']) {
                expect(CombatMapTool.description).toContain(token);
            }
        });

        it('pins the consumer-guidance prose the engine ships (A4)', () => {
            // A4: this prose was rewritten five times (4293fed, 9a937ef,
            // f93f518, c8c1c7d, 4ce4059) without a content pin. Pin the two
            // consumer-facing instructions: the regen bullet in the tool
            // description and the prompt-field describe on both background
            // actions.
            expect(CombatMapTool.description).toContain('Regenerate the background when players want');
            for (const action of ['set_background', 'regen_background']) {
                const schema = CombatMapTool.actionSchemas[action].schema as {
                    shape: Record<string, { description?: string | undefined }>
                };
                expect(schema.shape.prompt?.description).toContain('Do not add grid lines or tokens');
            }
        });
    });

    describe('discord_map', () => {
        it('builds a valid COMBAT_MAP_JSON discordBattleMap payload', async () => {
            const result = await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX);
            const data = parseMapResult(result);
            expect(data.success).toBe(true);
            expect(data.actionType).toBe('discord_map');
            expect(typeof data.message).toBe('string');
            // A4: the delivery instruction the Discord consumer follows.
            expect(data.message).toContain('Post the discordBattleMap payload in the COMBAT_MAP_JSON block to Discord');
            expect(result.content[0].text).toContain('<!-- COMBAT_MAP_JSON');

            const payload = data.discordBattleMap;
            // BM-A5 bumped the contract to 3 (the overlays array); BM-A4 was
            // 2 (token-inspector row + healthBand + elevationFt); the test
            // pins the CURRENT version.
            expect(payload.version).toBe(3);
            expect(payload.encounterId).toBe(encounterId);
            expect(payload.grid.cellFeet).toBe(5);
            expect(payload.tokens.map((t: { id: string }) => t.id).sort()).toEqual(['goblin-1', 'hero-1']);
            expect(payload.embed.image.url).toBe('attachment://battlemap.png');
            // BM-A4: row 0 = the token-inspector select menu, row 1 = buttons
            // (BM-A5 dropped the New Map/regen button).
            expect(payload.components).toHaveLength(2);
            const inspector = payload.components[0].components[0];
            expect(inspector.type).toBe(3);
            expect(inspector.custom_id).toBe(`lyrian_map:${encounterId}:inspect`);
            expect(payload.components[1].components.map((b: { custom_id: string }) => b.custom_id)).toEqual([
                `lyrian_map:${encounterId}:refresh`,
                `lyrian_map:${encounterId}:legend`
            ]);
        });

        it('enriches tokens with persisted character visuals (id match)', async () => {
            new CharacterRepository(getDb()).create({
                id: 'hero-1',
                name: 'Test Hero',
                stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
                hp: 30,
                maxHp: 30,
                ac: 15,
                level: 1,
                characterType: 'pc',
                ownerDiscordId: '481234567890123456',
                tokenImageUrl: 'https://cdn.lyrian/tokens/hero.png',
                tokenColor: '#3b82f6',
                tokenLabel: 'TH',
                createdAt: FIXED_TIMESTAMP,
                updatedAt: FIXED_TIMESTAMP
            } as Character);

            const data = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));
            const tokens = data.discordBattleMap.tokens;
            const hero = tokens.find((t: { id: string }) => t.id === 'hero-1');
            expect(hero.tokenImageUrl).toBe('https://cdn.lyrian/tokens/hero.png');
            expect(hero.tokenColor).toBe('#3b82f6');
            expect(hero.ownerDiscordId).toBe('481234567890123456');
            expect(hero.shortLabel).toBe('TH');
            // No character row for goblin-1 -> no enrichment, initials label.
            const goblin = tokens.find((t: { id: string }) => t.id === 'goblin-1');
            expect(goblin.tokenImageUrl).toBeUndefined();
            expect(goblin.shortLabel).toBe('GO');
        });

        it('auto-detects the latest REVEALED scene asset; gm_only/local maps never leak', async () => {
            seedBmWorld();
            const data = parseMapResult(await handleCombatMap({
                action: 'discord_map', encounterId
            }, { ...BASE_CTX, worldId: 'bm-world' }));

            expect(data.discordBattleMap.background).toEqual({
                source: 'module',
                url: 'https://cdn.lyrian/maps/old.png',
                assetId: 'map-old',
                version: 1
            });
            // Pinned on the encounter row too (stable identity across calls).
            expect(mapBackgroundRow(encounterId)).toEqual({
                source: 'module',
                url: 'https://cdn.lyrian/maps/old.png',
                assetId: 'map-old',
                version: 1
            });
        });

        it('sceneId param picks that scene even when unrevealed (world fallback skipped)', async () => {
            seedBmWorld();
            const data = parseMapResult(await handleCombatMap({
                action: 'discord_map', encounterId, sceneId: 'bm-scene-new'
            }, BASE_CTX));
            expect(data.discordBattleMap.background.assetId).toBe('map-new');
        });

        it('defaults to a generated background (inferred biome/prompt) when no scene asset exists', async () => {
            const data = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));
            const bg = data.discordBattleMap.background;
            expect(bg.source).toBe('generated');
            expect(bg.version).toBe(1);
            // The fixture terrain carries water tiles -> the swamp heuristic.
            expect(bg.biome).toBe('swamp');
            expect(bg.prompt).toContain('Lyrian Chronicles tactical battle map');
            expect(bg.prompt).toContain('encounter');
            // The prompt carries the negatives ("no grid lines, no tokens") itself;
            // the renderer overlays grid/tokens/labels, so the generator must not draw them.
            expect(bg.prompt).toContain('no grid lines');
            expect(bg.prompt).not.toContain('5ft grid');
            expect(mapBackgroundRow(encounterId)).toEqual(bg);
        });

        it('embeds the expanded legend by default and the compact one with showLegend: false', async () => {
            const expanded = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));
            expect(expanded.discordBattleMap.embed.description).toContain('[pc]');
            expect(expanded.discordBattleMap.embed.description).toContain('[enemy]');

            const compact = parseMapResult(await handleCombatMap({
                action: 'discord_map', encounterId, showLegend: false
            }, BASE_CTX));
            expect(compact.discordBattleMap.embed.description).not.toContain('[pc]');
            expect(compact.discordBattleMap.embed.description).toContain('Test Hero');
        });

        it('routes the aliases: discord / visual_map / battlemap', async () => {
            for (const alias of ['discord', 'visual_map', 'battlemap']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId }, BASE_CTX));
                expect(data.actionType).toBe('discord_map');
            }
        });

        it('a zero-token encounter builds clean with NO inspector row (B1)', async () => {
            // A concealed enemy is hidden from `tokens` — an encounter of
            // only concealed enemies is a zero-token map. The engine emitted
            // the inspector select unconditionally; the mirror's options
            // min(1) pin rejected the whole payload -> the map never posted.
            const created = parseManageResult(await handleCombatManage({
                action: 'create',
                seed: `bm-zero-${randomUUID().slice(0, 8)}`,
                participants: [{
                    id: 'ambusher',
                    name: 'Concealed Archer',
                    hp: 7,
                    maxHp: 7,
                    isEnemy: true,
                    presenceConcealed: true,
                    position: { x: 5, y: 5 }
                }]
            }, BASE_CTX));
            const zeroEncounterId = created.encounterId;
            const data = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId: zeroEncounterId }, BASE_CTX));
            expect(data.discordBattleMap.tokens).toHaveLength(0);
            expect(data.discordBattleMap.components).toHaveLength(1);
            const buttons = data.discordBattleMap.components[0].components as Array<{ type: number; custom_id: string }>;
            expect(buttons.map((b) => b.custom_id)).toEqual([
                `lyrian_map:${zeroEncounterId}:refresh`,
                `lyrian_map:${zeroEncounterId}:legend`,
            ]);
            expect(buttons.every((b) => b.type === 2)).toBe(true);
        });
    });

    describe('set_background', () => {
        it('persists and bumps the version (full identity replacement)', async () => {
            const first = parseMapResult(await handleCombatMap({
                action: 'set_background', encounterId, source: 'generated', biome: 'forest', prompt: 'misty forest'
            }, BASE_CTX));
            expect(first.actionType).toBe('set_background');
            expect(first.version).toBe(1);
            expect(first.discordBattleMap.background).toEqual({
                source: 'generated', biome: 'forest', prompt: 'misty forest', version: 1
            });
            expect(mapBackgroundRow(encounterId)).toEqual({
                source: 'generated', biome: 'forest', prompt: 'misty forest', version: 1
            });

            const second = parseMapResult(await handleCombatMap({
                action: 'set_background', encounterId, source: 'module',
                url: 'https://cdn.lyrian/maps/x.png', assetId: 'map-x'
            }, BASE_CTX));
            expect(second.version).toBe(2);
            // Full replacement: the generated prompt/biome do not survive.
            expect(second.discordBattleMap.background).toEqual({
                source: 'module', url: 'https://cdn.lyrian/maps/x.png', assetId: 'map-x', version: 2
            });
            expect(mapBackgroundRow(encounterId)).toEqual({
                source: 'module', url: 'https://cdn.lyrian/maps/x.png', assetId: 'map-x', version: 2
            });
        });

        it('routes the aliases: map_background / use_map', async () => {
            for (const alias of ['map_background', 'use_map']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId, source: 'procedural' }, BASE_CTX));
                expect(data.actionType).toBe('set_background');
            }
        });

        it('message: single period after the source note, no stale hint (E1/E4)', async () => {
            const mod = parseMapResult(await handleCombatMap({
                action: 'set_background', encounterId, source: 'module',
                url: 'https://cdn.lyrian/maps/y.png', assetId: 'map-y'
            }, BASE_CTX));
            expect(mod.message).toContain('(url/assetId recorded). The discordBattleMap payload');
            const gen = parseMapResult(await handleCombatMap({
                action: 'set_background', encounterId, source: 'generated', prompt: 'p', biome: 'forest'
            }, BASE_CTX));
            expect(gen.message).toContain('(consumers regenerate from prompt/biome/seed). The discordBattleMap payload');
            const proc = parseMapResult(await handleCombatMap({
                action: 'set_background', encounterId, source: 'procedural'
            }, BASE_CTX));
            expect(proc.message).toContain('(consumers render the procedural default). The discordBattleMap payload');
            for (const data of [mod, gen, proc]) {
                // E4: the delivery already posts from this result — the
                // hint pulled a second post.
                expect(data.message).not.toContain('refresh the Discord map');
                // E1: the template adds the period; the literals must not.
                expect(data.message).not.toMatch(/\.\./);
            }
        });
    });

    describe('regen_background', () => {
        it('bumps the version, clears the module url, and preserves tokens/terrain', async () => {
            await handleCombatMap({
                action: 'set_background', encounterId, source: 'module',
                url: 'https://cdn.lyrian/maps/x.png', assetId: 'map-x'
            }, BASE_CTX); // v1
            const before = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));

            const regen = parseMapResult(await handleCombatMap({ action: 'regen_background', encounterId }, BASE_CTX));
            const bg = regen.discordBattleMap.background;
            expect(regen.actionType).toBe('regen_background');
            expect(regen.version).toBe(2);
            expect(bg.source).toBe('generated');
            expect(bg.version).toBe(2);
            expect(bg.url).toBeUndefined();
            expect(bg.assetId).toBeUndefined();
            // Fresh seed unless pinned — a carried seed would regenerate the identical map.
            expect(typeof bg.seed).toBe('string');
            // Tokens + terrain untouched.
            expect(regen.discordBattleMap.tokens).toEqual(before.discordBattleMap.tokens);
            expect(regen.discordBattleMap.terrain).toEqual(before.discordBattleMap.terrain);
            expect(mapBackgroundRow(encounterId)).toEqual(bg);
            // A4: the regen message tells the consumer to post the new background.
            expect(regen.message).toContain('post it to Discord');
        });

        it('carries prompt/biome over and honors a pinned seed', async () => {
            await handleCombatMap({
                action: 'set_background', encounterId, source: 'generated', prompt: 'p1', biome: 'cave'
            }, BASE_CTX); // v1
            const regen = parseMapResult(await handleCombatMap({
                action: 'regen_background', encounterId, seed: 'pinned'
            }, BASE_CTX));
            expect(regen.discordBattleMap.background).toEqual({
                source: 'generated', prompt: 'p1', biome: 'cave', seed: 'pinned', version: 2
            });
        });

        it('routes the aliases: regen_map / new_map', async () => {
            for (const alias of ['regen_map', 'new_map']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId }, BASE_CTX));
                expect(data.actionType).toBe('regen_background');
            }
        });
    });

    describe('unit of work', () => {
        it('rollback restores the prior background (row + in-memory engine)', async () => {
            await handleCombatMap({
                action: 'set_background', encounterId, source: 'generated', biome: 'forest', prompt: 'keeper'
            }, BASE_CTX); // v1, committed
            expect(mapBackgroundRow(encounterId)).toEqual({
                source: 'generated', biome: 'forest', prompt: 'keeper', version: 1
            });

            await expect(atomic(async () => {
                await handleCombatMap({ action: 'regen_background', encounterId, seed: 'doomed' }, BASE_CTX);
                throw new Error('bm-a3-rollback');
            })).rejects.toThrow('bm-a3-rollback');

            // The SQLite row rolled back to v1 ...
            expect(mapBackgroundRow(encounterId)).toEqual({
                source: 'generated', biome: 'forest', prompt: 'keeper', version: 1
            });
            // ... and the CombatManager engine undo ran too.
            const engine = resolveCombatEngine(encounterId, BASE_CTX.sessionId);
            expect(engine?.getState()?.mapBackground).toEqual({
                source: 'generated', biome: 'forest', prompt: 'keeper', version: 1
            });
        });
    });

    describe('backwards compatibility', () => {
        it('keeps the pre-BM-A3 actions working (render + map alias)', async () => {
            const rendered = parseMapResult(await handleCombatMap({ action: 'render', encounterId }, BASE_CTX));
            expect(rendered.success).toBe(true);
            expect(rendered.actionType).toBe('render');
            const alias = parseMapResult(await handleCombatMap({ action: 'map', encounterId }, BASE_CTX));
            expect(alias.actionType).toBe('render');
        });
    });
});