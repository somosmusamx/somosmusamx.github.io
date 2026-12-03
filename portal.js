import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, arrayUnion,
  arrayRemove, collection, getDocs, addDoc, deleteDoc, query, orderBy, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ORG_CONFIG } from "./config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const secondaryApp = initializeApp(firebaseConfig, "PortalSecondaryAuth");
const secondaryAuth = getAuth(secondaryApp);

const MASTER_EMAILS = [
  "direccion@somosmusa.com.mx",
  "enfermeria@somosmusa.com.mx",
  "alexctexeira@somosmusa.com.mx",
  "ctejeda@somosmusa.com.mx"
];

const SEDE_MASTER_EMAILS = [
  "lasallebjx@somosmusa.com.mx"
];

const CREDENTIALS_API_URL = ORG_CONFIG?.credentialsApiUrl || "https://api.somosmusa.com.mx/enviar_credenciales.php";
const MAIL_API_URL = ORG_CONFIG?.mailApiUrl || "https://api.somosmusa.com.mx/enviar_confirmacion.php";

let currentUserData = null;
let cachedBlogPosts = [];
let allNetworkUsers = [];
let allNetworkActivities = [];
let allNationalSessions = [];
let currentCertAttendees = [];
let fotoPerfilBase64 = "";
let blogNacImgBase64 = "";

let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let selectedCalEvent = null;

let certBgBase64 = "";
let firma1ImgBase64 = "";
let firma2ImgBase64 = "";

let sedesCredencialesConfig = {
  "MUSA La Salle Bajío": {
    etiqueta: "Grupo Estudiantil",
    tema: "lila",
    lema: "Fraternidad a través del arte"
  }
};

let activeChatRoomId = null;
let unsubscribeChat = null;

let activeLiveSessionId = null;
let activeLiveSessionTitle = "";
let unsubLiveSession = null;
let unsubLiveChat = null;
let attTimerInterval = null;
let currentAttendancePhase = null;

let qrScannerInstance = null;
let qrPresencialScanner = null;
let activePresencialEventId = null;

const replyState = {};

const abrirModal = (id) => document.getElementById(id)?.classList.add("open");
const cerrarModal = (id) => document.getElementById(id)?.classList.remove("open");

const MODERABLE_COLLECTIONS = new Set([
  "eventos",
  "nacional_avisos",
  "nacional_blog",
  "nacional_capacitaciones",
  "nacional_comunidad",
  "sitio"
]);

function escHtml(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatearHoraFecha(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const hora = d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
  const fecha = d.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
  return `${hora} · ${fecha}`;
}

function claseCategoriaComunidad(cat) {
  const c = (cat || "").toLowerCase();
  if (c.includes("invitación") || c.includes("invitacion") || c.includes("programa")) return "cat-invitacion";
  if (c.includes("idea") || c.includes("propuesta")) return "cat-idea";
  if (c.includes("apoyo")) return "cat-apoyo";
  if (c.includes("experiencia") || c.includes("brigada")) return "cat-experiencia";
  return "cat-sede";
}

function botonEliminarPublicacion(collectionName, id) {
  if (currentUserData?.rol !== "master" || !collectionName || id == null) return "";
  return `<button type="button" class="btn danger small" data-delete-collection="${escHtml(collectionName)}" data-delete-id="${escHtml(id)}">Eliminar</button>`;
}

function esColeccionModerable(collectionName) {
  return MODERABLE_COLLECTIONS.has(collectionName) || /^sede_[a-z0-9_-]+_eventos$/.test(collectionName);
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-collection]");
  if (!button) return;
  event.stopPropagation();

  if (currentUserData?.rol !== "master") return;
  const collectionName = button.dataset.deleteCollection;
  const documentId = button.dataset.deleteId;
  if (!esColeccionModerable(collectionName) || !documentId) {
    alert("No se pudo identificar el contenido que quieres eliminar.");
    return;
  }
  if (!window.confirm("¿Eliminar este contenido publicado? Esta acción no se puede deshacer.")) return;

  button.disabled = true;
  try {
    await deleteDoc(doc(db, collectionName, documentId));
  } catch (error) {
    button.disabled = false;
    alert(`No se pudo eliminar el contenido: ${error.message}`);
    return;
  }

  try {
    if (collectionName === "nacional_comunidad") {
      await cargarComunidad();
    } else if (collectionName === "nacional_avisos" || collectionName === "nacional_blog" || collectionName === "sitio") {
      await cargarMuro();
    } else if (collectionName === "nacional_capacitaciones") {
      if (activeLiveSessionId === documentId) window.cerrarSalaVideo();
      await Promise.all([cargarCapacitaciones(), cargarActividadesRed()]);
      poblarSelectorEventosConstancias();
    } else if (collectionName === "eventos" || /^sede_[a-z0-9_-]+_eventos$/.test(collectionName)) {
      await cargarActividadesRed();
    }
  } catch (error) {
    alert(`El contenido se eliminó, pero no se pudo actualizar la vista: ${error.message}`);
  }
});

function generarPasswordTemporal(len = 10) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$";
  let pass = "";
  for (let i = 0; i < len; i++) pass += chars.charAt(Math.floor(Math.random() * chars.length));
  return pass;
}

function leerImagenComprimida(file, maxDim = 900, quality = 0.8, callback) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const scale = Math.min(maxDim / img.width, maxDim / img.height, 1);
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
      callback(canvas.toDataURL(mime, quality));
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

// ================= POP-UPS DE CREACIÓN =================
const POPUP_MAP = [
  { btn: "open-comunidad-modal-btn", modal: "comunidad-modal", close: "close-comunidad-modal" },
  { btn: "crear-cap-box", modal: "cap-sesion-modal", close: "close-cap-sesion-modal" },
  { btn: "open-temp-modal-btn", modal: "temp-user-modal", close: "close-temp-user-modal" },
  { btn: "open-sede-modal-btn", modal: "alta-sede-modal", close: "close-alta-sede-modal" },
  { btn: "open-aviso-nac-modal-btn", modal: "aviso-nac-modal", close: "close-aviso-nac-modal" },
  { btn: "open-cms-modal-btn", modal: "cms-modal", close: "close-cms-modal" },
  { btn: "open-blog-nac-modal-btn", modal: "blog-nac-modal", close: "close-blog-nac-modal" }
];

POPUP_MAP.forEach(({ btn, modal, close }) => {
  document.getElementById(btn)?.addEventListener("click", () => abrirModal(modal));
  document.getElementById(close)?.addEventListener("click", () => cerrarModal(modal));
  document.getElementById(modal)?.addEventListener("click", (e) => {
    if (e.target.id === modal) cerrarModal(modal);
  });
});

document.getElementById("close-cal-event-modal")?.addEventListener("click", () => cerrarModal("cal-event-modal"));
document.getElementById("cal-event-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "cal-event-modal") cerrarModal("cal-event-modal");
});

// Menú desplegable y botón Chat externo
const menuDrop = document.getElementById("admin-menu-dropdown");
document.getElementById("admin-menu-trigger").addEventListener("click", (e) => {
  e.stopPropagation();
  const isOpen = menuDrop.classList.toggle("open");
  e.currentTarget.setAttribute("aria-expanded", String(isOpen));
});
document.addEventListener("click", (e) => {
  if (!menuDrop.contains(e.target)) {
    menuDrop.classList.remove("open");
    document.getElementById("admin-menu-trigger").setAttribute("aria-expanded", "false");
  }
});

function activarPestanaPortal(tab) {
  document.querySelectorAll(".panel-section").forEach(s => s.classList.remove("is-active"));
  const targetSec = document.getElementById(`tab-${tab}`);
  if (targetSec) targetSec.classList.add("is-active");
  document.querySelectorAll(".menu-nav-btn[data-tab]").forEach(b => {
    b.classList.toggle("is-active", b.getAttribute("data-tab") === tab);
  });
  document.getElementById("topbar-chat-btn")?.classList.toggle("is-active", tab === "chat");
  menuDrop.classList.remove("open");
  document.getElementById("admin-menu-trigger").setAttribute("aria-expanded", "false");
  if (tab === "actividades-red") renderCalendarioInterno();
}

document.querySelectorAll(".menu-nav-btn[data-tab]").forEach(btn => {
  btn.addEventListener("click", () => activarPestanaPortal(btn.getAttribute("data-tab")));
});
document.getElementById("topbar-chat-btn")?.addEventListener("click", () => activarPestanaPortal("chat"));

// Login / Logout
document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("login-status");
  const btn = document.getElementById("login-btn");
  btn.disabled = true;
  st.textContent = "Verificando acceso...";
  st.className = "status-msg";
  try {
    await signInWithEmailAndPassword(auth, document.getElementById("login-email").value.trim().toLowerCase(), document.getElementById("login-password").value);
  } catch (err) {
    st.textContent = "Correo o contraseña incorrectos.";
    st.className = "status-msg err";
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("logout-btn").addEventListener("click", () => {
  if (unsubscribeChat) unsubscribeChat();
  window.cerrarSalaVideo();
  window.cerrarVerificadorQR();
  window.cerrarPasePresencialQR();
  signOut(auth);
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    document.getElementById("login-view").style.display = "flex";
    document.getElementById("portal-view").style.display = "none";
    return;
  }

  const email = (user.email || "").toLowerCase();
  let rol = MASTER_EMAILS.includes(email)
    ? "master"
    : (SEDE_MASTER_EMAILS.includes(email) ? "lider" : "miembro");
  let nombre = email.split("@")[0];
  let sede = SEDE_MASTER_EMAILS.includes(email) ? "MUSA La Salle Bajío" : "Red Nacional MUSA";

  allNetworkUsers = [];
  try {
    const uSnap = await getDocs(collection(db, "usuarios"));
    uSnap.forEach(d => {
      const u = d.data();
      const uMail = (u.correo || "").toLowerCase();
      if (uMail) {
        allNetworkUsers.push({
          correo: uMail,
          nombre: u.apodo || u.nombre || uMail.split("@")[0],
          rol: (u.rol || "miembro").toLowerCase(),
          sede: u.sede || u.capitulo || "MUSA La Salle Bajío"
        });
      }
      if (uMail === email) {
        nombre = u.apodo || u.nombre || nombre;
        if (!MASTER_EMAILS.includes(email) && !SEDE_MASTER_EMAILS.includes(email) && u.rol) {
          rol = u.rol.toLowerCase();
        }
        if (u.sede || u.capitulo) sede = u.sede || u.capitulo;
      }
    });
  } catch (e) {}

  let perfilDoc = null;
  try {
    const pSnap = await getDoc(doc(db, "nacional_perfiles", email));
    if (pSnap.exists()) perfilDoc = pSnap.data();
  } catch (e) {}

  if (perfilDoc && perfilDoc.rol === "externo" && perfilDoc.expiraEn) {
    const expMs = typeof perfilDoc.expiraEn === "number"
      ? perfilDoc.expiraEn
      : new Date(`${perfilDoc.expiraEn}T23:59:59`).getTime();
    if (!isNaN(expMs) && Date.now() > expMs) {
      await signOut(auth);
      const st = document.getElementById("login-status");
      if (st) { st.textContent = "Tu acceso temporal ha vencido."; st.className = "status-msg err"; }
      return;
    }
    rol = "externo";
    if (perfilDoc.nombre) nombre = perfilDoc.nombre;
    if (perfilDoc.sede) sede = perfilDoc.sede;
  }

  currentUserData = { email, nombre, rol, sede, matricula: "SIN MATRÍCULA", fechaNacimiento: "" };

  document.getElementById("login-view").style.display = "none";
  document.getElementById("portal-view").style.display = "block";
  document.getElementById("topbar-user-name").textContent = nombre;
  document.getElementById("topbar-role-badge").textContent = rol.toUpperCase();

  const esMaster = rol === "master";
  const esLiderOMaster = esMaster || rol === "lider" || rol === "sublider";

  document.getElementById("menu-grp-admin").style.display = esLiderOMaster ? "block" : "none";
  document.getElementById("nav-btn-solicitudes").style.display = esLiderOMaster ? "flex" : "none";
  document.getElementById("nav-btn-constancias").style.display = esMaster ? "flex" : "none";
  document.getElementById("nav-btn-nueva-sede").style.display = esMaster ? "flex" : "none";
  document.getElementById("nav-btn-blog-nac").style.display = esMaster ? "flex" : "none";
  document.getElementById("nav-btn-master").style.display = esMaster ? "flex" : "none";
  document.getElementById("open-aviso-nac-modal-btn").style.display = esMaster ? "inline-flex" : "none";
  document.getElementById("crear-cap-box").style.display = esMaster ? "inline-flex" : "none";
  document.getElementById("open-qr-verifier-btn").style.display = esLiderOMaster ? "inline-flex" : "none";
  document.getElementById("config-cred-sede-card").style.display = esLiderOMaster ? "block" : "none";

  await cargarConfigCredencialesSedes();
  await cargarPerfilNacional(perfilDoc);
  cargarMuro();
  cargarComunidad();
  cargarActividadesRed();
  renderChatSidebar("");
  await cargarCapacitaciones();
  if (esLiderOMaster) cargarSolicitudesColab();
  if (esMaster) {
    cargarDatosMaster();
    poblarSelectorEventosConstancias();
    actualizarVistaPreviaConstancia();
  }
});

// ================= CALENDARIO INTERNO Y ACTIVIDADES DE LA RED =================
function normalizarFechaISO(rawFecha, creadoEn) {
  if (rawFecha && /^\d{4}-\d{2}-\d{2}/.test(rawFecha.trim())) return rawFecha.trim().slice(0, 10);
  if (creadoEn) return new Date(creadoEn).toISOString().slice(0, 10);
  return "";
}

