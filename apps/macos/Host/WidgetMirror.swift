// Mirrors widgetd's data dir into the App Group container — the only place the
// sandboxed widget extension can read — and tells WidgetKit to reload.
// widgetd itself is unchanged and keeps writing to its own data dir.
// Runs in whichever process hosts the widgets (Host.swift): the background
// agent when it's enabled, else Omniwidget.app. Never both.
import Foundation
import WidgetKit

@MainActor
final class WidgetMirror {
    static let shared = WidgetMirror()

    private var watchers: [PathWatcher] = []
    private var pending: DispatchWorkItem?
    private var observingRasterizer = false
    /// Also run the rasterizer when widgetd writes (the agent has no panels to do it).
    private var rasterize = false
    var isRunning: Bool { !watchers.isEmpty }

    func start(rasterize: Bool = false) {
        guard watchers.isEmpty else { return }
        guard let group = AppGroup.container else {
            NSLog("omniwidget: no App Group container (OmniwidgetAppGroup=\(AppGroup.id ?? "unset")); widgets won't update")
            return
        }
        NSLog("omniwidget: mirroring \(DataDir.url.path) → \(group.path)")
        self.rasterize = rasterize
        sync()
        if rasterize { Rasterizer.shared.schedule() }
        // New raster PNGs are written into subdirectories the watchers don't see.
        if !observingRasterizer {
            observingRasterizer = true
            Rasterizer.shared.onChange.append { [weak self] in
                guard let self, self.isRunning else { return }
                self.schedule()
            }
        }
        watchers = [
            PathWatcher(DataDir.url) { [weak self] in self?.schedule() },
            PathWatcher(DataDir.instancesFile, isDirectory: false) { [weak self] in self?.schedule() },
            PathWatcher(DataDir.instancesDir) { [weak self] in self?.schedule() },
        ]
    }

    func stop() {
        watchers = []
        pending?.cancel()
        pending = nil
    }

    /// widgetd writes several files per refresh; copy once they settle.
    private func schedule() {
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.sync()
                if self.rasterize { Rasterizer.shared.schedule() }
            }
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    /// Copies instances.json, instances/*.json (the IR in every size; the
    /// .html web tiles are useless to WidgetKit) and the raster PNGs in
    /// instances/*.raster/ when they differ, removes files widgetd (or the
    /// rasterizer) removed, and reloads the widget timelines if anything
    /// changed. Returns the number of files written or removed.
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

        /// Mirrors the files of `from` passing `keep` into `to`, and removes everything else in `to`
        /// (except the directories in `dirs`, which are mirrored the same way, one level down).
        func mirror(_ from: URL, _ to: URL, keep: (URL) -> Bool, dirs: (URL) -> Bool) {
            try? fm.createDirectory(at: to, withIntermediateDirectories: true)
            let entries = (try? fm.contentsOfDirectory(at: from, includingPropertiesForKeys: nil)) ?? []
            var names = Set<String>()
            for entry in entries {
                if dirs(entry) {
                    names.insert(entry.lastPathComponent)
                    mirror(entry, to.appendingPathComponent(entry.lastPathComponent, isDirectory: true),
                           keep: { $0.pathExtension == "png" }, dirs: { _ in false })
                } else if keep(entry) {
                    names.insert(entry.lastPathComponent)
                    copy(entry, to.appendingPathComponent(entry.lastPathComponent))
                }
            }
            for stale in (try? fm.contentsOfDirectory(at: to, includingPropertiesForKeys: nil)) ?? []
            where !names.contains(stale.lastPathComponent) {
                if (try? fm.removeItem(at: stale)) != nil { changes += 1 }
            }
        }

        if fm.fileExists(atPath: DataDir.instancesFile.path) {
            copy(DataDir.instancesFile, groupFile)
        } else if (try? fm.removeItem(at: groupFile)) != nil {
            changes += 1
        }
        mirror(DataDir.instancesDir, groupDir,
               keep: { $0.pathExtension == "json" }, dirs: { $0.pathExtension == "raster" })

        if changes > 0 { WidgetCenter.shared.reloadTimelines(ofKind: omniwidgetKind) }
        return changes
    }
}
