// A move of the AI or of the player on the current game: played, timed by the clock, saved, and archived when it ends the game.
import { type Clock, clockAfterMove, clockTag, elapsedTag } from "../../core/index.ts";
import { archiveEnded, type CurrentGame, endOf, loadGame, saveGame, talkLine } from "../../games/index.ts";
import type { Context, SeenPosition } from "../registry/index.ts";
import { type Doorbell, toldMove } from "./lines.ts";
import { openingTags } from "./opening-tags.ts";
import { gameGoingOn, type MovePlayed, summaryOf, withThought } from "./summary.ts";
import { colourName } from "./view.ts";

/** Who plays a move: the AI, or the player through the AI. */
export type Mover = "ai" | "player";

/** What comes with a move: the AI's comment, or the player's words from the board page, saved with it, and a draw offer (D-65). */
export interface WithMove
{
    comment?: string;
    offerDraw?: boolean;
    said?: { text: string; at: Date; };
    /** Milliseconds of the mover's turn that were not theirs, not taken off their clock (D-36). */
    allowance?: number;
    /** A coach judges the player's moves with the helps on (D-88): the AI reads it after the player's move. */
    coached?: boolean;
    /** The chat's host, which says on which model the AI thought on the player's time. */
    host?: string;
    /** The chat's host runs the doorbell: the AI refused a move hears the page will wake it, else that the player tells it. */
    doorbell?: Doorbell;
}

/**
 * Plays a move for one side `now` and saves the game, with the time it took ([%emt]) and the clock after it ([%clk]) in its comment. A refused move, or words refused
 * with it, change nothing: it throws the message `refused` writes from the core's.
 */
export function playMove(
    folder: string,
    now: Date,
    mover: Mover,
    text: string,
    refused: (message: string, legal: readonly string[]) => string,
    { comment, said, offerDraw = false, allowance = 0, coached = false, host, doorbell = true }: WithMove = {},
): MovePlayed
{
    // A flag falls only past the allowance.
    const before = gameToMove(folder, mover, new Date(now.getTime() - allowance), doorbell);
    const { game } = before;
    const position = game.position;
    // The words are checked before the move, which changes the live game; they count as said after it.
    const line = said === undefined ? undefined : talkLine(before, mover, said.text, said.at, game.record.moves.length + 1);

    if (mover === "ai" && before.clock?.waiting === true) {
        const then = doorbell ? "the doorbell wakes you then" : "call status when they tell you they did";
        throw new Error(`The clocks wait for the player to start the game with Start on the board page: don't move yet, ${then}. Nothing changed.`);
    }

    if (offerDraw && game.record.moves.length === 0) {
        throw new Error("A draw can be offered once each side has made a move: play the move without offer_draw. Nothing changed.");
    }

    const played = game.play(text);

    if (!played.played) {
        throw new Error(refused(played.message, played.legal));
    }

    const clock = before.clock === undefined ? undefined : clockAfterMove(before.clock, position.turn, now, allowance, mover === "player");
    // A move declines the other side's draw offer; the mover's own stands, and the move carries it in the record as FIDE writes it, (=) (D-65). A move that
    // ends the game leaves no offer.
    const offers = (offerDraw || before.drawOffer === mover) && endOf(game) === undefined;
    const current = { ...before, drawOffer: offers ? mover : undefined, moved: now.toISOString(), ...(clock === undefined ? {} : { clock }) };
    const took = elapsedTag(now.getTime() - turnBegan(before, now) - allowance);
    const words = [offers ? "(=)" : undefined, comment, clock === undefined ? undefined : clockTag(clock.left[position.turn]), took].filter((part) => part !== undefined);

    if (words.length > 0) {
        game.annotate(game.record.moves.length, { comment: words.join(" ") });
    }

    if (line !== undefined) {
        current.talk.push(line);
    }

    saveGame(folder, current);

    const { archive, warning } = endOf(game) === undefined ? {} : archiveEnded(folder, current, openingTags(game.record));
    const result: MovePlayed = { move: `${position.moveNumber}${position.turn === "white" ? "." : "..."}${played.move.san}`, game: withThought(summaryOf(current, now, archive), folder, current, coached, host) };

    if (played.note !== undefined) {
        result.note = played.note;
    }

    if (warning !== undefined) {
        result.warning = warning;
    }

    return result;
}

/**
 * A chat's move, resignation or game replaced on a position it has not seen (D-71): it was decided on another. The MCP server gives the chat the game
 * with it, after `shown` when the refusal says it in words of its own; the message alone when it cannot.
 */
export class PositionChanged extends Error
{
    readonly shown?: string;

    constructor(
        message = "The game may have changed since you last saw it, in another chat or on the board page: call status to see it, then decide. Nothing changed.",
        shown?: string,
    )
    {
        super(message);

        if (shown !== undefined) {
            this.shown = shown;
        }
    }
}

/** The refusal of a chat's call on a position it had not seen, given with the game as status shows it now: the chat has seen it, and may call again on it. */
export function positionChangedShown(tool: string): string
{
    return `The game changed since you last saw it, in another chat or on the board page: here it is now. Decide on it, then call ${tool} again. Nothing changed.`;
}

/** The position of the profile's game now. */
export function positionIn(folder: string): SeenPosition
{
    const current = loadGame(folder);
    return current === undefined ? { plies: 0 } : { started: current.started, plies: current.game.record.moves.length };
}

/**
 * Refuses a chat's move or ending on a position it has not seen, changed by another chat or on the board page, or before any tool showed it the game
 * (D-71). Words and the clock change no position; the command line and the page, which have no chat, are never refused.
 */
export function refuseUnseenPosition(context: Context, folder: string): void
{
    const seen = context.positionSeen;

    if (seen === null || (seen !== undefined && !samePosition(seen, positionIn(folder)))) {
        throw new PositionChanged();
    }
}

/** Refuses a chat's words on a game it has not seen, which another chat or the page started: words on a later move of the same game do no harm. */
export function refuseOtherGame(context: Context, folder: string): void
{
    const seen = context.positionSeen;
    const now = positionIn(folder);

    if (now.started !== undefined && (seen === null || (seen !== undefined && seen.started !== now.started))) {
        throw new PositionChanged();
    }
}

/** Whether two positions a chat may see are the same: the same game, as many plies. */
export function samePosition(one: SeenPosition, other: SeenPosition): boolean
{
    return one.started === other.started && one.plies === other.plies;
}

function gameToMove(folder: string, mover: Mover, now: Date, doorbell: Doorbell): CurrentGame
{
    const current = gameGoingOn(folder, now);
    const { turn } = current.game.position;
    const aiToMove = turn === current.ai;

    if (mover === "player" && aiToMove) {
        throw new Error(`It is your move (${colourName(turn)}): call ai_move. Nothing changed.`);
    }

    if (mover === "ai" && !aiToMove) {
        const wait = doorbell === "table" ? "end your turn: the table wakes you with it." : doorbell ? "wait for it, then call player_move." : toldMove;
        throw new Error(`It is the player's move (${colourName(turn)}): ${wait} Nothing changed.`);
    }

    return current;
}

// When the mover's turn began: as its clock counts it, from nothing while the clock waits; without a clock, at the last move or the game's start.
function turnBegan({ clock, moved, started }: { clock?: Clock; moved?: string; started: string; }, now: Date): number
{
    if (clock !== undefined) {
        return clock.waiting === true ? now.getTime() : Date.parse(clock.since);
    }

    return Date.parse(moved ?? started);
}
