/**
 * Tests for docs/fort-caen/fort-caen-bootstrap.json (P1.13).
 *
 * The Fort Caen bootstrap is the machine-readable contract that
 * scripts/seed-fort-caen.ts (Phase 12) will seed into the Lyrian MCP engine.
 * These tests pin: JSON validity, the Lyrian v0.13.3 ruleset/source metadata,
 * zero leftover Bastion references, the settlement/locations/factions/npcs,
 * the EXACT module stat blocks (Hobgoblin Fighter, Hobgoblin Tactician,
 * Hooge Farker), all six scenes, the Goblin Chase skill encounter, and the
 * Lyrian Clim/EXP/Interlude Point reward tables.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { findLyrianAbility } from '../../src/content/lyrian-catalog.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASTION_DOCS_DIR = join(REPO_ROOT, 'docs', 'bastion');
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'fort-caen', 'fort-caen-bootstrap.json');

function loadBootstrap(): any {
  const raw = readFileSync(BOOTSTRAP_PATH, 'utf-8');
  return JSON.parse(raw);
}

describe('docs/fort-caen/fort-caen-bootstrap.json', () => {
  let boot: any;

  beforeAll(() => {
    boot = loadBootstrap();
  });

  describe('parses cleanly & metadata', () => {
    it('is valid JSON with a version, ruleset, and source', () => {
      expect(typeof boot.version).toBe('string');
      expect(boot.version.length).toBeGreaterThan(0);
      expect(boot.ruleset).toBe('Lyrian Chronicles v0.13.3');
      expect(boot.source).toBe('Newbie Module - Trouble At Fort Caen');
    });

    it('has zero leftover Bastion references (docs and bootstrap)', () => {
      // docs/bastion/ is removed entirely in P1.13
      expect(existsSync(BASTION_DOCS_DIR)).toBe(false);
      // The new bootstrap must not carry any Bastion-campaign residue.
      // ("bastion of defense" is the module's own prose describing Fort Caen —
      // a common noun — so only campaign residue counts.)
      const stripped = JSON.stringify(boot).toLowerCase().replace(/bastion of defense/g, '');
      expect(stripped).not.toContain('bastion');
      // Bastion-only top-level keys are gone from the shape
      for (const key of ['city', 'bargain_ledger', 'plot_threads', 'timeline', 'pantheon', 'daily_life', 'rpg_mcp_seeds', 'synthesis']) {
        expect(boot).not.toHaveProperty(key);
      }
    });
  });

  describe('settlement', () => {
    it('describes Fort Caen: northern frontier of Westria, mixed garrison, Gao Festival', () => {
      expect(boot.settlement.name).toBe('Fort Caen');
      expect(boot.settlement.position).toContain('Northernmost frontier of Westria');
      expect(boot.settlement.garrison).toContain('Westrian warriors');
      expect(boot.settlement.garrison).toContain('Northi warriors');
      const festival = boot.settlement.events.find((e: any) => e.id === 'gao-festival');
      expect(festival).toBeDefined();
      expect(festival.name).toBe('Gao Festival');
    });
  });

  describe('locations', () => {
    it.each([
      ['fort-caen-town-square', 'Fort Caen Town Square'],
      ['bread-and-beer-tavern', 'Bread and Beer Tavern'],
      ['fort-caen-markets', 'Fort Caen Markets & Shops'],
      ['road-to-houkaina', 'Road to Houkaina'],
      ['broken-caravan-forest', 'Broken Caravan (Forest, 30 Miles North)'],
      ['forest-stream-glade-chase-trail', 'Forest Stream & Glade Chase Trail'],
      ['hobgoblin-camp', 'Hobgoblin Camp'],
    ])('contains location %s (%s)', (id, name) => {
      const loc = boot.locations.find((l: any) => l.id === id);
      expect(loc).toBeDefined();
      expect(loc.name).toBe(name);
      expect(typeof loc.summary).toBe('string');
      expect(loc.summary.length).toBeGreaterThan(0);
    });
  });

  describe('factions', () => {
    it.each([
      ['fort-caen-guard', 'Fort Caen Guard'],
      ['westrian-northi-merchant-companies', 'Westrian & Northi Merchant Companies'],
      ['adventurers-guild', "Adventurer's Guild"],
      ['hooge-farker-hobgoblin-crew', "Hooge Farker's Hobgoblin Crew"],
    ])('contains faction %s (%s)', (id, name) => {
      const fac = boot.factions.find((f: any) => f.id === id);
      expect(fac).toBeDefined();
      expect(fac.name).toBe(name);
    });
  });

  describe('npcs', () => {
    it('contains Mickey Dastardly, the Female Merchant, and Hooge Farker', () => {
      const ids = boot.npcs.map((n: any) => n.id);
      expect(ids).toContain('mickey-dastardly');
      expect(ids).toContain('female-merchant');
      expect(ids).toContain('hooge-farker');
    });

    it('Mickey Dastardly carries profile, weaknesses, goals, and voice cues', () => {
      const mickey = boot.npcs.find((n: any) => n.id === 'mickey-dastardly');
      expect(mickey.role).toContain('Guard Captain');
      expect(mickey.personality).toContain('Gentle at heart');
      expect(mickey.weaknesses.length).toBeGreaterThanOrEqual(2);
      expect(mickey.goals).toContain('Caen');
      expect(mickey.voice_cues.length).toBeGreaterThan(0);
      expect(mickey.quest.gives).toBe('quest-missing-caravans');
    });

    it('Mickey stat_block_note says Fort Caen guard captain, not heavens-guard (P2-4)', () => {
      const mickey = boot.npcs.find((n: any) => n.id === 'mickey-dastardly');
      expect(mickey.stat_block_note).toContain('Fort Caen guard captain');
      expect(mickey.stat_block_note).not.toContain('heavens-guard');
    });

    it('Hooge Farker carries full Lyrian stats, personality, goals, weaknesses, voice cues', () => {
      const hooge = boot.npcs.find((n: any) => n.id === 'hooge-farker');
      expect(hooge.stats).toBeDefined();
      expect(hooge.stats.hp).toBe(100);
      expect(hooge.stats.type).toBe('Boss');
      expect(hooge.personality).toContain('narcissistic');
      expect(hooge.weaknesses.length).toBeGreaterThanOrEqual(2);
      expect(hooge.goals).toContain('wealth and power');
      expect(hooge.voice_cues.length).toBeGreaterThan(0);
      expect(hooge.encounter.cannot_be_convinced_to_peace).toBe(true);
    });
  });

  describe('bestiary — exact module stat blocks', () => {
    it('Hobgoblin Fighter [Grunt] matches the module exactly', () => {
      const f = boot.bestiary.find((b: any) => b.id === 'hobgoblin-fighter');
      expect(f).toBeDefined();
      expect(f.type).toBe('Grunt');
      expect(f.stats).toMatchObject({
        hp: 25,
        ap: 2,
        rp: 1,
        mana: 1,
        initiative: '+1',
        dodge: '8 / 21',
        guard: '2 / 4',
        focus: 2,
        power: 5,
        agility: 1,
        toughness: 2,
        light_attack: '+2 to hit, 2d4+5 damage',
        heavy_attack: '+2 to hit, 4d6+10 damage',
      });
      expect(f.sub_stats).toEqual({ fitness: 4, cunning: 1, awareness: 2, reason: 0, presence: 1 });
      expect(f.equipment).toContain('Heavy bludgeoning weapon');
      const abilities = f.abilities.map((a: any) => a.name);
      expect(abilities).toContain('Regeneration');
      expect(abilities).toContain('Gobbo Throw Rock');
      const regen = f.abilities.find((a: any) => a.name === 'Regeneration');
      expect(regen.cost).toBe('1 AP, 1 Mana');
      expect(regen.description).toContain('15+Toughness (17) HP');
      const rock = f.abilities.find((a: any) => a.name === 'Gobbo Throw Rock');
      expect(rock.keywords).toContain('Sure Hit');
      expect(rock.description).toContain('2 true damage');
    });

    it('Hobgoblin Tactician [Elite] matches the module exactly', () => {
      const t = boot.bestiary.find((b: any) => b.id === 'hobgoblin-tactician');
      expect(t).toBeDefined();
      expect(t.type).toBe('Elite');
      expect(t.stats).toMatchObject({
        hp: 70,
        ap: 4,
        rp: 5,
        mana: 3,
        initiative: '3',
        dodge: '10 / 23',
        guard: '7 / 14',
        focus: 5,
        power: 7,
        agility: 3,
        toughness: 5,
        light_attack: '+5 to hit, 2d4+7 damage',
        heavy_attack: '+5 to hit, 4d6+14 damage',
      });
      expect(t.sub_stats).toEqual({ fitness: 6, cunning: 1, awareness: 3, reason: 1, presence: 1 });
      expect(t.skills).toEqual({ intimidation: '+6' });
      expect(t.equipment).toContain('Heavy sword');
      const abilities = t.abilities.map((a: any) => a.name);
      expect(abilities).toContain('Hardened Skin Mutation');
      expect(abilities).toContain('Regeneration');
      expect(abilities).toContain('Stratagem: Lightning');
      const hardened = t.abilities.find((a: any) => a.name === 'Hardened Skin Mutation');
      expect(hardened.description).toContain('+2 Guard');
      const strat = t.abilities.find((a: any) => a.name === 'Stratagem: Lightning');
      expect(strat.keywords).toContain('Encounter Start Ability');
      expect(strat.description).toContain('+1 to initiative');
    });

    it('Tactician lyrian_keyword_refs: no unsourced sure-hit; stratagem ref resolves (P2-5/P2-6)', () => {
      const t = boot.bestiary.find((b: any) => b.id === 'hobgoblin-tactician');
      // Sure Hit is sourced by the Fighter's Gobbo Throw Rock, not the Tactician.
      expect(t.lyrian_keyword_refs).not.toContain('sure-hit');
      // The renamed ref resolves against the v0.13.3 catalog.
      expect(t.lyrian_keyword_refs).toContain('stratagem-lightning');
      const ability = findLyrianAbility('stratagem-lightning');
      expect(ability).toBeDefined();
      expect(ability!.name).toBe('Stratagem: Lightning');
      // The Fighter keeps its sourced sure-hit ref.
      const f = boot.bestiary.find((b: any) => b.id === 'hobgoblin-fighter');
      expect(f.lyrian_keyword_refs).toContain('sure-hit');
    });

    it('Hooge Farker [Boss] matches the module exactly', () => {
      const h = boot.bestiary.find((b: any) => b.id === 'hooge-farker-boss');
      expect(h).toBeDefined();
      expect(h.type).toBe('Boss');
      expect(h.stats).toMatchObject({
        hp: 100,
        ap: 4,
        rp: 8,
        mana: 3,
        initiative: '+6',
        dodge: '13 / 26',
        guard: '5 / 12',
        focus: 4,
        power: 5,
        agility: 6,
        toughness: 4,
        light_attack: '+4 to hit, 2d4+5 damage',
        heavy_attack: '+4 to hit, 4d6+10 damage',
        heavy_crossbow: '120 ft range, ignores 2 points of armor if within 30 ft.',
      });
      expect(h.sub_stats).toEqual({ fitness: 2, cunning: 6, awareness: 3, reason: 3, presence: 6 });
      expect(h.equipment).toEqual(['Light armor', '2x Shortsword', '4x Throwing Dagger', 'Heavy Crossbow']);
      const abilities = h.abilities.map((a: any) => a.name);
      expect(abilities).toEqual([
        "Fooker's Alacrity",
        "Fooker's Confidence",
        'Stratagem: Lightning',
        'Die for me',
        'Stab & Run',
        'Isolated Strike',
      ]);
      const dieForMe = h.abilities.find((a: any) => a.name === 'Die for me');
      expect(dieForMe.cost).toBe('0 RP');
      expect(dieForMe.description).toContain('switch the target of the attack');
      const stabRun = h.abilities.find((a: any) => a.name === 'Stab & Run');
      expect(stabRun.cost).toBe('2 AP, 1 Mana');
      expect(stabRun.description).toContain('Sidestep');
      const isolated = h.abilities.find((a: any) => a.name === 'Isolated Strike');
      expect(isolated.keywords).toContain('Full-Pierce');
      expect(isolated.keywords).toContain('Sure Hit');
      // Climax roster: Hooge + 5 fighters + 2-6 reserves
      expect(h.encounter.roster).toContain('hooge-farker x1');
      expect(h.encounter.roster).toContain('hobgoblin-fighter x5');
      expect(h.encounter.roster.join(' ')).toContain('(Reserve) 2-6 hobgoblin-fighter');
      expect(h.encounter.reinforcement_max).toBe(6);
    });
  });

  describe('scenes', () => {
    it('contains all six scenes in order', () => {
      expect(boot.scenes).toHaveLength(6);
      expect(boot.scenes.map((s: any) => s.id)).toEqual([
        'scene-1-bread-and-beer-briefing',
        'scene-2-the-investigation',
        'scene-3-ambush-in-the-woods',
        'scene-4-the-mystery-unravels',
        'scene-5-climax-meeting-hooge',
        'scene-6-epilogue',
      ]);
      expect(boot.scenes.map((s: any) => s.order)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('scene 1 maps skill checks to Lyrian skills with DCs (Negotiation 20, Insight 5, History 10, Perception 15)', () => {
      const s1 = boot.scenes.find((s: any) => s.id === 'scene-1-bread-and-beer-briefing');
      const bySkill = (name: string) => s1.skill_checks.find((c: any) => c.module_skill === name);
      expect(bySkill('Persuasion/Diplomacy')).toMatchObject({ lyrian_skill: 'Negotiation', sub_stat: 'Presence', dc: 20 });
      expect(bySkill('Insight')).toMatchObject({ lyrian_skill: 'Insight', sub_stat: 'Awareness', dc: 5 });
      expect(bySkill('History or Local Knowledge').lyrian_skill).toContain('History');
      expect(bySkill('History or Local Knowledge').dc).toBe(10);
      expect(bySkill('Perception')).toMatchObject({ lyrian_skill: 'Perception', sub_stat: 'Awareness', dc: 15 });
    });

    it('scene 3 ambush roster is 2 fighters + tactician with Perception DC 10', () => {
      const s3 = boot.scenes.find((s: any) => s.id === 'scene-3-ambush-in-the-woods');
      expect(s3.combat.roster).toEqual(['hobgoblin-fighter x2', 'hobgoblin-tactician x1']);
      expect(s3.skill_checks[0]).toMatchObject({ lyrian_skill: 'Perception', dc: 10 });
    });

    it('scene 4 carries the Medicine/Survival/Investigation/Magic/Perception/Nature checks', () => {
      const s4 = boot.scenes.find((s: any) => s.id === 'scene-4-the-mystery-unravels');
      const dcs = s4.skill_checks.map((c: any) => [c.module_skill, c.dc]);
      expect(dcs).toContainEqual(['Medicine', 10]);
      expect(dcs).toContainEqual(['Survival', 15]);
      expect(dcs).toContainEqual(['Investigation', 15]);
      expect(dcs).toContainEqual(['Magic', 10]);
      expect(dcs).toContainEqual(['Perception', 15]); // playing dead
      expect(dcs).toContainEqual(['Nature', null]);
    });

    it('scene 5 climax encounter is Hooge + 5 fighters + reserves and cannot be talked down', () => {
      const s5 = boot.scenes.find((s: any) => s.id === 'scene-5-climax-meeting-hooge');
      expect(s5.combat.roster).toEqual(['hooge-farker x1', 'hobgoblin-fighter x5', '(Reserve) 2-6 hobgoblin-fighter']);
      expect(s5.combat.reinforcements).toMatchObject({ per_round: '1-2', max: 6 });
    });

    it('scene 6 branches into custody vs demise with the epilogue loot', () => {
      const s6 = boot.scenes.find((s: any) => s.id === 'scene-6-epilogue');
      const ids = s6.branching_outcomes.map((o: any) => o.id);
      expect(ids).toContain('hooge-custody');
      expect(ids).toContain('hooge-demise');
      const swords = s6.loot.find((l: any) => l.item === "Hooge's Dual Short Swords");
      expect(swords.quality).toBe('Artisan Weapon');
      expect(swords.effect).toContain('+1 to hit');
      const horn = s6.loot.find((l: any) => l.item === "Hooge's Warhorn");
      expect(horn.effect).toContain('Encounter Start Action');
      const goods = s6.loot.find((l: any) => l.item === 'Stolen goods');
      expect(goods.amount_clim).toBe(300);
    });

    it('contains the Goblin Chase skill encounter with Lyrian skill-encounter parameters', () => {
      const s4 = boot.scenes.find((s: any) => s.id === 'scene-4-the-mystery-unravels');
      const chase = s4.skill_encounter;
      expect(chase.id).toBe('goblin-chase');
      expect(chase.type).toBe('skill_encounter');
      expect(chase.event.name).toBe('Hobgoblin Chase');
      // HP = 5 for 2 players, +2 per additional player
      expect(chase.event.hp.two_players).toBe(5);
      expect(chase.event.hp.per_additional_player).toBe(2);
      expect(chase.event.hp.formula).toBe('5 + 2 * (players - 2)');
      // Hazard Counter 3, raised to 4 if the playing-dead goblin was noticed
      expect(chase.event.hazard_counter).toBe(3);
      expect(chase.event.hazard_counter_special).toContain('increase the Hazard Counter to 4');
      // Three turns, hazard decrements on turn, crit fail decrements hazard
      expect(chase.event.turns).toBe(3);
      expect(chase.event.on_turn).toContain('Reduce the Hazard Counter by 1');
      expect(chase.event.on_player_crit_fail).toContain('Reduce Hazard Counter by 1');
      expect(chase.event.on_fail).toContain('loses the ability to surprise');
      // DC guidance 10/15/20 and the one-skill-per-player rule
      expect(chase.event.dc_guidance).toMatchObject({ great_idea: 10, average_idea: 15, difficult_or_not_that_useful: 20 });
      expect(chase.event.player_turn_rules).toContain('only use a specific skill or ability once');
      expect(chase.turns).toHaveLength(3);
    });
  });

  describe('quests & rewards (Lyrian Clim / EXP / Interlude Points)', () => {
    it('carries the main quest and the Hooge bounty thread', () => {
      const q = boot.quests.find((x: any) => x.id === 'quest-missing-caravans');
      expect(q).toBeDefined();
      expect(q.giver).toBe('mickey-dastardly');
      expect(q.objectives.length).toBe(3);
      expect(q.scenes).toHaveLength(6);
      expect(boot.quests.find((x: any) => x.id === 'quest-hooge-bounty')).toBeDefined();
    });

    it('Clim rewards: 1000/PC locate, 1000-1400 resolve, half recovered goods, 300 ambush, ~500 weapon, 300 stolen goods', () => {
      const r = boot.rewards.clim;
      expect(r.locate_caravan).toMatchObject({ amount: 1000, per_pc: true });
      expect(r.resolve_threat).toMatchObject({ amount: 1000, negotiated: 1400, negotiation_dc: 20 });
      expect(r.recovered_goods).toContain('Half the value');
      expect(r.ambush_loot).toBe(300);
      expect(r.scavenged_weapon.approx_clim).toBe(500);
      expect(r.epilogue_stolen_goods).toBe(300);
    });

    it('item rewards: Healing Potion, Grapeshot Flask, Dual Short Swords (+1 to hit), Hooge\'s Warhorn', () => {
      const names = boot.rewards.items.map((i: any) => i.item);
      expect(names).toContain('Healing Potion');
      expect(names).toContain('Grapeshot Flask');
      const swords = boot.rewards.items.find((i: any) => i.item === "Hooge's Dual Short Swords");
      expect(swords.quality).toBe('Artisan Weapon');
      expect(swords.effect).toContain('+1 to hit');
      expect(names).toContain("Hooge's Warhorn");
    });

    it('EXP rewards: 50-100 ambush (SC 1000 threshold) and 100-125 climax', () => {
      const exp = boot.rewards.exp;
      expect(exp.ambush).toMatchObject({ success: 100, fallback: 50, sc_threshold: 1000 });
      expect(exp.ambush.module_text).toContain('SC 1000');
      expect(exp.climax).toMatchObject({ hooge_eliminated: 100, captured_alive_bonus: 25, captured_alive_total: 125 });
    });

    it('grants exactly 1 Interlude Point', () => {
      expect(boot.rewards.interlude_points).toBe(1);
      const q = boot.quests.find((x: any) => x.id === 'quest-missing-caravans');
      expect(q.rewards.interlude_points).toBe(1);
    });
  });

  describe('player_brief', () => {
    it('is a trimmed day-one handout', () => {
      expect(boot.player_brief.title).toContain('Trouble At Fort Caen');
      expect(boot.player_brief.party).toContain('2-4 Player Characters');
      expect(boot.player_brief.starting_location).toContain('Bread and Beer Tavern');
      expect(boot.player_brief.rewards_summary).toContain('1000 Clim');
      expect(boot.player_brief.rewards_summary).toContain('Interlude Point');
    });
  });

  describe('companion docs', () => {
    it('ships the module markdown and the seeding SPEC', () => {
      const dir = join(REPO_ROOT, 'docs', 'fort-caen');
      expect(existsSync(join(dir, '00-module-trouble-at-fort-caen.md'))).toBe(true);
      expect(existsSync(join(dir, 'SPEC.md'))).toBe(true);
      const spec = readFileSync(join(dir, 'SPEC.md'), 'utf-8');
      expect(spec).toContain('scripts/seed-fort-caen.ts');
      expect(spec).toContain('seed-bastion.ts'); // documents the Phase 12 replacement
      const module = readFileSync(join(dir, '00-module-trouble-at-fort-caen.md'), 'utf-8');
      expect(module).toContain('300 Clim'); // gold -> Clim conversion noted
      expect(module).toContain('Grapeshot Flask');
      expect(module).toContain('Stratagem: Lightning');
      // P2-7: the Tactician's printed Guard 7 / 14 is module-internal.
      expect(module).toContain('Guard: 7 / 14');
      expect(module).toMatch(/module-internal/i);
    });
  });
});