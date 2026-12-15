// What a WidgetKit widget draws for one instance, shared by the extension and
// the app's --widget-snapshot mode so the PNGs show exactly the widget's views.
import OmniWidgetUI
import SwiftUI

/// WidgetKit families on macOS and their (approximate) point sizes, for snapshots.
let widgetFamilySizes: [(family: String, size: CGSize)] = [
    ("systemSmall", CGSize(width: 170, height: 170)),
    ("systemMedium", CGSize(width: 364, height: 170)),
    ("systemLarge", CGSize(width: 364, height: 382)),
    ("systemExtraLarge", CGSize(width: 749, height: 382)),
]

enum ClaudeLink {
    /// Claude for Mac registers the `claude:` scheme; `claude://claude.ai/new?q=<text>`
    /// opens a new chat with the composer prefilled (the user still presses Send).
    static func prompt(_ text: String) -> URL? {
        var c = URLComponents()
        c.scheme = "claude"
        c.host = "claude.ai"
        c.path = "/new"
        c.queryItems = [URLQueryItem(name: "q", value: text)]
        return c.url
    }
}

enum OmniwidgetLink {
    /// `omniwidget://run?instance=<id>&command=<text>`: opens Omniwidget.app, which
    /// shows the command and runs it only if the user says so, and only if the
    /// instance's current IR really has that Run action (App/RunRequest.swift).
    static func run(instance: String, command: String) -> URL? {
        var c = URLComponents()
        c.scheme = "omniwidget"
        c.host = "run"
        c.queryItems = [URLQueryItem(name: "instance", value: instance), URLQueryItem(name: "command", value: command)]
        return c.url
    }
}

/// IR actions → widget interactions. WidgetKit only runs Links and App
/// Intents: OpenUrl and Prompt become Links (no app round-trip, so they work
/// even when Omniwidget.app isn't running). Run never runs from the widget:
/// it's a Link into Omniwidget.app, which asks first. Without an instance id
/// (snapshots) Run stays inert.
func widgetActions(instance: String?) -> ActionWrapper {
    ActionWrapper { action, content in
        let url: URL? = switch action {
        case let .openUrl(s): URL(string: s)
        case let .prompt(text): ClaudeLink.prompt(text)
        case let .run(command): instance.flatMap { OmniwidgetLink.run(instance: $0, command: command) }
        }
        guard let url else { return content }
        return AnyView(Link(destination: url) { content }.buttonStyle(.plain))
    }
}

/// The instance's IR drawn to fill the frame WidgetKit gives it. WidgetKit adds
/// the content margins and the container background (see OmniwidgetEntryView).
/// Our layouts don't pad themselves in hosted mode, so the extension keeps
/// WidgetKit's content margins (no `.contentMarginsDisabled()`).
struct InstanceWidgetContent: View {
    let doc: WidgetDocument
    /// `<group>/instances/<id>.<size>.raster`: snapshots for Html/Raster nodes.
    var rasters: URL? = nil
    /// The instance id, for Run links.
    var instance: String? = nil
    /// Widget-local state values (the extension's stored ones); nil draws the defaults.
    var state: StateValues? = nil
    /// How SetState buttons are drawn: App Intent buttons in the extension;
    /// nil (snapshots) draws plain buttons.
    var stateButtons: StateButtonWrapper? = nil
    var body: some View {
        WidgetView(doc, hosted: true, state: state ?? [:])
            .environment(\.owActionWrapper, widgetActions(instance: instance))
            .environment(\.owStateButtonWrapper, stateButtons)
            .environment(\.owRasterDirectory, rasters)
    }
}
