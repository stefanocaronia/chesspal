import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { type AnyCommand, commands, version } from "chesspal";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../src/commands/registry/context.ts";
import { aiHostIn, aiModelIn, aiNameOf, readPgn } from "../src/core/index.ts";
import { aiModelOf, saveChatStart } from "../src/games/index.ts";
import { analystAgent, hasAgent } from "../src/host-files/index.ts";
import { gameFolder, profileFolder } from "../src/profiles/index.ts";
import { createMcpServer, lazyPage, opponentOf, serverInstructions } from "../src/server/mcp/mcp.ts";
import { play, testContext } from "./commands.ts";

let client: Client | undefined;

async function connect(list: AnyCommand[] = commands, context = testContext()): Promise<Client>
{
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createMcpServer(context, list).connect(serverTransport);
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    return client;
}

async function call(name: string, args: Record<string, unknown>, list?: AnyCommand[], context?: Context): Promise<{ text: string; isError: boolean; }>
{
    const result = await (await connect(list, context)).callTool({ name, arguments: args });
    return { text: (result.content as { text: string; }[])[0]?.text ?? "", isError: result.isError === true };
}

describe("the MCP server", () => {
    afterEach(async () => {
        await client?.close();
    });

    it("offers every command as a tool, with its description, but those of the command line alone", async () => {
        const { tools } = await (await connect()).listTools();
        const offered = commands.filter((command) => command.cliOnly !== true && command.hosts === undefined);

        expect(tools.map((tool) => tool.name)).toEqual(offered.map((command) => command.name));
        expect(tools[0]?.description).toBe(offered[0]?.description);
        expect(tools.map((tool) => tool.name)).not.toContain("init");
        // Only the command line and the page ask the sites for the player's ratings, never a tool of the AI's.
        expect(tools.map((tool) => tool.name)).not.toContain("new_profile");
        expect(tools.map((tool) => tool.name)).not.toContain("edit_profile");
    });

    it("offers a host's own tool to that host alone: ponder to Claude Code (D-72)", async () => {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(testContext()).connect(serverTransport);
        client = new Client({ name: "claude-code", version: "2.1.316" });
        await client.connect(clientTransport);
        const { tools } = await client.listTools();

        expect(tools.map((tool) => tool.name)).toContain("ponder");
        expect((await (await connect()).listTools()).tools.map((tool) => tool.name)).not.toContain("ponder");
    });

    it("sends the host to the opponent's instructions and to status, keeps the board out of the AI's head, and loads both tools at once (D-102)", async () => {
        const { tools } = await (await connect()).listTools();
        const loaded = tools.filter((tool) => tool.name === "instructions" || tool.name === "status");

        expect(client?.getInstructions()).toBe(serverInstructions);
        expect(serverInstructions.length).toBeLessThan(512);
        expect(serverInstructions).toContain("even to a greeting, call `instructions` and `status`");
        expect(serverInstructions).toContain("Every move goes through Chesspal's tools");
        expect(loaded.map((tool) => [tool.name, tool._meta?.["anthropic/alwaysLoad"], tool.annotations?.readOnlyHint])).toEqual([["instructions", true, true], ["status", true, true]]);
    });

    it("records what the chat has read after its own calls, not after an agent's, so that the doorbell still rings the player's move (D-72)", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const agent = { ...play, name: "agent_play", byAgents: ["chesspal-ponder"] };
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(context, [play, agent]).connect(serverTransport);
        client = new Client({ name: "test", version: "1.0.0" });
        await client.connect(clientTransport);

        await client.callTool({ name: "agent_play", arguments: { san: "e4" } });

        expect(context.seen).toBeUndefined();

        await client.callTool({ name: "try_move", arguments: { san: "e4" } });

        expect(context.seen).toBeDefined();
        rmSync(context.folder, { recursive: true, force: true });
    });

    it("refuses the AI's move on a position it had not seen with the game as status shows it, which it has seen then: its next move needs no status (D-71)", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(context).connect(serverTransport);
        client = new Client({ name: "test", version: "1.0.0" });
        await client.connect(clientTransport);
        const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as { text: string; }[])[0]?.text ?? "";

        await client.callTool({ name: "status", arguments: {} });
        await client.callTool({ name: "new_game", arguments: { ai_colour: "black" } });
        // The player moves on the page, which the chat has not seen.
        commands.find((command) => command.name === "player_move")!.run({ move: "e4" }, testContext(context.folder));
        const refused = await client.callTool({ name: "ai_move", arguments: { move: "e5", plan: "Meet the centre." } });

        expect(refused.isError).toBe(true);
        expect(text(refused)).toMatch(/^The game changed since you last saw it, in another chat or on the board page: here it is now\. Decide on it, then call ai_move again\. Nothing changed\.\n/);
        expect(text(refused)).toContain("1.e4");
        expect(text(refused)).not.toContain("from before this chat");

        const played = await client.callTool({ name: "ai_move", arguments: { move: "e5", plan: "Meet the centre." } });

        expect(played.isError).not.toBe(true);
        expect(text(played)).toContain("Played 1...e5.");
        rmSync(context.folder, { recursive: true, force: true });
    });

    it("notes the AI's model and host after its move has gone back, keeps the last one known, and writes them into the game's PGN at the end (D-82, D-97)", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const heard = vi.fn();
        context.heard = heard;
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(context).connect(serverTransport);
        client = new Client({ name: "test", version: "1.0.0" });
        await client.connect(clientTransport);
        const codex = (model: string, effort: string) => ({ "x-codex-turn-metadata": { model, reasoning_effort: effort } });
        const folder = gameFolder(context.home());

        await client.callTool({ name: "new_game", arguments: { ai_colour: "white" } });
        await client.callTool({ name: "ai_move", arguments: { move: "e4", plan: "Take the centre." }, _meta: codex("gpt-6-luna", "low") });
        await vi.waitFor(() => expect(aiModelOf(folder)).toEqual({ model: "gpt-6-luna", effort: "low" }));

        // Once for each position the chat saw, new and after its move, and once for the model.
        expect(heard).toHaveBeenCalledTimes(3);

        await client.callTool({ name: "player_move", arguments: { move: "e5" } });
        // A move refused, and a host that ties no model to the call, leave the model known.
        await client.callTool({ name: "ai_move", arguments: { move: "Ke3", plan: "None." }, _meta: codex("gpt-6-sol", "high") });
        await client.callTool({ name: "ai_move", arguments: { move: "Nf3", plan: "Develop." } });
        await new Promise((done) => setTimeout(done, 20));

        expect(aiModelOf(folder)).toEqual({ model: "gpt-6-luna", effort: "low" });

        await client.callTool({ name: "end_game", arguments: { result: "player_resigns" } });
        const [archived] = readdirSync(join(folder, "games"));

        const pgn = readFileSync(join(folder, "games", archived!), "utf8");

        expect(pgn).toContain('[AIModel "gpt-6-luna"]\n[AIEffort "low"]');
        // The page's analysis reads it back, for the AI's card.
        expect(aiModelIn(readPgn(pgn)[0]!)).toEqual({ model: "gpt-6-luna", effort: "low" });
        // The host it played in, which names the AI in analysis whatever chat opens it later.
        expect(aiHostIn(readPgn(pgn)[0]!)).toBe("test");
        rmSync(context.folder, { recursive: true, force: true });
    });

    it("answers the AI's move before Claude Code writes its line, and notes the model once it is there (D-82)", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const transcript = join(context.folder, "session.jsonl");
        writeFileSync(transcript, "");
        saveChatStart(context.folder, { source: "startup", at: "2026-11-06T10:00:00.000Z", transcript });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(context).connect(serverTransport);
        client = new Client({ name: "test", version: "1.0.0" });
        await client.connect(clientTransport);
        const folder = gameFolder(context.home());

        await client.callTool({ name: "new_game", arguments: { ai_colour: "white" } });
        const played = await client.callTool({ name: "ai_move", arguments: { move: "e4", plan: "Take the centre." }, _meta: { "claudecode/toolUseId": "toolu_1" } });

        expect(played.isError).not.toBe(true);
        expect(aiModelOf(folder)).toBeUndefined();

        const call = { type: "tool_use", id: "toolu_1", name: "mcp__chesspal__ai_move" };
        appendFileSync(transcript, `${JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", content: [call] }, effort: "xhigh" })}\n`);
        await vi.waitFor(() => expect(aiModelOf(folder)).toEqual({ model: "claude-opus-5-5", effort: "xhigh" }));
        rmSync(context.folder, { recursive: true, force: true });
    });

    it("names the opponent on the page after the host: Claude, Codex, or no name", () => {
        expect(opponentOf("claude-code")).toBe("Claude");
        expect(opponentOf("codex-mcp-client")).toBe("Codex");
        expect(opponentOf("gemini-cli-mcp-client")).toBeUndefined();
        expect(opponentOf(undefined)).toBeUndefined();
    });

    it("names the AI of a game by its host, and of an older game without one by a Claude model (D-97)", () => {
        expect(aiNameOf("Claude Code", "gpt-6-luna")).toBe("Claude");
        expect(aiNameOf("codex-mcp-client")).toBe("Codex");
        expect(aiNameOf(undefined, "claude-opus-5-5")).toBe("Claude");
        expect(aiNameOf(undefined, "gpt-6-luna")).toBeUndefined();
        expect(aiNameOf("gemini-cli-mcp-client", "gemini-3-pro")).toBeUndefined();
    });

    it("states every hint, since a missing one reads as the worst case", async () => {
        const { tools } = await (await connect([...commands, play])).listTools();

        expect(tools.find((tool) => tool.name === "status")?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
        expect(tools.find((tool) => tool.name === "try_move")?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
        // Only the tools that ask Lichess and Chess.com reach outside this computer (D-110).
        expect(tools.filter((tool) => tool.annotations?.openWorldHint).map((tool) => tool.name)).toEqual(["analyse_game", "site_games"]);
    });

    it("runs a tool and answers with its text: status asks first for the instructions a new server has not given (D-102)", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const answer = await call("status", {}, undefined, context);
        rmSync(context.folder, { recursive: true, force: true });

        expect(answer).toEqual({
            text: `Chesspal ${version}. Folder: ${
                profileFolder(context.folder, "player")
            }\nCall \`instructions\` before you answer the player, if you have not called it since this chat started or was summarized.\nNo game.\nNext: when the player wants a game, call new_game without choices: it opens the board page's New game window, where the player chooses the colour, the clock and the level.`,
            isError: false,
        });
    });

    it("looks for the data folder once a call, and again at the next: a profile folder deleted between two calls is made again", async () => {
        const context = testContext(mkdtempSync(join(tmpdir(), "chesspal-")));
        const home = context.home;
        let asked = 0;

        context.home = () => {
            asked += 1;
            return home();
        };

        const server = await connect(undefined, context);

        await server.callTool({ name: "status", arguments: {} });
        rmSync(join(context.folder, "profiles"), { recursive: true });
        const answer = await server.callTool({ name: "status", arguments: {} });
        rmSync(context.folder, { recursive: true, force: true });

        expect(asked).toBe(2);
        expect(answer.isError).not.toBe(true);
        expect((answer.content as { text: string; }[])[0]?.text).toContain(profileFolder(context.folder, "player"));
    });

    it("refuses a wrong input in words an AI can act on, with the parameters the tool takes", async () => {
        expect(await call("status", { colour: "white" })).toEqual({
            text: "status has no parameter colour. Nothing changed: call it again with no parameters.",
            isError: true,
        });
        expect((await call("try_move", {}, [play])).text).toMatch(/^try_move needs san\. Nothing changed: call it again with its parameters\.\ntry_move takes:\n- san: the move, in SAN\n/);
        expect((await call("try_move", { san: "e4", minutes: "5" }, [play])).text).toMatch(/^minutes: .*expected number, received string\. Nothing changed/);
    });

    it("reads a flag sent as text, as some hosts send it, and shows each input without the draft's address", async () => {
        expect(JSON.parse((await call("try_move", { san: "e4", flip: "false" }, [play])).text)).toEqual({ san: "e4", flip: false });

        const { tools } = await (await connect()).listTools();

        expect(tools.every((tool) => !("$schema" in tool.inputSchema))).toBe(true);
    });

    it("keeps one of Chesspal's agents in Codex to its own tools, which Codex gives every tool (D-98)", async () => {
        const home = mkdtempSync(join(tmpdir(), "chesspal-codex-"));
        const before = process.env.CODEX_HOME;
        process.env.CODEX_HOME = home;
        const thread = "019a6b2e-1c40-7a3b-9e1f-2d4c5b6a7e90";
        const started = new Date(Number.parseInt(thread.replaceAll("-", "").slice(0, 12), 16));
        const day = join(home, "sessions", String(started.getFullYear()), String(started.getMonth() + 1).padStart(2, "0"), String(started.getDate()).padStart(2, "0"));
        mkdirSync(day, { recursive: true });
        writeFileSync(join(day, `rollout-2026-11-09T10-00-00-${thread}.jsonl`), JSON.stringify({ type: "session_meta", payload: { agent_role: "chesspal-coach" } }) + "\n");
        const coach = { "x-codex-turn-metadata": { thread_source: "subagent", thread_id: thread } };

        try {
            const status = await (await connect(commands, testContext(home))).callTool({ name: "status", arguments: {}, _meta: coach });
            expect(status.isError).toBe(true);
            expect((status.content as { text: string; }[])[0]?.text).toBe("status is not yours to call: you work only with coach. Nothing changed.");
            expect((await client?.callTool({ name: "status", arguments: {}, _meta: { "x-codex-turn-metadata": { thread_source: "user" } } }))?.isError).toBeUndefined();
        } finally {
            if (before === undefined) {
                delete process.env.CODEX_HOME;
            } else {
                process.env.CODEX_HOME = before;
            }

            rmSync(home, { recursive: true, force: true });
        }
    });

    it("offers ponder in OpenCode to the thinker its plugin notes alone, which keeps to it: never to the chat", async () => {
        const folder = mkdtempSync(join(tmpdir(), "chesspal-opencode-"));
        writeFileSync(join(folder, "opencode-agents.json"), `${JSON.stringify({ ses_think: "chesspal-ponder" })}\n`);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await createMcpServer(testContext(folder)).connect(serverTransport);
        client = new Client({ name: "opencode", version: "2.3.0" });
        await client.connect(clientTransport);
        const thinker = { "ai.opencode/sessionID": "ses_think" };
        const chat = { "ai.opencode/sessionID": "ses_chat" };
        const text = async (name: string, meta: Record<string, unknown>, args: Record<string, unknown> = {}): Promise<string> =>
            ((await client!.callTool({ name, arguments: args, _meta: meta })).content as { text: string; }[])[0]?.text ?? "";

        try {
            expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("ponder");
            await text("new_game", chat, { ai_colour: "black" });

            expect(await text("ponder", thinker)).toMatch(/^Position 0: the player \(White\) to move/);
            expect(await text("ai_move", thinker, { move: "e5" })).toBe("ai_move is not yours to call: you work only with ponder. Nothing changed.");
            expect(await text("ponder", chat)).toBe("ponder is not yours to call: the player reads what it gives on the board page. Nothing changed.");
            // A session the plugin never noted is the chat's, and so is every call before the note exists.
            expect(await text("status", chat)).toContain("Player (White) to move, move 1.");
            rmSync(join(folder, "opencode-agents.json"));
            expect(await text("ponder", thinker)).toBe("ponder is not yours to call: the player reads what it gives on the board page. Nothing changed.");
        } finally {
            await client.close();
            rmSync(folder, { recursive: true, force: true });
        }
    });

    it("looks for an agent in OpenCode in its own folder of agents, where init writes only the one that thinks, never in Claude Code's", () => {
        const folder = mkdtempSync(join(tmpdir(), "chesspal-opencode-"));

        try {
            for (const file of [".claude/agents/chesspal-analyst.md", ".claude/agents/chesspal-ponder.md", ".opencode/agents/chesspal-ponder.md"]) {
                mkdirSync(dirname(join(folder, file)), { recursive: true });
                writeFileSync(join(folder, file), "---\n---\n");
            }

            expect(hasAgent(folder, "chesspal-ponder", "opencode")).toBe(true);
            expect(hasAgent(folder, analystAgent, "opencode")).toBe(false);
            expect(hasAgent(folder, analystAgent, "claude-code")).toBe(true);
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    });

    it("starts the page once, before the chat's first call, and never for a Codex agent's (D-98)", async () => {
        let started = 0;
        const pageFirst = lazyPage(async () => {
            started++;
        });
        const agent = { "x-codex-turn-metadata": { thread_source: "subagent" } };

        await pageFirst(agent);
        expect(started).toBe(0);
        await Promise.all([pageFirst(undefined), pageFirst({ "x-codex-turn-metadata": { thread_source: "user" } })]);
        expect(started).toBe(1);
        await pageFirst(undefined);
        expect(started).toBe(1);
    });

    it("starts the page again at the next call when asked, and at once when the table is lost; never for what an earlier start asks", async () => {
        const agains: ((now?: boolean) => void)[] = [];
        const pageFirst = lazyPage(async (again) => {
            agains.push(again);
        });

        await pageFirst(undefined);
        agains[0]!();
        expect(agains).toHaveLength(1);
        await pageFirst(undefined);
        expect(agains).toHaveLength(2);

        agains[1]!(true);
        expect(agains).toHaveLength(3);
        await pageFirst(undefined);
        expect(agains).toHaveLength(3);

        // The pages started before are no longer the one served.
        agains[0]!(true);
        agains[1]!();
        await pageFirst(undefined);
        expect(agains).toHaveLength(3);
    });
});

