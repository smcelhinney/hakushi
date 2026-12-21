// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders lists, bold and line breaks", () => {
    const html = renderMarkdown("**Ships Friday**\n\n- one\n- two\nthree");
    expect(html).toContain("<strong>Ships Friday</strong>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("two<br>three");
  });

  it("opens links in a new tab without a referrer", () => {
    const a = new DOMParser().parseFromString(renderMarkdown("[track](https://ex.com/x)"), "text/html").querySelector("a")!;
    expect([a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel"), a.textContent]).toEqual(["https://ex.com/x", "_blank", "noopener noreferrer", "track"]);
  });

  it("drops scripts, event handlers, javascript: links and images", () => {
    const raw = renderMarkdown('<script>alert(1)</script><b onclick="x()">hi</b> <img src="https://t.io/a.gif">');
    expect(raw).not.toMatch(/<script|onclick|<img/);
    expect(raw).toContain("<b>hi</b>");
    const md = renderMarkdown("Look [x](javascript:alert(1)) and ![p](https://t.io/p.gif)");
    expect(md).not.toMatch(/href="javascript|<img/);
  });
});
