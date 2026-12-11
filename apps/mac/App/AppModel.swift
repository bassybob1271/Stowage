import AppKit
import AuthenticationServices
import FileProvider
import ServiceManagement
import SwiftUI

/// Everything the menu and settings show and do.
@MainActor
final class AppModel: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    @Published var signedIn = TokenStore.load() != nil && BoxSettings.shared.mountId != nil
    @Published var email: String? = BoxSettings.shared.email
    @Published var summary: Summary?
    @Published var trashBytes: Int64 = 0
    @Published var status = "Ready"
    @Published var busy = false
    @Published var error: String?

    @Published var offlineMode = BoxSettings.shared.offlineMode { didSet { BoxSettings.shared.offlineMode = offlineMode; policyChanged() } }
    @Published var deleteMode = BoxSettings.shared.deleteMode { didSet { BoxSettings.shared.deleteMode = deleteMode } }
    @Published var pinned = BoxSettings.shared.pinnedFolders { didSet { BoxSettings.shared.pinnedFolders = pinned; policyChanged() } }
    @Published var pollMinutes = BoxSettings.shared.pollMinutes { didSet { BoxSettings.shared.pollMinutes = pollMinutes; schedulePoll() } }
    @Published var server = BoxSettings.shared.serverURL.absoluteString
    @Published var launchAtLogin = SMAppService.mainApp.status == .enabled {
        didSet {
            do { launchAtLogin ? try SMAppService.mainApp.register() : try SMAppService.mainApp.unregister() } catch { self.error = error.localizedDescription }
        }
    }

    private var poll: Timer?
    private var auth: ASWebAuthenticationSession?
    /// State of the sign-in this app started and is waiting on (nil when none is).
    private var pendingState: String?
    static let shared = AppModel()
    private var manager: NSFileProviderManager? { NSFileProviderManager(for: Bazzy.domain) }

    override init() {
        super.init()
        if signedIn { Task { await start() } }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor()
    }

    // MARK: sign in / out

    func signIn() {
        error = nil
        if let u = URL(string: server.trimmingCharacters(in: .whitespaces)), u.scheme == "https" || u.host == "localhost" { BoxSettings.shared.serverURL = u }
        let state = Data((0..<24).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        var c = URLComponents(url: BoxSettings.shared.serverURL.appendingPathComponent("desktop/link"), resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "state", value: state), URLQueryItem(name: "name", value: Host.current().localizedName ?? "Mac")]
        pendingState = state
        let s = ASWebAuthenticationSession(url: c.url!, callbackURLScheme: "bazzybox") { [weak self] url, err in
            Task { @MainActor in
                guard let self else { return }
                if let err {
                    if (err as? ASWebAuthenticationSessionError)?.code != .canceledLogin, self.pendingState != nil { self.error = err.localizedDescription }
                    return
                }
                if let url { self.handleCallback(url) }
            }
        }
        s.presentationContextProvider = self
        s.prefersEphemeralWebBrowserSession = false
        auth = s
        s.start()
    }

    /// bazzybox://auth?token=…&state=… — from the sign-in sheet, or from the default browser through the
    /// app's registered URL scheme (when the sheet runs in a browser that doesn't hand the redirect back).
    /// Only accepted while a sign-in this app started is waiting, with the same state.
    func handleCallback(_ url: URL) {
        guard url.scheme == "bazzybox", url.host == "auth" else { return }
        guard let state = pendingState else { return }
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard q.first(where: { $0.name == "state" })?.value == state, let token = q.first(where: { $0.name == "token" })?.value, !token.isEmpty
        else { error = "Sign-in didn't finish. Try again."; return }
        pendingState = nil
        auth?.cancel()
        auth = nil
        Task { await finishSignIn(token) }
    }

    private func finishSignIn(_ token: String) async {
        TokenStore.save(token)
        do {
            guard let mount = try await API.shared.mounts().first else { throw APIError.notFound }
            BoxSettings.shared.mountId = mount
            ItemStore.shared.reset()
            try await NSFileProviderManager.add(Bazzy.domain)
            signedIn = true
            await start()
            openFolder()
        } catch {
            self.error = error.localizedDescription
            TokenStore.clear()
        }
    }

    func signOut() async {
        await API.shared.unlinkThisMac()
        TokenStore.clear()
        BoxSettings.shared.mountId = nil
        BoxSettings.shared.email = nil
        // Removing the domain takes the BazzyBox folder out of Finder. Files stay in the cloud.
        try? await NSFileProviderManager.remove(Bazzy.domain)
        ItemStore.shared.reset()
        poll?.invalidate()
        signedIn = false
        email = nil
        summary = nil
    }

    // MARK: running

    private func start() async {
        schedulePoll()
        await refresh()
    }

    private func schedulePoll() {
        poll?.invalidate()
        guard signedIn else { return }
        poll = Timer.scheduledTimer(withTimeInterval: Double(pollMinutes * 60), repeats: true) { [weak self] _ in
            Task { await self?.syncNow() }
        }
    }

    func refresh() async {
        do {
            let s = try await API.shared.summary()
            summary = s
            email = s.account.email
            BoxSettings.shared.email = s.account.email
            trashBytes = (try? await API.shared.tree(Bazzy.trashFolder).filter { !$0.isDir }.reduce(0) { $0 + $1.size }) ?? 0
            error = nil
        } catch APIError.unauthorized {
            error = "This Mac was unlinked. Sign in again."
            await signOut()
        } catch {
            self.error = error.localizedDescription
        }
    }

    func syncNow() async {
        status = "Checking for changes…"
        try? await manager?.signalEnumerator(for: .workingSet)
        await refresh()
        status = "Up to date · \(Date().formatted(date: .omitted, time: .shortened))"
    }

    private func policyChanged() {
        ItemStore.shared.touchAll()
        Task { try? await manager?.signalEnumerator(for: .workingSet) }
    }

    // MARK: actions

    func openFolder() {
        Task {
            // The URL is security-scoped: a sandboxed app must start access before handing it to Finder.
            guard let url = try? await manager?.getUserVisibleURL(for: .rootContainer) else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if !NSWorkspace.shared.open(url) { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        }
    }

    func openWebsite() { NSWorkspace.shared.open(BoxSettings.shared.serverURL) }

    /// "Remove from this Mac": drops local copies of everything not pinned. Files stay in BazzyBox; the bill doesn't change.
    func freeUpSpace() async {
        guard let manager else { return }
        busy = true; defer { busy = false }
        status = "Freeing up space…"
        var after: String?
        var n = 0
        repeat {
            let page = ItemStore.shared.children(of: ItemStore.rootId, after: after)
            for it in page where !BoxSettings.shared.isPinned(it.path) {
                if (try? await manager.evictItem(identifier: NSFileProviderItemIdentifier(it.id))) != nil { n += 1 }
            }
            after = page.count == 500 ? page.last?.id : nil
        } while after != nil
        status = n > 0 ? "Freed up space. Files are still in BazzyBox." : "Nothing to free up."
    }

    /// Empty BazzyBox Trash: permanent, and storage drops from the next daily charge.
    func emptyTrash() async {
        busy = true; defer { busy = false }
        do {
            try await API.shared.delete(Bazzy.trashFolder)
            status = "Trash emptied."
            await refresh()
        } catch { self.error = error.localizedDescription }
    }

    func addPinnedFolder() {
        Task {
            guard let root = try? await manager?.getUserVisibleURL(for: .rootContainer) else { return }
            let scoped = root.startAccessingSecurityScopedResource()
            defer { if scoped { root.stopAccessingSecurityScopedResource() } }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = true
            panel.directoryURL = root
            panel.prompt = "Keep on this Mac"
            NSApp.activate(ignoringOtherApps: true)
            guard panel.runModal() == .OK else { return }
            let rootPath = root.standardizedFileURL.path
            for u in panel.urls {
                let p = u.standardizedFileURL.path
                guard p.hasPrefix(rootPath) else { error = "Pick a folder inside your BazzyBox folder."; continue }
                pinned.append(String(p.dropFirst(rootPath.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")))
            }
        }
    }

    // MARK: formatting

    static func bytes(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }

    /// What the trash costs per day past the plan's included space, roughly (extra storage is $9.50/TB-month).
    var trashNote: String {
        guard trashBytes > 0 else { return "Trash is empty" }
        return "\(Self.bytes(trashBytes)) in Trash. It still counts toward storage until emptied."
    }
}