/** A server started as a host starts it, in the player's folder, speaking on its standard input and output. */
function serve(script: string, args: string[] = [], folder?: string)
{
    const file = fileURLToPath(new URL(script, import.meta.url));
    // Its data folder is its own folder, as for a playtest (D-71).
    const env = folder === undefined ? process.env : { ...process.env, CHESSPAL_HOME: folder };
    const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", file, ...args], { stdio: ["pipe", "pipe", "pipe"], cwd: folder, env });
    const output = { stdout: "", stderr: "" };
    let exitCode: number | null | undefined;
    const exited = new Promise<number | null>((done) => server.on("exit", (code) => done(exitCode = code)));
    server.stdout.on("data", (chunk: Buffer) => (output.stdout += String(chunk)));
    server.stderr.on("data", (chunk: Buffer) => (output.stderr += String(chunk)));

    return {
        output,
        exited,
        send: (...messages: object[]): void => void server.stdin.write(messages.map((message) => `${JSON.stringify(message)}\n`).join("")),
        close: (): void => void server.stdin.end(),
        /** Waits for the first answer, or for the server to die: what it wrote on stderr then says why. */
        answered: async (): Promise<void> => {
            const end = Date.now() + 15_000;

            while (!output.stdout.includes("\n") && exitCode === undefined && Date.now() < end) {
                await new Promise((done) => setTimeout(done, 20));
            }

            expect(output.stdout, `stderr: ${output.stderr}`).toContain("\n");
        },
        lines: (): { jsonrpc: string; id?: number; result?: Record<string, unknown>; }[] => output.stdout.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as never),
    };
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } };

