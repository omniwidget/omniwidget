// SwiftUI output adapter: draws the omniwidget IR with native views. The same
// views back owrender, the companion app and the WidgetKit extension
// (apps/macos), which uses `WidgetView(doc, hosted: true)`.
import SwiftUI
#if canImport(AppKit)
import AppKit
typealias PlatformImage = NSImage
extension NSImage {
    static func load(_ url: URL) -> NSImage? { NSImage(contentsOf: url) }
    var pixelSize: CGSize {
        representations.first.map { CGSize(width: $0.pixelsWide, height: $0.pixelsHigh) } ?? size
    }
    var swiftUI: Image { Image(nsImage: self) }
}
#else
import UIKit
typealias PlatformImage = UIImage
extension UIImage {
    static func load(_ url: URL) -> UIImage? { UIImage(contentsOfFile: url.path) }
    var pixelSize: CGSize { CGSize(width: size.width * scale, height: size.height * scale) }
    var swiftUI: Image { Image(uiImage: self) }
}
#endif

public let widgetSizes: [String: CGSize] = [
    "small": CGSize(width: 170, height: 170),
    "medium": CGSize(width: 364, height: 170),
    "large": CGSize(width: 364, height: 382),
    "wide": CGSize(width: 540, height: 170),
]

extension Color {
    init?(hex: String?) {
        guard var s = hex?.trimmingCharacters(in: .whitespaces), s.hasPrefix("#") else { return nil }
        s.removeFirst()
        guard s.count == 6, let v = UInt64(s, radix: 16) else { return nil }
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

private struct ForegroundKey: EnvironmentKey { static let defaultValue = Color.primary }
extension EnvironmentValues {
    var owForeground: Color {
        get { self[ForegroundKey.self] }
        set { self[ForegroundKey.self] = newValue }
    }
}

public extension WidgetDocument {
    /// `appearance.background`, or the default light tile colour.
    var backgroundColor: Color { Color(hex: appearance?.background) ?? Color(white: 0.96) }
    /// `appearance.foreground`, or `.primary`.
    var foregroundColor: Color { Color(hex: appearance?.foreground) ?? .primary }
}

/// Lets a host make `Button` nodes and list items interactive: it gets each
/// action and the drawn content, and returns the view to show (a `Link`, a
/// `Button(intent:)`, …). Without one, actions are drawn but inert.
public struct ActionWrapper: Sendable {
    public let wrap: @MainActor @Sendable (Action, AnyView) -> AnyView
    public init(_ wrap: @escaping @MainActor @Sendable (Action, AnyView) -> AnyView) { self.wrap = wrap }
}

private struct ActionWrapperKey: EnvironmentKey { static let defaultValue: ActionWrapper? = nil }
public extension EnvironmentValues {
    var owActionWrapper: ActionWrapper? {
        get { self[ActionWrapperKey.self] }
        set { self[ActionWrapperKey.self] = newValue }
    }
}

/// Lets a host draw `SetState` buttons itself. WidgetKit needs this: a widget
/// can't run closures, only `Button(intent:)`, so the host returns a button
/// running an App Intent that stores the new values and reloads the timeline
/// (see docs/renderers.md, "Widget-local state"). Without one, `WidgetView`
/// uses plain SwiftUI buttons.
public struct StateButtonWrapper: Sendable {
    public let wrap: @MainActor @Sendable (SetState, AnyView) -> AnyView
    public init(_ wrap: @escaping @MainActor @Sendable (SetState, AnyView) -> AnyView) { self.wrap = wrap }
}

private struct StateButtonWrapperKey: EnvironmentKey { static let defaultValue: StateButtonWrapper? = nil }
public extension EnvironmentValues {
    var owStateButtonWrapper: StateButtonWrapper? {
        get { self[StateButtonWrapperKey.self] }
        set { self[StateButtonWrapperKey.self] = newValue }
    }
}

/// The state a widget is drawn with, and what a state button does.
struct StateContext: Sendable {
    var vars: [StateVar] = []
    var values: StateValues = [:]
    var set: (@MainActor @Sendable (SetState) -> Void)? = nil

    func holds(_ c: StateCondition) -> Bool {
        vars.contains { $0.name == c.name } && values[c.name] == c.equals
    }
    func page(_ p: Paging) -> Int {
        if case let .number(n)? = values[p.name] { return Int(n) }
        return 0
    }
}

private struct StateContextKey: EnvironmentKey { static let defaultValue = StateContext() }
private struct BackgroundKey: EnvironmentKey { static let defaultValue = Color.white }
extension EnvironmentValues {
    var owState: StateContext {
        get { self[StateContextKey.self] }
        set { self[StateContextKey.self] = newValue }
    }
    var owBackground: Color {
        get { self[BackgroundKey.self] }
        set { self[BackgroundKey.self] = newValue }
    }
}

/// Where a host keeps raster snapshots for the widget being drawn: the
/// directory with `<path>.png` for each `Html`/`Raster` node (see `rasterPathName`).
private struct RasterDirectoryKey: EnvironmentKey { static let defaultValue: URL? = nil }
public extension EnvironmentValues {
    var owRasterDirectory: URL? {
        get { self[RasterDirectoryKey.self] }
        set { self[RasterDirectoryKey.self] = newValue }
    }
}

/// The file stem of a node's snapshot: the child indexes of the stacks from
/// the root, joined with dots (`0`, `1.2`), or `root` for the root itself.
/// Same rule as widgetd's `rasterPathName` (packages/daemon/src/Raster.ts).
public func rasterPathName(_ path: [Int]) -> String {
    path.isEmpty ? "root" : path.map(String.init).joined(separator: ".")
}

/// The raster directory widgetd writes next to an instance's JSON:
/// `<id>.<size>.json` → `<id>.<size>.raster`, and `<id>.json` (the instance's
/// own size) → `<id>.<doc.size>.raster`.
public func rasterDirectory(forWidgetJSON url: URL, size: String) -> URL {
    var stem = url.deletingPathExtension().lastPathComponent
    if !stem.hasSuffix(".\(size)") { stem += ".\(size)" }
    return url.deletingLastPathComponent().appendingPathComponent("\(stem).raster", isDirectory: true)
}

public extension Node {
    /// Whether the tree has nodes that need a snapshot (or a web view).
    var needsRaster: Bool {
        switch self {
        case .html, .raster: true
        case let .stack(_, _, _, _, children): children.contains { $0.needsRaster }
        default: false
        }
    }
}

public struct WidgetView: View {
    let widget: WidgetDocument
    let hosted: Bool
    let externalState: StateValues?
    let onSetState: (@MainActor @Sendable (SetState, StateValues) -> Void)?
    @State private var localState: StateValues?

    /// `hosted: false` (default) draws a complete tile: the size's fixed frame,
    /// 16 pt padding and the rounded background. `hosted: true` draws only the
    /// content, filling whatever frame the host gives it — for WidgetKit, which
    /// supplies the frame, content margins and container background itself.
    ///
    /// Widget-local state: without `state`, the view keeps its own (`@State`,
    /// starting at the defaults) and its buttons change it. With `state`, the
    /// host owns the values: buttons call `onSetState(action, newValues)` and
    /// the host draws again with the new values (or, in WidgetKit, a
    /// `StateButtonWrapper` turns them into App Intent buttons).
    public init(_ widget: WidgetDocument, hosted: Bool = false, state: StateValues? = nil,
                onSetState: (@MainActor @Sendable (SetState, StateValues) -> Void)? = nil) {
        self.widget = widget
        self.hosted = hosted
        self.externalState = state
        self.onSetState = onSetState
    }

    var stateContext: StateContext {
        let vars = widget.state ?? []
        let values = WidgetState.normalize(vars, externalState ?? localState ?? [:])
        let local = $localState
        let external = externalState != nil
        let notify = onSetState
        return StateContext(vars: vars, values: values, set: { action in
            let next = WidgetState.apply(vars, values, action)
            if !external { local.wrappedValue = next }
            notify?(action, next)
        })
    }

    public var body: some View {
        let fg = widget.foregroundColor
        if hosted {
            NodeView(node: widget.root, path: [], fill: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .foregroundStyle(fg)
                .environment(\.owForeground, fg)
                .environment(\.owBackground, widget.backgroundColor)
                .environment(\.owState, stateContext)
        } else {
            let size = widgetSizes[widget.size] ?? widgetSizes["medium"]!
            NodeView(node: widget.root, path: [], fill: true)
                .padding(16)
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .background(widget.backgroundColor, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .foregroundStyle(fg)
                .environment(\.owForeground, fg)
                .environment(\.owBackground, widget.backgroundColor)
                .environment(\.owState, stateContext)
        }
    }
}

struct NodeView: View {
    let node: Node
    /// Index path from the root, naming raster snapshots.
    let path: [Int]
    var fill = false
    @Environment(\.owForeground) private var fg
    @Environment(\.owActionWrapper) private var actionWrapper
    @Environment(\.owStateButtonWrapper) private var stateButtonWrapper
    @Environment(\.owState) private var state
    @Environment(\.owBackground) private var bg

    /// A control for a SetState action: the host's (WidgetKit), or a plain button.
    /// Disabled when it would change nothing; a `set` to the current value is drawn selected.
    @ViewBuilder
    func stateControl(_ action: SetState, _ content: some View) -> some View {
        let noop = WidgetState.isNoop(state.vars, state.values, action)
        let selected = action.op == "set" && noop && action.value != nil && state.values[action.name] == action.value
        let drawn = content.opacity(noop && !selected ? 0.35 : 1)
        if noop {
            drawn
        } else if let stateButtonWrapper {
            stateButtonWrapper.wrap(action, AnyView(drawn))
        } else if let set = state.set {
            Button { set(action) } label: { drawn }.buttonStyle(.plain)
        } else {
            drawn
        }
    }

    func isSelected(_ action: SetState) -> Bool {
        action.op == "set" && action.value != nil && state.values[action.name] == action.value
            && state.vars.contains { $0.name == action.name }
    }

    func listRows(_ items: [ListItem]) -> some View {
        VStack(spacing: 9) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                let row = HStack(alignment: .firstTextBaseline) {
                    Text(item.title).fontWeight(.semibold).frame(maxWidth: .infinity, alignment: .leading)
                    Text(item.subtitle ?? "").foregroundStyle(toneColor(.muted)).frame(maxWidth: .infinity, alignment: .leading)
                    Text(item.accessory ?? "").fontWeight(.semibold)
                }
                .font(.system(size: 14).monospacedDigit())
                .lineLimit(1)
                if let set = item.setState { stateControl(set, row) } else { actionable(item.action, row) }
            }
        }
    }

    @ViewBuilder
    func actionable(_ action: Action?, _ content: some View) -> some View {
        if let action, let actionWrapper { actionWrapper.wrap(action, AnyView(content)) } else { content }
    }

    func toneColor(_ t: Tone) -> Color {
        switch t {
        case .default: fg
        case .muted: fg.opacity(0.68)
        case .accent: Color(red: 0.04, green: 0.39, blue: 0.84)
        case .success: Color(red: 0.12, green: 0.54, blue: 0.23)
        case .warning: Color(red: 0.7, green: 0.42, blue: 0)
        case .danger: Color(red: 0.77, green: 0.19, blue: 0.17)
        }
    }

    func font(_ style: String) -> Font {
        switch style {
        case "display": .system(size: 44, weight: .bold).monospacedDigit()
        case "title": .system(size: 22, weight: .bold).monospacedDigit()
        case "headline": .system(size: 15, weight: .semibold)
        case "caption": .system(size: 12)
        case "mono": .system(size: 13, design: .monospaced)
        default: .system(size: 15)
        }
    }

    var body: some View {
        switch node {
        case let .stack(direction, gap, align, justify, children):
            stack(direction: direction, gap: gap, align: align, justify: justify, children: children)
        case let .raster(inner):
            if let image = rasterImage { RasterImage(image: image) } else { NodeView(node: inner, path: path) }
        case let .text(text, style, tone):
            Text(text).font(font(style)).foregroundStyle(toneColor(tone)).lineLimit(1)
                .kerning(style == "display" ? -0.9 : 0)
        case let .stat(label, value, delta, tone):
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.system(size: 12)).foregroundStyle(toneColor(.muted))
                Text(value).font(font("title")).foregroundStyle(toneColor(tone))
                if let delta { Text(delta).font(.system(size: 12)) }
            }
        case let .gauge(label, value, variant, tone):
            // Drawn with shapes: ProgressView doesn't draw in ImageRenderer.
            if variant == "ring" {
                VStack(spacing: 4) {
                    ZStack {
                        Circle().stroke(fg.opacity(0.16), lineWidth: 5)
                        Circle().trim(from: 0, to: value)
                            .stroke(toneColor(tone), style: StrokeStyle(lineWidth: 5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        Text("\(Int((value * 100).rounded()))%").font(.system(size: 12, weight: .semibold).monospacedDigit())
                    }
                    .frame(width: 44, height: 44)
                    if let label { Text(label).font(.system(size: 12)).foregroundStyle(toneColor(.muted)).lineLimit(1) }
                }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    if let label { Text(label).font(.system(size: 12)).foregroundStyle(toneColor(.muted)).lineLimit(1) }
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(fg.opacity(0.16))
                            Capsule().fill(toneColor(tone)).frame(width: max(0, min(1, value)) * g.size.width)
                        }
                    }
                    .frame(height: 8)
                }
            }
        case let .chart(kind, label, points):
            ChartView(kind: kind, label: label, points: points)
        case let .list(items):
            listRows(items)
        case let .pagedList(items, paging):
            let start = state.vars.contains { $0.name == paging.name } ? max(0, state.page(paging)) * paging.size : 0
            listRows(Array(items.dropFirst(start).prefix(paging.size)))
        case let .conditional(condition, inner):
            if state.holds(condition) { NodeView(node: inner, path: path, fill: fill) }
        case let .stateButton(label, action):
            let selected = isSelected(action)
            stateControl(action, Text(label).font(.system(size: 15, weight: .semibold)).padding(.horizontal, 12).padding(.vertical, 5)
                .foregroundStyle(selected ? bg : fg)
                .background(selected ? fg : fg.opacity(0.12), in: Capsule()))
        case let .image(_, alt):
            Image(systemName: "photo").accessibilityLabel(alt ?? "")
        case let .badge(label, tone):
            Text(label).font(.system(size: 12, weight: .semibold)).padding(.horizontal, 7).padding(.vertical, 1)
                .background(toneColor(tone).opacity(0.14), in: Capsule()).foregroundStyle(toneColor(tone))
        case let .button(label, action):
            actionable(action, Text(label).font(.system(size: 15, weight: .semibold)).padding(.horizontal, 12).padding(.vertical, 5)
                .background(fg.opacity(0.12), in: Capsule()))
        case let .range(spans, marker, labels):
            RangeView(spans: spans, marker: marker, labels: labels)
        case .html:
            // Web content: drawn from the host's snapshot when there is one
            // (`owRasterDirectory`); the companion app may show a web view instead.
            if let image = rasterImage { RasterImage(image: image) } else {
                RoundedRectangle(cornerRadius: 8).fill(fg.opacity(0.08)).overlay(Image(systemName: "globe").foregroundStyle(toneColor(.muted)))
            }
        }
    }

    @Environment(\.owRasterDirectory) private var rasterDirectory

    /// This node's snapshot, `<owRasterDirectory>/<path>.png`, if the host made one.
    var rasterImage: PlatformImage? {
        guard let rasterDirectory else { return nil }
        return PlatformImage.load(rasterDirectory.appendingPathComponent("\(rasterPathName(path)).png"))
    }

    @ViewBuilder
    func stack(direction: String, gap: Double?, align: String?, justify: String?, children: [Node]) -> some View {
        let spacing = gap.map { CGFloat($0) } ?? 8
        let between = justify == "between"
        // Hidden conditional children take no space (no gap, no spacer).
        let items = Array(children.filter { child in
            if case let .conditional(c, _) = child { return state.holds(c) }
            return true
        }.enumerated())
        if direction == "horizontal" {
            let a: VerticalAlignment = switch align {
            case "baseline": .firstTextBaseline
            case "start": .top
            case "end": .bottom
            default: .center
            }
            HStack(alignment: a, spacing: spacing) {
                if justify == "end" { Spacer(minLength: 0) }
                ForEach(items, id: \.offset) { i, child in
                    if between && i > 0 { Spacer(minLength: 0) }
                    NodeView(node: child, path: path + [i])
                }
            }
            // Rows hug their content unless they spread it out.
            .frame(maxWidth: justify == "between" || justify == "end" ? .infinity : nil, alignment: .leading)
        } else {
            let a: HorizontalAlignment = switch align {
            case "center": .center
            case "end": .trailing
            default: .leading
            }
            VStack(alignment: a, spacing: spacing) {
                if justify == "end" { Spacer(minLength: 0) }
                ForEach(items, id: \.offset) { i, child in
                    if between && i > 0 { Spacer(minLength: 0) }
                    NodeView(node: child, path: path + [i])
                }
            }
            .frame(maxWidth: align == nil ? .infinity : nil, maxHeight: fill || between ? .infinity : nil, alignment: .topLeading)
        }
    }
}

