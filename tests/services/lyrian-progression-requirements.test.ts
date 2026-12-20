/**
 * Class requirement PARSER — grammar + boolean evaluation (audit
 * docs/audit-class-tiers-levels-requirements.md §3: M1-M7, S8, N3; the
 * Task 2 + Task 3 scope: extractFacts regex correctness and the AND/OR
 * join semantics).
 *
 * Canon: RB L144 "…a class of which you meet the requirements (if any)" —
 * requirements joined by "and"/comma are conjunctive; RB L104/L134 mastery;
 * RB L184 elemental mastery; RB L140 tiers 1-3. Every requirement string
 * below is verbatim from config/lyrian-v0.13.3-runtime.json (188 classes).
 *
 * Join-semantics rules under test (audit M6):
 *  - sentence boundaries, ";", "+", "plus" join groups CONJUNCTIVELY;
 *  - within a sentence, ","/"and"/"plus" splits (splitVerbAnchored) also
 *    join conjunctively;
 *  - within one clause, facts join by the text between them: " or " =
 *    disjunction, everything else = conjunction; items of one named-class
 *    or-list are always alternatives;
 *  - "Alternatively" sentences RESCUE their group (disjunction);
 *  - zero-fact clauses are surfaced as `unverifiable` (GM review), never
 *    silently passed, and never block (`met` stays true).
 */
import { describe, it, expect } from 'vitest';
import {
    evaluateClassRequirements,
    type LyrianRequirementContext,
    type LyrianRequirementsCheck,
} from '../../src/services/lyrian-progression.service';
import { findLyrianClass } from '../../src/content/lyrian-catalog';

// ── helpers ────────────────────────────────────────────────────────────────

function slugOf(name: string): string {
    const klass = findLyrianClass(name);
    if (!klass) throw new Error(`test fixture: unknown class '${name}'`);
    return klass.slug;
}

interface CtxSeed {
    primaryRace?: string;
    ancestry?: string;
    elementalMasteries?: string[];
    skills?: Record<string, number>;
    /** Mastered class NAMES (canonical catalog spelling). */
    mastered?: string[];
    /** Breakthrough catalog slugs. */
    breakthroughs?: string[];
}

function ctx(seed: CtxSeed = {}): LyrianRequirementContext {
    return {
        primaryRace: seed.primaryRace,
        ancestry: seed.ancestry,
        elementalMasteries: seed.elementalMasteries,
        skills: seed.skills,
        masteredClassSlugs: new Set((seed.mastered ?? []).map(slugOf)),
        ownedBreakthroughSlugs: new Set(seed.breakthroughs ?? []),
    };
}

function kinds(check: LyrianRequirementsCheck): string[] {
    return check.clauses.flatMap((clause) => clause.facts.map((fact) => fact.kind));
}

// ── M1 — counted mastery ───────────────────────────────────────────────────

describe('M1 — counted mastery (countRe)', () => {
    it('singular "At least 1 class mastered." (Bloodbinder) extracts a mastered_count fact', () => {
        const text = 'At least 1 class mastered.';
        const empty = evaluateClassRequirements(text, ctx());
        expect(kinds(empty)).toContain('mastered_count');
        expect(empty.met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] })).met).toBe(true);
    });

    it('tier-inserted counted mastery — Gravitect "Mage mastered and one tier 2 class mastered."', () => {
        const text = 'Mage mastered and one tier 2 class mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Mage'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Mage', 'Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Mage', 'Aeromancer'] })).met).toBe(true);
    });

    it('Graviturge "Mage or Sorcerer mastered and one tier 2 class mastered."', () => {
        const text = 'Mage or Sorcerer mastered and one tier 2 class mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Mage'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Mage', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Sorcerer', 'Aeromancer'] })).met).toBe(true);
    });

    it('Trickster "of which" tier gate', () => {
        const text = 'Two classes mastered, of which 1 must be a tier 2 class.';
        // Two classes, none tier 2 → the of-which conjunct fails.
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Adventurer', 'Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Adventurer', 'Aeromancer'] })).met).toBe(true);
        // One class → the count conjunct fails regardless of tier.
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer'] })).met).toBe(false);
    });

    it('"At least 1 other class mastered." keeps the other-class qualifier', () => {
        const text = 'At least 1 other class mastered.';
        const check = evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] }));
        expect(kinds(check)).toContain('mastered_count');
        expect(check.met).toBe(true);
    });
});

