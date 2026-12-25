/**
 * A Grave Mistake premade-module seeder.
 *
 * Bridges docs/a-grave-mistake/a-grave-mistake-bootstrap.json into a campaign
 * database through the real Lyrian repositories and consolidated MCP handlers
 * — the same in-process pattern as scripts/seed-fort-caen.ts (one premade
 * module, eight scenes, nine stat blocks, two skill encounters, two combat
 * encounter presets).
 *
 * Seeded surfaces:
 *   - World + settlement + 4 locations     → worlds / pois
 *   - Factions (4)                         → narrative_manage notes
 *   - NPCs (4)                             → CharacterRepository
 *   - LLM agents + secrets (Eldric, Liliana, Tamasvie) → agent_manage handlers
 *   - Bestiary enemy templates (9)         → CharacterRepository + LYRIAN_ENEMY_PRESETS
 *   - Encounters (2 presets)               → spawn_manage (LYRIAN_ENCOUNTER_PRESETS)
 *   - Gargoyle Chase + Door Transcription  → skill_manage + SkillEncounterRepository
 *     skill encounters                     (paused-combat pattern per fort-caen)
 *   - Quests (2, Clim/EXP/Interlude)       → QuestRepository
 *   - Scenes 1–8                           → SceneRepository (chained previous_scene_id;
 *     Scene 1 revealed, later scenes sealed — spoiler-free hooks + teaser-only loot/rewards)
 *
 * Idempotency: every surface uses deterministic ids (or tag/prefix scans
 * for handler-generated rows) and an existence check before create —
 * re-running seedAGraveMistake on the same DB duplicates nothing.
 *
 * Pre-seeded combat encounters are PAUSED (EncounterRepository.pause +
 * CombatManager delete) so no stray active combat appears on Turn 0 and
 * rest_manage is not blocked (the fort-caen lesson).
 *
 * Printed-vs-derived: Tamasvie Murta's NPC sheet carries the module's exact
 * printed Necromancer block (HP 88 / Mana 12; the printed AP/RP enemy-count
 * formulas ride in the behavior text). Bestiary templates and encounter
 * rosters use generateLyrianEnemy (the merged preset API); their printed
 * blocks ride along in the behavior text. Printed danger levels F+/D+ map
 * to the engine F/D bands (LyrianDangerLevel has no "+" suffixes).
 *
 * Run:
 *   npx tsx scripts/seed-a-grave-mistake.ts [--db-path <path> | --db <path>] [--party-size <n>] [--bootstrap <path>]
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

const SESSION_ID = 'a-grave-mistake-seeder';
const EXPECTED_RULESET = 'Lyrian Chronicles v0.13.3';
const A_GRAVE_MISTAKE_WORLD_ID = 'a-grave-mistake-world';
const WORLD_NAME = 'A Grave Mistake';
const WORLD_WIDTH = 100;
const WORLD_HEIGHT = 100;
/** The module party starts at SC 1000 (creation preset: 1000 EXP). */
const MODULE_PARTY_SPIRIT_CORE = 1000;
const DEFAULT_PARTY_SIZE = 4;
const AGENT_PROVIDER = 'openai';

/** Encounters seeded from LYRIAN_ENCOUNTER_PRESETS (scene 5 ×1, scene 7 ×1). */
const ENCOUNTER_PRESET_IDS = ['crypt_undead_horde', 'necromancer_ritual'] as const;

/** Skill encounters seeded from the bootstrap scenes (scene 3, scene 5). */
const SKILL_ENCOUNTER_SCENE_IDS = ['scene-3-the-kidnapping', 'scene-5-the-crypt-door'] as const;

/** Deterministic character ids — the idempotency backbone. */
const NPC_CHARACTER_IDS: Record<string, string> = {
    'eldric-holloway': 'a-grave-mistake-npc-eldric-holloway',
    'liliana-holloway': 'a-grave-mistake-npc-liliana-holloway',
    'tamasvie-murta': 'a-grave-mistake-npc-tamasvie-murta',
    'lizbeth-w-blanche': 'a-grave-mistake-npc-lizbeth-w-blanche',
};
const BESTIARY_CHARACTER_IDS: Record<string, string> = {
    'brute': 'a-grave-mistake-enemy-brute',
    'skeleton': 'a-grave-mistake-enemy-skeleton',
    'zombie': 'a-grave-mistake-enemy-zombie',
    'ghoul': 'a-grave-mistake-enemy-ghoul',
    'wight': 'a-grave-mistake-enemy-wight',
    'gargoyle': 'a-grave-mistake-enemy-gargoyle',
    'necromancer': 'a-grave-mistake-enemy-necromancer',
    'skeletal-monstrosity': 'a-grave-mistake-enemy-skeletal-monstrosity',
    'wraith': 'a-grave-mistake-enemy-wraith',
};
const NPC_CHARACTER_CLASS: Record<string, string> = {
    'eldric-holloway': 'Woodcutter',
    'liliana-holloway': 'Commoner',
    'tamasvie-murta': 'Necromancer',
    'lizbeth-w-blanche': 'Guild Commissioner',
};
/** NPCs bound to LLM agents (llm_bindable); Tamasvie drives the climax. */
const LLM_BOUND_NPC_IDS = ['eldric-holloway', 'liliana-holloway', 'tamasvie-murta'] as const;

/**
 * The module prints no coordinates; this is deterministic rough geography
 * (north = up) around the hub at (50,50). The house and its approach are
 * 'discovered'; the cemetery and crypt are 'rumored' until found.
 */
const POI_LAYOUT: Record<string, { x: number; y: number; discovery: string }> = {
    'woodcutter-house': { x: 50, y: 50, discovery: 'discovered' },
    'pine-forest-approach': { x: 48, y: 52, discovery: 'discovered' },
    'cliffside': { x: 53, y: 55, discovery: 'discovered' },
    'forgotten-cemetery': { x: 56, y: 60, discovery: 'rumored' },
    'underground-crypt': { x: 56, y: 61, discovery: 'rumored' },
};

