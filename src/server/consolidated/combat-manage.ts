/**
 * Consolidated Combat Management Tool
 * Replaces 7 separate tools for encounter lifecycle management:
 * create_encounter, get_encounter_state, end_encounter, load_encounter,
 * advance_turn, roll_death_save, execute_lair_action
 *
 * P6.8b: the Lyrian Encounter Conclusion Phase (`conclude` — 5 steps:
 * conclusion actions, deaths/stabilization, 1d10 injury table, loot, EXP)
 * and the Lyrian condition surface (`apply_condition` / `remove_condition`
 * / `clear_burning`). Lyrian encounters reject the 5e death_save/lair_action
 * with guiding errors (kept at P12.4: legacy encounters run the 5e path).
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import {
    handleCreateEncounter,
    handleGetEncounterState,
    handleEndEncounter,
    handleLoadEncounter,
    handleAdvanceTurn,
    handleRollDeathSave,
    handleExecuteLairAction,
    getEncounterRuleset,
    resolveCombatEngine
} from '../handlers/combat-handlers.js';
import {
    expandCreatureTemplate, listAllTemplates, generateLyrianEnemy, listLyrianEnemyPresets,
    type CreaturePreset, type LyrianGeneratedEnemy
} from '../../data/creature-presets.js';
import { LyrianParticipantStateShape } from '../../schema/encounter.js';
import { LYRIAN_INJURY_TYPES, type LyrianInjury } from '../../schema/character.js';
import { getDomainServices } from '../domain-services.js';
import { CombatEngine, type CombatParticipant } from '../../engine/combat/engine.js';
import { ConditionType } from '../../engine/combat/conditions.js';
import { resolveEncounterConclusion } from '../../engine/combat/encounter-conclusion.js';
import { LYRIAN_CONDITION_IDS } from '../../engine/combat/lyrian-conditions.js';
import { getCombatManager } from '../state/combat-manager.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { LyrianProgressionService } from '../../services/lyrian-progression.service.js';
import { getDb } from '../../storage/index.js';
import { getAgentRuntime, buildAgentRuntime } from '../../agent/runtime/deps.js';
import { invokeAgent } from '../../agent/runtime/invoke.js';
import { ProviderFactory } from '../../agent/provider/factory.js';
import { extractResultData } from './response-utils.js';
import { buildDiscordTrackerPayload } from '../utils/discord-combat-tracker.js';
import {
    computeResourcePercent,
    mergeAssessedInfo,
    REVEAL_STATS_MODES,
    resolveRevealStatsMode
} from '../../engine/combat/lyrian-assessment.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['create', 'get', 'end', 'load', 'advance', 'death_save', 'lair_action', 'spawn_quick_enemy', 'get_history', 'conclude', 'apply_condition', 'remove_condition', 'clear_burning', 'discord_tracker', 'reveal_stats'] as const;
type CombatManageAction = typeof ACTIONS[number];

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const ParticipantSchema = z.object({
    id: z.string(),
    name: z.string(),
    initiativeBonus: z.number().int().default(0),
    initiative: z.number().int().optional().describe('Optional pre-rolled initiative; otherwise the engine rolls it'),
    hp: z.number().int().nonnegative(), // Allow 0 HP for dying characters
    maxHp: z.number().int().positive(),
    ac: z.number().int().min(0).optional()
        .describe('Armor Class. If omitted, falls back to attacker-side derivation.'),
    isEnemy: z.boolean().optional(),
    /**
     * Convenience alias for `isEnemy`. Values "enemy" / "hostile" map to
     * isEnemy=true; "party" / "ally" / "friendly" / "neutral" map to false.
     * If both `side` and `isEnemy` are provided, `isEnemy` wins.
     */
    side: z.enum(['party', 'enemy', 'hostile', 'ally', 'friendly', 'neutral']).optional(),
    conditions: z.array(z.string()).default([]),
    position: z.object({
        x: z.number(),
        y: z.number(),
        z: z.number().optional()
    }).optional(),
    resistances: z.array(z.string()).optional(),
    vulnerabilities: z.array(z.string()).optional(),
    immunities: z.array(z.string()).optional(),
    // P6.1: Lyrian combat state (unitTier/mainStats/AP/RP/...) — supplied at
    // creation; the engine materializes canon defaults when omitted.
    ...LyrianParticipantStateShape
});

/**
 * Coerce a participant's `side` into an `isEnemy` boolean.
 * Explicit `isEnemy` wins; otherwise derived from `side`.
 */
function deriveIsEnemy(p: { isEnemy?: boolean; side?: string }): boolean | undefined {
    if (typeof p.isEnemy === 'boolean') return p.isEnemy;
    if (!p.side) return undefined;
    return p.side === 'enemy' || p.side === 'hostile';
}

// Some MCP transports / hosts serialize nested object parameters as JSON strings.
// Preprocess so callers can pass either a literal object OR a JSON-stringified object
// and we end up with a real object before the inner schema validates.
const TerrainSchema = z.preprocess(
    (val) => {
        if (typeof val === 'string' && val.trim().startsWith('{')) {
            try { return JSON.parse(val); } catch { return val; }
        }
        return val;
    },
    z.object({
        obstacles: z.array(z.string()).default([]),
        difficultTerrain: z.array(z.string()).optional(),
        water: z.array(z.string()).optional()
    }).optional()
);

const CreateSchema = z.object({
    action: z.literal('create'),
    seed: z.string().default('combat').describe('Seed for deterministic combat resolution'),
    participants: z.array(ParticipantSchema).min(1),
    terrain: TerrainSchema
});

const GetSchema = z.object({
    action: z.literal('get'),
    encounterId: z.string().describe('The ID of the encounter')
});

const EndSchema = z.object({
    action: z.literal('end'),
    encounterId: z.string().describe('The ID of the encounter')
});

const LoadSchema = z.object({
    action: z.literal('load'),
    encounterId: z.string().describe('The ID of the encounter to load')
});

const AdvanceSchema = z.object({
    action: z.literal('advance'),
    encounterId: z.string().describe('The ID of the encounter')
});

const DeathSaveSchema = z.object({
    action: z.literal('death_save'),
    encounterId: z.string().describe('The ID of the encounter'),
    characterId: z.string().describe('The ID of the character at 0 HP')
});

const LairActionSchema = z.object({
    action: z.literal('lair_action'),
    encounterId: z.string().describe('The ID of the encounter'),
    actionDescription: z.string().describe('Description of the lair action (legacy 5e; Lyrian encounters have no LAIR slot)'),
    targetIds: z.array(z.string()).optional(),
    damage: z.number().int().min(0).optional(),
    damageType: z.string().optional(),
    savingThrow: z.object({
        ability: z.enum(['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma']),
        dc: z.number().int().min(1).max(30)
    }).optional(),
    halfDamageOnSave: z.boolean().default(true)
});

const SpawnQuickEnemySchema = z.object({
    action: z.literal('spawn_quick_enemy'),
    creature: z.string().describe('Creature name or template (e.g., "goblin", "orc:warrior")'),
    count: z.number().int().min(1).max(10).default(1).describe('Number of enemies to spawn'),
    position: z.object({ x: z.number(), y: z.number() }).optional().describe('Starting position (defaults to random)'),
    encounterId: z.string().optional().describe('Add to existing encounter (creates new if omitted)'),
    seed: z.string().optional().describe('Seed for deterministic combat (auto-generated if omitted)')
});

const GetHistorySchema = z.object({
    action: z.literal('get_history'),
    encounterId: z.string().describe('The ID of the encounter'),
    round: z.number().int().optional().describe('Get actions from a specific round (omit for all)'),
    limit: z.number().int().min(1).max(100).default(20).describe('Max actions to return (default 20)')
});

// ═══════════════════════════════════════════════════════════════════════════
// P6.8b — ENCOUNTER CONCLUSION + LYRIAN CONDITIONS
// ═══════════════════════════════════════════════════════════════════════════

