// Widget-local state (docs/ir.md, "State") for WidgetKit widgets. A widget
// can't keep @State between renders, so the values live in the App Group:
//   <group>/state/<instance>.<family>.json   {"page": 1, "tab": "week"}
// one small file per instance and family (each family draws its own layout,
// e.g. a different page size), written atomically by SetWidgetStateIntent and
// read by the timeline provider. WidgetView normalizes them against the
// current IR on every draw, so a refresh that changes the variables can't
// leave a widget in an invalid state. The app's mirror only touches
// `instances/`, so these files survive it.
import Foundation
import OmniWidgetUI

enum WidgetStateStore {
    static var directory: URL? { AppGroup.container?.appendingPathComponent("state", isDirectory: true) }

    static func url(instance: String, family: String) -> URL? {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        guard let safe = instance.addingPercentEncoding(withAllowedCharacters: allowed),
              let family = family.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return directory?.appendingPathComponent("\(safe).\(family).json")
    }

    /// The stored values, or none (the defaults) when there are none or they don't decode.
    static func load(instance: String, family: String) -> StateValues {
        guard let url = url(instance: instance, family: family), let data = try? Data(contentsOf: url),
              let values = try? JSONDecoder().decode(StateValues.self, from: data) else { return [:] }
        return values
    }

    /// Replaces the stored values (write to a temporary file, then rename).
    static func save(_ values: StateValues, instance: String, family: String) throws {
        guard let url = url(instance: instance, family: family) else { throw CocoaError(.fileNoSuchFile) }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        try encoder.encode(values).write(to: url, options: .atomic)
    }
}
