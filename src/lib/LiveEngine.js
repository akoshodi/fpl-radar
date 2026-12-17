.pragma library

// Live matchday intelligence: provisional bonus from live BPS, live auto-sub
// projection (including C -> VC failover), DefCon live progress, Effective
// Ownership safety score, and rank threats / climbers.
// Pure functions — no network, no state, no QML dependencies.

var ELEMENT_TYPE_NAME = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" }

function _indexElements(bootstrap) {
    var byId = {}
    var els = (bootstrap && bootstrap.elements) || []
    for (var i = 0; i < els.length; i++) if (els[i]) byId[els[i].id] = els[i]
    return byId
}

function _indexLive(liveSlim) {
    var byId = {}
    if (!liveSlim) return byId
    var rows = liveSlim.rows || liveSlim
    for (var i = 0; i < rows.length; i++) if (rows[i]) byId[rows[i].id] = rows[i]
    return byId
}

function _gwFixtures(fixtures, gw) {
    var list = (fixtures && fixtures.fixtures) ? fixtures.fixtures : (fixtures || [])
    var out = []
    for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].event === gw) out.push(list[i])
    }
    return out
}

// ------------------------------------------------------------ provisional bonus

// Award FPL 3-2-1 bonus per fixture from live BPS when official bonus has not
// yet been applied (all players in that fixture still have bonus === 0).
// Returns { [elementId]: provisionalBonusInt }.
function provisionalBonusByElement(liveSlim, fixtures, bootstrap, gw) {
    var out = {}
    if (!liveSlim || !liveSlim.rows || !liveSlim.rows.length) return out
    var els = _indexElements(bootstrap)
    var gwFx = _gwFixtures(fixtures, gw)

    // Fallback map: teamId -> first fixture id in this GW (used when a row
    // came from an older snapshot without explain fixture ids).
    var fxByTeam = {}
    for (var f = 0; f < gwFx.length; f++) {
        var fx = gwFx[f]
        var fid = fx.id !== undefined ? fx.id : ("fx_" + f)
        if (!fxByTeam[fx.team_h]) fxByTeam[fx.team_h] = fid
        if (!fxByTeam[fx.team_a]) fxByTeam[fx.team_a] = fid
    }

    var byFixture = {}
    var rows = liveSlim.rows
    for (var i = 0; i < rows.length; i++) {
        var r = rows[i]
        if (!r) continue
        var fids = (r.fixtures && r.fixtures.length) ? r.fixtures : null
        if (!fids) {
            var el = els[r.id]
            var fallbackId = el ? fxByTeam[el.team] : null
            if (!fallbackId) continue
            fids = [fallbackId]
        }
        for (var k = 0; k < fids.length; k++) {
            var key = fids[k]
            if (!byFixture[key]) byFixture[key] = []
            byFixture[key].push(r)
        }
    }

    for (var fxKey in byFixture) {
        var group = byFixture[fxKey]
        var hasOfficialBonus = false
        for (var g = 0; g < group.length; g++) {
            if (Number(group[g].bonus || 0) > 0) { hasOfficialBonus = true; break }
        }
        if (hasOfficialBonus) continue

        var ranked = group.filter(function (p) { return Number(p.bps || 0) > 0 })
        if (!ranked.length) continue
        ranked.sort(function (a, b) { return Number(b.bps || 0) - Number(a.bps || 0) })

        // Standard FPL tie-breaking:
        //  - 1st place (and ties): 3 pts
        //  - If 1 player at 1st: 2nd place (and ties) get 2 pts; if 1 at 2nd: 3rd (and ties) get 1 pt.
        //  - If 2 players tied at 1st: next tier gets 1 pt.
        //  - If 3+ tied at 1st: no further bonus.
        var idx = 0
        var assigned = 0
        while (idx < ranked.length && assigned < 3) {
            var score = Number(ranked[idx].bps || 0)
            var tied = []
            while (idx < ranked.length && Number(ranked[idx].bps || 0) === score) {
                tied.push(ranked[idx])
                idx++
            }
            var pts = 3 - assigned
            if (pts <= 0) break
            for (var t = 0; t < tied.length; t++) {
                var id = tied[t].id
                out[id] = (out[id] || 0) + pts
            }
            assigned += tied.length
        }
    }
    return out
}

