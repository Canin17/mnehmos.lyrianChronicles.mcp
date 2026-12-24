import {
    handleCreateEncounter,
    handleExecuteCombatAction,
    handleEndEncounter,
    handleGetEncounterState,
    handleAdvanceTurn,
    clearCombatState
} from '../../src/server/handlers/combat-handlers';
import {
    handleCreateCharacter,
    handleGetCharacter,
    closeTestDb
} from '../helpers/legacy-handlers.js';
import { closeDb, getDb } from '../../src/storage';
import { getCombatManager } from '../../src/server/state/combat-manager';
import { ConditionType, DurationType } from '../../src/engine/combat/conditions';
import { atomic } from '../../src/storage/unit-of-work';


// Helper to extract embedded JSON from formatted responses
function extractEmbeddedJson(responseText: string, tag: string = "DATA"): any {
    const regex = new RegExp(`<!--\\s*${tag}_JSON\\s*\n([\\s\\S]*?)\n${tag}_JSON\\s*-->`);
    const match = responseText.match(regex);
    if (match) {
        return JSON.parse(match[1]);
    }
    throw new Error(`Could not extract ${tag}_JSON from response`);
}
const mockCtx = { sessionId: 'test-session' };

function extractStateJson(responseText: string): any {
    const match = responseText.match(/<!-- STATE_JSON\n([\s\S]*?)\nSTATE_JSON -->/);
    if (match) {
        return JSON.parse(match[1]);
    }
    throw new Error('Could not extract state JSON from response');
}

/**
 * CRIT-001: HP Desynchronization After Combat
 *
 * Player Experience:
 * I created a character with 50 HP. Entered combat, took 20 damage (now at 30 HP).
 * Combat ended. Later I checked my character and they're back at 50 HP.
 * I basically can't die because damage doesn't persist.
 *
 * Root Cause:
 * Combat encounter has its own participant state that includes HP, but this HP
 * isn't synced back to the character table when the encounter ends.
 */
