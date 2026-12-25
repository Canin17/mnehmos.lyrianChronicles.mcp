/**
 * Fort Caen starter-scenario seeder (P12.5).
 *
 * Bridges docs/fort-caen/fort-caen-bootstrap.json into a campaign database
 * through the real Lyrian repositories and consolidated MCP handlers —
 * the in-process pattern of the removed scripts/seed-bastion.ts, scaled to the
 * Fort Caen bundle (one newbie module, six scenes, three stat blocks,
 * one skill encounter; docs/fort-caen/SPEC.md).
 *
 * Seeded surfaces:
 *   - World + settlement + 7 locations        → worlds / pois
 *   - Factions (4)                            → narrative_manage notes
 *   - NPCs (3)                                → CharacterRepository
 *   - LLM agents + secrets (Mickey, Hooge)    → agent_manage handlers
 *   - Bestiary enemy templates (3)            → CharacterRepository + LYRIAN_ENEMY_PRESETS
 *   - Encounters (3 presets)                  → spawn_manage (LYRIAN_ENCOUNTER_PRESETS)
 *   - Goblin Chase skill encounter            → skill_manage + SkillEncounterRepository
 *   - Quests (2, Clim/EXP/Interlude rewards)  → QuestRepository
 *   - Scenes 1–6                              → SceneRepository (chained previous_scene_id;
 *     Scene 1 revealed, later scenes sealed — spoiler-free hooks + teaser-only loot/rewards)
 *
 * Idempotency: every surface uses deterministic ids (or tag/prefix scans
 * for handler-generated rows) and an existence check before create —
 * re-running seedFortCaen on the same DB duplicates nothing.
 *
 * Printed-vs-derived: Hooge Farker's NPC sheet carries the module's exact
 * printed block (HP 100 / Mana 3). computeLyrianDerivedStats would derive
 * maxHp 60 / maxMana 11 from his main stats — the module's hand-tuned boss
 * values are canon; the derived AP/RP/initiative/evasion/guard already
 * agree with the printed block. Bestiary templates and encounter rosters
 * use generateLyrianEnemy (the merged preset API); their printed blocks
 * ride along in the behavior text.
 *
 * Run:
 *   npx tsx scripts/seed-fort-caen.ts [--db-path <path> | --db <path>] [--party-size <n>] [--bootstrap <path>]
 *
 * The DB path resolves through getDb()/useSingleUserDatabase() —
 * --db-path / --db, RPG_MCP_DB_PATH, or the platform AppData default.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';

import { atomic } from '../src/storage/unit-of-work.js';
import { getDb, migrate, setDb, useSingleUserDatabase } from '../src/storage/index.js';
import { WorldRepository } from '../src/storage/repos/world.repo.js';
import { PoiRepository } from '../src/storage/repos/poi.repo.js';
import { CharacterRepository } from '../src/storage/repos/character.repo.js';
import { AgentRepository } from '../src/storage/repos/agent.repo.js';
import { QuestRepository } from '../src/storage/repos/quest.repo.js';
import { SceneRepository } from '../src/storage/repos/scene.repo.js';
import { EncounterRepository } from '../src/storage/repos/encounter.repo.js';
import { SkillEncounterRepository } from '../src/storage/repos/skill-encounter.repo.js';
import { getCombatManager } from '../src/server/state/combat-manager.js';
import { findLyrianAbility, findLyrianKeyword, getLyrianCatalog } from '../src/content/lyrian-catalog.js';
import { generateLyrianEnemy, getLyrianEnemyPreset } from '../src/data/creature-presets.js';
import type { LyrianEnemyPreset } from '../src/data/creature-presets.js';
import { getLyrianEncounterPreset } from '../src/data/encounter-presets.js';
import { resolveCharacterCompetency } from '../src/agent/runtime/competency.js';
import { handleNarrativeManage } from '../src/server/consolidated/narrative-manage.js';
import {
    handleAddSecret as handleAgentAddSecret,
    handleCreate as handleAgentCreate,
} from '../src/server/consolidated/agent-manage.js';
import { buildLyrianEnemyCharacter, handleSpawnManage } from '../src/server/consolidated/spawn-manage.js';
import { handleSkillManage } from '../src/server/consolidated/skill-manage.js';
import type { SessionContext } from '../src/server/types.js';
import type { AgentSecretImportance } from '../src/schema/agent.js';
import type { LyrianUnitTier } from '../src/schema/character.js';
import type { Quest } from '../src/schema/quest.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════

const SESSION_ID = 'fort-caen-seeder';
const EXPECTED_RULESET = 'Lyrian Chronicles v0.13.3';
const FORT_CAEN_WORLD_ID = 'fort-caen-world';
const WORLD_NAME = 'Trouble At Fort Caen';
const WORLD_WIDTH = 100;
const WORLD_HEIGHT = 100;
/** The module party starts at SC 1000 (player_brief: 1000 class EXP). */
const MODULE_PARTY_SPIRIT_CORE = 1000;
const DEFAULT_PARTY_SIZE = 4;
const SKILL_ENCOUNTER_ID = 'goblin-chase';
const GOBLIN_CHASE_EVENT_ID = 'goblin-chase';
const AGENT_PROVIDER = 'openai';

/** Encounters seeded from LYRIAN_ENCOUNTER_PRESETS (scene 3 ×2, scene 5 ×1). */
const ENCOUNTER_PRESET_IDS = ['goblin_ambush', 'hobgoblin_patrol', 'hooge_farkers_lair'] as const;

/** Deterministic character ids — the idempotency backbone. */
const NPC_CHARACTER_IDS: Record<string, string> = {
    'mickey-dastardly': 'fort-caen-npc-mickey-dastardly',
    'female-merchant': 'fort-caen-npc-female-merchant',
    'hooge-farker': 'fort-caen-npc-hooge-farker',
};
const BESTIARY_CHARACTER_IDS: Record<string, string> = {
    'hobgoblin-fighter': 'fort-caen-enemy-hobgoblin-fighter',
    'hobgoblin-tactician': 'fort-caen-enemy-hobgoblin-tactician',
    'hooge-farker-boss': 'fort-caen-enemy-hooge-farker',
};
const NPC_CHARACTER_CLASS: Record<string, string> = {
    'mickey-dastardly': 'Guard',
    'female-merchant': 'Merchant',
    'hooge-farker': 'Bandit',
};

/**
 * The module prints no coordinates; this is deterministic rough geography
 * (north = up) around the settlement at (50,50). Town locations are
 * 'discovered'; the caravan trail and camp are 'rumored' until found.
 */
const POI_LAYOUT: Record<string, { x: number; y: number; discovery: string }> = {
    'fort-caen': { x: 50, y: 50, discovery: 'discovered' },
    'fort-caen-town-square': { x: 51, y: 50, discovery: 'discovered' },
    'bread-and-beer-tavern': { x: 49, y: 50, discovery: 'discovered' },
    'fort-caen-markets': { x: 50, y: 51, discovery: 'discovered' },
    'road-to-houkaina': { x: 50, y: 42, discovery: 'discovered' },
    'broken-caravan-forest': { x: 50, y: 20, discovery: 'rumored' },
    'forest-stream-glade-chase-trail': { x: 47, y: 18, discovery: 'rumored' },
    'hobgoblin-camp': { x: 53, y: 15, discovery: 'rumored' },
};

/** Main-quest objective types/targets, mapped from the bootstrap objective strings. */
const MAIN_QUEST_OBJECTIVE_TYPES = ['explore', 'custom', 'kill'] as const;
const MAIN_QUEST_OBJECTIVE_TARGETS = ['broken-caravan-forest', 'broken-caravan-forest', 'hooge-farker'];

// ═══════════════════════════════════════════════════════════════════════════
// BOOTSTRAP TYPES (typed view of docs/fort-caen/fort-caen-bootstrap.json)
// ═══════════════════════════════════════════════════════════════════════════

