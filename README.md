# FPL Radar

Live Fantasy Premier League insight in your Omarchy bar: a pill with your
gameweek points and the transfer-deadline countdown, and a panel with
settings, squad news, chip tracking, price watch, and top-manager-based
transfer/captain suggestions. Pure QML + JavaScript — no backend runtime,
no extra dependencies. Data comes from the public FPL API and is cached
locally; only the FPL API is ever contacted.

## Install

```bash
omarchy plugin add https://github.com/akoshodi/fpl-radar.git --enable --yes
omarchy-shell shell rescanPlugins
```

Update later with:

```bash
omarchy plugin update akoshodi.fplradar --yes
omarchy-shell shell rescanPlugins
```

## Bar pill

- **Live gameweek points** — ticks up as your players score (`GW7 Live: 62 pts` while a gameweek is live, `GW7: 62 pts` otherwise).
- **Deadline guard** — countdown to the next transfer deadline (`GW8: 1d 4h 12m`), amber under 3 hours, red under 30 minutes.
- Shows `Set FPL ID in panel` until a Team ID is configured, and appends `(stale)` instead of going blank when offline or the API fails.

Left-click opens the panel, middle-click refreshes. The pill only fetches
when a cache TTL is stale — the live score at most once a minute, and only
while a gameweek is actually live.

## Panel

Tabbed control center — **Team** (gameweek hero card, lineup safety check,
season strip, squad news), **Squad** (your 15 with points, value, elite
consensus and a colour-coded fixture run), **Prices** (risers/fallers with
meters), **Insights** (captain consensus, differentials, trend), **Plan**
(transfer ideas vs the market, chips, blank/double windows), plus a **gear
page** for settings. Section headers carry right-aligned meta. Footer has
Refresh and an Open FPL button (your team page, click-only).

- **Squad tab** — the decision screen. Per player: live/last points, captain
  and vice multipliers, set-piece badges (`PEN`, `COR`, `FK`), yellow-card
  suspension watch (`4 YC` / `9 YC`), cost, points per £m, `xGI/90`, notable
  `DefCon/90` (CBIT/CBIRT), rotation-risk and xG regression flags (`running hot`
  / `due returns`), sampled-elite ownership next to global ownership, and the
  next four gameweeks as position-aware FDR chips (including Double Gameweeks).
  Includes both a **Captain call** card (vs. elite consensus) and a pre-deadline
  **Next GW Captaincy Matrix** ranking your top 3 fit picks.
- **Transfer ideas** — shows your bank and estimated saved Free Transfers (up
  to 5). Sells flagged for injuries/suspensions, poor value *relative to your
  squad*, rotation risk, elite-fading, falling price, or overperforming into a
  tough run; buys target those positions within your budget (`sell + bank`, max
  3 per team, filtering out unavailable/cameo players), ranked by value, recent
  form, position-aware FDR, `xGI/90`, `DefCon/90`, penalty duty, and xG
  regression. Advisory, not automatic.
- **Fixture Swing Radar** — easiest 4-GW runs plus teams turning easier or
  tougher in 3 gameweeks so you can buy ahead of fixture swings.
- **Mini-Leagues** — your private classic mini-leagues with rank movement on
  the Team tab, plus one-click league selection in Settings to benchmark
  against your own group instead of Overall (`314`).
