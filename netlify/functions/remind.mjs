import { store, loadUser, saveUser, pushTo, sendEmail, deleteFile, taskFiles } from "../../lib/store.mjs";

// Runs every minute: sends reminders, sends scheduled emails, and alerts for WhatsApp messages.
export default async () => {
  const now = Date.now();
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
      if (!due.length) continue;

      const updates = {}; // id -> fields to set
      let subsChanged = false;
      const push = async (payload) => {
        const r = await pushTo(d, payload);
        if (r.changed) subsChanged = true;
        return r.sent > 0;
      };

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
        } else if (kind === "whatsapp") {
          if (!d.subs.length) continue;
          const ok = await push({ type: "whatsapp", id: t.id, uid, title: "💬 ابعت واتساب دلوقتي", body: `${t.toName || t.to}: ${t.body || t.text}`.slice(0, 180) });
          if (ok) updates[t.id] = { notified: true };
        } else {
          if (!d.subs.length) continue;
          const ok = await push({ type: "task", id: t.id, uid, title: "⏰ تذكير بمهمة", body: t.text, due: t.due });
          if (ok) updates[t.id] = { notified: true };
        }
      }

      if (!Object.keys(updates).length && !subsChanged) continue;
      // Re-read just before saving so a task added in the meantime is not lost.
      const fresh = await loadUser(uid);
      for (const t of fresh.tasks) if (updates[t.id]) Object.assign(t, updates[t.id]);
      if (subsChanged) fresh.subs = d.subs;
      await saveUser(uid, fresh);
    } catch (e) {
      console.error("remind error", uid, e);
    }
  }
};

export const config = { schedule: "* * * * *" };
