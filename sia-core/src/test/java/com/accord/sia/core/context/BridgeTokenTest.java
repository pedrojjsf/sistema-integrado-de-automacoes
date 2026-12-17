package com.accord.sia.core.context;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.core.manifest.ManifestLoader;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SchemaMigrator;
import com.accord.sia.core.persistence.SingleWriter;
import com.accord.sia.core.process.ProcessAllowlist;
import com.accord.sia.core.event.InProcessEventBus;
import java.nio.file.Path;
import java.time.Clock;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BridgeTokenTest {

  @TempDir Path temp;

  private static final String MANIFEST =
      """
      id: %s
      name: Demo
      version: 1.0.0
      api-version: "1.0"
      author: Accord
      kind: java
      main: com.accord.plugins.demo.DemoPlugin
      permissions: [storage]
      ui:
        entry: ui/panel.html
      """;

  @Test
  void pluginRecebeOTokenDaPontePelaConfiguracao() throws Exception {
    Database database = Database.open(temp.resolve("sia.db"));
    new SchemaMigrator().migrate(database);
    SingleWriter writer = new SingleWriter();
    try {
      var factory =
          new PluginContextFactory(
              database, writer, ProcessAllowlist.of(Map.of()), new InProcessEventBus(), Clock.systemUTC());
      var loader = new ManifestLoader();
      var a = factory.forPlugin(loader.parse(MANIFEST.formatted("plugin-a")), Map.of("outra", "valor"));
      var b = factory.forPlugin(loader.parse(MANIFEST.formatted("plugin-b")), Map.of());

      String token = a.config().require(PluginContextFactory.BRIDGE_TOKEN_KEY);
      assertThat(token).hasSizeGreaterThanOrEqualTo(40);
      assertThat(a.config().get(PluginContextFactory.BRIDGE_TOKEN_KEY, "")).isEqualTo(token);
      assertThat(factory.bridgeToken("plugin-a")).isEqualTo(token);
      // um plugin nao conhece o token do outro
      assertThat(b.config().require(PluginContextFactory.BRIDGE_TOKEN_KEY)).isNotEqualTo(token);
      // o resto da configuracao continua igual
      assertThat(a.config().get("outra")).contains("valor");
      assertThat(a.config().get("nao-existe", "padrao")).isEqualTo("padrao");
    } finally {
      writer.close();
    }
  }
}
