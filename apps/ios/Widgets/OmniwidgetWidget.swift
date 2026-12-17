// The WidgetKit extension: one configurable widget kind, "Omniwidget", that
// shows a phone widget (declarative HTML run here by the JSC engine) or a
// widget synced from widgetd on a Mac, in any Home Screen or Lock Screen family.
import AppIntents
import OmniWidgetUI
import SwiftUI
import WidgetKit

// MARK: Configuration

struct WidgetEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Widget"
    static var defaultQuery = WidgetQuery()

    /// "phone/<id>" or "mac/<id>".
    let id: String
    let title: String
    let subtitle: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: "\(subtitle)")
    }

    init(_ ref: WidgetRef) {
        id = ref.key
        title = ref.title
        subtitle = ref.origin == .phone ? "On this iPhone" : "From your Mac · \(ref.id) · \(ref.size)"
    }
}

struct WidgetQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [WidgetEntity] {
        Store.refs().filter { identifiers.contains($0.key) }.map(WidgetEntity.init)
    }

    func suggestedEntities() async throws -> [WidgetEntity] {
        Store.refs().map(WidgetEntity.init)
    }

    func defaultResult() async -> WidgetEntity? {
        Store.refs().first.map(WidgetEntity.init)
    }
}

struct SelectWidgetIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Widget"
    static var description = IntentDescription("Pick which omniwidget this widget shows.")

    @Parameter(title: "Widget")
    var widget: WidgetEntity?
}

// MARK: Timeline

struct Entry: TimelineEntry {
    let date: Date
    let key: String?
    let doc: WidgetDocument?
    let message: String
    /// The family drawn and its stored widget-local state (Intents.swift).
    var family: String = "systemSmall"
    var state: StateValues = [:]

    /// The IR's `relevance` (0–1) for Smart Stacks; none when the widget has no opinion.
    var relevance: TimelineEntryRelevance? {
        doc?.relevance.map { TimelineEntryRelevance(score: Float($0)) }
    }
}

struct Provider: AppIntentTimelineProvider {
    static let minimumRefresh: TimeInterval = 15 * 60
    static let defaultRefresh: TimeInterval = 30 * 60

    func placeholder(in context: Context) -> Entry {
        Entry(date: .now, key: nil, doc: Samples.placeholder, message: "")
    }

    func snapshot(for configuration: SelectWidgetIntent, in context: Context) async -> Entry {
        let entry = entry(for: configuration, family: context.family)
        return entry.doc == nil && context.isPreview ? placeholder(in: context) : entry
    }

    func timeline(for configuration: SelectWidgetIntent, in context: Context) async -> Timeline<Entry> {
        // Phone widgets load their own data here, when it's due: the extension
        // runs the same JSC engine as the app (http sources only).
        if let key = configuration.widget?.id ?? Store.refs().first?.key,
           let (origin, id) = WidgetRef.parse(key), origin == .phone,
           let widget = PhoneLibrary.widget(id), PhoneLibrary.isStale(widget),
           let engine = try? DeclarativeEngine.bundled() {
            _ = try? await PhoneLibrary.refresh(id, engine: engine, timeout: 20)
        }
        let entry = entry(for: configuration, family: context.family)
        let refresh = max(entry.doc?.refresh ?? Self.defaultRefresh, Self.minimumRefresh)
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(refresh)))
    }

    private func entry(for configuration: SelectWidgetIntent, family: WidgetFamily) -> Entry {
        guard AppGroup.container != nil else {
            return Entry(date: .now, key: nil, doc: nil, message: "No App Group container")
        }
        guard let key = configuration.widget?.id ?? Store.refs().first?.key else {
            return Entry(date: .now, key: nil, doc: nil, message: "Open Omniwidget to add a widget or pair a Mac")
        }
        guard let doc = Store.document(key, size: irSize(for: family)) else {
            return Entry(date: .now, key: key, doc: nil, message: "Waiting for \(key)…")
        }
        let name = familyName(family)
        return Entry(date: .now, key: key, doc: doc, message: "", family: name,
                     state: WidgetStateStore.load(key: key, family: name))
    }
}

// MARK: Views

struct OmniwidgetEntryView: View {
    let entry: Entry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let isAccessory = [.accessoryCircular, .accessoryRectangular, .accessoryInline].contains(family)
        Group {
            if let doc = entry.doc {
                FamilyContent(doc: doc, family: family, state: entry.state,
                              stateButtons: entry.key.map { intentStateButtons(key: $0, family: entry.family) })
                    .containerBackground(for: .widget) {
                        if isAccessory { Color.clear } else { doc.backgroundColor }
                    }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Text("omniwidget").font(.headline)
                    if !isAccessory { Text(entry.message).font(.caption).foregroundStyle(.secondary) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .containerBackground(for: .widget) { Color(uiColor: .systemBackground) }
            }
        }
        .widgetURL(entry.key.flatMap(AppLink.widget))
    }
}

struct OmniwidgetWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: omniwidgetKind, intent: SelectWidgetIntent.self, provider: Provider()) { entry in
            OmniwidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Omniwidget")
        .description("A widget from Claude or from your Mac, drawn natively.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge,
                            .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct OmniwidgetWidgets: WidgetBundle {
    var body: some Widget { OmniwidgetWidget() }
}
