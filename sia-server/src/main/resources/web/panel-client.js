/**
 * Cliente do painel do plugin (servido pelo Core em /panel-client.js).
 *
 * Inclua no seu ui/panel.html:
 *
 *   <script src="/panel-client.js"></script>
 *
 * O que ele faz:
 *  - avisa o console da altura do conteúdo (o painel cresce e a página rola, sem cortar nada);
 *  - repassa as mensagens do console como eventos: `sia:init`, `sia:started`, `sia:result`;
 *  - expõe `window.sia.execute(automation, params)`, `sia.close()` e `sia.reportarAltura()`.
 */
(function () {
  var ultimaAltura = 0;
  var agendado = false;
  // so reporta altura quando o manifesto declara ui.fit: content (o Core avisa no sia:init)
  var modoContent = false;

  // Ate o Core dizer o modo, a barra interna fica escondida. No modo content o painel abre na
  // altura provisoria (menor que o conteudo) e a barra piscava ate a altura certa chegar.
  var raiz = document.documentElement;
  raiz.style.overflow = "hidden";
  function liberarRolagem() {
    raiz.style.overflow = "";
  }
  // Core antigo (sem fit) ou sem resposta: volta a rolar por dentro, para nada ficar inacessivel.
  var reserva = setTimeout(liberarRolagem, 3000);

  function alturaDoConteudo() {
    var html = document.documentElement;
    var corpo = document.body;
    return Math.max(
      html ? html.scrollHeight : 0,
      corpo ? corpo.scrollHeight : 0,
      corpo ? corpo.offsetHeight : 0
    );
  }

  function reportar() {
    if (!modoContent) return;
    var altura = Math.ceil(alturaDoConteudo());
    if (!altura || altura === ultimaAltura) return;
    ultimaAltura = altura;
    parent.postMessage({ type: "sia:height", height: altura }, "*");
  }

  function agendar() {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(function () {
      agendado = false;
      reportar();
    });
  }

  if (window.ResizeObserver) {
    new ResizeObserver(agendar).observe(document.documentElement);
  }
  if (window.MutationObserver) {
    new MutationObserver(agendar).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  }
  addEventListener("load", agendar);
  addEventListener("resize", agendar);
  setTimeout(agendar, 0);
  setTimeout(agendar, 120);
  setTimeout(agendar, 600);

  // respostas de sia.bridge(...)
  var sequencia = 0;
  var pendentes = {};

  // o console fala por postMessage; aqui vira evento de DOM para o painel escutar
  addEventListener("message", function (evento) {
    var mensagem = evento.data || {};
    if (typeof mensagem.type !== "string" || mensagem.type.indexOf("sia:") !== 0) return;
    if (evento.source !== parent) return;
    if (mensagem.type === "sia:bridge-result") {
      var pendente = pendentes[mensagem.id];
      if (!pendente) return;
      delete pendentes[mensagem.id];
      if (!mensagem.status) {
        pendente.reject(new Error(mensagem.erro || "sem resposta do SIA"));
        return;
      }
      var texto = mensagem.body || "";
      pendente.resolve({
        status: mensagem.status,
        ok: mensagem.status >= 200 && mensagem.status < 300,
        text: function () { return Promise.resolve(texto); },
        json: function () { return Promise.resolve(texto ? JSON.parse(texto) : null); },
      });
      return;
    }
    if (mensagem.type === "sia:init") {
      clearTimeout(reserva);
      modoContent = mensagem.fit === "content";
      // content: quem rola e a pagina do SIA, nunca o painel; area (ou Core sem fit): rola por dentro
      if (!modoContent) liberarRolagem();
      ultimaAltura = 0;
      agendar();
    }
    // o console pediu para conferir a altura depois de aplicar (evita sobra de 1-2px)
    if (mensagem.type === "sia:fit") {
      ultimaAltura = 0;
      agendar();
    }
    document.dispatchEvent(new CustomEvent(mensagem.type, { detail: mensagem }));
  });

  window.sia = {
    /** Executa uma automação; o resultado chega em `sia:result`. */
    execute: function (automation, params) {
      parent.postMessage({ type: "sia:execute", automation: automation, params: params || {} }, "*");
    },
    /** Fecha o painel (volta para a visão geral do plugin). */
    close: function () {
      parent.postMessage({ type: "sia:close" }, "*");
    },
    /** Recalcula a altura agora (útil depois de abrir um acordeão próprio). */
    reportarAltura: agendar,
    /**
     * Chama a ponte local do plugin (manifesto `ui.bridge`) pelo console, com a chave de quem esta
     * logado. Funciona com o console aberto em qualquer PC da rede. Devolve algo parecido com a
     * resposta do fetch: `{ status, ok, json(), text() }`.
     */
    bridge: function (method, path, body) {
      return new Promise(function (resolve, reject) {
        var id = "p" + ++sequencia + "-" + Date.now();
        pendentes[id] = { resolve: resolve, reject: reject };
        parent.postMessage({ type: "sia:bridge", id: id, method: method || "GET", path: path, body: body }, "*");
      });
    },
    /**
     * Abre a tela de Agendas do SIA já preenchida com o que o painel montou. A pessoa só escolhe
     * quando e as regras. `dados`: { automation, params, name, summary: [{label, value}], replace }.
     * `replace` (id recebido em sia:init.agenda) atualiza a agenda em vez de criar outra.
     * Nunca mande senhas em params: o SIA recusa campos sigilosos.
     */
    schedule: function (dados) {
      dados = dados || {};
      parent.postMessage({
        type: "sia:schedule",
        automation: dados.automation,
        params: dados.params || {},
        name: dados.name || "",
        summary: dados.summary || [],
        replace: dados.replace || null,
      }, "*");
    },
    /** Avisa o console que o painel terminou de montar. */
    ready: function () {
      parent.postMessage({ type: "sia:ready" }, "*");
    },
  };

  parent.postMessage({ type: "sia:ready" }, "*");
})();
