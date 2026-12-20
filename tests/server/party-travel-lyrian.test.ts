/**
 * P9.4 — Lyrian Party Roles, Arc Phase & Stealthy Travel.
 *
 * Canon (rulebook-0.13.3.md):
 * - §Party Roles (L1524-1575): six meta roles — Captain, Quartermaster,
 *   Information Officer, Historian (standard, 1-4 players) plus Vice
 *   Captain and Battle Tactician (extended, 5+ players) — each with
 *   specific responsibilities.
 * - §Gameplay Flow (L1577-1620): Prologue → Travel or Mystery → Conflict →
 *   Rest → Climax → Interlude; interludes are when EXP is spent on classes/
 *   skills/languages, IP/EP are granted per the interlude guide, and
 *   "Interlude points do not carry over between interludes and are lost at
 *   the start of the next arc." The GM also declares Intermission phases —
 *   breaks between arcs (L1574); episodes loop travel/mystery → conflict →
 *   intermission (L1608), and new classes cannot be purchased during
 *   Intermissions (L1596). The engine tracks 'intermission' between climax
 *   and interlude.
 * - §Traveling Stealthily (L1486-1494): "a group moves at half speed";
 *   "everyone rolls a stealth check. Then, you take the average of the
 *   highest and lowest check and use that as your group's stealth"; a
 *   separate scout stays "300ft+" away and "rolls their stealth
 *   individually"; NPCs spot with "10 + Perception bonus"; "If no
 *   perception check beats the other party's stealth, they are surprised."
 * - §Starvation (L1522): "travel speed is decreased by 25%" at any
 *   starvation level (P9.2 sustenance constant).
 */
import { handlePartyManage } from '../../src/server/consolidated/party-manage.js';
import { handleTravelManage } from '../../src/server/consolidated/travel-manage.js';
import {
    LYRIAN_PARTY_ROLES,
    LYRIAN_ARC_PHASES,
    LYRIAN_ARC_PHASE_ORDER,
    LyrianPartyRoleSchema
} from '../../src/schema/party.js';
import { getDb, closeDb } from '../../src/storage/index.js';
import { CharacterRepository } from '../../src/storage/repos/character.repo.js';
import { PartyRepository } from '../../src/storage/repos/party.repo.js';
import { getNpcPassivePerception } from '../../src/engine/social/stealth-perception.js';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';

const ctx = { sessionId: 'test-session' };

function extractPartyJson(text: string): any {
    const match = text.match(/<!-- PARTY_MANAGE_JSON\n([\s\S]*?)\nPARTY_MANAGE_JSON -->/);
    if (match) return JSON.parse(match[1]);
    return JSON.parse(text);
}

function extractTravelJson(text: string): any {
    const match = text.match(/<!-- TRAVEL_MANAGE_JSON\n([\s\S]*?)\nTRAVEL_MANAGE_JSON -->/);
    if (match) return JSON.parse(match[1]);
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) return parsed;
    } catch { /* not JSON */ }
    return { error: 'parse_failed', rawText: text };
}

let lyraId: string;   // stealthy PC (Cunning 8, Stealth 8)
let bromId: string;   // second PC (Cunning 4, Stealth 4)
let lookoutId: string; // NPC observer, passive Perception 15 (WIS 14 +2, bonus 3)
let sentryId: string;  // NPC observer, passive Perception 9 (WIS 8 -1, bonus 0)
let partyId: string;
let poiId: string;

function createLyrianCharacter(id: string, name: string, overrides: Record<string, unknown> = {}) {
    const now = new Date().toISOString();
    const charRepo = new CharacterRepository(getDb());
    charRepo.create({
        id,
        name,
        hp: 30,
        maxHp: 30,
        characterType: 'pc',
        stats: { str: 12, dex: 12, con: 12, int: 10, wis: 10, cha: 10 },
        subStats: { fitness: 5, cunning: 5, reason: 3, awareness: 3, presence: 3 },
        skills: {},
        createdAt: now,
        updatedAt: now,
        ...overrides
    } as any);
}

