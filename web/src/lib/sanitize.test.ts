// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { cleanCss, renderEmail } from "./sanitize";

const html = (h: string, allowRemote = false) => renderEmail({ html: h, text: null }, allowRemote);
const parse = (srcdoc: string) => new DOMParser().parseFromString(srcdoc, "text/html");

/** A trimmed-down dark email in the style of Revolut Business notifications. */
const DARK_EMAIL = `<!DOCTYPE html><html><head>
<style type="text/css"><!--
  body { background-color: #191c1f; color: #ffffff; }
  .card { background: #22262a url(https://cdn.example.com/bg.png); }
  a > span { color: #ffffff; }
--></style>
</head>
<body bgcolor="#191c1f" style="margin:0;background-color:#191c1f" class="dark" text="#ffffff" link="#ffffff">
<table class="card"><tr><td><img src="https://cdn.example.com/logo-white.png" alt="Logo"><p>You received €100</p></td></tr></table>
</body></html>`;

describe("renderEmail body attributes", () => {
  it("keeps the email's own <body> background, style and class", () => {
    const body = parse(html(DARK_EMAIL).srcdoc).body;
    expect(body.getAttribute("bgcolor")).toBe("#191c1f");
    expect(body.getAttribute("style")).toContain("background-color:#191c1f");
    expect(body.getAttribute("class")).toBe("dark");
    expect(body.getAttribute("text")).toBe("#ffffff");
    expect(body.getAttribute("link")).toBe("#ffffff");
    expect(body.textContent).toContain("You received €100");
  });

  it("turns bgcolor into an inline background-color when the style has none", () => {
    const body = parse(html(`<html><body bgcolor="#000000" style="margin:0"><p>hi</p></body></html>`).srcdoc).body;
    expect(body.getAttribute("style")).toBe("background-color:#000000;margin:0");
  });

  it("does not override a background the inline style already sets", () => {
    const body = parse(html(`<body bgcolor="#000" style="background:#111"><p>hi</p></body>`).srcdoc).body;
    expect(body.getAttribute("style")).toBe("background:#111");
  });

  it("escapes body attribute values", () => {
    const { srcdoc } = html(`<body class='a"><script>alert(1)</script>'><p>hi</p></body>`);
    expect(srcdoc).not.toContain("<script");
    expect(parse(srcdoc).querySelectorAll("script")).toHaveLength(0);
  });

  it("adds nothing to <body> for a fragment without one", () => {
    const { srcdoc } = html(`<p>Hello</p>`);
    expect(srcdoc).toContain("<body><p>Hello</p></body>");
  });
});

describe("renderEmail <style> blocks", () => {
  it("keeps <style><!-- … --></style> blocks that DOMPurify would drop", () => {
    const styles = [...parse(html(DARK_EMAIL).srcdoc).querySelectorAll("style")].map((s) => s.textContent ?? "");
    expect(styles).toHaveLength(2); // BASE_CSS + the email's own
    const css = styles[1];
    expect(css).toContain("background-color: #191c1f");
    expect(css).not.toContain("<!--");
    expect(css).not.toContain("-->");
    expect(css).toContain("a > span");
  });

  it("replaces url() with none when remote images aren't allowed, and keeps it when they are", () => {
    const blocked = parse(html(DARK_EMAIL).srcdoc).querySelectorAll("style")[1].textContent;
    expect(blocked).not.toContain("cdn.example.com");
    expect(blocked).toContain("#22262a none");
    const allowed = parse(html(DARK_EMAIL, true).srcdoc).querySelectorAll("style")[1].textContent;
    expect(allowed).toContain("url(https://cdn.example.com/bg.png)");
  });

  it("can't be used to break out of the <style> element", () => {
    const { srcdoc } = html(`<style>p{color:red}</style ><img src=x onerror=alert(1)><style>x{}</style><p>hi</p>`);
    const doc = parse(srcdoc);
    expect(doc.querySelector("img[onerror]")).toBeNull();
    const evil = html(`<style>p{} </style><script>alert(1)</script><style></style><p>x</p>`).srcdoc;
    expect(parse(evil).querySelectorAll("script")).toHaveLength(0);
  });
});

