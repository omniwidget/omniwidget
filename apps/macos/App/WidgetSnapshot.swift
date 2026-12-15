// --widget-snapshot <dir>: mirror the data dir into the App Group once, then
// render every instance — read back from the App Group, as the extension
// reads it, with the layout widgetd built for each family's size and the
// raster snapshots (rasterized first, like the running app does) — in every widget family, with the extension's own content view in
// a WidgetKit-like frame (16 pt content margins, container background,
// rounded corners). Writes <dir>/<id>-<family>.png and <dir>/widgets.png.
import AppKit
import OmniWidgetUI
import SwiftUI

@MainActor
enum WidgetSnapshot {
    static func run(to dir: URL, scale: CGFloat = 2) async -> Int32 {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let group = AppGroup.container else {
            FileHandle.standardError.write("no App Group container (OmniwidgetAppGroup=\(AppGroup.id ?? "unset"))\n".data(using: .utf8)!)
            return 1
        }
        let rasters = await Rasterizer.shared.runAll()
        if rasters > 0 { print("rasterized \(rasters) node(s)") }
        let changed = WidgetMirror.shared.sync()
        print("mirrored \(DataDir.url.path) → \(group.path) (\(changed) files changed)")

        let instances = GroupStore.instances()
        guard !instances.isEmpty else {
            FileHandle.standardError.write("no instances in the App Group; run widgetd first\n".data(using: .utf8)!)
            return 1
        }
        var rows: [(id: String, doc: WidgetDocument, families: [FamilyDocument])] = []
        var failures = 0
        for instance in instances {
            guard let doc = GroupStore.document(instance.id) else {
                print("skip \(instance.id): no widget JSON in the App Group")
                failures += 1
                continue
            }
            let families = widgetFamilySizes.map { family, _ in
                GroupStore.document(instance.id, family: family) ?? FamilyDocument(doc: doc, rasters: nil)
            }
            rows.append((instance.id, doc, families))
            for ((family, size), found) in zip(widgetFamilySizes, families) {
                let out = dir.appendingPathComponent("\(instance.id)-\(family).png")
                if write(WidgetFrame(doc: found.doc, rasters: found.rasters, size: size), to: out, scale: scale) {
                    print("\(instance.id) (\(instance.size)) as \(family), \(found.doc.size) layout → \(out.path)")
                } else {
                    failures += 1
                }
            }
        }

        // Everything on one sheet: a row per instance, a column per family.
        let sheet = VStack(alignment: .leading, spacing: 20) {
            ForEach(rows, id: \.id) { row in
                VStack(alignment: .leading, spacing: 6) {
                    Text("\(row.id) · \(row.doc.size)").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
                    HStack(alignment: .top, spacing: 20) {
                        ForEach(Array(widgetFamilySizes.enumerated()), id: \.offset) { i, family in
                            WidgetFrame(doc: row.families[i].doc, rasters: row.families[i].rasters, size: family.size).shadow(color: .black.opacity(0.3), radius: 8, y: 3)
                        }
                    }
                }
            }
        }
        .padding(24)
        .background(Color(red: 0.16, green: 0.2, blue: 0.27))
        let sheetURL = dir.appendingPathComponent("widgets.png")
        if write(sheet, to: sheetURL, scale: scale) { print("sheet → \(sheetURL.path)") }
        return failures == 0 ? 0 : 1
    }

    static func write(_ view: some View, to url: URL, scale: CGFloat) -> Bool {
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        guard let cg = renderer.cgImage,
              let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]) else { return false }
        return (try? png.write(to: url)) != nil
    }
}

/// What WidgetKit does around OmniwidgetEntryView: the family's frame, default
/// content margins and the container background, clipped to the widget shape.
struct WidgetFrame: View {
    let doc: WidgetDocument
    var rasters: URL? = nil
    let size: CGSize
    var body: some View {
        InstanceWidgetContent(doc: doc, rasters: rasters)
            .padding(16)
            .frame(width: size.width, height: size.height)
            .background(doc.backgroundColor)
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}
