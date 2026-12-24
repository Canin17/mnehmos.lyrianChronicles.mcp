/**
 * Consolidated travel_manage tool
 * Replaces: travel_to_location, loot_encounter, rest_party
 * 3 tools → 1 tool with 4 actions (travel_stealthily added in P9.4)
 */

import { z } from 'zod';
import seedrandom from 'seedrandom';
import { matchAction, isGuidingError } from '../../utils/fuzzy-enum.js';
import { RichFormatter } from '../utils/formatter.js';
import { getDb } from '../../storage/index.js';
import { CharacterRepository } from '../../storage/repos/character.repo.js';
import { PartyRepository } from '../../storage/repos/party.repo.js';
import { CorpseRepository } from '../../storage/repos/corpse.repo.js';
import { InventoryRepository } from '../../storage/repos/inventory.repo.js';
import { ItemRepository } from '../../storage/repos/item.repo.js';
import { SpatialRepository } from '../../storage/repos/spatial.repo.js';
import { PoiRepository } from '../../storage/repos/poi.repo.js';
import type { SessionContext } from '../types.js';
import { restoreAllSpellSlots, getSpellcastingConfig } from '../../engine/magic/spell-validator.js';
// P9.4: Lyrian stealthy travel (rulebook §Traveling Stealthily, L1486-1494)
import {
    resolvePartyStealthCheck,
    resolveSocialSkillCheck
} from '../../engine/social/stealth-perception.js';
import { LYRIAN_STARVATION_TRAVEL_SPEED_PENALTY } from '../../engine/lyrian/sustenance.js';

export interface McpResponse {
    content: Array<{ type: 'text'; text: string }>;
}

const ACTIONS = ['travel', 'loot', 'rest', 'travel_stealthily'] as const;

type TravelAction = typeof ACTIONS[number];

// Alias map for fuzzy action matching
const ALIASES: Record<string, TravelAction> = {
    'move': 'travel',
    'goto': 'travel',
    'travel_to': 'travel',
    'go_to': 'travel',
    'travel_to_location': 'travel',
    'loot_encounter': 'loot',
    'loot_all': 'loot',
    'collect': 'loot',
    'gather_loot': 'loot',
    'rest_party': 'rest',
    'long_rest': 'rest',
    'short_rest': 'rest',
    'camp': 'rest',
    'stealth_travel': 'travel_stealthily',
    'sneak': 'travel_stealthily',
    'move_stealthily': 'travel_stealthily'
};

function ensureDb() {
    const db = getDb();
    return {
        db,
        charRepo: new CharacterRepository(db),
        partyRepo: new PartyRepository(db),
        corpseRepo: new CorpseRepository(db),
        inventoryRepo: new InventoryRepository(db),
        itemRepo: new ItemRepository(db),
        spatialRepo: new SpatialRepository(db),
        poiRepo: new PoiRepository(db)
    };
}

// Input schema
const TravelManageInputSchema = z.object({
    action: z.string().describe('Action: travel, loot, rest, travel_stealthily'),

    // travel fields
    partyId: z.string().optional().describe('Party ID'),
    poiId: z.string().optional().describe('POI ID destination'),
    enterLocation: z.boolean().optional().default(false).describe('Enter POI room network'),
    autoDiscover: z.boolean().optional().default(false).describe('Skip discovery check'),
    discoveringCharacterId: z.string().optional().describe('Character making discovery check'),

    // P9.4: stealthy travel fields (§Traveling Stealthily, L1486-1494)
    stealth: z.boolean().optional().describe('Move stealthily: half speed + group Stealth check'),
    observerIds: z.array(z.string()).optional().describe('Character IDs of observers trying to spot the party (NPCs use passive Perception 10 + bonus)'),
    scoutId: z.string().optional().describe('Party member traveling separately as a scout (rolls Stealth individually)'),
    scoutDistanceFeet: z.number().int().positive().optional().describe('Scout separation distance in feet (canonical minimum: 300ft outside urban areas)'),
    seed: z.string().optional().describe('Deterministic seed for the stealth rolls'),

    // loot fields
    encounterId: z.string().optional().describe('Encounter ID to loot'),
    looterId: z.string().optional().describe('Character ID to receive loot'),
    distributeEvenly: z.boolean().optional().default(false).describe('Distribute among party'),
    includeItems: z.boolean().optional().default(true).describe('Include equipment'),
    includeCurrency: z.boolean().optional().default(true).describe('Include Clim'),
    includeHarvestable: z.boolean().optional().default(false).describe('Auto-harvest resources'),

    // rest fields
    restType: z.enum(['long', 'short']).optional().default('long').describe('Type of rest')
});

