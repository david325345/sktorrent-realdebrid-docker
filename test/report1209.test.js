// Opravy z nočního reportu 2026-12-09 (v3.10.5): názvy jen z číslic („12 12 12“, „1923“, „1917“, „24“) se hledají,
// přísná kontrola u nich chce celý název („1923 - 1. serie“ projde, „Most (1923)“ ne), kontrola kolekcí bez názvů
// nepustí nic a u filmů se nepočítá rok, který je součástí názvu („1917 CZ dabing“ pro 1917 z roku 2019).
process.env.SKT_SEARCH_BUDGET_MS = "8000";
const P = process.argv[2] || require("path").join(__dirname, "..");
const axios = require(P + "/node_modules/axios");
let fail = 0;
const eq = (n, g, e) => { const ok = JSON.stringify(g) === JSON.stringify(e); if (!ok) fail++; console.log(`${ok ? "OK  " : "FAIL"} ${n} → ${JSON.stringify(g)}${ok ? "" : " (čekáno " + JSON.stringify(e) + ")"}`); };
const h = (i) => i.toString(16).padStart(40, "0");

// ---------- simulované SKT (jako skutečné: „Stiahni si <kategorie> … = CSFD NN%“, AND slov 2+ znaků jako podřetězců názvu) ----------
let DB = [];
const queries = [];
const PER = 24;
const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
axios.defaults.adapter = async (cfg) => {
  const url = new URL(cfg.url, "http://x"); const p = url.pathname; const params = { ...Object.fromEntries(url.searchParams), ...(cfg.params || {}) };
  const ok = (data) => ({ data, status: 200, statusText: "OK", headers: {}, config: cfg, request: {} });
  if (url.host !== "sktorrent.eu") throw new Error("Nemockovaná URL: " + cfg.url);
  if (p.endsWith("/details.php")) return ok("<html></html>");
  queries.push(String(params.search));
  const words = norm(String(params.search)).split(" ").filter(w => w.length >= 2);
  const hits = words.length ? DB.filter(([, n]) => words.every(w => norm(n).includes(w))) : [];
  const page = +(params.page || 0);
  const pag = Array.from({ length: Math.ceil(hits.length / PER) }, (_, i) => `<a href="torrents_v2.php?search=x&page=${i}">${i + 1}</a>`).join("");
  return ok(`<table>${hits.slice(page * PER, page * PER + PER).map(([hh, n, c]) => `<tr><td><b>${c}</b><a href="details.php?id=${hh}" title="Stiahni si ${c} ${n} = CSFD 70%"><img src="p.jpg"></a> Velkost 1 GB | Odosielaju : 3</td></tr>`).join("")}</table>${pag}`);
};

const M = require(P + "/lib/matching");
const skt = require(P + "/lib/skt");
const { findTorrents } = require(P + "/lib/search");
const { makeJudge } = require(P + "/tools/replay");
const reason = (f, hash) => (f.audit.torrents.find(a => a.t.hash === hash) || {}).reason;
const accepted = (f) => [...f.torrents, ...(f.batchTorrents || [])].map(t => t.hash).sort();

