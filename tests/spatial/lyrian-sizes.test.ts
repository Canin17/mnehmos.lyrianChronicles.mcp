import { SpatialEngine } from '../../src/engine/spatial/engine';
import {
    getSizeFootprint,
    getSqueezingMovementCost,
    MAX_TINY_PER_SQUARE,
    type SizeCategory,
} from '../../src/schema/encounter';

// Lyrian Chronicles v0.13.3 creature-size rules (rulebook-0.13.3.md, §Creature Sizes):
// - Tiny occupies no space; up to 4 tiny creatures share one 5x5ft square.
// - Small/Medium 5x5ft (1x1), Large 10x10ft (2x2), Huge 15x15ft+ (3x3+).
// - Squeezing into a space one size smaller = difficult terrain (2x movement cost).
// - When two non-tiny creatures would share a space, the latest occupant is
//   shunted to the closest free valid space.

const occupancy = (entries: Array<[string, SizeCategory[]]>): Map<string, SizeCategory[]> =>
    new Map(entries);

describe('Lyrian creature sizes (v0.13.3)', () => {
    const engine = new SpatialEngine();

    describe('getSizeFootprint - Lyrian footprint mapping', () => {
        it('tiny occupies no space (footprint 0)', () => {
            expect(getSizeFootprint('tiny')).toBe(0);
        });

        it('small and medium are 5x5ft (1x1)', () => {
            expect(getSizeFootprint('small')).toBe(1);
            expect(getSizeFootprint('medium')).toBe(1);
        });

        it('large is 10x10ft (2x2)', () => {
            expect(getSizeFootprint('large')).toBe(2);
        });

        it('huge is 15x15ft+ (3x3+)', () => {
            expect(getSizeFootprint('huge')).toBe(3);
        });

        it('keeps gargantuan mapped cleanly (4x4)', () => {
            expect(getSizeFootprint('gargantuan')).toBe(4);
        });
    });

    describe('SpatialEngine.getFootprintTiles', () => {
        it('covers no tiles for tiny (occupies no space)', () => {
            expect(engine.getFootprintTiles({ x: 2, y: 2 }, getSizeFootprint('tiny'))).toEqual([]);
        });

        it('covers exactly the anchor square for small/medium', () => {
            expect(engine.getFootprintTiles({ x: 3, y: 4 }, getSizeFootprint('medium')))
                .toEqual([{ x: 3, y: 4 }]);
        });

        it('covers a 2x2 block for large, anchored at +x/+y', () => {
            expect(engine.getFootprintTiles({ x: 0, y: 0 }, getSizeFootprint('large'))).toEqual([
                { x: 0, y: 0 }, { x: 1, y: 0 },
                { x: 0, y: 1 }, { x: 1, y: 1 },
            ]);
        });

        it('covers a 3x3 block for huge', () => {
            expect(engine.getFootprintTiles({ x: 0, y: 0 }, getSizeFootprint('huge'))).toHaveLength(9);
        });
    });

    describe('tiny sharing (up to 4 per square)', () => {
        it('allows a tiny to join a square holding up to 3 other tinies (4 total)', () => {
            for (let n = 0; n < MAX_TINY_PER_SQUARE; n++) {
                const square = occupancy([['0,0', Array(n).fill('tiny')]]);
                expect(engine.canPlaceAt({ x: 0, y: 0 }, 'tiny', square)).toBe(true);
            }
        });

        it('rejects the 5th tiny (square already holds 4)', () => {
            const square = occupancy([['0,0', Array(MAX_TINY_PER_SQUARE).fill('tiny')]]);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'tiny', square)).toBe(false);
        });

        it('shares with allies and enemies: non-tiny occupants do not count toward the cap', () => {
            const square = occupancy([['0,0', ['medium', 'tiny', 'tiny', 'tiny']]]);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'tiny', square)).toBe(true);
        });
    });

    describe('non-tiny placement (1x1 / 2x2 / 3x3 footprints)', () => {
        it('small/medium need their single square free of non-tiny creatures', () => {
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'medium', new Map())).toBe(true);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'medium', occupancy([['0,0', ['small']]]))).toBe(false);
        });

        it('small/medium may share squares occupied only by tiny creatures', () => {
            const square = occupancy([['0,0', ['tiny', 'tiny']]]);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'medium', square)).toBe(true);
        });

        it('large needs all four footprint tiles free of non-tiny creatures', () => {
            const tiles = engine.getFootprintTiles({ x: 0, y: 0 }, getSizeFootprint('large'));
            expect(tiles).toHaveLength(4);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'large', new Map())).toBe(true);
            const blocked = occupancy([['1,1', ['medium']]]);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'large', blocked)).toBe(false);
        });

        it('huge covers a 3x3 block and follows the same overlap rule', () => {
            expect(engine.getFootprintTiles({ x: 0, y: 0 }, getSizeFootprint('huge'))).toHaveLength(9);
            const blocked = occupancy([['2,2', ['large']]]);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'huge', blocked)).toBe(false);
            expect(engine.canPlaceAt({ x: 0, y: 0 }, 'huge', new Map())).toBe(true);
        });
    });

    describe('squeezing (difficult terrain, 2x movement cost)', () => {
        it('costs 2x when the space is one footprint step smaller', () => {
            expect(getSqueezingMovementCost(2, 1)).toBe(2); // large into a 5x5 corridor
            expect(getSqueezingMovementCost(3, 2)).toBe(2); // huge into a large space
            expect(engine.getSqueezingCost('large', 'medium')).toBe(2);
            expect(engine.getSqueezingCost('huge', 'large')).toBe(2);
        });

        it('costs 1x for equal or larger spaces', () => {
            expect(getSqueezingMovementCost(2, 2)).toBe(1);
            expect(getSqueezingMovementCost(2, 3)).toBe(1);
            expect(engine.getSqueezingCost('large', 'large')).toBe(1);
            expect(engine.getSqueezingCost('medium', 'small')).toBe(1); // both 5x5ft
        });
    });

    describe('overlap shunting (latest occupant moves)', () => {
        it('leaves an already-legal placement untouched', () => {
            expect(engine.resolvePlacement({ x: 5, y: 5 }, 'medium', new Map())).toEqual({ x: 5, y: 5 });
        });

        it('shunts a second non-tiny creature to the closest free square', () => {
            const occupied = occupancy([['0,0', ['medium']]]);
            // Ring r=1 is scanned row-major: (0,0) is illegal, (-1,-1) is the
            // first free candidate (Chebyshev distance 1).
            expect(engine.resolvePlacement({ x: 0, y: 0 }, 'medium', occupied)).toEqual({ x: -1, y: -1 });
        });

        it('shunts the 5th tiny off a full square', () => {
            const full = occupancy([['0,0', ['tiny', 'tiny', 'tiny', 'tiny']]]);
            expect(engine.resolvePlacement({ x: 0, y: 0 }, 'tiny', full)).toEqual({ x: -1, y: -1 });
        });

        it('shunts a large creature clear of the whole overlapped block', () => {
            const occupied = occupancy([['0,0', ['medium']]]);
            // Large footprint is (0,0),(1,0),(0,1),(1,1): anchor (0,0) and the
            // first two ring-1 candidates still touch (0,0); (1,-1) is clear.
            expect(engine.resolvePlacement({ x: 0, y: 0 }, 'large', occupied)).toEqual({ x: 1, y: -1 });
        });

        it('returns null when no valid space exists within maxRadius', () => {
            const crowded = occupancy([
                ['0,0', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['-1,-1', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['0,-1', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['1,-1', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['-1,0', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['1,0', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['-1,1', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['0,1', ['tiny', 'tiny', 'tiny', 'tiny']],
                ['1,1', ['tiny', 'tiny', 'tiny', 'tiny']],
            ]);
            expect(engine.resolvePlacement({ x: 0, y: 0 }, 'tiny', crowded, 1)).toBeNull();
        });
    });
});