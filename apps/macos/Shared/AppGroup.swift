// The App Group container shared by Omniwidget.app and its widget extension.
// The app mirrors widgetd's data dir into it (App/WidgetMirror.swift); the
// sandboxed extension can read nothing else:
//   <group>/instances.json        copy of <dataDir>/instances.json
//   <group>/instances/<id>.json   copy of each instance's encoded IR
import Foundation
import OmniWidgetUI

/// The one widget kind the extension declares.
let omniwidgetKind = "Omniwidget"

enum AppGroup {
    /// `OmniwidgetAppGroup` from Info.plist (= `$(OMNIWIDGET_APP_GROUP)`, "<TEAMID>.dev.omniwidget").
    static let id: String? = {
        guard let id = Bundle.main.object(forInfoDictionaryKey: "OmniwidgetAppGroup") as? String,
              !id.isEmpty, !id.hasPrefix(".") else { return nil }
        return id
    }()

    static var container: URL? {
        id.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    }
    static var instancesFile: URL? { container?.appendingPathComponent("instances.json") }
    static var instancesDir: URL? { container?.appendingPathComponent("instances", isDirectory: true) }
    static func json(_ id: String) -> URL? { instancesDir?.appendingPathComponent("\(id).json") }
}

/// One entry of the mirrored instances.json (only what the widget needs).
struct GroupInstance: Decodable, Hashable {
    let id: String
    let widget: String
    let size: String
}

enum GroupStore {
    static func instances() -> [GroupInstance] {
        struct File: Decodable { let instances: [GroupInstance] }
        guard let url = AppGroup.instancesFile, let data = try? Data(contentsOf: url),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return [] }
        var seen = Set<String>()
        return file.instances.filter { seen.insert($0.id).inserted }
    }

    static func document(_ id: String) -> WidgetDocument? {
        guard let url = AppGroup.json(id), let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WidgetDocument.self, from: data)
    }
}
