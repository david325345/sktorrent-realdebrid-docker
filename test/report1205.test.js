// Opravy z nočních reportů 2026-12-03 a 2026-12-05 (v3.10.4): rozsah dílů bez sezóny („E01-E500“, „E001 - E220“,
// „(001-220) [Complete Series]“) jen pro 1. sezónu (anime s absolutním číslováním — Naruto, Naruto: Šippúden),
// třímístný rozsah jako balík, HTML entity v ČSFD názvu („Law &amp; Order…“) i v názvech uložených v paměti.
process.env.SKT_SEARCH_BUDGET_MS = "8000";
process.env.CSFD_URL = "http://csfd:7020";
process.env.CSFD_PUBLIC_URL = "";
const P = process.argv[2] || require("path").join(__dirname, "..");
const fs = require("fs"), path = require("path");
const axios = require(P + "/node_modules/axios");
let fail = 0;
const eq = (n, g, e) => { const ok = JSON.stringify(g) === JSON.stringify(e); if (!ok) fail++; console.log(`${ok ? "OK  " : "FAIL"} ${n} → ${JSON.stringify(g)}${ok ? "" : " (čekáno " + JSON.stringify(e) + ")"}`); };
const h = (i) => i.toString(16).padStart(40, "0");

// ---------- paměť z doby před opravou (názvy s entitou, drží se až 7 dní) ----------
const DATA = process.env.DATA_DIR;
fs.mkdirSync(path.join(DATA, "cache"), { recursive: true });
const exp = Date.now() + 3600 * 1000;
fs.writeFileSync(path.join(DATA, "cache", "csfd.json"), JSON.stringify({
  "imdb|movie|tt5129510": { v: { csfdId: 410000, title: "Audrie &amp; Daisy", year: 2016 }, exp },
  "series|777": { v: { source: "csfd", csfdId: 777, title: "Panty &amp; Stocking", original: "Panty &amp; Stocking with Garterbelt", en: "Panty &amp; Stocking with Garterbelt",
                       cz: "Panty &amp; Stocking", sk: "", year: "2010", alt: [], all: ["Panty &amp; Stocking", "Panty &amp; Stocking with Garterbelt"] }, exp }
}));

// ---------- simulované API (SKT jako skutečné: „Stiahni si <kategorie> … = CSFD NN%“, hledá jen v názvu) ----------
const RATING = { tt20869502: { found: true, csfdId: 1300000, title: "Law &amp; Order Toronto: Criminal Intent", year: 2024, type: "series" } };
const META = { 888: { name: "Tom &#38; Jerry &quot;Show&quot;", year: 2014, titlesOther: [{ country: "USA", title: "The Tom &amp; Jerry Show" }] } };
let DB = [];
const calls = [];
const PER = 24;
const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
axios.defaults.adapter = async (cfg) => {
  const url = new URL(cfg.url, "http://x"); const p = url.pathname; const params = { ...Object.fromEntries(url.searchParams), ...(cfg.params || {}) };
  calls.push(`${url.host}${p}${params.search ? " " + params.search : ""}`);
  const ok = (data, status = 200) => ({ data, status, statusText: "OK", headers: {}, config: cfg, request: {} });
  if (url.host === "csfd:7020") {
    const r = p.match(/\/rating\/(tt\d+)$/);
    if (r) return RATING[r[1]] ? ok(RATING[r[1]]) : ok({ found: false }, 404);
    const m = p.match(/\/meta\/(movie|series)\/csfd:(\d+)\.json$/);
    if (m && META[m[2]]) return ok({ meta: { id: `csfd:${m[2]}`, type: m[1], ...META[m[2]] } });
    const e = new Error("404"); e.response = { status: 404, data: {} }; throw e;
  }
  if (url.host !== "sktorrent.eu") throw new Error("Nemockovaná URL: " + cfg.url);
  if (p.endsWith("/details.php")) return ok("<html></html>");
  const words = norm(String(params.search)).split(" ").filter(w => w.length >= 2);
  const hits = DB.filter(([, n]) => words.every(w => norm(n).includes(w)));
  const page = +(params.page || 0);
  const pag = Array.from({ length: Math.ceil(hits.length / PER) }, (_, i) => `<a href="torrents_v2.php?search=x&page=${i}">${i + 1}</a>`).join("");
  return ok(`<table>${hits.slice(page * PER, page * PER + PER).map(([hh, n, c]) => `<tr><td><b>${c}</b><a href="details.php?id=${hh}" title="Stiahni si ${c} ${n} = CSFD 84%"><img src="p.jpg"></a> Velkost 1 GB | Odosielaju : 3</td></tr>`).join("")}</table>${pag}`);
};

