import CryptoKit
import Foundation
import Security

struct ModelSettingsStore {
    private let service: String
    init(profile: URL) {
        service = "io.github.918822019.deepseek-chat.model-settings.v1." + Self.hash(profile.standardizedFileURL.path)
    }

    private static func hash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private struct StorageError: Error {}
    func handle(action: String, scope: String?, value: String?) throws -> String? {
        guard let scope, scope.utf8.count <= 4096,
              scope.range(of: #"\A(?:connection:(?:active|deepseek|nvidia|modelscope|custom)|chat-demo:api-key:(?:deepseek|nvidia|modelscope|custom)(?::[^\r\n\x00]+)?)\z"#, options: .regularExpression) != nil,
              ["read", "save", "seed"].contains(action) else { throw StorageError() }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service, kSecAttrAccount as String: Self.hash(scope)]
        func read() throws -> String? {
            var search = query
            search[kSecReturnData as String] = true
            search[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(search as CFDictionary, &item)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = item as? Data,
                  let decoded = String(data: data, encoding: .utf8) else { throw StorageError() }
            return decoded
        }
        if action == "read" { return try read() }
        guard let value, value.utf8.count <= 32768 else { throw StorageError() }
        let payload = [kSecValueData as String: Data(value.utf8)]
        var entry = query
        entry[kSecAttrLabel as String] = "Desktop Workspace"
        entry[kSecValueData as String] = payload[kSecValueData as String]
        let status = SecItemAdd(entry as CFDictionary, nil)
        if status == errSecDuplicateItem {
            if action == "seed" { return try read() }
            guard SecItemUpdate(query as CFDictionary, payload as CFDictionary) == errSecSuccess else { throw StorageError() }
        } else if status != errSecSuccess { throw StorageError() }
        return action == "seed" ? value : nil
    }
}