/// A 2x snapshot drawn at its point size (pixels / 2), shrunk to fit if the
/// space is smaller; never enlarged.
struct RasterImage: View {
    let image: PlatformImage
    var body: some View {
        let px = image.pixelSize
        let pt = CGSize(width: px.width / 2, height: px.height / 2)
        image.swiftUI
            .resizable()
            .interpolation(.high)
            .aspectRatio(contentMode: .fit)
            .frame(maxWidth: pt.width, maxHeight: pt.height)
    }
}

struct RangeView: View {
    let spans: [Span]
    let marker: Double?
    let labels: [RangeLabel]
    @Environment(\.owForeground) private var fg

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            GeometryReader { g in
                let w = g.size.width
                ZStack(alignment: .topLeading) {
                    Capsule().fill(fg.opacity(0.16)).frame(height: 12).offset(y: 14)
                    ForEach(Array(spans.enumerated()), id: \.offset) { _, s in
                        let high = s.emphasis == "high"
                        Capsule().fill(high ? fg : fg.opacity(0.30))
                            .frame(width: max(0, (s.to - s.from) * w), height: high ? 10 : 12)
                            .offset(x: s.from * w, y: high ? 15 : 14)
                    }
                    if let marker {
                        Circle().fill(fg).frame(width: 9, height: 9).offset(x: marker * w - 4.5, y: 0)
                    }
                }
            }
            .frame(height: 26)
            if !labels.isEmpty {
                GeometryReader { g in
                    ForEach(Array(labels.enumerated()), id: \.offset) { _, l in
                        Text(l.text).font(.system(size: 12).monospacedDigit()).foregroundStyle(fg.opacity(0.68))
                            .fixedSize().position(x: l.at * g.size.width, y: 8)
                    }
                }
                .frame(height: 16)
            }
        }
    }
}

