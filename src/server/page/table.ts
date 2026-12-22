// What only the table's page answers (D-104): another Chesspal version asks it to quit, and the page opens a chat with no chat at the table, through the
// hosts the table offers, starts it again for a new game, and with another model or host or for a new game once it has done, or at once if the player
// says so (D-107); it installs a newer Chesspal between games (D-108). A page a chat serves itself has none of these routes.
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { analystOf, gameAt, namedGame, pliesBeforeClearing, samePosition } from "../../commands/index.ts";
import { isReviewed } from "../../core/index.ts";
import { endOf, gameInAnalysis } from "../../games/index.ts";
import { gameFolder } from "../../profiles/index.ts";
import { tellWatchers } from "./events.ts";
import { bodyOf, isJson, jsonOf, type Refused, runRoute, sendJson } from "./http.ts";
import type { Served } from "./page.ts";
import type { ChatSeat } from "./seat.ts";
import { giveOpening, releaseOpening } from "./windows.ts";

/** A host the table offers a chat in: whether it is installed, the models and efforts the player may choose, and the command to open one by hand. */
export interface ChatHost
{
    readonly name: string;
    readonly installed: boolean;
    readonly models: readonly string[];
    readonly efforts: readonly string[];
    readonly command: string;
}

/**
 * How the table opens a chat: the hosts it offers, and a terminal with one of them, whether one opened; the chat `chesspal play` holds in a folder, with
 * the model and effort it started with, and how it is asked to start it again.
 */
export interface TableChats
{
    hosts(): readonly ChatHost[];
    /** Opens a chat in the host, to review the game in analysis or, `review` false, to play, whatever the page shows meanwhile; without it, as the page shows. */
    open(host: string, review?: boolean): Promise<boolean>;
    held(folder: string): HeldChat | undefined;
    /** Asks for the chat again: with another host, or `updated`, from the Chesspal just installed (D-108). */
    relaunch(folder: string, host?: string, updated?: boolean): boolean;
    /** Tells `changed` when the hosts' choices change: Antigravity's models, read from the player's account; and when what Ollama says changes. */
    watch?(changed: () => void): void;
    /** Ollama on this computer, as last seen, asked again now and then: only where OpenCode is installed, which plays its models (D-117). */
    ollama?(): OllamaState | undefined;
    /** Takes the page's seat for a chat the table drives in its own process: given once, as the page starts. */
    seat?(seat: ChatSeat): void;
    /** Stops the turn in course of the chat the table drives: whether one was in course. */
    stop?(): boolean;
    /** Whether a turn of the chat the table drives is running, whatever it is for. */
    atWork?(): boolean;
    /** When the turn running of the chat the table drives began: none out of a turn. */
    turnSince?(): Date | undefined;
    /** Why the last chat the table drove failed or ended by itself, numbered, until the next chat opens. */
    failure?(): ChatFailure | undefined;
    /** Has the table's analyst go over a game brought to analyse, a new one for a review asked again (`redo`): whether it does; false where it runs none. */
    analyse?(game: string, redo?: boolean): boolean;
    /** When the earliest turn of a helper the table runs at work began: none while none is. */
    helperTurnSince?(): Date | undefined;
    /** Stops the table's analyst, as the player stops the analysis on the page. */
    stopAnalysis?(): void;
    /** The helpers the table runs itself, with the game its analyst goes over: none where it runs none, and the chat at the table has its own. */
    helpers?(): { readonly analysing?: string; } | undefined;
    /** Closes the chats the table drives, as the table closes. */
    close?(): Promise<void>;
}

/**
 * Why a chat the table drove failed or ended by itself: in the host's words, and as a code the page says in the player's language; its number, larger for
 * each, so that each page says it once.
 */
export interface ChatFailure
{
    readonly why: string;
    readonly code: FailureCode;
    readonly number: number;
    /** The host of the chat that failed, as the page names it. */
    readonly host?: string;
    /** When the host's free models used up come back, as a moment in ISO form, where the host said it. */
    readonly until?: string;
}

/** What the table tells apart of a chat's failure: the host is not signed in, its program is missing, the account's limit is reached, its free models are used up, it ended by itself, or else. */
export type FailureCode = "not-signed-in" | "program-missing" | "usage-limit" | "free-limit" | "program-ended" | "other";

/** What the table tells of Ollama: whether it answers, and the context each model it has loaded runs with, by Ollama's name. */
export interface OllamaState
{
    readonly answering: boolean;
    readonly contexts: Readonly<Record<string, number>>;
}

