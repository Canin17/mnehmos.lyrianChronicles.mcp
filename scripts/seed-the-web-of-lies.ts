/**
 * The Web Of Lies premade-adventure seeder.
 *
 * Bridges docs/the-web-of-lies/the-web-of-lies-bootstrap.json into a
 * campaign database through the real Lyrian repositories and consolidated
 * MCP handlers — the exact scripts/seed-skywrecked-heist.ts pattern (the
 * scripts/seed-fort-caen.ts pattern, P12.5, scaled), for The Web Of Lies
 * bundle (one beginner-level one-shot module, seven scenes, eight monster
 * stat blocks, one skill encounter; docs/the-web-of-lies/SPEC.md).
 *
 * Seeded surfaces:
 *   - World + settlement (the Fairy Dust Tavern) + 5 locations → worlds / pois
 *   - Factions (4)                            → narrative_manage notes
 *   - NPCs (3: Haldren Valeryn, Enri Maruege, Rudell Farhant)
 *                                             → CharacterRepository
 *   - LLM agents + secrets (all three NPCs)  → agent_manage handlers
 *   - Bestiary enemy templates (8 monsters)  → CharacterRepository + LYRIAN_ENEMY_PRESETS
 *   - Encounters (3 presets)                 → spawn_manage (LYRIAN_ENCOUNTER_PRESETS),
 *     PAUSED after spawn (+ CombatManager delete) so no stray active combat
 *     appears on Turn 0 and rest_manage is not blocked
 *   - Great Escape skill encounter           → skill_manage + SkillEncounterRepository
 *   - Quests (2: main expedition + Ancient Malice thread) → QuestRepository
 *   - Scenes 1–7                             → SceneRepository (chained previous_scene_id;
 *     Scene 1 revealed, later scenes sealed — spoiler-free hooks + teaser-only loot/rewards)
 *
 * Idempotency: every surface uses deterministic ids (or tag/prefix scans
 * for handler-generated rows) and an existence check before create —
 * re-running seedTheWebOfLies on the same DB duplicates nothing.
 *
 * Printed-vs-derived: the module prints no numeric stat blocks for the three
 * NPCs (profile-only; the engine HP floor 20 applies) — their combat forms
 * are the bestiary generic blocks (animal-summoner / rogue / assassin). The
 * eight monster blocks ride verbatim in the preset `printed` field and the
 * behavior text, including the out-of-band printed totals (Rogue 11 < 13
 * grunt floor, Animal Summoner 17 < 18 heroic floor, Arachnera 20 < 22 boss
 * floor — generateLyrianEnemy redistributes to the tier bands) and the
 * printed typos ("R00t", "o AP", "Shimmer S"). The module's "Mana Cost: N MP"
 * cost strings are kept verbatim; parsePresetEnemyCost only parses "mana"
 * (the Skywrecked Fireblade '1 MP' precedent — manaCost stays null).
 *
 * Difficulty anchor: the module is a "Beginner Level" one-shot whose
 * Adventure Information grants "1000 EXP, 3 Interlude Points, 3000 Clim,
 * and 300 EXP for Breakthroughs" to characters without one — the engine
 * anchor is party Spirit Core 1000 (danger F), the same anchor as Fort Caen.
 * The module's "APL 10"/"APL of 8th" and "Difficulty: F - D Rank" are 5e
 * idioms kept as printed (conversion notes).
 *
 * Run:
 *   npx tsx scripts/seed-the-web-of-lies.ts [--db-path <path> | --db <path>] [--party-size <n>] [--bootstrap <path>]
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

const SESSION_ID = 'the-web-of-lies-seeder';
const EXPECTED_RULESET = 'Lyrian Chronicles v0.13.3';
const WEB_OF_LIES_WORLD_ID = 'the-web-of-lies-world';
const WORLD_NAME = 'The Web Of Lies';
const WORLD_WIDTH = 100;
const WORLD_HEIGHT = 100;
/**
 * Beginner-level one-shot: the Adventure Information grants "1000 EXP,
 * 3 Interlude Points, 3000 Clim, and 300 EXP for Breakthroughs" to
 * characters without one — the engine anchor is party Spirit Core 1000
 * (danger F), the same anchor as Fort Caen. The module's "APL 10"/
 * "APL of 8th" / "Difficulty: F - D Rank" are 5e idioms kept as printed.
 */
const MODULE_PARTY_SPIRIT_CORE = 1000;
const DEFAULT_PARTY_SIZE = 4;
const SKILL_ENCOUNTER_ID = 'great-escape';
const GREAT_ESCAPE_EVENT_ID = 'great-escape';
const AGENT_PROVIDER = 'openai';

/** Encounters seeded from LYRIAN_ENCOUNTER_PRESETS (scenes 3, 4, 6). */
const ENCOUNTER_PRESET_IDS = [
    'giant_spider_ambush',
    'resting_camp_assassin',
    'chasm_of_malice',
] as const;

