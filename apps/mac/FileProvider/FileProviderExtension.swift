import FileProvider
import UniformTypeIdentifiers

/// The BazzyBox folder in Finder (~/Library/CloudStorage/BazzyBox).
/// macOS asks this extension for listings, downloads, and every local change to push up.
final class FileProviderExtension: NSObject, NSFileProviderReplicatedExtension {
    private let domain: NSFileProviderDomain
    private let store = ItemStore.shared
    private let api = API.shared
    private let sync = RemoteSync()
    private lazy var manager = NSFileProviderManager(for: domain)

    /// Where downloads and empty files are staged before macOS takes them.
    private func stagingDir() throws -> URL {
        if let m = manager { return try m.temporaryDirectoryURL() }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("BazzyBox", isDirectory: true)
        try FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    required init(domain: NSFileProviderDomain) {
        self.domain = domain
        super.init()
    }

    func invalidate() {}

    // MARK: errors

    static func fpError(_ e: Error) -> Error {
        if e is NSFileProviderError { return e }
        if (e as NSError).domain == NSFileProviderErrorDomain { return e }
        switch e {
        case APIError.notSignedIn, APIError.unauthorized: return NSFileProviderError(.notAuthenticated)
        case APIError.notFound: return NSFileProviderError(.noSuchItem)
        case APIError.conflict: return NSFileProviderError(.filenameCollision)
        case APIError.quota(_): return NSFileProviderError(.insufficientQuota)
        case is URLError: return NSFileProviderError(.serverUnreachable)
        default: return NSFileProviderError(.serverUnreachable)
        }
    }

    private static let excluded: Set<String> = [".DS_Store", "Icon\r", ".localized"]
    private func isExcluded(_ name: String) -> Bool { Self.excluded.contains(name) || name.hasPrefix("._") || name.hasPrefix(".~lock.") }

    // MARK: items

    func item(for identifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest,
              completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void) -> Progress {
        if identifier == .rootContainer { completionHandler(Item.root, nil) }
        else if let s = store.item(id: identifier.rawValue) { completionHandler(Item(s), nil) }
        else { completionHandler(nil, NSFileProviderError(.noSuchItem)) }
        return Progress()
    }

    func enumerator(for containerItemIdentifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest) throws -> NSFileProviderEnumerator {
        if containerItemIdentifier == .trashContainer { throw NSFileProviderError(.noSuchItem) }
        return Enumerator(container: containerItemIdentifier, sync: sync)
    }

    // MARK: download

    func fetchContents(for itemIdentifier: NSFileProviderItemIdentifier, version requestedVersion: NSFileProviderItemVersion?,
                       request: NSFileProviderRequest, completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void) -> Progress {
        guard let s = store.item(id: itemIdentifier.rawValue), !s.isDir else {
            completionHandler(nil, nil, NSFileProviderError(.noSuchItem))
            return Progress()
        }
        let progress = Progress(totalUnitCount: max(s.size, 1))
        let task = Task {
            do {
                let tmp = try await api.download(s.path, progress: progress)
                let dest = try stagingDir().appendingPathComponent(UUID().uuidString)
                try FileManager.default.moveItem(at: tmp, to: dest)
                // The file may have changed on the server since we last listed it.
                let fresh = (try? await api.stat(s.path)).map { store.upsert($0) } ?? s
                completionHandler(dest, Item(fresh), nil)
            } catch {
                completionHandler(nil, nil, Self.fpError(error))
            }
        }
        progress.cancellationHandler = { task.cancel() }
        return progress
    }

    // MARK: create

    func createItem(basedOn itemTemplate: NSFileProviderItem, fields: NSFileProviderItemFields, contents url: URL?,
                    options: NSFileProviderCreateItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        let name = itemTemplate.filename
        if isExcluded(name) {
            completionHandler(nil, [], false, NSFileProviderError(.excludedFromSync))
            return Progress()
        }
        guard let parent = store.path(of: itemTemplate.parentItemIdentifier.rawValue) else {
            completionHandler(nil, [], false, NSFileProviderError(.noSuchItem))
            return Progress()
        }
        let isDir = itemTemplate.contentType?.conforms(to: .folder) == true || itemTemplate.contentType?.conforms(to: .package) == true
        if itemTemplate.contentType?.conforms(to: .symbolicLink) == true {
            completionHandler(nil, [], false, NSFileProviderError(.excludedFromSync))
            return Progress()
        }
        let progress = Progress(totalUnitCount: 100)
        let task = Task {
            do {
                var path = BoxPath.join(parent, name)
                // Same name already there (and this isn't the system re-sending one it made): pick "Name 2.ext".
                if !options.contains(.mayAlreadyExist), store.item(path: path) != nil { path = uniquePath(path) }
                let entry: RemoteEntry
                if isDir {
                    try await api.mkdir(path)
                    entry = (try? await api.stat(path)) ?? RemoteEntry(path: path, name: BoxPath.name(path), size: 0, mime: "inode/directory", etag: nil,
                                                                       modifiedAt: RemoteEntry.iso.string(from: Date()), isDir: true)
                } else {
                    let file = try url ?? emptyFile()
                    entry = try await api.upload(file, to: path, progress: progress)
                }
                completionHandler(Item(store.upsert(entry)), [], false, nil)
            } catch {
                completionHandler(nil, [], false, Self.fpError(error))
            }
        }
        progress.cancellationHandler = { task.cancel() }
        return progress
    }

    private func uniquePath(_ path: String) -> String {
        let dir = BoxPath.parent(path), name = BoxPath.name(path)
        let ext = (name as NSString).pathExtension, stem = (name as NSString).deletingPathExtension
        for n in 2...999 {
            let candidate = BoxPath.join(dir, ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)")
            if store.item(path: candidate) == nil { return candidate }
        }
        return BoxPath.join(dir, "\(UUID().uuidString.prefix(6)) \(name)")
    }

    private func emptyFile() throws -> URL {
        let u = try stagingDir().appendingPathComponent(UUID().uuidString)
        FileManager.default.createFile(atPath: u.path, contents: Data())
        return u
    }

    // MARK: modify (rename, move, new contents)

    func modifyItem(_ item: NSFileProviderItem, baseVersion version: NSFileProviderItemVersion, changedFields: NSFileProviderItemFields,
                    contents newContents: URL?, options: NSFileProviderModifyItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        guard let cur = store.item(id: item.itemIdentifier.rawValue) else {
            completionHandler(nil, [], false, NSFileProviderError(.noSuchItem))
            return Progress()
        }
        let progress = Progress(totalUnitCount: 100)
        let task = Task {
            do {
                var path = cur.path
                if changedFields.contains(.filename) || changedFields.contains(.parentItemIdentifier) {
                    guard let parent = store.path(of: item.parentItemIdentifier.rawValue) else { throw NSFileProviderError(.noSuchItem) }
                    let target = BoxPath.join(parent, item.filename)
                    if target != path {
                        try await api.move(path, target)
                        store.move(from: path, to: target)
                        path = target
                    }
                }
                if changedFields.contains(.contents), let newContents, !cur.isDir {
                    let entry = try await api.upload(newContents, to: path, progress: progress)
                    store.upsert(entry)
                }
                let now = store.item(path: path) ?? cur
                // Dates, tags and extended attributes stay on this Mac.
                completionHandler(Item(now), [], false, nil)
            } catch {
                completionHandler(nil, [], false, Self.fpError(error))
            }
        }
        progress.cancellationHandler = { task.cancel() }
        return progress
    }

    // MARK: delete

    /// Finder delete. Settings → Deleting decides: BazzyBox Trash (restorable, still stored)
    /// or permanent (storage drops, so the bill does too).
    func deleteItem(identifier: NSFileProviderItemIdentifier, baseVersion version: NSFileProviderItemVersion,
                    options: NSFileProviderDeleteItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (Error?) -> Void) -> Progress {
        guard let cur = store.item(id: identifier.rawValue) else {
            completionHandler(nil)
            return Progress()
        }
        let task = Task {
            do {
                if BoxSettings.shared.deleteMode == .permanent {
                    try await api.delete(cur.path)
                } else {
                    let stamp = Self.stamp.string(from: Date())
                    let dest = BoxPath.join(BoxPath.join(Bazzy.trashFolder, stamp), cur.path)
                    try? await api.mkdir(BoxPath.parent(dest))
                    do { try await api.move(cur.path, dest) } catch APIError.notFound { /* already gone */ }
                }
                store.remove(path: cur.path)
                completionHandler(nil)
            } catch {
                completionHandler(Self.fpError(error))
            }
        }
        let p = Progress()
        p.cancellationHandler = { task.cancel() }
        return p
    }

    private static let stamp: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return f
    }()
}
