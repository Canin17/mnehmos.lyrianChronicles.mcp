import { z } from 'zod';

export const QuestSchema = z.object({
    id: z.string(),
    worldId: z.string(),
    name: z.string(),
    description: z.string(),
    status: z.enum(['available', 'active', 'completed', 'failed']),
    objectives: z.array(z.object({
        id: z.string(),
        description: z.string(),
        type: z.enum(['kill', 'collect', 'deliver', 'explore', 'interact', 'custom']),
        target: z.string(), // Entity ID, item ID, location, etc.
        required: z.number().int().min(1),
        current: z.number().int().min(0).default(0),
        completed: z.boolean().default(false)
    })),
    rewards: z.object({
        experience: z.number().int().min(0).default(0),
        clim: z.number().int().min(0).default(0),
        items: z.array(z.string()).default([]), // Item IDs
        interludePoints: z.number().int().min(0).default(0), // Lyrian interlude-point grants (module reward tables)
    }),
    prerequisites: z.array(z.string()).default([]), // Quest IDs that must be completed first
    giver: z.string().optional(), // NPC ID
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime()
});

export const QuestLogSchema = z.object({
    characterId: z.string(),
    activeQuests: z.array(z.string()), // Quest IDs
    completedQuests: z.array(z.string()),
    failedQuests: z.array(z.string())
});

export type Quest = z.infer<typeof QuestSchema>;
export type QuestLog = z.infer<typeof QuestLogSchema>;
