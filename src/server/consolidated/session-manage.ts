/**
 * Consolidated session_manage tool
 * Replaces: initialize_session, get_narrative_context
 * 2 tools → 1 tool with 2 actions (+ reset_campaign: campaign lifecycle wipe)
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { matchAction, isGuidingError } from '../../utils/fuzzy-enum.js';
import { RichFormatter } from '../utils/formatter.js';
import { getDb } from '../../storage/index.js';
import { getTenant } from '../../storage/tenant-context.js';
import { getCombatManager } from '../state/combat-manager.js';
import { PartyRepository } from '../../storage/repos/party.repo.js';
import { QuestRepository } from '../../storage/repos/quest.repo.js';
import { WorldRepository } from '../../storage/repos/world.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import type { SessionContext } from '../types.js';

export interface McpResponse {
    content: Array<{ type: 'text'; text: string }>;
}

const ACTIONS = ['initialize', 'get_context', 'reset_campaign'] as const;

type SessionAction = typeof ACTIONS[number];

// Alias map for fuzzy action matching
const ALIASES: Record<string, SessionAction> = {
    'init': 'initialize',
    'start': 'initialize',
    'setup': 'initialize',
    'initialize_session': 'initialize',
    'start_session': 'initialize',
    'context': 'get_context',
    'narrative': 'get_context',
    'narrative_context': 'get_context',
    'get_narrative': 'get_context',
    'summary': 'get_context',
    'wipe': 'reset_campaign',
    'wipe_campaign': 'reset_campaign',
    'reset': 'reset_campaign',
    'restart': 'reset_campaign',
    'restart_campaign': 'reset_campaign',
    'purge': 'reset_campaign',
    'clear': 'reset_campaign',
    'clear_campaign': 'reset_campaign',
    'new_campaign': 'reset_campaign',
    'start_fresh': 'reset_campaign'
};

// ── GM character creation onboarding gate ─────────────────────────────
// A campaign with no PCs must not let the LLM GM invent or auto-create
// them: flag the JSON payload and banner the rich-text response so the
// GM walks the player through Lyrian v0.13.3 creation first.
const GM_CHARACTER_CREATION_DIRECTIVE =
    'No player characters exist in this campaign. Before starting the adventure, offer the player TWO ways to create their character: ' +
    '(A) Build together right here using the PROGRESSIVE Lyrian Chronicles v0.13.3 character builder — call character_manage action "creation_start" ' +
    'and walk the player ONE STEP PER MESSAGE through the 7 canonical steps (ground truth: https://clio.angelssword.com/characterbuilder/index.html): ' +
    '1) Race (Primary Race -> Ancestry / Human +1 Main & +1 Sub / Demon House or Clan); ' +
    '2) Stats (Main Stats [5, 4, 4, 3] -> Sub Stats [5, 4, 3, 2, 1] -> Derived Stats Review & Confirm); ' +
    '3) Breakthroughs (300 creation-only EXP pool — unspent pool EXP is lost after Step 3; finalized via finalize_creation on commit); ' +
    '4) Classes (1000 EXP [+100 Human bonus] + 3 Interlude Points — unlock classes via unlock_class & internal levels 1-7 or spend spare IP on Train/Job); ' +
    '5) Skills (10 starting skill points + Class Step 2 grants; 1 skill point = +1 skill or +2 expertise); ' +
    '6) Equipment (3,000 Clim [+3,000 Rich Parents, +300 per Job IP] watching Burden Limit); ' +
    '7) Review & Finalize (Name, full sheet preview, explicit player confirmation -> creation_commit). ' +
    '(B) OR build on the official website at https://clio.angelssword.com/characterbuilder/index.html and export their `.aschar.json` file — ' +
    'if they cannot find the export button, tell them to open **My Characters** (`vault.html`), **hover over their character card**, and click the **save/export icon** to download the `.aschar.json` file, then drop it into chat (import it with character_manage action "import_aschar"). ' +
    'Players who build on the website can also keep their sheet open in their browser for Battle Mode! ' +
    'STOP after every step and wait for the player\'s reply. Do NOT rush ahead, chain steps, or one-shot character_manage "create" for a PC.';

function characterCreationBanner(): string {
    return '\n'
        + '> ⛔ **STOP — NO PLAYER CHARACTERS IN THIS CAMPAIGN**\n'
        + '> Do NOT invent, assume, rush ahead, or one-shot `character_manage` `create` for a PC.\n'
        + '> Offer the player **two options**:\n'
        + '> • **Option A (Web Builder + Import):** Build at `https://clio.angelssword.com/characterbuilder/index.html`, export the `.aschar.json` file (**My Characters → hover over the character → click the save icon**), and drop it into chat → import with `character_manage` action `import_aschar`. (Bonus: they can keep the web sheet open in their browser for Battle Mode!)\n'
        + '> • **Option B (Guided Builder Here):** Start the **progressive builder** with `character_manage` action `creation_start` and walk\n'
        + '> the player through **ONE step per message** (always STOP and wait for their reply!):\n'
        + '> 1. **Race** (`race` → `race_detail`) — Primary Race + Ancestry / Human (+1 Main, +1 Sub, +100 EXP) / Demon House\n'
        + '> 2. **Stats** (`main_stats` → `sub_stats` → `derived_review`) — Main `[5, 4, 4, 3]`, Sub `[5, 4, 3, 2, 1]`, confirm Derived Stats\n'
        + '> 3. **Breakthroughs** (`breakthroughs`) — 300 free creation-only EXP (+0 Spirit Core; unspent discarded at `finalize_creation`)\n'
        + '> 4. **Classes & Real-EXP Builds** (`classes`) — 1,000 EXP (+100 Human) & 3 IP (`unlock_class` / levels 1–7; e.g. Master Tier 1 [800] + Unlock Tier 2 [200], OR spend real EXP on extra Breakthroughs, OR mix Tier 1s; use `creation_status` `targetClass`/`buildGoal` to plan)\n'
        + '> 5. **Skills** (`skills`) — 10 starting points + Class Step 2 grants (1 pt = +1 skill or +2 expertise)\n'
        + '> 6. **Equipment** (`equipment`) — 3,000 Clim (+ Rich Parents / Job) watching Burden Limit\n'
        + '> 7. **Review & Finalize** (`review` → `creation_commit` with `playerConfirmedSheet: true`)\n';
}

function characterCreationGate(characterRepo: CharacterRepository) {
    const pcCount = characterRepo.countPlayerCharacters();
    const needsCharacterCreation = pcCount === 0;
    return {
        needsCharacterCreation,
        pcCount,
        ...(needsCharacterCreation ? { gmDirective: GM_CHARACTER_CREATION_DIRECTIVE } : {})
    };
}

function ensureDb() {
    const db = getDb();
    return {
        db,
        partyRepo: new PartyRepository(db),
        questRepo: new QuestRepository(db),
        worldRepo: new WorldRepository(db),
        characterRepo: new CharacterRepository(db)
    };
}

// Input schema
const SessionManageInputSchema = z.object({
    action: z.string().describe('Action: initialize, get_context'),

    // initialize fields
    worldId: z.string().optional().describe('World ID to load'),
    partyId: z.string().optional().describe('Party ID to load'),
    createNew: z.boolean().optional().default(false).describe('Create new session resources'),
    worldName: z.string().optional().describe('Name for new world'),
    partyName: z.string().optional().describe('Name for new party'),

    // get_context fields
    includeParty: z.boolean().optional().default(true).describe('Include party details'),
    includeQuests: z.boolean().optional().default(true).describe('Include active quests'),
    includeWorld: z.boolean().optional().default(true).describe('Include world state'),
    includeNarrative: z.boolean().optional().default(true).describe('Include recent player-visible narrative'),
    includeDmNotes: z.boolean().optional().default(false).describe('Include dm_only narrative notes (default false — Turn-0 safe)'),
    includeCombat: z.boolean().optional().default(true).describe('Include active combat'),
    narrativeLimit: z.number().int().min(1).max(50).optional().default(10).describe('Max narrative entries'),

    // reset_campaign fields
    confirm: z.boolean().optional().describe('Must be true to actually wipe; without it the action only previews the row counts per table')
});

type SessionManageInput = z.infer<typeof SessionManageInputSchema>;

const SessionManageActionSchemas = {
    initialize: {
        schema: SessionManageInputSchema.extend({ action: z.literal('initialize') }),
        aliases: ['init', 'start', 'setup', 'initialize_session', 'start_session'],
        description: 'Start or resume a session, optionally creating world and party resources'
    },
    get_context: {
        schema: SessionManageInputSchema.extend({ action: z.literal('get_context') }),
        aliases: ['context', 'narrative', 'narrative_context', 'get_narrative', 'summary'],
        description: 'Get narrative context for AI game mastering'
    },
    reset_campaign: {
        schema: SessionManageInputSchema.extend({ action: z.literal('reset_campaign') }),
        aliases: ['wipe', 'wipe_campaign', 'reset', 'restart', 'restart_campaign', 'purge', 'clear', 'clear_campaign', 'new_campaign', 'start_fresh'],
        description: 'Wipe the active campaign (confirm-gated): preview row counts, then delete every row on confirm: true; the campaign restarts empty'
    }
};

// ── Campaign wipe (reset_campaign) ─────────────────────────────────────
// The campaign database file IS the campaign: emptying every table leaves
// the campaign id, file, and schema intact, so initialize/seed_module
// restart it. Deletion rides the call's unit of work, so a failed wipe
// rolls back to the pre-wipe state.

/** Every user table in the campaign database, ordered so each table is
 *  emptied AFTER every table that references it. Foreign keys are ON and
 *  cannot be toggled inside the call's open transaction, so delete order
 *  is the only thing between a clean wipe and an FK violation. */
