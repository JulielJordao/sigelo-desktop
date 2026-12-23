//! Vigia da janela de projeção.
//!
//! A projeção NÃO fica mais "sempre na frente": outro programa (PowerPoint, SPresenter, player de
//! vídeo, navegador…) pode abrir em tela cheia no telão e assumir a tela sozinho, sem precisar
//! ocultar a projeção (Ctrl+F) nem fechar o Sigelo. O Sigelo também não puxa a tela de volta ao
//! trocar de slide.
//!
//! Este vigia confere, uma vez por segundo, QUEM está visível no telão e avisa a janela principal
//! (evento `projection-obstruction`), que mostra no cabeçalho qual programa ocupa o telão e um botão
//! para o operador trazer a projeção de volta quando quiser. Nunca age sozinho.
//!
//! Nos dois sistemas a leitura percorre as janelas visíveis na ordem da pilha (de cima para baixo)
//! e pega a primeira que cobre o telão — assim o aviso continua certo mesmo com o foco no Sigelo:
//! - Windows: EnumWindows (Win32).
//! - macOS: CGWindowListCopyWindowInfo (CoreGraphics), só as janelas na tela.
//!
//! "Quem projeta por último fica com o telão": se outro programa está no telão e o operador projeta
//! algo pelo Sigelo, a projeção volta para a frente sozinha (`retake_if_covered`).
//!
//! Opcionalmente, "manter sempre na frente" volta ao comportamento antigo (projeção acima de tudo) —
//! nunca quando ela está no mesmo monitor do Sigelo (aí cobriria o próprio controle).

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::{thread, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

/// Aviso ligado (configuração "Mostrar quando outro programa estiver no telão").
static GUARD_ENABLED: AtomicBool = AtomicBool::new(true);
/// Projeção sempre acima das outras janelas (configuração do usuário).
static KEEP_ON_TOP: AtomicBool = AtomicBool::new(false);
/// "Trazer projeção" foi clicado: esquece o programa já avisado (pode avisar de novo).
static RESET_REPORT: AtomicBool = AtomicBool::new(false);
/// Processo que está ocupando o telão agora (0 = ninguém / a projeção do Sigelo).
static COVERED_BY: AtomicU64 = AtomicU64::new(0);

const EVENT: &str = "projection-obstruction";
/// Parte da projeção que uma janela precisa cobrir para contar como "ocupando o telão".
const MIN_OVERLAP: f64 = 0.5;
/// Leituras seguidas (1 por segundo) antes de avisar — ignora janelas que só piscam.
const CONFIRM_TICKS: u32 = 2;

/// Programas do sistema que não "ocupam" o telão de verdade
/// (menu Iniciar, busca, teclado virtual, Dock, central de controle…).
const IGNORED: &[&str] = &[
    "startmenuexperiencehost",
    "shellexperiencehost",
    "searchhost",
    "searchapp",
    "searchui",
    "lockapp",
    "textinputhost",
    "applicationframehost",
    "dock",
    "window server",
    "windowserver",
    "controlcenter",
    "notificationcenter",
    "screencaptureui",
    "loginwindow",
    "spotlight",
];

#[derive(Clone, Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Obstruction {
    pub active: bool,
    pub app_name: String,
    pub title: String,
    pub process_id: u64,
}

/// Resultado de uma leitura.
enum Probe {
    /// A projeção do Sigelo está visível no telão (ou não há o que vigiar).
    Clear,
    /// Outro programa ocupa o telão.
    Other(Obstruction),
    /// Não dá para saber agora: mantém o estado anterior.
    Unknown,
}

type Rect = (f64, f64, f64, f64);

fn is_ignored(name: &str) -> bool {
    let n = name.to_lowercase();
    IGNORED.iter().any(|p| *p == n)
}

fn same_monitor_as_main(app: &AppHandle, proj: &WebviewWindow) -> bool {
    let proj_mon = proj
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    let main_mon = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .and_then(|m| m.name().cloned());
    proj_mon.is_some() && proj_mon == main_mon
}