// ------------------------------------------------------------ auto-subs

function _teamFixtureStatus(gwFx) {
    // teamId -> { allFinished, anyStarted, anyUnstarted }
    var status = {}
    for (var i = 0; i < gwFx.length; i++) {
        var fx = gwFx[i]
        var done = !!(fx.finished || fx.finished_provisional)
        var started = !!fx.started
        var teams = [fx.team_h, fx.team_a]
        for (var t = 0; t < 2; t++) {
            var tid = teams[t]
            if (!status[tid]) status[tid] = { allFinished: true, anyStarted: false, anyUnstarted: false }
            if (!done) status[tid].allFinished = false
            if (started) status[tid].anyStarted = true
            else status[tid].anyUnstarted = true
        }
    }
    return status
}

// Simulate FPL auto-subs for starters whose team has finished with 0 minutes.
// Respects valid formation minimums: >=1 GK, >=3 DEF, >=2 MID, >=1 FWD.
function projectAutoSubs(ownPicks, liveSlim, fixtures, bootstrap, gw) {
    var empty = { subbedOut: {}, subbedIn: {}, pairs: [], viceTakesCaptain: false }
    if (!ownPicks || !ownPicks.picks || !bootstrap) return empty
    if (ownPicks.active_chip === "bboost") return empty
    // If FPL has already finalised automatic_subs, don't double-simulate.
    if (ownPicks.automatic_subs && ownPicks.automatic_subs.length > 0) return empty

    var els = _indexElements(bootstrap)
    var liveById = _indexLive(liveSlim)
    var teamStatus = _teamFixtureStatus(_gwFixtures(fixtures, gw))

    var starters = []
    var bench = []
    for (var i = 0; i < ownPicks.picks.length; i++) {
        var pk = ownPicks.picks[i]
        if (Number(pk.position || 0) <= 11) starters.push(pk)
        else bench.push(pk)
    }
    bench.sort(function (a, b) { return Number(a.position || 0) - Number(b.position || 0) })

    function minsOf(elId) {
        var r = liveById[elId]
        return r ? Number(r.minutes || 0) : 0
    }
    function isFinishedZero(elId) {
        var el = els[elId]
        if (!el) return false
        var st = teamStatus[el.team]
        // Blank team (no fixture in GW) or all fixtures finished with 0 mins
        if (!st) return true
        return st.allFinished && minsOf(elId) === 0
    }
    function posType(elId) {
        var el = els[elId]
        return el ? Number(el.element_type || 3) : 3
    }
    function nameOf(elId) {
        var el = els[elId]
        return (el && el.web_name) || ("#" + elId)
    }

    // Count current active formation (1=GK, 2=DEF, 3=MID, 4=FWD)
    var counts = { 1: 0, 2: 0, 3: 0, 4: 0 }
    for (var s = 0; s < starters.length; s++) counts[posType(starters[s].element)]++

    var usedBench = {}
    var subbedOut = {}
    var subbedIn = {}
    var pairs = []

    for (var j = 0; j < starters.length; j++) {
        var stPick = starters[j]
        if (!isFinishedZero(stPick.element)) continue
        var outType = posType(stPick.element)
        var chosen = null
        for (var b = 0; b < bench.length; b++) {
            var bp = bench[b]
            if (usedBench[bp.element]) continue
            if (minsOf(bp.element) <= 0) continue
            var inType = posType(bp.element)
            if (outType === 1) {
                if (inType !== 1) continue
            } else {
                if (inType === 1) continue
                // Test formation legality after swap
                counts[outType]--
                counts[inType]++
                var valid = counts[2] >= 3 && counts[3] >= 2 && counts[4] >= 1
                counts[outType]++
                counts[inType]--
                if (!valid) continue
            }
            chosen = bp
            break
        }
        if (chosen) {
            usedBench[chosen.element] = true
            subbedOut[stPick.element] = true
            subbedIn[chosen.element] = true
            counts[outType]--
            counts[posType(chosen.element)]++
            pairs.push({
                outElement: stPick.element,
                outName: nameOf(stPick.element),
                inElement: chosen.element,
                inName: nameOf(chosen.element),
                inPts: liveById[chosen.element] ? Number(liveById[chosen.element].pts || 0) : 0
            })
        }
    }

    // Captain -> Vice-Captain failover
    var cap = null, vc = null
    for (var c = 0; c < ownPicks.picks.length; c++) {
        if (ownPicks.picks[c].is_captain) cap = ownPicks.picks[c]
        if (ownPicks.picks[c].is_vice_captain) vc = ownPicks.picks[c]
    }
    var viceTakesCaptain = !!(cap && vc && isFinishedZero(cap.element) && minsOf(vc.element) > 0)

    return {
        subbedOut: subbedOut,
        subbedIn: subbedIn,
        pairs: pairs,
        viceTakesCaptain: viceTakesCaptain
    }
}

