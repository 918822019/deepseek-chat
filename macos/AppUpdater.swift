import AppKit
import CFNetwork
import CryptoKit
import Foundation

final class AppUpdater {
    static let channel = "app-update"
    private static let maxOtaBytes: Int64 = 128 * 1024 * 1024
    private static let maxInstallerBytes: Int64 = 512 * 1024 * 1024
    private static let versionRegex = #"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$"#
    private static let sha256Regex = #"^[0-9a-fA-F]{64}$"#
    private static let dmgNameRegex = #"^[A-Za-z0-9._-]+\.dmg$"#

    struct StartupResolution {
        var activeAssets: URL
        var nativeVersion: String
        var bundledVersion: String
        var activeOtaVersion: String
        var rolledBack: Bool
    }

    private struct ActiveOtaState: Codable {
        var version: String
        var minNativeVersion: String
        var sha256: String
        var pendingBoots: Int
    }

    private struct UpdatePayload: Decodable {
        var version: String?
        var minNativeVersion: String?
        var sha256: String?
        var file: String?
        var urls: [String]?
    }

    private enum UpdateFailure: Error {
        case code(String)
    }

    private let bundledAssets: URL
    private let profileRoot: URL
    private let nativeVersion: String
    private let bundledVersion: String
    private let proxyAddress: () -> String
    private let applyAssets: (URL) -> Void
    private let emitProgress: (String, Int64, Int64) -> Void

    private var activeOtaVersion: String
    private var rolledBack: Bool
    private var currentTask: Task<Void, Never>?
    private var currentId: String?

    static func resolveStartupAssets(bundledAssets: URL, profile: URL) -> StartupResolution {
        let bundledVer = readHtmlVersion(at: bundledAssets.appendingPathComponent("index.html")) ?? "0.0.0"
        let bundleShort = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let nativeVer = matches(bundleShort, pattern: versionRegex) ? bundleShort : bundledVer

        var resolution = StartupResolution(
            activeAssets: bundledAssets,
            nativeVersion: nativeVer,
            bundledVersion: bundledVer,
            activeOtaVersion: "",
            rolledBack: false
        )

        let otaRoot = profile.appendingPathComponent("ota", isDirectory: true)
        let stateURL = otaRoot.appendingPathComponent("active.json")
        guard FileManager.default.fileExists(atPath: stateURL.path) else { return resolution }

        guard let data = try? Data(contentsOf: stateURL),
              var state = try? JSONDecoder().decode(ActiveOtaState.self, from: data),
              matches(state.version, pattern: versionRegex) else {
            try? FileManager.default.removeItem(at: stateURL)
            return resolution
        }

        let minNative = matches(state.minNativeVersion, pattern: versionRegex) ? state.minNativeVersion : state.version
        let bundleDir = otaRoot.appendingPathComponent("bundles/\(state.version)", isDirectory: true)
        let indexURL = bundleDir.appendingPathComponent("index.html")

        if compareVersions(state.version, bundledVer) <= 0 ||
            compareVersions(nativeVer, minNative) < 0 ||
            !FileManager.default.fileExists(atPath: indexURL.path) {
            try? FileManager.default.removeItem(at: stateURL)
            cleanupOldBundles(bundlesDir: otaRoot.appendingPathComponent("bundles", isDirectory: true), keep: nil)
            return resolution
        }

        if state.pendingBoots >= 2 {
            try? FileManager.default.removeItem(at: stateURL)
            cleanupOldBundles(bundlesDir: otaRoot.appendingPathComponent("bundles", isDirectory: true), keep: nil)
            resolution.rolledBack = true
            return resolution
        }

        state.pendingBoots += 1
        if let encoded = try? JSONEncoder().encode(state) {
            try? encoded.write(to: stateURL, options: .atomic)
        }
        resolution.activeAssets = bundleDir
        resolution.activeOtaVersion = state.version
        return resolution
    }

