<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import logo from '../assets/sigelo-presenter.svg';
import { findPresenter, switchToPresenter, type PresenterOffer, type SwitchProgress } from '../services/presenter';
import { useStatusPresentationStore } from '../stores/statusPresentationStore';
import { useUserStore } from '../stores/userStore';

const statusStore = useStatusPresentationStore();
const userStore = useUserStore();

const offer = ref<PresenterOffer | null>(null);
const isOpen = ref(false);
const progress = ref<SwitchProgress | null>(null);
const error = ref<string | null>(null);

const isProjecting = computed(() => statusStore.status.isPresentation !== 'none');

const ADVANTAGES = [
  { icon: 'mdi-feather', title: 'Mais leve', text: 'Usa menos memória e responde mais rápido, também em computadores simples.' },
  { icon: 'mdi-expansion-card-variant', title: 'Acelerado pela placa de vídeo', text: 'Vídeos em até 4K, se o computador permitir.' },
  { icon: 'mdi-music-clef-treble', title: 'Cifra no retorno', text: 'A banda vê os acordes no tom certo, junto com os slides.' },
  { icon: 'mdi-playlist-check', title: 'Programação que anda sozinha', text: 'Depois do último slide, a seta abre o próximo item.' },
];

onMounted(async () => {
  try {
    offer.value = await findPresenter();
  } catch (e) {
    // Sem internet não há como baixar: o aviso fica para a próxima abertura.
    console.warn('Sigelo Presenter:', e);
    return;
  }
  // Se a projeção já começou, só o botão do topo aparece.
  if (offer.value && !isProjecting.value) isOpen.value = true;
});

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)} MB`;

const percent = computed(() => {
  const now = progress.value;
  return now?.step === 'downloading' && now.total ? (now.received / now.total) * 100 : 0;
});

const progressText = computed(() => {
  const now = progress.value;
  if (now?.step === 'downloading') return `Baixando… ${megabytes(now.received)} de ${megabytes(now.total)}`;
  if (now?.step === 'installing') return 'Instalando…';
  if (now?.step === 'opening') return 'Abrindo o Sigelo Presenter…';
  return 'Preparando…';
});

const isWorking = ref(false);

const open = () => {
  error.value = null;
  isOpen.value = true;
};

const start = async () => {
  if (isWorking.value) return;
  if (isProjecting.value) {
    error.value = 'Há algo no telão. Encerre a projeção antes de trocar.';
    return;
  }
  isWorking.value = true;
  error.value = null;
  progress.value = null;
  try {
    await switchToPresenter((now) => { progress.value = now; });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    isWorking.value = false;
  }
};
</script>

<template>
  <div v-if="offer" class="d-inline-flex align-center">
    <v-btn variant="tonal" color="primary" size="small" density="comfortable" class="ml-2 rounded-pill"
      prepend-icon="mdi-swap-horizontal" @click="open">
      <span class="text-caption font-weight-bold">Novo Sigelo</span>
    </v-btn>

    <v-dialog v-model="isOpen" max-width="640" persistent scrollable>
      <v-card class="rounded-lg overflow-hidden">
        <div class="pa-5 d-flex align-center switch-header">
          <img :src="logo" alt="" width="64" height="64" class="mr-4 flex-shrink-0" />
          <div>
            <div class="text-h6 font-weight-bold">O Sigelo agora é Sigelo Presenter</div>
            <div class="text-body-2 text-medium-emphasis">
              Este programa foi descontinuado e não recebe mais novidades.
            </div>
          </div>
        </div>

        <v-divider></v-divider>

        <v-card-text class="pa-5" style="max-height: min(520px, 62vh);">
          <div v-for="item in ADVANTAGES" :key="item.title" class="d-flex align-start mb-4">
            <v-icon color="primary" size="24" class="mr-4 mt-1 flex-shrink-0">{{ item.icon }}</v-icon>
            <div>
              <div class="text-subtitle-2 font-weight-bold">{{ item.title }}</div>
              <div class="text-body-2 text-medium-emphasis">{{ item.text }}</div>
            </div>
          </div>

          <v-alert type="info" variant="tonal" density="comfortable" icon="mdi-folder-move-outline">
            Suas músicas, temas, programações, imagens e vídeos vão junto.
            <template v-if="!userStore.isGuest">Depois, é só entrar de novo na sua conta.</template>
          </v-alert>

          <v-alert v-if="error" type="error" variant="tonal" density="comfortable" class="mt-3">
            {{ error }}
          </v-alert>

          <div v-if="isWorking" class="mt-5">
            <v-progress-linear :model-value="percent" :indeterminate="progress?.step !== 'downloading'"
              color="primary" height="8" rounded></v-progress-linear>
            <div class="text-body-2 text-medium-emphasis mt-2">{{ progressText }}</div>
          </div>
        </v-card-text>

        <v-divider></v-divider>

        <v-card-actions class="pa-3">
          <v-btn variant="text" :disabled="isWorking" @click="isOpen = false">Agora não</v-btn>
          <v-spacer></v-spacer>
          <v-btn color="primary" variant="flat" :loading="isWorking" @click="start"
            :prepend-icon="offer.installed ? 'mdi-open-in-app' : 'mdi-download'">
            {{ offer.installed ? 'Abrir o Sigelo Presenter' : `Trocar agora (${megabytes(offer.size)})` }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.switch-header {
  background: rgba(var(--v-theme-primary), 0.08);
}
</style>