(async () => {
  // ================= 1: dotazy z názvů jen z číslic =================
  const q = (t) => { const r = M.buildSearchNames(t); return [...r.en, ...r.cz, ...r.sk]; };
  eq("12 12 12 / 1923 / 1917 / 24 / 2012 se hledají", [q({ en: "12 12 12", cz: "12 12 12" }), q({ en: "1923", cz: "1923" }), q({ en: "1917", cz: "1917" }), q({ en: "24", cz: "24" }), q({ en: "2012", cz: "2012" })],
    [["12 12 12"], ["1923"], ["1917"], ["24"], ["2012"]]);
  eq("9-1-1 ne (SKT by z „9 1 1“ nevzal ani slovo), hledá se český název", [q({ en: "9-1-1", cz: "Záchranáři L.A." }), q({ en: "9", cz: "9" })], [["Záchranáři L A"], []]);
  eq("číselný CZ / SK název vedle EN", [q({ en: "Room", cz: "1408", sk: "1408" }), q({ en: "1408", cz: "Pokoj 1408" })], [["Room", "1408"], ["1408", "Pokoj 1408"]]);
  eq("nelatinské dál pryč („１９２３“, „第2期“)", [q({ en: "１９２３" }), q({ en: "第2期 12" }), q({ en: "PSYREN サイレン" })], [[], [], ["PSYREN"]]);

  // ================= 2: přísná kontrola u číselných názvů =================
  const S = (names) => { const s = M.makeStrictTitleMatcher(names); return (n) => s(n, n.split(" ")[0]); };
  const s1923 = S(["1923"]);
  eq("1923: S02E03 / 2. serie / 1. serie (2022) projde, Most (1923) a Yellowstone 1923 ne",
    ["Seriál 1923 S02E03 (CZ)", "Seriál 1923 / 1923 - 2. serie (CZ)", "Seriál 1923 - 1. serie (2022)(CZ)", "Film Most (1923)", "Seriál Yellowstone 1923 - 1. serie"].map(s1923), [true, true, true, false, false]);
  const s24 = S(["24"]);
  eq("24: „24 - 8. serie“ / S08E01 / za „/“ projde, „24 hodin“ / „24 fps“ / „Live Another Day“ ne",
    ["Seriál 24 - 8. serie (CZ)", "Seriál 24 S08E01 (CZ)", "Seriál Dvacet ctyri / 24 - 8. serie (CZ)", "Film 24 hodin (2001)", "Seriál 24 hodin - 1. serie", "Seriál Hodina 24 fps", "Seriál 24: Live Another Day S01 (CZ)"].map(s24),
    [true, true, true, false, false, false, false]);
  const s12 = S(["12 12 12"]);
  eq("12 12 12: „12 12 12“ / „12.12.12“ projde, „12 Years a Slave“ / „12 (2007)“ / „2012“ ne",
    ["Film 12 12 12 (2025)(CZ)", "Film 12.12.12 [1080p]", "Film 12 rokov otrokom / 12 Years a Slave (2013)", "Film 12 (2007)", "Film 2012 (2009)(CZ)"].map(s12), [true, true, false, false, false]);
  eq("nečíselné názvy beze změny: „Predátor 1-5. filmů“ se dál ořízne u rozsahu", M.titleSegment("Predátor 1-5. filmů / Predator 1-5. movie (1987-2022)", "", new Set()), "Predátor ");

  // ================= 3: kontrola kolekcí bez názvů nepustí nic =================
  eq("kolekce: z „24“ / „21“ / „12 12 12“ nezbude název → nic", ["24", "21", "12 12 12"].map(n => M.makeBaseTitleMatcher([n, n])("Kolekce 1-12 filmů (1990-2012)", "HD Filmy")), [false, false, false]);
  eq("kolekce: dřív by prázdný seznam pustil cokoli", M.makeStrictTitleMatcher(["", ""])("Kolekce 1-12 filmů (1990-2012)", "HD Filmy"), true);
  eq("kolekce Predátor beze změny", M.makeBaseTitleMatcher(["Predator 2", "Predátor 2"])("Predátor 1-5. filmů / Predator 1-5. movie (1987-2022)(CZ/EN)[1080p]", "HD Filmy"), true);

  // ================= 4: rok v názvu filmu =================
  const fy = (n, y, names) => M.filterYear([{ name: n }], y, names).length === 1;
  eq("1917 (2019): bez roku vydání projde, 1917 (1970) ne", ["1917 CZ dabing [1080p]", "1917 (2019)(CZ)", "Rasputin (1917)", "1917 (1970)"].map(n => fy(n, "2019", ["1917", "1917"])), [true, true, true, false]);
  eq("2012 (2009) a Blade Runner 2049 (2017) bez roku vydání projdou", [fy("2012 [1080p]", "2009", ["2012"]), fy("Blade Runner 2049 CZ", "2017", ["Blade Runner 2049"])], [true, true]);
  eq("rok z alternativního názvu v závorce se nepočítá („Halloween (1978)“ u remaku z 2018)", fy("Halloween (1978)", "2018", ["Halloween", "Halloween (1978)"]), false);
  eq("bez názvů beze změny", [fy("1917 CZ", "2019"), fy("Film (2019)", "2019")], [false, true]);

  // ================= 5: hledání =================
  // Filmy: „název rok“ najde přesný torrent a holý název se pak už nevyhodnocuje — tady torrenty s rokem vydání
  // nejsou, aby rozhodla kontrola bez roku (číselný název, rok v názvu, kolekce)
  DB = [
    [h(2), "12.12.12 [1080p]", "Filmy s titulkama"],
    [h(3), "12 rokov otrokom / 12 Years a Slave (2013)(CZ)", "Filmy CZ/SK dabing"], [h(4), "12 (2007)(CZ)", "Filmy CZ/SK dabing"],
    [h(5), "Kolekce 1-12 filmů (2000-2025)(CZ)", "HD Filmy"], [h(6), "2012 (2009)(CZ)", "Filmy CZ/SK dabing"],
    [h(10), "1917 CZ dabing [1080p]", "HD Filmy"], [h(12), "Rasputin (1917)(CZ)", "Filmy CZ/SK dabing"],
    [h(13), "1917 (1970)(CZ)", "Filmy CZ/SK dabing"],
    [h(20), "1923 S02E03 (CZ)[WEB-DL][1080p]", "Seriál"], [h(21), "1923 - 2. serie (CZ)[1080p]", "Seriál"], [h(22), "1923 - 1. serie (2022)(CZ)", "Seriál"],
    [h(23), "Most (1923)(CZ)", "Filmy CZ/SK dabing"], [h(24), "Yellowstone 1923 - 2. serie (CZ)", "Seriál"],
    [h(30), "24 - 8. serie (CZ)[DVDRip]", "Seriál"], [h(31), "24 S08E01 (CZ)", "Seriál"], [h(32), "24 hodin - 8. serie (CZ)", "Seriál"]
  ];
  skt._resetBreaker();
  queries.length = 0;
  let f = await findTorrents({ type: "movie", titles: { en: "12 12 12", cz: "12 12 12", sk: "12 12 12", csfdTitle: "12 12 12", year: "2025" } });
  eq("hledání 12 12 12: dotazy na SKT odešly", queries.length > 0 && queries.every(x => x.startsWith("12 12 12")), true);
  eq("hledání 12 12 12: najde „12.12.12“, ne 12 Years a Slave / 12 / 2012 / kolekci", accepted(f), [h(2)]);
  eq("hledání 12 12 12: kolekce s rokem v rozsahu neprojde názvem (dřív prázdná kontrola kolekcí pustila)", [reason(f, h(5)), reason(f, h(4))], ["název nesedí", "rok nesedí (2007)"]);
  f = await findTorrents({ type: "movie", titles: { en: "1917", cz: "1917", year: "2019" } });
  eq("hledání 1917 (2019): „1917 CZ dabing“ projde, Rasputin (1917) ne (název), 1917 (1970) ne (rok)", [accepted(f), reason(f, h(12)), /^rok nesedí/.test(reason(f, h(13)) || "")], [[h(10)], "název nesedí", true]);
  f = await findTorrents({ type: "series", season: 2, episode: 3, titles: { en: "1923", cz: "1923", year: "2022", seasonYears: { 1: "2022", 2: "2025" } } });
  eq("hledání 1923 S02E03: díl a 2. serie, ne 1. serie ani Yellowstone 1923", [f.torrents.map(t => t.hash), f.batchTorrents.map(t => t.hash).sort(), reason(f, h(24))], [[h(20)], [h(21)], "název nesedí"]);
  f = await findTorrents({ type: "series", season: 8, episode: 1, titles: { en: "24", cz: "24", year: "2001" } });
  eq("hledání 24 S08E01: díl a „24 - 8. serie“, ne „24 hodin - 8. serie“", [f.torrents.map(t => t.hash), f.batchTorrents.map(t => t.hash), reason(f, h(32))], [[h(31)], [h(30)], "název nesedí"]);
  queries.length = 0;
  await findTorrents({ type: "series", season: 1, episode: 1, titles: { en: "9-1-1", cz: "Záchranáři L.A.", year: "2018" } });
  eq("9-1-1: žádný dotaz „9 1 1“", queries.some(x => /^9 1 1/.test(x)), false);

  // ================= 6: replay =================
  const j = makeJudge({ kind: "stream", type: "movie", id: "tt8579674", year: "2019", titles: { en: "1917", cz: "1917" }, torrents: [] });
  eq("replay 1917: bez roku vydání projde, 1917 (1970) ne", [j({ n: "Stiahni si HD Filmy 1917 CZ dabing [1080p] = CSFD 85%", cat: "HD Filmy" }), j({ n: "Stiahni si Filmy CZ/SK dabing 1917 (1970)(CZ) = CSFD 60%", cat: "Filmy CZ/SK dabing" })],
    [{ ok: true, r: "film" }, { ok: false, r: "rok nesedí" }]);
  const j12 = makeJudge({ kind: "stream", type: "movie", id: "tt32375763", year: "2025", titles: { en: "12 12 12", cz: "12 12 12" }, torrents: [] });
  eq("replay 12 12 12: kolekce neprojde", j12({ n: "Stiahni si HD Filmy Kolekce 1-12 filmů (2000-2025)(CZ) = CSFD 70%", cat: "HD Filmy" }), { ok: false, r: "název nesedí" });

  console.log(fail ? `\n${fail} FAIL` : "\nVŠE OK");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
