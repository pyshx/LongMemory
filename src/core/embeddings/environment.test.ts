import assert from 'node:assert/strict';
import test from 'node:test';
import { create_embedding_environment } from './environment.js';

const create = (env: NodeJS.ProcessEnv, allow_remote?: boolean) => {
    const warnings: string[] = [];
    const result = create_embedding_environment(env, { logger: (message) => warnings.push(message) }, { allow_remote });
    return { result, warnings };
};

const openai = { LONGMEMORY_EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-fake', LONGMEMORY_OPENAI_BASE_URL: 'http://127.0.0.1:9/v1' };

test('a remote embedding provider without the opt-in warns once and falls back to built-in embeddings', () => {
    const { result, warnings } = create(openai);
    assert.equal(result, null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /openai.*--allow-remote-embeddings/);
});

test('a remote embedding provider with the opt-in is configured', () => {
    const { result, warnings } = create(openai, true);
    assert.equal(result?.config.provider, 'openai');
    assert.deepEqual(warnings, []);
});

test('ollama on a loopback address needs no opt-in', () => {
    for (const url of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434']) {
        const { result, warnings } = create({ LONGMEMORY_EMBEDDING_PROVIDER: 'ollama', LONGMEMORY_OLLAMA_URL: url });
        assert.equal(result?.config.provider, 'ollama', url);
        assert.deepEqual(warnings, [], url);
    }
});

test('ollama on another host is remote', () => {
    const { result, warnings } = create({ LONGMEMORY_EMBEDDING_PROVIDER: 'ollama', LONGMEMORY_OLLAMA_URL: 'http://10.0.0.5:11434' });
    assert.equal(result, null);
    assert.equal(warnings.length, 1);
});

test('a remote fallback behind a local provider is blocked without the opt-in', () => {
    const { result, warnings } = create({ LONGMEMORY_EMBEDDING_PROVIDER: 'ollama', LONGMEMORY_EMBEDDING_FALLBACK: 'gemini', GEMINI_API_KEY: 'fake' });
    assert.equal(result, null);
    assert.match(warnings[0], /gemini/);
});
