package com.accord.sia.core.context;

import com.accord.sia.api.PluginContext;
import com.accord.sia.core.config.MapConfiguration;
import com.accord.sia.core.event.InProcessEventBus;
import com.accord.sia.core.logging.Slf4jLog;
import com.accord.sia.core.manifest.PluginManifest;
import com.accord.sia.core.permission.PermissionGuard;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SingleWriter;
import com.accord.sia.core.process.DefaultProcessRunner;
import com.accord.sia.core.process.ProcessAllowlist;
import com.accord.sia.core.secrets.EnvSecretAccess;
import com.accord.sia.core.settings.LiveConfiguration;
import com.accord.sia.core.settings.PluginSettings;
import com.accord.sia.core.settings.SecretVault;
import com.accord.sia.core.storage.SqliteStorage;
import java.time.Clock;
import java.util.Map;

/**
 * Monta o {@link PluginContext} de um plugin.
 *
 * <p>Aqui esta o ponto em que as permissoes do manifesto viram objeto: um unico {@link
 * PermissionGuard} e compartilhado por todas as fachadas, entao nao existe caminho de servico que
 * escape da checagem.
 */
public final class PluginContextFactory {

  private final Database database;
  private final SingleWriter writer;
  private final ProcessAllowlist allowlist;
  private final InProcessEventBus events;
  private final Clock clock;
  private final PluginSettings settings;
  private final SecretVault vault;

  public PluginContextFactory(
      Database database,
      SingleWriter writer,
      ProcessAllowlist allowlist,
      InProcessEventBus events,
      Clock clock) {
    this(database, writer, allowlist, events, clock, null, new SecretVault());
  }

  /**
   * @param settings valores da aba "Configuracoes" dos plugins (null = so configuracao fixa)
   * @param vault cofre de segredos (ambiente + definidos pelo console)
   */
  public PluginContextFactory(
      Database database,
      SingleWriter writer,
      ProcessAllowlist allowlist,
      InProcessEventBus events,
      Clock clock,
      PluginSettings settings,
      SecretVault vault) {
    this.settings = settings;
    this.vault = vault;
    this.database = database;
    this.writer = writer;
    this.allowlist = allowlist;
    this.events = events;
    this.clock = clock;
  }

  public PluginSettings settings() {
    return settings;
  }

  public SecretVault vault() {
    return vault;
  }

  /**
   * Chave reservada da configuracao do plugin: o token que o SIA manda (header {@value
   * #BRIDGE_HEADER}) em toda chamada que repassa para a ponte local do plugin. A ponte que confere
   * esse header so atende o SIA, nunca um site aberto no navegador da mesma maquina.
   */
  public static final String BRIDGE_TOKEN_KEY = "sia.ponte.token";

  public static final String BRIDGE_HEADER = "X-SIA-Ponte";

  private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();
  private final Map<String, String> bridgeTokens = new java.util.concurrent.ConcurrentHashMap<>();

  /** Token da ponte do plugin (um por plugin, novo a cada vez que o SIA sobe). */
  public String bridgeToken(String pluginId) {
    return bridgeTokens.computeIfAbsent(pluginId, id -> {
      byte[] bytes = new byte[32];
      RANDOM.nextBytes(bytes);
      return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    });
  }

  public PluginContext forPlugin(PluginManifest manifest, Map<String, String> config) {
    PermissionGuard guard = new PermissionGuard(manifest.id(), manifest.grantedPermissions());
    com.accord.sia.api.Configuration base =
        settings == null
            ? new MapConfiguration(config)
            : new LiveConfiguration(manifest, settings, config);
    String token = bridgeToken(manifest.id());
    return new PluginContext(
        manifest.id(),
        new Slf4jLog(manifest.id()),
        new com.accord.sia.api.Configuration() {
          @Override
          public java.util.Optional<String> get(String key) {
            return BRIDGE_TOKEN_KEY.equals(key) ? java.util.Optional.of(token) : base.get(key);
          }

          @Override
          public String get(String key, String fallback) {
            return BRIDGE_TOKEN_KEY.equals(key) ? token : base.get(key, fallback);
          }
        },
        new SqliteStorage(database, writer, manifest.id(), clock, guard),
        events,
        new EnvSecretAccess(manifest.id(), guard, vault::lookup),
        new DefaultProcessRunner(allowlist, guard),
        clock);
  }
}