type TravelManageInput = z.infer<typeof TravelManageInputSchema>;

const TravelManageActionSchemas = {
    travel: {
        schema: TravelManageInputSchema.extend({
            action: z.literal('travel'),
            partyId: z.string().describe('Party ID'),
            poiId: z.string().describe('POI ID destination')
        }),
        aliases: ['move', 'goto', 'travel_to', 'go_to', 'travel_to_location'],
        description: 'Move a party to a POI destination'
    },
    loot: {
        schema: TravelManageInputSchema.extend({
            action: z.literal('loot'),
            encounterId: z.string().describe('Encounter ID to loot')
        }).refine(args => Boolean(args.looterId || args.partyId), {
            message: 'loot requires either looterId or partyId',
            path: ['looterId']
        }),
        aliases: ['loot_encounter', 'loot_all', 'collect', 'gather_loot'],
        description: 'Collect loot from an encounter; provide looterId or partyId'
    },
    rest: {
        schema: TravelManageInputSchema.extend({
            action: z.literal('rest'),
            partyId: z.string().describe('Party ID')
        }),
        aliases: ['rest_party', 'long_rest', 'short_rest', 'camp'],
        description: 'Rest the party'
    },
    travel_stealthily: {
        schema: TravelManageInputSchema.extend({
            action: z.literal('travel_stealthily'),
            partyId: z.string().describe('Party ID'),
            poiId: z.string().optional().describe('Optional POI ID destination')
        }),
        aliases: ['stealth_travel', 'sneak', 'move_stealthily'],
        description: 'Stealthy travel: half speed (starvation -25% more), group Stealth check (average of highest & lowest, rounded down) vs observer Perception (NPCs: passive 10 + bonus); optional scout separation (canonical 300ft)'
    }
};

// Action handlers

/**
 * Canon (§Traveling Stealthily, L1486-1494):
 * - "a group moves at half speed" → stealthSpeedMultiplier = 0.5
 * - §Starvation (L1522): "travel speed is decreased by 25%" at any
 *   starvation level (P9.2 sustenance constant) → additional ×0.75
 * - "you take the average of the highest and lowest check and use that as
 *   your group's stealth" (rounded down — general rules)
 * - "For NPC's, it's recommended to just use 10 + Perception bonus"
 * - "If no perception check beats the other party's stealth, they are
 *   surprised."
 * - Scout: "staying a far enough distance away from the party (300ft+ when
 *   traveling outside, may be less when traveling in an urban area)...
 *   roll their stealth individually... separate from the main group should
 *   a fight break out."
 */
const LYRIAN_SCOUT_SEPARATION_FT = 300;

interface StealthyTravelReport {
    speed: {
        baseSpeedMultiplier: number;
        stealthSpeedMultiplier: number;
        starvationPenaltyApplied: boolean;
        starvingMembers: string[];
        starvationSpeedMultiplier: number;
        effectiveSpeedMultiplier: number;
        travelTimeMultiplier: number;
    };
    stealth: {
        members: Array<{
            characterId: string;
            name: string;
            roll: number;
            modifier: number;
            total: number;
        }>;
        partyStealth: number;
        observers: Array<{
            characterId: string;
            name: string;
            passive: boolean;
            perceptionTotal: number;
            spotted: boolean;
        }>;
        surprised: boolean;
    };
    scout: {
        scoutId: string;
        scoutName: string;
        distanceFeet: number | null;
        canonicalMinimumFt: number;
        meetsCanonicalSeparation: boolean | null;
        rollsIndividually: boolean;
        individualStealthTotal: number;
        note: string;
    } | null;
}

