.pragma library
.import "lib/FplApi.js" as Api
.import "lib/TopManagerAnalysis.js" as Analysis
.import "lib/LineupCheck.js" as Lineup
.import "lib/FixturePlanner.js" as Planner
.import "lib/SquadAnalysis.js" as Squad
.import "lib/SlimStore.js" as Slim
.import "lib/LiveEngine.js" as Live

// Single source of truth for both BarWidget.qml and Panel.qml.
// Owns timers/refresh scheduling and exposes plain getters the QML
// files bind to. No QML-specific code lives here — keep it testable
// as plain JS.
//
// Phase 1 scope (docs/ROADMAP.md): deadline countdown (local calc,
// no network per tick) + live gameweek points for the user's own team.
// Phase 2 (done): squad-news flags + chip tracker for the panel.
// Later phases fill in priceWatch (P3) and refreshTopManagerAnalysis
// (P4) — those remain stubs below.
//
// QML reactivity note: QML bindings to library functions are evaluated
// once and do NOT re-run on their own. BarWidget.qml owns a cheap 1s
// `tick` counter and a 60s refresh Timer; every getter below accepts an
// optional ignored `_tick` argument purely so QML can write e.g.
// `Model.deadlineText(tick)` and force re-evaluation each second.
// The argument never affects the result.

var state = {
    settings: {
        entryId: null,          // user's FPL team id, set via panel settings
        leagueId: 314,          // default: global "Overall" league
        topManagerSampleSize: 50
    },
    cache: {
        bootstrapStatic: null,  // { data, fetchedAt }
        bootstrapStaticPrev: null, // previous snapshot — baseline for price watch
        fixtures: null,         // { data, fetchedAt }
        entry: null,            // { data, fetchedAt, entryId } — entry/{id}/ summary
        entryHistory: null,     // { data, fetchedAt, entryId } — entry/{id}/history/ (chip usage)
        entryTransfers: null,   // { data, fetchedAt, entryId } — entry/{id}/transfers/
        ownPicks: null,         // { data, fetchedAt, gameweek, entryId }
        liveEvent: null,        // { slim: {gameweek, rows}, fetchedAt, gameweek }
        topManagerAnalysis: null // { data, fetchedAt, gameweek, sampleSize }
    },
    lastError: null,            // last fetch failure string (kept for debugging)
    form: {}                    // per-player per-GW lines, grown from live data
}

// TTLs mirror docs/DATA_SOURCES.md. Keep in one place so every
// consumer checks freshness the same way.
var TTL_MS = {
    bootstrapStatic: 6 * 3600 * 1000,  // 6 hours
    fixtures: 6 * 3600 * 1000,         // 6 hours
    entry: 3600 * 1000,                // 1 hour
    entryHistory: 3600 * 1000,         // 1 hour (chip tracker)
    ownPicks: 3600 * 1000,             // 1 hour for own team
    liveEvent: 60 * 1000,              // 60s, only polled while a GW is live
    topManagerAnalysis: 24 * 3600 * 1000 // daily (docs/DATA_SOURCES.md)
}

var DEADLINE_AMBER_MS = 3 * 3600 * 1000   // under 3h → amber
var DEADLINE_RED_MS = 30 * 60 * 1000      // under 30m → red

// --- Time (overridable for fixture tests) ---

var _nowOverride = null
function _now() {
    if (_nowOverride !== null) return _nowOverride
    return Date.now()
}
function setNowOverride(msOrNull) { _nowOverride = msOrNull }

// --- Pluggable persistence (zero-dependency) ---
//
// The bar widget wires a FileView-backed adapter (Quickshell.Io) once at
// startup: load() on boot, save() after every successful fetch. What gets
// written is a SLIM snapshot (lib/SlimStore) — same shape the getters
// read, minus unused fields — because bootstrap-static is ~6MB as served
// and the shell restarts often. Without this the plugin would re-run the
// whole pipeline (incl. ~N sequential per-manager requests) every login
// and price watch would never get a baseline.
// Without an adapter the state is memory-only for the session: everything
// still works, it just refetches.

var _storage = null  // { load: function() -> string|null, save: function(string) }
function setStorage(adapter) { _storage = adapter }

// Monotonic counter bumped only when cached data or settings actually change.
// Panel.qml binds expensive getters to dataVersion() instead of the 1s
// countdown tick so static tables aren't recomputed every second.
var _dataVersion = 0
function dataVersion() { return _dataVersion }
function _bumpData() { _dataVersion++ }


// Disk snapshot API (called by the QML FileView adapter).
function snapshotJson() { return JSON.stringify(Slim.snapshot(state)) }

function restoreSnapshot(jsonOrObj) {
    var obj = jsonOrObj
    if (typeof obj === "string") {
        try { obj = JSON.parse(obj) } catch (e) { return false }
    }
    var restored = Slim.restore(obj)
    if (!restored) return false
    if (restored.settings) {
        if (restored.settings.entryId !== undefined) state.settings.entryId = restored.settings.entryId
        if (restored.settings.leagueId) state.settings.leagueId = restored.settings.leagueId
        if (restored.settings.topManagerSampleSize) {
            state.settings.topManagerSampleSize = _clampSampleSize(restored.settings.topManagerSampleSize)
        }
    }
    for (var k in restored.cache) state.cache[k] = restored.cache[k]
    // Own-team caches restored from disk don't carry their entry id; re-tag
    // so a snapshot of the same team isn't treated as another team's.
    var eid = state.settings.entryId
    if (eid && state.cache.ownPicks) state.cache.ownPicks.entryId = eid
    if (eid && state.cache.entry) state.cache.entry.entryId = eid
    if (eid && state.cache.entryHistory) state.cache.entryHistory.entryId = eid
    if (eid && state.cache.entryTransfers) state.cache.entryTransfers.entryId = eid
    state.form = restored.form || {}
    _bumpData()
    return true
}

function persist() {
    _bumpData()
    if (!_storage || !_storage.save) return
    try { _storage.save(snapshotJson()) } catch (e) { /* never crash UI on save */ }
}

function setEntryId(entryId) {
    state.settings.entryId = entryId ? Number(entryId) : null
    // Switching teams invalidates per-team caches; shared bootstrap stays.
    state.cache.ownPicks = null
    state.cache.liveEvent = null
    state.cache.entry = null
    state.cache.entryHistory = null
    state.cache.entryTransfers = null
    persist()
}

function setLeagueId(leagueId) {
    state.settings.leagueId = Number(leagueId) || 314
    persist()
}

function setTopManagerSampleSize(n) {
    state.settings.topManagerSampleSize = _clampSampleSize(n)
    persist()
}

function _clampSampleSize(n) {
    n = Number(n) || 50
    if (n < 1) return 1
    if (n > 200) return 200  // ROADMAP cap: don't self-inflict rate limits
    return Math.floor(n)
}

// --- Cache freshness ---

function _isFresh(entry, ttlMs) {
    if (!entry || !entry.fetchedAt) return false
    return (_now() - entry.fetchedAt) < ttlMs
}

