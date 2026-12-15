// What the Settings window reads from the data dir, and the widgetd CLI it
// runs for approvals:
//   <dataDir>/sources.json     every source: id, title, sizes, settings (JSON Schema), defaults (widgetd)
//   <dataDir>/pending.json     shell/mcp data sources waiting for approval (widgetd)
//   <dataDir>/approvals.json   approved specs, keyed by SHA-256 of what runs (widgetd approve)
//   <dataDir>/mcp.json         the MCP servers `mcp` sources may call
import Foundation

/// Loose JSON: what JSONSerialization gives.
typealias JSONObject = [String: Any]

func readJSONObject(_ url: URL) -> JSONObject? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? JSONObject
}

/// Canonical text for a JSON value (for comparing and as picker tags).
func jsonText(_ value: Any?) -> String {
    guard let value, !(value is NSNull) else { return "null" }
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .sortedKeys, .withoutEscapingSlashes]) {
        return String(decoding: data, as: UTF8.self)
    }
    return "\(value)"
}

struct SourceInfo {
    let id: String
    let title: String
    let kind: String
    let sizes: [String]
    let refresh: Double?
    /// `{ dialect, schema, definitions }` from Schema.toJsonSchemaDocument.
    let settings: JSONObject
    let defaults: JSONObject

    static func loadAll() -> [String: SourceInfo] {
        guard let file = readJSONObject(DataDir.sourcesFile), let list = file["sources"] as? [JSONObject] else { return [:] }
        var out: [String: SourceInfo] = [:]
        for s in list {
            guard let id = s["id"] as? String else { continue }
            out[id] = SourceInfo(
                id: id,
                title: s["title"] as? String ?? id,
                kind: s["kind"] as? String ?? "builtin",
                sizes: s["sizes"] as? [String] ?? ["small", "medium", "large", "wide"],
                refresh: (s["refresh"] as? NSNumber)?.doubleValue,
                settings: s["settings"] as? JSONObject ?? [:],
                defaults: s["defaults"] as? JSONObject ?? [:])
        }
        return out
    }
}

struct PendingRequest: Identifiable {
    let instance: String
    let widget: String
    let title: String
    let name: String
    let source: String
    let summary: String
    let hash: String
    var id: String { "\(instance)/\(hash)" }

    static func load() -> [PendingRequest] {
        guard let file = readJSONObject(DataDir.pendingFile), let list = file["pending"] as? [JSONObject] else { return [] }
        return list.compactMap { p in
            guard let instance = p["instance"] as? String, let hash = p["hash"] as? String else { return nil }
            return PendingRequest(instance: instance, widget: p["widget"] as? String ?? "", title: p["title"] as? String ?? "",
                                  name: p["name"] as? String ?? "", source: p["source"] as? String ?? "",
                                  summary: p["summary"] as? String ?? "", hash: hash)
        }
    }
}

struct ApprovalRecord: Identifiable {
    let hash: String
    let source: String
    let summary: String
    let approvedAt: String
    let widget: String?
    var id: String { hash }

    static func load() -> [ApprovalRecord] {
        guard let file = readJSONObject(DataDir.approvalsFile), let map = file["approvals"] as? [String: JSONObject] else { return [] }
        return map.map { hash, a in
            ApprovalRecord(hash: hash, source: a["source"] as? String ?? "", summary: a["summary"] as? String ?? "",
                           approvedAt: a["approvedAt"] as? String ?? "", widget: a["widget"] as? String)
        }.sorted { $0.approvedAt > $1.approvedAt }
    }
}

/// What a data source runs, in words, from its one-line summary
/// (`shell: <command>` or `MCP <server> → <tool>(<args>)`, Declarative.describe)
/// and the server's entry in mcp.json.
enum RunsExplanation {
    static func lines(source: String, summary: String) -> [String] {
        if source == "shell" {
            let command = summary.hasPrefix("shell: ") ? String(summary.dropFirst(7)) : summary
            return ["Runs “\(command)” with /bin/sh -c, as you, on every refresh. A command can do anything you can: read files, use the network, change things."]
        }
        if source == "mcp", let parsed = parseMcp(summary) {
            var out = ["Calls the tool “\(parsed.tool)” on the MCP server “\(parsed.server)” with arguments \(parsed.args.isEmpty ? "{}" : parsed.args), on every refresh. The server sees the arguments; what it returns is shown in the widget."]
            if let server = (readJSONObject(DataDir.mcpFile)?["mcpServers"] as? [String: JSONObject])?[parsed.server] {
                if let command = server["command"] as? String {
                    let args = (server["args"] as? [String] ?? []).joined(separator: " ")
                    out.append("The server is started as: \(command) \(args)")
                } else if let url = server["url"] as? String {
                    out.append("The server is at \(url)")
                }
            } else {
                out.append("“\(parsed.server)” isn't in mcp.json yet, so the call will fail until you add it.")
            }
            return out
        }
        return [summary]
    }

