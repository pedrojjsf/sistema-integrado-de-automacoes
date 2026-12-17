package com.accord.sia.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.api.InvalidPluginException;
import com.accord.sia.core.manifest.ManifestLoader;
import com.accord.sia.core.manifest.ManifestValidator;
import com.accord.sia.core.manifest.PluginManifest;
import org.junit.jupiter.api.Test;

class SiaVersionTest {

  private static final String MANIFESTO =
      """
      id: demo-plugin
      name: Demo
      version: 2.0.0
      api-version: "1.0"
      kind: java
      main: com.accord.plugins.demo.DemoPlugin
      ui:
        entry: ui/panel.html
      """;

  @Test
  void versaoVemDoBuild() {
    // gravada pelo filtro do Maven a partir do pom; nunca o "1.0.0" fixo de antes
    assertThat(SiaVersion.atual()).matches("\\d+\\.\\d+\\.\\d+(-.+)?").isNotEqualTo(SiaVersion.DESCONHECIDA);
    assertThat(SiaVersion.compiladoEm()).matches("\\d{4}-\\d{2}-\\d{2}T.+Z");
  }

  @Test
  void comparaSoMajorMinorPatch() {
    assertThat(SiaVersion.compara("1.10.0", "1.9.9")).isPositive();
    assertThat(SiaVersion.compara("1.1.0-SNAPSHOT", "1.1.0")).isZero();
    assertThat(SiaVersion.compara("2.0.0", "10.0.0")).isNegative();
    assertThat(SiaVersion.atende("1.1.0", "1.1.0-SNAPSHOT")).isTrue();
    assertThat(SiaVersion.atende("1.2.0", "1.1.9")).isFalse();
    assertThat(SiaVersion.atende(null, "0.0.1")).isTrue();
    assertThat(SiaVersion.atende(" ", "0.0.1")).isTrue();
    assertThat(SiaVersion.valido("1.2")).isFalse();
    assertThat(SiaVersion.valido("1.2.3-rc.1")).isTrue();
    assertThatThrownBy(() -> SiaVersion.compara("x", "1.0.0"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void pluginQuePedeSiaMaisNovoERecusadoComOQueFazer() {
    String pede = MANIFESTO + "requires-sia: 1.3.0\n";

    assertThatThrownBy(() -> valida(pede, "1.2.5"))
        .isInstanceOf(InvalidPluginException.class)
        .hasMessageContaining("requires-sia")
        .hasMessageContaining("precisa do SIA 1.3.0 ou mais novo")
        .hasMessageContaining("este SIA e o 1.2.5")
        .hasMessageContaining("Atualize o SIA");
  }

  @Test
  void pluginQuePedeSiaIgualOuMaisVelhoCarrega() throws Exception {
    String pede = MANIFESTO + "requires-sia: 1.1.0\n";

    assertThat(valida(pede, "1.1.0-SNAPSHOT").requiresSia()).isEqualTo("1.1.0");
    assertThat(valida(pede, "1.4.0").requiresSia()).isEqualTo("1.1.0");
    assertThat(valida(MANIFESTO, "0.1.0").requiresSia()).isNull();
    // build sem versao gravada (IDE) nao bloqueia ninguem
    assertThat(valida(pede, SiaVersion.DESCONHECIDA)).isNotNull();
  }

  @Test
  void versaoMinimaMalEscritaERecusada() {
    assertThatThrownBy(() -> valida(MANIFESTO + "requires-sia: \"1.1\"\n", "9.9.9"))
        .isInstanceOf(InvalidPluginException.class)
        .hasMessageContaining("requires-sia")
        .hasMessageContaining("x.y.z");
  }

  private static PluginManifest valida(String yaml, String versaoDoSia) throws Exception {
    return new ManifestLoader(new ManifestValidator(versaoDoSia)).parse(yaml);
  }
}
