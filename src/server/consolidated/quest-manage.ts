/**
 * Consolidated Quest Management Tool
 * Replaces 8 separate tools for quest operations:
 * create_quest, get_quest, list_quests, assign_quest, update_objective,
 * complete_objective, complete_quest, get_quest_log
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createActionRouter, type ActionDefinition, type McpResponse } from '../../utils/action-router.js';
import type { SessionContext } from '../types.js';
import { RichFormatter } from '../utils/formatter.js';
import { getDb } from '../../storage/index.js';
import { QuestRepository } from '../../storage/repos/quest.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { LyrianProgressionService } from '../../services/lyrian-progression.service.js';
import { buildDiscordQuestJournal } from '../utils/discord-quest-journal.js';
// Quest types from schema: kill, collect, deliver, explore, interact, custom

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const ACTIONS = ['create', 'get', 'list', 'assign', 'update_objective', 'complete_objective', 'complete', 'get_log', 'discord_journal'] as const;
type QuestManageAction = typeof ACTIONS[number];

// ═══════════════════════════════════════════════════════════════════════════
// DATABASE HELPER
// ═══════════════════════════════════════════════════════════════════════════

function ensureDb() {
    const db = getDb();
    return {
        db,
        questRepo: new QuestRepository(db),
        characterRepo: new CharacterRepository(db),
        inventoryRepo: new InventoryRepository(db),
        itemRepo: new ItemRepository(db)
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION SCHEMAS
// ═══════════════════════════════════════════════════════════════════════════

const CreateSchema = z.object({
    action: z.literal('create'),
    name: z.string().min(1).describe('Quest name'),
    description: z.string().describe('Quest description'),
    worldId: z.string().describe('World ID'),
    giver: z.string().optional().describe('Quest giver name'),
    objectives: z.array(z.object({
        id: z.string().optional(),
        description: z.string(),
        type: z.enum(['kill', 'collect', 'deliver', 'explore', 'interact', 'custom']),
        target: z.string().default(''),
        required: z.number().int().min(1).default(1),
        current: z.number().int().default(0),
        completed: z.boolean().default(false)
    })).min(1).describe('Quest objectives'),
    rewards: z.object({
        experience: z.number().int().min(0).default(0),
        clim: z.number().int().min(0).default(0),
        items: z.array(z.string()).default([]),
        interludePoints: z.number().int().min(0).default(0)
    }).default({ experience: 0, clim: 0, items: [], interludePoints: 0 }),
    prerequisites: z.array(z.string()).default([]).describe('Required completed quest IDs'),
    status: z.enum(['available', 'active', 'completed', 'failed']).default('available')
});

const GetSchema = z.object({
    action: z.literal('get'),
    questId: z.string().describe('Quest ID'),
    includeSpoilers: z.boolean().optional().default(false).describe('Admin/debug: return full details even for prerequisite-locked quests')
});

const ListSchema = z.object({
    action: z.literal('list'),
    worldId: z.string().optional().describe('Filter by world ID'),
    includeLocked: z.boolean().optional().default(false).describe('Admin/debug: include available quests whose prerequisites are not yet completed')
});

const AssignSchema = z.object({
    action: z.literal('assign'),
    characterId: z.string().describe('Character ID'),
    questId: z.string().describe('Quest ID to assign')
});

const UpdateObjectiveSchema = z.object({
    action: z.literal('update_objective'),
    characterId: z.string().describe('Character ID'),
    questId: z.string().describe('Quest ID'),
    objectiveId: z.string().describe('Objective ID'),
    progress: z.number().int().min(1).default(1).describe('Progress increment')
});

const CompleteObjectiveSchema = z.object({
    action: z.literal('complete_objective'),
    questId: z.string().describe('Quest ID'),
    objectiveId: z.string().describe('Objective ID to complete')
});

const CompleteSchema = z.object({
    action: z.literal('complete'),
    characterId: z.string().describe('Character ID'),
    questId: z.string().describe('Quest ID to complete')
});

const GetLogSchema = z.object({
    action: z.literal('get_log'),
    characterId: z.string().describe('Character ID')
});

// ═══════════════════════════════════════════════════════════════════════════
// CHUNK D3 — INTERACTIVE DISCORD QUEST JOURNAL (DROPDOWN PANEL)
// ═══════════════════════════════════════════════════════════════════════════

const DiscordJournalSchema = z.object({
    action: z.literal('discord_journal'),
    worldId: z.string().optional().describe('World ID to journal (default: all worlds)'),
    tab: z.enum(['active', 'available', 'completed']).default('active')
        .describe('Quest tab to render: active, available, or completed')
});

// ═══════════════════════════════════════════════════════════════════════════
// ACTION HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

async function handleCreate(args: z.infer<typeof CreateSchema>): Promise<object> {
    const { questRepo } = ensureDb();
    const now = new Date().toISOString();

    // Ensure all objectives have IDs and required fields
    const objectives = args.objectives.map(obj => ({
        ...obj,
        id: obj.id || randomUUID(),
        target: obj.target || '',
        current: obj.current ?? 0,
        completed: obj.completed ?? false
    }));

    const quest = {
        id: randomUUID(),
        name: args.name,
        description: args.description,
        worldId: args.worldId,
        giver: args.giver,
        objectives,
        rewards: args.rewards,
        prerequisites: args.prerequisites,
        status: args.status,
        createdAt: now,
        updatedAt: now
    };

    questRepo.create(quest);

    return {
        success: true,
        actionType: 'create',
        questId: quest.id,
        name: quest.name,
        objectiveCount: objectives.length,
        // Return the generated IDs with the create receipt. Subsequent
        // update/complete calls require the exact objective UUID; callers
        // must never derive one from the quest ID or array position.
        objectives: objectives.map(objective => ({
            id: objective.id,
            description: objective.description,
            type: objective.type,
            target: objective.target,
            current: objective.current,
            required: objective.required,
            completed: objective.completed,
        })),
        message: `Created quest "${quest.name}" with ${objectives.length} objectives`
    };
}

/** True when an available quest still has at least one uncompleted prerequisite. */
function isQuestLocked(
    quest: { status?: string; prerequisites?: string[] },
    completedIds: Set<string>
): boolean {
    if (quest.status && quest.status !== 'available') return false;
    const prereqs = quest.prerequisites ?? [];
    return prereqs.length > 0 && prereqs.some(id => !completedIds.has(id));
}