function renderCalendarioInterno() {
  const grid = document.getElementById("gcal-grid");
  const titleEl = document.getElementById("gcal-month-title");
  if (!grid || !titleEl) return;

  const primerDiaMes = new Date(calYear, calMonth, 1);
  titleEl.textContent = primerDiaMes.toLocaleDateString("es-MX", { month: "long", year: "numeric" });

  const diasSemana = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  let html = diasSemana.map(d => `<div class="gcal-dow">${d}</div>`).join("");

  const startOffset = (primerDiaMes.getDay() + 6) % 7;
  const fechaInicioGrid = new Date(calYear, calMonth, 1 - startOffset);

  const hoy = new Date();
  const hoyISO = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}-${String(hoy.getDate()).padStart(2, "0")}`;

  const porFecha = new Map();
  allNetworkActivities.forEach(ev => {
    const iso = normalizarFechaISO(ev.fechaOrden, ev.creadoEn);
    if (!iso) return;
    if (!porFecha.has(iso)) porFecha.set(iso, []);
    porFecha.get(iso).push(ev);
  });

  for (let i = 0; i < 42; i++) {
    const d = new Date(fechaInicioGrid.getFullYear(), fechaInicioGrid.getMonth(), fechaInicioGrid.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const esOtroMes = d.getMonth() !== calMonth;
    const esHoy = iso === hoyISO;
    const eventosDia = porFecha.get(iso) || [];

    const chipsHtml = eventosDia.map(ev => {
      const esNacional = (ev.sede || "").toLowerCase().includes("nacional") || Boolean(ev.sesionId);
      const chipClass = esNacional ? "gcal-chip-navy" : "gcal-chip-purple";
      const label = d.getDate() === 1 ? `${d.getDate()} · ${ev.titulo}` : ev.titulo;
      return `<button type="button" class="gcal-event-chip ${chipClass}" onclick="abrirModalEventoCalendario('${ev.id}')">${escHtml(label)}</button>`;
    }).join("");

    const dayLabel = d.getDate() === 1 ? d.toLocaleDateString("es-MX", { day: "numeric", month: "short" }) : String(d.getDate());
    html += `<div class="gcal-cell ${esOtroMes ? "is-other-month" : ""} ${esHoy ? "is-today" : ""}"><span class="gcal-day-num">${dayLabel}</span>${chipsHtml}</div>`;
  }
  grid.innerHTML = html;
}

document.getElementById("gcal-prev-btn")?.addEventListener("click", () => { calMonth -= 1; if (calMonth < 0) { calMonth = 11; calYear -= 1; } renderCalendarioInterno(); });
document.getElementById("gcal-next-btn")?.addEventListener("click", () => { calMonth += 1; if (calMonth > 11) { calMonth = 0; calYear += 1; } renderCalendarioInterno(); });
document.getElementById("gcal-today-btn")?.addEventListener("click", () => { const a = new Date(); calYear = a.getFullYear(); calMonth = a.getMonth(); renderCalendarioInterno(); });

window.abrirModalEventoCalendario = (evId) => {
  const ev = allNetworkActivities.find(x => x.id === evId);
  if (!ev) return;
  selectedCalEvent = ev;
  document.getElementById("cal-ev-title").textContent = ev.titulo || "Actividad MUSA";
  document.getElementById("cal-ev-badges").innerHTML = `<span class="pill-tag">${escHtml(ev.tipoEtiqueta || "Actividad")}</span><span class="pill-tag chapter">${escHtml(ev.sede || "Red MUSA")}</span>${ev.ciudad ? `<span class="pill-tag ok">${escHtml(ev.ciudad)}</span>` : ""}`;
  document.getElementById("cal-ev-meta").textContent = `${ev.fechaVisible || ev.fechaOrden || ""}${ev.lugar ? ` · ${ev.lugar}` : ""}`;
  document.getElementById("cal-ev-desc").textContent = ev.descripcion || "Sin descripción adicional.";
  document.getElementById("cal-ev-reg-status").textContent = "";
  document.getElementById("cal-ev-custom-form").style.display = "none";
  abrirModal("cal-event-modal");
};

document.getElementById("cal-ev-autoreg-btn")?.addEventListener("click", async () => {
  if (!selectedCalEvent || !currentUserData) return;
  const st = document.getElementById("cal-ev-reg-status");
  document.getElementById("cal-reg-nombre").value = currentUserData.nombre || "";
  document.getElementById("cal-reg-correo").value = currentUserData.email || "";
  document.getElementById("cal-ev-custom-form").style.display = "block";
  if (selectedCalEvent.sesionId) {
    st.textContent = "Registrando con tus datos..."; st.className = "status-msg";
    await window.registrarEnSesion(selectedCalEvent.sesionId);
    st.textContent = "✓ Registro confirmado con tus datos."; st.className = "status-msg ok";
  } else {
    st.textContent = "Datos autollenados. Confirma tu inscripción abajo."; st.className = "status-msg ok";
  }
});

document.getElementById("cal-ev-custom-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!selectedCalEvent) return;
  const st = document.getElementById("cal-ev-reg-status");
  const nombre = document.getElementById("cal-reg-nombre").value.trim();
  const correo = document.getElementById("cal-reg-correo").value.trim().toLowerCase();
  try {
    await addDoc(collection(db, "nacional_registro_actividades"), {
      actividadId: selectedCalEvent.id, actividadTitulo: selectedCalEvent.titulo || "", sede: selectedCalEvent.sede || "",
      nombre, correo, registradoPor: currentUserData?.email || correo, registradoEn: Date.now()
    });
    st.textContent = "✓ Inscripción guardada correctamente."; st.className = "status-msg ok";
    e.target.style.display = "none";
  } catch (err) { st.textContent = "No se pudo guardar el registro."; st.className = "status-msg err"; }
});

async function cargarActividadesRed() {
  const listEl = document.getElementById("agenda-red-list");
  const sedeSel = document.getElementById("filtro-actividad-sede");
  const ciudadSel = document.getElementById("filtro-actividad-ciudad");
  const txtInp = document.getElementById("filtro-actividad-texto");

  allNetworkActivities = [];
  const sedesMeta = new Map();
  sedesMeta.set("MUSA La Salle Bajío", { nombre: "MUSA La Salle Bajío", ciudad: "León, Guanajuato" });
  sedesMeta.set("Red Nacional MUSA", { nombre: "Red Nacional MUSA", ciudad: "Nacional (En línea)" });

  try {
    const capSnap = await getDocs(collection(db, "capitulos"));
    capSnap.forEach(d => {
      const c = d.data();
      sedesMeta.set(c.nombre || d.id, { nombre: c.nombre || d.id, ciudad: c.ubicacion || c.ciudad || "", sedeId: c.sedeId || "" });
    });
  } catch (e) {}

  try {
    const capSesSnap = await getDocs(collection(db, "nacional_capacitaciones"));
    capSesSnap.forEach(d => {
      const x = d.data();
      allNetworkActivities.push({
        id: d.id, sesionId: d.id, titulo: x.titulo || "Sesión Nacional", fechaVisible: x.fecha || "",
        fechaOrden: normalizarFechaISO(x.fechaOrden, x.creadoEn), creadoEn: x.creadoEn || 0,
        lugar: x.lugar || (x.modalidad === "presencial" ? "Presencial" : "En línea (Portal MUSA)"),
        descripcion: x.descripcion || "", sede: "Red Nacional MUSA", ciudad: x.ciudad || "Nacional / Varias sedes",
        tipoEtiqueta: x.modalidad === "presencial" ? "Evento Presencial Nacional" : "Sesión Nacional", coleccion: "nacional_capacitaciones"
      });
    });
  } catch (e) {}

  try {
    const evLsbSnap = await getDocs(collection(db, "eventos"));
    evLsbSnap.forEach(d => {
      const x = d.data();
      allNetworkActivities.push({
        id: d.id, titulo: x.titulo || "Actividad", fechaVisible: x.fecha || "",
        fechaOrden: normalizarFechaISO(x.fechaOrden, x.creadoEn), creadoEn: x.creadoEn || 0,
        lugar: x.lugar || "", descripcion: x.descripcionRapida || "", sede: "MUSA La Salle Bajío",
        ciudad: "León, Guanajuato", tipoEtiqueta: "Capítulo / Grupo", coleccion: "eventos"
      });
    });
  } catch (e) {}

  for (const [, meta] of sedesMeta.entries()) {
    if (!meta.sedeId) continue;
    try {
      const sEvSnap = await getDocs(collection(db, `${meta.sedeId}_eventos`));
      sEvSnap.forEach(d => {
        const x = d.data();
        allNetworkActivities.push({
          id: d.id, titulo: x.titulo || "Actividad", fechaVisible: x.fecha || "",
          fechaOrden: normalizarFechaISO(x.fechaOrden, x.creadoEn), creadoEn: x.creadoEn || 0,
          lugar: x.lugar || "", descripcion: x.descripcionRapida || "", sede: meta.nombre,
          ciudad: meta.ciudad || "Sin ciudad", tipoEtiqueta: "Sede", coleccion: `${meta.sedeId}_eventos`
        });
      });
    } catch (e) {}
  }

  allNetworkActivities.sort((a, b) => (a.fechaOrden || "9999-99-99").localeCompare(b.fechaOrden || "9999-99-99"));
  renderCalendarioInterno();

  const sedesUnicas = [...new Set(allNetworkActivities.map(a => a.sede).filter(Boolean))].sort();
  const ciudadesUnicas = [...new Set(allNetworkActivities.map(a => a.ciudad).filter(Boolean))].sort();
  sedeSel.innerHTML = `<option value="">Todas las sedes</option>` + sedesUnicas.map(s => `<option value="${escHtml(s)}">${escHtml(s)}</option>`).join("");
  ciudadSel.innerHTML = `<option value="">Todas las ciudades</option>` + ciudadesUnicas.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join("");

  function pintarActividadesFiltradas() {
    const fSede = sedeSel.value, fCiudad = ciudadSel.value, fTxt = (txtInp.value || "").trim().toLowerCase();
    const filtradas = allNetworkActivities.filter(a => {
      if (fSede && a.sede !== fSede) return false;
      if (fCiudad && a.ciudad !== fCiudad) return false;
      if (fTxt && !`${a.titulo} ${a.descripcion} ${a.lugar} ${a.sede} ${a.ciudad}`.toLowerCase().includes(fTxt)) return false;
      return true;
    });
    if (!filtradas.length) {
      listEl.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">No hay actividades que coincidan con el filtro seleccionado.</p>`;
      return;
    }
    listEl.innerHTML = filtradas.map(a => `
      <div class="feed-card clickable" onclick="abrirModalEventoCalendario('${a.id}')">
        <span class="pill-tag">${escHtml(a.tipoEtiqueta)}</span>
        <span class="pill-tag chapter">${escHtml(a.sede)}</span>
        ${a.ciudad ? `<span class="pill-tag ok">${escHtml(a.ciudad)}</span>` : ""}
        <div class="feed-meta">${escHtml(a.fechaVisible || a.fechaOrden)}${a.lugar ? ` · ${escHtml(a.lugar)}` : ""}</div>
        <h3>${escHtml(a.titulo)}</h3>
        <p style="font-size:0.88rem; color:var(--text-muted);">${escHtml(a.descripcion)}</p>
        ${botonEliminarPublicacion(a.coleccion, a.id)}
      </div>`).join("");
  }
  sedeSel.onchange = pintarActividadesFiltradas;
  ciudadSel.onchange = pintarActividadesFiltradas;
  txtInp.oninput = pintarActividadesFiltradas;
  pintarActividadesFiltradas();
}

// ================= HELPER COMENTARIOS Y RESPUESTAS (COMUNIDAD Y AVISOS OFICIALES) =================
function renderComentariosBloque(colName, docId, comentarios) {
  const key = `${colName}_${docId}`;
  return `
    <div class="aviso-comments">
      <div class="aviso-comments-title">Comentarios</div>
      ${comentarios.map((c, idx) => {
        const respuestas = Array.isArray(c.respuestas) ? c.respuestas : [];
        const cFecha = formatearHoraFecha(c.creadoEn);
        return `
          <div class="aviso-comment-item">
            <div class="aviso-comment-top">
              <div class="aviso-comment-head">
                <span class="musa-avatar sm">${escHtml((c.autor || "M").trim().charAt(0).toUpperCase())}</span>
                <span class="aviso-comment-meta">${escHtml(c.autor)}${c.sede ? ` (${escHtml(c.sede)})` : ""}${cFecha ? ` - ${escHtml(cFecha)}` : ""}</span>
              </div>
              <div class="aviso-comment-actions">
                <button type="button" class="comment-mini-btn" onclick="prepararRespuestaPortal('${colName}', '${docId}', ${idx}, '${escHtml(c.autor)}')">Responder</button>
              </div>
            </div>
            <div class="aviso-comment-text">${escHtml(c.texto)}</div>
            ${respuestas.length ? `
              <div class="aviso-replies-wrap">
                ${respuestas.map(r => `
                  <div class="aviso-reply-item">
                    <div class="aviso-comment-head">
                      <span class="musa-avatar sm">${escHtml((r.autor || "M").trim().charAt(0).toUpperCase())}</span>
                      <span class="aviso-comment-meta">${escHtml(r.autor)}${r.sede ? ` (${escHtml(r.sede)})` : ""}${r.creadoEn ? ` - ${escHtml(formatearHoraFecha(r.creadoEn))}` : ""}</span>
                    </div>
                    <div class="aviso-comment-text">${escHtml(r.texto)}</div>
                  </div>`).join("")}
              </div>` : ""}
          </div>`;
      }).join("")}
      <div class="replying-banner" id="reply-banner-${key}">
        <span id="reply-banner-text-${key}"></span>
        <button type="button" class="comment-mini-btn del" onclick="cancelarRespuestaPortal('${colName}', '${docId}')">Cancelar</button>
      </div>
      <form class="aviso-comment-form" onsubmit="enviarComentarioPortal(event, '${colName}', '${docId}')">
        <input type="text" id="comment-input-${key}" required placeholder="Responder o comentar..." />
        <button type="submit" class="btn small">Enviar</button>
      </form>
    </div>`;
}

window.prepararRespuestaPortal = (colName, docId, idx, autor) => {
  const key = `${colName}_${docId}`;
  replyState[key] = { idx, autor };
  const banner = document.getElementById(`reply-banner-${key}`);
  const txt = document.getElementById(`reply-banner-text-${key}`);
  const inp = document.getElementById(`comment-input-${key}`);
  if (banner && txt) { txt.textContent = `Respondiendo a ${autor}`; banner.classList.add("is-visible"); }
  if (inp) { inp.placeholder = `Escribe tu respuesta para ${autor}...`; inp.focus(); }
};

window.cancelarRespuestaPortal = (colName, docId) => {
  const key = `${colName}_${docId}`;
  delete replyState[key];
  const banner = document.getElementById(`reply-banner-${key}`);
  const inp = document.getElementById(`comment-input-${key}`);
  if (banner) banner.classList.remove("is-visible");
  if (inp) inp.placeholder = "Responder o comentar...";
};

window.enviarComentarioPortal = async (e, colName, docId) => {
  e.preventDefault();
  const key = `${colName}_${docId}`;
  const input = document.getElementById(`comment-input-${key}`);
  const texto = (input?.value || "").trim();
  if (!texto) return;

  try {
    const ref = doc(db, colName, docId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const comentarios = Array.isArray(snap.data().comentarios) ? [...snap.data().comentarios] : [];
    const target = replyState[key];

    if (target && comentarios[target.idx]) {
      const prev = Array.isArray(comentarios[target.idx].respuestas) ? [...comentarios[target.idx].respuestas] : [];
      prev.push({ autor: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede, texto, creadoEn: Date.now() });
      comentarios[target.idx] = { ...comentarios[target.idx], respuestas: prev };
      window.cancelarRespuestaPortal(colName, docId);
    } else {
      comentarios.push({ autor: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede, texto, respuestas: [], creadoEn: Date.now() });
    }

    await updateDoc(ref, { comentarios });
    input.value = "";
    if (colName === "nacional_comunidad") await cargarComunidad();
    else await cargarMuro();
  } catch (err) {
    alert("No se pudo enviar el comentario.");
  }
};

// ================= 1. MURO, AVISOS OFICIALES (NUEVO DISEÑO) Y BLOGS =================
async function cargarMuro() {
  const avList = document.getElementById("muro-avisos-list");
  try {
    const snap = await getDocs(collection(db, "nacional_avisos"));
    const items = [];
    snap.forEach(d => items.push({ id: d.id, ...d.data() }));
    items.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

    const visibles = items.filter(a => {
      const aud = a.audiencia || "ambos";
      if (aud === "ambos") return true;
      if (aud === "lideres") return currentUserData.rol === "master" || currentUserData.rol === "lider" || currentUserData.rol === "sublider";
      if (aud === "miembros") return currentUserData.rol === "miembro" || currentUserData.rol === "master";
      return true;
    });

    avList.innerHTML = visibles.length ? visibles.map(a => {
      const esImp = a.prioridad === "importante";
      const audLbl = a.audiencia === "lideres" ? "Solo líderes" : (a.audiencia === "miembros" ? "Solo miembros" : "Líderes y miembros");
      const enterados = Array.isArray(a.enterados) ? a.enterados : [];
      const yaEnterado = enterados.some(x => (x.correo || "").toLowerCase() === currentUserData.email);
      const comentarios = Array.isArray(a.comentarios) ? a.comentarios : [];
      const autor = a.autor || "Dirección Nacional MUSA";
      const fechaTxt = formatearHoraFecha(a.creadoEn);

      return `
        <div class="musa-post-shell ${esImp ? "is-importante" : ""}">
          <span class="musa-floating-badge ${esImp ? "aviso-importante" : "aviso-normal"}">${esImp ? "IMPORTANTE" : "AVISO"}</span>
          <div class="musa-post-head">
            <div>
              <h3 class="musa-post-title">${escHtml(a.titulo)}</h3>
              <span class="pill-tag chapter" style="margin-top:0.25rem;">${audLbl}</span>
            </div>
            ${botonEliminarPublicacion("nacional_avisos", a.id)}
          </div>
          <div class="musa-inner-box">
            <div class="musa-post-body">${escHtml(a.texto)}</div>
            <div class="musa-inner-footer">
              <div class="musa-author-row">
                <span class="musa-avatar">${escHtml(autor.charAt(0).toUpperCase())}</span>
                <div class="musa-author-meta">${escHtml(autor)}${fechaTxt ? ` - ${escHtml(fechaTxt)}` : ""}</div>
              </div>
              <button type="button" class="musa-action-pill ${yaEnterado ? "is-checked" : ""}" onclick="toggleEnteradoNacional('${a.id}', ${yaEnterado})">
                ${yaEnterado ? "✓ Enterado" : "Enterado"} (${enterados.length})
              </button>
            </div>
            <div class="musa-sub-bar">
              <span>${enterados.length ? "Enterados: " + enterados.map(x => escHtml(x.nombre)).join(", ") : "Nadie ha marcado enterado aún"}</span>
            </div>
          </div>
          ${renderComentariosBloque("nacional_avisos", a.id, comentarios)}
        </div>`;
    }).join("") : `<p style="color:var(--text-muted); font-size:0.9rem;">No hay avisos nacionales publicados aún.</p>`;
  } catch (e) { avList.innerHTML = "Error al cargar avisos."; }

  const blList = document.getElementById("muro-blog-list");
  const masterBlList = document.getElementById("master-blog-nac-list");
  cachedBlogPosts = [];
  const soloNacionales = [];
  try {
    const s1 = await getDocs(collection(db, "nacional_blog"));
    s1.forEach(d => {
      const row = { ...d.data(), id: d.id, coleccion: "nacional_blog", origen: "Red Nacional" };
      cachedBlogPosts.push(row);
      soloNacionales.push(row);
    });
  } catch (e) {}
  try {
    const s2 = await getDocs(collection(db, "sitio"));
    s2.forEach(d => {
      const x = d.data();
      if (d.id.startsWith("post_") || x.tipo === "post") cachedBlogPosts.push({ ...x, id: d.id, coleccion: "sitio", origen: "MUSA La Salle Bajío" });
    });
  } catch (e) {}
  cachedBlogPosts.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));
  soloNacionales.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

  const postsVisibles = currentUserData?.rol === "master" ? cachedBlogPosts : cachedBlogPosts.slice(0, 6);
  blList.innerHTML = postsVisibles.map((p, idx) => `
    <div class="feed-card clickable" onclick="abrirModalBlog(${idx})">
      <span class="pill-tag chapter">${escHtml(p.origen)}</span>
      <div class="feed-meta">${escHtml(p.fecha || "")}</div>
      <h3>${escHtml(p.titulo || "")}</h3>
      <p style="font-size:0.88rem; color:var(--text-muted); margin-bottom:0.5rem;">${escHtml(p.resumen || "")}</p>
      <span style="font-size:0.8rem; font-weight:800; color:var(--musa-blue);">Leer artículo completo →</span>
      ${botonEliminarPublicacion(p.coleccion, p.id)}
    </div>`).join("") || `<p style="color:var(--text-muted); font-size:0.9rem;">Sin publicaciones recientes.</p>`;

  if (masterBlList) {
    masterBlList.innerHTML = soloNacionales.length ? soloNacionales.map(p => `
      <div class="feed-card">
        <div class="feed-meta">${escHtml(p.fecha || "")}</div>
        <h3>${escHtml(p.titulo || "")}</h3>
        <p style="font-size:0.88rem; color:var(--text-muted); margin-bottom:0.6rem;">${escHtml(p.resumen || "")}</p>
        ${botonEliminarPublicacion("nacional_blog", p.id)}
      </div>`).join("") : `<p style="color:var(--text-muted); font-size:0.9rem;">Aún no hay entradas en el Blog Nacional.</p>`;
  }
}

