"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { guardarChavePassaporte } from "@/services/console/chave-passaporte";

/** TEMPORÁRIO — formulário da chave do Passaporte da Pluggy (só o admin). */
export function FormularioChavePassaporte() {
  const [estado, enviar, enviando] = useActionState(guardarChavePassaporte, null);

  if (estado?.ok) {
    return (
      <p className="rounded-xl bg-positive-wash p-4 text-corpo text-positive-text">
        {estado.mensagem}
      </p>
    );
  }

  return (
    <form action={enviar} className="space-y-4" autoComplete="off">
      <div className="space-y-1.5">
        <Label htmlFor="clientId">Client ID</Label>
        <Input
          id="clientId"
          name="clientId"
          type="password"
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-micro text-ink-muted">
          Se o Passaporte mostrou só um código, deixe em branco.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="segredo">Client Secret (ou o código)</Label>
        <Input
          id="segredo"
          name="segredo"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
        />
      </div>
      {estado && !estado.ok && (
        <p className="text-micro text-negative-text">{estado.mensagem}</p>
      )}
      <div className="flex gap-2 pt-2">
        <Button type="submit" size="lg" className="flex-1" disabled={enviando}>
          {enviando ? "Guardando…" : "Guardar"}
        </Button>
      </div>
    </form>
  );
}
