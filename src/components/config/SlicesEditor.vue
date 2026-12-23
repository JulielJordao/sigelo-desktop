<script setup lang="ts">
// Editor das Fatias da projeção (Display Slices): modelos prontos + fatias livres que se arrastam
// e redimensionam sobre uma miniatura da saída. Trabalha numa cópia e só devolve ao clicar Aplicar.
import { ref, computed, watch } from 'vue';
import { convertFileSrc } from '@tauri-apps/api/core';
import MediaPickerModal from '../media/MediaPickerModal.vue';
import FontSelector from '../utils/FontSelector.vue';
import {
  SLICE_TEMPLATES, SLICE_LABEL, SLICE_COLOR, newSlice, defaultText, cleanSlices,
  type SlicesConfig, type SliceItem, type SliceType,
} from '../../utils/slices';

const props = defineProps<{
  modelValue: boolean;
  slices: SlicesConfig;
  ratio: number;
  outputWidth?: number;
  outputHeight?: number;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void;
  (e: 'apply', v: SlicesConfig): void;
}>();

const isOpen = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

const draft = ref<SlicesConfig>({ enabled: false, items: [] });
const selectedId = ref<string | null>(null);
const showMediaPicker = ref(false);

watch(() => props.modelValue, (open) => {
  if (!open) return;
  draft.value = JSON.parse(JSON.stringify(props.slices || { enabled: false, items: [] }));
  if (!Array.isArray(draft.value.items)) draft.value.items = [];
  // Primeira configuração: já começa ligada, com a tela inteira como ponto de partida
  if (!draft.value.items.length) {
    draft.value.items = SLICE_TEMPLATES[0].build();
    draft.value.enabled = true;
  }
  selectedId.value = draft.value.items[0]?.id ?? null;
}, { immediate: true });

const selected = computed(() => draft.value.items.find((s) => s.id === selectedId.value) || null);

const typeOptions = (Object.keys(SLICE_LABEL) as SliceType[]).map((value) => ({ value, title: SLICE_LABEL[value] }));
const fitOptions = [
  { value: 'cover', title: 'Preencher (corta as sobras)' },
  { value: 'contain', title: 'Caber inteira (com faixas)' },
  { value: 'fill', title: 'Esticar' },
];

const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

const applyTemplate = (id: string) => {
  const t = SLICE_TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  draft.value.items = t.build();
  selectedId.value = draft.value.items[0]?.id ?? null;
};

const addSlice = (type: SliceType) => {
  const n = draft.value.items.length;
  const off = (n % 5) * 4;
  const s = newSlice(type, { x: 10 + off, y: 10 + off, w: 40, h: 40 });
  draft.value.items.push(s);
  selectedId.value = s.id;
};

const duplicateSelected = () => {
  const s = selected.value;
  if (!s) return;
  const copy: SliceItem = JSON.parse(JSON.stringify(s));
  copy.id = newSlice(s.type, s).id;
  copy.name = `${s.name} (cópia)`;
  copy.x = clamp(s.x + 3, 0, 100 - s.w);
  copy.y = clamp(s.y + 3, 0, 100 - s.h);
  draft.value.items.push(copy);
  selectedId.value = copy.id;
};

const removeSelected = () => {
  const i = draft.value.items.findIndex((s) => s.id === selectedId.value);
  if (i < 0) return;
  draft.value.items.splice(i, 1);
  selectedId.value = draft.value.items[Math.min(i, draft.value.items.length - 1)]?.id ?? null;
};

const moveLayer = (dir: 1 | -1) => {
  const items = draft.value.items;
  const i = items.findIndex((s) => s.id === selectedId.value);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
};

const onTypeChange = (s: SliceItem) => {
  if (s.type === 'text' && !s.text) s.text = defaultText();
  // Nome padrão acompanha o tipo; nome dado pelo usuário fica
  if (!s.name || Object.values(SLICE_LABEL).includes(s.name)) s.name = SLICE_LABEL[s.type];
};