/** Deterministic character ids — the idempotency backbone. */
const NPC_CHARACTER_IDS: Record<string, string> = {
    'haldren-valeryn': 'the-web-of-lies-npc-haldren-valeryn',
    'enri-maruege': 'the-web-of-lies-npc-enri-maruege',
    'rudell-farhant': 'the-web-of-lies-npc-rudell-farhant',
};
const BESTIARY_CHARACTER_IDS: Record<string, string> = {
    'gigas-arachnidia': 'the-web-of-lies-enemy-giant-spider',
    'armored-spider': 'the-web-of-lies-enemy-armored-spider',
    'astral-spider': 'the-web-of-lies-enemy-astral-spider',
    'hunter-spider': 'the-web-of-lies-enemy-hunter-spider',
    'rogue': 'the-web-of-lies-enemy-rogue',
    'assassin': 'the-web-of-lies-enemy-assassin',
    'animal-summoner': 'the-web-of-lies-enemy-animal-summoner',
    'arachnera': 'the-web-of-lies-enemy-arachnera',
};
/** Printed roles → cover-safe catalog classes (Haldren stays in cover as Herbalist). */
const NPC_CHARACTER_CLASS: Record<string, string> = {
    'haldren-valeryn': 'Herbalist',
    'enri-maruege': 'Rogue',
    'rudell-farhant': 'Assassin',
};

/**
 * The module prints no coordinates; this is deterministic rough geography
 * (north = up). The party starts at the Fairy Dust Tavern (50,50,
 * discovered — south-east of Sylvan, near the river); Sylvan and the
 * forest journey are discovered; the cave entrance, the Spider Cave, and
 * the Chasm Of Malice are 'rumored' until the expedition reaches them.
 */
const POI_LAYOUT: Record<string, { x: number; y: number; discovery: string }> = {
    'fairy-dust-tavern': { x: 50, y: 50, discovery: 'discovered' },
    'sylvan': { x: 46, y: 46, discovery: 'discovered' },
    'great-forests-of-easter': { x: 50, y: 40, discovery: 'discovered' },
    'hollowfang-cavern': { x: 50, y: 30, discovery: 'rumored' },
    'spider-cave': { x: 49, y: 29, discovery: 'rumored' },
    'chasm-of-malice': { x: 50, y: 28, discovery: 'rumored' },
};

/** Main-quest objective types/targets, mapped from the bootstrap objective strings. */
const MAIN_QUEST_OBJECTIVE_TYPES = ['custom', 'explore', 'custom', 'custom', 'kill'] as const;
const MAIN_QUEST_OBJECTIVE_TARGETS = [
    'fairy-dust-tavern', 'spider-cave', 'spider-cave', 'chasm-of-malice', 'arachnera',
];

// ═══════════════════════════════════════════════════════════════════════════
// BOOTSTRAP TYPES (typed view of docs/the-web-of-lies/the-web-of-lies-bootstrap.json)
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
    /** POI type for the hub (the module's hub is the tavern). */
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
            hp: { two_players: number; per_additional_player: number; formula: string };
            hazard_counter: number;
            hazard_counter_special: string;
            turns: number;
            on_turn: string;
            on_fail: string;
            on_player_crit_fail: string;
            player_turn_rules: string;
            dc_guidance: {
                great_idea: number;
                average_idea: number;
                difficult_idea: number;
                very_difficult_idea: number;
            };
        };
        turns: Array<{ turn: number; description: string; suggested_actions: string[] }>;
        outcomes: { success: string; failure: string };
        character_injuries?: Array<{ roll: string; injury: string }>;
    };
    npcs: string[];
}

interface WebOfLiesQuestRewards {
    negotiated_fee?: { clim_per_pc: number; dc: number; skill: string; condition: string };
    advancement?: { experience: number; note: string };
    clim_table?: Array<{ source: string; clim: number }>;
    maximum_clim?: { amount: number; note: string };
    story_award?: string;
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
    rewards?: WebOfLiesQuestRewards;
    linked_quest?: string;
}

