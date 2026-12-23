import { defineStore } from 'pinia';
import { ref, computed, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { emit as emitTauri } from '@tauri-apps/api/event';
// NOVO: Importação do store do tauri
import { load, type Store } from '@tauri-apps/plugin-store';
import { api } from '../routes/index';
import bibleData from '../data/bible.json';
import { useConfigStore } from './useConfigStore';
import { useStatusPresentationStore } from './statusPresentationStore';
import { calculateMaxFontSize, getMaxCharsFromSlides, getMaxLinesFromSlides } from '../utils/projection';

export const useBibleStore = defineStore('bible', () => {
    const configStore = useConfigStore();
    const statusPresStore = useStatusPresentationStore();

    const step = ref<'book' | 'chapter' | 'verse' | 'loading' | 'view' | 'projecting'>('book');
    const selectedBook = ref<any>(null);
    const selectedChapter = ref<number>(1);
    const verseStart = ref<number>(1);
    const verseEnd = ref<number>(1);
    const fetchedData = ref<{ book: string, chapter: string, verses: string[] } | null>(null);
    const searchQuery = ref('');
    const currentSlideIndex = ref(0);

    // NOVO: Controle de persistência
    let tauriStore: Store | null = null;
    const isLoaded = ref(false);

    // ATUALIZADO: Novos parâmetros adicionados
    const projectionSettings = ref({
        versesPerSlide: 2,
        fontSize: 5.0,
        fontFamily: 'Inter',
        align: 'left' as 'left' | 'center' | 'right' | 'justify',
        bold: false,          // Novo
        textBackdrop: false,  // Novo
        bgType: 'color',
        bgColor: '#000000',
        bgMedia: '',
        bgIsVideo: false,
        bgFit: 'cover',
        showReference: true,
        color: '#FFFFFF'      // cor do texto (vem do tema; antes era sempre branco)
    });

    /**
     * Usa um tema das letras (preset) na Bíblia: fundo, fonte, cor, negrito e alinhamento do estilo "geral".
     * O tamanho da letra continua o da Bíblia (depende de quantos versículos cabem no slide).
     */
    const applyTheme = (preset: any) => {
        if (!preset?.design) return;
        const d = preset.design;
        const t = preset.textStyles?.geral || {};
        projectionSettings.value = {
            ...projectionSettings.value,
            bgType: d.bgType === 'color' || !d.bgMedia ? 'color' : d.bgType,
            bgColor: d.bgColor || '#000000',
            bgMedia: d.bgType === 'color' ? '' : (d.bgMedia || ''),
            bgIsVideo: d.bgType === 'color' ? false : !!d.bgIsVideo,
            bgFit: d.bgFit || 'cover',
            fontFamily: t.fontFamily || projectionSettings.value.fontFamily,
            align: t.align || projectionSettings.value.align,
            bold: !!t.bold,
            color: t.color || '#FFFFFF',
        };
    };

    // NOVO: Carregar configurações salvas no disco
    const loadSettings = async () => {
        try {
            tauriStore = await load('bible_settings.json', { autoSave: false, defaults: { settings: { ...projectionSettings.value } } });
            const savedConfig = await tauriStore.get('settings');
            if (savedConfig) {
                projectionSettings.value = { ...projectionSettings.value, ...(savedConfig as any) };
            }
        } catch (error) {
            console.error("Erro ao carregar configurações da Bíblia:", error);
        } finally {
            isLoaded.value = true;
        }
    };

    // NOVO: Salva automaticamente no disco quando houver mudanças
    watch(projectionSettings, async (newSettings) => {
        if (!isLoaded.value || !tauriStore) return;
        await tauriStore.set('settings', newSettings);
        await tauriStore.save();
    }, { deep: true });

    // ... (MANTENHA OS COMPUTEDS: filteredBooks, totalVersesInChapter, availableVerses) ...
    const filteredBooks = computed(() => {
        if (!searchQuery.value) return bibleData;
        const normalize = (str: string) => str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const query = normalize(searchQuery.value);
        return bibleData.filter(book => normalize(book.name).includes(query) || normalize(book.abbr).includes(query));
    });

    const totalVersesInChapter = computed(() => {
        if (!selectedBook.value) return 1;
        return selectedBook.value.chapters[selectedChapter.value - 1];
    });

    const availableVerses = computed(() => Array.from({ length: totalVersesInChapter.value }, (_, i) => i + 1));


    // ... (MANTENHA AS REGRAS E FUNÇÕES ATÉ A MONTAGEM DO HTML) ...
    watch(verseStart, (newVal) => { if (verseEnd.value < newVal) verseEnd.value = newVal; });
    watch(verseEnd, (newVal) => { if (verseStart.value > newVal) verseStart.value = newVal; });

    const getBookByAbbr = (abbr: string) => bibleData.find(it => it.abbr === abbr)?.name ?? "";
    const getBookChapters = (abbr: string) => bibleData.find(it => it.abbr === abbr)?.chapters ?? [];

    const bibleSlides = computed(() => {
        if (!fetchedData.value) return [];
        const slides = [];
        const verses = fetchedData.value.verses;
        const start = verseStart.value;
        const perSlide = projectionSettings.value.versesPerSlide;

        for (let i = 0; i < verses.length; i += perSlide) {
            const chunk = verses.slice(i, i + perSlide);
            const endVerse = start + i + chunk.length - 1;
            const slideHtml = chunk.map((v, idx) =>
                `<span style="color: rgba(255,255,255,0.6); font-size: 0.6em; vertical-align: super; margin-right: 4px;">${configStore.settings.showVerseNumbers ? (start + i + idx) : ""}</span>${v}`
            ).join('<br><br>');

            slides.push({
                reference: `${fetchedData.value.book} ${fetchedData.value.chapter}:${start + i}${chunk.length > 1 ? '-' + endVerse : ''}`,
                htmlContent: slideHtml
            });
        }
        return slides;
    });

    const maxCharsInBible = computed(() => getMaxCharsFromSlides(bibleSlides.value));
    const maxLinesInBible = computed(() => getMaxLinesFromSlides(bibleSlides.value));

    const maxBibleFontSize = computed(() => {
        return calculateMaxFontSize({
            maxChars: maxCharsInBible.value,
            maxLines: maxLinesInBible.value,
            aspectRatio: configStore.settings.aspectRatio,
            safeMargin: 1.25,
            absoluteMax: 15
        });
    });

    watch(maxBibleFontSize, (newMax) => {
        if (projectionSettings.value.fontSize > newMax) {
            projectionSettings.value.fontSize = newMax;
            if (step.value === 'projecting') projectCurrentSlide();
        }
    });

    const fetchBibleText = async (abbr: string, wholeChapter: boolean) => {
        step.value = 'loading';
        try {
            const normalizedAbbr = abbr.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const verses = wholeChapter ? `1-${totalVersesInChapter.value}` : `${verseStart.value}-${verseEnd.value}`;
            const response = await api.bibleApi(normalizedAbbr, selectedChapter.value, verses);
            fetchedData.value = response;
            step.value = 'view';
        } catch (error) {
            console.error("Erro ao buscar texto bíblico:", error);
            step.value = 'verse';
        }
    };

    const loadReference = async (reference: { abbr: string, chapter: number, verses?: string }) => {
        const abbr = reference.abbr;
        selectedBook.value = { name: getBookByAbbr(abbr), abbr: abbr, chapters: getBookChapters(abbr) };
        step.value = 'loading';

        if (!reference.verses) {
            selectedChapter.value = reference.chapter;
            await fetchBibleText(abbr, true);
        } else {
            const splitVerse = reference.verses.split("-");
            if (splitVerse.length > 1) {
                selectedChapter.value = reference.chapter;
                verseStart.value = Number.parseInt(splitVerse[0]);
                verseEnd.value = Number.parseInt(splitVerse[1]);
                await fetchBibleText(abbr, false);
            }
        }
    };

    const resetSelection = () => {
        selectedBook.value = null;
        fetchedData.value = null;
        searchQuery.value = '';
        step.value = 'book';
    };

    function getLocalPathFromAssetUrl(url: string): string {
        if (!url) return '';

        // 1. Remove os prefixos do Tauri (v2 usa http://asset.localhost, v1 usa asset://localhost)
        let cleanPath = url
            .replace(/^https?:\/\/asset\.localhost\//, '')
            .replace(/^asset:\/\/localhost\//, '');

        console.log(decodeURIComponent(cleanPath))
        // 2. Decodifica os caracteres da URL (%3A para :, %5C para \)
        return decodeURIComponent(cleanPath);
    }

    // ATUALIZADO: Motor de Projeção enviando JSON estruturado em vez de HTML bruto
    const projectCurrentSlide = async () => {
        const currentSlide = bibleSlides.value[currentSlideIndex.value];
        if (!currentSlide) return;

        const conf = configStore.settings;
        const settings = projectionSettings.value;

        // Construímos um objeto JSON com todos os dados necessários
        const payload = {
            type: 'bible',
            slide: {
                htmlContent: currentSlide.htmlContent,
                reference: currentSlide.reference
            },
            settings: {
                ...settings,
                // O vídeo precisa do caminho local (limpo)
                bgMediaLocal: getLocalPathFromAssetUrl(settings.bgMedia)
            },
            config: {
                bibleLayout: conf.bibleLayout,
                showVerseNumbers: conf.showVerseNumbers,
                chromaKey: conf.chromaKey,
                bgOpacity: conf.bgOpacity,
                transitionType: conf.transitionType,
                marginTop: conf.marginTop,
                marginBottom: conf.marginBottom,
                marginLeft: conf.marginLeft,
                marginRight: conf.marginRight,
                activeTheme: conf.activeTheme || 'dark',
                selectedMonitor: conf.selectedMonitor
            }
        };

        console.log(payload)

        try {
            // Enviamos como string, o frontend vai dar o JSON.parse
            await invoke('update_projection', {
                html: JSON.stringify(payload),
                targetMonitor: conf.selectedMonitor || null
            });
        } catch (error) {
            console.error("Erro ao projetar a bíblia:", error);
        }
    };

    const parseManualVerses = (text: string): { verses: string[]; firstNumber: number | null } => {
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
        const verses: string[] = [];
        let firstNumber: number | null = null;

        for (const line of lines) {
            // captura: número no início, seguido de espaço, ponto ou hífen
            const match = line.match(/^(\d+)\s*[\s.\-]\s*(.+)$/);
            if (match) {
                const num = parseInt(match[1], 10);
                if (firstNumber === null) firstNumber = num;
                verses.push(match[2].trim());
            } else {
                // linha sem número → continua o versículo anterior (ou entra sozinha)
                if (verses.length > 0) {
                    verses[verses.length - 1] += ' ' + line;
                } else {
                    verses.push(line);
                }
            }
        }

        return { verses, firstNumber };
    };

    const loadManualText = (reference: { abbr: string; chapter: number; verses?: string }, text: string) => {
        const abbr = reference.abbr;
        selectedBook.value = { name: getBookByAbbr(abbr), abbr, chapters: getBookChapters(abbr) };
        selectedChapter.value = reference.chapter;

        const { verses, firstNumber } = parseManualVerses(text);

        // define o início da numeração: usa o número do texto, senão o da referência, senão 1
        if (firstNumber !== null) {
            verseStart.value = firstNumber;
        } else if (reference.verses) {
            verseStart.value = parseInt(reference.verses.split('-')[0], 10) || 1;
        } else {
            verseStart.value = 1;
        }
        verseEnd.value = verseStart.value + Math.max(verses.length - 1, 0);

        fetchedData.value = {
            book: selectedBook.value.name,
            chapter: String(reference.chapter),
            verses: verses.length > 0 ? verses : [text],
        };

        step.value = 'view';
    };

    const startProjection = async () => {
        await statusPresStore.setNewPresentation('Biblia', configStore.settings.selectedMonitor);
        currentSlideIndex.value = 0;
        step.value = 'projecting';
        projectCurrentSlide();
    };

    const stopProjection = async () => {
        step.value = 'view';
        try { await emitTauri('clear-projection'); }
        catch (error) { console.error("Erro ao parar a projeção:", error); }
    };

    const nextSlide = () => { if (currentSlideIndex.value < bibleSlides.value.length - 1) { currentSlideIndex.value++; projectCurrentSlide(); } };
    const prevSlide = () => { if (currentSlideIndex.value > 0) { currentSlideIndex.value--; projectCurrentSlide(); } };

    // Exportar loadSettings para ser acionado na UI
    return {
        step, selectedBook, selectedChapter, verseStart, verseEnd, fetchedData, searchQuery, currentSlideIndex, projectionSettings,
        filteredBooks, totalVersesInChapter, availableVerses, bibleSlides, maxBibleFontSize, loadManualText,
        fetchBibleText, loadReference, resetSelection, startProjection, stopProjection, nextSlide, prevSlide, loadSettings, applyTheme,
        projectCurrentSlide // usado pelo controle remoto (ir direto a um versículo)
    };
});