// ── Arrastar / redimensionar ───────────────────────────────────────────────
const canvasRef = ref<HTMLElement | null>(null);
type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
let drag: { id: string; handle: Handle; sx: number; sy: number; start: { x: number; y: number; w: number; h: number } } | null = null;
const snapOn = ref(true);
const MIN = 3;

const snapValue = (v: number, others: number[]) => {
  if (!snapOn.value) return r2(v);
  for (const o of others) if (Math.abs(v - o) <= 1.2) return o;
  return Math.round(v * 2) / 2; // passos de 0,5%
};

const edgesX = (skip: string) => [0, 50, 100, ...draft.value.items.filter((s) => s.id !== skip).flatMap((s) => [s.x, s.x + s.w])];
const edgesY = (skip: string) => [0, 50, 100, ...draft.value.items.filter((s) => s.id !== skip).flatMap((s) => [s.y, s.y + s.h])];

const startDrag = (e: PointerEvent, s: SliceItem, handle: Handle) => {
  e.preventDefault();
  e.stopPropagation();
  selectedId.value = s.id;
  drag = { id: s.id, handle, sx: e.clientX, sy: e.clientY, start: { x: s.x, y: s.y, w: s.w, h: s.h } };
  window.addEventListener('pointermove', onDrag);
  window.addEventListener('pointerup', endDrag, { once: true });
};

const onDrag = (e: PointerEvent) => {
  if (!drag || !canvasRef.value) return;
  const s = draft.value.items.find((x) => x.id === drag!.id);
  if (!s) return;
  const rect = canvasRef.value.getBoundingClientRect();
  const dx = ((e.clientX - drag.sx) / rect.width) * 100;
  const dy = ((e.clientY - drag.sy) / rect.height) * 100;
  const st = drag.start;
  const h = drag.handle;
  const ex = edgesX(s.id), ey = edgesY(s.id);

  if (h === 'move') {
    let nx = clamp(st.x + dx, 0, 100 - st.w);
    let ny = clamp(st.y + dy, 0, 100 - st.h);
    // encosta pela borda esquerda/topo ou pela direita/base, o que estiver mais perto
    const sxL = snapValue(nx, ex), sxR = snapValue(nx + st.w, ex) - st.w;
    nx = Math.abs(sxL - nx) <= Math.abs(sxR - nx) ? sxL : sxR;
    const syT = snapValue(ny, ey), syB = snapValue(ny + st.h, ey) - st.h;
    ny = Math.abs(syT - ny) <= Math.abs(syB - ny) ? syT : syB;
    s.x = r2(clamp(nx, 0, 100 - st.w));
    s.y = r2(clamp(ny, 0, 100 - st.h));
    return;
  }
  let x1 = st.x, y1 = st.y, x2 = st.x + st.w, y2 = st.y + st.h;
  if (h.includes('w')) x1 = clamp(snapValue(st.x + dx, ex), 0, x2 - MIN);
  if (h.includes('e')) x2 = clamp(snapValue(st.x + st.w + dx, ex), x1 + MIN, 100);
  if (h.includes('n')) y1 = clamp(snapValue(st.y + dy, ey), 0, y2 - MIN);
  if (h.includes('s')) y2 = clamp(snapValue(st.y + st.h + dy, ey), y1 + MIN, 100);
  s.x = r2(x1); s.y = r2(y1); s.w = r2(x2 - x1); s.h = r2(y2 - y1);
};

const endDrag = () => {
  drag = null;
  window.removeEventListener('pointermove', onDrag);
};

const nudge = (e: KeyboardEvent) => {
  const s = selected.value;
  if (!s) return;
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const step = e.shiftKey ? 5 : 0.5;
  const map: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (map[e.key]) {
    e.preventDefault();
    s.x = r2(clamp(s.x + map[e.key][0], 0, 100 - s.w));
    s.y = r2(clamp(s.y + map[e.key][1], 0, 100 - s.h));
  } else if (e.key === 'Delete') {
    removeSelected();
  }
};

