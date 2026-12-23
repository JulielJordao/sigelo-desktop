<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { usePresentationStore } from '../../stores/usePresentationStore';
import type { TagThemeRule } from '../../stores/usePresentationStore';
import { useMusicPresentationStore } from '../../stores/presentationStore';
import { useSongCacheStore } from '../../stores/songCacheStore';
import { useLocalGroupStore } from '../../stores/localGroupStore';
import { SONG_TAGS, normalizeTag } from '../../utils/songTags';
import { useConfigStore } from '../../stores/useConfigStore';
import SlidePreview from '../preview/SlidePreview.vue';
import ModalSelectPreset from './modalSelectPreset.vue';

// Regras "tag → tema": a música com a tag abre automaticamente no tema.
// Salvo só neste computador, junto com os temas.
const model = defineModel<boolean>({ default: false });
const emit = defineEmits<{ (e: 'saved'): void }>();

const presentationStore = usePresentationStore();
const songInfo = useMusicPresentationStore();
const songCacheStore = useSongCacheStore();
const localGroupStore = useLocalGroupStore();

const configStore = useConfigStore();
const rules = ref<TagThemeRule[]>([]);

// --- Pré-visualização do tema ---
const SAMPLE_TEXT = 'Santo, santo, santo\nDeus todo-poderoso\nDigno de louvor';
const presetById = (id?: string) => presentationStore.presets.find(p => p.id === id) ?? null;
// Usa o slide da música aberta (se houver) para ver o tema com o texto real
const previewText = computed(() => {
  const t = songInfo.currentSlide?.text;
  return t && songInfo.getCurrentSlideType !== 'titulo' ? t : SAMPLE_TEXT;
});
const previewStyle = (preset: any) => preset?.textStyles?.verso ?? preset?.textStyles?.geral;

// Galeria de temas (mesma da programação) para escolher o tema da regra
const pickerOpen = ref(false);
const pickerIndex = ref<number | null>(null);
const pickerSelectedId = computed(() =>
  pickerIndex.value !== null ? rules.value[pickerIndex.value]?.presetId ?? null : null
);
const openPicker = (i: number) => {
  pickerIndex.value = i;
  pickerOpen.value = true;
};
const onPickPreset = (id: string) => {
  if (pickerIndex.value !== null && rules.value[pickerIndex.value]) {
    rules.value[pickerIndex.value].presetId = id;
  }
  pickerIndex.value = null;
};

watch(model, (open) => {
  if (open) rules.value = presentationStore.tagThemeRules.map(r => ({ ...r }));
});

const presetItems = computed(() =>
  (presentationStore.presets || []).map(p => ({ title: p.name, value: p.id }))
);

// Lista oficial + tags que aparecem nas músicas (nuvem e locais)
const availableTags = computed(() => {
  const map = new Map<string, string>();
  const add = (tag?: string) => {
    const key = normalizeTag(tag ?? '');
    if (key && !map.has(key)) map.set(key, tag!.trim());
  };
  SONG_TAGS.forEach(add);
  songCacheStore.listSongGroups.forEach(g => g.songs?.forEach(s => s.tags?.forEach(add)));
  localGroupStore.groups.forEach(g => g.songs?.forEach(s => s.tags?.forEach(add)));
  return [...map.values()].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
});

const usedTags = computed(() => new Set(rules.value.map(r => normalizeTag(r.tag || ''))));
const isDuplicate = (index: number) => {
  const key = normalizeTag(rules.value[index]?.tag || '');
  return !!key && rules.value.findIndex(r => normalizeTag(r.tag || '') === key) !== index;
};

const activeSongTags = computed(() => songInfo.activeSongTags || []);
const matchedRuleIndex = computed(() => {
  const tags = new Set(activeSongTags.value.map(normalizeTag));
  return rules.value.findIndex(r => r.presetId && tags.has(normalizeTag(r.tag || '')));
});

const addRule = (tag = '') => {
  rules.value.push({ tag, presetId: presentationStore.currentPresetId || presetItems.value[0]?.value || '' });
};
const removeRule = (i: number) => rules.value.splice(i, 1);
const move = (i: number, dir: -1 | 1) => {
  const j = i + dir;
  if (j < 0 || j >= rules.value.length) return;
  const [item] = rules.value.splice(i, 1);
  rules.value.splice(j, 0, item);
};

