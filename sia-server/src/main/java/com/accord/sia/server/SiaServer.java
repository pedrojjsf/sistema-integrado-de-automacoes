package com.accord.sia.server;

import com.accord.sia.auth.AuthorizationException;
import com.accord.sia.auth.Authorizer;
import com.accord.sia.auth.Permission;
import com.accord.sia.auth.Principal;
import com.accord.sia.auth.SiaRole;
import com.accord.sia.core.SiaCore;
import com.accord.sia.core.config.SiaConfig;
import io.javalin.Javalin;
import io.javalin.http.Context;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Daemon HTTP do SIA.
 *
 * <p>Regras que valem em toda rota: token obrigatorio, permissao por papel, corpo de requisicao
 * nunca logado e resposta de erro sem stack trace.
 */
public final class SiaServer implements AutoCloseable {

  private final SiaCore core;
  private final Authorizer authorizer = new Authorizer();
  private final Map<String, Principal> principals;
  private final String authMode;
  private final Principal anonymous;
  private final java.time.ZoneId zone;
  private final NavegadorDeArquivos.Limites limitesDeArquivos;
  private final Javalin app;
  private final RotasDeAcesso acesso;
  private final RotasDePlugins plugins;
  private final RotasDeExecucao execucao;
  private final RotasDeAgenda agenda;
  /** HTTPS: o conector TLS ja leva host e porta; o start nao cria o conector HTTP padrao. */
  private final boolean https;

  private SiaServer(
      SiaCore core,
      Map<String, Principal> principals,
      String authMode,
      Principal anonymous,
      java.time.ZoneId zone,
      SiaConfig.Server rede) {
    this.core = core;
    this.principals = Map.copyOf(principals);
    this.authMode = authMode;
    this.anonymous = anonymous;
    this.zone = zone;
    this.limitesDeArquivos =
        NavegadorDeArquivos.Limites.doSia(
            core.config().files().roots(),
            List.of(
                core.databasePath().toAbsolutePath().getParent(),
                java.nio.file.Path.of("config").toAbsolutePath()));
    this.https = rede != null && rede.https();
    Formatos formatos = new Formatos(zone);
    this.acesso = new RotasDeAcesso(core, authMode, !this.principals.isEmpty());
    this.plugins = new RotasDePlugins(core);
    this.execucao = new RotasDeExecucao(core, formatos);
    this.agenda = new RotasDeAgenda(core, formatos, limitesDeArquivos);
    org.eclipse.jetty.util.ssl.SslContextFactory.Server ssl = https ? Tls.contexto(rede.tls()) : null;
    this.app =
        Javalin.create(config -> {
          config.showJavalinBanner = false;
          // arquivos enviados pelo painel do plugin (certificado, planilha de CNPJs) em base64
          config.http.maxRequestSize = 32L * 1024 * 1024;
          if (ssl != null) {
            config.jetty.addConnector((server, httpConfig) -> {
              // acesso pelo IP da rede (sem SNI): nao recusar por nome do host
              httpConfig.addCustomizer(new org.eclipse.jetty.server.SecureRequestCustomizer(false));
              var conector = new org.eclipse.jetty.server.ServerConnector(server,
                  new org.eclipse.jetty.server.SslConnectionFactory(ssl, "http/1.1"),
                  new org.eclipse.jetty.server.HttpConnectionFactory(httpConfig));
              conector.setHost(rede.host());
              conector.setPort(rede.port());
              return conector;
            });
          }
          config.staticFiles.add(staticFiles -> {
            staticFiles.hostedPath = "/";
            staticFiles.directory = "/web";
            staticFiles.location = io.javalin.http.staticfiles.Location.CLASSPATH;
          });
        });
    registerRoutes();
  }

