package com.accord.sia.core.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.SQLException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class SingleWriterTest {

  @Test
  void escreveERetornaOValor() throws Exception {
    try (SingleWriter writer = new SingleWriter()) {
      assertThat(writer.write(() -> 7)).isEqualTo(7);
      writer.writeVoid(() -> null);
    }
  }

  @Test
  void tentaDeNovoQuandoOBancoEstaOcupado() throws Exception {
    AtomicInteger tentativas = new AtomicInteger();
    try (SingleWriter writer = new SingleWriter()) {
      String resultado =
          writer.write(() -> {
            if (tentativas.incrementAndGet() < 3) {
              throw new SQLException("database is locked");
            }
            return "ok";
          });

      assertThat(resultado).isEqualTo("ok");
      assertThat(tentativas.get()).isEqualTo(3);
    }
  }

  @Test
  void desisteNaTerceiraTentativaOcupada() {
    AtomicInteger tentativas = new AtomicInteger();
    try (SingleWriter writer = new SingleWriter()) {
      assertThatThrownBy(() ->
              writer.write(() -> {
                tentativas.incrementAndGet();
                throw new SQLException("SQLITE_BUSY");
              }))
          .isInstanceOf(DataAccessException.class)
          .hasMessageContaining("falha ao escrever");
      assertThat(tentativas.get()).isEqualTo(3);
    }
  }

  @Test
  void erroQueNaoEhDeLockNaoTentaDeNovo() {
    AtomicInteger tentativas = new AtomicInteger();
    try (SingleWriter writer = new SingleWriter()) {
      assertThatThrownBy(() ->
              writer.write(() -> {
                tentativas.incrementAndGet();
                throw new SQLException("no such table: runs");
              }))
          .isInstanceOf(DataAccessException.class);
      assertThat(tentativas.get()).isEqualTo(1);
    }
  }
}
