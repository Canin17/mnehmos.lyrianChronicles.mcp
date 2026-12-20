/**
 * Consolidated Combat Action Tool
 * Wraps execute_combat_action with action-router pattern for consistent API.
 * Actions: attack, heal, move, disengage, cast_spell, dash, dodge, help, ready
 */

import { z } from 'zod';
import { createActionRouter, ActionDefinition, McpResponse } from '../../utils/action-router.js';
import { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { handleExecuteCombatAction, getEncounterRuleset } from '../handlers/combat-handlers.js';
import { lyrianActionExtraFields } from '../handlers/combat-lyrian-actions.js';
import { getCombatManager } from '../state/combat-manager.js';
import { getDomainServices } from '../domain-services.js';
import { CombatEngine } from '../../engine/combat/engine.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = [
    'attack', 'heal', 'move', 'disengage', 'cast_spell', 'dash', 'dodge', 'help', 'ready',
    // P7.4 — Lyrian Chronicles v0.13.3 ability use (resolveLyrianAbility
    // pipeline; cast_spell is the alias on Lyrian encounters).
    'use_ability',
    // P6.7 — Lyrian Chronicles v0.13.3 actions (rulebook §Actions in combat).
    'block', 'defend', 'prepare', 'retreat', 'stand', 'crawl', 'push', 'grapple',
    'interact_object', 'drop_object', 'grab_ally', 'aurasense', 'mount', 'dismount',
    'hide', 'sneak', 'hunker_down', 'overwatch', 'search', 'escape_map', 'stride',
    'light_attack', 'heavy_attack', 'precise_attack', 'thrown_attack', 'opportunity_attack',
    // P6.8 — Downed Actions (rulebook L866-876).
    'grit', 'play_dead', 'throw_rock'
] as const;
type CombatAction = typeof ACTIONS[number];

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const AttackSchema = z.object({
    action: z.literal('attack'),
    encounterId: z.string(),
    actorId: z.string(),
    targetId: z.string(),
    attackBonus: z.number().int().optional(),
    dc: z.number().int().optional(),
    damage: z.union([z.number(), z.string()]).optional(),
    damageType: z.string().optional(),
    range: z.number().int().min(5).max(600).optional()
        .describe('Reach or range of the attack in feet. Omit for melee (5ft). Required to attack a target farther than 5ft away.')
});

const HealSchema = z.object({
    action: z.literal('heal'),
    encounterId: z.string(),
    actorId: z.string(),
    targetId: z.string(),
    amount: z.number().int().positive()
});

const MoveSchema = z.object({
    action: z.literal('move'),
    encounterId: z.string(),
    actorId: z.string(),
    targetPosition: z.object({ x: z.number(), y: z.number() })
});

const DisengageSchema = z.object({
    action: z.literal('disengage'),
    encounterId: z.string(),
    actorId: z.string()
});

const CastSpellSchema = z.object({
    action: z.literal('cast_spell'),
    encounterId: z.string(),
    actorId: z.string(),
    spellName: z.string(),
    targetId: z.string().optional(),
    targetIds: z.array(z.string()).optional(),
    slotLevel: z.number().int().min(1).max(9).optional()
});

const DashSchema = z.object({
    action: z.literal('dash'),
    encounterId: z.string(),
    actorId: z.string(),
    targetPosition: z.object({ x: z.number(), y: z.number() }).optional()
});

const DodgeSchema = z.object({
    action: z.literal('dodge'),
    encounterId: z.string(),
    actorId: z.string()
});

const HelpSchema = z.object({
    action: z.literal('help'),
    encounterId: z.string(),
    actorId: z.string(),
    targetId: z.string().describe('Ally to help')
});

const ReadySchema = z.object({
    action: z.literal('ready'),
    encounterId: z.string(),
    actorId: z.string(),
    readiedAction: z.string().describe('Description of the readied action'),
    trigger: z.string().describe('Trigger condition for the readied action')
});

// ═══════════════════════════════════════════════════════════════════════════
// P7.4 — LYRIAN ABILITY USE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * combat_action:use_ability — the Lyrian ability pipeline (P7.1-P7.3 engines
 * via executeLyrianAbilityUse). All ability fields (abilityName, targets,
 * attack spec, cost declarations, Overcharge, seed) ride
 * lyrianActionExtraFields, declared once in combat-lyrian-actions.ts.
 */
