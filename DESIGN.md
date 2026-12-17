---
name: SIA Console
description: Console operacional do Sistema Integrado de Automações — linguagem visual do prototipo SIAflow (Manrope + DM Mono, paleta azul institucional: neutros limpos, sidebar marinho sólida, acento azul).
colors:
  canvas: "#F4F5F7"
  card: "#FFFFFF"
  sunken: "#EBEEF2"
  sidebar: "#1E2A38"
  sidebar-muted: "#B4BFCC"
  sidebar-faint: "#8D9AAB"
  sidebar-active: "#8FB0E3"
  ink: "#1C2330"
  ink-soft: "#3F4857"
  ink-muted: "#545E6E"
  ink-faint: "#5C6676"
  line: "#DDE1E7"
  line-soft: "#ECEFF3"
  primary: "#2B5BA8"
  primary-hover: "#234C8E"
  primary-soft: "#E4ECF7"
  success: "#2F6B3F"
  success-soft: "#E3EFE6"
  warning: "#8A5A12"
  warning-soft: "#F7EBD5"
  danger: "#A3321F"
  danger-soft: "#F8E1DC"
typography:
  display:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 29px
    fontWeight: 800
    lineHeight: 1.22
  page-title:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 26px
    fontWeight: 800
    lineHeight: 1.2
  title:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 15px
    fontWeight: 800
    lineHeight: 1.3
  body:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Manrope, Segoe UI, system-ui, sans-serif"
    fontSize: 11px
    fontWeight: 700
    lineHeight: 1.2
  eyebrow:
    fontSize: 10px
    fontWeight: 800
    letterSpacing: 0.14em
    textTransform: uppercase
  mono:
    fontFamily: "DM Mono, Cascadia Mono, Consolas, monospace"
    fontSize: 12px
    fontWeight: 400
    fontVariantNumeric: tabular-nums
rounded:
  xs: 8px
  sm: 9px
  md: 10px
  lg: 15px
  xl: 18px
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 14px
  lg: 20px
  xl: 32px
components:
  sidebar:
    width: 252px
    backgroundColor: "{colors.sidebar}"
    textColor: "#E8EDF3"
  nav-item:
    height: 43px
    rounded: "{rounded.md}"
    activeBackground: "rgba(255, 255, 255, 0.1)"
    activeColor: "#FFFFFF"
    activeMarker: "3px à esquerda em {colors.sidebar-active}"
    activeIcon: "{colors.sidebar-active}"
  topbar:
    height: 75px
    backgroundColor: "rgba(244, 245, 247, 0.9)"
    blur: 8px
  hero-card:
    background: "{colors.sunken}"
    border: "1px solid {colors.line}"
    textColor: "{colors.ink}"
    attentionBackground: "{colors.warning-soft}"
    rounded: "{rounded.xl}"
    minHeight: 180px
  card:
    backgroundColor: "{colors.card}"
    border: "1px solid {colors.line}"
    rounded: "{rounded.lg}"
    padding: 22px 24px
    shadow: "0 3px 10px rgba(20, 32, 52, 0.02)"
  stat-card:
    minHeight: 144px
    rounded: "{rounded.lg}"
    iconRounded: full
    iconBackground: "{colors.sunken}"
    iconColor: "{colors.ink-muted}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#FFFFFF"
    shadow: none
    rounded: "{rounded.md}"
  button-secondary:
    backgroundColor: "#FFFFFF"
    border: "1px solid #D3D9E1"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.md}"
  pill:
    rounded: "{rounded.full}"
    fontSize: 11.5px
    fontWeight: 700
    textTransform: none
  table:
    headerSize: 9.5px
    headerColor: "{colors.ink-faint}"
    headerTransform: uppercase
    rowBorder: "{colors.line-soft}"
  input:
    height: 36px
    rounded: "{rounded.sm}"
    border: "1px solid {colors.line}"
    focusRing: "rgba(43, 91, 168, 0.14)"

## Rationale

- **Uma família tipográfica**: Manrope para UI (400–800, variável, embutida em `/fonts` com
  `font-display: swap`) e DM Mono para ids, durações, contadores e log — números tabulares.
