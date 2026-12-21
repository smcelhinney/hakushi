import DOMPurify from "dompurify";
import { marked } from "marked";

const purify = DOMPurify();
purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

/**
 * Claude's Markdown answer as safe HTML. Claude has read an untrusted email, so its output is treated the same way:
 * sanitised, links open in a new tab, and no images (they would load remote content, like a tracking pixel).
 */
export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  return purify.sanitize(html, { FORBID_TAGS: ["img", "picture", "video", "audio", "source", "iframe", "form", "input", "button", "style"], FORBID_ATTR: ["style"] });
}
