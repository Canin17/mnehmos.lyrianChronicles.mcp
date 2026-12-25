/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD COMPONENTS V2 CHARACTER SHEET BUILDER
 *
 * Pure, SDK-free, DB-free builder that emits a native Discord Components V2
 * payload (`flags: IS_COMPONENTS_V2 = 32768`) matching the 5 ground-truth
 * tabs of `https://clio.angelssword.com/characterbuilder/sheet.html`:
 *
 *   1. `stats`         — Character Sheet (Portrait Thumbnail, Identity, Soul Core
 *                        + Total/Spent/Unspent EXP, Main & Sub Stats, Derived
 *                        Stats, Classes, Breakthroughs, Trained Skills +
 *                        Expertises with `pts + governing stat = total`, and
 *                        Equipped Burden / Elemental DR summary)
 *   2. `abilities`     — Abilities (grouped by Class / Breakthrough / Spellbook
 *                        / Crafting & Gathering with costs, requirements & ★ Ult)
 *   3. `battle`        — ⚔ Battle (live HP + Shield/Temp HP bar, Mana bar,
 *                        AP/RP economy, Quick Defenses, active Conditions &
 *                        Injuries, Equipped Loadout, and Combat Abilities)
 *   4. `inventory`     — Inventory (Clim wallet, Combat vs Total Burden bar,
 *                        Elemental DR chips, Storage Zones, Material badges,
 *                        and Inventory Clim Value)
 *   5. `proficiencies` — Proficiencies (Elemental Mastery, Weapon/Armor/Tool
 *                        Proficiencies, Languages, plus Background & Alignment)
 *
 * Interactive controls:
 * - Row 1: 5 one-click tab buttons (fits in one ActionRow — zero dropdown friction).
 * - Row 2: Refresh + contextual skill toggle (on `stats`) + `Export .aschar.json`
 *   button so players can open/sync their character in `clio.angelssword.com`.
 *
 * Locked-contract safety:
 * - Lives cleanly beside legacy `discord-sheet.ts` (9-tab embeds) so existing
 *   TomoriBot contracts remain 100% green while consumers opt into V2.
 * - Runs every built tree through `assertValidDiscordComponentsV2` (<=40
 *   components, <=4000 combined TextDisplay chars, unique custom_ids <=100).
 */

import { findLyrianBreakthrough, findLyrianClass } from '../../content/lyrian-catalog.js';
import {
    getAffiliatedSubStat,
    getExpertiseBonus,
    LYRIAN_ARTISAN_SKILLS,
    LYRIAN_GATHERING_SKILLS,
    LYRIAN_MAIN_SKILL_SUBSTAT,
    type LyrianExpertise,
    type LyrianSkillId,
    type LyrianSubStat,
} from '../../schema/skills.js';
import {
    assertValidDiscordComponentsV2,
    DISCORD_COMPONENTS_V2_FLAG,
    DISCORD_COMPONENTS_V2_LIMITS,
} from './discord-components.js';
import {
    classifyDiscordSheetAbility,
    sheetHpColor,
    type DiscordSheetAbility,
    type DiscordSheetCharacter,
    type DiscordSheetClassProgress,
    type DiscordSheetDerivedStats,
    type DiscordSheetGearItem,
    type DiscordSheetView,
} from './discord-sheet.js';
import { prettifyLyrianToken } from './formatter.js';

// ============================================================================
// TABS & METADATA (Ground truth: sheet.html's 5 tabs)
// ============================================================================

export const DISCORD_SHEET_V2_TABS = [
    'stats',
    'abilities',
    'battle',
    'inventory',
    'proficiencies',
] as const;
export type DiscordSheetV2Tab = (typeof DISCORD_SHEET_V2_TABS)[number];

export const DISCORD_SHEET_V2_DEFAULT_TAB: DiscordSheetV2Tab = 'stats';

export const DISCORD_SHEET_V2_TAB_META: Record<
    DiscordSheetV2Tab,
    { label: string; buttonLabel: string; emoji: string }
> = {
    stats: { label: 'Character Sheet', buttonLabel: 'Sheet', emoji: '📋' },
    abilities: { label: 'Abilities', buttonLabel: 'Abilities', emoji: '✨' },
    battle: { label: 'Battle Mode', buttonLabel: 'Battle', emoji: '⚔️' },
    inventory: { label: 'Inventory', buttonLabel: 'Inventory', emoji: '🎒' },
    proficiencies: { label: 'Proficiencies', buttonLabel: 'Profs', emoji: '🛡️' },
};

export function isDiscordSheetV2Tab(value: string): value is DiscordSheetV2Tab {
    return (DISCORD_SHEET_V2_TABS as readonly string[]).includes(value);
}

