// The WidgetKit extension: one configurable widget kind, "Omniwidget", that
// shows any widgetd instance (picked in Edit Widget) in any family.
import AppIntents
import OmniWidgetUI
import SwiftUI
import WidgetKit

// MARK: Configuration

/// A widgetd instance, listed from the App Group's mirrored instances.json.
struct InstanceEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Widget instance"
    static var defaultQuery = InstanceQuery()

    let id: String
    let title: String
    let size: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: "\(id) · \(size)")
    }

    init(_ instance: GroupInstance) {
        id = instance.id
        title = GroupStore.document(instance.id)?.title ?? instance.widget
        size = instance.size
    }
}

struct InstanceQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [InstanceEntity] {
        GroupStore.instances().filter { identifiers.contains($0.id) }.map(InstanceEntity.init)
    }

    func suggestedEntities() async throws -> [InstanceEntity] {
        GroupStore.instances().map(InstanceEntity.init)
    }

    func defaultResult() async -> InstanceEntity? {
        GroupStore.instances().first.map(InstanceEntity.init)
    }
}

struct SelectInstanceIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Widget"
    static var description = IntentDescription("Pick which omniwidget instance this widget shows.")

    @Parameter(title: "Widget instance")
    var instance: InstanceEntity?
}

// MARK: Timeline

struct InstanceEntry: TimelineEntry {
    let date: Date
    let doc: WidgetDocument?
    let message: String
}

struct Provider: AppIntentTimelineProvider {
    /// WidgetKit's budget allows a few dozen reloads a day; widgetd's own
    /// refresh can be much faster. The app also reloads timelines whenever
    /// widgetd rewrites a file, so this is only the fallback.
    static let minimumRefresh: TimeInterval = 15 * 60
    static let defaultRefresh: TimeInterval = 30 * 60

    func placeholder(in context: Context) -> InstanceEntry {
        InstanceEntry(date: .now, doc: Sample.doc, message: "")
    }

    func snapshot(for configuration: SelectInstanceIntent, in context: Context) async -> InstanceEntry {
        let entry = entry(for: configuration)
        // The gallery preview: show the sample rather than an empty state.
        return entry.doc == nil && context.isPreview ? placeholder(in: context) : entry
    }

    func timeline(for configuration: SelectInstanceIntent, in context: Context) async -> Timeline<InstanceEntry> {
        let entry = entry(for: configuration)
        let refresh = max(entry.doc?.refresh ?? Self.defaultRefresh, Self.minimumRefresh)
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(refresh)))
    }

    private func entry(for configuration: SelectInstanceIntent) -> InstanceEntry {
        guard AppGroup.container != nil else {
            return InstanceEntry(date: .now, doc: nil, message: "No App Group container")
        }
        guard let id = configuration.instance?.id ?? GroupStore.instances().first?.id else {
            return InstanceEntry(date: .now, doc: nil, message: "Open Omniwidget and start widgetd")
        }
        guard let doc = GroupStore.document(id) else {
            return InstanceEntry(date: .now, doc: nil, message: "Waiting for \(id)…")
        }
        return InstanceEntry(date: .now, doc: doc, message: "")
    }
}

// MARK: Views

struct OmniwidgetEntryView: View {
    let entry: InstanceEntry

    var body: some View {
        if let doc = entry.doc {
            InstanceWidgetContent(doc: doc)
                .containerBackground(for: .widget) { doc.backgroundColor }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text("omniwidget").font(.headline)
                Text(entry.message).font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .containerBackground(for: .widget) { Color(nsColor: .windowBackgroundColor) }
        }
    }
}

struct OmniwidgetWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: omniwidgetKind, intent: SelectInstanceIntent.self, provider: Provider()) { entry in
            OmniwidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Omniwidget")
        .description("Any omniwidget instance from widgetd, drawn natively.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge])
    }
}

@main
struct OmniwidgetWidgets: WidgetBundle {
    var body: some Widget { OmniwidgetWidget() }
}

// MARK: Placeholder

enum Sample {
    static let doc: WidgetDocument? = try? JSONDecoder().decode(WidgetDocument.self, from: Data(#"""
    {
      "id": "placeholder", "title": "omniwidget", "size": "small",
      "appearance": { "background": "#A7CDEF", "foreground": "#11243B" },
      "root": { "_tag": "Stack", "direction": "vertical", "justify": "between", "children": [
        { "_tag": "Stack", "direction": "vertical", "gap": 0, "children": [
          { "_tag": "Text", "text": "Sunset", "style": "body", "tone": "muted" },
          { "_tag": "Text", "text": "4:31 PM", "style": "title" }
        ] },
        { "_tag": "Gauge", "label": "Daylight", "value": 0.62, "variant": "bar" }
      ] }
    }
    """#.utf8))
}
