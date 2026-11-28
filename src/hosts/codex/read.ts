// Reading Codex's lines: answers to the table's requests, Codex's own requests, and the thread's notifications; a line not understood changes nothing.
import { effortSwitched, modelSwitched, ranWithoutAsking, readOutside, toolNotAllowed } from "../failures.ts";
import { error, isObject, type Message, result } from "../lines.ts";
import { inside } from "../paths.ts";
import { askToStop, nextBlock, playing, tell, write } from "../state.ts";
import { changeSettled, turnCompleted } from "./setup.ts";
import { sendInterrupt, type State, tellCodeEnds, type Turn } from "./state.ts";
import { approvalAnswer, type CodexTool, toolOfItem, toolOfRequest } from "./tools.ts";

// How Codex's ids begin for a tool called from its code, a JavaScript cell of its exec; and the kinds of the items that give a tool's output to the AI.
const codeCall = "exec-";
const outputs = ["custom_tool_call_output", "function_call_output"];

/** One line of Codex, an object: an answer, a request of Codex's, or a notification of the thread or of a subagent's. */
export function readMessage(state: State, message: Message): void
{
    const hasId = typeof message.id === "number" || typeof message.id === "string";

    if (typeof message.method !== "string") {
        state.requests.answer(message);
    } else if (hasId) {
        readRequest(state, message.method, message.id, isObject(message.params) ? message.params : {});
    } else if (isObject(message.params) && (state.thread === undefined || message.params.threadId === state.thread)) {
        readNotification(state, message.method, message.params);
    } else if (isObject(message.params) && (message.method === "item/started" || message.method === "item/completed")) {
        // An item of another thread, a subagent's: never the AI's prose nor its tools, but held to its limits.
        readItem(state, message.params.item, message.method === "item/completed", false);
    }
}

/** Codex asks: a tool's approval is answered by its kind, and for a tool that reads by the paths it asks; anything else is refused, so that it never waits. */
function readRequest(state: State, method: string, id: unknown, params: Message): void
{
    const turn = playing(state);
    const asked = toolOfRequest(method, params, state.server);

    if (asked === undefined) {
        // A form of an MCP server the table cannot show, as a question to the player, is cancelled; any other request is not handled.
        write(state, method === "mcpServer/elicitation/request" ? result(id, { action: "cancel", content: null, _meta: null }) : error(id, -32601, `The table does not handle ${method}.`));
        return;
    }

    // An MCP server's approval names no tool: it is the one of that server running.
    const running = asked.server === undefined ? undefined : runningTool(turn, asked.server);
    const tool = running?.tool ?? asked;
    const item = typeof params.itemId === "string" ? params.itemId : running?.id;
    const outside = state.allowed.includes(tool.kind) && tool.kind === "read" ? pathOutside(state, tool) : undefined;
    const allowed = state.allowed.includes(tool.kind) && outside === undefined;
    const refusal = outside === undefined
        ? `The table does not let the AI use ${tool.name}: it plays with Chesspal's commands.`
        : `The table lets the AI read only the chat's folder: ${tool.name} asked for ${outside}.`;
    write(state, result(id, approvalAnswer(method, tool, allowed, refusal)));

    if (allowed && item !== undefined) {
        turn?.approved.add(item);
    }

    tell(state, { type: "permission", name: tool.name, kind: tool.kind, allowed });
}

function readNotification(state: State, method: string, params: Message): void
{
    switch (method) {
        case "item/agentMessage/delta":
            return readDelta(state, params);
        case "item/started":
            return readItem(state, params.item, false);
        case "item/completed":
            return readItem(state, params.item, true);
        case "turn/started":
            return readTurnStarted(state, params);
        case "turn/completed":
            return turnCompleted(state, params);
        case "rawResponseItem/completed":
            return readOutput(state, params.item);
        case "thread/settings/updated":
            return readSettings(state, isObject(params.threadSettings) ? params.threadSettings : {});
        case "model/rerouted":
            return readModel(state, params.toModel, undefined);
        default:
            return undefined;
    }
}

/** A piece of the AI's prose: a new block for a new message, or after a tool. */
function readDelta(state: State, params: Message): void
{
    const turn = playing(state);

    if (turn === undefined || typeof params.itemId !== "string" || typeof params.delta !== "string" || params.delta === "" || turn.notes.has(params.itemId)) {
        return;
    }

    tellText(state, turn, params.itemId, params.delta);
}

/**
 * An item of the turn: a message of the AI, whose whole text is told only where none of it came in pieces; or a tool, told started, then done or
 * failed. An item of a subagent's thread, not `own`, is never told: only its tools' ends are held to the table's limits.
 */
