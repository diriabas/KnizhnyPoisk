const VERSION = "4.9.1";
const OL = "https://openlibrary.org";
const UA = { "User-Agent": "KnizhnyPoisk/4.8 (https://diriabas.github.io/KnizhnyPoisk/)", "Accept": "application/json" };
const KNOWN_AUTHORS = { "пушкин": "OL47908A", "александр пушкин": "OL47908A", "александр сергеевич пушкин": "OL47908A", "а. с. пушкин": "OL47908A" };
const RU_NAMES = [
  [/tolstoy|tolstoi|толстой/i, "Лев Толстой"],
  [/dostoevsk|dostoyevsk|dostoievsk|достоевск/i, "Фёдор Достоевский"],
  [/pushkin|пушкин/i, "Александр Пушкин"],
  [/chekhov|чехов/i, "Антон Чехов"],
  [/gogol|гоголь/i, "Николай Гоголь"],
  [/turgenev|тургенев/i, "Иван Тургенев"],
  [/lermontov|лермонтов/i, "Михаил Лермонтов"],
  [/bulgakov|булгаков/i, "Михаил Булгаков"]
];
const MAX_AUTHOR_RECORDS = 3;
const WORKS_PAGE = 50;
const MAX_EDITION_CHECKS = 36;
const CONCURRENCY = 6;
const DEADLINE_MS = 7000;
const CACHE_TTL = 3600;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept"
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra }
  });
}

function norm(s) {
  return String(s || "").toLowerCase().replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9\s]/gi, " ").replace(/\s+/g, " ").trim();
}

const hasCyr = s => /[А-Яа-яЁё]/.test(s || "");

const BAD_TITLE = /^(глава|часть|черновик|черновики|комментари|примечани|предисловие|оглавление|содержание|список|антология|сборник)\b|черновик|комментари[ий]|примечани[яе]|\bглава\s+[\divxlc]+\b|\bстраница\b|\bстр\.\s*\d+/i;

async function getJson(url, signal) {
  const r = await fetch(url, { headers: UA, signal });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function pool(items, limit, fn, isTimeUp) {
  const out = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !isTimeUp()) {
      const idx = i++;
      try { out[idx] = await fn(items[idx]); } catch (e) { out[idx] = null; }
    }
  });
  await Promise.all(workers);
  return out;
}

function parseQuery(q) {
  const m = q.match(/^\s*(?:автор|author)\s*:\s*(.+)$/i);
  return m ? { mode: "author", value: m[1].trim() } : { mode: "title", value: q.trim() };
}

function displayName(olName, queryName) {
  for (const [re, ru] of RU_NAMES) {
    if (re.test(olName) || re.test(queryName)) return ru;
  }
  if (hasCyr(olName)) return olName;
  return hasCyr(queryName) ? queryName : olName;
}

async function resolveAuthors(name, signal) {
  if (/^OL\d+A$/i.test(name)) return [{ key: name.toUpperCase(), name }];
  const k = norm(name);
  if (KNOWN_AUTHORS[k]) return [{ key: KNOWN_AUTHORS[k], name }];
  const d = await getJson(`${OL}/search/authors.json?q=${encodeURIComponent(name)}&limit=10`, signal);
  const docs = (d.docs || []).filter(a => a.key && (a.work_count || 0) >= 5);
  if (!docs.length) return [];
  docs.sort((a, b) => (b.work_count || 0) - (a.work_count || 0));
  const top = docs[0];
  const topTokens = norm(top.name).split(" ");
  const same = docs.filter(a => {
    const t = norm(a.name).split(" ");
    return t.some(x => x.length > 3 && topTokens.includes(x)) && (a.work_count || 0) >= Math.max(5, (top.work_count || 0) * 0.05);
  });
  return same.slice(0, MAX_AUTHOR_RECORDS).map(a => ({ key: a.key.replace("/authors/", ""), name: a.name || name }));
}

function editionOk(e) {
  const langs = (e.languages || []).map(l => l && l.key).filter(Boolean);
  if (!langs.includes("/languages/rus")) return false;
  if (langs.length === 1) return true;
  return hasCyr(e.title);
}

