"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./button";

export function SidePanel({ title, children, onClose, busy = false }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("input:not([type='hidden']):not([readonly]):not(:disabled), select:not(:disabled), textarea:not(:disabled)")?.focus();
    document.body.style.overflow = "hidden";
    return () => { dialog.close(); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return <dialog ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-full max-w-xl flex-col overflow-hidden border-l border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/60 [&[open]]:flex">
    <div className="z-10 flex shrink-0 items-center justify-between gap-4 border-b border-border bg-background p-5">
      <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
      <Button variant="ghost" size="icon" onClick={onClose} disabled={busy} aria-label="Fechar painel"><X className="h-5 w-5" /></Button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
  </dialog>;
}
