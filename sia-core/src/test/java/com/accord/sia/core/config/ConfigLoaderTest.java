package com.accord.sia.core.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import org.junit.jupiter.api.Test;

class ConfigLoaderTest {

  @Test
  void exemploDeRedeLocalEhValido() throws IOException {
    // o exemplo versionado precisa continuar valido: e o primeiro passo de quem quer acessar
    // o SIA de outro dispositivo da rede
    SiaConfig config =
        new ConfigLoader().read(java.nio.file.Path.of("..", "config", "lan.example.yml"));

    assertThat(config.server().host()).isEqualTo("0.0.0.0");
    // uma chave por pessoa (tela Acessos); nenhuma chave fixa no arquivo versionado
    assertThat(config.auth().mode()).isEqualTo("chaves");
    assertThat(config.auth().tokens()).isEmpty();
    assertThat(config.files().roots()).isEmpty();
  }

  @Test
  void exemploLocalTemManutencaoEPastas() throws IOException {
    SiaConfig config = new ConfigLoader().read(java.nio.file.Path.of("..", "config", "local.yml"));
    assertThat(config.auth().mode()).isEqualTo("none");
    assertThat(config.maintenance().backupKeep()).isEqualTo(7);
    assertThat(new ConfigLoader().parse("files:\n  roots: [C:/accord, ' ']\n").files().roots())
        .containsExactly("C:/accord");
  }

  @Test
  void leConfiguracaoCompleta() throws IOException {
    SiaConfig config =
        new ConfigLoader()
            .parse(
                """
                server:
                  host: 0.0.0.0
                  port: 9090
                database:
                  path: dados/sia.db
                plugins:
                  directory: meus-plugins
                auth:
                  mode: dev
                  tokens:
                    token-1:
                      subject: sub-1
                      name: Analista
                      roles: [admin, viewer]
                processes:
                  bot:
                    command: ["java", "-cp", "bot.jar", "Main"]
                    timeout-minutes: 5
                """);

    assertThat(config.server().host()).isEqualTo("0.0.0.0");
    assertThat(config.server().port()).isEqualTo(9090);
    assertThat(config.database().path()).isEqualTo("dados/sia.db");
    assertThat(config.plugins().directory()).isEqualTo("meus-plugins");
    assertThat(config.auth().tokens()).containsKey("token-1");
    assertThat(config.auth().tokens().get("token-1").roles()).containsExactly("admin", "viewer");
    assertThat(config.processes().get("bot").command()).hasSize(4);
    assertThat(config.processes().get("bot").timeoutMinutes()).isEqualTo(5);
  }

  @Test
  void aplicaDefaultsSeguros() throws IOException {
    SiaConfig config = new ConfigLoader().parse("{}");

    assertThat(config.server().host()).isEqualTo("127.0.0.1");
    assertThat(config.server().port()).isEqualTo(8080);
    assertThat(config.database().path()).isEqualTo("data/sia.db");
    assertThat(config.plugins().directory()).isEqualTo("plugins");
    assertThat(config.auth().mode()).isEqualTo("dev");
    assertThat(config.processes()).isEmpty();
  }

  @Test
  void rejeitaChaveDesconhecida() {
    assertThatThrownBy(() -> new ConfigLoader().parse("servidor: {}"))
        .isInstanceOf(IOException.class);
  }

  @Test
  void timeoutPadraoDoProcessoEh10Minutos() throws IOException {
    SiaConfig config =
        new ConfigLoader()
            .parse(
                """
                processes:
                  bot:
                    command: ["java", "-version"]
                """);

    assertThat(config.processes().get("bot").timeoutMinutes()).isEqualTo(10);
  }

  @Test
  void limiteDeExecucaoVemDaConfiguracaoComPadraoDeCincoMinutos() throws IOException {
    SiaConfig semSecao =
        new ConfigLoader()
            .parse(
                """
                server:
                  port: 8080
                """);
    assertThat(semSecao.execution().timeout()).isEqualTo(java.time.Duration.ofMinutes(5));

    SiaConfig com =
        new ConfigLoader()
            .parse(
                """
                execution:
                  timeout-minutes: 15
                """);
    assertThat(com.execution().timeout()).isEqualTo(java.time.Duration.ofMinutes(15));

    SiaConfig invalido =
        new ConfigLoader()
            .parse(
                """
                execution:
                  timeout-minutes: 0
                """);
    assertThat(invalido.execution().timeoutMinutes()).isEqualTo(5);

    SiaConfig exagerado =
        new ConfigLoader()
            .parse(
                """
                execution:
                  timeout-minutes: 99999
                """);
    assertThat(exagerado.execution().timeoutMinutes()).isEqualTo(24 * 60);
  }
}
