import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { computePlayerStats, fetchPlayerGameLog } from "../api/espn";
import {
    fetchLeague,
    fetchLeagueActuals,
    fetchMyRosterAtWeekEnd,
    type League,
    type LeagueActuals,
    type LeaguePlayer,
} from "../api/espnFantasy";
import { persistMeta } from "../queryPersist";
import { ESPN_SEASON, WEEKS } from "../types";
import type { EspnLeagueCredentials, PlayerEntry, PlayerGameLog, RosterScenario, StatLine, TimeWindow } from "../types";
import { playerPerGameLine, rankAll, sumLines, swapPlayers, type CatRanks } from "../utils/categoryRanks";
import { tradeNet } from "../utils/finder";
import type { FinderCandidate } from "../utils/finder";
import { createLimiter } from "../utils/limit";
import { compareScenario, planWeekSwap, scenarioFromRoster, type ScenarioComparison } from "../utils/scenario";
import { weekLineFromLog } from "../utils/weekStats";

const HOUR = 1000 * 60 * 60;
const limit = createLimiter(8);

export interface BacktestWeek {
    period: number;
    label: string;
    comparison: ScenarioComparison;
    droppedIds: string[];
    addedIds: string[];
    missingIds: string[];
}

export interface TeamStanding {
    id: number;
    name: string;
    line: StatLine;
    ranks: CatRanks;
}

export interface CategoryRanksData {
    isLoading: boolean;
    error: string | null;
    // loaded / total player game logs
    progress: { loaded: number; total: number };
    league: League | null;
    myTeamId: number | null;
    myRoster: LeaguePlayer[];
    // Head-to-Head roster as a swap from my ESPN roster, and the roster being edited (same
    // shape; equals `baseline` until the user edits it)
    baseline: RosterScenario;
    scenario: RosterScenario;
    projection: ScenarioComparison | null;
    standings: TeamStanding[];
    backtest: BacktestWeek[];
    // Players with no usable game log (excluded from totals)
    missingLogIds: string[];
    includeIR: boolean;
    // Both-sides effect of taking a player from another team
    trade: ((before: RosterScenario, after: RosterScenario, c: FinderCandidate, giveId: string | null) => ReturnType<typeof tradeNet>) | null;
    // Ranks any hypothetical roster (a swap from my ESPN roster) the way the tab ranks the editor's
    evaluate: ((spec: RosterScenario) => { projection: ScenarioComparison | null; backtest: BacktestWeek[] }) | null;
}

