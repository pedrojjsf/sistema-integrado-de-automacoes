package com.accord.sia.core.notify;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** Conversa SMTP contra um servidor falso na própria máquina (modo sem criptografia). */
class SmtpClientTest {

  /** Servidor falso: responde cada comando e guarda o que recebeu. */
  private static final class ServidorFalso implements AutoCloseable {
    final ServerSocket socket;
    final List<String> recebido = new CopyOnWriteArrayList<>();
    final CompletableFuture<Void> fim;

    ServidorFalso(boolean aceitaSenha) throws Exception {
      socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
      fim = CompletableFuture.runAsync(() -> atender(aceitaSenha));
    }

    int porta() {
      return socket.getLocalPort();
    }

    private void atender(boolean aceitaSenha) {
      try (Socket s = socket.accept()) {
        var in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
        OutputStream out = s.getOutputStream();
        responder(out, "220 falso pronto");
        int passoAuth = 0;
        String linha;
        while ((linha = in.readLine()) != null) {
          recebido.add(linha);
          if (linha.startsWith("EHLO")) {
            responder(out, "250-falso\r\n250 AUTH LOGIN");
          } else if (linha.equals("AUTH LOGIN")) {
            passoAuth = 1;
            responder(out, "334 VXNlcm5hbWU6");
          } else if (passoAuth == 1) {
            passoAuth = 2;
            responder(out, "334 UGFzc3dvcmQ6");
          } else if (passoAuth == 2) {
            passoAuth = 0;
            if (!aceitaSenha) {
              responder(out, "535 autenticacao recusada");
              return;
            }
            responder(out, "235 ok");
          } else if (linha.startsWith("MAIL FROM") || linha.startsWith("RCPT TO")) {
            responder(out, "250 ok");
          } else if (linha.equals("DATA")) {
            responder(out, "354 manda");
            String corpo;
            while ((corpo = in.readLine()) != null && !corpo.equals(".")) {
              recebido.add(corpo);
            }
            responder(out, "250 entregue");
          } else if (linha.equals("QUIT")) {
            responder(out, "221 tchau");
            return;
          } else {
            responder(out, "500 ?");
          }
        }
      } catch (Exception ignored) {
        // cliente fechou
      }
    }

    private static void responder(OutputStream out, String texto) throws Exception {
      out.write((texto + "\r\n").getBytes(StandardCharsets.US_ASCII));
      out.flush();
    }

    @Override
    public void close() throws Exception {
      socket.close();
    }
  }

  private static SmtpClient.Servidor servidor(int porta) {
    return new SmtpClient.Servidor("127.0.0.1", porta, "nenhuma", "avisos", "senha-teste", "avisos@exemplo", "SIA");
  }

  @Test
  void enviaComLoginEOcultos() throws Exception {
    try (var falso = new ServidorFalso(true)) {
      SmtpClient.enviar(
          servidor(falso.porta()), List.of("escritorio@exemplo"), List.of("copia@exemplo"), "Aviso", ".linha com ponto");
      falso.fim.get(5, TimeUnit.SECONDS);

      assertThat(falso.recebido)
          .contains(
              "EHLO sia.local",
              "AUTH LOGIN",
              "MAIL FROM:<avisos@exemplo>",
              "RCPT TO:<escritorio@exemplo>",
              "RCPT TO:<copia@exemplo>",
              "Subject: Aviso",
              "QUIT");
      assertThat(falso.recebido).noneMatch(l -> l.contains("copia@exemplo") && l.startsWith("To:"));
    }
  }

  @Test
  void senhaRecusadaViraMensagemClara() throws Exception {
    try (var falso = new ServidorFalso(false)) {
      assertThatThrownBy(
              () -> SmtpClient.enviar(servidor(falso.porta()), List.of("a@b"), null, "x", "y"))
          .isInstanceOf(SmtpClient.SmtpException.class)
          .hasMessageContaining("recusados");
    }
  }

  @Test
  void semServidorOuDestinatarioOuSenha() {
    assertThatThrownBy(
            () -> SmtpClient.enviar(
                new SmtpClient.Servidor("", 25, null, null, null, "a@b", null), List.of("a@b"), null, "x", "y"))
        .hasMessageContaining("não configurado");
    assertThatThrownBy(() -> SmtpClient.enviar(servidor(25), List.of(), null, "x", "y"))
        .hasMessageContaining("destinatário");
  }

  @Test
  void loginSemSenhaAvisaAntesDeMandar() throws Exception {
    try (var falso = new ServidorFalso(true)) {
      var semSenha = new SmtpClient.Servidor("127.0.0.1", falso.porta(), "nenhuma", "avisos", null, "a@b", null);
      assertThatThrownBy(() -> SmtpClient.enviar(semSenha, List.of("a@b"), null, "x", "y"))
          .hasMessageContaining("Senha do e-mail");
      assertThat(falso.recebido).doesNotContain("AUTH LOGIN");
    }
  }
}