window.toggleEnteradoNacional = async (id, ya) => {
  try {
    const ref = doc(db, "nacional_avisos", id);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    let arr = Array.isArray(snap.data().enterados) ? snap.data().enterados : [];
    arr = ya
      ? arr.filter(x => (x.correo || "").toLowerCase() !== currentUserData.email)
      : [...arr, { correo: currentUserData.email, nombre: currentUserData.nombre }];
    await updateDoc(ref, { enterados: arr });
    cargarMuro();
  } catch (e) {}
};

window.abrirModalBlog = (idx) => {
  const p = cachedBlogPosts[idx];
  if (!p) return;
  document.getElementById("bm-title").textContent = p.titulo || "Publicación";
  document.getElementById("bm-meta").textContent = `${p.origen || ""} · ${p.fecha || ""}`;
  const img = document.getElementById("bm-img");
  const src = (Array.isArray(p.imagenes) && p.imagenes[0]) || p.imagen || "";
  if (src) { img.src = src; img.style.display = "block"; } else { img.style.display = "none"; }
  document.getElementById("bm-body").innerHTML = marked.parse(p.contenido || p.resumen || "");
  document.getElementById("blog-modal").classList.add("open");
};
window.cerrarModalBlog = () => document.getElementById("blog-modal").classList.remove("open");

// ================= 2. COMUNIDAD (NUEVO DISEÑO CON COLORES POR CATEGORÍA) =================
async function cargarComunidad() {
  const box = document.getElementById("muro-comunidad-list");
  try {
    const snap = await getDocs(collection(db, "nacional_comunidad"));
    const posts = [];
    snap.forEach(d => posts.push({ id: d.id, ...d.data() }));
    posts.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

    if (!posts.length) {
      box.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">Sé la primera persona en compartir una invitación, idea o aviso con la Red.</p>`;
      return;
    }

    box.innerHTML = posts.map(p => {
      const likes = Array.isArray(p.likes) ? p.likes : [];
      const yaDioLike = likes.includes(currentUserData.email);
      const comentarios = Array.isArray(p.comentarios) ? p.comentarios : [];
      const catCls = claseCategoriaComunidad(p.categoria);
      const autor = p.autorNombre || "Integrante";
      const fechaTxt = formatearHoraFecha(p.creadoEn);

      return `
        <div class="musa-post-shell ${catCls}">
          <span class="musa-floating-badge ${catCls}">${escHtml(p.categoria || "Comunidad")}</span>
          <div class="musa-post-head">
            <div>
              <h3 class="musa-post-title">${escHtml(p.titulo || p.categoria || "Publicación")}</h3>
              <span class="pill-tag chapter" style="margin-top:0.25rem;">${escHtml(p.autorSede || "Red MUSA")}</span>
            </div>
            ${botonEliminarPublicacion("nacional_comunidad", p.id)}
          </div>
          <div class="musa-inner-box">
            <div class="musa-post-body">${escHtml(p.texto)}</div>
            <div class="musa-inner-footer">
              <div class="musa-author-row">
                <span class="musa-avatar">${escHtml(autor.charAt(0).toUpperCase())}</span>
                <div class="musa-author-meta">${escHtml(autor)}${fechaTxt ? ` - ${escHtml(fechaTxt)}` : ""}</div>
              </div>
              <button type="button" class="musa-action-pill ${yaDioLike ? "is-checked" : ""}" onclick="toggleLikeComunidad('${p.id}', ${yaDioLike})">
                ♥ Apoyar (${likes.length})
              </button>
            </div>
          </div>
          ${renderComentariosBloque("nacional_comunidad", p.id, comentarios)}
        </div>`;
    }).join("");
  } catch (e) { box.innerHTML = "Error al cargar el muro de comunidad."; }
}

document.getElementById("comunidad-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("com-status");
  st.textContent = "Publicando...";
  try {
    await addDoc(collection(db, "nacional_comunidad"), {
      categoria: document.getElementById("com-categoria").value,
      titulo: document.getElementById("com-titulo").value.trim(),
      texto: document.getElementById("com-texto").value.trim(),
      autorNombre: currentUserData.nombre,
      autorCorreo: currentUserData.email,
      autorSede: currentUserData.sede,
      likes: [],
      comentarios: [],
      creadoEn: Date.now()
    });
    st.textContent = "¡Publicado!"; st.className = "status-msg ok";
    e.target.reset();
    cerrarModal("comunidad-modal");
    cargarComunidad();
  } catch (err) { st.textContent = "Error al publicar."; st.className = "status-msg err"; }
});

window.toggleLikeComunidad = async (postId, yaDioLike) => {
  try {
    await updateDoc(doc(db, "nacional_comunidad", postId), {
      likes: yaDioLike ? arrayRemove(currentUserData.email) : arrayUnion(currentUserData.email)
    });
    cargarComunidad();
  } catch (e) {}
};

// ================= 3. CHAT INTERNO DE LA RED =================
document.getElementById("chat-search-input").addEventListener("input", (e) => renderChatSidebar(e.target.value.trim().toLowerCase()));

function renderChatSidebar(filtro) {
  const box = document.getElementById("chat-contacts-list");
  const esLiderOMaster = currentUserData.rol === "master" || currentUserData.rol === "lider" || currentUserData.rol === "sublider";

  let html = `<div class="chat-section-lbl">Canales de la Red</div>`;
  html += `<button type="button" class="chat-contact-btn ${activeChatRoomId === "canal_general" ? "is-active" : ""}" onclick="abrirSalaChat('canal_general', '#General Red MUSA')"><span class="chat-contact-name">#General Red MUSA</span><span class="chat-contact-sub">Todos los capítulos y clubes</span></button>`;
  if (esLiderOMaster) {
    html += `<button type="button" class="chat-contact-btn ${activeChatRoomId === "canal_lideres" ? "is-active" : ""}" onclick="abrirSalaChat('canal_lideres', '#Líderes de Sedes')"><span class="chat-contact-name">#Líderes de Sedes</span><span class="chat-contact-sub">Coordinación de líderes y Dirección</span></button>`;
  }

  const contactos = allNetworkUsers.filter(u =>
    u.correo !== currentUserData.email &&
    (!filtro || u.nombre.toLowerCase().includes(filtro) || u.sede.toLowerCase().includes(filtro))
  );

  html += `<div class="chat-section-lbl">Mensajes Directos</div>`;
  html += !contactos.length
    ? `<p style="font-size:0.78rem; color:var(--text-muted); padding:0.4rem;">Sin coincidencias.</p>`
    : contactos.map(u => {
        const dmId = "dm_" + [currentUserData.email, u.correo].sort().join("__").replace(/[^a-z0-9_]/gi, "_");
        return `<button type="button" class="chat-contact-btn ${activeChatRoomId === dmId ? "is-active" : ""}" onclick="abrirSalaChat('${dmId}', '${escHtml(u.nombre)} (${escHtml(u.sede)})')"><span class="chat-contact-name">${escHtml(u.nombre)}</span><span class="chat-contact-sub">${escHtml(u.sede)} · ${escHtml(u.rol)}</span></button>`;
      }).join("");
  box.innerHTML = html;
}

window.abrirSalaChat = (roomId, titulo) => {
  activeChatRoomId = roomId;
  document.getElementById("chat-active-header").textContent = titulo;
  document.getElementById("chat-send-form").style.display = "flex";
  renderChatSidebar(document.getElementById("chat-search-input").value.trim().toLowerCase());

  if (unsubscribeChat) unsubscribeChat();
  const msgBox = document.getElementById("chat-messages-box");
  msgBox.innerHTML = `<p style="font-size:0.84rem; color:var(--text-muted); margin:auto;">Cargando mensajes...</p>`;

  const q = query(collection(db, "nacional_chats", roomId, "mensajes"), orderBy("creadoEn", "asc"));
  unsubscribeChat = onSnapshot(q, (snap) => {
    if (snap.empty) {
      msgBox.innerHTML = `<p style="font-size:0.84rem; color:var(--text-muted); margin:auto;">Inicia la conversación en ${escHtml(titulo)}.</p>`;
      return;
    }
    msgBox.innerHTML = snap.docs.map(d => {
      const m = d.data();
      return `<div class="chat-bubble ${m.correo === currentUserData.email ? "mine" : ""}"><div class="chat-bubble-meta">${escHtml(m.autor)} · ${escHtml(m.sede || "MUSA")}</div><div>${escHtml(m.texto)}</div></div>`;
    }).join("");
    msgBox.scrollTop = msgBox.scrollHeight;
  });
};

document.getElementById("chat-send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeChatRoomId) return;
  const input = document.getElementById("chat-message-input");
  const texto = input.value.trim();
  if (!texto) return;
  input.value = "";
  try {
    await addDoc(collection(db, "nacional_chats", activeChatRoomId, "mensajes"), {
      autor: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede, texto, creadoEn: Date.now()
    });
  } catch (err) { alert("Error al enviar mensaje."); }
});

// ================= 4. SALAS EN LÍNEA Y EVENTOS PRESENCIALES =================
async function cargarCapacitaciones() {
  const box = document.getElementById("capacitaciones-list");
  try {
    const snap = await getDocs(collection(db, "nacional_capacitaciones"));
    allNationalSessions = [];
    snap.forEach(d => allNationalSessions.push({ id: d.id, ...d.data() }));
    allNationalSessions.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

    if (!allNationalSessions.length) {
      box.innerHTML = `<p style="color:var(--text-muted); font-size:0.9rem;">No hay actividades programadas por el momento.</p>`;
      return;
    }

    const esMaster = currentUserData.rol === "master";
    box.innerHTML = allNationalSessions.map(c => {
      const inscritos = Array.isArray(c.inscritosCorreos) ? c.inscritosCorreos : [];
      const yaRegistrado = inscritos.includes(currentUserData.email);
      const esPresencial = c.modalidad === "presencial";
      const puedeEntrar = yaRegistrado || esMaster;
      const safeTitle = (c.titulo || "").replace(/'/g, "");
      return `
        <div class="feed-card">
          <span class="pill-tag ok">${esPresencial ? "Presencial · QR Credencial" : "En línea · Sala"}</span>
          <span class="pill-tag chapter">${inscritos.length} registrados</span>
          <div class="feed-meta">${escHtml(c.fecha)}${c.lugar ? ` · ${escHtml(c.lugar)}` : ""}</div>
          <h3>${escHtml(c.titulo)}</h3>
          <p style="font-size:0.88rem; color:var(--text-muted); margin-bottom:0.85rem;">${escHtml(c.descripcion)}</p>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            ${!yaRegistrado ? `<button type="button" class="btn outline small" onclick="registrarEnSesion('${c.id}')">Registrarme a esta actividad</button>` : `<span class="pill-tag ok" style="padding:0.4rem 0.8rem;">✓ Registrado</span>`}
            ${!esPresencial && puedeEntrar ? `<button type="button" class="btn small" onclick="abrirSalaVideo('${c.id}', '${escHtml(safeTitle)}', '${escHtml(c.link)}')">Entrar a la sala</button>` : ""}
            ${esPresencial && esMaster ? `<button type="button" class="btn small" onclick="abrirPasePresencialQR('${c.id}', '${escHtml(safeTitle)}')">Pase de Lista QR (2 registros)</button>` : ""}
            ${esMaster ? `<button type="button" class="btn outline small" onclick="abrirConstanciasParaEvento('${c.id}')">Asistencias / Constancias</button>` : ""}
            ${botonEliminarPublicacion("nacional_capacitaciones", c.id)}
          </div>
        </div>`;
    }).join("");
  } catch (e) { box.innerHTML = "Error al cargar agenda."; }
}

window.registrarEnSesion = async (sessionId) => {
  try {
    await setDoc(doc(db, "nacional_capacitaciones", sessionId, "asistencia", currentUserData.email), {
      nombre: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede,
      matricula: currentUserData.matricula || "SIN MATRÍCULA", registradoEn: Date.now(), asistenciaInicio: false, asistenciaCierre: false
    }, { merge: true });
    await updateDoc(doc(db, "nacional_capacitaciones", sessionId), { inscritosCorreos: arrayUnion(currentUserData.email) });
    alert("¡Registro confirmado!");
    cargarCapacitaciones();
  } catch (e) { alert("No se pudo completar el registro."); }
};

window.abrirSalaVideo = (sessionId, titulo, url) => {
  activeLiveSessionId = sessionId;
  activeLiveSessionTitle = titulo;
  document.getElementById("vm-title").textContent = titulo;
  document.getElementById("vm-external").href = url;
  document.getElementById("vm-iframe").src = url;
  document.getElementById("master-att-controls").style.display = currentUserData.rol === "master" ? "flex" : "none";
  document.getElementById("video-modal").classList.add("open");

  if (unsubLiveSession) unsubLiveSession();
  unsubLiveSession = onSnapshot(doc(db, "nacional_capacitaciones", sessionId), (snap) => {
    if (!snap.exists()) return;
    const data = snap.data();
    actualizarEstadoPaseListaUI(data.paseListaFase || null, data.paseListaExpira || 0);
  });

  if (unsubLiveChat) unsubLiveChat();
  const chatBox = document.getElementById("live-chat-messages");
  const q = query(collection(db, "nacional_capacitaciones", sessionId, "chat"), orderBy("creadoEn", "asc"));
  unsubLiveChat = onSnapshot(q, (snap) => {
    if (snap.empty) { chatBox.innerHTML = `<p style="font-size:0.8rem; color:var(--text-muted); margin:auto;">Bienvenido al chat en vivo de la sesión.</p>`; return; }
    chatBox.innerHTML = snap.docs.map(d => {
      const m = d.data();
      return `<div class="chat-bubble ${m.correo === currentUserData.email ? "mine" : ""}"><div class="chat-bubble-meta">${escHtml(m.autor)} (${escHtml(m.sede || "MUSA")})</div><div>${escHtml(m.texto)}</div></div>`;
    }).join("");
    chatBox.scrollTop = chatBox.scrollHeight;
  });
};

window.irAConstanciasDeSesion = () => { const sid = activeLiveSessionId; window.cerrarSalaVideo(); if (sid) window.abrirConstanciasParaEvento(sid); };

function actualizarEstadoPaseListaUI(fase, expira) {
  if (attTimerInterval) clearInterval(attTimerInterval);
  const box = document.getElementById("attendee-att-box"), note = document.getElementById("att-status-note"), lbl = document.getElementById("att-label"), btn = document.getElementById("btn-marcar-presente");
  const tick = () => {
    const restante = Math.floor((expira - Date.now()) / 1000);
    if (fase && restante > 0) {
      currentAttendancePhase = fase;
      box.style.display = "block"; note.style.display = "none";
      lbl.textContent = `PASE DE LISTA (${fase.toUpperCase()}) · Quedan ${Math.floor(restante / 60)}:${String(restante % 60).padStart(2, "0")}`;
      btn.disabled = false;
    } else {
      currentAttendancePhase = null;
      box.style.display = "none"; note.style.display = "block";
      note.textContent = "Pase de lista cerrado. Espera a que Dirección Nacional lo active.";
      if (attTimerInterval) clearInterval(attTimerInterval);
    }
  };
  tick();
  attTimerInterval = setInterval(tick, 1000);
}

window.activarPaseLista = async (fase) => {
  if (!activeLiveSessionId) return;
  try { await updateDoc(doc(db, "nacional_capacitaciones", activeLiveSessionId), { paseListaFase: fase, paseListaExpira: Date.now() + 5 * 60 * 1000 }); }
  catch (e) { alert("Error al activar pase de lista."); }
};

window.marcarPresente = async () => {
  if (!activeLiveSessionId || !currentAttendancePhase) return;
  const btn = document.getElementById("btn-marcar-presente"); btn.disabled = true;
  const campo = currentAttendancePhase === "inicio" ? "asistenciaInicio" : "asistenciaCierre";
  try {
    await setDoc(doc(db, "nacional_capacitaciones", activeLiveSessionId, "asistencia", currentUserData.email), {
      nombre: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede,
      matricula: currentUserData.matricula || "SIN MATRÍCULA", [campo]: true, [`${campo}Hora`]: new Date().toLocaleTimeString("es-MX")
    }, { merge: true });
    btn.textContent = "✓ ASISTENCIA REGISTRADA";
  } catch (e) { alert("No se pudo registrar tu asistencia."); btn.disabled = false; }
};

document.getElementById("live-chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeLiveSessionId) return;
  const input = document.getElementById("live-chat-input"), texto = input.value.trim();
  if (!texto) return;
  input.value = "";
  try {
    await addDoc(collection(db, "nacional_capacitaciones", activeLiveSessionId, "chat"), {
      autor: currentUserData.nombre, correo: currentUserData.email, sede: currentUserData.sede, texto, creadoEn: Date.now()
    });
  } catch (e) {}
});

