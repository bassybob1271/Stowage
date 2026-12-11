import Foundation
import FileProvider
import SQLite3

/// One file or folder as the Mac knows it. `id` stays the same through renames and moves.
struct StoredItem: Equatable {
    var id: String
    var path: String
    var parentId: String
    var name: String
    var size: Int64
    var isDir: Bool
    var etag: String?
    var modified: Double
    var gen: Int64

    var contentVersion: String { isDir ? "dir" : (etag ?? "\(size)-\(Int64(modified))") }
}

/// The local index both processes share (app group container, SQLite, WAL).
/// Every change bumps a generation number; a sync anchor is just a generation.
final class ItemStore {
    static let rootId = NSFileProviderItemIdentifier.rootContainer.rawValue
    static let shared = ItemStore()

    private var db: OpaquePointer?
    private let lock = NSRecursiveLock()
    private let TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private init() {
        let url = Bazzy.container.appendingPathComponent("items.sqlite")
        sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil)
        exec("PRAGMA journal_mode=WAL")
        exec("PRAGMA busy_timeout=5000")
        exec("""
        CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, parent TEXT NOT NULL, name TEXT NOT NULL,
          size INTEGER NOT NULL, is_dir INTEGER NOT NULL, etag TEXT, modified REAL NOT NULL, gen INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS items_parent ON items(parent);
        CREATE INDEX IF NOT EXISTS items_gen ON items(gen);
        CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, gen INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        """)
    }

    // MARK: sqlite plumbing

    @discardableResult private func exec(_ sql: String) -> Bool { sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK }

    private func prepare(_ sql: String, _ args: [Any?]) -> OpaquePointer? {
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK else { return nil }
        for (i, a) in args.enumerated() {
            let n = Int32(i + 1)
            switch a {
            case let v as String: sqlite3_bind_text(st, n, v, -1, TRANSIENT)
            case let v as Int64: sqlite3_bind_int64(st, n, v)
            case let v as Int: sqlite3_bind_int64(st, n, Int64(v))
            case let v as Bool: sqlite3_bind_int64(st, n, v ? 1 : 0)
            case let v as Double: sqlite3_bind_double(st, n, v)
            default: sqlite3_bind_null(st, n)
            }
        }
        return st
    }

    private func run(_ sql: String, _ args: [Any?] = []) {
        let st = prepare(sql, args)
        sqlite3_step(st)
        sqlite3_finalize(st)
    }

    private func rows(_ sql: String, _ args: [Any?] = []) -> [StoredItem] {
        let st = prepare(sql, args)
        defer { sqlite3_finalize(st) }
        var out: [StoredItem] = []
        let text = { (c: Int32) -> String? in sqlite3_column_text(st, c).map { String(cString: $0) } }
        while sqlite3_step(st) == SQLITE_ROW {
            out.append(StoredItem(id: text(0) ?? "", path: text(1) ?? "", parentId: text(2) ?? "", name: text(3) ?? "",
                                  size: sqlite3_column_int64(st, 4), isDir: sqlite3_column_int64(st, 5) != 0, etag: text(6),
                                  modified: sqlite3_column_double(st, 7), gen: sqlite3_column_int64(st, 8)))
        }
        return out
    }

    private let cols = "id, path, parent, name, size, is_dir, etag, modified, gen"

    private func transaction<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }
        exec("BEGIN IMMEDIATE")
        do { let r = try body(); exec("COMMIT"); return r } catch { exec("ROLLBACK"); throw error }
    }

    // MARK: generations

    var currentGen: Int64 {
        lock.lock(); defer { lock.unlock() }
        let st = prepare("SELECT v FROM meta WHERE k='gen'", [])
        defer { sqlite3_finalize(st) }
        return sqlite3_step(st) == SQLITE_ROW ? Int64(String(cString: sqlite3_column_text(st, 0))) ?? 0 : 0
    }

    private func nextGen() -> Int64 {
        let g = currentGen + 1
        run("INSERT INTO meta(k, v) VALUES('gen', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", [String(g)])
        return g
    }

    /// Changes after `gen`: updated items and deleted ids.
    func changes(since gen: Int64) -> (updated: [StoredItem], deleted: [String]) {
        lock.lock(); defer { lock.unlock() }
        let upd = rows("SELECT \(cols) FROM items WHERE gen > ? ORDER BY gen", [gen])
        let st = prepare("SELECT id FROM tombstones WHERE gen > ?", [gen])
        defer { sqlite3_finalize(st) }
        var del: [String] = []
        while sqlite3_step(st) == SQLITE_ROW { del.append(String(cString: sqlite3_column_text(st, 0))) }
        return (upd, del)
    }

    /// Re-report every item (after a download-policy change) so macOS picks up the new policy.
    func touchAll() {
        transaction { let g = nextGen(); run("UPDATE items SET gen=?", [g]) }
    }

    // MARK: lookups

    func item(id: String) -> StoredItem? {
        lock.lock(); defer { lock.unlock() }
        return rows("SELECT \(cols) FROM items WHERE id=?", [id]).first
    }

    func item(path: String) -> StoredItem? {
        lock.lock(); defer { lock.unlock() }
        return rows("SELECT \(cols) FROM items WHERE path=?", [path]).first
    }

    func children(of parentId: String, after: String? = nil, limit: Int = 500) -> [StoredItem] {
        lock.lock(); defer { lock.unlock() }
        return rows("SELECT \(cols) FROM items WHERE parent=? AND id > ? ORDER BY id LIMIT ?", [parentId, after ?? "", limit])
    }

    func all(after: String? = nil, limit: Int = 500) -> [StoredItem] {
        lock.lock(); defer { lock.unlock() }
        return rows("SELECT \(cols) FROM items WHERE id > ? ORDER BY id LIMIT ?", [after ?? "", limit])
    }

    var isEmpty: Bool { all(limit: 1).isEmpty }

    func path(of id: String) -> String? { id == Self.rootId ? "" : item(id: id)?.path }

    func id(ofPath path: String) -> String? { path.isEmpty ? Self.rootId : item(path: path)?.id }

    // MARK: writes

    private func parentId(for path: String) -> String {
        let p = BoxPath.parent(path)
        return p.isEmpty ? Self.rootId : (item(path: p)?.id ?? Self.rootId)
    }

    /// Insert or update from a server entry. Returns the stored item.
    @discardableResult func upsert(_ e: RemoteEntry) -> StoredItem {
        transaction { upsertLocked(e, gen: nextGen()) }
    }

    @discardableResult private func upsertLocked(_ e: RemoteEntry, gen: Int64) -> StoredItem {
        let parent = parentId(for: e.path)
        if var cur = item(path: e.path) {
            let next = StoredItem(id: cur.id, path: e.path, parentId: parent, name: e.name, size: e.size, isDir: e.isDir,
                                  etag: e.etag, modified: e.modifiedDate.timeIntervalSince1970, gen: gen)
            if next.parentId == cur.parentId && next.name == cur.name && next.contentVersion == cur.contentVersion && next.isDir == cur.isDir
                && Int64(next.modified) == Int64(cur.modified) { return cur }
            run("UPDATE items SET parent=?, name=?, size=?, is_dir=?, etag=?, modified=?, gen=? WHERE id=?",
                [parent, e.name, e.size, e.isDir, e.etag, next.modified, gen, cur.id])
            cur = next
            return cur
        }
        let id = UUID().uuidString
        let it = StoredItem(id: id, path: e.path, parentId: parent, name: e.name, size: e.size, isDir: e.isDir,
                            etag: e.etag, modified: e.modifiedDate.timeIntervalSince1970, gen: gen)
        run("DELETE FROM tombstones WHERE id=?", [id])
        run("INSERT INTO items(\(cols)) VALUES(?,?,?,?,?,?,?,?,?)", [id, e.path, parent, e.name, e.size, e.isDir, e.etag, it.modified, gen])
        return it
    }

    /// Remove an item and everything under it.
    func remove(path: String) {
        transaction { removeLocked(path: path, gen: nextGen()) }
    }

    private func removeLocked(path: String, gen: Int64) {
        let gone = rows("SELECT \(cols) FROM items WHERE path=? OR path LIKE ? ESCAPE '\\'", [path, likePrefix(path)])
        for g in gone { run("INSERT OR REPLACE INTO tombstones(id, gen) VALUES(?, ?)", [g.id, gen]) }
        run("DELETE FROM items WHERE path=? OR path LIKE ? ESCAPE '\\'", [path, likePrefix(path)])
    }

    /// Rename or move, keeping ids: the item and every path under it.
    func move(from: String, to: String) {
        transaction {
            let g = nextGen()
            guard let it = item(path: from) else { return }
            let under = rows("SELECT \(cols) FROM items WHERE path LIKE ? ESCAPE '\\'", [likePrefix(from)])
            run("UPDATE items SET path=?, name=?, parent=?, gen=? WHERE id=?", [to, BoxPath.name(to), parentId(for: to), g, it.id])
            for u in under { run("UPDATE items SET path=? WHERE id=?", [to + u.path.dropFirst(from.count), u.id]) }
        }
    }

    private func likePrefix(_ p: String) -> String {
        p.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "%", with: "\\%").replacingOccurrences(of: "_", with: "\\_") + "/%"
    }

    /// Bring one folder's direct children in line with the server.
    func reconcile(folder: String, entries: [RemoteEntry]) {
        transaction {
            let g = nextGen()
            let pid = folder.isEmpty ? Self.rootId : (item(path: folder)?.id ?? Self.rootId)
            let keep = Set(entries.map(\.path))
            for old in rows("SELECT \(cols) FROM items WHERE parent=?", [pid]) where !keep.contains(old.path) { removeLocked(path: old.path, gen: g) }
            for e in entries.sorted(by: { $0.path.count < $1.path.count }) where !BoxPath.isHidden(e.path) { upsertLocked(e, gen: g) }
        }
    }

    /// Bring the whole tree in line with a complete server listing. Returns true if anything changed.
    @discardableResult func reconcileAll(_ entries: [RemoteEntry]) -> Bool {
        transaction {
            let before = currentGen
            let g = nextGen()
            let visible = entries.filter { !BoxPath.isHidden($0.path) }
            let keep = Set(visible.map(\.path))
            var changed = false
            // Deepest first, so removeLocked's prefix sweep doesn't double-tombstone.
            for old in rows("SELECT \(cols) FROM items ORDER BY length(path) DESC", []) where !keep.contains(old.path) {
                if item(path: old.path) != nil { removeLocked(path: old.path, gen: g); changed = true }
            }
            // Parents before children so parent ids resolve.
            for e in visible.sorted(by: { $0.path.split(separator: "/").count < $1.path.split(separator: "/").count }) {
                if upsertLocked(e, gen: g).gen == g { changed = true }
            }
            if !changed { run("INSERT INTO meta(k, v) VALUES('gen', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", [String(before)]) }
            return changed
        }
    }

    func reset() {
        transaction {
            run("DELETE FROM items"); run("DELETE FROM tombstones")
            // Keep the generation climbing so old anchors read as expired, not as "no changes".
            _ = nextGen()
        }
    }

    // MARK: meta

    func meta(_ k: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        let st = prepare("SELECT v FROM meta WHERE k=?", [k])
        defer { sqlite3_finalize(st) }
        return sqlite3_step(st) == SQLITE_ROW ? String(cString: sqlite3_column_text(st, 0)) : nil
    }

    func setMeta(_ k: String, _ v: String) {
        lock.lock(); defer { lock.unlock() }
        run("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", [k, v])
    }
}
