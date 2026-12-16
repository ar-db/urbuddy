import { Webhook } from "npm:standardwebhooks@1.0.0";
import { createResendSender } from "../_shared/resend.ts";

type AuthEmail = {
  user?: { email?: string };
  email_data?: { email_action_type?: string; token?: string };
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const hookSecret = Deno.env.get("SEND_EMAIL_HOOK_SECRET");
  const send = createResendSender();
  if (!hookSecret || !send) return new Response(null, { status: 503 });

  let payload: AuthEmail;
  try {
    payload = new Webhook(hookSecret.replace(/^v1,whsec_/, ""))
      .verify(await request.text(), Object.fromEntries(request.headers)) as AuthEmail;
  } catch {
    return new Response(null, { status: 401 });
  }

  const email = payload.user?.email;
  const token = payload.email_data?.token;
  const action = payload.email_data?.email_action_type;
  if (!email || !token || !/^\d{6,8}$/.test(token) || (action !== "signup" && action !== "magiclink")) {
    return Response.json({ error: { message: "Unsupported UrBuddy verification request" } }, { status: 422 });
  }

  const failure = await send({
    to: email,
    subject: "UrBuddy · Your sign-in code / Tu código de acceso",
    text: [
      "Your UrBuddy sign-in code is " + token + ".",
      "Tu código de acceso a UrBuddy es " + token + ".",
      "If you didn’t request a code, you can ignore this email.",
      "Si no has solicitado un código, puedes ignorar este correo.",
    ].join("\n\n"),
  }, "urbuddy-auth/" + request.headers.get("webhook-id"), 3500);
  return failure
    ? Response.json({ error: { message: "UrBuddy could not send the verification email" } }, { status: 502 })
    : Response.json({});
});