// ── M2/M3/M4 — breakthrough resolution ─────────────────────────────────────

describe('M2/M3/M4 — breakthrough resolution', () => {
    it('M2: the leading article is stripped — Vampire', () => {
        const text = 'Must have the Curse of Vampirism breakthrough.';
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
        expect(kinds(evaluateClassRequirements(text, ctx()))).toContain('breakthrough');
        expect(
            evaluateClassRequirements(text, ctx({ breakthroughs: ['curse-of-vampirism'] })).met,
        ).toBe(true);
    });

    it('M2+M4: race-suffixed catalog names resolve — Angelblooded', () => {
        const text = 'Must have the Angelblooded breakthrough.';
        expect(kinds(evaluateClassRequirements(text, ctx()))).toContain('breakthrough');
        expect(
            evaluateClassRequirements(
                text, ctx({ breakthroughs: ['angelblooded--human---restricted-'] }),
            ).met,
        ).toBe(true);
    });

    it('M3: curly-quoted breakthrough names — Faerie Light Eyes', () => {
        const text = 'Must have the \u201cMystic Eyes of Faerie Light\u201d breakthrough.';
        expect(kinds(evaluateClassRequirements(text, ctx()))).toContain('breakthrough');
        expect(
            evaluateClassRequirements(
                text, ctx({ breakthroughs: ['mystic-eyes-of-faerie-light--fae-'] }),
            ).met,
        ).toBe(true);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });

    it('Acolyte or-list: breakthrough OR race ("or be human")', () => {
        const text = "Divine's Chosen breakthrough or be human.";
        expect(evaluateClassRequirements(text, ctx({ primaryRace: 'human' })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ primaryRace: 'demon' })).met).toBe(false);
        expect(
            evaluateClassRequirements(
                text, ctx({ primaryRace: 'demon', breakthroughs: ['divine-s-chosen'] }),
            ).met,
        ).toBe(true);
    });
});

// ── M5 — the named-class mask must not swallow real facts ──────────────────

describe('M5 — the named-class mask must not swallow real facts', () => {
    it('Electromancer keeps the elemental alternative', () => {
        const text = 'Any class mastered or have Lightning element mastered.';
        const check = evaluateClassRequirements(text, ctx({ elementalMasteries: ['lightning'] }));
        expect(kinds(check)).toContain('elemental_mastery');
        expect(check.met).toBe(true);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });

    it('Thief keeps the ancestry + named-class facts under the verb lead-ins', () => {
        const text = 'Be a rabbitfolk or have Rogue mastered and possess the Decipher Magic ability.';
        const withAncestry = evaluateClassRequirements(text, ctx({ ancestry: 'rabbitfolk' }));
        expect(kinds(withAncestry)).toContain('ancestry');
        expect(kinds(withAncestry)).toContain('named_class');
        // The or-list is met; the possess-ability conjunct stays GM-only
        // (S3) — surfaced, never silently passed, never blocking.
        expect(withAncestry.met).toBe(true);
        expect(withAncestry.unverifiable.join(' ')).toMatch(/Decipher Magic/);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });
});

// ── M6 — conjunction vs disjunction ────────────────────────────────────────

describe('M6 — conjunction vs disjunction', () => {
    it('Phantom Thief "Thief mastered and mage mastered." requires BOTH', () => {
        const text = 'Thief mastered and mage mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Thief'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Thief', 'Mage'] })).met).toBe(true);
    });

    it('Assassin "Rogue or Culinarian mastered, any tier 2 class mastered." — named OR, tier conjunct AND', () => {
        const text = 'Rogue or Culinarian mastered, any tier 2 class mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Rogue'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Rogue', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Culinarian', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });

    it('Death Knight "Armorsmith or Fighter mastered and any tier 2 class mastered."', () => {
        const text = 'Armorsmith or Fighter mastered and any tier 2 class mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter', 'Aeromancer'] })).met).toBe(true);
    });

    it('Transcendent Lightning Style "Cultivator or Martial Artist mastered, any tier 2 mastered."', () => {
        const text = 'Cultivator or Martial Artist mastered, any tier 2 mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Cultivator'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Cultivator', 'Aeromancer'] })).met).toBe(true);
    });

    it('Mist Veil Elegy — named/expertise OR, then "and any class mastered" AND', () => {
        const text = 'Idol or Bard mastered or 10 points in Art (Flute) expertise and any class mastered.';
        // Any class mastered alone does NOT rescue the first conjunct.
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer'] })).met).toBe(false);
        expect(
            evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer'], skills: { art: 10 } })).met,
        ).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Bard', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Idol'] })).met).toBe(true);
    });

    it('Tactician comma-joined facts AND — "Any class mastered, 5 skill points in the history skill."', () => {
        const text = 'Any class mastered, 5 skill points in the history skill.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(
            evaluateClassRequirements(text, ctx({ mastered: ['Fighter'], skills: { history: 5 } })).met,
        ).toBe(true);
    });

    it('Shinigami Eyes "Any class mastered, must have the Touched by Death breakthrough." requires both', () => {
        const text = 'Any class mastered, must have the Touched by Death breakthrough.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] })).met).toBe(false);
        expect(
            evaluateClassRequirements(
                text, ctx({ mastered: ['Fighter'], breakthroughs: ['touched-by-death'] }),
            ).met,
        ).toBe(true);
    });

    it('Aetherologist "plus" stays conjunctive (regression pin)', () => {
        const text = 'Sorcerer or Mage mastered plus any tier 2 mastered.';
        // Sorcerer (T1) satisfies the named gate but NOT the tier-2 gate.
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Sorcerer'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Sorcerer', 'Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer'] })).met).toBe(false);
    });
});

