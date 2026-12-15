// The lock every writer of a data-dir file takes (widgetd's CLI and MCP
// server, the companion app), so their read-modify-writes don't lose each
// other's edits. Same convention as packages/daemon/src/Lock.ts:
//
//   <file>.lock   e.g. <dataDir>/instances.json.lock
//
// - Acquire: create it exclusively (O_CREAT | O_EXCL) containing
//   {"pid": <pid>, "at": <ms since the epoch>}.
// - Busy: retry with backoff, 5 ms doubling to 100 ms, each wait × 0.5–1.5
//   jitter, for up to ~2 s; then give up.
// - Stale: a lock whose `at` is more than 10 s ago (its modification time when
//   the content can't be read or parsed) is removed, then we retry.
// - Release: unlink, only if the file still contains exactly what we wrote.
// - Writes under the lock go to a temp file next to the target, renamed over it.
import Foundation

enum FileLock {
    static let staleAfterMs: Double = 10_000
    static let acquireTimeoutMs: Double = 2_000

    struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    static func lockURL(_ file: URL) -> URL { URL(fileURLWithPath: file.path + ".lock") }

    static func nowMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded(.down) }

    /// Runs `body` holding `<file>.lock`.
    static func withLock<T>(_ file: URL, _ body: () throws -> T) throws -> T {
        let lock = lockURL(file)
        let content = try acquire(lock)
        defer { release(lock, content: content) }
        return try body()
    }

    /// Takes the lock; returns what we wrote (checked on release).
    static func acquire(_ lock: URL) throws -> Data {
        let start = nowMs()
        var delay: Double = 5
        while true {
            let now = nowMs()
            let content = Data("{\"pid\":\(getpid()),\"at\":\(Int64(now))}".utf8)
            let fd = open(lock.path, O_CREAT | O_EXCL | O_WRONLY, 0o644)
            if fd >= 0 {
                let written = content.withUnsafeBytes { write(fd, $0.baseAddress, content.count) }
                close(fd)
                guard written == content.count else {
                    unlink(lock.path)
                    throw Failure("can't write \(lock.path)")
                }
                return content
            }
            guard errno == EEXIST else { throw Failure("can't create \(lock.path): \(String(cString: strerror(errno)))") }
            if let at = takenAt(lock), now - at > staleAfterMs {
                NSLog("omniwidget: removing stale lock \(lock.path) (taken \(Int((now - at) / 1000)) s ago)")
                unlink(lock.path)
                continue
            }
            if now - start >= acquireTimeoutMs { throw Failure("\(lock.path) is held by another process") }
            let wait = min(delay * Double.random(in: 0.5...1.5), max(1, acquireTimeoutMs - (now - start)))
            Thread.sleep(forTimeInterval: wait / 1000)
            delay = min(delay * 2, 100)
        }
    }

    /// When the lock was taken (ms): its `at`, else its modification time; nil when it's gone.
    static func takenAt(_ lock: URL) -> Double? {
        if let data = try? Data(contentsOf: lock),
           let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let at = (json["at"] as? NSNumber)?.doubleValue, at.isFinite, (json["pid"] as? NSNumber) != nil {
            return at
        }
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: lock.path),
              let modified = attrs[.modificationDate] as? Date else { return nil }
        return modified.timeIntervalSince1970 * 1000
    }

    /// Unlinks the lock if it still holds exactly what we wrote.
    static func release(_ lock: URL, content: Data) {
        guard (try? Data(contentsOf: lock)) == content else { return }
        unlink(lock.path)
    }

    /// Writes a sibling temp file and renames it over `url`.
    static func writeAtomically(_ data: Data, to url: URL) throws {
        let tmp = url.deletingLastPathComponent()
            .appendingPathComponent("\(url.lastPathComponent).\(getpid()).\(UUID().uuidString.prefix(8)).tmp")
        try data.write(to: tmp)
        guard rename(tmp.path, url.path) == 0 else {
            let message = String(cString: strerror(errno))
            try? FileManager.default.removeItem(at: tmp)
            throw Failure("can't replace \(url.path): \(message)")
        }
    }
}
