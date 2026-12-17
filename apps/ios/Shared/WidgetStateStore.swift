// Widget-local state (docs/ir.md, "State") for the iOS WidgetKit widgets, as
// on macOS (apps/macos/Widgets/WidgetStateStore.swift). A widget can't keep
// @State between renders, so the values live in the App Group:
//   <group>/state/<key>.<family>.json   {"page": 1, "tab": "week"}
// one small file per widget ("phone/<id>" or "mac/<id>", percent-encoded) and
// family, written atomically by SetWidgetStateIntent and read by the timeline
// provider. WidgetView normalizes them against the current IR on every draw.
import Foundation
import OmniWidgetUI

enum WidgetStateStore {
    static var directory: URL? { AppGroup.container?.appendingPathComponent("state", isDirectory: true) }

    static func url(key: String, family: String) -> URL? {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        guard let safe = key.addingPercentEncoding(withAllowedCharacters: allowed),
              let family = family.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return directory?.appendingPathComponent("\(safe).\(family).json")
    }

    /// The stored values, or none (the defaults) when there are none or they don't decode.
    static func load(key: String, family: String) -> StateValues {
        guard let url = url(key: key, family: family), let data = try? Data(contentsOf: url),
              let values = try? JSONDecoder().decode(StateValues.self, from: data) else { return [:] }
        return values
    }

    /// Replaces the stored values (write to a temporary file, then rename).
    static func save(_ values: StateValues, key: String, family: String) throws {
        guard let url = url(key: key, family: family) else { throw CocoaError(.fileNoSuchFile) }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        try encoder.encode(values).write(to: url, options: .atomic)
    }
}
