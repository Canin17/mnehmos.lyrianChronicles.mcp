import * as fs from 'fs';
import { initDB } from '../../../src/storage/db';
import { migrate } from '../../../src/storage/migrations';
import { CharacterRepository } from '../../../src/storage/repos/character.repo';
import { SceneRepository } from '../../../src/storage/repos/scene.repo';
import { WorldRepository } from '../../../src/storage/repos/world.repo';
import { buildSceneSlice } from '../../../src/agent/prompt/slices/scene';
import type { Character } from '../../../src/schema/character';
import { FIXED_TIMESTAMP } from '../../fixtures.js';

// RL-08 — the scene roster formatter gates the 5e class / L<n> / AC suffixes
// on the Lyrian probe (mainStats defined). A Lyrian row carrying stray 5e
// columns renders none of them; a legacy-shaped row still renders all.

const TEST_DB = 'test-scene-slice-lyrian.db';

function cleanup() {
    for (const s of ['', '-wal', '-shm']) {
        const p = TEST_DB + s;
        if (fs.existsSync(p)) fs.unlinkSync(p);
    }
}

/** A Lyrian row (mainStats defined) that ALSO carries stray 5e ac/level/class fields. */
function lyrianCharWithStray5eFields(id: string): Character {
    return {
        id,
        name: 'Kara',
        characterType: 'pc',
        characterClass: 'Adventurer',
        race: 'Youkai',
        hp: 50,
        maxHp: 50,
        mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
        subStats: { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 },
        primaryRace: 'youkai',
        ancestry: 'jiangshi',
        unitTier: 'pc',
        spiritCore: 2500,
        exp: 3200,
        storedExp: 150,
        skyboundCompleted: false,
        mana: 11,
        maxMana: 11,
        tempHp: 0,
        tempMana: 0,
        skills: {},
        expertises: [],
        injuries: [],
        starvationLevel: 0,
        astraCorruptionLevel: 0,
        burdenLimit: 10,
        clim: 3000,
        // Stray legacy 5e fields the roster must NOT render for a Lyrian row:
        ac: 15,
        level: 5,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP
    } as Character;
}

/** A legacy-shaped row (no mainStats) — 5e suffixes must still render. */
function legacyChar(id: string): Character {
    return {
        id,
        name: 'Brom',
        characterType: 'pc',
        characterClass: 'ranger',
        race: 'Half-Elf',
        hp: 32,
        maxHp: 45,
        stats: { str: 12, dex: 17, con: 14, int: 10, wis: 14, cha: 12 },
        ac: 16,
        level: 5,
        createdAt: FIXED_TIMESTAMP,
        updatedAt: FIXED_TIMESTAMP
    } as Character;
}

