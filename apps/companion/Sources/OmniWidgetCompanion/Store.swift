// The data dir shared with widgetd:
//   <dataDir>/instances.json        which widgets exist (widgetd reads, we write position/hidden/panelLevel)
//   <dataDir>/instances/<id>.json   encoded IR for each instance, written by widgetd
//   <dataDir>/instances/<id>.html   the same widget through the web renderer
import Foundation
import OmniWidgetUI

enum DataDir {
    /// `OMNIWIDGET_DATA_DIR`, else `~/Library/Application Support/omniwidget` (same rule as widgetd).
    static var url: URL {
        if let env = ProcessInfo.processInfo.environment["OMNIWIDGET_DATA_DIR"], !env.isEmpty {
            return URL(fileURLWithPath: (env as NSString).expandingTildeInPath, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/omniwidget", isDirectory: true)
    }
    static var instancesFile: URL { url.appendingPathComponent("instances.json") }
    static var instancesDir: URL { url.appendingPathComponent("instances", isDirectory: true) }
    static func json(_ id: String) -> URL { instancesDir.appendingPathComponent("\(id).json") }
    static func html(_ id: String) -> URL { instancesDir.appendingPathComponent("\(id).html") }
}

enum PanelLevel: String { case desktop, floating }

struct Position: Codable, Equatable { var x: Double; var y: Double }

/// One entry of `instances.json`. Only the fields the app needs; everything
/// else in the file is preserved when we write back.
struct InstanceConfig: Decodable, Equatable, Identifiable {
    let id: String
    let widget: String
    let size: String
    var position: Position?
    var hidden: Bool?
    /// auto (native unless the widget has Html nodes), native or web.
    var renderer: String?
}

struct InstancesFile: Decodable {
    var panelLevel: String?
    var instances: [InstanceConfig]

    static func load() -> InstancesFile? {
        guard let data = try? Data(contentsOf: DataDir.instancesFile) else { return nil }
        do { return try JSONDecoder().decode(InstancesFile.self, from: data) } catch {
            NSLog("omniwidget: can't read instances.json: \(error)")
            return nil
        }
    }

    /// Edits the raw JSON so keys the app doesn't know about (settings, …) survive.
    static func update(_ edit: (inout [String: Any]) -> Void) {
        guard let data = try? Data(contentsOf: DataDir.instancesFile),
              var root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        edit(&root)
        guard let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        else { return }
        try? out.write(to: DataDir.instancesFile, options: .atomic)
    }

    static func updateInstance(_ id: String, _ edit: @escaping (inout [String: Any]) -> Void) {
        update { root in
            guard var list = root["instances"] as? [[String: Any]] else { return }
            for i in list.indices where list[i]["id"] as? String == id { edit(&list[i]) }
            root["instances"] = list
        }
    }
}

extension Node {
    var containsHtml: Bool {
        switch self {
        case .html: true
        case let .raster(inner): inner.containsHtml
        case let .stack(_, _, _, _, children): children.contains { $0.containsHtml }
        default: false
        }
    }
}

/// Whether an instance should be drawn as a web tile.
func usesWeb(_ config: InstanceConfig, _ doc: WidgetDocument?) -> Bool {
    switch config.renderer {
    case "web": true
    case "native": false
    default: doc?.root.containsHtml ?? false
    }
}

func pointSize(_ size: String) -> CGSize { widgetSizes[size] ?? widgetSizes["medium"]! }
