package com.accord.sia.core.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

class SecretVaultTest {

  @Test
  void valorDefinidoNoConsoleTemPrioridadeSobreOAmbiente() {
    Map<String, String> ambiente = new HashMap<>();
    ambiente.put("SIA_SECRET_ALFA_TOKEN", "do-ambiente");
    SecretVault vault = new SecretVault(ambiente::get, (chave, valor) -> true);

    assertThat(vault.lookup("SIA_SECRET_ALFA_TOKEN")).isEqualTo("do-ambiente");

    boolean persistiu = vault.define("alfa", "TOKEN", "do-console");

    assertThat(persistiu).isTrue();
    assertThat(vault.lookup("SIA_SECRET_ALFA_TOKEN")).isEqualTo("do-console");
    assertThat(vault.isDefined("alfa", "TOKEN")).isTrue();
  }

  @Test
  void isDefinedIgnoraValorEmBranco() {
    SecretVault vault = new SecretVault(chave -> "   ", (chave, valor) -> false);

    assertThat(vault.isDefined("alfa", "TOKEN")).isFalse();
  }

  @Test
  void defineRecusaSegredoVazio() {
    SecretVault vault = new SecretVault(chave -> null, (chave, valor) -> false);

    assertThatThrownBy(() -> vault.define("alfa", "TOKEN", "  "))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("segredo vazio");
  }

  @Test
  void persistenciaNoWindowsRecusaChaveForaDoPadrao() {
    // a chave do ambiente e sempre maiuscula com underscore; qualquer outra forma nao e gravada
    assertThat(SecretVault.persistirNoWindows("chave-invalida", "valor")).isFalse();
  }
}