const ConcludeSchema = z.object({
    action: z.literal('conclude'),
    encounterId: z.string().describe('The ID of the encounter'),
    conclusionActions: z.array(z.object({
        participantId: z.string(),
        action: z.enum(['draw_mana', 'gather_parts', 'scavenge', 'second_wind', 'treat_conditions']),
        gatherTargetTier: z.enum(['grunt', 'heroic', 'boss']).optional().describe('Gather Parts: tier of the slain monster (DC 15/20/25)'),
        gatherRollTotal: z.number().int().optional().describe('Gather Parts: the survival check roll total (1d20 + Survival)'),
        treatKit: z.enum(['medical_kit', 'surgery_kit']).optional().describe('Treat Conditions: the kit used'),
        treatEffectRemoved: z.string().optional().describe('Treat Conditions: the harmful effect removed')
    })).optional().describe('Step 1 — one Encounter Conclusion action per PC (rulebook L886-898)'),
    effectInjuries: z.array(z.object({
        participantId: z.string(),
        injuryTypes: z.array(z.enum(LYRIAN_INJURY_TYPES)).optional()
    })).optional().describe('Injuries inflicted by injury-causing abilities (stack with the downed injury)'),
    lootShares: z.array(z.object({
        participantId: z.string(),
        clim: z.number().int().min(0).optional(),
        items: z.array(z.string()).optional()
    })).optional().describe('Step 4 — GM-decided loot distribution (Clim + items)'),
    expShares: z.array(z.object({
        participantId: z.string(),
        exp: z.number().int().min(0)
    })).optional().describe('Step 5 — GM-decided EXP distribution'),
    seed: z.string().optional().describe('Deterministic seed for the conclusion rolls (default: the encounter seeded dice)')
});

const ApplyConditionSchema = z.object({
    action: z.literal('apply_condition'),
    encounterId: z.string().describe('The ID of the encounter'),
    participantId: z.string().describe('The participant receiving the condition'),
    conditionId: z.enum(LYRIAN_CONDITION_IDS)
        .describe('Lyrian condition (31: bleeding, toxic, regrowth, burning, hellfire, stunned, weakened, ...)'),
    value: z.number().int().min(1).optional().describe('X for parameterized conditions (Blinded(2), Burning(3), ...)'),
    sourceId: z.string().optional().describe('The applier participant id (Mandate/Challenge/Charm reference appliers)'),
    applierFocus: z.number().int().optional().describe('The applier Focus — snapshotted for Regrowth/Sanctify healing + save potency'),
    roundsRemaining: z.number().int().optional().describe('Rounds until expiry (omit = until removed/dispelled/saved)'),
    expiresAt: z.enum(['start', 'end']).optional().describe('Which turn phase expires the duration (default end)'),
    saveEnds: z.boolean().optional().describe('Save ends: 2d10+Toughness vs 11+applierFocus on each end of turn'),
    weaponId: z.string().optional().describe('Disarm: the weapon the disarmed creature was wielding')
});

const RemoveConditionSchema = z.object({
    action: z.literal('remove_condition'),
    encounterId: z.string().describe('The ID of the encounter'),
    participantId: z.string().describe('The participant losing the condition'),
    conditionId: z.enum(LYRIAN_CONDITION_IDS).describe('The condition to remove'),
    explicitPetrifyRemoval: z.boolean().optional().describe('Petrify: only removed by effects that explicitly state it')
});

const ClearBurningSchema = z.object({
    action: z.literal('clear_burning'),
    encounterId: z.string().describe('The ID of the encounter'),
    participantId: z.string().describe('The Burning/Hellfire participant (spends 1 AP)'),
    burningImmune: z.boolean().optional().describe('Hellfire: the target is immune to Burning (removal never locks)')
});

// ═══════════════════════════════════════════════════════════════════════════
// CHUNK D1 — LIVE DISCORD COMBAT TRACKER
// ═══════════════════════════════════════════════════════════════════════════

const DiscordTrackerSchema = z.object({
    action: z.literal('discord_tracker'),
    encounterId: z.string().describe('The ID of the encounter'),
    hideNpcInfo: z.boolean().optional()
        .describe('Hide exact HP of enemies/NPCs behind qualitative health bands (Healthy/Wounded/Bloodied/Critical/Downed) on the player-facing panel — default true; per-token revealStats overrides')
});

const RevealStatsSchema = z.object({
    action: z.literal('reveal_stats'),
    encounterId: z.string().describe('The ID of the encounter'),
    participantId: z.string().optional().describe('Target participant ID to reveal/hide stats on'),
    targetIds: z.array(z.string()).optional().describe('Multiple target participant IDs (e.g. AoE reveal)'),
    mode: z.enum(REVEAL_STATS_MODES).optional()
        .describe('Preset mode: status_assessment, status_assessment_ii, eagle_potion, status_assessment_iii, lifebeat_sense, mana_sight, spiritual_reading, aurasense, full, hide'),
    revealStats: z.boolean().optional().describe('Full GM revealStats override (true = exact stats, false = hide)'),
    layers: z.object({
        hp: z.boolean().optional(),
        rp: z.boolean().optional(),
        mana: z.boolean().optional(),
        weaknesses: z.boolean().optional(),
        unitTier: z.boolean().optional(),
        destructibleParts: z.boolean().optional()
    }).optional().describe('Granular Lyrian assessment layers to enable (hp, rp, mana, weaknesses, unitTier, destructibleParts)'),
    source: z.string().optional().describe('Source label recorded in assessedInfo.sources (e.g. "Eagle Potion")')
});