window.cerrarSalaVideo = () => {
  document.getElementById("vm-iframe").src = "";
  document.getElementById("video-modal").classList.remove("open");
  if (unsubLiveSession) { unsubLiveSession(); unsubLiveSession = null; }
  if (unsubLiveChat) { unsubLiveChat(); unsubLiveChat = null; }
  if (attTimerInterval) { clearInterval(attTimerInterval); attTimerInterval = null; }
  activeLiveSessionId = null;
};

document.getElementById("cap-sesion-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("ses-status"), titulo = document.getElementById("ses-titulo").value.trim();
  const modalidad = document.getElementById("ses-modalidad").value, lugarInp = document.getElementById("ses-lugar").value.trim();
  let link = "";
  if (modalidad === "online") {
    link = lugarInp.startsWith("http") ? lugarInp : `https://meet.jit.si/RedMUSA-${titulo.replace(/[^a-zA-Z0-9]/g, "").slice(0, 22)}-${Date.now().toString().slice(-4)}`;
  }
  try {
    await addDoc(collection(db, "nacional_capacitaciones"), {
      titulo, modalidad, fecha: document.getElementById("ses-fecha").value.trim(),
      lugar: modalidad === "presencial" ? (lugarInp || "Sede Presencial MUSA") : "Sala En Línea",
      link, descripcion: document.getElementById("ses-desc").value.trim(),
      inscritosCorreos: [], paseListaFase: null, paseListaExpira: 0, creadoEn: Date.now()
    });
    st.textContent = "Actividad publicada."; st.className = "status-msg ok";
    e.target.reset(); cerrarModal("cap-sesion-modal");
    await cargarCapacitaciones(); poblarSelectorEventosConstancias(); cargarActividadesRed();
  } catch (err) { st.textContent = "Error al publicar."; st.className = "status-msg err"; }
});

window.abrirPasePresencialQR = (eventId, titulo) => {
  activePresencialEventId = eventId;
  document.getElementById("qrp-title").textContent = `PASE PRESENCIAL QR · ${titulo}`;
  const resBox = document.getElementById("qr-presencial-result");
  resBox.className = "verify-result-box"; resBox.innerHTML = "";
  document.getElementById("qr-presencial-modal").classList.add("open");
  if (qrPresencialScanner) { try { qrPresencialScanner.clear(); } catch (e) {} }
  qrPresencialScanner = new Html5QrcodeScanner("qr-presencial-reader", { fps: 10, qrbox: 220 }, false);
  qrPresencialScanner.render(async (decodedText) => {
    const clean = decodedText.trim();
    const emailEscaneado = clean.startsWith("MUSA_VERIFY:") ? clean.replace("MUSA_VERIFY:", "").toLowerCase() : clean.toLowerCase();
    const fase = document.getElementById("qrp-fase").value;
    try {
      const attRef = doc(db, "nacional_capacitaciones", activePresencialEventId, "asistencia", emailEscaneado);
      const attSnap = await getDoc(attRef);
      if (!attSnap.exists()) {
        resBox.className = "verify-result-box invalid";
        resBox.innerHTML = `<h3 style="color:var(--danger);">NO FIGURA EN LA LISTA CONFIRMADA</h3><p style="font-size:0.86rem;">El correo <strong>${escHtml(emailEscaneado)}</strong> no confirmó registro previo para este evento.</p>`;
        return;
      }
      const data = attSnap.data();
      const campo = fase === "inicio" ? "asistenciaInicio" : "asistenciaCierre";
      await setDoc(attRef, { [campo]: true, [`${campo}Hora`]: new Date().toLocaleTimeString("es-MX") }, { merge: true });
      const inicioOk = fase === "inicio" ? true : Boolean(data.asistenciaInicio);
      const cierreOk = fase === "cierre" ? true : Boolean(data.asistenciaCierre);
      resBox.className = "verify-result-box valid";
      resBox.innerHTML = `<span class="pill-tag ok" style="margin-bottom:0.5rem;">✓ ASISTENCIA (${fase.toUpperCase()}) REGISTRADA</span><h3 style="color:var(--musa-navy);">${escHtml(data.nombre || emailEscaneado)}</h3><p style="font-size:0.85rem; font-weight:700;">Inicio: ${inicioOk ? "✓" : "Pendiente"} · Cierre: ${cierreOk ? "✓" : "Pendiente"}</p><p style="font-size:0.8rem; color:var(--success); font-weight:800; margin-top:0.3rem;">${(inicioOk && cierreOk) ? "APTO PARA CONSTANCIA" : "Falta registro complementario (Inicio/Cierre)"}</p>`;
    } catch (err) {
      resBox.className = "verify-result-box invalid";
      resBox.innerHTML = `<p style="color:var(--danger); font-weight:700;">Error al verificar asistencia en Firestore.</p>`;
    }
  }, () => {});
};

window.cerrarPasePresencialQR = () => {
  document.getElementById("qr-presencial-modal").classList.remove("open");
  if (qrPresencialScanner) { try { qrPresencialScanner.clear(); } catch (e) {} qrPresencialScanner = null; }
  activePresencialEventId = null;
};

// ================= 5. MI PERFIL, CREDENCIALES Y QR VERIFICADOR =================
async function cargarConfigCredencialesSedes() {
  try {
    const snap = await getDoc(doc(db, "nacional_sitio", "credenciales_sedes"));
    if (snap.exists() && snap.data().sedes) sedesCredencialesConfig = { ...sedesCredencialesConfig, ...snap.data().sedes };
  } catch (e) {}
  if (currentUserData && currentUserData.sede) {
    document.getElementById("ccs-sede-key").value = currentUserData.sede;
    const cfg = sedesCredencialesConfig[currentUserData.sede];
    if (cfg) {
      document.getElementById("ccs-etiqueta").value = cfg.etiqueta || "Capítulo Estudiantil";
      document.getElementById("ccs-tema").value = cfg.tema || "lila";
      document.getElementById("ccs-lema").value = cfg.lema || "EL ARTE NUESTRO LENGUAJE, LA SALUD NUESTRO MENSAJE";
    }
  }
}

document.getElementById("config-cred-sede-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("ccs-status"), sedeKey = document.getElementById("ccs-sede-key").value.trim();
  sedesCredencialesConfig[sedeKey] = {
    etiqueta: document.getElementById("ccs-etiqueta").value,
    tema: document.getElementById("ccs-tema").value,
    lema: document.getElementById("ccs-lema").value.trim()
  };
  try {
    await setDoc(doc(db, "nacional_sitio", "credenciales_sedes"), { sedes: sedesCredencialesConfig }, { merge: true });
    st.textContent = `Estilo guardado para ${sedeKey}.`; st.className = "status-msg ok"; renderCredencial();
  } catch (err) { st.textContent = "Error al guardar configuración."; st.className = "status-msg err"; }
});

function generarMatriculaMUSA(rol, fechaNac) {
  if (!fechaNac || !fechaNac.includes("-")) return "SIN FECHA";
  const [yyyy, mm, dd] = fechaNac.split("-"), yy = yyyy.slice(-2), r = (rol || "").toLowerCase();
  let codRol = "05";
  if (r === "master") codRol = "01";
  else if (r === "miembro_nacional") codRol = "02";
  else if (r === "alumni") codRol = "03";
  else if (r === "lider" || r === "sublider") codRol = "04";
  else if (r === "externo") codRol = "09";
  return `MUSA${codRol}${yy}${dd}${mm}`;
}

