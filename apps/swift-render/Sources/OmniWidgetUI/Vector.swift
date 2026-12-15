// Vector graphics: draws the IR's `Vector` node (a normalized SVG subset)
// with a SwiftUI Canvas. Parsing, transforms, arcs and inheritance were all
// resolved in TypeScript (packages/core/src/Svg.ts); here we only draw paths
// and text, scaled into the frame like SVG's default
// `preserveAspectRatio="xMidYMid meet"`.
import SwiftUI

/// The widget colours a vector can refer to.
struct VectorColors {
    let fg: Color
    let bg: Color
    let tone: (Tone) -> Color

    func resolve(_ c: VectorColor) -> Color {
        switch c {
        case let .color(hex): Color(vectorHex: hex) ?? .black
        case let .tone(t): t == "background" ? bg : tone(Tone(rawValue: t) ?? .default)
        }
    }
}

extension Color {
    /// `#rrggbb` or `#rrggbbaa`.
    init?(vectorHex hex: String) {
        guard hex.hasPrefix("#") else { return nil }
        let s = hex.dropFirst()
        guard s.count == 6 || s.count == 8, let v = UInt64(s, radix: 16) else { return nil }
        let rgb = s.count == 8 ? v >> 8 : v
        let a = s.count == 8 ? Double(v & 0xFF) / 255 : 1
        self.init(.sRGB, red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255,
                  blue: Double(rgb & 0xFF) / 255, opacity: a)
    }
}

/// Normalized path data (`M x y L x y Q … C … Z`) as a `Path`.
func vectorPath(_ d: String) -> Path {
    var path = Path()
    let tokens = d.split(separator: " ")
    var i = 0
    func n(_ k: Int) -> CGFloat { CGFloat(Double(tokens[i + k]) ?? 0) }
    while i < tokens.count {
        switch tokens[i] {
        case "M" where i + 2 < tokens.count:
            path.move(to: CGPoint(x: n(1), y: n(2))); i += 3
        case "L" where i + 2 < tokens.count:
            path.addLine(to: CGPoint(x: n(1), y: n(2))); i += 3
        case "Q" where i + 4 < tokens.count:
            path.addQuadCurve(to: CGPoint(x: n(3), y: n(4)), control: CGPoint(x: n(1), y: n(2))); i += 5
        case "C" where i + 6 < tokens.count:
            path.addCurve(to: CGPoint(x: n(5), y: n(6)), control1: CGPoint(x: n(1), y: n(2)), control2: CGPoint(x: n(3), y: n(4))); i += 7
        case "Z":
            path.closeSubpath(); i += 1
        default:
            return path // malformed: draw what we have
        }
    }
    return path
}

struct VectorView: View {
    let graphic: VectorGraphic
    let colors: VectorColors

    var aspect: CGFloat {
        let vb = graphic.viewBox
        return vb.count == 4 && vb[3] > 0 ? CGFloat(vb[2] / vb[3]) : 1
    }

    var body: some View {
        let canvas = VectorCanvas(graphic: graphic, colors: colors)
            .accessibilityElement()
            .accessibilityLabel(graphic.label ?? "")
            .accessibilityHidden(graphic.label == nil)
        switch (graphic.width, graphic.height) {
        case let (w?, h?): canvas.frame(width: w, height: h)
        case let (w?, nil): canvas.frame(width: w, height: w / aspect)
        case let (nil, h?): canvas.frame(width: h * aspect, height: h)
        // No size: as wide as the space allows, keeping the aspect ratio (web: width 100%).
        case (nil, nil): canvas.aspectRatio(aspect, contentMode: .fit).frame(maxWidth: .infinity)
        }
    }
}

private struct VectorCanvas: View {
    let graphic: VectorGraphic
    let colors: VectorColors

    func gradient(_ stops: [GradientStop]) -> Gradient {
        Gradient(stops: stops.map { Gradient.Stop(color: colors.resolve($0.color).opacity($0.opacity ?? 1), location: $0.offset) })
    }

