<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue';
import RepertoireSidebar from '../components/projection/RepertoireSidebar.vue';
import SongSidebar from '../components/projection/SongSidebar.vue';
import PresentationEditor from '../components/projection/PresentationEditor.vue';
import EventSidebar from '../components/event/EventSidebar.vue';
import ProgramSidebar from '../components/program/ProgramSidebar.vue';
import MediaSidebar from '../components/media/MediaSidebar.vue';

import { useMenuStore } from '../stores/menuStore';
import { useMusicPresentationStore } from '../stores/presentationStore';
import { useSongCacheStore } from '../stores/songCacheStore' 
import { useLocalGroupStore } from '../stores/localGroupStore';
import { useFavoriteStore } from '../stores/favoriteStore';
import { useUserStore } from '../stores/userStore';
import { useConnectionStore } from '../stores/statusConnectionStore';

const menuStore = useMenuStore();
const presentationStore = useMusicPresentationStore();
const songCacheStore = useSongCacheStore()
const localGroupStore = useLocalGroupStore();
const favoriteStore = useFavoriteStore();
// favoritos marcados no celular ou no site enquanto o programa está aberto: confere ao voltar para a janela
// e se algum repertório mudou no servidor (indicador de atualização), no máximo a cada 2 min
let lastGroupCheck = Date.now();
const onFocus = () => {
  favoriteStore.load();
  if (Date.now() - lastGroupCheck > 2 * 60 * 1000) {
    lastGroupCheck = Date.now();
    presentationStore.fetchGroups();
  }
};
// troca de conta / perfil carregado depois / a internet voltou
const userStore = useUserStore();
const connectionStore = useConnectionStore();
watch(() => [userStore.userId, userStore.isGuest], () => favoriteStore.load(true));
watch(() => connectionStore.isNetworkConnected, (on) => { if (on) favoriteStore.load(true); });

watch(() => songCacheStore.selectedSong, (newValue) => {
  if(newValue.songGroupId !== presentationStore.selectedGroupId){
    presentationStore.selectGroup(newValue.songGroupId)
    presentationStore.selectSong(newValue)
  } else if(newValue.id !== presentationStore.selectedSongId) {
    presentationStore.selectSong(newValue)
  }
},
  { deep: true })

onMounted(async () => {
  await presentationStore.fetchGroups();  
  await songCacheStore.loadData()
  await localGroupStore.loadData();
  favoriteStore.load(true);
  window.addEventListener('focus', onFocus);
}); 

onUnmounted(() => window.removeEventListener('focus', onFocus));
</script>
 
<template>
  <v-container fluid class="fill-height pa-0 bg-surface-light" style="user-select: none;">
    <v-row density="compact" class="fill-height">
      
      <template v-if="presentationStore.showSidebarLists && menuStore.menuOpened === 'Songs'">
        <v-col class="border-e bg-white transition-all d-flex flex-column h-100 col-repertorios">
          <RepertoireSidebar 
            :groups="presentationStore.displayGroups" 
            :selected-id="presentationStore.selectedGroupId" 
            @select="presentationStore.selectGroup" 
          />
        </v-col>

        <v-col class="border-e bg-white transition-all d-flex flex-column h-100 col-musicas">
          <SongSidebar 
            :songs="presentationStore.filteredSongs" 
            :selected-id="presentationStore.selectedSongId"
          /> 
        </v-col>
      </template>

      <template v-else-if="presentationStore.showSidebarLists && menuStore.menuOpened === 'Events'">
        <v-col class="border-e bg-white transition-all d-flex flex-column h-100 col-lateral">
          <EventSidebar ref="eventSidebarRef" />
        </v-col>
      </template>

      <template v-else-if="presentationStore.showSidebarLists && menuStore.menuOpened === 'Program'">
        <v-col class="border-e bg-white transition-all d-flex flex-column h-100 col-lateral">
          <ProgramSidebar ref="programSidebarRef" />
        </v-col>
      </template>

      <template v-else-if="presentationStore.showSidebarLists && menuStore.menuOpened === 'Media'">
        <v-col class="border-e bg-white transition-all d-flex flex-column h-100 col-lateral">
          <MediaSidebar ref="mediaSidebarRef" />
        </v-col>
      </template>

      <v-col class="d-flex flex-column fill-height bg-grey-lighten-5 transition-all col-editor">
        <PresentationEditor />
      </v-col>

    </v-row>
  </v-container>
</template>

<style scoped>
/* Larguras com mínimo e máximo, em vez de frações fixas da tela (2/12, 3/12, 5/12): com a escala do
   Windows em 125%/150% a janela "encolhe" e as colunas ficavam estreitas demais (títulos cortados,
   botões espremidos). O editor fica com o resto. */
.col-repertorios { flex: 0 0 clamp(220px, 16%, 320px); max-width: clamp(220px, 16%, 320px); }
.col-musicas { flex: 0 0 clamp(250px, 22%, 400px); max-width: clamp(250px, 22%, 400px); }
.col-lateral { flex: 0 0 clamp(380px, 40%, 680px); max-width: clamp(380px, 40%, 680px); }
.col-editor { flex: 1 1 0; max-width: 100%; min-width: 0; }
</style>
