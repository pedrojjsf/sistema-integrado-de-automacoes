package com.accord.sia.server;

import com.accord.sia.api.Actor;
import com.accord.sia.api.AutomationDescriptor;
import com.accord.sia.api.InvalidPluginException;
import com.accord.sia.api.ParamSpec;
import com.accord.sia.api.Parameters;
import com.accord.sia.api.PluginLoadException;
import com.accord.sia.api.RunId;
import com.accord.sia.auth.AuthorizationException;
import com.accord.sia.auth.Authorizer;
import com.accord.sia.auth.Permission;
import com.accord.sia.auth.Principal;
import com.accord.sia.auth.SiaRole;
import com.accord.sia.core.SiaCore;
import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.plugin.LoadedPlugin;
import com.accord.sia.core.plugin.PluginUi;
import com.accord.sia.core.run.RunRecord;
import io.javalin.Javalin;
import io.javalin.http.Context;
import java.io.IOException;
import java.time.Instant;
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
    app.get("/api/me", this::me);
    app.get("/api/access-keys", this::accessKeys);
    app.post("/api/access-keys", this::createAccessKey);
    app.post("/api/access-keys/{id}/revoke", this::revokeAccessKey);
    app.get("/api/health", this::health);
    app.get("/api/plugins", this::plugins);
    app.get("/api/plugins/{id}", this::plugin);
    app.get("/api/plugins/{id}/ui/*", this::pluginUi);
    app.get("/api/plugins/{id}/bridge/*", this::pluginBridge);
    app.post("/api/plugins/{id}/bridge/*", this::pluginBridge);
    app.get("/api/plugins/{id}/settings", this::pluginSettings);
    app.post("/api/plugins/{id}/settings", this::savePluginSettings);
    app.get("/api/automations", this::automations);
    app.post("/api/runs", this::createRun);
    app.get("/api/runs/{id}/events", this::events);
    app.get("/api/runs", this::runs);
    app.get("/api/runs/{id}", this::run);
    app.get("/api/runs/{id}/logs", this::logs);
    app.post("/api/runs/{id}/cancel", this::cancel);
    app.post("/api/plugins/validate", this::validatePlugin);
    app.post("/api/plugins/install", this::installPlugin);
    app.post("/api/plugins/{id}/enable", ctx -> changeState(ctx, true));
    app.post("/api/plugins/{id}/disable", ctx -> changeState(ctx, false));
    app.post("/api/plugins/{id}/reload", this::reloadPlugin);
    app.post("/api/plugins/{id}/uninstall", this::uninstallPlugin);
    app.before(
        "/api/schedules",
        ctx -> authorize(ctx, Permission.SCHEDULE_MANAGE, Permission.SCHEDULE_MANAGE));
    app.before(
        "/api/schedules/*",
        ctx -> authorize(ctx, Permission.SCHEDULE_MANAGE, Permission.SCHEDULE_MANAGE));
    app.get("/api/schedules", this::schedules);
    app.get("/api/schedules/browse", this::browseFiles);
    app.post("/api/schedules", this::createSchedule);
    app.put("/api/schedules/{id}", this::updateSchedule);
    app.post("/api/schedules/{id}/run", this::runScheduleNow);
    app.post("/api/schedules/{id}/enable", ctx -> setScheduleState(ctx, true));
    app.post("/api/schedules/{id}/disable", ctx -> setScheduleState(ctx, false));
    app.delete("/api/schedules/{id}", this::deleteSchedule);
    app.before(
        "/api/workflows*", ctx -> authorize(ctx, Permission.RUN_READ, Permission.RUN_EXECUTE));
    app.get("/api/workflows", this::workflows);
    app.post("/api/workflows/{name}/runs", this::runWorkflow);
    app.get("/api/workflows/runs", this::workflowRuns);
    app.get("/api/workflows/runs/{id}", this::workflowRun);
    app.post("/api/workflows/runs/{id}/resume", this::resumeWorkflow);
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

  /** Quem esta usando o console agora (para mostrar o nome e o que pode fazer). */
  private void me(Context ctx) {
    Principal principal = ctx.attribute("principal");
    String papel =
        principal.roles().contains(SiaRole.ADMIN)
            ? "admin"
            : principal.roles().contains(SiaRole.OPERATOR) ? "operator" : "viewer";
    ctx.json(Map.of(
        "name", principal.displayName() == null ? principal.subject() : principal.displayName(),
        "role", papel,
        "auth", authMode,
        "canManageAccess", principal.can(Permission.ACCESS_MANAGE)));
  }

  private void accessKeys(Context ctx) {
    ctx.json(core.accessKeys().list().stream().map(SiaServer::accessKeyView).toList());
  }

  private void createAccessKey(Context ctx) {
    var payload = ctx.bodyAsClass(AccessKeyPayload.class);
    Principal principal = ctx.attribute("principal");
    var criada = core.accessKeys().create(payload.name(), payload.role(), principal.subject());
    Map<String, Object> view = new LinkedHashMap<>(accessKeyView(criada.key()));
    view.put("secret", criada.secret());
    ctx.header("Cache-Control", "no-store");
    ctx.status(201).json(view);
  }

  private void revokeAccessKey(Context ctx) {
    String id = ctx.pathParam("id");
    var chave =
        core.accessKeys().find(id).orElseThrow(() -> new IllegalArgumentException("chave desconhecida: " + id));
    Principal principal = ctx.attribute("principal");
    if (("chave:" + id).equals(principal.subject())) {
      throw new IllegalStateException("voce nao pode revogar a chave que esta usando agora");
    }
    if (chave.active() && "admin".equals(chave.role()) && core.accessKeys().activeAdmins() <= 1
        && principals.isEmpty() && !"none".equals(authMode)) {
      throw new IllegalStateException("essa e a ultima chave de administrador; crie outra antes");
    }
    core.accessKeys().revoke(id);
    ctx.json(accessKeyView(core.accessKeys().find(id).orElseThrow()));
  }

  private static Map<String, Object> accessKeyView(com.accord.sia.core.access.AccessKeys.AccessKey key) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", key.id());
    view.put("name", key.name());
    view.put("role", key.role());
    view.put("prefix", key.prefix());
    view.put("createdAt", key.createdAt() == null ? null : key.createdAt().toString());
    view.put("lastUsedAt", key.lastUsedAt() == null ? null : key.lastUsedAt().toString());
    view.put("revokedAt", key.revokedAt() == null ? null : key.revokedAt().toString());
    view.put("active", key.active());
    return view;
  }

  /** Corpo do {@code POST /api/access-keys}. */
  record AccessKeyPayload(String name, String role) {}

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
    ctx.json(
        Map.of(
            "status",
            "ok",
            "version",
            "1.0.0",
            "auth",
            authMode,
            "plugins",
            core.plugins().size(),
            "running",
            core.runningCount(),
            "failures",
            core.loadFailures()));
  }

  private void plugins(Context ctx) {
    ctx.json(core.plugins().stream().map(this::pluginView).toList());
  }

  private void plugin(Context ctx) {
    String id = ctx.pathParam("id");
    LoadedPlugin plugin =
        core.plugin(id)
            .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
    ctx.json(pluginView(plugin));
  }

  private Map<String, Object> pluginView(LoadedPlugin plugin) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", plugin.id());
    view.put("name", plugin.manifest().name());
    view.put("version", plugin.manifest().version());
    view.put("description", plugin.manifest().description());
    view.put("state", plugin.state().name());
    view.put("hasSettings", !plugin.manifest().settings().isEmpty());
    view.put("automations", plugin.instance().automations().stream().map(a -> a.id()).toList());
    var ui = plugin.manifest().ui();
    view.put(
        "ui",
        ui == null
            ? null
            : Map.of(
                "entry", ui.entry(),
                "width", ui.width(),
                "height", ui.height(),
                "fit", ui.fit(),
                "bridge", ui.bridge() != null));
    return view;
  }

  /**
   * Campos da aba "Configuracoes" do plugin com os valores atuais. Segredos voltam so como
   * "definido" (sim/nao), nunca o valor.
   */
  private void pluginSettings(Context ctx) {
    ctx.json(settingsView(knownPlugin(ctx.pathParam("id")), null));
  }

  /**
   * Grava os campos. Campos {@code password} vazios mantem o segredo atual; preenchidos vao para o
   * cofre (e o valor nao e registrado em lugar nenhum alem dele).
   */
  private void savePluginSettings(Context ctx) {
    LoadedPlugin plugin = knownPlugin(ctx.pathParam("id"));
    var manifest = plugin.manifest();
    @SuppressWarnings("unchecked")
    Map<String, Object> body = ctx.bodyAsClass(Map.class);
    Object raw = body == null ? null : body.get("values");
    if (!(raw instanceof Map<?, ?> input)) {
      throw new IllegalArgumentException("informe values");
    }
    Map<String, String> plain = new LinkedHashMap<>();
    Map<String, String> secrets = new LinkedHashMap<>();
    for (var setting : manifest.settings()) {
      if (!input.containsKey(setting.key())) {
        continue;
      }
      Object value = input.get(setting.key());
      String text = value == null ? "" : String.valueOf(value);
      if (setting.secret()) {
        if (!text.isBlank()) {
          secrets.put(setting.key(), text);
        }
      } else {
        plain.put(setting.key(), text);
      }
    }
    core.pluginSettings().save(manifest, plain);
    boolean persisted = true;
    for (var entry : secrets.entrySet()) {
      persisted &= core.secretVault().define(plugin.id(), entry.getKey(), entry.getValue());
    }
    ctx.json(settingsView(plugin, secrets.isEmpty() ? null : persisted));
  }

  private LoadedPlugin knownPlugin(String id) {
    return core.plugin(id)
        .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
  }

  private Map<String, Object> settingsView(LoadedPlugin plugin, Boolean secretsPersisted) {
    var manifest = plugin.manifest();
    List<Map<String, Object>> fields = new java.util.ArrayList<>();
    for (var setting : manifest.settings()) {
      Map<String, Object> field = new LinkedHashMap<>();
      field.put("key", setting.key());
      field.put("label", setting.label() == null ? setting.key() : setting.label());
      field.put("type", setting.type());
      field.put("help", setting.help());
      field.put("group", setting.group());
      field.put("required", setting.required());
      field.put(
          "options",
          setting.options().stream()
              .map(o ->
                  Map.of("value", o.value(), "label", o.label() == null ? o.value() : o.label()))
              .toList());
      if (setting.secret()) {
        field.put("defined", core.secretVault().isDefined(plugin.id(), setting.key()));
      } else {
        String value = core.pluginSettings().value(manifest, setting.key());
        field.put("value", value == null ? "" : value);
      }
      fields.add(field);
    }
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("plugin", plugin.id());
    view.put("fields", fields);
    if (secretsPersisted != null) {
      view.put("secretsPersisted", secretsPersisted);
    }
    return view;
  }

  /** Serve a interface propria do plugin, restrita aos arquivos dentro da pasta declarada. */
  private void pluginUi(Context ctx) {
    String id = ctx.pathParam("id");
    LoadedPlugin plugin =
        core.plugin(id)
            .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
    String marker = "/ui/";
    int index = ctx.path().indexOf(marker);
    String path = index < 0 ? "" : ctx.path().substring(index + marker.length());
    try {
      PluginUi.Resource resource = PluginUi.read(plugin, path);
      ctx.contentType(resource.contentType());
      ctx.header("Cache-Control", "no-cache");
      ctx.result(new java.io.ByteArrayInputStream(resource.content()));
    } catch (java.io.IOException error) {
      throw new IllegalArgumentException(error.getMessage());
    }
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

  private static final java.net.http.HttpClient PONTE =
      java.net.http.HttpClient.newBuilder()
          .connectTimeout(java.time.Duration.ofSeconds(3))
          .build();

  /**
   * Repassa a chamada do painel para a ponte local do plugin ({@code ui.bridge}, sempre em
   * 127.0.0.1). A ponte continua fechada para a rede: so o SIA fala com ela, e so depois de
   * conferir a chave de quem pediu. Assim o painel aberto em outro PC usa o computador do SIA.
   */
  private void pluginBridge(Context ctx) throws Exception {
    String id = ctx.pathParam("id");
    LoadedPlugin plugin =
        core.plugin(id)
            .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
    var ui = plugin.manifest().ui();
    if (ui == null || ui.bridge() == null) {
      throw new IllegalArgumentException("o plugin " + id + " nao declara ui.bridge");
    }
    String marker = "/bridge/";
    String rota = ctx.path().substring(ctx.path().indexOf(marker) + marker.length());
    if (rota.contains("..") || rota.contains("//") || rota.contains("\\")) {
      throw new IllegalArgumentException("rota invalida");
    }
    String query = ctx.queryString();
    java.net.URI alvo =
        java.net.URI.create(
            "http://127.0.0.1:" + ui.bridge() + "/" + rota + (query == null ? "" : "?" + query));
    var pedido =
        java.net.http.HttpRequest.newBuilder(alvo)
            .timeout(java.time.Duration.ofMinutes(10))
            // so o SIA conhece: a ponte que confere isto nao atende sites abertos no navegador
            .header(com.accord.sia.core.context.PluginContextFactory.BRIDGE_HEADER, core.bridgeToken(id));
    if ("POST".equalsIgnoreCase(ctx.method().name())) {
      String tipo = ctx.contentType();
      pedido.header("Content-Type", tipo == null ? "application/json" : tipo);
      pedido.POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(ctx.bodyAsBytes()));
    } else {
      pedido.GET();
    }
    java.net.http.HttpResponse<byte[]> resposta;
    try {
      resposta = PONTE.send(pedido.build(), java.net.http.HttpResponse.BodyHandlers.ofByteArray());
    } catch (java.net.ConnectException erro) {
      ctx.status(502).json(Map.of("ok", false, "mensagem",
          "a ponte do plugin nao respondeu no computador do SIA (porta " + ui.bridge() + ")"));
      return;
    }
    ctx.status(resposta.statusCode());
    ctx.contentType(resposta.headers().firstValue("Content-Type").orElse("application/json"));
    ctx.header("Cache-Control", "no-store");
    ctx.result(resposta.body());
  }

  private void automations(Context ctx) {
    ctx.json(core.automations().stream().map(this::automationView).toList());
  }

  private Map<String, Object> automationView(AutomationDescriptor descriptor) {
    return Map.of(
        "id", descriptor.id(),
        "name", descriptor.name(),
        "description", descriptor.description() == null ? "" : descriptor.description(),
        "persistOutputs", descriptor.persistOutputs(),
        "params", descriptor.params().stream().map(this::paramView).toList());
  }

  private Map<String, Object> paramView(ParamSpec spec) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("name", spec.name());
    view.put("type", spec.type().name());
    view.put("required", spec.required());
    view.put("sensitive", spec.sensitive());
    view.put("description", spec.description() == null ? "" : spec.description());
    view.put("defaultValue", spec.sensitive() ? null : spec.defaultValue());
    var ui = spec.ui();
    Map<String, Object> uiView = new LinkedHashMap<>();
    uiView.put("kind", ui.kind());
    uiView.put("accept", ui.accept());
    uiView.put("advanced", ui.advanced());
    uiView.put(
        "choices",
        ui.choices().stream().map(c -> Map.of("value", c.value(), "label", c.label())).toList());
    view.put("ui", uiView);
    return view;
  }

  private void createRun(Context ctx) {
    RunRequestPayload payload =
        ctx.bodyValidator(RunRequestPayload.class)
            .check(request -> request.automation() != null, "automation e obrigatorio")
            .get();
    Principal principal = ctx.attribute("principal");
    Actor actor = Actor.user(principal.subject(), principal.displayName());
    Parameters params = Parameters.of(payload.params() == null ? Map.of() : payload.params());

    // wait=true: executa e devolve o resultado com os valores de saida em memoria.
    // Usado pelo painel do plugin; o historico continua guardando apenas as chaves.
    if ("true".equalsIgnoreCase(ctx.queryParam("wait"))) {
      var outcome = core.execute(payload.automation(), params, actor);
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("runId", outcome.runId().value());
      body.put("automation", payload.automation());
      body.put("status", outcome.status().name());
      body.put("errorCode", outcome.errorCode());
      body.put("message", outcome.message());
      body.put("outputs", outcome.outputs());
      body.put("durationMillis", outcome.duration() == null ? null : outcome.duration().toMillis());
      ctx.json(body);
      return;
    }

    String idempotencyKey = ctx.header("Idempotency-Key");
    RunId runId =
        core.submit(
            payload.automation(), params, actor, RunRequestPayload.TRIGGER_API, idempotencyKey);
    if (idempotencyKey != null && !idempotencyKey.isBlank()) {
      ctx.header("Idempotent-Replay", "true");
    }
    ctx.status(202).json(Map.of("runId", runId.value()));
  }

  private void runs(Context ctx) {
    int limit = parseInt(ctx.queryParam("limit"), 20);
    List<Map<String, Object>> view = core.runs(limit).stream().map(this::runView).toList();
    ctx.json(view);
  }

  private void run(Context ctx) {
    RunId runId = runId(ctx);
    RunRecord record =
        core.run(runId)
            .orElseThrow(() -> new IllegalArgumentException("execucao desconhecida: " + runId));
    ctx.json(runView(record));
  }

  private void logs(Context ctx) {
    ctx.json(core.logs(runId(ctx)));
  }

  private void cancel(Context ctx) {
    boolean cancelled = core.cancel(runId(ctx));
    ctx.json(Map.of("cancelled", cancelled));
  }

  private void events(Context ctx) {
    RunId runId = runId(ctx);
    core.run(runId)
        .orElseThrow(() -> new IllegalArgumentException("execucao desconhecida: " + runId));
    ctx.header("Content-Type", "text/event-stream");
    ctx.header("Cache-Control", "no-cache");
    ctx.header("X-Accel-Buffering", "no");
    try {
      java.io.OutputStream output = ctx.res().getOutputStream();
      java.util.concurrent.atomic.AtomicBoolean closed =
          new java.util.concurrent.atomic.AtomicBoolean();
      try (AutoCloseable subscription =
          core.runEvents()
              .subscribe(
                  runId.value(),
                  event -> {
                    if (closed.get()) {
                      return;
                    }
                    try {
                      SseWriter.write(output, event);
                    } catch (java.io.IOException error) {
                      closed.set(true);
                    }
                  })) {
        SseWriter.frame(output, "ready", "{}");
        long deadline = System.nanoTime() + 600_000_000_000L;
        while (!closed.get() && System.nanoTime() < deadline) {
          RunRecord record = core.run(runId).orElseThrow();
          if (record.status().isFinished()) {
            SseWriter.finished(output, record.status().name());
            break;
          }
          SseWriter.frame(output, "ping", "{}");
          Thread.sleep(500);
        }
      }
    } catch (java.lang.Exception error) {
      if (error instanceof InterruptedException) {
        Thread.currentThread().interrupt();
      }
    }
  }

  private void validatePlugin(Context ctx) throws java.io.IOException, InvalidPluginException {
    String path = ctx.bodyAsClass(PluginPathPayload.class).path();
    var validation = core.validatePlugin(java.nio.file.Path.of(path));
    ctx.json(
        Map.of(
            "id", validation.id(),
            "version", validation.version(),
            "kind", validation.kind(),
            "mainClassPresent", validation.mainClassPresent()));
  }

  private void installPlugin(Context ctx)
      throws java.io.IOException, InvalidPluginException, PluginLoadException {
    String path = ctx.bodyAsClass(PluginPathPayload.class).path();
    var plugin = core.installPlugin(java.nio.file.Path.of(path));
    ctx.status(201).json(pluginView(plugin));
  }

  private void changeState(Context ctx, boolean enable) {
    String id = ctx.pathParam("id");
    if (enable) {
      core.enablePlugin(id);
    } else {
      core.disablePlugin(id);
    }
    ctx.json(pluginView(core.plugin(id).orElseThrow()));
  }

  private void uninstallPlugin(Context ctx) {
    String id = ctx.pathParam("id");
    try {
      core.uninstallPlugin(id);
    } catch (java.io.IOException error) {
      throw new IllegalStateException("falha ao remover arquivos do plugin " + id, error);
    }
    ctx.json(Map.of("uninstalled", id));
  }

  private void reloadPlugin(Context ctx)
      throws java.io.IOException, InvalidPluginException, PluginLoadException {
    var plugin = core.reloadPlugin(ctx.pathParam("id"));
    ctx.json(pluginView(plugin));
  }

  private void workflows(Context ctx) {
    try {
      ctx.json(core.workflowNames());
    } catch (java.io.IOException error) {
      throw new IllegalStateException("falha ao listar workflows", error);
    }
  }

  private void runWorkflow(Context ctx) {
    String name = ctx.pathParam("name");
    WorkflowInputsPayload payload = ctx.bodyAsClass(WorkflowInputsPayload.class);
    try {
      var run = core.runWorkflow(name, payload.inputs() == null ? Map.of() : payload.inputs());
      ctx.status(202).json(workflowView(run));
    } catch (java.io.IOException error) {
      throw new IllegalArgumentException("workflow invalido: " + name);
    }
  }

  private void workflowRuns(Context ctx) {
    int limit = parseInt(ctx.queryParam("limit"), 20);
    ctx.json(core.workflowRuns(limit).stream().map(this::workflowView).toList());
  }

  private void workflowRun(Context ctx) {
    ctx.json(workflowView(core.workflowRun(ctx.pathParam("id"))));
  }

  private void resumeWorkflow(Context ctx) {
    try {
      ctx.json(workflowView(core.resumeWorkflow(ctx.pathParam("id"))));
    } catch (java.io.IOException error) {
      throw new IllegalArgumentException("nao foi possivel retomar: " + error.getMessage());
    }
  }

  private Map<String, Object> workflowView(
      com.accord.sia.core.workflow.WorkflowEngine.WorkflowRun run) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", run.id());
    view.put("name", run.name());
    view.put("status", run.status());
    view.put("nodes", run.nodeStatuses());
    return view;
  }

  private void schedules(Context ctx) {
    ctx.json(core.schedules().stream().map(this::scheduleView).toList());
  }

  /** "Selecionar arquivo/pasta" das agendas: nomes no computador do SIA (nunca conteudo). */
  private void browseFiles(Context ctx) {
    ctx.json(
        NavegadorDeArquivos.listar(
            ctx.queryParam("path"),
            "folder".equals(ctx.queryParam("mode")),
            ctx.queryParam("accept"),
            limitesDeArquivos));
  }

  private void createSchedule(Context ctx) {
    var payload = ctx.bodyAsClass(SchedulePayload.class);
    Principal principal = ctx.attribute("principal");
    var schedule =
        core.createSchedule(
            payload.name(),
            payload.alvo(),
            payload.trigger(),
            payload.params() == null ? Map.of() : payload.params(),
            payload.opcoes(),
            principal.subject());
    ctx.status(201).json(scheduleView(schedule));
  }

  private void updateSchedule(Context ctx) {
    var payload = ctx.bodyAsClass(SchedulePayload.class);
    var schedule =
        core.updateSchedule(
            ctx.pathParam("id"),
            payload.name(),
            payload.alvo(),
            payload.trigger(),
            payload.params() == null ? Map.of() : payload.params(),
            payload.opcoes());
    ctx.json(scheduleView(schedule));
  }

  private void runScheduleNow(Context ctx) {
    boolean started = core.runScheduleNow(ctx.pathParam("id"));
    ctx.status(started ? 202 : 409)
        .json(
            started
                ? Map.of("started", true)
                : Map.of("started", false, "error", "a execucao anterior desta agenda ainda esta rodando"));
  }

  private void setScheduleState(Context ctx, boolean enabled) {
    core.setScheduleEnabled(ctx.pathParam("id"), enabled);
    var schedule =
        core.schedules().stream()
            .filter(item -> item.id().equals(ctx.pathParam("id")))
            .findFirst()
            .orElseThrow();
    ctx.json(scheduleView(schedule));
  }

  private void deleteSchedule(Context ctx) {
    boolean deleted = core.deleteSchedule(ctx.pathParam("id"));
    ctx.json(Map.of("deleted", deleted));
  }

  private Map<String, Object> scheduleView(com.accord.sia.core.schedule.Schedule schedule) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", schedule.id());
    view.put("name", schedule.name());
    view.put("kind", schedule.options().kind());
    view.put("automation", schedule.target());
    view.put("trigger", schedule.trigger());
    view.put("params", schedule.params());
    view.put("rules", schedule.options().rules());
    view.put("summary", schedule.options().summary());
    view.put("origin", schedule.options().origin());
    view.put("enabled", schedule.enabled());
    view.put("nextFireAt", schedule.nextFireAt() == null ? null : instant(schedule.nextFireAt()));
    view.put("owner", schedule.owner());
    view.put("running", core.scheduleRunning(schedule.id()));
    view.put(
        "lastResult",
        core.scheduleLastResult(schedule.id())
            .map(
                last -> {
                  Map<String, Object> l = new LinkedHashMap<>();
                  l.put("status", last.status());
                  l.put("message", last.message());
                  l.put("at", instant(last.at()));
                  l.put("parts", last.parts());
                  l.put("attempts", last.attempts());
                  return l;
                })
            .orElse(null));
    return view;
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

  private static RunId runId(Context ctx) {
    return RunId.of(ctx.pathParam("id"));
  }

  private Map<String, Object> runView(RunRecord record) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", record.id().value());
    view.put("plugin", record.pluginId());
    view.put("automation", record.automationId());
    view.put("actor", record.actor());
    view.put("status", record.status().name());
    view.put("startedAt", instant(record.startedAt()));
    view.put("finishedAt", instant(record.finishedAt()));
    view.put("trigger", record.trigger());
    view.put("errorCode", record.errorCode());
    view.put("message", record.message());
    view.put("params", record.paramsKeys());
    view.put("outputs", record.outputsKeys());
    return view;
  }

  /** Instantes saem com o deslocamento do fuso configurado (Brasilia por padrao). */
  private String instant(Instant instant) {
    return instant == null ? null : java.time.OffsetDateTime.ofInstant(instant, zone).toString();
  }

  private static int parseInt(String value, int fallback) {
    try {
      return value == null ? fallback : Integer.parseInt(value);
    } catch (NumberFormatException error) {
      return fallback;
    }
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
