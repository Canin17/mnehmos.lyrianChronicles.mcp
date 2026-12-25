import type { ToolContract, ToolCategory, ToolMetadata } from '../tool-metadata.js';

interface ToolDescriptor {
    shortDescription: string;
    category: ToolCategory;
    keywords: string[];
    capabilities: string[];
    contextAware?: boolean;
    estimatedTokenCost?: ToolMetadata['estimatedTokenCost'];
    deferLoading?: boolean;
}

/**
 * One authoritative descriptor table used only while constructing contracts.
 * The registry never maintains a parallel category/keyword/capability map.
 *
 * `shortDescription` is what MCP `tools/list` advertises (~100-250 chars).
 * Full workflows, rule math, and Discord payload guides stay on each tool's
 * `description` and are returned on demand by `load_tool_schema`.
 */
const TOOL_DESCRIPTORS: Readonly<Record<string, ToolDescriptor>> = {
    secret_manage: {
        shortDescription: 'Manage DM secrets, reveal conditions, and spoiler leak checks. Never reveal secretDescription to players. Actions: create, get, list, update, delete, reveal, check_conditions, get_context, check_leaks.',
        category: 'secret',
        keywords: ['secret', 'dm', 'hidden', 'mystery', 'reveal', 'clue'],
        capabilities: ['Create/manage DM secrets', 'Reveal conditions', 'Leak detection'],
    },
    rest_manage: {
        shortDescription: 'Manage Lyrian 8h rests, eat-for-mana, and daily sustenance/starvation (blocked in active combat). Actions: rest, eat, advance_day, long, short.',
        category: 'rest',
        keywords: ['rest', 'long', 'short', 'heal', 'recovery', 'eat', 'advance_day', 'starvation'],
        capabilities: ['Lyrian 8h Rest processing (accommodation healing × effective Toughness, one Rest Action, eat-for-mana reset, EXP spend window)', 'HP restoration', 'Lyrian Food Mana Recovery (eat-for-mana, P9.2)', 'Lyrian starvation ladder + advance_day progression (40 food units or a ration per day)'],
    },
    concentration_manage: {
        shortDescription: 'Manage Lyrian concentration (max 1 per character, 0 AP drop/swap, lost when Downed; damage does not break it). Actions: check_save, break, get, check_duration, check_auto.',
        category: 'concentration',
        keywords: ['concentration', 'spell', 'save', 'break', 'maintain', 'lyrian concentration', 'downed', 'concentration save'],
        capabilities: ['Concentration checks', 'Break concentration', 'Duration tracking', 'Lyrian Concentration (P7.4: max 1 per character, 0 AP drop/swap, NO CON save on damage, Downed loses it)'],
    },
    narrative_manage: {
        shortDescription: 'Manage campaign narrative notes (plot threads, canonical moments, NPC voice, foreshadowing, session logs). Prefer batch_add for multiple notes. Actions: add, batch_add, search, update, get, delete, get_context.',
        category: 'narrative',
        keywords: ['narrative', 'story', 'note', 'journal', 'log'],
        capabilities: ['Story notes', 'Search history', 'Context retrieval'],
    },
    scroll_manage: {
        shortDescription: 'Manage single-use Lyrian Talismans and spell scroll records. Actions: create_talisman, inspect_talisman, activate_talisman, use, create, identify, get_dc, get, check.',
        category: 'scroll',
        keywords: ['scroll', 'spell', 'use', 'create', 'identify', 'talisman', 'single_use', 'consumable'],
        capabilities: ['Lyrian Talismans (P7.5: catalog + custom talismans, AP/RP activation costs, single-use consumption)', 'Spell scroll records'],
    },
    character_manage: {
        shortDescription: 'Manage Lyrian characters, progression (EXP/Spirit Core, classes, breakthroughs, skills, Astra corruption), tokens, portable export/import, and Discord sheets. For new PCs use creation_start (not create); to show a sheet in Discord use discord_sheet (not get). Call load_tool_schema for full workflow.',
        category: 'character',
        keywords: ['character', 'pc', 'npc', 'create', 'update', 'stats', 'level', 'spell', 'spells', 'prepare', 'prepared', 'spellbook', 'cantrip', 'slots', 'unlock', 'unlock_class', 'unlock_class_ability', 'class track', 'class ladder', 'mastered', 'lyrian progression', 'buy_breakthrough', 'breakthrough', 'finalize_creation', 'creation pool', 'add_xp', 'exp', 'spirit core', 'stored exp', 'skybound', 'skybound trial', 'allocate_skills', 'skill points', 'allocate', 'expertise', 'expertises', 'grant_elemental_mastery', 'elemental mastery', 'elemental', 'mastery', 'astra', 'astra corruption', 'discord_sheet', 'discord sheet', 'sheet payload', 'components v2', 'wizard', 'creation wizard', 'discord wizard', 'character creation wizard', 'wizard_options', 'wizard_submit', 'discord_wizard', 'create_wizard', 'char_wizard', 'submit_wizard', 'create_from_wizard', 'demon clan', 'clan', 'subrace', 'export_character', 'import_character', 'export_aschar', 'import_aschar', 'aschar', 'clio', 'angelssword', 'export', 'import', 'snapshot', 'portable character', 'backup', 'restore', 'carry character', 'cross-campaign', 'owner', 'player', 'discord player', 'ownerDiscordId', 'ownerDiscordName', 'player tracking', 'set_token', 'clear_token', 'token visuals', 'token image', 'token color', 'token label', 'update_token', 'token_set', 'delete_token', 'remove_token', 'tokenImageUrl', 'tokenColor', 'tokenLabel', 'discord token'],
        capabilities: ['CRUD characters', 'Character token visual CRUD (set_token/clear_token: character row + matching active encounter token sync via CombatManager + encounter row; per-field clear)', 'Stats management', 'Lyrian class unlock (IP/EP + EXP, key-ability refunds, requirements, Spirit Core cap)', 'Lyrian class ladder steps (7-step ladder, passive picks, duplicate refunds, mastery)', 'Lyrian breakthrough purchases (creation pool vs normal EXP, repeatable ranks, escalating Primary Stat Training cost, linked ability grants)', 'Character-creation finalization (leftover creation pool removal)', 'Lyrian EXP gain with 9999 Spirit Core cap + stored-EXP overflow (max 1000)', 'Skybound Trial completion (helper 10000 SC limit, stored-EXP release, uncapped spending & skill caps)', 'Lyrian skill point & expertise allocation (1 skill pt = 2 expertise pts; P3.4 caps at Spirit Core/Skybound + P3.3 artisan domains)', 'Elemental mastery grants (9 canon elements, idempotent; channeling weapons + minor elemental effects)', 'Lyrian Astra Corruption evaluation (P9.3: area-level exposure, stage 0-7 persistence, stage-7 Fiend marker)', 'Discord character-sheet payload (legacy 9-tab embeds + Components V2 5-tab sheet matching sheet.html with portrait thumbnail, breakthroughs, proficiencies, expertises, elemental DR, and Export .aschar.json button)', 'Bidirectional Clio website .aschar.json bridge (export_aschar / import_aschar for clio.angelssword.com/characterbuilder/vault.html with audit warnings and Tier-2 vaultId/mcpCharacterId hooks)', 'Portable character export (versioned JSON snapshot: persisted row + class tracks + breakthroughs + inventory with item definitions)', 'Portable character import (all-or-nothing; recreates missing item templates; new_id/error collision policy; newName override)', 'Optional Discord player/owner tracking (ownerDiscordId/ownerDiscordName on create/update; carried by export/import; Player tag in the Discord sheet footer)', 'Interactive Discord character creation wizard (CW-A1: discord_wizard opens the CHARACTER_WIZARD_JSON options payload; wizard_options reads the compact zero-description catalog; wizard_submit runs creation + class unlocks + ladder steps in one unit of work and returns the live 9-tab CHARACTER_SHEET_JSON sheet)', 'Demon clans as sub-races (create/update/wizard_submit accept race.clans — Aerial Mages / Magical Artillery / Saboteurs — in subrace/ancestry, case/slug-insensitive; the canonical slug persists and the sheet renders Demon (Saboteurs))'],
    },
    party_manage: {
        shortDescription: 'Manage adventuring parties, members, Lyrian meta roles, arc phases, and world-map party position. Actions: create, get, list, update, delete, add_member, remove_member, update_member, set_leader, set_active, get_members, assign_role, set_arc_phase, get_arc_phase, get_context, get_unassigned, move, get_position, get_in_region.',
        category: 'party',
        keywords: ['party', 'group', 'member', 'leader', 'formation', 'lyrian role', 'arc phase'],
        capabilities: ['Party management', 'Member operations', 'Lyrian meta roles (captain, quartermaster, information_officer, historian, ...) with duties', 'Episodic arc phase tracking (interlude grants IP/EP)'],
    },
    item_manage: {
        shortDescription: 'Manage item templates and read/materialize pinned Lyrian v0.13.3 catalog items. Actions: create, get, list, search, update, delete, catalog_search, catalog_get, materialize.',
        category: 'inventory',
        keywords: ['item', 'weapon', 'armor', 'gear', 'equipment', 'create'],
        capabilities: ['Item templates', 'CRUD items', 'Item search'],
    },
    inventory_manage: {
        shortDescription: 'Manage character inventories, equipped items, Lyrian storage zones (combat/pack/mount/airship), and Burden. Use transfer for handoffs (not give). Actions: give, remove, transfer, use, extinguish, equip, unequip, get, get_detailed, move_zone.',
        category: 'inventory',
        keywords: ['inventory', 'give', 'take', 'equip', 'use', 'transfer', 'move_zone', 'store', 'retrieve', 'burden'],
        capabilities: ['Give/take items', 'Equip/use', 'Transfer between characters', 'Lyrian storage zones (P8.3: move_zone between combat/stored zones, AP cost to retrieve)', 'Lyrian Burden summary (combat-zone items vs burden_limit; Rooted status over the limit)'],
    },
    corpse_manage: {
        shortDescription: 'Manage corpses, looting, Lyrian Gather Parts/harvesting, loot tables, and decay. Actions: create, get, get_by_character, list_in_encounter, list_nearby, get_inventory, loot, loot_currency, harvest, scavenge, generate_loot, advance_decay, cleanup, loot_table_create, loot_table_get, loot_table_list.',
        category: 'corpse',
        keywords: ['corpse', 'loot', 'harvest', 'decay', 'body', 'death'],
        capabilities: ['Loot corpses', 'Harvest materials', 'Decay management'],
    },
    combat_manage: {
        shortDescription: 'Manage encounter lifecycle, turns, Lyrian conditions, stat reveal, 5-step conclusion, and Discord tracker. Actions: create, get, end, load, advance, death_save, lair_action, spawn_quick_enemy, get_history, conclude, apply_condition, remove_condition, clear_burning, discord_tracker, reveal_stats.',
        category: 'combat',
        keywords: ['combat', 'encounter', 'initiative', 'turn', 'end', 'start', 'conclude', 'encounter conclusion', 'downed', 'mortal wound', 'injury', 'condition', 'bleeding', 'burning', 'hellfire', 'lyrian conditions', 'discord_tracker', 'initiative_panel', 'tracker', 'combat tracker', 'initiative order', 'next turn', 'reveal_stats', 'assess', 'status assessment', 'eagle potion', 'hideNpcInfo'],
        capabilities: ['Start/end encounters', 'Initiative', 'Downed / Mortally Wound lifecycle (Lyrian P6.8)', 'Lyrian Encounter Conclusion Phase (5-step: conclusion actions, deaths/stabilization, 1d10 injury table, loot & EXP distribution)', 'Lyrian condition apply/remove/clear-burning (P6.9 tick engine)', 'Live Discord combat tracker panel (Chunk D1: discord_tracker — spoiler-safe initiative embed with ▶ active-turn marker, HP bars / qualitative health bands, hidden enemy AP/RP until assessed, condition tags — COMBAT_TRACKER_JSON)', 'Mid-combat stat disclosure (reveal_stats: toggle GM revealStats or apply Lyrian assessment layers like Status Assessment I-III / Eagle Potion / Mana Sight)'],
    },
    combat_action: {
        shortDescription: 'Execute self-contained combat actions (rolls, AP/RP/Mana, reactions, Downed actions, Lyrian abilities). Do NOT use math_manage for combat rolls. Call load_tool_schema for reaction gate and full action list.',
        category: 'combat',
        keywords: ['attack', 'cast', 'move', 'action', 'damage', 'heal', 'lyrian', 'ap', 'rp', 'reaction', 'dodge', 'block', 'defend', 'grapple', 'push', 'stealth', 'hide', 'sneak', 'overwatch', 'search', 'escape', 'mount', 'dismount', 'aurasense', 'prepare', 'opportunity attack', 'trick attack', 'grunt', 'retreat', 'stride', 'use ability', 'ability', 'secret art', 'miracle', 'upkeep', 'domain', 'song', 'stance', 'transformation', 'potency'],
        capabilities: ['Attacks', 'Spell casting', 'Movement', 'Standard actions', 'Lyrian basic/stealth/escape/mounted/grunt actions (P6.7: AP/RP costs, reactions, Trick Attack, grapple upkeep, escape map)', 'Lyrian ability uses (P7.4 use_ability/cast_spell: resolveLyrianAbility — AP/RP/Mana deduction, once-per-round upgrade families, Secret Art/Miracle encounter caps, Potency vs 2d10+Toughness saves, Lyrian attacks, Upkeep/Concentration/Stance/Song/Transformation/Domain registration)'],
    },
    combat_map: {
        shortDescription: 'Manage tactical combat maps, ASCII render, AoE, terrain/cover, backgrounds, overlays, grid resize, token inspection, and Discord battle map (discord_map). Actions: render, aoe, update_terrain, place_prop, measure, generate_patch, generate_pattern, discord_map, set_background, regen_background, inspect_token, resize_grid, add_overlay, clear_overlay.',
        category: 'combat',
        keywords: ['map', 'terrain', 'grid', 'aoe', 'position', 'tactical', 'discord_map', 'battle map', 'battlemap', 'discord', 'visual map', 'map background', 'background', 'regen', 'regenerate map', 'new map', 'module map', 'set_background', 'regen_background', 'inspect_token', 'inspect', 'token inspector', 'token card', 'hideNpcInfo', 'hide npc info', 'health band', 'bloodied', 'elevationFt', 'revealStats', 'select menu', 'resize_grid', 'grid resize', 'set_grid_size', 'grid size', 'add_overlay', 'overlay', 'overlays', 'set_overlay', 'aoe_overlay', 'ground effect', 'clear_overlay', 'remove_overlay', 'semi-transparent', 'aura', 'hazard', 'zone marker'],
        capabilities: ['Terrain management', 'AoE calculation', 'Grid operations', 'Discord battle map payload (spoiler-safe tokens + BM-A1 owner/token visuals, tight viewport, terrain/props, background identity, embed + token-inspector select menu above Refresh/Legend buttons + visible turnOrder — COMBAT_MAP_JSON)', 'Battle-map background configuration (module auto-detect from player-safe battle_map assets, generated/procedural sources, versioned set/regen)', 'Token inspector (inspect_token: PC/revealed character-sheet card vs hidden NPC spoiler card with qualitative health bands; GM hide-NPC-info with per-token revealStats; elevationFt flyer badges)', 'Grid resize + semi-transparent overlays (BM-A5: resize_grid 5..50 cells with origin; add_overlay/clear_overlay AoE/aura/hazard/zone markers with hex color + opacity, circle/rect shape expansion (dims capped at 500), upsert-by-id — COMBAT_MAP_JSON)'],
    },
    world_manage: {
        shortDescription: 'Create, list, update, delete, or procedurally generate RPG worlds and environment state. Actions: create, get, list, delete, update, generate, get_state.',
        category: 'world',
        keywords: ['world', 'generate', 'seed', 'terrain', 'biome'],
        capabilities: ['World generation', 'State queries', 'Environment updates'],
    },
    world_map: {
        shortDescription: 'View, query, preview, and patch world map regions, tiles, and POIs. Actions: overview, region, tiles, patch, preview, find_poi, suggest_poi.',
        category: 'world',
        keywords: ['map', 'overview', 'region', 'patch', 'tiles'],
        capabilities: ['Map overview', 'Region details', 'Tile patching'],
    },
    spatial_manage: {
        shortDescription: 'Manage room graphs, exits, spatial networks, and perception-filtered room views. Actions: look, generate, update, get_exits, move, list, network_create, network_get, network_list.',
        category: 'spatial',
        keywords: ['room', 'look', 'move', 'exits', 'dungeon', 'space'],
        capabilities: ['Room generation', 'Movement', 'Exit management'],
    },
    quest_manage: {
        shortDescription: 'Manage quests, objectives, rewards, logs, and the interactive Discord quest journal (discord_journal). Use objective IDs returned by create. Actions: create, get, list, assign, update_objective, complete_objective, complete, get_log, discord_journal.',
        category: 'quest',
        keywords: ['quest', 'objective', 'assign', 'complete', 'reward', 'discord_journal', 'quest_panel', 'journal', 'quest journal'],
        capabilities: ['Quest lifecycle', 'Objectives', 'Rewards', 'Interactive Discord quest journal (Chunk D3: discord_journal — 📜 embed with objective checklists + Active/Available/Completed select menu + 🔄 Refresh button; spoiler-free rewards, the exact breakdown ONLY on completed quests — QUEST_JOURNAL_JSON)'],
    },
    npc_manage: {
        shortDescription: 'Track NPC relationships, memories, and spatial social interactions. Call get_context before NPC dialogue. Actions: create, get_full_context, get_relationship, update_relationship, record_memory, get_history, get_recent, get_context, interact.',
        category: 'npc',
        keywords: ['npc', 'relationship', 'memory', 'conversation', 'social'],
        capabilities: ['Relationships', 'Memory', 'Social interactions'],
    },
    aura_manage: {
        shortDescription: 'Manage area auras with Lyrian Domain (1/location) and Song (1/character) exclusivity. Actions: create, list, get_affecting, process, remove, remove_by_owner, expire.',
        category: 'aura',
        keywords: ['aura', 'effect', 'radius', 'buff', 'debuff', 'area', 'domain', 'song', 'exclusivity'],
        capabilities: ['Create auras', 'Effect processing', 'Expiration', 'Lyrian Domain exclusivity (P7.4: max 1 Domain per location — a new Domain replaces the previous one there)', 'Lyrian Song exclusivity (P7.4: max 1 Song per character)'],
    },
    theft_manage: {
        shortDescription: 'Manage theft attempts, stolen-item heat/provenance, guard searches, bounties, and fences. Actions: steal, check, search, recognize, sell, register_fence, report, decay, get_fence, list_fences.',
        category: 'theft',
        keywords: ['theft', 'steal', 'fence', 'crime', 'recognition', 'heat'],
        capabilities: ['Theft attempts', 'Fence operations', 'Heat tracking'],
    },
    improvisation_manage: {
        shortDescription: 'Manage improvised Lyrian stunts, custom effects (boon/curse), and arcane synthesis. Call load_tool_schema for mechanics enums and stunt cost options. Actions: stunt, apply_effect, get_effects, remove_effect, process_triggers, advance_durations, synthesize, get_spellbook.',
        category: 'improvisation',
        keywords: ['stunt', 'improvise', 'creative', 'effect', 'homebrew', 'lyrian stunt', 'stunt cost', 'secret art', 'injury', 'potency'],
        capabilities: ['Stunts', 'Custom effects', 'Arcane synthesis', 'Lyrian stunting (P7.6: resolveSkillCheck stunts, 2d10+Toughness saves vs Potency, hierarchical damage/conditions, RP/Mana/Secret-Art/Encounter-phase/Injury costs)'],
    },
    math_manage: {
        shortDescription: 'Dice rolling, probability, algebra, and projectile physics. Do NOT use for attacks (use combat_action) or skill checks (use improvisation_manage stunt / skill_manage); no standalone saving throw tool exists. Actions: roll, probability, solve, simplify, projectile.',
        category: 'math',
        keywords: ['dice', 'roll', 'probability', 'algebra', 'physics', 'math'],
        capabilities: ['Dice rolling', 'Probability', 'Math operations'],
    },
    strategy_manage: {
        shortDescription: 'Manage grand-strategy nations, alliances, territory claims, and turn resolution. Actions: create_nation, get_state, propose_alliance, claim_region, resolve_turn, list_nations.',
        category: 'strategy',
        keywords: ['nation', 'alliance', 'territory', 'strategy', 'diplomacy'],
        capabilities: ['Nation management', 'Diplomacy', 'Territory'],
    },
    turn_manage: {
        shortDescription: 'Coordinate multi-agent async strategy turns (init, status, submit actions, ready, poll results). Actions: init, get_status, submit_actions, mark_ready, poll_results.',
        category: 'turn-management',
        keywords: ['turn', 'phase', 'ready', 'poll', 'results', 'async'],
        capabilities: ['Turn phases', 'Action submission', 'Result polling'],
    },
    spawn_manage: {
        shortDescription: 'Spawn characters, Lyrian enemies/encounters (budget-checked), locations, and tactical setups from presets. Actions: spawn_character, spawn_location, spawn_encounter, spawn_preset_location, spawn_tactical, spawn_lyrian_enemy, spawn_lyrian_encounter, list_presets, budget_check.',
        category: 'world',
        keywords: ['spawn', 'create', 'encounter', 'location', 'tactical'],
        capabilities: ['Spawn characters', 'Create locations', 'Generate encounters'],
    },
    session_manage: {
        shortDescription: 'Initialize/resume sessions, load full GM context, or wipe the campaign (always preview reset_campaign before confirm: true). Actions: initialize, get_context, reset_campaign.',
        category: 'meta',
        keywords: ['session', 'initialize', 'context', 'start', 'resume', 'wipe', 'reset', 'restart', 'purge', 'clear', 'campaign'],
        capabilities: ['Session initialization', 'Context loading', 'Campaign wipe (confirm-gated preview → delete)', 'Campaign restart after wipe'],
    },
    travel_manage: {
        shortDescription: 'Party-wide travel (including stealthy travel), post-combat looting, and camp/rest (blocked during combat). Actions: travel, loot, rest, travel_stealthily.',
        category: 'party',
        keywords: ['travel', 'move', 'rest', 'loot', 'journey', 'party'],
        capabilities: ['Party travel', 'Encounter looting', 'Camp/rest'],
    },
    batch_manage: {
        shortDescription: 'Bulk character/NPC creation, item distribution, workflow templates, and chained tool sequences (execute_sequence). Actions: execute_sequence, create_characters, create_npcs, distribute_items, execute_workflow, list_templates, get_template.',
        category: 'meta',
        keywords: ['batch', 'bulk', 'create', 'workflow', 'template'],
        capabilities: ['Bulk character creation', 'Workflows', 'Templates'],
    },
    agent_manage: {
        shortDescription: 'Manage LLM-driven NPC agents (proposal-mode minds, prompt slices, secrets, journals, invoke, replay). Call load_tool_schema for slice details. Actions: create, get, list, update, delete, resume, health, budget, set_slice, remove_slice, toggle_slice, list_slices, narrate, broadcast, preview_prompt, add_secret, list_secrets, remove_secret, add_journal, get_journal, invoke, replay.',
        category: 'agent',
        keywords: ['agent', 'llm', 'npc', 'ai', 'persona', 'invoke', 'prompt', 'memory', 'autonomous'],
        capabilities: ['LLM-driven NPC minds', 'Modular prompt slices', 'Plain-text intent declarations', 'Auto-invoke on initiative'],
    },
    perception_manage: {
        shortDescription: "Operator's Hierarchy-of-Controls hazard lens (each assess debits 1 attentional_capacity). Actions: assess, list_hazards, read_hazard, recover, get_capacity.",
        category: 'meta',
        keywords: ['perception', 'hazard', 'control', 'safety', 'sight', 'blind-spot', 'attention', 'operator'],
        capabilities: ['Hierarchy-of-Controls hazard scanning', 'Attentional-capacity metering', 'Blind-spot detection (§3.5)', 'Disposition discipline'],
    },
    scene_manage: {
        shortDescription: 'Manage DM-committed shared scenes, progressive disclosure, module assets, secret teaser cards, and premade modules (call seed_module first for premades). Actions: set, list, get, current, outline, reveal_scene, reveal_secret, prompt_secret, list_assets, show_asset, list_modules, seed_module.',
        category: 'narrative',
        keywords: ['scene', 'set_scene', 'frame', 'dm', 'narration', 'shared', 'state', 'context', 'outline', 'roadmap', 'reveal', 'reveal_scene', 'reveal_secret', 'spoiler', 'sealed', 'chest', 'loot', 'disclosure', 'asset', 'assets', 'module asset', 'handout', 'battle map', 'token art', 'image', 'media', 'list_assets', 'show_asset', 'gm_only', 'discord', 'seed_module', 'list_modules', 'premade', 'premades', 'modules', 'fort-caen', 'a-grave-mistake', 'skywrecked-heist', 'the-web-of-lies', 'start_module', 'load_module', 'init_module', 'adventure', 'one-shot', 'prompt_secret', 'chest_prompt', 'secret_card', 'secret teaser', 'teaser card', 'secret prompt'],
        capabilities: ['DM-committed shared scenes', 'Auto-injected into agent prompts', 'Engine-side source of truth for "what is happening now"', 'Progressive disclosure: outline roadmap, reveal_scene / reveal_secret, spoiler-safe list with sealed loot/chest teasers', 'Spoiler-safe module assets: ModuleAssetSchema manifest in engineState.assets, player/gm_only audience guard, discordAsset post payload', 'Interactive secret teaser card (Chunk D2: prompt_secret — amber spoiler-free teaser + 🔓 Open / Inspect button while sealed, green opened card with exact contents after reveal_secret — SCENE_SECRET_JSON)', 'Premade module seeding: list_modules menu + seed_module into the active campaign DB (idempotent, joins the call\'s unit of work, Turn-0 spoiler-free)'],
    },
    compendium_lookup: {
        shortDescription: 'Read-only lookup into the pinned Lyrian Chronicles v0.13.3 rules, classes, abilities, breakthroughs, keywords, races, items, and lore. Actions: search, get_class, get_ability, get_breakthrough, get_keyword, get_race, get_item, get_lore, get_rule.',
        category: 'meta',
        keywords: ['compendium', 'rules', 'lyrian', 'lore', 'lookup', 'reference', 'class', 'ability', 'breakthrough', 'keyword', 'race', 'item', 'search', 'rulebook'],
        capabilities: ['Read-only Lyrian Chronicles v0.13.3 rules reference', 'Tokenized phrase & field-aware search with snippets, source/keyword/flag filters', 'Class progression, key-ability & ability keyword resolution (incl. 40 supplement tags)', 'Duplicate-title alternates, empty-stub child sections & related rulebook hits', 'Not-found close-match suggestions'],
    },
    skill_manage: {
        shortDescription: 'Lyrian skill checks, Pressured Task Challenges, and persisted Skill Encounters. Actions: check, pressured_create, pressured_roll, encounter_create, encounter_check, encounter_engage, encounter_advance, encounter_get.',
        category: 'combat',
        keywords: ['skill', 'skill check', 'skill encounter', 'pressured task', 'challenge', 'event', 'hazard counter', 'engage', 'exhaust', 'initiative', 'dc', 'expertise', 'cave collapse', 'goblin chase', 'lyrian'],
        capabilities: ['Lyrian skill checks (d20 + sub stat + skill + expertise; starvation & Astra Corruption auto-fails; character hydration)', 'Pressured Task Challenges (Challenge HP subtraction, instant clear)', 'Skill Encounters (initiative, Events, Skill Check/Engage, hazard counters, exhaustion ledgers)', 'Persisted encounter/task state in SQLite under unit-of-work transactions'],
    },
    interlude_manage: {
        shortDescription: 'Manage the Lyrian Interlude Phase (IP/EP grants, 14 Basic Interlude Actions, Errands). Actions: start, end, action, errand, list_actions.',
        category: 'meta',
        keywords: ['interlude', 'interlude phase', 'interlude points', 'ip', 'errand', 'errand points', 'ep', 'downtime', 'between adventures', 'interlude actions', 'errands', 'learn_class', 'mentor_class', 'heal_injury', 'train', 'job', 'lyrian'],
        capabilities: ['Interlude Phase lifecycle (start/end; unspent IP/EP are discarded at the start of the next arc)', 'Interlude Point (IP) grants with EP mirroring 1:1 + the canonical 0-3 GM grant guide', 'The 14 Basic Interlude Actions at 1 IP each (job, train, rest, heal_injury, recover, learn_class, mentor_class, appraise_item, investigate, research, open_shop, crafting, gather, class_action)', 'Errands at 1 EP (learning_from_mentor, treat_own_injury, class/ability errands) with canon requirement checks'],
    },
    crafting_manage: {
        shortDescription: 'Manage Lyrian material pools, 5-die crafting sessions, actions, mods, and finalization. Actions: materials_get, materials_add, materials_buy, start_session, action, finalize, get_session, list_sessions.',
        category: 'inventory',
        keywords: ['craft', 'crafting', 'crafting points', 'cp', 'materials', 'material pool', 'crafting dice', 'crafting session', 'alchemy', 'apply_mod', 'mods', 'basic_craft', 'beginners_luck', 'steady_craft', 'standard_finish', 'lyrian'],
        capabilities: ['Material pools by canonical category (1000-unit carry cap; market buys at 2 units/Clim, junk 4 units/Clim)', 'Crafting sessions (5 Crafting Dice; catalog items default their crafting HP from craftingPoints, Alchemy auto-flagged)', 'The five crafting actions (basic_craft, beginners_luck, steady_craft, standard_finish, apply_mod) with seed/rollOverride determinism', 'Finalize resolution: CP >= item crafting HP succeeds (Alchemy 3x batch); failure loses all materials'],
    },
    gathering_manage: {
        shortDescription: 'Manage Lyrian T1/T2 outcrops, 5-die gathering sessions, strikes, and yield settlement. Actions: generate_outcrop, get_outcrop, list_outcrops, reset_day, start_session, strike, settle.',
        category: 'world',
        keywords: ['gather', 'gathering', 'outcrop', 'node', 'strike', 'strike dice', 'node points', 'np', 'lucky points', 'lp', 'yield', 'lucky yield', 'mining', 'woodcutting', 'plant gathering', 'trapping', 'variations', 'lyrian'],
        capabilities: ['T1/T2 outcrop generation from the Node Listing tables with the 1d20 Variations roll (persisted)', 'Gathering sessions (5 Strike Dice; once per day per gatherer per outcrop; Gathering skill hydration)', 'The five gathering actions (basic_strike, lucky_strike, novices_perseverance, back_to_basics, iron_focus)', 'Settlement: cleared Node Points pay the Yield, cleared Lucky Points add the Lucky Yield'],
    },
    housing_manage: {
        shortDescription: 'Manage Lyrian plots, house construction/upgrades, 13 facilities, and animal raising. Actions: plot_price, buy_plot, contribute, upgrade_house, install_facility, upgrade_facility, use_facility, reset_interlude_uses, list_facilities, hatch_egg, grow_animal, train_animal, list_animals, get_house, list_houses.',
        category: 'world',
        keywords: ['house', 'housing', 'plot', 'facility', 'facilities', 'stables', 'animal', 'egg', 'hatch', 'raise', 'upgrade house', 'clim', 'lumber', 'metal', 'alchemy', 'lyrian'],
        capabilities: ['Plot purchase from the canonical PLOT COSTS table (6 locations x 5 sizes, Clim deducted)', 'House construction ledgers (CP + lumber/metal/alchemy; cannot fail, progress is stored) and upgrades', 'The 13 canonical facilities (install/upgrade/use, slot caps by house size, interlude use resets)', 'Animal raising: eggs hatch in Stables, grow and train animals (house-linked ledger)'],
    },
};

type ToolShape = {
    name: string;
    description: string;
    inputSchema: any;
    actionSchemas?: any;
};

type ToolHandler = Function;

/** Construct the single source-of-truth contract consumed by the registry. */
export function defineToolContract(tool: ToolShape, handler: ToolHandler): ToolContract {
    const descriptor = TOOL_DESCRIPTORS[tool.name];
    if (!descriptor) {
        throw new Error(`Missing consolidated tool descriptor for ${tool.name}`);
    }

    const metadata: ToolMetadata = {
        name: tool.name,
        description: tool.description,
        shortDescription: descriptor.shortDescription,
        category: descriptor.category,
        keywords: descriptor.keywords,
        capabilities: descriptor.capabilities,
        contextAware: descriptor.contextAware ?? false,
        estimatedTokenCost: descriptor.estimatedTokenCost ?? 'medium',
        usageExample: `${tool.name}({ action: '...' })`,
        deferLoading: descriptor.deferLoading ?? true,
    };

    return {
        ...tool,
        metadata,
        schema: tool.inputSchema,
        actionSchemas: tool.actionSchemas,
        handler,
    };
}

export function getToolDescriptors(): Readonly<Record<string, ToolDescriptor>> {
    return TOOL_DESCRIPTORS;
}