const hasInvalid = computed(() =>
  rules.value.some((r, i) => !r.tag?.trim() || !r.presetId || isDuplicate(i))
);

const save = () => {
  presentationStore.setTagThemeRules(rules.value);
  model.value = false;
  emit('saved');
};
</script>

<template>
  <v-dialog v-model="model" max-width="820" scrollable>
    <v-card class="rounded-lg overflow-hidden">
      <div class="d-flex align-center justify-space-between px-5 py-2 bg-indigo-darken-1 text-white">
        <div class="d-flex align-center ga-3">
          <v-icon size="24">mdi-tag-multiple-outline</v-icon>
          <h2 class="text-subtitle-1 font-weight-bold">Temas por tag</h2>
        </div>
        <v-btn icon="mdi-close" variant="text" density="comfortable" color="white" @click="model = false" />
      </div>

      <v-card-text class="pa-5" style="max-height: 72vh;">
        <p class="text-body-2 mb-1">
          Quando a música tiver a tag da catalogação, ela abre automaticamente no tema escolhido.
          Se tiver mais de uma tag, vale a regra <strong>mais acima</strong> da lista.
        </p>
        <p class="text-caption text-medium-emphasis mb-4">
          O tema escolhido na programação e o tema fixado na música continuam valendo mais que a tag.
          Música sem regra volta ao tema que estava antes.
        </p>

        <v-alert v-if="presetItems.length === 0" type="info" variant="tonal" density="compact" class="mb-4">
          Crie um tema primeiro em <strong>Opções de salvamento › Salvar como novo tema</strong>.
        </v-alert>

        <div v-if="activeSongTags.length" class="d-flex align-center flex-wrap ga-2 mb-4 pa-3 rounded-lg border bg-surface-light">
          <span class="text-caption text-medium-emphasis mr-1">Tags da música aberta:</span>
          <v-chip v-for="tag in activeSongTags" :key="tag" size="small" variant="tonal"
            :color="usedTags.has(normalizeTag(tag)) ? 'primary' : undefined"
            :prepend-icon="usedTags.has(normalizeTag(tag)) ? 'mdi-check' : 'mdi-plus'"
            :disabled="usedTags.has(normalizeTag(tag)) || presetItems.length === 0"
            @click="addRule(tag)">
            {{ tag }}
          </v-chip>
        </div>

        <div v-if="rules.length === 0" class="text-center pa-6 rounded-lg border text-medium-emphasis">
          <v-icon size="36" class="mb-2">mdi-tag-off-outline</v-icon>
          <div class="text-body-2">Nenhuma regra ainda.</div>
          <div class="text-caption">Ex.: Santa Ceia → tema da Ceia · Adoração → tema de Adoração</div>
        </div>

        <div v-for="(rule, i) in rules" :key="i"
          class="d-flex align-center ga-2 mb-2 pa-2 rounded-lg border"
          :class="i === matchedRuleIndex ? 'border-primary' : ''">
          <span class="text-caption font-weight-bold text-medium-emphasis text-center" style="width: 22px">{{ i + 1 }}</span>

          <v-combobox v-model="rule.tag" :items="availableTags" label="Tag" density="compact"
            variant="outlined" hide-details="auto" prepend-inner-icon="mdi-tag-outline"
            :error-messages="isDuplicate(i) ? 'Tag repetida' : undefined" style="flex: 1 1 0; min-width: 0" />

          <v-icon size="18" class="text-medium-emphasis">mdi-arrow-right</v-icon>

          <!-- Tema: miniatura (amplia ao passar o mouse; clique abre a galeria) -->
          <div class="d-flex align-center ga-2" style="flex: 1 1 0; min-width: 0">
            <v-menu open-on-hover :open-delay="250" location="end" :close-on-content-click="false"
              :disabled="!presetById(rule.presetId)">
              <template v-slot:activator="{ props: hoverProps }">
                <div v-bind="hoverProps" class="theme-thumb rounded border" role="button" tabindex="0"
                  :aria-label="'Escolher tema da tag ' + (rule.tag || '')"
                  @click="openPicker(i)" @keydown.enter="openPicker(i)">
                  <SlidePreview v-if="presetById(rule.presetId)" :design="presetById(rule.presetId)!.design"
                    :textStyle="previewStyle(presetById(rule.presetId))" :text="previewText"
                    :screenRatio="configStore.contentRatio" :editable="false" :isFixedPreview="true"
                    :pauseVideo="true" style="border-radius: 0; pointer-events: none;" />
                  <div v-else class="theme-thumb-empty">
                    <v-icon size="20">mdi-palette-outline</v-icon>
                  </div>
                </div>
              </template>
              <v-card class="pa-2 theme-pop" width="380" elevation="8">
                <SlidePreview v-if="presetById(rule.presetId)" :design="presetById(rule.presetId)!.design"
                  :textStyle="previewStyle(presetById(rule.presetId))" :text="previewText"
                  :screenRatio="configStore.contentRatio" :editable="false" :isFixedPreview="true"
                  :pauseVideo="true" />
                <div class="text-caption font-weight-bold mt-2 px-1">{{ presetById(rule.presetId)?.name }}</div>
              </v-card>
            </v-menu>

            <div class="d-flex flex-column min-w-0">
              <span class="text-body-2 font-weight-medium text-truncate">
                {{ presetById(rule.presetId)?.name || (rule.presetId ? 'Tema removido' : 'Escolha um tema') }}
              </span>
              <v-btn size="x-small" variant="text" color="primary" class="px-0 justify-start"
                prepend-icon="mdi-palette-swatch-outline" @click="openPicker(i)">Trocar tema</v-btn>
            </div>
          </div>

          <div class="d-flex flex-column">
            <v-btn icon="mdi-chevron-up" size="x-small" variant="text" density="compact"
              :disabled="i === 0" aria-label="Subir prioridade" @click="move(i, -1)" />
            <v-btn icon="mdi-chevron-down" size="x-small" variant="text" density="compact"
              :disabled="i === rules.length - 1" aria-label="Descer prioridade" @click="move(i, 1)" />
          </div>
          <v-btn icon="mdi-delete-outline" size="small" variant="text" color="error"
            aria-label="Remover regra" @click="removeRule(i)" />
        </div>

        <div v-if="matchedRuleIndex >= 0" class="text-caption text-primary mt-1">
          <v-icon size="14">mdi-information-outline</v-icon>
          A música aberta usa a regra {{ matchedRuleIndex + 1 }}.
        </div>

        <v-btn class="mt-3" variant="tonal" prepend-icon="mdi-plus" :disabled="presetItems.length === 0"
          @click="addRule()">Adicionar regra</v-btn>
      </v-card-text>

      <v-divider />

      <div class="d-flex justify-end ga-2 px-5 py-3 bg-surface-light">
        <v-btn variant="text" class="font-weight-bold" @click="model = false">Cancelar</v-btn>
        <v-btn color="primary" variant="flat" class="font-weight-bold px-6" :disabled="hasInvalid" @click="save">
          Salvar <v-icon end>mdi-content-save-check</v-icon>
        </v-btn>
      </div>
    </v-card>
  </v-dialog>

  <ModalSelectPreset v-model="pickerOpen" select-mode :selected-preset-id="pickerSelectedId"
    @select="onPickPreset" />
</template>

<style scoped>
.theme-thumb {
  width: 132px;
  flex: 0 0 132px;
  overflow: hidden;
  cursor: pointer;
  background: #000;
  transition: box-shadow .15s ease, transform .15s ease;
}
.theme-thumb:hover,
.theme-thumb:focus-visible {
  box-shadow: 0 0 0 2px rgb(var(--v-theme-primary));
  outline: none;
}
.theme-thumb-empty {
  aspect-ratio: 16 / 9;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, .7);
}
.min-w-0 { min-width: 0; }
/* Na miniatura não precisa da moldura tracejada da caixa de texto */
.theme-thumb :deep(.slide-text-box),
.theme-pop :deep(.slide-text-box) {
  border-color: transparent;
}
</style>