function renderCredencial() {
  if (!currentUserData) return;
  const nombre = currentUserData.nombre || "Integrante MUSA";
  const rolTxt = currentUserData.rol === "master" ? "LÍDER NACIONAL" : currentUserData.rol.toUpperCase();
  const sede = currentUserData.sede || "Red Nacional MUSA";
  const matricula = currentUserData.matricula || "COMPLETA TU PERFIL";
  const esNacional = sede.toLowerCase().includes("red nacional");
  const cfgSede = sedesCredencialesConfig[sede] || null;
  const usarTemaLila = cfgSede ? cfgSede.tema === "lila" : !esNacional;

  document.getElementById("credencial-imprimible").classList.toggle("is-chapter", usarTemaLila);
  document.getElementById("cred-header-title").textContent = esNacional ? "RED NACIONAL MUSA" : (sede.toUpperCase().startsWith("MUSA") ? sede.toUpperCase() : `MUSA ${sede.toUpperCase()}`);
  document.getElementById("cred-nombre").textContent = nombre;
  document.getElementById("cred-rol").textContent = rolTxt;
  document.getElementById("cred-sede").textContent = cfgSede ? cfgSede.etiqueta : (esNacional ? "Red Nacional MUSA" : "Capítulo Estudiantil");
  document.getElementById("cred-lema").textContent = cfgSede?.lema || "EL ARTE NUESTRO LENGUAJE, LA SALUD NUESTRO MENSAJE";
  document.getElementById("cred-matricula").textContent = matricula;

  const fotoBox = document.getElementById("cred-foto");
  fotoBox.innerHTML = fotoPerfilBase64 ? `<img src="${escHtml(fotoPerfilBase64)}" alt="Foto">` : escHtml(nombre.charAt(0).toUpperCase());

  const qrImg = document.getElementById("cred-qr");
  if (matricula.startsWith("MUSA")) {
    qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(`MUSA_VERIFY:${currentUserData.email}`)}`;
    qrImg.style.display = "block";
  } else {
    qrImg.style.display = "none";
  }
}

async function cargarPerfilNacional(preloaded = null) {
  if (!currentUserData) return;
  try {
    const p = preloaded || (await getDoc(doc(db, "nacional_perfiles", currentUserData.email))).data();
    if (p) {
      if (p.nombre) currentUserData.nombre = p.nombre;
      if (p.sede) currentUserData.sede = p.sede;
      if (p.fechaNacimiento) currentUserData.fechaNacimiento = p.fechaNacimiento;
      if (p.foto) fotoPerfilBase64 = p.foto;
      currentUserData.matricula = currentUserData.fechaNacimiento ? generarMatriculaMUSA(currentUserData.rol, currentUserData.fechaNacimiento) : (p.matricula || "SIN MATRÍCULA");
      document.getElementById("topbar-user-name").textContent = currentUserData.nombre;
    }
  } catch (e) {}
  document.getElementById("perf-nombre").value = currentUserData.nombre || "";
  document.getElementById("perf-sede").value = currentUserData.sede || "";
  document.getElementById("perf-nacimiento").value = currentUserData.fechaNacimiento || "";
  renderCredencial();
}

document.getElementById("perf-foto-file").addEventListener("change", (e) => leerImagenComprimida(e.target.files[0], 320, 0.78, (d) => { fotoPerfilBase64 = d; renderCredencial(); }));

document.getElementById("perfil-nacional-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("perf-status"), btn = document.getElementById("perf-save-btn");
  btn.disabled = true; st.textContent = "Guardando perfil..."; st.className = "status-msg";
  const nombre = document.getElementById("perf-nombre").value.trim(), fechaNacimiento = document.getElementById("perf-nacimiento").value, sede = document.getElementById("perf-sede").value.trim();
  const matricula = generarMatriculaMUSA(currentUserData.rol, fechaNacimiento);
  try {
    await setDoc(doc(db, "nacional_perfiles", currentUserData.email), {
      correo: currentUserData.email, nombre, sede, rol: currentUserData.rol, fechaNacimiento, matricula, foto: fotoPerfilBase64 || "", actualizadoEn: Date.now()
    }, { merge: true });
    currentUserData.nombre = nombre; currentUserData.sede = sede; currentUserData.fechaNacimiento = fechaNacimiento; currentUserData.matricula = matricula;
    document.getElementById("topbar-user-name").textContent = nombre; renderCredencial();
    st.textContent = `¡Perfil guardado! Tu matrícula es ${matricula}`; st.className = "status-msg ok";
  } catch (err) { st.textContent = "Error al guardar perfil."; st.className = "status-msg err"; }
  finally { btn.disabled = false; }
});

window.abrirVerificadorQR = () => {
  document.getElementById("qr-verify-modal").classList.add("open");
  const resBox = document.getElementById("qr-verify-result");
  resBox.className = "verify-result-box"; resBox.innerHTML = "";
  if (qrScannerInstance) { try { qrScannerInstance.clear(); } catch (e) {} }
  qrScannerInstance = new Html5QrcodeScanner("qr-verify-reader", { fps: 10, qrbox: 220 }, false);
  qrScannerInstance.render(async (decodedText) => {
    const clean = decodedText.trim(), emailBuscado = clean.startsWith("MUSA_VERIFY:") ? clean.replace("MUSA_VERIFY:", "").toLowerCase() : clean.toLowerCase();
    resBox.className = "verify-result-box valid"; resBox.innerHTML = `<p style="font-weight:700;">Verificando en base de datos oficial...</p>`;
    try {
      const snap = await getDoc(doc(db, "nacional_perfiles", emailBuscado));
      if (snap.exists()) {
        const p = snap.data();
        resBox.className = "verify-result-box valid";
        resBox.innerHTML = `<span class="pill-tag ok" style="margin-bottom:0.6rem;">✓ CREDENCIAL OFICIAL VERIFICADA</span>${p.foto ? `<img src="${escHtml(p.foto)}" style="width:84px; height:84px; border-radius:50%; object-fit:cover; display:block; margin:0.4rem auto; border:3px solid var(--success);" alt="Foto">` : ""}<h3 style="color:var(--musa-deep-purple); font-size:1.15rem;">${escHtml(p.nombre || "")}</h3><p style="font-size:0.86rem; font-weight:700; color:var(--musa-blue);">${escHtml((p.rol || "MIEMBRO").toUpperCase())} · ${escHtml(p.sede || "Red Nacional MUSA")}</p><p style="font-family:monospace; font-size:1rem; font-weight:800; margin-top:0.35rem; color:var(--text-dark);">${escHtml(p.matricula || "")}</p><p style="font-size:0.78rem; color:var(--text-muted);">${escHtml(p.correo || "")}</p>`;
      } else {
        resBox.className = "verify-result-box invalid";
        resBox.innerHTML = `<h3 style="color:var(--danger);">CREDENCIAL NO ENCONTRADA</h3><p style="font-size:0.86rem;">Este código QR no corresponde a un perfil oficial activo en Red MUSA.</p>`;
      }
    } catch (err) {
      resBox.className = "verify-result-box invalid"; resBox.innerHTML = `<p style="color:var(--danger); font-weight:700;">Error al consultar la base de datos.</p>`;
    }
  }, () => {});
};

window.cerrarVerificadorQR = () => {
  document.getElementById("qr-verify-modal").classList.remove("open");
  if (qrScannerInstance) { try { qrScannerInstance.clear(); } catch (e) {} qrScannerInstance = null; }
};

// ================= 6. CONSTANCIAS Y AGRADECIMIENTOS =================
function poblarSelectorEventosConstancias() {
  const sel = document.getElementById("cert-evento-select");
  if (!sel) return;
  sel.innerHTML = `<option value="">-- Modo libre / Agradecimiento individual --</option><option value="__SIN_REGISTRO__">Actividad sin registro previo (lista manual)</option>` + allNationalSessions.map(s => `<option value="${s.id}">${escHtml(s.titulo)} (${escHtml(s.fecha || "")})</option>`).join("");
}

window.abrirConstanciasParaEvento = async (eventId) => {
  activarPestanaPortal("constancias");
  const sel = document.getElementById("cert-evento-select");
  if (sel) { sel.value = eventId || ""; await onCambioEventoConstancia(); }
};

async function onCambioEventoConstancia() {
  const eventId = document.getElementById("cert-evento-select").value, tipo = document.getElementById("cert-tipo-doc").value;
  const indBox = document.getElementById("cert-individual-box"), sinRegBox = document.getElementById("cert-sin-registro-box"), astBox = document.getElementById("cert-asistentes-box");
  indBox.style.display = "none"; sinRegBox.style.display = "none"; astBox.style.display = "none";

  if (tipo === "agradecimiento") indBox.style.display = "block";
  else if (eventId === "__SIN_REGISTRO__") sinRegBox.style.display = "block";
  else {
    astBox.style.display = "block";
    if (eventId) {
      const ev = allNationalSessions.find(x => x.id === eventId);
      if (ev) { document.getElementById("cert-actividad-nombre").value = ev.titulo || ""; document.getElementById("cert-fecha-txt").value = ev.fecha || ""; }
      await cargarTablaAsistentesConstancia(eventId);
    } else {
      currentCertAttendees = [];
      document.getElementById("btn-enviar-lote-constancias").style.display = "none";
      document.getElementById("cert-asistentes-tabla").innerHTML = `<p style="font-size:0.86rem; color:var(--text-muted); margin-top:0.5rem;">Selecciona un evento arriba para cargar la lista de asistencia.</p>`;
    }
  }
  actualizarVistaPreviaConstancia();
}

async function cargarTablaAsistentesConstancia(eventId) {
  const wrap = document.getElementById("cert-asistentes-tabla"), loteBtn = document.getElementById("btn-enviar-lote-constancias");
  wrap.innerHTML = `<p style="font-size:0.84rem;">Cargando asistentes...</p>`;
  try {
    const snap = await getDocs(collection(db, "nacional_capacitaciones", eventId, "asistencia"));
    currentCertAttendees = []; snap.forEach(d => currentCertAttendees.push({ id: d.id, ...d.data() }));
    if (!currentCertAttendees.length) { wrap.innerHTML = `<p style="font-size:0.86rem; color:var(--text-muted);">No hay registros de asistencia en esta actividad.</p>`; loteBtn.style.display = "none"; return; }
    const aptos = currentCertAttendees.filter(a => a.asistenciaInicio && a.asistenciaCierre);
    loteBtn.style.display = aptos.length ? "inline-flex" : "none";
    wrap.innerHTML = `<table class="musa-table"><thead><tr><th>Nombre</th><th>Correo</th><th>Inicio</th><th>Cierre</th><th>Estatus</th><th>Acción</th></tr></thead><tbody>${currentCertAttendees.map(a => {
      const completo = Boolean(a.asistenciaInicio && a.asistenciaCierre);
      return `<tr><td><strong>${escHtml(a.nombre || "")}</strong></td><td>${escHtml(a.correo || "")}</td><td>${a.asistenciaInicio ? "✓" : "—"}</td><td>${a.asistenciaCierre ? "✓" : "—"}</td><td><span class="pill-tag ${completo ? "ok" : "warn"}">${completo ? "Apto (Inicio+Cierre)" : "Incompleto"}</span></td><td><button type="button" class="btn small ${completo ? "success" : "outline"}" ${!completo ? "disabled" : ""} onclick="emitirConstanciaDestinatario('${escHtml((a.nombre || "").replace(/'/g, ""))}', '${escHtml((a.correo || "").replace(/'/g, ""))}')">Enviar Constancia</button></td></tr>`;
    }).join("")}</tbody></table>`;
  } catch (e) { wrap.innerHTML = `<p style="color:var(--danger);">Error al cargar lista de asistencia.</p>`; }
}

function obtenerFondoPlantillaActivo() { return certBgBase64 || (document.getElementById("cert-bg-url")?.value || "").trim() || ""; }

function actualizarVistaPreviaConstancia() {
  const encabezado = document.getElementById("cert-encabezado")?.value.trim() || "RED NACIONAL MUSA · NÚCLEO DE ENFERMERÍA";
  const tipo = document.getElementById("cert-tipo-doc")?.value || "constancia";
  const act = document.getElementById("cert-actividad-nombre")?.value.trim() || "[Nombre de la actividad]";
  const horas = document.getElementById("cert-horas")?.value || "0";
  const fecha = document.getElementById("cert-fecha-txt")?.value.trim() || "";
  const aval = document.getElementById("cert-aval")?.value.trim() || "";
  const cuerpoInp = document.getElementById("cert-texto-cuerpo");

  if (cuerpoInp && !cuerpoInp.dataset.touched) {
    cuerpoInp.value = tipo === "agradecimiento"
      ? `Por su valiosa participación y apoyo como ponente/colaborador en "${act}", impulsando la integración del arte y la salud.`
      : `Por haber concluido satisfactoriamente su participación en "${act}", con una duración total de ${horas} horas.`;
  }
  const prevEnc = document.getElementById("prev-cert-encabezado"); if (prevEnc) prevEnc.textContent = encabezado;
  const sheetEl = document.getElementById("cert-preview-box"), bgSrc = obtenerFondoPlantillaActivo();
  if (sheetEl) { sheetEl.style.backgroundImage = bgSrc ? `url("${bgSrc}")` : "none"; sheetEl.classList.toggle("has-bg-template", Boolean(bgSrc)); }
  document.getElementById("prev-cert-titulo").textContent = tipo === "agradecimiento" ? "RECONOCIMIENTO Y AGRADECIMIENTO" : "CONSTANCIA DE PARTICIPACIÓN";
  const indNom = document.getElementById("cert-ind-nombre")?.value.trim();
  document.getElementById("prev-cert-persona").textContent = (tipo === "agradecimiento" && indNom) ? indNom : "[Nombre del Participante / Ponente]";
  document.getElementById("prev-cert-texto").textContent = cuerpoInp ? cuerpoInp.value : "";
  const avalWrap = document.getElementById("prev-cert-aval-wrap"), avalTxt = document.getElementById("prev-cert-aval");
  if (aval) { avalWrap.style.display = "block"; avalTxt.textContent = `AVAL ACADÉMICO: ${aval}`; } else { avalWrap.style.display = "none"; avalTxt.textContent = ""; }
  document.getElementById("prev-cert-fecha").textContent = fecha;

  const f1n = document.getElementById("cert-firma1-nom")?.value.trim(), f1c = document.getElementById("cert-firma1-cargo")?.value.trim(), f1g = document.getElementById("cert-firma1-grupo")?.value.trim();
  const f2n = document.getElementById("cert-firma2-nom")?.value.trim(), f2c = document.getElementById("cert-firma2-cargo")?.value.trim(), f2g = document.getElementById("cert-firma2-grupo")?.value.trim();
  const firmas = [];
  if (f1n || f1c || f1g || firma1ImgBase64) firmas.push(`<div class="cert-sign-col"><div class="cert-sign-slot">${firma1ImgBase64 ? `<img src="${escHtml(firma1ImgBase64)}" class="cert-sign-img" alt="Firma 1" />` : ""}</div><div class="cert-sign-line">${escHtml(f1n || "Firmante 1")}</div>${f1c ? `<div class="cert-sign-role">${escHtml(f1c)}</div>` : ""}${f1g ? `<div class="cert-sign-group">${escHtml(f1g)}</div>` : ""}</div>`);
  if (f2n || f2c || f2g || firma2ImgBase64) firmas.push(`<div class="cert-sign-col"><div class="cert-sign-slot">${firma2ImgBase64 ? `<img src="${escHtml(firma2ImgBase64)}" class="cert-sign-img" alt="Firma 2" />` : ""}</div><div class="cert-sign-line">${escHtml(f2n || "Firmante 2")}</div>${f2c ? `<div class="cert-sign-role">${escHtml(f2c)}</div>` : ""}${f2g ? `<div class="cert-sign-group">${escHtml(f2g)}</div>` : ""}</div>`);
  document.getElementById("prev-cert-firmas").innerHTML = firmas.join("");

  const qrImg = document.getElementById("prev-cert-qr-img");
  if (qrImg && !qrImg.dataset.lockedFolio) qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(`${window.location.origin}/constancia.html?id=VISTA-PREVIA`)}`;
}

document.getElementById("cert-bg-file")?.addEventListener("change", (e) => leerImagenComprimida(e.target.files[0], 1100, 0.82, (d) => { certBgBase64 = d; actualizarVistaPreviaConstancia(); }));
document.getElementById("cert-firma1-file")?.addEventListener("change", (e) => leerImagenComprimida(e.target.files[0], 360, 0.85, (d) => { firma1ImgBase64 = d; actualizarVistaPreviaConstancia(); }));
document.getElementById("cert-firma2-file")?.addEventListener("change", (e) => leerImagenComprimida(e.target.files[0], 360, 0.85, (d) => { firma2ImgBase64 = d; actualizarVistaPreviaConstancia(); }));

["cert-evento-select", "cert-tipo-doc"].forEach(id => document.getElementById(id)?.addEventListener("change", () => { const c = document.getElementById("cert-texto-cuerpo"); if (c) delete c.dataset.touched; onCambioEventoConstancia(); }));
["cert-encabezado", "cert-actividad-nombre", "cert-horas", "cert-fecha-txt", "cert-aval", "cert-bg-url", "cert-firma1-nom", "cert-firma1-cargo", "cert-firma1-grupo", "cert-firma2-nom", "cert-firma2-cargo", "cert-firma2-grupo", "cert-ind-nombre"].forEach(id => document.getElementById(id)?.addEventListener("input", actualizarVistaPreviaConstancia));
document.getElementById("cert-texto-cuerpo")?.addEventListener("input", (e) => { e.target.dataset.touched = "1"; actualizarVistaPreviaConstancia(); });

function construirPayloadFirmas() {
  const f1n = document.getElementById("cert-firma1-nom")?.value.trim() || "", f1c = document.getElementById("cert-firma1-cargo")?.value.trim() || "", f1g = document.getElementById("cert-firma1-grupo")?.value.trim() || "";
  const f2n = document.getElementById("cert-firma2-nom")?.value.trim() || "", f2c = document.getElementById("cert-firma2-cargo")?.value.trim() || "", f2g = document.getElementById("cert-firma2-grupo")?.value.trim() || "";
  const lista = [];
  if (f1n || f1c || f1g) lista.push({ nombre: f1n, cargo: [f1c, f1g].filter(Boolean).join(" · "), puesto: f1c, grupo: f1g });
  if (f2n || f2c || f2g) lista.push({ nombre: f2n, cargo: [f2c, f2g].filter(Boolean).join(" · "), puesto: f2c, grupo: f2g });
  return lista;
}

