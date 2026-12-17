/* SIA Console — Rotas do console (#pagina). Fica depois das paginas: VIEWS aponta para elas.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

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
    if (id) {
      // entrando direto num link do plugin (ou recarregando): o rodape tambem precisa saber do SIA
      loadConnection();
      return abrirPlugin(id, params.tab || "visao", params.automation);
    }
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
