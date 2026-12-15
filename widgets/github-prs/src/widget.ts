/**
 * GitHub PRs — pull requests waiting for your review and your own open ones,
 * with CI and review state. One GraphQL search through the `gh` CLI, so it
 * uses whatever account `gh auth login` set up; no tokens in settings.
 */
import { Effect, Schema } from "effect"
import { Adapters, type Ir, type Source } from "@omniwidget/core"
import { run } from "./shell.ts"

export const Settings = Schema.Struct({
  /** Only these repositories ("owner/name"); empty means all. */
  repos: Schema.Array(Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/))),
  includeDrafts: Schema.Boolean,
  /** How many of each list to fetch. */
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))
})
export type Settings = typeof Settings.Type

export type Ci = "passing" | "failing" | "pending" | "none"
export type Review = "approved" | "changes" | "required" | "none"

export interface PullRequest {
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly url: string
  readonly author: string
  readonly isDraft: boolean
  readonly ci: Ci
  readonly review: Review
}

export interface PrsData {
  readonly toReview: { readonly total: number; readonly items: ReadonlyArray<PullRequest> }
  readonly mine: { readonly total: number; readonly items: ReadonlyArray<PullRequest> }
}

const Pr = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  isDraft: Schema.Boolean,
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  reviewDecision: Schema.NullOr(Schema.String),
  commits: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({
      commit: Schema.Struct({ statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })) })
    }))
  })
})
const Search = Schema.Struct({
  issueCount: Schema.Int,
  // Search can return non-PR nodes as {}; they're dropped below.
  nodes: Schema.Array(Schema.Union([Pr, Schema.Struct({})]))
})
/** The `gh api graphql` response for QUERY. */
export const Response = Schema.Struct({ data: Schema.Struct({ toReview: Search, mine: Search }) })
export const decodeResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(Response))

export const QUERY = `query($toReview: String!, $mine: String!, $first: Int!) {
  toReview: search(query: $toReview, type: ISSUE, first: $first) { ...prs }
  mine: search(query: $mine, type: ISSUE, first: $first) { ...prs }
}
fragment prs on SearchResultItemConnection {
  issueCount
  nodes { ... on PullRequest {
    number title url isDraft
    repository { nameWithOwner }
    author { login }
    reviewDecision
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  } }
}`

export const searches = (s: Settings) => {
  const common = ["is:pr", "is:open", "archived:false", "sort:updated-desc", ...(s.includeDrafts ? [] : ["draft:false"]), ...s.repos.map((r) => `repo:${r}`)]
  return { toReview: ["review-requested:@me", ...common].join(" "), mine: ["author:@me", ...common].join(" ") }
}

export const ci = (state: string | undefined): Ci =>
  state === "SUCCESS" ? "passing" : state === "FAILURE" || state === "ERROR" ? "failing" : state === "PENDING" || state === "EXPECTED" ? "pending" : "none"
export const review = (decision: string | null): Review =>
  decision === "APPROVED" ? "approved" : decision === "CHANGES_REQUESTED" ? "changes" : decision === "REVIEW_REQUIRED" ? "required" : "none"

export const fromResponse = (r: typeof Response.Type): PrsData => {
  const list = (s: typeof Search.Type) => ({
    total: s.issueCount,
    items: s.nodes.flatMap((n): Array<PullRequest> =>
      "number" in n
        ? [{
          repo: n.repository.nameWithOwner,
          number: n.number,
          title: n.title,
          url: n.url,
          author: n.author?.login ?? "ghost",
          isDraft: n.isDraft,
          ci: ci(n.commits.nodes[0]?.commit.statusCheckRollup?.state),
          review: review(n.reviewDecision)
        }]
        : []
    )
  })
  return { toReview: list(r.data.toReview), mine: list(r.data.mine) }
}

export const load = Effect.fnUntraced(function*(settings: Settings) {
  const q = searches(settings)
  const json = yield* run("github-prs", "gh", [
    "api", "graphql",
    "-f", `query=${QUERY}`,
    "-f", `toReview=${q.toReview}`,
    "-f", `mine=${q.mine}`,
    "-F", `first=${settings.limit}`
  ])
  const response = yield* decodeResponse(json).pipe(
    Effect.mapError((cause) => new Adapters.AdapterError({ adapter: "github-prs", message: "Unexpected response from gh api graphql", cause }))
  )
  return fromResponse(response)
})

// ── views ──────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const shortRepo = (repo: string) => repo.split("/")[1] ?? repo
const ciMark = (c: Ci) => (c === "passing" ? "✓" : c === "failing" ? "✗" : c === "pending" ? "●" : "")
const reviewText = (r: Review) => (r === "approved" ? "Approved" : r === "changes" ? "Changes" : r === "required" ? "Review" : "")

const item = (pr: PullRequest, accessory: string) =>
  `<li data-href="${esc(pr.url)}" data-accessory="${esc(accessory)}">${esc(pr.isDraft ? `Draft: ${pr.title}` : pr.title)}<small>${esc(`${shortRepo(pr.repo)} #${pr.number}`)}</small></li>`

export const counts = (items: ReadonlyArray<PullRequest>) => ({
  failing: items.filter((p) => p.ci === "failing").length,
  approved: items.filter((p) => p.review === "approved").length,
  changes: items.filter((p) => p.review === "changes").length
})

