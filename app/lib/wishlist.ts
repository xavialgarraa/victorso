import {useSyncExternalStore} from 'react';

/**
 * Lista de deseos guardada solo en el navegador (localStorage) — sin
 * cuenta ni servidor por detrás. Más sencilla que sincronizarla con el
 * cliente de Shopify, y cubre el caso principal: "quiero guardar esto
 * para verlo luego" sin tener que iniciar sesión. No sincroniza entre
 * dispositivos; si en el futuro hace falta, se puede mezclar con un
 * metafield del cliente al iniciar sesión sin tocar esta API.
 */
const STORAGE_KEY = 'vs_wishlist';
const CHANGE_EVENT = 'vs:wishlist-change';

function readRaw(): string {
  if (typeof window === 'undefined') return '[]';
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? '[]';
  } catch {
    // Privado/cuota llena/bloqueado por el navegador — se comporta como lista vacía.
    return '[]';
  }
}

function parseHandles(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    return [];
  }
}

function writeHandles(handles: string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(handles));
  } catch {
    // Igual que arriba: si no se puede guardar, el toggle no persiste, pero no rompe nada.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback);
  // "storage" avisa de cambios hechos en OTRA pestaña (localStorage no
  // dispara ese evento en la misma pestaña que escribió, por eso hace
  // falta también el CHANGE_EVENT de arriba).
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getServerSnapshot(): string {
  return '[]';
}

/** Handles de los productos guardados — se re-renderiza solo cuando
 * cambian de verdad (toggle en esta pestaña, o en otra). */
export function useWishlistHandles(): string[] {
  const raw = useSyncExternalStore(subscribe, readRaw, getServerSnapshot);
  return parseHandles(raw);
}

export function toggleWishlist(handle: string): void {
  const current = parseHandles(readRaw());
  const next = current.includes(handle)
    ? current.filter((h) => h !== handle)
    : [...current, handle];
  writeHandles(next);
}
