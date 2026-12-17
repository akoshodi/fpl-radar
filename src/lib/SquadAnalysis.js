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

var ELEMENT_TYPE_NAME = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" }
var LEGACY_POS_NAME = { G: "GK", D: "DEF", M: "MID", F: "FWD" }

function _posOf(el) {
    if (!el) return "MID"
    if (el.element_type !== undefined && el.element_type !== null && ELEMENT_TYPE_NAME[el.element_type]) {
        return ELEMENT_TYPE_NAME[el.element_type]
    }
    if (el.position && LEGACY_POS_NAME[el.position]) return LEGACY_POS_NAME[el.position]
    return "MID"
}

function _isAttackingPos(pos) {
    return pos === "MID" || pos === "FWD"
}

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

function _strengthBounds(bootstrap) {
    var tms = (bootstrap && bootstrap.teams) || []
    var defMin = Infinity, defMax = -Infinity
    var attMin = Infinity, attMax = -Infinity
    for (var i = 0; i < tms.length; i++) {
        var s = tms[i] && tms[i].strength
        if (!s) continue
        var ds = [s.defence_home, s.defence_away]
        var as = [s.attack_home, s.attack_away]
        for (var d = 0; d < ds.length; d++) {
            var dv = Number(ds[d])
            if (!isNaN(dv) && dv > 0) {
                if (dv < defMin) defMin = dv
                if (dv > defMax) defMax = dv
            }
        }
        for (var a = 0; a < as.length; a++) {
            var av = Number(as[a])
            if (!isNaN(av) && av > 0) {
                if (av < attMin) attMin = av
                if (av > attMax) attMax = av
            }
        }
    }
    return {
        defMin: defMin, defMax: defMax,
        attMin: attMin, attMax: attMax
    }
}

function _setPieceTags(el) {
    var tags = []
    if (!el) return tags
    if (el.penalties_order === 1) tags.push("PEN")
    if (el.corners_and_indirect_freekicks_order === 1) tags.push("COR")
    if (el.direct_freekicks_order === 1) tags.push("FK")
    return tags
}

function _nailedness(el, elapsed) {
    if (!el || elapsed < 3) return { startPct: null, risk: false, label: "" }
    var starts = Number(el.starts || 0)
    var mins = Number(el.minutes || 0)
    var pct = Math.min(100, Math.round((starts / elapsed) * 100))
    var minsPerStart = starts > 0 ? Math.round(mins / starts) : 0
    if (pct < 60) return { startPct: pct, risk: true, label: "rotation (" + pct + "% starts)" }
    if (pct >= 80 && minsPerStart >= 75) return { startPct: pct, risk: false, label: "nailed" }
    return { startPct: pct, risk: false, label: "" }
}

function _cardRisk(el, elapsed) {
    if (!el) return ""
    var yc = Number(el.yellow_cards || 0)
    if (elapsed < 19 && yc === 4) return "4 YC"
    if (elapsed < 32 && yc === 9) return "9 YC"
    return ""
}

// Compare actual G+A against season xGI (only after >= 270 mins to avoid noise).
function _regression(el) {
    if (!el) return null
    var mins = Number(el.minutes || 0)
    if (mins < 270) return null
    var ga = Number(el.goals_scored || 0) + Number(el.assists || 0)
    var xgi = Number(el.expected_goal_involvements || 0)
    if (xgi <= 0) return null
    var delta = ga - xgi
    if (delta >= 2.5 && ga / xgi >= 1.45) {
        return { type: "over", label: "running hot (" + ga + " G+A vs " + xgi.toFixed(1) + " xGI)" }
    }
    if (delta <= -2.0 && xgi >= 2.5) {
        return { type: "under", label: "due returns (" + ga + " G+A vs " + xgi.toFixed(1) + " xGI)" }
    }
    return null
}

function _defconNotable(el, pos) {
    var d = Number(el && el.defensive_contribution_per_90 || 0)
    if (d <= 0) return null
    if (pos === "DEF" && d >= 8.0) return Math.round(d * 10) / 10
    if ((pos === "MID" || pos === "FWD") && d >= 9.5) return Math.round(d * 10) / 10
    return null
}

// ---------------------------------------------------------------- squad rows