/**
 * The chat `chesspal play` holds: the model and effort its host started with, none for the host's own, the seat, the play's process, and `analysis` when
 * it started it for the game in analysis on the page.
 */
export interface HeldChat
{
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
    readonly seat?: number;
    readonly analysis?: true;
    /** The chat is the table's own, which it drives with no terminal. */
    readonly driven?: true;
    /** The chat was taken up again with its session: it holds a game played before, which a new game wants it clean of (D-57). */
    readonly played?: true;
}

/** A chat opening at the table: one the page asked for, the one started again for a new game, or with another model or host (D-107). */
export type Opening = "chat" | "again" | "restart";

/**
 * What waits for the chat at the table to end its answer (D-107): a start again with another host, or a new game that wants a clean chat, which starts
 * it again; the later request replaces the earlier. `start` starts the new game with the choices kept: whether the chat starts again for it; one that
 * cannot start says why to the pages.
 */
export type ChatWait = { readonly for: "restart"; readonly host: string; } | { readonly for: "new-game"; readonly start: () => boolean; };

/** What the table's page shows of its chat (D-104, D-107). */
export interface TableShown
{
    /** Whether a chat is at the table, and its host among those offered, when it says one. */
    readonly chat: boolean;
    readonly host?: string;
    /** Whether `chesspal play` holds the chat, which the page can then start again; one opened by hand it cannot. With the model and effort it started with. */
    readonly held: boolean;
    readonly started?: HeldChat;
    readonly hosts: readonly ChatHost[];
    readonly opening?: Opening;
    /** A start again or a new game asked while the chat was at work, waiting for it to end its answer, or to be started at once or let go from the page. */
    readonly waiting?: ChatWait["for"];
    /** Why the last new game that waited for the chat could not start, numbered so that each page says it once. */
    readonly refused?: WaitRefused;
    /** Ollama, which plays OpenCode's free models, where OpenCode is installed. */
    readonly ollama?: OllamaState;
    /** The chat at the table is one the table drives, without a terminal, which the page can stop. */
    readonly driven?: true;
    /** Why the last chat the table drove failed or ended by itself. */
    readonly failed?: ChatFailure;
    /** The chat opening is one the table drives, with no terminal. */
    readonly openingDriven?: true;
    /** A turn of the chat the table drives is running, for a move or anything else: the page can stop it. */
    readonly atWork?: true;
    /** The player stopped the chat the table drives, and nothing woke it since: the AI's clock is held. */
    readonly stopped?: true;
    /** The chat the table drives ended its turns twice without the AI's move: the AI's clock is held until the player wakes it. */
    readonly noMove?: true;
}

/** A new game that waited for the chat and could not start: why, and its number, larger for each. */
export type WaitRefused = Refused & { readonly number: number; };

/** What the table's page shows of its chat: whether one is at the table, with which host, the hosts it can open one in, and one opening. */
export function tableShown(served: Served): { table?: TableShown; }
{
    const { table, attached } = served;

    if (table === undefined) {
        return {};
    }

    const host = hostAtTable(served);
    const held = heldChat(served);
    const now = opening(served);
    const ollama = table.chats?.ollama?.();
    const failed = table.chats?.failure?.();
    const driven = attached?.local !== undefined;
    const openingDriven = now !== undefined && table.chats?.held(served.context.folder)?.driven === true;
    return {
        table: {
            chat: attached !== undefined,
            ...(host === undefined ? {} : { host }),
            held: held !== undefined,
            ...(held === undefined ? {} : { started: { model: held.model, effort: held.effort } }),
            hosts: table.chats?.hosts() ?? [],
            ...(now === undefined ? {} : { opening: now }),
            ...(served.chatWait === undefined ? {} : { waiting: served.chatWait.for }),
            ...(served.waitRefused === undefined ? {} : { refused: served.waitRefused }),
            ...(ollama === undefined ? {} : { ollama }),
            ...(driven ? { driven: true as const } : {}),
            ...(failed === undefined ? {} : { failed }),
            ...(openingDriven ? { openingDriven: true as const } : {}),
            ...(driven && table.chats?.atWork?.() === true ? { atWork: true as const } : {}),
            ...(driven && served.stalled === "stopped" ? { stopped: true as const } : {}),
            ...(driven && served.stalled === "noMove" ? { noMove: true as const } : {}),
        },
    };
}