const UseAbilitySchema = z.object({
    action: z.literal('use_ability'),
    encounterId: z.string(),
    actorId: z.string(),
    // abilityName + every ability field ride lyrianActionExtraFields
    // (declared once in combat-lyrian-actions.ts).
    ...lyrianActionExtraFields
});

// ═══════════════════════════════════════════════════════════════════════════
// P6.7 — LYRIAN ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The Lyrian-only actions (combat-lyrian-actions.ts LYRIAN_ONLY_ACTIONS minus
 * the three ruleset-shared names prepare/retreat/dodge, which get bespoke
 * definitions below). All of them forward to handleExecuteCombatAction, which
 * routes them to the Lyrian executor.
 */
const LYRIAN_PLAIN_ACTION_NAMES = [
    'block', 'defend', 'stand', 'crawl', 'push', 'grapple',
    'interact_object', 'drop_object', 'grab_ally', 'aurasense', 'mount', 'dismount',
    'hide', 'sneak', 'hunker_down', 'overwatch', 'search', 'escape_map', 'stride',
    'light_attack', 'heavy_attack', 'precise_attack', 'thrown_attack', 'opportunity_attack',
    // P6.8: Downed Actions (crawl already lives in the tactical family above).
    'grit', 'play_dead', 'throw_rock'
] as const;

const LYRIAN_ALIASES: Record<string, string[]> = {
    block: ['guard'],
    stand: ['stand_up'],
    push: ['shove'],
    interact_object: ['interact', 'use_object'],
    drop_object: ['drop'],
    grab_ally: ['grab'],
    aurasense: ['aura_sense'],
    hide: ['conceal'],
    hunker_down: ['hunker'],
    escape_map: ['escape', 'flee'],
    mount: ['get_on'],
    dismount: ['dismount_from'],
    light_attack: ['light'],
    heavy_attack: ['heavy'],
    precise_attack: ['precise'],
    thrown_attack: ['throw'],
    opportunity_attack: ['ao_opportunity', 'attack_of_opportunity'],
    play_dead: ['feign_death'],
    throw_rock: ['rock']
};

/**
 * Factory for the Lyrian-only action definitions: one shared schema shape
 * (the Lyrian action fields are declared once in combat-lyrian-actions.ts and
 * spread here) forwarding every field to handleExecuteCombatAction.
 */
function lyrianPlainActionDefinition(name: string, aliases: string[]): ActionDefinition {
    return {
        schema: z.object({
            action: z.literal(name),
            encounterId: z.string(),
            actorId: z.string(),
            ...lyrianActionExtraFields
        }),
        handler: async (params: Record<string, unknown>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({ ...params }, ctx);
            return extractResultData(result, name);
        },
        aliases
    };
}

