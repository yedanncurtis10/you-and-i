// You & I : envoie une notification push au partenaire à chaque nouvelle activité.
// Appelée par le déclencheur SQL `docs_notify` (en-tête x-notify-secret).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SITE = "https://yedanncurtis10.github.io/you-and-i/";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
webpush.setVapidDetails(SITE, Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);

type Act = { from?: string; kind?: string; text?: string; link?: { t?: string; v?: string } | null };

function message(a: Act, n: string): string {
  const x = (a.text || "").slice(0, 120);
  switch (a.kind) {
    case "daily": return `${n} a répondu à la question du jour`;
    case "chat": return `${n} : ${x}`;
    case "gchat": return `${n} (jeu) : ${x}`;
    case "note": return `${n} t'a laissé un mot doux${x ? " : « " + x + " »" : ""}`;
    case "defi": return `${n} t'a lancé un défi : « ${x} »`;
    case "defidone": return `${n} a relevé ton défi 🎉`;
    case "defiskip": return `${n} a passé ton défi`;
    case "mood": return `${n} se sent ${x}`;
    case "game": return `${n} a répondu dans « ${x} » : à toi de jouer !`;
    case "settings": return `${n} a mis à jour vos infos de couple`;
    default: return `${n} a fait quelque chose de nouveau`;
  }
}
function target(l: Act["link"]): string {
  if (!l || !l.v) return SITE;
  if (l.t === "chat") return SITE + "#chat-" + l.v;
  if (l.t === "game") return SITE + "#jeu-" + l.v;
  if (l.t === "talk") return SITE + "#talk-" + l.v;
  return SITE + "#" + l.v;
}

const CORS = {
  "Access-Control-Allow-Origin": "https://yedanncurtis10.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
type Sub = { endpoint: string; sub: webpush.PushSubscription };
async function sendTo(subs: Sub[], payload: string) {
  const out: (number | string)[] = [];
  for (const s of subs) {
    try { const r = await webpush.sendNotification(s.sub, payload, { TTL: 86400, urgency: "high" }); out.push(r.statusCode); }
    catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      out.push(code || "erreur");
      if (code === 404 || code === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint);
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const body = (await req.json().catch(() => ({}))) as { activity?: Act; test?: boolean; delay?: number };

  // Notification de test envoyée à soi-même, à la demande d'un membre connecté.
  if (body.test) {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return new Response(JSON.stringify({ error: "non connecté" }), { status: 401, headers: { ...CORS, "Content-Type": "application/json" } });
    const { data: subs } = await sb.from("push_subs").select("endpoint, sub").eq("user_id", u.user.id);
    const delay = Math.min(Math.max(Number(body.delay) || 0, 0), 30);
    const t = Date.now();
    const tests = [
      { body: "Test 1/3 · comme une question du jour ☀️", url: SITE + "#accueil", tag: "yi-daily-" + t },
      { body: "Test 2/3 · comme une réponse dans un jeu 🃏", url: SITE + "#jeux", tag: "yi-game-" + t },
      { body: "Test 3/3 · comme un défi 🎯", url: SITE + "#defis", tag: "yi-defi-" + t },
    ];
    const job = (async () => {
      await new Promise((r) => setTimeout(r, delay * 1000));
      const all: (number | string)[][] = [];
      for (const x of tests) {
        all.push(await sendTo((subs || []) as Sub[], JSON.stringify({ title: "You & I", ...x })));
        await new Promise((r) => setTimeout(r, 4000));
      }
      await sb.from("push_log").insert({ kind: "test", to_slot: null, subs: (subs || []).length, results: all });
    })();
    // @ts-ignore EdgeRuntime est fourni par Supabase : l'envoi continue même si le téléphone se verrouille.
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job); else await job;
    return new Response(JSON.stringify({ scheduled: (subs || []).length, delay }), { headers: { ...CORS, "Content-Type": "application/json" } });
  }

  if (req.method !== "POST" || req.headers.get("x-notify-secret") !== Deno.env.get("NOTIFY_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const a = body.activity;
  if (!a || (a.from !== "a" && a.from !== "b")) return new Response("ignored");
  const to = a.from === "a" ? "b" : "a";
  const { data: mem } = await sb.from("members").select("user_id").eq("slot", to).maybeSingle();
  if (!mem) return new Response("no partner yet");
  const { data: couple } = await sb.from("docs").select("data").eq("path", "couple/main").maybeSingle();
  const names = (couple?.data as { names?: Record<string, string> } | null)?.names || { a: "Curtis", b: "Justine" };
  const payload = JSON.stringify({
    title: "You & I",
    body: message(a, names[a.from] || "Ton amour"),
    url: target(a.link),
    tag: "yi-" + (a.kind || "x") + "-" + Date.now(),
  });
  const { data: subs } = await sb.from("push_subs").select("endpoint, sub").eq("user_id", mem.user_id);
  // Priorité haute : sans elle, Android garde la notification en attente tant que le téléphone est en veille.
  const results = await sendTo((subs || []) as Sub[], payload);
  await sb.from("push_log").insert({ kind: a.kind || null, to_slot: to, subs: (subs || []).length, results });
  return new Response(JSON.stringify({ sent: results.filter((c) => c === 201 || c === 200).length, results }), { headers: { "Content-Type": "application/json" } });
});
