import { defineStore } from 'pinia';
import { ref, toRaw } from 'vue';
import { load } from '@tauri-apps/plugin-store';
import type { Store } from '@tauri-apps/plugin-store';
import CryptoJS from 'crypto-js';

/**
 * Personalização LOCAL do texto (letra) de músicas que vêm da nuvem.
 * - Nada é enviado para a API: a letra da nuvem continua igual para todos.
 * - Salvo criptografado (mesmo esquema do cache de músicas), por id da música.
 */
export interface LyricOverride {
    songId: string;
    songName: string;
    lyric: string;       // texto personalizado
    baseLyric: string;   // texto da nuvem no momento da personalização
    updatedAt: string;
}

const FILE = 'lyricOverrides.bin';
const KEY = 'secureData';

export const useLyricOverrideStore = defineStore('lyricOverride', () => {
    const ENCRYPTION_KEY = import.meta.env.VITE_SIGELO_DECRYPT_KEY || 'fallback-key-para-dev';

    let store: Store | null = null;
    let loadingPromise: Promise<void> | null = null;
    const overrides = ref<Record<string, LyricOverride>>({});
    const isLoaded = ref(false);

    const ensureStore = async () => {
        if (store) return store;
        store = await load(FILE, { autoSave: false, defaults: {} });
        return store;
    };

    const loadData = async () => {
        if (loadingPromise) return loadingPromise;
        loadingPromise = (async () => {
            try {
                const s = await ensureStore();
                const encrypted = await s.get<string>(KEY);
                if (encrypted) {
                    const str = CryptoJS.AES.decrypt(encrypted, ENCRYPTION_KEY).toString(CryptoJS.enc.Utf8);
                    if (str) {
                        const parsed = JSON.parse(str);
                        if (parsed && typeof parsed === 'object') overrides.value = parsed;
                    }
                }
            } catch (error) {
                console.error('Erro ao carregar letras personalizadas:', error);
            } finally {
                isLoaded.value = true;
            }
        })();
        return loadingPromise;
    };

    const persist = async () => {
        try {
            const s = await ensureStore();
            const json = JSON.stringify(toRaw(overrides.value));
            await s.set(KEY, CryptoJS.AES.encrypt(json, ENCRYPTION_KEY).toString());
            await s.save();
        } catch (error) {
            console.error('Erro ao salvar letras personalizadas:', error);
        }
    };

    const get = (songId?: string | null) => (songId ? overrides.value[songId] ?? null : null);
    const has = (songId?: string | null) => !!get(songId);

    const set = async (songId: string, data: Omit<LyricOverride, 'songId' | 'updatedAt'>) => {
        overrides.value = {
            ...overrides.value,
            [songId]: { ...data, songId, updatedAt: new Date().toISOString() },
        };
        await persist();
    };

    const remove = async (songId: string) => {
        if (!overrides.value[songId]) return;
        const next = { ...overrides.value };
        delete next[songId];
        overrides.value = next;
        await persist();
    };

    return { overrides, isLoaded, loadData, get, has, set, remove };
});
