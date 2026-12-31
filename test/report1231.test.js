// Opravy z nočních reportů 2026-12-31 a 2026-12-17 (v3.10.7):
// 1) ČSFD název useknutý na první „(“ („Další“ z „Další (ne)zdary Cliffa Boothe“) se nehledá a neplatí v přísné
//    kontrole; závorka uprostřed našeho názvu název torrentu neusekne (správné torrenty projdou vlastním názvem).
// 2) Falešná „další stránka“: nejvyšší stránka jen z odkazů <a>; další stránka při 24 položkách, nebo při 20–23
//    s odkazem <a> na vyšší stránku.
process.env.SKT_SEARCH_BUDGET_MS = "8000";
const P = process.argv[2] || require("path").join(__dirname, "..");
const axios = require(P + "/node_modules/axios");
let fail = 0;
const eq = (n, g, e) => { const ok = JSON.stringify(g) === JSON.stringify(e); if (!ok) fail++; console.log(`${ok ? "OK  " : "FAIL"} ${n} → ${JSON.stringify(g)}${ok ? "" : " (čekáno " + JSON.stringify(e) + ")"}`); };
const h = (i) => i.toString(16).padStart(40, "0");

// ---------- simulované SKT (jako skutečné: „Stiahni si <kategorie> … = CSFD NN%“, AND slov 2+ znaků jako podřetězců) ----------
let DB = [];
let EXTRA = () => "";                     // přidané HTML stránky (stránkování, skripty)
const queries = [];
const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const row = ([hh, n, c]) => `<tr><td><b>${c}</b><a href="details.php?id=${hh}" title="Stiahni si ${c} ${n} = CSFD 70%"><img src="p.jpg"></a> Velkost 1 GB | Odosielaju : 3</td></tr>`;
axios.defaults.adapter = async (cfg) => {
  const url = new URL(cfg.url, "http://x"); const p = url.pathname; const params = { ...Object.fromEntries(url.searchParams), ...(cfg.params || {}) };
  const ok = (data) => ({ data, status: 200, statusText: "OK", headers: {}, config: cfg, request: {} });
  if (url.host !== "sktorrent.eu") throw new Error("Nemockovaná URL: " + cfg.url);
  if (p.endsWith("/details.php")) return ok("<html></html>");
  const page = +(params.page || 0);
  queries.push(`${params.search}|${page}`);
  const words = norm(String(params.search)).split(" ").filter(w => w.length >= 2);
  const hits = words.length ? DB.filter(([, n]) => words.every(w => norm(n).includes(w))) : [];
  // jako skutečné SKT: ve stránce je vždy někde „page=100“ mimo odkazy (diagnostika 3.10.6)
  return ok(`<script>var last="torrents_v2.php?page=100";</script><table>${hits.slice(page * 24, page * 24 + 24).map(row).join("")}</table>${EXTRA(hits, page, params.search)}`);
};

const M = require(P + "/lib/matching");
const skt = require(P + "/lib/skt");
const { findTorrents } = require(P + "/lib/search");
const { makeJudge } = require(P + "/tools/replay");
const reason = (f, hash) => (f.audit.torrents.find(a => a.t.hash === hash) || {}).reason;

