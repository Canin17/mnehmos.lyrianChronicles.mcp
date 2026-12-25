/**
 * Skywrecked Heist premade-adventure seeder.
 *
 * Bridges docs/skywrecked-heist/skywrecked-heist-bootstrap.json into a
 * campaign database through the real Lyrian repositories and consolidated
 * MCP handlers — the exact scripts/seed-fort-caen.ts pattern (P12.5),
 * scaled to the Skywrecked Heist bundle (one mid-to-high heist module,
 * seven scenes, six crew stat blocks, one skill encounter;
 * docs/skywrecked-heist/SPEC.md).
 *
 * Seeded surfaces:
 *   - World + settlement (the Vengeance Gale skyship) + 10 locations → worlds / pois
 *   - Factions (4)                            → narrative_manage notes
 *   - NPCs (2: Fyerra Volund, Captain Slarix) → CharacterRepository
 *   - LLM agents + secrets (both NPCs)        → agent_manage handlers
 *   - Bestiary enemy templates (6 crew)       → CharacterRepository + LYRIAN_ENEMY_PRESETS
 *   - Encounters (2 presets)                  → spawn_manage (LYRIAN_ENCOUNTER_PRESETS),
 *     PAUSED after spawn (+ CombatManager delete) so no stray active combat
 *     appears on Turn 0 and rest_manage is not blocked
 *   - Bomb Puzzle skill encounter             → skill_manage + SkillEncounterRepository
 *   - Quests (2: main reclamation + Gem thread) → QuestRepository
 *   - Scenes 1–7                              → SceneRepository (chained previous_scene_id;
 *     Scene 1 revealed, later scenes sealed — spoiler-free hooks + teaser-only loot/rewards)
 *
 * Idempotency: every surface uses deterministic ids (or tag/prefix scans
 * for handler-generated rows) and an existence check before create —
 * re-running seedSkywreckedHeist on the same DB duplicates nothing.
 *
 * Printed-vs-derived: the module prints no sub-stats for Slarix/Glup/
 * Flintbun/Skree (seeded at 0) and Nia/Ogaru print two-value Evasion/Guard
 * pairs with blank Mana — the printed blocks ride verbatim in the preset
 * `printed` field and the behavior text. The module targets "mid to high
 * level play (11-16ish)"; the engine anchor is party Spirit Core 5000
 * (danger C) — Lyrian has no levels (power level = total EXP), and
 * Slarix's printed boss stat total 27 = boss floor 22 + 5 SC-scaling
 * steps (+1 per ~800 SC above the 1000 baseline, RB §Making Enemies),
 * corroborating the anchor. Bestiary templates and encounter rosters use
 * generateLyrianEnemy (the merged preset API) at that Spirit Core.
 *
 * Run:
 *   npx tsx scripts/seed-skywrecked-heist.ts [--db-path <path> | --db <path>] [--party-size <n>] [--bootstrap <path>]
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

const SESSION_ID = 'skywrecked-heist-seeder';
const EXPECTED_RULESET = 'Lyrian Chronicles v0.13.3';
const SKYWRECKED_WORLD_ID = 'skywrecked-heist-world';
const WORLD_NAME = 'Skywrecked Heist';
const WORLD_WIDTH = 100;
const WORLD_HEIGHT = 100;
/**
 * The module is written for "mid to high level play (11-16ish)" (5e idiom).
 * Lyrian has no levels — power level = total EXP — so the engine anchor is
 * party Spirit Core 5000 (danger C band top): Slarix's printed boss stat
 * total 27 = boss floor 22 + 5 SC-scaling steps (+1 per ~800 SC above the
 * 1000 baseline, RB §Making Enemies) corroborates the anchor.
 */
const MODULE_PARTY_SPIRIT_CORE = 5000;
const DEFAULT_PARTY_SIZE = 4;
const SKILL_ENCOUNTER_ID = 'bomb-puzzle';
const BOMB_PUZZLE_EVENT_ID = 'skycore-bomb';
const AGENT_PROVIDER = 'openai';

/** Encounters seeded from LYRIAN_ENCOUNTER_PRESETS (scene 4 crew, scene 5 bomb defense). */
const ENCOUNTER_PRESET_IDS = ['land_pirate_crew', 'bomb_deck_defense'] as const;

/** Deterministic character ids — the idempotency backbone. */
const NPC_CHARACTER_IDS: Record<string, string> = {
    'fyerra-volund': 'skywrecked-npc-fyerra-volund',
    'captain-slarix': 'skywrecked-npc-captain-slarix',
};
const BESTIARY_CHARACTER_IDS: Record<string, string> = {
    'captain-slarix-emberwake': 'skywrecked-enemy-captain-slarix',
    'first-mate-glup': 'skywrecked-enemy-first-mate-glup',
    'flintbun-quickpaw': 'skywrecked-enemy-flintbun-quickpaw',
    'skree-cloud-eye': 'skywrecked-enemy-skree-cloud-eye',
    'nia-gravebell': 'skywrecked-enemy-nia-gravebell',
    'ogaru-gentle-gloom': 'skywrecked-enemy-ogaru-gentle-gloom',
};
const NPC_CHARACTER_CLASS: Record<string, string> = {
    'fyerra-volund': 'Artificer',
    'captain-slarix': 'Bandit',
};
/** Printed crew races (v0.13.3 ancestries) — the category map says Human. */
const BESTIARY_RACES: Record<string, string> = {
    'captain-slarix-emberwake': 'Salamander',
    'first-mate-glup': 'Slimefolk',
    'flintbun-quickpaw': 'Rabbitfolk',
    'skree-cloud-eye': 'Harpy',
    'nia-gravebell': 'Dullahan',
    'ogaru-gentle-gloom': 'Oni',
};