function readItem(state: State, item: unknown, completed: boolean, own = true): void
{
    const turn = playing(state);

    if (turn === undefined || !isObject(item) || typeof item.id !== "string") {
        return;
    }

    if (item.type === "agentMessage") {
        // Its notes between tools, as "I look at the board first", in any language and telling what the player must not know, are Codex's own.
        if (item.phase === "commentary") {
            turn.notes.add(item.id);
        } else if (own && completed && typeof item.text === "string" && item.text !== "" && !turn.told.has(item.id)) {
            tellText(state, turn, item.id, item.text);
        }

        return;
    }

    const id = item.id;
    const tool = turn.tools.get(id) ?? toolOfItem(item, state.server);

    if (tool === undefined || turn.ended.has(id)) {
        return;
    }

    if (!turn.tools.has(id)) {
        turn.tools.set(id, tool);

        if (own) {
            turn.toolSince = true;
            tell(state, { type: "tool", id, name: tool.name, kind: tool.kind, state: "started" });
        }
    }

    if (completed) {
        toolEnded(state, turn, id, tool, itemRan(item), own, item.type === "mcpToolCall" && id.startsWith(codeCall));
    }
}

/**
 * An item as the AI's history keeps it: a tool's output, its code's among them, is what the AI reads of its tools; the tools its code called are told
 * ended now, as the table may stop the turn at their end, which before the code returned would leave the AI only the stop.
 */
function readOutput(state: State, item: unknown): void
{
    const turn = playing(state);

    if (turn !== undefined && isObject(item) && outputs.includes(String(item.type))) {
        tellCodeEnds(state, turn);
    }
}

/** Whether a tool's item ended having run: a picture's status is Codex's own words, and only its failure says it did not. */
function itemRan(item: Message): boolean
{
    if (item.type === "imageGeneration") {
        return item.failure === undefined || item.failure === null;
    }

    return item.status === undefined || item.status === "completed";
}

/**
 * A tool's end, told where it is the AI's own, and held until its code returned where its code called it; one that ran, which the table does not allow and
 * was never asked, stops the turn, which fails saying so.
 */
function toolEnded(state: State, turn: Turn, id: string, tool: CodexTool, ran: boolean, own: boolean, fromCode: boolean): void
{
    turn.ended.add(id);
    const end = { type: "tool" as const, id, name: tool.name, kind: tool.kind, state: ran ? "done" as const : "failed" as const };

    if (own && fromCode) {
        turn.codeEnds.push(end);
    } else if (own) {
        tell(state, end);
    }

    const mayUse = state.allowed.includes(tool.kind) && (tool.kind !== "read" || pathOutside(state, tool) === undefined);

    if (ran && !mayUse && !turn.approved.has(id) && turn.failure === undefined) {
        const outside = state.allowed.includes(tool.kind) ? pathOutside(state, tool) : undefined;
        turn.failure = ranWithoutAsking(outside === undefined ? toolNotAllowed(tool.name) : readOutside(tool.name, outside));
        askToStop(state, turn);
    }
}

/** Codex names the turn as it starts it: a stop asked before is told now, as Codex refuses one sent before. */
function readTurnStarted(state: State, params: Message): void
{
    const turn = state.turn;
    const started = isObject(params.turn) ? params.turn.id : undefined;

    if (turn !== undefined && turn.held === undefined && typeof started === "string" && (turn.id === undefined || turn.id === started)) {
        turn.id = started;
        turn.started = true;
        sendInterrupt(state, turn);
    }
}

/** The thread's settings changed: they settle another model asked between turns; else another model or effort than those confirmed fails the turn in course. */
function readSettings(state: State, settings: Message): void
{
    if (state.model.before !== undefined) {
        changeSettled(state, settings.model, settings.effort);
    } else {
        readModel(state, settings.model, settings.effort);
    }
}

function readModel(state: State, model: unknown, effort: unknown): void
{
    const turn = playing(state);
    const { confirmed, effort: asked } = state.model;

    if (turn === undefined || confirmed === undefined) {
        return;
    }

    if (typeof model === "string" && model !== confirmed) {
        turn.failure = modelSwitched(model, confirmed);
        askToStop(state, turn);
    } else if (asked !== undefined && typeof effort === "string" && effort !== asked) {
        turn.failure = effortSwitched(effort, asked);
        askToStop(state, turn);
    }
}

/** Tells a piece of a message, in a new block where the message is another or a tool came since. */
function tellText(state: State, turn: Turn, message: string, text: string): void
{
    if (turn.block < 0 || turn.toolSince || message !== turn.message) {
        nextBlock(turn);
    }

    turn.message = message;
    turn.toolSince = false;
    turn.filled = true;
    turn.told.add(message);
    tell(state, { type: "text", block: turn.block, text });
}

/** The tool of an MCP server started last in the turn and not ended yet. */
function runningTool(turn: Turn | undefined, server: string): { id: string; tool: CodexTool; } | undefined
{
    const running = [...(turn?.tools.entries() ?? [])].filter(([id, tool]) => tool.server === server && !turn?.ended.has(id));
    const last = running.at(-1);
    return last === undefined ? undefined : { id: last[0], tool: last[1] };
}

/** The first path a tool of kind read asks for outside the chat's folder. */
function pathOutside(state: State, tool: CodexTool): string | undefined
{
    const outside = tool.paths.find((path) => typeof path !== "string" || !inside(path, state.folder));
    return outside === undefined ? undefined : String(outside);
}
