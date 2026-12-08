package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.core.config.ConfigLoader;
import com.accord.sia.core.config.SiaConfig;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class TlsTest {

  @TempDir
  Path tmp;

  private Path gerarP12(String senha) throws Exception {
    Path p12 = tmp.resolve("sia.p12");
    Path keytool = Path.of(System.getProperty("java.home"), "bin",
        System.getProperty("os.name").toLowerCase().contains("win") ? "keytool.exe" : "keytool");
    Process p = new ProcessBuilder(keytool.toString(), "-genkeypair", "-alias", "sia", "-keyalg", "RSA",
        "-keysize", "2048", "-validity", "2", "-storetype", "PKCS12", "-keystore", p12.toString(),
        "-storepass", senha, "-dname", "CN=teste", "-ext", "SAN=dns:localhost,ip:127.0.0.1")
        .redirectErrorStream(true).start();
    p.getInputStream().readAllBytes();
    assertThat(p.waitFor()).isZero();
    return p12;
  }

  @Test
  void configLeASecaoTlsComSenhaPorVariavel() throws Exception {
    Path yml = tmp.resolve("lan.yml");
    Files.writeString(yml, "server:\n  host: 0.0.0.0\n  port: 8443\n  tls:\n    keystore: config/tls/sia.p12\n");
    SiaConfig cfg = new ConfigLoader().read(yml);
    assertThat(cfg.server().https()).isTrue();
    assertThat(cfg.server().tls().keystore()).isEqualTo("config/tls/sia.p12");
    assertThat(cfg.server().tls().passwordEnv()).isEqualTo("SIA_TLS_SENHA");
    assertThat(new SiaConfig.Server("127.0.0.1", 8080).https()).isFalse();
  }

  @Test
  void abreOCertificadoOuExplicaOQueFalta() throws Exception {
    Path p12 = gerarP12("senha-de-teste-123");
    var tls = new SiaConfig.Tls(p12.toString(), "SENHA_X");

    assertThat(Tls.contexto(tls, Map.of("SENHA_X", "senha-de-teste-123")::get)).isNotNull();

    assertThatThrownBy(() -> Tls.contexto(tls, Map.<String, String>of()::get))
        .hasMessageContaining("SENHA_X");
    assertThatThrownBy(() -> Tls.contexto(tls, Map.of("SENHA_X", "errada")::get))
        .hasMessageContaining("senha errada");
    assertThatThrownBy(() -> Tls.contexto(new SiaConfig.Tls(tmp.resolve("nao-existe.p12").toString(), null),
        Map.of("SIA_TLS_SENHA", "x")::get))
        .hasMessageContaining("nao encontrado");
  }
}