// ═══════════════════════════════════════════════════════════════════════════
// CONTEXT HOLDER (for passing session context to handlers)
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CombatManageAction, ActionDefinition> = {
    create: {
        schema: CreateSchema,
        handler: async (params: z.infer<typeof CreateSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // Map convenience `side` field down to canonical `isEnemy` and drop `side`
            // before forwarding to handleCreateEncounter (which doesn't accept it).
            const normalizedParticipants = params.participants.map((p) => {
                const { side: _side, ...rest } = p;
                const derived = deriveIsEnemy(p);
                return derived === undefined ? rest : { ...rest, isEnemy: derived };
            });
            const originalParams = {
                seed: params.seed,
                participants: normalizedParticipants,
                terrain: params.terrain
            };
            const result = await handleCreateEncounter(originalParams, ctx);
            return extractResultData(result, 'create');
        },
        aliases: ['start', 'new', 'begin', 'init']
    },

    get: {
        schema: GetSchema,
        handler: async (params: z.infer<typeof GetSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleGetEncounterState({ encounterId: params.encounterId }, ctx);
            return extractResultData(result, 'get');
        },
        aliases: ['state', 'status', 'show']
    },

    end: {
        schema: EndSchema,
        handler: async (params: z.infer<typeof EndSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleEndEncounter({ encounterId: params.encounterId }, ctx);
            return extractResultData(result, 'end');
        },
        aliases: ['finish', 'complete', 'stop', 'close']
    },

    load: {
        schema: LoadSchema,
        handler: async (params: z.infer<typeof LoadSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleLoadEncounter({ encounterId: params.encounterId }, ctx);
            return extractResultData(result, 'load');
        },
        aliases: ['restore', 'resume', 'continue']
    },

    advance: {
        schema: AdvanceSchema,
        handler: async (params: z.infer<typeof AdvanceSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleAdvanceTurn({ encounterId: params.encounterId }, ctx);
            const data = extractResultData(result, 'advance');

            // ──────────────────────────────────────────────────────────────────
            // Agent auto-invoke hook: after initiative advances, if the new
            // current actor has an active agent with auto_on_turn=true, fire a
            // synchronous invoke and embed the response in this payload.
            // Errors here NEVER block the turn — the turn already advanced.
            // ──────────────────────────────────────────────────────────────────
            try {
                const currentTurn = (data as { currentTurn?: { id?: string; name?: string } }).currentTurn;
                const currentActorId = currentTurn?.id;
                if (currentActorId) {
                    const runtime = getAgentRuntime() ?? (() => {
                        const factory = new ProviderFactory();
                        factory.initialize();
                        return buildAgentRuntime(getDomainServices().db, factory);
                    })();

                    const agent = runtime.agentRepo.findByCharacterId(currentActorId);
                    if (agent && agent.autoOnTurn && agent.status === 'active') {
                        const round = (data as { round?: number }).round;
                        const situation = `It's your turn in encounter ${params.encounterId}` +
                            (round !== undefined ? `, round ${round}.` : '.');
                        const agentResult = await invokeAgent(
                            {
                                agentId: agent.id,
                                situation,
                                encounterId: params.encounterId,
                                round,
                                requestId: ctx.sessionId
                            },
                            runtime
                        );
                        (data as Record<string, unknown>).agentResponse = {
                            status: agentResult.status,
                            reason: agentResult.reason,
                            characterName: agentResult.characterName,
                            response: agentResult.response,
                            callId: agentResult.callId,
                            promptTokens: agentResult.promptTokens,
                            completionTokens: agentResult.completionTokens,
                            durationMs: agentResult.durationMs
                        };
                    }
                }
            } catch (err) {
                // Auto-invoke must NEVER break turn advance. Surface the failure
                // in the payload so the DM can investigate, but the turn stands.
                (data as Record<string, unknown>).agentResponse = {
                    status: 'error',
                    reason: `auto_invoke_threw: ${err instanceof Error ? err.message : String(err)}`
                };
            }

            return data;
        },
        aliases: ['next', 'next_turn', 'advance_turn']
    },

    death_save: {
        schema: DeathSaveSchema,
        handler: async (params: z.infer<typeof DeathSaveSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // P6.8: Lyrian encounters replace death saves with the Downed /
            // Mortal Wound lifecycle — deaths resolve at the Encounter
            // Conclusion phase. Legacy 5e encounters keep death saves (P12.4).
            if (getEncounterRuleset(params.encounterId, ctx.sessionId) === 'lyrian') {
                return {
                    error: true,
                    actionType: 'death_save',
                    encounterId: params.encounterId,
                    message:
                        'Death saving throws are 5e — this is a Lyrian encounter (P6.8). ' +
                        'A character reduced to 0 HP is Downed (Prone; Downed actions: ' +
                        'crawl/grit/play_dead/throw_rock via combat_action), Mortally Wounded ' +
                        'at -maxHp HP (no actions; active effects vanish at turn start), and ' +
                        'dies during the Encounter Conclusion phase — combat_manage conclude ' +
                        'resolves deaths. Legacy 5e encounters still keep death saves (kept at P12.4).'
                };
            }
            const result = await handleRollDeathSave({
                encounterId: params.encounterId,
                characterId: params.characterId
            }, ctx);
            return extractResultData(result, 'death_save');
        },
        aliases: ['death_saving_throw', 'save_death', 'dying']
    },

    lair_action: {
        schema: LairActionSchema,
        handler: async (params: z.infer<typeof LairActionSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // P6.8: Lyrian encounters have no initiative-20 LAIR slot (P6.2) —
            // boss actions ride the Lyrian AP economy via combat_action.
            if (getEncounterRuleset(params.encounterId, ctx.sessionId) === 'lyrian') {
                return {
                    error: true,
                    actionType: 'lair_action',
                    encounterId: params.encounterId,
                    message:
                        'Lair actions are 5e (an initiative-20 LAIR slot). Lyrian encounters ' +
                        'have no LAIR slot (P6.2) — boss actions ride the Lyrian AP economy ' +
                        'via combat_action. Legacy 5e encounters still keep lair actions (kept at P12.4).'
                };
            }
            const { action, ...lairParams } = params;
            const result = await handleExecuteLairAction(lairParams, ctx);
            return extractResultData(result, 'lair_action');
        },
        aliases: ['lair', 'legendary', 'boss_action']
    },

    spawn_quick_enemy: {
        schema: SpawnQuickEnemySchema,
        handler: async (params: z.infer<typeof SpawnQuickEnemySchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');

            // ── V2-01: ruleset-aware creature lookup ──────────────────────
            // Resolve the target encounter FIRST so the lookup honors its
            // ruleset: a Lyrian encounter spawns from LYRIAN_ENEMY_PRESETS
            // (generateLyrianEnemy — tier-correct unitTier, derived stats,
            // AP/RP pools) instead of the deprecated 5e staples. Legacy /
            // new encounters keep the 5e path first, with a Lyrian-roster
            // fallback so module creatures (hooge_farker) spawn anywhere.
            let targetEngine: CombatEngine | undefined;
            let loadedFromDb = false;
            if (params.encounterId) {
                const sessionKey = `${ctx.sessionId}:${params.encounterId}`;
                targetEngine = getCombatManager().get(sessionKey) ?? undefined;
                if (!targetEngine) {
                    const persisted = getDomainServices().encounter.loadState(params.encounterId);
                    if (persisted) {
                        targetEngine = new CombatEngine(params.encounterId);
                        targetEngine.loadState(persisted);
                        getCombatManager().create(sessionKey, targetEngine);
                        loadedFromDb = true;
                    }
                }
            }
            const isLyrianEncounter = targetEngine?.getState()?.ruleset === 'lyrian';

            let lyrianGenerated: LyrianGeneratedEnemy | null = null;
            let preset: CreaturePreset | null = null;
            if (isLyrianEncounter) {
                lyrianGenerated = generateLyrianEnemy(params.creature);
                if (!lyrianGenerated) preset = expandCreatureTemplate(params.creature);
            } else {
                preset = expandCreatureTemplate(params.creature);
                if (!preset) lyrianGenerated = generateLyrianEnemy(params.creature);
            }
            if (!lyrianGenerated && !preset) {
                const available = isLyrianEncounter
                    ? listLyrianEnemyPresets().map(p => p.id)
                    : listAllTemplates();
                return {
                    error: true,
                    actionType: 'spawn_quick_enemy',
                    message: `Unknown creature: "${params.creature}"`,
                    availableCreatures: available.slice(0, 20),
                    hint: `Try one of: ${available.slice(0, 5).join(', ')}...`
                };
            }

            // Build participants from the resolved template
            const count = params.count || 1;
            type QuickSpawnParticipant = {
                id: string;
                name: string;
                hp: number;
                maxHp: number;
                position: { x: number; y: number };
                [key: string]: unknown;
            };
            const participants: QuickSpawnParticipant[] = [];

            for (let i = 0; i < count; i++) {
                const id = `enemy-${randomUUID().slice(0, 8)}`;
                const basePos = params.position || { x: 10, y: 10 };
                const pos = count > 1
                    ? { x: basePos.x + (i % 3) * 2, y: basePos.y + Math.floor(i / 3) * 2 }
                    : basePos;

                if (lyrianGenerated) {
                    const generated = lyrianGenerated;
                    const derived = generated.derived;
                    participants.push({
                        id,
                        name: count > 1 ? `${generated.name} ${i + 1}` : generated.name,
                        initiativeBonus: derived.initiativeBonus,
                        hp: derived.maxHp,
                        maxHp: derived.maxHp,
                        // Lyrian tokens defend with Guard/Evasion — seed ac
                        // with the derived Guard so the 5e preset name lookup
                        // in handleCreateEncounter cannot stamp AC 18 on them.
                        ac: derived.guard,
                        isEnemy: true,
                        conditions: [],
                        position: pos,
                        unitTier: generated.unitTier,
                        mainStats: generated.mainStats,
                        subStats: generated.subStats,
                        // Tier-correct pools/defenses from the generated
                        // sheet — lyrianParticipantDefaults keeps explicitly
                        // supplied values.
                        maxAp: derived.maxAp, ap: derived.maxAp,
                        maxRp: derived.maxRp, rp: derived.maxRp,
                        maxMana: derived.maxMana, mana: derived.maxMana,
                        evasion: derived.evasion,
                        dodgeEvasion: derived.dodgeEvasion,
                        guard: derived.guard,
                        blockGuard: derived.blockGuard,
                        potency: derived.potency,
                        speed: derived.speed
                    });
                } else {
                    const legacy = preset!;
                    participants.push({
                        id,
                        name: count > 1 ? `${legacy.name} ${i + 1}` : legacy.name,
                        initiativeBonus: Math.floor((legacy.stats.dex - 10) / 2),
                        hp: legacy.hp,
                        maxHp: legacy.maxHp,
                        ac: legacy.ac,
                        attackDamage: legacy.defaultAttack?.damage,
                        attackBonus: legacy.defaultAttack?.toHit,
                        isEnemy: true,
                        conditions: [],
                        position: pos,
                        resistances: legacy.resistances || [],
                        vulnerabilities: legacy.vulnerabilities || [],
                        immunities: legacy.immunities || []
                    });
                }
            }

            // Response summary for the spawned tokens — Lyrian: Guard + tier;
            // 5e: AC + default attack.
            const enemySummaries: Array<Record<string, unknown>> = participants.map(p => {
                const base: Record<string, unknown> = {
                    id: p.id, name: p.name, hp: p.hp, maxHp: p.maxHp, position: p.position
                };
                if (lyrianGenerated) {
                    base.guard = p.guard;
                    base.unitTier = lyrianGenerated.unitTier;
                } else if (preset) {
                    base.ac = preset.ac;
                    base.attack = preset.defaultAttack;
                }
                return base;
            });

            // If encounterId is supplied, append the new enemies to that
            // encounter. Auto-loads from the database when the engine isn't
            // in memory (mirroring handleGetEncounterState / handleExecute*),
            // and persists the new state back so a subsequent restart still
            // sees the spawned enemies. Only falls back to creating a fresh
            // encounter when the id genuinely doesn't exist anywhere.
            if (params.encounterId) {
                // The engine was already resolved above (ruleset lookup);
                // reuse it and its DB-load flag.
                const engine = targetEngine;

                if (engine) {
                    // Snapshot for rollback before mutating in-memory state.
                    const beforeIds = new Set(engine.getState()?.participants.map((p) => p.id) ?? []);
                    const state = engine.addParticipants(
                        participants as unknown as Parameters<typeof engine.addParticipants>[0]
                    );

                    // Persist the appended state so a restart doesn't lose the
                    // newly spawned enemies. PR #58 reviewer ask: don't return
                    // success if persistence fails — that splits in-memory and
                    // DB state. Roll back the in-memory addParticipants and
                    // surface an explicit error.
                    try {
                        getDomainServices().encounter.saveState(params.encounterId, state);
                    } catch (err) {
                        // Roll back: drop the just-added participants so memory
                        // matches DB. Use the engine's state directly since we
                        // know the schema.
                        const live = engine.getState();
                        if (live) {
                            live.participants = live.participants.filter((p) => beforeIds.has(p.id));
                            live.turnOrder = live.turnOrder.filter((id) => id === 'LAIR' || beforeIds.has(id));
                        }
                        return {
                            error: true,
                            actionType: 'spawn_quick_enemy',
                            encounterId: params.encounterId,
                            message: `Failed to persist appended encounter state: ${(err as Error).message}. In-memory append rolled back.`,
                            rolledBack: true
                        };
                    }

                    return {
                        success: true,
                        actionType: 'spawn_quick_enemy',
                        encounterId: params.encounterId,
                        creature: params.creature,
                        spawnedCount: count,
                        appendedToExisting: true,
                        loadedFromDb,
                        enemies: enemySummaries,
                        turnOrder: state.turnOrder,
                        // currentTurnIndex indexes turnOrder, NOT participants —
                        // those arrays can diverge when LAIR is in the order.
                        currentTurn: state.turnOrder[state.currentTurnIndex],
                        readyForCombat: true,
                        hint: `Added ${count} ${lyrianGenerated ? lyrianGenerated.name : preset?.name}(s) to existing encounter. Initiative re-sorted.`
                    };
                }
                // encounterId given but neither in memory nor in DB — return
                // an explicit error rather than silently creating a new
                // encounter with the spawned enemies. Silent fallback hides
                // typos and stale ids from the caller (PR #58 reviewer ask).
                return {
                    error: true,
                    actionType: 'spawn_quick_enemy',
                    message: `Encounter ${params.encounterId} not found in memory or DB. Omit encounterId to create a new encounter.`,
                    requestedEncounterId: params.encounterId
                };
            }

            // Create encounter with these participants
            const seed = params.seed || `quick-${Date.now()}`;
            const createParams = {
                seed,
                participants,
                terrain: { obstacles: [], difficultTerrain: [], water: [] }
            };

            const result = await handleCreateEncounter(createParams, ctx);
            const resultData = extractResultData(result, 'spawn_quick_enemy');

            // Enhance with spawn info
            return {
                ...resultData,
                actionType: 'spawn_quick_enemy',
                creature: params.creature,
                spawnedCount: count,
                enemies: enemySummaries,
                creatureStats: lyrianGenerated
                    ? {
                        name: lyrianGenerated.name,
                        hp: lyrianGenerated.derived.maxHp,
                        guard: lyrianGenerated.derived.guard,
                        unitTier: lyrianGenerated.unitTier,
                        dangerLevel: lyrianGenerated.dangerLevel
                    }
                    : preset
                        ? {
                            name: preset.name,
                            hp: preset.hp,
                            ac: preset.ac,
                            cr: preset.cr,
                            traits: preset.traits
                        }
                        : undefined,
                readyForCombat: true,
                hint: 'Use combat_action to attack, combat_map to render grid'
            };
        },
        aliases: ['quick', 'spawn', 'summon', 'add_enemy']
    },

    get_history: {
        schema: GetHistorySchema,
        handler: async (params: z.infer<typeof GetHistorySchema>) => {
            const actionLogRepo = getDomainServices().combatActionLog;

            let actions;
            if (params.round !== undefined) {
                actions = actionLogRepo.getByRound(params.encounterId, params.round);
            } else {
                actions = actionLogRepo.getRecent(params.encounterId, params.limit);
            }

            if (actions.length === 0) {
                return {
                    success: true,
                    actionType: 'get_history',
                    encounterId: params.encounterId,
                    actions: [],
                    summary: 'No combat actions recorded for this encounter.',
                    hint: 'Actions are logged automatically when using combat_action.'
                };
            }

            // Build summary for context reconstruction
            const summary = actionLogRepo.getSummary(params.encounterId);

            return {
                success: true,
                actionType: 'get_history',
                encounterId: params.encounterId,
                totalActions: actions.length,
                actions: actions.map(a => ({
                    round: a.round,
                    actor: a.actorName,
                    action: a.actionType,
                    summary: a.resultSummary,
                    damage: a.damageDealt,
                    healing: a.healingDone,
                    timestamp: a.timestamp
                })),
                summary,
                hint: 'Use this to reconstruct combat state after context compaction.'
            };
        },
        aliases: ['history', 'log', 'replay', 'actions']
    },

    // ═══════════════════════════════════════════════════════════════════════
    // P6.8b — ENCOUNTER CONCLUSION PHASE + LYRIAN CONDITIONS
    // ═══════════════════════════════════════════════════════════════════════

    conclude: {
        schema: ConcludeSchema,
        handler: async (params: z.infer<typeof ConcludeSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'conclude',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const state = engine.getState();
            if (!state) {
                return {
                    error: true,
                    actionType: 'conclude',
                    encounterId: params.encounterId,
                    message: 'Encounter has no active state.'
                };
            }

            // The engine state is the source of truth for HP/mana/unit tier/
            // downed counts; the GM declares the step-1 conclusion actions,
            // the effect injuries, and the loot/EXP shares.
            const conclusionByParticipant = new Map(
                (params.conclusionActions ?? []).map(a => [a.participantId, a])
            );
            const effectInjuriesByParticipant = new Map(
                (params.effectInjuries ?? []).map(e => [e.participantId, e.injuryTypes ?? []])
            );
            const lootByParticipant = new Map(
                (params.lootShares ?? []).map(l => [l.participantId, { clim: l.clim ?? 0, items: l.items ?? [] }])
            );
            const expByParticipant = new Map(
                (params.expShares ?? []).map(x => [x.participantId, x.exp])
            );

            const conclusion = resolveEncounterConclusion({
                participants: state.participants.map(p => ({
                    id: p.id,
                    name: p.name,
                    unitTier: p.unitTier ?? 'pc',
                    hp: p.hp,
                    maxHp: p.maxHp,
                    mana: p.mana,
                    maxMana: p.maxMana,
                    downedCountThisCombat: p.downedCountThisCombat ?? 0,
                    // AUDIT-FIX-2 lore audit #10 (RB L576): escaped characters
                    // take no Encounter Conclusion actions.
                    hasEscapedMap: p.hasEscapedMap === true,
                    effectInjuries: effectInjuriesByParticipant.get(p.id),
                    conclusionAction: conclusionByParticipant.get(p.id),
                    lootShare: lootByParticipant.get(p.id),
                    expShare: expByParticipant.get(p.id)
                })),
                // The rolls ride the encounter's seeded dice (snapshot-safe);
                // an explicit seed overrides.
                rollDie: params.seed ? undefined : (sides: number) => engine.lyrianDice().rollDie(sides),
                seed: params.seed
            });

            // ── Apply the phase: engine state first, then persistence ──────
            const db = getDb();
            const charRepo = new CharacterRepository(db);
            const itemRepo = new ItemRepository(db);
            const inventoryRepo = new InventoryRepository(db);
            const progression = new LyrianProgressionService(db);
            const persisted = {
                injuries: [] as { participantId: string; injuries: string[] }[],
                clim: [] as { participantId: string; clim: number }[],
                items: [] as { participantId: string; items: string[] }[],
                exp: [] as { participantId: string; expGained: number; storedExpGained: number }[]
            };

            for (const result of conclusion.participants) {
                const participant: CombatParticipant | undefined =
                    state.participants.find(p => p.id === result.id);
                if (!participant) continue;

                // Step 1 — conclusion action effects (Second Wind healing,
                // Draw Mana regain).
                if (result.conclusionAction?.resolved) {
                    const effects = result.conclusionAction.effects;
                    if (effects.hpAfter !== undefined) participant.hp = effects.hpAfter;
                    if (effects.manaAfter !== undefined) participant.mana = effects.manaAfter;
                }

                // Step 2 — deaths & stabilization.
                if (result.death.died) {
                    // BUG-07/H2-3: sync the final HP like the other branches —
                    // a Mortally Wounded death lands in the -maxHp band and the
                    // character rewrite below must carry it, not drop it.
                    participant.hp = result.death.hpAfter;
                    participant.isDead = true;
                    participant.isDowned = false;
                    participant.isMortallyWounded = false;
                } else if (result.death.stabilized) {
                    participant.hp = result.death.hpAfter;
                    participant.isDowned = false;
                    participant.isMortallyWounded = false;
                    // "the downed state is removed from them" — Downed falls Prone.
                    engine.removeConditionsByType(participant.id, ConditionType.PRONE);
                } else {
                    participant.hp = result.death.hpAfter;
                }

                const character = charRepo.findById(result.id);
                if (!character) continue; // tokens/mounts have no character row

                // Step 3 — persist the injuries onto the character record.
                const updates: { hp: number; mana?: number; injuries?: LyrianInjury[] } = { hp: participant.hp };
                if (participant.mana !== undefined) updates.mana = participant.mana;
                if (result.injuries.injuries.length > 0) {
                    const newInjuries: LyrianInjury[] = result.injuries.injuries.map(ri => ({
                        id: randomUUID(),
                        type: ri.type,
                        name: ri.name,
                        effect: ri.effect,
                        ...(ri.severity !== undefined ? { severity: ri.severity } : {})
                    }));
                    updates.injuries = [...(character.injuries ?? []), ...newInjuries];
                    persisted.injuries.push({
                        participantId: result.id,
                        injuries: newInjuries.map(i =>
                            `${i.name}${i.severity !== undefined ? ` (severity ${i.severity})` : ''}`)
                    });
                }
                charRepo.update(result.id, updates);

                // Step 4 — distribute the loot (Clim currency + items).
                if (result.loot.clim > 0) {
                    const currentClim = character.currency?.clim ?? character.clim ?? 0;
                    charRepo.updateCurrency(result.id, { clim: currentClim + result.loot.clim });
                    persisted.clim.push({ participantId: result.id, clim: result.loot.clim });
                }
                for (const itemName of result.loot.items) {
                    const existing = itemRepo.findByName(itemName);
                    let itemId = existing[0]?.id;
                    if (!itemId) {
                        const lootItem = {
                            id: randomUUID(),
                            name: itemName,
                            type: 'misc' as const,
                            weight: 0,
                            value: 0,
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                        };
                        itemRepo.create(lootItem);
                        itemId = lootItem.id;
                    }
                    inventoryRepo.addItem(result.id, itemId, 1);
                    persisted.items.push({ participantId: result.id, items: [itemName] });
                }

                // Step 5 — distribute EXP (9999 Spirit Core cap + overflow).
                if (result.exp > 0) {
                    const expResult = progression.addExp(result.id, result.exp);
                    persisted.exp.push({
                        participantId: result.id,
                        expGained: expResult.expGained,
                        storedExpGained: expResult.storedExpGained
                    });
                }
            }

            // The encounter enters the Encounter Conclusion phase and leaves
            // active status so resting/session queries see it as finished while
            // the in-memory engine stays concluded for inspection or `end`.
            state.phase = 'concluded';
            getDomainServices().encounter.saveState(params.encounterId, state);
            getDomainServices().encounter.end(params.encounterId);

            return {
                success: true,
                actionType: 'conclude',
                encounterId: params.encounterId,
                phase: 'concluded',
                steps: conclusion.breakdown,
                participants: conclusion.participants.map(r => ({
                    id: r.id,
                    name: r.name,
                    unitTier: r.unitTier,
                    conclusionAction: r.conclusionAction
                        ? {
                            action: r.conclusionAction.action,
                            resolved: r.conclusionAction.resolved,
                            reason: r.conclusionAction.reason,
                            effects: r.conclusionAction.effects
                        }
                        : null,
                    death: {
                        died: r.death.died,
                        stabilized: r.death.stabilized,
                        alreadyDead: r.death.alreadyDead,
                        hpAfter: r.death.hpAfter,
                        downedRemoved: r.death.downedRemoved,
                        reason: r.death.reason
                    },
                    injuries: {
                        rolled: r.injuries.rolled,
                        roll: r.injuries.roll,
                        injuries: r.injuries.injuries
                    },
                    loot: r.loot,
                    exp: r.exp
                })),
                persisted,
                hint: 'Use combat_manage end to finish the encounter.'
            };
        },
        aliases: ['conclusion', 'encounter_conclusion', 'resolve_encounter']
    },

    apply_condition: {
        schema: ApplyConditionSchema,
        handler: async (params: z.infer<typeof ApplyConditionSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'apply_condition',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const result = engine.lyrianApplyCondition(params.participantId, {
                id: params.conditionId,
                value: params.value,
                sourceId: params.sourceId,
                applierFocus: params.applierFocus,
                roundsRemaining: params.roundsRemaining,
                expiresAt: params.expiresAt,
                saveEnds: params.saveEnds,
                weaponId: params.weaponId
            });
            if (!result.ok) {
                return {
                    error: true,
                    actionType: 'apply_condition',
                    encounterId: params.encounterId,
                    participantId: params.participantId,
                    message: result.error ?? 'Condition application failed'
                };
            }
            // Persist so a restart keeps the condition (one writer per table).
            const state = engine.getState();
            if (state) getDomainServices().encounter.saveState(params.encounterId, state);
            return {
                success: true,
                actionType: 'apply_condition',
                encounterId: params.encounterId,
                participantId: params.participantId,
                applied: result.applied,
                reason: result.reason,
                keptValue: result.keptValue,
                apDelta: result.apDelta,
                rpDelta: result.rpDelta,
                conditions: result.conditions,
                message: result.applied
                    ? `Lyrian condition '${params.conditionId}' applied to ${params.participantId}`
                    : `Condition suppressed (${result.reason ?? 'same name'}) — kept value ${result.keptValue}`,
                hint: 'Start/end-of-turn ticks run these at Lyrian turn boundaries (advance).'
            };
        },
        aliases: ['condition', 'apply_lyrian_condition']
    },

    remove_condition: {
        schema: RemoveConditionSchema,
        handler: async (params: z.infer<typeof RemoveConditionSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'remove_condition',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const result = engine.lyrianRemoveCondition(params.participantId, params.conditionId, {
                explicitPetrifyRemoval: params.explicitPetrifyRemoval
            });
            if (!result.ok) {
                return {
                    error: true,
                    actionType: 'remove_condition',
                    encounterId: params.encounterId,
                    participantId: params.participantId,
                    message: result.error ?? 'Condition removal failed'
                };
            }
            if (!result.removed) {
                return {
                    error: true,
                    actionType: 'remove_condition',
                    encounterId: params.encounterId,
                    participantId: params.participantId,
                    message: params.conditionId === 'petrify'
                        ? 'Petrify is removed only by things that explicitly state it — pass explicitPetrifyRemoval: true'
                        : `Condition '${params.conditionId}' not found on ${params.participantId}`
                };
            }
            const state = engine.getState();
            if (state) getDomainServices().encounter.saveState(params.encounterId, state);
            return {
                success: true,
                actionType: 'remove_condition',
                encounterId: params.encounterId,
                participantId: params.participantId,
                removed: true,
                rpRefund: result.rpRefund,
                conditions: result.conditions,
                message: `Lyrian condition '${params.conditionId}' removed from ${params.participantId}` +
                    (result.rpRefund !== undefined ? ` (RP refund ${result.rpRefund})` : '')
            };
        },
        aliases: ['remove_lyrian_condition', 'dispel_condition']
    },

    clear_burning: {
        schema: ClearBurningSchema,
        handler: async (params: z.infer<typeof ClearBurningSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'clear_burning',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const result = engine.lyrianClearBurning(params.participantId, {
                burningImmune: params.burningImmune
            });
            if (!result.ok) {
                return {
                    error: true,
                    actionType: 'clear_burning',
                    encounterId: params.encounterId,
                    participantId: params.participantId,
                    message: result.error ?? 'Burning clear failed'
                };
            }
            if (result.cleared === null) {
                const messages: Record<string, string> = {
                    'no-burning': `${params.participantId} has no Burning/Hellfire effect`,
                    'no-ap': 'Clearing Burning costs 1 AP — the participant has none',
                    'hellfire-locked':
                        "Hellfire's 1-AP removal window closed after the target's next turn " +
                        '(pass burningImmune: true for Burning-immune enemies)'
                };
                return {
                    error: true,
                    actionType: 'clear_burning',
                    encounterId: params.encounterId,
                    participantId: params.participantId,
                    message: messages[result.reason ?? 'no-burning'] ?? 'Nothing to clear'
                };
            }
            const state = engine.getState();
            if (state) getDomainServices().encounter.saveState(params.encounterId, state);
            return {
                success: true,
                actionType: 'clear_burning',
                encounterId: params.encounterId,
                participantId: params.participantId,
                cleared: result.cleared,
                apSpent: result.apSpent,
                apRemaining: result.apRemaining,
                conditions: result.conditions,
                message: `${result.cleared === 'hellfire' ? 'Hellfire' : 'Burning'} cleared on ${params.participantId} (${result.apSpent} AP spent)`,
                hint: 'A Burning character may spend 1 AP to remove the effect (rulebook L928).'
            };
        },
        aliases: ['extinguish', 'clear_burning_action']
    },

    // ═══════════════════════════════════════════════════════════════════════
    // CHUNK D1 — LIVE DISCORD COMBAT TRACKER
    // ═══════════════════════════════════════════════════════════════════════

    discord_tracker: {
        schema: DiscordTrackerSchema,
        handler: async (params: z.infer<typeof DiscordTrackerSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // READ-ONLY: resolve the engine (race-safe auto-load) and project
            // the state into the panel — no mutation, no persistence.
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'discord_tracker',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const state = engine.getState();
            if (!state) {
                return {
                    error: true,
                    actionType: 'discord_tracker',
                    encounterId: params.encounterId,
                    message: 'Encounter has no active state.'
                };
            }
            // Player-facing default: enemies/NPCs hide behind health bands.
            const hideNpcInfo = params.hideNpcInfo ?? true;
            const discordTracker = buildDiscordTrackerPayload(state, {
                encounterId: params.encounterId,
                hideNpcInfo
            });
            const active = discordTracker.combatants.find(c => c.isActiveTurn);
            return {
                actionType: 'discord_tracker',
                success: true,
                encounterId: params.encounterId,
                round: state.round,
                activeParticipant: active?.name,
                message: `Combat tracker ready for encounter ${params.encounterId} — round ${state.round}, ${discordTracker.combatants.length} visible combatant(s), active: ${active ? active.name : 'none'}. Post/edit the discordTracker payload in the COMBAT_TRACKER_JSON block as ONE updating embed (🔄 Refresh / 🗺️ Map (turns advance via combat_manage advance)).`,
                discordTracker
            };
        },
        aliases: ['tracker', 'initiative_panel'],
        description: 'Build/update the live Discord combat tracker panel: the COMBAT_TRACKER_JSON discordTracker payload (spoiler-safe initiative order with the ▶ active-turn marker, HP bars / qualitative health bands under hideNpcInfo, Lyrian AP/RP remaining, condition tags) + 🔄 Refresh / 🗺️ Map (turns advance via combat_manage advance). hideNpcInfo defaults true (enemies/NPCs show qualitative bands instead of exact HP). READ-ONLY. Aliases: tracker, initiative_panel.'
    },

    reveal_stats: {
        schema: RevealStatsSchema,
        handler: async (params: z.infer<typeof RevealStatsSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const engine = resolveCombatEngine(params.encounterId, ctx.sessionId);
            if (!engine) {
                return {
                    error: true,
                    actionType: 'reveal_stats',
                    encounterId: params.encounterId,
                    message: `Encounter ${params.encounterId} not found in memory or DB.`
                };
            }
            const state = engine.getState();
            if (!state) {
                return {
                    error: true,
                    actionType: 'reveal_stats',
                    encounterId: params.encounterId,
                    message: 'Encounter has no active state.'
                };
            }

            const ids = params.targetIds && params.targetIds.length > 0
                ? params.targetIds
                : params.participantId
                    ? [params.participantId]
                    : [];
            if (ids.length === 0) {
                return {
                    error: true,
                    actionType: 'reveal_stats',
                    encounterId: params.encounterId,
                    message: 'reveal_stats requires participantId or targetIds.'
                };
            }

            const targets = ids.map((id) => {
                const found = state.participants.find((p) => p.id === id);
                if (!found) {
                    throw new Error(`Participant ${id} not found in encounter ${params.encounterId}.`);
                }
                return found;
            });

            const layers = params.layers;
            const hasGranular = layers !== undefined && Object.values(layers).some((v) => v !== undefined);
            const resolvedPreset = params.mode
                ? resolveRevealStatsMode(params.mode)
                : (!hasGranular && params.revealStats === undefined)
                    ? resolveRevealStatsMode('full')
                    : undefined;

            const sourceLabel = params.source ?? resolvedPreset?.source ?? 'GM';
            const updated: Array<Record<string, unknown>> = [];

            for (const target of targets) {
                if (resolvedPreset?.clearAssessed) {
                    target.assessedInfo = undefined;
                }
                if (resolvedPreset?.revealStats !== undefined) {
                    target.revealStats = resolvedPreset.revealStats;
                }
                if (params.revealStats !== undefined) {
                    target.revealStats = params.revealStats;
                }

                const patch = {
                    ...(resolvedPreset?.patch ?? {}),
                    ...(layers?.hp !== undefined ? { hp: layers.hp } : {}),
                    ...(layers?.rp !== undefined ? { rp: layers.rp } : {}),
                    ...(layers?.mana !== undefined ? { mana: layers.mana } : {}),
                    ...(layers?.weaknesses !== undefined ? { weaknesses: layers.weaknesses } : {}),
                    ...(layers?.unitTier !== undefined ? { unitTier: layers.unitTier } : {}),
                    ...(layers?.destructibleParts !== undefined ? { destructibleParts: layers.destructibleParts } : {})
                };

                if (Object.values(patch).some(Boolean)) {
                    target.assessedInfo = mergeAssessedInfo(target.assessedInfo, patch, sourceLabel);
                }

                const summary: Record<string, unknown> = {
                    id: target.id,
                    name: target.name,
                    revealStats: target.revealStats === true,
                    ...(target.assessedInfo ? { assessedInfo: target.assessedInfo } : {})
                };
                if (target.revealStats === true) {
                    summary.hp = target.hp;
                    summary.maxHp = target.maxHp;
                } else if (target.assessedInfo?.hp) {
                    summary.hpPercent = computeResourcePercent(target.hp, target.maxHp);
                }
                if (target.assessedInfo?.rp && target.maxRp !== undefined) {
                    summary.rpPercent = computeResourcePercent(target.rp ?? 0, target.maxRp);
                }
                if (target.assessedInfo?.mana && target.maxMana !== undefined) {
                    summary.manaPercent = computeResourcePercent(target.mana ?? 0, target.maxMana);
                }
                if (target.assessedInfo?.weaknesses) {
                    summary.resistances = target.resistances ?? [];
                    summary.vulnerabilities = target.vulnerabilities ?? [];
                    summary.immunities = target.immunities ?? [];
                }
                if (target.assessedInfo?.unitTier && target.unitTier) {
                    summary.unitTier = target.unitTier;
                }
                updated.push(summary);
            }

            getDomainServices().encounter.saveState(params.encounterId, state);

            return {
                success: true,
                actionType: 'reveal_stats',
                encounterId: params.encounterId,
                mode: params.mode ?? (params.revealStats === false ? 'hide' : hasGranular ? 'custom' : 'full'),
                source: sourceLabel,
                participants: updated,
                message: `Updated stat disclosure (${sourceLabel}) for ${updated.map((u) => `${u.name} (${u.id})`).join(', ')}.`
            };
        },
        aliases: ['assess', 'assess_stats', 'toggle_reveal_stats'],
        description: 'Toggle GM stat disclosure or apply Lyrian assessment layers (Status Assessment I-III, Eagle Potion, Mana Sight, Lifebeat Sense, Spiritual Reading, Aurasense, full GM reveal, or hide) on encounter participants mid-combat and persist to DB. Aliases: assess, assess_stats, toggle_reveal_stats.'
    }
};

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

