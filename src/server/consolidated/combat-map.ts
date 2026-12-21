/**
 * Consolidated Combat Map Tool
 * Replaces 7 separate tools for visualization and terrain:
 * render_map, calculate_aoe, update_terrain, place_prop,
 * measure_distance, generate_terrain_patch, generate_terrain_pattern
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, ActionDefinition, McpResponse } from '../../utils/action-router.js';
import { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import {
    handleRenderMap,
    handleCalculateAoe,
    handleUpdateTerrain,
    handlePlaceProp,
    handleMeasureDistance,
    handleGenerateTerrainPatch,
    handleGenerateTerrainPattern,
    resolveCombatEngine
} from '../handlers/combat-handlers.js';
import { extractResultData } from './response-utils.js';
// BM-A3: Discord battle-map wiring (discord_map / set_background / regen_background).
import { getDb } from '../../storage/index.js';
import { EncounterRepository } from '../../storage/repos/encounter.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { SecretRepository } from '../../storage/repos/secret.repo.js';
import { SceneRepository, getDisclosure, type Scene } from '../../storage/repos/scene.repo.js';
import { RegionRepository } from '../../storage/repos/region.repo.js';
import { ModuleAssetSchema, type ModuleAsset } from '../../schema/module-asset.js';
import type { Character, NPC } from '../../schema/character.js';
import type { CombatState } from '../../engine/combat/engine.js';
import type { EncounterMapBackground } from '../../schema/encounter.js';
import {
    buildDiscordBattleMapPayload,
    computeDiscordShortLabels,
    computeHealthBand,
    resolveDiscordCover,
    tokenFaction,
    type DiscordBattleMapPayload,
    type DiscordBattleMapStatus,
    type DiscordBattleMapTokenVisual
} from '../utils/discord-battlemap.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['render', 'aoe', 'update_terrain', 'place_prop', 'measure', 'generate_patch', 'generate_pattern', 'discord_map', 'set_background', 'regen_background', 'inspect_token'] as const;
type CombatMapAction = typeof ACTIONS[number];

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const RenderSchema = z.object({
    action: z.literal('render'),
    encounterId: z.string(),
    width: z.number().int().min(5).max(50).default(20),
    height: z.number().int().min(5).max(50).default(20),
    showLegend: z.boolean().default(true)
});

const AoeSchema = z.object({
    action: z.literal('aoe'),
    encounterId: z.string(),
    shape: z.enum(['circle', 'cone', 'line']),
    origin: z.object({ x: z.number(), y: z.number() }),
    radius: z.number().optional(),
    direction: z.object({ x: z.number(), y: z.number() }).optional(),
    length: z.number().optional(),
    angle: z.number().optional()
});

const UpdateTerrainSchema = z.object({
    action: z.literal('update_terrain'),
    encounterId: z.string(),
    operation: z.enum(['add', 'remove']),
    terrainType: z.enum(['obstacles', 'difficultTerrain', 'water']),
    tiles: z.array(z.string()).optional(),
    ranges: z.array(z.string()).optional(),
    gridWidth: z.number().int().min(1).max(500).default(100),
    gridHeight: z.number().int().min(1).max(500).default(100)
});

const PlacePropSchema = z.object({
    action: z.literal('place_prop'),
    encounterId: z.string(),
    position: z.string(),
    label: z.string(),
    propType: z.enum(['structure', 'cover', 'climbable', 'hazard', 'interactive', 'decoration']),
    heightFeet: z.number().int().min(0).optional(),
    // P6.6: Lyrian cover tiers (low +4 Evasion / high +6 Evasion +1 Guard /
    // full blocks LoS). Legacy 5e half/three_quarter kept as transitional
    // aliases for old map fixtures — remove in Phase 12.4.
    cover: z.enum(['none', 'low', 'high', 'full', 'half', 'three_quarter']).optional().default('none'),
    climbable: z.boolean().optional().default(false),
    climbDC: z.number().int().min(0).max(30).optional(),
    breakable: z.boolean().optional().default(false),
    hp: z.number().int().min(1).optional(),
    description: z.string().optional()
});

const MeasureSchema = z.object({
    action: z.literal('measure'),
    encounterId: z.string(),
    from: z.object({
        type: z.enum(['position', 'entity']),
        value: z.string()
    }),
    to: z.object({
        type: z.enum(['position', 'entity']),
        value: z.string()
    })
});

const GeneratePatchSchema = z.object({
    action: z.literal('generate_patch'),
    encounterId: z.string(),
    biome: z.enum(['forest', 'cave', 'village', 'dungeon', 'swamp', 'battlefield']),
    origin: z.object({ x: z.number().int(), y: z.number().int() }),
    width: z.number().int().min(5).max(100),
    height: z.number().int().min(5).max(100),
    density: z.number().min(0.1).max(1.0).default(0.5),
    seed: z.string().optional(),
    clearCenter: z.boolean().optional().default(false),
    pattern: z.enum(['river_valley', 'canyon', 'arena', 'mountain_pass']).optional()
});

const GeneratePatternSchema = z.object({
    action: z.literal('generate_pattern'),
    encounterId: z.string(),
    pattern: z.enum(['river_valley', 'canyon', 'arena', 'mountain_pass', 'maze', 'maze_rooms']),
    origin: z.object({ x: z.number().int(), y: z.number().int() }).default({ x: 0, y: 0 }),
    width: z.number().int().min(10).max(500).default(100),
    height: z.number().int().min(10).max(500).default(100),
    seed: z.string().optional(),
    corridorWidth: z.number().int().min(1).max(5).default(1),
    roomCount: z.number().int().min(0).max(20).default(5)
});

// ═══════════════════════════════════════════════════════════════════════════
// BM-A3: DISCORD BATTLE MAP ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The background generation knobs shared by set_background and
 * regen_background — declared once, spread into both action schemas. The
 * top-level inputSchema declares prompt/source/url/assetId/sceneId again for
 * withSession stripping (biome/seed/showLegend there are shared with
 * generate_patch/generate_pattern/render).
 */
