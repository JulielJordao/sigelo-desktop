// utils/slices.ts
//
// Fatias da projeção (Display Slices): a saída de projeção dividida em regiões, cada uma com o
// próprio conteúdo ao mesmo tempo — útil em painéis de LED com formatos diferentes do 16:9.
// Posição e tamanho em % da saída (0–100), para valer em qualquer resolução.

export type SliceType = 'main' | 'media' | 'text';
export type SliceFit = 'cover' | 'contain' | 'fill';

export interface SliceMedia {
  url: string;
  /** Caminho no disco (a url é recriada a partir dele na projeção) */
  path?: string;
  name: string;
  isVideo: boolean;
}

export interface SliceText {
  content: string;
  fontFamily: string;
  /** Tamanho da letra em % da altura da fatia */
  fontSize: number;
  color: string;
  bgColor: string;
  align: 'left' | 'center' | 'right';
  bold: boolean;
}

export interface SliceItem {
  id: string;
  name: string;
  type: SliceType;
  x: number;
  y: number;
  w: number;
  h: number;
  media?: SliceMedia | null;
  fit?: SliceFit;
  text?: SliceText;
}

export interface SlicesConfig {
  enabled: boolean;
  items: SliceItem[];
}

export const defaultSlices = (): SlicesConfig => ({ enabled: false, items: [] });

const uid = () => `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export const defaultText = (): SliceText => ({
  content: 'Bem-vindos',
  fontFamily: 'Inter',
  fontSize: 30,
  color: '#FFFFFF',
  bgColor: '#000000',
  align: 'center',
  bold: true,
});

export const SLICE_LABEL: Record<SliceType, string> = {
  main: 'Projeção principal',
  media: 'Mídia fixa',
  text: 'Texto fixo',
};

export const SLICE_COLOR: Record<SliceType, string> = {
  main: '#1E88E5',
  media: '#8E24AA',
  text: '#00897B',
};

export const newSlice = (type: SliceType, rect: { x: number; y: number; w: number; h: number }, name?: string): SliceItem => ({
  id: uid(),
  name: name || SLICE_LABEL[type],
  type,
  ...rect,
  media: null,
  fit: 'cover',
  text: type === 'text' ? defaultText() : undefined,
});

/** Modelos prontos. */
export const SLICE_TEMPLATES: { id: string; label: string; icon: string; build: () => SliceItem[] }[] = [
  {
    id: 'full', label: 'Tela inteira', icon: 'mdi-rectangle-outline',
    build: () => [newSlice('main', { x: 0, y: 0, w: 100, h: 100 })],
  },
  {
    id: 'two', label: '2 lado a lado', icon: 'mdi-view-split-vertical',
    build: () => [
      newSlice('main', { x: 0, y: 0, w: 50, h: 100 }, 'Esquerda'),
      newSlice('main', { x: 50, y: 0, w: 50, h: 100 }, 'Direita'),
    ],
  },
  {
    id: 'three', label: '3 lado a lado', icon: 'mdi-view-column-outline',
    build: () => [
      newSlice('main', { x: 0, y: 0, w: 33.34, h: 100 }, 'Esquerda'),
      newSlice('main', { x: 33.34, y: 0, w: 33.33, h: 100 }, 'Centro'),
      newSlice('main', { x: 66.67, y: 0, w: 33.33, h: 100 }, 'Direita'),
    ],
  },
  {
    id: 'center', label: 'Centro + laterais', icon: 'mdi-view-week-outline',
    build: () => [
      newSlice('media', { x: 0, y: 0, w: 25, h: 100 }, 'Lateral esquerda'),
      newSlice('main', { x: 25, y: 0, w: 50, h: 100 }, 'Centro'),
      newSlice('media', { x: 75, y: 0, w: 25, h: 100 }, 'Lateral direita'),
    ],
  },
  {
    id: 'lower', label: 'Faixa inferior', icon: 'mdi-page-layout-footer',
    build: () => [
      newSlice('main', { x: 0, y: 0, w: 100, h: 80 }, 'Principal'),
      newSlice('text', { x: 0, y: 80, w: 100, h: 20 }, 'Faixa'),
    ],
  },
];

/** Fatias válidas (com tamanho) e dentro da saída. */
export const cleanSlices = (items: SliceItem[] | undefined | null): SliceItem[] =>
  (Array.isArray(items) ? items : []).filter((s) => s && s.w > 0.5 && s.h > 0.5);

export const slicesActive = (cfg?: SlicesConfig | null) =>
  !!cfg?.enabled && cleanSlices(cfg.items).length > 0;

/**
 * Proporção (largura/altura) do conteúdo principal: a da 1ª fatia de projeção principal, quando as
 * fatias estão ligadas; senão a da saída. Usada na prévia do editor para o texto cair no lugar certo.
 */
export const mainContentRatio = (screenRatio: number, cfg?: SlicesConfig | null) => {
  if (!slicesActive(cfg)) return screenRatio;
  const main = cleanSlices(cfg!.items).find((s) => s.type === 'main');
  if (!main) return screenRatio;
  return screenRatio * (main.w / main.h);
};
