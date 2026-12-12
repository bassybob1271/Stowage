import SwiftUI

/// Receives bazzybox:// links that macOS hands to the app (sign-in finishing in the default browser).
final class AppDelegate: NSObject, NSApplicationDelegate {
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "bazzybox" {
            Task { @MainActor in AppModel.shared.handleCallback(url) }
        }
    }
}

@main
struct BazzyBoxApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var model = AppModel.shared

    var body: some Scene {
        MenuBarExtra {
            MenuView().environmentObject(model).preferredColorScheme(.dark)
        } label: {
            Image(systemName: model.signedIn ? "shippingbox.fill" : "shippingbox")
        }
        .menuBarExtraStyle(.window)

        Settings {
            SettingsView().environmentObject(model).preferredColorScheme(.dark)
        }
    }
}

let gold = Color(red: 0.83, green: 0.65, blue: 0.17)

struct MenuView: View {
    @EnvironmentObject var m: AppModel
    @Environment(\.openSettings) private var openSettings

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("BazzyBox").font(.system(size: 17, weight: .heavy)).foregroundStyle(gold)
                Spacer()
                if m.busy { ProgressView().controlSize(.small) }
            }
            if m.signedIn {
                if let s = m.summary {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(s.account.email).font(.callout)
                        ProgressView(value: Double(s.usage.usedBytes), total: Double(max(s.usage.allowedBytes, 1))).tint(gold)
                        Text("\(AppModel.bytes(s.usage.usedBytes)) of \(AppModel.bytes(s.plan.includedBytes)) · \(s.plan.label) · \(Int(s.wallet.credits)) credits")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Text(m.status).font(.caption).foregroundStyle(.secondary)
                Divider()
                row("Open BazzyBox Folder", "folder") { m.openFolder() }
                row("Sync Now", "arrow.triangle.2.circlepath") { Task { await m.syncNow() } }
                row("Remove Downloads from This Mac", "icloud.and.arrow.up") { Task { await m.freeUpSpace() } }
                    .help("Frees disk space. Files stay in BazzyBox and your bill doesn't change.")
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    Text(m.trashNote).font(.caption).foregroundStyle(.secondary)
                    if m.trashBytes > 0 {
                        Button(role: .destructive) { Task { await m.emptyTrash() } } label: {
                            Label("Empty BazzyBox Trash (lowers your bill)", systemImage: "trash")
                        }
                    }
                }
                Divider()
                row("Open box.bazzy.io", "safari") { m.openWebsite() }
            } else {
                Text("Put your BazzyBox on this Mac as a folder in Finder.").font(.callout).foregroundStyle(.secondary)
                Button { m.signIn() } label: { Text("Sign In").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).tint(gold)
            }
            if let e = m.error { Text(e).font(.caption).foregroundStyle(.red) }
            Divider()
            HStack {
                Button("Settings…") { NSApp.activate(ignoringOtherApps: true); openSettings() }
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }
            }.buttonStyle(.borderless)
        }
        .padding(14)
        .frame(width: 300)
        .task { if m.signedIn { await m.refresh() } }
    }

    private func row(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Label(title, systemImage: icon).frame(maxWidth: .infinity, alignment: .leading) }
            .buttonStyle(.borderless)
            .disabled(m.busy)
    }
}

struct SettingsView: View {
    @EnvironmentObject var m: AppModel

    var body: some View {
        TabView {
            Form {
                if m.signedIn {
                    LabeledContent("Signed in as", value: m.email ?? "—")
                    LabeledContent("Server", value: BoxSettings.shared.serverURL.host ?? "")
                    Button("Sign Out of This Mac", role: .destructive) { Task { await m.signOut() } }
                    Text("Signing out removes the BazzyBox folder from this Mac. Your files stay in the cloud.").font(.caption).foregroundStyle(.secondary)
                } else {
                    TextField("Server", text: $m.server)
                    Button("Sign In") { m.signIn() }
                }
                Toggle("Open BazzyBox at login", isOn: $m.launchAtLogin)
            }
            .tabItem { Label("Account", systemImage: "person.crop.circle") }

            Form {
                Picker("Files on this Mac", selection: $m.offlineMode) {
                    ForEach(OfflineMode.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.radioGroup)
                Text(m.offlineMode == .onlineOnly
                     ? "Everything shows in Finder, but files download only when you open them. Right-click → Download Now to keep one, or Remove Download to free its space."
                     : "Every file downloads and stays on this Mac, so it works offline.")
                    .font(.caption).foregroundStyle(.secondary)

                Section("Always keep these folders on this Mac") {
                    if m.pinned.isEmpty { Text("None").foregroundStyle(.secondary) }
                    ForEach(m.pinned, id: \.self) { p in
                        HStack {
                            Label(p.isEmpty ? "Whole BazzyBox" : p, systemImage: "pin.fill")
                            Spacer()
                            Button { m.pinned.removeAll { $0 == p } } label: { Image(systemName: "minus.circle") }.buttonStyle(.borderless)
                        }
                    }
                    Button("Add Folder…") { m.addPinnedFolder() }
                }
            }
            .tabItem { Label("Files", systemImage: "externaldrive.badge.icloud") }

            Form {
                Picker("When I delete in Finder", selection: $m.deleteMode) {
                    ForEach(DeleteMode.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.radioGroup)
                Text(m.deleteMode == .trash
                     ? "Deleted files go to BazzyBox Trash in the cloud. They still count toward storage until you empty the Trash from the menu bar."
                     : "Deleted files are gone from BazzyBox for good, and storage drops on the next daily charge. There's no undo.")
                    .font(.caption).foregroundStyle(m.deleteMode == .permanent ? .orange : .secondary)
                Text("To free space on this Mac without deleting anything, right-click a file or folder → Remove Download, or use Remove Downloads from This Mac in the menu bar.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            .tabItem { Label("Deleting", systemImage: "trash") }

            Form {
                Stepper("Check for changes every \(m.pollMinutes) min", value: $m.pollMinutes, in: 1...60)
                Text("Opening a folder in Finder always checks it right away.").font(.caption).foregroundStyle(.secondary)
            }
            .tabItem { Label("Sync", systemImage: "arrow.triangle.2.circlepath") }
        }
        .padding(20)
        .frame(width: 520, height: 340)
    }
}
