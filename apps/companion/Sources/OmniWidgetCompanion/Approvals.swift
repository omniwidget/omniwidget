// The approvals pane: data sources waiting for approval (pending.json) with
// Approve / Deny, and what's approved (approvals.json) with Revoke.
//
// Approve and Revoke run the widgetd CLI (`widgetd approve|revoke <id>`), so
// the hashing and the file format are widgetd's own. Approve covers every
// shell/mcp source of that instance's widget, exactly like the CLI. Deny
// doesn't write anything widgetd reads: the source already can't run, and
// Deny only hides the request here (remembered by its hash in UserDefaults)
// until its widget asks for something new.
import SwiftUI

@MainActor
final class DeniedRequests: ObservableObject {
    static let shared = DeniedRequests()
    private let key = "omniwidget.deniedApprovalHashes"
    @Published private(set) var hashes: Set<String>

    init() { hashes = Set(UserDefaults.standard.stringArray(forKey: key) ?? []) }

    func deny(_ hash: String) { hashes.insert(hash); save() }
    func clear() { hashes.removeAll(); save() }
    private func save() { UserDefaults.standard.set(Array(hashes).sorted(), forKey: key) }
}

struct ApprovalsPane: View {
    @ObservedObject var model: SettingsModel
    @ObservedObject var denied = DeniedRequests.shared
    @State private var busy = false
    @State private var output: String?

    var visiblePending: [PendingRequest] { model.pending.filter { !denied.hashes.contains($0.hash) } }

    /// Pending requests grouped by instance (approving is per instance).
    var groups: [(instance: String, items: [PendingRequest])] {
        var order: [String] = []
        var map: [String: [PendingRequest]] = [:]
        for p in visiblePending {
            if map[p.instance] == nil { order.append(p.instance) }
            map[p.instance, default: []].append(p)
        }
        return order.map { ($0, map[$0]!) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Widgets made in chat can read data with shell commands or MCP tool calls. Those don't run until you approve them here (or with `widgetd approve`). An approval covers exactly that command or call; if the widget changes it, it asks again.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)

                if let output {
                    Text(output).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
                }

                Text("Waiting for approval").font(.headline)
                if groups.isEmpty {
                    Text(model.pending.isEmpty ? "Nothing is waiting." : "Nothing is waiting (\(model.pending.count - visiblePending.count) denied).")
                        .foregroundStyle(.secondary)
                }
                ForEach(groups, id: \.instance) { group in
                    GroupBox {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(group.items) { item in
                                RequestRow(source: item.source, title: "\(item.name) · \(item.source == "shell" ? "shell command" : "MCP tool call")",
                                           summary: item.summary)
                            }
                            HStack {
                                Spacer()
                                Button("Deny") { group.items.forEach { denied.deny($0.hash) } }
                                Button("Approve") { run(["approve", group.instance]) }
                                    .keyboardShortcut(.defaultAction)
                            }
                            .disabled(busy)
                        }
                        .padding(4)
                    } label: {
                        Text("\(group.items.first?.title.isEmpty == false ? group.items[0].title : group.items[0].widget) — instance \(group.instance)")
                            .font(.subheadline.bold())
                    }
                }
                if !denied.hashes.isEmpty && model.pending.contains(where: { denied.hashes.contains($0.hash) }) {
                    Button("Show Denied Requests Again") { denied.clear() }.buttonStyle(.link)
                }

                Divider()
                Text("Approved").font(.headline)
                if model.approvals.isEmpty { Text("Nothing is approved.").foregroundStyle(.secondary) }
                ForEach(model.approvals) { approval in
                    GroupBox {
                        VStack(alignment: .leading, spacing: 8) {
                            RequestRow(source: approval.source,
                                       title: "\(approval.widget.map { "for \($0)" } ?? "") · approved \(approval.approvedAt.prefix(16).replacingOccurrences(of: "T", with: " "))",
                                       summary: approval.summary)
                            HStack {
                                Spacer()
                                Button("Revoke") { revoke(approval) }.disabled(busy)
                            }
                        }
                        .padding(4)
                    }
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    func run(_ args: [String]) {
        busy = true
        Task { @MainActor in
            let result = await DaemonCLI.run(args)
            output = result.output.isEmpty ? (result.ok ? "Done." : "Failed.") : result.output
            busy = false
            model.reload()
        }
    }

    /// Revokes through the CLI (by widget); if the approval is for a spec the
    /// widget no longer has (or no widget), removes just that key.
    func revoke(_ approval: ApprovalRecord) {
        busy = true
        Task { @MainActor in
            var lines: [String] = []
            if let widget = approval.widget {
                let result = await DaemonCLI.run(["revoke", widget])
                lines.append(result.output)
            }
            if ApprovalRecord.load().contains(where: { $0.hash == approval.hash }) {
                lines.append(ApprovalsFile.remove(hash: approval.hash) ? "Revoked: \(approval.summary)" : "Couldn't update approvals.json")
            }
            output = lines.filter { !$0.isEmpty }.joined(separator: "\n")
            busy = false
            model.reload()
        }
    }
}

/// One data source: what it is and, in words, what approving it runs.
struct RequestRow: View {
    let source: String
    let title: String
    let summary: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: source == "shell" ? "terminal" : "point.3.connected.trianglepath.dotted")
                .font(.title3).frame(width: 24)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.callout.bold())
                Text(summary).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                ForEach(Array(RunsExplanation.lines(source: source, summary: summary).enumerated()), id: \.offset) { _, line in
                    Text(line).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
