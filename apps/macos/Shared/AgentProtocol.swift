// The XPC interface of the background agent (OmniwidgetAgent.app, a
// LaunchAgent registered with SMAppService; Agent/AgentService.swift). Its
// Mach service is `OmniwidgetAgentMachService` from Info.plist
// (= $(OMNIWIDGET_AGENT_MACH_SERVICE), "<app group>.agent"), declared in the
// job's MachServices, so launchd starts the agent on first lookup if needed.
// The widget extension asks it for fresh widget JSON (Widgets/LiveData.swift);
// the app asks for its status (App/Background.swift).
import Foundation

@objc(OmniwidgetAgentProtocol)
protocol OmniwidgetAgentProtocol {
    /// The newest encoded widget (IR JSON) widgetd wrote for `instance` in the
    /// layout for a WidgetKit `family` (systemSmall, …): `<id>.<size>.json`,
    /// else `<id>.json`. Read straight from widgetd's data dir, so it's never
    /// behind the App Group mirror. nil if there's none.
    func widgetJSON(instance: String, family: String, reply: @escaping (Data?) -> Void)

    /// Mirror the data dir now and reload every widget timeline.
    func refresh(reply: @escaping (Bool) -> Void)

    /// What the agent is doing, for Settings: "widgetd" (running, waiting,
    /// restarting, missing), "pid", "dataDir", "version".
    func status(reply: @escaping ([String: String]) -> Void)
}

enum AgentXPC {
    /// `OmniwidgetAgentMachService` from the running bundle's Info.plist.
    static let machServiceName: String? = {
        guard let name = Bundle.main.object(forInfoDictionaryKey: "OmniwidgetAgentMachService") as? String,
              !name.isEmpty, !name.hasPrefix(".") else { return nil }
        return name
    }()

    static func interface() -> NSXPCInterface {
        NSXPCInterface(with: OmniwidgetAgentProtocol.self)
    }
}

/// Calls the agent with a deadline: `body` gets the proxy and a `finish`
/// to call with the result; whichever comes first — the reply, an XPC error
/// (`fallback`) or the timeout (`fallback`) — wins, once.
func callAgent<T>(timeout: TimeInterval, fallback: T,
                  _ body: @escaping (OmniwidgetAgentProtocol, @escaping (T) -> Void) -> Void) async -> T {
    guard let name = AgentXPC.machServiceName else { return fallback }
    let connection = NSXPCConnection(machServiceName: name, options: [])
    connection.remoteObjectInterface = AgentXPC.interface()
    connection.resume()
    defer { connection.invalidate() }
    return await withCheckedContinuation { (continuation: CheckedContinuation<T, Never>) in
        let once = Once<T>(continuation)
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { once.finish(fallback) }
        let proxy = connection.remoteObjectProxyWithErrorHandler { _ in once.finish(fallback) }
        guard let agent = proxy as? OmniwidgetAgentProtocol else { return once.finish(fallback) }
        body(agent) { once.finish($0) }
    }
}

/// Resumes a continuation exactly once, from any thread.
private final class Once<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?
    init(_ continuation: CheckedContinuation<T, Never>) { self.continuation = continuation }
    func finish(_ value: T) {
        lock.lock()
        let c = continuation
        continuation = nil
        lock.unlock()
        c?.resume(returning: value)
    }
}
