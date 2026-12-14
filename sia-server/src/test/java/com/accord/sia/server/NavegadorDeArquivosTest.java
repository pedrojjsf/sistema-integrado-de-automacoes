package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class NavegadorDeArquivosTest {

  @TempDir Path pasta;

  @SuppressWarnings("unchecked")
  private static List<Map<String, Object>> itens(Map<String, Object> view) {
    return (List<Map<String, Object>>) view.get("entries");
  }

  @Test
  void listaPastasPrimeiroEFiltraExtensoes() throws Exception {
    Files.createDirectory(pasta.resolve("certificados"));
    Files.writeString(pasta.resolve("escritorio.PFX"), "x");
    Files.writeString(pasta.resolve("leia-me.txt"), "x");
    Files.writeString(pasta.resolve(".oculto.pfx"), "x");

    var view = NavegadorDeArquivos.listar(pasta.toString(), false, ".pfx,.p12");

    assertThat(itens(view)).extracting(m -> m.get("name")).containsExactly("certificados", "escritorio.PFX");
    assertThat(view.get("parent")).isEqualTo(pasta.getParent().toString());
  }

  @Test
  void modoPastaEscondeArquivosEArquivoAbreAPastaDele() throws Exception {
    Files.createDirectory(pasta.resolve("saida"));
    Path arquivo = Files.writeString(pasta.resolve("lista.csv"), "x");

    var view = NavegadorDeArquivos.listar(arquivo.toString(), true, "");

    assertThat(view.get("path")).isEqualTo(pasta.toString());
    assertThat(itens(view)).extracting(m -> m.get("name")).containsExactly("saida");
  }

  @Test
  void semCaminhoListaUnidadesEPastaInexistenteE400() {
    assertThat(itens(NavegadorDeArquivos.listar("", false, ""))).isNotEmpty();
    assertThatThrownBy(() -> NavegadorDeArquivos.listar(pasta.resolve("nao-existe").toString(), false, ""))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
