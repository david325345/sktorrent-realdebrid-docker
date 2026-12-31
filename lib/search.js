// Hledání torrentů na SKT pro IMDb titul (film / epizoda seriálu)
// SKT: hledá všechna slova dotazu (AND), ignoruje diakritiku, řadí od nejnovějších a stránkuje.
const { searchSKTPage, isPaused, pauseKind, breakerOpen, getTorrentCsfd, hasDetail, cachedCsfd, filterLikeSKT } = require("./skt");
const { episodeFilters, makeStrictTitleMatcher, makeBaseTitleMatcher, isCutTitle, makeSeriesYearCheck, dashShortNames, makeSeasonYearCheck, makeNoSeasonYearCheck, makeForeignPartCheck, lastKnownSeasonYear, buildSearchNames, filterYear, isMoviePack, latinName, normTitle, titleSegment, partNumbers, isMakingOf } = require("./matching");
const { delay } = require("./util");

const SEARCH_BUDGET_MS = +process.env.SKT_SEARCH_BUDGET_MS||25000;   // celkový čas na hledání (tvrdý limit, i pro dotazy čekající ve frontě), ať Stremio nevyprší
const ROUND_MIN_MS = Math.round(SEARCH_BUDGET_MS*0.32);              // 8 s: další kolo dotazů (název, stránka) nezačínat, když do konce rozpočtu zbývá míň
const MAX_PAGES = 3;              // kolik stránek číst u dotazů bez roku / holého názvu
const MAX_CONCURRENT = 4;         // nejvýš tolik hledání najednou (klienti, kteří předem načítají celé sezóny, by jinak zahltili SKT)
const MAX_DETAILS = 8;            // tituly csfd: — nejvýš tolik detailů torrentů (ČSFD odkaz) stažených za jedno hledání
const MAX_RESCUE = 4;             // IMDb tituly se známým ČSFD ID — nejvýš tolik detailů sporných torrentů (záchrana)
const MAX_VETO = 3;               // IMDb tituly se známým ČSFD ID — nejvýš tolik detailů torrentů s cizí částí názvu (veto)
const DETAIL_CONCURRENCY = 2;

// ============ Omezení souběžných hledání ============
let active=0;
const waiters=[];
function acquire(maxWaitMs, background){
    if(active<MAX_CONCURRENT){ active++; return Promise.resolve(true); }
    if(background||maxWaitMs<=0) return Promise.resolve(false);
    return new Promise(res=>{
        const w={ res };
        w.timer=setTimeout(()=>{ const i=waiters.indexOf(w); if(i>=0) waiters.splice(i,1); res(false); },maxWaitMs);
        waiters.push(w);
    });
}
function release(){
    const w=waiters.shift();
    if(w){ clearTimeout(w.timer); w.res(true); }      // místo rovnou předá dalšímu (active se nemění)
    else active--;
}
const timeLeft=(started)=>SEARCH_BUDGET_MS-(Date.now()-started);
const raceDeadline=(promise,ms,fallback)=>new Promise(res=>{
    const t=setTimeout(()=>res(fallback),Math.max(0,ms));
    promise.then(v=>{ clearTimeout(t); res(v); },()=>{ clearTimeout(t); res(fallback); });
});

// Povolené kategorie SKT (vše ostatní se vynechá). Prázdná kategorie projde.
const ALLOWED = {
    movie:  /film|dokument/i,                              // Filmy CZ/SK dabing, Filmy s titulkami, HD/Blu-ray/UHD/3D Filmy, Filmy Kreslené…, Dokument
    series: /seri[aá]l|po[rř]ad|dokument|kreslen/i         // Seriál, TV Pořad, Dokument, Filmy Kreslené (animované seriály)
};

/** background=true (předhledání dalšího dílu): když nejsou volná místa, nehledá se vůbec */
async function findTorrents(opts){
    const started=Date.now();
    const got=await acquire(SEARCH_BUDGET_MS-ROUND_MIN_MS-1000,!!opts.background);
    if(!got){
        if(opts.background) return null;
        console.log(`[SKT] ⏳ Příliš mnoho souběžných hledání — vzdávám po ${Date.now()-started} ms`);
        return { torrents:[], batchTorrents:[], epTag:"", names:[], seasonYear:null, ms:Date.now()-started, sktDown:true,
                 audit:{ queries:[{ q:"", p:0, n:0, err:"fronta hledání", ms:Date.now()-started }], torrents:[] } };
    }
    const queued=Date.now()-started;
    if(queued>=100) console.log(`[SKT] ⏳ Hledání čekalo ${queued} ms na volné místo`);
    try{ return await findTorrentsInner(opts,started,queued); }
    finally{ release(); }
}

