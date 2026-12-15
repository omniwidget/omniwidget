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

/// IR actions → widget interactions. WidgetKit only runs Links and App
/// Intents: OpenUrl and Prompt become Links (no app round-trip, so they work
/// even when Omniwidget.app isn't running); Run has no widget equivalent and
/// stays inert.
let widgetActions = ActionWrapper { action, content in
    let url: URL? = switch action {
    case let .openUrl(s): URL(string: s)
    case let .prompt(text): ClaudeLink.prompt(text)
    case .run: nil
    }
    guard let url else { return content }
    return AnyView(Link(destination: url) { content }.buttonStyle(.plain))
}

/// The instance's IR drawn to fill the frame WidgetKit gives it. WidgetKit adds
/// the content margins and the container background (see OmniwidgetEntryView).
struct InstanceWidgetContent: View {
    let doc: WidgetDocument
    /// `<group>/instances/<id>.<size>.raster`: snapshots for Html/Raster nodes.
    var rasters: URL? = nil
    var body: some View {
        WidgetView(doc, hosted: true)
            .environment(\.owActionWrapper, widgetActions)
            .environment(\.owRasterDirectory, rasters)
    }
}