function computeStealthySpeed(memberChars: Array<{ name: string; starvationLevel?: number }>) {
    const starving = memberChars.filter(c => (c.starvationLevel ?? 0) > 0);
    const starvationApplied = starving.length > 0;
    // "When traveling stealthily, a group moves at half speed." (L1488)
    const stealthMultiplier = 0.5;
    // "When you have a level of starvation... travel speed is decreased by
    // 25%." (L1522)
    const starvationMultiplier = starvationApplied ? 1 - LYRIAN_STARVATION_TRAVEL_SPEED_PENALTY : 1;
    const effective = stealthMultiplier * starvationMultiplier;
    return {
        baseSpeedMultiplier: 1,
        stealthSpeedMultiplier: stealthMultiplier,
        starvationPenaltyApplied: starvationApplied,
        starvingMembers: starving.map(c => c.name),
        starvationSpeedMultiplier: starvationMultiplier,
        effectiveSpeedMultiplier: effective,
        travelTimeMultiplier: Math.round((1 / effective) * 100) / 100
    };
}

function computeStealthyTravel(
    party: { members?: Array<{ characterId: string }> },
    input: TravelManageInput,
    charRepo: CharacterRepository
): { error: true; message: string } | { report: StealthyTravelReport } {
    const memberChars = (party.members ?? [])
        .map(m => charRepo.findById(m.characterId))
        .filter((c): c is NonNullable<typeof c> => c !== null);

    // Scout separation — the scout travels separately and "rolls their
    // stealth individually", so they leave the group average.
    let scout: StealthyTravelReport['scout'] = null;
    let groupChars = memberChars;
    if (input.scoutId) {
        const scoutChar = memberChars.find(c => c.id === input.scoutId);
        if (!scoutChar) {
            return {
                error: true,
                message: `Scout ${input.scoutId} is not a member of the party`
            };
        }
        const distance = input.scoutDistanceFeet ?? null;
        const individual = resolveSocialSkillCheck(scoutChar, 'stealth', {
            dc: 0,
            seed: input.seed ? `${input.seed}:scout` : undefined
        });
        scout = {
            scoutId: scoutChar.id,
            scoutName: scoutChar.name,
            distanceFeet: distance,
            canonicalMinimumFt: LYRIAN_SCOUT_SEPARATION_FT,
            meetsCanonicalSeparation: distance !== null ? distance >= LYRIAN_SCOUT_SEPARATION_FT : null,
            rollsIndividually: true,
            individualStealthTotal: individual.total,
            note: 'A separate scout "rolls their stealth individually" and is "separate from the main group should a fight break out" (§Traveling Stealthily).'
        };
        groupChars = memberChars.filter(c => c.id !== input.scoutId);
    }

    const observers = (input.observerIds ?? [])
        .map(id => charRepo.findById(id))
        .filter((c): c is NonNullable<typeof c> => c !== null);

    const stealth = resolvePartyStealthCheck(groupChars, observers, {
        seed: input.seed
    });

    return {
        report: {
            speed: computeStealthySpeed(memberChars),
            stealth: {
                members: stealth.members.map((m, i) => ({
                    characterId: m.characterId,
                    name: groupChars[i]?.name ?? m.characterId,
                    roll: m.check.roll,
                    modifier: m.check.total - m.check.roll,
                    total: m.check.total
                })),
                partyStealth: stealth.partyStealth,
                observers: stealth.observers.map((o, i) => ({
                    characterId: o.characterId,
                    name: observers[i]?.name ?? o.characterId,
                    passive: o.passive,
                    perceptionTotal: o.perceptionTotal,
                    spotted: o.spotted
                })),
                surprised: stealth.surprised
            },
            scout
        }
    };
}

