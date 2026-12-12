// HATID ← Command Center user sync.
// The Command Center (Modcraft project) is where HATID users are managed: public.jobboard_users there.
// After a change, the Command Center calls this function with the admin's OWN Modcraft session token.
// We check that token with Modcraft (it must belong to a Modcraft Admin/Director — cc_me().allowed), read the
// row(s) from jobboard_users with that same token, and apply them to job_staff here. No shared secret exists.
// Logins here are shared with other apps (Social Content Manager): nothing is ever deleted or banned —
// "inactive" only switches off HATID access.
// 2026-11-22: can_approve_undo (warehouse manager approves "undo a step processed by mistake") is synced too.
// 2026-11-28: several pick-up jobs per person (pickup_roles); pickup_role = the main one (first ticked).
// 2026-12-01: pick-up site 'cwli' (CWLI Plant, Cebu).
// 2026-12-02: positions — several per person, each for some companies (job_staff.positions). When the row
//   carries them, HATID's trigger works out role / companies / pick-up jobs / undo approval from them (plus any
//   active delegations), and costs_own keeps the Command Center's own "Sees costs" tick.
import { createClient } from 'npm:@supabase/supabase-js@2';

const MC_URL = 'https://nkpekroogqsmfilypowd.supabase.co';
const MC_KEY = 'sb_publishable_jpp6ZiFup3v0VVRJtjCOTQ_bF-SEpt4';   // Modcraft's public (publishable) key
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const ROLES = ['admin', 'manager', 'dispatcher', 'field', 'viewer', 'pickup'];
const PK_ROLES = ['sales_support', 'warehouse', 'logistics', 'wh_manager'];
const PK_SITES = ['plant1', 'annex', 'cwli'];
const STEPS = ['review', 'confirm', 'approve'];
const POSITIONS = ['admin', 'log_manager', 'wh_manager', 'manager', 'ppic', 'scm', 'supervisor', 'wh_supervisor', 'scheduler', 'load_checker',
  'sales_support', 'warehouse', 'pk_logistics', 'driver', 'view_only'];
