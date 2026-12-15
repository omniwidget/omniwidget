// The App Group container shared by Omniwidget for iOS and its widget
// extension. Two kinds of widgets live there:
//
//   mac/instances.json            synced from widgetd on a Mac (SyncClient.swift)
//   mac/instances/<id>.json       their IR, as widgetd built it
//   mac/sync.json                 when and from where the last sync came
//
//   phone/widgets.json            standalone declarative widgets (PhoneLibrary)
//   phone/sources/<id>.html       their HTML, run on the phone by the JSC engine
//   phone/ir/<id>-<size>.json     their latest IR, one per size (small, medium, large)
import Foundation
import OmniWidgetUI

/// The one widget kind the extension declares.
let omniwidgetKind = "Omniwidget"

enum AppGroup {
    /// `OmniwidgetAppGroup` from Info.plist (= `$(OMNIWIDGET_APP_GROUP)`).
    static let id: String? = {
        guard let id = Bundle.main.object(forInfoDictionaryKey: "OmniwidgetAppGroup") as? String,
              !id.isEmpty, !id.hasPrefix("$") else { return nil }
        return id
    }()

    static var container: URL? {
        id.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    }

    /// Shared preferences (the pairing's host and port; never the token, which is in the Keychain).
    static var defaults: UserDefaults { id.flatMap { UserDefaults(suiteName: $0) } ?? .standard }

    static func url(_ path: String) -> URL? { container?.appendingPathComponent(path) }
}

enum Origin: String, Codable, Hashable, Sendable {
    /// Built by widgetd on a paired Mac and synced.
    case mac
    /// Declarative HTML run on the phone.
    case phone
}

/// One widget either kind of store can show. `key` is what the widget's
/// configuration stores: "mac/<id>" or "phone/<id>".
struct WidgetRef: Hashable, Codable, Identifiable, Sendable {
    let origin: Origin
    let id: String
    let title: String
    let size: String

    var key: String { "\(origin.rawValue)/\(id)" }
    var identifier: String { key }

    static func parse(_ key: String) -> (Origin, String)? {
        let parts = key.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2, let origin = Origin(rawValue: parts[0]) else { return nil }
        return (origin, parts[1])
    }
}

/// File names must stay inside their folder.
func isSafeId(_ id: String) -> Bool {
    !id.isEmpty && id.count <= 128 && id.first != "." &&
        id.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || "._-".unicodeScalars.contains($0) } &&
        id.unicodeScalars.allSatisfy(\.isASCII)
}

func writeAtomically(_ data: Data, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url, options: .atomic)
}

// MARK: Mac (synced)

/// One entry of the Mac's instances.json (only what the phone needs).
struct MacInstance: Codable, Hashable {
    let id: String
    let widget: String
    let size: String
}

struct MacSyncInfo: Codable {
    var lastSync: Date?
    var name: String?
    var error: String?
}

enum MacStore {
    static var instancesFile: URL? { AppGroup.url("mac/instances.json") }
    static var instancesDir: URL? { AppGroup.url("mac/instances") }
    static var infoFile: URL? { AppGroup.url("mac/sync.json") }
    static func json(_ id: String) -> URL? { isSafeId(id) ? instancesDir?.appendingPathComponent("\(id).json") : nil }

    static func instances() -> [MacInstance] {
        struct File: Decodable { let instances: [MacInstance] }
        guard let url = instancesFile, let data = try? Data(contentsOf: url),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return [] }
        var seen = Set<String>()
        return file.instances.filter { isSafeId($0.id) && seen.insert($0.id).inserted }
    }

    static func document(_ id: String) -> WidgetDocument? {
        guard let url = json(id), let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WidgetDocument.self, from: data)
    }

    static var info: MacSyncInfo {
        get {
            guard let url = infoFile, let data = try? Data(contentsOf: url) else { return MacSyncInfo() }
            return (try? JSONDecoder().decode(MacSyncInfo.self, from: data)) ?? MacSyncInfo()
        }
        set {
            guard let url = infoFile, let data = try? JSONEncoder().encode(newValue) else { return }
            try? writeAtomically(data, to: url)
        }
    }

    /// Replaces the mirror with a snapshot from the Mac: writes changed files, removes ones the Mac no longer has.
    static func apply(instancesJson: Data, documents: [String: Data]) throws {
        guard let instancesFile, let dir = instancesDir else { throw StoreError.noContainer }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var keep = Set<String>()
        for (id, data) in documents where isSafeId(id) {
            guard (try? JSONDecoder().decode(WidgetDocument.self, from: data)) != nil else { continue }
            let url = dir.appendingPathComponent("\(id).json")
            keep.insert(url.lastPathComponent)
            if (try? Data(contentsOf: url)) != data { try writeAtomically(data, to: url) }
        }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where !keep.contains(name) {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
        }
        try writeAtomically(instancesJson, to: instancesFile)
    }

    static func clear() {
        if let dir = AppGroup.url("mac") { try? FileManager.default.removeItem(at: dir) }
    }
}

enum StoreError: Error, CustomStringConvertible {
    case noContainer
    case notFound(String)
    var description: String {
        switch self {
        case .noContainer: "No App Group container (check the app's entitlements)"
        case let .notFound(id): "No widget \(id)"
        }
    }
}

// MARK: Everything a widget can show

enum Store {
    /// Phone widgets first, then the Mac's.
    static func refs() -> [WidgetRef] {
        let phone = PhoneLibrary.list().map { WidgetRef(origin: .phone, id: $0.id, title: $0.title, size: $0.size) }
        let mac = MacStore.instances().map { i in
            WidgetRef(origin: .mac, id: i.id, title: MacStore.document(i.id)?.title ?? i.widget, size: i.size)
        }
        return phone + mac
    }

    static func ref(_ key: String) -> WidgetRef? { refs().first { $0.key == key } }

    /// The IR to draw for a widget at a size. Phone widgets are built per size;
    /// Mac instances have the one size widgetd built.
    static func document(_ key: String, size: String) -> WidgetDocument? {
        guard let (origin, id) = WidgetRef.parse(key) else { return nil }
        switch origin {
        case .mac: return MacStore.document(id)
        case .phone: return PhoneLibrary.document(id, size: size)
        }
    }
}
