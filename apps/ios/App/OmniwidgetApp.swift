// Omniwidget for iOS: holds the widgets the Home Screen / Lock Screen widget
// shows — standalone declarative widgets run on the phone, and widgets synced
// from widgetd on a Mac — and keeps them fresh (on open, pull to refresh, and
// BGAppRefreshTask).
//
// URLs it handles (widget taps always land here first):
//   omniwidget://pair?host=…&port=…&token=…&name=…   pair with a Mac (QR from `widgetd sync`)
//   omniwidget://add?html=<percent-encoded HTML>     add a widget (asks first)
//   omniwidget://prompt?text=…                       a Prompt action: Claude, or the pasteboard
//   omniwidget://widget?key=phone/<id>               open a widget's page
//   http(s)/mailto                                   an OpenUrl action: opened in the browser
//   file://….html                                    "Open in Omniwidget" from the share sheet
import BackgroundTasks
import OmniWidgetUI
import SwiftUI
import UIKit
import WidgetKit

let refreshTaskId = "dev.omniwidget.refresh"

@main
struct OmniwidgetApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .onOpenURL { model.handle($0) }
                .task {
                    // `-url <url>`: handle a URL at launch as if opened (testing in the simulator
                    // without the system's "Open in Omniwidget?" prompt).
                    if let i = CommandLine.arguments.firstIndex(of: "-url"), i + 1 < CommandLine.arguments.count,
                       let url = URL(string: CommandLine.arguments[i + 1]) {
                        model.handle(url)
                    }
                    if CommandLine.arguments.contains("-snapshot") {
                        await SnapshotRunner.run(model: model)
                    } else {
                        await model.refreshAll(force: false)
                    }
                }
        }
        .onChange(of: phase) { _, phase in
            if phase == .background { AppModel.scheduleBackgroundRefresh() }
            if phase == .active { Task { await model.refreshAll(force: false) } }
        }
        .backgroundTask(.appRefresh(refreshTaskId)) {
            await AppModel.backgroundRefresh()
            AppModel.scheduleBackgroundRefresh()
        }
    }
}

struct PendingImport: Identifiable {
    let id = UUID()
    let html: String
    let info: EngineInspection
    let preview: WidgetDocument?
}

@MainActor
final class AppModel: ObservableObject {
    @Published var refs: [WidgetRef] = []
    @Published var phone: [PhoneWidget] = []
    @Published var pairing: Pairing? = SyncClient.pairing
    @Published var macInfo = MacStore.info
    @Published var pendingImport: PendingImport?
    @Published var banner: String?
    @Published var busy = false
    @Published var path: [String] = []
    @Published var showPairing = false

    private var cachedEngine: DeclarativeEngine?
    private(set) var engineError: String?

    init() {
        reload()
        if let i = CommandLine.arguments.firstIndex(of: "-open"), i + 1 < CommandLine.arguments.count {
            path = [CommandLine.arguments[i + 1]]
        }
    }

    var engine: DeclarativeEngine? {
        if let cachedEngine { return cachedEngine }
        do {
            cachedEngine = try DeclarativeEngine.bundled()
        } catch {
            engineError = "Widget engine failed to start: \(error)"
        }
        return cachedEngine
    }

    func reload() {
        refs = Store.refs()
        phone = PhoneLibrary.list()
        pairing = SyncClient.pairing
        macInfo = MacStore.info
    }

    func refreshAll(force: Bool) async {
        busy = true
        defer { busy = false }
        if SyncClient.pairing != nil {
            do { try await SyncClient.sync() } catch { if force { banner = String(describing: error) } }
        }
        if let engine {
            _ = await PhoneLibrary.refreshAll(engine: engine, force: force)
        } else {
            banner = engineError ?? "Widget engine unavailable."
        }
        reload()
        WidgetCenter.shared.reloadAllTimelines()
    }

    func refresh(_ id: String) async {
        guard let engine else { banner = engineError ?? "Widget engine unavailable."; return }
        do { try await PhoneLibrary.refresh(id, engine: engine) } catch { banner = String(describing: error) }
        reload()
        WidgetCenter.shared.reloadAllTimelines()
    }

