// Runs omniwidget's declarative widget engine (packages/core/src/jsc/engine.ts,
// bundled by apps/ios/engine/build.ts) in JavaScriptCore, so a widget's HTML
// becomes IR on the phone, with live data from its `http` sources.
//
// The bundle expects a small native bridge (see packages/core/src/jsc/polyfills.ts):
//   __owNative.fetch(url, method, headersJson, timeoutMs, done)   URLSession, http(s) GET only
//   __owNative.log(message)
//   setTimeout / clearTimeout                                      DispatchQueue timers
// Everything JS runs on one serial queue; callbacks come back on it too.
import Foundation
import JavaScriptCore

public struct EngineSource: Codable, Sendable, Hashable {
    public let name: String
    public let source: String
    public let summary: String
    public let available: Bool
}

public struct EngineInspection: Decodable, Sendable {
    public let title: String
    public let size: String
    public let refresh: Double?
    public let sources: [EngineSource]
    public let errors: [String]
    public let warnings: [String]
}

public struct EngineStatus: Codable, Sendable, Hashable {
    public let state: String
    public let message: String?
}

/// The result of a live build: one encoded IR document per size.
public struct EngineBuild: Sendable {
    public let widgets: [String: Data]
    public let status: [String: EngineStatus]
    public let title: String
    public let refresh: Double?
}

public enum EngineError: Error, CustomStringConvertible {
    case missingBundle
    case script(String)
    case build(String)
    case timeout

    public var description: String {
        switch self {
        case .missingBundle: "omniwidget-engine.js is not in the app bundle"
        case let .script(m): "engine: \(m)"
        case let .build(m): m
        case .timeout: "the widget took too long to load"
        }
    }
}

public final class DeclarativeEngine: @unchecked Sendable {
    /// Responses larger than this are cut (the engine keeps at most 1 MB anyway).
    static let maxBody = 2_000_000

    private let queue = DispatchQueue(label: "dev.omniwidget.engine")
    private let session: URLSession
    private var context: JSContext!
    private var api: JSValue!
    private var timers: [Int: DispatchWorkItem] = [:]
    private var nextTimer = 1
    private var lastException: String?

    /// The engine script from the bundle (`omniwidget-engine.js`).
    public static func bundled(_ bundle: Bundle = .main) throws -> DeclarativeEngine {
        guard let url = bundle.url(forResource: "omniwidget-engine", withExtension: "js"),
              let script = try? String(contentsOf: url, encoding: .utf8) else { throw EngineError.missingBundle }
        return try DeclarativeEngine(script: script)
    }

    public init(script: String, session: URLSession? = nil) throws {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.httpAdditionalHeaders = ["User-Agent": "omniwidget-ios/1"]
        self.session = session ?? URLSession(configuration: config)
        try queue.sync { try setUp(script) }
    }

    deinit {
        for t in timers.values { t.cancel() }
    }

    // MARK: API

    public func inspect(_ html: String) throws -> EngineInspection {
        let json = try queue.sync { try callString("inspect", [html]) }
        return try JSONDecoder().decode(EngineInspection.self, from: Data(json.utf8))
    }

    /// The widget rendered with its `sample` data (no network).
    public func preview(_ html: String, id: String, size: String? = nil) throws -> Data {
        Data(try queue.sync { try callString("preview", [html, id, size ?? NSNull()]) }.utf8)
    }

    /// Loads the widget's http sources once and renders each size.
    public func build(_ html: String, id: String, sizes: [String], timeout: TimeInterval = 45) async throws -> EngineBuild {
        let json: String = try await withCheckedThrowingContinuation { (k: CheckedContinuation<String, Error>) in
            queue.async { [self] in
                var finished = false
                let finish: (Result<String, Error>) -> Void = { r in
                    guard !finished else { return }
                    finished = true
                    k.resume(with: r)
                }
                let done: @convention(block) (JSValue, JSValue) -> Void = { error, result in
                    if !error.isNull, !error.isUndefined { finish(.failure(EngineError.build(error.toString()))) }
                    else { finish(.success(result.toString())) }
                }
                let watchdog = DispatchWorkItem { finish(.failure(EngineError.timeout)) }
                queue.asyncAfter(deadline: .now() + timeout, execute: watchdog)
                lastException = nil
                api.objectForKeyedSubscript("build").call(withArguments: [html, id, sizes.joined(separator: ","), JSValue(object: done, in: context) as Any])
                if let e = lastException { watchdog.cancel(); finish(.failure(EngineError.script(e))) }
            }
        }
        struct Raw: Decodable {
            let widgets: [String: JSONValue]
            let status: [String: EngineStatus]
            let title: String
            let refresh: Double?
        }
        let raw = try JSONDecoder().decode(Raw.self, from: Data(json.utf8))
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        var widgets: [String: Data] = [:]
        for (size, w) in raw.widgets { widgets[size] = try encoder.encode(w) }
        return EngineBuild(widgets: widgets, status: raw.status, title: raw.title, refresh: raw.refresh)
    }

