package com.accord.sia.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.api.Actor;
import com.accord.sia.api.InvalidPluginException;
import com.accord.sia.api.Parameters;
import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.plugin.PluginFixtures;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.function.UnaryOperator;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.jar.JarOutputStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Trocar um plugin instalado pela versao nova sem reiniciar o SIA (e voltar se der errado). */
class SiaCoreAtualizacaoTest {

  @TempDir Path temp;

  private Path plugins;
  private Path pacoteV1;
  private SiaCore core;

  @BeforeEach
  void instalaAlpha100() throws Exception {
    plugins = temp.resolve("plugins");
    // o jar instalado com outro nome (como um plugin copiado a mao): a atualizacao precisa tirar ele
    Path instalado = PluginFixtures.packagePlugin(temp.resolve("trabalho"), "alpha", plugins);
    Files.move(instalado.resolve("plugin.jar"), instalado.resolve("alpha-1.0.0.jar"));
    pacoteV1 =
        PluginFixtures.packagePlugin(temp.resolve("trabalho-pacote"), "alpha", temp.resolve("pacotes"))
            .resolve("plugin.jar");
    core =
        SiaCore.start(
            new SiaConfig(
                new SiaConfig.Server("127.0.0.1", 0),
                new SiaConfig.Database(temp.resolve("sia.db").toString()),
                new SiaConfig.Plugins(plugins.toString()),
                new SiaConfig.Auth("dev", Map.of()),
                Map.of()));
    assertThat(core.plugin("alpha-plugin").orElseThrow().manifest().version()).isEqualTo("1.0.0");
  }

  @AfterEach
  void fecha() {
    core.close();
  }

  @Test
  void trocaPelaVersaoNovaEApagaAAntiga() throws Exception {
    Path v110 = comManifesto("v110.jar", yml -> yml.replace("version: 1.0.0", "version: 1.1.0"));

    var resultado = core.installOrUpdatePlugin(v110);

    assertThat(resultado.previousVersion()).isEqualTo("1.0.0");
    assertThat(resultado.plugin().manifest().version()).isEqualTo("1.1.0");
    assertThat(core.plugin("alpha-plugin").orElseThrow().manifest().version()).isEqualTo("1.1.0");
    assertThat(arquivosDaPasta()).containsExactlyInAnyOrder("plugin.jar", "plugin.yml");
    assertThat(Files.readString(plugins.resolve("alpha").resolve("plugin.yml"))).contains("1.1.0");
    assertThat(executaAlpha()).isTrue();
  }

  @Test
  void versaoNovaQueNaoCarregaDevolveAAnterior() throws Exception {
    Path quebrado =
        comManifesto(
            "quebrado.jar",
            yml ->
                yml.replace("version: 1.0.0", "version: 1.2.0")
                    .replace("testplugin.alpha.AlphaPlugin", "testplugin.alpha.NaoExiste"));

    assertThatThrownBy(() -> core.installOrUpdatePlugin(quebrado)).isInstanceOf(Exception.class);

    assertThat(core.plugin("alpha-plugin").orElseThrow().manifest().version()).isEqualTo("1.0.0");
    assertThat(arquivosDaPasta()).containsExactlyInAnyOrder("alpha-1.0.0.jar", "plugin.yml");
    assertThat(executaAlpha()).isTrue();
  }

  @Test
  void pluginQuePedeSiaMaisNovoNemChegaATirarOAtual() throws Exception {
    Path futuro =
        comManifesto("futuro.jar", yml -> yml.replace("version: 1.0.0", "version: 3.0.0") + "\nrequires-sia: 99.0.0\n");

    assertThatThrownBy(() -> core.installOrUpdatePlugin(futuro))
        .isInstanceOf(InvalidPluginException.class)
        .hasMessageContaining("precisa do SIA 99.0.0");

    assertThat(core.plugin("alpha-plugin").orElseThrow().manifest().version()).isEqualTo("1.0.0");
    assertThat(executaAlpha()).isTrue();
  }

  @Test
  void pluginNovoEInstaladoNormalmente() throws Exception {
    Path beta =
        PluginFixtures.packagePlugin(temp.resolve("trabalho-beta"), "beta", temp.resolve("outros"))
            .resolve("plugin.jar");

    var resultado = core.installOrUpdatePlugin(beta);

    assertThat(resultado.previousVersion()).isNull();
    assertThat(core.plugin("beta-plugin")).isPresent();
  }

  private boolean executaAlpha() {
    return core.execute("alpha.run", Parameters.empty(), Actor.system("teste", null)).succeeded();
  }

  private java.util.List<String> arquivosDaPasta() throws IOException {
    try (Stream<Path> files = Files.list(plugins.resolve("alpha"))) {
      return files.map(p -> p.getFileName().toString()).toList();
    }
  }

  /** Copia o pacote v1 trocando so o plugin.yml de dentro. */
  private Path comManifesto(String nome, UnaryOperator<String> troca) throws IOException {
    Path destino = temp.resolve("pacotes").resolve(nome);
    try (JarFile origem = new JarFile(pacoteV1.toFile());
        OutputStream out = Files.newOutputStream(destino);
        JarOutputStream jar = new JarOutputStream(out)) {
      for (JarEntry entry : java.util.Collections.list(origem.entries())) {
        jar.putNextEntry(new JarEntry(entry.getName()));
        try (InputStream in = origem.getInputStream(entry)) {
          byte[] bytes = in.readAllBytes();
          if (entry.getName().equals("plugin.yml")) {
            bytes = troca.apply(new String(bytes, StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8);
          }
          jar.write(bytes);
        }
        jar.closeEntry();
      }
    }
    return destino;
  }
}
