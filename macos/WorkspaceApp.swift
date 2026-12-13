import AppKit
import Darwin
import Network
import WebKit

final class WorkspaceApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    let resources: URL
    let helperURL: URL
    let profile: URL
    private(set) var service = HostProcess()
    private var restarting = false
    private var canRestart: Bool { Bundle.main.bundleURL.pathExtension == "app" }
    private(set) var window: NSWindow!
    private(set) var web: WKWebView!
    private var entry: URL?
    private var choosing = false
    private lazy var modelSettings = ModelSettingsStore(profile: profile)
    private var activeAssets: URL!
    private var updater: AppUpdater!
    private var activeProxy = ""
    private var proxyFile: URL { profile.appendingPathComponent("network-proxy") }

    // The integration runner supplies a temporary WebKit context and operates the same native panel.
    var configureWeb: ((WKWebViewConfiguration) -> Void)?
    var configurePanel: ((NSOpenPanel) -> Void)?
    var loaded: ((WKWebView) -> Void)?
    var opened: ((URL, Bool) -> Void)?
    var onFailure: ((String) -> Void)?

    init(resources: URL, helperURL: URL, profile: URL) {
        self.resources = resources
        self.helperURL = helperURL
        self.profile = profile
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        configureWeb?(config)
        do {
            activeProxy = try readProxy()
            if !activeProxy.isEmpty {
                guard let address = URLComponents(string: activeProxy), let host = address.host,
                      let rawPort = address.port, let port = NWEndpoint.Port(String(rawPort))
                else { throw ProxySettingsError.invalid }
                let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))), port: port)
                var proxy = ProxyConfiguration(httpCONNECTProxy: endpoint, tlsOptions: nil)
                proxy.excludedDomains = ["localhost", "127.0.0.1", "::1"]
                config.websiteDataStore.proxyConfigurations = [proxy]
            }
        } catch {
            fail(error.localizedDescription)
            return
        }
        let bundledAssets = resources.appendingPathComponent("dist")
        let startup = AppUpdater.resolveStartupAssets(bundledAssets: bundledAssets, profile: profile)
        activeAssets = startup.activeAssets
        updater = AppUpdater(
            startup: startup,
            bundledAssets: bundledAssets,
            profileRoot: profile,
            proxyAddress: { [weak self] in self?.activeProxy ?? "" },
            applyAssets: { [weak self] next in self?.switchAssetsAndReload(next) },
            emitProgress: { [weak self] id, downloaded, total in
                self?.emitUpdateProgress(id: id, downloaded: downloaded, total: total)
            }
        )
        let capabilities = "window.__workspaceModelSettings = 1; window.__workspaceDesktopProxy = 1; window.__workspaceAppUpdate = 1;"
            + (canRestart ? "window.__workspaceDesktopProxyRestart = 1;" : "")
        config.userContentController.addUserScript(WKUserScript(source: capabilities,
                                                               injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "workspace")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Desktop Workspace"
        window.minSize = NSSize(width: 420, height: 520)
        window.contentView = web
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        do { try startService() }
        catch { fail(error.localizedDescription) }
    }

    private func startService(reload: Bool = true) throws {
        service.ready = { [weak self] url in
            guard let self, reload || self.entry != url else { return }
            self.entry = url
            self.web.load(URLRequest(url: url))
        }
        service.failed = { [weak self] detail in self?.fail(detail) }
        try service.start(executable: helperURL, assets: activeAssets,
                          profile: profile, proxy: activeProxy)
    }

    private func switchAssetsAndReload(_ nextAssets: URL) {
        activeAssets = nextAssets
        service.stop { [weak self] in
            DispatchQueue.main.async {
                guard let self else { return }
                self.service = HostProcess()
                self.entry = nil
                do { try self.startService(reload: true) }
                catch { self.fail(error.localizedDescription) }
            }
        }
    }

    private func emitUpdateProgress(id: String, downloaded: Int64, total: Int64) {
        DispatchQueue.main.async { [weak self] in
            guard let web = self?.web, UUID(uuidString: id) != nil else { return }
            let script = "window.dispatchEvent(new CustomEvent('workspace-update-progress',{detail:{id:'\(id)',downloaded:\(downloaded),total:\(total)}}));"
            web.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func restartAfterStoppingHelper(completion: @escaping (Bool) -> Void) {
        restarting = true
        // The replacement helper must bind the same origin to recover local WebKit data.
        service.stop { [weak self] in
            guard let self else { completion(false); return }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.createsNewApplicationInstance = true
            NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration) { running, error in
                DispatchQueue.main.async {
                    if running != nil && error == nil {
                        completion(true)
                        NSApp.terminate(nil)
                    } else {
                        self.restarting = false
                        self.service = HostProcess()
                        completion(false)
                        do { try self.startService(reload: false) }
                        catch { self.fail(error.localizedDescription) }
                    }
                }
            }
        }
    }

    private func fail(_ detail: String) {
        if let onFailure { onFailure(detail); return }
        let alert = NSAlert()
        alert.messageText = window?.title ?? "Desktop Workspace"
        alert.informativeText = detail
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationWillTerminate(_ notification: Notification) { service.stop() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url == entry && action.targetFrame?.isMainFrame == true { decisionHandler(.allow); return }
        if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView.url == entry { loaded?(webView) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, webView.url == entry else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView,
                 requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        if frame.isMainFrame, type == .microphone, let entry,
           origin.protocol == entry.scheme, origin.host == entry.host, origin.port == (entry.port ?? 0) {
            decisionHandler(.grant)
            return
        }
        decisionHandler(.deny)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let entry, message.webView?.url == entry,
              message.frameInfo.request.url == entry,
              let body = message.body as? [String: Any], let channel = body["Type"] as? String,
              let id = body["Id"] as? String, UUID(uuidString: id) != nil,
              let action = body["Action"] as? String else { replyHandler(nil, "Invalid workspace message"); return }
        if channel == "model-settings" {
            do {
                let value = try modelSettings.handle(action: action, scope: body["Scope"] as? String, value: body["Value"] as? String)
                replyHandler(["id": id, "channel": channel, "value": (value as Any?) ?? NSNull()], nil)
            } catch { replyHandler(["id": id, "channel": channel, "error": "storage"], nil) }
            return
        }
        if channel == "desktop-proxy" {
            do {
                let address: String
                switch action {
                case "read":
                    address = try readProxy()
                case "restart":
                    address = try readProxy()
                    guard canRestart, !restarting, let expected = body["Value"] as? String,
                          expected == address, expected != activeProxy
                    else { throw ProxySettingsError.invalid }
                    restartAfterStoppingHelper { success in
                        if success {
                            replyHandler(["id": id, "channel": channel, "value": ["address": address, "active": address]], nil)
                        } else {
                            replyHandler(["id": id, "channel": channel, "error": "storage"], nil)
                        }
                    }
                    return
                case "save":
                    guard let value = body["Value"] as? String else { throw ProxySettingsError.invalid }
                    address = try normalizeProxy(value)
                    try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
                    try Data(address.utf8).write(to: proxyFile, options: .atomic)
                default:
                    throw ProxySettingsError.invalid
                }
                replyHandler(["id": id, "channel": channel, "value": ["address": address, "active": activeProxy]], nil)
            } catch {
                let code = error is ProxySettingsError ? "invalid" : "storage"
                replyHandler(["id": id, "channel": channel, "error": code], nil)
            }
            return
        }
        if channel == AppUpdater.channel {
            updater.handle(id: id, action: action, payloadJson: body["Payload"] as? String) { response in
                replyHandler(response, nil)
            }
            return
        }
        if channel == "workspace-plugins", ["connect", "call", "cancel", "disconnect"].contains(action),
           let payload = body["Payload"] as? String, payload.utf8.count <= 512 * 1024 {
            service.send(["Type": channel, "Id": id, "Action": action, "Payload": payload]) { response in
                replyHandler(response, response == nil ? "Plugin service unavailable" : nil)
            }
            return
        }
        guard channel == "task-workspace" else { replyHandler(nil, "Unknown workspace channel"); return }
        let empty: [String: Any] = ["id": id, "channel": "task-workspace", "value": NSNull()]
        let error: [String: Any] = ["id": id, "channel": "task-workspace", "error": "failed"]
        if action == "save-exam-file" {
            guard let name = body["Name"] as? String, name == (name as NSString).lastPathComponent,
                  ["json", "csv"].contains((name as NSString).pathExtension),
                  let content = body["Content"] as? String else { replyHandler(error, nil); return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = name
            panel.beginSheetModal(for: window) { result in
                guard result == .OK, let url = panel.url else { replyHandler(empty, nil); return }
                do { try Data(content.utf8).write(to: url, options: .atomic); replyHandler(empty, nil) }
                catch { replyHandler(["id": id, "channel": channel, "error": "failed"], nil) }
            }
            return
        }
        if action == "select" {
            guard !choosing else { replyHandler(error, nil); return }
            choosing = true
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.title = body["Locale"] as? String == "zh-CN" ? "选择任务资料所在的文件夹" : "Select a source folder"
            configurePanel?(panel)
            panel.beginSheetModal(for: window) { [weak self] response in
                guard let self else { replyHandler(error, nil); return }
                self.choosing = false
                guard response == .OK, let url = panel.url else { replyHandler(empty, nil); return }
                // Foundation can shorten /private/var back to /var, which is a symbolic link.
                // The shared file reader requires the physical path of the user-selected directory.
                guard let physical = url.withUnsafeFileSystemRepresentation({ name in
                    name.flatMap { realpath($0, nil) }
                }) else { replyHandler(error, nil); return }
                let path = FileManager.default.string(withFileSystemRepresentation: physical, length: strlen(physical))
                free(physical)
                self.service.send(["Id": id, "Action": "grant", "Path": path]) {
                    replyHandler($0 ?? error, nil)
                }
            }
            return
        }
        guard ["restore", "read", "save", "open", "reveal"].contains(action) else {
            replyHandler(error, nil); return
        }
        service.send(body) { [weak self] response in
            guard let response else { replyHandler(error, nil); return }
            guard response["error"] == nil, ["open", "reveal"].contains(action) else {
                replyHandler(response, nil); return
            }
            guard let self, let path = response["value"] as? String else { replyHandler(error, nil); return }
            let url = URL(fileURLWithPath: path)
            if action == "reveal" {
                NSWorkspace.shared.activateFileViewerSelecting([url])
                self.opened?(url, true)
                replyHandler(empty, nil)
            } else {
                self.openDocument(url) { success in
                    if success { self.opened?(url, false) }
                    replyHandler(success ? empty : error, nil)
                }
            }
        }
    }

    private enum ProxySettingsError: Error { case invalid }

    private func readProxy() throws -> String {
        do { return try normalizeProxy(String(contentsOf: proxyFile, encoding: .utf8)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return "" }
    }

    private func normalizeProxy(_ input: String) throws -> String {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty { return "" }
        guard value.utf8.count <= 320,
              value.range(of: #"\Ahttp://([a-z0-9.-]+|\[[0-9a-f:.]+\])(:[0-9]{1,5})?/?\z"#,
                          options: [.regularExpression, .caseInsensitive]) != nil,
              let address = URLComponents(string: value), let host = address.host,
              let port = UInt16(exactly: address.port ?? 80), port > 0
        else { throw ProxySettingsError.invalid }
        let name = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        if name.contains(":") {
            guard IPv6Address(name) != nil else { throw ProxySettingsError.invalid }
            return "http://[\(name)]:\(port)"
        }
        let labels = (name.hasSuffix(".") ? String(name.dropLast()) : name).split(separator: ".", omittingEmptySubsequences: false)
        guard name.utf8.count <= 254, labels.allSatisfy({ !$0.isEmpty && $0.count <= 63 && $0.first != "-" && $0.last != "-" })
        else { throw ProxySettingsError.invalid }
        return "http://\(name):\(port)"
    }

    private func openDocument(_ url: URL, completion: @escaping (Bool) -> Void) {
        let workspace = NSWorkspace.shared
        guard let application = workspace.urlForApplication(toOpen: url)
                ?? workspace.urlForApplication(withBundleIdentifier: "com.apple.TextEdit") else {
            completion(false); return
        }
        workspace.open([url], withApplicationAt: application, configuration: NSWorkspace.OpenConfiguration()) {
            running, error in DispatchQueue.main.async { completion(running != nil && error == nil) }
        }
    }
}
