// The Settings window (menu bar → Settings…): every instance with its size,
// renderer, visibility, position and the widget's own settings, drawn from
// the settings Schema widgetd exports in sources.json; and the approvals pane
// (Approvals.swift). Every edit goes to instances.json under its lock.
import AppKit
import SwiftUI

@MainActor
final class SettingsModel: ObservableObject {
    static let shared = SettingsModel()

    @Published private(set) var instances: [JSONObject] = []
    @Published private(set) var sources: [String: SourceInfo] = [:]
    @Published private(set) var pending: [PendingRequest] = []
    @Published private(set) var approvals: [ApprovalRecord] = []
    @Published var selection: String?
    @Published var message: String?
    private var watchers: [PathWatcher] = []

    func start() {
        guard watchers.isEmpty else { return }
        reload()
        // Every file here is replaced atomically, which changes the directory.
        watchers = [PathWatcher(DataDir.url) { [weak self] in self?.reload() }]
    }

    func reload() {
        instances = (readJSONObject(DataDir.instancesFile)?["instances"] as? [JSONObject]) ?? []
        sources = SourceInfo.loadAll()
        pending = PendingRequest.load()
        approvals = ApprovalRecord.load()
        if selection == nil || !instances.contains(where: { $0["id"] as? String == selection }) {
            selection = instances.first?["id"] as? String
        }
    }

    func instance(_ id: String) -> JSONObject? { instances.first { $0["id"] as? String == id } }

    /// Edits one instance in instances.json (locked read-modify-write) and reloads.
    func edit(_ id: String, _ change: @escaping (inout JSONObject) -> Void) {
        if !InstancesFile.updateInstance(id, change) {
            message = "Couldn't save: instances.json is locked or unreadable. Try again."
        }
        reload()
    }

    /// Merges one setting into the instance's `settings`; `nil` removes the override.
    func setSetting(_ id: String, key: String, value: Any?) {
        edit(id) { entry in
            var settings = entry["settings"] as? JSONObject ?? [:]
            if let value { settings[key] = value } else { settings.removeValue(forKey: key) }
            if settings.isEmpty { entry.removeValue(forKey: "settings") } else { entry["settings"] = settings }
        }
    }
}

final class SettingsWindow {
    @MainActor private static var window: NSWindow?

    @MainActor
    static func show(tab: SettingsTab = .widgets) {
        SettingsModel.shared.start()
        SettingsModel.shared.reload()
        SettingsTabState.shared.tab = tab
        if window == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 520),
                             styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
            w.title = "omniwidget Settings"
            w.isReleasedWhenClosed = false
            w.contentView = NSHostingView(rootView: SettingsRoot(model: .shared, tabs: .shared))
            w.center()
            window = w
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        if let n = window?.windowNumber { NSLog("omniwidget: settings window \(n)") }
    }
}

enum SettingsTab: Hashable { case widgets, approvals, extra(String) }

/// Tabs a host adds after Widgets and Approvals (Omniwidget.app: Background).
struct SettingsExtraTab {
    let id: String
    let title: String
    let view: @MainActor () -> AnyView
}

@MainActor
enum SettingsExtras {
    static var tabs: [SettingsExtraTab] = []
}

@MainActor
final class SettingsTabState: ObservableObject {
    static let shared = SettingsTabState()
    @Published var tab: SettingsTab = .widgets
}

struct SettingsRoot: View {
    @ObservedObject var model: SettingsModel
    @ObservedObject var tabs: SettingsTabState

    var body: some View {
        VStack(spacing: 0) {
            if let message = model.message {
                HStack {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text(message).font(.callout)
                    Spacer()
                    Button("Dismiss") { model.message = nil }
                }
                .padding(8)
                .background(.orange.opacity(0.12))
            }
            TabView(selection: $tabs.tab) {
                InstancesPane(model: model).tabItem { Text("Widgets") }.tag(SettingsTab.widgets)
                ApprovalsPane(model: model)
                    .tabItem { Text(model.pending.isEmpty ? "Approvals" : "Approvals (\(model.pending.count))") }
                    .tag(SettingsTab.approvals)
                ForEach(SettingsExtras.tabs, id: \.id) { extra in
                    extra.view().tabItem { Text(extra.title) }.tag(SettingsTab.extra(extra.id))
                }
            }
            .padding(12)
        }
        .frame(minWidth: 680, minHeight: 440)
    }
}

// MARK: Instances

