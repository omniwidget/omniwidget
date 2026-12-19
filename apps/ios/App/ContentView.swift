import OmniWidgetUI
import SwiftUI
import WidgetKit

struct ContentView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        NavigationStack(path: $model.path) {
            List {
                Section {
                    if model.phone.isEmpty {
                        Text("Add a widget Claude wrote: copy its HTML and tap + → Paste, or open an omniwidget://add link.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    ForEach(model.phone) { w in
                        NavigationLink(value: "phone/\(w.id)") { PhoneRow(widget: w) }
                    }
                    .onDelete { offsets in for i in offsets { model.remove(model.phone[i].id) } }
                } header: {
                    Text("On this iPhone")
                }

                Section {
                    if let p = model.pairing {
                        let mac = model.refs.filter { $0.origin == .mac }
                        ForEach(mac) { ref in
                            NavigationLink(value: ref.key) {
                                VStack(alignment: .leading) {
                                    Text(ref.title)
                                    Text("\(ref.id) · \(ref.size)").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        if mac.isEmpty { Text("No widgets synced yet.").foregroundStyle(.secondary) }
                        Button("Pairing: \(p.name ?? p.host)") { model.showPairing = true }
                    } else {
                        Button("Pair with a Mac…") { model.showPairing = true }
                    }
                } header: {
                    Text("From your Mac")
                } footer: {
                    if let last = model.macInfo.lastSync {
                        Text("Last synced \(last.formatted(date: .abbreviated, time: .shortened))")
                    }
                    if let e = model.macInfo.error, model.pairing != nil { Text(e).foregroundStyle(.red) }
                }

                Section {
                } footer: {
                    Text("Omniwidget \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0")")
                        .frame(maxWidth: .infinity, alignment: .center)
                }
            }
            .navigationTitle("Omniwidget")
            .navigationDestination(for: String.self) { key in DetailView(key: key) }
            .refreshable { await model.refreshAll(force: true) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Paste Widget HTML", systemImage: "doc.on.clipboard") { model.pasteFromClipboard() }
                        Section("Samples") {
                            Button("Weather (live, Open-Meteo)") { model.propose(html: Samples.weather) }
                            Button("Focus (static, Prompt button)") { model.propose(html: Samples.focus) }
                            Button("Load average (needs a Mac)") { model.propose(html: Samples.macOnly) }
                        }
                    } label: { Image(systemName: "plus") }
                }
                ToolbarItem(placement: .topBarLeading) {
                    if model.busy { ProgressView() }
                }
            }
            .sheet(item: $model.pendingImport) { ImportSheet(pending: $0) }
            .sheet(isPresented: $model.showPairing) { PairView() }
            .safeAreaInset(edge: .bottom) {
                if let banner = model.banner {
                    Text(banner).font(.callout).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12)).padding()
                        .onTapGesture { model.banner = nil }
                }
            }
        }
    }
}

struct PhoneRow: View {
    let widget: PhoneWidget
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(widget.title)
            Text(summary).font(.caption).foregroundStyle(widget.lastError == nil ? Color.secondary : Color.red)
        }
    }

    var summary: String {
        if let e = widget.lastError { return e }
        let unavailable = widget.sources.filter { !$0.available }.count
        var parts: [String] = []
        if let u = widget.updatedAt { parts.append("Updated \(u.formatted(date: .omitted, time: .shortened))") }
        else { parts.append(widget.isLive ? "Not loaded yet" : "Static") }
        if unavailable > 0 { parts.append("\(unavailable) source\(unavailable == 1 ? " needs" : "s need") a Mac") }
        return parts.joined(separator: " · ")
    }
}

/// Every family a widget can be placed in, drawn by the extension's own views.
struct FamilyGallery: View {
    let key: String
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ForEach(phoneFamilies, id: \.name) { f in
                if let doc = Store.document(key, size: irSize(for: f.family)) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(f.name).font(.caption).foregroundStyle(.secondary)
                        FamilyFrame(doc: doc, family: f.family, size: f.size)
                            .padding(f.family.isAccessory ? 10 : 0)
                            .background(f.family.isAccessory ? AnyShapeStyle(Color(white: 0.18)) : AnyShapeStyle(.clear),
                                        in: RoundedRectangle(cornerRadius: 14))
                    }
                }
            }
        }
    }
}

extension WidgetFamily {
    var isAccessory: Bool { [.accessoryCircular, .accessoryRectangular, .accessoryInline].contains(self) }
}

struct DetailView: View {
    let key: String
    @EnvironmentObject var model: AppModel