/** Map a legacy 9-tab view name onto its closest ground-truth 5-tab V2 tab. */
export function mapLegacyViewToV2Tab(view: DiscordSheetView): DiscordSheetV2Tab {
    switch (view) {
        case 'combat':
        case 'injuries':
            return 'battle';
        case 'abilities':
        case 'crafting':
            return 'abilities';
        case 'gear':
            return 'inventory';
        case 'bio':
            return 'proficiencies';
        case 'overview':
        case 'classes':
        case 'skills':
        default:
            return 'stats';
    }
}

// ============================================================================
// STATELESS CUSTOM ID CODEC
// ============================================================================

export const DISCORD_SHEET_V2_CUSTOM_ID_PREFIX = 'lyrian_sheet_v2';

export type DiscordSheetV2CustomId =
    | {
          kind: 'tab';
          characterId: string;
          tab: DiscordSheetV2Tab;
          showAll: boolean;
          action?: 'refresh' | 'toggle';
      }
    | {
          kind: 'export_aschar';
          characterId: string;
      };

export function encodeSheetV2TabCustomId(
    characterId: string,
    tab: DiscordSheetV2Tab,
    showAll: boolean | 0 | 1,
    action?: 'refresh' | 'toggle',
): string {
    if (!characterId) {
        throw new TypeError('characterId is required for a V2 sheet customId');
    }
    if (!isDiscordSheetV2Tab(tab)) {
        throw new TypeError(`Unknown Discord V2 sheet tab: ${String(tab)}`);
    }
    const flag = showAll ? '1' : '0';
    const suffix = action ? `:${action}` : '';
    const id = `${DISCORD_SHEET_V2_CUSTOM_ID_PREFIX}:${characterId}:${tab}:${flag}${suffix}`;
    if (id.length > DISCORD_COMPONENTS_V2_LIMITS.customId) {
        throw new RangeError(
            `V2 sheet customId would be ${id.length} chars (limit ${DISCORD_COMPONENTS_V2_LIMITS.customId})`,
        );
    }
    return id;
}

export function encodeSheetV2ExportCustomId(characterId: string): string {
    if (!characterId) {
        throw new TypeError('characterId is required for an export customId');
    }
    const id = `${DISCORD_SHEET_V2_CUSTOM_ID_PREFIX}:${characterId}:export_aschar`;
    if (id.length > DISCORD_COMPONENTS_V2_LIMITS.customId) {
        throw new RangeError(
            `V2 export customId would be ${id.length} chars (limit ${DISCORD_COMPONENTS_V2_LIMITS.customId})`,
        );
    }
    return id;
}

/**
 * Parse a V2 sheet customId (colon-tolerant on characterId via tail parsing).
 */
export function parseSheetV2CustomId(customId: string): DiscordSheetV2CustomId | null {
    const parts = customId.split(':');
    if (parts.length < 3 || parts[0] !== DISCORD_SHEET_V2_CUSTOM_ID_PREFIX) return null;

    if (parts.at(-1) === 'export_aschar') {
        const characterId = parts.slice(1, -1).join(':');
        if (!characterId) return null;
        return { kind: 'export_aschar', characterId };
    }

    let action: 'refresh' | 'toggle' | undefined;
    let end = parts.length;
    const tail = parts.at(-1);
    if (tail === 'refresh' || tail === 'toggle') {
        action = tail;
        end -= 1;
    }
    if (end < 4) return null;
    const flag = parts[end - 1];
    const tab = parts[end - 2];
    const characterId = parts.slice(1, end - 2).join(':');
    if (!characterId || !isDiscordSheetV2Tab(tab)) return null;
    if (flag !== '0' && flag !== '1') return null;

    return {
        kind: 'tab',
        characterId,
        tab,
        showAll: flag === '1',
        ...(action ? { action } : {}),
    };
}

// ============================================================================
// INPUT & OUTPUT CONTRACTS
// ============================================================================

export interface DiscordSheetV2Breakthrough {
    breakthroughId: string;
    name?: string;
    rank?: number;
    expSpent?: number;
    fromCreationPool?: boolean;
}

export interface DiscordSheetV2Condition {
    name: string;
    duration?: number;
    source?: string;
}

export interface DiscordSheetV2GearItem extends DiscordSheetGearItem {
    mods?: string[];
    materialBadge?: string;
    elementalDr?: Record<string, number>;
    isConsumable?: boolean;
}

export interface DiscordSheetV2Character extends DiscordSheetCharacter {
    tempHp?: number;
    interludePoints?: number;
    errandPoints?: number;
    gender?: string;
    tokenImageUrl?: string | null;
    expertises?: LyrianExpertise[];
    elementalMasteries?: string[];
    weaponProficiencies?: string[];
    armorProficiencies?: string[];
    toolProficiencies?: string[];
    conditions?: DiscordSheetV2Condition[];
    breakthroughs?: DiscordSheetV2Breakthrough[];
    gear?: DiscordSheetV2GearItem[];
}

export interface DiscordSheetV2Options {
    tab?: DiscordSheetV2Tab;
    showAll?: boolean;
}

export interface DiscordV2TextDisplay {
    type: 10;
    content: string;
}

