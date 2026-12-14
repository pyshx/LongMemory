import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../../cli_app.js';

test('connectors sync sends audio for transcription only with --allow-remote-transcription', async () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-media-'));
    const work = join(root, 'work');
    const media = join(root, 'media');
    mkdirSync(work);
    mkdirSync(media);
    writeFileSync(join(media, 'clip.mp3'), Buffer.from('ID3 fake audio'));
    writeFileSync(join(media, 'other.mp3'), Buffer.from('ID3 more fake audio'));
    const real_fetch = globalThis.fetch;
    const previous_key = process.env.OPENAI_API_KEY;
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
        calls.push(String(url));
        return new Response(JSON.stringify({ text: 'the release train leaves at ten' }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    process.env.OPENAI_API_KEY = 'sk-fake';
    const run = async (args: string[]) => {
        const stderr: string[] = [];
        const code = await run_cli_app([...args, '--cwd', work, '--db', join(root, 'project.db')], { HOME: root, OPENAI_API_KEY: 'sk-fake' }, { stdout: () => {}, stderr: (line) => stderr.push(line), terminal: false });
        return { code, stderr };
    };
    try {
        assert.equal((await run(['connectors', 'add', 'media', '--set', `root=${media}`])).code, 0);
        const off = await run(['connectors', 'sync', 'media']);
        assert.equal(off.code, 0, off.stderr.join(''));
        assert.equal(calls.length, 0, calls.join(' '));
        assert.equal(off.stderr.filter((line) => line.includes('--allow-remote-transcription')).length, 1);
        const on = await run(['connectors', 'sync', 'media', '--allow-remote-transcription']);
        assert.equal(on.code, 0, on.stderr.join(''));
        assert.ok(calls.length > 0 && calls.every((url) => url.endsWith('/audio/transcriptions')), calls.join(' '));
    } finally {
        globalThis.fetch = real_fetch;
        if (previous_key === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previous_key;
        rmSync(root, { recursive: true, force: true });
    }
});