    var body: some View {
        let ref = model.refs.first { $0.key == key }
        let phoneId = WidgetRef.parse(key).flatMap { $0.0 == .phone ? $0.1 : nil }
        let widget = phoneId.flatMap { id in model.phone.first { $0.id == id } }
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                FamilyGallery(key: key).id(widget?.updatedAt)
                if let widget {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Data").font(.headline)
                        if widget.sources.isEmpty { Text("No data sources (static).").foregroundStyle(.secondary) }
                        ForEach(widget.sources, id: \.name) { s in
                            HStack(alignment: .firstTextBaseline) {
                                Image(systemName: s.available ? (widget.status[s.name]?.state == "error" ? "exclamationmark.triangle" : "checkmark.circle") : "desktopcomputer")
                                VStack(alignment: .leading) {
                                    Text(s.name).bold()
                                    Text(s.summary).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2)
                                    if !s.available { Text("Runs only on a Mac (widgetd)").font(.caption).foregroundStyle(.orange) }
                                    if let m = widget.status[s.name]?.message, s.available { Text(m).font(.caption).foregroundStyle(.red) }
                                }
                            }
                        }
                        if let e = widget.lastError { Text(e).font(.caption).foregroundStyle(.red) }
                    }
                } else if let ref {
                    Text("Synced from your Mac: \(ref.id) (\(ref.size)). widgetd builds it; the phone shows its last sync.")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
            .padding()
        }
        .navigationTitle(ref?.title ?? "Widget")
        .toolbar {
            if let phoneId {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await model.refresh(phoneId) } }
            }
        }
    }
}

struct ImportSheet: View {
    let pending: PendingImport
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let doc = pending.preview {
                    Section("Preview (sample data)") {
                        FamilyFrame(doc: doc, family: .systemSmall, size: CGSize(width: 170, height: 170))
                            .frame(maxWidth: .infinity)
                    }
                }
                Section("Data it loads") {
                    if pending.info.sources.isEmpty { Text("Nothing: a static widget.") }
                    ForEach(pending.info.sources, id: \.name) { s in
                        VStack(alignment: .leading) {
                            Text(s.summary).font(.caption.monospaced())
                            Text(s.available ? "Loaded by this iPhone" : "Unavailable on iPhone (needs widgetd on a Mac)")
                                .font(.caption).foregroundStyle(s.available ? Color.secondary : Color.orange)
                        }
                    }
                }
                if !pending.info.errors.isEmpty || !pending.info.warnings.isEmpty {
                    Section("Problems") {
                        ForEach(pending.info.errors + pending.info.warnings, id: \.self) { Text($0).font(.caption) }
                    }
                }
            }
            .navigationTitle(pending.info.title.isEmpty ? "Add Widget" : pending.info.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        let html = pending.html
                        dismiss()
                        Task { await model.add(html: html) }
                    }
                }
            }
        }
    }
}

struct PairView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var host = SyncClient.pairing?.host ?? ""
    @State private var port = String(SyncClient.pairing?.port ?? 7787)
    @State private var token = ""
    @State private var found: [Bonjour.Service] = []
    @State private var searching = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("On your Mac run `widgetd sync` (or `bun run daemon sync`) and scan its QR code with the Camera, or enter the code here.")
                        .font(.callout)
                }
                Section("Macs on this network") {
                    if searching { ProgressView() }
                    ForEach(found, id: \.self) { s in
                        Button(s.name) {
                            Task {
                                if let r = await Bonjour.resolve(s.endpoint) { host = r.host; port = String(r.port) }
                            }
                        }
                    }
                    Button("Search") { Task { await search() } }
                }
                Section("Mac") {
                    TextField("Host (e.g. 192.168.1.20)", text: $host).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Port", text: $port).keyboardType(.numberPad)
                    SecureField("Pairing token", text: $token)
                }
                if model.pairing != nil {
                    Section { Button("Unpair", role: .destructive) { model.unpair(); dismiss() } }
                }
            }
            .navigationTitle("Pair with a Mac")
            .navigationBarTitleDisplayMode(.inline)
            .task { await search() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Pair") {
                        let p = Pairing(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 7787,
                                        name: found.first.map { String($0.name.dropFirst("omniwidget on ".count)) })
                        let t = token.trimmingCharacters(in: .whitespacesAndNewlines)
                        dismiss()
                        Task { await model.pair(p, token: t) }
                    }
                    .disabled(host.isEmpty || token.count < 32)
                }
            }
        }
    }

    func search() async {
        searching = true
        found = await Bonjour.browse(seconds: 2)
        searching = false
    }
}