async function handleGet(args: z.infer<typeof GetSchema>): Promise<object> {
    const { questRepo } = ensureDb();
    const quest = questRepo.findById(args.questId);

    if (!quest) {
        return { error: true, message: `Quest ${args.questId} not found` };
    }

    if (!args.includeSpoilers && quest.prerequisites.length > 0) {
        const completedIds = new Set(
            questRepo.findAll(quest.worldId).filter(q => q.status === 'completed').map(q => q.id)
        );
        if (isQuestLocked(quest, completedIds)) {
            return {
                success: true,
                actionType: 'get',
                locked: true,
                quest: {
                    id: quest.id,
                    name: 'Locked Quest',
                    description: 'Locked until prerequisite quest is completed.',
                    worldId: quest.worldId,
                    status: quest.status,
                    objectives: [],
                    rewards: { sealed: true },
                    prerequisites: quest.prerequisites
                }
            };
        }
    }

    return {
        success: true,
        actionType: 'get',
        quest: {
            id: quest.id,
            name: quest.name,
            description: quest.description,
            worldId: quest.worldId,
            giver: quest.giver,
            status: quest.status,
            objectives: quest.objectives,
            rewards: quest.rewards,
            prerequisites: quest.prerequisites
        }
    };
}

async function handleList(args: z.infer<typeof ListSchema>): Promise<object> {
    const { questRepo } = ensureDb();
    const allQuests = questRepo.findAll(args.worldId);
    const completedIds = new Set(allQuests.filter(q => q.status === 'completed').map(q => q.id));
    const quests = args.includeLocked
        ? allQuests
        : allQuests.filter(q => !isQuestLocked(q, completedIds));

    return {
        success: true,
        actionType: 'list',
        count: quests.length,
        quests: quests.map((q: { id: string; name: string; status?: string; objectives?: unknown[]; worldId: string }) => ({
            id: q.id,
            name: q.name,
            status: q.status || 'available',
            objectiveCount: q.objectives?.length || 0,
            worldId: q.worldId
        }))
    };
}