// True when we hold data but it is older than its TTL or the last fetch
// failed — drives the visible "stale" indicator, never a blank widget.
function isStale(_tick) {
    if (state.lastError) return true
    if (state.cache.bootstrapStatic && !_isFresh(state.cache.bootstrapStatic, TTL_MS.bootstrapStatic)) return true
    if (state.settings.entryId && state.cache.ownPicks && !_isFresh(state.cache.ownPicks, TTL_MS.ownPicks)) return true
    return false
}

function staleText(_tick) {
    return isStale(_tick) ? " (stale)" : ""
}

function lastError() { return state.lastError }

function hasEntryId(_tick) {
    return !!state.settings.entryId
}

// Deep link for the panel footer's "Open FPL" button: the manager's own
// team page when configured, else the FPL homepage. Click-only, never
// fetched — the API host stays the sole network contact.
function fplUrl(_tick) {
    if (state.settings.entryId) {
        var gw = displayGameweek()
        var suffix = gw !== null ? "/event/" + gw : ""
        return "https://fantasy.premierleague.com/entry/" + state.settings.entryId + suffix
    }
    return "https://fantasy.premierleague.com/"
}

// --- Bootstrap / gameweek helpers (pure, local-only) ---

function _events() {
    var bs = state.cache.bootstrapStatic
    if (!bs || !bs.data || !bs.data.events) return []
    return bs.data.events
}

function currentEvent() {
    var events = _events()
    for (var i = 0; i < events.length; i++) {
        if (events[i].is_current) return events[i]
    }
    return null
}

function nextEvent() {
    var events = _events()
    for (var j = 0; j < events.length; j++) {
        if (events[j].is_next) return events[j]
    }
    return null
}

// The gameweek whose points the widget should show: the live/current
// one if known, else the upcoming one, else null.
function displayGameweek() {
    var cur = currentEvent()
    if (cur) return cur.id
    var nxt = nextEvent()
    if (nxt) return nxt.id
    return null
}

function deadlineMs() {
    var nxt = nextEvent()
    if (!nxt || !nxt.deadline_time) return null
    var ms = Date.parse(nxt.deadline_time)
    if (isNaN(ms)) return null
    return ms
}

function msUntilDeadline() {
    var dl = deadlineMs()
    if (dl === null) return null
    return dl - _now()
}

// --- Bar widget getters (cheap: local calc over cached state only) ---

function isLive(_tick) {
    var cur = currentEvent()
    if (!cur) return false
    // Bootstrap flags: a current, unfinished gameweek whose deadline has
    // passed is the live window (first kickoff → last full-time+bonus).
    if (cur.finished) return false
    var dl = deadlineMs()
    var next = nextEvent()
    // If the "current" GW's own deadline is known, use it; otherwise fall
    // back to the next deadline when current and next are the same event.
    // When the shape is unrecognisable, assume NOT live: a false negative
    // just delays live polling, while a false positive paints the pill
    // urgent red and hammers the live endpoint for no reason.
    if (cur.deadline_time) {
        var curDl = Date.parse(cur.deadline_time)
        if (!isNaN(curDl)) return _now() >= curDl
        return false
    }
    if (dl !== null && next && cur.id === next.id) return _now() >= dl
    return false
}

function isInLiveWindow() {
    return isLive()
}

function liveSummaryText(_tick) {
    if (!state.settings.entryId) return "Set FPL ID in panel"
    var gw = displayGameweek()
    var gwLabel = gw !== null ? "GW" + gw : "FPL"
    var pts = ownGwPoints()
    var stale = staleText(_tick)
    if (pts === null) {
        if (!state.cache.ownPicks) return gwLabel + ": --" + stale
        var fb = _picksFallbackPoints()
        if (fb !== null) return gwLabel + ": " + fb + " pts" + stale
        return gwLabel + ": --" + stale
    }
    var hit = ownGwTransferCost()
    var hitSuffix = hit > 0 ? " (-" + hit + " hit)" : ""
    if (isLive(_tick)) return gwLabel + " Live: " + pts + " pts" + hitSuffix + stale
    return gwLabel + ": " + pts + " pts" + hitSuffix + stale
}

function deadlineText(_tick) {
    var ms = msUntilDeadline()
    if (ms === null) return "Deadline: --"
    var nxt = nextEvent()
    var gwLabel = nxt ? "GW" + nxt.id : "Deadline"
    if (ms <= 0) return gwLabel + " deadline passed"
    return gwLabel + ": " + formatDuration(ms)
}

function deadlineColor(_tick) {
    var ms = msUntilDeadline()
    if (ms === null || ms <= 0) return "#cccccc"
    if (ms < DEADLINE_RED_MS) return "#e74c3c"
    if (ms < DEADLINE_AMBER_MS) return "#f39c12"
    return "#cccccc"
}

function formatDuration(ms) {
    if (ms < 0) ms = 0
    var totalSec = Math.floor(ms / 1000)
    var days = Math.floor(totalSec / 86400)
    var hours = Math.floor((totalSec % 86400) / 3600)
    var mins = Math.floor((totalSec % 3600) / 60)
    var secs = totalSec % 60
    if (days > 0) return days + "d " + hours + "h " + mins + "m"
    if (hours > 0) return hours + "h " + mins + "m"
    return mins + "m " + (secs < 10 ? "0" : "") + secs + "s"
}

function togglePanel() {
    // Hook for Omarchy's panel-open API for this plugin kind.
    // The scaffold does not define that API surface; BarWidget's
    // MouseArea click calls this so there is exactly one place to wire
    // it up once the host API is confirmed. No-op until then.
}

// --- Live points computation (pure: picks + live-event JSON in) ---

// liveData: slim live payload ({ gameweek, rows: [{id, pts, ...}] })
// picksData: raw /entry/{id}/event/{gw}/picks/ response ({ picks: [...] })
// Returns integer points for the starting XI (multiplier > 0), or null
// when there is nothing usable to compute from.
function computeLivePoints(picksData, liveData) {
    if (!picksData || !picksData.picks || !liveData || !liveData.rows) return null
    var liveById = {}
    for (var i = 0; i < liveData.rows.length; i++) {
        var el = liveData.rows[i]
        if (el && el.id !== undefined) liveById[el.id] = el.pts
    }
    var total = 0
    var counted = 0
    for (var j = 0; j < picksData.picks.length; j++) {
        var pick = picksData.picks[j]
        var mult = Number(pick.multiplier || 0)
        if (mult <= 0) continue  // bench — excluded until autosubs resolve
        if (liveById[pick.element] === undefined) continue
        total += liveById[pick.element] * mult
        counted++
    }
    if (counted === 0) return null
    return total
}

// entry_history.points embedded in the picks response — the confirmed GW
// total (distinct from entry_history.total_points, which is the season sum).
function _picksFallbackPoints() {
    var op = state.cache.ownPicks
    if (op && op.data && op.data.entry_history) {
        if (typeof op.data.entry_history.points === "number") return op.data.entry_history.points
        if (typeof op.data.entry_history.total_points === "number") return op.data.entry_history.total_points
    }
    return null
}

function ownGwTransferCost() {
    var op = state.cache.ownPicks
    if (op && op.data && op.data.entry_history && typeof op.data.entry_history.event_transfers_cost === "number") {
        return op.data.entry_history.event_transfers_cost
    }
    return 0
}

