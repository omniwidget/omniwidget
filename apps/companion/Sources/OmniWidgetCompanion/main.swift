// omniwidget companion: floating desktop widgets drawn from widgetd's output.
//   omniwidget-companion                  run the menu bar app
//   omniwidget-companion --snapshot <dir> render every instance to PNGs and exit
//   omniwidget-companion --settings [approvals]   run, with the Settings window open
import AppKit

let args = CommandLine.arguments
if let i = args.firstIndex(of: "--snapshot") {
    guard i + 1 < args.count else {
        FileHandle.standardError.write("usage: omniwidget-companion --snapshot <dir>\n".data(using: .utf8)!)
        exit(2)
    }
    let dir = URL(fileURLWithPath: args[i + 1], isDirectory: true)
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in
        exit(await Snapshot.run(to: dir))
    }
    app.run()
} else {
    CompanionApp.main()
}
