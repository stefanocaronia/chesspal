// Codex on this computer, as the table starts it: its own program, the arguments of its app-server, and the environment it runs in.
import type { ToolKind } from "../chat.ts";
import { fileOnPath, type FoundProgram, npmProgram } from "../program.ts";

// The npm package of Codex's program, and the name its bin gives the program.
const npmPackage = "@openai/codex";
const binName = "codex";

// What Codex sets in the commands it runs: a Codex started from one of them would take that thread's place and sandbox.
const dropped = /^CODEX_(THREAD_ID|SANDBOX|SANDBOX_NETWORK_DISABLED)$/i;

/** The arguments that ask for the models alone: the app-server on stdio, with no check for updates, and without writing Codex's own skills in its home. */
export const modelArguments = ["app-server", "-c", "check_for_update_on_startup=false", "-c", "skills.bundled.enabled=false"];

/** Codex's own program, never a shim that needs a shell: the first found in a folder of the PATH, then as npm installed its package beside one. */
export function codexProgram(environment: NodeJS.ProcessEnv, platform: string): FoundProgram | undefined
{
    const found = fileOnPath(platform === "win32" ? "codex.exe" : "codex", environment, platform);
    return found === undefined ? npmProgram(npmPackage, binName, environment, platform) : { command: found, args: [] };
}

/**
 * What of the player's own Codex settings stays out of the chat, for this process alone, as Claude Code's chat starts with the folder's settings only:
 * their apps, plugins and skills, a personality of their own, the command they have Codex run at the end of each turn, their developer instructions, and
 * Codex's memories of their chats, which a game would both read and feed. Their global AGENTS.md has no key that leaves it out: the AI reads it.
 */
const playersOwn = [
    "features.apps=false",
    "features.plugins=false",
    "skills.include_instructions=false",
    "skills.bundled.enabled=false",
    "features.skill_search=false",
    'personality="pragmatic"',
    "notify=[]",
    'developer_instructions=""',
    "features.memories=false",
    'history.persistence="none"',
];

/**
 * The program's arguments after its own for a chat: the app-server on stdio, and the chat's folder trusted for this process alone, so that Codex reads
 * the folder's .codex/config.toml, which starts the chesspal server. A key of -c is cut at its dots: a folder with a dot is named in the value instead, as a
 * table of projects holding this folder alone, which Codex adds to the player's. The player's own settings stay out of the chat (playersOwn), and Codex's
 * shell, its look at a picture on the computer and its subagents where the kinds allowed hold none of them; without a shell, so do the rules of the
 * player's commands, which Codex would list to the AI with how to run a command outside its sandbox.
 */
export function serverArguments(folder: string, allowed: ToolKind[]): string[]
{
    // A string of JSON is one of TOML too: its escapes are TOML's.
    const trust = folder.includes(".") ? `projects={${JSON.stringify(folder)}={trust_level="trusted"}}` : `projects.${folder}.trust_level="trusted"`;
    const shell = allowed.includes("shell") ? [] : ["features.shell_tool=false", "include_permissions_instructions=false"];
    const pictures = allowed.includes("read") ? [] : ["features.view_image=false"];
    const agents = allowed.includes("agent") ? [] : ["agents.enabled=false"];
    const settings = [trust, "check_for_update_on_startup=false", ...playersOwn, ...shell, ...pictures, ...agents];
    return ["app-server", ...settings.flatMap((setting) => ["-c", setting])];
}

/** The environment of Codex started by the table: the table's own, which is the player's, without what belongs to a Codex thread it may run in. */
export function codexEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv
{
    return Object.fromEntries(Object.entries(environment).filter(([name]) => !dropped.test(name)));
}
