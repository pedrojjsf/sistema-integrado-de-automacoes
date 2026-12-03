/* SIA Console — SPA sem build, falando com a API REST do daemon. */
(() => {
  "use strict";

  const TOKEN_KEY = "sia.token";
  const CHAVE_VISTO = "sia.historico.visto";
  const TERMINAL = new Set(["SUCCESS", "FAILURE", "SKIPPED", "CANCELLED"]);

  /**
   * Tipos do contrato, gerados de openapi.yaml em types/api.d.ts.
   * @typedef {import("@tipos/api").Health} Health
   * @typedef {import("@tipos/api").Plugin} Plugin
   * @typedef {import("@tipos/api").Automation} Automation
   * @typedef {import("@tipos/api").Run} Run
   * @typedef {import("@tipos/api").Schedule} Schedule
   * @typedef {import("@tipos/api").Trigger} Trigger
   * @typedef {import("@tipos/api").RunRequest} RunRequest
   * @typedef {import("@tipos/api").RunAccepted} RunAccepted
   * @typedef {import("@tipos/api").RunWaited} RunWaited
   * @typedef {import("@tipos/api").ScheduleRequest} ScheduleRequest
   * @typedef {import("@tipos/api").WorkflowRunRequest} WorkflowRunRequest
   */

  /**
   * @type {{
   *   token: string,
   *   view: string,
   *   health: Health | null,
   *   timer: number,
   *   panel: null | { plugin: Plugin, frame: HTMLIFrameElement, automation: Automation | null },
   *   historicoRuns: Run[],
   *   historicoFiltro: { busca: string, status: string, periodo: string },
   *   recentFailures: number
   * }}
   */
  const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    view: "painel",
    health: null,
    timer: 0,
    panel: null,
    historicoRuns: [],
    historicoFiltro: { busca: "", status: "TODOS", periodo: "TODOS" },
    recentFailures: 0,
  };
  let authMode = null;
  let autoRefresh = 0;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------------- infra ---------------- */

  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "html") node.innerHTML = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "dataset") Object.assign(node.dataset, value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  /**
   * Chamada HTTP tipada pelo contrato. O `body` é sempre um payload declarado em
   * types/api.d.ts, para o `tsc` conferir os campos de entrada tambem.
   *
   * @template [T=any]
   * @param {string} path
   * @param {{ method?: string, body?: RunRequest | ScheduleRequest | WorkflowRunRequest | object, headers?: Record<string, string> }} [options]
   * @returns {Promise<T>}
   */
  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(path, {
      ...options,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (response.status === 401 || response.status === 403) {
      // auth.mode=none nao tem login: 403 ali e permissao de papel, nao sessao
      if (response.status === 401 && authMode !== "none") {
        state.token = "";
        localStorage.removeItem(TOKEN_KEY);
        showLogin("Sessão expirada. Entre novamente.");
      }
      throw new Error("sem permissão para esta ação");
    }
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error((data && (data.error || data.message)) || `falha HTTP ${response.status}`);
    return data;
  }

  /** @param {RunRequest} payload @returns {Promise<RunAccepted>} */
  const submitRun = (payload) => api("/api/runs", { method: "POST", body: payload });

  /** @param {RunRequest} payload @returns {Promise<RunWaited>} */
  const runAndWait = (payload) => api("/api/runs?wait=true", { method: "POST", body: payload });

  /** @param {ScheduleRequest} payload @returns {Promise<Schedule>} */
  const postSchedule = (payload) => api("/api/schedules", { method: "POST", body: payload });

  /**
   * @param {string} name
   * @param {WorkflowRunRequest} payload
   * @returns {Promise<import("@tipos/api").WorkflowRun>}
   */
  const postWorkflowRun = (name, payload) =>
    api(`/api/workflows/${encodeURIComponent(name)}/runs`, { method: "POST", body: payload });

  function toast(message, kind = "info") {
    const node = $("#toast");
    node.textContent = message;
    node.className = `toast${kind === "error" ? " error" : ""}`;
    node.hidden = false;
    clearTimeout(node._timer);
    node._timer = setTimeout(() => (node.hidden = true), 4200);
  }

  const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR") : "—");

  /* icones em linha (16x16, traco 1.5, cor herdada) */
  const ICONE_PULSO = '<path d="M2 8h3l2-4 3 8 2-4h2"/>';
  const ICONE_PLUGIN = '<path d="M9.5 2.5v2h2.2a1.6 1.6 0 0 1 0 3.2H9.5V10a3.4 3.4 0 0 1-3.4 3.4H4.5v-2h1.6A1.4 1.4 0 0 0 7.5 10V7.7H5.3a1.6 1.6 0 0 1 0-3.2h2.2v-2z"/>';
  const ICONE_CAMADAS = '<path d="M8 2 14 5.2 8 8.4 2 5.2z"/><path d="m2 8.4 6 3.2 6-3.2"/><path d="m2 11.6 6 3.2 6-3.2"/>';
  const ICONE_VERIFICA = '<circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 2 2 3.6-4"/>';
  const ICONE_RELOGIO = '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.4 1.6"/>';
  const ICONE_RAIO = '<path d="M9.5 1.5 5 9h3.2l-1.7 5.5L11 7H7.8z"/>';
  const ICONE_SETA = '<path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/>';

  /** Cria um svg inline a partir do caminho interno. */
  function icone(caminho) {
    const envelope = document.createElement("span");
    envelope.innerHTML =
      "<svg viewBox=\"0 0 16 16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" aria-hidden=\"true\">" +
      caminho +
      "</svg>";
    return /** @type {SVGElement} */ (envelope.firstElementChild);
  }

  /** "há 5 min", "há 3 h", "há 2 d" — para o hero do painel. */
  function tempoAtras(iso) {
    const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (min < 1) return "agora mesmo";
    if (min < 60) return `há ${min} min`;
    const horas = Math.round(min / 60);
    if (horas < 24) return `há ${horas} h`;
    return `há ${Math.round(horas / 24)} d`;
  }
  const shortId = (id) => (id ? `${id.slice(0, 8)}…` : "—");
  const duration = (run) => {
    if (!run.startedAt) return "—";
    const end = run.finishedAt ? new Date(run.finishedAt).getTime() : Date.now();
    const ms = Math.max(0, end - new Date(run.startedAt).getTime());
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
  };

  function statusPill(status) {
    const map = {
      SUCCESS: "pill-success",
      RUNNING: "pill-warning",
      QUEUED: "pill-neutral",
      FAILURE: "pill-danger",
      FAILED: "pill-danger",
      TIMEOUT: "pill-danger",
      CANCELLED: "pill-neutral",
      SKIPPED: "pill-neutral",
      ENABLED: "pill-success",
      DISABLED: "pill-neutral",
    };
    return h("span", { class: `pill ${map[status] || "pill-neutral"}` }, status || "—");
  }

  const EXPLAIN = {
    PERMISSION_DENIED: "o plugin tentou usar um recurso que não está autorizado no manifesto",
    BOT_BANCO_OCUPADO: "o programa externo está aberto; feche-o e execute de novo",
    BOT_TIMEOUT: "o robô passou do tempo limite; verifique a conexão e tente novamente",
    TIMEOUT: "a execução passou do tempo limite",
    PLUGIN_TIMEOUT: "o plugin de processo não respondeu a tempo",
    PLUGIN_ERROR: "o plugin relatou um erro",
  };

  function explainRun(run) {
    if (!run.errorCode) return run.message || "";
    return `${EXPLAIN[run.errorCode] || run.errorCode}${run.message ? ` — ${run.message}` : ""}`;
  }

  /* ---------------- login ---------------- */

  function showLogin(message) {
    // hidden + display inline: independe de qualquer regra de CSS carregada
    $("#app").hidden = true;
    $("#app").style.display = "none";
    $("#login").hidden = false;
    $("#login").style.display = "grid";
    if (message) {
      const error = $("#login-error");
      error.textContent = message;
      error.hidden = false;
    }
  }

  function startApp() {
    $("#login").hidden = true;
    $("#login").style.display = "none";
    $("#app").hidden = false;
    $("#app").style.display = "flex";
    if (authMode === "none") {
      const logout = $("#logout");
      if (logout) logout.hidden = true;
      const logoutFooter = $("#logout-footer");
      if (logoutFooter) logoutFooter.hidden = true;
      const label = $("#conn-label");
      if (label) label.textContent = "acesso local · v" + (state.health ? state.health.version : "1.0.0");
    }
    aplicarHash();
  }

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const token = $("#token-input").value.trim();
    if (!token) return;
    state.token = token;
    try {
      await api("/api/health");
      localStorage.setItem(TOKEN_KEY, token);
      $("#login-error").hidden = true;
      startApp();
    } catch (error) {
      state.token = "";
      showLogin("Não foi possível entrar: " + error.message);
    }
  });

  const encerrarSessao = () => {
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    showLogin();
  };
  $("#logout").addEventListener("click", encerrarSessao);
  const logoutFooter = $("#logout-footer");
  if (logoutFooter) logoutFooter.addEventListener("click", encerrarSessao);

  /* ---------------- navegação ---------------- */

  const VIEWS = {
    painel: { label: "Painel", eyebrow: "Visão geral", title: "Tudo em fluxo.", subtitle: "Seu core de automações está saudável. Acompanhe operações, instale novos plugins e mantenha o trabalho andando.", actionLabel: "Executar operação", actionGo: "automacoes", render: renderPainel },
    automacoes: { label: "Automações", title: "Plugins disponíveis", subtitle: "Cada plugin abre a própria tela", actionLabel: "Gerenciar plugins", actionGo: "plugins", render: renderAutomacoes },
    historico: { label: "Histórico", title: "Execuções", subtitle: "Quem executou, quando e com qual resultado", actionLabel: "Executar operação", actionGo: "automacoes", render: renderHistorico },
    agendas: { label: "Agendas", title: "Execuções automáticas", subtitle: "O que roda sem ninguém apertar nada", actionLabel: "Executar operação", actionGo: "automacoes", render: renderAgendas },
    workflows: { label: "Fluxos", title: "Fluxos de trabalho", subtitle: "Automações encadeadas em etapas", actionLabel: "Executar operação", actionGo: "automacoes", render: renderWorkflows },
    plugins: { label: "Plugins", title: "Plugins instalados", subtitle: "Habilitar, desabilitar e remover", actionLabel: "Instalar plugin", render: renderPlugins },
  };

  /**
   * Navega e mantém o estado na URL: filtros do histórico e do painel ficam no hash,
   * então voltar/avançar do navegador e um link colado no chat funcionam.
   * @param {string} view
   * @param {Record<string, string>} [params]
   */
  function navigate(view, params) {
    if (!VIEWS[view]) view = "painel";
    state.view = view;
    const query = params && Object.keys(params).length ? "?" + new URLSearchParams(params).toString() : "";
    const hash = `#/${view}${query}`;
    if (location.hash !== hash) location.hash = hash;
    if (view === "historico" && params) {
      state.historicoFiltro = {
        busca: params.busca || "",
        status: params.status || "TODOS",
        periodo: params.periodo || "TODOS",
      };
    }
    const cabecalhoPagina = /** @type {HTMLElement | null} */ (document.querySelector(".page-header"));
    if (cabecalhoPagina) cabecalhoPagina.hidden = false;
    const config = VIEWS[view];
    $("#view-eyebrow").textContent = (config.eyebrow || config.label.toUpperCase()) + " · " + dataDeHoje();
    $("#view-title").textContent = config.title;
    $("#view-subtitle").textContent = config.subtitle || "";
    const crumb = $("#crumb");
    if (crumb) crumb.textContent = config.label;
    const acao = $("#view-action");
    if (acao) {
      acao.textContent = config.actionLabel || "Executar operação";
      acao.onclick =
        view === "plugins"
          ? () => {
              const campo = $("#install-path");
              if (campo) campo.focus();
            }
          : () => navigate(config.actionGo || "automacoes");
    }
    $$(".nav a").forEach((link) => link.classList.toggle("active", link.dataset.view === view));
    loadConnection();
    config.render();
    agendarAtualizacao(view);
  }

  const MESES = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

  /** "03 DEZ 2026" — o mesmo formato do eyebrow do prototipo. */
  function dataDeHoje() {
    const agora = new Date();
    return `${String(agora.getDate()).padStart(2, "0")} ${MESES[agora.getMonth()]} ${agora.getFullYear()}`;
  }

  /** Enquanto o painel está aberto, recarrega os números a cada 15s (pausa se a aba está oculta). */
  function agendarAtualizacao(view) {
    clearTimeout(autoRefresh);
    if (view !== "painel") return;
    autoRefresh = setTimeout(() => {
      if (state.view === "painel" && !state.panel && $("#drawer").hidden && !document.hidden) {
        renderPainel().then(() => agendarAtualizacao("painel"));
      }
    }, 15000);
  }

  /** Lê view + parametros do hash. */
  function aplicarHash() {
    const cru = location.hash.replace(/^#\/?/, "");
    if (!cru) return navigate("painel");
    const [view, query] = cru.split("?");
    const params = Object.fromEntries(new URLSearchParams(query || ""));
    if (view.startsWith("plugin/")) {
      const id = decodeURIComponent(view.slice("plugin/".length));
      if (id) return abrirPlugin(id, params.tab || "visao", params.automation);
    }
    if (view === "historico" && Object.keys(params).length) {
      state.historicoFiltro = {
        busca: params.busca || "",
        status: params.status || "TODOS",
        periodo: params.periodo || "TODOS",
      };
    }
    navigate(view);
  }

  window.addEventListener("hashchange", () => {
    if (!$("#app").hidden) aplicarHash();
  });

  $("#refresh").addEventListener("click", () => navigate(state.view));
  const viewRefresh = $("#view-refresh");
  if (viewRefresh) viewRefresh.addEventListener("click", () => navigate(state.view));

  async function loadConnection() {
    const dot = $("#conn-dot");
    const label = $("#conn-label");
    try {
      const [health, recentes] = /** @type {[Health, Run[]]} */ (
        await Promise.all([api("/api/health"), api("/api/runs?limit=30")])
      );
      state.health = health;
      dot.className = "status-dot on";
      label.textContent = `Online · v${health.version}`;
      const versao = $("#footer-version");
      if (versao) versao.textContent = `v${health.version}`;
      atualizarBadgeDeFalhas(recentes || []);
    } catch {
      dot.className = "status-dot off";
      label.textContent = "sem conexão";
    }
  }

  /* ---------------- painel ---------------- */

  async function renderPainel() {
    const content = $("#content");
    content.replaceChildren(skeleton(4));
    try {
      const [health, plugins, ultimas] = /** @type {[Health, Plugin[], Run[]]} */ (
        await Promise.all([
          api("/api/health"),
          api("/api/plugins"),
          api("/api/runs?limit=100"),
        ])
      );
      const todas = ultimas || [];
      const recentes = todas.slice(0, 6);
      const habilitados = plugins.filter((plugin) => plugin.state === "ENABLED");
      const operacoes = plugins.reduce((sum, plugin) => sum + (plugin.automations || []).length, 0);
      const terminais = todas.filter((run) => run.status !== "RUNNING" && run.status !== "QUEUED");
      const sucessos = terminais.filter((run) => run.status === "SUCCESS").length;
      const taxa = terminais.length ? Math.round((100 * sucessos) / terminais.length) : null;
      const ultima = todas[0];
      atualizarBadgeDeFalhas(todas);

      content.replaceChildren(
        /* hero */
        h("section", { class: "hero-card" },
          h("span", { class: "orbit-one", "aria-hidden": "true" }),
          h("span", { class: "orbit-two", "aria-hidden": "true" }),
          h("div", { class: "hero-content" },
            h("span", { class: "hero-eyebrow" }, h("span", { class: "pulse" }), "Core conectado"),
            h("h2", {}, "O trabalho pesado, ", h("br"), h("em", {}, "em piloto automático.")),
            h("p", {}, "Seu catálogo tem tudo pronto para transformar rotinas manuais em operações confiáveis."),
            h("div", { class: "hero-meta" },
              h("span", {}, icone(ICONE_CAMADAS), `${habilitados.length} de ${plugins.length} plugins ativos`),
              ultima
                ? h("span", {}, icone(ICONE_RELOGIO), `última execução ${tempoAtras(ultima.startedAt)}`)
                : null)),
          h("div", { class: "hero-actions" },
            h("button", { class: "hero-link", type: "button", onclick: () => navigate("automacoes") },
              "Ver catálogo", icone(ICONE_SETA))),
          h("div", { class: "hero-orb", "aria-hidden": "true" },
            h("span", {}, icone(ICONE_RAIO)))),

        /* estatisticas */
        h("section", { class: "stats-grid" },
          statCard("blue", ICONE_PULSO, health.running ?? 0, "Em andamento", "execuções agora"),
          statCard("teal", ICONE_PLUGIN, `${habilitados.length}/${plugins.length}`, "Plugins ativos", "instalados no core"),
          statCard("violet", ICONE_CAMADAS, operacoes, "Operações", "disponíveis no catálogo"),
          statCard("green", ICONE_VERIFICA, taxa === null ? "—" : `${taxa}%`, "Taxa de sucesso",
            terminais.length ? `últimas ${terminais.length} execuções` : "nenhuma execução ainda",
            () => {
              state.historicoFiltro = { busca: "", status: "FAILURE", periodo: "TODOS" };
              navigate("historico");
            })),

        /* atividade recente */
        h("section", { class: "card" },
          h("div", { class: "card-head" },
            h("div", {},
              h("h3", { class: "title" }, "Atividade recente"),
              h("p", { class: "muted small", style: "margin-top: 2px" }, "As últimas execuções do core")),
            h("div", { class: "row", style: "gap: 10px" },
              h("span", { class: "live" }, h("span", { class: "dot" }), "ao vivo"),
              h("button", { class: "btn btn-sm", type: "button", onclick: () => navigate("historico") }, "Ver histórico"))),
          recentes.length === 0
            ? emptyState("Nenhuma execução ainda", "Abra Automações e execute um plugin.")
            : runsTable(recentes)),

        /* proximos passos + saude */
        h("div", { class: "side-grid" },
          cartaoProximosPassos(plugins, habilitados, todas),
          cartaoSaude(health, plugins, taxa)));
    } catch (error) {
      content.replaceChildren(emptyState("Não foi possível carregar", error.message));
    }
  }

  function statCard(tom, iconeSvg, valor, rotulo, legenda, onClick) {
    const corpo = [
      h("div", { class: "stat-top" },
        h("span", { class: "stat-icon " + tom }, icone(iconeSvg)),
        null),
      h("span", { class: "stat-value" }, String(valor)),
      h("span", { class: "stat-label" }, rotulo),
      h("span", { class: "stat-caption" }, legenda),
    ];
    if (!onClick) return h("article", { class: "stat-card" }, ...corpo);
    return h("button", {
      class: "stat-card stat-link",
      type: "button",
      title: "Ver falhas recentes",
      onclick: onClick,
    }, ...corpo);
  }

  /** "Próximos passos" — os três primeiros passos do core, com progresso real. */
  function cartaoProximosPassos(plugins, habilitados, runs) {
    const passos = [
      { titulo: "Explore o catálogo", desc: "Conheça os plugins disponíveis", feito: plugins.length > 0, ir: () => navigate("automacoes") },
      { titulo: "Configure um plugin", desc: "Adicione suas credenciais e preferências", feito: habilitados.length > 0, ir: () => navigate("plugins") },
      { titulo: "Execute sua primeira operação", desc: "Veja o resultado em tempo real", feito: runs.length > 0, ir: () => navigate("automacoes") },
    ];
    const feitos = passos.filter((passo) => passo.feito).length;

    const abrirPainel = async () => {
      try {
        const automations = /** @type {Automation[]} */ (await api("/api/automations"));
        const plugin = habilitados[0];
        const automation = automations.find((item) => (plugin.automations || []).includes(item.id));
        if (plugin && automation) {
          await abrirPlugin(plugin.id, "painel", String(automation.id));
        } else navigate("automacoes");
      } catch (error) {
        toast(error.message, "error");
      }
    };

    return h("section", { class: "card" },
      h("p", { class: "eyebrow" }, "Comece por aqui"),
      h("div", { class: "row", style: "justify-content: space-between; margin-top: 6px" },
        h("h3", { class: "title" }, "Próximos passos"),
        h("span", { class: "card-count" }, `${feitos}/3`)),
      h("p", { class: "muted small", style: "margin-top: 6px" },
        "Deixe seu core pronto para rodar automações de ponta a ponta."),
      h("ol", { class: "steps" },
        passos.map((passo, indice) =>
          h("li", { class: "step" + (passo.feito ? " done" : "") },
            h("button", { class: "step-main", type: "button", onclick: passo.ir },
              h("span", { class: "step-dot", "aria-hidden": "true" }, passo.feito ? icone(ICONE_VERIFICA) : String(indice + 1)),
              h("span", {},
                h("strong", {}, passo.titulo),
                h("span", { class: "muted small" }, passo.desc)),
              passo.feito ? h("span", { class: "pill pill-success" }, "Concluído") : null)))),
      habilitados.length
        ? h("div", { class: "step-cta" },
            h("div", {},
              h("strong", {}, "Uma operação esperando por você"),
              h("span", { class: "muted small" }, `O plugin ${habilitados[0].name} está configurado e pronto para executar.`)),
            h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: abrirPainel }, "Abrir painel"))
        : null);
  }

  /** "Saúde do core" — status do daemon, plugins e taxa de sucesso. */
  function cartaoSaude(health, plugins, taxa) {
    const avisos = (health.failures || []).length;
    return h("section", { class: "card" },
      h("p", { class: "eyebrow" }, "Saúde do core"),
      h("div", { class: "row", style: "justify-content: space-between; margin-top: 6px" },
        h("h3", { class: "title" }, avisos ? "Precisa de atenção" : "Excelente"),
        h("span", { class: "live" }, h("span", { class: "dot" }), "verificado agora")),
      h("dl", { class: "kv", style: "margin-top: 14px" },
        dt("Versão"), dd("v" + health.version),
        dt("Plugins"), dd(`${plugins.filter((plugin) => plugin.state === "ENABLED").length} ativos de ${plugins.length}`),
        dt("Taxa de sucesso"), dd(taxa === null ? "—" : `${taxa}%`),
        dt("Em andamento"), dd(String(health.running ?? 0))),
      avisos
        ? h("ul", { class: "avisos" },
            health.failures.map((falha) => h("li", {}, h("span", { class: "pill pill-danger" }, "Falha"), h("span", {}, falha))))
        : null);
  }

  /**
   * Selo = falhas NOVAS desde a última visita ao Histórico (como notificação não lida).
   * Contar "falhas entre as últimas N execuções" fazia o número nunca sumir, porque nada
   * apaga uma falha do histórico — ela só sairia dali depois de N execuções novas.
   */
  function atualizarBadgeDeFalhas(runs) {
    const desde = ultimaVisitaAoHistorico();
    const novas = (runs || []).filter(
      (run) => run.status === "FAILURE" && run.startedAt && new Date(run.startedAt).getTime() > desde);
    state.recentFailures = novas.length;
    const badge = $("#history-badge");
    if (!badge) return;
    const limitado = novas.length >= 30 && (runs || []).length >= 30;
    badge.textContent = limitado ? "30+" : String(novas.length);
    badge.hidden = novas.length === 0;
    badge.title =
      novas.length === 0
        ? "nenhuma falha nova desde a última visita"
        : `${novas.length} falha(s) nova(s) desde a última visita ao Histórico`;
  }

  /** Marca o Histórico como visto agora: é o que faz o selo sumir. */
  function marcarHistoricoVisto() {
    localStorage.setItem(CHAVE_VISTO, new Date().toISOString());
  }

  /** Timestamp da última visita; sem registro, olha as últimas 24h para não inflar o selo. */
  function ultimaVisitaAoHistorico() {
    const bruto = localStorage.getItem(CHAVE_VISTO);
    const quando = bruto ? Date.parse(bruto) : NaN;
    return Number.isFinite(quando) ? quando : Date.now() - 24 * 3600e3;
  }

  function skeleton(rows) {
    return h("div", { class: "skeleton", "aria-busy": "true" },
      Array.from({ length: rows || 3 }, (_, index) =>
        h("div", { class: "skeleton-row" + (index % 2 ? " w60" : " w40") })));
  }

  function emptyState(title, hint) {
    return h("div", { class: "empty" },
      h("strong", {}, title),
      h("span", { class: "small" }, hint || ""));
  }

  /** @param {Run[]} runs */
  function runsTable(runs) {
    return h(
      "table",
      { class: "table", style: "margin-top:12px" },
      h("thead", {}, h("tr", {},
        h("th", {}, "Automação"), h("th", {}, "Status"), h("th", {}, "Quando"),
        h("th", {}, "Duração"), h("th", {}, "Origem"), h("th", {}, ""))),
      h("tbody", {}, runs.map((run) =>
        h("tr", {},
          h("td", {}, h("div", { class: "mono" }, run.automation),
            h("div", { class: "faint" }, shortId(run.id))),
          h("td", {}, statusPill(run.status)),
          h("td", { class: "muted" }, dateTime(run.startedAt)),
          h("td", { class: "muted" }, duration(run)),
          h("td", {}, h("span", { class: "faint" }, run.actor || run.trigger)),
          h("td", { class: "num" },
            h("button", { class: "link-btn", type: "button", onclick: () => openRun(run.id) }, "Detalhes"))))),
    );
  }

  /* ---------------- automações ---------------- */

  async function renderAutomacoes() {
    const content = $("#content");
    content.replaceChildren(skeleton(2));
    try {
      const [plugins, runs] = /** @type {[Plugin[], Run[]]} */ (
        await Promise.all([api("/api/plugins"), api("/api/runs?limit=30")])
      );
      const comOperacoes = (plugins || []).filter((plugin) => (plugin.automations || []).length > 0);
      if (comOperacoes.length === 0) {
        content.replaceChildren(emptyState("Nenhum plugin com automações", "Instale um plugin em Plugins."));
        return;
      }

      // ultima execucao por plugin, para o cartao mostrar algo util
      const ultima = new Map();
      for (const run of runs || []) {
        const alvo = String(run.automation || "");
        const dono = (plugins || []).find((plugin) => (plugin.automations || []).includes(alvo));
        if (dono && !ultima.has(dono.id)) ultima.set(dono.id, run);
      }

      content.replaceChildren(
        h("div", { class: "card-grid" },
          comOperacoes.map((plugin) => pluginCard(plugin, ultima.get(plugin.id)))),
      );
    } catch (error) {
      content.replaceChildren(emptyState("Falha ao carregar", error.message));
    }
  }

  /**
   * Um cartão por plugin. O cartão inteiro abre o painel; as operações ficam dentro dele.
   *
   * @param {Plugin} plugin
   * @param {Run | undefined} ultima
   */
  function pluginCard(plugin, ultima) {
    const disabled = plugin.state !== "ENABLED";
    const operations = plugin.automations || [];
    const partes = operations.map((id) => id.split(".").pop());

    const abrir = () => {
      if (!disabled) abrirPlugin(plugin.id);
    };

    return h("article", {
      class: "card plugin-card" + (disabled ? " is-off" : ""),
      role: "button",
      tabindex: disabled ? "-1" : "0",
      "aria-label": `Abrir painel de ${plugin.name}`,
      onclick: abrir,
      onkeydown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          abrir();
        }
      },
    },
      h("div", { class: "card-head" },
        h("div", { style: "min-width: 0" },
          h("h3", { class: "title" }, plugin.name),
          h("p", { class: "card-meta mono" }, `${plugin.id} · v${plugin.version}`)),
        h("span", { class: "card-count" }, `${operations.length} ${operations.length > 1 ? "operações" : "operação"}`)),
      h("p", { class: "muted small", style: "margin-top: 10px" }, plugin.description || "Sem descrição."),
      h("p", { class: "card-ops" }, partes.join(" · ")),
      h("div", { class: "card-foot" },
        ultima
          ? h("span", { class: "row", style: "gap: 6px" },
              statusPill(ultima.status),
              h("span", { class: "faint small" }, dateTime(ultima.startedAt)))
          : h("span", { class: "faint small" }, disabled ? "desabilitado" : "nunca executado"),
        h("span", { class: "link-btn" }, disabled ? "indisponível" : "Abrir painel →")));
  }

  /* ---------------- página do plugin ---------------- */

  /**
   * Abre a página do plugin (breadcrumb + cabeçalho + abas), como no protótipo.
   * A tela do plugin continua sendo a dele: "Executar operação" abre a moldura com o painel.
   */
  async function abrirPlugin(id, aba, automationId) {
    state.view = "plugin";
    const params = new URLSearchParams();
    if (aba && aba !== "visao") params.set("tab", aba);
    if (aba === "painel" && automationId) params.set("automation", automationId);
    const consulta = params.toString();
    const hash = `#/plugin/${encodeURIComponent(id)}${consulta ? "?" + consulta : ""}`;
    if (location.hash !== hash) history.pushState(null, "", hash);
    const cabecalho = /** @type {HTMLElement | null} */ (document.querySelector(".page-header"));
    if (cabecalho) cabecalho.hidden = true;
    $$(".nav a").forEach((link) => link.classList.toggle("active", link.dataset.view === "automacoes"));
    if (aba !== "painel" && state.panel) {
      state.panel = null;
    }
    if (aba !== "painel") liberarTelaCheia();
    await renderPluginPage(id, aba || "visao", automationId);
  }

  /** @param {string} pluginId @param {string} aba */
  async function renderPluginPage(pluginId, aba, automationId) {
    const content = $("#content");
    content.replaceChildren(skeleton(4));
    try {
      const [plugins, automations, runs] = /** @type {[Plugin[], Automation[], Run[]]} */ (
        await Promise.all([api("/api/plugins"), api("/api/automations"), api("/api/runs?limit=100")])
      );
      const plugin = plugins.find((item) => item.id === pluginId);
      if (!plugin) {
        content.replaceChildren(
          h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para automações"),
          emptyState("Plugin não encontrado", "Ele pode ter sido removido ou desabilitado."));
        return;
      }
      const crumb = $("#crumb");
      if (crumb) crumb.textContent = plugin.name;

      const minhas = (plugin.automations || []);
      const minhasAutomacoes = automations.filter((item) => minhas.includes(String(item.id)));
      const meusRuns = runs.filter((run) => run.plugin === plugin.id);
      const terminadas = meusRuns.filter((run) => TERMINAL.has(String(run.status)));
      const falhas = terminadas.filter((run) => run.status === "FAILURE");
      const taxa = terminadas.length ? Math.round((100 * (terminadas.length - falhas.length)) / terminadas.length) : null;
      const tempoMedio = (() => {
        const duracoes = meusRuns
          .filter((run) => run.startedAt && run.finishedAt)
          .map((run) => new Date(String(run.finishedAt)).getTime() - new Date(String(run.startedAt)).getTime());
        if (!duracoes.length) return "—";
        const media = duracoes.reduce((soma, valor) => soma + valor, 0) / duracoes.length;
        return media < 1000 ? `${Math.round(media)} ms` : `${(media / 1000).toFixed(1)} s`;
      })();
      const ultima = meusRuns[0];
      const iniciais = plugin.name.replace(/[^A-Za-zÀ-ÿ]/g, "").slice(0, 2);

      /** @type {Array<[string, string, number?]>} */
      const abas = [
        ["visao", "Visão geral"],
        ["operacoes", "Operações", minhas.length],
        ["configuracoes", "Configurações"],
        ["logs", "Logs"],
      ];

      const cabecalho = h("header", { class: "plugin-hero" },
        h("div", { class: "plugin-id-tile", "aria-hidden": "true" }, iniciais),
        h("div", { style: "min-width: 0" },
          h("p", { class: "eyebrow" }, "Plugin instalado"),
          h("h1", { class: "plugin-name" }, plugin.name),
          h("p", { class: "muted" }, plugin.description || "Sem descrição."),
          h("div", { class: "plugin-chips" },
            h("span", { class: "pill " + (plugin.state === "ENABLED" ? "pill-success" : "pill-neutral") },
              plugin.state === "ENABLED" ? "Ativo" : "Desabilitado"),
            h("span", { class: "chip" }, `v${plugin.version}`),
            h("span", { class: "chip" }, `${meusRuns.length} ${meusRuns.length === 1 ? "execução" : "execuções"}`),
            h("span", { class: "chip" },
              ultima && ultima.startedAt ? `Atualizado ${tempoAtras(ultima.startedAt)}` : "nunca executado"))),
        h("div", { class: "plugin-actions" },
          h("button", { class: "btn", type: "button", onclick: () => abrirPlugin(plugin.id, "configuracoes") }, "Mais opções"),
          h("button", {
            class: "btn btn-primary",
            type: "button",
            disabled: plugin.state !== "ENABLED" || !minhasAutomacoes.length,
            onclick: () => abrirPlugin(plugin.id, "painel", minhasAutomacoes[0] ? String(minhasAutomacoes[0].id) : undefined),
          }, "Executar operação")));

      const navegacao = h("nav", { class: "tabs", "aria-label": "Seções do plugin" },
        abas.map(([chave, rotulo, contagem]) =>
          h("button", {
            class: "tab" + (aba === chave ? " active" : ""),
            type: "button",
            onclick: () => abrirPlugin(plugin.id, chave),
          }, rotulo, typeof contagem === "number" && contagem > 0 ? h("b", {}, String(contagem)) : null)));

      const automation = automationId
        ? minhasAutomacoes.find((item) => String(item.id) === String(automationId)) || minhasAutomacoes[0]
        : null;

      content.replaceChildren(
        h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para automações"),
        cabecalho,
        navegacao,
        corpoDaAba(plugin, aba, { minhasAutomacoes, meusRuns, taxa, tempoMedio, falhas, ultima }));

      if (aba === "painel") {
        await montarTelaDoPlugin(plugin, automation);
      }
    } catch (error) {
      content.replaceChildren(emptyState("Não foi possível carregar o plugin", error.message));
    }
  }

  /**
   * Formulário dos campos de configuração declarados pelo plugin (settings do plugin.yml).
   * Senhas nunca voltam do servidor: o campo mostra só se já existe uma no cofre.
   */
  async function carregarConfiguracoesPlugin(plugin, alvo) {
    let dados;
    try {
      dados = await api(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`);
    } catch (error) {
      alvo.replaceChildren(emptyState("Não foi possível carregar as configurações", error.message));
      return;
    }
    const entradas = new Map();
    const grupos = new Map();
    for (const campo of dados.fields) {
      const grupo = campo.group || "Configurações";
      if (!grupos.has(grupo)) grupos.set(grupo, []);
      let entrada;
      if (campo.type === "select") {
        entrada = h("select", { name: campo.key },
          campo.options.map((op) => h("option", { value: op.value, selected: op.value === campo.value }, op.label)));
      } else {
        entrada = h("input", {
          name: campo.key,
          type: campo.type === "password" ? "password" : campo.type === "number" ? "number" : "text",
          autocomplete: campo.type === "password" ? "new-password" : "off",
          placeholder: campo.type === "password" ? (campo.defined ? "•••••••• (já definida — deixe vazio para manter)" : "não definida") : "",
        });
        if (campo.type !== "password") entrada.value = campo.value || "";
      }
      entradas.set(campo.key, entrada);
      grupos.get(grupo).push(h("label", { class: "field" },
        h("span", { class: "field-label" }, campo.label + (campo.required ? " *" : "")),
        entrada,
        campo.type === "password"
          ? h("span", { class: "muted small" }, campo.defined ? "Guardada no cofre do SIA." : "Ainda não definida.")
          : null,
        campo.help ? h("span", { class: "muted small" }, campo.help) : null));
    }
    const feedback = h("p", { class: "feedback" });
    const salvar = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Salvar configurações");
    salvar.addEventListener("click", async () => {
      const values = {};
      entradas.forEach((entrada, chave) => { values[chave] = entrada.value; });
      salvar.disabled = true;
      feedback.className = "feedback";
      feedback.textContent = "Salvando...";
      try {
        const r = await api(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`, { method: "POST", body: { values } });
        feedback.className = "feedback ok";
        feedback.textContent = r.secretsPersisted === false
          ? "Salvo. A senha vale até o SIA ser reiniciado (não foi possível gravá-la no Windows)."
          : "Configurações salvas.";
        carregarConfiguracoesPlugin(plugin, alvo);
      } catch (error) {
        feedback.className = "feedback err";
        feedback.textContent = error.message;
        salvar.disabled = false;
      }
    });
    alvo.replaceChildren(
      h("h3", { class: "title" }, "Configurações do plugin"),
      h("p", { class: "muted small", style: "margin-top: 2px" }, "Valores usados pelo plugin. Senhas ficam no cofre do SIA e não aparecem aqui."),
      ...[...grupos.entries()].map(([titulo, campos]) =>
        h("div", { style: "margin-top: 16px" },
          h("p", { class: "eyebrow" }, titulo),
          h("div", { class: "form-grid", style: "margin-top: 8px" }, campos))),
      h("div", { class: "row", style: "justify-content: flex-end; margin-top: 18px; gap: 10px; align-items: center" },
        feedback, salvar));
  }

  /** Monta o conteúdo da aba escolhida. */
  function corpoDaAba(plugin, aba, dados) {
    const { minhasAutomacoes, meusRuns, taxa, tempoMedio, falhas, ultima } = dados;

    if (aba === "painel") {
      return h("section", { class: "plugin-screen-wrap" },
        h("div", { class: "plugin-screen-head" },
          h("span", { class: "eyebrow" }, `${plugin.name} · v${plugin.version}`),
          h("button", {
            class: "btn btn-sm",
            type: "button",
            onclick: () => abrirPlugin(plugin.id, "visao"),
          }, "Fechar painel")),
        h("div", { class: "plugin-screen" },
          h("iframe", {
            id: "panel-frame",
            class: "panel-frame",
            sandbox: "allow-scripts allow-forms",
            title: "Interface do plugin",
          })));
    }

    if (aba === "operacoes") {
      return h("section", { class: "card" },
        h("h3", { class: "title" }, "Operações do plugin"),
        h("p", { class: "muted small", style: "margin-top: 2px" }, "Cada operação abre a tela do próprio plugin."),
        minhasAutomacoes.length
          ? h("div", {},
              minhasAutomacoes.map((automation) =>
                h("div", { class: "op-card" },
                  h("div", {},
                    h("strong", {}, automation.name || automation.id),
                    h("span", { class: "muted" }, automation.description || automation.id)),
                  h("button", {
                    class: "btn btn-sm",
                    type: "button",
                    disabled: plugin.state !== "ENABLED",
                    onclick: () => abrirPlugin(plugin.id, "painel", String(automation.id)),
                  }, "Executar"))))
          : emptyState("Nenhuma operação declarada", "O manifesto deste plugin não expõe automações."));
    }

    if (aba === "configuracoes") {
      const metadados = h("section", { class: "card" },
        h("h3", { class: "title" }, "Configuração"),
        h("dl", { class: "kv", style: "margin-top: 14px" },
          dt("Id"), dd(plugin.id),
          dt("Nome"), dd(plugin.name),
          dt("Versão"), dd(plugin.version),
          dt("Estado"), dd(plugin.state === "ENABLED" ? "habilitado" : "desabilitado"),
          dt("Automações"), dd(String(minhasAutomacoes.length)),
          dt("Interface"), dd(plugin.ui ? plugin.ui.entry : "—")),
        h("div", { class: "row", style: "justify-content: flex-end; margin-top: 18px; gap: 10px" },
          h("button", {
            class: "btn btn-sm",
            type: "button",
            onclick: async () => {
              await pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable");
              abrirPlugin(plugin.id, "configuracoes");
            },
          }, plugin.state === "ENABLED" ? "Desabilitar" : "Habilitar"),
          h("button", {
            class: "btn btn-sm btn-danger",
            type: "button",
            onclick: async () => {
              await removePlugin(plugin);
              abrirPlugin(plugin.id, "configuracoes");
            },
          }, "Remover")));
      if (!plugin.hasSettings) return metadados;
      const formulario = h("section", { class: "card", style: "margin-bottom: 16px" },
        h("p", { class: "muted" }, "Carregando configurações..."));
      carregarConfiguracoesPlugin(plugin, formulario);
      return h("div", {}, formulario, metadados);
    }

    if (aba === "logs") {
      return h("section", { class: "card" },
        h("div", { class: "card-head" },
          h("div", {},
            h("h3", { class: "title" }, "Logs do plugin"),
            h("p", { class: "muted small", style: "margin-top: 2px" }, "As últimas execuções registradas para este plugin")),
          h("button", { class: "btn btn-sm", type: "button", onclick: () => navigate("historico") }, "Ver histórico")),
        meusRuns.length ? runsTable(meusRuns.slice(0, 10)) : emptyState("Nenhuma execução", "Execute uma operação para ver o log."));
    }

    /* visao geral (padrão) */
    const valorTaxa = taxa === null ? "—" : `${taxa}%`;
    const estado = taxa === null ? "sem execuções ainda" : taxa >= 90 ? "Excelente" : taxa >= 70 ? "Atenção" : "Instável";
    const podeExecutar = plugin.state === "ENABLED" && minhasAutomacoes.length > 0;

    return h("div", { class: "plugin-grid" },
      h("div", {},
        h("section", { class: "mint-hero" },
          h("p", { class: "eyebrow" }, h("span", { class: "status-dot", "aria-hidden": "true" }), "Core conectado"),
          h("h3", {}, podeExecutar ? "Pronto para operar." : "Plugin desabilitado."),
          h("p", {},
            podeExecutar
              ? "Essa automação está configurada e pode receber uma nova execução."
              : "Habilite o plugin em Configurações para voltar a executar."),
          h("div", { class: "mint-orb", "aria-hidden": "true" }, icone(ICONE_PLUGIN))),
        h("section", { class: "card", style: "margin-top: 16px" },
          h("div", { class: "card-head" },
            h("div", {},
              h("div", { class: "eyebrow" }, "Operação disponível"),
              h("h3", { class: "title", style: "margin-top: 6px" }, minhasAutomacoes[0] ? (minhasAutomacoes[0].name || minhasAutomacoes[0].id) : "Nenhuma")),
            h("span", { class: "faint small" }, ultima && ultima.startedAt ? `última vez ${dateTime(ultima.startedAt)}` : "nunca executada")),
          minhasAutomacoes.length
            ? h("div", { class: "row", style: "justify-content: flex-end" },
                h("button", {
                  class: "btn btn-sm btn-primary",
                  type: "button",
                  disabled: plugin.state !== "ENABLED",
                  onclick: () => abrirPlugin(plugin.id, "painel", String(minhasAutomacoes[0].id)),
                }, "Abrir operação"))
            : null)),
      h("section", { class: "card" },
        h("p", { class: "eyebrow" }, "Resumo"),
        h("h3", { class: "title", style: "margin-top: 6px" }, "Saúde da automação"),
        h("div", { style: "margin-top: 14px" },
          h("span", { class: "health-value" }, valorTaxa.replace("%", ""),
            valorTaxa === "—" ? null : h("small", {}, "%")),
          h("span", { class: "health-state" }, estado)),
        h("div", { class: "progress" },
          h("span", { style: `width: ${taxa === null ? 0 : taxa}%` })),
        h("div", { class: "mini-stats" },
          h("div", {}, h("span", {}, "Execuções"), h("strong", {}, String(meusRuns.length))),
          h("div", {}, h("span", {}, "Tempo médio"), h("strong", {}, tempoMedio)),
          h("div", {}, h("span", {}, "Falhas"), h("strong", {}, String(falhas.length))))));
  }
  /* ---------------- painel do plugin ---------------- */

  /**
   * Tela do plugin em pagina cheia: o console entrega a area e o plugin desenha o proprio painel.
   * A troca continua por postMessage (sia:init / sia:execute / sia:result) — nada de pop-up.
   *
   * @param {Plugin} plugin
   * @param {Automation | null} automation
   */
  async function montarTelaDoPlugin(plugin, automation) {
    const frame = /** @type {HTMLIFrameElement | null} */ ($("#panel-frame"));
    if (!frame) return;
    state.panel = { plugin, frame, automation };
    document.body.style.overflow = "";

    // quem decide e o manifesto: area (preenche e rola por dentro) ou content (cresce, pagina rola)
    const modo = plugin.ui && plugin.ui.fit === "content" ? "content" : "area";
    const tela = $(".plugin-screen");
    if (tela) tela.dataset.modo = modo;
    window.scrollTo({ top: 0 });
    ajustarAlturaDaTela();

    // o painel recebe todas as automacoes do plugin para montar a propria tela
    let automations = [];
    try {
      const all = /** @type {Automation[]} */ (await api("/api/automations"));
      automations = (all || []).filter((candidate) => plugin.automations.includes(String(candidate.id)));
    } catch {
      automations = automation ? [automation] : [];
    }

    frame.onload = () => {
      ajustarAlturaDaTela();
      sendToPanel({
        type: "sia:init",
        plugin: { id: plugin.id, name: plugin.name, version: plugin.version },
        fit: modo,
        automation,
        automations,
      });
    };
    frame.src = `/api/plugins/${encodeURIComponent(plugin.id)}/ui/${plugin.ui.entry}`;
  }

  /**
   * Sem altura informada pelo plugin, o painel preenche a area livre e a pagina nao rola (a barra
   * e a do plugin). Quando ele informa `sia:height` (via /panel-client.js), a pagina passa a rolar
   * e o painel cresce. Se a janela for curta demais para caber o cabecalho + painel, a pagina
   * volta a rolar e o painel recebe uma altura util — nada fica cortado.
   */
  function ajustarAlturaDaTela() {
    const tela = $(".plugin-screen");
    if (!tela) return;
    if (tela.dataset.modo === "content") {
      // cresce com o conteudo: altura inicial de reserva ate o painel informar
      if (!tela.dataset.alturaFixa) tela.style.height = "480px";
      document.body.classList.remove("painel-cheio");
      return;
    }

    const livre = window.innerHeight - tela.getBoundingClientRect().top - 16;
    if (livre >= 300) {
      tela.style.height = "";
      document.body.classList.add("painel-cheio");
      return;
    }
    document.body.classList.remove("painel-cheio");
    tela.style.height = Math.max(360, Math.round(window.innerHeight * 0.6)) + "px";
  }

  /** O plugin informou a altura (modo content): a partir daqui quem rola e a pagina. */
  function usarAlturaDoConteudo(altura) {
    const tela = $(".plugin-screen");
    if (!tela || tela.dataset.modo !== "content") return;
    tela.dataset.alturaFixa = "1";
    // 1px de folga: arredondamento sub-pixel criava uma barra interna fantasma
    tela.style.height = Math.max(320, Math.round(altura) + 1) + "px";
    document.body.classList.remove("painel-cheio");
    sendToPanel({ type: "sia:fit" });
  }

  function liberarTelaCheia() {
    document.body.classList.remove("painel-cheio");
  }

  function sendToPanel(message) {
    const frame = state.panel && state.panel.frame;
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, "*");
  }

  async function runFromPanel(automationId, params) {
    const automation = automationId || (state.panel && state.panel.automation && state.panel.automation.id);
    if (!automation) {
      sendToPanel({ type: "sia:result", status: "FAILURE", errorCode: "AUTOMATION_UNDEFINED", message: "automação não informada" });
      return;
    }
    try {
      sendToPanel({ type: "sia:started", automation });
      // wait=true devolve as saídas em memória para o painel exibir (o histórico guarda só chaves)
      const result = await runAndWait({ automation, params: params || {} });
      sendToPanel({
        type: "sia:result",
        automation,
        runId: result.runId,
        status: result.status,
        errorCode: result.errorCode,
        message: result.message || EXPLAIN[result.errorCode] || "",
        outputs: result.outputs || {},
        durationMillis: result.durationMillis,
      });
      loadConnection();
    } catch (error) {
      sendToPanel({ type: "sia:result", automation, status: "FAILURE", message: error.message });
    }
  }

  async function waitRun(runId) {
    for (let attempt = 0; attempt < 600; attempt++) {
      const run = await api(`/api/runs/${runId}`);
      if (TERMINAL.has(run.status)) return run;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    throw new Error("a execução não terminou no tempo esperado");
  }

  window.addEventListener("message", (event) => {
    const panel = state.panel;
    if (!panel || !panel.frame || event.source !== panel.frame.contentWindow) return;
    const message = event.data || {};
    switch (message.type) {
      case "sia:execute":
        runFromPanel(message.automation, message.params);
        break;
      case "sia:log":
        break; // o log oficial é o do Core
      case "sia:height":
        // o painel informa a altura do proprio conteudo (via /panel-client.js); a pagina rola
        if (typeof message.height === "number" && message.height > 0) {
          usarAlturaDoConteudo(message.height);
        }
        break;
      case "sia:close":
        // a tela vive numa aba da pagina do plugin: fechar = voltar para a visao geral
        if (panel.plugin) abrirPlugin(panel.plugin.id, "visao");
        break;
      default:
        break;
    }
  });



  /* ---------------- histórico ---------------- */

  async function renderHistorico() {
    const content = $("#content");
    content.replaceChildren(skeleton(3));
    try {
      const runs = /** @type {Run[]} */ (await api("/api/runs?limit=80"));
      state.historicoRuns = runs || [];
      marcarHistoricoVisto();
      atualizarBadgeDeFalhas(state.historicoRuns);
      desenharHistorico();
    } catch (error) {
      content.replaceChildren(emptyState("Falha ao carregar", error.message));
    }
  }

  /** Aplica busca/filtros sobre as execuções já carregadas (sem bater na API a cada tecla). */
  function filtrarRuns(runs, filtro) {
    const texto = (filtro.busca || "").trim().toLowerCase();
    const agora = Date.now();
    const janela = { HOJE: 24 * 3600e3, "7D": 7 * 24 * 3600e3, "30D": 30 * 24 * 3600e3 }[filtro.periodo];
    return runs.filter((run) => {
      if (filtro.status !== "TODOS" && run.status !== filtro.status) return false;
      if (janela && run.startedAt && agora - new Date(run.startedAt).getTime() > janela) return false;
      if (!texto) return true;
      const alvo = `${run.automation || ""} ${run.plugin || ""} ${run.actor || ""} ${run.id || ""}`.toLowerCase();
      return alvo.includes(texto);
    });
  }

  function desenharHistorico() {
    const content = $("#content");
    const filtro = state.historicoFiltro;
    const todos = state.historicoRuns;
    const visiveis = filtrarRuns(todos, filtro);

    /** @type {Record<string, string>} */
    const params = {};
    if (filtro.busca) params.busca = filtro.busca;
    if (filtro.status !== "TODOS") params.status = filtro.status;
    if (filtro.periodo !== "TODOS") params.periodo = filtro.periodo;
    const hash = `#/historico${Object.keys(params).length ? "?" + new URLSearchParams(params).toString() : ""}`;
    if (location.hash !== hash) history.replaceState(null, "", hash);

    const busca = h("input", {
      type: "text",
      placeholder: "buscar por automação, plugin, ator ou id…",
      "aria-label": "Buscar execuções",
      autocomplete: "off",
      value: filtro.busca,
      oninput: (event) => {
        filtro.busca = event.target.value;
        desenharHistorico();
        const input = $("#content .toolbar input");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      },
    });

    const status = h("select", {
      "aria-label": "Filtrar por status",
      onchange: (event) => { filtro.status = event.target.value; desenharHistorico(); },
    }, ["TODOS", "SUCCESS", "FAILURE", "RUNNING", "CANCELLED", "SKIPPED"].map((valor) =>
      h("option", { value: valor, selected: filtro.status === valor }, valor === "TODOS" ? "todos os status" : valor)));

    const periodo = h("select", {
      "aria-label": "Filtrar por período",
      onchange: (event) => { filtro.periodo = event.target.value; desenharHistorico(); },
    }, [["TODOS", "qualquer data"], ["HOJE", "últimas 24h"], ["7D", "últimos 7 dias"], ["30D", "últimos 30 dias"]]
        .map(([valor, rotulo]) => h("option", { value: valor, selected: filtro.periodo === valor }, rotulo)));

    const temFiltro = filtro.busca || filtro.status !== "TODOS" || filtro.periodo !== "TODOS";

    content.replaceChildren(
      h("div", { class: "card", style: "padding: 0; overflow: hidden" },
        h("div", { class: "toolbar" },
          h("div", { class: "search" }, busca),
          status,
          periodo,
          temFiltro ? h("button", {
            class: "link-btn limpar",
            type: "button",
            onclick: () => { state.historicoFiltro = { busca: "", status: "TODOS", periodo: "TODOS" }; desenharHistorico(); },
          }, "limpar") : null,
          h("span", { class: "contador" }, `${visiveis.length} de ${todos.length}`)),
        visiveis.length === 0
          ? h("div", { style: "padding: 16px" }, emptyState(
              temFiltro ? "Nenhuma execução com esse filtro" : "Nenhuma execução registrada",
              temFiltro ? "Ajuste a busca ou o período." : "Execute um plugin em Automações."))
          : runsTable(visiveis)),
    );
  }

  async function openRun(runId) {
    openDrawer({ eyebrow: "Execução", title: "Carregando…", body: h("div", { class: "empty" }, "…"), foot: null });
    try {
      const [run, logs] = await Promise.all([api(`/api/runs/${runId}`), api(`/api/runs/${runId}/logs`)]);
      const body = h("div", { class: "stack" },
        h("div", { class: "row" }, statusPill(run.status), h("span", { class: "faint" }, dateTime(run.startedAt)),
          h("span", { class: "faint" }, duration(run))),
        run.message || run.errorCode ? h("div", { class: "card", style: "background:var(--surface)" },
          h("p", { class: "field-label" }, "Resultado"),
          h("p", {}, explainRun(run))) : null,
        h("dl", { class: "kv" },
          dt("Automação"), dd(run.automation),
          dt("Plugin"), dd(run.plugin),
          dt("Executado por"), dd(run.actor),
          dt("Origem"), dd(run.trigger),
          dt("Parâmetros"), dd(run.params && run.params.length ? run.params.join(", ") : "nenhum"),
          dt("Saídas"), dd(run.outputs && run.outputs.length ? run.outputs.join(", ") : "nenhuma")),
        h("div", {}, h("p", { class: "field-label", style: "margin-bottom:8px" }, "Log"),
          h("div", { class: "log" }, (logs || []).join("\n"))));
      const foot = h("div", { class: "row", style: "justify-content:space-between;width:100%" },
        h("div", { class: "row", style: "gap: 8px" },
          h("button", {
            class: "btn btn-sm",
            type: "button",
            title: "Abre o painel do plugin nesta automação",
            onclick: () => repetirExecucao(run),
          }, "Executar de novo"),
          h("button", {
            class: "btn btn-sm btn-ghost",
            type: "button",
            onclick: () => copiar(String(run.id), "ID da execução"),
          }, "Copiar ID"),
          h("button", {
            class: "btn btn-sm btn-ghost",
            type: "button",
            onclick: () => copiar((logs || []).join("\n"), "Log"),
          }, "Copiar log")),
        h("div", { class: "row", style: "gap: 8px" },
          run.status === "RUNNING"
            ? h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: () => cancelRun(runId) }, "Cancelar execução")
            : null,
          h("button", { class: "btn btn-sm", type: "button", "data-close": "drawer" }, "Fechar")));
      openDrawer({ eyebrow: "Execução", title: run.automation, body, foot });
    } catch (error) {
      toast(error.message, "error");
      closeDrawer();
    }
  }

  const dt = (label) => h("dt", {}, label);
  const dd = (value) => h("dd", {}, value || "—");

  async function cancelRun(runId) {
    try {
      await api(`/api/runs/${runId}`, { method: "DELETE" });
      toast("Cancelamento solicitado.");
      closeDrawer();
      navigate(state.view);
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /** Copia para a área de transferência e confirma no toast. */
  async function copiar(texto, rotulo) {
    try {
      await navigator.clipboard.writeText(texto || "");
      toast(`${rotulo} copiado.`);
    } catch {
      toast("O navegador não permitiu copiar. Selecione o texto manualmente.", "error");
    }
  }

  /** Reabre o painel do plugin na mesma automação, para repetir sem digitar tudo de novo. */
  async function repetirExecucao(run) {
    try {
      const [plugins, automations] = /** @type {[Plugin[], Automation[]]} */ (
        await Promise.all([api("/api/plugins"), api("/api/automations")])
      );
      const plugin = (plugins || []).find((item) => (item.automations || []).includes(run.automation));
      const automation = (automations || []).find((item) => item.id === run.automation);
      if (!plugin || !automation) {
        toast("Essa automação não está mais no catálogo.", "error");
        return;
      }
      closeDrawer();
      await abrirPlugin(plugin.id, "painel", String(automation.id));
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ---------------- agendas ---------------- */

  /** [sigla Quartz, nome, artigo] — "toda segunda", "todo sábado". */
  const DIAS_SEMANA = [["MON", "segunda", "toda"], ["TUE", "terça", "toda"], ["WED", "quarta", "toda"],
    ["THU", "quinta", "toda"], ["FRI", "sexta", "toda"], ["SAT", "sábado", "todo"], ["SUN", "domingo", "todo"]];

  /** Cron Quartz (6 campos, segundos primeiro) para "todo dia"/"toda semana" no horário HH:MM. */
  function cronDoHorario(horario, diaSemana) {
    const [hh, mm] = String(horario || "03:00").split(":").map((n) => Number(n) || 0);
    return diaSemana ? `0 ${mm} ${hh} ? * ${diaSemana}` : `0 ${mm} ${hh} * * ?`;
  }

  /** Texto em português para o gatilho; cron fora dos formatos conhecidos aparece cru. */
  function describeTrigger(trigger) {
    if (!trigger) return "—";
    if (trigger.expression) {
      const p = String(trigger.expression).trim().split(/\s+/);
      const hora = (h, m) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      const numero = (v) => /^\d+$/.test(v);
      if (p.length === 6 && p[0] === "0" && numero(p[1]) && numero(p[2]) && p[3] === "*" && p[4] === "*" && p[5] === "?") {
        return `todo dia às ${hora(p[2], p[1])}`;
      }
      const dia = DIAS_SEMANA.find(([sigla]) => sigla === String(p[5]).toUpperCase());
      if (p.length === 6 && p[0] === "0" && numero(p[1]) && numero(p[2]) && p[3] === "?" && p[4] === "*" && dia) {
        return `${dia[2]} ${dia[1]} às ${hora(p[2], p[1])}`;
      }
      if (trigger.expression === "0 0 * * * ?") return "a cada hora";
      return `cron ${trigger.expression}`;
    }
    if (trigger.every) {
      const segundos = Number(trigger.every);
      if (Number.isFinite(segundos)) {
        return segundos % 60 === 0 ? `a cada ${segundos / 60} min` : `a cada ${segundos} s`;
      }
      return `a cada ${trigger.every}`;
    }
    if (trigger.type && typeof trigger.type === "string") return trigger.type.toLowerCase();
    return JSON.stringify(trigger);
  }

  async function renderAgendas() {
    const content = $("#content");
    content.replaceChildren(h("div", { class: "empty" }, "Carregando agendas…"));
    try {
      const [schedules, automations] = await Promise.all([api("/api/schedules"), api("/api/automations")]);
      const form = h("form", { class: "card stack", onsubmit: createSchedule },
        h("div", {},
          h("h3", { class: "title" }, "Nova agenda"),
          h("p", { class: "faint" }, "Escolha a automação e com que frequência ela deve rodar.")),
        h("div", { class: "form-grid agenda-grid" },
          h("label", { class: "field" }, h("span", { class: "field-label" }, "Automação"),
            h("select", { name: "automation", required: true },
              h("option", { value: "" }, "selecione…"),
              automations.map((a) => h("option", { value: a.id }, a.name || a.id)))),
          h("label", { class: "field" }, h("span", { class: "field-label" }, "Frequência"),
            h("select", { name: "frequency", onchange: syncFrequency },
              h("option", { value: "daily" }, "todo dia no horário"),
              h("option", { value: "weekly" }, "toda semana no dia e horário"),
              h("option", { value: "hourly" }, "a cada hora"),
              h("option", { value: "interval" }, "a cada X minutos"),
              h("option", { value: "custom" }, "expressão cron (avançado)"))),
          h("label", { class: "field", id: "time-field" },
            h("span", { class: "field-label" }, "Horário"),
            h("input", { name: "time", type: "time", value: "03:00", required: true })),
          h("label", { class: "field", id: "weekday-field", hidden: true },
            h("span", { class: "field-label" }, "Dia da semana"),
            h("select", { name: "weekday" }, DIAS_SEMANA.map(([sigla, nome]) => h("option", { value: sigla }, nome)))),
          h("label", { class: "field", id: "cron-field", hidden: true },
            h("span", { class: "field-label" }, "Expressão cron (Quartz, 6 campos)"),
            h("input", { name: "cron", type: "text", placeholder: "0 0 3 * * ?" })),
          h("label", { class: "field", id: "minutes-field", hidden: true },
            h("span", { class: "field-label" }, "Intervalo em minutos"),
            h("input", { name: "minutes", type: "number", min: "1", value: "15" })),
          h("div", { class: "agenda-submit" },
            h("button", { class: "btn btn-primary", type: "submit" }, "Criar agenda"))));

      content.replaceChildren(
        form,
        h("div", { class: "card" },
          h("h3", { class: "title" }, "Agendas ativas"),
          schedules.length === 0
            ? emptyState("Nenhuma agenda criada", "Escolha uma automação acima e defina a frequência.")
            : h("table", { class: "table", style: "margin-top:12px" },
                h("thead", {}, h("tr", {}, h("th", {}, "Automação"), h("th", {}, "Quando"),
                  h("th", {}, "Próxima"), h("th", {}, "Estado"), h("th", {}, ""))),
                h("tbody", {}, schedules.map((schedule) =>
                  h("tr", {},
                    h("td", { class: "mono" }, schedule.automation),
                    h("td", { class: "muted" }, describeTrigger(schedule.trigger)),
                    h("td", { class: "muted" }, dateTime(schedule.nextFireAt)),
                    h("td", {}, statusPill(schedule.enabled ? "ENABLED" : "DISABLED")),
                    h("td", { class: "num" },
                      h("button", { class: "link-btn", type: "button", onclick: () => toggleSchedule(schedule) },
                        schedule.enabled ? "Pausar" : "Retomar"),
                      h("button", { class: "link-btn", type: "button", style: "margin-left:12px;color:var(--danger)", onclick: () => deleteSchedule(schedule) }, "Remover"))))))),
      );
    } catch (error) {
      content.replaceChildren(h("div", { class: "empty" }, "Falha ao carregar: " + error.message));
    }
  }

  function syncFrequency(event) {
    const value = event.target.value;
    const comHorario = value === "daily" || value === "weekly";
    $("#time-field").hidden = !comHorario;
    $("#time-field input").required = comHorario;
    $("#weekday-field").hidden = value !== "weekly";
    $("#cron-field").hidden = value !== "custom";
    $("#minutes-field").hidden = value !== "interval";
  }

  async function createSchedule(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const automation = data.get("automation");
    if (!automation) return toast("Escolha uma automação.", "error");
    const frequency = data.get("frequency");
    /** @type {Trigger} */
    let trigger;
    if (frequency === "interval") {
      const minutes = Number(data.get("minutes") || 15);
      trigger = { type: "interval", every: minutes * 60 };
    } else if (frequency === "hourly") {
      trigger = { type: "cron", expression: "0 0 * * * ?" };
    } else if (frequency === "custom") {
      const expression = String(data.get("cron") || "").trim();
      if (!expression) return toast("Informe a expressão cron.", "error");
      trigger = { type: "cron", expression };
    } else {
      const weekday = frequency === "weekly" ? String(data.get("weekday") || "MON") : null;
      trigger = { type: "cron", expression: cronDoHorario(String(data.get("time") || "03:00"), weekday) };
    }
    try {
      await postSchedule({ automation: String(automation), trigger, params: {} });
      toast("Agenda criada.");
      renderAgendas();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function toggleSchedule(schedule) {
    try {
      await api(`/api/schedules/${schedule.id}/${schedule.enabled ? "disable" : "enable"}`, { method: "POST" });
      renderAgendas();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function deleteSchedule(schedule) {
    if (!confirm(`Remover a agenda de ${schedule.automation}?`)) return;
    try {
      await api(`/api/schedules/${schedule.id}`, { method: "DELETE" });
      toast("Agenda removida.");
      renderAgendas();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ---------------- fluxos ---------------- */

  async function renderWorkflows() {
    const content = $("#content");
    content.replaceChildren(h("div", { class: "empty" }, "Carregando fluxos…"));
    try {
      const [names, runs] = await Promise.all([api("/api/workflows"), api("/api/workflows/runs?limit=10")]);
      content.replaceChildren(
        h("div", { class: "card" },
          h("h3", { class: "title" }, "Fluxos disponíveis"),
          h("p", { class: "muted small", style: "margin-top: 2px" }, "Um fluxo encadeia várias automações; a ordem vem do arquivo"),
          names.length === 0
            ? emptyState("Nenhum fluxo publicado", "Crie um arquivo em workflows/.")
            : h("div", { class: "lista" }, names.map((name) =>
                h("div", { class: "lista-item" },
                  h("div", {},
                    h("div", { class: "title", style: "font-size: 14.5px" }, name),
                    h("div", { class: "card-meta mono" }, `workflows/${name}.yml`)),
                  h("button", { class: "btn btn-sm", type: "button", onclick: () => runWorkflow(name) }, "Executar")))),
        ),
        h("div", { class: "card" },
          h("h3", { class: "title" }, "Execuções de fluxo"),
          runs.length === 0
            ? emptyState("Nenhuma execução de fluxo", "Rode um fluxo para ver o resultado por etapa.")
            : h("table", { class: "table", style: "margin-top:12px" },
                h("thead", {}, h("tr", {}, h("th", {}, "Fluxo"), h("th", {}, "Status"), h("th", {}, "Etapas"))),
                h("tbody", {}, runs.map((run) =>
                  h("tr", {},
                    h("td", { class: "mono" }, String(run.name || "—")),
                    h("td", {}, statusPill(run.status || "—")),
                    h("td", { class: "muted" },
                      Object.entries(run.nodes || {}).map(([id, status]) => `${id}: ${status}`).join(" · ") || "—")))))),
      );
    } catch (error) {
      content.replaceChildren(h("div", { class: "empty" }, "Falha ao carregar: " + error.message));
    }
  }

  async function runWorkflow(name) {
    try {
      const run = await postWorkflowRun(name, { inputs: {} });
      toast(`Fluxo ${name} iniciado.`);
      openDrawer({
        eyebrow: "Fluxo",
        title: name,
        body: h("div", { class: "stack" },
          h("p", { class: "mono faint" }, `execução ${run.id}`),
          h("p", {}, `Status: ${run.status}`),
          h("dl", { class: "kv" }, Object.entries(run.nodes || {}).flatMap(([id, status]) => [h("dt", {}, id), h("dd", {}, status)]))),
        foot: h("button", { class: "btn", type: "button", "data-close": "drawer" }, "Fechar"),
      });
      renderWorkflows();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ---------------- plugins ---------------- */

  async function renderPlugins() {
    const content = $("#content");
    content.replaceChildren(skeleton(2));
    try {
      const plugins = /** @type {Plugin[]} */ (await api("/api/plugins"));
      const cartaoDeInstalacao = cartaoInstalarPlugin();
      if (!plugins.length) {
        content.replaceChildren(
          emptyState("Nenhum plugin instalado", "Instale um JAR ou uma pasta de plugin para começar."),
          cartaoDeInstalacao);
        return;
      }
      content.replaceChildren(
        cartaoDeInstalacao,
        h("div", { class: "card-grid" },
          plugins.map((plugin) => {
            const total = (plugin.automations || []).length;
            return h("article", { class: "card" },
              h("div", { class: "card-head" },
                h("div", { style: "min-width: 0" },
                  h("h3", { class: "title" }, plugin.name),
                  h("p", { class: "card-meta mono" }, `${plugin.id} · v${plugin.version}`)),
                statusPill(plugin.state)),
              h("p", { class: "muted small", style: "margin-top: 10px" },
                plugin.description || "Sem descrição."),
              h("p", { class: "card-ops" },
                `${total} ${total === 1 ? "automação" : "automações"}` +
                  (total ? " · " + (plugin.automations || []).map((id) => id.split(".").pop()).join(" · ") : "")),
              h("div", { class: "card-foot" },
                h("span", { class: "faint small" }, plugin.state === "ENABLED" ? "recebendo execuções" : "sem execuções"),
                h("span", { class: "row", style: "gap: 8px" },
                  h("button", {
                    class: "btn btn-sm",
                    type: "button",
                    onclick: () => pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable"),
                  }, plugin.state === "ENABLED" ? "Desabilitar" : "Habilitar"),
                  h("button", {
                    class: "btn btn-sm btn-danger",
                    type: "button",
                    onclick: () => removePlugin(plugin),
                  }, "Remover"))));
          })),
      );
    } catch (error) {
      content.replaceChildren(emptyState("Falha ao carregar", error.message));
    }
  }

  /** Instalação sem curl: valida o caminho e instala, com feedback no lugar. */
  function cartaoInstalarPlugin() {
    const campo = h("input", {
      type: "text",
      id: "install-path",
      placeholder: "C:\\build\\meu-plugin-1.0.0.jar ou C:\\plugins\\meu-plugin",
      "aria-label": "Caminho do plugin",
      autocomplete: "off",
      spellcheck: "false",
    });
    const feedback = h("p", { class: "feedback", "aria-live": "polite" });
    const validar = h("button", { class: "btn btn-sm", type: "button" }, "Validar");
    const instalar = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Instalar");

    const definirFeedback = (texto, tipo) => {
      feedback.textContent = texto || "";
      feedback.className = "feedback" + (tipo ? " " + tipo : "");
    };

    /** @param {string} acao */
    const executar = async (acao) => {
      const caminho = campo.value.trim();
      if (!caminho) {
        definirFeedback("Informe o caminho do JAR ou da pasta do plugin.", "err");
        campo.focus();
        return;
      }
      const botao = acao === "install" ? instalar : validar;
      botao.classList.add("ocupado");
      botao.disabled = true;
      definirFeedback(acao === "install" ? "Instalando…" : "Validando…");
      try {
        if (acao === "install") {
          const plugin = await api("/api/plugins/install", { method: "POST", body: { path: caminho } });
          toast(`Plugin ${plugin.name} instalado.`);
          renderPlugins();
          loadConnection();
          return;
        }
        const resultado = await api("/api/plugins/validate", { method: "POST", body: { path: caminho } });
        const detalhes = [
          resultado.id ? `id ${resultado.id}` : null,
          resultado.version ? `v${resultado.version}` : null,
          resultado.kind ? resultado.kind : null,
          Array.isArray(resultado.automations) ? `${resultado.automations.length} automação(ões)` : null,
        ].filter(Boolean).join(" · ");
        definirFeedback(`Plugin válido. ${detalhes}`, "ok");
      } catch (error) {
        definirFeedback(error.message, "err");
      } finally {
        botao.classList.remove("ocupado");
        botao.disabled = false;
      }
    };

    validar.addEventListener("click", () => executar("validate"));
    instalar.addEventListener("click", () => executar("install"));
    campo.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); executar("install"); }
    });

    return h("section", { class: "card", style: "margin-bottom: 16px" },
      h("div", { class: "card-head" },
        h("div", {},
          h("h3", { class: "title" }, "Instalar plugin"),
          h("p", { class: "muted small", style: "margin-top: 2px" }, "JAR ou pasta com plugin.yml. O SIA valida antes de carregar.")),
        null),
      h("div", { class: "field-inline" },
        h("div", { class: "field" }, h("label", { class: "field-label", for: "install-path" }, "Caminho"), campo),
        validar,
        instalar),
      feedback);
  }

  async function pluginAction(plugin, action) {
    try {
      await api(`/api/plugins/${plugin.id}/${action}`, { method: "POST" });
      toast(action === "enable" ? "Plugin habilitado." : "Plugin desabilitado.");
      renderPlugins();
      loadConnection();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function removePlugin(plugin) {
    if (!confirm(`Remover ${plugin.name}? O plugin deixa de estar disponível até ser instalado de novo.`)) return;
    try {
      await api(`/api/plugins/${plugin.id}/uninstall`, { method: "POST" });
      toast("Plugin removido.");
      renderPlugins();
      loadConnection();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ---------------- drawer ---------------- */

  function openDrawer({ eyebrow, title, body, foot }) {
    $("#drawer-eyebrow").textContent = eyebrow || "";
    $("#drawer-title").textContent = title || "";
    $("#drawer-body").replaceChildren(body);
    const footer = $("#drawer-foot");
    footer.replaceChildren();
    if (foot) footer.append(foot);
    $("#drawer").hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeDrawer() {
    $("#drawer").hidden = true;
    document.body.style.overflow = "";
    clearInterval(state.timer);
  }

  document.addEventListener("click", (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.closest("[data-close='drawer']")) closeDrawer();
  });

  window.addEventListener("resize", () => {
    if ($(".plugin-screen")) ajustarAlturaDaTela();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (state.view === "plugin" && location.hash.includes("tab=painel")) {
        const alvo = location.hash.match(/^#\/plugin\/([^?]+)/);
        if (alvo) {
          abrirPlugin(decodeURIComponent(alvo[1]), "visao");
          return;
        }
      }
      if (!$("#drawer").hidden) closeDrawer();
      return;
    }
    // "/" foca a busca do histórico, como em ferramentas de operação
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const alvo = /** @type {HTMLElement} */ (event.target);
      const digitando = /^(input|textarea|select)$/i.test(alvo.tagName);
      if (digitando) return;
      const busca = $("#content .toolbar input");
      if (busca) {
        event.preventDefault();
        /** @type {HTMLInputElement} */ (busca).focus();
      }
    }
  });

  /* ---------------- boot ---------------- */

  async function boot() {
    try {
      const health = await api("/api/health");
      state.health = health;
      authMode = health.auth;
      // sem login configurado: entra direto
      if (authMode === "none") {
        startApp();
        return;
      }
      if (state.token) {
        startApp();
        return;
      }
    } catch (error) {
      // 401 esperado quando auth=dev e ainda nao ha chave
    }
    showLogin();
  }

  boot();
})();
