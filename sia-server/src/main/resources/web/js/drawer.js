/* SIA Console — Painel lateral de detalhes e atalhos globais.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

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
