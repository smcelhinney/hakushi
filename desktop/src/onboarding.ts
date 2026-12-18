// The onboarding page's script. Runs in the sandboxed renderer; talks to the main process only through window.hakushi.
type ConnectResult = { ok: true } | { ok: false; error: string; field?: "server" | "key" };
type Bridge = {
  initial(): Promise<{ server: string; notice: string | null; canCancel: boolean; keychain: boolean } | null>;
  connect(server: string, key: string): Promise<ConnectResult>;
  cancel(): Promise<void>;
};

(async () => {
  const bridge = (window as unknown as { hakushi: Bridge }).hakushi;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const form = $<HTMLFormElement>("form");
  const server = $<HTMLInputElement>("server");
  const key = $<HTMLInputElement>("key");
  const error = $<HTMLParagraphElement>("error");
  const connect = $<HTMLButtonElement>("connect");
  const cancel = $<HTMLButtonElement>("cancel");

  const init = await bridge.initial();
  if (init) {
    server.value = init.server;
    if (init.notice) {
      const n = $<HTMLParagraphElement>("notice");
      n.textContent = init.notice;
      n.hidden = false;
    }
    cancel.hidden = !init.canCancel;
    if (!init.keychain) $<HTMLParagraphElement>("keyhint").textContent = "This computer has no keychain, so you'll be asked for the key each time the app starts.";
  }
  (init?.server ? key : server).focus();

  const showError = (msg: string, field?: "server" | "key") => {
    error.textContent = msg;
    error.hidden = !msg;
    server.setAttribute("aria-invalid", String(field === "server"));
    key.setAttribute("aria-invalid", String(field === "key"));
    if (field) (field === "server" ? server : key).focus();
  };

  cancel.addEventListener("click", () => void bridge.cancel());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("");
    connect.disabled = true;
    connect.textContent = "Connecting…";
    try {
      const r = await bridge.connect(server.value, key.value);
      if (!r.ok) showError(r.error, r.field);
    } catch {
      showError("Something went wrong. Try again.");
    } finally {
      connect.disabled = false;
      connect.textContent = "Connect";
    }
  });
})();
