// Interactive widget buttons on iOS 17+, as on macOS (apps/macos/Widgets/
// Intents.swift). SetState buttons become `Button(intent:)` with this intent,
// which runs in the extension (no app, no network): it applies the action
// with the shared rules (`WidgetState.apply`), stores the values, and
// WidgetKit reloads the timeline, drawing the widget again with them.
// OpenUrl and Prompt stay Links that open the app (WidgetContent.swift); Run
// has no iOS equivalent and stays inert.
import AppIntents
import OmniWidgetUI
import SwiftUI
import WidgetKit

struct SetWidgetStateIntent: AppIntent {
    static var title: LocalizedStringResource = "Change Widget View"
    static var description = IntentDescription("Pages, switches tabs or shows a section in an omniwidget widget.")
    /// Only widget buttons use it; keep it out of Shortcuts and Spotlight.
    static var isDiscoverable = false

    /// "phone/<id>" or "mac/<id>".
    @Parameter(title: "Widget") var key: String
    /// The WidgetKit family (`systemSmall` …): each family keeps its own values.
    @Parameter(title: "Family") var family: String
    @Parameter(title: "Variable") var name: String
    /// `set`, `inc`, `dec` or `toggle`.
    @Parameter(title: "Operation") var op: String
    /// For `set`: the value as text (`StateValue.stringValue`), parsed by the variable's type.
    @Parameter(title: "Value") var value: String?

    init() {}

    init(key: String, family: String, action: SetState) {
        self.key = key
        self.family = family
        name = action.name
        op = action.op
        value = action.value?.stringValue
    }

    func perform() async throws -> some IntentResult {
        // The variables come from the layout this family draws, read fresh.
        guard let doc = Store.document(key, size: irSize(forFamilyName: family)), let vars = doc.state, !vars.isEmpty else {
            return .result()
        }
        let parsed = vars.first { $0.name == name }.flatMap { v in value.flatMap(v.value(from:)) }
        let action = SetState(name: name, op: op, value: parsed)
        let current = WidgetStateStore.load(key: key, family: family)
        let next = WidgetState.apply(vars, current, action)
        if next != WidgetState.normalize(vars, current) {
            try WidgetStateStore.save(next, key: key, family: family)
        }
        return .result()
    }
}

/// SetState buttons for one placed widget: `Button(intent:)`.
func intentStateButtons(key: String, family: String) -> StateButtonWrapper {
    StateButtonWrapper { action, label in
        AnyView(Button(intent: SetWidgetStateIntent(key: key, family: family, action: action)) { label }
            .buttonStyle(.plain))
    }
}