struct InstancesPane: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        if model.instances.isEmpty {
            Text("No instances yet. Start widgetd, or add some to instances.json.")
                .foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            HSplitView {
                List(selection: $model.selection) {
                    ForEach(model.instances.compactMap { $0["id"] as? String }, id: \.self) { id in
                        let entry = model.instance(id) ?? [:]
                        VStack(alignment: .leading, spacing: 2) {
                            Text(id).font(.headline)
                            Text("\(model.sources[entry["widget"] as? String ?? ""]?.title ?? entry["widget"] as? String ?? "?") · \(entry["size"] as? String ?? "")\(entry["hidden"] as? Bool == true ? " · hidden" : "")")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        .tag(id)
                    }
                }
                .frame(minWidth: 180, idealWidth: 200, maxWidth: 260)
                Group {
                    if let id = model.selection, let entry = model.instance(id) {
                        InstanceForm(model: model, id: id, entry: entry).id(id)
                    } else {
                        Text("Choose a widget").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
                .frame(minWidth: 380, maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }
}

struct InstanceForm: View {
    @ObservedObject var model: SettingsModel
    let id: String
    let entry: JSONObject

    var widgetId: String { entry["widget"] as? String ?? "" }
    var source: SourceInfo? { model.sources[widgetId] }

    var body: some View {
        Form {
            Section {
                LabeledContent("Widget", value: source.map { "\($0.title) (\($0.id))" } ?? widgetId)
                if source == nil {
                    Text("widgetd hasn't listed this widget in sources.json (is widgetd running?)")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Picker("Size", selection: binding("size", default: "medium")) {
                    ForEach(source?.sizes ?? ["small", "medium", "large", "wide"], id: \.self) { Text($0.capitalized).tag($0) }
                }
                Picker("Renderer", selection: binding("renderer", default: "auto", removeWhen: "auto")) {
                    Text("Automatic").tag("auto")
                    Text("Native (SwiftUI)").tag("native")
                    Text("Web").tag("web")
                }
                Toggle("Hidden", isOn: Binding(
                    get: { entry["hidden"] as? Bool == true },
                    set: { hidden in model.edit(id) { if hidden { $0["hidden"] = true } else { $0.removeValue(forKey: "hidden") } } }
                ))
                LabeledContent("Position") {
                    HStack {
                        Text("x").foregroundStyle(.secondary)
                        NumberField(label: "x", value: position("x")) { v in setPosition("x", v) }
                        Text("y").foregroundStyle(.secondary)
                        NumberField(label: "y", value: position("y")) { v in setPosition("y", v) }
                    }
                }
            } header: { Text(id).font(.title3.bold()) }

            Section("Settings") {
                if let source {
                    SchemaForm(document: source.settings, defaults: source.defaults,
                               values: entry["settings"] as? JSONObject ?? [:]) { key, value in
                        model.setSetting(id, key: key, value: value)
                    }
                    if entry["settings"] != nil {
                        Button("Reset to Defaults") { model.edit(id) { $0.removeValue(forKey: "settings") } }
                    }
                } else {
                    Text("No settings schema.").foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
    }

    func binding(_ key: String, default value: String, removeWhen removable: String? = nil) -> Binding<String> {
        Binding(
            get: { entry[key] as? String ?? value },
            set: { new in model.edit(id) { if new == removable { $0.removeValue(forKey: key) } else { $0[key] = new } } }
        )
    }

    func position(_ axis: String) -> Double? { ((entry["position"] as? JSONObject)?[axis] as? NSNumber)?.doubleValue }

    func setPosition(_ axis: String, _ value: Double?) {
        guard let value else { return }
        model.edit(id) { entry in
            var p = entry["position"] as? JSONObject ?? ["x": 40, "y": 60]
            p[axis] = value
            entry["position"] = p
        }
    }
}

/// A text field for a number, committed on Return.
struct NumberField: View {
    let label: String
    let value: Double?
    var integer = false
    let commit: (Double?) -> Void
    @State private var text = ""
    @State private var invalid = false

    var body: some View {
        TextField(label, text: $text, prompt: Text(label))
            .labelsHidden()
            .frame(minWidth: 60)
            .foregroundStyle(invalid ? .red : .primary)
            .onAppear { text = format(value) }
            .onChange(of: value) { _, v in text = format(v) }
            .onSubmit(save)
    }

    func format(_ v: Double?) -> String {
        guard let v else { return "" }
        return v.rounded() == v && abs(v) < 1e15 ? String(Int64(v)) : String(v)
    }

    func save() {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard let v = Double(trimmed), !integer || v.rounded() == v else { invalid = !trimmed.isEmpty; return }
        invalid = false
        commit(v)
    }
}

// MARK: Settings from JSON Schema

/// One property of the settings schema and how to edit it.
struct SchemaField {
    enum Kind {
        case toggle
        case text
        case number(integer: Bool, minimum: Double?, maximum: Double?)
        case choice([Any])
        case json
    }
    let key: String
    let title: String
    let description: String?
    let kind: Kind
    let required: Bool

    /// The object schema's properties as fields, in a stable order. `$ref`s are
    /// resolved against the document's `definitions`; literals (`enum`,
    /// `const`, `anyOf` of consts) become pickers.
    static func fields(document: JSONObject) -> [SchemaField] {
        let definitions = document["definitions"] as? JSONObject ?? document["$defs"] as? JSONObject ?? [:]
        func resolve(_ s: JSONObject) -> JSONObject {
            guard let ref = s["$ref"] as? String, let name = ref.split(separator: "/").last,
                  let target = definitions[String(name)] as? JSONObject else { return s }
            return resolve(target)
        }
        let root = resolve(document["schema"] as? JSONObject ?? document)
        let properties = root["properties"] as? JSONObject ?? [:]
        let requiredList = root["required"] as? [String] ?? []
        let required = Set(requiredList)
        // JSON objects lose their key order; `required` keeps the schema's, so it leads.
        let keys = (properties as NSDictionary).allKeys.compactMap { $0 as? String }
        let order = requiredList.filter { properties[$0] != nil } + keys.filter { !required.contains($0) }.sorted()
        return order.map { key in
            let schema = resolve(properties[key] as? JSONObject ?? [:])
            return SchemaField(key: key, title: schema["title"] as? String ?? humanize(key),
                               description: schema["description"] as? String, kind: kind(schema, resolve), required: required.contains(key))
        }
    }

    static func kind(_ schema: JSONObject, _ resolve: (JSONObject) -> JSONObject) -> Kind {
        if let values = schema["enum"] as? [Any] { return .choice(values) }
        if let value = schema["const"] { return .choice([value]) }
        for key in ["anyOf", "oneOf"] {
            if let options = (schema[key] as? [JSONObject])?.map(resolve) {
                let consts = options.compactMap { $0["const"] ?? ($0["enum"] as? [Any])?.first }
                if consts.count == options.count, !consts.isEmpty { return .choice(consts) }
            }
        }
        let type = (schema["type"] as? String) ?? (schema["type"] as? [String])?.first { $0 != "null" }
        switch type {
        case "boolean": return .toggle
        case "string": return .text
        case "number", "integer":
            let lo = (schema["minimum"] as? NSNumber)?.doubleValue, hi = (schema["maximum"] as? NSNumber)?.doubleValue
            // Effect writes safe-integer bounds for every Int; they aren't worth showing.
            let bound = { (v: Double?) in v.flatMap { abs($0) >= 9_007_199_254_740_991 ? nil : $0 } }
            return .number(integer: type == "integer", minimum: bound(lo), maximum: bound(hi))
        default: return .json
        }
    }

    static func humanize(_ key: String) -> String {
        var out = ""
        for c in key {
            if c.isUppercase, !out.isEmpty { out += " " }
            out += out.isEmpty ? String(c).uppercased() : String(c).lowercased()
        }
        return out
    }
}

/// Controls for a settings schema. Shows the instance's value, else the
/// default; `onChange(key, nil)` drops the override.
struct SchemaForm: View {
    let document: JSONObject
    let defaults: JSONObject
    let values: JSONObject
    let onChange: (String, Any?) -> Void

    var body: some View {
        let fields = SchemaField.fields(document: document)
        if fields.isEmpty {
            Text("This widget has no settings.").foregroundStyle(.secondary)
        }
        ForEach(fields, id: \.key) { field in
            row(field)
        }
    }

    func current(_ key: String) -> Any? { values[key] ?? defaults[key] }

    @ViewBuilder
    func row(_ field: SchemaField) -> some View {
        let overridden = values[field.key] != nil
        VStack(alignment: .leading, spacing: 2) {
            switch field.kind {
            case .toggle:
                Toggle(field.title, isOn: Binding(
                    get: { (current(field.key) as? Bool) ?? false },
                    set: { onChange(field.key, $0) }))
            case let .choice(options):
                Picker(field.title, selection: Binding(
                    get: { jsonText(current(field.key)) },
                    set: { tag in onChange(field.key, options.first { jsonText($0) == tag }) })) {
                    ForEach(options.map(jsonText), id: \.self) { tag in
                        Text(options.first { jsonText($0) == tag }.map { "\($0)" } ?? tag).tag(tag)
                    }
                }
            case .text:
                LabeledContent(field.title) {
                    CommitField(text: current(field.key).map { "\($0)" } ?? "") { onChange(field.key, $0) }
                }
            case let .number(integer, minimum, maximum):
                LabeledContent(field.title) {
                    NumberField(label: field.title, value: (current(field.key) as? NSNumber)?.doubleValue, integer: integer) { v in
                        guard let v else { return }
                        let clamped = min(maximum ?? v, max(minimum ?? v, v))
                        onChange(field.key, integer ? NSNumber(value: Int64(clamped)) : NSNumber(value: clamped))
                    }
                }
            case .json:
                LabeledContent(field.title) {
                    CommitField(text: jsonText(current(field.key))) { text in
                        if let v = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed]) {
                            onChange(field.key, v)
                        }
                    }
                }
            }
            HStack(spacing: 6) {
                if let d = field.description { Text(d) }
                if overridden {
                    Button("Use default (\(jsonText(defaults[field.key])))") { onChange(field.key, nil) }
                        .buttonStyle(.link)
                }
            }
            .font(.caption).foregroundStyle(.secondary)
        }
    }
}

/// A text field committed on Return.
struct CommitField: View {
    let text: String
    let commit: (String) -> Void
    @State private var draft = ""
    var body: some View {
        TextField("", text: $draft).labelsHidden()
            .onAppear { draft = text }
            .onChange(of: text) { _, t in draft = t }
            .onSubmit { if draft != text { commit(draft) } }
    }
}
