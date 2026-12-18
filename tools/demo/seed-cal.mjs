// Demo data: two fictional calendars on a throwaway Radicale (see tools/demo/run.sh).
const BASE = process.env.CAL_BASE ?? "http://ui-demo-radicale:5232/alex/";
const H = { authorization: "Basic " + Buffer.from("alex:pass").toString("base64") };

const at = (days, h, m = 0) => {
  const x = new Date();
  x.setDate(x.getDate() + days);
  x.setHours(h, m, 0, 0);
  return x.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
};
const day = (days) => {
  const x = new Date();
  x.setDate(x.getDate() + days);
  return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, "0")}${String(x.getDate()).padStart(2, "0")}`;
};
const ics = (uid, lines) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//demo//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20261201T000000Z\r\n${lines.join("\r\n")}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

async function calendar(slug, name, colour, events) {
  const url = `${BASE}${slug}/`;
  await fetch(url, { method: "DELETE", headers: H });
  const body = `<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"><D:set><D:prop><D:displayname>${name}</D:displayname><I:calendar-color>${colour}FF</I:calendar-color></D:prop></D:set></C:mkcalendar>`;
  const r = await fetch(url, { method: "MKCALENDAR", headers: { ...H, "content-type": "application/xml" }, body });
  if (!r.ok) throw new Error(`MKCALENDAR ${slug}: ${r.status}`);
  for (const [uid, lines] of events) await fetch(`${url}${uid}.ics`, { method: "PUT", headers: { ...H, "content-type": "text/calendar" }, body: ics(uid, lines) });
}

await calendar("personal", "Personal", "#ec4899", [
  ["gym-mon", [`DTSTART:${at(-2, 7)}`, `DTEND:${at(-2, 8)}`, "SUMMARY:Gym"]],
  ["gym", [`DTSTART:${at(1, 7)}`, `DTEND:${at(1, 8)}`, "SUMMARY:Gym"]],
  ["yoga", [`DTSTART:${at(0, 18, 30)}`, `DTEND:${at(0, 19, 30)}`, "SUMMARY:Yoga class", "LOCATION:Studio 3"]],
  ["flight", [`DTSTART:${at(2, 8, 15)}`, `DTEND:${at(2, 11, 5)}`, "SUMMARY:Flight SK 482 to Lisbon", "LOCATION:Dublin Airport T1"]],
  ["lisbon", [`DTSTART;VALUE=DATE:${day(2)}`, `DTEND;VALUE=DATE:${day(5)}`, "SUMMARY:Lisbon trip"]],
  ["dinner", [`DTSTART:${at(3, 19)}`, `DTEND:${at(3, 21)}`, "SUMMARY:Dinner with Jamie & co", "LOCATION:Harbour Street"]],
  ["bday", [`DTSTART;VALUE=DATE:${day(-1)}`, `DTEND;VALUE=DATE:${day(0)}`, "SUMMARY:Sam's birthday"]],
  ["dentist", [`DTSTART:${at(6, 10, 30)}`, `DTEND:${at(6, 11, 15)}`, "SUMMARY:Dentist check-up", "LOCATION:Riverside Dental"]],
]);
await calendar("work", "Work", "#3b82f6", [
  ["standup-mon", [`DTSTART:${at(-2, 9, 30)}`, `DTEND:${at(-2, 9, 45)}`, "SUMMARY:Team stand-up"]],
  ["standup-tue", [`DTSTART:${at(-1, 9, 30)}`, `DTEND:${at(-1, 9, 45)}`, "SUMMARY:Team stand-up"]],
  ["standup", [`DTSTART:${at(0, 9, 30)}`, `DTEND:${at(0, 9, 45)}`, "SUMMARY:Team stand-up"]],
  ["standup-thu", [`DTSTART:${at(1, 9, 30)}`, `DTEND:${at(1, 9, 45)}`, "SUMMARY:Team stand-up"]],
  ["design", [`DTSTART:${at(-2, 14)}`, `DTEND:${at(-2, 15, 30)}`, "SUMMARY:Design review"]],
  ["client", [`DTSTART:${at(-1, 11)}`, `DTEND:${at(-1, 12)}`, "SUMMARY:Ostrander check-in", "LOCATION:Video call"]],
  ["roadmap", [`DTSTART:${at(0, 14)}`, `DTEND:${at(0, 15)}`, "SUMMARY:Q1 roadmap review", "DESCRIPTION:Onboarding + billing sections"]],
  ["lunch", [`DTSTART:${at(0, 12, 30)}`, `DTEND:${at(0, 13, 15)}`, "SUMMARY:Lunch with Lena"]],
  ["1on1", [`DTSTART:${at(1, 11)}`, `DTEND:${at(1, 11, 30)}`, "SUMMARY:1:1 with Priya"]],
  ["planning", [`DTSTART:${at(2, 15)}`, `DTEND:${at(2, 16)}`, "SUMMARY:Sprint planning (remote)"]],
  // A timed event spanning days (midnight to midnight), as some calendars export "all day" ranges: shows in the all-day row.
  ["closed", [`DTSTART:${at(-2, 0)}`, `DTEND:${at(1, 0)}`, "SUMMARY:Office closed (move)"]],
]);
console.log("calendars seeded");