    init(
        startup: StartupResolution,
        bundledAssets: URL,
        profileRoot: URL,
        proxyAddress: @escaping () -> String,
        applyAssets: @escaping (URL) -> Void,
        emitProgress: @escaping (String, Int64, Int64) -> Void
    ) {
        self.bundledAssets = bundledAssets
        self.profileRoot = profileRoot
        self.nativeVersion = startup.nativeVersion
        self.bundledVersion = startup.bundledVersion
        self.activeOtaVersion = startup.activeOtaVersion
        self.rolledBack = startup.rolledBack
        self.proxyAddress = proxyAddress
        self.applyAssets = applyAssets
        self.emitProgress = emitProgress
    }

    func handle(id: String, action: String, payloadJson: String?, reply: @escaping ([String: Any]) -> Void) {
        switch action {
        case "cancel":
            if currentId == id {
                currentTask?.cancel()
            }
            reply(result(id: id, value: describeStatus()))
            return
        case "status":
            reply(result(id: id, value: describeStatus()))
            return
        case "confirm-boot":
            confirmBoot()
            reply(result(id: id, value: describeStatus()))
            return
        case "reset-ota":
            guard currentTask == nil else { reply(errorReply(id: id, code: "busy")); return }
            let target = resetOta()
            reply(result(id: id, value: describeStatus()))
            DispatchQueue.main.async { [weak self] in self?.applyAssets(target) }
            return
        case "apply-ota", "install-package":
            break
        default:
            reply(errorReply(id: id, code: "invalid_action"))
            return
        }

        guard currentTask == nil else {
            reply(errorReply(id: id, code: "busy"))
            return
        }
        guard let raw = payloadJson?.data(using: .utf8),
              let payload = try? JSONDecoder().decode(UpdatePayload.self, from: raw) else {
            reply(errorReply(id: id, code: "invalid_payload"))
            return
        }

        currentId = id
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                if action == "apply-ota" {
                    let nextAssets = try await self.applyOta(id: id, payload: payload)
                    await MainActor.run {
                        self.currentTask = nil
                        self.currentId = nil
                        reply(self.result(id: id, value: self.describeStatus()))
                        self.applyAssets(nextAssets)
                    }
                } else {
                    let dmgURL = try await self.downloadInstaller(id: id, payload: payload)
                    await MainActor.run {
                        self.currentTask = nil
                        self.currentId = nil
                        NSWorkspace.shared.open(dmgURL)
                        reply(self.result(id: id, value: self.describeStatus()))
                    }
                }
            } catch UpdateFailure.code(let code) {
                await MainActor.run {
                    self.currentTask = nil
                    self.currentId = nil
                    reply(self.errorReply(id: id, code: code))
                }
            } catch is CancellationError {
                await MainActor.run {
                    self.currentTask = nil
                    self.currentId = nil
                    reply(self.errorReply(id: id, code: "cancelled"))
                }
            } catch let urlError as URLError where urlError.code == .cancelled {
                await MainActor.run {
                    self.currentTask = nil
                    self.currentId = nil
                    reply(self.errorReply(id: id, code: "cancelled"))
                }
            } catch is URLError {
                await MainActor.run {
                    self.currentTask = nil
                    self.currentId = nil
                    reply(self.errorReply(id: id, code: "network"))
                }
            } catch {
                await MainActor.run {
                    self.currentTask = nil
                    self.currentId = nil
                    reply(self.errorReply(id: id, code: "failed"))
                }
            }
        }
    }

    private func describeStatus() -> [String: Any] {
        [
            "nativeVersion": nativeVersion,
            "bundledVersion": bundledVersion,
            "activeOtaVersion": activeOtaVersion,
            "rolledBack": rolledBack,
        ]
    }

    private func confirmBoot() {
        rolledBack = false
        let stateURL = profileRoot.appendingPathComponent("ota/active.json")
        guard let data = try? Data(contentsOf: stateURL),
              var state = try? JSONDecoder().decode(ActiveOtaState.self, from: data) else { return }
        if state.pendingBoots != 0 {
            state.pendingBoots = 0
            if let encoded = try? JSONEncoder().encode(state) {
                try? encoded.write(to: stateURL, options: .atomic)
            }
        }
    }

    private func resetOta() -> URL {
        let otaRoot = profileRoot.appendingPathComponent("ota", isDirectory: true)
        try? FileManager.default.removeItem(at: otaRoot.appendingPathComponent("active.json"))
        activeOtaVersion = ""
        rolledBack = false
        Self.cleanupOldBundles(bundlesDir: otaRoot.appendingPathComponent("bundles", isDirectory: true), keep: nil)
        return bundledAssets
    }

    private func applyOta(id: String, payload: UpdatePayload) async throws -> URL {
        let version = (payload.version ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let minNativeRaw = (payload.minNativeVersion ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let minNative = minNativeRaw.isEmpty ? version : minNativeRaw
        let expectedSha = (payload.sha256 ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        guard Self.matches(version, pattern: Self.versionRegex),
              Self.matches(minNative, pattern: Self.versionRegex) else {
            throw UpdateFailure.code("invalid_version")
        }
        guard Self.matches(expectedSha, pattern: Self.sha256Regex) else {
            throw UpdateFailure.code("checksum_required")
        }
        guard Self.compareVersions(nativeVersion, minNative) >= 0 else {
            throw UpdateFailure.code("native_upgrade_required")
        }
        let urls = Self.filterAllowedUrls(payload.urls)
        guard !urls.isEmpty else { throw UpdateFailure.code("invalid_url") }

        let fm = FileManager.default
        let otaRoot = profileRoot.appendingPathComponent("ota", isDirectory: true)
        try fm.createDirectory(at: otaRoot, withIntermediateDirectories: true)
        let tempZip = otaRoot.appendingPathComponent("download-\(UUID().uuidString).zip")
        let stagingDir = otaRoot.appendingPathComponent("staging-\(UUID().uuidString)", isDirectory: true)
        defer {
            try? fm.removeItem(at: tempZip)
            try? fm.removeItem(at: stagingDir)
        }

        let actualSha = try await downloadWithFailover(id: id, urls: urls, destination: tempZip, maxBytes: Self.maxOtaBytes)
        guard actualSha == expectedSha else {
            throw UpdateFailure.code("checksum_mismatch")
        }

        try Self.extractZipSafely(zipURL: tempZip, destination: stagingDir)
        guard fm.fileExists(atPath: stagingDir.appendingPathComponent("index.html").path) else {
            throw UpdateFailure.code("invalid_bundle")
        }

        let bundlesRoot = otaRoot.appendingPathComponent("bundles", isDirectory: true)
        try fm.createDirectory(at: bundlesRoot, withIntermediateDirectories: true)
        let targetDir = bundlesRoot.appendingPathComponent(version, isDirectory: true)
        if fm.fileExists(atPath: targetDir.path) {
            try? fm.removeItem(at: targetDir)
        }
        try fm.moveItem(at: stagingDir, to: targetDir)

        let state = ActiveOtaState(version: version, minNativeVersion: minNative, sha256: expectedSha, pendingBoots: 0)
        let encoded = try JSONEncoder().encode(state)
        try encoded.write(to: otaRoot.appendingPathComponent("active.json"), options: .atomic)

        await MainActor.run {
            self.activeOtaVersion = version
            self.rolledBack = false
        }
        Self.cleanupOldBundles(bundlesDir: bundlesRoot, keep: version)
        return targetDir
    }

    private func downloadInstaller(id: String, payload: UpdatePayload) async throws -> URL {
        let version = (payload.version ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.matches(version, pattern: Self.versionRegex) else {
            throw UpdateFailure.code("invalid_version")
        }
        let rawName = (payload.file ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let fileName = rawName.isEmpty ? "Desktop-Workspace-\(version)-macos-arm64.dmg" : (rawName as NSString).lastPathComponent
        guard Self.matches(fileName, pattern: Self.dmgNameRegex) else {
            throw UpdateFailure.code("invalid_file")
        }
        let expectedSha = (payload.sha256 ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !expectedSha.isEmpty && !Self.matches(expectedSha, pattern: Self.sha256Regex) {
            throw UpdateFailure.code("invalid_checksum")
        }
        let urls = Self.filterAllowedUrls(payload.urls)
        guard !urls.isEmpty else { throw UpdateFailure.code("invalid_url") }

        let fm = FileManager.default
        let downloadsDir = fm.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? profileRoot.appendingPathComponent("updates", isDirectory: true)
        try fm.createDirectory(at: downloadsDir, withIntermediateDirectories: true)
        let tempFile = profileRoot.appendingPathComponent("ota/dmg-\(UUID().uuidString).part")
        try fm.createDirectory(at: tempFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tempFile) }

        let actualSha = try await downloadWithFailover(id: id, urls: urls, destination: tempFile, maxBytes: Self.maxInstallerBytes)
        if !expectedSha.isEmpty && actualSha != expectedSha {
            throw UpdateFailure.code("checksum_mismatch")
        }

        let finalURL = downloadsDir.appendingPathComponent(fileName)
        if fm.fileExists(atPath: finalURL.path) {
            try? fm.removeItem(at: finalURL)
        }
        try fm.moveItem(at: tempFile, to: finalURL)
        return finalURL
    }

    private func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 600
        let proxy = proxyAddress()
        if !proxy.isEmpty, let comps = URLComponents(string: proxy), let host = comps.host, let port = comps.port {
            let cleanHost = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            config.connectionProxyDictionary = [
                kCFNetworkProxiesHTTPEnable as String: 1,
                kCFNetworkProxiesHTTPProxy as String: cleanHost,
                kCFNetworkProxiesHTTPPort as String: port,
                kCFNetworkProxiesHTTPSEnable as String: 1,
                kCFNetworkProxiesHTTPSProxy as String: cleanHost,
                kCFNetworkProxiesHTTPSPort as String: port,
            ]
        }
        return URLSession(configuration: config)
    }

    private func downloadWithFailover(id: String, urls: [URL], destination: URL, maxBytes: Int64) async throws -> String {
        let session = makeSession()
        defer { session.finishTasksAndInvalidate() }
        var lastError: Error = URLError(.cannotConnectToHost)

        for url in urls {
            try Task.checkCancellation()
            do {
                var req = URLRequest(url: url)
                req.setValue("DesktopWorkspace-macOS-Updater/\(nativeVersion)", forHTTPHeaderField: "User-Agent")
                let (bytes, response) = try await session.bytes(for: req)
                guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    lastError = URLError(.badServerResponse)
                    continue
                }
                let expectedLength = http.expectedContentLength
                if expectedLength > maxBytes {
                    throw UpdateFailure.code("too_large")
                }

                FileManager.default.createFile(atPath: destination.path, contents: nil)
                let handle = try FileHandle(forWritingTo: destination)
                defer { try? handle.close() }

                var hasher = SHA256()
                var buffer = Data()
                buffer.reserveCapacity(65536)
                var downloaded: Int64 = 0
                var lastEmit = DispatchTime.now()

                for try await byte in bytes {
                    buffer.append(byte)
                    if buffer.count >= 65536 {
                        try Task.checkCancellation()
                        downloaded += Int64(buffer.count)
                        if downloaded > maxBytes { throw UpdateFailure.code("too_large") }
                        hasher.update(data: buffer)
                        try handle.write(contentsOf: buffer)
                        buffer.removeAll(keepingCapacity: true)
                        let now = DispatchTime.now()
                        if now.uptimeNanoseconds - lastEmit.uptimeNanoseconds >= 120_000_000 {
                            lastEmit = now
                            emitProgress(id, downloaded, expectedLength)
                        }
                    }
                }
                if !buffer.isEmpty {
                    downloaded += Int64(buffer.count)
                    if downloaded > maxBytes { throw UpdateFailure.code("too_large") }
                    hasher.update(data: buffer)
                    try handle.write(contentsOf: buffer)
                }
                emitProgress(id, downloaded, expectedLength > 0 ? expectedLength : downloaded)
                let digest = hasher.finalize()
                return digest.map { String(format: "%02x", $0) }.joined()
            } catch UpdateFailure.code(let c) {
                throw UpdateFailure.code(c)
            } catch is CancellationError {
                throw CancellationError()
            } catch let urlErr as URLError where urlErr.code == .cancelled {
                throw urlErr
            } catch {
                lastError = error
                try? FileManager.default.removeItem(at: destination)
            }
        }
        throw lastError
    }

    private static func extractZipSafely(zipURL: URL, destination: URL) throws {
        let listProc = Process()
        listProc.executableURL = URL(fileURLWithPath: "/usr/bin/zipinfo")
        listProc.arguments = ["-1", zipURL.path]
        let pipe = Pipe()
        listProc.standardOutput = pipe
        listProc.standardError = FileHandle.nullDevice
        try listProc.run()
        let listData = pipe.fileHandleForReading.readDataToEndOfFile()
        listProc.waitUntilExit()
        guard listProc.terminationStatus == 0,
              let output = String(data: listData, encoding: .utf8) else {
            throw UpdateFailure.code("invalid_bundle")
        }
        for line in output.split(whereSeparator: \.isNewline) {
            let entry = String(line)
            if entry.isEmpty || entry.hasPrefix("/") || entry.contains("\\") ||
                entry.split(separator: "/").contains("..") {
                throw UpdateFailure.code("invalid_bundle")
            }
        }

        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", zipURL.path, destination.path]
        ditto.standardOutput = FileHandle.nullDevice
        ditto.standardError = FileHandle.nullDevice
        try ditto.run()
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else {
            throw UpdateFailure.code("invalid_bundle")
        }

        if let enumerator = FileManager.default.enumerator(
            at: destination,
            includingPropertiesForKeys: [.isSymbolicLinkKey],
            options: []
        ) {
            for case let item as URL in enumerator {
                if (try? item.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true {
                    throw UpdateFailure.code("invalid_bundle")
                }
            }
        }
    }

    private static func filterAllowedUrls(_ raw: [String]?) -> [URL] {
        guard let raw else { return [] }
        return raw.compactMap { item in
            let trimmed = item.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased() else { return nil }
            if scheme == "https" { return url }
            if scheme == "http", let host = url.host?.lowercased(),
               host == "127.0.0.1" || host == "localhost" {
                return url
            }
            return nil
        }
    }

    static func compareVersions(_ left: String, _ right: String) -> Int {
        let (a, preA) = parseVersion(left)
        let (b, preB) = parseVersion(right)
        for i in 0..<3 where a[i] != b[i] {
            return a[i] < b[i] ? -1 : 1
        }
        if preA.isEmpty && preB.isEmpty { return 0 }
        if preA.isEmpty { return 1 }
        if preB.isEmpty { return -1 }
        return preA < preB ? -1 : (preA > preB ? 1 : 0)
    }

    private static func parseVersion(_ value: String) -> ([Int], String) {
        var clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.lowercased().hasPrefix("v") { clean.removeFirst() }
        var pre = ""
        if let dash = clean.firstIndex(of: "-") {
            pre = String(clean[clean.index(after: dash)...])
            clean = String(clean[..<dash])
        }
        let parts = clean.split(separator: ".")
        var nums = [0, 0, 0]
        for i in 0..<min(3, parts.count) {
            nums[i] = Int(parts[i]) ?? 0
        }
        return (nums, pre)
    }

    private static func readHtmlVersion(at url: URL) -> String? {
        guard let html = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        let pattern = #"<meta\s+[^>]*name\s*=\s*["']application-version["'][^>]*content\s*=\s*["']([^"']+)["']|<meta\s+[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']application-version["']"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: html, range: NSRange(html.startIndex..., in: html)) else {
            return nil
        }
        let range = match.range(at: 1).location != NSNotFound ? match.range(at: 1) : match.range(at: 2)
        guard let swiftRange = Range(range, in: html) else { return nil }
        let ver = String(html[swiftRange]).trimmingCharacters(in: .whitespacesAndNewlines)
        return matches(ver, pattern: versionRegex) ? ver : nil
    }

    private static func matches(_ text: String, pattern: String) -> Bool {
        !text.isEmpty && text.range(of: pattern, options: .regularExpression) != nil
    }

    private static func cleanupOldBundles(bundlesDir: URL, keep: String?) {
        guard let items = try? FileManager.default.contentsOfDirectory(at: bundlesDir, includingPropertiesForKeys: nil) else {
            return
        }
        for url in items where url.lastPathComponent != keep {
            try? FileManager.default.removeItem(at: url)
        }
    }

    private func result(id: String, value: Any) -> [String: Any] {
        ["id": id, "channel": Self.channel, "value": value]
    }

    private func errorReply(id: String, code: String) -> [String: Any] {
        ["id": id, "channel": Self.channel, "error": code]
    }
}
