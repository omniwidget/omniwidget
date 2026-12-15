// Runs the bundled engine in a real JSContext on macOS (same JavaScriptCore
// API as iOS) against a widget file, with live network:
//   apps/ios/engine/check.sh [widget.html] [sizes]
import Foundation

@main
struct Check {
    static func main() async {
        let args = CommandLine.arguments
        do {
            let script = try String(contentsOfFile: args[1], encoding: .utf8)
            let html = try String(contentsOfFile: args[2], encoding: .utf8)
            let sizes = (args.count > 3 ? args[3] : "small,medium,large").split(separator: ",").map(String.init)
            let start = Date()
            let engine = try DeclarativeEngine(script: script)
            print("loaded engine in \(Int(Date().timeIntervalSince(start) * 1000)) ms")
            let info = try engine.inspect(html)
            print("inspect: \(info.title) · \(info.size) · refresh \(info.refresh ?? 0)s · \(info.sources.map { "\($0.name)=\($0.source)\($0.available ? "" : " (unavailable)")" })")
            print("preview: \(String(decoding: try engine.preview(html, id: "check"), as: UTF8.self))")
            let t = Date()
            let built = try await engine.build(html, id: "check", sizes: sizes)
            print("build (\(Int(Date().timeIntervalSince(t) * 1000)) ms): status \(built.status.mapValues { $0.state })")
            for size in sizes { print("\(size): \(String(decoding: built.widgets[size] ?? Data(), as: UTF8.self))") }
            if args.count > 4 {
                try FileManager.default.createDirectory(atPath: args[4], withIntermediateDirectories: true)
                for (size, data) in built.widgets { try data.write(to: URL(fileURLWithPath: "\(args[4])/engine-\(size).json")) }
            }
        } catch {
            FileHandle.standardError.write("check failed: \(error)\n".data(using: .utf8)!)
            exit(1)
        }
    }
}
