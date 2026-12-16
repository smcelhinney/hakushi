import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";

export const SUMMARY_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export type SummaryModel = (typeof SUMMARY_MODELS)[number];

export type AiConfig = {
  enabled: boolean;
  summaryModel: SummaryModel;
  briefModel: SummaryModel; // the Today brief runs a few times a day, so a bigger model is cheap here
  spamThreshold: number; // Jev "spam" probability at or above which a message is flagged
  excludedAccounts: number[]; // never sent to any AI provider
};

const DEFAULTS: AiConfig = { enabled: false, summaryModel: "claude-opus-5-5", briefModel: "claude-opus-5-5", spamThreshold: 0.8, excludedAccounts: [] };

/** AI settings in the `settings` table. API keys are stored encrypted and never returned. */
export class AiSettings {
  constructor(
    private db: DB,
    private vault: Vault,
  ) {}

  private get(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  private set(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  config(): AiConfig {
    const raw = this.get("ai.config");
    return { ...DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<AiConfig>) : {}) };
  }

  keys(): { jev: string | null; claude: string | null } {
    const dec = (k: string) => {
      const v = this.get(k);
      return v ? this.vault.decrypt(v) : null;
    };
    return { jev: dec("ai.jev_key"), claude: dec("ai.claude_key") };
  }

  hasKeys() {
    return { jev: !!this.get("ai.jev_key"), claude: !!this.get("ai.claude_key") };
  }

  /** `jevKey`/`claudeKey`: undefined = unchanged, "" = remove, otherwise replace. */
  update(patch: Partial<AiConfig> & { jevKey?: string; claudeKey?: string }) {
    const { jevKey, claudeKey, ...cfg } = patch;
    this.set("ai.config", JSON.stringify({ ...this.config(), ...cfg }));
    if (jevKey !== undefined) this.set("ai.jev_key", jevKey.trim() ? this.vault.encrypt(jevKey.trim()) : null);
    if (claudeKey !== undefined) this.set("ai.claude_key", claudeKey.trim() ? this.vault.encrypt(claudeKey.trim()) : null);
  }
}
