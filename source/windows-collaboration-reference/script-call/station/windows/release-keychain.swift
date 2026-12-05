import CryptoKit
import Foundation
import Security

let service = "org.squidproductions.productionstation.windows.release-signing"
let account = "windows-stable-ed25519-v1"
let identity: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
]

enum SigningError: Error {
    case invalidArguments
    case keychain(OSStatus)
    case invalidKey
}

func storedKey(create: Bool) throws -> Curve25519.Signing.PrivateKey {
    var query = identity
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecSuccess {
        guard let bytes = result as? Data else { throw SigningError.invalidKey }
        return try Curve25519.Signing.PrivateKey(rawRepresentation: bytes)
    }
    guard status == errSecItemNotFound && create else { throw SigningError.keychain(status) }
    let key = Curve25519.Signing.PrivateKey()
    var item = identity
    item[kSecAttrLabel as String] = "Production Station Windows release signing"
    item[kSecValueData as String] = key.rawRepresentation
    let saved = SecItemAdd(item as CFDictionary, nil)
    if saved == errSecDuplicateItem { return try storedKey(create: false) }
    guard saved == errSecSuccess else { throw SigningError.keychain(saved) }
    return key
}

func run() throws {
    guard CommandLine.arguments.count == 2 else { throw SigningError.invalidArguments }
    let operation = CommandLine.arguments[1]
    switch operation {
    case "init", "public":
        let key = try storedKey(create: operation == "init")
        let header = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
        print("-----BEGIN PUBLIC KEY-----")
        print((header + key.publicKey.rawRepresentation).base64EncodedString())
        print("-----END PUBLIC KEY-----")
    case "sign":
        let message = FileHandle.standardInput.readDataToEndOfFile()
        let key = try storedKey(create: false)
        print(try key.signature(for: message).base64EncodedString())
    default:
        throw SigningError.invalidArguments
    }
}

do {
    try run()
} catch SigningError.keychain(let status) {
    let reason = SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error"
    FileHandle.standardError.write(Data("Windows release key: \(reason) (\(status))\n".utf8))
    exit(1)
} catch {
    FileHandle.standardError.write(Data("Windows release key operation failed.\n".utf8))
    exit(1)
}