async function handleTravel(input: TravelManageInput, _ctx: SessionContext, actionType: TravelAction = 'travel'): Promise<McpResponse> {
    const stealthy = input.stealth === true || actionType === 'travel_stealthily';

    if (!input.partyId || (!input.poiId && !stealthy)) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('travel requires partyId and poiId') +
                    RichFormatter.embedJson({ error: true, message: 'partyId and poiId required' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    const { partyRepo, charRepo, spatialRepo, poiRepo } = ensureDb();

    // Get party
    const party = partyRepo.getPartyWithMembers(input.partyId);
    if (!party) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Party not found: ${input.partyId}`) +
                    RichFormatter.embedJson({ error: true, message: 'Party not found' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    // P9.4: stealthy travel resolution (pure — rolls + speed math, no state)
    let stealthyTravel: StealthyTravelReport | null = null;
    if (stealthy) {
        const computed = computeStealthyTravel(party, input, charRepo);
        if ('error' in computed) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(computed.message) +
                        RichFormatter.embedJson({ error: true, message: computed.message }, 'TRAVEL_MANAGE')
                }]
            };
        }
        stealthyTravel = computed.report;
    }

    const formatStealthySection = (): string => {
        if (!stealthyTravel) return '';
        let out = RichFormatter.section('Stealthy Travel');
        const s = stealthyTravel.speed;
        out += `Speed: ×${s.effectiveSpeedMultiplier} (stealth ×${s.stealthSpeedMultiplier}${s.starvationPenaltyApplied ? ` × starvation ×${s.starvationSpeedMultiplier} (${s.starvingMembers.join(', ')})` : ''}) — travel time ×${s.travelTimeMultiplier}\n`;
        out += `Party Stealth: ${stealthyTravel.stealth.partyStealth} (average of highest & lowest check, rounded down)\n`;
        for (const observer of stealthyTravel.stealth.observers) {
            out += `Observer ${observer.name}: ${observer.passive ? 'passive ' : ''}Perception ${observer.perceptionTotal} — ${observer.spotted ? 'SPOTTED the party' : 'failed to spot'}\n`;
        }
        if (stealthyTravel.stealth.observers.length > 0) {
            out += stealthyTravel.stealth.surprised
                ? '*No observer beat the party\'s stealth — they are surprised.*\n'
                : '*At least one observer spotted the party.*\n';
        }
        if (stealthyTravel.scout) {
            const sc = stealthyTravel.scout;
            out += `Scout ${sc.scoutName}: ${sc.distanceFeet ?? '?'}ft separation (canonical minimum ${sc.canonicalMinimumFt}ft — ${sc.meetsCanonicalSeparation === null ? 'distance not declared' : sc.meetsCanonicalSeparation ? 'meets canonical separation' : 'BELOW canonical separation'}), individual Stealth total ${sc.individualStealthTotal}\n`;
        }
        return out;
    };

    // Stealth-only resolution (no destination declared)
    if (!input.poiId) {
        let output = RichFormatter.header('Stealthy Travel Resolved', '🥷');
        output += RichFormatter.keyValue({
            'Party': party.name,
            'Mode': 'stealthy'
        });
        output += formatStealthySection();

        const result = {
            success: true,
            actionType,
            partyId: input.partyId,
            partyName: party.name,
            stealthyTravel,
            message: 'Stealthy travel resolved'
        };
        output += RichFormatter.embedJson(result, 'TRAVEL_MANAGE');
        return { content: [{ type: 'text', text: output }] };
    }

    // Get POI
    const poi = poiRepo.getById(input.poiId);

    if (!poi) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`POI not found: ${input.poiId}`) +
                    RichFormatter.embedJson({ error: true, message: 'POI not found' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    // Check discovery state
    let discovered = poi.discoveryState !== 'unknown';
    let discoveryRoll: number | null = null;

    if (!discovered && !input.autoDiscover) {
        // Roll perception check
        const discoverer = input.discoveringCharacterId
            ? party.members?.find(m => m.character.id === input.discoveringCharacterId)?.character
            : party.members?.find(m => m.role === 'leader')?.character || party.members?.[0]?.character;

        if (discoverer) {
            const wisBonus = Math.floor(((discoverer.stats?.wis || 10) - 10) / 2);
            const discoveryRng = input.seed ? seedrandom(input.seed) : Math.random;
            discoveryRoll = Math.floor(discoveryRng() * 20) + 1 + wisBonus;
            const dc = poi.discoveryDc || 15;
            discovered = discoveryRoll >= dc;
        }
    } else if (input.autoDiscover) {
        discovered = true;
    }

    if (!discovered) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Failed to discover location (rolled ${discoveryRoll})`) +
                    RichFormatter.embedJson({
                        error: true,
                        message: 'Discovery failed',
                        discoveryRoll,
                        discovered: false
                    }, 'TRAVEL_MANAGE')
            }]
        };
    }

    // Update POI discovery state
    if (poi.discoveryState === 'unknown' || poi.discoveryState === 'rumored') {
        poiRepo.markDiscovered(input.poiId);
    }

    // Update party position through the canonical repository/schema.
    partyRepo.update(input.partyId, {
        currentLocation: poi.name,
        currentPOI: poi.id,
        positionX: poi.x,
        positionY: poi.y
    });

    // Enter location if requested
    let enteredRoom: ReturnType<SpatialRepository['findRoomsByNetwork']>[number] | null = null;
    if (input.enterLocation && poi.networkId) {
        enteredRoom = spatialRepo.findRoomsByNetwork(poi.networkId)[0] || null;
    }

    let output = RichFormatter.header('Travel Complete', stealthy ? '🥷' : '🚶');
    output += RichFormatter.keyValue({
        'Party': party.name,
        'Destination': poi.name,
        'Type': poi.type,
        'Position': `(${poi.x}, ${poi.y})`,
        ...(stealthy ? { 'Mode': 'stealthy (half speed)' } : {})
    });

    output += formatStealthySection();

    if (discoveryRoll !== null) {
        output += `\n*Discovery check: ${discoveryRoll} - Success!*\n`;
    }

    if (enteredRoom) {
        output += RichFormatter.section('Entered Location');
        output += `**${enteredRoom.name}**\n`;
        if (enteredRoom.baseDescription) {
            output += `${enteredRoom.baseDescription}\n`;
        }
    }

    const result = {
        success: true,
        actionType,
        partyId: input.partyId,
        partyName: party.name,
        destination: {
            id: poi.id,
            name: poi.name,
            type: poi.type,
            position: { x: poi.x, y: poi.y }
        },
        discoveryRoll,
        discovered: true,
        enteredRoom: enteredRoom ? { id: enteredRoom.id, name: enteredRoom.name } : null,
        ...(stealthyTravel ? { stealthyTravel } : {})
    };

    output += RichFormatter.embedJson(result, 'TRAVEL_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleLoot(input: TravelManageInput, _ctx: SessionContext): Promise<McpResponse> {
    if (!input.encounterId) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('loot requires encounterId') +
                    RichFormatter.embedJson({ error: true, message: 'encounterId required' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    if (!input.looterId && !input.partyId) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('loot requires looterId or partyId') +
                    RichFormatter.embedJson({ error: true, message: 'looterId or partyId required' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    const { corpseRepo, charRepo, partyRepo, inventoryRepo, itemRepo } = ensureDb();

    // Get corpses from encounter
    const corpses = corpseRepo.findByEncounterId(input.encounterId);

    if (corpses.length === 0) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('No corpses found in encounter') +
                    RichFormatter.embedJson({ error: true, message: 'No corpses found' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    // Collect all loot
    // H2-1: corpse items are collected for real via lootAll (which marks the
    // corpse_inventory rows — and, once the last item leaves, the corpse
    // itself — looted). Transfer happens in the distribution phase below,
    // which decides the recipients, so an even split is real too.
    const lootedRefs: Array<{ itemId: string; quantity: number }> = [];
    let totalClim = 0;
    const harvestedMaterials: string[] = [];
    let corpsesLooted = 0;

    // Determine looter ID
    const looterId = input.looterId || (input.partyId ? partyRepo.getPartyWithMembers(input.partyId)?.members?.[0]?.character.id : undefined);
    // Even distribution credits each member in the distribution phase; every
    // other mode credits the looter at loot time (H2-1).
    const evenSplit = Boolean(input.distributeEvenly && input.partyId);

    for (const corpse of corpses) {
        if (corpse.looted) continue;

        if (input.includeItems !== false) {
            const lootedItems = corpseRepo.lootAll(corpse.id, looterId ?? '', false);
            for (const item of lootedItems) {
                lootedRefs.push({ itemId: item.itemId, quantity: item.quantity });
            }
        }

        // Loot currency using proper method — transferToLooter=true credits
        // the looter for real; the even split defers to the per-member
        // distribution below.
        if (input.includeCurrency && looterId) {
            const currencyResult = corpseRepo.lootCurrency(corpse.id, looterId, !evenSplit);
            if (currencyResult.success) {
                totalClim += currencyResult.currency.clim;
            }
        }

        // Harvest (simplified)
        if (input.includeHarvestable && corpse.harvestable && corpse.harvestableResources) {
            harvestedMaterials.push(...corpse.harvestableResources.map(r => r.resourceType));
        }

        // H2-1e: persist the looted flag once nothing is left to take —
        // lootItem flips it when the last item leaves, but a currency-only
        // corpse has no items to trigger it, so a re-run would otherwise
        // reprocess the same corpse forever.
        const post = corpseRepo.findById(corpse.id);
        if (post && !post.looted && corpseRepo.getAvailableLoot(corpse.id).length === 0) {
            corpseRepo.markLooted(corpse.id);
        }

        corpsesLooted++;
    }

    const totalItems = lootedRefs.reduce((sum, ref) => sum + ref.quantity, 0);

    // Distribute loot
    // H2-1: the old `inventory` pseudo-column write was stripped by
    // CharacterSchema.parse (no such column on characters), so nothing
    // persisted. Items and Clim now move through the InventoryRepository.
    const distributions: Array<{ characterId: string; characterName: string; items: string[]; clim?: number }> = [];
    const describeItem = (ref: { itemId: string; quantity: number }): string => {
        const name = itemRepo.findById(ref.itemId)?.name ?? ref.itemId;
        return ref.quantity > 1 ? `${ref.quantity}x ${name}` : name;
    };

    if (evenSplit) {
        const party = partyRepo.getPartyWithMembers(input.partyId!);
        if (party && party.members) {
            const memberCount = party.members.length;
            const itemsPerMember = Math.ceil(lootedRefs.length / memberCount);
            const climPerMember = Math.floor(totalClim / memberCount);

            for (let i = 0; i < party.members.length; i++) {
                const member = party.members[i];
                const memberItems = lootedRefs.splice(0, itemsPerMember);

                // Grant the member's share for real.
                for (const ref of memberItems) {
                    inventoryRepo.addItem(member.character.id, ref.itemId, ref.quantity);
                }
                inventoryRepo.addCurrency(member.character.id, { clim: climPerMember });

                distributions.push({
                    characterId: member.character.id,
                    characterName: member.character.name,
                    items: memberItems.map(describeItem),
                    clim: climPerMember
                });
            }
        }
    } else if (looterId) {
        const looter = charRepo.findById(looterId);
        if (looter) {
            // The single looter's Clim was already credited by
            // lootCurrency(transferToLooter=true) above.
            for (const ref of lootedRefs) {
                inventoryRepo.addItem(looterId, ref.itemId, ref.quantity);
            }

            distributions.push({
                characterId: looterId,
                characterName: looter.name,
                items: lootedRefs.map(describeItem),
                clim: totalClim
            });
        }
    }

    let output = RichFormatter.header('Loot Collected', '💰');
    output += RichFormatter.keyValue({
        'Corpses Looted': corpsesLooted,
        'Total Items': totalItems,
        'Clim': totalClim
    });

    if (distributions.length > 0) {
        output += RichFormatter.section('Distribution');
        for (const dist of distributions) {
            output += `**${dist.characterName}**: `;
            if (dist.items.length > 0) {
                output += dist.items.join(', ');
            }
            if (dist.clim) {
                output += ` + ${dist.clim} clim`;
            }
            output += '\n';
        }
    }

    if (harvestedMaterials.length > 0) {
        output += RichFormatter.section('Harvested');
        output += RichFormatter.list(harvestedMaterials);
    }

    const result = {
        success: true,
        actionType: 'loot',
        encounterId: input.encounterId,
        corpsesLooted,
        totalItems,
        currency: { clim: totalClim },
        distributions,
        harvestedMaterials
    };

    output += RichFormatter.embedJson(result, 'TRAVEL_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

async function handleRest(input: TravelManageInput, _ctx: SessionContext): Promise<McpResponse> {
    if (!input.partyId) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error('rest requires partyId') +
                    RichFormatter.embedJson({ error: true, message: 'partyId required' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    const { partyRepo, charRepo, db } = ensureDb();

    const party = partyRepo.getPartyWithMembers(input.partyId);
    if (!party) {
        return {
            content: [{
                type: 'text',
                text: RichFormatter.error(`Party not found: ${input.partyId}`) +
                    RichFormatter.embedJson({ error: true, message: 'Party not found' }, 'TRAVEL_MANAGE')
            }]
        };
    }

    // Check if any member is in combat.
    // H1-3: party_members columns are snake_case (migrations.ts) — the
    // camelCase query raised "no such column: characterId" and the
    // swallow-everything catch let rests slip through mid-encounter. Only a
    // missing table (pre-migration DB) skips the gate now; real SQL errors
    // surface.
    try {
        const inCombat = db.prepare(`
            SELECT e.id FROM encounters e
            JOIN json_each(e.tokens) t ON 1=1
            WHERE e.status = 'active'
            AND json_extract(t.value, '$.id') IN (
                SELECT character_id FROM party_members WHERE party_id = ?
            )
        `).get(input.partyId);

        if (inCombat) {
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error('Cannot rest while party members are in combat') +
                        RichFormatter.embedJson({ error: true, message: 'In combat' }, 'TRAVEL_MANAGE')
                }]
            };
        }
    } catch (err) {
        if (!/no such table/i.test(String((err as Error).message))) {
            throw err;
        }
    }

    const restResults: Array<{
        characterId: string;
        characterName: string;
        hpBefore: number;
        hpAfter: number;
        healed: number;
    }> = [];

    const isLongRest = input.restType === 'long';
    let spellsRestored = false;

    for (const member of party.members || []) {
        // The member record is a summary; rests need the full sheet.
        const char: any = charRepo.findById(member.character.id) ?? member.character;
        const hpBefore = char.hp;
        let hpAfter = hpBefore;
        let update: Record<string, unknown>;

        if (isLongRest) {
            // Long rest: full HP + spell slots back — the same as rest_manage
            // does for one character. This used to restore hit points only,
            // leaving casters without their slots.
            hpAfter = char.maxHp;
            update = { hp: hpAfter };

            const spellConfig = getSpellcastingConfig(char.characterClass || 'fighter');
            if (spellConfig.canCast && char.level >= spellConfig.startLevel) {
                const restored = restoreAllSpellSlots(char);
                if (spellConfig.pactMagic) update.pactMagicSlots = restored.pactMagicSlots;
                else if (restored.spellSlots) update.spellSlots = restored.spellSlots;
                update.concentratingOn = null;
                update.activeSpells = [];
                spellsRestored = true;
            }
        } else {
            // P12.4: hit dice were removed — a legacy short rest recovers
            // each member's CON modifier HP (capped at max).
            const conModifier = Math.max(0, Math.floor(((char.stats?.con ?? 10) - 10) / 2));
            hpAfter = Math.min(char.maxHp, hpBefore + conModifier);
            update = { hp: hpAfter };
        }

        // Update character
        charRepo.update(char.id, update as any);

        restResults.push({
            characterId: char.id,
            characterName: char.name,
            hpBefore,
            hpAfter,
            healed: hpAfter - hpBefore
        });
    }

    const totalHealed = restResults.reduce((sum, r) => sum + r.healed, 0);

    let output = RichFormatter.header(`${isLongRest ? 'Long' : 'Short'} Rest Complete`, '⛺');
    output += RichFormatter.keyValue({
        'Party': party.name,
        'Rest Type': input.restType,
        'Duration': isLongRest ? '8 hours' : '1 hour',
        'Total HP Restored': totalHealed
    });

    output += RichFormatter.section('Results');
    const rows = restResults.map(r => [
        r.characterName,
        `${r.hpBefore} → ${r.hpAfter}`,
        `+${r.healed}`
    ]);
    output += RichFormatter.table(['Character', 'HP', 'Healed'], rows);

    if (isLongRest && spellsRestored) {
        output += '\n*All spell slots restored. Concentration cleared.*\n';
    }

    const result = {
        success: true,
        actionType: 'rest',
        partyId: input.partyId,
        partyName: party.name,
        restType: input.restType,
        totalHealed,
        members: restResults
    };

    output += RichFormatter.embedJson(result, 'TRAVEL_MANAGE');

    return { content: [{ type: 'text', text: output }] };
}

// Main handler
export async function handleTravelManage(args: unknown, _ctx: SessionContext): Promise<McpResponse> {
    const input = TravelManageInputSchema.parse(args);
    const matchResult = matchAction(input.action, ACTIONS, ALIASES, 0.6);

    if (isGuidingError(matchResult)) {
        let output = RichFormatter.error(`Unknown action: "${input.action}"`);
        output += `\nAvailable actions: ${ACTIONS.join(', ')}`;
        if (matchResult.suggestions.length > 0) {
            output += `\nDid you mean: ${matchResult.suggestions.map(s => `"${s.value}" (${Math.round(s.similarity * 100)}%)`).join(', ')}?`;
        }
        output += RichFormatter.embedJson(matchResult, 'TRAVEL_MANAGE');
        return { content: [{ type: 'text', text: output }] };
    }

    switch (matchResult.matched) {
        case 'travel':
            return handleTravel(input, _ctx);
        case 'travel_stealthily':
            return handleTravel(input, _ctx, 'travel_stealthily');
        case 'loot':
            return handleLoot(input, _ctx);
        case 'rest':
            return handleRest(input, _ctx);
        default:
            return {
                content: [{
                    type: 'text',
                    text: RichFormatter.error(`Unhandled action: ${matchResult.matched}`) +
                        RichFormatter.embedJson({ error: true, message: `Unhandled: ${matchResult.matched}` }, 'TRAVEL_MANAGE')
                }]
            };
    }
}

// Tool definition for registration
export const TravelManageTool = {
    name: 'travel_manage',
    description: `Party-wide travel, loot collection, and rest operations.

🚶 TRAVEL WORKFLOW:
1. travel - Move party to POI with automatic discovery checks
2. On arrival, random encounter chance based on danger level
3. Use enterLocation: true to automatically enter the destination

🥷 STEALTHY TRAVEL (Lyrian v0.13.3, §Traveling Stealthily):
- travel with stealth: true, or the travel_stealthily action
- "a group moves at half speed" — travel time doubles (starvation: -25% speed more)
- Everyone rolls Stealth; group stealth = average of the highest & lowest check, rounded down
- Observers (observerIds) spot the party: NPCs use passive Perception (10 + bonus); no observer beats the stealth → they are surprised
- Optional scout separation (scoutId + scoutDistanceFeet): canonical minimum 300ft; the scout rolls Stealth individually

💰 POST-COMBAT LOOT:
After combat ends, use loot action to:
- Collect all items from corpses in encounter (granted to the looter/party inventory)
- distributeEvenly: true spreads Clim/items across party
- Looted corpses are flagged, so a re-run skips them

⏰ PARTY REST:
- Long rest (8h): Full HP + spell-slot recovery
- Short rest (1h): CON modifier healing per member (hit dice removed in P12.4)
- Blocked while any member is in an active encounter (the party combat gate)

🔄 TYPICAL FLOW:
combat_manage (end) → travel_manage (loot) → travel_manage (rest) → travel_manage (travel)

Actions: travel, loot, rest, travel_stealthily
Aliases: move→travel, collect→loot, camp→rest, sneak→travel_stealthily`,
    actionSchemas: TravelManageActionSchemas,
    inputSchema: TravelManageInputSchema
};