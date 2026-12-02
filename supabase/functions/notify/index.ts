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

Deno.serve(async (req) => {
  if (req.method !== "POST" || req.headers.get("x-notify-secret") !== Deno.env.get("NOTIFY_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const { activity: a } = (await req.json().catch(() => ({}))) as { activity?: Act };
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
    // Les réponses d'un même jeu se remplacent au lieu de s'empiler ; le reste s'affiche séparément.
    tag: a.kind === "game" && a.link?.v ? "yi-game-" + a.link.v : "yi-" + (a.kind || "x") + "-" + Date.now(),
  });
  const { data: subs } = await sb.from("push_subs").select("endpoint, sub").eq("user_id", mem.user_id);
  let sent = 0;
  await Promise.all((subs || []).map(async (s) => {
    // Priorité haute : sans elle, Android garde la notification en attente tant que le téléphone est en veille.
    try { await webpush.sendNotification(s.sub, payload, { TTL: 86400, urgency: "high" }); sent++; }
    catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint);
    }
  }));
  return new Response(JSON.stringify({ sent }), { headers: { "Content-Type": "application/json" } });
});
