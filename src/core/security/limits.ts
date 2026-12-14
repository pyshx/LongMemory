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
 *  file  : src/core/security/limits.ts
 *  usage : size limits on text that agents write into memory
 */



export const max_memory_text_chars = 16_384;

export const assert_memory_text_size = (text: string): void => {
    if (text.length > max_memory_text_chars) throw new Error(`memory text is ${text.length} characters; the limit is ${max_memory_text_chars}`);
};
