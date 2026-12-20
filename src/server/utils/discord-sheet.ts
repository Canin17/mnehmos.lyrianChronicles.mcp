/**
 * LYRIAN CHRONICLES v0.13.3 — DISCORD CHARACTER SHEET PAYLOAD BUILDER
 * (Chunk A1: the pure shared contract; Chunk A2 wires the Discord service)
 *
 * Pure, SDK-free, DB-free builder for the Discord character sheet. Returns
 * plain Discord API JSON (embeds + components) plus a structured `data`
 * mirror — no discord.js, no engine state, no Date.now/RNG, so every build
 * is a deterministic function of its inputs and unit-testable.
 *
 * Approved design decisions:
 * - 7 select-menu tabs (`view`); `overview` is the default.
 * - Pinned header on EVERY tab (Name, Race/Sub-race, Spirit Core, EXP,
 *   Clim, Breakthrough EXP, HP, Mana, AP, RP, Speed, active Injury count)
 *   rides the embed DESCRIPTION; tab content rides FIELDS.
 * - Embed color follows the HP ratio: green >50%, amber 25-50%, red <25%,
 *   dark gray at 0 HP.
 * - Stateless customId `lyrian_sheet:<characterId>:<view>:<showAll>` — the
 *   select menu, the Refresh button and the context button all encode their
 *   destination state, so the interaction handler only parses.
 * - Class tracks display sheet-style Class Levels (internalLevel + 1 of
 *   ladderLength + 1 — Mastered shows 8/8, matching the player's Google
 *   Sheet) while the structured data keeps internalLevel + tier.
 * - Skills group by governing sub stat (FIT/CUN/RSN/AWR/PRS); untrained
 *   (0-point) skills hide unless showAll, collapsing to a count.
 * - Every string is clamped to the Discord limits (title 256, field value
 *   1024, description 4096, 25 fields, customId 100).
 */

import { findLyrianClass } from '../../content/lyrian-catalog.js';
import {
    getAffiliatedSubStat,
    LYRIAN_ARTISAN_SKILLS,
    LYRIAN_GATHERING_SKILLS,
    LYRIAN_MAIN_SKILL_SUBSTAT,
    type LyrianSkillId,
    type LyrianSubStat,
} from '../../schema/skills.js';
import { prettifyLyrianToken } from './formatter.js';

// ============================================================================
// VIEWS
// ============================================================================

/** The 7 sheet tabs, in select-menu order. `overview` is the default. */
export const DISCORD_SHEET_VIEWS = [
    'overview',
    'combat',
    'classes',
    'skills',
    'gear',
    'injuries',
    'bio',
] as const;
export type DiscordSheetView = (typeof DISCORD_SHEET_VIEWS)[number];

export const DISCORD_SHEET_DEFAULT_VIEW: DiscordSheetView = 'overview';

/** Display metadata per tab (select-menu option label/emoji + embed title). */
export const DISCORD_SHEET_VIEW_META: Record<
    DiscordSheetView,
    { label: string; emoji: string; blurb: string }
> = {
    overview: { label: 'Overview', emoji: '📋', blurb: 'Stats, defenses, class tracks' },
    combat: { label: 'Combat', emoji: '⚔️', blurb: 'AP/RP economy, defenses, carrying' },
    classes: { label: 'Classes', emoji: '🎓', blurb: 'Class tracks and internal levels' },
    skills: { label: 'Skills', emoji: '📜', blurb: 'Skills grouped by sub stat' },
    gear: { label: 'Gear', emoji: '🎒', blurb: 'Carried and equipped items' },
    injuries: { label: 'Injuries', emoji: '🩹', blurb: 'Active injuries and effects' },
    bio: { label: 'Bio', emoji: '📖', blurb: 'Background, alignment, languages' },
};

export function isDiscordSheetView(value: string): value is DiscordSheetView {
    return (DISCORD_SHEET_VIEWS as readonly string[]).includes(value);
}

// ============================================================================
// STATELESS CUSTOM ID
// ============================================================================

