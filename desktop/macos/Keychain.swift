import Foundation
import CryptoKit
import Security

enum CredentialError: Error { case keychain, invalidData }

private func encryptionKey(create: Bool) throws -> SymmetricKey {
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "local.autodl.gpuwatch.credentials",
        kSecAttrAccount as String: "encryption-key-v1"
    ]
    var lookup = query
    lookup[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    if status == errSecSuccess, let data = result as? Data, data.count == 32 {
        return SymmetricKey(data: data)
    }
    guard status == errSecItemNotFound, create else { throw CredentialError.keychain }
    let key = SymmetricKey(size: .bits256)
    var item = query
    item[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let added = SecItemAdd(item as CFDictionary, nil)
    if added == errSecDuplicateItem { return try encryptionKey(create: false) }
    guard added == errSecSuccess else { throw CredentialError.keychain }
    return key
}

func transformCredential(seal: Bool) throws {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard input.count <= 1024 * 1024 else { throw CredentialError.invalidData }
    let key = try encryptionKey(create: seal)
    let output: Data
    if seal {
        guard let combined = try AES.GCM.seal(input, using: key).combined else { throw CredentialError.invalidData }
        output = combined
    } else {
        output = try AES.GCM.open(AES.GCM.SealedBox(combined: input), using: key)
    }
    try FileHandle.standardOutput.write(contentsOf: output)
}
