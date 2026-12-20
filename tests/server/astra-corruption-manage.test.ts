/**
 * P9.3 — Astra Corruption wiring into character_manage:
 * the `evaluate_astra_exposure` action (aliases `astra_exposure` /
 * `apply_astra_corruption`) wraps the merged pure engine
 * `src/engine/lyrian/astra-corruption.ts`.
 *
 * Canon: rulebook-0.13.3.md § "Astra corruption:" (L1660-1665):
 * - "A player's astra resistance is equal to their Spirit Core / 500
 *   rounded down."
 * - Level difference = area astra level − Astra Resistance, mapped 1:1 onto
 *   the 8-row "Level difference" table (stages 0-7, cumulative effects).
 * - Stage 7: "The character is lost and is replaced by a Fiend." — the
 *   handler persists the level AND records the 'Fiend' marker.
 * - clear: true resets corruption to 0 (leaving the area / cured / GM
 *   override) and removes the Fiend marker.
 *
 * Coverage: dry-run vs persistent application across all 8 stages, Spirit
 * Core resistance scaling floor(SC/500), derived stats immediately
 * reflecting stage 2 (-1 main stats) and stage 5 (halved speed) after
 * apply: true, stage 7 Fiend transformation persistence, and clear reset.
 */
import { handleCharacterManage, CharacterManageTool } from '../../src/server/consolidated/character-manage.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import {
    ASTRA_CORRUPTION_STAGES,
    computeAstraResistance,
} from '../../src/engine/lyrian/astra-corruption.js';