function pickEdition(editions) {
  const rus = editions.filter(editionOk);
  if (!rus.length) return null;
  const score = e =>
    (e.ocaid ? 4 : 0) + (hasCyr(e.title) ? 2 : 0) + ((e.covers || []).some(c => c > 0) ? 1 : 0) +
    (e.description ? 1 : 0) + (e.publish_date ? 0.5 : 0);
  rus.sort((a, b) => score(b) - score(a));
  return rus[0];
}

function yearOf(s) {
  const m = String(s || "").match(/\d{4}/);
  return m ? m[0] : "";
}

function descText(d) {
  if (!d) return "";
  return (typeof d === "string" ? d : d.value || "").replace(/\s+/g, " ").trim().slice(0, 400);
}

async function authorSearch(name, deadline, errors) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), DEADLINE_MS);
  const isTimeUp = () => Date.now() > deadline;
  try {
    const authors = await resolveAuthors(name, ctl.signal);
    if (!authors.length) return [];
    const pages = authors.length > 1 ? 2 : 3;

    const rusKeys = new Set();
    try {
      const sq = encodeURIComponent(`author_key:${authors[0].key} AND language:rus`);
      const s = await getJson(`${OL}/search.json?q=${sq}&fields=key&limit=100`, ctl.signal);
      (s.docs || []).forEach(x => x.key && rusKeys.add(x.key));
    } catch (e) {}

    let works = [];
    for (const a of authors) {
      for (let p = 0; p < pages && !isTimeUp(); p++) {
        const d = await getJson(`${OL}/authors/${a.key}/works.json?limit=${WORKS_PAGE}&offset=${p * WORKS_PAGE}`, ctl.signal);
        const entries = d.entries || [];
        entries.forEach(e => { e._author = a; });
        works = works.concat(entries);
        if (entries.length < WORKS_PAGE) break;
      }
    }

    const seen = new Set();
    works = works.filter(w => {
      if (!w.key || seen.has(w.key)) return false;
      seen.add(w.key);
      return w.title && !BAD_TITLE.test(w.title);
    });

    const prio = w => (rusKeys.has(w.key) ? 2 : 0) + (hasCyr(w.title) ? 1 : 0);
    works.sort((a, b) => prio(b) - prio(a));
    const candidates = works.slice(0, MAX_EDITION_CHECKS);

    const results = await pool(candidates, CONCURRENCY, async w => {
      const d = await getJson(`${OL}${w.key}/editions.json?limit=50`, ctl.signal);
      const ed = pickEdition(d.entries || []);
      if (!ed) return null;
      const title = hasCyr(ed.title) ? ed.title : w.title;
      if (BAD_TITLE.test(title) || !hasCyr(title)) return null;
      const coverId = (ed.covers || []).find(c => c > 0) || (w.covers || []).find(c => c > 0);
      const oc = ed.ocaid;
      return {
        title: [title, ed.subtitle].filter(x => x && hasCyr(x)).join(": ") || title,
        authors: displayName(w._author.name, name),
        year: yearOf(ed.publish_date) || String(w.first_publish_date || "").slice(0, 4),
        description: descText(ed.description) || descText(w.description),
        image: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : "",
        readUrl: oc ? `https://archive.org/details/${oc}?view=theater` : `https://openlibrary.org${w.key}`,
        downloadUrl: oc ? `https://archive.org/download/${oc}` : "",
        source: "Open Library"
      };
    }, isTimeUp);

    if (isTimeUp()) errors.push("Open Library (частичный результат: лимит времени)");
    return results.filter(Boolean);
  } finally {
    clearTimeout(timer);
  }
}