describe("chesspal mcp", () => {
    it("speaks the protocol alone on stdout, and ends when the host goes", async () => {
        const server = serve("../src/cli/cli.ts", ["mcp"]);
        server.send(initialize);
        await server.answered();
        server.close();

        expect(await server.exited, `stderr: ${server.output.stderr}`).toBe(0);
        expect(server.lines().map((line) => line.jsonrpc)).toEqual(server.lines().map(() => "2.0"));
        expect((server.lines()[0]?.result?.serverInfo as { name: string; }).name).toBe("chesspal");
    }, 20_000);

    it("answers the calls still running before it ends", async () => {
        const server = serve("./slow-server.ts");
        server.send(initialize, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slow", arguments: {} } });
        await server.answered();
        server.close();

        expect(await server.exited, `stderr: ${server.output.stderr}`).toBe(0);
        expect(server.lines().find((line) => line.id === 2)?.result).toEqual({ content: [{ type: "text", text: "done" }] });
    }, 20_000);

    it("answers and saves the moves the host sent before it went", async () => {
        const folder = mkdtempSync(join(tmpdir(), "chesspal-mcp-"));
        const server = serve("../src/cli/cli.ts", ["mcp"], folder);
        const tool = (id: number, name: string, args: object): object => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
        server.send(initialize);
        await server.answered();
        // The server serves the page, whose window chooses a new game: the chat starts one only from a position (D-85).
        server.send(tool(2, "new_game", { ai_colour: "black", from: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" }));
        // A chat moves on a game a tool has shown it (D-71): the move comes once the new game has answered.
        await vi.waitFor(() => expect(server.lines().some((line) => line.id === 2)).toBe(true), { timeout: 15_000 });
        server.send(tool(3, "player_move", { move: "e4" }));
        server.close();

        try {
            expect(await server.exited, `stderr: ${server.output.stderr}`).toBe(0);
            expect(server.lines().find((line) => line.id === 3)?.result).toMatchObject({ content: [{ type: "text", text: expect.stringMatching(/^Player: 1\.e4 \(e2-e4\)\./) }] });
            expect(server.lines().find((line) => line.id === 3)?.result?.isError).toBeUndefined();
            expect((JSON.parse(readFileSync(join(gameFolder(folder), "game.json"), "utf8")) as { pgn: string; }).pgn).toMatch(/1\. e4 \{\[%emt \d+:\d\d:\d\d\]\} \*/);
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    }, 20_000);
});
