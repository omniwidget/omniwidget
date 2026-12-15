// Watches a directory or a file with a DispatchSource. Atomic writes (temp
// file + rename) change the directory, so a directory watch sees every widgetd
// update; a file watch catches in-place edits (editors, scripts) and follows
// the path when the file is replaced.
import Foundation

final class PathWatcher {
    private var source: DispatchSourceFileSystemObject?
    private let url: URL
    private let isDirectory: Bool
    private let onChange: () -> Void

    init(_ url: URL, isDirectory: Bool = true, onChange: @escaping () -> Void) {
        self.url = url
        self.isDirectory = isDirectory
        self.onChange = onChange
        start()
    }

    private func start() {
        if isDirectory { try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else {
            // A file that doesn't exist yet: try again shortly.
            if !isDirectory {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                    guard let self else { return }
                    self.start()
                    if self.source != nil { self.onChange() }
                }
            } else { NSLog("omniwidget: can't watch \(url.path)") }
            return
        }
        let src = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd, eventMask: [.write, .rename, .delete, .extend, .attrib], queue: .main)
        src.setEventHandler { [weak self] in
            guard let self else { return }
            // The path was replaced or removed: watch whatever is there now.
            if src.data.contains(.delete) || src.data.contains(.rename) {
                self.source?.cancel()
                self.source = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.start(); self.onChange() }
                return
            }
            self.onChange()
        }
        src.setCancelHandler { close(fd) }
        src.resume()
        source = src
    }

    deinit { source?.cancel() }
}
