.pragma library

// Normalisation + persistence helpers.
//
// Every FPL payload the plugin consumes is reduced to a SLIM shape at
// ingest: same array/object structure the getters already read, minus the
// fields nothing uses. Two reasons:
//
//  1. The shell restarts often; without a disk snapshot the panel would
//     re-run the whole pipeline (including ~N sequential per-manager
//     requests) on every login, and price watch would never get a
//     baseline.
//  2. bootstrap-static is ~6 MB as served. Slimmed it is a fraction of
//     that, so the snapshot file stays small enough to write on every
//     successful fetch.
//
// Nothing here fetches or mutates QML state: pure data in, pure data out.

// ---------------------------------------------------------------- ingest

function slimBootstrap(data) {
    if (!data) return null
    var events = []
    var rawEvents = data.events || []
    for (var i = 0; i < rawEvents.length; i++) {
        var e = rawEvents[i]
        events.push({
            id: e.id,
            name: e.name,
            is_current: !!e.is_current,
            is_next: !!e.is_next,
            finished: !!e.finished,
            deadline_time: e.deadline_time || null
        })
    }
    // Per-team, per-gameweek FDR components. Stored so fixture difficulty
    // stays computable for every GW without re-fetching bootstrap.
    // IDEMPOTENT: accepts the raw API shape (strength_attack_home) or an
    // already-slimmed team (strength.attack_home), because the snapshot
    // path re-slims cached data.
    var teams = []
    var rawTeams = data.teams || []
    for (var t = 0; t < rawTeams.length; t++) {
        var tm = rawTeams[t]
        var s = tm.strength || {}
        teams.push({
            id: tm.id,
            name: tm.name,
            short_name: tm.short_name,
            strength: {
                attack_home: _pick(tm.strength_attack_home, s.attack_home),
                attack_away: _pick(tm.strength_attack_away, s.attack_away),
                defence_home: _pick(tm.strength_defence_home, s.defence_home),
                defence_away: _pick(tm.strength_defence_away, s.defence_away)
            }
        })
    }
    var elements = []
    var raw = data.elements || []
    for (var p = 0; p < raw.length; p++) {
        var el = raw[p]
        elements.push({
            id: el.id,
            web_name: el.web_name,
            team: el.team,
            element_type: el.element_type,
            position: el.position,
            now_cost: el.now_cost,
            cost_change_event: Number(el.cost_change_event || 0),
            transfers_in_event: el.transfers_in_event,
            transfers_out_event: el.transfers_out_event,
            total_points: el.total_points,
            event_points: el.event_points,
            selected_by_percent: el.selected_by_percent,
            ict_rank: el.ict_rank,
            form: el.form,
            ep_next: _num(el.ep_next),
            minutes: Number(el.minutes || 0),
            starts: Number(el.starts || 0),
            goals_scored: Number(el.goals_scored || 0),
            assists: Number(el.assists || 0),
            yellow_cards: Number(el.yellow_cards || 0),
            expected_goals: _num(el.expected_goals),
            expected_assists: _num(el.expected_assists),
            expected_goal_involvements: _num(el.expected_goal_involvements),
            expected_goals_conceded: _num(el.expected_goals_conceded),
            expected_goal_involvements_per_90: _num(el.expected_goal_involvements_per_90),
            expected_goals_conceded_per_90: _num(el.expected_goals_conceded_per_90),
            defensive_contribution: _num(el.defensive_contribution),
            defensive_contribution_per_90: _num(el.defensive_contribution_per_90),
            penalties_order: el.penalties_order !== undefined ? el.penalties_order : null,
            corners_and_indirect_freekicks_order: el.corners_and_indirect_freekicks_order !== undefined ? el.corners_and_indirect_freekicks_order : null,
            direct_freekicks_order: el.direct_freekicks_order !== undefined ? el.direct_freekicks_order : null,
            status: el.status,
            news: el.news || "",
            chance_of_playing_this_round: el.chance_of_playing_this_round === undefined ? null : el.chance_of_playing_this_round
        })
    }
    var chips = []
    var rawChips = data.chips || []
    for (var c = 0; c < rawChips.length; c++) {
        var ch = rawChips[c]
        if (!ch || !ch.name) continue
        chips.push({
            id: ch.id,
            name: ch.name,
            start_event: ch.start_event,
            stop_event: ch.stop_event
        })
    }
    return { events: events, teams: teams, elements: elements, chips: chips }
}

