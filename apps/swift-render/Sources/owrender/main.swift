// owrender: IR JSON → PNG via SwiftUI's ImageRenderer.
//   owrender widget.json out.png [scale] [state-json]
// state-json sets widget-local state, e.g. '{"week":1}' (default: the defaults).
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
    let widget = try JSONDecoder().decode(WidgetDocument.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
    let state = args.count > 4 ? try JSONDecoder().decode(StateValues.self, from: Data(args[4].utf8)) : nil
    let renderer = ImageRenderer(content: WidgetView(widget, state: state).padding(12))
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
