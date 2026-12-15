// owrender: IR JSON → PNG via SwiftUI's ImageRenderer.
//   owrender widget.json out.png [scale] [state-json]
// state-json sets widget-local state, e.g. '{"week":1}' (default: the defaults).
// Raster snapshots are read from widgetd's raster directory next to the JSON
// (`<id>.<size>.raster/<path>.png`) when it exists.
// macOS only (AppKit for PNG encoding); on other platforms it's an empty stub
// so the package still builds there.
#if canImport(AppKit)
import AppKit
import OmniWidgetUI
import SwiftUI

@MainActor
func run() throws {
    let args = CommandLine.arguments
    guard args.count >= 3 else {
        FileHandle.standardError.write("usage: owrender <widget.json> <out.png> [scale] [state-json]\n".data(using: .utf8)!)
        exit(2)
    }
    let input = URL(fileURLWithPath: args[1])
    let widget = try JSONDecoder().decode(WidgetDocument.self, from: Data(contentsOf: input))
    let state = args.count > 4 ? try JSONDecoder().decode(StateValues.self, from: Data(args[4].utf8)) : nil
    let rasters = rasterDirectory(forWidgetJSON: input, size: widget.size)
    let renderer = ImageRenderer(content: WidgetView(widget, state: state).environment(\.owRasterDirectory, rasters).padding(12))
    renderer.scale = args.count > 3 ? CGFloat(Double(args[3]) ?? 2) : 2
    guard let cg = renderer.cgImage else { throw NSError(domain: "owrender", code: 1) }
    let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])!
    try png.write(to: URL(fileURLWithPath: args[2]))
}

MainActor.assumeIsolated {
    do { try run() } catch {
        FileHandle.standardError.write("owrender: \(error)\n".data(using: .utf8)!)
        exit(1)
    }
}
#endif
