// src/stores/favoriteStore.ts
//
// Músicas favoritas da conta (as mesmas do site e dos apps: GET settings/favorites).
// Aqui só mostra o indicador (estrela); marcar/desmarcar continua no site e nos apps.
// A última lista fica guardada por conta para aparecer também sem internet.
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { api } from '../routes/index';
import { useUserStore } from './userStore';
import { useConnectionStore } from './statusConnectionStore';

const cacheKey = (userId: string) => `sigelo:favoritos:${userId}`;
const MIN_INTERVAL = 60 * 1000; // não consulta o servidor mais de uma vez por minuto

export const useFavoriteStore = defineStore('favorites', () => {
  const list = ref<string[]>([]);
  const ids = computed(() => new Set(list.value));
  let loadedFor = '';
  let lastFetch = 0;
  let loading: Promise<void> | null = null;

  const readCache = (userId: string): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(cacheKey(userId)) || '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  /** Carrega da conta (com internet) ou da última lista guardada. `force` ignora o intervalo mínimo. */
  const load = (force = false): Promise<void> => {
    const userStore = useUserStore();
    const userId = userStore.isGuest ? '' : (userStore.userId || '');
    if (!userId) {
      list.value = [];
      loadedFor = '';
      return Promise.resolve();
    }
    if (loadedFor !== userId) {
      list.value = readCache(userId);
      loadedFor = userId;
      lastFetch = 0;
    }
    if (!useConnectionStore().isNetworkConnected) return Promise.resolve();
    if (!force && Date.now() - lastFetch < MIN_INTERVAL) return Promise.resolve();
    if (loading) return loading;
    loading = (async () => {
      try {
        const r: any = await api.settings().favorites();
        if (Array.isArray(r?.response) && loadedFor === userId) {
          list.value = r.response.filter((x: unknown) => typeof x === 'string');
          lastFetch = Date.now();
          try { localStorage.setItem(cacheKey(userId), JSON.stringify(list.value)); } catch { /* sem espaço */ }
        }
      } catch {
        /* sem internet ou servidor fora do ar: fica a lista guardada */
      }
    })().finally(() => { loading = null; });
    return loading;
  };

  const isFavorite = (songId?: string | null) => !!songId && ids.value.has(songId);

  return { list, ids, load, isFavorite };
});
