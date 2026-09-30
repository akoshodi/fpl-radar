import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui
import "Model.js" as Model
// Always-visible bar widget: live points + deadline countdown.
// Keeps the Phase-1 contract (no network calls here — only bindings to
// Model.js cached state plus two local Timers): a 1s tick that just
// re-evaluates text bindings, and a 60s nudge that asks Model.js to
// refresh IF due (Model.js no-ops outside the live window / fresh TTLs,
// so this costs nothing most of the time).
BarWidget {
    id: root
    moduleName: "akoshodi.fplradar"

    // Incremented every second; passed to Model getters purely to force
    // binding re-evaluation (the value never affects results).
    property int tick: 0

    // Icon-only pill: a football glyph (fa-futbol-o, verified present in
    // the bar's Nerd Font via String.fromCharCode to avoid encoding risk).
    // Points and deadline live one click away in the panel header; hover
    // shows them as a tooltip. Still turns urgent-red while live.
    readonly property string pillIcon: String.fromCharCode(0xF1E3)
    readonly property string pillText: pillIcon
    readonly property bool pillLive: Model.isLive(tick)

    function refresh() {
        Model.refreshAll()
        tick++
    }

    function togglePanel() {
        if (panelLoader.item && panelLoader.item.toggle) panelLoader.item.toggle()
    }

    // Open the panel straight onto a tab: team | prices | insights |
    // plan | settings. Backs the `tab` IPC route so it can be keybound.
    function openView(name) {
        var views = ["team", "squad", "prices", "insights", "plan", "settings"]
        if (views.indexOf(name) === -1) return
        if (panelLoader.item) {
            panelLoader.item.view = name
            if (panelLoader.item.open) panelLoader.item.open()
        }
    }

    // Shape contract for shell.summon/hide/toggle routing
    // (Bar.findPanelWidget requires open/close/opened on the root).
    readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
    function open() {
        if (panelLoader.item && panelLoader.item.open) panelLoader.item.open()
    }
    function close() {
        if (panelLoader.item && panelLoader.item.close) panelLoader.item.close()
    }
    readonly property bool popoutSwitchClosing: panelLoader.item ? panelLoader.item.popoutSwitchClosing === true : false
    function closeForPopoutSwitch() {
        if (panelLoader.item) panelLoader.item.closeForPopoutSwitch()
    }

    function injectPanel() {
        var target = panelLoader.item
        if (!target) return
        if ("bar" in target) target.bar = root.bar
        if ("settings" in target) target.settings = root.settings
        if ("anchorItem" in target) target.anchorItem = button
        if ("hostWidget" in target) target.hostWidget = root
    }

    implicitWidth: button.implicitWidth
    implicitHeight: button.implicitHeight

    onBarChanged: injectPanel()
    onSettingsChanged: injectPanel()

    Component.onCompleted: {
        Model.setStorage({
            load: function () { return stateFile.exists() ? stateFile.text() : null },
            save: function (json) { root.writeState(json) }
        })
        Model.init()
    }

    // Disk snapshot: one small JSON file so a shell restart doesn't redo
    // the whole pipeline (~N sequential per-manager requests included).
    // FileView is the first-party mechanism (agents/clipboard/notifications
    // all persist this way).
    //
    // Order matters: restore BEFORE refreshing, so a snapshot that is
    // still inside its TTL suppresses the refetch entirely and the panel
    // paints instantly — offline included. lastWritten guards the
    // write → onFileChanged → reload loop; ensureRefreshed() makes the
    // eventual refresh happen exactly once even if the file never loads.
    property string lastWritten: ""
    property bool restoredFromDisk: false
    property bool refreshStarted: false

    function writeState(json) {
        if (json === lastWritten) return
        lastWritten = json
        stateFile.setText(json)
    }

    function onStateLoaded(raw) {
        var json = String(raw || "").trim()
        if (json !== "" && json !== lastWritten) {
            lastWritten = json
            if (Model.restoreSnapshot(json)) restoredFromDisk = true
        }
        ensureRefreshed()
    }

    function ensureRefreshed() {
        if (refreshStarted) return
        refreshStarted = true
        tick++
        Model.refreshAll()
    }

    FileView {
        id: stateFile
        path: Quickshell.env("XDG_STATE_HOME") + "/omarchy/fpl-radar.json"
        watchChanges: true
        atomicWrites: true
        printErrors: false
        onLoaded: root.onStateLoaded(text())
        onLoadFailed: root.ensureRefreshed()
        onFileChanged: reload()
    }

    // If the file is missing/unreadable, don't sit idle waiting for a
    // load that will never come.
    Timer {
        interval: 1500
        running: !root.refreshStarted
        repeat: false
        onTriggered: root.ensureRefreshed()
    }

    // Cheap 1s countdown tick — local calc only, no network.
    Timer {
        interval: 1000
        running: true
        repeat: true
        onTriggered: root.tick++
    }

    // Live-points poll nudge — Model.refreshAll() only fetches when a TTL
    // is stale (live endpoint: only while a gameweek is actually live).
    Timer {
        interval: 60000
        running: true
        repeat: true
        onTriggered: Model.refreshAll()
    }

    Loader {
        id: panelLoader
        active: true
        source: Qt.resolvedUrl("Panel.qml")
        visible: false
        onLoaded: {
            root.injectPanel()
            Qt.callLater(root.injectPanel)
        }
    }

    // Standard route so the shell (and remote debugging) can drive the
    // widget the same way every other bar widget works. Clock pattern.
    IpcHandler {
        target: "akoshodi.fplradar"

        function refresh(): void { root.broadcast("refresh") }
        function open(): void { root.open() }
        function close(): void { root.close() }
        function show(): void { root.open() }
        function hide(): void { root.close() }
        function toggle(): void { root.togglePanel() }
        function tab(viewName: string): void { root.openView(viewName) }
    }

    WidgetButton {
        id: button
        anchors.fill: parent
        bar: root.bar
        text: root.pillText
        active: root.pillLive
        tooltipText: Model.liveSummaryText(root.tick) + "  •  " + Model.deadlineText(root.tick)
        onPressed: function (b) {
            if (b === Qt.MiddleButton) root.refresh()
            else root.togglePanel()
        }
    }
}
