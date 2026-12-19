/**
 * Lyrian Chronicles v0.13.3 FILO (First-In, Last-Out) Reaction Stack.
 *
 * Pure resolver for the reaction chain ("Reactions", rulebook-0.13.3.md):
 *
 *   "Any ability that only uses RP is a reaction. Reactions can be used any
 *    time during an encounter in response to an action or reaction from
 *    another character. When reacting to another action, it follows the
 *    First in, Last out principle. The ability that was activated first gets
 *    resolved last. Any ability that is no longer valid due to for example
 *    the target moving out of range has its cost refunded and is treated as
 *    if it was not used."
 *
 *   Canonical example: "Ayra uses 2 AP to attack Enrin with a Heavy Attack
 *    from her sword. Enrin uses 1 RP in response to that to use her Evasive
 *    Maneuver skill, which lets her move 5ft away from Ayra. Since it was
 *    activated last, Enrin's reaction activates before Ayra's attack does and
 *    she makes her movement. Because the attack is now no longer valid due to
 *    Enrin no longer being in range, the attack is cancelled and Ayra is
 *    refunded the 2 AP she spent on the attack."
 *
 * Keywords (keywords.json):
 *   Trick Attack — "The target of the attack must spend double RP to react to
 *     a Trick Attack." pushReaction therefore doubles the reaction's RP cost
 *     when the frame directly below it on the stack is a Trick Attack, and
 *     refunds the doubled amount if the reaction is later cancelled.
 *   Instant — "Can be used while another action is resolving to temporarily
 *     interrupt it. The Instant ability resolves immediately and before any
 *     interrupted ability can resolve. The current action is cancelled and
 *     refunded if the target becomes invalid." An Instant frame is pushed on
 *     top of the stack, so FILO resolution runs it before the action it
 *     interrupts; the generic validate/cancel/refund path then handles the
 *     interrupted action exactly like the rulebook example.
 *
 * The world state is opaque (`S`): callers define its shape and encode the
 * rules in each frame's `validate` / `execute` closures. The engine only
 * guarantees ordering, the precondition re-check against the LIVE world
 * state (so a reaction resolved earlier can invalidate a frame below it),
 * and exact refunds. "LLM describes, engine validates."
 *
 * RP budgets: `createReactionStack` seeds each actor's remaining RP. A
 * reaction is validated against it (doubled for a Trick Attack) and deducted;
 * a cancelled reaction hands its RP back, matching "treated as if it was not
 * used". AP and Mana are not budgeted here — their refunds are reported in
 * the resolution for the caller to apply to the sheet. Actors without a
 * seeded budget are not affordability-checked (the doubling still applies).
 *
 * No engine imports: consumed by combat (P6) tool handlers.
 */

/** AP / RP / Mana costs of a single frame. */
export interface ReactionCosts {
    ap: number;
    rp: number;
    mana: number;
}

export type ReactionFrameKind = 'action' | 'reaction' | 'instant';

/** Outcome of a frame's precondition check at resolution time. */
export interface FrameValidation {
    valid: boolean;
    reason?: string;
}

/** Default world state shape; callers narrow it through the generic. */
export type ReactionWorldState = Record<string, unknown>;

/** One pending action on the stack. */
export interface ReactionFrame<S = ReactionWorldState> {
    id: string;
    actorId: string;
    actionName: string;
    kind: ReactionFrameKind;
    targetIds: string[];
    costs: ReactionCosts;
    /** Trick Attack keyword: reacting to this frame costs double RP. */
    isTrickAttack?: boolean;
    /** Instant keyword flag, stamped by pushInstant. */
    isInstant?: boolean;
    /** Re-checked against the live world state when the frame is popped. */
    validate?: (worldState: S) => FrameValidation;
    execute: (worldState: S) => S;
}

/**
 * The stack itself: pending frames bottom (first in) to top (last in), plus
 * the RP budget each actor may spend on reactions.
 */
export interface ReactionStack<S = ReactionWorldState> {
    frames: ReactionFrame<S>[];
    rpBudget: Record<string, number>;
}

/** What happened to one frame during resolution. */
export interface ReactionResolution {
    frameId: string;
    status: 'resolved' | 'cancelled';
    /** Exact costs handed back when a frame was cancelled. */
    refund?: ReactionCosts;
    reason?: string;
}

