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
 *  file  : tools/approval-helper/reason.swift
 *  usage : builds the Touch ID reason from an approval payload
 */

import Foundation

func shown_id(_ id: String, limit: Int = 64) -> String {
    var scalars = id.unicodeScalars.map { scalar -> String in
        if scalar == " " { return " " }
        if scalar.properties.isDefaultIgnorableCodePoint { return "?" }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber,
             .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
             .initialPunctuation, .finalPunctuation, .otherPunctuation,
             .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
            return String(scalar)
        default:
            return "?"
        }
    }
    if scalars.count > limit { scalars = Array(scalars.prefix(limit)) + ["..."] }
    return scalars.joined()
}

let payload_limit = 1 << 20

func utc_day(_ epoch_ms: Int) -> String {
    let formatter = DateFormatter()
    formatter.calendar = Calendar(identifier: .iso8601)
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "UTC")
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: Date(timeIntervalSince1970: Double(epoch_ms) / 1000))
}

// The target id is quoted, with any quote mark in it shown as ?, so it cannot pose as later fields.
func quoted_id(_ id: String) -> String {
    "\"" + shown_id(id.replacingOccurrences(of: "\"", with: "?")) + "\""
}

// An agent tuple is target_type:target_id:mode:enabled:required:priority; the target id may itself hold colons.
func agent_target(_ tuple: String) -> String {
    let parts = tuple.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
    guard parts.count >= 6 else { return quoted_id(tuple) }
    return "\(shown_id(parts[0])) \(quoted_id(parts[1..<(parts.count - 4)].joined(separator: ":"))) \(shown_id(parts[parts.count - 4]))"
}

func approval_reason(_ payload: Data) -> String? {
    guard payload.count <= payload_limit,
          let object = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
          object["v"] as? Int == 2,
          let op = object["op"] as? String, op == "approve" || op == "revoke",
          let kind = object["kind"] as? String, kind == "skill" || kind == "asset",
          let id = object["id"] as? String,
          let project = object["project"] as? String,
          let version = object["version"] as? Int, version >= 1,
          let hash = object["content_sha256"] as? String,
          hash.count == 64, hash.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }),
          let agents = object["agents"] as? [String] else {
        return nil
    }
    let head = "\(op) \(kind) \(shown_id(id)) v\(version) in \(shown_id(project))"
    let content = "content \(hash.prefix(12))"
    if op == "revoke" { return object["not_after"] is NSNull ? "\(head), \(content)" : nil }
    guard let not_after = object["not_after"] as? Int, not_after > 0 else { return nil }
    let mode = (object["injection_mode"] as? String).map { shown_id($0) } ?? "none"
    let targets = agents.isEmpty ? (kind == "skill" ? "all agents" : "none") : agents.map(agent_target).joined(separator: ", ")
    return "\(head), mode \(mode), agents \(targets), \(content), until \(utc_day(not_after))"
}
