package com.accord.sia.server;

import com.accord.sia.core.config.SiaConfig;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import org.eclipse.jetty.util.ssl.SslContextFactory;

/**
 * Abre o certificado HTTPS do daemon (PKCS#12) e monta o contexto TLS do Jetty.
 *
 * <p>Falha cedo e com mensagem clara: arquivo ausente, senha nao definida ou senha errada param o
 * SIA na partida, em vez de subir um servidor que recusa toda conexao.
 */
final class Tls {

  private Tls() {}

  static SslContextFactory.Server contexto(SiaConfig.Tls tls) {
    return contexto(tls, System::getenv);
  }

  /** {@code ambiente}: de onde vem a senha (variaveis do sistema; nos testes, um mapa). */
  static SslContextFactory.Server contexto(SiaConfig.Tls tls, java.util.function.UnaryOperator<String> ambiente) {
    Path arquivo = Path.of(tls.keystore());
    if (!Files.isRegularFile(arquivo)) {
      throw new IllegalStateException("server.tls.keystore: arquivo nao encontrado: " + arquivo.toAbsolutePath());
    }
    String senha = ambiente.apply(tls.passwordEnv());
    if (senha == null || senha.isEmpty()) {
      throw new IllegalStateException("server.tls: defina a senha do certificado na variavel de ambiente "
          + tls.passwordEnv() + " (setx " + tls.passwordEnv() + " ...) e abra o SIA de novo");
    }
    try (InputStream in = Files.newInputStream(arquivo)) {
      KeyStore.getInstance("PKCS12").load(in, senha.toCharArray()); // valida a senha agora
    } catch (Exception e) {
      throw new IllegalStateException("server.tls: nao foi possivel abrir " + arquivo + " (senha errada ou arquivo invalido): "
          + e.getMessage(), e);
    }
    SslContextFactory.Server ssl = new SslContextFactory.Server();
    ssl.setKeyStorePath(arquivo.toAbsolutePath().toString());
    ssl.setKeyStoreType("PKCS12");
    ssl.setKeyStorePassword(senha);
    ssl.setIncludeProtocols("TLSv1.3", "TLSv1.2");
    return ssl;
  }
}