interface WebOfLiesBootstrap {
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

export interface SeedTheWebOfLiesOptions {
    /** Override the bootstrap JSON location (default: docs/the-web-of-lies/the-web-of-lies-bootstrap.json). */
    bootstrapPath?: string;
    /** Party size for the Great Escape skill-encounter placeholder slots. */
    partySize?: number;
    /** Emit per-phase progress to stderr (default true). */
    log?: boolean;
}

export interface SeedTheWebOfLiesSummary {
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
 * Great Escape Event HP — bootstrap formula, verbatim: "7 + 1 * (players - 2)"
 * ("Hit Points: 7 (2 players, +1 per additional player)").
 * Shared with tests/scripts/seed-the-web-of-lies.test.ts.
 */
export function greatEscapeEventHp(players: number): number {
    return 7 + 1 * (players - 2);
}

/**
 * Seed The Web Of Lies premade adventure. One unit of work (atomic):
 * any throw rolls the whole seed back. Idempotent — safe to re-run on the
 * same DB.
 */
export async function seedTheWebOfLies(
    dbPathOrDb?: string | Database.Database,
    options: SeedTheWebOfLiesOptions = {},
): Promise<SeedTheWebOfLiesSummary> {
    return seedTheWebOfLiesIntoDb(resolveSeedDb(dbPathOrDb), options);
}

/**
 * Seed into an ALREADY-OPEN database — the scene_manage seed_module path.
 * Shares the CLI entry's exact idempotent body. No resolveSeedDb: the
 * caller's db is already open + migrated, and getDb() resolves to it for
 * every internal handler. The atomic() below JOINS the caller's unit of
 * work when one is open (one MCP tool call), so the seed commits or rolls
 * back with the enclosing call.
 */
export async function seedTheWebOfLiesIntoDb(
    db: Database.Database,
    options: SeedTheWebOfLiesOptions = {},
): Promise<SeedTheWebOfLiesSummary> {
    const partySize = options.partySize ?? DEFAULT_PARTY_SIZE;
    const emitLog = options.log !== false;
    const log = (msg: string): void => {
        if (emitLog) process.stderr.write(`[seed-the-web-of-lies] ${msg}\n`);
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

        const summary: SeedTheWebOfLiesSummary = {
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
        const candidate = join(here, up, 'docs', 'the-web-of-lies', 'the-web-of-lies-bootstrap.json');
        if (existsSync(candidate)) return candidate;
    }
    throw new Error(`The Web Of Lies bootstrap not found near ${here} (expected docs/the-web-of-lies/the-web-of-lies-bootstrap.json)`);
}

function seedTimestamp(boot: WebOfLiesBootstrap): string {
    return new Date(`${boot.generated_at}T00:00:00.000Z`).toISOString();
}

function loadAndValidateBootstrap(
    options: SeedTheWebOfLiesOptions,
    log: (msg: string) => void,
): WebOfLiesBootstrap {
    const path = resolveBootstrapPath(options.bootstrapPath);
    const boot = JSON.parse(readFileSync(path, 'utf-8')) as WebOfLiesBootstrap;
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
        ['locations', boot.locations.length, 5],
        ['factions', boot.factions.length, 4],
        ['npcs', boot.npcs.length, 3],
        ['bestiary', boot.bestiary.length, 8],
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
    const encounterSceneBindings: Array<[string, string]> = [
        ['giant_spider_ambush', 'scene-3-giant-spider-ambush'],
        ['resting_camp_assassin', 'scene-4-resting-camp-ambush'],
        ['chasm_of_malice', 'scene-6-chasm-of-malice'],
    ];
    for (const [presetId, sceneId] of encounterSceneBindings) {
        const preset = getLyrianEncounterPreset(presetId);
        if (!preset || preset.sourceSceneId !== sceneId) {
            throw new Error(`${presetId} preset missing or not bound to ${sceneId}`);
        }
    }

    // SPEC step 5: keyword cross-refs resolve against the v0.13.3 catalog;
    // module-only keyword strings (e.g. the Giant Spider's printed "R00t"
    // keyword) are kept verbatim with the mapping noted.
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
    if (worldRepo.findById(WEB_OF_LIES_WORLD_ID)) {
        log(`world ${WEB_OF_LIES_WORLD_ID}: skipped`);
        return WEB_OF_LIES_WORLD_ID;
    }
    worldRepo.create({
        id: WEB_OF_LIES_WORLD_ID,
        name: WORLD_NAME,
        seed: 'the-web-of-lies',
        width: WORLD_WIDTH,
        height: WORLD_HEIGHT,
        createdAt: ts,
        updatedAt: ts,
    });
    log(`world ${WEB_OF_LIES_WORLD_ID}: created (${WORLD_NAME} ${WORLD_WIDTH}x${WORLD_HEIGHT})`);
    return WEB_OF_LIES_WORLD_ID;
}

function seedLocations(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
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
    // The hub is the tavern (the module's settlement/hub entry).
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
    // Keep Haldren in cover on the shared character record (his true identity
    // lives strictly in agent_secrets with a cover-identity directive).
    if (npc.id === 'haldren-valeryn') {
        const parts = ['Renowned herbalist researcher; quest giver. Appears to be a lanky high fae in his early twenties with green eyes, long white hair, and a black tunic, carrying a staff and a book.'];
        if (npc.notable_item) parts.push(`Notable item: ${npc.notable_item}`);
        if (npc.quest) parts.push(`Quest (${npc.quest.gives}): ${npc.quest.terms}`);
        return parts.join('\n');
    }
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

function buildNpcCharacter(npc: BootstrapNpc, charId: string, boot: WebOfLiesBootstrap, ts: string): Record<string, unknown> {
    const stats = npc.stats ?? npc.stat_block ?? null;
    const factionId = boot.factions.find(f => f.key_npc === npc.id)?.id;
    const character: Record<string, unknown> = {
        id: charId,
        name: npc.name,
        // Printed races: Haldren is a High Fae; Enri is Catfolk (chimera);
        // Rudell is an Ancient Marionette (youkai) — v0.13.3 ancestries.
        race: npc.race ?? 'Human',
        primaryRace: npc.primary_race ?? 'human',
        characterClass: NPC_CHARACTER_CLASS[npc.id] ?? 'Adventurer',
        characterType: 'npc',
        factionId,
        behavior: buildNpcBehavior(npc),
        background: npc.background,
        // Profile-only NPCs (all three): the module prints no numeric stat
        // block — their combat forms are the bestiary generic blocks
        // (animal-summoner / rogue / assassin). 20 = the engine HP floor
        // (20 + 0×Toughness) until a GM fills a real block in.
        hp: 20,
        maxHp: 20,
        createdAt: ts,
        updatedAt: ts,
    };
    if (stats) {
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
    boot: WebOfLiesBootstrap,
    ts: string,
    log: (msg: string) => void,
): Map<string, string> {
    const charRepo = new CharacterRepository(db);
    const npcIdToCharId = new Map<string, string>();
    for (const npc of boot.npcs) {
        const charId = NPC_CHARACTER_IDS[npc.id] ?? `the-web-of-lies-npc-${npc.id}`;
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
    const weaknessText = npc.id === 'haldren-valeryn'
        ? 'Flees or surrenders when he loses the upper hand. Deep down he only wanted a friend he could believe in.'
        : npc.id === 'enri-maruege'
            ? 'Self-doubt; seeks validation instead of believing in herself. Secretly terrified of giant spiders and prone to freezing up in danger.'
            : npc.weaknesses;
    const secrets: Array<{ content: string; importance: AgentSecretImportance }> = [
        { content: `Role: ${npc.role}. ${npc.summary}`, importance: 'high' },
        { content: `Personality: ${npc.personality}`, importance: 'high' },
        { content: `Goals: ${npc.goals}`, importance: 'high' },
        { content: `Weaknesses: ${weaknessText}`, importance: 'medium' },
        { content: `Voice cues: ${npc.voice_cues.join('; ')}`, importance: 'medium' },
    ];
    if (npc.id === 'haldren-valeryn' && npc.quest) {
        secrets.push({
            content: `Quest (${npc.quest.gives}): ${npc.quest.terms} Urgency: ${npc.quest.urgency}`,
            importance: 'high',
        });
        // Haldren's cover identity + secret directive (he is canonically unaware
        // of the Curse of Arachnera, so do not inject curse meta-knowledge).
        secrets.push({
            content: 'COVER IDENTITY (DO NOT BREAK IN EARLY SCENES): You are posing as renowned herbalist Haldren Valeryn. ' +
                'Never reveal your true name (Malias Cain), your true goals, or your spider-summoning abilities until the party confronts you in the depths of the cave or you are cornered. ' +
                'Faerie Flash II: teleport up to twice your speed to an unoccupied space you can see (1 AP, 1 MP). ' +
                'When cornered in the deep cavern, demand they drop everything — do not attack until they refuse. ' +
                '"Opportunity awaits for no one, it\'s up to you to take the first step!"',
            importance: 'critical',
        });
    }
    if (npc.id === 'enri-maruege') {
        secrets.push({
            content: 'Secret (keep hidden unless caught): forged certificate watermarked "Produced by the Merchants Guild. Not for resale." — only Academies ' +
                'issue that certificate type; real certificates are pocketable identification papers. ' +
                'Night Vision: no darkness penalties up to 120 ft with any weak light source. ' +
                'Secretly terrified of giant spiders and prone to freezing up in real danger. ' +
                '"Adventure Is Out There! Nya!"',
            importance: 'high',
        });
    }
    if (npc.id === 'rudell-farhant') {
        secrets.push({
            content: 'COVER STORY (keep hidden unless caught/cornered): When questioned, claim to be an Adventurer\'s Guild investigator tracking an impostor — ' +
                'do NOT blurt out your Telsin affiliation or curse early. ' +
                'True curse — Assassin\'s Greed (the ancient Telsin guild curse): at least five hundred Clim a day or the ' +
                'body rapidly dehydrates and weakens — for Rudell, her body rapidly rusts and deteriorates ' +
                '(-2 to all stats). Thermal Vision: perfect heat-source detection (not magical hiding; not below freezing). ' +
                'Focused on killing Malias Cain, surrenders below 20 HP, and escapes via Smoke Flask ' +
                '("Mission Complete."). "Thy will be a blade, sharpening or dulling with time, unless tempered unto mine."',
            importance: 'high',
        });
    }
    return secrets;
}

async function seedAgentsAndSecrets(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
    npcIdToCharId: Map<string, string>,
    log: (msg: string) => void,
): Promise<void> {
    const charRepo = new CharacterRepository(db);
    const agentRepo = new AgentRepository(db);
    for (const npcId of ['haldren-valeryn', 'enri-maruege', 'rudell-farhant']) {
        const npc = boot.npcs.find(n => n.id === npcId);
        if (!npc || !npc.llm_bindable) continue;
        const charId = npcIdToCharId.get(npcId);
        if (!charId) throw new Error(`Missing character binding for npc "${npcId}"`);

        let agent = agentRepo.findByCharacterId(charId);
        if (!agent) {
            const sheet = charRepo.findById(charId);
            // P12.2: the agent model comes from the Reason competency ladder.
            // The module prints no sub-stats for any NPC → reasonless tier.
            const model = resolveCharacterCompetency({ subStats: sheet?.subStats, spiritCore: 0 }).model;
            const res = await handleAgentCreate({
                action: 'create',
                characterId: charId,
                provider: AGENT_PROVIDER,
                model,
                // Haldren (Malias Cain) drives the Part 2 climax + the
                // Arachnera transformation; Enri and Rudell are social /
                // decision-point NPCs.
                autoOnTurn: npcId === 'haldren-valeryn',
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
    boot: WebOfLiesBootstrap,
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
        // The module prints no races for the bestiary monsters — the category
        // map applies (beast → Beast, bandit → Human). The Arachnera prints
        // "Boss Humanoid" but is grouped with the spiders under Running the
        // Monster (category beast → race Beast; conversion notes).
        charRepo.create({ ...base, behavior: buildBestiaryBehavior(preset, entry) } as any);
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

function buildSettlementNote(boot: WebOfLiesBootstrap): NoteSpec {
    const s = boot.settlement;
    return {
        type: 'canonical_moment',
        content: [
            `${s.name} — ${s.summary}`,
            `Position: ${s.position}`,
            `Staff: ${s.garrison.join('; ')}`,
            `Trade: ${s.trade}`,
            ...s.events.map(e =>
                `\nEvent — ${e.name} (${e.timing})\nLore: ${e.lore}\n` +
                `Skill check: ${e.skill_check.lyrian_skill} (${e.skill_check.sub_stat}) DC ${e.skill_check.dc}`,
            ),
        ].join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['the-web-of-lies', 'settlement', 'the-web-of-lies:settlement'],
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
        tags: ['the-web-of-lies', 'faction', `the-web-of-lies:faction:${faction.id}`],
        entityId: faction.key_npc ? npcIdToCharId.get(faction.key_npc) : undefined,
        entityType: faction.key_npc ? 'npc' : undefined,
    };
}

function buildPlayerBriefNote(boot: WebOfLiesBootstrap): NoteSpec {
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
        tags: ['the-web-of-lies', 'player-brief', 'the-web-of-lies:player-brief'],
    };
}

function buildDmBriefNote(boot: WebOfLiesBootstrap): NoteSpec {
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
        tags: ['the-web-of-lies', 'dm-brief', 'the-web-of-lies:dm-brief'],
    };
}

async function seedNarrativeNotes(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
    npcIdToCharId: Map<string, string>,
    worldId: string,
    log: (msg: string) => void,
): Promise<string[]> {
    const mainQuest = boot.quests.find(q => q.status === 'main');
    const noteSpecs: Array<{ tag: string; spec: NoteSpec }> = [
        { tag: 'the-web-of-lies:settlement', spec: buildSettlementNote(boot) },
        ...boot.factions.map(faction => ({
            tag: `the-web-of-lies:faction:${faction.id}`,
            spec: buildFactionNote(faction, npcIdToCharId),
        })),
        { tag: 'the-web-of-lies:player-brief', spec: buildPlayerBriefNote(boot) },
        { tag: 'the-web-of-lies:dm-brief', spec: buildDmBriefNote(boot) },
        ...(mainQuest ? [{
            tag: 'the-web-of-lies:quest-dm-notes',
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
        const id = noteIdByTag.get(`the-web-of-lies:faction:${faction.id}`);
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
        const prefix = `encounter-the-web-of-lies-${presetId}-`;
        let encounterId = findEncounterIdByPrefix(db, prefix);
        if (encounterId) {
            log(`encounter ${presetId}: skipped (${encounterId})`);
        } else {
            await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: presetId,
                seed: `the-web-of-lies-${presetId}`,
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
    // Seeded with party-size placeholder slots — the GM runs the Great Escape
    // with the real party; the persisted state is editable via skill_manage.
    // The Event HP scales with options.partySize.
    return Array.from({ length: partySize }, (_, i) => ({
        id: `great-escape-pc-${i + 1}`,
        name: `Player Character ${i + 1}`,
        unitTier: 'pc' as LyrianUnitTier,
        initiativeBonus: 0,
    }));
}

function greatEscapeEvent(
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
    onTurnHazardReduction: number;
    onCritFailHazardReduction: number;
} {
    return {
        id: GREAT_ESCAPE_EVENT_ID,
        name: se.event.name,
        // Mechanical form of "Hit Points: 7 (2 players, +1 per additional
        // player)": Event HP = the escape budget, cleared at 0. The Hazard
        // Counter 3 is the fail state at 0 ("On Turn: Reduce the Hazard
        // Counter by 1").
        hp: greatEscapeEventHp(partySize),
        hazardCounter: se.event.hazard_counter,
        // The module prints four idea-quality DC tiers (10 Great / 15
        // Average / 20 Difficult / 25 Very Difficult); the seeded Event DC
        // is the average_idea tier (the Fort Caen goblin-chase convention).
        dc: se.event.dc_guidance.average_idea,
        description: `${se.description} ${se.event.hazard_counter_special} ` +
            `DC guidance: great idea ${se.event.dc_guidance.great_idea} / average ${se.event.dc_guidance.average_idea} / ` +
            `difficult ${se.event.dc_guidance.difficult_idea} / very difficult ${se.event.dc_guidance.very_difficult_idea}.`,
        onTurn: se.event.on_turn,
        onFail: se.event.on_fail,
        onCritFail: se.event.on_player_crit_fail,
        // Per-turn pressure: "On Turn: Reduce the Hazard Counter by 1."
        onTurnHazardReduction: 1,
        // "On Critical Failure: Reduce the Hazard counter by 1."
        onCritFailHazardReduction: 1,
    };
}

function buildGreatEscapeDescription(se: NonNullable<BootstrapScene['skill_encounter']>, partySize: number): string {
    const turns = se.turns
        .map(t => `Turn ${t.turn}: ${t.description} Suggested actions: ${t.suggested_actions.join('; ')}`)
        .join('\n');
    const injuries = (se.character_injuries ?? [])
        .map(i => `${i.roll}: ${i.injury}`)
        .join('\n');
    return [
        se.description,
        `Event HP: ${greatEscapeEventHp(partySize)} (formula "${se.event.hp.formula}" at ${partySize} players). ` +
            `Hazard Counter ${se.event.hazard_counter}; ${se.event.hazard_counter_special} ` +
            `The escape runs ${se.event.turns} turns.`,
        `Player turn rules: ${se.event.player_turn_rules}`,
        `DC guidance: great idea ${se.event.dc_guidance.great_idea} / average ${se.event.dc_guidance.average_idea} / ` +
            `difficult ${se.event.dc_guidance.difficult_idea} / very difficult ${se.event.dc_guidance.very_difficult_idea} ` +
            `(GM sets per idea quality; ${se.event.dc_guidance.average_idea} seeded).`,
        `Turns:\n${turns}`,
        injuries ? `Character Injuries Table (1d10 — on the fail, all characters suffer a random injury):\n${injuries}` : null,
        `Success: ${se.outcomes.success}`,
        `Failure: ${se.outcomes.failure}`,
    ].filter(Boolean).join('\n\n');
}

async function seedSkillEncounter(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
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
        description: `${buildGreatEscapeDescription(se, partySize)}\n\n` +
            // Turn-0 guard: the DM must not run the encounter before its scene.
            `Scene-specific template: do not start until its scene is reached ` +
            `(Scene ${scene.order}: ${scene.name}).`,
        participants: partySlots(partySize),
        events: [greatEscapeEvent(se, partySize)],
        seed: 'the-web-of-lies-great-escape',
    }, ctx);
    if (!skillRepo.getSkillEncounter(SKILL_ENCOUNTER_ID)) {
        throw new Error(`skill_manage encounter_create produced no record "${SKILL_ENCOUNTER_ID}"`);
    }
    // Turn-0 guard: keep the template paused until the GM reaches its scene
    // (mirrors the combat-encounter pause); the first engine write
    // re-derives status from the Events.
    skillRepo.pauseSkillEncounter(SKILL_ENCOUNTER_ID);
    log(`skill encounter ${SKILL_ENCOUNTER_ID}: created (paused; HP ${greatEscapeEventHp(partySize)}, hazard ${se.event.hazard_counter}, DC ${se.event.dc_guidance.average_idea})`);
    return SKILL_ENCOUNTER_ID;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — quests, scenes
// ═══════════════════════════════════════════════════════════════════════════

const MAIN_QUEST_PLAYER_OBJECTIVES = [
    'Meet Haldren Valeryn at the Fairy Dust Tavern and agree to guide the expedition.',
    'Explore Hollowfang Cavern and complete the expedition tasks (Plant Gathering, Ore Mining, Map Outlining).',
    'Handle any dangers encountered inside the caverns.',
    'Uncover the truth behind the expedition.',
    'Return safely to the Fairy Dust Tavern and report your findings.',
] as const;

function buildMainQuestDescription(quest: BootstrapQuest, giverName: string | undefined): string {
    const r = quest.rewards ?? {};
    const lines = [
        'A renowned herbalist — Haldren Valeryn — hires the party to escort him through the newly discovered Hollowfang Cavern system deep within the Great Forests of Easter for a day: complete the Exploration Tasks (Plant Gathering, Ore Mining, Map Outlining), note any fauna, and return to the tavern by night.',
    ];
    if (r.negotiated_fee) {
        lines.push('', `Offered fee: ${r.negotiated_fee.clim_per_pc} Clim per PC plus resources collected in the cave.`);
    }
    lines.push('', `Giver: ${giverName ?? quest.giver}.`);
    return lines.join('\n');
}

function buildMainQuestDmNote(quest: BootstrapQuest, giverName: string | undefined): NoteSpec {
    const r = quest.rewards ?? {};
    const lines = [
        `${quest.name} — DM Reward & Scene Notes`,
        `Scene order: ${quest.scenes.join(' → ')}.`,
        'Reward table (module, as printed; the 750 Clim offer is the negotiated fee):',
    ];
    if (r.negotiated_fee) {
        lines.push(`- Negotiated fee: ${r.negotiated_fee.clim_per_pc} Clim per PC ` +
            `(${r.negotiated_fee.skill} DC ${r.negotiated_fee.dc}; ${r.negotiated_fee.condition})`);
    }
    if (r.advancement) {
        lines.push(`- Advancement: ${r.advancement.experience} Experience Points — ${r.advancement.note}`);
    }
    for (const row of r.clim_table ?? []) {
        lines.push(`- ${row.source}: ${row.clim} Clim`);
    }
    if (r.maximum_clim) {
        lines.push(`- Maximum: ${r.maximum_clim.amount} Clim total each — ${r.maximum_clim.note}`);
    }
    lines.push('- Story awards: The Web Of Lies, A Fool\'s Dream, Assassin\'s Greed, An Ancient Malice.');
    lines.push(`Giver: ${giverName ?? quest.giver}.`);
    return {
        type: 'canonical_moment',
        content: lines.join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['the-web-of-lies', 'quest-dm-notes', 'the-web-of-lies:quest-dm-notes'],
    };
}

function buildBackgroundThreadDescription(quest: BootstrapQuest): string {
    return [
        quest.summary,
        '',
        `Background thread — linked quest: ${quest.linked_quest} (the Secret Ending ` +
            '"An Ancient Malice" — the guild\'s post-episode investigation of the fiendish lodestone).',
        `Scenes: ${quest.scenes.join(' → ')}.`,
    ].join('\n');
}

function seedQuests(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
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
        // QuestSchema rewards are flat: experience = the printed 200 EXP
        // advancement, clim = the printed Maximum Clim (1,000 total each),
        // interludePoints = 0 (the module prints none). The full fee /
        // findings table / equipment lists ride in the description.
        const record: Quest = {
            id: quest.id,
            worldId,
            name: quest.name,
            description: isMain
                ? buildMainQuestDescription(quest, giverName)
                : buildBackgroundThreadDescription(quest),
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
                experience: r.advancement?.experience ?? 0,
                clim: r.maximum_clim?.amount ?? 0,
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
 * slices never leak impostor identities, ambushes, or future beats.
 */
function buildSceneNarration(scene: BootstrapScene): string {
    const disc = SCENE_DISCLOSURE[scene.id];
    return disc?.openingNarration ?? scene.setting;
}

/** Scene participants visible on entry — hides Perception-gated lurkers on Turn 0. */
function visibleSceneNpcs(scene: BootstrapScene): string[] {
    if (scene.id === 'scene-1-spelunking-plan') {
        return scene.npcs.filter(id => id !== 'rudell-farhant');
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
// loot/rewards caches.
// ═══════════════════════════════════════════════════════════════════════════

export const SCENE_DISCLOSURE: Record<string, {
    hook: string;
    roadmapTitle?: string;
    roadmapPlaceLabel?: string;
    openingNarration?: string;
    sealed?: { loot?: SealedMeta; rewards?: SealedMeta };
}> = {
    'scene-1-spelunking-plan': {
        hook: "The Fairy Dust Tavern: Haldren's cave-expedition offer — tasks, pay, and an eager server.",
    },
    'scene-2-hollowfang-cavern': {
        hook: 'The Hollowfang Cavern: bioluminescent walls, exploration tasks, and winding depths.',
    },
    'scene-3-giant-spider-ambush': {
        roadmapTitle: 'Deeper in the Cavern',
        roadmapPlaceLabel: 'Lower Chamber',
        hook: 'Deeper inside: grass, chasms, and shadows stretching above the ceiling.',
        sealed: {
            rewards: {
                id: 'spider-trophies',
                label: 'Chamber spoils',
                teaser: 'Harvestable materials and salvageable value from the cavern encounter.',
            },
        },
    },
    'scene-4-resting-camp-ambush': {
        roadmapTitle: 'The Resting Camp',
        roadmapPlaceLabel: 'Cavern Camp',
        openingNarration: 'The resting camp after the tasks: Haldren asks the group to set up camp and rest for an hour, then walks off to examine the nearby cave formations.',
        hook: 'A temporary camp in the dark: time to rest after the tasks.',
    },
    'scene-5-the-interrogation': {
        roadmapTitle: 'Confrontation in the Dark',
        roadmapPlaceLabel: 'Cavern Camp',
        openingNarration: 'In the aftermath of the camp struggle, accusations cut through the cavern air. Before moving deeper, the party must decide whom to trust.',
        hook: 'Inside the cavern: competing stories leave the party with a difficult choice.',
    },
    'scene-6-chasm-of-malice': {
        roadmapTitle: 'The Deep Chasm',
        roadmapPlaceLabel: 'Deep Cavern',
        openingNarration: 'A vast open cavern stretches ahead: gaping chasms cut across the stone floor beneath towering pillars, thick webs, and natural skylight holes draped in vines.',
        hook: 'The deep cavern: gaping chasms, stone pillars, and the final stretch of the expedition.',
    },
    'scene-7-episode-end': {
        roadmapTitle: 'Return to the Tavern',
        hook: 'The Fairy Dust Tavern: return, report your findings, and wrap up the expedition.',
        sealed: {
            rewards: {
                id: 'tavern-wrap',
                label: 'Episode rewards',
                teaser: 'Advancement, the Clim table, story awards, and the GM reward.',
            },
        },
    },
};

const SCENE_ASSETS: Record<string, Array<Record<string, unknown>>> = {
    'scene-1-spelunking-plan': [
        {
            id: 'twol-handout-opening-quote',
            module: 'the-web-of-lies',
            name: 'Handout quote (Charles Adams)',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'Session zero / adventure opening.',
            contextForLlm: '"Normal is an illusion. What is normal for the spider is chaos for the fly."',
        },
        {
            id: 'twol-handout-food-menu',
            module: 'the-web-of-lies',
            name: 'Food Menu (handout)',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'When the party sits down and orders food at the Fairy Dust Tavern.',
            contextForLlm: 'Tavern menu: +5 temporary health per dish for 8 h (max 20); Military Rations 50 Clim, 7x stock.',
        },
    ],
    'scene-2-hollowfang-cavern': [
        {
            id: 'twol-handout-square-maze-puzzle',
            module: 'the-web-of-lies',
            name: 'Square Maze Map Puzzle 24W×24L',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'ONLY when a player starts the Map Outlining exploration task (30-second trace).',
            contextForLlm: 'Unlabeled 24x24 maze puzzle handed to players to trace from entrance to exit.',
        },
        {
            id: 'twol-handout-square-maze-guide',
            module: 'the-web-of-lies',
            name: 'Square Maze Map Puzzle — guide version',
            kind: 'handout',
            audience: 'gm_only',
            source: 'assets/the-web-of-lies/Square Maze Map Puzzle - guide.png',
        },
    ],
    'scene-3-giant-spider-ambush': [
        {
            id: 'twol-map-spider-cave',
            module: 'the-web-of-lies',
            name: 'The Spider Cave 18W×18L×6H (battle map)',
            kind: 'battle_map',
            audience: 'player',
            triggerHint: 'When the cavern ambush begins.',
            contextForLlm: 'Unlabeled 18x18x6 spider cave battle map with patches of grass and deep chasms.',
        },
    ],
    'scene-6-chasm-of-malice': [
        {
            id: 'twol-map-chasm-of-malice',
            module: 'the-web-of-lies',
            name: 'The Chasm Of Malice 25W×25L×6H (battle map)',
            kind: 'battle_map',
            audience: 'player',
            triggerHint: 'When the party enters the deep chasm cavern for the final confrontation.',
            contextForLlm: 'Unlabeled 25x25x6 chasm cavern battle map with stone pillars, web combs, and ceiling skylights.',
        },
    ],
    'scene-7-episode-end': [
        {
            id: 'twol-handout-fiendish-lodestone',
            module: 'the-web-of-lies',
            name: 'Player Handout 6: The Fiendish Lodestone',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'ONLY if the guild post-episode investigation ending is triggered.',
            contextForLlm: 'Handout depicting a dark lodestone embedded near the cavern wall.',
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
            hpFormula: se.event.hp.formula,
            dcGuidance: se.event.dc_guidance,
        };
    }
    return state;
}

function seedScenes(
    db: Database.Database,
    boot: WebOfLiesBootstrap,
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

export interface ParsedSeedTheWebOfLiesArgs {
    dbPath?: string;
    partySize?: number;
    bootstrapPath?: string;
}

export function parseSeedTheWebOfLiesArgs(args: string[]): ParsedSeedTheWebOfLiesArgs {
    return {
        dbPath: readStringArg(args, '--db-path') ?? readStringArg(args, '--db'),
        partySize: readIntArg(args, '--party-size'),
        bootstrapPath: readStringArg(args, '--bootstrap'),
    };
}

async function main(): Promise<void> {
    const parsed = parseSeedTheWebOfLiesArgs(process.argv.slice(2));
    const summary = await seedTheWebOfLies(parsed.dbPath, {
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
            `[seed-the-web-of-lies] FATAL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
        );
        process.exitCode = 1;
    });
}