function campaignTablesInDeleteOrder(db: Database.Database): string[] {
    const tables = (db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all() as Array<{ name: string }>).map(row => row.name);

    const referencedBy = new Map<string, string[]>();
    for (const table of tables) referencedBy.set(table, []);
    for (const table of tables) {
        const fks = db.pragma(`foreign_key_list(${table})`) as Array<{ table: string }>;
        for (const fk of fks) {
            if (referencedBy.has(fk.table)) referencedBy.get(fk.table)!.push(table);
        }
    }

    const order: string[] = [];
    const done = new Set<string>();
    const visit = (table: string): void => {
        if (done.has(table)) return;
        done.add(table);
        for (const child of referencedBy.get(table)!) visit(child);
        order.push(table);
    };
    for (const table of tables) visit(table);
    return order;
}

/** Non-zero row counts per table — the preview and the wipe's deletion ledger. */
function campaignRowCounts(db: Database.Database, tables: string[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const table of tables) {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
        if (row.n > 0) counts[table] = row.n;
    }
    return counts;
}

const CAMPAIGN_RESTART_GUIDANCE = [
    'Restart this campaign with:',
    '- session_manage action "initialize" (createNew: true) — a fresh world + party, or',
    '- scene_manage action "seed_module" (e.g. module "fort-caen") — re-seed a premade module into the empty campaign.'
].join('\n');