// ── Campos numéricos ──────────────────────────────────────────────────────
const setNum = (s: SliceItem, key: 'x' | 'y' | 'w' | 'h', raw: any) => {
  const v = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(v)) return;
  if (key === 'x') s.x = r2(clamp(v, 0, 100 - s.w));
  if (key === 'y') s.y = r2(clamp(v, 0, 100 - s.h));
  if (key === 'w') s.w = r2(clamp(v, MIN, 100 - s.x));
  if (key === 'h') s.h = r2(clamp(v, MIN, 100 - s.y));
};

const pixels = (s: SliceItem) => {
  const W = props.outputWidth || 1920, H = props.outputHeight || 1080;
  return `${Math.round((s.w / 100) * W)} × ${Math.round((s.h / 100) * H)} px`;
};

// ── Mídia ─────────────────────────────────────────────────────────────────
const onPickMedia = (m: any) => {
  const s = selected.value;
  if (!s || !m) return;
  s.media = { url: m.url, path: m.path, name: m.name, isVideo: !!m.isVideo };
};

const mediaThumb = (s: SliceItem) => {
  if (!s.media) return '';
  if (s.media.path) { try { return convertFileSrc(s.media.path); } catch { /* usa a url */ } }
  return s.media.url;
};

const canvasStyle = computed(() => {
  const r = props.ratio || 16 / 9;
  // Altura da miniatura cabe na janela mesmo em telas baixas (notebook com escala 150%)
  return { aspectRatio: String(r), width: `min(100%, calc(max(190px, min(100vh - 360px, 560px)) * ${r}))` };
});

const coverage = computed(() => {
  // Aviso simples: fatias de projeção principal em proporções muito diferentes entre si
  const mains = cleanSlices(draft.value.items).filter((s) => s.type === 'main');
  if (mains.length < 2) return '';
  const rs = mains.map((s) => (s.w / s.h) * (props.ratio || 16 / 9));
  const max = Math.max(...rs), min = Math.min(...rs);
  return max / min > 1.25
    ? 'As fatias de projeção principal têm formatos diferentes: o texto se ajusta a cada uma, mas os temas foram pensados para o formato da primeira.'
    : '';
});

const apply = () => {
  const out: SlicesConfig = JSON.parse(JSON.stringify(draft.value));
  out.items = cleanSlices(out.items);
  emit('apply', out);
  isOpen.value = false;
};
</script>

