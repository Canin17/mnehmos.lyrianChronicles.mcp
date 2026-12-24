/**
 * BM-A5 — combat_map grid resize + semi-transparent overlays:
 * resize_grid / add_overlay / clear_overlay, the COMBAT_MAP_JSON overlay
 * emission, gridBounds + overlays persistence (encounter row), engine-reload
 * hydration, and unit-of-work rollback rewind (row + engine). Plus the
 * withSession top-level inputSchema declarations (the BM-A1 stripping
 * pitfall) and the action aliases.
 */
import { handleCombatMap, CombatMapTool } from '../../../src/server/consolidated/combat-map.js';
import { handleCombatManage } from '../../../src/server/consolidated/combat-manage.js';
import { clearCombatState, resolveCombatEngine, handleUpdateTerrain } from '../../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../../src/storage/index.js';
import { EncounterRepository } from '../../../src/storage/repos/encounter.repo.js';
import { atomic } from '../../../src/storage/unit-of-work.js';
import { randomUUID } from 'crypto';
import { SpatialEngine } from '../../../src/engine/spatial/engine.js';
import { CharacterRepository } from '../../../src/storage/repos/character.repo.js';

// Force test mode
process.env.NODE_ENV = 'test';

const BASE_CTX = { sessionId: `bm-a5-test-${randomUUID()}` };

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

function overlaysRow(encounterId: string): unknown[] | null {
    const row = new EncounterRepository(getDb()).findById(encounterId);
    return row?.overlays ? JSON.parse(row.overlays) : null;
}

function gridBoundsRow(encounterId: string): Record<string, unknown> | null {
    const row = new EncounterRepository(getDb()).findById(encounterId);
    return row?.grid_bounds ? JSON.parse(row.grid_bounds) : null;
}