describe("cleanCss", () => {
  it("strips comment wrappers and escapes <", () => {
    expect(cleanCss("<!-- a{} </style><script> -->", true)).toBe(" a{} \\3c /style>\\3c script> ");
  });

  it("removes @import", () => {
    expect(cleanCss(`@import url("https://evil.example/x.css"); p{color:red}`, true)).toBe(" p{color:red}");
    expect(cleanCss(`@IMPORT 'x.css';p{}`, true)).toBe("p{}");
  });

  it("switches off dark-mode media queries", () => {
    const css = "a{color:#000} @media (prefers-color-scheme: dark){a{color:#fff!important}} @media screen and (PREFERS-COLOR-SCHEME:dark){p{}}";
    const out = cleanCss(css, true);
    expect(out).not.toMatch(/prefers-color-scheme\s*:\s*dark/i);
    expect(out).toContain("@media (prefers-color-scheme:x-light-only){a{color:#fff!important}}");
    expect(cleanCss("@media (prefers-color-scheme: light){a{}}", true)).toBe("@media (prefers-color-scheme: light){a{}}");
  });

  it("replaces url() with none only when remote content is blocked", () => {
    expect(cleanCss("a{background:url(https://x/y.png)}", false)).toBe("a{background:none}");
    expect(cleanCss("a{background:url(https://x/y.png)}", true)).toBe("a{background:url(https://x/y.png)}");
  });
});

describe("renderEmail remote images and forbidden tags", () => {
  it("still blocks and counts remote images when not allowed", () => {
    const { srcdoc, blockedImages } = html(DARK_EMAIL);
    expect(blockedImages).toBe(1);
    const img = parse(srcdoc).querySelector("img");
    expect(img?.getAttribute("src")).toBeNull();
    expect(srcdoc).toContain("img-src data: cid:;");
  });

  it("keeps remote images when allowed", () => {
    const { srcdoc, blockedImages } = html(DARK_EMAIL, true);
    expect(blockedImages).toBe(0);
    expect(parse(srcdoc).querySelector("img")?.getAttribute("src")).toBe("https://cdn.example.com/logo-white.png");
  });

  it("removes a remote body background attribute and url() in the body style when not allowed", () => {
    const body = parse(html(`<body background="https://x/bg.png" style="background:url(https://x/bg.png) #000"><p>x</p></body>`).srcdoc).body;
    expect(body.getAttribute("background")).toBeNull();
    expect(body.getAttribute("style")).toBe("background:none #000");
  });

  it("removes form controls", () => {
    const { srcdoc } = html(`<form action="https://x"><input name="p"><textarea></textarea><select><option>a</option></select><button>Go</button></form><p>ok</p>`);
    const doc = parse(srcdoc);
    for (const tag of ["form", "input", "button", "textarea", "select"]) expect(doc.querySelector(tag)).toBeNull();
    expect(doc.body.textContent).toContain("ok");
  });

  it("opens links in a new tab without opener", () => {
    const a = parse(html(`<a href="https://example.com">x</a>`).srcdoc).querySelector("a");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("renders plain text when there is no HTML", () => {
    const { srcdoc } = renderEmail({ html: null, text: "see https://example.com <now>" }, false);
    const pre = parse(srcdoc).querySelector("pre.plain");
    expect(pre?.textContent).toBe("see https://example.com <now>");
    expect(pre?.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  });
});

describe("renderEmail colour scheme", () => {
  /** Light by default, white text in dark mode: the Revolut Business pattern that rendered white on white. */
  const ADAPTIVE = `<html><head><style>:root{color-scheme:light dark}
@media (prefers-color-scheme: dark){ h1{color:#ffffff!important} }</style></head>
<body><h1 style="color:#191C1F">Confirm login</h1></body></html>`;

  it("keeps the email's dark-mode rules from matching", () => {
    const doc = parse(html(ADAPTIVE).srcdoc);
    const css = [...doc.querySelectorAll("style")].map((s) => s.textContent).join("\n");
    expect(css).not.toMatch(/prefers-color-scheme\s*:\s*dark/i);
    expect(css).toContain("h1{color:#ffffff!important}");
  });

  it("forces a light colour scheme over the email's own", () => {
    const doc = parse(html(ADAPTIVE).srcdoc);
    expect(doc.querySelector("head style")?.textContent).toContain(":root{color-scheme:light!important}");
  });
});