<template>
  <v-dialog v-model="isOpen" max-width="1180" scrollable>
    <v-card rounded="lg" class="slices-editor" @keydown="nudge" tabindex="0">
      <v-toolbar color="primary" density="compact">
        <v-icon class="ml-4 mr-2">mdi-view-dashboard-variant-outline</v-icon>
        <v-toolbar-title class="text-subtitle-1 font-weight-bold">Fatias da projeção</v-toolbar-title>
        <v-switch v-model="draft.enabled" color="white" hide-details inset density="compact" class="flex-grow-0 mr-2"
          :label="draft.enabled ? 'Ativadas' : 'Desativadas'" />
        <v-btn icon="mdi-close" variant="text" @click="isOpen = false" />
      </v-toolbar>

      <v-card-text class="pa-4">
        <p class="text-body-2 text-medium-emphasis mb-2">
          Cada fatia mostra a projeção principal (pode repetir em várias), uma mídia fixa ou um texto fixo.
        </p>

        <div class="d-flex flex-wrap align-center ga-2 mb-3">
          <span class="text-caption font-weight-bold text-medium-emphasis mr-1">Modelos:</span>
          <v-btn v-for="t in SLICE_TEMPLATES" :key="t.id" size="small" variant="tonal" :prepend-icon="t.icon"
            @click="applyTemplate(t.id)">{{ t.label }}</v-btn>
        </div>

        <div class="slices-body">
          <!-- Miniatura da saída -->
          <div class="slices-left">
            <div class="d-flex flex-wrap align-center ga-2 mb-2">
              <v-menu>
                <template #activator="{ props: mp }">
                  <v-btn v-bind="mp" size="small" color="primary" prepend-icon="mdi-plus">Adicionar fatia</v-btn>
                </template>
                <v-list density="compact">
                  <v-list-item v-for="o in typeOptions" :key="o.value" @click="addSlice(o.value)">
                    <template #prepend><v-icon :color="SLICE_COLOR[o.value]">mdi-square-rounded</v-icon></template>
                    <v-list-item-title>{{ o.title }}</v-list-item-title>
                  </v-list-item>
                </v-list>
              </v-menu>
              <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" :disabled="!selected"
                @click="duplicateSelected">Duplicar</v-btn>
              <v-btn size="small" variant="text" prepend-icon="mdi-arrange-bring-forward" :disabled="!selected"
                @click="moveLayer(1)">Frente</v-btn>
              <v-btn size="small" variant="text" prepend-icon="mdi-arrange-send-backward" :disabled="!selected"
                @click="moveLayer(-1)">Trás</v-btn>
              <v-btn size="small" variant="text" color="error" prepend-icon="mdi-delete-outline" :disabled="!selected"
                @click="removeSelected">Remover</v-btn>
              <v-spacer />
              <v-checkbox v-model="snapOn" label="Imã" density="compact" hide-details class="flex-grow-0" />
            </div>

            <div ref="canvasRef" class="slices-canvas" :class="{ 'is-off': !draft.enabled }" :style="canvasStyle"
              @pointerdown.self="selectedId = null">
              <div class="canvas-grid"></div>
              <div v-for="(s, i) in draft.items" :key="s.id" class="slice-rect"
                :class="{ selected: s.id === selectedId }"
                :style="{ left: s.x + '%', top: s.y + '%', width: s.w + '%', height: s.h + '%', zIndex: i + 1, '--c': SLICE_COLOR[s.type] }"
                @pointerdown="startDrag($event, s, 'move')">
                <!-- prévia do conteúdo -->
                <img v-if="s.type === 'media' && s.media && !s.media.isVideo" :src="mediaThumb(s)" class="slice-thumb"
                  :style="{ objectFit: s.fit || 'cover' }" draggable="false" />
                <div v-else-if="s.type === 'text'" class="slice-text-prev" :style="{
                  background: s.text?.bgColor, color: s.text?.color, fontFamily: `'${s.text?.fontFamily}', sans-serif`,
                  fontSize: (s.text?.fontSize ?? 30) + 'cqh', fontWeight: s.text?.bold ? 'bold' : 'normal',
                  textAlign: s.text?.align || 'center',
                  justifyContent: s.text?.align === 'left' ? 'flex-start' : s.text?.align === 'right' ? 'flex-end' : 'center'
                }">{{ s.text?.content }}</div>

                <div class="slice-label">
                  <v-icon size="14">{{ s.type === 'main' ? 'mdi-presentation' : s.type === 'media' ? (s.media?.isVideo ? 'mdi-movie-open-outline' : 'mdi-image-outline') : 'mdi-format-text' }}</v-icon>
                  <span>{{ s.name }}</span>
                </div>

                <template v-if="s.id === selectedId">
                  <span v-for="h in (['n','s','e','w','ne','nw','se','sw'] as const)" :key="h" class="handle" :class="`h-${h}`"
                    @pointerdown="startDrag($event, s, h)"></span>
                </template>
              </div>
              <div v-if="!draft.items.length" class="canvas-empty">Escolha um modelo ou adicione uma fatia</div>
            </div>
            <p class="text-caption text-medium-emphasis mt-2 mb-0">
              Arraste para mover, puxe as bordas para redimensionar. Setas movem 0,5% (Shift: 5%). Delete remove.
            </p>
            <v-alert v-if="coverage" type="info" variant="tonal" density="compact" class="mt-2 text-caption">{{ coverage }}</v-alert>
          </div>

          <!-- Propriedades -->
          <div class="slices-right">
            <template v-if="selected">
              <v-text-field v-model="selected.name" label="Nome da fatia" variant="outlined" density="compact"
                hide-details class="mb-3" />
              <v-select v-model="selected.type" :items="typeOptions" label="Conteúdo" variant="outlined"
                density="compact" hide-details class="mb-3" @update:model-value="onTypeChange(selected)" />

              <div class="d-flex ga-2 mb-1">
                <v-text-field :model-value="selected.x" label="X %" type="number" variant="outlined" density="compact"
                  hide-details @update:model-value="setNum(selected, 'x', $event)" />
                <v-text-field :model-value="selected.y" label="Y %" type="number" variant="outlined" density="compact"
                  hide-details @update:model-value="setNum(selected, 'y', $event)" />
              </div>
              <div class="d-flex ga-2 mb-1">
                <v-text-field :model-value="selected.w" label="Largura %" type="number" variant="outlined"
                  density="compact" hide-details @update:model-value="setNum(selected, 'w', $event)" />
                <v-text-field :model-value="selected.h" label="Altura %" type="number" variant="outlined"
                  density="compact" hide-details @update:model-value="setNum(selected, 'h', $event)" />
              </div>
              <p class="text-caption text-medium-emphasis mb-3">Na saída: {{ pixels(selected) }}</p>

              <template v-if="selected.type === 'main'">
                <v-alert type="info" variant="tonal" density="compact" class="text-caption">
                  Mostra o que estiver sendo projetado (letras, Bíblia, mídia, PDF…), ajustado ao tamanho da fatia.
                  O som de vídeos sai só da primeira fatia de projeção principal.
                </v-alert>
              </template>

              <template v-else-if="selected.type === 'media'">
                <div class="media-box mb-3">
                  <template v-if="selected.media">
                    <img v-if="!selected.media.isVideo" :src="mediaThumb(selected)" class="media-box-img" />
                    <v-icon v-else size="36" color="medium-emphasis">mdi-movie-open-outline</v-icon>
                    <div class="text-caption text-truncate mt-1">{{ selected.media.name }}</div>
                  </template>
                  <div v-else class="text-caption text-medium-emphasis">Nenhuma mídia escolhida</div>
                </div>
                <div class="d-flex ga-2 mb-3">
                  <v-btn size="small" color="primary" variant="tonal" prepend-icon="mdi-image-search-outline"
                    class="flex-grow-1" @click="showMediaPicker = true">{{ selected.media ? 'Trocar mídia' : 'Escolher mídia' }}</v-btn>
                  <v-btn v-if="selected.media" size="small" variant="text" icon="mdi-close"
                    @click="selected.media = null" />
                </div>
                <v-select v-model="selected.fit" :items="fitOptions" label="Ajuste" variant="outlined"
                  density="compact" hide-details />
                <p class="text-caption text-medium-emphasis mt-2 mb-0">Vídeos tocam em loop e sem som.</p>
              </template>

              <template v-else-if="selected.text">
                <v-textarea v-model="selected.text.content" label="Texto" variant="outlined" density="compact"
                  rows="2" auto-grow hide-details class="mb-3" />
                <FontSelector v-model="selected.text.fontFamily" class="mb-3" />
                <div class="text-caption font-weight-bold mb-1">Tamanho ({{ selected.text.fontSize }}% da altura)</div>
                <v-slider v-model="selected.text.fontSize" min="5" max="90" step="1" color="primary" hide-details
                  class="mb-2" />
                <div class="d-flex align-center ga-4 mb-3">
                  <label class="color-field">
                    <input v-model="selected.text.color" type="color" />
                    <span class="text-caption">Texto</span>
                  </label>
                  <label class="color-field">
                    <input v-model="selected.text.bgColor" type="color" />
                    <span class="text-caption">Fundo</span>
                  </label>
                </div>
                <div class="d-flex align-center ga-2">
                  <v-btn-toggle v-model="selected.text.align" density="compact" variant="outlined" mandatory divided>
                    <v-btn value="left" icon="mdi-format-align-left" size="small" />
                    <v-btn value="center" icon="mdi-format-align-center" size="small" />
                    <v-btn value="right" icon="mdi-format-align-right" size="small" />
                  </v-btn-toggle>
                  <v-btn :variant="selected.text.bold ? 'flat' : 'outlined'" :color="selected.text.bold ? 'primary' : undefined"
                    icon="mdi-format-bold" size="small" @click="selected.text.bold = !selected.text.bold" />
                </div>
              </template>
            </template>
            <div v-else class="text-body-2 text-medium-emphasis pa-4 text-center">
              Clique numa fatia para editar.
            </div>
          </div>
        </div>
      </v-card-text>

      <v-divider />
      <v-card-actions class="pa-3">
        <span class="text-caption text-medium-emphasis ml-2">{{ draft.items.length }} fatia(s)</span>
        <v-spacer />
        <v-btn variant="text" @click="isOpen = false">Cancelar</v-btn>
        <v-btn color="primary" variant="flat" prepend-icon="mdi-check" @click="apply">Aplicar</v-btn>
      </v-card-actions>
    </v-card>

    <MediaPickerModal v-model="showMediaPicker" :replacing="!!selected?.media" @select="onPickMedia" />
  </v-dialog>