async function titleSearchOL(q, signal) {
  const fields = "key,title,author_name,first_publish_year,cover_i,ia,language";
  const u = `${OL}/search.json?title=${encodeURIComponent(q)}&language=rus&limit=20&fields=${fields}`;
  const d = await getJson(u, signal);
  return (d.docs || [])
    .filter(x => x.title && (x.language || []).includes("rus") && !BAD_TITLE.test(x.title))
    .map(x => {
      const ia = (x.ia || [])[0];
      return {
        title: x.title,
        authors: (x.author_name || []).join(", "),
        year: x.first_publish_year ? String(x.first_publish_year) : "",
        description: "",
        image: x.cover_i ? `https://covers.openlibrary.org/b/id/${x.cover_i}-M.jpg` : "",
        readUrl: ia ? `https://archive.org/details/${ia}?view=theater` : (x.key ? `https://openlibrary.org${x.key}` : ""),
        downloadUrl: ia ? `https://archive.org/download/${ia}` : "",
        source: "Open Library"
      };
    });
}

async function wikisourceSearch(q, signal) {
  const u = `https://ru.wikisource.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrnamespace=0&gsrlimit=15&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=320&exintro=1&explaintext=1&exsentences=2&format=json&origin=*`;
  const d = await getJson(u, signal);
  const pages = Object.values((d.query && d.query.pages) || {});
  return pages
    .filter(x => x.title && !x.title.includes("/") && !BAD_TITLE.test(x.title))
    .map(x => ({
      title: x.title,
      authors: "",
      year: "",
      description: String(x.extract || "").replace(/\s+/g, " ").trim().slice(0, 400),
      image: x.thumbnail && x.thumbnail.source ? x.thumbnail.source : "",
      readUrl: `https://ru.wikisource.org/wiki/${encodeURIComponent(x.title.replace(/ /g, "_"))}`,
      downloadUrl: "",
      source: "Викитека"
    }));
}

function dedupe(books) {
  const map = new Map();
  for (const b of books) {
    const key = norm(b.title);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev) { map.set(key, b); continue; }
    if (!prev.description && b.description) prev.description = b.description;
    if (!prev.authors && b.authors) prev.authors = b.authors;
    if (!prev.image && b.image) prev.image = b.image;
    if (!prev.downloadUrl && b.downloadUrl) { prev.downloadUrl = b.downloadUrl; prev.readUrl = b.readUrl; }
    if (prev.source !== b.source && prev.source === "Open Library" && b.source === "Викитека") prev.source = "Open Library · Викитека";
  }
  return [...map.values()];
}

async function handleSearch(q) {
  const deadline = Date.now() + DEADLINE_MS;
  const errors = [];
  const { mode, value } = parseQuery(q);
  let books = [];

  if (mode === "author") {
    try { books = await authorSearch(value, deadline, errors); }
    catch (e) { errors.push("Open Library"); }
  } else {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), DEADLINE_MS);
    const [a, b] = await Promise.allSettled([titleSearchOL(value, ctl.signal), wikisourceSearch(value, ctl.signal)]);
    clearTimeout(timer);
    if (a.status === "fulfilled") books = books.concat(a.value); else errors.push("Open Library");
    if (b.status === "fulfilled") books = books.concat(b.value); else errors.push("Викитека");
  }

  books = dedupe(books);
  return { version: VERSION, query: q, mode, books, errors };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "") {
      return json({ name: "Книжный Поиск API", version: VERSION, status: "ok" });
    }

    if (url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim().replace(/\s+/g, " ");
      if (q.length < 2) return json({ error: "Введите минимум два символа", books: [] }, 400);

      const cache = caches.default;
      const cacheKey = new Request(url.origin + "/api/search?q=" + encodeURIComponent(q.toLowerCase()) + "&v=" + VERSION);
      const hit = await cache.match(cacheKey);
      if (hit) {
        const h = new Response(hit.body, hit);
        h.headers.set("X-Cache", "HIT");
        return h;
      }

      try {
        const data = await handleSearch(q);
        const res = json(data, 200, { "Cache-Control": `public, max-age=${CACHE_TTL}` });
        if (data.books.length && !data.errors.length) ctx.waitUntil(cache.put(cacheKey, res.clone()));
        return res;
      } catch (e) {
        return json({ error: "Внутренняя ошибка поиска", books: [] }, 500);
      }
    }

    return json({ error: "Не найдено" }, 404);
  }
};
