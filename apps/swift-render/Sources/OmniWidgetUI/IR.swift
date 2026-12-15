// Swift mirror of packages/core/src/Ir.ts. Decodes the JSON the TypeScript
// side encodes with Schema.encode(Widget).
import Foundation

public enum Tone: String, Decodable, Sendable { case `default`, muted, accent, success, warning, danger }

public enum Action: Decodable, Sendable {
    case openUrl(String), prompt(String), run(String)
    enum K: String, CodingKey { case _tag, url, text, command }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: ._tag) {
        case "OpenUrl": self = .openUrl(try c.decode(String.self, forKey: .url))
        case "Prompt": self = .prompt(try c.decode(String.self, forKey: .text))
        default: self = .run(try c.decode(String.self, forKey: .command))
        }
    }
}

// MARK: Widget-local state (packages/core/src/State.ts; docs/ir.md "State")

/// A state value: string, number or boolean.
public enum StateValue: Codable, Hashable, Sendable {
    case string(String), number(Double), bool(Bool)
    public init(from d: Decoder) throws {
        let c = try d.singleValueContainer()
        if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else { self = .string(try c.decode(String.self)) }
    }
    public func encode(to e: Encoder) throws {
        var c = e.singleValueContainer()
        switch self {
        case let .string(s): try c.encode(s)
        case let .number(n): try c.encode(n)
        case let .bool(b): try c.encode(b)
        }
    }
    /// A plain string for App Intent parameters ("week", "2", "true").
    public var stringValue: String {
        switch self {
        case let .string(s): s
        case let .number(n): n == n.rounded() ? String(Int(n)) : String(n)
        case let .bool(b): b ? "true" : "false"
        }
    }
}

/// One `Widget.state` variable: `type` is "number" (integers min…max), "string" (options) or "boolean".
public struct StateVar: Decodable, Sendable {
    public let name: String
    public let type: String
    public let `default`: StateValue
    public let min: Int?
    public let max: Int?
    public let options: [String]?

    /// Every value the variable can take, in order.
    public var domain: [StateValue] {
        switch type {
        case "number": Array((min ?? 0)...Swift.max(min ?? 0, max ?? (min ?? 0))).map { .number(Double($0)) }
        case "string": (options ?? []).map { .string($0) }
        default: [.bool(false), .bool(true)]
        }
    }
    /// Parses a value written as a string (from an App Intent parameter) for this variable.
    public func value(from string: String) -> StateValue? {
        switch type {
        case "number": Double(string).map { .number($0) }
        case "boolean": string == "true" ? .bool(true) : string == "false" ? .bool(false) : nil
        default: .string(string)
        }
    }
}

/// The `SetState` action: `set` to `value`, `inc`/`dec` by one (clamped), `toggle` a boolean.
public struct SetState: Codable, Hashable, Sendable {
    public let name: String
    public let op: String
    public let value: StateValue?
    public init(name: String, op: String, value: StateValue? = nil) {
        self.name = name
        self.op = op
        self.value = value
    }
}

public struct StateCondition: Decodable, Sendable { public let name: String; public let equals: StateValue }
public struct Paging: Decodable, Sendable { public let name: String; public let size: Int }

/// State values by variable name.
public typealias StateValues = [String: StateValue]

/// The same rules as packages/core/src/State.ts, so every surface agrees.
public enum WidgetState {
    /// Values for every variable: valid values kept, numbers clamped, the rest defaulted.
    public static func normalize(_ vars: [StateVar], _ values: StateValues) -> StateValues {
        var out: StateValues = [:]
        for v in vars {
            let x = values[v.name]
            if v.type == "number", case let .number(n)? = x {
                out[v.name] = .number(Double(Swift.min(v.max ?? 0, Swift.max(v.min ?? 0, Int(n.rounded())))))
            } else if let x, v.domain.contains(x) {
                out[v.name] = x
            } else {
                out[v.name] = v.default
            }
        }
        return out
    }

    /// The value `action` gives its variable, or nil when the variable or value isn't valid.
    public static func next(_ vars: [StateVar], _ current: StateValue?, _ action: SetState) -> StateValue? {
        guard let v = vars.first(where: { $0.name == action.name }) else { return nil }
        let domain = v.domain
        let cur = current.flatMap { domain.contains($0) ? $0 : nil } ?? v.default
        switch action.op {
        case "set":
            guard let value = action.value else { return nil }
            return domain.contains(value) ? value : nil
        case "inc", "dec":
            if v.type == "boolean" { return .bool(action.op == "inc") }
            guard let i = domain.firstIndex(of: cur) else { return nil }
            let j = Swift.min(domain.count - 1, Swift.max(0, i + (action.op == "inc" ? 1 : -1)))
            return domain[j]
        case "toggle":
            if case let .bool(b) = cur, v.type == "boolean" { return .bool(!b) }
            return nil
        default:
            return nil
        }
    }

