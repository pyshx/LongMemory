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

func approval_reason(_ payload: Data) -> String? {
    guard payload.count <= 1 << 20,
          let object = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
          object["v"] as? Int == 1,
          let kind = object["kind"] as? String, kind == "skill" || kind == "asset",
          let id = object["id"] as? String,
          let version = object["version"] as? Int,
          let hash = object["content_sha256"] as? String,
          hash.count == 64, hash.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }) else {
        return nil
    }
    return "approve \(kind) \(shown_id(id)) v\(version), content \(hash.prefix(12))"
}