  public static SiaServer create(SiaConfig config) throws IOException {
    String mode = config.auth().mode().toLowerCase(Locale.ROOT);
    if ("keys".equals(mode)) {
      mode = "chaves";
    }
    if (!"dev".equals(mode) && !"none".equals(mode) && !"chaves".equals(mode)) {
      throw new IllegalStateException(
          "auth.mode=" + mode + " ainda nao suportado; use none (uso local), chaves ou dev");
    }
    java.time.ZoneId zone = config.scheduler().zoneId();
    if ("none".equals(mode)) {
      // sem login: so aceitavel quando o daemon nao sai da maquina
      if (!loopback(config.server().host())) {
        throw new IllegalStateException(
            "auth.mode=none exige bind em loopback (127.0.0.1/localhost); host atual: "
                + config.server().host());
      }
      Principal local = Principal.user("local", "Operador local", Set.of(SiaRole.ADMIN));
      return new SiaServer(coreWith(config), Map.of(), mode, local, zone, config.server());
    }
    Map<String, Principal> principals = new LinkedHashMap<>();
    config
        .auth()
        .tokens()
        .forEach((token, definition) ->
            principals.put(
                token,
                Principal.user(
                    definition.subject(), definition.name(), roles(definition.roles()))));
    if ("dev".equals(mode) && principals.isEmpty()) {
      throw new IllegalStateException("auth.mode=dev exige ao menos um token em auth.tokens");
    }
    SiaCore core = coreWith(config);
    if ("chaves".equals(mode) && principals.isEmpty()) {
      chaveInicial(core);
    }
    return new SiaServer(core, principals, mode, null, zone, config.server());
  }

  /**
   * Modo {@code chaves} sem nenhum administrador: cria a primeira chave de administrador e grava em
   * {@code data/chave-inicial.txt} (so no computador do SIA). Quem administra entra com ela, cria as
   * chaves de cada pessoa e apaga o arquivo.
   */
  static void chaveInicial(SiaCore core) throws IOException {
    if (core.accessKeys().activeAdmins() > 0) {
      return;
    }
    var criada = core.accessKeys().create("Administrador (chave inicial)", "admin", "system:sia");
    java.nio.file.Path pasta = core.databasePath().toAbsolutePath().getParent();
    java.nio.file.Path arquivo = pasta.resolve("chave-inicial.txt");
    java.nio.file.Files.writeString(
        arquivo,
        "Chave inicial de administrador do SIA (vale ate ser revogada na tela Acessos):\r\n"
            + criada.secret()
            + "\r\n\r\nEntre com ela, crie uma chave para cada pessoa e APAGUE este arquivo.\r\n",
        java.nio.charset.StandardCharsets.UTF_8);
    org.slf4j.LoggerFactory.getLogger(SiaServer.class)
        .warn("nenhum administrador: chave inicial gravada em {}", arquivo);
  }

  private static boolean loopback(String host) {
    return host == null
        || host.isBlank()
        || "127.0.0.1".equals(host)
        || "localhost".equalsIgnoreCase(host)
        || "::1".equals(host);
  }

  private static SiaCore coreWith(SiaConfig config) throws IOException {
    return SiaCore.start(config);
  }

  private static Set<SiaRole> roles(List<String> names) {
    return names.stream()
        .map(name -> SiaRole.valueOf(name.trim().toUpperCase(Locale.ROOT)))
        .collect(java.util.stream.Collectors.toUnmodifiableSet());
  }

  public SiaServer start(String host, int port) {
    if (https) {
      app.start(); // host e porta ja estao no conector TLS
    } else {
      app.start(host, port);
    }
    return this;
  }

  public boolean https() {
    return https;
  }

  public int port() {
    return app.port();
  }

  public SiaCore core() {
    return core;
  }

  @Override
  public void close() {
    app.stop();
    core.close();
  }