    /// New values after `action`; invalid actions leave them unchanged.
    public static func apply(_ vars: [StateVar], _ values: StateValues, _ action: SetState) -> StateValues {
        var normal = normalize(vars, values)
        if let value = next(vars, normal[action.name], action) { normal[action.name] = value }
        return normal
    }

    /// Whether `action` would change nothing (draw it disabled).
    public static func isNoop(_ vars: [StateVar], _ values: StateValues, _ action: SetState) -> Bool {
        let normal = normalize(vars, values)
        guard let value = next(vars, normal[action.name], action) else { return true }
        return value == normal[action.name]
    }

    /// Whether a `set` button sets its variable's current value (draw it selected, like a tab).
    public static func isSelected(_ vars: [StateVar], _ values: StateValues, _ action: SetState) -> Bool {
        guard action.op == "set", let value = action.value, vars.contains(where: { $0.name == action.name }) else { return false }
        return normalize(vars, values)[action.name] == value
    }

    /// Whether a `Stack.when` condition holds. Conditions on undeclared variables never hold.
    public static func holds(_ vars: [StateVar], _ values: StateValues, _ condition: StateCondition) -> Bool {
        vars.contains { $0.name == condition.name } && normalize(vars, values)[condition.name] == condition.equals
    }

    /// The indexes of a paged list's items drawn: `[v × size, (v + 1) × size)` clipped to
    /// `count`, where `v` is the (normalized) page variable; the first page when it isn't declared.
    public static func pageRange(_ vars: [StateVar], _ values: StateValues, _ paging: Paging, count: Int) -> Range<Int> {
        var page = 0
        if case let .number(n)? = normalize(vars, values)[paging.name] { page = Swift.max(0, Int(n)) }
        let size = Swift.max(1, paging.size)
        let start = Swift.min(count, page * size)
        return start..<Swift.min(count, start + size)
    }
}

public struct ListItem: Decodable, Sendable {
    public let title: String
    public let subtitle: String?
    public let accessory: String?
    public let icon: String?
    public let action: Action?
    /// Set instead of `action` when the item's action is `SetState`.
    public let setState: SetState?

    enum K: String, CodingKey { case title, subtitle, accessory, icon, action }
    enum T: String, CodingKey { case _tag }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        title = try c.decode(String.self, forKey: .title)
        subtitle = try c.decodeIfPresent(String.self, forKey: .subtitle)
        accessory = try c.decodeIfPresent(String.self, forKey: .accessory)
        icon = try c.decodeIfPresent(String.self, forKey: .icon)
        let tag = c.contains(.action) ? try c.nestedContainer(keyedBy: T.self, forKey: .action).decode(String.self, forKey: ._tag) : nil
        if tag == "SetState" {
            action = nil
            setState = try c.decode(SetState.self, forKey: .action)
        } else {
            action = try c.decodeIfPresent(Action.self, forKey: .action)
            setState = nil
        }
    }
}
public struct Span: Decodable, Sendable { public let from: Double; public let to: Double; public let emphasis: String }
public struct RangeLabel: Decodable, Sendable { public let at: Double; public let text: String }

