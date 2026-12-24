import { z } from 'zod';

// Party status enum
export const PartyStatusSchema = z.enum(['active', 'dormant', 'archived']);
export type PartyStatus = z.infer<typeof PartyStatusSchema>;

/**
 * @deprecated Legacy 5e junction role — Lyrian campaigns use `lyrianRole`
 * (P9.4 party meta roles). Kept at P12.4: party.repo.ts role hydration + the junction role field (below) use it.
 */
export const MemberRoleSchema = z.enum(['leader', 'member', 'companion', 'hireling', 'prisoner', 'mount']);
export type MemberRole = z.infer<typeof MemberRoleSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 — PARTY ROLES & ARC PHASES (P9.4)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Lyrian party meta roles — rulebook-0.13.3.md §Party Roles (L1524-1575):
 * "Party roles are meta roles that are assigned to each member. Each role
 * has specific responsibilities." Standard roles (1-4 players) are
 * "critical and should be assigned"; the extended roles exist "to give
 * everyone something unique to do in larger capacity games" (5+ players).
 */
export const LyrianPartyRoleSchema = z.enum([
    'captain',
    'quartermaster',
    'information_officer',
    'historian',
    'vice_captain',
    'battle_tactician'
]);
export type LyrianPartyRole = z.infer<typeof LyrianPartyRoleSchema>;

export interface LyrianPartyRoleInfo {
    /** Rulebook display name. */
    name: string;
    /** 'standard' = 1-4 players (critical); 'extended' = 5+ players. */
    tier: 'standard' | 'extended';
    /** Role responsibilities (canon, single-spaced). */
    duties: string;
    /** Canon "Great for:" guidance, when the rulebook states it. */
    greatFor?: string;
}

/** Canonical role descriptions/duties table (§Party Roles, L1524-1575). */
export const LYRIAN_PARTY_ROLES: Readonly<Record<LyrianPartyRole, LyrianPartyRoleInfo>> = {
    captain: {
        name: 'Captain',
        tier: 'standard',
        duties: 'Makes major decisions in the party\'s direction: what the party does, when to rest, which path to take. Listens to party member input but has the final say in decision making.',
        greatFor: 'Strong-willed characters and characters who are able to lead the party into battles.'
    },
    quartermaster: {
        name: 'Quartermaster',
        tier: 'standard',
        duties: 'Records all group loot and group resources and distributes loot fairly; subtracts rations from the group total; keeps track of expendables and Clim; makes group purchases and ensures the party has enough supplies for the journey ahead.',
        greatFor: 'Mercantile and Artisan characters who are good with money and have abilities that reduce the group\'s costs.'
    },
    information_officer: {
        name: 'Information Officer',
        tier: 'standard',
        duties: 'Keeps track of important information learned through the travels: records any clues the party comes across and is ready to advise the party on things of note.',
        greatFor: 'Cunning characters that can obtain information and keep the group alert to any new developments.'
    },
    historian: {
        name: 'Historian',
        tier: 'standard',
        duties: 'Writes an in-character journal of the travels; when each log is submitted the GM may grant bonus party experience for the entries. With fewer than 4 players the role can be shared, taking turns writing in the log.',
        greatFor: 'All characters, especially those with interesting points of view that can be reflected in the writing.'
    },
    vice_captain: {
        name: 'Vice Captain',
        tier: 'extended',
        duties: 'The right hand person of the Captain and the lead counsel for the Captain; makes sure that everyone else is properly fulfilling their Party Roles.'
    },
    battle_tactician: {
        name: 'Battle Tactician',
        tier: 'extended',
        duties: 'Notes particularly dangerous enemies and their patterns/attacks; finds weaknesses in enemy formations or attack patterns; gives in-character and out-of-character advice to players struggling with combat decisions.',
        greatFor: 'Experienced players.'
    }
};

/**
 * Lyrian arc phases — rulebook-0.13.3.md §Gameplay Flow (L1577-1620):
 * "The basic gameflow of the game is as follows: Prologue Travel or Mystery
 * Conflict Rest Climax Interlude." Campaigns are "divided into smaller
 * arcs"; episodes loop travel/mystery → conflict → intermission.
 */
export const LyrianArcPhaseSchema = z.enum([
    'prologue',
    'travel_mystery',
    'conflict',
    'rest',
    'climax',
    'intermission',
    'interlude'
]);
export type LyrianArcPhase = z.infer<typeof LyrianArcPhaseSchema>;

/**
 * Canonical arc phase order (§Gameplay Flow, L1583). 'intermission' is the
 * GM-declared break between arcs (L1574; episodes loop travel/mystery ->
 * conflict -> intermission, L1608) — the engine tracks it between climax
 * and interlude.
 */
export const LYRIAN_ARC_PHASE_ORDER: readonly LyrianArcPhase[] = [
    'prologue',
    'travel_mystery',
    'conflict',
    'rest',
    'climax',
    'intermission',
    'interlude'
];

export interface LyrianArcPhaseInfo {
    /** Rulebook display name. */
    name: string;
    /** Phase guidance (canon, single-spaced). */
    guidance: string;
}