export interface DiscordV2Thumbnail {
    type: 11;
    media: { url: string };
    description?: string;
}

export interface DiscordV2Button {
    type: 2;
    style: 1 | 2 | 3 | 4 | 5;
    label: string;
    emoji?: { name: string };
    custom_id?: string;
    url?: string;
    disabled?: boolean;
}

export interface DiscordV2Section {
    type: 9;
    components: DiscordV2TextDisplay[];
    accessory: DiscordV2Thumbnail | DiscordV2Button;
}

export interface DiscordV2Separator {
    type: 14;
    divider: boolean;
    spacing: 1 | 2;
}

export interface DiscordV2ActionRow {
    type: 1;
    components: DiscordV2Button[];
}

export type DiscordV2ContainerChild =
    | DiscordV2Section
    | DiscordV2TextDisplay
    | DiscordV2Separator
    | DiscordV2ActionRow;

export interface DiscordV2Container {
    type: 17;
    accent_color?: number;
    components: DiscordV2ContainerChild[];
}

export interface DiscordSheetV2Payload {
    /** Discord `MessageFlags.IS_COMPONENTS_V2` (`32768`). */
    flags: typeof DISCORD_COMPONENTS_V2_FLAG;
    /** Top-level Components V2 tree (single themed Container). */
    components: [DiscordV2Container];
    /** Structured mirror for consumers (TomoriBot / tests). */
    data: {
        version: 2;
        characterId: string;
        tab: DiscordSheetV2Tab;
        showAll: boolean;
        hasPortrait: boolean;
        elementalDr: Record<string, number>;
        breakthroughCount: number;
        expertiseCount: number;
        totalExp: number;
        spentExp: number;
        unspentExp: number;
    };
}

// ============================================================================
// FORMATTING HELPERS
// ============================================================================

const DEFAULT_LADDER_LENGTH = 7;

const SUB_STAT_ABBREV: Record<LyrianSubStat, string> = {
    fitness: 'FIT',
    cunning: 'CUN',
    reason: 'RSN',
    awareness: 'AWR',
    presence: 'PRS',
};