/**
 * The module prints no coordinates; this is deterministic rough geography
 * (north = up). The party starts at the Guild Hall (50,50, discovered); the
 * pass, the circling ship, and every ship interior are 'rumored' until the
 * heist begins.
 */
const POI_LAYOUT: Record<string, { x: number; y: number; discovery: string }> = {
    'adventurers-guild-hall': { x: 50, y: 50, discovery: 'discovered' },
    'guild-grounds': { x: 50, y: 49, discovery: 'discovered' },
    'mountain-pass-outpost': { x: 50, y: 31, discovery: 'rumored' },
    'vengeance-gale': { x: 50, y: 30, discovery: 'rumored' },
    'vengeance-gale-deck': { x: 50, y: 29, discovery: 'rumored' },
    'captains-quarters': { x: 49, y: 29, discovery: 'rumored' },
    'engine-compartment': { x: 51, y: 29, discovery: 'rumored' },
    'bridge': { x: 50, y: 28, discovery: 'rumored' },
    'crew-quarters': { x: 49, y: 30, discovery: 'rumored' },
    'cargo-hold': { x: 51, y: 30, discovery: 'rumored' },
    'treasure-room': { x: 52, y: 30, discovery: 'rumored' },
};

/** Main-quest objective types/targets, mapped from the bootstrap objective strings. */
const MAIN_QUEST_OBJECTIVE_TYPES = ['explore', 'custom', 'custom', 'custom', 'custom'] as const;
const MAIN_QUEST_OBJECTIVE_TARGETS = [
    'vengeance-gale', 'engine-compartment', 'skyhelm-controller', 'skycore-bomb', 'vengeance-gale',
];

// ═══════════════════════════════════════════════════════════════════════════
// BOOTSTRAP TYPES (typed view of docs/skywrecked-heist/skywrecked-heist-bootstrap.json)
// ═══════════════════════════════════════════════════════════════════════════

interface BootstrapSkillCheck {
    module_skill?: string;
    lyrian_skill: string;
    sub_stat: string;
    dc: number | string | null;
    purpose: string;
    effect: string;
}

interface BootstrapSettlementEvent {
    id: string;
    name: string;
    timing: string;
    lore: string;
    skill_check: { skill: string; lyrian_skill: string; sub_stat: string; dc: number };
}

interface BootstrapSettlement {
    id: string;
    name: string;
    /** POI type for the hub (the module's hub is the skyship itself). */
    kind?: string;
    summary: string;
    position: string;
    garrison: string[];
    trade: string;
    events: BootstrapSettlementEvent[];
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
    evasion?: string;
    guard: string;
    dodge: string;
    block?: string;
    speed_ft?: number;
    focus: number;
    power: number;
    agility: number;
    toughness: number;
    light_attack: string;
    heavy_attack: string;
    sub_stats?: Record<string, number>;
    equipment?: string[];
    abilities?: string[];
}

interface BootstrapNpc {
    id: string;
    name: string;
    race?: string;
    primary_race?: string;
    role: string;
    summary: string;
    appearance: string;
    personality: string;
    goals: string;
    weaknesses: string;
    skills_and_abilities: string[];
    voice_cues: string[];
    background: string;
    tactics?: string;
    notable_item?: string;
    quirk?: string;
    stat_block?: BootstrapNpcStats | null;
    stat_block_ref?: string;
    stat_block_note?: string;
    llm_bindable: boolean;
    quest?: { gives: string; terms: string; urgency: string };
    stats?: BootstrapNpcStats;
    encounter?: { scene: string; roster: string[] };
}

interface BootstrapBestiaryStats {
    hp: number;
    ap: number;
    rp: number;
    mana: number;
    initiative: string;
    evasion?: string;
    guard: string;
    dodge: string;
    block?: string;
    speed_ft?: number;
    focus: number;
    power: number;
    agility: number;
    toughness: number;
    light_attack: string;
    heavy_attack: string;
}

interface BootstrapBestiaryEntry {
    id: string;
    name: string;
    type: 'Grunt' | 'Elite' | 'Boss';
    summary: string;
    stats: BootstrapBestiaryStats;
    stats_note?: string;
    sub_stats: Record<string, number>;
    skills: Record<string, string>;
    equipment: string[];
    abilities: Array<{ name: string; cost: string | null; keywords: string[]; description: string }>;
    tactics: string;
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
            hp: { successes_required: number; note?: string };
            hazard_counter: number;
            hazard_counter_special: string;
            turns: number;
            on_turn: string;
            on_fail: string;
            on_player_crit_fail: string;
            player_turn_rules: string;
            dc: number;
            dc_guidance: { note: string };
        };
        outcomes: { success: string; failure: string };
    };
    npcs: string[];
}

interface MainQuestRewards {
    negotiated_fee?: { clim_per_pc: number; dc: number; skill: string; condition: string };
    hand_over?: { clim_per_pc: number; item: string; favor: string };
    keep_or_return?: Record<string, string>;
    interlude_points?: number;
    exp?: { note: string };
}