</template>

<style scoped>
.slices-editor:focus { outline: none; }

.slices-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(260px, 28%, 340px);
  gap: 16px;
  align-items: start;
}

.slices-canvas {
  position: relative;
  margin: 0 auto;
  background: #0d0d10;
  border-radius: 6px;
  overflow: hidden;
  user-select: none;
  touch-action: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

.slices-canvas.is-off { opacity: 0.6; }

.canvas-grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
  background-size: 10% 10%;
}

.canvas-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.5);
  font-size: 0.85rem;
}

.slice-rect {
  position: absolute;
  box-sizing: border-box;
  background: color-mix(in srgb, var(--c) 28%, transparent);
  border: 2px solid color-mix(in srgb, var(--c) 80%, white 0%);
  cursor: move;
  container-type: size;
  overflow: hidden;
}

.slice-rect.selected {
  border-color: #fff;
  box-shadow: 0 0 0 2px var(--c), 0 4px 18px rgba(0, 0, 0, 0.5);
  overflow: visible;
}

.slice-thumb {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  opacity: 0.85;
}

.slice-text-prev {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  padding: 0 4cqw;
  white-space: pre-wrap;
  line-height: 1.15;
  overflow: hidden;
  pointer-events: none;
}

.slice-label {
  position: absolute;
  left: 4px;
  top: 4px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100% - 8px);
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.handle {
  position: absolute;
  width: 12px;
  height: 12px;
  background: #fff;
  border: 2px solid var(--c);
  border-radius: 3px;
  z-index: 5;
}