const M = require(P + "/lib/matching");
const skt = require(P + "/lib/skt");
const { findTorrents } = require(P + "/lib/search");
const { getCsfdForImdb, getCsfdTitle, titlesFromMeta, decodeEntities } = require(P + "/lib/csfd");
const { makeJudge } = require(P + "/tools/replay");
const reason = (f, hash) => (f.audit.torrents.find(a => a.t.hash === hash) || {}).reason;

(async () => {
  // ================= 1: rozsah dílů bez sezóny jen pro 1. sezónu =================
  const SHIP = "Naruto: Šippúden / Naruto Shippuuden E01-E500 (2007-2017)[HEVC]";
  const SHIP32 = "Naruto: Šippúden / Naruto Shippuuden E01-E32 (2007)";
  const NAR = "Naruto E001 - E220";
  const NARC = "Naruto (001-220) [Complete Series + Movies]";
  const f20 = M.episodeFilters(20, 2), f1 = M.episodeFilters(1, 21), f4 = M.episodeFilters(4, 2), n1 = M.episodeFilters(1, 2);
  eq("Šippúden E01-E500: S20E02 ne, S01E21 balík", [f20.isBatchSeason(SHIP), f1.isBatchSeason(SHIP), f1.isBatchSeason(SHIP32)], [false, true, true]);
  eq("Šippúden S20E02: důvod odmítnutí", [f20.rejectReason(SHIP), f20.rejectReason(SHIP32)],
    ["jiné díly (E01-E500, absolutní číslování)", "jiné díly (E01-E32, absolutní číslování)"]);
  eq("Šippúden E01-E500 ani pro vyšší sezónu jako „bez sezóny“", [f20.isNoSeasonCandidate(SHIP), f20.matchesExactEpisode(SHIP)], [false, false]);
  eq("Naruto E001 - E220: S04E02 ne, S01E02 balík", [f4.isBatchSeason(NAR), n1.isBatchSeason(NAR)], [false, true]);
  eq("Naruto (001-220) [Complete Series]: S04E02 ne (důvod), S01E02 balík", [f4.isBatchSeason(NARC), f4.rejectReason(NARC), n1.isBatchSeason(NARC)],
    [false, "jiné díly (1-220, absolutní číslování)", true]);
  // se značkou sezóny platí rozsah jen pro tu sezónu
  const S2 = "Serial 2. serie E01-E10 (CZ)";
  eq("„2. serie E01-E10“: S02E05 balík, S01E05 ne (jiná sezóna)", [M.episodeFilters(2, 5).isBatchSeason(S2), M.episodeFilters(1, 5).isBatchSeason(S2), M.episodeFilters(1, 5).rejectReason(S2)],
    [true, false, "jiná sezóna (S02)"]);
  eq("„S02E01-E10“ / „S02 E01-E10“ beze změny", [M.episodeFilters(2, 5).isBatchSeason("Show S02E01-E10"), M.episodeFilters(2, 5).isBatchSeason("Show S02 E01-E10"), M.episodeFilters(3, 5).isBatchSeason("Show S02E01-E10")], [true, true, false]);
  eq("západní dokument E01-E26 bez sezóny: S01E05 balík (beze změny)", M.episodeFilters(1, 5).isBatchSeason("Svet ve valce / The World At War E01-E26 (1973)(CZ)"), true);
  eq("„Complete Series 3“ (sezóna v názvu, bez rozsahu) beze změny", [M.episodeFilters(3, 2).isBatchSeason("Naruto Unleashed: The Complete Series 3"), M.episodeFilters(1, 1).isBatchSeason("Show Complete (CZ)")], [true, true]);

  // ================= 2: třímístný rozsah =================
  eq("bareEpisodes: „E001 - E220“ je rozsah", [M.bareEpisodes(NAR), M.bareEpisodes("Show E01-E04"), M.bareEpisodes("Dannemora E01 - Part 1")], [[], [], [1]]);
  eq("Naruto E001 - E220 pro S01E01: balík, ne epizoda", [M.episodeFilters(1, 1).matchesExactEpisode(NAR), M.episodeFilters(1, 1).isBatchSeason(NAR), M.episodeFilters(1, 220).matchesExactEpisode(NAR)], [false, true, false]);
  eq("hasAnyEpisode: rozsah ne, holé „E20“ ano (Bleach)", [M.episodeFilters(1, 1).hasAnyEpisode(NAR), M.episodeFilters(1, 1).hasAnyEpisode("Bleach - E20(JP+CZtit)")], [false, true]);

  // ================= 3: hledání a replay (Šippúden S20E02 / S01E21, Naruto S04E02) =================
  DB = [
    [h(1), SHIP, "Seriál"], [h(2), SHIP32, "Seriál"], [h(3), "Naruto: Šippúden / Naruto Shippuuden E01-E500 (2007-2017)", "Seriál"],
    [h(10), NAR, "Seriál"], [h(11), NARC, "Seriál"], [h(12), "Naruto 001-220 + Movies (2002)(CZ titulky)[HEVC]", "Seriál"]
  ];
  const ST = { en: "Naruto Shippūden", cz: "Naruto: Šippúden", sk: "Naruto: Shippūden", year: "2007", seasonYears: { 1: "2007", 20: "2015" } };
  skt._resetBreaker();
  let f = await findTorrents({ type: "series", season: 20, episode: 2, titles: ST });
  eq("hledání Šippúden S20E02: žádný balík E01-E500", [f.torrents.length, f.batchTorrents.length, reason(f, h(1))], [0, 0, "jiné díly (E01-E500, absolutní číslování)"]);
  f = await findTorrents({ type: "series", season: 1, episode: 21, titles: ST });
  eq("hledání Šippúden S01E21: všechny tři balíky", f.batchTorrents.map(t => t.hash).sort(), [h(1), h(2), h(3)]);
  const NT = { en: "Naruto", cz: "Naruto", sk: "Naruto", year: "2002", seasonYears: { 1: "2002" } };
  f = await findTorrents({ type: "series", season: 4, episode: 2, titles: NT });
  eq("hledání Naruto S04E02: nic", [f.torrents.length, f.batchTorrents.length], [0, 0]);
  f = await findTorrents({ type: "series", season: 1, episode: 1, titles: NT });
  eq("hledání Naruto S01E01: E001 - E220 mezi balíky, ne epizodami", [f.torrents.map(t => t.hash), f.batchTorrents.some(t => t.hash === h(10)), reason(f, h(10))], [[], true, "balík"]);
  const rec = { kind: "stream", type: "series", id: "tt0988824:20:2", year: "2007", seasonYear: "2015", titles: { en: ST.en, cz: ST.cz, sk: ST.sk }, torrents: [] };
  const judge = makeJudge(rec);
  eq("replay Šippúden S20E02", judge({ n: `Stiahni si Seriál ${SHIP} = CSFD 84%`, cat: "Seriál" }), { ok: false, r: "jiné díly (E01-E500, absolutní číslování)" });

  // ================= 4: HTML entity v ČSFD názvech =================
  eq("decodeEntities", [decodeEntities("Law &amp; Order"), decodeEntities("&quot;X&quot; &#39;Y&#39; &apos;Z&apos; &lt;&gt;"), decodeEntities("Tom &#38; Jerry &#x26; co"), decodeEntities("AT&T &foo; & bar")],
    ["Law & Order", "\"X\" 'Y' 'Z' <>", "Tom & Jerry & co", "AT&T &foo; & bar"]);
  const lo = await getCsfdForImdb("tt20869502", "series");
  eq("getCsfdForImdb: název dekódovaný", lo, { csfdId: 1300000, title: "Law & Order Toronto: Criminal Intent", year: 2024 });
  calls.length = 0;
  eq("getCsfdForImdb: starý záznam v paměti se dekóduje při čtení, bez dotazu", [(await getCsfdForImdb("tt5129510", "movie")).title, calls.length], ["Audrie & Daisy", 0]);
  const pc = await getCsfdTitle("series", 777);
  eq("getCsfdTitle: starý záznam v paměti dekódovaný", [pc.cz, pc.en, pc.all], ["Panty & Stocking", "Panty & Stocking with Garterbelt", ["Panty & Stocking", "Panty & Stocking with Garterbelt"]]);
  const tj = await getCsfdTitle("series", 888);
  eq("getCsfdTitle: entity v metadatech", [tj.cz, tj.en], ["Tom & Jerry \"Show\"", "The Tom & Jerry Show"]);
  eq("titlesFromMeta dekóduje", titlesFromMeta({ name: "A &amp; B", titlesOther: [] }, 1).cz, "A & B");
  // dotaz a přísná kontrola s dekódovaným názvem
  eq("dotaz z ČSFD názvu", M.buildSearchNames({ cz: lo.title }).cz[0], "Law Order Toronto Criminal Intent");
  eq("přísná kontrola: dekódovaný název pustí torrent, s entitou ne",
    [M.makeStrictTitleMatcher([lo.title])("Law & Order Toronto: Criminal Intent S01E01 (CZ)"), M.makeStrictTitleMatcher(["Law &amp; Order Toronto: Criminal Intent"])("Law & Order Toronto: Criminal Intent S01E01 (CZ)")],
    [true, false]);

  console.log(fail ? `\n${fail} FAIL` : "\nVŠE OK");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
