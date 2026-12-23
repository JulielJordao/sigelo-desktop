<script setup lang="ts">
import { ref, computed, nextTick } from 'vue';
import { ask } from '@tauri-apps/plugin-dialog';
import { useMusicPresentationStore } from '../../stores/presentationStore';

// Personaliza LOCALMENTE o texto de uma música que vem da nuvem.
// Não altera nada na API: fica salvo só neste computador.
const songInfo = useMusicPresentationStore();

const dialog = ref(false);
const text = ref('');
const initialText = ref('');
const showPreview = ref(false);
const showOriginal = ref(false);
const saving = ref(false);

const songName = computed(() => songInfo.activeSong?.fullName ?? '');
const isDirty = computed(() => text.value !== initialText.value);
const canSave = computed(() => isDirty.value && text.value.trim() !== '');
const hasCloudText = computed(() => !!songInfo.cloudLyric && songInfo.cloudLyric.trim() !== '');

const open = () => {
  text.value = songInfo.rawLyric ?? '';
  initialText.value = text.value;
  showPreview.value = false;
  showOriginal.value = false;
  dialog.value = true;
};

const close = async () => {
  if (isDirty.value) {
    const discard = await ask('Descartar as alterações feitas no texto?', {
      title: 'Personalizar texto', kind: 'warning', okLabel: 'Descartar', cancelLabel: 'Continuar editando',
    });
    if (!discard) return;
  }
  dialog.value = false;
};

const save = async () => {
  if (!canSave.value) return;
  saving.value = true;
  try {
    await songInfo.saveLyricOverride(text.value);
    dialog.value = false;
  } finally {
    saving.value = false;
  }
};

const restoreOriginal = async () => {
  const ok = await ask('Voltar a usar o texto da nuvem? A sua versão personalizada desta música será apagada deste computador.', {
    title: 'Restaurar texto original', kind: 'warning', okLabel: 'Restaurar', cancelLabel: 'Cancelar',
  });
  if (!ok) return;
  await songInfo.removeLyricOverride();
  dialog.value = false;
};

const useCloudText = () => {
  text.value = songInfo.cloudLyric;
  showPreview.value = false;
};

// --- Marcar / desmarcar refrão (5 espaços) nas linhas selecionadas ---
const getTextarea = () =>
  document.querySelector('#lyric-override-textarea') as HTMLTextAreaElement | null;

const applyToSelectedLines = (transform: (line: string) => string) => {
  const textarea = getTextarea();
  if (!textarea) return;
  const start = textarea.selectionStart || 0;
  const end = textarea.selectionEnd || 0;
  const current = text.value || '';
  if (!current) return;

  let lineStart = current.lastIndexOf('\n', start - 1);
  lineStart = lineStart === -1 ? 0 : lineStart + 1;
  let lineEnd = current.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = current.length;

  const result = current.substring(lineStart, lineEnd).split('\n').map(transform).join('\n');
  text.value = current.substring(0, lineStart) + result + current.substring(lineEnd);

  nextTick(() => {
    textarea.focus();
    textarea.setSelectionRange(lineStart, lineStart + result.length);
  });
};
const indentChorus = () => applyToSelectedLines(line => '     ' + line);
const unindentChorus = () => applyToSelectedLines(line => line.replace(/^ {1,5}/, ''));

const previewBlocks = computed(() =>
  (text.value || '')
    .split(/\n\s*\n/)
    .map(b => b.replace(/\n+$/, ''))
    .filter(b => b.trim() !== '')
    .map(t => ({ text: t, isChorus: t.split('\n').every(l => l.trim() === '' || l.startsWith('     ')) }))
);

defineExpose({ open });
</script>

