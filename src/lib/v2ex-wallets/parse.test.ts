import { describe, expect, it } from "vitest";
import {
  collectUsernamesFromTopics,
  isPlausibleUsername,
  parseMemberPage,
  parseTopicsPayload,
} from "./parse";

const L1VID_HTML =
  '<!DOCTYPE html><html><head><title>V2EX › Livid</title>' +
  '<link rel="canonical" href="https://www.v2ex.com/member/Livid" /></head><body>' +
  '<script> const address = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR"; </script>' +
  '<script> initTipModal("4DmZnEVz", 1, 0) </script></body></html>';

const UNBOUND_HTML =
  '<!DOCTYPE html><html><head><title>V2EX › ergou915</title>' +
  '<link rel="canonical" href="https://v2ex.com/member/ergou915"></head>' +
  "<body><div>no wallet here</div></body></html>";

describe("parseMemberPage", () => {
  it("extracts the bound wallet and canonical username (case preserved)", () => {
    const parsed = parseMemberPage(L1VID_HTML, "livid");
    expect(parsed).toEqual({
      recognized: true,
      canonicalUsername: "Livid",
      walletAddress: "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR",
    });
  });

  it("recognizes a member page with no bound wallet", () => {
    const parsed = parseMemberPage(UNBOUND_HTML, "fallback");
    expect(parsed.recognized).toBe(true);
    expect(parsed.walletAddress).toBeNull();
    expect(parsed.canonicalUsername).toBe("ergou915");
  });

  it("falls back to the requested username when canonical is missing", () => {
    const html = "<html><head><title>V2EX › someone</title></head><body></body></html>";
    const parsed = parseMemberPage(html, "someone");
    expect(parsed).toEqual({ recognized: true, canonicalUsername: "someone", walletAddress: null });
  });

  it("rejects challenge pages that lack member page markers", () => {
    const challenge =
      "<html><head><title>Just a moment...</title></head><body>checking your browser</body></html>";
    expect(parseMemberPage(challenge, "livid")).toEqual({
      recognized: false,
      canonicalUsername: null,
      walletAddress: null,
    });
  });

  it("ignores malformed or non-base58 addresses", () => {
    const bad =
      '<html><head><title>V2EX › x</title><link rel="canonical" href="https://www.v2ex.com/member/x"></head>' +
      '<body><script> const address = "0OIl-not-base58"; </script></body></html>';
    const parsed = parseMemberPage(bad, "x");
    expect(parsed.recognized).toBe(true);
    expect(parsed.walletAddress).toBeNull();
  });

  it("ignores an address constant that is too short", () => {
    const short =
      '<html><head><title>V2EX › x</title></head><body><script> const address = "abc123"; </script></body></html>';
    expect(parseMemberPage(short, "x").walletAddress).toBeNull();
  });
});

describe("isPlausibleUsername", () => {
  it("accepts normal V2EX usernames", () => {
    for (const name of ["livid", "crocoBaby", "JoeJoeJoe", "ergou915", "a_b-c.d"]) {
      expect(isPlausibleUsername(name)).toBe(true);
    }
  });

  it("rejects empty, overlong, or URL-breaking values", () => {
    for (const name of ["", " ", "a b", "x/y", "x?y", "x#y", "a\\b", "a".repeat(65), null, 42]) {
      expect(isPlausibleUsername(name)).toBe(false);
    }
  });
});

describe("parseTopicsPayload", () => {
  const payload = {
    success: true,
    result: [
      { id: 1, member: { id: 2, username: "crocoBaby" }, last_reply_by: "livid" },
      { id: 2, member: { id: 3, username: "livid" }, last_reply_by: "" },
      { id: 3, member: null, last_reply_by: "JoeJoeJoe" },
      { id: 4, member: { username: "bad name" }, last_reply_by: null },
      { id: 5, member: "plainAuthor", last_reply_by: "crocoBaby" },
    ],
  };

  it("collects topic authors and last repliers, de-duplicated in order", () => {
    const parsed = parseTopicsPayload(payload);
    expect(parsed.topicCount).toBe(5);
    expect(parsed.usernames).toEqual(["crocoBaby", "livid", "JoeJoeJoe", "plainAuthor"]);
  });

  it("accepts a bare topic array", () => {
    expect(collectUsernamesFromTopics([{ member: { username: "alice" } }])).toEqual(["alice"]);
  });

  it("returns empty results for unexpected shapes", () => {
    expect(parseTopicsPayload(null)).toEqual({ usernames: [], topicCount: 0 });
    expect(parseTopicsPayload({ success: false })).toEqual({ usernames: [], topicCount: 0 });
    expect(parseTopicsPayload("nope")).toEqual({ usernames: [], topicCount: 0 });
  });
});