const CO_CODES = ['MSSI', 'WCLI', 'CWLI'];
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (m: string, s = 400) => json({ error: m }, s);
const norm = (e: unknown) => String(e ?? '').trim().toLowerCase();
// Command Center stores full company names; HATID uses codes
const coCode = (c: unknown) => { const s = norm(c); if (!s) return null; return s.includes('cebu') ? 'CWLI' : s.includes('module') ? 'MSSI' : ['mssi', 'wcli', 'cwli'].includes(s) ? s.toUpperCase() : 'WCLI'; };
// [{p, co}] with known positions and company codes only; co null/empty = all of the person's companies
function cleanPositions(list: unknown) {
  if (!Array.isArray(list)) return null;
  const out: { p: string; co: string[] | null }[] = [];
  for (const x of list) {
    const p = String((x as any)?.p || '');
    if (!POSITIONS.includes(p) || out.some((o) => o.p === p)) continue;
    const co = Array.isArray((x as any)?.co) ? [...new Set(((x as any).co as unknown[]).map((c) => String(c).toUpperCase()).filter((c) => CO_CODES.includes(c)))].sort() : [];
    out.push({ p, co: p === 'admin' || !co.length ? null : co });
  }
  return out;
}
function tempPassword() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint32Array(12))].map((x) => a[x % a.length]).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return fail('POST only', 405);
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return fail('Sign in to the Command Center first', 401);
  const mcHeaders = { apikey: MC_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  // --- 1. Is the caller a Command Center (Modcraft Admin/Director) user? Ask Modcraft. ---
  let me: { email?: string; allowed?: boolean } = {};
  try {
    const r = await fetch(MC_URL + '/rest/v1/rpc/cc_me', { method: 'POST', headers: mcHeaders, body: '{}' });
    if (!r.ok) return fail('The Command Center sign-in could not be verified', 401);
    me = await r.json();
  } catch { return fail('Could not reach the Command Center to verify the sign-in', 502); }
  if (!me?.allowed) return fail('Only a Modcraft Admin or Director can manage HATID users', 403);

  let b: Record<string, any>;
  try { b = await req.json(); } catch { return fail('Invalid request'); }
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // Read the master list (or one person) from the Command Center, with the caller's own rights
  async function masterRows(email?: string) {
    const q = MC_URL + '/rest/v1/jobboard_users?select=*' + (email ? '&email=eq.' + encodeURIComponent(norm(email)) : '');
    const r = await fetch(q, { headers: mcHeaders });
    if (!r.ok) throw new Error('Could not read the HATID users list from the Command Center (' + r.status + ')');
    return (await r.json()) as any[];
  }
  async function activeAdminsExcept(id: string) {
    const { count } = await admin.from('job_staff').select('id', { count: 'exact', head: true }).eq('role', 'admin').eq('active', true).neq('id', id);
    return count ?? 0;
  }
  // Apply one master row to job_staff. Returns what happened (+ a temporary password if a login was created).
  async function apply(row: any) {
    const email = norm(row.email);
    const positions = cleanPositions(row.positions);
    const role = positions ? (positions.some((p) => p.p === 'admin') ? 'admin' : (ROLES.includes(row.role) ? row.role : 'pickup'))
      : (ROLES.includes(row.role) ? row.role : 'dispatcher');
    // Several companies allowed (row.companies, HATID codes); none listed = all companies. Admins always see all.
    const listed = Array.isArray(row.companies) ? row.companies : (row.company ? [row.company] : []);
    const cos = role === 'admin' ? null : ([...new Set(listed.map(coCode).filter(Boolean))] as string[]);
    const companies = cos && cos.length ? cos : null, company = companies ? companies[0] : null;
    const steps = role === 'field' ? [] : (Array.isArray(row.schedule_steps) ? row.schedule_steps.filter((s: string) => STEPS.includes(s)) : []);
    // Pick-up jobs: a list (pickup_roles) when the Command Center sends one, else the single pickup_role (older list)
    const pkAsked = Array.isArray(row.pickup_roles) && row.pickup_roles.length ? row.pickup_roles : (row.pickup_role ? [row.pickup_role] : []);
    const pkList = role === 'field' ? [] : ([...new Set(pkAsked.filter((r: string) => PK_ROLES.includes(r)))] as string[]);
    const pkMain = pkList.includes(row.pickup_role) ? row.pickup_role : (pkList[0] ?? null);
    const active = row.active !== false;
    const { data: existingId, error: fe } = await admin.rpc('job_find_auth_user', { p_email: email });
    if (fe) throw fe;
    let id = existingId as string | null, created = false, password: string | undefined;
    if (!id) {
      if (!active) return { email, status: 'inactive — no HATID login' };
      password = tempPassword();
      const { data: cu, error: ce } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name: row.name || null } });
      if (ce) throw ce;
      id = cu.user.id; created = true;
    }
    const { data: cur } = await admin.from('job_staff').select('role, active').eq('id', id).maybeSingle();
    if (cur?.role === 'admin' && cur.active && (role !== 'admin' || !active) && (await activeAdminsExcept(id!)) === 0)
      return { email, status: 'refused — HATID must keep at least one active admin' };
    const up: Record<string, unknown> = { id, email, name: row.name || null, role, company, companies, title: row.title || null, schedule_steps: steps, active, can_see_costs: row.can_see_costs === true,
      pickup_role: pkMain, pickup_roles: pkList.length ? pkList : null, pickup_site: PK_SITES.includes(row.pickup_site) ? row.pickup_site : null };
    // Only when the Command Center row carries the field (an older page/list without it must not switch it off)
    if (typeof row.can_approve_undo === 'boolean') up.can_approve_undo = row.can_approve_undo;
    if (positions) { up.positions = positions; up.costs_own = row.can_see_costs === true; }
    const { error: ue } = await admin.from('job_staff').upsert(up, { onConflict: 'id' });
    if (ue) { if (created) await admin.auth.admin.deleteUser(id!); throw ue; }
    return { email, status: created ? 'login created' : !cur ? 'access added (existing login)' : active ? 'updated' : 'access switched off', password };
  }

  try {
    // ---------- one person (after a save in the Command Center) ----------
    if (b.action === 'sync') {
      const rows = await masterRows(b.email);
      if (!rows.length) return fail('That person is not on the HATID users list', 404);
      return json(await apply(rows[0]));
    }
    // ---------- everyone on the list; also reports HATID users who are not on it ----------
    if (b.action === 'sync_all') {
      const rows = await masterRows();
      const results = [];
      for (const r of rows) { try { results.push(await apply(r)); } catch (e) { results.push({ email: norm(r.email), status: 'error: ' + (e as Error).message }); } }
      const listed = new Set(rows.map((r) => norm(r.email)));
      const { data: staff } = await admin.from('job_staff').select('email, role, active');
      const extra = (staff || []).filter((s) => !listed.has(norm(s.email))).map((s) => ({ email: s.email, role: s.role, active: s.active }));
      return json({ results, not_on_list: extra });
    }
    // ---------- what HATID has right now (for the "In HATID" column) ----------
    if (b.action === 'status') {
      const { data, error } = await admin.from('job_staff').select('email, role, company, companies, active, title, schedule_steps, signature_url, can_see_costs, pickup_role, pickup_roles, pickup_site, can_approve_undo, positions, costs_own, duty_cos');
      if (error) throw error;
      const { data: dg } = await admin.from('job_delegations').select('to_id, position, companies, until, from:job_staff!job_delegations_from_id_fkey(name, email), to:job_staff!job_delegations_to_id_fkey(email)').eq('active', true);
      const cover: Record<string, unknown[]> = {};
      (dg || []).filter((d: any) => !d.until || new Date(d.until) > new Date()).forEach((d: any) => {
        const k = norm(d.to?.email); (cover[k] ||= []).push({ p: d.position, co: d.companies, from: d.from?.name || d.from?.email, until: d.until }); });
      return json({ staff: (data || []).map((s) => ({ ...s, has_signature: !!s.signature_url, signature_url: undefined, covering: cover[norm(s.email)] || [] })) });
    }
    // ---------- change someone's email (Rommel 2026-11-04) ----------
    // Moves the SAME login to the new address, so role, signature, passcode and history stay with the person.
    // The Command Center calls this first and then renames its own row; if that rename fails it calls this
    // again with from/to swapped. So exactly one of the two addresses must be on the list.
    if (b.action === 'change_email') {
      const from = norm(b.from), to = norm(b.to);
      if (!from || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || from === to) return fail('Give the old email and a valid new email');
      const onFrom = (await masterRows(from)).length > 0, onTo = (await masterRows(to)).length > 0;
      if (!onFrom && !onTo) return fail('That person is not on the HATID users list', 404);
      if (onFrom && onTo) return fail(to + ' is already on the HATID users list');
      const { data: row } = await admin.from('job_staff').select('id').eq('email', from).maybeSingle();
      if (!row) return json({ from, to, status: 'no HATID login under the old email — nothing to move' });
      const { data: toId, error: fe } = await admin.rpc('job_find_auth_user', { p_email: to });
      if (fe) throw fe;
      if (toId && toId !== row.id) return fail(to + ' already has its own login (another app may use it). Ask Rommel to merge the two.', 409);
      if (!toId) {
        const { error } = await admin.auth.admin.updateUserById(row.id, { email: to, email_confirm: true });
        if (error) throw error;
      }
      const { error } = await admin.from('job_staff').update({ email: to }).eq('id', row.id);
      if (error) throw error;
      return json({ from, to, status: 'email changed' });
    }
    // ---------- signature + signing passcode (managed from the Command Center) ----------
    // The person must be on the HATID list and have a HATID login.
    async function staffRow(email: string) {
      if (!(await masterRows(email)).length) throw Object.assign(new Error('That person is not on the HATID users list'), { code: 404 });
      const { data } = await admin.from('job_staff').select('id, name, signature_url').eq('email', email).maybeSingle();
      if (!data) throw Object.assign(new Error('No HATID login yet — save them first'), { code: 404 });
      return data;
    }
    if (b.action === 'signer') {
      const email = norm(b.email); const row = await staffRow(email);
      const { data: pc } = await admin.from('job_passcodes').select('set_at, fails, locked_until').eq('staff_id', row.id).maybeSingle();
      let sig_url: string | null = null;
      if (row.signature_url) { const { data } = await admin.storage.from('job-media').createSignedUrl(row.signature_url, 600); sig_url = data?.signedUrl || null; }
      return json({ email, sig_url, passcode: pc ? { set: true, set_at: pc.set_at, locked_until: pc.locked_until && new Date(pc.locked_until) > new Date() ? pc.locked_until : null } : { set: false } });
    }
    if (b.action === 'set_signature') {
      const email = norm(b.email); const row = await staffRow(email);
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));
      if (!m) return fail('Send the signature as a PNG image');
      const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
      if (bytes.length > 600_000) return fail('That image is too large — use a smaller picture of the signature');
      if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return fail('That is not a PNG image');
      // Same place and name pattern HATID uses when someone signs, so schedule signing accepts it.
      const path = `signatures/${row.id}/${Date.now()}-signature.png`;
      const { error: se } = await admin.storage.from('job-media').upload(path, bytes, { contentType: 'image/png', upsert: false });
      if (se) throw se;
      const { error } = await admin.from('job_staff').update({ signature_url: path }).eq('id', row.id);
      if (error) throw error;
      return json({ email, status: 'signature saved' });
    }
    if (b.action === 'clear_signature') {
      const email = norm(b.email); const row = await staffRow(email);
      const { error } = await admin.from('job_staff').update({ signature_url: null }).eq('id', row.id);
      if (error) throw error;
      return json({ email, status: 'signature removed' });
    }
    if (b.action === 'reset_passcode') {
      const email = norm(b.email); const row = await staffRow(email);
      const { error } = await admin.from('job_passcodes').delete().eq('staff_id', row.id);
      if (error) throw error;
      return json({ email, status: 'signing passcode reset' });
    }
    // ---------- removed from the HATID list in the Command Center → switch off HATID access ----------
    // Only for someone who is no longer on the list. job_staff is kept (switched off) because past
    // deliveries, events and signed schedules still name them; their login may serve other apps.
    if (b.action === 'remove') {
      const email = norm(b.email);
      if ((await masterRows(email)).length) return fail('That person is still on the HATID users list');
      const { data: row } = await admin.from('job_staff').select('id, role, active').eq('email', email).maybeSingle();
      if (!row) return json({ email, status: 'no HATID login — nothing to switch off' });
      if (row.role === 'admin' && row.active && (await activeAdminsExcept(row.id)) === 0) return fail('HATID must keep at least one active admin');
      const { error } = await admin.from('job_staff').update({ active: false }).eq('id', row.id);
      if (error) throw error;
      await admin.from('job_truck_drivers').delete().eq('staff_id', row.id).gte('day', new Date().toISOString().slice(0, 10));
      // a person who leaves stops covering for anyone, and nobody keeps covering a job of theirs
      const { data: ended } = await admin.from('job_delegations').update({ active: false, ended_at: new Date().toISOString(), ended_name: 'access removed' })
        .eq('active', true).or(`from_id.eq.${row.id},to_id.eq.${row.id}`).select('to_id');
      for (const t of new Set((ended || []).map((d: any) => d.to_id as string))) await admin.rpc('job_staff_refresh', { p_id: t });
      return json({ email, status: 'HATID access removed' });
    }
    // ---------- new temporary password for someone's HATID login ----------
    if (b.action === 'set_password') {
      const email = norm(b.email);
      if (!(await masterRows(email)).length) return fail('That person is not on the HATID users list', 404);
      const { data: row } = await admin.from('job_staff').select('id').eq('email', email).maybeSingle();
      if (!row) return fail('No HATID login yet — save them first', 404);
      const password = tempPassword();
      const { error } = await admin.auth.admin.updateUserById(row.id, { password });
      if (error) throw error;
      return json({ email, status: 'password reset', password });
    }
    return fail('Unknown action');
  } catch (e) {
    return fail((e as Error)?.message || 'Something went wrong', (e as any)?.code === 404 ? 404 : 500);
  }
});
