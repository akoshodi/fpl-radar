.pragma library

// Pure blank/double-gameweek planning from the full-season fixtures list.
// Given raw /fixtures/ + bootstrap teams in, upcoming windows out:
// [{ gw, blanks: [shortNames], doubles: [shortNames], hint }].
// Only gameweeks where SOMETHING happens are returned (normal gameweeks
// are the absence of rows, not rows saying "normal").
//
// fixturesData: raw /fixtures/ response (array, or { fixtures: [...] })
// teamsData: raw bootstrap-static (for the full team list + short names)
// fromGw: first gameweek to consider (usually the display gameweek)
// horizon: how many gameweeks ahead to scan (default 6)

function blankDoubleWindows(fixturesData, teamsData, fromGw, horizon) {
    horizon = Math.max(1, horizon || 6)
    var list = !fixturesData ? [] : (fixturesData.fixtures ? fixturesData.fixtures : fixturesData)
    var teams = (teamsData && teamsData.teams) || []
    var allNames = {}
    var shortById = {}
    for (var t = 0; t < teams.length; t++) {
        if (teams[t] && teams[t].id !== undefined) {
            allNames[teams[t].id] = true
            shortById[teams[t].id] = teams[t].short_name || ("#" + teams[t].id)
        }
    }

    var byEvent = {}
    for (var i = 0; i < list.length; i++) {
        var f = list[i]
        if (!f || f.event === undefined || f.event === null) continue
        if (fromGw !== null && fromGw !== undefined && f.event < fromGw) continue
        if (!byEvent[f.event]) byEvent[f.event] = []
        byEvent[f.event].push(f)
    }
    var events = Object.keys(byEvent).map(Number).sort(function (a, b) { return a - b }).slice(0, horizon)

    var windows = []
    for (var k = 0; k < events.length; k++) {
        var gw = events[k]
        var counts = {}
        var games = byEvent[gw]
        for (var g = 0; g < games.length; g++) {
            counts[games[g].team_h] = (counts[games[g].team_h] || 0) + 1
            counts[games[g].team_a] = (counts[games[g].team_a] || 0) + 1
        }
        var blanks = []
        var doubles = []
        for (var id in allNames) {
            var n = counts[id] || 0
            if (n === 0) blanks.push(shortById[id])
            else if (n >= 2) doubles.push(shortById[id])
        }
        blanks.sort()
        doubles.sort()
        if (blanks.length === 0 && doubles.length === 0) continue
        windows.push({ gw: gw, blanks: blanks, doubles: doubles, hint: _hint(gw, blanks, doubles) })
    }
    return windows
}

function _hint(gw, blanks, doubles) {
    var parts = []
    if (doubles.length > 0) {
        parts.push("Double GW" + gw + ": " + doubles.join(", ") + " play twice — classic Bench Boost territory")
    }
    if (blanks.length > 0) {
        parts.push("Blank GW" + gw + ": " + blanks.join(", ") + " sit out — plan transfers or a Free Hit")
    }
    return parts.join(". ")
}

// ------------------------------------------------------------ fixture swings

function _teamFdr(fx, oppTeam, isHome, lo, hi) {
    if (oppTeam && oppTeam.strength && hi > 10 && hi > lo) {
        var d = Number(isHome ? oppTeam.strength.defence_away : oppTeam.strength.defence_home)
        var a = Number(isHome ? oppTeam.strength.attack_away : oppTeam.strength.attack_home)
        if (!isNaN(d) && !isNaN(a)) {
            var raw = (d + a) / 2
            var s = 1 + 4 * ((raw - lo) / (hi - lo))
            if (s < 1) s = 1
            if (s > 5) s = 5
            return s
        }
    }
    var official = isHome ? fx.team_h_difficulty : fx.team_a_difficulty
    if (official !== null && official !== undefined && !isNaN(Number(official))) return Number(official)
    return 3
}

