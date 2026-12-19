/**
 * Lyrian Chronicles v0.13.3 skill taxonomy — schema tests.
 *
 * Canon: rulebook-0.13.3.md — "Skills" (Main Skills List, Artisan Skills,
 * Gathering Cap and Expertise) and character creation step 5 "Choose Skills".
 */
import {
  LYRIAN_SUB_STATS,
  LyrianSubStatSchema,
  LYRIAN_MAIN_SKILLS,
  LYRIAN_MAIN_SKILL_SUBSTAT,
  LyrianMainSkillSchema,
  LYRIAN_ARTISAN_SKILLS,
  ARTISAN_EXPERTISE_DOMAINS,
  LyrianArtisanSkillSchema,
  LYRIAN_GATHERING_SKILLS,
  LyrianGatheringSkillSchema,
  LyrianSkillIdSchema,
  LyrianSkillCategorySchema,
  LyrianSkillsRecordSchema,
  LyrianExpertiseSchema,
  getSkillCategory,
  getAffiliatedSubStat,
  getExpertiseBonus,
  validateArtisanExpertise,
} from '../../src/schema/skills';
import { LYRIAN_WEAPON_GROUP_IDS } from '../../src/engine/lyrian/weapons';

// Canonical expectation: rulebook-0.13.3.md "Main Skills List" sub-stat headers.
const EXPECTED_SUBSTAT_MAP: Record<string, string> = {
  athletics: 'fitness', riding: 'fitness',
  deception: 'cunning', roguecraft: 'cunning', stealth: 'cunning',
  artifice: 'reason', appraise: 'reason', common_knowledge: 'reason',
  flight: 'reason', history: 'reason', linguistics: 'reason',
  magic: 'reason', medicine: 'reason', religion: 'reason',
  animal_husbandry: 'awareness', insight: 'awareness',
  perception: 'awareness', survival: 'awareness',
  art: 'presence', intimidation: 'presence', negotiation: 'presence',
};

describe('Lyrian main skills (21)', () => {
  it('has exactly 21 unique main skills', () => {
    expect(LYRIAN_MAIN_SKILLS).toHaveLength(21);
    expect(new Set(LYRIAN_MAIN_SKILLS).size).toBe(21);
  });

  it('maps every main skill to its parent sub stat', () => {
    expect({ ...LYRIAN_MAIN_SKILL_SUBSTAT }).toEqual(EXPECTED_SUBSTAT_MAP);
  });

  it('groups sub stats with the rulebook counts (2/3/9/4/3 = 21)', () => {
    const counts: Record<string, number> = {};
    for (const sub of Object.values(LYRIAN_MAIN_SKILL_SUBSTAT)) {
      counts[sub] = (counts[sub] ?? 0) + 1;
    }
    expect(counts).toEqual({ fitness: 2, cunning: 3, reason: 9, awareness: 4, presence: 3 });
  });

  it('LyrianMainSkillSchema accepts all 21 and rejects 5e-legacy names', () => {
    for (const skill of LYRIAN_MAIN_SKILLS) {
      expect(LyrianMainSkillSchema.safeParse(skill).success).toBe(true);
    }
    // Lyrian has no Persuasion/Diplomacy/Investigation/Nature/Acrobatics/Arcana.
    for (const legacy of ['persuasion', 'diplomacy', 'investigation', 'nature', 'acrobatics', 'arcana']) {
      expect(LyrianMainSkillSchema.safeParse(legacy).success).toBe(false);
    }
  });

  it('LyrianSubStatSchema covers the 5 sub stats', () => {
    expect(LYRIAN_SUB_STATS).toEqual(['fitness', 'cunning', 'reason', 'awareness', 'presence']);
    for (const sub of LYRIAN_SUB_STATS) {
      expect(LyrianSubStatSchema.safeParse(sub).success).toBe(true);
    }
    expect(LyrianSubStatSchema.safeParse('charisma').success).toBe(false);
  });
});

describe('Skill categories', () => {
  it('classifies all 21 main skills as main', () => {
    for (const skill of LYRIAN_MAIN_SKILLS) expect(getSkillCategory(skill)).toBe('main');
  });

  it('classifies all 6 artisan skills as artisan', () => {
    for (const skill of LYRIAN_ARTISAN_SKILLS) expect(getSkillCategory(skill)).toBe('artisan');
  });

  it('classifies all 4 gathering skills as gathering', () => {
    for (const skill of LYRIAN_GATHERING_SKILLS) expect(getSkillCategory(skill)).toBe('gathering');
  });

  it('LyrianSkillCategorySchema accepts main/artisan/gathering only', () => {
    expect(LyrianSkillCategorySchema.safeParse('main').success).toBe(true);
    expect(LyrianSkillCategorySchema.safeParse('artisan').success).toBe(true);
    expect(LyrianSkillCategorySchema.safeParse('gathering').success).toBe(true);
    expect(LyrianSkillCategorySchema.safeParse('crafting').success).toBe(false);
  });
});