  private void registerRoutes() {
    // Roda antes de qualquer autorização: em auth.mode=none, bloqueia CSRF e DNS rebinding.
    app.before(ctx -> guardRequest(ctx));
    app.before(
        "/api/health", ctx -> authorize(ctx, Permission.HEALTH_READ, Permission.HEALTH_READ));
    app.before(
        "/api/plugins", ctx -> authorize(ctx, Permission.PLUGIN_READ, Permission.PLUGIN_MANAGE));
    app.before(
        "/api/plugins/*",
        ctx -> {
          if (rotaDaPonte(ctx)) {
            // painel do plugin falando com a ponte dele: quem acompanha le, quem executa altera
            authorize(ctx, Permission.RUN_READ, Permission.RUN_EXECUTE);
          } else {
            authorize(ctx, Permission.PLUGIN_READ, Permission.PLUGIN_MANAGE);
          }
        });
    app.before(
        "/api/automations", ctx -> authorize(ctx, Permission.PLUGIN_READ, Permission.PLUGIN_READ));
    app.before("/api/runs", ctx -> authorize(ctx, Permission.RUN_READ, Permission.RUN_EXECUTE));
    app.before("/api/runs/*", ctx -> authorize(ctx, Permission.RUN_READ, Permission.RUN_EXECUTE));

    app.get("/", ctx -> ctx.redirect("/index.html"));
    app.before("/api/me", ctx -> authorize(ctx, Permission.HEALTH_READ, Permission.HEALTH_READ));
    app.before(
        "/api/access-keys*",
        ctx -> authorize(ctx, Permission.ACCESS_MANAGE, Permission.ACCESS_MANAGE));
    app.get("/api/me", acesso::me);
    app.get("/api/access-keys", acesso::accessKeys);
    app.post("/api/access-keys", acesso::createAccessKey);
    app.post("/api/access-keys/{id}/revoke", acesso::revokeAccessKey);
    app.get("/api/health", this::health);
    app.get("/api/plugins", plugins::plugins);
    app.get("/api/plugins/{id}", plugins::plugin);
    app.get("/api/plugins/{id}/ui/*", plugins::pluginUi);
    app.get("/api/plugins/{id}/bridge/*", plugins::pluginBridge);
    app.post("/api/plugins/{id}/bridge/*", plugins::pluginBridge);
    app.get("/api/plugins/{id}/settings", plugins::pluginSettings);
    app.post("/api/plugins/{id}/settings", plugins::savePluginSettings);
    app.get("/api/automations", plugins::automations);
    app.post("/api/runs", execucao::createRun);
    app.get("/api/runs/{id}/events", execucao::events);
    app.get("/api/runs", execucao::runs);
    app.get("/api/runs/{id}", execucao::run);
    app.get("/api/runs/{id}/logs", execucao::logs);
    app.post("/api/runs/{id}/cancel", execucao::cancel);
    app.post("/api/plugins/validate", plugins::validatePlugin);
    app.post("/api/plugins/install", plugins::installPlugin);
    app.post("/api/plugins/upload", plugins::uploadPlugin);
    app.post("/api/plugins/{id}/enable", ctx -> plugins.changeState(ctx, true));
    app.post("/api/plugins/{id}/disable", ctx -> plugins.changeState(ctx, false));
    app.post("/api/plugins/{id}/reload", plugins::reloadPlugin);
    app.post("/api/plugins/{id}/uninstall", plugins::uninstallPlugin);
    app.before(
        "/api/schedules",
        ctx -> authorize(ctx, Permission.SCHEDULE_MANAGE, Permission.SCHEDULE_MANAGE));
    app.before(
        "/api/schedules/*",
        ctx -> authorize(ctx, Permission.SCHEDULE_MANAGE, Permission.SCHEDULE_MANAGE));
    app.get("/api/schedules", agenda::schedules);
    app.get("/api/schedules/browse", agenda::browseFiles);
    app.post("/api/schedules", agenda::createSchedule);
    app.put("/api/schedules/{id}", agenda::updateSchedule);
    app.post("/api/schedules/{id}/run", agenda::runScheduleNow);
    app.post("/api/schedules/{id}/enable", ctx -> agenda.setScheduleState(ctx, true));
    app.post("/api/schedules/{id}/disable", ctx -> agenda.setScheduleState(ctx, false));
    app.delete("/api/schedules/{id}", agenda::deleteSchedule);
    app.before(
        "/api/workflows*", ctx -> authorize(ctx, Permission.RUN_READ, Permission.RUN_EXECUTE));
    app.get("/api/workflows", execucao::workflows);
    app.post("/api/workflows/{name}/runs", execucao::runWorkflow);
    app.get("/api/workflows/runs", execucao::workflowRuns);
    app.get("/api/workflows/runs/{id}", execucao::workflowRun);
    app.post("/api/workflows/runs/{id}/resume", execucao::resumeWorkflow);
    app.get("/openapi.yaml", this::openapi);

    app.exception(
        AuthorizationException.class,
        (error, ctx) -> {
          boolean forbidden = error.reason() == AuthorizationException.Reason.FORBIDDEN;
          ctx.status(forbidden ? 403 : 401).json(Map.of("error", error.getMessage()));
        });
    app.exception(
        io.javalin.http.BadRequestResponse.class,
        (error, ctx) -> ctx.status(400).json(Map.of("error", "corpo da requisicao invalido")));
    app.exception(
        com.fasterxml.jackson.core.JsonProcessingException.class,
        (error, ctx) ->
            ctx.status(400).json(Map.of("error", "JSON invalido: " + error.getOriginalMessage())));
    app.exception(
        IllegalStateException.class,
        (error, ctx) -> ctx.status(409).json(Map.of("error", error.getMessage())));
    // plugin recusado (manifesto, versao minima do SIA, classe que nao carrega): o motivo vai
    // para quem instalou, em vez de um "erro interno"
    app.exception(
        com.accord.sia.api.InvalidPluginException.class,
        (error, ctx) -> ctx.status(400).json(Map.of("error", error.getMessage())));
    app.exception(
        com.accord.sia.api.PluginLoadException.class,
        (error, ctx) -> ctx.status(400).json(Map.of("error", error.getMessage())));
    app.exception(
        java.util.zip.ZipException.class,
        (error, ctx) ->
            ctx.status(400).json(Map.of("error", "o arquivo enviado nao e um .jar valido")));
    app.exception(
        java.nio.file.NoSuchFileException.class,
        (error, ctx) ->
            ctx.status(400).json(Map.of("error", "arquivo nao encontrado: " + error.getFile())));
    app.exception(
        IllegalArgumentException.class,
        (error, ctx) -> ctx.status(400).json(Map.of("error", error.getMessage())));
    app.exception(
        Exception.class,
        (error, ctx) -> {
          ctx.status(500).json(Map.of("error", "erro interno"));
        });
  }