function liveBreakdown() {
    var op = state.cache.ownPicks
    var le = state.cache.liveEvent
    var liveSlim = (op && le && le.slim && op.gameweek && le.gameweek === op.gameweek) ? le.slim : null
    return Live.computeLiveBreakdown(
        op ? op.data : null,
        liveSlim,
        _fixturesData(),
        _bootstrapData(),
        op ? op.gameweek : displayGameweek()
    )
}

// Best available net GW points figure for the cached picks' gameweek:
// live calc (including provisional bonus + projected auto-subs) when live
// data matches the picks GW, else confirmed entry_history GW points, minus
// any transfer hit cost.
function ownGwPoints() {
    var op = state.cache.ownPicks
    if (!op || !op.data) return null
    var lb = liveBreakdown()
    if (lb && lb.netPoints !== null) return lb.netPoints
    var fb = _picksFallbackPoints()
    if (fb === null) return null
    return fb - ownGwTransferCost()
}

function eoByElement() {
    var a = state.cache.topManagerAnalysis
    if (!a || !a.data || !a.data.differentials) return null
    var map = {}
    for (var i = 0; i < a.data.differentials.length; i++) {
        var row = a.data.differentials[i]
        map[row.element] = (row.eoPct !== undefined && row.eoPct !== null) ? row.eoPct : row.topOwnershipPct
    }
    return map
}

function eoImpact() {
    var lb = liveBreakdown()
    return Live.computeEoImpact(
        _ownPicksData(),
        _liveSlim(),
        lb ? lb.provBonusById : null,
        eoByElement(),
        _bootstrapData()
    )
}

function liveHeroSubline() {
    var parts = []
    var lb = liveBreakdown()
    if (lb && lb.netPoints !== null) {
        if (lb.provisionalBonus > 0) parts.push("+" + lb.provisionalBonus + " prov bonus")
        if (lb.autoSubPoints > 0) parts.push("+" + lb.autoSubPoints + " autosubs")
        if (lb.playingNow > 0) parts.push(lb.playingNow + " playing")
        if (lb.yetToPlay > 0) parts.push(lb.yetToPlay + " left")
    }
    var impact = eoImpact()
    var pts = ownGwPoints()
    if (impact && impact.eliteAvg !== null && impact.eliteAvg > 0 && pts !== null) {
        var diff = Math.round((pts - impact.eliteAvg) * 10) / 10
        var arrow = diff > 0 ? "▲" : (diff < 0 ? "▼" : "–")
        var sign = diff > 0 ? "+" : ""
        parts.push("vs elite avg " + impact.eliteAvg + " (" + sign + diff + " " + arrow + ")")
    }
    return parts.join(" · ")
}

// ---- Panel getters: Squad news (Phase 2) ----

// FPL status codes on bootstrap-static elements (see DATA_SOURCES.md).
var STATUS_LABELS = {
    a: "Available",
    i: "Injured",
    d: "Doubtful",
    s: "Suspended",
    u: "Unavailable"
}

// Flag-worthy statuses; "a" (available) rows never surface.
function _isFlagStatus(status) {
    return status === "i" || status === "d" || status === "s" || status === "u"
}

// Pure: build squad-news rows from raw bootstrap-static + raw picks.
// Each row: { playerName, status, statusLabel, note, chanceOfPlaying,
//   isCaptain, isViceCaptain, onBench }.
function computeSquadNews(bootstrapData, picksData) {
    if (!bootstrapData || !picksData || !picksData.picks) return []
    var elements = bootstrapData.elements || []
    var byId = {}
    for (var i = 0; i < elements.length; i++) {
        if (elements[i] && elements[i].id !== undefined) byId[elements[i].id] = elements[i]
    }
    var rows = []
    for (var j = 0; j < picksData.picks.length; j++) {
        var pick = picksData.picks[j]
        var el = byId[pick.element]
        if (!el) continue
        var news = (el.news || "").replace(/^\s+|\s+$/g, "")
        var flagged = _isFlagStatus(el.status)
        if (!flagged && news === "") continue
        rows.push({
            playerName: el.web_name || ("#" + pick.element),
            status: el.status || "",
            statusLabel: STATUS_LABELS[el.status] || (el.status || "Unknown"),
            note: news !== "" ? news : (STATUS_LABELS[el.status] || "Status changed"),
            chanceOfPlaying: (el.chance_of_playing_this_round !== null &&
                el.chance_of_playing_this_round !== undefined)
                ? el.chance_of_playing_this_round : null,
            isCaptain: !!pick.is_captain,
            isViceCaptain: !!pick.is_vice_captain,
            onBench: !(Number(pick.multiplier || 0) > 0)
        })
    }
    // Most severe first: suspended/unavailable, injured, doubtful — then
    // captains within the same band so the scary rows read first.
    var severity = { s: 0, u: 0, i: 1, d: 2 }
    rows.sort(function (a, b) {
        var sa = severity[a.status] !== undefined ? severity[a.status] : 3
        var sb = severity[b.status] !== undefined ? severity[b.status] : 3
        if (sa !== sb) return sa - sb
        if (a.isCaptain !== b.isCaptain) return a.isCaptain ? -1 : 1
        if (a.isViceCaptain !== b.isViceCaptain) return a.isViceCaptain ? -1 : 1
        return 0
    })
    return rows
}

// Panel-facing getter: cached data only, never fetches. Empty array means
// "no flags" when we have both caches, "no data yet" otherwise — the panel
// tells those apart via squadNewsState().
function squadNews() {
    var bs = state.cache.bootstrapStatic
    var op = state.cache.ownPicks
    if (!bs || !bs.data || !op || !op.data) return []
    return computeSquadNews(bs.data, op.data)
}

// "ready" (both caches present — empty list genuinely means all clear),
// "need-id" (no Team ID configured), or "loading" (waiting on fetches).
function squadNewsState() {
    if (!state.settings.entryId) return "need-id"
    if (!state.cache.bootstrapStatic || !state.cache.bootstrapStatic.data) return "loading"
    if (!state.cache.ownPicks || !state.cache.ownPicks.data) return "loading"
    return "ready"
}

// ---- Panel getters: Lineup check (bench/VC safety) ----

function lineupCheck() {
    var bs = state.cache.bootstrapStatic
    var op = state.cache.ownPicks
    if (!bs || !bs.data || !op || !op.data) {
        return { captain: { playerName: "—", risk: false, note: "not set" },
                 vice: { playerName: "—", risk: false, note: "not set" },
                 risks: [], cardRisks: [], allClear: true }
    }
    var fx = state.cache.fixtures && state.cache.fixtures.data ? state.cache.fixtures.data : null
    var r = Lineup.computeLineupCheck(op.data, bs.data, fx, op.gameweek)
    // QML evaluates text bindings even when invisible — never hand back
    // null heads; the panel tests .risk instead.
    if (!r.captain) r.captain = { playerName: "—", risk: false, note: "not set" }
    if (!r.vice) r.vice = { playerName: "—", risk: false, note: "not set" }
    if (!r.cardRisks) r.cardRisks = []
    return r
}

function lineupState() {
    if (!state.settings.entryId) return "need-id"
    if (!state.cache.bootstrapStatic || !state.cache.bootstrapStatic.data) return "loading"
    if (!state.cache.ownPicks || !state.cache.ownPicks.data) return "loading"
    return "ready"
}