describe('Sub stat affiliation', () => {
  it('returns the parent sub stat for main skills', () => {
    for (const [skill, sub] of Object.entries(EXPECTED_SUBSTAT_MAP)) {
      expect(getAffiliatedSubStat(skill as never)).toBe(sub);
    }
  });

  it('returns undefined for artisan and gathering skills (no sub stat affiliation)', () => {
    for (const skill of [...LYRIAN_ARTISAN_SKILLS, ...LYRIAN_GATHERING_SKILLS]) {
      expect(getAffiliatedSubStat(skill)).toBeUndefined();
    }
  });
});

describe('Artisan skills (6) + expertise domains', () => {
  it('has exactly the 6 rulebook artisan skills', () => {
    expect([...LYRIAN_ARTISAN_SKILLS].sort()).toEqual(
      ['alchemist', 'armorsmithing', 'artificer', 'blacksmith', 'carpenter', 'farmer'],
    );
  });

  it('LyrianArtisanSkillSchema accepts the 6 and rejects main skills', () => {
    for (const skill of LYRIAN_ARTISAN_SKILLS) {
      expect(LyrianArtisanSkillSchema.safeParse(skill).success).toBe(true);
    }
    expect(LyrianArtisanSkillSchema.safeParse('athletics').success).toBe(false);
  });

  it('defines non-empty expertise domains for every artisan skill', () => {
    for (const skill of LYRIAN_ARTISAN_SKILLS) {
      expect(ARTISAN_EXPERTISE_DOMAINS[skill].length).toBeGreaterThan(0);
    }
  });

  it('blacksmith domains cover all weapon groups plus tools', () => {
    for (const group of [
      'melee_weapons', 'ranged_weapons', 'specialized_weapons',
      'channeling_weapons', 'artisan_weapons', 'tools',
    ]) {
      expect(ARTISAN_EXPERTISE_DOMAINS.blacksmith).toContain(group);
    }
  });

  it('blacksmith domains cover all 31 weapon groups (P1-6; RB L328: "each weapon group can be an expertise")', () => {
    expect(LYRIAN_WEAPON_GROUP_IDS.length).toBe(31);
    for (const group of LYRIAN_WEAPON_GROUP_IDS) {
      expect(ARTISAN_EXPERTISE_DOMAINS.blacksmith).toContain(group);
    }
    // The five category umbrellas + tool expertise stay valid.
    for (const umbrella of [
      'melee_weapons', 'ranged_weapons', 'specialized_weapons',
      'channeling_weapons', 'artisan_weapons', 'tools',
    ]) {
      expect(ARTISAN_EXPERTISE_DOMAINS.blacksmith).toContain(umbrella);
    }
  });

  it('validates per-weapon-group blacksmith expertise (RB L328: applies to 1H and 2H variants)', () => {
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'longsword', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'bow', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'katana', points: 2 }).valid).toBe(true);
    // Display names normalize onto the group slugs.
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'Longsword', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'Light Sword', points: 2 }).valid).toBe(true);
    // Bogus domains still fail.
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'hand_crossbow', points: 2 }).valid).toBe(false);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'gathering', points: 2 }).valid).toBe(false);
  });

  it('validates artisan expertise topics against their domains', () => {
    // Rulebook: "Flasks, Elixirs, Potions, Poisons and Salves" (alchemist), etc.
    expect(validateArtisanExpertise({ skill: 'alchemist', topic: 'elixirs', points: 5 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'alchemist', topic: 'salves', points: 1 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'alchemist', topic: 'herbs', points: 5 }).valid).toBe(false); // farmer domain
    expect(validateArtisanExpertise({ skill: 'carpenter', topic: 'buildings', points: 3 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'carpenter', topic: 'flasks', points: 3 }).valid).toBe(false);
    expect(validateArtisanExpertise({ skill: 'farmer', topic: 'alchemy_units', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'armorsmithing', topic: 'light_armor', points: 4 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'melee_weapons', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'blacksmith', topic: 'tools', points: 2 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'artificer', topic: 'weapon_artifice', points: 4 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'artificer', topic: 'basic_artifice', points: 4 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'artificer', topic: 'potion', points: 4 }).valid).toBe(false);
  });

  it('normalizes topic case/spacing before domain lookup', () => {
    expect(validateArtisanExpertise({ skill: 'armorsmithing', topic: 'Light Armor', points: 1 }).valid).toBe(true);
    expect(validateArtisanExpertise({ skill: 'artificer', topic: 'Weapon Artifice', points: 1 }).valid).toBe(true);
  });

  it('main-skill expertise topics are open-ended (valid)', () => {
    expect(validateArtisanExpertise({ skill: 'survival', topic: 'forests', points: 5 }).valid).toBe(true);
  });

  it('gathering skills have no expertises', () => {
    expect(validateArtisanExpertise({ skill: 'mining', topic: 'iron', points: 5 }).valid).toBe(false);
  });
});

