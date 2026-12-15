// Charts with Swift Charts. Same geometry as the web renderer
// (packages/web/src/index.ts, `chart`): marks live in a 100 × 30 box
// stretched over a 40 pt plot; values map lo → 29 and hi → 1, bars and areas
// reach the bottom (30). So a zero-value bar is still a 1-unit sliver, as on
// the web.
import Charts
import SwiftUI

/// Short tick labels: 12, 1.5, 12k, 3.4M. Same rule as `chartTick` in packages/web.
func chartTick(_ v: Double) -> String {
    let a = abs(v)
    func trim(_ x: Double) -> String {
        let r = (x * 10).rounded() / 10
        return r == r.rounded() ? String(Int(r)) : String(r)
    }
    if a >= 1e6 { return "\(trim(v / 1e6))M" }
    if a >= 1e4 { return "\(trim(v / 1e3))k" }
    return v == v.rounded() ? String(Int(v)) : trim(v)
}

struct ChartView: View {
    let spec: ChartSpec
    let toneColor: (Tone) -> Color
    @Environment(\.owForeground) private var fg

    struct Bar: Identifiable { let id: Int; let x0: Double; let x1: Double; let v: Double; let color: Color }
    struct Point: Identifiable { let id: Int; let x: Double; let v: Double; let key: String; let color: Color }

    var colors: [Color] {
        spec.allSeries.enumerated().map { i, s in
            if let t = s.tone { return toneColor(t) }
            return i == 0 ? fg : fg.opacity(i == 1 ? 0.45 : 0.25)
        }
    }

    var count: Int { Swift.max(1, spec.allSeries.map(\.points.count).max() ?? 1) }

    var body: some View {
        let series = spec.allSeries
        let named = series.enumerated().filter { $0.element.name != nil }
        let showLegend = series.count > 1 && !named.isEmpty
        VStack(alignment: .leading, spacing: 4) {
            if spec.label != nil || showLegend {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let label = spec.label {
                        Text(label).font(.system(size: 12)).opacity(0.68).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    if showLegend {
                        HStack(spacing: 8) {
                            ForEach(named, id: \.offset) { i, s in
                                HStack(spacing: 3) {
                                    Circle().fill(colors[i]).frame(width: 6, height: 6)
                                    Text(s.name ?? "")
                                }
                            }
                        }
                        .font(.system(size: 10)).foregroundStyle(fg.opacity(0.68)).lineLimit(1).fixedSize()
                    }
                    if spec.label == nil { Spacer(minLength: 0) }
                }
            }
            HStack(alignment: .top, spacing: 4) {
                VStack(spacing: 3) {
                    plot.frame(height: 40)
                        .overlay { thresholdLabel }
                    if let labels = spec.xLabels, labels.contains(where: { !$0.isEmpty }) { xLabels(labels) }
                }
                if spec.yAxis == true { yLabels }
            }
        }
    }

    /// Maps a value to the 0–30 box (top origin), clamped to the range.
    func y(_ v: Double) -> Double {
        let (lo, hi) = spec.range
        return 29 - (Swift.min(hi, Swift.max(lo, v)) - lo) / (hi - lo) * 28
    }

