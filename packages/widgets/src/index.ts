/**
 * Every widget that ships with omniwidget, in gallery order.
 *
 *   import { widgets, byId } from "@omniwidget/widgets"
 *
 * Safe to import in a browser: loaders declare the platform services they
 * need and the host provides them (core's Platform.ts). Every widget has
 * `sample` data so galleries can show it where its loader can't run.
 */
import type { Source } from "@omniwidget/core"
import { BatteriesWidget } from "@omniwidget/widget-batteries"
import { CountdownWidget } from "@omniwidget/widget-countdown"
import { GithubPrsWidget } from "@omniwidget/widget-github-prs"
import { HabitsWidget } from "@omniwidget/widget-habits"
import { NowPlayingWidget } from "@omniwidget/widget-now-playing"
import { SunWidget } from "@omniwidget/widget-sun"
import { SystemWidget } from "@omniwidget/widget-system"
import { WeatherWidget } from "@omniwidget/widget-weather"
import { WorldClocksWidget } from "@omniwidget/widget-world-clocks"

// Each source has its own settings and data types; the registry erases them.
export type AnyWidgetSource = Source.WidgetSource<any, any>

export const widgets: ReadonlyArray<AnyWidgetSource> = [
  SunWidget,
  WeatherWidget,
  WorldClocksWidget,
  CountdownWidget,
  SystemWidget,
  BatteriesWidget,
  NowPlayingWidget,
  GithubPrsWidget,
  HabitsWidget
]

export const byId = (id: string): AnyWidgetSource | undefined => widgets.find((w) => w.id === id)

/** Where each loader can run. */
export const runsIn: Record<string, ReadonlyArray<"browser" | "bun" | "macos">> = {
  "sunrise-sunset": ["browser", "bun"],
  weather: ["browser", "bun"],
  "world-clocks": ["browser", "bun"],
  countdown: ["browser", "bun"],
  system: ["macos"],
  batteries: ["macos"],
  "now-playing": ["macos"],
  "github-prs": ["bun"],
  habits: ["bun"]
}

export {
  BatteriesWidget,
  CountdownWidget,
  GithubPrsWidget,
  HabitsWidget,
  NowPlayingWidget,
  SunWidget,
  SystemWidget,
  WeatherWidget,
  WorldClocksWidget
}
