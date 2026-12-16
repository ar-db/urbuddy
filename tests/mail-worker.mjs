import assert from "node:assert/strict";
import { loadMailHandler } from "./load-mail-handler.mjs";

const jobs = [
  { id: "request", kind: "pending", recipient: "buddy@example.test", locale: "en", starts_at: "2026-12-17T10:00:00Z", attempts: 1 },
  { id: "confirm", kind: "confirmed", recipient: "requester@example.test", locale: "es", starts_at: "2026-12-17T10:00:00Z", attempts: 2 },
];
const sent = [];
const outcomes = [];
let claims = 0;
const env = {
  APPOINTMENT_MAIL_TOKEN: "local-worker-token", SUPABASE_URL: "http://local.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "local-service-key", RESEND_API_KEY: "local-mail-key",
  MAIL_FROM: "UrBuddy <urbuddy@k-aayii.es>", URBUDDY_SITE_URL: "https://example.test/urbuddy/",
};
const handler = await loadMailHandler("send-appointment-mail", env, {
  createClient() {
    return { async rpc(name, args) {
      if (name === "claim_appointment_mail") { claims++; return {data:jobs}; }
      assert.equal(name,"finish_appointment_mail");
      outcomes.push(JSON.parse(JSON.stringify(args)));
      return {};
    } };
  },
  async fetch(url, options) {
    assert.equal(url,"https://api.resend.com/emails");
    assert.equal(options.headers.Authorization,"Bearer local-mail-key");
    sent.push({key:options.headers["Idempotency-Key"], ...JSON.parse(options.body)});
    return new Response(null,{status:sent.length === 1 ? 200 : 429});
  },
});
const request = (method, authorization) => new Request("http://local.invalid",{method,headers:authorization ? {authorization} : {}});
assert.equal((await handler(request("GET"))).status,405);
assert.equal((await handler(request("POST","Bearer wrong-token"))).status,401);
assert.equal(claims,0);
const response = await handler(request("POST","Bearer local-worker-token"));
assert.equal(response.status,502);
assert.deepEqual(await response.json(),{processed:2,failures:1});
assert.deepEqual(sent.map(mail=>mail.key),["urbuddy/request","urbuddy/confirm"]);
assert.ok(sent.every(mail => mail.from === "UrBuddy <urbuddy@k-aayii.es>"));
assert.ok(sent[0].text.includes("https://example.test/urbuddy/#appointments"));
assert.equal(sent[1].subject,"Tu cita en UrBuddy está confirmada");
assert.deepEqual(outcomes,[
  {p_id:"request",p_attempt:1,p_error:null},
  {p_id:"confirm",p_attempt:2,p_error:"Email API HTTP 429"},
]);
console.log("Passed: worker rejects unauthorized calls, builds localized email, sends stable idempotency keys, and records provider failures for retry.");