const BackgroundGenFields = {
    prompt: z.string().optional()
        .describe('Image-generation prompt for the battle-map background'),
    biome: z.string().optional()
        .describe('Biome hint for the battle-map background (e.g. forest, cave, village, dungeon, swamp, battlefield)'),
    seed: z.string().optional()
        .describe('Deterministic seed for the battle-map background')
};

const DiscordMapSchema = z.object({
    action: z.literal('discord_map'),
    encounterId: z.string(),
    showLegend: z.boolean().default(true)
        .describe('Expanded embed legend (faction/size/conditions/DOWNED) — default true'),
    hideNpcInfo: z.boolean().optional()
        .describe('BM-A4: hide exact HP of enemies/NPCs behind qualitative health bands (Healthy/Wounded/Bloodied/Critical/Downed) on player-facing views — default true; per-token revealStats overrides'),
    sceneId: z.string().optional()
        .describe('Scene whose player-safe battle_map asset seeds the background when the encounter has none (default: the active revealed scene of the encounter world)')
});

const SetBackgroundSchema = z.object({
    action: z.literal('set_background'),
    encounterId: z.string(),
    source: z.enum(['module', 'generated', 'procedural'])
        .describe('Background source: module (url/assetId), generated (prompt/biome/seed), or procedural'),
    url: z.string().optional()
        .describe('Hosted battle-map image URL (source: module)'),
    assetId: z.string().optional()
        .describe('Module asset id (source: module)'),
    ...BackgroundGenFields
});

const RegenBackgroundSchema = z.object({
    action: z.literal('regen_background'),
    encounterId: z.string(),
    ...BackgroundGenFields
});

// ═══════════════════════════════════════════════════════════════════════════
// BM-A4: TOKEN INSPECTOR (inspect_token)
// ═══════════════════════════════════════════════════════════════════════════

const InspectTokenSchema = z.object({
    action: z.literal('inspect_token'),
    encounterId: z.string(),
    tokenId: z.string()
        .describe('Token (participant) id to inspect — the select-menu option value'),
    hideNpcInfo: z.boolean().optional()
        .describe('BM-A4: hide exact NPC/enemy stats behind the qualitative health band — default true; per-token revealStats overrides')
});

// ═══════════════════════════════════════════════════════════════════════════
// BM-A3: DISCORD BATTLE MAP HANDLER CORE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Load the encounter's live engine state (the BM-A2 race-safe auto-load
 * path). The CombatManager undo on rollback is registered for free here:
 * the manager's guard() snapshots the engine on the first get() inside a
 * unit of work, so a rolled-back call rewinds in-memory state alongside
 * the encounter row.
 */
function loadCombatStateForMap(encounterId: string, ctx: SessionContext): CombatState {
    const engine = resolveCombatEngine(encounterId, ctx.sessionId);
    if (!engine) {
        throw new Error(`Encounter ${encounterId} not found.`);
    }
    const state = engine.getState();
    if (!state) {
        throw new Error('No active encounter');
    }
    return state;
}

/** Persist engine state (tokens/terrain/props/mapBackground) via the encounter repo. */
function persistEncounterState(encounterId: string, state: CombatState): void {
    new EncounterRepository(getDb()).saveState(encounterId, state);
}

