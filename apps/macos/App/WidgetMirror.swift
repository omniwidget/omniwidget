// Mirrors widgetd's data dir into the App Group container — the only place the
// sandboxed widget extension can read — and tells WidgetKit to reload.
// widgetd itself is unchanged and keeps writing to its own data dir.
import Foundation
import WidgetKit

@MainActor
final class WidgetMirror {
    static let shared = WidgetMirror()

    private var watchers: [PathWatcher] = []
    private var pending: DispatchWorkItem?

    func start() {
        guard let group = AppGroup.container else {
            NSLog("omniwidget: no App Group container (OmniwidgetAppGroup=\(AppGroup.id ?? "unset")); widgets won't update")
            return
        }
        NSLog("omniwidget: mirroring \(DataDir.url.path) → \(group.path)")
        sync()
        watchers = [
            PathWatcher(DataDir.url) { [weak self] in self?.schedule() },
            PathWatcher(DataDir.instancesFile, isDirectory: false) { [weak self] in self?.schedule() },
            PathWatcher(DataDir.instancesDir) { [weak self] in self?.schedule() },
        ]
    }

    /// widgetd writes several files per refresh; copy once they settle.
    private func schedule() {
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { _ = self?.sync() } }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    /// Copies instances.json and instances/*.json (the IR; the .html web tiles
    /// are useless to WidgetKit) when they differ, removes files widgetd
    /// removed, and reloads the widget timelines if anything changed.
    /// Returns the number of files written or removed.
    @discardableResult
    func sync() -> Int {
        guard let groupFile = AppGroup.instancesFile, let groupDir = AppGroup.instancesDir else { return 0 }
        let fm = FileManager.default
        try? fm.createDirectory(at: groupDir, withIntermediateDirectories: true)
        var changes = 0

        func copy(_ from: URL, _ to: URL) {
            guard let data = try? Data(contentsOf: from) else { return }
            if (try? Data(contentsOf: to)) == data { return }
            do { try data.write(to: to, options: .atomic); changes += 1 } catch {
                NSLog("omniwidget: can't write \(to.path): \(error)")
            }
        }

        if fm.fileExists(atPath: DataDir.instancesFile.path) {
            copy(DataDir.instancesFile, groupFile)
        } else if (try? fm.removeItem(at: groupFile)) != nil {
            changes += 1
        }

        let sources = ((try? fm.contentsOfDirectory(at: DataDir.instancesDir, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" }
        let names = Set(sources.map(\.lastPathComponent))
        for src in sources { copy(src, groupDir.appendingPathComponent(src.lastPathComponent)) }
        for stale in (try? fm.contentsOfDirectory(at: groupDir, includingPropertiesForKeys: nil)) ?? []
        where !names.contains(stale.lastPathComponent) {
            if (try? fm.removeItem(at: stale)) != nil { changes += 1 }
        }

        if changes > 0 { WidgetCenter.shared.reloadTimelines(ofKind: omniwidgetKind) }
        return changes
    }
}
