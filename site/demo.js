import { zone } from "./dates.js";

const storage = "urbuddy-demo-v1";
const samples = () => Array.from({ length: 10 }, (_, index) => {
  const date = new Date(Date.now() + (1 + Math.floor(index / 2)) * 86400000);
  date.setUTCHours(index % 2 ? 15 : 9, 0, 0, 0);
  return { id: date.toISOString(), starts_at: date.toISOString(), ends_at: new Date(+date + 3600000).toISOString(),
    buddy_name: index % 2 ? "Lucía" : "Mateo", buddy: "demo-buddy", price_cents: index % 2 ? 2000 : 0 };
});
const state = () => JSON.parse(localStorage.getItem(storage) || '{"appointments":[],"slots":[]}');
const write = data => localStorage.setItem(storage, JSON.stringify(data));
const authKey = "urbuddy-demo-email";
let codeEmail;
const demoUser = () => {
  const email = sessionStorage.getItem(authKey);
  return email ? { id: email, email } : null;
};
const active = record => ["pending", "confirmed"].includes(record.status);
const overlaps = (a, b) => a.starts_at < b.ends_at && b.starts_at < a.ends_at;
const allSlots = data => [...samples(), ...data.slots].filter(slot => Date.parse(slot.starts_at) > Date.now());
const occupant = (data, id) => data.appointments.find(item =>
  item.slot_id === id && (active(item) || item.status === "completed"));
const available = data => allSlots(data).filter(slot => !occupant(data, slot.id));
const requiredUser = () => {
  const user = demoUser();
  if (!user) throw Error("auth_required");
  return user;
};
export const demoApi = {
  async directory() {
    return [...new Set(allSlots(state()).map(slot => slot.buddy_name))].map(name => ({
      id: name, display_name: name, languages: ["en", "es"], reference_count: 0, public_handles: [],
    }));
  },
  async application() {
    return state().application?.[requiredUser().email] ?? null;
  },
  async apply(form) {
    const user = requiredUser();
    const data = state();
    data.application ??= {};
    if (data.application[user.email]) throw Error("already_applied");
    data.application[user.email] = {active: false, verified: 0, references: [form.first, form.second].map(handle => ({id: handle, handle, confirmed: false}))};
    write(data);
  },
  async referenceStatuses() {
    return (await demoApi.application())?.references ?? [];
  },
  async shareReference() {
    return null;
  },
  async referenceSubject() {
    return null;
  },

  async validateReference() {
    return false;
  },

  async user() {
    return demoUser();
  },
  async sendCode(email) {
    codeEmail = email;
  },
  async verify(email, token) {
    if (email !== codeEmail || token !== "123456") throw Error("invalid_code");
    codeEmail = undefined;
    sessionStorage.setItem(authKey, email);
    return demoUser();
  },
  async signOut() {
    sessionStorage.removeItem(authKey);
  },
  async slots(_language, buddy) {
    return available(state()).filter(slot => !buddy || slot.buddy_name === buddy)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  },
  async book(request) {
    const data = state();
    const user = requiredUser();
    if (data.appointments.some(record => record.id === request.id && record.requester === user.email)) return;
    if (!available(data).some(slot => slot.id === request.slot.id)) throw Error("slot_unavailable");
    if (data.appointments.some(record => record.requester === user.email && active(record) && overlaps(record, request.slot))) throw Error("slot_unavailable");
    const { id, slot, category, language, details } = request;
    data.appointments.unshift({ ...slot, id, slot_id: slot.id, requester: user.email,
      category, language, details, status: "pending" });
    write(data);
  },
  async dashboard() {
    const user = requiredUser();
    const data = state();
    const requested = data.appointments.filter(item => item.requester === user.email);
    return {
      requested, incoming: requested, is_buddy: true,
      slots: allSlots(data).map(slot => ({
        ...slot, status: occupant(data, slot.id)?.status ?? "available",
      })),
    };
  },
  async change(id, action, meeting) {
    requiredUser();
    const data = state();
    const item = data.appointments.find(record => record.id === id);
    const valid = { confirm: ["pending"], decline: ["pending"], cancel: ["pending", "confirmed"], complete: ["confirmed"] };
    if (!item || !valid[action]?.includes(item.status)) throw Error("invalid_transition");
    if (action === "confirm") item.meeting = meeting;

    item.status = { confirm: "confirmed", decline: "declined", cancel: "cancelled", complete: "completed" }[action];
    write(data);
  },
  async review(id, rating, comment) {
    const user = requiredUser();
    const data = state();
    const item = data.appointments.find(record => record.id === id && record.requester === user.email);
    if (!item || item.status !== "completed" || item.rating) throw Error("invalid_transition");
    Object.assign(item, { rating, comment });
    write(data);
  },
  async addSlot(date, time, priceCents) {
    requiredUser();
    const wall = Date.parse(date + "T" + time + "Z");
    const offsetName = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(wall).find(part => part.type === "timeZoneName").value.slice(3);
    const start = Date.parse(date + "T" + time + ":00" + offsetName);
    if (!Number.isFinite(start) || start <= Date.now()) throw Error("invalid_date");
    const slot = { id: crypto.randomUUID(), starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + 3600000).toISOString(), buddy_name: "Demo buddy", buddy: "demo-buddy", price_cents: priceCents };
    const data = state();
    if (allSlots(data).some(other => overlaps(slot, other))) throw Error("slot_unavailable");
    data.slots.push(slot);
    write(data);
  },
  async removeSlot(id) {
    requiredUser();
    const data = state();
    if (data.appointments.some(item => item.slot_id === id && active(item))) throw Error("slot_unavailable");
    data.slots = data.slots.filter(slot => slot.id !== id);
    write(data);
  },
};
