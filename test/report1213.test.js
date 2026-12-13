// Diagnostika falešné „další stránky“ z reportů 2026-12-11 / 2026-12-13 (v3.10.6): záznam síťového dotazu nese
// surový počet položek (raw), nejvyšší číslo stránky v HTML (mp) a text odkazu na ni (mpText). Výsledky hledání
// i rozhodnutí o další stránce se nemění.
process.env.SKT_SEARCH_BUDGET_MS = "8000";
const P = process.argv[2] || require("path").join(__dirname, "..");
const axios = require(P + "/node_modules/axios");
let fail = 0;
const eq = (n, g, e) => { const ok = JSON.stringify(g) === JSON.stringify(e); if (!ok) fail++; console.log(`${ok ? "OK  " : "FAIL"} ${n} → ${JSON.stringify(g)}${ok ? "" : " (čekáno " + JSON.stringify(e) + ")"}`); };
const h = (i) => i.toString(16).padStart(40, "0");

// ---------- simulované SKT: „V temnotách“ str. 1 má 22 položek a odkaz „2“ na stránku 1, která je prázdná ----------
const ROWS = [];
for (let e = 1; e <= 7; e++) for (const q of ["1080p", "720p", "CZ"]) ROWS.push([h(ROWS.length + 1), `V temnotách / Nocturne S01E0${e} ${q} (CZ)`, "Seriál"]);
ROWS.push([h(100), "V temnotách (2019)(CZ)", "Filmy CZ/SK dabing"]);   // 22. položka, kategorie mimo
const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const row = ([hh, n, c]) => `<tr><td><b>${c}</b><a href="details.php?id=${hh}" title="Stiahni si ${c} ${n} = CSFD 70%"><img src="p.jpg"></a> Velkost 1 GB | Odosielaju : 3</td></tr>`;
const net = [];
axios.defaults.adapter = async (cfg) => {
  const url = new URL(cfg.url, "http://x"); const p = url.pathname; const params = { ...Object.fromEntries(url.searchParams), ...(cfg.params || {}) };
  const ok = (data) => ({ data, status: 200, statusText: "OK", headers: {}, config: cfg, request: {} });
  if (url.host !== "sktorrent.eu") throw new Error("Nemockovaná URL: " + cfg.url);
  if (p.endsWith("/details.php")) return ok("<html></html>");
  const page = +(params.page || 0);
  net.push(`${params.search}|${page}`);
  const words = norm(String(params.search)).split(" ").filter(w => w.length >= 2);
  const hits = ROWS.filter(([, n]) => words.every(w => norm(n).includes(w)));
  if (page > 0) return ok(`<table></table><a href="index.php">Domov</a>`);          // prázdná další stránka
  // stránkování jako na SKT: odkaz „2“ na page=1, i když tam nic není (jen u holého názvu s 22 výsledky)
  const pager = hits.length >= 20 ? `<div class="pages"><b>1</b> <a href="torrents_v2.php?search=${encodeURIComponent(params.search)}&amp;category=0&amp;page=1">2</a></div>` : "";
  return ok(`<table>${hits.map(row).join("")}</table>${pager}`);
};

const skt = require(P + "/lib/skt");
const { findTorrents } = require(P + "/lib/search");

(async () => {
  // ================= text odkazu =================
  const L = skt._pageLinkText;
  eq("text odkazu: číslo, », obrázek, mimo odkaz, žádná další stránka", [
    L(`<a href="t.php?search=x&amp;page=1">2</a>`, 1),
    L(`<a href='t.php?page=3'>&raquo;</a> <a href="t.php?page=1">2</a>`, 3),
    L(`<a href="t.php?page=2"><img src="next.png"></a>`, 2),
    L(`<form action="t.php?page=4"></form>`, 4),
    L(`<a href="t.php?page=1">Ďalšia stránka výsledkov hľadania</a>`, 1),
    L(`<a href="t.php?page=1">2</a>`, 0)
  ], ["2", "»", "(obrázek)", "(mimo odkaz)", "Ďalšia stránka výsle", null]);

  // ================= záznam dotazu =================
  skt._resetBreaker();
  const titles = { cz: "V temnotách", en: "Nocturne", year: "2025", seasonYears: { 1: "2025" } };
  let f = await findTorrents({ type: "series", season: 1, episode: 8, titles });
  const q = f.audit.queries;
  const p0 = q.find(r => r.q === "V temnotách" && r.p === 0), p1 = q.find(r => r.q === "V temnotách" && r.p === 1);
  eq("str. 1 holého názvu: raw 22, mp 1, odkaz „2“, další stránka dál ano", p0 && [p0.n, p0.raw, p0.mp, p0.mpText, p0.more], [22, 22, 1, "2", true]);
  eq("str. 2: prázdná, raw 0, mp 0, bez textu odkazu", p1 && [p1.n, p1.raw, p1.mp, "mpText" in p1, p1.more], [0, 0, 0, false, false]);
  eq("lokálně vyhodnocené varianty a dotazy bez výsledku: raw jen u síťových dotazů",
    q.filter(r => r.ms === "lokálně").every(r => !("raw" in r)) && q.filter(r => typeof r.ms === "number").every(r => Number.isFinite(r.raw)), true);
  eq("výsledek beze změny: E08 na SKT není", [f.torrents.length, f.batchTorrents.length], [0, 0]);

  // z paměti: žádná diagnostika (stránka se neposílala)
  net.length = 0;
  f = await findTorrents({ type: "series", season: 1, episode: 7, titles });
  const c0 = f.audit.queries.find(r => r.q === "V temnotách" && r.p === 0);
  eq("z paměti: ms „cache“, bez raw/mp", c0 && [c0.ms, "raw" in c0, "mp" in c0], ["cache", false, false]);
  eq("z paměti: E07 se najde (3 kopie)", f.torrents.length, 3);

  console.log(fail ? `\n${fail} FAIL` : "\nVŠE OK");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
