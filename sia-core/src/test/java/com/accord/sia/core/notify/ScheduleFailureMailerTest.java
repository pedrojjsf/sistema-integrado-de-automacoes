package com.accord.sia.core.notify;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.core.config.SiaConfig;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class ScheduleFailureMailerTest {

  private static final Instant T0 = Instant.parse("2026-12-17T13:05:00Z");
  private static final ZoneId SP = ZoneId.of("America/Sao_Paulo");

  private final SiaConfig.Email email =
      new SiaConfig.Email("smtp.exemplo", null, null, "avisos@exemplo", null, null, List.of("escritorio@exemplo"));

  private record Enviado(SmtpClient.Servidor servidor, List<String> para, String assunto, String texto) {}

  private static Map<String, Object> falha(String id) {
    return Map.of(
        "scheduleId", id,
        "name", "e-CAC diario",
        "target", "ecac.consultar",
        "status", "FAILURE",
        "message", "portal fora do ar",
        "attempts", 2);
  }

  @Test
  void montaOAvisoComSenhaDaVariavelENaoRepeteNaMesmaHora() {
    List<Enviado> enviados = new ArrayList<>();
    AtomicReference<Instant> agora = new AtomicReference<>(T0);
    Clock clock =
        new Clock() {
          @Override
          public ZoneId getZone() {
            return ZoneOffset.UTC;
          }

          @Override
          public Clock withZone(ZoneId zone) {
            return this;
          }

          @Override
          public Instant instant() {
            return agora.get();
          }
        };
    var mailer =
        new ScheduleFailureMailer(
            email,
            nome -> "SIA_SMTP_SENHA".equals(nome) ? "segredo-de-teste" : null,
            (s, para, assunto, texto) -> enviados.add(new Enviado(s, para, assunto, texto)),
            clock,
            SP);

    assertThat(mailer.notify(falha("a1"))).isTrue();
    assertThat(mailer.notify(falha("a1"))).isFalse(); // mesma hora: não lota a caixa
    assertThat(mailer.notify(falha("a2"))).isTrue(); // outra agenda avisa normalmente
    agora.set(T0.plus(Duration.ofMinutes(61)));
    assertThat(mailer.notify(falha("a1"))).isTrue();

    assertThat(enviados).hasSize(3);
    Enviado primeiro = enviados.get(0);
    assertThat(primeiro.servidor().porta()).isEqualTo(465);
    assertThat(primeiro.servidor().seguranca()).isEqualTo("ssl");
    assertThat(primeiro.servidor().senha()).isEqualTo("segredo-de-teste");
    assertThat(primeiro.servidor().remetente()).isEqualTo("avisos@exemplo");
    assertThat(primeiro.para()).containsExactly("escritorio@exemplo");
    assertThat(primeiro.assunto()).isEqualTo("[SIA] Agenda falhou: e-CAC diario");
    assertThat(primeiro.texto())
        .contains("ecac.consultar", "portal fora do ar", "Novas tentativas feitas: 2", "17/12/2026 10:05");
  }

  @Test
  void falhaNoEnvioNaoLancaETentaDeNovoNaProxima() {
    List<String> tentativas = new ArrayList<>();
    var mailer =
        new ScheduleFailureMailer(
            email,
            nome -> null,
            (s, para, assunto, texto) -> {
              tentativas.add(assunto);
              if (tentativas.size() == 1) {
                throw new IOException("servidor recusou");
              }
            },
            Clock.fixed(T0, ZoneOffset.UTC),
            SP);

    assertThat(mailer.notify(falha("a1"))).isFalse();
    assertThat(mailer.notify(falha("a1"))).isTrue();
    assertThat(tentativas).hasSize(2);
  }

  @Test
  void configuracaoDoEmail() {
    assertThat(email.configured()).isTrue();
    var starttls = new SiaConfig.Email("h", null, "STARTTLS", "u", null, "", List.of("x@y", " "));
    assertThat(starttls.port()).isEqualTo(587);
    assertThat(starttls.from()).isEqualTo("u");
    assertThat(starttls.to()).containsExactly("x@y");
    assertThat(starttls.passwordEnv()).isEqualTo("SIA_SMTP_SENHA");
    assertThat(new SiaConfig.Email("h", 25, null, null, null, null, null).configured()).isFalse();
    assertThat(new SiaConfig.Notifications(email).emailEnabled()).isTrue();
  }

  @Test
  void mensagemSmtpEmUtf8() {
    var s = new SmtpClient.Servidor("h", 465, "ssl", null, null, "avisos@exemplo", "SIA");
    String m = SmtpClient.mensagem(s, List.of("a@b"), "Agenda falhou: lançamentos", "linha 1\nlinha 2");
    assertThat(m).contains("From: SIA <avisos@exemplo>", "To: a@b", "Subject: =?UTF-8?B?", "charset=UTF-8");
  }
}
