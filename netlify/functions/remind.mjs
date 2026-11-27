const REPEAT_MS = 10 * 60000;
const REPEAT_FOR_MS = 24 * 3600000;
import { store, loadUser, saveUser, pushTo, sendEmail, deleteFile, taskFiles, logHealth } from "../../lib/store.mjs";

// Runs every minute: sends reminders, sends scheduled emails, and alerts for WhatsApp messages.
export default async () => {
  const now = Date.now();
  try { await store().setJSON("config/hb", { t: now }); } catch {}
  const { blobs } = await store().list({ prefix: "u/" });
  for (const b of blobs) {
    const uid = b.key.slice(2);
    try {
      const d = await loadUser(uid);

      // once a day per user: delete attachments of tasks finished more than 30 days ago (keeps the free storage small)
      if (new Date(now).getUTCHours() === 0 && new Date(now).getUTCMinutes() === 30) {
        const old = d.tasks.filter((t) => t.status !== "pending" && t.doneAt && now - t.doneAt > 30 * 864e5 && taskFiles(t).length);
        if (old.length) {
          for (const t of old) for (const f of taskFiles(t)) await deleteFile(uid, f.id);
          const fresh = await loadUser(uid);
          for (const t of fresh.tasks) if (old.some((o) => o.id === t.id)) { t.files = []; t.file = null; t.result = (t.result || "") + " · المرفقات اتمسحت بعد 30 يوم"; }
          await saveUser(uid, fresh);
          Object.assign(d, fresh);
        }
      }

      const due = d.tasks.filter((t) => t.status === "pending" && !t.notified && t.due <= now + 15000);
      // family events: an early reminder (e.g. the day before)
      const early = d.tasks.filter((t) => t.kind === "family" && t.before > 0 && !t.preNotified && !t.notified && t.due - t.before * 60000 <= now + 15000 && t.due > now + 15000);
      // repeat: a reminder / WhatsApp task that got no answer (تم / لم يتم) alerts again every 10 minutes, for up to 24 hours
      const again = d.tasks.filter((t) => t.status === "pending" && t.notified && (t.kind === "reminder" || t.kind === "whatsapp" || !t.kind)
        && now - (t.lastPush || t.due) >= REPEAT_MS - 15000 && now - t.due < REPEAT_FOR_MS);
      if (!due.length && !early.length && !again.length) continue;

      const updates = {}; // id -> fields to set
      const origEndpoints = new Set(d.subs.map((x) => x.endpoint));
      let subsChanged = false;
      let lastOk = 0, lastErr = "";
      const push = async (payload) => {
        if (!d.subs.length) { lastErr = "nosubs"; return false; }
        const r = await pushTo(d, payload);
        if (r.changed) subsChanged = true;
        if (r.sent > 0) lastOk = now; else lastErr = d.subs.length ? "failed" : "nosubs";
        return r.sent > 0;
      };
      // nobody to notify: remember it so the app can warn the user
      if (!d.subs.length && [...due, ...again].some((t) => t.kind !== "email")) lastErr = "nosubs";

      for (const t of early) {
        if (!d.subs.length) break;
        const ok = await push({ type: "family", id: t.id, uid, title: "👨‍👩‍👦 بكرة مناسبة عائلية", body: t.text });
        if (ok) updates[t.id] = { preNotified: true };
      }
      for (const t of due) {
        const kind = t.kind || "reminder";
        if (kind === "email") {
          try {
            await sendEmail(uid, t);
            updates[t.id] = { notified: true, status: "done", doneAt: Date.now(), result: "اتبعت ✅" };
            await push({ type: "info", id: t.id, uid, title: "📧 الإيميل اتبعت", body: `إلى ${t.to} — ${t.subject || t.text}` });
          } catch (e) {
            console.error("email error", e);
            updates[t.id] = { notified: true, status: "notdone", doneAt: Date.now(), result: "فشل الإرسال: " + e.message };
            await push({ type: "task", id: t.id, uid, title: "⚠️ الإيميل ما اتبعتش", body: `إلى ${t.to} — ${e.message}`.slice(0, 180) });
          }
        } else if (kind === "family") {
          if (!d.subs.length) continue;
          const ok = await push({ type: "family", id: t.id, uid, title: "👨‍👩‍👦 مناسبة عائلية", body: t.text });
          if (ok) {
            if (t.repeat === "yearly") {
              const n = new Date(t.due);
              do n.setFullYear(n.getFullYear() + 1); while (n.getTime() <= now);
              updates[t.id] = { due: n.getTime(), notified: false, preNotified: false };
            } else updates[t.id] = { notified: true };
          }
        } else if (kind === "whatsapp") {
          if (!d.subs.length) continue;
          const ok = await push({ type: "whatsapp", id: t.id, uid, title: "💬 ابعت واتساب دلوقتي", body: `${t.toName || t.to}: ${t.body || t.text}`.slice(0, 180) });
          if (ok) updates[t.id] = { notified: true, lastPush: now, pushCount: 1 };
        } else {
          if (!d.subs.length) continue;
          const ok = await push({ type: "task", id: t.id, uid, title: "⏰ تذكير بمهمة", body: t.text, due: t.due });
          if (ok) updates[t.id] = { notified: true, lastPush: now, pushCount: 1 };
        }
      }
      for (const t of again) {
        if (!d.subs.length) break;
        const n = (t.pushCount || 1) + 1;
        const late = Math.round((now - t.due) / 60000);
        const ok = t.kind === "whatsapp"
          ? await push({ type: "whatsapp", id: t.id, uid, title: `🔁 لسه ما بعتش الواتساب (من ${late} دقيقة)`, body: `${t.toName || t.to}: ${t.body || t.text}`.slice(0, 180) })
          : await push({ type: "task", id: t.id, uid, title: `🔁 تذكير تاني — من ${late} دقيقة`, body: t.text, due: t.due });
        if (ok) updates[t.id] = { lastPush: now, pushCount: n };
      }

      if (lastOk) await logHealth(uid, { lastOk, lastErr: "" });
      else if (lastErr) await logHealth(uid, { lastErr, lastErrAt: now });
      if (!Object.keys(updates).length && !subsChanged) continue;
      // Re-read just before saving so a task added in the meantime is not lost.
      const fresh = await loadUser(uid);
      for (const t of fresh.tasks) if (updates[t.id]) Object.assign(t, updates[t.id]);
      if (subsChanged) {
        const alive = new Set(d.subs.map((x) => x.endpoint));
        fresh.subs = fresh.subs.filter((x) => alive.has(x.endpoint) || !origEndpoints.has(x.endpoint));
      }
      await saveUser(uid, fresh);
    } catch (e) {
      console.error("remind error", uid, e);
    }
  }
};

export const config = { schedule: "* * * * *" };
