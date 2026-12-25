/**
 * P7.4 — LYRIAN ABILITY USES (combat_action:use_ability)
 *
 * Wires the already-merged Phase 7 engines into the MCP tool surface:
 *   - P7.1 `ability-database` — catalog lookup (973 true + 182 key abilities,
 *     upgrade families, customs).
 *   - P7.2 `ability-validator` — ownership, AP/RP/Mana costs (choice/variable/
 *     Prone/Circuit), once-per-round upgrade families, Secret Art/Esoteric Art
 *     + Miracle encounter caps, action timing, exclusivity.
 *   - P7.3 `ability-resolver` — resource deduction, cooldown/cap recording,
 *     Potency (11 + Focus) vs 2d10+Toughness saves, attack-based abilities
 *     through P6.5 `lyrian-attack-resolver`, Blanketing/Scatter/Salvo/AoE
 *     targeting, channeling, and the persistent-effect state (Upkeep /
 *     Concentration / Stance / Song / Transformation / Domain).
 *
 * This executor applies that resolution to the live combat state:
 *   - AP/RP/Mana are deducted from the participant's pools.
 *   - Cooldowns are recorded on the participant: `usedAbilitiesThisRound`
 *     (family keys — the engine clears them at the round/turn boundary),
 *     `usedHalfRapidTargets` (the resolver's Record: abilityId -> creature
 *     ids, one pool per Half Rapid ability), `usedSecretArtThisEncounter`,
 *     `usedMiracleThisEncounter` (encounter booleans),
 *     `circuitReductionUsed`.
 *   - Upkeep effects are pushed onto `activeUpkeeps` (the engine's
 *     start-of-turn upkeep tick pays or drops them).
 *   - Concentration takes the single Concentration slot via
 *     startConcentration (max 1 per character; the previous effect is
 *     replaced — "They may drop a Concentration effect during their turn
 *     for 0 AP").
 *   - Stance/Song/Transformation take their participant exclusivity slots.
 *   - Domain takes the location-scoped aura slot ("Only one domain area may
 *     be active at a location at a time") — the previous Domain at the
 *     caster's location is replaced.
 *
 * Design calls (rulebook silent or task-level):
 *   - Ability ownership is not tracked on the participant (knownAbilityIds
 *     omitted — the check is skipped until a Lyrian sheet owns abilities).
 *   - The Domain location key is the caster's grid position ("x,y") when
 *     positioned, else the caster id. Aura-tool Domains may declare any
 *     location key; the default falls back to the owner id.
 *   - Ability attacks apply HP to targets and run the engine's Downed
 *     transitions (same treatment as the P6.7 basic attacks); the Hiding
 *     loss on ability use is not modeled (the resolver does not know the
 *     ability's Stealth keyword).
 *   - Upkeep numeric costs are parsed from the resolver's cost text
 *     ("Upkeep: ... spend 1 AP ..."); unparseable text registers a 0-cost
 *     upkeep (the effect is still tracked, the GM pays by hand).
 */

import type {
    CombatEngine,
    CombatActionResult,
    CombatParticipant,
    CombatState
} from '../../engine/combat/engine.js';
import { resolveLyrianAbility, detectAttackIntent } from '../../engine/magic/ability-resolver.js';
import { resolveLyrianAttack, type LyrianAttackKeywords } from '../../engine/combat/lyrian-attack-resolver.js';
import { getAbility, registerPresetEnemyAbilities } from '../../engine/magic/ability-database.js';
import { aggregateConditionModifiers, applyLyrianCondition, removeLyrianCondition } from '../../engine/combat/lyrian-conditions.js';
import {
    computeResourcePercent,
    evaluateSpiritualReadingStrength,
    getAssessmentAbilitySpec,
    mergeAssessedInfo
} from '../../engine/combat/lyrian-assessment.js';
import { breakConcentration, startConcentration } from '../../engine/magic/concentration.js';
import { createAura, replaceDomainAurasAtLocation } from '../../engine/magic/aura.js';
import { AuraRepository } from '../../storage/repos/aura.repo.js';
import { ConcentrationRepository } from '../../storage/repos/concentration.repo.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { getDb } from '../../storage/index.js';
import {
    findParticipant,
    requireLyrianRuleset,
    requireState,
    trackLyrianAction,
    type LyrianActionInput,
    type LyrianActionReport,
    type LyrianExecutionResult
} from './combat-lyrian-actions.js';

function parseDivineChosenFromBackground(background: string | undefined): string | undefined {
    if (!background) return undefined;
    const match = /\bDivine:\s*([^·\n]+)/i.exec(background);
    return match ? match[1]!.trim() : undefined;
}

/** "Upkeep: You must spend 1 mana at the start of your turn ..." → numeric costs. */
function parseUpkeepCosts(costText: string): { apCost?: number; rpCost?: number; manaCost?: number } {
    const costs: { apCost?: number; rpCost?: number; manaCost?: number } = {};
    const ap = /(\d+)\s*AP\b/i.exec(costText);
    const rp = /(\d+)\s*RP\b/i.exec(costText);
    const mana = /(\d+)\s*mana\b/i.exec(costText);
    if (ap) costs.apCost = Number.parseInt(ap[1], 10);
    if (rp) costs.rpCost = Number.parseInt(rp[1], 10);
    if (mana) costs.manaCost = Number.parseInt(mana[1], 10);
    return costs;
}