  private void authorize(Context ctx, Permission read, Permission write) {
    if (telaDoPlugin(ctx)) {
      return;
    }
    Principal principal;
    if ("none".equals(authMode)) {
      principal = anonymous;
    } else {
      String token = bearer(ctx);
      principal =
          principals.entrySet().stream()
              .filter(entry -> constantTimeEquals(entry.getKey(), token))
              .map(Map.Entry::getValue)
              .findFirst()
              .or(() -> core.accessKeys().authenticate(token).map(SiaServer::principalDaChave))
              .orElseThrow(() ->
                  new AuthorizationException(
                      AuthorizationException.Reason.UNAUTHENTICATED, "token ausente ou invalido"));
    }
    Permission required = "GET".equalsIgnoreCase(ctx.method().name()) ? read : write;
    authorizer.require(principal, required);
    ctx.attribute("principal", principal);
  }

  static Principal principalDaChave(com.accord.sia.core.access.AccessKeys.AccessKey key) {
    return Principal.user(
        "chave:" + key.id(), key.name(), Set.of(SiaRole.valueOf(key.role().toUpperCase(Locale.ROOT))));
  }

  /**
   * Os arquivos da tela do plugin (GET em {@code /api/plugins/{id}/ui/...}) carregam num iframe,
   * e o navegador nao manda o header {@code Authorization} em navegacao de iframe. Por isso essa
   * rota e publica, como o proprio console estatico: entrega so codigo de interface (HTML, JS,
   * CSS) do plugin instalado, nunca dados. Tudo o que o painel faz no SIA passa pelo console por
   * mensagens e continua exigindo a chave.
   */
  private static boolean telaDoPlugin(Context ctx) {
    if (!"GET".equalsIgnoreCase(ctx.method().name())) {
      return false;
    }
    String path = ctx.path();
    if (!path.startsWith("/api/plugins/")) {
      return false;
    }
    String resto = path.substring("/api/plugins/".length());
    int barra = resto.indexOf('/');
    return barra > 0 && resto.startsWith("ui/", barra + 1);
  }

  /**
   * Em {@code auth.mode=none} não há header de autorização que impeça um site aberto no navegador
   * de disparar {@code POST} contra o daemon via CSRF ou DNS rebinding (resolver o domínio do
   * atacante para {@code 127.0.0.1}). Por isso, para requisições que mudam estado:
   *
   * <ul>
   *   <li>o {@code Host} tem de ser loopback — bloqueia DNS rebinding;
   *   <li>se houver {@code Origin} (navegador), ele tem de ser loopback — bloqueia CSRF.
   * </ul>
   *
   * CLIs e curl não enviam {@code Origin}, então continuam funcionando; o navegador sempre envia
   * {@code Origin} em POST cross-origin.
   */
  private void guardRequest(Context ctx) {
    if (!"none".equals(authMode)) {
      return;
    }
    String method = ctx.method().name();
    if ("GET".equalsIgnoreCase(method)
        || "HEAD".equalsIgnoreCase(method)
        || "OPTIONS".equalsIgnoreCase(method)) {
      return;
    }

    String host = headerHost(ctx.header("Host"));
    if (!host.isEmpty() && !loopback(host)) {
      throw new AuthorizationException(
          AuthorizationException.Reason.FORBIDDEN,
          "Host '" + host + "' nao permitido em auth.mode=none");
    }

    String origin = headerHost(ctx.header("Origin"));
    if (!origin.isEmpty() && !loopback(origin)) {
      throw new AuthorizationException(
          AuthorizationException.Reason.FORBIDDEN,
          "Origem cross-origin bloqueada em auth.mode=none");
    }
  }