    var plot: some View {
        let (lo, hi) = spec.range
        // The domain that puts lo at 29 and hi at 1 of 30, like the web's viewBox.
        let unit = (hi - lo) / 28
        let bottom = lo - unit
        let top = hi + unit
        let clamp = { (v: Double) in Swift.min(hi, Swift.max(lo, v)) }
        let series = spec.allSeries
        let colors = self.colors
        let n = count
        var bars: [Bar] = []
        var points: [Point] = []
        if spec.kind == "bar" {
            let slot = 100 / Double(n)
            let k = Double(series.count)
            let inner = series.count > 1 ? Swift.min(0.4, slot / 20) : 0
            let sub = (slot - 2) / k
            for (j, s) in series.enumerated() {
                for (i, p) in s.points.enumerated() {
                    guard let p else { continue }
                    let x = Double(i) * slot + 1 + Double(j) * sub
                    bars.append(Bar(id: bars.count, x0: x, x1: x + Swift.max(0.1, sub - inner), v: clamp(p), color: colors[j]))
                }
            }
        } else {
            let step = 100 / Double(Swift.max(1, n - 1))
            for (j, s) in series.enumerated() {
                var run = 0
                for (i, p) in s.points.enumerated() {
                    guard let p else { run += 1; continue }
                    points.append(Point(id: points.count, x: Double(i) * step, v: clamp(p), key: "\(j)-\(run)", color: colors[j]))
                }
            }
        }
        let grid = spec.yAxis == true ? [lo, (lo + hi) / 2, hi] : []
        let gridColor = fg.opacity(0.18)
        let area = spec.kind == "area"
        let threshold = spec.threshold.map { (value: clamp($0.value), color: toneColor($0.tone ?? .muted)) }
        return Chart {
            ChartView.gridMarks(grid, color: gridColor)
            ChartView.barMarks(bars, bottom: bottom)
            if area { ChartView.areaMarks(points, bottom: bottom) }
            ChartView.lineMarks(points)
            if let threshold {
                RuleMark(y: .value("threshold", threshold.value))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 2]))
                    .foregroundStyle(threshold.color)
            }
        }
        .chartXScale(domain: 0...100, range: .plotDimension(padding: 0))
        .chartYScale(domain: bottom...top, range: .plotDimension(padding: 0))
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
    }

    @ChartContentBuilder
    static func gridMarks(_ grid: [Double], color: Color) -> some ChartContent {
        ForEach(Array(grid.enumerated()), id: \.offset) { item in
            RuleMark(y: .value("grid", item.element))
                .lineStyle(StrokeStyle(lineWidth: 0.5))
                .foregroundStyle(color)
        }
    }

    @ChartContentBuilder
    static func barMarks(_ bars: [Bar], bottom: Double) -> some ChartContent {
        ForEach(bars) { (b: Bar) in
            RectangleMark(xStart: .value("x", b.x0), xEnd: .value("x", b.x1), yStart: .value("y", bottom), yEnd: .value("y", b.v))
                .foregroundStyle(b.color)
        }
    }

    @ChartContentBuilder
    static func areaMarks(_ points: [Point], bottom: Double) -> some ChartContent {
        ForEach(points) { (p: Point) in
            AreaMark(x: .value("x", p.x), yStart: .value("y", bottom), yEnd: .value("y", p.v), series: .value("s", p.key))
                .foregroundStyle(p.color.opacity(0.22))
        }
    }

    @ChartContentBuilder
    static func lineMarks(_ points: [Point]) -> some ChartContent {
        ForEach(points) { (p: Point) in
            LineMark(x: .value("x", p.x), y: .value("y", p.v), series: .value("s", p.key))
                .foregroundStyle(p.color)
                .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
        }
    }

    @ViewBuilder
    var thresholdLabel: some View {
        if let t = spec.threshold, let label = t.label {
            GeometryReader { g in
                Text(label).font(.system(size: 9)).foregroundStyle(toneColor(t.tone ?? .muted)).fixedSize()
                    .frame(width: g.size.width, alignment: .trailing)
                    // Above the rule, or below it when the rule is near the top (where the legend is).
                    .offset(y: y(t.value) < 10 ? g.size.height * y(t.value) / 30 + 1 : g.size.height * y(t.value) / 30 - 2 - 11)
            }
        }
    }

    func xLabels(_ labels: [String]) -> some View {
        let n = count
        let bar = spec.kind == "bar"
        let slot = 100 / Double(n)
        let step = 100 / Double(Swift.max(1, n - 1))
        return GeometryReader { g in
            let w = g.size.width
            ForEach(Array(labels.prefix(n).enumerated()), id: \.offset) { i, l in
                if !l.isEmpty {
                    let first = i == 0
                    let last = i == n - 1 && n > 1
                    let at = (bar ? (first ? 0 : last ? 100 : (Double(i) + 0.5) * slot) : Double(i) * step) / 100 * w
                    let text = Text(l).font(.system(size: 9)).foregroundStyle(fg.opacity(0.68)).fixedSize()
                    if first {
                        text.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).offset(x: at)
                    } else if last {
                        text.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing).offset(x: at - w)
                    } else {
                        text.position(x: at, y: g.size.height / 2)
                    }
                }
            }
        }
        .frame(height: 12)
    }

    var yLabels: some View {
        let (lo, hi) = spec.range
        return VStack(alignment: .trailing, spacing: 0) {
            Text(chartTick(hi))
            Spacer(minLength: 0)
            Text(chartTick((lo + hi) / 2))
            Spacer(minLength: 0)
            Text(chartTick(lo))
        }
        .font(.system(size: 9).monospacedDigit())
        .foregroundStyle(fg.opacity(0.68))
        .fixedSize(horizontal: true, vertical: false)
        .frame(height: 48)
        .padding(.vertical, -4)
    }
}