    // MARK: Setup (on queue)

    private func setUp(_ script: String) throws {
        guard let context = JSContext() else { throw EngineError.script("no JSContext") }
        self.context = context
        context.name = "omniwidget engine"
        context.exceptionHandler = { [weak self] _, exception in
            let message = exception?.toString() ?? "unknown error"
            let stack = exception?.objectForKeyedSubscript("stack")?.toString() ?? ""
            self?.lastException = stack.isEmpty || stack == "undefined" ? message : "\(message)\n\(stack)"
        }

        let setTimeout: @convention(block) (JSValue, JSValue) -> Int = { [weak self] fn, ms in
            guard let self else { return 0 }
            let id = self.nextTimer
            self.nextTimer += 1
            let delay = ms.isNumber ? max(0, ms.toDouble()) : 0
            let item = DispatchWorkItem { [weak self] in
                self?.timers[id] = nil
                if fn.isObject { fn.call(withArguments: []) }
            }
            self.timers[id] = item
            self.queue.asyncAfter(deadline: .now() + delay / 1000, execute: item)
            return id
        }
        let clearTimeout: @convention(block) (JSValue) -> Void = { [weak self] id in
            guard id.isNumber, let self else { return }
            self.timers.removeValue(forKey: Int(id.toInt32()))?.cancel()
        }
        context.setObject(setTimeout, forKeyedSubscript: "setTimeout" as NSString)
        context.setObject(clearTimeout, forKeyedSubscript: "clearTimeout" as NSString)

        let native = JSValue(newObjectIn: context)!
        let log: @convention(block) (String) -> Void = { NSLog("[omniwidget engine] %@", $0) }
        let fetch: @convention(block) (String, String, String, Double, JSValue) -> Void = { [weak self] url, method, headers, timeoutMs, done in
            self?.fetch(url: url, method: method, headersJson: headers, timeoutMs: timeoutMs, done: done)
        }
        native.setObject(log, forKeyedSubscript: "log" as NSString)
        native.setObject(fetch, forKeyedSubscript: "fetch" as NSString)
        context.setObject(native, forKeyedSubscript: "__owNative" as NSString)

        context.evaluateScript(script, withSourceURL: URL(string: "omniwidget-engine.js"))
        if let e = lastException { throw EngineError.script(e) }
        guard let api = context.objectForKeyedSubscript("omniwidget"), api.isObject else {
            throw EngineError.script("the bundle did not define globalThis.omniwidget")
        }
        self.api = api
    }

    private func callString(_ method: String, _ args: [Any]) throws -> String {
        lastException = nil
        let result = api.objectForKeyedSubscript(method).call(withArguments: args)
        if let e = lastException { throw EngineError.script(e) }
        guard let result, result.isString else { throw EngineError.script("\(method) returned nothing") }
        return result.toString()
    }

    // MARK: Native fetch (http and https GET only)

    private func fetch(url: String, method: String, headersJson: String, timeoutMs: Double, done: JSValue) {
        let fail: (String) -> Void = { [weak self] message in
            self?.queue.async { _ = done.call(withArguments: [message, 0, "{}", "", url]) }
        }
        guard let u = URL(string: url), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            fail("only http and https URLs can be fetched"); return
        }
        guard method == "GET" || method == "HEAD" else { fail("only GET is supported"); return }
        var request = URLRequest(url: u)
        request.httpMethod = method
        request.timeoutInterval = max(1, min(120, timeoutMs / 1000))
        if let data = headersJson.data(using: .utf8),
           let headers = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
            for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        }
        session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            if let error { fail(error.localizedDescription); return }
            let http = response as? HTTPURLResponse
            var headers: [String: String] = [:]
            for (k, v) in http?.allHeaderFields ?? [:] { headers[String(describing: k).lowercased()] = String(describing: v) }
            let headersOut = (try? JSONSerialization.data(withJSONObject: headers)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            let bytes = (data ?? Data()).prefix(Self.maxBody)
            let body = String(decoding: bytes, as: UTF8.self)
            let finalUrl = response?.url?.absoluteString ?? url
            self.queue.async { done.call(withArguments: [NSNull(), http?.statusCode ?? 200, headersOut, body, finalUrl]) }
        }.resume()
    }
}

/// Any JSON value, to re-encode the engine's output document by document.
enum JSONValue: Codable, Sendable {
    case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])

    init(from d: Decoder) throws {
        let c = try d.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to e: Encoder) throws {
        var c = e.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case let .bool(b): try c.encode(b)
        case let .number(n): try c.encode(n)
        case let .string(s): try c.encode(s)
        case let .array(a): try c.encode(a)
        case let .object(o): try c.encode(o)
        }
    }
}