  /** Extrai só o host (sem porta/esquema) de um cabeçalho Host ou Origin. */
  private static String headerHost(String value) {
    if (value == null || value.isBlank()) {
      return "";
    }
    String trimmed = value.trim();
    if (trimmed.contains("://")) {
      try {
        trimmed = java.net.URI.create(trimmed).getHost();
      } catch (IllegalArgumentException ignored) {
        return trimmed;
      }
    }
    if (trimmed == null) {
      return "";
    }
    int colon = trimmed.indexOf(':');
    return colon < 0 ? trimmed : trimmed.substring(0, colon);
  }

  private static String bearer(Context ctx) {
    String header = Optional.ofNullable(ctx.header("Authorization")).orElse("");
    return header.toLowerCase(Locale.ROOT).startsWith("bearer ") ? header.substring(7).trim() : "";
  }

  private static boolean constantTimeEquals(String expected, String provided) {
    if (provided == null || provided.isEmpty()) {
      return false;
    }
    return java.security.MessageDigest.isEqual(
        expected.getBytes(java.nio.charset.StandardCharsets.UTF_8),
        provided.getBytes(java.nio.charset.StandardCharsets.UTF_8));
  }

  private void health(Context ctx) {
    Map<String, Object> view = new java.util.LinkedHashMap<>();
    view.put("status", "ok");
    view.put("version", com.accord.sia.core.SiaVersion.atual());
    view.put("builtAt", com.accord.sia.core.SiaVersion.compiladoEm());
    view.put("auth", authMode);
    view.put("plugins", core.plugins().size());
    view.put("running", core.runningCount());
    view.put("failures", core.loadFailures());
    ctx.json(view);
  }

  private static boolean rotaDaPonte(Context ctx) {
    String path = ctx.path();
    if (!path.startsWith("/api/plugins/")) {
      return false;
    }
    String resto = path.substring("/api/plugins/".length());
    int barra = resto.indexOf('/');
    return barra > 0 && resto.startsWith("bridge/", barra + 1);
  }

  private void openapi(Context ctx) throws java.io.IOException {
    ctx.contentType("application/yaml");
    ctx.result(
        SiaServer.class.getResourceAsStream("/openapi.yaml") == null
            ? "openapi: 3.0.3"
            : new String(
                SiaServer.class.getResourceAsStream("/openapi.yaml").readAllBytes(),
                java.nio.charset.StandardCharsets.UTF_8));
  }

  /** Corpo do {@code POST /api/workflows/{name}/runs}. */
  public record WorkflowInputsPayload(Map<String, Object> inputs) {}

  /** Corpo do {@code POST /api/schedules}. */
  public record SchedulePayload(
      String name,
      String kind,
      String automation,
      String workflow,
      com.accord.sia.core.schedule.Trigger trigger,
      Map<String, String> params,
      com.accord.sia.core.schedule.ScheduleOptions.Rules rules,
      java.util.List<com.accord.sia.core.schedule.ScheduleOptions.SummaryItem> summary,
      String origin) {

    /** Fluxo quando {@code kind=workflow} (aceita o nome em {@code workflow} ou em {@code automation}). */
    String alvo() {
      boolean fluxo = com.accord.sia.core.schedule.ScheduleOptions.WORKFLOW.equals(kind);
      return fluxo && workflow != null && !workflow.isBlank() ? workflow : automation;
    }

    com.accord.sia.core.schedule.ScheduleOptions opcoes() {
      return new com.accord.sia.core.schedule.ScheduleOptions(kind, rules, summary, origin);
    }
  }

  /** Corpo dos endpoints de plugin. */
  public record PluginPathPayload(String path) {}

  /** Corpo do {@code POST /api/runs}. */
  public record RunRequestPayload(String automation, Map<String, Object> params) {
    static final String TRIGGER_API = "api";
  }
}
