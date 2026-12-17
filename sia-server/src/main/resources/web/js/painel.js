/* SIA Console — Pagina inicial (painel).
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function renderPainel() {
  const content = $("#content");
  content.replaceChildren(skeleton(4));
  try {
    const [health, plugins, ultimas] = /** @type {[Health, PluginInfo[], Run[]]} */ (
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
