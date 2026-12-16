import DOMPurify from "dompurify";

export type RenderedEmail = { srcdoc: string; blockedImages: number };

const BASE_CSS = `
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
  const inner = body.html
    ? purify.sanitize(body.html, { FORCE_BODY: true, ADD_ATTR: ["target"], FORBID_TAGS: ["form", "input", "button", "textarea", "select"] })
    : textToHtml(body.text ?? "");
  const img = allowRemote ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:${allowRemote ? " https:" : ""}`;
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${BASE_CSS}</style></head><body>${inner}</body></html>`;
  return { srcdoc, blockedImages };
}