describe('combat_map grid resize + overlays (BM-A5)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM characters');
        clearCombatState();

        const result = await handleCombatManage({
            action: 'create',
            seed: `bm-a5-${randomUUID().slice(0, 8)}`,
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
                obstacles: ['10,10']
            }
        }, BASE_CTX);
        encounterId = parseManageResult(result).encounterId;
    });

    describe('tool definition', () => {
        it('declares the BM-A5 fields on the top-level inputSchema (withSession stripping)', () => {
            const overlayArgs = CombatMapTool.inputSchema.parse({
                action: 'add_overlay',
                encounterId: 'enc-1',
                id: 'fireball',
                label: 'Fireball',
                color: '#ff6600',
                opacity: 0.5,
                kind: 'aoe',
                tiles: ['1,1', '2,2'],
                shape: 'rect',
                origin: { x: 1, y: 1 },
                radius: 3,
                width: 4,
                height: 5
            });
            expect(overlayArgs.id).toBe('fireball');
            expect(overlayArgs.label).toBe('Fireball');
            expect(overlayArgs.color).toBe('#ff6600');
            expect(overlayArgs.opacity).toBe(0.5);
            expect(overlayArgs.kind).toBe('aoe');
            expect(overlayArgs.tiles).toEqual(['1,1', '2,2']);
            expect(overlayArgs.shape).toBe('rect');
            expect(overlayArgs.origin).toEqual({ x: 1, y: 1 });
            expect(overlayArgs.radius).toBe(3);
            expect(overlayArgs.width).toBe(4);
            expect(overlayArgs.height).toBe(5);

            const resizeArgs = CombatMapTool.inputSchema.parse({
                action: 'resize_grid',
                encounterId: 'enc-1',
                width: 20,
                height: 20,
                minX: 2,
                minY: 3
            });
            expect(resizeArgs.width).toBe(20);
            expect(resizeArgs.height).toBe(20);
            expect(resizeArgs.minX).toBe(2);
            expect(resizeArgs.minY).toBe(3);
        });

        it('lists the new actions and aliases in the description', () => {
            for (const token of ['resize_grid', 'set_grid_size', 'grid_size', 'add_overlay', 'set_overlay', 'aoe_overlay', 'ground_effect', 'clear_overlay', 'remove_overlay', 'clear_overlays']) {
                expect(CombatMapTool.description).toContain(token);
            }
        });
    });

    describe('resize_grid', () => {
        it('updates gridBounds, persists it, and clips the payload viewport to the new bounds', async () => {
            // Pre-resize: no bounds on the row/engine -> tight viewport over
            // the content (tokens 5..15 + the 10,10 obstacle).
            const before = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));
            expect(before.discordBattleMap.grid).toEqual({
                minX: 5, maxX: 15, minY: 5, maxY: 15, width: 11, height: 11, cellFeet: 5
            });

            const resized = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 12, height: 12
            }, BASE_CTX));
            expect(resized.actionType).toBe('resize_grid');
            expect(resized.success).toBe(true);
            expect(resized.gridBounds).toEqual({ minX: 0, maxX: 11, minY: 0, maxY: 11 });

            // Persisted on the row.
            expect(gridBoundsRow(encounterId)).toEqual({ minX: 0, maxX: 11, minY: 0, maxY: 11 });

            // Viewport clipped to the new bounds: content 5..15 clipped to
            // 5..11 (7 cells) -> BM-A6 centering pads it to the 8-cell min
            // span (5..12), then the bounds shift pulls it back inside
            // [0,11] -> 4..11 per axis.
            expect(resized.discordBattleMap.grid).toEqual({
                minX: 4, maxX: 11, minY: 4, maxY: 11, width: 8, height: 8, cellFeet: 5
            });
        });

        it('honors a minX/minY origin and persists the bounds', async () => {
            const resized = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 30, height: 25, minX: 5, minY: 10
            }, BASE_CTX));
            expect(resized.gridBounds).toEqual({ minX: 5, maxX: 34, minY: 10, maxY: 34 });
            expect(gridBoundsRow(encounterId)).toEqual({ minX: 5, maxX: 34, minY: 10, maxY: 34 });
        });

        it('rejects out-of-range dimensions (5..50) at the action layer', async () => {
            const tooSmall = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 4, height: 20
            }, BASE_CTX));
            expect(tooSmall.error).toBe('validation_error');
            expect(tooSmall.issues[0].path).toBe('width');
            const tooLarge = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 51, height: 20
            }, BASE_CTX));
            expect(tooLarge.error).toBe('validation_error');
        });

        it('message warns when tokens fall outside the new bounds (E3)', async () => {
            // Tokens sit at (5,5) and (15,15); a 12x12 resize (bounds
            // 0..11) strands the (15,15) token — it still renders, but
            // off-canvas. The message must say so.
            const resized = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 12, height: 12
            }, BASE_CTX));
            expect(resized.message).toContain('1 token(s) outside the new bounds render off-canvas');

            // A resize that strands nothing carries no warning.
            const wide = parseMapResult(await handleCombatMap({
                action: 'resize_grid', encounterId, width: 30, height: 30
            }, BASE_CTX));
            expect(wide.message).not.toContain('off-canvas');
        });
    });

    describe('add_overlay', () => {
        it('stamps an overlay with the defaults (color #ef4444, opacity 0.35) and emits it in the payload', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'fireball',
                label: 'Fireball', kind: 'aoe', tiles: ['5,5', '6,5', '6,6']
            }, BASE_CTX));
            expect(data.actionType).toBe('add_overlay');
            expect(data.success).toBe(true);
            expect(data.upserted).toBe(false);
            expect(data.overlay).toEqual({
                id: 'fireball', label: 'Fireball', color: '#ef4444', opacity: 0.35,
                kind: 'aoe', tiles: ['5,5', '6,5', '6,6']
            });

            // Persisted on the row.
            expect(overlaysRow(encounterId)).toEqual([
                { id: 'fireball', label: 'Fireball', color: '#ef4444', opacity: 0.35, kind: 'aoe', tiles: ['5,5', '6,5', '6,6'] }
            ]);

            // Emitted in the discordBattleMap payload — "x,y" tiles normalized
            // to {x,y} objects (all inside the 5..15 viewport).
            const overlay = data.discordBattleMap.overlays.find((o: { id: string }) => o.id === 'fireball');
            expect(overlay).toEqual({
                id: 'fireball', label: 'Fireball', color: '#ef4444', opacity: 0.35,
                kind: 'aoe', tiles: [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }]
            });
        });

        it('generates an overlay id when omitted', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, tiles: ['6,6']
            }, BASE_CTX));
            expect(data.overlay.id).toMatch(/^overlay-[0-9a-f]{8}$/);
            expect(data.upserted).toBe(false);
        });

        it('upserts by id — a second add_overlay with the same id replaces the first', async () => {
            const first = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'aura',
                color: '#22c55e', opacity: 0.2, kind: 'aura', tiles: ['6,6']
            }, BASE_CTX));
            expect(first.upserted).toBe(false);

            const second = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'aura',
                color: '#3b82f6', tiles: ['7,7', '8,8']
            }, BASE_CTX));
            expect(second.upserted).toBe(true);
            expect(second.overlay.color).toBe('#3b82f6');
            // The replacement does not carry the previous values forward.
            expect(second.overlay.opacity).toBe(0.35);

            const row = overlaysRow(encounterId) as Array<Record<string, unknown>>;
            expect(row).toHaveLength(1);
            expect(row[0]).toEqual({ id: 'aura', color: '#3b82f6', opacity: 0.35, tiles: ['7,7', '8,8'] });
            const overlay = second.discordBattleMap.overlays.find((o: { id: string }) => o.id === 'aura');
            expect(overlay.tiles).toEqual([{ x: 7, y: 7 }, { x: 8, y: 8 }]);
        });

        it('message counts the payload tiles, not the raw submission (E2)', async () => {
            // 'nonsense' drops on normalization; '3,3' sits outside the
            // 5..15 viewport — the payload carries 1 tile, so the message
            // must count the payload, not the 3 raw submissions.
            const data = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'mixed',
                tiles: ['3,3', 'nonsense', '6,6']
            }, BASE_CTX));
            const overlay = data.discordBattleMap.overlays.find((o: { id: string }) => o.id === 'mixed');
            expect(overlay.tiles).toHaveLength(1);
            expect(data.message).toContain('1 tile(s)');
            expect(data.message).not.toContain('3 tile(s)');

            // The upsert path is identical — the replacement counts its own payload.
            const second = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'mixed',
                tiles: ['7,7', 'nonsense']
            }, BASE_CTX));
            expect(second.upserted).toBe(true);
            expect(second.message).toContain('1 tile(s)');
        });

        it('validates color (hex #RRGGBB) and opacity (0.1..0.8) at the action layer', async () => {
            const badColor = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, tiles: ['6,6'], color: 'red'
            }, BASE_CTX));
            expect(badColor.error).toBe('validation_error');
            expect(badColor.issues[0].path).toBe('color');

            const tooOpaque = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, tiles: ['6,6'], opacity: 0.9
            }, BASE_CTX));
            expect(tooOpaque.error).toBe('validation_error');
            expect(tooOpaque.issues[0].path).toBe('opacity');

            const tooThin = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, tiles: ['6,6'], opacity: 0.05
            }, BASE_CTX));
            expect(tooThin.error).toBe('validation_error');
        });

        it('expands circle shapes via the spatial engine (r=2 -> 13 tiles)', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'blast', shape: 'circle',
                origin: { x: 10, y: 10 }, radius: 2, kind: 'aoe'
            }, BASE_CTX));
            // Euclidean disk r=2 around (10,10) via getCircleTiles: dx=0 -> 5
            // cells, dx=±1 -> 3 each, dx=±2 -> 1 each = 13 tiles.
            expect(data.overlay.tiles).toHaveLength(13);
            expect(data.overlay.tiles).toContainEqual({ x: 10, y: 10 });
            expect(data.overlay.tiles).toContainEqual({ x: 12, y: 10 });
            expect(data.overlay.tiles).not.toContainEqual({ x: 13, y: 10 });
            // The payload emits the expanded tiles too (all inside the viewport).
            const overlay = data.discordBattleMap.overlays.find((o: { id: string }) => o.id === 'blast');
            expect(overlay.tiles).toHaveLength(13);
        });

        it('expands rect shapes from the origin corner', async () => {
            const data = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'wall', shape: 'rect',
                origin: { x: 6, y: 6 }, width: 2, height: 3, kind: 'zone'
            }, BASE_CTX));
            expect(data.overlay.tiles).toEqual([
                { x: 6, y: 6 }, { x: 7, y: 6 },
                { x: 6, y: 7 }, { x: 7, y: 7 },
                { x: 6, y: 8 }, { x: 7, y: 8 }
            ]);
        });

        it('errors without tiles or a complete shape', async () => {
            const noTiles = parseMapResult(await handleCombatMap({ action: 'add_overlay', encounterId }, BASE_CTX));
            expect(noTiles.error).toBe(true);
            expect(noTiles.message).toContain('tiles');

            const noOrigin = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, shape: 'circle', radius: 2
            }, BASE_CTX));
            expect(noOrigin.error).toBe(true);
            expect(noOrigin.message).toContain('origin');

            const noRadius = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, shape: 'circle', origin: { x: 0, y: 0 }
            }, BASE_CTX));
            expect(noRadius.message).toContain('radius');

            const noDims = parseMapResult(await handleCombatMap({
                action: 'add_overlay', encounterId, shape: 'rect', origin: { x: 0, y: 0 }
            }, BASE_CTX));
            expect(noDims.message).toContain('width');
        });
    });

    describe('clear_overlay', () => {
        it('removes one overlay by id and keeps the rest', async () => {
            await handleCombatMap({ action: 'add_overlay', encounterId, id: 'keep', tiles: ['6,6'] }, BASE_CTX);
            await handleCombatMap({ action: 'add_overlay', encounterId, id: 'drop', tiles: ['7,7'] }, BASE_CTX);

            const cleared = parseMapResult(await handleCombatMap({ action: 'clear_overlay', encounterId, id: 'drop' }, BASE_CTX));
            expect(cleared.actionType).toBe('clear_overlay');
            expect(cleared.success).toBe(true);
            expect(cleared.removed).toEqual(['drop']);
            expect(cleared.remaining).toBe(1);
            expect(overlaysRow(encounterId)).toEqual([
                { id: 'keep', color: '#ef4444', opacity: 0.35, tiles: ['6,6'] }
            ]);

            // The payload no longer carries the removed overlay.
            const payload = parseMapResult(await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX));
            expect(payload.discordBattleMap.overlays.map((o: { id: string }) => o.id)).toEqual(['keep']);
        });

        it('clears ALL overlays when id is omitted', async () => {
            await handleCombatMap({ action: 'add_overlay', encounterId, id: 'a', tiles: ['6,6'] }, BASE_CTX);
            await handleCombatMap({ action: 'add_overlay', encounterId, id: 'b', tiles: ['7,7'] }, BASE_CTX);

            const cleared = parseMapResult(await handleCombatMap({ action: 'clear_overlay', encounterId }, BASE_CTX));
            expect(cleared.removed).toEqual(['a', 'b']);
            expect(overlaysRow(encounterId)).toEqual([]);
        });

        it('errors when the id is not found', async () => {
            const data = parseMapResult(await handleCombatMap({ action: 'clear_overlay', encounterId, id: 'ghost' }, BASE_CTX));
            expect(data.error).toBe(true);
            expect(data.message).toContain('ghost');
        });
    });

    describe('aliases', () => {
        it('routes set_grid_size / grid_size to resize_grid', async () => {
            for (const alias of ['set_grid_size', 'grid_size']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId, width: 20, height: 20 }, BASE_CTX));
                expect(data.actionType).toBe('resize_grid');
            }
        });

        it('routes set_overlay / aoe_overlay / ground_effect to add_overlay', async () => {
            for (const alias of ['set_overlay', 'aoe_overlay', 'ground_effect']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId, id: `al-${alias}`, tiles: ['6,6'] }, BASE_CTX));
                expect(data.actionType).toBe('add_overlay');
            }
        });

        it('routes remove_overlay / clear_overlays to clear_overlay', async () => {
            for (const alias of ['remove_overlay', 'clear_overlays']) {
                const data = parseMapResult(await handleCombatMap({ action: alias, encounterId }, BASE_CTX));
                expect(data.actionType).toBe('clear_overlay');
            }
        });
    });

    describe('persistence + rollback', () => {
        it('overlays survive an engine reload (repo.loadState hydration)', async () => {
            await handleCombatMap({
                action: 'add_overlay', encounterId, id: 'persisted',
                color: '#f59e0b', kind: 'hazard', tiles: ['6,6']
            }, BASE_CTX);

            clearCombatState(); // drop the in-memory engines
            const engine = resolveCombatEngine(encounterId, BASE_CTX.sessionId);
            expect(engine?.getState()?.overlays).toEqual([
                { id: 'persisted', color: '#f59e0b', opacity: 0.35, kind: 'hazard', tiles: ['6,6'] }
            ]);
        });

        it('rollback rewinds overlays (row + in-memory engine)', async () => {
            await handleCombatMap({ action: 'add_overlay', encounterId, id: 'committed', tiles: ['6,6'] }, BASE_CTX);
            expect(overlaysRow(encounterId)).toHaveLength(1);

            await expect(atomic(async () => {
                await handleCombatMap({ action: 'add_overlay', encounterId, id: 'doomed', tiles: ['7,7'] }, BASE_CTX);
                throw new Error('bm-a5-rollback');
            })).rejects.toThrow('bm-a5-rollback');

            // The SQLite row rolled back ...
            expect(overlaysRow(encounterId)).toHaveLength(1);
            // ... and the CombatManager engine undo ran too.
            const engine = resolveCombatEngine(encounterId, BASE_CTX.sessionId);
            expect(engine?.getState()?.overlays).toHaveLength(1);
            expect(engine?.getState()?.overlays?.[0].id).toBe('committed');
        });

        it('rollback rewinds gridBounds (row + engine)', async () => {
            await handleCombatMap({ action: 'resize_grid', encounterId, width: 20, height: 20 }, BASE_CTX);
            expect(gridBoundsRow(encounterId)).toEqual({ minX: 0, maxX: 19, minY: 0, maxY: 19 });

            await expect(atomic(async () => {
                await handleCombatMap({ action: 'resize_grid', encounterId, width: 10, height: 10 }, BASE_CTX);
                throw new Error('bm-a5-resize-rollback');
            })).rejects.toThrow('bm-a5-resize-rollback');

            expect(gridBoundsRow(encounterId)).toEqual({ minX: 0, maxX: 19, minY: 0, maxY: 19 });
            const engine = resolveCombatEngine(encounterId, BASE_CTX.sessionId);
            expect(engine?.getState()?.gridBounds).toEqual({ minX: 0, maxX: 19, minY: 0, maxY: 19 });
        });
    });
});