/** Answers the table's own routes, under /api/table/; false for any other, and for every request to a page a chat serves itself. */
export function answerTable(request: IncomingMessage, response: ServerResponse, url: URL, served: Served): boolean
{
    const path = url.pathname;

    if (served.table === undefined || request.method !== "POST" || !path.startsWith("/api/table/") || !isJson(request)) {
        return false;
    }

    if (path === "/api/table/quit") {
        // Another Chesspal version asks the table to quit, to start its own in its place.
        sendJson(response, 200, { quitting: true });
        served.table.quit();
    } else if (path === "/api/table/open") {
        runRoute(response, () => openWindow(request, response, served));
    } else if (path === "/api/table/chat") {
        runRoute(response, () => openChat(request, response, served));
    } else if (path === "/api/table/restart") {
        runRoute(response, () => restartChat(request, response, served));
    } else if (path === "/api/table/waiting") {
        runRoute(response, () => endWaiting(request, response, served));
    } else if (path === "/api/table/update") {
        runRoute(response, () => updateChesspal(request, response, served));
    } else if (path === "/api/table/stop") {
        runRoute(response, () => stopChat(request, response, served));
    } else {
        sendJson(response, 404, {
            error: `${path} is no route of the table's: it answers POST /api/table/open, /api/table/chat, /api/table/restart, /api/table/waiting, /api/table/stop, /api/table/update and /api/table/quit.`,
        });
    }

    return true;
}

/**
 * Whether a new game starts the chat at the table again, clean (D-57): `chesspal play` holds it, it waits for the bell, no analyst of it is at work, and it
 * has seen a game move since it was first shown one; one that only greeted the player stays, as one opened from the chat's window before a new game. One
 * `chesspal play` started for the analysis starts again all the same, at rest or still opening, or its first turn would analyse a game no longer there.
 */
export function chatToRelaunch(served: Served): boolean
{
    const { positionSeen, positionFirstSeen } = served.chat;
    const held = heldChat(served);
    const played = held?.played === true || (positionSeen?.started !== undefined && (positionFirstSeen === undefined || !samePosition(positionSeen, positionFirstSeen)));
    return chatForAnalysis(served) ? served.attached === undefined || chatAtRest(served) : played && held !== undefined && chatAtRest(served);
}

/**
 * Asks `chesspal play` to start the chat at the table again: once the new game has started, or with another model or host in its place (D-107). Whether
 * it was asked; the pages then show it opening.
 */
export function relaunchChat(served: Served, how: "again" | "restart" = "again", host?: string): boolean
{
    // One started for the analysis is asked again while it is still opening, in the table's folder.
    const opening = served.attached === undefined && how === "again" && chatForAnalysis(served);
    const folder = opening ? served.context.folder : served.attached?.chat.folder;

    // Another host may first ask whether it trusts the table's folder: the pages say so, as for a chat opened.
    const switching = how === "restart" && host !== undefined && host !== hostAtTable(served);

    if (folder === undefined || (!opening && heldChat(served) === undefined) || served.table?.chats?.relaunch(folder, host) !== true) {
        return false;
    }

    noteOpening(served, switching ? "chat" : how);
    return true;
}

/**
 * Whether a new game that wants a clean chat waits for the chat at the table to end its answer, then starts it again (D-57, D-107): `chesspal play` holds
 * it, it is at work, and no analyst of it is; with an analyst at work the player is asked for /clear, as with a chat opened by hand.
 */
export function chatToWaitFor(served: Served): boolean
{
    return heldChat(served) !== undefined && !chatAtRest(served) && !chatsAnalystAtWork(served);
}

/**
 * Whether the chat `chesspal play` holds was started for the analysis on the page: the one at the table, or, with none at it yet, the one still opening.
 * A chat opened by hand never is.
 */
export function chatForAnalysis(served: Served): boolean
{
    const { attached, context, table } = served;
    const held = table?.chats?.held(attached?.chat.folder ?? context.folder);
    return held?.analysis === true && (attached === undefined || held.seat === attached.chat.seat);
}

/**
 * Whether the chat at the table has played the game `current` at length (D-57), counted from the first position it was shown of it. A chat the table
 * started again for a game began after it, and new_game takes it for one cleared since: it holds the whole game all the same.
 */