    static func parseMcp(_ summary: String) -> (server: String, tool: String, args: String)? {
        guard summary.hasPrefix("MCP "), let arrow = summary.range(of: " → ") else { return nil }
        let server = String(summary[summary.index(summary.startIndex, offsetBy: 4)..<arrow.lowerBound])
        let rest = summary[arrow.upperBound...]
        guard let open = rest.firstIndex(of: "("), rest.hasSuffix(")") else { return nil }
        return (server, String(rest[..<open]), String(rest[rest.index(after: open)..<rest.index(before: rest.endIndex)]))
    }
}

/// The widgetd CLI (`bun <repo>/packages/daemon/src/main.ts …`), so approving
/// here is exactly `widgetd approve`: same resolution, same hashing, same file.
enum DaemonCLI {
    /// `OMNIWIDGET_REPO`, else the checkout this app was built from.
    static var repo: URL? {
        let fm = FileManager.default
        var candidates: [URL] = []
        if let env = ProcessInfo.processInfo.environment["OMNIWIDGET_REPO"], !env.isEmpty {
            candidates.append(URL(fileURLWithPath: (env as NSString).expandingTildeInPath))
        }
        // apps/companion/Sources/OmniWidgetCompanion/Daemon.swift → the repository root.
        var built = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { built.deleteLastPathComponent() }
        candidates.append(built)
        return candidates.first { fm.fileExists(atPath: $0.appendingPathComponent("packages/daemon/src/main.ts").path) }
    }

    /// `OMNIWIDGET_BUN`, else the usual install locations.
    static var bun: URL? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let env = ProcessInfo.processInfo.environment["OMNIWIDGET_BUN"].map { [$0] } ?? []
        return (env + ["\(home)/.bun/bin/bun", "/opt/homebrew/bin/bun", "/usr/local/bin/bun"])
            .map { URL(fileURLWithPath: $0) }
            .first { FileManager.default.isExecutableFile(atPath: $0.path) }
    }

    /// The command line, for people (shown when it can't run).
    static func display(_ args: [String]) -> String {
        "bun packages/daemon/src/main.ts \(args.joined(separator: " "))"
    }

    struct Result { let ok: Bool; let output: String }

    /// A compiled widgetd shipped inside the app (Omniwidget.app's
    /// Contents/Helpers/widgetd), which needs neither bun nor the repository.
    static var embedded: URL? {
        let url = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/widgetd")
        return FileManager.default.isExecutableFile(atPath: url.path) ? url : nil
    }

    /// Runs the CLI off the main thread with this app's data dir.
    static func run(_ args: [String]) async -> Result {
        if let embedded { return await run(embedded, args, in: nil) }
        guard let repo, let bun else {
            return Result(ok: false, output: "Can't find \(repo == nil ? "the omniwidget repository (set OMNIWIDGET_REPO)" : "bun (set OMNIWIDGET_BUN)"). Run it yourself in the repository:\n  OMNIWIDGET_DATA_DIR=\"\(DataDir.url.path)\" \(display(args))")
        }
        return await run(bun, [repo.appendingPathComponent("packages/daemon/src/main.ts").path] + args, in: repo)
    }

    private static func run(_ executable: URL, _ arguments: [String], in directory: URL?) async -> Result {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                let process = Process()
                process.executableURL = executable
                process.arguments = arguments
                if let directory { process.currentDirectoryURL = directory }
                var env = ProcessInfo.processInfo.environment
                env["OMNIWIDGET_DATA_DIR"] = DataDir.url.path
                process.environment = env
                let pipe = Pipe()
                process.standardOutput = pipe
                process.standardError = pipe
                do {
                    try process.run()
                    let data = pipe.fileHandleForReading.readDataToEndOfFile()
                    process.waitUntilExit()
                    continuation.resume(returning: Result(ok: process.terminationStatus == 0,
                                                          output: String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)))
                } catch {
                    continuation.resume(returning: Result(ok: false, output: "\(error)"))
                }
            }
        }
    }
}

enum ApprovalsFile {
    /// Removes one approval by its key. Used to revoke an approval the CLI
    /// can't reach (its widget no longer has that source, or was deleted).
    /// Removing only ever takes rights away, and the file is replaced atomically.
    static func remove(hash: String) -> Bool {
        guard var root = readJSONObject(DataDir.approvalsFile), var map = root["approvals"] as? JSONObject else { return false }
        guard map.removeValue(forKey: hash) != nil else { return true }
        root["approvals"] = map
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return false }
        return (try? FileLock.writeAtomically(data + Data("\n".utf8), to: DataDir.approvalsFile)) != nil
    }
}