async function findTorrentsInner({ type, season, episode, titles, sktUid, sktPass, background }, started, queuedMs){
    const overBudget=()=>timeLeft(started)<=0;
    // Chyby SKT (timeout, výpadek, 403/429): po 2 skutečných chybách po sobě (bez úspěšného dotazu mezi nimi) se další
    // dotazy nezkouší. Při otevřeném jističi nebo pauze po 403/429 hledání pokračuje — dotazy se zeptají jen paměti
    // (výsledky z dřívějška se použijí), ostatní hned skončí chybou bez dotazu na SKT (ty se do 2 chyb nepočítají).
    let failedInRow=0;
    const sktFailing=()=>failedInRow>=2;
    const stop=()=>sktFailing()||overBudget();
    const canStartRound=()=>!stop()&&timeLeft(started)>=ROUND_MIN_MS;
    const allowed=ALLOWED[type==="series"?"series":"movie"];

    // Archiv hledání: každý torrent ze SKT s verdiktem a důvodem, plus provedené dotazy
    const audit=new Map(), queries=[];
    const mark=(t,ok,reason)=>{
        const prev=audit.get(t.hash);
        if(prev&&prev.ok&&!ok) return;              // jednou prošel (jiným názvem/dotazem) = prošel
        audit.set(t.hash,{ t, ok, reason });
    };

    // Jedna stránka výsledků, jen povolené kategorie. Dotaz se utne nejpozději s koncem rozpočtu hledání.
    // low = méně důležitý dotaz (přednačtení dalšího dílu, SK / zkrácený název, další stránka): v limitu rychlosti
    // SKT nechá poslední místa hlavním dotazům (skt.js)
    const page=async(q,p=0,low=false)=>{
        const t0=Date.now();
        const r=await raceDeadline(searchSKTPage(q,sktUid,sktPass,p,{ low:!!(low||p>0||background) }),timeLeft(started),{ items:[], hasMore:false, err:"limit hledání" });
        const rec={ q, p, n:r.items.length, more:r.hasMore, ms:r.cached?"cache":(r.ms??Date.now()-t0) };
        if(r.wait) rec.wait=r.wait;
        // diagnostika falešné „další stránky“: surový počet položek, nejvyšší číslo stránky v HTML, text jejího odkazu
        if(!r.cached&&Number.isFinite(r.raw)){ rec.raw=r.raw; rec.mp=r.mp; if(r.mpText!==undefined) rec.mpText=r.mpText; }
        if(r.rl) rec.rl=r.rl;                     // čekání v limitu rychlosti addonu (ms)
        if(r.probeWait) rec.probeWait=r.probeWait;      // čekání na zkušební dotaz jističe
        if(r.firstErr) rec.retry=r.firstErr;      // rychlá chyba SKT (ne výpadek) a jeden opakovaný pokus
        if(r.pause) rec.pause=r.pause;            // tenhle dotaz spustil pauzu (s) po 403 / 429 (Retry-After)
        if(r.err){
            rec.err=r.err; if(r.msg) rec.msg=r.msg;
            if(!r.skipped||r.firstErr) failedInRow++;    // dotaz přeskočený kvůli pauze / jističi se nepočítá
            else rec.skip=true;                          // na SKT se vůbec neposlal
        }else failedInRow=0;
        queries.push(rec);
        const items=r.items.filter(t=>!t.cat||allowed.test(t.cat));
        const dropped=r.items.filter(t=>t.cat&&!allowed.test(t.cat));
        dropped.forEach(t=>mark(t,false,`kategorie mimo (${t.cat})`));
        if(dropped.length) console.log(`[SKT]   ⏭️ kategorie mimo ${type}: ${[...new Set(dropped.map(t=>t.cat))].join(", ")} (${dropped.length})`);
        await verifyCsfd(items);
        return { items, raw:r.items, hasMore:r.hasMore, err:r.err };
    };
    // Varianta „dotaz + slova“ vyhodnocená z výsledků dotazu bez dalšího dotazu na SKT (SKT hledá všechna slova jako
    // podřetězce, takže výsledky varianty jsou podmnožinou ve stejném pořadí). Do archivu jako dotaz „lokálně“.
    const localPage=(q,from,extra)=>{
        if(from.err) return { items:[], raw:[], hasMore:false };
        const raw=filterLikeSKT(from.raw,extra);
        queries.push({ q, p:0, n:raw.length, more:false, ms:"lokálně" });
        // partial = odvozeno z neúplných výsledků (dotaz, ze kterého se vyhodnocuje, má další stránku)
        return { items:raw.filter(t=>!t.cat||allowed.test(t.cat)), raw, hasMore:false, partial:!!from.hasMore };
    };

    let torrents=[], batchTorrents=[], noSeasonTorrents=[];
    const isSeries=type==="series"&&season!==undefined&&episode!==undefined;
    const f=isSeries?episodeFilters(season,episode):null;
    // Český název z ČSFD, pokud není jen useknutým začátkem názvu z TMDB („Další“ × „Další (ne)zdary Cliffa Boothe“)
    const csfdTitle=titles.csfdTitle&&!isCutTitle(titles.csfdTitle,[titles.cz,titles.en,titles.sk,titles.original,titles.title,...(titles.alt||[])])
        ?titles.csfdTitle:null;
    const movieYear=(type==="movie"&&titles.year)?String(titles.year).replace(/[–-].*$/,"").trim():"";
    // Hlavní názvy filmu — rok, který je jejich součástí („1917“, „Blade Runner 2049“), kontrola roku nepočítá
    const yearNames=[titles.en,titles.title,titles.original,titles.cz,titles.sk,csfdTitle];
    const addBatch=(list)=>{ for(const t of list) if(!batchTorrents.some(b=>b.hash===t.hash)&&!torrents.some(e=>e.hash===t.hash)) batchTorrents.push(t); };

    const { en, cz, sk }=buildSearchNames(titles);
    // Pořadí hledání: nejdřív český název (SKT je CZ/SK, uploadeři ho dávají skoro vždy), pak anglický,
    // pak zkrácené varianty. Anglický se použije, když český chybí, je stejný, nebo nic nenajde.
    // Přísná kontrola názvu: torrent musí nést celý některý z našich názvů z TMDB (ne jen slovo z něj).
    // Nezávisí na tom, kterým názvem se zrovna hledalo.
    // + alternativní názvy z TMDB začínající naším názvem („Arcane: League of Legends“) — jen pro porovnání, nehledá se jimi
    const allNames0=[titles.en,titles.title,titles.original,titles.cz,titles.sk,...(titles.all||[]),...(titles.alt||[])];   // nelatinkové se očistí v matcheru
    // + krátký název před „ - “ („KonoSuba“ z „KONOSUBA - God's blessing…“) — hledá se jím i platí v přísné kontrole
    // + český název z ČSFD (IMDb tituly, z csfd-ratings) — „Melania Rea: Případ, který otřásl Itálií“
    const allNames=[...allNames0,...dashShortNames([titles.en,titles.cz]),...(csfdTitle?[csfdTitle]:[])];
    // U filmů platí shoda jen za dvojtečkou („Vysoké Tatry: V srdci divočiny“) jen s rokem v názvu torrentu
    // Filmy navíc (jen s přesně sedícím rokem): vynechaný střed názvu, prohozené části kolem dvojtečky
    const strictRaw=makeStrictTitleMatcher(allNames,{ colonNeedsYear:type!=="series", filmYear:movieYear||null });
    // Tituly csfd: — ČSFD ID z detailu torrentu má přednost před názvem: sedí → projde i s jiným názvem,
    // jiné ID → vypadne i se stejným názvem (remake, jiný seriál stejného jména), bez odkazu → přísná kontrola názvu.
    // IMDb tituly se známým ČSFD ID (z csfd-ratings): záchrana — sporný torrent (neprošel kontrolou názvu, ale začíná
    // naším názvem) projde, když ČSFD v detailu sedí; a úzké veto — torrent, který prošel jen přes jednu část názvu,
    // zatímco jiná část za „/“ je cizí název („Mistr iluze / Deception“), vypadne, když je v detailu jiné ČSFD.
    // Ostatní torrenty, které projdou názvem, kvůli ČSFD nevypadnou.
    const csfdOnly=titles.source==="csfd";
    const ourCsfd=titles.csfdId?Number(titles.csfdId):null;
    const ourNorm=[...new Set(allNames.map(latinName).filter(Boolean).map(normTitle).filter(n=>n.length>=3))];
    const ourParts=partNumbers(allNames);
    const startsWithOurName=(t)=>titleSegment(t.name,t.cat,new Set(),ourParts).split(/(?<!\d)\/|\/(?!\d)|\|/)
        .some(p=>{ const n=normTitle(p); return ourNorm.some(o=>n.startsWith(o+" ")); });
    const csfdOf=new Map();          // hash → ČSFD ID z detailu (null = detail odkaz nemá)
    const csfdByName=new Map();      // název torrentu → ČSFD ID (kontrola názvu dostává jen název)
    const csfdState=(name)=>{
        if(!ourCsfd||!csfdByName.has(name)) return null;
        const c=csfdByName.get(name);
        return c===null?null:c===ourCsfd?"match":"other";
    };
    const foreignPart=makeForeignPartCheck(allNames,strictRaw);
    // ČSFD veto podle cizí části názvu: detail jednoho torrentu „Mistr iluze / …“ s jiným ČSFD platí pro všechny torrenty
    // se stejnou cizí částí (bez dalšího detailu — limit detailů na hledání i limit rychlosti SKT). Když některý se stejnou
    // částí odkazuje na naše ČSFD, tahle část se nepoužije.
    const partCsfd=new Map();        // cizí část („mistr iluze“) → Set ČSFD ID z detailů
    const learnPart=(t,c)=>{ if(c===null||c===undefined) return; for(const p of foreignPart.parts(t.name,t.cat)){ if(!partCsfd.has(p)) partCsfd.set(p,new Set()); partCsfd.get(p).add(c); } };
    const partVeto=(name,cat)=>{
        if(!partCsfd.size) return null;
        for(const p of foreignPart.parts(name,cat)){ const ids=partCsfd.get(p); if(ids&&!ids.has(ourCsfd)) return { id:[...ids][0], part:p }; }
        return null;
    };
    const vetoed=(name,cat)=>{
        const st=csfdState(name);
        if(st==="other") return csfdOnly||foreignPart(name,cat);
        return st!=="match"&&!!partVeto(name,cat);
    };
    const strict=(name,cat,opts)=>{
        const st=csfdState(name);
        if(st==="match") return true;
        if(vetoed(name,cat)) return false;
        return strictRaw(name,cat,opts);
    };
    const nameReason=(t)=>{
        if(!vetoed(t.name,t.cat)) return "název nesedí";
        if(csfdState(t.name)==="other") return `jiné ČSFD (${csfdByName.get(t.name)})`;
        const pv=partVeto(t.name,t.cat);
        return `jiné ČSFD (${pv.id}, podle „${pv.part}“)`;
    };
    // Veto jen u torrentů, které by jinak prošly (naše epizoda / balík / bez sezóny, u filmu sedící rok)
    const wouldPass=(t)=>isSeries?(f.matchesExactEpisode(t.name)||f.isBatchSeason(t.name)||f.isNoSeasonCandidate(t.name)):filterYear([t],movieYear,yearNames).length>0;
    let detailsLeft=csfdOnly?MAX_DETAILS:MAX_RESCUE, vetoLeft=MAX_VETO, dActive=0, detailsSent=0;
    const dWait=[];
    const dAcquire=()=>dActive<DETAIL_CONCURRENCY?(dActive++,Promise.resolve()):new Promise(r=>dWait.push(r));
    const dRelease=()=>{ const w=dWait.shift(); if(w) w(); else dActive--; };
    async function verifyCsfd(items){
        if(!ourCsfd) return;
        // csfd: nejdřív torrenty, které projdou kontrolou názvu (potvrdit / vyřadit), pak ostatní (záchrana jiného názvu);
        // IMDb tituly: sporné torrenty (neprošly kontrolou názvu, ale začínají naším názvem) a torrenty s cizí částí názvu
        const cand=[];
        // Detaily v paměti (zjištěné dřív, bez dotazu na SKT) platí pro všechny torrenty stránky — i jiné díly, aby se
        // veto podle části názvu dozvědělo hned („Mistr iluze / Deception E01“ při hledání E02). Do archivu jdou taky.
        for(const t of items){
            if(csfdOf.has(t.hash)||(t.cat&&!allowed.test(t.cat))) continue;
            const c=cachedCsfd(t.hash);
            if(c!==undefined){ csfdOf.set(t.hash,c); csfdByName.set(t.name,c); learnPart(t,c); }
        }
        for(const t of items){
            if(csfdOf.has(t.hash)||(t.cat&&!allowed.test(t.cat))) continue;
            const pass=strictRaw(t.name,t.cat);
            const kind=csfdOnly?"csfd":!pass?(startsWithOurName(t)?"rescue":null):(wouldPass(t)&&foreignPart(t.name,t.cat)?"veto":null);
            if(kind) cand.push({ t, pass, kind });
        }
        cand.sort((a,b)=>(b.pass?1:0)-(a.pass?1:0));
        // Veto: nejdřív po jednom torrentu od každé cizí části („mistr iluze“, „majster iluzie“), pak ostatní — limit
        // detailů pokryje víc částí a jeden detail bez odkazu nezablokuje celou část
        const seenParts=new Set(), dup=[];
        const order=cand.filter(c=>{
            if(c.kind!=="veto") return true;
            const ps=foreignPart.parts(c.t.name,c.t.cat);
            if(ps.some(p=>!seenParts.has(p))){ ps.forEach(p=>seenParts.add(p)); return true; }
            dup.push(c); return false;
        }).concat(dup);
        // Pauza / jistič: jen detaily z paměti
        const offline=breakerOpen()||isPaused(sktUid,sktPass);
        const jobs=[];
        for(const { t, kind } of order){
            if(csfdOf.has(t.hash)) continue;
            if(stop()) break;
            if(!hasDetail(t.hash)){
                if(offline) continue;
                if(kind==="veto"){ if(partVeto(t.name,t.cat)||vetoLeft<=0) continue; vetoLeft--; }    // část už známá → bez detailu
                else{ if(detailsLeft<=0) continue; detailsLeft--; }
                detailsSent++;
            }
            csfdOf.set(t.hash,undefined);            // rozpracováno (ať ho souběžná stránka nestahuje znovu)
            jobs.push(dAcquire().then(async()=>{
                const c=stop()?undefined:await raceDeadline(getTorrentCsfd(t.hash,sktUid,sktPass),timeLeft(started),undefined);
                if(c===undefined) csfdOf.delete(t.hash);
                else{ csfdOf.set(t.hash,c); csfdByName.set(t.name,c); learnPart(t,c); }
            }).finally(dRelease));
        }
        await Promise.all(jobs);
    }
    // Kolekce („Predator 1-5“) nemá v názvu číslo pokračování → u kolekcí název bez čísel (rok hlídá rozsah);
    // u názvů jen z čísel („24“, „12 12 12“) nezbude nic → kolekce názvem neprojde
    const strictBase=makeBaseTitleMatcher(allNames);
    // Zkrácené názvy (část před „:“ / „ - “) jen když je přísná kontrola sama pustí — jinak by dotazy na
    // „2 světová válka“ / „Cyberpunk“ vracely jen torrenty, které stejně neprojdou (a plný název najde SKT i tak)
    const names=[];
    const primary=new Set([cz[0],en[0],sk[0]].filter(Boolean));
    const usable=(n)=>primary.has(n)||strict(n,"")||(type!=="series"&&strictBase(n,""));
    // Tituly jen na ČSFD (převážně česká a slovenská tvorba): CZ, SK, pak anglický / originál — nejvýš 3 názvy
    // (bez EN názvu dá buildSearchNames český název mezi „en“ — proto cz[0]||en[0])
    // IMDb tituly: český název z ČSFD (když se liší od TMDB) hned po CZ a EN
    const csfdQ=!csfdOnly&&csfdTitle?buildSearchNames({ cz:csfdTitle }).cz[0]:null;
    const order=csfdOnly?[cz[0]||en[0],sk[0],en[0],...cz.slice(1),...en.slice(1)]:[cz[0],en[0],csfdQ,...cz.slice(1),...en.slice(1),...sk];
    const seenNorm=new Set();
    for(const n of order){
        if(!n||names.includes(n)||!usable(n)||(csfdOnly&&names.length>=3)) continue;
        const k=normTitle(n); if(seenNorm.has(k)) continue;
        seenNorm.add(k); names.push(n);
    }
    const mainNames=new Set(names.slice(0,2));       // CZ + EN (u csfd: CZ + SK) — hlavní dotazy v limitu rychlosti

    // ============ FILM ============
    const matchesMovie=(t)=>!isMakingOf(t.name,allNames)&&(strict(t.name,t.cat)||(isMoviePack(t.name)&&strictBase(t.name,t.cat)));
    // Vyhodnocení jedné stránky výsledků filmu (verdikty do archivu, nalezené do torrents)
    function judgeMovie(q,p,r){
        const byYear=r.items.filter(t=>csfdState(t.name)==="match"||filterYear([t],movieYear,yearNames).length);
        const byTitle=byYear.filter(t=>matchesMovie(t));
        r.items.forEach(t=>{
            if(!byYear.includes(t)) mark(t,false,`rok nesedí (${(t.name.match(/\b(19|20)\d{2}\b/g)||[]).join(",")})`);
            else if(!byTitle.includes(t)) mark(t,false,isMakingOf(t.name,allNames)?"dokument o filmu":nameReason(t));
            else mark(t,true,isMoviePack(t.name)?"kolekce":"film");
        });
        console.log(`[SKT] 🎞️ "${q}"${p?` str. ${p+1}`:""}: ${r.items.length} → rok ${byYear.length} → název ${byTitle.length}`);
        r.items.filter(t=>!byYear.includes(t)).slice(0,3).forEach(t=>console.log(`[SKT]   ⏭️ rok: "${t.name.slice(0,90)}"`));
        byYear.filter(t=>!byTitle.includes(t)).slice(0,3).forEach(t=>console.log(`[SKT]   ⏭️ název: "${t.name.slice(0,90)}"`));
        for(const t of byTitle) if(!torrents.some(x=>x.hash===t.hash)) torrents.push(t);
    }
    async function movieQuery(name,q,maxPages){
        for(let p=0;p<maxPages&&(p===0?canStartRound():!stop());p++){
            const r=await page(q,p,true);
            judgeMovie(q,p,r);
            if(torrents.length||!r.hasMore) break;
            await delay(300);            // jen mezi stránkami téhož dotazu
        }
    }

    if(!isSeries&&names.length&&canStartRound()){
        // 0. Holé názvy (CZ, EN, SK) souběžně. „Název rok“ je jejich podmnožinou — vyhodnotí se z výsledků holého názvu
        //    bez dalšího dotazu; na SKT jde jen u názvu s plnou stránkou (starší film může být pohřbený pod novinkami).
        //    SKT omezuje rychlost (429): film, který na SKT není, stojí 2–3 dotazy místo 4–6.
        const qs=names.slice(0,3);
        const rs=await Promise.all(qs.map((q,i)=>page(q,0,i>=2)));
        // 1. Název + rok (přesné), vyhodnocení v pořadí názvů (CZ, EN, SK)
        if(movieYear){
            const ys=await Promise.all(qs.map((n,i)=>{
                const q=`${n} ${movieYear}`;
                return rs[i].hasMore&&canStartRound()?page(q,0,i>=2):localPage(q,rs[i],movieYear);
            }));
            ys.forEach((r,i)=>judgeMovie(`${qs[i]} ${movieYear}`,0,r));
            // Další (zkrácené) názvy s rokem až potom, po jednom
            for(const name of names.slice(3)){
                if(torrents.length||!canStartRound()) break;
                await movieQuery(name,`${name} ${movieYear}`,1);
            }
        }
        // 2. Název bez roku (rok na SKT se může lišit o ±1): první stránky už jsou (krok 0), vyhodnocení v pořadí názvů;
        //    další stránky jen u prvního názvu, kde SKT má víc stránek.
        //    Letošní a loňský film jen 1 stránka — SKT řadí od nejnovějších a s rokem by ho našel už krok 1.
        if(!torrents.length){
            const recent=movieYear&&parseInt(movieYear)>=new Date().getFullYear()-1;
            const maxPages=recent?1:MAX_PAGES;
            rs.forEach((r,i)=>judgeMovie(qs[i],0,r));
            const more=rs.findIndex(r=>r.hasMore);
            if(!torrents.length&&more>=0){
                for(let p=1;p<maxPages&&!torrents.length&&canStartRound();p++){
                    await delay(300);
                    const r=await page(qs[more],p);
                    judgeMovie(qs[more],p,r);
                    if(!r.hasMore) break;
                }
            }
            for(const name of names.slice(3)){
                if(torrents.length||!canStartRound()) break;
                await movieQuery(name,name,maxPages);
            }
        }
    }

    // ============ SERIÁL ============
    // Verdikt pro archiv (withNoSeason: krok 3, kde se berou i torrenty bez sezóny v názvu)
    let titleSeen=0;      // kolik torrentů toho titulu (jakýkoli díl) SKT pod daným názvem vrátilo
    // Jiný seriál stejného jména: torrent jen s roky před začátkem našeho seriálu („Most / Bron (2011)“ pro „MOST!“ 2019)
    const tooOld=isSeries?makeSeriesYearCheck(titles.year,allNames):()=>null;
    // Torrent bez sezóny v názvu jen s roky před premiérou hledané sezóny = starší řada
    const seasonYear=isSeries?(titles.seasonYears||{})[season]:null;
    const seasonAfter=isSeries?lastKnownSeasonYear(titles.seasonYears,season):null;   // sezóna novější než TMDB zná
    const beforeSeason0=isSeries?makeSeasonYearCheck(seasonYear,season,allNames,{ lastKnownYear:seasonAfter, seriesYear:titles.year }):()=>null;
    // + torrent bez sezóny s jediným rokem, který není rokem premiéry ani hledané sezóny („Django (2024)“ pro seriál 2023)
    const otherYear=isSeries?makeNoSeasonYearCheck(seasonYear,titles.year,allNames):()=>null;
    const beforeSeason=(n)=>beforeSeason0(n)||otherYear(n);
    const noSeasonOk=(t)=>f.isNoSeasonCandidate(t.name)&&strict(t.name,t.cat,{ whole:true })&&!beforeSeason(t.name);
    // Pojistka u holého „E05“ (bez sezóny): jediný rok jiný než premiéra i hledaná sezóna = nejspíš díl jiné řady
    // („Bleach: Thousand Year Blood War - E01 (2022)“ pro Bleach S01E01). Bez roku sezóny z TMDB platí rok premiéry.
    const bareYearCheck=isSeries?makeNoSeasonYearCheck(seasonYear||titles.year,titles.year,allNames):()=>null;
    const bareYear=(n)=>isSeries&&f.bareOnly(n)?bareYearCheck(n):null;
    const isEpisode=(n)=>f.matchesExactEpisode(n)&&!bareYear(n);
    const judgeSeries=(items,matchesTitle,withNoSeason)=>items.forEach(t=>{
        if(!strict(t.name,t.cat)) return mark(t,false,nameReason(t));
        const old=csfdState(t.name)==="match"?null:tooOld(t.name);
        if(old) return mark(t,false,old);
        titleSeen++;
        if(f.matchesExactEpisode(t.name)){
            const by=bareYear(t.name);
            return by?mark(t,false,by.replace("bez sezóny","holý díl")):mark(t,true,"epizoda");
        }
        if(f.isBatchSeason(t.name)) return mark(t,true,"balík");
        if(withNoSeason&&f.isNoSeasonCandidate(t.name)){
            if(!strict(t.name,t.cat,{ whole:true })) return mark(t,false,"bez sezóny, název jen částečně");
            const before=beforeSeason(t.name);
            return before ? mark(t,false,before) : mark(t,true,"balík (bez sezóny v názvu)");
        }
        mark(t,false,f.rejectReason(t.name));
    });
    const matchesTitle=(t)=>strict(t.name,t.cat)&&(csfdState(t.name)==="match"||!tooOld(t.name));
    const fit=(items)=>items.filter(t=>matchesTitle(t));
    const addEps=(list)=>{ for(const t of list) if(!torrents.some(x=>x.hash===t.hash)) torrents.push(t); };
    const take=(r)=>{ const found=fit(r.items); addEps(found.filter(t=>isEpisode(t.name))); addBatch(found.filter(t=>f.isBatchSeason(t.name))); };
    // Holý název a „seri“: i torrenty bez sezóny v názvu („Kompletní seriál“, „Svět ve válce (1973)“) — ve výpisu až na konci
    const takeNoSeason=(items)=>{
        judgeSeries(items,matchesTitle,true);
        for(const t of fit(items).filter(noSeasonOk))
            if(!noSeasonTorrents.some(x=>x.hash===t.hash)){ noSeasonTorrents.push(t); console.log(`[SKT] 📦 +bez sezóny: "${t.name.slice(0,80)}"`); }
    };
    // Máme balík právě naší sezóny? (komplet „1-8. serie“ nestačí — pak se hledá dál)
    const haveSeasonPack=()=>batchTorrents.some(t=>f.isSeasonPack(t.name));

    // 1. kolo jednoho názvu: holý název + „S01E07“, „S01“, „seri“ (1. stránky)
    async function seriesRound1(name){
        const low=!mainNames.has(name);       // SK / zkrácený název — v limitu rychlosti méně důležitý
        const qSeri=`${name} seri`;     // „1. serie“, „2. séria“, „série“ (SKT hledá části slov, bez diakritiky)
        // Nejdřív jen holý název. Výsledky „název S01E01“, „název S01“ a „název seri“ jsou jeho podmnožinou — když holý
        // název nemá další stránku, vyhodnotí se varianty z jeho výsledků bez dalších dotazů (1 dotaz místo 4, SKT
        // omezuje rychlost — 429). Jen při plné stránce (~11 % hledání) se varianty pošlou na SKT, souběžně.
        const bare=await page(name,0,low);
        const [ep,se,seri]=bare.hasMore&&canStartRound()
            ?await Promise.all([ page(`${name} ${f.epTag}`,0,low), page(`${name} ${f.seTag}`,0,low), page(qSeri,0,low) ])
            :[localPage(`${name} ${f.epTag}`,bare,f.epTag), localPage(`${name} ${f.seTag}`,bare,f.seTag), localPage(qSeri,bare,"seri")];
        for(const r of [ep,se,bare,seri]) take(r);
        judgeSeries(ep.items,matchesTitle,false);
        judgeSeries(se.items,matchesTitle,false);
        takeNoSeason(bare.items); takeNoSeason(seri.items);
        // Další stránky holého názvu a „seri“ se nečtou, když 1. kolo nemá nic z našeho titulu A všechny tři varianty
        // jsou úplné (bez další stránky a chyby): titul na SKT s označením dílu ani sezóny není a další stránky obecného
        // názvu nesou jen cizí tituly (Crusade: Indiana Jones … Last Crusade, Batman: Caped Crusader). Platí pro všechny
        // sezóny; dřívější pravidlo „nová sezóna = jen 1. stránka“ bez podmínky úplnosti ztratilo „Lov / The Hunt /
        // Traqués 1. serie“ z 2. stránky „Lov seri“ (lov ⊂ love).
        const variantsComplete=[ep,se,seri].every(r=>!r.hasMore&&!r.err&&!r.partial);
        const skipMore=variantsComplete&&![ep,se,bare,seri].some(r=>r.items.some(t=>strict(t.name,t.cat)));
        return { name, qSeri, bare, seri, skipMore };
    }
    // Další stránky holého názvu a „název seri“ jednoho názvu — dokud nemáme balík naší sezóny (1. stránky už vyhodnotilo 1. kolo)
    async function seriesMore(st){
        const more=async(q,first)=>{
            if(st.skipMore){
                if(first.hasMore) console.log(`[SKT]   ⏭️ 1. kolo bez našeho titulu, varianty úplné — „${q}“: další stránky se nečtou`);
                return;
            }
            let r=first, p=0;
            while(true){
                if(haveSeasonPack()||!r.hasMore||++p>=MAX_PAGES||!canStartRound()) break;
                await delay(300);        // jen mezi stránkami téhož dotazu
                r=await page(q,p);
                takeNoSeason(r.items); take(r);
            }
        };
        await Promise.all([ more(st.name,st.bare), more(st.qSeri,st.seri) ]);
    }

    if(isSeries){
        // Nejdřív 1. kolo názvů po řadě, stránkuje se až potom. Název, jehož 1. kolo má náš titul, se stránkuje hned a další
        // názvy se nehledají (titul pod ním na SKT je). Když náš titul nemá 1. kolo žádného názvu, stránkují se názvy po řadě
        // jako dřív — hlavní dotazy dalšího názvu tak nečekají na 2.–3. stránky cizích titulů obecného názvu a nevyčerpají
        // je limit rychlosti (Čas / Time: „cas“ ⊂ Casino, Castle Rock, Kolo času…). Když název s titulem díl nenajde,
        // projdou se i stránky odložených názvů (stejné pokrytí jako dřív).
        const found=()=>torrents.length||batchTorrents.length||noSeasonTorrents.length;
        const pending=[];
        let titled=null;
        for(const name of names){
            if(!canStartRound()) break;
            const seen=titleSeen;
            const st=await seriesRound1(name);
            if(titleSeen>seen){ titled=st; break; }
            pending.push(st);
            if(found()||stop()) break;
        }
        if(titled) await seriesMore(titled);
        for(const st of pending){
            if(found()||stop()||(!titled&&titleSeen)) break;     // bez titulu v 1. kole: jako dřív, dokud se titul neukáže
            await seriesMore(st);
        }
    }

    // ČSFD veto podle části názvu se mohlo dozvědět až z pozdější stránky / jiného názvu → přijaté projít znovu
    if(partCsfd.size){
        const late=(list)=>list.filter(t=>{
            if(!vetoed(t.name,t.cat)) return true;
            audit.set(t.hash,{ t, ok:false, reason:nameReason(t) });
            return false;
        });
        torrents=late(torrents); batchTorrents=late(batchTorrents); noSeasonTorrents=late(noSeasonTorrents);
    }
    for(const t of noSeasonTorrents) addBatch([t]);       // až za balíky se sezónou
    batchTorrents=batchTorrents.filter(b=>!torrents.some(t=>t.hash===b.hash));
    // Hledání se vůbec nespustilo a SKT je v pauze / jistič je otevřený → zapsat do archivu jako chybu
    if(!queries.length&&(breakerOpen()||isPaused(sktUid,sktPass))) queries.push({ q:"", p:0, n:0, ms:0, err:breakerOpen()?"jistič":pauseKind(sktUid,sktPass) });
    // Nic nenalezeno a aspoň jeden dotaz skončil chybou SKT → nejde o „titul na SKT není“. Když jsou jedinou „chybou“
    // dotazy přeskočené limitem rychlosti addonu (SKT na všechny poslané odpověděl) → sktDown:"limit" („moc hledání“)
    const errs=queries.filter(q=>q.err);
    const sktDown=!torrents.length&&!batchTorrents.length&&errs.length?(errs.every(q=>q.err==="limit addonu")?"limit":true):false;
    console.log(`[SKT] Výsledek: ${torrents.length} ${isSeries?"epizod":"filmů"}, ${batchTorrents.length} balíků (${Date.now()-started} ms)${sktDown==="limit"?" — ⏳ limit rychlosti addonu (SKT odpovídá)":sktDown?" — ⚠️ SKT neodpovídá":""}`);
    return { torrents, batchTorrents, epTag:f?.epTag||"", names, seasonYear:seasonYear||null, ...(seasonAfter?{ seasonAfter }:{}), ms:Date.now()-started,
             ...(sktDown?{ sktDown }:{}), ...(queuedMs>=100?{ queuedMs }:{}), ...(detailsSent?{ details:detailsSent }:{}),
             ...(ourCsfd?{ csfdOf:new Map([...csfdOf].filter(([,v])=>v!==undefined)) }:{}),
             audit:{ queries, torrents:[...audit.values()] } };
}

module.exports = { findTorrents, ALLOWED, SEARCH_BUDGET_MS, MAX_CONCURRENT };
