package com.accord.sia.core.notify;

import com.accord.sia.core.config.SiaConfig;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Avisa o escritorio por e-mail quando uma agenda falha (depois de esgotar as novas tentativas).
 *
 * <p>Vai so' o que identifica a falha (nome da agenda, rotina, motivo, quando): nunca parametro da
 * agenda. No maximo um aviso por agenda a cada {@link #INTERVALO_MINIMO}, para uma agenda que
 * falha a cada 10 minutos nao lotar a caixa.
 */
public final class ScheduleFailureMailer {

  private static final Logger LOG = Logger.getLogger(ScheduleFailureMailer.class.getName());
  private static final DateTimeFormatter QUANDO = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm");

  static final Duration INTERVALO_MINIMO = Duration.ofHours(1);

  /** Envio de fato (trocavel nos testes). */
  @FunctionalInterface
  public interface Sender {
    void send(SmtpClient.Servidor servidor, List<String> para, String assunto, String texto)
        throws java.io.IOException;
  }

  private final SiaConfig.Email email;
  private final Function<String, String> environment;
  private final Sender sender;
  private final Clock clock;
  private final ZoneId zone;
  private final Map<String, Instant> ultimoAviso = new ConcurrentHashMap<>();

  public ScheduleFailureMailer(SiaConfig.Email email, ZoneId zone) {
    this(
        email,
        System::getenv,
        (servidor, para, assunto, texto) -> SmtpClient.enviar(servidor, para, List.of(), assunto, texto),
        Clock.systemUTC(),
        zone);
  }

  public ScheduleFailureMailer(
      SiaConfig.Email email,
      Function<String, String> environment,
      Sender sender,
      Clock clock,
      ZoneId zone) {
    this.email = email;
    this.environment = environment;
    this.sender = sender;
    this.clock = clock;
    this.zone = zone;
  }

  /**
   * Monta e envia o aviso. Nunca lanca: falha de e-mail nao pode derrubar a agenda.
   *
   * @param payload o mesmo do evento {@code schedule.failed}
   * @return true se o e-mail saiu
   */
  public boolean notify(Map<String, Object> payload) {
    String id = String.valueOf(payload.getOrDefault("scheduleId", ""));
    Instant agora = clock.instant();
    Instant anterior = ultimoAviso.get(id);
    if (anterior != null && anterior.plus(INTERVALO_MINIMO).isAfter(agora)) {
      LOG.fine(() -> "aviso da agenda " + id + " ja enviado ha pouco; pulado");
      return false;
    }
    String nome = texto(payload.get("name"));
    if (nome.isBlank()) {
      nome = texto(payload.get("target"));
    }
    String assunto = "[SIA] Agenda falhou: " + nome;
    StringBuilder corpo = new StringBuilder();
    corpo.append("Uma agenda do SIA terminou com falha.\n\n");
    corpo.append("Agenda: ").append(nome).append('\n');
    corpo.append("O que roda: ").append(texto(payload.get("target"))).append('\n');
    corpo.append("Resultado: ").append(texto(payload.get("status"))).append('\n');
    String motivo = texto(payload.get("message"));
    corpo.append("Motivo: ").append(motivo.isBlank() ? "(sem mensagem)" : motivo).append('\n');
    Object tentativas = payload.get("attempts");
    if (tentativas instanceof Number n && n.intValue() > 0) {
      corpo.append("Novas tentativas feitas: ").append(n.intValue()).append('\n');
    }
    corpo.append("Quando: ").append(QUANDO.format(agora.atZone(zone))).append("\n\n");
    corpo.append("Veja os detalhes no historico do SIA. Este aviso nao se repete para esta agenda ");
    corpo.append("na proxima hora.\n");
    try {
      String senha = email.user() == null || email.user().isBlank() ? null : environment.apply(email.passwordEnv());
      var servidor =
          new SmtpClient.Servidor(
              email.host(), email.port(), email.security(), email.user(), senha, email.from(), "SIA");
      sender.send(servidor, email.to(), assunto, corpo.toString());
      ultimoAviso.put(id, agora);
      return true;
    } catch (Exception error) {
      LOG.log(Level.WARNING, "aviso por e-mail da agenda " + id + " nao enviado: " + error.getMessage());
      return false;
    }
  }

  private static String texto(Object value) {
    return value == null ? "" : String.valueOf(value);
  }
}