export function chatPlayedAtLength(served: Served, current: { readonly started: string; } | undefined): boolean
{
    const { positionSeen: seen, positionFirstSeen: first } = served.chat;

    // A chat taken up again holds the game it played before, at whatever length.
    if (current !== undefined && heldChat(served)?.played === true) {
        return true;
    }

    if (current === undefined || seen?.started !== current.started) {
        return false;
    }

    return seen.plies - (first?.started === seen.started ? first.plies : 0) >= pliesBeforeClearing;
}

/**
 * Does what the page asked while the chat was at work, now that it has ended its answer. A chat gone meanwhile takes a start again with it; a new game
 * starts without it, and loses nothing: the next chat at the table is a clean one.
 */
export function startWhenAtRest(served: Served): void
{
    const wanted = served.chatWait;
    const gone = heldChat(served) === undefined;

    if (wanted === undefined || (!gone && !chatAtRest(served))) {
        return;
    }

    served.chatWait = undefined;

    if (!gone || wanted.for === "new-game") {
        startWaited(served, wanted);
    }
}

/** A new game that waited for the chat could not start (D-107): the pages say why, each once. */
export function refuseWaited(served: Served, refused: Refused): void
{
    served.waitRefused = { ...refused, number: (served.waitRefused?.number ?? 0) + 1 };
    tellWatchers(served.watchers);
}

/**
 * chesspal asks to open the table's window, the newest one staying and the others closing; or, with `release`, lets go of the opening it was given when no
 * window that reaches the table opened, so that the next chesspal opens its own.
 */
async function openWindow(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    const release = jsonOf(await bodyOf(request))?.release;
    sendJson(response, 200, release === undefined ? giveOpening(served) : releaseOpening(served, release));
}

// A terminal takes a few seconds to open and its chat to attach: a second click meanwhile would open a second chat, which serves a page of its own.
const openingFor = 30_000;

/**
 * Opens a chat in a terminal, asked by the table's own page alone, which a browser marks with its origin: never while a chat is at the table, or one is
 * opening. Whether it opened; else the page shows the command to type.
 */
async function openChat(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    const asked = jsonOf(await bodyOf(request));
    const offered = hostOffered(served, asked?.host);

    if (!fromTablePage(request, served)) {
        sendJson(response, 403, { error: "Only the table's own page opens a chat." });
    } else if (offered === undefined || served.table?.chats === undefined) {
        sendJson(response, 400, { error: hostsOffered(served) });
    } else if (served.attached !== undefined || opening(served) !== undefined) {
        sendJson(response, 409, { error: "A chat is at the table, or opening: play there." });
    } else {
        const opened = noteOpening(served, "chat");
        // A chat opened for a new game plays, though the page still shows the game in analysis; a request that does not say goes by what the page shows.
        const review = asked?.review;
        const started = await served.table.chats.open(offered.name, typeof review === "boolean" ? review : undefined);

        if (!started && served.chatOpened === opened) {
            served.chatOpened = undefined;
        }

        sendJson(response, 200, { opened: started });
        tellWatchers(served.watchers);
    }
}

/**
 * Starts the chat `chesspal play` holds again, clean, with the host the page names and the model and effort it keeps for it (D-107): at once when it is at
 * rest, else once it has ended its answer. Asked by the table's own page alone; a chat opened by hand changes its model with /model.
 */
async function restartChat(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    const offered = hostOffered(served, jsonOf(await bodyOf(request))?.host);

    if (!fromTablePage(request, served)) {
        sendJson(response, 403, { error: "Only the table's own page starts the chat again." });
    } else if (offered === undefined) {
        sendJson(response, 400, { error: hostsOffered(served) });
    } else if (heldChat(served) === undefined) {
        sendJson(response, 409, { error: "No chat the table opened is at it: open one from the page, or change the model with /model in a chat opened by hand." });
    } else if (chatAtRest(served)) {
        sendJson(response, 200, { restarting: relaunchChat(served, "restart", offered.name) });
    } else {
        served.chatWait = { for: "restart", host: offered.name };
        tellWatchers(served.watchers);
        sendJson(response, 200, { waiting: true });
    }
}

/**
 * Ends a start again or a new game the page asked while the chat was at work (D-107): `now` starts it at once, cutting the answer the chat gives, as after
 * an Esc, when it would never end; else the request is let go, and nothing changes. Asked by the table's own page alone.
 */
