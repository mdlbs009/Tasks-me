// Understands Arabic (Egyptian / Gulf / Fusha) date & time phrases.
// parseArabicDate("مطلوب اروح البلدية يوم الاثنين الساعة 7 الصبح", now) -> Date | null
(function (root) {
  function norm(s) {
    return (s || "")
      .replace(/[ً-ْـ]/g, "")
      .replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c))
      .replace(/[۰-۹]/g, (c) => "۰۱۲۳۴۵۶۷۸۹".indexOf(c))
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/[،,؟?!]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const NUM = {
    "واحد": 1, "واحده": 1, "اتنين": 2, "اثنين": 2, "اثنان": 2, "تنين": 2,
    "تلاته": 3, "ثلاثه": 3, "تلات": 3, "ثلاث": 3, "اربعه": 4, "اربع": 4,
    "خمسه": 5, "خمس": 5, "سته": 6, "ست": 6, "سبعه": 7, "سبع": 7,
    "تمانيه": 8, "ثمانيه": 8, "تمنيه": 8, "ثماني": 8, "تمن": 8, "تسعه": 9, "تسع": 9,
    "عشره": 10, "عشر": 10, "حداشر": 11, "احداشر": 11, "احدعشر": 11, "احدى عشر": 11,
    "اتناشر": 12, "اطناشر": 12, "اثناعشر": 12, "اثنا عشر": 12, "اتنعشر": 12,
  };
  const numWords = Object.keys(NUM).sort((a, b) => b.length - a.length).join("|");
  const toNum = (w) => (/^\d+$/.test(w) ? parseInt(w, 10) : NUM[w]);

  const DAYS = [
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?(?:احد|حد)(?=\s|$)/, 0],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?(?:اثنين|اتنين|تنين|اثنان)(?=\s|$)/, 1],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?(?:ثلاثاء|ثلاثا|تلات|تلاتاء|تلاتا)(?=\s|$)/, 2],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?(?:اربعاء|اربعا|اربع)(?=\s|$)/, 3],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?خميس(?=\s|$)/, 4],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?جمعه(?=\s|$)/, 5],
    [/(?:^|\s)(?:يوم\s+)?(?:ال)?سبت(?=\s|$)/, 6],
  ];

  function parseArabicDate(text, now) {
    now = now ? new Date(now) : new Date();
    const s = " " + norm(text) + " ";

    // ---- relative: "بعد ساعه" / "بعد 20 دقيقه" / "بعد ساعتين" / "بعد نص ساعه" / "بعد يومين"
    let m;
    if ((m = s.match(/بعد\s+(نص|نصف)\s+ساعه/))) return new Date(+now + 30 * 60000);
    if ((m = s.match(/بعد\s+ربع\s+ساعه/))) return new Date(+now + 15 * 60000);
    if (/بعد\s+ساعتين/.test(s)) return new Date(+now + 120 * 60000);
    if (/بعد\s+ساعه(?!\s*و)/.test(s) && !/بعد\s+ساعه\s+و/.test(s)) return new Date(+now + 60 * 60000);
    m = s.match(new RegExp("بعد\\s+(\\d+|" + numWords + ")\\s*(دقيقه|دقايق|دقائق|دقيقتين|ساعه|ساعات|يوم|ايام)"));
    if (m) {
      const n = toNum(m[1]);
      const unit = /دق/.test(m[2]) ? 1 : /ساع/.test(m[2]) ? 60 : 1440;
      if (n) return new Date(+now + n * unit * 60000);
    }
    if (/بعد\s+دقيقتين/.test(s)) return new Date(+now + 2 * 60000);

    // ---- day
    let dayOffset = null;
    if (/بعد\s+(بكره|بكرا|غد|الغد)/.test(s)) dayOffset = 2;
    else if (/(بكره|بكرا|غدا|الغد|باكر)/.test(s)) dayOffset = 1;
    else if (/(النهارده|انهارده|النهاردا|اليوم|الحين|الليله)/.test(s)) dayOffset = 0;
    else if ((m = s.match(/بعد\s+يومين/))) dayOffset = 2;
    let weekday = null;
    if (dayOffset === null) {
      for (const [re, d] of DAYS) if (re.test(s)) { weekday = d; break; }
    }
    // explicit date: 25/11 or 25-11-2026
    let explicit = null;
    if ((m = s.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?/)) && !/الساعه\s*\d{1,2}\s*[.:]\s*\d/.test(s.slice(Math.max(0, m.index - 8), m.index + m[0].length))) {
      const dd = +m[1], mm = +m[2];
      if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
        let yy = m[3] ? +m[3] : now.getFullYear();
        if (yy < 100) yy += 2000;
        explicit = new Date(yy, mm - 1, dd);
        if (!m[3] && explicit < new Date(now.getFullYear(), now.getMonth(), now.getDate())) explicit.setFullYear(yy + 1);
      }
    }

    // ---- time
    let h = null, min = 0, period = null, minus = 0;
    const tRe = new RegExp(
      "(?:الساعه|ساعه|الساعة)\\s*(\\d{1,2}|" + numWords + ")(?:\\s*[:.]\\s*(\\d{1,2}))?" +
      "(?:\\s*(?:و\\s*)?(نص|النص|نصف|ربع|الربع|تلت|ثلث|(\\d{1,2})\\s*(?:دقيقه|دقايق)?))?" +
      "(\\s*(?:الا|إلا)\\s*(ربع|تلت|ثلث|(\\d{1,2})))?"
    );
    m = s.match(tRe);
    if (!m) {
      // "7:30" or "7.30" without the word الساعه
      const m2 = s.match(/(?:^|\s)(\d{1,2})\s*:\s*(\d{2})(?=\s|$)/);
      if (m2) m = [m2[0], m2[1], m2[2]];
      // "7 الصبح" / "سبعه الصبح"
      if (!m) {
        const m3 = s.match(new RegExp("(?:^|\\s)(\\d{1,2}|" + numWords + ")\\s*(?:و\\s*(نص|ربع))?\\s*(?=(الصبح|صباحا|الصباح|الفجر|الظهر|العصر|المغرب|بالليل|بليل|مساء|المسا|العشا))"));
        if (m3) m = [m3[0], m3[1], undefined, m3[2]];
      }
    }
    if (m) {
      h = toNum(m[1]);
      if (m[2]) min = parseInt(m[2], 10);
      const add = m[3];
      if (add) {
        if (/نص/.test(add)) min = 30;
        else if (/ربع/.test(add)) min = 15;
        else if (/(تلت|ثلث)/.test(add)) min = 20;
        else if (m[4]) min = parseInt(m[4], 10);
      }
      if (m[5]) {
        const sub = /ربع/.test(m[6]) ? 15 : /(تلت|ثلث)/.test(m[6]) ? 20 : parseInt(m[7] || "0", 10);
        minus = sub;
      }
      if (h == null || h > 24 || min > 59) h = null;
    }
    if (/(الصبح|صباحا|الصباح|الفجر|صباح|\sص(?=\s))/.test(s)) period = "am";
    else if (/الظهر/.test(s)) period = "noon";
    else if (/(العصر|المغرب|بالليل|بليل|مساء|المسا|العشا|الليل|بعد الظهر|\sم(?=\s))/.test(s)) period = "pm";

    if (h == null && dayOffset === null && weekday === null && !explicit) return null;

    let guessedPeriod = false;
    if (h != null && h <= 12) {
      if (period === "pm" && h < 12) h += 12;
      else if (period === "noon") { if (h <= 5) h += 12; }
      else if (period === "am" && h === 12) h = 0;
      else if (!period) {
        guessedPeriod = true;
        if (h >= 1 && h <= 6) h += 12; // "الساعه 3" = العصر غالباً
      }
    }
    if (h == null) { h = period === "pm" ? 18 : period === "noon" ? 12 : 9; min = 0; }
    if (minus) { const tot = h * 60 + min - minus; h = Math.floor(((tot + 1440) % 1440) / 60); min = ((tot % 60) + 60) % 60; }

    let d;
    if (explicit) {
      d = new Date(explicit);
    } else if (dayOffset !== null) {
      d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
    } else if (weekday !== null) {
      let diff = (weekday - now.getDay() + 7) % 7;
      d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
      d.setHours(h, min, 0, 0);
      if (diff === 0 && d <= now) d.setDate(d.getDate() + 7);
      return d;
    } else {
      d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      d.setHours(h, min, 0, 0);
      if (d <= now && guessedPeriod && h < 12) { d.setHours(h + 12); if (d > now) return d; d.setHours(h); }
      if (d <= now) d.setDate(d.getDate() + 1);
      return d;
    }
    d.setHours(h, min, 0, 0);
    return d;
  }

  root.parseArabicDate = parseArabicDate;
  if (typeof module !== "undefined") module.exports = { parseArabicDate };
})(typeof window !== "undefined" ? window : globalThis);
