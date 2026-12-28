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
 *  file  : src/core/project/repository_id.ts
 *  usage : turns a git remote URL into a project id
 */


const max_id_length = 200;
const github_hosts = new Set(['github.com', 'www.github.com', 'ssh.github.com']);
const default_ports: Record<string, string> = { http: '80', https: '443', ssh: '22', 'git+ssh': '22', 'ssh+git': '22' };

type remote_location = { host: string; port: string | null; segments: string[] };

// A checkout can carry a remote that git reads differently from a URL parser. For example, git
// decodes ssh://evil.example%2F@github.com/a/b and connects to evil.example. So only plain URLs
// match: no % before the path, no backslash or control character, and nothing after the path.
// git:// is left out because it does not prove which host answered.
const plain_host = '[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?';
const url_pattern = new RegExp(`^(https?|ssh|git\\+ssh|ssh\\+git)://(?:[\\w.~!$&'()*+,;=:-]+@)?(${plain_host})\\.?(?::(\\d{1,5}))?/([^?#\\\\\\x00-\\x20\\x7f]+)$`);
const scp_pattern = new RegExp(`^(?:([\\w.-]+)@)?(${plain_host}):(?!:)([^\\\\\\x00-\\x1f\\x7f]+)$`);

const path_segments = (path: string) => path.replace(/\/+$/, '').split('/');

const parse_url = (remote: string): remote_location | null => {
    const match = remote.match(url_pattern);
    if (!match) return null;
    const [, scheme, host, port, path] = match;
    try {
        return { host, port: port === undefined || port === default_ports[scheme] ? null : port, segments: path_segments(path).map(decodeURIComponent) };
    } catch {
        return null;
    }
};

// git@host:owner/repo. A path relative to a personal account's home names a different repository
// for each user, so only the shared `git` account may use one outside GitHub.
const parse_scp = (remote: string): remote_location | null => {
    const match = remote.match(scp_pattern);
    if (!match) return null;
    const [, user, host, path] = match;
    if (host.length === 1) return null; // A Windows drive.
    const shared = user === 'git' || path.startsWith('/') || github_hosts.has(host.toLowerCase());
    return shared ? { host, port: null, segments: path_segments(path.replace(/^\//, '')) } : null;
};

const github_id = ({ host, port }: remote_location, segments: string[]): string | null => {
    if (port !== null && !(host.toLowerCase() === 'ssh.github.com' && port === '443')) return null;
    const [owner, name, ...rest] = segments.map((segment) => segment.toLowerCase());
    return rest.length === 0 && /^[\w-]+$/.test(owner) && /^[\w.-]+$/.test(name ?? '') ? `${owner}/${name}` : null;
};

// The project id of a remote: `owner/repo` in lower case on GitHub, `host/path` elsewhere, with the
// port if it is not the default one. Returns null for a remote that names no shared repository, such
// as a local path. A GitHub owner has no dot and every other host is written with one, so the two
// forms never meet. Credentials are never part of the id.
export function repository_id(remote: string): string | null {
    const location = remote.includes('://') ? parse_url(remote) : parse_scp(remote);
    if (!location) return null;
    const segments = [...location.segments];
    const last = segments.pop()?.replace(/\.git$/i, '');
    if (last) segments.push(last);
    // An @ in the path means a malformed URL whose credentials were read as a path.
    if (!segments.length || segments[0] === '~' || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('@'))) return null;
    const host = location.host.toLowerCase();
    if (github_hosts.has(host)) return github_id(location, segments);
    const authority = `${host.includes('.') ? host : `${host}.`}${location.port === null ? '' : `:${location.port}`}`;
    const id = [authority, ...segments].map(encodeURIComponent).join('/');
    return id.length <= max_id_length ? id : null;
}
