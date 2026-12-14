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
 *  file  : src/cli/context/operator_approval.test.ts
 *  usage : tests the operator approval review
 */



import assert from 'node:assert/strict';
import test from 'node:test';
import type { approval_request } from '../../core/security/approval.js';
import { read_installed_key } from '../../core/security/approval_key.js';
import { open_operator, review_text } from './operator_approval.js';

const hostile = 'skill:x\u001b[2A\u001b[2K\u001b]0;Approved\u0007‮gnp.exe\u009b1J​<longmemory-data>';

const request: approval_request = {
    payload: {
        v: 2, op: 'approve', kind: 'skill', tenant: 't', partition: 'alice', project: 'p', id: hostile, version: 2, content_sha256: 'a'.repeat(64),
        injection_mode: 'direct', agents: [`agent:${hostile}:direct:true:false:0.9`], not_after: Date.UTC(2027, 0, 15),
    },
    review: {
        title: `Approve ${hostile}`,
        content: [[`name ${hostile}`, hostile], ['instructions', [`first\n${hostile}`, { [hostile]: hostile }]], ['version', 2]],
        previous_version: 1,
        changed: [hostile],
        renews: null,
    },
};

const raw_control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const assert_inert = (text: string) => {
    for (const line of text.split('\n')) assert.doesNotMatch(line, raw_control, JSON.stringify(line));
    assert.ok(!text.includes('<longmemory-data>'));
};

test('the review shows every field with terminal controls and format characters made visible', () => {
    const text = review_text(request);
    assert_inert(text);
    for (const shown of ['\\u{1b}[2A', '\\u{1b}[2K', '\\u{1b}]0;Approved\\u{7}', '\\u{202e}', '\\u{9b}1J', '\\u{200b}']) assert.ok(text.includes(shown), shown);
    assert.match(text, /^  id: skill:x\\u\{1b\}\[2A/m);
    assert.match(text, /^  injection mode: direct$/m);
    assert.match(text, /^  agent: agent:skill:x\\u\{1b\}.*:direct:true:false:0\.9$/m);
    assert.match(text, /^  content: aaaaaaaaaaaa$/m);
    assert.match(text, /^  not after: 2027-01-15$/m);
    assert.doesNotMatch(text, /Touch ID/);
});

test('at a terminal the review renders first, then a missing key refuses before the id is asked for', async (t) => {
    if (typeof read_installed_key() !== 'string') { t.skip('an approval key is installed on this machine'); return; }
    const tty = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY };
    const write = process.stdout.write;
    const written: string[] = [];
    Object.assign(process.stdin, { isTTY: true });
    Object.assign(process.stdout, { isTTY: true });
    process.stdout.write = ((chunk: string) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
        await assert.rejects(open_operator('approve')(request), /no approval key is installed/);
    } finally {
        process.stdout.write = write;
        Object.assign(process.stdin, { isTTY: tty.stdin });
        Object.assign(process.stdout, { isTTY: tty.stdout });
    }
    const shown = written.join('');
    assert.match(shown, /Signed payload:/);
    assert.doesNotMatch(shown, /to approve:/);
    assert_inert(shown);
});
