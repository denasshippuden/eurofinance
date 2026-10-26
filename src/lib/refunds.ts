import { getSupabaseBrowserClient } from "./supabase/client";
import type { Currency, Profile } from "./types";

export type RefundStatus = "pending" | "sent" | "resolved";
export interface RefundPhoto {
  id: string; name: string; type: string; size: number; dataUrl: string; createdAt: string; storagePath?: string;
}
export interface RefundItem {
  id: string; groupId: string; createdByUserId: string; createdByName: string; ownerName: string; description: string;
  status: RefundStatus; photos: RefundPhoto[]; createdAt: string; updatedAt: string;
  amount?: number; currency: Currency; dueDate?: string; receivedAt?: string; archived?: boolean;
  history: { status: RefundStatus; at: string; actor: string }[];
}

export function getRefundStorageKey(groupId: string) { return `financeos:refund-pending:${groupId}`; }

export function readLocalRefunds(profile: Profile): RefundItem[] {
  const raw = window.localStorage.getItem(getRefundStorageKey(profile.groupId));
  if (!raw) return [];
  try {
    const items = JSON.parse(raw) as RefundItem[];
    if (!Array.isArray(items)) throw new Error();
    return items.map((item) => ({ ...item, currency: item.currency ?? profile.defaultCurrency, history: item.history ?? [{ status: item.status, at: item.updatedAt, actor: item.createdByName }] }));
  } catch { throw new Error("Não foi possível ler os estornos locais. Os dados originais foram preservados."); }
}

export async function loadRefunds(profile: Profile, cloud: boolean): Promise<RefundItem[]> {
  if (!cloud) return readLocalRefunds(profile);
  const client = getSupabaseBrowserClient();
  if (!client) throw new Error("Conexão com o banco indisponível.");
  const { data, error } = await client.from("refunds").select("*").eq("group_id", profile.groupId).order("updated_at", { ascending: false });
  if (error) throw new Error("Não foi possível carregar os estornos. Verifique a conexão e a atualização do banco.");
  return Promise.all((data ?? []).map(async (row) => {
    const photos = await Promise.all(((row.photos ?? []) as Omit<RefundPhoto, "dataUrl">[]).map(async (photo) => {
      if (!photo.storagePath) return { ...photo, dataUrl: "" };
      const { data, error } = await client.storage.from("refund-photos").createSignedUrl(photo.storagePath, 3600);
      if (error) throw new Error("Não foi possível carregar um comprovante. Atualize a página para tentar novamente.");
      return { ...photo, dataUrl: data.signedUrl };
    }));
    return { id: row.id, groupId: row.group_id, createdByUserId: row.created_by_user_id, createdByName: row.created_by_name, ownerName: row.owner_name, description: row.description, amount: row.amount == null ? undefined : Number(row.amount), currency: row.currency, dueDate: row.due_date ?? undefined, receivedAt: row.received_at ?? undefined, status: row.status, photos, history: row.history ?? [], archived: row.archived, createdAt: row.created_at, updatedAt: row.updated_at } as RefundItem;
  }));
}

export async function saveRefund(profile: Profile, cloud: boolean, item: RefundItem, previous?: RefundItem): Promise<RefundItem> {
  if (previous?.amount != null && (item.status === "resolved" || previous.status === "resolved") && (item.amount !== previous.amount || item.currency !== previous.currency)) {
    throw new Error("O recebimento deve corresponder ao valor e à moeda do estorno cadastrado.");
  }
  if (!cloud) {
    const current = readLocalRefunds(profile);
    const existing = current.find((row) => row.id === item.id);
    if (previous && existing?.updatedAt !== previous.updatedAt) throw new Error("Este estorno mudou. Atualize a página antes de salvar.");
    const next = existing ? current.map((row) => row.id === item.id ? item : row) : [item, ...current];
    window.localStorage.setItem(getRefundStorageKey(profile.groupId), JSON.stringify(next));
    return item;
  }
  const client = getSupabaseBrowserClient();
  if (!client) throw new Error("Conexão com o banco indisponível.");
  const uploaded: string[] = [];
  let metadataAttempted = false;
  try {
    const photos: RefundPhoto[] = [];
    for (const photo of item.photos) {
      if (photo.storagePath) { photos.push(photo); continue; }
      const blob = await (await fetch(photo.dataUrl)).blob();
      const storagePath = `${profile.groupId}/${item.id}/${photo.id}-${crypto.randomUUID()}`;
      const { error } = await client.storage.from("refund-photos").upload(storagePath, blob, { contentType: photo.type, upsert: false });
      if (error) throw new Error(`Não foi possível salvar a foto ${photo.name}. ${error.message}`);
      uploaded.push(storagePath);
      photos.push({ ...photo, storagePath });
    }
    const row = { id: item.id, group_id: item.groupId, created_by_user_id: item.createdByUserId, created_by_name: item.createdByName, owner_name: item.ownerName, description: item.description, amount: item.amount ?? null, currency: item.currency, due_date: item.dueDate ?? null, received_at: item.receivedAt ?? null, status: item.status, photos: photos.map(({ dataUrl, ...photo }) => photo), history: item.history, archived: item.archived ?? false, created_at: item.createdAt, updated_at: item.updatedAt };
    metadataAttempted = true;
    if (previous) {
      const { data, error } = await client.from("refunds").update(row).eq("id", item.id).eq("group_id", profile.groupId).eq("updated_at", previous.updatedAt).select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("Este estorno mudou. Atualize a página antes de salvar.");
    } else {
      const { error } = await client.from("refunds").insert(row);
      if (error) throw new Error(error.message);
    }
    return { ...item, photos };
  } catch (error) {
    // A network error may arrive after the row committed: keep its photos intact.
    if (uploaded.length && !metadataAttempted) await client.storage.from("refund-photos").remove(uploaded);
    throw error;
  }
}

export async function importLocalRefunds(profile: Profile) {
  const known = new Set((await loadRefunds(profile, true)).map((item) => item.id));
  for (const item of readLocalRefunds(profile)) {
    if (!known.has(item.id)) await saveRefund(profile, true, { ...item, groupId: profile.groupId });
  }
  // Keep the original browser records as a backup; remote IDs prevent duplicates.
  return loadRefunds(profile, true);
}
