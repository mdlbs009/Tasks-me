// ===== الفواتير =====
(() => {
  const A = window.APP; // shared helpers from the main script
  const $ = (id) => document.getElementById(id);
  const { esc, toast } = A;
  let invoices = A.LS.get("inv_cache", []);
  let aliases = {};
  let aiReady = null;
  const group = "buyer"; // the table is always by MY companies; vendors are just a field
  // one company only (set once, can be renamed)
  let companies = A.LS.get("inv_cos", []).slice(0, 1);
  const myCo = () => companies[0] || "";
  let openCo = null;   // company currently opened
  let monthF = "";
  let onlyNoInv = false;

  const money = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const dateAr = (d) => (d ? new Intl.DateTimeFormat("ar-EG", { day: "numeric", month: "short", year: "numeric" }).format(new Date(d + "T12:00:00")) : "بدون تاريخ");
  const monthAr = (m) => new Intl.DateTimeFormat("ar-EG", { month: "long", year: "numeric" }).format(new Date(m + "-15T12:00:00"));
  const NONAME = "بدون اسم";

  // ---- company name matching (so "Structure Concept LLC" and "ستركتشر كونسبت" end up together after one correction) ----
  const STOP = /\b(l\.?l\.?c|llc|co|company|est|establishment|trading|contracting|general|maintenance|gen|maint|cont|sole|proprietorship|fze|fzc|fz|ltd|limited|and|the)\b|ذ\.?\s?م\.?\s?م|ش\.?\s?ذ\.?\s?م\.?\s?م|مؤسسه|شركه|للمقاولات|المقاولات|مقاولات|والصيانه|الصيانه|صيانه|العامه|عامه|للتجاره|التجاره|تجاره|ذات مسؤوليه محدوده|الشخص الواحد/g;
  function normCo(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[ً-ْـ]/g, "")
      .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
      .replace(STOP, " ")
      .replace(/[^a-z0-9؀-ۿ]+/g, "");
  }
  function names(field) { return [...new Set([...(field === "buyer" ? companies : []), ...invoices.map((x) => x[field]).filter(Boolean)])]; }
  function matchCo(raw, field) {
    if (!raw) return "";
    if (aliases[raw]) return aliases[raw];
    const n = normCo(raw);
    if (!n) return raw;
    for (const [from, to] of Object.entries(aliases)) if (normCo(from) === n) return to;
    const list = names(field);
    let hit = list.find((c) => normCo(c) === n);
    if (!hit && n.length >= 4) hit = list.find((c) => { const m = normCo(c); return m.length >= 4 && (m.includes(n) || n.includes(m)); });
    return hit || raw.trim();
  }

  // ---- data ----
  async function load() {
    try {
      const r = await fetch(`${A.API}/inv/list?uid=${encodeURIComponent(A.uid())}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      invoices = j.invoices || []; aliases = j.aliases || {}; aiReady = j.aiReady;
      if (Array.isArray(j.companies)) companies = j.companies.slice(0, 1);
      A.LS.set("inv_cache", invoices); A.LS.set("inv_cos", companies);
    } catch (e) { console.warn(e); }
    render();
  }

  // ---- list of companies ----
  let mode = "cos", openCtr = null, ctrSite = "";
  const isPay = (x) => x.kind === "pay" || (!x.kind && x.noInvoice);
  document.querySelectorAll("#invModeTabs .tab").forEach((b) => (b.onclick = () => { mode = b.dataset.m; openCtr = null; ctrSite = ""; render(); window.scrollTo({ top: $("invModeTabs").offsetTop - 10 }); }));
  function exportCsv(list, fname) {
    list = list.slice().sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const head = ["التاريخ", "الحالة", "رقم الفاتورة", "الشركة", "المقاول / المورد", "الموقع", "الوصف", "الضريبة", "المبلغ", "ملاحظات"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = list.map((x) => [x.date, x.noInvoice ? "بدون فاتورة" : "فاتورة", x.number, x.buyer, x.vendor, x.site, x.summary || x.said, x.vat ?? "", x.total ?? "", x.notes].map(q).join(","));
    rows.push(["", "", "", "", "", "", "الإجمالي", list.reduce((s, x) => s + (x.vat || 0), 0).toFixed(2), list.reduce((s, x) => s + (x.total || 0), 0).toFixed(2), ""].map(q).join(","));
    const blob = new Blob(["\uFEFF" + head.map(q).join(",") + "\n" + rows.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = fname + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    toast("⬇️ اتحمّل ملف Excel");
  }
  function renderCtr() {
    const all = invoices.filter(isPay);
    const qRaw = $("ctrSearch").value.trim(), q = normCo(qRaw);
    if (openCtr != null) return renderCtrDetail(all);
    $("ctrDetail").style.display = "none"; $("ctrList").style.display = ""; $("ctrStats").style.display = "";
    const map = new Map();
    for (const x of all) {
      const k = x.vendor || NONAME;
      if (!map.has(k)) map.set(k, { name: k, n: 0, total: 0, last: "", ni: 0, sites: new Set() });
      const g = map.get(k); g.n++; g.total += x.total || 0; if (x.noInvoice) g.ni++; if (x.site) g.sites.add(x.site); if ((x.date || "") > g.last) g.last = x.date || "";
    }
    let list = [...map.values()];
    if (qRaw) list = list.filter((g) => normCo(g.name).includes(q) || g.name.includes(qRaw) || [...g.sites].some((s) => s.includes(qRaw)));
    list.sort((a, b) => b.total - a.total);
    const sum = all.reduce((s, x) => s + (x.total || 0), 0);
    $("ctrStats").innerHTML = `<div><b dir="ltr">${money(sum)}</b><span>إجمالي المسلَّم (درهم)</span></div><div><b>${map.size}</b><span>مقاول / مورد</span></div>`;
    $("ctrList").innerHTML = list.length ? list.map((g) => `<button class="coCard ctr" data-v="${esc(g.name)}">
        <div class="coName">👷 ${esc(g.name)}</div>
        <div class="coStats"><b dir="ltr">${money(g.total)}</b> درهم</div>
        <div class="coLast">${g.n} تسليم${g.sites.size ? ` · ${g.sites.size} موقع` : ""}${g.last ? " · آخر مرة " + dateAr(g.last) : ""}</div>
        ${g.ni ? `<div class="coLast" style="color:#8A4B00">⚠️ ${g.ni} بدون فاتورة</div>` : ""}
      </button>`).join("") : `<div class="empty">${all.length ? "مفيش نتيجة للبحث" : "لسه مفيش تسليمات 👷<br>دوس 🎙️ تسليم جديد وقول مثلاً:<br>تم تسليم 10,000 درهم لمقاول الكهرباء فيلا سعيد جابر"}</div>`;
  }
  $("ctrList").addEventListener("click", (e) => { const b = e.target.closest(".coCard"); if (!b) return; openCtr = b.dataset.v; ctrSite = ""; render(); window.scrollTo({ top: $("invModeTabs").offsetTop - 10 }); });
  function renderCtrDetail(all) {
    $("ctrList").style.display = "none"; $("ctrStats").style.display = "none"; $("ctrDetail").style.display = "";
    const mine = all.filter((x) => (x.vendor || NONAME) === openCtr);
    const sites = new Map();
    for (const x of mine) { const k = x.site || "بدون موقع"; sites.set(k, (sites.get(k) || 0) + (x.total || 0)); }
    if (ctrSite && !sites.has(ctrSite)) ctrSite = "";
    $("ctrSites").innerHTML = sites.size > 1 || (sites.size === 1 && !sites.has("بدون موقع"))
      ? `<button class="${ctrSite ? "" : "on"}" data-s="">الكل</button>` + [...sites.entries()].map(([k, v]) => `<button class="${ctrSite === k ? "on" : ""}" data-s="${esc(k)}">📍 ${esc(k)} <small dir="ltr">${money(v)}</small></button>`).join("")
      : "";
    const qRaw = $("ctrSearch").value.trim();
    let list = mine.filter((x) => !ctrSite || (x.site || "بدون موقع") === ctrSite);
    if (qRaw) list = list.filter((x) => [x.site, x.buyer, x.said, x.notes, String(x.total ?? "")].some((v) => (v || "").includes(qRaw)));
    list.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created);
    const total = list.reduce((s, x) => s + (x.total || 0), 0);
    const ni = list.filter((x) => x.noInvoice);
    $("ctrName").textContent = "👷 " + openCtr;
    $("ctrDStats").innerHTML = `<div><b dir="ltr">${money(total)}</b><span>إجمالي اللي استلمه</span></div><div><b>${list.length}</b><span>مرة تسليم</span></div><div><b dir="ltr" style="color:#8A4B00">${money(ni.reduce((s, x) => s + (x.total || 0), 0))}</b><span>بدون فاتورة (${ni.length})</span></div><div><b>${new Set(list.map((x) => x.site).filter(Boolean)).size}</b><span>موقع</span></div>`;
    $("ctrRows").innerHTML = list.length ? list.map((x) => `<button class="invRow" data-id="${esc(x.id)}">
        <div class="invMain"><div class="invWho">${dateAr(x.date)}${x.noInvoice ? `<span class="badge">بدون فاتورة</span>` : `<span class="badge" style="background:#E8F6EE;color:var(--green)">فاتورة ✓</span>`}</div>
        <div class="invSub">${x.site ? "📍 " + esc(x.site) + " · " : ""}${x.buyer ? "🏢 " + esc(x.buyer) : ""}</div>
        ${x.said || x.summary ? `<div class="invSub">${esc(x.summary || x.said)}</div>` : ""}</div>
        <div class="invAmt" dir="ltr">${money(x.total)}</div></button>`).join("") : `<div class="empty">مفيش تسليمات</div>`;
  }
  $("ctrSites").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; ctrSite = b.dataset.s; renderCtrDetail(invoices.filter(isPay)); });
  $("ctrRows").addEventListener("click", (e) => { const b = e.target.closest(".invRow"); if (!b) return; const x = invoices.find((y) => y.id === b.dataset.id); if (x) openSheet(x, null); });
  $("ctrBack").onclick = () => { openCtr = null; render(); };
  $("ctrSearch").addEventListener("input", render);
  $("ctrPay").onclick = () => newPayment("", openCtr === NONAME ? "" : openCtr);
  $("ctrPayNew").onclick = () => newPayment("");
  $("ctrExport").onclick = () => exportCsv(invoices.filter(isPay).filter((x) => (x.vendor || NONAME) === openCtr && (!ctrSite || (x.site || "بدون موقع") === ctrSite)), `تسليمات-${openCtr}${ctrSite ? "-" + ctrSite : ""}`);

  function render() {
    document.querySelectorAll("#invModeTabs .tab").forEach((b) => b.classList.toggle("on", b.dataset.m === mode));
    $("cosWrap").style.display = mode === "cos" ? "" : "none";
    $("ctrWrap").style.display = mode === "ctr" ? "" : "none";
    if (mode === "ctr") { $("invAiNote").style.display = aiReady === false ? "" : "none"; return renderCtr(); }
    $("invAiNote").style.display = aiReady === false ? "" : "none";
    if (!myCo()) { $("invDetail").style.display = "none"; $("invNoCo").style.display = ""; if ($("viewInv").style.display !== "none") askCompany(true); return; }
    $("invNoCo").style.display = "none";
    openCo = myCo();
    renderDetail();
  }

  // ---- one company ----
  function inCo(x) { return true; } // everything belongs to the one company
  function renderDetail() {
    $("invDetail").style.display = "";
    const all = invoices.filter(inCo);
    const months = [...new Set(all.map((x) => (x.date || "").slice(0, 7)).filter(Boolean))].sort().reverse();
    $("invMonth").innerHTML = `<option value="">كل الشهور</option>` + months.map((m) => `<option value="${m}" ${m === monthF ? "selected" : ""}>${monthAr(m)}</option>`).join("");
    const qRaw = $("invSearch").value.trim();
    let list = all.filter((x) => !monthF || (x.date || "").startsWith(monthF));
    const niAll = list.filter((x) => x.noInvoice);
    $("invNoInvFilter").innerHTML = niAll.length ? `<button class="${onlyNoInv ? "on" : ""}" id="niBtn">⚠️ بدون فاتورة بس (${niAll.length})</button>` : "";
    if (niAll.length) $("niBtn").onclick = () => { onlyNoInv = !onlyNoInv; renderDetail(); };
    else onlyNoInv = false;
    if (onlyNoInv) list = niAll.slice();
    if (qRaw) list = list.filter((x) => [x.number, x.vendor, x.buyer, x.site, x.summary, x.notes, String(x.total ?? "")].some((v) => (v || "").includes(qRaw)));
    list.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created);
    const total = list.reduce((s, x) => s + (x.total || 0), 0), vat = list.reduce((s, x) => s + (x.vat || 0), 0);
    $("invCoName").textContent = "🏢 " + myCo();
    const niSum = list.filter((x) => x.noInvoice).reduce((s, x) => s + (x.total || 0), 0);
    $("invCoStats").innerHTML = `<div><b>${list.length}</b><span>فاتورة ودفعة</span></div><div><b dir="ltr">${money(total)}</b><span>الإجمالي (درهم)</span></div><div><b dir="ltr">${money(vat)}</b><span>الضريبة</span></div><div><b dir="ltr" style="color:#8A4B00">${money(niSum)}</b><span>بدون فاتورة</span></div>`;
    const other = group === "buyer" ? "vendor" : "buyer";
    $("invList").innerHTML = list.length ? list.map((x) => `<button class="invRow" data-id="${esc(x.id)}">
        <div class="invMain"><div class="invWho">${isPay(x) ? "👷" : "🏪"} ${esc(x[other] || "مورد غير معروف")}${x.noInvoice ? `<span class="badge">بدون فاتورة</span>` : ""}</div>
        <div class="invSub">${x.fileType === "application/pdf" ? "📄 " : ""}${dateAr(x.date)}${x.number ? " · رقم " + esc(x.number) : ""}${x.site ? " · 📍" + esc(x.site) : ""}</div>
        ${x.summary ? `<div class="invSub">${esc(x.summary)}</div>` : ""}</div>
        <div class="invAmt" dir="ltr">${money(x.total)}</div></button>`).join("") : `<div class="empty">${invoices.length ? "مفيش فواتير هنا" : "لسه مفيش فواتير 🧾<br>صوّر أول فاتورة أو سجّل دفعة"}</div>`;
  }
  $("invMonth").onchange = () => { monthF = $("invMonth").value; renderDetail(); };
  $("invList").addEventListener("click", (e) => { const b = e.target.closest(".invRow"); if (!b) return; const x = invoices.find((y) => y.id === b.dataset.id); if (x) openSheet(x, null); });
  $("invRename").onclick = () => askCompany(false);
  $("invExport").onclick = () => exportCsv(invoices.filter(inCo).filter((x) => !monthF || (x.date || "").startsWith(monthF)), `فواتير-${openCo}${monthF ? "-" + monthF : ""}`);

  // ---- "اسم شركتك إيه؟" (asked once, editable later) ----
  function askCompany(first) {
    if ($("cosBg").classList.contains("show")) return;
    $("cosTitle").textContent = first ? "🏢 اسم شركتك إيه؟" : "✏️ تعديل اسم الشركة";
    $("cosDesc").textContent = first ? "اكتبه مرة واحدة وهيتثبّت — كل الفواتير والدفعات هتتسجل تحته. تقدر تعدّله بعدين." : "الاسم الجديد هيتغيّر في كل الفواتير اللي فاتت كمان.";
    $("cosIn").value = myCo();
    $("cosCancel").style.display = first ? "none" : "";
    $("cosBg").classList.add("show");
    setTimeout(() => $("cosIn").focus(), 150);
  }
  $("invCos").onclick = () => askCompany(!myCo());
  $("cosCancel").onclick = () => $("cosBg").classList.remove("show");
  $("cosIn").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("cosSave").click(); } });
  $("cosSave").onclick = async () => {
    const to = $("cosIn").value.trim();
    if (!to) { toast("اكتب اسم الشركة"); return; }
    const from = myCo();
    try {
      if (from && from !== to) {
        await A.post("/inv/rename", { field: "buyer", from, to });
        invoices.forEach((x) => { if ((x.buyer || "") === from) x.buyer = to; });
      }
      const j = await A.post("/inv/companies", { companies: [to] });
      companies = (j.companies || [to]).slice(0, 1); A.LS.set("inv_cos", companies); A.LS.set("inv_cache", invoices);
      $("cosBg").classList.remove("show"); render();
      toast(from && from !== to ? "✅ اتغيّر الاسم" : "✅ اتثبّتت: " + to);
    } catch (e) { toast("⚠️ " + e.message); }
  };
  $("invSearch").addEventListener("input", render);

  // ---- capture → shrink → AI read → review ----
  async function shrink(file) {
    const bmp = await createImageBitmap(file).catch(() => null);
    let w, h, src;
    if (bmp) { w = bmp.width; h = bmp.height; src = bmp; }
    else {
      src = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = URL.createObjectURL(file); });
      w = src.naturalWidth; h = src.naturalHeight;
    }
    const k = Math.min(1, 1800 / Math.max(w, h));
    const c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.82));
    const b64 = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.readAsDataURL(blob); });
    return { blob, b64 };
  }
  let busy = false;
  const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name || "");
  async function scanFile(file, tag = "") {
    if (isPdf(file)) {
      if (file.size > 20 * 1024 * 1024) throw new Error("الـ PDF أكبر من 20 ميجا");
      $("invQueue").innerHTML = `<div class="qItem">⏫ برفع الـ PDF${tag}…</div>`;
      const meta = await A.uploadFile(new File([file], file.name || "invoice.pdf", { type: "application/pdf" }), false);
      $("invQueue").innerHTML = `<div class="qItem">⏳ بقرأ الفاتورة${tag}…</div>`;
      let j;
      try { j = await A.post("/inv/scan", { fileId: meta.id }); } catch (e) { j = { ok: true, file: meta, ai: false, error: e.message }; }
      return { j, blob: file, pdf: true };
    }
    $("invQueue").innerHTML = `<div class="qItem">⏳ بقرأ الفاتورة${tag}…</div>`;
    const r = await shrink(file);
    let j;
    try { j = await A.post("/inv/scan", { image: r.b64, mime: "image/jpeg" }); }
    catch (e) { j = await A.post("/inv/scan", { image: r.b64, mime: "image/jpeg", skipAi: true }); j.error = j.error || e.message; }
    return { j, blob: r.blob, pdf: false };
  }
  async function handleFiles(fileList, forceBuyer) {
    const all = [...fileList];
    const files = all.filter((f) => f.type.startsWith("image/") || isPdf(f));
    if (all.length > files.length) toast("فيه ملفات اتسابت — البرنامج بياخد صور وPDF بس", 3500);
    if (!files.length) return;
    if (busy) { toast("استنى لما الفاتورة اللي قبلها تخلص"); return; }
    busy = true;
    for (let i = 0; i < files.length; i++) {
      const tag = files.length > 1 ? ` (${i + 1}/${files.length})` : "";
      $("invQueue").innerHTML = `<div class="qItem">⏳ بقرأ الفاتورة${tag}…</div>`;
      try {
        const { j, blob, pdf } = await scanFile(files[i], tag);
        $("invQueue").innerHTML = "";
        const f = j.fields || {};
        const draft = {
          id: "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          fileId: j.file?.id || "",
          fileType: pdf ? "application/pdf" : "image/jpeg", kind: "inv",
          buyer: myCo(), vendor: matchCo(f.vendor, "vendor"),
          date: /^\d{4}-\d{2}-\d{2}$/.test(f.date || "") ? f.date : "",
          number: f.number || "", total: f.total ?? "", vat: f.vat ?? "", currency: f.currency || "AED",
          summary: f.summary || "", site: "", notes: "", created: Date.now(),
          _read: { buyer: f.buyer || "", vendor: f.vendor || "" },
        };
        if (!j.ai) toast(j.error === "no-key" ? "القراءة التلقائية مش متفعّلة — املا البيانات بإيدك" : "ما قدرتش أقرأها لوحدي — املا البيانات بإيدك", 3500);
        await openSheet(draft, blob, tag);
      } catch (e) {
        $("invQueue").innerHTML = `<div class="qItem err">⚠️ الفاتورة${tag} ما اترفعتش: ${esc(e.message)}</div>`;
      }
    }
    busy = false;
  }
  $("invCoCam").addEventListener("change", (e) => { handleFiles(e.target.files, myCo()); e.target.value = ""; });
  $("invCam").addEventListener("change", (e) => { handleFiles(e.target.files); e.target.value = ""; });
  $("invGal").addEventListener("change", (e) => { handleFiles(e.target.files); e.target.value = ""; });

  // ---- payments without an invoice (said by voice) ----
  const WORDS = { "واحد": 1, "اتنين": 2, "اثنين": 2, "تلات": 3, "ثلاث": 3, "تلاته": 3, "ثلاثه": 3, "اربع": 4, "اربعه": 4, "خمس": 5, "خمسه": 5, "ست": 6, "سته": 6, "سبع": 7, "سبعه": 7, "تمن": 8, "تمانيه": 8, "ثمانيه": 8, "تسع": 9, "تسعه": 9, "عشر": 10, "عشره": 10 };
  const STOPW = "فيلا|فيله|موقع|مشروع|بدون|من غير|كاش|نقدا|نقدي|يوم|امبارح|النهارده|عن طريق|تحت حساب|درهم|شركه|حساب";
  // finds a known name inside the sentence (longest wins)
  function knownIn(t, list) {
    const n = normCo(t);
    return list.filter((c) => { const m = normCo(c); return m.length >= 4 && n.includes(m); }).sort((a, b) => normCo(b).length - normCo(a).length)[0] || "";
  }
  function parsePay(text) {
    const orig = String(text || "");
    const t = orig
      .replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/٬/g, ",").replace(/٫/g, ".")
      .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
    // amount: the number next to "درهم", otherwise the biggest number
    let total = null, end = -1, m;
    const nums = [...t.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(الاف|الف|ك)?(?=\s|$)/g)].map((mm) => ({ v: parseFloat(mm[1].replace(/,/g, "")) * (mm[2] ? 1000 : 1), i: mm.index, e: mm.index + mm[0].length }));
    const withDh = nums.find((n) => /^\s*(درهم|دراهم|aed)/i.test(t.slice(n.e)));
    const best = withDh || nums.filter((n) => n.v >= 50).sort((a, b) => b.v - a.v)[0];
    if (best) { total = best.v; end = best.e; }
    else if ((m = t.match(/(\S+)\s+(الاف|الف)(?=\s|$)/)) && WORDS[m[1]]) { total = WORDS[m[1]] * 1000; end = m.index + m[0].length; }
    else if ((m = t.match(/(?:^|\s)(الفين|الف)(?=\s|$)/))) { total = m[1] === "الفين" ? 2000 : 1000; end = m.index + m[0].length; }
    // known names first
    const buyer = knownIn(t, companies);
    let vendor = knownIn(t, vendorNames());
    let site = knownIn(t, siteNames());
    // new site: "فيلا ..." / "موقع ..." / "مشروع ..."
    if (!site && (m = t.match(new RegExp("(?:^|\\s)(?:في\\s+|ل)?((?:فيلا|فيله|موقع|مشروع)(?:\\s+(?!مقاول|لمقاول|للمقاول|المقاول|" + STOPW + ")[^\\s\\d]+){1,3})")))) {
      const i = t.indexOf(m[1], m.index);
      site = orig.slice(i, i + m[1].length).trim();
    }
    // new contractor: "مقاول ..." / "نجار" ... or the words right after the amount
    if (!vendor) {
      const rx = new RegExp("(?:^|\\s)(لل|ل)?((?:ال)?(?:مقاول|نجار|حداد|سباك|كهربائي|نقاش|مبلط|عامل|عمال|مورد)(?:\\s+(?!" + STOPW + ")[^\\s\\d]+){0,3})");
      if ((m = t.match(rx))) {
        const i = m.index + m[0].indexOf(m[2]);
        vendor = (m[1] === "لل" ? "ال" : "") + orig.slice(i + (m[1] === "لل" ? 0 : 0), i + m[2].length).trim();
        if (m[1] === "لل") vendor = "ال" + orig.slice(i, i + m[2].length).trim().replace(/^ال/, "");
      } else if (end >= 0) {
        let pos = end;
        const skip = (re) => { const mm = t.slice(pos).match(re); if (mm) pos += mm[0].length; };
        skip(/^\s*(?:(?:درهم|دراهم|درهما|aed)\s*)?/i);
        skip(/^(?:الي\s+|لـ\s*)/);
        let prefix = "";
        if (/^لل/.test(t.slice(pos))) { prefix = "ال"; pos += 2; } else if (/^ل(?=\S)/.test(t.slice(pos))) pos += 1;
        const rest = t.slice(pos);
        const stop = rest.search(new RegExp("\\s+(?:" + STOPW + ")(?=\\s|$)"));
        vendor = (prefix + orig.slice(pos, stop >= 0 ? pos + stop : undefined)).replace(/[.،,]+\s*$/, "").trim();
      }
      if (vendor && site && vendor.includes(site)) vendor = vendor.replace(site, "").trim();
      const hit = findName(vendor, vendorNames());
      if (hit) vendor = hit;
    }
    if (site) { const hs = findName(site, siteNames()); if (hs) site = hs; }
    const d = new Date();
    if (/امبارح|امس/.test(t)) d.setDate(d.getDate() - 1);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { total, vendor, site, buyer, date };
  }
  A.parsePay = parsePay;
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  function newPayment(company, vendor) {
    openSheet({ id: "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind: "pay", fileId: "", buyer: myCo(), vendor: vendor || "", date: todayIso(), number: "", total: "", vat: "", site: "", summary: "", notes: "", said: "", noInvoice: true, created: Date.now(), _pay: true });
  }
  $("invPay").onclick = () => newPayment("");
  $("invPayCo").onclick = () => newPayment(myCo());
  $("s_said").addEventListener("input", () => {
    const p = parsePay($("s_said").value);
    if (p.total != null) $("s_total").value = p.total;
    if (p.vendor) $("s_vendor").value = p.vendor;
    if (p.site) $("s_site").value = p.site;
    if (p.date) $("s_date").value = p.date;
    fillPicks();
  });
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let sRec = null;
  $("sMic").onclick = () => {
    if (!SR) { $("s_said").focus(); toast("دوس على 🎤 اللي في الكيبورد واتكلم"); return; }
    if (sRec) { sRec.stop(); return; }
    sRec = new SR(); sRec.lang = "ar-EG"; sRec.interimResults = true;
    const base = $("s_said").value.trim();
    let fin = "";
    sRec.onresult = (e) => { let im = ""; for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) fin += e.results[i][0].transcript + " "; else im += e.results[i][0].transcript; } $("s_said").value = ((base ? base + " " : "") + fin + im).trim(); $("s_said").dispatchEvent(new Event("input")); };
    sRec.onerror = (e) => { if (e.error === "not-allowed") toast("اسمح للبرنامج يستخدم الميكروفون"); };
    sRec.onend = () => { sRec = null; $("sMic").classList.remove("on"); $("sMic").textContent = "🎙️"; };
    try { sRec.start(); $("sMic").classList.add("on"); $("sMic").textContent = "⏹"; } catch { sRec = null; }
  };
  // attach the real invoice to a payment that had none
  $("sAttach").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = ""; if (!f || !sheetInv) return;
    const x = sheetInv;
    try {
      const { j, blob, pdf } = await scanFile(f);
      $("invQueue").innerHTML = "";
      if (sheetInv !== x) return;
      const r = j.fields || {};
      if (x.fileId && x._attachedNow) A.post("/inv/delete", { id: "none", fileId: x.fileId }).catch(() => {});
      Object.assign(x, { fileId: j.file?.id || "", fileType: pdf ? "application/pdf" : "image/jpeg", noInvoice: false, _attachedNow: true });
      if (!$("s_number").value && r.number) $("s_number").value = r.number;
      if (!$("s_vat").value && r.vat != null) $("s_vat").value = r.vat;
      if (!$("s_vendor").value && r.vendor) $("s_vendor").value = matchCo(r.vendor, "vendor");
      if (!$("s_total").value && r.total != null) $("s_total").value = r.total;
      fillPicks();
      showFileIn(x, blob);
      $("sNoInv").style.display = "none";
      $("sTitle").textContent = "🧾 الدفعة بقى ليها فاتورة";
      let msg = "📎 الفاتورة اتربطت — دوس حفظ";
      if (r.total != null && $("s_total").value && Math.abs(Number(r.total) - Number($("s_total").value)) > 1) msg += ` · ⚠️ مبلغ الفاتورة ${money(r.total)}`;
      toast(msg, 4500);
    } catch (err) { $("invQueue").innerHTML = ""; toast("⚠️ " + err.message); }
  });
  // a new invoice that matches an earlier payment without invoice (same company, same amount)
  function suggestLink(x) {
    $("sLink").style.display = "none";
    const amt = Number(x.total);
    if (!x._read || !x.buyer || !Number.isFinite(amt) || !amt) return;
    const c = invoices.filter((y) => y.noInvoice && y.buyer === x.buyer && Math.abs((y.total || 0) - amt) <= 1).slice(0, 3);
    if (!c.length) return;
    $("sLink").innerHTML = `🔗 فيه دفعة بدون فاتورة بنفس المبلغ في ${esc(x.buyer)}:` + c.map((y, i) => `<button data-i="${i}">اربطها بـ: ${esc(y.vendor || "دفعة")} · ${money(y.total)} · ${dateAr(y.date)}</button>`).join("");
    $("sLink").style.display = "";
    $("sLink").onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      const y = c[+b.dataset.i];
      const merged = { ...y, fileId: x.fileId, fileType: x.fileType, noInvoice: false, number: x.number || y.number, vat: x.vat !== "" && x.vat != null ? x.vat : y.vat, vendor: y.vendor || x.vendor, date: y.date || x.date, summary: y.summary || x.summary, _read: x._read, _linked: true };
      sheetInv = merged;
      for (const k of ["buyer", "vendor", "date", "number", "total", "vat", "site", "summary", "notes"]) $("s_" + k).value = merged[k] ?? "";
      fillPicks();
      $("sLink").style.display = "none";
      $("sTitle").textContent = "🔗 فاتورة لدفعة سابقة";
      toast("اتربطت — دوس حفظ وكلمة (بدون فاتورة) هتتشال", 4000);
    };
  }

  // ---- dropdowns: my companies / contractors & suppliers (most used first) ----
  const NEWV = "__new";
  function vendorNames() {
    const c = new Map();
    for (const x of invoices) if (x.vendor) c.set(x.vendor, (c.get(x.vendor) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  }
  function siteNames() { return [...new Set(invoices.map((y) => y.site).filter(Boolean))]; }
  function findName(raw, list) {
    if (!raw) return "";
    const n = normCo(raw);
    let h = list.find((c) => c === raw.trim()) || (n && list.find((c) => normCo(c) === n));
    if (!h && n.length >= 5) h = list.find((c) => { const m = normCo(c); return m.length >= 5 && (m.includes(n) || n.includes(m)); });
    return h || "";
  }
  A.findName = findName;
  function fillPick(f) {
    const sel = $("s_" + f + "Sel"), inp = $("s_" + f);
    const list = f === "buyer" ? companies : vendorNames();
    const isPay = sheetInv && (sheetInv.kind === "pay" || sheetInv.noInvoice);
    const cur = inp.value.trim();
    const hit = findName(cur, list);
    sel.innerHTML = `<option value="">${f === "buyer" ? "— اختار الشركة —" : isPay ? "— اختار المقاول —" : "— اختار المورد —"}</option>` +
      list.map((n) => `<option>${esc(n)}</option>`).join("") +
      `<option value="${NEWV}">➕ ${f === "buyer" ? "شركة جديدة" : "اسم جديد"}</option>`;
    if (!cur) { sel.value = ""; inp.style.display = "none"; }
    else if (hit) { sel.value = hit; inp.value = hit; inp.style.display = "none"; }
    else { sel.value = NEWV; inp.style.display = ""; }
  }
  function fillPicks() { fillPick("buyer"); fillPick("vendor"); }
  for (const f of ["buyer", "vendor"]) {
    $("s_" + f + "Sel").addEventListener("change", () => {
      const sel = $("s_" + f + "Sel"), inp = $("s_" + f);
      if (sel.value === NEWV) { inp.value = ""; inp.style.display = ""; inp.focus(); }
      else { inp.value = sel.value; inp.style.display = "none"; }
    });
    // a typed name that already exists gets picked instead of creating a near-duplicate
    $("s_" + f).addEventListener("change", () => fillPick(f));
  }
  // say the contractor's name → picked from the list
  let vRec = null;
  $("vMic").onclick = () => {
    const SRc = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SRc) {
      $("s_vendorSel").value = NEWV; $("s_vendor").value = ""; $("s_vendor").style.display = ""; $("s_vendor").focus();
      toast("قول الاسم بمايك الكيبورد 🎤 — ولو موجود هيتختار لوحده", 3500); return;
    }
    if (vRec) { vRec.stop(); return; }
    vRec = new SRc(); vRec.lang = "ar-EG"; vRec.interimResults = false;
    vRec.onresult = (e) => {
      const said = e.results[0][0].transcript.trim();
      const hit = findName(said, vendorNames());
      $("s_vendor").value = hit || said; fillPick("vendor");
      toast(hit ? "✅ " + hit : "➕ اسم جديد: " + said);
    };
    vRec.onerror = (e) => { if (e.error === "not-allowed") toast("اسمح للبرنامج يستخدم الميكروفون"); };
    vRec.onend = () => { vRec = null; $("vMic").classList.remove("on"); };
    try { vRec.start(); $("vMic").classList.add("on"); } catch { vRec = null; }
  };

  // ---- review / edit sheet ----
  let sheetDone = null, sheetInv = null, imgUrl = null, confirmNoCo = false;
  function openSheet(x, blob, tag = "") {
    sheetInv = x; confirmNoCo = false;
    const pay = !!x._pay;
    $("sTitle").textContent = (pay ? "🎙️ دفعة بدون فاتورة" : x._read ? "🧾 راجع الفاتورة" : x.noInvoice ? "💵 دفعة" : "🧾 الفاتورة") + tag;
    $("sDelete").style.display = x._read || pay ? "none" : "";
    $("sSayWrap").style.display = pay ? "" : "none";
    $("s_said").value = x.said || "";
    $("sNoInv").style.display = x.noInvoice ? "" : "none";
    $("sVendorLbl").textContent = x.kind === "pay" || x.noInvoice ? "👷 اتسلّمت لمين (المقاول / المورد)" : "🏪 المورد (اللي باع)";
    $("sTotalLbl").textContent = x.noInvoice ? "المبلغ (درهم)" : "الإجمالي (درهم)";
    for (const k of ["buyer", "vendor", "date", "number", "total", "vat", "site", "summary", "notes"]) $("s_" + k).value = x[k] ?? "";
    fillPicks();
    $("siteList").innerHTML = siteNames().map((n) => `<option value="${esc(n)}">`).join("");
    $("sReadNote").textContent = x._read && (x._read.buyer || x._read.vendor) ? `🤖 اتقرت لوحدها — راجع الاسم والمبلغ قبل الحفظ` : "";
    showFileIn(x, blob);
    suggestLink(x);
    $("sheetBg").classList.add("show");
    $("sheetBg").scrollTop = 0;
    if (pay) setTimeout(() => $("s_said").focus(), 150);
    return new Promise((ok) => (sheetDone = ok));
  }
  function showFileIn(x, blob) {
    if (imgUrl) { URL.revokeObjectURL(imgUrl); imgUrl = null; }
    $("sImg").removeAttribute("src"); $("sImg").style.display = "none"; $("sPdf").style.display = "none"; $("sImgMsg").textContent = "";
    const pdf = x.fileType === "application/pdf";
    const show = (b) => {
      imgUrl = URL.createObjectURL(b);
      if (pdf) { $("sPdf").href = imgUrl; $("sPdf").style.display = ""; }
      else { $("sImg").src = imgUrl; $("sImg").style.display = ""; }
    };
    if (blob) show(blob);
    else if (x.fileId) {
      $("sImgMsg").textContent = pdf ? "⏳ بحمّل الـ PDF…" : "⏳ بحمّل الصورة…";
      A.downloadFile({ id: x.fileId, name: pdf ? "invoice.pdf" : "invoice.jpg", type: pdf ? "application/pdf" : "image/jpeg" }).then((f) => {
        if (sheetInv !== x) return;
        show(f); $("sImgMsg").textContent = "";
      }).catch(() => { $("sImgMsg").textContent = "الملف مش متاح"; });
    }
  }
  function closeSheet(v) { $("sheetBg").classList.remove("show"); const d = sheetDone; sheetDone = null; sheetInv = null; d && d(v); }
  $("sImg").onclick = () => $("sImg").classList.toggle("zoom");
  $("sCancel").onclick = async () => {
    const x = sheetInv;
    if (x && (x._read || x._attachedNow) && x.fileId) A.post("/inv/delete", { id: "none", fileId: x.fileId }).catch(() => {});
    closeSheet(null);
  };
  $("sSave").onclick = async () => {
    const x = sheetInv; if (!x) return;
    const v = {};
    for (const k of ["buyer", "vendor", "date", "number", "total", "vat", "site", "summary", "notes"]) v[k] = $("s_" + k).value.trim();
    v.said = $("s_said").value.trim();
    if (x.noInvoice && !(Number(v.total) > 0)) { toast("اكتب المبلغ"); $("s_total").focus(); return; }
    v.buyer = myCo() || v.buyer;
    if (!v.buyer && !confirmNoCo) { confirmNoCo = true; toast("مفيش اسم شركة — اختار شركة من شركاتك، أو دوس حفظ تاني تتحفظ في (مش معروف شركتها)", 4500); $("s_buyer").focus(); return; }
    confirmNoCo = false;
    const inv = { ...x, ...v };
    for (const k of ["_read", "_pay", "_linked", "_attachedNow"]) delete inv[k];
    const al = [];
    if (x._read) {
      if (x._read.buyer && v.buyer && x._read.buyer !== v.buyer) al.push({ from: x._read.buyer, to: v.buyer });
      if (x._read.vendor && v.vendor && x._read.vendor !== v.vendor) al.push({ from: x._read.vendor, to: v.vendor });
    }
    $("sSave").disabled = true;
    try {
      const j = await A.post("/inv/save", { inv, aliases: al });
      const i = invoices.findIndex((y) => y.id === j.inv.id);
      if (i >= 0) invoices[i] = j.inv; else invoices.push(j.inv);
      al.forEach((a) => (aliases[a.from] = a.to));
      A.LS.set("inv_cache", invoices);
      closeSheet(j.inv); render();
      toast(j.inv.noInvoice ? `💵 الدفعة اتسجلت (بدون فاتورة) في ${j.inv.buyer || "مش معروف شركتها"}` : `✅ اتحفظت في ${j.inv.buyer || "مش معروف شركتها"}`, 3500);
    } catch (e) { toast("⚠️ ما اتحفظتش: " + e.message); }
    $("sSave").disabled = false;
  };
  $("sDelete").onclick = async () => {
    const b = $("sDelete");
    if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "متأكد؟ اضغط تاني"; setTimeout(() => { delete b.dataset.sure; b.textContent = "🗑 مسح الفاتورة"; }, 3000); return; }
    const x = sheetInv; if (!x) return;
    try {
      await A.post("/inv/delete", { id: x.id });
      invoices = invoices.filter((y) => y.id !== x.id); A.LS.set("inv_cache", invoices);
      closeSheet(null);
      render(); toast("🗑 اتمسحت");
    } catch (e) { toast("⚠️ " + e.message); }
  };

  A.onInvoicesShown = load;
  render();

  // ---- files shared into the app (WhatsApp → Share → المهام) ----
  (async () => {
    if (!new URLSearchParams(location.search).get("shared") || !("caches" in window)) return;
    history.replaceState(null, "", "/");
    try {
      const c = await caches.open("shared-in");
      const keys = await c.keys();
      const got = [];
      for (const k of keys) {
        const r = await c.match(k);
        const b = await r.blob();
        got.push(new File([b], decodeURIComponent(r.headers.get("x-name") || "file"), { type: r.headers.get("content-type") || b.type }));
        await c.delete(k);
      }
      if (got.length) { toast(`📥 وصل ${got.length} ملف — بقرأهم`); await load(); handleFiles(got); }
    } catch (e) { toast("⚠️ ما قدرتش أفتح الملفات اللي اتبعتت"); }
  })();
})();
