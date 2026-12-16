import { useState } from "react";

const PERSONAL = /^(gmail|googlemail|outlook|hotmail|live|icloud|me|yahoo|proton|protonmail|fastmail)\./i;

/** Initials for an account: the domain's first letter for your own domains, the name in the address for Gmail & co. */
export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  if (domain && !PERSONAL.test(domain)) return domain[0]!.toUpperCase();
  const words = local.split(/[._+-]+/).filter(Boolean);
  return (words.length >= 2 ? words[0]![0]! + words[1]![0]! : local.slice(0, 2)).toUpperCase();
}

/** The account's Gravatar (fetched and cached by the server), falling back to initials on the account colour. */
export function AccountAvatar({ id, email, colour, size = 26 }: { id: number; email: string; colour: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="acct-avatar" style={{ width: size, height: size, background: colour, fontSize: size * 0.42 }} aria-hidden>
      {!failed && <img src={`/api/accounts/${id}/avatar`} alt="" width={size} height={size} onError={() => setFailed(true)} />}
      {failed && accountInitials(email)}
    </span>
  );
}
