/**
 * Tests for docs/a-grave-mistake/a-grave-mistake-bootstrap.json.
 *
 * The A Grave Mistake bootstrap is the machine-readable contract that
 * scripts/seed-a-grave-mistake.ts seeds into the Lyrian MCP engine — the
 * same pattern as tests/docs/fort-caen-bootstrap.test.ts. These tests pin:
 * JSON validity, the Lyrian v0.13.3 ruleset/source metadata, zero leftover
 * Bastion references, the settlement/locations/factions/npcs, the EXACT
 * module stat blocks (Brute, Gargoyle, Necromancer, Wraith), all eight
 * scenes with their Lyrian skill-check DCs, the Gargoyle Chase + Door
 * Transcription skill encounters, and the Lyrian Clim/EXP/Interlude Point
 * reward tables.
 *
 * Per CLAUDE.md: NO `import { describe, it, expect } from 'vitest'` — vitest
 * globals are configured and explicit imports break test collection on
 * Windows + vitest 1.6.1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getLyrianEnemyPreset } from '../../src/data/creature-presets.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASTION_DOCS_DIR = join(REPO_ROOT, 'docs', 'bastion');
const BOOTSTRAP_PATH = join(REPO_ROOT, 'docs', 'a-grave-mistake', 'a-grave-mistake-bootstrap.json');
const MODULE_DOC_PATH = join(REPO_ROOT, 'docs', 'a-grave-mistake', '00-module-a-grave-mistake.md');
const SPEC_PATH = join(REPO_ROOT, 'docs', 'a-grave-mistake', 'SPEC.md');

function loadBootstrap(): any {
  const raw = readFileSync(BOOTSTRAP_PATH, 'utf-8');
  return JSON.parse(raw);
}

describe('docs/a-grave-mistake/a-grave-mistake-bootstrap.json', () => {
  let boot: any;

  beforeAll(() => {
    boot = loadBootstrap();
  });

  describe('parses cleanly & metadata', () => {
    it('is valid JSON with a version, ruleset, and source', () => {
      expect(typeof boot.version).toBe('string');
      expect(boot.version.length).toBeGreaterThan(0);
      expect(boot.ruleset).toBe('Lyrian Chronicles v0.13.3');
      expect(boot.source).toBe('Premade Module - A Grave Mistake');
    });

    it('has zero leftover Bastion references (docs and bootstrap)', () => {
      // docs/bastion/ is removed entirely in P1.13
      expect(existsSync(BASTION_DOCS_DIR)).toBe(false);
      const stripped = JSON.stringify(boot).toLowerCase();
      expect(stripped).not.toContain('bastion');
      // Bastion-only top-level keys are gone from the shape
      for (const key of ['city', 'bargain_ledger', 'plot_threads', 'timeline', 'pantheon', 'daily_life', 'rpg_mcp_seeds', 'synthesis']) {
        expect(boot).not.toHaveProperty(key);
      }
    });
  });

  describe('settlement', () => {
    it('describes the Woodcutter\'s House: pine forest outskirts between Rinka and Pinetree', () => {
      expect(boot.settlement.id).toBe('woodcutter-house');
      expect(boot.settlement.name).toBe('The Woodcutter\'s House');
      expect(boot.settlement.position).toContain('Rinka');
      expect(boot.settlement.position).toContain('Pinetree');
      expect(boot.settlement.summary).toContain('Eldric Holloway');
      expect(boot.settlement.trade).toContain('Woodcutter');
    });
  });

  describe('locations', () => {
    it('contains the 4 module locations with kinds', () => {
      expect(boot.locations).toHaveLength(4);
      const byId = Object.fromEntries(boot.locations.map((l: any) => [l.id, l]));
      expect(byId['pine-forest-approach'].kind).toBe('forest');
      expect(byId['cliffside'].kind).toBe('cliffside');
      expect(byId['forgotten-cemetery'].kind).toBe('cemetery');
      expect(byId['underground-crypt'].kind).toBe('crypt');
      for (const loc of boot.locations) {
        expect(loc.name).toBeTruthy();
        expect(loc.summary).toBeTruthy();
        expect(loc.scenes.length).toBeGreaterThan(0);
      }
    });
  });

  describe('factions', () => {
    it('contains the Guild, the Cult of Heira, the Academy, and House Eckhart', () => {
      expect(boot.factions).toHaveLength(4);
      const names = boot.factions.map((f: any) => f.name);
      expect(names).toContain('Adventurer\'s Guild (Westria Star Branch)');
      expect(names).toContain('The Cult of Heira');
      expect(names).toContain('Merlin Academy of Magic');
      expect(names).toContain('House Eckhart (Duchy of Eckhart)');
      const cult = boot.factions.find((f: any) => f.id === 'cult-of-heira');
      expect(cult.key_npc).toBe('tamasvie-murta');
    });
  });

  describe('npcs', () => {
    it('contains Eldric, Liliana, Tamasvie, and Lizbeth with profiles', () => {
      expect(boot.npcs).toHaveLength(4);
      const ids = boot.npcs.map((n: any) => n.id);
      expect(ids).toEqual(['eldric-holloway', 'liliana-holloway', 'tamasvie-murta', 'lizbeth-w-blanche']);
      for (const npc of boot.npcs) {
        expect(npc.role).toBeTruthy();
        expect(npc.summary).toBeTruthy();
        expect(npc.personality).toBeTruthy();
        expect(npc.goals).toBeTruthy();
        expect(npc.weaknesses).toBeTruthy();
        expect(npc.voice_cues.length).toBeGreaterThan(0);
        expect(npc.background).toBeTruthy();
      }
    });

    it('Tamasvie Murta carries the full printed Necromancer block (Elite Humanoid)', () => {
      const tamasvie = boot.npcs.find((n: any) => n.id === 'tamasvie-murta');
      expect(tamasvie.llm_bindable).toBe(true);
      expect(tamasvie.spirit_core_exp).toBe(2400);
      expect(tamasvie.stat_block_ref).toBe('necromancer');
      const s = tamasvie.stats;
      expect(s.type).toBe('Elite Humanoid');
      expect(s.hp).toBe(88);
      expect(s.ap).toBe(4);
      expect(s.rp).toBe(6);
      expect(s.ap_rp_note).toContain('+1 for each additional enemy beyond 4');
      expect(s.mana).toBe(12);
      expect(s.initiative).toBe('+4');
      expect(s.dodge).toBe('11 / 23');
      expect(s.guard).toBe('4 / 8');
      expect(s.focus).toBe(7);
      expect(s.power).toBe(5);
      expect(s.agility).toBe(4);
      expect(s.toughness).toBe(4);
      expect(s.light_attack).toBe('+7 to hit, 2d4+5 damage');
      expect(s.heavy_attack).toBe('+7 to hit, 4d6+10 damage');
      expect(s.sub_stats).toEqual({ fitness: 2, cunning: 4, awareness: 5, reason: 7, presence: 4 });
      expect(tamasvie.encounter.roster).toEqual(['necromancer x1', 'gargoyle x2', 'wight x1', 'ghoul x2', 'zombie x2']);
      expect(tamasvie.encounter.ritual_timer).toContain('1d6 + 2');
    });

    it('Eldric and Liliana are profile-only (stat_block null); Lizbeth is letter-only', () => {
      const eldric = boot.npcs.find((n: any) => n.id === 'eldric-holloway');
      const liliana = boot.npcs.find((n: any) => n.id === 'liliana-holloway');
      const lizbeth = boot.npcs.find((n: any) => n.id === 'lizbeth-w-blanche');
      expect(eldric.stat_block).toBeNull();
      expect(eldric.stat_block_ref).toBe('brute');
      expect(eldric.llm_bindable).toBe(true);
      expect(eldric.items).toContain("Axe (Light) (Woodcutter's Axe) - worth 500 Clim");
      expect(liliana.stat_block).toBeNull();
      expect(liliana.llm_bindable).toBe(true);
      expect(liliana.skills_and_abilities.join(' ')).toContain('Divine Protection');
      expect(lizbeth.stat_block).toBeNull();
      expect(lizbeth.llm_bindable).toBe(false);
      expect(lizbeth.quest.gives).toBe('quest-woodcutter-investigation');
    });
  });

  describe('bestiary — exact module stat blocks', () => {
    it('contains all 9 module monsters, each mirroring a LYRIAN_ENEMY_PRESETS entry', () => {
      expect(boot.bestiary).toHaveLength(9);
      const ids = boot.bestiary.map((b: any) => b.id);
      expect(ids).toEqual([
        'brute', 'skeleton', 'zombie', 'ghoul', 'wight',
        'gargoyle', 'necromancer', 'skeletal-monstrosity', 'wraith',
      ]);
      for (const entry of boot.bestiary) {
        const preset = getLyrianEnemyPreset(entry.id);
        expect(preset).not.toBeNull();
        expect(preset!.sourceId).toBe(entry.id);
        expect(preset!.name).toBe(entry.name);
      }
    });

    it('Brute [Grunt Humanoid] matches the module exactly', () => {
      const brute = boot.bestiary.find((b: any) => b.id === 'brute');
      expect(brute.type).toBe('Grunt Humanoid');
      // Attack lines use the repo stat-block convention ("+N to hit, XdY+Z
      // damage"); the module doc keeps the printed short form ("+N, XdY+Z").
      expect(brute.stats).toMatchObject({
        hp: 30, ap: 2, rp: 1, mana: 0, initiative: '+1',
        dodge: '7 / 20', guard: '4 / 10',
        focus: 3, power: 4, agility: 2, toughness: 3,
        light_attack: '+3 to hit, 2d4+4 damage', heavy_attack: '+3 to hit, 5d6+8 damage',
      });
      expect(brute.sub_stats).toEqual({ fitness: 4, cunning: 1, awareness: 2, reason: 1, presence: 1 });
      expect(brute.abilities.map((a: any) => a.name)).toEqual(['Charge', 'Slam']);
    });

    it('Gargoyle [Heroic Elemental] matches the module exactly', () => {
      const gargoyle = boot.bestiary.find((b: any) => b.id === 'gargoyle');
      expect(gargoyle.type).toBe('Heroic Elemental');
      expect(gargoyle.stats).toMatchObject({
        hp: 69, ap: 4, rp: 4, initiative: '+2',
        dodge: '9 / 22', guard: '7 / 18',
        focus: 5, power: 5, agility: 2, toughness: 5,
        light_attack: '+5 to hit, 2d4+5 damage', heavy_attack: '+5 to hit, 4d6+10 damage',
      });
      expect(gargoyle.stats.weak_against).toBe('Half Pierce attacks');
      expect(gargoyle.abilities.map((a: any) => a.name))
        .toEqual(['Stone Skin', 'Limited Flight', 'Stone Form']);
    });

    it('Necromancer [Elite Humanoid] matches the module exactly (printed AP/RP formulas)', () => {
      const necro = boot.bestiary.find((b: any) => b.id === 'necromancer');
      expect(necro.type).toBe('Elite Humanoid');
      // reason lives in sub_stats (LYRIAN_SUB_STATS), not the main-stat block.
      expect(necro.stats).toMatchObject({
        hp: 88, ap: 4, rp: 6, mana: 12, initiative: '+4',
        dodge: '11 / 23', guard: '4 / 8',
        focus: 7, power: 5, agility: 4, toughness: 4,
        light_attack: '+7 to hit, 2d4+5 damage', heavy_attack: '+7 to hit, 4d6+10 damage',
      });
      expect(necro.sub_stats).toEqual({ fitness: 2, cunning: 4, awareness: 5, reason: 7, presence: 4 });
      expect(necro.stats.ap_rp_note).toContain('+1 for each additional enemy beyond 4');
      expect(necro.abilities.map((a: any) => a.name)).toEqual([
        'Death Defy', 'Grim Reaper', 'After Life', 'Grave Guard', 'Raise Undead',
        'Command Undead', 'Corpse Explosion', 'Secret Art: Greater Undead',
      ]);
      expect(necro.skills).toEqual({
        perception: '+5', intimidation: '+8', deception: '+8', necromancy: '+14', cult_of_heira: '+14',
      });
    });

    it('Wraith [Heroic Undead, printed D+] matches the module exactly', () => {
      const wraith = boot.bestiary.find((b: any) => b.id === 'wraith');
      expect(wraith.type).toBe('Heroic Undead');
      expect(wraith.stats).toMatchObject({
        hp: 60, ap: 4, rp: 8, mana: 1, initiative: '+6',
        dodge: '13 / 26', guard: '4 / 8',
        focus: 6, power: 6, agility: 6, toughness: 4,
        light_attack: '+6 to hit, 2d4+6 damage', heavy_attack: '+6 to hit, 4d6+12 damage',
      });
      expect(wraith.stats.strong_against).toBe('Physical Attackers');
      expect(wraith.stats.weak_against).toBe('Light');
      expect(wraith.abilities.map((a: any) => a.name)).toEqual([
        'Deathtouch', 'Incorporeal', 'Light Vulnerability', 'Phase Through',
        'Darkness', 'Darkness Shade', 'Draining Touch', 'Special Touch',
      ]);
      // Printed D+ maps to the engine D band (no "+" in LyrianDangerLevel).
      expect(getLyrianEnemyPreset('wraith')!.dangerLevel).toBe('D');
    });
  });

  describe('scenes', () => {
    it('contains all eight scenes in order', () => {
      expect(boot.scenes).toHaveLength(8);
      const orders = boot.scenes.map((s: any) => s.order);
      expect(orders).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      const ids = boot.scenes.map((s: any) => s.id);
      expect(ids).toEqual([
        'scene-1-arrival-strange-hauntings',
        'scene-2-continuing-the-investigation',
        'scene-3-the-kidnapping',
        'scene-4-the-forgotten-cemetery',
        'scene-5-the-crypt-door',
        'scene-6-the-underground-crypt',
        'scene-7-the-necromancer',
        'scene-8-episode-end',
      ]);
    });

    it('scene 1 maps skill checks to Lyrian skills with DCs (Perception 15, Common Knowledge 15, Negotiation 15 ×2)', () => {
      const scene1 = boot.scenes.find((s: any) => s.order === 1);
      const checks = scene1.skill_checks;
      expect(checks).toHaveLength(4);
      expect(checks[0]).toMatchObject({ lyrian_skill: 'Perception', sub_stat: 'Awareness', dc: 15 });
      expect(checks[1]).toMatchObject({ lyrian_skill: 'Common Knowledge', sub_stat: 'Reason', dc: 15 });
      expect(checks[2]).toMatchObject({ lyrian_skill: 'Negotiation', sub_stat: 'Presence', dc: 15 });
      expect(checks[3]).toMatchObject({ lyrian_skill: 'Negotiation', sub_stat: 'Presence', dc: 15 });
    });

    it('scene 5 carries the Artifice 15 / Linguistics 20 / History 25 checks and the crypt-door roster', () => {
      const scene5 = boot.scenes.find((s: any) => s.order === 5);
      const dcs = scene5.skill_checks.map((c: any) => [c.lyrian_skill, c.dc]);
      expect(dcs).toContainEqual(['Artifice', 15]);
      expect(dcs).toContainEqual(['Linguistics', 20]);
      expect(dcs).toContainEqual(['History', 25]);
      expect(scene5.combat.roster).toEqual(['zombie x2', 'skeleton x3', 'wight x1']);
      expect(scene5.combat.encounter_preset).toBe('crypt_undead_horde');
      expect(scene5.combat.encounter_conclusion_block).toEqual(['Scavenge', 'Gather Parts']);
    });

    it('scene 7 climax is the Necromancer + Grave Guard with the ritual timer', () => {
      const scene7 = boot.scenes.find((s: any) => s.order === 7);
      expect(scene7.combat.roster).toEqual(['necromancer x1', 'gargoyle x2', 'wight x1', 'ghoul x2', 'zombie x2']);
      expect(scene7.combat.encounter_preset).toBe('necromancer_ritual');
      expect(scene7.combat.ritual_timer).toContain('1d6 + 2');
      expect(scene7.combat.ritual_timer).toContain('flat 3');
    });

    it('scene 8 branches into the three endings with the reward tables', () => {
      const scene8 = boot.scenes.find((s: any) => s.order === 8);
      const outcomes = scene8.branching_outcomes;
      expect(outcomes).toHaveLength(3);
      expect(outcomes.map((o: any) => o.story_award))
        .toEqual(['Heroic Beginnings', 'A Grave Mistake', 'Darkness Descends']);
      // advancement carries the module_text quote alongside the numbers.
      expect(scene8.rewards.advancement).toMatchObject({ exp_per_completing_character: 200, interlude_points: 1 });
      expect(scene8.rewards.max_clim_per_character).toBe(1000);
    });

    it('contains the Gargoyle Chase skill encounter with Lyrian skill-encounter parameters', () => {
      const scene3 = boot.scenes.find((s: any) => s.order === 3);
      const se = scene3.skill_encounter;
      expect(se.id).toBe('gargoyle-chase');
      expect(se.event.hp).toEqual({ two_players: 6, per_additional_player: 2, formula: '6 + 2 * (players - 2)' });
      expect(se.event.hazard_counter).toBe(5);
      expect(se.event.turns).toBe(3);
      expect(se.event.on_player_crit_fail).toBe('Reduce the Hazard Counter by 1.');
      expect(se.event.dc_guidance).toEqual({ great_idea: 10, average_idea: 15, difficult_or_not_that_useful: 20 });
      expect(se.turns).toHaveLength(3);
    });

    it('contains the Door Transcription skill encounter with its event shape', () => {
      const scene5 = boot.scenes.find((s: any) => s.order === 5);
      const se = scene5.skill_encounter;
      expect(se.id).toBe('door-transcription');
      expect(se.event.hp).toEqual({ three_players: 3, per_additional_player: 2, formula: '3 + 2 * (players - 3)' });
      expect(se.event.hazard_counter).toBe(3);
      expect(se.event.cost).toBe('2 AP');
      expect(se.event.requirement).toBe('Inscription Journal Read');
      expect(se.event.special).toContain('+5');
      expect(se.event.special).toContain('Decipher Magic');
    });
  });

  describe('quests & rewards (Lyrian Clim / EXP / Interlude Points)', () => {
    it('carries the main quest and the Cult of Heira thread', () => {
      expect(boot.quests).toHaveLength(2);
      const main = boot.quests.find((q: any) => q.id === 'quest-woodcutter-investigation');
      const cult = boot.quests.find((q: any) => q.id === 'quest-cult-of-heira');
      expect(main.status).toBe('main');
      expect(main.giver).toBe('lizbeth-w-blanche');
      expect(main.objectives).toHaveLength(3);
      expect(main.scenes).toHaveLength(8);
      expect(cult.status).toBe('background_thread');
      expect(cult.linked_quest).toBe('quest-woodcutter-investigation');
    });

    it('Clim rewards: 11 sources, max 1,000 Clim each, Heira Morta sell-or-keep', () => {
      const rewards = boot.quests.find((q: any) => q.id === 'quest-woodcutter-investigation').rewards;
      expect(rewards.clim_table).toHaveLength(11);
      expect(rewards.max_clim_per_character).toBe(1000);
      const heira = rewards.clim_table.find((e: any) => e.source === 'Heira Morta: Book Of The Dead');
      expect(heira.clim).toBe(100);
      expect(heira.note).toContain('sell or keep');
      const assoc = rewards.clim_table.find((e: any) => e.source === "Adventurer's Association (Quest Success)");
      expect(assoc.clim).toBe(250);
      expect(rewards.story_awards).toEqual(['Heroic Beginnings', 'A Grave Mistake', 'Darkness Descends']);
    });

    it('item rewards: Torches, Alchemy Rig, Woodcutter\'s Axe, Backpack + artifice + custom items', () => {
      const items = boot.rewards.items.map((i: any) => i.item);
      expect(items).toContain('(3x) Torches');
      expect(items).toContain('Alchemy Rig (Necromancers Rig)');
      expect(items).toContain('Axe (Light) (Wood Cutting Axe)');
      expect(items).toContain('Backpack (Adventurer\'s Pack)');
      expect(boot.rewards.exp.per_completing_character).toBe(200);
      expect(boot.rewards.interlude_points).toBe(1);
    });
  });

  describe('player_brief', () => {
    it('is a trimmed day-one handout', () => {
      expect(boot.player_brief.title).toContain('A Grave Mistake');
      expect(boot.player_brief.handout).toContain('Eldric Holloway');
      expect(boot.player_brief.handout).toContain('L.H.');
      expect(boot.player_brief.starting_location).toContain('Woodcutter');
      expect(boot.player_brief.party).toContain('1000 EXP');
    });
  });

  describe('companion docs', () => {
    it('ships the module markdown and the seeding SPEC', () => {
      expect(existsSync(MODULE_DOC_PATH)).toBe(true);
      expect(existsSync(SPEC_PATH)).toBe(true);
      const md = readFileSync(MODULE_DOC_PATH, 'utf-8');
      expect(md).toContain('A Grave Mistake');
      expect(md).toContain('Conversion Notes');
    });
  });
});