async function endWaiting(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    const now = jsonOf(await bodyOf(request))?.now;
    const wanted = served.chatWait;

    if (!fromTablePage(request, served)) {
        sendJson(response, 403, { error: "Only the table's own page ends what waits for the chat." });
    } else if (typeof now !== "boolean") {
        sendJson(response, 400, { error: "Say now: true to start the chat again or the new game at once, cutting its answer, or now: false to let the request go." });
    } else if (wanted === undefined) {
        sendJson(response, 409, { error: "Nothing waits for the chat: ask for a start again from the chat's window, or for a new game." });
    } else {
        served.chatWait = undefined;
        const restarting = now && startWaited(served, wanted);
        tellWatchers(served.watchers);
        sendJson(response, 200, now ? { restarting } : { waiting: false });
    }
}

/**
 * Stops the turn in course of the chat the table drives, asked by the table's own page alone: the chat then waits for the bell, and the player's next act
 * wakes it.
 */
async function stopChat(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    await bodyOf(request);

    if (!fromTablePage(request, served)) {
        sendJson(response, 403, { error: "Only the table's own page stops the chat." });
    } else if (served.table?.chats?.stop?.() === true) {
        sendJson(response, 200, { stopping: true });
    } else {
        sendJson(response, 409, { error: "No chat the table drives is at work: there is no answer to stop." });
    }
}

// What waited for the chat to end its answer, done now: the chat starts again with the host asked, or the new game starts with it starting again clean.
function startWaited(served: Served, wanted: ChatWait): boolean
{
    return wanted.for === "new-game" ? wanted.start() : relaunchChat(served, "restart", wanted.host);
}

/**
 * Once npm has installed the newer Chesspal (D-108), and no game goes on and the chat is at rest, as a game or a chat may have started while npm worked:
 * the chat `chesspal play` holds starts again from it, clean, and once it has left the table, the table closes to start again from it too.
 */
export function updateWhenAtRest(served: Served): void
{
    if (served.updating !== "installed" || gameGoingOn(served) || !tableAtRest(served)) {
        return;
    }

    served.updating = "restarting";
    tellWatchers(served.watchers);
    const relaunched = served.table?.chats?.relaunch(served.folder, undefined, true) === true;
    void restartOnceLeft(served, relaunched);
}

/**
 * Installs the newer Chesspal npm has (D-108), asked by the table's own page alone, never while a game goes on, the chat is at work or one is opening;
 * the table then starts again from it as soon as it is at rest. Whether npm installed it; when it did not, the page gives the command to type.
 */
async function updateChesspal(request: IncomingMessage, response: ServerResponse, served: Served): Promise<void>
{
    await bodyOf(request);
    const { newer, table } = served;

    if (!fromTablePage(request, served)) {
        sendJson(response, 403, { error: "Only the table's own page updates Chesspal." });
    } else if (newer === undefined || table?.update === undefined) {
        sendJson(response, 409, { error: "No newer Chesspal to install: this one is the latest npm has." });
    } else if (served.updating !== undefined) {
        sendJson(response, 409, { error: "Chesspal is being updated already: wait for the table to start again." });
    } else if (gameGoingOn(served)) {
        sendJson(response, 409, { error: "A game is going on: finish it, then update Chesspal.", refusal: "update-game" } satisfies Refused);
    } else if (!tableAtRest(served)) {
        sendJson(response, 409, { error: "The chat is at work, or opening: update Chesspal once it is at rest.", refusal: "update-chat" } satisfies Refused);
    } else {
        served.updating = "installing";
        tellWatchers(served.watchers);
        let installed = false;

        try {
            installed = await table.update.install(newer);
        } finally {
            served.updating = installed ? "installed" : undefined;
        }

        // Starting again ends every connection: once this answer has gone, or the page that asked has.
        response.once("close", () => updateWhenAtRest(served));
        tellWatchers(served.watchers);
        sendJson(response, 200, { installed });
    }
}

// The chat started again leaves the table as `chesspal play` ends its host: a table closed before would leave its server to serve its own page on the
// table's ports, where the new table would then find them taken (Priya). One that does not leave in time is left to it.
async function restartOnceLeft(served: Served, relaunched: boolean): Promise<void>
{
    for (let tries = 0; relaunched && served.attached !== undefined && tries < leaveTries; tries++) {
        await delay(100);
    }

    served.table?.update?.restart();
}

// `chesspal play` sees the request within half a second and ends its host in a few more.
const leaveTries = 100;

// A game with moves still to come, a new one too: never an update meanwhile (D-108).
function gameGoingOn(served: Served): boolean
{
    const current = gameAt(gameFolder(served.context.home()), served.context.now());
    return current !== undefined && endOf(current.game) === undefined;
}

