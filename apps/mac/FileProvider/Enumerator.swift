import FileProvider

/// Lists a folder (or the working set: everything) for Finder and reports what changed.
final class Enumerator: NSObject, NSFileProviderEnumerator {
    private let container: NSFileProviderItemIdentifier
    private let store = ItemStore.shared
    private let sync: RemoteSync

    init(container: NSFileProviderItemIdentifier, sync: RemoteSync) {
        self.container = container
        self.sync = sync
    }

    func invalidate() {}

    private static func anchor(_ g: Int64) -> NSFileProviderSyncAnchor { NSFileProviderSyncAnchor(Data(String(g).utf8)) }
    private static func gen(_ a: NSFileProviderSyncAnchor) -> Int64? { Int64(String(data: a.rawValue, encoding: .utf8) ?? "") }
    private static func page(_ id: String) -> NSFileProviderPage { NSFileProviderPage(Data(id.utf8)) }

    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        Task {
            do {
                let first = page.rawValue == NSFileProviderPage.initialPageSortedByName as Data || page.rawValue == NSFileProviderPage.initialPageSortedByDate as Data
                let after = first ? nil : String(data: page.rawValue, encoding: .utf8)
                let items: [StoredItem]
                if container == .workingSet {
                    if first && store.isEmpty { try await sync.refreshAll(force: true) }
                    items = store.all(after: after)
                } else {
                    let id = container == .rootContainer ? ItemStore.rootId : container.rawValue
                    guard let path = store.path(of: id) else { throw NSFileProviderError(.noSuchItem) }
                    // Opening a folder in Finder always checks the server for it.
                    if first { try await sync.refreshFolder(path) }
                    items = store.children(of: id, after: after)
                }
                observer.didEnumerate(items.map(Item.init))
                observer.finishEnumerating(upTo: items.count < 500 ? nil : Self.page(items.last!.id))
            } catch {
                observer.finishEnumeratingWithError(FileProviderExtension.fpError(error))
            }
        }
    }

    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        Task {
            guard let since = Self.gen(anchor), since <= store.currentGen else {
                observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
                return
            }
            if container == .workingSet {
                // The menu-bar app pokes the working set every few minutes; a failed check just reports nothing new.
                try? await sync.refreshAll(force: false)
            }
            // Read the anchor first: anything written after it is reported next time.
            let upTo = store.currentGen
            let (updated, deleted) = store.changes(since: since)
            let parent = container == .rootContainer ? ItemStore.rootId : container.rawValue
            let relevant = container == .workingSet ? updated : updated.filter { $0.parentId == parent }
            if !deleted.isEmpty { observer.didDeleteItems(withIdentifiers: deleted.map { NSFileProviderItemIdentifier($0) }) }
            for i in stride(from: 0, to: relevant.count, by: 500) {
                observer.didUpdate(relevant[i..<min(i + 500, relevant.count)].map(Item.init))
            }
            observer.finishEnumeratingChanges(upTo: Self.anchor(upTo), moreComing: false)
        }
    }

    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        completionHandler(Self.anchor(store.currentGen))
    }
}

/// Pulls the server's view into the local index, at most every 20 seconds unless forced.
actor RemoteSync {
    private var lastFull: Date = .distantPast
    private let store = ItemStore.shared

    func refreshAll(force: Bool) async throws {
        if !force && Date().timeIntervalSince(lastFull) < 20 { return }
        let tree = try await API.shared.tree()
        store.reconcileAll(tree)
        lastFull = Date()
    }

    func refreshFolder(_ path: String) async throws {
        let entries = try await API.shared.list(path)
        store.reconcile(folder: path, entries: entries)
    }
}