/// Retângulo da projeção no mesmo sistema de coordenadas das janelas dos outros programas:
/// pixels físicos no Windows, pontos no macOS.
fn projection_rect(proj: &WebviewWindow) -> Option<Rect> {
    let pos = proj.outer_position().ok()?;
    let size = proj.outer_size().ok()?;
    let scale = if cfg!(target_os = "macos") {
        proj.scale_factor().unwrap_or(1.0)
    } else {
        1.0
    };
    Some((
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

/// Fração da área de `a` coberta por `b`.
fn overlap_ratio(a: Rect, b: Rect) -> f64 {
    if a.2 <= 0.0 || a.3 <= 0.0 {
        return 0.0;
    }
    let ix = (a.0 + a.2).min(b.0 + b.2) - a.0.max(b.0);
    let iy = (a.1 + a.3).min(b.1 + b.3) - a.1.max(b.1);
    if ix <= 0.0 || iy <= 0.0 {
        return 0.0;
    }
    (ix * iy) / (a.2 * a.3)
}

// ─────────────────────────────────────────────────────────────────────────────
// Windows: a janela de cima no telão, pela ordem da pilha (EnumWindows = de cima para baixo)
// ─────────────────────────────────────────────────────────────────────────────
#[cfg(target_os = "windows")]
mod platform {
    use super::{is_ignored, overlap_ratio, Obstruction, Probe, Rect, MIN_OVERLAP};
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TRANSPARENT,
    };

    /// Área de trabalho e barra de tarefas não contam.
    const SHELL_CLASSES: &[&str] = &[
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
    ];

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = &mut *(lparam as *mut Vec<HWND>);
        list.push(hwnd);
        1
    }

    fn wide_to_string(buf: &[u16], len: i32) -> String {
        let n = (len.max(0) as usize).min(buf.len());
        String::from_utf16_lossy(&buf[..n])
    }

    unsafe fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        wide_to_string(&buf, len)
    }

    unsafe fn window_title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        wide_to_string(&buf, len)
    }

    /// Nome do executável (sem ".exe"), ex.: "SPresenter", "POWERPNT".
    unsafe fn process_name(pid: u32) -> String {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(handle);
        if ok == 0 {
            return String::new();
        }
        let path = wide_to_string(&buf, size as i32);
        std::path::Path::new(&path)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default()
    }

    pub fn probe(rect: Rect) -> Probe {
        unsafe {
            let mut list: Vec<HWND> = Vec::new();
            EnumWindows(Some(collect), &mut list as *mut Vec<HWND> as LPARAM);

            let own_pid = std::process::id();

            for hwnd in list {
                if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                    continue;
                }
                // Camadas "clicáveis através" (overlays de placa de vídeo, gravadores…) não cobrem de fato
                let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
                if ex & (WS_EX_TRANSPARENT as u32) != 0 {
                    continue;
                }
                // Janelas escondidas pelo sistema (apps UWP suspensos, outra área de trabalho virtual)
                let mut cloaked: u32 = 0;
                let hr = DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_CLOAKED as _,
                    &mut cloaked as *mut u32 as *mut c_void,
                    std::mem::size_of::<u32>() as u32,
                );
                if hr == 0 && cloaked != 0 {
                    continue;
                }

                let mut r: RECT = std::mem::zeroed();
                if GetWindowRect(hwnd, &mut r) == 0 {
                    continue;
                }
                let wr = (
                    r.left as f64,
                    r.top as f64,
                    (r.right - r.left) as f64,
                    (r.bottom - r.top) as f64,
                );
                if overlap_ratio(rect, wr) < MIN_OVERLAP {
                    continue;
                }
                if SHELL_CLASSES.contains(&class_name(hwnd).as_str()) {
                    continue;
                }

                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid == own_pid {
                    // A primeira janela no telão é do Sigelo: a projeção está visível
                    return Probe::Clear;
                }
                let exe = process_name(pid);
                if is_ignored(&exe) {
                    continue;
                }
                return Probe::Other(Obstruction {
                    active: true,
                    app_name: if exe.is_empty() { "Outro programa".into() } else { exe },
                    title: window_title(hwnd),
                    process_id: pid as u64,
                });
            }
            Probe::Unknown
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// macOS: janelas na tela, da frente para trás (CGWindowListCopyWindowInfo)
// Declarações C diretas do CoreGraphics/CoreFoundation — sem dependência extra.
// Posições em pontos, origem no canto superior esquerdo do monitor principal.
// ─────────────────────────────────────────────────────────────────────────────
#[cfg(target_os = "macos")]
mod platform {
    use super::{is_ignored, overlap_ratio, Obstruction, Probe, Rect, MIN_OVERLAP};
    use std::ffi::{c_char, c_void, CStr};

