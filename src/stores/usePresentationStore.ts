import { defineStore } from 'pinia';
import { ref, computed, shallowRef, watch } from 'vue';
import { load } from '@tauri-apps/plugin-store';
import type { Store } from '@tauri-apps/plugin-store';
import { useMusicPresentationStore } from './presentationStore';
import { normalizeTag } from '../utils/songTags';

// ==========================================
// 1. TIPAGENS REUTILIZÁVEIS E ESTRITAS
// ==========================================
export type ObjectFit = 'cover' | 'fill' | 'contain';
export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type BgType = 'color' | 'saved' | 'upload';

export interface TextStyle {
    fontFamily: string;
    fontSize: number;
    align: TextAlign;
    bold: boolean;
    italic: boolean;
    color: string;
}

export interface DesignState {
    bgType: BgType;
    bgColor: string;
    bgMedia: string;
    bgIsVideo: boolean;
    bgFit: ObjectFit;
    posX: number;
    posY: number;
    width: number;
    height: number;
    coverSlide: boolean;
    authorCredits: boolean;
    targetLines?: number;
    maxLines?: number;
    authorCreditsPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    authorCreditsCoverOnly?: boolean;
}

export interface TextStylesState {
    geral: TextStyle;
    titulo: TextStyle;
    verso: TextStyle;
    refrao: TextStyle;
}

export interface Preset {
    id: string; // Sempre bom ter um ID para facilitar no v-for e buscas
    name: string;
    lastSaved: Date | string,
    design: DesignState;
    textStyles: TextStylesState;
}

interface SavedPresetBySong {
  [key: string]: string | null;
}

// Regra "tag → tema": a música com essa tag (catalogação da web) abre nesse tema.
// A ordem da lista é a prioridade quando a música tem mais de uma tag.
export interface TagThemeRule {
    tag: string;
    presetId: string;
}

