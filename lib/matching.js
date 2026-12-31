// Párování názvů torrentů / souborů na titul, sezónu a epizodu
const { removeDiacritics, isVideo, isSample, basename, normalizeQuery } = require("./util");

const pad = (n)=>String(n).padStart(2,"0");
const escRe = (s)=>String(s).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");

// „Komplet“ a jeho tvary (na textu bez diakritiky): komplet, kompletni/kompletní, kompletna/kompletná, kompletny, kompletne, complete
const KOMPLET_RE=/\b(?:komplet(?:n[iyae])?|complete)\b/i;

// ============ Víc sezón v jednom torrentu ============
// Vrátí množinu sezón (aspoň 2), nebo null. Rozpozná:
//   S01-S04, S1-S2, S01 - S03            (obě s „S“)
//   Season 1-4, Série 1-3, Season 1 & 2, Season 1, 2 a 3, Sezóna 1+2
//   1-5. série, 1.-5 serie, 1. - 7. séria, 1. a 2. série, 1.+2. serie, 1-3 Season
// Za rozsahem nesmí následovat epizoda/díl („Season 1 - 04“ = epizoda 4, ne sezóny 1–4).
const SEP=String.raw`\s*(?:[-–&+,]|\ba\b|\band\b|\bi\b)\s*`;
const WORD=String.raw`(?:seasons?|seri[ea]|sezon[ay]?|rada|rady)`;
const NOT_EPISODE=String.raw`(?!\s*\.?\s*(?:e\d|ep|dil|diel|cast|epizod))`;
const RE_WORD_FIRST=new RegExp(String.raw`\b${WORD}\s*((?:\d{1,2})(?:${SEP}\d{1,2})+)(?!\d)${NOT_EPISODE}`,"g");
const RE_NUM_FIRST=new RegExp(String.raw`(?<![\d.])((?:\d{1,2})\s*\.?(?:${SEP}\d{1,2}\s*\.?)+)\s*${WORD}\b`,"g");
function addRange(set, a, b){
    if(b>=a&&b-a<=40) for(let i=a;i<=b;i++) set.add(i); else { set.add(a); set.add(b); }
}
function parseList(txt){
    // „1-4“, „1 & 2“, „1, 2 a 3“ → množina; pomlčka = rozsah, ostatní = výčet
    const set=new Set();
    const parts=txt.split(/\s*(?:[&+,]|\ba\b|\band\b|\bi\b)\s*/);
    for(const p of parts){
        const m=p.match(/(\d{1,2})\s*\.?\s*(?:[-–]\s*(\d{1,2}))?/);
        if(!m) continue;
        if(m[2]!==undefined) addRange(set,+m[1],+m[2]); else set.add(+m[1]);
    }
    return set;
}
function seasonSet(name){
    const n=removeDiacritics(String(name||"")).toLowerCase();
    const set=new Set();
    // S01-S04 / S1-S2
    for(const m of n.matchAll(/(?<![a-z0-9])s(\d{1,2})\s*[-–]\s*s(\d{1,2})(?![0-9]|\s?e\d)/g)) addRange(set,+m[1],+m[2]);
    // Season 1-4 / Season 1 & 2 / Série 1, 2 a 3
    for(const m of n.matchAll(RE_WORD_FIRST)){
        if(/^\d{1,2}\s+[-–]\s+(?:0\d|\d{2})$/.test(m[1])) continue;    // „Season 1 - 04“ / „Season 2 - 13“ = epizoda (anime)
        for(const x of parseList(m[1])) set.add(x);
    }
    // 1-5. série / 1. a 2. série / 1.+2. serie
    for(const m of n.matchAll(RE_NUM_FIRST)) for(const x of parseList(m[1])) set.add(x);
    return set.size>=2?set:null;
}
function fmtSeasons(set){
    const a=[...set].sort((x,y)=>x-y);
    const contiguous=a.every((v,i)=>i===0||v===a[i-1]+1);
    return contiguous?`S${pad(a[0])}-S${pad(a[a.length-1])}`:a.map(v=>`S${pad(v)}`).join(",");
}

// Samostatné „E20“ (ne S01E20, ne E-AC3): hranice „ne písmeno/číslice“ na obou stranách, tedy i před „(“ a na konci
const BARE_EP=/(?<![a-z0-9])E\d{2,3}(?![a-z0-9])/i;
const BARE_EP_G=/(?<![a-z0-9])E(\d{2,3})(?![a-z0-9])/gi;
// Rozsah dílů „E01-E04“, „E01-10“, i třímístný „E001 - E220“ (Naruto) — balík, ne díl
const EP_RANGE=/E\d{2,3}\s*-\s*E?\d{2,3}/i;
/** Čísla holých dílů v názvu („E01 - Part 1“ → [1]); rozsah „E01-E04“ je balík → [] */
const bareEpisodes=(name)=>EP_RANGE.test(String(name||""))?[]:[...String(name||"").matchAll(BARE_EP_G)].map(m=>parseInt(m[1],10));

// Absolutní číslování dílů bez sezóny: „Bleach 1-109 (CZ)“, „Bleach 110-135“. Konec rozsahu má 2–3 číslice
// a je větší než začátek; nesmí za ním být „série/film/díl“ (to jsou jiné vzory) a název nesmí nést sezónu.
const ABS_RANGE=/(?<![a-z\d.])(\d{1,3})\s*[-–]\s*(\d{2,3})(?![\d.]|\s*\.?\s*(?:seri|season|sezon|rada|film|movie|dil|diel|cast|epizod|p\b))/gi;
function absoluteRange(name){
    const n=removeDiacritics(String(name||""));
    if(seasonMarkers(n).size) return null;
    for(const m of n.matchAll(ABS_RANGE)){
        const a=+m[1], b=+m[2];
        if(b>a) return { from:a, to:b, index:m.index };
    }
    return null;
}

