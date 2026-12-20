/**
 * Scene disclosure helpers (scene.repo.ts) — pure-function pins.
 *
 * Audit integration fix: maskEngineState must strip the raw `source`
 * URLs/paths from engineState.assets — a gm_only media reference must
 * never ride a disclosed list/current/reveal_scene view or the agent
 * scene slice — replacing each entry with a spoiler-safe summary. The
 * raw repository reads (get/set/show_asset) keep full entries (pinned
 * in scene-manage.test.ts).
 */

import {
    maskEngineState,
    buildSceneView,
    type Scene,
} from '../../../src/storage/repos/scene.repo.js';

const TS = '2026-12-20T00:00:00.000Z';

function sceneWithAssets(): Scene {
    return {
        id: 'scene-1',
        worldId: 'w1',
        title: 'Fort Caen gatehouse',
        whenLabel: 'Dusk',
        placeLabel: 'Gatehouse',
        narration: 'The gatehouse falls silent.',
        engineState: {
            vas: '6412/15468',
            assets: [
                {
                    id: 'gm-ship-map',
                    module: 'skywrecked-heist',
                    name: 'DM Ship Map',
                    kind: 'battle_map',
                    audience: 'gm_only',
                    source: 'assets/skywrecked-heist/dm ship map.png'
                },
                {
                    id: 'player-ship-map',
                    module: 'skywrecked-heist',
                    name: 'Flying Ship (Decks)',
                    kind: 'battle_map',
                    audience: 'player',
                    source: 'https://rpg.angelssword.com/assets/skywrecked-heist/flying-ship.png',
                    triggerHint: 'on boarding',
                    contextForLlm: 'The party boards the ship.',
                    revealed: true
                },
                {
                    id: 'letter-handout',
                    module: 'fort-caen',
                    name: 'Waxed Letter',
                    kind: 'handout',
                    audience: 'player',
                    triggerHint: 'on read',
                    contextForLlm: 'A letter with a wax seal.'
                }
            ],
            disclosure: { revealed: false, revealedSecrets: [] }
        },
        participants: ['c1'],
        previousSceneId: null,
        createdAt: TS
    };
}

describe('maskEngineState — asset summaries (audit integration fix)', () => {
    it('replaces raw assets entries with spoiler-safe summaries (no source)', () => {
        const masked = maskEngineState(sceneWithAssets());
        expect(masked.assets).toEqual([
            { id: 'gm-ship-map', title: 'DM Ship Map', kind: 'battle_map', audience: 'gm_only', revealed: false, hasMedia: true },
            { id: 'player-ship-map', title: 'Flying Ship (Decks)', kind: 'battle_map', audience: 'player', revealed: true, hasMedia: true },
            { id: 'letter-handout', title: 'Waxed Letter', kind: 'handout', audience: 'player', revealed: false, hasMedia: false }
        ]);
        // No raw media reference (path or URL) survives anywhere in the masked state.
        const json = JSON.stringify(masked);
        expect(json).not.toContain('assets/skywrecked-heist');
        expect(json).not.toContain('https://rpg.angelssword.com');
    });

    it('buildSceneView carries the masked assets; the raw scene input stays untouched', () => {
        const scene = sceneWithAssets();
        const view = buildSceneView(scene);
        const viewJson = JSON.stringify(view.engineState.assets);
        expect(viewJson).not.toContain('angelssword.com');
        expect(viewJson).not.toContain('dm ship map');
        expect(viewJson).toContain('gm-ship-map');
        // maskEngineState must not mutate the input — show_asset/set/get read raw entries.
        const rawAssets = scene.engineState.assets as Array<Record<string, unknown>>;
        expect(rawAssets[0].source).toBe('assets/skywrecked-heist/dm ship map.png');
        expect(rawAssets[1].contextForLlm).toBe('The party boards the ship.');
    });
});
