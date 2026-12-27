// Troca para o Sigelo Presenter, o programa que substitui este (src-tauri/src/presenter).
import { Channel, invoke } from '@tauri-apps/api/core';

export interface PresenterOffer {
  version: string;
  /** Em bytes. */
  size: number;
  /** Já está neste computador: é só abrir. */
  installed: boolean;
}

export type SwitchProgress =
  | { step: 'downloading'; received: number; total: number }
  | { step: 'installing' }
  | { step: 'opening' };

/** `VITE_SIMULATE_SWITCH=true` mostra o aviso e anda a barra sem instalar nada. */
const SIMULATE = import.meta.env.VITE_SIMULATE_SWITCH === 'true';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `null` = ainda não há versão do Presenter pronta para a troca. */
export async function findPresenter(): Promise<PresenterOffer | null> {
  if (SIMULATE) return { version: '0.10.1', size: 48 * 1024 * 1024, installed: false };
  return invoke<PresenterOffer | null>('presenter_offer');
}

/** No fim, este app fecha sozinho. */
export async function switchToPresenter(onProgress: (progress: SwitchProgress) => void): Promise<void> {
  if (SIMULATE) {
    const total = 48 * 1024 * 1024;
    for (let i = 1; i <= 30; i++) {
      await wait(100);
      onProgress({ step: 'downloading', received: (total * i) / 30, total });
    }
    onProgress({ step: 'installing' });
    await wait(1200);
    onProgress({ step: 'opening' });
    await wait(1200);
    throw new Error('Simulação: nada foi instalado.');
  }
  const channel = new Channel<SwitchProgress>();
  channel.onmessage = onProgress;
  await invoke('presenter_switch', { shortcuts: customShortcuts(), onProgress: channel });
}

/** Os atalhos trocados pela pessoa ficam no localStorage: o Presenter não tem como lê-los sozinho. */
function customShortcuts(): Record<string, unknown> {
  try {
    const saved = JSON.parse(localStorage.getItem('sigelo.shortcuts') || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}
