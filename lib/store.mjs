import { getStore } from "@netlify/blobs";
import webpush from "web-push";

export const store = () => getStore({ name: "tasks-app", consistency: "strong" });
export const files = () => getStore({ name: "tasks-files", consistency: "strong" });

export const MAX_FILE = 100 * 1024 * 1024; // 100 MB per file
export const MAX_ATTACH = 8 * 1024 * 1024; // bigger email attachments are sent as download links

export const validUid = (u) => typeof u === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(u);
export const validId = (u) => typeof u === "string" && /^[a-zA-Z0-9_-]{4,64}$/.test(u);

// VAPID keys are created automatically the first time and kept in storage.
export async function getVapid() {
  const s = store();
  let v = await s.get("config/vapid", { type: "json" });
  if (!v) {
    v = webpush.generateVAPIDKeys();
    await s.setJSON("config/vapid", v);
  }
  return v;
}

export async function loadUser(uid) {
  const d = await store().get("u/" + uid, { type: "json" });
  return d && Array.isArray(d.tasks) ? { tasks: d.tasks, subs: d.subs || [] } : { tasks: [], subs: [] };
}

export async function saveUser(uid, d) {
  await store().setJSON("u/" + uid, d);
}

export const taskFiles = (t) => (Array.isArray(t.files) ? t.files : t.file ? [t.file] : []);

// ---------- files are stored in chunks (each request to Netlify is limited to 6 MB) ----------
export const metaKey = (uid, id) => `m/${uid}/${id}`;
export const chunkKey = (uid, id, i) => `c/${uid}/${id}/${i}`;

export async function getMeta(uid, id) {
  return files().get(metaKey(uid, id), { type: "json" });
}

export async function readWhole(uid, id) {
  const m = await getMeta(uid, id);
  if (!m) return null;
  const parts = [];
  for (let i = 0; i < m.n; i++) {
    const c = await files().get(chunkKey(uid, id, i), { type: "arrayBuffer" });
    if (!c) return null;
    parts.push(Buffer.from(c));
  }
  return { meta: m, buf: Buffer.concat(parts) };
}

export async function deleteFile(uid, id) {
  const s = files();
  const m = await getMeta(uid, id).catch(() => null);
  if (m) {
    for (let i = 0; i < (m.n || 0); i++) await s.delete(chunkKey(uid, id, i)).catch(() => {});
    if (m.k) await s.delete("p/" + m.k).catch(() => {});
  }
  await s.delete(metaKey(uid, id)).catch(() => {});
}

// A public download key for one file (used for big email attachments). The link never exposes the account id.
export async function publicKey(uid, id) {
  const s = files();
  const m = await getMeta(uid, id);
  if (!m) return null;
  if (!m.k) {
    m.k = crypto.randomUUID().replace(/-/g, "") + Math.random().toString(36).slice(2, 8);
    await s.setJSON(metaKey(uid, id), m);
    await s.setJSON("p/" + m.k, { uid, id });
  }
  return m.k;
}

// Sends a push to every device of the user. Removes dead subscriptions from d.subs.
export async function pushTo(d, payload) {
  if (!d.subs.length) return { sent: 0, changed: false };
  const v = await getVapid();
  webpush.setVapidDetails("mailto:structureconceptuae@hotmail.com", v.publicKey, v.privateKey);
  const keep = [];
  let sent = 0;
  for (const sub of d.subs) {
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 86400, urgency: "high" });
      keep.push(sub);
      sent++;
    } catch (e) {
      if (e.statusCode !== 404 && e.statusCode !== 410) keep.push(sub);
      console.log("push error", e.statusCode, e.body || e.message);
    }
  }
  const changed = keep.length !== d.subs.length;
  d.subs = keep;
  return { sent, changed, failed: d.subs.length === 0 && sent === 0 };
}

const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mb = (n) => (n / 1048576).toFixed(1) + " MB";

