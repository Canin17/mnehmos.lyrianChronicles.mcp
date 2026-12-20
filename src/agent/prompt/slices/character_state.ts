/**
 * Character state slice — the live mechanical sheet, auto-built every invoke.
 *
 * Pulls the character row, class tracks, concentration state, and inventory
 * directly from the DB. Format is terse and parseable so the LLM can reason
 * about its options without the DM typing it manually every turn.
 *
 * Lyrian Chronicles v0.13.3 (ADR-006): a persisted Lyrian sheet carries
 * `mainStats` (the P3.6 sentinel mapping makes that an exact detection) and
 * renders a PURE Lyrian sheet — zero AC / STR-DEX-CON / spell slot / hit dice
 * / gold lines. Derived stats come from computeLyrianDerivedStats (P3.2) with
 * injuries, starvation and astra corruption fed in, so Evasion/Guard/Block/
 * Potency/Speed/AP/RP already reflect the character's afflictions. Class
 * tracks & breakthroughs come from ClassProgressionRepo (P4.1/P4.4).
 *
 * Rows without `mainStats` are legacy 5e rows (unmigrated Phase 5-11 callers)
 * and keep the old sheet behind the @deprecated branch until Phase 12.4.
 *
 * Position / action economy (per-turn state) is deliberately NOT included here —
 * the DM passes that via the `situation` string at invoke time. This slice covers
 * what's stable across the turn.
 */

import { CharacterRepository } from '../../../storage/repos/character.repo.js';
import { CLASS_STEPS, ClassProgressionRepo } from '../../../storage/repos/class-progression.repo.js';
import { ConcentrationRepository } from '../../../storage/repos/concentration.repo.js';
import { InventoryRepository } from '../../../storage/repos/inventory.repo.js';
import { Character, NPC, LyrianMainStats } from '../../../schema/character.js';
import { computeLyrianDerivedStats } from '../../../engine/lyrian/derived-stats.js';
import {
    findLyrianAbility,
    findLyrianAncestry,
    findLyrianBreakthrough,
    findLyrianClass,
    findLyrianKeyAbility,
    findLyrianPrimaryRace,
} from '../../../content/lyrian-catalog.js';

const HEADER = '--- YOUR CHARACTER ---';
const INV_LIMIT = 10; // notable items shown
const SPELLS_LIMIT = 20;

// ═══════════════════════════════════════════════════════════════════════════
// LYRIAN CHRONICLES v0.13.3 SHEET (P12.1)
// ═══════════════════════════════════════════════════════════════════════════

/** Display form for Lyrian tokens: 'common_knowledge' → 'Common Knowledge'. */
function prettifyLyrianToken(token: string): string {
    return token.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

function unitTierLabel(tier: string): string {
    return tier === 'pc' ? 'PC' : tier.charAt(0).toUpperCase() + tier.slice(1);
}

function lyrianIdentityLine(character: Character | NPC): string {
    const race = findLyrianPrimaryRace(character.primaryRace ?? '')?.name
        ?? character.primaryRace
        ?? 'Unknown';
    const ancestry = character.ancestry
        ? findLyrianAncestry(character.ancestry)?.name ?? prettifyLyrianToken(character.ancestry)
        : undefined;
    const origin = ancestry ? `${race} (${ancestry})` : race;
    return `${character.name} — ${origin} — Unit Tier: ${unitTierLabel(character.unitTier ?? 'pc')}`;
}

/** Class tracks: name, tier, ladder step and the Mastered flag (P4.1/P4.3). */
function lyrianClassLines(classRepo: ClassProgressionRepo, characterId: string): string[] {
    return classRepo.getClasses(characterId).map((entry) => {
        const name = findLyrianClass(entry.classId)?.name ?? entry.classId;
        const mastered = entry.isMastered ? ' [MASTERED]' : '';
        return `${name} (Tier ${entry.tier}) — step ${entry.unlockedStep}/${CLASS_STEPS}${mastered}`;
    });
}

/**
 * Known ability names: the key abilities of every owned class, the ladder
 * steps already purchased on each one, and the breakthrough-linked True
 * Abilities — the same set LyrianProgressionService.knownAbilityIds computes
 * for duplicate refunds.
 */
function lyrianKnownAbilityNames(classRepo: ClassProgressionRepo, characterId: string): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | null | undefined): void => {
        if (!id || seen.has(id)) return;
        seen.add(id);
        names.push(findLyrianAbility(id)?.name ?? findLyrianKeyAbility(id)?.name ?? id);
    };
    for (const entry of classRepo.getClasses(characterId)) {
        const klass = findLyrianClass(entry.classId);
        if (!klass) continue;
        for (const id of klass.keyAbilityIds) add(id);
        const progression = klass.progression;
        if (entry.unlockedStep >= 1) add(progression.step1AbilityId);
        if (entry.unlockedStep >= 3) add(progression.step3AbilityId);
        if (entry.unlockedStep >= 5) add(progression.step5AbilityId);
        if (entry.unlockedStep >= 7) add(progression.step7UltimateAbilityId);
    }
    for (const entry of classRepo.getBreakthroughs(characterId)) {
        add(findLyrianBreakthrough(entry.breakthroughId)?.abilityId);
    }
    return names;
}

