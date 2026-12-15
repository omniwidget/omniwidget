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

public struct ListItem: Decodable, Sendable {
    public let title: String
    public let subtitle: String?
    public let accessory: String?
    public let icon: String?
    public let action: Action?
}
public struct Span: Decodable, Sendable { public let from: Double; public let to: Double; public let emphasis: String }
public struct RangeLabel: Decodable, Sendable { public let at: Double; public let text: String }

public indirect enum Node: Decodable, Sendable {
    case stack(direction: String, gap: Double?, align: String?, justify: String?, children: [Node])
    case raster(Node)
    case text(String, style: String, tone: Tone)
    case stat(label: String, value: String, delta: String?, tone: Tone)
    case gauge(label: String?, value: Double, variant: String, tone: Tone)
    case chart(kind: String, label: String?, points: [Double?])
    case list([ListItem])
    case image(src: String, alt: String?)
    case badge(String, tone: Tone)
    case button(String, Action)
    case range(spans: [Span], marker: Double?, labels: [RangeLabel])
    case html(String)

    enum K: String, CodingKey {
        case _tag, direction, gap, align, justify, children, of, text, style, tone, label, value, delta
        case kind, points, items, src, alt, action, spans, marker, labels, html, variant
    }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        let tone = { (try? c.decode(Tone.self, forKey: .tone)) ?? .default }
        switch try c.decode(String.self, forKey: ._tag) {
        case "Stack":
            self = .stack(direction: try c.decode(String.self, forKey: .direction),
                          gap: try c.decodeIfPresent(Double.self, forKey: .gap),
                          align: try c.decodeIfPresent(String.self, forKey: .align),
                          justify: try c.decodeIfPresent(String.self, forKey: .justify),
                          children: try c.decode([Node].self, forKey: .children))
        case "Raster": self = .raster(try c.decode(Node.self, forKey: .of))
        case "Text": self = .text(try c.decode(String.self, forKey: .text),
                                  style: try c.decodeIfPresent(String.self, forKey: .style) ?? "body", tone: tone())
        case "Stat": self = .stat(label: try c.decode(String.self, forKey: .label), value: try c.decode(String.self, forKey: .value),
                                  delta: try c.decodeIfPresent(String.self, forKey: .delta), tone: tone())
        case "Gauge": self = .gauge(label: try c.decodeIfPresent(String.self, forKey: .label),
                                    value: try c.decode(Double.self, forKey: .value),
                                    variant: try c.decodeIfPresent(String.self, forKey: .variant) ?? "bar", tone: tone())
        case "Chart": self = .chart(kind: try c.decode(String.self, forKey: .kind), label: try c.decodeIfPresent(String.self, forKey: .label),
                                    points: try c.decode([Double?].self, forKey: .points))
        case "List": self = .list(try c.decode([ListItem].self, forKey: .items))
        case "Image": self = .image(src: try c.decode(String.self, forKey: .src), alt: try c.decodeIfPresent(String.self, forKey: .alt))
        case "Badge": self = .badge(try c.decode(String.self, forKey: .label), tone: tone())
        case "Button": self = .button(try c.decode(String.self, forKey: .label), try c.decode(Action.self, forKey: .action))
        case "Range": self = .range(spans: try c.decode([Span].self, forKey: .spans),
                                    marker: try c.decodeIfPresent(Double.self, forKey: .marker),
                                    labels: try c.decodeIfPresent([RangeLabel].self, forKey: .labels) ?? [])
        default: self = .html(try c.decodeIfPresent(String.self, forKey: .html) ?? "")
        }
    }
}

public struct Appearance: Decodable, Sendable { public let background: String?; public let foreground: String? }

public struct WidgetDocument: Decodable, Sendable {
    public let id: String
    public let title: String
    public let size: String
    public let appearance: Appearance?
    public let refresh: Double?
    public let root: Node
}