// Rank teams by easiest next 4 GWs and detect upcoming fixture swings
// (comparing GWs +0..+2 vs GWs +3..+5).
// Returns { easiest: [...], swingingIn: [...], swingingOut: [...] }.
function fixtureSwings(fixturesData, bootstrapData, fromGw) {
    var empty = { easiest: [], swingingIn: [], swingingOut: [] }
    if (!fixturesData || !bootstrapData || !bootstrapData.teams) return empty
    var list = fixturesData.fixtures ? fixturesData.fixtures : fixturesData
    var teams = bootstrapData.teams || []
    var teamById = {}
    var lo = Infinity, hi = -Infinity
    for (var t = 0; t < teams.length; t++) {
        var tm = teams[t]
        if (!tm || tm.id === undefined) continue
        teamById[tm.id] = tm
        if (tm.strength) {
            var vals = [tm.strength.attack_home, tm.strength.attack_away, tm.strength.defence_home, tm.strength.defence_away]
            for (var v = 0; v < vals.length; v++) {
                var n = Number(vals[v])
                if (!isNaN(n) && n > 0) {
                    if (n < lo) lo = n
                    if (n > hi) hi = n
                }
            }
        }
    }

    var start = (fromGw !== null && fromGw !== undefined) ? Number(fromGw) : 1
    var rows = []
    for (var i = 0; i < teams.length; i++) {
        var team = teams[i]
        if (!team || team.id === undefined) continue
        var tid = team.id
        var next4 = []
        var early = []
        var late = []
        for (var f = 0; f < list.length; f++) {
            var fx = list[f]
            if (!fx || fx.finished || fx.event === null || fx.event === undefined) continue
            if (fx.event < start || fx.event >= start + 6) continue
            if (fx.team_h !== tid && fx.team_a !== tid) continue
            var isHome = fx.team_h === tid
            var opp = teamById[isHome ? fx.team_a : fx.team_h] || {}
            var fdr = _teamFdr(fx, opp, isHome, lo, hi)
            var chip = (opp.short_name || "?") + (isHome ? "(H)" : "(A)")
            var offset = fx.event - start
            if (offset < 4) next4.push({ fdr: fdr, chip: chip })
            if (offset < 3) early.push(fdr)
            else late.push(fdr)
        }
        if (next4.length < 2) continue
        var sum4 = 0
        var chips = []
        for (var k = 0; k < next4.length; k++) { sum4 += next4[k].fdr; chips.push(next4[k].chip) }
        var avg4 = Math.round((sum4 / next4.length) * 10) / 10
        var avgEarly = early.length ? early.reduce(function (a, b) { return a + b }, 0) / early.length : null
        var avgLate = late.length ? late.reduce(function (a, b) { return a + b }, 0) / late.length : null
        var swing = (avgEarly !== null && avgLate !== null) ? Math.round((avgLate - avgEarly) * 10) / 10 : 0
        rows.push({
            teamId: tid,
            team: team.short_name || team.name,
            avg4: avg4,
            matches4: next4.length,
            runText: chips.slice(0, 4).join(" · "),
            avgEarly: avgEarly !== null ? Math.round(avgEarly * 10) / 10 : null,
            avgLate: avgLate !== null ? Math.round(avgLate * 10) / 10 : null,
            swing: swing
        })
    }

    var easiest = rows.slice().sort(function (a, b) {
        // Slight bonus for teams with a DGW in the next 4
        var sa = a.avg4 - (a.matches4 > 4 ? 0.4 : 0)
        var sb = b.avg4 - (b.matches4 > 4 ? 0.4 : 0)
        return sa - sb
    }).slice(0, 4)

    var swingingIn = rows.filter(function (r) { return r.swing <= -0.6 })
        .sort(function (a, b) { return a.swing - b.swing })
        .slice(0, 3)

    var swingingOut = rows.filter(function (r) { return r.swing >= 0.6 })
        .sort(function (a, b) { return b.swing - a.swing })
        .slice(0, 3)

    return { easiest: easiest, swingingIn: swingingIn, swingingOut: swingingOut }
}