// No chat is at work at the table, and none is opening.
function tableAtRest(served: Served): boolean
{
    return (served.attached === undefined || chatAtRest(served)) && opening(served) === undefined;
}

// The browser marks a request of the table's own page with its origin.
function fromTablePage(request: IncomingMessage, served: Served): boolean
{
    return request.headers.origin === `http://127.0.0.1:${served.port}` || request.headers.origin === `http://localhost:${served.port}`;
}

function hostOffered(served: Served, host: unknown): ChatHost | undefined
{
    return served.table?.chats?.hosts().find((one) => one.name === host && one.installed);
}

function hostsOffered(served: Served): string
{
    return `Name a host the table offers and this computer has: ${served.table?.chats?.hosts().filter((one) => one.installed).map((one) => one.name).join(", ") || "none"}.`;
}

// The host of the chat at the table, among those offered: it says its name as its MCP client does, «claude-code», «codex-mcp-client» or «antigravity-client».
function hostAtTable(served: Served): string | undefined
{
    const said = served.chat.host()?.toLowerCase() ?? "";
    return served.attached === undefined ? undefined : served.table?.chats?.hosts().find((one) => said.includes(one.name))?.name;
}

// The chat at the table when `chesspal play` holds it, which the table can start again: the model and effort it started with.
// The chat at the table when it is the one `chesspal play` holds: in its folder and started by it, not another opened there by hand.
function heldChat(served: Served): HeldChat | undefined
{
    const { attached } = served;
    const held = attached === undefined ? undefined : served.table?.chats?.held(attached.chat.folder);
    return held === undefined || held.seat !== attached?.chat.seat ? undefined : { model: held.model, effort: held.effort, ...(held.played === true ? { played: true as const } : {}) };
}

// The chat is out of a turn, waiting for the doorbell or deaf to it, and no analyst of it is at work: starting it again loses nothing.
function chatAtRest(served: Served): boolean
{
    const { bell } = served;
    return (bell.listening || bell.deaf) && !bell.inTurn && !chatsAnalystAtWork(served);
}

/**
 * Whether the chat's analyst is at work, on `game` when named: one whose chat started again since it took its game, or that has written nothing for half an
 * hour, is gone (D-109), and one that has written the game's review has done, though a host that lists no agents keeps it holding the game. The chat's
 * starts are in its own folder: on the table, the attached chat's.
 */
export function analystAtWork(served: Served, game?: string): boolean
{
    const helpers = served.table?.chats?.helpers?.();

    // The table's own analyst, where it runs one: at work on the game it goes over, until that game has its review.
    if (helpers !== undefined) {
        const at = helpers.analysing;
        return at !== undefined && (game === undefined || game === at) && !reviewedGame(served, at);
    }

    const held = game ?? gameInAnalysis(gameFolder(served.context.home()))?.analyst?.game;
    const chat = { ...served.context, folder: served.attached?.chat.folder ?? served.folder };
    return held !== undefined && analystOf(chat, held) !== undefined && !reviewedGame(served, held);
}

/** Whether the chat at the table has its own analyst at work, which keeps it busy: the table's own never does. */
function chatsAnalystAtWork(served: Served): boolean
{
    return served.table?.chats?.helpers?.() === undefined && analystAtWork(served);
}

// Whether the game has the analyst's review; one gone from the games has none.
function reviewedGame(served: Served, game: string): boolean
{
    try {
        return isReviewed(namedGame(served.context, game).record);
    } catch {
        return false;
    }
}

// The pages show a chat opening from now until it attaches; one that has not by then lets them open another. The opening noted.
function noteOpening(served: Served, how: Opening): { at: number; how: Opening; }
{
    const opened = { at: served.context.now().getTime(), how };
    served.chatOpened = opened;
    tellWatchers(served.watchers);
    setTimeout(() => {
        if (served.chatOpened === opened) {
            tellWatchers(served.watchers);
        }
    }, openingFor).unref();
    return opened;
}

// A chat opening, with none at the table: one noted lately, or one chesspal play holds the seat for, as at a trust prompt longer than the wait.
function opening(served: Served): Opening | undefined
{
    const { attached, chatOpened, context } = served;

    if (attached !== undefined) {
        return undefined;
    }

    if (chatOpened !== undefined && context.now().getTime() - chatOpened.at < openingFor) {
        return chatOpened.how;
    }

    return served.table?.chats?.held(context.folder) === undefined ? undefined : "chat";
}