// Sends an email through Brevo (free: 300 emails/day).
// Netlify environment variables: BREVO_API_KEY, SENDER_EMAIL, SENDER_NAME
export async function sendEmail(uid, t) {
  const key = process.env.BREVO_API_KEY;
  if (!key) throw new Error("مفتاح Brevo مش متسجل في إعدادات Netlify (BREVO_API_KEY)");
  // the address picked in the app ("إرسال من"); it must be added and confirmed as a sender in Brevo
  const sender = t.from
    ? { email: t.from, name: t.fromName || process.env.SENDER_NAME || "Structure Concept" }
    : { email: process.env.SENDER_EMAIL || "structureconceptuae@hotmail.com", name: process.env.SENDER_NAME || "Structure Concept" };
  const body = t.body || t.text || "";
  const list = taskFiles(t);
  const total = list.reduce((a, f) => a + (Number(f.size) || 0), 0);
  const attachment = [];
  const links = [];
  if (list.length && total <= MAX_ATTACH) {
    for (const f of list) {
      const w = await readWhole(uid, f.id);
      if (w) attachment.push({ name: f.name || "file", content: w.buf.toString("base64") });
    }
  } else if (list.length) {
    const origin = (t.origin || process.env.URL || "").replace(/\/$/, "");
    for (const f of list) {
      const k = await publicKey(uid, f.id);
      if (k) links.push({ name: f.name, size: f.size, url: `${origin}/dl.html?k=${k}` });
    }
  }
  const linksText = links.length ? "\n\nالمرفقات (اضغط للتحميل):\n" + links.map((l) => `${l.name} (${mb(l.size)}): ${l.url}`).join("\n") : "";
  const linksHtml = links.length
    ? `<div style="margin-top:18px;padding:12px;background:#F2F5FA;border-radius:8px"><b>📎 المرفقات (اضغط للتحميل):</b><br>${links
        .map((l) => `<a href="${escHtml(l.url)}">${escHtml(l.name)}</a> <span style="color:#777">(${mb(l.size)})</span>`)
        .join("<br>")}</div>`
    : "";
  const msg = {
    sender,
    replyTo: sender,
    to: [{ email: t.to }],
    subject: t.subject || "رسالة",
    textContent: body + linksText,
    htmlContent: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.7"><div style="white-space:pre-wrap">${escHtml(body)}</div>${linksHtml}</div>`,
  };
  if (attachment.length) msg.attachment = attachment;
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(msg),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// ---------- invoices ----------
export async function loadInv(uid) {
  const d = await store().get("i/" + uid, { type: "json" });
  const v = d && Array.isArray(d.invoices) ? { invoices: d.invoices, aliases: d.aliases || {}, companies: d.companies } : { invoices: [], aliases: {} };
  if (!Array.isArray(v.companies)) v.companies = []; // the user's company name, asked on first use
  return v;
}
export async function saveInv(uid, d) {
  await store().setJSON("i/" + uid, d);
}

// Reads an invoice photo with Claude (vision). Netlify env: ANTHROPIC_API_KEY (optional ANTHROPIC_MODEL).
export async function readInvoice(b64, mime, myCompanies = []) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ai: false, error: "no-key" };
  const prompt = `This is a photo or PDF of a purchase invoice / tax invoice / receipt (UAE, Arabic and/or English).
Return ONLY a JSON object, no other text, with these keys:
"buyer": the company or person the invoice is billed TO (customer / "Bill to" / "السادة" / "اسم العميل"). "" if not shown.
"vendor": the company that ISSUED the invoice (seller, usually at the top / logo).
"date": invoice date as YYYY-MM-DD, "" if unclear.
"number": invoice number, "" if none.
"total": grand total amount payable including VAT, as a number (no commas), null if unclear.
"vat": VAT amount as a number, null if none.
"currency": e.g. "AED".
"summary": a very short Arabic description of what was bought (max 8 words).
Write company names exactly as printed. If a name is printed in both Arabic and English, give the Arabic one.
${myCompanies.length ? `IMPORTANT: "buyer" is almost always one of these companies (they belong to the user): ${JSON.stringify(myCompanies)}.
If the invoice is billed to one of them — even if written in another language, abbreviated, or spelled differently — return that exact name from the list. Return a name that is not in the list only if it clearly is a different company.` : ""}`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || "claude-haiku-5-5",
      max_tokens: 600,
      messages: [{ role: "user", content: [
        mime === "application/pdf"
          ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }
          : { type: "image", source: { type: "base64", media_type: mime, data: b64 } },
        { type: "text", text: prompt },
      ] }],
    }),
  });
  if (!r.ok) return { ai: false, error: `AI ${r.status}: ${(await r.text()).slice(0, 160)}` };
  const j = await r.json();
  const txt = (j.content || []).map((c) => c.text || "").join("");
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) return { ai: false, error: "ما قدرتش أقرأ الفاتورة" };
  try {
    const f = JSON.parse(m[0]);
    return { ai: true, fields: f };
  } catch {
    return { ai: false, error: "ما قدرتش أقرأ الفاتورة" };
  }
}

// Health log so the app can show whether reminders are really going out.
export async function logHealth(uid, patch) {
  try {
    const s = store();
    const h = (await s.get("h/" + uid, { type: "json" })) || {};
    await s.setJSON("h/" + uid, { ...h, ...patch });
  } catch (e) { console.error("health log", e); }
}