// ==========================================
// 2. O STORE
// ==========================================
export const usePresentationStore = defineStore('presentation', () => {

    // --- ESTADO (STATE) ---
    const songInfoStore = useMusicPresentationStore()
    const presets = ref<Preset[]>([]);
    const currentPresetId = ref<string | null>(null);
    const tauriStore = shallowRef<Store | null>(null);
    const savedPresetBySong = ref<SavedPresetBySong>({}) 
    const tagThemeRules = ref<TagThemeRule[]>([])
    const isLoaded = ref(false)
    const currentPresetIsLoaded = ref(false)

    const currentPreset = computed(() => presets.value.find(it => it.id === currentPresetId.value))

    const design = ref<DesignState>({
        bgType: 'color',
        bgColor: '#000000',
        bgMedia: '',
        bgIsVideo: false,
        bgFit: 'cover',
        maxLines: undefined,
        coverSlide: false,
        authorCredits: false,
        posX: 5,
        posY: 5,
        width: 90,
        height: 90,
        authorCreditsPosition: undefined,
        authorCreditsCoverOnly: undefined
    });

    const textStyles = ref<TextStylesState>({
        geral: { fontFamily: 'Inter', fontSize: 5, align: 'center', bold: false, italic: false, color: '#FFFFFF' },
        titulo: { fontFamily: 'Inter', fontSize: 8, align: 'center', bold: true, italic: false, color: '#FFFFFF' },
        verso: { fontFamily: 'Inter', fontSize: 4.5, align: 'left', bold: false, italic: false, color: '#FFFFFF' },
        refrao: { fontFamily: 'Inter', fontSize: 6, align: 'center', bold: true, italic: true, color: '#FFFFFF' }
    });

    const autoFontSize = ref(false);

    const setCurrentPresetId = (value: string | null) => {
        currentPresetId.value = value
    }

    watch(savedPresetBySong, async (newValue)=> {
        if(tauriStore.value && isLoaded.value) {
            const pureData = JSON.parse(JSON.stringify(newValue));
            await tauriStore.value.set('default_by_song', pureData)
            await tauriStore.value.save(); 
        }
    }, { deep: true });

    watch(tagThemeRules, async (newValue) => {
        if (tauriStore.value && isLoaded.value) {
            await tauriStore.value.set('tag_theme_rules', JSON.parse(JSON.stringify(newValue)))
            await tauriStore.value.save();
        }
    }, { deep: true });

    const setTagThemeRules = (rules: TagThemeRule[]) => {
        // Uma regra por tag (vale a primeira) e só para temas que existem
        const seen = new Set<string>()
        tagThemeRules.value = rules.filter(rule => {
            const key = normalizeTag(rule.tag)
            if (!key || !rule.presetId || seen.has(key)) return false
            if (!presets.value.some(p => p.id === rule.presetId)) return false
            seen.add(key)
            return true
        }).map(rule => ({ tag: rule.tag.trim(), presetId: rule.presetId }))
    }

    // Primeira regra (na ordem da lista) que bate com alguma tag da música
    const findTagTheme = (tags?: string[] | null): TagThemeRule | null => {
        if (!tags?.length || !tagThemeRules.value.length) return null
        const songTags = new Set(tags.map(normalizeTag))
        return tagThemeRules.value.find(rule =>
            songTags.has(normalizeTag(rule.tag)) && presets.value.some(p => p.id === rule.presetId)
        ) ?? null
    }

    const setPresetBySongId = async(id: string, value: string | null) => {
        savedPresetBySong.value[id] = value 
    }

    // Caso o usuário tenha um tema padrão, mas altere o tema o switch tem que ficar off.
    const isSelectedPresetDefaultBySong = computed(() => {

        if(songInfoStore.activeSong?.id) {
            const id = savedPresetBySong.value[songInfoStore.activeSong.id]

            if(savedPresetBySong.value[songInfoStore.activeSong.id] && currentPresetId.value != id) {
                return true
            } else {
                return false
            }
        } else {
            return false
        }
    
    
    })

    // --- AÇÕES (ACTIONS) ---

    // 1. Aplica o estilo "geral" para todos os outros
    const applyGeralToAll = () => {
        // Usa o spread operator para copiar os valores e não a referência
        const base = { ...textStyles.value.geral };
        textStyles.value.titulo = { ...base, fontSize: base.fontSize * 1.5, bold: true }; // Exemplo: Título um pouco maior por padrão
        textStyles.value.verso = { ...base };
        textStyles.value.refrao = { ...base, italic: true };
    };

    // 2. Salva a configuração atual como um novo Preset
    const saveCurrentAsPreset = async (presetName: string) => {
        const newPreset: Preset = {
            id: crypto.randomUUID(), 
            name: presetName,
            lastSaved: new Date(),
            design: JSON.parse(JSON.stringify(design.value)),
            textStyles: JSON.parse(JSON.stringify(textStyles.value))
        };

        presets.value.push(newPreset);
        currentPresetId.value = newPreset.id;
        await savePersistencePresets()
    };

    const savePersistencePresets = async () => {
        if (!isLoaded.value || !tauriStore.value) return; 
            
        try {
            const pureData = JSON.parse(JSON.stringify(presets.value));
            await tauriStore.value.set('app_presets', pureData);
            await tauriStore.value.save(); 
            console.log("Salvo com sucesso!");
        } catch (err) {
            console.error("ERRO FATAL AO SALVAR:", err);
        }
    };

    // 3. Aplica um preset selecionado ao design "ao vivo"
    const applyPreset = (presetId: string) => {
        const presetToApply = presets.value.find(p => p.id === presetId);

        if (presetToApply) {
            // Novamente, usa clone profundo para que alterar o design ao vivo não altere o preset salvo
            design.value = JSON.parse(JSON.stringify(presetToApply.design));
            textStyles.value = JSON.parse(JSON.stringify(presetToApply.textStyles));
            currentPresetId.value = presetToApply.id;
        }
    };

    const renamePreset = async (id: string, newName: string) => {
        const preset = presets.value.find(p => p.id === id);
        
        if (preset) {
            preset.name = newName;
        }

        await savePersistencePresets()
    };

    const updateActivePreset = async () => {
        if (!currentPresetId.value) return;

        // Encontra o índice do preset atual na lista
        const index = presets.value.findIndex(p => p.id === currentPresetId.value);
        if (index !== -1) {
            // Usa o clone profundo para atualizar os dados desconectando da reatividade
            presets.value[index].lastSaved = new Date()
            presets.value[index].design = JSON.parse(JSON.stringify(design.value));
            presets.value[index].textStyles = JSON.parse(JSON.stringify(textStyles.value));
        }

        await savePersistencePresets()
    };

    const loadDefaultPreset = async() => {
        if(!tauriStore.value) return 

        const storeData = await tauriStore.value.get<Preset>('default_preset')
        
        if(storeData) {
            if(presets.value.some(it => it.id === storeData.id)) {
                applyPreset(storeData.id) 
                currentPresetIsLoaded.value = true
            } else {
                if(presets.value.length >0) {
                    currentPresetIsLoaded.value = true
                    applyPreset(presets.value[0].id)
                }   
            }
        }
    }

    const saveDefaultPreset = async() => {
        if (!isLoaded.value || !tauriStore.value) return; 
            
        try {
            const pureData = JSON.parse(JSON.stringify(currentPreset.value));
            await tauriStore.value.set('default_preset', pureData);
            await tauriStore.value.save(); 
            console.log("Salvo com sucesso!");
        } catch (err) {
            console.error("ERRO FATAL AO SALVAR:", err);
        }
    }

    const loadPresets = async() => {
        const instance = await load('presets.json', { 
            autoSave: false, 
            defaults: { app_presets: [], default_preset: {}, default_by_song: {}, tag_theme_rules: [] } 
        });

        const savedTagRules = await instance.get<TagThemeRule[]>('tag_theme_rules')
        if (Array.isArray(savedTagRules)) {
            tagThemeRules.value = savedTagRules
        }
        
        const storeData = await instance.get<Preset[]>('app_presets');

        const defaultBySongs = await instance.get<SavedPresetBySong>('default_by_song')

        if(defaultBySongs) {
            savedPresetBySong.value = defaultBySongs
        }   
        
        tauriStore.value = instance; 

        if(!currentPresetIsLoaded.value) {
            loadDefaultPreset()
        }

        if (storeData) {
            presets.value = storeData;
            currentPresetId.value = storeData[0]?.id
        }

        
        isLoaded.value = true;
    }

    const removeEspecificId = (id: string) => {
        Object.keys(savedPresetBySong.value).forEach(key => {
            if (savedPresetBySong.value[key] === id) {
                savedPresetBySong.value[key] = null;
            }
        });
    };

    const deletePreset = async(id: string) => {
        const index = presets.value.findIndex(it => it.id == id)
        presets.value.splice(index, 1)
        removeEspecificId(id)
        tagThemeRules.value = tagThemeRules.value.filter(rule => rule.presetId !== id)
        await savePersistencePresets()
    }

    return {
        // Variáveis
        presets,
        currentPresetId,
        design,
        textStyles,
        autoFontSize,
        currentPreset,
        savedPresetBySong,
        isSelectedPresetDefaultBySong,
        tagThemeRules,

        // Funções
        setPresetBySongId,
        setTagThemeRules,
        findTagTheme,
        
        setCurrentPresetId,
        applyGeralToAll,
        updateActivePreset,
        saveCurrentAsPreset,
        applyPreset,
        renamePreset,
        saveDefaultPreset,
        deletePreset,
        loadPresets
    };
});