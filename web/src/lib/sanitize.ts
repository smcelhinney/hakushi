import DOMPurify from "dompurify";

export type RenderedEmail = { srcdoc: string; blockedImages: number };

const BASE_CSS = `
  :root{color-scheme:light!important}
  html,body{margin:0;background:#fff;color:#1f2328}
  body{padding:20px;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  table{max-width:100%}
  pre.plain{white-space:pre-wrap;font:inherit;margin:0}
  blockquote{margin:0 0 0 .8em;padding-left:.8em;border-left:3px solid #d0d7de;color:#57606a}
  a{color:#0969da}
`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function textToHtml(text: string): string {
  const linked = escapeHtml(text).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (u) => `<a href="${u}">${u}</a>`);
  return `<pre class="plain">${linked}</pre>`;
}

/**
 * Make an email's own stylesheet safe to put back in a `<style>` element: no HTML comment wrappers,
 * nothing that could close the tag, no @import, and no remote url() unless remote content is allowed.
 *
 * Dark-mode rules are switched off: we always render emails on a light background (BASE_CSS), and
 * `@media (prefers-color-scheme: dark)` rules (which fire when the OS is dark) usually turn text white
 * because the email expects a dark page behind it. An unknown value makes the media query never match.
 */
export function cleanCss(css: string, allowRemote: boolean): string {
  let out = css
    .replace(/<!--|-->/g, "")
    .replace(/</g, "\\3c ")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/prefers-color-scheme\s*:\s*dark/gi, "prefers-color-scheme:x-light-only");
  if (!allowRemote) out = out.replace(/url\([^)]*\)/gi, "none");
  return out;
}

const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const BODY_ATTRS = ["style", "class", "bgcolor", "text", "link"];

/**
 * Turn an email body into a self-contained document for a sandboxed iframe (no scripts, no same-origin).
 * Remote images are blocked unless `allowRemote`; a CSP inside the document enforces it as well.
 */
export function renderEmail(body: { html: string | null; text: string | null }, allowRemote: boolean): RenderedEmail {
  let blockedImages = 0;
  const purify = DOMPurify();
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
    if (!allowRemote) {
      for (const attr of ["src", "srcset", "background"]) {
        const v = node.getAttribute(attr);
        if (v && /^\s*(https?:)?\/\//i.test(v)) {
          node.removeAttribute(attr);
          if (node.tagName === "IMG") blockedImages++;
        }
      }
      const style = node.getAttribute("style");
      if (style && /url\(/i.test(style)) node.setAttribute("style", style.replace(/url\([^)]*\)/gi, "none"));
    }
  });
  let inner: string;
  let bodyAttrs = "";
  if (body.html) {
    // DOMPurify drops <style> whose text contains "<" (e.g. the usual <!-- … --> wrapper), so lift the
    // stylesheets out first, clean them ourselves and put them back in front of the sanitised content.
    const styles: string[] = [];
    const html = body.html.replace(STYLE_BLOCK, (_, css: string) => {
      styles.push(`<style>${cleanCss(css, allowRemote)}</style>`);
      return "";
    });
    // Sanitise the whole document so <body>'s own background and colours survive.
    const root = purify.sanitize(html, {
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
      ADD_ATTR: ["target", "text", "link"], // text/link: legacy body colours, copied below
      FORBID_TAGS: ["form", "input", "button", "textarea", "select"],
    });
    const el = root?.querySelector("body") ?? root ?? document.createElement("body");
    const attrs = new Map<string, string>();
    for (const name of BODY_ATTRS) {
      const v = el.getAttribute(name);
      if (v != null) attrs.set(name, v);
    }
    // bgcolor is only a presentational hint, which BASE_CSS would override: make it an inline style.
    const bg = attrs.get("bgcolor");
    const style = attrs.get("style") ?? "";
    if (bg && !/background/i.test(style)) attrs.set("style", `background-color:${bg};${style}`);
    bodyAttrs = [...attrs].map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join("");
    inner = styles.join("") + el.innerHTML;
  } else {
    inner = textToHtml(body.text ?? "");
  }
  const img = allowRemote ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:${allowRemote ? " https:" : ""}`;
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${BASE_CSS}</style></head><body${bodyAttrs}>${inner}</body></html>`;
  return { srcdoc, blockedImages };
}
