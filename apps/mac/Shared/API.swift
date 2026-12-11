import Foundation

/// A file or folder on the server (Stowage FileStat).
struct RemoteEntry: Codable, Equatable {
    var path: String
    var name: String
    var size: Int64
    var mime: String
    var etag: String?
    var modifiedAt: String
    var isDir: Bool

    var modifiedDate: Date { RemoteEntry.iso.date(from: modifiedAt) ?? RemoteEntry.isoPlain.date(from: modifiedAt) ?? Date(timeIntervalSince1970: 0) }
    static let iso: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    static let isoPlain = ISO8601DateFormatter()
}

struct ListResult: Codable { var entries: [RemoteEntry]; var cursor: String? }

struct Summary: Codable {
    struct Account: Codable { var email: String }
    struct Plan: Codable { var label: String; var includedBytes: Int64 }
    struct Usage: Codable { var usedBytes: Int64; var allowedBytes: Int64 }
    struct Wallet: Codable { var credits: Double; var dailyChargeCredits: Double }
    var account: Account
    var plan: Plan
    var usage: Usage
    var wallet: Wallet
}

enum APIError: Error, LocalizedError {
    case notSignedIn
    case unauthorized
    case notFound
    case conflict
    case quota(String)
    case server(Int, String)
    case truncated

    var errorDescription: String? {
        switch self {
        case .notSignedIn: return "Not signed in to BazzyBox."
        case .unauthorized: return "This Mac was unlinked. Sign in again."
        case .notFound: return "Not found on BazzyBox."
        case .conflict: return "Something with that name already exists."
        case .quota(let m): return m
        case .server(let s, let m): return "BazzyBox error \(s): \(m)"
        case .truncated: return "The file list was cut off; nothing was changed."
        }
    }
}

/// Talks to the BazzyBox server with the device bearer token.
final class API: NSObject, URLSessionTaskDelegate {
    static let shared = API()

    /// Files at or under this size go up in one request; bigger ones use resumable 8 MB chunks
    /// (Cloudflare caps one request at 100 MB).
    static let singleUploadLimit: Int64 = 64 * 1024 * 1024
    static let chunk = 8 * 1024 * 1024

    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 120
        c.timeoutIntervalForResource = 7 * 24 * 3600
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()

    var base: URL { BoxSettings.shared.serverURL }

    func mount() throws -> String {
        guard let m = BoxSettings.shared.mountId else { throw APIError.notSignedIn }
        return m
    }

    private func request(_ path: String, query: [String: String] = [:], method: String = "GET") throws -> URLRequest {
        guard let token = TokenStore.load() else { throw APIError.notSignedIn }
        var comps = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var r = URLRequest(url: comps.url!)
        r.httpMethod = method
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("BazzyBoxMac/1", forHTTPHeaderField: "User-Agent")
        return r
    }

    private func check(_ resp: URLResponse, _ data: Data?) throws {
        guard let h = resp as? HTTPURLResponse else { return }
        switch h.statusCode {
        case 200..<300: return
        case 401: throw APIError.unauthorized
        case 404: throw APIError.notFound
        case 409: throw APIError.conflict
        case 402, 413, 507: throw APIError.quota(Self.message(data) ?? "Your BazzyBox is full. Add credits or free up space.")
        default: throw APIError.server(h.statusCode, Self.message(data) ?? HTTPURLResponse.localizedString(forStatusCode: h.statusCode))
        }
    }

    private static func message(_ data: Data?) -> String? {
        guard let data else { return nil }
        if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let e = o["error"] as? String { return e }
        return String(data: data.prefix(300), encoding: .utf8)
    }

    private func json<T: Decodable>(_ r: URLRequest, as: T.Type) async throws -> T {
        let (data, resp) = try await session.data(for: r)
        try check(resp, data)
        return try JSONDecoder().decode(T.self, from: data)
    }

    // MARK: account

    func mounts() async throws -> [String] {
        struct M: Codable { struct E: Codable { var id: String }; var mounts: [E] }
        return try await json(request("api/mounts"), as: M.self).mounts.map(\.id)
    }

    func summary() async throws -> Summary { try await json(request("api/box/me"), as: Summary.self) }

    func unlinkThisMac() async {
        guard let r = try? request("api/desktop/devices/current", method: "DELETE") else { return }
        _ = try? await session.data(for: r)
    }

    // MARK: files

    func list(_ path: String) async throws -> [RemoteEntry] {
        var out: [RemoteEntry] = []
        var cursor: String?
        repeat {
            var q = ["path": path, "limit": "1000"]
            if let cursor { q["cursor"] = cursor }
            let page = try await json(request("api/fs/\(mount())/list", query: q), as: ListResult.self)
            out += page.entries
            cursor = page.cursor
        } while cursor != nil
        return out
    }

    func stat(_ path: String) async throws -> RemoteEntry {
        try await json(request("api/fs/\(mount())/stat", query: ["path": path]), as: RemoteEntry.self)
    }

    /// The whole tree under `path`. Throws `.truncated` unless the server's end marker arrived,
    /// so a dropped connection can never look like "everything was deleted".
    func tree(_ path: String = "") async throws -> [RemoteEntry] {
        let (bytes, resp) = try await session.bytes(for: request("api/fs/\(mount())/tree", query: ["path": path]))
        try check(resp, nil)
        var out: [RemoteEntry] = []
        var done = false
        let dec = JSONDecoder()
        for try await line in bytes.lines {
            guard let data = line.data(using: .utf8), !data.isEmpty else { continue }
            if line.hasPrefix("{\"done\"") { done = true; break }
            out.append(try dec.decode(RemoteEntry.self, from: data))
        }
        guard done else { throw APIError.truncated }
        return out
    }