    type CFTypeRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFStringRef = *const c_void;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    const LIST_ON_SCREEN_ONLY: u32 = 1 << 0;
    const LIST_EXCLUDE_DESKTOP: u32 = 1 << 4;
    const NULL_WINDOW_ID: u32 = 0;
    const NUMBER_SINT64: isize = 4;
    const NUMBER_DOUBLE: isize = 13;
    const ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFArrayRef;
        fn CGRectMakeWithDictionaryRepresentation(dict: CFDictionaryRef, rect: *mut CGRect) -> u8;
        static kCGWindowOwnerPID: CFStringRef;
        static kCGWindowOwnerName: CFStringRef;
        static kCGWindowName: CFStringRef;
        static kCGWindowBounds: CFStringRef;
        static kCGWindowAlpha: CFStringRef;
        static kCGWindowLayer: CFStringRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFArrayRef, index: isize) -> *const c_void;
        fn CFDictionaryGetValue(dict: CFDictionaryRef, key: *const c_void) -> *const c_void;
        fn CFNumberGetValue(number: *const c_void, the_type: isize, value: *mut c_void) -> u8;
        fn CFStringGetCString(s: CFStringRef, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFRelease(cf: CFTypeRef);
    }

    unsafe fn get_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
        let v = CFDictionaryGetValue(dict, key);
        if v.is_null() {
            return None;
        }
        let mut out: i64 = 0;
        CFNumberGetValue(v, NUMBER_SINT64, &mut out as *mut i64 as *mut c_void);
        Some(out)
    }

    unsafe fn get_f64(dict: CFDictionaryRef, key: CFStringRef) -> Option<f64> {
        let v = CFDictionaryGetValue(dict, key);
        if v.is_null() {
            return None;
        }
        let mut out: f64 = 0.0;
        CFNumberGetValue(v, NUMBER_DOUBLE, &mut out as *mut f64 as *mut c_void);
        Some(out)
    }

    unsafe fn get_string(dict: CFDictionaryRef, key: CFStringRef) -> String {
        let v = CFDictionaryGetValue(dict, key);
        if v.is_null() {
            return String::new();
        }
        let mut buf = [0 as c_char; 512];
        if CFStringGetCString(v, buf.as_mut_ptr(), buf.len() as isize, ENCODING_UTF8) == 0 {
            return String::new();
        }
        CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned()
    }

    pub fn probe(rect: Rect) -> Probe {
        unsafe {
            let list = CGWindowListCopyWindowInfo(LIST_ON_SCREEN_ONLY | LIST_EXCLUDE_DESKTOP, NULL_WINDOW_ID);
            if list.is_null() {
                return Probe::Unknown;
            }
            let own_pid = std::process::id() as i64;
            let mut result = Probe::Unknown;

            for i in 0..CFArrayGetCount(list) {
                let d = CFArrayGetValueAtIndex(list, i);
                if d.is_null() {
                    continue;
                }
                // Janelas invisíveis (transparentes) e camadas abaixo das janelas normais não contam
                if get_f64(d, kCGWindowAlpha).unwrap_or(1.0) <= 0.01 {
                    continue;
                }
                if get_i64(d, kCGWindowLayer).unwrap_or(0) < 0 {
                    continue;
                }
                let bounds = CFDictionaryGetValue(d, kCGWindowBounds);
                if bounds.is_null() {
                    continue;
                }
                let mut r = CGRect::default();
                if CGRectMakeWithDictionaryRepresentation(bounds, &mut r) == 0 {
                    continue;
                }
                let wr = (r.origin.x, r.origin.y, r.size.width, r.size.height);
                if overlap_ratio(rect, wr) < MIN_OVERLAP {
                    continue;
                }
                let owner = get_string(d, kCGWindowOwnerName);
                if is_ignored(&owner) {
                    continue;
                }
                let pid = get_i64(d, kCGWindowOwnerPID).unwrap_or(-1);
                if pid == own_pid {
                    // A primeira janela no telão é do Sigelo: a projeção está visível
                    result = Probe::Clear;
                } else {
                    result = Probe::Other(Obstruction {
                        active: true,
                        app_name: if owner.is_empty() { "Outro programa".into() } else { owner },
                        // O título só vem com a permissão "Gravação de Tela"; sem ela fica vazio
                        title: get_string(d, kCGWindowName),
                        process_id: pid.max(0) as u64,
                    });
                }
                break;
            }

            CFRelease(list);
            result
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use super::{Probe, Rect};
    pub fn probe(_rect: Rect) -> Probe {
        Probe::Clear
    }
}

fn check(app: &AppHandle) -> Probe {
    if !GUARD_ENABLED.load(Ordering::Relaxed) || KEEP_ON_TOP.load(Ordering::Relaxed) {
        return Probe::Clear;
    }
    let Some(proj) = app.get_webview_window("projection") else {
        return Probe::Clear;
    };
    if !proj.is_visible().unwrap_or(false) || proj.is_minimized().unwrap_or(false) {
        return Probe::Clear;
    }
    // Projeção no mesmo monitor do controle ("modo janela"): sobreposição é esperada.
    if same_monitor_as_main(app, &proj) {
        return Probe::Clear;
    }
    let Some(rect) = projection_rect(&proj) else {
        return Probe::Unknown;
    };
    platform::probe(rect)
}

/// Aplica (ou tira) o "sempre na frente" conforme a configuração e o monitor atual.
fn enforce_on_top(app: &AppHandle, applied: &mut Option<bool>) {
    let Some(proj) = app.get_webview_window("projection") else {
        return;
    };
    let want = KEEP_ON_TOP.load(Ordering::Relaxed)
        && proj.is_visible().unwrap_or(false)
        && !same_monitor_as_main(app, &proj);
    if *applied != Some(want) {
        let _ = proj.set_always_on_top(want);
        *applied = Some(want);
    }
}

pub fn start_projection_guard(app: AppHandle) {
    thread::spawn(move || {
        let mut reported: Option<u64> = None; // processo já avisado
        let mut pending: Option<(u64, u32)> = None; // (processo, leituras seguidas)
        let mut on_top_applied: Option<bool> = None;

        loop {
            thread::sleep(Duration::from_millis(1000));

            enforce_on_top(&app, &mut on_top_applied);

            if RESET_REPORT.swap(false, Ordering::Relaxed) {
                reported = None;
                pending = None;
            }

            match check(&app) {
                Probe::Other(found) => {
                    let count = match pending {
                        Some((pid, c)) if pid == found.process_id => c + 1,
                        _ => 1,
                    };
                    pending = Some((found.process_id, count));
                    if count >= CONFIRM_TICKS && reported != Some(found.process_id) {
                        reported = Some(found.process_id);
                        COVERED_BY.store(found.process_id.max(1), Ordering::Relaxed);
                        let _ = app.emit_to("main", EVENT, found);
                    }
                }
                Probe::Clear => {
                    pending = None;
                    COVERED_BY.store(0, Ordering::Relaxed);
                    if reported.take().is_some() {
                        let _ = app.emit_to("main", EVENT, Obstruction::default());
                    }
                }
                Probe::Unknown => {
                    // Mantém o aviso como está
                    pending = None;
                }
            }
        }
    });
}

/// Traz a projeção para a frente do programa que ocupa o telão e devolve o foco ao Sigelo.
pub fn bring_to_front(app: &AppHandle) {
    let Some(proj) = app.get_webview_window("projection") else {
        return;
    };
    RESET_REPORT.store(true, Ordering::Relaxed);
    COVERED_BY.store(0, Ordering::Relaxed);
    // Tira o aviso na hora; se o outro programa continuar por cima, a próxima leitura avisa de novo
    let _ = app.emit_to("main", EVENT, Obstruction::default());

    let _ = proj.unminimize();
    let _ = proj.show();
    let _ = proj.set_always_on_top(true);
    // No macOS isto também traz de volta o "espaço" de tela cheia da projeção naquele monitor
    let _ = proj.set_focus();

    if !KEEP_ON_TOP.load(Ordering::Relaxed) {
        // Sobe por cima só por um instante: depois volta ao normal, já à frente do outro programa.
        let proj2 = proj.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            if !KEEP_ON_TOP.load(Ordering::Relaxed) {
                let _ = proj2.set_always_on_top(false);
            }
        });
    }

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
    }
}

/// "Quem projeta por último fica com o telão": chamado quando o operador projeta algo pelo Sigelo.
/// Só age se outro programa estiver ocupando o telão.
pub fn retake_if_covered(app: &AppHandle) -> bool {
    if COVERED_BY.load(Ordering::Relaxed) == 0 {
        return false;
    }
    bring_to_front(app);
    true
}

#[tauri::command]
pub fn bring_projection_to_front(app: AppHandle) {
    bring_to_front(&app);
}

#[tauri::command]
pub fn retake_projection_if_covered(app: AppHandle) -> bool {
    retake_if_covered(&app)
}

/// Liga/desliga o aviso.
#[tauri::command]
pub fn set_projection_guard(enabled: bool) {
    GUARD_ENABLED.store(enabled, Ordering::Relaxed);
}

/// Liga/desliga "manter a projeção sempre na frente".
#[tauri::command]
pub fn set_projection_keep_on_top(app: AppHandle, on: bool) {
    KEEP_ON_TOP.store(on, Ordering::Relaxed);
    if let Some(proj) = app.get_webview_window("projection") {
        let want = on && !same_monitor_as_main(&app, &proj);
        let _ = proj.set_always_on_top(want);
    }
}
