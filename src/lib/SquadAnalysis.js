.pragma library

// Squad intelligence: turns the slim FPL snapshot into the numbers that
// actually drive transfer and captaincy decisions. Pure functions, no
// network, no state.
//
//   squadRows(...)        one row per owned player: points, value per £m,
//                         form series, elite ownership, next fixture
//   fixtureRun(...)       next N gameweeks for a team with FDR 1–5
//   transferIdeas(...)    sell / buy shortlist with one-line reasons
//   chipWindows(...)      best Bench Boost / Triple Captain windows
//   captainCall(...)      your captain vs the elite consensus
//
// FDR is FPL's own model, not ours: bootstrap's per-team attack/defence
// strengths for a home/away split, averaged into a single 1–5 difficulty
// where 1 is easy. xG-family fields come from the live endpoint's
// expected_* stats; they are null until we have a gameweek's live data.

var POS_NAME = { G: "GK", D: "DEF", M: "MID", F: "FWD" }
// Keys MUST match POS_NAME's values — these are compared against squad row
// positions to find which slots are short.
var POS_LIMIT = { GK: 2, DEF: 5, MID: 5, FWD: 3 }

// ------------------------------------------------------------------ helpers

function _indexElements(bootstrap) {
    var byId = {}
    var els = (bootstrap && bootstrap.elements) || []
    for (var i = 0; i < els.length; i++) byId[els[i].id] = els[i]
    return byId
}

function _indexTeams(bootstrap) {
    var byId = {}
    var tms = (bootstrap && bootstrap.teams) || []
    for (var i = 0; i < tms.length; i++) byId[tms[i].id] = tms[i]
    return byId
}

function _indexFixtures(fixtures) {
    var list = (fixtures && fixtures.fixtures) ? fixtures.fixtures : (fixtures || [])
    return list
}

function _liveById(live) {
    var byId = {}
    if (!live) return byId
    var rows = live.rows || live
    for (var i = 0; i < rows.length; i++) if (rows[i]) byId[rows[i].id] = rows[i]
    return byId
}

function _elapsedGameweeks(bootstrap) {
    var n = 0
    var events = (bootstrap && bootstrap.events) || []
    for (var i = 0; i < events.length; i++) if (events[i].finished) n = events[i].id > n ? events[i].id : n
    return n > 0 ? n : 1
}

function _fmtCost(nowCost) {
    return "£" + (Number(nowCost || 0) / 10).toFixed(1) + "m"
}

function _fdrBucket(v) {
    var b = Math.round(Number(v || 3))
    if (b < 1) b = 1
    if (b > 5) b = 5
    return b
}

// ---------------------------------------------------------------- squad rows

// bootstrap, ownPicks, live ({gameweek, rows}), fixtures, eliteByElement,
// prevBootstrap (for price moves), form ({id: [{gw, pts, ...}]}), fromGw
function squadRows(bootstrap, ownPicks, live, fixtures, eliteByElement, prevBootstrap, form, fromGw) {
    var rows = []
    if (!bootstrap || !ownPicks || !ownPicks.picks) return rows
    var els = _indexElements(bootstrap)
    var tms = _indexTeams(bootstrap)
    var prevEls = _indexElements(prevBootstrap)
    var liveById = _liveById(live)
    var elapsed = _elapsedGameweeks(bootstrap)
    var formHistory = form || {}
    // One fixture-run per distinct team, shared by every player from it:
    // the panel redraws every second, so this must not be per-player work.
    var runMemo = {}

    for (var i = 0; i < ownPicks.picks.length; i++) {
        var pick = ownPicks.picks[i]
        var el = els[pick.element]
        if (!el) continue
        var team = tms[el.team] || {}
        var cost = Number(el.now_cost || 0)
        var ppg = cost > 0 ? (Number(el.total_points || 0) / elapsed) / (cost / 10) : 0
        var liveRow = liveById[pick.element] || null
        var series = formHistory[pick.element] || []
        var prev = prevEls[pick.element] || null
        var elitePct = (eliteByElement && eliteByElement[pick.element] !== undefined)
            ? eliteByElement[pick.element] : null
        var globalPct = parseFloat(el.selected_by_percent) || 0
        var mult = Number(pick.multiplier || 0)
        var pts = liveRow ? liveRow.pts : _lastKnownPoints(series)
        if (runMemo[el.team] === undefined) {
            runMemo[el.team] = fixtureRun(bootstrap, fixtures, el.team, fromGw, 4)
        }

        rows.push({
            element: pick.element,
            playerName: el.web_name,
            team: team.short_name || "",
            teamId: el.team,
            position: POS_NAME[el.position] || "MID",
            isStarter: Number(pick.position || 0) <= 11,
            isCaptain: !!pick.is_captain,
            isVice: !!pick.is_vice_captain,
            multiplier: mult,
            pts: pts,
            live: !!liveRow,
            minutes: liveRow ? liveRow.minutes : null,
            bps: liveRow ? liveRow.bps : null,
            xgi: liveRow ? liveRow.xgi : null,
            ict: liveRow ? liveRow.ict : null,
            dreamteam: liveRow ? liveRow.dreamteam : false,
            cost: _fmtCost(cost),
            costDelta: prev ? Number(el.now_cost || 0) - Number(prev.now_cost || 0) : 0,
            totalPoints: Number(el.total_points || 0),
            ppg: Math.round(ppg * 100) / 100,
            formSeries: series.map(function (f) { return f.pts }),
            run: runMemo[el.team],
            elitePct: elitePct,
            globalPct: Math.round(globalPct * 10) / 10,
            differential: elitePct === null ? null : Math.round((elitePct - globalPct) * 10) / 10,
            status: el.status || "a",
            news: el.news || ""
        })
    }
    rows.sort(function (a, b) {
        if (a.isStarter !== b.isStarter) return a.isStarter ? -1 : 1
        if (a.isCaptain !== b.isCaptain) return a.isCaptain ? -1 : 1
        return 0
    })
    return rows
}