/**
 * BM-A1 token visuals from the character rows, keyed by token id — the
 * builder merges them over the hydrated tokens (override wins). The
 * established token->character match is the id (syncParticipantHpFromDb).
 */
function collectTokenVisuals(state: CombatState): Record<string, DiscordBattleMapTokenVisual> {
    const charRepo = new CharacterRepository(getDb());
    const visuals: Record<string, DiscordBattleMapTokenVisual> = {};
    for (const participant of state.participants) {
        const character = charRepo.findById(participant.id);
        if (!character) continue;
        const visual: DiscordBattleMapTokenVisual = {};
        // The schema fields are nullable().optional() — `!= null` narrows
        // away BOTH null and undefined (the builder wants string|undefined).
        if (character.ownerDiscordId != null) visual.ownerDiscordId = character.ownerDiscordId;
        if (character.tokenImageUrl != null) visual.tokenImageUrl = character.tokenImageUrl;
        if (character.tokenColor != null) visual.tokenColor = character.tokenColor;
        if (character.tokenLabel != null) visual.tokenLabel = character.tokenLabel;
        if (Object.keys(visual).length > 0) visuals[participant.id] = visual;
    }
    return visuals;
}

/**
 * The scene the module battle-map auto-detect reads: the explicit sceneId,
 * else the ACTIVE scene of the encounter's world — the latest REVEALED one
 * (unrevealed later scenes stay roadmap-only; the scene_manage 'current'
 * rule). World resolution: ctx.worldId, else the encounter region's world.
 */
function resolveBattleMapScene(
    encounterId: string,
    ctx: SessionContext,
    sceneIdParam?: string
): Scene | null {
    const db = getDb();
    const sceneRepo = new SceneRepository(db);
    if (sceneIdParam) {
        return sceneRepo.findById(sceneIdParam);
    }
    let worldId = ctx.worldId;
    if (!worldId) {
        const row = new EncounterRepository(db).findById(encounterId);
        if (row?.region_id) {
            worldId = new RegionRepository(db).findById(row.region_id)?.worldId;
        }
    }
    if (!worldId) return null;
    // listRecent is newest-first; the active scene is the latest REVEALED one.
    return sceneRepo.listRecent(worldId, 100).find(scene => getDisclosure(scene).revealed) ?? null;
}

/**
 * First player-safe battle_map asset with a hosted (http/https) source on
 * the scene. HARD GUARD (M2 invariant): gm_only assets never leak into the
 * player map; a local-path asset cannot be embedded by Discord, so it is
 * skipped too.
 */
