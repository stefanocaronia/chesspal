// The chat in Claude Code: its program started with no terminal, spoken to by its stream-json protocol, one JSON object a line each way.
import { type ChatOptions, type Failure, type HostChat, type HostDriver, isHostName, serverNameOf } from "../chat.ts";
import { hosts } from "../names.ts";
import { lackingServerFile } from "../program.ts";
import { heldChat, startHost } from "../state.ts";
import { givenArguments } from "./given.ts";
import { claudeModels } from "./models.ts";
import { agentArguments, claudeEnvironment, claudeProgram, settingArguments, streamArguments } from "./program.ts";
import { builtInTools } from "./protocol.ts";
import { readMessage } from "./read.ts";
import { askModel, changeModel, newTurn, type State, writeStop, writeWords } from "./state.ts";

/** Claude Code as the table drives it. */
export const claudeCode: HostDriver = {
    open: (options) => openClaudeCode(options),
    missing: (folder) => lacking(folder)?.why,
    lacking,
    program: claudeProgram,
    environment: claudeEnvironment,
    models: claudeModels,
    model: "opus",
    efforts: ["low", "medium", "high", "xhigh", "max"],
};

/** What a chat's folder lacks for Claude Code: the file that names Chesspal's server. */
function lacking(folder: string): Failure | undefined
{
    return lackingServerFile(folder, ".mcp.json", hosts.claudeCode.name);
}

/** Opens a chat with the AI in Claude Code, or takes one up again by its session. */
function openClaudeCode(options: ChatOptions): HostChat
{
    // The last guard: a name that could be read as an option never becomes an argument.
    for (const name of [options.model, options.session].filter((value) => value !== undefined)) {
        if (!isHostName(name)) {
            throw new Error(`${JSON.stringify(name.slice(0, 200))} is no name of a model or a chat`);
        }
    }

    const server = serverNameOf(options);
    const state: State = {
        ...startHost(options, hosts.claudeCode.name, programArguments(options)),
        server,
        requests: 0,
        model: { asked: options.model, request: "" },
        ...(options.effort === undefined ? {} : { effort: options.effort }),
        protocol: {
            newTurn,
            words: (turn, text) => writeWords(state, turn, text),
            stop: () => writeStop(state),
            read: (message) => readMessage(state, message),
            change: (model, effort) => changeModel(state, model, effort),
        },
    };
    return heldChat(state, () => askModel(state));
}

/**
 * The program's arguments after its own: the protocol, the model and effort, the folder's settings and its chesspal server alone, or the server and the
 * instructions given, the tools allowed, a subagent asked before it starts, the chat taken up.
 */
function programArguments(options: ChatOptions): string[]
{
    const tools = builtInTools.filter((tool) => options.allowed.includes(tool.kind)).map((tool) => tool.name);
    return [
        ...streamArguments,
        "--include-partial-messages",
        "--permission-prompt-tool",
        "stdio",
        "--model",
        options.model,
        ...(options.effort === undefined ? [] : ["--effort", options.effort]),
        ...settingArguments,
        ...givenArguments(options),
        "--disable-slash-commands",
        "--tools",
        tools.join(","),
        ...(options.allowed.includes("agent") ? agentArguments : []),
        ...(options.session === undefined ? [] : ["--resume", options.session]),
    ];
}