<template>
  <v-dialog v-model="dialog" :max-width="showOriginal ? 1100 : 780" persistent scrollable
    transition="dialog-bottom-transition" @keydown.esc.stop="close">
    <v-card class="rounded-lg overflow-hidden">

      <div class="d-flex align-center justify-space-between px-5 py-2 bg-indigo-darken-1 text-white">
        <div class="d-flex align-center ga-3 min-w-0">
          <v-icon size="24">mdi-format-text</v-icon>
          <div class="min-w-0">
            <h2 class="text-subtitle-1 font-weight-bold lh-tight">Personalizar texto</h2>
            <div class="text-caption text-truncate" style="opacity: .85">{{ songName }}</div>
          </div>
        </div>
        <v-btn icon="mdi-close" variant="text" density="comfortable" color="white" @click="close" />
      </div>

      <v-card-text class="pa-5" style="max-height: 74vh;">
        <v-alert type="info" variant="tonal" density="compact" icon="mdi-laptop" class="mb-4">
          Este texto fica salvo <strong>só neste computador</strong>. A letra na nuvem não muda para ninguém.
        </v-alert>

        <v-alert v-if="songInfo.cloudLyricChanged" type="warning" variant="tonal" density="compact"
          icon="mdi-cloud-sync-outline" class="mb-4">
          <div class="d-flex align-center justify-space-between ga-3 flex-wrap">
            <span>A letra desta música foi atualizada na nuvem depois da sua personalização.</span>
            <div class="d-flex ga-2">
              <v-btn size="small" variant="text" @click="showOriginal = true">Comparar</v-btn>
              <v-btn size="small" color="warning" variant="flat" @click="useCloudText">Usar a nova letra</v-btn>
            </div>
          </div>
        </v-alert>

        <div class="d-flex justify-space-between align-center mb-3 flex-wrap ga-2">
          <span class="text-body-2 font-weight-bold text-medium-emphasis">
            {{ songInfo.isLyricCustomized ? 'Seu texto personalizado' : 'Texto da música' }}
          </span>
          <div class="d-flex ga-2 flex-wrap justify-end">
            <v-btn v-if="hasCloudText" size="small" variant="tonal"
              :prepend-icon="showOriginal ? 'mdi-eye-off-outline' : 'mdi-cloud-outline'"
              @click="showOriginal = !showOriginal">
              {{ showOriginal ? 'Ocultar original' : 'Ver original' }}
              <v-tooltip activator="parent" location="top">Mostrar o texto que vem da nuvem ao lado</v-tooltip>
            </v-btn>
            <v-btn size="small" variant="tonal" prepend-icon="mdi-format-indent-decrease"
              :disabled="showPreview" @click="unindentChorus">
              Desmarcar
              <v-tooltip activator="parent" location="top">Remover os 5 espaços</v-tooltip>
            </v-btn>
            <v-btn size="small" variant="flat" color="indigo-darken-1"
              prepend-icon="mdi-format-indent-increase" :disabled="showPreview" @click="indentChorus">
              Marcar Refrão
              <v-tooltip activator="parent" location="top">Adicionar 5 espaços</v-tooltip>
            </v-btn>
            <v-btn size="small" variant="flat" color="indigo"
              :prepend-icon="showPreview ? 'mdi-pencil-outline' : 'mdi-eye-outline'"
              :disabled="!text" @click="showPreview = !showPreview">
              {{ showPreview ? 'Editar' : 'Pré-visualizar' }}
            </v-btn>
          </div>
        </div>

        <v-row dense>
          <v-col :cols="showOriginal ? 6 : 12">
            <v-textarea v-if="!showPreview" id="lyric-override-textarea" v-model="text"
              rows="16" auto-grow variant="outlined" placeholder="Escreva ou cole o texto aqui..."
              class="font-mono text-body-2" hide-details spellcheck="false" autofocus />

            <div v-else class="d-flex flex-column ga-2">
              <div v-for="(block, i) in previewBlocks" :key="i" class="pa-3 rounded border bg-surface"
                :class="block.isChorus ? 'border-indigo' : ''">
                <div class="text-caption text-medium-emphasis mb-1">
                  {{ block.isChorus ? 'Refrão' : 'Verso ' + (i + 1) }}
                </div>
                <pre class="text-body-2 ma-0" style="white-space: pre-wrap; font-family: inherit;">{{ block.text }}</pre>
              </div>
              <div v-if="previewBlocks.length === 0" class="text-center pa-4 text-caption text-grey">
                Nada para pré-visualizar.
              </div>
            </div>
          </v-col>

          <v-col v-if="showOriginal" cols="6">
            <v-textarea :model-value="songInfo.cloudLyric" label="Original (nuvem)" readonly
              rows="16" auto-grow variant="outlined" bg-color="surface-light"
              class="font-mono text-body-2" hide-details spellcheck="false" />
          </v-col>
        </v-row>

        <div class="text-caption text-medium-emphasis mt-2">
          Linha em branco separa os blocos. Linhas que começam com 5 espaços viram refrão.
        </div>
      </v-card-text>

      <v-divider />

      <div class="d-flex align-center ga-2 px-5 py-3 bg-surface-light">
        <v-btn v-if="songInfo.isLyricCustomized" variant="text" color="error" prepend-icon="mdi-restore"
          class="font-weight-bold" @click="restoreOriginal">
          Restaurar original
        </v-btn>
        <v-spacer />
        <v-btn variant="text" class="font-weight-bold" @click="close">Cancelar</v-btn>
        <v-btn color="primary" variant="flat" class="font-weight-bold px-6" :loading="saving"
          :disabled="!canSave" @click="save">
          Salvar neste computador <v-icon end>mdi-content-save-check</v-icon>
        </v-btn>
      </div>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.lh-tight { line-height: 1.2; }
.min-w-0 { min-width: 0; }
</style>
