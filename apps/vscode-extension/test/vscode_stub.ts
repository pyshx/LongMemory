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
 *  file  : apps/vscode-extension/test/vscode_stub.ts
 *  usage : stands in for the vscode module so tests run the extension's CLI client under node
 */


export type Uri = { fsPath: string };
export type WorkspaceFolder = { uri: Uri; name: string; index: number };
export type Disposable = { dispose(): void };
export type OutputChannel = { appendLine(line: string): void };

const state: { folder: WorkspaceFolder | undefined; settings: Record<string, unknown> } = { folder: undefined, settings: {} };

export const open_workspace = (path: string, settings: Record<string, unknown>) => {
    state.folder = { uri: { fsPath: path }, name: 'test', index: 0 };
    state.settings = settings;
};

export const window: { activeTextEditor: { document: { uri: Uri } } | undefined } = { activeTextEditor: undefined };

export const workspace = {
    isTrusted: true,
    get workspaceFolders() { return state.folder ? [state.folder] : undefined; },
    getWorkspaceFolder: (_uri: Uri) => state.folder,
    getConfiguration: (_section?: string, _scope?: Uri) => ({ get: <T>(key: string, fallback: T): T => (key in state.settings ? state.settings[key] : fallback) as T }),
};
