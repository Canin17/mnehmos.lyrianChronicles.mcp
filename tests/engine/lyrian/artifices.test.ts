/**
 * Lyrian Chronicles v0.13.3 — Artifices, fuel shells & weapon attachments
 * engine tests (P8.7).
 *
 * Canon: rulebook-0.13.3.md § "Artifices":
 * - "They are powered by small 'magical fuel shells', which are containers of
 *   magical fuel of varying sizes."
 * - "Reload Artifice (Small Shell): 2 AP. You reload an artifice item with a
 *   small shell in your possession."
 * - "Reload Artifice (Medium Shell): 1 Minute. You reload an artifice item
 *   with a medium shell in your possession."
 * - "Activate Artifice: Using an artifice is free unless stated otherwise.
 *   Some artifices can only be used after certain events. Each artifice can
 *   only be used once per turn unless stated otherwise."
 * - "Artifice attachments are artifices that attach to another weapon, such
 *   as the Buster Weapon artifice."
 * - "Only regularly crafted weapons have a 'slot' available for such an
 *   artifice and only one attachment can be attached."
 * - "Artifice weapons and unique weapons such as Astra Relics generally
 *   don't have an attachment slot and cannot take artifices."
 *
 * Item canon (config/lyrian-v0.13.3-runtime.json):
 * - Buster Weapon: Artifice/Weapon Attachment, shellSize 'S', "1 shell per
 *   use", activationCost '0 AP' (the rulebook's named attachment example).
 * - Refractor Gun: Artifice/Weapon, shellSize 'S', "1 shell per encounter".
 * - Polaris Pair / Timeworn Katana: Astra Relic (no shell fields).
 */
import {
  ATTACHMENT_SLOTS_BY_WEAPON_KIND,
  MEDIUM_SHELL_RELOAD_MINUTES,
  SMALL_SHELL_RELOAD_AP_COST,
  activateArtifice,
  attachToWeapon,
  createArtifice,
  reloadArtifice,
  startNewTurn,
  toggleArtifice,
  type LyrianArtificeAttachmentDef,
  type LyrianArtificeDef,
  type LyrianWeaponAttachmentTarget,
} from '../../../src/engine/lyrian/artifices';

/** Buster Weapon — Artifice/Weapon Attachment, "1 shell per use", 0 AP. */
const busterWeapon: LyrianArtificeAttachmentDef = {
  id: 'buster-weapon',
  name: 'Buster Weapon',
};

/** Refractor Gun — Artifice/Weapon, shellSize 'S', "1 shell per encounter". */
const refractorGun: LyrianArtificeDef = {
  id: 'refractor-gun',
  name: 'Refractor Gun',
  shellSize: 'small',
  durationRounds: 6, // 1 minute = 6 rounds (canon conversion)
};

/** Build a loaded, fresh artifice for the activation/toggle tests. */
const loadedArtifice = (shells = 1) => {
  let state = createArtifice(refractorGun);
  for (let i = 0; i < shells; i++) {
    state = reloadArtifice(state, { shellSize: 'small', inCombat: true }).state;
  }
  return state;
};

describe('createArtifice', () => {
  it('seeds an empty, inactive artifice carrying its definition', () => {
    expect(createArtifice(refractorGun)).toEqual({
      id: 'refractor-gun',
      name: 'Refractor Gun',
      shellSize: 'small',
      durationRounds: 6,
      loadedShells: 0,
      active: false,
      durationRoundsRemaining: 0,
      activatedArtificeThisTurn: false,
    });
  });

  it('validates the definition', () => {
    expect(() =>
      createArtifice({ ...refractorGun, durationRounds: 0 }),
    ).toThrow(/at least 1 round/);
    expect(() =>
      createArtifice({ ...refractorGun, shellSize: 'large' as never }),
    ).toThrow(/Unknown fuel shell size/);
    expect(() =>
      createArtifice({ ...refractorGun, name: '' }),
    ).toThrow(/missing a name/);
  });
});

describe('reloadArtifice', () => {
  it('charges 2 AP for a small shell reload in combat and loads the shell', () => {
    expect(SMALL_SHELL_RELOAD_AP_COST).toBe(2);
    const before = createArtifice(refractorGun);
    const snapshot = JSON.parse(JSON.stringify(before));
    const result = reloadArtifice(before, { shellSize: 'small', inCombat: true });
    expect(result.apCost).toBe(2);
    expect(result.timeCostMinutes).toBeNull();
    expect(result.state.loadedShells).toBe(1);
    // Pure engine: the input state is never mutated.
    expect(before).toEqual(snapshot);
  });

  it('charges no AP for a small shell reload out of combat', () => {
    const result = reloadArtifice(createArtifice(refractorGun), {
      shellSize: 'small',
      inCombat: false,
    });
    expect(result.apCost).toBe(0);
    expect(result.state.loadedShells).toBe(1);
  });

  it('charges 1 minute out of combat for a medium shell reload', () => {
    expect(MEDIUM_SHELL_RELOAD_MINUTES).toBe(1);
    const result = reloadArtifice(createArtifice(refractorGun), {
      shellSize: 'medium',
      inCombat: false,
    });
    expect(result.timeCostMinutes).toBe(1);
    expect(result.apCost).toBe(0);
    expect(result.state.loadedShells).toBe(1);
  });

  it('rejects a combat reload of a medium shell', () => {
    // "Reload Artifice (Medium Shell): 1 Minute" — out of combat only.
    expect(() =>
      reloadArtifice(createArtifice(refractorGun), {
        shellSize: 'medium',
        inCombat: true,
      }),
    ).toThrow(/medium shell cannot be reloaded in combat/);
  });

  it('rejects unknown shell sizes', () => {
    expect(() =>
      reloadArtifice(createArtifice(refractorGun), {
        shellSize: 'large' as never,
        inCombat: true,
      }),
    ).toThrow(/Unknown fuel shell size/);
  });
});