describe('CRIT-001: HP Persistence After Combat', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    it('should persist HP changes after encounter ends', async () => {
        // 1. Create a character with 50 HP
        const charResult = await handleCreateCharacter({
            name: 'Test Hero',
            stats: { str: 16, dex: 14, con: 15, int: 10, wis: 12, cha: 8 },
            hp: 50,
            maxHp: 50,
            ac: 16,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");
        expect(character.hp).toBe(50);

        // 2. Create an encounter with this character and an enemy
        const encounterResult = await handleCreateEncounter({
            seed: 'hp-persistence-test',
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiativeBonus: 2,
                    hp: character.hp,
                    maxHp: character.maxHp,
                    conditions: []
                },
                {
                    id: 'enemy-goblin',
                    name: 'Goblin',
                    initiativeBonus: 1,
                    hp: 10,
                    maxHp: 10,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        // Extract encounter ID from the response
        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        expect(encounterIdMatch).toBeTruthy();
        const encounterId = encounterIdMatch![1];

        // 3. Execute an attack that deals damage to the character
        // Use very high attack bonus to guarantee a hit
        const attackResult = await handleExecuteCombatAction({
            encounterId,
            action: 'attack',
            actorId: 'enemy-goblin',
            targetId: character.id,
            attackBonus: 20,  // Very high bonus to guarantee hit
            dc: 10,          // Low DC to ensure hit
            damage: 20       // Base damage (may be doubled on crit)
        }, mockCtx);

        // Verify the attack hit
        const attackText = attackResult.content[0].text;
        expect(attackText).toContain('HIT');

        // 4. Verify HP changed in encounter state
        const stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        const state = extractStateJson(stateResult.content[0].text);
        const heroInEncounter = state.participants.find(
            (p: any) => p.id === character.id
        );

        expect(heroInEncounter).toBeDefined();
        // HP should be less than 50 (took damage)
        expect(heroInEncounter.hp).toBeLessThan(50);
        const hpAfterCombat = heroInEncounter.hp;

        // 5. End the encounter
        await handleEndEncounter({ encounterId }, mockCtx);

        // 6. CRITICAL TEST: Check if HP persisted back to character record
        const reloadedResult = await handleGetCharacter({ id: character.id }, mockCtx);
        const reloadedCharacter = extractEmbeddedJson(reloadedResult.content[0].text, "CHARACTER");

        // HP in character record should match the HP at end of combat
        expect(reloadedCharacter.hp).toBe(hpAfterCombat);
    });

    it('should persist HP changes for multiple characters', async () => {
        // Create two characters
        const hero1Result = await handleCreateCharacter({
            name: 'Fighter',
            stats: { str: 16, dex: 14, con: 15, int: 10, wis: 12, cha: 8 },
            hp: 40,
            maxHp: 40,
            ac: 18,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const hero1 = extractEmbeddedJson(hero1Result.content[0].text, "CHARACTER");

        const hero2Result = await handleCreateCharacter({
            name: 'Wizard',
            stats: { str: 8, dex: 14, con: 12, int: 18, wis: 13, cha: 10 },
            hp: 25,
            maxHp: 25,
            ac: 12,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const hero2 = extractEmbeddedJson(hero2Result.content[0].text, "CHARACTER");

        // Create encounter
        const encounterResult = await handleCreateEncounter({
            seed: 'multi-hp-test',
            participants: [
                {
                    id: hero1.id,
                    name: hero1.name,
                    initiativeBonus: 2,
                    hp: hero1.hp,
                    maxHp: hero1.maxHp,
                    conditions: []
                },
                {
                    id: hero2.id,
                    name: hero2.name,
                    initiativeBonus: 1,
                    hp: hero2.hp,
                    maxHp: hero2.maxHp,
                    conditions: []
                },
                {
                    id: 'enemy-orc',
                    name: 'Orc',
                    initiativeBonus: 0,
                    hp: 15,
                    maxHp: 15,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        const encounterId = encounterIdMatch![1];

        // Damage both heroes (use high bonus to guarantee hits)
        // Attack hero1
        await handleExecuteCombatAction({
            encounterId,
            action: 'attack',
            actorId: 'enemy-orc',
            targetId: hero1.id,
            attackBonus: 20,
            dc: 10,
            damage: 15
        }, mockCtx);

        // Advance turn to reset action economy for the orc
        await handleAdvanceTurn({ encounterId }, mockCtx);
        await handleAdvanceTurn({ encounterId }, mockCtx);
        await handleAdvanceTurn({ encounterId }, mockCtx);

        // Attack hero2
        await handleExecuteCombatAction({
            encounterId,
            action: 'attack',
            actorId: 'enemy-orc',
            targetId: hero2.id,
            attackBonus: 20,
            dc: 10,
            damage: 10
        }, mockCtx);

        // Get HP values after combat (before ending encounter)
        const stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        const state = extractStateJson(stateResult.content[0].text);
        const hero1InEncounter = state.participants.find((p: any) => p.id === hero1.id);
        const hero2InEncounter = state.participants.find((p: any) => p.id === hero2.id);

        expect(hero1InEncounter.hp).toBeLessThan(40); // Took damage
        expect(hero2InEncounter.hp).toBeLessThan(25); // Took damage

        const hp1AfterCombat = hero1InEncounter.hp;
        const hp2AfterCombat = hero2InEncounter.hp;

        // End encounter
        await handleEndEncounter({ encounterId }, mockCtx);

        // Verify both characters have updated HP that matches combat state
        const reloaded1 = extractEmbeddedJson(
            (await handleGetCharacter({ id: hero1.id }, mockCtx)).content[0].text,
            "CHARACTER"
        );
        const reloaded2 = extractEmbeddedJson(
            (await handleGetCharacter({ id: hero2.id }, mockCtx)).content[0].text,
            "CHARACTER"
        );

        expect(reloaded1.hp).toBe(hp1AfterCombat);
        expect(reloaded2.hp).toBe(hp2AfterCombat);
    });

    it('should not sync HP for enemies/NPCs that are not in character table', async () => {
        // Create a player character
        const heroResult = await handleCreateCharacter({
            name: 'Hero',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 30,
            maxHp: 30,
            ac: 15,
            level: 2,
            provisionEquipment: false
        }, mockCtx);
        const hero = extractEmbeddedJson(heroResult.content[0].text, "CHARACTER");

        // Create encounter with ad-hoc enemy (not in character table)
        const encounterResult = await handleCreateEncounter({
            seed: 'adhoc-enemy-test',
            participants: [
                {
                    id: hero.id,
                    name: hero.name,
                    initiativeBonus: 2,
                    hp: hero.hp,
                    maxHp: hero.maxHp,
                    conditions: []
                },
                {
                    id: 'random-goblin-123',
                    name: 'Random Goblin',
                    initiativeBonus: 1,
                    hp: 7,
                    maxHp: 7,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        const encounterId = encounterIdMatch![1];

        // Hero takes damage (use high bonus to guarantee hit)
        await handleExecuteCombatAction({
            encounterId,
            action: 'attack',
            actorId: 'random-goblin-123',
            targetId: hero.id,
            attackBonus: 20,
            dc: 10,
            damage: 12
        }, mockCtx);

        // Get hero HP after combat
        const stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        const state = extractStateJson(stateResult.content[0].text);
        const heroInEncounter = state.participants.find((p: any) => p.id === hero.id);
        expect(heroInEncounter.hp).toBeLessThan(30); // Took damage
        const hpAfterCombat = heroInEncounter.hp;

        // End encounter - should NOT throw error for missing enemy in DB
        await handleEndEncounter({ encounterId }, mockCtx);

        // Hero HP should be synced to match combat state
        const reloadedHero = extractEmbeddedJson(
            (await handleGetCharacter({ id: hero.id }, mockCtx)).content[0].text,
            "CHARACTER"
        );
        expect(reloadedHero.hp).toBe(hpAfterCombat);

        // Ad-hoc enemy should not cause any errors (it's not in character table)
        // This test passes if no exception was thrown
    });
});

/**
 * PLAYTEST-FIX: HP Synchronization Between character_manage and combat_manage
 *
 * Player Experience:
 * I used character_manage to update an NPC's HP during combat, but combat_manage get
 * still shows the old HP value in the initiative display.
 *
 * Root Cause:
 * Combat engine holds participants in memory. When character_manage updates the DB,
 * the in-memory combat state isn't updated. We now sync FROM DB before display.
 */
describe('PLAYTEST-FIX: HP Sync from character_manage to combat display', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    it('should reflect character_manage HP updates in combat_manage get', async () => {
        // 1. Create a character
        const charResult = await handleCreateCharacter({
            name: 'Sync Test Hero',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 50,
            maxHp: 50,
            ac: 15,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        // 2. Create encounter with this character
        const encounterResult = await handleCreateEncounter({
            seed: 'hp-sync-test',
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiativeBonus: 2,
                    hp: 50,
                    maxHp: 50,
                    conditions: []
                },
                {
                    id: 'enemy-test',
                    name: 'Test Enemy',
                    initiativeBonus: 0,
                    hp: 20,
                    maxHp: 20,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        const encounterId = encounterIdMatch![1];

        // 3. Verify initial HP in combat state
        let stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        let state = extractStateJson(stateResult.content[0].text);
        let heroInCombat = state.participants.find((p: any) => p.id === character.id);
        expect(heroInCombat.hp).toBe(50);

        // 4. Update HP via character_manage (simulating external update)
        const db = getDb(':memory:');
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(db);
        charRepo.update(character.id, { hp: 30 }); // Reduce to 30 HP

        // 5. Get encounter state again - should reflect DB value
        stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        state = extractStateJson(stateResult.content[0].text);
        heroInCombat = state.participants.find((p: any) => p.id === character.id);

        // CRITICAL: HP should now show 30, not 50
        expect(heroInCombat.hp).toBe(30);
    });

    it('should show DEFEATED status when HP set to 0 via character_manage', async () => {
        // Create character and encounter
        const charResult = await handleCreateCharacter({
            name: 'Defeat Test',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 25,
            maxHp: 25,
            ac: 14,
            level: 2,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        const encounterResult = await handleCreateEncounter({
            seed: 'defeat-sync-test',
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiativeBonus: 2,
                    hp: 25,
                    maxHp: 25,
                    conditions: []
                },
                {
                    id: 'enemy-2',
                    name: 'Enemy',
                    initiativeBonus: 0,
                    hp: 20,
                    maxHp: 20,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        const encounterId = encounterIdMatch![1];

        // Set HP to 0 via character repo (simulating character_manage update)
        const db = getDb(':memory:');
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(db);
        charRepo.update(character.id, { hp: 0 });

        // Get state - should show defeated
        const stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        const state = extractStateJson(stateResult.content[0].text);
        const heroInCombat = state.participants.find((p: any) => p.id === character.id);

        expect(heroInCombat.hp).toBe(0);
        expect(heroInCombat.isDefeated).toBe(true);
    });

    it('should sync HP in advance_turn display', async () => {
        // Create character and encounter
        const charResult = await handleCreateCharacter({
            name: 'Advance Sync',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 40,
            maxHp: 40,
            ac: 15,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        const encounterResult = await handleCreateEncounter({
            seed: 'advance-sync-test',
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiativeBonus: 5,
                    hp: 40,
                    maxHp: 40,
                    conditions: []
                },
                {
                    id: 'enemy-3',
                    name: 'Enemy',
                    initiativeBonus: 0,
                    hp: 15,
                    maxHp: 15,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);

        const encounterText = encounterResult.content[0].text;
        const encounterIdMatch = encounterText.match(/Encounter ID: (encounter-[^\n]+)/);
        const encounterId = encounterIdMatch![1];

        // Update HP externally
        const db = getDb(':memory:');
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(db);
        charRepo.update(character.id, { hp: 22 });

        // Advance turn - the returned state should show synced HP
        const advanceResult = await handleAdvanceTurn({ encounterId }, mockCtx);
        const state = extractStateJson(advanceResult.content[0].text);
        const heroInCombat = state.participants.find((p: any) => p.id === character.id);

        expect(heroInCombat.hp).toBe(22);

        // Ponytail #13: the DB sync runs BEFORE saveState in handleAdvanceTurn,
        // so the encounter row persists the synced HP too (not a stale row).
        const { EncounterRepository } = await import('../../src/storage/repos/encounter.repo');
        const persisted = new EncounterRepository(getDb()).loadState(encounterId);
        const persistedHero = persisted.participants.find((p: any) => p.id === character.id);
        expect(persistedHero.hp).toBe(22);
    });

    it('persists the final engine state when the encounter ends (Ponytail #13)', async () => {
        const charResult = await handleCreateCharacter({
            name: 'End Persist',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 40,
            maxHp: 40,
            ac: 15,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        const encounterResult = await handleCreateEncounter({
            seed: 'end-persist-test',
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiativeBonus: 5,
                    hp: 40,
                    maxHp: 40,
                    conditions: []
                }
            ]
        }, mockCtx);
        const encounterId = encounterResult.content[0].text.match(/Encounter ID: (encounter-[^\n]+)/)![1];

        await handleEndEncounter({ encounterId }, mockCtx);

        const { EncounterRepository } = await import('../../src/storage/repos/encounter.repo');
        const repo = new EncounterRepository(getDb());
        const row = repo.findById(encounterId);
        expect(row).toBeDefined();
        // saveState runs BEFORE end(), so the final engine state is persisted
        // with the completed status (not a stale 'active' row).
        expect(row!.status).toBe('completed');
        expect(row!.tokens).toBeTruthy();
    });
});

/**
 * AF-02: End-of-turn condition ticks must survive advance_turn.
 *
 * The engine applies Burning/Hellfire/Laceration damage to participant HP
 * inside nextTurnWithConditions, but handleAdvanceTurn only synced
 * DB → engine and saved the encounter row — the characters row kept the
 * pre-tick HP, so the next DB → engine sync resurrected it. Advance now
 * syncs BEFORE the tick (mid-combat heals are respected, Ponytail #13
 * kept) and writes the post-tick HP back to the characters rows after.
 */
describe('AF-02: end-of-turn condition ticks persist', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    async function createBurningSetup(seed: string, dbHp: number) {
        const charResult = await handleCreateCharacter({
            name: 'Tick Hero',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 40,
            maxHp: 40,
            ac: 15,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        const encounterResult = await handleCreateEncounter({
            seed,
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiative: 20,   // pre-set: the character is first, on turn
                    hp: 40,
                    maxHp: 40,
                    conditions: []
                },
                {
                    id: 'enemy-tick',
                    name: 'Enemy',
                    initiative: 5,
                    hp: 15,
                    maxHp: 15,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);
        const encounterId = encounterResult.content[0].text.match(/Encounter ID: (encounter-[^\n]+)/)![1];

        // Burning: 3 damage at end of every turn, permanent duration.
        const engine = getCombatManager().get(`${mockCtx.sessionId}:${encounterId}`)!;
        engine.applyCondition(character.id, {
            type: ConditionType.BURNING,
            durationType: DurationType.PERMANENT,
            ongoingEffects: [{ type: 'damage', amount: 3, trigger: 'end_of_turn' }]
        });

        // Optional mid-combat character_manage change (DB is source of truth).
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(getDb());
        if (dbHp !== 40) charRepo.update(character.id, { hp: dbHp });

        return { characterId: character.id, encounterId, charRepo };
    }

    it('keeps tick damage on the engine token AND the characters row', async () => {
        const { characterId, encounterId, charRepo } = await createBurningSetup('af-02-tick', 40);

        // Character is on turn (initiative 20) — advance runs HER tick.
        await handleAdvanceTurn({ encounterId }, mockCtx);

        // Engine token keeps the tick damage (40 − 3 = 37)…
        const engine = getCombatManager().get(`${mockCtx.sessionId}:${encounterId}`)!;
        expect(engine.getState()!.participants.find(p => p.id === characterId)!.hp).toBe(37);
        // …and the characters row got it too (AF-02 write-back).
        expect(charRepo.findById(characterId)!.hp).toBe(37);

        // A subsequent get agrees — the DB→engine sync no longer clobbers.
        const stateResult = await handleGetEncounterState({ encounterId }, mockCtx);
        const state = extractStateJson(stateResult.content[0].text);
        expect(state.participants.find((p: any) => p.id === characterId).hp).toBe(37);
    });

    it('respects a mid-combat character_manage heal before the tick runs', async () => {
        // DB healed to 50 while the engine token sits at 40.
        const { characterId, encounterId, charRepo } = await createBurningSetup('af-02-heal', 50);

        await handleAdvanceTurn({ encounterId }, mockCtx);

        // Step 1 sync: engine 40 → 50. Tick: 50 − 3 = 47. Write-back: DB 47.
        const engine = getCombatManager().get(`${mockCtx.sessionId}:${encounterId}`)!;
        expect(engine.getState()!.participants.find(p => p.id === characterId)!.hp).toBe(47);
        expect(charRepo.findById(characterId)!.hp).toBe(47);
    });
});

/**
 * A6: syncParticipantHpToDb's blanket catch swallowed every error from
 * findById/update, so a real sync failure committed a stale characters.hp
 * row against the fresh engine state. Real errors now propagate and the
 * unit rolls the whole action back.
 */
describe('AF-02: participant HP sync failure rolls back the action (A6)', () => {
    beforeEach(() => {
        closeDb();
        getDb(':memory:');
        clearCombatState();
    });

    afterEach(() => {
        closeTestDb();
    });

    // Same shape as the AF-02 fixture above, with two changes:
    // - unitTier: 'pc' makes the encounter Lyrian, where applyDamage goes
    //   negative instead of clamping at 0 (legacy clamps, "mortally wounded")
    //   — that lets the tick push HP out of the characters.hp integer domain.
    // - the burning amount is parameterized.
    async function createUnsyncableSetup(seed: string, burningAmount: number) {
        const charResult = await handleCreateCharacter({
            name: 'Sync Hero',
            stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 },
            hp: 40,
            maxHp: 40,
            ac: 15,
            level: 3,
            provisionEquipment: false
        }, mockCtx);
        const character = extractEmbeddedJson(charResult.content[0].text, "CHARACTER");

        const encounterResult = await handleCreateEncounter({
            seed,
            participants: [
                {
                    id: character.id,
                    name: character.name,
                    initiative: 20,   // pre-set: the character is first, on turn
                    hp: 40,
                    maxHp: 40,
                    unitTier: 'pc',   // Lyrian evidence -> no 0-clamp on damage
                    conditions: []
                },
                {
                    id: 'enemy-sync',
                    name: 'Enemy',
                    initiative: 5,
                    hp: 15,
                    maxHp: 15,
                    isEnemy: true,
                    conditions: []
                }
            ]
        }, mockCtx);
        const encounterId = encounterResult.content[0].text.match(/Encounter ID: (encounter-[^\n]+)/)![1];

        const engine = getCombatManager().get(`${mockCtx.sessionId}:${encounterId}`)!;
        engine.applyCondition(character.id, {
            type: ConditionType.BURNING,
            durationType: DurationType.PERMANENT,
            ongoingEffects: [{ type: 'damage', amount: burningAmount, trigger: 'end_of_turn' }]
        });

        return { characterId: character.id as string, encounterId };
    }

    it('propagates a failed HP write-back so the unit rolls the action back', async () => {
        const { characterId, encounterId } = await createUnsyncableSetup('af-02-sync-fail', Infinity);

        await expect(atomic(() => handleAdvanceTurn({ encounterId }, mockCtx))).rejects.toThrow();

        // Rolled back: neither the characters row nor the engine token moved.
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(getDb());
        expect(charRepo.findById(characterId)!.hp).toBe(40);
        const engine = getCombatManager().get(`${mockCtx.sessionId}:${encounterId}`)!;
        expect(engine.getState()!.participants.find(p => p.id === characterId)!.hp).toBe(40);
    });

    it('negative control: a rowless participant does not break the other syncs', async () => {
        const { characterId, encounterId } = await createUnsyncableSetup('af-02-sync-ok', 3);

        await handleAdvanceTurn({ encounterId }, mockCtx); // no throw

        // 40 − 3 burning damage written back to the characters row (AF-02).
        const { CharacterRepository } = await import('../../src/storage/repos/character.repo');
        const charRepo = new CharacterRepository(getDb());
        expect(charRepo.findById(characterId)!.hp).toBe(37);
    });
});
