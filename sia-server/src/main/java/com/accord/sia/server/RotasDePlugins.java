package com.accord.sia.server;

import com.accord.sia.api.AutomationDescriptor;
import com.accord.sia.api.InvalidPluginException;
import com.accord.sia.api.ParamSpec;
import com.accord.sia.api.PluginLoadException;
import com.accord.sia.core.SiaCore;
import com.accord.sia.core.plugin.LoadedPlugin;
import com.accord.sia.core.plugin.PluginUi;
import io.javalin.http.Context;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Rotas de plugins: estado, configuracoes, tela propria, ponte local e instalacao. */
final class RotasDePlugins {

  private final SiaCore core;

  RotasDePlugins(SiaCore core) {
    this.core = core;
  }

  void plugins(Context ctx) {
    ctx.json(core.plugins().stream().map(this::pluginView).toList());
  }

  void plugin(Context ctx) {
    String id = ctx.pathParam("id");
    LoadedPlugin plugin =
        core.plugin(id)
            .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
    ctx.json(pluginView(plugin));
  }

  Map<String, Object> pluginView(LoadedPlugin plugin) {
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
  void pluginSettings(Context ctx) {
    ctx.json(settingsView(knownPlugin(ctx.pathParam("id")), null));
  }

  /**
   * Grava os campos. Campos {@code password} vazios mantem o segredo atual; preenchidos vao para o
   * cofre (e o valor nao e registrado em lugar nenhum alem dele).
   */
  void savePluginSettings(Context ctx) {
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

  LoadedPlugin knownPlugin(String id) {
    return core.plugin(id)
        .orElseThrow(() -> new IllegalArgumentException("plugin desconhecido: " + id));
  }

  Map<String, Object> settingsView(LoadedPlugin plugin, Boolean secretsPersisted) {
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
  void pluginUi(Context ctx) {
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


  private static final java.net.http.HttpClient PONTE =
      java.net.http.HttpClient.newBuilder()
          .connectTimeout(java.time.Duration.ofSeconds(3))
          .build();

  /**
   * Repassa a chamada do painel para a ponte local do plugin ({@code ui.bridge}, sempre em
   * 127.0.0.1). A ponte continua fechada para a rede: so o SIA fala com ela, e so depois de
   * conferir a chave de quem pediu. Assim o painel aberto em outro PC usa o computador do SIA.
   */
  void pluginBridge(Context ctx) throws Exception {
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

  void automations(Context ctx) {
    ctx.json(core.automations().stream().map(this::automationView).toList());
  }

  Map<String, Object> automationView(AutomationDescriptor descriptor) {
    return Map.of(
        "id", descriptor.id(),
        "name", descriptor.name(),
        "description", descriptor.description() == null ? "" : descriptor.description(),
        "persistOutputs", descriptor.persistOutputs(),
        "params", descriptor.params().stream().map(this::paramView).toList());
  }

  Map<String, Object> paramView(ParamSpec spec) {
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

  void validatePlugin(Context ctx) throws java.io.IOException, InvalidPluginException {
    String path = ctx.bodyAsClass(SiaServer.PluginPathPayload.class).path();
    var validation = core.validatePlugin(java.nio.file.Path.of(path));
    ctx.json(
        Map.of(
            "id", validation.id(),
            "version", validation.version(),
            "kind", validation.kind(),
            "mainClassPresent", validation.mainClassPresent()));
  }

  void installPlugin(Context ctx)
      throws java.io.IOException, InvalidPluginException, PluginLoadException {
    String path = ctx.bodyAsClass(SiaServer.PluginPathPayload.class).path();
    var plugin = core.installPlugin(java.nio.file.Path.of(path));
    ctx.status(201).json(pluginView(plugin));
  }

  /** Maior pacote aceito pelo envio do console (o do e-CAC, com dependencias, tem poucos MB). */
  static final long LIMITE_DO_ENVIO = 200L * 1024 * 1024;

  /**
   * Instala ou atualiza um plugin com o {@code .jar} enviado pelo console (corpo cru da
   * requisicao). Plugin ja instalado so e trocado com {@code ?atualizar=true}: sem isso a resposta
   * e 409 com as duas versoes, para o console pedir confirmacao.
   */
  void uploadPlugin(Context ctx) throws java.io.IOException, InvalidPluginException, PluginLoadException {
    java.nio.file.Path pasta =
        java.nio.file.Files.createDirectories(
            core.databasePath().toAbsolutePath().getParent().resolve("envios"));
    java.nio.file.Path recebido = java.nio.file.Files.createTempFile(pasta, "plugin-", ".jar");
    try {
      long tamanho = copiaComLimite(ctx.bodyInputStream(), recebido);
      if (tamanho == 0) {
        throw new IllegalArgumentException("envie o arquivo .jar do plugin");
      }
      var validacao = core.validatePlugin(recebido);
      var instalado = core.plugin(validacao.id());
      boolean atualizar = "true".equalsIgnoreCase(ctx.queryParam("atualizar"));
      if (instalado.isPresent() && !atualizar) {
        String atual = instalado.get().manifest().version();
        Map<String, Object> conflito = new LinkedHashMap<>();
        conflito.put(
            "error",
            "o plugin "
                + validacao.id()
                + " ja esta instalado (versao "
                + atual
                + "); confirme para trocar pela versao "
                + validacao.version());
        conflito.put("id", validacao.id());
        conflito.put("installedVersion", atual);
        conflito.put("version", validacao.version());
        conflito.put("needsConfirmation", true);
        ctx.status(409).json(conflito);
        return;
      }
      var resultado = core.installOrUpdatePlugin(recebido);
      Map<String, Object> view = pluginView(resultado.plugin());
      view.put("previousVersion", resultado.previousVersion());
      ctx.status(resultado.previousVersion() == null ? 201 : 200).json(view);
    } finally {
      java.nio.file.Files.deleteIfExists(recebido);
    }
  }

  private static long copiaComLimite(java.io.InputStream in, java.nio.file.Path destino)
      throws java.io.IOException {
    long total = 0;
    byte[] buffer = new byte[64 * 1024];
    try (java.io.OutputStream out = java.nio.file.Files.newOutputStream(destino)) {
      int lidos;
      while ((lidos = in.read(buffer)) > 0) {
        total += lidos;
        if (total > LIMITE_DO_ENVIO) {
          throw new IllegalArgumentException(
              "arquivo grande demais (limite de " + LIMITE_DO_ENVIO / (1024 * 1024) + " MB)");
        }
        out.write(buffer, 0, lidos);
      }
    }
    return total;
  }

  void changeState(Context ctx, boolean enable) {
    String id = ctx.pathParam("id");
    if (enable) {
      core.enablePlugin(id);
    } else {
      core.disablePlugin(id);
    }
    ctx.json(pluginView(core.plugin(id).orElseThrow()));
  }

  void uninstallPlugin(Context ctx) {
    String id = ctx.pathParam("id");
    try {
      core.uninstallPlugin(id);
    } catch (java.io.IOException error) {
      throw new IllegalStateException("falha ao remover arquivos do plugin " + id, error);
    }
    ctx.json(Map.of("uninstalled", id));
  }

  void reloadPlugin(Context ctx)
      throws java.io.IOException, InvalidPluginException, PluginLoadException {
    var plugin = core.reloadPlugin(ctx.pathParam("id"));
    ctx.json(pluginView(plugin));
  }
}