/** Main-quest objective types/targets, mapped from the bootstrap objective strings. */
const MAIN_QUEST_OBJECTIVE_TYPES = ['interact', 'explore', 'custom'] as const;
const MAIN_QUEST_OBJECTIVE_TARGETS = ['eldric-holloway', 'underground-crypt', 'tamasvie-murta'];

/** Quest clim sources granted on completion (the conditional rest rides in the description). */
const GUARANTEED_CLIM_SOURCES = new Set(['Eldric Holloway', "Adventurer's Association (Quest Success)"]);

// ═══════════════════════════════════════════════════════════════════════════
// BOOTSTRAP TYPES (typed view of docs/a-grave-mistake/a-grave-mistake-bootstrap.json)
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
    /** Printed conditional AP/RP formulas (the Necromancer's enemy-count scaling). */
    ap_rp_note?: string;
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
    items?: string[];
    knowledge?: string[];
    spirit_core_exp?: number;
    stat_block_ref?: string;
    stat_block?: BootstrapNpcStats | null;
    stat_block_note?: string;
    llm_bindable: boolean;
    quest?: { gives: string; terms: string; urgency: string };
    stats?: BootstrapNpcStats;
    encounter?: { scene: string; roster: string[]; ritual_timer?: string; does_not_attack_until?: string };
}

interface BootstrapBestiaryEntry {
    id: string;
    name: string;
    type: string;
    summary: string;
    stats: Record<string, unknown>;
    sub_stats: Record<string, number>;
    skills: Record<string, string>;
    equipment: string[];
    abilities: Array<{ name: string; cost: string | null; keywords: string[]; description: string }>;
    tactics: string;
    lyrian_keyword_refs: string[];
}

interface BootstrapSkillEncounter {
    id: string;
    name: string;
    type: string;
    description: string;
    event: {
        name: string;
        hp: Record<string, number | string>;
        hazard_counter: number;
        hazard_counter_special?: string;
        door_health?: string;
        cost?: string;
        keywords?: string;
        range?: string;
        requirement?: string;
        special?: string;
        turns: number;
        on_turn: string;
        on_fail: string;
        on_player_crit_fail: string;
        player_turn_rules: string;
        dc_guidance: { great_idea: number; average_idea: number; difficult_or_not_that_useful: number };
    };
    turns: Array<{ turn: number; description: string; suggested_actions: string[] }>;
    outcomes: { success: string; failure: string };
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
    skill_encounter?: BootstrapSkillEncounter;
    npcs: string[];
}

interface BootstrapClimEntry {
    source: string;
    clim: number;
    note?: string;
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
        advancement?: { exp_per_completing_character: number; interlude_points: number };
        clim_table?: BootstrapClimEntry[];
        max_clim_per_character?: number;
        story_awards?: string[];
    };
    linked_quest?: string;
}