// ── M7 — bare ancestry names ───────────────────────────────────────────────

describe('M7 — bare ancestry names', () => {
    it('Mystic Eyes of Petrification — bare "Lamiafolk" is an ancestry alternative', () => {
        const text = 'Evil Eye mastered or Lamiafolk plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.';
        const check = evaluateClassRequirements(
            text, ctx({ ancestry: 'lamiafolk', mastered: ['Aeromancer'] }),
        );
        expect(kinds(check)).toContain('ancestry');
        // The bare ancestry rescues the first group; the tier-2 group and
        // the mystic-eye sentence (zero facts) are the rest.
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/mystic eye/i);
    });

    it('Mystic Eyes of Destruction (Oni) and Domination (Demon race)', () => {
        const oni = evaluateClassRequirements(
            'Evil Eye mastered or Oni plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.',
            ctx({ ancestry: 'oni', mastered: ['Aeromancer'] }),
        );
        expect(kinds(oni)).toContain('ancestry');
        expect(oni.met).toBe(true);
        const demon = evaluateClassRequirements(
            'Evil Eye mastered or Demon plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.',
            ctx({ primaryRace: 'demon', mastered: ['Aeromancer'] }),
        );
        expect(demon.met).toBe(true);
        // Without the race/ancestry alternative and without Evil Eye, the
        // first group is unmet.
        expect(
            evaluateClassRequirements(
                'Evil Eye mastered or Oni plus any tier 2 mastered.',
                ctx({ mastered: ['Aeromancer'] }),
            ).met,
        ).toBe(false);
    });

    it('Dragoon "or be a Jiangshi" be-a form still parses (regression pin)', () => {
        const text = 'Lancer mastered. 10 Points in the Athletics (Jumping) expertise skill or be a Jiangshi.';
        expect(
            evaluateClassRequirements(text, ctx({ mastered: ['Lancer'], ancestry: 'jiangshi' })).met,
        ).toBe(true);
        expect(
            evaluateClassRequirements(
                text, ctx({ mastered: ['Lancer'], skills: { athletics: 10 } }),
            ).met,
        ).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Lancer'] })).met).toBe(false);
    });
});

// ── S8 / N3 — name resolution ──────────────────────────────────────────────

describe('S8/N3 — class-name resolution', () => {
    it('S8: Sword Saint "Iaido style mastered." resolves to Iai Style', () => {
        const text = 'Iaido style mastered.';
        const met = evaluateClassRequirements(text, ctx({ mastered: ['Iai Style'] }));
        expect(kinds(met)).toContain('named_class');
        expect(met.met).toBe(true);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });

    it('N3: colon-named class "Fae Knight: Willow Style mastered."', () => {
        const text = 'Fae Knight: Willow Style mastered.';
        const met = evaluateClassRequirements(
            text, ctx({ primaryRace: 'human', mastered: ['Fae Knight: Willow Style'] }),
        );
        expect(kinds(met)).toContain('named_class');
        expect(met.met).toBe(true);
        expect(
            evaluateClassRequirements(text, ctx({ primaryRace: 'human' })).met,
        ).toBe(false);
    });
});

