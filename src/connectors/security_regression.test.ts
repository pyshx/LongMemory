import test from 'node:test';
import assert from 'node:assert/strict';
import { extract_text } from './transports/extractors/file_analysis.js';
import { google_workspace_transport, onedrive_transport } from './cloud/cloud_transports.js';
import { remote_transcription } from './extraction/content_extractor.js';
import { parse_markdown_sections } from './local/markdown_parser.js';
import { rss_transport } from './transports/web.js';

test('HTML entities decode only once and script text is removed', () => {
    const html = '<p>&amp;lt; &lt;ok&gt;</p><script>secret()</script>';
    assert.equal(extract_text('page.html', Buffer.from(html), 'text/html').text, '&lt; <ok>');
});

test('Google Drive query quotes both backslashes and apostrophes', async () => {
    let query = '';
    const transport = new google_workspace_transport('drive', { access_token: 'x', folder_id: "a\\'b", fetch: async (url) => { query = new URL(String(url)).searchParams.get('q') ?? ''; return Response.json({ files: [] }); } });
    await transport.list({ search: "x\\'y" });
    assert.ok(query.includes("'a\\\\\\'b' in parents"));
    assert.ok(query.includes("name contains 'x\\\\\\'y'"));
});

test('markdown headings preserve text while handling trailing hashes', () => {
    assert.equal(parse_markdown_sections('# Hello world ###\ntext')[0].heading, 'Hello world');
});

test('RSS entities decode only once', async () => {
    const feed = '<rss><channel><item><title>&amp;lt; &lt;ok&gt;</title><link>https://example.org/</link></item></channel></rss>';
    const transport = new rss_transport({ feed_url: 'https://example.org/feed', fetch: async () => new Response(feed) });
    assert.equal((await transport.list()).items[0].name, '&lt; <ok>');
});

test('cloud audio goes to the transcription provider only when the operator allowed it', async () => {
    const calls: string[] = [];
    const fetch = async (url: string | URL | Request) => {
        calls.push(String(url));
        if (String(url).endsWith('/audio/transcriptions')) return Response.json({ text: 'the release train leaves at ten' });
        if (String(url).endsWith('/content')) return new Response(new Uint8Array([73, 68, 51]), { headers: { 'content-type': 'audio/mpeg' } });
        return Response.json({ id: 'clip', name: 'clip.mp3', file: { mimeType: 'audio/mpeg' } });
    };
    const sync = async (allowed: boolean) => {
        const transport = new onedrive_transport({ access_token: 'x', fetch, ...(allowed ? { [remote_transcription]: true as const } : {}) });
        await transport.connect();
        return transport.fetch('clip');
    };
    const previous_key = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-fake';
    try {
        await assert.rejects(sync(false), /--allow-remote-transcription/);
        assert.ok(!calls.some((url) => url.endsWith('/audio/transcriptions')), calls.join(' '));
        assert.equal((await sync(true)).text, 'the release train leaves at ten');
        assert.ok(calls.some((url) => url.endsWith('/audio/transcriptions')));
    } finally {
        if (previous_key === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previous_key;
    }
});
