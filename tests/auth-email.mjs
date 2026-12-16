import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { loadMailHandler } from "./load-mail-handler.mjs";

const require = createRequire(resolve(process.env.URBUDDY_QA_DIR ?? ".", "package.json"));
const { Webhook } = require("standardwebhooks");
const secret = Buffer.alloc(32, 1).toString("base64");
let providerStatus = 200;
const delivered = [];
const handler = await loadMailHandler("send-auth-email", {
  SEND_EMAIL_HOOK_SECRET:"v1,whsec_" + secret,
  RESEND_API_KEY:"test-provider-key",
  MAIL_FROM:"UrBuddy <urbuddy@k-aayii.es>",
}, {
  Webhook,
  async fetch(url, options) {
    assert.equal(url,"https://api.resend.com/emails");
    assert.equal(options.headers.Authorization,"Bearer test-provider-key");
    delivered.push({key:options.headers["Idempotency-Key"], ...JSON.parse(options.body)});
    return new Response(null,{status:providerStatus});
  },
});
const url = "https://example.test/functions/v1/send-auth-email";
function signRequest(action, token, signed = true) {
  const payload = JSON.stringify({user:{email:"reference@example.test"},email_data:{email_action_type:action,token}});
  const id = "test-webhook-id";
  const now = new Date();
  const headers = signed ? {
    "webhook-id":id,
    "webhook-timestamp":String(Math.floor(now.getTime() / 1000)),
    "webhook-signature":new Webhook(secret).sign(id,now,payload),
  } : {};
  return new Request(url,{method:"POST",headers,body:payload});
}
assert.equal((await handler(new Request(url))).status,405);
assert.equal((await handler(signRequest("signup","123456",false))).status,401);
assert.equal((await handler(signRequest("email_change","123456"))).status,422);
assert.equal((await handler(signRequest("signup","invalid"))).status,422);
assert.equal(delivered.length,0);
for (const [action,token] of [["signup","123456"],["magiclink","00123456"]]) {
  const response = await handler(signRequest(action,token));
  assert.equal(response.status,200);
  assert.match(response.headers.get("content-type"),/^application\/json/);
  assert.ok(delivered.at(-1).text.includes(token));
  assert.equal(delivered.at(-1).key,"urbuddy-auth/test-webhook-id");
  assert.equal(delivered.at(-1).from,"UrBuddy <urbuddy@k-aayii.es>");
}
providerStatus = 429;
assert.equal((await handler(signRequest("magiclink","123456"))).status,502);
console.log("Passed: signed signup and sign-in codes, unsigned rejection, sender, and provider error handling.");