// ── exact matching: any-tier / elements ────────────────────────────────────

describe('exact fact matching', () => {
    it('"Any tier 2 class mastered." (Colossus) — tier-exact, sentences AND', () => {
        expect(evaluateClassRequirements('Any tier 2 class mastered.', ctx({ mastered: ['Aeromancer'] })).met).toBe(true);
        expect(evaluateClassRequirements('Any tier 2 class mastered.', ctx({ mastered: ['Fighter'] })).met).toBe(false);
        const text = 'Any tier 2 class mastered. Adventurer or Fighter mastered.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer', 'Fighter'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Aeromancer'] })).met).toBe(false);
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] })).met).toBe(false);
    });

    it('elemental masteries — "Earth Mastery" / "Dark Mastery" / "Wind mastered" (regression pins)', () => {
        expect(
            evaluateClassRequirements('Mage mastered or Earth Mastery', ctx({ elementalMasteries: ['earth'] })).met,
        ).toBe(true);
        expect(evaluateClassRequirements('Mage mastered or Earth Mastery', ctx()).met).toBe(false);
        expect(
            evaluateClassRequirements('Any class mastered or Dark Mastery.', ctx({ elementalMasteries: ['dark'] })).met,
        ).toBe(true);
        expect(
            evaluateClassRequirements('Any class mastered or Wind mastered.', ctx({ elementalMasteries: ['wind'] })).met,
        ).toBe(true);
    });
});

// ── unverifiable surfacing ─────────────────────────────────────────────────

describe('unverifiable surfacing (never silently passed, never blocking)', () => {
    it('zero-fact sentences surface as unverifiable and never block', () => {
        const text = 'Any class mastered. Must have at least 1 mystic eye slot open.';
        const check = evaluateClassRequirements(text, ctx({ mastered: ['Fighter'] }));
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/mystic eye/i);
    });

    it('proficiency conjuncts split out and surface for GM review', () => {
        const chronofighter = evaluateClassRequirements(
            'Any class mastered, proficient in any melee weapon.', ctx({ mastered: ['Fighter'] }),
        );
        expect(chronofighter.met).toBe(true);
        expect(chronofighter.unverifiable.join(' ')).toMatch(/proficient/i);
        const lancer = evaluateClassRequirements(
            'Cavalier, Adventurer or Fighter mastered, Proficient in polearms or lances.',
            ctx({ mastered: ['Adventurer'] }),
        );
        expect(lancer.met).toBe(true);
        expect(lancer.unverifiable.join(' ')).toMatch(/polearms/i);
    });

    it('Abjurer learned-ability + spell-count requirements stay GM-only', () => {
        const check = evaluateClassRequirements(
            'Arcane Barrier learned, must possess at least 1 spell that deals damage.', ctx(),
        );
        expect(check.met).toBe(true);
        expect(check.unverifiable.join(' ')).toMatch(/Arcane Barrier/);
    });

    it('Executor "Any points in Acolyte" stays GM-only beside the any-class gate', () => {
        const check = evaluateClassRequirements(
            'Any mastered class + Any points in Acolyte.', ctx({ mastered: ['Fighter'] }),
        );
        expect(check.met).toBe(true);
        expect(kinds(check)).toContain('any_class');
        expect(check.unverifiable.join(' ')).toMatch(/Acolyte/);
    });
});

// ── regression pins: pre-existing correct behavior ─────────────────────────

