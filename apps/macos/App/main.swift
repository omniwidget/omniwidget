// Omniwidget.app: the companion app (apps/companion, compiled in unchanged
// except for its main.swift, which this replaces) plus the WidgetKit host side.
//   Omniwidget                            menu bar app; hosts the widgets (widgetd + mirror into
//                                         the App Group) unless the background agent does (Background.swift)
//   Omniwidget --snapshot <dir>           companion panels to PNGs (as omniwidget-companion)
//   Omniwidget --widget-snapshot <dir>    mirror once, then every instance in every widget family to PNGs
//   omniwidget://run?instance=…&command=…  a widget's Run button: confirm, then run (App/RunRequest.swift)
import AppKit

func runOnce(_ work: @escaping @MainActor () async -> Int32) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in exit(await work()) }
    app.run()
    exit(0)
}

func option(_ flag: String) -> URL? {
    let args = CommandLine.arguments
    guard let i = args.firstIndex(of: flag) else { return nil }
    guard i + 1 < args.count else {
        FileHandle.standardError.write("usage: Omniwidget \(flag) <dir>\n".data(using: .utf8)!)
        exit(2)
    }
    return URL(fileURLWithPath: args[i + 1], isDirectory: true)
}

if let dir = option("--widget-snapshot") {
    runOnce { await WidgetSnapshot.run(to: dir) }
} else if let dir = option("--snapshot") {
    runOnce { await Snapshot.run(to: dir) }
} else {
    MainActor.assumeIsolated { AppDelegate.openURLs = RunRequest.handle }
    DispatchQueue.main.async { MainActor.assumeIsolated { Background.shared.start() } }
    CompanionApp.main()
}
