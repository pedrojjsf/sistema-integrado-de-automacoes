---
name: SIA Console
description: Console operacional do Sistema Integrado de Automações — linguagem visual do prototipo SIAflow (Manrope + DM Mono, canvas claro, sidebar verde-escura, acento teal).
colors:
  canvas: "#F6F7F4"
  card: "#FFFFFF"
  sunken: "#F4F6F3"
  sidebar: "#112025"
  sidebar-muted: "#8D9A9F"
  ink: "#17232A"
  ink-soft: "#485961"
  ink-faint: "#94A0A3"
  on-dark: "#EAF0F0"
  on-dark-soft: "#7E9194"
  line: "#E2E6E3"
  line-soft: "#EEF1EE"
  primary: "#0C7E87"
  primary-hover: "#0B7881"
  teal-dark: "#096B77"
  hero-grad-start: "#0D4A56"
  mint: "#DFF4ED"
  mint-strong: "#43C49C"
  violet: "#776BE7"
  amber: "#DC9740"
  red: "#CA6C61"
  badge: "#C7665F"
  success: "#21805F"
  warning: "#A96D22"
  danger: "#B3453C"
  tint-blue: "#EDF3FF"
  tint-teal: "#E7F6F2"
  tint-violet: "#F0EDFF"
  tint-green: "#E7F5EF"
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
    textColor: "{colors.on-dark}"
  nav-item:
    height: 43px
    rounded: "{rounded.md}"
    activeColor: "#E8FFFF"
    activeIcon: "#48C7C0"
  topbar:
    height: 75px
    backgroundColor: "rgba(249, 250, 247, 0.85)"
    blur: 8px
  hero-card:
    background: "radial-gradient(circle at 72% 30%, rgba(42,187,174,.38), transparent 28%), linear-gradient(122deg, #0d4a56, #096b77 53%, #0c7e87)"
    textColor: "#FFFFFF"
    rounded: "{rounded.xl}"
    minHeight: 226px
  card:
    backgroundColor: "{colors.card}"
    border: "1px solid {colors.line}"
    rounded: "{rounded.lg}"
    padding: 22px 24px
    shadow: "0 3px 10px rgba(31, 60, 60, 0.02)"
  stat-card:
    minHeight: 144px
    rounded: "{rounded.lg}"
    iconRounded: full
    iconTints: "{colors.tint-blue} / {colors.tint-teal} / {colors.tint-violet} / {colors.tint-green}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#EFFFFF"
    shadow: "0 8px 18px rgba(12, 126, 135, 0.16)"
    rounded: "{rounded.md}"
  button-secondary:
    backgroundColor: "#FFFFFF"
    border: "1px solid #DCE3E0"
    textColor: "#44555B"
    rounded: "{rounded.md}"
  pill:
    rounded: "{rounded.full}"
    fontSize: 9px
    fontWeight: 800
    textTransform: uppercase
  table:
    headerSize: 9.5px
    headerColor: "{colors.ink-faint}"
    headerTransform: uppercase
    rowBorder: "{colors.line-soft}"
  input:
    height: 36px
    rounded: "{rounded.sm}"
    border: "1px solid {colors.line}"
    focusRing: "rgba(8, 127, 140, 0.14)"

## Rationale

- **Uma família tipográfica**: Manrope para UI (400–800, variável, embutida em `/fonts` com
  `font-display: swap`) e DM Mono para ids, durações, contadores e log — números tabulares.
- **Um acento só**: teal `#0C7E87` para a ação primária e estados ativos; os ícones de estatística
  usam quatro tintas (azul, teal, violeta, verde) como no prototipo, sem novos matizes.
- **Hierarquia de superfícies**: canvas `#F6F7F4`, cartão branco com borda `#E2E6E3`, sidebar
  `#112025` com itens em `#8D9A9F` e ativo em `#E8FFFF` com ícone `#48C7C0`.
- **Radii em uma escala só**: controles 8–10px, cartões 15px, hero 18px, pills 999px.
- **Painel com roteiro visual**: hero em gradiente teal (com orbitas decorativas), 4 cartões de
  estatística com ícones em disco colorido, atividade recente, "Próximos passos" com progresso real
  e "Saúde do core".
- **Nada de dados falsos**: os valores dos cartões vêm do daemon (taxa de sucesso real das últimas
  100 execuções); tendências decorativas do prototipo que não têm fonte de dados ficaram de fora.
- **Fontes embutidas, nunca de CDN**: o console continua offline-capável — Google Fonts só foi a
  fonte dos arquivos `.woff2` vendidos em `sia-server/src/main/resources/web/fonts/`.
- **Acessibilidade preservada**: foco visível, `aria-live` no toast, `prefers-reduced-motion`,
  contraste AA nos textos sobre o hero e na sidebar.