export interface ReactionStackResult<S = ReactionWorldState> {
    finalState: S;
    /** In resolution order: the top of the stack (last in) is resolved first. */
    resolutions: ReactionResolution[];
}

/**
 * Start an empty stack. `rpBudget` seeds each actor's remaining RP for
 * reaction affordability checks (e.g. Enrin's 2 + Agility); actors left out
 * are not checked.
 */
export function createReactionStack<S = ReactionWorldState>(
    rpBudget: Record<string, number> = {},
): ReactionStack<S> {
    return { frames: [], rpBudget: { ...rpBudget } };
}

/** Push an initiating action onto the stack. Returns the stored frame. */
export function pushAction<S>(
    stack: ReactionStack<S>,
    frame: ReactionFrame<S>,
): ReactionFrame<S> {
    const pushed: ReactionFrame<S> = { ...frame, kind: 'action' };
    stack.frames.push(pushed);
    return pushed;
}

/**
 * Push an Instant interrupt onto the top of the stack. FILO resolution runs
 * it immediately, before the action it interrupts; the interrupted action is
 * cancelled and refunded if the instant invalidates its target.
 */
export function pushInstant<S>(
    stack: ReactionStack<S>,
    frame: ReactionFrame<S>,
): ReactionFrame<S> {
    const pushed: ReactionFrame<S> = { ...frame, kind: 'instant', isInstant: true };
    stack.frames.push(pushed);
    return pushed;
}

/**
 * Push a reaction on top of the stack, validating its RP cost. When the
 * frame directly below (the trigger) is a Trick Attack, the reaction costs
 * double RP — "the target of the attack must spend double RP to react to a
 * Trick Attack" — and that doubled amount is what gets recorded and, if the
 * reaction is cancelled, refunded. Throws when the actor cannot afford it.
 */
export function pushReaction<S>(
    stack: ReactionStack<S>,
    frame: ReactionFrame<S>,
): ReactionFrame<S> {
    const trigger = stack.frames.at(-1);
    const doubled = trigger?.isTrickAttack === true;
    const rpCost = doubled ? frame.costs.rp * 2 : frame.costs.rp;

    const remaining: number | undefined = stack.rpBudget[frame.actorId];
    if (remaining !== undefined) {
        if (remaining < rpCost) {
            throw new Error(
                `${frame.actorId} cannot pay for "${frame.actionName}": reaction costs ` +
                    `${rpCost} RP` +
                    (doubled
                        ? ` (Trick Attack doubles the ${frame.costs.rp} RP base cost)`
                        : '') +
                    ` but only ${remaining} RP is left.`,
            );
        }
        stack.rpBudget[frame.actorId] = remaining - rpCost;
    }

    // Store the cost actually paid (doubled for a Trick Attack) so a later
    // cancellation refunds the exact amount.
    const pushed: ReactionFrame<S> = {
        ...frame,
        kind: 'reaction',
        costs: { ...frame.costs, rp: rpCost },
    };
    stack.frames.push(pushed);
    return pushed;
}

/**
 * Pop and resolve every frame in FILO order. Each popped frame is validated
 * against the LIVE world state first: an earlier-resolved reaction (e.g.
 * Enrin's Evasive Maneuver moving her out of melee reach) may have invalided
 * it, in which case the frame is cancelled, its exact costs refunded and its
 * RP returned to the actor's budget — "treated as if it was not used".
 * Valid frames are executed. Returns the final state and the per-frame
 * resolutions in resolution order.
 */
export function resolveStack<S>(
    stack: ReactionStack<S>,
    initialWorldState: S,
): ReactionStackResult<S> {
    let state = initialWorldState;
    const resolutions: ReactionResolution[] = [];

    let frame = stack.frames.pop();
    while (frame !== undefined) {
        const check = frame.validate?.(state);
        if (check !== undefined && !check.valid) {
            // Cancelled: refund the exact costs and hand the RP back.
            const refunded: number | undefined = stack.rpBudget[frame.actorId];
            if (refunded !== undefined) {
                stack.rpBudget[frame.actorId] = refunded + frame.costs.rp;
            }
            resolutions.push({
                frameId: frame.id,
                status: 'cancelled',
                refund: { ...frame.costs },
                reason: check.reason,
            });
        } else {
            state = frame.execute(state);
            resolutions.push({ frameId: frame.id, status: 'resolved' });
        }
        frame = stack.frames.pop();
    }

    return { finalState: state, resolutions };
}