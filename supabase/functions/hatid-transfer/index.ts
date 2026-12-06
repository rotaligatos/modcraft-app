// hatid-transfer — HATID's window into Stock transfer (Rommel, 2026-12-05). Deployed on the
// Modcraft/KEYSTONE project, where the Order Forms / Stock Transfer Slips live (adm_material_requests).
//
// HATID staff have no session here. The browser sends its HATID access token; we prove who it is by
// calling HATID's own job_transfer_scope() WITH that token (a forged or expired token gets null), then
// act with the service role through the adm_xfer_* functions, which re-check company scope.
//   what = list                         -> Sales Support or warehouse
//   what = set_so      {mr, so}         -> Sales Support only: SO number turns the Order Form into a Stock Transfer Slip
//   what = load_ticket {mr, so, si, ticket, lines} -> Sales Support only: WCLI — the exported Odoo ticket's items become the list
//   what = transferred {mr, lines}      -> warehouse only: what was transferred to PMES (partial allowed)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const HATID_URL = "https://nssviuuagtlvxjvvvagt.supabase.co";
const HATID_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5zc3ZpdXVhZ3RsdnhqdnZ2YWd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIwNDMzMzksImV4cCI6MjA5NzYxOTMzOX0.X3fzhId8srr4XZ9O54-hkBusQxoA6wfM2X8Kq-OoVN4"; // HATID public anon key
const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED = [/^https:\/\/rotaligatos\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];

function cors(origin: string | null) {
  const ok = origin && ALLOWED.some((r) => r.test(origin));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : "https://rotaligatos.github.io",
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

type Me = { email: string; name: string; ss: boolean; wh: boolean; ss_cos: string[] | null; wh_cos: string[] | null };

async function whoIs(token: string): Promise<Me | null> {
  const r = await fetch(`${HATID_URL}/rest/v1/rpc/job_transfer_scope`, {
    method: "POST",
    headers: { apikey: HATID_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.email ? u : null;
}

async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  if (!r.ok) {
    let m = "Could not save.";
    try { const e = JSON.parse(txt); if (e?.message) m = e.message; } catch { /* keep generic */ }
    throw new Error(m);
  }
  return JSON.parse(txt);
}

function union(a: string[] | null, b: string[] | null, useA: boolean, useB: boolean): string[] | null {
  if ((useA && a === null) || (useB && b === null)) return null;
  return [...new Set([...(useA ? a || [] : []), ...(useB ? b || [] : [])])];
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "Sign in first." }, 401);
  let me: Me | null = null;
  try { me = await whoIs(token); } catch { return json({ error: "Could not reach HATID to check your sign-in. Try again." }, 502); }
  if (!me) return json({ error: "Your HATID sign-in could not be verified, or your account is not active." }, 401);
  if (!me.ss && !me.wh) return json({ error: "Stock transfer is for Sales Support and the warehouse." }, 403);

  let body: { what?: string; args?: Record<string, unknown> } = {};
  try { body = await req.json(); } catch { /* empty */ }
  const what = String(body.what || "list");
  const a = body.args || {};
  const who = { name: me.name, email: me.email, ss: me.ss, wh: me.wh };
  try {
    if (what === "list") {
      const data = await rpc("adm_xfer_list", { p_cos: union(me.ss_cos, me.wh_cos, me.ss, me.wh) });
      return json({ me: who, data });
    }
    if (what === "set_so") {
      if (!me.ss) return json({ error: "Only Sales Support enters the SO number." }, 403);
      const data = await rpc("adm_xfer_set_so", { p_mr: String(a.mr || ""), p_so: String(a.so || ""), p_actor: me.name, p_cos: me.ss_cos });
      return json({ me: who, data });
    }
    if (what === "load_ticket") {
      if (!me.ss) return json({ error: "Only Sales Support loads the Odoo ticket." }, 403);
      const lines = Array.isArray(a.lines) ? a.lines.slice(0, 500).map((l: any) => ({ item: String(l?.item || "").slice(0, 300), qty: Number(l?.qty), unit: String(l?.unit || "").slice(0, 40) })) : [];
      const data = await rpc("adm_xfer_load_ticket", { p_mr: String(a.mr || ""), p_so: String(a.so || ""), p_si: String(a.si || ""), p_ticket: String(a.ticket || "").slice(0, 120),
        p_lines: lines, p_actor: me.name, p_cos: me.ss_cos });
      return json({ me: who, data });
    }
    if (what === "transferred") {
      if (!me.wh) return json({ error: "Only the warehouse records transfers." }, 403);
      const lines = Array.isArray(a.lines) ? a.lines.slice(0, 500) : [];
      const data = await rpc("adm_xfer_transferred", { p_mr: String(a.mr || ""), p_lines: lines, p_actor: me.name, p_cos: me.wh_cos });
      return json({ me: who, data });
    }
    return json({ error: "Unknown request" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
