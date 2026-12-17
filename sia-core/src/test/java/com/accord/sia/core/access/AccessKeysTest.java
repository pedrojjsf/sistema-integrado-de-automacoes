package com.accord.sia.core.access;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SchemaMigrator;
import com.accord.sia.core.persistence.SingleWriter;
import java.nio.file.Path;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class AccessKeysTest {

  @TempDir Path temp;

  private static final Instant T0 = Instant.parse("2026-12-17T12:00:00Z");
  private final AtomicReference<Instant> agora = new AtomicReference<>(T0);
  private Database database;
  private SingleWriter writer;
  private AccessKeys keys;

  @BeforeEach
  void setUp() throws Exception {
    database = Database.open(temp.resolve("sia.db"));
    new SchemaMigrator().migrate(database);
    writer = new SingleWriter();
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
    keys = new AccessKeys(database, writer, clock);
  }

  @AfterEach
  void tearDown() {
    writer.close();
  }

  @Test
  void criaGuardaSoOHashEAutentica() throws Exception {
    var criada = keys.create("  Camila  ", "OPERATOR", "chave:k_admin");

    assertThat(criada.secret()).startsWith("sia_").hasSizeGreaterThan(40);
    assertThat(criada.key().name()).isEqualTo("Camila");
    assertThat(criada.key().role()).isEqualTo("operator");
    assertThat(criada.secret()).startsWith(criada.key().prefix());

    try (var c = database.connection(); Statement s = c.createStatement();
        ResultSet r = s.executeQuery("SELECT hash, prefix FROM access_key")) {
      r.next();
      assertThat(r.getString("hash")).isEqualTo(AccessKeys.hash(criada.secret())).doesNotContain(criada.secret());
    }

    var autenticada = keys.authenticate(criada.secret()).orElseThrow();
    assertThat(autenticada.id()).isEqualTo(criada.key().id());
    assertThat(autenticada.createdBy()).isEqualTo("chave:k_admin");
    assertThat(keys.find(criada.key().id()).orElseThrow().lastUsedAt()).isEqualTo(T0);

    assertThat(keys.authenticate(criada.secret() + "x")).isEmpty();
    assertThat(keys.authenticate("outra-coisa")).isEmpty();
    assertThat(keys.authenticate(null)).isEmpty();
  }

  @Test
  void ultimoUsoNaoGravaACadaChamada() {
    var criada = keys.create("Luiz", "admin", null);
    keys.authenticate(criada.secret());
    agora.set(T0.plus(Duration.ofMinutes(1)));
    keys.authenticate(criada.secret());
    assertThat(keys.find(criada.key().id()).orElseThrow().lastUsedAt()).isEqualTo(T0);
    agora.set(T0.plus(Duration.ofMinutes(6)));
    keys.authenticate(criada.secret());
    assertThat(keys.find(criada.key().id()).orElseThrow().lastUsedAt()).isEqualTo(T0.plus(Duration.ofMinutes(6)));
  }

  @Test
  void revogarValeNaHoraEListaAtivasPrimeiro() {
    var a = keys.create("Ana", "admin", null);
    agora.set(T0.plusSeconds(10));
    var b = keys.create("Bia", "viewer", null);
    assertThat(keys.activeAdmins()).isEqualTo(1);

    assertThat(keys.revoke(a.key().id())).isTrue();
    assertThat(keys.revoke(a.key().id())).isFalse();
    assertThat(keys.revoke("k_nao_existe")).isFalse();

    assertThat(keys.authenticate(a.secret())).isEmpty();
    assertThat(keys.activeAdmins()).isZero();
    assertThat(keys.list()).extracting(AccessKeys.AccessKey::name).containsExactly("Bia", "Ana");
    assertThat(keys.list().get(1).active()).isFalse();
    assertThat(keys.authenticate(b.secret())).isPresent();
  }

  @Test
  void recusaNomeOuPapelInvalido() {
    assertThatThrownBy(() -> keys.create(" ", "admin", null)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> keys.create("x".repeat(81), "admin", null)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> keys.create("Ana", "dono", null)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> keys.create("Ana", null, null)).isInstanceOf(IllegalArgumentException.class);
  }
}
