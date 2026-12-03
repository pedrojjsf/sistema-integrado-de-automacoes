package com.accord.sia.core.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.api.InvalidPluginException;
import com.accord.sia.core.manifest.ManifestLoader;
import com.accord.sia.core.manifest.PluginManifest;
import com.accord.sia.core.secrets.EnvSecretAccess;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class PluginSettingsTest {

  private static final String MANIFEST =
      """
      id: demo-plugin
      name: Demo
      version: 1.0.0
      api-version: "1.0"
      author: Accord
      kind: java
      main: com.accord.plugins.demo.DemoPlugin
      ui:
        entry: ui/panel.html
      settings:
        - key: smtp.usuario
          label: E-mail
          type: email
        - key: smtp.senha
          label: Senha
          type: password
        - key: smtp.porta
          label: Porta
          type: number
          default: "465"
        - key: smtp.seguranca
          label: Seguranca
          type: select
          default: ssl
          options:
            - {value: ssl, label: SSL}
            - {value: starttls, label: STARTTLS}
      """;

  private static PluginManifest manifest() throws InvalidPluginException {
    return new ManifestLoader().parse(MANIFEST);
  }

  @Test
  void leCamposDoManifesto() throws Exception {
    PluginManifest m = manifest();
    assertThat(m.settings()).hasSize(4);
    assertThat(m.settings().get(1).secret()).isTrue();
    assertThat(m.settings().get(3).options()).hasSize(2);
  }

  @Test
  void rejeitaSenhaComPadraoETipoDesconhecido() {
    assertThatThrownBy(() ->
            new ManifestLoader()
                .parse(MANIFEST.replace("type: password", "type: password\n    default: x")))
        .isInstanceOf(InvalidPluginException.class);
    assertThatThrownBy(
            () -> new ManifestLoader().parse(MANIFEST.replace("type: email", "type: cor")))
        .isInstanceOf(InvalidPluginException.class);
  }

  @Test
  void salvaValidaENuncaGuardaSenha(@TempDir Path dir) throws Exception {
    PluginManifest m = manifest();
    PluginSettings settings = new PluginSettings(dir);

    assertThat(settings.value(m, "smtp.porta")).isEqualTo("465");
    settings.save(
        m, Map.of("smtp.usuario", " a@b.com.br ", "smtp.porta", "587", "smtp.senha", "segredo"));

    assertThat(settings.value(m, "smtp.usuario")).isEqualTo("a@b.com.br");
    assertThat(settings.value(m, "smtp.porta")).isEqualTo("587");
    assertThat(settings.value(m, "smtp.senha")).isNull();
    assertThat(Files.readString(dir.resolve("demo-plugin.json"))).doesNotContain("segredo");

    assertThatThrownBy(() -> settings.save(m, Map.of("smtp.porta", "abc")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> settings.save(m, Map.of("smtp.usuario", "nao-e-email")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> settings.save(m, Map.of("smtp.seguranca", "tls9")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(settings.value(m, "smtp.porta")).isEqualTo("587");
  }

  @Test
  void configuracaoAoVivoPegaOQueFoiSalvo(@TempDir Path dir) throws Exception {
    PluginManifest m = manifest();
    PluginSettings settings = new PluginSettings(dir);
    LiveConfiguration live = new LiveConfiguration(m, settings, Map.of("outra", "fixa"));

    assertThat(live.get("smtp.usuario")).isEmpty();
    assertThat(live.get("outra")).contains("fixa");
    settings.save(m, Map.of("smtp.usuario", "x@y.com"));
    assertThat(live.get("smtp.usuario")).contains("x@y.com");
  }

  @Test
  void cofreValeNaHoraEPersisteSemExporValor() {
    Map<String, String> gravados = new HashMap<>();
    SecretVault vault = new SecretVault(k -> null, (k, v) -> gravados.put(k, v) == null);
    String chave = EnvSecretAccess.envKey("demo-plugin", "smtp.senha");

    assertThat(vault.isDefined("demo-plugin", "smtp.senha")).isFalse();
    assertThat(vault.define("demo-plugin", "smtp.senha", "s3nha")).isTrue();
    assertThat(vault.isDefined("demo-plugin", "smtp.senha")).isTrue();
    assertThat(vault.lookup(chave)).isEqualTo("s3nha");
    assertThat(gravados).containsEntry(chave, "s3nha");
    assertThatThrownBy(() -> vault.define("demo-plugin", "smtp.senha", " "))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
