// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { turnsFor } from "./AskPanel";

describe("turnsFor", () => {
  it("sends finished answers back and leaves out refused, stopped and failed ones", () => {
    const done = (q: string) => ({ question: q, answer: "A", content: [{ type: "text", text: `A ${q}` }], status: "done" as const });
    const entries = [
      done("one"),
      { question: "two", answer: "", content: null, status: "refused" as const },
      { question: "three", answer: "partial", content: null, status: "stopped" as const },
      { question: "four", answer: "", content: null, status: "error" as const },
      done("five"),
    ];
    expect(turnsFor(entries, "six")).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: [{ type: "text", text: "A one" }] },
      { role: "user", content: "five" },
      { role: "assistant", content: [{ type: "text", text: "A five" }] },
      { role: "user", content: "six" },
    ]);
    expect(turnsFor([], "hi")).toEqual([{ role: "user", content: "hi" }]);
  });
});
