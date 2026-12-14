/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/server/stored_text_surfaces.test.ts
 *  usage : walks every REST route and MCP tool, resource, and prompt and checks stored text comes back only inside one envelope
 */


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { create_long_memory_app, routes } from './app.js';
import type { server_config } from './config.js';
import { parse_enveloped_json } from '../core/security/envelope.js';
import { control_db } from '../control/control_db.js';

const marker = 'Qzmarker7f3a';
const project_id = 'roadmap';

const config = (directory: string): server_config => ({
    host: '127.0.0.1',
    port: 0,
    api_key: null,
    control_db_path: join(directory, 'control.db'),
    mcp_http: true,
    max_payload_size: 1_048_576,
    rate_limit: { enabled: false, window_ms: 60_000, max_requests: 100 },
    log_auth: false,
    telemetry: true,
    allowed_origins: [],
    max_active_requests: 64,
    embedding: null,
    memory: { store: 'sqlite', db_path: join(directory, 'memory.db'), tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
});

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

// Where the marker may appear in a text: only inside its one envelope. Returns the text with that
// envelope's body removed, so a marker left in it sits outside the envelope.
const outside_envelope = (text: string): string => {
    const start = text.indexOf('<longmemory-data>');
    if (start < 0) return text;
    parse_enveloped_json(text);
    return text.slice(0, start) + text.slice(text.indexOf('</longmemory-data>'));
};

// A REST reply with its data envelope's body removed.
const rest_outside_envelope = ({ data, ...rest }: { data?: unknown }): string =>
    `${outside_envelope(String(data))}${JSON.stringify(rest)}`;

// Every value stored under key anywhere in value.
const values_in = (value: unknown, key: string): unknown[] => {
    const found: unknown[] = [];
    const visit = (item: unknown) => {
        if (Array.isArray(item)) item.forEach(visit);
        else if (item && typeof item === 'object') {
            for (const [name, child] of Object.entries(item)) {
                if (name === key) found.push(child);
                visit(child);
            }
        }
    };
    visit(value);
    return found;
};

// One server whose project holds the marker in every kind of agent-written text: a memory, a
// decision, a task, a skill, and an asset, written through MCP the way an agent writes them, and a
// memory and a caller-chosen path through REST.
const seeded = async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-stored-text-'));
    const control = new control_db(join(directory, 'control.db'));
    control.create_user({ id: 'alice', display_name: `${marker} Alice` });
    control.create_team({ id: 'core', name: `${marker} core` });
    control.add_member('core', 'alice', 'member');
    const auth = { authorization: `Bearer ${control.create_token({ user_id: 'alice', label: marker }).token}` };
    control.close();
    const app = create_long_memory_app({ config: config(directory) });
    const server = createServer(app.handler);
    const base = await listen(server);
    const client = new Client({ name: 'longmemory-test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: auth } }));
    const rest = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${base}${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...auth },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, text: await response.text() };
    };
    const tool = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as Array<{ text: string }>)[0].text;
        assert.notEqual(result.isError, true, `${name} failed: ${text}`);
        return parse_enveloped_json<Record<string, unknown>>(text);
    };
    const close = async () => {
        await client.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
        rmSync(directory, { recursive: true, force: true });
    };
    const seed = async () => {
        await tool('longmemory_ingest', { project_id, text: `${marker} ships the release train.`, source: 'test' });
        await tool('longmemory_remember_decision', { project_id, decision: `Use ${marker} for releases.`, reason: marker });
        await tool('longmemory_update_task_state', { project_id, task: `${marker} rollout`, status: 'open', what_changed: `${marker} rollout started` });
        const skill = await tool('longmemory_manage_skill', { project_id, action: 'create', name: `${marker} skill`, description: marker, triggers: [marker], instructions: [marker] });
        const asset = await tool('longmemory_manage_asset', { project_id, action: 'register', type: 'llm_wiki', name: `${marker} asset`, description: marker, source_type: 'test', content_ref: `wiki/${marker}.md`, payload: { text: marker } });
        const ingested = await rest('POST', '/v1/ingest', { text: `${marker} owns the deploy window.`, entity_hints: [{ name: marker }], world: `${marker} world` });
        assert.equal(ingested.status, 201, ingested.text);
        const result = parse_enveloped_json<{ node: { id: string } }>(JSON.parse(ingested.text).data);
        const node_id = result.node.id;
        const entity_id = (values_in(result, 'resolved_entities').flat() as Array<{ id: string }>)[0].id;
        const world_id = parse_enveloped_json<Array<{ id: string }>>(JSON.parse((await rest('GET', '/v1/worlds')).text).data)[0].id;
        await rest('GET', `/v1/explain/${marker}`);
        return {
            id: { '/v1/explain/:id': node_id, '/v1/worlds/:id': world_id, '/v1/entities/:id': entity_id } as Record<string, string>,
            skill_id: values_in(skill, 'skill_id')[0] as string,
            asset_id: values_in(asset, 'asset_id')[0] as string,
            node_id, entity_id, world_id,
        };
    };
    try {
        return { rest, client, close, ids: await seed() };
    } catch (error) {
        await close();
        throw error;
    }
};