    func shading(_ paint: VectorPaint, opacity: Double) -> (GraphicsContext.Shading, Double) {
        switch paint {
        case let .solid(c):
            return (.color(colors.resolve(c).opacity(opacity)), 1)
        case let .linear(x1, y1, x2, y2, stops):
            return (.linearGradient(gradient(stops), startPoint: CGPoint(x: x1, y: y1), endPoint: CGPoint(x: x2, y: y2)), opacity)
        case let .radial(cx, cy, r, stops):
            return (.radialGradient(gradient(stops), center: CGPoint(x: cx, y: cy), startRadius: 0, endRadius: r), opacity)
        }
    }

    func weight(_ w: Int?) -> Font.Weight {
        switch w ?? 400 {
        case ..<150: .ultraLight
        case ..<250: .thin
        case ..<350: .light
        case ..<450: .regular
        case ..<550: .medium
        case ..<650: .semibold
        case ..<750: .bold
        case ..<850: .heavy
        default: .black
        }
    }

    var body: some View {
        Canvas { ctx, size in
            let vb = graphic.viewBox
            guard vb.count == 4, vb[2] > 0, vb[3] > 0 else { return }
            let scale = min(size.width / vb[2], size.height / vb[3])
            ctx.translateBy(x: (size.width - vb[2] * scale) / 2, y: (size.height - vb[3] * scale) / 2)
            ctx.scaleBy(x: scale, y: scale)
            ctx.translateBy(x: -vb[0], y: -vb[1])
            for item in graphic.items {
                switch item {
                case let .path(p):
                    let path = vectorPath(p.d)
                    if let fill = p.fill {
                        let (shade, alpha) = shading(fill, opacity: p.fillOpacity ?? 1)
                        var c = ctx
                        c.opacity = alpha
                        c.fill(path, with: shade, style: FillStyle(eoFill: p.fillRule == "evenodd"))
                    }
                    if let stroke = p.stroke, (p.strokeWidth ?? 1) > 0 {
                        let (shade, alpha) = shading(stroke, opacity: p.strokeOpacity ?? 1)
                        var c = ctx
                        c.opacity = alpha
                        let cap: CGLineCap = p.lineCap == "round" ? .round : p.lineCap == "square" ? .square : .butt
                        let join: CGLineJoin = p.lineJoin == "round" ? .round : p.lineJoin == "bevel" ? .bevel : .miter
                        c.stroke(path, with: shade, style: StrokeStyle(
                            lineWidth: p.strokeWidth ?? 1, lineCap: cap, lineJoin: join, miterLimit: p.miterLimit ?? 4,
                            dash: (p.dash ?? []).map { CGFloat($0) }, dashPhase: p.dashOffset ?? 0))
                    }
                case let .text(t):
                    guard let fill = t.fill else { continue }
                    var c = ctx
                    if let m = t.transform, m.count == 6 {
                        c.concatenate(CGAffineTransform(a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5]))
                    }
                    let (shade, alpha) = shading(fill, opacity: t.fillOpacity ?? 1)
                    c.opacity = alpha
                    var resolved = c.resolve(Text(t.text).font(.system(size: t.size, weight: weight(t.weight))))
                    resolved.shading = shade
                    let box = resolved.measure(in: CGSize(width: CGFloat.infinity, height: .infinity))
                    let baseline = resolved.firstBaseline(in: box)
                    let x = t.anchor == "middle" ? t.x - box.width / 2 : t.anchor == "end" ? t.x - box.width : t.x
                    let y: CGFloat = switch t.baseline {
                    case "middle": t.y - box.height / 2
                    case "hanging": t.y - (baseline - t.size * 0.72)
                    default: t.y - baseline
                    }
                    c.draw(resolved, in: CGRect(x: x, y: y, width: box.width, height: box.height))
                }
            }
        }
        .clipped()
    }
}