/** Phase guidance table (§Gameplay Flow, L1585-1620). */
export const LYRIAN_ARC_PHASES: Readonly<Record<LyrianArcPhase, LyrianArcPhaseInfo>> = {
    prologue: {
        name: 'Prologue',
        guidance: 'When things get rolling and the characters are thrust into the story (meeting at a tavern, accepting a quest, a sudden monster attack). The GM declares the start of a new arc here.'
    },
    travel_mystery: {
        name: 'Travel or Mystery',
        guidance: 'The buildup to the adventure: the party travels to a location or unravels a mystery that eventually leads them to conflict.'
    },
    conflict: {
        name: 'Conflict',
        guidance: 'A skill challenge, dilemma, or combat where the players fight for what matters to them. Always ends with a conflict resolution phase: experience is awarded and players get a short time to take care of loose ends.'
    },
    rest: {
        name: 'Rest',
        guidance: 'GM-declared respite: players regain HP and their ability to regain Mana from food; each player may use one rest action; players may spend EXP on new skills and abilities (not classes).'
    },
    climax: {
        name: 'Climax',
        guidance: 'The encounter with the final issue of the arc — a boss battle, a debate to sway the ear of a royal, or a daring escape. Still a conflict with a resolution phase, then moves on to interlude.'
    },
    intermission: {
        name: 'Intermission',
        guidance: 'GM-declared break between arcs: "The GM will generally declare the start of Prologue and Intermission phases" (L1574); episodes loop travel/mystery -> conflict -> intermission (L1608). Players may still spend EXP on new skills and abilities, but cannot purchase new classes during Intermissions (L1596) — distinct from the Interlude phase, where Interlude Points are granted and classes are purchased.'
    },
    interlude: {
        name: 'Interlude',
        guidance: 'The time between adventures: characters pursue love, hobby and coin, and spend EXP on new classes, skills and languages. Interlude Points (and matching Errand Points, 1:1) are granted at the interlude; unspent interlude points "do not carry over between interludes and are lost at the start of the next arc" (L982).'
    }
};

// Character type enum (to distinguish PCs from NPCs/enemies)
export const CharacterTypeSchema = z.enum(['pc', 'npc', 'enemy', 'neutral']);
export type CharacterType = z.infer<typeof CharacterTypeSchema>;

// Party schema
export const PartySchema = z.object({
    id: z.string(),
    name: z.string().min(1),
    description: z.string().optional(),
    worldId: z.string().optional(),
    status: PartyStatusSchema.default('active'),
    currentLocation: z.string().optional(),
    currentQuestId: z.string().optional(),
    formation: z.string().default('standard'),
    // NEW: Position fields for world map location tracking
    positionX: z.number().int().nonnegative().optional(),
    positionY: z.number().int().nonnegative().optional(),
    currentPOI: z.string().optional(), // Structure ID if at a POI
    // P9.4: Lyrian episodic arc phase (§Gameplay Flow, L1577-1620). Additive.
    arcPhase: LyrianArcPhaseSchema.optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    lastPlayedAt: z.string().datetime().optional(),
});

export type Party = z.infer<typeof PartySchema>;

// Party member junction schema
export const PartyMemberSchema = z.object({
    id: z.string(),
    partyId: z.string(),
    characterId: z.string(),
    /**
     * @deprecated Legacy 5e junction role — Lyrian meta roles use
     * `lyrianRole`. Kept at P12.4: party.repo.ts hydrates the role column; PartyMemberSchema defaults it.
     */
    role: MemberRoleSchema.default('member'),
    // P9.4: Lyrian party meta role (§Party Roles, L1524-1575). Additive.
    lyrianRole: LyrianPartyRoleSchema.optional(),
    isActive: z.boolean().default(false),
    position: z.number().int().optional(),
    sharePercentage: z.number().int().min(0).max(100).default(100),
    joinedAt: z.string().datetime(),
    notes: z.string().optional(),
});

export type PartyMember = z.infer<typeof PartyMemberSchema>;

// Extended party member with embedded character data
export const PartyMemberWithCharacterSchema = PartyMemberSchema.extend({
    character: z.object({
        id: z.string(),
        name: z.string(),
        hp: z.number(),
        maxHp: z.number(),
        ac: z.number(),
        level: z.number(),
        stats: z.object({
            str: z.number(),
            dex: z.number(),
            con: z.number(),
            int: z.number(),
            wis: z.number(),
            cha: z.number(),
        }),
        behavior: z.string().optional(),
        characterType: CharacterTypeSchema.optional(),
        mainStats: z.object({
            power: z.number(),
            focus: z.number(),
            agility: z.number(),
            toughness: z.number(),
        }).optional(),
    }),
});

export type PartyMemberWithCharacter = z.infer<typeof PartyMemberWithCharacterSchema>;

// Full party with embedded members
export const PartyWithMembersSchema = PartySchema.extend({
    members: z.array(PartyMemberWithCharacterSchema),
    leader: PartyMemberWithCharacterSchema.optional(),
    activeCharacter: PartyMemberWithCharacterSchema.optional(),
    memberCount: z.number().int(),
});

export type PartyWithMembers = z.infer<typeof PartyWithMembersSchema>;

// NEW: Party position type
export interface PartyPosition {
    x: number;
    y: number;
    locationName: string;
    poiId?: string;
}

// Party context for LLM (optimized structure)
export const PartyContextSchema = z.object({
    party: z.object({
        id: z.string(),
        name: z.string(),
        status: PartyStatusSchema,
        location: z.string().optional(),
        formation: z.string(),
    }),
    leader: z.object({
        id: z.string(),
        name: z.string(),
        hp: z.number(),
        maxHp: z.number(),
        level: z.number(),
    }).optional(),
    activeCharacter: z.object({
        id: z.string(),
        name: z.string(),
        hp: z.number(),
        maxHp: z.number(),
        level: z.number(),
        conditions: z.array(z.string()).optional(),
    }).optional(),
    members: z.array(z.object({
        name: z.string(),
        role: MemberRoleSchema,
        hp: z.string(), // "85/85" format for compactness
        status: z.string().optional(),
    })),
    activeQuest: z.object({
        name: z.string(),
        currentObjective: z.string().optional(),
        progress: z.string().optional(),
    }).optional(),
    recentEvents: z.array(z.string()).optional(),
});

export type PartyContext = z.infer<typeof PartyContextSchema>;
