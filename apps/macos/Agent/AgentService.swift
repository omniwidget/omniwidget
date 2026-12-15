// The agent's XPC listener (Shared/AgentProtocol.swift). Only processes
// signed by our own team may connect (the widget extension, the app).
import Foundation
import WidgetKit

@MainActor
final class AgentService: NSObject, NSXPCListenerDelegate {
    static let shared = AgentService()
    private var listener: NSXPCListener?

    func start() {
        guard listener == nil else { return }
        guard let name = AgentXPC.machServiceName else {
            NSLog("omniwidget agent: no OmniwidgetAgentMachService in Info.plist; not serving XPC")
            return
        }
        let listener = NSXPCListener(machServiceName: name)
        if let team = Bundle.main.object(forInfoDictionaryKey: "OmniwidgetTeamID") as? String, !team.isEmpty {
            listener.setConnectionCodeSigningRequirement(
                "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\"")
        }
        listener.delegate = self
        listener.resume()
        self.listener = listener
        NSLog("omniwidget agent: serving XPC")
    }

    nonisolated func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        connection.exportedInterface = AgentXPC.interface()
        connection.exportedObject = AgentEndpoint()
        connection.resume()
        return true
    }
}

/// One per connection; called on XPC's queues.
final class AgentEndpoint: NSObject, OmniwidgetAgentProtocol {
    func widgetJSON(instance: String, family: String, reply: @escaping (Data?) -> Void) {
        // Instance ids are file-name safe (A–Z a–z 0–9 . _ -); anything else isn't ours.
        guard !instance.isEmpty, !instance.hasPrefix("."),
              instance.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }) else {
            return reply(nil)
        }
        if let size = widgetSize(forFamily: family),
           let data = try? Data(contentsOf: DataDir.json(instance, size: size)) {
            return reply(data)
        }
        reply(try? Data(contentsOf: DataDir.json(instance)))
    }

    func refresh(reply: @escaping (Bool) -> Void) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                WidgetMirror.shared.sync()
                WidgetCenter.shared.reloadTimelines(ofKind: omniwidgetKind)
            }
            reply(true)
        }
    }

    func status(reply: @escaping ([String: String]) -> Void) {
        DispatchQueue.main.async {
            let state = MainActor.assumeIsolated { WidgetdSupervisor.shared.state }
            var out = ["dataDir": DataDir.url.path, "pid": "\(getpid())",
                       "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""]
            switch state {
            case let .running(pid): out["widgetd"] = "running (pid \(pid))"
            case .deferred: out["widgetd"] = "waiting: another widgetd has the data dir"
            case let .restarting(status): out["widgetd"] = "restarting (exited with \(status))"
            case .missing: out["widgetd"] = "missing from the app bundle"
            case .stopped: out["widgetd"] = "stopped"
            }
            reply(out)
        }
    }
}