async function enviarConstanciaRegistro(destNombre, destCorreo, enviarCorreo = true) {
  const encabezado = document.getElementById("cert-encabezado")?.value.trim() || "RED NACIONAL MUSA · NÚCLEO DE ENFERMERÍA";
  const tipo = document.getElementById("cert-tipo-doc").value, actividad = document.getElementById("cert-actividad-nombre").value.trim();
  const horas = document.getElementById("cert-horas").value || "0", fecha = document.getElementById("cert-fecha-txt").value.trim();
  const avalAcademico = document.getElementById("cert-aval").value.trim(), textoCuerpo = document.getElementById("cert-texto-cuerpo").value.trim();
  const firmas = construirPayloadFirmas();

  const folioRef = await addDoc(collection(db, "nacional_constancias"), {
    formato: "carta_horizontal", encabezado, tipo, destinatarioNombre: destNombre, destinatarioCorreo: (destCorreo || "").toLowerCase(),
    actividad, horas: Number(horas), fecha, avalAcademico, textoCuerpo, firmas, emitidoPor: "enfermeria@somosmusa.com.mx", emitidoEn: Date.now()
  });
  const folioId = folioRef.id, verifyUrl = `${window.location.origin}/constancia.html?id=${encodeURIComponent(folioId)}`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(verifyUrl)}`;
  const prevQrImg = document.getElementById("prev-cert-qr-img"), prevFolioTxt = document.getElementById("prev-cert-folio-txt");
  if (prevQrImg) { prevQrImg.src = qrUrl; prevQrImg.dataset.lockedFolio = folioId; }
  if (prevFolioTxt) prevFolioTxt.textContent = `Folio: ${folioId}`;

  if (enviarCorreo && destCorreo) {
    await fetch(CREDENTIALS_API_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modo: "constancia_musa", remitente: "enfermeria@somosmusa.com.mx", encabezado, nombre: destNombre, correo: destCorreo.toLowerCase(), tipoDocumento: tipo, actividad, horas, fecha, avalAcademico, textoCuerpo, folioId, verifyUrl, qrUrl, firmas })
    }).catch(() => {});
  }
  return { folioId, verifyUrl };
}

document.getElementById("btn-preparar-lista-manual")?.addEventListener("click", () => {
  const raw = (document.getElementById("cert-manual-nombres")?.value || "").trim(), wrap = document.getElementById("cert-manual-lista-wrap");
  const nombres = raw.split(/\n|,/).map(s => s.trim()).filter(Boolean);
  if (!nombres.length) { wrap.innerHTML = `<p style="color:var(--danger); font-size:0.84rem;">Escribe al menos un nombre.</p>`; return; }
  wrap.innerHTML = `<table class="musa-table"><thead><tr><th>Participante</th><th>Correo destino (opcional)</th><th>Acción</th></tr></thead><tbody>${nombres.map((nom, idx) => `<tr><td><strong>${escHtml(nom)}</strong></td><td><input type="email" id="man-mail-${idx}" placeholder="correo@ejemplo.com" style="padding:0.4rem 0.65rem; border:1px solid var(--musa-pastel-blue); border-radius:8px; font-size:0.82rem;" /></td><td style="display:flex; gap:0.35rem; flex-wrap:wrap;"><button type="button" class="btn small outline" onclick="generarFolioManual('${escHtml(nom.replace(/'/g, ""))}', ${idx}, false)">Solo folio QR</button><button type="button" class="btn small success" onclick="generarFolioManual('${escHtml(nom.replace(/'/g, ""))}', ${idx}, true)">Enviar a mano</button></td></tr>`).join("")}</tbody></table><div id="manual-folio-salida" style="margin-top:0.65rem; font-size:0.82rem;"></div>`;
});

window.generarFolioManual = async (nombre, idx, enviarCorreo) => {
  const st = document.getElementById("cert-manual-status"), out = document.getElementById("manual-folio-salida"), correo = (document.getElementById(`man-mail-${idx}`)?.value || "").trim();
  if (enviarCorreo && !correo) { st.textContent = `Escribe un correo para enviar a ${nombre}.`; st.className = "status-msg err"; return; }
  st.textContent = `Procesando ${nombre}...`; st.className = "status-msg";
  try {
    const { folioId, verifyUrl } = await enviarConstanciaRegistro(nombre, correo, enviarCorreo);
    st.textContent = enviarCorreo ? `Enviada a ${correo} (Folio: ${folioId}).` : `Folio generado para ${nombre}: ${folioId}`; st.className = "status-msg ok";
    if (out) out.innerHTML += `<div style="margin-bottom:0.3rem;"><strong>${escHtml(nombre)}:</strong> Folio <code>${escHtml(folioId)}</code> · <a href="${escHtml(verifyUrl)}" target="_blank" rel="noopener">Abrir constancia</a></div>`;
  } catch (err) { st.textContent = `Error al generar para ${nombre}.`; st.className = "status-msg err"; }
};

window.emitirConstanciaDestinatario = async (nombre, correo) => {
  const st = document.getElementById("cert-lote-status"); st.textContent = `Enviando a ${correo}...`; st.className = "status-msg";
  try { const { folioId } = await enviarConstanciaRegistro(nombre, correo, true); st.textContent = `Enviada a ${correo} (Folio: ${folioId}).`; st.className = "status-msg ok"; }
  catch (err) { st.textContent = `Error al emitir para ${correo}.`; st.className = "status-msg err"; }
};

document.getElementById("btn-enviar-lote-constancias")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget, st = document.getElementById("cert-lote-status"), aptos = currentCertAttendees.filter(a => a.asistenciaInicio && a.asistenciaCierre);
  if (!aptos.length) return;
  btn.disabled = true; st.textContent = `Enviando ${aptos.length} constancias...`; st.className = "status-msg";
  let enviados = 0;
  for (const a of aptos) { try { await enviarConstanciaRegistro(a.nombre || a.correo, a.correo, true); enviados++; } catch (err) {} }
  btn.disabled = false; st.textContent = `Listo: ${enviados} de ${aptos.length} constancias emitidas y enviadas.`; st.className = "status-msg ok";
});

document.getElementById("btn-enviar-agradecimiento")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget, st = document.getElementById("cert-ind-status");
  const nom = document.getElementById("cert-ind-nombre").value.trim(), cor = document.getElementById("cert-ind-correo").value.trim();
  if (!nom || !cor) { st.textContent = "Completa nombre y correo del ponente o colaborador."; st.className = "status-msg err"; return; }
  btn.disabled = true; st.textContent = "Generando QR y enviando agradecimiento..."; st.className = "status-msg";
  try { const { folioId } = await enviarConstanciaRegistro(nom, cor, true); st.textContent = `Agradecimiento enviado a ${cor} (Folio: ${folioId}).`; st.className = "status-msg ok"; }
  catch (err) { st.textContent = "Error al enviar agradecimiento."; st.className = "status-msg err"; }
  finally { btn.disabled = false; }
});

// ================= 7. CUENTAS TEMPORALES + GENERADOR .ZIP ACTUALIZADO + GESTIÓN MASTER =================
document.getElementById("temp-user-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("tmp-status"), btn = document.getElementById("tmp-submit-btn");
  btn.disabled = true; st.textContent = "Creando acceso temporal..."; st.className = "status-msg";
  const nombre = document.getElementById("tmp-nombre").value.trim(), correo = document.getElementById("tmp-correo").value.trim().toLowerCase();
  const fechaExp = document.getElementById("tmp-expira").value, motivo = document.getElementById("tmp-motivo").value.trim();
  const passTemp = generarPasswordTemporal(10), expiraMs = new Date(`${fechaExp}T23:59:59`).getTime();
  try {
    try { await createUserWithEmailAndPassword(secondaryAuth, correo, passTemp); await secondaryAuth.signOut(); }
    catch (authErr) { if (authErr.code !== "auth/email-already-in-use") throw authErr; }
    await setDoc(doc(db, "nacional_perfiles", correo), { correo, nombre, rol: "externo", sede: `Acceso Temporal (${motivo})`, expiraEn: expiraMs, expiraFechaTexto: fechaExp, creadoEn: Date.now() }, { merge: true });
    await fetch(CREDENTIALS_API_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nombre, correo, rol: "Acceso Temporal Red MUSA", password: passTemp, expiraFecha: fechaExp, motivo, panelUrl: window.location.href })
    }).catch(() => {});
    e.target.reset(); cerrarModal("temp-user-modal");
    st.textContent = `Acceso temporal creado para ${correo} (vence el ${fechaExp}).`; st.className = "status-msg ok";
  } catch (err) { st.textContent = `Error al crear acceso temporal: ${err.message}`; st.className = "status-msg err"; }
  finally { btn.disabled = false; }
});

const slugInputEl = document.getElementById("sede-slug");
function normalizarSlug(val) { return (val || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9-]/g, ""); }
slugInputEl.addEventListener("input", () => {
  const slug = normalizarSlug(slugInputEl.value) || "slug";
  document.getElementById("preview-subdominio").textContent = `${slug}.somosmusa.com.mx`;
  document.getElementById("preview-correo-master").textContent = `${slug}@somosmusa.com.mx`;
  document.getElementById("preview-sede-id").textContent = `sede_${slug.replace(/-/g, "_")}`;
});

function construirReglasSedeTexto(sedeId) {
  return [
    `// Reglas para ${sedeId} (pegar dentro de match /databases/{database}/documents)`,
    `match /${sedeId}_sitio/{docId} { allow read: if true; allow write: if request.auth != null; }`,
    `match /${sedeId}_eventos/{docId} { allow read: if true; allow write: if request.auth != null; }`,
    `match /${sedeId}_registros_eventos/{docId} { allow create: if true; allow read, update, delete: if request.auth != null; }`,
    `match /${sedeId}_usuarios/{docId} { allow read, write: if request.auth != null; }`,
    `match /${sedeId}_nuevos_miembros/{docId} { allow create: if true; allow read, update, delete: if request.auth != null; }`,
    `match /${sedeId}_solicitudes_password/{docId} { allow create: if true; allow read, update, delete: if request.auth != null; }`,
    `match /${sedeId}_bajas_musa/{docId} { allow read, write: if request.auth != null; }`,
    `match /${sedeId}_avisos/{docId} { allow read, write: if request.auth != null; }`,
    `match /${sedeId}_propuestas/{docId} { allow read, write: if request.auth != null; }`,
    `match /${sedeId}_chats/{docId} { allow read, write: if request.auth != null; }`,
    `match /${sedeId}_chats/{chatId}/messages/{messageId} { allow read, write: if request.auth != null; }`
  ].join("\n");
}