// ============ Filtry torrentů podle názvu (výsledky hledání SKT) ============
function episodeFilters(season, episode){
    const sn=String(season);
    const seTag=`S${pad(season)}`;
    const epTag=`S${pad(season)}E${pad(episode)}`;
    const exactRe=new RegExp(`(?<![a-z0-9])S0*${season}\\s?E0*${episode}(?!\\d)`,"i");
    const exactRangeRe=new RegExp(`(?<![a-z0-9])S0*${season}\\s?E0*${episode}\\s*-\\s*E?\\d`,"i");

    // Přesně naše epizoda (S01E05, ne S01E050 ani rozsah S01E05-E08 — ten je balík)
    // „1.díl“ / „2. diel“ / „3. část“ = epizoda N — jen bez označení jiné sezóny (u 1. sezóny nebo když je naše sezóna v názvu)
    const dilRe=(n)=>new RegExp(`(?<![\\d.])0*${n}\\s*\\.?\\s*(?:dil|diel|cast|epizoda)\\b`,"i");
    const anyDilRe=/(?<![\d.])\d{1,3}\s*\.?\s*(?:dil|diel|cast|epizoda)\b/i;
    const dilSeasonOk=(name)=>{ const ss=seasonMarkers(name); return ss.size===0?season===1:ss.has(season)&&ss.size===1; };
    // „N. díl / část“ neplatí, když název nese holé „E07“ s jiným číslem („E07 - Part 7 - 1. cast“ = půlka 7. dílu)
    const matchesDil=(name)=>{
        const n=removeDiacritics(name);
        if(!dilRe(episode).test(n)||!dilSeasonOk(name)) return false;
        const b=bareEpisodes(name);
        return !b.length||b.includes(episode);
    };
    // Holé „E05“ (bez SxxEyy, ne rozsah) = 5. díl za stejných podmínek jako „5. díl“: bez značky sezóny jen 1. sezóna,
    // se značkou jen naše sezóna („2. serie E05“). War Factories „E01 - Nemecke letectvi“, Dannemora „E01 - Part 1“.
    const matchesBare=(name)=>bareEpisodes(name).includes(episode)&&dilSeasonOk(name);
    const matchesSE=(name)=>exactRe.test(name)&&!exactRangeRe.test(name);
    const matchesExactEpisode=(name)=>matchesSE(name)||matchesDil(name)||matchesBare(name);
    // Shoda jen přes holé „E05“ (pro pojistku roku v search.js — seriál s víc řadami, kde uploader píše jen E05)
    const bareOnly=(name)=>!matchesSE(name)&&!matchesDil(name)&&matchesBare(name);

    // Název obsahuje nějakou epizodu naší sezóny (ne rozsah)
    const hasAnyEpisode=(name)=>{
        if(new RegExp(`(?<![a-z0-9])S0*${season}\\s?E\\d{1,3}`,"i").test(name)) return true;
        if(/(?<![\dx])\d{1,2}x\d{2,3}(?![\dp])/i.test(name)) return true;          // 1x05 (ne 1920x1080)
        if(BARE_EP.test(name)&&!EP_RANGE.test(name)) return true;                  // „- E20(JP+CZtit)“, „… E21“ na konci
        if(anyDilRe.test(removeDiacritics(name))) return true;                     // 2.díl
        return false;
    };

    // Rozsah epizod v názvu: S01E01-E10 / E01-E10 / E01-10 → balík jen když obsahuje naši epizodu
    const episodeRange=(name)=>{
        const m=name.match(/(?:(?<![a-z0-9])S(\d{1,2}))?[ ._\-]?E(\d{1,3})\s*-\s*E?(\d{1,3})(?!\d)/i);
        if(!m) return null;
        const s=m[1]!==undefined?parseInt(m[1]):null;
        return { season:s, from:parseInt(m[2]), to:parseInt(m[3]) };
    };

    // Rozsah bez sezóny („E01-E500“, „E001 - E220“) platí za stejných podmínek jako holé „E05“: bez značky sezóny
    // jen 1. sezóna, se značkou jen naše („2. serie E01-E10“). U anime s absolutním číslováním (Naruto: Šippúden
    // E01-E500) by jinak S20E02 pustil 2. díl celé série.
    const rangeSeasonOk=(name,r)=>r.season!==null?r.season===season:dilSeasonOk(name);

    const isBatchSeason=(name)=>{
        const r=episodeRange(name);
        if(r){
            if(!rangeSeasonOk(name,r)) return false;
            return episode>=r.from&&episode<=r.to;
        }
        // Víc sezón v jednom torrentu (S01-S04, S1-S2, Season 1-4, Season 1 & 2, 1-5. série, 1. a 2. série)
        const multi=seasonSet(name);
        if(multi) return multi.has(season)&&!hasAnyEpisode(name);
        const up=name.toUpperCase();
        const norm=removeDiacritics(name).toLowerCase();
        const hasSe=new RegExp(`(?<![A-Z0-9])${seTag}(?!\\d)`).test(up)
            ||(new RegExp(`(^|\\W)${sn}\\s*\\.?\\s*s[eé]ri[ea]`,"i")).test(name)
            ||(new RegExp(`s[eé]ri[ea][\\s._]*${sn}(\\W|$)`,"i")).test(name)
            ||(new RegExp(`(^|\\W)${sn}\\s*\\.?\\s*serie`,"i")).test(norm)
            ||(new RegExp(`(season|sezona)[\\s._]*0*${sn}(\\W|$)`,"i")).test(norm);
        if(hasSe&&!hasAnyEpisode(name)) return true;
        // „Komplet“ bez sezóny, nebo s naší sezónou — „(S01)…(Complete)“ pro S02 ne.
        // I české/slovenské tvary: „Kompletní / Kompletni seriál“, „Kompletná séria“, „kompletny“
        if(KOMPLET_RE.test(norm)&&!hasAnyEpisode(name)){
            // „Naruto (001-220) [Complete Series]“ = absolutní číslování → jako „Bleach 1-109“ jen 1. sezóna
            const ab=absoluteRange(name);
            if(ab) return season===1&&ab.from===1&&episode<=ab.to;
            const ss=seasonMarkers(name);
            if(ss.size===0||(ss.size===1&&ss.has(season))) return true;
        }
        return false;
    };

    // Torrent bez sezóny/epizody v názvu (např. „Seriál 1-5“) — může obsahovat naši sezónu
    const isNoSeasonCandidate=(name)=>{
        if(matchesExactEpisode(name)||isBatchSeason(name)) return false;
        if(seasonSet(name)) return false;                       // víc sezón, ale ne ta naše
        if(hasAnyEpisode(name)) return false;
        if(episodeRange(name)) return false;
        // Značka jiné sezóny i v tvaru „[Serie.12]“, „Season_3“, „(Serie 2)“
        const marks=seasonMarkers(name);
        if(marks.size&&!marks.has(season)) return false;
        // Absolutní číslování dílů („Bleach 1-109“) — jen 1. sezóna a jen rozsah od 1. dílu
        const ab=absoluteRange(name);
        if(ab) return season===1&&ab.from===1&&episode<=ab.to;
        const up=name.toUpperCase();
        const norm=removeDiacritics(name).toLowerCase();
        const sMatch=up.match(/(?<![A-Z0-9])S(\d{2})(?!\d)/g);
        if(sMatch&&!sMatch.some(s=>s===seTag)) return false;
        const czMatch=norm.match(/(\d+)\s*\.?\s*serie/i);
        if(czMatch&&czMatch[1]!==sn) return false;
        const cleanForNum=norm.replace(/\b(19|20)\d{2}\b/g,"").replace(/\b\d{3,4}p\b/g,"").replace(/\b\d+\s*(gb|mb|kb)\b/gi,"");
        const numMatch=cleanForNum.match(/(?:^|\s|[/\-])0*(\d{1,2})(?:\s|$|[/\-\.])/g);
        if(numMatch){
            const seasonNums=numMatch.map(n=>parseInt(n.trim().replace(/[^0-9]/g,""))).filter(n=>n>=1&&n<=30);
            if(seasonNums.length>0&&!seasonNums.includes(season)) return false;
        }
        return true;
    };

    // Proč torrent pro naši epizodu neprošel (pro archiv hledání)
    const rejectReason=(name)=>{
        const r=episodeRange(name);
        if(r){
            if(r.season!==null&&r.season!==season) return `jiná sezóna (S${pad(r.season)})`;
            if(!rangeSeasonOk(name,r)){
                const ss=[...seasonMarkers(name)].sort((a,b)=>a-b);
                return ss.length?`jiná sezóna (${ss.map(x=>`S${pad(x)}`).join(",")})`:`jiné díly (E${pad(r.from)}-E${pad(r.to)}, absolutní číslování)`;
            }
            return `balík bez naší epizody (E${pad(r.from)}-E${pad(r.to)})`;
        }
        const se=name.match(/(?<![a-z0-9])S(\d{1,2})\s?E(\d{1,3})(?!\d)/i);
        if(se) return +se[1]!==season?`jiná sezóna (S${pad(+se[1])}E${pad(+se[2])})`:`jiný díl (S${pad(+se[1])}E${pad(+se[2])})`;
        const x=name.match(/(?<![\dx])(\d{1,2})x(\d{2,3})(?![\dp])/i);
        if(x) return `jiný díl (${x[1]}x${x[2]})`;
        const be=name.match(BARE_EP);
        if(be) return `jiný díl (${be[0].toUpperCase()})`;
        const ab=absoluteRange(name);
        if(ab) return `jiné díly (${ab.from}-${ab.to}, absolutní číslování)`;
        const multi0=seasonSet(name);
        if(multi0&&!multi0.has(season)) return `jiné sezóny (${fmtSeasons(multi0)})`;
        const sTags=(name.toUpperCase().match(/(?<![A-Z0-9])S(\d{2})(?!\d)/g)||[]);
        if(sTags.length&&!sTags.includes(seTag)) return `jiná sezóna (${[...new Set(sTags)].join(",")})`;
        const nn=removeDiacritics(name).toLowerCase();
        const cz=nn.match(/(\d+)\s*\.?\s*seri[ea]/);
        if(cz&&cz[1]!==sn) return `jiná sezóna (${cz[1]}. série)`;
        const sw=nn.match(/\b(seri[ea]|season|sezona)[\s._]*(\d{1,2})(?!\d)/);
        if(sw&&+sw[2]!==season) return `jiná sezóna (${sw[1]} ${sw[2]})`;
        const dl=removeDiacritics(name).match(anyDilRe);
        if(dl) return `jiný díl (${dl[0].replace(/\s+/g," ").trim()})`;
        return "nesedí sezóna/epizoda";
    };

    // Balík právě naší sezóny (S02, „2. série“, „Season 2“) — ne komplet více sezón („1-8. serie“, S01-S08)
    const isSeasonPack=(name)=>{
        if(!isBatchSeason(name)) return false;
        if(seasonSet(name)) return false;                       // komplet více sezón
        const norm=removeDiacritics(name).toLowerCase();
        if(/s\d{1,2}\s*-\s*s?\d{1,2}/i.test(name)||/\d+\s*\.?\s*[-–]\s*\d+\s*\.?\s*(seri|season|sezon)/.test(norm)) return false;
        return new RegExp(`(?<![A-Z0-9])${seTag}(?!\\d)`).test(name.toUpperCase())
            ||new RegExp(`(^|\\W)${sn}\\s*\\.?\\s*(seri|sezon)`).test(norm)
            ||new RegExp(`(seri[ea]|season|sezona)[\\s._]*${sn}(\\W|$)`).test(norm);
    };

    return { seTag, epTag, matchesExactEpisode, bareOnly, hasAnyEpisode, isBatchSeason, isSeasonPack, isNoSeasonCandidate, rejectReason };
}

