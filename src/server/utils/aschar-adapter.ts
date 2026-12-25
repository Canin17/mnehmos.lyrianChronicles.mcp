/**
 * LYRIAN CHRONICLES v0.13.3 — CLIO `.aschar.json` BIDIRECTIONAL ADAPTER
 *
 * Pure, DB-free bridge between the official website's character vault format
 * (`https://clio.angelssword.com/characterbuilder/`, `CharacterExport` in
 * `js/character-export.js`) and the Lyrian Chronicles MCP engine.
 *
 * Format envelope (ground truth from `character-export.js`):
 *   {
 *     "format": "angelssword-character",
 *     "version": 1,
 *     "exportedAt": "2026-...",
 *     "app": "clio-characterbuilder" | "lyrian-chronicles-mcp",
 *     "character": { ... }
 *   }
 *
 * Bare vault character objects (without the envelope) are also accepted on
 * import, matching `CharacterExport.parseImport`.
 *
 * Tier-1 bridge + Tier-2 future-proofing:
 * - Preserves `sourceVaultId` (on import) and stamps `mcpCharacterId` +
 *   deterministic `vaultId` (on export) so a future Battle Mode browser
 *   companion can match ability clicks directly to the persisted character.
 * - Never blindly drops overrides, homebrew items/abilities, or portraits:
 *   surfaces an explicit `audit` summary (warnings, override keys, homebrew
 *   names, extracted base64 `portraitData`) for the DM / player / bot.
 */

import {
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianItem,
    findLyrianPrimaryRace,
    normalizedLookup,
} from '../../content/lyrian-catalog.js';
import type { LyrianItem } from '../../content/lyrian-catalog.schema.js';
import {
    findLyrianClan,
    type Character,
    type LyrianMainStats,
    type LyrianSubStats,
} from '../../schema/character.js';
import type { Item, LyrianStorageZone } from '../../schema/inventory.js';
import {
    LYRIAN_ARTISAN_SKILLS,
    LYRIAN_GATHERING_SKILLS,
    LYRIAN_MAIN_SKILLS,
    type LyrianExpertise,
    type LyrianSkillId,
} from '../../schema/skills.js';
import { toEngineLyrianItem } from '../../services/lyrian-item.service.js';
import { prettifyLyrianToken } from './formatter.js';

// ============================================================================
// CONSTANTS & TYPES
// ============================================================================

export const ASCHAR_FORMAT = 'angelssword-character' as const;
export const ASCHAR_VERSION = 1 as const;
export const ASCHAR_APP_ID = 'lyrian-chronicles-mcp' as const;

export interface AscharRaceData {
    primaryRaceId?: string | null;
    primaryRaceName?: string | null;
    ancestryId?: string | null;
    ancestryName?: string | null;
    elementalMastery?: string | null;
    demonHouseId?: string | null;
    demonHouseName?: string | null;
    mixedHouse?: boolean;
    mixedHouseNames?: string[];
    noHumanBonus?: boolean;
    imageUrl?: string | null;
    ancestryImageUrl?: string | null;
    [key: string]: unknown;
}

export interface AscharClassLevelBonus {
    level?: number;
    type?: 'main' | 'sub' | 'skill' | string;
    statKey?: string;
    [key: string]: unknown;
}

export interface AscharClassEntry {
    classId?: string;
    name?: string;
    tier?: number;
    /** 1-based sheet class level (1 = unlocked / Key Ability, 8 = Mastered). */
    levels?: number;
    freeGrant?: boolean;
    freeGrantLevel?: number;
    levelBonuses?: AscharClassLevelBonus[];
    keyAbilityStatBonuses?: Record<string, number>;
    [key: string]: unknown;
}

export interface AscharBreakthroughEntry {
    breakthroughId?: string;
    name?: string;
    cost?: number;
    choice?: string;
    fromCreationPool?: boolean;
    creation?: boolean;
    paidWithExp?: boolean;
    statPicks?: Array<{ type?: 'main' | 'sub' | string; key?: string }>;
    [key: string]: unknown;
}

export interface AscharSkillEntry {
    points?: number;
    expertise?: Array<{ name?: string; points?: number; racial?: boolean }>;
}

export interface AscharInventoryEntry {
    itemId?: string;
    name?: string;
    baseName?: string;
    customName?: string;
    qty?: number;
    cost?: number | string;
    burden?: number | string;
    equipped?: boolean;
    custom?: boolean;
    mods?: string[];
    materialBonus?: {
        material?: string;
        kind?: string;
        effects?: { dr?: Record<string, number>; [key: string]: unknown };
        [key: string]: unknown;
    };
    staffConfig?: Record<string, unknown>;
    [key: string]: unknown;
}

export interface AscharCharacterObject {
    vaultId?: string;
    mcpCharacterId?: string;
    name?: string;
    gender?: string;
    gameMode?: string | null;
    background?: string;
    alignment?: string;
    race?: AscharRaceData;
    raceBonuses?: {
        mainStat?: string | null;
        subStat?: string | null;
        mainVal?: number;
        subVal?: number;
    };
    mainStats?: Partial<LyrianMainStats>;
    subStats?: Partial<LyrianSubStats>;
    effectiveMainStats?: Partial<LyrianMainStats> | null;
    effectiveSubStats?: Partial<LyrianSubStats> | null;
    derivedStats?: Record<string, unknown> | null;
    classes?: AscharClassEntry[];
    breakthroughs?: AscharBreakthroughEntry[];
    skills?: Record<string, AscharSkillEntry>;
    inventory?: AscharInventoryEntry[];
    equipment?: AscharInventoryEntry[];
    bags?: Record<string, Array<{ sourceIdx?: number; qty?: number }>>;
    proficiencies?: {
        weapons?: string[];
        armor?: string[];
        languages?: string[];
        tools?: string[];
    };
    resources?: {
        breakthroughExp?: number;
        classExp?: number;
        interludePoints?: number;
        skillPoints?: number;
        clim?: number;
    };
    totalExp?: number;
    clim?: number;
    currentHp?: number;
    currentMana?: number;
    currentRp?: number;
    shieldHp?: number;
    maxBurden?: number;
    burdenOverride?: boolean;
    portraitData?: string;
    portraitUrl?: string;
    overrides?: Record<string, unknown>;
    derivedOverrides?: Record<string, Array<{ amount?: number; source?: string }>>;
    homebrewAbilities?: Array<{ abilityId?: string; name?: string }>;
    [key: string]: unknown;
}

