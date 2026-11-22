import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import type { SessionResult } from "@harness/session-store";
import { searchSessions, searchSessionsByName } from "@harness/session-store";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createSessionAutocompleteProvider } from "./provider";
import { extractSessionToken, isInsideCodeSpan } from "./tokens";

vi.mock("@harness/session-store", () => ({
  searchSessions: vi.fn(),
  searchSessionsByName: vi.fn(),
}));

describe("isInsideCodeSpan", () => {
  it("is false when there are no backticks", () => {
    expect(isInsideCodeSpan("hello world", 5)).toBe(false);
  });

  it("is true between an opening backtick and its closer", () => {
    expect(isInsideCodeSpan("`some @@ref`", 7)).toBe(true);
  });

  it("is false after a balanced pair of backticks", () => {
    expect(isInsideCodeSpan("`some @@ref` rest", 18)).toBe(false);
  });

  it("is true inside an unclosed code span", () => {
    expect(isInsideCodeSpan("`unclosed text", 10)).toBe(true);
  });
});

describe("extractSessionToken", () => {
  it("matches a bare @@ at the start of a line", () => {
    expect(extractSessionToken("@@")).toEqual({
      token: "",
      global: false,
      prefix: "@@",
    });
  });

  it("matches @@<token> at the start of a line", () => {
    expect(extractSessionToken("@@abc")).toEqual({
      token: "abc",
      global: false,
      prefix: "@@",
    });
  });

  it("matches @@<token> after whitespace", () => {
    expect(extractSessionToken("foo @@abc")?.token).toBe("abc");
  });

  it("matches @@@<token> as global", () => {
    expect(extractSessionToken("@@@abc")).toEqual({
      token: "abc",
      global: true,
      prefix: "@@@",
    });
  });

  it("does not match @@ in the middle of a word (email address)", () => {
    expect(extractSessionToken("user@@host")).toBeUndefined();
  });

  // Regression: after accepting an @@<uuid> completion and continuing to type
  // on the same line, the rest of the line must not be treated as a session
  // token. Otherwise Tab / force file completion is blocked on that line.
  it("does not span a complete @@<uuid> marker followed by more text", () => {
    expect(
      extractSessionToken("@@12345678-1234-1234-1234-1234567890ab /cmd"),
    ).toBeUndefined();
    expect(
      extractSessionToken("@@12345678-1234-1234-1234-1234567890ab sometext"),
    ).toBeUndefined();
  });

  it("still matches the @@<uuid> marker while the cursor is inside it", () => {
    expect(
      extractSessionToken("@@12345678-1234-1234-1234-1234567890ab")?.token,
    ).toBe("12345678-1234-1234-1234-1234567890ab");
  });

  // Regression: @@ written inside backticks must not trigger session
  // completion on the rest of the line.
  it("ignores @@ inside backticks (closed span, rest of line)", () => {
    expect(extractSessionToken("`@@foo` bar")).toBeUndefined();
    expect(extractSessionToken("`@@abc def`")).toBeUndefined();
    expect(extractSessionToken("text `@@foo` rest")).toBeUndefined();
  });

  it("ignores @@ inside an unclosed backtick code span", () => {
    expect(extractSessionToken("`some @@ref")).toBeUndefined();
  });

  it("does not treat the trailing @ of a file attachment as a session token", () => {
    // `@@<uuid> @` — cursor right after the file-attachment @
    expect(extractSessionToken("@@12345678-1234 @")).toBeUndefined();
  });
});

function makeSession(id: string, name: string): SessionResult {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    cwd: "/project",
    name,
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-02T00:00:00.000Z",
    messageCount: 1,
    matchMode: "browse",
    matchedType: null,
    matchedEntryId: null,
    matchedAt: null,
  };
}

describe("session autocomplete provider", () => {
  const current = {
    getSuggestions: async () => null,
    applyCompletion: () => ({ lines: [], cursorLine: 0, cursorCol: 0 }),
  } as AutocompleteProvider;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(searchSessions).mockReset().mockResolvedValue([]);
    vi.mocked(searchSessionsByName).mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function getSuggestions(input: string) {
    const provider = createSessionAutocompleteProvider(
      current,
      "/project",
      "current-session",
    );
    const pending = provider.getSuggestions([input], 0, input.length, {
      signal: new AbortController().signal,
    });
    await vi.advanceTimersByTimeAsync(150);
    return pending;
  }

  it.each(["@@", "@@@"])("adds a space after %s completions", (prefix) => {
    const provider = createSessionAutocompleteProvider(
      current,
      "/project",
      "current-session",
    );
    const id = "12345678-1234-1234-1234-1234567890ab";
    const input = `refer ${prefix}abc`;
    const result = provider.applyCompletion(
      [input],
      0,
      input.length,
      { value: `@@${id}`, label: id },
      `${prefix}abc`,
    );
    const line = `refer @@${id} `;

    expect(result).toEqual({
      lines: [line],
      cursorLine: 0,
      cursorCol: line.length,
    });
  });

  it("fuzzy matches session names without displaying short IDs", async () => {
    const match = makeSession(
      "12345678-1234-1234-1234-1234567890ab",
      "Review completion architecture",
    );
    vi.mocked(searchSessionsByName).mockResolvedValue([
      match,
      makeSession("other-session", "Unrelated"),
    ]);

    const suggestions = await getSuggestions("@@rca");

    assert(suggestions);
    expect(suggestions.items.map((item) => item.value)).toEqual([
      `@@${match.id}`,
    ]);
    expect(suggestions.items[0]?.label).not.toContain(match.id.slice(0, 8));
  });

  it("matches pasted ID prefixes", async () => {
    const match = makeSession(
      "abc12345-1234-1234-1234-1234567890ab",
      "Target session",
    );
    vi.mocked(searchSessionsByName).mockResolvedValue([
      makeSession("other-session", "abc123 in the name"),
      match,
    ]);

    const suggestions = await getSuggestions("@@abc123");

    assert(suggestions);
    expect(suggestions.items[0]?.value).toBe(`@@${match.id}`);
  });

  it("merges name and content matches without duplicates", async () => {
    const nameMatch = makeSession("name-match", "Completion review");
    const contentMatch = makeSession("content-match", "Other session");
    vi.mocked(searchSessionsByName).mockResolvedValue([nameMatch]);
    vi.mocked(searchSessions).mockResolvedValue([nameMatch, contentMatch]);

    const suggestions = await getSuggestions("@@completion");

    assert(suggestions);
    expect(suggestions.items.map((item) => item.value)).toEqual([
      "@@name-match",
      "@@content-match",
    ]);
  });
});
