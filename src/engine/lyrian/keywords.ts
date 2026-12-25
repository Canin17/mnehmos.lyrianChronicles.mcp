/**
 * Lyrian Chronicles v0.13.3 — Unified Keyword Registry.
 *
 * Bridges the 92 official records in `config/lyrian-v0.13.3-runtime.json`
 * (`catalog.keywords`) with the 40 additional keyword tags that appear on
 * `trueAbilities` without a matching catalog record (e.g. `healing`,
 * `encounter-start`, `shield`, `arcane`, `mind-affecting`, `downed`, etc.).
 *
 * Pure module (no DB imports). Used by ability resolution, combat handlers,
 * and LLM-facing formatted output so every keyword tag on an ability carries
 * a canonical rule explanation.
 */

import { getLyrianCatalog, normalizedLookup } from '../../content/lyrian-catalog.js';
import type { LyrianKeyword } from '../../content/lyrian-catalog.schema.js';

export interface LyrianResolvedKeyword {
    slug: string;
    name: string;
    category: string;
    description: string;
    hasParameter: boolean;
    /** True when supplied by this registry because catalog.keywords lacks a record. */
    isSupplement: boolean;
}

/**
 * Canonical definitions for the 40 keyword tags present on `trueAbilities` in
 * v0.13.3 that do not yet have dedicated records in `catalog.keywords`.
 */
