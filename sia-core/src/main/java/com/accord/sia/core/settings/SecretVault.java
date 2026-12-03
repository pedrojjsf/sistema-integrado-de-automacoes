package com.accord.sia.core.settings;

import com.accord.sia.core.secrets.EnvSecretAccess;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

/**
 * Cofre de segredos do SIA: as variaveis {@code SIA_SECRET_*} do ambiente, mais o que foi definido
 * pelo console nesta execucao.
 *
 * <p>Ao definir um segredo pelo console, o valor vale na hora (memoria) e, no Windows, tambem e
 * gravado como variavel de ambiente <em>do usuario</em> (sem precisar de administrador), para
 * continuar valendo depois de reiniciar o SIA. O valor vai pela entrada padrao do PowerShell, nunca
 * pela linha de comando, e nunca e registrado em log.
 */
public final class SecretVault {

  /** Grava a variavel de ambiente do usuario. Trocavel nos testes. */
  public interface Persister {
    boolean persist(String envKey, String value);
  }

  private final Map<String, String> overlay = new ConcurrentHashMap<>();
  private final Function<String, String> environment;
  private final Persister persister;

  public SecretVault() {
    this(System::getenv, SecretVault::persistirNoWindows);
  }

  public SecretVault(Function<String, String> environment, Persister persister) {
    this.environment = environment;
    this.persister = persister;
  }

  /** Valor pela chave de ambiente ({@code SIA_SECRET_...}). */
  public String lookup(String envKey) {
    String value = overlay.get(envKey);
    return value != null ? value : environment.apply(envKey);
  }

  public boolean isDefined(String pluginId, String name) {
    String value = lookup(EnvSecretAccess.envKey(pluginId, name));
    return value != null && !value.isBlank();
  }

  /**
   * Define o segredo do plugin.
   *
   * @return true se tambem ficou gravado para as proximas execucoes do SIA
   */
  public boolean define(String pluginId, String name, String value) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException("segredo vazio");
    }
    String key = EnvSecretAccess.envKey(pluginId, name);
    overlay.put(key, value);
    return persister.persist(key, value);
  }

  static boolean persistirNoWindows(String envKey, String value) {
    if (!System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win")
        || !envKey.matches("[A-Z0-9_]+")) {
      return false;
    }
    String script =
        "$v=[Console]::In.ReadToEnd();"
            + "[Environment]::SetEnvironmentVariable('"
            + envKey
            + "',$v,'User')";
    try {
      Process process =
          new ProcessBuilder("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
              .redirectErrorStream(true)
              .redirectOutput(ProcessBuilder.Redirect.DISCARD)
              .start();
      try (OutputStream in = process.getOutputStream()) {
        in.write(value.getBytes(StandardCharsets.UTF_8));
      }
      return process.waitFor(30, TimeUnit.SECONDS) && process.exitValue() == 0;
    } catch (IOException error) {
      return false;
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
      return false;
    }
  }
}
