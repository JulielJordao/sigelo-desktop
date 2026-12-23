import { defineStore } from 'pinia';
import { ref, computed, watch } from 'vue';
import routes from '../routes/index';
import { getLinkFiles } from '../utils/convertData';
import type { Song } from '../types/song';
import type { SongFile } from '../types/songFile';
import { useSongCacheStore } from './songCacheStore';
import type { SongCache } from './songCacheStore';
import { useConnectionStore } from './statusConnectionStore';
import { useLocalGroupStore } from './localGroupStore';
import { useUserStore } from './userStore';
import { useLyricOverrideStore } from './lyricOverrideStore';

export interface Slide {
  label: string;
  text: string;
}

export interface SongGroup {
  _id: string; // ID gerado pelo MongoDB
  name: string;

  // Lista de IDs de grupos ou usuários que têm acesso
  vinculatedTo?: string[];

  groupUserId: string;
  isGlobal: boolean;

  // Dados de propriedade
  hasOwner: boolean;
  owner?: string;
  ownerName?: string;

  // Filtros aplicados a este grupo (ex: ['Cifra', 'Letra'])
  filterTypes?: string[];

  createdBy: string;

  // Datas - No JSON vindo da API elas chegam como string (ISO), 
  // mas no JS podemos tratá-las como Date ou string.
  createdAt: Date | string;
  songsUpdatedAt: Date | string;
}