export interface AscharEnvelope {
    format: typeof ASCHAR_FORMAT;
    version: typeof ASCHAR_VERSION;
    exportedAt: string;
    app: string;
    character: AscharCharacterObject;
}

export interface AscharImportAudit {
    sourceApp?: string;
    sourceVaultId?: string;
    warnings: string[];
    hasOverrides: boolean;
    overrideKeys: string[];
    homebrewItems: string[];
    homebrewAbilities: string[];
    unknownClasses: string[];
    unknownBreakthroughs: string[];
    unknownSkills: string[];
    /** Base64 data URL from `portraitData` if present (kept out of DB URL column). */
    extractedPortraitDataUrl?: string;
}

export interface ConvertedAscharClassTrack {
    classId: string;
    tier: number;
    unlockedStep: number;
    isMastered: boolean;
    expSpent: number;
    stepChoices: Array<{
        step: number;
        kind: 'skills' | 'heart' | 'soul';
        text: string;
        choice?: unknown;
    }>;
}

export interface ConvertedAscharBreakthrough {
    breakthroughId: string;
    expSpent: number;
    fromCreationPool: boolean;
}

export interface ConvertedAscharInventoryItem {
    item: Omit<Item, 'createdAt' | 'updatedAt'>;
    quantity: number;
    equipped: boolean;
    slot?: string;
    storageZone: LyrianStorageZone;
}

export interface ConvertedAscharImport {
    characterInput: {
        name: string;
        race: string;
        primaryRace: 'human' | 'demon' | 'chimera' | 'fae' | 'youkai';
        ancestry?: string;
        characterClass: string;
        mainStats: LyrianMainStats;
        subStats: LyrianSubStats;
        hp?: number;
        maxHp?: number;
        mana?: number;
        maxMana?: number;
        tempHp: number;
        spiritCore: number;
        exp: number;
        clim: number;
        interludePoints: number;
        burdenLimit: number;
        skills: Record<string, number>;
        expertises: LyrianExpertise[];
        elementalMasteries: string[];
        weaponProficiencies: string[];
        armorProficiencies: string[];
        toolProficiencies: string[];
        languages: string[];
        knownSpells: string[];
        background?: string;
        alignment?: string;
        tokenImageUrl?: string;
    };
    classTracks: ConvertedAscharClassTrack[];
    breakthroughs: ConvertedAscharBreakthrough[];
    inventory: ConvertedAscharInventoryItem[];
    audit: AscharImportAudit;
}

// ============================================================================
// SKILL NAME MAPPING (Web Title Case <-> Engine LyrianSkillId)
// ============================================================================

const ALL_CANONICAL_SKILLS: readonly LyrianSkillId[] = [
    ...LYRIAN_MAIN_SKILLS,
    ...LYRIAN_ARTISAN_SKILLS,
    ...LYRIAN_GATHERING_SKILLS,
];

const SKILL_LOOKUP: ReadonlyMap<string, LyrianSkillId> = (() => {
    const map = new Map<string, LyrianSkillId>();
    for (const id of ALL_CANONICAL_SKILLS) {
        map.set(normalizedLookup(id), id);
        map.set(normalizedLookup(prettifyLyrianToken(id)), id);
    }
    // Website/rulebook display aliases that differ slightly from engine slugs
    map.set(normalizedLookup('Armorsmith'), 'armorsmithing');
    map.set(normalizedLookup('Blacksmithing'), 'blacksmith');
    map.set(normalizedLookup('Alchemy'), 'alchemist');
    map.set(normalizedLookup('Farming'), 'farmer');
    map.set(normalizedLookup('Carpentry'), 'carpenter');
    map.set(normalizedLookup('Artificing'), 'artificer');
    return map;
})();

const ENGINE_TO_WEB_SKILL_NAME: Readonly<Record<string, string>> = {
    athletics: 'Athletics',
    riding: 'Riding',
    deception: 'Deception',
    roguecraft: 'Roguecraft',
    stealth: 'Stealth',
    artifice: 'Artifice',
    appraise: 'Appraise',
    common_knowledge: 'Common Knowledge',
    flight: 'Flight',
    history: 'History',
    linguistics: 'Linguistics',
    magic: 'Magic',
    medicine: 'Medicine',
    religion: 'Religion',
    animal_husbandry: 'Animal Husbandry',
    insight: 'Insight',
    perception: 'Perception',
    survival: 'Survival',
    art: 'Art',
    intimidation: 'Intimidation',
    negotiation: 'Negotiation',
    blacksmith: 'Blacksmith',
    alchemist: 'Alchemist',
    farmer: 'Farmer',
    carpenter: 'Carpenter',
    armorsmithing: 'Armorsmithing',
    artificer: 'Artificer',
    mining: 'Mining',
    woodcutting: 'Woodcutting',
    plant_gathering: 'Plant Gathering',
    trapping: 'Trapping',
};