public indirect enum Node: Decodable, Sendable {
    case stack(direction: String, gap: Double?, align: String?, justify: String?, children: [Node])
    case raster(Node)
    case text(String, style: String, tone: Tone)
    case stat(label: String, value: String, delta: String?, tone: Tone)
    case gauge(label: String?, value: Double, variant: String, tone: Tone)
    case chart(ChartSpec)
    case list([ListItem])
    case image(src: String, alt: String?)
    case badge(String, tone: Tone)
    case button(String, Action)
    case range(spans: [Span], marker: Double?, labels: [RangeLabel])
    case html(String)
    /// Vector graphics (a normalized SVG subset), drawn natively.
    case vector(VectorGraphic)
    /// A Stack with `when`: drawn only while the condition holds.
    case conditional(StateCondition, Node)
    /// A Button whose action is `SetState`.
    case stateButton(String, SetState)
    /// A List with `page`.
    case pagedList([ListItem], Paging)

    enum K: String, CodingKey {
        case _tag, direction, gap, align, justify, children, of, text, style, tone, label, value, delta
        case kind, points, items, src, alt, action, spans, marker, labels, html, variant, when, page
    }
    enum T: String, CodingKey { case _tag }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        let tone = { (try? c.decode(Tone.self, forKey: .tone)) ?? .default }
        switch try c.decode(String.self, forKey: ._tag) {
        case "Stack":
            let stack = Node.stack(direction: try c.decode(String.self, forKey: .direction),
                                   gap: try c.decodeIfPresent(Double.self, forKey: .gap),
                                   align: try c.decodeIfPresent(String.self, forKey: .align),
                                   justify: try c.decodeIfPresent(String.self, forKey: .justify),
                                   children: try c.decode([Node].self, forKey: .children))
            if let when = try c.decodeIfPresent(StateCondition.self, forKey: .when) { self = .conditional(when, stack) } else { self = stack }
        case "Raster": self = .raster(try c.decode(Node.self, forKey: .of))
        case "Text": self = .text(try c.decode(String.self, forKey: .text),
                                  style: try c.decodeIfPresent(String.self, forKey: .style) ?? "body", tone: tone())
        case "Stat": self = .stat(label: try c.decode(String.self, forKey: .label), value: try c.decode(String.self, forKey: .value),
                                  delta: try c.decodeIfPresent(String.self, forKey: .delta), tone: tone())
        case "Gauge": self = .gauge(label: try c.decodeIfPresent(String.self, forKey: .label),
                                    value: try c.decode(Double.self, forKey: .value),
                                    variant: try c.decodeIfPresent(String.self, forKey: .variant) ?? "bar", tone: tone())
        case "Chart": self = .chart(try ChartSpec(from: d))
        case "Vector": self = .vector(try VectorGraphic(from: d))
        case "List":
            let items = try c.decode([ListItem].self, forKey: .items)
            if let page = try c.decodeIfPresent(Paging.self, forKey: .page) { self = .pagedList(items, page) } else { self = .list(items) }
        case "Image": self = .image(src: try c.decode(String.self, forKey: .src), alt: try c.decodeIfPresent(String.self, forKey: .alt))
        case "Badge": self = .badge(try c.decode(String.self, forKey: .label), tone: tone())
        case "Button":
            let label = try c.decode(String.self, forKey: .label)
            if try c.nestedContainer(keyedBy: T.self, forKey: .action).decode(String.self, forKey: ._tag) == "SetState" {
                self = .stateButton(label, try c.decode(SetState.self, forKey: .action))
            } else {
                self = .button(label, try c.decode(Action.self, forKey: .action))
            }
        case "Range": self = .range(spans: try c.decode([Span].self, forKey: .spans),
                                    marker: try c.decodeIfPresent(Double.self, forKey: .marker),
                                    labels: try c.decodeIfPresent([RangeLabel].self, forKey: .labels) ?? [])
        default: self = .html(try c.decodeIfPresent(String.self, forKey: .html) ?? "")
        }
    }
}

// MARK: Charts

/// One more data series of a chart.
public struct ChartSeries: Decodable, Sendable {
    public let name: String?
    public let points: [Double?]
    public let tone: Tone?
}

public struct ChartThreshold: Decodable, Sendable {
    public let value: Double
    public let label: String?
    public let tone: Tone?
}

/// The `Chart` node. Only `kind` and `points` are required (older charts have nothing else).
public struct ChartSpec: Decodable, Sendable {
    public let kind: String
    public let label: String?
    public let points: [Double?]
    public let name: String?
    public let tone: Tone?
    public let series: [ChartSeries]?
    public let xLabels: [String]?
    public let yAxis: Bool?
    public let threshold: ChartThreshold?
    public let min: Double?
    public let max: Double?

    /// The primary series followed by `series`.
    public var allSeries: [ChartSeries] {
        [ChartSeries(name: name, points: points, tone: tone)] + (series ?? [])
    }

    /// The value range drawn (same rule as `chartRange` in packages/web).
    public var range: (lo: Double, hi: Double) {
        var values = allSeries.flatMap { $0.points.compactMap { $0 } }
        if let threshold { values.append(threshold.value) }
        let bar = kind == "bar"
        let lo = min ?? (bar ? Swift.min(0, values.min() ?? 0) : values.min() ?? 0)
        var hi = max ?? (bar ? Swift.max(1, values.max() ?? 1) : values.max() ?? 1)
        if hi <= lo { hi = lo + 1 }
        return (lo, hi)
    }
}

// MARK: Vector graphics (packages/core/src/Svg.ts; docs/ir.md "Vector")