// ---- Panel getters: Transfer digest (your GW transfers vs elites) ----

function needsEntryTransfersRefresh() {
    if (!state.settings.entryId) return false
    var tr = state.cache.entryTransfers
    if (!tr || !tr.data) return true
    if (tr.entryId !== state.settings.entryId) return true
    return !_isFresh(tr, TTL_MS.entry)
}

function refreshEntryTransfersIfDue() {
    if (!needsEntryTransfersRefresh()) return
    var entryId = state.settings.entryId
    try {
        Api.fetchTransfers(
            entryId,
            function (data) {
                state.cache.entryTransfers = { data: data, fetchedAt: _now(), entryId: entryId }
                state.lastError = null
                persist()
            },
            function (err) {
                state.lastError = String(err)
                persist()
            }
        )
    } catch (e) {
        state.lastError = String(e)
    }
}

function transferDigest() {
    var empty = { event: displayGameweek(), moves: [] }
    var tr = state.cache.entryTransfers
    var bs = state.cache.bootstrapStatic
    if (!tr || !tr.data || !bs || !bs.data) return empty
    var gw = displayGameweek()
    if (gw === null) return empty
    var elements = bs.data.elements || []
    var playerById = {}
    for (var i = 0; i < elements.length; i++) {
        if (elements[i] && elements[i].id !== undefined) {
            playerById[elements[i].id] = { name: elements[i].web_name }
        }
    }
    var eliteByElement = null
    var a = state.cache.topManagerAnalysis
    if (a && a.data && a.data.differentials) {
        eliteByElement = {}
        for (var d = 0; d < a.data.differentials.length; d++) {
            eliteByElement[a.data.differentials[d].element] = a.data.differentials[d].topOwnershipPct
        }
    }
    return Analysis.computeTransferDigest(tr.data, gw, playerById, eliteByElement)
}

function transferDigestState() {
    if (!state.settings.entryId) return "need-id"
    if (!state.cache.entryTransfers || !state.cache.entryTransfers.data) return "loading"
    if (!state.cache.bootstrapStatic || !state.cache.bootstrapStatic.data) return "loading"
    return "ready"
}

// ---- Panel getters: Season history (points sparkline + rank) ----
// The /history/ payload already carries the full season (current[]), so
// no LocalStorage accumulation is needed — see ARCHITECTURE.md.

function _seasonCurrent() {
    var eh = state.cache.entryHistory
    if (!eh || !eh.data || !eh.data.current) return null
    return eh.data.current
}

function seasonState() {
    if (!state.settings.entryId) return "need-id"
    if (!_seasonCurrent()) return "loading"
    return "ready"
}

function seasonPoints() {
    var cur = _seasonCurrent()
    if (!cur) return []
    var pts = []
    for (var i = 0; i < cur.length; i++) {
        if (cur[i] && typeof cur[i].points === "number") pts.push(cur[i].points)
    }
    return pts
}

function seasonRanks() {
    var cur = _seasonCurrent()
    if (!cur) return []
    var ranks = []
    for (var j = 0; j < cur.length; j++) {
        if (cur[j] && typeof cur[j].rank === "number") ranks.push(cur[j].rank)
    }
    return ranks
}

function seasonBest() {
    var pts = seasonPoints()
    // Never null: QML text bindings evaluate even when invisible.
    if (pts.length === 0) return { points: 0, gw: 0 }
    var best = pts[0]
    var gw = 1
    for (var i = 1; i < pts.length; i++) {
        if (pts[i] > best) { best = pts[i]; gw = i + 1 }
    }
    return { points: best, gw: gw }
}

function seasonRankLine() {
    var ranks = seasonRanks()
    if (ranks.length === 0) return ""
    var first = ranks[0]
    var last = ranks[ranks.length - 1]
    var move = first - last  // positive = climbed
    var arrow = move > 0 ? "▲ " : (move < 0 ? "▼ " : "– ")
    return "Rank " + _fmtInt(last) + " (" + arrow + _fmtInt(Math.abs(move)) + " since GW1)"
}

function _fmtInt(n) {
    var s = String(Math.abs(Math.round(Number(n) || 0)))
    var out = ""
    while (s.length > 3) {
        out = "," + s.slice(-3) + out
        s = s.slice(0, -3)
    }
    return s + out
}

// ---- Per-player form history (accumulated from the live endpoint) ----
// One live fetch per gameweek yields every player's GW line at once, so
// this is a free, growing per-player series: points, BPS, xGI, minutes.
// Kept in the disk snapshot, so it survives restarts and only ever grows
// by one row per gameweek. Trimmed to the last 12 GWs per player.

var FORM_MAX_GWS = 12

function recordFormFromLive(slim, gw) {
    if (!slim || !slim.rows || gw === null || gw === undefined) return
    if (!state.form) state.form = {}
    for (var i = 0; i < slim.rows.length; i++) {
        var r = slim.rows[i]
        var series = state.form[r.id] || []
        var entry = { gw: gw, pts: r.pts, bps: r.bps, xgi: r.xgi, ict: r.ict, minutes: r.minutes }
        var idx = -1
        for (var k = 0; k < series.length; k++) {
            if (series[k].gw === gw) { idx = k; break }
        }
        if (idx >= 0) {
            series[idx] = entry
        } else {
            series.push(entry)
            series.sort(function (a, b) { return a.gw - b.gw })
            if (series.length > FORM_MAX_GWS) series = series.slice(series.length - FORM_MAX_GWS)
        }
        state.form[r.id] = series
    }
}

// ---- Panel getters: Squad intelligence ----

function _bootstrapData() {
    return state.cache.bootstrapStatic ? state.cache.bootstrapStatic.data : null
}

function _fixturesData() {
    return state.cache.fixtures ? state.cache.fixtures.data : null
}

function _ownPicksData() {
    return state.cache.ownPicks ? state.cache.ownPicks.data : null
}

function _liveSlim() {
    return state.cache.liveEvent ? state.cache.liveEvent.slim : null
}

// element id -> sampled-elite ownership %, or null while the sample is
// missing. Reused by the transfer digest, captain call and squad badges.
function eliteOwnershipByElement() {
    var a = state.cache.topManagerAnalysis
    if (!a || !a.data || !a.data.differentials) return null
    var map = {}
    for (var i = 0; i < a.data.differentials.length; i++) {
        map[a.data.differentials[i].element] = a.data.differentials[i].topOwnershipPct
    }
    return map
}

function squadRows() {
    return Squad.squadRows(
        _bootstrapData(),
        _ownPicksData(),
        _liveSlim(),
        _fixturesData(),
        eliteOwnershipByElement(),
        state.cache.bootstrapStaticPrev ? state.cache.bootstrapStaticPrev.data : null,
        state.form,
        displayGameweek(),
        liveBreakdown()
    )
}

function squadState() {
    if (!state.settings.entryId) return "need-id"
    if (!_bootstrapData() || !_ownPicksData()) return "loading"
    return "ready"
}

// Next `n` gameweeks with FPL difficulty for one owned player's team.
function playerFixtureRun(teamId, n) {
    return Squad.fixtureRun(_bootstrapData(), _fixturesData(), teamId, displayGameweek(), n || 5)
}

