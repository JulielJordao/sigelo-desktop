<script setup lang="ts">
// Indicador no cabeçalho quando outro programa assumiu a tela de projeção.
// A troca é livre (o outro programa assume sozinho); aqui o operador vê quem está no telão e,
// quando quiser, clica "Trazer projeção" para o Sigelo voltar. O vigia nativo (Rust) manda
// `projection-obstruction`.
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useConfigStore } from '../../stores/useConfigStore';

interface Obstruction {
  active: boolean;
  appName: string;
  title: string;
  processId: number;
}

const configStore = useConfigStore();
const current = ref<Obstruction | null>(null);
const ignoredApps = ref<Set<string>>(new Set());
const bringing = ref(false);
let unlisten: UnlistenFn | null = null;

const appLabel = computed(() => current.value?.appName?.trim() || 'Outro programa');
// Nome curto para o cabeçalho ("Microsoft PowerPoint" → "PowerPoint")
const appShort = computed(() => appLabel.value.replace(/^Microsoft\s+/i, ''));

const visible = computed(() =>
  !!current.value?.active
  && configStore.settings.projectionGuard !== false
  && !ignoredApps.value.has(appLabel.value.toLowerCase()));

onMounted(async () => {
  unlisten = await listen<Obstruction>('projection-obstruction', (event) => {
    const o = event.payload;
    if (!o?.active) {
      current.value = null;
      return;
    }
    // Sem notificação nem piscar: a troca costuma ser de propósito (abrir um PowerPoint, um vídeo…)
    current.value = o;
  });
});

onUnmounted(() => { unlisten?.(); });

// Repassa as configurações ao vigia nativo (na abertura e quando mudam)
watch(() => configStore.settings.projectionGuard, (v) => {
  invoke('set_projection_guard', { enabled: v !== false }).catch(() => { });
}, { immediate: true });

watch(() => configStore.settings.projectionKeepOnTop, (v) => {
  invoke('set_projection_keep_on_top', { on: !!v }).catch(() => { });
}, { immediate: true });

const bringToFront = async () => {
  bringing.value = true;
  try {
    await invoke('bring_projection_to_front');
    current.value = null;
  } catch (e) {
    console.error('Erro ao trazer a projeção para a frente:', e);
  } finally {
    bringing.value = false;
  }
};

const ignoreApp = () => {
  ignoredApps.value = new Set([...ignoredApps.value, appLabel.value.toLowerCase()]);
};

const keepOnTop = async () => {
  configStore.settings.projectionKeepOnTop = true;
  await bringToFront();
};

const disableGuard = () => {
  configStore.settings.projectionGuard = false;
  current.value = null;
};
</script>

<template>
  <v-expand-x-transition>
    <div v-if="visible" class="projection-guard d-flex align-center mr-3">
      <v-tooltip location="bottom" max-width="320">
        <template #activator="{ props }">
          <div v-bind="props" class="guard-label d-flex align-center">
            <v-icon size="18" class="mr-2">mdi-monitor-arrow-down-variant</v-icon>
            <span class="text-caption font-weight-bold text-no-wrap">Telão com outro programa</span>
            <span class="guard-app text-caption text-truncate">&nbsp;· {{ appShort }}</span>
          </div>
        </template>
        <div>
          <strong>{{ appLabel }}</strong> assumiu a tela de projeção.
          <div v-if="current?.title" class="text-caption opacity-80 mt-1">Janela: {{ current.title }}</div>
          <div class="text-caption mt-1">A projeção do Sigelo continua pronta por trás. Clique em "Trazer projeção"
            quando quiser voltar.</div>
        </div>
      </v-tooltip>

      <v-btn size="small" variant="flat" color="white" class="guard-action ml-2" :loading="bringing"
        prepend-icon="mdi-arrange-bring-to-front" @click="bringToFront">
        Trazer projeção
      </v-btn>

      <v-menu location="bottom end">
        <template #activator="{ props }">
          <v-btn v-bind="props" icon="mdi-dots-vertical" size="x-small" variant="text" color="white" class="ml-1" />
        </template>
        <v-list density="compact" min-width="280">
          <v-list-item prepend-icon="mdi-pin-outline" @click="keepOnTop">
            <v-list-item-title>Manter a projeção sempre na frente</v-list-item-title>
          </v-list-item>
          <v-list-item prepend-icon="mdi-eye-off-outline" @click="ignoreApp">
            <v-list-item-title>Ignorar {{ appLabel }} até fechar o Sigelo</v-list-item-title>
          </v-list-item>
          <v-divider />
          <v-list-item prepend-icon="mdi-bell-off-outline" @click="disableGuard">
            <v-list-item-title>Não mostrar mais</v-list-item-title>
            <v-list-item-subtitle>Pode religar em Configurações → Telas</v-list-item-subtitle>
          </v-list-item>
        </v-list>
      </v-menu>
    </div>
  </v-expand-x-transition>
</template>

<style scoped>
.projection-guard {
  height: 32px;
  padding: 0 6px 0 12px;
  border-radius: 999px;
  background: rgb(var(--v-theme-info));
  color: #fff;
  max-width: 560px;
  white-space: nowrap;
  flex-shrink: 1;
  min-width: 0;
}

.guard-app {
  max-width: 150px;
}

/* Janela estreita: só "Projeção coberta" + botão (o programa aparece na dica) */
@media (max-width: 1300px) {
  .guard-app { display: none; }
}

.guard-label {
  min-width: 0;
  cursor: default;
}

.guard-action {
  color: rgb(var(--v-theme-info)) !important;
  text-transform: none;
  font-weight: 700;
}

.projection-guard :deep(.v-btn--icon) {
  color: #fff !important;
}
</style>