// bootstrap, ownPicks, live ({gameweek, rows}), fixtures, eliteByElement,
// prevBootstrap (for price moves), form ({id: [{gw, pts, ...}]}), fromGw, liveExtras
function squadRows(bootstrap, ownPicks, live, fixtures, eliteByElement, prevBootstrap, form, fromGw, liveExtras) {
    var rows = []
    if (!bootstrap || !ownPicks || !ownPicks.picks) return rows
    var els = _indexElements(bootstrap)
    var tms = _indexTeams(bootstrap)
    var prevEls = _indexElements(prevBootstrap)
    var liveById = _liveById(live)
    var elapsed = _elapsedGameweeks(bootstrap)
    var formHistory = form || {}
    var bounds = _strengthBounds(bootstrap)
    var provById = (liveExtras && liveExtras.provBonusById) || {}
    var defconById = (liveExtras && liveExtras.defconLiveById) || {}
    var autoSubs = (liveExtras && liveExtras.autoSubs) || { subbedOut: {}, subbedIn: {} }
    // Cache fixture runs per (teamId + attack/defence) so players sharing
    // a team and role reuse the same computation.
    var runMemo = {}

    for (var i = 0; i < ownPicks.picks.length; i++) {
        var pick = ownPicks.picks[i]
        var el = els[pick.element]
        if (!el) continue
        var team = tms[el.team] || {}
        var pos = _posOf(el)
        var attacking = _isAttackingPos(pos)
        var cost = Number(el.now_cost || 0)
        var ppg = cost > 0 ? (Number(el.total_points || 0) / elapsed) / (cost / 10) : 0
        var liveRow = liveById[pick.element] || null
        var series = formHistory[pick.element] || []
        var prev = prevEls[pick.element] || null
        var elitePct = (eliteByElement && eliteByElement[pick.element] !== undefined)
            ? eliteByElement[pick.element] : null
        var globalPct = parseFloat(el.selected_by_percent) || 0
        var mult = Number(pick.multiplier || 0)
        var pts = liveRow
            ? liveRow.pts
            : (el.event_points !== undefined && el.event_points !== null
                ? Number(el.event_points)
                : _lastKnownPoints(series))
        var runKey = el.team + ":" + (attacking ? "att" : "def")
        if (runMemo[runKey] === undefined) {
            runMemo[runKey] = fixtureRun(bootstrap, fixtures, el.team, fromGw, 4, {
                attacking: attacking,
                bounds: bounds
            })
        }
        var setPieces = _setPieceTags(el)
        var nailed = _nailedness(el, elapsed)
        var cardRisk = _cardRisk(el, elapsed)
        var reg = _regression(el)
        var xgiPer90 = Math.round(Number(el.expected_goal_involvements_per_90 || 0) * 100) / 100
        var defconPer90 = _defconNotable(el, pos)
        var provBonus = provById[pick.element] || 0
        var dcLive = defconById[pick.element] || null
        var defconLiveLabel = dcLive ? ("DefCon " + dcLive.count + "/" + dcLive.threshold + (dcLive.hit ? " ✓" : "")) : ""
        var subStatus = autoSubs.subbedIn[pick.element] ? "in" : (autoSubs.subbedOut[pick.element] ? "out" : "")

        rows.push({
            element: pick.element,
            playerName: el.web_name,
            team: team.short_name || "",
            teamId: el.team,
            position: pos,
            isStarter: Number(pick.position || 0) <= 11,
            isCaptain: !!pick.is_captain,
            isVice: !!pick.is_vice_captain,
            multiplier: mult,
            pts: pts,
            provBonus: provBonus,
            defconLiveLabel: defconLiveLabel,
            subStatus: subStatus,
            live: !!liveRow,
            minutes: liveRow ? liveRow.minutes : null,
            bps: liveRow ? liveRow.bps : null,
            xgi: liveRow ? liveRow.xgi : null,
            xgiPer90: xgiPer90,
            defconPer90: defconPer90,
            setPieces: setPieces,
            setPieceLabel: setPieces.join("·"),
            nailedRisk: nailed.risk,
            nailedLabel: nailed.label,
            startPct: nailed.startPct,
            cardRisk: cardRisk,
            regressionType: reg ? reg.type : "",
            regressionLabel: reg ? reg.label : "",
            ict: liveRow ? liveRow.ict : null,
            dreamteam: liveRow ? liveRow.dreamteam : false,
            cost: _fmtCost(cost),
            nowCost: cost,
            costDelta: prev ? Number(el.now_cost || 0) - Number(prev.now_cost || 0) : Number(el.cost_change_event || 0),
            totalPoints: Number(el.total_points || 0),
            form: parseFloat(el.form) || 0,
            ppg: Math.round(ppg * 100) / 100,
            formSeries: series.map(function (f) { return f.pts }),
            run: runMemo[runKey],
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

// Next `n` unplayed gameweeks for a team (including all matches in a DGW):
// [{ gw, opp, home, fdr, bucket, isDouble }]
function fixtureRun(bootstrap, fixtures, teamId, fromGw, n, options) {
    n = Math.max(1, n || 5)
    options = options || {}
    var out = []
    if (!bootstrap) return out
    var tms = _indexTeams(bootstrap)
    var list = _indexFixtures(fixtures)
    var bounds = options.bounds || _strengthBounds(bootstrap)
    var from = (fromGw === null || fromGw === undefined) ? 1 : fromGw
    var gw = from
    var gwsFound = 0
    var guard = 0
    while (gwsFound < n && guard < 40) {
        guard++
        var matches = []
        for (var i = 0; i < list.length; i++) {
            var f = list[i]
            if (!f || f.event !== gw) continue
            if (f.finished) continue   // a "next fixtures" run skips played GWs
            if (f.team_h === teamId || f.team_a === teamId) matches.push(f)
        }
        if (matches.length > 0) {
            gwsFound++
            var isDouble = matches.length >= 2
            for (var m = 0; m < matches.length; m++) {
                var fx = matches[m]
                var home = fx.team_h === teamId
                var oppId = home ? fx.team_a : fx.team_h
                var opp = tms[oppId] || {}
                var fdr = _fixtureFdr(fx, opp, home, options.attacking, bounds)
                out.push({
                    gw: gw,
                    opp: opp.short_name || "?",
                    home: home,
                    fdr: fdr,
                    bucket: _fdrBucket(fdr),
                    isDouble: isDouble
                })
            }
        }
        gw++
    }
    return out
}

// Position-aware 1–5 fixture difficulty (1 easy, 5 very hard).
// Uses opponent's Elo-style strength (defence for attackers, attack for
// defenders) normalized across the 20 teams to 1–5; falls back to FPL's
// official team_h_difficulty / team_a_difficulty, then raw 1–5 values.
function _fixtureFdr(fixture, opp, isHome, isAttacking, bounds) {
    // 1. Position-specific normalized strength when real FPL ratings (~1000–1400) exist.
    if (opp && opp.strength && bounds) {
        var raw, lo, hi
        if (isAttacking === true) {
            // Opponent playing away defends against our home attack, and vice versa.
            raw = Number(isHome ? opp.strength.defence_away : opp.strength.defence_home)
            lo = bounds.defMin
            hi = bounds.defMax
        } else if (isAttacking === false) {
            raw = Number(isHome ? opp.strength.attack_away : opp.strength.attack_home)
            lo = bounds.attMin
            hi = bounds.attMax
        } else {
            var dRaw = Number(isHome ? opp.strength.defence_away : opp.strength.defence_home)
            var aRaw = Number(isHome ? opp.strength.attack_away : opp.strength.attack_home)
            if (!isNaN(dRaw) && !isNaN(aRaw)) {
                raw = (dRaw + aRaw) / 2
                lo = (bounds.defMin + bounds.attMin) / 2
                hi = (bounds.defMax + bounds.attMax) / 2
            }
        }
        if (raw !== undefined && !isNaN(raw)) {
            if (hi > 10 && hi > lo) {
                var scaled = 1 + 4 * ((raw - lo) / (hi - lo))
                if (scaled < 1) scaled = 1
                if (scaled > 5) scaled = 5
                return Math.round(scaled * 10) / 10
            }
            if (raw >= 1 && raw <= 5) return Math.round(raw * 10) / 10
        }
    }
    // 2. Official 1–5 FDR from /fixtures/.
    if (fixture) {
        var official = isHome ? fixture.team_h_difficulty : fixture.team_a_difficulty
        if (official !== null && official !== undefined && !isNaN(Number(official))) {
            return Math.round(Number(official) * 10) / 10
        }
    }
    return 3
}

// ---------------------------------------------------------------- transfers

// Sells and buys with a one-line reason each.
// ownedRows: output of squadRows. Options: { limit, eliteByElement, fromGw }
function transferIdeas(bootstrap, fixtures, ownedRows, options) {
    options = options || {}
    var limit = options.limit || 5
    var out = { sells: [], buys: [] }
    if (!bootstrap || !ownedRows || !ownedRows.length) return out
    var elapsed = _elapsedGameweeks(bootstrap)
    if (elapsed < 2) return out  // too early to say anything honest
    var tms = _indexTeams(bootstrap)
    var els = bootstrap.elements || []
    var bounds = _strengthBounds(bootstrap)

    // ---- sells: relative to the squad's own value, not a magic number.
    // "Poor value" only means something next to what the rest of the squad
    // returns per million; elite-fading, unavailability, and falling prices
    // stand alone.
    var values = []
    for (var v = 0; v < ownedRows.length; v++) if (ownedRows[v].ppg > 0) values.push(ownedRows[v].ppg)
    values.sort(function (a, b) { return a - b })
    var median = values.length ? values[Math.floor(values.length / 2)] : 0
    var floor = median * 0.45
    var sellPositions = {}
    var maxBudgetByPos = {}
    var bestSellByPos = {}
    var bank = (options.bank !== null && options.bank !== undefined) ? Number(options.bank) : null
    for (var s = 0; s < ownedRows.length; s++) {
        var row = ownedRows[s]
        var reasons = []
        if (row.status === "i" || row.status === "s" || row.status === "u") {
            reasons.push(row.status === "s" ? "suspended" : (row.status === "u" ? "unavailable" : "injured"))
        }
        if (row.differential !== null && row.differential <= -10) {
            reasons.push("elites fading (" + row.elitePct + "% own vs " + row.globalPct + "% global)")
        }
        if (row.ppg > 0 && row.ppg < floor) {
            reasons.push("low value: " + row.ppg + " pts/£m vs squad median " + median)
        }
        if (row.isStarter && row.nailedRisk && elapsed >= 4) {
            reasons.push(row.nailedLabel)
        }
        if (row.regressionType === "over") {
            var rowAvgFdr = 0
            for (var rf = 0; rf < (row.run || []).length; rf++) rowAvgFdr += row.run[rf].fdr
            rowAvgFdr = (row.run && row.run.length) ? rowAvgFdr / row.run.length : 3
            if (rowAvgFdr >= 3.5) reasons.push(row.regressionLabel + " + tough run")
        }
        if (row.costDelta < 0) reasons.push("price falling")
        if (!reasons.length) continue
        if (row.cardRisk) reasons.push(row.cardRisk + " (1 from ban)")
        sellPositions[row.position] = true
        if (bank !== null) {
            var budget = Number(row.nowCost || 0) + bank
            if (maxBudgetByPos[row.position] === undefined || budget > maxBudgetByPos[row.position]) {
                maxBudgetByPos[row.position] = budget
                bestSellByPos[row.position] = row
            }
        }
        out.sells.push({
            element: row.element,
            playerName: row.playerName,
            team: row.team,
            position: row.position,
            cost: row.cost,
            nowCost: row.nowCost,
            reason: reasons.join(" · ")
        })
    }
    out.sells.sort(function (a, b) { return b.reason.length - a.reason.length })

    // ---- buys: target positions of flagged sells; if none are flagged,
    // target all outfield positions (DEF/MID/FWD) for market upgrades.
    var ownedTeams = {}
    var ownedIds = {}
    for (var o = 0; o < ownedRows.length; o++) {
        var r = ownedRows[o]
        ownedTeams[r.teamId] = (ownedTeams[r.teamId] || 0) + 1
        ownedIds[r.element] = true
    }
    var targetPositions = Object.keys(sellPositions)
    if (!targetPositions.length) targetPositions = ["DEF", "MID", "FWD"]

    var runMemo = {}
    var candidates = []
    for (var i = 0; i < els.length; i++) {
        var el = els[i]
        if (ownedIds[el.id]) continue
        if (el.status && el.status !== "a") continue  // don't recommend flagged players
        var p = _posOf(el)
        if (targetPositions.indexOf(p) === -1) continue
        if ((ownedTeams[el.team] || 0) >= 3) continue
        if (maxBudgetByPos[p] !== undefined && Number(el.now_cost || 0) > maxBudgetByPos[p]) continue
        var total = Number(el.total_points || 0)
        if (total <= 0) continue
        // Filter out cameo / heavy rotation players once season has enough games.
        if (elapsed >= 4 && el.minutes !== undefined && el.minutes !== null && Number(el.minutes) > 0 && Number(el.minutes) < elapsed * 45) {
            continue
        }
        var costM = (Number(el.now_cost || 0) / 10) || 1
        var ppg = (total / elapsed) / costM
        var form = parseFloat(el.form) || 0
        var formPerM = form / costM
        if (ppg < 0.6 && form < 4.0) continue
        var attacking = _isAttackingPos(p)
        var runKey = el.team + ":" + (attacking ? "att" : "def")
        if (runMemo[runKey] === undefined) {
            runMemo[runKey] = fixtureRun(bootstrap, fixtures, el.team, options.fromGw || 1, 4, {
                attacking: attacking,
                bounds: bounds
            })
        }
        var run = runMemo[runKey]
        var avgFdr = 0
        for (var r2 = 0; r2 < run.length; r2++) avgFdr += run[r2].fdr
        avgFdr = run.length ? avgFdr / run.length : 3
        var globalPct = parseFloat(el.selected_by_percent) || 0
        var elitePct = (options.eliteByElement && options.eliteByElement[el.id] !== undefined) ? options.eliteByElement[el.id] : null
        var xgi90 = Number(el.expected_goal_involvements_per_90 || 0)
        var defcon90 = _defconNotable(el, p)
        var isPen = el.penalties_order === 1
        var reg = _regression(el)
        // Blend season value (ppg), recent form per £m, fixture ease, underlying xGI/DefCon, pens, regression & elite backing.
        var score = (ppg * 2.0) + (formPerM * 1.5) + ((3.5 - avgFdr) * 0.8)
            + (attacking ? xgi90 * 1.8 : 0)
            + (defcon90 !== null ? (defcon90 / 10) * 0.7 : 0)
            + (isPen ? 0.45 : 0)
            + (reg && reg.type === "under" ? 0.5 : (reg && reg.type === "over" ? -0.35 : 0))
            + (elitePct !== null ? (elitePct - globalPct) / 40 : 0)
        var reasonParts = [ppg.toFixed(1) + " pts/£m"]
        if (form > 0) reasonParts.push("form " + form.toFixed(1))
        if (isPen) reasonParts.push("PEN")
        if (attacking && xgi90 >= 0.35) reasonParts.push("xGI " + xgi90.toFixed(2) + "/90")
        if (defcon90 !== null) reasonParts.push("DefCon " + defcon90 + "/90")
        if (reg && reg.type === "under") reasonParts.push("due returns")
        reasonParts.push("next 4 FDR " + avgFdr.toFixed(1))
        if (run.length && run[0].bucket <= 2) reasonParts.unshift("easy vs " + run[0].opp)
        if (bestSellByPos[p]) reasonParts.unshift("for " + bestSellByPos[p].playerName)
        if (elitePct !== null && elitePct - globalPct >= 15) reasonParts.push("elite +" + Math.round(elitePct - globalPct) + "%")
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
// Bench Boost counts ALL 15 owned players doubling (bench matters most!).
// Triple Captain looks for a double involving a high-scoring attacker.
function chipWindows(plan, ownedRows) {
    var out = { benchBoost: null, tripleCaptain: null }
    if (!plan || !plan.length || !ownedRows || !ownedRows.length) return out

    var bestBBPlayers = 0
    var bestBBgw = 0
    var best3xScore = 0
    var best3xgw = 0
    var best3xPlayer = null

    for (var p = 0; p < plan.length; p++) {
        var w = plan[p]
        if (!w.doubles || !w.doubles.length) continue
        var doubleSet = {}
        for (var d = 0; d < w.doubles.length; d++) doubleSet[w.doubles[d]] = true

        var doublingPlayers = 0
        var topAttacker = null
        for (var i = 0; i < ownedRows.length; i++) {
            var r = ownedRows[i]
            if (!r.team || !doubleSet[r.team]) continue
            doublingPlayers++
            if (_isAttackingPos(r.position)) {
                var ceiling = Number(r.totalPoints || 0) + (Number(r.form || 0) * 5)
                if (!topAttacker || ceiling > topAttacker.ceiling) {
                    topAttacker = { name: r.playerName, ceiling: ceiling }
                }
            }
        }
        if (doublingPlayers > bestBBPlayers) {
            bestBBPlayers = doublingPlayers
            bestBBgw = w.gw
        }
        if (topAttacker && topAttacker.ceiling > best3xScore) {
            best3xScore = topAttacker.ceiling
            best3xgw = w.gw
            best3xPlayer = topAttacker.name
        }
    }
    if (bestBBPlayers >= 3) out.benchBoost = { gw: bestBBgw, players: bestBBPlayers, teams: bestBBPlayers }
    if (best3xPlayer !== null) out.tripleCaptain = { gw: best3xgw, playerName: best3xPlayer }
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

// Pre-deadline captaincy matrix: rank your own fit squad players for the
// upcoming gameweek using Attacking FDR, home advantage, DGW bonus, xGI/90,
// penalty duty, form, and official ep_next.
function captainMatrix(bootstrap, fixtures, ownPicks, targetGw, limit) {
    limit = Math.max(1, limit || 3)
    if (!bootstrap || !ownPicks || !ownPicks.picks || targetGw === null || targetGw === undefined) return []
    var els = _indexElements(bootstrap)
    var tms = _indexTeams(bootstrap)
    var list = _indexFixtures(fixtures)
    var bounds = _strengthBounds(bootstrap)
    var gw = Number(targetGw)

    var candidates = []
    for (var i = 0; i < ownPicks.picks.length; i++) {
        var pk = ownPicks.picks[i]
        var el = els[pk.element]
        if (!el) continue
        var pos = _posOf(el)
        if (pos === "GK") continue
        if (el.status && el.status !== "a") {
            var ch = el.chance_of_playing_this_round
            if (ch === null || ch === undefined || ch < 75) continue
        }
        // Collect this player's fixture(s) in targetGw
        var matches = []
        for (var f = 0; f < list.length; f++) {
            var fx = list[f]
            if (!fx || fx.event !== gw || fx.finished) continue
            if (fx.team_h === el.team || fx.team_a === el.team) matches.push(fx)
        }
        if (!matches.length) continue

        var attacking = _isAttackingPos(pos)
        var fxScore = 0
        var fxLabels = []
        var bestBucket = 5
        for (var m = 0; m < matches.length; m++) {
            var mx = matches[m]
            var isHome = mx.team_h === el.team
            var opp = tms[isHome ? mx.team_a : mx.team_h] || {}
            var fdr = _fixtureFdr(mx, opp, isHome, attacking, bounds)
            var b = _fdrBucket(fdr)
            if (b < bestBucket) bestBucket = b
            fxScore += (5.5 - fdr) * 1.4 + (isHome ? 0.5 : 0)
            fxLabels.push((opp.short_name || "?") + (isHome ? " (H)" : " (A)"))
        }
        var isDouble = matches.length >= 2
        if (isDouble) fxScore *= 1.15

        var xgi90 = Number(el.expected_goal_involvements_per_90 || 0)
        var form = parseFloat(el.form) || 0
        var epNext = Number(el.ep_next || 0)
        var isPen = el.penalties_order === 1

        var score = fxScore
            + (xgi90 > 0 ? xgi90 * 4.5 : form * 0.45)
            + (form * 0.3)
            + (epNext * 0.35)
            + (isPen ? 0.8 : 0)
            + (attacking ? 0.6 : 0)

        var bits = []
        if (isDouble) bits.push("DGW")
        if (isPen) bits.push("PEN")
        if (xgi90 >= 0.25) bits.push("xGI " + xgi90.toFixed(2) + "/90")
        if (form > 0) bits.push("form " + form.toFixed(1))

        candidates.push({
            element: el.id,
            playerName: el.web_name,
            team: (tms[el.team] || {}).short_name || "",
            fixtureText: fxLabels.join(" + "),
            fdrBucket: bestBucket,
            isDouble: isDouble,
            isPen: isPen,
            score: Math.round(score * 10) / 10,
            reason: bits.join(" · ")
        })
    }
    candidates.sort(function (a, b) { return b.score - a.score })
    return candidates.slice(0, limit)
}

// Estimate saved Free Transfers (1–5) from /entry/{id}/history/.
// Under 2024/25+ FPL rules, Wildcard and Free Hit retain saved FTs.
function estimateFreeTransfers(entryHistory) {
    if (!entryHistory || !entryHistory.current || !entryHistory.current.length) return null
    var chipByGw = {}
    var chips = entryHistory.chips || []
    for (var c = 0; c < chips.length; c++) {
        if (chips[c] && chips[c].event) chipByGw[chips[c].event] = chips[c].name
    }
    var cur = entryHistory.current
    var ft = 0
    for (var i = 0; i < cur.length; i++) {
        var ev = cur[i]
        if (!ev) continue
        if (i === 0) {
            ft = 1  // after GW1, manager enters GW2 with 1 FT
            continue
        }
        var chip = chipByGw[ev.event]
        if (chip === "wildcard" || chip === "freehit") {
            // Saved FTs are retained unchanged
            continue
        }
        var spent = Number(ev.event_transfers || 0)
        ft = Math.max(0, ft - spent)
        ft = Math.min(5, ft + 1)
    }
    return Math.max(1, Math.min(5, ft))
}