async function generarYDescargarZipSede({
  slug, nombre, ciudad, estado, tema, lema, resumen,
  correoMaster, subdominio, sedeId, periodoTipo,
  tieneJefatura, jefaturaNombre, carreras
}) {
  if (typeof JSZip === "undefined") throw new Error("No se cargó JSZip.");
  const zip = new JSZip();

  const esAzul = tema === "azul";
  const accentHex = esAzul ? "#1b365d" : "#4a145c";
  const softHex = esAzul ? "#ebf3ff" : "#efe5f5";
  const highlightHex = esAzul ? "#a8c5eb" : "#df9ef0";
  const maxPeriodo = periodoTipo === "cuatrimestre" ? 12 : (periodoTipo === "trimestre" ? 15 : (periodoTipo === "semestre" ? 10 : 0));

  const configFileContent = `export const firebaseConfig = ${JSON.stringify(firebaseConfig, null, 2)};

export const ORG_CONFIG = {
  sedeId: "${sedeId}",
  sedeSlug: "${slug}",
  sedeNombre: "${nombre.replace(/"/g, '\\"')}",
  masterEmail: "${correoMaster}",
  credentialsApiUrl: "${CREDENTIALS_API_URL}",
  mailApiUrl: "${MAIL_API_URL}",
  modeloAcademico: {
    periodoTipo: "${periodoTipo}",
    maxPeriodos: ${maxPeriodo},
    tieneJefatura: ${Boolean(tieneJefatura)},
    jefaturaNombre: "${(jefaturaNombre || "Jefatura de Grupos Estudiantiles").replace(/"/g, '\\"')}",
    carreras: ${JSON.stringify(carreras)}
  },
  cols: {
    sitio: "${sedeId}_sitio",
    eventos: "${sedeId}_eventos",
    registrosEventos: "${sedeId}_registros_eventos",
    usuarios: "${sedeId}_usuarios",
    nuevosMiembros: "${sedeId}_nuevos_miembros",
    solicitudesPassword: "${sedeId}_solicitudes_password",
    bajas: "${sedeId}_bajas_musa",
    avisos: "${sedeId}_avisos",
    propuestas: "${sedeId}_propuestas",
    chats: "${sedeId}_chats"
  }
};
`;

  const datosJsonContent = JSON.stringify({
    portada: { nombre: "Bienvenidos", lemaParte1: lema.toUpperCase(), lemaParte2: ciudad.toUpperCase(), subtitulo: `${estado} · ${nombre}`, bannerDerecho: `CONOCE A ${nombre.toUpperCase()} · ${ciudad.toUpperCase()}`, logo: "/img/logo_musa.png", fotoPortada: "/img/ejes_musa.png" },
    identidad: { quienesTitulo: "¿QUIÉNES SOMOS?", quienesTexto: resumen, enfermeriaTitulo: "LIDERAZGO DESDE EL CUIDADO", enfermeriaSubtitulo: "EL NÚCLEO DE ENFERMERÍA", enfermeriaTexto1: "La fundación, dirección y liderazgo están a cargo de estudiantes de Enfermería en un equipo multidisciplinario.", enfermeriaTexto2: "Cada intervención creativa se fundamenta en el cuidado holístico y el bienestar comunitario:", enfermeriaPuntos: ["Entendemos el entorno clínico y comunitario,", "respetamos los protocolos institucionales y", "priorizamos la seguridad y el confort de las personas."] },
    ejes: { intro: "Diseñamos y ejecutamos proyectos donde el arte se convierte en una herramienta terapéutica y educativa:", lista: [{ titulo: "INTERVENCIONES CREATIVAS", subtitulo: "Arteterapia", descripcion: "Fomentamos la expresión emocional, la introspección y la reducción del estrés." }, { titulo: "EDUCACIÓN PARA LA SALUD", subtitulo: "Promoción y prevención", descripcion: "Transformamos la prevención y el autocuidado en experiencias didácticas." }, { titulo: "BRIGADAS DE ARTETERAPIA", subtitulo: "Acompañamiento comunitario", descripcion: "Llevamos intervenciones breves de arte, música y ludoterapia a espacios comunitarios." }] },
    conviccion: { frasePrincipal: "CREEMOS QUE EL ARTE Y EL CUIDADO SON HERRAMIENTAS TRANSFORMADORAS.", pilares: [{ titulo: "ACOMPAÑAMIENTO EMPÁTICO", descripcion: "Soporte emocional y educativo adaptado a cada comunidad." }, { titulo: "ENTORNOS POSITIVOS", descripcion: "Espacios cercanos que favorecen el bienestar y la calidad de vida." }, { titulo: "RIGOR Y ADAPTABILIDAD", descripcion: "Respeto absoluto a las normas y protocolos de cada institución." }], fraseCierreHtml: "SOMOS EL PUENTE ENTRE EL <span>SERVICIO</span> Y LA <span>CALIDEZ.</span>" },
    blog: [],
    contacto: { textoFooter: `${nombre} · ${estado} · ${ciudad} · Contacto: ${correoMaster}`, instagramUrl: "https://instagram.com/somosmusa.mx", instagramHandle: "@somosmusa.mx" }
  }, null, 2);

  const indexHtmlContent = [
    `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>${nombre} | Red Nacional MUSA</title>`,
    `<link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;600;700;800;900&display=swap" rel="stylesheet"><style>`,
    `:root { --sede-accent: ${accentHex}; --sede-soft: ${softHex}; --sede-hi: ${highlightHex}; --cream: #fcfbf5; --text: #1f1627; }`,
    `* { box-sizing: border-box; margin: 0; padding: 0; } body { font-family: 'Inter', sans-serif; background: var(--cream); color: var(--text); line-height: 1.6; overflow-x: hidden; }`,
    `.topbar { background: #ffffff; border-bottom: 2px solid var(--sede-hi); padding: 0.85rem 1.25rem; display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; }`,
    `.brand { font-family: 'Anton', sans-serif; font-size: 1.35rem; color: var(--sede-accent); text-decoration: none; letter-spacing: 0.03em; }`,
    `.nav-group { display: flex; gap: 0.5rem; flex-wrap: wrap; justify-content: center; }`,
    `.btn { background: var(--sede-accent); color: #ffffff; border: 2px solid var(--sede-accent); padding: 0.5rem 1.2rem; border-radius: 999px; font-weight: 800; font-size: 0.84rem; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; min-height: 44px; }`,
    `.btn.outline { background: transparent; color: var(--sede-accent); }`,
    `.hero { max-width: 920px; margin: 2rem auto; padding: 2rem 1.5rem; background: #ffffff; border: 2px solid var(--sede-hi); border-radius: 24px; text-align: center; }`,
    `.hero h1 { font-family: 'Anton', sans-serif; font-size: clamp(2rem, 5vw, 3rem); color: var(--sede-accent); text-transform: uppercase; margin-bottom: 0.6rem; }`,
    `.hero p { color: #4b3f54; max-width: 680px; margin: 0 auto 1.25rem; }`,
    `footer { text-align: center; padding: 2rem 1rem; font-size: 0.85rem; color: var(--sede-accent); font-weight: 700; }`,
    `@media (max-width: 780px) { .topbar { flex-direction: column; align-items: center; justify-content: center; } .nav-group { width: 100%; justify-content: center; } .hero { margin: 1rem 0.75rem; padding: 1.5rem 1rem; border-radius: 18px; } }`,
    `</style></head><body>`,
    `<header class="topbar"><a href="index.html" class="brand">${nombre.toUpperCase()}</a><div class="nav-group"><a href="actividades.html" class="btn outline">Actividades</a><a href="admin.html" class="btn">Portal Sede</a><a href="https://somosmusa.com.mx" class="btn outline">Red Nacional</a></div></header>`,
    `<main class="hero"><h1 id="sede-hero-title">${nombre}</h1><p id="sede-hero-sub">${estado} · ${ciudad}</p><p id="sede-hero-desc">${resumen}</p><div class="nav-group"><a href="actividades.html" class="btn">Ver Próximas Actividades</a><a href="admin.html" class="btn outline">Acceso Miembros y Líderes</a></div></main>`,
    `<footer>${nombre} · ${ciudad} · <a href="mailto:${correoMaster}" style="color:inherit;">${correoMaster}</a></footer>`,
    `<script type="module">import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"; import { getFirestore, doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"; import { firebaseConfig, ORG_CONFIG } from "./config.js"; const db = getFirestore(initializeApp(firebaseConfig)); getDoc(doc(db, ORG_CONFIG.cols.sitio, "contenido")).then(s => { if (!s.exists()) return; const d = s.data(); if (d.portada?.lemaParte1) document.getElementById("sede-hero-title").textContent = d.portada.lemaParte1; if (d.portada?.subtitulo) document.getElementById("sede-hero-sub").textContent = d.portada.subtitulo; if (d.identidad?.quienesTexto) document.getElementById("sede-hero-desc").textContent = d.identidad.quienesTexto; }).catch(() => {});<\/script></body></html>`
  ].join("\n");

  const actsJsAdapted = `import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, collection, getDocs } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ORG_CONFIG } from "./config.js";
const db = getFirestore(initializeApp(firebaseConfig));
async function cargarActividadesSede() {
  const box = document.getElementById("activities-list");
  try {
    const snap = await getDocs(collection(db, ORG_CONFIG.cols.eventos));
    const items = []; snap.forEach(d => items.push({ id: d.id, ...d.data() }));
    items.sort((a, b) => (a.fechaOrden || "9999").localeCompare(b.fechaOrden || "9999"));
    box.innerHTML = items.length ? items.map(ev => \`<article style="background:#fff; border:2px solid ${accentHex}; border-radius:18px; padding:1.25rem; margin-bottom:1rem;"><h3 style="color:${accentHex}; font-size:1.2rem; margin-bottom:0.35rem;">\${ev.titulo || "Evento"}</h3><p style="font-size:0.86rem; color:#4b3f54; margin-bottom:0.5rem;">\${ev.fecha || ""} · \${ev.hora || ""} · \${ev.lugar || ""}</p><p style="font-size:0.92rem; margin-bottom:0.85rem;">\${ev.descripcionRapida || ""}</p><a href="evento.html?id=\${encodeURIComponent(ev.id)}" style="background:${accentHex}; color:#fff; padding:0.45rem 1.1rem; border-radius:999px; text-decoration:none; font-weight:700; font-size:0.84rem;">Ver y registrarme</a></article>\`).join("") : "<p>Por el momento no hay actividades programadas en esta sede.</p>";
  } catch (e) { box.innerHTML = "<p>Error al cargar actividades.</p>"; }
}
cargarActividadesSede();`;

  const actsHtmlAdapted = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Actividades | ${nombre}</title><link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet"><style>*{box-sizing:border-box;}body{font-family:'Inter',sans-serif;background:#fcfbf5;color:#1f1627;padding:clamp(0.75rem,4vw,1.5rem);max-width:860px;width:100%;margin:0 auto;line-height:1.6;}.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:1.5rem;flex-wrap:wrap;gap:0.75rem;}h1{font-family:'Anton',sans-serif;color:${accentHex};text-transform:uppercase;font-size:clamp(1.7rem,6vw,2.4rem);}a.nav{color:${accentHex};font-weight:800;text-decoration:none;min-height:44px;display:inline-flex;align-items:center;}</style></head><body><div class="top"><h1>ACTIVIDADES · ${nombre}</h1><div style="display:flex;gap:1rem;"><a href="index.html" class="nav">Inicio</a><a href="admin.html" class="nav">Portal Sede</a></div></div><div id="activities-list">Cargando actividades...</div><script type="module" src="./actividades.js"></script></body></html>`;

  const eventoJsAdapted = `import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, doc, getDoc, updateDoc, collection, addDoc, increment } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ORG_CONFIG } from "./config.js";
const db = getFirestore(initializeApp(firebaseConfig));
const eventId = new URLSearchParams(window.location.search).get("id") || "";
let currentEv = null;
function poblarCamposAcademicos() {
  const mod = ORG_CONFIG.modeloAcademico || {}, progSel = document.getElementById("r-prog"), semSel = document.getElementById("r-sem"), carreras = Array.isArray(mod.carreras) ? mod.carreras : [];
  if (progSel) progSel.innerHTML = carreras.length ? carreras.map(c => \`<option value="\${c}">\${c}</option>\`).join("") + \`<option value="Otro">Otro / Comunidad</option>\` : \`<option value="Comunidad General">Comunidad General</option><option value="Otro">Otro</option>\`;
  if (semSel) {
    if (mod.periodoTipo === "ninguno" || !mod.maxPeriodos) semSel.innerHTML = \`<option value="N/A">No aplica</option>\`;
    else { const lbl = mod.periodoTipo === "cuatrimestre" ? "Cuatrimestre" : (mod.periodoTipo === "trimestre" ? "Trimestre" : "Semestre"); let opts = ""; for (let i = 1; i <= mod.maxPeriodos; i++) opts += \`<option value="\${i}">\${lbl} \${i}</option>\`; semSel.innerHTML = opts; }
  }
}
async function initEvento() {
  poblarCamposAcademicos();
  const box = document.getElementById("ev-box"); if (!eventId) { box.innerHTML = "<p>Evento no especificado.</p>"; return; }
  const snap = await getDoc(doc(db, ORG_CONFIG.cols.eventos, eventId)); if (!snap.exists()) { box.innerHTML = "<p>Evento no encontrado.</p>"; return; }
  currentEv = snap.data(); document.getElementById("ev-title").textContent = currentEv.titulo || "Evento";
  document.getElementById("ev-meta").textContent = \`\${currentEv.fecha || ""} · \${currentEv.hora || ""} · \${currentEv.lugar || ""}\`;
  document.getElementById("ev-desc").textContent = currentEv.infoCompleta || currentEv.descripcionRapida || "";
  document.getElementById("reg-wrap").style.display = "block";
}
document.getElementById("reg-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nombre = document.getElementById("r-nombre").value.trim(), correo = document.getElementById("r-correo").value.trim(), matricula = document.getElementById("r-mat").value.trim(), programa = document.getElementById("r-prog")?.value || "", periodo = document.getElementById("r-sem")?.value || "";
  const refDoc = await addDoc(collection(db, ORG_CONFIG.cols.registrosEventos), { eventoId, eventoTitulo: currentEv?.titulo || "", nombre, correo, matricula, programa, periodo, asistio: false, registradoEn: Date.now() });
  await updateDoc(doc(db, ORG_CONFIG.cols.eventos, eventId), { inscritosCount: increment(1) }).catch(() => {});
  fetch(ORG_CONFIG.mailApiUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nombre, correo, remitenteSede: ORG_CONFIG.masterEmail, sedeNombre: ORG_CONFIG.sedeNombre, eventoTitulo: currentEv?.titulo || "", registroId: refDoc.id }) }).catch(() => {});
  document.getElementById("r-status").textContent = "¡Registro confirmado!"; e.target.reset();
});
initEvento();`;

  const eventoHtmlAdapted = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Evento | ${nombre}</title><link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet"><style>*{box-sizing:border-box;}body{font-family:'Inter',sans-serif;background:#fcfbf5;color:#1f1627;padding:clamp(0.75rem,4vw,1.5rem);max-width:720px;width:100%;margin:0 auto;line-height:1.6;}.card{background:#fff;border:2px solid ${accentHex};border-radius:20px;padding:clamp(1rem,5vw,1.5rem);margin-bottom:1.25rem;}h1{font-family:'Anton',sans-serif;color:${accentHex};text-transform:uppercase;margin-bottom:0.4rem;}input,select{width:100%;min-height:44px;padding:0.65rem;margin-bottom:0.85rem;border:1.5px solid ${accentHex};border-radius:10px;font-size:16px;background:#fcfbf5;}button{background:${accentHex};color:#fff;border:none;min-height:44px;padding:0.7rem 1.4rem;border-radius:999px;font-weight:800;cursor:pointer;}</style></head><body><div style="margin-bottom:1rem;"><a href="actividades.html" style="color:${accentHex};font-weight:800;text-decoration:none;">← Volver a actividades</a></div><div class="card" id="ev-box"><h1 id="ev-title">Cargando...</h1><p id="ev-meta" style="font-size:0.86rem;color:#4b3f54;margin-bottom:0.85rem;"></p><p id="ev-desc" style="white-space:pre-wrap;"></p></div><div class="card" id="reg-wrap" style="display:none;"><h2 style="color:${accentHex};margin-bottom:0.85rem;">Registro al evento</h2><form id="reg-form"><input type="text" id="r-nombre" required placeholder="Nombre completo" /><input type="email" id="r-correo" required placeholder="Correo electrónico" /><input type="text" id="r-mat" required placeholder="Matrícula / Identificador" /><select id="r-prog"></select><select id="r-sem"></select><button type="submit">Confirmar registro</button><p id="r-status" style="margin-top:0.75rem;font-weight:700;color:#067647;"></p></form></div><script type="module" src="./evento.js"></script></body></html>`;

  const adminHtmlSede = [
    `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Portal Local | ${nombre}</title>`,
    `<link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;600;700;800;900&display=swap" rel="stylesheet"><style>`,
    `* { box-sizing: border-box; } body { font-family: 'Inter', sans-serif; background: #fcfbf5; color: #1f1627; padding: clamp(0.75rem, 4vw, 1.5rem); max-width: 920px; width: 100%; margin: 0 auto; line-height: 1.6; overflow-x: hidden; }`,
    `.top { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; border-bottom: 2px solid ${accentHex}; padding-bottom: 0.85rem; margin-bottom: 1.5rem; }`,
    `h1 { font-family: 'Anton', sans-serif; color: ${accentHex}; text-transform: uppercase; font-size: 1.6rem; }`,
    `.card { background: #fff; border: 2px solid ${accentHex}; border-radius: 18px; padding: 1.35rem; margin-bottom: 1.25rem; }`,
    `label { display: block; font-size: 0.84rem; font-weight: 700; color: ${accentHex}; margin-bottom: 0.3rem; }`,
    `input, select, textarea { width: 100%; padding: 0.65rem 0.85rem; border: 1.5px solid ${accentHex}; border-radius: 10px; font-size: 16px; background: #fcfbf5; margin-bottom: 0.85rem; }`,
    `.btn { background: ${accentHex}; color: #fff; border: none; min-height: 44px; padding: 0.6rem 1.3rem; border-radius: 999px; font-weight: 800; cursor: pointer; font-size: 0.86rem; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; }`,
    `.btn.outline { background: transparent; color: ${accentHex}; border: 2px solid ${accentHex}; }`,
    `.aviso-card { position: relative; border: 1.5px solid ${accentHex}; border-radius: 24px; padding: 1.25rem 1.15rem 1rem; background: ${softHex}; margin-top: 1.4rem; margin-bottom: 1.4rem; }`,
    `.aviso-badge { position: absolute; top: -14px; right: 18px; padding: 0.25rem 1.2rem; border-radius: 999px; font-weight: 900; font-size: 0.76rem; border: 1.5px solid ${accentHex}; background: #5395d8; color: #121212; text-transform: uppercase; }`,
    `.aviso-inner { background: #fff; border: 1.2px solid ${accentHex}; border-radius: 18px; padding: 0.95rem 1rem; margin: 0.6rem 0; }`,
    `.comment-box { background: #fff; border: 1px solid ${accentHex}; border-radius: 16px; padding: 0.55rem 0.85rem; margin-bottom: 0.45rem; font-size: 0.85rem; }`,
    `.comment-form { display: flex; gap: 0.5rem; margin-top: 0.5rem; } .comment-form input { margin-bottom: 0; border-radius: 999px; }`,
    `</style></head><body>`,
    `<div id="login-box" class="card" style="max-width:420px; margin:3rem auto;"><h1>PORTAL ${nombre.toUpperCase()}</h1><p style="font-size:0.88rem; color:#4b3f54; margin-bottom:1rem;">Acceso para coordinación y miembros de ${nombre}.</p><form id="login-form"><label>Correo</label><input type="email" id="l-email" required /><label>Contraseña</label><input type="password" id="l-pass" required /><button type="submit" class="btn" style="width:100%;">Iniciar sesión</button><p id="l-status" style="margin-top:0.65rem; font-weight:700; color:#b42318;"></p></form></div>`,
    `<div id="panel-box" style="display:none;"><div class="top"><div><h1>INICIO · ${nombre.toUpperCase()}</h1><small id="sede-meta-lbl" style="font-weight:700; color:#4b3f54;"></small></div><div style="display:flex; gap:0.5rem; flex-wrap:wrap;"><a href="index.html" class="btn outline">Sitio</a><a href="actividades.html" class="btn outline">Actividades</a><button type="button" class="btn outline" id="logout-btn">Salir</button></div></div>`,
    `<div class="card"><h2 style="color:${accentHex}; margin-bottom:0.5rem;">Avisos de Red Nacional MUSA</h2><div id="nac-av-list">Cargando avisos nacionales...</div></div>`,
    `<div class="card"><h2 style="color:${accentHex}; margin-bottom:0.75rem;">Publicar Aviso Local</h2><form id="av-form"><label>Título</label><input type="text" id="av-tit" required /><label>Mensaje</label><textarea id="av-txt" rows="2" required></textarea><button type="submit" class="btn">Publicar aviso</button><span id="av-st" style="margin-left:0.6rem; font-weight:700; color:#067647;"></span></form><div id="av-list" style="margin-top:1rem;"></div></div>`,
    `<div class="card"><h2 style="color:${accentHex}; margin-bottom:0.75rem;">Nueva Actividad Local</h2><form id="ev-form"><label>Título del evento</label><input type="text" id="ev-tit" required /><label>Fecha visible</label><input type="text" id="ev-fec" required placeholder="Ej. 20 de diciembre" /><label>Hora y lugar</label><input type="text" id="ev-lug" required placeholder="Ej. 17:00 hrs · Auditorio" /><label>Descripción</label><textarea id="ev-desc" rows="2" required></textarea><button type="submit" class="btn">Publicar actividad</button><span id="ev-st" style="margin-left:0.6rem; font-weight:700; color:#067647;"></span></form><div id="ev-list" style="margin-top:1rem;"></div></div>`,
    `<div class="card" id="cfg-academica-card" style="display:none;"><h2 style="color:${accentHex}; margin-bottom:0.5rem;">Configuración Académica</h2><form id="cfg-acad-form"><label>Periodicidad</label><select id="cfg-per"><option value="semestre">Semestral</option><option value="cuatrimestre">Cuatrimestral</option><option value="trimestre">Trimestral</option><option value="ninguno">Sin periodo académico</option></select><label>Área de aprobación local</label><input type="text" id="cfg-jef-nom" /><label style="display:inline-flex; align-items:center; gap:0.4rem; cursor:pointer;"><input type="checkbox" id="cfg-jef-act" style="width:auto; margin:0;" /> Activar paso de área de aprobación local</label><label style="margin-top:0.75rem;">Carreras (una por línea)</label><textarea id="cfg-car" rows="4"></textarea><button type="submit" class="btn">Guardar configuración</button><span id="cfg-st" style="margin-left:0.6rem; font-weight:700; color:#067647;"></span></form></div></div>`,
    `<script type="module">`,
    `import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";`,
    `import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";`,
    `import { getFirestore, collection, getDocs, addDoc, doc, setDoc, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";`,
    `import { firebaseConfig, ORG_CONFIG } from "./config.js";`,
    `const app = initializeApp(firebaseConfig); const auth = getAuth(app); const db = getFirestore(app); let modelo = { ...ORG_CONFIG.modeloAcademico }; let curEmail = "";`,
    `document.getElementById("login-form").addEventListener("submit", async (e) => { e.preventDefault(); try { await signInWithEmailAndPassword(auth, document.getElementById("l-email").value.trim(), document.getElementById("l-pass").value); } catch (err) { document.getElementById("l-status").textContent = "Credenciales inválidas."; } });`,
    `document.getElementById("logout-btn").addEventListener("click", () => signOut(auth));`,
    `onAuthStateChanged(auth, async (u) => { document.getElementById("login-box").style.display = u ? "none" : "block"; document.getElementById("panel-box").style.display = u ? "block" : "none"; if (!u) return; curEmail = (u.email || "").toLowerCase(); const esMaster = curEmail === ORG_CONFIG.masterEmail.toLowerCase(); document.getElementById("cfg-academica-card").style.display = esMaster ? "block" : "none"; const cfgSnap = await getDoc(doc(db, ORG_CONFIG.cols.sitio, "modelo_academico")).catch(() => null); if (cfgSnap && cfgSnap.exists()) modelo = { ...modelo, ...cfgSnap.data() }; document.getElementById("sede-meta-lbl").textContent = \`Periodo: \${modelo.periodoTipo} · \${modelo.tieneJefatura ? modelo.jefaturaNombre : "Flujo directo"}\`; document.getElementById("cfg-per").value = modelo.periodoTipo || "semestre"; document.getElementById("cfg-jef-nom").value = modelo.jefaturaNombre || ""; document.getElementById("cfg-jef-act").checked = Boolean(modelo.tieneJefatura); document.getElementById("cfg-car").value = (modelo.carreras || []).join("\\n"); cargarAvisosNacionales(esMaster); cargarListas(); });`,
    `window.comentarNac = async (e, id) => { e.preventDefault(); const inp = e.target.querySelector("input"); const txt = inp.value.trim(); if (!txt) return; const ref = doc(db, "nacional_avisos", id); const s = await getDoc(ref); if (!s.exists()) return; const arr = Array.isArray(s.data().comentarios) ? [...s.data().comentarios] : []; arr.push({ autor: curEmail.split("@")[0], correo: curEmail, sede: ORG_CONFIG.sedeNombre, texto: txt, respuestas: [], creadoEn: Date.now() }); await updateDoc(ref, { comentarios: arr }); inp.value = ""; cargarAvisosNacionales(curEmail === ORG_CONFIG.masterEmail.toLowerCase()); };`,
    `async function cargarAvisosNacionales(esMaster) { const box = document.getElementById("nac-av-list"); const snap = await getDocs(collection(db, "nacional_avisos")).catch(() => null); if (!snap) return; const arr = []; snap.forEach(d => arr.push({ id: d.id, ...d.data() })); arr.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0)); const filtrados = arr.filter(a => { const aud = a.audiencia || "ambos"; if (aud === "ambos") return true; if (aud === "lideres") return esMaster; return !esMaster; }); box.innerHTML = filtrados.length ? filtrados.map(a => \`<div class="aviso-card"><span class="aviso-badge">\${a.prioridad === "importante" ? "IMPORTANTE" : "RED NACIONAL"}</span><h3 style="font-weight:900;">\${a.titulo}</h3><div class="aviso-inner"><p style="white-space:pre-wrap;">\${a.texto}</p></div><div>\${(a.comentarios || []).map(c => \`<div class="comment-box"><strong>\${c.autor}</strong>: \${c.texto}</div>\`).join("")}<form class="comment-form" onsubmit="comentarNac(event, '\${a.id}')"><input type="text" required placeholder="Responder o comentar..." /><button type="submit" class="btn">Enviar</button></form></div></div>\`).join("") : "<p style=\\"font-size:0.86rem; color:#4b3f54;\\">Sin avisos nacionales.</p>"; }`,
    `async function cargarListas() { const avSnap = await getDocs(collection(db, ORG_CONFIG.cols.avisos)); const avs = []; avSnap.forEach(d => avs.push(d.data())); document.getElementById("av-list").innerHTML = avs.map(a => \`<div class="aviso-card"><span class="aviso-badge">AVISO</span><h3 style="font-weight:900;">\${a.titulo}</h3><div class="aviso-inner"><p>\${a.texto}</p></div></div>\`).join(""); const evSnap = await getDocs(collection(db, ORG_CONFIG.cols.eventos)); const evs = []; evSnap.forEach(d => evs.push(d.data())); document.getElementById("ev-list").innerHTML = evs.map(ev => \`<div class="comment-box"><strong>\${ev.titulo}</strong> · <small>\${ev.fecha} · \${ev.lugar}</small><p style="font-size:0.88rem;">\${ev.descripcionRapida || ""}</p></div>\`).join(""); }`,
    `document.getElementById("av-form").addEventListener("submit", async (e) => { e.preventDefault(); await addDoc(collection(db, ORG_CONFIG.cols.avisos), { titulo: document.getElementById("av-tit").value.trim(), texto: document.getElementById("av-txt").value.trim(), creadoEn: Date.now() }); e.target.reset(); document.getElementById("av-st").textContent = "Publicado."; cargarListas(); });`,
    `document.getElementById("ev-form").addEventListener("submit", async (e) => { e.preventDefault(); await addDoc(collection(db, ORG_CONFIG.cols.eventos), { titulo: document.getElementById("ev-tit").value.trim(), fecha: document.getElementById("ev-fec").value.trim(), lugar: document.getElementById("ev-lug").value.trim(), descripcionRapida: document.getElementById("ev-desc").value.trim(), infoCompleta: document.getElementById("ev-desc").value.trim(), creadoEn: Date.now() }); e.target.reset(); document.getElementById("ev-st").textContent = "Actividad publicada."; cargarListas(); });`,
    `document.getElementById("cfg-acad-form").addEventListener("submit", async (e) => { e.preventDefault(); modelo = { periodoTipo: document.getElementById("cfg-per").value, tieneJefatura: document.getElementById("cfg-jef-act").checked, jefaturaNombre: document.getElementById("cfg-jef-nom").value.trim(), carreras: document.getElementById("cfg-car").value.split("\\n").map(x => x.trim()).filter(Boolean) }; await setDoc(doc(db, ORG_CONFIG.cols.sitio, "modelo_academico"), modelo, { merge: true }); document.getElementById("cfg-st").textContent = "Guardado."; });`,
    `<\/script></body></html>`
  ].join("\n");

  zip.file("config.js", configFileContent);
  zip.file("datos.json", datosJsonContent);
  zip.file("index.html", indexHtmlContent);
  zip.file("actividades.html", actsHtmlAdapted);
  zip.file("actividades.js", actsJsAdapted);
  zip.file("evento.html", eventoHtmlAdapted);
  zip.file("evento.js", eventoJsAdapted);
  zip.file("admin.html", adminHtmlSede);
  zip.file("REGLAS_FIRESTORE_SEDE.txt", construirReglasSedeTexto(sedeId));
  zip.file("LEEME_SEDE.txt", [`Sede: ${nombre}`, `Tipo: ${estado}`, `Ciudad: ${ciudad}`, `Subdominio: ${subdominio}`, `Correo Master: ${correoMaster}`, `SedeID Firestore: ${sedeId}`, `Periodo: ${periodoTipo}`, `Jefatura activa: ${tieneJefatura ? "Si (" + jefaturaNombre + ")" : "No"}`, `Carreras: ${carreras.join(", ") || "Ninguna / Abierta"}`].join("\n"));

  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `paquete-musa-${slug}.zip`; a.click();
  URL.revokeObjectURL(url);
}

