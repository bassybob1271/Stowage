import Foundation
import FileProvider
import Security

/// Things both the menu-bar app and the File Provider extension need: the app group,
/// settings, the device token and the one BazzyBox domain.
enum Bazzy {
    /// "<TEAMID>.tv.bazzy.box", written into both Info.plists by the build (BazzyAppGroup).
    static let appGroup: String = Bundle.main.object(forInfoDictionaryKey: "BazzyAppGroup") as? String ?? "tv.bazzy.box"

    static let domain = NSFileProviderDomain(identifier: NSFileProviderDomainIdentifier("bazzybox"), displayName: "BazzyBox")

    /// Server-side folder that "Move to BazzyBox Trash" uses. Hidden from the Mac folder.
    static let trashFolder = ".bazzybox-trash"

    static var container: URL {
        let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
            ?? FileManager.default.temporaryDirectory.appendingPathComponent("BazzyBox", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

// MARK: - Settings (shared UserDefaults suite)

enum OfflineMode: String, CaseIterable, Identifiable {
    /// Files show in Finder but download when opened; macOS can free them up when space runs low.
    case onlineOnly
    /// Every file is downloaded and kept on this Mac.
    case keepDownloaded
    var id: String { rawValue }
    var label: String { self == .onlineOnly ? "Online only (saves space)" : "Keep every file on this Mac" }
}

enum DeleteMode: String, CaseIterable, Identifiable {
    /// Finder deletes move the file into BazzyBox Trash in the cloud. Still counts toward storage until emptied.
    case trash
    /// Finder deletes remove the file from BazzyBox for good. Storage (and the bill) drops the next day.
    case permanent
    var id: String { rawValue }
    var label: String { self == .trash ? "Move to BazzyBox Trash (can be restored)" : "Delete permanently (storage bill drops)" }
}

final class BoxSettings {
    static let shared = BoxSettings()
    let d: UserDefaults
    private init() { d = UserDefaults(suiteName: Bazzy.appGroup) ?? .standard }

    var serverURL: URL {
        get { URL(string: d.string(forKey: "serverURL") ?? "") ?? URL(string: "https://box.bazzy.io")! }
        set { d.set(newValue.absoluteString, forKey: "serverURL") }
    }
    var mountId: String? {
        get { d.string(forKey: "mountId") }
        set { d.set(newValue, forKey: "mountId") }
    }
    var email: String? {
        get { d.string(forKey: "email") }
        set { d.set(newValue, forKey: "email") }
    }
    var offlineMode: OfflineMode {
        get { OfflineMode(rawValue: d.string(forKey: "offlineMode") ?? "") ?? .onlineOnly }
        set { d.set(newValue.rawValue, forKey: "offlineMode") }
    }
    var deleteMode: DeleteMode {
        get { DeleteMode(rawValue: d.string(forKey: "deleteMode") ?? "") ?? .trash }
        set { d.set(newValue.rawValue, forKey: "deleteMode") }
    }
    /// Folder paths (relative to the BazzyBox root) always kept on this Mac.
    var pinnedFolders: [String] {
        get { d.stringArray(forKey: "pinnedFolders") ?? [] }
        set { d.set(Array(Set(newValue)).sorted(), forKey: "pinnedFolders") }
    }
    var pollMinutes: Int {
        get { max(1, d.integer(forKey: "pollMinutes") == 0 ? 5 : d.integer(forKey: "pollMinutes")) }
        set { d.set(newValue, forKey: "pollMinutes") }
    }

    func isPinned(_ path: String) -> Bool {
        pinnedFolders.contains { $0.isEmpty || path == $0 || path.hasPrefix($0 + "/") }
    }
}

// MARK: - Device token in the shared keychain

enum TokenStore {
    private static let service = "tv.bazzy.box.device"
    private static var base: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: "device",
         kSecAttrAccessGroup as String: Bazzy.appGroup,
         kSecUseDataProtectionKeychain as String: true]
    }

    /// Fallback when the shared keychain isn't available to this build (a development-signed app with no
    /// provisioning profile gets errSecMissingEntitlement): a 0600 file inside the app group container,
    /// which only this team's sandboxed app and extension can open.
    private static var file: URL { Bazzy.container.appendingPathComponent("device-token") }

    static func save(_ token: String) {
        SecItemDelete(base as CFDictionary)
        var q = base
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        if SecItemAdd(q as CFDictionary, nil) == errSecSuccess {
            try? FileManager.default.removeItem(at: file)
            return
        }
        FileManager.default.createFile(atPath: file.path, contents: Data(token.utf8), attributes: [.posixPermissions: 0o600])
    }

    static func load() -> String? {
        var q = base
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data, let s = String(data: data, encoding: .utf8), !s.isEmpty {
            return s
        }
        guard let data = try? Data(contentsOf: file), let s = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty
        else { return nil }
        return s
    }

    static func clear() {
        SecItemDelete(base as CFDictionary)
        try? FileManager.default.removeItem(at: file)
    }
}

// MARK: - Paths

enum BoxPath {
    static func join(_ a: String, _ b: String) -> String { a.isEmpty ? b : (b.isEmpty ? a : a + "/" + b) }
    static func parent(_ p: String) -> String { p.contains("/") ? String(p[..<p.lastIndex(of: "/")!]) : "" }
    static func name(_ p: String) -> String { p.contains("/") ? String(p[p.index(after: p.lastIndex(of: "/")!)...]) : p }
    static func isHidden(_ p: String) -> Bool { p == Bazzy.trashFolder || p.hasPrefix(Bazzy.trashFolder + "/") }
}