async function handleResetCampaign(input: SessionManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const { db } = ensureDb();
    const tables = campaignTablesInDeleteOrder(db);
    const counts = campaignRowCounts(db, tables);
    const totalRows = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const campaignId = getTenant()?.campaignId;
    const campaignLabel = campaignId ?? 'local database';

    if (!input.confirm) {
        let output = RichFormatter.header('Campaign Reset — Preview', '🧹');
        output += RichFormatter.keyValue({
            'Campaign': campaignLabel,
            'Tables with data': Object.keys(counts).length,
            'Rows to delete': totalRows
        });
        if (totalRows > 0) {
            output += RichFormatter.section('Rows that would be deleted');
            output += RichFormatter.table(
                ['Table', 'Rows'],
                Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
            );
        } else {
            output += '\n*This campaign is already empty.*\n';
        }
        output += `\n${CAMPAIGN_RESTART_GUIDANCE}\n`;
        output += '\n> Nothing was deleted. Call again with `confirm: true` to wipe.\n';

        const result = {
            success: true,
            actionType: 'reset_campaign',
            confirmed: false,
            campaignId,
            rowCountByTable: counts,
            totalRows,
            message: 'Preview only — nothing deleted. Call again with confirm: true to wipe the campaign.',
            restart: CAMPAIGN_RESTART_GUIDANCE
        };
        output += RichFormatter.embedJson(result, 'SESSION_MANAGE');
        return { content: [{ type: 'text', text: output }] };
    }

    for (const table of tables) {
        db.exec(`DELETE FROM "${table}"`);
    }
    // In-memory combat engines cache wiped encounters; they rebuild from the
    // (empty) encounters table on next access, and a rolled-back wipe
    // restores the rows they would rebuild from.
    getCombatManager().clear();

    let output = RichFormatter.header('Campaign Wiped', '🧹');
    output += RichFormatter.keyValue({
        'Campaign': campaignLabel,
        'Tables cleared': tables.length,
        'Rows deleted': totalRows
    });
    output += `\n${CAMPAIGN_RESTART_GUIDANCE}\n`;

    const result = {
        success: true,
        actionType: 'reset_campaign',
        confirmed: true,
        campaignId,
        tablesCleared: tables.length,
        deletedRowCountByTable: counts,
        totalRowsDeleted: totalRows,
        message: 'Campaign wiped: every row deleted, schema and campaign id intact. Restart with initialize or seed_module.',
        restart: CAMPAIGN_RESTART_GUIDANCE
    };
    output += RichFormatter.embedJson(result, 'SESSION_MANAGE');
    return { content: [{ type: 'text', text: output }] };
}

