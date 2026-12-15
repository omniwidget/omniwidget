// Who keeps the widgets fed, and the Settings tab that chooses.
//
// The host runs the embedded widgetd (WidgetdSupervisor), mirrors its data
// dir into the App Group and reloads the widget timelines (WidgetMirror), and
// makes the raster snapshots (Rasterizer). Exactly one process is the host:
//
// - the background agent, when "Run in background at login" is on and
//   macOS has it enabled (SMAppService.agent(plistName:) status .enabled):
//   OmniwidgetAgent.app, a LaunchAgent that launchd keeps running from login;
// - otherwise this app, while it runs.
//
// The app re-checks every few seconds (the user may approve or remove the
// agent in System Settings → Login Items) and hands over in either
// direction: the old host stops widgetd and waits for it to exit before the
// new one starts. widgetd's own data-dir lock (Singleton.ts) backs this up.
import AppKit
import ServiceManagement
import SwiftUI

@MainActor
final class Background: ObservableObject {
    static let shared = Background()

    @Published private(set) var agentStatus: SMAppService.Status = .notRegistered
    @Published private(set) var loginItemStatus: SMAppService.Status = .notRegistered
    @Published private(set) var agentInfo: [String: String]?
    @Published var error: String?

    let agent: SMAppService? = (Bundle.main.object(forInfoDictionaryKey: "OmniwidgetAgentPlist") as? String)
        .flatMap { $0.hasPrefix(".") ? nil : SMAppService.agent(plistName: $0) }
    private var timer: Timer?
    private(set) var appIsHost = false

    /// Whether the agent is (meant to be) running and hosting the widgets.
    var agentIsHost: Bool { agentStatus == .enabled }

    func start() {
        refresh()
        SettingsExtras.tabs.append(SettingsExtraTab(id: "background", title: "Background") {
            AnyView(BackgroundPane(model: .shared))
        })
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
            MainActor.assumeIsolated { Background.shared.refresh() }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { WidgetdSupervisor.shared.stop() }
        }
    }

    func refresh() {
        agentStatus = agent?.status ?? .notFound
        loginItemStatus = SMAppService.mainApp.status
        applyHost()
    }

    /// Starts or stops this app's share of the hosting to match `agentIsHost`.
    private func applyHost() {
        let shouldHost = !agentIsHost
        guard shouldHost != appIsHost else { return }
        appIsHost = shouldHost
        if shouldHost {
            NSLog("omniwidget: hosting widgets in the app (background agent \(Self.describe(agentStatus)))")
            Rasterizer.shared.isEnabled = true
            WidgetdSupervisor.shared.start()
            WidgetMirror.shared.start()
            Rasterizer.shared.schedule()
        } else {
            NSLog("omniwidget: the background agent hosts the widgets")
            WidgetMirror.shared.stop()
            WidgetdSupervisor.shared.stop()
            Rasterizer.shared.isEnabled = false
        }
    }

    func setAgent(_ on: Bool) {
        guard let agent else { return }
        error = nil
        do {
            if on {
                // Hand over cleanly: our widgetd exits before the agent's starts.
                WidgetMirror.shared.stop()
                WidgetdSupervisor.shared.stop()
                appIsHost = false
                try agent.register()
            } else {
                try agent.unregister()
            }
        } catch {
            self.error = "\(on ? "Couldn't enable" : "Couldn't disable") the background agent: \(error.localizedDescription)"
        }
        refresh()
        Task { await self.loadAgentInfo() }
    }

    func setLoginItem(_ on: Bool) {
        error = nil
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch {
            self.error = "\(on ? "Couldn't add" : "Couldn't remove") Omniwidget as a login item: \(error.localizedDescription)"
        }
        refresh()
    }

    /// Asks the agent what it's doing (over XPC; nil when it doesn't answer).
    func loadAgentInfo() async {
        agentInfo = await callAgent(timeout: 1, fallback: nil) { agent, finish in
            agent.status { finish($0) }
        }
    }

    static func describe(_ status: SMAppService.Status) -> String {
        switch status {
        case .enabled: "enabled"
        case .requiresApproval: "requires approval"
        case .notRegistered: "off"
        case .notFound: "not found in the app bundle"
        @unknown default: "unknown"
        }
    }
}

struct BackgroundPane: View {
    @ObservedObject var model: Background

    var body: some View {
        Form {
            Section {
                Toggle("Run in background at login", isOn: Binding(
                    get: { model.agentStatus == .enabled || model.agentStatus == .requiresApproval },
                    set: { model.setAgent($0) }
                ))
                .disabled(model.agent == nil || model.agentStatus == .notFound)
                status(model.agentStatus)
                Text("Keeps your desktop widgets updating without this app or a terminal: a small background agent runs widgetd, copies its output to the widgets and answers them directly.")
                    .font(.callout).foregroundStyle(.secondary)
                if model.agentStatus == .enabled {
                    if let info = model.agentInfo {
                        LabeledContent("Agent", value: "running (pid \(info["pid"] ?? "?"))")
                        LabeledContent("widgetd", value: info["widgetd"] ?? "?")
                        LabeledContent("Data folder", value: info["dataDir"] ?? "?")
                    } else {
                        LabeledContent("Agent", value: "not answering yet")
                    }
                } else {
                    LabeledContent("widgetd", value: Self.describe(WidgetdSupervisor.shared.state))
                }
            }
            Section {
                Toggle("Open Omniwidget at login", isOn: Binding(
                    get: { model.loginItemStatus == .enabled || model.loginItemStatus == .requiresApproval },
                    set: { model.setLoginItem($0) }
                ))
                status(model.loginItemStatus)
                Text("The menu bar app and its floating panels. Not needed for the desktop widgets when the background agent is on.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if let error = model.error {
                Text(error).foregroundStyle(.red)
            }
            LabeledContent("widgetd log", value: WidgetdSupervisor.logFile.path)
        }
        .formStyle(.grouped)
        .task {
            model.refresh()
            await model.loadAgentInfo()
        }
    }

    @ViewBuilder
    private func status(_ status: SMAppService.Status) -> some View {
        HStack {
            Text("Status: \(Background.describe(status))").font(.callout)
            if status == .requiresApproval {
                Text("— allow it in System Settings → General → Login Items").font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }
            }
        }
    }

    static func describe(_ state: WidgetdSupervisor.State) -> String {
        switch state {
        case let .running(pid): "running in this app (pid \(pid))"
        case .deferred: "waiting: another widgetd has the data folder"
        case let .restarting(status): "restarting (exited with \(status))"
        case .missing: "not in this build of the app"
        case .stopped: "stopped"
        }
    }
}
