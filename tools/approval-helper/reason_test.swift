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
        var object: [String: Any] = [
            "v": 2, "op": "approve", "kind": "skill", "tenant": "t", "partition": "alice", "project": "release", "id": id, "version": 3,
            "content_sha256": hash, "injection_mode": "direct", "agents": ["agent:codex:direct:true:false:0.9", "framework:team:pi:summary:true:false:0.5"],
            "not_after": 1_800_000_000_000,
        ]
        for (key, value) in extra { object[key] = value }
        return try! JSONSerialization.data(withJSONObject: object)
    }

    static func main() {
        let plain = approval_reason(payload("skill:cleanup"))
        check(plain == "approve skill skill:cleanup v3 in release, content aaaaaaaaaaaa, until 2027-01-15, mode direct, agents agent \"codex\" direct, framework \"team:pi\" summary",
              "an approval names op, kind, id, version, project, content, expiry, mode, and every agent: \(plain ?? "nil")")

        let revoke = approval_reason(payload("skill:cleanup", extra: ["op": "revoke", "not_after": NSNull(), "injection_mode": NSNull(), "agents": [String]()]))
        check(revoke == "revoke skill skill:cleanup v3 in release, content aaaaaaaaaaaa", "a revoke omits mode, agents, and expiry: \(revoke ?? "nil")")
        check(approval_reason(payload("skill:a", extra: ["op": "revoke"])) == nil, "a revoke that carries an expiry is refused")
        check(approval_reason(payload("skill:a", extra: ["not_after": NSNull()])) == nil, "an approval without an expiry is refused")
        let unbound = approval_reason(payload("asset:wiki", extra: ["kind": "asset", "injection_mode": NSNull(), "agents": [String]()])) ?? ""
        check(unbound.contains("mode none, agents none"), "no bindings read as none: \(unbound)")
        let unscoped = approval_reason(payload("skill:a", extra: ["agents": [String]()])) ?? ""
        check(unscoped.hasSuffix("agents all agents"), "a skill with no agent list reads as all agents: \(unscoped)")
        let posing = approval_reason(payload("skill:a", extra: ["agents": ["agent:codex, content 000000000000, until 2026-12-15\" x:direct:true:false:0.9"]])) ?? ""
        check(posing.hasSuffix("agents agent \"codex, content 000000000000, until 2026-12-15? x\" direct"),
              "a target id stays inside its quotes and cannot close them: \(posing)")

        for (name, mark) in [("curly", "\u{201D}"), ("fullwidth", "\u{FF02}"), ("prime", "\u{2033}")] {
            let faked = approval_reason(payload("skill:a", extra: ["agents": ["agent:codex\(mark) direct, agent \(mark)x:direct:true:false:0.9"]])) ?? ""
            check(faked.hasSuffix("agents agent \"codex? direct, agent ?x\" direct"), "a \(name) quote look-alike in a target id shows as ?: \(faked)")
        }
        for mark in ["\u{275D}", "\u{275E}", "\u{2760}", "\u{1F676}", "\u{1F677}", "\u{1F678}", "\u{02F5}", "\u{02F6}", "\u{A78A}"] {
            let faked = approval_reason(payload("skill:a", extra: ["agents": ["agent:codex\(mark) direct, agent \(mark)x:direct:true:false:0.9"]])) ?? ""
            check(faked.hasSuffix("agents agent \"codex? direct, agent ?x\" direct"), "an ornament quote look-alike in a target id shows as ?: \(faked)")
        }

        let crowd = (0..<40).map { "agent:\(String(repeating: "z", count: 60))\($0):direct:true:false:0.9" }
        let many = approval_reason(payload("skill:a", extra: ["agents": crowd])) ?? ""
        check(many.hasPrefix("approve skill skill:a v3 in release, content aaaaaaaaaaaa, until 2027-01-15, mode direct, agents "),
              "content and expiry come before the agent list: \(many.prefix(120))")
        check(many.components(separatedBy: "agent \"").count - 1 == 8 && many.hasSuffix("z7\" direct, and 32 more"),
              "at most 8 bindings are listed, then the rest are counted: \(many.suffix(80))")

        let hostile = "skill:x\u{1b}[2A\u{1b}]0;ok\u{07}\u{202e}exe.\u{200b}\u{9b}1J\n\t\u{e003c}\u{115f}"
        let unsafe_in = { (reason: String) in reason.unicodeScalars.filter { scalar in
            scalar.properties.isDefaultIgnorableCodePoint || [.control, .format, .lineSeparator, .paragraphSeparator, .unassigned, .privateUse, .surrogate].contains(scalar.properties.generalCategory)
        } }
        let reason = approval_reason(payload(hostile)) ?? ""
        check(!reason.isEmpty && unsafe_in(reason).isEmpty, "controls, bidi, and format characters never reach the reason: \(reason.debugDescription)")
        check(reason.hasPrefix("approve skill skill:x?[2A?]0;ok??exe.??1J????"), "each unsafe scalar shows as ?")

        let fields = approval_reason(payload("skill:a", extra: [
            "project": hostile, "injection_mode": "\u{1b}[2J", "agents": ["agent:\(hostile):direct:true:false:0.9"],
        ])) ?? ""
        check(!fields.isEmpty && unsafe_in(fields).isEmpty, "project, mode, and agent ids are sanitized too: \(fields.debugDescription)")
        check(fields.contains("mode ?[2J"), "the mode goes through shown_id")

        let long = approval_reason(payload(String(repeating: "x", count: 500))) ?? ""
        check(long.contains(String(repeating: "x", count: 64) + "... v3"), "the id is capped at 64 scalars")

        check(approval_reason(payload("skill:a", hash: "\u{1b}[2J" + String(repeating: "a", count: 60))) == nil, "a hash that is not 64 hex digits is refused")
        check(approval_reason(payload("skill:a", extra: ["kind": "other"])) == nil, "an unknown kind is refused")
        check(approval_reason(payload("skill:a", extra: ["op": "grant"])) == nil, "an unknown op is refused")
        check(approval_reason(payload("skill:a", extra: ["v": 1])) == nil, "a version 1 payload is refused")
        check(approval_reason(payload("skill:a", extra: ["version": 0])) == nil, "a version below 1 is refused")
        check(approval_reason(Data(repeating: 0x20, count: payload_limit + 1)) == nil, "a payload over 1 MiB is refused")
        check(approval_reason(Data("not json".utf8)) == nil, "a payload that is not JSON is refused")

        exit(failures == 0 ? 0 : 1)
    }
}