// ------------------------------------------------------------ live breakdown

// Complete live points + bonus + auto-subs + DefCon progress + playing counts.
function computeLiveBreakdown(ownPicks, liveSlim, fixtures, bootstrap, gw) {
    var empty = {
        confirmedPoints: null,
        provisionalBonus: 0,
        autoSubPoints: 0,
        transferCost: 0,
        netPoints: null,
        yetToPlay: 0,
        playingNow: 0,
        provBonusById: {},
        defconLiveById: {},
        autoSubs: { subbedOut: {}, subbedIn: {}, pairs: [], viceTakesCaptain: false }
    }
    if (!ownPicks || !ownPicks.picks) return empty
    var transferCost = (ownPicks.entry_history && typeof ownPicks.entry_history.event_transfers_cost === "number")
        ? ownPicks.entry_history.event_transfers_cost : 0
    empty.transferCost = transferCost

    if (!liveSlim || !liveSlim.rows) return empty

    var els = _indexElements(bootstrap)
    var liveById = _indexLive(liveSlim)
    var gwFx = _gwFixtures(fixtures, gw)
    var teamStatus = _teamFixtureStatus(gwFx)
    var provBonusById = provisionalBonusByElement(liveSlim, fixtures, bootstrap, gw)
    var autoSubs = projectAutoSubs(ownPicks, liveSlim, fixtures, bootstrap, gw)

    // Live DefCon progress for squad players who featured
    var defconLiveById = {}
    for (var d = 0; d < ownPicks.picks.length; d++) {
        var eid = ownPicks.picks[d].element
        var lr = liveById[eid]
        if (!lr || !lr.defcon) continue
        var el = els[eid]
        var threshold = (el && Number(el.element_type) === 2) ? 10 : 12
        if (lr.defcon >= threshold - 3) {
            defconLiveById[eid] = { count: lr.defcon, threshold: threshold, hit: lr.defcon >= threshold }
        }
    }

    var confirmedPoints = 0
    var provisionalBonus = 0
    var autoSubPoints = 0
    var counted = 0
    var yetToPlay = 0
    var playingNow = 0
    var capMult = 2
    for (var cm = 0; cm < ownPicks.picks.length; cm++) {
        if (ownPicks.picks[cm].is_captain && ownPicks.picks[cm].multiplier > 1) {
            capMult = Number(ownPicks.picks[cm].multiplier)
        }
    }

    for (var i = 0; i < ownPicks.picks.length; i++) {
        var pk = ownPicks.picks[i]
        var baseMult = Number(pk.multiplier || 0)
        var lr2 = liveById[pk.element]
        var pts = lr2 ? Number(lr2.pts || 0) : 0
        var pb = provBonusById[pk.element] || 0

        if (baseMult > 0) {
            var el2 = els[pk.element]
            var st = el2 ? teamStatus[el2.team] : null
            if (st) {
                if (!st.anyStarted && st.anyUnstarted) yetToPlay++
                else if (st.anyStarted && !st.allFinished) playingNow++
            }
            if (lr2 !== undefined) {
                confirmedPoints += pts * baseMult
                counted++
            }
            if (!autoSubs.subbedOut[pk.element]) {
                provisionalBonus += pb * baseMult
            }
        }
        if (autoSubs.subbedIn[pk.element]) {
            autoSubPoints += pts
            provisionalBonus += pb
            counted++
        }
        if (autoSubs.viceTakesCaptain && pk.is_vice_captain) {
            var extraMult = capMult - (baseMult > 0 ? baseMult : 1)
            if (extraMult > 0) {
                autoSubPoints += pts * extraMult
                provisionalBonus += pb * extraMult
            }
        }
    }

    if (counted === 0) return empty

    return {
        confirmedPoints: confirmedPoints,
        provisionalBonus: provisionalBonus,
        autoSubPoints: autoSubPoints,
        transferCost: transferCost,
        netPoints: confirmedPoints + provisionalBonus + autoSubPoints - transferCost,
        yetToPlay: yetToPlay,
        playingNow: playingNow,
        provBonusById: provBonusById,
        defconLiveById: defconLiveById,
        autoSubs: autoSubs
    }
}