interface BootstrapQuest {
    id: string;
    name: string;
    giver: string | null;
    status: 'main' | 'background_thread';
    summary: string;
    objectives?: string[];
    scenes: string[];
    rewards?: MainQuestRewards;
    linked_quest?: string;
}

interface SkywreckedHeistBootstrap {
    version: string;
    generated_at: string;
    ruleset: string;
    source: string;
    worldId: string;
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

export interface SeedSkywreckedHeistOptions {
    /** Override the bootstrap JSON location (default: docs/skywrecked-heist/skywrecked-heist-bootstrap.json). */
    bootstrapPath?: string;
    /** Party size for the Bomb Puzzle skill-encounter placeholder slots. */
    partySize?: number;
    /** Emit per-phase progress to stderr (default true). */
    log?: boolean;
}

export interface SeedSkywreckedHeistSummary {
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
 * Seed the Skywrecked Heist premade adventure. One unit of work (atomic):
 * any throw rolls the whole seed back. Idempotent — safe to re-run on the
 * same DB.
 */
export async function seedSkywreckedHeist(
    dbPathOrDb?: string | Database.Database,
    options: SeedSkywreckedHeistOptions = {},
): Promise<SeedSkywreckedHeistSummary> {
    return seedSkywreckedHeistIntoDb(resolveSeedDb(dbPathOrDb), options);
}

/**
 * Seed into an ALREADY-OPEN database — the scene_manage seed_module path.
 * Shares the CLI entry's exact idempotent body. No resolveSeedDb: the
 * caller's db is already open + migrated, and getDb() resolves to it for
 * every internal handler. The atomic() below JOINS the caller's unit of
 * work when one is open (one MCP tool call), so the seed commits or rolls
 * back with the enclosing call.
 */
export async function seedSkywreckedHeistIntoDb(
    db: Database.Database,
    options: SeedSkywreckedHeistOptions = {},
): Promise<SeedSkywreckedHeistSummary> {
    const partySize = options.partySize ?? DEFAULT_PARTY_SIZE;
    const emitLog = options.log !== false;
    const log = (msg: string): void => {
        if (emitLog) process.stderr.write(`[seed-skywrecked-heist] ${msg}\n`);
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

        const summary: SeedSkywreckedHeistSummary = {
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
        const candidate = join(here, up, 'docs', 'skywrecked-heist', 'skywrecked-heist-bootstrap.json');
        if (existsSync(candidate)) return candidate;
    }
    throw new Error(`Skywrecked Heist bootstrap not found near ${here} (expected docs/skywrecked-heist/skywrecked-heist-bootstrap.json)`);
}

function seedTimestamp(boot: SkywreckedHeistBootstrap): string {
    return new Date(`${boot.generated_at}T00:00:00.000Z`).toISOString();
}

function loadAndValidateBootstrap(
    options: SeedSkywreckedHeistOptions,
    log: (msg: string) => void,
): SkywreckedHeistBootstrap {
    const path = resolveBootstrapPath(options.bootstrapPath);
    const boot = JSON.parse(readFileSync(path, 'utf-8')) as SkywreckedHeistBootstrap;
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
        ['locations', boot.locations.length, 10],
        ['factions', boot.factions.length, 4],
        ['npcs', boot.npcs.length, 2],
        ['bestiary', boot.bestiary.length, 6],
        ['scenes', boot.scenes.length, 7],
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
    const crew = getLyrianEncounterPreset('land_pirate_crew');
    if (!crew || crew.sourceSceneId !== 'scene-4-crew-confrontation') {
        throw new Error('land_pirate_crew preset missing or not bound to scene-4');
    }
    const defense = getLyrianEncounterPreset('bomb_deck_defense');
    if (!defense || defense.sourceSceneId !== 'scene-5-bomb-puzzle') {
        throw new Error('bomb_deck_defense preset missing or not bound to scene-5');
    }

    // SPEC step 5: keyword cross-refs resolve against the v0.13.3 catalog;
    // module-only keyword strings (e.g. "Wind" — unrecognized corpus-wide)
    // are kept verbatim with the mapping noted.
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
    if (worldRepo.findById(SKYWRECKED_WORLD_ID)) {
        log(`world ${SKYWRECKED_WORLD_ID}: skipped`);
        return SKYWRECKED_WORLD_ID;
    }
    worldRepo.create({
        id: SKYWRECKED_WORLD_ID,
        name: WORLD_NAME,
        seed: 'skywrecked-heist',
        width: WORLD_WIDTH,
        height: WORLD_HEIGHT,
        createdAt: ts,
        updatedAt: ts,
    });
    log(`world ${SKYWRECKED_WORLD_ID}: created (${WORLD_NAME} ${WORLD_WIDTH}x${WORLD_HEIGHT})`);
    return SKYWRECKED_WORLD_ID;
}

function seedLocations(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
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
    // The hub is the skyship itself (the module's settlement/hub entry).
    upsert(boot.settlement.id, boot.settlement.name, boot.settlement.kind ?? 'settlement');
    for (const loc of boot.locations) {
        upsert(loc.id, loc.name, loc.kind);
        locationIds.push(loc.id);
    }
    return locationIds;
}

function printedBlockText(stats: BootstrapNpcStats): string {
    const defensive = [
        stats.evasion !== undefined ? `Evasion ${stats.evasion}` : null,
        `Guard ${stats.guard}`,
        `Dodge ${stats.dodge}`,
        stats.block !== undefined ? `Block ${stats.block}` : null,
    ].filter(Boolean).join(', ');
    return `Printed block: HP ${stats.hp}, AP ${stats.ap}, RP ${stats.rp}, Mana ${stats.mana}, ` +
        `Init ${stats.initiative}, ${defensive}. ` +
        `${stats.speed_ft !== undefined ? `Speed ${stats.speed_ft}ft. ` : ''}` +
        `Light attack: ${stats.light_attack}. Heavy attack: ${stats.heavy_attack}.` +
        `${stats.equipment?.length ? ` Equipment: ${stats.equipment.join(', ')}.` : ''}` +
        `${stats.abilities?.length ? ` Abilities: ${stats.abilities.join(', ')}.` : ''}`;
}

function buildNpcBehavior(npc: BootstrapNpc): string {
    const parts = [`${npc.role}. ${npc.summary}`];
    if (npc.appearance) parts.push(`Appearance: ${npc.appearance}`);
    if (npc.notable_item) parts.push(`Notable item: ${npc.notable_item}`);
    if (npc.quirk) parts.push(`Quirk: ${npc.quirk}`);
    if (npc.quest) parts.push(`Quest (${npc.quest.gives}): ${npc.quest.terms}`);
    if (npc.tactics) parts.push(`Tactics: ${npc.tactics}`);
    const stats = npc.stats ?? npc.stat_block ?? null;
    if (stats) parts.push(printedBlockText(stats));
    return parts.join('\n');
}

function buildNpcCharacter(npc: BootstrapNpc, charId: string, boot: SkywreckedHeistBootstrap, ts: string): Record<string, unknown> {
    const stats = npc.stats ?? npc.stat_block ?? null;
    const factionId = boot.factions.find(f => f.key_npc === npc.id)?.id;
    const character: Record<string, unknown> = {
        id: charId,
        name: npc.name,
        // Printed races: Fyerra is Human; Slarix is a Salamander (fae).
        race: npc.race ?? 'Human',
        primaryRace: npc.primary_race ?? 'human',
        characterClass: NPC_CHARACTER_CLASS[npc.id] ?? 'Adventurer',
        characterType: 'npc',
        factionId,
        behavior: buildNpcBehavior(npc),
        background: npc.background,
        // Profile-only NPCs (Fyerra): the module prints no stat block.
        // 20 = the engine HP floor (20 + 0×Toughness) until a GM fills a
        // real block in.
        hp: 20,
        maxHp: 20,
        createdAt: ts,
        updatedAt: ts,
    };
    if (stats) {
        // Captain Slarix: the exact printed block (see header note).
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
    boot: SkywreckedHeistBootstrap,
    ts: string,
    log: (msg: string) => void,
): Map<string, string> {
    const charRepo = new CharacterRepository(db);
    const npcIdToCharId = new Map<string, string>();
    for (const npc of boot.npcs) {
        const charId = NPC_CHARACTER_IDS[npc.id] ?? `skywrecked-npc-${npc.id}`;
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

function buildNpcSecrets(npc: BootstrapNpc): Array<{ content: string; importance: AgentSecretImportance }> {
    const secrets: Array<{ content: string; importance: AgentSecretImportance }> = [
        { content: `Role: ${npc.role}. ${npc.summary}`, importance: 'high' },
        { content: `Personality: ${npc.personality}`, importance: 'high' },
        { content: `Goals: ${npc.goals}`, importance: 'high' },
        { content: `Weaknesses: ${npc.weaknesses}`, importance: 'medium' },
        { content: `Voice cues: ${npc.voice_cues.join('; ')}`, importance: 'medium' },
    ];
    if (npc.id === 'fyerra-volund' && npc.quest) {
        secrets.push({
            content: `Quest (${npc.quest.gives}): ${npc.quest.terms} Urgency: ${npc.quest.urgency}`,
            importance: 'high',
        });
    }
    if (npc.id === 'captain-slarix') {
        // SPEC step 4: Slarix's prompt must encode the Spark the Fuse
        // reaction, the crew-capture last-stand, and the Fyerra history.
        if (npc.tactics) {
            secrets.push({
                content: `Tactics: ${npc.tactics} Reaction — Spark the Fuse: ignite all unlit fuses (normally waits till 3 or more are put out). Old flame: Fyerra (they used to date; he still has a thing for her).`,
                importance: 'critical',
            });
        }
        const stats = npc.stats ?? npc.stat_block;
        if (stats) secrets.push({ content: printedBlockText(stats), importance: 'high' });
    }
    return secrets;
}

async function seedAgentsAndSecrets(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
    npcIdToCharId: Map<string, string>,
    log: (msg: string) => void,
): Promise<void> {
    const charRepo = new CharacterRepository(db);
    const agentRepo = new AgentRepository(db);
    for (const npcId of ['fyerra-volund', 'captain-slarix']) {
        const npc = boot.npcs.find(n => n.id === npcId);
        if (!npc || !npc.llm_bindable) continue;
        const charId = npcIdToCharId.get(npcId);
        if (!charId) throw new Error(`Missing character binding for npc "${npcId}"`);

        let agent = agentRepo.findByCharacterId(charId);
        if (!agent) {
            const sheet = charRepo.findById(charId);
            // P12.2: the agent model comes from the Reason competency ladder.
            // The module prints no sub-stats for either NPC → reasonless tier.
            const model = resolveCharacterCompetency({ subStats: sheet?.subStats, spiritCore: 0 }).model;
            const res = await handleAgentCreate({
                action: 'create',
                characterId: charId,
                provider: AGENT_PROVIDER,
                model,
                // Slarix drives the scene-4/5 climax; Fyerra is a social
                // quest giver + final-scene decision point.
                autoOnTurn: npcId === 'captain-slarix',
            }) as { error?: boolean; message?: string };
            if (res.error) throw new Error(`Agent create failed for ${npc.name}: ${res.message}`);
            agent = agentRepo.findByCharacterId(charId);
            if (!agent) throw new Error(`Agent binding missing for ${npc.name}`);
            log(`agent ${npc.name}: created (${agent.id}, ${model})`);
        } else {
            log(`agent ${npc.name}: skipped (${agent.id})`);
        }

        const existingSecrets = new Set(agentRepo.listSecrets(agent.id).map(s => s.content));
        for (const secret of buildNpcSecrets(npc)) {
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
        hp: entry.stats.hp,
        ap: entry.stats.ap,
        rp: entry.stats.rp,
        mana: entry.stats.mana,
        initiative: entry.stats.initiative,
        dodge: entry.stats.dodge,
        guard: entry.stats.guard,
        lightAttack: entry.stats.light_attack,
        heavyAttack: entry.stats.heavy_attack,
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
    const defensive = [
        entry.stats.evasion !== undefined ? `Evasion ${entry.stats.evasion}` : null,
        `Guard ${entry.stats.guard}`,
        `Dodge ${entry.stats.dodge}`,
        entry.stats.block !== undefined ? `Block ${entry.stats.block}` : null,
    ].filter(Boolean).join(', ');
    const lines = [
        `${entry.name} (${entry.type}). ${entry.summary}`,
        `Tactics: ${preset.tactics}`,
        `Printed block (module verbatim): HP ${printed.hp}, AP ${printed.ap}, RP ${printed.rp}, Mana ${printed.mana}, ` +
            `Init ${printed.initiative}, ${defensive}. ` +
            `${entry.stats.speed_ft !== undefined ? `Speed ${entry.stats.speed_ft}ft. ` : ''}` +
            `Light attack: ${printed.lightAttack}. Heavy attack: ${printed.heavyAttack}.`,
        entry.stats_note ? `Printed-notation note: ${entry.stats_note}` : null,
        `Equipment: ${preset.equipment.join(', ')}`,
        `Abilities: ${preset.abilities.map(a => `${a.name}${a.cost ? ` (${a.cost})` : ''} — ${a.description}`).join(' | ')}`,
    ];
    if (refs) lines.push(`Keyword refs (v0.13.3): ${refs}`);
    return lines.filter(Boolean).join('\n');
}

function seedBestiary(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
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
        // The category map would say Human for every 'bandit'; the module
        // prints the crew's real races (v0.13.3 ancestries).
        const race = BESTIARY_RACES[entry.id] ?? base.race;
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

function buildSettlementNote(boot: SkywreckedHeistBootstrap): NoteSpec {
    const s = boot.settlement;
    return {
        type: 'canonical_moment',
        content: [
            `${s.name} — ${s.summary}`,
            `Position: ${s.position}`,
            `Crew: ${s.garrison.join('; ')}`,
            `Cargo: ${s.trade}`,
            ...s.events.map(e =>
                `\nEvent — ${e.name} (${e.timing})\nLore: ${e.lore}\n` +
                `Skill check: ${e.skill_check.lyrian_skill} (${e.skill_check.sub_stat}) DC ${e.skill_check.dc}`,
            ),
        ].join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['skywrecked-heist', 'settlement', 'skywrecked-heist:settlement'],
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
        tags: ['skywrecked-heist', 'faction', `skywrecked-heist:faction:${faction.id}`],
        entityId: faction.key_npc ? npcIdToCharId.get(faction.key_npc) : undefined,
        entityType: faction.key_npc ? 'npc' : undefined,
    };
}

function buildPlayerBriefNote(boot: SkywreckedHeistBootstrap): NoteSpec {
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
        tags: ['skywrecked-heist', 'player-brief', 'skywrecked-heist:player-brief'],
    };
}

function buildDmBriefNote(boot: SkywreckedHeistBootstrap): NoteSpec {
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
        tags: ['skywrecked-heist', 'dm-brief', 'skywrecked-heist:dm-brief'],
    };
}

async function seedNarrativeNotes(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
    npcIdToCharId: Map<string, string>,
    worldId: string,
    log: (msg: string) => void,
): Promise<string[]> {
    const mainQuest = boot.quests.find(q => q.status === 'main');
    const noteSpecs: Array<{ tag: string; spec: NoteSpec }> = [
        { tag: 'skywrecked-heist:settlement', spec: buildSettlementNote(boot) },
        ...boot.factions.map(faction => ({
            tag: `skywrecked-heist:faction:${faction.id}`,
            spec: buildFactionNote(faction, npcIdToCharId),
        })),
        { tag: 'skywrecked-heist:player-brief', spec: buildPlayerBriefNote(boot) },
        { tag: 'skywrecked-heist:dm-brief', spec: buildDmBriefNote(boot) },
        ...(mainQuest ? [{
            tag: 'skywrecked-heist:quest-dm-notes',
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
        const id = noteIdByTag.get(`skywrecked-heist:faction:${faction.id}`);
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
        const prefix = `encounter-skywrecked-heist-${presetId}-`;
        let encounterId = findEncounterIdByPrefix(db, prefix);
        if (encounterId) {
            log(`encounter ${presetId}: skipped (${encounterId})`);
        } else {
            await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: presetId,
                seed: `skywrecked-heist-${presetId}`,
                partySize,
                partySpiritCore: preset.partySpiritCore,
                difficulty: preset.difficulty,
            }, ctx);
            encounterId = findEncounterIdByPrefix(db, prefix);
            if (!encounterId) {
                throw new Error(`spawn_lyrian_encounter produced no encounter row for "${presetId}"`);
            }
            // Keep pre-seeded encounter templates paused until the GM starts
            // them at the table, so they do not block rest_manage or pollute
            // get_context — no stray active combat on Turn 0.
            new EncounterRepository(db).pause(encounterId);
            getCombatManager().delete(`${ctx.sessionId}:${encounterId}`);
            log(`encounter ${presetId}: created (${encounterId}, paused)`);
        }
        encounterIds.push(encounterId);
    }
    return encounterIds;
}

function partySlots(partySize: number): Array<{ id: string; name: string; unitTier: LyrianUnitTier; initiativeBonus: number }> {
    // Seeded with party-size placeholder slots — the GM runs the bomb puzzle
    // with the real party; the persisted state is editable via skill_manage.
    return Array.from({ length: partySize }, (_, i) => ({
        id: `bomb-puzzle-pc-${i + 1}`,
        name: `Player Character ${i + 1}`,
        unitTier: 'pc' as LyrianUnitTier,
        initiativeBonus: 0,
    }));
}

function bombPuzzleEvent(
    se: NonNullable<BootstrapScene['skill_encounter']>,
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
    onTurnHazardReduction: number;
} {
    return {
        id: BOMB_PUZZLE_EVENT_ID,
        name: se.event.name,
        // Mechanical form of "3 successes before 3 failures": Event HP =
        // successes required (cleared at 0), Hazard Counter = failures
        // allowed (failed state at 0). The 5-round expiry is GM-tracked.
        hp: se.event.hp.successes_required,
        hazardCounter: se.event.hazard_counter,
        // The module prints per-skill DCs (Artifice 14 / Elemental 13 /
        // Perception 12 / Insight 14 / Roguecraft 15 / Artisan 13); the
        // seeded Event DC is the primary disarm skill (Artifice 14).
        dc: se.event.dc,
        description: `${se.description} ${se.event.hazard_counter_special} ` +
            `${se.event.dc_guidance.note} The puzzle runs ${se.event.turns} rounds (GM-tracked).`,
        onTurn: se.event.on_turn,
        onFail: se.event.on_fail,
        onCritFail: se.event.on_player_crit_fail,
        // Per-turn pressure: each round the countdown advances (the engine's
        // hazard-style decrement); the module's round timer is GM-tracked.
        onTurnHazardReduction: 1,
    };
}

function buildBombPuzzleDescription(se: NonNullable<BootstrapScene['skill_encounter']>): string {
    return [
        se.description,
        `Objective: ${se.event.hp.note ?? `${se.event.hp.successes_required} successes`}. ` +
            `Hazard Counter ${se.event.hazard_counter}; ${se.event.hazard_counter_special} ` +
            `The puzzle runs ${se.event.turns} rounds (GM-tracked).`,
        `Player turn rules: ${se.event.player_turn_rules}`,
        `DC guidance: ${se.event.dc_guidance.note} (seeded Event DC ${se.event.dc}).`,
        `Success: ${se.outcomes.success}`,
        `Failure: ${se.outcomes.failure}`,
    ].join('\n\n');
}

async function seedSkillEncounter(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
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
        description: `${buildBombPuzzleDescription(se)}\n\n` +
            // Turn-0 guard: the DM must not run the encounter before its scene.
            `Scene-specific template: do not start until its scene is reached ` +
            `(Scene ${scene.order}: ${scene.name}).`,
        participants: partySlots(partySize),
        events: [bombPuzzleEvent(se)],
        seed: 'skywrecked-heist-bomb-puzzle',
    }, ctx);
    if (!skillRepo.getSkillEncounter(SKILL_ENCOUNTER_ID)) {
        throw new Error(`skill_manage encounter_create produced no record "${SKILL_ENCOUNTER_ID}"`);
    }
    // Turn-0 guard: keep the template paused until the GM reaches its scene
    // (mirrors the combat-encounter pause); the first engine write
    // re-derives status from the Events.
    skillRepo.pauseSkillEncounter(SKILL_ENCOUNTER_ID);
    log(`skill encounter ${SKILL_ENCOUNTER_ID}: created (paused; HP ${se.event.hp.successes_required} successes, hazard ${se.event.hazard_counter}, DC ${se.event.dc})`);
    return SKILL_ENCOUNTER_ID;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — quests, scenes
// ═══════════════════════════════════════════════════════════════════════════

const MAIN_QUEST_PLAYER_OBJECTIVES = [
    'Board the Vengeance Gale.',
    'Assess the hazards aboard the skyship.',
    'Locate and retrieve the Skyhelm Controller.',
    'Handle any emergencies threatening the vessel.',
    'Get off — or out with — the ship alive.',
] as const;

function buildMainQuestDescription(quest: BootstrapQuest, giverName: string | undefined): string {
    const r = quest.rewards ?? {};
    const lines = [
        "Lady Fyerra Volund hires the party to board her stolen prototype skyship The Vengeance Gale and recover the Skyhelm Controller from the mutinous crew calling themselves the Land Pirates.",
    ];
    if (r.negotiated_fee) {
        lines.push('', `Offered fee: ${r.negotiated_fee.clim_per_pc} Clim per PC on success.`);
    }
    lines.push('', `Client: ${giverName ?? quest.giver}.`);
    return lines.join('\n');
}

function buildMainQuestDmNote(quest: BootstrapQuest, giverName: string | undefined): NoteSpec {
    const r = quest.rewards ?? {};
    const lines = [
        `${quest.name} — DM Reward & Scene Notes`,
        `Scene order: ${quest.scenes.join(' → ')}.`,
        'Reward table (module, as printed; 5,000 Clim per PC is the negotiated fee):',
    ];
    if (r.negotiated_fee) {
        lines.push(`- Negotiated fee: ${r.negotiated_fee.clim_per_pc} Clim per PC ` +
            `(${r.negotiated_fee.skill} DC ${r.negotiated_fee.dc} in the briefing; ${r.negotiated_fee.condition})`);
    }
    if (r.hand_over) {
        lines.push(`- Hand over the ship + controller: ${r.hand_over.clim_per_pc} Clim per PC, plus ${r.hand_over.item}; ${r.hand_over.favor}`);
    }
    if (r.keep_or_return) {
        for (const [option, outcome] of Object.entries(r.keep_or_return)) {
            lines.push(`- ${option.replace(/_/g, ' ')}: ${outcome}`);
        }
    }
    lines.push('- EXP / Interlude Points: the module prints none (mid-to-high module); progression comes from play.');
    lines.push(`Giver: ${giverName ?? quest.giver}.`);
    return {
        type: 'canonical_moment',
        content: lines.join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['skywrecked-heist', 'quest-dm-notes', 'skywrecked-heist:quest-dm-notes'],
    };
}

function buildGemThreadDescription(quest: BootstrapQuest): string {
    return [
        quest.summary,
        '',
        `Background thread — linked quest: ${quest.linked_quest} (the bonus-secret Treasure Room ` +
            'is discovered mid-heist; the Gem may survive the explosion).',
        `Scenes: ${quest.scenes.join(' → ')}.`,
    ].join('\n');
}

function seedQuests(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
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
        // Headline mapping — the module's reward table is conditional and
        // QuestSchema rewards are flat: clim = the negotiated 5,000 Clim per
        // PC fee, experience/interludePoints = 0 (the module prints none).
        // The full keep-or-return table rides in the description.
        const record: Quest = {
            id: quest.id,
            worldId,
            name: quest.name,
            description: isMain
                ? buildMainQuestDescription(quest, giverName)
                : buildGemThreadDescription(quest),
            // Bootstrap statuses 'main'/'background_thread' are roles; the
            // engine status enum is lifecycle. Both seed 'available'
            // (pre-campaign); the GM assigns via quest_manage at the table.
            status: 'available',
            objectives: quest.objectives?.length
                ? quest.objectives.map((description, i) => ({
                    id: `${quest.id}-obj-${i + 1}`,
                    description: isMain ? (MAIN_QUEST_PLAYER_OBJECTIVES[i] ?? description) : description,
                    type: isMain ? (MAIN_QUEST_OBJECTIVE_TYPES[i] ?? 'custom') : 'custom',
                    target: isMain ? (MAIN_QUEST_OBJECTIVE_TARGETS[i] ?? '') : quest.id,
                    required: 1,
                    current: 0,
                    completed: false,
                }))
                : [],
            rewards: {
                experience: 0,
                clim: r.negotiated_fee?.clim_per_pc ?? 0,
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
// loot/rewards caches.
// ═══════════════════════════════════════════════════════════════════════════

export const SCENE_DISCLOSURE: Record<string, {
    hook: string;
    roadmapTitle?: string;
    roadmapPlaceLabel?: string;
    openingNarration?: string;
    sealed?: { loot?: SealedMeta; rewards?: SealedMeta };
}> = {
    'scene-1-mission-briefing': {
        hook: "The Guild Hall's secure chamber: Lady Fyerra waits with a blueprint and a high-risk job.",
    },
    'scene-2-infiltration': {
        hook: 'The mountain-pass outpost: the Vengeance Gale hovers ahead — find a way aboard.',
    },
    'scene-3-treasure-room-secret': {
        roadmapTitle: 'Lower Hold',
        roadmapPlaceLabel: 'Lower Deck',
        openingNarration: "Beneath the Captain's Quarters and behind the cargo hold sits a reinforced vault door, marked with melted lock sigils and covered in crude pirate graffiti.",
        hook: 'Below deck: explore the lower interior of the ship.',
        sealed: {
            loot: {
                id: 'treasure-vault',
                label: 'Vault contents',
                teaser: 'Crates of stolen goods, wrapped artifacts, and a pedestal behind the vault door.',
            },
        },
    },
    'scene-4-crew-confrontation': {
        hook: "The Vengeance Gale's deck: the crew stands watch atop the raised platform.",
    },
    'scene-5-bomb-puzzle': {
        roadmapTitle: 'Engine Compartment',
        hook: 'The rear lower deck: orange runes crackle around the thrumming Skycore Reactor.',
    },
    'scene-6-escape-sequence': {
        roadmapTitle: 'The Bridge',
        hook: 'The control bridge: decide how to handle the wounded ship and what comes next.',
        sealed: {
            rewards: {
                id: 'escape-payout',
                label: 'Heist payout',
                teaser: "The heist's payout — the terms depend on what the party keeps.",
            },
        },
    },
    'scene-7-ember-and-crown': {
        roadmapTitle: 'Back at the Guild',
        hook: "The Guild grounds: Fyerra awaits the party's return.",
        sealed: {
            rewards: {
                id: 'crown-offer',
                label: 'Final terms',
                teaser: "Fyerra's final terms for the ship — hand over, refuse, or negotiate.",
            },
        },
    },
};

const SCENE_ASSETS: Record<string, Array<Record<string, unknown>>> = {
    'scene-2-infiltration': [
        {
            id: 'swh-map-flying-ship-decks',
            module: 'skywrecked-heist',
            name: 'Flying Ship (Decks).jpg',
            kind: 'battle_map',
            audience: 'player',
            source: 'assets/skywrecked-heist/Flying Ship (Decks).jpg',
            triggerHint: 'When the party boards Deck 1 of the Vengeance Gale.',
            contextForLlm: 'Unlabeled deck plan of the prototype skyship The Vengeance Gale.',
        },
        {
            id: 'swh-map-dm-ship',
            module: 'skywrecked-heist',
            name: 'dm ship map.png',
            kind: 'battle_map',
            audience: 'gm_only',
            source: 'assets/skywrecked-heist/dm ship map.png',
        },
    ],
    'scene-4-crew-confrontation': [
        {
            id: 'swh-token-captain-slarix',
            module: 'skywrecked-heist',
            name: 'Captain.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/Captain.png',
            triggerHint: 'When Captain Slarix appears on deck.',
            contextForLlm: 'Captain Slarix, the Emberwake (salamander leader).',
        },
        {
            id: 'swh-token-flintbun',
            module: 'skywrecked-heist',
            name: 'bomber rabbit.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/bomber rabbit.png',
            triggerHint: 'When Flintbun Quickpaw appears.',
            contextForLlm: 'Flintbun Quickpaw (rabbitfolk bomb artist).',
        },
        {
            id: 'swh-token-skree',
            module: 'skywrecked-heist',
            name: 'Harpy.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/Harpy.png',
            triggerHint: 'When Skree the Cloud-Eye appears.',
            contextForLlm: 'Skree the Cloud-Eye (harpy navigator).',
        },
        {
            id: 'swh-token-glup',
            module: 'skywrecked-heist',
            name: 'slime pir.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/slime pir.png',
            triggerHint: 'When First Mate Glup appears.',
            contextForLlm: 'First Mate Glup (slimefolk).',
        },
        {
            id: 'swh-token-tank-pi',
            module: 'skywrecked-heist',
            name: 'tank pi.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/tank pi.png',
            triggerHint: 'When Ogaru enters the fray.',
            contextForLlm: 'Oni crew member token (inferred mapping — verify when binaries are supplied).',
        },
        {
            id: 'swh-token-cook',
            module: 'skywrecked-heist',
            name: 'cook.png',
            kind: 'token',
            audience: 'player',
            source: 'assets/skywrecked-heist/cook.png',
            triggerHint: 'When the ship cook appears.',
            contextForLlm: 'Crew cook token (inferred mapping — verify when binaries are supplied).',
        },
    ],
};

function buildSceneEngineState(scene: BootstrapScene, npcIdToCharId: Map<string, string>): Record<string, unknown> {
    const state: Record<string, unknown> = {
        order: scene.order,
        locationId: scene.location,
        npcs: scene.npcs.map(id => npcIdToCharId.get(id) ?? id),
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
    // until revealed by name. Loot + rewards ride P1 sealed entries.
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
            outcomes: se.outcomes,
            hazardSpecial: se.event.hazard_counter_special,
            successesRequired: se.event.hp.successes_required,
            dcGuidance: se.event.dc_guidance,
        };
    }
    return state;
}

function seedScenes(
    db: Database.Database,
    boot: SkywreckedHeistBootstrap,
    worldId: string,
    npcIdToCharId: Map<string, string>,
    ts: string,
    log: (msg: string) => void,
): string[] {
    const sceneRepo = new SceneRepository(db);
    const locationNameById = new Map(boot.locations.map(l => [l.id, l.name]));
    locationNameById.set(boot.settlement.id, boot.settlement.name);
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
            // The module prints no season/time label.
            whenLabel: null,
            placeLabel: locationNameById.get(scene.location) ?? null,
            narration: buildSceneNarration(scene),
            engineState: buildSceneEngineState(scene, npcIdToCharId),
            participants: scene.npcs.map(id => npcIdToCharId.get(id) ?? id),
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

export interface ParsedSeedSkywreckedHeistArgs {
    dbPath?: string;
    partySize?: number;
    bootstrapPath?: string;
}

export function parseSeedSkywreckedHeistArgs(args: string[]): ParsedSeedSkywreckedHeistArgs {
    return {
        dbPath: readStringArg(args, '--db-path') ?? readStringArg(args, '--db'),
        partySize: readIntArg(args, '--party-size'),
        bootstrapPath: readStringArg(args, '--bootstrap'),
    };
}

async function main(): Promise<void> {
    const parsed = parseSeedSkywreckedHeistArgs(process.argv.slice(2));
    const summary = await seedSkywreckedHeist(parsed.dbPath, {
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
            `[seed-skywrecked-heist] FATAL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
        );
        process.exitCode = 1;
    });
}