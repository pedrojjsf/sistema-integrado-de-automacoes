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
   *   recentFailures: number,
   *   agendaCatalogo: null | { automations: Automation[], workflows: any[], plugins: Plugin[] },
   *   agendaRascunho: null | { automation: string, params: Record<string, string>, summary: {label: string, value: string}[], name: string, replace: string | null },
   *   agendaParaPainel: null | { id: string, name: string, automation: string, params: Record<string, string> },
   *   agendaTimer: number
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
    agendaCatalogo: null,
    agendaRascunho: null,
    agendaParaPainel: null,
    agendaTimer: 0,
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
    let response;
    try {
      response = await fetch(path, {
        ...options,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new Error("Não consegui falar com o SIA. Confira se ele está aberto e se a rede está funcionando.");
    }
    if (response.status === 401 || response.status === 403) {
      // auth.mode=none nao tem login: 403 ali e permissao de papel, nao sessao
      if (response.status === 401 && authMode !== "none") {
        state.token = "";
        localStorage.removeItem(TOKEN_KEY);
        showLogin("Sua sessão terminou. Entre de novo com a chave de acesso.");
      }
      throw new Error(response.status === 401
        ? "Sua sessão terminou. Entre de novo com a chave de acesso."
        : "Sua chave de acesso não permite fazer isso. Peça a quem cuida do SIA.");
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) throw new Error(mensagemDoServidor(response.status, data));
    return data;
  }

  /** Traduz a resposta de erro do daemon para algo que dá para agir. */
  function mensagemDoServidor(status, data) {
    const bruto = String((data && (data.error || data.message || data.mensagem)) || "").trim();
    if (status >= 500 || bruto === "erro interno") {
      return "Algo deu errado do lado do SIA. Tente de novo em instantes; se continuar, veja o Histórico.";
    }
    if (bruto === "corpo da requisicao invalido" || bruto.startsWith("JSON invalido")) {
      return "Alguns dados não vieram no formato esperado. Revise os campos e tente de novo.";
    }
    if (bruto) return bruto.charAt(0).toUpperCase() + bruto.slice(1);
    return status === 404 ? "Não encontrei isso no SIA. Talvez tenha sido removido." : "Não deu certo desta vez. Tente de novo.";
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

  /**
   * Aviso curto no canto da tela. Com `acao`, mostra um botão (ex.: Desfazer) e fica mais tempo;
   * passar o mouse ou o foco segura o aviso na tela.
   * @param {string} message
   * @param {"info" | "error"} [kind]
   * @param {{ rotulo: string, executar: () => void, aoSumir?: () => void }} [acao]
   */
  function toast(message, kind = "info", acao) {
    const node = $("#toast");
    const botao = /** @type {HTMLButtonElement} */ ($("#toast-action"));
    if (node._aoSumir) { const anterior = node._aoSumir; node._aoSumir = null; anterior(); }
    $("#toast-msg").textContent = message;
    node.className = `toast${kind === "error" ? " error" : ""}`;
    node.setAttribute("role", kind === "error" ? "alert" : "status");
    node.hidden = false;
    botao.hidden = !acao;
    botao.onclick = null;
    node._aoSumir = acao && acao.aoSumir ? acao.aoSumir : null;
    if (acao) {
      botao.textContent = acao.rotulo;
      botao.onclick = () => {
        node._aoSumir = null;
        esconder();
        acao.executar();
      };
    }
    const tempo = acao ? 7000 : kind === "error" ? 6500 : 4200;
    function esconder() {
      clearTimeout(node._timer);
      node.hidden = true;
      if (node._aoSumir) { const fim = node._aoSumir; node._aoSumir = null; fim(); }
    }
    const agendar = () => { clearTimeout(node._timer); node._timer = setTimeout(esconder, tempo); };
    node.onmouseenter = () => clearTimeout(node._timer);
    node.onmouseleave = agendar;
    node.onfocusin = () => clearTimeout(node._timer);
    node.onfocusout = agendar;
    agendar();
  }

  /** Se há uma ação esperando o "Desfazer" expirar, conclui agora (troca de tela, aba fechando). */
  function concluirPendente() {
    const node = $("#toast");
    if (!node || !node._aoSumir) return;
    const fim = node._aoSumir;
    node._aoSumir = null;
    clearTimeout(node._timer);
    node.hidden = true;
    fim();
  }
  window.addEventListener("pagehide", concluirPendente);

  /**
   * Confirmação dentro do SIA (no lugar do confirm() do navegador), com o nome da ação no botão.
   * @param {{ titulo: string, texto: string, sim: string, nao?: string, perigo?: boolean }} opcoes
   * @returns {Promise<boolean>}
   */
  function confirmar({ titulo, texto, sim, nao = "Cancelar", perigo = false }) {
    const dialogo = /** @type {HTMLDialogElement} */ ($("#confirmacao"));
    $("#confirmacao-titulo").textContent = titulo;
    $("#confirmacao-texto").textContent = texto;
    const botaoSim = $("#confirmacao-sim");
    botaoSim.textContent = sim;
    botaoSim.className = "btn " + (perigo ? "btn-danger-solid" : "btn-primary");
    $("#confirmacao-nao").textContent = nao;
    dialogo.returnValue = "";
    return new Promise((resolve) => {
      dialogo.addEventListener("close", () => resolve(dialogo.returnValue === "sim"), { once: true });
      dialogo.showModal();
      /** @type {HTMLElement} */ ($("#confirmacao-nao")).focus(); // o padrão é o caminho seguro
    });
  }

  const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

  /** Busca sem se importar com acento nem maiúscula: "simples nacional" acha "Simples Nacional". */
  const semAcento = (texto) => String(texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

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

  /** "agora há pouco", "há 5 minutos", "há 3 horas", "ontem", "há 4 dias". */
  function tempoAtras(iso) {
    const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (min < 1) return "agora há pouco";
    if (min < 60) return min === 1 ? "há 1 minuto" : `há ${min} minutos`;
    const horas = Math.round(min / 60);
    if (horas < 24) return horas === 1 ? "há 1 hora" : `há ${horas} horas`;
    const dias = Math.round(horas / 24);
    if (dias === 1) return "ontem";
    return `há ${dias} dias`;
  }
  const shortId = (id) => (id ? `${id.slice(0, 8)}…` : "—");
  const duration = (run) => {
    if (!run.startedAt) return "—";
    const end = run.finishedAt ? new Date(run.finishedAt).getTime() : Date.now();
    const ms = Math.max(0, end - new Date(run.startedAt).getTime());
    if (ms < 1000) return "menos de 1 s";
    if (ms < 60000) return `${Math.round(ms / 1000)} s`;
    const min = Math.floor(ms / 60000);
    const seg = Math.round((ms % 60000) / 1000);
    return seg ? `${min} min ${seg} s` : `${min} min`;
  };

  /** [classe, rótulo] por status — a tela fala português, o código continua em inglês. */
  const STATUS = {
    SUCCESS: ["pill-success", "Concluída"],
    RUNNING: ["pill-warning", "Rodando"],
    QUEUED: ["pill-neutral", "Na fila"],
    FAILURE: ["pill-danger", "Falhou"],
    FAILED: ["pill-danger", "Falhou"],
    TIMEOUT: ["pill-danger", "Tempo esgotado"],
    CANCELLED: ["pill-neutral", "Cancelada"],
    SKIPPED: ["pill-neutral", "Pulada"],
    ENABLED: ["pill-success", "Ativo"],
    DISABLED: ["pill-neutral", "Desligado"],
  };

  function statusPill(status, rotulo) {
    const [classe, nome] = STATUS[status] || ["pill-neutral", status || "—"];
    return h("span", { class: `pill ${classe}` }, rotulo || nome);
  }

  /** "manual", "agenda"... — de onde veio a execução, quando não há uma pessoa. */
  function origemDaExecucao(run) {
    if (run.actor) return run.actor;
    const mapa = { MANUAL: "manual", SCHEDULE: "agenda", SCHEDULED: "agenda", WORKFLOW: "fluxo", API: "integração" };
    return mapa[String(run.trigger || "").toUpperCase()] || run.trigger || "—";
  }

  const EXPLAIN = {
    PERMISSION_DENIED: "O plugin tentou usar algo que não foi liberado para ele. Fale com quem instalou o plugin.",
    BOT_BANCO_OCUPADO: "O programa externo está aberto. Feche-o e execute de novo.",
    BOT_TIMEOUT: "Demorou mais que o limite. Confira a internet e tente de novo.",
    TIMEOUT: "Demorou mais que o limite de tempo e foi interrompida.",
    PLUGIN_TIMEOUT: "O plugin não respondeu a tempo. Tente de novo em instantes.",
    PLUGIN_ERROR: "O plugin encontrou um problema.",
  };

  function explainRun(run) {
    const frase = (texto) => {
      const limpo = String(texto || "").trim();
      return limpo && !/[.!?]$/.test(limpo) ? limpo + "." : limpo;
    };
    if (!run.errorCode) return frase(run.message);
    // primeiro o que aconteceu (do plugin), depois o que fazer
    return [frase(run.message), EXPLAIN[run.errorCode] || `Código do erro: ${run.errorCode}.`].filter(Boolean).join(" ");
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
    }
    mostrarAcessos();
    aplicarHash();
  }

  /** O item "Acessos" só aparece para quem administra. */
  async function mostrarAcessos() {
    const link = $("#nav-acessos");
    if (!link) return;
    try {
      const eu = /** @type {{ canManageAccess: boolean }} */ (await api("/api/me"));
      link.hidden = !eu.canManageAccess;
    } catch {
      link.hidden = true;
    }
  }

  /* ---------------- acessos ---------------- */

  const PAPEIS = {
    viewer: ["Acompanha", "vê o que rodou, não executa"],
    operator: ["Opera", "executa rotinas e acompanha"],
    admin: ["Administra", "tudo, inclusive agendas, plugins e chaves"],
  };

  async function renderAcessos() {
    const content = $("#content");
    content.replaceChildren(skeleton(2));
    try {
      const listas = h("div");
      await preencherChaves(listas);
      const aviso = authMode === "chaves"
        ? null
        : h("p", { class: "muted small", style: "margin-bottom: 12px" },
            authMode === "none"
              ? "O SIA está no modo sem login (só neste computador). As chaves passam a valer quando ele for aberto para a rede com auth.mode: chaves."
              : "As chaves criadas aqui já valem junto com as do arquivo de configuração. Depois de entregar uma chave para cada pessoa, troque para auth.mode: chaves e apague as antigas do arquivo.");
      content.replaceChildren(
        ...(aviso ? [aviso] : []),
        cartaoNovaChave(() => preencherChaves(listas)),
        listas);
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui carregar as chaves", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("acessos") }));
    }
  }

  async function preencherChaves(listas) {
    const chaves = /** @type {any[]} */ (await api("/api/access-keys"));
    const ativas = chaves.filter((c) => c.active);
    const revogadas = chaves.filter((c) => !c.active);
    listas.replaceChildren(
      h("section", { class: "card", style: "margin-top: 16px" },
        h("h3", { class: "title" }, `Em uso (${ativas.length})`),
        ativas.length
          ? h("div", { class: "lista-chaves" }, ativas.map(linhaChave))
          : h("p", { class: "muted small" }, "Nenhuma chave ativa.")),
      revogadas.length
        ? h("details", { class: "card", style: "margin-top: 16px" },
            h("summary", {}, `Revogadas (${revogadas.length})`),
            h("div", { class: "lista-chaves" }, revogadas.map(linhaChave)))
        : "");
  }

  function linhaChave(chave) {
    const [papel, explica] = PAPEIS[chave.role] || [chave.role, ""];
    const uso = chave.lastUsedAt ? `usada ${tempoAtras(chave.lastUsedAt)}` : "ainda não usada";
    return h("div", { class: "row", style: "justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border, #e5e5e5)" },
      h("div", { style: "min-width: 0" },
        h("strong", {}, chave.name),
        h("p", { class: "muted small" },
          h("span", { class: "mono" }, chave.prefix + "…"),
          ` · ${papel} (${explica}) · criada ${tempoAtras(chave.createdAt)}`,
          chave.active ? ` · ${uso}` : ` · revogada ${tempoAtras(chave.revokedAt)}`)),
      chave.active
        ? h("button", { class: "btn btn-sm btn-danger", type: "button", "aria-label": `Revogar a chave de ${chave.name}`,
            onclick: () => revogarChave(chave) }, "Revogar")
        : null);
  }

  async function revogarChave(chave) {
    const ok = await confirmar({
      titulo: `Revogar a chave de ${chave.name}?`,
      texto: "Quem usa essa chave perde o acesso na hora. Não dá para desfazer: se precisar, crie uma chave nova.",
      sim: "Revogar",
      perigo: true,
    });
    if (!ok) return;
    try {
      await api(`/api/access-keys/${encodeURIComponent(chave.id)}/revoke`, { method: "POST" });
      toast(`Chave de ${chave.name} revogada.`);
      renderAcessos();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /** @param {() => Promise<void>} aoCriar */
  function cartaoNovaChave(aoCriar) {
    const nome = h("input", { type: "text", id: "chave-nome", placeholder: "Nome de quem vai usar (ex.: Camila)", maxlength: "80", autocomplete: "off", "aria-label": "Nome" });
    const papel = h("select", { "aria-label": "O que a pessoa pode fazer" },
      Object.entries(PAPEIS).map(([valor, [rotulo, explica]]) =>
        h("option", { value: valor, selected: valor === "operator" ? "" : null }, `${rotulo} — ${explica}`)));
    const resultado = h("div", { "aria-live": "polite" });
    const criar = h("button", { class: "btn btn-sm btn-primary", type: "submit" }, "Criar chave");
    const form = h("form", { class: "row", style: "gap: 8px; flex-wrap: wrap; margin-top: 10px" }, nome, papel, criar);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      criar.disabled = true;
      try {
        const criada = /** @type {any} */ (await api("/api/access-keys", {
          method: "POST",
          body: { name: /** @type {HTMLInputElement} */ (nome).value, role: /** @type {HTMLSelectElement} */ (papel).value },
        }));
        const campo = h("input", { type: "text", readonly: "", class: "mono", value: criada.secret, style: "flex: 1; min-width: 280px", "aria-label": "Chave criada" });
        const copiar = h("button", { class: "btn btn-sm", type: "button", onclick: async () => {
          try { await navigator.clipboard.writeText(criada.secret); toast("Chave copiada."); }
          catch { /** @type {HTMLInputElement} */ (campo).select(); toast("Selecionei a chave: copie com Ctrl+C."); }
        } }, "Copiar");
        resultado.replaceChildren(h("div", { class: "card", style: "margin-top: 12px; border-color: var(--warning, #b7791f)" },
          h("strong", {}, `Chave de ${criada.name}`),
          h("p", { class: "muted small" }, "Copie agora e entregue só para essa pessoa. Ela não aparece de novo: se perder, revogue e crie outra."),
          h("div", { class: "row", style: "gap: 8px; margin-top: 8px" }, campo, copiar)));
        /** @type {HTMLInputElement} */ (nome).value = "";
        await aoCriar();
      } catch (error) {
        resultado.replaceChildren(h("p", { class: "feedback error" }, error.message));
      } finally {
        criar.disabled = false;
      }
    });
    return h("section", { class: "card" },
      h("h3", { class: "title" }, "Nova chave"),
      h("p", { class: "muted small" }, "Cada pessoa entra no SIA com a própria chave. O histórico mostra quem executou cada rotina."),
      form,
      resultado);
  }

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    // aceita a chave colada com espaços, aspas ou com "Bearer " na frente
    const token = $("#token-input").value.trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return;
    state.token = token;
    const botao = /** @type {HTMLButtonElement} */ ($("#login-form button[type=submit]"));
    botao.classList.add("ocupado");
    botao.disabled = true;
    try {
      await api("/api/health");
      localStorage.setItem(TOKEN_KEY, token);
      $("#login-error").hidden = true;
      startApp();
    } catch (error) {
      state.token = "";
      const recusada = String(error.message).startsWith("Sua sessão");
      showLogin(recusada ? "Essa chave não foi aceita. Confira se copiou ela inteira." : error.message);
      /** @type {HTMLInputElement} */ ($("#token-input")).select();
    } finally {
      botao.classList.remove("ocupado");
      botao.disabled = false;
    }
  });

  const encerrarSessao = () => {
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    showLogin();
  };
  const botaoSair = $("#logout");
  if (botaoSair) botaoSair.addEventListener("click", encerrarSessao);

  /* ---------------- navegação ---------------- */

  const VIEWS = {
    painel: { label: "Painel", eyebrow: "", title: saudacao, subtitle: "Um resumo do que o SIA fez e do que pede a sua atenção.", actionLabel: "Executar uma rotina", actionGo: "automacoes", render: renderPainel },
    automacoes: { label: "Automações", title: "O que o SIA sabe fazer", subtitle: "Escolha uma rotina para abrir a tela dela.", actionLabel: "Gerenciar plugins", actionGo: "plugins", render: renderAutomacoes },
    historico: { label: "Histórico", title: "Histórico de execuções", subtitle: "O que rodou, quando, por quem e como terminou.", actionLabel: "Executar uma rotina", actionGo: "automacoes", render: renderHistorico },
    agendas: { label: "Agendas", title: "Rotinas agendadas", subtitle: "O que o SIA roda sozinho, no horário que você escolher.", actionLabel: "Executar uma rotina", actionGo: "automacoes", render: renderAgendas },
    workflows: { label: "Fluxos", title: "Fluxos", subtitle: "Várias rotinas em sequência, uma depois da outra.", actionLabel: "Executar uma rotina", actionGo: "automacoes", render: renderWorkflows },
    plugins: { label: "Plugins", title: "Plugins", subtitle: "O que está instalado no SIA. Ligue, desligue ou instale um novo.", actionLabel: "Instalar plugin", render: renderPlugins },
    acessos: { label: "Acessos", title: "Chaves de acesso", subtitle: "Uma chave para cada pessoa. Revogue na hora quando alguém sair ou perder a chave.", actionLabel: "Nova chave", render: renderAcessos },
  };

  /**
   * Navega e mantém o estado na URL: filtros do histórico e do painel ficam no hash,
   * então voltar/avançar do navegador e um link colado no chat funcionam.
   * @param {string} view
   * @param {Record<string, string>} [params]
   */
  function navigate(view, params) {
    if (!VIEWS[view]) view = "painel";
    concluirPendente();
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
    $("#view-eyebrow").textContent = config.eyebrow === "" ? dataDeHoje() : `${config.eyebrow || config.label} · ${dataDeHoje()}`;
    $("#view-title").textContent = typeof config.title === "function" ? config.title() : config.title;
    document.title = `${config.label} · SIA`;
    $("#view-subtitle").textContent = config.subtitle || "";
    const crumb = $("#crumb");
    if (crumb) crumb.textContent = config.label;
    const acao = $("#view-action");
    if (acao) {
      acao.textContent = config.actionLabel || "Executar uma rotina";
      acao.onclick =
        view === "plugins"
          ? () => {
              const campo = $("#install-path");
              if (campo) campo.focus();
            }
          : view === "acessos"
            ? () => {
                const campo = $("#chave-nome");
                if (campo) campo.focus();
              }
            : () => navigate(config.actionGo || "automacoes");
    }
    marcarNavegacao(view);
    loadConnection();
    config.render();
    agendarAtualizacao(view);
  }

  /** "segunda-feira, 8 de dezembro". */
  function dataDeHoje() {
    return new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  }

  /** "Bom dia.", "Boa tarde.", "Boa noite." — pelo relógio de quem está olhando. */
  function saudacao() {
    const hora = new Date().getHours();
    return hora < 5 ? "Boa noite." : hora < 12 ? "Bom dia." : hora < 18 ? "Boa tarde." : "Boa noite.";
  }

  /** Destaca o item do menu e avisa leitores de tela qual é a página atual. */
  function marcarNavegacao(view) {
    $$(".nav a").forEach((link) => {
      const atual = link.dataset.view === view;
      link.classList.toggle("active", atual);
      if (atual) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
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

  const viewRefresh = $("#view-refresh");
  if (viewRefresh) viewRefresh.addEventListener("click", () => navigate(state.view));

  async function loadConnection() {
    const dot = $("#conn-dot");
    const label = $("#conn-label");
    const titulo = $("#conn-title");
    try {
      const [health, recentes] = /** @type {[Health, Run[]]} */ (
        await Promise.all([api("/api/health"), api("/api/runs?limit=30")])
      );
      state.health = health;
      dot.className = "status-dot on";
      if (titulo) titulo.textContent = "SIA no ar";
      label.textContent = authMode === "none" ? `neste computador · v${health.version}` : `conectado · v${health.version}`;
      const versao = $("#footer-version");
      if (versao) versao.textContent = `v${health.version}`;
      atualizarBadgeDeFalhas(recentes || []);
    } catch {
      dot.className = "status-dot off";
      if (titulo) titulo.textContent = "Sem conexão";
      label.textContent = "tentando de novo…";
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

      const verFalhas = () => {
        state.historicoFiltro = { busca: "", status: "FAILURE", periodo: "TODOS" };
        navigate("historico");
      };
      const destaque = destaqueDoPainel(health, todas, ultima, verFalhas);

      content.replaceChildren(
        /* o que importa agora, em uma frase */
        h("section", { class: "hero-card" + (destaque.tom ? " " + destaque.tom : "") },
          h("span", { class: "orbit-one", "aria-hidden": "true" }),
          h("span", { class: "orbit-two", "aria-hidden": "true" }),
          h("div", { class: "hero-content" },
            h("span", { class: "hero-eyebrow" }, h("span", { class: "pulse" }), destaque.selo),
            h("h2", {}, destaque.titulo),
            h("p", {}, destaque.texto),
            h("div", { class: "hero-meta" },
              h("span", {}, icone(ICONE_CAMADAS),
                `${habilitados.length} de ${plugins.length} ${plugins.length === 1 ? "plugin ligado" : "plugins ligados"}`),
              ultima
                ? h("span", {}, icone(ICONE_RELOGIO), `última execução ${tempoAtras(ultima.startedAt)}`)
                : null)),
          destaque.acao
            ? h("div", { class: "hero-actions" },
                h("button", { class: "hero-link", type: "button", onclick: destaque.acao.ir },
                  destaque.acao.rotulo, icone(ICONE_SETA)))
            : null,
          h("div", { class: "hero-orb", "aria-hidden": "true" },
            h("span", {}, icone(ICONE_RAIO)))),

        /* estatisticas */
        h("section", { class: "stats-grid" },
          statCard("blue", ICONE_PULSO, health.running ?? 0, "Rodando agora",
            (health.running ?? 0) === 0 ? "nada em andamento" : "acompanhe no Histórico"),
          statCard("teal", ICONE_PLUGIN, `${habilitados.length}/${plugins.length}`, "Plugins ligados",
            habilitados.length === plugins.length ? "todos prontos para usar" : "alguns estão desligados"),
          statCard("violet", ICONE_CAMADAS, operacoes, "Rotinas disponíveis", "para executar ou agendar"),
          statCard("green", ICONE_VERIFICA, taxa === null ? "—" : `${taxa}%`, "Deram certo",
            terminais.length ? `das últimas ${terminais.length} execuções` : "ainda sem execuções",
            verFalhas)),

        /* atividade recente */
        h("section", { class: "card" },
          h("div", { class: "card-head" },
            h("div", {},
              h("h3", { class: "title" }, "Atividade recente"),
              h("p", { class: "muted small", style: "margin-top: 2px" }, "As últimas execuções, atualizadas sozinhas")),
            h("div", { class: "row", style: "gap: 10px" },
              h("span", { class: "live" }, h("span", { class: "dot", "aria-hidden": "true" }), "ao vivo"),
              h("button", { class: "btn btn-sm", type: "button", onclick: () => navigate("historico") }, "Ver histórico completo"))),
          recentes.length === 0
            ? emptyState("Nada rodou por aqui ainda", "Quando você executar uma rotina, ela aparece aqui com o resultado.",
                { rotulo: "Escolher uma rotina", ir: () => navigate("automacoes") })
            : runsTable(recentes)),

        /* proximos passos + saude */
        h("div", { class: "side-grid" },
          cartaoProximosPassos(plugins, habilitados, todas),
          cartaoSaude(health, plugins, taxa)));
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui carregar o painel", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("painel") }));
    }
  }

  /** A frase do topo do painel: o que mais importa agora, com o próximo passo. */
  function destaqueDoPainel(health, runs, ultima, verFalhas) {
    const desde = ultimaVisitaAoHistorico();
    const falhasNovas = runs.filter((run) => run.status === "FAILURE" && run.startedAt && new Date(run.startedAt).getTime() > desde);
    const rodando = health.running ?? 0;
    const avisos = (health.failures || []).length;
    if (avisos) {
      return {
        tom: "atencao", selo: "Precisa de atenção",
        titulo: avisos === 1 ? "Um plugin não carregou." : `${avisos} plugins não carregaram.`,
        texto: "As rotinas deles ficam indisponíveis até isso ser resolvido. Veja o motivo em Plugins.",
        acao: { rotulo: "Ver plugins", ir: () => navigate("plugins") },
      };
    }
    if (falhasNovas.length) {
      return {
        tom: "atencao", selo: "Precisa de atenção",
        titulo: falhasNovas.length === 1 ? "Uma execução falhou." : `${falhasNovas.length} execuções falharam.`,
        texto: "Desde a sua última visita ao Histórico. Abra para ver o motivo e executar de novo.",
        acao: { rotulo: "Ver o que houve", ir: verFalhas },
      };
    }
    if (rodando) {
      return {
        selo: "Trabalhando",
        titulo: rodando === 1 ? "Uma rotina está rodando agora." : `${rodando} rotinas estão rodando agora.`,
        texto: "Pode seguir com o seu trabalho: o resultado fica no Histórico quando terminar.",
        acao: { rotulo: "Acompanhar", ir: () => navigate("historico") },
      };
    }
    if (ultima) {
      const ok = ultima.status === "SUCCESS";
      return {
        selo: "Tudo certo",
        titulo: ok ? "Tudo em dia por aqui." : "Nada pendente no momento.",
        texto: ok
          ? `A última execução terminou ${tempoAtras(ultima.finishedAt || ultima.startedAt)} e deu certo.`
          : "Nenhuma falha nova desde a sua última visita ao Histórico.",
        acao: { rotulo: "Executar uma rotina", ir: () => navigate("automacoes") },
      };
    }
    return {
      selo: "Pronto para começar",
      titulo: "Vamos rodar a primeira rotina?",
      texto: "Escolha uma automação, preencha o que ela pede e acompanhe o resultado por aqui.",
      acao: { rotulo: "Escolher uma rotina", ir: () => navigate("automacoes") },
    };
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
      title: "Ver as execuções que falharam",
      onclick: onClick,
    }, ...corpo);
  }

  /** "Próximos passos" — os três primeiros passos do core, com progresso real. */
  function cartaoProximosPassos(plugins, habilitados, runs) {
    const passos = [
      { titulo: "Conheça as rotinas", desc: "Veja o que o SIA já sabe fazer", feito: plugins.length > 0, ir: () => navigate("automacoes") },
      { titulo: "Ligue e configure um plugin", desc: "Informe os dados que ele precisa, como e-mail e pastas", feito: habilitados.length > 0, ir: () => navigate("plugins") },
      { titulo: "Execute a primeira rotina", desc: "O resultado aparece aqui e no Histórico", feito: runs.length > 0, ir: () => navigate("automacoes") },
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
        feitos === 3 ? "Tudo pronto. Você já pode agendar as rotinas para rodarem sozinhas." : "Três passos para deixar o SIA trabalhando por você."),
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
              h("strong", {}, habilitados[0].name),
              h("span", { class: "muted small" }, "Está pronto. Abra a tela para escolher o que executar.")),
            h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: abrirPainel }, "Abrir a tela"))
        : null);
  }

  /** "Como está o SIA" — o daemon, os plugins e o quanto tem dado certo. */
  function cartaoSaude(health, plugins, taxa) {
    const avisos = (health.failures || []).length;
    return h("section", { class: "card" },
      h("p", { class: "eyebrow" }, "Como está o SIA"),
      h("div", { class: "row", style: "justify-content: space-between; margin-top: 6px" },
        h("h3", { class: "title" }, avisos ? "Precisa de atenção" : "Funcionando bem"),
        h("span", { class: "live" }, h("span", { class: "dot", "aria-hidden": "true" }), "conferido agora")),
      h("dl", { class: "kv", style: "margin-top: 14px" },
        dt("Versão"), dd("v" + health.version),
        dt("Plugins"), dd(`${plugins.filter((plugin) => plugin.state === "ENABLED").length} ligados de ${plugins.length}`),
        dt("Deram certo"), dd(taxa === null ? "ainda sem execuções" : `${taxa}% das execuções`),
        dt("Rodando agora"), dd(String(health.running ?? 0))),
      avisos
        ? h("ul", { class: "avisos" },
            health.failures.map((falha) => h("li", {}, h("span", { class: "pill pill-danger" }, "Não carregou"), h("span", {}, falha))))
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
        ? "nenhuma falha nova desde a sua última visita"
        : novas.length === 1 ? "1 execução falhou desde a sua última visita" : `${novas.length} execuções falharam desde a sua última visita`;
    badge.setAttribute("aria-label", badge.title);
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
    return h("div", { class: "skeleton", "aria-busy": "true", "aria-label": "Carregando" },
      Array.from({ length: rows || 3 }, (_, index) =>
        h("div", { class: "skeleton-row" + (index % 2 ? " w60" : " w40") })));
  }

  /**
   * Estado vazio que orienta: diz o que aconteceu e, quando dá, oferece o próximo passo.
   * @param {string} title
   * @param {string} [hint]
   * @param {{ rotulo: string, ir: () => void }} [acao]
   */
  function emptyState(title, hint, acao) {
    return h("div", { class: "empty" },
      h("strong", {}, title),
      h("span", { class: "small" }, hint || ""),
      acao ? h("button", { class: "btn btn-sm", type: "button", style: "margin-top: 10px", onclick: acao.ir }, acao.rotulo) : null);
  }

  /** @param {Run[]} runs */
  function runsTable(runs) {
    return h(
      "table",
      { class: "table", style: "margin-top:12px" },
      h("thead", {}, h("tr", {},
        h("th", { scope: "col" }, "Rotina"), h("th", { scope: "col" }, "Resultado"), h("th", { scope: "col" }, "Quando"),
        h("th", { scope: "col" }, "Duração"), h("th", { scope: "col" }, "Por"), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Ações")))),
      h("tbody", {}, runs.map((run) =>
        h("tr", {},
          h("td", {}, h("div", { class: "mono" }, run.automation),
            h("div", { class: "faint" }, shortId(run.id))),
          h("td", {}, statusPill(run.status)),
          h("td", { class: "muted" }, dateTime(run.startedAt)),
          h("td", { class: "muted" }, duration(run)),
          h("td", {}, h("span", { class: "faint" }, origemDaExecucao(run))),
          h("td", { class: "num" },
            h("button", {
              class: "link-btn",
              type: "button",
              "aria-label": `Ver detalhes de ${run.automation}, ${dateTime(run.startedAt)}`,
              onclick: (event) => openRun(run.id, event.currentTarget),
            }, "Ver detalhes"))))),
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
        content.replaceChildren(emptyState("Ainda não há rotinas por aqui",
          "As rotinas vêm dos plugins. Instale ou ligue um plugin para começar.",
          { rotulo: "Ir para Plugins", ir: () => navigate("plugins") }));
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
      content.replaceChildren(emptyState("Não consegui carregar as rotinas", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("automacoes") }));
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
      "aria-label": disabled ? `${plugin.name} (desligado)` : `Abrir a tela de ${plugin.name}`,
      "aria-disabled": disabled ? "true" : null,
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
        h("span", { class: "card-count" }, `${operations.length} ${operations.length > 1 ? "rotinas" : "rotina"}`)),
      h("p", { class: "muted small", style: "margin-top: 10px" }, plugin.description || "Este plugin não tem descrição."),
      h("p", { class: "card-ops" }, partes.join(" · ")),
      h("div", { class: "card-foot" },
        ultima
          ? h("span", { class: "row", style: "gap: 6px" },
              statusPill(ultima.status),
              h("span", { class: "faint small" }, dateTime(ultima.startedAt)))
          : h("span", { class: "faint small" }, disabled ? "desligado" : "ainda não foi executado"),
        h("span", { class: "link-btn" }, disabled ? "Ligue em Plugins" : "Abrir a tela →")));
  }

  /* ---------------- página do plugin ---------------- */

  /**
   * Abre a página do plugin (breadcrumb + cabeçalho + abas), como no protótipo.
   * A tela do plugin continua sendo a dele: "Executar operação" abre a moldura com o painel.
   */
  async function abrirPlugin(id, aba, automationId) {
    concluirPendente();
    state.view = "plugin";
    const params = new URLSearchParams();
    if (aba && aba !== "visao") params.set("tab", aba);
    if (aba === "painel" && automationId) params.set("automation", automationId);
    const consulta = params.toString();
    const hash = `#/plugin/${encodeURIComponent(id)}${consulta ? "?" + consulta : ""}`;
    if (location.hash !== hash) history.pushState(null, "", hash);
    const cabecalho = /** @type {HTMLElement | null} */ (document.querySelector(".page-header"));
    if (cabecalho) cabecalho.hidden = true;
    marcarNavegacao("automacoes");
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
          h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para Automações"),
          emptyState("Não encontrei esse plugin", "Talvez ele tenha sido removido. Veja os que estão instalados.",
            { rotulo: "Ver plugins", ir: () => navigate("plugins") }));
        return;
      }
      const crumb = $("#crumb");
      if (crumb) crumb.textContent = plugin.name;
      document.title = `${plugin.name} · SIA`;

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
        return duration({ startedAt: new Date(0).toISOString(), finishedAt: new Date(media).toISOString() });
      })();
      const ultima = meusRuns[0];
      const iniciais = plugin.name.replace(/[^A-Za-zÀ-ÿ]/g, "").slice(0, 2);

      /** @type {Array<[string, string, number?]>} */
      const abas = [
        ["visao", "Visão geral"],
        ["operacoes", "Rotinas", minhas.length],
        ["configuracoes", "Configurações"],
        ["logs", "Logs"],
      ];

      const cabecalho = h("header", { class: "plugin-hero" },
        h("div", { class: "plugin-id-tile", "aria-hidden": "true" }, iniciais),
        h("div", { style: "min-width: 0" },
          h("p", { class: "eyebrow" }, "Plugin"),
          h("h1", { class: "plugin-name" }, plugin.name),
          h("p", { class: "muted" }, plugin.description || "Este plugin não tem descrição."),
          h("div", { class: "plugin-chips" },
            statusPill(plugin.state, plugin.state === "ENABLED" ? "Ligado" : "Desligado"),
            h("span", { class: "chip" }, `versão ${plugin.version}`),
            h("span", { class: "chip" }, `${meusRuns.length} ${meusRuns.length === 1 ? "execução" : "execuções"}`),
            h("span", { class: "chip" },
              ultima && ultima.startedAt ? `última ${tempoAtras(ultima.startedAt)}` : "ainda não foi executado"))),
        h("div", { class: "plugin-actions" },
          h("button", { class: "btn", type: "button", onclick: () => abrirPlugin(plugin.id, "configuracoes") }, "Configurações"),
          h("button", {
            class: "btn btn-primary",
            type: "button",
            disabled: plugin.state !== "ENABLED" || !minhasAutomacoes.length,
            onclick: () => abrirPlugin(plugin.id, "painel", minhasAutomacoes[0] ? String(minhasAutomacoes[0].id) : undefined),
          }, "Abrir a tela")));

      const navegacao = h("nav", { class: "tabs", "aria-label": "Seções do plugin" },
        abas.map(([chave, rotulo, contagem]) =>
          h("button", {
            class: "tab" + (aba === chave ? " active" : ""),
            type: "button",
            "aria-current": aba === chave ? "page" : null,
            onclick: () => abrirPlugin(plugin.id, chave),
          }, rotulo, typeof contagem === "number" && contagem > 0 ? h("b", {}, String(contagem)) : null)));

      const automation = automationId
        ? minhasAutomacoes.find((item) => String(item.id) === String(automationId)) || minhasAutomacoes[0]
        : null;

      content.replaceChildren(
        h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para Automações"),
        cabecalho,
        navegacao,
        corpoDaAba(plugin, aba, { minhasAutomacoes, meusRuns, taxa, tempoMedio, falhas, ultima }));

      if (aba === "painel") {
        await montarTelaDoPlugin(plugin, automation);
      }
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui abrir este plugin", error.message,
        { rotulo: "Tentar de novo", ir: () => abrirPlugin(pluginId, aba, automationId) }));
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
      alvo.replaceChildren(emptyState("Não consegui carregar as configurações", error.message,
        { rotulo: "Tentar de novo", ir: () => carregarConfiguracoesPlugin(plugin, alvo) }));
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
          placeholder: campo.type === "password" ? (campo.defined ? "deixe em branco para manter a atual" : "digite a senha") : "",
          inputmode: campo.type === "number" ? "numeric" : campo.type === "email" ? "email" : null,
        });
        if (campo.type !== "password") entrada.value = campo.value || "";
        // e-mail: tira espaços e deixa minúsculo ao sair do campo (colar de outro lugar traz sujeira)
        if (campo.type === "email") {
          entrada.addEventListener("blur", () => { entrada.value = entrada.value.trim().toLowerCase(); });
        }
      }
      entradas.set(campo.key, entrada);
      grupos.get(grupo).push(h("label", { class: "field" },
        h("span", { class: "field-label" }, campo.label + (campo.required ? " *" : "")),
        entrada,
        campo.type === "password"
          ? h("span", { class: "muted small" }, campo.defined ? "Já está guardada com segurança no SIA." : "Ainda não foi informada.")
          : null,
        campo.help ? h("span", { class: "muted small" }, campo.help) : null));
    }
    const feedback = h("p", { class: "feedback" });
    feedback.setAttribute("aria-live", "polite");
    const salvar = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Salvar configurações");
    salvar.addEventListener("click", async () => {
      const values = {};
      entradas.forEach((entrada, chave) => { values[chave] = String(entrada.value).trim(); });
      // prevenção: e-mail sem @ nunca vai funcionar, avisa antes de salvar
      const emailRuim = [...entradas.entries()].find(([, entrada]) =>
        entrada.getAttribute("inputmode") === "email" && entrada.value.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(entrada.value.trim()));
      if (emailRuim) {
        feedback.className = "feedback err";
        feedback.textContent = "Esse e-mail parece incompleto. Confira se tem @ e o domínio (ex.: nome@empresa.com.br).";
        emailRuim[1].focus();
        return;
      }
      salvar.disabled = true;
      salvar.classList.add("ocupado");
      feedback.className = "feedback";
      feedback.textContent = "Salvando…";
      try {
        const r = await api(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`, { method: "POST", body: { values } });
        feedback.className = "feedback ok";
        feedback.textContent = r.secretsPersisted === false
          ? "Salvo. Mas a senha só vale até o SIA ser reiniciado: o Windows não deixou guardá-la."
          : "Pronto, configurações salvas.";
        toast("Configurações salvas.");
        carregarConfiguracoesPlugin(plugin, alvo);
      } catch (error) {
        feedback.className = "feedback err";
        feedback.textContent = error.message;
        salvar.disabled = false;
        salvar.classList.remove("ocupado");
      }
    });
    alvo.replaceChildren(
      h("h3", { class: "title" }, "Configurações do plugin"),
      h("p", { class: "muted small", style: "margin-top: 2px" }, "O que o plugin precisa para trabalhar. Senhas ficam guardadas no SIA e nunca aparecem de volta aqui."),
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
          }, "Fechar a tela")),
        h("div", { class: "plugin-screen" },
          h("iframe", {
            id: "panel-frame",
            class: "panel-frame",
            sandbox: "allow-scripts allow-forms",
            title: `Tela do plugin ${plugin.name}`,
          })));
    }

    if (aba === "operacoes") {
      return h("section", { class: "card" },
        h("h3", { class: "title" }, "Rotinas deste plugin"),
        h("p", { class: "muted small", style: "margin-top: 2px" }, "Cada rotina abre a tela do plugin, onde você escolhe o que executar."),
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
                  }, "Abrir"))))
          : emptyState("Este plugin não tem rotinas", "Ele pode servir de apoio a outros plugins."));
    }

    if (aba === "configuracoes") {
      const metadados = h("section", { class: "card" },
        h("h3", { class: "title" }, "Sobre o plugin"),
        h("dl", { class: "kv", style: "margin-top: 14px" },
          dt("Nome"), dd(plugin.name),
          dt("Identificador"), dd(plugin.id),
          dt("Versão"), dd(plugin.version),
          dt("Situação"), dd(plugin.state === "ENABLED" ? "ligado" : "desligado"),
          dt("Rotinas"), dd(String(minhasAutomacoes.length))),
        h("div", { class: "row", style: "justify-content: flex-end; margin-top: 18px; gap: 10px" },
          h("button", {
            class: "btn btn-sm",
            type: "button",
            onclick: async () => {
              await pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable");
              abrirPlugin(plugin.id, "configuracoes");
            },
          }, plugin.state === "ENABLED" ? "Desligar" : "Ligar"),
          h("button", {
            class: "btn btn-sm btn-danger",
            type: "button",
            onclick: async () => {
              if (await removePlugin(plugin)) navigate("plugins");
            },
          }, "Remover plugin")));
      if (!plugin.hasSettings) return metadados;
      const formulario = h("section", { class: "card", style: "margin-bottom: 16px" },
        h("p", { class: "muted" }, "Carregando configurações…"));
      carregarConfiguracoesPlugin(plugin, formulario);
      return h("div", {}, formulario, metadados);
    }

    if (aba === "logs") {
      return h("section", { class: "card" },
        h("div", { class: "card-head" },
          h("div", {},
            h("h3", { class: "title" }, "Execuções deste plugin"),
            h("p", { class: "muted small", style: "margin-top: 2px" }, "As 10 mais recentes. Abra uma para ver o log completo.")),
          h("button", { class: "btn btn-sm", type: "button", onclick: () => navigate("historico") }, "Ver histórico completo")),
        meusRuns.length ? runsTable(meusRuns.slice(0, 10)) : emptyState("Nenhuma execução ainda", "Quando este plugin rodar, o registro aparece aqui."));
    }

    /* visao geral (padrão) */
    const valorTaxa = taxa === null ? "—" : `${taxa}%`;
    const avaliadas = meusRuns.filter((run) => TERMINAL.has(String(run.status))).length;
    // com poucas execuções, uma falha derruba a porcentagem: não dá para julgar ainda
    const estado = taxa === null ? "ainda sem execuções"
      : avaliadas < 5 ? `poucas execuções para avaliar (${avaliadas})`
      : taxa >= 90 ? "Funcionando bem" : taxa >= 70 ? "Vale ficar de olho" : "Falhando bastante";
    const podeExecutar = plugin.state === "ENABLED" && minhasAutomacoes.length > 0;

    return h("div", { class: "plugin-grid" },
      h("div", {},
        h("section", { class: "mint-hero" },
          h("p", { class: "eyebrow" }, h("span", { class: "status-dot", "aria-hidden": "true" }), podeExecutar ? "Ligado" : "Desligado"),
          h("h3", {}, podeExecutar ? "Pronto para usar." : "Este plugin está desligado."),
          h("p", {},
            podeExecutar
              ? "Abra a tela, escolha o que executar e acompanhe o resultado ali mesmo."
              : "Ligue o plugin em Configurações para voltar a usar as rotinas dele."),
          h("div", { class: "mint-orb", "aria-hidden": "true" }, icone(ICONE_PLUGIN))),
        h("section", { class: "card", style: "margin-top: 16px" },
          h("div", { class: "card-head" },
            h("div", {},
              h("div", { class: "eyebrow" }, "Rotina principal"),
              h("h3", { class: "title", style: "margin-top: 6px" }, minhasAutomacoes[0] ? (minhasAutomacoes[0].name || minhasAutomacoes[0].id) : "Nenhuma")),
            h("span", { class: "faint small" }, ultima && ultima.startedAt ? `última vez ${tempoAtras(ultima.startedAt)}` : "ainda não foi executada")),
          minhasAutomacoes.length
            ? h("div", { class: "row", style: "justify-content: flex-end" },
                h("button", {
                  class: "btn btn-sm btn-primary",
                  type: "button",
                  disabled: plugin.state !== "ENABLED",
                  onclick: () => abrirPlugin(plugin.id, "painel", String(minhasAutomacoes[0].id)),
                }, "Abrir a tela"))
            : null)),
      h("section", { class: "card" },
        h("p", { class: "eyebrow" }, "Resumo"),
        h("h3", { class: "title", style: "margin-top: 6px" }, "Quanto tem dado certo"),
        h("div", { style: "margin-top: 14px" },
          h("span", { class: "health-value" }, valorTaxa.replace("%", ""),
            valorTaxa === "—" ? null : h("small", {}, "%")),
          h("span", { class: "health-state" }, estado)),
        h("div", { class: "progress", role: "progressbar", "aria-label": "Execuções que deram certo",
          "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(taxa === null ? 0 : taxa) },
          h("span", { style: `width: ${taxa === null ? 0 : taxa}%` })),
        h("div", { class: "mini-stats" },
          h("div", {}, h("span", {}, "Execuções"), h("strong", {}, String(meusRuns.length))),
          h("div", {}, h("span", {}, "Tempo médio"), h("strong", {}, tempoMedio)),
          h("div", {}, h("span", {}, "Falharam"), h("strong", {}, String(falhas.length))))));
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
    const modo = plugin.ui && plugin.ui.fit === "area" ? "area" : "content";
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

    const pedida = state.agendaParaPainel;
    state.agendaParaPainel = null;
    const agendaParaEstePainel = pedida && plugin.automations.includes(pedida.automation) ? pedida : null;
    frame.onload = () => {
      ajustarAlturaDaTela();
      sendToPanel({
        type: "sia:init",
        plugin: { id: plugin.id, name: plugin.name, version: plugin.version },
        fit: modo,
        automation,
        automations,
        // o painel fala com a ponte do plugin pelo console (vale de qualquer PC da rede)
        bridge: Boolean(plugin.ui && plugin.ui.bridge),
        // console aberto no proprio computador do SIA: o explorador do Windows aparece para quem clicou
        local: ["127.0.0.1", "localhost", "[::1]", "::1"].includes(location.hostname),
        // aberto por "Ajustar os dados no painel": o painel se preenche com a agenda e, ao
        // agendar de novo, atualiza esta mesma agenda
        agenda: agendaParaEstePainel,
      });
    };
    frame.src = `/api/plugins/${encodeURIComponent(plugin.id)}/ui/${plugin.ui.entry}`;
  }

  /**
   * Modo area: o painel sempre preenche a tela e a pagina nunca rola (a barra e a do painel).
   * Modo content: o painel cresce com o conteudo e a pagina rola. Nada de meia-medida.
   */
  function ajustarAlturaDaTela() {
    const tela = $(".plugin-screen");
    if (!tela) return;
    if (tela.dataset.modo === "content") {
      if (!tela.dataset.alturaFixa) tela.style.height = "480px";
      document.body.classList.remove("painel-cheio");
      return;
    }
    // area (padrao): trava a pagina e deixa o flex preencher a altura disponivel
    tela.style.height = "";
    document.body.classList.add("painel-cheio");
  }

  /** O plugin informou a altura (modo content): a partir daqui quem rola e a pagina. */
  function usarAlturaDoConteudo(altura) {
    const tela = $(".plugin-screen");
    if (!tela || tela.dataset.modo !== "content") return;
    tela.dataset.alturaFixa = "1";
    // A moldura tem borda (box-sizing: border-box): sem somar a borda, o iframe ficava 1-2px
    // menor que o conteudo e aparecia uma barra interna, alem da barra da pagina.
    const bordas = tela.offsetHeight - tela.clientHeight;
    const nova = Math.max(320, Math.ceil(altura) + bordas) + "px";
    document.body.classList.remove("painel-cheio");
    if (tela.style.height === nova) return; // nada mudou: nao pede nova conferencia (evita vaivem)
    tela.style.height = nova;
    sendToPanel({ type: "sia:fit" });
  }

  function liberarTelaCheia() {
    document.body.classList.remove("painel-cheio");
  }

  /**
   * O painel montou uma consulta e pediu "Agendar": abre o editor de agenda já preenchido. Só
   * texto simples passa; o resumo é o que a pessoa vai ler na lista de agendas.
   */
  function receberAgendaDoPainel(panel, message) {
    const automation = String(message.automation || (panel.automation && panel.automation.id) || "");
    if (!automation || !panel.plugin || !(panel.plugin.automations || []).includes(automation)) {
      toast("O painel pediu para agendar uma rotina que não é dele.", "error");
      return;
    }
    /** @type {Record<string, string>} */
    const params = {};
    for (const [k, v] of Object.entries(message.params || {})) {
      if (v !== null && v !== undefined && typeof v !== "object") params[k] = String(v);
    }
    const summary = (Array.isArray(message.summary) ? message.summary : [])
      .filter((item) => item && item.label)
      .slice(0, 30)
      .map((item) => ({ label: String(item.label), value: String(item.value ?? "") }));
    state.agendaRascunho = {
      automation, params, summary,
      name: String(message.name || ""),
      replace: message.replace ? String(message.replace) : null,
    };
    navigate("agendas");
  }

  function sendToPanel(message) {
    const frame = state.panel && state.panel.frame;
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, "*");
  }

  async function runFromPanel(automationId, params) {
    const automation = automationId || (state.panel && state.panel.automation && state.panel.automation.id);
    if (!automation) {
      sendToPanel({ type: "sia:result", status: "FAILURE", errorCode: "AUTOMATION_UNDEFINED", message: "Escolha qual rotina executar." });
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

  /** Chamada do painel a ponte do plugin, repassada pelo SIA com a chave de quem esta logado. */
  async function chamarPonte(panel, message) {
    const responder = (dados) => {
      if (panel.frame && panel.frame.contentWindow) {
        panel.frame.contentWindow.postMessage({ type: "sia:bridge-result", id: message.id, ...dados }, "*");
      }
    };
    const rota = String(message.path || "").replace(/^\/+/, "");
    if (!panel.plugin || !rota || rota.includes("..")) {
      responder({ status: 400, body: JSON.stringify({ ok: false, mensagem: "rota invalida" }) });
      return;
    }
    /** @type {Record<string, string>} */
    const headers = {};
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const metodo = message.method === "POST" ? "POST" : "GET";
    if (metodo === "POST") headers["Content-Type"] = "application/json";
    try {
      const resposta = await fetch(`/api/plugins/${encodeURIComponent(panel.plugin.id)}/bridge/${rota}`, {
        method: metodo,
        headers,
        body: metodo === "POST" ? (typeof message.body === "string" ? message.body : JSON.stringify(message.body ?? {})) : undefined,
      });
      responder({ status: resposta.status, body: await resposta.text() });
    } catch (error) {
      responder({ status: 0, erro: String((error && error.message) || error) });
    }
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
      case "sia:bridge":
        chamarPonte(panel, message);
        break;
      case "sia:schedule":
        receberAgendaDoPainel(panel, message);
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
      content.replaceChildren(emptyState("Não consegui carregar o histórico", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("historico") }));
    }
  }

  /** Aplica busca/filtros sobre as execuções já carregadas (sem bater na API a cada tecla). */
  function filtrarRuns(runs, filtro) {
    const texto = semAcento((filtro.busca || "").trim());
    const agora = Date.now();
    const janela = { HOJE: 24 * 3600e3, "7D": 7 * 24 * 3600e3, "30D": 30 * 24 * 3600e3 }[filtro.periodo];
    return runs.filter((run) => {
      if (filtro.status !== "TODOS" && run.status !== filtro.status) return false;
      if (janela && run.startedAt && agora - new Date(run.startedAt).getTime() > janela) return false;
      if (!texto) return true;
      const rotulo = (STATUS[run.status] || [])[1] || "";
      const alvo = semAcento(`${run.automation || ""} ${run.plugin || ""} ${origemDaExecucao(run)} ${run.id || ""} ${rotulo}`);
      // cada palavra precisa aparecer, em qualquer ordem: "falhou ecac" funciona
      return texto.split(/\s+/).every((parte) => alvo.includes(parte));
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
      placeholder: "Buscar rotina, pessoa, resultado ou código",
      title: "Atalho: tecla /",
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
      h("option", { value: valor, selected: filtro.status === valor }, valor === "TODOS" ? "Qualquer resultado" : STATUS[valor][1])));

    const periodo = h("select", {
      "aria-label": "Filtrar por período",
      onchange: (event) => { filtro.periodo = event.target.value; desenharHistorico(); },
    }, [["TODOS", "Qualquer data"], ["HOJE", "Últimas 24 horas"], ["7D", "Últimos 7 dias"], ["30D", "Últimos 30 dias"]]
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
          }, "Limpar filtros") : null,
          h("span", { class: "contador", "aria-live": "polite" },
            temFiltro ? `${visiveis.length} de ${todos.length}` : `${todos.length} ${todos.length === 1 ? "execução" : "execuções"}`)),
        visiveis.length === 0
          ? h("div", { style: "padding: 16px" }, temFiltro
              ? emptyState("Nada encontrado com esses filtros", "Tente outra palavra ou um período maior.",
                  { rotulo: "Limpar filtros", ir: () => { state.historicoFiltro = { busca: "", status: "TODOS", periodo: "TODOS" }; desenharHistorico(); } })
              : emptyState("Nenhuma execução ainda", "Tudo o que o SIA executar fica registrado aqui, com o resultado e o log.",
                  { rotulo: "Escolher uma rotina", ir: () => navigate("automacoes") }))
          : runsTable(visiveis)),
    );
  }

  async function openRun(runId, origem) {
    openDrawer({ eyebrow: "Execução", title: "Carregando…", body: skeleton(3), foot: null, origem });
    try {
      const [run, logs] = await Promise.all([api(`/api/runs/${runId}`), api(`/api/runs/${runId}/logs`)]);
      const body = h("div", { class: "stack" },
        h("div", { class: "row" }, statusPill(run.status), h("span", { class: "faint" }, dateTime(run.startedAt)),
          h("span", { class: "faint" }, duration(run))),
        run.message || run.errorCode ? h("div", { class: "card", style: "background:var(--surface)" },
          h("p", { class: "field-label" }, run.status === "FAILURE" ? "O que aconteceu" : "Resultado"),
          h("p", {}, explainRun(run))) : null,
        h("dl", { class: "kv" },
          dt("Rotina"), dd(run.automation),
          dt("Plugin"), dd(run.plugin),
          dt("Quem executou"), dd(origemDaExecucao(run)),
          dt("Informações usadas"), dd(run.params && run.params.length ? run.params.join(", ") : "nenhuma"),
          dt("O que gerou"), dd(run.outputs && run.outputs.length ? run.outputs.join(", ") : "nada registrado"),
          dt("Código"), dd(h("span", { class: "mono" }, String(run.id)))),
        h("div", {}, h("p", { class: "field-label", style: "margin-bottom:8px" }, "Log"),
          (logs || []).length
            ? h("div", { class: "log", tabindex: "0", "aria-label": "Log da execução" }, (logs || []).join("\n"))
            : h("p", { class: "muted small" }, "Esta execução não registrou mensagens.")));
      const foot = h("div", { class: "row", style: "justify-content:space-between;width:100%" },
        h("div", { class: "row", style: "gap: 8px" },
          h("button", {
            class: "btn btn-sm",
            type: "button",
            title: "Abre a tela do plugin nesta rotina",
            onclick: () => repetirExecucao(run),
          }, "Executar de novo"),
          h("button", {
            class: "btn btn-sm btn-ghost",
            type: "button",
            onclick: () => copiar(String(run.id), "Código da execução"),
          }, "Copiar código"),
          h("button", {
            class: "btn btn-sm btn-ghost",
            type: "button",
            onclick: () => copiar((logs || []).join("\n"), "Log"),
          }, "Copiar log")),
        h("div", { class: "row", style: "gap: 8px" },
          run.status === "RUNNING"
            ? h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: () => cancelRun(runId) }, "Interromper execução")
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
    const ok = await confirmar({
      titulo: "Interromper esta execução?",
      texto: "O que já foi feito até aqui fica salvo, mas a rotina não termina. Dá para executar de novo depois.",
      sim: "Interromper",
      nao: "Deixar rodando",
      perigo: true,
    });
    if (!ok) return;
    try {
      // a rota é POST /cancel (antes chamava DELETE, que o SIA não tem, e nada acontecia)
      await api(`/api/runs/${runId}/cancel`, { method: "POST" });
      toast("Pedido enviado. A execução para em instantes.");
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
      toast("O navegador não deixou copiar. Selecione o texto e use Ctrl+C.", "error");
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
        toast("Essa rotina não está mais disponível. O plugin pode ter sido removido.", "error");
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
      return `regra avançada (${trigger.expression})`;
    }
    if (trigger.every) {
      const segundos = Number(trigger.every);
      if (Number.isFinite(segundos)) {
        if (segundos % 3600 === 0) return segundos === 3600 ? "a cada hora" : `a cada ${segundos / 3600} horas`;
        return segundos % 60 === 0 ? `a cada ${segundos / 60} minutos` : `a cada ${segundos} segundos`;
      }
      return `a cada ${trigger.every}`;
    }
    if (trigger.type && typeof trigger.type === "string") return trigger.type.toLowerCase();
    return JSON.stringify(trigger);
  }

  async function renderAgendas() {
    const content = $("#content");
    content.replaceChildren(skeleton(3));
    try {
      const [schedules, automations, workflows, plugins] = await Promise.all([
        api("/api/schedules"), api("/api/automations"), api("/api/workflows").catch(() => []), api("/api/plugins").catch(() => [])]);
      state.agendaCatalogo = { automations, workflows, plugins };
      const lista = schedules.length === 0
        ? emptyState("Nada agendado ainda",
          "Crie uma agenda aqui ou, no painel de um plugin, monte a consulta do jeito que quiser e clique em Agendar.",
          { rotulo: "Nova agenda", ir: () => abrirEditorDeAgenda(null) })
        : h("div", { class: "agendas" }, schedules.map((schedule) => cartaoDeAgenda(schedule)));
      content.replaceChildren(
        h("div", { class: "card" },
          h("div", { class: "card-head" },
            h("div", {},
              h("h3", { class: "title" }, "Agendas"),
              h("p", { class: "muted small" }, "Cada agenda diz o que rodar, com quais dados, quando e o que fazer se algo der errado.")),
            h("button", { class: "btn btn-primary", type: "button", onclick: (ev) => abrirEditorDeAgenda(null, null, ev.currentTarget) }, "Nova agenda")),
          lista));
      // veio do painel de um plugin com "Agendar": abre o editor já preenchido
      if (state.agendaRascunho) {
        const rascunho = state.agendaRascunho;
        state.agendaRascunho = null;
        const existente = rascunho.replace ? schedules.find((s) => s.id === rascunho.replace) : null;
        abrirEditorDeAgenda(existente || null, rascunho);
      }
      // atualiza sozinho enquanto alguma agenda estiver rodando
      clearTimeout(state.agendaTimer);
      if (schedules.some((s) => s.running) && state.view === "agendas") {
        state.agendaTimer = setTimeout(() => { if (state.view === "agendas" && $("#drawer").hidden) renderAgendas(); }, 5000);
      }
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui carregar as agendas", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("agendas") }));
    }
  }

  /** Nome da rotina ou do fluxo para mostrar (nunca o id técnico, se houver nome). */
  function nomeDoAlvo(schedule) {
    if (schedule.kind === "workflow") return `Fluxo ${schedule.automation}`;
    const cat = state.agendaCatalogo || { automations: [] };
    const a = (cat.automations || []).find((x) => x.id === schedule.automation);
    return a ? a.name || a.id : schedule.automation;
  }

  function nomeDoPluginDa(automationId) {
    const cat = state.agendaCatalogo || { plugins: [] };
    const p = (cat.plugins || []).find((x) => (x.automations || []).includes(automationId));
    return p ? p.name : "";
  }

  const RESULTADO_AGENDA = {
    SUCCESS: ["pill-success", "Deu certo"],
    PARTIAL: ["pill-warning", "Em parte"],
    FAILURE: ["pill-danger", "Falhou"],
    TIMED_OUT: ["pill-danger", "Tempo esgotado"],
    REJECTED: ["pill-danger", "Recusada"],
    INTERRUPTED: ["pill-danger", "Interrompida"],
    CANCELLED: ["pill-neutral", "Cancelada"],
    SKIPPED: ["pill-neutral", "Pulada"],
    RUNNING: ["pill-warning", "Rodando"],
    RETRYING: ["pill-warning", "Tentando de novo"],
    WAITING: ["pill-warning", "Aguardando nova tentativa"],
  };

  function ultimoResultado(schedule) {
    const r = schedule.lastResult;
    if (schedule.running && (!r || r.status === "RUNNING" || r.status === "RETRYING")) {
      const parte = r && r.parts > 1 ? `, parte ${r.parts}` : "";
      const tentativa = r && r.status === "RETRYING" ? ` (tentativa ${r.attempts + 1})` : "";
      return h("span", { class: "agenda-ultima" }, statusPill("RUNNING", "Rodando agora" + parte + tentativa));
    }
    if (!r) return h("span", { class: "muted small" }, "Ainda não rodou.");
    if (schedule.running && r.status === "WAITING") {
      // algumas empresas falharam por instabilidade: a agenda volta nelas no horário (r.at)
      const hora = new Date(r.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
      return h("span", { class: "agenda-ultima" },
        statusPill("RUNNING", `Aguardando nova tentativa às ${hora}`),
        r.message ? h("span", { class: "agenda-msg" }, r.message) : null);
    }
    const [classe, rotulo] = RESULTADO_AGENDA[r.status] || ["pill-neutral", r.status];
    const extras = [];
    if (r.parts > 1) extras.push(`${r.parts} partes`);
    if (r.attempts > 0) extras.push(`${r.attempts} tentativa${r.attempts > 1 ? "s" : ""} extra${r.attempts > 1 ? "s" : ""}`);
    return h("span", { class: "agenda-ultima" },
      h("span", { class: `pill ${classe}` }, rotulo),
      h("span", { class: "muted small" }, ` ${tempoAtras(r.at)}${extras.length ? " · " + extras.join(", ") : ""}`),
      r.message && r.status !== "SUCCESS" ? h("span", { class: "agenda-msg" }, r.message) : null);
  }

  function descreverRegras(rules) {
    const r = rules || {};
    const partes = [];
    if (r.retries > 0) partes.push(`tenta de novo ${r.retries}x (a cada ${r.retryDelayMinutes} min)`);
    if (r.skipIfRunning === false) partes.push("pode sobrepor");
    if (r.continueParts === false) partes.push("só a primeira parte");
    return partes.join(" · ");
  }

  function cartaoDeAgenda(schedule) {
    const resumo = schedule.summary || [];
    const visiveis = resumo.slice(0, 5);
    const plugin = schedule.kind === "workflow" ? "" : nomeDoPluginDa(schedule.automation);
    const regras = descreverRegras(schedule.rules);
    const titulo = schedule.name || nomeDoAlvo(schedule);
    return h("article", { class: "agenda" + (schedule.enabled ? "" : " pausada"), "data-agenda": schedule.id },
      h("div", { class: "agenda-topo" },
        h("div", { class: "agenda-titulo" },
          h("h4", {}, titulo),
          h("p", { class: "muted small" },
            schedule.name ? nomeDoAlvo(schedule) + (plugin ? ` · ${plugin}` : "") : (plugin || (schedule.kind === "workflow" ? "Fluxo" : "")))),
        schedule.enabled ? null : statusPill("DISABLED", "Pausada")),
      h("dl", { class: "agenda-quando" },
        h("div", {}, h("dt", {}, "Quando"), h("dd", {}, describeTrigger(schedule.trigger))),
        h("div", {}, h("dt", {}, "Próxima vez"), h("dd", {}, schedule.enabled ? dateTime(schedule.nextFireAt) : "pausada")),
        h("div", {}, h("dt", {}, "Última vez"), h("dd", {}, ultimoResultado(schedule)))),
      visiveis.length
        ? h("ul", { class: "agenda-dados", "aria-label": "Dados usados" },
          visiveis.map((item) => h("li", {}, h("span", {}, item.label), " ", h("strong", {}, item.value))),
          resumo.length > visiveis.length ? h("li", { class: "muted" }, `e mais ${resumo.length - visiveis.length}`) : null)
        : null,
      regras ? h("p", { class: "muted small agenda-regras" }, regras) : null,
      h("div", { class: "agenda-acoes" },
        h("button", { class: "btn btn-sm", type: "button", disabled: !schedule.enabled || schedule.running,
          title: schedule.running ? "Ainda está rodando" : "", onclick: () => executarAgendaAgora(schedule) }, "Executar agora"),
        h("button", { class: "btn btn-sm", type: "button", onclick: (ev) => abrirEditorDeAgenda(schedule, null, ev.currentTarget) }, "Editar"),
        h("button", { class: "link-btn", type: "button", onclick: () => toggleSchedule(schedule) }, schedule.enabled ? "Pausar" : "Retomar"),
        h("button", { class: "link-btn perigo", type: "button", onclick: () => deleteSchedule(schedule) }, "Remover")));
  }

  async function executarAgendaAgora(schedule) {
    try {
      await api(`/api/schedules/${schedule.id}/run`, { method: "POST" });
      toast(`Começou: ${schedule.name || nomeDoAlvo(schedule)}. Acompanhe aqui ou no Histórico.`);
      renderAgendas();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /** Lê um gatilho existente de volta para os campos do formulário. */
  function camposDoGatilho(trigger) {
    const padrao = { frequency: "daily", time: "03:00", weekday: "MON", cron: "", minutes: "15 min" };
    if (!trigger) return padrao;
    if (trigger.every) {
      const min = Math.round(Number(trigger.every) / 60);
      return { ...padrao, frequency: "interval", minutes: min >= 60 && min % 60 === 0 ? `${min / 60}h` : `${min} min` };
    }
    const p = String(trigger.expression || "").trim().split(/\s+/);
    const hora = (hh, mm) => `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    if (p.length === 6 && p[0] === "0" && p[1] === "0" && p[2] === "*" && p[3] === "*" && p[4] === "*" && p[5] === "?") {
      return { ...padrao, frequency: "hourly" };
    }
    if (p.length === 6 && p[0] === "0" && /^\d+$/.test(p[1]) && /^\d+$/.test(p[2]) && p[3] === "*" && p[4] === "*" && p[5] === "?") {
      return { ...padrao, frequency: "daily", time: hora(p[2], p[1]) };
    }
    if (p.length === 6 && p[0] === "0" && /^\d+$/.test(p[1]) && /^\d+$/.test(p[2]) && p[3] === "?" && p[4] === "*"
      && DIAS_SEMANA.some(([sigla]) => sigla === p[5])) {
      return { ...padrao, frequency: "weekly", time: hora(p[2], p[1]), weekday: p[5] };
    }
    return { ...padrao, frequency: "custom", cron: String(trigger.expression || "") };
  }

  /** Rótulo legível de um parâmetro (a descrição do plugin, sem o que vem entre parênteses). */
  /**
   * Um campo do formulário genérico, conforme `param.ui` declarado pelo plugin: arquivo e pasta
   * (com navegador do computador do SIA), mês/data (calendário), lista de opções, sim/não ou texto.
   * Tudo grava texto em `valores[nome]`, como a rotina espera.
   *
   * @param {any} param
   * @param {Record<string, string>} valores
   */
  function campoDoParam(param, valores) {
    const nome = String(param.name || "");
    const ui = param.ui || { kind: "text", choices: [], accept: "", advanced: false };
    const rotulo = rotuloDoParam(param);
    const id = `agenda-p-${nome}`;
    const ajuda = ajudaDoParam(param, rotulo);
    const valor = valores[nome] ?? "";
    const gravar = (v) => { valores[nome] = v; };
    const cabeca = h("span", { class: "field-label" }, rotulo, param.required ? " *" : "");
    const nota = ajuda ? h("span", { class: "muted small", id: id + "-ajuda" }, ajuda) : null;

    if (param.sensitive) {
      return h("p", { class: "agenda-sigilo small" },
        h("strong", {}, rotulo), ": sigiloso. Não fica na agenda; a rotina busca no cofre de segredos do SIA na hora de rodar.");
    }
    if (param.type === "BOOLEAN") {
      const marcado = String(valor || param.defaultValue || "false") === "true";
      if (!(nome in valores)) gravar(marcado ? "true" : "false");
      return h("label", { class: "check" },
        h("input", { type: "checkbox", id, checked: marcado, onchange: (ev) => gravar(ev.target.checked ? "true" : "false") }),
        h("span", {}, rotulo, param.required ? " *" : ""));
    }

    const opcoes = Array.isArray(ui.choices) ? ui.choices : [];
    if (ui.kind === "choice" && opcoes.length) {
      const padrao = param.defaultValue || "";
      return h("label", { class: "field" }, cabeca,
        h("select", { id, "aria-describedby": nota ? id + "-ajuda" : null, onchange: (ev) => gravar(ev.target.value) },
          param.required || opcoes.some((o) => o.value === "") ? null : h("option", { value: "" },
            padrao ? `Padrão (${(opcoes.find((o) => o.value === padrao) || { label: padrao }).label})` : "—"),
          opcoes.map((o) => h("option", { value: o.value, selected: o.value === valor }, o.label))),
        nota);
    }

    if (ui.kind === "choices" && opcoes.length) {
      const inicial = String(valor || param.defaultValue || "").split(",").map((x) => x.trim()).filter(Boolean);
      const marcados = new Set(inicial);
      const resumo = h("span", { class: "multi-resumo" });
      const atualizar = () => {
        const nomes = opcoes.filter((o) => marcados.has(o.value)).map((o) => o.label);
        resumo.textContent = nomes.length ? nomes.join(", ") : "Nenhuma escolhida";
      };
      const lista = h("div", { class: "multi-lista", role: "group", "aria-label": rotulo },
        opcoes.map((o) => h("label", { class: "check" },
          h("input", { type: "checkbox", value: o.value, checked: marcados.has(o.value), onchange: (ev) => {
            if (ev.target.checked) marcados.add(o.value); else marcados.delete(o.value);
            // mantém a ordem declarada pelo plugin
            gravar(opcoes.filter((x) => marcados.has(x.value)).map((x) => x.value).join(","));
            atualizar();
          } }),
          h("span", {}, o.label))));
      atualizar();
      return h("div", { class: "field" }, cabeca,
        h("details", { class: "multi", id },
          h("summary", { "aria-describedby": nota ? id + "-ajuda" : null }, resumo),
          lista),
        nota);
    }

    if (ui.kind === "period") {
      return campoDePeriodo(param, valores, rotulo, id, nota);
    }
    if (ui.kind === "month" || ui.kind === "date") {
      const input = h("input", { id, type: ui.kind, value: valor, "aria-describedby": nota ? id + "-ajuda" : null,
        oninput: (ev) => gravar(ev.target.value), onchange: (ev) => gravar(ev.target.value) });
      return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
        h("div", { class: "campo-com-botao" }, input,
          h("button", { class: "btn btn-sm", type: "button", onclick: () => { input.value = ""; gravar(""); } }, "Limpar")),
        nota);
    }

    const texto = h("input", {
      id, type: param.type === "INTEGER" ? "number" : "text", value: valor,
      placeholder: param.defaultValue ? `padrão: ${param.defaultValue}` : "",
      "aria-describedby": nota ? id + "-ajuda" : null, spellcheck: "false",
      oninput: (ev) => gravar(ev.target.value),
      onblur: (ev) => { ev.target.value = ev.target.value.trim(); gravar(ev.target.value); },
    });
    if (ui.kind === "file" || ui.kind === "folder") {
      const pasta = ui.kind === "folder";
      const lugar = h("div", { class: "navegador-lugar" });
      const botao = h("button", { class: "btn btn-sm", type: "button", "aria-expanded": "false",
        onclick: () => {
          if (lugar.firstChild) { lugar.replaceChildren(); botao.setAttribute("aria-expanded", "false"); return; }
          botao.setAttribute("aria-expanded", "true");
          abrirNavegador(lugar, texto.value.trim(), pasta, ui.accept || "", (escolhido) => {
            texto.value = escolhido;
            gravar(escolhido);
            lugar.replaceChildren();
            botao.setAttribute("aria-expanded", "false");
            texto.focus();
          });
        } }, pasta ? "Selecionar pasta" : "Selecionar arquivo");
      return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
        h("div", { class: "campo-com-botao" }, texto, botao), lugar, nota);
    }
    return h("label", { class: "field" }, cabeca, texto, nota);
  }

  /**
   * Período de consulta com os mesmos modos do painel. Grava texto: "" (mês da execução),
   * "mes_anterior", "AAAA-MM", "AAAA-MM-DD", "AAAA-MM-DD..AAAA-MM-DD" ou "todos".
   *
   * @param {any} param
   * @param {Record<string, string>} valores
   * @param {string} rotulo
   * @param {string} id
   * @param {HTMLElement | null} nota
   */
  function campoDePeriodo(param, valores, rotulo, id, nota) {
    const nome = String(param.name || "");
    const atual = String(valores[nome] ?? "").trim();
    const modoDe = (v) => {
      if (!v) return "corrente";
      if (v === "mes_anterior") return "anterior";
      if (v === "todos") return "todos";
      if (v.includes("..")) return "periodo";
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return "data";
      return "competencia";
    };
    const [ini, fim] = atual.includes("..") ? atual.split("..") : ["", ""];
    const mes = h("input", { type: "month", "aria-label": "Competência", value: modoDe(atual) === "competencia" ? atual : "" });
    const dia = h("input", { type: "date", "aria-label": "Data", value: modoDe(atual) === "data" ? atual : "" });
    const de = h("input", { type: "date", "aria-label": "De", value: ini });
    const ate = h("input", { type: "date", "aria-label": "Até", value: fim });
    const blocos = {
      competencia: h("div", { class: "periodo-extra" }, mes),
      data: h("div", { class: "periodo-extra" }, dia),
      periodo: h("div", { class: "periodo-extra" }, de, h("span", { class: "muted small" }, "até"), ate),
    };
    const modo = h("select", { id, "aria-describedby": nota ? id + "-ajuda" : null },
      [["corrente", "Mês da execução"], ["anterior", "Mês anterior à execução"], ["competencia", "Competência (mês/ano)"],
        ["data", "Data única"], ["periodo", "Período (de / até)"], ["todos", "Todos os períodos"]]
        .map(([v, t]) => h("option", { value: v, selected: v === modoDe(atual) }, t)));
    const gravar = () => {
      const m = modo.value;
      for (const [k, el] of Object.entries(blocos)) el.hidden = k !== m;
      valores[nome] = m === "corrente" ? "" : m === "anterior" ? "mes_anterior" : m === "todos" ? "todos"
        : m === "competencia" ? mes.value : m === "data" ? dia.value : (de.value || ate.value ? `${de.value}..${ate.value}` : "");
    };
    for (const el of [modo, mes, dia, de, ate]) { el.addEventListener("change", gravar); el.addEventListener("input", gravar); }
    gravar();
    return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
      h("div", { class: "periodo" }, modo, blocos.competencia, blocos.data, blocos.periodo), nota);
  }

  /**
   * Navegador de pastas do computador do SIA (é ele quem abre o arquivo na hora de rodar, não o
   * navegador de quem clicou). Começa na pasta do valor atual, se existir.
   *
   * @param {HTMLElement} lugar
   * @param {string} inicio
   * @param {boolean} soPastas
   * @param {string} aceitar
   * @param {(caminho: string) => void} escolher
   */
  async function abrirNavegador(lugar, inicio, soPastas, aceitar, escolher) {
    const carregar = async (caminho, tentarRaiz) => {
      lugar.replaceChildren(h("div", { class: "navegador" }, h("p", { class: "muted small" }, "Abrindo...")));
      const q = new URLSearchParams({ path: caminho, mode: soPastas ? "folder" : "file", accept: aceitar });
      let dados;
      try {
        dados = await api(`/api/schedules/browse?${q}`);
      } catch (error) {
        if (tentarRaiz && caminho) return carregar("", false);
        lugar.replaceChildren(h("div", { class: "navegador" }, h("p", { class: "agenda-sigilo small" }, error.message)));
        return;
      }
      const entradas = dados.entries || [];
      const lista = h("ul", { class: "navegador-lista", role: "list" },
        entradas.length
          ? entradas.map((e) => h("li", {},
            h("button", { type: "button", class: "navegador-item" + (e.dir ? " pasta" : ""),
              title: e.path,
              onclick: () => (e.dir ? carregar(e.path, false) : escolher(e.path)) },
            h("span", { class: "navegador-icone", "aria-hidden": "true" }, e.dir ? "📁" : "📄"), e.name)))
          : h("li", { class: "muted small" }, soPastas ? "Nenhuma subpasta." : `Nenhum arquivo${aceitar ? " " + aceitar : ""} aqui.`));
      lugar.replaceChildren(h("div", { class: "navegador", role: "dialog", "aria-label": soPastas ? "Escolher pasta" : "Escolher arquivo" },
        h("div", { class: "navegador-topo" },
          h("span", { class: "navegador-caminho mono" }, dados.path || "Este computador (SIA)"),
          dados.path
            ? h("button", { class: "link-btn", type: "button", onclick: () => carregar(dados.parent || "", false) }, "Subir")
            : null),
        lista,
        dados.truncated ? h("p", { class: "muted small" }, "Pasta grande: mostrando os primeiros 500 itens.") : null,
        h("div", { class: "navegador-acoes" },
          soPastas && dados.path
            ? h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => escolher(dados.path) }, "Usar esta pasta")
            : null,
          h("span", { class: "muted small" }, "Arquivos do computador onde o SIA roda."))));
      const primeiro = /** @type {HTMLElement | null} */ (lista.querySelector("button"));
      if (primeiro) primeiro.focus();
    };
    await carregar(inicio, true);
  }

  /** O que a descrição diz além do rótulo (sem repetir o nome do campo). */
  function ajudaDoParam(param, rotulo) {
    let resto = String(param.description || "").trim();
    if (!resto || resto === rotulo) return "";
    if (resto.startsWith(rotulo)) resto = resto.slice(rotulo.length).replace(/^[\s:.,-]+/, "");
    resto = resto.replace(/^\((.*)\)$/, "$1").trim();
    return resto ? resto.charAt(0).toUpperCase() + resto.slice(1) : "";
  }

  function rotuloDoParam(param) {
    const d = String(param.description || "").trim();
    if (!d) return param.name;
    const curto = d.split(/[.(:]/)[0].trim();
    return curto.length > 3 && curto.length < 70 ? curto : param.name;
  }

  /**
   * Editor de agenda (criar ou editar). Com `rascunho` (vindo do painel do plugin), os dados já
   * chegam montados e o resumo legível aparece no lugar dos campos técnicos.
   *
   * @param {any} existente agenda a editar, ou null para criar
   * @param {any} [rascunho] { automation, params, name, summary } enviado pelo painel
   * @param {any} [origemDoFoco]
   */
  function abrirEditorDeAgenda(existente, rascunho = null, origemDoFoco = undefined) {
    const cat = state.agendaCatalogo || { automations: [], workflows: [], plugins: [] };
    const base = existente || {};
    const doPainel = Boolean(rascunho) || base.origin === "panel";
    const ed = {
      kind: rascunho ? "automation" : base.kind || "automation",
      automation: rascunho ? rascunho.automation : base.automation || "",
      params: { ...(rascunho ? rascunho.params || {} : base.params || {}) },
      summary: rascunho ? rascunho.summary || [] : base.summary || [],
      origin: doPainel ? "panel" : "form",
    };
    const gatilho = camposDoGatilho(base.trigger);
    const regras = { skipIfRunning: true, retries: 0, retryDelayMinutes: 10, continueParts: true, ...(base.rules || {}) };
    const nomeInicial = (rascunho && rascunho.name && !base.name ? rascunho.name : base.name) || "";

    const grupos = new Map();
    for (const a of cat.automations || []) {
      const plugin = nomeDoPluginDa(a.id) || "Outras";
      if (!grupos.has(plugin)) grupos.set(plugin, []);
      grupos.get(plugin).push(a);
    }

    const camposDados = h("div", { class: "stack-sm", id: "agenda-dados" });
    const montarDados = () => {
      camposDados.replaceChildren();
      if (ed.kind === "workflow") {
        camposDados.append(h("p", { class: "muted small" }, "O fluxo usa os dados definidos nele, etapa por etapa."));
        return;
      }
      if (ed.origin === "panel") {
        const plugin = (cat.plugins || []).find((p) => (p.automations || []).includes(ed.automation));
        camposDados.append(
          ed.summary.length
            ? h("dl", { class: "agenda-resumo" }, ed.summary.map((item) => h("div", {}, h("dt", {}, item.label), h("dd", {}, item.value))))
            : h("p", { class: "muted small" }, "Dados montados no painel do plugin."),
          h("p", { class: "muted small" }, "Estes dados foram montados no painel do plugin. Para mudar empresas, rotinas ou período, abra o painel, ajuste e clique em Agendar de novo: a agenda é atualizada, sem criar outra."),
          plugin && existente
            ? h("button", { class: "btn btn-sm", type: "button", onclick: () => editarDadosNoPainel(existente, plugin) }, "Ajustar os dados no painel")
            : null,
          h("details", { class: "agenda-tecnico" },
            h("summary", {}, "Ver dados técnicos"),
            h("pre", { class: "mono" }, Object.entries(ed.params).map(([k, v]) => `${k} = ${v}`).join("\n") || "(nenhum)")));
        return;
      }
      const automacao = (cat.automations || []).find((a) => a.id === ed.automation);
      const params = automacao ? automacao.params || [] : [];
      if (!automacao) {
        camposDados.append(h("p", { class: "muted small" }, "Escolha a rotina para ver os dados que ela usa."));
        return;
      }
      if (!params.length) {
        camposDados.append(h("p", { class: "muted small" }, "Esta rotina não pede dados."));
        return;
      }
      // Plugin com tela própria: montar lá é mais fácil que preencher os campos técnicos aqui
      const comPainel = (cat.plugins || []).find((x) => (x.automations || []).includes(ed.automation) && x.ui && x.ui.entry);
      if (comPainel) {
        camposDados.append(h("p", { class: "agenda-dica small" },
          "Este plugin tem tela própria. O jeito mais fácil: abra a tela, monte a consulta e clique em ",
          h("strong", {}, "Agendar isto"), ". ",
          h("button", { class: "link-btn", type: "button", onclick: () => { closeDrawer(); abrirPlugin(comPainel.id, "painel", ed.automation); } },
            "Abrir a tela do plugin")));
      }
      const avancados = params.filter((p) => p.ui && p.ui.advanced && !p.sensitive);
      for (const param of params) {
        if (!param.name || avancados.includes(param)) continue;
        camposDados.append(campoDoParam(param, ed.params));
      }
      if (avancados.length) {
        camposDados.append(h("details", { class: "agenda-avancado" },
          h("summary", {}, `Opções avançadas (${avancados.length})`),
          h("div", { class: "stack-sm" }, avancados.map((param) => campoDoParam(param, ed.params)))));
      }
    };

    const seletorRotina = h("select", { name: "automation", required: true, disabled: ed.origin === "panel",
      onchange: (ev) => { ed.automation = ev.target.value; ed.params = {}; montarDados(); } },
      h("option", { value: "" }, "Escolha uma rotina"),
      [...grupos.entries()].map(([plugin, lista]) => h("optgroup", { label: plugin },
        lista.map((a) => h("option", { value: a.id, selected: a.id === ed.automation }, a.name || a.id)))));
    const seletorFluxo = h("select", { name: "workflow",
      onchange: (ev) => { ed.automation = ev.target.value; } },
      h("option", { value: "" }, (cat.workflows || []).length ? "Escolha um fluxo" : "Nenhum fluxo criado"),
      (cat.workflows || []).map((nome) => h("option", { value: nome, selected: ed.kind === "workflow" && nome === ed.automation }, nome)));
    const campoRotina = h("label", { class: "field", hidden: ed.kind === "workflow" }, h("span", { class: "field-label" }, "Rotina"), seletorRotina);
    const campoFluxo = h("label", { class: "field", hidden: ed.kind !== "workflow" }, h("span", { class: "field-label" }, "Fluxo"), seletorFluxo);
    const trocarTipo = (tipo) => {
      ed.kind = tipo;
      ed.automation = tipo === "workflow" ? seletorFluxo.value : seletorRotina.value;
      campoRotina.hidden = tipo === "workflow";
      campoFluxo.hidden = tipo !== "workflow";
      montarDados();
    };

    const feedback = h("p", { class: "feedback", id: "agenda-feedback", "aria-live": "polite" });
    const form = h("form", { class: "stack agenda-form", novalidate: true, onsubmit: (ev) => salvarAgenda(ev, existente, ed) },
      h("label", { class: "field" },
        h("span", { class: "field-label" }, "Nome"),
        h("input", { name: "name", type: "text", value: nomeInicial, maxlength: "80",
          placeholder: "Ex.: Situação fiscal dos clientes do Simples" }),
        h("span", { class: "muted small" }, "Opcional. Sem nome, a lista mostra o nome da rotina.")),

      h("fieldset", { class: "agenda-secao" },
        h("legend", {}, "O que executar"),
        ed.origin === "panel" ? null : h("div", { class: "segmentado", role: "radiogroup", "aria-label": "Tipo" },
          h("label", {}, h("input", { type: "radio", name: "kind", value: "automation", checked: ed.kind !== "workflow", onchange: () => trocarTipo("automation") }), " Uma rotina"),
          h("label", {}, h("input", { type: "radio", name: "kind", value: "workflow", checked: ed.kind === "workflow", onchange: () => trocarTipo("workflow") }), " Um fluxo")),
        campoRotina, campoFluxo),

      h("fieldset", { class: "agenda-secao" },
        h("legend", {}, "Com quais dados"),
        camposDados),

      h("fieldset", { class: "agenda-secao" },
        h("legend", {}, "Quando"),
        h("div", { class: "form-grid" },
          h("label", { class: "field" }, h("span", { class: "field-label" }, "Frequência"),
            h("select", { name: "frequency", onchange: syncFrequency },
              [["daily", "Todo dia, num horário"], ["weekly", "Uma vez por semana"], ["hourly", "A cada hora"],
                ["interval", "A cada tantos minutos"], ["custom", "Regra avançada (cron)"]]
                .map(([v, t]) => h("option", { value: v, selected: v === gatilho.frequency }, t)))),
          h("label", { class: "field", id: "time-field", hidden: !(gatilho.frequency === "daily" || gatilho.frequency === "weekly") },
            h("span", { class: "field-label" }, "Horário"),
            h("input", { name: "time", type: "time", value: gatilho.time })),
          h("label", { class: "field", id: "weekday-field", hidden: gatilho.frequency !== "weekly" },
            h("span", { class: "field-label" }, "Dia da semana"),
            h("select", { name: "weekday" }, DIAS_SEMANA.map(([sigla, nome]) => h("option", { value: sigla, selected: sigla === gatilho.weekday }, nome)))),
          h("label", { class: "field", id: "cron-field", hidden: gatilho.frequency !== "custom" },
            h("span", { class: "field-label" }, "Regra cron"),
            h("input", { name: "cron", type: "text", value: gatilho.cron, placeholder: "0 0 3 * * ?", spellcheck: "false", "aria-describedby": "cron-ajuda" }),
            h("span", { class: "muted small", id: "cron-ajuda" }, "Aceita o formato de 5 campos (como no Linux) ou o de 6 campos.")),
          h("label", { class: "field", id: "minutes-field", hidden: gatilho.frequency !== "interval" },
            h("span", { class: "field-label" }, "De quanto em quanto tempo"),
            h("input", { name: "minutes", type: "text", inputmode: "numeric", value: gatilho.minutes, "aria-describedby": "intervalo-ajuda" }),
            h("span", { class: "muted small", id: "intervalo-ajuda" }, "Ex.: 15, 30 min, 1h, 1h30.")))),

      h("fieldset", { class: "agenda-secao" },
        h("legend", {}, "Se algo acontecer"),
        h("label", { class: "check" },
          h("input", { type: "checkbox", name: "skipIfRunning", checked: regras.skipIfRunning !== false }),
          h("span", {}, "Não começar se a anterior ainda estiver rodando")),
        h("label", { class: "check" },
          h("input", { type: "checkbox", name: "continueParts", checked: regras.continueParts !== false }),
          h("span", {}, "Se a rotina rodar em partes (muitas empresas), seguir sozinho até terminar")),
        h("div", { class: "form-grid" },
          h("label", { class: "field" }, h("span", { class: "field-label" }, "Se falhar"),
            h("select", { name: "retries" },
              [[0, "Não tentar de novo"], [1, "Tentar de novo 1 vez"], [2, "Tentar de novo 2 vezes"], [3, "Tentar de novo 3 vezes"]]
                .map(([v, t]) => h("option", { value: String(v), selected: Number(regras.retries) === v }, t)))),
          h("label", { class: "field" }, h("span", { class: "field-label" }, "Esperar entre as tentativas"),
            h("input", { name: "retryDelay", type: "text", inputmode: "numeric", value: `${regras.retryDelayMinutes} min` }))),
        h("p", { class: "muted small" }, "Quando falha de vez, a agenda fica marcada em vermelho aqui e no Histórico.")),
      feedback);

    montarDados();
    const salvar = h("button", { class: "btn btn-primary", type: "submit", form: "agenda-form" }, existente ? "Salvar alterações" : "Criar agenda");
    form.id = "agenda-form";
    openDrawer({
      eyebrow: existente ? "Editar agenda" : "Nova agenda",
      title: existente ? existente.name || nomeDoAlvo(existente) : rascunho ? "Agendar o que você montou" : "Agendar uma rotina",
      body: form,
      foot: h("div", { class: "drawer-acoes" },
        h("button", { class: "btn", type: "button", "data-close": "drawer" }, "Cancelar"),
        salvar),
      origem: origemDoFoco,
    });
    const primeiro = /** @type {HTMLElement | null} */ (form.querySelector("input[name=name]"));
    if (primeiro) primeiro.focus();
  }

  /** Abre o painel do plugin já com os dados da agenda, para ajustar e "Agendar" de novo. */
  function editarDadosNoPainel(schedule, plugin) {
    state.agendaParaPainel = { id: schedule.id, name: schedule.name, automation: schedule.automation, params: schedule.params || {} };
    closeDrawer();
    abrirPlugin(plugin.id, "painel", schedule.automation);
  }

  function gatilhoDoFormulario(data, problema) {
    const frequency = data.get("frequency");
    if (frequency === "interval") {
      const minutes = minutosDoTexto(String(data.get("minutes") || ""));
      if (minutes === null) return problema("Não entendi o intervalo. Use algo como 15, 30 min ou 1h30.", "minutes");
      if (minutes < 1) return problema("O intervalo precisa ser de pelo menos 1 minuto.", "minutes");
      return { type: "interval", every: minutes * 60 };
    }
    if (frequency === "hourly") return { type: "cron", expression: "0 0 * * * ?" };
    if (frequency === "custom") {
      const expression = cronDoTexto(String(data.get("cron") || ""));
      if (!expression) return problema("A regra cron precisa de 5 ou 6 partes separadas por espaço, como 0 3 * * *.", "cron");
      return { type: "cron", expression };
    }
    const weekday = frequency === "weekly" ? String(data.get("weekday") || "MON") : null;
    return { type: "cron", expression: cronDoHorario(String(data.get("time") || "03:00"), weekday) };
  }

  async function salvarAgenda(event, existente, ed) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const feedback = $("#agenda-feedback");
    /** @returns {null} */
    const problema = (texto, campo) => {
      feedback.className = "feedback err";
      feedback.textContent = texto;
      const alvo = campo ? form.querySelector(`[name="${campo}"]`) : null;
      if (alvo) /** @type {HTMLElement} */ (alvo).focus();
      return null;
    };
    if (!ed.automation) {
      return problema(ed.kind === "workflow" ? "Escolha qual fluxo vai ser agendado." : "Escolha qual rotina vai ser agendada.",
        ed.kind === "workflow" ? "workflow" : "automation");
    }
    if (ed.kind !== "workflow" && ed.origin !== "panel") {
      const cat = state.agendaCatalogo || { automations: [] };
      const automacao = (cat.automations || []).find((a) => a.id === ed.automation);
      const faltando = (automacao ? automacao.params || [] : [])
        .find((p) => p.required && !p.sensitive && !String(ed.params[p.name || ""] ?? "").trim() && !p.defaultValue);
      if (faltando) {
        const campo = /** @type {HTMLElement | null} */ (form.querySelector(`#agenda-p-${CSS.escape(faltando.name || "")}`));
        if (campo) campo.focus();
        return problema(`Preencha "${rotuloDoParam(faltando)}": a rotina precisa dele.`);
      }
    }
    const trigger = gatilhoDoFormulario(data, problema);
    if (!trigger) return;
    const espera = minutosDoTexto(String(data.get("retryDelay") || "10"));
    if (espera === null || espera < 1 || espera > 120) return problema("A espera entre tentativas vai de 1 a 120 minutos.", "retryDelay");

    /** @type {Record<string, string>} */
    const params = {};
    for (const [k, v] of Object.entries(ed.params)) {
      const texto = String(v ?? "").trim();
      if (texto !== "") params[k] = texto;
    }
    const corpo = {
      name: String(data.get("name") || "").trim(),
      kind: ed.kind,
      automation: ed.automation,
      workflow: ed.kind === "workflow" ? ed.automation : undefined,
      trigger,
      params: ed.kind === "workflow" ? {} : params,
      rules: {
        skipIfRunning: data.get("skipIfRunning") !== null,
        continueParts: data.get("continueParts") !== null,
        retries: Number(data.get("retries") || 0),
        retryDelayMinutes: espera,
      },
      summary: ed.summary,
      origin: ed.origin,
    };
    const botao = /** @type {HTMLButtonElement | null} */ (document.querySelector("#drawer-foot button[type=submit]"));
    if (botao) { botao.disabled = true; botao.classList.add("ocupado"); }
    feedback.textContent = "";
    try {
      if (existente) await api(`/api/schedules/${existente.id}`, { method: "PUT", body: corpo });
      else await postSchedule(corpo);
      closeDrawer();
      toast(existente ? "Agenda atualizada." : `Pronto. Vai rodar ${describeTrigger(trigger)}.`);
      renderAgendas();
    } catch (error) {
      problema(error.message);
      if (botao) { botao.disabled = false; botao.classList.remove("ocupado"); }
    }
  }

  /** "15", "15 min", "1h", "1h30", "1:30", "90 minutos" → minutos; null se não der para entender. */
  function minutosDoTexto(texto) {
    const t = semAcento(texto).replace(/,/g, ".").trim();
    if (!t) return null;
    let m = t.match(/^(\d+)\s*:\s*(\d{1,2})$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    m = t.match(/^(\d+(?:\.\d+)?)\s*h(?:oras?)?\s*(?:e\s*)?(\d+)?\s*(?:m(?:in(?:utos?)?)?)?$/);
    if (m) return Math.round(Number(m[1]) * 60 + Number(m[2] || 0));
    m = t.match(/^(\d+)\s*(?:m|min|mins|minutos?)?$/);
    if (m) return Number(m[1]);
    return null;
  }

  /** Aceita cron de 5 campos (Linux) e converte para o de 6 do SIA; null se não parecer cron. */
  function cronDoTexto(texto) {
    const partes = String(texto || "").trim().split(/\s+/).filter(Boolean);
    if (partes.length === 5) {
      const [min, hora, dia, mes, semana] = partes;
      // no formato de 6, dia do mês e dia da semana não podem ser os dois "*"
      const diaSemana = semana === "*" ? "?" : semana;
      const diaMes = semana !== "*" && dia === "*" ? "?" : dia;
      return `0 ${min} ${hora} ${diaMes} ${mes} ${diaSemana}`;
    }
    if (partes.length === 6 || partes.length === 7) return partes.join(" ");
    return null;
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

  async function toggleSchedule(schedule, desfazendo = false) {
    try {
      await api(`/api/schedules/${schedule.id}/${schedule.enabled ? "disable" : "enable"}`, { method: "POST" });
      if (desfazendo) toast("Pronto, desfeito.");
      else toast(schedule.enabled ? "Agenda pausada. Ela não roda até você retomar." : "Agenda retomada.", "info", {
        rotulo: "Desfazer",
        executar: () => toggleSchedule({ ...schedule, enabled: !schedule.enabled }, true),
      });
      renderAgendas();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /**
   * Remover com "Desfazer": a linha some na hora, mas a exclusão só vai para o SIA quando o aviso
   * fecha. Clicar em Desfazer traz a agenda de volta sem perder nada.
   */
  function deleteSchedule(schedule) {
    const linha = /** @type {HTMLElement | null} */ (document.querySelector(`[data-agenda="${CSS.escape(String(schedule.id))}"]`));
    if (linha) linha.hidden = true;
    let desfeito = false;
    toast(`Agenda "${schedule.name || nomeDoAlvo(schedule)}" removida.`, "info", {
      rotulo: "Desfazer",
      executar: () => {
        desfeito = true;
        if (linha) linha.hidden = false;
        toast("Pronto, a agenda continua.");
      },
      aoSumir: async () => {
        if (desfeito) return;
        try {
          await api(`/api/schedules/${schedule.id}`, { method: "DELETE" });
        } catch (error) {
          if (linha) linha.hidden = false;
          toast(`Não consegui remover a agenda: ${error.message}`, "error");
        }
      },
    });
  }

  /* ---------------- fluxos ---------------- */

  async function renderWorkflows() {
    const content = $("#content");
    content.replaceChildren(skeleton(3));
    try {
      const [names, runs] = await Promise.all([api("/api/workflows"), api("/api/workflows/runs?limit=10")]);
      content.replaceChildren(
        h("div", { class: "card" },
          h("h3", { class: "title" }, "Fluxos disponíveis"),
          h("p", { class: "muted small", style: "margin-top: 2px" }, "Cada fluxo roda várias rotinas em sequência. Se uma etapa falha, as seguintes esperam."),
          names.length === 0
            ? emptyState("Nenhum fluxo criado ainda", "Fluxos são montados por quem cuida do SIA, na pasta workflows.")
            : h("div", { class: "lista" }, names.map((name) =>
                h("div", { class: "lista-item" },
                  h("div", {},
                    h("div", { class: "title", style: "font-size: 14.5px" }, name),
                    h("div", { class: "card-meta mono" }, `workflows/${name}.yml`)),
                  h("button", { class: "btn btn-sm", type: "button", onclick: () => runWorkflow(name) }, "Executar")))),
        ),
        h("div", { class: "card" },
          h("h3", { class: "title" }, "Fluxos executados"),
          runs.length === 0
            ? emptyState("Nenhum fluxo executado ainda", "Quando um fluxo rodar, você vê aqui como foi cada etapa.")
            : h("table", { class: "table", style: "margin-top:12px" },
                h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Fluxo"), h("th", { scope: "col" }, "Resultado"), h("th", { scope: "col" }, "Etapas"))),
                h("tbody", {}, runs.map((run) =>
                  h("tr", {},
                    h("td", { class: "mono" }, String(run.name || "—")),
                    h("td", {}, statusPill(run.status || "—")),
                    h("td", { class: "muted" },
                      Object.entries(run.nodes || {}).map(([id, status]) => `${id}: ${(STATUS[status] || [])[1] || status}`).join(" · ") || "—")))))),
      );
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui carregar os fluxos", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("workflows") }));
    }
  }

  async function runWorkflow(name) {
    try {
      const run = await postWorkflowRun(name, { inputs: {} });
      toast(`O fluxo ${name} começou.`);
      openDrawer({
        eyebrow: "Fluxo",
        title: name,
        body: h("div", { class: "stack" },
          h("div", { class: "row" }, statusPill(String(run.status))),
          h("dl", { class: "kv" }, Object.entries(run.nodes || {}).flatMap(([id, status]) =>
            [h("dt", {}, id), h("dd", {}, statusPill(String(status)))])),
          h("p", { class: "faint small" }, h("span", {}, "Código "), h("span", { class: "mono" }, String(run.id)))),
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
          emptyState("Nenhum plugin instalado ainda", "Os plugins trazem as rotinas. Informe abaixo onde está o arquivo do plugin."),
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
                statusPill(plugin.state, plugin.state === "ENABLED" ? "Ligado" : "Desligado")),
              h("p", { class: "muted small", style: "margin-top: 10px" },
                plugin.description || "Este plugin não tem descrição."),
              h("p", { class: "card-ops" },
                `${total} ${total === 1 ? "rotina" : "rotinas"}` +
                  (total ? " · " + (plugin.automations || []).map((id) => id.split(".").pop()).join(" · ") : "")),
              h("div", { class: "card-foot" },
                h("span", { class: "faint small" }, plugin.state === "ENABLED" ? "pronto para usar" : "as rotinas dele estão paradas"),
                h("span", { class: "row", style: "gap: 8px" },
                  h("button", {
                    class: "btn btn-sm",
                    type: "button",
                    onclick: () => pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable"),
                  }, plugin.state === "ENABLED" ? "Desligar" : "Ligar"),
                  h("button", {
                    class: "btn btn-sm btn-danger",
                    type: "button",
                    "aria-label": `Remover ${plugin.name}`,
                    onclick: () => removePlugin(plugin),
                  }, "Remover"))));
          })),
      );
    } catch (error) {
      content.replaceChildren(emptyState("Não consegui carregar os plugins", error.message,
        { rotulo: "Tentar de novo", ir: () => navigate("plugins") }));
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
    const validar = h("button", { class: "btn btn-sm", type: "button" }, "Conferir");
    const instalar = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Instalar");

    const definirFeedback = (texto, tipo) => {
      feedback.textContent = texto || "";
      feedback.className = "feedback" + (tipo ? " " + tipo : "");
    };

    /** @param {string} acao */
    const executar = async (acao) => {
      // "Copiar como caminho" do Windows traz aspas; tira para o usuário não ter de apagar
      const caminho = campo.value.trim().replace(/^["']+|["']+$/g, "").trim();
      campo.value = caminho;
      if (!caminho) {
        definirFeedback("Cole o caminho do arquivo .jar ou da pasta do plugin.", "err");
        campo.focus();
        return;
      }
      const botao = acao === "install" ? instalar : validar;
      botao.classList.add("ocupado");
      botao.disabled = true;
      definirFeedback(acao === "install" ? "Instalando… isso leva alguns segundos." : "Conferindo o plugin…");
      try {
        if (acao === "install") {
          const plugin = await api("/api/plugins/install", { method: "POST", body: { path: caminho } });
          toast(`${plugin.name} instalado e pronto para usar.`);
          renderPlugins();
          loadConnection();
          return;
        }
        const resultado = await api("/api/plugins/validate", { method: "POST", body: { path: caminho } });
        const detalhes = [
          resultado.name || resultado.id || null,
          resultado.version ? `versão ${resultado.version}` : null,
          Array.isArray(resultado.automations)
            ? `${resultado.automations.length} ${resultado.automations.length === 1 ? "rotina" : "rotinas"}` : null,
        ].filter(Boolean).join(" · ");
        definirFeedback(`Tudo certo com o plugin (${detalhes}). Pode instalar.`, "ok");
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
          h("h3", { class: "title" }, "Instalar um plugin"),
          h("p", { class: "muted small", style: "margin-top: 2px" }, "Cole o caminho do arquivo .jar ou da pasta do plugin. O SIA confere tudo antes de instalar.")),
        null),
      h("div", { class: "field-inline" },
        h("div", { class: "field" }, h("label", { class: "field-label", for: "install-path" }, "Onde está o plugin"), campo),
        validar,
        instalar),
      feedback);
  }

  async function pluginAction(plugin, action, desfazendo = false) {
    try {
      await api(`/api/plugins/${plugin.id}/${action}`, { method: "POST" });
      if (desfazendo) toast("Pronto, desfeito.");
      else toast(action === "enable" ? `${plugin.name} ligado.` : `${plugin.name} desligado. As rotinas dele param até você ligar de novo.`, "info", {
        rotulo: "Desfazer",
        executar: () => pluginAction(plugin, action === "enable" ? "disable" : "enable", true),
      });
      renderPlugins();
      loadConnection();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /** @returns {Promise<boolean>} se removeu */
  async function removePlugin(plugin) {
    const ok = await confirmar({
      titulo: `Remover ${plugin.name}?`,
      texto: "As rotinas e agendas dele param de funcionar. O histórico continua guardado, e dá para instalar de novo depois.",
      sim: "Remover plugin",
      nao: "Manter",
      perigo: true,
    });
    if (!ok) return false;
    try {
      await api(`/api/plugins/${plugin.id}/uninstall`, { method: "POST" });
      toast(`${plugin.name} removido.`);
      renderPlugins();
      loadConnection();
      return true;
    } catch (error) {
      toast(error.message, "error");
      return false;
    }
  }

  /* ---------------- drawer ---------------- */

  let focoAntesDoDrawer = null;

  /** @param {{ eyebrow: string, title: any, body: any, foot: any, origem?: any }} opcoes */
  function openDrawer({ eyebrow, title, body, foot, origem = undefined }) {
    const jaAberto = !$("#drawer").hidden;
    if (!jaAberto) focoAntesDoDrawer = origem || document.activeElement;
    $("#drawer-eyebrow").textContent = eyebrow || "";
    $("#drawer-title").textContent = title || "";
    $("#drawer-body").replaceChildren(body);
    const footer = $("#drawer-foot");
    footer.replaceChildren();
    if (foot) footer.append(foot);
    $("#drawer").hidden = false;
    document.body.style.overflow = "hidden";
    if (!jaAberto) /** @type {HTMLElement} */ ($("#drawer .icon-btn")).focus();
  }

  function closeDrawer() {
    if ($("#drawer").hidden) return;
    $("#drawer").hidden = true;
    document.body.style.overflow = "";
    clearInterval(state.timer);
    if (focoAntesDoDrawer && document.contains(focoAntesDoDrawer)) focoAntesDoDrawer.focus();
    focoAntesDoDrawer = null;
  }

  // Tab não escapa do painel lateral enquanto ele está aberto
  $("#drawer").addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focaveis = $$("#drawer .drawer-panel button, #drawer .drawer-panel [href], #drawer .drawer-panel [tabindex='0'], #drawer .drawer-panel input, #drawer .drawer-panel select, #drawer .drawer-panel textarea, #drawer .drawer-panel summary")
      .filter((el) => !el.hasAttribute("disabled") && el.offsetParent !== null);
    if (!focaveis.length) return;
    const primeiro = focaveis[0];
    const ultimo = focaveis[focaveis.length - 1];
    if (event.shiftKey && document.activeElement === primeiro) { event.preventDefault(); ultimo.focus(); }
    else if (!event.shiftKey && document.activeElement === ultimo) { event.preventDefault(); primeiro.focus(); }
  });

  document.addEventListener("click", (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.closest("[data-close='drawer']")) closeDrawer();
  });

  window.addEventListener("resize", () => {
    if ($(".plugin-screen")) ajustarAlturaDaTela();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (/** @type {HTMLDialogElement} */ ($("#confirmacao")).open) return; // o diálogo fecha sozinho
      if (!$("#drawer").hidden) { closeDrawer(); return; }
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