export const DISCORD_SHEET_CUSTOM_ID_PREFIX = 'lyrian_sheet';

/**
 * Canonical ladder length when a class-progress entry omits `ladderLength`.
 * Canon: CLASS_STEPS (storage/repos/class-progression.repo.ts) — all 188
 * v0.13.3 classes carry the uniform 7-step ladder (audit §2.1). Kept local
 * so this pure module does not drag the better-sqlite3 repo into its graph.
 */
const DEFAULT_LADDER_LENGTH = 7;

export interface DiscordSheetCustomId {
    characterId: string;
    view: DiscordSheetView;
    showAll: boolean;
}

/**
 * Encode `lyrian_sheet:<characterId>:<view>:<showAll>` (showAll as 0/1).
 * Well under Discord's 100-char customId limit: the worst view ('overview')
 * leaves 76 chars for the character id. Throws on an unknown view or an id
 * that cannot fit (trust-boundary validation — the interaction handler
 * round-trips through parseSheetCustomId).
 */
export function encodeSheetCustomId(
    characterId: string,
    view: DiscordSheetView,
    showAll: boolean | 0 | 1,
): string {
    if (!isDiscordSheetView(view)) {
        throw new TypeError(`Unknown Discord sheet view: ${String(view)}`);
    }
    if (!characterId) {
        throw new TypeError('characterId is required for a sheet customId');
    }
    const flag = showAll ? '1' : '0';
    const id = `${DISCORD_SHEET_CUSTOM_ID_PREFIX}:${characterId}:${view}:${flag}`;
    if (id.length > DISCORD_LIMITS.customId) {
        const budget = DISCORD_LIMITS.customId - (id.length - characterId.length);
        throw new RangeError(
            `Sheet customId would be ${id.length} chars (limit ${DISCORD_LIMITS.customId}); ` +
                `characterId must be at most ${budget} chars for view "${view}"`,
        );
    }
    return id;
}

/** Parse a sheet customId back to its parts; null on any malformed shape. */
export function parseSheetCustomId(customId: string): DiscordSheetCustomId | null {
    const parts = customId.split(':');
    if (parts.length !== 4) return null;
    const [prefix, characterId, view, flag] = parts;
    if (prefix !== DISCORD_SHEET_CUSTOM_ID_PREFIX) return null;
    if (!characterId) return null;
    if (!isDiscordSheetView(view)) return null;
    if (flag !== '0' && flag !== '1') return null;
    return { characterId, view: view as DiscordSheetView, showAll: flag === '1' };
}

// ============================================================================
// HP-RATIO EMBED COLOR
// ============================================================================

export const DISCORD_SHEET_COLORS = {
    /** HP > 50% — Discord green. */
    healthy: 0x57f287,
    /** HP 25-50% — amber. */
    hurt: 0xfab21e,
    /** HP < 25% — Discord red. */
    critical: 0xed4245,
    /** 0 HP — dark gray (downed/dead). */
    down: 0x2b2d31,
} as const;

export function sheetHpColor(currentHp: number, maxHp: number): number {
    if (currentHp <= 0) return DISCORD_SHEET_COLORS.down;
    if (maxHp <= 0) return DISCORD_SHEET_COLORS.healthy;
    const ratio = currentHp / maxHp;
    if (ratio > 0.5) return DISCORD_SHEET_COLORS.healthy;
    if (ratio >= 0.25) return DISCORD_SHEET_COLORS.hurt;
    return DISCORD_SHEET_COLORS.critical;
}

// ============================================================================
// DISCORD LIMITS + CLAMPING
// ============================================================================

export const DISCORD_LIMITS = {
    embedTitle: 256,
    embedDescription: 4096,
    embedFooter: 2048,
    fieldName: 256,
    fieldValue: 1024,
    embedFields: 25,
    customId: 100,
    selectOptions: 25,
    buttonLabel: 80,
    selectOptionLabel: 100,
    selectOptionDescription: 100,
    /** Discord rejects an embed whose title+description+fields total > 6000. */
    embedTotalChars: 6000,
} as const;