function lyrianPlainDefinitions(): {
    [K in (typeof LYRIAN_PLAIN_ACTION_NAMES)[number]]: ActionDefinition
} {
    const out = {} as { [K in (typeof LYRIAN_PLAIN_ACTION_NAMES)[number]]: ActionDefinition };
    for (const name of LYRIAN_PLAIN_ACTION_NAMES) {
        out[name] = lyrianPlainActionDefinition(name, LYRIAN_ALIASES[name] ?? []);
    }
    return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// CONTEXT HOLDER
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CombatAction, ActionDefinition> = {
    attack: {
        schema: AttackSchema,
        handler: async (params: z.infer<typeof AttackSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId,
                action: 'attack',
                actorId: params.actorId,
                targetId: params.targetId,
                attackBonus: params.attackBonus,
                dc: params.dc,
                damage: params.damage,
                damageType: params.damageType,
                range: params.range
            }, ctx);
            return extractResultData(result, 'attack');
        },
        aliases: ['hit', 'strike', 'swing', 'shoot']
    },

    heal: {
        schema: HealSchema,
        handler: async (params: z.infer<typeof HealSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId,
                action: 'heal',
                actorId: params.actorId,
                targetId: params.targetId,
                amount: params.amount
            }, ctx);
            return extractResultData(result, 'heal');
        },
        aliases: ['cure', 'restore', 'mend']
    },

    move: {
        schema: MoveSchema,
        handler: async (params: z.infer<typeof MoveSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId,
                action: 'move',
                actorId: params.actorId,
                targetPosition: params.targetPosition
            }, ctx);
            return extractResultData(result, 'move');
        },
        aliases: ['walk', 'run', 'go', 'position']
    },

    disengage: {
        schema: DisengageSchema,
        handler: async (params: z.infer<typeof DisengageSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId,
                action: 'disengage',
                actorId: params.actorId
            }, ctx);
            return extractResultData(result, 'disengage');
        },
        aliases: ['retreat', 'withdraw', 'back_off']
    },

    cast_spell: {
        schema: CastSpellSchema,
        handler: async (params: z.infer<typeof CastSpellSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // P7.4: on a Lyrian encounter cast_spell IS use_ability — the spell
            // name is the ability query (Lyrian catalog, P7.1-P7.3 pipeline).
            // Legacy encounters keep the 5e spell path until P12.4.
            if (getEncounterRuleset(params.encounterId, ctx.sessionId) === 'lyrian') {
                const result = await handleExecuteCombatAction({
                    encounterId: params.encounterId,
                    action: 'use_ability',
                    actorId: params.actorId,
                    abilityName: params.spellName,
                    targetId: params.targetId,
                    targetIds: params.targetIds
                }, ctx);
                return extractResultData(result, 'use_ability');
            }
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId,
                action: 'cast_spell',
                actorId: params.actorId,
                spellName: params.spellName,
                targetId: params.targetId,
                targetIds: params.targetIds,
                slotLevel: params.slotLevel
            }, ctx);
            return extractResultData(result, 'cast_spell');
        },
        aliases: ['cast', 'spell', 'magic', 'invoke']
    },

    use_ability: {
        schema: UseAbilitySchema,
        handler: async (params: Record<string, unknown>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const result = await handleExecuteCombatAction({ ...params }, ctx);
            return extractResultData(result, 'use_ability');
        },
        aliases: ['cast_ability', 'ability'],
        description: 'Use a Lyrian ability (P7.4) — AP/RP/Mana costs, once-per-round families, Secret Art/Miracle caps, Potency saves, Lyrian attacks, Upkeep/Concentration/Stance/Song/Transformation/Domain registration'
    },

    dash: {
        schema: DashSchema,
        handler: async (params: z.infer<typeof DashSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');

            const sessionKey = `${ctx.sessionId}:${params.encounterId}`;
            let engine = getCombatManager().get(sessionKey);

            // Auto-load from DB if the engine isn't in memory (matches the
            // pattern in handleExecuteCombatAction). Without this, dash
            // returned "not found" after a process restart even when the
            // encounter still existed and other actions worked.
            //
            // Race-safe restore (PR #60 reviewer ask): two concurrent
            // requests can both find the engine missing and both load from
            // DB. CombatManager.create throws if the key already exists, so
            // wrap the create in a try/get fallback — the loser of the race
            // adopts the winner's engine.
            if (!engine) {
                const persisted = getDomainServices().encounter.loadState(params.encounterId);
                if (persisted) {
                    // Re-check in case another concurrent request restored it
                    // between our initial get() and now.
                    engine = getCombatManager().get(sessionKey);
                    if (!engine) {
                        const candidate = new CombatEngine(params.encounterId);
                        candidate.loadState(persisted);
                        try {
                            getCombatManager().create(sessionKey, candidate);
                            engine = candidate;
                        } catch {
                            // Lost the race — adopt the engine the winner created.
                            engine = getCombatManager().get(sessionKey);
                        }
                    }
                }
            }

            if (!engine) {
                return {
                    error: true,
                    actionType: 'dash',
                    message: `Encounter ${params.encounterId} not found.`
                };
            }
            const result = engine.applyDash(params.actorId);
            if (!result.ok) {
                return {
                    error: true,
                    actionType: 'dash',
                    actorId: params.actorId,
                    message: result.error
                };
            }
            return {
                success: true,
                actionType: 'dash',
                actorId: params.actorId,
                movementRemaining: result.movementRemaining,
                effect: `Movement speed doubled for this turn (budget now ${result.movementRemaining}ft)`,
                message: `${params.actorId} takes the Dash action. Movement doubled; ${result.movementRemaining}ft remaining.`
            };
        },
        aliases: ['sprint', 'run', 'hustle']
    },

    dodge: {
        schema: DodgeSchema,
        handler: async (params: z.infer<typeof DodgeSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // P6.7: on a Lyrian encounter Dodge is the 1 RP reaction
            // (0 RP while Defend is active). Legacy encounters keep the 5e
            // action (transitional until P12.4).
            if (getEncounterRuleset(params.encounterId, ctx.sessionId) === 'lyrian') {
                const result = await handleExecuteCombatAction({
                    encounterId: params.encounterId,
                    action: 'dodge',
                    actorId: params.actorId
                }, ctx);
                return extractResultData(result, 'dodge');
            }
            // Dodge grants advantage on DEX saves, attackers have disadvantage
            return {
                success: true,
                actionType: 'dodge',
                actorId: params.actorId,
                effect: 'Attacks against you have disadvantage. Advantage on DEX saves until your next turn.',
                message: `${params.actorId} takes the Dodge action.`
            };
        },
        aliases: ['evade', 'defensive']
    },

    help: {
        schema: HelpSchema,
        handler: async (params: z.infer<typeof HelpSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // Help grants advantage to an ally's next attack/check
            return {
                success: true,
                actionType: 'help',
                actorId: params.actorId,
                targetId: params.targetId,
                effect: `${params.targetId} gains advantage on their next attack roll or ability check.`,
                message: `${params.actorId} helps ${params.targetId}.`
            };
        },
        aliases: ['assist', 'aid']
    },

    ready: {
        schema: ReadySchema,
        handler: async (params: z.infer<typeof ReadySchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            // Ready holds an action for a trigger
            return {
                success: true,
                actionType: 'ready',
                actorId: params.actorId,
                readiedAction: params.readiedAction,
                trigger: params.trigger,
                effect: `Readied action: "${params.readiedAction}" when "${params.trigger}"`,
                message: `${params.actorId} readies an action.`
            };
        },
        aliases: ['prepare', 'hold', 'wait']
    },

    // ── P6.7: ruleset-shared Lyrian actions ─────────────────────────────────
    // 'prepare' and 'retreat' were legacy aliases (ready / disengage). They
    // are now first-class Lyrian actions; on a LEGACY encounter the alias
    // behaviour is preserved until P12.4.
    prepare: {
        schema: z.object({
            action: z.literal('prepare'),
            encounterId: z.string(),
            actorId: z.string(),
            readiedAction: z.string().optional(),
            ...lyrianActionExtraFields
        }),
        handler: async (params: Record<string, unknown>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            if (getEncounterRuleset(params.encounterId as string, ctx.sessionId) === 'lyrian') {
                // Lyrian Prepare: "X AP ... The AP is immediately consumed and
                // your turn is ended." (base cost 1-2 AP).
                const result = await handleExecuteCombatAction({ ...params }, ctx);
                return extractResultData(result, 'prepare');
            }
            // Legacy 5e: Prepare WAS the Ready action (transitional until P12.4).
            const readied = (params.readiedAction as string | undefined)
                ?? (params.description as string | undefined) ?? '';
            const trigger = (params.trigger as string | undefined) ?? '';
            return {
                success: true,
                actionType: 'ready',
                actorId: params.actorId,
                readiedAction: readied,
                trigger,
                effect: `Readied action: "${readied}" when "${trigger}"`,
                message: `${params.actorId} readies an action.`
            };
        },
        aliases: []
    },

    retreat: {
        schema: z.object({
            action: z.literal('retreat'),
            encounterId: z.string(),
            actorId: z.string(),
            ...lyrianActionExtraFields
        }),
        handler: async (params: Record<string, unknown>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            if (getEncounterRuleset(params.encounterId as string, ctx.sessionId) === 'lyrian') {
                // Lyrian Retreat: "1 AP: You cannot be targeted by attack of
                // opportunity." (non-heroic, once per turn).
                const result = await handleExecuteCombatAction({ ...params }, ctx);
                return extractResultData(result, 'retreat');
            }
            // Legacy 5e: 'retreat' WAS the Disengage alias (P12.4).
            const result = await handleExecuteCombatAction({
                encounterId: params.encounterId as string,
                action: 'disengage',
                actorId: params.actorId as string
            }, ctx);
            return extractResultData(result, 'disengage');
        },
        aliases: []
    },

    // ── P6.7: the Lyrian-only actions (factory-generated) ───────────────────
    ...lyrianPlainDefinitions()
};

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