/** Extract the embedded JSON (or plain JSON) from a formatted MCP response. */
function extractJson(text: string): any {
    const jsonMatch = text.match(/<!-- \w+_JSON\n([\s\S]*?)\n\w+_JSON -->/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(text);
}

/**
 * Rulebook example (Character Creation step 2): Power 4 / Focus 3 /
 * Agility 5 / Toughness 4 — a legal [5,4,4,3] assignment in any order.
 */
const BASE_MAIN = { power: 4, focus: 3, agility: 5, toughness: 4 };
/** A legal [5,4,3,2,1] sub-stat assignment. */
const BASE_SUB = { fitness: 5, cunning: 4, reason: 3, awareness: 2, presence: 1 };

const ctx = { sessionId: 'test', worldId: '' };

async function createLyrian(payload: Record<string, unknown>) {
    const result = await handleCharacterManage({
        action: 'create',
        name: 'Lyrian Test',
        ...payload,
    }, ctx);
    return { data: extractJson(result.content[0].text), isError: result.isError };
}

describe('character_manage:evaluate_astra_exposure — Astra Corruption (P9.3)', () => {
    let db: ReturnType<typeof getDb>;
    let characterRepo: CharacterRepository;

    beforeEach(() => {
        closeDb();
        db = getDb(':memory:');
        characterRepo = new CharacterRepository(db);
    });

    async function createPc(): Promise<any> {
        const { data } = await createLyrian({
            primaryRace: 'chimera',
            ancestry: 'Bearfolk',
            mainStats: BASE_MAIN,
            subStats: BASE_SUB,
        });
        expect(data.success).toBe(true);
        return data;
    }

    async function evaluate(args: Record<string, unknown>) {
        const result = await handleCharacterManage({
            action: 'evaluate_astra_exposure',
            ...args,
        }, ctx);
        return { data: extractJson(result.content[0].text), text: result.content[0].text };
    }

    // ─────────────────────────────────────────────────────────────────────
    // Routing + registration surface
    // ─────────────────────────────────────────────────────────────────────
    it('routes the astra_exposure / apply_astra_corruption aliases to the handler', async () => {
        const pc = await createPc();
        for (const alias of ['astra_exposure', 'apply_astra_corruption']) {
            const result = await handleCharacterManage({
                action: alias,
                characterId: pc.id,
                areaAstraLevel: 2,
            }, ctx);
            const data = extractJson(result.content[0].text);
            expect(data.stage).toBe(2);
            expect(data.applied).toBe(true);
        }
    });

    it('errors on an unknown character', async () => {
        const { data } = await evaluate({ characterId: 'no-such-character', areaAstraLevel: 3 });
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/not found/);
    });

    it('top-level inputSchema declares areaAstraLevel / apply / clear (withSession stripping)', () => {
        const parsed = CharacterManageTool.inputSchema.parse({
            action: 'evaluate_astra_exposure',
            characterId: 'some-id',
            areaAstraLevel: 3,
            apply: false,
            clear: true,
        });
        expect(parsed.areaAstraLevel).toBe(3);
        expect(parsed.apply).toBe(false);
        expect(parsed.clear).toBe(true);
    });

    // ─────────────────────────────────────────────────────────────────────
    // All 8 stages: dry-run vs persistent
    // ─────────────────────────────────────────────────────────────────────
    it.each([0, 1, 2, 3, 4, 5, 6, 7])(
        'stage %i: dry-run evaluates without persisting; apply (default) persists',
        async (stage) => {
            const pc = await createPc();

            // Dry-run: the full structured result is reported, nothing is stored.
            const dry = await evaluate({ characterId: pc.id, areaAstraLevel: stage, apply: false });
            expect(dry.data.stage).toBe(stage);
            // Spirit Core 0 → resistance 0 → level difference == area level.
            expect(dry.data.astraResistance).toBe(0);
            expect(dry.data.levelDifference).toBe(stage);
            expect(dry.data.previousStage).toBe(0);
            expect(dry.data.applied).toBe(false);
            expect(characterRepo.findById(pc.id)!.astraCorruptionLevel).toBe(0);

            // Apply (omitted => default true): persists astraCorruptionLevel = stage.
            const applied = await evaluate({ characterId: pc.id, areaAstraLevel: stage });
            expect(applied.data.applied).toBe(true);
            expect(applied.data.stage).toBe(stage);
            expect(characterRepo.findById(pc.id)!.astraCorruptionLevel).toBe(stage);
        },
    );

    // ─────────────────────────────────────────────────────────────────────
    // Spirit Core resistance scaling
    // ─────────────────────────────────────────────────────────────────────
    it('scales Astra Resistance with Spirit Core: floor(SC / 500)', async () => {
        const pc = await createPc();
        // SC 2500 → resistance 5; area 7 → difference 2 → stage 2.
        await handleCharacterManage({ action: 'update', characterId: pc.id, spiritCore: 2500 }, ctx);
        const reduced = await evaluate({ characterId: pc.id, areaAstraLevel: 7, apply: false });
        expect(reduced.data.astraResistance).toBe(5);
        expect(reduced.data.levelDifference).toBe(2);
        expect(reduced.data.stage).toBe(2);

        // Area 5 vs resistance 5 → difference 0 → fully resisted (stage 0).
        const resisted = await evaluate({ characterId: pc.id, areaAstraLevel: 5, apply: false });
        expect(resisted.data.astraResistance).toBe(5);
        expect(resisted.data.levelDifference).toBe(0);
        expect(resisted.data.stage).toBe(0);

        // Boundary: 499 → 0, 500 → 1 (engine agreement).
        await handleCharacterManage({ action: 'update', characterId: pc.id, spiritCore: 499 }, ctx);
        expect((await evaluate({ characterId: pc.id, areaAstraLevel: 1, apply: false })).data.astraResistance).toBe(0);
        await handleCharacterManage({ action: 'update', characterId: pc.id, spiritCore: 500 }, ctx);
        const atBoundary = await evaluate({ characterId: pc.id, areaAstraLevel: 1, apply: false });
        expect(atBoundary.data.astraResistance).toBe(1);
        expect(atBoundary.data.stage).toBe(0);
        expect(computeAstraResistance(500)).toBe(1);
    });

    // ─────────────────────────────────────────────────────────────────────
    // Verbatim symptoms + cumulative mechanical effects
    // ─────────────────────────────────────────────────────────────────────
    it('returns the verbatim rulebook symptoms and cumulative mechanical effects per stage', async () => {
        const pc = await createPc();
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 4, apply: false });

        const stageDef = ASTRA_CORRUPTION_STAGES[4];
        expect(data.symptoms).toEqual({
            physical: stageDef.physicalSymptoms,
            mental: stageDef.mentalSymptoms,
            gameplay: stageDef.gameplayEffects,
        });
        // Source spelling quirks preserved ("bleeding from nose ears").
        expect(data.symptoms.physical).toContain('nose ears');

        // Stage 4 = cumulative inheritance of stages 2-4.
        expect(data.mechanicalEffects).toEqual({
            mainStatPenalty: -1,
            autoFailPerception: true,
            fullMoveTrueDamage: true,
            cannotDisengage: true,
            inflictsWeakened: true,
            forcedClosestEnemy: true,
            autoFailReason: true,
            dropsHeldItemsEndOfTurn: false,
            speedHalved: false,
            attacksClosestCreature: false,
            transformedIntoFiend: false,
        });
    });

    it('reports previousStage / stageChange / worsened against the stored stage', async () => {
        const pc = await createPc();
        await evaluate({ characterId: pc.id, areaAstraLevel: 3 });
        const escalated = await evaluate({ characterId: pc.id, areaAstraLevel: 6, apply: false });
        expect(escalated.data.previousStage).toBe(3);
        expect(escalated.data.stage).toBe(6);
        expect(escalated.data.stageChange).toBe(3);
        expect(escalated.data.worsened).toBe(true);
    });

    // ─────────────────────────────────────────────────────────────────────
    // Derived stats immediately reflect the applied stage
    // ─────────────────────────────────────────────────────────────────────
    it('stage 2 apply: updatedDerivedStats carry the -1 main-stat penalty (sub stats untouched)', async () => {
        const pc = await createPc();
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 2 });

        const expectedMain = {
            power: pc.mainStats.power - 1,
            focus: pc.mainStats.focus - 1,
            agility: pc.mainStats.agility - 1,
            toughness: pc.mainStats.toughness - 1,
        };
        expect(data.updatedDerivedStats.effectiveStats).toMatchObject(expectedMain);
        // "All primary stats -1." — sub stats are NOT penalized.
        expect(data.updatedDerivedStats.effectiveStats.fitness).toBe(pc.subStats.fitness);
        expect(data.updatedDerivedStats.effectiveStats.cunning).toBe(pc.subStats.cunning);
        expect(data.updatedDerivedStats.effectiveStats.reason).toBe(pc.subStats.reason);
        expect(data.updatedDerivedStats.effectiveStats.awareness).toBe(pc.subStats.awareness);
        expect(data.updatedDerivedStats.effectiveStats.presence).toBe(pc.subStats.presence);
        // HP derives from penalized Toughness.
        expect(data.updatedDerivedStats.maxHp).toBe(20 + expectedMain.toughness * 10);
    });

    it('stage 5 apply: updatedDerivedStats halve Speed and carry the Weakened caps', async () => {
        const pc = await createPc();
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 5 });

        expect(data.mechanicalEffects.speedHalved).toBe(true);
        expect(data.mechanicalEffects.inflictsWeakened).toBe(true);
        // Cumulative inheritance through stage 5.
        expect(data.mechanicalEffects.mainStatPenalty).toBe(-1);
        expect(data.mechanicalEffects.autoFailPerception).toBe(true);
        expect(data.mechanicalEffects.autoFailReason).toBe(true);
        expect(data.mechanicalEffects.forcedClosestEnemy).toBe(true);
        expect(data.mechanicalEffects.dropsHeldItemsEndOfTurn).toBe(true);

        // Base speed 20 → halved; Weakened caps AP at 2 / RP at 1.
        expect(data.updatedDerivedStats.speed).toBe(10);
        expect(data.updatedDerivedStats.maxAp).toBe(2);
        expect(data.updatedDerivedStats.maxRp).toBe(1);
    });

    // ─────────────────────────────────────────────────────────────────────
    // Stage 7 Fiend transformation
    // ─────────────────────────────────────────────────────────────────────
    it('stage 7 apply: persists the level AND the Fiend marker (idempotent)', async () => {
        const pc = await createPc();
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 7 });

        expect(data.stage).toBe(7);
        expect(data.mechanicalEffects.transformedIntoFiend).toBe(true);
        expect(data.fiendTransformationWarning).toBeDefined();

        let persisted = characterRepo.findById(pc.id)!;
        expect(persisted.astraCorruptionLevel).toBe(7);
        expect((persisted.conditions ?? []).map((c: { name: string }) => c.name)).toContain('Fiend');

        // Re-applying stage 7 does not duplicate the marker.
        await evaluate({ characterId: pc.id, areaAstraLevel: 7 });
        persisted = characterRepo.findById(pc.id)!;
        expect(persisted.conditions.filter((c: { name: string }) => c.name === 'Fiend')).toHaveLength(1);
    });

    it('stage 7 dry-run: warns and reports the transformation without persisting', async () => {
        const pc = await createPc();
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 7, apply: false });
        expect(data.stage).toBe(7);
        expect(data.fiendTransformationWarning).toBeDefined();
        expect(characterRepo.findById(pc.id)!.astraCorruptionLevel).toBe(0);
        expect((characterRepo.findById(pc.id)!.conditions ?? [])
            .map((c: { name: string }) => c.name)).not.toContain('Fiend');
    });

    // ─────────────────────────────────────────────────────────────────────
    // clear: true reset
    // ─────────────────────────────────────────────────────────────────────
    it('clear: true resets corruption to 0 and removes the Fiend marker', async () => {
        const pc = await createPc();
        await evaluate({ characterId: pc.id, areaAstraLevel: 7 });
        expect(characterRepo.findById(pc.id)!.astraCorruptionLevel).toBe(7);

        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 0, clear: true });
        expect(data.cleared).toBe(true);
        expect(data.previousStage).toBe(7);
        expect(data.stage).toBe(0);
        expect(data.symptoms.gameplay).toBe('None');

        const persisted = characterRepo.findById(pc.id)!;
        expect(persisted.astraCorruptionLevel).toBe(0);
        expect((persisted.conditions ?? []).map((c: { name: string }) => c.name)).not.toContain('Fiend');
    });

    it('clear: true with apply: false dry-runs the reset', async () => {
        const pc = await createPc();
        await evaluate({ characterId: pc.id, areaAstraLevel: 5 });
        const { data } = await evaluate({ characterId: pc.id, areaAstraLevel: 0, clear: true, apply: false });
        expect(data.cleared).toBe(true);
        expect(data.applied).toBe(false);
        expect(data.stage).toBe(0);
        expect(characterRepo.findById(pc.id)!.astraCorruptionLevel).toBe(5);
    });

    // ─────────────────────────────────────────────────────────────────────
    // Rich-text formatting
    // ─────────────────────────────────────────────────────────────────────
    it('renders the rich-text exposure report', async () => {
        const pc = await createPc();
        const { text } = await evaluate({ characterId: pc.id, areaAstraLevel: 5 });
        expect(text).toContain('ASTRA EXPOSURE');
        expect(text).toContain('Astra Resistance');
        expect(text).toContain('Level Difference');
        expect(text).toContain('Symptoms');
        expect(text).toContain('Mechanical Effects');
        expect(text).toContain('Stage');
    });
});