import { ToolContract, ToolCategory, ToolMetadata } from '../tool-metadata.js';

interface ToolDescriptor {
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
 */
const TOOL_DESCRIPTORS: Readonly<Record<string, ToolDescriptor>> = {
    secret_manage: { category: 'secret', keywords: ['secret', 'dm', 'hidden', 'mystery', 'reveal', 'clue'], capabilities: ['Create/manage DM secrets', 'Reveal conditions', 'Leak detection'] },
    rest_manage: { category: 'rest', keywords: ['rest', 'long', 'short', 'heal', 'recovery', 'hit dice', 'eat', 'advance_day', 'starvation'], capabilities: ['Lyrian 8h Rest processing (accommodation healing × effective Toughness, one Rest Action, eat-for-mana reset, EXP spend window)', 'HP restoration', 'Legacy 5e long/short rest + hit dice (transitional until P12.4)', 'Lyrian Food Mana Recovery (eat-for-mana, P9.2)', 'Lyrian starvation ladder + advance_day progression (40 food units or a ration per day)'] },
    concentration_manage: { category: 'concentration', keywords: ['concentration', 'spell', 'save', 'break', 'maintain', 'lyrian concentration', 'downed', 'concentration save'], capabilities: ['Concentration checks', 'Break concentration', 'Duration tracking', 'Lyrian Concentration (P7.4: max 1 per character, 0 AP drop/swap, NO CON save on damage, Downed loses it; 5e CON-save fallback until P12.4)'] },
    narrative_manage: { category: 'narrative', keywords: ['narrative', 'story', 'note', 'journal', 'log'], capabilities: ['Story notes', 'Search history', 'Context retrieval'] },
    scroll_manage: { category: 'scroll', keywords: ['scroll', 'spell', 'use', 'create', 'identify', 'arcana', 'talisman', 'single_use', 'consumable'], capabilities: ['Use/create/identify 5e spell scrolls (legacy, until P12.4)', 'Lyrian Talismans (P7.5: catalog + custom talismans, AP/RP activation costs, single-use consumption)'] },
    character_manage: { category: 'character', keywords: ['character', 'pc', 'npc', 'create', 'update', 'stats', 'level', 'spell', 'spells', 'prepare', 'prepared', 'spellbook', 'cantrip', 'slots', 'unlock', 'unlock_class', 'unlock_class_ability', 'class track', 'class ladder', 'mastered', 'lyrian progression', 'buy_breakthrough', 'breakthrough', 'finalize_creation', 'creation pool', 'add_xp', 'exp', 'spirit core', 'stored exp', 'skybound', 'skybound trial', 'allocate_skills', 'skill points', 'allocate', 'expertise', 'expertises', 'grant_elemental_mastery', 'elemental mastery', 'elemental', 'mastery', 'astra', 'astra corruption', 'discord_sheet', 'discord sheet', 'sheet payload', 'export_character', 'import_character', 'export', 'import', 'snapshot', 'portable character', 'backup', 'restore', 'carry character', 'cross-campaign', 'owner', 'player', 'discord player', 'ownerDiscordId', 'ownerDiscordName', 'player tracking'], capabilities: ['CRUD characters', 'Level up (legacy 5e XP-table; Lyrian characters use EXP + Spirit Core)', 'Stats management', 'Known/prepared spell management (legacy 5e fields; Lyrian casters spend Mana on abilities)', 'Class spell-slot progression (legacy 5e; Lyrian classes buy abilities with EXP)', 'Lyrian class unlock (IP/EP + EXP, key-ability refunds, requirements, Spirit Core cap)', 'Lyrian class ladder steps (7-step ladder, passive picks, duplicate refunds, mastery)', 'Lyrian breakthrough purchases (creation pool vs normal EXP, repeatable ranks, escalating Primary Stat Training cost, linked ability grants)', 'Character-creation finalization (leftover creation pool removal)', 'Lyrian EXP gain with 9999 Spirit Core cap + stored-EXP overflow (max 1000)', 'Skybound Trial completion (helper 10000 SC limit, stored-EXP release, uncapped spending & skill caps)', 'Lyrian skill point & expertise allocation (1 skill pt = 2 expertise pts; P3.4 caps at Spirit Core/Skybound + P3.3 artisan domains)', 'Elemental mastery grants (9 canon elements, idempotent; channeling weapons + minor elemental effects)', 'Lyrian Astra Corruption evaluation (P9.3: area-level exposure, stage 0-7 persistence, stage-7 Fiend marker)', 'Discord character-sheet payload (9 tabs, read-only embeds/components/structured data + LLM-safe summary)', 'Portable character export (versioned JSON snapshot: persisted row + class tracks + breakthroughs + inventory with item definitions)', 'Portable character import (all-or-nothing; recreates missing item templates; new_id/error collision policy; newName override)', 'Optional Discord player/owner tracking (ownerDiscordId/ownerDiscordName on create/update; carried by export/import; Player tag in the Discord sheet footer)'] },
    party_manage: { category: 'party', keywords: ['party', 'group', 'member', 'leader', 'formation', 'lyrian role', 'arc phase'], capabilities: ['Party management', 'Member operations', 'Lyrian meta roles (captain, quartermaster, information_officer, historian, ...) with duties', 'Episodic arc phase tracking (interlude grants IP/EP)'] },
    item_manage: { category: 'inventory', keywords: ['item', 'weapon', 'armor', 'gear', 'equipment', 'create'], capabilities: ['Item templates', 'CRUD items', 'Item search'] },
    inventory_manage: { category: 'inventory', keywords: ['inventory', 'give', 'take', 'equip', 'use', 'transfer', 'move_zone', 'store', 'retrieve', 'burden'], capabilities: ['Give/take items', 'Equip/use', 'Transfer between characters', 'Lyrian storage zones (P8.3: move_zone between combat/stored zones, AP cost to retrieve)', 'Lyrian Burden summary (combat-zone items vs burden_limit; Rooted status over the limit)'] },
    corpse_manage: { category: 'corpse', keywords: ['corpse', 'loot', 'harvest', 'decay', 'body', 'death'], capabilities: ['Loot corpses', 'Harvest materials', 'Decay management'] },
    combat_manage: { category: 'combat', keywords: ['combat', 'encounter', 'initiative', 'turn', 'end', 'start', 'conclude', 'encounter conclusion', 'downed', 'mortal wound', 'injury', 'condition', 'bleeding', 'burning', 'hellfire', 'lyrian conditions'], capabilities: ['Start/end encounters', 'Initiative', 'Downed / Mortally Wound lifecycle (Lyrian P6.8); legacy 5e death saves & lair actions (transitional until P12.4)', 'Lyrian Encounter Conclusion Phase (5-step: conclusion actions, deaths/stabilization, 1d10 injury table, loot & EXP distribution)', 'Lyrian condition apply/remove/clear-burning (P6.9 tick engine)'] },
    combat_action: { category: 'combat', keywords: ['attack', 'cast', 'move', 'action', 'damage', 'heal', 'lyrian', 'ap', 'rp', 'reaction', 'dodge', 'block', 'defend', 'grapple', 'push', 'stealth', 'hide', 'sneak', 'overwatch', 'search', 'escape', 'mount', 'dismount', 'aurasense', 'prepare', 'opportunity attack', 'trick attack', 'grunt', 'retreat', 'stride', 'use ability', 'ability', 'secret art', 'miracle', 'upkeep', 'domain', 'song', 'stance', 'transformation', 'potency'], capabilities: ['Attacks', 'Spell casting', 'Movement', 'Standard actions', 'Lyrian basic/stealth/escape/mounted/grunt actions (P6.7: AP/RP costs, reactions, Trick Attack, grapple upkeep, escape map)', 'Lyrian ability uses (P7.4 use_ability/cast_spell: resolveLyrianAbility — AP/RP/Mana deduction, once-per-round upgrade families, Secret Art/Miracle encounter caps, Potency vs 2d10+Toughness saves, Lyrian attacks, Upkeep/Concentration/Stance/Song/Transformation/Domain registration)'] },
    combat_map: { category: 'combat', keywords: ['map', 'terrain', 'grid', 'aoe', 'position', 'tactical', 'discord_map', 'battle map', 'battlemap', 'discord', 'visual map', 'map background', 'background', 'regen', 'regenerate map', 'new map', 'module map', 'set_background', 'regen_background'], capabilities: ['Terrain management', 'AoE calculation', 'Grid operations', 'Discord battle map payload (spoiler-safe tokens + BM-A1 owner/token visuals, tight viewport, terrain/props, background identity, embed + Refresh/New Map/Legend buttons — COMBAT_MAP_JSON)', 'Battle-map background configuration (module auto-detect from player-safe battle_map assets, generated/procedural sources, versioned set/regen)'] },
    world_manage: { category: 'world', keywords: ['world', 'generate', 'seed', 'terrain', 'biome'], capabilities: ['World generation', 'State queries', 'Environment updates'] },
    world_map: { category: 'world', keywords: ['map', 'overview', 'region', 'patch', 'tiles'], capabilities: ['Map overview', 'Region details', 'Tile patching'] },
    spatial_manage: { category: 'spatial', keywords: ['room', 'look', 'move', 'exits', 'dungeon', 'space'], capabilities: ['Room generation', 'Movement', 'Exit management'] },
    quest_manage: { category: 'quest', keywords: ['quest', 'objective', 'assign', 'complete', 'reward'], capabilities: ['Quest lifecycle', 'Objectives', 'Rewards'] },
    npc_manage: { category: 'npc', keywords: ['npc', 'relationship', 'memory', 'conversation', 'social'], capabilities: ['Relationships', 'Memory', 'Social interactions'] },
    aura_manage: { category: 'aura', keywords: ['aura', 'effect', 'radius', 'buff', 'debuff', 'area', 'domain', 'song', 'exclusivity'], capabilities: ['Create auras', 'Effect processing', 'Expiration', 'Lyrian Domain exclusivity (P7.4: max 1 Domain per location — a new Domain replaces the previous one there)', 'Lyrian Song exclusivity (P7.4: max 1 Song per character)'] },
    theft_manage: { category: 'theft', keywords: ['theft', 'steal', 'fence', 'crime', 'recognition', 'heat'], capabilities: ['Theft attempts', 'Fence operations', 'Heat tracking'] },
    improvisation_manage: { category: 'improvisation', keywords: ['stunt', 'improvise', 'creative', 'effect', 'homebrew', 'lyrian stunt', 'stunt cost', 'secret art', 'injury', 'potency'], capabilities: ['Stunts', 'Custom effects', 'Arcane synthesis', 'Lyrian stunting (P7.6: resolveSkillCheck stunts, 2d10+Toughness saves vs Potency, hierarchical damage/conditions, RP/Mana/Secret-Art/Encounter-phase/Injury costs)'] },
    math_manage: { category: 'math', keywords: ['dice', 'roll', 'probability', 'algebra', 'physics', 'math'], capabilities: ['Dice rolling', 'Probability', 'Math operations'] },
    strategy_manage: { category: 'strategy', keywords: ['nation', 'alliance', 'territory', 'strategy', 'diplomacy'], capabilities: ['Nation management', 'Diplomacy', 'Territory'] },
    turn_manage: { category: 'turn-management', keywords: ['turn', 'phase', 'ready', 'poll', 'results', 'async'], capabilities: ['Turn phases', 'Action submission', 'Result polling'] },
    spawn_manage: { category: 'world', keywords: ['spawn', 'create', 'encounter', 'location', 'tactical'], capabilities: ['Spawn characters', 'Create locations', 'Generate encounters'] },
    session_manage: { category: 'meta', keywords: ['session', 'initialize', 'context', 'start', 'resume'], capabilities: ['Session initialization', 'Context loading'] },
    travel_manage: { category: 'party', keywords: ['travel', 'move', 'rest', 'loot', 'journey', 'party'], capabilities: ['Party travel', 'Encounter looting', 'Camp/rest'] },
    batch_manage: { category: 'meta', keywords: ['batch', 'bulk', 'create', 'workflow', 'template'], capabilities: ['Bulk character creation', 'Workflows', 'Templates'] },
    agent_manage: { category: 'agent', keywords: ['agent', 'llm', 'npc', 'ai', 'persona', 'invoke', 'prompt', 'memory', 'autonomous'], capabilities: ['LLM-driven NPC minds', 'Modular prompt slices', 'Plain-text intent declarations', 'Auto-invoke on initiative'] },
    perception_manage: { category: 'meta', keywords: ['perception', 'hazard', 'control', 'safety', 'sight', 'blind-spot', 'attention', 'operator'], capabilities: ['Hierarchy-of-Controls hazard scanning', 'Attentional-capacity metering', 'Blind-spot detection (§3.5)', 'Disposition discipline'] },
    scene_manage: { category: 'narrative', keywords: ['scene', 'set_scene', 'frame', 'dm', 'narration', 'shared', 'state', 'context', 'outline', 'roadmap', 'reveal', 'reveal_scene', 'reveal_secret', 'spoiler', 'sealed', 'chest', 'loot', 'disclosure', 'asset', 'assets', 'module asset', 'handout', 'battle map', 'token art', 'image', 'media', 'list_assets', 'show_asset', 'gm_only', 'discord', 'seed_module', 'list_modules', 'premade', 'premades', 'modules', 'fort-caen', 'a-grave-mistake', 'skywrecked-heist', 'the-web-of-lies', 'start_module', 'load_module', 'init_module', 'adventure', 'one-shot'], capabilities: ['DM-committed shared scenes', 'Auto-injected into agent prompts', 'Engine-side source of truth for "what is happening now"', 'Progressive disclosure: outline roadmap, reveal_scene / reveal_secret, spoiler-safe list with sealed loot/chest teasers', 'Spoiler-safe module assets: ModuleAssetSchema manifest in engineState.assets, player/gm_only audience guard, discordAsset post payload', 'Premade module seeding: list_modules menu + seed_module into the active campaign DB (idempotent, joins the call\'s unit of work, Turn-0 spoiler-free)'] },
    compendium_lookup: { category: 'meta', keywords: ['compendium', 'rules', 'lyrian', 'lore', 'lookup', 'reference', 'class', 'ability', 'breakthrough', 'keyword', 'race', 'item', 'search', 'rulebook'], capabilities: ['Read-only Lyrian Chronicles v0.13.3 rules reference', 'Scored search across all catalog collections', 'Class progression & key-ability resolution', 'Setting lore & rulebook sections', 'Not-found close-match suggestions'] },
    skill_manage: { category: 'combat', keywords: ['skill', 'skill check', 'skill encounter', 'pressured task', 'challenge', 'event', 'hazard counter', 'engage', 'exhaust', 'initiative', 'dc', 'expertise', 'cave collapse', 'goblin chase', 'lyrian'], capabilities: ['Lyrian skill checks (d20 + sub stat + skill + expertise; starvation & Astra Corruption auto-fails; character hydration)', 'Pressured Task Challenges (Challenge HP subtraction, instant clear)', 'Skill Encounters (initiative, Events, Skill Check/Engage, hazard counters, exhaustion ledgers)', 'Persisted encounter/task state in SQLite under unit-of-work transactions'] },
    interlude_manage: { category: 'meta', keywords: ['interlude', 'interlude phase', 'interlude points', 'ip', 'errand', 'errand points', 'ep', 'downtime', 'between adventures', 'interlude actions', 'errands', 'learn_class', 'mentor_class', 'heal_injury', 'train', 'job', 'lyrian'], capabilities: ['Interlude Phase lifecycle (start/end; unspent IP/EP are discarded at the start of the next arc)', 'Interlude Point (IP) grants with EP mirroring 1:1 + the canonical 0-3 GM grant guide', 'The 14 Basic Interlude Actions at 1 IP each (job, train, rest, heal_injury, recover, learn_class, mentor_class, appraise_item, investigate, research, open_shop, crafting, gather, class_action)', 'Errands at 1 EP (learning_from_mentor, treat_own_injury, class/ability errands) with canon requirement checks'] },
    crafting_manage: { category: 'inventory', keywords: ['craft', 'crafting', 'crafting points', 'cp', 'materials', 'material pool', 'crafting dice', 'crafting session', 'alchemy', 'apply_mod', 'mods', 'basic_craft', 'beginners_luck', 'steady_craft', 'standard_finish', 'lyrian'], capabilities: ['Material pools by canonical category (1000-unit carry cap; market buys at 2 units/Clim, junk 4 units/Clim)', 'Crafting sessions (5 Crafting Dice; catalog items default their crafting HP from craftingPoints, Alchemy auto-flagged)', 'The five crafting actions (basic_craft, beginners_luck, steady_craft, standard_finish, apply_mod) with seed/rollOverride determinism', 'Finalize resolution: CP >= item crafting HP succeeds (Alchemy 3x batch); failure loses all materials'] },
    gathering_manage: { category: 'world', keywords: ['gather', 'gathering', 'outcrop', 'node', 'strike', 'strike dice', 'node points', 'np', 'lucky points', 'lp', 'yield', 'lucky yield', 'mining', 'woodcutting', 'plant gathering', 'trapping', 'variations', 'lyrian'], capabilities: ['T1/T2 outcrop generation from the Node Listing tables with the 1d20 Variations roll (persisted)', 'Gathering sessions (5 Strike Dice; once per day per gatherer per outcrop; Gathering skill hydration)', 'The five gathering actions (basic_strike, lucky_strike, novices_perseverance, back_to_basics, iron_focus)', 'Settlement: cleared Node Points pay the Yield, cleared Lucky Points add the Lucky Yield'] },
    housing_manage: { category: 'world', keywords: ['house', 'housing', 'plot', 'facility', 'facilities', 'stables', 'animal', 'egg', 'hatch', 'raise', 'upgrade house', 'clim', 'lumber', 'metal', 'alchemy', 'lyrian'], capabilities: ['Plot purchase from the canonical PLOT COSTS table (6 locations x 5 sizes, Clim deducted)', 'House construction ledgers (CP + lumber/metal/alchemy; cannot fail, progress is stored) and upgrades', 'The 13 canonical facilities (install/upgrade/use, slot caps by house size, interlude use resets)', 'Animal raising: eggs hatch in Stables, grow and train animals (house-linked ledger)'] },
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
