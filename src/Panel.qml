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

    // Ticks all Model bindings below (see note above). Model.refreshAll()
    // only fetches when a TTL is stale, so this stays cheap.
    property int tick: 0
    Timer {
        interval: 1000
        running: opened
        repeat: true
        onTriggered: root.tick++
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
                }
            }

            // Season strip: points-per-gameweek sparkline + rank movement,
            // straight from the history payload (no extra fetch, no storage).
            Column {
                visible: root.view === "team" && Model.hasEntryId(root.tick)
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
                        text: Model.seasonRankLine(root.tick)
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.seasonState(root.tick) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading season…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Canvas {
                    id: seasonCanvas
                    visible: Model.seasonPoints(root.tick).length >= 2
                    width: parent.width
                    height: 64
                    property var pts: Model.seasonPoints(root.tick)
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
                    visible: Model.seasonState(root.tick) === "ready" && Model.seasonPoints(root.tick).length > 0
                    textFormat: Text.PlainText
                    text: "Best: " + Model.seasonBest(root.tick).points + " pts (GW" + Model.seasonBest(root.tick).gw + ")"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.bodySmall
                }
            }

            Column {
                visible: root.view === "team" && Model.lineupState(root.tick) === "ready" && !Model.lineupCheck(root.tick).allClear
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
                        text: Model.lineupCheck(root.tick).risks.length + " risks"
                        color: root.urgentColor
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.lineupCheck(root.tick).captain !== null && Model.lineupCheck(root.tick).captain.risk
                    textFormat: Text.PlainText
                    text: "(C) " + Model.lineupCheck(root.tick).captain.playerName + ": " + Model.lineupCheck(root.tick).captain.note
                    color: root.urgentColor
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    font.bold: true
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Repeater {
                    model: Model.lineupCheck(root.tick).risks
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
                visible: root.view === "team" && Model.lineupState(root.tick) === "ready" && Model.lineupCheck(root.tick).allClear
                textFormat: Text.PlainText
                text: "Lineup check: captain, vice and XI all clear."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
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
                        text: Model.squadNewsState(root.tick) === "ready"
                              ? (Model.squadNews(root.tick).length === 0 ? "clear" : Model.squadNews(root.tick).length + " flags")
                              : ""
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.squadNewsState(root.tick) === "need-id"
                    textFormat: Text.PlainText
                    text: "Set your Team ID in Settings (gear above) to see flags for your 15."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Text {
                    visible: Model.squadNewsState(root.tick) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading squad news…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Text {
                    visible: Model.squadNewsState(root.tick) === "ready" && Model.squadNews(root.tick).length === 0
                    textFormat: Text.PlainText
                    text: "All clear — no injury, doubt, or suspension flags in your squad."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: parent.width
                }
                Repeater {
                    model: Model.squadNews(root.tick)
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
                    text: Model.squadState(root.tick) === "ready" ? "GW " + Model.analysisGameweek(root.tick) : ""
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                }
            }
            Text {
                visible: Model.squadState(root.tick) === "need-id"
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings (gear) to see your squad."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.squadState(root.tick) === "loading"
                textFormat: Text.PlainText
                text: "Loading your squad…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            // Captaincy: the highest-leverage call of the week, stated once.
            Rectangle {
                visible: Model.captainCall(root.tick).yourCaptain !== null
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
                        text: Model.captainCall(root.tick).verdict
                        color: root.contentForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: true
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: (Model.captainCall(root.tick).yourPct !== null ? "Your captain sits at " + Model.captainCall(root.tick).yourPct + "% of sampled elites. " : "") +
                              (Model.captainCall(root.tick).leaderPct !== null ? "Consensus leader: " + Model.captainCall(root.tick).leaderPct + "%." : "")
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                }
            }
            Repeater {
                model: Model.squadRows(root.tick)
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
                            text: (modelData.isCaptain ? "(C) " : (modelData.isVice ? "(VC) " : "")) + modelData.playerName + (modelData.multiplier > 1 ? " ×" + modelData.multiplier : "") + "  " + modelData.position + " · " + modelData.team
                            color: root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: modelData.isCaptain
                        }
                        Text {
                            id: ptsValue
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                            text: (modelData.pts !== null ? modelData.pts + " pts" : "—")
                            color: modelData.pts !== null && modelData.pts >= 8 ? "#3fb950" : root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.body
                            font.bold: true
                        }
                    }
                    Text {
                        textFormat: Text.PlainText
                        text: modelData.cost + " · " + modelData.ppg + " pts/£m" +
                              (modelData.differential !== null ? " · elites " + modelData.elitePct + "% vs " + modelData.globalPct + "% global" : "") +
                              (modelData.xgi !== null && modelData.xgi > 0 ? " · xGI " + modelData.xgi : "") +
                              (modelData.dreamteam ? " · dream team" : "")
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.bodySmall
                        wrapMode: Text.WordWrap
                        width: parent.width
                    }
                    Row {
                        spacing: Style.space(4)
                        Repeater {
                            model: modelData.run
                            delegate: Rectangle {
                                width: runLabel.implicitWidth + Style.space(8)
                                height: Style.space(16)
                                radius: 3
                                color: "transparent"
                                border.color: root.fdrColor(modelData.bucket)
                                Text {
                                    id: runLabel
                                    anchors.centerIn: parent
                                    textFormat: Text.PlainText
                                    text: modelData.opp + " " + (modelData.home ? "H" : "A") + " " + modelData.bucket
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
                    text: Model.priceWatchState(root.tick) === "ready"
                          ? Model.priceWatch(root.tick).risers.length + " up · " + Model.priceWatch(root.tick).fallers.length + " down"
                          : ""
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                }
            }
            Text {
                visible: Model.priceWatchState(root.tick) === "loading"
                textFormat: Text.PlainText
                text: "Loading prices…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.priceWatchState(root.tick) === "baseline"
                textFormat: Text.PlainText
                text: "Collecting baseline — price moves appear after the next data refresh."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.priceWatchState(root.tick) === "ready" && Model.priceWatch(root.tick).risers.length === 0 && Model.priceWatch(root.tick).fallers.length === 0
                textFormat: Text.PlainText
                text: "No notable price moves since yesterday."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.priceWatch(root.tick).risers.length > 0
                textFormat: Text.PlainText
                text: "Rising"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.priceWatch(root.tick).risers
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▲ " + modelData.playerName + (modelData.team !== "" ? " (" + modelData.team + ")" : "") + " " + modelData.cost + " — " + modelData.note
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                    wrapMode: Text.WordWrap
                    width: contentScroll.width
                }
            }
            Text {
                visible: Model.priceWatch(root.tick).fallers.length > 0
                textFormat: Text.PlainText
                text: "Falling"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.priceWatch(root.tick).fallers
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▼ " + modelData.playerName + (modelData.team !== "" ? " (" + modelData.team + ")" : "") + " " + modelData.cost + " — " + modelData.note
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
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
                text: "Top Manager Insights (GW " + Model.analysisGameweek(root.tick) + ", sample " + Model.analysisSampleSize(root.tick) + ")"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.topManagerState(root.tick) === "loading"
                textFormat: Text.PlainText
                text: "Sampling top managers… (once daily, slowest on first run)"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.analysisNote(root.tick) !== ""
                textFormat: Text.PlainText
                text: Model.analysisNote(root.tick)
                color: root.urgentColor
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
            }
            Text {
                visible: Model.topManagerState(root.tick) === "ready" && Model.consensusCaptains(root.tick).length > 0
                textFormat: Text.PlainText
                text: "Top managers are favouring as captain:"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.consensusCaptains(root.tick)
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
                visible: Model.eliteDifferentialsIn(root.tick).length > 0
                textFormat: Text.PlainText
                text: "Elites own these far above the public (transfer-in candidates):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.eliteDifferentialsIn(root.tick)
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
                visible: Model.topManagerState(root.tick) === "ready" && !Model.hasOwnSquad(root.tick)
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings to see which of your players the elites are fading."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.hasOwnSquad(root.tick) && Model.eliteDifferentialsOut(root.tick).length > 0
                textFormat: Text.PlainText
                text: "Elites are fading these that you own (transfer-out candidates):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.eliteDifferentialsOut(root.tick)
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
                visible: Model.hasOwnSquad(root.tick) && Model.topManagerState(root.tick) === "ready" && Model.eliteDifferentialsOut(root.tick).length === 0
                textFormat: Text.PlainText
                text: "None of your players are being faded by the elites."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.trendRowsIn(root.tick).length > 0 || Model.trendRowsOut(root.tick).length > 0
                textFormat: Text.PlainText
                text: "Week-over-week among elites (soft signal):"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.trendRowsIn(root.tick)
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▲ " + modelData.playerName + " (+" + modelData.delta + " squads, " + modelData.currPct + "%)"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
            }
            Repeater {
                model: Model.trendRowsOut(root.tick)
                delegate: Text {
                    textFormat: Text.PlainText
                    text: "▼ " + modelData.playerName + " (" + modelData.delta + " squads, " + modelData.currPct + "%)"
                    color: root.contentForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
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
                visible: Model.transferDigestState(root.tick) === "need-id"
                textFormat: Text.PlainText
                text: "Set your Team ID in Settings to judge your transfers against the elites."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.transferDigestState(root.tick) === "loading"
                textFormat: Text.PlainText
                text: "Loading transfers…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.transferDigestState(root.tick) === "ready" && Model.transferDigest(root.tick).moves.length === 0
                textFormat: Text.PlainText
                text: "No transfers made this gameweek yet."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Repeater {
                model: Model.transferDigest(root.tick).moves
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
                        text: Model.chipState(root.tick) === "ready"
                              ? Model.chipStatus(root.tick).filter(function (c) { return !c.used }).length + " left"
                              : ""
                        color: root.dimForeground
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.caption
                    }
                }
                Text {
                    visible: Model.chipState(root.tick) === "need-id"
                    textFormat: Text.PlainText
                    text: "Set your Team ID in Settings to track chip usage."
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Text {
                    visible: Model.chipState(root.tick) === "loading"
                    textFormat: Text.PlainText
                    text: "Loading chips…"
                    color: root.dimForeground
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.body
                }
                Repeater {
                    model: Model.chipStatus(root.tick)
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
                            text: modelData.used && modelData.usedEvent !== null ? "USED GW" + modelData.usedEvent : "READY"
                            color: modelData.used ? root.dimForeground : root.contentForeground
                            font.family: root.contentFontFamily
                            font.pixelSize: Style.font.caption
                            font.bold: !modelData.used
                        }
                    }
                }
            }
            PanelSectionHeader {
                text: "Transfer Ideas"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.squadState(root.tick) !== "ready"
                textFormat: Text.PlainText
                text: "Set your Team ID to compare your squad against the market."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.squadState(root.tick) === "ready" && Model.transferIdeas(root.tick).sells.length === 0 && Model.transferIdeas(root.tick).buys.length === 0
                textFormat: Text.PlainText
                text: "No obvious moves — nothing in your squad is flagged and no clear value upgrade stands out."
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                wrapMode: Text.WordWrap
                width: parent.width
            }
            Text {
                visible: Model.transferIdeas(root.tick).sells.length > 0
                textFormat: Text.PlainText
                text: "Consider selling"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.transferIdeas(root.tick).sells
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
                visible: Model.transferIdeas(root.tick).buys.length > 0
                textFormat: Text.PlainText
                text: "Value targets (short in this position)"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: true
            }
            Repeater {
                model: Model.transferIdeas(root.tick).buys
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
            PanelSectionHeader {
                text: "Blank & Double Gameweeks"
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
            }
            Text {
                visible: Model.fixturePlanState(root.tick) === "loading"
                textFormat: Text.PlainText
                text: "Loading fixtures…"
                color: root.dimForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
            }
            Text {
                visible: Model.fixturePlanState(root.tick) === "ready" && Model.fixturePlan(root.tick).length === 0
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
                visible: Model.chipAdvice(root.tick).benchBoost !== null || Model.chipAdvice(root.tick).tripleCaptain !== null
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
                        text: (Model.chipAdvice(root.tick).benchBoost !== null
                              ? "Bench Boost / Triple Captain look strongest in GW" + Model.chipAdvice(root.tick).benchBoost.gw + " (" + Model.chipAdvice(root.tick).benchBoost.teams + " of your teams play twice). "
                              : "") +
                              (Model.chipAdvice(root.tick).tripleCaptain !== null && Model.chipAdvice(root.tick).tripleCaptain.gw !== Model.chipAdvice(root.tick).benchBoost.gw
                              ? "Triple Captain also favours GW" + Model.chipAdvice(root.tick).tripleCaptain.gw + "."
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
                model: Model.fixturePlan(root.tick)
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
