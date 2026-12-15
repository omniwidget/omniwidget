/**
 * The platform for Raycast's extension runtime (Node). Imported statically so
 * Raycast's bundler includes it; the generated widgets pass it to `loadCard`.
 */
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import * as NodeServices from "@effect/platform-node/NodeServices"
import type { Platform } from "@omniwidget/core"

export const nodePlatform: Layer.Layer<Platform.Services> = Layer.merge(NodeServices.layer, FetchHttpClient.layer)
