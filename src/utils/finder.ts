import type { RosterScenario, StatLine } from "../types";
import { CATEGORIES, rankAgainst, rankDelta, swapPlayers, type CatKey } from "./categoryRanks";
import type { ScenarioComparison } from "./scenario";

export interface FinderCandidate {
    espnId: string;
    name: string;
    teamId: string;
    teamAbbr: string;
    ownerId: number;
    ownerName: string;
}

export interface FinderRow {
    candidate: FinderCandidate;
    // Places gained per category in the projection (positive = moved toward 1st)
    projectionDelta: Record<CatKey, number>;
    projectionTotal: number;
    // Average places gained per completed week in the backtest
    backtestAvg: number;
    // Both sides of the trade (projection): my places gained, and the other team's
    net: { mine: number; theirs: number; total: number } | null;
}

export interface TradeInput {
    teamLines: Map<number, StatLine>;
    myTeamId: number;
    ownerId: number;
    // My team's line before and after the roster change
    myBefore: StatLine;
    myAfter: StatLine;
    // Per-game lines of the player I get and (optionally) the one I send back
    playerLine: StatLine | undefined;
    giveLine: StatLine | null;
}

/**
 * Places gained by me and by the other team if I take `player` from them (sending `give` back).
 * Unlike a plain add, both teams change together: they lose the player (and gain the give-up
 * player), and each is ranked against everyone else including the other's new line.
 */
export function tradeNet(t: TradeInput): { mine: number; theirs: number; total: number } | null {
    const owner = t.teamLines.get(t.ownerId);
    if (!owner || !t.playerLine) return null;
    const ownerAfter = swapPlayers(owner, [t.playerLine], t.giveLine ? [t.giveLine] : []);

    const field = (self: number, overrides: [number, StatLine][]) => {
        const o = new Map(overrides);
        return [...t.teamLines.entries()].filter(([id]) => id !== self).map(([id, l]) => o.get(id) ?? l);
    };
    const places = (before: ReturnType<typeof rankAgainst>, after: ReturnType<typeof rankAgainst>) =>
        CATEGORIES.reduce((sum, c) => sum + (before[c.key].rank - after[c.key].rank), 0);

    const mine = places(
        rankAgainst(t.myBefore, field(t.myTeamId, [])),
        rankAgainst(t.myAfter, field(t.myTeamId, [[t.ownerId, ownerAfter]])),
    );
    const theirs = places(
        rankAgainst(owner, field(t.ownerId, [[t.myTeamId, t.myBefore]])),
        rankAgainst(ownerAfter, field(t.ownerId, [[t.myTeamId, t.myAfter]])),
    );
    return { mine, theirs, total: mine + theirs };
}

type Evaluate = (spec: RosterScenario) => {
    projection: ScenarioComparison | null;
    backtest: { comparison: ScenarioComparison }[];
};

const sumDelta = (before: ScenarioComparison, after: ScenarioComparison) => {
    const d = rankDelta(before.scenario.ranks, after.scenario.ranks);
    return { d, total: CATEGORIES.reduce((s, c) => s + d[c.key], 0) };
};

/** `scenario` with `giveId` taken out (dropped if it's an ESPN-roster player, un-added if not) */
export function withoutPlayer(scenario: RosterScenario, giveId: string | null, onEspnRoster: (id: string) => boolean): RosterScenario {
    if (!giveId) return scenario;
    if (onEspnRoster(giveId)) {
        return scenario.dropIds.includes(giveId) ? scenario : { ...scenario, dropIds: [...scenario.dropIds, giveId] };
    }
    return { ...scenario, adds: scenario.adds.filter((a) => a.espnId !== giveId) };
}

/**
 * For each candidate: how many category places does adding him (optionally giving up `giveId`) gain
 * over the roster as currently edited, i.e. the net effect of the whole swap? The projection/backtest columns leave other teams as they are,
 * like every add in this tab; `trade` (optional) adds the both-sides view for the net column.
 */
export function rankCandidates(
    candidates: FinderCandidate[],
    scenario: RosterScenario,
    giveId: string | null,
    onEspnRoster: (id: string) => boolean,
    evaluate: Evaluate,
    trade?: (before: RosterScenario, after: RosterScenario, c: FinderCandidate, giveId: string | null) => ReturnType<typeof tradeNet>,
): FinderRow[] {
    // Gains are measured from the roster as edited (still holding the player being given up), so
    // the cost of losing him counts against the candidate rather than vanishing.
    const start = withoutPlayer(scenario, giveId, onEspnRoster);
    const ref = evaluate(scenario);
    if (!ref.projection) return [];

    return candidates.flatMap((c) => {
        const nextSpec = {
            ...start,
            adds: [...start.adds, { espnId: c.espnId, name: c.name, teamId: c.teamId, teamAbbr: c.teamAbbr }],
        };
        const next = evaluate(nextSpec);
        if (!next.projection) return [];
        const proj = sumDelta(ref.projection!, next.projection);
        const weekly = ref.backtest.map((w, i) => (next.backtest[i] ? sumDelta(w.comparison, next.backtest[i].comparison).total : 0));
        const backtestAvg = weekly.length ? weekly.reduce((s, x) => s + x, 0) / weekly.length : 0;
        return [{ candidate: c, projectionDelta: proj.d, projectionTotal: proj.total, backtestAvg, net: trade?.(scenario, nextSpec, c, giveId) ?? null }];
    });
}
