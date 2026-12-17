import QtQuick
import Quickshell
import qs.Commons
import qs.Ui
import "Model.js" as Model

// FPL Radar panel: tabbed views (Team / Squad / Prices / Insights / Plan)
// plus a Settings page behind the gear button. Renders only what Model.js
// it — no aggregation logic, no network calls here.
//
// Reactivity note: QML evaluates a binding ONCE unless it references a
// changing property. Every Model.*() call below takes root.tick so all
// sections re-evaluate each second while open (the argument is ignored by
// the getters). Repeater delegates use explicit contentScroll.width —
// `parent.width` inside a delegate is unreliable.
//
// Visual idiom follows first-party panels and the fpl-tracker control
// center: hero card, small-caps headers with right-aligned meta, dim
// label / bright value stat rows, thin meters, footer action buttons.
Panel {
    id: root
    moduleName: "akoshodi.fplradar"
    ipcTarget: "akoshodi.fplradar"
    manageIpc: false

    property var anchorItem: null
    property var hostWidget: null
    readonly property var barIdentity: hostWidget || root

    // Visible view: team | prices | insights | plan | settings.
    property string view: "team"

    // Theme, guarded so the panel renders before the bar is injected.
    readonly property color contentForeground: bar ? bar.foreground : Color.foreground
    readonly property color dimForeground: bar ? Qt.darker(bar.foreground, 1.55) : Qt.darker(Color.foreground, 1.55)
    readonly property color urgentColor: bar ? bar.urgent : Color.urgent
    readonly property string contentFontFamily: bar ? bar.fontFamily : Style.font.family

    // Countdown tick runs every second ONLY for the deadline timer and live/stale
    // banner. Heavy data getters bind to `dataVersion`, which only changes when
    // Model.dataVersion() bumps (on fetch, snapshot restore, or settings edit).
    property int tick: 0
    property int dataVersion: Model.dataVersion()
    readonly property var currentLineupCheck: Model.lineupCheck(root.dataVersion)
    readonly property var currentSquadNews: Model.squadNews(root.dataVersion)
    readonly property var currentSquadRows: Model.squadRows(root.dataVersion)
    readonly property var currentCaptainCall: Model.captainCall(root.dataVersion)
    readonly property var currentPriceWatch: Model.priceWatch(root.dataVersion)
    readonly property var currentTransferDigest: Model.transferDigest(root.dataVersion)
    readonly property var currentChipStatus: Model.chipStatus(root.dataVersion)
    readonly property var currentTransferIdeas: Model.transferIdeas(root.dataVersion)
    readonly property var currentFixturePlan: Model.fixturePlan(root.dataVersion)
    readonly property var currentChipAdvice: Model.chipAdvice(root.dataVersion)
    readonly property var currentLiveBreakdown: Model.liveBreakdown(root.dataVersion)
    readonly property string currentLiveHeroSubline: Model.liveHeroSubline(root.dataVersion)
    readonly property var currentEoImpact: Model.eoImpact(root.dataVersion)
    readonly property var currentMiniLeagues: Model.miniLeagues(root.dataVersion)
    readonly property var currentCaptainMatrix: Model.captainMatrix(root.dataVersion)
    readonly property var currentFixtureSwings: Model.fixtureSwings(root.dataVersion)
    readonly property string currentBudgetSummary: Model.budgetSummaryText(root.dataVersion)
    Timer {
        interval: 1000
        running: opened
        repeat: true
        onTriggered: {
            root.tick++
            var v = Model.dataVersion()
            if (root.dataVersion !== v) root.dataVersion = v
        }
    }
    Timer {
        interval: 60000
        running: opened
        repeat: true
        onTriggered: Model.refreshAll()
    }

    // FDR 1-5 buckets → colour. Green→red is the universal fixture-difficulty
    // convention (and the one place this panel leaves the theme palette), so
    // a glance reads the same way it does on the FPL site.
    function fdrColor(bucket) {
        if (bucket <= 2) return "#3fb950"
        if (bucket === 3) return root.dimForeground
        if (bucket === 4) return "#f0883e"
        return "#e74c3c"
    }

    function fdrWord(bucket) {
        if (bucket <= 2) return "easy"
        if (bucket === 3) return "mid"
        if (bucket === 4) return "hard"
        return "very hard"
    }

    // Push shell.json-backed widget settings into Model on open / change,
    // and seed the editor fields from them.
    property string entryField: ""
    property string leagueField: ""
    property string sampleField: ""
    property string settingsFeedback: ""

    function syncSettingsFromHost() {
        var entryId = setting("entryId", "")
        var leagueId = setting("leagueId", 314)
        var sampleSize = setting("topManagerSampleSize", 50)
        Model.setEntryId(entryId === "" || entryId === null ? null : entryId)
        Model.setLeagueId(leagueId)
        Model.setTopManagerSampleSize(sampleSize)
        entryField = entryId !== null && entryId !== undefined ? String(entryId) : ""
        leagueField = String(leagueId)
        sampleField = String(Model.state ? Model.state.settings.topManagerSampleSize : sampleSize)
        settingsFeedback = ""
    }

    function saveSettings() {
        if (!bar || !bar.shell || typeof bar.shell.updateEntryInline !== "function") {
            settingsFeedback = "Settings save needs the shell host — values kept for this session only."
            Model.setEntryId(entryField === "" ? null : entryField)
            return
        }
        var entry = { id: moduleName }
        for (var key in settings) if (key !== "id") entry[key] = settings[key]
        entry.entryId = entryField === "" ? null : Number(entryField)
        entry.leagueId = Number(leagueField) || 314
        entry.topManagerSampleSize = Model._clampSampleSize(Number(sampleField) || 50)
        settings = entry
        // Keep the host bar-widget's copy in step (clock pattern) so the
        // bar and panel never disagree about the configured IDs.
        if (root.hostWidget && "settings" in root.hostWidget) root.hostWidget.settings = entry
        bar.shell.updateEntryInline(moduleName, entry)
        syncSettingsFromHost()
        settingsFeedback = "Saved — refreshing…"
        Model.refreshAll()
    }

    function refresh() {
        tick++
        dataVersion = Model.dataVersion()
        Model.refreshAll()
    }

    function open() {
        syncSettingsFromHost()
        refresh()
        controller.show()
    }

    Component.onCompleted: {
        syncSettingsFromHost()
        Model.refreshAll()
    }
    onSettingsChanged: syncSettingsFromHost()

    KeyboardPanel {
        id: panel
        anchorItem: root.anchorItem
        owner: root.barIdentity
        bar: root.bar
        open: root.opened
        centerOnBar: true
        focusTarget: keyCatcher
        contentWidth: panel.fittedContentWidth(Style.space(420))
        contentHeight: panel.fittedContentHeight(contentColumn.implicitHeight)

        PanelKeyCatcher {
            id: keyCatcher
            anchors.fill: parent
            onCloseRequested: root.close()
            onTabRequested: function(direction) { root.switchPanel(direction) }

            Flickable {
                id: contentScroll
                anchors.fill: parent
                anchors.margins: Style.space(14)
                contentWidth: width
                contentHeight: contentColumn.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                interactive: contentHeight > height

                Column {
                    id: contentColumn
                    width: contentScroll.width
                    spacing: Style.space(14)

        // --- Tab bar: always visible, doubles as the way back from Settings ---
        Row {
            spacing: Style.space(8)
            Button {
                text: "Team"
                selected: root.view === "team"
                onClicked: root.view = "team"
            }
            Button {
                text: "Squad"
                selected: root.view === "squad"
                onClicked: root.view = "squad"
            }
            Button {
                text: "Prices"
                selected: root.view === "prices"
                onClicked: root.view = "prices"
            }
            Button {
                text: "Insights"
                selected: root.view === "insights"
                onClicked: root.view = "insights"
            }
            Button {
                text: "Plan"
                selected: root.view === "plan"
                onClicked: root.view = "plan"
            }
            Button {
                text: String.fromCharCode(0xF013)
                selected: root.view === "settings"
                tooltipText: "Settings"
                onClicked: root.view = "settings"
            }
        }

        // --- Team view ---
        Column {
            visible: root.view === "team"
            spacing: Style.space(14)
            width: parent.width

            // Onboarding: no Team ID yet — one button into Settings.
            Column {
                visible: !Model.hasEntryId(root.tick)
                spacing: Style.space(6)
                width: parent.width
                Text {
                    textFormat: Text.PlainText
                    text: "Welcome to FPL Radar"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.title
                    font.bold: true
                }
                Text {
                    textFormat: Text.PlainText
                    text: "One step to start: paste your public Team ID from fantasy.premierleague.com/entry/<ID>/…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Button {
                    text: "Set Team ID"
                    onClicked: root.view = "settings"
                }
            }

            // Hero card: live points big, deadline + freshness beneath.
            Rectangle {
                visible: Model.hasEntryId(root.tick)
                width: parent.width
                height: heroInner.height + Style.space(16)
                color: "transparent"
                border.color: root.dimForeground
                border.width: 1
                radius: Style.cornerRadius
                Column {
                    id: heroInner
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Style.space(12)
                    anchors.rightMargin: Style.space(12)
                    spacing: Style.space(4)
                    Text {
                        textFormat: Text.PlainText
                        text: Model.liveSummaryText(root.tick)
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.title
                        font.bold: true
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: Model.deadlineText(root.tick) + Model.staleText(root.tick)
                        color: Model.deadlineColor(root.tick)
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                    }
                    Text {
                        visible: root.currentLiveHeroSubline !== ""
                        textFormat: Text.PlainText
                        text: root.currentLiveHeroSubline
                        color: root.currentLiveHeroSubline.indexOf("▲") !== -1 ? "#3fb950" : (root.currentLiveHeroSubline.indexOf("▼") !== -1 ? "#f0883e" : root.dimForeground)
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Text {
                        visible: root.currentLiveBreakdown.autoSubs.pairs.length > 0 || root.currentLiveBreakdown.autoSubs.viceTakesCaptain
                        textFormat: Text.PlainText
                        text: (root.currentLiveBreakdown.autoSubs.pairs.length > 0
                              ? "Auto-subs: " + root.currentLiveBreakdown.autoSubs.pairs.map(function (p) {
                                    return p.inName + " → " + p.outName + " (+" + p.inPts + ")"
                                }).join(", ")
                              : "") +
                              (root.currentLiveBreakdown.autoSubs.viceTakesCaptain ? " · VC takes captaincy" : "")
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }

            // Season strip: points-per-gameweek sparkline + rank movement,
            // straight from the history payload (no extra fetch, no storage).
            Column {
                visible: root.view === "team" && Model.hasEntryId(root.dataVersion)
                spacing: Style.space(6)
                width: parent.width
                Item {
                    width: parent.width
                    height: Math.max(seasonHeader.implicitHeight, seasonMeta.implicitHeight)
                    PanelSectionHeader {
                        id: seasonHeader
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Season"
                        foreground: root.contentForeground
                        fontFamily: root.contentFontFamily
                    }
                    Text {
                        id: seasonMeta
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: Model.seasonRankLine(root.dataVersion)
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.seasonState(root.dataVersion) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading season…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Canvas {
                    id: seasonCanvas
                    visible: Model.seasonPoints(root.dataVersion).length >= 2
                    width: parent.width
                    height: 64
                    property var pts: Model.seasonPoints(root.dataVersion)
                    property color line: Color.accent
                    onPtsChanged: requestPaint()
                    onPaint: {
                        var ctx = getContext("2d")
                        var pts = seasonCanvas.pts
                        ctx.clearRect(0, 0, width, height)
                        if (!pts || pts.length < 2) return
                        var min = Math.min.apply(null, pts)
                        var max = Math.max.apply(null, pts)
                        var span = (max - min) || 1
                        var pad = 6
                        function x(i) { return pad + (width - pad * 2) * (i / (pts.length - 1)) }
                        function y(v) { return height - pad - (height - pad * 2) * ((v - min) / span) }
                        ctx.strokeStyle = seasonCanvas.line
                        ctx.lineWidth = 2
                        ctx.lineJoin = "round"
                        ctx.beginPath()
                        ctx.moveTo(x(0), y(pts[0]))
                        for (var i = 1; i < pts.length; i++) ctx.lineTo(x(i), y(pts[i]))
                        ctx.stroke()
                        ctx.fillStyle = seasonCanvas.line
                        ctx.beginPath()
                        ctx.arc(x(pts.length - 1), y(pts[pts.length - 1]), 3, 0, Math.PI * 2)
                        ctx.fill()
                    }
                }
                Text {
                    visible: Model.seasonState(root.dataVersion) === "ready" && Model.seasonPoints(root.dataVersion).length > 0
                    textFormat: Text.PlainText
                    text: "Best: " + Model.seasonBest(root.dataVersion).points + " pts (GW" + Model.seasonBest(root.dataVersion).gw + ")"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                }
            }

            Column {
                visible: root.view === "team" && Model.lineupState(root.dataVersion) === "ready" && !root.currentLineupCheck.allClear
                spacing: Style.space(6)
                width: parent.width
                Item {
                    width: parent.width
                    height: Math.max(lineupHeader.implicitHeight, lineupMeta.implicitHeight)
                    PanelSectionHeader {
                        id: lineupHeader
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Lineup Check"
                        foreground: root.contentForeground
                        fontFamily: root.contentFontFamily
                    }
                    Text {
                        id: lineupMeta
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: root.currentLineupCheck.risks.length + " risks"
                        color: root.urgentColor
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: root.currentLineupCheck.captain !== null && root.currentLineupCheck.captain.risk
                    textFormat: Text.PlainText
                    text: "(C) " + root.currentLineupCheck.captain.playerName + ": " + root.currentLineupCheck.captain.note
                    color: root.urgentColor
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: true
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Repeater {
                    model: root.currentLineupCheck.risks
                    delegate: Column {
                        spacing: 2
                        width: contentScroll.width
                        Text {
                            textFormat: Text.PlainText
                            text: (modelData.tag !== "" ? "(" + modelData.tag + ") " : "") + modelData.playerName + " — " + modelData.reasons.join(", ")
                            color: root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: true
                            wrapMode: Text.WordWrap
                            width: parent.width
                        }
                        Text {
                            textFormat: Text.PlainText
                            text: modelData.coverName !== null ? "Covered by " + modelData.coverName + " (autosub)" : "NO BENCH COVER"
                            color: modelData.coverName !== null ? root.dimForeground : root.urgentColor
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.bodySmall
                        }
                    }
                }
            }
            Text {
                visible: root.view === "team" && Model.lineupState(root.dataVersion) === "ready" && root.currentLineupCheck.allClear
                textFormat: Text.PlainText
                text: "Lineup check: captain, vice and XI all clear."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: root.view === "team" && Model.lineupState(root.dataVersion) === "ready" && root.currentLineupCheck.cardRisks.length > 0
                textFormat: Text.PlainText
                text: "Suspension watch: " + root.currentLineupCheck.cardRisks.map(function (c) {
                    return c.playerName + " (" + c.note + ")"
                }).join(", ")
                color: "#f0883e"
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                wrapMode: Text.WordWrap
                width: parent.width
            }

            Column {
                spacing: Style.space(6)
                width: parent.width
                Item {
                    width: parent.width
                    height: Math.max(newsHeader.implicitHeight, newsMeta.implicitHeight)
                    PanelSectionHeader {
                        id: newsHeader
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Squad News"
                        foreground: root.contentForeground
                        fontFamily: root.contentFontFamily
                    }
                    Text {
                        id: newsMeta
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: Model.squadNewsState(root.dataVersion) === "ready"
                              ? (root.currentSquadNews.length === 0 ? "clear" : root.currentSquadNews.length + " flags")
                              : ""
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.squadNewsState(root.dataVersion) === "need-id"
                    textFormat: Text.PlainText
                    text: "Set your Team ID in Settings (gear above) to see flags for your 15."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Text {
                    visible: Model.squadNewsState(root.dataVersion) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading squad news…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Text {
                    visible: Model.squadNewsState(root.dataVersion) === "ready" && root.currentSquadNews.length === 0
                    textFormat: Text.PlainText
                    text: "All clear — no injury, doubt, or suspension flags in your squad."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Repeater {
                    model: root.currentSquadNews
                    delegate: Column {
                        spacing: 2
                        width: contentScroll.width
                        Text {
                            textFormat: Text.PlainText
                            text: (modelData.onBench ? "🪑 " : "") + modelData.playerName + " — " + modelData.statusLabel + (modelData.isCaptain ? " (C)" : "") + (modelData.isViceCaptain ? " (V)" : "")
                            color: (modelData.status === "s" || modelData.status === "u") ? root.urgentColor : root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: true
                        }
                        Text {
                            textFormat: Text.PlainText
                            text: modelData.note + (modelData.chanceOfPlaying !== null ? " (" + modelData.chanceOfPlaying + "%)" : "")
                            color: root.dimForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.bodySmall
                            wrapMode: Text.WordWrap
                            width: parent.width
                        }
                    }
                }
            }

            // Mini-Leagues strip (private classic leagues from /entry/{id}/)
            Column {
                visible: root.view === "team" && root.currentMiniLeagues.length > 0
                spacing: Style.space(6)
                width: parent.width
                PanelSectionHeader {
                    text: "Mini-Leagues"
                    foreground: root.contentForeground
                    fontFamily: root.contentFontFamily
                }
                Repeater {
                    model: root.currentMiniLeagues
                    delegate: Item {
                        width: contentScroll.width
                        height: Math.max(lgName.implicitHeight, lgRank.implicitHeight)
                        Text {
                            id: lgName
                            anchors.left: parent.left
                            anchors.right: lgRank.left
                            anchors.rightMargin: Style.space(8)
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: modelData.name
                            elide: Text.ElideRight
                            color: root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                        }
                        Text {
                            id: lgRank
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: (modelData.rank !== null ? "#" + modelData.rank : "—") + " " + modelData.moveText
                            color: modelData.move > 0 ? "#3fb950" : (modelData.move < 0 ? root.urgentColor : root.dimForeground)
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: true
                        }
                    }
                }
            }
        }

        // --- Squad view: the decision screen. Per-player points, value,
        //      elite consensus and next-fixture difficulty, so a transfer
        //      or captaincy call can be made without leaving the panel.
        Column {
            visible: root.view === "squad"
            spacing: Style.space(6)
            width: parent.width
            Item {
                width: parent.width
                height: Math.max(squadHeader.implicitHeight, squadMeta.implicitHeight)
                PanelSectionHeader {
                    id: squadHeader
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Your Squad"
                    foreground: root.contentForeground
                    fontFamily: root.contentFontFamily
                }
                Text {
                    id: squadMeta
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: Model.squadState(root.dataVersion) === "ready" ? "GW " + Model.analysisGameweek(root.dataVersion) : ""
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                }
            }
            Text {
                visible: Model.squadState(root.dataVersion) === "need-id"
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings (gear) to see your squad."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.squadState(root.dataVersion) === "loading"
                textFormat: Text.PlainText
                text: "Loading your squad…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            // Captaincy: the highest-leverage call of the week, stated once.
            Rectangle {
                visible: root.currentCaptainCall.yourCaptain !== null
                width: parent.width
                height: captainInner.height + Style.space(12)
                color: "transparent"
                border.color: root.dimForeground
                border.width: 1
                radius: Style.cornerRadius
                Column {
                    id: captainInner
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Style.space(10)
                    anchors.rightMargin: Style.space(10)
                    spacing: 2
                    Text {
                        textFormat: Text.PlainText
                        text: "Captain call"
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: root.currentCaptainCall.verdict
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: true
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: (root.currentCaptainCall.yourPct !== null ? "Your captain sits at " + root.currentCaptainCall.yourPct + "% of sampled elites. " : "") +
                              (root.currentCaptainCall.leaderPct !== null ? "Consensus leader: " + root.currentCaptainCall.leaderPct + "%." : "")
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            // Pre-deadline Captaincy Matrix: top 3 fit picks from your squad for next GW.
            Column {
                visible: root.currentCaptainMatrix.length > 0
                spacing: 3
                width: parent.width
                Text {
                    textFormat: Text.PlainText
                    text: "Next GW" + (Model.nextGameweekNumber(root.dataVersion) || "") + " captain picks (your squad):"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                    font.bold: true
                }
                Repeater {
                    model: root.currentCaptainMatrix
                    delegate: Text {
                        textFormat: Text.PlainText
                        text: (index + 1) + ". " + modelData.playerName + " (" + modelData.team + ") vs " + modelData.fixtureText +
                              (modelData.reason !== "" ? " · " + modelData.reason : "")
                        color: index === 0 ? root.fdrColor(modelData.fdrBucket) : root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        font.bold: index === 0
                        wrapMode: Text.WordWrap
                        width: contentScroll.width
                    }
                }
            }
            Repeater {
                model: root.currentSquadRows
                delegate: Column {
                    spacing: 1
                    width: contentScroll.width
                    opacity: modelData.isStarter ? 1.0 : 0.6
                    Item {
                        width: parent.width
                        height: Math.max(nameRow.implicitHeight, ptsValue.implicitHeight)
                        Text {
                            id: nameRow
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: (modelData.isCaptain ? "(C) " : (modelData.isVice ? "(VC) " : "")) +
                                  modelData.playerName +
                                  (modelData.multiplier > 1 ? " ×" + modelData.multiplier : "") +
                                  "  " + modelData.position + " · " + modelData.team +
                                  (modelData.setPieceLabel ? " [" + modelData.setPieceLabel + "]" : "") +
                                  (modelData.cardRisk ? " [" + modelData.cardRisk + "]" : "") +
                                  (modelData.subStatus === "in" ? " [SUB IN]" : (modelData.subStatus === "out" ? " [SUB OUT]" : ""))
                            color: modelData.subStatus === "in" ? "#3fb950" : (modelData.cardRisk ? "#f0883e" : root.contentForeground)
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: modelData.isCaptain
                        }
                        Text {
                            id: ptsValue
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: modelData.pts !== null
                                  ? (modelData.pts + (modelData.provBonus > 0 ? " (+" + modelData.provBonus + ")" : "") + " pts")
                                  : "—"
                            color: modelData.pts !== null && (modelData.pts + (modelData.provBonus || 0)) >= 8 ? "#3fb950" : root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: true
                        }
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.cost + " · " + modelData.ppg + " pts/£m" +
                              (modelData.differential !== null ? " · elites " + modelData.elitePct + "% vs " + modelData.globalPct + "% global" : "") +
                              (modelData.xgi !== null && modelData.xgi > 0 ? " · live xGI " + modelData.xgi : (modelData.xgiPer90 >= 0.2 ? " · xGI " + modelData.xgiPer90.toFixed(2) + "/90" : "")) +
                              (modelData.defconLiveLabel ? " · " + modelData.defconLiveLabel : (modelData.defconPer90 !== null ? " · DefCon " + modelData.defconPer90 + "/90" : "")) +
                              (modelData.nailedRisk ? " · " + modelData.nailedLabel : "") +
                              (modelData.regressionLabel ? " · " + modelData.regressionLabel : "") +
                              (modelData.dreamteam ? " · dream team" : "")
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Flow {
                        width: parent.width
                        spacing: Style.space(4)
                        Repeater {
                            model: modelData.run
                            delegate: Rectangle {
                                width: runLabel.implicitWidth + Style.space(8)
                                height: Style.space(16)
                                radius: 3
                                color: "transparent"
                                border.color: root.fdrColor(modelData.bucket)
                                border.width: modelData.isDouble ? 2 : 1
                                Text {
                                    id: runLabel
                                    anchors.centerIn: parent
                                    textFormat: Text.PlainText
                                    text: modelData.opp + " " + (modelData.home ? "H" : "A") + " " + modelData.bucket + (modelData.isDouble ? " ★" : "")
                                    color: root.fdrColor(modelData.bucket)
                                    font.family: root.contentFontFamily
                                    font.pixelSize: Style.font.caption
                                }
                            }
                        }
                    }
                }
            }
        }

        // --- Prices view ---
        Column {
            visible: root.view === "prices"
            spacing: Style.space(6)
            width: parent.width
            Item {
                width: parent.width
                height: Math.max(priceHeader.implicitHeight, priceMeta.implicitHeight)
                PanelSectionHeader {
                    id: priceHeader
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Price Watch"
                    foreground: root.contentForeground
                    fontFamily: root.contentFontFamily
                }
                Text {
                    id: priceMeta
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: Model.priceWatchState(root.dataVersion) === "ready"
                          ? root.currentPriceWatch.risers.length + " up · " + root.currentPriceWatch.fallers.length + " down"
                          : ""
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                }
            }
            Text {
                visible: Model.priceWatchState(root.dataVersion) === "loading"
                textFormat: Text.PlainText
                text: "Loading prices…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.priceWatchState(root.dataVersion) === "baseline"
                textFormat: Text.PlainText
                text: "Collecting baseline — price moves appear after the next data refresh."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.priceWatchState(root.dataVersion) === "ready" && root.currentPriceWatch.risers.length === 0 && root.currentPriceWatch.fallers.length === 0
                textFormat: Text.PlainText
                text: "No notable price moves since yesterday."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: root.currentPriceWatch.risers.length > 0
                textFormat: Text.PlainText
                text: "Rising"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentPriceWatch.risers
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▲ " + modelData.playerName + (modelData.team !== "" ? " (" + modelData.team + ")" : "") + (modelData.owned ? " [OWNED]" : "") + " " + modelData.cost + " — " + modelData.note
                    color: modelData.owned ? "#3fb950" : root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: !!modelData.owned
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
            Text {
                visible: root.currentPriceWatch.fallers.length > 0
                textFormat: Text.PlainText
                text: "Falling"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentPriceWatch.fallers
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▼ " + modelData.playerName + (modelData.team !== "" ? " (" + modelData.team + ")" : "") + (modelData.owned ? " [OWNED]" : "") + " " + modelData.cost + " — " + modelData.note
                    color: modelData.owned ? root.urgentColor : root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: !!modelData.owned
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
        }

        // --- Insights view: what the sampled elites are doing —
        //      descriptive signal ("top managers are favouring…"), never
        //      directives. N + gameweek shown so the weight is clear.
        Column {
            visible: root.view === "insights"
            spacing: Style.space(6)
            width: parent.width
            PanelSectionHeader {
                text: "Top Manager Insights (GW " + Model.analysisGameweek(root.dataVersion) + ", sample " + Model.analysisSampleSize(root.dataVersion) + ")"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.topManagerState(root.dataVersion) === "loading"
                textFormat: Text.PlainText
                text: "Sampling top managers… (once daily, slowest on first run)"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.analysisNote(root.dataVersion) !== ""
                textFormat: Text.PlainText
                text: Model.analysisNote(root.dataVersion)
                color: root.urgentColor
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
            }
            Text {
                visible: Model.topManagerState(root.dataVersion) === "ready" && Model.consensusCaptains(root.dataVersion).length > 0
                textFormat: Text.PlainText
                text: "Top managers are favouring as captain:"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.consensusCaptains(root.dataVersion)
                delegate: Column {
                    width: contentScroll.width
                    spacing: 2
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.playerName + " — " + modelData.captaincyPct + "% of sample" + (modelData.nextFixture !== "" ? " • " + modelData.nextFixture : "")
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Rectangle {
                        width: parent.width
                        height: 3
                        radius: 2
                        color: root.dimForeground
                        opacity: 0.3
                        Rectangle {
                            width: parent.width * Math.min(1, modelData.captaincyPct / 100)
                            height: parent.height
                            radius: 2
                            color: Color.accent
                        }
                    }
                }
            }
            Text {
                visible: Model.eliteDifferentialsIn(root.dataVersion).length > 0
                textFormat: Text.PlainText
                text: "Elites own these far above the public (transfer-in candidates):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.eliteDifferentialsIn(root.dataVersion)
                delegate: Column {
                    width: contentScroll.width
                    spacing: 2
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.playerName + " — " + modelData.topOwnershipPct + "% top-N vs " + modelData.globalOwnershipPct + "% global"
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Rectangle {
                        width: parent.width
                        height: 3
                        radius: 2
                        color: root.dimForeground
                        opacity: 0.3
                        Rectangle {
                            width: parent.width * Math.min(1, modelData.topOwnershipPct / 100)
                            height: parent.height
                            radius: 2
                            color: Color.accent
                        }
                    }
                }
            }
            Text {
                visible: Model.topManagerState(root.dataVersion) === "ready" && !Model.hasOwnSquad(root.dataVersion)
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings to see which of your players the elites are fading."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.hasOwnSquad(root.dataVersion) && Model.eliteDifferentialsOut(root.dataVersion).length > 0
                textFormat: Text.PlainText
                text: "Elites are fading these that you own (transfer-out candidates):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.eliteDifferentialsOut(root.dataVersion)
                delegate: Text {
                    textFormat: Text.PlainText
                    text: modelData.playerName + " — " + modelData.topOwnershipPct + "% top-N vs " + modelData.globalOwnershipPct + "% global"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
            Text {
                visible: Model.hasOwnSquad(root.dataVersion) && Model.topManagerState(root.dataVersion) === "ready" && Model.eliteDifferentialsOut(root.dataVersion).length === 0
                textFormat: Text.PlainText
                text: "None of your players are being faded by the elites."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.trendRowsIn(root.dataVersion).length > 0 || Model.trendRowsOut(root.dataVersion).length > 0
                textFormat: Text.PlainText
                text: "Week-over-week among elites (soft signal):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.trendRowsIn(root.dataVersion)
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▲ " + modelData.playerName + " (+" + modelData.delta + " squads, " + modelData.currPct + "%)"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
            }
            Repeater {
                model: Model.trendRowsOut(root.dataVersion)
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▼ " + modelData.playerName + " (" + modelData.delta + " squads, " + modelData.currPct + "%)"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
            }
            Text {
                visible: Model.hasOwnSquad(root.dataVersion) && root.currentEoImpact.threats.length > 0
                textFormat: Text.PlainText
                text: "Rank threats (high elite EO, unowned or under-exposed):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentEoImpact.threats
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "⚠ " + modelData.playerName + " — " + modelData.eoPct + "% EO · " + modelData.pts + " pts (" + modelData.impact + " vs tier)"
                    color: root.urgentColor
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
            Text {
                visible: Model.hasOwnSquad(root.dataVersion) && root.currentEoImpact.climbers.length > 0
                textFormat: Text.PlainText
                text: "Rank climbers (your active differentials):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentEoImpact.climbers
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▲ " + modelData.playerName + (modelData.multiplier > 1 ? " ×" + modelData.multiplier : "") + " — " + modelData.eoPct + "% EO · " + modelData.pts + " pts (+" + modelData.impact + " vs tier)"
                    color: "#3fb950"
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
        }

        // --- Plan view: transfers, chips, blank/double windows ---
        Column {
            visible: root.view === "plan"
            spacing: Style.space(6)
            width: parent.width
            PanelSectionHeader {
                text: "Transfer Digest"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.transferDigestState(root.dataVersion) === "need-id"
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings to judge your transfers against the elites."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.transferDigestState(root.dataVersion) === "loading"
                textFormat: Text.PlainText
                text: "Loading transfers…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.transferDigestState(root.dataVersion) === "ready" && root.currentTransferDigest.moves.length === 0
                textFormat: Text.PlainText
                text: "No transfers made this gameweek yet."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Repeater {
                model: root.currentTransferDigest.moves
                delegate: Column {
                    spacing: 2
                    width: contentScroll.width
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.outName + " → " + modelData.inName
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: true
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: "In: " + modelData.verdictIn
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: "Out: " + modelData.verdictOut
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            Column {
                spacing: Style.space(6)
                width: parent.width
                Item {
                    width: parent.width
                    height: Math.max(chipsHeader.implicitHeight, chipsMeta.implicitHeight)
                    PanelSectionHeader {
                        id: chipsHeader
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                        text: "Chips"
                        foreground: root.contentForeground
                        fontFamily: root.contentFontFamily
                    }
                    Text {
                        id: chipsMeta
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: Model.chipState(root.dataVersion) === "ready"
                              ? root.currentChipStatus.filter(function (c) { return !c.used }).length + " left"
                              : ""
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.chipState(root.dataVersion) === "need-id"
                    textFormat: Text.PlainText
                    text: "Set your Team ID in Settings to track chip usage."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Text {
                    visible: Model.chipState(root.dataVersion) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading chips…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Repeater {
                    model: root.currentChipStatus
                    delegate: Item {
                        width: contentScroll.width
                        height: Math.max(chipName.implicitHeight, chipState.implicitHeight)
                        Text {
                            id: chipName
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: (modelData.used ? "✓ " : "○ ") + modelData.name
                            color: modelData.used ? root.dimForeground : root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: !modelData.used
                        }
                        Text {
                            id: chipState
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: modelData.statusText
                            color: modelData.used ? root.dimForeground : (modelData.statusText.indexOf("expires") !== -1 ? root.urgentColor : root.contentForeground)
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: !modelData.used
                        }
                    }
                }
            }
            Item {
                width: parent.width
                height: Math.max(transferIdeasHeader.implicitHeight, transferBudgetMeta.implicitHeight)
                PanelSectionHeader {
                    id: transferIdeasHeader
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Transfer Ideas"
                    foreground: root.contentForeground
                    fontFamily: root.contentFontFamily
                }
                Text {
                    id: transferBudgetMeta
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: root.currentBudgetSummary
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                }
            }
            Text {
                visible: Model.squadState(root.dataVersion) !== "ready"
                textFormat: Text.PlainText
                text: "Set your Team ID to compare your squad against the market."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.squadState(root.dataVersion) === "ready" && root.currentTransferIdeas.sells.length === 0 && root.currentTransferIdeas.buys.length === 0
                textFormat: Text.PlainText
                text: "No obvious moves — nothing in your squad is flagged and no clear value upgrade stands out."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: root.currentTransferIdeas.sells.length > 0
                textFormat: Text.PlainText
                text: "Consider selling"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentTransferIdeas.sells
                delegate: Column {
                    spacing: 1
                    width: contentScroll.width
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.playerName + " (" + modelData.position + " · " + modelData.team + ") " + modelData.cost
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.reason
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            Text {
                visible: root.currentTransferIdeas.buys.length > 0
                textFormat: Text.PlainText
                text: root.currentTransferIdeas.sells.length > 0 ? "Replacement targets" : "Market upgrades"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: root.currentTransferIdeas.buys
                delegate: Column {
                    spacing: 1
                    width: contentScroll.width
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.playerName + " (" + modelData.position + " · " + modelData.team + ") " + modelData.cost
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.reason
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            Column {
                visible: root.currentFixtureSwings.easiest.length > 0
                spacing: Style.space(4)
                width: parent.width
                PanelSectionHeader {
                    text: "Fixture Swing Radar"
                    foreground: root.contentForeground
                    fontFamily: root.contentFontFamily
                }
                Text {
                    textFormat: Text.PlainText
                    text: "Easiest next 4 GWs:"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                    font.bold: true
                }
                Repeater {
                    model: root.currentFixtureSwings.easiest
                    delegate: Text {
                        textFormat: Text.PlainText
                        text: modelData.team + " (" + modelData.avg4 + " FDR) — " + modelData.runText + (modelData.matches4 > 4 ? " ★DGW" : "")
                        color: "#3fb950"
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: contentScroll.width
                    }
                }
                Text {
                    visible: root.currentFixtureSwings.swingingIn.length > 0
                    textFormat: Text.PlainText
                    text: "Turning easier in 3 GWs: " + root.currentFixtureSwings.swingingIn.map(function (r) {
                        return r.team + " (" + r.avgEarly + "→" + r.avgLate + ")"
                    }).join(", ")
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Text {
                    visible: root.currentFixtureSwings.swingingOut.length > 0
                    textFormat: Text.PlainText
                    text: "Turning tougher in 3 GWs: " + root.currentFixtureSwings.swingingOut.map(function (r) {
                        return r.team + " (" + r.avgEarly + "→" + r.avgLate + ")"
                    }).join(", ")
                    color: "#f0883e"
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
            }
            PanelSectionHeader {
                text: "Blank & Double Gameweeks"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.fixturePlanState(root.dataVersion) === "loading"
                textFormat: Text.PlainText
                text: "Loading fixtures…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.fixturePlanState(root.dataVersion) === "ready" && root.currentFixturePlan.length === 0
                textFormat: Text.PlainText
                text: "No blanks or doubles in the next 6 gameweeks — every team plays once."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            // Chip timing, derived from the doubles you actually own players in.
            Rectangle {
                visible: root.currentChipAdvice.benchBoost !== null || root.currentChipAdvice.tripleCaptain !== null
                width: parent.width
                height: chipAdviceInner.height + Style.space(12)
                color: "transparent"
                border.color: Color.accent
                border.width: 1
                radius: Style.cornerRadius
                Column {
                    id: chipAdviceInner
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Style.space(10)
                    anchors.rightMargin: Style.space(10)
                    spacing: 2
                    Text {
                        textFormat: Text.PlainText
                        text: "Chip window"
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: (root.currentChipAdvice.benchBoost !== null
                              ? "Bench Boost looks strongest in GW" + root.currentChipAdvice.benchBoost.gw + " (" + root.currentChipAdvice.benchBoost.players + " of your 15 play twice). "
                              : "") +
                              (root.currentChipAdvice.tripleCaptain !== null
                              ? "Triple Captain favours GW" + root.currentChipAdvice.tripleCaptain.gw + " (" + root.currentChipAdvice.tripleCaptain.playerName + ")."
                              : "")
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: true
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            Repeater {
                model: root.currentFixturePlan
                delegate: Column {
                    spacing: 2
                    width: contentScroll.width
                    Text {
                        textFormat: Text.PlainText
                        text: "GW" + modelData.gw + (modelData.doubles.length > 0 ? " — double: " + modelData.doubles.join(", ") : "") + (modelData.blanks.length > 0 ? " — blank: " + modelData.blanks.join(", ") : "")
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: true
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.hint
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
        }

        // --- Settings page (gear): Team ID / League ID / sample size ---
        Column {
            visible: root.view === "settings"
            spacing: Style.space(6)
            width: parent.width
            PanelSectionHeader {
                text: "Settings"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Row {
                spacing: Style.space(8)
                Text {
                    textFormat: Text.PlainText
                    text: "Team ID"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    anchors.verticalCenter: parent.verticalCenter
                    width: 90
                }
                TextField {
                    id: entryInput
                    width: 120
                    text: root.entryField
                    placeholderText: "e.g. 123456"
                    inputMethodHints: Qt.ImhDigitsOnly
                    onTextChanged: root.entryField = text
                    onAccepted: root.saveSettings()
                }
            }
            Row {
                spacing: Style.space(8)
                Text {
                    textFormat: Text.PlainText
                    text: "League ID"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    anchors.verticalCenter: parent.verticalCenter
                    width: 90
                }
                TextField {
                    width: 120
                    text: root.leagueField
                    placeholderText: "314 = Overall"
                    inputMethodHints: Qt.ImhDigitsOnly
                    onTextChanged: root.leagueField = text
                    onAccepted: root.saveSettings()
                }
            }
            Row {
                spacing: Style.space(8)
                Text {
                    textFormat: Text.PlainText
                    text: "Top-N"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    anchors.verticalCenter: parent.verticalCenter
                    width: 90
                }
                TextField {
                    width: 120
                    text: root.sampleField
                    placeholderText: "50 (max 200)"
                    inputMethodHints: Qt.ImhDigitsOnly
                    onTextChanged: root.sampleField = text
                    onAccepted: root.saveSettings()
                }
            }
            Row {
                spacing: Style.space(8)
                Button {
                    text: "Save & refresh"
                    onClicked: root.saveSettings()
                }
                Text {
                    visible: root.settingsFeedback !== ""
                    textFormat: Text.PlainText
                    text: root.settingsFeedback
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            Text {
                visible: root.currentMiniLeagues.length > 0
                textFormat: Text.PlainText
                text: "Quick-pick benchmark league:"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Flow {
                visible: root.currentMiniLeagues.length > 0
                width: parent.width
                spacing: Style.space(6)
                Button {
                    text: "Overall (314)"
                    selected: root.leagueField === "314"
                    onClicked: { root.leagueField = "314"; root.saveSettings() }
                }
                Repeater {
                    model: root.currentMiniLeagues
                    delegate: Button {
                        text: modelData.name
                        selected: root.leagueField === String(modelData.id)
                        onClicked: { root.leagueField = String(modelData.id); root.saveSettings() }
                    }
                }
            }
            Text {
                textFormat: Text.PlainText
                text: "Team ID is the number in your FPL URL: fantasy.premierleague.com/entry/<ID>/… Nothing leaves your machine except public FPL API requests."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                wrapMode: Text.WordWrap
                width: parent.width
            }
        }

        // --- Footer: manual refresh + official site ---
        Row {
            spacing: Style.space(8)
            Button {
                text: "Refresh"
                onClicked: root.refresh()
            }
            Button {
                text: "Open FPL"
                onClicked: Qt.openUrlExternally(Model.fplUrl(root.tick))
            }
        }
                }
            }
        }
    }
}
