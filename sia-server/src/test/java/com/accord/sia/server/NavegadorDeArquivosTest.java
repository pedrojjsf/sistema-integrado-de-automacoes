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
    assertThat(view.get("parent")).isEqualTo(pasta.toRealPath().getParent().toString());
  }

  @Test
  void modoPastaEscondeArquivosEArquivoAbreAPastaDele() throws Exception {
    Files.createDirectory(pasta.resolve("saida"));
    Path arquivo = Files.writeString(pasta.resolve("lista.csv"), "x");

    var view = NavegadorDeArquivos.listar(arquivo.toString(), true, "");

    assertThat(view.get("path")).isEqualTo(pasta.toRealPath().toString());
    assertThat(itens(view)).extracting(m -> m.get("name")).containsExactly("saida");
  }

  @Test
  void semCaminhoListaUnidadesEPastaInexistenteE400() {
    assertThat(itens(NavegadorDeArquivos.listar("", false, ""))).isNotEmpty();
    assertThatThrownBy(() -> NavegadorDeArquivos.listar(pasta.resolve("nao-existe").toString(), false, ""))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void soMostraAsPastasLiberadasENuncaAsProtegidas() throws Exception {
    Path liberada = Files.createDirectories(pasta.resolve("accord"));
    Files.createDirectories(liberada.resolve("clientes"));
    Path dados = Files.createDirectories(liberada.resolve("sia-data"));
    Files.writeString(dados.resolve("sia.db"), "x");
    Path fora = Files.createDirectories(pasta.resolve("pessoal"));
    var limites = new NavegadorDeArquivos.Limites(List.of(liberada), List.of(dados));

    // sem caminho: as raizes liberadas, nao as unidades
    assertThat(itens(NavegadorDeArquivos.listar("", true, "", limites)))
        .extracting(m -> m.get("path")).containsExactly(liberada.toRealPath().toString());

    var view = NavegadorDeArquivos.listar(liberada.toString(), true, "", limites);
    assertThat(itens(view)).extracting(m -> m.get("name")).containsExactly("clientes");
    assertThat(view.get("parent")).isEqualTo(""); // nao sobe acima da raiz liberada

    var dentro = NavegadorDeArquivos.listar(liberada.resolve("clientes").toString(), true, "", limites);
    assertThat(dentro.get("parent")).isEqualTo(liberada.toRealPath().toString());

    assertThatThrownBy(() -> NavegadorDeArquivos.listar(fora.toString(), true, "", limites))
        .hasMessageContaining("fora das pastas liberadas");
    assertThatThrownBy(() -> NavegadorDeArquivos.listar(liberada.resolve("clientes").resolve("..").resolve("..").resolve("pessoal").toString(), true, "", limites))
        .hasMessageContaining("fora das pastas liberadas");
    assertThatThrownBy(() -> NavegadorDeArquivos.listar(dados.toString(), false, "", limites))
        .hasMessageContaining("protegida");
  }

  @Test
  void padraoDoSiaProtegeOWindowsEOsDadosDoSia() throws Exception {
    Path dados = Files.createDirectories(pasta.resolve("data"));
    var limites = NavegadorDeArquivos.Limites.doSia(List.of(), List.of(dados));
    assertThat(limites.raizes()).isEmpty();
    assertThat(limites.protegida(dados.toRealPath())).isTrue();
    String windows = System.getenv("SystemRoot");
    if (windows != null) {
      assertThat(limites.protegida(Path.of(windows).toRealPath())).isTrue();
    }
  }
}