interface BootstrapSkillCheck {
    module_skill?: string;
    lyrian_skill: string;
    sub_stat: string;
    dc: number | string | null;
    purpose: string;
    effect: string;
}

interface BootstrapSettlement {
    id: string;
    name: string;
    summary: string;
    position: string;
    garrison: string[];
    trade: string;
    events: Array<{
        id: string;
        name: string;
        timing: string;
        lore: string;
        skill_check: { skill: string; lyrian_skill: string; sub_stat: string; dc: number };
    }>;
}

interface BootstrapLocation {
    id: string;
    name: string;
    kind: string;
    summary: string;
    scenes: string[];
}

interface BootstrapFaction {
    id: string;
    name: string;
    summary: string;
    key_npc: string | null;
}

interface BootstrapNpcStats {
    type: string;
    hp: number;
    ap: number;
    rp: number;
    mana: number;
    initiative: string;
    dodge: string;
    guard: string;
    focus: number;
    power: number;
    agility: number;
    toughness: number;
    light_attack: string;
    heavy_attack: string;
    heavy_crossbow?: string;
    sub_stats?: Record<string, number>;
    equipment?: string[];
    abilities?: string[];
}

interface BootstrapNpc {
    id: string;
    name: string;
    role: string;
    summary: string;
    appearance: string;
    personality: string;
    goals: string;
    weaknesses: string;
    skills_and_abilities: string[];
    voice_cues: string[];
    background: string;
    bounty?: string;
    stat_block_ref?: string;
    stat_block?: BootstrapNpcStats | null;
    stat_block_note?: string;
    llm_bindable: boolean;
    quest?: { gives: string; terms: string; urgency: string };
    scene_hooks?: { perception_dc: number; scene: string };
    stats?: BootstrapNpcStats;
    encounter?: { scene: string; roster: string[]; cannot_be_convinced_to_peace?: boolean };
}

interface BootstrapBestiaryEntry {
    id: string;
    name: string;
    type: 'Grunt' | 'Elite' | 'Boss';
    summary: string;
    stats: Record<string, unknown>;
    sub_stats: Record<string, number>;
    skills: Record<string, string>;
    equipment: string[];
    abilities: Array<{ name: string; cost: string | null; keywords: string[]; description: string }>;
    tactics: string;
    encounter?: { roster: string[]; reinforcements_per_round?: string; reinforcement_max?: number };
    lyrian_keyword_refs: string[];
}

interface BootstrapScene {
    id: string;
    order: number;
    name: string;
    location: string;
    setting: string;
    dm_notes: string[];
    beats: string[];
    skill_checks?: BootstrapSkillCheck[];
    combat?: Record<string, unknown>;
    rewards?: Record<string, unknown>;
    loot?: unknown;
    branching_outcomes?: unknown;
    skill_encounter?: {
        id: string;
        name: string;
        type: string;
        description: string;
        event: {
            name: string;
            hp: { two_players: number; per_additional_player: number; formula: string };
            hazard_counter: number;
            hazard_counter_special: string;
            turns: number;
            on_turn: string;
            on_fail: string;
            on_player_crit_fail: string;
            player_turn_rules: string;
            dc_guidance: { great_idea: number; average_idea: number; difficult_or_not_that_useful: number };
        };
        turns: Array<{ turn: number; description: string; suggested_actions: string[] }>;
        outcomes: { success: string; failure: string };
    };
    npcs: string[];
}

interface BootstrapQuest {
    id: string;
    name: string;
    giver: string | null;
    status: 'main' | 'background_thread';
    summary: string;
    objectives?: string[];
    scenes: string[];
    rewards?: {
        locate_caravan?: { clim_per_pc: number };
        recovered_goods?: string;
        resolve_threat?: { clim: number; negotiated_clim: number; negotiation_dc: number; negotiation_skill: string };
        exp_ambush?: { success: number; fallback: number; condition: string };
        exp_climax?: { hooge_eliminated: number; hooge_captured_alive: number };
        interlude_points?: number;
    };
    linked_quest?: string;
}

