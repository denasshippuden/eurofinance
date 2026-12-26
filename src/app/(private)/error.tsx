"use client";

import { Button } from "@/components/ui/button";

export default function PrivateError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <div role="alert" className="mx-auto max-w-lg space-y-4 py-12 text-center"><h1 className="text-xl font-semibold">Não foi possível abrir esta página</h1><p className="text-sm text-muted">Tente novamente. Se o problema continuar, volte à visão geral.</p><Button onClick={reset}>Tentar novamente</Button><a className="block text-sm underline" href="/dashboard">Voltar à visão geral</a></div>;
}
