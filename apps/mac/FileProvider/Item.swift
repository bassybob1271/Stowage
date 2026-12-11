import FileProvider
import UniformTypeIdentifiers

/// What Finder sees for one BazzyBox file or folder.
final class Item: NSObject, NSFileProviderItem {
    let stored: StoredItem?

    init(_ s: StoredItem) { stored = s }
    private init(root: Void) { stored = nil }
    static let root = Item(root: ())

    var itemIdentifier: NSFileProviderItemIdentifier { stored.map { .init($0.id) } ?? .rootContainer }
    var parentItemIdentifier: NSFileProviderItemIdentifier { stored.map { .init($0.parentId) } ?? .rootContainer }
    var filename: String { stored?.name ?? "BazzyBox" }
    private var isDir: Bool { stored?.isDir ?? true }

    var contentType: UTType {
        let ext = (filename as NSString).pathExtension
        if isDir {
            // Logic, Final Cut and Pro Tools-style bundles are folders that Finder shows as one document.
            if let t = UTType(filenameExtension: ext), t.conforms(to: .package) { return t }
            return .folder
        }
        return UTType(filenameExtension: ext) ?? .data
    }

    var documentSize: NSNumber? { isDir ? nil : NSNumber(value: stored?.size ?? 0) }
    /// Object-store folders have no real date (the server sends 0); show none rather than Dec 31, 1969.
    var contentModificationDate: Date? { stored.flatMap { $0.modified > 86_400 ? Date(timeIntervalSince1970: $0.modified) : nil } }
    var creationDate: Date? { contentModificationDate }

    var itemVersion: NSFileProviderItemVersion {
        let content = Data((stored?.contentVersion ?? "root").utf8)
        let meta = Data("\(stored?.path ?? "")".utf8)
        return NSFileProviderItemVersion(contentVersion: content, metadataVersion: meta)
    }

    var capabilities: NSFileProviderItemCapabilities {
        var c: NSFileProviderItemCapabilities = [.allowsReading]
        if stored != nil { c.formUnion([.allowsWriting, .allowsRenaming, .allowsReparenting, .allowsDeleting]) }
        if isDir { c.formUnion([.allowsAddingSubItems, .allowsContentEnumerating]) }
        return c
    }

    /// Online-only vs kept on this Mac (Settings → Files, plus folders pinned there).
    var contentPolicy: NSFileProviderContentPolicy {
        let s = BoxSettings.shared
        if s.offlineMode == .keepDownloaded || s.isPinned(stored?.path ?? "") { return .downloadEagerlyAndKeepDownloaded }
        return .downloadLazily
    }
}
