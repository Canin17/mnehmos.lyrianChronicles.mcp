/**
 * Lyrian Chronicles v0.13.3 — Canonical Character Creation Rule Tables.
 *
 * Ground truth: https://clio.angelssword.com/characterbuilder/index.html
 * (proficiency.js, class-browser.js, breakthrough-browser.js, mod-rules.js, builder.js)
 *
 * Kept pure (no DB imports) so the progressive builder, tests, and any
 * read-only planner share one source of truth.
 */

// ═══════════════════════════════════════════════════════════════════════════
// 1. WEAPON, ARMOR & LANGUAGE POOLS + PROFICIENCY GRANTS
// ═══════════════════════════════════════════════════════════════════════════

export const COMMON_MELEE_GROUPS = [
    'Small Weapons', 'Polearms', 'Light Swords', 'Longsword',
    'Dueling Weapons', 'Axes', 'Bludgeoning Weapons', 'Katana',
    'Heavy Blades', 'Twinblade',
] as const;

export const COMMON_RANGED_GROUPS = [
    'Thrown', 'Set of Missiles', 'Bow', 'Crossbow', 'Musket', 'Sling',
] as const;

export const COMMON_WEAPON_GROUPS = [
    ...COMMON_MELEE_GROUPS,
    ...COMMON_RANGED_GROUPS,
] as const;

export const SPECIALIZED_WEAPON_GROUPS = [
    'Pistol', 'Shotgun', 'Sniper Rifle', 'Saboteur Thread Daggers',
    'Lance', 'Whip', 'Chainsaw', 'Channeling Weapons',
] as const;

export const ANY_WEAPON_GROUPS = [
    ...COMMON_WEAPON_GROUPS,
    ...SPECIALIZED_WEAPON_GROUPS,
] as const;

export const ARMOR_CATEGORIES = ['Light Armor', 'Medium Armor', 'Heavy Armor', 'Shields'] as const;
export const ARMOR_WITH_GREATSHIELD = [...ARMOR_CATEGORIES, 'Greatshields'] as const;
export const ACOLYTE_WEAPON_OPTIONS = [...COMMON_WEAPON_GROUPS, 'Wands', 'Staves'] as const;

const PROF_ALIASES: Record<string, string> = {
    pistols: 'Pistol', pistol: 'Pistol',
    lances: 'Lance', lance: 'Lance',
    'sniper rifles': 'Sniper Rifle', 'sniper rifle': 'Sniper Rifle',
    shotguns: 'Shotgun', shotgun: 'Shotgun',
    'sets of missiles': 'Set of Missiles', 'set of missiles': 'Set of Missiles',
    missiles: 'Set of Missiles',
    shield: 'Shields', shields: 'Shields',
    greatshield: 'Greatshields', greatshields: 'Greatshields',
    'light armour': 'Light Armor', 'medium armour': 'Medium Armor', 'heavy armour': 'Heavy Armor',
    'small weapon': 'Small Weapons',
    bows: 'Bow', crossbows: 'Crossbow',
    gauntlet: 'Gauntlets', whips: 'Whip', whip: 'Whip',
    'channeling weapon': 'Channeling Weapons',
};