beforeEach(() => {
    closeDb();
    const db = getDb(':memory:');
    const now = new Date().toISOString();

    lyraId = randomUUID();
    bromId = randomUUID();
    lookoutId = randomUUID();
    sentryId = randomUUID();

    createLyrianCharacter(lyraId, 'Lyra', {
        subStats: { fitness: 6, cunning: 8, reason: 4, awareness: 4, presence: 4 },
        skills: { stealth: 8, perception: 5 }
    });
    createLyrianCharacter(bromId, 'Brom', {
        subStats: { fitness: 6, cunning: 4, reason: 3, awareness: 4, presence: 3 },
        skills: { stealth: 4, perception: 3 }
    });
    // NPC observers use passive perception: 10 + Perception bonus. They must
    // stay on the legacy 5e path (no subStats) so the bonus is WIS-mod based.
    createLyrianCharacter(lookoutId, 'Lookout', {
        characterType: 'npc',
        stats: { str: 10, dex: 12, con: 10, int: 10, wis: 14, cha: 10 },
        subStats: undefined,
        perceptionBonus: 3
    });
    createLyrianCharacter(sentryId, 'Sentry', {
        characterType: 'npc',
        stats: { str: 10, dex: 10, con: 10, int: 10, wis: 8, cha: 10 },
        subStats: undefined,
        perceptionBonus: 0
    });

    const partyRepo = new PartyRepository(db);
    partyId = randomUUID();
    partyRepo.create({
        id: partyId,
        name: 'Fort Caen Company',
        createdAt: now,
        updatedAt: now
    });
    partyRepo.addMember({
        id: randomUUID(),
        partyId,
        characterId: lyraId,
        role: 'leader',
        isActive: true,
        position: 0,
        sharePercentage: 50,
        joinedAt: now
    });
    partyRepo.addMember({
        id: randomUUID(),
        partyId,
        characterId: bromId,
        role: 'member',
        isActive: false,
        position: 1,
        sharePercentage: 50,
        joinedAt: now
    });

    // POI table (snake_case, matching the implementation) + a discovered POI.
    db.exec(`
        CREATE TABLE IF NOT EXISTS pois (
            id TEXT PRIMARY KEY,
            worldId TEXT,
            name TEXT,
            type TEXT,
            x INTEGER,
            y INTEGER,
            discoveryState TEXT DEFAULT 'unknown',
            discoveryDc INTEGER DEFAULT 15,
            networkId TEXT,
            created_at TEXT,
            updated_at TEXT
        )
    `);
    poiId = randomUUID();
    db.prepare(`
        INSERT INTO pois (id, worldId, name, type, x, y, discoveryState, discoveryDc, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(poiId, 'world-1', 'Fort Caen', 'fort', 10, 20, 'discovered', 15, now, now);
});

afterEach(() => {
    closeDb();
});

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN PARTY ROLES
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian party roles (P9.4)', () => {
    it('carries the six canonical roles with duties and standard/extended tiers', () => {
        const expected = LyrianPartyRoleSchema.options;
        expect(expected).toEqual([
            'captain', 'quartermaster', 'information_officer', 'historian',
            'vice_captain', 'battle_tactician'
        ]);
        for (const role of expected) {
            const info = LYRIAN_PARTY_ROLES[role];
            expect(info.name).toBeTruthy();
            expect(info.duties).toBeTruthy();
            expect(['standard', 'extended']).toContain(info.tier);
        }
        // Standard (1-4 players) vs Extended (5+ players) split per canon.
        expect(['captain', 'quartermaster', 'information_officer', 'historian']
            .every(r => LYRIAN_PARTY_ROLES[r as keyof typeof LYRIAN_PARTY_ROLES].tier === 'standard')).toBe(true);
        expect(['vice_captain', 'battle_tactician']
            .every(r => LYRIAN_PARTY_ROLES[r as keyof typeof LYRIAN_PARTY_ROLES].tier === 'extended')).toBe(true);
    });

    it('assign_role assigns every canonical role and returns its duties', async () => {
        for (const role of LyrianPartyRoleSchema.options) {
            const result = await handlePartyManage({
                action: 'assign_role',
                partyId,
                characterId: lyraId,
                lyrianRole: role
            }, ctx);
            const data = extractPartyJson(result.content[0].text);
            expect(data.success).toBe(true);
            expect(data.lyrianRole).toBe(role);
            expect(data.roleInfo.name).toBe(LYRIAN_PARTY_ROLES[role].name);
            expect(data.roleInfo.duties).toBe(LYRIAN_PARTY_ROLES[role].duties);
            expect(data.roleInfo.tier).toBe(LYRIAN_PARTY_ROLES[role].tier);
        }
    });

    it('persists lyrianRole and surfaces it on get_members', async () => {
        await handlePartyManage({
            action: 'assign_role',
            partyId,
            characterId: bromId,
            lyrianRole: 'quartermaster'
        }, ctx);

        const result = await handlePartyManage({ action: 'get_members', partyId }, ctx);
        const data = extractPartyJson(result.content[0].text);
        const brom = data.members.find((m: any) => m.characterId === bromId);
        expect(brom.lyrianRole).toBe('quartermaster');
    });

    it('add_member accepts lyrianRole and returns the role duties', async () => {
        const result = await handlePartyManage({
            action: 'add_member',
            partyId,
            characterId: lookoutId,
            lyrianRole: 'historian'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.member.lyrianRole).toBe('historian');
        expect(data.roleInfo.name).toBe(LYRIAN_PARTY_ROLES.historian.name);
    });

    it('update_member changes lyrianRole', async () => {
        await handlePartyManage({
            action: 'assign_role', partyId, characterId: lyraId, lyrianRole: 'captain'
        }, ctx);
        const result = await handlePartyManage({
            action: 'update_member',
            partyId,
            characterId: lyraId,
            lyrianRole: 'battle_tactician'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.lyrianRole).toBe('battle_tactician');
    });

    it('rejects a non-canonical role', async () => {
        const result = await handlePartyManage({
            action: 'assign_role',
            partyId,
            characterId: lyraId,
            lyrianRole: 'cook'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.error).toBe('validation_error');
    });

    it('keeps the legacy member role working (backward compatibility)', async () => {
        const result = await handlePartyManage({
            action: 'add_member',
            partyId,
            characterId: sentryId,
            role: 'companion'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.member.role).toBe('companion');
        expect(data.member.lyrianRole).toBeUndefined();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN ARC PHASES
// ═══════════════════════════════════════════════════════════════════════════

describe('Lyrian arc phases (P9.4)', () => {
    it('carries the seven canonical phases in flow order with guidance', () => {
        expect(LYRIAN_ARC_PHASE_ORDER).toEqual([
            'prologue', 'travel_mystery', 'conflict', 'rest', 'climax', 'intermission', 'interlude'
        ]);
        for (const phase of LYRIAN_ARC_PHASE_ORDER) {
            expect(LYRIAN_ARC_PHASES[phase].name).toBeTruthy();
            expect(LYRIAN_ARC_PHASES[phase].guidance).toBeTruthy();
        }
    });

    it('accepts intermission between climax and interlude with its canon guidance', async () => {
        // RL-01: the GM-declared break between arcs (L1574) is a tracked phase.
        const i = LYRIAN_ARC_PHASE_ORDER.indexOf('intermission');
        expect(LYRIAN_ARC_PHASE_ORDER[i - 1]).toBe('climax');
        expect(LYRIAN_ARC_PHASE_ORDER[i + 1]).toBe('interlude');

        const set = await handlePartyManage({
            action: 'set_arc_phase', partyId, arcPhase: 'intermission'
        }, ctx);
        const data = extractPartyJson(set.content[0].text);
        expect(data.success).toBe(true);
        expect(data.arcPhase).toBe('intermission');
        expect(data.guidance.name).toBe('Intermission');
        // No new class purchases during Intermissions (L1596).
        expect(LYRIAN_ARC_PHASES.intermission.guidance).toMatch(/cannot purchase new classes/);
    });

    it('set_arc_phase / get_arc_phase track the canonical flow', async () => {
        for (const phase of LYRIAN_ARC_PHASE_ORDER) {
            const set = await handlePartyManage({
                action: 'set_arc_phase', partyId, arcPhase: phase
            }, ctx);
            const setData = extractPartyJson(set.content[0].text);
            expect(setData.success).toBe(true);
            expect(setData.arcPhase).toBe(phase);
            expect(setData.guidance.name).toBe(LYRIAN_ARC_PHASES[phase].name);

            const get = await handlePartyManage({ action: 'get_arc_phase', partyId }, ctx);
            const getData = extractPartyJson(get.content[0].text);
            expect(getData.arcPhase).toBe(phase);
            expect(getData.guidance.guidance).toBe(LYRIAN_ARC_PHASES[phase].guidance);
        }
    });

    it('update surfaces arcPhase and get returns it', async () => {
        const update = await handlePartyManage({
            action: 'update', partyId, arcPhase: 'conflict'
        }, ctx);
        expect(extractPartyJson(update.content[0].text).arcPhase).toBe('conflict');

        const get = await handlePartyManage({ action: 'get', partyId }, ctx);
        expect(extractPartyJson(get.content[0].text).arcPhase).toBe('conflict');
    });

    it('entering interlude grants IP and matching EP (1:1) to every member', async () => {
        const result = await handlePartyManage({
            action: 'set_arc_phase', partyId, arcPhase: 'interlude', ipGranted: 2
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.interludeEconomy).toBeTruthy();
        expect(data.interludeEconomy.entered).toBe(true);
        expect(data.interludeEconomy.ipGranted).toBe(2);
        expect(data.interludeEconomy.epGranted).toBe(2);

        const charRepo = new CharacterRepository(getDb());
        for (const charId of [lyraId, bromId]) {
            const char: any = charRepo.findById(charId);
            expect(char.interludePoints).toBe(2);
            expect(char.errandPoints).toBe(2);
        }
    });

    it('leaving interlude clears unspent IP/EP', async () => {
        await handlePartyManage({
            action: 'set_arc_phase', partyId, arcPhase: 'interlude', ipGranted: 2
        }, ctx);
        const result = await handlePartyManage({
            action: 'set_arc_phase', partyId, arcPhase: 'prologue'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.interludeEconomy.entered).toBe(false);
        // Party-level totals: 2 members × 2 unspent IP/EP each.
        expect(data.interludeEconomy.discarded.interludePoints).toBe(4);
        expect(data.interludeEconomy.discarded.errandPoints).toBe(4);

        const charRepo = new CharacterRepository(getDb());
        for (const charId of [lyraId, bromId]) {
            const char: any = charRepo.findById(charId);
            expect(char.interludePoints).toBe(0);
            expect(char.errandPoints).toBe(0);
        }
    });

    it('rejects a non-canonical phase', async () => {
        const result = await handlePartyManage({
            action: 'set_arc_phase', partyId, arcPhase: 'bedtime'
        }, ctx);
        const data = extractPartyJson(result.content[0].text);
        expect(data.error).toBe('validation_error');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// STEALTHY TRAVEL
// ═══════════════════════════════════════════════════════════════════════════

describe('Stealthy travel (P9.4)', () => {
    it('halves travel speed and doubles travel time', async () => {
        const result = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            seed: 'p9-4-stealth'
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.actionType).toBe('travel_stealthily');
        expect(data.stealthyTravel.speed.baseSpeedMultiplier).toBe(1);
        expect(data.stealthyTravel.speed.stealthSpeedMultiplier).toBe(0.5);
        expect(data.stealthyTravel.speed.starvationPenaltyApplied).toBe(false);
        expect(data.stealthyTravel.speed.effectiveSpeedMultiplier).toBe(0.5);
        expect(data.stealthyTravel.speed.travelTimeMultiplier).toBe(2);
    });

    it('applies the -25% starvation penalty when any member starves', async () => {
        new CharacterRepository(getDb()).update(bromId, { starvationLevel: 1 } as any);

        const result = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            seed: 'p9-4-starving'
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        expect(data.stealthyTravel.speed.starvationPenaltyApplied).toBe(true);
        expect(data.stealthyTravel.speed.starvingMembers).toContain('Brom');
        expect(data.stealthyTravel.speed.effectiveSpeedMultiplier).toBe(0.375);
        expect(data.stealthyTravel.speed.travelTimeMultiplier).toBe(2.67);
    });

    it('resolves party stealth as the average of highest & lowest, rounded down', async () => {
        const result = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            seed: 'p9-4-average'
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        const stealth = data.stealthyTravel.stealth;
        expect(stealth.members.length).toBe(2);
        for (const member of stealth.members) {
            expect(member.roll).toBeGreaterThanOrEqual(1);
            expect(member.roll).toBeLessThanOrEqual(20);
            expect(member.total).toBe(member.roll + member.modifier);
        }
        const totals = stealth.members.map((m: any) => m.total);
        const expected = Math.floor((Math.max(...totals) + Math.min(...totals)) / 2);
        expect(stealth.partyStealth).toBe(expected);
    });

    it('NPC observers use passive perception (10 + bonus) and report surprise', async () => {
        const result = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            observerIds: [sentryId],
            seed: 'p9-4-surprised'
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        const stealth = data.stealthyTravel.stealth;
        expect(stealth.observers.length).toBe(1);
        const observer = stealth.observers[0];
        expect(observer.passive).toBe(true);
        // Sentry: WIS 8 (-1) + perceptionBonus 0 → 10 - 1 = 9.
        expect(observer.perceptionTotal).toBe(9);
        expect(observer.spotted).toBe(false);
        // Lyra (Cunning 8 + Stealth 8) guarantees the party beats 9 → but the
        // AVERAGE must still beat it for surprise; verify against the canon rule.
        expect(stealth.surprised).toBe(true);
        // The passive value matches the engine helper.
        const sentry: any = new CharacterRepository(getDb()).findById(sentryId);
        expect(getNpcPassivePerception(sentry)).toBe(9);
    });

    it('flags scout separation below the canonical 300ft', async () => {
        const short = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            scoutId: bromId,
            scoutDistanceFeet: 150,
            seed: 'p9-4-scout-short'
        }, ctx);
        const shortData = extractTravelJson(short.content[0].text);
        const scout = shortData.stealthyTravel.scout;
        expect(scout.scoutName).toBe('Brom');
        expect(scout.distanceFeet).toBe(150);
        expect(scout.canonicalMinimumFt).toBe(300);
        expect(scout.meetsCanonicalSeparation).toBe(false);
        expect(typeof scout.individualStealthTotal).toBe('number');

        const proper = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            scoutId: bromId,
            scoutDistanceFeet: 300,
            seed: 'p9-4-scout-ok'
        }, ctx);
        const properData = extractTravelJson(proper.content[0].text);
        expect(properData.stealthyTravel.scout.meetsCanonicalSeparation).toBe(true);
    });

    it('rejects a scout outside the party', async () => {
        const result = await handleTravelManage({
            action: 'travel_stealthily',
            partyId,
            poiId,
            scoutId: lookoutId,
            scoutDistanceFeet: 300
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        expect(data.error).toBe(true);
        expect(data.message).toMatch(/scout/i);
    });

    it('travel with stealth:true includes the stealthy travel block', async () => {
        const result = await handleTravelManage({
            action: 'travel',
            partyId,
            poiId,
            stealth: true,
            seed: 'p9-4-travel-stealth'
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.actionType).toBe('travel');
        expect(data.stealthyTravel).toBeTruthy();
        expect(data.stealthyTravel.speed.effectiveSpeedMultiplier).toBe(0.5);
    });

    it('plain travel is unaffected (no stealthy block)', async () => {
        const result = await handleTravelManage({
            action: 'travel',
            partyId,
            poiId
        }, ctx);
        const data = extractTravelJson(result.content[0].text);
        expect(data.success).toBe(true);
        expect(data.stealthyTravel).toBeUndefined();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// REST PARTY COMBAT GATE (H1-3)
// ═══════════════════════════════════════════════════════════════════════════

describe('party rest combat gate (H1-3)', () => {
    function insertEncounter(status: string, memberIds: string[]): string {
        const id = randomUUID();
        const nowIso = new Date().toISOString();
        getDb().prepare(`
            INSERT INTO encounters (id, tokens, round, active_token_id, status, created_at, updated_at)
            VALUES (?, ?, 1, NULL, ?, ?, ?)
        `).run(id, JSON.stringify(memberIds.map(memberId => ({ id: memberId }))), status, nowIso, nowIso);
        return id;
    }

    it('blocks rest while any member — even an inactive one — is in an active encounter', async () => {
        // Brom is isActive: false; the gate must match the rest loop, which
        // iterates every member regardless of the flag. (The camelCase
        // column query used to error and the catch swallowed it.)
        insertEncounter('active', [bromId]);

        const blocked = extractTravelJson((await handleTravelManage({
            action: 'rest', partyId, restType: 'long'
        }, ctx)).content[0].text);
        expect(blocked.error).toBe(true);
        expect(blocked.message).toBe('In combat');
    });

    it('allows the rest once the encounter is completed', async () => {
        insertEncounter('completed', [lyraId]);

        const allowed = extractTravelJson((await handleTravelManage({
            action: 'rest', partyId, restType: 'long'
        }, ctx)).content[0].text);
        expect(allowed.success).toBe(true);
        expect(allowed.actionType).toBe('rest');
    });
});