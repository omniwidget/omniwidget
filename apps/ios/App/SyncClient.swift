// Sync from a Mac: widgetd's opt-in, read-only endpoint (packages/daemon/src/Sync.ts).
//
//   GET http://<host>:<port>/v1/snapshot     Authorization: Bearer <token>
//     → { protocol, generatedAt, instances: <instances.json>, documents: { <id>: <IR> } }
//
// The host and port are kept in the App Group's defaults; the token only in
// the Keychain (this device only, readable after first unlock so background
// refresh can use it). Pairing comes from the QR code / link `widgetd sync`
// prints (omniwidget://pair?host=…&port=…&token=…&name=…), or by hand. The Mac
// is also found over Bonjour (_omniwidget._tcp) when its address changes.
import Foundation
import Network
import Security

struct Pairing: Codable, Equatable {
    var host: String
    var port: Int
    var name: String?

    var baseURL: URL? {
        var c = URLComponents()
        c.scheme = "http"
        c.host = host
        c.port = port
        return c.url
    }

    /// From `omniwidget://pair?host=…&port=…&token=…&name=…`.
    static func from(url: URL) -> (Pairing, String)? {
        guard url.scheme == "omniwidget", url.host == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        let q = Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        guard let host = q["host"], !host.isEmpty, let token = q["token"], token.count >= 32 else { return nil }
        return (Pairing(host: host, port: Int(q["port"] ?? "") ?? 7787, name: q["name"]), token)
    }
}

enum Keychain {
    static let service = "dev.omniwidget.sync"
    static let account = "pairing-token"

    static func set(_ token: String) throws {
        delete()
        let status = SecItemAdd([
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: account,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData: Data(token.utf8),
        ] as CFDictionary, nil)
        guard status == errSecSuccess else { throw SyncError.keychain(status) }
    }

    static func get() -> String? {
        var out: CFTypeRef?
        let status = SecItemCopyMatching([
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: account,
            kSecReturnData: true,
            kSecMatchLimit: kSecMatchLimitOne,
        ] as CFDictionary, &out)
        guard status == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete() {
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account] as CFDictionary)
    }
}

enum SyncError: Error, CustomStringConvertible {
    case notPaired
    case keychain(OSStatus)
    case http(Int, String)
    case badResponse(String)

    var description: String {
        switch self {
        case .notPaired: "Not paired with a Mac"
        case let .keychain(s): "Keychain error \(s)"
        case .http(401, _): "The Mac refused the pairing token. Pair again (widgetd sync pair)."
        case let .http(code, message): "The Mac answered \(code): \(message)"
        case let .badResponse(m): "Unexpected answer from the Mac: \(m)"
        }
    }
}

enum SyncClient {
    static let pairingKey = "pairing"

    static var pairing: Pairing? {
        get { AppGroup.defaults.data(forKey: pairingKey).flatMap { try? JSONDecoder().decode(Pairing.self, from: $0) } }
        set {
            if let newValue, let data = try? JSONEncoder().encode(newValue) { AppGroup.defaults.set(data, forKey: pairingKey) }
            else { AppGroup.defaults.removeObject(forKey: pairingKey) }
        }
    }

    static func pair(_ p: Pairing, token: String) throws {
        try Keychain.set(token)
        pairing = p
    }

    static func unpair() {
        Keychain.delete()
        pairing = nil
        MacStore.clear()
    }

    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 10
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    /// Fetches the Mac's snapshot and mirrors it into the App Group. Returns the number of widgets.
    @discardableResult
    static func sync() async throws -> Int {
        guard var p = pairing, let token = Keychain.get() else { throw SyncError.notPaired }
        do {
            return try await fetch(p, token: token)
        } catch let error as URLError where p.name != nil {
            // The Mac may have a new address: look for it on Bonjour by name.
            guard let found = await Bonjour.resolve(name: p.name!, timeout: 4) else { throw error }
            p.host = found.host
            p.port = found.port
            pairing = p
            return try await fetch(p, token: token)
        }
    }

    private static func fetch(_ p: Pairing, token: String) async throws -> Int {
        guard let url = p.baseURL?.appendingPathComponent("v1/snapshot") else { throw SyncError.notPaired }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await session.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard code == 200 else {
                let message = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? ""
                throw SyncError.http(code, message)
            }
            guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let instances = object["instances"],
                  let documents = object["documents"] as? [String: Any] else { throw SyncError.badResponse("no snapshot") }
            var docs: [String: Data] = [:]
            for (id, doc) in documents { docs[id] = try JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys]) }
            try MacStore.apply(instancesJson: try JSONSerialization.data(withJSONObject: instances), documents: docs)
            var info = MacStore.info
            info.lastSync = Date()
            info.name = p.name
            info.error = nil
            MacStore.info = info
            return docs.count
        } catch {
            var info = MacStore.info
            info.error = String(describing: error)
            MacStore.info = info
            throw error
        }
    }
}

/// Finds widgetd sync endpoints (`_omniwidget._tcp`) on the local network.
enum Bonjour {
    static let type = "_omniwidget._tcp"

    struct Service: Hashable { let name: String; let endpoint: NWEndpoint }

    /// Browses for `seconds` and returns what it saw.
    static func browse(seconds: TimeInterval = 3) async -> [Service] {
        await withCheckedContinuation { k in
            let browser = NWBrowser(for: .bonjour(type: type, domain: nil), using: .tcp)
            let queue = DispatchQueue(label: "dev.omniwidget.bonjour")
            browser.start(queue: queue)
            queue.asyncAfter(deadline: .now() + seconds) {
                let found = browser.browseResults.compactMap { r -> Service? in
                    if case let .service(name, _, _, _) = r.endpoint { return Service(name: name, endpoint: r.endpoint) }
                    return nil
                }
                browser.cancel()
                k.resume(returning: found)
            }
        }
    }

    /// Resolves a service to an IPv4 host and port by connecting to it.
    static func resolve(_ endpoint: NWEndpoint, timeout: TimeInterval = 4) async -> (host: String, port: Int)? {
        await withCheckedContinuation { k in
            let params = NWParameters.tcp
            if let ip = params.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
            let connection = NWConnection(to: endpoint, using: params)
            let queue = DispatchQueue(label: "dev.omniwidget.bonjour.resolve")
            var done = false
            let finish: ((host: String, port: Int)?) -> Void = { r in
                guard !done else { return }
                done = true
                connection.cancel()
                k.resume(returning: r)
            }
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if case let .hostPort(host, port) = connection.currentPath?.remoteEndpoint {
                        var h = "\(host)"
                        if let i = h.firstIndex(of: "%") { h = String(h[..<i]) }
                        finish((h, Int(port.rawValue)))
                    } else { finish(nil) }
                case .failed, .cancelled: finish(nil)
                default: break
                }
            }
            connection.start(queue: queue)
            queue.asyncAfter(deadline: .now() + timeout) { finish(nil) }
        }
    }

    /// The service advertised as "omniwidget on <name>".
    static func resolve(name: String, timeout: TimeInterval) async -> (host: String, port: Int)? {
        let services = await browse(seconds: min(3, timeout))
        guard let s = services.first(where: { $0.name == "omniwidget on \(name)" }) else { return nil }
        return await resolve(s.endpoint, timeout: timeout)
    }
}
