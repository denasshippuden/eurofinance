"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from "react";
import { Camera, CheckCircle2, Clipboard, FileDown, FileImage, ImagePlus, RotateCcw, Send, Trash2, Plus, Pencil } from "lucide-react";
import { useFinance } from "@/components/providers/finance-provider";
import { SidePanel } from "@/components/ui/side-panel";
import { FinanceSummary, moneyByCurrency } from "@/components/ui/finance-summary";
import { loadRefunds, saveRefund, readLocalRefunds, importLocalRefunds, type RefundItem, type RefundPhoto, type RefundStatus } from "@/lib/refunds";
import { formatMoney, formatDate, parseAmount, toInputDate } from "@/lib/format";
import type { Currency } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatPdfDateTime, getPdfHtmlLang, pdfLanguageLabels, type PdfLanguage } from "@/lib/pdf-language";

interface FormState {
  ownerName: string;
  description: string;
  amount: string;
  currency: Currency;
  dueDate: string;
}

const statusLabels: Record<RefundStatus, string> = {
  pending: "Pendente",
  sent: "Solicitado",
  resolved: "Recebido"
};

const statusTones: Record<RefundStatus, "neutral" | "success" | "danger"> = {
  pending: "danger",
  sent: "neutral",
  resolved: "success"
};

const refundPdfCopy: Record<
  PdfLanguage,
  {
    title: string;
    subtitle: string;
    owner: string;
    status: string;
    photos: string;
    record: string;
    observation: string;
  }
> = {
  "pt-BR": {
    title: "Estornos",
    subtitle: "Documento para confer\u00eancia de estorno.",
    owner: "Propriet\u00e1rio",
    status: "Status",
    photos: "Fotos",
    record: "Registro",
    observation: "Observa\u00e7\u00e3o"
  },
  "fr-FR": {
    title: "Remboursement en attente",
    subtitle: "Document pour la v\u00e9rification du remboursement.",
    owner: "Propri\u00e9taire",
    status: "Statut",
    photos: "Photos",
    record: "Enregistrement",
    observation: "Observation"
  }
};

const refundPdfStatusLabels: Record<PdfLanguage, Record<RefundStatus, string>> = {
  "pt-BR": statusLabels,
  "fr-FR": {
    pending: "En attente",
    sent: "Envoy\u00e9 au propri\u00e9taire",
    resolved: "R\u00e9solu"
  }
};

function createId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function getInitialForm(currency: Currency = "EUR"): FormState {
  return {
    ownerName: "",
    description: "",
    amount: "", currency, dueDate: ""
  };
}

