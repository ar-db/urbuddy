import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve, extname, sep } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const require = createRequire(resolve(process.env.URBUDDY_QA_DIR ?? ".", "package.json"));
const { chromium } = require("playwright-core");
const { createClient } = require("@supabase/supabase-js");
const status = JSON.parse(process.env.URBUDDY_STATUS_FILE ?
  await readFile(process.env.URBUDDY_STATUS_FILE, "utf8") :
  execFileSync("supabase", ["status", "-o", "json"], { encoding:"utf8", stdio:["ignore","pipe","ignore"] }));
assert.match(status.API_URL, /^http:\/\/(127\.0\.0\.1|localhost):55321$/);
const database = new URL(status.DB_URL);
assert.ok(["127.0.0.1","localhost"].includes(database.hostname) && database.port === "55322");
const publishable = status.PUBLISHABLE_KEY || status.ANON_KEY;
const localConfig = "export const config = " + JSON.stringify({
  supabaseUrl:status.API_URL, supabasePublishableKey:publishable,
});
const admin = createClient(status.API_URL, status.SECRET_KEY || status.SERVICE_ROLE_KEY);
const mail = status.MAILPIT_URL;
const sql = query => execFileSync("psql", [status.DB_URL, "-X", "-v", "ON_ERROR_STOP=1", "-tAc", query], { encoding:"utf8" }).trim();
const root = resolve("site");
const mime = { ".html":"text/html", ".css":"text/css", ".js":"text/javascript", ".jpg":"image/jpeg", ".svg":"image/svg+xml" };
const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,"http://localhost").pathname;
    if (path === "/config.js") {
      res.writeHead(200, {"Content-Type":"text/javascript"});
      res.end(localConfig);
      return;
    }
    const filename = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!filename.startsWith(root + sep)) { res.writeHead(404).end(); return; }
    const bytes = await readFile(filename);
    res.writeHead(200, {"Content-Type":mime[extname(filename)] || "application/octet-stream"});
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(ready => server.listen(55330,"127.0.0.1",ready));
const base = process.env.URBUDDY_FRONTEND_URL ?? "http://127.0.0.1:55330/";
const browser = await chromium.launch({executablePath:process.env.URBUDDY_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"});
const errors = [];
const run = Date.now().toString(36);
const address = role => role + "-" + run + "@example.com";
const refNames = ["reference.one", "reference.two"].map(name => name + "." + run);
const accounts = {};
async function pageFor() {
  const page = await browser.newPage({viewport:{width:1440,height:950}});
  if (process.env.URBUDDY_FRONTEND_URL) {
    // Exercise the deployed assets while keeping writes in the local test database.
    await page.route(new URL("config.js",base).href, route =>
      route.fulfill({ contentType:"text/javascript", body:localConfig }));
    await page.route(status.API_URL + "/**", async route => {
      const response = await route.fetch();
      await route.fulfill({response});
    });
  }
  page.on("pageerror",error => errors.push(error.message));
  return page;
}
const pane = page => page.getByRole("dialog");
const press = (page, name) => pane(page).getByRole("button",{name,exact:true}).click();
const siteButton = (page,name) => page.getByRole("button",{name,exact:true}).first().click();
const title = (page,name) => pane(page).getByRole("heading",{name,exact:true}).waitFor();
async function otp(email) {
  for (let attempt=0;attempt<30;attempt++) {
    const list = await (await fetch(mail + "/api/v1/messages")).json();
    const item = list.messages.find(item => item.To.some(to => to.Address === email));
    if (item) {
      const message = await (await fetch(mail + "/api/v1/message/" + item.ID)).json();
      const code = /\b\d{6,8}\b/.exec(message.Text + " " + message.HTML);
      if (code) return code[0];
    }
    await pause(250);
  }
  throw Error("No OTP captured for " + email);
}
async function authenticate(page, role) {
  const email = address(role);
  await title(page,"Sign in with email");
  await pane(page).locator("[name=email]").fill(email);
  await press(page,"Send code");
  await title(page,"Check your email");
  const code = await otp(email);
  await pane(page).locator("[name=code]").fill(code);
  await press(page,"Verify code");
}
async function clientFor(page, role) {
  const session = await page.evaluate(() => JSON.parse(Object.entries(localStorage)
    .find(([key]) => key.startsWith("sb-") && key.endsWith("-auth-token"))?.[1] || "null"));
  assert.equal(session?.user?.email,address(role));
  const client = createClient(status.API_URL,publishable,{auth:{persistSession:false,autoRefreshToken:false},
    global:{headers:{Authorization:"Bearer " + session.access_token}}});
  accounts[role] = client;
  return client;
}
async function rpc(client,name,args) {
  const {data,error} = await client.rpc(name,args);
  assert.ifError(error);
  return data;
}
const close = page => pane(page).getByRole("button",{name:"Close",exact:true}).click();

try {
  const buddy = await pageFor();
  await buddy.goto(base);
  await buddy.locator(".hero-photo img").evaluate(image => image.decode());
  if (process.env.URBUDDY_SCREENSHOT_DIR) {
    await buddy.screenshot({path:resolve(process.env.URBUDDY_SCREENSHOT_DIR,"urbuddy-desktop.png"),fullPage:true});
  }
  await siteButton(buddy,"Become a buddy");
  await authenticate(buddy,"buddy");
  await title(buddy,"Become a buddy");
  const apply = pane(buddy);
  await apply.locator("[name=name]").fill("Test Buddy " + run);
  await apply.locator("[value=en][type=checkbox]").check();
  await apply.locator("[name=first]").fill("@" + refNames[0]);
  await apply.locator("[name=second]").fill("@" + refNames[0]);
  await apply.locator("input[required][type=checkbox]").check();
  await press(buddy,"Submit application");
  await apply.getByRole("alert").getByText(/two different/).waitFor();
  await apply.locator("[name=second]").fill("@" + refNames[1]);
  await press(buddy,"Submit application");
  await apply.getByText("0 / 2 confirmed references").waitFor();
  await press(buddy,"My appointments");
  await apply.getByRole("heading",{name:"My profile"}).waitFor();
  await apply.getByText("Waiting for references",{exact:true}).waitFor();
  await press(buddy,"View buddy verification");
  const buddyClient = await clientFor(buddy,"buddy");
  const invalidSlot = await buddyClient.rpc("add_availability",{p_date:"2099-01-01",p_time:"12:00"});
  assert.match(invalidSlot.error.message,/auth_required/);
  const links = [];
  for (const handle of refNames) {
    await apply.locator(".record").filter({hasText:"@" + handle}).getByRole("button").click();
    const message = await apply.locator("textarea").inputValue();
    const link = message.match(/http[^\s]+#reference=[a-f0-9-]+/)[0];
    assert.match(await apply.getByRole("link",{name:"Open WhatsApp"}).getAttribute("href"),/^https:\/\/wa\.me\/\?text=/);
    links.push(link);
    await press(buddy,"Back to verification");
  }
  const code = link => new URL(link).hash.slice("#reference=".length);
  assert.notEqual(links[0],links[1]);
  const anon = createClient(status.API_URL,publishable);
  assert.ok((await anon.rpc("validate_whatsapp_reference",{p_code:code(links[0]),p_attest:true,p_share:true})).error);
  assert.equal(await rpc(buddyClient,"validate_whatsapp_reference",{p_code:code(links[0]),p_attest:true,p_share:true}),false);
  assert.ok((await anon.from("whatsapp_references").select("*")).error);
  for (const [index,link] of links.entries()) {
    const role = "ref" + index;
    const referee = await pageFor();
    await referee.goto(link);
    await authenticate(referee,role);
    await title(referee,"Confirm a buddy reference");
    await pane(referee).getByText("Test Buddy " + run,{exact:true}).waitFor();
    const client = await clientFor(referee,role);
    assert.equal(await rpc(client,"validate_whatsapp_reference",{p_code:code(link),p_attest:false,p_share:true}),false);
    await pane(referee).locator("[name=attest]").check();
    await pane(referee).locator("[name=share]").check();
    await press(referee,"Confirm reference");
    await title(referee,"Reference confirmed");
    assert.equal(await rpc(client,"validate_whatsapp_reference",{p_code:code(link),p_attest:true,p_share:true}),false);
    if (!index) {
      assert.equal(await rpc(client,"validate_whatsapp_reference",{p_code:code(links[1]),p_attest:true,p_share:true}),false);
      assert.ok(!(await rpc(anon,"buddy_directory")).some(item=>item.display_name.endsWith(run)));
    }
  }
  await press(buddy,"Refresh status");
  await apply.getByText("2 / 2 confirmed references").waitFor();
  await press(buddy,"My appointments");
  await apply.getByText("✓ Verified buddy",{exact:true}).waitFor();
  assert.ok((await rpc(anon,"buddy_directory")).some(item=>item.display_name.endsWith(run)));
  const date = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Madrid"}).format(Date.now()+86400000);
  for (const [time, pricing] of [["10:00","fixed"],["12:00","free"],["14:00","agreed"]]) {
    await pane(buddy).locator("[name=date]").fill(date);
    await pane(buddy).locator("[name=time]").fill(time);
    await pane(buddy).locator("[name=pricing]").selectOption(pricing);
    const amount = pane(buddy).locator("[name=price]");
    if (pricing === "fixed") await amount.fill("25.50");
    else assert.ok(await amount.isDisabled());
    await press(buddy,"Add 1-hour slot");
    await pane(buddy).getByText(new RegExp(time + "–")).waitFor();
  }
  assert.ok(!(await rpc(buddyClient,"available_slots",{p_language:"en"})).some(slot=>slot.buddy_name.endsWith(run)));
  const ownDirectoryCard = page => pane(page).locator(".record").filter({hasText:"Test Buddy " + run});
  await close(buddy);
  await siteButton(buddy,"Browse buddies");
  await ownDirectoryCard(buddy).getByRole("button",{name:"Manage availability"}).click();
  const availability = pane(buddy).getByRole("heading",{name:"Your availability"});
  await availability.waitFor();
  assert.equal(await availability.evaluate(heading => heading === document.activeElement),true);
  await pane(buddy).getByText(/10:00–/).waitFor();
  const guest = await pageFor();
  await guest.goto(base);
  await siteButton(guest,"Browse buddies");
  const card = ownDirectoryCard;
  await card(guest).waitFor();
  assert.equal(await card(guest).getByText(/verified by|verified references/i).count(),0);
  const publicSlots = (await rpc(anon,"available_slots",{p_language:"en"})).filter(slot=>slot.buddy_name.endsWith(run));
  assert.equal(publicSlots[0].reference_count,0);
  assert.deepEqual(publicSlots.map(slot=>slot.price_cents),[2550,0,null]);
  await press(guest,"Sign in to see references");
  await authenticate(guest,"guest");
  await card(guest).getByText("✓ Verified by @" + refNames[0]).waitFor();
  const guestClient = await clientFor(guest,"guest");
  const paidRequest = {p_slot:publicSlots[0].id, p_category:"paperwork", p_language:"en",
    p_details:"Help me prepare my paperwork.", p_locale:"en"};
  const mismatchedPrice = await guestClient.rpc("request_appointment",{
    ...paidRequest,p_id:crypto.randomUUID(),p_price_cents:0,
  });
  assert.match(mismatchedPrice.error.message,/price_changed/);

  async function book(index, priceText) {
    if (!(await pane(guest).getByRole("heading",{name:"Browse buddies"}).count())) {
      if (await pane(guest).isVisible()) await close(guest);
      await siteButton(guest,"Browse buddies");
    }
    await card(guest).getByRole("button",{name:"Choose buddy"}).click();
    await pane(guest).locator("[name=category]").selectOption("paperwork");
    await pane(guest).locator("textarea").fill("Help me prepare the documents for my appointment.");
    await press(guest,"See available times");
    const option = pane(guest).getByRole("radio").nth(index);
    await option.check();
    const slot = await option.getAttribute("value");
    await press(guest,"Review request");
    if (priceText) await pane(guest).getByText(priceText,{exact:false}).waitFor();
    await press(guest,"Send request");
    await title(guest,"Request sent");
    return slot;
  }
  const slot = await book(0,"€25.50 for 1 hour");
  assert.equal(slot,paidRequest.p_slot);
  const duplicate = await guestClient.rpc("request_appointment",{
    ...paidRequest,p_id:crypto.randomUUID(),p_price_cents:2550,
  });
  assert.match(duplicate.error.message,/slot_unavailable/);
  const guestRecords = await rpc(guestClient,"appointment_dashboard");
  assert.equal(guestRecords.requested[0].price_cents,2550);
  const id = guestRecords.requested[0].id;
  assert.match((await guestClient.rpc("change_appointment",{p_id:id,p_action:"confirm",p_meeting:"Office"})).error.message,/invalid_transition/);
  await press(buddy,"Refresh");
  await press(buddy,"Confirm");
  await pane(buddy).locator("[name=meeting]").fill("Meet at the main entrance.");
  await press(buddy,"Confirm appointment");
  await pane(buddy).getByText(/Meet at the main entrance/).waitFor();
  await press(guest,"My appointments");
  const download = guest.waitForEvent("download");
  await press(guest,"Add to calendar");
  assert.equal((await download).suggestedFilename(),"urbuddy-appointment.ics");
  assert.match((await buddyClient.rpc("change_appointment",{p_id:id,p_action:"complete"})).error.message,/invalid_transition/);
  sql("update public.appointments set starts_at=now()-interval '2 hours', ends_at=now()-interval '1 hour' where id='" + id + "'");
  await press(buddy,"Refresh");
  await press(buddy,"Mark complete");
  await pane(buddy).getByText("Completed",{exact:true}).first().waitFor();
  await press(guest,"Refresh");
  await press(guest,"Leave feedback");
  await pane(guest).getByRole("radio",{name:"5/5"}).check();
  await pane(guest).locator("textarea").fill("Very helpful.");
  await press(guest,"Save feedback");
  await pane(guest).getByText(/Very helpful/).waitFor();

  await book(0,"Free");
  await press(buddy,"Refresh");
  await press(buddy,"Decline");
  await press(buddy,"Decline appointment");
  await pane(buddy).getByText("Declined",{exact:true}).waitFor();
  const agreedSlot = await book(1,"To be discussed/agreed");
  const agreedAppointment = (await rpc(guestClient,"appointment_dashboard")).requested.find(item=>item.slot_id === agreedSlot);
  assert.equal(agreedAppointment.price_cents,null);
  await press(guest,"My appointments");
  await press(guest,"Cancel appointment");
  await press(guest,"Cancel appointment");
  await pane(guest).getByText("Cancelled",{exact:true}).waitFor();
  const jobs = [];
  const pendingMail = Number(sql("select count(*) from public.appointment_mail where sent_at is null and available_at <= now()"));
  for (let batch = 0; batch < Math.ceil(pendingMail / 8); batch++) {
    const claimed = await rpc(admin,"claim_appointment_mail");
    jobs.push(...claimed.filter(row => row.buddy_name.endsWith(run)));
    if (claimed.length < 8) break;
  }
  for (const kind of ["pending","confirmed","completed","declined","cancelled","buddy_cancelled"]) {
    assert.ok(jobs.some(row=>row.kind===kind),kind + " missing outbox entry");
  }
  await rpc(admin,"finish_appointment_mail",{p_id:jobs[0].id,p_attempt:jobs[0].attempts,p_error:null});
  assert.equal(sql("select (sent_at is not null)::text from public.appointment_mail where id='" + jobs[0].id + "'"),"true");
  sql("update public.whatsapp_references set revoked_at=now() where handle='" + refNames[0] + "'");
  assert.ok(!(await rpc(guestClient,"buddy_directory")).some(item=>item.display_name.endsWith(run)));
  assert.ok(!(await rpc(anon,"available_slots",{p_language:"en"})).some(item=>item.buddy_name.endsWith(run)));
  await press(buddy,"Refresh");
  await apply.getByText("Verification paused",{exact:true}).waitFor();
  await press(guest,"Sign out");
  await guest.setViewportSize({width:390,height:844});
  await guest.getByRole("button",{name:"Cambiar a español"}).click();
  assert.equal(await guest.locator("html").getAttribute("lang"),"es");
  assert.ok(await guest.evaluate(()=>document.documentElement.scrollWidth === innerWidth));
  if (process.env.URBUDDY_SCREENSHOT_DIR) {
    await guest.screenshot({path:resolve(process.env.URBUDDY_SCREENSHOT_DIR,"urbuddy-mobile.png"),fullPage:true});
  }
  assert.deepEqual(errors,[]);
  console.log("Passed: local email OTP, application validation, reference links and consent, account separation, badge privacy, buddy slots, booking, confirmation, calendar, completion, feedback, decline, cancel, queue, revocation, sign-out and Spanish mobile layout.");
} finally {
  await browser.close();
  await new Promise(done=>server.close(done));
}