// ============ Ověření, že torrent patří k titulu ============
function titleWordsOf(name){
    const clean=removeDiacritics(name).replace(/['’]/g,"").replace(/S\d{2}E?\d{0,2}/gi,"").replace(/\d+x\d+/g,"").trim();
    return clean.toLowerCase().replace(/[^a-z0-9\s]/g," ").split(/\s+/).filter(w=>w.length>=2||/^\d$/.test(w));   // i číslo pokračování (Predator 2)
}

function makeTitleMatcher(searchName){
    const titleWords=titleWordsOf(searchName);
    const titleSet=new Set(titleWords);
    const phrase=titleWords.join(" ");
    const wordRe=(w)=>new RegExp(`(^|[^a-z0-9])${escRe(w)}([^a-z0-9]|$)`);
    const phraseRe=phrase?wordRe(phrase):null;

    return (tname)=>{
        if(titleWords.length===0) return true;
        let tn=removeDiacritics(tname).toLowerCase().replace(/['’]/g,"").replace(/[^a-z0-9\s\/\-\.]/g," ").replace(/\s+/g," ");
        tn=tn.replace(/^stiahni si\s+\w+\s+/i,"");
        const epPos=tn.search(/s\d{2}e\d{2}/i);
        if(epPos>=0){ const d=tn.indexOf(" - ",epPos); if(d>=0) tn=tn.slice(0,d); }
        // Ořízni za "=", "(", "csfd" nebo rokem, který NENÍ součástí názvu (Blade Runner 2049, 1917)
        let cut=tn.length;
        const stop=tn.search(/[=(]|\bcsfd\b/);
        if(stop>=0) cut=stop;
        for(const m of tn.matchAll(/\b(19|20)\d{2}\b/g)){
            if(m.index>=cut) break;
            if(!titleSet.has(m[0])){ cut=m.index; break; }
        }
        const titlePart=tn.slice(0,cut).trim();
        const parts=titlePart.split(/\s*\/\s*/).map(p=>p.replace(/[.\-]/g," ").replace(/\s+/g," ").trim());
        if(phraseRe&&parts.some(p=>phraseRe.test(p))) return true;
        if(titleWords.length>=2){
            return parts.some(p=>{
                if(!titleWords.every(w=>wordRe(w).test(p))) return false;
                const positions=titleWords.map(w=>p.search(wordRe(w)));
                return Math.max(...positions)-Math.min(...positions)<phrase.length+15;
            });
        }
        return parts.some(p=>wordRe(titleWords[0]).test(p));
    };
}

// Nelatinkové písmo (japonština, korejština, čínština, azbuka…). Název se z něj očistí;
// když zbudou méně než 3 písmena („ADポリス“ → „AD“), nepoužije se vůbec.
const NON_LATIN=/[\u0370-\u03ff\u0400-\u04ff\u0590-\u06ff\u0e00-\u0e7f\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/g;
// Latinská část se ponechá, jen když jí název ZAČÍNÁ („PSYREN サイレン“ → „PSYREN“). Zbytek uprostřed nebo na konci
// („舞-乙HiME“, „ゴブリンスレイヤー -GOBLIN'S CROWN-“, „ぬきたし the Animation“) není samostatný název — hledá se anglický z TMDB.
const NON_LATIN_CHAR=new RegExp(NON_LATIN.source);
function latinName(s){
    s=String(s||"");
    if(!NON_LATIN.test(s)){ NON_LATIN.lastIndex=0; return s; }
    NON_LATIN.lastIndex=0;
    const first=s.match(/[\p{L}\p{N}]/u)?.[0];
    if(!first||NON_LATIN_CHAR.test(first)) return "";
    // Latinský začátek, na který nelatinský znak navazuje uvnitř slova bez mezery („To LOVEる“), je půlka slova
    const i=s.search(NON_LATIN_CHAR);
    if(i>0&&/[\p{L}\p{N}]/u.test(s[i-1])) return "";
    const rest=s.replace(NON_LATIN," ").replace(/[^\p{L}\p{N}]+/gu," ").trim();
    return (rest.match(/[a-z]/gi)||[]).length>=3 ? rest : "";
}

// ============ Přísná kontrola názvu ============
// Torrent projde, jen když se část s názvem (CZ / EN oddělené „/“, „|“, „ - “) CELÁ shoduje
// s některým naším názvem z TMDB. „House“ ≠ „Fight House“ / „House of the Dragon“, „Runner“ ≠ „The Runner“.
const ROMAN={ ii:"2", iii:"3", iv:"4", v:"5", vi:"6", vii:"7", viii:"8", ix:"9", x:"10" };
function normTitle(s){
    return removeDiacritics(s).toLowerCase()
        .replace(/&/g," and ").replace(/['’`´]/g,"")
        .replace(/[^a-z0-9]+/g," ").trim()
        .split(" ").map(w=>ROMAN[w]||w).join(" ");
}
// Technické údaje, které smí zůstat za názvem (bez závorek)
const TECH=new Set(("cz sk en eng cze svk dabing dab titulky tit sub subs multi dual 480p 576p 720p 1080p 2160p 4k uhd hd fullhd sd "+
    "hdr hdr10 hdr10plus dv dovi sdr web webrip webdl dl bluray blu ray bdrip brrip dvdrip dvd hdtv tvrip remux hevc avc x264 x265 h264 h265 "+
    "aac ac3 eac3 dts atmos remastered extended uncut directors director cut edition special theatrical us uk proper repack internal").split(" "));

// Jiná lomítka, která uploadeři používají místo „/“ (⁄ U+2044, ∕ U+2215, ／ U+FF0F)
const SLASHES=/[\u2044\u2215\uff0f]/g;

// Část s názvem: bez „Stiahni si <kategorie>“, oříznutá u epizody/sezóny, roku (který není v názvu), závorek, „1. série“…
// Čísla „N. část / díl / diel“, která jsou součástí našich názvů („Ulice strachu – 3. část: 1666“) — u nich se
// název torrentu neutíná (jinak „3. cast“ = díl seriálu a z torrentu zbude jen „Ulice strachu - “)
function partNumbers(names){
    const out=new Set();
    for(const n of names||[]) for(const m of removeDiacritics(String(n||"")).toLowerCase().matchAll(/(?<![\d.])(\d{1,3})\s*\.?\s*(?:dil|diel|cast)\b/g)) out.add(String(+m[1]));
    return out;
}

// Náš název jen z číslic („1923“, „24“, „12 12 12“) na začátku torrentu nebo za „/“ se při hledání konce názvu
// zamaskuje stejně dlouhým písmenným řetězcem — jinak „1923 - 1. serie“ / „24 - 8. serie“ vypadá jako rozsah
// „1-5. série“ a z názvu nezbude nic. Délka se nemění, takže řez platí i pro původní řetězec.
function maskLeadNumbers(n, leadNums){
    if(!leadNums||!leadNums.size) return n;
    for(const num of leadNums){
        const re=new RegExp(`(^\\s*|[/|]\\s*)(${num.split(" ").join("[^a-z0-9]+")})(?![0-9])`,"gi");
        n=n.replace(re,(m,pre,hit)=>pre+"Q".repeat(hit.length));
    }
    return n;
}

// Závorka uvnitř našeho názvu („Další (ne)zdary Cliffa Boothe“, „(Ne)bezpečná dohoda“) torrent neusekne: náš název
// na začátku torrentu nebo za „/“ dostane místo „(“ a „)“ mezery (stejná délka) — jinak by z „Další (ne)zdary
// Cliffa Boothe / The Further…“ zbylo jen „Další“. parenNames = naše názvy se závorkou uprostřed (bez diakritiky).
const PAREN_SEP="[^a-z0-9()]*";
const parenPattern=(name)=>String(name).toLowerCase().split(/([()])|[^a-z0-9()]+/).filter(Boolean)
    .map(t=>t==="("?"\\(":t===")"?"\\)":t.replace(/[.*+?^${}|[\]\\]/g,"\\$&")).join(PAREN_SEP);
function maskOwnParens(n, parenNames){
    if(!parenNames||!parenNames.length) return n;
    for(const name of parenNames){
        const re=new RegExp(`(^\\s*|[/|]\\s*)(${parenPattern(name)})`,"gi");
        n=n.replace(re,(m,pre,hit)=>pre+hit.replace(/[()]/g," "));
    }
    return n;
}
// Náš název se závorkou uprostřed (za „)“ pokračuje text) — ne „Rosario Tijeras (Mexico)“ ani „Dune (2021)“
const hasInnerParen=(n)=>/\([^()]*\)\s*[^\s(]/.test(String(n||""));

function titleSegment(tname, cat, keepYears, keepParts, leadNums, parenNames){
    let s=String(tname||"").replace(/^\s*stiahni si\s+/i,"").replace(SLASHES,"/").trim();
    if(cat&&s.toLowerCase().startsWith(String(cat).toLowerCase())) s=s.slice(cat.length);
    const n=maskOwnParens(maskLeadNumbers(removeDiacritics(s),leadNums),parenNames);
    const cuts=[
        n.search(/[\[(={]/),
        n.search(/\bcsfd\b/i),
        n.search(/(?<![a-z0-9])s\d{1,2}(?:\s?e\d{1,3})?(?![a-z0-9])/i),           // S01E02 / S01 / S01-S03
        n.search(/(?<![\dx])\d{1,2}x\d{2,3}(?![\dp])/i),                           // 1x02
        n.search(/(?<![a-z0-9])e\d{2,3}(?![a-z0-9])/i),                            // E02
        n.search(/\b\d+\s*\.?\s*(?:seri[ea]|season|sezona|rada)\b/i),               // 2. série
        (()=>{ for(const m of n.matchAll(/(?<![\d.])(\d{1,3})\s*\.?\s*(?:dil|diel|cast|epizoda)\b/gi)) if(!keepParts||!keepParts.has(String(+m[1]))) return m.index; return -1; })(), // 1.díl
        n.search(/\b(?:season|serie|seria)[\s._]*\d/i),
        n.search(KOMPLET_RE),
        n.search(/\b\d+\s*\.?\s*[-–]\s*\d+\s*\.?\s*(?:film|movie|dil|diel|cast|seri|season)/i), // 1-5. filmů, 1.-5 serie
        absoluteRange(n)?.index??-1,                                               // Bleach 1-109
    ];
    for(const m of n.matchAll(/\b(19|20)\d{2}\b/g)) if(!keepYears.has(m[0])){ cuts.push(m.index); break; }
    const cut=Math.min(...cuts.filter(i=>i>=0),n.length);
    return s.slice(0,cut);
}

// colonNeedsYear (filmy): shoda jen části za dvojtečkou platí, jen když torrent nese rok (ten pak hlídá filterYear ±1)
function makeStrictTitleMatcher(names, { colonNeedsYear=false, filmYear=null }={}){
    const list=[...new Set((names||[]).map(latinName).filter(Boolean).map(normTitle).filter(Boolean))];
    // Filmy, jen když torrent nese přesně náš rok (ne ±1):
    //  a) vynechaný střed názvu — kus torrentu = souvislý začátek (1+ slov) + souvislý konec (2+ slov) našeho
    //     názvu o 5+ slovech („KonoSuba Legend of Crimson“ z „KonoSuba: God's Blessing on this Wonderful World! Legend of Crimson“)
    //  b) prohozené části kolem dvojtečky („Naruto the Movie: The Last“ pro „The Last: Naruto the Movie“)
    const fy=/^(19|20)\d{2}$/.test(String(filmYear||""))?String(filmYear):null;
    const longWords=fy?list.map(n=>n.split(" ")).filter(w=>w.length>=5):[];
    const swapped=new Set(fy?(names||[]).map(latinName).filter(n=>n&&n.includes(":")).map(n=>{
        const i=n.indexOf(":"); return normTitle(`${n.slice(i+1)} ${n.slice(0,i)}`);
    }).filter(Boolean):[]);
    const middleCut=(w)=>{
        if(w.length<3) return false;
        return longWords.some(W=>{
            if(w.length>=W.length) return false;
            for(let k=1;k<=w.length-2;k++){
                const j=w.length-k;
                if(w.slice(0,k).join(" ")===W.slice(0,k).join(" ")&&w.slice(k).join(" ")===W.slice(W.length-j).join(" ")) return true;
            }
            return false;
        });
    };
    //  c) vložené „Part 3“ / „3. část“ za naším názvem, když náš název číslo dílu nemá
    //     („Fear Street Part 3: 1666“ pro „Fear Street: 1666“)
    const PART_WORD=new Set(["part","cast","dil","diel","teil"]);
    const withoutPart=(w)=>{
        const out=[];
        for(let i=0;i<w.length;i++){
            if(PART_WORD.has(w[i])&&/^\d{1,2}$/.test(w[i+1]||"")){ i++; continue; }
            if(/^\d{1,2}$/.test(w[i])&&PART_WORD.has(w[i+1]||"")){ i++; continue; }
            out.push(w[i]);
        }
        return out;
    };
    const listSet=new Set(list);
    const fitsFilmVariant=(seg)=>{
        let w=normTitle(seg).split(" ").filter(Boolean);
        while(w.length&&TECH.has(w[w.length-1])) w.pop();
        if(!w.length) return false;
        if(swapped.has(w.join(" "))||middleCut(w)) return true;
        const w2=withoutPart(w);
        return w2.length<w.length&&w2.length>0&&listSet.has(w2.join(" "));
    };
    const keepYears=new Set(list.flatMap(n=>n.match(/\b(19|20)\d{2}\b/g)||[]));
    const keepParts=partNumbers(names);
    const leadNums=new Set(list.filter(n=>/^\d+(?: \d+)*$/.test(n)));        // názvy jen z číslic („1923“, „12 12 12“)
    const parenNames=[...new Set((names||[]).filter(hasInnerParen).map(n=>removeDiacritics(latinName(String(n)))).filter(Boolean))];
    const targets=new Set(list);
    // Náš název „The Batman“ smí v torrentu být i bez členu („Batman“) — opačně ne
    for(const n of list){ const m=n.match(/^(the|a|an) (.+)$/); if(m) targets.add(m[2]); }
    const longTargets=new Set([...targets].filter(n=>n.split(" ").length>=3));
    const fitsIn=(set)=>(seg)=>{
        let w=normTitle(seg).split(" ").filter(Boolean);
        if(!w.length) return false;
        if(set.has(w.join(" "))) return true;
        while(w.length&&TECH.has(w[w.length-1])) w.pop();          // jen technické údaje za názvem
        return w.length>0&&set.has(w.join(" "));
    };
    const fits=fitsIn(targets), fitsLong=fitsIn(longTargets);
    // whole=true: kus mezi „/“ musí sedět celý — bez dělení podle „ - “ / „ + “
    // (pro torrenty bez sezóny v názvu, kde „Kancl - Mini Série“ ≠ „Kancl“)
    // Jiný kus téhož názvu torrentu nese „náš název: podtitul“ / „náš název - podtitul“, který mezi našimi názvy
    // (ani alternativními z TMDB) není → jde o jiné dílo („Detective Conan: Zero's Tea Time“ = spin-off, ne Conan)
    const subtitledElsewhere=(parts,cur)=>parts.some(q=>{
        if(q===cur) return false;
        const m=q.match(/^(.*?)(?::|\s[-–—]\s)(.*)$/);
        if(!m||!fits(m[1])||!/[a-z]{2}/.test(normTitle(m[2]))) return false;
        return !targets.has(normTitle(q))&&!fits(q.replace(/\s[-–—]\s/g," "));
    });
    // Tatáž část má tvar „náš název - podtitul“ s podtitulem o 2+ slovech (ne technické údaje), který mezi našimi
    // názvy není, A torrent za „/“ nese jiný, cizí název → jiné dílo („Saint Seiya - Knights of the Zodiac /
    // Rytiri zverokruhu“ = remake z 2019). Bez cizího názvu za „/“ zůstává jako dřív („Arcane - League of Legends“,
    // „Vesničko má středisková - My Sweet Little Village“ = CZ - EN, „Dobrý voják Švejk - Poslušně hlásím“ = 2 filmy).
    const subtitledHere=(part,parts)=>{
        const pieces=part.split(/\s[-–—]\s/);
        if(pieces.length<2||!fits(pieces[0])) return false;
        const restRaw=pieces.slice(1).join(" ");
        if(fits(restRaw)) return false;                                   // „CZ název - EN název“
        const rest=normTitle(restRaw).split(" ").filter(w=>/[a-z]/.test(w)&&!TECH.has(w));
        if(rest.length<2||targets.has(normTitle(part))) return false;
        return parts.some(q=>q!==part&&/[a-z]{2}/i.test(removeDiacritics(q))&&!fits(q.replace(/\s[-–—]\s/g," ")));
    };
    return (tname, cat, { whole=false }={})=>{
        if(!targets.size) return true;
        const seg=titleSegment(tname,cat,keepYears,keepParts,leadNums,parenNames);
        // „/“ mezi číslicemi je součást názvu („Fahrenheit 9/11“, „24/7“), ne oddělovač CZ / EN
        const parts=seg.split(/(?<!\d)\/|\/(?!\d)|\|/);
        // 1) některý kus sedí celý
        if(parts.some(part=>fits(part.replace(/\s[-–—]\s/g," ")))) return true;
        // 1b) filmy s přesně sedícím rokem: vynechaný střed / prohozené části kolem dvojtečky
        if(fy&&new RegExp(`\\b${fy}\\b`).test(tname)&&parts.some(fitsFilmVariant)) return true;
        if(whole) return false;
        for(const part of parts){
            // 2) kus rozdělený podle „ - “ / „ + “ („Zlatá sedmdesátá + Zlatá devadesátá“) — ne u spin-offu
            if(part.split(/\s[-–—+]\s/).some(fits)&&!subtitledElsewhere(parts,part)&&!subtitledHere(part,parts)) return true;
            // 3) „Top Gear special: James May a lidové autíčko“ — část za dvojtečkou, jen u našich názvů o 3+ slovech
            if(longTargets.size&&part.includes(":")&&(!colonNeedsYear||/\b(19|20)\d{2}\b/.test(tname))&&fitsLong(part.slice(part.indexOf(":")+1).replace(/\s[-–—]\s/g," "))) return true;
        }
        return false;
    };
}

// ČSFD název useknutý na první „(“ (node-csfd-api: „Další“ z „Další (ne)zdary Cliffa Boothe“): je začátkem
// některého našeho názvu a za ním pokračuje závorka a další text. Takový název se nehledá a neplatí v přísné kontrole
// (holé „Další“ by pustilo cizí „Další / The Next (2026)“). „Rosario Tijeras“ u „Rosario Tijeras (Mexico)“ zůstává.
function isCutTitle(title, names){
    const t=removeDiacritics(String(title||"")).toLowerCase().trim();
    if(!t) return false;
    return (names||[]).some(n=>{
        const m=removeDiacritics(String(n||"")).toLowerCase();
        return m.startsWith(t)&&/^\s*\([^()]*\)\s*[^\s(]/.test(m.slice(t.length));
    });
}

// Kolekce („Predator 1-5“) nemá v názvu číslo pokračování → kontrola názvů bez 1–2místných čísel (rok hlídá rozsah).
// Název, ze kterého nic nezbude („24“, „21“, „12 12 12“), se vynechá; bez názvů kontrola nepustí nic
// (makeStrictTitleMatcher bez názvů pouští všechno).
function makeBaseTitleMatcher(names){
    const base=(names||[]).filter(Boolean).map(n=>String(n).replace(/(^|\s)\d{1,2}(?=\s|$)/g," ").trim())
        .filter(n=>normTitle(latinName(n)));
    return base.length?makeStrictTitleMatcher(base):()=>false;
}

// ============ Řazení: nejistý titul a sedící rok (seriály) ============
// Torrent bez roku, který vedle našeho názvu nese za „/“ jen cizí názvy („Most / Bron/Broen / The Bridge“ pro „MOST!“)
// je možná jiný seriál stejného jména → ve výpisu až za ostatními. „Dr. House / House M.D.“ ne (obsahuje náš název).
function makeForeignTitleCheck(names){
    const strict=makeStrictTitleMatcher(names);
    const ours=[...new Set((names||[]).map(latinName).filter(Boolean).map(normTitle).filter(Boolean))];
    return (tname, cat)=>{
        if(!ours.length||/\b(19|20)\d{2}\b/.test(tname)) return false;      // s rokem rozhoduje rok
        const seg=titleSegment(tname,cat,new Set());
        const parts=seg.split(/(?<!\d)\/|\/(?!\d)|\|/).map(x=>x.trim()).filter(x=>/[a-z]/i.test(removeDiacritics(x)));
        if(parts.length<2) return false;
        const others=parts.filter(p=>!strict(p,""));
        if(others.length===parts.length||!others.length) return false;
        return others.every(p=>{ const n=` ${normTitle(p)} `; return !ours.some(o=>n.includes(` ${o} `)); });
    };
}
// Torrent prošel kontrolou názvu jen přes jednu část za / před „/“, zatímco jiná část je cizí název, který žádný
// z našich názvů neobsahuje: „Mistr iluze / Deception S01 (2018)“ pro „Podvod / Deception“ (2013). Takový torrent
// může být jiné dílo stejného jména → u IMDb titulů rozhodne ČSFD z detailu torrentu. strict = přísná kontrola názvu.
// Vrací funkci (tname, cat) → true/false; .parts(tname, cat) → cizí části normalizované („mistr iluze“) pro ČSFD veto
// podle části názvu (search.js).
function makeForeignPartCheck(names, strict){
    const ours=[...new Set((names||[]).map(latinName).filter(Boolean).map(normTitle).filter(n=>n.length>=3))];
    const keepYears=new Set(ours.flatMap(n=>n.match(/\b(19|20)\d{2}\b/g)||[]));
    const keepParts=partNumbers(names);
    const foreignParts=(tname, cat)=>{
        if(!ours.length) return [];
        const seg=titleSegment(tname,cat,keepYears,keepParts);
        const parts=seg.split(/(?<!\d)\/|\/(?!\d)|\|/).map(x=>x.trim()).filter(x=>/[a-z]{2}/i.test(removeDiacritics(x)));
        if(parts.length<2) return [];
        const mine=parts.filter(p=>strict(p,""));
        if(!mine.length||mine.length===parts.length) return [];
        return parts.filter(p=>!mine.includes(p)).map(p=>normTitle(p).trim()).filter(n=>{ const w=` ${n} `; return !ours.some(o=>w.includes(` ${o} `)); });
    };
    const check=(tname, cat)=>foreignParts(tname,cat).length>0;
    check.parts=foreignParts;
    return check;
}
// Rok v názvu torrentu sedí s rokem seriálu / sezóny (±1, nebo ho pokrývá rozsah „2020-2023“)
function makeYearMatch(year){
    const y=parseInt(year);
    if(!y) return ()=>false;
    return (tname)=>{
        const n=String(tname||"");
        for(const m of n.matchAll(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g)) if(y>=+m[1]-1&&y<=+m[2]+1) return true;
        return (n.match(/\b(19|20)\d{2}\b/g)||[]).some(v=>Math.abs(+v-y)<=1);
    };
}

// ============ Hledané názvy ============
// SKT ignoruje diakritiku a interpunkci → varianty, které by vrátily totéž, se nehledají dvakrát

// „KONOSUBA - God's blessing on this wonderful world!“ → „KONOSUBA“: jednoslovná první část (aspoň 6 písmen)
// před „ - “ / „ – “ s podtitulem o aspoň 3 slovech je běžný krátký název (na SKT „KonoSuba - 2. serie“).
// Jen pomlčka, ne dvojtečka — „Cyberpunk: Edgerunners“ zůstává celé. Vrací krátké názvy (pro hledání i přísnou kontrolu).
function dashShortNames(names){
    const out=[];
    for(const n of names||[]){
        const m=String(n||"").match(/^\s*([^\s:]+)\s+[-–]\s+(.+)$/u);
        if(!m) continue;
        const first=m[1], rest=normTitle(m[2]);
        if((removeDiacritics(first).match(/[a-z]/gi)||[]).length<6) continue;
        if(normTitle(first).split(" ").length!==1) continue;
        if(rest.split(" ").filter(w=>/[a-z]/.test(w)).length<3) continue;
        if(!out.includes(first)) out.push(first);
    }
    return out;
}

// Název jen z číslic („1923“, „1917“, „24“, „12 12 12“) se hledá, když má číslo o 2+ číslicích —
// kratší slova SKT ignoruje („9-1-1“ → „9 1 1“ by byl prázdný dotaz; hledá se „Záchranáři L.A.“)
const hasQueryText=(s)=>/^[\d\s]+$/.test(s)?/\d{2}/.test(s):/[a-z]/i.test(s);

function buildSearchNames(titles){
    const seen=new Set(), enNames=[], czNames=[], skNames=[];
    const add=(arr,s)=>{
        s=normalizeQuery(latinName(s));                              // „PSYREN サイレン“ → „PSYREN“, „ADポリス“ → nic
        if(!hasQueryText(s)) return;
        const k=removeDiacritics(s).toLowerCase();
        if(s.length>=2&&!seen.has(k)){ seen.add(k); arr.push(s); }
    };
    const clean=(s)=>String(s||"").replace(/\(.*?\)/g,"").replace(/TV (Mini )?Series/gi,"").trim();
    const en=clean(titles.en||titles.title);
    if(en){
        add(enNames,en);
        if(en.includes(":")) add(enNames,en.split(":")[0]);
        if(/\s[-–]\s/.test(en)) add(enNames,en.split(/\s[-–]\s/)[0]);
    }
    const cz=clean(titles.cz);
    if(cz&&/[a-zA-Z]|\d{2}/.test(cz)){
        add(czNames,cz);
        if(cz.includes(":")) add(czNames,cz.split(":")[0]);
        if(/\s[-–]\s/.test(cz)) add(czNames,cz.split(/\s[-–]\s/)[0]);
    }
    // Slovenský název — u anime často romaji („Tensei Shitara Ken Deshita“), jinak SK překlad
    const sk=clean(titles.sk);
    if(sk&&/[a-zA-Z]|\d{2}/.test(sk)) add(skNames,sk);
    return { en:enNames, cz:czNames, sk:skNames };
}

// Filmy: rok v názvu torrentu musí sedět ±1, nebo ležet v rozsahu (1987-2022). Torrent bez roku projde.
// names: hlavní názvy titulu — rok, který je součástí názvu („1917“, „2012“, „Blade Runner 2049“), se nepočítá
// (jako u seriálů). Jen hlavní názvy bez závorek, ne alternativní („Halloween (1978)“ u remaku z 2018).
function filterYear(list, year, names){
    if(!year) return list;
    const y=parseInt(year);
    const own=new Set((names||[]).flatMap(n=>String(n||"").replace(/\(.*?\)/g," ").match(/\b(19|20)\d{2}\b/g)||[]));
    return list.filter(t=>{
        for(const m of t.name.matchAll(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g)){
            if(y>=parseInt(m[1])-1&&y<=parseInt(m[2])+1) return true;
        }
        const years=(t.name.match(/\b(19|20)\d{2}\b/g)||[]).filter(v=>!own.has(v));
        if(!years.length) return true;
        return years.some(v=>Math.abs(parseInt(v)-y)<=1);
    });
}

// Seriály: torrent, který nese jen roky starší než začátek seriálu (TMDB first_air_date) − 1, je jiný seriál
// stejného jména („Most / Bron (2011)“ pro „MOST!“ z roku 2019). Roky, které jsou součástí našich názvů
// („1923“), se nepočítají. Torrent bez roku projde. Vrací důvod odmítnutí, nebo null.
function makeSeriesYearCheck(startYear, names){
    const y=parseInt(startYear);
    if(!y) return ()=>null;
    const own=new Set((names||[]).flatMap(n=>String(n||"").match(/\b(19|20)\d{2}\b/g)||[]));
    return (tname)=>{
        const n=String(tname||"");
        for(const m of n.matchAll(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g)) if(parseInt(m[2])>=y-1) return null;
        const years=(n.match(/\b(19|20)\d{2}\b/g)||[]).filter(v=>!own.has(v));
        if(!years.length) return null;
        if(years.some(v=>parseInt(v)>=y-1)) return null;
        return `rok před začátkem seriálu (${[...new Set(years)].join(",")} < ${y})`;
    };
}

// Torrent bez sezóny v názvu pro sezónu > 1: když nese jen roky starší než premiéra hledané sezóny
// (TMDB seasons[].air_date), je to starší řada („Cyberpunk: Edgerunners (2022)“ pro S02 z roku 2026).
// Rozsah let, který rok sezóny obsahuje, projde. Vrací důvod odmítnutí, nebo null.
// Sezónu, kterou TMDB ještě nezná (chybí v seasons), ale je vyšší než poslední známá, bere jako novější:
// lastKnownYear = rok poslední známé nižší sezóny → odmítnou se torrenty s roky jen do toho roku
// („The Apothecary Diaries (2023-2025)“ pro S03, když TMDB zná S01 2023 a S02 2025).
// seriesYear: u starých seriálů (premiéra před 15+ lety) torrent bez sezóny, jehož jediný rok je rok premiéry
// seriálu, se neodmítne — SKT tak často značí celý seriál („Strážce moře / SeaQuest DSV (1993)“ pro S02 z 1994)
function makeSeasonYearCheck(seasonYear, season, names, { lastKnownYear, seriesYear }={}){
    const sy=parseInt(seriesYear);
    const oldSeries=sy>0&&new Date().getFullYear()-sy>15;
    let y=parseInt(seasonYear);
    const guessed=!y&&parseInt(lastKnownYear)>0;
    if(guessed) y=parseInt(lastKnownYear)+1;
    if(!y||!(season>1)) return ()=>null;
    const own=new Set((names||[]).flatMap(n=>String(n||"").match(/\b(19|20)\d{2}\b/g)||[]));
    return (tname)=>{
        const n=String(tname||"");
        for(const m of n.matchAll(/\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g)) if(parseInt(m[2])>=y) return null;
        const years=(n.match(/\b(19|20)\d{2}\b/g)||[]).filter(v=>!own.has(v));
        if(!years.length||years.some(v=>parseInt(v)>=y)) return null;
        if(oldSeries&&years.every(v=>parseInt(v)===sy)&&!seasonMarkers(n).size) return null;
        return guessed?`starší řada (roky do ${y-1}, S${String(season).padStart(2,"0")} je novější)`:`jiná sezóna (rok ${[...new Set(years)].join(",")} < ${y})`;
    };
}
// Torrent bez sezóny v názvu s jediným rokem: ten musí být rokem premiéry seriálu nebo hledané sezóny. Jiný rok =
// jiné dílo stejného jména nebo jiná řada („Django (2024)“ = dokument pro seriál z 2023). Rozsah let, torrent bez roku
// nebo s víc roky beze změny; roky, které jsou součástí našich názvů („1923“), se nepočítají. Vrací důvod, nebo null.
function makeNoSeasonYearCheck(seasonYear, seriesYear, names){
    const sy=parseInt(seasonYear), py=parseInt(seriesYear);
    if(!sy||!py) return ()=>null;
    const own=new Set((names||[]).flatMap(n=>String(n||"").match(/\b(19|20)\d{2}\b/g)||[]));
    return (tname)=>{
        const n=String(tname||"");
        if(/\b(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\b/.test(n)) return null;
        const years=[...new Set((n.match(/\b(19|20)\d{2}\b/g)||[]).filter(v=>!own.has(v)))];
        if(years.length!==1) return null;
        const y=parseInt(years[0]);
        return y===sy||y===py?null:`bez sezóny, jiný rok (${y})`;
    };
}
// Rok poslední známé sezóny nižší než hledaná, když hledaná v TMDB chybí (jinak null)
function lastKnownSeasonYear(seasonYears, season){
    if(!seasonYears||seasonYears[season]) return null;
    const lower=Object.keys(seasonYears).map(Number).filter(s=>s>0&&s<season);
    if(!lower.length) return null;
    return parseInt(seasonYears[Math.max(...lower)])||null;
}

// Dokument o natáčení filmu — pro hraný film jiné dílo, pokud náš název sám tohle nemá
const MAKING_OF=/\b(dokument o filmu|making of|o natacen[ii]|zakulisi|behind the scenes)\b/i;
function isMakingOf(tname, ourNames){
    if(!MAKING_OF.test(removeDiacritics(String(tname||"")))) return false;
    return !(ourNames||[]).some(n=>MAKING_OF.test(removeDiacritics(String(n||""))));
}

// Kolekce filmů v jednom torrentu (Predátor 1-5. filmů, (1987-2022), Trilogie, AVP I+II…)
function isMoviePack(name){
    const n=removeDiacritics(name).toLowerCase();
    if(/\b(19|20)\d{2}\s*[-–]\s*(19|20)\d{2}\b/.test(n)) return true;
    if(/\b\d+\s*[-–]\s*\d+\s*\.?\s*(film|movie|dil|diel|cast)/.test(n)) return true;
    if(/\b(kolekce|kolekcia|collection|trilogie|trilogia|trilogy|quadrilogy|tetralogie|pentalogie|saga|anthology)\b/.test(n)) return true;
    if(/\b(i+|\d)\s*\+\s*(i+|\d)\b/.test(n)) return true;
    return false;
}

// ============ Výběr souboru z torrentu ============
// Značky sezón v cestě (S02, Season 2, 2. série) — pro volné vzory epizod
function seasonMarkers(path){
    const s=new Set();
    const n=removeDiacritics(path);
    for(const m of n.matchAll(/(?<![a-z0-9])s(\d{1,2})(?=e\d|[^a-z0-9]|$)/gi)) s.add(+m[1]);
    for(const m of n.matchAll(/season[ ._\-]*(\d{1,2})(?!\d)/gi)) s.add(+m[1]);
    for(const m of n.matchAll(/(?<!\d)(\d{1,2})[ ._]*\.?[ ._]*seri[ea]/gi)) s.add(+m[1]);
    for(const m of n.matchAll(/seri[ea][ ._\-]*(\d{1,2})(?!\d)/gi)) s.add(+m[1]);
    return s;
}

const largest=(arr)=>arr.reduce((a,b)=>(b.size||0)>(a.size||0)?b:a);

/**
 * files: [{name (cesta), size, ...}]
 * Bez sezóny/epizody → největší video. Se sezónou/epizodou → jen skutečná shoda,
 * jinak null (žádný tichý fallback na jiný díl). Jediné video v torrentu se vrací vždy.
 */
function pickEpisodeFile(files, season, episode){
    let vids=(files||[]).filter(f=>isVideo(f.name));
    if(!vids.length) return null;
    const noSample=vids.filter(f=>!isSample(f.name));
    if(noSample.length) vids=noSample;
    if(season===undefined||episode===undefined||vids.length===1) return largest(vids);

    const S=season, e=`0*${episode}`;
    const strict=[
        new RegExp(`(?<![a-z0-9])s0*${S}[ ._\\-]*e${e}(?!\\d)`,"i"),
        new RegExp(`(?<![\\dx])${S}x${e}(?![\\dp])`,"i")
    ];
    for(const re of strict){
        const hit=vids.filter(f=>re.test(removeDiacritics(basename(f.name))));
        if(hit.length) return largest(hit);
    }
    // Volné vzory jen pro soubory bez značky jiné sezóny
    const cand=vids.filter(f=>{ const ss=seasonMarkers(f.name); return ss.size===0||ss.has(S); });
    const stem=(f)=>removeDiacritics(basename(f.name)).replace(/\.[a-z0-9]{2,4}$/i,"");
    const loose=[
        new RegExp(`(?<![a-z0-9])(?:e|ep|episode|dil|cast)[ ._\\-]*${e}(?:v\\d)?(?!\\d)`,"i"),
        new RegExp(`[ ._]-[ ._]*${e}(?:v\\d)?(?!\\d)`,"i"),
        new RegExp(`\\[${e}(?:v\\d)?\\]`,"i"),
        new RegExp(`(?<!\\d)${e}[ ._]*\\.?[ ._]*(?:dil|cast)`,"i"),
        new RegExp(`^${e}(?:v\\d)?(?!\\d)`,"i")
    ];
    for(const re of loose){
        const hit=cand.filter(f=>re.test(stem(f)));
        if(hit.length) return largest(hit);
    }
    // Holé číslo — jen když je jednoznačné
    const bare=new RegExp(`(?<![a-z0-9.])${e}(?![0-9.]|p\\b|bit|ch\\b|k\\b)`,"i");
    const hit=cand.filter(f=>bare.test(stem(f)));
    if(hit.length===1) return hit[0];
    return null;
}

/**
 * Výběr filmu z kolekce: 1) rok v cestě, 2) název v názvu souboru (ne pokračování „Predator 2“).
 * Nic nesedí → null (žádný tichý fallback na jiný film).
 */
function pickMovieFile(files, year, title){
    let vids=(files||[]).filter(f=>isVideo(f.name));
    if(!vids.length) return null;
    const noSample=vids.filter(f=>!isSample(f.name));
    if(noSample.length) vids=noSample;
    if(vids.length===1) return vids[0];
    const norm=(s)=>removeDiacritics(s).toLowerCase().replace(/\.[a-z0-9]{2,4}$/i,"").replace(/[^a-z0-9]+/g," ").trim();
    if(year){
        const re=new RegExp(`(^| )${year}( |$)`);
        const hit=vids.filter(f=>re.test(norm(f.name)));
        if(hit.length) return largest(hit);
    }
    const words=title?titleWordsOf(title).join(" "):"";
    if(words){
        const re=new RegExp(`(?:^| )${escRe(words)}(?= |$)(?: (\\S+))?`);
        const hit=vids.filter(f=>{
            const m=norm(basename(f.name)).match(re);
            return m&&!/^(\d{1,2}|ii|iii|iv|v|vi)$/.test(m[1]||"");
        });
        if(hit.length) return largest(hit);
    }
    return null;
}

/** sel: {} největší video | {season,episode} | {fileId} | {pack:true,year,title} film z kolekce */
function pickBySel(files, sel={}){
    if(sel.fileId!==undefined) return (files||[]).find(f=>String(f.id)===String(sel.fileId))||null;
    if(sel.pack) return pickMovieFile(files,sel.year,sel.title);
    return pickEpisodeFile(files,sel.season,sel.episode);
}
function selKey(sel={}){
    if(sel.fileId!==undefined) return `f${sel.fileId}`;
    if(sel.pack) return `m${sel.year||0}-${sel.title||""}`;
    if(sel.season!==undefined) return `e${sel.season}-${sel.episode}`;
    return "main";
}

module.exports = { bareEpisodes, makeNoSeasonYearCheck, makeForeignPartCheck, partNumbers, isMakingOf, lastKnownSeasonYear, dashShortNames, makeForeignTitleCheck, makeYearMatch, seasonSet, makeSeriesYearCheck, makeSeasonYearCheck, absoluteRange, episodeFilters, makeTitleMatcher, makeStrictTitleMatcher, makeBaseTitleMatcher, isCutTitle, normTitle, titleSegment, latinName, buildSearchNames, filterYear, isMoviePack, pickEpisodeFile, pickMovieFile, pickBySel, selKey, seasonMarkers, pad };