// ============================================================================
// audit re-apply pins (cycle 20261224-1518 perf-resources): A2 batched token
// visuals, A5 shape-dim cap, A6 shared SpatialEngine, A1 huge terrain ranges.
// ============================================================================
describe('audit re-apply pins (A2/A5/A6 + A1 terrain)', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM characters');
        clearCombatState();
        const result = await handleCombatManage({
            action: 'create',
            seed: `audit-${randomUUID().slice(0, 8)}`,
            participants: [
                { id: 'hero-1', name: 'Hero', initiativeBonus: 10, hp: 30, maxHp: 30, isEnemy: false, position: { x: 5, y: 5 } },
                { id: 'goblin-1', name: 'Goblin', initiativeBonus: 1, hp: 7, maxHp: 7, isEnemy: true, position: { x: 15, y: 15 } },
            ],
            terrain: { obstacles: ['10,10'] },
        }, BASE_CTX);
        encounterId = parseManageResult(result).encounterId;
    });

    it('batches token-visual collection into ONE characters query (audit A2)', async () => {
        const charRepo = new CharacterRepository(getDb());
        const now = new Date().toISOString();
        charRepo.create({ id: 'hero-1', name: 'Hero', stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, hp: 30, maxHp: 30, createdAt: now, updatedAt: now } as any);
        charRepo.create({ id: 'goblin-1', name: 'Goblin', stats: { str: 8, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, hp: 7, maxHp: 7, createdAt: now, updatedAt: now } as any);
        getDb().prepare("UPDATE characters SET token_color = '#ff0000' WHERE id = 'hero-1'").run();
        const visuals = charRepo.findTokenVisuals(['hero-1', 'goblin-1']);
        expect(visuals.get('hero-1')?.tokenColor).toBe('#ff0000');
        expect(visuals.get('goblin-1')?.tokenColor).toBeUndefined();
        const prepareSpy = vi.spyOn(getDb(), 'prepare');
        await handleCombatMap({ action: 'discord_map', encounterId }, BASE_CTX);
        const charsQueries = prepareSpy.mock.calls.map(c => String(c[0])).filter(sql => sql.includes('FROM characters'));
        prepareSpy.mockRestore();
        expect(charsQueries.length).toBe(1);
    });

    it('caps add_overlay shape dims at 500 (audit A5)', async () => {
        const rect = parseMapResult(await handleCombatMap({ action: 'add_overlay', encounterId, id: 'big-rect', shape: 'rect', origin: { x: 0, y: 0 }, width: 600, height: 600 }, BASE_CTX));
        expect(rect.error).toBe('validation_error');
        expect(rect.issues[0].path).toBe('width');
        const circle = parseMapResult(await handleCombatMap({ action: 'add_overlay', encounterId, id: 'big-circle', shape: 'circle', origin: { x: 0, y: 0 }, radius: 501 }, BASE_CTX));
        expect(circle.error).toBe('validation_error');
        expect(circle.issues[0].path).toBe('radius');
    });

    it('shares one SpatialEngine so the circle cache hits (audit A6)', async () => {
        const spy = vi.spyOn(SpatialEngine.prototype, 'computeCircleTiles');
        await handleCombatMap({ action: 'add_overlay', encounterId, id: 'c1', shape: 'circle', origin: { x: 5, y: 5 }, radius: 7 }, BASE_CTX);
        await handleCombatMap({ action: 'add_overlay', encounterId, id: 'c2', shape: 'circle', origin: { x: 5, y: 5 }, radius: 7 }, BASE_CTX);
        const r7 = spy.mock.calls.filter(c => c[1] === 7);
        spy.mockRestore();
        expect(r7.length).toBe(1);
    });

    it('builds huge terrain ranges past the V8 spread-arg limit (audit A1)', async () => {
        const rect = await handleUpdateTerrain({ encounterId, terrainType: 'obstacles', operation: 'add', ranges: ['rect:0,0,400,400'] }, BASE_CTX);
        expect(rect.content[0].text).toContain('Total obstacles:');
        const line = await handleUpdateTerrain({ encounterId, terrainType: 'obstacles', operation: 'add', ranges: ['line:0,0,130000,0'] }, BASE_CTX);
        expect(line.content[0].text).toContain('Total obstacles:');
    });
});