/// A literal colour (`#rrggbb` / `#rrggbbaa`) or a widget colour (a tone, or "background").
public enum VectorColor: Decodable, Sendable {
    case color(String), tone(String)
    enum K: String, CodingKey { case _tag, color, tone }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        if try c.decode(String.self, forKey: ._tag) == "Tone" { self = .tone(try c.decode(String.self, forKey: .tone)) }
        else { self = .color(try c.decode(String.self, forKey: .color)) }
    }
}

public struct GradientStop: Decodable, Sendable {
    public let offset: Double
    public let color: VectorColor
    public let opacity: Double?
}

/// How a shape is filled or stroked; gradient coordinates are in viewBox units.
public enum VectorPaint: Decodable, Sendable {
    case solid(VectorColor)
    case linear(x1: Double, y1: Double, x2: Double, y2: Double, stops: [GradientStop])
    case radial(cx: Double, cy: Double, r: Double, stops: [GradientStop])
    enum K: String, CodingKey { case _tag, x1, y1, x2, y2, cx, cy, r, stops }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: ._tag) {
        case "Linear":
            self = .linear(x1: try c.decode(Double.self, forKey: .x1), y1: try c.decode(Double.self, forKey: .y1),
                           x2: try c.decode(Double.self, forKey: .x2), y2: try c.decode(Double.self, forKey: .y2),
                           stops: try c.decode([GradientStop].self, forKey: .stops))
        case "Radial":
            self = .radial(cx: try c.decode(Double.self, forKey: .cx), cy: try c.decode(Double.self, forKey: .cy),
                           r: try c.decode(Double.self, forKey: .r), stops: try c.decode([GradientStop].self, forKey: .stops))
        default: self = .solid(try VectorColor(from: d))
        }
    }
}

public struct VectorPath: Decodable, Sendable {
    /// Normalized path data: absolute M, L, Q, C, Z separated by single spaces.
    public let d: String
    public let fill: VectorPaint?
    public let fillOpacity: Double?
    public let fillRule: String?
    public let stroke: VectorPaint?
    public let strokeOpacity: Double?
    public let strokeWidth: Double?
    public let lineCap: String?
    public let lineJoin: String?
    public let miterLimit: Double?
    public let dash: [Double]?
    public let dashOffset: Double?
}

public struct VectorText: Decodable, Sendable {
    public let text: String
    public let x: Double
    public let y: Double
    public let size: Double
    public let weight: Int?
    public let anchor: String?
    public let baseline: String?
    public let fill: VectorPaint?
    public let fillOpacity: Double?
    /// `[a, b, c, d, e, f]`, as in SVG.
    public let transform: [Double]?
}

public enum VectorItem: Decodable, Sendable {
    case path(VectorPath), text(VectorText)
    enum K: String, CodingKey { case _tag }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        if try c.decode(String.self, forKey: ._tag) == "Text" { self = .text(try VectorText(from: d)) }
        else { self = .path(try VectorPath(from: d)) }
    }
}

/// The `Vector` node: items drawn in order inside `viewBox` (`[x, y, width, height]`).
public struct VectorGraphic: Decodable, Sendable {
    public let viewBox: [Double]
    public let width: Double?
    public let height: Double?
    public let label: String?
    public let items: [VectorItem]
}

public struct Appearance: Decodable, Sendable { public let background: String?; public let foreground: String? }

public struct WidgetDocument: Decodable, Sendable {
    public let id: String
    public let title: String
    public let size: String
    public let appearance: Appearance?
    public let refresh: Double?
    /// How relevant the widget is right now, 0–1 (WidgetKit Smart Stacks); nil means no opinion.
    public let relevance: Double?
    /// Widget-local state variables (empty when the widget has none).
    public let state: [StateVar]?
    public let root: Node

    /// Every variable at its default.
    public var defaultState: StateValues { WidgetState.normalize(state ?? [], [:]) }
}

public extension Node {
    /// Every `Run` command in the tree (buttons and list items, in every state).
    var runCommands: [String] {
        let fromItems = { (items: [ListItem]) in items.compactMap { item -> String? in
            if case let .run(command)? = item.action { return command }
            return nil
        } }
        switch self {
        case let .stack(_, _, _, _, children): return children.flatMap(\.runCommands)
        case let .raster(inner), let .conditional(_, inner): return inner.runCommands
        case let .button(_, .run(command)): return [command]
        case let .list(items), let .pagedList(items, _): return fromItems(items)
        default: return []
        }
    }
}
