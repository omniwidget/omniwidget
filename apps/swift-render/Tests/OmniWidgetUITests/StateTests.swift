// WidgetState (IR.swift) against the cases packages/core/src/State.ts is
// tested with, so the companion, owrender and the WidgetKit extension agree
// with the web renderer.
import Foundation
import Testing
@testable import OmniWidgetUI

struct Cases: Decodable {
    struct Normalize: Decodable { let values: StateValues; let expect: StateValues }
    struct Apply: Decodable { let values: StateValues; let action: SetState; let expect: StateValues; let noop: Bool }
    struct Holds: Decodable { let values: StateValues; let when: StateCondition; let expect: Bool }
    struct Pages: Decodable { let values: StateValues; let page: Paging; let count: Int; let expect: [Int] }
    let vars: [StateVar]
    let normalize: [Normalize]
    let apply: [Apply]
    let holds: [Holds]
    let pages: [Pages]

    static func load() throws -> Cases {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("../../packages/core/test/fixtures/state/cases.json").standardizedFileURL
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
    }
}

@Test func normalize() throws {
    let cases = try Cases.load()
    for c in cases.normalize { #expect(WidgetState.normalize(cases.vars, c.values) == c.expect, "\(c.values)") }
}

@Test func apply() throws {
    let cases = try Cases.load()
    for c in cases.apply {
        #expect(WidgetState.apply(cases.vars, c.values, c.action) == c.expect, "\(c.values) \(c.action)")
        #expect(WidgetState.isNoop(cases.vars, c.values, c.action) == c.noop, "\(c.values) \(c.action)")
    }
}

@Test func holds() throws {
    let cases = try Cases.load()
    for c in cases.holds { #expect(WidgetState.holds(cases.vars, c.values, c.when) == c.expect, "\(c.values) \(c.when)") }
}

@Test func pages() throws {
    let cases = try Cases.load()
    for c in cases.pages {
        #expect(Array(WidgetState.pageRange(cases.vars, c.values, c.page, count: c.count)) == c.expect, "\(c.values) \(c.page)")
    }
}

@Test func selected() throws {
    let cases = try Cases.load()
    let week = SetState(name: "tab", op: "set", value: .string("week"))
    #expect(WidgetState.isSelected(cases.vars, ["tab": .string("week")], week))
    #expect(!WidgetState.isSelected(cases.vars, [:], week))
    #expect(!WidgetState.isSelected(cases.vars, [:], SetState(name: "page", op: "inc")))
}

@Test func relevanceDecodes() throws {
    let json = #"{"id":"w","title":"","size":"small","relevance":0.75,"root":{"_tag":"Text","text":"x"}}"#
    #expect(try JSONDecoder().decode(WidgetDocument.self, from: Data(json.utf8)).relevance == 0.75)
    let none = #"{"id":"w","title":"","size":"small","root":{"_tag":"Text","text":"x"}}"#
    #expect(try JSONDecoder().decode(WidgetDocument.self, from: Data(none.utf8)).relevance == nil)
}

@Test func runCommands() throws {
    let json = #"""
    {"id":"w","title":"","size":"small","root":{"_tag":"Stack","direction":"vertical","children":[
      {"_tag":"Button","label":"Go","action":{"_tag":"Run","command":"make deploy"}},
      {"_tag":"Stack","direction":"vertical","when":{"name":"t","equals":true},"children":[
        {"_tag":"List","items":[{"title":"a","action":{"_tag":"Run","command":"open ."}},{"title":"b","action":{"_tag":"OpenUrl","url":"https://x"}}]}]},
      {"_tag":"Button","label":"Ask","action":{"_tag":"Prompt","text":"hi"}}]}}
    """#
    #expect(try JSONDecoder().decode(WidgetDocument.self, from: Data(json.utf8)).root.runCommands == ["make deploy", "open ."])
}