function findPlayerBattleMapAsset(scene: Scene): { asset: ModuleAsset; url: string } | null {
    const raw = scene.engineState.assets;
    if (!Array.isArray(raw)) return null;
    for (const entry of raw) {
        const parsed = ModuleAssetSchema.safeParse(entry);
        if (!parsed.success) continue;
        const asset = parsed.data;
        if (asset.kind !== 'battle_map' || asset.audience !== 'player') continue;
        const source = asset.source?.trim();
        if (!source || !/^https?:\/\//i.test(source)) continue;
        return { asset, url: source };
    }
    return null;
}

/** Heuristic biome for the generated-background default (generate_patch enum). */
function inferBattleMapBiome(state: CombatState): string {
    if ((state.terrain?.water?.length ?? 0) > 0) return 'swamp';
    if ((state.props ?? []).some(prop => prop.propType === 'structure' || prop.propType === 'decoration')) {
        return 'village';
    }
    return 'battlefield';
}

function inferBattleMapPrompt(encounterId: string, state: CombatState, scene: Scene | null): string {
    const setting = scene?.title?.trim() || scene?.placeLabel?.trim() || `encounter ${encounterId}`;
    const visible = state.participants.filter(p => !(p.isEnemy === true && p.presenceConcealed === true)).length;
    return `Lyrian Chronicles tactical battle map — ${setting} — round ${state.round}, ${visible} visible combatants, 5ft grid`;
}

/** Build the Discord battle-map payload for an encounter (status from the row). */
function buildMapPayload(
    state: CombatState,
    encounterId: string,
    options: {
        showLegend?: boolean;
        tokenVisuals?: Record<string, DiscordBattleMapTokenVisual>;
        hideNpcInfo?: boolean;
    } = {}
): DiscordBattleMapPayload {
    const rowStatus = new EncounterRepository(getDb()).findById(encounterId)?.status;
    const status: DiscordBattleMapStatus =
        rowStatus === 'completed' || rowStatus === 'paused' ? rowStatus : 'active';
    return buildDiscordBattleMapPayload(state, {
        encounterId,
        status,
        showLegend: options.showLegend ?? true,
        tokenVisuals: options.tokenVisuals,
        // BM-A4: player-facing views hide NPC/enemy exact HP behind the
        // qualitative band by default (the pure builder defaults false).
        hideNpcInfo: options.hideNpcInfo ?? true
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// BM-A3: DISCORD BATTLE MAP ACTIONS
// ═══════════════════════════════════════════════════════════════════════════

async function handleDiscordMapAction(
    params: z.infer<typeof DiscordMapSchema>,
    ctx: SessionContext
): Promise<object> {
    const state = loadCombatStateForMap(params.encounterId, ctx);

    // BM-A1: enrich the tokens with persisted character visuals (id match).
    const tokenVisuals = collectTokenVisuals(state);

    // Auto-detect the background when the encounter has none: a player-safe
    // module battle_map asset wins; else a generated default. Pin it on the
    // engine state AND persist, so the identity (and its version
    // cache-buster) is stable across calls and reloads.
    let backgroundNote = 'existing background kept';
    if (!state.mapBackground) {
        const scene = resolveBattleMapScene(params.encounterId, ctx, params.sceneId);
        const found = scene ? findPlayerBattleMapAsset(scene) : null;
        if (found) {
            state.mapBackground = {
                source: 'module',
                url: found.url,
                assetId: found.asset.id,
                version: 1
            };
            backgroundNote = `module map "${found.asset.name}" (${found.asset.id})`;
        } else {
            state.mapBackground = {
                source: 'generated',
                biome: inferBattleMapBiome(state),
                prompt: inferBattleMapPrompt(params.encounterId, state, scene),
                version: 1
            };
            backgroundNote = `generated default (biome: ${state.mapBackground.biome})`;
        }
        persistEncounterState(params.encounterId, state);
    }

    const discordBattleMap = buildMapPayload(state, params.encounterId, {
        showLegend: params.showLegend,
        tokenVisuals,
        hideNpcInfo: params.hideNpcInfo
    });

    return {
        actionType: 'discord_map',
        success: true,
        encounterId: params.encounterId,
        message: `Battle map ready for encounter ${params.encounterId} — round ${state.round}, ${discordBattleMap.tokens.length} visible token(s), ${discordBattleMap.grid.width}x${discordBattleMap.grid.height} grid, background: ${backgroundNote} v${discordBattleMap.background.version}. Post the discordBattleMap payload in the COMBAT_MAP_JSON block to Discord (embed + battlemap.png attachment); regen_background for a newly generated map.`,
        discordBattleMap
    };
}

async function handleSetBackgroundAction(
    params: z.infer<typeof SetBackgroundSchema>,
    ctx: SessionContext
): Promise<object> {
    const state = loadCombatStateForMap(params.encounterId, ctx);
    const prev = state.mapBackground;

    // Full replacement of the identity fields the caller supplied — a stale
    // module url must not survive a switch to generated/procedural. The
    // version bump is the consumer cache-buster.
    const mapBackground: EncounterMapBackground = {
        source: params.source,
        version: (prev?.version ?? 0) + 1
    };
    if (params.url !== undefined) mapBackground.url = params.url;
    if (params.assetId !== undefined) mapBackground.assetId = params.assetId;
    if (params.prompt !== undefined) mapBackground.prompt = params.prompt;
    if (params.biome !== undefined) mapBackground.biome = params.biome;
    if (params.seed !== undefined) mapBackground.seed = params.seed;

    state.mapBackground = mapBackground;
    persistEncounterState(params.encounterId, state);

    const discordBattleMap = buildMapPayload(state, params.encounterId);
    const sourceNote = params.source === 'module'
        ? 'url/assetId recorded.'
        : params.source === 'generated'
            ? 'consumers regenerate from prompt/biome/seed.'
            : 'consumers render the procedural default.';
    return {
        actionType: 'set_background',
        success: true,
        encounterId: params.encounterId,
        version: mapBackground.version,
        message: `Battle-map background set to ${params.source} v${mapBackground.version} for encounter ${params.encounterId} (${sourceNote}). The discordBattleMap payload in the COMBAT_MAP_JSON block carries it — refresh the Discord map with discord_map.`,
        discordBattleMap
    };
}

async function handleRegenBackgroundAction(
    params: z.infer<typeof RegenBackgroundSchema>,
    ctx: SessionContext
): Promise<object> {
    const state = loadCombatStateForMap(params.encounterId, ctx);
    const prev = state.mapBackground;

    // "New map": source flips to generated, the stale module url/assetId are
    // cleared (not carried over), the version bumps. prompt/biome carry over
    // unless overridden — but the seed is ALWAYS fresh unless pinned, or the
    // consumer would regenerate the identical map. Tokens/terrain/props and
    // the turn order are untouched.
    const mapBackground: EncounterMapBackground = {
        source: 'generated',
        seed: params.seed ?? randomUUID(),
        version: (prev?.version ?? 0) + 1
    };
    const prompt = params.prompt ?? prev?.prompt;
    if (prompt !== undefined) mapBackground.prompt = prompt;
    const biome = params.biome ?? prev?.biome;
    if (biome !== undefined) mapBackground.biome = biome;

    state.mapBackground = mapBackground;
    persistEncounterState(params.encounterId, state);

    const discordBattleMap = buildMapPayload(state, params.encounterId);
    return {
        actionType: 'regen_background',
        success: true,
        encounterId: params.encounterId,
        version: mapBackground.version,
        message: `Battle-map background regenerated — generated v${mapBackground.version} for encounter ${params.encounterId} (tokens/terrain untouched; stale module url cleared). The discordBattleMap payload in the COMBAT_MAP_JSON block carries the new background — post it to Discord.`,
        discordBattleMap
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// BM-A4: TOKEN INSPECTOR HANDLER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * BM-A4 GM notes for a token: the character's behavior notes (NPCSchema —
 * the GM-facing behavior directive) + the DM notes of the secrets linked to
 * it (secrets.notes is the engine's DM-notes store). Empty -> undefined
 * (the field is omitted from the card).
 */
function collectTokenGmNotes(
    tokenId: string,
    character: Character | NPC | null,
): string | undefined {
    const parts: string[] = [];
    if (character && 'behavior' in character && character.behavior?.trim()) {
        parts.push(character.behavior.trim());
    }
    for (const secret of new SecretRepository(getDb()).find({ linkedEntityId: tokenId })) {
        if (secret.notes?.trim()) parts.push(secret.notes.trim());
    }
    return parts.length > 0 ? parts.join(' | ') : undefined;
}

/**
 * BM-A4 read-only token inspector — the select-menu pick (or any token id).
 * Labels/factions run through the SAME builder pipeline the map renders
 * from (computeDiscordShortLabels + tokenFaction), so the card matches the
 * map the players see. Hidden (NPC/enemy + hideNpcInfo + !revealStats):
 * token_card with the qualitative band — NO exact HP/AC/Evasion/Guard/notes.
 * PCs and revealed tokens: the full card (characterId + kind
 * 'character_sheet' when a character row matches the token id).
 */
async function handleInspectTokenAction(
    params: z.infer<typeof InspectTokenSchema>,
    ctx: SessionContext
): Promise<object> {
    const state = loadCombatStateForMap(params.encounterId, ctx);
    const participant = state.participants.find(p => p.id === params.tokenId);
    if (!participant) {
        throw new Error(`Token ${params.tokenId} not found in encounter ${params.encounterId}.`);
    }

    const labels = computeDiscordShortLabels(state, { tokenVisuals: collectTokenVisuals(state) });
    const faction = tokenFaction(participant);
    const position = participant.position ?? { x: 0, y: 0 };
    const gridCoord = `${position.x},${position.y}`;
    const conditions = (participant.conditions ?? []).map(condition => condition.type);
    const elevationFt = position.z ? position.z : undefined;
    const shortLabel = labels.get(participant.id) ?? '??';

    // Hidden = NPC/enemy side + hideNpcInfo on + not GM-revealed. PCs always
    // show exact stats.
    const hidden = (params.hideNpcInfo ?? true) && faction !== 'pc' && participant.revealStats !== true;

    const character = new CharacterRepository(getDb()).findById(participant.id);

    if (hidden) {
        const healthBand = computeHealthBand(participant.hp, participant.maxHp);
        return {
            actionType: 'inspect_token',
            success: true,
            encounterId: params.encounterId,
            tokenId: participant.id,
            kind: 'token_card',
            hiddenStats: true,
            name: participant.name,
            shortLabel,
            position,
            gridCoord,
            faction,
            healthBand,
            conditions,
            ...(elevationFt !== undefined ? { elevationFt } : {}),
            message: `Token ${participant.id} (${participant.name}) — hidden NPC info: ${healthBand}. Set revealStats on the token or pass hideNpcInfo: false for exact stats.`
        };
    }

    // Revealed/PC card: exact HP + defensive stats + cover on the square +
    // GM notes. `ac` is a legacy 5e runtime field (TokenSchema) — the
    // engine participant does not declare it, same widening as BM-A1.
    const notes = collectTokenGmNotes(participant.id, character);
    const ac = (participant as { ac?: number }).ac;
    return {
        actionType: 'inspect_token',
        success: true,
        encounterId: params.encounterId,
        tokenId: participant.id,
        kind: character ? 'character_sheet' : 'token_card',
        ...(character ? { characterId: character.id } : {}),
        name: participant.name,
        shortLabel,
        position,
        gridCoord,
        faction,
        hp: participant.hp,
        maxHp: participant.maxHp,
        ...(ac !== undefined ? { ac } : {}),
        ...(participant.evasion !== undefined ? { evasion: participant.evasion } : {}),
        ...(participant.guard !== undefined ? { guard: participant.guard } : {}),
        conditions,
        cover: resolveDiscordCover(state, position.x, position.y),
        ...(elevationFt !== undefined ? { elevationFt } : {}),
        ...(notes ? { notes } : {}),
        message: `Token ${participant.id} (${participant.name}) — ${participant.hp}/${participant.maxHp} HP at ${gridCoord}${character ? ` (character sheet ${character.id})` : ''}.`
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// CONTEXT HOLDER
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<CombatMapAction, ActionDefinition> = {
    render: {
        schema: RenderSchema,
        handler: async (params: z.infer<typeof RenderSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...renderParams } = params;
            const result = await handleRenderMap(renderParams, ctx);
            return extractResultData(result, 'render');
        },
        aliases: ['map', 'show_map', 'display', 'view']
    },

    aoe: {
        schema: AoeSchema,
        handler: async (params: z.infer<typeof AoeSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...aoeParams } = params;
            const result = await handleCalculateAoe(aoeParams, ctx);
            return extractResultData(result, 'aoe');
        },
        aliases: ['calculate_aoe', 'area', 'area_of_effect', 'blast']
    },

    update_terrain: {
        schema: UpdateTerrainSchema,
        handler: async (params: z.infer<typeof UpdateTerrainSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...terrainParams } = params;
            const result = await handleUpdateTerrain(terrainParams, ctx);
            return extractResultData(result, 'update_terrain');
        },
        aliases: ['terrain', 'modify_terrain', 'add_terrain', 'remove_terrain']
    },

    place_prop: {
        schema: PlacePropSchema,
        handler: async (params: z.infer<typeof PlacePropSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...propParams } = params;
            const result = await handlePlaceProp(propParams, ctx);
            return extractResultData(result, 'place_prop');
        },
        aliases: ['prop', 'add_prop', 'object', 'feature']
    },

    measure: {
        schema: MeasureSchema,
        handler: async (params: z.infer<typeof MeasureSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...measureParams } = params;
            const result = await handleMeasureDistance(measureParams, ctx);
            return extractResultData(result, 'measure');
        },
        aliases: ['distance', 'measure_distance', 'range', 'how_far']
    },

    generate_patch: {
        schema: GeneratePatchSchema,
        handler: async (params: z.infer<typeof GeneratePatchSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...patchParams } = params;
            const result = await handleGenerateTerrainPatch(patchParams, ctx);
            return extractResultData(result, 'generate_patch');
        },
        aliases: ['patch', 'gen_patch', 'biome']
    },

    generate_pattern: {
        schema: GeneratePatternSchema,
        handler: async (params: z.infer<typeof GeneratePatternSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            const { action, ...patternParams } = params;
            const result = await handleGenerateTerrainPattern(patternParams, ctx);
            return extractResultData(result, 'generate_pattern');
        },
        aliases: ['pattern', 'gen_pattern', 'maze', 'arena']
    },

    discord_map: {
        schema: DiscordMapSchema,
        handler: async (params: z.infer<typeof DiscordMapSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            return handleDiscordMapAction(params, ctx);
        },
        aliases: ['discord', 'visual_map', 'battlemap'],
        description: 'Build/update the Discord visual battle map: the COMBAT_MAP_JSON discordBattleMap payload (spoiler-safe tokens + BM-A1 owner/token visuals, tight grid viewport, terrain/props, background identity, embed + token-inspector select menu above Refresh/New Map/Legend buttons). Auto-detects a player-safe module battle_map asset (sceneId, else the active revealed scene) as the background; gm_only assets never leak. showLegend defaults true; hideNpcInfo defaults true (qualitative health bands for enemies/NPCs — per-token revealStats overrides). Aliases: discord, visual_map, battlemap.'
    },

    set_background: {
        schema: SetBackgroundSchema,
        handler: async (params: z.infer<typeof SetBackgroundSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            return handleSetBackgroundAction(params, ctx);
        },
        aliases: ['map_background', 'use_map'],
        description: 'Set the encounter battle-map background — source module (url/assetId), generated (prompt/biome/seed), or procedural. Bumps the consumer cache version, persists, and returns the updated discordBattleMap payload. Aliases: map_background, use_map.'
    },

    regen_background: {
        schema: RegenBackgroundSchema,
        handler: async (params: z.infer<typeof RegenBackgroundSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            return handleRegenBackgroundAction(params, ctx);
        },
        aliases: ['regen_map', 'new_map'],
        description: 'Regenerate the battle-map background as a NEW map: source generated, version bumped, stale module url/assetId cleared, tokens/terrain/props untouched. prompt/biome/seed optional (the seed is always fresh unless pinned). Aliases: regen_map, new_map.'
    },

    inspect_token: {
        schema: InspectTokenSchema,
        handler: async (params: z.infer<typeof InspectTokenSchema>, ctx?: SessionContext) => {
            if (!ctx) throw new Error('No session context');
            return handleInspectTokenAction(params, ctx);
        },
        aliases: ['inspect', 'token_inspect'],
        description: 'Read-only token inspector card (the select-menu pick or any token id): PCs/revealed tokens get exact HP + AC/Evasion/Guard + cover on the square + GM notes (behavior + linked secret DM notes) + characterId/kind character_sheet when a character row matches; hidden NPCs/enemies get a spoiler token_card (healthBand instead of exact HP — no AC/Evasion/Guard/notes). hideNpcInfo defaults true; per-token revealStats overrides. Aliases: inspect, token_inspect.'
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

export const CombatMapTool = {
    name: 'combat_map',
    description: `Unified combat map and terrain operations. Actions: ${ACTIONS.join(', ')}.

🗺️ VISUALIZATION:
- render - ASCII map of combat state (positions, terrain, combatants)
- aoe - Calculate area of effect (circle/cone/line)
- measure - Distance between points or entities

🏔️ TERRAIN:
- update_terrain - Add/remove obstacles, difficult terrain, water
- place_prop - Add props (structures, cover, climbables, hazards). Lyrian cover tiers (P6.6): low (+4 Evasion), high (+6 Evasion, +1 Guard), full (blocks Line of Sight); legacy half/three_quarter still accepted.

🎲 GENERATION:
- generate_patch - Procedural terrain by biome (forest, cave, dungeon, etc.)
- generate_pattern - Geometric patterns (maze, arena, river_valley, canyon)

🖼️ DISCORD BATTLE MAP (BM-A3/BM-A4):
- discord_map - Display/update the VISUAL battle map in Discord: the COMBAT_MAP_JSON block carries a discordBattleMap payload (spoiler-safe tokens enriched with owner/token visuals from character rows, tight grid viewport, terrain/props, background identity, embed + token-inspector select menu above Refresh/New Map/Legend buttons). Auto-detects a player-safe module battle_map asset as the background (explicit sceneId, else the active revealed scene of the world); gm_only assets never leak. showLegend defaults true; hideNpcInfo defaults true (enemies/NPCs show qualitative health bands instead of exact HP — per-token revealStats overrides; hideNpcInfo: false shows exact HP for everyone). Aliases: discord, visual_map, battlemap.
- set_background - Set the encounter's battle-map background: source module (url/assetId), generated (prompt/biome/seed), or procedural. Bumps the consumer cache version. Aliases: map_background, use_map.
- regen_background - Players want a NEWLY GENERATED map: bumps the background version, clears the stale module url, keeps tokens/terrain. prompt/biome/seed optional. Aliases: regen_map, new_map.
- inspect_token - Read-only token inspector card for the select-menu pick (or any token id): PCs/revealed tokens get the full card (exact HP, AC/Evasion/Guard, cover on the square, GM notes from behavior + linked secret DM notes, characterId + kind character_sheet when a character row matches); hidden NPCs/enemies get a spoiler card (healthBand instead of exact HP — no AC/Evasion/Guard/notes). hideNpcInfo defaults true; per-token revealStats overrides. Aliases: inspect, token_inspect.

Call combat_map action: 'discord_map' to display/update the visual battle map in Discord; 'inspect_token' for the GM token inspector; 'regen_background' when players want a newly generated map.

Use combat_manage for encounter lifecycle (create, end, advance).
Use combat_action for combat actions (attack, move, cast).`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        encounterId: z.string().describe('Encounter ID'),
        // Render params
        width: z.number().optional(),
        height: z.number().optional(),
        showLegend: z.boolean().optional(),
        // AoE params
        shape: z.enum(['circle', 'cone', 'line']).optional(),
        origin: z.object({ x: z.number(), y: z.number() }).optional(),
        radius: z.number().optional(),
        direction: z.object({ x: z.number(), y: z.number() }).optional(),
        length: z.number().optional(),
        angle: z.number().optional(),
        // Terrain params
        operation: z.enum(['add', 'remove']).optional(),
        terrainType: z.enum(['obstacles', 'difficultTerrain', 'water']).optional(),
        tiles: z.array(z.string()).optional(),
        ranges: z.array(z.string()).optional(),
        gridWidth: z.number().optional(),
        gridHeight: z.number().optional(),
        // Prop params
        position: z.string().optional(),
        label: z.string().optional(),
        propType: z.enum(['structure', 'cover', 'climbable', 'hazard', 'interactive', 'decoration']).optional(),
        heightFeet: z.number().optional(),
        // P6.6: Lyrian cover tiers + transitional legacy 5e aliases (P12.4).
        cover: z.enum(['none', 'low', 'high', 'full', 'half', 'three_quarter']).optional(),
        climbable: z.boolean().optional(),
        climbDC: z.number().optional(),
        breakable: z.boolean().optional(),
        hp: z.number().optional(),
        description: z.string().optional(),
        // Measure params
        from: z.object({ type: z.enum(['position', 'entity']), value: z.string() }).optional(),
        to: z.object({ type: z.enum(['position', 'entity']), value: z.string() }).optional(),
        // Generation params
        biome: z.string().optional()
            .describe('Biome — generate_patch: forest/cave/village/dungeon/swamp/battlefield; background actions: any string'),
        pattern: z.enum(['river_valley', 'canyon', 'arena', 'mountain_pass', 'maze', 'maze_rooms']).optional(),
        density: z.number().optional(),
        seed: z.string().optional(),
        clearCenter: z.boolean().optional(),
        corridorWidth: z.number().optional(),
        roomCount: z.number().optional(),
        // BM-A3: Discord battle-map + background params. Declared here so
        // withSession does not strip them (showLegend/biome/seed above are
        // shared with render/generate_patch/generate_pattern).
        sceneId: z.string().optional(),
        source: z.enum(['module', 'generated', 'procedural']).optional(),
        url: z.string().optional(),
        assetId: z.string().optional(),
        prompt: z.string().optional(),
        // BM-A4: token inspector + GM hide-NPC-info. Declared here for the
        // same withSession stripping reason.
        tokenId: z.string().optional(),
        hideNpcInfo: z.boolean().optional()
    })
};

// ═══════════════════════════════════════════════════════════════════════════
// HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export async function handleCombatMap(args: unknown, ctx: SessionContext): Promise<McpResponse> {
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
                case 'render':
                    output = RichFormatter.header('Combat Map', '🗺️');
                    break;
                case 'aoe':
                    output = RichFormatter.header('Area of Effect', '💥');
                    // Ponytail #14: handleCalculateAoe embeds calculateAoE's
                    // result — the keys are `tiles` / `affectedParticipants`
                    // (the old affectedTiles/affectedEntities never existed).
                    if (parsed.tiles) {
                        output += RichFormatter.keyValue({
                            'Tiles Affected': parsed.tiles.length,
                            'Entities Hit': parsed.affectedParticipants?.length || 0
                        });
                    }
                    break;
                case 'measure':
                    output = RichFormatter.header('Distance', '📏');
                    if (parsed.distance !== undefined) {
                        output += RichFormatter.keyValue({ 'Distance': `${parsed.distance} ft` });
                    }
                    break;
                case 'update_terrain':
                    output = RichFormatter.header('Terrain Updated', '🏔️');
                    break;
                case 'place_prop':
                    output = RichFormatter.header('Prop Placed', '🏗️');
                    break;
                case 'generate_patch':
                    output = RichFormatter.header('Terrain Generated', '🌲');
                    break;
                case 'generate_pattern':
                    output = RichFormatter.header('Pattern Generated', '🔷');
                    break;
                case 'discord_map':
                    output = RichFormatter.header('Discord Battle Map', '⚔️');
                    break;
                case 'set_background':
                    output = RichFormatter.header('Battle Map Background', '🎨');
                    break;
                case 'regen_background':
                    output = RichFormatter.header('Battle Map Regenerated', '🎨');
                    break;
                case 'inspect_token':
                    output = RichFormatter.header('Token Inspection', '🔍');
                    break;
                default:
                    output = RichFormatter.header('Map Operation', '🗺️');
            }

            // Add raw text/map if present
            if (parsed.rawText) {
                output += '\n```\n' + parsed.rawText + '\n```\n';
            } else if (parsed.message && parsed.message.includes('\n')) {
                // Multi-line messages are likely ASCII art
                output += '\n```\n' + parsed.message + '\n```\n';
            } else if (parsed.message) {
                output += '\n' + parsed.message + '\n';
            }
        }

        output += RichFormatter.embedJson(parsed, 'COMBAT_MAP');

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
