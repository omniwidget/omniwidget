import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Ir, Source } from "@omniwidget/core"
import { ci, decodeResponse, fromResponse, GithubPrsWidget, relevance, review, searches } from "../src/widget.ts"
import { Platform } from "@omniwidget/core"
/** Provides the platform for the current runtime (Bun under `bun test`). */
const runPromise = <A, E>(effect: Effect.Effect<A, E, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, Platform.layer))

// Shape of `gh api graphql` output for QUERY, with fictional data.
const node = (n: number, state: string | null, decision: string | null) => ({
  number: n,
  title: `Change ${n}`,
  url: `https://github.com/example-org/widgets/pull/${n}`,
  isDraft: n === 3,
  repository: { nameWithOwner: "example-org/widgets" },
  author: n === 2 ? null : { login: "example-user" },
  reviewDecision: decision,
  commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] }
})
const RESPONSE = JSON.stringify({
  data: {
    toReview: { issueCount: 12, nodes: [node(1, "SUCCESS", "REVIEW_REQUIRED"), {}, node(2, null, null)] },
    mine: { issueCount: 2, nodes: [node(3, "FAILURE", "CHANGES_REQUESTED"), node(4, "PENDING", "APPROVED")] }
  }
})

test("parses gh output, dropping non-PR nodes", async () => {
  const d = fromResponse(await runPromise(decodeResponse(RESPONSE)))
  expect(d.toReview.total).toBe(12)
  expect(d.toReview.items.map((p) => p.number)).toEqual([1, 2])
  expect(d.toReview.items[1]).toMatchObject({ author: "ghost", ci: "none", review: "none" })
  expect(d.mine.items.map((p) => [p.ci, p.review, p.isDraft])).toEqual([["failing", "changes", true], ["pending", "approved", false]])
})

test("rejects output that isn't the expected shape", async () => {
  const r = await runPromise(Effect.result(decodeResponse(`{"errors":[{"message":"Bad credentials"}]}`)))
  expect(r._tag).toBe("Failure")
})

test("state mapping", () => {
  expect([ci("SUCCESS"), ci("ERROR"), ci("EXPECTED"), ci(undefined)]).toEqual(["passing", "failing", "pending", "none"])
  expect([review("APPROVED"), review("CHANGES_REQUESTED"), review("REVIEW_REQUIRED"), review(null)]).toEqual(["approved", "changes", "required", "none"])
})

test("search queries follow the settings", () => {
  const q = searches({ repos: ["example-org/widgets"], includeDrafts: false, limit: 5 })
  expect(q.toReview).toContain("review-requested:@me")
  expect(q.toReview).toContain("draft:false")
  expect(q.mine).toContain("author:@me")
  expect(q.mine).toContain("repo:example-org/widgets")
  expect(searches({ repos: [], includeDrafts: true, limit: 5 }).mine).not.toContain("draft:")
})

test("every size renders; list items open the PR", () => {
  for (const size of GithubPrsWidget.sizes) {
    const w = Source.render(GithubPrsWidget, GithubPrsWidget.sample!, size)
    expect(() => Schema.decodeUnknownSync(Ir.Widget)(Schema.encodeSync(Ir.Widget)(w))).not.toThrow()
    const json = JSON.stringify(w.root)
    expect(json).toContain(`"_tag":"Badge"`)
    if (size !== "small") expect(json).toContain(`{"_tag":"OpenUrl","url":"https://github.com/lumen-labs/atlas/pull/482"}`)
  }
})

test("titles are escaped", () => {
  const sample = GithubPrsWidget.sample!
  const evil = { ...sample.toReview.items[0]!, title: `<script>alert("x")</script> & more` }
  const w = Source.render(GithubPrsWidget, { ...sample, toReview: { total: 1, items: [evil] } }, "medium")
  expect(JSON.stringify(w.root)).toContain(`<script>alert(\\"x\\")</script> & more`)
  expect(JSON.stringify(w.root)).not.toContain(`"_tag":"Html"`)
})

test("invalid settings are rejected", async () => {
  for (const s of [{ repos: ["not a repo"], includeDrafts: false, limit: 5 }, { repos: [], includeDrafts: false, limit: 0 }]) {
    const r = await runPromise(Effect.result(Source.build(GithubPrsWidget, "small", s)))
    expect(r._tag).toBe("Failure")
  }
})

test("relevance is high while reviews wait, for Smart Stacks", () => {
  const pr = (ci: "passing" | "failing", review: "approved" | "changes") =>
    ({ repo: "o/r", number: 1, title: "t", url: "https://github.com/o/r/pull/1", author: "a", isDraft: false, ci, review }) as const
  const data = (toReview: number, mine: ReadonlyArray<ReturnType<typeof pr>>) =>
    ({ toReview: { total: toReview, items: [] }, mine: { total: mine.length, items: mine } })
  expect(relevance(data(1, []))).toBe(0.6)
  expect(relevance(data(3, []))).toBe(0.8)
  expect(relevance(data(12, []))).toBe(1)
  expect(relevance(data(0, [pr("failing", "approved")]))).toBe(0.4)
  expect(relevance(data(0, [pr("passing", "approved")]))).toBe(0.1)
  const sample = GithubPrsWidget.sample!
  expect(Source.render(GithubPrsWidget, sample, "small").relevance).toBe(relevance(sample))
})
