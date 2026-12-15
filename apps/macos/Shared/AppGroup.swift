// The App Group container shared by Omniwidget.app and its widget extension.
// The app mirrors widgetd's data dir into it (App/WidgetMirror.swift); the
// sandboxed extension can read nothing else:
//   <group>/instances.json        copy of <dataDir>/instances.json
//   <group>/instances/<id>.json   copy of each instance's encoded IR (its own size)
//   <group>/instances/<id>.<size>.json            the instance in every size its source has
//   <group>/instances/<id>.<size>.raster/<path>.png   raster snapshots of Html/Raster nodes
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

    /// `OMNIWIDGET_APP_GROUP_DIR` stands in for the container in tests of the
    /// app and the agent (so they don't touch the real widgets' copy).
    static var container: URL? {
        if let dir = ProcessInfo.processInfo.environment["OMNIWIDGET_APP_GROUP_DIR"], !dir.isEmpty {
            return URL(fileURLWithPath: (dir as NSString).expandingTildeInPath, isDirectory: true)
        }
        return id.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    }
    static var instancesFile: URL? { container?.appendingPathComponent("instances.json") }
    static var instancesDir: URL? { container?.appendingPathComponent("instances", isDirectory: true) }
    static func json(_ id: String) -> URL? { instancesDir?.appendingPathComponent("\(id).json") }
    static func json(_ id: String, size: String) -> URL? { instancesDir?.appendingPathComponent("\(id).\(size).json") }
    static func raster(_ id: String, size: String) -> URL? {
        instancesDir?.appendingPathComponent("\(id).\(size).raster", isDirectory: true)
    }
}

/// The widgetd size drawn in each WidgetKit family. Extra large has no
/// layout of its own: it gets the large one.
func widgetSize(forFamily family: String) -> String? {
    switch family {
    case "systemSmall": "small"
    case "systemMedium": "medium"
    case "systemLarge", "systemExtraLarge": "large"
    default: nil
    }
}

/// An instance's IR for one family, and where its raster snapshots are.
struct FamilyDocument {
    let doc: WidgetDocument
    let rasters: URL?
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

    /// The layout widgetd built for the family's size (`<id>.<size>.json`),
    /// else the instance's own (`<id>.json`), which is then stretched or clipped.
    static func document(_ id: String, family: String) -> FamilyDocument? {
        if let size = widgetSize(forFamily: family), let url = AppGroup.json(id, size: size),
           let data = try? Data(contentsOf: url), let doc = try? JSONDecoder().decode(WidgetDocument.self, from: data) {
            return FamilyDocument(doc: doc, rasters: AppGroup.raster(id, size: doc.size))
        }
        return document(id).map { FamilyDocument(doc: $0, rasters: AppGroup.raster(id, size: $0.size)) }
    }
}