export const CombatManageTool = {
    name: 'combat_manage',
    description: `Unified combat encounter management. Actions: ${ACTIONS.join(', ')}.
Aliases: start/begin→create, state/status→get, finish/stop→end, restore/resume→load, next→advance, quick/spawn→spawn_quick_enemy, conclusion→conclude, extinguish→clear_burning, tracker/initiative_panel→discord_tracker, assess/assess_stats/toggle_reveal_stats→reveal_stats.

⚔️ QUICK START:
- spawn_quick_enemy: Instantly create combat with preset creatures (goblin, orc, skeleton, etc.)
  Example: { action: "spawn_quick_enemy", creature: "goblin", count: 3 }

⚔️ FULL WORKFLOW:
1. create - Start encounter with custom participants and terrain
2. get - View current state
3. advance - Move to next turn
4. death_save - Roll death save (Lyrian uses the Downed lifecycle)
5. lair_action - Execute boss lair action (not used in Lyrian encounters)
6. end - Finish combat

🏆 LYRIAN ENCOUNTER CONCLUSION (P6.8 — Lyrian encounters):
- conclude - the 5-step Encounter Conclusion Phase (rulebook L906-942):
  (1) one Encounter Conclusion action per PC, (2) resolve deaths & stabilize
  downed characters at 1 HP, (3) roll the 1d10 Injury Table & persist injuries,
  (4) distribute loot (Clim + items), (5) distribute EXP.
  Example: { action: "conclude", encounterId, conclusionActions: [{ participantId, action: "draw_mana" }], lootShares: [{ participantId, clim: 100 }], expShares: [{ participantId, exp: 500 }] }
- apply_condition / remove_condition / clear_burning - the 31 Lyrian conditions
  (bleeding, toxic, regrowth, burning, hellfire, stunned, ...); start/end-of-turn
  ticks run them at Lyrian turn boundaries (advance).
- Downed / Mortally Wound lifecycle: 0 HP → Downed (Prone), -maxHp → Mortally
  Wounded; Downed actions (grit/play_dead/throw_rock/crawl) run via combat_action.

📊 LIVE DISCORD COMBAT TRACKER (Chunk D1):
- discord_tracker - build/update the ONE live initiative panel in Discord: the
  COMBAT_TRACKER_JSON discordTracker payload carries the spoiler-safe initiative
  order (▶ active-turn marker, HP bars / qualitative health bands for hidden
  enemies/NPCs, Lyrian AP/RP remaining, condition tags) + 🔄 Refresh / 🗺️ Map
  (turns advance via combat_manage advance). hideNpcInfo defaults true (enemies/NPCs
  show qualitative bands instead of exact HP). READ-ONLY — re-invoke on every
  state change to update the same embed. Aliases: tracker, initiative_panel.
  Example: { action: "discord_tracker", encounterId, hideNpcInfo: true }

For combat ACTIONS (attack, move, cast), use combat_action tool instead.
For MAP operations (render, aoe, terrain), use combat_map tool instead.
For CORPSES after combat, use corpse_manage tool.`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        encounterId: z.string().optional().describe('Encounter ID (required for most actions)'),
        seed: z.string().optional().describe('Seed for new encounter (create only)'),
        participants: z.array(z.any()).optional().describe('Array of participants (create only)'),
        terrain: z.any().optional().describe('Terrain configuration (create only)'),
        characterId: z.string().optional().describe('Character ID (death_save only)'),
        actionDescription: z.string().optional().describe('Lair action description (legacy 5e)'),
        targetIds: z.array(z.string()).optional().describe('Target IDs for lair action (legacy 5e)'),
        damage: z.number().optional().describe('Lair action damage'),
        damageType: z.string().optional().describe('Damage type'),
        savingThrow: z.any().optional().describe('Saving throw for lair action (legacy 5e)'),
        halfDamageOnSave: z.boolean().optional().describe('Half damage on save'),
        // spawn_quick_enemy fields
        creature: z.string().optional().describe('Creature template (e.g., "goblin", "orc:warrior")'),
        count: z.number().optional().describe('Number of enemies to spawn (1-10)'),
        position: z.object({ x: z.number(), y: z.number() }).optional().describe('Starting position'),
        // P6.8b: encounter conclusion + Lyrian condition fields
        conclusionActions: z.array(z.any()).optional().describe('Conclusion actions (conclude)'),
        effectInjuries: z.array(z.any()).optional().describe('Effect injuries (conclude)'),
        lootShares: z.array(z.any()).optional().describe('Loot shares (conclude)'),
        expShares: z.array(z.any()).optional().describe('EXP shares (conclude)'),
        participantId: z.string().optional().describe('Participant ID'),
        conditionId: z.string().optional().describe('Lyrian condition ID'),
        value: z.number().optional().describe('Parameterized condition value X'),
        sourceId: z.string().optional().describe('Applier participant ID'),
        applierFocus: z.number().optional().describe('Applier Focus'),
        roundsRemaining: z.number().optional().describe('Rounds until expiry'),
        expiresAt: z.string().optional().describe('Expiry phase (start/end)'),
        saveEnds: z.boolean().optional().describe('Save ends each turn'),
        weaponId: z.string().optional().describe('Disarmed weapon ID'),
        burningImmune: z.boolean().optional().describe('Burning-immune target (Hellfire)'),
        explicitPetrifyRemoval: z.boolean().optional().describe('Explicit Petrify removal'),
        // Chunk D1: live Discord tracker. Declared here so withSession does
        // not strip it (the BM-A4 stripping pitfall).
        hideNpcInfo: z.boolean().optional().describe('Hide NPC HP behind bands (discord_tracker, default true)'),
        // Lyrian v0.13.3: reveal_stats fields (top-level so wire parse preserves them).
        mode: z.string().optional().describe('Reveal preset (reveal_stats)'),
        revealStats: z.boolean().optional().describe('GM revealStats flag (reveal_stats)'),
        layers: z.any().optional().describe('Assessment layers (reveal_stats)'),
        source: z.string().optional().describe('Reveal source (reveal_stats)'),
        // Audit A1: get_history pagination.
        round: z.number().int().optional().describe('Specific round (get_history)'),
        limit: z.number().int().optional().describe('Max actions (get_history, default 20)')
    })
};

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleCombatManage(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    try {
        const result = await router(args as Record<string, unknown>, ctx);
        const parsed = JSON.parse(result.content[0].text);

        let output = '';

        if (parsed.error) {
            output = RichFormatter.header('Error', '❌');
            output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
            if (parsed.suggestions) {
                output += '\n**Did you mean:**\n';
                parsed.suggestions.forEach((s: { value: string; similarity: number }) => {
                    output += `  • ${s.value} (${s.similarity}% match)\n`;
                });
            }
        } else {
            // Format based on action type
            switch (parsed.actionType) {
                case 'create':
                    output = RichFormatter.header('Combat Started', '⚔️');
                    if (parsed.encounterId) {
                        output += RichFormatter.keyValue({ 'Encounter ID': `\`${parsed.encounterId}\`` });
                    }
                    break;
                case 'spawn_quick_enemy':
                    output = RichFormatter.header('Quick Combat Ready', '👹');
                    if (parsed.encounterId) {
                        output += RichFormatter.keyValue({
                            'Encounter ID': `\`${parsed.encounterId}\``,
                            'Creature': parsed.creature,
                            'Count': parsed.spawnedCount
                        });
                    }
                    if (parsed.creatureStats) {
                        output += '\n**Creature Stats:**\n';
                        output += RichFormatter.keyValue({
                            'HP': parsed.creatureStats.hp,
                            'AC': parsed.creatureStats.ac,
                            'CR': parsed.creatureStats.cr || 'N/A'
                        });
                        if (parsed.creatureStats.traits?.length > 0) {
                            output += '\n**Traits:** ' + parsed.creatureStats.traits.join(', ') + '\n';
                        }
                    }
                    if (parsed.enemies?.length > 0) {
                        output += '\n**Enemies Spawned:**\n';
                        const rows = parsed.enemies.map((e: { name: string; hp: number; position: { x: number; y: number }; attack?: { name: string; damage: string } }) =>
                            [e.name, `${e.hp} HP`, `(${e.position.x}, ${e.position.y})`, e.attack?.damage || '-']
                        );
                        output += RichFormatter.table(['Name', 'HP', 'Position', 'Attack'], rows);
                    }
                    output += '\n' + RichFormatter.alert('Combat ready! Use combat_action to attack.', 'success');
                    break;
                case 'get':
                    output = RichFormatter.header('Encounter State', '📋');
                    break;
                case 'end':
                    output = RichFormatter.header('Combat Ended', '🏁');
                    break;
                case 'load':
                    output = RichFormatter.header('Encounter Loaded', '📂');
                    break;
                case 'advance':
                    output = RichFormatter.header('Turn Advanced', '⏭️');
                    break;
                case 'death_save':
                    output = RichFormatter.header('Death Save', '💀');
                    break;
                case 'lair_action':
                    output = RichFormatter.header('Lair Action', '🏰');
                    break;
                case 'conclude':
                    output = RichFormatter.header('Encounter Conclusion', '🏆');
                    if (Array.isArray(parsed.steps)) {
                        output += '\n**Conclusion Phase (5 steps):**\n';
                        for (const step of parsed.steps) {
                            output += `  ${step}\n`;
                        }
                    }
                    if (parsed.persisted) {
                        const p = parsed.persisted;
                        const rows: string[][] = [];
                        for (const inj of p.injuries ?? []) rows.push([inj.participantId, 'Injuries', inj.injuries.join(', ')]);
                        for (const clim of p.clim ?? []) rows.push([clim.participantId, 'Clim', `+${clim.clim}`]);
                        for (const it of p.items ?? []) rows.push([it.participantId, 'Items', it.items.join(', ')]);
                        for (const xp of p.exp ?? []) rows.push([xp.participantId, 'EXP', `+${xp.expGained}`]);
                        if (rows.length > 0) {
                            output += '\n**Persisted:**\n';
                            output += RichFormatter.table(['Participant', 'What', 'Amount'], rows);
                        }
                    }
                    break;
                case 'apply_condition':
                    output = RichFormatter.header('Lyrian Condition Applied', '🧪');
                    break;
                case 'remove_condition':
                    output = RichFormatter.header('Lyrian Condition Removed', '🧪');
                    break;
                case 'clear_burning':
                    output = RichFormatter.header('Burning Cleared', '🔥');
                    break;
                case 'discord_tracker':
                    output = RichFormatter.header('Combat Tracker', '📊');
                    break;
                case 'reveal_stats':
                    output = RichFormatter.header('Stat Disclosure Updated', '🔍');
                    break;
                default:
                    output = RichFormatter.header('Combat', '⚔️');
            }

            // Add raw text if present
            if (parsed.rawText) {
                output += '\n' + parsed.rawText + '\n';
            } else if (parsed.message) {
                output += '\n' + parsed.message + '\n';
            }

            // Add state info if present
            if (parsed.round !== undefined) {
                output += RichFormatter.keyValue({
                    'Round': parsed.round,
                    'Active': parsed.activeParticipant || 'N/A'
                });
            }
        }

        // Chunk D1: the tracker action carries its OWN JSON block tag so the
        // Discord consumer extracts COMBAT_TRACKER_JSON (the battle-map
        // COMBAT_MAP_JSON pattern); every other action keeps COMBAT_MANAGE.
        const embedTag = parsed.actionType === 'discord_tracker' ? 'COMBAT_TRACKER' : 'COMBAT_MANAGE';
        output += RichFormatter.embedJson(parsed, embedTag);

        return {
            content: [{
                type: 'text' as const,
                text: output
            }]
        };
    } catch (error) {
        return {
            content: [{
                type: 'text' as const,
                text: RichFormatter.header('Error', '') +
                    RichFormatter.alert(error instanceof Error ? error.message : String(error), 'error')
            }]
        };
    }
}