struct ChartView: View {
    let kind: String
    let label: String?
    let points: [Double?]
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let label { Text(label).font(.system(size: 12)).opacity(0.68) }
            GeometryReader { g in
                let vals = points.compactMap { $0 }
                // Bars stand on zero; a line fills the height between its extremes.
                let hi = kind == "line" ? (vals.max() ?? 1) : max(1, vals.max() ?? 1)
                let lo = kind == "line" ? (vals.min() ?? 0) : min(0, vals.min() ?? 0)
                let step = g.size.width / CGFloat(max(1, points.count - 1))
                let y = { (v: Double) in g.size.height * (1 - (v - lo) / max(hi - lo, 1e-9)) }
                if kind == "line" {
                    Path { p in
                        var started = false
                        for (i, v) in points.enumerated() {
                            guard let v else { continue }
                            let pt = CGPoint(x: CGFloat(i) * step, y: y(v))
                            if started { p.addLine(to: pt) } else { p.move(to: pt); started = true }
                        }
                    }.stroke(lineWidth: 1.5)
                } else {
                    let bw = g.size.width / CGFloat(max(1, points.count))
                    ForEach(Array(points.enumerated()), id: \.offset) { i, v in
                        if let v { Rectangle().frame(width: bw - 2, height: g.size.height - y(v)).offset(x: CGFloat(i) * bw + 1, y: y(v)) }
                    }
                }
            }.frame(height: 40)
        }
    }
}
