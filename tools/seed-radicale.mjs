// Dev tool: seeds demo events into the test Radicale (NET=ui-test scripts/node.sh node tools/seed-radicale.mjs).
const B = "http://ui-radicale:5232/alice/demo/"; const H = { authorization: "Basic " + Buffer.from("alice:pass").toString("base64") };
await fetch(B, { method: "DELETE", headers: H });
await fetch(B, { method: "MKCALENDAR", headers: { ...H, "content-type": "application/xml" }, body: `<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"><D:set><D:prop><D:displayname>Family</D:displayname><I:calendar-color>#ec4899FF</I:calendar-color></D:prop></D:set></C:mkcalendar>` });
const d = (o, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + o); x.setHours(h, m, 0, 0); return x.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); };
const dd = (o) => { const x = new Date(); x.setDate(x.getDate() + o); return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, "0")}${String(x.getDate()).padStart(2, "0")}`; };
const ev = (uid, l) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20261201T000000Z\r\n${l.join("\r\n")}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const put = (u, l) => fetch(B + u + ".ics", { method: "PUT", headers: { ...H, "content-type": "text/calendar" }, body: ev(u, l) });
await put("lunch", [`DTSTART:${d(0, 12, 30)}`, `DTEND:${d(0, 13, 30)}`, "SUMMARY:Lunch with Alice", "LOCATION:Cafe Nero"]);
await put("call", [`DTSTART:${d(0, 13)}`, `DTEND:${d(0, 14)}`, "SUMMARY:Client call"]);
await put("gym", [`DTSTART:${d(1, 7)}`, `DTEND:${d(1, 8)}`, "SUMMARY:Gym"]);
await put("dinner", [`DTSTART:${d(2, 19)}`, `DTEND:${d(2, 21)}`, "SUMMARY:Dinner at Mum's", "DESCRIPTION:Bring dessert"]);
await put("hotel", [`DTSTART;VALUE=DATE:${dd(3)}`, `DTEND;VALUE=DATE:${dd(5)}`, "SUMMARY:Shoreline Hotel"]);
await put("bday", [`DTSTART;VALUE=DATE:${dd(-1)}`, `DTEND;VALUE=DATE:${dd(0)}`, "SUMMARY:Sam's birthday"]);
console.log("seeded");
