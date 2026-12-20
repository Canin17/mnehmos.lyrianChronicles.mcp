# tests/contracts — locked canonical contract suite

`lyrian-system.contract.test.ts` is the **LOCKED MASTER GATE**: one fast,
self-contained Vitest file pinning the end-to-end invariants across all
five subsystems the engine ships:

1. **Class tiers / internal levels / the 188-class catalog** — tier census
   28/113/47, uniform 7-step ladder (internalLevel 0–7), Spirit Core
   separation (no character level), zero crashes / zero unverifiable
   requirement clauses.
2. **The 9-tab Discord character sheet** — the 9 approved tabs in
   select-menu order, NO Private Copy button, colon-tolerant
   `lyrian_sheet:<id>:<view>:<0|1>` customId round-trip + 100-char bound,
   gear zone grouping + burden/Clim totals, `ownerDiscordId` /
   `ownerDiscordName` footer.
3. **Portable `export_character` / `import_character`** — DB#1 → DB#2 full
   parity (row, derived stats, class tracks, breakthroughs, inventory,
   all 9 sheet tabs), owner fields preserved, `new_id` vs `error`
   collision handling, unit-of-work rollback safety.
4. **Premade Turn-0 & progressive disclosure** — all 4 premades return
   Scene 1 first in `listRecent()`, skill encounters start paused,
   `outline` / `list` / `current` + the PC/NPC agent `scene.ts` slice leak
   zero spoilers, `reveal_scene` / `reveal_secret` persist.
5. **Module assets** — `gm_only` hard-refused (`GM_ONLY_ASSET`), raw
   `source` stripped in `list_assets` and `maskEngineState`, valid
   `player` assets emit the `discordAsset` payload.

## Change control

- The file banner reads: **LOCKED CONTRACT TEST — DO NOT MODIFY WITHOUT
  EXPLICIT OWNER PERMISSION.**
- `.github/CODEOWNERS` protects `/tests/contracts/`. Enforcement needs
  branch protection with "Require review from Code Owners" enabled; until
  then the banner + this file are the process of record.
- Run it alone: `npm run test:contract` (~2s, 37 tests).

## Relationship to the unit tests

The unit test files under `tests/` keep their edge-case coverage — this
file does not replace them and no unit file was deleted for it. It is the
canonical cross-subsystem gate: a change here is a CONTRACT change (an
invariant moved) and needs explicit owner permission even when the unit
tests still pass.