import { describe, expect, it } from "vitest";
import { rankCandidates, tradeNet, withoutPlayer, type FinderCandidate } from "./finder";
import { EMPTY_LINE } from "./categoryRanks";
import { compareScenario } from "./scenario";
import type { RosterScenario, StatLine } from "../types";

const line = (o: Partial<StatLine>): StatLine => ({ ...EMPTY_LINE, ...o });
const cand = (espnId: string): FinderCandidate => ({ espnId, name: espnId, teamId: "1", teamAbbr: "X", ownerId: 2, ownerName: "T2" });

// my team (id 1) and two rivals; players' per-game points
const teams = new Map<number, StatLine>([[1, line({ pts: 80 })], [2, line({ pts: 90 })], [3, line({ pts: 100 })]]);
const players: Record<string, StatLine> = { small: line({ pts: 5 }), mid: line({ pts: 15 }), big: line({ pts: 30 }), mine: line({ pts: 20 }) };

const evaluate = (spec: RosterScenario) => {
    const drops = spec.dropIds.map((id) => players[id]);
    const adds = spec.adds.map((a) => players[a.espnId]);
    const projection = compareScenario(teams, 1, drops, adds);
    return { projection, backtest: [{ comparison: projection! }] };
};
const empty: RosterScenario = { dropIds: [], adds: [] };

describe("rankCandidates", () => {
    it("scores a candidate by the places he gains over the current editor roster", () => {
        const rows = rankCandidates([cand("small"), cand("mid"), cand("big")], empty, null, () => false, evaluate);
        const total = (id: string) => rows.find((r) => r.candidate.espnId === id)!.projectionTotal;
        expect(total("small")).toBe(0); // 85 still 3rd
        expect(total("mid")).toBe(1); // 95 passes 90
        expect(total("big")).toBe(2); // 110 passes both
        expect(rows.find((r) => r.candidate.espnId === "big")!.projectionDelta.pts).toBe(2);
        expect(rows.find((r) => r.candidate.espnId === "big")!.backtestAvg).toBe(2);
    });

    it("counts the cost of the player given up, measured from the roster before the swap", () => {
        // me 95 (2nd) behind 100, ahead of 90. Swapping 'mine' (20) for 'small' (5) leaves 80 (3rd): -1.
        // (Measuring from the roster already without 'mine', 75, would wrongly show 0.)
        const strong = new Map<number, StatLine>([[1, line({ pts: 95 })], [2, line({ pts: 90 })], [3, line({ pts: 100 })]]);
        const ev = (spec: RosterScenario) => {
            const projection = compareScenario(
                strong,
                1,
                spec.dropIds.map((id) => players[id]),
                spec.adds.map((a) => players[a.espnId]),
            );
            return { projection, backtest: [{ comparison: projection! }] };
        };
        const rows = rankCandidates([cand("small")], empty, "mine", () => true, ev);
        expect(rows[0].projectionTotal).toBe(-1);
        expect(rows[0].backtestAvg).toBe(-1);
    });
});

describe("withoutPlayer", () => {
    it("drops an ESPN-roster player and un-adds a scenario add", () => {
        expect(withoutPlayer(empty, "p", () => true).dropIds).toEqual(["p"]);
        const s: RosterScenario = { dropIds: [], adds: [{ espnId: "a", name: "a", teamId: "1", teamAbbr: "X" }] };
        expect(withoutPlayer(s, "a", () => false).adds).toEqual([]);
        expect(withoutPlayer(s, null, () => false)).toBe(s);
    });
});

describe("tradeNet", () => {
    // me (1) 80 pts, owner (2) 100 pts, a third team (3) 90 pts; the player is worth 30 and is on team 2
    const lines = new Map<number, StatLine>([[1, line({ pts: 80 })], [2, line({ pts: 100 })], [3, line({ pts: 90 })]]);
    const player = line({ pts: 30 });

    it("moves the player between teams and re-ranks both sides together", () => {
        const r = tradeNet({ teamLines: lines, myTeamId: 1, ownerId: 2, myBefore: line({ pts: 80 }), myAfter: line({ pts: 110 }), playerLine: player, giveLine: null })!;
        // me: 80 (3rd) -> 110 (1st) = +2; them: 100 (1st) -> 70 vs {90, 110} (3rd) = -2
        expect(r).toEqual({ mine: 2, theirs: -2, total: 0 });
    });

    it("gives the owner the player I send back", () => {
        const give = line({ pts: 20 });
        const r = tradeNet({ teamLines: lines, myTeamId: 1, ownerId: 2, myBefore: line({ pts: 80 }), myAfter: line({ pts: 90 }), playerLine: player, giveLine: give })!;
        // owner becomes 100 - 30 + 20 = 90. Ties share the better rank, so me at 90 is tied for 1st with
        // the owner and the third team (80 -> 3rd becomes 1st: +2), and the owner stays in that tie (0).
        expect(r.mine).toBe(2);
        expect(r.theirs).toBe(0);
    });

    it("returns null when the player has no stats", () => {
        expect(tradeNet({ teamLines: lines, myTeamId: 1, ownerId: 2, myBefore: line({}), myAfter: line({}), playerLine: undefined, giveLine: null })).toBeNull();
    });
});
