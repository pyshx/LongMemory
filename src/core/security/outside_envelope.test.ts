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
 *  file  : src/core/security/outside_envelope.test.ts
 *  usage : strips the one envelope body from a text so a walk can find stored text left outside it
 */



import assert from 'node:assert/strict';
import { parse_enveloped_json } from './envelope.js';

export const outside_envelope = (text: string, json = true): string => {
    const start = text.indexOf('<longmemory-data>');
    const end = text.indexOf('</longmemory-data>');
    if (start < 0 || end < start) return text;
    if (json) parse_enveloped_json(text);
    assert.equal(text.indexOf('<longmemory-data>', start + 1), -1, 'one envelope per text');
    return text.slice(0, start) + text.slice(end);
};
