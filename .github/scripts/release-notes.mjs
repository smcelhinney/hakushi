// Writes the release notes for a tag to notes.md: an AI summary of the changes since the previous
// v*.*.* tag when ANTHROPIC_API_KEY is set, otherwise (or if the AI call fails) the plain commit list.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const tag = process.env.GITHUB_REF_NAME;
const repoUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();

let prev = "";
try {
  prev = git("describe", "--tags", "--abbrev=0", "--match", "v*.*.*", `${tag}^`);
} catch {
  // no earlier version tag: this is the first release
}

// MAC_NOTARISED is "true" when the Apple signing secrets are set, so the Mac app is signed and notarised.
const mac =
  process.env.MAC_NOTARISED === "true"
    ? "`.dmg`, signed and notarised by Apple."
    : `\`.dmg\`. The app isn't notarised: see [the desktop guide](${repoUrl}/blob/${tag}/docs/DESKTOP.md) for opening it the first time.`;

const installers = `## Installers

- **macOS (Apple silicon):** ${mac}
- **Windows:** \`.exe\` installer.
- **Linux:** \`.AppImage\`.`;

let changes;
if (!prev) {
  changes = "First release.";
} else {
  const range = `${prev}..${tag}`;
  const commits = git("log", "--no-merges", "--pretty=- %s (%h)", range);
  const compare = `**Full changelog:** ${repoUrl}/compare/${prev}...${tag}`;
  const plain = `## Changes since ${prev}\n\n${commits || "- No changes."}\n\n${compare}`;
  changes = plain;
  if (process.env.ANTHROPIC_API_KEY && commits) {
    try {
      const summary = await summarise(range, commits);
      if (summary) changes = `${summary}\n\n${compare}`;
    } catch (err) {
      console.log(`::warning::AI release notes failed, using the commit list: ${err.message}`);
    }
  }
}

const notes = `${changes}\n\n${installers}\n`;
writeFileSync("notes.md", notes);
console.log(notes);

async function summarise(range, commits) {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const exclude = [":(exclude)**/package-lock.json", ":(exclude)package-lock.json"];
  const stat = git("diff", "--stat", range, "--", ".", ...exclude);
  let diff = git("diff", range, "--", ".", ...exclude);
  // A huge diff adds cost without improving a summary: send only the commits and file stats instead.
  const DIFF_LIMIT = 400_000;
  const diffNote = diff.length > DIFF_LIMIT ? "(The full diff was too large to include; use the commits and file stats.)" : "";
  if (diffNote) diff = "";

  const client = new Anthropic();
  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: `You write release notes for Hakushi, a self-hosted unified email inbox with a web app, a server and an Electron desktop app.
Write for people who use Hakushi, not for its developers: say what changed for them, in plain words.
Output Markdown only, starting with "## What's changed". Group bullets under "### New", "### Fixed" and "### Other" (leave out empty groups).
One short line per bullet, most important first. Merge related commits into one bullet. Leave out purely internal changes
(CI, refactors, tests, docs) unless they affect users; if every change is internal, write one bullet saying so.
Don't invent anything that isn't in the commits or the diff. No preamble or closing remarks.`,
    messages: [
      {
        role: "user",
        content: `Release ${tag} (changes since ${range.split("..")[0]}).\n\n<commits>\n${commits}\n</commits>\n\n<file_stats>\n${stat}\n</file_stats>\n\n<diff>\n${diff}\n</diff>\n${diffNote}`,
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("the model declined");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  if (response.stop_reason === "max_tokens") throw new Error("the summary was cut off");
  return text;
}