describe('Gathering skills (4)', () => {
  it('has exactly the rulebook gathering skills', () => {
    expect([...LYRIAN_GATHERING_SKILLS].sort()).toEqual(['mining', 'plant_gathering', 'trapping', 'woodcutting']);
  });

  it('LyrianGatheringSkillSchema accepts the 4 and rejects others', () => {
    for (const skill of LYRIAN_GATHERING_SKILLS) {
      expect(LyrianGatheringSkillSchema.safeParse(skill).success).toBe(true);
    }
    expect(LyrianGatheringSkillSchema.safeParse('foraging').success).toBe(false);
    expect(LyrianGatheringSkillSchema.safeParse('fishing').success).toBe(false);
  });
});

describe('LyrianSkillIdSchema (union of all skills)', () => {
  it('accepts all 31 skill ids with no overlap between categories', () => {
    const all = [...LYRIAN_MAIN_SKILLS, ...LYRIAN_ARTISAN_SKILLS, ...LYRIAN_GATHERING_SKILLS];
    expect(all).toHaveLength(31);
    expect(new Set(all).size).toBe(31);
    for (const skill of all) {
      expect(LyrianSkillIdSchema.safeParse(skill).success).toBe(true);
    }
    expect(LyrianSkillIdSchema.safeParse('persuasion').success).toBe(false);
    expect(LyrianSkillIdSchema.safeParse('').success).toBe(false);
  });
});

describe('LyrianSkillsRecordSchema', () => {
  it('accepts partial records (missing skills read as 0)', () => {
    expect(LyrianSkillsRecordSchema.safeParse({}).success).toBe(true);
    expect(LyrianSkillsRecordSchema.safeParse({ athletics: 5 }).success).toBe(true);
    expect(LyrianSkillsRecordSchema.safeParse({ athletics: 3, magic: 7, mining: 2 }).success).toBe(true);
  });

  it('accepts a full 31-skill record', () => {
    const full: Record<string, number> = {};
    for (const s of [...LYRIAN_MAIN_SKILLS, ...LYRIAN_ARTISAN_SKILLS, ...LYRIAN_GATHERING_SKILLS]) full[s] = 0;
    expect(LyrianSkillsRecordSchema.safeParse(full).success).toBe(true);
  });

  it('rejects negatives, non-integers and unknown skills', () => {
    expect(LyrianSkillsRecordSchema.safeParse({ athletics: -1 }).success).toBe(false);
    expect(LyrianSkillsRecordSchema.safeParse({ athletics: 1.5 }).success).toBe(false);
    expect(LyrianSkillsRecordSchema.safeParse({ persuasion: 3 }).success).toBe(false);
    expect(LyrianSkillsRecordSchema.safeParse({ athletics: '5' }).success).toBe(false);
  });
});

describe('LyrianExpertiseSchema + expertise bonus (+2 per point)', () => {
  it('validates expertise objects', () => {
    expect(LyrianExpertiseSchema.safeParse({ skill: 'survival', topic: 'forests', points: 3 }).success).toBe(true);
    expect(LyrianExpertiseSchema.safeParse({ skill: 'blacksmith', topic: 'melee_weapons', points: 10 }).success).toBe(true);
    expect(LyrianExpertiseSchema.safeParse({ skill: 'survival', topic: '', points: 3 }).success).toBe(false);
    expect(LyrianExpertiseSchema.safeParse({ skill: 'survival', topic: 'forests', points: 0 }).success).toBe(false);
    expect(LyrianExpertiseSchema.safeParse({ skill: 'survival', topic: 'forests', points: -1 }).success).toBe(false);
    expect(LyrianExpertiseSchema.safeParse({ skill: 'flying', topic: 'forests', points: 3 }).success).toBe(false);
  });

  it('getExpertiseBonus grants 2 points per expertise point', () => {
    // Rulebook: "Any skill point added as expertise grants 2 points instead of 1."
    expect(getExpertiseBonus(1)).toBe(2);
    expect(getExpertiseBonus(3)).toBe(6);
    expect(getExpertiseBonus(5)).toBe(10);
    expect(getExpertiseBonus(10)).toBe(20);
    expect(getExpertiseBonus(15)).toBe(30);
  });
});