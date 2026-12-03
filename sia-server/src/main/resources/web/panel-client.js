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

  // o console fala por postMessage; aqui vira evento de DOM para o painel escutar
  addEventListener("message", function (evento) {
    var mensagem = evento.data || {};
    if (typeof mensagem.type !== "string" || mensagem.type.indexOf("sia:") !== 0) return;
    if (mensagem.type === "sia:init" && mensagem.fit) {
      modoContent = mensagem.fit === "content";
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
    /** Avisa o console que o painel terminou de montar. */
    ready: function () {
      parent.postMessage({ type: "sia:ready" }, "*");
    },
  };

  parent.postMessage({ type: "sia:ready" }, "*");
})();