export function useCategoryRanks(
    creds: EspnLeagueCredentials | null,
    timeWindow: TimeWindow,
    edited: RosterScenario | null,
    headToHead: PlayerEntry[],
    // Count players on IR as part of every team (the base team, not a scenario change)
    includeIR = false,
): CategoryRanksData {
    const enabled = !!creds;
    const leagueKey = creds?.leagueId ?? "";

    const leagueQ = useQuery({
        queryKey: ["league", leagueKey, ESPN_SEASON, "current"],
        queryFn: () => fetchLeague(creds!),
        enabled,
        staleTime: 15 * 60 * 1000,
    });
    const actualsQ = useQuery({
        queryKey: ["leagueActuals", leagueKey, ESPN_SEASON],
        queryFn: () => fetchLeagueActuals(creds!),
        enabled,
        // Finished weeks never change, but a new week completes every Sunday night
        staleTime: HOUR,
        meta: persistMeta,
    });

    const league = leagueQ.data ?? null;
    const actuals: LeagueActuals | undefined = actualsQ.data;
    const myTeamId = league?.myTeamId ?? null;

    // Completed weeks, as app weeks (week N = ESPN matchup period N)
    const pastWeeks = useMemo(
        () => (actuals ? WEEKS.filter((w) => Number(w.key.replace(/\D/g, "")) < actuals.currentPeriod) : []),
        [actuals],
    );

    // Who was on my team when each past week ended. Immutable once the week is over.
    const rosterQs = useQueries({
        queries: pastWeeks.map((w) => ({
            queryKey: ["myRosterAtWeekEnd", leagueKey, ESPN_SEASON, w.key],
            queryFn: () => fetchMyRosterAtWeekEnd(creds!, w),
            enabled,
            staleTime: Infinity,
            meta: persistMeta,
        })),
    });

    const myTeam = league?.teams.find((t) => t.id === myTeamId);

    // "Current" is the Head-to-Head roster, expressed relative to my ESPN roster. With no
    // Head-to-Head roster there's nothing to compare against, so fall back to ESPN's.
    const baseline = useMemo<RosterScenario>(
        () =>
            myTeam && headToHead.length
                ? scenarioFromRoster(myTeam.players, headToHead)
                : { dropIds: [], adds: [] },
        [myTeam, headToHead],
    );
    const scenario = edited ?? baseline;

    // Every player whose log we need: all active players on all teams, plus anyone added
    const playerIds = useMemo(() => {
        const ids = new Set<string>();
        for (const t of league?.teams ?? []) for (const p of t.players) if ((includeIR && t.id === myTeamId) || !p.isInjuredReserve) ids.add(p.espnId);
        for (const a of [...scenario.adds, ...baseline.adds]) ids.add(a.espnId);
        return [...ids];
    }, [league, myTeamId, scenario.adds, baseline.adds, includeIR]);

    const logQs = useQueries({
        queries: playerIds.map((id) => ({
            queryKey: ["playerStats", id],
            queryFn: () => limit(() => fetchPlayerGameLog(id)),
            // Finished games never change, so only refetch occasionally to pick up new ones
            staleTime: 6 * HOUR,
            meta: persistMeta,
        })),
    });

    const logs = useMemo(() => {
        const m = new Map<string, PlayerGameLog>();
        playerIds.forEach((id, i) => {
            const d = logQs[i]?.data;
            if (d) m.set(id, d);
        });
        return m;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playerIds, logQs.map((q) => q.dataUpdatedAt).join(",")]);

    const settled = logQs.filter((q) => !q.isLoading).length;
    const missingLogIds = playerIds.filter((id, i) => !logQs[i]?.isLoading && !logs.has(id));

    // Everything that doesn't depend on the roster being edited: league-wide totals, and each completed
    // week's actual totals. `evaluate` then ranks any hypothetical roster against them.
    const model = useMemo(() => {
        if (!league || myTeamId == null) return null;

        const perGame = (id: string): StatLine | undefined => {
            const log = logs.get(id);
            return log ? playerPerGameLine(computePlayerStats(log, timeWindow)) : undefined;
        };

        // ── Projection: per-game averages, summed over each team's active players
        const teamLines = new Map<number, StatLine>();
        for (const t of league.teams) {
            const ls = t.players.filter((p) => (includeIR && t.id === myTeamId) || !p.isInjuredReserve).flatMap((p) => perGame(p.espnId) ?? []);
            teamLines.set(t.id, sumLines(ls));
        }
        const ids = league.teams.map((t) => t.id);
        const ranked = rankAll(ids.map((id) => teamLines.get(id)!));
        const standings: TeamStanding[] = league.teams.map((t, i) => ({
            id: t.id,
            name: t.name,
            line: teamLines.get(t.id)!,
            ranks: ranked[i],
        }));

        // ── Backtest inputs: actual weekly totals per team, and who was on my team at week's end
        const weeks = pastWeeks.flatMap((w, i) => {
            const period = Number(w.key.replace(/\D/g, ""));
            const actualByTeam = actuals?.byPeriod[period];
            const roster = rosterQs[i]?.data;
            if (!actualByTeam || !roster) return [];
            return [{
                w,
                period,
                lines: new Map(Object.entries(actualByTeam).map(([id, l]) => [Number(id), l])),
                onRoster: new Set(roster.playerIds),
            }];
        });

        // My IR players. With IR included they're already in my team's line, so a roster spec must not
        // also "add" them; with it off they can't be dropped (they aren't in the line to begin with).
        const myIR = (myTeam?.players ?? []).filter((p) => p.isInjuredReserve);
        const myIRIds = new Set(myIR.map((p) => p.espnId));
        const normalize = (spec: RosterScenario): RosterScenario =>
            includeIR
                ? { dropIds: spec.dropIds, adds: spec.adds.filter((a) => !myIRIds.has(a.espnId)) }
                : { dropIds: spec.dropIds.filter((id) => !myIRIds.has(id)), adds: spec.adds };

        const swapLines = (raw: RosterScenario) => {
            const spec = normalize(raw);
            return {
                dropLines: spec.dropIds.flatMap((id) => perGame(id) ?? []),
                addLines: spec.adds.flatMap((a) => perGame(a.espnId) ?? []),
            };
        };

        /** Ranks a roster (as a swap from my ESPN roster) against the Head-to-Head baseline, for the
         *  projection and for every completed week. */
        const evaluate = (spec: RosterScenario) => {
            const sc = swapLines(spec);
            const projection = compareScenario(teamLines, myTeamId, sc.dropLines, sc.addLines, swapLines(baseline));

            const backtest: BacktestWeek[] = [];
            for (const wk of weeks) {
                const weekLine = (id: string) => weekLineFromLog(logs.get(id)!, wk.w.start, wk.w.end).line;
                const swapFor = (raw: RosterScenario) => {
                    // Past weeks' actual totals only counted my active players, so with IR included my IR
                    // players are added back (unless the roster drops them); they aren't in `onRoster`
                    const r = normalize(raw);
                    const irBack = includeIR ? myIR.filter((p) => !r.dropIds.includes(p.espnId)).map((p) => p.espnId) : [];
                    const dropIds = includeIR ? r.dropIds.filter((id) => !myIRIds.has(id)) : r.dropIds;
                    const swap = planWeekSwap(dropIds, [...r.adds.map((a) => a.espnId), ...irBack], wk.onRoster, (id) => logs.has(id));
                    return {
                        swap,
                        lines: { dropLines: swap.droppedIds.map(weekLine), addLines: swap.addedIds.map(weekLine) },
                    };
                };
                const a = swapFor(spec);
                const base = swapFor(baseline);
                const swap = { ...a.swap, missingIds: [...new Set([...a.swap.missingIds, ...base.swap.missingIds])] };
                const comparison = compareScenario(wk.lines, myTeamId, a.lines.dropLines, a.lines.addLines, base.lines);
                if (comparison) backtest.push({ period: wk.period, label: `Wk ${wk.period}`, comparison, ...swap });
            }
            return { projection, backtest };
        };

        // Both-sides effect of taking a player from another team (for the Player finder's net column)
        const myLine = (spec: RosterScenario) => {
            const sc = swapLines(spec);
            return swapPlayers(teamLines.get(myTeamId)!, sc.dropLines, sc.addLines);
        };
        const trade = (before: RosterScenario, after: RosterScenario, c: FinderCandidate, giveId: string | null) =>
            tradeNet({
                teamLines,
                myTeamId,
                ownerId: c.ownerId,
                myBefore: myLine(before),
                myAfter: myLine(after),
                playerLine: perGame(c.espnId),
                giveLine: giveId ? perGame(giveId) ?? null : null,
            });

        return { standings, evaluate, trade };
    }, [league, myTeamId, myTeam, includeIR, logs, timeWindow, baseline, pastWeeks, actuals, rosterQs.map((q) => q.dataUpdatedAt).join(",")]);

    const result = useMemo(
        () =>
            model
                ? { standings: model.standings, ...model.evaluate(scenario) }
                : { projection: null, standings: [] as TeamStanding[], backtest: [] as BacktestWeek[] },
        [model, scenario],
    );

    const firstError = [leagueQ, actualsQ].find((q) => q.error)?.error;

    return {
        isLoading: leagueQ.isLoading || actualsQ.isLoading || rosterQs.some((q) => q.isLoading),
        error: firstError ? (firstError instanceof Error ? firstError.message : String(firstError)) : null,
        progress: { loaded: settled, total: playerIds.length },
        league,
        myTeamId,
        myRoster: myTeam?.players ?? [],
        baseline,
        scenario,
        missingLogIds,
        includeIR,
        evaluate: model?.evaluate ?? null,
        trade: model?.trade ?? null,
        ...result,
    };
}