describe('activateArtifice', () => {
  it('is free, consumes one loaded shell and runs for the artifice duration', () => {
    // Free (0 AP): activation takes no AP budget — it cannot fail on AP.
    let state = loadedArtifice(2);
    state = activateArtifice(state);
    expect(state.active).toBe(true);
    expect(state.durationRoundsRemaining).toBe(6);
    expect(state.activatedArtificeThisTurn).toBe(true);
    // "consumes 1 loaded fuel shell on trigger" — 2 loaded, 1 consumed.
    expect(state.loadedShells).toBe(1);
  });

  it('rejects a second activation in the same turn', () => {
    // "Each artifice can only be used once per turn unless stated otherwise."
    const state = activateArtifice(loadedArtifice(2));
    expect(() => activateArtifice(state)).toThrow(/once per turn/);
  });

  it('rejects activation with no loaded fuel shell', () => {
    expect(() => activateArtifice(createArtifice(refractorGun))).toThrow(
      /no loaded fuel shell/,
    );
  });
});

describe('toggleArtifice', () => {
  it('toggles on and off freely while fuel duration remains', () => {
    const state = activateArtifice(loadedArtifice(1));
    const off = toggleArtifice(state);
    expect(off.active).toBe(false);
    expect(off.durationRoundsRemaining).toBe(6); // toggle costs nothing
    const backOn = toggleArtifice(off);
    expect(backOn.active).toBe(true);
    expect(backOn.loadedShells).toBe(0); // no second shell consumed
  });

  it('rejects toggling once the fuel duration is exhausted', () => {
    let state = activateArtifice(loadedArtifice(1));
    for (let i = 0; i < 6; i++) {
      state = startNewTurn(state);
    }
    expect(state.durationRoundsRemaining).toBe(0);
    expect(() => toggleArtifice(state)).toThrow(/no fuel duration/);
  });
});

describe('startNewTurn', () => {
  it('resets the once-per-turn activation flag so the artifice can fire again', () => {
    let state = activateArtifice(loadedArtifice(2));
    expect(() => activateArtifice(state)).toThrow(/once per turn/);

    state = startNewTurn(state);
    expect(state.activatedArtificeThisTurn).toBe(false);
    // New turn: re-activation is legal and consumes the second loaded shell.
    state = activateArtifice(state);
    expect(state.loadedShells).toBe(0);
    expect(state.active).toBe(true);
  });

  it('burns one round of fuel duration and powers the artifice off at zero', () => {
    let state = activateArtifice(loadedArtifice(1)); // 6 rounds
    for (let i = 0; i < 5; i++) {
      state = startNewTurn(state);
    }
    expect(state.durationRoundsRemaining).toBe(1);
    expect(state.active).toBe(true);
    state = startNewTurn(state);
    expect(state.durationRoundsRemaining).toBe(0);
    expect(state.active).toBe(false); // fuel exhausted -> off
  });
});

describe('attachToWeapon', () => {
  const craftedWeapon: LyrianWeaponAttachmentTarget = {
    id: 'longsword-1',
    kind: 'crafted',
  };
  const artificeWeapon: LyrianWeaponAttachmentTarget = {
    id: 'refractor-gun-1',
    kind: 'artifice-weapon',
  };
  const astraRelic: LyrianWeaponAttachmentTarget = {
    id: 'polaris-pair-1',
    kind: 'astra-relic',
  };

  it('attaches to a regularly crafted weapon (1 slot)', () => {
    expect(ATTACHMENT_SLOTS_BY_WEAPON_KIND.crafted).toBe(1);
    expect(attachToWeapon(craftedWeapon, busterWeapon)).toEqual({
      weaponId: 'longsword-1',
      weaponKind: 'crafted',
      attachment: busterWeapon,
    });
  });

  it('rejects a second attachment — "only one attachment can be attached"', () => {
    const weapon: LyrianWeaponAttachmentTarget = {
      ...craftedWeapon,
      attachment: { id: 'silencer', name: 'Silencer' },
    };
    expect(() => attachToWeapon(weapon, busterWeapon)).toThrow(
      /only one attachment/,
    );
  });

  it('rejects Artifice Weapons — no attachment slot', () => {
    expect(ATTACHMENT_SLOTS_BY_WEAPON_KIND['artifice-weapon']).toBe(0);
    expect(() => attachToWeapon(artificeWeapon, busterWeapon)).toThrow(
      /no attachment slot/,
    );
  });

  it('rejects Astra Relics — no attachment slot', () => {
    expect(ATTACHMENT_SLOTS_BY_WEAPON_KIND['astra-relic']).toBe(0);
    expect(() => attachToWeapon(astraRelic, busterWeapon)).toThrow(
      /no attachment slot/,
    );
  });

  it('rejects unknown weapon kinds', () => {
    expect(() =>
      attachToWeapon(
        { id: 'w-1', kind: 'runeblade' as never },
        busterWeapon,
      ),
    ).toThrow(/Unknown weapon kind/);
  });

  it('validates the attachment definition', () => {
    expect(() =>
      attachToWeapon(craftedWeapon, { id: 'x', name: '' }),
    ).toThrow(/missing a name/);
  });
});