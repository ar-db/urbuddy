import { api, demo } from "./backend.js";
import { zone, day, later } from "./dates.js";
import { icon } from "./icons.js";
import es from "./es.js";

const dialog = document.querySelector("dialog");
const content = document.querySelector("#dialog-content");
const account = document.querySelector("#account-button");
const toast = document.querySelector("#site-status");
const staticCopy = [...document.querySelectorAll("[data-text],[data-aria],[data-alt]")].map(node => {
  const attribute = node.dataset.aria ? "aria-label" : node.dataset.alt ? "alt" : null;
  return { node, attribute, key: node.dataset.text || node.dataset.aria || node.dataset.alt,
    original: attribute ? node.getAttribute(attribute) : node.textContent };
});
const english = Object.fromEntries(staticCopy.map(({key, original}) => [key, original]));
let locale = localStorage.getItem("urbuddy-language") === "es" ? "es" : "en";
let user, view, draft, slots, dashboard, email, returnTo, reviewId, opener, busy, prompt;
let directory = [];
const referralCode = /^#reference=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(location.hash)?.[1];
if (referralCode) history.replaceState(null, "", location.pathname + location.search);
const t = (en, spanish) => locale === "es" ? spanish : en;
const word = key => t(english[key] || key, es[key] || english[key] || key);
const safe = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;",
})[char]);
const fmt = (date, options) => new Intl.DateTimeFormat(t("en-GB", "es-ES"), { timeZone: zone, ...options }).format(new Date(date));
const references = count => !demo && count >= 2
  ? ' · ' + count + t(' verified references', ' referencias verificadas') : '';
const when = item => fmt(item.starts_at, { weekday:"short", month:"short", day:"numeric" }) +
  " · " + fmt(item.starts_at,{ hour:"2-digit", minute:"2-digit" }) + "–" + fmt(item.ends_at,{ hour:"2-digit", minute:"2-digit" });
const categories = ["paperwork","language","settling","everyday","other"];
const languages = { en:"English", es:"Español", fr:"Français", de:"Deutsch", ar:"العربية", hi:"हिन्दी", it:"Italiano", pt:"Português", uk:"Українська" };
const categoryName = key => key === "other" ? t("Something else","Otra cosa") : word(key);
const button = (label, action, attrs = "", kind = "outline") => '<button class="button button-' + kind + '" type="button" data-action="' + action + '" ' + attrs + '>' + safe(label) + '</button>';
const submit = label => '<button type="submit" class="button button-primary">' + safe(label) + '</button>';
const back = (action = "details") => button(t("Back","Atrás"), action);
const demoNote = () => demo ? '<p class="notice">' + t("Demo mode. Use sample information. This browser stores the demo and no email is sent.","Modo de prueba. Usa datos ficticios. La prueba se guarda en este navegador y no se envían correos.") + '</p>' : "";
const options = (values, name, selected) => values.map(value => '<option value="' + safe(value) + '"' +
  (selected === value ? " selected" : "") + '>' + safe(name(value)) + '</option>').join("");
const statusLabel = key => ({
  pending:t("Awaiting confirmation","Pendiente de confirmación"), confirmed:t("Confirmed","Confirmada"),
  declined:t("Declined","Rechazada"), cancelled:t("Cancelled","Cancelada"), completed:t("Completed","Completada"),
  expired:t("Expired","Vencida"), available:t("Available","Disponible"),
})[key];
const pill = key => '<span class="status status-' + safe(key) + '">' + safe(statusLabel(key)) + '</span>';
function priceLabel(cents) {
  if (cents == null) return t("To be discussed/agreed","Precio a acordar");
  if (cents === 0) return t("Free","Gratis");
  return new Intl.NumberFormat(t("en-GB","es-ES"),{style:"currency",currency:"EUR"}).format(cents / 100) +
    t(" for 1 hour"," por 1 hora");
}