function _lastKnownPoints(series) {
    if (!series || series.length === 0) return null
    return series[series.length - 1].pts
}

// ---------------------------------------------------------------- fixture run

// Next `n` gameweeks for a team: [{ gw, opp, home, fdr, bucket }]
function fixtureRun(bootstrap, fixtures, teamId, fromGw, n) {
    n = Math.max(1, n || 5)
    var out = []
    if (!bootstrap) return out
    var tms = _indexTeams(bootstrap)
    var list = _indexFixtures(fixtures)
    var from = (fromGw === null || fromGw === undefined) ? 1 : fromGw
    var gw = from
    var guard = 0
    while (out.length < n && guard < 40) {
        guard++
        var found = null
        for (var i = 0; i < list.length; i++) {
            var f = list[i]
            if (!f || f.event !== gw) continue
            if (f.finished) continue   // a "next fixtures" run skips played GWs
            if (f.team_h === teamId || f.team_a === teamId) { found = f; break }
        }
        if (found) {
            var home = found.team_h === teamId
            var oppId = home ? found.team_a : found.team_h
            var opp = tms[oppId] || {}
            var fdr = _combinedFdr(tms[teamId], opp, home)
            out.push({
                gw: gw,
                opp: opp.short_name || "?",
                home: home,
                fdr: fdr,
                bucket: _fdrBucket(fdr)
            })
        }
        gw++
    }
    return out
}

// FPL-style difficulty: average of your side's attacking strength and the
// opponent's defending strength for the matching home/away split. 1 easy.
function _combinedFdr(me, opp, isHome) {
    if (!me || !opp || !me.strength || !opp.strength) return 3
    var mine = isHome ? me.strength.attack_home : me.strength.attack_away
    var theirs = isHome ? opp.strength.defence_away : opp.strength.defence_home
    mine = Number(mine || 3)
    theirs = Number(theirs || 3)
    if (isNaN(mine) || isNaN(theirs)) return 3
    return Math.round(((mine + theirs) / 2) * 10) / 10
}

// ---------------------------------------------------------------- transfers