function entryBank() {
    var en = state.cache.entry
    if (en && en.data && en.data.last_deadline_bank !== null && en.data.last_deadline_bank !== undefined) {
        return Number(en.data.last_deadline_bank)
    }
    var op = state.cache.ownPicks
    if (op && op.data && op.data.entry_history && typeof op.data.entry_history.bank === "number") {
        return op.data.entry_history.bank
    }
    return null
}

function estimatedFreeTransfers() {
    var eh = state.cache.entryHistory
    if (!eh || !eh.data) return null
    return Squad.estimateFreeTransfers(eh.data)
}

function budgetSummaryText() {
    var parts = []
    var b = entryBank()
    if (b !== null) parts.push("Bank " + formatCost(b))
    var ft = estimatedFreeTransfers()
    if (ft !== null) parts.push("~" + ft + " FT")
    return parts.join(" · ")
}

function miniLeagues() {
    var en = state.cache.entry
    if (!en || !en.data || !en.data.classicLeagues) return []
    var raw = en.data.classicLeagues
    var priv = []
    for (var i = 0; i < raw.length; i++) {
        var lg = raw[i]
        if (!lg || lg.league_type !== "x") continue
        var rank = lg.entry_rank
        var last = lg.entry_last_rank
        var move = (rank !== null && last !== null && last > 0) ? (last - rank) : 0
        var moveText = move > 0 ? ("▲" + move) : (move < 0 ? ("▼" + Math.abs(move)) : "–")
        priv.push({
            id: lg.id,
            name: lg.name,
            rank: rank,
            move: move,
            moveText: moveText
        })
    }
    return priv.slice(0, 6)
}

function transferIdeas() {
    return Squad.transferIdeas(_bootstrapData(), _fixturesData(), squadRows(), {
        limit: 5,
        fromGw: displayGameweek(),
        eliteByElement: eliteOwnershipByElement(),
        bank: entryBank()
    })
}

function chipAdvice() {
    return Squad.chipWindows(fixturePlan(), squadRows())
}

function captainCall() {
    return Squad.captainCall(_ownPicksData(), consensusCaptains(), eliteOwnershipByElement())
}

function captainMatrix() {
    var nxt = nextEvent()
    var targetGw = nxt ? nxt.id : displayGameweek()
    return Squad.captainMatrix(_bootstrapData(), _fixturesData(), _ownPicksData(), targetGw, 3)
}

function nextGameweekNumber() {
    var nxt = nextEvent()
    return nxt ? nxt.id : displayGameweek()
}

function fixtureSwings() {
    var nxt = nextEvent()
    var fromGw = nxt ? nxt.id : displayGameweek()
    return Planner.fixtureSwings(_fixturesData(), _bootstrapData(), fromGw)
}

// Rolling form summary for a player: last-N points, xGI sum, minutes.
// Returns zeros (never null) so text bindings stay safe when hidden.
function formSummary(element) {
    var series = (state.form && state.form[element]) || []
    var pts = 0
    var xgi = 0
    var minutes = 0
    var n = 0
    for (var i = 0; i < series.length; i++) {
        pts += Number(series[i].pts || 0)
        xgi += Number(series[i].xgi || 0)
        minutes += Number(series[i].minutes || 0)
        n++
    }
    return { games: n, points: pts, xgi: Math.round(xgi * 100) / 100, minutes: minutes, avg: n ? Math.round(pts / n * 10) / 10 : 0 }
}

// ---- Panel getters: Blank/double planner ----

function fixturePlan() {
    var fx = state.cache.fixtures && state.cache.fixtures.data ? state.cache.fixtures.data : null
    var bs = state.cache.bootstrapStatic && state.cache.bootstrapStatic.data ? state.cache.bootstrapStatic.data : null
    if (!fx || !bs) return []
    return Planner.blankDoubleWindows(fx, bs, displayGameweek(), 6)
}

function fixturePlanState() {
    if (!state.cache.bootstrapStatic || !state.cache.bootstrapStatic.data) return "loading"
    if (!state.cache.fixtures || !state.cache.fixtures.data) return "loading"
    return "ready"
}

// ---- Panel getters: Chip tracker (Phase 2) ----

// Canonical chip names as the FPL API spells them in history.chips.
var ALL_CHIPS = ["wildcard", "freehit", "bboost", "3xc"]

// Friendly labels for the panel.
var CHIP_LABELS = {
    wildcard: "Wildcard",
    freehit: "Free Hit",
    bboost: "Bench Boost",
    "3xc": "Triple Captain"
}

// First-half chips expire after GW19; second-half chips open from GW20.
var CHIP_HALF_SPLIT_GW = 19

function _chipHalfSplit(bootstrapData) {
    var chips = (bootstrapData && bootstrapData.chips) || []
    for (var i = 0; i < chips.length; i++) {
        var ch = chips[i]
        if (ch && ch.name === "wildcard" && ch.start_event === 1 && ch.stop_event) {
            return Number(ch.stop_event)
        }
    }
    return CHIP_HALF_SPLIT_GW
}

// Pure: derive chip rows from raw /entry/{id}/history/ data, aware of
// FPL's two-sets-of-chips rule (1st half GW1–19, 2nd half GW20–38).
// Each row: { name, chip, used, usedEvent, half, firstHalfEvent, expiresGw, statusText }.
function computeChipStatus(historyData, currentGw, bootstrapData) {
    var splitGw = _chipHalfSplit(bootstrapData)
    var gw = (currentGw !== null && currentGw !== undefined) ? Number(currentGw) : 1
    var secondHalf = gw > splitGw
    var usedFirst = {}
    var usedSecond = {}
    var chips = (historyData && historyData.chips) || []
    for (var i = 0; i < chips.length; i++) {
        var c = chips[i]
        if (!c || !c.name) continue
        if (ALL_CHIPS.indexOf(c.name) === -1) continue
        var ev = c.event !== undefined && c.event !== null ? Number(c.event) : null
        if (ev !== null && ev > splitGw) {
            if (usedSecond[c.name] === undefined) usedSecond[c.name] = ev
        } else {
            if (usedFirst[c.name] === undefined) usedFirst[c.name] = ev
        }
    }
    var rows = []
    for (var j = 0; j < ALL_CHIPS.length; j++) {
        var chip = ALL_CHIPS[j]
        var used = secondHalf ? (usedSecond[chip] !== undefined) : (usedFirst[chip] !== undefined)
        var usedEvent = secondHalf
            ? (usedSecond[chip] !== undefined ? usedSecond[chip] : null)
            : (usedFirst[chip] !== undefined ? usedFirst[chip] : null)
        var expiresGw = (!secondHalf && !used) ? splitGw : null
        var statusText
        if (used) {
            statusText = usedEvent !== null ? "USED GW" + usedEvent : "USED"
        } else if (!secondHalf && (splitGw - gw) <= 3) {
            statusText = "READY (expires GW" + splitGw + ")"
        } else {
            statusText = secondHalf ? "READY (2nd half)" : "READY (1st half)"
        }
        rows.push({
            name: CHIP_LABELS[chip],
            chip: chip,
            used: used,
            usedEvent: usedEvent,
            half: secondHalf ? 2 : 1,
            firstHalfEvent: usedFirst[chip] !== undefined ? usedFirst[chip] : null,
            expiresGw: expiresGw,
            statusText: statusText
        })
    }
    return rows
}

