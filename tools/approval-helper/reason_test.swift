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
 *  file  : tools/approval-helper/reason_test.swift
 *  usage : checks the Touch ID reason builder without touching any key
 */

import Foundation

@main
struct ReasonTest {
    static var failures = 0

    static func check(_ condition: Bool, _ label: String) {
        if !condition { failures += 1; print("FAIL \(label)") } else { print("ok \(label)") }
    }

    static func payload(_ id: String, hash: String = String(repeating: "a", count: 64), extra: [String: Any] = [:]) -> Data {
        var object: [String: Any] = ["v": 1, "kind": "skill", "project": "p", "id": id, "version": 3, "content_sha256": hash, "injection_mode": "direct", "agents": ["codex"]]
        for (key, value) in extra { object[key] = value }
        return try! JSONSerialization.data(withJSONObject: object)
    }

    static func main() {
        let plain = approval_reason(payload("skill:cleanup"))
        check(plain == "approve skill skill:cleanup v3, content aaaaaaaaaaaa", "a plain id reads back as is: \(plain ?? "nil")")

        let hostile = "skill:x\u{1b}[2A\u{1b}]0;ok\u{07}\u{202e}exe.\u{200b}\u{9b}1J\n\t\u{e003c}\u{115f}"
        let reason = approval_reason(payload(hostile)) ?? ""
        let unsafe = reason.unicodeScalars.filter { scalar in
            scalar.properties.isDefaultIgnorableCodePoint || [.control, .format, .lineSeparator, .paragraphSeparator, .unassigned, .privateUse, .surrogate].contains(scalar.properties.generalCategory)
        }
        check(!reason.isEmpty && unsafe.isEmpty, "controls, bidi, and format characters never reach the reason: \(reason.debugDescription)")
        check(reason.hasPrefix("approve skill skill:x?[2A?]0;ok??exe.??1J????"), "each unsafe scalar shows as ?")

        let long = approval_reason(payload(String(repeating: "x", count: 500))) ?? ""
        check(long.contains(String(repeating: "x", count: 64) + "... v3"), "the id is capped at 64 scalars")

        let mode = approval_reason(payload("skill:a", extra: ["injection_mode": "\u{1b}[2J", "agents": ["\u{202e}"]])) ?? ""
        check(mode == "approve skill skill:a v3, content aaaaaaaaaaaa", "no other payload text reaches the reason")

        check(approval_reason(payload("skill:a", hash: "\u{1b}[2J" + String(repeating: "a", count: 60))) == nil, "a hash that is not 64 hex digits is refused")
        check(approval_reason(payload("skill:a", extra: ["kind": "other"])) == nil, "an unknown kind is refused")
        check(approval_reason(Data("not json".utf8)) == nil, "a payload that is not JSON is refused")

        exit(failures == 0 ? 0 : 1)
    }
}
