"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { normalizePeriod, type PeriodValue } from "@/lib/date-period";
import type { FinanceUser } from "@/lib/types";

interface UrlTransactionFilterState extends PeriodValue {
  walletUserId: string;
}

export function getSelectedWalletStorageKey(userId: string) {
  return `financeos:selected-wallet:${userId}`;
}

function isAllowedWallet(walletUserId: string, walletUsers: FinanceUser[], allowGroup: boolean) {
  if (walletUserId === "all") {
    return allowGroup;
  }

  return walletUsers.some((user) => user.id === walletUserId);
}

function getFallbackWallet(walletUsers: FinanceUser[], allowGroup: boolean) {
  return allowGroup ? "all" : walletUsers[0]?.id ?? "all";
}

function normalizeWallet(walletUserId: string | null | undefined, walletUsers: FinanceUser[], allowGroup: boolean) {
  const value = walletUserId || getFallbackWallet(walletUsers, allowGroup);
  return isAllowedWallet(value, walletUsers, allowGroup) ? value : getFallbackWallet(walletUsers, allowGroup);
}

function readFiltersFromUrl(userId?: string, walletUsers: FinanceUser[] = [], allowGroup = true): UrlTransactionFilterState {
  if (typeof window === "undefined") {
    return { walletUserId: getFallbackWallet(walletUsers, allowGroup) };
  }

  const params = new URLSearchParams(window.location.search);
  const storedWallet = userId ? window.localStorage.getItem(getSelectedWalletStorageKey(userId)) : null;
  const period = normalizePeriod({
    startDate: params.get("startDate") ?? undefined,
    endDate: params.get("endDate") ?? undefined
  });

  return {
    walletUserId: normalizeWallet(params.get("wallet") || storedWallet, walletUsers, allowGroup),
    ...period
  };
}

export function useUrlTransactionFilters(userId?: string, walletUsers: FinanceUser[] = [], allowGroup = true) {
  const walletKey = useMemo(() => walletUsers.map((user) => user.id).join("|"), [walletUsers]);
  const [filters, setFilters] = useState<UrlTransactionFilterState>(() => readFiltersFromUrl(userId, walletUsers, allowGroup));
  const [appliedFilters, setAppliedFilters] = useState(filters);

  useEffect(() => {
    function syncFromHistory() {
      const next = readFiltersFromUrl(userId, walletUsers, allowGroup);
      setFilters(next); setAppliedFilters(next);
    }

    window.addEventListener("popstate", syncFromHistory);
    return () => window.removeEventListener("popstate", syncFromHistory);
  }, [allowGroup, userId, walletKey]);

  useEffect(() => {
    const next = readFiltersFromUrl(userId, walletUsers, allowGroup);
    setFilters(next); setAppliedFilters(next);
  }, [allowGroup, userId, walletKey]);

  const commitFilters = useCallback((nextFilters: UrlTransactionFilterState) => {
    const normalized = {
      ...nextFilters,
      ...normalizePeriod(nextFilters),
      walletUserId: normalizeWallet(nextFilters.walletUserId, walletUsers, allowGroup)
    };
    const params = new URLSearchParams(window.location.search);

    if (normalized.walletUserId && normalized.walletUserId !== "all") {
      params.set("wallet", normalized.walletUserId);
    } else {
      params.delete("wallet");
    }

    if (normalized.startDate) {
      params.set("startDate", normalized.startDate);
    } else {
      params.delete("startDate");
    }

    if (normalized.endDate) {
      params.set("endDate", normalized.endDate);
    } else {
      params.delete("endDate");
    }

    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    if (userId) {
      window.localStorage.setItem(getSelectedWalletStorageKey(userId), normalized.walletUserId);
    }
    setFilters(normalized);
    setAppliedFilters(normalized);
  }, [allowGroup, userId, walletKey]);

  return { filters, appliedFilters, setFilters, commitFilters };
}