export const SUPPLEMENT_KEYWORDS: Readonly<Record<string, Omit<LyrianResolvedKeyword, 'slug' | 'isSupplement'>>> = {
    'encounter-start': {
        name: 'Encounter Start',
        category: 'action_timing',
        description: 'Can be declared before Round 1 during the Encounter Start phase (resolved in initiative order before regular turns).',
        hasParameter: false,
    },
    'encounter-conclusion': {
        name: 'Encounter Conclusion',
        category: 'action_timing',
        description: 'Triggers or can be used at the end of a combat encounter during Encounter Conclusion.',
        hasParameter: false,
    },
    downed: {
        name: 'Downed',
        category: 'action_timing',
        description: 'May be used while in the Downed state (0 HP or lower). Downed characters cannot use actions without the Downed keyword.',
        hasParameter: false,
    },
    errand: {
        name: 'Errand',
        category: 'downtime',
        description: 'Used during Errand downtime activities between scenes or encounters.',
        hasParameter: false,
    },
    interlude: {
        name: 'Interlude',
        category: 'downtime',
        description: 'Used during Interlude downtime by spending Interlude Points (IP).',
        hasParameter: false,
    },
    healing: {
        name: 'Healing',
        category: 'meta',
        description: 'Restores Hit Points (or mitigates damage/wounds). Subject to effects like Sepsium or anti-healing conditions.',
        hasParameter: false,
    },
    shield: {
        name: 'Shield',
        category: 'meta',
        description: 'Creates, strengthens, or interacts with a protective barrier or shield HP pool (Shieldbreaker deals double damage to shields).',
        hasParameter: false,
    },
    aura: {
        name: 'Aura',
        category: 'meta',
        description: 'Emits a continuous area effect centered on a character or location.',
        hasParameter: false,
    },
    counter: {
        name: 'Counter',
        category: 'action_timing',
        description: 'Responds reactively against an incoming attack, spell, or action.',
        hasParameter: false,
    },
    dispel: {
        name: 'Dispel',
        category: 'meta',
        description: 'Removes or suppresses active magical effects, buffs, spells, or ongoing enchantments.',
        hasParameter: false,
    },
    analyze: {
        name: 'Analyze',
        category: 'meta',
        description: 'Inspects a target to reveal stats, abilities, weaknesses, or hidden information.',
        hasParameter: false,
    },
    sensory: {
        name: 'Sensory',
        category: 'meta',
        description: 'Uses heightened or non-visual senses (can locate targets even while Blinded if stated).',
        hasParameter: false,
    },
    'mind-affecting': {
        name: 'Mind-Affecting',
        category: 'meta',
        description: 'Targets a creature\'s mind or willpower. Creatures immune to mind-affecting effects ignore this ability.',
        hasParameter: false,
    },
    fear: {
        name: 'Fear',
        category: 'meta',
        description: 'Induces terror or dread. Creatures immune to fear ignore the frightening effect.',
        hasParameter: false,
    },
    curse: {
        name: 'Curse',
        category: 'meta',
        description: 'Applies a lingering magical affliction or hex (often removable only by specific cleansing/dispel effects).',
        hasParameter: false,
    },
    illusion: {
        name: 'Illusion',
        category: 'meta',
        description: 'Creates deceptive sensory imagery or phantoms to mislead targets.',
        hasParameter: false,
    },
    divination: {
        name: 'Divination',
        category: 'meta',
        description: 'Gathers foresight, prophecy, or remote knowledge beyond normal perception.',
        hasParameter: false,
    },
    poison: {
        name: 'Poison',
        category: 'meta',
        description: 'Delivers toxic effects or poison damage. Poison resistances/immunities apply.',
        hasParameter: false,
    },
    grapple: {
        name: 'Grapple',
        category: 'meta',
        description: 'Interacts with grappling (roots both units; escape power 8; cannot target Boss enemies).',
        hasParameter: false,
    },
    jump: {
        name: 'Jump',
        category: 'meta',
        description: 'Involves leaping or aerial displacement across the battlefield.',
        hasParameter: false,
    },
    hacking: {
        name: 'Hacking',
        category: 'meta',
        description: 'Targets artifice constructs, sensors, or mechanical/magical networks.',
        hasParameter: false,
    },
    'bounded-field': {
        name: 'Bounded Field',
        category: 'meta',
        description: 'Establishes a magical warded boundary or zone with special area rules.',
        hasParameter: false,
    },
    'aerial-mage': {
        name: 'Aerial Mage',
        category: 'archetype',
        description: 'Technique belonging to the Aerial Mage Demon clan / flight-casting style.',
        hasParameter: false,
    },
    bajiquan: {
        name: 'Bajiquan',
        category: 'archetype',
        description: 'Martial style technique tied to explosive close-range strikes.',
        hasParameter: false,
    },
    iaijutsu: {
        name: 'Iaijutsu',
        category: 'archetype',
        description: 'Quick-draw swordsmanship technique.',
        hasParameter: false,
    },
    idol: {
        name: 'Idol',
        category: 'archetype',
        description: 'Performance/stage ability tied to the Idol class archetype.',
        hasParameter: false,
    },
    cannon: {
        name: 'Cannon',
        category: 'archetype',
        description: 'Heavy artillery/cannon attack requiring or enhancing a Cannon weapon.',
        hasParameter: false,
    },
    celestial: {
        name: 'Celestial',
        category: 'element',
        description: 'Celestial-aspected ability tied to heavenly or astronomic power.',
        hasParameter: false,
    },
    gravity: {
        name: 'Gravity',
        category: 'element',
        description: 'Manipulates gravitational force, pull, weight, or crushing pressure.',
        hasParameter: false,
    },
    arcane: {
        name: 'Arcane',
        category: 'element',
        description: 'Raw magical (Arcane) element.',
        hasParameter: false,
    },
    water: {
        name: 'Water',
        category: 'element',
        description: 'Water-element ability.',
        hasParameter: false,
    },
    frost: {
        name: 'Frost',
        category: 'element',
        description: 'Frost/ice-element ability.',
        hasParameter: false,
    },
    lightning: {
        name: 'Lightning',
        category: 'element',
        description: 'Lightning-element ability (bonus damage against Soaked targets).',
        hasParameter: false,
    },
    wind: {
        name: 'Wind',
        category: 'element',
        description: 'Wind-element ability.',
        hasParameter: false,
    },
    earth: {
        name: 'Earth',
        category: 'element',
        description: 'Earth-element ability.',
        hasParameter: false,
    },
    dark: {
        name: 'Dark',
        category: 'element',
        description: 'Dark-element ability.',
        hasParameter: false,
    },
    holy: {
        name: 'Holy',
        category: 'element',
        description: 'Holy-element ability.',
        hasParameter: false,
    },
    light: {
        name: 'Light',
        category: 'element',
        description: 'Light/radiant illumination-aspected ability.',
        hasParameter: false,
    },
    shadow: {
        name: 'Shadow',
        category: 'element',
        description: 'Shadow/darkness manipulation ability.',
        hasParameter: false,
    },
    special: {
        name: 'Special',
        category: 'meta',
        description: 'Special rule interaction — follow the ability text verbatim.',
        hasParameter: false,
    },
};

