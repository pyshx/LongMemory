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
 *  file  : src/cli/context/operator_terminal.ts
 *  usage : tells an operator at a terminal from an agent running the CLI
 */



export const at_operator_terminal = (): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY);

// JSON quoting escapes C0 controls; C1 controls and format characters such as bidi overrides
// pass through it and can still reorder or hide text on a terminal.
export const terminal_safe = (text: string): string =>
    JSON.stringify(text).replace(/[\u0080-\u009f\p{Cf}]/gu, (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`);