    func remove(_ id: String) {
        try? PhoneLibrary.remove(id)
        reload()
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Adding widgets

    /// Reads the HTML and asks the user before adding it.
    func propose(html: String) {
        guard let engine else { banner = engineError; return }
        do {
            let info = try engine.inspect(html)
            let preview = try? JSONDecoder().decode(WidgetDocument.self, from: engine.preview(html, id: "preview", size: "small"))
            pendingImport = PendingImport(html: html, info: info, preview: preview)
        } catch {
            banner = "Couldn't read that widget: \(error)"
        }
    }

    @discardableResult
    func add(html: String, id: String? = nil) async -> PhoneWidget? {
        guard let engine else { banner = engineError; return nil }
        do {
            let w = try PhoneLibrary.add(html: html, engine: engine, id: id)
            reload()
            if w.needsBuild { _ = try? await PhoneLibrary.refresh(w.id, engine: engine) }
            reload()
            WidgetCenter.shared.reloadAllTimelines()
            return PhoneLibrary.widget(w.id) ?? w
        } catch {
            banner = "Couldn't add the widget: \(error)"
            return nil
        }
    }

    func pasteFromClipboard() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            banner = "The clipboard has no text. Copy a widget's HTML first."
            return
        }
        propose(html: text)
    }

    // MARK: Pairing

    func pair(_ p: Pairing, token: String) async {
        do {
            try SyncClient.pair(p, token: token)
            reload()
            let n = try await SyncClient.sync()
            banner = "Paired. \(n) widget\(n == 1 ? "" : "s") from \(p.name ?? p.host)."
            WidgetCenter.shared.reloadAllTimelines()
        } catch {
            banner = String(describing: error)
        }
        reload()
    }

    func unpair() {
        SyncClient.unpair()
        reload()
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: URLs

    func handle(_ url: URL) {
        let q = Dictionary((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") },
                           uniquingKeysWith: { a, _ in a })
        switch (url.scheme?.lowercased(), url.host) {
        case ("omniwidget", "pair"):
            guard let (p, token) = Pairing.from(url: url) else { banner = "That pairing link is incomplete."; return }
            Task { await pair(p, token: token) }
        case ("omniwidget", "add"):
            if let html = q["html"], !html.isEmpty { propose(html: html) } else { banner = "That link has no widget HTML." }
        case ("omniwidget", "prompt"):
            prompt(q["text"] ?? "")
        case ("omniwidget", "widget"):
            if let key = q["key"], Store.ref(key) != nil { path = [key] }
        case ("http", _), ("https", _), ("mailto", _):
            UIApplication.shared.open(url)
        case ("file", _):
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let html = try? String(contentsOf: url, encoding: .utf8) { propose(html: html) } else { banner = "Couldn't read \(url.lastPathComponent)." }
        default:
            break
        }
    }

    /// A Prompt action: open Claude with the text in a new chat's composer
    /// (`claude://claude.ai/new?q=`, unverified on iOS), else copy it.
    func prompt(_ text: String) {
        guard !text.isEmpty else { return }
        if let url = ClaudeLink.prompt(text), UIApplication.shared.canOpenURL(url) {
            UIApplication.shared.open(url) { [weak self] ok in
                if !ok { Task { @MainActor in self?.copyPrompt(text) } }
            }
        } else {
            copyPrompt(text)
        }
    }

    private func copyPrompt(_ text: String) {
        UIPasteboard.general.string = text
        banner = "Copied the prompt. Paste it into Claude: “\(text)”"
    }

    // MARK: Background

    nonisolated static func scheduleBackgroundRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTaskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    /// BGAppRefreshTask: sync from the Mac and load phone widgets that are due.
    nonisolated static func backgroundRefresh() async {
        if SyncClient.pairing != nil { _ = try? await SyncClient.sync() }
        if let engine = try? DeclarativeEngine.bundled() { _ = await PhoneLibrary.refreshAll(engine: engine) }
        WidgetCenter.shared.reloadAllTimelines()
    }
}