describe('regression pins', () => {
    it('None/empty requirements pass with no clauses', () => {
        for (const text of ['None', 'None.', '', 'N/A', '\u2014']) {
            const check = evaluateClassRequirements(text, ctx());
            expect(check.met).toBe(true);
            expect(check.clauses).toHaveLength(0);
            expect(check.unverifiable).toHaveLength(0);
        }
    });

    it('Bard "Alternatively" rescues the group (disjunction)', () => {
        const text = 'Idol mastered. Alternatively, have at least 5 skill points in the Art (Singing) expertise, Art (Idol) expertise or at least 5 points in an Art expertise of an instrument.';
        expect(evaluateClassRequirements(text, ctx({ mastered: ['Idol'] })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx({ skills: { art: 5 } })).met).toBe(true);
        expect(evaluateClassRequirements(text, ctx()).met).toBe(false);
    });

    it('shared-verb or-lists stay one disjunction (Aerial Mage, Sage, Deadeye)', () => {
        expect(
            evaluateClassRequirements('Mage, Artificer or Aeromancer mastered.', ctx({ mastered: ['Artificer'] })).met,
        ).toBe(true);
        expect(evaluateClassRequirements('Mage, Artificer or Aeromancer mastered.', ctx()).met).toBe(false);
        expect(
            evaluateClassRequirements('Mage, Sorcerer or Mage Knight mastered.', ctx({ mastered: ['Mage Knight'] })).met,
        ).toBe(true);
        expect(
            evaluateClassRequirements(
                'Marksman, Gunslinger, Scout, Harrier, Fusilier or Archer mastered.',
                ctx({ mastered: ['Marksman'] }),
            ).met,
        ).toBe(true);
    });

    it('race + named-class sentences AND (Gun Paladin, Fae Knight)', () => {
        expect(evaluateClassRequirements('Human.', ctx({ primaryRace: 'human' })).met).toBe(true);
        expect(evaluateClassRequirements('Human.', ctx({ primaryRace: 'fae' })).met).toBe(false);
        expect(evaluateClassRequirements('Human. Ranger mastered.', ctx({ primaryRace: 'human', mastered: ['Ranger'] })).met).toBe(true);
        expect(evaluateClassRequirements('Human. Ranger mastered.', ctx({ primaryRace: 'human' })).met).toBe(false);
        expect(evaluateClassRequirements('Fae only. Any class mastered.', ctx({ primaryRace: 'fae', mastered: ['Fighter'] })).met).toBe(true);
        expect(evaluateClassRequirements('Fae only. Any class mastered.', ctx({ primaryRace: 'human', mastered: ['Fighter'] })).met).toBe(false);
    });
});

// ── corpus fixture: the audit's zero-fact / partial-loss classes ───────────

const CORPUS_FIXTURES: Array<{ klass: string; text: string; mustContainKinds: string[] }> = [
    { klass: 'Bloodbinder', text: 'At least 1 class mastered.', mustContainKinds: ['mastered_count'] },
    { klass: 'Vampire', text: 'Must have the Curse of Vampirism breakthrough.', mustContainKinds: ['breakthrough'] },
    { klass: 'Angelblooded', text: 'Must have the Angelblooded breakthrough.', mustContainKinds: ['breakthrough'] },
    {
        klass: 'Faerie Light Eyes',
        text: 'Must have the \u201cMystic Eyes of Faerie Light\u201d breakthrough. Must have at least 1 mystic eye slot open.',
        mustContainKinds: ['breakthrough'],
    },
    {
        klass: 'Electromancer',
        text: 'Any class mastered or have Lightning element mastered.',
        mustContainKinds: ['any_class', 'elemental_mastery'],
    },
    {
        klass: 'Thief',
        text: 'Be a rabbitfolk or have Rogue mastered and possess the Decipher Magic ability.',
        mustContainKinds: ['ancestry', 'named_class'],
    },
    { klass: 'Sword Saint', text: 'Iaido style mastered.', mustContainKinds: ['named_class'] },
    {
        klass: 'Gravitect',
        text: 'Mage mastered and one tier 2 class mastered.',
        mustContainKinds: ['named_class', 'mastered_count'],
    },
    {
        klass: 'Graviturge',
        text: 'Mage or Sorcerer mastered and one tier 2 class mastered.',
        mustContainKinds: ['named_class', 'mastered_count'],
    },
    {
        klass: 'Mystic Eyes of Petrification',
        text: 'Evil Eye mastered or Lamiafolk plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.',
        mustContainKinds: ['named_class', 'ancestry', 'any_class'],
    },
    {
        klass: 'Mystic Eyes of Destruction',
        text: 'Evil Eye mastered or Oni plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.',
        mustContainKinds: ['named_class', 'ancestry', 'any_class'],
    },
    {
        klass: 'Mystic Eyes of Domination',
        text: 'Evil Eye mastered or Demon plus any tier 2 mastered.\n\nAt least 1 mystic eye slot open.',
        mustContainKinds: ['named_class', 'race', 'any_class'],
    },
];

describe('corpus fixture — audit zero-fact / partial-loss classes', () => {
    it('every audited class now extracts its engine facts', () => {
        for (const fixture of CORPUS_FIXTURES) {
            const check = evaluateClassRequirements(fixture.text, ctx());
            for (const kind of fixture.mustContainKinds) {
                expect(kinds(check), `${fixture.klass}: missing fact kind ${kind}`).toContain(kind);
            }
        }
    });
});