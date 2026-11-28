// The chat in Codex: its program started with no terminal as `codex app-server`, spoken to by its own JSON-RPC protocol, in the chat's folder; the server
// and the instructions given by who opens it travel in the thread's request alone.
import { type ChatOptions, type Failure, type HostChat, type HostDriver, serverNameOf } from "../chat.ts";
import { Requests } from "../lines.ts";
import { hosts } from "../names.ts";
import { lackingServerFile } from "../program.ts";
import { heldChat, startHost } from "../state.ts";
import { codexModels } from "./models.ts";
import { codexEnvironment, codexProgram, serverArguments } from "./program.ts";
import { readMessage } from "./read.ts";
import { begin, changeModel, writeWords } from "./setup.ts";
import { newTurn, sendInterrupt, type State } from "./state.ts";

/** Codex as the table drives it: the model a new chat proposes is the first Codex lists, the account's own default. */
export const codex: HostDriver = {
    open: (options) => openCodex(options),
    missing: (folder) => lacking(folder)?.why,
    lacking,
    program: codexProgram,
    environment: codexEnvironment,
    models: codexModels,
    model: "",
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
};

/** What a chat's folder lacks for Codex: the file that names Chesspal's server. */
function lacking(folder: string): Failure | undefined
{
    return lackingServerFile(folder, ".codex/config.toml", hosts.codex.name);
}

/**
 * Opens a chat with the AI in Codex, or takes one up again by its thread; the player's words wait until the model is confirmed. A server given, and the
 * instructions, are set on the thread, never on the command line nor in the process's environment.
 */
function openCodex(options: ChatOptions): HostChat
{
    const server = serverNameOf(options);
    const shared = startHost(options, hosts.codex.name, serverArguments(options.folder, options.allowed));
    const state: State = {
        ...shared,
        requests: new Requests((line) => shared.process.write(line)),
        server,
        ...(options.server === undefined ? {} : { given: options.server }),
        ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
        ...(options.session === undefined ? {} : { resumed: options.session }),
        model: { asked: options.model, ...(options.effort === undefined ? {} : { effort: options.effort }) },
        others: [],
        protocol: {
            newTurn,
            words: (turn, text) => writeWords(state, turn, text),
            stop: (turn) => sendInterrupt(state, turn),
            read: (message) => readMessage(state, message),
            change: (model, effort) => changeModel(state, model, effort),
        },
    };
    return heldChat(state, () => begin(state));
}