(async () => {
  // ================= 1: useknutý ČSFD název a závorka v názvu =================
  const CB = { en: "THE FURTHER MIS-ADVENTURES OF CLIFF BOOTH", cz: "Další (ne)zdary Cliffa Boothe", sk: "Ďalšie dobrodružstvá Cliffa Bootha" };
  const cbNames = [CB.en, CB.cz, CB.sk];
  eq("isCutTitle: „Další“ ano; „Rosario Tijeras“ (Mexico), „Titanic“ (: 25 výročí), celý název ne", [
    M.isCutTitle("Další", cbNames), M.isCutTitle("Rosario Tijeras", ["Rosario Tijeras (Mexico)"]),
    M.isCutTitle("Titanic", ["Titanic: 25 výročí"]), M.isCutTitle("Další (ne)zdary Cliffa Boothe", cbNames),
    M.isCutTitle("Avatar", ["Avatar: An IMAX 3D Experience"]), M.isCutTitle("", cbNames)
  ], [true, false, false, false, false, false]);

  const S = M.makeStrictTitleMatcher(cbNames);
  eq("přísná kontrola bez „Další“: správné torrenty projdou vlastním názvem", [
    S("Další (ne)zdary Cliffa Boothe / The Further Mis-Adventures of Cliff Booth (2026)(CZ)[1080p]", "HD Filmy"),
    S("Dalsi.(ne)zdary.Cliffa.Boothe.2026.1080p.WEB-DL.CZ", "Filmy CZ/SK dabing"),
    S("Ďalšie dobrodružstvá Cliffa Bootha (2026)(SK)", "Filmy CZ/SK dabing")
  ], [true, true, true]);
  eq("přísná kontrola bez „Další“: „Další / The Next“, „Další (2026)“, „Další den“ ne", [
    S("Další / The Next (2026)(CZ)[1080p]", "HD Filmy"), S("Další (2026)", "HD Filmy"), S("Další den (2026)", "HD Filmy")
  ], [false, false, false]);
  const NB = M.makeStrictTitleMatcher(["(Ne)bezpečná dohoda", "Safety Not Guaranteed"]);
  eq("závorka na začátku našeho názvu: „(Ne)bezpečná dohoda“ projde, „Dohoda“ ne",
    [NB("(Ne)bezpecna dohoda / Safety Not Guaranteed (2012)(CZ)", "Filmy CZ/SK dabing"), NB("Dohoda (2012)(CZ)", "Filmy CZ/SK dabing")], [true, false]);
  const RT = M.makeStrictTitleMatcher(["Rosario Tijeras (Mexico)", "Rosario Tijeras"]);
  eq("závorka na konci názvu beze změny: „Rosario Tijeras S01E01“ projde", RT("Rosario Tijeras S01E01 (CZ)", "Seriál"), true);

  DB = [
    [h(1), "Další (ne)zdary Cliffa Boothe / The Further Mis-Adventures of Cliff Booth (2026)(CZ)[1080p]", "HD Filmy"],
    [h(2), "Další (ne)zdary Cliffa Boothe / The Further Mis-Adventures of Cliff Booth (2026)(CZ)[2160p]", "UHD Filmy"],
    [h(3), "THE FURTHER MIS-ADVENTURES OF CLIFF BOOTH (2026)(EN)[WEB-DL][1080p]", "Filmy s titulkama"],
    [h(4), "Další / The Next (2026)(CZ)[1080p]", "HD Filmy"],
    [h(5), "The Walking Dead: Dead City S02E02 Další lekce na prd (CZ)", "Seriál"]
  ];
  skt._resetBreaker();
  queries.length = 0;
  const f = await findTorrents({ type: "movie", titles: { ...CB, csfdTitle: "Další", csfdId: 1669955, year: "2026" } });
  eq("hledání Cliff Booth: 3 správné torrenty, „Další / The Next“ se ani nenajde", [f.torrents.map(t => t.hash).sort(), reason(f, h(4)) || null], [[h(1), h(2), h(3)], null]);
  eq("hledání Cliff Booth: holé „Další“ ani „Další 2026“ se neposílá", queries.filter(q => /^Další(\s2026)?\|/.test(q)), []);

  const rec = { kind: "stream", type: "movie", id: "tt36408401", year: "2026", titles: { ...CB, csfdTitle: "Další", csfdId: 1669955 }, torrents: [] };
  const j = makeJudge(rec);
  eq("replay Cliff Booth: správný projde, „Další / The Next“ ne", [
    j({ n: `Stiahni si HD Filmy ${DB[0][1]} = CSFD 70%`, cat: "HD Filmy" }).ok,
    j({ n: `Stiahni si HD Filmy ${DB[3][1]} = CSFD 60%`, cat: "HD Filmy" })
  ], [true, { ok: false, r: "název nesedí" }]);

  // ================= 2: další stránka =================
  const items = (n, word) => Array.from({ length: n }, (_, i) => [h(1000 + i), `${word} ${i + 1} (CZ)`, "Seriál"]);
  const pager = (hits, page, q) => (hits.length > (page + 1) * 24 || hits.length > 24
    ? `<div class="pages"><a href="torrents_v2.php?search=${encodeURIComponent(q)}&amp;page=1">2</a></div>` : "");
  const pg = async (q) => { const r = await skt.searchSKTPage(q, "", "", 0); return [r.raw, r.hasMore, r.mp, r.mpText]; };
  DB = [...items(23, "Teheran"), ...items(24, "Grinch"), ...items(30, "Jitrnice"), ...items(22, "Kniha")];
  EXTRA = () => "";
  eq("23 položek, „page=100“ jen mimo odkazy: další stránka ne (dřív ano)", await pg("Teheran"), [23, false, 0, undefined]);
  eq("24 položek: další stránka ano i bez odkazu", await pg("Grinch"), [24, true, 0, undefined]);
  EXTRA = pager;
  DB = [...items(30, "Klobasa"), ...items(22, "Svicka")];
  eq("24 z 30 s odkazem „2“: další stránka ano, mp 1", await pg("Klobasa"), [24, true, 1, "2"]);
  EXTRA = (hits, page, q) => `<a href="torrents_v2.php?search=${encodeURIComponent(q)}&amp;page=1">2</a>`;
  eq("22 položek s odkazem <a> na str. 2: další stránka ano (pojistka)", await pg("Svicka"), [22, true, 1, "2"]);

  console.log(fail ? `\n${fail} FAIL` : "\nVŠE OK");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
