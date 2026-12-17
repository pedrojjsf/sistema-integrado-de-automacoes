package com.accord.sia.core.settings;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

class DpapiStoreTest {

  @TempDir Path temp;

  /** "Cifra" de teste: base64 com marca, so para conferir o caminho dos dados. */
  private static final DpapiStore.Cipher FALSA =
      new DpapiStore.Cipher() {
        @Override
        public Map<String, String> protect(Map<String, String> plain) {
          Map<String, String> out = new LinkedHashMap<>();
          plain.forEach((k, v) -> out.put(k, "X" + Base64.getEncoder().encodeToString(v.getBytes(StandardCharsets.UTF_8))));
          return out;
        }

        @Override
        public Map<String, String> unprotect(Map<String, String> cipher) throws IOException {
          Map<String, String> out = new LinkedHashMap<>();
          for (var e : cipher.entrySet()) {
            if (!e.getValue().startsWith("X")) {
              throw new IOException("nao e deste usuario");
            }
            out.put(e.getKey(), new String(Base64.getDecoder().decode(e.getValue().substring(1)), StandardCharsets.UTF_8));
          }
          return out;
        }
      };

  @Test
  void guardaCifradoETrocaValor() throws Exception {
    Path arquivo = temp.resolve("segredos.dpapi");
    DpapiStore store = new DpapiStore(arquivo, FALSA);
    assertThat(store.loadAll()).isEmpty();

    assertThat(store.save("SIA_SECRET_P_SENHA", "senha-teste-1")).isTrue();
    assertThat(store.save("SIA_SECRET_P_OUTRA", "outra")).isTrue();
    assertThat(store.save("SIA_SECRET_P_SENHA", "senha-teste-2")).isTrue();

    assertThat(Files.readString(arquivo)).doesNotContain("senha-teste");
    assertThat(new DpapiStore(arquivo, FALSA).loadAll())
        .containsEntry("SIA_SECRET_P_SENHA", "senha-teste-2")
        .containsEntry("SIA_SECRET_P_OUTRA", "outra");
  }

  @Test
  void arquivoDeOutroUsuarioNaoAbreENaoDerrubaOSia() throws Exception {
    Path arquivo = temp.resolve("segredos.dpapi");
    Files.writeString(arquivo, "{\"SIA_SECRET_P_SENHA\":\"de-outro-usuario\"}");
    assertThat(new DpapiStore(arquivo, FALSA).loadAll()).isEmpty();
    Files.writeString(arquivo, "isto nao e json");
    assertThat(new DpapiStore(arquivo, FALSA).loadAll()).isEmpty();
  }

  @Test
  void cofreTemPrioridadeERemoveAVariavelAntiga() {
    Path arquivo = temp.resolve("segredos.dpapi");
    Map<String, String> ambiente = new HashMap<>(Map.of(
        "SIA_SECRET_P_SENHA", "antiga-em-texto-puro",
        "SIA_SECRET_P_SO_AMBIENTE", "do-ambiente"));
    List<String> removidas = new ArrayList<>();

    SecretVault vault = SecretVault.comCofre(new DpapiStore(arquivo, FALSA), ambiente::get, removidas::add);
    assertThat(vault.lookup("SIA_SECRET_P_SENHA")).isEqualTo("antiga-em-texto-puro");

    assertThat(vault.define("p", "senha", "nova")).isTrue();
    assertThat(vault.lookup("SIA_SECRET_P_SENHA")).isEqualTo("nova");
    assertThat(removidas).containsExactly("SIA_SECRET_P_SENHA");

    // depois de reiniciar: vem do cofre, nao do ambiente
    SecretVault depois = SecretVault.comCofre(new DpapiStore(arquivo, FALSA), ambiente::get, removidas::add);
    assertThat(depois.lookup("SIA_SECRET_P_SENHA")).isEqualTo("nova");
    assertThat(depois.lookup("SIA_SECRET_P_SO_AMBIENTE")).isEqualTo("do-ambiente");
    assertThat(depois.isDefined("p", "senha")).isTrue();
  }

  @Test
  @EnabledOnOs(OS.WINDOWS)
  void dpapiDeVerdadeNoWindows() throws Exception {
    Path arquivo = temp.resolve("segredos.dpapi");
    DpapiStore store = new DpapiStore(arquivo);
    assertThat(store.save("SIA_SECRET_TESTE_VALOR", "valor-de-teste çã €")).isTrue();
    assertThat(Files.readString(arquivo)).doesNotContain("valor-de-teste");
    assertThat(new DpapiStore(arquivo).loadAll()).containsEntry("SIA_SECRET_TESTE_VALOR", "valor-de-teste çã €");
  }
}