// Action handlers
async function handleInitialize(input: SessionManageInput, ctx: SessionContext): Promise<McpResponse> {
    const { worldRepo, partyRepo, characterRepo } = ensureDb();
    const now = new Date().toISOString();

    let worldId = input.worldId;
    let partyId = input.partyId;
    const created: { world?: boolean; party?: boolean } = {};

    // Create or load world
    if (!worldId && input.createNew) {
        worldId = randomUUID();
        worldRepo.create({
            id: worldId,
            name: input.worldName || 'New World',
            seed: randomUUID().slice(0, 8),
            width: 100,
            height: 100,
            createdAt: now,
            updatedAt: now
        });
        created.world = true;
    } else if (!worldId) {
        // Try to find existing world
        const worlds = worldRepo.findAll();
        if (worlds.length > 0) {
            worldId = worlds[0].id;
        }
    }

    // Create or load party
    if (!partyId && input.createNew) {
        partyId = randomUUID();
        partyRepo.create({
            id: partyId,
            name: input.partyName || 'Adventuring Party',
            status: 'active',
            formation: 'standard',
            createdAt: now,
            updatedAt: now
        });
        created.party = true;
    } else if (!partyId) {
        // Try to find existing party
        const parties = partyRepo.findAll();
        if (parties.length > 0) {
            partyId = parties[0].id;
        }
    }

    // Get session state
    const world = worldId ? worldRepo.findById(worldId) : null;
    const party = partyId ? partyRepo.getPartyWithMembers(partyId) : null;

    // Onboarding gate: no PCs yet => banner the GM before anything else.
    const gate = characterCreationGate(characterRepo);

    let output = gate.needsCharacterCreation ? characterCreationBanner() : '';
    output += RichFormatter.header('Session Initialized', '🎮');
    output += RichFormatter.keyValue({
        'Session ID': ctx.sessionId,
        'World': world ? `${world.name} (${worldId})` : 'None',
        'Party': party ? `${party.name} (${partyId})` : 'None'
    });

    if (created.world || created.party) {
        output += RichFormatter.section('Created');
        if (created.world) output += `• New world: ${input.worldName || 'New World'}\n`;
        if (created.party) output += `• New party: ${input.partyName || 'Adventuring Party'}\n`;
    }

    if (party && party.members && party.members.length > 0) {
        output += RichFormatter.section('Party Members');
        const rows = party.members.map(m => [
            m.character.name,
            (m.character as any).characterClass || 'Adventurer',
            `${m.character.hp}/${m.character.maxHp}`,
            m.role === 'leader' ? '★' : ''
        ]);
        output += RichFormatter.table(['Name', 'Class', 'HP', 'Leader'], rows);
    }

    const result = {
        success: true,
        actionType: 'initialize',
        sessionId: ctx.sessionId,
        worldId,
        worldName: world?.name,
        partyId,
        partyName: party?.name,
        partyMembers: party?.members?.map(m => ({
            id: m.character.id,
            name: m.character.name,
            class: (m.character as any).characterClass,
            hp: m.character.hp,
            maxHp: m.character.maxHp,
            isLeader: m.role === 'leader'
        })) || [],
        created,
        ...gate
    };

    output += RichFormatter.embedJson(result, 'SESSION_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleGetContext(input: SessionManageInput, _ctx: SessionContext): Promise<McpResponse> {
    const { partyRepo, questRepo, worldRepo, characterRepo, db } = ensureDb();

    const context: Record<string, any> = {};

    // Get party context
    if (input.includeParty && input.partyId) {
        const party = partyRepo.getPartyWithMembers(input.partyId);
        if (party) {
            context.party = {
                id: party.id,
                name: party.name,
                members: party.members?.map(m => ({
                    id: m.character.id,
                    name: m.character.name,
                    level: m.character.level,
                    hp: m.character.hp,
                    maxHp: m.character.maxHp,
                    ac: m.character.ac,
                    conditions: [],
                    isLeader: m.role === 'leader'
                })) || []
            };
        }
    }

    // Get active quests
    if (input.includeQuests) {
        const allQuests = questRepo.findAll();
        const activeQuests = allQuests.filter((q: { status: string }) => q.status === 'active' || q.status === 'in_progress');
        context.quests = activeQuests.map((q: { id: string; name: string; status: string; objectives?: Array<{ completed: boolean; description?: string }> }) => ({
            id: q.id,
            title: q.name,
            status: q.status,
            currentObjective: q.objectives?.find((o: { completed: boolean; description?: string }) => !o.completed)?.description
        }));

        // V2-12: quest_manage:assign records the quest in the character's
        // quest_logs WITHOUT flipping quests.status — when the status filter
        // comes up empty, surface the assigned quests (deduped across
        // characters) so the GM immediately sees the party's active quests.
        if (context.quests.length === 0) {
            const logRows = db.prepare(
                'SELECT character_id, active_quests FROM quest_logs',
            ).all() as Array<{ character_id: string; active_quests: string }>;
            const seenQuestIds = new Set<string>();
            for (const row of logRows) {
                let activeQuestIds: string[] = [];
                try {
                    activeQuestIds = JSON.parse(row.active_quests);
                } catch {
                    continue; // malformed row: skip
                }
                for (const questId of activeQuestIds) {
                    if (seenQuestIds.has(questId)) continue;
                    seenQuestIds.add(questId);
                    const quest = questRepo.findById(questId);
                    if (!quest) continue;
                    context.quests.push({
                        id: quest.id,
                        title: quest.name,
                        status: quest.status,
                        currentObjective: quest.objectives.find((o: { completed: boolean; description?: string }) => !o.completed)?.description
                    });
                }
            }
        }
    }

    // Get world context
    if (input.includeWorld && input.worldId) {
        const world = worldRepo.findById(input.worldId);
        if (world) {
            context.world = {
                id: world.id,
                name: world.name,
                currentTime: (world.environment as any)?.timeOfDay || 'day'
            };

            // Get current location if party has position
            if (input.partyId) {
                const party = partyRepo.findById(input.partyId);
                if (party && (party as any).currentLocation) {
                    context.world.currentLocation = (party as any).currentLocation;
                }
            }
        }
    }

    // Get recent narrative (using direct SQL since no repo exists).
    // Default to player_visible notes scoped to worldId so Turn-0 get_context
    // never dumps dm_only faction/settlement spoilers.
    if (input.includeNarrative) {
        try {
            const clauses: string[] = [];
            const params: unknown[] = [];
            if (input.worldId) {
                clauses.push('world_id = ?');
                params.push(input.worldId);
            }
            if (!input.includeDmNotes) {
                clauses.push(`visibility = 'player_visible'`);
            }
            const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
            params.push(input.narrativeLimit || 10);
            const narratives = db.prepare(`
                SELECT id, type, content, created_at
                FROM narrative_notes
                ${where}
                ORDER BY created_at DESC
                LIMIT ?
            `).all(...params) as Array<{ id: string; type: string; content: string; created_at: string }>;
            context.narrative = narratives.map((n: { created_at: string; type: string; content: string }) => ({
                timestamp: n.created_at,
                type: n.type,
                content: n.content
            }));
        } catch {
            // narrative_notes table might not exist
            context.narrative = [];
        }
    }

    // Get active combat
    if (input.includeCombat) {
        // Check for active encounters
        try {
            const activeEncounters = db.prepare(`
                SELECT id, round, status, active_token_id
                FROM encounters
                WHERE status = 'active'
                ORDER BY updated_at DESC
                LIMIT 1
            `).all() as any[];

            if (activeEncounters.length > 0) {
                const enc = activeEncounters[0];
                context.activeCombat = {
                    encounterId: enc.id,
                    round: enc.round,
                    currentTurn: enc.active_token_id
                };
            }
        } catch {
            // No encounters table or no active combat
        }
    }

    // Build output
    // Onboarding gate: no PCs yet => banner the GM before anything else.
    const gate = characterCreationGate(characterRepo);

    let output = gate.needsCharacterCreation ? characterCreationBanner() : '';
    output += RichFormatter.header('Narrative Context', '📜');

    if (context.party) {
        output += RichFormatter.section('Party');
        output += `**${context.party.name}** (${context.party.members.length} members)\n`;
        for (const m of context.party.members) {
            const leaderMark = m.isLeader ? ' ★' : '';
            output += `• ${m.name}${leaderMark} - Level ${m.level} ${m.race} ${m.class} (HP: ${m.hp}/${m.maxHp})\n`;
        }
    }

    if (context.quests && context.quests.length > 0) {
        output += RichFormatter.section('Active Quests');
        for (const q of context.quests) {
            output += `• **${q.title}** [${q.status}]\n`;
            if (q.currentObjective) {
                output += `  → ${q.currentObjective}\n`;
            }
        }
    }

    if (context.world) {
        output += RichFormatter.section('World');
        output += `**${context.world.name}**`;
        if (context.world.currentLocation) {
            output += ` - Currently at: ${context.world.currentLocation}`;
        }
        output += '\n';
    }

    if (context.activeCombat) {
        output += RichFormatter.section('Active Combat');
        output += `Encounter: ${context.activeCombat.encounterId}\n`;
        output += `Round: ${context.activeCombat.round}\n`;
    }

    if (context.narrative && context.narrative.length > 0) {
        output += RichFormatter.section('Recent Events');
        for (const n of context.narrative.slice(0, 5)) {
            output += `• [${n.type}] ${n.content.substring(0, 100)}${n.content.length > 100 ? '...' : ''}\n`;
        }
    }

    const result = {
        success: true,
        actionType: 'get_context',
        ...context,
        ...gate
    };

    output += RichFormatter.embedJson(result, 'SESSION_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

// Main handler
export async function handleSessionManage(args: unknown, ctx: SessionContext): Promise<McpResponse> {
    const input = SessionManageInputSchema.parse(args);
    const matchResult = matchAction(input.action, ACTIONS, ALIASES, 0.6);

    if (isGuidingError(matchResult)) {
        let output = RichFormatter.error(`Unknown action: "${input.action}"`);
        output += `\nAvailable actions: ${ACTIONS.join(', ')}`;
        if (matchResult.suggestions.length > 0) {
            output += `\nDid you mean: ${matchResult.suggestions.map(s => `"${s.value}" (${Math.round(s.similarity * 100)}%)`).join(', ')}?`;
        }
        output += RichFormatter.embedJson(matchResult, 'SESSION_MANAGE');
        return { content: [{ type: 'text', text: output }] };
    }

    switch (matchResult.matched) {
        case 'initialize':
            return handleInitialize(input, ctx);
        case 'get_context':
            return handleGetContext(input, ctx);
        case 'reset_campaign':
            return handleResetCampaign(input, ctx);
        default:
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unhandled action: ${matchResult.matched}`) +
                        RichFormatter.embedJson({ error: true, message: `Unhandled: ${matchResult.matched}` }, 'SESSION_MANAGE')
                }]
            };
    }
}

// Tool definition for registration
export const SessionManageTool = {
    name: 'session_manage',
    description: `Session lifecycle and narrative context for AI game mastering.

🎮 SESSION WORKFLOW:
1. initialize - Start/resume session (loads or creates world + party)
2. get_context - Get comprehensive context for AI decision-making
3. reset_campaign - WIPE the active campaign (confirm-gated). Call once to
   preview row counts per table, then call with confirm: true to delete every
   row. Schema + campaign id survive; restart with initialize or
   scene_manage seed_module.

📋 CONTEXT INCLUDES:
- Party members with HP, level, class
- Active quests and current objectives
- World state (time, location, weather)
- Recent narrative events
- Active combat status

💡 AI USAGE:
Call get_context at conversation start to understand game state.
Inject context into system prompt for informed storytelling.
Use reset_campaign to clear test debris (stray NPCs, half-built characters)
and start the campaign fresh — never wipe without showing the preview first.

Actions: initialize, get_context, reset_campaign
Aliases: init/start→initialize, context/narrative→get_context, wipe/reset/restart/purge/clear→reset_campaign`,
    actionSchemas: SessionManageActionSchemas,
    inputSchema: SessionManageInputSchema
};
