import { createClient } from "npm:@supabase/supabase-js@2.109.0";
import { createResendSender } from "../_shared/resend.ts";

const messages: Record<string, [string, string, string, string]> = {
  pending: ["New UrBuddy request", "Someone has requested a time with you. Open UrBuddy to accept or decline.",
    "Nueva solicitud en UrBuddy", "Alguien ha solicitado una cita contigo. Abre UrBuddy para aceptar o rechazarla."],
  confirmed: ["Your UrBuddy appointment is confirmed", "Your buddy accepted your request. Open UrBuddy for the meeting details and calendar download.",
    "Tu cita en UrBuddy está confirmada", "Tu buddy ha aceptado la solicitud. Abre UrBuddy para ver los detalles y añadir la cita al calendario."],
  declined: ["Your UrBuddy request was declined", "You can choose a different time in UrBuddy.",
    "Tu solicitud en UrBuddy ha sido rechazada", "Puedes elegir otro horario en UrBuddy."],
  cancelled: ["Your UrBuddy appointment was cancelled", "Open UrBuddy to see your requests or choose a new time.",
    "Tu cita en UrBuddy se ha cancelado", "Abre UrBuddy para ver tus solicitudes o elige otra hora."],
  buddy_cancelled: ["An UrBuddy appointment was cancelled", "Open UrBuddy to see your updated availability.",
    "Se ha cancelado una cita en UrBuddy", "Abre UrBuddy para ver tu disponibilidad actualizada."],
  completed: ["How was your UrBuddy visit?", "Your buddy marked the visit complete. Open UrBuddy to share your experience.",
    "¿Cómo fue tu visita con UrBuddy?", "Tu buddy ha marcado la visita como completada. Abre UrBuddy para compartir tu experiencia."],
};

Deno.serve(async (request) => {
  const workerToken = Deno.env.get("APPOINTMENT_MAIL_TOKEN");
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!workerToken || request.headers.get("authorization") !== "Bearer " + workerToken) {
    return new Response(null, { status: 401 });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  const adminKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const send = createResendSender();
  const site = Deno.env.get("URBUDDY_SITE_URL");
  if (!url || !adminKey || !send || !site) return new Response("Incomplete mail configuration", { status: 500 });

  const dashboardUrl = new URL(site);
  dashboardUrl.hash = "appointments";
  const db = createClient(url, adminKey, { auth: { persistSession: false } });
  const { data: jobs, error } = await db.rpc("claim_appointment_mail");
  if (error) return new Response("Could not claim mail", { status: 500 });
  let failures = 0;
  for (const job of jobs) {
    let failure = null;
    try {
      const language = job.locale === "es" ? 2 : 0;
      const copy = messages[job.kind];
      const time = new Intl.DateTimeFormat(language ? "es-ES" : "en-GB", {
        timeZone: "Europe/Madrid", dateStyle: "full", timeStyle: "short",
      }).format(new Date(job.starts_at));
      failure = await send({
        to: job.recipient,
        subject: copy[language],
        text: [copy[language + 1], time + " · Málaga", dashboardUrl.href].join("\n\n"),
      }, "urbuddy/" + job.id, 7000);
    } catch {
      failure = "Email request failed";
    }
    const result = await db.rpc("finish_appointment_mail", {
      p_id: job.id, p_attempt: job.attempts, p_error: failure,
    });
    if (failure || result.error) failures++;
  }
  return Response.json({ processed: jobs.length, failures }, { status: failures ? 502 : 200 });
});