- **Lineup check** — injured/doubtful/suspended starters, sub-75% chances,
  blanked teams (with the fit bench player who covers each, or "no bench
  cover"), plus a yellow-card suspension watch for players one booking from a
  ban.
- **Squad news** — injury/doubt/suspension flags for your 15, with
  captain/vice/bench markers and chance-of-playing % where FPL reports it.
- **Chips** — which of Wildcard, Free Hit, Bench Boost, Triple Captain are
  still available and which gameweek each used one went in.
- **Price Watch** — day-over-day price/transfer-delta risers and fallers.
- **Blank/double planner** — the next six gameweeks with teams playing zero or
  twice, plus a chip-window suggestion for the doubles you own players in.
- **Transfer digest** — your current-gameweek moves judged against the sampled
  elite ownership (ahead of / against consensus), thresholds stated raw.
- **Top Manager Insights & Effective Ownership** — what the sampled top
  managers are doing this gameweek: consensus captains, elite differentials
  (transfer-in candidates), elites fading (transfer-out candidates among your
  players), plus true **Effective Ownership (EO)** rank threats (high-EO
  players hurting your rank), rank climbers, and a live **Elite Safety Score**
  in the Team hero card.
- **Live Matchday Engine** — provisional bonus points (3-2-1 from live BPS),
  formation-legal live auto-sub & C→VC failover projections, net-of-hits live
  totals, and live DefCon progress (`9/10`, `10/10 ✓`).

Click a section's Save & refresh after changing settings. `Esc` closes,
`Tab` moves to the neighboring bar panel. Tabs are keybindable in Hyprland:

```
omarchy-shell akoshodi.fplradar tab <team|squad|prices|insights|plan|settings>
```

## Settings

Settings live in the widget's entry in `~/.config/omarchy/shell.json` and
can also be edited in the panel (panel edits win). The top-level keys can
be set with `omarchy bar set akoshodi.fplradar <key> <value>`:

| Key | Default | What it does |
|---|---|---|
| `entryId` | — | Your FPL Team ID, from `fantasy.premierleague.com/entry/<ID>/...` |
| `leagueId` | `314` | League for top-manager analysis (`314` = global Overall; point at a mini-league to benchmark your own group) |
| `topManagerSampleSize` | `50` | How many top managers to sample (capped at 200 to avoid hammering the FPL API) |

Numbers need `--json`, or they land in `shell.json` as strings:

```bash
omarchy bar set akoshodi.fplradar entryId 123456 --json
omarchy bar set akoshodi.fplradar leagueId 314 --json
omarchy bar set akoshodi.fplradar topManagerSampleSize 50 --json
```

## Data

All data comes from the public, unauthenticated FPL API
(`https://fantasy.premierleague.com/api/`), cached locally with a
`fetchedAt` timestamp per endpoint:

| Endpoint | Used for | Refreshes at most |
|---|---|---|
| `/bootstrap-static/` | Players, deadlines, ownership, prices, team strength (FDR) | Every 6 hours |
| `/entry/{id}/event/{gw}/picks/` | Your squad + confirmed points | Every hour |
| `/event/{gw}/live/` | Live points **plus** per-player xG/xA/xGI, ICT and BPS | Every 60s, only while a gameweek is live |
| `/entry/{id}/history/` | Chips, per-gameweek points and rank | Every hour |
| `/entry/{id}/transfers/` | This week's transfers, judged against the elite sample | Every hour |
| `/fixtures/` | Fixture runs, FDR, blank/double detection | Every 6 hours |
| `/leagues-classic/{id}/standings/` + per-manager `picks` | Top-manager consensus | Daily |

Because the live endpoint carries each player's xG/xA/xGI, ICT and BPS, one
poll per gameweek builds a per-player form series that keeps growing in the
local snapshot — no extra requests.

Everything is persisted to `$XDG_STATE_HOME/omarchy/fpl-radar.json` as a slim
snapshot (the ~6MB `bootstrap-static` payload is reduced to the fields actually
read). On restart the plugin restores it and only fetches what is past its
TTL, so a relogin normally triggers **zero** requests.

Top-manager picks are fetched strictly sequentially — one request settles
before the next starts — cached for the day, and never fanned out
concurrently. Anything that fails keeps the last cached value with a visible
stale marker rather than retrying in a loop.

## Status

All four roadmap phases are done (see [`docs/ROADMAP.md`](./docs/ROADMAP.md)),
plus a decision layer built on the metrics FPL's own API exposes: a Squad tab
with per-player value, fixture-run difficulty and elite-ownership context, a
transfer shortlist, bench/VC safety, blank/double planning with chip timing,
and a season points/rank strip. History needed no extra storage — the
`history` endpoint returns the full season, and the per-player form series is
accumulated in the local snapshot.

Notes for contributors and AI coding agents live in
[`AGENTS.md`](./AGENTS.md).

## License

MIT — see `LICENSE`.