// ------------------------------------------------------------ EO & rank threats

// Compute Elite Safety Score (EO-weighted live average of sampled elites) plus
// biggest rank threats (high EO you don't own/captain) and climbers (your
// active players outscoring their EO).
function computeEoImpact(ownPicks, liveSlim, provBonusById, eoByElement, bootstrap) {
    var empty = { eliteAvg: null, threats: [], climbers: [] }
    if (!eoByElement || !bootstrap) return empty
    var els = _indexElements(bootstrap)
    var liveById = _indexLive(liveSlim)
    var prov = provBonusById || {}

    var ownMult = {}
    if (ownPicks && ownPicks.picks) {
        for (var i = 0; i < ownPicks.picks.length; i++) {
            ownMult[ownPicks.picks[i].element] = Number(ownPicks.picks[i].multiplier || 0)
        }
    }

    var hasLive = !!(liveSlim && liveSlim.rows && liveSlim.rows.length > 0)
    var eliteAvg = 0
    var threats = []
    var climbers = []

    for (var idStr in eoByElement) {
        var id = Number(idStr)
        var eo = Number(eoByElement[idStr] || 0)
        if (eo <= 0) continue
        var el = els[id]
        if (!el) continue
        var lr = liveById[id]
        var pts = hasLive ? ((lr ? Number(lr.pts || 0) : 0) + (prov[id] || 0)) : Number(el.event_points || 0)
        eliteAvg += (eo / 100) * pts

        var myMult = ownMult[id] || 0
        var netExposure = myMult - (eo / 100)  // negative = threat, positive = sword
        var impact = netExposure * pts

        if (netExposure < -0.15) {
            threats.push({
                element: id,
                playerName: el.web_name,
                eoPct: Math.round(eo * 10) / 10,
                pts: pts,
                impact: Math.round(impact * 10) / 10,
                sortKey: hasLive ? -impact : eo
            })
        } else if (myMult > 0 && netExposure > 0.15 && pts > 0) {
            climbers.push({
                element: id,
                playerName: el.web_name,
                eoPct: Math.round(eo * 10) / 10,
                pts: pts,
                multiplier: myMult,
                impact: Math.round(impact * 10) / 10,
                sortKey: impact
            })
        }
    }

    threats.sort(function (a, b) { return b.sortKey - a.sortKey })
    climbers.sort(function (a, b) { return b.sortKey - a.sortKey })

    return {
        eliteAvg: Math.round(eliteAvg * 10) / 10,
        threats: threats.slice(0, 3),
        climbers: climbers.slice(0, 3)
    }
}
