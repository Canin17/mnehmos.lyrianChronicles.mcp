/**
 * Lyrian Chronicles v0.13.3 — Enemy Stat Hiding & Ability-Driven Assessment.
 *
 * Verifies end-to-end across `combat_manage`, `combat_action`, and `combat_map`:
 * - Enemy stats (exact HP, AP/RP, weaknesses, defenses) stay hidden on
 *   player-facing views (`discord_tracker`, `discord_map`, `inspect_token`)
 *   by default (`hideNpcInfo: true`).
 * - Lyrian assessment abilities unlock ONLY the canon disclosure layers:
 *   - Status Assessment: HP% health bar + destructible parts (Stealth keeps Hiding)
 *   - Status Assessment II: HP% + damage weaknesses/resistances/immunities + destructible parts
 *   - Status Assessment III: HP% + RP% + weaknesses + destructible parts
 *   - Lifebeat Sense (30ft, 1 AP, 1 Mana): HP% + inflicts Expose(1)
 *   - Death Perception (Sight, 1 Mana): HP% on all living visible enemies
 *   - Mana Sight (Sight, 0 AP): Mana%
 *   - Spiritual Reading (120ft, 1 Mana): relative strength/tier + Mana% (respects Presence Concealment)
 *   - Mystic Eyes of Life Perception (30ft, 2 Mana): detects Hiding enemies + HP% & Mana% in radius
 *   - Scent of Blood (120ft, 0 AP): identifies <50% HP targets WITHOUT revealing HP%
 *   - Aurasense (120ft, 0 AP): records unitTier when not Presence Concealed
 * - `combat_manage` `reveal_stats` (Eagle Potion, full reveal, hide reset) persists cleanly.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { handleCombatManage } from '../../src/server/consolidated/combat-manage.js';
import { handleCombatAction } from '../../src/server/consolidated/combat-action.js';
import { handleCombatMap } from '../../src/server/consolidated/combat-map.js';
import { clearCombatState } from '../../src/server/handlers/combat-handlers.js';
import { getDb } from '../../src/storage/index.js';

process.env.NODE_ENV = 'test';

const CTX = { sessionId: `lyrian-assess-${randomUUID()}` };

function parseJson(result: { content: Array<{ type: string; text: string }> }, tag: string) {
    const text = result.content[0].text;
    const re = new RegExp(`<!-- ${tag}_JSON\\n([\\s\\S]*?)\\n${tag}_JSON -->`);
    const match = text.match(re);
    return match ? JSON.parse(match[1]) : null;
}

describe('Lyrian v0.13.3 enemy stat hiding & assessment abilities', () => {
    let encounterId: string;

    beforeEach(async () => {
        const db = getDb(':memory:');
        db.exec('DELETE FROM encounters');
        db.exec('DELETE FROM characters');
        clearCombatState();

        const created = await handleCombatManage({
            action: 'create',
            seed: `assess-${randomUUID().slice(0, 8)}`,
            participants: [
                {
                    id: 'pc-1',
                    name: 'Kinu',
                    initiativeBonus: 10,
                    hp: 40,
                    maxHp: 40,
                    isEnemy: false,
                    unitTier: 'pc',
                    mainStats: { power: 5, focus: 4, agility: 4, toughness: 3 },
                    ap: 4,
                    maxAp: 4,
                    rp: 6,
                    maxRp: 6,
                    mana: 10,
                    maxMana: 10,
                    isHiding: true,
                    position: { x: 0, y: 0 }
                },
                {
                    id: 'enemy-1',
                    name: 'Frost Wyvern',
                    initiativeBonus: 3,
                    hp: 45,
                    maxHp: 60,
                    isEnemy: true,
                    unitTier: 'heroic',
                    mainStats: { power: 4, focus: 4, agility: 4, toughness: 4 },
                    ap: 4,
                    maxAp: 4,
                    rp: 3,
                    maxRp: 6,
                    mana: 6,
                    maxMana: 10,
                    resistances: ['frost'],
                    vulnerabilities: ['fire'],
                    immunities: ['poison'],
                    position: { x: 4, y: 0 } // 20ft away
                },
                {
                    id: 'enemy-2',
                    name: 'Far Archer',
                    initiativeBonus: 2,
                    hp: 8,
                    maxHp: 20, // 40% (< 50%)
                    isEnemy: true,
                    unitTier: 'grunt',
                    mainStats: { power: 3, focus: 3, agility: 3, toughness: 2 },
                    ap: 2,
                    maxAp: 2,
                    rp: 1,
                    maxRp: 1,
                    mana: 2,
                    maxMana: 8,
                    position: { x: 10, y: 0 } // 50ft away
                },
                {
                    id: 'enemy-3',
                    name: 'Hidden Assassin',
                    initiativeBonus: 4,
                    hp: 30,
                    maxHp: 40,
                    isEnemy: true,
                    unitTier: 'heroic',
                    mainStats: { power: 4, focus: 4, agility: 5, toughness: 3 },
                    mana: 5,
                    maxMana: 10,
                    isHiding: true,
                    position: { x: 3, y: 0 } // 15ft away
                },
                {
                    id: 'enemy-concealed',
                    name: 'Veiled Mage',
                    initiativeBonus: 5,
                    hp: 50,
                    maxHp: 50,
                    isEnemy: true,
                    unitTier: 'boss',
                    mainStats: { power: 5, focus: 6, agility: 4, toughness: 4 },
                    mana: 8,
                    maxMana: 10,
                    presenceConcealed: true,
                    position: { x: 5, y: 0 } // 25ft away
                }
            ]
        }, CTX);
        encounterId = parseJson(created, 'COMBAT_MANAGE').encounterId;
    });

    it('hides enemy HP, AP, RP, weaknesses, and defenses before assessment', async () => {
        const tracker = parseJson(
            await handleCombatManage({ action: 'discord_tracker', encounterId }, CTX),
            'COMBAT_TRACKER'
        ).discordTracker;
        const wyvernRow = tracker.combatants.find((c: { id: string }) => c.id === 'enemy-1');
        expect(wyvernRow.healthBand).toBe('Wounded');
        expect(wyvernRow.hp).toBeUndefined();
        expect(wyvernRow.hpRatio).toBeUndefined();
        expect(wyvernRow.ap).toBeUndefined();
        expect(wyvernRow.rp).toBeUndefined();

        const card = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(card.hiddenStats).toBe(true);
        expect(card.healthBand).toBe('Wounded');
        expect(card.hp).toBeUndefined();
        expect(card.hpPercent).toBeUndefined();
        expect(card.resistances).toBeUndefined();
        expect(card.vulnerabilities).toBeUndefined();
        expect(card.evasion).toBeUndefined();
    });

    it('Status Assessment enables HP% health bar + destructible parts and keeps Hiding (Stealth)', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1',
            abilityName: 'Status Assessment'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        expect(res.lostHiding).toBe(false);
        expect(res.assessments[0].hpPercent).toBe(75);
        expect(res.assessments[0].destructiblePartsRevealed).toBe(true);

        // Tracker now shows HP bar % (still no exact HP, no AP, no RP)
        const tracker = parseJson(
            await handleCombatManage({ action: 'discord_tracker', encounterId }, CTX),
            'COMBAT_TRACKER'
        ).discordTracker;
        const wyvernRow = tracker.combatants.find((c: { id: string }) => c.id === 'enemy-1');
        expect(wyvernRow.hp).toBeUndefined();
        expect(wyvernRow.healthBand).toBeUndefined();
        expect(wyvernRow.hpPercent).toBe(75);
        expect(wyvernRow.hpRatio).toBeCloseTo(0.75);
        expect(wyvernRow.rpPercent).toBeUndefined();

        // Map now provides hpRatio + hpPercent for health bar rendering
        const map = parseJson(
            await handleCombatMap({ action: 'discord_map', encounterId }, CTX),
            'COMBAT_MAP'
        ).discordBattleMap;
        const wyvernToken = map.tokens.find((t: { id: string }) => t.id === 'enemy-1');
        expect(wyvernToken.hp).toBeUndefined();
        expect(wyvernToken.healthBand).toBeUndefined();
        expect(wyvernToken.hpRatio).toBeCloseTo(0.75);
        expect(wyvernToken.hpPercent).toBe(75);

        // Inspector shows HP% and destructibleParts, still hides weaknesses & exact stats
        const card = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(card.hpPercent).toBe(75);
        expect(card.destructiblePartsRevealed).toBe(true);
        expect(card.vulnerabilities).toBeUndefined();
        expect(card.evasion).toBeUndefined();
    });

    it('Status Assessment II reveals HP% + weaknesses/resistances/immunities', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1',
            abilityName: 'Status Assessment II'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        expect(res.assessments[0].vulnerabilities).toEqual(['fire']);
        expect(res.assessments[0].resistances).toEqual(['frost']);
        expect(res.assessments[0].immunities).toEqual(['poison']);

        const card = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(card.hpPercent).toBe(75);
        expect(card.vulnerabilities).toEqual(['fire']);
        expect(card.resistances).toEqual(['frost']);
        expect(card.immunities).toEqual(['poison']);
        expect(card.rpPercent).toBeUndefined();
    });

    it('Status Assessment III reveals HP% + RP% + weaknesses', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1',
            abilityName: 'Status Assessment III'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        expect(res.assessments[0].hpPercent).toBe(75);
        expect(res.assessments[0].rpPercent).toBe(50);

        const tracker = parseJson(
            await handleCombatManage({ action: 'discord_tracker', encounterId }, CTX),
            'COMBAT_TRACKER'
        ).discordTracker;
        const wyvernRow = tracker.combatants.find((c: { id: string }) => c.id === 'enemy-1');
        expect(wyvernRow.hpPercent).toBe(75);
        expect(wyvernRow.rpPercent).toBe(50);
        expect(wyvernRow.rp).toBeUndefined();
        expect(wyvernRow.ap).toBeUndefined();
    });

    it('Lifebeat Sense checks 30ft range, enables HP%, and inflicts Expose(1)', async () => {
        // Out of range (enemy-2 is 50ft away) -> fails without spending AP/Mana
        const oob = await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-2',
            abilityName: 'Lifebeat Sense'
        }, CTX);
        expect(oob.content[0].text).toContain('30ft');

        // In range (enemy-1 is 20ft away)
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1',
            abilityName: 'Lifebeat Sense'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        expect(res.apSpent).toBe(1);
        expect(res.manaSpent).toBe(1);
        expect(res.assessments[0].hpPercent).toBe(75);
        expect(res.assessments[0].exposeApplied).toBe(1);

        // Tracker shows Expose(1) condition + HP% bar
        const tracker = parseJson(
            await handleCombatManage({ action: 'discord_tracker', encounterId }, CTX),
            'COMBAT_TRACKER'
        ).discordTracker;
        const wyvernRow = tracker.combatants.find((c: { id: string }) => c.id === 'enemy-1');
        expect(wyvernRow.hpPercent).toBe(75);
        expect(wyvernRow.conditions).toContain('Expose(1)');
    });

    it('Death Perception enables HP% on all living visible enemies', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            abilityName: 'Death Perception'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        const assessedIds = res.assessments.map((a: { targetId: string }) => a.targetId).sort();
        expect(assessedIds).toEqual(['enemy-1', 'enemy-2', 'enemy-3']);
        // Presence-concealed enemy is not in visible sight set
        expect(assessedIds).not.toContain('enemy-concealed');
    });

    it('Mana Sight enables Mana% without revealing HP', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1',
            abilityName: 'Mana Sight'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        expect(res.assessments[0].manaPercent).toBe(60);

        const card = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(card.manaPercent).toBe(60);
        expect(card.healthBand).toBe('Wounded');
        expect(card.hpPercent).toBeUndefined();
    });

    it('Spiritual Reading reveals Mana% + tier and detects Presence Concealment without leaking Boss tier', async () => {
        const normal = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-2',
            abilityName: 'Spiritual Reading'
        }, CTX), 'COMBAT_ACTION');
        expect(normal.success).toBe(true);
        expect(normal.assessments[0].strengthReading).toContain('Non-heroic');
        expect(normal.assessments[0].manaPercent).toBe(25);

        // Advance round so Spiritual Reading can be cast again on concealed boss
        await handleCombatManage({ action: 'advance', encounterId }, CTX);
        await handleCombatManage({ action: 'advance', encounterId }, CTX);
        await handleCombatManage({ action: 'advance', encounterId }, CTX);
        await handleCombatManage({ action: 'advance', encounterId }, CTX);
        await handleCombatManage({ action: 'advance', encounterId }, CTX);

        const concealed = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-concealed',
            abilityName: 'Spiritual Reading'
        }, CTX), 'COMBAT_ACTION');
        expect(concealed.success).toBe(true);
        expect(concealed.assessments[0].spiritCoreConcealed).toBe(true);
        expect(concealed.assessments[0].manaPercent).toBe(80);
        expect(concealed.assessments[0].assessedInfo.unitTier).toBeUndefined();
    });

    it('Mystic Eyes of Life Perception reveals HP% + Mana% and detects Hiding enemies within 30ft only', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            abilityName: 'Mystic Eyes of Life Perception'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        const ids = res.assessments.map((a: { targetId: string }) => a.targetId);
        // enemy-1 (20ft), enemy-3 (15ft, hiding), enemy-concealed (25ft) are within 30ft; enemy-2 (50ft) is outside
        expect(ids).toContain('enemy-1');
        expect(ids).toContain('enemy-3');
        expect(ids).not.toContain('enemy-2');
        const hiddenEntry = res.assessments.find((a: { targetId: string }) => a.targetId === 'enemy-3');
        expect(hiddenEntry.detectedHidden).toBe(true);
        expect(hiddenEntry.hpPercent).toBe(75);
        expect(hiddenEntry.manaPercent).toBe(50);
    });

    it('Scent of Blood identifies <50% HP targets WITHOUT revealing HP percentage', async () => {
        const res = parseJson(await handleCombatAction({
            action: 'use_ability',
            encounterId,
            actorId: 'pc-1',
            abilityName: 'Scent of Blood'
        }, CTX), 'COMBAT_ACTION');
        expect(res.success).toBe(true);
        const enemy2 = res.assessments.find((a: { targetId: string }) => a.targetId === 'enemy-2');
        const enemy1 = res.assessments.find((a: { targetId: string }) => a.targetId === 'enemy-1');
        expect(enemy2.belowHalfHp).toBe(true);
        expect(enemy2.revealsHpPercent).toBe(false);
        expect(enemy1.belowHalfHp).toBe(false);

        // Health bar stays hidden on enemy-2!
        const card = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-2' }, CTX),
            'COMBAT_MAP'
        );
        expect(card.hpPercent).toBeUndefined();
        expect(card.healthBand).toBe('Bloodied');
    });

    it('Aurasense stamps unitTier on un-concealed target and omits it on presence-concealed target', async () => {
        await handleCombatAction({
            action: 'aurasense',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-1'
        }, CTX);
        const card1 = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(card1.unitTier).toBe('heroic');

        await handleCombatAction({
            action: 'aurasense',
            encounterId,
            actorId: 'pc-1',
            targetId: 'enemy-concealed'
        }, CTX);
        const card2 = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-concealed' }, CTX),
            'COMBAT_MAP'
        );
        expect(card2.unitTier).toBeUndefined();
    });

    it('combat_manage reveal_stats supports Eagle Potion, full reveal, and hide reset with DB persistence', async () => {
        // Eagle Potion (= Status Assessment II)
        const eagle = parseJson(await handleCombatManage({
            action: 'reveal_stats',
            encounterId,
            participantId: 'enemy-1',
            mode: 'eagle_potion'
        }, CTX), 'COMBAT_MANAGE');
        expect(eagle.success).toBe(true);
        expect(eagle.participants[0].hpPercent).toBe(75);
        expect(eagle.participants[0].vulnerabilities).toEqual(['fire']);

        // Reload from SQLite to confirm lossless persistence
        clearCombatState();
        const afterReload = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(afterReload.hpPercent).toBe(75);
        expect(afterReload.vulnerabilities).toEqual(['fire']);
        expect(afterReload.assessedBy).toContain('Eagle Potion');

        // Full GM reveal
        await handleCombatManage({
            action: 'reveal_stats',
            encounterId,
            participantId: 'enemy-1',
            mode: 'full'
        }, CTX);
        const fullCard = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(fullCard.hp).toBe(45);
        expect(fullCard.maxHp).toBe(60);
        expect(fullCard.hiddenStats).toBeUndefined();

        // Hide reset
        await handleCombatManage({
            action: 'reveal_stats',
            encounterId,
            participantId: 'enemy-1',
            mode: 'hide'
        }, CTX);
        const hiddenAgain = parseJson(
            await handleCombatMap({ action: 'inspect_token', encounterId, tokenId: 'enemy-1' }, CTX),
            'COMBAT_MAP'
        );
        expect(hiddenAgain.hiddenStats).toBe(true);
        expect(hiddenAgain.healthBand).toBe('Wounded');
        expect(hiddenAgain.hpPercent).toBeUndefined();
        expect(hiddenAgain.vulnerabilities).toBeUndefined();
    });
});
