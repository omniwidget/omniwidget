// Interactive widget buttons (macOS 14+). WidgetKit only runs Links and App
// Intents, so SetState buttons become `Button(intent:)` with this intent. It
// runs in the extension's own process (no app, no network): it applies the
// action with the same rules as every other surface (`WidgetState.apply`),
// stores the values, and WidgetKit then reloads the timeline, which draws the
// widget again with them. OpenUrl, Prompt and Run are Links
// (Shared/WidgetContent.swift).
import AppIntents
import OmniWidgetUI
import SwiftUI
import WidgetKit

struct SetWidgetStateIntent: AppIntent {
    static var title: LocalizedStringResource = "Change Widget View"
    static var description = IntentDescription("Pages, switches tabs or shows a section in an omniwidget widget.")
    /// Only widget buttons use it; keep it out of Shortcuts and Spotlight.
    static var isDiscoverable = false

    @Parameter(title: "Instance") var instance: String
    /// The WidgetKit family (`systemSmall` …): each family keeps its own values.
    @Parameter(title: "Family") var family: String
    @Parameter(title: "Variable") var name: String
    /// `set`, `inc`, `dec` or `toggle`.
    @Parameter(title: "Operation") var op: String
    /// For `set`: the value as text (`StateValue.stringValue`), parsed by the variable's type.
    @Parameter(title: "Value") var value: String?

    init() {}

    init(instance: String, family: String, action: SetState) {
        self.instance = instance
        self.family = family
        name = action.name
        op = action.op
        value = action.value?.stringValue
    }

    func perform() async throws -> some IntentResult {
        // The variables come from the layout this family draws, read fresh:
        // widgetd may have rebuilt it since the button was drawn.
        guard let doc = GroupStore.document(instance, family: family)?.doc, let vars = doc.state, !vars.isEmpty else {
            return .result()
        }
        let parsed = vars.first { $0.name == name }.flatMap { v in value.flatMap(v.value(from:)) }
        let action = SetState(name: name, op: op, value: parsed)
        let current = WidgetStateStore.load(instance: instance, family: family)
        let next = WidgetState.apply(vars, current, action)
        if next != WidgetState.normalize(vars, current) {
            try WidgetStateStore.save(next, instance: instance, family: family)
        }
        return .result()
    }
}

/// SetState buttons for one placed widget: `Button(intent:)`. Buttons that
/// would change nothing never get here (`WidgetView` draws them disabled).
func intentStateButtons(instance: String, family: String) -> StateButtonWrapper {
    StateButtonWrapper { action, label in
        AnyView(Button(intent: SetWidgetStateIntent(instance: instance, family: family, action: action)) { label }
            .buttonStyle(.plain))
    }
}