async function handleAssign(args: z.infer<typeof AssignSchema>): Promise<object> {
    const { questRepo, characterRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const quest = questRepo.findById(args.questId);
    if (!quest) {
        return { error: true, message: `Quest ${args.questId} not found` };
    }

    let log = questRepo.getLog(args.characterId);
    if (!log) {
        log = {
            characterId: args.characterId,
            activeQuests: [],
            completedQuests: [],
            failedQuests: []
        };
    }

    if (log.activeQuests.includes(args.questId)) {
        return { error: true, message: `Quest already active for this character` };
    }
    if (log.completedQuests.includes(args.questId)) {
        return { error: true, message: `Quest already completed by this character` };
    }

    // Check prerequisites
    for (const prereqId of quest.prerequisites) {
        if (!log.completedQuests.includes(prereqId)) {
            const prereqQuest = questRepo.findById(prereqId);
            const prereqName = prereqQuest?.name || prereqId;
            return { error: true, message: `Prerequisite quest "${prereqName}" not completed` };
        }
    }

    log.activeQuests.push(args.questId);
    questRepo.updateLog(log);

    return {
        success: true,
        actionType: 'assign',
        questId: args.questId,
        questName: quest.name,
        characterId: args.characterId,
        characterName: character.name,
        message: `${character.name} has accepted "${quest.name}"`
    };
}

async function handleUpdateObjective(args: z.infer<typeof UpdateObjectiveSchema>): Promise<object> {
    const { questRepo, characterRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const log = questRepo.getLog(args.characterId);
    if (!log || !log.activeQuests.includes(args.questId)) {
        return { error: true, message: `Quest is not active for this character` };
    }

    const quest = questRepo.findById(args.questId);
    if (!quest) {
        return { error: true, message: `Quest ${args.questId} not found` };
    }

    const objectiveIndex = quest.objectives.findIndex(o => o.id === args.objectiveId);
    if (objectiveIndex === -1) {
        return { error: true, message: `Objective ${args.objectiveId} not found in quest` };
    }

    const updatedQuest = questRepo.updateObjectiveProgress(
        args.questId,
        args.objectiveId,
        args.progress
    );

    if (!updatedQuest) {
        return { error: true, message: 'Failed to update objective progress' };
    }

    const objective = updatedQuest.objectives[objectiveIndex];
    const allComplete = questRepo.areAllObjectivesComplete(args.questId);

    return {
        success: true,
        actionType: 'update_objective',
        questId: args.questId,
        questName: updatedQuest.name,
        objective: {
            id: objective.id,
            description: objective.description,
            current: objective.current,
            required: objective.required,
            completed: objective.completed
        },
        questComplete: allComplete,
        message: allComplete
            ? `All objectives complete! Ready to turn in.`
            : `Progress: ${objective.current}/${objective.required}`
    };
}

async function handleCompleteObjective(args: z.infer<typeof CompleteObjectiveSchema>): Promise<object> {
    const { questRepo } = ensureDb();

    const quest = questRepo.findById(args.questId);
    if (!quest) {
        return { error: true, message: `Quest ${args.questId} not found` };
    }

    const objectiveIndex = quest.objectives.findIndex(o => o.id === args.objectiveId);
    if (objectiveIndex === -1) {
        return { error: true, message: `Objective ${args.objectiveId} not found` };
    }

    const updatedQuest = questRepo.completeObjective(args.questId, args.objectiveId);
    if (!updatedQuest) {
        return { error: true, message: 'Failed to complete objective' };
    }

    const objective = updatedQuest.objectives[objectiveIndex];
    const allComplete = questRepo.areAllObjectivesComplete(args.questId);

    return {
        success: true,
        actionType: 'complete_objective',
        questId: args.questId,
        questName: updatedQuest.name,
        objective: {
            id: objective.id,
            description: objective.description,
            completed: true
        },
        questComplete: allComplete,
        message: allComplete
            ? `Objective complete! All objectives done - ready to turn in.`
            : `Objective "${objective.description}" completed`
    };
}

async function handleComplete(args: z.infer<typeof CompleteSchema>): Promise<object> {
    const { db, questRepo, characterRepo, inventoryRepo, itemRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const quest = questRepo.findById(args.questId);
    if (!quest) {
        return { error: true, message: `Quest ${args.questId} not found` };
    }

    const log = questRepo.getLog(args.characterId);
    if (!log || !log.activeQuests.includes(args.questId)) {
        return { error: true, message: `Quest is not active for this character` };
    }

    // Verify all objectives are completed
    const allCompleted = quest.objectives.every(o => o.completed);
    if (!allCompleted) {
        const incomplete = quest.objectives.filter(o => !o.completed);
        return {
            error: true,
            message: `Not all objectives completed. Remaining: ${incomplete.map(o => o.description).join(', ')}`
        };
    }

    // Grant rewards
    const rewardsGranted: { xp: number; clim: number; interludePoints: number; items: string[] } = {
        xp: quest.rewards.experience || 0,
        clim: quest.rewards.clim || 0,
        // Report-only: Interlude Points are granted at interlude start
        // (interlude_manage:start replaces the pool with no carryover, L982).
        interludePoints: quest.rewards.interludePoints || 0,
        items: []
    };

    // Persist Clim before XP so progression updates re-read the updated balance.
    if (rewardsGranted.clim > 0) {
        const currentClim = character.currency?.clim ?? character.clim ?? 0;
        characterRepo.updateCurrency(args.characterId, { clim: currentClim + rewardsGranted.clim });
    }

    // Persist XP (Lyrian characters route through LyrianProgressionService.addExp
    // to obey the Spirit Core cap/overflow; legacy 5e updates characters.xp).
    if (rewardsGranted.xp > 0) {
        if (character.mainStats) {
            new LyrianProgressionService(db).addExp(args.characterId, rewardsGranted.xp);
        } else {
            characterRepo.update(args.characterId, { xp: (character.xp ?? 0) + rewardsGranted.xp });
        }
    }

    // Grant items
    for (const itemId of quest.rewards.items) {
        try {
            inventoryRepo.addItem(args.characterId, itemId, 1);
            const item = itemRepo.findById(itemId);
            rewardsGranted.items.push(item?.name || itemId);
        } catch {
            rewardsGranted.items.push(`${itemId} (not found)`);
        }
    }

    // Update quest log
    log.activeQuests = log.activeQuests.filter(id => id !== args.questId);
    log.completedQuests.push(args.questId);
    questRepo.updateLog(log);

    // Update quest status
    questRepo.update(args.questId, { status: 'completed' });

    return {
        success: true,
        actionType: 'complete',
        questId: args.questId,
        questName: quest.name,
        characterId: args.characterId,
        characterName: character.name,
        rewards: rewardsGranted,
        message: `${character.name} completed "${quest.name}"! Rewards: ${rewardsGranted.xp} XP, ${rewardsGranted.clim} Clim`
    };
}

async function handleGetLog(args: z.infer<typeof GetLogSchema>): Promise<object> {
    const { questRepo, characterRepo } = ensureDb();

    const character = characterRepo.findById(args.characterId);
    if (!character) {
        return { error: true, message: `Character ${args.characterId} not found` };
    }

    const fullLog = questRepo.getFullQuestLog(args.characterId);

    const quests = fullLog.quests.map(quest => ({
        id: quest.id,
        name: quest.name,
        description: quest.description,
        status: quest.logStatus,
        giver: quest.giver,
        objectives: quest.objectives.map(obj => ({
            id: obj.id,
            description: obj.description,
            type: obj.type,
            current: obj.current,
            required: obj.required,
            completed: obj.completed
        })),
        rewards: quest.rewards
    }));

    return {
        success: true,
        actionType: 'get_log',
        characterId: args.characterId,
        characterName: character.name,
        summary: fullLog.summary,
        quests
    };
}

/**
 * Chunk D3 — the interactive Discord quest journal panel. READ-ONLY: lists
 * the world's quests, filters them to the requested tab (default 'active'),
 * and builds the discordQuestJournal payload — 📜 embed with objective
 * checklists + the spoiler-free reward policy (exact breakdown ONLY on
 * completed quests), a tab select menu, and a 🔄 Refresh button. Reward
 * item ids resolve to names so the completed breakdown is readable.
 */
async function handleDiscordJournal(args: z.infer<typeof DiscordJournalSchema>): Promise<object> {
    const { questRepo, itemRepo } = ensureDb();
    const worldId = args.worldId ?? '';
    const tab = args.tab ?? 'active';
    const allWorldQuests = questRepo.findAll(worldId || undefined);
    const completedIds = new Set(allWorldQuests.filter(q => q.status === 'completed').map(q => q.id));
    const quests = allWorldQuests
        .filter(quest => !isQuestLocked(quest, completedIds))
        .map(quest => ({
            id: quest.id,
            name: quest.name,
            status: quest.status,
            objectives: quest.objectives,
            rewards: {
                experience: quest.rewards.experience,
                clim: quest.rewards.clim,
                interludePoints: quest.rewards.interludePoints,
                items: quest.rewards.items.map(itemId => itemRepo.findById(itemId)?.name ?? itemId)
            }
        }));
    const discordQuestJournal = buildDiscordQuestJournal(quests, { worldId, tab });
    return {
        actionType: 'discord_journal',
        success: true,
        worldId,
        tab,
        count: discordQuestJournal.quests.length,
        message: `Quest journal (${tab} tab)${worldId ? ` for world ${worldId}` : ' (all worlds)'}: ${discordQuestJournal.quests.length} quest(s). Post the discordQuestJournal payload in the QUEST_JOURNAL_JSON block — the select menu switches Active/Available/Completed, 🔄 Refresh re-renders. Rewards stay sealed until a quest completes.`,
        discordQuestJournal
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION ROUTER
// ═══════════════════════════════════════════════════════════════════════════

const definitions: Record<QuestManageAction, ActionDefinition> = {
    create: {
        schema: CreateSchema,
        handler: handleCreate,
        aliases: ['new', 'add'],
        description: 'Create a new quest'
    },
    get: {
        schema: GetSchema,
        handler: handleGet,
        aliases: ['fetch', 'find'],
        description: 'Get quest details by ID'
    },
    list: {
        schema: ListSchema,
        handler: handleList,
        aliases: ['all', 'show'],
        description: 'List all quests'
    },
    assign: {
        schema: AssignSchema,
        handler: handleAssign,
        aliases: ['accept', 'start'],
        description: 'Assign a quest to a character'
    },
    update_objective: {
        schema: UpdateObjectiveSchema,
        handler: handleUpdateObjective,
        aliases: ['progress', 'advance'],
        description: 'Update objective progress (requires characterId — quest must be active for that character)'
    },
    complete_objective: {
        schema: CompleteObjectiveSchema,
        handler: handleCompleteObjective,
        aliases: ['finish_objective', 'done_objective'],
        description: 'Mark an objective as complete'
    },
    complete: {
        schema: CompleteSchema,
        handler: handleComplete,
        aliases: ['finish', 'turn_in'],
        description: 'Complete quest and grant rewards'
    },
    get_log: {
        schema: GetLogSchema,
        handler: handleGetLog,
        // 'journal' moved to discord_journal (Chunk D3) — the quest journal
        // panel is the better home for the alias; get_log keeps 'log'.
        aliases: ['log'],
        description: 'Get character quest log'
    },
    discord_journal: {
        schema: DiscordJournalSchema,
        handler: handleDiscordJournal,
        aliases: ['journal', 'quest_panel'],
        description: 'Build/update the interactive Discord quest journal panel: the QUEST_JOURNAL_JSON discordQuestJournal payload (📜 embed with objective checklists + spoiler-free rewards — the exact breakdown renders ONLY on completed quests — + a tab select menu switching Active/Available/Completed + a 🔄 Refresh button). READ-ONLY. Aliases: journal, quest_panel.'
    }
};

const router = createActionRouter({
    actions: ACTIONS,
    definitions,
    threshold: 0.6
});

// ═══════════════════════════════════════════════════════════════════════════
// TOOL DEFINITION & HANDLER
// ═══════════════════════════════════════════════════════════════════════════

export const QuestManageTool = {
    name: 'quest_manage',
    description: `Manage RPG quests - creation, assignment, progress, and completion.
Actions: create, get, list, assign, update_objective, complete_objective, complete, get_log, discord_journal
Aliases: new→create, accept→assign, progress→update_objective, finish→complete, log→get_log, journal/quest_panel→discord_journal

📜 QUEST WORKFLOW:
1. create - Define a quest with objectives and rewards
2. assign - Character accepts the quest
3. update_objective - Track progress on objectives (requires characterId)
4. complete_objective - Mark objectives done
5. complete - Turn in quest for rewards
6. get_log - View character's quest journal

IMPORTANT: create returns the exact questId and objective IDs. Use those IDs
for update_objective and complete_objective; never derive an objective ID from
the quest ID, objective name, or array position. If an ID is unavailable, use
get or get_log first.

🎯 OBJECTIVE TYPES (for create):
Each objective requires a "type" field. Valid values:
- kill: defeat enemies
- collect: gather items
- deliver: bring an item to a destination
- explore: visit a location
- interact: talk to / interact with an entity
- custom: anything else (escape, escort, survive, etc.)

📖 INTERACTIVE DISCORD QUEST JOURNAL (Chunk D3):
- discord_journal - build/update the interactive quest journal panel in
  Discord: the QUEST_JOURNAL_JSON discordQuestJournal payload carries the
  📜 embed (one field per quest: title, status badge, objective checklist
  ☑/☐ with N/M progress) + a String Select Menu switching the
  Active / Available / Completed tabs + a 🔄 Refresh button.
  SPOILER-FREE REWARDS: the exact breakdown (XP/Clim/IP/items) renders
  ONLY on completed quests; active/available quests show
  "Reward: Sealed until completed". worldId optional (default: all
  worlds); tab defaults to 'active'. READ-ONLY — re-invoke on every quest
  change to update the same embed. Aliases: journal, quest_panel.
  Example: { action: "discord_journal", worldId, tab: "active" }`,
    actionSchemas: router.actionSchemas,
    inputSchema: z.object({
        action: z.string().describe(`Action: ${ACTIONS.join(', ')}`),
        questId: z.string().optional().describe('Quest ID'),
        characterId: z.string().optional().describe('Character ID'),
        objectiveId: z.string().optional().describe('Objective ID'),
        name: z.string().optional().describe('Quest name (for create)'),
        description: z.string().optional().describe('Quest description'),
        worldId: z.string().optional().describe('World ID'),
        giver: z.string().optional().describe('Quest giver name'),
        objectives: z.array(z.any()).optional().describe('Quest objectives. Each requires { description, type } where type is one of: kill, collect, deliver, explore, interact, custom'),
        rewards: z.any().optional().describe('Quest rewards'),
        prerequisites: z.array(z.string()).optional(),
        status: z.string().optional(),
        progress: z.number().optional().describe('Progress increment'),
        // Chunk D3: interactive quest journal. Declared here so withSession
        // does not strip it (the BM-A4 stripping pitfall).
        tab: z.string().optional().describe('Quest tab for discord_journal: active | available | completed (default active)'),
        includeLocked: z.boolean().optional().describe('Include prerequisite-locked available quests in list'),
        includeSpoilers: z.boolean().optional().describe('Return full details for prerequisite-locked quests in get')
    })
};

export async function handleQuestManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    const result = await router(args as Record<string, unknown>);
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
        switch (parsed.actionType) {
            case 'create':
                output = RichFormatter.header('Quest Created', '📜');
                output += RichFormatter.keyValue({
                    'ID': `\`${parsed.questId}\``,
                    'Name': parsed.name,
                    'Objectives': parsed.objectiveCount
                });
                break;
            case 'get':
                output = RichFormatter.header('Quest Details', '📜');
                if (parsed.quest) {
                    output += RichFormatter.keyValue({
                        'Name': parsed.quest.name,
                        'Status': parsed.quest.status,
                        'Giver': parsed.quest.giver || 'Unknown',
                        'Objectives': parsed.quest.objectives?.length || 0
                    });
                    if (parsed.quest.objectives?.length > 0) {
                        output += '\n**Objectives:**\n';
                        parsed.quest.objectives.forEach((obj: { completed: boolean; description: string; current: number; required: number }) => {
                            const check = obj.completed ? '☑️' : '☐';
                            output += `  ${check} ${obj.description} (${obj.current}/${obj.required})\n`;
                        });
                    }
                }
                break;
            case 'list':
                output = RichFormatter.header(`Quests (${parsed.count})`, '📜');
                if (parsed.quests?.length > 0) {
                    parsed.quests.forEach((q: { name: string; status: string; objectiveCount: number }) => {
                        output += `• **${q.name}** (${q.status}) - ${q.objectiveCount} objectives\n`;
                    });
                } else {
                    output += 'No quests found.\n';
                }
                break;
            case 'assign':
                output = RichFormatter.header('Quest Assigned', '✅');
                output += RichFormatter.keyValue({
                    'Quest': parsed.questName,
                    'Character': parsed.characterName
                });
                output += RichFormatter.success(parsed.message);
                break;
            case 'update_objective':
                output = RichFormatter.header('Objective Progress', '📊');
                output += RichFormatter.keyValue({
                    'Quest': parsed.questName,
                    'Objective': parsed.objective?.description,
                    'Progress': `${parsed.objective?.current}/${parsed.objective?.required}`,
                    'Complete': parsed.objective?.completed ? '✅' : '❌'
                });
                if (parsed.questComplete) {
                    output += RichFormatter.success('🎉 All objectives complete!');
                }
                break;
            case 'complete_objective':
                output = RichFormatter.header('Objective Completed', '☑️');
                output += RichFormatter.keyValue({
                    'Quest': parsed.questName,
                    'Objective': parsed.objective?.description
                });
                if (parsed.questComplete) {
                    output += RichFormatter.success('🎉 All objectives complete! Ready to turn in.');
                }
                break;
            case 'complete':
                output = RichFormatter.header('Quest Completed!', '🎉');
                output += RichFormatter.keyValue({
                    'Quest': parsed.questName,
                    'Character': parsed.characterName
                });
                output += '\n**Rewards:**\n';
                output += RichFormatter.keyValue({
                    'XP': parsed.rewards?.xp || 0,
                    'Clim': parsed.rewards?.clim || 0
                });
                if (parsed.rewards?.items?.length > 0) {
                    output += '**Items:** ' + parsed.rewards.items.join(', ') + '\n';
                }
                break;
            case 'get_log':
                output = RichFormatter.header(`${parsed.characterName}'s Quest Log`, '📖');
                output += RichFormatter.keyValue({
                    'Active': parsed.summary?.active || 0,
                    'Completed': parsed.summary?.completed || 0,
                    'Failed': parsed.summary?.failed || 0
                });
                if (parsed.quests?.length > 0) {
                    output += '\n';
                    parsed.quests.forEach((q: { name: string; status: string }) => {
                        const icon = q.status === 'completed' ? '✅' : q.status === 'failed' ? '❌' : '📜';
                        output += `${icon} **${q.name}** (${q.status})\n`;
                    });
                }
                break;
            case 'discord_journal': {
                // Chunk D3 — compact LLM-safe summary: names + statuses +
                // count only. The exact reward breakdowns live in the
                // QUEST_JOURNAL_JSON payload (sealed until completed).
                const journal = parsed.discordQuestJournal;
                output = RichFormatter.header(`Quest Journal — ${journal.tab}`, '📖');
                output += RichFormatter.keyValue({
                    'World': parsed.worldId ? `\`${parsed.worldId}\`` : 'All worlds',
                    'Tab': journal.tab,
                    'Quests': journal.quests.length
                });
                if (journal.quests.length > 0) {
                    output += '\n**Quests:**\n';
                    journal.quests.forEach((q: { name: string; status: string }) => {
                        output += `• **${q.name}** (${q.status})\n`;
                    });
                }
                break;
            }
            default:
                output = RichFormatter.header('Quest', '📜');
                if (parsed.message) output += parsed.message + '\n';
        }
    }

    // Chunk D3: the journal action carries its OWN JSON block tag so the
    // Discord consumer extracts QUEST_JOURNAL_JSON (the D1 COMBAT_TRACKER
    // pattern); every other action keeps QUEST_MANAGE.
    const embedTag = parsed.actionType === 'discord_journal' ? 'QUEST_JOURNAL' : 'QUEST_MANAGE';
    output += RichFormatter.embedJson(parsed, embedTag);

    return {
        content: [{
            type: 'text' as const,
            text: output
        }]
    };
}
