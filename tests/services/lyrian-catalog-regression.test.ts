/**
 * Catalog regression suite — ALL 188 classes of
 * config/lyrian-v0.13.3-runtime.json through the real requirement engine
 * (audit docs/audit-class-tiers-levels-requirements.md; tasks 1-4 + this
 * suite). Complements the per-class unit tests in
 * lyrian-progression-{requirements,requirement-exceptions,class-levels}
 * (hand-written requirement strings) by driving EVERY catalog class from
 * its committed requirements text — a future lyrian:sync-runtime that
 * changes the text fails here loudly.
 *
 * Pinned:
 *  1. Catalog shape — tier census 28/113/47, uniform 7-step ladders with
 *     resolvable step/key-ability refs, the 26 None-requirement T1 base
 *     classes, step-2/4/6 censuses, key-ability reference census (N2),
 *     name hygiene (N3), punctuation census (N4), Secret-Art census (N1).
 *  2. Full-corpus evaluation — zero crashes; per-class golden census
 *     (clause count + fact kinds + empty verdict); the 26 None classes
 *     pass with zero clauses; the 162 requirement classes reject an empty
 *     character; all 188 pass a derived valid-prerequisite mock.
 *  3. Per-requirement-kind mocks (mastered-class / tier / breakthrough /
 *     race / element / ability / skill / proficiency / mystic-eye /
 *     class-points / counted / bare-ancestry / AND-join / S8 / N3).
 *  4. Audit §2.3 exception classes — all 37 documented classes extract
 *     their post-fix fact kinds from the catalog text.
 *
 * Golden fixture: generated from the real engine at fd43e2e (the audit's
 * promoted probe). Regenerate after a catalog re-sync or an intentional
 * parser change: dump {slug, tier, clauses, kinds, met} per class under
 * the fully-wired empty context below.
 */
import { describe, it, expect } from 'vitest';
import {
    getLyrianCatalog,
    findLyrianClass,
    findLyrianAbility,
    findLyrianKeyAbility,
} from '../../src/content/lyrian-catalog';
import {
    evaluateClassRequirements,
    lyrianClassLadderLength,
    type LyrianRequirementContext,
    type LyrianRequirementsCheck,
} from '../../src/services/lyrian-progression.service';
import { CLASS_STEPS } from '../../src/storage/repos/class-progression.repo';
import {
    LYRIAN_WEAPON_GROUPS,
    type LyrianWeaponGroupProfile,
} from '../../src/engine/lyrian/weapons';
import type { LyrianExpertise } from '../../src/schema/skills';
import type { LyrianClass } from '../../src/content/lyrian-catalog.schema';

const catalog = getLyrianCatalog();
const classes = catalog.classes;

// ── helpers ────────────────────────────────────────────────────────────────

/** The engine's own empty-requirement check (service evaluateClassRequirements). */
const NONE_REQUIREMENTS_RE = /^(none|n\/a|—|-)?\s*\.?$/i;

function isNoneRequirements(klass: LyrianClass): boolean {
    return NONE_REQUIREMENTS_RE.test(klass.requirements.trim());
}

/** Requirement text by class name (trim-insensitive: N3 trailing-space names). */
function requirementsOf(name: string): string {
    const klass = classes.find((c) => c.name === name || c.name.trim() === name.trim());
    if (!klass) throw new Error(`test fixture: unknown class '${name}'`);
    return klass.requirements;
}

function slugOf(name: string): string {
    const klass = findLyrianClass(name);
    if (!klass) throw new Error(`test fixture: unknown class '${name}'`);
    return klass.slug;
}

function abilityIndexId(name: string): string {
    const ability = findLyrianAbility(name) ?? findLyrianKeyAbility(name);
    if (!ability) throw new Error(`test fixture: unknown ability '${name}'`);
    return ability.indexId;
}

/** The service's requirementContext shape for a character with nothing. */
interface CtxSeed {
    primaryRace?: string;
    ancestry?: string;
    elementalMasteries?: string[];
    skills?: Record<string, number>;
    expertises?: LyrianExpertise[];
    learnedAbilityIds?: Set<string>;
    spellCount?: number;
    weaponProficiencies?: string[];
    armorProficiencies?: string[];
    mysticEyeSlots?: number;
    ownedClassSteps?: Record<string, number>;
    /** Mastered class NAMES (canonical catalog spelling). */
    mastered?: string[];
    /** Breakthrough catalog slugs. */
    breakthroughs?: string[];
}

function ctx(seed: CtxSeed = {}): LyrianRequirementContext {
    return {
        primaryRace: seed.primaryRace,
        ancestry: seed.ancestry,
        elementalMasteries: seed.elementalMasteries ?? [],
        skills: seed.skills ?? {},
        expertises: seed.expertises ?? [],
        learnedAbilityIds: seed.learnedAbilityIds ?? new Set<string>(),
        spellCount: seed.spellCount ?? 0,
        weaponProficiencies: seed.weaponProficiencies ?? [],
        armorProficiencies: seed.armorProficiencies ?? [],
        mysticEyeSlots: seed.mysticEyeSlots ?? 0,
        ownedClassSteps: seed.ownedClassSteps ?? {},
        masteredClassSlugs: new Set((seed.mastered ?? []).map(slugOf)),
        ownedBreakthroughSlugs: new Set(seed.breakthroughs ?? []),
    };
}

function kindsOf(check: LyrianRequirementsCheck): string[] {
    return [...new Set(check.clauses.flatMap((clause) => clause.facts.map((fact) => fact.kind)))].sort();
}

/** Mirrors the service's ELEMENTAL_MASTERY_WORDS set. */
const ELEMENTAL_MASTERY_WORDS = [
    'frost', 'fire', 'wind', 'earth', 'water', 'lightning',
    'arcane', 'holy', 'dark', 'astra', 'light',
];

/**
 * The "valid prerequisites" mock: a character that masters/owns/learns
 * EVERYTHING the catalog can hold, with race, ancestry, skill thresholds
 * and expertise topics derived from the requirement text itself. Every
 * engine-verifiable fact a catalog requirement can extract is satisfied.
 */
