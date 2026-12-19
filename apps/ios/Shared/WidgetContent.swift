// What a widget draws for each WidgetKit family, shared by the extension and
// the app's preview screen and snapshot mode, so the PNGs show exactly the
// widget's views.
//
// System families draw the IR with OmniWidgetUI's WidgetView (hosted).
// Accessory (Lock Screen) families draw a compact summary of the IR, see
// `Compact` for the rule.
import OmniWidgetUI
import SwiftUI
import WidgetKit

/// The families the extension supports, with approximate iPhone 17 Pro point sizes (for snapshots).
let phoneFamilies: [(family: WidgetFamily, name: String, size: CGSize)] = [
    (.systemSmall, "systemSmall", CGSize(width: 170, height: 170)),
    (.systemMedium, "systemMedium", CGSize(width: 364, height: 170)),
    (.systemLarge, "systemLarge", CGSize(width: 364, height: 382)),
    (.accessoryCircular, "accessoryCircular", CGSize(width: 76, height: 76)),
    (.accessoryRectangular, "accessoryRectangular", CGSize(width: 172, height: 76)),
    (.accessoryInline, "accessoryInline", CGSize(width: 234, height: 26)),
]

/// The IR size a family draws: the system families map 1:1; accessory families
/// summarise the small build.
func irSize(for family: WidgetFamily) -> String {
    switch family {
    case .systemMedium: "medium"
    case .systemLarge, .systemExtraLarge: "large"
    default: "small"
    }
}

/// The family's name (`systemSmall` …): the key widget-local state is stored under.
func familyName(_ family: WidgetFamily) -> String {
    phoneFamilies.first { $0.family == family }?.name ?? "systemSmall"
}

/// `irSize(for:)` by family name, for App Intents (which carry strings).
func irSize(forFamilyName name: String) -> String {
    irSize(for: phoneFamilies.first { $0.name == name }?.family ?? .systemSmall)
}

// MARK: Actions

enum ClaudeLink {
    /// Claude's `claude://claude.ai/new?q=<text>` deep link: verified for Claude
    /// for Mac (see docs/macos-widgets.md); assumed, unverified, for Claude for iOS.
    static func prompt(_ text: String) -> URL? {
        var c = URLComponents()
        c.scheme = "claude"
        c.host = "claude.ai"
        c.path = "/new"
        c.queryItems = [URLQueryItem(name: "q", value: text)]
        return c.url
    }
}

enum AppLink {
    /// `omniwidget://prompt?text=…`: the app opens Claude with the prompt, or copies it.
    static func prompt(_ text: String) -> URL? {
        var c = URLComponents()
        c.scheme = "omniwidget"
        c.host = "prompt"
        c.queryItems = [URLQueryItem(name: "text", value: text)]
        return c.url
    }

    /// `omniwidget://widget?key=phone/<id>`: tapping the widget opens it in the app.
    static func widget(_ key: String) -> URL? {
        var c = URLComponents()
        c.scheme = "omniwidget"
        c.host = "widget"
        c.queryItems = [URLQueryItem(name: "key", value: key)]
        return c.url
    }
}

/// IR actions → widget taps. On iOS a widget's Links always open the
/// containing app with the URL (onOpenURL), which then opens web links in the
/// browser and Prompt in Claude (or copies it). Run has no iOS equivalent and
/// stays inert.
let widgetActions = ActionWrapper { action, content in
    let url: URL? = switch action {
    case let .openUrl(s): URL(string: s).flatMap { ["http", "https", "mailto"].contains($0.scheme?.lowercased() ?? "") ? $0 : nil }
    case let .prompt(text): AppLink.prompt(text)
    case .run: nil
    }
    guard let url else { return content }
    return AnyView(Link(destination: url) { content }.buttonStyle(.plain))
}

// MARK: Compact (Lock Screen) rendering

/// The one value a Lock Screen widget shows. The rule, in order:
///   1. the first non-empty `Text` styled `display` or `title` (a widget's
///      headline number: "10°", "3 of 5");
///   2. else the first `Stat` or `Gauge`;
///   3. else the most prominent non-empty `Text` (headline > body > caption/mono,
///      first wins on ties);
///   4. else the widget's title.
/// Depth first, in document order; Raster nodes are looked through; Html,
/// Image, Chart, Range, List, Badge and Button are skipped. The label is the
/// Stat's or Gauge's label, or for a Text the nearest muted Text before it,
/// else the widget title. A horizontal row made only of Texts counts as one
/// Text ("4:42" + "PM" → "4:42 PM", with the row's most prominent style).
struct Compact: Equatable {
    enum Kind: Equatable { case stat, gauge, text }
    let kind: Kind
    let label: String
    let value: String
    /// 0…1 for gauges.
    let fraction: Double?
    let tone: Tone