function clamp(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const MONOSPACE_FENCE = '```';

/** Wrap compact rows in a Discord monospace block (mobile readability). */
function codeBlock(lines: string[]): string {
    return `${MONOSPACE_FENCE}\n${lines.join('\n')}\n${MONOSPACE_FENCE}`;
}

function sheetField(name: string, value: string): DiscordSheetEmbedField {
    return {
        name: clamp(name, DISCORD_LIMITS.fieldName),
        value: clamp(value, DISCORD_LIMITS.fieldValue),
    };
}

function signed(n: number): string {
    return n >= 0 ? `+${n}` : String(n);
}

// ============================================================================
// INPUT CONTRACT (structural subsets — a full Character / LyrianDerivedStats /
// LyrianClassProgress[] is assignable to these)
// ============================================================================

export interface DiscordSheetInjury {
    name?: string;
    type?: string;
    effect?: string;
    severity?: number;
}

export interface DiscordSheetGearItem {
    name: string;
    quantity?: number;
    equipped?: boolean;
    slot?: string;
    storageZone?: string;
}

export interface DiscordSheetCharacter {
    id: string;
    name: string;
    /** Legacy 5e race column; Lyrian rows carry primaryRace instead. */
    race?: string;
    primaryRace?: string;
    /** Ancestry (sub-race) name or slug. */
    ancestry?: string;
    characterClass?: string;
    mainStats?: { power: number; focus: number; agility: number; toughness: number };
    subStats?: {
        fitness: number;
        cunning: number;
        reason: number;
        awareness: number;
        presence: number;
    };
    hp?: number;
    maxHp?: number;
    mana?: number;
    maxMana?: number;
    spiritCore?: number;
    exp?: number;
    storedExp?: number;
    clim?: number;
    /** Creation breakthrough EXP pool (canon 300; schema character.ts). */
    creationBreakthroughExp?: number;
    injuries?: DiscordSheetInjury[];
    /** Lyrian skill points by skill id (missing skills read as 0). */
    skills?: Record<string, number>;
    languages?: string[];
    background?: string;
    alignment?: string;
    /** From InventoryRepository.getInventoryWithDetails().items. */
    gear?: DiscordSheetGearItem[];
}

export interface DiscordSheetDerivedStats {
    maxHp?: number;
    maxMana?: number;
    maxAp?: number;
    maxRp?: number;
    speed?: number;
    initiativeBonus?: number;
    evasion?: number;
    dodgeEvasion?: number;
    guard?: number;
    blockGuard?: number;
    potency?: number;
    saveBonus?: number;
    astraResistance?: number;
    burdenLimit?: number;
}

/**
 * One character-class track. Structurally compatible with
 * LyrianClassProgress (class-progression.repo.ts) — extra fields
 * (characterId, unlockedStep, stepChoices) ride along untouched.
 */
export interface DiscordSheetClassProgress {
    /** Catalog class slug; resolve via findLyrianClass() for the name. */
    classId: string;
    /** Display-name override; default: catalog name, else prettified slug. */
    className?: string;
    /** 1-3 — the unlock gate (never a level; docs/CLASS-PROGRESSION.md). */
    tier: number;
    /** Ordered ladder steps learned, 0-7 (rulebook-vocabulary alias). */
    internalLevel: number;
    /** Catalog-derived ladder length; default 7 (all v0.13.3 classes). */
    ladderLength?: number;
    isMastered?: boolean;
    expSpent?: number;
}

export interface DiscordSheetOptions {
    /** Default: 'overview'. */
    view?: DiscordSheetView;
    /** Default: false — untrained skills collapse to a count. */
    showAll?: boolean;
}

// ============================================================================
// OUTPUT CONTRACT — Discord API JSON shapes (snake_case custom_id /
// min_values / max_values match the REST API field names 1:1). `data` is
// the consumer-side structured mirror: the only non-Discord key, so the
// Discord service (Chunk A2) can re-render or diff without re-deriving.
// ============================================================================

export interface DiscordSheetEmbedField {
    name: string;
    value: string;
    inline?: boolean;
}

export interface DiscordSheetEmbed {
    title?: string;
    description?: string;
    color?: number;
    fields?: DiscordSheetEmbedField[];
    footer?: { text: string };
}

export interface DiscordSheetButton {
    /** ComponentType.BUTTON. */
    type: 2;
    /** ButtonStyle: 1 primary, 2 secondary, 3 success, 4 danger. */
    style: 1 | 2 | 3 | 4;
    label: string;
    emoji?: { name: string };
    custom_id: string;
    disabled?: boolean;
}

export interface DiscordSheetSelectOption {
    label: string;
    value: string;
    description?: string;
    emoji?: { name: string };
    default?: boolean;
}

export interface DiscordSheetSelectMenu {
    /** ComponentType.STRING_SELECT. */
    type: 3;
    custom_id: string;
    placeholder?: string;
    min_values?: number;
    max_values?: number;
    options: DiscordSheetSelectOption[];
}

export type DiscordSheetComponent = DiscordSheetButton | DiscordSheetSelectMenu;

export interface DiscordSheetActionRow {
    /** ComponentType.ACTION_ROW. */
    type: 1;
    components: DiscordSheetComponent[];
}

// --- structured `data` mirror ----------------------------------------------

export interface DiscordSheetClassRow {
    classId: string;
    className: string;
    tier: number;
    internalLevel: number;
    ladderLength: number;
    /** Sheet-style display level: internalLevel + 1 (Mastered = 8/8). */
    displayLevel: number;
    displayMaxLevel: number;
    mastered: boolean;
    expSpent: number;
}

export interface DiscordSheetSkillRow {
    skillId: string;
    name: string;
    subStat: LyrianSubStat | 'other';
    points: number;
    /** True when collapsed out of the rendered tab (showAll off, 0 points). */
    hidden: boolean;
}

export interface DiscordSheetData {
    characterId: string;
    view: DiscordSheetView;
    showAll: boolean;
    identity: {
        name: string;
        race: string;
        ancestry?: string;
        spiritCore: number;
        exp: number;
        clim: number;
        breakthroughExp: number;
    };
    hp: { current: number; max: number; ratio: number; color: number };
    classes: DiscordSheetClassRow[];
    skills: DiscordSheetSkillRow[];
    injuries: { count: number; items: Array<{ name: string; type?: string; effect?: string }> };
    gearCount: number;
}

export interface DiscordSheetPayload {
    /** Exactly one embed — the current tab. */
    embeds: DiscordSheetEmbed[];
    /** Row 1: the 7-tab select menu. Row 2: Refresh + context button. */
    components: DiscordSheetActionRow[];
    /** Structured mirror of everything rendered (keeps internalLevel/tier). */
    data: DiscordSheetData;
}

// ============================================================================
// INTERNAL BUILDERS
// ============================================================================

const SHEET_FOOTER = 'Lyrian Chronicles v0.13.3 · character sheet';

/**
 * Resolve class-progress entries to display rows. Class names come from the
 * read-only catalog (findLyrianClass) with a prettified-slug fallback, so a
 * stale classId degrades instead of throwing. Display numbering is the
 * sheet-style Class Level: internalLevel + 1 of ladderLength + 1.
 */
function resolveClassRows(classProgress: DiscordSheetClassProgress[]): DiscordSheetClassRow[] {
    return classProgress.map((entry) => {
        const ladderLength =
            entry.ladderLength !== undefined && entry.ladderLength > 0
                ? entry.ladderLength
                : DEFAULT_LADDER_LENGTH;
        const internalLevel = Math.max(0, Math.min(entry.internalLevel, ladderLength));
        return {
            classId: entry.classId,
            className:
                entry.className ??
                findLyrianClass(entry.classId)?.name ??
                prettifyLyrianToken(entry.classId),
            tier: entry.tier,
            internalLevel,
            ladderLength,
            displayLevel: internalLevel + 1,
            displayMaxLevel: ladderLength + 1,
            mastered: entry.isMastered ?? internalLevel >= ladderLength,
            expSpent: entry.expSpent ?? 0,
        };
    });
}

function classTrackLines(rows: DiscordSheetClassRow[]): string[] {
    if (rows.length === 0) return ['No classes unlocked yet.'];
    return rows.map(
        (row) =>
            `${clamp(row.className, 20).padEnd(20, ' ')} T${row.tier}  ` +
            `L${row.displayLevel}/${row.displayMaxLevel}` +
            (row.mastered ? '  ★ Mastered' : ''),
    );
}

/** Sub-stat abbreviations for the skills tab group labels. */
const SUB_STAT_ABBREV: Record<LyrianSubStat, string> = {
    fitness: 'FIT',
    cunning: 'CUN',
    reason: 'RSN',
    awareness: 'AWR',
    presence: 'PRS',
};

/**
 * Every canonical skill as a row: the 21 main skills in rulebook order
 * (grouped by LYRIAN_MAIN_SKILL_SUBSTAT) + the 6 artisan and 4 gathering
 * skills in an unaffiliated 'other' group, plus any stray recorded id.
 * Missing skills read as 0 points (partialRecord canon). `hidden` marks the
 * 0-point skills collapsed out of the rendered tab unless showAll.
 */
function collectSkillRows(
    skills: Record<string, number> | undefined,
    showAll: boolean,
): DiscordSheetSkillRow[] {
    const points = skills ?? {};
    const rows: DiscordSheetSkillRow[] = [];
    const push = (skillId: string, subStat: LyrianSubStat | 'other') => {
        const raw: number | undefined = points[skillId];
        const value = raw ?? 0;
        rows.push({
            skillId,
            name: prettifyLyrianToken(skillId),
            subStat,
            points: value,
            hidden: !showAll && value === 0,
        });
    };
    for (const [skillId, subStat] of Object.entries(
        LYRIAN_MAIN_SKILL_SUBSTAT,
    ) as Array<[string, LyrianSubStat]>) {
        push(skillId, subStat);
    }
    for (const skillId of [...LYRIAN_ARTISAN_SKILLS, ...LYRIAN_GATHERING_SKILLS]) {
        push(skillId, 'other');
    }
    const canonical = new Set<string>([
        ...Object.keys(LYRIAN_MAIN_SKILL_SUBSTAT),
        ...LYRIAN_ARTISAN_SKILLS,
        ...LYRIAN_GATHERING_SKILLS,
    ]);
    for (const skillId of Object.keys(points)) {
        if (!canonical.has(skillId)) {
            push(skillId, getAffiliatedSubStat(skillId as LyrianSkillId) ?? 'other');
        }
    }
    return rows;
}

/**
 * One skills-tab group field. Trained skills render as monospace rows;
 * hidden 0-point skills collapse to a `(+N hidden)` count line. The 'other'
 * group only renders when the character has trained artisan/gathering skills
 * (or showAll is on); the five main groups always render.
 */
function skillGroupField(
    subStat: LyrianSubStat | 'other',
    rows: DiscordSheetSkillRow[],
): DiscordSheetEmbedField | null {
    const visible = rows.filter((row) => !row.hidden);
    const hiddenCount = rows.length - visible.length;
    if (subStat === 'other' && visible.length === 0) return null;
    const lines = visible.map(
        (row) => `${clamp(row.name, 24).padEnd(24, ' ')}+${row.points}`,
    );
    if (hiddenCount > 0) lines.push(`(+${hiddenCount} hidden)`);
    const label =
        subStat === 'other'
            ? 'OTH · Artisan & Gathering'
            : `${SUB_STAT_ABBREV[subStat]} · ${prettifyLyrianToken(subStat)}`;
    return sheetField(label, codeBlock(lines));
}

/**
 * The pinned header — identical on every tab (embed description). Carries
 * all 12 pinned items: Name, Race/Sub-race, Spirit Core, EXP, Clim,
 * Breakthrough EXP, HP, Mana, AP, RP, Speed, active Injury count.
 */
function headerDescription(
    character: DiscordSheetCharacter,
    derived: DiscordSheetDerivedStats,
    hpCurrent: number,
    hpMax: number,
    injuryCount: number,
): string {
    const race = character.primaryRace ?? character.race ?? 'Unknown';
    const ancestry = character.ancestry
        ? ` (${prettifyLyrianToken(character.ancestry)})`
        : '';
    const manaCurrent = character.mana ?? 0;
    const manaMax = character.maxMana ?? derived.maxMana ?? 0;
    return [
        `**${clamp(character.name, 64)}** · ${race}${ancestry}`,
        `**Spirit Core** ${character.spiritCore ?? 0} · **EXP** ${character.exp ?? 0}` +
            ` · **Clim** ${character.clim ?? 0} · **Breakthrough EXP** ${character.creationBreakthroughExp ?? 0}`,
        `**HP** ${hpCurrent}/${hpMax} · **Mana** ${manaCurrent}/${manaMax}` +
            ` · **AP** ${derived.maxAp ?? '—'} · **RP** ${derived.maxRp ?? '—'}` +
            ` · **Speed** ${derived.speed !== undefined ? `${derived.speed} ft` : '—'}`,
        `**Injuries** ${injuryCount} active`,
    ].join('\n');
}

// ============================================================================
// TAB CONTENT BUILDERS
// ============================================================================

function statFields(character: DiscordSheetCharacter): DiscordSheetEmbedField[] {
    const fields: DiscordSheetEmbedField[] = [];
    if (character.mainStats) {
        const s = character.mainStats;
        fields.push(
            sheetField(
                'Main Stats',
                codeBlock([
                    `POW ${s.power}   FOC ${s.focus}`,
                    `AGI ${s.agility}   TOU ${s.toughness}`,
                ]),
            ),
        );
    }
    if (character.subStats) {
        const s = character.subStats;
        fields.push(
            sheetField(
                'Sub Stats',
                codeBlock([
                    `FIT ${s.fitness}   CUN ${s.cunning}   RSN ${s.reason}`,
                    `AWR ${s.awareness}   PRS ${s.presence}`,
                ]),
            ),
        );
    }
    return fields;
}

/** Action economy + defenses + carrying — the combat tab, reused by overview. */
function combatFields(derived: DiscordSheetDerivedStats): DiscordSheetEmbedField[] {
    const fields: DiscordSheetEmbedField[] = [];
    const economy = [
        derived.maxAp !== undefined ? `AP ${derived.maxAp}` : null,
        derived.maxRp !== undefined ? `RP ${derived.maxRp}` : null,
        derived.speed !== undefined ? `Speed ${derived.speed} ft` : null,
        derived.initiativeBonus !== undefined
            ? `Initiative ${signed(derived.initiativeBonus)}`
            : null,
    ].filter((line): line is string => line !== null);
    if (economy.length > 0) {
        fields.push(sheetField('Action Economy', codeBlock(economy)));
    }
    const defenses = [
        derived.evasion !== undefined
            ? `Evasion ${derived.evasion}${
                  derived.dodgeEvasion !== undefined ? ` (Dodge ${derived.dodgeEvasion})` : ''
              }`
            : null,
        derived.guard !== undefined
            ? `Guard ${derived.guard}${
                  derived.blockGuard !== undefined ? ` (Block ${derived.blockGuard})` : ''
              }`
            : null,
        derived.potency !== undefined ? `Potency ${derived.potency}` : null,
        derived.saveBonus !== undefined ? `Save Bonus ${signed(derived.saveBonus)}` : null,
        derived.astraResistance !== undefined
            ? `Astra Resistance ${derived.astraResistance}`
            : null,
    ].filter((line): line is string => line !== null);
    if (defenses.length > 0) {
        fields.push(sheetField('Defenses', codeBlock(defenses)));
    }
    if (derived.burdenLimit !== undefined) {
        fields.push(
            sheetField('Carrying', codeBlock([`Burden Limit ${derived.burdenLimit}`])),
        );
    }
    return fields;
}

function classTrackField(rows: DiscordSheetClassRow[]): DiscordSheetEmbedField {
    return sheetField('Class Tracks', codeBlock(classTrackLines(rows)));
}

function gearField(gear: DiscordSheetGearItem[]): DiscordSheetEmbedField {
    if (gear.length === 0) return sheetField('Equipment', 'Empty — no gear carried.');
    // Equipped first; the sort is stable, so the carried order is preserved.
    const sorted = [...gear].sort(
        (a, b) => Number(b.equipped ?? false) - Number(a.equipped ?? false),
    );
    const lines = sorted.map((item) => {
        const qty = (item.quantity ?? 1) > 1 ? ` x${item.quantity}` : '';
        const slot = item.slot ? ` [${item.slot}]` : '';
        const zone =
            item.storageZone && item.storageZone !== 'combat'
                ? ` (${item.storageZone})`
                : '';
        return `${clamp(item.name, 24)}${qty}${slot}${zone}`;
    });
    return sheetField('Equipment', codeBlock(lines));
}

function injuryField(injuries: DiscordSheetInjury[]): DiscordSheetEmbedField {
    if (injuries.length === 0) return sheetField('Injuries (0)', 'None — fighting fit.');
    const lines = injuries.map((injury) => {
        const name =
            injury.name ?? (injury.type ? prettifyLyrianToken(injury.type) : 'Injury');
        const severity =
            injury.severity !== undefined && injury.severity > 1
                ? ` (Sev ${injury.severity})`
                : '';
        return `${clamp(name, 22)}${severity}${
            injury.effect ? ` — ${clamp(injury.effect, 40)}` : ''
        }`;
    });
    return sheetField(`Injuries (${injuries.length})`, codeBlock(lines));
}

function bioFields(character: DiscordSheetCharacter): DiscordSheetEmbedField[] {
    return [
        sheetField('Background', character.background?.trim() || '—'),
        sheetField('Alignment', character.alignment?.trim() || '—'),
        sheetField(
            'Languages',
            character.languages?.length
                ? character.languages.map(prettifyLyrianToken).join(', ')
                : '—',
        ),
    ];
}

// ============================================================================
// COMPONENTS — row 1: the 7-tab select menu; row 2: Refresh + context button
// ============================================================================

function buildComponents(
    characterId: string,
    view: DiscordSheetView,
    showAll: boolean,
): DiscordSheetActionRow[] {
    const customId = encodeSheetCustomId(characterId, view, showAll);
    const selectRow: DiscordSheetActionRow = {
        type: 1,
        components: [
            {
                type: 3,
                custom_id: customId,
                placeholder: 'Jump to tab…',
                min_values: 1,
                max_values: 1,
                options: DISCORD_SHEET_VIEWS.map((v) => ({
                    label: `${DISCORD_SHEET_VIEW_META[v].emoji} ${DISCORD_SHEET_VIEW_META[v].label}`,
                    value: v,
                    description: clamp(
                        DISCORD_SHEET_VIEW_META[v].blurb,
                        DISCORD_LIMITS.selectOptionDescription,
                    ),
                    default: v === view,
                })),
            },
        ],
    };
    const buttons: DiscordSheetButton[] = [
        { type: 2, style: 1, label: 'Refresh', emoji: { name: '🔄' }, custom_id: customId },
    ];
    if (view === 'skills') {
        buttons.push(
            showAll
                ? {
                      type: 2,
                      style: 2,
                      label: 'Trained Only',
                      custom_id: encodeSheetCustomId(characterId, 'skills', false),
                  }
                : {
                      type: 2,
                      style: 2,
                      label: 'Show All Skills',
                      custom_id: encodeSheetCustomId(characterId, 'skills', true),
                  },
        );
    } else if (view !== 'combat') {
        buttons.push({
            type: 2,
            style: 4,
            label: 'Combat',
            emoji: { name: '⚔️' },
            custom_id: encodeSheetCustomId(characterId, 'combat', showAll),
        });
    }
    return [selectRow, { type: 1, components: buttons }];
}

// ============================================================================
// PUBLIC BUILDER
// ============================================================================

/**
 * Build the Discord character sheet payload for one view. Pure: the result
 * is a deterministic function of (character, derivedStats, classProgress,
 * options) — no clock, no RNG, no I/O beyond the read-only class catalog.
 */
export function buildDiscordSheetPayload(
    character: DiscordSheetCharacter,
    derivedStats: DiscordSheetDerivedStats = {},
    classProgress: DiscordSheetClassProgress[] = [],
    options: DiscordSheetOptions = {},
): DiscordSheetPayload {
    const view = options.view ?? DISCORD_SHEET_DEFAULT_VIEW;
    if (!isDiscordSheetView(view)) {
        throw new TypeError(`Unknown Discord sheet view: ${String(view)}`);
    }
    const showAll = options.showAll ?? false;

    const injuries = character.injuries ?? [];
    const gear = character.gear ?? [];
    const classRows = resolveClassRows(classProgress);
    const skillRows = collectSkillRows(character.skills, showAll);
    const hpCurrent = character.hp ?? 0;
    const hpMax = character.maxHp ?? derivedStats.maxHp ?? 0;
    const color = sheetHpColor(hpCurrent, hpMax);

    let fields: DiscordSheetEmbedField[] = [];
    switch (view) {
        case 'overview':
            fields = [
                ...statFields(character),
                ...combatFields(derivedStats),
                classTrackField(classRows),
            ];
            break;
        case 'combat':
            fields = combatFields(derivedStats);
            break;
        case 'classes':
            fields = [classTrackField(classRows)];
            break;
        case 'skills': {
            const groups = new Map<LyrianSubStat | 'other', DiscordSheetSkillRow[]>();
            for (const row of skillRows) {
                const list = groups.get(row.subStat);
                if (list) list.push(row);
                else groups.set(row.subStat, [row]);
            }
            // Map iteration order = collectSkillRows insertion order =
            // rulebook order (the 5 main sub stats, then unaffiliated 'other').
            for (const [subStat, rows] of groups) {
                const groupField = skillGroupField(subStat, rows);
                if (groupField) fields.push(groupField);
            }
            break;
        }
        case 'gear':
            fields = [gearField(gear)];
            break;
        case 'injuries':
            fields = [injuryField(injuries)];
            break;
        case 'bio':
            fields = bioFields(character);
            break;
    }
    fields = fields.slice(0, DISCORD_LIMITS.embedFields);

    const embed: DiscordSheetEmbed = {
        title: clamp(
            `${character.name} — ${DISCORD_SHEET_VIEW_META[view].label}`,
            DISCORD_LIMITS.embedTitle,
        ),
        description: clamp(
            headerDescription(character, derivedStats, hpCurrent, hpMax, injuries.length),
            DISCORD_LIMITS.embedDescription,
        ),
        color,
        fields,
        footer: { text: SHEET_FOOTER },
    };

    const data: DiscordSheetData = {
        characterId: character.id,
        view,
        showAll,
        identity: {
            name: character.name,
            race: character.primaryRace ?? character.race ?? 'Unknown',
            ancestry: character.ancestry,
            spiritCore: character.spiritCore ?? 0,
            exp: character.exp ?? 0,
            clim: character.clim ?? 0,
            breakthroughExp: character.creationBreakthroughExp ?? 0,
        },
        hp: {
            current: hpCurrent,
            max: hpMax,
            ratio: hpMax > 0 ? hpCurrent / hpMax : hpCurrent > 0 ? 1 : 0,
            color,
        },
        classes: classRows,
        skills: skillRows,
        injuries: {
            count: injuries.length,
            items: injuries.map((injury) => ({
                name:
                    injury.name ??
                    (injury.type ? prettifyLyrianToken(injury.type) : 'Injury'),
                type: injury.type,
                effect: injury.effect,
            })),
        },
        gearCount: gear.length,
    };

    return {
        embeds: [embed],
        components: buildComponents(character.id, view, showAll),
        data,
    };
}