describe('buildSceneSlice — roster formatting (RL-08)', () => {
    let db: ReturnType<typeof initDB>;
    let characterRepo: CharacterRepository;
    let sceneRepo: SceneRepository;

    beforeEach(() => {
        cleanup();
        db = initDB(TEST_DB);
        migrate(db);
        characterRepo = new CharacterRepository(db);
        sceneRepo = new SceneRepository(db);
        // scenes.world_id is a FK — seed the world first.
        new WorldRepository(db).create({
            id: 'w1',
            name: 'Test World',
            seed: 'rl-08',
            width: 10,
            height: 10,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
    });

    afterEach(() => {
        db.close();
        cleanup();
    });

    function sceneForParticipant(charId: string) {
        sceneRepo.create({
            id: `scene-${charId}`,
            worldId: 'w1',
            title: 'Test scene',
            narration: 'The party stands at the threshold.',
            participants: [charId],
            createdAt: FIXED_TIMESTAMP
        });
    }

    function rosterLineFor(charId: string): string {
        const slice = buildSceneSlice(charId, sceneRepo, characterRepo)!;
        // The roster line is the only '  - ' prefixed line (engine state is
        // empty here; the footer prose contains 'CHARACTER', so assert on
        // the line, not the slice tail).
        const line = slice.split('\n').find(l => l.startsWith('  - '));
        expect(line).toBeTruthy();
        return line!;
    }

    it('skips class / L<n> / AC suffixes for a Lyrian row with stray 5e fields', () => {
        const id = 'c-lyrian';
        characterRepo.create(lyrianCharWithStray5eFields(id));
        sceneForParticipant(id);
        const roster = rosterLineFor(id);
        expect(roster).toContain('Kara');
        expect(roster).toContain('HP 50/50'); // HP still renders
        expect(roster).not.toContain('AC');
        expect(roster).not.toMatch(/ L\d/);
        expect(roster).not.toContain('Adventurer');
    });

    it('still renders class / L<n> / AC for a legacy-shaped row (no mainStats)', () => {
        const id = 'c-legacy';
        characterRepo.create(legacyChar(id));
        sceneForParticipant(id);
        const roster = rosterLineFor(id);
        expect(roster).toContain('Brom');
        expect(roster).toContain('ranger');
        expect(roster).toContain('L5');
        expect(roster).toContain('AC 16');
    });
});

// Audit integration fix — the agent scene slice must run the same sealed
// masking as the DM's scene_manage views: conventional sealed keys +
// sealed[] entries render as teaser stubs; unsealed fields render raw.

describe('buildSceneSlice — sealed-state masking (audit integration fix)', () => {
    let db: ReturnType<typeof initDB>;
    let characterRepo: CharacterRepository;
    let sceneRepo: SceneRepository;

    beforeEach(() => {
        cleanup();
        db = initDB(TEST_DB);
        migrate(db);
        characterRepo = new CharacterRepository(db);
        sceneRepo = new SceneRepository(db);
        // scenes.world_id is a FK — seed the world first.
        new WorldRepository(db).create({
            id: 'w1',
            name: 'Test World',
            seed: 'disclosure',
            width: 10,
            height: 10,
            createdAt: FIXED_TIMESTAMP,
            updatedAt: FIXED_TIMESTAMP
        });
    });

    afterEach(() => {
        db.close();
        cleanup();
    });

    const SEALED_ENGINE_STATE: Record<string, unknown> = {
        vas: '6412/15468',
        npcs: ['Captain Vane'],
        combat: { rounds: ['goblin-scout x2', 'wolf-pack'] },
        rewards: { climPerPc: 250, items: ['Silver key'] },
        dmNotes: 'the broker is a ghul in disguise',
        sealed: [
            { id: 'chest-1', label: 'Sealed chest', teaser: 'Something metallic inside', contents: { items: ['Silver key'] } }
        ],
        disclosure: { revealed: false, revealedSecrets: [] }
    };

    function sliceWithSealedState(charId: string): string {
        characterRepo.create(lyrianCharWithStray5eFields(charId));
        sceneRepo.create({
            id: 'scene-disclosure',
            worldId: 'w1',
            title: 'The Broker Office',
            narration: 'The party meets the broker.',
            participants: [charId],
            engineState: SEALED_ENGINE_STATE,
            createdAt: FIXED_TIMESTAMP
        });
        return buildSceneSlice(charId, sceneRepo, characterRepo)!;
    }

    it('masks sealed conventional keys to teaser stubs; unsealed fields render raw', () => {
        const slice = sliceWithSealedState('c-disclose');
        // Unsealed fields survive the mask.
        expect(slice).toContain('vas: 6412/15468');
        expect(slice).toContain('Captain Vane');
        // Sealed conventional keys never render their contents...
        expect(slice).not.toContain('wolf-pack');
        expect(slice).not.toContain('Silver key');
        expect(slice).not.toContain('ghul');
        // ...but their teaser stubs do.
        expect(slice).toContain('Sealed combat');
        expect(slice).toContain('Sealed rewards');
        expect(slice).toContain('Sealed dmNotes');
        // Disclosure bookkeeping stays filtered (P1 pin).
        expect(slice).not.toContain('disclosure');
    });

    it('masks sealed[] entries to their authored teasers (object entries render as JSON)', () => {
        const slice = sliceWithSealedState('c-disclose-2');
        expect(slice).toContain('Something metallic inside');
        expect(slice).toContain('chest-1');
        expect(slice).not.toContain('object Object');
    });
});