document.getElementById("alta-sede-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("sede-status"), btn = document.getElementById("sede-submit-btn"), slug = normalizarSlug(slugInputEl.value);
  if (!slug) { st.textContent = "Ingresa un identificador válido."; st.className = "status-msg err"; return; }
  btn.disabled = true; st.textContent = "Registrando sede y generando paquete .zip..."; st.className = "status-msg";

  const nombre = document.getElementById("sede-nombre").value.trim(), ciudad = document.getElementById("sede-ciudad").value.trim(), estado = document.getElementById("sede-estado").value;
  const tema = document.getElementById("sede-tema").value, lema = document.getElementById("sede-lema").value.trim(), periodoTipo = document.getElementById("sede-periodo").value;
  const tieneJefatura = document.getElementById("sede-tiene-jefatura").checked, jefaturaNombre = document.getElementById("sede-jefatura-nombre").value.trim();
  const carreras = document.getElementById("sede-carreras").value.split("\n").map(x => x.trim()).filter(Boolean), resumen = document.getElementById("sede-resumen").value.trim();
  const subdominio = `${slug}.somosmusa.com.mx`, correoMaster = `${slug}@somosmusa.com.mx`, sedeId = `sede_${slug.replace(/-/g, "_")}`;

  try {
    await addDoc(collection(db, "capitulos"), {
      nombre, slug, sedeId, correoMaster, ubicacion: ciudad, subdominio, url: `https://${subdominio}`, estado, tema, lema, resumen,
      modeloAcademico: { periodoTipo, tieneJefatura, jefaturaNombre, carreras }, creadoEn: Date.now()
    });
    sedesCredencialesConfig[nombre] = { etiqueta: estado.replace(" Activo", ""), tema, lema };
    await setDoc(doc(db, "nacional_sitio", "credenciales_sedes"), { sedes: sedesCredencialesConfig }, { merge: true }).catch(() => {});
    await generarYDescargarZipSede({ slug, nombre, ciudad, estado, tema, lema, resumen, correoMaster, subdominio, sedeId, periodoTipo, tieneJefatura, jefaturaNombre, carreras });
    cargarActividadesRed(); cerrarModal("alta-sede-modal");
    st.textContent = `¡Listo! Sede registrada y paquete-musa-${slug}.zip descargado.`; st.className = "status-msg ok";
  } catch (err) { st.textContent = `Error al procesar sede: ${err.message}`; st.className = "status-msg err"; }
  finally { btn.disabled = false; }
});

async function cargarSolicitudesColab() {
  const box = document.getElementById("solicitudes-colab-list");
  try {
    const snap = await getDocs(collection(db, "solicitudes_colaboracion"));
    const items = []; snap.forEach(d => items.push({ id: d.id, ...d.data() }));
    items.sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));
    box.innerHTML = items.length ? items.map(s => `
      <div class="feed-card">
        <span class="pill-tag ${s.estado === "asignada" ? "ok" : "warn"}">${s.estado === "asignada" ? "Asignada a: " + escHtml(s.capituloAsignado) : "Disponible"}</span>
        <span class="pill-tag chapter">${escHtml(s.ciudad || "Sin ciudad")}</span>
        <h3>${escHtml(s.institucion)} (${escHtml(s.modalidad)})</h3>
        <div class="feed-meta">Contacto: ${escHtml(s.nombre)} · ${escHtml(s.correo)} · ${escHtml(s.telefono)}</div>
        <p style="font-size:0.88rem; margin-bottom:0.75rem;">${escHtml(s.mensaje)}</p>
        ${s.estado !== "asignada" ? `<button type="button" class="btn success small" onclick="aceptarSolicitud('${s.id}')">Aceptar para mi sede</button>` : ""}
      </div>`).join("") : `<p style="color:var(--text-muted); font-size:0.9rem;">No hay solicitudes institucionales registradas.</p>`;
  } catch (e) { box.innerHTML = "Error al cargar solicitudes."; }
}

window.aceptarSolicitud = async (id) => {
  if (!confirm(`¿Confirmas aceptar esta solicitud para ${currentUserData.sede}?`)) return;
  try {
    await updateDoc(doc(db, "solicitudes_colaboracion", id), { estado: "asignada", capituloAsignado: `${currentUserData.sede} (${currentUserData.nombre})`, asignadaEn: Date.now() });
    cargarSolicitudesColab();
  } catch (e) { alert("No se pudo actualizar la solicitud."); }
};

async function cargarDatosMaster() {
  try {
    const snap = await getDoc(doc(db, "nacional_sitio", "contenido"));
    if (snap.exists()) {
      const d = snap.data();
      if (d.portada) {
        document.getElementById("cms-lema1").value = d.portada.lemaParte1 || "";
        document.getElementById("cms-lema2").value = d.portada.lemaParte2 || "";
        document.getElementById("cms-subtitulo").value = d.portada.subtitulo || "";
        document.getElementById("cms-banner").value = d.portada.bannerDerecho || "";
      }
      if (d.identidad) document.getElementById("cms-quienes").value = d.identidad.quienesTexto || "";
    }
  } catch (e) {}

  const sedesBox = document.getElementById("master-sedes-sol-list");
  try {
    const sSnap = await getDocs(collection(db, "solicitudes_sedes")), arr = [];
    sSnap.forEach(d => arr.push(d.data()));
    sedesBox.innerHTML = arr.length ? arr.map(x => `<div class="feed-card"><span class="pill-tag">${escHtml(x.tipoSede)}</span> <span class="pill-tag chapter">${escHtml(x.ciudad)}</span><h3>${escHtml(x.institucion)} — ${escHtml(x.nombre)}</h3><div class="feed-meta">${escHtml(x.correo)} · ${escHtml(x.telefono)}</div><p style="font-size:0.86rem;">${escHtml(x.mensaje)}</p></div>`).join("") : `<p style="font-size:0.88rem; color:var(--text-muted);">Sin postulaciones pendientes.</p>`;
  } catch (e) {}

  const ingBox = document.getElementById("master-ingreso-list");
  try {
    const iSnap = await getDocs(collection(db, "solicitudes_ingreso")), arr = [];
    iSnap.forEach(d => arr.push(d.data()));
    ingBox.innerHTML = arr.length ? arr.map(x => `<div class="feed-card"><span class="pill-tag ok">${escHtml(x.modalidad)}</span> <span class="pill-tag chapter">${escHtml(x.ciudad)}</span><h3>${escHtml(x.nombre)}</h3><div class="feed-meta">${escHtml(x.correo)} · ${escHtml(x.whatsapp)} · ${escHtml(x.institucion || "Independiente")}</div></div>`).join("") : `<p style="font-size:0.88rem; color:var(--text-muted);">Sin solicitudes de membresía.</p>`;
  } catch (e) {}
}

document.getElementById("aviso-nacional-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("av-status"), audiencia = document.getElementById("av-audiencia")?.value || "ambos";
  try {
    await addDoc(collection(db, "nacional_avisos"), {
      titulo: document.getElementById("av-titulo").value.trim(),
      prioridad: document.getElementById("av-tipo").value,
      audiencia,
      texto: document.getElementById("av-texto").value.trim(),
      autor: currentUserData?.nombre || "Dirección Nacional MUSA",
      enterados: [],
      comentarios: [],
      creadoEn: Date.now()
    });
    st.textContent = "Aviso publicado."; st.className = "status-msg ok";
    e.target.reset(); cerrarModal("aviso-nac-modal"); cargarMuro();
  } catch (err) { st.textContent = "Error al publicar."; st.className = "status-msg err"; }
});

document.getElementById("cms-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("cms-status");
  try {
    await setDoc(doc(db, "nacional_sitio", "contenido"), {
      portada: {
        lemaParte1: document.getElementById("cms-lema1").value.trim(),
        lemaParte2: document.getElementById("cms-lema2").value.trim(),
        subtitulo: document.getElementById("cms-subtitulo").value.trim(),
        bannerDerecho: document.getElementById("cms-banner").value.trim()
      },
      identidad: { quienesTexto: document.getElementById("cms-quienes").value.trim() }
    }, { merge: true });
    st.textContent = "¡Cambios guardados en somosmusa.com.mx!"; st.className = "status-msg ok";
    cerrarModal("cms-modal");
  } catch (err) { st.textContent = "Error al guardar."; st.className = "status-msg err"; }
});

function actualizarPreviewBlogNac() {
  const src = blogNacImgBase64 || (document.getElementById("bn-img")?.value || "").trim();
  const wrap = document.getElementById("bn-img-prev-wrap"), img = document.getElementById("bn-img-prev");
  if (wrap && img) { img.src = src; wrap.style.display = src ? "block" : "none"; }
}
document.getElementById("bn-img-file")?.addEventListener("change", (e) => leerImagenComprimida(e.target.files[0], 900, 0.8, (d) => { blogNacImgBase64 = d; actualizarPreviewBlogNac(); }));
document.getElementById("bn-img")?.addEventListener("input", actualizarPreviewBlogNac);

document.getElementById("blog-nac-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = document.getElementById("bn-status"), imgFinal = blogNacImgBase64 || document.getElementById("bn-img").value.trim();
  try {
    await addDoc(collection(db, "nacional_blog"), {
      titulo: document.getElementById("bn-titulo").value.trim(),
      fecha: document.getElementById("bn-fecha").value.trim(),
      fechaOrden: new Date().toISOString().slice(0, 10),
      tags: document.getElementById("bn-tags").value.split(",").map(t => t.trim()).filter(Boolean),
      imagen: imgFinal, imagenes: imgFinal ? [imgFinal] : [],
      resumen: document.getElementById("bn-resumen").value.trim(),
      contenido: document.getElementById("bn-contenido").value.trim(),
      creadoEn: Date.now()
    });
    st.textContent = "Publicado en Blog Nacional."; st.className = "status-msg ok";
    blogNacImgBase64 = ""; e.target.reset(); actualizarPreviewBlogNac();
    cerrarModal("blog-nac-modal"); cargarMuro();
  } catch (err) { st.textContent = "Error al publicar."; st.className = "status-msg err"; }
});
