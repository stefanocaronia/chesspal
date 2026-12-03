import { describe, expect, it } from "vitest";
import { elapsedOfComment, elapsedTag, readPgn } from "../src/core/index.ts";
import { moveTime, pliesOf } from "../src/page/game/plies.ts";

describe("the time each move took", () => {
    it("is written and read as PGN's [%emt], cut to the second", () => {
        expect(elapsedTag(32_900)).toBe("[%emt 0:00:32]");
        expect(elapsedTag(3_725_000)).toBe("[%emt 1:02:05]");
        expect(elapsedTag(-5)).toBe("[%emt 0:00:00]");
        expect(elapsedOfComment("[%plan Centre.] [%emt 0:01:05]")).toBe(65_000);
        expect(elapsedOfComment("[%clk 0:01:05]")).toBeUndefined();
    });

    it("comes to the page from [%emt], else from what [%clk] says the mover's clock lost, the increment given back", () => {
        const times = (pgn: string) => pliesOf(readPgn(pgn)[0]!).map((ply) => ply.time);

        expect(times("1. e4 {[%emt 0:00:12]} e5 {[%plan Centre.] [%emt 0:01:03]} *")).toEqual([12_000, 63_000]);
        expect(times('[TimeControl "300+2"]\n\n1. e4 {[%clk 0:04:52]} e5 {[%clk 0:05:01]} 2. Nf3 {[%clk 0:04:40]} *')).toEqual([10_000, 1_000, 14_000]);
        // A move with [%emt] says its own time, the clock still counted for the next.
        expect(times('[TimeControl "300+0"]\n\n1. e4 {[%clk 0:04:50] [%emt 0:00:09]} e5 {[%clk 0:04:58]} 2. Nf3 {[%clk 0:04:45]} *')).toEqual([9_000, 2_000, 5_000]);
        // Without a time control or a clock the record says nothing.
        expect(times("1. e4 {[%clk 0:04:52]} e5 *")).toEqual([undefined, undefined]);
    });

    it("is shown in units every language reads", () => {
        expect(moveTime(900)).toBe("0 s");
        expect(moveTime(32_400)).toBe("32 s");
        expect(moveTime(60_000)).toBe("1 min");
        expect(moveTime(65_000)).toBe("1 min 5 s");
        expect(moveTime(3_600_000)).toBe("1 h");
        expect(moveTime(3_725_000)).toBe("1 h 2 min");
    });
});