function localize() {
  document.documentElement.lang = locale;
  document.title = "UrBuddy Málaga · " + word("heroFirst") + " " + word("heroSecond");
  for (const {node, attribute, key} of staticCopy) {
    if (attribute) node.setAttribute(attribute, word(key));
    else node.textContent = word(key);
  }
  const toggle = document.querySelector("[data-action=language]");
  toggle.setAttribute("aria-label", t("Cambiar a español","Switch to English"));
  document.querySelector("#language-label").textContent = locale.toUpperCase();
  account.textContent = user ? word("appointments") : t("Sign in","Iniciar sesión");
}
function show(next, title, markup) {
  view = next;
  content.innerHTML = '<h2 id="dialog-title" tabindex="-1">' + safe(title) + '</h2><p class="form-error" role="alert" hidden></p>' + markup;
  if (!dialog.open) {
    opener = document.activeElement;
    dialog.showModal();
  }
  content.querySelector("h2").focus({preventScroll:true});
  dialog.scrollTop = 0;
}
function details() {
  show("details", word("findBuddy"), '<div class="progress">' + t("Step 1 of 3 · Your request","Paso 1 de 3 · Tu solicitud") + '</div>' + demoNote() +
    (draft.buddy ? '<div class="row between"><p class="muted">' + safe(draft.buddy.display_name) + '</p>' +
      button(t("Change buddy","Cambiar de buddy"),"directory") + '</div>' : '') +
    '<form class="form-grid"><label>' + t("What do you need help with?","¿Para qué necesitas ayuda?") + '<select required name="category"><option value="">' +
    t("Choose a topic","Elige un tema") + '</option>' + options(categories, categoryName, draft.category) + '</select></label><label>' +
    t("Preferred language","Idioma preferido") + '<select name="language">' + options(draft.buddy?.languages ?? Object.keys(languages), key => languages[key], draft.language) +
    '</select></label><label>' + t("Tell your buddy a little more","Cuéntale más a tu buddy") +
    '<textarea name="details" minlength="12" maxlength="1500" required placeholder="' +
    t("I’d like someone to help me prepare for an appointment…","Me gustaría que alguien me ayudara a preparar una cita…") + '">' + safe(draft.details) +
    '</textarea><small>' + t("Include what you need, where you’d like to meet, and any questions about fees or expenses. Leave out sensitive information.","Indica qué necesitas, dónde te gustaría quedar y cualquier duda sobre el precio o los gastos. Evita los datos sensibles.") +
    '</small></label><div class="row">' + submit(t("See available times","Ver horarios disponibles")) + '</div></form>');
}
async function pickTime() {
  slots = await api.slots(draft.language, draft.buddy?.id);
  show("slots", t("Choose a time","Elige un horario"), '<div class="progress">' + t("Step 2 of 3 · Availability","Paso 2 de 3 · Disponibilidad") +
    '</div><p class="muted">' + t("Times shown in Málaga local time.","Horas en el horario local de Málaga.") + '</p>' +
    (slots.length ? '<form><div class="slot-list">' + slots.map(slot => '<label><input required name="slot" type="radio" value="' + safe(slot.id) +
      '"' + (draft.slot?.id === slot.id ? " checked" : "") + '><span><strong>' + safe(when(slot)) + '</strong><small>' + safe(slot.buddy_name + references(slot.reference_count)) +
      '</small><small>' + safe(priceLabel(slot.price_cents)) + '</small></span></label>').join("") +
      '</div><div class="row">' + back() + submit(t("Review request","Revisar solicitud")) + '</div></form>' :
      '<p class="empty">' + t("No upcoming times for this selection. Try another buddy or language, or check again later.","No hay horas próximas para esta selección. Prueba otro buddy, otro idioma o vuelve más tarde.") + '</p>' +
      '<div class="row">' + back() + button(word("navBuddies"),"directory") + '</div>'));
}
function summary() {
  show("summary", t("Review your request","Revisa tu solicitud"), '<div class="progress">' + t("Step 3 of 3 · Review","Paso 3 de 3 · Revisión") +
    '</div><div class="record"><h3>' + safe(categoryName(draft.category)) + '</h3><p>' + safe(draft.slot.buddy_name + references(draft.slot.reference_count)) + ' · ' + safe(when(draft.slot)) +
    ' · ' + safe(languages[draft.language]) + '</p><p><strong>' + t("Buddy’s price","Precio del buddy") + '</strong> · ' +
    safe(priceLabel(draft.slot.price_cents)) + '</p><p class="request-text">' + safe(draft.details) + '</p></div><p class="muted">' +
    (draft.slot.price_cents == null ? t("Ask your buddy to agree on a price before the visit.","Acuerda el precio con tu buddy antes de la visita.") :
      t("Your request is for the price shown above.","La solicitud se envía por el precio indicado arriba.")) +
    ' ' + t("Agree on any extra expenses and arrange payment, if applicable, directly with your buddy.","Acuerda con tu buddy cualquier gasto adicional y cómo realizar el pago, si procede.") +
    '</p><p class="muted">' +
    t("Your buddy will need to accept the request before the appointment is confirmed.","Tu buddy debe aceptar la solicitud para confirmar la cita.") +
    '</p><div class="row workspace-actions">' + back("slots") + button(user ? t("Send request","Enviar solicitud") : t("Verify email to continue","Verifica el correo para continuar"),
      "send", "", "primary") + '</div>');
}
function auth(step = "email") {
  const code = step === "code";
  show(step, code ? t("Check your email","Consulta tu correo") : t("Sign in with email","Inicia sesión con tu correo"), demoNote() +
    '<p class="muted">' + (code ? (demo ? t("Use demo code 123456.","Usa el código de prueba 123456.") :
      t("Enter the one-time code sent to ","Escribe el código de un solo uso enviado a ") + safe(email) + ".") :
      t("We’ll send a one-time code to sign in or create your account.","Te enviaremos un código de un solo uso para iniciar sesión o crear una cuenta.")) +
    '</p><form class="form-grid"><label>' + (code ? t("Verification code","Código de verificación") +
      '<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,8}" required>' :
      t("Email address","Correo electrónico") + '<input type="email" name="email" autocomplete="email" value="' + safe(email) + '" required>') +
    '</label><div class="row">' + submit(code ? t("Verify code","Verificar código") : t("Send code","Enviar código")) +
    (code ? button(t("Change email","Cambiar correo"),"email") + button(t("Resend code","Reenviar código"),"resend") : returnTo === "summary" ? back("summary") : "") +
    '</div></form>');
}
function record(item, incoming) {
  const future = Date.parse(item.starts_at) > Date.now();
  const status = item.status === "pending" && !future && !demo ? "expired" : item.status;
  const controls = [];
  const change = (label, action, style) => button(label,"change",'data-change="' + action + '" data-id="' + safe(item.id) + '"',style);
  if (incoming && status === "pending") {
    controls.push(change(t("Confirm","Confirmar"),"confirm","primary"), change(t("Decline","Rechazar"),"decline"));
  }
  if (incoming && status === "confirmed" && (demo || Date.parse(item.ends_at) <= Date.now())) {
    controls.push(change(t("Mark complete","Marcar como completada"),"complete","primary"));
  }
  if (["pending","confirmed"].includes(status) && future) {
    if (status === "confirmed") controls.push(button(t("Add to calendar","Añadir al calendario"),"calendar",'data-id="' + safe(item.id) + '"'));
    controls.push(change(t("Cancel appointment","Cancelar cita"),"cancel"));
  }
  if (!incoming && status === "completed" && !item.rating) controls.push(button(t("Leave feedback","Dejar una valoración"),"review",'data-id="' + safe(item.id) + '"',"primary"));
  return '<article class="record"><div class="row between"><h3>' + safe(categoryName(item.category)) + '</h3>' + pill(status) +
    '</div><p class="muted">' + safe(when(item)) + ' · ' + safe(incoming ? languages[item.language] : item.buddy_name) + '</p><p><strong>' +
    t("Buddy’s price","Precio del buddy") + '</strong> · ' + safe(priceLabel(item.price_cents)) + '</p><p>' + safe(item.details) +
    '</p>' + (item.meeting ? '<p><strong>' + t("Meeting plan","Punto de encuentro") + '</strong> · ' + safe(item.meeting) + '</p>' : "") +
    (item.rating ? '<p><strong>' + safe(item.rating) + '/5</strong> ' + safe(item.comment) + '</p>' : "") +
    '<div class="row">' + controls.join("") + '</div></article>';
}
function buddyVerification(application) {
  const { active, verified } = application;
  const confirmed = verified >= 2;
  const label = confirmed ? t("✓ Verified buddy","✓ Buddy verificado") :
    active ? t("Verification paused","Verificación pausada") : t("Waiting for references","Pendiente de referencias");
  return '<div class="row"><span class="status status-' + (confirmed ? "confirmed" : "pending") + '">' +
    label + '</span><span class="muted">' + safe(verified) + ' / 2 ' +
    t("confirmed references","referencias confirmadas") + '</span></div>';
}
async function appointments() {
  const [data, application] = await Promise.all([api.dashboard(), api.application()]);
  dashboard = data;
  const empty = '<p class="empty">' + t("No appointments yet.","Aún no hay citas.") + '</p>';
  const list = (items, incoming) => items.map(item => record(item,incoming)).join("") || empty;
  show("dashboard", word("appointments"), '<section class="record"><h3>' + t("My profile","Mi perfil") + '</h3><p class="muted">' +
    safe(user.email) + '</p>' + (application ? buddyVerification(application) +
      '<p>' + button(t("View buddy verification","Ver verificación de buddy"),"apply") + '</p>' : "") +
    '</section><p class="muted">' + t("Málaga local time","Hora local de Málaga") + '</p>' +
    demoNote() + '<div class="row">' + button(word("findBuddy"),"book","","primary") + button(t("Refresh","Actualizar"),"account") +
    button(t("Sign out","Cerrar sesión"),"signout") + '</div><section class="dashboard-section"><h3>' + t("Your requests","Tus solicitudes") +
    '</h3>' + list(dashboard.requested,false) + '</section>' + (dashboard.is_buddy ?
      '<section class="dashboard-section"><h3>' + t("Buddy requests","Solicitudes para el buddy") + '</h3>' +
      (demo ? '<p class="muted">' + t("Practice confirming and completing your own demo visit here.","Practica aquí confirmar y completar tu propia cita de prueba.") + '</p>' : "") +
      list(dashboard.incoming,true) + '</section><section class="dashboard-section"><h3 id="your-availability" tabindex="-1">' + t("Your availability","Tu disponibilidad") + '</h3>' +
      '<form class="form-grid"><div class="row"><label>' + t("Date","Fecha") + '<input type="date" name="date" min="' + day() + '" max="' + later(60) +
      '" required></label><label>' + t("Start time","Hora de inicio") + '<input type="time" name="time" required></label>' +
      '<label>' + t("Price","Precio") + '<select name="pricing" required><option value="">' +
      t("Choose a price option","Elige una opción de precio") + '</option><option value="free">' + priceLabel(0) +
      '</option><option value="fixed">' + t("Set a price","Fijar un precio") + '</option><option value="agreed">' +
      priceLabel(null) + '</option></select></label><div data-fixed-price hidden><label>' +
      t("Price for 1 hour (€)","Precio por 1 hora (€)") +
      '<input type="number" name="price" min="0.01" max="21474836.47" step="0.01" inputmode="decimal" required disabled></label></div>' +
      submit(t("Add 1-hour slot","Añadir una hora")) + '</div></form>' + dashboard.slots.map(slot => '<div class="record row between"><span>' +
      safe(when(slot)) + ' · ' + safe(priceLabel(slot.price_cents)) + '</span>' + pill(slot.status) + (slot.status === "available" && (!demo || slot.buddy_name === "Demo buddy") ?
        button(t("Remove","Quitar"),"remove",'data-id="' + safe(slot.id) + '"') : "") + '</div>').join("") + '</section>' : ""));
}
function review() {
  show("review", t("How did it go?","¿Cómo fue la cita?"), '<form class="form-grid"><fieldset class="rating"><legend>' +
    t("Rate your experience","Valora tu experiencia") + '</legend>' + [1,2,3,4,5].map(value =>
      '<label><input required type="radio" name="rating" value="' + value + '">' + value + '/5</label>').join("") +
    '</fieldset><label>' + t("Share your experience (optional)","Comparte tu experiencia (opcional)") +
    '<textarea maxlength="1500" name="comment"></textarea></label><p class="muted">' +
    t("Your buddy can see this feedback.","Tu buddy puede ver esta valoración.") + '</p><div class="row">' +
    back("account") + submit(t("Save feedback","Guardar valoración")) + '</div></form>');
}
async function showDirectory() {
  directory = await api.directory();
  const cards = directory.map((buddy, index) => {
    const ownProfile = !demo && buddy.id === user?.id;
    const handles = buddy.public_handles.map(handle =>
      '<button class="status status-confirmed reference-badge" type="button" data-action="copyHandle" data-handle="@' +
      safe(handle) + '" title="' + t("Copy WhatsApp username","Copiar usuario de WhatsApp") + '">✓ ' +
      t("Verified by","Verificado por") + ' @' + safe(handle) + '</button>').join("");
    return '<article class="record"><h3>' + safe(buddy.display_name) + '</h3><p class="muted">' +
      safe(buddy.languages.map(key => languages[key] ?? key).join(" · ")) + '</p>' +
      (handles ? '<div class="row">' + handles + '</div><p class="muted">' +
        t("Select a reference to copy their WhatsApp username.","Selecciona una referencia para copiar su usuario de WhatsApp.") + '</p>' :
        buddy.reference_count >= 2 ? '<p><span class="status status-confirmed">✓ ' + buddy.reference_count +
        t(" verified references"," referencias verificadas") + '</span></p>' : '') +
      (ownProfile
        ? '<p class="muted">' + t("This is your buddy profile. Other people can request your available times.","Este es tu perfil de buddy. Otras personas pueden solicitar tus horas disponibles.") +
          '</p><p>' + button(t("Manage availability","Gestionar disponibilidad"),"manageAvailability") + '</p>'
        : '<p>' + button(t("Choose buddy","Elegir buddy"),"chooseBuddy",'data-index="' + index + '"',"primary") + '</p>') + '</article>';
  }).join("");
  show("directory",word("navBuddies"), demoNote() +
    (!demo && !user ? '<p class="muted">' + t("Sign in with a verified email to see who endorsed each buddy.","Verifica tu correo para ver quién avala a cada buddy.") +
      '</p>' + button(t("Sign in to see references","Iniciar sesión para ver referencias"),"directoryAuth") : "") +
    (cards ? '<div class="directory-grid">' + cards + '</div>' : '<p class="empty">' +
      t("There are no approved buddies in the directory yet.","Todavía no hay buddies aprobados en el directorio.") + '</p>') +
    button(word("applyBuddy"),"apply"));
}
async function application() {
  const existing = await api.application();
  if (existing) {
    const statuses = await api.referenceStatuses();
    show("applicationStatus",word("applyBuddy"),buddyVerification(existing) +
      (existing.verified < 2 ? '<p class="notice">' +
        t("Send each reference their own link on WhatsApp. Your profile joins the directory after both people confirm.","Envía a cada referencia su propio enlace por WhatsApp. Tu perfil aparecerá en el directorio cuando ambas personas confirmen.") +
        '</p>' : '') +
      statuses.map(({id,handle,confirmed}) => '<div class="record"><div class="row between"><strong>@' + safe(handle) + '</strong>' +
        (confirmed ? '<span class="status status-confirmed">✓ ' + t("Confirmed","Confirmada") + '</span>' :
          button(t("Create WhatsApp message","Crear mensaje de WhatsApp"),"shareReference",'data-id="' + safe(id) + '" data-handle="' + safe(handle) + '"')) +
        '</div></div>').join("") + '<div class="row">' +
      button(t("Refresh status","Actualizar estado"),"apply") + button(word("appointments"),"account") + '</div>');
    return;
  }
  const handle = (name, number) => '<label>' + t("WhatsApp username for reference ","Nombre de usuario de WhatsApp de la referencia ") +
    number + '<input name="' + name + '" required maxlength="31" placeholder="@username" autocomplete="off"></label>';
  show("apply",word("applyBuddy"),demoNote() + '<p class="muted">' +
    t("Ask two people who know you before sharing their WhatsApp usernames. You’ll send each person a unique confirmation link.",
      "Pide permiso a dos personas que te conozcan antes de compartir sus nombres de usuario. Enviarás a cada persona un enlace de confirmación único.") +
    '</p><form class="form-grid"><label>' + t("Public display name","Nombre público") + '<input name="name" maxlength="80" required></label>' +
    '<fieldset class="language-options"><legend>' + t("Languages you can help in","Idiomas en los que puedes ayudar") + '</legend>' +
    Object.entries(languages).map(([key,label]) => '<label class="check-line"><input type="checkbox" name="languages" value="' + key + '">' + safe(label) + '</label>').join("") +
    '</fieldset>' + handle("first",1) + handle("second",2) +
    '<label class="check-line"><input type="checkbox" required>' +
    t("Both people agreed that UrBuddy may contact them for a reference.","Ambas personas aceptan que UrBuddy se ponga en contacto con ellas para pedir una referencia.") +
    '</label><div class="row">' + submit(t("Submit application","Enviar solicitud")) + '</div></form>');
}
async function referenceForm() {
  const name = await api.referenceSubject(referralCode);
  if (!name) {
    show("referenceResult",t("Reference link unavailable","Enlace de referencia no disponible"),'<p>' +
      t("This link may have expired or already been used. Use your own email account and ask the applicant for a new link if needed.",
        "El enlace puede haber caducado o ya haberse usado. Usa tu propio correo y pide otro enlace a la persona solicitante si lo necesitas.") +
      '</p>' + (user ? button(t("Sign out","Cerrar sesión"),"referenceSignout") : button(word("close"),"close")));
    return;
  }
  show("reference",t("Confirm a buddy reference","Confirma una referencia"),'<p>' +
    t("You’re providing a reference for ","Vas a dar una referencia para ") + '<strong>' + safe(name) + '</strong>.</p>' +
    '<form class="form-grid"><label class="check-line"><input type="checkbox" name="attest" required>' +
    t("I know this person. To the best of my knowledge, they are not using UrBuddy to harm anyone.",
      "Conozco a esta persona. Según mi leal saber y entender, no está utilizando UrBuddy para hacer daño a nadie.") + '</label>' +
    '<label class="check-line"><input type="checkbox" name="share" required>' +
    t("I consent to show my WhatsApp username beside this buddy’s name to people who have verified their email.",
      "Acepto que las personas con correo verificado vean mi usuario de WhatsApp junto al nombre de este buddy.") +
    '</label><div class="row">' + submit(t("Confirm reference","Confirmar referencia")) +
    button(t("Use another email","Usar otro correo"),"referenceSignout") + '</div></form>');
}
function confirmChange() {
  const labels = {
    confirm:[t("Confirm appointment","Confirmar cita"),t("Tell the requester where to meet or how to connect.","Indica dónde os reuniréis o cómo os conectaréis.")],
    decline:[t("Decline appointment","Rechazar cita"),t("This time will be available for another request.","Esta hora volverá a estar disponible.")],
    cancel:[t("Cancel appointment","Cancelar cita"),t("This time will be available for another request.","Esta hora volverá a estar disponible.")],
  };
  const [title, description] = labels[prompt.change];
  show("confirmChange", title, '<p>' + safe(description) + '</p><form class="form-grid">' +
    (prompt.change === "confirm" ? '<label>' + t("Meeting plan","Punto de encuentro") + '<textarea name="meeting" required maxlength="500"></textarea><small>' +
      t("Use this note to answer fee questions and explain any expenses so the requester can agree before the visit.","Responde aquí a las preguntas sobre el precio y explica cualquier gasto para que la otra persona pueda dar su conformidad antes de la visita.") +
      '</small></label>' : "") +
    '<div class="row">' + back("account") + submit(title) + '</div></form>');
}
function calendar(id) {
  const item = [...dashboard.requested,...dashboard.incoming].find(record => record.id === id);
  const stamp = date => new Date(date).toISOString().replace(/[-:]|\.\d{3}/g,"");
  const file = new Blob([["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//UrBuddy//Appointments//EN","BEGIN:VEVENT",
    "UID:" + item.id + "@urbuddy","DTSTAMP:" + stamp(Date.now()),"DTSTART:" + stamp(item.starts_at),
    "DTEND:" + stamp(item.ends_at),"SUMMARY:UrBuddy appointment","STATUS:CONFIRMED","TRANSP:OPAQUE","END:VEVENT","END:VCALENDAR",""].join("\r\n")],
  {type:"text/calendar;charset=utf-8"});
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement("a"), { href:url, download:"urbuddy-appointment.ics" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function flash(message) {
  toast.textContent = message;
  toast.hidden = false;
  setTimeout(() => { if (toast.textContent === message) toast.hidden = true; }, 4000);
}
function report(error) {
  const messages = {
    slot_unavailable:t("That time is unavailable or overlaps another booking. Choose a different time.","Esa hora no está disponible o se solapa con otra cita. Elige otra."),
    price_changed:t("The price for this time changed. Go back to review the latest price.","El precio de esta hora ha cambiado. Vuelve atrás para consultar el precio actualizado."),
    invalid_transition:t("This appointment has changed. Open My appointments for the latest status.","La cita ha cambiado. Consulta Mis citas para ver su estado."),
    invalid_date:t("Choose a future date and time within the next 60 days.","Elige una hora futura dentro de los próximos 60 días."),
    invalid_code:t("That code didn’t work. Check it or request another.","Ese código no funciona. Revísalo o pide otro."),
    otp_expired:t("That code has expired or is incorrect. Request another if needed.","El código ha caducado o es incorrecto. Solicita otro si lo necesitas."),
    over_email_send_rate_limit:t("Wait a moment before requesting a new code.","Espera un momento antes de pedir otro código."),
    invalid_details:t("Please enter a few more details.","Añade algunos detalles más."),
    invalid_application:t("Choose at least one language and enter two different WhatsApp usernames.","Elige al menos un idioma e introduce dos nombres de usuario de WhatsApp distintos."),
    already_applied:t("You already have a buddy application.","Ya tienes una solicitud para ser buddy."),
  };
  const message = messages[error.code] || messages[error.message] || t("Something went wrong. Please try again.","Ha ocurrido un error. Inténtalo de nuevo.");
  const region = dialog.open && content.querySelector(".form-error");
  if (region) { region.hidden = false; region.textContent = message; }
  else flash(message);
}
async function run(control, operation) {
  if (busy) return;
  busy = true;
  if (control) control.disabled = true;
  const alert = content.querySelector(".form-error");
  if (alert) alert.hidden = true;
  try { await operation(); } catch (error) { report(error); }
  finally { if (control) control.disabled = false; busy = false; }
}
const signedInViews = {
  apply: application,
  dashboard: appointments,
  directory: showDirectory,
  reference: referenceForm,
  summary,
};
function signInFor(destination) {
  returnTo = destination;
  auth();
}
async function openSignedInView(destination) {
  user = await api.user();
  localize();
  if (user || (demo && destination === "reference")) return signedInViews[destination]();
  signInFor(destination);
}
async function signOut() {
  await api.signOut();
  user = email = undefined;
  localize();
}

const actions = {
  language() {
    locale = locale === "en" ? "es" : "en";
    localStorage.setItem("urbuddy-language",locale);
    localize();
  },
  book({category}) {
    draft = { id: crypto.randomUUID(), category, language:locale, details:"" };
    details();
  },
  directory:showDirectory,
  directoryAuth() { signInFor("directory"); },
  async shareReference({id,handle}) {
    const code = await api.shareReference(id);
    if (!code) {
      flash(t("WhatsApp links are available on the live site.","Los enlaces de WhatsApp están disponibles en el sitio publicado."));
      return;
    }
    const url = new URL(location.pathname, location.origin);
    url.hash = "reference=" + code;
    const message = t("Hi! I’m applying to become an UrBuddy volunteer in Málaga. Would you confirm that you know me?",
      "¡Hola! Quiero colaborar como buddy en Málaga. ¿Puedes confirmar que me conoces?") + "\n\n" + url.href;
    const whatsapp = "https://wa.me/?text=" + encodeURIComponent(message);
    show("shareReference",t("Send to","Enviar a") + " @" + handle, '<p>' +
      t("Search WhatsApp for @","Busca en WhatsApp a @") + safe(handle) + t(" and send this message only to that person."," y envía este mensaje solo a esa persona.") +
      '</p><div class="form-grid"><label>' + t("Verification message","Mensaje de verificación") + '<textarea readonly>' + safe(message) +
      '</textarea></label><div class="row"><a class="button button-primary" target="_blank" rel="noopener noreferrer" href="' +
      safe(whatsapp) + '">' + t("Open WhatsApp","Abrir WhatsApp") + '</a>' + button(t("Back to verification","Volver a la verificación"),"apply") + '</div></div>');
  },
  async referenceSignout() {
    await signOut();
    signInFor("reference");
  },
  chooseBuddy({index}) {
    const buddy = directory[Number(index)];
    draft = { id: crypto.randomUUID(), buddy, language:buddy.languages.includes(locale) ? locale : buddy.languages[0], details:"" };
    details();
  },
  async copyHandle({handle}) {
    await navigator.clipboard.writeText(handle);
    flash(t("Username copied.","Nombre de usuario copiado."));
  },
  apply: () => openSignedInView("apply"),
  details, slots:pickTime, summary,
  close() { dialog.close(); },
  account: () => openSignedInView("dashboard"),
  async manageAvailability() {
    await openSignedInView("dashboard");
    content.querySelector("#your-availability")?.focus();
  },
  async send() {
    if (!user) return signInFor("summary");
    await api.book({...draft, locale});
    show("success",t("Request sent","Solicitud enviada"), '<p>' + (demo ?
      t("Open My appointments to practice confirming the visit in the buddy view.","Abre Mis citas para practicar la confirmación como buddy.") :
      t("Your buddy will receive the request. We’ll email you when they confirm.","Tu buddy recibirá la solicitud. Te avisaremos por correo cuando confirme.")) +
      '</p>' + button(word("appointments"),"account","","primary"));
  },
  email() { auth(); },
  async resend() { await api.sendCode(email); flash(t("Code requested.","Código solicitado.")); },
  async signout() {
    await signOut();
    draft = dashboard = slots = undefined;
    dialog.close();
  },
  async change(data) {
    if (data.change === "complete") { await api.change(data.id,data.change); return appointments(); }
    prompt = data;
    confirmChange();
  },
  calendar({id}) { calendar(id); },
  review({id}) { reviewId = id; review(); },
  async remove({id}) { await api.removeSlot(id); return appointments(); },
};
document.addEventListener("click", event => {
  const control = event.target.closest("[data-action]");
  if (control) run(control, () => actions[control.dataset.action](control.dataset));
});
dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
dialog.addEventListener("close", () => { view = undefined; opener?.focus(); });
const forms = {
  async details(data) {
    Object.assign(draft,{category:data.category, language:data.language, details:data.details.trim()});
    if (draft.details.length < 12) throw Error("invalid_details");
    await pickTime();
  },
  slots(data) {
    draft.slot = slots.find(slot => slot.id === data.slot);
    summary();
  },
  async email(data) { email = data.email.trim().toLowerCase(); await api.sendCode(email); auth("code"); },
  async code(data) {
    user = await api.verify(email,data.code);
    localize();
    await signedInViews[returnTo]();
  },
  async apply(data) {
    const normalized = value => value.trim().replace(/^@/,"").toLowerCase();
    const first = normalized(data.first);
    const second = normalized(data.second);
    const valid = value => /^[a-z0-9._]{3,30}$/.test(value) && /[a-z]/.test(value);
    if (!data.name.trim() || !data.languages.length || first === second || !valid(first) || !valid(second)) {
      throw Error("invalid_application");
    }
    await api.apply({...data, first, second, locale});
    await application();
  },
  async reference(data) {
    const verified = await api.validateReference(referralCode, data.attest === "on", data.share === "on");
    show("referenceResult",verified ? t("Reference confirmed","Referencia confirmada") :
      t("Reference link unavailable","Enlace de referencia no disponible"),'<p>' + (verified ?
        t("Your confirmation has been recorded.","Hemos registrado tu confirmación.") :
        t("Ask UrBuddy for a new link if you still need to confirm.","Pide a UrBuddy otro enlace si aún necesitas confirmar.")) + '</p>' + button(word("close"),"close"));
  },
  async dashboard(data) {
    const price = data.pricing === "fixed" ? Math.round(Number(data.price) * 100) : data.pricing === "free" ? 0 : null;
    await api.addSlot(data.date,data.time,price);
    await appointments();
  },
  async review(data) { await api.review(reviewId,Number(data.rating),data.comment.trim()); await appointments(); },
  async confirmChange(data) { await api.change(prompt.id,prompt.change,data.meeting?.trim()); await appointments(); },
};
dialog.addEventListener("change", ({ target }) => {
  if (target.name !== "pricing") return;
  const fixed = target.value === "fixed";
  const amount = target.form.elements.price;
  amount.closest("[data-fixed-price]").hidden = !fixed;
  amount.disabled = !fixed;
});
dialog.addEventListener("submit", event => {
  event.preventDefault();
  const fields = new FormData(event.target);
  const data = Object.fromEntries(fields);
  if (view === "apply") data.languages = fields.getAll("languages");
  run(event.submitter, () => forms[view](data));
});
for (const node of document.querySelectorAll("[data-icon]")) node.innerHTML = icon(node.dataset.icon);
localize();
if (referralCode) openSignedInView("reference").catch(report);
else if (location.hash === "#appointments") actions.account().catch(report);
else api.user().then(current => {
  user = current;
  localize();
}).catch(report);
