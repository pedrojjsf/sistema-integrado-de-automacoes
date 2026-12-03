package com.accord.sia.core.settings;

import com.accord.sia.api.Configuration;
import com.accord.sia.core.manifest.PluginManifest;
import java.util.Map;
import java.util.Optional;

/**
 * Configuracao do plugin lida na hora: o que foi salvo pelo console (aba "Configuracoes"), senao o
 * padrao do manifesto, senao a configuracao fixa. Mudancas valem sem reiniciar o plugin.
 */
public final class LiveConfiguration implements Configuration {

  private final PluginManifest manifest;
  private final PluginSettings settings;
  private final Map<String, String> fixed;

  public LiveConfiguration(
      PluginManifest manifest, PluginSettings settings, Map<String, String> fixed) {
    this.manifest = manifest;
    this.settings = settings;
    this.fixed = fixed == null ? Map.of() : Map.copyOf(fixed);
  }

  @Override
  public Optional<String> get(String key) {
    String value = settings.value(manifest, key);
    if (value == null || value.isEmpty()) {
      value = fixed.get(key);
    }
    return Optional.ofNullable(value == null || value.isEmpty() ? null : value);
  }

  @Override
  public String get(String key, String fallback) {
    return get(key).orElse(fallback);
  }
}