function extractResultData(result: McpResponse, actionType: string): Record<string, unknown> {
    const fullText = result.content[0].text;

    // P6.7: the Lyrian executor embeds a dedicated action report (AP/RP spent,
    // hit/damage, trick attack, ...). Merge it into the result and strip the
    // block from the raw text.
    let lyrianData: Record<string, unknown> = {};
    let text = fullText;
    const lyrianMatch = text.match(/<!-- LYRIAN_ACTION_JSON\n([\s\S]*?)\nLYRIAN_ACTION_JSON -->/);
    if (lyrianMatch) {
        try {
            lyrianData = JSON.parse(lyrianMatch[1]) as Record<string, unknown>;
        } catch {
            // Keep the report empty on malformed JSON.
        }
        text = text.replace(lyrianMatch[0], '');
    }

    // Try to extract STATE_JSON
    const stateMatch = text.match(/<!-- STATE_JSON\n([\s\S]*?)\nSTATE_JSON -->/);
    if (stateMatch) {
        try {
            const stateData = JSON.parse(stateMatch[1]);
            return {
                success: true,
                actionType,
                ...stateData,
                ...lyrianData,
                rawText: text.replace(/<!-- STATE_JSON[\s\S]*?STATE_JSON -->/, '').trim()
            };
        } catch {
            // Fall through
        }
    }

    return {
        success: true,
        actionType,
        ...lyrianData,
        message: text.trim()
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & TOOL DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

export const CombatActionTool = {
    name: 'combat_action',
    description: `Execute combat actions during an encounter. Actions: ${ACTIONS.join(', ')}.

🎯 SELF-CONTAINED - This tool handles EVERYTHING for combat:
- Rolls dice internally (d20 for attacks, damage dice, saves)
- Auto-calculates attack bonus from character stats if not provided
- Auto-calculates damage from character stats if not provided
- Applies damage/healing and syncs HP to character database
- Tracks action economy (action/bonus/reaction)

DO NOT use math_manage for combat rolls - use this tool instead!

⚔️ ATTACK (minimal call):
{ action: "attack", encounterId, actorId, targetId }
Everything else auto-calculated. Returns: roll result, damage dealt, HP change.
Melee reaches 5ft. For a ranged or reach attack add range (feet), e.g. range: 150.
An attack outside the attacker's own turn uses its reaction (one per round).

🔮 CAST_SPELL (minimal call):
{ action: "cast_spell", encounterId, actorId, spellName, targetId }
Validates spell, rolls damage, applies effects, handles saves - all automatic.
On a LYRIAN encounter cast_spell IS use_ability (the spell name is the ability query).

🧙 USE_ABILITY (P7.4 — Lyrian encounters; rulebook §Secret Arts, §Miracles, keywords):
{ action: "use_ability", encounterId, actorId, abilityName, targetIds? }
Resolves the Lyrian ability through the P7.1-P7.3 pipeline (resolveLyrianAbility):
- Costs: AP/RP/Mana deducted from the participant's pools (choice/variable costs,
  Prone +1 AP/RP, Circuit first-use mana reduction, Overcharge extra spend).
- Cooldowns: once per round per upgrade family (Fireball = Fireball II), Rapid
  bypasses, Half Rapid is once per creature; Secret Art/Esoteric Art share ONE use
  per encounter; 1 Miracle per encounter.
- Saves: Potency (11 + Focus + potencyBonus) vs the target's 2d10 + Toughness.
- Attacks: attack-based abilities route through the Lyrian attack resolver
  (Blanketing/Scatter/Salvo, multi-attack abilities, AoE via targetIds —
  default: every other participant).
- Persistent effects registered: Upkeep (paid at the start of each turn or it
  ends), Concentration (max 1 per character, 0 AP drop/swap), Stance/Song/
  Transformation exclusivity slots, Domain (max 1 per location).
Overrides: attackType/damageType/attackCount/isTwoHanded (text heuristics),
potencyBonus, apToSpend/rpToSpend/manaToSpend ('X' costs), overchargeAp/
overchargeMana, seed. Aliases: cast_ability/ability→use_ability.

💚 SUPPORT:
- heal - Restore HP to a target
- help - Grant advantage to an ally

🏃 MOVEMENT:
- move - Move to a position (use available movement)
- dash - Double movement speed for the turn
- disengage - Move without provoking opportunity attacks

🛡️ DEFENSIVE:
- dodge - Legacy 5e: disadvantage on attacks against you, advantage on DEX saves (Lyrian: 1 RP reaction raising Evasion — see Lyrian Actions)
- ready - Prepare an action with a trigger

🆚 LYRIAN ACTIONS (P6.7 — Lyrian encounters; rulebook §Actions in combat):
- Attacks: light_attack (1 AP, 2d4+Power), heavy_attack (2 AP, 4d6+2xPower; 5d6 two-handed melee), precise_attack (2 AP, Pinpoint, focus x2), thrown_attack (1-2 AP light/heavy, 15ft), opportunity_attack (0 RP light / 1 RP heavy-precise, min damage = Power unless blocked)
- Defense: dodge (1 RP reaction), block (1 RP reaction), defend (3 AP → next Dodge/Block costs 0 RP)
- Tactical: move (1 AP per Speed), disengage (2 AP), stand (1 AP), crawl (2 AP, 5ft while Prone), push (2 AP, target may spend 1 RP), grapple (4 AP + 4 AP Upkeep, escape power to 8, no Bosses), prepare (1-2 AP, ends turn), interact_object (X AP), drop_object (0 AP), grab_ally (1 AP), aurasense (0 AP, 120ft unit-tier read), mount/dismount (1 AP; DC20 Riding = 0 AP fast variant)
- Stealth: hide (3 AP — 2 at Stealth +10), sneak (2 AP), hunker_down (2 AP), overwatch (2 AP, 90°/90ft cone), search (2 AP, 30ft + 10ft per +5 Perception). A Hiding attacker marks the Trick Attack (double RP to react)
- Escape: escape_map (start on a map edge, spend ALL AP as your first action)
- Downed Actions (P6.8 — while Downed, rulebook L866-876): grit (2 AP, heal 4 HP), play_dead (4 AP, feign death — ends on any other action), throw_rock (2 AP, 2 damage at a target up to 40ft, Sure Hit/Full Pierce); crawl (2 AP, 5ft while Prone) also works while Downed
- Grunts only: retreat (1 AP), stride (1 AP, double speed) — once per turn
- Shared names (move/disengage/dodge/prepare/retreat) route by the encounter ruleset — legacy 5e encounters keep their old behaviour.

Aliases: hit/strike→attack, cast/spell→cast_spell (use_ability on Lyrian encounters), cast_ability/ability→use_ability, sprint→dash, evade→dodge, guard→block, shove→push, conceal→hide, escape/flee→escape_map.`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        encounterId: z.string().describe('Encounter ID'),
        actorId: z.string().describe('ID of the acting character'),
        // P6.7: targetId/targetIds/targetPosition/damageType/trigger + P7.4
        // ability fields (abilityName, attack spec, cost declarations) come
        // from lyrianActionExtraFields (spread at the end).
        attackBonus: z.number().optional().describe('Attack bonus modifier'),
        dc: z.number().optional().describe('DC for the attack'),
        damage: z.union([z.number(), z.string()]).optional().describe('Damage amount or dice'),
        range: z.number().optional().describe('Attack reach or range in feet. Omit for melee (5ft); required to attack a target farther than 5ft away'),
        amount: z.number().optional().describe('Healing amount'),
        spellName: z.string().optional().describe('Spell name'),
        slotLevel: z.number().optional().describe('Spell slot level'),
        readiedAction: z.string().optional().describe('Description of readied action'),
        // P6.7: Lyrian action fields (declared once in combat-lyrian-actions.ts
        // — withSession parses through this schema and z.object strips the rest).
        ...lyrianActionExtraFields
    })
};

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleCombatAction(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    const response = await router(args as Record<string, unknown>, ctx);

    // Wrap response with ASCII formatting
    try {
        const parsed = JSON.parse(response.content[0].text);
        let output = '';

        if (parsed.error) {
            output = RichFormatter.header('Combat Error', '❌');
            output += RichFormatter.alert(parsed.message || 'Unknown error', 'error');
            if (parsed.suggestions) {
                output += RichFormatter.section('Did you mean?');
                parsed.suggestions.forEach((s: { value: string; similarity: number }) => {
                    output += `  • ${s.value} (${s.similarity}% match)\n`;
                });
            }
            if (parsed.validActions) {
                output += RichFormatter.section('Valid Actions');
                output += RichFormatter.list(parsed.validActions);
            }
        } else {
            // Format based on action type
            switch (parsed.actionType) {
                case 'attack':
                    output = RichFormatter.header('Attack', '⚔️');
                    if (parsed.hit !== undefined) {
                        output += RichFormatter.keyValue({
                            'Result': parsed.hit ? '🎯 HIT' : '💨 MISS',
                            'Roll': parsed.roll || 'N/A',
                            'vs AC': parsed.targetAC || 'N/A',
                            'Damage': parsed.hit ? (parsed.damage || 0) : '-'
                        });
                        if (parsed.damageType) {
                            output += `Damage type: ${parsed.damageType}\n`;
                        }
                    }
                    break;
                case 'heal':
                    output = RichFormatter.header('Healing', '💚');
                    output += RichFormatter.keyValue({
                        'Target': parsed.targetId || 'Unknown',
                        'HP Restored': parsed.amount || 0
                    });
                    break;
                case 'move':
                    output = RichFormatter.header('Movement', '🏃');
                    output += RichFormatter.keyValue({
                        'Actor': parsed.actorId,
                        'Position': parsed.targetPosition ? `(${parsed.targetPosition.x}, ${parsed.targetPosition.y})` : 'N/A'
                    });
                    break;
                case 'cast_spell':
                    output = RichFormatter.header('Spell Cast', '✨');
                    output += RichFormatter.keyValue({
                        'Spell': parsed.spellName || 'Unknown',
                        'Caster': parsed.actorId,
                        'Target': parsed.targetId || parsed.targetIds?.join(', ') || 'N/A'
                    });
                    break;
                case 'disengage':
                    output = RichFormatter.header('Disengage', '🔙');
                    output += `${parsed.actorId} disengages, avoiding opportunity attacks.\n`;
                    break;
                case 'dash':
                    output = RichFormatter.header('Dash', '💨');
                    output += `${parsed.actorId} dashes, doubling movement speed.\n`;
                    break;
                case 'dodge':
                    output = RichFormatter.header('Dodge', '🛡️');
                    output += `${parsed.actorId} takes the Dodge action.\n`;
                    break;
                case 'help':
                    output = RichFormatter.header('Help', '🤝');
                    output += `${parsed.actorId} helps ${parsed.targetId}.\n`;
                    break;
                case 'ready':
                    output = RichFormatter.header('Ready Action', '⏳');
                    output += RichFormatter.keyValue({
                        'Action': parsed.readiedAction,
                        'Trigger': parsed.trigger
                    });
                    break;
                default:
                    // P6.7: Lyrian actions carry their own report (apSpent,
                    // rpSpent, effect, ...) — give them a proper header.
                    output = parsed.lyrianAction
                        ? RichFormatter.header(`Lyrian Action: ${parsed.actionType}`, '🎯')
                        : RichFormatter.header('Combat Action', '⚔️');
            }

            // Add effect/message
            if (parsed.effect) {
                output += RichFormatter.alert(parsed.effect, 'info');
            }
            if (parsed.rawText) {
                output += '\n' + parsed.rawText + '\n';
            } else if (parsed.message && !parsed.effect) {
                output += parsed.message + '\n';
            }
        }

        // Embed JSON for programmatic access
        output += RichFormatter.embedJson(parsed, 'COMBAT_ACTION');

        return { content: [{ type: 'text', text: output }] };
    } catch {
        // If JSON parsing fails, return original response
        return response;
    }
}
