type Email = {
  to: string;
  subject: string;
  text: string;
};

export function createResendSender() {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("MAIL_FROM");
  if (!key || !from) return null;

  return async (email: Email, idempotencyKey: string, timeoutMs: number) => {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ ...email, from, to: [email.to] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel();
      return response.ok ? null : "Email API HTTP " + response.status;
    } catch {
      return "Email request failed";
    }
  };
}