.h-n { top: -7px; left: calc(50% - 6px); cursor: ns-resize; }
.h-s { bottom: -7px; left: calc(50% - 6px); cursor: ns-resize; }
.h-e { right: -7px; top: calc(50% - 6px); cursor: ew-resize; }
.h-w { left: -7px; top: calc(50% - 6px); cursor: ew-resize; }
.h-ne { right: -7px; top: -7px; cursor: nesw-resize; }
.h-sw { left: -7px; bottom: -7px; cursor: nesw-resize; }
.h-nw { left: -7px; top: -7px; cursor: nwse-resize; }
.h-se { right: -7px; bottom: -7px; cursor: nwse-resize; }

.slices-right {
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
  padding: 12px;
  max-height: min(64vh, 620px);
  overflow-y: auto;
}

.media-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 90px;
  padding: 8px;
  border-radius: 6px;
  background: rgba(var(--v-theme-on-surface), 0.05);
}

.media-box-img {
  max-width: 100%;
  max-height: 110px;
  border-radius: 4px;
  object-fit: contain;
}

.color-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.color-field input[type="color"] {
  width: 34px;
  height: 28px;
  padding: 0;
  border: 1px solid rgba(var(--v-border-color), 0.4);
  border-radius: 6px;
  background: none;
  cursor: pointer;
}

@media (max-width: 900px) {
  .slices-body { grid-template-columns: 1fr; }
}
</style>
