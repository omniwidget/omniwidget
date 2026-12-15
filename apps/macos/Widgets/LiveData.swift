// Fresh widget JSON straight from the background agent over XPC
// (Shared/AgentProtocol.swift), the way AirBuddy's widgets ask their helper.
// The agent reads widgetd's data dir directly, so this is never behind the
// App Group mirror. When the agent isn't enabled or doesn't answer within
// the timeout, the Provider falls back to the mirrored files (GroupStore).
// Raster snapshots still come from the App Group (the agent mirrors them).
import Foundation
import OmniWidgetUI

enum LiveData {
    /// How long a timeline request waits for the agent before using the App Group.
    static let timeout: TimeInterval = 0.75

    /// The instance's layout for `family` from the agent, or nil when the
    /// agent isn't reachable or has nothing for it.
    static func document(_ id: String, family: String) async -> FamilyDocument? {
        let data: Data? = await callAgent(timeout: timeout, fallback: nil) { agent, finish in
            agent.widgetJSON(instance: id, family: family) { finish($0) }
        }
        guard let data, let doc = try? JSONDecoder().decode(WidgetDocument.self, from: data) else { return nil }
        return FamilyDocument(doc: doc, rasters: AppGroup.raster(id, size: doc.size))
    }
}
