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

enum Outcome: Int32 { case ok = 0, failed = 1, cancelled = 2, no_key = 3 }

func stop(_ outcome: Outcome, _ message: String) -> Never {
    FileHandle.standardError.write(Data("longmemory-approval: \(message)\n".utf8))
    exit(outcome.rawValue)
}

let usage = "usage: longmemory-approval pubkey | longmemory-approval sign < approval-payload.json"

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

guard getuid() != 0, geteuid() != 0 else { stop(.failed, "refusing to run as root: the approval key belongs to the operator's own user") }
guard SecureEnclave.isAvailable else { stop(.failed, "this Mac has no Secure Enclave") }

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "pubkey" where arguments.count == 1:
    let path = key_file()
    let key = load_key(path, nil) ?? create_key(path)
    print(key.publicKey.pemRepresentation)
case "sign" where arguments.count == 1:
    var payload = Data()
    do {
        while payload.count <= payload_limit, let chunk = try FileHandle.standardInput.read(upToCount: 65_536), !chunk.isEmpty { payload.append(chunk) }
    } catch { stop(.failed, "cannot read the payload from standard input") }
    guard payload.count <= payload_limit else { stop(.failed, "the payload is over 1 MiB") }
    let context = LAContext()
    guard let reason = approval_reason(payload) else { stop(.failed, "the payload is not a LongMemory approval payload") }
    context.localizedReason = reason
    guard let key = load_key(key_file(), context) else { stop(.no_key, "no approval key exists; create one with: longmemory approval pubkey") }
    do { print(try key.signature(for: payload).derRepresentation.base64EncodedString()) }
    catch { stop(.cancelled, "Touch ID did not authorize the signature: \(error.localizedDescription)") }
default:
    stop(.failed, usage)
}