let cachedMap: Map<string, LyrianResolvedKeyword> | null = null;

function buildMap(): Map<string, LyrianResolvedKeyword> {
    if (cachedMap) return cachedMap;
    const map = new Map<string, LyrianResolvedKeyword>();
    const catalog = getLyrianCatalog();

    for (const kw of catalog.keywords as LyrianKeyword[]) {
        const entry: LyrianResolvedKeyword = {
            slug: kw.slug,
            name: kw.name,
            category: kw.category,
            description: kw.description,
            hasParameter: kw.hasParameter,
            isSupplement: false,
        };
        map.set(normalizedLookup(kw.slug), entry);
        map.set(normalizedLookup(kw.name), entry);
    }

    for (const [slug, def] of Object.entries(SUPPLEMENT_KEYWORDS)) {
        const normSlug = normalizedLookup(slug);
        if (!map.has(normSlug)) {
            const entry: LyrianResolvedKeyword = {
                slug,
                name: def.name,
                category: def.category,
                description: def.description,
                hasParameter: def.hasParameter,
                isSupplement: true,
            };
            map.set(normSlug, entry);
            map.set(normalizedLookup(def.name), entry);
        }
    }

    cachedMap = map;
    return map;
}

/** Resolve any Lyrian keyword by slug or display name across catalog + supplement tags. */
export function resolveLyrianKeyword(query: string): LyrianResolvedKeyword | undefined {
    if (!query?.trim()) return undefined;
    const key = normalizedLookup(query);
    return buildMap().get(key);
}

/** Return unique resolved keyword entries for an ability's keyword list. */
export function describeAbilityKeywords(keywords: readonly string[] | undefined): LyrianResolvedKeyword[] {
    if (!keywords || keywords.length === 0) return [];
    const seen = new Set<string>();
    const out: LyrianResolvedKeyword[] = [];
    for (const raw of keywords) {
        const resolved = resolveLyrianKeyword(raw);
        if (resolved) {
            if (!seen.has(resolved.slug)) {
                seen.add(resolved.slug);
                out.push(resolved);
            }
        } else {
            const slug = raw.trim().toLowerCase().replace(/\s+/g, '-');
            if (slug && !seen.has(slug)) {
                seen.add(slug);
                out.push({
                    slug,
                    name: raw.trim(),
                    category: 'unknown',
                    description: 'Keyword tag without a canon definition — adjudicate per ability text.',
                    hasParameter: false,
                    isSupplement: true,
                });
            }
        }
    }
    return out;
}

/** List all unique keywords across the official catalog and orphan ability supplements. */
export function getAllLyrianKeywords(): LyrianResolvedKeyword[] {
    const seen = new Set<string>();
    const out: LyrianResolvedKeyword[] = [];
    for (const entry of buildMap().values()) {
        if (!seen.has(entry.slug)) {
            seen.add(entry.slug);
            out.push(entry);
        }
    }
    return out;
}

/** List all orphan keyword tags that appear on `trueAbilities` without a catalog record. */
export function getOrphanAbilityKeywords(): string[] {
    const catalog = getLyrianCatalog();
    const official = new Set(catalog.keywords.map((k) => normalizedLookup(k.slug)));
    const orphans = new Set<string>();
    for (const ab of catalog.trueAbilities) {
        for (const k of ab.keywords ?? []) {
            if (!official.has(normalizedLookup(k))) orphans.add(k);
        }
    }
    return [...orphans].sort();
}