    static func of(_ doc: WidgetDocument) -> Compact {
        var leaves: [Node] = []
        func walk(_ n: Node) {
            switch n {
            case let .stack(direction, _, _, _, children):
                // A row of texts ("4:42" "PM") reads as one value.
                let texts = children.compactMap { c -> (String, String, Tone)? in
                    if case let .text(t, style, tone) = c { return (t, style, tone) } else { return nil }
                }
                if direction == "horizontal", texts.count > 1, texts.count == children.count {
                    let order = ["display", "title", "headline", "body", "caption", "mono"]
                    let main = texts.min { (order.firstIndex(of: $0.1) ?? 9) < (order.firstIndex(of: $1.1) ?? 9) }!
                    walk(.text(texts.map(\.0).joined(separator: " "), style: main.1, tone: main.2))
                } else {
                    children.forEach(walk)
                }
            case let .raster(inner): walk(inner)
            case let .text(t, _, _): if !t.trimmingCharacters(in: .whitespaces).isEmpty { leaves.append(n) }
            case .stat, .gauge: leaves.append(n)
            default: break
            }
        }
        walk(doc.root)
        func text(at i: Int) -> Compact {
            guard case let .text(t, _, tone) = leaves[i] else {
                return Compact(kind: .text, label: "", value: doc.title, fraction: nil, tone: .default)
            }
            let label = leaves[..<i].reversed().compactMap { n -> String? in
                if case let .text(m, _, .muted) = n { return m } else { return nil }
            }.first ?? doc.title
            return Compact(kind: .text, label: label == t ? "" : label, value: t, fraction: nil, tone: tone)
        }
        if let i = leaves.firstIndex(where: { if case let .text(_, style, _) = $0 { return style == "display" || style == "title" }; return false }) {
            return text(at: i)
        }
        for n in leaves {
            switch n {
            case let .stat(label, value, _, tone):
                return Compact(kind: .stat, label: label, value: value, fraction: nil, tone: tone)
            case let .gauge(label, value, _, tone):
                return Compact(kind: .gauge, label: label ?? doc.title, value: "\(Int((value * 100).rounded()))%", fraction: value, tone: tone)
            default: continue
            }
        }
        let rank = ["headline": 3, "body": 2, "caption": 1, "mono": 1]
        var best: (index: Int, rank: Int)?
        for (i, n) in leaves.enumerated() {
            if case let .text(_, style, _) = n, best == nil || rank[style, default: 0] > best!.rank { best = (i, rank[style, default: 0]) }
        }
        if let best { return text(at: best.index) }
        return Compact(kind: .text, label: "", value: doc.title, fraction: nil, tone: .default)
    }
}

struct AccessoryContent: View {
    let doc: WidgetDocument
    let family: WidgetFamily

    var body: some View {
        let c = Compact.of(doc)
        switch family {
        case .accessoryCircular:
            if c.kind == .gauge, let f = c.fraction {
                Gauge(value: f) { Text(c.label) } currentValueLabel: { Text("\(Int((f * 100).rounded()))") }
                    .gaugeStyle(.accessoryCircularCapacity)
            } else {
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Text(c.value).font(.system(size: 20, weight: .semibold).monospacedDigit())
                            .minimumScaleFactor(0.4).lineLimit(1)
                        if !c.label.isEmpty {
                            Text(c.label).font(.system(size: 10)).lineLimit(1).minimumScaleFactor(0.6).opacity(0.8)
                        }
                    }
                    .padding(6)
                }
            }
        case .accessoryInline:
            Text(c.label.isEmpty ? c.value : "\(c.label) \(c.value)")
        default: // accessoryRectangular
            VStack(alignment: .leading, spacing: 1) {
                if c.value != doc.title {
                    Text(doc.title.isEmpty ? c.label : doc.title).font(.headline).widgetAccentable().lineLimit(1)
                }
                if c.kind == .gauge, let f = c.fraction {
                    Text("\(c.label) \(c.value)").font(.caption).lineLimit(1)
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(.primary.opacity(0.25))
                            Capsule().fill(.primary).frame(width: max(0, min(1, f)) * g.size.width)
                        }
                    }
                    .frame(height: 6)
                    .widgetAccentable()
                } else {
                    if !c.label.isEmpty, c.label != doc.title {
                        Text(c.label).font(.caption).lineLimit(1).opacity(0.8)
                    }
                    Text(c.value).font(.system(size: 22, weight: .semibold).monospacedDigit())
                        .minimumScaleFactor(0.5).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
}

/// The view for one family; the extension wraps it with `.containerBackground`.
struct FamilyContent: View {
    let doc: WidgetDocument
    let family: WidgetFamily
    /// Widget-local state values (the extension's stored ones); empty draws the defaults.
    var state: StateValues = [:]
    /// How SetState buttons are drawn: App Intent buttons in the extension;
    /// nil (app previews, snapshots) draws plain buttons.
    var stateButtons: StateButtonWrapper? = nil

    var body: some View {
        switch family {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline:
            AccessoryContent(doc: doc, family: family)
        default:
            WidgetView(doc, hosted: true, state: state)
                .environment(\.owActionWrapper, widgetActions)
                .environment(\.owStateButtonWrapper, stateButtons)
        }
    }
}

/// A WidgetKit-like frame for previews and snapshots: the family's size, 16 pt
/// content margins and the container background (system families), or the
/// Lock Screen's look (accessory families: white on a dark wallpaper).
struct FamilyFrame: View {
    let doc: WidgetDocument
    let family: WidgetFamily
    let size: CGSize

    var body: some View {
        switch family {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline:
            FamilyContent(doc: doc, family: family)
                .foregroundStyle(.white)
                .frame(width: size.width, height: size.height)
                .environment(\.colorScheme, .dark)
        default:
            FamilyContent(doc: doc, family: family)
                .padding(16)
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .background(doc.backgroundColor)
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }
}