interface FortCaenBootstrap {
    version: string;
    generated_at: string;
    ruleset: string;
    source: string;
    settlement: BootstrapSettlement;
    locations: BootstrapLocation[];
    factions: BootstrapFaction[];
    npcs: BootstrapNpc[];
    bestiary: BootstrapBestiaryEntry[];
    scenes: BootstrapScene[];
    quests: BootstrapQuest[];
    rewards: Record<string, unknown>;
    player_brief: {
        title: string;
        party: string;
        premise: string;
        starting_location: string;
        rewards_summary: string;
        tone: string;
        handout: string;
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════════════════════════════════

export interface SeedFortCaenOptions {
    /** Override the bootstrap JSON location (default: docs/fort-caen/fort-caen-bootstrap.json). */
    bootstrapPath?: string;
    /** Party size for the Goblin Chase event HP formula and encounter budget checks. */
    partySize?: number;
    /** Emit per-phase progress to stderr (default true). */
    log?: boolean;
}

export interface SeedFortCaenSummary {
    worldId: string;
    locationIds: string[];
    factionIds: string[];
    npcIds: string[];
    questIds: string[];
    encounterIds: string[];
    skillEncounterId: string;
    sceneIds: string[];
}

/**
 * Goblin Chase Event HP — bootstrap formula, verbatim: "5 + 2 * (players - 2)".
 * Shared with tests/engine/lyrian/skill-encounter.test.ts.
 */
export function goblinChaseEventHp(players: number): number {
    return 5 + 2 * (players - 2);
}

/**
 * Seed the Fort Caen starter scenario. One unit of work (atomic): any throw
 * rolls the whole seed back. Idempotent — safe to re-run on the same DB.
 */
export async function seedFortCaen(
    dbPathOrDb?: string | Database.Database,
    options: SeedFortCaenOptions = {},
): Promise<SeedFortCaenSummary> {
    return seedFortCaenIntoDb(resolveSeedDb(dbPathOrDb), options);
}

/**
 * Seed into an ALREADY-OPEN database — the scene_manage seed_module path.
 * Shares the CLI entry's exact idempotent body. No resolveSeedDb: the
 * caller's db is already open + migrated, and getDb() resolves to it for
 * every internal handler. The atomic() below JOINS the caller's unit of
 * work when one is open (one MCP tool call), so the seed commits or rolls
 * back with the enclosing call.
 */
export async function seedFortCaenIntoDb(
    db: Database.Database,
    options: SeedFortCaenOptions = {},
): Promise<SeedFortCaenSummary> {
    const partySize = options.partySize ?? DEFAULT_PARTY_SIZE;
    const emitLog = options.log !== false;
    const log = (msg: string): void => {
        if (emitLog) process.stderr.write(`[seed-fort-caen] ${msg}\n`);
    };
    const ctx: SessionContext = { sessionId: SESSION_ID };

    const boot = loadAndValidateBootstrap(options, log);
    const ts = seedTimestamp(boot);
    log(`Seeding "${WORLD_NAME}" (party size ${partySize}) from ${boot.source}`);

    return atomic(async () => {
        const worldId = seedWorld(db, ts, log);
        const locationIds = seedLocations(db, boot, worldId, ts, log);
        const npcIdToCharId = seedNpcs(db, boot, ts, log);
        await seedAgentsAndSecrets(db, boot, npcIdToCharId, log);
        seedBestiary(db, boot, ts, log);
        const factionIds = await seedNarrativeNotes(db, boot, npcIdToCharId, worldId, log);
        const encounterIds = await seedEncounters(db, partySize, ctx, log);
        const skillEncounterId = await seedSkillEncounter(db, boot, worldId, partySize, ctx, log);
        const questIds = seedQuests(db, boot, worldId, npcIdToCharId, ts, log);
        const sceneIds = seedScenes(db, boot, worldId, npcIdToCharId, ts, log);

        const summary: SeedFortCaenSummary = {
            worldId,
            locationIds,
            factionIds,
            npcIds: boot.npcs.map(npc => npcIdToCharId.get(npc.id)!),
            questIds,
            encounterIds,
            skillEncounterId,
            sceneIds,
        };
        log(`Done: ${JSON.stringify(summary)}`);
        return summary;
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// DB RESOLUTION + BOOTSTRAP LOADING
// ═══════════════════════════════════════════════════════════════════════════

function resolveSeedDb(target?: string | Database.Database): Database.Database {
    if (target && typeof target !== 'string') {
        // Raw instance: migrate (idempotent) + install so every handler and
        // repo resolves to it through getDb().
        migrate(target);
        setDb(target);
        return target;
    }
    if (typeof target === 'string') {
        // getDb(path) is the test-only escape hatch; single-user mode covers
        // the CLI (RPG_MCP_DB_PATH / --db-path / appdata default).
        return process.env.NODE_ENV === 'test' ? getDb(target) : useSingleUserDatabase(target);
    }
    try {
        return getDb();
    } catch {
        return useSingleUserDatabase();
    }
}

function resolveBootstrapPath(explicit?: string): string {
    if (explicit) return explicit;
    const here = dirname(fileURLToPath(import.meta.url));
    // tsx: <repo>/scripts → ../docs. Compiled: <repo>/dist/scripts → ../../docs.
    for (const up of ['..', '../..']) {
        const candidate = join(here, up, 'docs', 'fort-caen', 'fort-caen-bootstrap.json');
        if (existsSync(candidate)) return candidate;
    }
    throw new Error(`Fort Caen bootstrap not found near ${here} (expected docs/fort-caen/fort-caen-bootstrap.json)`);
}

function seedTimestamp(boot: FortCaenBootstrap): string {
    return new Date(`${boot.generated_at}T00:00:00.000Z`).toISOString();
}

function loadAndValidateBootstrap(
    options: SeedFortCaenOptions,
    log: (msg: string) => void,
): FortCaenBootstrap {
    const path = resolveBootstrapPath(options.bootstrapPath);
    const boot = JSON.parse(readFileSync(path, 'utf-8')) as FortCaenBootstrap;
    log(`Bootstrap: ${path} (v${boot.version}, generated ${boot.generated_at})`);

    if (boot.ruleset !== EXPECTED_RULESET) {
        throw new Error(`Bootstrap ruleset "${boot.ruleset}" — expected "${EXPECTED_RULESET}"`);
    }
    const provenance = getLyrianCatalog().provenance;
    if (provenance.rulesVersion !== '0.13.3') {
        throw new Error(
            `Lyrian catalog rulesVersion "${provenance.rulesVersion}" — expected 0.13.3 (run npm run lyrian:sync-runtime)`,
        );
    }

    const counts: Array<[string, number, number]> = [
        ['locations', boot.locations.length, 7],
        ['factions', boot.factions.length, 4],
        ['npcs', boot.npcs.length, 3],
        ['bestiary', boot.bestiary.length, 3],
        ['scenes', boot.scenes.length, 6],
        ['quests', boot.quests.length, 2],
    ];
    for (const [name, actual, expected] of counts) {
        if (actual !== expected) {
            throw new Error(`Bootstrap ${name}: ${actual} entries — expected ${expected}`);
        }
    }

    // P2: every scene carries an authored Turn-0 hook, and every loot/rewards
    // cache carries a sealed-entry label + teaser (buildSceneEngineState
    // reads SCENE_DISCLOSURE without fallbacks).
    for (const scene of boot.scenes) {
        const disc = SCENE_DISCLOSURE[scene.id];
        if (!disc?.hook) {
            throw new Error(`Scene "${scene.id}" has no authored disclosure hook`);
        }
        if (scene.loot && !disc.sealed?.loot) {
            throw new Error(`Scene "${scene.id}" has loot but no sealed loot metadata`);
        }
        if (scene.rewards && !disc.sealed?.rewards) {
            throw new Error(`Scene "${scene.id}" has rewards but no sealed rewards metadata`);
        }
    }

    // SPEC step 5: every bestiary entry mirrors a LYRIAN_ENEMY_PRESETS entry.
    for (const entry of boot.bestiary) {
        const preset = getLyrianEnemyPreset(entry.id);
        if (!preset || preset.sourceId !== entry.id) {
            throw new Error(`No LYRIAN_ENEMY_PRESETS entry mirrors bestiary "${entry.id}"`);
        }
    }
    const ambush = getLyrianEncounterPreset('goblin_ambush');
    if (!ambush || ambush.sourceSceneId !== 'scene-3-ambush-in-the-woods') {
        throw new Error('goblin_ambush preset missing or not bound to scene-3');
    }
    const lair = getLyrianEncounterPreset('hooge_farkers_lair');
    if (!lair || lair.sourceSceneId !== 'scene-5-climax-meeting-hooge') {
        throw new Error('hooge_farkers_lair preset missing or not bound to scene-5');
    }
    if (!getLyrianEncounterPreset('hobgoblin_patrol')) {
        throw new Error('hobgoblin_patrol preset missing');
    }

    // SPEC step 5: keyword cross-refs resolve against the v0.13.3 catalog;
    // module-only keyword strings are kept verbatim with the mapping noted.
    for (const entry of boot.bestiary) {
        for (const ref of entry.lyrian_keyword_refs ?? []) {
            const keyword = findLyrianKeyword(ref);
            const ability = keyword ? undefined : findLyrianAbility(ref);
            log(keyword
                ? `  keyword "${ref}" → "${keyword.name}"`
                : ability
                    ? `  keyword "${ref}" → ability "${ability.name}" (module-only string, kept verbatim)`
                    : `  keyword "${ref}" unresolved (kept verbatim)`);
        }
    }

    return boot;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — world, locations, NPCs, agents, bestiary
// ═══════════════════════════════════════════════════════════════════════════

function seedWorld(db: Database.Database, ts: string, log: (msg: string) => void): string {
    const worldRepo = new WorldRepository(db);
    if (worldRepo.findById(FORT_CAEN_WORLD_ID)) {
        log(`world ${FORT_CAEN_WORLD_ID}: skipped`);
        return FORT_CAEN_WORLD_ID;
    }
    worldRepo.create({
        id: FORT_CAEN_WORLD_ID,
        name: WORLD_NAME,
        seed: 'fort-caen',
        width: WORLD_WIDTH,
        height: WORLD_HEIGHT,
        createdAt: ts,
        updatedAt: ts,
    });
    log(`world ${FORT_CAEN_WORLD_ID}: created (${WORLD_NAME} ${WORLD_WIDTH}x${WORLD_HEIGHT})`);
    return FORT_CAEN_WORLD_ID;
}

function seedLocations(
    db: Database.Database,
    boot: FortCaenBootstrap,
    worldId: string,
    ts: string,
    log: (msg: string) => void,
): string[] {
    const poiRepo = new PoiRepository(db);
    const locationIds: string[] = [];
    const upsert = (id: string, name: string, type: string): void => {
        const layout = POI_LAYOUT[id] ?? { x: 50, y: 50, discovery: 'discovered' };
        if (poiRepo.getById(id)) {
            log(`poi ${id}: skipped`);
        } else {
            poiRepo.create({
                id,
                worldId,
                name,
                type,
                x: layout.x,
                y: layout.y,
                discoveryState: layout.discovery,
                createdAt: ts,
                updatedAt: ts,
            });
            log(`poi ${id}: created (${name}, ${type})`);
        }
    };
    upsert(boot.settlement.id, boot.settlement.name, 'settlement');
    for (const loc of boot.locations) {
        upsert(loc.id, loc.name, loc.kind);
        locationIds.push(loc.id);
    }
    return locationIds;
}

function printedBlockText(stats: BootstrapNpcStats): string {
    return `Printed block: HP ${stats.hp}, AP ${stats.ap}, RP ${stats.rp}, Mana ${stats.mana}, ` +
        `Init ${stats.initiative}, Dodge ${stats.dodge}, Guard ${stats.guard}. ` +
        `Light attack: ${stats.light_attack}. Heavy attack: ${stats.heavy_attack}.` +
        `${stats.heavy_crossbow ? ` Heavy crossbow: ${stats.heavy_crossbow}.` : ''} ` +
        `Equipment: ${(stats.equipment ?? []).join(', ')}. Abilities: ${(stats.abilities ?? []).join(', ')}.`;
}

function buildNpcBehavior(npc: BootstrapNpc): string {
    const parts = [`${npc.role}. ${npc.summary}`];
    if (npc.appearance) parts.push(`Appearance: ${npc.appearance}`);
    if (npc.quest) parts.push(`Quest (${npc.quest.gives}): ${npc.quest.terms}`);
    if (npc.scene_hooks) parts.push(`Scene hook: Perception DC ${npc.scene_hooks.perception_dc} (${npc.scene_hooks.scene}).`);
    const stats = npc.stats ?? npc.stat_block ?? null;
    if (stats) {
        parts.push(printedBlockText(stats));
        if (npc.encounter?.cannot_be_convinced_to_peace) parts.push('Cannot be convinced towards peace.');
    }
    return parts.join('\n');
}

function buildNpcCharacter(npc: BootstrapNpc, charId: string, boot: FortCaenBootstrap, ts: string): Record<string, unknown> {
    const stats = npc.stats ?? npc.stat_block ?? null;
    const factionId = boot.factions.find(f => f.key_npc === npc.id)?.id;
    const character: Record<string, unknown> = {
        id: charId,
        name: npc.name,
        race: 'Human',
        primaryRace: 'human',
        characterClass: NPC_CHARACTER_CLASS[npc.id] ?? 'Adventurer',
        characterType: 'npc',
        factionId,
        behavior: buildNpcBehavior(npc),
        background: npc.background,
        // Profile-only NPCs (Mickey, the Female Merchant): the module prints
        // no stat block. 20 = the engine HP floor (20 + 0×Toughness) until a
        // GM fills a real block in.
        hp: 20,
        maxHp: 20,
        createdAt: ts,
        updatedAt: ts,
    };
    if (stats) {
        // Hooge Farker: the exact printed block (see header note).
        character.hp = stats.hp;
        character.maxHp = stats.hp;
        character.mana = stats.mana;
        character.maxMana = stats.mana;
        character.mainStats = {
            power: stats.power,
            focus: stats.focus,
            agility: stats.agility,
            toughness: stats.toughness,
        };
        const sub = stats.sub_stats ?? {};
        character.subStats = {
            fitness: sub.fitness ?? 0,
            cunning: sub.cunning ?? 0,
            reason: sub.reason ?? 0,
            awareness: sub.awareness ?? 0,
            presence: sub.presence ?? 0,
        };
        character.unitTier = stats.type === 'Boss' ? 'boss' : stats.type === 'Elite' ? 'heroic' : 'grunt';
    }
    return character;
}

function seedNpcs(
    db: Database.Database,
    boot: FortCaenBootstrap,
    ts: string,
    log: (msg: string) => void,
): Map<string, string> {
    const charRepo = new CharacterRepository(db);
    const npcIdToCharId = new Map<string, string>();
    for (const npc of boot.npcs) {
        const charId = NPC_CHARACTER_IDS[npc.id] ?? `fort-caen-npc-${npc.id}`;
        let existing = charRepo.findById(charId);
        if (!existing) {
            // Bastion lesson: look up by exact name + type before creating —
            // no 38 duplicate NPCs.
            existing = charRepo.findAll().find(c => c.name === npc.name && c.characterType === 'npc') ?? null;
        }
        if (existing) {
            npcIdToCharId.set(npc.id, existing.id);
            log(`npc ${npc.name}: skipped (${existing.id})`);
            continue;
        }
        charRepo.create(buildNpcCharacter(npc, charId, boot, ts) as any);
        npcIdToCharId.set(npc.id, charId);
        log(`npc ${npc.name}: created (${charId})`);
    }
    return npcIdToCharId;
}

function buildNpcSecrets(npc: BootstrapNpc, boot: FortCaenBootstrap): Array<{ content: string; importance: AgentSecretImportance }> {
    const secrets: Array<{ content: string; importance: AgentSecretImportance }> = [
        { content: `Role: ${npc.role}. ${npc.summary}`, importance: 'high' },
        { content: `Personality: ${npc.personality}`, importance: 'high' },
        { content: `Goals: ${npc.goals}`, importance: 'high' },
        { content: `Weaknesses: ${npc.weaknesses}`, importance: 'medium' },
        { content: `Voice cues: ${npc.voice_cues.join('; ')}`, importance: 'medium' },
    ];
    if (npc.id === 'mickey-dastardly' && npc.quest) {
        secrets.push({
            content: `Quest (${npc.quest.gives}): ${npc.quest.terms} Urgency: ${npc.quest.urgency}`,
            importance: 'high',
        });
    }
    if (npc.id === 'hooge-farker') {
        // SPEC step 4: Hooge's prompt must encode the peace refusal, the
        // Die for me / Stab & Run / Isolated Strike tactics, and the Chimerae
        // grievance monologue.
        const scene5 = boot.scenes.find(s => s.id === 'scene-5-climax-meeting-hooge');
        const tactics = scene5?.dm_notes.find(n => n.includes('Die for me'))
            ?? npc.skills_and_abilities.join('; ');
        const monologue = scene5?.beats.find(b => b.includes("man's gotta")) ?? '';
        secrets.push({
            content: `Tactics: ${tactics} Cannot be convinced towards peace. Chimerae grievance monologue: ${monologue}`,
            importance: 'critical',
        });
        const stats = npc.stats ?? npc.stat_block;
        if (stats) secrets.push({ content: printedBlockText(stats), importance: 'high' });
    }
    return secrets;
}

async function seedAgentsAndSecrets(
    db: Database.Database,
    boot: FortCaenBootstrap,
    npcIdToCharId: Map<string, string>,
    log: (msg: string) => void,
): Promise<void> {
    const charRepo = new CharacterRepository(db);
    const agentRepo = new AgentRepository(db);
    for (const npcId of ['mickey-dastardly', 'hooge-farker']) {
        const npc = boot.npcs.find(n => n.id === npcId);
        if (!npc || !npc.llm_bindable) continue;
        const charId = npcIdToCharId.get(npcId);
        if (!charId) throw new Error(`Missing character binding for npc "${npcId}"`);

        let agent = agentRepo.findByCharacterId(charId);
        if (!agent) {
            const sheet = charRepo.findById(charId);
            // P12.2: the agent model comes from the Reason competency ladder
            // (Hooge reason 3 → gpt-4; profile-only Mickey → reasonless tier).
            const model = resolveCharacterCompetency({ subStats: sheet?.subStats, spiritCore: 0 }).model;
            const res = await handleAgentCreate({
                action: 'create',
                characterId: charId,
                provider: AGENT_PROVIDER,
                model,
                // Hooge drives the scene-5 climax; Mickey is a social quest giver.
                autoOnTurn: npcId === 'hooge-farker',
            }) as { error?: boolean; message?: string };
            if (res.error) throw new Error(`Agent create failed for ${npc.name}: ${res.message}`);
            agent = agentRepo.findByCharacterId(charId);
            if (!agent) throw new Error(`Agent binding missing for ${npc.name}`);
            log(`agent ${npc.name}: created (${agent.id}, ${model})`);
        } else {
            log(`agent ${npc.name}: skipped (${agent.id})`);
        }

        const existingSecrets = new Set(agentRepo.listSecrets(agent.id).map(s => s.content));
        for (const secret of buildNpcSecrets(npc, boot)) {
            if (existingSecrets.has(secret.content)) continue;
            const res = await handleAgentAddSecret({
                action: 'add_secret',
                agentId: agent.id,
                content: secret.content,
                importance: secret.importance,
            }) as { error?: boolean; message?: string };
            if (res.error) throw new Error(`Secret add failed for ${npc.name}: ${res.message}`);
            log(`secret for ${npc.name}: added (${secret.importance})`);
        }
    }
}

function buildBestiaryBehavior(preset: LyrianEnemyPreset, entry: BootstrapBestiaryEntry): string {
    const printed = preset.printed ?? {
        hp: Number(entry.stats.hp),
        ap: Number(entry.stats.ap),
        rp: Number(entry.stats.rp),
        mana: Number(entry.stats.mana),
        initiative: String(entry.stats.initiative),
        dodge: String(entry.stats.dodge),
        guard: String(entry.stats.guard),
        lightAttack: String(entry.stats.light_attack),
        heavyAttack: String(entry.stats.heavy_attack),
        heavyCrossbow: entry.stats.heavy_crossbow ? String(entry.stats.heavy_crossbow) : undefined,
    };
    const refs = (entry.lyrian_keyword_refs ?? []).map(ref => {
        const keyword = findLyrianKeyword(ref);
        const ability = keyword ? undefined : findLyrianAbility(ref);
        return ability
            ? `${ref} → ability "${ability.name}" (module-only keyword)`
            : keyword
                ? `${ref} → "${keyword.name}"`
                : `${ref} (unresolved; kept verbatim)`;
    }).join(', ');
    const lines = [
        `Tactics: ${preset.tactics}`,
        `Printed block (module verbatim): HP ${printed.hp}, AP ${printed.ap}, RP ${printed.rp}, Mana ${printed.mana}, ` +
            `Init ${printed.initiative}, Dodge ${printed.dodge}, Guard ${printed.guard}. ` +
            `Light attack: ${printed.lightAttack}. Heavy attack: ${printed.heavyAttack}.` +
            `${printed.heavyCrossbow ? ` Heavy crossbow: ${printed.heavyCrossbow}.` : ''}`,
        `Equipment: ${preset.equipment.join(', ')}`,
        `Abilities: ${preset.abilities.map(a => `${a.name}${a.cost ? ` (${a.cost})` : ''} — ${a.description}`).join(' | ')}`,
    ];
    if (refs) lines.push(`Keyword refs (v0.13.3): ${refs}`);
    return lines.join('\n');
}

function seedBestiary(
    db: Database.Database,
    boot: FortCaenBootstrap,
    ts: string,
    log: (msg: string) => void,
): void {
    const charRepo = new CharacterRepository(db);
    for (const entry of boot.bestiary) {
        const charId = BESTIARY_CHARACTER_IDS[entry.id];
        if (!charId) throw new Error(`No character id mapping for bestiary "${entry.id}"`);
        if (charRepo.findById(charId)) {
            log(`bestiary ${entry.name}: skipped`);
            continue;
        }
        const preset = getLyrianEnemyPreset(entry.id);
        if (!preset) throw new Error(`No LYRIAN_ENEMY_PRESETS entry mirrors bestiary "${entry.id}"`);
        const generated = generateLyrianEnemy(preset.id, { partySpiritCore: MODULE_PARTY_SPIRIT_CORE });
        if (!generated) throw new Error(`generateLyrianEnemy failed for "${preset.id}"`);
        const base = buildLyrianEnemyCharacter({
            id: charId,
            name: entry.name,
            generated,
            characterType: 'enemy',
            createdAt: ts,
            updatedAt: ts,
        });
        // The hooge_farker preset's category is 'hobgoblin' (crew affiliation);
        // the module prints Hooge as a human bandit.
        const race = entry.id === 'hooge-farker-boss' ? 'Human' : base.race;
        charRepo.create({ ...base, race, behavior: buildBestiaryBehavior(preset, entry) } as any);
        log(`bestiary ${entry.name}: created (${charId}, ${preset.unitTier})`);
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — narrative notes, encounters, skill encounter
// ═══════════════════════════════════════════════════════════════════════════

interface NoteSpec {
    type: 'canonical_moment';
    content: string;
    metadata: Record<string, unknown>;
    visibility: 'dm_only' | 'player_visible';
    tags: string[];
    entityId?: string;
    entityType?: 'character' | 'npc' | 'location' | 'item';
}

function findNoteIdByTag(db: Database.Database, worldId: string, tag: string): string | null {
    const row = db.prepare(
        'SELECT id FROM narrative_notes WHERE world_id = ? AND tags LIKE ? ORDER BY created_at LIMIT 1',
    ).get(worldId, `%${tag}%`) as { id: string } | undefined;
    return row?.id ?? null;
}

function buildSettlementNote(boot: FortCaenBootstrap): NoteSpec {
    const s = boot.settlement;
    return {
        type: 'canonical_moment',
        content: [
            `${s.name} — ${s.summary}`,
            `Position: ${s.position}`,
            `Garrison: ${s.garrison.join(', ')}`,
            `Trade: ${s.trade}`,
            ...s.events.map(e =>
                `\nEvent — ${e.name} (${e.timing})\nLore: ${e.lore}\n` +
                `Skill check: ${e.skill_check.lyrian_skill} (${e.skill_check.sub_stat}) DC ${e.skill_check.dc}`,
            ),
        ].join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['fort-caen', 'settlement', 'fort-caen:settlement'],
        entityId: s.id,
        entityType: 'location',
    };
}

function buildFactionNote(faction: BootstrapFaction, npcIdToCharId: Map<string, string>): NoteSpec {
    return {
        type: 'canonical_moment',
        content: `${faction.name} — ${faction.summary}` +
            (faction.key_npc ? `\nKey NPC: ${faction.key_npc}` : ''),
        metadata: {},
        visibility: 'dm_only',
        tags: ['fort-caen', 'faction', `fort-caen:faction:${faction.id}`],
        entityId: faction.key_npc ? npcIdToCharId.get(faction.key_npc) : undefined,
        entityType: faction.key_npc ? 'npc' : undefined,
    };
}

function buildPlayerBriefNote(boot: FortCaenBootstrap): NoteSpec {
    const brief = boot.player_brief;
    return {
        type: 'canonical_moment',
        content: [
            brief.title,
            brief.handout,
            `Party: ${brief.party}`,
            `Starting location: ${brief.starting_location}`,
        ].join('\n\n'),
        metadata: {},
        // Only the day-one handout is player-visible; premise/rewards/tone live in dm-brief.
        visibility: 'player_visible',
        tags: ['fort-caen', 'player-brief', 'fort-caen:player-brief'],
    };
}

function buildDmBriefNote(boot: FortCaenBootstrap): NoteSpec {
    const brief = boot.player_brief;
    return {
        type: 'canonical_moment',
        content: [
            `${brief.title} (DM Reference)`,
            `Premise: ${brief.premise}`,
            `Rewards: ${brief.rewards_summary}`,
            `Tone: ${brief.tone}`,
        ].join('\n\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['fort-caen', 'dm-brief', 'fort-caen:dm-brief'],
    };
}

async function seedNarrativeNotes(
    db: Database.Database,
    boot: FortCaenBootstrap,
    npcIdToCharId: Map<string, string>,
    worldId: string,
    log: (msg: string) => void,
): Promise<string[]> {
    const mainQuest = boot.quests.find(q => q.status === 'main');
    const noteSpecs: Array<{ tag: string; spec: NoteSpec }> = [
        { tag: 'fort-caen:settlement', spec: buildSettlementNote(boot) },
        ...boot.factions.map(faction => ({
            tag: `fort-caen:faction:${faction.id}`,
            spec: buildFactionNote(faction, npcIdToCharId),
        })),
        { tag: 'fort-caen:player-brief', spec: buildPlayerBriefNote(boot) },
        { tag: 'fort-caen:dm-brief', spec: buildDmBriefNote(boot) },
        ...(mainQuest ? [{
            tag: 'fort-caen:quest-dm-notes',
            spec: buildMainQuestDmNote(mainQuest, mainQuest.giver ? boot.npcs.find(n => n.id === mainQuest.giver)?.name : undefined),
        }] : []),
    ];

    const noteIdByTag = new Map<string, string>();
    for (const { tag } of noteSpecs) {
        const existingId = findNoteIdByTag(db, worldId, tag);
        if (existingId) {
            noteIdByTag.set(tag, existingId);
            log(`note ${tag}: skipped`);
        }
    }
    const missing = noteSpecs.filter(({ tag }) => !noteIdByTag.has(tag));
    if (missing.length > 0) {
        await handleNarrativeManage({ action: 'batch_add', worldId, notes: missing.map(({ spec }) => spec) }, { sessionId: SESSION_ID });
        for (const { tag } of missing) {
            const id = findNoteIdByTag(db, worldId, tag);
            if (!id) throw new Error(`batch_add did not create note "${tag}"`);
            noteIdByTag.set(tag, id);
            log(`note ${tag}: created (${id})`);
        }
    }

    return boot.factions.map(faction => {
        const id = noteIdByTag.get(`fort-caen:faction:${faction.id}`);
        if (!id) throw new Error(`Missing faction note for "${faction.id}"`);
        return id;
    });
}

function findEncounterIdByPrefix(db: Database.Database, prefix: string): string | null {
    const row = db.prepare(
        'SELECT id FROM encounters WHERE id LIKE ? ORDER BY created_at DESC, id DESC LIMIT 1',
    ).get(`${prefix}%`) as { id: string } | undefined;
    return row?.id ?? null;
}

async function seedEncounters(
    db: Database.Database,
    partySize: number,
    ctx: SessionContext,
    log: (msg: string) => void,
): Promise<string[]> {
    const encounterIds: string[] = [];
    for (const presetId of ENCOUNTER_PRESET_IDS) {
        const preset = getLyrianEncounterPreset(presetId);
        if (!preset) throw new Error(`Missing LYRIAN_ENCOUNTER_PRESETS entry: ${presetId}`);
        // The spawn handler builds ids as `encounter-${seed}-${Date.now()}`;
        // the fixed seed makes the prefix stable for idempotency scans.
        const prefix = `encounter-fort-caen-${presetId}-`;
        let encounterId = findEncounterIdByPrefix(db, prefix);
        if (encounterId) {
            log(`encounter ${presetId}: skipped (${encounterId})`);
        } else {
            await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: presetId,
                seed: `fort-caen-${presetId}`,
                partySize,
                partySpiritCore: preset.partySpiritCore,
                difficulty: preset.difficulty,
            }, ctx);
            encounterId = findEncounterIdByPrefix(db, prefix);
            if (!encounterId) {
                throw new Error(`spawn_lyrian_encounter produced no encounter row for "${presetId}"`);
            }
            // Keep pre-seeded encounter templates paused until the GM starts them
            // at the table, so they do not block rest_manage or pollute get_context.
            new EncounterRepository(db).pause(encounterId);
            getCombatManager().delete(`${ctx.sessionId}:${encounterId}`);
            log(`encounter ${presetId}: created (${encounterId}, paused)`);
        }
        encounterIds.push(encounterId);
    }
    return encounterIds;
}

function partySlots(partySize: number): Array<{ id: string; name: string; unitTier: LyrianUnitTier; initiativeBonus: number }> {
    // Seeded with party-size placeholder slots — the GM runs the chase with
    // the real party; the persisted state is editable via skill_manage. The
    // Event HP scales with options.partySize.
    return Array.from({ length: partySize }, (_, i) => ({
        id: `goblin-chase-pc-${i + 1}`,
        name: `Player Character ${i + 1}`,
        unitTier: 'pc' as LyrianUnitTier,
        initiativeBonus: 0,
    }));
}

function goblinChaseEvent(
    se: NonNullable<BootstrapScene['skill_encounter']>,
    partySize: number,
): {
    id: string;
    name: string;
    hp: number;
    hazardCounter: number;
    dc: number;
    description: string;
    onTurn: string;
    onFail: string;
    onCritFail: string;
    onCritFailHazardReduction: number;
} {
    return {
        id: GOBLIN_CHASE_EVENT_ID,
        name: se.event.name,
        hp: goblinChaseEventHp(partySize),
        hazardCounter: se.event.hazard_counter,
        // dc_guidance: great 10 / average 15 / difficult 20 — the GM sets the
        // real DC per idea quality; average_idea is the seeded default.
        dc: se.event.dc_guidance.average_idea,
        description: `${se.description} ${se.event.hazard_counter_special} ` +
            `DC guidance: great idea ${se.event.dc_guidance.great_idea} / average ${se.event.dc_guidance.average_idea} / ` +
            `difficult or not that useful ${se.event.dc_guidance.difficult_or_not_that_useful}.`,
        onTurn: se.event.on_turn,
        onFail: se.event.on_fail,
        onCritFail: se.event.on_player_crit_fail,
        // Mechanical form of "On Player Crit Fail: Reduce Hazard Counter by 1."
        onCritFailHazardReduction: 1,
    };
}

function buildGoblinChaseDescription(se: NonNullable<BootstrapScene['skill_encounter']>, partySize: number): string {
    const turns = se.turns
        .map(t => `Turn ${t.turn}: ${t.description} Suggested actions: ${t.suggested_actions.join('; ')}`)
        .join('\n');
    return [
        se.description,
        `Event HP: ${goblinChaseEventHp(partySize)} (formula "${se.event.hp.formula}" at ${partySize} players). ` +
            `Hazard Counter ${se.event.hazard_counter}; ${se.event.hazard_counter_special} ` +
            `The chase runs ${se.event.turns} turns.`,
        `Player turn rules: ${se.event.player_turn_rules}`,
        `DC guidance: great idea ${se.event.dc_guidance.great_idea} / average ${se.event.dc_guidance.average_idea} / ` +
            `difficult or not that useful ${se.event.dc_guidance.difficult_or_not_that_useful} ` +
            `(GM sets per idea quality; ${se.event.dc_guidance.average_idea} seeded).`,
        `Turns:\n${turns}`,
        `Success: ${se.outcomes.success}`,
        `Failure: ${se.outcomes.failure}`,
    ].join('\n\n');
}

async function seedSkillEncounter(
    db: Database.Database,
    boot: FortCaenBootstrap,
    worldId: string,
    partySize: number,
    ctx: SessionContext,
    log: (msg: string) => void,
): Promise<string> {
    const skillRepo = new SkillEncounterRepository(db);
    if (skillRepo.getSkillEncounter(SKILL_ENCOUNTER_ID)) {
        log(`skill encounter ${SKILL_ENCOUNTER_ID}: skipped`);
        return SKILL_ENCOUNTER_ID;
    }
    const scene = boot.scenes.find(s => s.skill_encounter);
    const se = scene?.skill_encounter;
    if (!scene || !se) throw new Error('Bootstrap scenes carry no skill_encounter block');
    await handleSkillManage({
        action: 'encounter_create',
        encounterId: SKILL_ENCOUNTER_ID,
        name: se.name,
        worldId,
        description: `${buildGoblinChaseDescription(se, partySize)}\n\n` +
            // Turn-0 guard: the DM must not run the encounter before its scene.
            `Scene-specific template: do not start until its scene is reached ` +
            `(Scene ${scene.order}: ${scene.name}).`,
        participants: partySlots(partySize),
        events: [goblinChaseEvent(se, partySize)],
        seed: 'fort-caen-goblin-chase',
    }, ctx);
    if (!skillRepo.getSkillEncounter(SKILL_ENCOUNTER_ID)) {
        throw new Error(`skill_manage encounter_create produced no record "${SKILL_ENCOUNTER_ID}"`);
    }
    // Turn-0 guard: keep the template paused until the GM reaches its scene
    // (mirrors the combat-encounter pause); the first engine write
    // re-derives status from the Events.
    skillRepo.pauseSkillEncounter(SKILL_ENCOUNTER_ID);
    log(`skill encounter ${SKILL_ENCOUNTER_ID}: created (paused; HP ${goblinChaseEventHp(partySize)}, hazard ${se.event.hazard_counter})`);
    return SKILL_ENCOUNTER_ID;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — quests, scenes
// ═══════════════════════════════════════════════════════════════════════════

const MAIN_QUEST_PLAYER_OBJECTIVES = [
    'Locate the missing caravan north of Fort Caen.',
    'Determine what happened to the caravan and its guards.',
    'Neutralize whatever threat is behind the disappearances.',
] as const;

function buildMainQuestDescription(quest: BootstrapQuest, giverName: string | undefined): string {
    return [
        quest.summary,
        '',
        `Terms: Speak with ${giverName ?? quest.giver} at the Bread and Beer Tavern for payment terms and details.`,
    ].join('\n');
}

function buildMainQuestDmNote(quest: BootstrapQuest, giverName: string | undefined): NoteSpec {
    const r = quest.rewards ?? {};
    const lines = [
        `${quest.name} — DM Reward & Scene Notes`,
        `Scene order: ${quest.scenes.join(' → ')}.`,
        'Reward table (module, as printed; 300 gold → 300 Clim per ADR-006 Decision #2):',
    ];
    if (r.locate_caravan) {
        lines.push(`- Locate the caravan: ${r.locate_caravan.clim_per_pc} Clim per PC` +
            `${r.recovered_goods ? `, plus ${r.recovered_goods.charAt(0).toLowerCase()}${r.recovered_goods.slice(1)}` : ''}.`);
    }
    if (r.resolve_threat) {
        lines.push(`- Resolve the threat: ${r.resolve_threat.clim} Clim (raisable to ${r.resolve_threat.negotiated_clim} ` +
            `via ${r.resolve_threat.negotiation_skill} DC ${r.resolve_threat.negotiation_dc}).`);
    }
    if (r.exp_ambush) {
        lines.push(`- Ambush EXP: ${r.exp_ambush.success} at SC 1000, otherwise ${r.exp_ambush.fallback} (${r.exp_ambush.condition}).`);
    }
    if (r.exp_climax) {
        lines.push(`- Climax EXP: ${r.exp_climax.hooge_eliminated} for eliminating Hooge Farker; ` +
            `${r.exp_climax.hooge_captured_alive} total if captured alive.`);
    }
    if (r.interlude_points !== undefined) {
        lines.push(`- ${r.interlude_points} Interlude Point for the party.`);
    }
    lines.push(`Giver: ${giverName ?? quest.giver}.`);
    return {
        type: 'canonical_moment',
        content: lines.join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['fort-caen', 'quest-dm-notes', 'fort-caen:quest-dm-notes'],
    };
}

function buildBountyDescription(quest: BootstrapQuest): string {
    return [
        quest.summary,
        '',
        `Background thread — linked quest: ${quest.linked_quest} (resolving it pays this bounty ` +
            'by bringing Hooge to literal or metaphorical justice).',
        `Scenes: ${quest.scenes.join(' → ')}.`,
    ].join('\n');
}

function seedQuests(
    db: Database.Database,
    boot: FortCaenBootstrap,
    worldId: string,
    npcIdToCharId: Map<string, string>,
    ts: string,
    log: (msg: string) => void,
): string[] {
    const questRepo = new QuestRepository(db);
    const questIds: string[] = [];
    for (const quest of boot.quests) {
        questIds.push(quest.id);
        if (questRepo.findById(quest.id)) {
            log(`quest ${quest.name}: skipped`);
            continue;
        }
        const isMain = quest.status === 'main';
        const giverName = quest.giver ? boot.npcs.find(n => n.id === quest.giver)?.name : undefined;
        const r = quest.rewards ?? {};
        // Headline mapping — the module table is conditional and QuestSchema
        // rewards are flat: experience = climax "eliminate Hooge" base,
        // clim = locate + resolve bases, interludePoints = module grant. The
        // full conditional table (negotiated 1400, captured-alive +25, ambush
        // SC rule, recovered goods, camp spoils) rides in the description.
        const record: Quest = {
            id: quest.id,
            worldId,
            name: quest.name,
            description: isMain
                ? buildMainQuestDescription(quest, giverName)
                : buildBountyDescription(quest),
            // Bootstrap statuses 'main'/'background_thread' are roles; the
            // engine status enum is lifecycle. Both seed 'available'
            // (pre-campaign); the GM assigns via quest_manage at the table.
            status: 'available',
            objectives: quest.objectives?.length
                ? quest.objectives.map((description, i) => ({
                    id: `${quest.id}-obj-${i + 1}`,
                    description: isMain ? (MAIN_QUEST_PLAYER_OBJECTIVES[i] ?? description) : description,
                    type: MAIN_QUEST_OBJECTIVE_TYPES[i] ?? 'custom',
                    target: MAIN_QUEST_OBJECTIVE_TARGETS[i] ?? '',
                    required: 1,
                    current: 0,
                    completed: false,
                }))
                : quest.id === 'quest-hooge-bounty'
                    ? [{
                        id: 'quest-hooge-bounty-obj-1',
                        description: 'Bring Hooge Farker ("The Elusive Bandit") to justice — eliminate or capture him alive.',
                        type: 'custom' as const,
                        target: 'hooge-farker',
                        required: 1,
                        current: 0,
                        completed: false,
                    }]
                    : [],
            rewards: {
                experience: r.exp_climax?.hooge_eliminated ?? 0,
                clim: (r.locate_caravan?.clim_per_pc ?? 0) + (r.resolve_threat?.clim ?? 0),
                items: [],
                interludePoints: r.interlude_points ?? 0,
            },
            prerequisites: quest.linked_quest ? [quest.linked_quest] : [],
            giver: quest.giver ? npcIdToCharId.get(quest.giver) : undefined,
            createdAt: ts,
            updatedAt: ts,
        };
        questRepo.create(record);
        log(`quest ${quest.name}: created (${quest.id})`);
    }
    return questIds;
}

/**
 * Player-safe scene opening prose ONLY — beats and dm_notes ride in
 * engineState (sealed conventional keys) so Turn-0 narration and agent
 * slices never leak hidden checks, loot, twists, or future beats.
 */
function buildSceneNarration(scene: BootstrapScene): string {
    const disc = SCENE_DISCLOSURE[scene.id];
    return disc?.openingNarration ?? scene.setting;
}

/** Scene participants visible on entry — hides Perception-gated lurkers on Turn 0. */
function visibleSceneNpcs(scene: BootstrapScene): string[] {
    if (scene.id === 'scene-1-bread-and-beer-briefing') {
        return scene.npcs.filter(id => id !== 'female-merchant');
    }
    return scene.npcs;
}

interface SealedMeta {
    id: string;
    label: string;
    teaser: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// TURN-0 PROGRESSIVE DISCLOSURE (P2)
//
// Authored per-scene disclosure: a spoiler-free hook + roadmapTitle
// (no rosters, twists, stats, or monologues) for the scene_manage
// outline/list roadmap, and label/teaser metadata for the scene's
// loot/rewards caches. buildSceneEngineState turns these into
// engineState.hook + engineState.sealed entries; Scene 1 seeds revealed
// (the starting scene), later scenes stay sealed until reveal_scene.
// ═══════════════════════════════════════════════════════════════════════════

export const SCENE_DISCLOSURE: Record<string, {
    hook: string;
    roadmapTitle?: string;
    roadmapPlaceLabel?: string;
    openingNarration?: string;
    sealed?: { loot?: SealedMeta; rewards?: SealedMeta };
}> = {
    'scene-1-bread-and-beer-briefing': {
        hook: 'Bread and Beer Tavern: a missing-caravan job, festival season, and a guard captain waiting inside.',
    },
    'scene-2-the-investigation': {
        hook: 'Fort Caen markets: prepare gear, ask around town, and follow the road north.',
    },
    'scene-3-ambush-in-the-woods': {
        roadmapTitle: 'The Broken Caravan',
        hook: 'The northern forest: the road leads to a quiet clearing where the caravan stopped.',
        sealed: {
            rewards: {
                id: 'ambush-spoils',
                label: 'Clearing spoils',
                teaser: 'Recoverable goods and supplies amid the wreckage.',
            },
        },
    },
    'scene-4-the-mystery-unravels': {
        hook: 'The caravan site: inspect what remains and decide what to follow next.',
    },
    'scene-5-climax-meeting-hooge': {
        roadmapTitle: 'The Trail Ends',
        roadmapPlaceLabel: 'Northern Forest Clearing',
        hook: 'Deep in the woods: the trail ends at a campfire and the leader behind the raids.',
    },
    'scene-6-epilogue': {
        roadmapTitle: 'Return to Fort Caen',
        hook: 'Fort Caen town square: return at sunset to report the outcome.',
        sealed: {
            loot: {
                id: 'hooge-spoils',
                label: 'Recovered camp spoils',
                teaser: 'Stolen arms, a modified war horn, and recovered goods.',
            },
            rewards: {
                id: 'epilogue-rewards',
                label: 'Epilogue rewards',
                teaser: "Mickey's promised purse and the party's episode awards.",
            },
        },
    },
};

const SCENE_ASSETS: Record<string, Array<Record<string, unknown>>> = {
    'scene-1-bread-and-beer-briefing': [
        {
            id: 'fort-caen-player-brief',
            module: 'fort-caen',
            name: 'Player brief (trimmed day-one handout)',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'Session start, before Scene 1 begins.',
            contextForLlm: 'Adventurers summoned to Fort Caen as the Gao Festival approaches; caravans are vanishing and Guard Captain Mickey Dastardly awaits at the Bread and Beer.',
        },
    ],
};

function buildSceneEngineState(scene: BootstrapScene, npcIdToCharId: Map<string, string>): Record<string, unknown> {
    const state: Record<string, unknown> = {
        order: scene.order,
        locationId: scene.location,
        npcs: visibleSceneNpcs(scene).map(id => npcIdToCharId.get(id) ?? id),
    };
    // Progressive disclosure (P2): hook = the Turn-0 roadmap line; Scene 1 is
    // the live starting scene, later scenes stay sealed until reveal_scene.
    const disc = SCENE_DISCLOSURE[scene.id];
    state.hook = disc.hook;
    if (disc.roadmapTitle) state.roadmapTitle = disc.roadmapTitle;
    if (disc.roadmapPlaceLabel) state.roadmapPlaceLabel = disc.roadmapPlaceLabel;
    state.disclosure = { revealed: scene.order === 1, revealedSecrets: [] };
    // Verbatim module data (SPEC step 6): per-check DCs, beats, dmNotes,
    // combat rosters, branching outcomes — conventional sealed keys, masked
    // until revealed by name. Loot + rewards ride P1 sealed entries instead.
    if (scene.beats?.length) state.beats = scene.beats;
    if (scene.dm_notes?.length) state.dmNotes = scene.dm_notes;
    if (scene.skill_checks) state.skillChecks = scene.skill_checks;
    if (scene.combat) state.combat = scene.combat;
    const assets = SCENE_ASSETS[scene.id];
    if (assets?.length) state.assets = assets;
    const sealed: Array<SealedMeta & { contents: unknown }> = [];
    if (scene.loot && disc.sealed?.loot) sealed.push({ ...disc.sealed.loot, contents: scene.loot });
    if (scene.rewards && disc.sealed?.rewards) sealed.push({ ...disc.sealed.rewards, contents: scene.rewards });
    if (sealed.length > 0) state.sealed = sealed;
    if (scene.branching_outcomes) state.branchingOutcomes = scene.branching_outcomes;
    if (scene.skill_encounter) {
        const se = scene.skill_encounter;
        state.skillEncounter = {
            id: se.id,
            turns: se.turns,
            outcomes: se.outcomes,
            dcGuidance: se.event.dc_guidance,
            hazardSpecial: se.event.hazard_counter_special,
            hpFormula: se.event.hp,
        };
    }
    return state;
}

function seedScenes(
    db: Database.Database,
    boot: FortCaenBootstrap,
    worldId: string,
    npcIdToCharId: Map<string, string>,
    ts: string,
    log: (msg: string) => void,
): string[] {
    const sceneRepo = new SceneRepository(db);
    const locationNameById = new Map(boot.locations.map(l => [l.id, l.name]));
    const scenes = [...boot.scenes].sort((a, b) => a.order - b.order);
    const sceneIds: string[] = [];
    let previousSceneId: string | null = null;
    for (const scene of scenes) {
        sceneIds.push(scene.id);
        if (sceneRepo.findById(scene.id)) {
            previousSceneId = scene.id;
            log(`scene ${scene.name}: skipped`);
            continue;
        }
        sceneRepo.create({
            id: scene.id,
            worldId,
            title: scene.name,
            // The module runs during the Gao Festival season.
            whenLabel: 'Gao Festival season',
            placeLabel: locationNameById.get(scene.location) ?? null,
            narration: buildSceneNarration(scene),
            engineState: buildSceneEngineState(scene, npcIdToCharId),
            participants: visibleSceneNpcs(scene).map(id => npcIdToCharId.get(id) ?? id),
            previousSceneId,
            // Staggered deterministic timestamps: Scene 1 gets the NEWEST
            // created_at so listRecent() (ORDER BY created_at DESC) surfaces
            // the opening scene first on Turn 0 instead of the climax.
            createdAt: new Date(Date.parse(ts) - scene.order * 60_000).toISOString(),
        });
        previousSceneId = scene.id;
        log(`scene ${scene.name}: created (${scene.id})`);
    }
    return sceneIds;
}

// ═══════════════════════════════════════════════════════════════════════════
// CLI
// ═══════════════════════════════════════════════════════════════════════════

function readStringArg(args: string[], flag: string): string | undefined {
    const prefix = `${flag}=`;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === flag) {
            return args[i + 1] ? args[i + 1] : undefined;
        }
        if (arg.startsWith(prefix)) {
            const value = arg.slice(prefix.length);
            return value || undefined;
        }
    }
    return undefined;
}

function readIntArg(args: string[], flag: string): number | undefined {
    const raw = readStringArg(args, flag);
    if (raw === undefined) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
}

export interface ParsedSeedFortCaenArgs {
    dbPath?: string;
    partySize?: number;
    bootstrapPath?: string;
}

export function parseSeedFortCaenArgs(args: string[]): ParsedSeedFortCaenArgs {
    return {
        dbPath: readStringArg(args, '--db-path') ?? readStringArg(args, '--db'),
        partySize: readIntArg(args, '--party-size'),
        bootstrapPath: readStringArg(args, '--bootstrap'),
    };
}

async function main(): Promise<void> {
    const parsed = parseSeedFortCaenArgs(process.argv.slice(2));
    const summary = await seedFortCaen(parsed.dbPath, {
        partySize: parsed.partySize,
        bootstrapPath: parsed.bootstrapPath,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

const isDirectRun = typeof process.argv[1] === 'string' &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
    main().catch((err: unknown) => {
        process.stderr.write(
            `[seed-fort-caen] FATAL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
        );
        process.exitCode = 1;
    });
}
