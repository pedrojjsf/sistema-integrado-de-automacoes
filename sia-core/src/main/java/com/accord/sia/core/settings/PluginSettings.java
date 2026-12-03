package com.accord.sia.core.settings;

import com.accord.sia.core.manifest.PluginManifest;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Valores dos campos de configuracao dos plugins ({@code settings} do manifesto), um JSON por
 * plugin em {@code <dados>/plugin-settings/<id>.json}.
 *
 * <p>Nunca guarda segredo: campos {@code password} vao para o {@link SecretVault}.
 */
public final class PluginSettings {

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]{2,}$");
  private static final Pattern PLUGIN_ID = Pattern.compile("^[a-z0-9][a-z0-9._-]*$");

  private final Path directory;

  public PluginSettings(Path directory) {
    this.directory = directory;
  }

  /** Valores salvos (sem os padroes do manifesto). */
  public synchronized Map<String, String> values(String pluginId) {
    Path file = file(pluginId);
    if (!Files.exists(file)) {
      return Map.of();
    }
    try {
      return JSON.readValue(
          Files.readString(file, StandardCharsets.UTF_8), new TypeReference<>() {});
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
  }

  /** Valor efetivo: salvo, senao o padrao do manifesto. Segredos nao passam por aqui. */
  public String value(PluginManifest manifest, String key) {
    String saved = values(manifest.id()).get(key);
    if (saved != null) {
      return saved;
    }
    return manifest.settings().stream()
        .filter(s -> s.key().equals(key) && !s.secret())
        .findFirst()
        .map(PluginManifest.Setting::defaultValue)
        .orElse(null);
  }

  /**
   * Valida e grava os campos comuns informados (os demais ficam como estavam).
   *
   * @throws IllegalArgumentException quando um valor nao combina com o tipo do campo
   */
  public synchronized Map<String, String> save(PluginManifest manifest, Map<String, String> input) {
    Map<String, String> current = new LinkedHashMap<>(values(manifest.id()));
    for (PluginManifest.Setting setting : manifest.settings()) {
      if (setting.secret() || !input.containsKey(setting.key())) {
        continue;
      }
      String value = input.get(setting.key()) == null ? "" : input.get(setting.key()).trim();
      validate(setting, value);
      current.put(setting.key(), value);
    }
    write(manifest.id(), current);
    return current;
  }

  static void validate(PluginManifest.Setting setting, String value) {
    String label = setting.label() == null ? setting.key() : setting.label();
    if (value.isEmpty()) {
      if (setting.required()) {
        throw new IllegalArgumentException("preencha \"" + label + "\"");
      }
      return;
    }
    if (value.length() > 2000) {
      throw new IllegalArgumentException("\"" + label + "\" grande demais");
    }
    switch (setting.type()) {
      case "number" -> {
        if (!value.matches("-?\\d{1,9}")) {
          throw new IllegalArgumentException("\"" + label + "\" precisa ser um numero");
        }
      }
      case "email" -> {
        for (String part : value.split("[,;\\s]+")) {
          if (!part.isBlank() && !EMAIL.matcher(part).matches()) {
            throw new IllegalArgumentException("e-mail invalido em \"" + label + "\": " + part);
          }
        }
      }
      case "select" -> {
        if (setting.options().stream().noneMatch(o -> value.equals(o.value()))) {
          throw new IllegalArgumentException("opcao invalida em \"" + label + "\"");
        }
      }
      default -> {
        // texto livre
      }
    }
  }

  private void write(String pluginId, Map<String, String> values) {
    try {
      Files.createDirectories(directory);
      Path tmp = directory.resolve(pluginId + ".json.tmp");
      Files.writeString(
          tmp,
          JSON.writerWithDefaultPrettyPrinter().writeValueAsString(values),
          StandardCharsets.UTF_8);
      Files.move(tmp, file(pluginId), StandardCopyOption.REPLACE_EXISTING);
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
  }

  private Path file(String pluginId) {
    if (pluginId == null || !PLUGIN_ID.matcher(pluginId).matches()) {
      throw new IllegalArgumentException("id de plugin invalido: " + pluginId);
    }
    return directory.resolve(pluginId + ".json");
  }
}