- **Azul institucional**: a primeira paleta (teal saturado, gradientes com brilho, ícones em quatro
  cores) tinha cara de template; a segunda (creme e verde-musgo) não combinou com o escritório. Ficou
  a de sistema fiscal/bancário: neutros limpos `#F4F5F7`, texto `#1C2330`, sem cinza esverdeado.
- **Um acento só**: azul `#2B5BA8` para a ação primária, links e foco. Cor de estado só aparece
  quando significa algo: verde (deu certo), ocre (atenção) e tijolo (falhou). Ícones de estatística
  são neutros.
- **Hierarquia de superfícies**: canvas cinza-claro, cartão branco com borda `#DDE1E7`, sidebar
  marinho sólida `#1E2A38` (sem degradê); o item ativo tem fundo levemente mais claro e um filete
  azul-claro `#8FB0E3` à esquerda.
- **Sem decoração que não informa**: nenhum gradiente, brilho ou órbita. O destaque do painel é
  um cartão chapado um tom abaixo do fundo; quando algo pede atenção, ele passa para ocre claro.
- **Radii em uma escala só**: controles 8–10px, cartões 15px, hero 18px, pills 999px.
- **Painel com roteiro visual**: destaque chapado que muda de tom com a situação, 4 cartões de
  estatística com ícones neutros, atividade recente, "Próximos passos" com progresso real
  e "Como está o SIA".
- **Nada de dados falsos**: os valores dos cartões vêm do daemon (taxa de sucesso real das últimas
  100 execuções); tendências decorativas do prototipo que não têm fonte de dados ficaram de fora.
- **Fontes embutidas, nunca de CDN**: o console continua offline-capável — Google Fonts só foi a
  fonte dos arquivos `.woff2` vendidos em `sia-server/src/main/resources/web/fonts/`.
- **Acessibilidade preservada**: foco visível, `aria-live` no toast, `prefers-reduced-motion`,
  contraste AA (4.5:1) em todo texto, inclusive o mais apagado (`#5C6676` sobre `#EBEEF2`, `#8D9AAB` sobre a sidebar).

## Voz e comportamento

A interface conversa como um colega do escritório: direta, em português do dia a dia, sem jargão
técnico e sem forçar intimidade (nada de emojis ou exclamações para parecer simpática).

- **Diga o que aconteceu e o que fazer.** Erro bom: "Não consegui falar com o SIA. Confira se ele
  está aberto e se a rede está funcionando." Erro ruim: "falha HTTP 500".
- **Status em português.** O código continua com `SUCCESS`/`FAILURE`; a tela mostra Concluída,
  Falhou, Rodando, Na fila, Cancelada, Pulada (mapa `STATUS` em `web/js/base.js`).
- **Palavras da casa.** "Rotina" para o que o usuário executa, "plugin" para o que se instala,
  "ligar/desligar" em vez de habilitar/desabilitar. Nunca "core", "workspace" ou "operação".
- **Botões dizem a ação.** "Remover plugin", "Interromper", "Agendar" — não "OK" ou "Confirmar".
- **Estado vazio orienta.** Explica por que está vazio e, quando dá, traz o botão do próximo passo.
- **O painel abre com uma frase real.** O destaque do topo mostra o que mais importa agora
  (plugin que não carregou, falha nova, rotina rodando, tudo em dia) e muda para tom âmbar quando
  algo pede atenção. Nada de slogan.
- **Desfazer antes de confirmar.** Ações reversíveis (pausar agenda, desligar plugin, remover
  agenda) acontecem na hora com "Desfazer" no aviso; remover agenda só vai para o servidor quando o
  aviso some. Ações sem volta (remover plugin, interromper execução) pedem confirmação no próprio
  SIA, com o botão seguro em foco.
- **Entrada tolerante.** Chave colada com aspas ou "Bearer", caminho com aspas do "Copiar como
  caminho", intervalo "1h30"/"90 min", cron de 5 ou 6 campos, busca sem acento e em qualquer ordem.
- **Movimento discreto.** Conteúdo entra com 4px de deslize em ~240ms, painel lateral desliza, aviso
  sobe; tudo desligado com `prefers-reduced-motion`.
- **Teclado e leitor de tela.** Link "Pular para o conteúdo", `aria-current` no menu e nas abas,
  foco preso no painel lateral e devolvido ao fechar, Esc fecha, `/` busca no Histórico, status de
  carregamento e contadores anunciados.
