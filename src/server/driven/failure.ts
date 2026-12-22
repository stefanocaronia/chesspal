// What the table tells apart of why a chat it drives failed, read in one place from the words its driver passes on from the host.
import type { Failure } from "../../hosts/index.ts";
import type { ChatFailure, FailureCode } from "../page/index.ts";

/**
 * The failure numbered `number` of a chat in `host`, coded from the host's words, which it keeps: of a program that ended by itself, its last words, else
 * its exit code alone. `end`, the driver's own code of it, tells the free models used up, with when they come back where the host said it. The sentence
 * for the player is the page's, by the code, naming the host.
 */
export function failureOf(why: string, number: number, host?: string, end: Partial<Failure> = {}): ChatFailure
{
    const at = host === undefined ? {} : { host };

    if (end.code === "free-limit") {
        const until = end.values?.until;
        return { why: end.values?.why ?? why, code: "free-limit", number, ...at, ...(until === undefined ? {} : { until }) };
    }

    const code = failureCode(why);
    const ended = /^the host's program ended \(([^)]*)\)(.*)$/s.exec(why);
    const said = code === "program-ended" && ended !== null ? lastWords(ended[2]!) ?? ended[1]! : why;
    return { why: said, code, number, ...at };
}

/** The code of a host's words: the account's sign-in and limits first, as a program that ended may say why after its exit code. */
export function failureCode(why: string): FailureCode
{
    if (/not logged in|not signed in|please run \/login|invalid api key|oauth token (?:has )?expired|authentication_error/i.test(why)) {
        return "not-signed-in";
    }

    if (/usage limit|limit reached|hit your (?:usage )?limit|credit balance is too low|out of (?:extra )?usage/i.test(why)) {
        return "usage-limit";
    }

    if (/\bENOENT\b|program is not on this computer|program was not found/i.test(why)) {
        return "program-missing";
    }

    if (/^the host's program ended\b/i.test(why)) {
        return "program-ended";
    }

    return "other";
}

// What the host's program said as it ended, after its exit code: none when it said nothing.
function lastWords(said: string): string | undefined
{
    const words = said.replace(/^[:\s]+/, "").trim();
    return words === "" ? undefined : words;
}
