package com.accord.sia.server;

import com.accord.sia.auth.Permission;
import com.accord.sia.auth.Principal;
import com.accord.sia.auth.SiaRole;
import com.accord.sia.core.SiaCore;
import io.javalin.http.Context;
import java.util.LinkedHashMap;
import java.util.Map;

/** Rotas de quem esta usando o console e das chaves de acesso por pessoa. */
final class RotasDeAcesso {

  private final SiaCore core;
  private final String authMode;
  /** Chaves fixas do arquivo de configuracao (modo dev): com elas, nunca falta administrador. */
  private final boolean temChavesFixas;

  RotasDeAcesso(SiaCore core, String authMode, boolean temChavesFixas) {
    this.core = core;
    this.authMode = authMode;
    this.temChavesFixas = temChavesFixas;
  }

  /** Quem esta usando o console agora (para mostrar o nome e o que pode fazer). */
  void me(Context ctx) {
    Principal principal = ctx.attribute("principal");
    String papel =
        principal.roles().contains(SiaRole.ADMIN)
            ? "admin"
            : principal.roles().contains(SiaRole.OPERATOR) ? "operator" : "viewer";
    ctx.json(Map.of(
        "name", principal.displayName() == null ? principal.subject() : principal.displayName(),
        "role", papel,
        "auth", authMode,
        "canManageAccess", principal.can(Permission.ACCESS_MANAGE)));
  }

  void accessKeys(Context ctx) {
    ctx.json(core.accessKeys().list().stream().map(RotasDeAcesso::accessKeyView).toList());
  }

  void createAccessKey(Context ctx) {
    var payload = ctx.bodyAsClass(AccessKeyPayload.class);
    Principal principal = ctx.attribute("principal");
    var criada = core.accessKeys().create(payload.name(), payload.role(), principal.subject());
    Map<String, Object> view = new LinkedHashMap<>(accessKeyView(criada.key()));
    view.put("secret", criada.secret());
    ctx.header("Cache-Control", "no-store");
    ctx.status(201).json(view);
  }

  void revokeAccessKey(Context ctx) {
    String id = ctx.pathParam("id");
    var chave =
        core.accessKeys().find(id).orElseThrow(() -> new IllegalArgumentException("chave desconhecida: " + id));
    Principal principal = ctx.attribute("principal");
    if (("chave:" + id).equals(principal.subject())) {
      throw new IllegalStateException("voce nao pode revogar a chave que esta usando agora");
    }
    if (chave.active() && "admin".equals(chave.role()) && core.accessKeys().activeAdmins() <= 1
        && !temChavesFixas && !"none".equals(authMode)) {
      throw new IllegalStateException("essa e a ultima chave de administrador; crie outra antes");
    }
    core.accessKeys().revoke(id);
    ctx.json(accessKeyView(core.accessKeys().find(id).orElseThrow()));
  }

  private static Map<String, Object> accessKeyView(com.accord.sia.core.access.AccessKeys.AccessKey key) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", key.id());
    view.put("name", key.name());
    view.put("role", key.role());
    view.put("prefix", key.prefix());
    view.put("createdAt", key.createdAt() == null ? null : key.createdAt().toString());
    view.put("lastUsedAt", key.lastUsedAt() == null ? null : key.lastUsedAt().toString());
    view.put("revokedAt", key.revokedAt() == null ? null : key.revokedAt().toString());
    view.put("active", key.active());
    return view;
  }

  /** Corpo do {@code POST /api/access-keys}. */
  record AccessKeyPayload(String name, String role) {}
}
