import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { setLocalDataChangeListener } from './local/engine';

export type TabKey = 'home' | 'compare' | 'add';
export type Route =
  | { name: 'tabs'; tab: TabKey }
  | { name: 'product'; id: number; role?: string }
  | { name: 'detail'; id: number }
  | { name: 'edit'; id: number }
  | { name: 'add' }
  | {
      name: 'addToProduct';
      productId: number;
      kind: 'phone' | 'gold' | 'general';
      role: string;
      productName: string;
    };

interface StoreCtx {
  route: Route;
  navigate: (r: Route) => void;
  goBack: () => void;
  setTab: (t: TabKey) => void;
  compareIds: number[];
  toggleCompare: (id: number) => void;
  setCompareIds: (ids: number[]) => void;
  dataVersion: number;
  bumpDataVersion: () => void;
}

const Ctx = createContext<StoreCtx | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = useState<Route[]>([{ name: 'tabs', tab: 'home' }]);
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const bumpDataVersion = useCallback(() => setDataVersion((v) => v + 1), []);

  useEffect(() => {
    setLocalDataChangeListener(() => setDataVersion((v) => v + 1));
    return () => setLocalDataChangeListener(null);
  }, []);

  const navigate = useCallback((r: Route) => setStack((s) => [...s, r]), []);
  const goBack = useCallback(() => {
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);
  const setTab = useCallback((t: TabKey) => setStack([{ name: 'tabs', tab: t }]), []);
  const toggleCompare = useCallback((id: number) => {
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const route = stack[stack.length - 1];

  return (
    <Ctx.Provider
      value={{
        route,
        navigate,
        goBack,
        setTab,
        compareIds,
        toggleCompare,
        setCompareIds,
        dataVersion,
        bumpDataVersion,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useStore() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}