    func mkdir(_ path: String) async throws {
        var r = try request("api/fs/\(mount())/mkdir", method: "POST")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["path": path])
        let (data, resp) = try await session.data(for: r)
        try check(resp, data)
    }

    func move(_ from: String, _ to: String) async throws {
        var r = try request("api/fs/\(mount())/move", method: "POST")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["from": from, "to": to])
        let (data, resp) = try await session.data(for: r)
        try check(resp, data)
    }

    func delete(_ path: String) async throws {
        let (data, resp) = try await session.data(for: request("api/fs/\(mount())", query: ["path": path], method: "DELETE"))
        do { try check(resp, data) } catch APIError.notFound { /* already gone */ }
    }

    /// Download to a temporary file. `progress` gets byte counts.
    func download(_ path: String, progress: Progress) async throws -> URL {
        let r = try request("api/fs/\(mount())/raw", query: ["path": path])
        let (url, resp) = try await session.download(for: r, delegate: DownloadProgress(progress))
        try check(resp, nil)
        return url
    }

    /// Upload a local file to `path`, replacing what's there.
    func upload(_ file: URL, to path: String, progress: Progress) async throws -> RemoteEntry {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int64) ?? 0
        progress.totalUnitCount = max(size, 1)
        if size <= Self.singleUploadLimit {
            var r = try request("api/fs/\(mount())/upload", query: ["path": path], method: "POST")
            r.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            struct Up: Codable { var files: [RemoteEntry] }
            let (data, resp) = try await session.upload(for: r, fromFile: file, delegate: UploadProgress(progress))
            try check(resp, data)
            progress.completedUnitCount = progress.totalUnitCount
            if let st = try? JSONDecoder().decode(Up.self, from: data).files.first { return st }
            return try await stat(path)
        }
        try await tusUpload(file, size: size, to: path, progress: progress)
        return try await stat(path)
    }

    /// tus 1.0: create, then PATCH 8 MB chunks.
    private func tusUpload(_ file: URL, size: Int64, to path: String, progress: Progress) async throws {
        let b64 = { (s: String) in Data(s.utf8).base64EncodedString() }
        var create = try request("api/tus", method: "POST")
        create.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
        create.setValue(String(size), forHTTPHeaderField: "Upload-Length")
        create.setValue("mount \(b64(try mount())),dir \(b64(BoxPath.parent(path))),filename \(b64(BoxPath.name(path)))", forHTTPHeaderField: "Upload-Metadata")
        let (cdata, cresp) = try await session.data(for: create)
        try check(cresp, cdata)
        guard let loc = (cresp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Location"),
              let target = URL(string: loc, relativeTo: base.appendingPathComponent("api/tus/"))?.absoluteURL
        else { throw APIError.server(500, "upload was not created") }

        let fh = try FileHandle(forReadingFrom: file)
        defer { try? fh.close() }
        var offset: Int64 = 0
        while offset < size {
            try Task.checkCancellation()
            try fh.seek(toOffset: UInt64(offset))
            let chunk = try fh.read(upToCount: Self.chunk) ?? Data()
            if chunk.isEmpty { break }
            var patch = try request("api/tus", method: "PATCH")
            patch.url = target
            patch.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
            patch.setValue(String(offset), forHTTPHeaderField: "Upload-Offset")
            patch.setValue("application/offset+octet-stream", forHTTPHeaderField: "Content-Type")
            var tries = 0
            while true {
                do {
                    let (data, resp) = try await session.upload(for: patch, from: chunk)
                    try check(resp, data)
                    if let next = (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Upload-Offset"), let n = Int64(next) { offset = n } else { offset += Int64(chunk.count) }
                    break
                } catch is URLError where tries < 4 {
                    tries += 1
                    try await Task.sleep(nanoseconds: UInt64(tries) * 2_000_000_000)
                    // Ask the server where it got to before resending.
                    var head = try request("api/tus", method: "HEAD")
                    head.url = target
                    head.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
                    if let res = try? await session.data(for: head),
                       let o = (res.1 as? HTTPURLResponse)?.value(forHTTPHeaderField: "Upload-Offset"), let n = Int64(o), n != offset {
                        offset = n
                        break
                    }
                }
            }
            progress.completedUnitCount = offset
        }
    }

    // MARK: URLSessionTaskDelegate

    /// Direct-transfer downloads redirect to a presigned Backblaze URL; never send our token there.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        var r = request
        if request.url?.host != base.host { r.setValue(nil, forHTTPHeaderField: "Authorization") }
        completionHandler(r)
    }
}

private final class DownloadProgress: NSObject, URLSessionDownloadDelegate {
    let progress: Progress
    init(_ p: Progress) { progress = p }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesExpectedToWrite > 0 { progress.totalUnitCount = totalBytesExpectedToWrite }
        progress.completedUnitCount = totalBytesWritten
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
}

private final class UploadProgress: NSObject, URLSessionTaskDelegate {
    let progress: Progress
    init(_ p: Progress) { progress = p }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData _: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        progress.completedUnitCount = totalBytesSent
    }
}
