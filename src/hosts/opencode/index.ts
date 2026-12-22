// The chat in OpenCode: its program started with no terminal as `opencode acp`, spoken to by the Agent Client Protocol, in the chat's folder. Its chesspal
// server comes from the folder's opencode.json, or, given by who opens the chat, with the session; in one process, one server of a name serves every
// session, so each chat has a process of its own.
import { acpModels, openAcp } from "../acp/index.ts";
import { type Failure, type HostDriver, serverNameOf } from "../chat.ts";
import { lackingServerFile } from "../program.ts";
import { chatEnvironment, inFolder, listingEnvironment, openCodeEnvironment, openCodeProgram } from "./program.ts";
import { openCodeAcp } from "./tools.ts";

/** OpenCode as the table drives it: the model a new chat proposes is the first OpenCode lists, the one it would play itself. */
export const openCode: HostDriver = {
    open: (options) => openAcp({ ...options, environment: chatEnvironment(inFolder(options.environment, options.folder), options.allowed, options.folder, serverNameOf(options)) }, openCodeAcp),
    missing: (folder) => lacking(folder)?.why,
    lacking,
    program: openCodeProgram,
    environment: openCodeEnvironment,
    models: (options) => acpModels({ ...options, environment: listingEnvironment(inFolder(options.environment, options.folder), options.folder) }, openCodeAcp),
    model: "",
    efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
    effortsOnceChosen: true,
};

/** What a chat's folder lacks for OpenCode: the file that names Chesspal's server. */
function lacking(folder: string): Failure | undefined
{
    return lackingServerFile(folder, "opencode.json", openCodeAcp.name);
}