// A request for each route. A route added to the table without one here fails the walk, so a new
// route cannot go unchecked.
const route_bodies: Record<string, unknown> = {
    'POST /v1/ingest': { text: 'The standup moves to ten.' },
    'POST /v1/recall': { text: marker, mode: 'associative', token_budget: 1024 },
    'POST /v1/project/context': { task: marker, project_id },
    'POST /v1/project/memory/manage': { action: 'archive', project_id, memory_id: 'absent-memory' },
};

const route_queries: Record<string, string> = {
    'GET /v1/timeline': `?text=${marker}`,
};

test('every REST route returns stored text only inside one envelope, and only plain routes skip it', async () => {
    const f = await seeded();
    try {
        assert.ok(routes.length > 0);
        for (const route of routes) {
            const key = `${route.method} ${route.path}`;
            const path = route.path.replace(/:([a-z_]+)/g, (_, name: string) => {
                const id = f.ids[name as 'id'][route.path];
                assert.ok(id, `${key}: the walk has no seeded ${name} for this route`);
                return encodeURIComponent(id);
            });
            if (route.method === 'POST') assert.ok(key in route_bodies, `${key}: the walk has no request body for this route`);
            const response = await f.rest(route.method, `${path}${route_queries[key] ?? ''}`, route_bodies[key]);
            assert.ok(response.status < 400 || key === 'POST /v1/project/memory/manage', `${key} returned ${response.status}: ${response.text}`);
            const payload = JSON.parse(response.text) as { data?: unknown };
            if (route.plain) {
                assert.ok(!response.text.includes(marker), `${key} is plain but returned stored text: ${response.text}`);
                continue;
            }
            assert.equal(typeof payload.data, 'string', `${key} must return its data as one envelope`);
            assert.ok(!rest_outside_envelope(payload).includes(marker), `${key} returned stored text outside its envelope`);
        }
    } finally {
        await f.close();
    }
});

test('a route that returns stored text, such as /v1/explain, carries the marker inside its envelope', async () => {
    const f = await seeded();
    try {
        const response = await f.rest('GET', `/v1/explain/${encodeURIComponent(f.ids.node_id)}`);
        const payload = JSON.parse(response.text) as { data: string };
        assert.ok(payload.data.includes(marker), 'the walk must see the marker it seeded, or it proves nothing');
        assert.ok(!rest_outside_envelope(payload).includes(marker));
    } finally {
        await f.close();
    }
});

