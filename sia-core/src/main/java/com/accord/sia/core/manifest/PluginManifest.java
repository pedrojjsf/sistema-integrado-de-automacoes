package com.accord.sia.core.manifest;

import com.accord.sia.api.PluginPermission;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;

/**
 * Conteudo do {@code plugin.yml}.
 *
 * <p>Dois modos convivem: {@link PluginKind#JAVA} (jar que depende de {@code sia-api} e roda no
 * processo do daemon) e {@link PluginKind#PROCESS} (executavel proprio, falado por JSON Lines).
 *
 * @param id identificador unico
 * @param name nome legivel
 * @param version versao SemVer
 * @param apiVersion versao da API de plugin exigida
 * @param author mantenedor
 * @param description resumo
 * @param kind modo de execucao
 * @param main classe principal, apenas no modo java
 * @param command comando de entrada (lista), apenas no modo process
 * @param protocol protocolo de dialogo, apenas no modo process
 * @param permissions recursos pedidos ao Core
 * @param dependencies ids de outros plugins exigidos
 * @param requiresOs sistemas operacionais aceitos (vazio = qualquer)
 * @param ui interface propria do plugin
 * @param settings campos de configuracao que o console mostra na aba "Configuracoes" do plugin
 * @param requiresSia versao minima do SIA ({@code x.y.z}); vazio = qualquer uma
 */
public record PluginManifest(
    String id,
    String name,
    String version,
    @JsonProperty("api-version") String apiVersion,
    String author,
    String description,
    PluginKind kind,
    String main,
    List<String> command,
    String protocol,
    List<String> permissions,
    List<String> dependencies,
    @JsonProperty("requires-os") List<String> requiresOs,
    Ui ui,
    List<Setting> settings,
    @JsonProperty("requires-sia") String requiresSia) {

  public static final String DEFAULT_PROCESS_PROTOCOL = "stdio-jsonl-v1";

  public PluginManifest {
    command = command == null ? List.of() : List.copyOf(command);
    permissions = permissions == null ? List.of() : List.copyOf(permissions);
    dependencies = dependencies == null ? List.of() : List.copyOf(dependencies);
    requiresOs = requiresOs == null ? List.of() : List.copyOf(requiresOs);
    settings = settings == null ? List.of() : List.copyOf(settings);
    if (kind == PluginKind.PROCESS && protocol == null) {
      protocol = DEFAULT_PROCESS_PROTOCOL;
    }
  }

  public Set<PluginPermission> grantedPermissions() {
    EnumSet<PluginPermission> granted = EnumSet.noneOf(PluginPermission.class);
    for (String permission : permissions) {
      granted.add(PluginPermission.fromWireName(permission));
    }
    return granted;
  }

  /**
   * Campo de configuracao do plugin, editado pelo console (aba "Configuracoes").
   *
   * <p>Valores comuns chegam ao plugin por {@code context.config()}. Campos {@code password} sao
   * segredos: vao para o cofre (variavel {@code SIA_SECRET_<plugin>_<chave>}), chegam por {@code
   * context.secrets()} e nunca voltam para o console.
   *
   * @param key chave (minusculas, digitos, ponto, hifen e sublinhado)
   * @param label rotulo mostrado
   * @param type text, email, number, select ou password
   * @param help explicacao curta abaixo do campo
   * @param group titulo do grupo de campos
   * @param defaultValue valor padrao
   * @param options opcoes de um select
   * @param required se o campo e obrigatorio
   */
  public record Setting(
      String key,
      String label,
      String type,
      String help,
      String group,
      @JsonProperty("default") String defaultValue,
      List<Option> options,
      Boolean required) {

    public static final java.util.Set<String> TYPES =
        java.util.Set.of("text", "email", "number", "select", "password");

    public Setting {
      type = type == null ? "text" : type;
      options = options == null ? List.of() : List.copyOf(options);
      required = Boolean.TRUE.equals(required);
    }

    public boolean secret() {
      return "password".equals(type);
    }
  }

  /** Opcao de um campo select. */
  public record Option(String value, String label) {}

  /**
   * Interface do plugin: uma pagina propria, como a janela de um plugin de audio.
   *
   * <p>Sem {@code ui}, o console gera o formulario a partir dos parametros da automação. Com {@code
   * ui}, o console abre a pagina do plugin em um painel isolado e fala com ela por mensagens.
   *
   * @param entry caminho do HTML dentro do pacote (ex.: {@code ui/panel.html})
   * @param width largura sugerida (informativa; a pagina usa a largura toda do console)
   * @param height altura sugerida (informativa; ver {@code fit})
   * @param fit como o painel ocupa a area: {@code content} (cresce com o conteudo e a pagina rola,
   *     o padrao) ou {@code area} (preenche a tela e rola por dentro)
   * @param bridge porta de um servidor HTTP local do proprio plugin (so em 127.0.0.1). O console
   *     repassa as chamadas do painel para ele em {@code /api/plugins/{id}/bridge/...}, com a chave
   *     de acesso: assim o painel funciona aberto de outro computador da rede
   */
  public record Ui(String entry, Integer width, Integer height, String fit, Integer bridge) {

    public Ui {
      width = width == null || width < 320 || width > 2000 ? 560 : width;
      height = height == null || height < 240 || height > 2000 ? 460 : height;
      fit = fit == null || fit.isBlank() ? "content" : fit.trim().toLowerCase(java.util.Locale.ROOT);
    }

    /** Compatibilidade: sem ponte local. */
    public Ui(String entry, Integer width, Integer height, String fit) {
      this(entry, width, height, fit, null);
    }
  }
}
