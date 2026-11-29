import React, { useMemo, useState } from "react";
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Box,
    Button,
    FormControl,
    FormControlLabel,
    InputLabel,
    MenuItem,
    Select,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import type { CategoryRanksData } from "../../hooks/useCategoryRanks";
import type { RosterScenario } from "../../types";
import { CATEGORIES } from "../../utils/categoryRanks";
import { rankCandidates, type FinderCandidate } from "../../utils/finder";
import { deltaColor, fmtRankDelta } from "./format";

const SHOW = 25;

interface Props {
    data: CategoryRanksData;
    scenario: RosterScenario;
    // Players currently in the editor's lineup, for the "give up" choice
    lineup: { id: string; name: string }[];
    onAcquire: (c: FinderCandidate, giveId: string | null) => void;
}

const head = { color: "rgba(255,255,255,0.6)", fontWeight: 700, fontSize: "0.72rem", textAlign: "center" as const, px: 1, py: 0.75 };
const cell = { textAlign: "center" as const, px: 1, py: 0.5, fontSize: "0.82rem", whiteSpace: "nowrap" as const };

const fmtAvg = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);

export function PlayerFinder({ data, scenario, lineup, onAcquire }: Props) {
    const [open, setOpen] = useState(false);
    const [sortBy, setSortBy] = useState<"projection" | "backtest" | "net">("projection");
    const [chosenGive, setGiveId] = useState<string>("");
    // The player to give up may have left the lineup (e.g. just traded away): fall back to "nobody"
    const giveId = lineup.some((p) => p.id === chosenGive) ? chosenGive : "";
    const [filter, setFilter] = useState("");
    // Net view only: hide trades where either team gains nothing (or loses places)
    const [bothGain, setBothGain] = useState(true);

    const myRosterIds = useMemo(() => new Set(data.myRoster.map((p) => p.espnId)), [data.myRoster]);

    // Only evaluated while the panel is open: it ranks every active player on the other teams
    const rows = useMemo(() => {
        if (!open || !data.league || !data.evaluate) return [];
        const addedIds = new Set(scenario.adds.map((a) => a.espnId));
        const noLog = new Set(data.missingLogIds);
        const candidates: FinderCandidate[] = data.league.teams
            .filter((t) => t.id !== data.myTeamId)
            .flatMap((t) =>
                t.players
                    .filter((p) => (data.includeIR || !p.isInjuredReserve) && !addedIds.has(p.espnId) && !noLog.has(p.espnId))
                    .map((p) => ({
                        espnId: p.espnId,
                        name: p.name,
                        teamId: p.teamId,
                        teamAbbr: p.teamAbbr,
                        ownerId: t.id,
                        ownerName: t.name,
                    })),
            );
        return rankCandidates(candidates, scenario, giveId || null, (id) => myRosterIds.has(id), data.evaluate, data.trade ?? undefined);
    }, [open, data.includeIR, data.league, data.evaluate, data.trade, data.myTeamId, data.missingLogIds, scenario, giveId, myRosterIds]);

    const eligible = useMemo(() => {
        const q = filter.trim().toLowerCase();
        return rows.filter(
            (r) =>
                (!q || r.candidate.name.toLowerCase().includes(q) || r.candidate.ownerName.toLowerCase().includes(q)) &&
                (!(sortBy === "net" && bothGain) || (r.net !== null && r.net.mine > 0 && r.net.theirs > 0)),
        );
    }, [rows, filter, sortBy, bothGain]);

    const shown = useMemo(() => {
        // Net sorts by both teams' combined gain; players with no net (no stats) go last
        const key = (r: (typeof rows)[number]) =>
            sortBy === "net" ? r.net?.total ?? -Infinity : sortBy === "projection" ? r.projectionTotal : r.backtestAvg;
        const tiebreak = (r: (typeof rows)[number]) =>
            sortBy === "projection" ? r.backtestAvg : r.projectionTotal;
        return [...eligible]
            .sort((a, b) => key(b) - key(a) || tiebreak(b) - tiebreak(a) || a.candidate.name.localeCompare(b.candidate.name))
            .slice(0, SHOW);
    }, [eligible, sortBy]);

    return (
        <Accordion
            expanded={open}
            onChange={(_, v) => setOpen(v)}
            disableGutters
            variant="outlined"
            sx={{ mb: 2.5, borderColor: "rgba(73,84,149,0.4)", backgroundColor: "transparent", "&:before": { display: "none" } }}
        >
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                <Typography sx={{ fontWeight: 700, fontSize: "0.95rem" }}>Player finder</Typography>
                <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.5)", ml: 1.5, alignSelf: "center" }}>
                    Players on other teams who'd gain you the most category places
                </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ overflowX: "auto" }}>
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, alignItems: "center", mb: 1.5 }}>
                    <FormControl size="small" sx={{ minWidth: 190 }}>
                        <InputLabel>In exchange for</InputLabel>
                        <Select value={giveId} label="In exchange for" onChange={(e) => setGiveId(e.target.value)}>
                            <MenuItem value="">Nobody (just add him)</MenuItem>
                            {lineup.map((p) => (
                                <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>
                            ))}
                        </Select>
                    </FormControl>
                    <ToggleButtonGroup size="small" exclusive value={sortBy} onChange={(_, v) => v && setSortBy(v)}>
                        <ToggleButton value="projection">Sort: projection</ToggleButton>
                        <ToggleButton value="backtest">Sort: backtest</ToggleButton>
                        <ToggleButton value="net">Sort: net</ToggleButton>
                    </ToggleButtonGroup>
                    {sortBy === "net" && (
                        <FormControlLabel
                            control={<Switch size="small" checked={bothGain} onChange={(_, v) => setBothGain(v)} />}
                            label={<Typography variant="caption">Only trades where both teams gain</Typography>}
                        />
                    )}
                    <TextField size="small" placeholder="Filter by player or team…" value={filter} onChange={(e) => setFilter(e.target.value)} />
                </Box>
                <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.5)", display: "block", mb: 1 }}>
                    Projection and Backtest are the places you gain over the roster as it's currently edited above, counting
                    what you give up if you pick someone in "In exchange for" (Backtest = average places per completed week).
                    They add the player to your team and leave his team as it is. Net models the full trade: he leaves his team
                    (and the player you give up goes to them), re-ranking both teams, and sums your places gained and theirs,
                    shown as net (you, them). Net uses the projection only.
                </Typography>

                <Table size="small">
                    <TableHead>
                        <TableRow>
                            <TableCell sx={{ ...head, textAlign: "left" }}>Player</TableCell>
                            <TableCell sx={{ ...head, textAlign: "left" }}>Owner</TableCell>
                            {CATEGORIES.map((c) => (
                                <TableCell key={c.key} sx={head}>{c.label}</TableCell>
                            ))}
                            <TableCell sx={head}>Projection</TableCell>
                            <TableCell sx={head}>Backtest</TableCell>
                            <TableCell sx={head}>Net (you, them)</TableCell>
                            <TableCell sx={head} />
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {shown.map((r) => (
                            <TableRow key={r.candidate.espnId} hover>
                                <TableCell sx={{ ...cell, textAlign: "left", fontWeight: 600 }}>
                                    {r.candidate.name}{" "}
                                    <span style={{ color: "rgba(255,255,255,0.45)", fontWeight: 400 }}>{r.candidate.teamAbbr}</span>
                                </TableCell>
                                <TableCell sx={{ ...cell, textAlign: "left", color: "rgba(255,255,255,0.65)" }}>{r.candidate.ownerName}</TableCell>
                                {CATEGORIES.map((c) => (
                                    <TableCell key={c.key} sx={{ ...cell, color: deltaColor(r.projectionDelta[c.key]) }}>
                                        {fmtRankDelta(r.projectionDelta[c.key])}
                                    </TableCell>
                                ))}
                                <TableCell sx={{ ...cell, color: deltaColor(r.projectionTotal), fontWeight: 700 }}>
                                    {fmtRankDelta(r.projectionTotal)}
                                </TableCell>
                                <TableCell sx={{ ...cell, color: deltaColor(r.backtestAvg), fontWeight: 700 }}>
                                    {fmtAvg(r.backtestAvg)}
                                </TableCell>
                                <TableCell sx={{ ...cell, fontWeight: 700 }}>
                                    {r.net ? (
                                        <>
                                            <span style={{ color: deltaColor(r.net.total) }}>{fmtRankDelta(r.net.total)}</span>{" "}
                                            <span style={{ fontWeight: 400 }}>
                                                (<span style={{ color: deltaColor(r.net.mine) }}>{fmtRankDelta(r.net.mine)}</span>,{" "}
                                                <span style={{ color: deltaColor(r.net.theirs) }}>{fmtRankDelta(r.net.theirs)}</span>)
                                            </span>
                                        </>
                                    ) : (
                                        "–"
                                    )}
                                </TableCell>
                                <TableCell sx={cell}>
                                    <Button size="small" onClick={() => onAcquire(r.candidate, giveId || null)}>Add</Button>
                                </TableCell>
                            </TableRow>
                        ))}
                        {!shown.length && (
                            <TableRow>
                                <TableCell colSpan={CATEGORIES.length + 6} sx={{ ...cell, color: "rgba(255,255,255,0.45)" }}>
                                    {!rows.length
                                        ? "Loading player stats…"
                                        : sortBy === "net" && bothGain
                                          ? "No players where both teams gain. Turn off the switch to see every player."
                                          : "No players match."}
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
                {eligible.length > SHOW && (
                    <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.45)", display: "block", mt: 1 }}>
                        Showing the top {SHOW} of {eligible.length}. Use the filter to find a specific player.
                    </Typography>
                )}
            </AccordionDetails>
        </Accordion>
    );
}
