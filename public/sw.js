const CACHE = "tasks-v9";
const SHELL = ["/", "/index.html", "/parse.js", "/invoices.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("tasks-v") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

// Files shared from WhatsApp / gallery ("Share → المهام") arrive here as a POST.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "POST" || url.pathname !== "/share-target") return;
  e.respondWith((async () => {
    try {
      const fd = await e.request.formData();
      const files = fd.getAll("files").filter((f) => f && f.size);
      const c = await caches.open("shared-in");
      for (const k of await c.keys()) await c.delete(k);
      let i = 0;
      for (const f of files) {
        await c.put(`/shared/${Date.now()}-${i++}`, new Response(f, { headers: { "content-type": f.type || "application/octet-stream", "x-name": encodeURIComponent(f.name || "file") } }));
      }
    } catch (err) { console.warn(err); }
    return Response.redirect("/?shared=1", 303);
  })());
});

// Network first for the app files, so updates show up; cache as fallback when offline.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/") || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html")))
  );
});

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data.json(); } catch { data = { title: "تذكير", body: e.data ? e.data.text() : "" }; }
  const isTask = data.type === "task";
  const isWa = data.type === "whatsapp";
  const opts = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    dir: "rtl",
    lang: "ar",
    tag: data.id || "test",
    renotify: true,
    requireInteraction: true,
    vibrate: [400, 150, 400, 150, 400, 150, 800],
    data,
    actions: isTask
      ? [
          { action: "done", title: "✅ تم" },
          { action: "notdone", title: "❌ لم يتم" },
        ]
      : isWa
      ? [
          { action: "open", title: "📤 ابعت الآن" },
          { action: "done", title: "✅ تم" },
        ]
      : [],
  };
  e.waitUntil(
    self.registration.showNotification(data.title || "تذكير", opts).then(() =>
      self.clients.matchAll({ type: "window" }).then((cs) => cs.forEach((c) => c.postMessage({ type: "pushed", id: data.id })))
    )
  );
});

self.addEventListener("notificationclick", (e) => {
  const n = e.notification;
  const data = n.data || {};
  n.close();
  const tellClients = () =>
    self.clients.matchAll({ type: "window" }).then((cs) => cs.forEach((c) => c.postMessage({ type: "refresh" })));

  if (e.action === "notdone" && data.id) {
    e.waitUntil(
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
        for (const c of cs) if ("focus" in c) { c.postMessage({ type: "open", id: data.id, re: true }); return c.focus(); }
        return self.clients.openWindow("/?task=" + encodeURIComponent(data.id) + "&re=1");
      })
    );
    return;
  }
  if (e.action === "done" && data.id && data.uid) {
    e.waitUntil(
      fetch("/api/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uid: data.uid, id: data.id, status: e.action }),
      })
        .then(tellClients)
        .catch(() => self.clients.openWindow("/?task=" + encodeURIComponent(data.id)))
    );
    return;
  }

  const target = data.id && (data.type === "task" || data.type === "whatsapp" || data.type === "family") ? "/?task=" + encodeURIComponent(data.id) : "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
      for (const c of cs) {
        if ("focus" in c) {
          c.postMessage({ type: "open", id: data.id });
          return c.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

// ---- keep notifications alive: if Chrome renews the push subscription, register the new one right away ----
const META = "meta";
async function getUid() {
  try { const r = await (await caches.open(META)).match("/__uid"); return r ? await r.text() : ""; } catch { return ""; }
}
self.addEventListener("message", (e) => {
  if (e.data?.type === "uid" && e.data.uid) e.waitUntil(caches.open(META).then((c) => c.put("/__uid", new Response(e.data.uid))));
});
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    const uid = await getUid();
    if (!uid) return;
    let sub = e.newSubscription;
    if (!sub) {
      const { publicKey } = await (await fetch("/api/vapid")).json();
      const p = "=".repeat((4 - (publicKey.length % 4)) % 4);
      const raw = atob((publicKey + p).replace(/-/g, "+").replace(/_/g, "/"));
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from([...raw].map((c) => c.charCodeAt(0))) });
    }
    await fetch("/api/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ uid, sub: sub.toJSON() }) });
  })());
});
