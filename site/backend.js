import { config } from "./config.js";
import { demoApi } from "./demo.js";

export const demo = !config.supabaseUrl && !config.supabasePublishableKey;

let client;
async function getClient() {
  if (!client) {
    if (!config.supabaseUrl || !config.supabasePublishableKey) throw Error("configuration");
    client = import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.109.0/+esm")
      .then(({ createClient }) => createClient(config.supabaseUrl, config.supabasePublishableKey))
      .catch(error => { client = undefined; throw error; });
  }
  return client;
}
const unwrap = ({ data, error }) => { if (error) throw error; return data; };
const rpc = async (name, args) => unwrap(await (await getClient()).rpc(name, args));

const liveApi = {
  directory: () => rpc("buddy_directory"),
  application: () => rpc("buddy_application_status"),
  apply: ({ name, languages, locale, first, second }) => rpc("apply_as_buddy", {
    p_name: name, p_languages: languages, p_locale: locale, p_first: first, p_second: second,
  }),
  referenceStatuses: () => rpc("buddy_reference_status"),
  shareReference: id => rpc("share_buddy_reference", { p_reference: id }),
  referenceSubject: code => rpc("buddy_reference_subject", { p_code: code }),
  validateReference: (code, attest, share) => rpc("validate_whatsapp_reference", {
    p_code: code, p_attest: attest, p_share: share,
  }),
  async user() {
    return unwrap(await (await getClient()).auth.getSession()).session?.user ?? null;
  },
  async sendCode(email) {
    unwrap(await (await getClient()).auth.signInWithOtp({ email }));
  },
  async verify(email, token) {
    return unwrap(await (await getClient()).auth.verifyOtp({ email, token, type: "email" })).user;
  },
  async signOut() {
    unwrap(await (await getClient()).auth.signOut({ scope: "local" }));
  },
  slots: (language, buddy) => rpc("available_slots", { p_language: language, p_buddy: buddy || null }),
  book: ({id, slot, category, language, details, locale}) => rpc("request_appointment", {
    p_id: id, p_slot: slot.id, p_category: category, p_language: language, p_details: details, p_locale: locale,
    p_price_cents: slot.price_cents ?? null,
  }),
  dashboard: () => rpc("appointment_dashboard"),
  change: (id, action, meeting) => rpc("change_appointment", { p_id: id, p_action: action, p_meeting: meeting ?? null }),
  review: (id, rating, comment) => rpc("review_appointment", { p_id: id, p_rating: rating, p_comment: comment }),
  addSlot: (date, time, priceCents) => rpc("add_availability", { p_date: date, p_time: time, p_price_cents: priceCents }),
  removeSlot: id => rpc("remove_availability", { p_slot: id }),
};

export const api = demo ? demoApi : liveApi;