function slimFixtures(data) {
    if (!data) return null
    var list = data.fixtures ? data.fixtures : data
    var out = []
    for (var i = 0; i < list.length; i++) {
        var f = list[i]
        out.push({
            id: f.id,
            event: f.event,
            team_h: f.team_h,
            team_a: f.team_a,
            team_h_difficulty: f.team_h_difficulty !== undefined ? f.team_h_difficulty : null,
            team_a_difficulty: f.team_a_difficulty !== undefined ? f.team_a_difficulty : null,
            started: !!f.started,
            finished: !!f.finished,
            finished_provisional: !!f.finished_provisional,
            kickoff: f.kickoff || null,
            kickoff_time: f.kickoff_time || null
        })
    }
    return out
}

// Live payload → flat per-player rows for players who actually appeared.
// Keeps the API's string-typed numerics normalised to numbers.
function slimLive(data, gameweek) {
    var rows = []
    if (!data || !data.elements) return { gameweek: gameweek, rows: rows }
    for (var i = 0; i < data.elements.length; i++) {
        var el = data.elements[i]
        if (!el || !el.stats) continue
        var st = el.stats
        var minutes = Number(st.minutes || 0)
        var pts = Number(st.total_points || 0)
        if (minutes <= 0 && pts <= 0) continue  // didn't feature
        var fids = []
        if (el.explain && el.explain.length) {
            for (var e = 0; e < el.explain.length; e++) {
                if (el.explain[e] && el.explain[e].fixture !== undefined) fids.push(el.explain[e].fixture)
            }
        }
        var defcon = Number(st.defensive_contribution || 0)
        rows.push({
            id: el.id,
            pts: pts,
            minutes: minutes,
            bps: Number(st.bps || 0),
            xgi: _num(st.expected_goal_involvements !== undefined ? st.expected_goal_involvements : st.expected_goals),
            xg: _num(st.expected_goals),
            xa: _num(st.expected_assists),
            ict: _num(st.ict_index),
            goals: Number(st.goals_scored || 0),
            assists: Number(st.assists || 0),
            cs: Number(st.clean_sheets || 0),
            bonus: Number(st.bonus || 0),
            defcon: defcon,
            fixtures: fids,
            dreamteam: !!st.in_dreamteam
        })
    }
    return { gameweek: gameweek, rows: rows }
}

function slimEntry(data) {
    if (!data) return null
    var rawClassic = (data.leagues && data.leagues.classic) || data.classicLeagues || []
    var leagues = []
    for (var i = 0; i < rawClassic.length; i++) {
        var lg = rawClassic[i]
        if (!lg || lg.id === undefined) continue
        leagues.push({
            id: lg.id,
            name: lg.name || ("League " + lg.id),
            entry_rank: lg.entry_rank !== undefined ? lg.entry_rank : null,
            entry_last_rank: lg.entry_last_rank !== undefined ? lg.entry_last_rank : null,
            league_type: lg.league_type || ""
        })
    }
    return {
        id: data.id,
        name: data.name || "",
        last_deadline_bank: data.last_deadline_bank !== undefined ? Number(data.last_deadline_bank) : null,
        last_deadline_value: data.last_deadline_value !== undefined ? Number(data.last_deadline_value) : null,
        summary_overall_points: data.summary_overall_points !== undefined ? Number(data.summary_overall_points) : null,
        summary_overall_rank: data.summary_overall_rank !== undefined ? Number(data.summary_overall_rank) : null,
        classicLeagues: leagues
    }
}

function _pick(a, b) {
    if (a !== undefined && a !== null) return a
    return (b === undefined || b === null) ? 3 : b
}

function _num(v) {
    if (v === null || v === undefined || v === "") return 0
    var n = parseFloat(v)
    return isNaN(n) ? 0 : n
}