export const useMusicPresentationStore = defineStore('musicPresentation', () => {
  // --- ESTADOS ---
  const connectionStore = useConnectionStore()
  const songCacheStore = useSongCacheStore()
  const localGroupStore = useLocalGroupStore()
  const lyricOverrides = useLyricOverrideStore()
  lyricOverrides.loadData() // idempotente: garante as personalizações em qualquer tela
  const showSidebarLists = ref(true);
  const isLoading = ref(false);
  const selectedGroupId = ref<string>("68f8be456569689b456edd83");
  const selectedSongId = ref<string>("");
  const listSlides = ref<Slide[]>([])

  const rawGroups = ref<any[]>([]);
  const songs = ref<SongCache[]>([]);
  const rawLyric = ref<string>(""); // Substitui a chamada da ref updateLyric
  const customSong = ref<SongCache | null>(null);

  // Lista que a UI de repertórios consome: LOCAIS PRIMEIRO
  const displayGroups = computed(() => {
    const locais = localGroupStore.groups.map(g => ({
      id: g.id, label: g.label, songs: g.songs, isLocal: true,
    }));
    // data da última alteração de cada grupo no servidor (vem na lista de grupos)
    const serverUpdate = new Map<string, any>(rawGroups.value.map((g: any) => [g._id, g.songsUpdatedAt]));
    const remotos = songCacheStore.listSongGroups.map(g => {
      const offline = !!g.songs?.some(s => !!s.lyric);
      const server = serverUpdate.get(g.id);
      // baixado e com versão mais nova no servidor (tolerância de 5 s para diferenças de arredondamento).
      // Cache antigo, sem a data guardada: também atualiza ao abrir.
      const hasUpdate = offline && !!server &&
        (!g.songsUpdatedAt || new Date(server).getTime() - new Date(g.songsUpdatedAt).getTime() > 5000);
      return { id: g.id, label: g.label, songs: g.songs, isLocal: false, offline, hasUpdate };
    });
    return [...locais, ...remotos];
  });

  const isCurrentGroupLocal = computed(() => localGroupStore.isLocalId(selectedGroupId.value));

  // --- COMPUTED ---
  const filteredSongs = computed(() => songs.value);
  const activeSong = computed(() => {
    if (customSong.value) {
      return customSong.value;
    }
    return songs.value.find(s => s.id === selectedSongId.value) || null;
  });

  // Tags da catalogação (web) da música ativa. A música da programação pode
  // chegar sem tags: nesse caso procura a mesma música no cache.
  const activeSongTags = computed<string[]>(() => {
    const song = activeSong.value as (SongCache & { tags?: string[] }) | null;
    if (!song?.id) return [];
    if (Array.isArray(song.tags) && song.tags.length) return song.tags;
    for (const group of songCacheStore.listSongGroups) {
      const cached = group.songs?.find(s => s.id === song.id);
      if (cached?.tags?.length) return cached.tags;
    }
    return [];
  });

  const currentSlide = ref<Slide>({ label: '', text: '' });

  const setCurrentSlide = (slide: Slide) => {
    if (!slide || !slide.label) { return }
    currentSlide.value = slide;
  }

  const getCurrentSlideType = computed(() => {
    const label = getSlideTypeByLabel(currentSlide.value.label.toLowerCase());

    return label
  })

  const getSlideTypeByLabel = (label: string) => {
    if (!label) return "geral"
    const lowerCaseLabel = label.toLowerCase()
    if (lowerCaseLabel.includes('refrão')) {
      return 'refrao';
    } else if (lowerCaseLabel.includes('verso')) {
      return 'verso';
    } else if (lowerCaseLabel.includes('título') || lowerCaseLabel.includes('titulo')) {
      return 'titulo';
    } else if (lowerCaseLabel.includes('geral')) {
      return 'geral';
    } else {
      return 'geral';
    }
  }

  // --- AÇÕES ---
  const toggleSidebar = () => {
    showSidebarLists.value = !showSidebarLists.value;
  };

  const fetchGroups = async () => {
    // Acesso sem conta: só grupos locais (nada da nuvem).
    if (useUserStore().isGuest) {
      rawGroups.value = [];
      return;
    }

    // 1. OFFLINE-FIRST: preenche a UI na hora com o cache
    if (songCacheStore.listSongGroups.length > 0) {
      rawGroups.value = songCacheStore.listSongGroups.map(it => ({
        _id: it.id,
        name: it.label,
      }));
    }

    // 2. Sem internet, fica no cache
    if (!connectionStore.isNetworkConnected) return;

    // 3. Sincronização em background
    try {
      const response = await routes.songGroup().get();

      if (Array.isArray(response?.response)) {
        // Atualiza a tela com os dados do servidor
        rawGroups.value = response.response;

        // Reconcilia o cache: adiciona/atualiza os que vieram
        // e REMOVE os que não vieram (troca de conta, grupo deletado)
        await songCacheStore.syncSongGroups(
          response.response.map((it: any) => ({
            id: it._id,
            label: it.name,
            songs: [], // metadados apenas — o fetchSongs popula as músicas depois
          }))
        );
      }
    } catch (error) {
      console.warn('API de grupos falhou (Offline ou erro de rede). Usando apenas cache.');
    }
  };

  const selectGroup = async (id: string) => {
    if (!isLoading.value) {
      isLoading.value = true;
      selectedGroupId.value = id;
      rawLyric.value = '';
      await fetchSongs();

      isLoading.value = false;
    }
  };

  const fetchSongs = async () => {
    if (!selectedGroupId.value) return;

    // GRUPO LOCAL: nada de API, nada de cache criptografado
    if (localGroupStore.isLocalId(selectedGroupId.value)) {
      const localGroup = localGroupStore.getGroup(selectedGroupId.value);
      // referência direta ao array reativo → adicionar música já reflete na tela
      songs.value = localGroup ? localGroup.songs : [];
      return;
    }


    // Acesso sem conta: grupos da nuvem não são carregados.
    if (useUserStore().isGuest) {
      songs.value = [];
      return;
    }

    // Sempre resolve o grupo pelo id, nunca por índice guardado
    const getGroup = () =>
      songCacheStore.listSongGroups.find(it => it.id === selectedGroupId.value);

    const groupCache = getGroup();
    if (!groupCache) return;

    const updateUI = (listSongs: any[]) => {
      songs.value = listSongs.map(it => ({
        id: it.id,
        songGroupId: it.songGroupId,
        fullName: it.fullName,
        lyric: it.lyric,
        writerBy: it.writerBy,
        melodyBy: it.melodyBy,
        tone: it.tone,
        bibleRefs: it.bibleRefs,
        tags: it.tags,
      }));
    };

    // 1. OFFLINE-FIRST: mostra o cache na hora
    const hasCache = !!groupCache.songs?.length;
    if (hasCache) updateUI(groupCache.songs);

    // 2. Sem internet, fica no cache
    if (!connectionStore.isNetworkConnected) return;

    // 3. Atualização em background
    try {
      // versão que está no cache (sem ela, o servidor manda tudo de novo)
      const lastUpdate = hasCache ? groupCache.songsUpdatedAt : undefined;

      const response = await routes.song().list(selectedGroupId.value, lastUpdate);

      const hasChanges = !response?.isUpdated; // ⚠️ ver observação abaixo
      if (response && Array.isArray(response.songs) && (hasChanges || !hasCache)) {
        const sortedSongs = [...response.songs].sort((a, b) =>
          a.fullName.localeCompare(b.fullName, 'pt-BR', { sensitivity: 'base' })
        );

        const groupName =
          rawGroups.value.find(it => it._id === selectedGroupId.value)?.name ?? '';

        // o servidor responde a data da versão como lastServerUpdate
        const serverUpdate = response.lastServerUpdate ?? response.songsUpdatedAt ?? new Date().toISOString();

        songCacheStore.changeCacheInfo({
          id: selectedGroupId.value,
          label: groupName,
          songsUpdatedAt: serverUpdate,
          songs: sortedSongs.map(it => ({
            songGroupId: selectedGroupId.value,
            id: it._id,
            fullName: it.fullName,
            lyric: '',
            melodyBy: it.melodyBy,
            writerBy: it.writerBy,
            tags: it.tags,
            bibleRefs: it.bibleRef,
          })),
        });

        await songCacheStore.getCacheLyrics(selectedGroupId.value);
        songCacheStore.setLastUpdate(selectedGroupId.value, serverUpdate);

        // Re-resolve pelo id: o array pode ter mudado de ordem no meio do caminho
        const updated = getGroup();
        if (updated) updateUI(updated.songs);
      }
    } catch (error) {
      console.warn('Falha ao sincronizar músicas com a API. Mantendo cache.');
    }
  };

  const selectSong = async (song: SongCache) => {
    customSong.value = null
    selectedSongId.value = song.id;
    console.log("aq")
    if (song.lyric === "" || !song.lyric) {
      await fetchLyric();
    } else {
      songCacheStore.selectedSong = song;
      rawLyric.value = song.lyric === "" ? "" : song.lyric;
    }
  };

  /** Letra que já está no computador: repertório local ou cache das músicas da nuvem. */
  const findOfflineLyric = (songId: string): string => {
    if (!songId) return '';
    for (const g of localGroupStore.groups) {
      const s = g.songs?.find(x => x.id === songId);
      if (s?.lyric?.trim()) return s.lyric;
    }
    for (const g of songCacheStore.listSongGroups) {
      const s = g.songs?.find(x => x.id === songId);
      if (s?.lyric?.trim()) return s.lyric;
    }
    return '';
  };

  // Música aberta fora da lista de repertórios (programação, eventos, controle remoto).
  // OFFLINE-FIRST, como na lista: usa a letra que já está no computador e só vai à internet
  // (lista de arquivos + download da letra) se ela não estiver salva. Antes ia sempre à internet,
  // o que deixava a abertura lenta, e a música de repertório local abria sem letra.
  const setCustomSong = async (song: Song) => {
    const songId = (song as any)._id || (song as any).id || '';
    const offline = findOfflineLyric(songId)
      || (typeof (song as any).lyric === 'string' && (song as any).lyric.trim() ? (song as any).lyric : '');

    if (offline) {
      customSong.value = {
        songGroupId: song.songGroupId,
        id: songId,
        fullName: song.fullName,
        lyric: offline,
        tags: song.tags,
      };
      rawLyric.value = offline;
      return;
    }

    // Sem a letra no computador e sem internet: não há o que buscar
    if (!connectionStore.isNetworkConnected) {
      customSong.value = { songGroupId: song.songGroupId, id: songId, fullName: song.fullName, lyric: '', tags: song.tags };
      rawLyric.value = "";
      return;
    }

    // Lista de arquivos só quando precisa (a programação guarda a música sem eles)
    if (!Array.isArray(song.files)) {
      if (!song._id) (song as any)._id = songId;
      await songCacheStore.getFilesFromSongs([song]);
    }

    if (Array.isArray(song.files)) {
      const list: SongFile[] = song.files;
      const lyricFile = list.find(it => it.type == "Letra");

      if (lyricFile?._id) {
        const url = getLinkFiles(lyricFile.fileName);
        // internet caiu no meio: abre sem letra em vez de travar
        const fetchedLyric = await routes.proxy(url).catch(() => ({ content: '' }));
        customSong.value = {
          songGroupId: song.songGroupId,
          id: song._id,
          fullName: song.fullName,
          lyric: fetchedLyric.content,
          tags: song.tags,
        };
        rawLyric.value = fetchedLyric.content;
        // (não escreve mais em songCacheStore.selectedSong.lyric: ele aponta para a última música aberta
        // pela lista — o próprio objeto do cache ou do repertório local — e a letra dela era trocada pela
        // desta; além disso disparava a troca de música do MusicListView)
      } else {
        customSong.value = {
          songGroupId: song.songGroupId,
          id: song._id,
          fullName: song.fullName,
          lyric: '',
          tags: song.tags,
        };
        rawLyric.value = "";
      }
    } else {
      rawLyric.value = "";
    }
  }

  const fetchLyric = async () => {
    if (!selectedSongId.value || !selectedGroupId.value) {
      rawLyric.value = "";
      return;
    }

    if (localGroupStore.isLocalId(selectedGroupId.value)) {
      const song = localGroupStore.getGroup(selectedGroupId.value)
        ?.songs.find(s => s.id === selectedSongId.value);
      rawLyric.value = song?.lyric ?? '';
      return;
    }

    if (useUserStore().isGuest) {
      rawLyric.value = "";
      return;
    }

    // 1. OFFLINE-FIRST: Verifica se a letra já existe no cache e devolve na hora
    const groupCache = songCacheStore.listSongGroups.find(g => g.id === selectedGroupId.value);
    const songInCache = groupCache?.songs.find(s => s.id === selectedSongId.value);

    if (songInCache && songInCache.lyric && songInCache.lyric.trim() !== "") {
      rawLyric.value = songInCache.lyric;
      return; // Retorna cedo. Letra em cache não precisa bater na API novamente!
    }

    // 2. Se não tem no cache e não tem internet, avisa o usuário
    //    (a não ser que exista uma personalização local dessa música)
    if (!connectionStore.isNetworkConnected) {
      const override = lyricOverrides.get(selectedSongId.value);
      rawLyric.value = override ? (override.baseLyric || override.lyric) : "";
      return;
    }

    // 3. Fallback: Se por acaso a letra sumiu do cache, tenta baixar via API
    try {
      const songId = [selectedSongId.value];
      const filesResponse = await routes.files().getListBySongId(songId);

      if (Array.isArray(filesResponse?.response)) {
        const lyricFile = filesResponse.response.find((it: any) => it.type === "Letra");

        if (lyricFile?._id) {
          const url = getLinkFiles(lyricFile.fileName);
          const fetchedLyric = await routes.proxy(url);
          rawLyric.value = fetchedLyric.content;

          // Salva a letra recém-baixada no cache para a próxima vez!
          if (songInCache) {
            songInCache.lyric = fetchedLyric.content;
          }
        } else {
          rawLyric.value = "";
        }
      }
    } catch (error) {
      console.error("Erro ao baixar letra da API:", error);
      rawLyric.value = "Falha ao carregar a letra.";
    }
  };

  watch(
    () => localGroupStore.groups,
    () => {
      if (!isCurrentGroupLocal.value) return;
      const g = localGroupStore.getGroup(selectedGroupId.value);
      songs.value = g ? [...g.songs] : []; 
    },
    { deep: true }
  );

  // --- TEXTO PERSONALIZADO (local) ---
  // rawLyric é o texto EXIBIDO. Quando a música da nuvem tem personalização
  // local, qualquer carga da letra (seleção, programação, cache, API) passa por
  // aqui: guardamos o original em cloudLyric e trocamos pelo texto personalizado.
  const LYRIC_LOAD_ERROR = "Falha ao carregar a letra.";
  const cloudLyric = ref<string>("");
  let applyingOverride = false;

  const setDisplayedLyric = (text: string) => {
    applyingOverride = true;
    rawLyric.value = text;
    applyingOverride = false;
  };

  const canCustomizeLyric = computed(() => {
    const song = activeSong.value;
    if (!song?.id) return false;
    // Músicas de repertório local já são editáveis direto; aqui é só o que vem da nuvem
    return !localGroupStore.isLocalId(song.id) && !localGroupStore.isLocalId(song.songGroupId);
  });

  const activeLyricOverride = computed(() =>
    canCustomizeLyric.value ? lyricOverrides.get(activeSong.value?.id) : null
  );

  const isLyricCustomized = computed(() =>
    !!activeLyricOverride.value && rawLyric.value === activeLyricOverride.value.lyric
  );

  // A letra da nuvem mudou depois que a pessoa personalizou
  const cloudLyricChanged = computed(() => {
    const ov = activeLyricOverride.value;
    if (!ov || !isLyricCustomized.value) return false;
    const cloud = cloudLyric.value;
    return !!cloud && cloud !== LYRIC_LOAD_ERROR && !!ov.baseLyric && cloud !== ov.baseLyric;
  });

  watch(rawLyric, (value) => {
    if (applyingOverride) return;
    cloudLyric.value = value;
    const ov = activeLyricOverride.value;
    if (ov && value !== "") setDisplayedLyric(ov.lyric);
  }, { flush: 'sync' });

  // Personalizações carregadas depois que a música já estava aberta
  watch(() => lyricOverrides.isLoaded, (loaded) => {
    const ov = activeLyricOverride.value;
    if (loaded && ov && rawLyric.value !== "" && rawLyric.value === cloudLyric.value) {
      setDisplayedLyric(ov.lyric);
    }
  });

  const saveLyricOverride = async (text: string) => {
    const song = activeSong.value;
    if (!song?.id || !canCustomizeLyric.value || !text.trim()) return;

    const cloud = cloudLyric.value;
    const previous = lyricOverrides.get(song.id);

    // Igual ao da nuvem = não é personalização
    if (cloud && cloud !== LYRIC_LOAD_ERROR && text === cloud) {
      await removeLyricOverride();
      return;
    }

    await lyricOverrides.set(song.id, {
      songName: song.fullName,
      lyric: text,
      baseLyric: cloud && cloud !== LYRIC_LOAD_ERROR ? cloud : (previous?.baseLyric ?? ""),
    });
    setDisplayedLyric(text);
  };

  const removeLyricOverride = async () => {
    const id = activeSong.value?.id;
    if (!id) return;
    await lyricOverrides.remove(id);
    setDisplayedLyric(cloudLyric.value);
  };

  return {
    // Estados
    listSlides, showSidebarLists, isLoading, isCurrentGroupLocal, selectedGroupId, selectedSongId, rawGroups, songs, rawLyric,
    // Getters
    filteredSongs, activeSong, activeSongTags, setCustomSong, setCurrentSlide, displayGroups, currentSlide, getCurrentSlideType,
    // Ações
    getSlideTypeByLabel, toggleSidebar, fetchGroups, selectGroup, fetchSongs, selectSong, fetchLyric,
    // Texto personalizado (local)
    cloudLyric, canCustomizeLyric, activeLyricOverride, isLyricCustomized, cloudLyricChanged,
    saveLyricOverride, removeLyricOverride
  };
});