interface AGraveMistakeBootstrap {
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

export interface SeedAGraveMistakeOptions {
    /** Override the bootstrap JSON location (default: docs/a-grave-mistake/a-grave-mistake-bootstrap.json). */
    bootstrapPath?: string;
    /** Party size for the skill-encounter event HP formulas. */
    partySize?: number;
    /** Emit per-phase progress to stderr (default true). */
    log?: boolean;
}

export interface SeedAGraveMistakeSummary {
    worldId: string;
    locationIds: string[];
    factionIds: string[];
    npcIds: string[];
    questIds: string[];
    encounterIds: string[];
    skillEncounterIds: string[];
    sceneIds: string[];
}

/**
 * Gargoyle Chase Event HP — bootstrap formula, verbatim: "6 + 2 * (players - 2)"
 * (module prints "6 (2 players, +2 per additional player)").
 */
export function gargoyleChaseEventHp(players: number): number {
    return 6 + 2 * (players - 2);
}

/**
 * Door Transcription Event HP — bootstrap formula, verbatim:
 * "3 + 2 * (players - 3)" (module prints "3 (3 players, +2 per additional player)").
 */
export function doorTranscriptionEventHp(players: number): number {
    return 3 + 2 * (players - 3);
}

/**
 * Seed the A Grave Mistake premade module. One unit of work (atomic): any
 * throw rolls the whole seed back. Idempotent — safe to re-run on the same DB.
 */
export async function seedAGraveMistake(
    dbPathOrDb?: string | Database.Database,
    options: SeedAGraveMistakeOptions = {},
): Promise<SeedAGraveMistakeSummary> {
    return seedAGraveMistakeIntoDb(resolveSeedDb(dbPathOrDb), options);
}

/**
 * Seed into an ALREADY-OPEN database — the scene_manage seed_module path.
 * Shares the CLI entry's exact idempotent body. No resolveSeedDb: the
 * caller's db is already open + migrated, and getDb() resolves to it for
 * every internal handler. The atomic() below JOINS the caller's unit of
 * work when one is open (one MCP tool call), so the seed commits or rolls
 * back with the enclosing call.
 */
export async function seedAGraveMistakeIntoDb(
    db: Database.Database,
    options: SeedAGraveMistakeOptions = {},
): Promise<SeedAGraveMistakeSummary> {
    const partySize = options.partySize ?? DEFAULT_PARTY_SIZE;
    const emitLog = options.log !== false;
    const log = (msg: string): void => {
        if (emitLog) process.stderr.write(`[seed-a-grave-mistake] ${msg}\n`);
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
        const skillEncounterIds = await seedSkillEncounters(db, boot, worldId, partySize, ctx, log);
        const questIds = seedQuests(db, boot, worldId, npcIdToCharId, ts, log);
        const sceneIds = seedScenes(db, boot, worldId, npcIdToCharId, ts, log);

        const summary: SeedAGraveMistakeSummary = {
            worldId,
            locationIds,
            factionIds,
            npcIds: boot.npcs.map(npc => npcIdToCharId.get(npc.id)!),
            questIds,
            encounterIds,
            skillEncounterIds,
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
        const candidate = join(here, up, 'docs', 'a-grave-mistake', 'a-grave-mistake-bootstrap.json');
        if (existsSync(candidate)) return candidate;
    }
    throw new Error(`A Grave Mistake bootstrap not found near ${here} (expected docs/a-grave-mistake/a-grave-mistake-bootstrap.json)`);
}

function seedTimestamp(boot: AGraveMistakeBootstrap): string {
    return new Date(`${boot.generated_at}T00:00:00.000Z`).toISOString();
}

function loadAndValidateBootstrap(
    options: SeedAGraveMistakeOptions,
    log: (msg: string) => void,
): AGraveMistakeBootstrap {
    const path = resolveBootstrapPath(options.bootstrapPath);
    const boot = JSON.parse(readFileSync(path, 'utf-8')) as AGraveMistakeBootstrap;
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
        ['locations', boot.locations.length, 4],
        ['factions', boot.factions.length, 4],
        ['npcs', boot.npcs.length, 4],
        ['bestiary', boot.bestiary.length, 9],
        ['scenes', boot.scenes.length, 8],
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

    // SPEC step 5 (fort-caen pattern): every bestiary entry mirrors a
    // LYRIAN_ENEMY_PRESETS entry with the matching sourceId.
    for (const entry of boot.bestiary) {
        const preset = getLyrianEnemyPreset(entry.id);
        if (!preset || preset.sourceId !== entry.id) {
            throw new Error(`No LYRIAN_ENEMY_PRESETS entry mirrors bestiary "${entry.id}"`);
        }
    }
    const horde = getLyrianEncounterPreset('crypt_undead_horde');
    if (!horde || horde.sourceSceneId !== 'scene-5-the-crypt-door') {
        throw new Error('crypt_undead_horde preset missing or not bound to scene-5');
    }
    const ritual = getLyrianEncounterPreset('necromancer_ritual');
    if (!ritual || ritual.sourceSceneId !== 'scene-7-the-necromancer') {
        throw new Error('necromancer_ritual preset missing or not bound to scene-7');
    }

    // Keyword cross-refs resolve against the v0.13.3 catalog; module-only
    // keyword strings are kept verbatim with the mapping noted.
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
    if (worldRepo.findById(A_GRAVE_MISTAKE_WORLD_ID)) {
        log(`world ${A_GRAVE_MISTAKE_WORLD_ID}: skipped`);
        return A_GRAVE_MISTAKE_WORLD_ID;
    }
    worldRepo.create({
        id: A_GRAVE_MISTAKE_WORLD_ID,
        name: WORLD_NAME,
        seed: 'a-grave-mistake',
        width: WORLD_WIDTH,
        height: WORLD_HEIGHT,
        createdAt: ts,
        updatedAt: ts,
    });
    log(`world ${A_GRAVE_MISTAKE_WORLD_ID}: created (${WORLD_NAME} ${WORLD_WIDTH}x${WORLD_HEIGHT})`);
    return A_GRAVE_MISTAKE_WORLD_ID;
}

function seedLocations(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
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
    return `Printed type: ${stats.type}. ` +
        `Printed block: HP ${stats.hp}, AP ${stats.ap}, RP ${stats.rp}, Mana ${stats.mana}, ` +
        `Init ${stats.initiative}, Dodge ${stats.dodge}, Guard ${stats.guard}. ` +
        `Light attack: ${stats.light_attack}. Heavy attack: ${stats.heavy_attack}.` +
        `${stats.ap_rp_note ? ` ${stats.ap_rp_note}` : ''} ` +
        `Equipment: ${(stats.equipment ?? []).join(', ')}. Abilities: ${(stats.abilities ?? []).join(', ')}.`;
}

function buildNpcBehavior(npc: BootstrapNpc): string {
    const parts = [`${npc.role}. ${npc.summary}`];
    if (npc.appearance) parts.push(`Appearance: ${npc.appearance}`);
    if (npc.spirit_core_exp !== undefined) parts.push(`Spirit Core: ${npc.spirit_core_exp} EXP.`);
    if (npc.items?.length) parts.push(`Items: ${npc.items.join('; ')}.`);
    if (npc.knowledge?.length) parts.push(`Knows: ${npc.knowledge.join(' | ')}`);
    if (npc.quest) parts.push(`Quest (${npc.quest.gives}): ${npc.quest.terms}`);
    const stats = npc.stats ?? npc.stat_block ?? null;
    if (stats) {
        parts.push(printedBlockText(stats));
        if (npc.encounter?.does_not_attack_until) parts.push(`Does not attack until: ${npc.encounter.does_not_attack_until}`);
        if (npc.encounter?.ritual_timer) parts.push(`Ritual timer: ${npc.encounter.ritual_timer}`);
    }
    return parts.join('\n');
}

function buildNpcCharacter(npc: BootstrapNpc, charId: string, boot: AGraveMistakeBootstrap, ts: string): Record<string, unknown> {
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
        // Profile-only NPCs (Eldric, Liliana, Lizbeth): the module prints no
        // numeric stat block (Eldric uses the Brute template when brought
        // along). 20 = the engine HP floor (20 + 0×Toughness).
        hp: 20,
        maxHp: 20,
        createdAt: ts,
        updatedAt: ts,
    };
    if (stats) {
        // Tamasvie Murta: the exact printed Necromancer block (see header note).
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
        // Printed types: "Elite Humanoid" → heroic; "Boss …" → boss; else grunt.
        character.unitTier = stats.type.startsWith('Boss')
            ? 'boss'
            : stats.type.startsWith('Elite') || stats.type.startsWith('Heroic')
                ? 'heroic'
                : 'grunt';
    }
    return character;
}

function seedNpcs(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
    ts: string,
    log: (msg: string) => void,
): Map<string, string> {
    const charRepo = new CharacterRepository(db);
    const npcIdToCharId = new Map<string, string>();
    for (const npc of boot.npcs) {
        const charId = NPC_CHARACTER_IDS[npc.id] ?? `a-grave-mistake-npc-${npc.id}`;
        let existing = charRepo.findById(charId);
        if (!existing) {
            // Bastion lesson: look up by exact name + type before creating —
            // no duplicate NPCs.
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
    const weaknessText = npc.id === 'eldric-holloway'
        ? "Stubbornness about the woods' safety blinds him to the disturbances (he comes home very late and tired and never sees them)."
        : npc.id === 'liliana-holloway'
            ? 'Frightened of the monsters lurking in the woods and hurt that her father is not taking her seriously.'
            : npc.weaknesses;
    const summaryText = npc.id === 'liliana-holloway'
        ? "The woodcutter's only beloved daughter — a bright and cheerful seven-year-old who wrote to the Adventurer's Guild hoping adventurers would convince her father that the disturbances are very much real."
        : npc.id === 'eldric-holloway'
            ? "A woodcutter who lives with his daughter on the outskirts of town near the woods. Initially skeptical of the party's arrival, he welcomes them in, offers drinks, and explains the rumors away as his daughter's wild imagination."
            : npc.summary;
    const roleText = npc.id === 'liliana-holloway'
        ? "The Daughter; anonymous 'L.H.' sender of the Letter of Investigation"
        : npc.role;
    const secrets: Array<{ content: string; importance: AgentSecretImportance }> = [
        { content: `Role: ${roleText}. ${summaryText}`, importance: 'high' },
        { content: `Personality: ${npc.personality}`, importance: 'high' },
        { content: `Goals: ${npc.goals}`, importance: 'high' },
        { content: `Weaknesses: ${weaknessText}`, importance: 'medium' },
        { content: `Voice cues: ${npc.voice_cues.join('; ')}`, importance: 'medium' },
    ];
    if (npc.quest) {
        secrets.push({
            content: `Quest (${npc.quest.gives}): ${npc.quest.terms} Urgency: ${npc.quest.urgency}`,
            importance: 'high',
        });
    }
    if (npc.id === 'eldric-holloway' && npc.items?.length) {
        secrets.push({
            content: `Keeps his Woodcutter's Axe and Oil Lamp in his drawer (willing to lend them in an emergency).`,
            importance: 'medium',
        });
    }
    if (npc.id === 'liliana-holloway') {
        secrets.push({
            content: 'Wrote the anonymous "L.H." letter asking the Guild to check on the strange noises and shadowy figures she keeps seeing at night. ' +
                'DO NOT blurt out future plot events — you are a frightened seven-year-old who just wants your dad to believe you.',
            importance: 'high',
        });
    }
    if (npc.id === 'tamasvie-murta') {
        // The climax prompt must encode the ritual timer, the Grave Guard
        // stance, the final concession, and the dying-words beat.
        secrets.push({
            content: 'Climax tactics: Grave Guard (2 gargoyles, 1 wight, 2 ghouls, 2 zombies) blocks the approach — she does not attack until the ' +
                'characters move within 15 ft. of her minions. The ritual takes 1d6+2 rounds (minimum 5); threatened, a flat 3. On completion ' +
                "Liliana's Divine Protection is removed and SHE must deal the killing blow. Persuaded (DC 15 Presence (Negotiation)): her final " +
                'concession — Liliana\'s safety if they let her go first and pretend none of this ever happened. If killed after persuasion: ' +
                '"Kari . . . you . . . forgive me."',
            importance: 'critical',
        });
        const stats = npc.stats ?? npc.stat_block;
        if (stats) secrets.push({ content: printedBlockText(stats), importance: 'high' });
    }
    return secrets;
}

async function seedAgentsAndSecrets(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
    npcIdToCharId: Map<string, string>,
    log: (msg: string) => void,
): Promise<void> {
    const charRepo = new CharacterRepository(db);
    const agentRepo = new AgentRepository(db);
    for (const npcId of LLM_BOUND_NPC_IDS) {
        const npc = boot.npcs.find(n => n.id === npcId);
        if (!npc || !npc.llm_bindable) continue;
        const charId = npcIdToCharId.get(npcId);
        if (!charId) throw new Error(`Missing character binding for npc "${npcId}"`);

        let agent = agentRepo.findByCharacterId(charId);
        if (!agent) {
            const sheet = charRepo.findById(charId);
            // P12.2 ladder: Tamasvie reason 7 → seasoned; the profile-only
            // NPCs (no stats) → reasonless tier.
            const model = resolveCharacterCompetency({ subStats: sheet?.subStats, spiritCore: 0 }).model;
            const res = await handleAgentCreate({
                action: 'create',
                characterId: charId,
                provider: AGENT_PROVIDER,
                model,
                // Tamasvie drives the scene-7 climax; Eldric and Liliana are
                // social NPCs.
                autoOnTurn: npcId === 'tamasvie-murta',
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
        hp: Number(entry.stats.hp),
        ap: Number(entry.stats.ap),
        rp: Number(entry.stats.rp),
        mana: Number(entry.stats.mana),
        initiative: String(entry.stats.initiative),
        dodge: String(entry.stats.dodge),
        guard: String(entry.stats.guard),
        lightAttack: String(entry.stats.light_attack),
        heavyAttack: String(entry.stats.heavy_attack),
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
    const strongWeak = [
        entry.stats.strong_against ? `Strong against: ${entry.stats.strong_against}` : '',
        entry.stats.weak_against ? `Weak against: ${entry.stats.weak_against}` : '',
    ].filter(Boolean).join('. ');
    const lines = [
        `Type (printed): ${entry.type}. Danger level (printed): ${printedDangerLevel(entry)}.`,
        `Tactics: ${preset.tactics}`,
        `Printed block (module verbatim): HP ${printed.hp}, AP ${printed.ap}, RP ${printed.rp}, Mana ${printed.mana}, ` +
            `Init ${printed.initiative}, Dodge ${printed.dodge}, Guard ${printed.guard}. ` +
            `Light attack: ${printed.lightAttack}. Heavy attack: ${printed.heavyAttack}.`,
        `Equipment: ${preset.equipment.join(', ')}`,
        `Abilities: ${preset.abilities.map(a => `${a.name}${a.cost ? ` (${a.cost})` : ''} — ${a.description}`).join(' | ')}`,
    ];
    if (strongWeak) lines.push(strongWeak);
    if (entry.stats.ap_rp_note) lines.push(String(entry.stats.ap_rp_note));
    if (refs) lines.push(`Keyword refs (v0.13.3): ${refs}`);
    return lines.join('\n');
}

/** Printed danger level from the bootstrap entry (F+/D+ have no engine enum). */
function printedDangerLevel(entry: BootstrapBestiaryEntry): string {
    // The module prints "Danger Level: X" per monster; the engine maps F+→F,
    // D+→D. Reconstruct the printed value from the entry id where it differs.
    const printedMap: Record<string, string> = {
        'ghoul': 'F+',
        'wight': 'F+',
        'wraith': 'D+',
    };
    return printedMap[entry.id] ?? entry.stats.danger_level_printed as string ?? presetDangerFallback(entry);
}

function presetDangerFallback(entry: BootstrapBestiaryEntry): string {
    const preset = getLyrianEnemyPreset(entry.id);
    return preset?.dangerLevel ?? 'F';
}

function seedBestiary(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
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
        charRepo.create({ ...base, behavior: buildBestiaryBehavior(preset, entry) } as any);
        log(`bestiary ${entry.name}: created (${charId}, ${preset.unitTier})`);
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — narrative notes, encounters, skill encounters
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

function buildSettlementNote(boot: AGraveMistakeBootstrap): NoteSpec {
    const s = boot.settlement;
    return {
        type: 'canonical_moment',
        content: [
            `${s.name} — ${s.summary}`,
            `Position: ${s.position}`,
            ...(s.garrison.length ? [`Garrison: ${s.garrison.join(', ')}`] : []),
            `Household & work: ${s.trade}`,
            ...s.events.map(e =>
                `\nEvent — ${e.name} (${e.timing})\nLore: ${e.lore}\n` +
                `Skill check: ${e.skill_check.lyrian_skill} (${e.skill_check.sub_stat}) DC ${e.skill_check.dc}`,
            ),
        ].join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['a-grave-mistake', 'settlement', 'a-grave-mistake:settlement'],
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
        tags: ['a-grave-mistake', 'faction', `a-grave-mistake:faction:${faction.id}`],
        entityId: faction.key_npc ? npcIdToCharId.get(faction.key_npc) : undefined,
        entityType: faction.key_npc ? 'npc' : undefined,
    };
}

function buildPlayerBriefNote(boot: AGraveMistakeBootstrap): NoteSpec {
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
        tags: ['a-grave-mistake', 'player-brief', 'a-grave-mistake:player-brief'],
    };
}

function buildDmBriefNote(boot: AGraveMistakeBootstrap): NoteSpec {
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
        tags: ['a-grave-mistake', 'dm-brief', 'a-grave-mistake:dm-brief'],
    };
}

async function seedNarrativeNotes(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
    npcIdToCharId: Map<string, string>,
    worldId: string,
    log: (msg: string) => void,
): Promise<string[]> {
    const mainQuest = boot.quests.find(q => q.status === 'main');
    const noteSpecs: Array<{ tag: string; spec: NoteSpec }> = [
        { tag: 'a-grave-mistake:settlement', spec: buildSettlementNote(boot) },
        ...boot.factions.map(faction => ({
            tag: `a-grave-mistake:faction:${faction.id}`,
            spec: buildFactionNote(faction, npcIdToCharId),
        })),
        { tag: 'a-grave-mistake:player-brief', spec: buildPlayerBriefNote(boot) },
        { tag: 'a-grave-mistake:dm-brief', spec: buildDmBriefNote(boot) },
        ...(mainQuest ? [{
            tag: 'a-grave-mistake:quest-dm-notes',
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
        const id = noteIdByTag.get(`a-grave-mistake:faction:${faction.id}`);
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
        const prefix = `encounter-a-grave-mistake-${presetId}-`;
        let encounterId = findEncounterIdByPrefix(db, prefix);
        if (encounterId) {
            log(`encounter ${presetId}: skipped (${encounterId})`);
        } else {
            await handleSpawnManage({
                action: 'spawn_lyrian_encounter',
                preset: presetId,
                seed: `a-grave-mistake-${presetId}`,
                partySize,
                partySpiritCore: preset.partySpiritCore,
                difficulty: preset.difficulty,
            }, ctx);
            encounterId = findEncounterIdByPrefix(db, prefix);
            if (!encounterId) {
                throw new Error(`spawn_lyrian_encounter produced no encounter row for "${presetId}"`);
            }
            // Keep pre-seeded encounter templates paused until the GM starts them
            // at the table, so they do not block rest_manage or pollute get_context
            // (and no stray active combat appears on Turn 0).
            new EncounterRepository(db).pause(encounterId);
            getCombatManager().delete(`${ctx.sessionId}:${encounterId}`);
            log(`encounter ${presetId}: created (${encounterId}, paused)`);
        }
        encounterIds.push(encounterId);
    }
    return encounterIds;
}

function partySlots(encounterId: string, partySize: number): Array<{ id: string; name: string; unitTier: LyrianUnitTier; initiativeBonus: number }> {
    // Seeded with party-size placeholder slots — the GM runs the skill
    // encounter with the real party; the persisted state is editable via
    // skill_manage. The Event HP scales with options.partySize.
    return Array.from({ length: partySize }, (_, i) => ({
        id: `${encounterId}-pc-${i + 1}`,
        name: `Player Character ${i + 1}`,
        unitTier: 'pc' as LyrianUnitTier,
        initiativeBonus: 0,
    }));
}

function skillEncounterEventHp(se: BootstrapSkillEncounter, partySize: number): number {
    // Gargoyle Chase: "6 + 2 * (players - 2)"; Door Transcription:
    // "3 + 2 * (players - 3)" (module-printed base player counts).
    return se.id === 'gargoyle-chase'
        ? gargoyleChaseEventHp(partySize)
        : doorTranscriptionEventHp(partySize);
}

function buildSkillEncounterDescription(se: BootstrapSkillEncounter, partySize: number): string {
    const turns = se.turns.length
        ? `Turns:\n${se.turns.map(t => `Turn ${t.turn}: ${t.description} Suggested actions: ${t.suggested_actions.join('; ')}`).join('\n')}`
        : '';
    const hpFormula = typeof se.event.hp.formula === 'string' ? se.event.hp.formula : '';
    const lines = [
        se.description,
        `Event HP: ${skillEncounterEventHp(se, partySize)} (formula "${hpFormula}" at ${partySize} players). ` +
            `Hazard Counter ${se.event.hazard_counter}.` +
            `${se.event.hazard_counter_special ? ` ${se.event.hazard_counter_special}` : ''} ` +
            `The encounter runs ${se.event.turns} turns.`,
        `Player turn rules: ${se.event.player_turn_rules}`,
        `DC guidance: great idea ${se.event.dc_guidance.great_idea} / average ${se.event.dc_guidance.average_idea} / ` +
            `difficult or not that useful ${se.event.dc_guidance.difficult_or_not_that_useful} ` +
            `(GM sets per idea quality; ${se.event.dc_guidance.average_idea} seeded).`,
    ];
    // Door Transcription extras (module-printed event shape).
    if (se.event.cost) lines.push(`Cost: ${se.event.cost}. Range: ${se.event.range ?? '-'}. Requirement: ${se.event.requirement ?? '-'}.`);
    if (se.event.door_health) lines.push(`Door Health: ${se.event.door_health}.`);
    if (se.event.special) lines.push(`Special: ${se.event.special}`);
    if (turns) lines.push(turns);
    lines.push(`Success: ${se.outcomes.success}`);
    lines.push(`Failure: ${se.outcomes.failure}`);
    return lines.join('\n\n');
}

async function seedSkillEncounters(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
    worldId: string,
    partySize: number,
    ctx: SessionContext,
    log: (msg: string) => void,
): Promise<string[]> {
    const skillRepo = new SkillEncounterRepository(db);
    const skillEncounterIds: string[] = [];
    for (const sceneId of SKILL_ENCOUNTER_SCENE_IDS) {
        const scene = boot.scenes.find(s => s.id === sceneId);
        const se = scene?.skill_encounter;
        if (!scene || !se) throw new Error(`Scene "${sceneId}" carries no skill_encounter block`);
        skillEncounterIds.push(se.id);
        if (skillRepo.getSkillEncounter(se.id)) {
            log(`skill encounter ${se.id}: skipped`);
            continue;
        }
        await handleSkillManage({
            action: 'encounter_create',
            encounterId: se.id,
            name: se.name,
            worldId,
            description: `${buildSkillEncounterDescription(se, partySize)}\n\n` +
                // Turn-0 guard: the GM must not run the encounter before its scene.
                `Scene-specific template: do not start until its scene is reached ` +
                `(Scene ${scene.order}: ${scene.name}).`,
            participants: partySlots(se.id, partySize),
            events: [{
                id: se.id,
                name: se.event.name,
                hp: skillEncounterEventHp(se, partySize),
                hazardCounter: se.event.hazard_counter,
                // dc_guidance: great/average/difficult — the GM sets the real
                // DC per idea quality; average_idea is the seeded default.
                dc: se.event.dc_guidance.average_idea,
                description: se.description,
                onTurn: se.event.on_turn,
                onFail: se.event.on_fail,
                onCritFail: se.event.on_player_crit_fail,
                // Mechanical form of "On Player Crit Fail: Reduce the Hazard Counter by 1."
                onCritFailHazardReduction: 1,
            }],
            seed: `a-grave-mistake-${se.id}`,
        }, ctx);
        if (!skillRepo.getSkillEncounter(se.id)) {
            throw new Error(`skill_manage encounter_create produced no record "${se.id}"`);
        }
        // Turn-0 guard: keep the template paused until the GM reaches its
        // scene (mirrors the combat-encounter pause); the first engine write
        // re-derives status from the Events.
        skillRepo.pauseSkillEncounter(se.id);
        log(`skill encounter ${se.id}: created (paused; HP ${skillEncounterEventHp(se, partySize)}, hazard ${se.event.hazard_counter})`);
    }
    return skillEncounterIds;
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASES — quests, scenes
// ═══════════════════════════════════════════════════════════════════════════

const MAIN_QUEST_PLAYER_OBJECTIVES = [
    'Speak with Eldric Holloway at the Woodcutter\'s House and verify the rumors.',
    'Investigate the disturbances and uncover their source.',
    'Neutralize any threat endangering the household or nearby villages.',
] as const;

function buildMainQuestDescription(quest: BootstrapQuest, giverName: string | undefined): string {
    return [
        "The Adventurer's Guild (Westria Star Branch) commissions the party after an anonymous letter signed 'L.H.': investigate the eerie disturbances near the Woodcutter's House between Rinka and Pinetree. Speak with Eldric Holloway, verify the rumors, and neutralize any threat endangering the area.",
        '',
        `Commissioned by: ${giverName ?? quest.giver}. Report findings upon completion.`,
    ].join('\n');
}

function buildMainQuestDmNote(quest: BootstrapQuest, giverName: string | undefined): NoteSpec {
    const r = quest.rewards ?? {};
    const lines = [
        `${quest.name} — DM Reward & Scene Notes`,
        `Scene order: ${quest.scenes.join(' → ')}.`,
        'Reward table (module, as printed):',
    ];
    if (r.advancement) {
        lines.push(`- Advancement: ${r.advancement.exp_per_completing_character} EXP + ${r.advancement.interlude_points} Interlude Point ` +
            'per character that participates and finishes the episode.');
    }
    for (const entry of r.clim_table ?? []) {
        lines.push(`- ${entry.source}: ${entry.clim} Clim${entry.note ? ` (${entry.note})` : ''}.`);
    }
    if (r.max_clim_per_character !== undefined) {
        lines.push(`- Maximum: ${r.max_clim_per_character} Clim total each (split among the party; mundane items not duplicated; NHC sources included).`);
    }
    if (r.story_awards?.length) {
        lines.push(`- Story awards: ${r.story_awards.join(', ')}.`);
    }
    lines.push(`Giver: ${giverName ?? quest.giver}.`);
    return {
        type: 'canonical_moment',
        content: lines.join('\n'),
        metadata: {},
        visibility: 'dm_only',
        tags: ['a-grave-mistake', 'quest-dm-notes', 'a-grave-mistake:quest-dm-notes'],
    };
}

function buildBackgroundQuestDescription(quest: BootstrapQuest): string {
    return [
        quest.summary,
        '',
        `Background thread — linked quest: ${quest.linked_quest} (resolving it sets this thread in motion).`,
        `Scenes: ${quest.scenes.join(' → ')}.`,
    ].join('\n');
}

function seedQuests(
    db: Database.Database,
    boot: AGraveMistakeBootstrap,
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
        // rewards are flat: experience = the completion grant (200 EXP),
        // clim = the guaranteed sources (Eldric 100 + Association 250 = 350;
        // the Necromancer-Captured 250 and the item conversions are
        // conditional), interludePoints = the module grant. The full
        // conditional table (max 1,000 Clim each, story awards, Heira Morta
        // sell-or-keep) rides in the description.
        const guaranteedClim = (r.clim_table ?? [])
            .filter(entry => GUARANTEED_CLIM_SOURCES.has(entry.source))
            .reduce((sum, entry) => sum + entry.clim, 0);
        const record: Quest = {
            id: quest.id,
            worldId,
            name: quest.name,
            description: isMain
                ? buildMainQuestDescription(quest, giverName)
                : buildBackgroundQuestDescription(quest),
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
                : quest.id === 'quest-cult-of-heira'
                    ? [{
                        id: 'quest-cult-of-heira-obj-1',
                        description: 'Trace the Cult of Heira\'s designs on Northi — Tamasvie\'s undead army and the House Eckhart killing (Ending C: Darkness Descends).',
                        type: 'custom' as const,
                        target: 'cult-of-heira',
                        required: 1,
                        current: 0,
                        completed: false,
                    }]
                    : [],
            rewards: {
                experience: r.advancement?.exp_per_completing_character ?? 0,
                clim: guaranteedClim,
                items: [],
                interludePoints: r.advancement?.interlude_points ?? 0,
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
 * slices never leak hidden monsters, puzzle answers, or future beats.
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
    'scene-1-arrival-strange-hauntings': {
        openingNarration: "Midday at the woodcutter's house on the pine forest outskirts between Rinka and Pinetree. Bright light filters through the pines; dappled shadows on mossy ground; the fresh scent of earth and pine sap; distant bird songs and fox howls. Wisps of smoke drift lazily from the stone chimney.",
        hook: "The woodcutter's house: midday arrival at a quiet home in the pines.",
    },
    'scene-2-continuing-the-investigation': {
        hook: 'The grounds beyond the house: follow what lies in the woods toward the cliffside.',
    },
    'scene-3-the-kidnapping': {
        roadmapTitle: 'A Sudden Turn',
        hook: "Back at the woodcutter's house: the quiet midday is shattered.",
    },
    'scene-4-the-forgotten-cemetery': {
        roadmapTitle: 'Below the Cliffside',
        roadmapPlaceLabel: 'Lower Path',
        hook: 'At the foot of the cliff: mist, silence, and old stone await.',
    },
    'scene-5-the-crypt-door': {
        roadmapTitle: 'The Sealed Entrance',
        roadmapPlaceLabel: 'Old Grounds',
        hook: 'The entrance beyond the mist: sealed parchment bars the way ahead.',
    },
    'scene-6-the-underground-crypt': {
        roadmapTitle: 'Beneath the Stones',
        roadmapPlaceLabel: 'Below Ground',
        hook: 'Down the stairs: green flame lights ancient stone halls.',
    },
    'scene-7-the-necromancer': {
        roadmapTitle: 'The Source',
        roadmapPlaceLabel: 'Inner Chamber',
        openingNarration: 'The chamber ahead falls eerily still beneath the green sconces. Shadows shift among the stone pillars as a hooded figure stands beside the raised platform.',
        hook: 'The inner chamber: confront whoever is behind the disturbances.',
    },
    'scene-8-episode-end': {
        roadmapTitle: 'Epilogue',
        hook: "Back at the woodcutter's house: resolve the aftermath and claim rewards.",
        sealed: {
            rewards: {
                id: 'episode-rewards',
                label: 'Episode rewards',
                teaser: 'Advancement for the finishing characters, the Clim conversion table, and story awards.',
            },
        },
    },
};

const SCENE_ASSETS: Record<string, Array<Record<string, unknown>>> = {
    'scene-1-arrival-strange-hauntings': [
        {
            id: 'agm-handout-lyrian-peninsula-map',
            module: 'a-grave-mistake',
            name: 'Player Handout 1: The Lyrian Peninsula Map',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'Adventure start, orientation before reaching Rinka.',
            contextForLlm: "Regional map of the Lyrian Peninsula showing Rinka, Pinetree, and the road west to the woodcutter's house.",
        },
        {
            id: 'agm-handout-letter-of-investigation',
            module: 'a-grave-mistake',
            name: 'Player Handout 2: The Letter Of Investigation',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'Session start, when the party reviews their guild commission.',
            contextForLlm: "Letter from Guild Commissioner Lizbeth W. Blanche commissioning the investigation of disturbances at the Woodcutter's House.",
        },
    ],
    'scene-3-the-kidnapping': [
        {
            id: 'agm-token-gargoyle',
            module: 'a-grave-mistake',
            name: 'Gargoyle (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'ONLY once the winged creature visibly bursts out of the house (or if a PC passed Perception DC 25 and Common Knowledge DC 15).',
            contextForLlm: 'Winged stone-skinned Gargoyle creature token art.',
        },
    ],
    'scene-4-the-forgotten-cemetery': [
        {
            id: 'agm-map-forgotten-cemetery',
            module: 'a-grave-mistake',
            name: 'Appendix 2: The Forgotten Cemetery (battle map)',
            kind: 'battle_map',
            audience: 'player',
            triggerHint: 'When the party enters the Forgotten Cemetery.',
            contextForLlm: 'Unlabeled 75x75 ft cemetery battle map — crumbling tombstones, mist, skeletal trees, and a lone entrance at the far end.',
        },
        {
            id: 'agm-handout-inscription-journal',
            module: 'a-grave-mistake',
            name: 'Player Handout 3: The Inscription Journal',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'ONLY after the party searches the skeletal remains beside the entrance.',
            contextForLlm: 'Weathered journal found beside the skeletal remains; contains notes on an ancient inscription.',
        },
    ],
    'scene-5-the-crypt-door': [
        {
            id: 'agm-handout-locking-seal',
            module: 'a-grave-mistake',
            name: 'Player Handout 4: The Locking Seal (The Black Diadem)',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'When the party examines the parchment sealing the door.',
            contextForLlm: 'Parchment seal affixed over the wooden door, bearing a magical binding symbol.',
        },
        {
            id: 'agm-handout-ancient-demonic-script',
            module: 'a-grave-mistake',
            name: 'Ancient Demonic Script',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'When the party closely inspects the script on the door seal.',
            contextForLlm: 'Image showing the ominous ancient script etched onto the parchment seal.',
        },
        {
            id: 'agm-token-skeleton',
            module: 'a-grave-mistake',
            name: 'Skeleton (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'When the Skeleton appears in combat.',
            contextForLlm: 'Skeleton token art from the website bestiary.',
        },
        {
            id: 'agm-token-zombie',
            module: 'a-grave-mistake',
            name: 'Zombie (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'When the Zombie appears in combat.',
            contextForLlm: 'Zombie token art from the website bestiary.',
        },
        {
            id: 'agm-token-ghoul',
            module: 'a-grave-mistake',
            name: 'Ghoul (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'When the Ghoul appears in combat.',
            contextForLlm: 'Ghoul token art from the website bestiary.',
        },
        {
            id: 'agm-token-wight',
            module: 'a-grave-mistake',
            name: 'Wight (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'When the Wight appears in combat.',
            contextForLlm: 'Wight token art from the website bestiary.',
        },
    ],
    'scene-6-the-underground-crypt': [
        {
            id: 'agm-map-underground-crypt',
            module: 'a-grave-mistake',
            name: 'Appendix 3: The Underground Crypt (battle map)',
            kind: 'battle_map',
            audience: 'player',
            triggerHint: 'When the party descends into the Underground Crypt.',
            contextForLlm: 'Unlabeled 75x100x30 ft underground crypt battle map with pillars, green-flame sconces, side table, raised platform, and far wall statue.',
        },
        {
            id: 'agm-map-underground-crypt-labeled',
            module: 'a-grave-mistake',
            name: "Underground Crypt Labeled (GM's Guide placement)",
            kind: 'battle_map',
            audience: 'gm_only',
            source: 'assets/a-grave-mistake/Underground Crypt Labeled.png',
        },
    ],
    'scene-7-the-necromancer': [
        {
            id: 'agm-token-brute',
            module: 'a-grave-mistake',
            name: 'Brute (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'Only if a Brute companion joins combat.',
            contextForLlm: 'Brute token art from the website bestiary.',
        },
        {
            id: 'agm-token-necromancer',
            module: 'a-grave-mistake',
            name: 'Necromancer (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'When the Necromancer confronts the party.',
            contextForLlm: 'Necromancer token art from the website bestiary.',
        },
        {
            id: 'agm-token-skeletal-monstrosity',
            module: 'a-grave-mistake',
            name: 'Skeletal Monstrosity (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'ONLY if the Skeletal Monstrosity is actually summoned.',
            contextForLlm: 'Skeletal Monstrosity token art from the website bestiary.',
        },
        {
            id: 'agm-token-wraith',
            module: 'a-grave-mistake',
            name: 'Wraith (website monster image)',
            kind: 'token',
            audience: 'player',
            triggerHint: 'ONLY if a Wraith actually appears.',
            contextForLlm: 'Wraith token art from the website bestiary.',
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
    // Verbatim module data (fort-caen pattern): per-check DCs, beats,
    // dmNotes, combat rosters, branching outcomes — conventional sealed keys,
    // masked until revealed by name. Loot + rewards ride P1 sealed entries.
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
            name: se.name,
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
    boot: AGraveMistakeBootstrap,
    worldId: string,
    npcIdToCharId: Map<string, string>,
    ts: string,
    log: (msg: string) => void,
): string[] {
    const sceneRepo = new SceneRepository(db);
    const locationNameById = new Map(boot.locations.map(l => [l.id, l.name]));
    // The settlement (hub) is a valid scene location too.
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
            // Module background year 726; the Letter of Investigation prints
            // "Junio 04, 1730 P.W." (module-internal inconsistency, kept).
            whenLabel: 'Year 726 (module background; the Letter prints 1730 P.W.)',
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

export interface ParsedSeedAGraveMistakeArgs {
    dbPath?: string;
    partySize?: number;
    bootstrapPath?: string;
}

export function parseSeedAGraveMistakeArgs(args: string[]): ParsedSeedAGraveMistakeArgs {
    return {
        dbPath: readStringArg(args, '--db-path') ?? readStringArg(args, '--db'),
        partySize: readIntArg(args, '--party-size'),
        bootstrapPath: readStringArg(args, '--bootstrap'),
    };
}

async function main(): Promise<void> {
    const parsed = parseSeedAGraveMistakeArgs(process.argv.slice(2));
    const summary = await seedAGraveMistake(parsed.dbPath, {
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
            `[seed-a-grave-mistake] FATAL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
        );
        process.exitCode = 1;
    });
}