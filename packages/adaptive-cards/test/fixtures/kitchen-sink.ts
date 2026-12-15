import { Ir } from "@omniwidget/core"

/** A synthetic widget with every node kind, style, tone and action. */
export const kitchenSink = new Ir.Widget({
  id: "kitchen-sink",
  title: "Every node",
  size: "large",
  root: {
    _tag: "Stack",
    direction: "vertical",
    gap: 4,
    children: [
      {
        _tag: "Stack",
        direction: "horizontal",
        justify: "between",
        align: "center",
        children: [
          { _tag: "Text", text: "Display *bold?*", style: "display" },
          { _tag: "Text", text: "Title", style: "title", tone: "accent" },
          { _tag: "Badge", label: "beta", tone: "warning" }
        ]
      },
      { _tag: "Text", text: "Headline", style: "headline", tone: "success" },
      { _tag: "Text", text: "- not a list item", style: "body", tone: "danger" },
      { _tag: "Text", text: "caption [x](y)", style: "caption", tone: "muted" },
      { _tag: "Text", text: "npm run build", style: "mono" },
      { _tag: "Text", text: "Plain", style: "body", tone: "warning" },
      { _tag: "Stat", label: "Pass rate", value: "98%", delta: "+2%", tone: "success" },
      { _tag: "Stat", label: "Queue", value: "3" },
      { _tag: "Gauge", label: "Runners busy", value: 0.7, tone: "warning" },
      { _tag: "Gauge", value: 0.25, variant: "ring" },
      { _tag: "Chart", kind: "line", label: "Builds/h", points: [0, 0.5, 0.25, null, 1] },
      { _tag: "Chart", kind: "bar", points: [1, 0] },
      {
        _tag: "List",
        items: [
          { title: "deploy-web", subtitle: "passed", accessory: "2m", action: { _tag: "OpenUrl", url: "https://ci.example/1" } },
          { title: "lint", icon: "https://ci.example/icon.png", action: { _tag: "Prompt", text: "Why did lint fail?" } },
          { title: "test", icon: "✅", accessory: "5m" }
        ]
      },
      {
        _tag: "Range",
        spans: [{ from: 0.25, to: 0.75, emphasis: "low" }, { from: 0.375, to: 0.625, emphasis: "high" }],
        marker: 0.5,
        labels: [{ at: 0.375, text: "Start" }, { at: 0.625, text: "End" }]
      },
      { _tag: "Image", src: "https://ci.example/graph.png", alt: "Graph" },
      {
        _tag: "Stack",
        direction: "horizontal",
        justify: "end",
        gap: 20,
        children: [
          { _tag: "Badge", label: "ok" },
          { _tag: "Badge", label: "muted", tone: "muted" }
        ]
      },
      { _tag: "Button", label: "Open", action: { _tag: "OpenUrl", url: "https://ci.example" } },
      { _tag: "Button", label: "Ask", action: { _tag: "Prompt", text: "Why did the last build fail?" } },
      { _tag: "Button", label: "Rerun", action: { _tag: "Run", command: "gh run rerun" } },
      {
        _tag: "Stack",
        direction: "vertical",
        justify: "end",
        align: "center",
        children: [
          { _tag: "Html", html: "<svg><text>Live map</text></svg>" },
          { _tag: "Raster", of: { _tag: "Text", text: "Snapshot me" } }
        ]
      }
    ]
  }
})