/** Breakthrough names; repeatable purchases stack a rank ('x2'). */
function lyrianBreakthroughNames(classRepo: ClassProgressionRepo, characterId: string): string[] {
    // One row per acquisition — merge to the highest rank per breakthrough.
    const bySlug = new Map<string, { name: string; rank: number }>();
    for (const entry of classRepo.getBreakthroughs(characterId)) {
        const name = findLyrianBreakthrough(entry.breakthroughId)?.name ?? entry.breakthroughId;
        const prior = bySlug.get(entry.breakthroughId);
        if (!prior || entry.rank > prior.rank) {
            bySlug.set(entry.breakthroughId, { name, rank: entry.rank });
        }
    }
    return [...bySlug.values()].map((entry) =>
        entry.rank > 1 ? `${entry.name} x${entry.rank}` : entry.name
    );
}

/**
 * Pure Lyrian Chronicles v0.13.3 sheet — zero 5e lines. The caller has already
 * verified `mainStats` (the Lyrian detection), so it is passed explicitly to
 * keep the derived-stats computation type-clean under strict TS.
 */
function buildLyrianCharacterStateSlice(
    character: Character | NPC,
    mainStats: LyrianMainStats,
    deps: CharacterStateSliceDeps
): string {
    const injuries = character.injuries ?? [];
    // Injury table → the P3.2 derived-stats flags (spirit_circuit and
    // laceration have no derived-stat flag; they surface in the Injuries line).
    const injuryTypes = new Set(injuries.map((injury) => injury.type));
    const derived = computeLyrianDerivedStats({
        ...mainStats,
        ...(character.subStats ?? {}),
        unitTier: character.unitTier,
        spiritCore: character.spiritCore,
        starvationLevel: character.starvationLevel,
        astraCorruptionLevel: character.astraCorruptionLevel,
        headInjury: injuryTypes.has('head'),
        muscleInjury: injuryTypes.has('muscle'),
        legInjury: injuryTypes.has('leg'),
        footInjury: injuryTypes.has('foot'),
        woundInjury: injuryTypes.has('wound'),
        eyeInjury: injuryTypes.has('eye'),
        mainHandInjury: injuryTypes.has('main_hand'),
        offHandInjury: injuryTypes.has('off_hand'),
    });

    const lines: string[] = [HEADER];
    lines.push(lyrianIdentityLine(character));

    // Classes — only class tracks carry steps / the Mastered flag.
    const classRepo = deps.classProgressionRepo;
    if (classRepo) {
        const classLines = lyrianClassLines(classRepo, character.id);
        if (classLines.length > 0) lines.push(`Classes: ${classLines.join('; ')}`);
    }

    // Progression & EXP — Spirit Core is the total EXP spent; the Skybound
    // Trial is what lifts the 9999 EXP spend cap and releases Stored EXP.
    const storedExp = character.storedExp ?? 0;
    lines.push(
        `Spirit Core: ${character.spiritCore ?? 0}  EXP: ${character.exp ?? 0}`
        + (storedExp > 0 ? `  Stored EXP: ${storedExp}` : '')
        + `  Skybound Trial: ${character.skyboundCompleted ? 'Completed' : 'not completed'}`
    );

    // Vitals & resources — HP/Mana are the stored pools; AP/RP and the combat
    // ratings come from computeLyrianDerivedStats (P3.2).
    lines.push(
        `HP: ${character.hp}/${character.maxHp}  Temp HP: ${character.tempHp ?? 0}`
        + `   Mana: ${character.mana ?? 0}/${character.maxMana ?? 0}  Temp Mana: ${character.tempMana ?? 0}`
    );
    lines.push(`AP: ${derived.maxAp}   RP: ${derived.maxRp}`);
    lines.push(
        `Evasion: ${derived.evasion} (Dodge ${derived.dodgeEvasion})`
        + `   Guard: ${derived.guard} (Block ${derived.blockGuard})`
        + `   Potency: ${derived.potency}   Speed: ${derived.speed} ft`
    );

    // Main & sub stats (base values; starvation is surfaced below).
    lines.push(
        `Main Stats: Power ${mainStats.power}  Focus ${mainStats.focus}`
        + `  Agility ${mainStats.agility}  Toughness ${mainStats.toughness}`
    );
    if (character.subStats) {
        const sub = character.subStats;
        lines.push(
            `Sub Stats: Fitness ${sub.fitness}  Cunning ${sub.cunning}  Reason ${sub.reason}`
            + `  Awareness ${sub.awareness}  Presence ${sub.presence}`
        );
    }

    // Skills & expertises (P3.3 taxonomy; each expertise point grants +2).
    const skillEntries = Object.entries(character.skills ?? {}).filter(([, points]) => points > 0);
    lines.push(
        `Skills: ${skillEntries.length > 0
            ? skillEntries.map(([id, points]) => `${prettifyLyrianToken(id)} ${points}`).join(', ')
            : 'none'}`
    );
    const expertises = character.expertises ?? [];
    lines.push(
        `Expertises: ${expertises.length > 0
            ? expertises.map((entry) => `${prettifyLyrianToken(entry.skill)} (${entry.topic}): +${entry.points * 2}`).join(', ')
            : 'none'}`
    );

    const elementalMasteries = character.elementalMasteries ?? [];
    if (elementalMasteries.length > 0) {
        lines.push(`Elemental Masteries: ${elementalMasteries.join(', ')}`);
    }

    // Known abilities & breakthroughs (class tracks + EXP purchases).
    if (classRepo) {
        const knownAbilities = lyrianKnownAbilityNames(classRepo, character.id);
        if (knownAbilities.length > 0) lines.push(`Known Abilities: ${knownAbilities.join(', ')}`);
        const breakthroughs = lyrianBreakthroughNames(classRepo, character.id);
        if (breakthroughs.length > 0) lines.push(`Breakthroughs: ${breakthroughs.join(', ')}`);
    }

    // Afflictions.
    lines.push(
        `Injuries: ${injuries.length > 0
            ? injuries.map((injury) => `${injury.name}${injury.effect ? ` (${injury.effect})` : ''}`).join('; ')
            : 'none'}`
    );
    const starvation = character.starvationLevel ?? 0;
    lines.push(
        `Starvation Level: ${starvation}`
        + (starvation > 0 ? ' (-1 per level to all main & sub stats)' : '')
    );
    lines.push(`Astra Corruption Stage: ${character.astraCorruptionLevel ?? 0}`);

    // Combat Burden vs the Burden Limit (starvation -5; over limit = Rooted).
    let carriedBurden = 0;
    try {
        carriedBurden = deps.inventoryRepo.getInventoryWithDetails(character.id).totalWeight;
    } catch {
        // Inventory queries can fail on minimal test fixtures — report 0.
    }
    lines.push(`Burden: ${carriedBurden}/${derived.burdenLimit}`);
    lines.push(`Clim: ${character.clim ?? 0}`);

    return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════
// LEGACY 5e SHEET — @deprecated Remove in Phase 12.4
// ═══════════════════════════════════════════════════════════════════════════

function modifier(score: number): string {
    const mod = Math.floor((score - 10) / 2);
    return mod >= 0 ? `+${mod}` : `${mod}`;
}

function bloodied(hp: number, maxHp: number): string {
    if (hp <= 0) return 'DOWN';
    if (hp <= maxHp / 2) return 'BLOODIED';
    return '';
}

function formatConditions(character: Character | NPC): string {
    if (!character.conditions || character.conditions.length === 0) return 'none';
    return character.conditions.map(c => {
        const dur = c.duration ? ` (${c.duration}r)` : '';
        const src = c.source ? ` ← ${c.source}` : '';
        return `${c.name}${dur}${src}`;
    }).join(', ');
}

function formatSpellSlots(character: Character | NPC): string | null {
    const slots = character.spellSlots as Record<string, { current: number; max: number }> | undefined;
    if (!slots) return null;

    const parts: string[] = [];
    for (let i = 1; i <= 9; i++) {
        const key = `level${i}`;
        const slot = slots[key];
        if (!slot || !slot.max) continue;
        parts.push(`L${i}[${slot.current}/${slot.max}]`);
    }
    if (parts.length === 0) return null;
    return parts.join('  ');
}

function formatPactMagic(character: Character | NPC): string | null {
    const pact = character.pactMagicSlots;
    if (!pact || !pact.max) return null;
    return `Pact L${pact.slotLevel}[${pact.current}/${pact.max}]`;
}

function formatStats(character: Character | NPC): string {
    const s = character.stats ?? { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
    return [
        `STR ${s.str} (${modifier(s.str)})`,
        `DEX ${s.dex} (${modifier(s.dex)})`,
        `CON ${s.con} (${modifier(s.con)})`,
        `INT ${s.int} (${modifier(s.int)})`,
        `WIS ${s.wis} (${modifier(s.wis)})`,
        `CHA ${s.cha} (${modifier(s.cha)})`
    ].join('  ');
}

function formatSaves(character: Character | NPC): string | null {
    const saves = character.saveProficiencies;
    if (!saves || saves.length === 0) return null;
    return saves.map(s => s.toUpperCase()).join(', ');
}

function formatSkills(character: Character | NPC): string | null {
    const skills = character.skillProficiencies;
    if (!skills || skills.length === 0) return null;
    const formatted = skills.map(s => s.replace(/_/g, ' '));
    return formatted.join(', ');
}

function formatInventory(items: ReturnType<InventoryRepository['getInventoryWithDetails']>['items']): { equipped: string; carried: string } {
    const equipped = items
        .filter(i => i.equipped)
        .map(i => i.item.name)
        .join(', ') || 'nothing';

    const carriedRaw = items
        .filter(i => !i.equipped)
        .slice(0, INV_LIMIT);
    const carried = carriedRaw.length === 0
        ? 'nothing notable'
        : carriedRaw.map(i => i.quantity > 1 ? `${i.item.name} x${i.quantity}` : i.item.name).join(', ');

    return { equipped, carried };
}

/**
 * The legacy D&D 5e sheet (AC / STR-CHA ability scores / spell slots /
 * legendary actions / gold-currency inventory).
 *
 * @deprecated Remove in Phase 12.4 — Lyrian characters (mainStats present)
 * render via the Lyrian branch above.
 */
function buildLegacy5eCharacterStateSlice(
    character: Character | NPC,
    deps: CharacterStateSliceDeps
): string {
    const lines: string[] = [HEADER];

    // Identity line
    const subclass = character.subclass && character.subclass !== 'none' ? ` ${character.subclass.replace(/_/g, ' ')}` : '';
    lines.push(`${character.name} — ${character.race ?? 'Human'} ${character.characterClass ?? 'fighter'}${subclass}, level ${character.level}`);

    // Vital stats line
    const bloodTag = bloodied(character.hp, character.maxHp);
    const blood = bloodTag ? `  [${bloodTag}]` : '';
    lines.push(`HP: ${character.hp}/${character.maxHp}    AC: ${character.ac}${blood}`);

    // Conditions
    lines.push(`Conditions: ${formatConditions(character)}`);

    // Resistances / immunities (only if present)
    if (character.resistances && character.resistances.length > 0) {
        lines.push(`Resistant to: ${character.resistances.join(', ')}`);
    }
    if (character.immunities && character.immunities.length > 0) {
        lines.push(`Immune to: ${character.immunities.join(', ')}`);
    }
    if (character.vulnerabilities && character.vulnerabilities.length > 0) {
        lines.push(`Vulnerable to: ${character.vulnerabilities.join(', ')}`);
    }

    // Ability scores
    lines.push(`Stats: ${formatStats(character)}`);

    // Saves + skills (only if proficient)
    const saves = formatSaves(character);
    if (saves) lines.push(`Save proficiencies: ${saves}`);
    const skills = formatSkills(character);
    if (skills) lines.push(`Skill proficiencies: ${skills}`);
    if (character.expertise && character.expertise.length > 0) {
        lines.push(`Expertise: ${character.expertise.join(', ')}`);
    }

    // Spellcasting section (only if spellcaster)
    const slots = formatSpellSlots(character);
    const pact = formatPactMagic(character);
    if (slots || pact || (character.knownSpells && character.knownSpells.length > 0)) {
        lines.push('');
        lines.push('Spellcasting:');
        if (character.spellcastingAbility) {
            const dc = character.spellSaveDC ?? '?';
            const atk = character.spellAttackBonus !== undefined
                ? (character.spellAttackBonus >= 0 ? `+${character.spellAttackBonus}` : `${character.spellAttackBonus}`)
                : '?';
            // Schema stores full names ('wisdom'); display as 3-letter abbreviation
            const abilShort = character.spellcastingAbility.slice(0, 3).toUpperCase();
            lines.push(`  Ability: ${abilShort}    Save DC: ${dc}    Attack: ${atk}`);
        }
        if (slots) lines.push(`  Slots: ${slots}`);
        if (pact) lines.push(`  ${pact}`);

        const known = character.knownSpells ?? [];
        const prepared = character.preparedSpells ?? [];
        const cantrips = character.cantripsKnown ?? [];

        if (cantrips.length > 0) {
            lines.push(`  Cantrips: ${cantrips.join(', ')}`);
        }
        if (prepared.length > 0) {
            const shown = prepared.slice(0, SPELLS_LIMIT).join(', ');
            const extra = prepared.length > SPELLS_LIMIT ? ` (+${prepared.length - SPELLS_LIMIT} more)` : '';
            lines.push(`  Prepared: ${shown}${extra}`);
        } else if (known.length > 0) {
            const shown = known.slice(0, SPELLS_LIMIT).join(', ');
            const extra = known.length > SPELLS_LIMIT ? ` (+${known.length - SPELLS_LIMIT} more)` : '';
            lines.push(`  Known: ${shown}${extra}`);
        }

        const concentration = deps.concentrationRepo.findByCharacterId(character.id);
        if (concentration) {
            lines.push(`  Concentrating on: ${concentration.activeSpell} (L${concentration.spellLevel})`);
        }
    }

    // Inventory (only if any items)
    try {
        const inv = deps.inventoryRepo.getInventoryWithDetails(character.id);
        if (inv.items.length > 0) {
            const { equipped, carried } = formatInventory(inv.items);
            lines.push('');
            lines.push('Inventory:');
            lines.push(`  Equipped: ${equipped}`);
            lines.push(`  Carried: ${carried}`);
            if (inv.currency.clim) {
                lines.push(`  Currency: ${inv.currency.clim} clim`);
            }
        }
    } catch {
        // Inventory queries can fail on minimal test fixtures — silently skip
    }

    // Legendary creatures
    if (character.legendaryActions && character.legendaryActions > 0) {
        lines.push('');
        lines.push(`Legendary actions: ${character.legendaryActionsRemaining ?? character.legendaryActions}/${character.legendaryActions} per round`);
        if (character.legendaryResistances && character.legendaryResistances > 0) {
            lines.push(`Legendary resistances: ${character.legendaryResistancesRemaining ?? character.legendaryResistances}/${character.legendaryResistances} per day`);
        }
    }

    return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════
// ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════════

export interface CharacterStateSliceDeps {
    characterRepo: CharacterRepository;
    concentrationRepo: ConcentrationRepository;
    inventoryRepo: InventoryRepository;
    /** Class tracks & breakthroughs — Classes / Known Abilities / Breakthroughs render when present. */
    classProgressionRepo?: ClassProgressionRepo;
}

export function buildCharacterStateSlice(
    characterId: string,
    deps: CharacterStateSliceDeps
): string | null {
    const character = deps.characterRepo.findById(characterId);
    if (!character) return null;

    // Lyrian detection on a persisted row: mainStats present (P3.6 sentinels
    // map absent 5e stats/ac/level back to undefined, so this is exact).
    if (!character.mainStats) {
        // Legacy 5e row — @deprecated Remove in Phase 12.4.
        return buildLegacy5eCharacterStateSlice(character, deps);
    }
    return buildLyrianCharacterStateSlice(character, character.mainStats, deps);
}