/**
 * Execute one Lyrian ability use against the live engine. Throws on a
 * rejected use (the router turns the throw into an isError response and the
 * unit of work rolls the call back — an invalid use deducts nothing).
 */
export function executeLyrianAbilityUse(
    engine: CombatEngine,
    input: LyrianActionInput
): LyrianExecutionResult {
    const state: CombatState = requireState(engine);
    requireLyrianRuleset(state, 'use_ability');
    const actor = findParticipant(state, input.actorId);

    const raw = input as { abilityName?: string; spellName?: string };
    const abilityQuery = (raw.abilityName ?? raw.spellName ?? '').trim();
    if (!abilityQuery) {
        throw new Error('use_ability requires abilityName (or spellName via the cast_spell alias)');
    }

    // --- Ability lookup (P7.1) + preset enemy abilities (BUG-09 / H3-10) ----
    // The Fort Caen bestiary's printed abilities (Regeneration, Isolated
    // Strike, Die for me, ...) live in LYRIAN_ENEMY_PRESETS, not the runtime
    // catalog — register them so getAbility/validate resolve them like any
    // other ability (idempotent; catalog-resolvable names keep the catalog).
    registerPresetEnemyAbilities();
    const abilityEntry = getAbility(abilityQuery);

    // --- Assessment ability detection (Lyrian v0.13.3 Analyze/Sense) --------
    const assessmentSpec = getAssessmentAbilitySpec(abilityEntry?.ability.slug ?? abilityQuery);

    // --- Attack intent (BUG-06 / H3-05) -------------------------------------
    // The attack spec is declared ONLY when the GM declared attack fields or
    // the ability's own text/keywords read as an attack. The old always-present
    // (even if all-undefined) attack object forced EVERY ability onto the
    // attack path — Stratagem: Lightning and Arcane Barrier "attacked" their
    // own targets and earned phantom defaulting warnings.
    const attackDeclared = input.attackType !== undefined
        || input.damageType !== undefined
        || input.attackCount !== undefined
        || input.isTwoHanded !== undefined;
    const attackIntent = attackDeclared || (!assessmentSpec && detectAttackIntent(abilityEntry));

    // --- Targets: declared ids win; else faction-aware defaults (H3-06) -----
    // Attacks default to the ENEMY side (no friendly fire); buffs/support
    // default to ALLIES — the actor included ("All allied units (including
    // yourself)" — Stratagem: Lightning; mirrors the aura.ts ally rule).
    // Assessment abilities default to enemy/range-filtered targets per canon.
    const declaredIds = input.targetIds ?? (input.targetId ? [input.targetId] : []);
    const isAllyOfActor = (participant: CombatParticipant) =>
        (participant.isEnemy ?? false) === (actor.isEnemy ?? false);
    const distanceBetweenFt = (
        a: { x: number; y: number } | undefined,
        b: { x: number; y: number } | undefined
    ): number | undefined => {
        if (!a || !b) return undefined;
        return Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 5;
    };
    const isVisibleEnemy = (participant: CombatParticipant) =>
        !isAllyOfActor(participant) && !(participant.isEnemy === true && participant.presenceConcealed === true);

    let targets: CombatParticipant[];
    if (declaredIds.length > 0) {
        targets = declaredIds.map(id => findParticipant(state, id));
    } else if (assessmentSpec) {
        if (assessmentSpec.targeting === 'single_enemy') {
            const visibleEnemies = state.participants.filter(p => isVisibleEnemy(p) && p.hp > 0);
            if (visibleEnemies.length === 1) {
                targets = visibleEnemies;
            } else {
                throw new Error(
                    `${assessmentSpec.name} requires targetId (${visibleEnemies.length === 0 ? 'no visible living enemies' : 'multiple enemies present'})`
                );
            }
        } else if (assessmentSpec.targeting === 'all_living_sight') {
            targets = state.participants.filter(p => isVisibleEnemy(p) && p.hp > 0);
        } else if (assessmentSpec.targeting === 'enemies_radius') {
            targets = state.participants.filter(p => {
                if (isAllyOfActor(p) || p.hp <= 0) return false;
                const dist = distanceBetweenFt(actor.position, p.position);
                return dist === undefined || assessmentSpec.maxRangeFt === undefined || dist <= assessmentSpec.maxRangeFt;
            });
        } else {
            // targets_radius (Scent of Blood: all targets within 120ft)
            targets = state.participants.filter(p => {
                if (p.id === actor.id || p.hp <= 0) return false;
                const dist = distanceBetweenFt(actor.position, p.position);
                return dist === undefined || assessmentSpec.maxRangeFt === undefined || dist <= assessmentSpec.maxRangeFt;
            });
        }
    } else {
        targets = attackIntent
            ? state.participants.filter(participant => !isAllyOfActor(participant))
            : state.participants.filter(isAllyOfActor);
    }

    // Range validation for single-target assessment abilities (before resource spend)
    if (assessmentSpec && assessmentSpec.targeting === 'single_enemy' && assessmentSpec.maxRangeFt !== undefined) {
        for (const target of targets) {
            const dist = distanceBetweenFt(actor.position, target.position);
            if (dist !== undefined && dist > assessmentSpec.maxRangeFt) {
                throw new Error(
                    `${assessmentSpec.name} reaches ${assessmentSpec.maxRangeFt}ft — ${target.name} is ${dist}ft away`
                );
            }
        }
    }

    const db = getDb();
    const concentrationRepo = new ConcentrationRepository(db);
    const characterRepo = new CharacterRepository(db);
    const auraRepo = new AuraRepository(db);

    // --- Active exclusivity state fed INTO the resolver (so the reported
    // replaces/replacesExclusive are accurate) ------------------------------
    const domainLocation = actor.position
        ? `${actor.position.x},${actor.position.y}`
        : actor.id;
    const activeDomainNames = auraRepo.findAll()
        .filter(aura => aura.effectKind === 'domain'
            && (aura.location ?? aura.ownerId) === domainLocation)
        .map(aura => aura.spellName);
    const activeExclusiveAbilities = [
        actor.activeStance,
        actor.activeSong,
        actor.activeTransformation,
        ...activeDomainNames
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    const activeConcentration = concentrationRepo.findByCharacterId(actor.id)?.activeSpell;

    // --- Resolve (P7.1-P7.3) -------------------------------------------------
    // The resolver keys the participant's Half Rapid record by ability slug;
    // halfRapidKey also names this ability's upkeep registration.
    const halfRapidKey = abilityEntry?.ability.slug ?? abilityQuery;
    const dice = engine.lyrianDice();
    // P6.9 (A3): the actor's condition aggregate — feeds the resolver input
    // AND the Prone surcharge flag ("All attacks without the Prone keyword
    // cost +1 AP and RP while Prone"; the validator applies the surcharge).
    const actorConditionModifiers = aggregateConditionModifiers(actor.lyrianConditions ?? []);
    const actorChar = characterRepo.findById(actor.id);
    const divineChosen = parseDivineChosenFromBackground(actorChar?.background);
    const resolution = resolveLyrianAbility({
        ability: abilityQuery,
        ap: actor.ap ?? 0,
        rp: actor.rp ?? 0,
        mana: actor.mana ?? 0,
        apToSpend: input.apToSpend,
        rpToSpend: input.rpToSpend,
        manaToSpend: input.manaToSpend,
        circuitReductionUsed: actor.circuitReductionUsed ?? false,
        usedAbilityFamilyKeysThisRound: actor.usedAbilitiesThisRound ?? [],
        targetId: targets[0]?.id,
        // The full Half Rapid record — the resolver updates this ability's
        // entry and returns the record whole (one shape everywhere).
        halfRapidUsedTargetsThisRound: actor.usedHalfRapidTargets ?? {},
        usedSecretArtThisEncounter: actor.usedSecretArtThisEncounter === true,
        usedMiracleThisEncounter: actor.usedMiracleThisEncounter === true,
        caster: {
            power: actor.mainStats?.power ?? 0,
            focus: actor.mainStats?.focus ?? 0,
            potencyBonus: input.potencyBonus,
            divineChosen,
            // P6.9 (H3-09): the actor's active conditions modify the attack
            // (Blinded accuracy, Sickened stats, ...) via the aggregate.
            conditionModifiers: actorConditionModifiers
        },
        // P6.9 (A3): the Prone surcharge on numeric ability costs — the
        // validator raises fixed AP/RP costs by 1 and warns.
        isProne: actorConditionModifiers.prone,
        overchargeAp: input.overchargeAp,
        overchargeMana: input.overchargeMana,
        reaction: input.defenderReaction,
        attack: attackDeclared ? {
            attackType: input.attackType,
            damageType: input.damageType,
            attackCount: input.attackCount,
            isTwoHandedMelee: input.isTwoHanded
        } : undefined,
        activeConcentration,
        activeExclusiveAbilities,
        targets: targets.map(target => ({
            id: target.id,
            name: target.name,
            defender: {
                evasion: target.evasion ?? 0,
                dodgeEvasion: target.dodgeEvasion ?? 0,
                guard: target.guard ?? 0,
                blockGuard: target.blockGuard ?? 0,
                hp: target.hp,
                tempHp: target.tempHp ?? 0,
                resistances: target.resistances,
                vulnerabilities: target.vulnerabilities,
                immunities: target.immunities,
                // P6.9 (H3-09): the target's active conditions modify this
                // attack (Stagger evasion, Sunder guard, Expose crit, Soaked).
                conditionModifiers: aggregateConditionModifiers(target.lyrianConditions ?? [])
            },
            toughness: target.mainStats?.toughness ?? 0
        })),
        seed: input.seed,
        rollD10: () => dice.rollDie(10),
        rollD20: dice.rollD20,
        rollDie: dice.rollDie
    });

    const abilityName = resolution.ability?.ability.name ?? abilityQuery;
    if (!resolution.valid) {
        // All-or-nothing: an invalid use deducts nothing and records nothing.
        throw new Error(
            `${abilityQuery}: ${resolution.errors.map(error => error.message).join(' | ')}` +
            (resolution.warnings.length > 0
                ? ` [warnings: ${resolution.warnings.join(' | ')}]`
                : '')
        );
    }

    const resources = resolution.resources!;
    const cooldown = resolution.cooldown!;
    const persistent = resolution.persistentEffects;

    // --- Apply resources + cooldown/cap trackers ------------------------------
    actor.ap = resources.apRemaining;
    actor.rp = resources.rpRemaining;
    actor.mana = resources.manaRemaining;
    actor.usedAbilitiesThisRound = cooldown.usedAbilityFamilyKeys;
    // The resolver's Half Rapid record carries every ability's pool — store
    // it whole (the engine resets it each round).
    actor.usedHalfRapidTargets = cooldown.usedHalfRapidTargets;
    actor.usedSecretArtThisEncounter = cooldown.usedSecretArtThisEncounter;
    actor.usedMiracleThisEncounter = cooldown.usedMiracleThisEncounter;
    actor.circuitReductionUsed = cooldown.circuitReductionUsed;

    // --- Progressive RP / Guard Reaction Gate for single-target attack abilities (RB L593) ---
    // If an attack ability hits a PC / allied NPC / Heroic / Boss target who has affordable RP
    // and no pre-declared reaction, freeze the exact roll & damage and pause BEFORE deducting HP!
    const singleAttack = (resolution.attacks?.length === 1 && targets.length === 1) ? resolution.attacks[0]! : undefined;
    const singleTarget = singleAttack ? targets[0]! : undefined;
    if (singleAttack && singleTarget) {
        const isStrategic = singleTarget.isEnemy === false || singleTarget.unitTier === 'heroic' || singleTarget.unitTier === 'boss';
        const trickAttack = actor.isHiding === true && resources.apSpent <= 2;
        const reactionRpCost = singleTarget.freeDefenseActive === true ? 0 : (trickAttack ? 2 : 1);
        const canAfford = singleTarget.freeDefenseActive === true || (singleTarget.rp ?? 0) >= reactionRpCost;
        const shouldPause =
            input.awaitReaction === true
            || (
                state.progressiveReactions !== false
                && input.skipReactionWindow !== true
                && input.defenderReaction === undefined
                && singleTarget.declaredDefense !== 'dodge'
                && singleTarget.declaredDefense !== 'block'
                && isStrategic
                && singleTarget.isDowned !== true
                && canAfford
                && singleAttack.attack.accuracy.hit
            );
        if (shouldPause) {
            const frozenAtk = singleAttack.attack;
            const atkType = (input.attackType ?? (frozenAtk.damageFormula.includes('4d6') || frozenAtk.damageFormula.includes('5d6') ? 'heavy' : 'light')) as 'light' | 'heavy' | 'precise';
            const atkDmgType = resolution.effectHints?.detectedDamageType ?? input.damageType ?? 'arcane';
            const kwFlags: Record<string, boolean | number | undefined> = {};
            for (const kr of resolution.keywordRules ?? []) {
                if (kr.slug === 'sure-hit') kwFlags.sureHit = true;
                else if (kr.slug === 'lock-on') kwFlags.lockOn = true;
                else if (kr.slug === 'lockstep') kwFlags.lockstep = true;
                else if (kr.slug === 'full-pierce') kwFlags.fullPierce = true;
                else if (kr.slug === 'half-pierce') kwFlags.halfPierce = true;
                else if (kr.slug === 'pinpoint') kwFlags.pinpoint = true;
                else if (kr.slug === 'block-crush') kwFlags.blockCrush = true;
                else if (kr.slug === 'crushing') kwFlags.crushing = true;
                else if (kr.slug === 'shieldbreaker') kwFlags.shieldbreaker = true;
                else if (kr.slug === 'expose') kwFlags.expose = 1;
            }
            const rollD20 = frozenAtk.accuracy.roll ?? 10;
            const frozenDice = [...frozenAtk.diceRolls];
            const makePreview = (rxn: 'dodge' | 'block' | 'none') => {
                let idx = 0;
                return resolveLyrianAttack({
                    attacker: {
                        power: actor.mainStats?.power ?? 0,
                        focus: actor.mainStats?.focus ?? 0,
                        attackType: atkType,
                        isTwoHandedMelee: input.isTwoHanded ?? false,
                        damageType: atkDmgType,
                        keywords: kwFlags as LyrianAttackKeywords,
                        conditionModifiers: actorConditionModifiers,
                    },
                    defender: {
                        evasion: singleTarget.evasion ?? 0,
                        dodgeEvasion: singleTarget.dodgeEvasion ?? 0,
                        guard: singleTarget.guard ?? 0,
                        blockGuard: singleTarget.blockGuard ?? 0,
                        hp: singleTarget.hp,
                        tempHp: singleTarget.tempHp ?? 0,
                        resistances: singleTarget.resistances,
                        vulnerabilities: singleTarget.vulnerabilities,
                        immunities: singleTarget.immunities,
                        conditionModifiers: aggregateConditionModifiers(singleTarget.lyrianConditions ?? []),
                    },
                    reaction: rxn,
                    rollD20: () => rollD20,
                    rollDie: (sides) => frozenDice[idx++] ?? dice.rollDie(sides),
                });
            };
            const pNone = makePreview('none');
            const pDodge = makePreview('dodge');
            const pBlock = makePreview('block');
            const pendingId = `ab-${state.round}-${(state.pendingAttacks?.length ?? 0) + 1}`;
            state.pendingAttacks = [
                ...(state.pendingAttacks ?? []),
                {
                    id: pendingId,
                    kind: 'ability_attack',
                    actionName: 'use_ability',
                    attackerId: actor.id,
                    attackerName: actor.name,
                    targetId: singleTarget.id,
                    targetName: singleTarget.name,
                    attackType: atkType,
                    isTwoHandedMelee: input.isTwoHanded ?? false,
                    damageType: atkDmgType,
                    keywords: kwFlags,
                    apSpent: resources.apSpent,
                    rpSpent: resources.rpSpent,
                    trickAttack,
                    reactionRpCost,
                    accuracyRoll: rollD20,
                    accuracyBonus: 0,
                    damageBonus: 0,
                    attackerPower: actor.mainStats?.power ?? 0,
                    attackerFocus: actor.mainStats?.focus ?? 0,
                    damageDice: frozenDice,
                    rawDamageTotal: frozenAtk.rolledDamage,
                    damageFormula: frozenAtk.damageFormula,
                    effectiveEvasion: singleTarget.evasion ?? 0,
                    dodgeEvasion: singleTarget.dodgeEvasion ?? 0,
                    effectiveGuard: singleTarget.guard ?? 0,
                    blockGuard: singleTarget.blockGuard ?? 0,
                    inFullCover: false,
                    coverCanon: null,
                    defenderDr: 0,
                    defenderDrNote: null,
                    targetWasDowned: false,
                    meleeOpportunityAttackers: [],
                    hitIfNoReaction: pNone.accuracy.hit,
                    hitIfDodge: pDodge.accuracy.hit,
                    criticalIfNoReaction: pNone.critical,
                    createdAtRound: state.round,
                    abilityMeta: { abilityName, familyKey: resolution.familyKey, manaSpent: resources.manaSpent },
                },
            ];
            let lostHiding = false;
            if (actor.isHiding === true && (resolution.effectHints?.breaksHiding ?? true)) {
                actor.isHiding = false;
                lostHiding = true;
            }
            const reactionOptions = [
                { reaction: 'dodge', rpCost: reactionRpCost, dodgeEvasion: singleTarget.dodgeEvasion ?? 0, wouldHit: pDodge.accuracy.hit, projectedHpLoss: pDodge.hpLost },
                { reaction: 'block', rpCost: reactionRpCost, blockGuard: singleTarget.blockGuard ?? 0, wouldHit: true, projectedHpLoss: pBlock.hpLost },
                { reaction: 'none', rpCost: 0, wouldHit: pNone.accuracy.hit, projectedHpLoss: pNone.hpLost },
            ];
            const report: LyrianActionReport = {
                lyrianAction: true,
                action: 'use_ability',
                success: true,
                pendingReaction: true,
                pendingAttackId: pendingId,
                ability: abilityName,
                apSpent: resources.apSpent,
                rpSpent: resources.rpSpent,
                manaSpent: resources.manaSpent,
                trickAttack,
                lostHiding,
                reactionRpCost,
                rawDamageTotal: frozenAtk.rolledDamage,
                damageFormula: frozenAtk.damageFormula,
                reactionOptions,
                keywordRules: resolution.keywordRules,
                effectHints: resolution.effectHints,
                message: `⏸️ Awaiting ${singleTarget.name}'s reaction to ${actor.name}'s ${abilityName} (${frozenAtk.rolledDamage} raw ${atkDmgType} damage)`,
                effect: `STOP — ask ${singleTarget.name} before applying damage! Dodge (${reactionRpCost} RP), Block (${reactionRpCost} RP), or Do Nothing (0 RP).`,
            };
            const output =
                `> ⏸️ **STOP — WAIT FOR ${singleTarget.name.toUpperCase()}'S REACTION (${abilityName})**\n`
                + `> ${actor.name} used **${abilityName}** (${atkDmgType}) against **${singleTarget.name}**.\n`
                + `> Incoming Raw Damage: **${frozenAtk.rolledDamage}** (${frozenAtk.damageFormula})${frozenAtk.critical ? ' (**CRITICAL HIT** unless Blocked!)' : ''}\n`
                + `> Pending Attack ID: \`${pendingId}\` — resolve via \`dodge\`, \`block\`, \`defenderReaction: "none"\`, or \`cancelPendingAttack: true\`.`;
            return {
                report,
                result: {
                    type: 'attack',
                    success: true,
                    actor: { id: actor.id, name: actor.name },
                    target: { id: singleTarget.id, name: singleTarget.name, hpBefore: singleTarget.hp, hpAfter: singleTarget.hp, maxHp: singleTarget.maxHp },
                    defeated: false,
                    damage: 0,
                    message: report.message,
                    detailedBreakdown: output,
                },
                output,
            };
        }
    }

    // --- Apply attacks (HP + Expose crit consumption + Downed transitions) ---
    const exposeRemovedFrom: string[] = [];
    for (const entry of resolution.attacks ?? []) {
        const target = targets.find(candidate => candidate.id === entry.targetId);
        if (!target) continue;
        const attack = entry.attack;
        if (attack.pools.temp) {
            target.tempHp = Math.max(0, (target.tempHp ?? 0) - attack.pools.temp.absorbed);
        }
        target.hp = attack.hpAfter;
        // Canon: "Expose is removed once the target is critically hit (regardless of if they defend or not)."
        if (attack.critical && (target.lyrianConditions ?? []).some(c => c.id === 'expose')) {
            const removed = removeLyrianCondition(target.lyrianConditions ?? [], 'expose');
            if (removed.removed) {
                target.lyrianConditions = removed.conditions;
                exposeRemovedFrom.push(target.name);
            }
        }
        if (attack.downed) {
            engine.applyLyrianDownedTransitions(target.id);
            // P7.4 (A2): "When a character gets Downed, they lose
            // Concentration." — same break the combat-action attack seam
            // applies (concentration_manage check_auto stays manual).
            breakConcentration(
                { characterId: target.id, reason: 'downed' },
                concentrationRepo,
                characterRepo
            );
        }
        target.attackedSinceLastTurn = true;
        try {
            if (characterRepo.findById(target.id)) {
                characterRepo.update(target.id, { hp: target.hp });
            }
        } catch {
            // Non-DB participants (mounts, tokens) have no character row.
        }
    }

    // Canon: "You lose Hiding if you move, attack or use any other ability that does not have the Stealth keyword."
    let lostHiding = false;
    if (actor.isHiding === true && (resolution.effectHints?.breaksHiding ?? true)) {
        actor.isHiding = false;
        lostHiding = true;
    }

    // --- Lyrian v0.13.3 Stat Assessment & Reveal Effects ---------------------
    const assessmentResults: Array<Record<string, unknown>> = [];
    const assessmentLines: string[] = [];
    if (assessmentSpec) {
        for (const target of targets) {
            if (assessmentSpec.bloodiedCheckOnly) {
                const belowHalfHp = target.hp > 0 && target.hp < target.maxHp / 2;
                assessmentResults.push({
                    targetId: target.id,
                    targetName: target.name,
                    belowHalfHp,
                    revealsHpPercent: false
                });
                if (belowHalfHp) {
                    assessmentLines.push(`${target.name}: below half HP (<50%, exact % not revealed)`);
                }
                continue;
            }

            const entry: Record<string, unknown> = {
                targetId: target.id,
                targetName: target.name
            };
            const parts: string[] = [];
            let revealPatch = { ...assessmentSpec.reveals };

            if (assessmentSpec.checksSpiritCore) {
                const targetChar = characterRepo.findById(target.id);
                const strength = evaluateSpiritualReadingStrength({
                    actorSpiritCore: actorChar?.spiritCore,
                    targetSpiritCore: targetChar?.spiritCore,
                    targetUnitTier: target.unitTier,
                    presenceConcealed: target.presenceConcealed === true
                });
                entry.strengthReading = strength.reading;
                entry.spiritCoreConcealed = strength.concealed;
                if (strength.spiritCore !== undefined) entry.spiritCore = strength.spiritCore;
                parts.push(
                    strength.spiritCore !== undefined
                        ? `Aura: ${strength.reading} (SC ${strength.spiritCore})`
                        : `Aura: ${strength.reading}`
                );
                if (strength.concealed) {
                    revealPatch = { ...revealPatch, unitTier: false };
                }
            }

            target.assessedInfo = mergeAssessedInfo(target.assessedInfo, revealPatch, abilityName);
            entry.assessedInfo = target.assessedInfo;

            if (revealPatch.hp) {
                const hpPercent = computeResourcePercent(target.hp, target.maxHp);
                entry.hpPercent = hpPercent;
                parts.push(`HP ~${hpPercent}% (health bar enabled)`);
            }
            if (revealPatch.rp) {
                const rpPercent = computeResourcePercent(target.rp ?? 0, target.maxRp ?? 0);
                entry.rpPercent = rpPercent;
                parts.push(`RP ~${rpPercent}%`);
            }
            if (revealPatch.mana) {
                const manaPercent = computeResourcePercent(target.mana ?? 0, target.maxMana ?? 0);
                entry.manaPercent = manaPercent;
                parts.push(`Mana ~${manaPercent}%`);
            }
            if (revealPatch.weaknesses) {
                const resistances = target.resistances ?? [];
                const vulnerabilities = target.vulnerabilities ?? [];
                const immunities = target.immunities ?? [];
                entry.resistances = resistances;
                entry.vulnerabilities = vulnerabilities;
                entry.immunities = immunities;
                const modSummary = [
                    vulnerabilities.length > 0 ? `Weak: ${vulnerabilities.join(', ')}` : null,
                    resistances.length > 0 ? `Resist: ${resistances.join(', ')}` : null,
                    immunities.length > 0 ? `Immune: ${immunities.join(', ')}` : null
                ].filter(Boolean);
                parts.push(modSummary.length > 0 ? modSummary.join('; ') : 'No damage weaknesses/resistances');
            }
            if (revealPatch.destructibleParts) {
                entry.destructiblePartsRevealed = true;
                parts.push('Destructible parts assessed');
            }
            if (assessmentSpec.inflictsExpose !== undefined) {
                const applied = applyLyrianCondition(target.lyrianConditions ?? [], {
                    id: 'expose',
                    value: assessmentSpec.inflictsExpose,
                    sourceId: actor.id
                });
                target.lyrianConditions = applied.conditions;
                entry.exposeApplied = assessmentSpec.inflictsExpose;
                parts.push(`Inflicted Expose(${assessmentSpec.inflictsExpose})`);
            }
            if (assessmentSpec.detectsHidden && target.isHiding === true) {
                target.isHiding = false;
                entry.detectedHidden = true;
                parts.push('Detected from Hiding');
            }

            assessmentResults.push(entry);
            assessmentLines.push(`${target.name}: ${parts.join(' · ')}`);
        }
        if (assessmentSpec.bloodiedCheckOnly && assessmentLines.length === 0) {
            assessmentLines.push('No targets within range are below half HP');
        }
    }

    // --- Persistent effects ----------------------------------------------------
    const registered: string[] = [];
    if (persistent?.upkeep) {
        const costs = parseUpkeepCosts(persistent.upkeep.cost);
        actor.activeUpkeeps = [
            ...(actor.activeUpkeeps ?? []),
            { id: `ability:${halfRapidKey}`, name: abilityName, ...costs }
        ];
        registered.push(
            `Upkeep: ${abilityName}` +
            (persistent.upkeep.cost ? ` (${persistent.upkeep.cost})` : ' (no cost text found — GM pays by hand)')
        );
    }
    if (persistent?.concentration) {
        startConcentration(
            actor.id,
            abilityName,
            0,
            state.round,
            undefined,
            targets.map(target => target.id),
            concentrationRepo,
            characterRepo
        );
        registered.push(
            `Concentration: ${abilityName}` +
            (persistent.concentration.replaces
                ? ` (replaces ${persistent.concentration.replaces} — the single slot, dropped for 0 AP)`
                : ' (takes the single Concentration slot)')
        );
    }
    for (const slot of persistent?.exclusivity ?? []) {
        if (slot.category === 'stance') {
            actor.activeStance = abilityName;
            registered.push(`Stance: ${abilityName}` +
                (slot.replaces.length > 0 ? ` (replaces ${slot.replaces.join(', ')})` : ''));
        } else if (slot.category === 'song') {
            actor.activeSong = abilityName;
            registered.push(`Song: ${abilityName}` +
                (slot.replaces.length > 0 ? ` (replaces ${slot.replaces.join(', ')})` : ''));
        } else if (slot.category === 'transformation') {
            actor.activeTransformation = abilityName;
            registered.push(`Transformation: ${abilityName}` +
                (slot.replaces.length > 0 ? ` (replaces ${slot.replaces.join(', ')})` : ''));
        } else if (slot.category === 'domain') {
            const replaced = replaceDomainAurasAtLocation(domainLocation, auraRepo);
            createAura({
                ownerId: actor.id,
                spellName: abilityName,
                spellLevel: 0,
                radius: 1,
                affectsAllies: false,
                affectsEnemies: false,
                affectsSelf: true,
                effects: [],
                currentRound: state.round,
                requiresConcentration: false,
                effectKind: 'domain',
                location: domainLocation
            }, auraRepo);
            registered.push(`Domain: ${abilityName} at location ${domainLocation}` +
                (replaced.length > 0 ? ` (replaces ${replaced.map(aura => aura.spellName).join(', ')})` : ''));
        }
    }

    trackLyrianAction(actor, 'use_ability');

    // --- Report -------------------------------------------------------------------
    const outcomeParts: string[] = [];
    for (const line of assessmentLines) {
        outcomeParts.push(line);
    }
    for (const entry of resolution.attacks ?? []) {
        outcomeParts.push(
            `${entry.targetName ?? entry.targetId}: ` +
            `${entry.attack.accuracy.hit ? 'HIT' : 'MISS'}` +
            `${entry.attack.critical ? ' (CRIT)' : ''}, ${entry.attack.hpLost} damage ` +
            `(${entry.attack.hpBefore} → ${entry.attack.hpAfter} HP)`
        );
    }
    for (const entry of resolution.saves ?? []) {
        outcomeParts.push(
            `${entry.targetName ?? entry.targetId}: save ` +
            `2d10(${entry.save.dice.join('+')})=${entry.save.diceTotal} + ${entry.save.targetBonus} ` +
            `= ${entry.save.saveTotal} vs Potency ${entry.save.potency} — ` +
            `${entry.save.succeeded ? 'SUCCESS' : 'FAILURE'} (effect: ${entry.save.effect})`
        );
    }
    const costSummary =
        `Costs: ${resources.apSpent} AP, ${resources.rpSpent} RP, ${resources.manaSpent} Mana spent ` +
        `(AP ${actor.ap ?? 0}, RP ${actor.rp ?? 0}, Mana ${actor.mana ?? 0} remaining)`;

    const report: LyrianActionReport = {
        lyrianAction: true,
        action: 'use_ability',
        success: true,
        apSpent: resources.apSpent,
        rpSpent: resources.rpSpent,
        manaSpent: resources.manaSpent,
        ability: abilityName,
        familyKey: resolution.familyKey,
        resources,
        cooldown,
        potency: resolution.potency,
        saves: (resolution.saves ?? []).map(entry => ({
            targetId: entry.targetId,
            targetName: entry.targetName,
            potency: entry.save.potency,
            dice: entry.save.dice,
            diceTotal: entry.save.diceTotal,
            targetBonus: entry.save.targetBonus,
            saveTotal: entry.save.saveTotal,
            margin: entry.save.margin,
            succeeded: entry.save.succeeded,
            effect: entry.save.effect
        })),
        attacks: (resolution.attacks ?? []).map(entry => ({
            targetId: entry.targetId,
            targetName: entry.targetName,
            attackIndex: entry.attackIndex,
            hit: entry.attack.accuracy.hit,
            critical: entry.attack.critical,
            damageFormula: entry.attack.damageFormula,
            hpLost: entry.attack.hpLost,
            hpBefore: entry.attack.hpBefore,
            hpAfter: entry.attack.hpAfter
        })),
        targeting: resolution.targeting,
        targetIds: targets.map(target => target.id),
        ...(assessmentResults.length > 0 ? { assessments: assessmentResults } : {}),
        persistentEffects: persistent,
        registeredEffects: registered,
        keywordRules: resolution.keywordRules,
        effectHints: resolution.effectHints,
        lostHiding,
        exposeRemovedFrom,
        warnings: resolution.warnings,
        message: `${actor.name} uses ${abilityName}` +
            (outcomeParts.length > 0 ? ` — ${outcomeParts.join('; ')}` : '') +
            (lostHiding ? ' (Hiding broken)' : ''),
        effect: [
            ...outcomeParts,
            ...registered,
            ...(lostHiding ? ['Hiding broken (non-Stealth ability)'] : []),
            ...(exposeRemovedFrom.length > 0 ? [`Expose consumed on crit: ${exposeRemovedFrom.join(', ')}`] : []),
            costSummary
        ].join(' | ')
    };

    let output = `🔮 LYRIAN ABILITY — ${actor.name} uses ${abilityName}\n`;
    if (resolution.familyKey) {
        output += `Upgrade family: ${resolution.familyKey} (once per round — upgraded abilities count as the same ability)\n`;
    }
    output += `Targets: ${targets.map(target => `${target.name} (${target.id})`).join(', ') || '(none)'}\n`;
    output += resolution.breakdown.map(line => `  • ${line}`).join('\n') + '\n';
    if ((resolution.keywordRules ?? []).length > 0) {
        output += `Keywords:\n` + resolution.keywordRules!.map(k => `  [${k.name}] ${k.description}`).join('\n') + '\n';
    }
    const hints = resolution.effectHints;
    if (hints && (hints.healingFormula || hints.tempHpFormula || hints.mentionedConditions.length > 0)) {
        const hintParts: string[] = [];
        if (hints.healingFormula) hintParts.push(`Healing: ${hints.healingFormula}`);
        if (hints.tempHpFormula) hintParts.push(`Temp HP: ${hints.tempHpFormula}`);
        if (hints.mentionedConditions.length > 0) hintParts.push(`Conditions: ${hints.mentionedConditions.join(', ')}`);
        output += `Effect Hints: ${hintParts.join(' · ')}\n`;
    }
    if (assessmentLines.length > 0) {
        output += `Assessment:\n` + assessmentLines.map(line => `  🔍 ${line}`).join('\n') + '\n';
    }
    if (lostHiding) output += `  ↳ Hiding broken (ability lacks Stealth keyword)\n`;
    if (exposeRemovedFrom.length > 0) output += `  ↳ Expose consumed on critical hit: ${exposeRemovedFrom.join(', ')}\n`;
    if (resolution.warnings.length > 0) {
        output += `⚠️ ${resolution.warnings.join('\n⚠️ ')}\n`;
    }
    for (const line of registered) output += `  ↳ ${line}\n`;
    output += costSummary;

    const firstAttack = resolution.attacks?.[0];
    const firstTarget = targets[0];
    const result: CombatActionResult = {
        type: 'attack',
        success: true,
        actor: { id: actor.id, name: actor.name },
        target: firstTarget
            ? {
                id: firstTarget.id, name: firstTarget.name,
                hpBefore: firstAttack?.attack.hpBefore ?? firstTarget.hp,
                hpAfter: firstTarget.hp, maxHp: firstTarget.maxHp
            }
            : { id: actor.id, name: actor.name, hpBefore: actor.hp, hpAfter: actor.hp, maxHp: actor.maxHp },
        defeated: firstTarget ? firstTarget.hp <= 0 : false,
        damage: firstAttack?.attack.hpLost,
        message: report.message,
        detailedBreakdown: output
    };

    return { report, result, output };
}