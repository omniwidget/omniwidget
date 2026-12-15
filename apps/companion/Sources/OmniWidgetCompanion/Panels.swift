// Borderless, non-activating panels — one per visible instance — and the
// model that keeps them in step with instances.json.
import AppKit
import SwiftUI

/// Window level for "on the desktop": just above the desktop icons, below normal windows.
let desktopLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)

final class WidgetPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Sits over the tile and turns any drag into a window move (web views would
/// otherwise swallow the mouse). Right-click offers Hide.
final class DragOverlay: NSView {
    var onHide: () -> Void = {}
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        let hide = NSMenuItem(title: "Hide", action: #selector(hideClicked), keyEquivalent: "")
        hide.target = self
        menu.addItem(hide)
        return menu
    }
    @objc private func hideClicked() { onHide() }
}

/// Converts between instances.json positions (top-left, y down, from the
/// top-left of the main screen) and AppKit frames (bottom-left, y up).
enum ScreenCoords {
    static var top: CGFloat { NSScreen.screens.first?.frame.maxY ?? 900 }
    static func frame(_ p: Position, _ size: CGSize) -> NSRect {
        NSRect(x: p.x, y: top - p.y - size.height, width: size.width, height: size.height)
    }
    static func position(_ frame: NSRect) -> Position {
        Position(x: frame.minX.rounded(), y: (top - frame.maxY).rounded())
    }
}

@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()

    @Published private(set) var instances: [InstanceModel] = []
    @Published private(set) var panelLevel: PanelLevel = .desktop
    @Published private(set) var fileMissing = false

    private var panels: [String: WidgetPanel] = [:]
    private var moveObservers: [String: NSObjectProtocol] = [:]
    private var pendingSaves: [String: DispatchWorkItem] = [:]
    private var watchers: [PathWatcher] = []

    func start() {
        Rasterizer.shared.onChange.append { [weak self] in self?.instances.forEach { $0.rastersChanged() } }
        reloadInstances()
        Rasterizer.shared.schedule()
        watchers = [
            PathWatcher(DataDir.url) { [weak self] in self?.reloadInstances() },
            PathWatcher(DataDir.instancesFile, isDirectory: false) { [weak self] in self?.reloadInstances() },
            PathWatcher(DataDir.instancesDir) { [weak self] in
                self?.reloadWidgets()
                Rasterizer.shared.schedule()
            },
        ]
    }

    // MARK: Reloading

    func reloadInstances() {
        guard let file = InstancesFile.load() else {
            fileMissing = !FileManager.default.fileExists(atPath: DataDir.instancesFile.path)
            return
        }
        fileMissing = false
        panelLevel = PanelLevel(rawValue: file.panelLevel ?? "") ?? .desktop
        let existing = Dictionary(uniqueKeysWithValues: instances.map { ($0.id, $0) })
        var next: [InstanceModel] = []
        var seen = Set<String>()
        for config in file.instances where seen.insert(config.id).inserted {
            if let model = existing[config.id], model.config.widget == config.widget, model.config.size == config.size {
                if model.config != config { model.config = config }
                next.append(model)
            } else {
                next.append(InstanceModel(config))
            }
        }
        instances = next
        syncPanels()
    }

    func reloadWidgets() {
        for model in instances { model.reload() }
    }

    // MARK: Panels

    private func syncPanels() {
        let ids = Set(instances.map(\.id))
        for (id, panel) in panels where !ids.contains(id) || panelModel(id)?.config.hidden == true || panelSizeChanged(id, panel) {
            closePanel(id)
        }
        for (index, model) in instances.enumerated() where model.config.hidden != true {
            let panel = panels[model.id] ?? makePanel(model, index: index)
            panel.level = panelLevel == .desktop ? desktopLevel : .floating
            if let p = model.config.position {
                let target = ScreenCoords.frame(p, pointSize(model.config.size))
                if abs(panel.frame.minX - target.minX) > 1 || abs(panel.frame.minY - target.minY) > 1 {
                    panel.setFrameOrigin(target.origin)
                }
            }
            panel.orderFront(nil)
        }
    }

    private func panelModel(_ id: String) -> InstanceModel? { instances.first { $0.id == id } }
    private func panelSizeChanged(_ id: String, _ panel: NSPanel) -> Bool {
        guard let m = panelModel(id) else { return true }
        return panel.frame.size != pointSize(m.config.size)
    }

    private func makePanel(_ model: InstanceModel, index: Int) -> WidgetPanel {
        let size = pointSize(model.config.size)
        let position = model.config.position ?? Position(x: Double(40 + index * 24), y: Double(60 + index * 24))
        let panel = WidgetPanel(contentRect: ScreenCoords.frame(position, size),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isFloatingPanel = panelLevel == .floating
        panel.hidesOnDeactivate = false
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        panel.title = model.title

        let container = NSView(frame: NSRect(origin: .zero, size: size))
        let host = NSHostingView(rootView: TileView(model: model))
        host.frame = container.bounds
        host.autoresizingMask = [.width, .height]
        let overlay = DragOverlay(frame: container.bounds)
        overlay.autoresizingMask = [.width, .height]
        let id = model.id
        overlay.onHide = { [weak self] in self?.setHidden(id, true) }
        container.addSubview(host)
        container.addSubview(overlay)
        panel.contentView = container

        moveObservers[id] = NotificationCenter.default.addObserver(
            forName: NSWindow.didMoveNotification, object: panel, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.scheduleSave(id) }
        }
        panels[id] = panel
        return panel
    }

    private func closePanel(_ id: String) {
        if let o = moveObservers.removeValue(forKey: id) { NotificationCenter.default.removeObserver(o) }
        panels.removeValue(forKey: id)?.close()
    }

    /// Saves a moved panel's position, once the drag has settled.
    private func scheduleSave(_ id: String) {
        pendingSaves[id]?.cancel()
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let panel = self.panels[id] else { return }
                let p = ScreenCoords.position(panel.frame)
                guard self.panelModel(id)?.config.position != p else { return }
                self.panelModel(id)?.config.position = p
                InstancesFile.updateInstance(id) { $0["position"] = ["x": p.x, "y": p.y] }
            }
        }
        pendingSaves[id] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: work)
    }

    // MARK: Menu actions

    func setHidden(_ id: String, _ hidden: Bool) {
        InstancesFile.updateInstance(id) { entry in
            if hidden { entry["hidden"] = true } else { entry.removeValue(forKey: "hidden") }
        }
        reloadInstances()
    }

    func showAll() {
        InstancesFile.update { root in
            guard var list = root["instances"] as? [[String: Any]] else { return }
            for i in list.indices { list[i].removeValue(forKey: "hidden") }
            root["instances"] = list
        }
        reloadInstances()
    }

    func setPanelLevel(_ level: PanelLevel) {
        InstancesFile.update { $0["panelLevel"] = level.rawValue }
        reloadInstances()
    }
}
