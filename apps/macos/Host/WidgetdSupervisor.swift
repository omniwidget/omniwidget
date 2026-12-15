// Runs the widgetd embedded in Omniwidget.app (Contents/Helpers/widgetd, a
// `bun build --compile` binary) and restarts it when it stops:
//
// - crash or error exit: again after 1 s, doubling to 60 s; a run that lasted
//   a minute resets the backoff;
// - exit 75: another widgetd already holds the data dir's lock
//   (packages/daemon/src/Singleton.ts; e.g. `bun run daemon` in a terminal):
//   check again every 15 s, so ours takes over when that one stops.
//
// widgetd gets the same environment as us (so the same data dir rule:
// OMNIWIDGET_DATA_DIR, else ~/Library/Application Support/omniwidget), a PATH
// with the usual tool locations (launchd's is minimal; shell data sources need
// more), and OMNIWIDGET_PARENT_PID so it never outlives us. Output
// goes to ~/Library/Logs/Omniwidget/widgetd.log.
import Foundation

@MainActor
final class WidgetdSupervisor {
    static let shared = WidgetdSupervisor()

    /// widgetd's exit code when another daemon has the data dir (Singleton.ts).
    static let alreadyRunningExit: Int32 = 75

    enum State: Equatable {
        case stopped
        case running(pid: Int32)
        /// Another widgetd has the data dir; retrying.
        case deferred
        /// Exited; restarting after a delay.
        case restarting(status: Int32)
        case missing
    }

    private(set) var state: State = .stopped
    private var process: Process?
    private var wanted = false
    private var backoff: TimeInterval = 1
    private var startedAt = Date()
    private var retry: DispatchWorkItem?

    /// `OMNIWIDGET_WIDGETD`, else `Contents/Helpers/widgetd` of the app bundle
    /// we're in (or, for the agent, the app bundle around it).
    static var executable: URL? {
        let fm = FileManager.default
        if let env = ProcessInfo.processInfo.environment["OMNIWIDGET_WIDGETD"], !env.isEmpty {
            return URL(fileURLWithPath: (env as NSString).expandingTildeInPath)
        }
        var bundle = Bundle.main.bundleURL
        for _ in 0..<5 {
            let candidate = bundle.appendingPathComponent("Contents/Helpers/widgetd")
            if fm.isExecutableFile(atPath: candidate.path) { return candidate }
            bundle.deleteLastPathComponent()
        }
        return nil
    }

    static var logFile: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Omniwidget/widgetd.log")
    }

    func start() {
        wanted = true
        if process == nil, retry == nil { launch() }
    }

    /// Stops widgetd and waits (briefly) for it to exit, so a host taking over
    /// right after finds the data dir's lock free.
    func stop() {
        wanted = false
        retry?.cancel()
        retry = nil
        guard let process else { state = .stopped; return }
        process.terminate()
        let deadline = Date().addingTimeInterval(3)
        while process.isRunning, Date() < deadline { usleep(20_000) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        self.process = nil
        state = .stopped
    }

    private func launch() {
        retry = nil
        guard wanted else { return }
        guard let executable = Self.executable else {
            NSLog("omniwidget: no embedded widgetd in \(Bundle.main.bundleURL.path); not starting one")
            state = .missing
            return
        }
        let process = Process()
        process.executableURL = executable
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extra = ["\(home)/.bun/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        let path = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        env["PATH"] = (path + extra.filter { !path.contains($0) }).joined(separator: ":")
        env["OMNIWIDGET_PARENT_PID"] = "\(getpid())"
        process.environment = env
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        if let log = Self.openLog() {
            process.standardOutput = log
            process.standardError = log
        }
        process.terminationHandler = { [weak self] ended in
            let status = ended.terminationStatus
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.ended(ended, status: status) } }
        }
        do {
            try process.run()
        } catch {
            NSLog("omniwidget: can't start \(executable.path): \(error)")
            schedule(after: nextBackoff(), state: .restarting(status: -1))
            return
        }
        self.process = process
        startedAt = Date()
        state = .running(pid: process.processIdentifier)
        NSLog("omniwidget: started widgetd (pid \(process.processIdentifier)) for \(DataDir.url.path)")
    }

    private func ended(_ ended: Process, status: Int32) {
        guard ended === process else { return }
        process = nil
        guard wanted else { state = .stopped; return }
        if status == Self.alreadyRunningExit {
            backoff = 1
            schedule(after: 15, state: .deferred)
            return
        }
        if Date().timeIntervalSince(startedAt) > 60 { backoff = 1 }
        let delay = nextBackoff()
        NSLog("omniwidget: widgetd exited (\(status)); restarting in \(Int(delay)) s")
        schedule(after: delay, state: .restarting(status: status))
    }

    private func nextBackoff() -> TimeInterval {
        let delay = backoff
        backoff = min(backoff * 2, 60)
        return delay
    }

    private func schedule(after delay: TimeInterval, state: State) {
        self.state = state
        let work = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.launch() } }
        retry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    /// Appends to the log, starting it over past 5 MB.
    private static func openLog() -> FileHandle? {
        let fm = FileManager.default
        let url = logFile
        try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let size = (try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int, size > 5_000_000 {
            try? fm.removeItem(at: url)
        }
        if !fm.fileExists(atPath: url.path) { fm.createFile(atPath: url.path, contents: nil) }
        guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
        handle.seekToEndOfFile()
        return handle
    }
}
