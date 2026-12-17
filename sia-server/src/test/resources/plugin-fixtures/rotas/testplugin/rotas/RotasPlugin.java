package testplugin.rotas;

import com.accord.sia.api.Automation;
import com.accord.sia.api.AutomationContext;
import com.accord.sia.api.AutomationDescriptor;
import com.accord.sia.api.AutomationPlugin;
import com.accord.sia.api.AutomationResult;
import com.accord.sia.api.ParamSpec;
import com.accord.sia.api.ParamType;
import com.accord.sia.api.PluginContext;
import com.accord.sia.api.PluginMetadata;
import java.util.List;
import java.util.Map;

/** Plugin das rotas: uma rotina com campo comum e campo sigiloso; "falhar=sim" faz falhar. */
public final class RotasPlugin implements AutomationPlugin {

  @Override
  public PluginMetadata metadata() {
    return new PluginMetadata("rotas-plugin", "Rotas", "2.1.0", "1.0");
  }

  @Override
  public List<Automation> automations() {
    return List.of(new Eco());
  }

  @Override
  public void initialize(PluginContext context) {}

  @Override
  public void shutdown() {}

  static final class Eco implements Automation {
    @Override
    public AutomationDescriptor describe() {
      return AutomationDescriptor.of(
          "rotas.eco",
          "Eco",
          "devolve o nome recebido",
          List.of(
              ParamSpec.required("nome", ParamType.STRING, "quem chamou"),
              new ParamSpec("senha", ParamType.STRING, false, true, "segredo", null),
              ParamSpec.optional("falhar", ParamType.STRING, "sim para falhar", "nao")));
    }

    @Override
    public AutomationResult execute(AutomationContext context) {
      if ("sim".equals(context.params().string("falhar", "nao"))) {
        return AutomationResult.failure("FALHA_PEDIDA", "falhou porque pediram");
      }
      return AutomationResult.success(
          Map.of("eco", "ola " + context.params().string("nome", "?")), "feito");
    }
  }
}
