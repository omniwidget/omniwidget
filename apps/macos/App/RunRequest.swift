// A widget's Run button. Widgets never run commands: the WidgetKit extension
// draws Run as a Link to
//   omniwidget://run?instance=<id>&command=<text>
// and this asks the user before running anything. Any app or web page can
// open that URL, so the command must also be a Run action in the instance's
// current IR (any size, any state); otherwise it's refused. Commands run as
// the user with /bin/sh -c in the home folder, like widgetd's shell sources.
import AppKit
import OmniWidgetUI

@MainActor
enum RunRequest {
    static func handle(_ urls: [URL]) {
        for url in urls where url.scheme == "omniwidget" && url.host == "run" { handle(url) }
    }

    static func handle(_ url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = { (name: String) in items.first { $0.name == name }?.value }
        guard let instance = query("instance"), let command = query("command"), !command.isEmpty else { return }
        NSApp.activate(ignoringOtherApps: true)
        guard let widget = commands(instance: instance), widget.commands.contains(command) else {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "Not run"
            alert.informativeText = "A link asked Omniwidget to run a command that isn't in the widget “\(instance)”:\n\n\(command)"
            alert.runModal()
            return
        }
        let alert = NSAlert()
        alert.messageText = "Run a command from “\(widget.title)”?"
        alert.informativeText = "\(command)\n\nIt runs as you, with /bin/sh, in your home folder."
        alert.addButton(withTitle: "Run")
        alert.addButton(withTitle: "Copy Command")
        alert.addButton(withTitle: "Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn:
            run(command, title: widget.title)
        case .alertSecondButtonReturn:
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(command, forType: .string)
        default:
            break
        }
    }

    /// The instance's title and every Run command in its IR, in every size widgetd built.
    static func commands(instance: String) -> (title: String, commands: Set<String>)? {
        guard !instance.isEmpty, !instance.contains("/"), !instance.hasPrefix(".") else { return nil }
        let files = [DataDir.json(instance)] + ["small", "medium", "large", "wide"].map { DataDir.json(instance, size: $0) }
        let docs = files.compactMap { url in
            (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(WidgetDocument.self, from: $0) }
        }
        guard let first = docs.first else { return nil }
        return (first.title.isEmpty ? instance : first.title, Set(docs.flatMap(\.root.runCommands)))
    }

    /// Runs `command` and shows how it went (exit status and the end of its output).
    static func run(_ command: String, title: String) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", command]
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch {
            NSAlert(error: error).runModal()
            return
        }
        // Read on a background queue until the pipe closes (a full pipe would block the command).
        DispatchQueue.global(qos: .userInitiated).async {
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            let output = String(decoding: data.suffix(4000), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            let status = process.terminationStatus
            DispatchQueue.main.async {
                let alert = NSAlert()
                alert.alertStyle = status == 0 ? .informational : .warning
                alert.messageText = status == 0 ? "Done: “\(title)”" : "Failed (exit \(status)): “\(title)”"
                alert.informativeText = output.isEmpty ? command : output
                NSApp.activate(ignoringOtherApps: true)
                alert.runModal()
            }
        }
    }
}
