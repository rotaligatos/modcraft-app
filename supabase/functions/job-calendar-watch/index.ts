// Job Board — calendar & number-coding watcher.
// 1) Loads Philippine public holidays (Nager.Date) into job_calendar (coding is suspended on holidays).
// 2) Scans news RSS feeds (GMA News, Philstar, Rappler) for number-coding suspension advisories and stores them in
//    job_coding_notices for the office to confirm. MMDA's own site and Facebook page can't be read automatically
//    (the site blocks automated requests; Facebook needs a page token), so news reports are the automatic source.
// Runs on a schedule (pg_cron) and on demand ("Check now" in the app). Throttled to once per 10 minutes unless an
// office user forces a run.
import { createClient } from "jsr:@supabase/supabase-js@2";

const FEEDS = [
  { source: "GMA News", url: "https://data.gmanetwork.com/gno/rss/news/metro/feed.xml" },
  { source: "GMA News", url: "https://data.gmanetwork.com/gno/rss/news/nation/feed.xml" },
  { source: "Philstar", url: "https://www.philstar.com/rss/nation" },
  { source: "Philstar", url: "https://www.philstar.com/rss/headlines" },
  { source: "Rappler", url: "https://www.rappler.com/feed/" },
];
const CODING = /\b(number[- ]coding|coding scheme|uvvrp|coding)\b/i;
const SUSPEND = /(suspend|suspension|lifted|lift(s|ing)? the|no (number )?coding|walang coding|not be (implemented|enforced)|won['’]t be (implemented|enforced)|hindi ipatutupad)/i;
// "Coding continues": said outright, or enforced on holidays. Checked before SUSPEND ("No suspension of…" contains "suspension").
const CONTINUES = /(no suspension|not (be )?(suspended|lifted)|(will|to) continue|coding[^.]{0,30} continues|remains? (in (effect|force|place)|enforced)|still (in (effect|force)|enforced|implemented)|(enforced|implement(ed)?|active|in effect)[^.]{0,40}\b(even|despite|during|on|over|of)\b[^.]{0,25}holidays?|tuloy (ang|pa rin)|may number coding)/i;
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

function decode(s: string) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#8217;|&rsquo;/g, "’")
    .replace(/&#8211;|&ndash;/g, "–").replace(/&nbsp;/g, " ").replace(/&#\d+;/g, " ").replace(/\s+/g, " ").trim();
}
const tag = (item: string, t: string) => { const m = item.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i")); return m ? decode(m[1]) : ""; };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const manilaDay = (d: Date) => iso(new Date(d.getTime() + 8 * 3600e3));

/** Dates mentioned in an advisory ("Nov. 1 and 2", "December 24–25", "today", "tomorrow"), near the publish date. */
export function detectDates(text: string, published: Date): string[] {
  const out = new Set<string>(), pubDay = manilaDay(published), base = new Date(pubDay + "T00:00:00Z");
  const M = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  // "Nov. 1", "Nov 1 and 2", "December 24–25", "Oct 31 to Nov 2" — a day number is never followed by another digit (so "Nov. 1, 2026" is Nov 1)
  const re = new RegExp(`\\b${M}\\s+(\\d{1,2})(?!\\d)(?:\\s*(?:-|–|to|and|&)\\s*(?:${M}\\s+)?(\\d{1,2})(?!\\d))?`, "gi");
  const yearFor = (mo: number) => { const d = mo - (base.getUTCMonth() + 1); return base.getUTCFullYear() + (d < -6 ? 1 : d > 6 ? -1 : 0); };
  for (const m of text.matchAll(re)) {
    const mo1 = MONTHS[m[1].toLowerCase().slice(0, 3)], a = +m[2];
    const mo2 = m[3] ? MONTHS[m[3].toLowerCase().slice(0, 3)] : mo1, b = m[4] ? +m[4] : a;
    if (!mo1 || !mo2) continue;
    const s0 = new Date(Date.UTC(yearFor(mo1), mo1 - 1, a)), e0 = new Date(Date.UTC(yearFor(mo2), mo2 - 1, b));
    if (s0.getUTCDate() !== a || e0.getUTCDate() !== b) continue;            // e.g. Feb 30
    const span = (e0.getTime() - s0.getTime()) / 864e5;
    if (span < 0 || span > 7) continue;
    for (let t = s0.getTime(); t <= e0.getTime(); t += 864e5) {
      const diff = (t - base.getTime()) / 864e5;
      if (diff >= -3 && diff <= 60) out.add(iso(new Date(t)));
    }
  }
  if (/\btoday\b|\bngayong araw\b/i.test(text)) out.add(pubDay);
  if (/\btomorrow\b|\bbukas\b/i.test(text)) out.add(iso(new Date(base.getTime() + 864e5)));
  return [...out].sort();
}

type Area = { id: string; name: string; match: string[] };
/** Which city, and is coding suspended or still in force? The headline decides; the text only when the headline doesn't say. */
export function readNotice(title: string, desc: string, areas: Area[]): { area: string | null; place: string | null; effect: "suspended" | "continues" } {
  const cityIn = (t: string) => {
    const l = t.toLowerCase();
    if (/\b(mmda|metro(politan)? manila|ncr)\b/i.test(t)) return { area: "mm", place: null };
    const hit = areas.find((a) => a.id !== "mm" && (a.match || []).some((w) => w && l.includes(w.toLowerCase())));
    if (hit) return { area: hit.id, place: null };
    // "Dagupan City", "Quezon City": a city that has no rule in HATID
    const m = t.match(/((?:[A-Z][\wñ]+ ){1,3})City\b/);
    const words = (m?.[1] || "").trim().split(" ").filter((w) => w && !/^(The|In|Number|Coding|Scheme|No|Traffic|Advisory|TRAFFIC|ADVISORY|LOOK|Look)$/.test(w));
    return words.length ? { area: null, place: words.join(" ") + " City" } : null;
  };
  const where = cityIn(title) || cityIn(desc) || { area: null, place: null };
  const effect = CONTINUES.test(title) ? "continues" : SUSPEND.test(title) ? "suspended" : CONTINUES.test(desc) ? "continues" : "suspended";
  return { ...where, effect };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const body = await req.json().catch(() => ({}));

  // Forced runs only for active office staff; everyone else (incl. the scheduler) is throttled.
  let force = false;
  if (body?.force) {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(token);
    if (u?.user) {
      const { data: s } = await admin.from("job_staff").select("role, active").eq("id", u.user.id).maybeSingle();
      force = !!s?.active && ["admin", "manager", "dispatcher"].includes(s.role);
    }
  }
  const { data: prev } = await admin.from("job_settings").select("value").eq("key", "calendar_watch").maybeSingle();
  const last = prev?.value?.last_run ? new Date(prev.value.last_run) : null;
  if (!force && last && Date.now() - last.getTime() < 10 * 60e3) return json({ skipped: true, ...prev!.value });

  const now = new Date(), errors: string[] = [];
  let holidaysAdded = 0, noticesAdded = 0, feedsRead = 0;

  // 1) Public holidays, this year and next
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    try {
      const r = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/PH`, { signal: AbortSignal.timeout(10000) });
      if (r.status === 204) continue;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const list = (await r.json()) as { date: string; name: string; global: boolean; types: string[] }[];
      const { data: have } = await admin.from("job_calendar").select("day, name").eq("kind", "holiday").is("pool_id", null)
        .gte("day", `${year}-01-01`).lte("day", `${year}-12-31`);
      const seen = new Set((have || []).map((h) => h.day));
      const rows = list.filter((h) => h.global && (h.types || []).includes("Public") && !seen.has(h.date))
        .map((h) => ({ day: h.date, kind: "holiday", name: h.name, coding_suspended: true, source: "Nager.Date public holidays", source_url: "https://date.nager.at/PublicHoliday/Philippines/" + year }));
      if (rows.length) { const { error } = await admin.from("job_calendar").insert(rows); if (error) throw error; holidaysAdded += rows.length; }
    } catch (e) { errors.push(`Holidays ${year}: ${(e as Error).message}`); }
  }

  // 2) News advisories about number coding: suspended, or staying in force, and in which city
  const { data: areaRows } = await admin.from("coding_areas").select("id, name, match").eq("active", true);
  const areas = (areaRows || []) as Area[];
  const cutoff = now.getTime() - 10 * 864e5;
  for (const f of FEEDS) {
    try {
      const r = await fetch(f.url, { headers: { "User-Agent": "JobBoard-CodingWatch/1.0 (+internal logistics tool)" }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const xml = await r.text(); feedsRead++;
      for (const item of xml.match(/<item[\s\S]*?<\/item>/gi) || []) {
        const title = tag(item, "title"), desc = tag(item, "description").slice(0, 600), link = tag(item, "link") || tag(item, "guid");
        const pub = new Date(tag(item, "pubDate") || now.toISOString());
        if (!link || isNaN(pub.getTime()) || pub.getTime() < cutoff) continue;
        const text = `${title}. ${desc}`;
        if (!CODING.test(text) || !(SUSPEND.test(text) || CONTINUES.test(text))) continue;
        const { data, error } = await admin.from("job_coding_notices").upsert({
          source: f.source, title, url: link, summary: desc.slice(0, 400), published_at: pub.toISOString(), detected_dates: detectDates(text, pub), ...readNotice(title, desc, areas),
        }, { onConflict: "url", ignoreDuplicates: true }).select("id");
        if (error) throw error;
        noticesAdded += (data || []).length;
      }
    } catch (e) { errors.push(`${f.source} ${f.url.split("/").slice(-2).join("/")}: ${(e as Error).message}`); }
  }

  const value = { last_run: now.toISOString(), holidays_added: holidaysAdded, notices_added: noticesAdded, feeds_read: feedsRead, feeds_total: FEEDS.length, errors };
  await admin.from("job_settings").upsert({ key: "calendar_watch", value, updated_at: now.toISOString() });
  return json(value);
});
