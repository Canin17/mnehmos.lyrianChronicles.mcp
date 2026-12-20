import {
    ModuleAssetSchema,
    ModuleAssetKindSchema,
    ModuleAssetAudienceSchema,
    type ModuleAsset
} from '../../src/schema/module-asset.js';

const baseAsset = {
    id: 'skywrecked-flying-ship-decks',
    module: 'skywrecked-heist',
    name: 'Flying Ship (Decks).jpg',
    kind: 'battle_map',
    audience: 'player',
    source: 'assets/skywrecked-heist/Flying Ship (Decks).jpg',
    triggerHint: 'Show when the party boards the Vengeance Gale (Scene 2 infiltration).',
    contextForLlm: 'Unlabeled deck plan of the prototype skyship The Vengeance Gale.'
};

describe('ModuleAssetKindSchema', () => {
    it('accepts the four asset kinds', () => {
        expect(ModuleAssetKindSchema.safeParse('handout').success).toBe(true);
        expect(ModuleAssetKindSchema.safeParse('battle_map').success).toBe(true);
        expect(ModuleAssetKindSchema.safeParse('scene_art').success).toBe(true);
        expect(ModuleAssetKindSchema.safeParse('token').success).toBe(true);
    });

    it('rejects an unclassified kind', () => {
        expect(ModuleAssetKindSchema.safeParse('map').success).toBe(false);
        expect(ModuleAssetKindSchema.safeParse('').success).toBe(false);
        expect(ModuleAssetKindSchema.safeParse(undefined).success).toBe(false);
    });
});

describe('ModuleAssetAudienceSchema', () => {
    it('accepts player and gm_only', () => {
        expect(ModuleAssetAudienceSchema.safeParse('player').success).toBe(true);
        expect(ModuleAssetAudienceSchema.safeParse('gm_only').success).toBe(true);
    });

    it('rejects anything else', () => {
        expect(ModuleAssetAudienceSchema.safeParse('gm').success).toBe(false);
        expect(ModuleAssetAudienceSchema.safeParse('GM_ONLY').success).toBe(false);
        expect(ModuleAssetAudienceSchema.safeParse('public').success).toBe(false);
    });
});

describe('ModuleAssetSchema', () => {
    it('validates a complete player-facing asset', () => {
        const result = ModuleAssetSchema.safeParse(baseAsset);
        expect(result.success).toBe(true);
    });

    it('requires id, module, name, kind and audience', () => {
        for (const key of ['id', 'module', 'name', 'kind', 'audience'] as const) {
            const { [key]: _omit, ...rest } = baseAsset;
            expect(ModuleAssetSchema.safeParse(rest).success).toBe(false);
        }
    });

    it('rejects empty-string identity fields', () => {
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, id: '' }).success).toBe(false);
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, module: '' }).success).toBe(false);
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, name: '' }).success).toBe(false);
    });

    it('rejects an invalid kind and an invalid audience', () => {
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, kind: 'poster' }).success).toBe(false);
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, audience: 'everyone' }).success).toBe(false);
    });

    it('requires triggerHint and contextForLlm on player assets', () => {
        const withoutHint = { ...baseAsset, triggerHint: undefined };
        const withoutContext = { ...baseAsset, contextForLlm: undefined };
        expect(ModuleAssetSchema.safeParse(withoutHint).success).toBe(false);
        expect(ModuleAssetSchema.safeParse(withoutContext).success).toBe(false);

        const result = ModuleAssetSchema.safeParse(withoutHint);
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.error.issues.some(i => i.path.includes('triggerHint'))).toBe(true);
        }
    });

    it('rejects whitespace-only hints on player assets', () => {
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, triggerHint: '   ' }).success).toBe(false);
        expect(ModuleAssetSchema.safeParse({ ...baseAsset, contextForLlm: '\n\t' }).success).toBe(false);
    });

    it('does not require the hints on gm_only assets', () => {
        const gmMap = {
            id: 'skywrecked-dm-ship-map',
            module: 'skywrecked-heist',
            name: 'dm ship map.png',
            kind: 'battle_map',
            audience: 'gm_only',
            source: 'assets/skywrecked-heist/dm ship map.png'
        };
        expect(ModuleAssetSchema.safeParse(gmMap).success).toBe(true);
    });

    it('makes source optional (text-only handouts)', () => {
        const textHandout = {
            id: 'a-grave-mistake-letter-of-investigation',
            module: 'a-grave-mistake',
            name: 'Player Handout 2: The Letter Of Investigation',
            kind: 'handout',
            audience: 'player',
            triggerHint: 'Show at the guild commission (adventure start).',
            contextForLlm: 'Guild letter commissioning the investigation of the Woodcutter\'s House.'
        };
        expect(ModuleAssetSchema.safeParse(textHandout).success).toBe(true);
    });

    it('infers the ModuleAsset type from the schema', () => {
        const asset: ModuleAsset = baseAsset;
        expect(asset.audience).toBe('player');
        expect(asset.kind).toBe('battle_map');
    });
});
