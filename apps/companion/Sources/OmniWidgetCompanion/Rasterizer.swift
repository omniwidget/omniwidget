// Raster snapshots (fidelity level 3). widgetd writes a page for every node
// a native surface can't draw (`Html`, or a `Raster` node's content):
//
//   <dataDir>/instances/<id>.<size>.raster/<path>.html
//
// This renders each page in an offscreen WKWebView, snapshots the
// `.ow-widget` element at 2x and writes `<path>.png` beside it. OmniWidgetUI
// draws a node from `<path>.png` (at half its pixel size) when the host sets
// `owRasterDirectory`; WidgetKit gets the PNGs through the App Group mirror.
// A PNG is redone when its page is newer; PNGs without a page are removed.
import AppKit
import WebKit

@MainActor
final class Rasterizer {
    static let shared = Rasterizer()

    private var running = false
    private var again = false
    private var webView: WKWebView?
    private var window: NSWindow?
    private let waiter = PageLoadWaiter()
    /// Called after a pass that wrote PNGs (tiles redraw, the mirror copies).
    var onChange: [() -> Void] = []

    /// False while another process (Omniwidget's background agent) makes the
    /// PNGs, so two hosts don't both write them. `runAll` still works.
    var isEnabled = true

    /// Rasterizes whatever is stale, coalescing calls made while a pass runs.
    func schedule() {
        guard isEnabled else { return }
        if running { again = true; return }
        Task { @MainActor in _ = await runAll() }
    }

    /// One pass (repeated while `schedule` was called during it). Returns the PNGs written.
    func runAll() async -> Int {
        if running { again = true; return 0 }
        running = true
        defer { running = false; teardown() }
        var written = 0
        repeat {
            again = false
            for job in Self.staleJobs() {
                if await render(job.html, to: job.png) { written += 1 } else {
                    NSLog("omniwidget: couldn't rasterize \(job.html.path)")
                }
            }
        } while again
        if written > 0 { onChange.forEach { $0() } }
        return written
    }

    struct Job { let html: URL; let png: URL }

    /// Pages without an up-to-date PNG, under every `*.raster` directory. Removes orphaned PNGs.
    static func staleJobs(in instancesDir: URL = DataDir.instancesDir) -> [Job] {
        let fm = FileManager.default
        var jobs: [Job] = []
        let dirs = ((try? fm.contentsOfDirectory(at: instancesDir, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "raster" }
        for dir in dirs {
            let files = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
            let pages = Set(files.filter { $0.pathExtension == "html" }.map { $0.deletingPathExtension().lastPathComponent })
            for png in files where png.pathExtension == "png" && !pages.contains(png.deletingPathExtension().lastPathComponent) {
                try? fm.removeItem(at: png)
            }
            for html in files where html.pathExtension == "html" {
                let png = html.deletingPathExtension().appendingPathExtension("png")
                if let page = modified(html), let image = modified(png), image >= page { continue }
                jobs.append(Job(html: html, png: png))
            }
        }
        return jobs.sorted { $0.html.path < $1.html.path }
    }

    private static func modified(_ url: URL) -> Date? {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
    }

    // MARK: Rendering

    /// Pages are at most a widget's content box (≤ 540 × 382 pt), so this always fits.
    static let viewport = CGSize(width: 600, height: 420)

    private func view() -> WKWebView {
        if let webView { return webView }
        let window = NSWindow(contentRect: NSRect(x: -10_000, y: -10_000, width: Self.viewport.width, height: Self.viewport.height),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.backgroundColor = .clear
        window.isOpaque = false
        let view = WKWebView(frame: NSRect(origin: .zero, size: Self.viewport))
        view.setValue(false, forKey: "drawsBackground")
        view.navigationDelegate = waiter
        window.contentView = view
        window.orderBack(nil)
        self.window = window
        self.webView = view
        return view
    }

    private func teardown() {
        window?.close()
        window = nil
        webView = nil
    }

    /// Loads one page, measures `.ow-widget` and writes it as a 2x PNG.
    func render(_ html: URL, to png: URL) async -> Bool {
        let view = view()
        let loaded = await waiter.load { view.loadFileURL(html, allowingReadAccessTo: html.deletingLastPathComponent()) }
        guard loaded else { return false }
        let measured = try? await view.callAsyncJavaScript("""
            if (document.fonts) await document.fonts.ready;
            const el = document.querySelector('.ow-widget');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return [r.x, r.y, r.width, r.height];
            """, contentWorld: .page)
        guard let box = measured as? [NSNumber], box.count == 4 else { return false }
        let rect = NSRect(x: box[0].doubleValue, y: box[1].doubleValue,
                          width: ceil(box[2].doubleValue), height: ceil(box[3].doubleValue))
        guard rect.width >= 1, rect.height >= 1 else { return false }
        let config = WKSnapshotConfiguration()
        config.rect = rect
        guard let image = try? await view.takeSnapshot(configuration: config),
              let data = Self.png(image, points: rect.size, scale: 2) else { return false }
        do { try data.write(to: png, options: .atomic) } catch { return false }
        return true
    }

    /// Redraws `image` into a bitmap of exactly `points × scale` pixels, so
    /// PNGs are 2x whatever the display's backing scale.
    static func png(_ image: NSImage, points: CGSize, scale: CGFloat) -> Data? {
        let w = Int((points.width * scale).rounded()), h = Int((points.height * scale).rounded())
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8,
                                         samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                         colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        rep.size = points
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSGraphicsContext.current?.imageInterpolation = .high
        image.draw(in: NSRect(origin: .zero, size: points))
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])
    }
}

/// Turns a WKWebView navigation into an async result.
final class PageLoadWaiter: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Bool, Never>?

    @MainActor
    func load(_ start: () -> Void) async -> Bool {
        await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            continuation = c
            start()
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(true) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(false) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(false) }
    private func finish(_ ok: Bool) { continuation?.resume(returning: ok); continuation = nil }
}
