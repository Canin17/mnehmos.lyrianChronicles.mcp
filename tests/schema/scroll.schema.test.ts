/**
 * schema/scroll.ts deprecation culls (lyrian-todo-backlog census,
 * task_3e2c4c9c25de).
 *
 * Two 5e scroll schemas had ZERO callers anywhere (src + tests) once P7.5
 * moved the consumable surface to Lyrian Talismans: scroll-use validation
 * runs through useSpellScroll/validateScrollUse (engine/magic/scroll.ts)
 * and scroll creation through scroll_manage's inline CreateSchema. They are
 * deleted per the census's "delete zero-caller fields" option; every other
 * scroll symbol stays Kept at P12.4 with its blocker named in-file. The
 * talisman schemas (the P7.5 replacement) must survive the cull.
 */
import * as scrollSchema from '../../src/schema/scroll.js';

describe('schema/scroll.ts 5e culls', () => {
    it('drops the zero-caller 5e schemas and keeps the P7.5 talisman schemas', () => {
        // Deleted: zero callers anywhere after P7.5.
        expect('ScrollUsageValidationSchema' in scrollSchema).toBe(false);
        expect('CreateScrollRequestSchema' in scrollSchema).toBe(false);
        // Kept: the P7.5 consumable surface + the type-source scroll shape.
        expect('LyrianTalismanSchema' in scrollSchema).toBe(true);
        expect('LyrianTalismanActivationCostSchema' in scrollSchema).toBe(true);
        expect('ScrollPropertiesSchema' in scrollSchema).toBe(true);
        expect('ScrollUsageResultSchema' in scrollSchema).toBe(true);
    });
});