export function canonProficiencyLabel(label: string): string {
    const trimmed = label.trim();
    return PROF_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export function isArmorProficiency(label: string): boolean {
    const canon = canonProficiencyLabel(label).toLowerCase();
    return canon === 'light armor'
        || canon === 'medium armor'
        || canon === 'heavy armor'
        || canon === 'shields'
        || canon === 'greatshields';
}

export interface ClassProficiencySpec {
    kaName: string;
    fixed?: string[];
    picks?: Array<{ label: string; options: readonly string[] }>;
    heartPick?: { label: string; options: readonly string[] };
    blanket?: 'all melee' | 'all weapons';
    note?: string;
}

/** All 41 class key-ability proficiency grants (ground truth: proficiency.js). */
export const CLASS_KA_PROFICIENCIES: Record<string, ClassProficiencySpec> = {
    enforcer: { kaName: 'Peacekeeper', fixed: ['Shotgun'] },
    acolyte: {
        kaName: "Acolyte's Journey",
        fixed: ['Light Armor', 'Shields'],
        picks: [{ label: 'a common weapon group (or Wands/Staves)', options: ACOLYTE_WEAPON_OPTIONS }],
    },
    adventurer: {
        kaName: 'Adventurer Essentials',
        picks: [
            { label: 'a common weapon group', options: COMMON_WEAPON_GROUPS },
            { label: 'a common or specialized weapon group', options: ANY_WEAPON_GROUPS },
            { label: 'an armor category (or shield/greatshield)', options: ARMOR_WITH_GREATSHIELD },
        ],
    },
    armorsmith: {
        kaName: 'Armorsmith Basics',
        fixed: ['Light Armor', 'Medium Armor', 'Shields', "Smith's Hammer (as Bludgeoning)"],
        picks: [{ label: 'a basic melee weapon group', options: COMMON_MELEE_GROUPS }],
        heartPick: { label: 'Heavy Armor or Greatshields (Step 4 Heart)', options: ['Heavy Armor', 'Greatshields'] },
    },
    battlemaster: {
        kaName: 'Arms Mastery',
        blanket: 'all melee',
        note: 'Proficient with every melee weapon (does NOT count for class requirements).',
    },
    artificer: { kaName: 'Artificer Basics', fixed: ['Musket', "Artificer's Multitool"] },
    botanist: { kaName: 'Botany Study', fixed: ['Artifice Chainsaws'] },
    cannoneer: { kaName: 'Cannon Expert', fixed: ['Cannons'] },
    carpenter: {
        kaName: 'Carpenter Basics',
        fixed: ['Axes'],
        picks: [{ label: 'Bows or Crossbows', options: ['Bow', 'Crossbow'] }],
    },
    guardian: { kaName: 'Controlled Opportunities', fixed: ['Heavy Armor'] },
    blacksmith: {
        kaName: 'Craft Weapons',
        fixed: ["Smith's Hammer (as Bludgeoning)"],
        picks: [{ label: 'a smithing weapon', options: COMMON_MELEE_GROUPS }],
    },
    culinarian: { kaName: 'Culinary Basics', fixed: ['Small Weapons', 'Cooking Tool (as Light Bludgeoning)'] },
    cultivator: {
        kaName: "Cultivator's Journey",
        fixed: ['Light Armor', 'Light Swords', 'Unarmed (as One-Handed)', 'Gauntlets'],
        picks: [{ label: 'another weapon group of your choice', options: ANY_WEAPON_GROUPS }],
    },
    fencer: { kaName: 'Fancy Footwork', fixed: ['Dueling Weapons'] },
    farmer: { kaName: 'Farming Basics', fixed: ['Scythe', 'Sickle'] },
    fighter: {
        kaName: "Fighter's Journey",
        fixed: ['Light Armor', 'Medium Armor', 'Shields'],
        picks: [
            { label: 'common weapon group 1 of 5', options: COMMON_WEAPON_GROUPS },
            { label: 'common weapon group 2 of 5', options: COMMON_WEAPON_GROUPS },
            { label: 'common weapon group 3 of 5', options: COMMON_WEAPON_GROUPS },
            { label: 'common weapon group 4 of 5', options: COMMON_WEAPON_GROUPS },
            { label: 'common weapon group 5 of 5', options: COMMON_WEAPON_GROUPS },
        ],
    },
    forager: {
        kaName: "Forager's Path",
        fixed: ['Giant Scissors'],
        picks: [{ label: 'Axes or Hori', options: ['Axes', 'Hori'] }],
    },
    protector: { kaName: 'Greatshield Master', fixed: ['Greatshields'] },
    gunslinger: { kaName: "Gunslinger's Agility", fixed: ['Pistol'] },
    'great-knight': { kaName: 'Heavy Cavalry', fixed: ['Medium Armor', 'Heavy Armor'] },
    idol: { kaName: "Idol's Journey", fixed: ['Wands', 'Small Weapons', 'Light Armor'] },
    mage: { kaName: "Mage's Journey", fixed: ['Channeling Weapons'] },
    maid: { kaName: 'Maid Training', fixed: ['Staves', 'Small Weapons', 'Set of Missiles', 'Light Armor'] },
    'martial-artist': { kaName: "Martial Artist's Journey", fixed: ['Unarmed (as One-Handed)', 'Gauntlets'] },
    medic: { kaName: "Medic's Journey", fixed: ['Small Weapons', 'Set of Missiles', 'Light Armor'] },
    mogul: { kaName: 'Merchant Lord', fixed: ['Pistol'] },
    mime: {
        kaName: "Mime's Journey",
        picks: [
            { label: 'a common weapon group', options: COMMON_WEAPON_GROUPS },
            { label: 'a specialized weapon group', options: SPECIALIZED_WEAPON_GROUPS },
        ],
    },
    aetherie: { kaName: 'Mission Control', fixed: ['Aetherie Sensory Station'] },
    cavalier: {
        kaName: 'Mounted Basics',
        fixed: ['Polearms', 'Lance', 'Light Armor', 'Shields'],
        picks: [{ label: 'one other common weapon group', options: COMMON_WEAPON_GROUPS }],
    },
    ninja: { kaName: 'Ninja Style', fixed: ['Small Weapons', 'Set of Missiles'] },
    merchant: {
        kaName: 'Peddler of Wares',
        picks: [{ label: 'a common weapon group', options: COMMON_WEAPON_GROUPS }],
    },
    pierrot: { kaName: "Pierrot's Journey", fixed: ['Small Weapons', 'Bludgeoning Weapons', 'Light Armor'] },
    ranger: {
        kaName: "Ranger's Journey",
        fixed: ['Light Armor', 'Medium Armor'],
        picks: [
            { label: 'a common ranged weapon group', options: COMMON_RANGED_GROUPS },
            { label: 'a common melee weapon group', options: COMMON_MELEE_GROUPS },
        ],
    },
    miner: {
        kaName: 'Rock and Stone',
        fixed: ['Pickaxe'],
        picks: [{ label: 'an armor category or shield', options: ARMOR_CATEGORIES }],
    },
    rogue: {
        kaName: "Rogue's Journey",
        fixed: ['Light Armor'],
        picks: [{ label: 'a weapon group', options: ['Small Weapons', 'Light Swords', 'Dueling Weapons', 'Set of Missiles'] }],
    },
    saboteur: { kaName: 'Saboteur', fixed: ['Saboteur Thread Daggers'] },
    tactician: { kaName: 'Scholar of Tactics', fixed: ['Pistol'] },
    sniper: { kaName: 'Snipe', fixed: ['Sniper Rifle'] },
    sorcerer: { kaName: "Sorcerer's Journey", fixed: ['Channeling Weapons', 'Light Armor'] },
    alchemist: {
        kaName: 'The Alchemist',
        picks: [{ label: 'a basic weapon group', options: COMMON_WEAPON_GROUPS }],
    },
    transmuter: {
        kaName: 'Transmutation Basics',
        fixed: ["Alchemist's Tools"],
        picks: [{ label: 'a basic weapon group', options: COMMON_WEAPON_GROUPS }],
    },
    vampire: { kaName: 'Vampiric Strength', fixed: ['Unarmed (as One-Handed)', 'Gauntlets'] },
};

/** Training breakthroughs granting fixed proficiencies. */
export const TRAINING_BT_FIXED_PROF: Record<string, string[]> = {
    'light-armor-training': ['Light Armor', 'Shields'],
    'medium-armor-training': ['Medium Armor'],
    'heavy-armor-training': ['Heavy Armor'],
    'greatshield-training': ['Greatshields'],
};

// ═══════════════════════════════════════════════════════════════════════════
// 2. CLASS KEY-ABILITY SKILL POINT GRANTS, PASSIVES & ELEMENTAL MASTERIES
// ═══════════════════════════════════════════════════════════════════════════

export interface ClassKeyAbilitySkillGrant {
    points: number;
    label: string;
    fixedSkills?: string[];
    allowedSkills?: string[];
}

/** Key abilities that grant skill points upon unlocking the class (Step 5 pool). */
export const CLASS_KA_SKILL_GRANTS: Record<string, ClassKeyAbilitySkillGrant[]> = {
    acolyte: [{ points: 5, label: "Acolyte's Journey (Religion)", fixedSkills: ['religion'] }],
    cavalier: [{ points: 5, label: 'Mounted Basics (Riding)', fixedSkills: ['riding'] }],
    cultivator: [{
        points: 5,
        label: "Cultivator's Journey",
        allowedSkills: ['appraise', 'athletics', 'deception', 'perception', 'insight', 'medicine', 'intimidation', 'stealth', 'common_knowledge'],
    }],
    idol: [{ points: 5, label: "Idol's Journey (Art)", fixedSkills: ['art'] }],
    mage: [{ points: 5, label: "Mage's Journey (Magic)", fixedSkills: ['magic'] }],
    maid: [{
        points: 5,
        label: 'Maid Training',
        allowedSkills: ['athletics', 'stealth', 'roguecraft', 'medicine', 'common_knowledge', 'linguistics', 'appraise', 'history', 'perception', 'insight', 'survival', 'intimidation'],
    }],
    manifestor: [{
        points: 5,
        label: "Manifestor's Journey",
        allowedSkills: ['athletics', 'perception', 'history', 'magic', 'intimidation', 'common_knowledge'],
    }],
    'martial-artist': [{
        points: 5,
        label: "Martial Artist's Journey",
        allowedSkills: ['athletics', 'perception', 'insight', 'medicine', 'intimidation'],
    }],
    medic: [{ points: 5, label: "Medic's Journey (Medicine)", fixedSkills: ['medicine'] }],
    merchant: [{ points: 5, label: 'Peddler of Wares (Riding)', fixedSkills: ['riding'] }],
    mime: [{ points: 5, label: "Mime's Journey (Art)", fixedSkills: ['art'] }],
    pierrot: [{ points: 5, label: "Pierrot's Journey (Art)", fixedSkills: ['art'] }],
    priest: [{ points: 5, label: 'Studied Healer (Religion)', fixedSkills: ['religion'] }],
    ranger: [{
        points: 5,
        label: "Ranger's Journey",
        allowedSkills: ['appraise', 'athletics', 'stealth', 'medicine', 'perception', 'survival', 'animal_husbandry', 'common_knowledge'],
    }],
    rogue: [
        { points: 5, label: "Rogue's Journey (Roguecraft)", fixedSkills: ['roguecraft'] },
        {
            points: 5,
            label: "Rogue's Journey (Flex)",
            allowedSkills: ['athletics', 'stealth', 'deception', 'perception', 'insight', 'negotiation', 'intimidation'],
        },
    ],
    sorcerer: [{ points: 5, label: "Sorcerer's Journey (Magic)", fixedSkills: ['magic'] }],
};

/** Class key-ability flat derived-stat passives (ground truth: class-browser.js + catalog). */
export const CLASS_KA_PASSIVES: Record<string, { hp?: number; mana?: number; burden?: number }> = {
    fighter: { hp: 5 },       // Fighter's Journey: "+5 HP"
    arcanist: { mana: 2 },    // Expanded Circuits: "+2 maximum mana"
    merchant: { burden: 1 },  // Peddler of Wares: "in-combat burden capacity increases by 1"
};

/** Fixed elemental masteries granted by class key abilities. */
export const CLASS_KA_FIXED_ELEMENT: Record<string, string> = {
    mage: 'arcane',
    sorcerer: 'arcane',
    hydromancer: 'water',
    phosphomancer: 'holy',
    sanctioner: 'holy',
    'dark-priest': 'dark',
    eremancer: 'dark',
    mycomancer: 'earth',
    electromancer: 'lightning',
};

// ═══════════════════════════════════════════════════════════════════════════
// 3. RACIAL FREE CLASS GRANTS, DISCOUNTS, HYBRIDS & GENDER LOCKS
// ═══════════════════════════════════════════════════════════════════════════

export interface FreeClassGrant {
    sourceLabel: string;
    classSlug: string;
    /** Internal level in MCP (0 = Key Abilities / Web L1, 1 = Step 1 / Web L2). */
    targetLevel: number;
    match: {
        primaryRace?: string;
        demonHouse?: string;
        ancestry?: string;
    };
}

/** v0.13.3 automatic free starting class grants (0 EXP, 0 IP, 0 Spirit Core). */
export const FREE_CLASS_GRANTS: readonly FreeClassGrant[] = [
    // Demon Houses
    { sourceLabel: 'House Wi', classSlug: 'saboteur', targetLevel: 0, match: { primaryRace: 'demon', demonHouse: 'wi' } },
    { sourceLabel: 'House Un', classSlug: 'maid', targetLevel: 0, match: { primaryRace: 'demon', demonHouse: 'un' } },
    { sourceLabel: 'House Vi', classSlug: 'medic', targetLevel: 0, match: { primaryRace: 'demon', demonHouse: 'vi' } },
    // Fae Ancestries
    { sourceLabel: 'Gnome', classSlug: 'miner', targetLevel: 0, match: { primaryRace: 'fae', ancestry: 'gnome' } },
    { sourceLabel: 'Selkie', classSlug: 'hydromancer', targetLevel: 1, match: { primaryRace: 'fae', ancestry: 'selkie' } },
    // Youkai Ancestries
    { sourceLabel: 'Raijin', classSlug: 'flash-star-blade-style-', targetLevel: 0, match: { primaryRace: 'youkai', ancestry: 'raijin' } },
    // Chimera Ancestries
    { sourceLabel: 'Pigfolk', classSlug: 'merchant', targetLevel: 0, match: { primaryRace: 'chimera', ancestry: 'pigfolk' } },
];

export interface ClassUnlockDiscount {
    sourceLabel: string;
    ancestry: string;
    classSlug: string;
    expDiscount: number;
    waivesRequirements: boolean;
}

/** Ancestry traits discounting/waiving class unlock cost (ground truth: class-browser.js). */
export const CLASS_UNLOCK_DISCOUNTS: readonly ClassUnlockDiscount[] = [
    {
        sourceLabel: 'Sheepfolk (Highly Sensitive to Magic)',
        ancestry: 'sheepfolk',
        classSlug: 'aetherie',
        expDiscount: 100,
        waivesRequirements: true,
    },
];

export interface HybridRaceDefinition {
    id: 'faerie-chimera' | 'human-chimera';
    name: string;
    breakthroughSlug: string;
    btCost: number;
    description: string;
    primaryOptions: Array<{
        primaryRace: string;
        ancestryPool: 'chimera' | 'fae';
        displayPrefix: string;
    }>;
}

export const HYBRID_RACES: readonly HybridRaceDefinition[] = [
    {
        id: 'faerie-chimera',
        name: 'Faerie-Chimera Hybrid',
        breakthroughSlug: 'faerie-chimera-hybrid--race-',
        btCost: 200,
        description: 'Rare union of Chimera and Fae parents. Auto-locks the 200-EXP Faerie-Chimera Hybrid breakthrough in Step 3.',
        primaryOptions: [
            { primaryRace: 'fae', ancestryPool: 'chimera', displayPrefix: 'Half-Fae' },
            { primaryRace: 'chimera', ancestryPool: 'fae', displayPrefix: 'Half-Chimera' },
        ],
    },
    {
        id: 'human-chimera',
        name: 'Human-Chimera Hybrid',
        breakthroughSlug: 'human-chimera-hybrid--race-',
        btCost: 200,
        description: 'Human primary race with a Chimera ancestry. Auto-locks the 200-EXP Human-Chimera Hybrid breakthrough in Step 3. Keeps Human +1 Main/+1 Sub stat picks and weapon proficiency, but forfeits the +100 Bonus EXP.',
        primaryOptions: [
            { primaryRace: 'human', ancestryPool: 'chimera', displayPrefix: 'Half' },
        ],
    },
];

export const MIXED_HOUSE_BT_SLUG = 'mixed-house--demon-';
export const MIXED_HOUSE_BT_COST = 100;

export function getCanonGenderLock(input: {
    ancestry?: string;
    breakthroughSlugs: readonly string[];
}): { lockedGender: 'Female' | 'Male'; reason: string } | null {
    const anc = (input.ancestry ?? '').toLowerCase();
    if (anc === 'yuki-onna') {
        return { lockedGender: 'Female', reason: 'Yuki-Onna are canonically exclusively Female.' };
    }
    if (anc === 'oni' && input.breakthroughSlugs.some((s) => s.startsWith('large-specimen'))) {
        return { lockedGender: 'Male', reason: 'Large Specimen requires Male when taken by an Oni.' };
    }
    return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. BREAKTHROUGH CHOICE METADATA & DIVINE / ELEMENT LISTS
// ═══════════════════════════════════════════════════════════════════════════

export const SELECTABLE_ELEMENTS = [
    'fire', 'water', 'wind', 'earth', 'lightning', 'frost', 'dark', 'holy',
] as const;

export const RYUJIN_ELEMENTS = [
    'fire', 'water', 'frost', 'wind', 'lightning', 'earth',
] as const;

export const DIVINE_CHOICES = [
    { name: 'Kari', damageType: 'Holy' },
    { name: 'Heira', damageType: 'Astra' },
    { name: 'Pandora', damageType: 'Arcane' },
    { name: 'Makai', damageType: 'Water' },
    { name: 'Ayuzi Kirara', damageType: 'Fire' },
    { name: 'Eisen', damageType: 'Slashing' },
    { name: 'Athena', damageType: 'Lightning' },
    { name: 'Clio', damageType: 'Arcane' },
    { name: 'Yggdrasil', damageType: 'Earth' },
] as const;

export interface BreakthroughChoiceSpec {
    kind: 'main_stat' | 'sub_stat' | 'universal' | 'skill' | 'common_weapon' | 'special_weapon' | 'language' | 'element' | 'divine';
    required: boolean;
    label: string;
    options?: readonly string[];
}

export const BREAKTHROUGH_CHOICE_SPECS: Record<string, BreakthroughChoiceSpec> = {
    'primary-stat-training': {
        kind: 'main_stat',
        required: true,
        label: 'Choose 1 Main Stat to gain +1',
        options: ['power', 'focus', 'agility', 'toughness'],
    },
    'secondary-stat-training': {
        kind: 'sub_stat',
        required: true,
        label: 'Choose 1 Sub Stat to gain +1',
        options: ['fitness', 'cunning', 'reason', 'awareness', 'presence'],
    },
    'universal-training': {
        kind: 'universal',
        required: true,
        label: 'Choose 1 Main Stat (+1) and 1 Sub Stat (+1) — also grants +5 Skill Points in Step 5',
    },
    'skill-training': {
        kind: 'skill',
        required: true,
        label: 'Choose 1 non-crafting skill to gain +1 point (or +2 expertise points in Step 5)',
    },
    'weapon-training': {
        kind: 'common_weapon',
        required: true,
        label: 'Choose 1 common weapon group',
        options: COMMON_WEAPON_GROUPS,
    },
    'speciality-weapon-training': {
        kind: 'special_weapon',
        required: true,
        label: 'Choose 1 specialized weapon group',
        options: SPECIALIZED_WEAPON_GROUPS,
    },
    'language-training': {
        kind: 'language',
        required: true,
        label: 'Choose 1 language',
    },
    'elemental-affinity': {
        kind: 'element',
        required: true,
        label: 'Choose 1 Element for Elemental Mastery',
        options: SELECTABLE_ELEMENTS,
    },
    'divine-s-chosen': {
        kind: 'divine',
        required: true,
        label: 'Choose 1 Divine to worship',
        options: DIVINE_CHOICES.map((d) => d.name),
    },
};

// ═══════════════════════════════════════════════════════════════════════════
// 5. EQUIPMENT MATERIAL & MOD CATALOG (ground truth: mod-rules.js)
// ═══════════════════════════════════════════════════════════════════════════

export interface EquipmentModOption {
    id: string;
    name: string;
    kind: 'stat_material' | 'special_material' | 'armor_dr_material' | 'artifice_parts';
    appliesTo: 'metal_weapon' | 'wood_weapon' | 'armor' | 'shield' | 'artifice';
    cost: number;
    costMultiplier?: number;
    burdenDelta?: number;
    bonus?: string;
    damageType?: string;
    element?: string;
    dr?: number;
    cSlots?: number;
    effect: string;
}

const CARPENTER_WEAPON_SLUGS = new Set([
    'bow--two-handed-', 'crossbow--one-handed-', 'crossbow--two-handed-',
    'shepherd-s-sling--one-handed-', 'staff--one-handed-', 'staff--two-handed-',
    'wand--one-handed-', 'wand--two-handed-', 'whip--one-handed-',
]);

const WEAPON_METALS = [
    { name: 'Tamahagane', cost: 1050, bonus: '+1' },
    { name: 'Mithril', cost: 4050, bonus: '+1/+1' },
    { name: 'Orichalcum', cost: 8050, bonus: '+2/+1' },
    { name: 'Escudo', cost: 11550, bonus: '+2/+2' },
];

const WOOD_MATERIALS = [
    { name: 'Maple', cost: 1050, bonus: '+1' },
    { name: 'Ash', cost: 4050, bonus: '+1/+1' },
    { name: 'Yew', cost: 8050, bonus: '+2/+1' },
    { name: 'Yggdrasil', cost: 11550, bonus: '+2/+2' },
];

const ARMOR_LEATHERS = [
    { name: 'Direhide', cost: 1050, bonus: '+1' },
    { name: 'Primehide', cost: 4050, bonus: '+1/+1' },
    { name: 'Dragonscale', cost: 8050, bonus: '+2/+1' },
    { name: 'Astrahide', cost: 11550, bonus: '+2/+2' },
];

const ARTIFICE_PARTS = [
    { name: 'Tamahagane Artifice Parts', mult: 1, cSlots: 2 },
    { name: 'Mithril Artifice Parts', mult: 2, cSlots: 3 },
    { name: 'Orichalcum Artifice Parts', mult: 2, cSlots: 4 },
    { name: 'Escudo Artifice Parts', mult: 3, cSlots: 5 },
];

const WEAPON_SPECIALS: Array<{
    fx: string;
    metal: string;
    wood: string | null;
    cost: number;
    effect: string;
    dmgType?: string;
    burdenDelta?: number;
}> = [
    { fx: 'no-teleport', metal: 'Dark Iron', wood: 'Yugusbane', cost: 550, effect: 'Strikes prevent teleportation until end of target next turn.' },
    { fx: 'fiend-regen-off', metal: 'Silver', wood: 'Silver Oil', cost: 1050, effect: 'Disables Fiend Regeneration until start of your next turn.' },
    { fx: 'electrum-outsiders', metal: 'Electrum', wood: 'Electrum Oil', cost: 3050, effect: '+2 Electrum Power bonus vs Divines, Summons, or Otherworlders.' },
    { fx: 'burden-1', metal: 'Mycelite', wood: 'Mycelite Block', cost: 1550, burdenDelta: -1, effect: 'Reduces weapon burden by 1 (minimum 1).' },
    { fx: 'item-magic-immune', metal: 'Obsidian Steel', wood: 'Ebony Wood', cost: 550, effect: 'Weapon cannot be targeted by magical effects.' },
    { fx: 'indestructible', metal: 'Adamantite', wood: 'Lignum Vitae', cost: 2050, effect: 'Cannot be destroyed by non-adamantite/Lignum Vitae tools.' },
    { fx: 'dmg-holy', metal: 'Luxaeterna', wood: 'Luxaeterna Oil', cost: 1550, dmgType: 'Holy', effect: 'Changes physical damage type into Holy.' },
    { fx: 'dmg-dark', metal: 'Corvuskite', wood: 'Corvuskite Oil', cost: 1550, dmgType: 'Dark', effect: 'Changes physical damage type into Dark.' },
    { fx: 'dmg-arcane', metal: 'Arcanium', wood: 'Arcanium Oil', cost: 1550, dmgType: 'Arcane', effect: 'Changes physical damage type into Arcane.' },
    { fx: 'dmg-lightning', metal: 'Fulgarite', wood: 'Fulgarite Oil', cost: 1550, dmgType: 'Lightning', effect: 'Changes physical damage type into Lightning.' },
    { fx: 'dmg-water', metal: 'Vivinthal', wood: 'Vivinthal Oil', cost: 1550, dmgType: 'Water', effect: 'Changes physical damage type into Water.' },
    { fx: 'dmg-frost', metal: 'Glacite', wood: 'Glacite Oil', cost: 1550, dmgType: 'Frost', effect: 'Changes physical damage type into Frost.' },
    { fx: 'dmg-fire', metal: 'Salachar', wood: 'Salachar Oil', cost: 1550, dmgType: 'Fire', effect: 'Changes physical damage type into Fire.' },
    { fx: 'dmg-wind', metal: 'Sylphsteel', wood: 'Sylphsteel Oil', cost: 1550, dmgType: 'Wind', effect: 'Changes physical damage type into Wind.' },
    { fx: 'dmg-earth', metal: 'Ghimslag', wood: 'Ghimslag Oil', cost: 1550, dmgType: 'Earth', effect: 'Changes physical damage type into Earth.' },
    { fx: 'shieldbreaker', metal: 'Nullite', wood: 'Nullite Oil', cost: 2050, effect: 'Attacks gain Shieldbreaker.' },
    { fx: 'channeling', metal: 'Runesteel', wood: 'Runesteel Oil', cost: 1050, effect: 'Weapon can channel spells like a channeling weapon.' },
    { fx: 'no-hp-recovery', metal: 'Sepsium', wood: 'Sepsium Oil', cost: 2050, effect: 'Damaged creatures cannot recover HP (except regen) until your next turn.' },
    { fx: 'sunlight-pierce', metal: 'Sunsteel', wood: null, cost: 1550, effect: 'Full Pierce vs creatures weak to light or sunlight.' },
];

const ARMOR_DR_MATERIALS = [
    { element: 'Holy', name: 'Luxaeterna', dr: 5, cost: 1550 },
    { element: 'Dark', name: 'Corvuskite', dr: 5, cost: 1550 },
    { element: 'Arcane', name: 'Arcanium', dr: 5, cost: 1550 },
    { element: 'Water', name: 'Vivinthal', dr: 5, cost: 1550 },
    { element: 'Frost', name: 'Glacite', dr: 5, cost: 1550 },
    { element: 'Fire', name: 'Salachar', dr: 5, cost: 1550 },
    { element: 'Wind', name: 'Sylphsteel', dr: 5, cost: 1550 },
    { element: 'Lightning', name: 'Fulgarite', dr: 5, cost: 1550 },
    { element: 'Earth', name: 'Ghimslag', dr: 5, cost: 1550 },
];

function slugifyMod(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Return valid material/mod options for a catalog item (weapons, armor, shields, artifice). */
export function getMaterialModsForItem(item: {
    slug: string;
    name: string;
    type: string;
    subType: string;
    cost: number | null;
    craftingType?: string;
}): EquipmentModOption[] {
    const st = item.subType.toLowerCase();
    const t = item.type.toLowerCase();
    const baseCost = item.cost ?? 0;

    if (st.includes('shield') || /\bshield\b/i.test(item.name)) {
        return ARMOR_LEATHERS.map((m) => ({
            id: slugifyMod(m.name),
            name: m.name,
            kind: 'stat_material',
            appliesTo: 'shield',
            cost: m.cost,
            bonus: m.bonus,
            effect: `${m.bonus} shield material bonus (each point: +1 Gear Dodge OR +3 Gear Block).`,
        }));
    }

    if (st === 'armor' || (t === 'equipment' && /\barmor\b/i.test(item.name))) {
        return [
            ...ARMOR_LEATHERS.map((m) => ({
                id: slugifyMod(m.name),
                name: m.name,
                kind: 'stat_material' as const,
                appliesTo: 'armor' as const,
                cost: m.cost,
                bonus: m.bonus,
                effect: `${m.bonus} armor material bonus (each point: +1 Evasion & Dodge OR +1 Guard & +2 Block).`,
            })),
            ...ARMOR_DR_MATERIALS.map((m) => ({
                id: slugifyMod(m.name),
                name: m.name,
                kind: 'armor_dr_material' as const,
                appliesTo: 'armor' as const,
                cost: m.cost,
                element: m.element,
                dr: m.dr,
                effect: `Grants ${m.dr} Damage Reduction against ${m.element} damage (does not stack with other equipment DR of the same element).`,
            })),
        ];
    }

    if (t === 'artifice' && st !== 'weapon') {
        return ARTIFICE_PARTS.map((m) => ({
            id: slugifyMod(m.name),
            name: m.name,
            kind: 'artifice_parts',
            appliesTo: 'artifice',
            cost: Math.max(0, baseCost * m.mult),
            costMultiplier: m.mult,
            cSlots: m.cSlots,
            effect: `Grants ${m.cSlots} C-mod slots (cost = ${m.mult}x item base cost).`,
        }));
    }

    if (st.includes('weapon') || st === 'channeling weapon' || st === 'specialized weapon' || st === 'artisan weapon') {
        const isWood = item.craftingType === 'Carpentry' || CARPENTER_WEAPON_SLUGS.has(item.slug);
        const statList = isWood ? WOOD_MATERIALS : WEAPON_METALS;
        const kindTag = isWood ? 'wood_weapon' as const : 'metal_weapon' as const;
        const specials = WEAPON_SPECIALS
            .map((s) => {
                const label = isWood ? s.wood : s.metal;
                if (!label) return null;
                return {
                    id: slugifyMod(label),
                    name: label,
                    kind: 'special_material' as const,
                    appliesTo: kindTag,
                    cost: s.cost,
                    burdenDelta: s.burdenDelta,
                    damageType: s.dmgType,
                    effect: s.effect,
                };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);

        return [
            ...statList.map((m) => ({
                id: slugifyMod(m.name),
                name: m.name,
                kind: 'stat_material' as const,
                appliesTo: kindTag,
                cost: m.cost,
                bonus: m.bonus,
                effect: `${m.bonus} weapon material bonus to Focus & Power rolls (2H weapons note: +300 Clim extra handle/ingot at GM discretion).`,
            })),
            ...specials,
        ];
    }

    return [];
}

export function findMaterialModForItem(
    item: { slug: string; name: string; type: string; subType: string; cost: number | null; craftingType?: string },
    modQuery: string,
): EquipmentModOption | undefined {
    const q = slugifyMod(modQuery);
    return getMaterialModsForItem(item).find(
        (m) => m.id === q || slugifyMod(m.name) === q,
    );
}
