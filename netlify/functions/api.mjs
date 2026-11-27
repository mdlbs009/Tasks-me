import { store, loadUser, saveUser, getVapid, pushTo, validUid, validId, files, getMeta, metaKey, chunkKey, deleteFile, taskFiles, MAX_FILE, loadInv, saveInv, readInvoice, readWhole } from "../../lib/store.mjs";

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const STATUSES = ["pending", "done", "notdone"];
const KINDS = ["reminder", "email", "whatsapp", "family"];
const MAX_CHUNK = 5 * 1024 * 1024;
const str = (v, n) => (v == null ? "" : String(v).slice(0, n));

async function serveFile(uid, id, route, iStr) {
  const m = await getMeta(uid, id);
  if (!m) return json({ error: "الملف مش موجود" }, 404);
  if (route === "fileinfo") return json({ name: m.name, type: m.type, size: m.size, n: m.n, voice: !!m.voice });
  const i = parseInt(iStr || "0", 10);
  if (!(i >= 0 && i < m.n)) return json({ error: "bad chunk" }, 400);
  const c = await files().get(chunkKey(uid, id, i), { type: "arrayBuffer" });
  if (!c) return json({ error: "missing chunk" }, 404);
  return new Response(c, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=3600" } });
}

export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  try {
    if (route === "vapid") return json({ publicKey: (await getVapid()).publicKey });

    // ---- files: chunked upload / download ----
    if (route === "upload" && req.method === "POST") {
      const q = url.searchParams;
      const uid = q.get("uid"), id = q.get("id");
      const i = parseInt(q.get("i"), 10), n = parseInt(q.get("n"), 10), size = parseInt(q.get("size"), 10);
      if (!validUid(uid) || !validId(id)) return json({ error: "bad id" }, 400);
      if (!(n >= 1 && n <= 40 && i >= 0 && i < n)) return json({ error: "bad chunk" }, 400);
      if (!(size > 0) || size > MAX_FILE) return json({ error: "الملف أكبر من 100 ميجا" }, 413);
      const buf = await req.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > MAX_CHUNK) return json({ error: "bad chunk size" }, 400);
      await files().set(chunkKey(uid, id, i), buf);
      const meta = { id, name: str(q.get("name") || "file", 120), type: str(q.get("type") || "application/octet-stream", 100), size, n, voice: q.get("voice") === "1" };
      if (i === n - 1) await files().setJSON(metaKey(uid, id), meta);
      return json({ ok: true, file: i === n - 1 ? meta : null });
    }
    if ((route === "file" || route === "fileinfo") && req.method === "GET") {
      const uid = url.searchParams.get("uid"), id = url.searchParams.get("id");
      if (!validUid(uid) || !validId(id)) return json({ error: "bad id" }, 400);
      return serveFile(uid, id, route, url.searchParams.get("i"));
    }
    // public download page for big email attachments (key only, no account id)
    if ((route === "pub" || route === "pubinfo") && req.method === "GET") {
      const k = url.searchParams.get("k");
      if (!/^[a-z0-9]{20,60}$/.test(k || "")) return json({ error: "bad key" }, 400);
      const p = await files().get("p/" + k, { type: "json" });
      if (!p) return json({ error: "الرابط انتهى" }, 404);
      return serveFile(p.uid, p.id, route === "pub" ? "file" : "fileinfo", url.searchParams.get("i"));
    }

    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const uid = body.uid || url.searchParams.get("uid");
    if (!validUid(uid)) return json({ error: "bad uid" }, 400);
    const d = await loadUser(uid);

    // ---------- invoices ----------
    if (route === "inv/list" && req.method === "GET") {
      const v = await loadInv(uid);
      return json({ ...v, aiReady: !!process.env.ANTHROPIC_API_KEY });
    }
    // a PDF (or any file) already uploaded in chunks
    if (route === "inv/scan" && req.method === "POST" && body.fileId) {
      if (!validId(body.fileId)) return json({ error: "bad id" }, 400);
      const w = await readWhole(uid, body.fileId);
      if (!w) return json({ error: "الملف مش موجود" }, 404);
      let res = { ai: false };
      const type = w.meta.type === "application/pdf" || /\.pdf$/i.test(w.meta.name) ? "application/pdf" : w.meta.type;
      if (!/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(type)) res = { ai: false, error: "نوع الملف مش مدعوم للقراءة" };
      else if (w.buf.length > 20 * 1024 * 1024) res = { ai: false, error: "الملف كبير على القراءة التلقائية" };
      else if (!body.skipAi) {
        try { res = await readInvoice(w.buf.toString("base64"), type, (await loadInv(uid)).companies); } catch (e) { res = { ai: false, error: String(e.message || e) }; }
      }
      return json({ ok: true, file: { ...w.meta, type }, ...res });
    }
    if (route === "inv/scan" && req.method === "POST") {
      const mime = /^image\/(jpeg|png|webp)$/.test(body.mime || "") ? body.mime : "image/jpeg";
      const b64 = String(body.image || "");
      if (!b64 || b64.length > 5_500_000) return json({ error: "الصورة كبيرة" }, 400);
      const buf = Buffer.from(b64, "base64");
      const id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      await files().set(chunkKey(uid, id, 0), buf);
      const meta = { id, name: `فاتورة-${new Date().toISOString().slice(0, 10)}.jpg`, type: mime, size: buf.length, n: 1 };
      await files().setJSON(metaKey(uid, id), meta);
      let res = { ai: false };
      if (!body.skipAi) {
        try { res = await readInvoice(b64, mime, (await loadInv(uid)).companies); } catch (e) { res = { ai: false, error: String(e.message || e) }; }
      }
      return json({ ok: true, file: meta, ...res });
    }
    if (route === "inv/save" && req.method === "POST") {
      const v = await loadInv(uid);
      const x = body.inv || {};
      if (!validId(x.id || "")) return json({ error: "bad id" }, 400);
      const num = (n) => (n === "" || n == null || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100) / 100);
      const clean = {
        id: x.id,
        fileId: validId(x.fileId || "") ? x.fileId : "",
        fileType: str(x.fileType || "image/jpeg", 60),
        buyer: str(x.buyer, 120).trim(),
        vendor: str(x.vendor, 120).trim(),
        date: /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? x.date : "",
        number: str(x.number, 60),
        total: num(x.total),
        vat: num(x.vat),
        currency: str(x.currency || "AED", 8),
        site: str(x.site, 80).trim(),
        summary: str(x.summary, 120),
        notes: str(x.notes, 500),
        said: str(x.said, 500),
        kind: x.kind === "pay" ? "pay" : "inv", // pay = money handed to a contractor/supplier
        created: Number(x.created) || Date.now(),
      };
      clean.noInvoice = !!x.noInvoice && !clean.fileId; // attaching the invoice file clears "بدون فاتورة"
      // linking a new invoice photo to an earlier payment: the temporary draft record is replaced
      const i = v.invoices.findIndex((y) => y.id === clean.id);
      if (i >= 0) {
        const old = v.invoices[i];
        if (old.fileId && old.fileId !== clean.fileId) await deleteFile(uid, old.fileId);
        v.invoices[i] = clean;
      } else v.invoices.push(clean);
      if (clean.buyer && !v.companies.length) v.companies = [clean.buyer];
      if (v.invoices.length > 20000) return json({ error: "too many" }, 400);
      // remember name corrections: what the AI read -> what the user chose
      for (const a of Array.isArray(body.aliases) ? body.aliases.slice(0, 4) : []) {
        if (a && a.from && a.to && a.from !== a.to) v.aliases[str(a.from, 120)] = str(a.to, 120);
      }
      await saveInv(uid, v);
      return json({ ok: true, inv: clean });
    }
    if (route === "inv/delete" && req.method === "POST") {
      const v = await loadInv(uid);
      const x = v.invoices.find((y) => y.id === body.id);
      if (x?.fileId) await deleteFile(uid, x.fileId);
      // a scanned photo that was cancelled before saving
      if (!x && validId(body.fileId || "") && !v.invoices.some((y) => y.fileId === body.fileId)) {
        await deleteFile(uid, body.fileId);
        return json({ ok: true });
      }
      v.invoices = v.invoices.filter((y) => y.id !== body.id);
      await saveInv(uid, v);
      return json({ ok: true });
    }
    if (route === "inv/companies" && req.method === "POST") {
      const v = await loadInv(uid);
      v.companies = [...new Set((Array.isArray(body.companies) ? body.companies : []).map((c) => str(c, 120).trim()).filter(Boolean))].slice(0, 1);
      await saveInv(uid, v);
      return json({ ok: true, companies: v.companies });
    }
    if (route === "inv/rename" && req.method === "POST") {
      // rename / merge a company everywhere
      const v = await loadInv(uid);
      const field = body.field === "vendor" ? "vendor" : "buyer";
      const from = str(body.from, 120), to = str(body.to, 120).trim();
      if (!to) return json({ error: "empty" }, 400);
      for (const y of v.invoices) if ((y[field] || "") === from) y[field] = to;
      if (field === "buyer") { v.companies = v.companies.filter((c) => c !== from); if (!v.companies.includes(to)) v.companies.push(to); }
      if (from) v.aliases[from] = to;
      await saveInv(uid, v);
      return json({ ok: true });
    }

    if (route === "tasks" && req.method === "GET") {
      return json({ tasks: d.tasks, hasPush: d.subs.length > 0 });
    }

    if (route === "tasks" && req.method === "POST") {
      const t = body.task || {};
      const due = Number(t.due);
      if (!t.id || !t.text || !Number.isFinite(due)) return json({ error: "bad task" }, 400);
      const kind = KINDS.includes(t.kind) ? t.kind : "reminder";
      if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t.to || "")) return json({ error: "الإيميل مش صحيح" }, 400);
      if (kind === "whatsapp" && !/^\d{8,15}$/.test(t.to || "")) return json({ error: "رقم الواتساب مش صحيح" }, 400);
      const i = d.tasks.findIndex((x) => x.id === t.id);
      const prev = i >= 0 ? d.tasks[i] : null;
      const status = STATUSES.includes(t.status) ? t.status : "pending";
      const fl = (Array.isArray(t.files) ? t.files : [])
        .filter((f) => f && validId(f.id))
        .slice(0, 10)
        .map((f) => ({ id: f.id, name: str(f.name, 120), type: str(f.type, 100), size: Number(f.size) || 0, voice: !!f.voice }));
      const clean = {
        id: str(t.id, 64),
        kind,
        text: str(t.text, 500),
        to: kind === "reminder" || kind === "family" ? "" : str(t.to, 120),
        repeat: kind === "family" && t.repeat === "yearly" ? "yearly" : "",
        before: kind === "family" && Number(t.before) > 0 ? Math.min(Number(t.before), 10080) : 0,
        preNotified: prev && prev.due === due ? !!prev.preNotified : false,
        toName: str(t.toName, 80),
        subject: kind === "email" ? str(t.subject, 200) : "",
        from: kind === "email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t.from || "") ? str(t.from, 120).toLowerCase() : "",
        fromName: kind === "email" ? str(t.fromName, 80) : "",
        body: kind === "reminder" || kind === "family" ? "" : str(t.body, 5000),
        files: kind === "reminder" || kind === "family" ? [] : fl,
        origin: str(t.origin, 200),
        due,
        status,
        notified: prev && prev.due === due ? !!prev.notified : false,
        lastPush: prev && prev.due === due ? prev.lastPush || 0 : 0,
        pushCount: prev && prev.due === due ? prev.pushCount || 0 : 0,
        created: prev?.created || Date.now(),
        doneAt: status === "pending" ? null : prev?.doneAt || Date.now(),
        result: status === "pending" ? "" : prev?.result || "",
      };
      if (prev) for (const f of taskFiles(prev)) if (!clean.files.some((x) => x.id === f.id)) await deleteFile(uid, f.id);
      if (i >= 0) d.tasks[i] = clean;
      else {
        if (d.tasks.length >= 3000) return json({ error: "too many tasks" }, 400);
        d.tasks.push(clean);
      }
      await saveUser(uid, d);
      return json({ ok: true, task: clean });
    }

    if (route === "status" && req.method === "POST") {
      const t = d.tasks.find((x) => x.id === body.id);
      if (!t) return json({ error: "not found" }, 404);
      if (!STATUSES.includes(body.status)) return json({ error: "bad status" }, 400);
      t.status = body.status;
      t.doneAt = body.status === "pending" ? null : Date.now();
      if (body.snoozeMinutes) {
        t.due = Date.now() + Number(body.snoozeMinutes) * 60000;
        t.status = "pending";
        t.notified = false;
        t.lastPush = 0;
        t.pushCount = 0;
        t.doneAt = null;
        t.result = "";
      }
      await saveUser(uid, d);
      return json({ ok: true, task: t });
    }

    if (route === "delete" && req.method === "POST") {
      const t = d.tasks.find((x) => x.id === body.id);
      if (t) for (const f of taskFiles(t)) await deleteFile(uid, f.id);
      d.tasks = d.tasks.filter((x) => x.id !== body.id);
      await saveUser(uid, d);
      return json({ ok: true });
    }

    if (route === "subscribe" && req.method === "POST") {
      const sub = body.sub;
      if (!sub || !sub.endpoint || !sub.keys) return json({ error: "bad sub" }, 400);
      d.subs = d.subs.filter((s) => s.endpoint !== sub.endpoint);
      d.subs.push(sub);
      d.subs = d.subs.slice(-5);
      await saveUser(uid, d);
      return json({ ok: true });
    }

    if (route === "health" && req.method === "POST") {
      const hb = await store().get("config/hb", { type: "json" }).catch(() => null);
      const h = (await store().get("h/" + uid, { type: "json" }).catch(() => null)) || {};
      return json({ now: Date.now(), hb: hb?.t || 0, subs: d.subs.length, ...h });
    }

    if (route === "test" && req.method === "POST") {
      const r = await pushTo(d, { type: "test", uid, title: "🔔 تجربة التنبيه", body: "التنبيهات شغالة تمام ✅" });
      if (r.changed) await saveUser(uid, d);
      return json({ ok: r.sent > 0, sent: r.sent, emailReady: !!process.env.BREVO_API_KEY });
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: String(e.message || e) }, 500);
  }
};

export const config = { path: "/api/*" };