function mockContextFor(requirements: string): LyrianRequirementContext {
    const text = requirements ?? '';
    const race = catalog.primaryRaces
        .map((record) => record.name)
        .find((name) => new RegExp(`\\b${name}\\b`, 'i').test(text));
    const ancestry = catalog.ancestries
        .map((record) => record.name)
        .sort((left, right) => right.length - left.length)
        .find((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
    const skills: Record<string, number> = {};
    for (const match of text.matchAll(/(\d+)\s+(?:skill\s+)?points?\s+(?:in\s+)?(?:the\s+|an\s+)?([a-z_]+)/gi)) {
        const skill = match[2].toLowerCase();
        skills[skill] = Math.max(skills[skill] ?? 0, Number(match[1]) + 5);
    }
    const expertises: LyrianExpertise[] = [];
    for (const match of text.matchAll(/\b([a-z_]+)\s*\(([^)]+)\)\s*(?:expertise|skill)\b/gi)) {
        expertises.push({ skill: match[1].toLowerCase() as LyrianExpertise['skill'], topic: match[2], points: 99 });
    }
    const weaponProficiencies = (Object.values(LYRIAN_WEAPON_GROUPS) as LyrianWeaponGroupProfile[])
        .flatMap((profile) => [profile.name, ...(profile.passive.examples ?? [])]);
    return {
        primaryRace: race,
        ancestry,
        elementalMasteries: [...ELEMENTAL_MASTERY_WORDS],
        skills,
        expertises,
        learnedAbilityIds: new Set([
            ...catalog.trueAbilities.map((ability) => ability.indexId),
            ...catalog.keyAbilities.map((ability) => ability.indexId),
        ]),
        spellCount: 5,
        weaponProficiencies,
        armorProficiencies: ['Light Armor', 'Medium Armor', 'Heavy Armor', 'Shields', 'Greatshields'],
        mysticEyeSlots: 3,
        ownedClassSteps: Object.fromEntries(catalog.classes.map((klass) => [klass.slug, 7])),
        masteredClassSlugs: new Set(catalog.classes.map((klass) => klass.slug)),
        ownedBreakthroughSlugs: new Set(catalog.breakthroughs.map((record) => record.slug)),
    };
}

// ── golden census fixture (generated from the real engine at fd43e2e) ────────
//
// Per-class {clauses, kinds, met} under the fully-wired empty context, for all
// 188 catalog classes. Regenerate after a catalog re-sync or an intentional
// parser change (the audit §0 probe, promoted).

interface GoldenRow {
    slug: string;
    tier: number;
    clauses: number;
    kinds: string[];
    met: boolean;
}

const GOLDEN_CATALOG: GoldenRow[] = [
    { slug: 'abjurer', tier: 2, clauses: 2, kinds: ['learned_ability', 'spell_count'], met: false },
    { slug: 'acolyte', tier: 1, clauses: 1, kinds: ['breakthrough', 'race'], met: false },
    { slug: 'adventurer', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'aerial-mage', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'aeromancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'aeromaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'aetherie', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'aetherologist', tier: 3, clauses: 2, kinds: ['any_class', 'named_class'], met: false },
    { slug: 'agrarian', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'alchemeister', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'alchemist', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'alkahest', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'amanita', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'angelblooded', tier: 2, clauses: 1, kinds: ['breakthrough'], met: false },
    { slug: 'animal-summoner', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'anti-mage', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'arcanist', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'archer', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'archsage', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'armiger', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'armorsmith', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'artificer', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'assassin', tier: 3, clauses: 2, kinds: ['any_class', 'named_class'], met: false },
    { slug: 'aurora-blade-style', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'bajiquan-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'bard', tier: 2, clauses: 2, kinds: ['expertise_points', 'named_class', 'skill_points'], met: false },
    { slug: 'battle-mage', tier: 2, clauses: 1, kinds: ['proficiency', 'spell_count'], met: false },
    { slug: 'battlemaster', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'berserker', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'biochemist', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'black-oath-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'blacksmith', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'bloodbinder', tier: 2, clauses: 1, kinds: ['mastered_count'], met: false },
    { slug: 'bodyguard', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'botanist', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'brawler', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'cannoneer', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'carpenter', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'cavalier', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'chronofighter', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'chronomancer', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'colossus', tier: 3, clauses: 2, kinds: ['any_class', 'named_class'], met: false },
    { slug: 'cryomancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'culinarian', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'cultivator', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'curse-knight', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'cutthroat', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'daionmyoji', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'dark-priest', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'deadeye', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'death-knight', tier: 3, clauses: 2, kinds: ['any_class', 'named_class'], met: false },
    { slug: 'dragoon', tier: 3, clauses: 2, kinds: ['ancestry', 'expertise_points', 'named_class'], met: false },
    { slug: 'duelist', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'earthcleaving-style', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'electromancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'electromaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'elementalist', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'enforcer', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'eremancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'evil-eye', tier: 2, clauses: 2, kinds: ['any_class', 'mystic_eye_slot'], met: false },
    { slug: 'exalted-blade', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'exalted-shield', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'excavator', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'executor', tier: 2, clauses: 2, kinds: ['any_class', 'class_points'], met: false },
    { slug: 'fae-knight', tier: 2, clauses: 2, kinds: ['any_class', 'race'], met: false },
    { slug: 'fae-knight--willow-style', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'faerie-light-eyes', tier: 2, clauses: 2, kinds: ['breakthrough', 'mystic_eye_slot'], met: false },
    { slug: 'farmer', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'fateweaver', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'fencer', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'fighter', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'five-harmonies-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'flame-sentinel', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
    { slug: 'flash-star-blade-style-', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'flowing-wind-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'forager', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'forgemaster', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'fusilier', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'geomancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'geomaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'grandmaster', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'granite-warden', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
    { slug: 'gravitect', tier: 3, clauses: 2, kinds: ['mastered_count', 'named_class'], met: false },
    { slug: 'graviturge', tier: 3, clauses: 2, kinds: ['mastered_count', 'named_class'], met: false },
    { slug: 'great-berserker', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'great-knight', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'guardian', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'gun-paladin', tier: 2, clauses: 2, kinds: ['named_class', 'race'], met: false },
    { slug: 'gunfu', tier: 3, clauses: 2, kinds: ['named_class'], met: false },
    { slug: 'gunslinger', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'harrier', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'high-priest', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'highlander', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'hoarfrost', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'hussar', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'hydromancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'iai-style', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'idol', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'jewel-idol', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'jonin', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'knight-paramount', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'lancer', tier: 2, clauses: 2, kinds: ['named_class', 'proficiency'], met: false },
    { slug: 'mage', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'mage-knight', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'magitechnician-', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'maid', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'manifestor', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'marksman', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'martial-artist', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'master-armorer', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'medic', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'merchant', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'mime', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'miner', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'mist-veil-elegy', tier: 2, clauses: 2, kinds: ['any_class', 'expertise_points', 'named_class'], met: false },
    { slug: 'mogul', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'monk', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'mycomancer', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
    { slug: 'mystic-eyes-of-destruction', tier: 3, clauses: 3, kinds: ['ancestry', 'any_class', 'mystic_eye_slot', 'named_class'], met: false },
    { slug: 'mystic-eyes-of-domination', tier: 3, clauses: 3, kinds: ['any_class', 'mystic_eye_slot', 'named_class', 'race'], met: false },
    { slug: 'mystic-eyes-of-petrification', tier: 3, clauses: 3, kinds: ['ancestry', 'any_class', 'mystic_eye_slot', 'named_class'], met: false },
    { slug: 'naturalist', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'necromancer', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'necromaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'ninja', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'nomad', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'onmyoji-', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'oracle', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'peltast', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'phantom-thief', tier: 3, clauses: 2, kinds: ['named_class'], met: false },
    { slug: 'phosphomancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'pierrot', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'priest', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'protector', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'pyromancer', tier: 2, clauses: 1, kinds: ['any_class', 'elemental_mastery'], met: false },
    { slug: 'pyromaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'ranger', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'reaver', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'rogue', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'saboteur', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'sage', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'sanctioner', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'scout', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'searing-lotus-style', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'seven-sorrows-sword-style', tier: 2, clauses: 2, kinds: ['any_class', 'proficiency'], met: false },
    { slug: 'shadow-thief', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
    { slug: 'shadowbringer', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'shield-paladin', tier: 2, clauses: 1, kinds: ['proficiency', 'race'], met: false },
    { slug: 'shield-saint', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'shieldwarden', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'shinigami-eyes', tier: 2, clauses: 3, kinds: ['any_class', 'breakthrough', 'mystic_eye_slot'], met: false },
    { slug: 'sky-knight', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'sky-talon-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'sniper', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'sorcerer', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'spearmaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'spell-blademaster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'spellblade', tier: 2, clauses: 2, kinds: ['any_element', 'proficiency', 'spell_count'], met: false },
    { slug: 'starcaller', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'still-stone-style', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'still-stone-testament', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'strategist', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'summoner', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'swashbuckler', tier: 2, clauses: 2, kinds: ['named_class', 'proficiency'], met: false },
    { slug: 'sword-paladin', tier: 2, clauses: 1, kinds: ['race'], met: false },
    { slug: 'sword-saint', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'tactician', tier: 2, clauses: 1, kinds: ['any_class', 'skill_points'], met: false },
    { slug: 'tavern-brawler', tier: 2, clauses: 1, kinds: ['any_class'], met: false },
    { slug: 'temporal-trickster', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'thief', tier: 2, clauses: 2, kinds: ['ancestry', 'learned_ability', 'named_class'], met: false },
    { slug: 'timberwright', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'time-thief', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'transcendent-lightning-style', tier: 3, clauses: 2, kinds: ['any_class', 'named_class'], met: false },
    { slug: 'transmuter', tier: 1, clauses: 0, kinds: [], met: true },
    { slug: 'trapper', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'trickster', tier: 3, clauses: 1, kinds: ['mastered_count'], met: false },
    { slug: 'true-shinigami-eyes', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'vampire', tier: 1, clauses: 1, kinds: ['breakthrough'], met: false },
    { slug: 'vampire-lord', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'veilguard', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'venomancer', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'venomblade', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'warding-mage', tier: 2, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'wave-palm-style', tier: 2, clauses: 2, kinds: ['mystic_eye_slot', 'named_class'], met: false },
    { slug: 'wildheart', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'windbringer', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
    { slug: 'zen-warrior', tier: 3, clauses: 1, kinds: ['named_class'], met: false },
    { slug: 'zephyr-warder', tier: 2, clauses: 1, kinds: ['elemental_mastery', 'named_class'], met: false },
];

const goldenBySlug = new Map(GOLDEN_CATALOG.map((row) => [row.slug, row]));

// ── 1. catalog shape — all 188 classes (audit §2.1/§2.2 censuses) ──────────

describe('catalog shape — all 188 classes', () => {
    it('holds exactly 188 classes with the audited tier census 28/113/47', () => {
        expect(classes).toHaveLength(188);
        const tiers: Record<number, number> = {};
        for (const klass of classes) {
            expect([1, 2, 3], klass.name).toContain(klass.tier);
            tiers[klass.tier] = (tiers[klass.tier] ?? 0) + 1;
        }
        expect(tiers).toEqual({ 1: 28, 2: 113, 3: 47 });
    });

    it('gives every class a uniform 7-step ladder with resolvable step + key-ability refs and zero unresolvedRefs', () => {
        for (const klass of classes) {
            // Audit §2.1: all 188 v0.13.3 classes are uniform 7-step.
            expect(lyrianClassLadderLength(klass), klass.name).toBe(CLASS_STEPS);
            const progression = klass.progression;
            for (const abilityId of [
                progression.step1AbilityId, progression.step3AbilityId,
                progression.step5AbilityId, progression.step7UltimateAbilityId,
            ]) {
                expect(findLyrianAbility(abilityId ?? ''), `${klass.name} step ability ${abilityId}`).toBeTruthy();
            }
            expect(progression.step2SkillsText, `${klass.name} step2`).toBeTruthy();
            expect(progression.step4HeartText, `${klass.name} step4`).toBeTruthy();
            expect(progression.step6SoulText, `${klass.name} step6`).toBeTruthy();
            // Key abilities: exactly one per class (RB L104/L146), resolvable.
            expect(klass.keyAbilityIds, klass.name).toHaveLength(1);
            expect(findLyrianKeyAbility(klass.keyAbilityIds[0]), `${klass.name} key ability`).toBeTruthy();
            expect(klass.unresolvedRefs, klass.name).toEqual([]);
        }
    });

    it('keeps step 4 sub-stat-only and step 6 main-stat-only (audit §2.1 zero cross-contamination)', () => {
        // RB L152: "The second, fourth and sixth abilities are instead
        // passive increases to your stats or skills." The v0.13.3 corpus
        // never mixes Heart (sub) and Soul (main) stats.
        const SUB_STATS = ['fitness', 'cunning', 'reason', 'awareness', 'presence'];
        const MAIN_STATS = ['power', 'focus', 'agility', 'toughness'];
        const named = (text: string, stats: readonly string[]): string[] =>
            stats.filter((stat) => new RegExp(`\\b${stat}\\b`, 'i').test(text));
        for (const klass of classes) {
            const step4 = klass.progression.step4HeartText ?? '';
            const step6 = klass.progression.step6SoulText ?? '';
            expect(named(step4, SUB_STATS).length, `${klass.name} step4 sub`).toBeGreaterThan(0);
            expect(named(step4, MAIN_STATS), `${klass.name} step4 main`).toEqual([]);
            expect(named(step6, MAIN_STATS).length, `${klass.name} step6 main`).toBeGreaterThan(0);
            expect(named(step6, SUB_STATS), `${klass.name} step6 sub`).toEqual([]);
        }
    });

    it('pins the 26 None-requirement tier-1 base classes (audit §2.2)', () => {
        const nones = classes.filter(isNoneRequirements);
        expect(nones).toHaveLength(26);
        expect(nones.every((klass) => klass.tier === 1)).toBe(true);
        expect(nones.map((klass) => klass.name.trim()).sort()).toEqual([
            'Adventurer', 'Alchemist', 'Armorsmith', 'Artificer', 'Blacksmith',
            'Carpenter', 'Cavalier', 'Culinarian', 'Cultivator', 'Farmer',
            'Fighter', 'Forager', 'Idol', 'Mage', 'Maid', 'Manifestor',
            'Martial Artist', 'Medic', 'Merchant', 'Mime', 'Miner', 'Pierrot',
            'Ranger', 'Rogue', 'Sorcerer', 'Transmuter',
        ]);
    });

    it('pins the step-2 grant census — exactly the 4 documented non-standard classes (audit S6)', () => {
        const step2Points = /\+?(\d+)\s+skill\s+points?\b/i;
        const misses = classes
            .filter((klass) => !step2Points.test(klass.progression.step2SkillsText ?? ''))
            .map((klass) => klass.slug)
            .sort();
        // Crafting-point grants (Alkahest/Transmuter), direct skill-rank
        // grants (Grandmaster), "skill in Stealth" phrasing (Saboteur).
        expect(misses).toEqual(['alkahest', 'grandmaster', 'saboteur', 'transmuter']);
    });

    it('pins the key-ability reference census (audit N2)', () => {
        const refs = classes.flatMap((klass) => klass.keyAbilityIds);
        expect(refs).toHaveLength(188);
        expect(new Set(refs).size).toBe(181);
        const nameOf = new Map(catalog.keyAbilities.map((ability) => [ability.indexId, ability.name]));
        const referenced = new Set(refs);
        const unreferenced = catalog.keyAbilities
            .filter((ability) => !referenced.has(ability.indexId))
            .map((ability) => ability.name);
        expect(unreferenced).toEqual(['Zhen Jiao']);
        const counts = new Map<string, number>();
        for (const id of refs) counts.set(id, (counts.get(id) ?? 0) + 1);
        const shared = [...counts.entries()]
            .filter(([, count]) => count > 1)
            .map(([id, count]) => `${nameOf.get(id)}×${count}`)
            .sort();
        expect(shared).toEqual([
            'Controlled Blaze×2', 'Divine Weapon×3', 'Status Assessment II×2',
            'Tremorsense×2', 'Wind Master×3',
        ]);
    });

    it('pins the class-name hygiene census (audit N3)', () => {
        const trailing = classes.filter((klass) => klass.name !== klass.name.trim()).map((klass) => klass.name).sort();
        expect(trailing).toEqual(['Flash Star Blade Style ', 'Magitechnician ', 'Onmyoji ']);
        const colon = classes.filter((klass) => klass.name.includes(':')).map((klass) => klass.name);
        expect(colon).toEqual(['Fae Knight: Willow Style']);
        // normalizedLookup trims — the trailing-space names still resolve,
        // and the colon name resolves through the intra-name ":" separator.
        for (const name of [...trailing, 'Fae Knight: Willow Style']) {
            expect(findLyrianClass(name), name).toBeTruthy();
        }
    });

    it('pins the requirement-punctuation census (audit N4)', () => {
        const periodless = classes
            .filter((klass) => !isNoneRequirements(klass)
                && !klass.requirements.trimEnd().endsWith('.'))
            .map((klass) => klass.name.trim())
            .sort();
        // The fact regexes never require trailing periods — all parse.
        expect(periodless).toEqual([
            'Agrarian', 'Alkahest', 'Botanist', 'Excavator', 'Jonin',
            'Mycomancer', 'Scout', 'Shadowbringer', 'Strategist', 'Trapper',
        ]);
        const mycomancer = evaluateClassRequirements(requirementsOf('Mycomancer'), ctx());
        expect(kindsOf(mycomancer)).toContain('elemental_mastery');
    });

    it('carries the Secret-Art census — the flag is populated and consumed (audit N1 correction)', () => {
        // Audit N1 claimed isSecretArt was "false for all 973 abilities" —
        // the committed catalog says otherwise: 81 true flags, and the
        // engine ORs the flag with the Secret Art keyword (ability-resolver
        // isArt / ability-validator). 76/188 step-7 class capstones are
        // named "Secret Art: …" (pinned in lyrian-progression-class-levels).
        const flagTrue = catalog.trueAbilities.filter((ability) => ability.flags.isSecretArt);
        expect(flagTrue).toHaveLength(81);
        const namePrefixed = catalog.trueAbilities.filter((ability) => ability.name.startsWith('Secret Art'));
        expect(namePrefixed).toHaveLength(78);
    });
});

// ── 2. full-corpus requirement evaluation (all 188) ────────────────────────

describe('full-corpus requirement evaluation — all 188 classes', () => {
    it('evaluates every requirement string with zero crashes and matches the golden census row-for-row', () => {
        for (const klass of classes) {
            const check = evaluateClassRequirements(klass.requirements, ctx());
            const row = goldenBySlug.get(klass.slug);
            expect(row, `no golden row for '${klass.slug}'`).toBeTruthy();
            expect(check.clauses.length, klass.name).toBe(row.clauses);
            expect(kindsOf(check), klass.name).toEqual(row.kinds);
            expect(check.met, klass.name).toBe(row.met);
            // Fully-wired context: no clause stays GM-only — the audit §2.3
            // zero-fact / partial-loss list is fully repaired by tasks 2-4.
            expect(check.unverifiable, klass.name).toEqual([]);
        }
    });

    it('passes the 26 None-requirement classes with zero clauses', () => {
        for (const klass of classes.filter(isNoneRequirements)) {
            const check = evaluateClassRequirements(klass.requirements, ctx());
            expect(check.met, klass.name).toBe(true);
            expect(check.clauses, klass.name).toHaveLength(0);
            expect(check.unverifiable, klass.name).toHaveLength(0);
        }
    });

    it('rejects an empty character for all 162 requirement classes', () => {
        const withRequirements = classes.filter((klass) => !isNoneRequirements(klass));
        expect(withRequirements).toHaveLength(162);
        for (const klass of withRequirements) {
            const check = evaluateClassRequirements(klass.requirements, ctx());
            expect(
                check.met,
                `${klass.name}: an empty character must not satisfy ${JSON.stringify(klass.requirements)}`,
            ).toBe(false);
        }
    });

    it('passes every class when mocked with valid prerequisites derived from the requirement text', () => {
        for (const klass of classes) {
            const empty = evaluateClassRequirements(klass.requirements, ctx());
            const mocked = evaluateClassRequirements(klass.requirements, mockContextFor(klass.requirements));
            expect(mocked.met, klass.name).toBe(true);
            // Fact structure is context-independent: the mock satisfies the
            // SAME facts the empty character fails (extraction vs verdict).
            expect(kindsOf(mocked), klass.name).toEqual(kindsOf(empty));
            expect(mocked.clauses.length, klass.name).toBe(empty.clauses.length);
        }
    });

    it('keeps the audited fact-kind census (classes per kind)', () => {
        const counts: Record<string, number> = {};
        for (const klass of classes) {
            for (const kind of kindsOf(evaluateClassRequirements(klass.requirements, ctx()))) {
                counts[kind] = (counts[kind] ?? 0) + 1;
            }
        }
        // The audit §2.2 census counted requirement TAGS (a class can carry
        // several; e.g. 154 named + 40 any-tier tags); this is the engine's
        // extracted-fact census — the two count different things by design.
        expect(counts).toEqual({
            any_class: 45,
            any_element: 1,
            ancestry: 4,
            breakthrough: 5,
            class_points: 1,
            elemental_mastery: 14,
            expertise_points: 3,
            learned_ability: 2,
            mastered_count: 4,
            mystic_eye_slot: 7,
            named_class: 115,
            proficiency: 12,
            race: 6,
            skill_points: 2,
            spell_count: 3,
        });
    });

    it('keeps the audited clause-count census {0:26, 1:128, 2:30, 3:4}', () => {
        const counts: Record<number, number> = {};
        for (const row of GOLDEN_CATALOG) {
            counts[row.clauses] = (counts[row.clauses] ?? 0) + 1;
        }
        expect(counts).toEqual({ 0: 26, 1: 128, 2: 30, 3: 4 });
    });
});

// ── 3. per-requirement-kind mocks (audit §2.2 categories) ──────────────────
// Every case reads the class's requirement text from the committed catalog
// (not a hand-copied string): empty context rejects, valid prerequisites
// pass. The hand-written-string twins live in
// lyrian-progression-{requirements,requirement-exceptions}.test.ts.

describe('requirement kinds — empty rejects, valid prerequisites pass', () => {
    it('named-class mastery incl. or-lists: Aerial Mage, Gun Paladin', () => {
        const aerialMage = requirementsOf('Aerial Mage');
        expect(evaluateClassRequirements(aerialMage, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(aerialMage, ctx({ mastered: ['Aeromancer'] })).met).toBe(true);
        const gunPaladin = requirementsOf('Gun Paladin');
        expect(evaluateClassRequirements(gunPaladin, ctx({ primaryRace: 'human' })).met).toBe(false);
        expect(evaluateClassRequirements(gunPaladin, ctx({ primaryRace: 'human', mastered: ['Ranger'] })).met).toBe(true);
    });

    it('tier gates AND named gates: Colossus "Any tier 2 class mastered. Adventurer or Fighter mastered."', () => {
        const colossus = requirementsOf('Colossus');
        expect(evaluateClassRequirements(colossus, ctx({ mastered: ['Aeromancer'] })).met).toBe(false);
        expect(evaluateClassRequirements(colossus, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(colossus, ctx({ mastered: ['Aeromancer', 'Fighter'] })).met).toBe(true);
    });

    it('breakthroughs: Vampire (M2 article), Angelblooded (M2+M4 race suffix), Faerie Light Eyes (M3 curly quotes + S4), Acolyte or-list', () => {
        const vampire = requirementsOf('Vampire');
        expect(evaluateClassRequirements(vampire, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(vampire, ctx({ breakthroughs: ['curse-of-vampirism'] })).met).toBe(true);
        const angelblooded = requirementsOf('Angelblooded');
        expect(kindsOf(evaluateClassRequirements(angelblooded, ctx()))).toContain('breakthrough');
        expect(evaluateClassRequirements(angelblooded, ctx({ breakthroughs: ['angelblooded--human---restricted-'] })).met).toBe(true);
        const faerie = requirementsOf('Faerie Light Eyes');
        expect(evaluateClassRequirements(faerie, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(faerie, ctx({
            breakthroughs: ['mystic-eyes-of-faerie-light--fae-'],
            mysticEyeSlots: 1,
        })).met).toBe(true);
        const acolyte = requirementsOf('Acolyte');
        expect(evaluateClassRequirements(acolyte, ctx({ primaryRace: 'demon' })).met).toBe(false);
        expect(evaluateClassRequirements(acolyte, ctx({ primaryRace: 'human' })).met).toBe(true);
        expect(evaluateClassRequirements(acolyte, ctx({
            primaryRace: 'demon', breakthroughs: ['divine-s-chosen'],
        })).met).toBe(true);
    });

    it('races: Sword Paladin, Fae Knight, Shield Paladin (race + armor proficiency)', () => {
        const swordPaladin = requirementsOf('Sword Paladin');
        expect(evaluateClassRequirements(swordPaladin, ctx({ primaryRace: 'human' })).met).toBe(true);
        expect(evaluateClassRequirements(swordPaladin, ctx({ primaryRace: 'fae' })).met).toBe(false);
        const faeKnight = requirementsOf('Fae Knight');
        expect(evaluateClassRequirements(faeKnight, ctx({ primaryRace: 'fae', mastered: ['Fighter'] })).met).toBe(true);
        expect(evaluateClassRequirements(faeKnight, ctx({ primaryRace: 'human', mastered: ['Fighter'] })).met).toBe(false);
        const shieldPaladin = requirementsOf('Shield Paladin');
        expect(evaluateClassRequirements(shieldPaladin, ctx({
            primaryRace: 'human', armorProficiencies: ['Shields', 'Medium Armor'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(shieldPaladin, ctx({
            primaryRace: 'human', armorProficiencies: ['Shields'],
        })).met).toBe(false);
    });

    it('elemental mastery: Windbringer, Pyromancer, Electromancer (M5 mask fix), Mycomancer (N4 period-less)', () => {
        const windbringer = requirementsOf('Windbringer');
        expect(evaluateClassRequirements(windbringer, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(windbringer, ctx({ elementalMasteries: ['wind'] })).met).toBe(true);
        expect(evaluateClassRequirements(requirementsOf('Pyromancer'), ctx({ elementalMasteries: ['fire'] })).met).toBe(true);
        const electromancer = evaluateClassRequirements(requirementsOf('Electromancer'), ctx({
            elementalMasteries: ['lightning'],
        }));
        expect(electromancer.met).toBe(true);
        // M5: the named-class mask no longer swallows the elemental fact.
        expect(kindsOf(electromancer)).toContain('elemental_mastery');
        const mycomancer = requirementsOf('Mycomancer');
        expect(evaluateClassRequirements(mycomancer, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(mycomancer, ctx({ elementalMasteries: ['earth'] })).met).toBe(true);
    });

    it('learned abilities + spell counts: Abjurer (S2/S3), Thief (M5/S3)', () => {
        const abjurer = requirementsOf('Abjurer');
        const partial = evaluateClassRequirements(abjurer, ctx({
            learnedAbilityIds: new Set([abilityIndexId('Arcane Barrier')]),
        }));
        expect(partial.met).toBe(false); // the spell-count conjunct still blocks
        const full = evaluateClassRequirements(abjurer, ctx({
            learnedAbilityIds: new Set([abilityIndexId('Arcane Barrier')]),
            spellCount: 1,
        }));
        expect(full.met).toBe(true);
        expect(kindsOf(full)).toEqual(['learned_ability', 'spell_count']);
        const thief = requirementsOf('Thief');
        expect(evaluateClassRequirements(thief, ctx({
            ancestry: 'rabbitfolk',
            learnedAbilityIds: new Set([abilityIndexId('Decipher Magic')]),
        })).met).toBe(true);
        expect(evaluateClassRequirements(thief, ctx({ ancestry: 'rabbitfolk' })).met).toBe(false);
    });

    it('skill + expertise points: Tactician, Dragoon (M8), Bard (Alternatively), Mist Veil Elegy (M8)', () => {
        const tactician = requirementsOf('Tactician');
        expect(evaluateClassRequirements(tactician, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(tactician, ctx({
            mastered: ['Fighter'], skills: { history: 5 },
        })).met).toBe(true);
        const dragoon = requirementsOf('Dragoon');
        expect(evaluateClassRequirements(dragoon, ctx({
            mastered: ['Lancer'],
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 10 }],
        })).met).toBe(true);
        // M8: 9 expertise points fail even with 10 raw Athletics points.
        expect(evaluateClassRequirements(dragoon, ctx({
            mastered: ['Lancer'],
            skills: { athletics: 10 },
            expertises: [{ skill: 'athletics', topic: 'Jumping', points: 9 }],
        })).met).toBe(false);
        expect(evaluateClassRequirements(requirementsOf('Bard'), ctx({
            expertises: [{ skill: 'art', topic: 'Singing', points: 5 }],
        })).met).toBe(true);
        expect(evaluateClassRequirements(requirementsOf('Mist Veil Elegy'), ctx({
            mastered: ['Aeromancer'],
            expertises: [{ skill: 'art', topic: 'Flute', points: 10 }],
        })).met).toBe(true);
    });

    it('proficiencies (S1): Iai Style, Chronofighter, Lancer, Swashbuckler, Seven Sorrows', () => {
        const iaiStyle = requirementsOf('Iai Style');
        expect(evaluateClassRequirements(iaiStyle, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Katana'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(iaiStyle, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Longbow'],
        })).met).toBe(false);
        const chronofighter = requirementsOf('Chronofighter');
        expect(evaluateClassRequirements(chronofighter, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Katana'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(chronofighter, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Bow'],
        })).met).toBe(false);
        const lancer = requirementsOf('Lancer');
        expect(evaluateClassRequirements(lancer, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Spear'],
        })).met).toBe(true); // "Spear" is a Polearms example
        expect(evaluateClassRequirements(lancer, ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Bow'],
        })).met).toBe(false);
        expect(evaluateClassRequirements(requirementsOf('Swashbuckler'), ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Shortsword'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(requirementsOf('Seven Sorrows Sword Style'), ctx({
            mastered: ['Fighter'], weaponProficiencies: ['Scythe'],
        })).met).toBe(true);
    });

    it('spell + any-element counts (S2): Spellblade, Battle Mage', () => {
        const spellblade = requirementsOf('Spellblade');
        const full = evaluateClassRequirements(spellblade, ctx({
            spellCount: 1, elementalMasteries: ['fire'], weaponProficiencies: ['Katana'],
        }));
        expect(full.met).toBe(true);
        expect(kindsOf(full)).toEqual(['any_element', 'proficiency', 'spell_count']);
        expect(evaluateClassRequirements(spellblade, ctx({
            spellCount: 1, elementalMasteries: [], weaponProficiencies: ['Katana'],
        })).met).toBe(false);
        const battleMage = requirementsOf('Battle Mage');
        expect(evaluateClassRequirements(battleMage, ctx({
            spellCount: 1, weaponProficiencies: ['Polearms'],
        })).met).toBe(true);
        expect(evaluateClassRequirements(battleMage, ctx({
            spellCount: 0, weaponProficiencies: ['Polearms'],
        })).met).toBe(false);
    });

    it('mystic-eye slots (S4): Evil Eye, Wave Palm Style', () => {
        const evilEye = requirementsOf('Evil Eye');
        expect(evaluateClassRequirements(evilEye, ctx({ mastered: ['Fighter'], mysticEyeSlots: 1 })).met).toBe(true);
        expect(evaluateClassRequirements(evilEye, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        const wavePalm = requirementsOf('Wave Palm Style');
        expect(evaluateClassRequirements(wavePalm, ctx({ mastered: ['Cultivator'], mysticEyeSlots: 1 })).met).toBe(true);
        expect(evaluateClassRequirements(wavePalm, ctx({ mastered: ['Cultivator'] })).met).toBe(false);
    });

    it('class ladder points (S5): Executor "Any points in Acolyte"', () => {
        const executor = requirementsOf('Executor');
        expect(evaluateClassRequirements(executor, ctx({
            mastered: ['Fighter'],
            ownedClassSteps: { [slugOf('Acolyte')]: 1 },
        })).met).toBe(true);
        expect(evaluateClassRequirements(executor, ctx({
            mastered: ['Fighter'],
            ownedClassSteps: { [slugOf('Acolyte')]: 0 },
        })).met).toBe(false);
    });

    it('counted mastery (M1): Bloodbinder, Trickster (of-which), Gravitect, Graviturge', () => {
        const bloodbinder = requirementsOf('Bloodbinder');
        expect(evaluateClassRequirements(bloodbinder, ctx()).met).toBe(false);
        expect(evaluateClassRequirements(bloodbinder, ctx({ mastered: ['Fighter'] })).met).toBe(true);
        const trickster = requirementsOf('Trickster');
        expect(evaluateClassRequirements(trickster, ctx({ mastered: ['Fighter', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(trickster, ctx({ mastered: ['Adventurer', 'Fighter'] })).met).toBe(false);
        const gravitect = requirementsOf('Gravitect');
        expect(evaluateClassRequirements(gravitect, ctx({ mastered: ['Mage', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(gravitect, ctx({ mastered: ['Mage', 'Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(requirementsOf('Graviturge'), ctx({
            mastered: ['Sorcerer', 'Aeromancer'],
        })).met).toBe(true);
    });

    it('bare ancestries (M7): Mystic Eyes of Petrification / Destruction / Domination', () => {
        const petrification = evaluateClassRequirements(requirementsOf('Mystic Eyes of Petrification'), ctx({
            ancestry: 'lamiafolk', mastered: ['Aeromancer'], mysticEyeSlots: 1,
        }));
        expect(petrification.met).toBe(true);
        expect(kindsOf(petrification)).toContain('ancestry');
        const destruction = requirementsOf('Mystic Eyes of Destruction');
        expect(evaluateClassRequirements(destruction, ctx({
            ancestry: 'oni', mastered: ['Aeromancer'], mysticEyeSlots: 1,
        })).met).toBe(true);
        // Without the ancestry alternative the first group is unmet.
        expect(evaluateClassRequirements(destruction, ctx({
            mastered: ['Aeromancer'], mysticEyeSlots: 1,
        })).met).toBe(false);
        expect(evaluateClassRequirements(requirementsOf('Mystic Eyes of Domination'), ctx({
            primaryRace: 'demon', mastered: ['Aeromancer'], mysticEyeSlots: 1,
        })).met).toBe(true);
    });

    it('AND-join semantics (M6): Phantom Thief, Assassin, Death Knight, Transcendent Lightning Style', () => {
        const phantomThief = requirementsOf('Phantom Thief');
        expect(evaluateClassRequirements(phantomThief, ctx({ mastered: ['Thief'] })).met).toBe(false);
        expect(evaluateClassRequirements(phantomThief, ctx({ mastered: ['Thief', 'Mage'] })).met).toBe(true);
        const assassin = requirementsOf('Assassin');
        expect(evaluateClassRequirements(assassin, ctx({ mastered: ['Rogue'] })).met).toBe(false);
        expect(evaluateClassRequirements(assassin, ctx({ mastered: ['Rogue', 'Aeromancer'] })).met).toBe(true);
        const deathKnight = requirementsOf('Death Knight');
        expect(evaluateClassRequirements(deathKnight, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(deathKnight, ctx({ mastered: ['Fighter', 'Aeromancer'] })).met).toBe(true);
        const tls = requirementsOf('Transcendent Lightning Style');
        expect(evaluateClassRequirements(tls, ctx({ mastered: ['Cultivator'] })).met).toBe(false);
        expect(evaluateClassRequirements(tls, ctx({ mastered: ['Cultivator', 'Aeromancer'] })).met).toBe(true);
    });

    it('name-resolution exceptions: Sword Saint "Iaido style" alias (S8), Fae Knight: Willow Style (N3)', () => {
        const swordSaint = requirementsOf('Sword Saint');
        const met = evaluateClassRequirements(swordSaint, ctx({ mastered: ['Iai Style'] }));
        expect(met.met).toBe(true);
        expect(kindsOf(met)).toContain('named_class');
        expect(evaluateClassRequirements(swordSaint, ctx()).met).toBe(false);
        const willowStyle = requirementsOf('Fae Knight: Willow Style');
        expect(evaluateClassRequirements(willowStyle, ctx({ mastered: ['Fae Knight'] })).met).toBe(true);
        expect(evaluateClassRequirements(willowStyle, ctx()).met).toBe(false);
    });
});

// ── 4. audit §2.3 exception classes — explicit coverage ────────────────────

interface AuditExceptionRow {
    klass: string;
    /** Audit finding(s) that named this class. */
    finding: string;
    /** Post-fix fact kinds the engine must extract from the catalog text. */
    kinds: string[];
}

/**
 * Every class the audit documents class-specifically: §2.3's 9 zero-fact
 * classes (pre-fix GM-only, post-fix all extract facts) + the 28
 * partial-loss classes (lost facts restored by tasks 2-4).
 */
const AUDIT_EXCEPTION_CLASSES: AuditExceptionRow[] = [
    // §2.3 zero-fact classes (9).
    { klass: 'Abjurer', finding: 'S2/S3', kinds: ['learned_ability', 'spell_count'] },
    { klass: 'Angelblooded', finding: 'M2/M4', kinds: ['breakthrough'] },
    { klass: 'Battle Mage', finding: 'S1/S2', kinds: ['proficiency', 'spell_count'] },
    { klass: 'Bloodbinder', finding: 'M1', kinds: ['mastered_count'] },
    { klass: 'Faerie Light Eyes', finding: 'M2/M3/M4/S4', kinds: ['breakthrough', 'mystic_eye_slot'] },
    { klass: 'Spellblade', finding: 'S1/S2', kinds: ['any_element', 'proficiency', 'spell_count'] },
    { klass: 'Sword Saint', finding: 'S8', kinds: ['named_class'] },
    { klass: 'Thief', finding: 'M5/S3', kinds: ['ancestry', 'learned_ability', 'named_class'] },
    { klass: 'Vampire', finding: 'M2', kinds: ['breakthrough'] },
    // §2.3 partial-loss classes (28).
    { klass: 'Electromancer', finding: 'M5', kinds: ['any_class', 'elemental_mastery'] },
    { klass: 'Shinigami Eyes', finding: 'M2/M6/S4', kinds: ['any_class', 'breakthrough', 'mystic_eye_slot'] },
    { klass: 'Mystic Eyes of Petrification', finding: 'M7/S4', kinds: ['ancestry', 'any_class', 'mystic_eye_slot', 'named_class'] },
    { klass: 'Mystic Eyes of Destruction', finding: 'M7/S4', kinds: ['ancestry', 'any_class', 'mystic_eye_slot', 'named_class'] },
    { klass: 'Mystic Eyes of Domination', finding: 'M7(race)/S4', kinds: ['any_class', 'mystic_eye_slot', 'named_class', 'race'] },
    { klass: 'Gravitect', finding: 'M1/M6', kinds: ['mastered_count', 'named_class'] },
    { klass: 'Graviturge', finding: 'M1/M6', kinds: ['mastered_count', 'named_class'] },
    { klass: 'Tactician', finding: 'M6', kinds: ['any_class', 'skill_points'] },
    { klass: 'Phantom Thief', finding: 'M6', kinds: ['named_class'] },
    { klass: 'Death Knight', finding: 'M6', kinds: ['any_class', 'named_class'] },
    { klass: 'Transcendent Lightning Style', finding: 'M6', kinds: ['any_class', 'named_class'] },
    { klass: 'Assassin', finding: 'M6', kinds: ['any_class', 'named_class'] },
    { klass: 'Mist Veil Elegy', finding: 'M6/M8', kinds: ['any_class', 'expertise_points', 'named_class'] },
    { klass: 'Dragoon', finding: 'M8', kinds: ['ancestry', 'expertise_points', 'named_class'] },
    { klass: 'Bard', finding: 'M8/Alternatively', kinds: ['expertise_points', 'named_class', 'skill_points'] },
    { klass: 'Lancer', finding: 'S1', kinds: ['named_class', 'proficiency'] },
    { klass: 'Shield Paladin', finding: 'S1', kinds: ['proficiency', 'race'] },
    { klass: 'Chronofighter', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Earthcleaving Style', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Seven Sorrows Sword Style', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Aurora Blade Style', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Flash Star Blade Style', finding: 'S1 (N3 trailing space)', kinds: ['any_class', 'proficiency'] },
    { klass: 'Peltast', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Iai Style', finding: 'S1', kinds: ['any_class', 'proficiency'] },
    { klass: 'Swashbuckler', finding: 'S1', kinds: ['named_class', 'proficiency'] },
    { klass: 'Executor', finding: 'S5', kinds: ['any_class', 'class_points'] },
    { klass: 'Evil Eye', finding: 'S4', kinds: ['any_class', 'mystic_eye_slot'] },
    { klass: 'Wave Palm Style', finding: 'S4', kinds: ['mystic_eye_slot', 'named_class'] },
];

describe('audit §2.3 exception classes — explicit coverage', () => {
    it('covers all 37 documented classes (9 zero-fact + 28 partial-loss)', () => {
        expect(AUDIT_EXCEPTION_CLASSES).toHaveLength(37);
        const slugs = new Set(classes.map((klass) => klass.slug));
        for (const row of AUDIT_EXCEPTION_CLASSES) {
            expect(slugs.has(slugOf(row.klass)), row.klass).toBe(true);
        }
    });

    it('every documented class extracts exactly its post-fix fact kinds from the catalog text and rejects an empty character', () => {
        for (const row of AUDIT_EXCEPTION_CLASSES) {
            const check = evaluateClassRequirements(requirementsOf(row.klass), ctx());
            expect(kindsOf(check), `${row.klass} (${row.finding})`).toEqual(row.kinds);
            expect(check.met, `${row.klass} (${row.finding})`).toBe(false);
            expect(check.unverifiable, row.klass).toEqual([]);
        }
    });
});