// Sells and buys with a one-line reason each.
// ownedRows: output of squadRows. Options: { limit, eliteByElement, minGames }
function transferIdeas(bootstrap, fixtures, ownedRows, options) {
    options = options || {}
    var limit = options.limit || 5
    var out = { sells: [], buys: [] }
    if (!bootstrap || !ownedRows) return out
    var elapsed = _elapsedGameweeks(bootstrap)
    if (elapsed < 2) return out  // too early to say anything honest
    var tms = _indexTeams(bootstrap)
    var els = bootstrap.elements || []

    // ---- sells: relative to the squad's own value, not a magic number.
    // "Poor value" only means something next to what the rest of the squad
    // returns per million; elite-fading and falling prices stand alone.
    var values = []
    for (var v = 0; v < ownedRows.length; v++) if (ownedRows[v].ppg > 0) values.push(ownedRows[v].ppg)
    values.sort(function (a, b) { return a - b })
    var median = values.length ? values[Math.floor(values.length / 2)] : 0
    var floor = median * 0.4
    for (var s = 0; s < ownedRows.length; s++) {
        var row = ownedRows[s]
        var reasons = []
        if (row.differential !== null && row.differential <= -10) {
            reasons.push("elites fading (" + row.elitePct + "% own vs " + row.globalPct + "% global)")
        }
        if (row.ppg > 0 && row.ppg < floor) {
            reasons.push("low value: " + row.ppg + " pts/£m vs squad median " + median)
        }
        if (row.costDelta < 0) reasons.push("price falling")
        if (!reasons.length) continue
        out.sells.push({
            element: row.element,
            playerName: row.playerName,
            team: row.team,
            position: row.position,
            cost: row.cost,
            reason: reasons.join(" · ")
        })
    }
    out.sells.sort(function (a, b) { return (a.reason.length - b.reason.length) })

    // ---- buys: positions we are short on, best value first
    var ownedByPos = {}
    var ownedTeams = {}
    var ownedIds = {}
    for (var o = 0; o < ownedRows.length; o++) {
        var r = ownedRows[o]
        ownedByPos[r.position] = (ownedByPos[r.position] || 0) + 1
        var tmEl = null
        for (var z = 0; z < els.length; z++) if (els[z].id === r.element) tmEl = els[z]
        if (tmEl) ownedTeams[tmEl.team] = (ownedTeams[tmEl.team] || 0) + 1
        ownedIds[r.element] = true
    }
    var needs = []
    var pos
    for (pos in POS_LIMIT) {
        var have = ownedByPos[pos] || 0
        if (have < POS_LIMIT[pos]) needs.push(pos)
    }
    if (!needs.length) return out

    var candidates = []
    for (var i = 0; i < els.length; i++) {
        var el = els[i]
        if (ownedIds[el.id]) continue
        var p = POS_NAME[el.position] || "MID"
        if (needs.indexOf(p) === -1) continue
        if ((ownedTeams[el.team] || 0) >= 3) continue
        var total = Number(el.total_points || 0)
        if (total <= 0) continue
        var ppg = (total / elapsed) / (Number(el.now_cost || 0) / 10 || 1)
        if (ppg < 1.0) continue   // noise floor: two GWs of existence, not a return
        var run = fixtureRun(bootstrap, fixtures, el.team, options.fromGw || 1, 4)
        var avgFdr = 0
        for (var r2 = 0; r2 < run.length; r2++) avgFdr += run[r2].fdr
        avgFdr = run.length ? avgFdr / run.length : 3
        var globalPct = parseFloat(el.selected_by_percent) || 0
        var elitePct = (options.eliteByElement && options.eliteByElement[el.id] !== undefined) ? options.eliteByElement[el.id] : null
        var score = ppg * 2 - avgFdr + (elitePct !== null ? (elitePct - globalPct) / 50 : 0)
        var reasonParts = [ppg.toFixed(1) + " pts/£m", "next 4 avg difficulty " + avgFdr.toFixed(1)]
        if (run.length && run[0].bucket <= 2) reasonParts.unshift("easy run vs " + run[0].opp)
        if (elitePct !== null && elitePct - globalPct >= 15) reasonParts.push("elite favourite (+" + Math.round(elitePct - globalPct) + "%)")
        candidates.push({
            element: el.id,
            playerName: el.web_name,
            team: (tms[el.team] || {}).short_name || "",
            position: p,
            cost: _fmtCost(el.now_cost),
            ppg: Math.round(ppg * 100) / 100,
            globalPct: Math.round(globalPct * 10) / 10,
            score: score,
            reason: reasonParts.join(" · ")
        })
    }
    candidates.sort(function (a, b) { return b.score - a.score })
    out.buys = candidates.slice(0, limit)
    return out
}

// ---------------------------------------------------------------- chips

// Best Bench Boost / Triple Captain windows from the blank/double plan.
function chipWindows(plan, ownedRows) {
    var out = { benchBoost: null, tripleCaptain: null }
    if (!plan || !plan.length) return out
    var teams = {}
    for (var i = 0; i < ownedRows.length; i++) {
        var r = ownedRows[i]
        if (r.isStarter && r.team) teams[r.team] = true
    }
    var bestBB = 0
    var bestBBgw = 0
    var best3x = 0
    var best3xgw = 0
    for (var p = 0; p < plan.length; p++) {
        var w = plan[p]
        var ownedDoubles = 0
        for (var d = 0; d < w.doubles.length; d++) if (teams[w.doubles[d]]) ownedDoubles++
        if (ownedDoubles > bestBB) { bestBB = ownedDoubles; bestBBgw = w.gw }
        if (ownedDoubles > best3x) { best3x = ownedDoubles; best3xgw = w.gw }
    }
    if (bestBB >= 2) out.benchBoost = { gw: bestBBgw, teams: bestBB }
    if (best3x >= 2) out.tripleCaptain = { gw: best3xgw, teams: best3x }
    return out
}

// ---------------------------------------------------------------- captain

// Your captain vs the elite consensus: are you with them or a rank outlier?
function captainCall(ownPicks, consensusCaptains, eliteByElement) {
    var out = { yourCaptain: null, yourPct: null, leader: null, leaderPct: null, verdict: "" }
    if (!ownPicks || !ownPicks.picks) return out
    var cap = null
    for (var i = 0; i < ownPicks.picks.length; i++) {
        if (ownPicks.picks[i].is_captain) cap = ownPicks.picks[i].element
    }
    if (cap === null) return out
    out.yourCaptain = cap
    out.yourPct = (eliteByElement && eliteByElement[cap] !== undefined) ? eliteByElement[cap] : null
    if (consensusCaptains && consensusCaptains.length) {
        out.leader = consensusCaptains[0].element
        out.leaderPct = consensusCaptains[0].captaincyPct
    }
    if (out.yourPct === null) {
        out.verdict = "elite sample pending"
    } else if (out.leader === cap) {
        out.verdict = "you match the elite consensus"
    } else if (out.yourPct >= 40) {
        out.verdict = "popular captain (rank protection)"
    } else {
        out.verdict = "differential captain (rank upside, higher risk)"
    }
    return out
}