function clamp(text: string, max: number): string {
    if (max <= 1) return text.slice(0, max);
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function signed(n: number): string {
    return n >= 0 ? `+${n}` : String(n);
}

function progressBar(current: number, max: number, width = 10): string {
    const safeMax = Math.max(1, max);
    const ratio = Math.max(0, Math.min(1, current / safeMax));
    const filled = Math.round(ratio * width);
    return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function validHttpUrl(url: string | null | undefined): string | undefined {
    const trimmed = url?.trim();
    if (!trimmed) return undefined;
    return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : undefined;
}

/** Equipment DR does not stack — highest value per element (ground truth: sheet.js). */
function aggregateElementalDr(gear: DiscordSheetV2GearItem[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const item of gear) {
        if (!item.equipped || !item.elementalDr) continue;
        for (const [el, val] of Object.entries(item.elementalDr)) {
            if (typeof val !== 'number' || val <= 0) continue;
            const key = prettifyLyrianToken(el);
            if ((out[key] ?? 0) < val) out[key] = val;
        }
    }
    return out;
}

function resolveZone(item: DiscordSheetV2GearItem): 'combat' | 'pack' | 'stored' {
    const raw = (item.storageZone ?? '').toLowerCase();
    if (raw === 'pack' || raw === 'backpack' || raw === 'bag') return 'pack';
    if (raw === 'mount' || raw === 'airship' || raw === 'stored') return 'stored';
    return 'combat';
}

function itemBurdenTotal(item: DiscordSheetV2GearItem): number {
    return (item.burden ?? 0) * Math.max(1, item.quantity ?? 1);
}

function renderHeaderSection(
    character: DiscordSheetV2Character,
    derived: DiscordSheetDerivedStats,
    tab: DiscordSheetV2Tab,
    showAll: boolean,
): { section: DiscordV2Section; hasPortrait: boolean; totalExp: number; spentExp: number; unspentExp: number } {
    const race = character.primaryRace ?? character.race ?? 'Unknown';
    const ancestry = character.ancestry ? ` (${prettifyLyrianToken(character.ancestry)})` : '';
    const gender = character.gender ? ` · ${character.gender}` : '';
    const owner = character.ownerDiscordName?.trim() || character.ownerDiscordId?.trim();
    const ownerTag = owner ? ` · Player: ${owner.startsWith('@') ? owner : `@${owner}`}` : '';

    const hpCur = character.hp ?? 0;
    const hpMax = character.maxHp ?? derived.maxHp ?? 0;
    const tempHp = character.tempHp ?? 0;
    const manaCur = character.mana ?? 0;
    const manaMax = character.maxMana ?? derived.maxMana ?? 0;
    const spentExp = character.spiritCore ?? 0;
    const unspentExp = character.exp ?? 0;
    const totalExp = spentExp + unspentExp;

    const hpPart = tempHp > 0 ? `❤️ **${hpCur}/${hpMax}** (+${tempHp}🛡)` : `❤️ **${hpCur}/${hpMax}**`;
    const manaPart = `💧 **${manaCur}/${manaMax}**`;
    const apPart = `⚡ **${derived.maxAp ?? '—'} AP / ${derived.maxRp ?? '—'} RP**`;
    const injuryCount = character.injuries?.length ?? 0;
    const injuryPart = injuryCount > 0 ? ` · 🩹 **${injuryCount}**` : '';

    const portraitUrl = validHttpUrl(character.tokenImageUrl);
    const titleLine = `## ${clamp(character.name, 80)} — ${DISCORD_SHEET_V2_TAB_META[tab].emoji} ${DISCORD_SHEET_V2_TAB_META[tab].label}`;
    const identityLine = `**${race}${ancestry}**${gender} · ✦ SC **${spentExp}** (Total ${totalExp} · Unspent ${unspentExp}) · 💰 **${character.clim ?? 0} Clim**`;
    const vitalsLine = `${hpPart} · ${manaPart} · ${apPart}${injuryPart}\n-# Lyrian Chronicles v0.13.3${ownerTag}`;

    const section: DiscordV2Section = {
        type: 9,
        components: [
            { type: 10, content: titleLine },
            { type: 10, content: identityLine },
            { type: 10, content: vitalsLine },
        ],
        accessory: portraitUrl
            ? {
                  type: 11,
                  media: { url: portraitUrl },
                  description: `${character.name} portrait`,
              }
            : {
                  type: 2,
                  style: 2,
                  label: 'Refresh',
                  emoji: { name: '🔄' },
                  custom_id: encodeSheetV2TabCustomId(character.id, tab, showAll, 'refresh'),
              },
    };

    return { section, hasPortrait: Boolean(portraitUrl), totalExp, spentExp, unspentExp };
}

// ============================================================================
// TAB BODY BUILDERS (5 Ground-Truth Tabs)
// ============================================================================

function buildStatsBody(
    character: DiscordSheetV2Character,
    derived: DiscordSheetDerivedStats,
    classProgress: DiscordSheetClassProgress[],
    showAll: boolean,
    elementalDr: Record<string, number>,
): DiscordV2ContainerChild[] {
    const blocks: DiscordV2ContainerChild[] = [];

    // 1. Main Stats + Sub Stats + Derived Strip
    const m = character.mainStats;
    const s = character.subStats;
    const mainLine = m
        ? `**Main:** PWR \`${m.power}\` · FOC \`${m.focus}\` · AGI \`${m.agility}\` · TGH \`${m.toughness}\``
        : '**Main:** —';
    const subLine = s
        ? `**Sub:** FIT \`${s.fitness}\` · CUN \`${s.cunning}\` · RSN \`${s.reason}\` · AWR \`${s.awareness}\` · PRS \`${s.presence}\``
        : '**Sub:** —';
    const derivedLine =
        `**Derived:** Eva \`${derived.evasion ?? '—'}\` (Dodge \`${derived.dodgeEvasion ?? '—'}\`) · ` +
        `Guard \`${derived.guard ?? '—'}\` (Block \`${derived.blockGuard ?? '—'}\`) · ` +
        `Potency \`${derived.potency ?? '—'}\` · Save \`${derived.saveBonus !== undefined ? signed(derived.saveBonus) : '—'}\` · ` +
        `Spd \`${derived.speed ?? '—'}ft\` · Init \`${derived.initiativeBonus !== undefined ? signed(derived.initiativeBonus) : '—'}\` · ` +
        `Astra Res \`${derived.astraResistance ?? '—'}\``;

    blocks.push({ type: 10, content: `${mainLine}\n${subLine}\n${derivedLine}` });
    blocks.push({ type: 14, divider: true, spacing: 1 });

    // 2. Classes & Breakthroughs (matches sheet.html's 2-column block)
    const classLines = classProgress.length > 0
        ? classProgress.map((c) => {
              const ladder = c.ladderLength && c.ladderLength > 0 ? c.ladderLength : DEFAULT_LADDER_LENGTH;
              const name = c.className ?? findLyrianClass(c.classId)?.name ?? prettifyLyrianToken(c.classId);
              const lvl = Math.min(c.internalLevel, ladder) + 1;
              const maxLvl = ladder + 1;
              const mastered = (c.isMastered ?? c.internalLevel >= ladder) ? ' ★' : '';
              return `• **${name}** T${c.tier} — Lv.${lvl}/${maxLvl}${mastered}`;
          })
        : ['• *No classes unlocked yet.*'];

    const bts = character.breakthroughs ?? [];
    const btLines = bts.length > 0
        ? bts.map((bt) => {
              const name = bt.name ?? findLyrianBreakthrough(bt.breakthroughId)?.name ?? prettifyLyrianToken(bt.breakthroughId);
              const rankTag = bt.rank && bt.rank > 1 ? ` ×${bt.rank}` : '';
              const poolTag = bt.fromCreationPool ? ' *(creation)*' : bt.expSpent ? ` *(${bt.expSpent} EXP)*` : '';
              return `• ${name}${rankTag}${poolTag}`;
          })
        : ['• *None*'];

    blocks.push({
        type: 10,
        content: `### 🎓 Classes\n${clamp(classLines.join('\n'), 500)}\n### ✦ Breakthroughs\n${clamp(btLines.join('\n'), 450)}`,
    });
    blocks.push({ type: 14, divider: true, spacing: 1 });

    // 3. Skills + Expertises (`pts + governing stat = total` before d20, matching sheet.js)
    const skillPts = character.skills ?? {};
    const expBySkill = new Map<string, LyrianExpertise[]>();
    for (const exp of character.expertises ?? []) {
        const list = expBySkill.get(exp.skill) ?? [];
        list.push(exp);
        expBySkill.set(exp.skill, list);
    }

    const skillLines: string[] = [];
    let hiddenCount = 0;
    const allSkillIds: string[] = [
        ...Object.keys(LYRIAN_MAIN_SKILL_SUBSTAT),
        ...LYRIAN_ARTISAN_SKILLS,
        ...LYRIAN_GATHERING_SKILLS,
    ];
    for (const skillId of allSkillIds) {
        const pts = skillPts[skillId] ?? 0;
        const exps = expBySkill.get(skillId) ?? [];
        if (!showAll && pts === 0 && exps.length === 0) {
            hiddenCount += 1;
            continue;
        }
        const subKey = getAffiliatedSubStat(skillId as LyrianSkillId);
        const govVal = subKey && s ? s[subKey] : 0;
        const total = pts + govVal;
        const govTag = subKey ? ` (${SUB_STAT_ABBREV[subKey]} ${govVal} + ${pts} = **+${total}**)` : ` (**+${pts}**)`;
        const expText = exps.length > 0
            ? ` · *${exps.map((e) => `${e.topic} +${getExpertiseBonus(e.points)}`).join(', ')}*`
            : '';
        skillLines.push(`• **${prettifyLyrianToken(skillId)}**${govTag}${expText}`);
    }
    if (skillLines.length === 0) {
        skillLines.push('• *No trained skills yet.*');
    }
    if (hiddenCount > 0) {
        skillLines.push(`-# (+${hiddenCount} untrained skills hidden)`);
    }

    // 4. Equipped Snapshot (Burden + Elemental DR + Equipped Items)
    const gear = character.gear ?? [];
    const equipped = gear.filter((g) => g.equipped);
    const combatBurden = gear
        .filter((g) => resolveZone(g) === 'combat')
        .reduce((sum, g) => sum + itemBurdenTotal(g), 0);
    const maxBurden = derived.burdenLimit ?? 10;
    const drEntries = Object.entries(elementalDr);
    const drLine = drEntries.length > 0
        ? `\n🛡️ **DR:** ${drEntries.map(([el, v]) => `+${v} vs ${el}`).join(' · ')}`
        : '';
    const eqList = equipped.length > 0
        ? equipped.slice(0, 6).map((it) => {
              const badge = it.materialBadge ? ` *[${it.materialBadge}]*` : '';
              return `${it.name}${badge}`;
          }).join(', ') + (equipped.length > 6 ? ` (+${equipped.length - 6} more)` : '')
        : '*Nothing equipped*';

    blocks.push({
        type: 10,
        content: `### 📜 Skills & Expertises\n${clamp(skillLines.join('\n'), 850)}`,
    });
    blocks.push({
        type: 10,
        content: `### 🎒 Equipped · Burden \`${combatBurden}/${maxBurden}\`\n${clamp(eqList, 350)}${drLine}`,
    });

    return blocks;
}

function buildAbilitiesBody(abilities: DiscordSheetAbility[]): DiscordV2ContainerChild[] {
    if (abilities.length === 0) {
        return [{ type: 10, content: '### ✨ Abilities\n*No abilities unlocked yet.*' }];
    }

    const combatGroups = new Map<string, DiscordSheetAbility[]>();
    const craftingAbilities: DiscordSheetAbility[] = [];
    for (const ability of abilities) {
        const tab = classifyDiscordSheetAbility(ability);
        if (tab === 'crafting' || tab === 'gathering') {
            craftingAbilities.push(ability);
            continue;
        }
        const source = ability.source?.trim() || 'Abilities';
        const list = combatGroups.get(source) ?? [];
        list.push(ability);
        combatGroups.set(source, list);
    }

    const blocks: DiscordV2ContainerChild[] = [];
    let remainingChars = 2400;

    for (const [source, list] of combatGroups) {
        if (blocks.length >= 6 || remainingChars <= 120) break;
        const lines = list.map((ab) => {
            const star = ab.ultimate ? '★ ' : '';
            const cost = ab.cost ? ` \`[${ab.cost}]\`` : '';
            const req = ab.requirement ? ` *(${ab.requirement})*` : '';
            const desc = ab.description ? ` — ${clamp(ab.description.replace(/\s+/g, ' '), 90)}` : '';
            return `• **${star}${ab.name}**${cost}${req}${desc}`;
        });
        const chunk = clamp(`### ✨ ${source}\n${lines.join('\n')}`, Math.min(750, remainingChars));
        blocks.push({ type: 10, content: chunk });
        remainingChars -= chunk.length;
    }

    if (craftingAbilities.length > 0 && remainingChars > 120) {
        const lines = craftingAbilities.map((ab) => {
            const cost = ab.cost ? ` \`[${ab.cost}]\`` : '';
            return `• **${ab.name}**${cost} *(${ab.source})*`;
        });
        blocks.push({
            type: 10,
            content: clamp(`### ⚒️ Crafting & Gathering\n${lines.join('\n')}`, Math.min(600, remainingChars)),
        });
    }

    return blocks;
}

function buildBattleBody(
    character: DiscordSheetV2Character,
    derived: DiscordSheetDerivedStats,
    abilities: DiscordSheetAbility[],
    elementalDr: Record<string, number>,
): DiscordV2ContainerChild[] {
    const hpCur = character.hp ?? 0;
    const hpMax = character.maxHp ?? derived.maxHp ?? 1;
    const tempHp = character.tempHp ?? 0;
    const manaCur = character.mana ?? 0;
    const manaMax = character.maxMana ?? derived.maxMana ?? 1;

    const bars: string[] = [
        `❤️ **HP** \`${progressBar(hpCur, hpMax)}\` **${hpCur}/${hpMax}**${tempHp > 0 ? `  🛡️ **+${tempHp} Shield**` : ''}`,
        `💧 **Mana** \`${progressBar(manaCur, manaMax)}\` **${manaCur}/${manaMax}**`,
        `⚡ **Action Economy:** \`${derived.maxAp ?? '—'} AP\` · \`${derived.maxRp ?? '—'} RP\` · Speed \`${derived.speed ?? '—'}ft\` · Init \`${derived.initiativeBonus !== undefined ? signed(derived.initiativeBonus) : '—'}\``,
        `🛡️ **Defenses:** Evasion \`${derived.evasion ?? '—'}\` (Dodge \`${derived.dodgeEvasion ?? '—'}\`) · Guard \`${derived.guard ?? '—'}\` (Block \`${derived.blockGuard ?? '—'}\`) · Save \`${derived.saveBonus !== undefined ? signed(derived.saveBonus) : '—'}\` · Potency \`${derived.potency ?? '—'}\``,
    ];

    const drEntries = Object.entries(elementalDr);
    if (drEntries.length > 0) {
        bars.push(`🔥 **Elemental DR:** ${drEntries.map(([el, v]) => `+${v} ${el}`).join(' · ')}`);
    }

    const blocks: DiscordV2ContainerChild[] = [{ type: 10, content: bars.join('\n') }];
    blocks.push({ type: 14, divider: true, spacing: 1 });

    // Conditions & Injuries
    const conditions = character.conditions ?? [];
    const injuries = character.injuries ?? [];
    const statusLines: string[] = [];
    if (conditions.length > 0) {
        statusLines.push(
            `**Conditions:** ${conditions.map((c) => `${c.name}${c.duration ? ` (${c.duration}r)` : ''}`).join(', ')}`,
        );
    }
    if (injuries.length > 0) {
        statusLines.push(
            `**Injuries (${injuries.length}):** ${injuries.map((inj) => `${inj.name ?? prettifyLyrianToken(inj.type ?? 'injury')}${inj.effect ? ` — ${inj.effect}` : ''}`).join('; ')}`,
        );
    }
    if (statusLines.length === 0) {
        statusLines.push('**Status:** Healthy (no active conditions or injuries)');
    }
    blocks.push({ type: 10, content: clamp(statusLines.join('\n'), 500) });

    // Equipped Weapons / Consumables + Active Combat Abilities Quick Deck
    const gear = character.gear ?? [];
    const combatGear = gear.filter((g) => g.equipped || g.isConsumable);
    const gearLine = combatGear.length > 0
        ? combatGear.slice(0, 8).map((g) => {
              const qty = (g.quantity ?? 1) > 1 ? ` ×${g.quantity}` : '';
              const slot = g.slot ? ` [${g.slot}]` : '';
              return `• **${g.name}**${qty}${slot}`;
          }).join('\n')
        : '• *No equipped gear or consumables.*';

    const combatAbilities = abilities.filter((a) => {
        const cls = classifyDiscordSheetAbility(a);
        return cls !== 'crafting' && cls !== 'gathering';
    });
    const abilityDeck = combatAbilities.length > 0
        ? combatAbilities.slice(0, 10).map((a) => {
              const cost = a.cost ? ` \`[${a.cost}]\`` : '';
              return `• **${a.ultimate ? '★ ' : ''}${a.name}**${cost} *(${a.source})*`;
          }).join('\n') + (combatAbilities.length > 10 ? `\n-# (+${combatAbilities.length - 10} more on Abilities tab)` : '')
        : '• *No combat abilities unlocked.*';

    blocks.push({ type: 14, divider: true, spacing: 1 });
    blocks.push({
        type: 10,
        content: `### 🗡️ Ready Gear\n${clamp(gearLine, 500)}\n### ⚔️ Action Deck\n${clamp(abilityDeck, 850)}`,
    });

    return blocks;
}

function buildInventoryBody(
    character: DiscordSheetV2Character,
    derived: DiscordSheetDerivedStats,
    elementalDr: Record<string, number>,
): DiscordV2ContainerChild[] {
    const gear = character.gear ?? [];
    const combatItems = gear.filter((g) => resolveZone(g) === 'combat');
    const packItems = gear.filter((g) => resolveZone(g) === 'pack');
    const storedItems = gear.filter((g) => resolveZone(g) === 'stored');

    const combatBurden = combatItems.reduce((sum, g) => sum + itemBurdenTotal(g), 0);
    const totalBurden = gear.reduce((sum, g) => sum + itemBurdenTotal(g), 0);
    const maxBurden = derived.burdenLimit ?? 10;
    const totalClimValue = gear.reduce((sum, g) => sum + (g.value ?? 0) * Math.max(1, g.quantity ?? 1), 0);
    const overBurden = combatBurden > maxBurden;

    const summaryLines = [
        `💰 **Wallet:** \`${character.clim ?? 0} Clim\` · **Gear Value:** \`${totalClimValue} Clim\``,
        `⚖️ **Combat Burden:** \`${progressBar(combatBurden, maxBurden)}\` **${combatBurden}/${maxBurden}**${overBurden ? ' ⚠️ **OVER LIMIT (Rooted)**' : ''} · **Total Burden:** ${totalBurden}`,
    ];
    const drEntries = Object.entries(elementalDr);
    if (drEntries.length > 0) {
        summaryLines.push(`🛡️ **Equipped DR:** ${drEntries.map(([el, v]) => `+${v} vs ${el}`).join(' · ')}`);
    }

    const formatGroup = (items: DiscordSheetV2GearItem[]): string => {
        if (items.length === 0) return '• *Empty*';
        const sorted = [...items].sort((a, b) => Number(Boolean(b.equipped)) - Number(Boolean(a.equipped)));
        return sorted.map((it) => {
            const eq = it.equipped ? '✅ ' : '';
            const qty = (it.quantity ?? 1) > 1 ? ` ×${it.quantity}` : '';
            const slot = it.slot ? ` [${it.slot}]` : '';
            const badge = it.materialBadge ? ` ✦${it.materialBadge}` : '';
            const mods = it.mods?.length ? ` (${it.mods.join(', ')})` : '';
            return `• ${eq}**${it.name}**${qty}${slot}${badge}${mods} — B${it.burden ?? 0}`;
        }).join('\n');
    };

    const blocks: DiscordV2ContainerChild[] = [
        { type: 10, content: summaryLines.join('\n') },
        { type: 14, divider: true, spacing: 1 },
        { type: 10, content: clamp(`### ⚔️ Combat Loadout (${combatItems.length})\n${formatGroup(combatItems)}`, 950) },
    ];

    if (packItems.length > 0) {
        blocks.push({
            type: 10,
            content: clamp(`### 🎒 Carried Pack / Bags (${packItems.length})\n${formatGroup(packItems)}`, 700),
        });
    }
    if (storedItems.length > 0) {
        blocks.push({
            type: 10,
            content: clamp(`### 🚢 Stored Elsewhere (${storedItems.length})\n${formatGroup(storedItems)}`, 500),
        });
    }

    return blocks;
}

function buildProficienciesBody(character: DiscordSheetV2Character): DiscordV2ContainerChild[] {
    const masteries = character.elementalMasteries?.length
        ? character.elementalMasteries.map(prettifyLyrianToken).join(', ')
        : '—';
    const weapons = character.weaponProficiencies?.length
        ? character.weaponProficiencies.join(', ')
        : '—';
    const armor = character.armorProficiencies?.length
        ? character.armorProficiencies.join(', ')
        : '—';
    const tools = character.toolProficiencies?.length
        ? character.toolProficiencies.join(', ')
        : '—';
    const languages = character.languages?.length
        ? character.languages.map(prettifyLyrianToken).join(', ')
        : '—';

    return [
        {
            type: 10,
            content: [
                `### ✨ Elemental Mastery\n${masteries}`,
                `### ⚔️ Weapon Proficiencies\n${weapons}`,
                `### 🛡️ Armor Proficiencies\n${armor}`,
                ...(character.toolProficiencies?.length ? [`### 🔧 Tool Proficiencies\n${tools}`] : []),
                `### 💬 Languages\n${languages}`,
            ].join('\n\n'),
        },
        { type: 14, divider: true, spacing: 1 },
        {
            type: 10,
            content:
                `### 📖 Bio & Notes\n` +
                `**Background:** ${character.background?.trim() || '—'}\n` +
                `**Alignment:** ${character.alignment ? prettifyLyrianToken(character.alignment) : '—'}`,
        },
    ];
}

// ============================================================================
// NAVIGATION & UTILITY ACTION ROWS
// ============================================================================

function buildControlRows(
    characterId: string,
    activeTab: DiscordSheetV2Tab,
    showAll: boolean,
    headerUsedRefresh: boolean,
): DiscordV2ActionRow[] {
    // Row 1: 5 one-click tab buttons matching sheet.html's exact tab bar.
    const tabRow: DiscordV2ActionRow = {
        type: 1,
        components: DISCORD_SHEET_V2_TABS.map((tab) => ({
            type: 2,
            style: tab === activeTab ? 1 : 2,
            label: DISCORD_SHEET_V2_TAB_META[tab].buttonLabel,
            emoji: { name: DISCORD_SHEET_V2_TAB_META[tab].emoji },
            custom_id: encodeSheetV2TabCustomId(characterId, tab, showAll),
        })),
    };

    // Row 2: Utility controls (Refresh when not already in the header accessory,
    // Show All Skills toggle on the Sheet tab, and Export .aschar.json).
    const utilityButtons: DiscordV2Button[] = [];
    if (!headerUsedRefresh) {
        utilityButtons.push({
            type: 2,
            style: 2,
            label: 'Refresh',
            emoji: { name: '🔄' },
            custom_id: encodeSheetV2TabCustomId(characterId, activeTab, showAll, 'refresh'),
        });
    }
    if (activeTab === 'stats') {
        utilityButtons.push({
            type: 2,
            style: 2,
            label: showAll ? 'Trained Skills Only' : 'Show All Skills',
            custom_id: encodeSheetV2TabCustomId(characterId, 'stats', !showAll, 'toggle'),
        });
    }
    utilityButtons.push({
        type: 2,
        style: 3,
        label: 'Export .aschar.json',
        emoji: { name: '📥' },
        custom_id: encodeSheetV2ExportCustomId(characterId),
    });

    return [tabRow, { type: 1, components: utilityButtons }];
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build a Discord Components V2 character sheet payload (`IS_COMPONENTS_V2`).
 * Pure & deterministic — validated by `assertValidDiscordComponentsV2` before
 * returning so budget or customId bugs fail loudly here instead of at Discord.
 */
export function buildDiscordSheetV2Payload(
    character: DiscordSheetV2Character,
    derivedStats: DiscordSheetDerivedStats = {},
    classProgress: DiscordSheetClassProgress[] = [],
    options: DiscordSheetV2Options = {},
    abilities: DiscordSheetAbility[] = [],
): DiscordSheetV2Payload {
    const tab = options.tab ?? DISCORD_SHEET_V2_DEFAULT_TAB;
    if (!isDiscordSheetV2Tab(tab)) {
        throw new TypeError(`Unknown Discord V2 sheet tab: ${String(tab)}`);
    }
    const showAll = options.showAll ?? false;

    const hpCurrent = character.hp ?? 0;
    const hpMax = character.maxHp ?? derivedStats.maxHp ?? 0;
    const accentColor = sheetHpColor(hpCurrent, hpMax);
    const elementalDr = aggregateElementalDr(character.gear ?? []);

    const { section: headerSection, hasPortrait, totalExp, spentExp, unspentExp } = renderHeaderSection(
        character,
        derivedStats,
        tab,
        showAll,
    );

    let body: DiscordV2ContainerChild[];
    switch (tab) {
        case 'stats':
            body = buildStatsBody(character, derivedStats, classProgress, showAll, elementalDr);
            break;
        case 'abilities':
            body = buildAbilitiesBody(abilities);
            break;
        case 'battle':
            body = buildBattleBody(character, derivedStats, abilities, elementalDr);
            break;
        case 'inventory':
            body = buildInventoryBody(character, derivedStats, elementalDr);
            break;
        case 'proficiencies':
            body = buildProficienciesBody(character);
            break;
    }

    const controlRows = buildControlRows(character.id, tab, showAll, !hasPortrait);

    const container: DiscordV2Container = {
        type: 17,
        accent_color: accentColor,
        components: [
            headerSection,
            { type: 14, divider: true, spacing: 1 },
            ...body,
            { type: 14, divider: true, spacing: 1 },
            ...controlRows,
        ],
    };

    const payload: DiscordSheetV2Payload = {
        flags: DISCORD_COMPONENTS_V2_FLAG,
        components: [container],
        data: {
            version: 2,
            characterId: character.id,
            tab,
            showAll,
            hasPortrait,
            elementalDr,
            breakthroughCount: character.breakthroughs?.length ?? 0,
            expertiseCount: character.expertises?.length ?? 0,
            totalExp,
            spentExp,
            unspentExp,
        },
    };

    assertValidDiscordComponentsV2(payload.components);
    return payload;
}
