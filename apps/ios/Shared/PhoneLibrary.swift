// Standalone declarative widgets: HTML with <ow-data> sources, run on the
// phone by the JavaScriptCore engine (DeclarativeEngine). The app adds them
// (paste, share sheet / Open in, omniwidget://add?html=…); the app and the
// widget extension both refresh them.
import Foundation
import OmniWidgetUI

struct PhoneWidget: Codable, Hashable, Identifiable {
    let id: String
    var title: String
    /// The size the HTML asks for (`<ow-widget size>`); widgets are built in every size anyway.
    var size: String
    /// Seconds between live loads (`<ow-widget refresh>`), nil for static widgets.
    var refresh: Double?
    var sources: [EngineSource]
    var addedAt: Date
    /// The last successful live build.
    var updatedAt: Date?
    var status: [String: EngineStatus]
    var lastError: String?

    /// Whether the widget has data the phone can load.
    var isLive: Bool { sources.contains { $0.available } }
    /// Whether it needs a build after adding: live data, or sources that need a Mac (the "unavailable" view).
    var needsBuild: Bool { !sources.isEmpty }
}

enum PhoneLibrary {
    /// The sizes built for the system families (small, medium, large).
    static let sizes = ["small", "medium", "large"]
    /// WidgetKit allows a few dozen reloads a day; never refresh more often than this.
    static let minimumRefresh: TimeInterval = 15 * 60

    static var indexFile: URL? { AppGroup.url("phone/widgets.json") }
    static func sourceFile(_ id: String) -> URL? { isSafeId(id) ? AppGroup.url("phone/sources/\(id).html") : nil }
    static func irFile(_ id: String, _ size: String) -> URL? {
        isSafeId(id) && sizes.contains(size) ? AppGroup.url("phone/ir/\(id)-\(size).json") : nil
    }

    static func list() -> [PhoneWidget] {
        guard let url = indexFile, let data = try? Data(contentsOf: url) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return ((try? decoder.decode([PhoneWidget].self, from: data)) ?? []).filter { isSafeId($0.id) }
    }

    static func save(_ widgets: [PhoneWidget]) throws {
        guard let url = indexFile else { throw StoreError.noContainer }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try writeAtomically(try encoder.encode(widgets), to: url)
    }

    static func widget(_ id: String) -> PhoneWidget? { list().first { $0.id == id } }

    static func html(_ id: String) -> String? {
        sourceFile(id).flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    static func document(_ id: String, size: String) -> WidgetDocument? {
        let order = [size] + sizes.filter { $0 != size }
        for s in order {
            if let url = irFile(id, s), let data = try? Data(contentsOf: url),
               let doc = try? JSONDecoder().decode(WidgetDocument.self, from: data) { return doc }
        }
        return nil
    }

    /// Adds a widget from its HTML: reads it, stores it, and renders its sample
    /// data right away so the widget has something to show before the first load.
    @discardableResult
    static func add(html: String, engine: DeclarativeEngine, id requested: String? = nil) throws -> PhoneWidget {
        let info = try engine.inspect(html)
        guard info.title.isEmpty == false || html.contains("<ow-widget") else {
            throw EngineError.build("This doesn't look like an omniwidget widget (no <ow-widget>).")
        }
        let id = requested.flatMap { isSafeId($0) ? $0 : nil } ?? newId(info.title)
        guard let src = sourceFile(id) else { throw StoreError.noContainer }
        try writeAtomically(Data(html.utf8), to: src)
        for size in sizes {
            if let url = irFile(id, size) { try writeAtomically(try engine.preview(html, id: id, size: size), to: url) }
        }
        let widget = PhoneWidget(
            id: id, title: info.title.isEmpty ? "Widget" : info.title, size: info.size, refresh: info.refresh,
            sources: info.sources, addedAt: Date(), updatedAt: nil, status: [:], lastError: nil)
        try save(list().filter { $0.id != id } + [widget])
        return widget
    }

    static func remove(_ id: String) throws {
        try save(list().filter { $0.id != id })
        if let src = sourceFile(id) { try? FileManager.default.removeItem(at: src) }
        for size in sizes { if let url = irFile(id, size) { try? FileManager.default.removeItem(at: url) } }
    }

    /// Loads the widget's http sources and rewrites its IR for every size. On
    /// failure the last good IR stays and the error is recorded.
    @discardableResult
    static func refresh(_ id: String, engine: DeclarativeEngine, timeout: TimeInterval = 30) async throws -> PhoneWidget {
        guard var widget = widget(id), let html = html(id) else { throw StoreError.notFound(id) }
        do {
            let built = try await engine.build(html, id: id, sizes: sizes, timeout: timeout)
            for (size, data) in built.widgets {
                if let url = irFile(id, size) { try writeAtomically(data, to: url) }
            }
            widget.title = built.title.isEmpty ? widget.title : built.title
            widget.refresh = built.refresh
            widget.status = built.status
            widget.updatedAt = Date()
            widget.lastError = nil
        } catch {
            widget.lastError = String(describing: error)
        }
        // Re-read: the app and the extension may both be writing.
        try save(list().map { $0.id == id ? widget : $0 })
        if let message = widget.lastError { throw EngineError.build(message) }
        return widget
    }

    static func isStale(_ w: PhoneWidget, now: Date = Date()) -> Bool {
        guard w.isLive else { return false }
        guard let updated = w.updatedAt else { return true }
        return now.timeIntervalSince(updated) >= max(w.refresh ?? 1800, minimumRefresh)
    }

    /// Refreshes every stale (or, with `force`, every live) widget; returns how many succeeded.
    static func refreshAll(engine: DeclarativeEngine, force: Bool = false) async -> Int {
        var ok = 0
        for w in list() where force ? w.isLive : isStale(w) {
            if (try? await refresh(w.id, engine: engine)) != nil { ok += 1 }
        }
        return ok
    }

    static func newId(_ title: String) -> String {
        let slug = title.lowercased().unicodeScalars
            .map { CharacterSet.alphanumerics.contains($0) && $0.isASCII ? Character($0) : "-" }
            .reduce(into: "") { s, c in if !(c == "-" && s.last == "-") { s.append(c) } }
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            .prefix(32)
        let suffix = String((0..<4).map { _ in "abcdefghijklmnopqrstuvwxyz0123456789".randomElement()! })
        return "\(slug.isEmpty ? "widget" : String(slug))-\(suffix)"
    }
}