const MAIN_STAT_KEYS = ['power', 'focus', 'agility', 'toughness'] as const;
const SUB_STAT_KEYS = ['fitness', 'cunning', 'reason', 'awareness', 'presence'] as const;

type MainStatKey = (typeof MAIN_STAT_KEYS)[number];
type SubStatKey = (typeof SUB_STAT_KEYS)[number];

function isMainStatKey(k: string | undefined | null): k is MainStatKey {
    return typeof k === 'string' && (MAIN_STAT_KEYS as readonly string[]).includes(k.toLowerCase());
}

function isSubStatKey(k: string | undefined | null): k is SubStatKey {
    return typeof k === 'string' && (SUB_STAT_KEYS as readonly string[]).includes(k.toLowerCase());
}

function clampNonNegInt(n: unknown, fallback = 0): number {
    const parsed = typeof n === 'number' ? n : typeof n === 'string' ? Number.parseFloat(n) : Number.NaN;
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(0, Math.floor(parsed));
}

function uniqueStrings(values: Iterable<string>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of values) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(trimmed);
    }
    return out;
}

function slugifyId(text: string): string {
    return text
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'custom';
}

/** Strip multi-take suffix from a Clio breakthrough display name ("Weapon Training: Bows" -> "Weapon Training"). */
function baseBreakthroughName(bt: AscharBreakthroughEntry): string {
    const name = (bt.name ?? bt.breakthroughId ?? '').trim();
    let choice = bt.choice;
    if (!choice && typeof bt.breakthroughId === 'string' && bt.breakthroughId.includes('::')) {
        choice = bt.breakthroughId.split('::').slice(1).join('::');
    }
    if (!choice) return name;
    const suffix = `: ${String(choice)}`;
    if (name.length > suffix.length && name.slice(-suffix.length).toLowerCase() === suffix.toLowerCase()) {
        return name.slice(0, -suffix.length);
    }
    const cut = name.lastIndexOf(': ');
    return cut > 0 ? name.slice(0, cut) : name;
}

function breakthroughChoiceOf(bt: AscharBreakthroughEntry): string | undefined {
    if (bt.choice && String(bt.choice).trim()) return String(bt.choice).trim();
    if (typeof bt.breakthroughId === 'string' && bt.breakthroughId.includes('::')) {
        const tail = bt.breakthroughId.split('::').slice(1).join('::').trim();
        return tail || undefined;
    }
    return undefined;
}

function baseBreakthroughId(bt: AscharBreakthroughEntry): string {
    const raw = (bt.breakthroughId ?? '').trim();
    if (!raw) return '';
    return raw.split('::')[0].trim();
}

function defaultRacialLanguages(primaryRace: string): string[] {
    switch (primaryRace) {
        case 'demon':
            return ['Common', 'Sorthen'];
        case 'fae':
            return ['Sylvan', 'Common'];
        case 'youkai':
            return ['Kiraran', 'Common'];
        default:
            return ['Common'];
    }
}

// ============================================================================
// IMPORT: `.aschar.json` -> ENGINE INPUTS
// ============================================================================

/**
 * Parse either an `.aschar.json` envelope, a bare vault character object, or a
 * JSON string containing either. Throws a clear Error on malformed inputs.
 */