// ---------------------------------------------------------------- snapshot

// Reduce the whole cache to a JSON-serialisable snapshot. Small caches
// (picks, history, transfers, computed analysis) pass through untouched.
function snapshot(state) {
    var cache = (state && state.cache) || {}
    return {
        v: 1,
        savedAt: Date.now(),
        settings: (state && state.settings) || null,
        bootstrap: slimBootstrap(cache.bootstrapStatic ? cache.bootstrapStatic.data : null),
        bootstrapFetchedAt: cache.bootstrapStatic ? cache.bootstrapStatic.fetchedAt : 0,
        bootstrapPrev: slimBootstrap(cache.bootstrapStaticPrev ? cache.bootstrapStaticPrev.data : null),
        bootstrapPrevFetchedAt: cache.bootstrapStaticPrev ? cache.bootstrapStaticPrev.fetchedAt : 0,
        fixtures: slimFixtures(cache.fixtures ? cache.fixtures.data : null),
        fixturesFetchedAt: cache.fixtures ? cache.fixtures.fetchedAt : 0,
        live: cache.liveEvent ? cache.liveEvent.slim : null,
        liveFetchedAt: cache.liveEvent ? cache.liveEvent.fetchedAt : 0,
        ownPicks: cache.ownPicks ? cache.ownPicks.data : null,
        ownPicksFetchedAt: cache.ownPicks ? cache.ownPicks.fetchedAt : 0,
        ownPicksGameweek: cache.ownPicks ? cache.ownPicks.gameweek : null,
        entry: slimEntry(cache.entry ? cache.entry.data : null),
        entryFetchedAt: cache.entry ? cache.entry.fetchedAt : 0,
        entryHistory: cache.entryHistory ? cache.entryHistory.data : null,
        entryHistoryFetchedAt: cache.entryHistory ? cache.entryHistory.fetchedAt : 0,
        entryTransfers: cache.entryTransfers ? cache.entryTransfers.data : null,
        entryTransfersFetchedAt: cache.entryTransfers ? cache.entryTransfers.fetchedAt : 0,
        analysis: cache.topManagerAnalysis ? cache.topManagerAnalysis : null,
        form: (state && state.form) ? state.form : {}
    }
}

// Rebuild the runtime cache shape from a snapshot. Returns a plain object
// of the same shape the Model getters expect, or null when unusable.
function restore(snap) {
    if (!snap || snap.v !== 1) return null
    var cache = {
        bootstrapStatic: null,
        bootstrapStaticPrev: null,
        fixtures: null,
        liveEvent: null,
        ownPicks: null,
        entry: null,
        entryHistory: null,
        entryTransfers: null,
        topManagerAnalysis: snap.analysis || null
    }
    if (snap.bootstrap) cache.bootstrapStatic = { data: snap.bootstrap, fetchedAt: snap.bootstrapFetchedAt || 0 }
    if (snap.bootstrapPrev) cache.bootstrapStaticPrev = { data: snap.bootstrapPrev, fetchedAt: snap.bootstrapPrevFetchedAt || 0 }
    if (snap.fixtures) cache.fixtures = { data: snap.fixtures, fetchedAt: snap.fixturesFetchedAt || 0 }
    if (snap.live) cache.liveEvent = { slim: snap.live, data: null, fetchedAt: snap.liveFetchedAt || 0, gameweek: snap.live.gameweek }
    if (snap.ownPicks) cache.ownPicks = { data: snap.ownPicks, fetchedAt: snap.ownPicksFetchedAt || 0, gameweek: snap.ownPicksGameweek, entryId: null }
    if (snap.entry) cache.entry = { data: snap.entry, fetchedAt: snap.entryFetchedAt || 0, entryId: null }
    if (snap.entryHistory) cache.entryHistory = { data: snap.entryHistory, fetchedAt: snap.entryHistoryFetchedAt || 0, entryId: null }
    if (snap.entryTransfers) cache.entryTransfers = { data: snap.entryTransfers, fetchedAt: snap.entryTransfersFetchedAt || 0, entryId: null }
    return { settings: snap.settings || null, cache: cache, form: snap.form || {} }
}
