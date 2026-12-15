// What one panel shows: the native SwiftUI renderer (OmniWidgetUI.WidgetView)
// or, for widgets with Html nodes, the web renderer's page in a WKWebView.
import OmniWidgetUI
import SwiftUI
import WebKit

/// One instance's live state, reloaded when widgetd rewrites its files.
@MainActor
final class InstanceModel: ObservableObject, Identifiable {
    @Published var config: InstanceConfig
    @Published private(set) var doc: WidgetDocument?
    /// Bumped whenever the files change, so web tiles reload.
    @Published private(set) var version = 0
    private var lastData: Data?

    nonisolated var id: String { idValue }
    private nonisolated let idValue: String

    init(_ config: InstanceConfig) {
        self.config = config
        self.idValue = config.id
        reload()
    }

    var title: String { doc?.title ?? config.widget }

    /// New raster PNGs: redraw (native tiles read them while drawing).
    func rastersChanged() { version += 1 }
    var web: Bool { usesWeb(config, doc) }

    func reload() {
        guard let data = try? Data(contentsOf: DataDir.json(config.id)) else { return }
        guard data != lastData else { return }
        lastData = data
        do {
            doc = try JSONDecoder().decode(WidgetDocument.self, from: data)
            version += 1
        } catch {
            // Keep showing the last good widget.
            NSLog("omniwidget: \(config.id).json: \(error)")
        }
    }
}

struct TileView: View {
    @ObservedObject var model: InstanceModel

    var body: some View {
        let size = pointSize(model.config.size)
        Group {
            if let doc = model.doc {
                if model.web {
                    WebTile(url: DataDir.html(model.config.id), version: model.version)
                        .frame(width: size.width, height: size.height)
                        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                } else {
                    WidgetView(doc)
                        .environment(\.owRasterDirectory, doc.rasterDirectory(instance: model.config.id))
                        .id(model.version)
                }
            } else {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(.regularMaterial)
                    .overlay(
                        VStack(spacing: 4) {
                            Text(model.config.widget).font(.headline)
                            Text("Waiting for widgetd…").font(.caption).foregroundStyle(.secondary)
                        }
                    )
                    .frame(width: size.width, height: size.height)
            }
        }
        .frame(width: size.width, height: size.height)
    }
}

/// A transparent web view showing `<id>.html`; reloads when `version` changes.
struct WebTile: NSViewRepresentable {
    let url: URL
    let version: Int

    final class Coordinator { var loaded = -1 }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = .clear
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        guard context.coordinator.loaded != version else { return }
        context.coordinator.loaded = version
        view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }
}
