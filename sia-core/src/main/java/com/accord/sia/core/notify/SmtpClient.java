package com.accord.sia.core.notify;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Cliente SMTP mínimo (sem bibliotecas): SSL direto (porta 465), STARTTLS (587) ou sem
 * criptografia (só para testes locais), AUTH LOGIN e mensagem texto UTF-8.
 *
 * <p>Mesmo cliente do plugin e-CAC, já validado com servidor real (KingHost).
 */
public final class SmtpClient {

  public static final int TIMEOUT_MS = 30_000;

  public record Servidor(String host, int porta, String seguranca, String usuario, String senha, String remetente,
      String nomeRemetente) {}

  public static final class SmtpException extends IOException {
    public SmtpException(String msg) {
      super(msg);
    }
  }

  private SmtpClient() {
  }

  /** Envia uma mensagem. "copiaOculta" recebe sem aparecer no cabeçalho. */
  public static void enviar(Servidor s, List<String> para, List<String> copiaOculta, String assunto, String texto)
      throws IOException {
    if (s.host() == null || s.host().isBlank()) {
      throw new SmtpException("Servidor SMTP não configurado.");
    }
    if (para == null || para.isEmpty()) {
      throw new SmtpException("Sem destinatário.");
    }
    String seg = s.seguranca() == null ? "starttls" : s.seguranca().toLowerCase(Locale.ROOT);
    Socket sock;
    if ("ssl".equals(seg)) {
      sock = SSLSocketFactory.getDefault().createSocket();
    } else {
      sock = new Socket();
    }
    sock.connect(new InetSocketAddress(s.host(), s.porta()), TIMEOUT_MS);
    sock.setSoTimeout(TIMEOUT_MS);
    try {
      Conexao c = new Conexao(sock);
      c.esperar(220);
      String ehlo = c.comando("EHLO sia.local", 250);
      if ("starttls".equals(seg)) {
        if (!ehlo.toUpperCase(Locale.ROOT).contains("STARTTLS")) {
          throw new SmtpException("O servidor não oferece STARTTLS nessa porta. Tente 'SSL' (porta 465).");
        }
        c.comando("STARTTLS", 220);
        SSLSocket tls = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault())
            .createSocket(sock, s.host(), s.porta(), true);
        tls.setSoTimeout(TIMEOUT_MS);
        tls.startHandshake();
        sock = tls;
        c = new Conexao(tls);
        c.comando("EHLO sia.local", 250);
      }
      if (s.usuario() != null && !s.usuario().isBlank()) {
        if (s.senha() == null || s.senha().isBlank()) {
          throw new SmtpException("Senha do e-mail não encontrada (variável de ambiente do SIA).");
        }
        c.comando("AUTH LOGIN", 334);
        c.comando(b64(s.usuario()), 334);
        try {
          c.comando(b64(s.senha()), 235);
        } catch (SmtpException e) {
          throw new SmtpException("Usuário ou senha do e-mail recusados pelo servidor (" + e.getMessage()
              + "). Em Gmail/Outlook use uma 'senha de app'.");
        }
      }
      c.comando("MAIL FROM:<" + s.remetente() + ">", 250);
      for (String d : para) {
        c.comando("RCPT TO:<" + d + ">", 250, 251);
      }
      for (String d : copiaOculta == null ? List.<String>of() : copiaOculta) {
        c.comando("RCPT TO:<" + d + ">", 250, 251);
      }
      c.comando("DATA", 354);
      c.enviarBruto(mensagem(s, para, assunto, texto));
      c.comando(".", 250);
      try {
        c.comando("QUIT", 221);
      } catch (IOException ignored) {
        // já entregue
      }
    } finally {
      try {
        sock.close();
      } catch (IOException ignored) {
        // fechando
      }
    }
  }

  static String mensagem(Servidor s, List<String> para, String assunto, String texto) {
    String nome = s.nomeRemetente() == null || s.nomeRemetente().isBlank() ? "" : cab(s.nomeRemetente()) + " ";
    String dominio = s.remetente().contains("@") ? s.remetente().substring(s.remetente().indexOf('@') + 1) : "sia.local";
    StringBuilder m = new StringBuilder();
    m.append("From: ").append(nome).append('<').append(s.remetente()).append(">\r\n");
    m.append("To: ").append(String.join(", ", para)).append("\r\n");
    m.append("Subject: ").append(cab(assunto)).append("\r\n");
    m.append("Date: ").append(DateTimeFormatter.RFC_1123_DATE_TIME.format(ZonedDateTime.now())).append("\r\n");
    m.append("Message-ID: <").append(UUID.randomUUID()).append('@').append(dominio).append(">\r\n");
    m.append("MIME-Version: 1.0\r\n");
    m.append("Content-Type: text/plain; charset=UTF-8\r\n");
    m.append("Content-Transfer-Encoding: base64\r\n\r\n");
    String corpo = (texto == null ? "" : texto).replace("\r\n", "\n").replace("\n", "\r\n");
    m.append(Base64.getMimeEncoder(76, "\r\n".getBytes(StandardCharsets.US_ASCII))
        .encodeToString(corpo.getBytes(StandardCharsets.UTF_8))).append("\r\n");
    return m.toString();
  }

  private static String cab(String s) {
    boolean ascii = s.chars().allMatch(ch -> ch >= 32 && ch < 127);
    return ascii ? s : "=?UTF-8?B?" + b64(s) + "?=";
  }

  private static String b64(String s) {
    return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
  }

  private static final class Conexao {
    private final BufferedReader in;
    private final OutputStream out;

    Conexao(Socket s) throws IOException {
      in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
      out = s.getOutputStream();
    }

    String comando(String linha, int... esperados) throws IOException {
      out.write((linha + "\r\n").getBytes(StandardCharsets.US_ASCII));
      out.flush();
      return esperar(esperados);
    }

    void enviarBruto(String dados) throws IOException {
      // linhas começando com "." são dobradas (RFC 5321).
      String d = dados.replace("\r\n.", "\r\n..");
      if (d.startsWith(".")) {
        d = "." + d;
      }
      out.write(d.getBytes(StandardCharsets.US_ASCII));
      out.flush();
    }

    String esperar(int... esperados) throws IOException {
      StringBuilder tudo = new StringBuilder();
      String l;
      while (true) {
        l = in.readLine();
        if (l == null) {
          throw new SmtpException("conexão fechada pelo servidor");
        }
        tudo.append(l).append('\n');
        if (l.length() < 4 || l.charAt(3) != '-') {
          break;
        }
      }
      int cod;
      try {
        cod = Integer.parseInt(l.substring(0, 3));
      } catch (Exception e) {
        throw new SmtpException("resposta inválida: " + l);
      }
      for (int e : esperados) {
        if (cod == e) {
          return tudo.toString();
        }
      }
      throw new SmtpException(l.trim());
    }
  }
}