function chipStatus() {
    var eh = state.cache.entryHistory
    if (!eh || !eh.data) return []
    return computeChipStatus(eh.data, displayGameweek(), _bootstrapData())
}

function chipState() {
    if (!state.settings.entryId) return "need-id"
    if (!state.cache.entryHistory || !state.cache.entryHistory.data) return "loading"
    return "ready"
}

function chipSummaryText() {
    var rows = chipStatus()
    if (chipState() !== "ready") return ""
    var left = []
    for (var i = 0; i < rows.length; i++) {
        if (!rows[i].used) left.push(rows[i].name)
    }
    if (left.length === 0) return "All chips used"
    return left.length + " chips left: " + left.join(", ")
}

// ---- Panel getters: Price watch (Phase 3) ----

// FPL exposes no "about to rise/fall" flag, so approximate it from
// consecutive bootstrap snapshots (see DATA_SOURCES.md#derived-data):
//   - a realised move: now_cost changed between snapshots (units of £0.1m)
//   - momentum: today's net transfers (in − out) minus yesterday's.
//     transfers_in/out_event reset every gameweek, so momentum is only
//     valid when both snapshots sit in the same GW — otherwise null.
var PRICE_TOP_N = 5
var PRICE_MOMENTUM_THRESHOLD = 10000  // net transfers/day worth flagging

function _currentEventId(bootstrapData) {
    var events = (bootstrapData && bootstrapData.events) || []
    for (var i = 0; i < events.length; i++) {
        if (events[i].is_current) return events[i].id
    }
    return null
}

// Pure: build { risers, fallers } from current bootstrap-static plus optional
// previous snapshot (baseline for overnight delta / daily momentum).
// Works immediately on a single snapshot using FPL's `cost_change_event` and
// `transfers_in_event - transfers_out_event`, and enriches with overnight
// delta + daily momentum when a genuine (>=3h older) baseline is available.
var PRICE_NET_EVENT_THRESHOLD = 30000  // net GW transfers worth watching without a baseline

function computePriceWatch(prevData, currData, options) {
    options = options || {}
    var topN = options.topN || PRICE_TOP_N
    var threshold = options.momentumThreshold || PRICE_MOMENTUM_THRESHOLD
    if (!currData) return { risers: [], fallers: [] }

    var hasBaseline = !!prevData
    var momentumValid = hasBaseline &&
        _currentEventId(prevData) !== null &&
        _currentEventId(prevData) === _currentEventId(currData)

    var teams = {}
    var currTeams = currData.teams || []
    for (var t = 0; t < currTeams.length; t++) {
        if (currTeams[t] && currTeams[t].id !== undefined) teams[currTeams[t].id] = currTeams[t].short_name || ""
    }

    var prevById = {}
    var prevElements = (prevData && prevData.elements) || []
    for (var p = 0; p < prevElements.length; p++) {
        if (prevElements[p] && prevElements[p].id !== undefined) prevById[prevElements[p].id] = prevElements[p]
    }

    var owned = options.ownedIds || null
    var risers = []
    var fallers = []
    var currElements = currData.elements || []
    for (var i = 0; i < currElements.length; i++) {
        var el = currElements[i]
        if (!el || el.id === undefined) continue
        var prev = hasBaseline ? prevById[el.id] : null
        var costDelta = prev ? (Number(el.now_cost || 0) - Number(prev.now_cost || 0)) : 0
        var gwChange = Number(el.cost_change_event || 0)
        var netCurr = Number(el.transfers_in_event || 0) - Number(el.transfers_out_event || 0)
        var netPrev = prev ? (Number(prev.transfers_in_event || 0) - Number(prev.transfers_out_event || 0)) : null
        var momentum = (momentumValid && netPrev !== null) ? (netCurr - netPrev) : null
        // Ignore degenerate zero-delta baseline (e.g. identical snapshots)
        if (momentum === 0 && costDelta === 0 && Math.abs(netCurr) >= PRICE_NET_EVENT_THRESHOLD) {
            momentum = null
        }

        var direction = "flat"
        if (costDelta > 0 || gwChange > 0) direction = "up"
        else if (costDelta < 0 || gwChange < 0) direction = "down"
        else if (momentum !== null && momentum >= threshold) direction = "up"
        else if (momentum !== null && momentum <= -threshold) direction = "down"
        else if (netCurr >= PRICE_NET_EVENT_THRESHOLD) direction = "up"
        else if (netCurr <= -PRICE_NET_EVENT_THRESHOLD) direction = "down"

        if (direction === "flat") continue

        var row = {
            element: el.id,
            playerName: el.web_name || ("#" + el.id),
            team: teams[el.team] || "",
            owned: !!(owned && owned[el.id]),
            cost: formatCost(el.now_cost),
            costDelta: costDelta,
            gwChange: gwChange,
            netTransfers: netCurr,
            momentum: momentum,
            direction: direction,
            note: ""
        }
        row.note = priceNote(row)
        if (direction === "up") risers.push(row)
        else fallers.push(row)
    }

    risers.sort(function (a, b) {
        if (b.costDelta !== a.costDelta) return b.costDelta - a.costDelta
        if (b.gwChange !== a.gwChange) return b.gwChange - a.gwChange
        if ((b.momentum || 0) !== (a.momentum || 0)) return (b.momentum || 0) - (a.momentum || 0)
        return b.netTransfers - a.netTransfers
    })
    fallers.sort(function (a, b) {
        if (a.costDelta !== b.costDelta) return a.costDelta - b.costDelta
        if (a.gwChange !== b.gwChange) return a.gwChange - b.gwChange
        if ((a.momentum || 0) !== (b.momentum || 0)) return (a.momentum || 0) - (b.momentum || 0)
        return a.netTransfers - b.netTransfers
    })
    return { risers: risers.slice(0, topN), fallers: fallers.slice(0, topN) }
}

// One honest line per row — realised moves first, momentum/GW pressure as "watch".
function priceNote(row) {
    var parts = []
    if (row.costDelta > 0) parts.push("up " + formatCostDelta(Math.abs(row.costDelta)) + " overnight")
    else if (row.costDelta < 0) parts.push("down " + formatCostDelta(Math.abs(row.costDelta)) + " overnight")
    else if (row.gwChange > 0) parts.push("up " + formatCostDelta(Math.abs(row.gwChange)) + " this GW")
    else if (row.gwChange < 0) parts.push("down " + formatCostDelta(Math.abs(row.gwChange)) + " this GW")

    if (row.momentum !== null && Math.abs(row.momentum) >= PRICE_MOMENTUM_THRESHOLD) {
        parts.push(formatNet(row.momentum) + " net today" +
            (row.costDelta === 0 && row.gwChange === 0 ? (row.momentum > 0 ? " — rise watch" : " — fall watch") : ""))
    } else if (Math.abs(row.netTransfers || 0) >= 1000) {
        parts.push(formatNet(row.netTransfers) + " net this GW" +
            (row.costDelta === 0 && row.gwChange === 0 ? (row.netTransfers > 0 ? " — rise watch" : " — fall watch") : ""))
    }
    return parts.join(", ")
}

