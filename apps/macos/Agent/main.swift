// OmniwidgetAgent: Omniwidget's background agent, a LaunchAgent the app
// registers with SMAppService.agent (Settings → Background). launchd keeps it
// running from login (RunAtLoad, KeepAlive), with no terminal and without
// Omniwidget.app. It
//   - runs the embedded widgetd and restarts it if it stops (WidgetdSupervisor),
//   - mirrors widgetd's data dir into the App Group and reloads the widget
//     timelines (WidgetMirror), and makes the raster snapshots (Rasterizer),
//   - answers the widget extension over XPC with fresh widget JSON (AgentService).
// It's an LSUIElement app (no Dock icon, no menu) so WebKit and WidgetKit
// behave as in the app.
import AppKit
import WidgetKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

/// launchd sends SIGTERM when the agent is unregistered or at logout: stop
/// widgetd first so it doesn't linger holding the data dir's lock.
func onTerminate(_ signal: Int32) -> DispatchSourceSignal {
    Foundation.signal(signal, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: signal, queue: .main)
    source.setEventHandler {
        MainActor.assumeIsolated { WidgetdSupervisor.shared.stop() }
        exit(0)
    }
    source.resume()
    return source
}
let signalSources = [onTerminate(SIGTERM), onTerminate(SIGINT)]

DispatchQueue.main.async {
    MainActor.assumeIsolated {
        NSLog("omniwidget agent: starting (data dir \(DataDir.url.path))")
        WidgetdSupervisor.shared.start()
        WidgetMirror.shared.start(rasterize: true)
        AgentService.shared.start()
        // Timelines built while we weren't running may be stale or `.never`.
        WidgetCenter.shared.reloadTimelines(ofKind: omniwidgetKind)
    }
}
app.run()
