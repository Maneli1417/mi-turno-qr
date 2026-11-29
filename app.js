// ============================================================================
// MI TURNO QR - LÓGICA DE APLICACIÓN (CLIENTE QR + PANEL PRIVADO RESTAURANTE)
// ============================================================================

(function () {
  "use strict";

  // 1. Verificar configuración
  const cfg = window.MI_TURNO_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_URL.includes("TU-PROYECTO")) {
    showAlert("Falta configurar SUPABASE_URL y SUPABASE_ANON_KEY en el archivo config.js.", "error");
    return;
  }

  // Inicializar cliente Supabase únicamente con clave pública (anon)
  const supabaseClient = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  // Estado de la aplicación
  const state = {
    slug: null,
    restaurantPublic: null,
    myTurnToken: null,
    session: null,
    restaurants: [],
    currentRestaurant: null,
    activeTab: "waiting",
    lastSubmitTs: 0
  };

  // Referencias DOM
  const views = {
    landing: document.getElementById("viewLanding"),
    customer: document.getElementById("viewCustomer"),
    login: document.getElementById("viewLogin"),
    dashboard: document.getElementById("viewDashboard")
  };

  const globalAlert = document.getElementById("globalAlert");
  const btnGoOwnerLogin = document.getElementById("btnGoOwnerLogin");
  const btnLogout = document.getElementById("btnLogout");

  // Utilidades de UI
  function showAlert(message, type = "error") {
    globalAlert.textContent = message;
    globalAlert.className = `alert alert-${type}`;
    globalAlert.classList.remove("hidden");
  }

  function clearAlert() {
    globalAlert.classList.add("hidden");
    globalAlert.textContent = "";
  }

  function showView(viewName) {
    Object.keys(views).forEach((key) => {
      views[key].classList.toggle("hidden", key !== viewName);
    });
  }

  function sanitizePhoneForWhatsApp(phone) {
    return String(phone || "").replace(/[^0-9]/g, "");
  }

  function formatTime(isoString) {
    if (!isoString) return "";
    const d = new Date(isoString);
    return d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  }

  // ==========================================================================
  // INICIALIZACIÓN Y ENRUTAMIENTO POR URL
  // ==========================================================================
  async function init() {
    const params = new URLSearchParams(window.location.search);
    const slugParam = params.get("r");
    const modeParam = params.get("panel");

    // Comprobar si hay sesión activa de restaurante
    const { data: sessionData } = await supabaseClient.auth.getSession();
    state.session = sessionData?.session || null;
    updateAuthHeader();

    supabaseClient.auth.onAuthStateChange((_event, session) => {
      state.session = session;
      updateAuthHeader();
    });

    if (modeParam === "1") {
      if (state.session) {
        await loadOwnerDashboard();
      } else {
        showView("login");
      }
      return;
    }

    if (slugParam) {
      state.slug = slugParam.trim().toLowerCase();
      await initCustomerFlow(state.slug);
      return;
    }

    if (state.session) {
      await loadOwnerDashboard();
    } else {
      showView("landing");
    }
  }

  function updateAuthHeader() {
    if (state.session) {
      btnGoOwnerLogin.classList.add("hidden");
      btnLogout.classList.remove("hidden");
    } else {
      btnGoOwnerLogin.classList.remove("hidden");
      btnLogout.classList.add("hidden");
    }
  }

  // ==========================================================================
  // FLUJO 1: CLIENTE QUE ESCANEA EL QR (?r=slug-restaurante)
  // ==========================================================================
  async function initCustomerFlow(slug) {
    clearAlert();
    showView("customer");

    const { data, error } = await supabaseClient.rpc("get_public_restaurant_info", {
      p_slug: slug
    });

    if (error || !data) {
      document.getElementById("custRestaurantName").textContent = "Restaurante no disponible";
      document.getElementById("customerJoinForm").classList.add("hidden");
      showAlert(error?.message || "No se pudo cargar la lista de espera de este restaurante.", "error");
      return;
    }

    state.restaurantPublic = data;
    document.getElementById("custRestaurantName").textContent = data.name;
    document.getElementById("custWaitingSummary").textContent =
      `Grupos esperando actualmente: ${data.waiting_count}`;

    // Comprobar si este navegador ya tiene guardado su token privado de hoy
    const storageKey = `miturno_token_${slug}`;
    const savedToken = localStorage.getItem(storageKey);
    if (savedToken) {
      state.myTurnToken = savedToken;
      await refreshCustomerOwnTicket();
    }
  }

  document.getElementById("customerJoinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAlert();

    // Anti-spam cliente: evitar doble clic rápido (< 4 segundos)
    const now = Date.now();
    if (now - state.lastSubmitTs < 4000) {
      showAlert("Por favor, espera unos segundos antes de enviar de nuevo.", "error");
      return;
    }

    const name = document.getElementById("custName").value.trim();
    const phone = document.getElementById("custPhone").value.trim();
    const partySize = parseInt(document.getElementById("custPartySize").value, 10);
    const honeypot = document.getElementById("websiteUrl").value;

    if (name.length < 2) {
      showAlert("Introduce tu nombre (mínimo 2 letras).", "error");
      return;
    }

    if (!/^\+?[1-9][0-9]{6,15}$/.test(phone.replace(/\s+/g, ""))) {
      showAlert("Introduce un número de móvil válido (ej. +34600123456).", "error");
      return;
    }

    const submitBtn = document.getElementById("btnJoinSubmit");
    submitBtn.disabled = true;
    submitBtn.textContent = "Registrando turno...";
    state.lastSubmitTs = now;

    try {
      const { data, error } = await supabaseClient.rpc("join_waitlist", {
        p_slug: state.slug,
        p_customer_name: name,
        p_customer_phone: phone.replace(/\s+/g, ""),
        p_party_size: partySize,
        p_honeypot: honeypot
      });

      if (error) {
        throw new Error(error.message);
      }

      // Guardar token privado en localStorage para que el cliente solo vea SU turno
      state.myTurnToken = data.public_token;
      localStorage.setItem(`miturno_token_${state.slug}`, data.public_token);

      renderCustomerTicket({
        turn_number: data.turn_number,
        customer_name: data.customer_name,
        party_size: data.party_size,
        status: data.status,
        turns_ahead: null
      });

      await refreshCustomerOwnTicket();
    } catch (err) {
      showAlert(err.message || "Error al añadirte a la lista de espera.", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Añadirme a la lista";
    }
  });

  async function refreshCustomerOwnTicket() {
    if (!state.myTurnToken) return;

    const { data, error } = await supabaseClient.rpc("get_my_turn", {
      p_public_token: state.myTurnToken
    });

    if (error || !data) {
      // Si el turno ya caducó (otro día), limpiar localStorage y mostrar formulario
      localStorage.removeItem(`miturno_token_${state.slug}`);
      state.myTurnToken = null;
      document.getElementById("customerTicketBox").classList.add("hidden");
      document.getElementById("customerJoinForm").classList.remove("hidden");
      return;
    }

    renderCustomerTicket(data);
  }

  function renderCustomerTicket(ticket) {
    document.getElementById("customerJoinForm").classList.add("hidden");
    const box = document.getElementById("customerTicketBox");
    box.classList.remove("hidden");

    document.getElementById("ticketNumber").textContent = `#${ticket.turn_number}`;
    document.getElementById("ticketName").textContent = ticket.customer_name;
    document.getElementById("ticketParty").textContent = `${ticket.party_size} pers.`;

    const badge = document.getElementById("ticketStatusBadge");
    const aheadInfo = document.getElementById("ticketAheadInfo");
    const btnNewTurn = document.getElementById("btnNewTurnAnother");

    if (ticket.status === "waiting") {
      badge.className = "badge badge-waiting";
      badge.textContent = "En espera";
      btnNewTurn.classList.add("hidden");
      if (typeof ticket.turns_ahead === "number") {
        aheadInfo.textContent =
          ticket.turns_ahead === 0
            ? "¡Eres el siguiente! Estate atento a tu WhatsApp."
            : `Tienes ${ticket.turns_ahead} turno(s) delante de ti.`;
      }
    } else if (ticket.status === "seated") {
      badge.className = "badge badge-seated";
      badge.textContent = "¡Mesa asignada!";
      aheadInfo.textContent = "Tu mesa ya está lista. ¡Que aproveche!";
      btnNewTurn.classList.remove("hidden");
    } else {
      badge.className = "badge badge-cancelled";
      badge.textContent = "Turno cancelado";
      aheadInfo.textContent = "Este turno fue cancelado.";
      btnNewTurn.classList.remove("hidden");
    }
  }

  document.getElementById("btnRefreshMyTurn").addEventListener("click", refreshCustomerOwnTicket);

  document.getElementById("btnNewTurnAnother").addEventListener("click", () => {
    localStorage.removeItem(`miturno_token_${state.slug}`);
    state.myTurnToken = null;
    document.getElementById("customerTicketBox").classList.add("hidden");
    document.getElementById("customerJoinForm").reset();
    document.getElementById("customerJoinForm").classList.remove("hidden");
  });

  // ==========================================================================
  // FLUJO 2: AUTENTICACIÓN DEL RESTAURANTE
  // ==========================================================================
  btnGoOwnerLogin.addEventListener("click", () => {
    clearAlert();
    showView("login");
  });

  document.getElementById("btnLandingOwner").addEventListener("click", () => {
    clearAlert();
    if (state.session) {
      loadOwnerDashboard();
    } else {
      showView("login");
    }
  });

  btnLogout.addEventListener("click", async () => {
    await supabaseClient.auth.signOut();
    state.session = null;
    state.restaurants = [];
    state.currentRestaurant = null;
    clearAlert();
    showView("login");
  });

  document.getElementById("ownerLoginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAlert();

    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    const btn = document.getElementById("btnLoginSubmit");

    btn.disabled = true;
    btn.textContent = "Accediendo...";

    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email,
        password
      });

      if (error) throw error;

      state.session = data.session;
      await loadOwnerDashboard();
    } catch (err) {
      showAlert("Credenciales incorrectas o error de conexión: " + err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Iniciar sesión";
    }
  });

  // ==========================================================================
  // FLUJO 3: PANEL PRIVADO DEL RESTAURANTE (MULTI-RESTAURANTE AISLADO POR RLS)
  // ==========================================================================
  async function loadOwnerDashboard() {
    clearAlert();
    showView("dashboard");

    // RLS garantiza que solo se devuelven los restaurantes donde owner_id = auth.uid()
    const { data: restaurants, error } = await supabaseClient
      .from("restaurants")
      .select("*")
      .order("created_at", { ascending: true });

    if (error) {
      showAlert("Error al cargar tus restaurantes: " + error.message, "error");
      return;
    }

    state.restaurants = restaurants || [];

    if (state.restaurants.length === 0) {
      document.getElementById("setupRestaurantBox").classList.remove("hidden");
      document.getElementById("dashboardActiveContent").classList.add("hidden");
      document.getElementById("dashRestaurantTitle").textContent = "Configurar Restaurante";
      return;
    }

    document.getElementById("setupRestaurantBox").classList.add("hidden");
    document.getElementById("dashboardActiveContent").classList.remove("hidden");

    const selector = document.getElementById("restaurantSelector");
    if (state.restaurants.length > 1) {
      selector.innerHTML = "";
      state.restaurants.forEach((r) => {
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.textContent = r.name;
        selector.appendChild(opt);
      });
      selector.classList.remove("hidden");
    } else {
      selector.classList.add("hidden");
    }

    if (!state.currentRestaurant || !state.restaurants.some((r) => r.id === state.currentRestaurant.id)) {
      state.currentRestaurant = state.restaurants[0];
    }
    selector.value = state.currentRestaurant.id;

    renderRestaurantHeader();
    await loadWaitlistForCurrentRestaurant();
  }

  document.getElementById("restaurantSelector").addEventListener("change", async (e) => {
    const selectedId = e.target.value;
    state.currentRestaurant = state.restaurants.find((r) => r.id === selectedId) || null;
    renderRestaurantHeader();
    await loadWaitlistForCurrentRestaurant();
  });

  function renderRestaurantHeader() {
    if (!state.currentRestaurant) return;
    document.getElementById("dashRestaurantTitle").textContent = state.currentRestaurant.name;

    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const qrUrl = `${baseUrl}?r=${encodeURIComponent(state.currentRestaurant.slug)}`;
    document.getElementById("qrExclusiveLink").value = qrUrl;
  }

  document.getElementById("btnCopyQrLink").addEventListener("click", async () => {
    const input = document.getElementById("qrExclusiveLink");
    try {
      await navigator.clipboard.writeText(input.value);
      showAlert("Enlace QR copiado al portapapeles.", "info");
    } catch {
      input.select();
      document.execCommand("copy");
      showAlert("Enlace QR copiado.", "info");
    }
  });

  document.getElementById("createRestaurantForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAlert();

    const name = document.getElementById("newRestName").value.trim();
    const slug = document.getElementById("newRestSlug").value.trim().toLowerCase();
    const whatsapp = document.getElementById("newRestWhatsapp").value.trim().replace(/\s+/g, "");

    const { error } = await supabaseClient.from("restaurants").insert({
      owner_id: state.session.user.id,
      name,
      slug,
      whatsapp_phone: whatsapp
    });

    if (error) {
      showAlert("No se pudo crear el restaurante: " + error.message, "error");
      return;
    }

    await loadOwnerDashboard();
  });

  async function loadWaitlistForCurrentRestaurant() {
    if (!state.currentRestaurant) return;

    const today = new Date().toISOString().split("T")[0];

    // RLS filtra automáticamente para que solo devuelva registros del restaurante del propietario
    const { data: entries, error } = await supabaseClient
      .from("waitlist_entries")
      .select("*")
      .eq("restaurant_id", state.currentRestaurant.id)
      .eq("service_date", today)
      .order("turn_number", { ascending: true });

    if (error) {
      showAlert("Error al consultar la lista de espera: " + error.message, "error");
      return;
    }

    const waiting = (entries || []).filter((item) => item.status === "waiting");
    const history = (entries || []).filter((item) => item.status !== "waiting");

    document.getElementById("countWaiting").textContent = waiting.length;
    document.getElementById("countHistory").textContent = history.length;

    renderWaitingList(waiting);
    renderHistoryList(history);
  }

  function renderWaitingList(items) {
    const container = document.getElementById("tabWaitingList");
    container.innerHTML = "";

    if (items.length === 0) {
      container.innerHTML = `<p class="subtitle">No hay clientes esperando en este momento.</p>`;
      return;
    }

    items.forEach((entry) => {
      const card = document.createElement("div");
      card.className = "turn-item";

      const phoneClean = sanitizePhoneForWhatsApp(entry.customer_phone);
      const waText = encodeURIComponent(
        `Hola ${entry.customer_name}, tu mesa en ${state.currentRestaurant.name} (Turno #${entry.turn_number}) ya está lista. ¡Te esperamos!`
      );
      const waLink = `https://wa.me/${phoneClean}?text=${waText}`;

      card.innerHTML = `
        <div class="turn-header">
          <div style="display:flex; align-items:center; gap:12px;">
            <span class="turn-num-badge">#${entry.turn_number}</span>
            <div>
              <strong>${escapeHtml(entry.customer_name)}</strong>
              <div class="turn-details">${entry.party_size} pers. · Tel: ${escapeHtml(entry.customer_phone)} · ${formatTime(entry.created_at)}</div>
            </div>
          </div>
          ${entry.notified_at ? '<span class="badge badge-seated">Avisado</span>' : ""}
        </div>
        <div class="turn-actions">
          <a href="${waLink}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-sm" data-action="notify" data-id="${entry.id}">
            Avisar por WhatsApp
          </a>
          <button type="button" class="btn btn-success btn-sm" data-action="seated" data-id="${entry.id}">
            Ya tiene mesa
          </button>
          <button type="button" class="btn btn-danger btn-sm" data-action="cancelled" data-id="${entry.id}">
            Cancelar
          </button>
        </div>
      `;

      container.appendChild(card);
    });
  }

  function renderHistoryList(items) {
    const container = document.getElementById("tabHistoryList");
    container.innerHTML = "";

    if (items.length === 0) {
      container.innerHTML = `<p class="subtitle">El historial de hoy está vacío.</p>`;
      return;
    }

    items.forEach((entry) => {
      const card = document.createElement("div");
      card.className = "turn-item";

      const statusBadge =
        entry.status === "seated"
          ? '<span class="badge badge-seated">Con mesa</span>'
          : '<span class="badge badge-cancelled">Cancelado</span>';

      card.innerHTML = `
        <div class="turn-header">
          <div style="display:flex; align-items:center; gap:12px;">
            <span class="turn-num-badge" style="background:#5a6577;">#${entry.turn_number}</span>
            <div>
              <strong>${escapeHtml(entry.customer_name)}</strong> ${statusBadge}
              <div class="turn-details">${entry.party_size} pers. · Tel: ${escapeHtml(entry.customer_phone)}</div>
            </div>
          </div>
        </div>
        <div class="turn-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="recover" data-id="${entry.id}">
            Recuperar turno
          </button>
        </div>
      `;

      container.appendChild(card);
    });
  }

  // Delegación de eventos para acciones sobre turnos
  document.getElementById("viewDashboard").addEventListener("click", async (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;

    const action = target.getAttribute("data-action");
    const entryId = target.getAttribute("data-id");

    if (action === "notify") {
      // Marcar hora de aviso sin bloquear la apertura manual de WhatsApp
      await supabaseClient
        .from("waitlist_entries")
        .update({ notified_at: new Date().toISOString() })
        .eq("id", entryId);
      setTimeout(loadWaitlistForCurrentRestaurant, 600);
      return;
    }

    if (action === "seated") {
      await updateTurnStatus(entryId, "seated");
    } else if (action === "cancelled") {
      await updateTurnStatus(entryId, "cancelled");
    } else if (action === "recover") {
      await updateTurnStatus(entryId, "waiting");
    }
  });

  async function updateTurnStatus(entryId, newStatus) {
    clearAlert();
    const { error } = await supabaseClient
      .from("waitlist_entries")
      .update({ status: newStatus })
      .eq("id", entryId);

    if (error) {
      showAlert("No se pudo actualizar el turno: " + error.message, "error");
      return;
    }

    await loadWaitlistForCurrentRestaurant();
  }

  // Pestañas En espera / Historial
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.getAttribute("data-tab");
      document.getElementById("tabWaitingList").classList.toggle("hidden", tab !== "waiting");
      document.getElementById("tabHistoryList").classList.toggle("hidden", tab !== "history");
    });
  });

  document.getElementById("btnRefreshList").addEventListener("click", loadWaitlistForCurrentRestaurant);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Iniciar aplicación
  init();
})();
