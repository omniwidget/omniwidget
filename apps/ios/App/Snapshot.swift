// `-snapshot` launch argument: adds the sample widgets, runs the JSC engine
// on the live weather sample (Open-Meteo), syncs if paired, then draws every
// widget in every family with ImageRenderer and exits. Output goes to the
// app's Documents/snapshots (xcrun simctl get_app_container booted <bundle id> data):
//   engine-weather.json          inspect + preview + live build (IR per size, source status)
//   <origin>-<id>-<family>.png   one family
//   <origin>-<id>.png            all families of one widget on one sheet
//   snapshot.json                what was drawn, and any errors
import OmniWidgetUI
import SwiftUI
import UIKit
import WidgetKit

@MainActor
enum SnapshotRunner {
    static func run(model: AppModel) async {
        let out = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("snapshots")
        try? FileManager.default.removeItem(at: out)
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        var report: [String: Any] = ["appGroup": AppGroup.container?.path ?? "none"]
        var errors: [String] = []

        // 1. The engine, directly, on the live sample.
        if let engine = model.engine {
            do {
                let info = try engine.inspect(Samples.weather)
                let preview = try engine.preview(Samples.weather, id: "sample-weather", size: "small")
                let t = Date()
                let built = try await engine.build(Samples.weather, id: "sample-weather", sizes: PhoneLibrary.sizes)
                let ms = Int(Date().timeIntervalSince(t) * 1000)
                var widgets: [String: Any] = [:]
                for (size, data) in built.widgets { widgets[size] = try JSONSerialization.jsonObject(with: data) }
                let result: [String: Any] = [
                    "inspect": ["title": info.title, "size": info.size, "refresh": info.refresh ?? 0,
                                "sources": info.sources.map { ["name": $0.name, "source": $0.source, "available": $0.available] }],
                    "preview": try JSONSerialization.jsonObject(with: preview),
                    "build": ["ms": ms, "status": built.status.mapValues { ["state": $0.state, "message": $0.message ?? ""] }, "widgets": widgets],
                ]
                try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
                    .write(to: out.appendingPathComponent("engine-weather.json"))
                report["engineBuildMs"] = ms
            } catch {
                errors.append("engine: \(error)")
            }
        } else {
            errors.append("engine: \(model.engineError ?? "unavailable")")
        }

        // 2. The samples as phone widgets (live load included), and the Mac's if paired.
        for (id, html) in [("sample-weather", Samples.weather), ("sample-focus", Samples.focus), ("sample-maconly", Samples.macOnly)] {
            if await model.add(html: html, id: id) == nil { errors.append("add \(id): \(model.banner ?? "failed")") }
        }
        await model.refreshAll(force: false)
        if model.pairing != nil, let e = model.macInfo.error { errors.append("sync: \(e)") }

        // 3. Every widget, every family.
        var drawn: [String] = []
        for ref in Store.refs() {
            let base = "\(ref.origin.rawValue)-\(ref.id)"
            for f in phoneFamilies {
                guard let doc = Store.document(ref.key, size: irSize(for: f.family)) else { continue }
                let view = framed(FamilyFrame(doc: doc, family: f.family, size: f.size), accessory: f.family.isAccessory)
                if write(view, to: out.appendingPathComponent("\(base)-\(f.name).png")) { drawn.append("\(base)-\(f.name).png") }
            }
            let sheet = VStack(alignment: .leading, spacing: 14) {
                Text(ref.title).font(.headline)
                FamilyGallery(key: ref.key)
            }
            .padding(20)
            .frame(width: 420, alignment: .leading)
            .background(Color(white: 0.93))
            if write(sheet, to: out.appendingPathComponent("\(base).png")) { drawn.append("\(base).png") }
        }
        report["drawn"] = drawn
        report["errors"] = errors
        report["widgets"] = Store.refs().map(\.key)
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: out.appendingPathComponent("snapshot.json"))
        }
        print("omniwidget snapshot: \(drawn.count) images in \(out.path); errors: \(errors)")
        exit(errors.isEmpty ? 0 : 1)
    }

    private static func framed(_ v: some View, accessory: Bool) -> some View {
        v.padding(12).background(accessory ? Color(white: 0.18) : Color(white: 0.93))
    }

    private static func write(_ view: some View, to url: URL) -> Bool {
        let r = ImageRenderer(content: view)
        r.scale = 3
        guard let data = r.uiImage?.pngData() else { return false }
        return (try? data.write(to: url)) != nil
    }
}
