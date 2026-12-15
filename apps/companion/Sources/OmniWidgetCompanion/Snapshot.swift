// --snapshot <dir>: render every instance to <dir>/<id>.png (native tiles via
// ImageRenderer, web tiles via an offscreen WKWebView) plus desktop.png, the
// visible instances laid out at their saved positions. Then exit. Rasterizes
// stale Html/Raster nodes first, as the running app does.
import AppKit
import OmniWidgetUI
import SwiftUI
import WebKit

@MainActor
enum Snapshot {
    static func run(to dir: URL, scale: CGFloat = 2) async -> Int32 {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let file = InstancesFile.load() else {
            FileHandle.standardError.write("no readable \(DataDir.instancesFile.path); run widgetd first\n".data(using: .utf8)!)
            return 1
        }
        let rasters = await Rasterizer.shared.runAll()
        if rasters > 0 { print("rasterized \(rasters) node(s)") }
        var tiles: [(config: InstanceConfig, image: NSImage)] = []
        var failures = 0
        for config in file.instances {
            guard let data = try? Data(contentsOf: DataDir.json(config.id)),
                  let doc = try? JSONDecoder().decode(WidgetDocument.self, from: data) else {
                print("skip \(config.id): no widget JSON yet")
                failures += 1
                continue
            }
            let web = usesWeb(config, doc)
            let image: NSImage? = web
                ? await webImage(DataDir.html(config.id), size: pointSize(config.size))
                : nativeImage(doc, rasters: doc.rasterDirectory(instance: config.id), scale: scale)
            guard let image, let png = pngData(image) else {
                print("fail \(config.id): couldn't render")
                failures += 1
                continue
            }
            let out = dir.appendingPathComponent("\(config.id).png")
            try? png.write(to: out)
            print("\(config.id): \(web ? "web" : "native") \(config.size) → \(out.path)")
            tiles.append((config, image))
        }

        // The desktop layout, as the panels would sit.
        let visible = tiles.filter { $0.config.hidden != true }
        let frames = visible.enumerated().map { i, t in
            let p = t.config.position ?? Position(x: Double(40 + i * 24), y: Double(60 + i * 24))
            return CGRect(origin: CGPoint(x: p.x, y: p.y), size: pointSize(t.config.size))
        }
        if let bounds = frames.reduce(nil, { (acc: CGRect?, f) in acc?.union(f) ?? f }) {
            let canvas = ZStack(alignment: .topLeading) {
                Color(red: 0.16, green: 0.2, blue: 0.27)
                ForEach(Array(visible.enumerated()), id: \.offset) { i, t in
                    Image(nsImage: t.image).resizable()
                        .frame(width: frames[i].width, height: frames[i].height)
                        .shadow(color: .black.opacity(0.3), radius: 10, y: 4)
                        .offset(x: frames[i].minX - bounds.minX + 24, y: frames[i].minY - bounds.minY + 24)
                }
            }
            .frame(width: bounds.width + 48, height: bounds.height + 48)
            let renderer = ImageRenderer(content: canvas)
            renderer.scale = scale
            if let cg = renderer.cgImage, let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]) {
                let out = dir.appendingPathComponent("desktop.png")
                try? png.write(to: out)
                print("desktop → \(out.path)")
            }
        }
        return failures == 0 ? 0 : 1
    }

    static func nativeImage(_ doc: WidgetDocument, rasters: URL?, scale: CGFloat) -> NSImage? {
        let renderer = ImageRenderer(content: WidgetView(doc).environment(\.owRasterDirectory, rasters))
        renderer.scale = scale
        guard let cg = renderer.cgImage else { return nil }
        return NSImage(cgImage: cg, size: pointSize(doc.size))
    }

    static func pngData(_ image: NSImage) -> Data? {
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        return NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
    }

    final class LoadWaiter: NSObject, WKNavigationDelegate {
        var continuation: CheckedContinuation<Bool, Never>?
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(true) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(false) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(false) }
        func finish(_ ok: Bool) { continuation?.resume(returning: ok); continuation = nil }
    }

    /// Loads the web tile in a web view inside an offscreen window and snapshots it.
    static func webImage(_ url: URL, size: CGSize) async -> NSImage? {
        let window = NSWindow(contentRect: NSRect(x: -10_000, y: -10_000, width: size.width, height: size.height),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.backgroundColor = .clear
        window.isOpaque = false
        let view = WKWebView(frame: NSRect(origin: .zero, size: size))
        view.setValue(false, forKey: "drawsBackground")
        window.contentView = view
        window.orderBack(nil)
        defer { window.close() }
        let waiter = LoadWaiter()
        view.navigationDelegate = waiter
        let ok = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            waiter.continuation = c
            view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        guard ok else { return nil }
        try? await Task.sleep(nanoseconds: 150_000_000)
        let config = WKSnapshotConfiguration()
        config.rect = NSRect(origin: .zero, size: size)
        return try? await view.takeSnapshot(configuration: config)
    }
}
