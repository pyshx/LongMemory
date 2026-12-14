/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : tools/approval-helper/main.swift
 *  usage : holds the operator's approval key in the Secure Enclave and signs an approval after Touch ID
 */

import CryptoKit
import Foundation
import LocalAuthentication
import Security

// Exit codes the CLI maps to its messages.
enum Outcome: Int32 { case ok = 0, failed = 1, cancelled = 2, no_key = 3 }

func stop(_ outcome: Outcome, _ message: String) -> Never {
    FileHandle.standardError.write(Data("longmemory-approval: \(message)\n".utf8))
    exit(outcome.rawValue)
}

let usage = "usage: longmemory-approval pubkey | longmemory-approval sign <base64 approval payload>"

// The key blob lives in the home of the user running the helper, found from the user database
// rather than $HOME, so a caller cannot point the helper at another blob.
func key_file() -> String {
    guard let entry = getpwuid(getuid()), let directory = entry.pointee.pw_dir else { stop(.failed, "cannot find the home directory of this user") }
    return String(cString: directory) + "/Library/Application Support/longmemory/approval-key"
}

func load_key(_ path: String, _ context: LAContext?) -> SecureEnclave.P256.Signing.PrivateKey? {
    var info = stat()
    guard lstat(path, &info) == 0 else { return nil }
    guard info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(), info.st_mode & 0o077 == 0 else {
        stop(.failed, "\(path) must be a regular file of yours that only you can read")
    }
    guard let blob = FileManager.default.contents(atPath: path) else { stop(.failed, "cannot read \(path)") }
    do { return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context) }
    catch { stop(.failed, "\(path) is not a Secure Enclave key of this Mac") }
}

func create_key(_ path: String) -> SecureEnclave.P256.Signing.PrivateKey {
    let directory = (path as NSString).deletingLastPathComponent
    do { try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
    catch { stop(.failed, "cannot create \(directory)") }
    chmod(directory, 0o700)
    var problem: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &problem) else {
        stop(.failed, "cannot create the key's access control")
    }
    let key: SecureEnclave.P256.Signing.PrivateKey
    do { key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access) }
    catch { stop(.failed, "the Secure Enclave did not create a key: \(error.localizedDescription)") }
    let descriptor = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard descriptor >= 0 else { stop(.failed, "cannot create \(path)") }
    let blob = key.dataRepresentation
    let written = blob.withUnsafeBytes { write(descriptor, $0.baseAddress, blob.count) }
    close(descriptor)
    guard written == blob.count else { stop(.failed, "cannot write \(path)") }
    return key
}

// Keeps the prompt to printable text, so an id cannot reorder or hide the words around it.
func printable(_ text: String, limit: Int) -> String {
    let kept = text.unicodeScalars.map { scalar -> Character in
        switch scalar.properties.generalCategory {
        case .control, .format, .lineSeparator, .paragraphSeparator, .privateUse, .surrogate, .unassigned: return "?"
        default: return Character(scalar)
        }
    }
    let clean = String(kept)
    return clean.count > limit ? String(clean.prefix(limit)) + "..." : clean
}

// The Touch ID prompt is built here from the payload being signed, never from caller text.
func reason(for payload: Data) -> String {
    guard payload.count <= 1 << 20,
          let object = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
          object["v"] as? Int == 1,
          let kind = object["kind"] as? String, kind == "skill" || kind == "asset",
          let id = object["id"] as? String,
          let version = object["version"] as? Int,
          let hash = object["content_sha256"] as? String, hash.count == 64,
          let agents = object["agents"] as? [Any] else {
        stop(.failed, "the payload is not a LongMemory approval payload")
    }
    let mode = object["injection_mode"] as? String ?? "no"
    let bindings = agents.isEmpty ? "every agent" : "\(agents.count) binding\(agents.count == 1 ? "" : "s")"
    return "approve \(kind) \(printable(id, limit: 80)) v\(version), content \(hash.prefix(12)), \(printable(mode, limit: 12)) injection, \(bindings)"
}

guard getuid() != 0, geteuid() != 0 else { stop(.failed, "refusing to run as root: the approval key belongs to the operator's own user") }
guard SecureEnclave.isAvailable else { stop(.failed, "this Mac has no Secure Enclave") }

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "pubkey" where arguments.count == 1:
    let path = key_file()
    let key = load_key(path, nil) ?? create_key(path)
    print(key.publicKey.pemRepresentation)
case "sign" where arguments.count == 2:
    guard let payload = Data(base64Encoded: arguments[1]) else { stop(.failed, "the payload is not base64") }
    let context = LAContext()
    context.localizedReason = reason(for: payload)
    guard let key = load_key(key_file(), context) else { stop(.no_key, "no approval key exists; create one with: longmemory approval pubkey") }
    do { print(try key.signature(for: payload).derRepresentation.base64EncodedString()) }
    catch { stop(.cancelled, "Touch ID did not authorize the signature: \(error.localizedDescription)") }
default:
    stop(.failed, usage)
}