const badges = (items: ReadonlyArray<PullRequest>) => {
  const c = counts(items)
  return [
    c.failing ? `<mark data-tone="danger">${c.failing} failing</mark>` : "",
    c.changes ? `<mark data-tone="warning">${c.changes} ${c.changes === 1 ? "needs" : "need"} changes</mark>` : "",
    c.approved ? `<mark data-tone="success">${c.approved} ready</mark>` : ""
  ].filter(Boolean).join("")
}

/** The one thing about your PRs worth a glance, for the small size. */
const topBadge = (items: ReadonlyArray<PullRequest>) => {
  const c = counts(items)
  return c.failing
    ? `<mark data-tone="danger">${c.failing} failing</mark>`
    : c.changes
    ? `<mark data-tone="warning">${c.changes} ${c.changes === 1 ? "needs" : "need"} changes</mark>`
    : c.approved
    ? `<mark data-tone="success">${c.approved} ready to merge</mark>`
    : `<mark data-tone="success">All clear</mark>`
}

const section = (title: string, total: number, items: ReadonlyArray<PullRequest>, n: number, accessory: (p: PullRequest) => string, empty: string) =>
  `<div data-gap="8">
    <div data-direction="horizontal" data-justify="between" data-align="center"><h3>${title}</h3><mark data-tone="${total ? "accent" : "success"}">${total}</mark></div>
    ${items.length ? `<ul>${items.slice(0, n).map((p) => item(p, accessory(p))).join("")}</ul>` : `<p data-tone="muted">${empty}</p>`}
  </div>`

/**
 * Smart Stack relevance (0–1): high while reviews wait on you (more with each
 * one), middling when your own PRs need attention (failing or changes
 * requested), low when there is nothing to do.
 */
export const relevance = (d: PrsData): number => {
  if (d.toReview.total > 0) return Math.min(10, 5 + d.toReview.total) / 10
  const c = counts(d.mine.items)
  return c.failing + c.changes > 0 ? 0.4 : 0.1
}

export const view = (d: PrsData, size: Ir.Size): string => {
  const open = `<ow-widget title="GitHub PRs" relevance="${relevance(d)}" background="#F6F8FA" foreground="#1F2328">`
  const reviewAcc = (p: PullRequest) => ciMark(p.ci)
  const mineAcc = (p: PullRequest) => [ciMark(p.ci), reviewText(p.review)].filter(Boolean).join(" ")
  switch (size) {
    case "small":
      return `${open}<div data-justify="between">
        <div data-direction="horizontal" data-justify="between"><dl><dt>To review</dt><dd>${d.toReview.total}</dd><dt>Yours</dt><dd>${d.mine.total}</dd></dl></div>
        ${topBadge(d.mine.items)}
        <a href="https://github.com/pulls/review-requested">Review</a>
      </div></ow-widget>`
    case "medium":
    case "wide":
      return `${open}${section("Review requests", d.toReview.total, d.toReview.items, 3, reviewAcc, "Nothing waiting on you")}</ow-widget>`
    case "large":
      return `${open}<div data-justify="between">
        ${section("Review requests", d.toReview.total, d.toReview.items, 4, reviewAcc, "Nothing waiting on you")}
        ${section("Your pull requests", d.mine.total, d.mine.items, 4, mineAcc, "No open pull requests")}
        <div data-direction="horizontal" data-justify="between" data-align="center"><div data-direction="horizontal" data-gap="4">${badges(d.mine.items)}</div><a href="https://github.com/pulls">All PRs</a></div>
      </div></ow-widget>`
  }
}

// Fictional organisation, repositories and people.
const pr = (repo: string, number: number, title: string, author: string, c: Ci, r: Review, isDraft = false): PullRequest => ({
  repo, number, title, author, ci: c, review: r, isDraft, url: `https://github.com/${repo}/pull/${number}`
})

export const GithubPrsWidget: Source.WidgetSource<Settings, PrsData> = {
  id: "github-prs",
  title: "GitHub PRs",
  sizes: ["small", "medium", "large"],
  refresh: 300,
  config: Settings,
  defaults: { repos: [], includeDrafts: false, limit: 5 },
  load,
  view,
  sample: {
    toReview: {
      total: 4,
      items: [
        pr("lumen-labs/atlas", 482, "Fix race in cache eviction", "mira-k", "passing", "required"),
        pr("lumen-labs/atlas-web", 1290, "Dark mode for settings pages", "theo-v", "pending", "required"),
        pr("lumen-labs/infra", 77, "Bump Postgres to 17.2 in staging", "sam-o", "failing", "required"),
        pr("lumen-labs/atlas", 479, "Add retry budget to webhook sender", "jun-p", "passing", "changes")
      ]
    },
    mine: {
      total: 3,
      items: [
        pr("lumen-labs/atlas", 486, "Stream search results over SSE", "you", "passing", "approved"),
        pr("lumen-labs/atlas-web", 1288, "Keyboard shortcuts for the inbox", "you", "failing", "changes"),
        pr("lumen-labs/docs", 213, "Document the v3 import API", "you", "pending", "required")
      ]
    }
  }
}