function formatCost(nowCost) {
    return "\u00A3" + (Number(nowCost || 0) / 10).toFixed(1) + "m"
}

function formatCostDelta(deltaUnits) {
    var m = Math.abs(Number(deltaUnits || 0) / 10).toFixed(1)
    return (deltaUnits < 0 ? "-\u00A3" : "\u00A3") + m + "m"
}

function formatNet(n) {
    var sign = n < 0 ? "-" : "+"
    return sign + (Math.abs(Number(n || 0)) / 1000).toFixed(1) + "k"
}

// Panel-facing getter: cached snapshots only, never fetches.
function priceWatch() {
    var curr = state.cache.bootstrapStatic
    var prev = state.cache.bootstrapStaticPrev
    if (!curr || !curr.data) return { risers: [], fallers: [] }
    // Only treat prev as a day-over-day baseline if it is at least 1 hour older
    // than curr; otherwise fall back to GW cost_change_event + net transfers.
    var prevData = (prev && prev.data && curr.fetchedAt && prev.fetchedAt && (curr.fetchedAt - prev.fetchedAt) >= 3600 * 1000)
        ? prev.data : null
    return computePriceWatch(prevData, curr.data, { ownedIds: ownElementIds() })
}

// "ready" (bootstrap loaded), or "loading" (no data yet).
function priceWatchState() {
    if (!state.cache.bootstrapStatic || !state.cache.bootstrapStatic.data) return "loading"
    return "ready"
}

// --- Refresh scheduling ---

// Wires the storage adapter only. Deliberately does NOT refresh: the bar
// widget restores the disk snapshot first (so a <TTL snapshot suppresses
// refetching entirely), then calls refreshAll() itself.
function init(storageAdapter) {
    if (storageAdapter) setStorage(storageAdapter)
}

function needsBootstrapRefresh() {
    if (!_isFresh(state.cache.bootstrapStatic, TTL_MS.bootstrapStatic)) return true
    var els = state.cache.bootstrapStatic && state.cache.bootstrapStatic.data && state.cache.bootstrapStatic.data.elements
    if (els && els.length > 0 && els[0].expected_goal_involvements === undefined) return true
    return false
}

function needsOwnPicksRefresh() {
    if (!state.settings.entryId) return false
    var op = state.cache.ownPicks
    var gw = displayGameweek()
    if (!op || !op.data) return true
    if (gw !== null && op.gameweek !== gw) return true
    if (op.entryId !== state.settings.entryId) return true
    return !_isFresh(op, TTL_MS.ownPicks)
}

function needsEntryHistoryRefresh() {
    if (!state.settings.entryId) return false
    var eh = state.cache.entryHistory
    if (!eh || !eh.data) return true
    if (eh.entryId !== state.settings.entryId) return true
    return !_isFresh(eh, TTL_MS.entryHistory)
}

function needsLiveRefresh() {
    if (!isInLiveWindow()) return false
    if (!state.settings.entryId) return false
    var le = state.cache.liveEvent
    var gw = displayGameweek()
    if (!le || !le.slim) return true
    if (gw !== null && le.gameweek !== gw) return true
    return !_isFresh(le, TTL_MS.liveEvent)
}

function needsEntryRefresh() {
    if (!state.settings.entryId) return false
    var en = state.cache.entry
    if (!en || !en.data) return true
    if (en.entryId !== state.settings.entryId) return true
    return !_isFresh(en, TTL_MS.entry)
}

function refreshEntryIfDue() {
    if (!needsEntryRefresh()) return
    var entryId = state.settings.entryId
    try {
        Api.fetchEntry(
            entryId,
            function (data) {
                state.cache.entry = { data: Slim.slimEntry(data), fetchedAt: _now(), entryId: entryId }
                state.lastError = null
                persist()
            },
            function (err) {
                state.lastError = String(err)
                persist()
            }
        )
    } catch (e) {
        state.lastError = String(e)
    }
}

function refreshAll() {
    refreshBootstrapIfDue()
    refreshEntryIfDue()
    refreshOwnPicksIfDue()
    refreshLiveIfDue()
    refreshEntryHistoryIfDue()
    refreshEntryTransfersIfDue()
    refreshFixturesIfDue()
    refreshTopManagerAnalysis()
}

var _bootstrapInFlight = false
var BASELINE_MIN_AGE_MS = 3 * 3600 * 1000

function refreshBootstrapIfDue() {
    if (_bootstrapInFlight) return
    if (!needsBootstrapRefresh()) return
    _bootstrapInFlight = true
    try {
        Api.fetchBootstrapStatic(
            function (data) {
                _bootstrapInFlight = false
                // Rotate only when the previous snapshot is genuinely older (>=3h),
                // so concurrent or rapid refreshes never clobber the baseline.
                if (state.cache.bootstrapStatic && state.cache.bootstrapStatic.data &&
                    state.cache.bootstrapStatic.fetchedAt &&
                    (_now() - state.cache.bootstrapStatic.fetchedAt) >= BASELINE_MIN_AGE_MS) {
                    state.cache.bootstrapStaticPrev = state.cache.bootstrapStatic
                }
                state.cache.bootstrapStatic = { data: Slim.slimBootstrap(data), fetchedAt: _now() }
                state.lastError = null
                persist()
                // Picks/live GW may have rolled over once we know the new
                // current GW — chain the dependent refreshes.
                refreshOwnPicksIfDue()
                refreshLiveIfDue()
                refreshFixturesIfDue()
                refreshTopManagerAnalysis()
            },
            function (err) {
                _bootstrapInFlight = false
                state.lastError = String(err)
                // Offline degrade: keep old cache (or stay empty on first
                // run) so the widget shows stale data, never blank.
                persist()
            }
        )
    } catch (e) {
        _bootstrapInFlight = false
        state.lastError = String(e)
    }
}

function refreshOwnPicksIfDue() {
    if (!needsOwnPicksRefresh()) return
    var gw = displayGameweek()
    // Without bootstrap we don't know the GW yet; bootstrap's callback
    // re-triggers this once it lands. GW null + live data absent means
    // nothing sensible to fetch.
    if (gw === null) return
    var entryId = state.settings.entryId
    try {
        Api.fetchPicks(
            entryId,
            gw,
            function (data) {
                state.cache.ownPicks = { data: data, fetchedAt: _now(), gameweek: gw, entryId: entryId }
                state.lastError = null
                persist()
                refreshLiveIfDue()
            },
            function (err) {
                state.lastError = String(err)
                persist()
            }
        )
    } catch (e) {
        state.lastError = String(e)
    }
}

function refreshLiveIfDue() {
    if (!needsLiveRefresh()) return
    var gw = displayGameweek()
    if (gw === null) return
    try {
        Api.fetchLiveEvent(
            gw,
            function (data) {
                var slim = Slim.slimLive(data, gw)
                state.cache.liveEvent = { slim: slim, data: null, fetchedAt: _now(), gameweek: gw }
                state.lastError = null
                recordFormFromLive(slim, gw)
                persist()
            },
            function (err) {
                state.lastError = String(err)
                persist()
            }
        )
    } catch (e) {
        state.lastError = String(e)
    }
}