export function parseAscharPayload(
    input: string | Record<string, unknown>,
): { character: AscharCharacterObject; sourceApp?: string } {
    let parsed: unknown = input;
    if (typeof input === 'string') {
        try {
            parsed = JSON.parse(input);
        } catch (err) {
            throw new Error(
                `Invalid .aschar.json string: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Not an Angel\'s Sword character payload (expected JSON object).');
    }
    const obj = parsed as Record<string, unknown>;
    let character: AscharCharacterObject | null = null;
    let sourceApp: string | undefined;

    if (obj.format === ASCHAR_FORMAT && obj.character && typeof obj.character === 'object') {
        character = obj.character as AscharCharacterObject;
        if (typeof obj.app === 'string') sourceApp = obj.app;
    } else if (
        obj.mainStats !== undefined ||
        obj.effectiveMainStats !== undefined ||
        obj.race !== undefined ||
        obj.classes !== undefined
    ) {
        character = obj as AscharCharacterObject;
    }

    if (!character) {
        throw new Error(
            `Not an Angel's Sword .aschar.json file (expected format "${ASCHAR_FORMAT}" envelope or a vault character with race/mainStats/classes).`,
        );
    }
    if (character.name !== undefined && character.name !== null && typeof character.name !== 'string') {
        throw new Error('Malformed .aschar.json character: name must be a string.');
    }
    if (character.mainStats !== undefined && (typeof character.mainStats !== 'object' || character.mainStats === null)) {
        throw new Error('Malformed .aschar.json character: mainStats must be an object.');
    }

    return { character, sourceApp };
}

/**
 * Convert a parsed `.aschar.json` payload into engine-ready character, class,
 * breakthrough, and inventory records plus a transparent import audit report.
 */
export function convertAscharToEngineData(
    input: string | Record<string, unknown>,
    options: { newName?: string } = {},
): ConvertedAscharImport {
    const { character: raw, sourceApp } = parseAscharPayload(input);
    const warnings: string[] = [];
    const unknownClasses: string[] = [];
    const unknownBreakthroughs: string[] = [];
    const unknownSkills: string[] = [];
    const homebrewItems: string[] = [];
    const homebrewAbilities: string[] = [];
    const overrideKeys: string[] = [];

    // 1. Identity & Race
    const name = (options.newName ?? raw.name ?? '').trim() || 'Unnamed Character';
    const raceObj = raw.race ?? {};
    const raceQuery = (raceObj.primaryRaceId ?? raceObj.primaryRaceName ?? '').trim();
    const catalogRace = raceQuery ? findLyrianPrimaryRace(raceQuery) : undefined;
    let primaryRace: 'human' | 'demon' | 'chimera' | 'fae' | 'youkai' = 'human';
    let raceDisplayName = 'Human';
    if (catalogRace) {
        const lower = catalogRace.slug.toLowerCase();
        if (lower === 'human' || lower === 'demon' || lower === 'chimera' || lower === 'fae' || lower === 'youkai') {
            primaryRace = lower;
            raceDisplayName = catalogRace.name;
        }
    } else if (raceQuery) {
        warnings.push(`Unrecognized primary race "${raceQuery}" — defaulted to Human.`);
    }

    // Ancestry / Demon House / Clan
    let ancestry: string | undefined;
    const ancestryQuery = (raceObj.ancestryId ?? raceObj.ancestryName ?? '').trim();
    const demonHouseQuery = (raceObj.demonHouseName ?? raceObj.demonHouseId ?? '').trim();
    if (ancestryQuery) {
        const catAnc = findLyrianAncestry(ancestryQuery);
        if (catAnc) {
            ancestry = catAnc.slug;
        } else if (catalogRace) {
            const clan = findLyrianClan(catalogRace, ancestryQuery);
            ancestry = clan ? clan.slug : slugifyId(ancestryQuery);
        } else {
            ancestry = slugifyId(ancestryQuery);
        }
    } else if (primaryRace === 'demon' && demonHouseQuery) {
        const clan = catalogRace ? findLyrianClan(catalogRace, demonHouseQuery) : undefined;
        ancestry = clan ? clan.slug : slugifyId(demonHouseQuery);
    }

    // 2. Final Effective Stats (mirrors `finalStats()` in `character-export.js` & `sheet.js`)
    const baseMain = raw.effectiveMainStats ?? raw.mainStats ?? {};
    const baseSub = raw.effectiveSubStats ?? raw.subStats ?? {};
    const mainStats: LyrianMainStats = {
        power: clampNonNegInt(baseMain.power, 4),
        focus: clampNonNegInt(baseMain.focus, 4),
        agility: clampNonNegInt(baseMain.agility, 4),
        toughness: clampNonNegInt(baseMain.toughness, 3),
    };
    const subStats: LyrianSubStats = {
        fitness: clampNonNegInt(baseSub.fitness, 3),
        cunning: clampNonNegInt(baseSub.cunning, 3),
        reason: clampNonNegInt(baseSub.reason, 3),
        awareness: clampNonNegInt(baseSub.awareness, 2),
        presence: clampNonNegInt(baseSub.presence, 1),
    };

    // If the file only carried raw `mainStats`/`subStats` without `effective*`, fold `raceBonuses`.
    if (!raw.effectiveMainStats && raw.raceBonuses?.mainStat && isMainStatKey(raw.raceBonuses.mainStat)) {
        const key = raw.raceBonuses.mainStat.toLowerCase() as MainStatKey;
        mainStats[key] += clampNonNegInt(raw.raceBonuses.mainVal, 1);
    }
    if (!raw.effectiveSubStats && raw.raceBonuses?.subStat && isSubStatKey(raw.raceBonuses.subStat)) {
        const key = raw.raceBonuses.subStat.toLowerCase() as SubStatKey;
        subStats[key] += clampNonNegInt(raw.raceBonuses.subVal, 1);
    }

    // Fold class levelBonuses, keyAbilityStatBonuses, and breakthrough statPicks
    for (const cls of raw.classes ?? []) {
        for (const lb of cls.levelBonuses ?? []) {
            const statKey = lb.statKey?.toLowerCase();
            if (lb.type === 'main' && isMainStatKey(statKey)) mainStats[statKey] += 1;
            else if (lb.type === 'sub' && isSubStatKey(statKey)) subStats[statKey] += 1;
        }
        for (const [k, delta] of Object.entries(cls.keyAbilityStatBonuses ?? {})) {
            const lower = k.toLowerCase();
            const val = typeof delta === 'number' && Number.isFinite(delta) ? Math.trunc(delta) : 0;
            if (isMainStatKey(lower)) mainStats[lower] = Math.max(0, mainStats[lower] + val);
            else if (isSubStatKey(lower)) subStats[lower] = Math.max(0, subStats[lower] + val);
        }
    }
    for (const bt of raw.breakthroughs ?? []) {
        for (const pick of bt.statPicks ?? []) {
            const statKey = pick.key?.toLowerCase();
            if (pick.type === 'main' && isMainStatKey(statKey)) mainStats[statKey] += 1;
            else if (pick.type === 'sub' && isSubStatKey(statKey)) subStats[statKey] += 1;
        }
    }

    // 3. Classes
    const classTracks: ConvertedAscharClassTrack[] = [];
    let totalClassExpSpent = 0;
    for (const cls of raw.classes ?? []) {
        const query = (cls.classId ?? cls.name ?? '').trim();
        if (!query) continue;
        const catalogClass = findLyrianClass(query) ?? (cls.name ? findLyrianClass(cls.name) : undefined);
        const classId = catalogClass ? catalogClass.slug : slugifyId(query);
        if (!catalogClass) {
            unknownClasses.push(cls.name ?? query);
            warnings.push(`Class "${cls.name ?? query}" is not in the pinned v0.13.3 catalog (imported as custom track "${classId}").`);
        }
        const sheetLevels = Math.max(1, Math.min(8, clampNonNegInt(cls.levels, 1)));
        const unlockedStep = sheetLevels - 1; // 0-7 internal ladder
        const tier = cls.tier ?? catalogClass?.tier ?? 1;
        const expSpent = cls.freeGrant
            ? Math.max(0, sheetLevels - clampNonNegInt(cls.freeGrantLevel, 1)) * 100
            : tier * 100 + Math.max(0, sheetLevels - 1) * 100;
        totalClassExpSpent += expSpent;

        const stepChoices: ConvertedAscharClassTrack['stepChoices'] = [];
        for (const lb of cls.levelBonuses ?? []) {
            if (lb.type === 'sub' && lb.statKey) {
                stepChoices.push({
                    step: lb.level ? Math.max(1, lb.level - 1) : 4,
                    kind: 'heart',
                    text: `+1 ${prettifyLyrianToken(lb.statKey)}`,
                    choice: lb.statKey.toLowerCase(),
                });
            } else if (lb.type === 'main' && lb.statKey) {
                stepChoices.push({
                    step: lb.level ? Math.max(1, lb.level - 1) : 6,
                    kind: 'soul',
                    text: `+1 ${prettifyLyrianToken(lb.statKey)}`,
                    choice: lb.statKey.toLowerCase(),
                });
            }
        }

        classTracks.push({
            classId,
            tier,
            unlockedStep,
            isMastered: unlockedStep >= 7,
            expSpent,
            stepChoices,
        });
    }

    // 4. Breakthroughs + Breakthrough-derived Proficiencies / Masteries / Languages
    const breakthroughs: ConvertedAscharBreakthrough[] = [];
    const btElements: string[] = [];
    const btWeapons: string[] = [];
    const btArmor: string[] = [];
    const btLanguages: string[] = [];
    let totalRealBtExp = 0;

    for (const bt of raw.breakthroughs ?? []) {
        const baseId = baseBreakthroughId(bt);
        const baseName = baseBreakthroughName(bt);
        const catalogBt = (baseId ? findLyrianBreakthrough(baseId) : undefined)
            ?? (baseName ? findLyrianBreakthrough(baseName) : undefined);
        const breakthroughId = catalogBt ? catalogBt.slug : slugifyId(baseId || baseName);
        if (!catalogBt) {
            unknownBreakthroughs.push(bt.name ?? baseId ?? 'unknown');
            warnings.push(`Breakthrough "${bt.name ?? baseId}" is not in the pinned v0.13.3 catalog (imported as "${breakthroughId}").`);
        }

        const fromCreationPool = Boolean(
            bt.fromCreationPool ?? bt.creation ?? (bt.paidWithExp === false),
        );
        const rawCost = clampNonNegInt(bt.cost, catalogBt?.cost ?? 0);
        const expSpent = fromCreationPool ? 0 : rawCost;
        totalRealBtExp += expSpent;

        breakthroughs.push({ breakthroughId, expSpent, fromCreationPool });

        const choice = breakthroughChoiceOf(bt);
        if (choice) {
            if (baseId === 'elemental-affinity' || /elemental affinity/i.test(baseName)) {
                btElements.push(choice.toLowerCase());
            } else if (baseId === 'language-training' || /language training/i.test(baseName)) {
                btLanguages.push(choice);
            } else if (baseId === 'weapon-training' || /weapon training/i.test(baseName)) {
                btWeapons.push(choice);
            } else if (baseId === 'armor-training' || /armor training/i.test(baseName)) {
                btArmor.push(choice);
            }
        }
    }

    // 5. Skills & Expertises
    // Web sheet stores expertise BONUS points (+2 per invested skill point);
    // engine stores INVESTED skill points (getExpertiseBonus multiplies by 2).
    const skills: Record<string, number> = {};
    const expertises: LyrianExpertise[] = [];
    for (const [webSkillName, entry] of Object.entries(raw.skills ?? {})) {
        const skillId = SKILL_LOOKUP.get(normalizedLookup(webSkillName));
        if (!skillId) {
            unknownSkills.push(webSkillName);
            warnings.push(`Unrecognized skill "${webSkillName}" skipped on import.`);
            continue;
        }
        const pts = clampNonNegInt(entry?.points, 0);
        if (pts > 0) {
            skills[skillId] = (skills[skillId] ?? 0) + pts;
        }
        for (const expEntry of entry?.expertise ?? []) {
            const topic = (expEntry?.name ?? '').trim();
            const webPts = clampNonNegInt(expEntry?.points, 0);
            if (!topic || webPts <= 0) continue;
            const investedPoints = Math.max(1, Math.ceil(webPts / 2));
            if (webPts % 2 !== 0) {
                warnings.push(
                    `Expertise "${topic}" on ${webSkillName} had odd bonus +${webPts}; rounded to ${investedPoints} invested point(s) (+${investedPoints * 2}).`,
                );
            }
            expertises.push({
                skill: skillId,
                topic,
                points: investedPoints,
            });
        }
    }

    // 6. Inventory + Bags + Material DR / Mods
    const rawInv = raw.inventory ?? raw.equipment ?? [];
    const baggedIdxs = new Set<number>();
    for (const contents of Object.values(raw.bags ?? {})) {
        for (const entry of contents ?? []) {
            if (typeof entry?.sourceIdx === 'number') baggedIdxs.add(entry.sourceIdx);
        }
    }

    const inventory: ConvertedAscharInventoryItem[] = [];
    rawInv.forEach((entry, idx) => {
        const displayName = (entry.customName ?? entry.name ?? '').trim();
        if (!displayName) return;
        const catalogItem: LyrianItem | undefined =
            (entry.itemId ? findLyrianItem(entry.itemId) : undefined)
            ?? (entry.baseName ? findLyrianItem(entry.baseName) : undefined)
            ?? (entry.name ? findLyrianItem(entry.name) : undefined);

        const baseItem: Omit<Item, 'createdAt' | 'updatedAt'> = catalogItem
            ? (() => {
                  const engineItem = toEngineLyrianItem(catalogItem);
                  const { createdAt: _c, updatedAt: _u, ...rest } = engineItem;
                  return {
                      ...rest,
                      name: displayName,
                      // Customised/modded items get a distinct deterministic id so
                      // they never collide with plain catalog items in ItemRepository.
                      id: entry.customName || entry.mods?.length || entry.materialBonus
                          ? `aschar-${slugifyId(displayName)}-${idx}`
                          : rest.id,
                  };
              })()
            : {
                  id: `aschar-${slugifyId(entry.itemId ?? displayName)}-${idx}`,
                  name: displayName,
                  type: 'misc',
                  weight: clampNonNegInt(entry.burden, 1),
                  value: clampNonNegInt(entry.cost, 0),
                  properties: {},
              };

        if (!catalogItem || entry.custom) {
            homebrewItems.push(displayName);
        }

        const extraProps: Record<string, unknown> = {
            ...(baseItem.properties ?? {}),
        };
        if (entry.itemId) extraProps.ascharItemId = entry.itemId;
        if (entry.mods?.length) extraProps.mods = entry.mods;
        if (entry.materialBonus) extraProps.materialBonus = entry.materialBonus;
        if (entry.staffConfig) extraProps.staffConfig = entry.staffConfig;
        if (entry.burden !== undefined) extraProps.burden = clampNonNegInt(entry.burden, baseItem.weight);

        const item: Omit<Item, 'createdAt' | 'updatedAt'> = {
            ...baseItem,
            value: entry.cost !== undefined ? clampNonNegInt(entry.cost, baseItem.value) : baseItem.value,
            weight: entry.burden !== undefined ? clampNonNegInt(entry.burden, baseItem.weight) : baseItem.weight,
            properties: extraProps,
        };

        const storageZone: LyrianStorageZone = baggedIdxs.has(idx) ? 'pack' : 'combat';
        inventory.push({
            item,
            quantity: Math.max(1, clampNonNegInt(entry.qty, 1)),
            equipped: Boolean(entry.equipped) && !baggedIdxs.has(idx),
            slot: entry.equipped && !baggedIdxs.has(idx)
                ? (item.type === 'armor' ? 'armor' : item.type === 'weapon' ? 'mainhand' : undefined)
                : undefined,
            storageZone,
        });
    });

    if (homebrewItems.length > 0) {
        warnings.push(`Imported ${homebrewItems.length} custom/homebrew item(s): ${homebrewItems.join(', ')}.`);
    }

    // 7. Proficiencies, Elemental Masteries, Languages, Homebrew Abilities
    const elementalMasteries = uniqueStrings([
        ...(raceObj.elementalMastery ? [String(raceObj.elementalMastery).toLowerCase()] : []),
        ...btElements,
    ]).map((el) => el.toLowerCase());

    const weaponProficiencies = uniqueStrings([
        ...(raw.proficiencies?.weapons ?? []),
        ...btWeapons,
    ]);
    const armorProficiencies = uniqueStrings([
        ...(raw.proficiencies?.armor ?? []),
        ...btArmor,
    ]);
    const toolProficiencies = uniqueStrings(raw.proficiencies?.tools ?? []);
    const languages = uniqueStrings([
        ...(raw.proficiencies?.languages?.length
            ? raw.proficiencies.languages
            : defaultRacialLanguages(primaryRace)),
        ...btLanguages,
    ]);

    const knownSpells: string[] = [];
    for (const hb of raw.homebrewAbilities ?? []) {
        const hbName = (hb.name ?? hb.abilityId ?? '').trim();
        if (hbName) {
            homebrewAbilities.push(hbName);
            knownSpells.push(hbName);
        }
    }
    if (homebrewAbilities.length > 0) {
        warnings.push(`Character carries ${homebrewAbilities.length} homebrew ability(ies) (stored in spellbook): ${homebrewAbilities.join(', ')}.`);
    }

    // 8. EXP / Spirit Core / Clim / Vitals
    const spiritCore = totalClassExpSpent + totalRealBtExp;
    const isPureHuman = primaryRace === 'human' && raceObj.noHumanBonus !== true;
    const hasSlowStarter = breakthroughs.some((b) => b.breakthroughId === 'slow-starter');
    const defaultTotalExp = 1000 + (isPureHuman ? 100 : 0) + (hasSlowStarter ? -200 : 0);
    const totalExp = typeof raw.totalExp === 'number' && Number.isFinite(raw.totalExp)
        ? Math.max(spiritCore, Math.floor(raw.totalExp))
        : Math.max(spiritCore, defaultTotalExp);
    const unspentExp = Math.max(0, totalExp - spiritCore);
    const clim = typeof raw.clim === 'number'
        ? clampNonNegInt(raw.clim, 0)
        : clampNonNegInt(raw.resources?.clim, 0);
    const interludePoints = clampNonNegInt(raw.resources?.interludePoints, 0);
    const burdenLimit = clampNonNegInt(raw.maxBurden, 10) || 10;

    // 9. Overrides & Portrait Audit
    for (const [k, v] of Object.entries(raw.overrides ?? {})) {
        if (v !== undefined && v !== null && v !== false) overrideKeys.push(`override:${k}`);
    }
    for (const [k, arr] of Object.entries(raw.derivedOverrides ?? {})) {
        if (Array.isArray(arr) && arr.length > 0) overrideKeys.push(`derived:${k}`);
    }
    if (raw.burdenOverride) overrideKeys.push('burdenOverride');
    if (overrideKeys.length > 0) {
        warnings.push(`Web sheet had manual Override adjustments (${overrideKeys.join(', ')}) — review against canonical engine formulas.`);
    }

    let tokenImageUrl: string | undefined;
    let extractedPortraitDataUrl: string | undefined;
    if (typeof raw.portraitUrl === 'string' && /^https?:\/\//i.test(raw.portraitUrl.trim())) {
        tokenImageUrl = raw.portraitUrl.trim();
    } else if (typeof raw.portraitData === 'string' && raw.portraitData.startsWith('data:image/')) {
        extractedPortraitDataUrl = raw.portraitData;
        warnings.push('Embedded base64 portrait extracted to audit.extractedPortraitDataUrl (upload/cache via set_token for Discord thumbnails).');
    } else if (typeof raceObj.imageUrl === 'string' && /^https?:\/\//i.test(raceObj.imageUrl.trim())) {
        tokenImageUrl = raceObj.imageUrl.trim();
    }

    const firstClassName = classTracks[0]
        ? (findLyrianClass(classTracks[0].classId)?.name ?? prettifyLyrianToken(classTracks[0].classId))
        : 'Adventurer';

    return {
        characterInput: {
            name,
            race: raceDisplayName,
            primaryRace,
            ancestry,
            characterClass: firstClassName,
            mainStats,
            subStats,
            hp: typeof raw.currentHp === 'number' && Number.isFinite(raw.currentHp) ? Math.trunc(raw.currentHp) : undefined,
            mana: typeof raw.currentMana === 'number' && Number.isFinite(raw.currentMana) ? clampNonNegInt(raw.currentMana) : undefined,
            tempHp: clampNonNegInt(raw.shieldHp, 0),
            spiritCore,
            exp: unspentExp,
            clim,
            interludePoints,
            burdenLimit,
            skills,
            expertises,
            elementalMasteries,
            weaponProficiencies,
            armorProficiencies,
            toolProficiencies,
            languages,
            knownSpells,
            background: raw.background?.trim() || undefined,
            alignment: raw.alignment?.trim() || undefined,
            tokenImageUrl,
        },
        classTracks,
        breakthroughs,
        inventory,
        audit: {
            sourceApp,
            sourceVaultId: raw.vaultId,
            warnings,
            hasOverrides: overrideKeys.length > 0,
            overrideKeys,
            homebrewItems,
            homebrewAbilities,
            unknownClasses,
            unknownBreakthroughs,
            unknownSkills,
            extractedPortraitDataUrl,
        },
    };
}

// ============================================================================
// EXPORT: ENGINE STATE -> `.aschar.json` ENVELOPE
// ============================================================================

export interface ExportAscharInput {
    character: Character;
    derivedStats?: Record<string, unknown>;
    classProgress: Array<{
        classId: string;
        tier: number;
        unlockedStep: number;
        isMastered?: boolean;
        expSpent?: number;
        stepChoices?: unknown[];
    }>;
    breakthroughs: Array<{
        breakthroughId: string;
        rank: number;
        expSpent: number;
        fromCreationPool: boolean;
    }>;
    inventory: Array<{
        item: Pick<Item, 'id' | 'name' | 'value' | 'weight' | 'properties'>;
        quantity: number;
        equipped: boolean;
        slot?: string;
        storageZone?: LyrianStorageZone;
    }>;
    exportedAt?: string;
}

/**
 * Build an official `clio.angelssword.com/characterbuilder/vault.html`
 * compatible `.aschar.json` envelope from a persisted MCP character.
 */
export function buildAscharEnvelope(input: ExportAscharInput): AscharEnvelope {
    const { character, derivedStats, classProgress, breakthroughs, inventory } = input;
    const primaryRaceSlug = character.primaryRace ?? slugifyId(character.race ?? 'human');
    const catalogRace = findLyrianPrimaryRace(primaryRaceSlug);
    const catalogAncestry = character.ancestry ? findLyrianAncestry(character.ancestry) : undefined;
    const demonClan = catalogRace && character.ancestry && !catalogAncestry
        ? findLyrianClan(catalogRace, character.ancestry)
        : undefined;

    const mainStats: LyrianMainStats = { ...(character.mainStats ?? { power: 4, focus: 4, agility: 4, toughness: 3 }) };
    const subStats: LyrianSubStats = { ...(character.subStats ?? { fitness: 3, cunning: 3, reason: 3, awareness: 2, presence: 1 }) };

    // Skills + Expertises -> Web Title Case format (`expertise[].points` = bonus = 2 * invested)
    const webSkills: Record<string, AscharSkillEntry> = {};
    for (const [skillId, pts] of Object.entries(character.skills ?? {})) {
        if (!pts || pts <= 0) continue;
        const label = ENGINE_TO_WEB_SKILL_NAME[skillId] ?? prettifyLyrianToken(skillId);
        webSkills[label] = { points: pts, expertise: [] };
    }
    for (const exp of character.expertises ?? []) {
        const label = ENGINE_TO_WEB_SKILL_NAME[exp.skill] ?? prettifyLyrianToken(exp.skill);
        if (!webSkills[label]) webSkills[label] = { points: 0, expertise: [] };
        webSkills[label].expertise = webSkills[label].expertise ?? [];
        webSkills[label].expertise.push({
            name: exp.topic,
            points: exp.points * 2,
        });
    }

    // Classes -> 1-based `levels` (1..8).
    // `sheet.js` (`finalStats`) adds every `levelBonuses` entry on top of
    // `effectiveMainStats`/`effectiveSubStats`, whereas the MCP engine already
    // persists post-bonus stats on `character.mainStats`/`subStats`. Back out
    // the emitted `levelBonuses` from the exported base so both `sheet.html`
    // and `.aschar.json` round-trips land on the exact engine stat totals.
    const preClassMain: LyrianMainStats = { ...mainStats };
    const preClassSub: LyrianSubStats = { ...subStats };
    const webClasses: AscharClassEntry[] = classProgress.map((track) => {
        const catalogClass = findLyrianClass(track.classId);
        const levelBonuses: AscharClassLevelBonus[] = [];
        for (const rawChoice of track.stepChoices ?? []) {
            if (!rawChoice || typeof rawChoice !== 'object') continue;
            const sc = rawChoice as { step?: number; kind?: string; choice?: unknown };
            const stepNum = typeof sc.step === 'number' ? sc.step : 4;
            if (sc.kind === 'heart' && typeof sc.choice === 'string') {
                const statKey = sc.choice.toLowerCase();
                levelBonuses.push({ level: stepNum + 1, type: 'sub', statKey });
                if (isSubStatKey(statKey)) preClassSub[statKey] = Math.max(0, preClassSub[statKey] - 1);
            } else if (sc.kind === 'soul' && typeof sc.choice === 'string') {
                const statKey = sc.choice.toLowerCase();
                levelBonuses.push({ level: stepNum + 1, type: 'main', statKey });
                if (isMainStatKey(statKey)) preClassMain[statKey] = Math.max(0, preClassMain[statKey] - 1);
            }
        }
        return {
            classId: track.classId,
            name: catalogClass?.name ?? prettifyLyrianToken(track.classId),
            tier: track.tier,
            levels: Math.max(1, Math.min(8, track.unlockedStep + 1)),
            levelBonuses,
        };
    });

    // Breakthroughs
    const webBreakthroughs: AscharBreakthroughEntry[] = breakthroughs.map((bt) => {
        const catalogBt = findLyrianBreakthrough(bt.breakthroughId);
        return {
            breakthroughId: bt.breakthroughId,
            name: catalogBt?.name ?? prettifyLyrianToken(bt.breakthroughId),
            cost: bt.fromCreationPool ? (catalogBt?.cost ?? 0) : bt.expSpent,
            fromCreationPool: bt.fromCreationPool,
            creation: bt.fromCreationPool,
            paidWithExp: !bt.fromCreationPool,
        };
    });

    // Inventory
    const webInventory: AscharInventoryEntry[] = inventory.map((entry) => {
        const props = (entry.item.properties ?? {}) as Record<string, unknown>;
        const rawItemId = typeof props.ascharItemId === 'string'
            ? props.ascharItemId
            : entry.item.id.replace(/^lyrian-/, '');
        return {
            itemId: rawItemId,
            name: entry.item.name,
            qty: entry.quantity,
            cost: entry.item.value,
            burden: typeof props.burden === 'number' ? props.burden : entry.item.weight,
            equipped: entry.equipped,
            ...(Array.isArray(props.mods) ? { mods: props.mods as string[] } : {}),
            ...(props.materialBonus && typeof props.materialBonus === 'object'
                ? { materialBonus: props.materialBonus as AscharInventoryEntry['materialBonus'] }
                : {}),
            ...(props.staffConfig && typeof props.staffConfig === 'object'
                ? { staffConfig: props.staffConfig as Record<string, unknown> }
                : {}),
        };
    });

    const totalExp = (character.spiritCore ?? 0) + (character.exp ?? 0);
    const safeSlug = slugifyId(character.name);

    return {
        format: ASCHAR_FORMAT,
        version: ASCHAR_VERSION,
        exportedAt: input.exportedAt ?? new Date().toISOString(),
        app: ASCHAR_APP_ID,
        character: {
            vaultId: `mcp_${character.id}`,
            mcpCharacterId: character.id,
            name: character.name,
            gameMode: 'lyrian',
            completedStep: 5,
            background: character.background,
            alignment: character.alignment,
            race: {
                primaryRaceId: primaryRaceSlug,
                primaryRaceName: catalogRace?.name ?? character.race ?? prettifyLyrianToken(primaryRaceSlug),
                ancestryId: catalogAncestry?.slug ?? (demonClan ? null : character.ancestry ?? null),
                ancestryName: catalogAncestry?.name ?? (demonClan ? null : character.ancestry ? prettifyLyrianToken(character.ancestry) : null),
                demonHouseId: demonClan ? demonClan.slug : null,
                demonHouseName: demonClan ? demonClan.name : null,
                elementalMastery: character.elementalMasteries?.[0] ?? null,
            },
            raceBonuses: { mainStat: null, subStat: null, mainVal: 0, subVal: 0 },
            // Pre-class effective stats so `sheet.js` (`finalStats`) folds
            // `levelBonuses` once and lands on the exact engine stat totals.
            mainStats: { ...preClassMain },
            subStats: { ...preClassSub },
            effectiveMainStats: { ...preClassMain },
            effectiveSubStats: { ...preClassSub },
            derivedStats: derivedStats ?? null,
            classes: webClasses,
            breakthroughs: webBreakthroughs,
            skills: webSkills,
            inventory: webInventory,
            proficiencies: {
                weapons: character.weaponProficiencies ?? [],
                armor: character.armorProficiencies ?? [],
                languages: character.languages?.length
                    ? character.languages
                    : defaultRacialLanguages(primaryRaceSlug),
                ...(character.toolProficiencies?.length ? { tools: character.toolProficiencies } : {}),
            },
            resources: {
                breakthroughExp: character.creationBreakthroughExp ?? 0,
                classExp: character.exp ?? 0,
                interludePoints: character.interludePoints ?? 0,
                skillPoints: 0,
                clim: character.clim ?? 0,
            },
            totalExp,
            clim: character.clim ?? 0,
            currentHp: character.hp,
            currentMana: character.mana,
            shieldHp: character.tempHp ?? 0,
            maxBurden: character.burdenLimit ?? 10,
            ...(character.tokenImageUrl ? { portraitUrl: character.tokenImageUrl } : {}),
            // Hint filename consumers can use for Discord file attachments
            exportFilename: `${safeSlug}.aschar.json`,
        },
    };
}
