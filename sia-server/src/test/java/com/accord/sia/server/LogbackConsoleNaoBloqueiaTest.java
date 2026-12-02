package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.AsyncAppender;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.joran.JoranConfigurator;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

class LogbackConsoleNaoBloqueiaTest {

  @Test
  void consoleEhAssincronoENuncaBloqueiaAExecucao() throws Exception {
    // regressao: com o ConsoleAppender sincrono, um clique na janela do console (modo de selecao
    // do Windows) congelava a escrita do log e a automacao parava ate estourar o timeout
    LoggerContext contexto = new LoggerContext();
    JoranConfigurator configurador = new JoranConfigurator();
    configurador.setContext(contexto);
    configurador.doConfigure(getClass().getResource("/logback.xml"));

    var raiz = contexto.getLogger(Logger.ROOT_LOGGER_NAME);
    assertThat(raiz.getAppender("CONSOLE")).as("console nao pode ficar direto na raiz").isNull();
    var console = raiz.getAppender("CONSOLE_ASYNC");
    assertThat(console).isInstanceOf(AsyncAppender.class);
    assertThat(((AsyncAppender) console).isNeverBlock()).isTrue();
    assertThat(raiz.getAppender("FILE")).isNotNull();
    contexto.stop();
  }
}