function formatBytes(size: number) {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function getPdfDocumentTitle(item: RefundItem, language: PdfLanguage) {
  const ownerSlug = item.ownerName
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const prefix = language === "fr-FR" ? "remboursement-en-attente" : "pendente-estorno";

  return `${prefix}-${ownerSlug || item.id}`;
}

function buildShareText(item: RefundItem) {
  return [
    `Responsável: ${item.ownerName}`,
    `Status: ${statusLabels[item.status]}`,
    `Observacao: ${item.description}`,
    `Valor: ${item.amount == null ? "Não informado" : formatMoney(item.amount, item.currency)}`,
    `Previsão: ${item.dueDate ? formatDate(item.dueDate) : "Sem data combinada"}`,
    `Fotos anexadas: ${item.photos.length}`
  ].join("\n");
}

export default function RefundPendingPage() {
  const { profile } = useFinance();
  const [items, setItems] = useState<RefundItem[]>([]);
  const [form, setForm] = useState<FormState>(() => getInitialForm(profile.defaultCurrency));
  const [photos, setPhotos] = useState<RefundPhoto[]>([]);
  const [filter, setFilter] = useState<RefundStatus | "all" | "archived">("all");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pdfLanguage, setPdfLanguage] = useState<PdfLanguage>("pt-BR");

  const cloud = process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RefundItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [localCount, setLocalCount] = useState(0);
  const [search, setSearch] = useState("");
  const [receiving, setReceiving] = useState<RefundItem | null>(null);
  const [receivedAt, setReceivedAt] = useState(toInputDate());
  const [receivedValue, setReceivedValue] = useState("");

  async function reload() {
    setLoading(true);
    try {
      const loaded = await loadRefunds(profile, cloud);
      setItems(loaded);
      setLoadError(false);
      const ids = new Set(loaded.map((item) => item.id));
      setLocalCount(cloud ? readLocalRefunds(profile).filter((item) => !ids.has(item.id)).length : 0);
    } catch (error) {
      setLoadError(true);
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível carregar os estornos." });
    } finally { setLoading(false); }
  }
  useEffect(() => { void reload(); }, [profile.groupId]);

  function closeForm() { setFormOpen(false); setEditing(null); setPhotos([]); setForm(getInitialForm(profile.defaultCurrency)); }
  function startEdit(item: RefundItem) {
    setEditing(item); setForm({ ownerName: item.ownerName, description: item.description, amount: item.amount == null ? "" : String(item.amount), currency: item.currency, dueDate: item.dueDate ?? "" });
    setPhotos(item.photos); setMessage(null); setFormOpen(true);
  }
  async function commit(item: RefundItem, previous?: RefundItem) {
    const saved = await saveRefund(profile, cloud, item, previous);
    setItems((current) => current.some((row) => row.id === saved.id) ? current.map((row) => row.id === saved.id ? saved : row) : [saved, ...current]);
  }
  async function importLegacy() {
    setBusy(true); setMessage(null);
    try { setItems(await importLocalRefunds(profile)); setLocalCount(0); setMessage({ tone: "success", text: "Estornos importados. A cópia original neste navegador foi preservada." }); }
    catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "A importação não foi concluída. Tente novamente; os registros importados não serão duplicados." }); }
    finally { setBusy(false); }
  }

  const visibleItems = useMemo(
    () =>
      [...items]
        .filter((item) => (filter === "archived" ? item.archived : !item.archived && (filter === "all" || item.status === filter)) && `${item.ownerName} ${item.description}`.toLocaleLowerCase("pt-BR").includes(search.toLocaleLowerCase("pt-BR")))
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    [filter, items, search]
  );

  function updateField<Key extends keyof FormState>(key: Key, value: FormState[Key]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    setMessage(null);

    if (files.length === 0) {
      return;
    }

    if (photos.length + files.length > 6) {
      setMessage({ tone: "error", text: "Anexe no maximo 6 fotos por item." });
      return;
    }

    const invalid = files.find((file) => !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) || file.size > 2 * 1024 * 1024);

    if (invalid) {
      setMessage({ tone: "error", text: "Use somente imagens de ate 2 MB cada." });
      return;
    }

    try {
    const loaded = await Promise.all(
      files.map(
        (file) =>
          new Promise<RefundPhoto>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              resolve({
                id: createId("photo"),
                name: file.name,
                type: file.type,
                size: file.size,
                dataUrl: String(reader.result),
                createdAt: new Date().toISOString()
              });
            };
            reader.onerror = () => reject(new Error("Nao foi possivel ler uma das imagens."));
            reader.readAsDataURL(file);
          })
      )
    );

    setPhotos((current) => [...current, ...loaded]);
    } catch { setMessage({ tone: "error", text: "Não foi possível ler uma das fotos. Tente novamente." }); }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage(null);
    const amount = parseAmount(form.amount);
    if (!form.ownerName.trim() || !form.description.trim() || !Number.isFinite(amount) || amount <= 0) {
      setMessage({ tone: "error", text: "Informe responsável, motivo e um valor maior que zero." }); return;
    }
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const item: RefundItem = { id: editing?.id ?? createId("refund"), groupId: profile.groupId, createdByUserId: editing?.createdByUserId ?? profile.appUserId, createdByName: editing?.createdByName ?? profile.name, ownerName: form.ownerName.trim(), description: form.description.trim(), amount: Math.round(amount * 100) / 100, currency: form.currency, dueDate: form.dueDate || undefined, receivedAt: editing?.receivedAt, status: editing?.status ?? "pending", photos, history: editing?.history ?? [{ status: "pending", at: now, actor: profile.name }], archived: editing?.archived ?? false, createdAt: editing?.createdAt ?? now, updatedAt: now };
      await commit(item, editing ?? undefined);
      closeForm(); setMessage({ tone: "success", text: "Estorno salvo." });
    } catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível salvar o estorno." }); }
    finally { setBusy(false); }
  }

  async function updateStatus(item: RefundItem, status: RefundStatus, date?: string, amount = item.amount) {
    setBusy(true); setMessage(null);
    try {
      if (status === "resolved" && (!date || !Number.isFinite(amount) || (amount ?? 0) <= 0)) throw new Error("Informe o valor e a data do recebimento.");
      const now = new Date().toISOString();
      await commit({ ...item, status, amount, receivedAt: status === "resolved" ? date : undefined, updatedAt: now, history: [...item.history, { status, at: now, actor: profile.name }] }, item);
      setReceiving(null); setMessage({ tone: "success", text: "Status atualizado." });
    } catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível atualizar o estorno." }); }
    finally { setBusy(false); }
  }

  async function archiveItem(item: RefundItem) {
    setBusy(true); setMessage(null);
    try { await commit({ ...item, archived: !item.archived, updatedAt: new Date().toISOString() }, item); }
    catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível arquivar o estorno." }); }
    finally { setBusy(false); }
  }

  async function copySummary(item: RefundItem) {
    try {
      await navigator.clipboard.writeText(buildShareText(item));
      setMessage({ tone: "success", text: "Resumo copiado. As fotos continuam disponiveis nesta tela." });
    } catch {
      setMessage({ tone: "error", text: "Nao foi possivel copiar o resumo automaticamente." });
    }
  }

  function exportItemPdf(item: RefundItem) {
    const reportWindow = window.open("", "_blank", "width=960,height=720");

    if (!reportWindow) {
      setMessage({ tone: "error", text: "O navegador bloqueou a janela de exportacao do PDF." });
      return;
    }

    const copy = refundPdfCopy[pdfLanguage];
    const documentTitle = getPdfDocumentTitle(item, pdfLanguage);
    const createdAt = formatPdfDateTime(new Date(item.createdAt), pdfLanguage);
    const photosHtml = item.photos
      .map(
        (photo) => `
          <figure>
            <img src="${photo.dataUrl}" alt="${escapeHtml(photo.name)}" />
            <figcaption>${escapeHtml(photo.name)} - ${escapeHtml(formatBytes(photo.size))}</figcaption>
          </figure>
        `
      )
      .join("");

    reportWindow.document.write(`
      <!doctype html>
      <html lang="${escapeHtml(getPdfHtmlLang(pdfLanguage))}">
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(documentTitle)}</title>
          <style>
            * { box-sizing: border-box; }
            @page { margin: 18mm; size: A4; }
            body { margin: 0; color: #111; font-family: Arial, sans-serif; }
            h1 { margin: 0 0 8px; font-size: 26px; }
            h2 { margin: 0 0 10px; font-size: 14px; text-transform: uppercase; }
            p { margin: 0; color: #444; font-size: 13px; line-height: 1.55; }
            .subtitle { margin-bottom: 22px; color: #666; }
            .meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin: 24px 0; }
            .box { border: 1px solid #d6d6d6; border-radius: 8px; padding: 12px; }
            .label { color: #666; font-size: 11px; text-transform: uppercase; }
            .value { margin-top: 6px; color: #111; font-size: 15px; font-weight: 700; }
            .observation { border: 1px solid #d6d6d6; border-radius: 8px; padding: 14px; margin: 0 0 20px; }
            .photos { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin-top: 20px; }
            figure { margin: 0; break-inside: avoid; }
            img { width: 100%; max-height: 420px; object-fit: contain; border: 1px solid #d6d6d6; border-radius: 8px; }
            figcaption { margin-top: 6px; color: #555; font-size: 12px; }
            @media print {
              body { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
            }
          </style>
        </head>
        <body>
          <h1>${escapeHtml(copy.title)}</h1>
          <p class="subtitle">${escapeHtml(copy.subtitle)}</p>
          <section class="meta">
            <div class="box"><div class="label">${escapeHtml(copy.owner)}</div><div class="value">${escapeHtml(item.ownerName)}</div></div>
            <div class="box"><div class="label">${escapeHtml(copy.status)}</div><div class="value">${escapeHtml(refundPdfStatusLabels[pdfLanguage][item.status])}</div></div>
            <div class="box"><div class="label">${escapeHtml(copy.photos)}</div><div class="value">${escapeHtml(String(item.photos.length))}</div></div>
            <div class="box"><div class="label">${escapeHtml(copy.record)}</div><div class="value">${escapeHtml(createdAt)}</div></div>
          </section>
          <section class="meta"><div class="box"><div class="label">${pdfLanguage === "fr-FR" ? "Montant" : "Valor"}</div><div class="value">${item.amount == null ? "—" : escapeHtml(formatMoney(item.amount, item.currency))}</div></div><div class="box"><div class="label">${pdfLanguage === "fr-FR" ? "Date prévue" : "Previsão"}</div><div class="value">${escapeHtml(item.dueDate ?? "—")}</div></div><div class="box"><div class="label">${pdfLanguage === "fr-FR" ? "Date de réception" : "Data de recebimento"}</div><div class="value">${escapeHtml(item.receivedAt ?? "—")}</div></div></section>
          <section class="observation">
            <h2>${escapeHtml(copy.observation)}</h2>
            <p>${escapeHtml(item.description)}</p>
          </section>
          <section class="photos">${photosHtml}</section>
          <script>
            window.addEventListener("load", () => {
              setTimeout(() => window.print(), 250);
            });
          </script>
        </body>
      </html>
    `);
    reportWindow.document.close();
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <Badge>Controle interno</Badge>
          <h1 className="mt-4 text-3xl font-semibold tracking-normal text-foreground">Estornos</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            Acompanhe valores, comprovantes e o retorno do dinheiro.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 md:justify-end">
          <Select className="w-36" aria-label="Idioma do PDF" value={pdfLanguage} onChange={(event) => setPdfLanguage(event.target.value as PdfLanguage)}>
            <option value="pt-BR">{pdfLanguageLabels["pt-BR"]}</option>
            <option value="fr-FR">{pdfLanguageLabels["fr-FR"]}</option>
          </Select>
          <Button disabled={busy || loading || loadError} onClick={() => { closeForm(); setMessage(null); setFormOpen(true); }}><Plus className="h-4 w-4" />Novo estorno</Button>
        </div>
      </header>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {([["pending", "Pendente"], ["sent", "Solicitado"], ["resolved", "Recebido"]] as const).map(([status, label]) => {
          const rows = items.filter((item) => !item.archived && item.status === status);
          return <FinanceSummary key={status} label={label} value={moneyByCurrency(rows, (item) => item.amount ?? 0, profile.defaultCurrency)} hint={`${rows.length} registros${rows.some((item) => item.amount == null) ? " · há valores a informar" : ""}`} />;
        })}
      </div>
      {localCount > 0 && !loadError ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-panel p-4"><p className="text-sm text-muted">{localCount} estorno(s) deste navegador ainda não estão no banco.</p><Button disabled={busy} onClick={() => void importLegacy()}>{busy ? "Importando..." : "Importar registros locais"}</Button></div> : null}
      {loading ? <p role="status" className="text-sm text-muted">Carregando estornos...</p> : null}
      {loadError ? <Button variant="secondary" onClick={() => void reload()}>Tentar carregar novamente</Button> : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <section>


        <div className="space-y-4">
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-panel p-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-foreground">Estornos registrados</p>
              <p className="mt-1 text-xs text-muted">{cloud ? "Dados e comprovantes sincronizados com o grupo." : "Modo local: dados salvos somente neste navegador."}</p>
            </div>
            <Select className="w-full sm:w-52" aria-label="Filtrar estornos" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
              <option value="pending">Pendentes</option>
              <option value="sent">Solicitados</option>
              <option value="resolved">Recebidos</option>
              <option value="all">Todos os ativos</option>
              <option value="archived">Arquivados</option>
            </Select>
          </div>

          <Input aria-label="Buscar estornos" placeholder="Buscar responsável ou motivo" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="grid gap-3">
            {visibleItems.map((item) => (
              <Card key={item.id}>
                <CardContent className="space-y-4 p-4">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-foreground">{item.ownerName}</p>
                        <Badge tone={statusTones[item.status]}>{statusLabels[item.status]}</Badge>
                      </div>
                      <p className="mt-2 text-lg font-semibold tabular-nums text-foreground">{item.amount == null ? "Valor não informado" : formatMoney(item.amount, item.currency)}</p>
                      <p className="mt-1 text-xs text-muted">{item.receivedAt ? `Recebido em ${formatDate(item.receivedAt)}` : item.dueDate ? `Previsão: ${formatDate(item.dueDate)}` : "Sem data combinada"}</p>
                      <p className="mt-2 text-sm leading-5 text-muted">{item.description}</p>
                      <p className="mt-2 text-xs text-muted">
                        Registrado por {item.createdByName}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => startEdit(item)}><Pencil className="h-4 w-4" />Editar</Button>
                      <Button variant="secondary" size="sm" onClick={() => void copySummary(item)}>
                        <Clipboard className="h-4 w-4" />
                        Copiar
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => exportItemPdf(item)}>
                        <FileDown className="h-4 w-4" />
                        PDF
                      </Button>
                      {item.status === "pending" ? (
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void updateStatus(item, "sent")}>
                          <Send className="h-4 w-4" />
                          Marcar solicitado
                        </Button>
                      ) : null}
                      {item.status !== "resolved" ? (
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setReceiving(item); setReceivedAt(toInputDate()); setReceivedValue(item.amount == null ? "" : String(item.amount)); setMessage(null); }}>
                          <CheckCircle2 className="h-4 w-4" />
                          Registrar recebimento
                        </Button>
                      ) : null}
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void archiveItem(item)}>
                        <Trash2 className="h-4 w-4" />
                        {item.archived ? "Restaurar" : "Arquivar"}
                      </Button>
                    </div>
                  </div>

                  <details className="text-xs text-muted"><summary className="cursor-pointer">Histórico de status</summary><ol className="mt-3 space-y-2">{item.history.map((event, index) => <li key={`${event.at}:${index}`}>{statusLabels[event.status]} · {new Date(event.at).toLocaleString("pt-BR")} · {event.actor}</li>)}</ol></details>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {item.photos.map((photo) => (
                      <a key={photo.id} href={photo.dataUrl} target="_blank" rel="noreferrer" className="overflow-hidden rounded-md border border-border bg-elevated">
                        <img className="h-32 w-full object-cover" src={photo.dataUrl} alt={`Foto ${photo.name}`} />
                        <div className="flex items-center gap-2 p-2 text-xs text-muted">
                          <FileImage className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{photo.name}</span>
                        </div>
                      </a>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
            {!loading && !loadError && visibleItems.length === 0 ? (
              <EmptyState
                icon={<RotateCcw className="h-5 w-5" />}
                title="Nenhum estorno neste filtro."
                description="Use “Novo estorno” ou ajuste os filtros."
              />
            ) : null}
          </div>
        </div>
      </section>
      {formOpen ? <SidePanel title={editing ? "Editar estorno" : "Novo estorno"} onClose={closeForm} busy={busy}>
        {message?.tone === "error" ? <Notice tone="error">{message.text}</Notice> : null}
            <form className="space-y-4" onSubmit={handleSubmit}>
              <Field label="Responsável">
                <Input value={form.ownerName} onChange={(event) => updateField("ownerName", event.target.value)} placeholder="Nome do responsável" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Valor"><Input inputMode="decimal" value={form.amount} onChange={(event) => updateField("amount", event.target.value)} required /></Field>
                <Field label="Moeda"><Select value={form.currency} onChange={(event) => updateField("currency", event.target.value as Currency)}>{["EUR", "BRL", "USD"].map((currency) => <option key={currency}>{currency}</option>)}</Select></Field>
              </div>
              <Field label="Previsão de recebimento"><Input type="date" value={form.dueDate} onChange={(event) => updateField("dueDate", event.target.value)} /></Field>
              <Field label="Motivo / observação">
                <Textarea value={form.description} onChange={(event) => updateField("description", event.target.value)} placeholder="Escreva a observação do estorno." />
              </Field>

              <div className="space-y-3 rounded-lg border border-border bg-elevated p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-foreground">Comprovantes opcionais</p>
                    <p className="mt-1 text-xs text-muted">Até 6 imagens, 2 MB cada.</p>
                  </div>
                  <label className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md border border-border bg-panel px-3 text-xs font-medium text-foreground transition hover:bg-muted/10">
                    <ImagePlus className="h-4 w-4" />
                    Adicionar
                    <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple onChange={handlePhotoChange} />
                  </label>
                </div>

                {photos.length > 0 ? (
                  <div className="grid grid-cols-2 gap-3">
                    {photos.map((photo) => (
                      <div key={photo.id} className="overflow-hidden rounded-md border border-border bg-panel">
                        <img className="h-28 w-full object-cover" src={photo.dataUrl} alt={`Foto ${photo.name}`} />
                        <div className="flex items-center justify-between gap-2 p-2">
                          <p className="min-w-0 truncate text-xs text-muted">{photo.name}</p>
                          <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => setPhotos((current) => current.filter((item) => item.id !== photo.id))} aria-label={`Remover foto ${photo.name}`}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted">
                    <Camera className="mx-auto mb-2 h-4 w-4" />
                    Nenhuma foto adicionada.
                  </div>
                )}
              </div>

              <Button type="submit" className="w-full" disabled={busy}>
                <RotateCcw className="h-4 w-4" />
                {busy ? "Salvando..." : "Salvar estorno"}
              </Button>
            </form>
      </SidePanel> : null}
      {receiving ? <SidePanel title="Receber estorno" onClose={() => setReceiving(null)} busy={busy}>
        {message?.tone === "error" ? <Notice tone="error">{message.text}</Notice> : null}
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void updateStatus(receiving, "resolved", receivedAt, parseAmount(receivedValue)); }}>
          <p className="text-sm text-muted">{receiving.ownerName} · {receiving.description}</p>
          <Field label={`Valor recebido (${receiving.currency})`}><Input inputMode="decimal" readOnly={receiving.amount != null} value={receivedValue} onChange={(event) => setReceivedValue(event.target.value)} required /></Field>
          <Field label="Data de recebimento"><Input type="date" value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} required /></Field>
          <Button type="submit" disabled={busy}>{busy ? "Salvando..." : "Confirmar recebimento"}</Button>
        </form>
      </SidePanel> : null}
    </div>
  );
}