function refreshEntryHistoryIfDue() {
    if (!needsEntryHistoryRefresh()) return
    var entryId = state.settings.entryId
    try {
        Api.fetchEntryHistory(
            entryId,
            function (data) {
                state.cache.entryHistory = { data: data, fetchedAt: _now(), entryId: entryId }
                state.lastError = null
                persist()
            },
            function (err) {
                state.lastError = String(err)
                // Offline degrade: keep old chip list (or empty on first
                // run) so the panel shows stale rows, never blanks.
                persist()
            }
        )
    } catch (e) {
        state.lastError = String(e)
    }
}

// ---- Top Manager Insights (docs/ROADMAP.md Phase 4) ----

// Which gameweek to analyse: the current one once its deadline has passed
// (picks are locked = final), else the most recently finished one —
// analysing a still-open gameweek would read teams managers can change.
function gwForAnalysis() {
    var cur = currentEvent()
    if (cur && !cur.finished && cur.deadline_time) {
        var dl = Date.parse(cur.deadline_time)
        if (!isNaN(dl) && _now() >= dl) return cur.id
    }
    var best = null
    var events = _events()
    for (var i = 0; i < events.length; i++) {
        if (events[i].finished && (best === null || events[i].id > best)) best = events[i].id
    }
    if (best !== null) return best
    return displayGameweek()
}

function needsFixturesRefresh() {
    return !_isFresh(state.cache.fixtures, TTL_MS.fixtures)
}

function refreshFixturesIfDue(onDone) {
    if (!needsFixturesRefresh()) {
        if (onDone) onDone(true)
        return
    }
    try {
        Api.fetchFixtures(
            function (data) {
                state.cache.fixtures = { data: Slim.slimFixtures(data), fetchedAt: _now() }
                state.lastError = null
                persist()
                if (onDone) onDone(true)
            },
            function (err) {
                state.lastError = String(err)
                persist()
                if (onDone) onDone(false)
            }
        )
    } catch (e) {
        state.lastError = String(e)
        if (onDone) onDone(false)
    }
}

function needsTopManagerRefresh() {
    var a = state.cache.topManagerAnalysis
    var gw = gwForAnalysis()
    if (!a || !a.data) return true
    if (gw !== null && a.gameweek !== gw) return true
    if (a.leagueId !== state.settings.leagueId) return true
    // Compare the CONFIGURED sample size, not ids found: small leagues
    // legitimately return fewer teams than requested without going stale.
    if (a.sampleSetting !== state.settings.topManagerSampleSize) return true
    return !_isFresh(a, TTL_MS.topManagerAnalysis)
}

var _analysisRunning = false

function refreshTopManagerAnalysis() {
    if (_analysisRunning) return
    if (!needsTopManagerRefresh()) return
    var gw = gwForAnalysis()
    if (gw === null) return  // no bootstrap yet; its callback re-triggers us
    _analysisRunning = true
    var leagueId = state.settings.leagueId
    var sampleSize = state.settings.topManagerSampleSize
    // Fixtures first (for next-fixture strings); analysis proceeds with or
    // without them — a missing fixture is rendered as absent, never fatal.
    refreshFixturesIfDue(function () {
        try {
            Api.fetchLeagueStandings(
                leagueId,
                sampleSize,
                function (entryIds) {
                    if (!entryIds || entryIds.length === 0) {
                        state.lastError = "empty standings for league " + leagueId
                        _analysisRunning = false
                        persist()
                        return
                    }
                    Api.fetchPicksForManagers(entryIds, gw, null, function (picks, gwStats) {
                        var finishPrev = function (prevPicks, prevStats) {
                            var bs = state.cache.bootstrapStatic
                            var insights = Analysis.computeInsights(picks, bs ? bs.data : null, {
                                topListSize: 5,
                                fixtures: state.cache.fixtures ? state.cache.fixtures.data : null,
                                gameweek: gw,
                                prevPicksByManager: prevPicks
                            })
                            state.cache.topManagerAnalysis = {
                                data: insights,
                                fetchedAt: _now(),
                                gameweek: gw,
                                leagueId: leagueId,
                                sampleSize: gwStats.succeeded,
                                requestedSampleSize: gwStats.requested,
                                sampleSetting: sampleSize,
                                prevSampleSize: prevStats ? prevStats.succeeded : 0
                            }
                            state.lastError = null
                            _analysisRunning = false
                            persist()
                        };
                        // gw-1 trend is best-effort: without it the core
                        // lists still compute; trend just stays empty.
                        if (gw > 1) {
                            Api.fetchPicksForManagers(entryIds, gw - 1, null, function (prevPicks, prevStats) {
                                finishPrev(prevPicks, prevStats)
                            })
                        } else {
                            finishPrev({}, { requested: 0, succeeded: 0, failed: 0 })
                        }
                    })
                },
                function (err) {
                    state.lastError = String(err)
                    _analysisRunning = false
                    persist()
                }
            )
        } catch (e) {
            state.lastError = String(e)
            _analysisRunning = false
        }
    })
}

function topManagerState() {
    if (!state.cache.topManagerAnalysis || !state.cache.topManagerAnalysis.data) return "loading"
    return "ready"
}

function analysisGameweek() {
    return state.cache.topManagerAnalysis ? state.cache.topManagerAnalysis.gameweek : "-"
}

function analysisSampleSize() {
    return state.cache.topManagerAnalysis ? state.cache.topManagerAnalysis.sampleSize : 0
}

// Honest partial-fetch flag per the Phase 4 guardrails, else "".
function analysisNote() {
    var a = state.cache.topManagerAnalysis
    if (!a || !a.data) return ""
    if (a.sampleSize < a.requestedSampleSize) {
        return "partial: " + a.sampleSize + " of " + a.requestedSampleSize + " teams loaded"
    }
    return ""
}

function consensusCaptains() {
    return state.cache.topManagerAnalysis ? state.cache.topManagerAnalysis.data.consensusCaptains : []
}

function eliteDifferentialsIn() {
    return state.cache.topManagerAnalysis ? state.cache.topManagerAnalysis.data.differentialsIn : []
}

// "Elites fading" scoped to players the user owns (needs own squad).
function hasOwnSquad() {
    return !!(state.cache.ownPicks && state.cache.ownPicks.data && state.cache.ownPicks.data.picks)
}

function ownElementIds() {
    if (!hasOwnSquad()) return null
    var ids = {}
    var picks = state.cache.ownPicks.data.picks || []
    for (var i = 0; i < picks.length; i++) {
        if (picks[i].element !== undefined) ids[picks[i].element] = true
    }
    return ids
}

function eliteDifferentialsOut() {
    var a = state.cache.topManagerAnalysis
    if (!a || !a.data) return []
    var owned = ownElementIds()
    if (!owned) return []
    var rows = (a.data.differentials || []).filter(function (r) {
        return owned[r.element] && r.differential < 0
    })
    rows.sort(function (x, y) { return x.differential - y.differential })
    return rows.slice(0, 5)
}

function trendRowsIn() {
    var a = state.cache.topManagerAnalysis
    return a && a.data && a.data.trend ? a.data.trend.in : []
}

function trendRowsOut() {
    var a = state.cache.topManagerAnalysis
    return a && a.data && a.data.trend ? a.data.trend.out : []
}