// Arguments for each MCP tool. A tool registered without an entry here fails the walk.
const tool_arguments = (ids: Awaited<ReturnType<typeof seeded>>['ids']): Record<string, Record<string, unknown>> => ({
    longmemory_who_am_i: {},
    longmemory_list_spaces: {},
    longmemory_project_context: { project_id, task: marker },
    longmemory_recall: { project_id, query: marker },
    longmemory_ingest: { project_id, text: 'The standup moves to ten.', source: 'test' },
    longmemory_remember_decision: { project_id, decision: 'Use tabs.', reason: 'house style' },
    longmemory_update_task_state: { project_id, task: 'Triage', status: 'open' },
    longmemory_explain: { memory_id: ids.node_id },
    longmemory_report_conflicts: { project_id },
    longmemory_manage_memory: { project_id, action: 'archive', memory_id: 'absent-memory' },
    longmemory_sync_connector: { project_id, connector_id: 'absent-connector' },
    longmemory_match_skills: { project_id, query: marker },
    longmemory_manage_skill: { project_id, action: 'archive', skill_id: ids.skill_id },
    longmemory_code_graph: { project_id, action: 'search', query: marker },
    longmemory_asset_catalog: { project_id, action: 'list', include_unbound: true },
    longmemory_manage_asset: { project_id, action: 'govern', asset_id: ids.asset_id, status: 'candidate' },
});

const template_values = (ids: Awaited<ReturnType<typeof seeded>>['ids']): Record<string, string> => ({
    project_id,
    node_id: ids.node_id,
    entity_id: ids.entity_id,
    world_id: ids.world_id,
    asset_id: ids.asset_id,
    agent_id: 'claude-code',
});

const assert_enveloped = (name: string, texts: string[]) => {
    for (const text of texts) assert.ok(!outside_envelope(text).includes(marker), `${name} returned stored text outside one envelope`);
};

test('every MCP tool, resource, and prompt returns stored text only inside one envelope', async () => {
    const f = await seeded();
    try {
        const args = tool_arguments(f.ids);
        const { tools } = await f.client.listTools();
        assert.ok(tools.length > 0);
        let saw_marker = false;
        for (const { name } of tools) {
            assert.ok(name in args, `${name}: the walk has no arguments for this tool`);
            const result = await f.client.callTool({ name, arguments: args[name] });
            const texts = (result.content as Array<{ type: string; text?: string }>).map((item) => {
                assert.equal(item.type, 'text', `${name} returned ${item.type} content`);
                return item.text ?? '';
            });
            if (result.isError === true) {
                assert.ok(!texts.join('\n').includes(marker), `${name} returned stored text in an error: ${texts.join('\n')}`);
                continue;
            }
            for (const text of texts) parse_enveloped_json(text);
            assert_enveloped(name, texts);
            saw_marker ||= texts.some((text) => text.includes(marker));
        }
        assert.ok(saw_marker, 'the tool walk must see the marker it seeded, or it proves nothing');

        const values = template_values(f.ids);
        const { resourceTemplates } = await f.client.listResourceTemplates();
        const { resources } = await f.client.listResources();
        const uris = [
            ...resources.map((resource) => resource.uri),
            ...resourceTemplates.map(({ uriTemplate }) => uriTemplate.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
                assert.ok(name in values, `${uriTemplate}: the walk has no value for {${name}}`);
                return values[name];
            })),
        ];
        assert.ok(uris.length > 0);
        saw_marker = false;
        for (const uri of uris) {
            const { contents } = await f.client.readResource({ uri });
            const texts = contents.map((item) => {
                assert.ok('text' in item, `${uri} returned non-text contents`);
                return item.text;
            });
            for (const text of texts) parse_enveloped_json(text);
            assert_enveloped(uri, texts);
            saw_marker ||= texts.some((text) => text.includes(marker));
        }
        assert.ok(saw_marker, 'the resource walk must see the marker it seeded, or it proves nothing');

        // A prompt is built from its caller's arguments and reads no stored text, so the marker
        // must not appear in any prompt at all.
        const { prompts } = await f.client.listPrompts();
        for (const prompt of prompts) {
            const prompt_args = Object.fromEntries((prompt.arguments ?? []).map((argument) => [argument.name, 'the caller wrote this']));
            const reply = await f.client.getPrompt({ name: prompt.name, arguments: prompt_args });
            assert.ok(!JSON.stringify(reply).includes(marker), `${prompt.name} returned stored text`);
        }
    } finally {
        await f.close();
    }
});
