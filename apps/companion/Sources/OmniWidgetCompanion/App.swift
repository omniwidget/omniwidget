// The menu bar extra: every instance with show/hide, the panel level, and
// the data folder.
import AppKit
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// What to do with URLs the app is asked to open (`omniwidget://…`). Set by
    /// Omniwidget.app (apps/macos/App/RunRequest.swift); the standalone companion
    /// registers no URL scheme and leaves it nil.
    @MainActor static var openURLs: (@MainActor ([URL]) -> Void)?

    func application(_ application: NSApplication, open urls: [URL]) {
        MainActor.assumeIsolated { Self.openURLs?(urls) }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        MainActor.assumeIsolated {
            AppModel.shared.start()
            SettingsModel.shared.start()
            // `--settings [approvals]`: open the Settings window on launch.
            if let i = CommandLine.arguments.firstIndex(of: "--settings") {
                let tab: SettingsTab = switch CommandLine.arguments.dropFirst(i + 1).first {
                case "approvals": .approvals
                case let name? where SettingsExtras.tabs.contains { $0.id == name }: .extra(name)
                default: .widgets
                }
                SettingsWindow.show(tab: tab)
            }
        }
    }
}

struct CompanionApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        MenuBarExtra("omniwidget", systemImage: "square.grid.2x2") {
            MenuContent(model: .shared)
        }
    }
}

struct MenuContent: View {
    @ObservedObject var model: AppModel
    @ObservedObject var settings = SettingsModel.shared

    var body: some View {
        if model.fileMissing {
            Text("No instances.json yet — start widgetd")
        }
        ForEach(model.instances) { instance in
            InstanceToggle(instance: instance, model: model)
        }
        if !model.instances.isEmpty {
            Button("Show All") { model.showAll() }
        }
        Divider()
        Picker("Widgets Sit", selection: Binding(get: { model.panelLevel }, set: { model.setPanelLevel($0) })) {
            Text("On the Desktop").tag(PanelLevel.desktop)
            Text("Above Windows").tag(PanelLevel.floating)
        }
        Button("Settings…") { SettingsWindow.show() }.keyboardShortcut(",")
        Button(settings.pending.isEmpty ? "Approvals…" : "Approvals (\(settings.pending.count) waiting)…") {
            SettingsWindow.show(tab: .approvals)
        }
        Button("Open Data Folder") { NSWorkspace.shared.open(DataDir.url) }
        Button("Reload") { model.reloadInstances(); model.reloadWidgets() }.keyboardShortcut("r")
        Divider()
        Button("About omniwidget") {
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0"
            let credits = NSAttributedString(
                string: "https://github.com/omniwidget/omniwidget",
                attributes: [.link: URL(string: "https://github.com/omniwidget/omniwidget")!]
            )
            NSApp.activate(ignoringOtherApps: true)
            NSApp.orderFrontStandardAboutPanel(options: [
                .applicationVersion: version,
                .credits: credits,
            ])
        }
        Button("Quit omniwidget") { NSApp.terminate(nil) }.keyboardShortcut("q")
    }
}

struct InstanceToggle: View {
    @ObservedObject var instance: InstanceModel
    let model: AppModel

    var body: some View {
        Toggle("\(instance.title) · \(instance.config.size)", isOn: Binding(
            get: { instance.config.hidden != true },
            set: { model.setHidden(instance.id, !$0) }
        ))
    }
}
